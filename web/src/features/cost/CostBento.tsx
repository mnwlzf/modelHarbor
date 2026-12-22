import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, DatePicker, Drawer, Skeleton, Tag, Tooltip } from 'antd';
import {
  ArrowRightOutlined, CalendarOutlined, FilterOutlined, InfoCircleOutlined,
  ReloadOutlined, SettingOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { api } from '@/api/endpoints';
import type { ConsumptionDay, ConsumptionGroup } from '@/api/types';
import {
  DASH, coverageParts, formatCoverage, formatDateTime, formatNumber, formatShortTime,
} from '@/lib/format';
import BillingScheduleModal from './BillingScheduleModal';
import CostBentoChart from './CostBentoChart';
import CostBentoDetail from './CostBentoDetail';
import { CostFilterFields, CostScopePath, useCostScope } from './CostFilterFields';
import { codeLabel } from './report-labels';
import { ReportError } from './report-parts';
import { REPORT_PRESETS, shiftDay, type RangeViolation, type ReportPreset } from './report-range';
import { useReportFilters } from './use-report-filters';
import {
  SEGMENT_META, activeDays, averageMoney, coverageWidthOf, discountRateOf, effectiveRateOf,
  money, number, savedOf, share, shareWidth, shortDay, siteColor, sumMoney,
  weekday, type DetailState, type DetailTab, type DetailView, type SeriesKey,
} from './cost-bento-utils';
import './cost-bento.css';

const PRESET_KEYS: Record<ReportPreset, string> = {
  today: 'common:filter.presetToday', yesterday: 'common:filter.presetYesterday',
  '7d': 'common:filter.preset7d', '30d': 'common:filter.preset30d', custom: 'common:filter.presetCustom',
};
const VIOLATION_KEYS: Record<RangeViolation, string> = {
  order: 'common:filter.violationOrder', future: 'common:filter.violationFuture',
  too_old: 'common:filter.violationTooOld', too_long: 'common:filter.violationTooLong',
};
const NOTE_KEYS = [
  'notes.unknown', 'notes.coverage', 'notes.money', 'notes.probe', 'notes.states', 'notes.window',
  'notes.delay', 'notes.freshness', 'notes.quota', 'notes.source', 'notes.tiny',
] as const;

const INITIAL_DETAIL: DetailState = { open: false, view: 'explorer', tab: 'days', parentTab: 'days' };
type PageT = TFunction<readonly ['cost', 'common']>;

function siteSub(site: ConsumptionGroup, t: PageT, locale: string): string {
  if (site.combinedActualUsd === null) return t('bento.sources.unknown', { calls: number(site.probe.calls, locale) });
  if (site.actualUsd === null) return t('bento.sources.probeOnly');
  return t('bento.sources.rowSub', { matched: number(site.matched, locale), pending: number(site.pending, locale) });
}

function SiteDonut({ sites, total, locale, t }: { sites: ConsumptionGroup[]; total: string | null; locale: string; t: PageT }) {
  const known = sites.filter((site) => site.combinedActualUsd !== null && Number(site.combinedActualUsd) > 0);
  let cumulative = 0;
  return (
    <div className="donut-wrap">
      <svg className="donut-svg" viewBox="0 0 180 180" role="img" aria-label={t('bento.sources.donutAria')}>
        <circle cx="90" cy="90" r="68" fill="none" stroke="var(--mh-border-subtle)" strokeWidth="22" />
        {known.map((site) => {
          const width = shareWidth(site.combinedActualUsd, total) ?? 0;
          const length = Math.max(0.2, width - 0.85);
          const circle = (
            <circle
              key={site.id}
              cx="90"
              cy="90"
              r="68"
              fill="none"
              stroke={siteColor(site.id)}
              strokeWidth="22"
              pathLength={100}
              strokeDasharray={`${length.toFixed(3)} ${(100 - length).toFixed(3)}`}
              strokeDashoffset={(-cumulative).toFixed(3)}
              transform="rotate(-90 90 90)"
            >
              <title>{`${site.name} · ${money(site.combinedActualUsd, locale)} · ${share(site.combinedActualUsd, total, locale)}`}</title>
            </circle>
          );
          cumulative += width;
          return circle;
        })}
      </svg>
      <div className="donut-center">
        <b>{money(total, locale)}</b>
        <span>{t('bento.sources.donutCenter')}</span>
      </div>
    </div>
  );
}

export default function CostBentoPage() {
  const { t, i18n } = useTranslation(['cost', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const controller = useReportFilters('cost', { includeKey: true });
  const { range, today, timeZone } = controller;
  const [series, setSeries] = useState<SeriesKey>('combined');
  const [drawer, setDrawer] = useState<'filters' | 'notes' | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [detail, setDetail] = useState<DetailState>(INITIAL_DETAIL);
  const reportQuery = useQuery({
    queryKey: ['consumption', 'report', controller.query],
    queryFn: () => api.consumption(controller.query),
    refetchInterval: 30_000,
  });
  const cacheQuery = useQuery({
    queryKey: ['cache', 'bento-cost', controller.query],
    queryFn: () => api.cache(controller.query),
    enabled: reportQuery.isSuccess,
    staleTime: 20_000,
  });
  const report = reportQuery.data;
  const cacheTotals = cacheQuery.data?.totals;
  const scope = useCostScope(controller, report);
  const totals = report?.totals;
  const freshness = report?.freshness;
  const loading = reportQuery.isLoading;
  const days = useMemo(() => activeDays(report?.days ?? []), [report?.days]);
  const models = useMemo(() => [...(report?.models ?? [])]
    .filter((model) => model.combinedActualUsd !== null)
    .sort((a, b) => Number(b.combinedActualUsd) - Number(a.combinedActualUsd)), [report?.models]);
  const sites = report?.sites ?? [];
  const topModels = models.slice(0, 6);
  const restModels = models.slice(6);
  const otherShare = share(sumMoney(restModels.map((model) => model.combinedActualUsd)), totals?.combinedActualUsd, locale);
  const chartKnownDays = days.filter((day) => (series === 'combined' ? day.combinedActualUsd : day.actualUsd) !== null);
  const chartPeak = chartKnownDays.reduce<ConsumptionDay | null>((peak, day) => {
    if (!peak) return day;
    return Number(series === 'combined' ? day.combinedActualUsd : day.actualUsd) > Number(series === 'combined' ? peak.combinedActualUsd : peak.actualUsd) ? day : peak;
  }, null);
  const chartAverage = averageMoney(sumMoney(days.map((day) => (series === 'combined' ? day.combinedActualUsd : day.actualUsd))), chartKnownDays.length);
  const ledgerState = !freshness ? 'unknown' : freshness.paused ? 'paused' : freshness.pendingRows > 0 || (totals?.pending ?? 0) > 0 ? 'pending' : 'normal';
  const noData = Boolean(totals) && totals?.requests === 0 && totals?.matched === 0 && totals?.pending === 0 && totals?.unknown === 0 && totals?.notApplicable === 0 && totals?.probe.calls === 0;
  const updateLabel = reportQuery.dataUpdatedAt > 0
    ? t('bento.updatedAt', { time: formatShortTime(new Date(reportQuery.dataUpdatedAt).toISOString(), locale, timeZone) })
    : null;
  const windowSummary = range.start === range.end
    ? t('bento.singleDay', { date: range.start, timeZone })
    : t('bento.windowRange', { start: range.start, end: range.end, days: formatNumber(range.days, locale), timeZone });
  const rateWidth = shareWidth(totals?.actualUsd, totals?.listedUsd) ?? 0;
  const coverageWidth = coverageWidthOf(totals) ?? 0;
  const coverageText = totals ? formatCoverage(totals, locale) : DASH;
  const saved = savedOf(totals);
  const discount = totals ? discountRateOf(totals, locale) : DASH;
  const effective = totals ? effectiveRateOf(totals, locale) : DASH;
  const inputWidth = shareWidth(totals?.inputCostUsd, totals?.listedUsd) ?? 60;
  const hasListed = totals?.listedUsd !== null && totals?.listedUsd !== undefined;
  const coveragePartsValue = totals ? coverageParts(totals) : undefined;

  const openDetail = (view: DetailView, payload: Partial<DetailState> = {}) => {
    const parentTab: DetailTab = view === 'model' ? 'models' : view === 'segment' ? 'segments' : view === 'site' ? 'sites' : view === 'day' ? 'days' : (payload.tab ?? 'days');
    setDetail((current) => ({ ...current, ...payload, open: true, view, parentTab: payload.parentTab ?? parentTab }));
  };

  const refresh = async () => {
    const result = await reportQuery.refetch();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['cache', 'bento-cost'] }),
      queryClient.invalidateQueries({ queryKey: ['billing-sync'] }),
    ]);
    if (!result.error) message.success(t('common:message.refreshSuccess'));
  };

  return (
    <div className="mh-cost-page mhb-cost">
      <header className="cost-head">
        <div className="cost-head__main">
          <div className="cost-kicker">{t('bento.kicker')}</div>
          <div className="cost-title-row">
            <h1>{t('bento.title')}</h1>
            <span className="cost-title-badge">{t('bento.badge')}</span>
          </div>
          <p className="cost-sub">{t('bento.subtitle')}</p>
        </div>
        <div className="cost-head__meta">
          <span className={`cost-live${freshness?.paused ? ' is-paused' : ''}`}><i aria-hidden />{t(ledgerState === 'paused' ? 'status.paused' : 'bento.live')}</span>
          <span className="cost-snap" title={updateLabel ?? undefined}>{t('bento.snapshotAt', { time: report ? formatDateTime(report.generatedAt, locale, timeZone) : DASH })}</span>
        </div>
      </header>

      <div className="cost-toolbar">
        <div className="cost-toolbar__left">
          <div className="range-seg" role="group" aria-label={t('common:filter.preset')}>
            {REPORT_PRESETS.map((preset) => (
              <button key={preset} type="button" className={`range-btn${range.preset === preset ? ' is-active' : ''}`} aria-pressed={range.preset === preset} onClick={() => controller.setPreset(preset)}>
                {t(PRESET_KEYS[preset])}
              </button>
            ))}
          </div>
          {range.preset === 'custom' ? (
            <DatePicker.RangePicker
              size="small"
              allowClear={false}
              value={[dayjs(range.start), dayjs(range.end)]}
              format="YYYY-MM-DD"
              disabledDate={(date) => {
                const day = date.format('YYYY-MM-DD');
                return day > today || day < shiftDay(today, -30);
              }}
              onChange={(dates) => {
                if (dates?.[0] && dates[1]) controller.setCustomRange(dates[0].format('YYYY-MM-DD'), dates[1].format('YYYY-MM-DD'));
              }}
            />
          ) : null}
          <button type="button" className={`btn-soft mhb-filter-btn${scope.count ? ' is-active' : ''}`} onClick={() => setDrawer('filters')}>
            <FilterOutlined aria-hidden /> {scope.count ? t('scope.active', { count: scope.count }) : t('scope.button')}
          </button>
          <span className="cost-window"><CalendarOutlined aria-hidden /> {range.preset === 'custom' ? timeZone : windowSummary}</span>
        </div>
        <div className="cost-toolbar__right">
          <button type="button" className="btn-soft" onClick={() => openDetail('explorer', { tab: 'days' })}>
            <UnorderedListOutlined aria-hidden /> <span>{t('bento.actions.details')}</span>
          </button>
          <button type="button" className="btn-soft" onClick={() => setDrawer('notes')}>
            <InfoCircleOutlined aria-hidden /> <span>{t('actions.notes')}</span>
          </button>
          <Tooltip title={t('schedule.title')}>
            <button type="button" className="btn-soft mhb-icon-btn" aria-label={t('schedule.title')} onClick={() => setScheduleOpen(true)}><SettingOutlined aria-hidden /></button>
          </Tooltip>
          <Tooltip title={t('common:action.refresh')}>
            <button type="button" className="btn-soft mhb-icon-btn" aria-label={t('common:action.refresh')} onClick={() => void refresh()}><ReloadOutlined aria-hidden spin={reportQuery.isFetching} /></button>
          </Tooltip>
        </div>
      </div>

      {scope.count > 0 ? (
        <div className="mhb-scope-tags">
          <CostScopePath scope={scope} />
          {scope.tags.map(({ key, label, value, clear }) => (
            <Tag key={key} className="mh-cost-tag" closable onClose={(event) => { event.preventDefault(); clear(); }}>
              {t('scope.chip', { label, value })}
            </Tag>
          ))}
          <Button size="small" type="link" onClick={controller.clearFilters}>{t('common:action.clearFilters')}</Button>
        </div>
      ) : null}

      {range.violations.length ? (
        <Alert type="warning" showIcon message={t('common:filter.rangeInvalid', { reasons: range.violations.map((violation) => t(VIOLATION_KEYS[violation])).join(', ') })}
          action={<Button size="small" onClick={() => controller.setPreset(controller.defaultPreset)}>{t('empty.restoreWindow')}</Button>} />
      ) : reportQuery.isError ? (
        <ReportError title={t('error.report')} error={reportQuery.error} onRetry={() => void reportQuery.refetch()} retrying={reportQuery.isFetching} triage={<Link to="/requests">{t('error.triage')}</Link>} />
      ) : null}
      {freshness?.paused ? (
        <Alert type="error" showIcon message={t('status.pausedTitle')}
          description={t('status.pausedDescription', { reasons: freshness.pauseReasons.map(codeLabel).join(', ') || t('status.pausedFallback') })} />
      ) : null}
      {noData && report ? (
        <Alert type="info" showIcon message={controller.hasFilters ? t('common:state.noMatchTitle') : t('empty.title')}
          description={controller.hasFilters ? t('common:state.noMatchDescription') : t('empty.description')}
          action={controller.hasFilters ? <Button size="small" onClick={controller.clearFilters}>{t('common:action.clearFilters')}</Button> : <Link to="/upstream">{t('empty.openUpstream')}</Link>} />
      ) : null}

      {loading && !report ? (
        <div className="mhb-skeleton"><Skeleton active paragraph={{ rows: 10 }} /></div>
      ) : (
        <>
          <div className="bento" aria-busy={loading}>
            <section className="tile tile--hero" aria-label={t('bento.hero.aria')}>
              <div className="tile-top">
                <div>
                  <div className="hero-eyebrow">{t('bento.hero.eyebrow')}</div>
                  <div className="hero-hint">{t('bento.hero.hint')}</div>
                </div>
                <span className="hero-badge"><i aria-hidden />{t('bento.hero.badge')}</span>
              </div>
              <div className="hero-layout">
                <div className="hero-main">
                  <div className={`hero-amount${totals?.combinedActualUsd == null ? ' is-unknown' : ''}`}>
                    {money(totals?.combinedActualUsd, locale)}<span className="unit">{t('bento.hero.currency')}</span>
                  </div>
                  <div className="hero-split">
                    <span className="split-pill split-pill--biz"><i aria-hidden />{t('bento.common.business')} <b>{money(totals?.actualUsd, locale)}</b></span>
                    <span className="split-pill split-pill--probe"><i aria-hidden />{t('bento.common.probe')} <b>{money(totals?.probe.actualUsd, locale)}</b></span>
                  </div>
                  <div className="hero-stats">
                    <div><span>{t('bento.common.listed')}</span><b>{money(totals?.listedUsd, locale)}</b></div>
                    <div><span>{t('bento.common.saved')}</span><b>{money(saved, locale)}</b></div>
                    <div><span>{t('bento.common.discount')}</span><b>{discount}</b></div>
                  </div>
                </div>
                <div className="hero-gauge" role="img" aria-label={t('bento.hero.gaugeAria', { rate: effective })}>
                  <svg className="gauge-svg" viewBox="0 0 160 160">
                    <defs><linearGradient id="mhb-hero-arc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--mh-chart-2)" /><stop offset="1" stopColor="var(--mh-brand-contrast)" /></linearGradient></defs>
                    <circle cx="80" cy="80" r="63" fill="none" stroke="color-mix(in srgb, var(--mh-brand-contrast) 18%, transparent)" strokeWidth="10" />
                    <circle cx="80" cy="80" r="63" fill="none" stroke="url(#mhb-hero-arc)" strokeWidth="10" strokeLinecap="round" pathLength={100} strokeDasharray={`${Math.max(0, Math.min(100, rateWidth)).toFixed(2)} 100`} transform="rotate(-90 80 80)" />
                  </svg>
                  <div className="hero-gauge__center"><b>{effective}</b><span>{t('bento.hero.gaugeLabel')}</span></div>
                </div>
              </div>
              <div className="hero-foot">
                <span>{t('bento.hero.requests', { count: number(totals?.requests, locale) })}</span>
                <span><b>{t('bento.hero.matched', { count: number(totals?.matched, locale) })}</b></span>
              </div>
            </section>

            <aside className="tile tile--recon" aria-label={t('bento.recon.aria')}>
              <div className="tile-head">
                <div><h2 className="tile-title">{t('bento.recon.title')}</h2><p className="tile-sub">{t('bento.recon.sub')}</p></div>
                <span className="tile-meta">{t('bento.recon.meta')}</span>
              </div>
              <div className="recon-layout">
                <div className="recon-gauge" role="img" aria-label={t('bento.recon.gaugeAria', { coverage: coverageText })}>
                  <svg className="gauge-svg" viewBox="0 0 160 160">
                    <defs><linearGradient id="mhb-recon-arc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--mh-brand)" /><stop offset="1" stopColor="var(--mh-chart-2)" /></linearGradient></defs>
                    <circle cx="80" cy="80" r="63" fill="none" stroke="var(--mh-border-subtle)" strokeWidth="12" />
                    <circle cx="80" cy="80" r="63" fill="none" stroke="url(#mhb-recon-arc)" strokeWidth="12" strokeLinecap="round" pathLength={100} strokeDasharray={`${Math.max(0, Math.min(100, coverageWidth)).toFixed(2)} 100`} transform="rotate(-90 80 80)" />
                  </svg>
                  <div className="recon-gauge__center"><b>{coverageText}</b><span>{t('bento.recon.gaugeLabel')}</span></div>
                </div>
                <div className="recon-stats">
                  <div><span>{t('bento.recon.matched')}</span><b>{number(totals?.matched, locale)}</b></div>
                  <div><span>{t('bento.recon.pending')}</span><b className="is-warning">{number(totals?.pending, locale)}</b></div>
                  <div><span>{t('bento.recon.unknown')}</span><b>{number(totals?.unknown, locale)}</b></div>
                </div>
              </div>
              <div className="recon-note">{coveragePartsValue?.denominator
                ? t('bento.recon.note', { matched: number(coveragePartsValue.numerator, locale), denominator: number(coveragePartsValue.denominator, locale) })
                : t('bento.recon.empty')}</div>
            </aside>

            <section className="tile tile--trend" aria-label={t('bento.chart.aria')}>
              <div className="tile-head">
                <div><h2 className="tile-title">{t('bento.chart.title')}</h2><p className="tile-sub">{t('bento.chart.sub')}</p></div>
                <div className="mini-seg" role="group" aria-label={t('bento.chart.seriesAria')}>
                  {(['combined', 'business'] as const).map((key) => (
                    <button key={key} type="button" className={series === key ? 'is-active' : ''} aria-pressed={series === key} onClick={() => setSeries(key)}>
                      {t(key === 'combined' ? 'bento.chart.seriesCombined' : 'bento.chart.seriesBusiness')}
                    </button>
                  ))}
                </div>
              </div>
              <CostBentoChart days={days} calendarDays={range.days} series={series} locale={locale} onPickDay={(day) => openDetail('day', { day })} />
              <div className="chart-foot">
                <div><span>{t('bento.chart.peak')}</span><b>{chartPeak ? `${shortDay(chartPeak.day)} · ${money(series === 'combined' ? chartPeak.combinedActualUsd : chartPeak.actualUsd, locale)}` : DASH}</b></div>
                <div><span>{t('bento.chart.average')}</span><b>{money(chartAverage, locale)}</b></div>
                <div><span>{t('bento.chart.days')}</span><b>{t('bento.chart.daysValue', { active: number(days.length, locale), all: number(range.days, locale) })}</b></div>
                <div className="chart-foot__note">{t('bento.chart.footNote')}</div>
              </div>
            </section>

            <section className="tile tile--mix" aria-label={t('bento.mix.aria')}>
              <div className="tile-head">
                <div><h2 className="tile-title">{t('bento.mix.title')}</h2><p className="tile-sub">{t('bento.mix.sub')}</p></div>
                <div className="tile-total"><span>{t('bento.mix.totalLabel')}</span><b>{money(totals?.listedUsd, locale)}</b></div>
              </div>
              {hasListed ? (
                <>
                  <div className="treemap" style={{ gridTemplateColumns: `${Math.max(1, inputWidth)}fr ${Math.max(1, 100 - inputWidth)}fr` }}>
                    <button type="button" className="tree-block tree-block--input" onClick={() => openDetail('segment', { segment: 'input' })} aria-label={t('bento.detail.openSegment', { name: t('bento.segments.input') })}>
                      <span className="tree-name">{t('bento.segments.input')}</span><b className="tree-amount">{money(totals?.inputCostUsd, locale)}</b><span className="tree-share">{share(totals?.inputCostUsd, totals?.listedUsd, locale)}</span>
                    </button>
                    <div className="tree-side">
                      <button type="button" className="tree-block tree-block--cacheRead" onClick={() => openDetail('segment', { segment: 'cacheRead' })} aria-label={t('bento.detail.openSegment', { name: t('bento.segments.cacheRead') })}>
                        <span className="tree-name">{t('bento.segments.cacheRead')}</span><b className="tree-amount">{money(totals?.cacheReadCostUsd, locale)}</b><span className="tree-share">{share(totals?.cacheReadCostUsd, totals?.listedUsd, locale)}</span>
                      </button>
                      <button type="button" className="tree-block tree-block--output" onClick={() => openDetail('segment', { segment: 'output' })} aria-label={t('bento.detail.openSegment', { name: t('bento.segments.output') })}>
                        <span className="tree-name">{t('bento.segments.output')}</span><b className="tree-amount">{money(totals?.outputCostUsd, locale)}</b>
                      </button>
                      <button type="button" className="tree-block tree-block--cacheCreation" onClick={() => openDetail('segment', { segment: 'cacheCreation' })} aria-label={t('bento.detail.openSegment', { name: t('bento.segments.cacheCreation') })} />
                    </div>
                  </div>
                  <div className="tree-legend">
                    {SEGMENT_META.map((meta) => (
                      <button key={meta.key} type="button" className="tree-legend__item" onClick={() => openDetail('segment', { segment: meta.key })} aria-label={t('bento.detail.openSegment', { name: t(meta.labelKey) })}>
                        <i style={{ background: meta.color }} /><span>{t(meta.labelKey)}</span><b>{money(totals?.[meta.amountField], locale)}</b><em>{share(totals?.[meta.amountField], totals?.listedUsd, locale)}</em>
                      </button>
                    ))}
                  </div>
                </>
              ) : <div className="tree-empty"><b>{t('bento.mix.empty')}</b><span>{t('bento.mix.emptyBody')}</span></div>}
              <div className="cache-banner">
                <span className="cache-banner__icon" aria-hidden>⚡</span>
                <span>{t('bento.mix.cacheSaved', { saved: money(cacheTotals?.netSavedUsd, locale), rows: number(cacheTotals?.savingsRows, locale) })}</span>
                <em>{t('bento.mix.cacheHint')}</em>
              </div>
            </section>

            <section className="tile tile--upstreams" aria-label={t('bento.sources.aria')}>
              <div className="tile-head">
                <div><h2 className="tile-title">{t('bento.sources.title')}</h2><p className="tile-sub">{t('bento.sources.sub')}</p></div>
                <button type="button" className="tile-link" onClick={() => openDetail('explorer', { tab: 'sites' })}>{t('bento.common.viewAll')} <ArrowRightOutlined aria-hidden /></button>
              </div>
              <div className="up-body">
                <SiteDonut sites={sites} total={totals?.combinedActualUsd ?? null} locale={locale} t={t} />
                <div className="up-table">
                  <div className="up-head"><span>{t('bento.sources.colSite')}</span><span>{t('bento.common.combined')}</span><span>{t('bento.common.share')}</span><span /></div>
                  <div className="source-list">
                    {sites.map((site) => (
                      <button key={site.id} type="button" className={`source-row${controller.filters.siteId === site.id ? ' is-selected' : ''}`} onClick={() => openDetail('site', { siteId: site.id })} aria-label={t('bento.detail.openSite', { name: site.name })}>
                        <span className="source-row__name"><i className="site-dot" style={{ background: siteColor(site.id) }} /><span><b>{site.name}</b><small>{siteSub(site, t, locale)}</small></span></span>
                        <span className="source-row__amt">{money(site.combinedActualUsd, locale)}</span><span className="source-row__share">{share(site.combinedActualUsd, totals?.combinedActualUsd, locale)}</span><span className="source-row__arrow" aria-hidden>↗</span>
                      </button>
                    ))}
                    {!sites.length ? <div className="mhb-inline-empty">{t('sources.empty')}</div> : null}
                  </div>
                </div>
              </div>
              <div className="tile-foot"><span>{t('bento.sources.foot')}</span><span>{t('bento.sources.footRight')}</span></div>
            </section>

            <section className="tile tile--models" aria-label={t('bento.models.aria')}>
              <div className="tile-head">
                <div><h2 className="tile-title">{t('bento.models.title')}</h2><p className="tile-sub">{t('bento.models.sub', { count: number(models.length, locale) })}</p></div>
                <button type="button" className="tile-link" onClick={() => openDetail('explorer', { tab: 'models' })}>{t('bento.common.viewAll')} <ArrowRightOutlined aria-hidden /></button>
              </div>
              {topModels.length ? (
                <>
                  <button type="button" className="model-spotlight" onClick={() => openDetail('model', { model: topModels[0].name })} aria-label={t('bento.detail.openModel', { name: topModels[0].name })}>
                    <div className="spotlight-top"><span className="model-badge">{t('bento.models.topBadge')}</span><span className="spotlight-share">{share(topModels[0].combinedActualUsd, totals?.combinedActualUsd, locale)}</span></div>
                    <div className="spotlight-name">{topModels[0].name}</div>
                    <div className="spotlight-amount">{money(topModels[0].combinedActualUsd, locale)} <small>{topModels[0].requests ? t('bento.models.spotlightSub', { count: number(topModels[0].requests, locale) }) : t('bento.models.probeOnly')}</small></div>
                    <div className="spotlight-bar"><i style={{ width: `${Math.max(0, Math.min(100, shareWidth(topModels[0].combinedActualUsd, totals?.combinedActualUsd) ?? 0))}%` }} /></div>
                  </button>
                  <div className="model-rest">
                    {topModels.slice(1).map((model) => (
                      <button key={model.name} type="button" className="model-row" onClick={() => openDetail('model', { model: model.name })} aria-label={t('bento.detail.openModel', { name: model.name })}>
                        <span className="model-row__name" title={model.name}>{model.name}</span><span className="model-row__bar" aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, shareWidth(model.combinedActualUsd, totals?.combinedActualUsd) ?? 0))}%` }} /></span><b className="model-row__amt">{money(model.combinedActualUsd, locale)}</b><span className="model-row__share">{share(model.combinedActualUsd, totals?.combinedActualUsd, locale)}</span>
                      </button>
                    ))}
                  </div>
                  <div className="tile-foot"><span>{restModels.length ? t('bento.models.other', { count: number(restModels.length, locale), share: otherShare }) : t('bento.models.total', { count: number(models.length, locale) })}</span><span>{t('bento.models.footRight')}</span></div>
                </>
              ) : <div className="model-empty"><b>{t('bento.models.empty')}</b><span>{t('bento.models.emptyBody')}</span></div>}
            </section>
          </div>
          <footer className="cost-foot">
            <div className="cost-foot__left">{t('bento.footer.snapshot')} · {report ? formatDateTime(report.generatedAt, locale, timeZone) : DASH} · {t('bento.footer.readOnly')}</div>
            <div className="cost-foot__right">
              <button type="button" className="text-btn" onClick={() => setDrawer('notes')}>{t('actions.notes')}</button>
              <button type="button" className="text-btn" onClick={() => openDetail('explorer', { tab: 'days' })}>{t('bento.actions.details')} ↗</button>
            </div>
          </footer>
        </>
      )}

      {scheduleOpen ? <BillingScheduleModal onClose={() => setScheduleOpen(false)} /> : null}
      <Drawer title={t('scope.button')} open={drawer === 'filters'} width="min(420px, 100vw)" onClose={() => setDrawer(null)} destroyOnHidden>
        <CostFilterFields key={controller.filters.model ?? ''} controller={controller} scope={scope} />
      </Drawer>
      <Drawer title={t('notes.title')} open={drawer === 'notes'} width="min(560px, 100vw)" onClose={() => setDrawer(null)} destroyOnHidden>
        <p>{t('subtitle')}</p>
        <ul className="mh-cost-notes-list">{NOTE_KEYS.map((key) => <li key={key}>{t(key)}</li>)}</ul>
      </Drawer>
      <CostBentoDetail open={detail.open} detail={detail} setDetail={setDetail} onClose={() => setDetail((current) => ({ ...current, open: false }))} report={report} controller={controller} />
    </div>
  );
}

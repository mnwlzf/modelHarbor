import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Alert, Button, Segmented, Select, Skeleton } from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { CacheDay, CacheReport } from '@/api/types';
import { DASH, decimalSharePercent, formatNumber, formatPercentFloor, formatUsd } from '@/lib/format';
import { cacheFormat, cacheValue, sumCache } from './cache-analysis';
import { cacheHitColor } from './cache-hit-trends';
import { CacheCharts, type CacheChartSpec } from './CacheCharts';
import { MetricCard, ReportError } from '../cost/report-parts';
import { useReportFilters } from '../cost/use-report-filters';
import { parsePositiveInt } from '../cost/report-range';
import CacheLegacyPage from './CacheLegacy';
import {
  compactNumber,
  dailyRates,
  reportDataDays,
  resolveStudioLevels,
  STUDIO_TABS,
  type KeyLens,
  type StudioGroup,
  type StudioTab,
} from './cache-studio';
import './CacheStudio.css';

type RangeChoice = '7d' | '30d' | 'current';

const TAB_KEYS: Record<StudioTab, string> = {
  overview: 'studio.tabs.overview',
  site: 'studio.tabs.site',
  account: 'studio.tabs.account',
  key: 'studio.tabs.key',
  model: 'studio.tabs.model',
};
const KEY_MODE_KEYS: Record<KeyLens, string> = {
  upstream: 'studio.keyMode.upstream',
  downstream: 'studio.keyMode.downstream',
};
const LEVEL_TITLE_KEYS: Record<Exclude<StudioTab, 'overview'>, string> = {
  site: 'studio.level.site.title',
  account: 'studio.level.account.title',
  key: 'studio.level.key.title',
  model: 'studio.level.model.title',
};
const SIDE_KEYS: Record<Exclude<StudioTab, 'overview'>, string> = {
  site: 'studio.side.site',
  account: 'studio.side.account',
  key: 'studio.side.key',
  model: 'studio.side.model',
};

function Sparkline({ values, color }: { values: (number | null)[]; color: string }) {
  const width = 64;
  const height = 24;
  const present = values.filter((value): value is number => value !== null);
  if (!present.length) return <span className="cs-spark-empty">{DASH}</span>;
  let min = Math.min(...present);
  let max = Math.max(...present);
  if (min === max) { min = Math.max(0, min - 1); max = Math.min(100, max + 1); }
  let path = '';
  let open = false;
  values.forEach((value, index) => {
    if (value === null) { open = false; return; }
    const x = 2 + (index / Math.max(1, values.length - 1)) * (width - 4);
    const y = 2 + (1 - (value - min) / (max - min)) * (height - 4);
    path += `${open ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
    open = true;
  });
  return <svg className="cs-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
    <path d={path} fill="none" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function buildLevelSpec(groups: StudioGroup[], days: CacheDay[], locale: string, title: string, id: string): CacheChartSpec {
  const lines = groups.map((group, index) => ({
    key: String(group.id),
    label: group.name,
    color: cacheHitColor(index),
  }));
  const points = days.map((day) => {
    const values: Record<string, number | null> = {};
    const display: Record<string, string> = {};
    for (const group of groups) {
      const stats = sumCache(group.rows.filter((row) => row.day === day.day));
      const key = String(group.id);
      values[key] = cacheValue(stats, 'rate');
      display[key] = cacheFormat(stats, 'rate', locale);
    }
    return { label: day.day.slice(5), values, display };
  });
  const summary = Object.fromEntries(groups.map((group) => [String(group.id), cacheFormat(group.stats, 'rate', locale)]));
  return { id, title, unit: '%', lines, points, summary, peak: false };
}

function buildOverviewSpec(report: CacheReport, days: CacheDay[], locale: string, title: string, label: string): CacheChartSpec {
  const points = days.map((day) => {
    const value = cacheValue(day, 'rate');
    return { label: day.day.slice(5), values: { overall: value }, display: { overall: cacheFormat(day, 'rate', locale) } };
  });
  return {
    id: 'studio-overview',
    title,
    unit: '%',
    lines: [{ key: 'overall', label, color: cacheHitColor(0) }],
    points,
    summary: { overall: cacheFormat(report.totals, 'rate', locale) },
    peak: false,
  };
}

function GroupRow({
  group, days, locale, index, selected, onSelect,
}: {
  group: StudioGroup;
  days: CacheDay[];
  locale: string;
  index: number;
  selected: boolean;
  onSelect?: () => void;
}) {
  const content = <>
    <span className="cs-row-main">
      <b>{group.name}</b>
      <small>{compactNumber(group.stats.prompt, locale)} · {cacheFormat(group.stats, 'netSavedUsd', locale)}</small>
    </span>
    <span className="cs-row-hit">{cacheFormat(group.stats, 'rate', locale)}</span>
    <span className="cs-row-spark"><Sparkline values={dailyRates(group.rows, days)} color={cacheHitColor(index)} /></span>
  </>;
  return onSelect
    ? <button type="button" className={`cs-side-row${selected ? ' is-selected' : ''}`} onClick={onSelect}
        aria-current={selected ? 'true' : undefined} title={`${group.name} · ${formatNumber(group.stats.prompt, locale)} · ${formatUsd(group.stats.netSavedUsd, locale)}`}>
        {content}
      </button>
    : <div className="cs-side-row is-static" title={`${group.name} · ${formatNumber(group.stats.prompt, locale)} · ${formatUsd(group.stats.netSavedUsd, locale)}`}>
        {content}
      </div>;
}

function CacheStudioPage() {
  const { t, i18n } = useTranslation(['cache', 'common']);
  const controller = useReportFilters('cache', { includeKey: true });
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN';
  const rawTab = controller.getExtra('Tab');
  const tab: StudioTab = STUDIO_TABS.includes(rawTab as StudioTab) ? (rawTab as StudioTab) : 'overview';
  const keyMode: KeyLens = controller.getExtra('KeyMode') === 'downstream' ? 'downstream' : 'upstream';
  const requestedSite = parsePositiveInt(controller.getExtra('PathSite'));
  const requestedAccount = parsePositiveInt(controller.getExtra('PathAccount'));
  const requestedKey = parsePositiveInt(controller.getExtra('PathKey'));
  const report = useQuery({
    queryKey: ['cache', 'studio', controller.range.start, controller.range.end],
    queryFn: () => api.cache({ start: controller.range.start, end: controller.range.end, includeHours: true }),
  });
  const hours = report.data?.hours ?? [];
  const days = useMemo(() => (report.data ? reportDataDays(report.data) : []), [report.data]);
  const levels = useMemo(
    () => resolveStudioLevels(hours, keyMode, { siteId: requestedSite, accountId: requestedAccount, keyId: requestedKey }),
    [hours, keyMode, requestedSite, requestedAccount, requestedKey],
  );
  const groups = tab === 'site' ? levels.siteGroups : tab === 'account' ? levels.accountGroups : tab === 'key' ? levels.keyGroups : tab === 'model' ? levels.modelGroups : [];
  const selectedId = tab === 'site' ? levels.siteId : tab === 'account' ? levels.accountId : tab === 'key' ? levels.keyId : undefined;
  const nextTab: StudioTab | undefined = tab === 'site' ? 'account' : tab === 'account' ? 'key' : tab === 'key' ? 'model' : undefined;
  const nextLabel = nextTab ? t(TAB_KEYS[nextTab]) : '';
  const keyModeLabel = t(KEY_MODE_KEYS[keyMode]);
  const siteGroup = levels.siteGroups.find((group) => Number(group.id) === levels.siteId);
  const accountGroup = levels.accountGroups.find((group) => Number(group.id) === levels.accountId);
  const keyGroup = levels.keyGroups.find((group) => Number(group.id) === levels.keyId);

  const overviewSpec = useMemo(
    () => (report.data && days.length ? buildOverviewSpec(report.data, days, locale, t('studio.overview.chartTitle'), t('studio.overview.line')) : null),
    [report.data, days, locale, t],
  );
  const levelSpec = useMemo(
    () => (tab !== 'overview' && groups.length && days.length ? buildLevelSpec(groups, days, locale, t('studio.chartTitle'), `studio-${tab}`) : null),
    [tab, groups, days, locale, t],
  );

  const setExtras = (values: Record<string, string | undefined>) => controller.setMany(values);
  const chooseTab = (next: StudioTab) => setExtras({ Tab: next });
  const chooseSite = (id: number) => setExtras({ PathSite: String(id), PathAccount: undefined, PathKey: undefined });
  const chooseAccount = (id: number) => setExtras({ PathAccount: String(id), PathKey: undefined });
  const chooseKey = (id: number) => setExtras({ PathKey: String(id) });
  const drill = (group: StudioGroup) => {
    if (tab === 'site') setExtras({ PathSite: String(group.id), PathAccount: undefined, PathKey: undefined, Tab: 'account' });
    if (tab === 'account') setExtras({ PathAccount: String(group.id), PathKey: undefined, Tab: 'key' });
    if (tab === 'key') setExtras({ PathKey: String(group.id), Tab: 'model' });
  };
  const chooseKeyMode = (mode: KeyLens) => setExtras({ KeyMode: mode, PathKey: undefined });
  const rangeValue: RangeChoice = controller.range.preset === '7d' || controller.range.preset === '30d' ? controller.range.preset : 'current';
  const rangeOptions: { label: string; value: RangeChoice }[] = [
    { label: t('common:filter.preset7d'), value: '7d' },
    { label: t('common:filter.preset30d'), value: '30d' },
    ...(rangeValue === 'current' ? [{ label: t('studio.range.current'), value: 'current' as const }] : []),
  ];
  const tabOptions = STUDIO_TABS.map((value) => ({ label: t(TAB_KEYS[value]), value }));
  const keyModeOptions = (['upstream', 'downstream'] as KeyLens[]).map((value) => ({ label: t(KEY_MODE_KEYS[value]), value }));

  const exportCurrent = () => {
    const header = [
      t('studio.siteList.site'), t('studio.siteList.hit'), t('studio.siteList.prompt'), t('studio.siteList.netSaved'),
    ];
    const body = groups.map((group) => [
      group.name, cacheFormat(group.stats, 'rate', locale), group.stats.prompt, group.stats.netSavedUsd ?? '',
    ]);
    const csv = [header, ...body].map((line) => line.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `cache-${tab}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const totals = report.data?.totals;
  const topSite = levels.siteGroups[0];
  const restStats = topSite ? sumCache(hours.filter((row) => row.siteId !== Number(topSite.id))) : null;
  const topPromptShare = topSite && totals ? formatPercentFloor(topSite.stats.prompt, totals.prompt, locale, 1) : DASH;
  const topNetShare = topSite && totals ? decimalSharePercent(topSite.stats.netSavedUsd, totals.netSavedUsd, locale, 1) : DASH;
  const restRate = restStats ? cacheFormat(restStats, 'rate', locale) : DASH;
  const writeShare = totals ? formatPercentFloor(totals.cacheCreation, totals.prompt, locale, 2) : DASH;
  const coverageDenominator = totals ? totals.matched + totals.unpriced + totals.pending + totals.unknown : 0;
  const rangeLabel = controller.range.preset === '7d' ? t('common:filter.preset7d') : controller.range.preset === '30d' ? t('common:filter.preset30d') : t('studio.range.current');
  const sideTitle = tab === 'overview' ? '' : tab === 'key' ? keyModeLabel : t(SIDE_KEYS[tab]);
  const levelTitle = tab === 'overview' ? '' : t(LEVEL_TITLE_KEYS[tab]);
  const levelSubtitle = tab === 'site'
    ? t('studio.level.site.subtitle', { count: levels.siteGroups.length })
    : tab === 'account'
      ? t('studio.level.account.subtitle', { site: siteGroup?.name ?? DASH })
      : tab === 'key'
        ? t('studio.level.key.subtitle', { account: accountGroup?.name ?? DASH, key: keyModeLabel })
        : tab === 'model'
          ? t('studio.level.model.subtitle', { key: keyGroup?.name ?? DASH })
          : '';

  const toolbar = <div className="cs-toolbar">
    <Segmented<StudioTab> className="cs-tabs" aria-label={t('studio.tabs.label')} value={tab} options={tabOptions} onChange={chooseTab} />
    <div className="cs-toolbar-right">
      <Segmented<RangeChoice> size="small" aria-label={t('common:filter.preset')} value={rangeValue} options={rangeOptions}
        onChange={(value) => { if (value !== 'current') controller.setPreset(value); }} />
      <Segmented<KeyLens> size="small" aria-label={t('studio.keyMode.label')} value={keyMode} options={keyModeOptions} onChange={chooseKeyMode} />
      <Button size="small" icon={<DownloadOutlined />} onClick={exportCurrent} disabled={!groups.length}>{t('studio.export')}</Button>
      <Button size="small" icon={<ReloadOutlined />} loading={report.isFetching} onClick={() => void report.refetch()}>{t('common:action.refresh')}</Button>
    </div>
  </div>;

  if (report.isLoading) {
    return <div className="mh-cache-studio">{toolbar}<Skeleton active paragraph={{ rows: 12 }} /></div>;
  }
  if (report.isError) {
    return <div className="mh-cache-studio">{toolbar}<ReportError title={t('error.report')} error={report.error} onRetry={() => void report.refetch()} retrying={report.isFetching} /></div>;
  }
  if (!report.data || !hours.length || !days.length) {
    return <div className="mh-cache-studio">{toolbar}<Alert type="info" showIcon message={t('studio.empty.title')} description={t('studio.empty.description')} /></div>;
  }

  return <div className="mh-cache-studio">
    {toolbar}

    {tab === 'overview' && <section className="cs-overview" aria-labelledby="cs-overview-title">
      <div className="cs-overview-head">
        <div>
          <h2 id="cs-overview-title">{t('studio.overview.title')}</h2>
          <p>{t('studio.overview.subtitle')}</p>
        </div>
        <span className="cs-meta">{rangeLabel} · {t('studio.overview.days', { count: days.length })}</span>
      </div>
      <div className="cs-kpis">
        <MetricCard label={t('card.hitRate')} hint={t('card.hitRateHint')} value={cacheFormat(totals!, 'rate', locale)}
          note={t('card.hitRateNote', { cacheRead: formatNumber(totals!.cacheRead, locale), prompt: formatNumber(totals!.prompt, locale) })} />
        <MetricCard label={t('card.netSaved')} hint={t('card.netSavedHint')} value={cacheFormat(totals!, 'netSavedUsd', locale)}
          note={t('card.netSavedNote', { gross: cacheFormat(totals!, 'grossSavedUsd', locale), premium: cacheFormat(totals!, 'writePremiumUsd', locale), rows: formatNumber(totals!.savingsRows, locale), missing: formatNumber(Math.max(0, totals!.matched - totals!.savingsRows), locale) })} />
        <MetricCard label={t('card.cacheCost')} hint={t('card.cacheCostHint')} value={cacheFormat(totals!, 'cacheCostUsd', locale)}
          note={t('card.cacheCostNote', { read: cacheFormat(totals!, 'cacheReadCostUsd', locale), creation: cacheFormat(totals!, 'cacheCreationCostUsd', locale) })} />
        <MetricCard label={t('card.coverage')} hint={t('card.coverageHint')} value={cacheFormat(totals!, 'coverage', locale)}
          note={t('card.coverageNote', { matched: formatNumber(totals!.matched, locale), denominator: formatNumber(coverageDenominator, locale) })} />
      </div>
      <div className="cs-overview-grid">
        <div className="cs-chart-wrap">{overviewSpec ? <CacheCharts charts={[overviewSpec]} height={280} /> : <Alert type="info" showIcon message={t('studio.noHours')} />}</div>
        <section className="cs-panel" aria-label={t('studio.overview.siteList')}>
          <div className="cs-panel-head"><h3>{t('studio.overview.siteList')}</h3><span>{t('studio.overview.siteCount', { count: levels.siteGroups.length })}</span></div>
          <div className="cs-site-head">
            <span>{t('studio.siteList.site')}</span><span>{t('studio.siteList.hit')}</span><span>{t('studio.siteList.prompt')}</span><span>{t('studio.siteList.netSaved')}</span><span>{t('studio.siteList.trend')}</span>
          </div>
          {levels.siteGroups.map((group, index) => <button key={String(group.id)} type="button" className="cs-site-row" onClick={() => setExtras({ PathSite: String(group.id), PathAccount: undefined, PathKey: undefined, Tab: 'account' })}>
            <span className="cs-site-name">{group.name}</span>
            <span className="cs-site-hit">{cacheFormat(group.stats, 'rate', locale)}</span>
            <span className="cs-site-prompt">{compactNumber(group.stats.prompt, locale)}</span>
            <span className="cs-site-net">{cacheFormat(group.stats, 'netSavedUsd', locale)}</span>
            <span className="cs-site-spark"><Sparkline values={dailyRates(group.rows, days)} color={cacheHitColor(index)} /></span>
          </button>)}
        </section>
      </div>
      <div className="cs-findings">
        {topSite && <>
          <div className="cs-finding"><span className="cs-finding-index">01</span><div><b>{t('studio.overview.findings.topSiteTitle')}</b><p>{t('studio.overview.findings.topSite', { site: topSite.name, promptShare: topPromptShare, netShare: topNetShare })}</p></div></div>
          <div className="cs-finding"><span className="cs-finding-index">02</span><div><b>{t('studio.overview.findings.restTitle')}</b><p>{t('studio.overview.findings.rest', { site: topSite.name, rate: restRate })}</p></div></div>
          <div className="cs-finding"><span className="cs-finding-index">03</span><div><b>{t('studio.overview.findings.writeTitle')}</b><p>{t('studio.overview.findings.write', { share: writeShare, premium: cacheFormat(totals!, 'writePremiumUsd', locale) })}</p></div></div>
        </>}
      </div>
    </section>}

    {tab !== 'overview' && <section className="cs-level" aria-labelledby="cs-level-title">
      <div className="cs-level-head">
        <div>
          <div className="cs-kicker">{rangeLabel}</div>
          <h2 id="cs-level-title">{levelTitle}</h2>
          <p>{levelSubtitle}</p>
        </div>
        {tab !== 'site' && <div className="cs-path">
          <label><span>{t('studio.path.site')}</span><Select size="small" value={levels.siteId} options={levels.siteGroups.map((group) => ({ value: Number(group.id), label: group.name }))} onChange={chooseSite} /></label>
          {(tab === 'key' || tab === 'model') && <label><span>{t('studio.path.account')}</span><Select size="small" value={levels.accountId} options={levels.accountGroups.map((group) => ({ value: Number(group.id), label: group.name }))} onChange={chooseAccount} /></label>}
          {tab === 'model' && <label><span>{keyModeLabel}</span><Select size="small" value={levels.keyId} options={levels.keyGroups.map((group) => ({ value: Number(group.id), label: group.name }))} onChange={chooseKey} /></label>}
        </div>}
      </div>
      <div className="cs-level-grid">
        <div className="cs-chart-wrap">{levelSpec ? <CacheCharts charts={[levelSpec]} height={300} /> : <Alert type="info" showIcon message={t('studio.noHours')} />}</div>
        <section className="cs-panel" aria-label={sideTitle}>
          <div className="cs-panel-head"><h3>{sideTitle}</h3><span>{t('studio.side.count', { count: groups.length })}</span></div>
          <div className="cs-side-list">
            {groups.map((group, index) => <GroupRow key={String(group.id)} group={group} days={days} locale={locale} index={index}
              selected={selectedId !== undefined && Number(group.id) === selectedId}
              onSelect={nextTab ? () => drill(group) : undefined} />)}
          </div>
          {nextTab && <p className="cs-side-hint">{t('studio.hint.next', { next: nextLabel })}</p>}
        </section>
      </div>
    </section>}
  </div>;
}

export default function CachePage() {
  const [params] = useSearchParams();
  return params.get('cacheLegacy') === '1' ? <CacheLegacyPage /> : <CacheStudioPage />;
}

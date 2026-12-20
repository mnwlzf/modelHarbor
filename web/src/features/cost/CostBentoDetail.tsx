import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Drawer, Skeleton } from 'antd';
import { ArrowLeftOutlined, CloseOutlined } from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { ConsumptionDay, ConsumptionGroup, ConsumptionReport, ConsumptionTotals } from '@/api/types';
import { DASH, formatCoverage } from '@/lib/format';
import { ReportError } from './report-parts';
import type { ReportFilterController } from './use-report-filters';
import {
  SEGMENT_META, activeDays, dayStateKey, discountRateOf, effectiveRateOf,
  money, number, rate, savedOf, segmentMeta, share, shortDay, siteColor, unitPrice,
  weekday, type DetailState, type DetailTab, type SegmentKey,
} from './cost-bento-utils';

interface DetailProps {
  open: boolean;
  detail: DetailState;
  setDetail: Dispatch<SetStateAction<DetailState>>;
  onClose: () => void;
  report?: ConsumptionReport;
  controller: ReportFilterController;
}

interface Shared {
  t: TFunction<'cost'>;
  locale: string;
}

const TABS: readonly { key: DetailTab; labelKey: string }[] = [
  { key: 'days', labelKey: 'bento.detail.tabDays' },
  { key: 'sites', labelKey: 'bento.detail.tabSites' },
  { key: 'models', labelKey: 'bento.detail.tabModels' },
  { key: 'accounts', labelKey: 'bento.detail.tabAccounts' },
  { key: 'segments', labelKey: 'bento.detail.tabSegments' },
  { key: 'keys', labelKey: 'bento.detail.tabKeys' },
  { key: 'tokens', labelKey: 'bento.detail.tabTokens' },
  { key: 'matrix', labelKey: 'bento.detail.tabMatrix' },
];

function dayLabel(day: ConsumptionDay, locale: string): string {
  return `${shortDay(day.day)} · ${weekday(day.day, locale)}`;
}

function segmentDescription(key: SegmentKey, t: TFunction<'cost'>): string {
  switch (key) {
    case 'input': return t('bento.segments.inputDesc');
    case 'cacheRead': return t('bento.segments.cacheReadDesc');
    case 'output': return t('bento.segments.outputDesc');
    default: return t('bento.segments.cacheCreationDesc');
  }
}

function Empty({ title, body }: { title: string; body?: string }) {
  return <div className="detail-empty"><b>{title}</b>{body ? <span>{body}</span> : null}</div>;
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="detail-section">
      <div className="detail-section__head"><h3>{title}</h3>{hint ? <span>{hint}</span> : null}</div>
      {children}
    </section>
  );
}

function BackBar({ label, onBack }: { label: string; onBack: () => void }) {
  return <button type="button" className="detail-back" onClick={onBack}><ArrowLeftOutlined aria-hidden /> {label}</button>;
}

function Head({ eyebrow, title, sub, model }: { eyebrow: ReactNode; title: ReactNode; sub?: ReactNode; model?: boolean }) {
  return (
    <div className="detail-head">
      <div className="detail-eyebrow">{eyebrow}</div>
      <h2 className={`detail-title${model ? ' detail-title--model' : ''}`} id="mhb-detail-title">{title}</h2>
      {sub ? <p className="detail-sub">{sub}</p> : null}
    </div>
  );
}

function StatPill({ label, state }: { label: string; state: string }) {
  return <span className={`state-pill${state === 'today' ? ' is-today' : ''}`}>{label}</span>;
}

function Kpis({ totals, t, locale }: Shared & { totals?: ConsumptionTotals }) {
  const cells = [
    { label: t('bento.common.combined'), value: money(totals?.combinedActualUsd, locale), primary: true },
    { label: t('bento.common.business'), value: money(totals?.actualUsd, locale) },
    { label: t('bento.common.probe'), value: money(totals?.probe.actualUsd, locale) },
    { label: t('bento.common.listed'), value: money(totals?.listedUsd, locale) },
    { label: t('bento.common.saved'), value: money(savedOf(totals), locale) },
    { label: t('bento.common.discount'), value: totals ? discountRateOf(totals, locale) : DASH },
    { label: t('bento.common.effectiveRate'), value: totals ? effectiveRateOf(totals, locale) : DASH },
    { label: t('bento.common.coverage'), value: totals ? formatCoverage(totals, locale) : DASH },
  ];
  return (
    <div className="detail-kpis">
      {cells.map((cell) => (
        <div key={cell.label} className={`detail-kpi${cell.primary ? ' is-primary' : ''}`}>
          <span>{cell.label}</span><b>{cell.value}</b>
        </div>
      ))}
    </div>
  );
}

function Counts({ totals, t, locale }: Shared & { totals?: ConsumptionTotals }) {
  return (
    <div className="detail-counts">
      <span>{t('bento.common.matched')} <b>{number(totals?.matched, locale)}</b></span>
      <span>{t('bento.common.pending')} <b className="is-warning">{number(totals?.pending, locale)}</b></span>
      <span>{t('bento.common.unknown')} <b>{number(totals?.unknown, locale)}</b></span>
      <span>{t('bento.common.coverage')} <b>{totals ? formatCoverage(totals, locale) : DASH}</b></span>
    </div>
  );
}

function TokenStrip({ totals, t, locale }: Shared & { totals?: ConsumptionTotals }) {
  const cells = [
    { label: t('bento.detail.tokenInput'), value: totals?.input },
    { label: t('bento.detail.tokenCacheRead'), value: totals?.cacheRead },
    { label: t('bento.detail.tokenOutput'), value: totals?.output },
    { label: t('bento.detail.tokenCacheWrite'), value: totals?.cacheCreation },
  ];
  return (
    <div className="detail-tokens">
      {cells.map((cell) => (
        <div key={cell.label}><span>{cell.label}</span><b>{number(cell.value, locale)}</b></div>
      ))}
    </div>
  );
}

function SegTiles({ totals, t, locale, onPick }: Shared & { totals?: ConsumptionTotals; onPick?: (key: SegmentKey) => void }) {
  if (!totals) return null;
  if (totals.listedUsd === null) {
    return <Empty title={t('bento.detail.noListed')} body={t('bento.detail.noListedBody')} />;
  }
  return (
    <div className="detail-seg-grid">
      {SEGMENT_META.map((meta) => {
        const amount = totals[meta.amountField];
        const tokens = totals[meta.tokenField];
        const content = (
          <>
            <span className="detail-seg-name"><i className="site-dot" style={{ background: meta.color }} />{t(meta.labelKey)}</span>
            <b>{money(amount, locale)}</b>
            <small>{share(amount, totals.listedUsd, locale)} · {number(tokens, locale)} tokens · {unitPrice(amount, tokens, locale)}/M</small>
          </>
        );
        return onPick ? (
          <button key={meta.key} type="button" className="detail-seg-tile" onClick={() => onPick(meta.key)}>{content}</button>
        ) : (
          <div key={meta.key} className="detail-seg-tile is-static">{content}</div>
        );
      })}
    </div>
  );
}

function AccountsTable({ accounts, total, t, locale }: Shared & { accounts: ConsumptionGroup[]; total: string | null }) {
  if (!accounts.length) return <Empty title={t('bento.detail.noAccounts')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--accounts">
        <span>{t('bento.common.account')}</span><span className="num">{t('bento.common.combined')}</span><span className="num">{t('bento.common.business')}</span><span className="num">{t('bento.common.probe')}</span><span className="num">{t('bento.common.share')}</span><span className="num">{t('bento.common.requests')}</span><span className="num">{t('bento.common.pending')}</span>
      </div>
      {accounts.map((account) => (
        <div key={`${account.siteId}-${account.accountId || account.id}`} className="detail-row detail-row--accounts">
          <span className="detail-bar-row__name"><i className="site-dot" style={{ background: siteColor(account.siteId) }} /><span><b>{account.name}</b><small>{account.detail}</small></span></span>
          <span className="num">{money(account.combinedActualUsd, locale)}</span><span className="num">{money(account.actualUsd, locale)}</span><span className="num">{money(account.probe.actualUsd, locale)}</span><span className="num">{share(account.combinedActualUsd, total, locale)}</span><span className="num">{number(account.requests, locale)}</span><span className="num">{number(account.pending, locale)}</span>
        </div>
      ))}
    </div>
  );
}

function KeysTable({ keys, actual, t, locale }: Shared & { keys: ConsumptionGroup[]; actual: string | null }) {
  if (!keys.length) return <Empty title={t('bento.detail.noKeys')} body={t('bento.detail.noKeysBody')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--keys">
        <span>{t('bento.common.distributionKey')}</span><span className="num">{t('bento.common.business')}</span><span className="num">{t('bento.common.share')}</span><span className="num">{t('bento.common.requests')}</span><span className="num">{t('bento.common.pending')}</span><span className="num">{t('bento.common.unknown')}</span>
      </div>
      {keys.map((key) => (
        <div key={`${key.keyId || key.id}-${key.name}`} className="detail-row detail-row--keys">
          <span className="detail-model-name"><b>{key.name}</b><small>{key.detail}</small></span><span className="num">{money(key.actualUsd, locale)}</span><span className="num">{share(key.actualUsd, actual, locale)}</span><span className="num">{number(key.requests, locale)}</span><span className="num">{number(key.pending, locale)}</span><span className="num">{number(key.unknown, locale)}</span>
        </div>
      ))}
    </div>
  );
}

function TokensTable({ tokens, combined, t, locale }: Shared & { tokens: ConsumptionGroup[]; combined: string | null }) {
  if (!tokens.length) return <Empty title={t('bento.detail.noTokens')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--tokens">
        <span>{t('bento.common.upstreamToken')}</span><span className="num">{t('bento.common.combined')}</span><span className="num">{t('bento.common.share')}</span><span className="num">{t('bento.common.requests')}</span><span className="num">{t('bento.common.pending')}</span>
      </div>
      {tokens.map((token) => (
        <div key={`${token.tokenId || token.id}-${token.name}`} className="detail-row detail-row--tokens">
          <span className="detail-token-name"><b>{token.name}</b><small>{token.detail}</small></span><span className="num">{money(token.combinedActualUsd, locale)}</span><span className="num">{share(token.combinedActualUsd, combined, locale)}</span><span className="num">{number(token.requests, locale)}</span><span className="num">{number(token.pending, locale)}</span>
        </div>
      ))}
    </div>
  );
}

function GroupBar({
  name, sub, amount, shareValue, color, onClick, label,
}: { name: string; sub?: string; amount: string; shareValue: string; color?: string; onClick?: () => void; label?: string }) {
  const content = (
    <>
      <span className="detail-bar-row__name">{color ? <i className="site-dot" style={{ background: color }} /> : null}<span><b>{name}</b>{sub ? <small>{sub}</small> : null}</span></span>
      <span className="detail-bar-row__bar" aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, Number.isFinite(Number(shareValue)) ? Number(shareValue) : 0))}%` }} /></span>
      <b className="detail-bar-row__amt">{amount}</b><span className="detail-bar-row__share">{shareValue === DASH ? DASH : `${shareValue}%`}</span>
    </>
  );
  return onClick ? (
    <button type="button" className="detail-bar-row is-action" onClick={onClick} aria-label={label}>{content}</button>
  ) : (
    <div className="detail-bar-row is-static">{content}</div>
  );
}

function ModelBars({ models, total, t, locale, onPick }: Shared & { models: ConsumptionGroup[]; total: string | null; onPick: (name: string) => void }) {
  if (!models.length) return <Empty title={t('bento.detail.noModels')} body={t('bento.detail.noModelsBody')} />;
  return (
    <>
      {models.map((model) => {
        return (
          <GroupBar key={model.name} name={model.name} amount={money(model.combinedActualUsd, locale)} shareValue={share(model.combinedActualUsd, total, locale)} sub={t('bento.detail.modelSub', { requests: number(model.requests, locale), pending: number(model.pending, locale) })} onClick={() => onPick(model.name)} label={t('bento.detail.openModel', { name: model.name })} />
        );
      })}
    </>
  );
}

function DayTable({ days, total, t, locale, onPick }: Shared & { days: ConsumptionDay[]; total: string | null; onPick: (day: string) => void }) {
  if (!days.length) return <Empty title={t('bento.detail.noDays')} body={t('bento.detail.noDaysBody')} />;
  return (
    <>
      <div className="detail-list">
        <div className="detail-row detail-row--head detail-row--days"><span>{t('bento.common.date')}</span><span>{t('bento.common.status')}</span><span className="num">{t('bento.common.combined')}</span><span className="num">{t('bento.common.business')}</span><span className="num">{t('bento.common.probe')}</span><span className="num">{t('bento.common.listed')}</span><span className="num">{t('bento.common.pending')}</span></div>
        {days.map((day) => (
          <button key={day.day} type="button" className="detail-row detail-row--days is-action" onClick={() => onPick(day.day)} aria-label={t('bento.detail.openDay', { day: dayLabel(day, locale) })}>
            <span className="detail-day"><b>{shortDay(day.day)}</b><small>{weekday(day.day, locale)}</small></span><span><StatPill label={t(dayStateKey(day.state))} state={day.state} /></span><span className="num">{money(day.combinedActualUsd, locale)}</span><span className="num">{money(day.actualUsd, locale)}</span><span className="num">{money(day.probe.actualUsd, locale)}</span><span className="num">{money(day.listedUsd, locale)}</span><span className="num">{number(day.pending, locale)}</span>
          </button>
        ))}
      </div>
      <p className="detail-footnote">{t('bento.detail.daysFoot', { total: money(total, locale) })}</p>
    </>
  );
}

function SitesTable({ sites, total, t, locale, onPick }: Shared & { sites: ConsumptionGroup[]; total: string | null; onPick: (siteId: number) => void }) {
  if (!sites.length) return <Empty title={t('bento.detail.noSites')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--sites"><span>{t('bento.common.site')}</span><span className="num">{t('bento.common.combined')}</span><span className="num">{t('bento.common.business')}</span><span className="num">{t('bento.common.probe')}</span><span className="num">{t('bento.common.share')}</span><span className="num">{t('bento.common.pending')}</span></div>
      {sites.map((site) => (
        <button key={site.id} type="button" className="detail-row detail-row--sites is-action" onClick={() => onPick(site.id)} aria-label={t('bento.detail.openSite', { name: site.name })}>
          <span className="detail-bar-row__name"><i className="site-dot" style={{ background: siteColor(site.id) }} /><span><b>{site.name}</b><small>{t('bento.detail.siteSub', { matched: number(site.matched, locale), pending: number(site.pending, locale) })}</small></span></span>
          <span className="num">{money(site.combinedActualUsd, locale)}</span><span className="num">{money(site.actualUsd, locale)}</span><span className="num">{money(site.probe.actualUsd, locale)}</span><span className="num">{share(site.combinedActualUsd, total, locale)}</span><span className="num">{number(site.pending, locale)}</span>
        </button>
      ))}
    </div>
  );
}

function ModelList({ models, total, t, locale, onPick }: Shared & { models: ConsumptionGroup[]; total: string | null; onPick: (name: string) => void }) {
  if (!models.length) return <Empty title={t('bento.detail.noModels')} body={t('bento.detail.noModelsBody')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--models"><span>{t('bento.common.model')}</span><span className="num">{t('bento.common.combined')}</span><span className="num">{t('bento.common.business')}</span><span className="num">{t('bento.common.share')}</span><span className="num">{t('bento.common.requests')}</span><span className="num">{t('bento.common.pending')}</span></div>
      {models.map((model) => (
        <button key={model.name} type="button" className="detail-row detail-row--models is-action" onClick={() => onPick(model.name)} aria-label={t('bento.detail.openModel', { name: model.name })}>
          <span className="detail-model-name" title={model.name}>{model.name}</span><span className="num">{money(model.combinedActualUsd, locale)}</span><span className="num">{money(model.actualUsd, locale)}</span><span className="num">{share(model.combinedActualUsd, total, locale)}</span><span className="num">{number(model.requests, locale)}</span><span className="num">{number(model.pending, locale)}</span>
        </button>
      ))}
    </div>
  );
}

function SegmentsTable({ totals, t, locale, onPick }: Shared & { totals?: ConsumptionTotals; onPick: (key: SegmentKey) => void }) {
  if (!totals || totals.listedUsd === null) return <Empty title={t('bento.detail.noListed')} body={t('bento.detail.noListedBody')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--segments"><span>{t('bento.common.segment')}</span><span className="num">{t('bento.common.standardCost')}</span><span className="num">{t('bento.common.share')}</span><span className="num">Tokens</span><span className="num">{t('bento.common.unitPrice')}</span></div>
      {SEGMENT_META.map((meta) => {
        const amount = totals[meta.amountField];
        const tokens = totals[meta.tokenField];
        return (
          <button key={meta.key} type="button" className="detail-row detail-row--segments is-action" onClick={() => onPick(meta.key)} aria-label={t('bento.detail.openSegment', { name: t(meta.labelKey) })}>
            <span className="detail-seg-name"><i className="site-dot" style={{ background: meta.color }} />{t(meta.labelKey)}</span><span className="num">{money(amount, locale)}</span><span className="num">{share(amount, totals.listedUsd, locale)}</span><span className="num">{number(tokens, locale)}</span><span className="num">{unitPrice(amount, tokens, locale)}</span>
          </button>
        );
      })}
    </div>
  );
}

function MatrixTable({ title, hint, firstHead, columns, rows, totalLabel, totalRow, totalValue, t, locale }: Shared & {
  title: string; hint: string; firstHead: string; columns: string[];
  rows: { key: string; name: string; color?: string; cells: (string | null)[]; total: string | null }[];
  totalLabel: string; totalRow: (string | null)[]; totalValue: string | null;
}) {
  const template = `minmax(190px, 1.6fr) repeat(${columns.length}, minmax(82px, 1fr)) 96px`;
  return (
    <section className="detail-section">
      <div className="detail-section__head"><h3>{title}</h3><span>{hint}</span></div>
      {rows.length ? (
        <div className="matrix-scroll">
          <div className="mx-table">
            <div className="mx-row mx-row--head" style={{ gridTemplateColumns: template }}><span>{firstHead}</span>{columns.map((column) => <span key={column} className="mx-cell">{column}</span>)}<span className="mx-total">{t('bento.common.total')}</span></div>
            {rows.map((row) => (
              <div key={row.key} className="mx-row" style={{ gridTemplateColumns: template }}>
                <span className="mx-name" title={row.name}>{row.color ? <i className="site-dot" style={{ background: row.color, marginRight: 6 }} /> : null}{row.name}</span>
                {row.cells.map((cell, index) => <span key={`${row.key}-${columns[index]}`} className="mx-cell">{money(cell, locale)}</span>)}
                <b className="mx-total">{money(row.total, locale)}</b>
              </div>
            ))}
            <div className="mx-row mx-row--sum" style={{ gridTemplateColumns: template }}>
              <span className="mx-name">{totalLabel}</span>{totalRow.map((cell, index) => <span key={`sum-${columns[index]}`} className="mx-cell">{money(cell, locale)}</span>)}<b className="mx-total">{money(totalValue, locale)}</b>
            </div>
          </div>
        </div>
      ) : <Empty title={t('bento.detail.matrixEmpty')} body={t('bento.detail.matrixEmptyBody')} />}
      <p className="detail-footnote">{t('bento.detail.matrixFoot')}</p>
    </section>
  );
}

export default function CostBentoDetail({ open, detail, setDetail, onClose, report, controller }: DetailProps) {
  const { t, i18n } = useTranslation('cost');
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const days = activeDays(report?.days ?? []);
  const totals = report?.totals;
  const groups = {
    sites: report?.sites ?? [],
    models: (report?.models ?? []).filter((item) => item.combinedActualUsd !== null),
    accounts: report?.accounts ?? [],
    keys: report?.keys ?? [],
    tokens: report?.tokens ?? [],
  };
  const needsDays = open && (detail.view === 'day' || detail.view === 'segment' || (detail.view === 'explorer' && detail.tab === 'matrix'));
  const dayKeys = days.map((day) => day.day);
  const dayQueries = useQueries({
    queries: dayKeys.map((day) => ({
      queryKey: ['consumption', 'bento-day', controller.query, day],
      queryFn: () => api.consumption({ ...controller.query, start: day, end: day }),
      enabled: needsDays,
      staleTime: 20_000,
    })),
  });
  const dayReports = new Map<string, ConsumptionReport>();
  dayKeys.forEach((day, index) => {
    const data = dayQueries[index]?.data;
    if (data) dayReports.set(day, data);
  });
  const dayLoading = needsDays && dayQueries.some((query) => query.isLoading);
  const dayError = needsDays ? dayQueries.find((query) => query.isError) : undefined;
  const retryDays = () => { for (const query of dayQueries) if (query.isError) void query.refetch(); };

  // A model file is always the all-upstream view for the current date window;
  // entity filters still apply to the current-scope slice note shown above it.
  const modelBaseQuery = { ...controller.query };
  delete modelBaseQuery.siteId;
  delete modelBaseQuery.accountId;
  delete modelBaseQuery.tokenId;
  delete modelBaseQuery.keyId;
  delete modelBaseQuery.model;
  const modelQuery = useQuery({
    queryKey: ['consumption', 'bento-model', modelBaseQuery, detail.model],
    queryFn: () => api.consumption({ ...modelBaseQuery, model: detail.model }),
    enabled: open && detail.view === 'model' && Boolean(detail.model),
    staleTime: 20_000,
  });
  const siteQuery = useQuery({
    queryKey: ['consumption', 'bento-site', controller.query, detail.siteId],
    queryFn: () => api.consumption({ ...controller.query, siteId: detail.siteId }),
    enabled: open && detail.view === 'site' && detail.siteId !== undefined,
    staleTime: 20_000,
  });

  const openTab = (tab: DetailTab) => setDetail((current) => ({ ...current, view: 'explorer', tab, parentTab: tab }));
  const back = () => setDetail((current) => ({ ...current, view: 'explorer', tab: current.parentTab }));
  const openDay = (day: string) => setDetail((current) => ({ ...current, view: 'day', day, parentTab: current.view === 'explorer' ? current.tab : current.parentTab }));
  const openModel = (name: string) => setDetail((current) => ({ ...current, view: 'model', model: name, parentTab: current.view === 'explorer' ? current.tab : current.parentTab }));
  const openSite = (siteId: number) => setDetail((current) => ({ ...current, view: 'site', siteId, parentTab: current.view === 'explorer' ? current.tab : current.parentTab }));
  const openSegment = (segment: SegmentKey) => setDetail((current) => ({ ...current, view: 'segment', segment, parentTab: current.view === 'explorer' ? current.tab : current.parentTab }));

  const tabCount = (key: DetailTab): string => {
    switch (key) {
      case 'days': return number(days.length, locale);
      case 'sites': return number(groups.sites.length, locale);
      case 'models': return number(groups.models.length, locale);
      case 'accounts': return number(groups.accounts.length, locale);
      case 'segments': return '4';
      case 'keys': return number(groups.keys.length, locale);
      case 'tokens': return number(groups.tokens.length, locale);
      case 'matrix': return number(groups.models.length, locale);
      default: return '';
    }
  };

  const loadingBlock = <div className="detail-loading"><Skeleton active paragraph={{ rows: 7 }} /></div>;
  const errorBlock = (error: unknown, retry: () => void, retrying: boolean) => (
    <ReportError title={t('bento.detail.loadFailed')} error={error} onRetry={retry} retrying={retrying} />
  );

  const explorerTabs = () => {
    switch (detail.tab) {
      case 'days':
        return <DayTable days={days} total={totals?.combinedActualUsd ?? null} t={t} locale={locale} onPick={openDay} />;
      case 'sites':
        return <SitesTable sites={groups.sites} total={totals?.combinedActualUsd ?? null} t={t} locale={locale} onPick={openSite} />;
      case 'models':
        return <ModelList models={groups.models} total={totals?.combinedActualUsd ?? null} t={t} locale={locale} onPick={openModel} />;
      case 'accounts':
        return <AccountsTable accounts={groups.accounts} total={totals?.combinedActualUsd ?? null} t={t} locale={locale} />;
      case 'segments':
        return <SegmentsTable totals={totals} t={t} locale={locale} onPick={openSegment} />;
      case 'keys':
        return <KeysTable keys={groups.keys} actual={totals?.actualUsd ?? null} t={t} locale={locale} />;
      case 'tokens':
        return <TokensTable tokens={groups.tokens} combined={totals?.combinedActualUsd ?? null} t={t} locale={locale} />;
      case 'matrix':
        if (dayLoading) return loadingBlock;
        if (dayError) return errorBlock(dayError.error, retryDays, dayQueries.some((query) => query.isFetching));
        return (
          <>
            <MatrixTable
              title={t('bento.detail.matrixModelTitle')} hint={t('bento.detail.matrixModelHint')} firstHead={t('bento.common.model')}
              columns={days.map((day) => dayLabel(day, locale))}
              rows={groups.models.map((model) => ({
                key: model.name, name: model.name,
                cells: dayKeys.map((day) => dayReports.get(day)?.models.find((item) => item.name === model.name)?.combinedActualUsd ?? null),
                total: model.combinedActualUsd,
              }))}
              totalLabel={t('bento.common.total')} totalRow={days.map((day) => day.combinedActualUsd)} totalValue={totals?.combinedActualUsd ?? null}
              t={t} locale={locale}
            />
            <MatrixTable
              title={t('bento.detail.matrixSiteTitle')} hint={t('bento.detail.matrixSiteHint')} firstHead={t('bento.common.site')}
              columns={days.map((day) => dayLabel(day, locale))}
              rows={groups.sites.map((site) => ({
                key: String(site.id), name: site.name, color: siteColor(site.id),
                cells: dayKeys.map((day) => dayReports.get(day)?.sites.find((item) => item.id === site.id)?.combinedActualUsd ?? null),
                total: site.combinedActualUsd,
              }))}
              totalLabel={t('bento.common.total')} totalRow={days.map((day) => day.combinedActualUsd)} totalValue={totals?.combinedActualUsd ?? null}
              t={t} locale={locale}
            />
          </>
        );
      default:
        return null;
    }
  };

  const renderExplorer = () => (
    <>
      <Head
        eyebrow={t('bento.detail.explorerEyebrow', { range: controller.range.start === controller.range.end ? controller.range.start : `${controller.range.start} → ${controller.range.end}`, scope: scopeLabel(controller, report, t) })}
        title={t('bento.detail.explorerTitle')}
        sub={t('bento.detail.explorerSub')}
      />
      <div className="detail-tabs" role="tablist" aria-label={t('bento.detail.tabsAria')}>
        {TABS.map((tab) => (
          <button key={tab.key} type="button" role="tab" aria-selected={detail.tab === tab.key} className={`detail-tab${detail.tab === tab.key ? ' is-active' : ''}`} onClick={() => openTab(tab.key)}>
            {t(tab.labelKey)}<span>{tabCount(tab.key)}</span>
          </button>
        ))}
      </div>
      <div className="detail-body" role="tabpanel">{explorerTabs()}</div>
    </>
  );

  const renderDay = () => {
    if (!detail.day) return null;
    if (dayLoading) return <>{loadingBlock}</>;
    if (dayError) return <>{errorBlock(dayError.error, retryDays, dayQueries.some((query) => query.isFetching))}</>;
    const dayReport = dayReports.get(detail.day);
    if (!dayReport) return <><BackBar label={t('bento.detail.back')} onBack={back} /><Empty title={t('bento.detail.noDay')} /></>;
    const day = days.find((item) => item.day === detail.day);
    const dayTotals = dayReport.totals;
    const models = dayReport.models.filter((item) => item.combinedActualUsd !== null);
    return (
      <>
        <BackBar label={t('bento.detail.back')} onBack={back} />
        <Head
          eyebrow={t('bento.detail.dayEyebrow', { scope: scopeLabel(controller, report, t) })}
          title={day ? `${shortDay(day.day)} · ${weekday(day.day, locale)}` : shortDay(detail.day)}
          sub={<>{day ? <StatPill label={t(dayStateKey(day.state))} state={day.state} /> : null} {t('bento.detail.daySub')}</>}
        />
        <Kpis totals={dayTotals} t={t} locale={locale} /><Counts totals={dayTotals} t={t} locale={locale} /><TokenStrip totals={dayTotals} t={t} locale={locale} />
        <Section title={t('bento.detail.modelMix')} hint={t('bento.detail.modelMixHint', { count: number(models.length, locale) })}>
          <ModelBars models={models} total={dayTotals.combinedActualUsd} t={t} locale={locale} onPick={openModel} />
        </Section>
        <Section title={t('bento.detail.siteMix')} hint={t('bento.detail.siteMixHint')}>
          {dayReport.sites.length ? dayReport.sites.map((site) => (
            <GroupBar key={site.id} name={site.name} color={siteColor(site.id)} sub={t('bento.detail.siteSub', { matched: number(site.matched, locale), pending: number(site.pending, locale) })} amount={money(site.combinedActualUsd, locale)} shareValue={share(site.combinedActualUsd, dayTotals.combinedActualUsd, locale)} />
          )) : <Empty title={t('bento.detail.noSites')} />}
        </Section>
        <Section title={t('bento.detail.segmentSection')} hint={t('bento.detail.segmentHint')}>
          <SegTiles totals={dayTotals} t={t} locale={locale} onPick={openSegment} />
        </Section>
        <Section title={t('bento.detail.accountSection')} hint={t('bento.detail.accountCount', { count: number(dayReport.accounts.length, locale) })}>
          <AccountsTable accounts={dayReport.accounts} total={dayTotals.combinedActualUsd} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.keySection')} hint={t('bento.detail.keyCount', { count: number(dayReport.keys.length, locale) })}>
          <KeysTable keys={dayReport.keys} actual={dayTotals.actualUsd} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.tokenSection')} hint={t('bento.detail.tokenCount', { count: number(dayReport.tokens.length, locale) })}>
          <TokensTable tokens={dayReport.tokens} combined={dayTotals.combinedActualUsd} t={t} locale={locale} />
        </Section>
      </>
    );
  };

  const renderModel = () => {
    if (!detail.model) return null;
    if (modelQuery.isLoading) return <>{loadingBlock}</>;
    if (modelQuery.isError || !modelQuery.data) return <>{errorBlock(modelQuery.error, () => void modelQuery.refetch(), modelQuery.isFetching)}</>;
    const modelReport = modelQuery.data;
    const modelTotals = modelReport.totals;
    const currentSlice = groups.models.find((item) => item.name === detail.model);
    const sliceNote = controller.filters.model || controller.hasEntityFilters
      ? <p className="detail-context-note">{t('bento.detail.modelScopeNote', { scope: scopeLabel(controller, report, t), value: currentSlice ? money(currentSlice.combinedActualUsd, locale) : DASH })}</p>
      : null;
    const models = modelReport.models.filter((item) => item.combinedActualUsd !== null);
    return (
      <>
        <BackBar label={t('bento.detail.back')} onBack={back} />
        <Head eyebrow={t('bento.detail.modelEyebrow')} title={detail.model} model sub={t('bento.detail.modelSubText')} />
        {sliceNote}
        <Kpis totals={modelTotals} t={t} locale={locale} /><Counts totals={modelTotals} t={t} locale={locale} /><TokenStrip totals={modelTotals} t={t} locale={locale} />
        <Section title={t('bento.detail.feeStructure')} hint={t('bento.detail.feeStructureHint')}>
          <SegTiles totals={modelTotals} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.siteSection')} hint={t('bento.detail.siteSectionHint')}>
          {modelReport.sites.length ? modelReport.sites.map((site) => (
            <GroupBar key={site.id} name={site.name} color={siteColor(site.id)} sub={t('bento.detail.siteSub', { matched: number(site.matched, locale), pending: number(site.pending, locale) })} amount={money(site.combinedActualUsd, locale)} shareValue={share(site.combinedActualUsd, modelTotals.combinedActualUsd, locale)} />
          )) : <Empty title={t('bento.detail.noSites')} />}
        </Section>
        <Section title={t('bento.detail.daySection')} hint={t('bento.detail.daySectionHint')}>
          <DayReadOnly days={modelReport.days} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.accountSection')} hint={t('bento.detail.accountCount', { count: number(modelReport.accounts.length, locale) })}>
          <AccountsTable accounts={modelReport.accounts} total={modelTotals.combinedActualUsd} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.keySection')} hint={t('bento.detail.keyCount', { count: number(modelReport.keys.length, locale) })}>
          <KeysTable keys={modelReport.keys} actual={modelTotals.actualUsd} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.tokenSection')} hint={t('bento.detail.tokenCount', { count: number(modelReport.tokens.length, locale) })}>
          <TokensTable tokens={modelReport.tokens} combined={modelTotals.combinedActualUsd} t={t} locale={locale} />
        </Section>
      </>
    );
  };

  const renderSite = () => {
    if (detail.siteId === undefined) return null;
    if (siteQuery.isLoading) return <>{loadingBlock}</>;
    if (siteQuery.isError || !siteQuery.data) return <>{errorBlock(siteQuery.error, () => void siteQuery.refetch(), siteQuery.isFetching)}</>;
    const siteReport = siteQuery.data;
    const siteTotals = siteReport.totals;
    const siteName = report?.sites.find((item) => item.id === detail.siteId)?.name ?? siteReport.sites[0]?.name ?? String(detail.siteId);
    const models = siteReport.models.filter((item) => item.combinedActualUsd !== null);
    return (
      <>
        <BackBar label={t('bento.detail.back')} onBack={back} />
        <Head eyebrow={t('bento.detail.siteEyebrow')} title={siteName} sub={t('bento.detail.siteSubText')} />
        <Kpis totals={siteTotals} t={t} locale={locale} /><Counts totals={siteTotals} t={t} locale={locale} /><TokenStrip totals={siteTotals} t={t} locale={locale} />
        <Section title={t('bento.detail.modelMix')} hint={t('bento.detail.modelMixHint', { count: number(models.length, locale) })}>
          <ModelBars models={models} total={siteTotals.combinedActualUsd} t={t} locale={locale} onPick={openModel} />
        </Section>
        <Section title={t('bento.detail.daySection')} hint={t('bento.detail.daySectionHint')}>
          <DayReadOnly days={siteReport.days} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.feeStructure')} hint={t('bento.detail.feeStructureHint')}>
          <SegTiles totals={siteTotals} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.accountSection')} hint={t('bento.detail.accountCount', { count: number(siteReport.accounts.length, locale) })}>
          <AccountsTable accounts={siteReport.accounts} total={siteTotals.combinedActualUsd} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.keySection')} hint={t('bento.detail.keyCount', { count: number(siteReport.keys.length, locale) })}>
          <KeysTable keys={siteReport.keys} actual={siteTotals.actualUsd} t={t} locale={locale} />
        </Section>
        <Section title={t('bento.detail.tokenSection')} hint={t('bento.detail.tokenCount', { count: number(siteReport.tokens.length, locale) })}>
          <TokensTable tokens={siteReport.tokens} combined={siteTotals.combinedActualUsd} t={t} locale={locale} />
        </Section>
      </>
    );
  };

  const renderSegment = () => {
    if (!detail.segment) return null;
    const meta = segmentMeta(detail.segment);
    const amount = totals?.[meta.amountField] ?? null;
    const tokens = totals?.[meta.tokenField] ?? null;
    return (
      <>
        <BackBar label={t('bento.detail.back')} onBack={back} />
        <Head eyebrow={t('bento.detail.segmentEyebrow', { scope: scopeLabel(controller, report, t) })} title={t('bento.detail.segmentTitle', { name: t(meta.labelKey) })} sub={segmentDescription(detail.segment, t)} />
        <div className="detail-kpis detail-kpis--seg">
          <div className="detail-kpi is-primary"><span>{t('bento.common.standardCost')}</span><b>{money(amount, locale)}</b></div>
          <div className="detail-kpi"><span>{t('bento.common.share')}</span><b>{share(amount, totals?.listedUsd, locale)}</b></div>
          <div className="detail-kpi"><span>Tokens</span><b>{number(tokens, locale)}</b></div>
          <div className="detail-kpi"><span>{t('bento.common.unitPrice')}</span><b>{unitPrice(amount, tokens, locale)}</b></div>
          <div className="detail-kpi"><span>{t('bento.common.listed')}</span><b>{money(totals?.listedUsd, locale)}</b></div>
        </div>
        <p className="detail-context-note">{t('bento.detail.segmentNote')}</p>
        <Section title={t('bento.detail.segmentDaily')} hint={t('bento.detail.segmentDailyHint')}>
          {dayLoading ? loadingBlock : dayError ? errorBlock(dayError.error, retryDays, dayQueries.some((query) => query.isFetching)) : (
            <div className="detail-list">
              <div className="detail-row detail-row--head detail-row--seg-days"><span>{t('bento.common.date')}</span><span className="num">{t('bento.common.amount')}</span><span className="num">{t('bento.common.share')}</span><span className="num">Tokens</span></div>
              {days.map((day) => {
                const dayTotals = dayReports.get(day.day)?.totals;
                const dayAmount = dayTotals?.[meta.amountField] ?? null;
                const dayTokens = dayTotals?.[meta.tokenField] ?? null;
                return (
                  <div key={day.day} className="detail-row detail-row--seg-days">
                    <span className="detail-day"><b>{shortDay(day.day)}</b><small>{weekday(day.day, locale)}</small></span><span className="num">{money(dayAmount, locale)}</span><span className="num">{share(dayAmount, dayTotals?.listedUsd, locale)}</span><span className="num">{number(dayTokens, locale)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </Section>
      </>
    );
  };

  const content = detail.view === 'explorer' ? renderExplorer() : detail.view === 'day' ? renderDay() : detail.view === 'model' ? renderModel() : detail.view === 'site' ? renderSite() : renderSegment();

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="min(860px, 100vw)"
      placement="right"
      closable={false}
      title={null}
      rootClassName="mhb-detail-drawer"
      styles={{ header: { display: 'none' }, body: { padding: 0, overflow: 'hidden' } }}
      aria-labelledby="mhb-detail-title"
    >
      <div className="mhb-detail-shell">
        <button type="button" className="mhb-detail-close" onClick={onClose} aria-label={t('bento.detail.close')}><CloseOutlined /></button>
        <div className="mhb-detail-panel">{content}</div>
      </div>
    </Drawer>
  );
}

function DayReadOnly({ days, t, locale }: Shared & { days: ConsumptionDay[] }) {
  const active = activeDays(days);
  if (!active.length) return <Empty title={t('bento.detail.noDays')} body={t('bento.detail.noDaysBody')} />;
  return (
    <div className="detail-list">
      <div className="detail-row detail-row--head detail-row--model-days"><span>{t('bento.common.date')}</span><span className="num">{t('bento.common.combined')}</span><span className="num">{t('bento.common.business')}</span><span className="num">{t('bento.common.probe')}</span><span className="num">{t('bento.common.requests')}</span><span className="num">{t('bento.common.pending')}</span></div>
      {active.map((day) => (
        <div key={day.day} className="detail-row detail-row--model-days">
          <span className="detail-day"><b>{shortDay(day.day)}</b><small>{weekday(day.day, locale)} · {t(dayStateKey(day.state))}</small></span><span className="num">{money(day.combinedActualUsd, locale)}</span><span className="num">{money(day.actualUsd, locale)}</span><span className="num">{money(day.probe.actualUsd, locale)}</span><span className="num">{number(day.requests, locale)}</span><span className="num">{number(day.pending, locale)}</span>
        </div>
      ))}
    </div>
  );
}

function scopeLabel(controller: ReportFilterController, report: ConsumptionReport | undefined, t: TFunction<'cost'>): string {
  const { filters } = controller;
  const names: string[] = [];
  if (filters.siteId !== undefined) names.push(report?.sites.find((item) => item.id === filters.siteId)?.name ?? t('common:filter.siteFallback', { id: filters.siteId }));
  if (filters.accountId !== undefined) names.push(report?.accounts.find((item) => item.id === filters.accountId)?.name ?? t('common:filter.accountFallback', { id: filters.accountId }));
  if (filters.tokenId !== undefined) names.push(report?.tokens.find((item) => item.id === filters.tokenId)?.name ?? t('common:filter.tokenFallback', { id: filters.tokenId }));
  if (filters.keyId !== undefined) names.push(report?.keys.find((item) => item.keyId === filters.keyId)?.name ?? t('common:filter.keyFallback', { id: filters.keyId }));
  if (filters.model) names.push(filters.model);
  return names.length ? names.join(' / ') : t('bento.common.allUpstreams');
}

// FR-UI-011 / Harbor Brief: calm, read-first runtime overview.
// The page composes only HeroUI primitives and the semantic theme tokens. All numbers
// come from the existing read-only admin APIs; unknown stays unknown and is shown as —.

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Skeleton } from '@heroui/react';
import {
  ApiOutlined,
  ArrowRightOutlined,
  CloseOutlined,
  CloudServerOutlined,
  PartitionOutlined,
  ReloadOutlined,
  SendOutlined,
  SyncOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { api } from '@/api/endpoints';
import type { RoutingSnapshot, RoutingSnapshotSite } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import {
  DASH,
  decimalSharePercent,
  formatDateTime,
  formatNumber,
  formatPercentFloor,
  formatRate,
  formatShortTime,
  formatUsd,
  formatUsdValue,
  isoDateTimeInZone,
  todayInZone,
} from '@/lib/format';
import { businessLabel, enumLabel, toggleBusinessState, type BusinessState } from '@/lib/status';
import {
  billingAge,
  clampPercent,
  hourlyAxisLabels,
  hourlySeries,
  pendingSplitPercent,
  probeSlices,
  rangeStart,
  ratioPercent,
  siteProbeEvents,
  siteRouteLoads,
  siteTone,
  summarizeRequests,
  type OverviewRange,
  type ProbeKey,
  type RequestSummaryView,
  type SiteTone,
} from './overview-model';
import './OverviewPage.css';

const CHECKLIST_STORAGE_KEY = 'mh.overview.checklist.dismissed';
const SNAPSHOT_QUERY_KEY = ['model-pool-routing', 'snapshot', '7d'] as const;

type StepState = 'done' | 'todo' | 'unknown';

interface ChecklistStep {
  key: string;
  title: string;
  description: string;
  action: string;
  path: string;
  icon: ReactNode;
  state: StepState;
}

function countStep(loaded: boolean, count: number | null): StepState {
  if (!loaded || count === null) return 'unknown';
  return count > 0 ? 'done' : 'todo';
}

function databaseBusinessState(database: string | undefined): BusinessState | null {
  if (!database) return null;
  if (database === 'ready') return 'available';
  if (database === 'unavailable') return 'blocked';
  return 'pending';
}

function businessDot(state: BusinessState | null): string {
  if (state === 'available') return 'is-ok';
  if (state === 'blocked') return 'is-bad';
  if (state === 'pending') return 'is-warn';
  return 'is-off';
}

function probeColor(key: ProbeKey): string {
  if (key === 'passed') return 'var(--mh-chart-1)';
  if (key === 'failed') return 'var(--mh-hb-orange)';
  if (key === 'retry') return 'var(--mh-hb-gold)';
  return 'var(--mh-hb-track-strong)';
}

function probeLabel(t: TFunction, key: ProbeKey): string {
  if (key === 'passed') return t('probe.passed');
  if (key === 'failed') return t('probe.failed');
  if (key === 'retry') return t('probe.retry');
  return t('probe.pending');
}

function ageLabel(t: TFunction, locale: string, minutes: number | null | undefined): string {
  const age = billingAge(minutes);
  if (!age) return DASH;
  const value = formatNumber(age.amount, locale, age.unit === 'minutes' ? 0 : 1);
  if (age.unit === 'minutes') return t('billing.minutes', { value });
  if (age.unit === 'hours') return t('billing.hours', { value });
  return t('billing.days', { value });
}

function timeText(ms: number, locale: string, timeZone: string): string {
  if (!ms) return DASH;
  return formatShortTime(new Date(ms).toISOString(), locale, timeZone);
}

function siteEvidenceLabel(t: TFunction, locale: string, site: RoutingSnapshotSite): string {
  if (!site.enabled) return t('sites.disabledSite');
  if (!site.accounts) return t('sites.noAccounts');
  return site.passed > 0
    ? t('sites.passedEvidence', { count: formatNumber(site.passed, locale) })
    : t('sites.noPassed');
}

function SiteDrawer({
  snapshot, siteId, locale, timeZone, t, onClose,
}: {
  snapshot: RoutingSnapshot;
  siteId: number;
  locale: string;
  timeZone: string;
  t: TFunction;
  onClose: () => void;
}) {
  const site = snapshot.sites.find((item) => item.id === siteId);
  if (!site) return null;
  const tone = siteTone(site);
  const routes = siteRouteLoads(snapshot, site.name);
  const events = siteProbeEvents(snapshot, site.name, 5);
  const num = (value: number | null | undefined) => formatNumber(value, locale);
  const evidence = tone === 'off'
    ? (!site.enabled ? t('drawer.disabled') : t('sites.noAccounts'))
    : tone === 'warn' ? t('sites.noPassed') : t('sites.passedEvidence', { count: num(site.passed) });
  const water = site.enabled && site.accounts === 1 && site.balance !== null
    ? t('drawer.waterSingle', {
        balance: formatUsdValue(site.balance, locale, { minFractionDigits: 2, maxFractionDigits: 2 }),
        today: formatUsdValue(site.todayActualCost, locale, { minFractionDigits: 2, maxFractionDigits: 2 }),
        concurrency: num(site.concurrency),
      })
    : t('drawer.waterMulti');
  const rates = site.rates.length > 0
    ? site.rates.map((rate) => rate === null ? DASH : `×${formatRate(rate, locale)}`).join(' / ')
    : DASH;
  return createPortal(
    <div className="mh-hb-overlay mh-hb-drawer-layer">
      <div className="mh-hb-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="mh-hb-drawer" role="dialog" aria-modal="true" aria-labelledby="mh-hb-drawer-title">
        <header className="mh-hb-drawer-head">
          <h2 id="mh-hb-drawer-title">{t('drawer.title', { name: site.name })}</h2>
          <button type="button" className="mh-hb-close" onClick={onClose} aria-label={t('drawer.close')} autoFocus>
            <CloseOutlined aria-hidden="true" />
          </button>
        </header>
        <div className="mh-hb-drawer-body">
          <div className={`mh-hb-drawer-hero is-${tone}`}>
            <span className="mh-hb-drawer-orb" aria-hidden="true">{site.name.slice(0, 1).toUpperCase()}</span>
            <div>
              <strong>{site.name}</strong>
              <span>{t('drawer.subtitle', {
                id: site.id, platform: site.platform,
                state: site.enabled ? t('drawer.enabled') : t('drawer.disabled'),
                evidence,
              })}</span>
            </div>
          </div>
          <div className="mh-hb-drawer-stats">
            <div><span>{t('drawer.accountsKeys')}</span><b>{t('drawer.accountsKeysValue', { accounts: num(site.accounts), tokens: num(site.tokensTotal) })}</b><em>{t('drawer.keysEnabled', { count: num(site.tokensEnabled) })}</em></div>
            <div><span>{t('drawer.lanesRoutes')}</span><b>{t('drawer.lanesRoutesValue', { lanes: num(site.lanes), routes: num(routes.length) })}</b><em>{site.attempts > 0 ? t('drawer.attempts', { count: num(site.attempts) }) : t('drawer.noAttempts')}</em></div>
            <div><span>{t('drawer.probes')}</span><b>{num(site.probes)}</b><em>{t('drawer.passedRecords', { count: num(site.passed) })}</em></div>
          </div>
          <div className="mh-hb-drawer-note">
            {water}<br />
            {site.syncedAt ? t('drawer.synced', { time: timeText(Date.parse(site.syncedAt), locale, timeZone) }) : t('drawer.notSynced')}<br />
            {t('drawer.rates', { rates })}
          </div>
          <h3 className="mh-hb-drawer-h3">{t('drawer.routesTitle', { count: num(routes.length) })}</h3>
          {routes.length > 0 ? (
            <table className="mh-hb-table">
              <thead><tr><th>{t('drawer.route')}</th><th className="num">{t('drawer.lanes')}</th><th className="num">{t('drawer.attemptsShort')}</th><th className="num">{t('drawer.successRate')}</th></tr></thead>
              <tbody>
                {routes.map((row) => (
                  <tr key={row.route.id}>
                    <td><b>{row.route.name}</b></td>
                    <td className="num">{num(row.lanes)}</td>
                    <td className="num">{num(row.attempts)}</td>
                    <td className="num">{row.attempts > 0 ? formatPercentFloor(row.succeeded, row.attempts, locale, 1) : DASH}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="mh-hb-drawer-note">{t('drawer.noRoutes')}</div>}
          <h3 className="mh-hb-drawer-h3">{t('drawer.eventsTitle', { count: num(events.length) })}</h3>
          {events.length > 0 ? (
            <table className="mh-hb-table">
              <tbody>
                {events.map((event) => (
                  <tr key={`${event.at}-${event.token_id}-${event.model}`}>
                    <td>{timeText(Date.parse(event.at), locale, timeZone)}</td>
                    <td>{event.model}</td>
                    <td>{event.protocol}</td>
                    <td className="num">{t('drawer.httpState', { state: enumLabel('probe', event.status), code: event.http_status })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="mh-hb-drawer-note">{t('drawer.noEvents')}</div>}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function ProvenanceModal({
  t, locale, timeZone, times, onClose,
}: {
  t: TFunction;
  locale: string;
  timeZone: string;
  times: { routing: string; requests: string; finance: string; billing: string };
  onClose: () => void;
}) {
  const timeRow = (label: string, value: string) => (
    <div className="mh-hb-prov-row"><span>{label}</span><strong>{value}</strong></div>
  );
  const bounds = [
    'provenance.boundWindow', 'provenance.boundSpend', 'provenance.boundMargin',
    'provenance.boundUnknown', 'provenance.boundTasks', 'provenance.boundSecurity',
  ];
  return createPortal(
    <div className="mh-hb-overlay mh-hb-modal-layer">
      <div className="mh-hb-backdrop" onClick={onClose} aria-hidden="true" />
      <section className="mh-hb-modal" role="dialog" aria-modal="true" aria-labelledby="mh-hb-modal-title">
        <header>
          <div><span className="mh-hb-modal-kicker">{t('provenance.kicker')}</span><h2 id="mh-hb-modal-title">{t('provenance.title')}</h2></div>
          <button type="button" className="mh-hb-close" onClick={onClose} aria-label={t('common:action.close')} autoFocus><CloseOutlined aria-hidden="true" /></button>
        </header>
        <p className="mh-hb-prov-lead">{t('provenance.lead')}</p>
        <div className="mh-hb-prov-grid">
          <section>
            <h3>{t('provenance.timeTitle')}</h3>
            {timeRow(t('provenance.timeRouting'), times.routing)}
            {timeRow(t('provenance.timeRequests'), times.requests)}
            {timeRow(t('provenance.timeFinance'), times.finance)}
            {timeRow(t('provenance.timeBilling'), times.billing)}
          </section>
          <section>
            <h3>{t('provenance.sourceTitle')}</h3>
            <p>{t('provenance.sourceRuntime')}</p>
            <p>{t('provenance.sourceRequests')}</p>
            <p>{t('provenance.sourceRouting')}</p>
            <p>{t('provenance.sourceBilling')}</p>
            <p>{t('provenance.sourceProfit')}</p>
          </section>
        </div>
        <div className="mh-hb-prov-notes">
          <h3>{t('provenance.boundsTitle')}</h3>
          <ul>{bounds.map((key) => <li key={key}>{t(key)}</li>)}</ul>
        </div>
      </section>
    </div>,
    document.body,
  );
}

export default function OverviewPage() {
  const { t, i18n } = useTranslation(['overview', 'common']);
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { status, statusLoading, statusError, timeZone } = useRuntime();
  const [range, setRange] = useState<OverviewRange>('today');
  const [now, setNow] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const [secondaryEnabled, setSecondaryEnabled] = useState(false);
  const [selectedSiteId, setSelectedSiteId] = useState<number | null>(null);
  const [provenanceOpen, setProvenanceOpen] = useState(false);
  const [checklistCollapsed, setChecklistCollapsed] = useState(false);
  const [checklistDismissed, setChecklistDismissed] = useState<boolean>(() => {
    try { return window.localStorage.getItem(CHECKLIST_STORAGE_KEY) === '1'; } catch { return false; }
  });

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (selectedSiteId === null && !provenanceOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedSiteId(null);
        setProvenanceOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedSiteId, provenanceOpen]);

  const today = todayInZone(timeZone, new Date(now));
  const weekStart = rangeStart(today, 'week');
  const tomorrow = isoDateTimeInZone(nextDay(today), '00:00:00', timeZone);
  const fromToday = isoDateTimeInZone(today, '00:00:00', timeZone);
  const fromWeek = isoDateTimeInZone(weekStart, '00:00:00', timeZone);
  // Harbor Brief performance: only the active window is requested. The other window is
  // fetched on demand and stays cached; no background focus refetch can stampede SQLite.
  const activeFrom = range === 'today' ? fromToday : fromWeek;
  const activeStart = range === 'today' ? today : weekStart;
  const activeSummaryQuery = useQuery({
    queryKey: ['requests', 'summary', { from: activeFrom, to: tomorrow }],
    queryFn: () => api.requestSummary({ from: activeFrom, to: tomorrow }),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const activeConsQuery = useQuery({
    queryKey: ['consumption', 'overview', { start: activeStart, end: today }],
    queryFn: () => api.consumption({ start: activeStart, end: today }),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const activeProfitQuery = useQuery({
    queryKey: ['profit-margin', activeStart, today, timeZone],
    queryFn: () => api.profitMargin({ start: activeStart, end: today }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const schedulerQuery = useQuery({
    queryKey: ['scheduler'], queryFn: api.scheduler,
    staleTime: 60_000, refetchOnWindowFocus: false, retry: 1,
  });
  // Heavy secondary aggregations start after the three headline cards settle, or after a
  // short fallback delay if one of them is slow. This caps concurrent management scans.
  const coreSettled = !activeSummaryQuery.isLoading && !activeConsQuery.isLoading;
  useEffect(() => {
    if (secondaryEnabled) return undefined;
    if (coreSettled) {
      setSecondaryEnabled(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setSecondaryEnabled(true), 5_000);
    return () => window.clearTimeout(timer);
  }, [coreSettled, secondaryEnabled]);
  const routingQuery = useQuery({
    queryKey: SNAPSHOT_QUERY_KEY,
    queryFn: () => api.modelPoolRoutingSnapshot('7d'),
    enabled: secondaryEnabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const billingQuery = useQuery({
    queryKey: ['billing-overview'], queryFn: api.billingOverview,
    enabled: secondaryEnabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const requests = summarizeRequests(activeSummaryQuery.data);
  const consumption = activeConsQuery.data;
  const profit = activeProfitQuery.data;
  const snapshot = routingQuery.data;
  const overview = snapshot?.overview;
  const billing = billingQuery.data;
  const freshness = billing?.freshness;
  const scheduler = schedulerQuery.data;

  const overviewQueries = [
    routingQuery, billingQuery, schedulerQuery,
    activeSummaryQuery, activeConsQuery, activeProfitQuery,
  ];
  const failedQueries = overviewQueries.filter((query) => query.isError);
  const firstError = statusError ?? failedQueries[0]?.error ?? null;
  const allOverviewFailed = overviewQueries.every((query) => query.isError);
  const hasError = Boolean(statusError) || failedQueries.length > 0;
  const updatedAt = Math.max(0, ...overviewQueries.filter((query) => query.data !== undefined).map((query) => query.dataUpdatedAt));

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['status'] }),
        queryClient.invalidateQueries({ queryKey: ['model-pool-routing'] }),
        queryClient.invalidateQueries({ queryKey: ['billing-overview'] }),
        queryClient.invalidateQueries({ queryKey: ['scheduler'] }),
        queryClient.invalidateQueries({ queryKey: ['requests', 'summary'] }),
        queryClient.invalidateQueries({ queryKey: ['consumption', 'overview'] }),
        queryClient.invalidateQueries({ queryKey: ['profit-margin'] }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const dismissChecklist = () => {
    setChecklistDismissed(true);
    try { window.localStorage.setItem(CHECKLIST_STORAGE_KEY, '1'); } catch { /* preference still applies this session */ }
  };

  const statusHealth = databaseBusinessState(status?.database);
  const healthy = status?.database === 'ready' && status.capabilities.gateway && status.capabilities.workers;
  const snapshotMs = updatedAt || now;
  const snapshotIso = new Date(snapshotMs).toISOString();
  const snapshotTime = formatDateTime(snapshotIso, locale, timeZone);

  const spend = consumption?.totals;
  const spendValue = formatUsd(spend?.combinedActualUsd, locale, { minFractionDigits: 4, maxFractionDigits: 4 });
  const spendRatio = decimalSharePercent(spend?.combinedActualUsd, spend?.combinedListedUsd, locale, 2);
  const successRate = requests.total !== null && requests.total > 0 && requests.succeeded !== null
    ? formatPercentFloor(requests.succeeded, requests.total, locale, 2)
    : DASH;
  const marginValue = formatUsd(profit?.totals.confirmedMarginUsd, locale, { minFractionDigits: 4, maxFractionDigits: 4 });
  const marginRate = decimalSharePercent(profit?.totals.confirmedMarginUsd, profit?.totals.attributedRevenueUsd, locale, 2);
  const anomalyRows: Array<[string, number | null, string]> = [
    [t('kpi.anomalies.failed'), requests.failed, ''],
    [t('kpi.anomalies.unknown'), requests.outcomeUnknown, 'is-warn'],
    [t('kpi.anomalies.cancelled'), requests.cancelled, ''],
    [t('kpi.anomalies.running'), requests.running, 'is-warn'],
  ];
  if ((requests.other ?? 0) > 0) anomalyRows.push([t('kpi.anomalies.other'), requests.other, 'is-warn']);

  const hourly = hourlySeries(snapshot?.hourly ?? [], range, today);
  const axisLabels = hourlyAxisLabels(hourly.rows, range);
  const maxHourly = Math.max(1, ...hourly.rows.map((row) => row.total));
  const yStep = range === 'today' ? 50 : 100;
  const yMax = Math.ceil(maxHourly / yStep) * yStep;
  const routingLoading = !secondaryEnabled || (routingQuery.isLoading && !snapshot);
  const chartLoading = routingLoading;
  const chartEmpty = !chartLoading && hourly.rows.length === 0;
  const hourlyRate = hourly.total > 0 ? formatPercentFloor(hourly.succeeded, hourly.total, locale, 2) : DASH;

  const maxSitePassed = Math.max(1, ...(snapshot?.sites ?? []).map((site) => site.passed));
  const probeRows = probeSlices(overview);
  const probeTotal = overview?.probes ?? null;
  const probePassRate = probeTotal !== null && probeTotal > 0 && overview
    ? formatPercentFloor(overview.probesPassed, probeTotal, locale, 1)
    : DASH;
  let probeCursor = 0;
  const donutSegments = probeRows.map((slice) => {
    const start = probeCursor;
    probeCursor += slice.sharePct ?? 0;
    return `${probeColor(slice.key)} ${start}% ${probeCursor}%`;
  });
  const donutStyle: CSSProperties = {
    background: probeRows.length > 0
      ? `conic-gradient(${donutSegments.join(', ')})`
      : 'var(--mh-border-subtle)',
  };

  const pendingSplit = pendingSplitPercent(freshness);
  const billingState = !billing ? 'unknown' : !billing.enabled ? 'disabled' : freshness?.paused ? 'paused' : 'running';
  const ledger = billing?.ledger;
  const ledgerClean = ledger
    ? ledger.conflicts === 0 && ledger.expired === 0 && ledger.pendingKeyMatch === 0
    : null;
  const tasks = scheduler?.tasks ?? [];
  const runtimeRows: Array<{ key: string; label: string; state: BusinessState | null }> = [
    { key: 'database', label: t('runtime.database'), state: statusHealth },
    { key: 'gateway', label: t('runtime.gateway'), state: status ? toggleBusinessState(status.capabilities.gateway) : null },
    { key: 'workers', label: t('runtime.workers'), state: scheduler ? toggleBusinessState(scheduler.workersEnabled) : status ? toggleBusinessState(status.capabilities.workers) : null },
  ];
  const hasUnavailableTasks = tasks.some((task) => !task.available);

  // FR-UX-015: six-step first-run checklist; it never disappears automatically. Counts come
  // from the already-needed routing snapshot, avoiding an extra /key-sources fan-out.
  const routingReady = routingQuery.isSuccess && Boolean(overview);
  const siteCount = routingReady && overview ? overview.sites : null;
  const accountCount = routingReady && overview ? overview.accounts : null;
  const firstSiteId = snapshot?.sites[0]?.id;
  const accountPath = firstSiteId ? `/upstream/accounts?site=${firstSiteId}` : '/upstream/accounts';
  const checklistSteps: ChecklistStep[] = [
    { key: 'site', title: t('checklist.steps.site.title'), description: t('checklist.steps.site.description'), action: t('checklist.steps.site.action'), path: '/upstream/sites', icon: <CloudServerOutlined />, state: countStep(routingReady, siteCount) },
    { key: 'account', title: t('checklist.steps.account.title'), description: t('checklist.steps.account.description'), action: t('checklist.steps.account.action'), path: accountPath, icon: <UserOutlined />, state: countStep(routingReady, accountCount) },
    { key: 'sync', title: t('checklist.steps.sync.title'), description: t('checklist.steps.sync.description'), action: t('checklist.steps.sync.action'), path: accountPath, icon: <SyncOutlined />, state: !routingReady ? 'unknown' : (overview?.tokensWithCatalog ?? 0) > 0 ? 'done' : 'todo' },
    { key: 'route', title: t('checklist.steps.route.title'), description: t('checklist.steps.route.description'), action: t('checklist.steps.route.action'), path: '/runtime/probe', icon: <PartitionOutlined />, state: countStep(routingReady, overview ? overview.routes : null) },
    { key: 'key', title: t('checklist.steps.key.title'), description: t('checklist.steps.key.description'), action: t('checklist.steps.key.action'), path: '/keys', icon: <ApiOutlined />, state: countStep(routingReady, snapshot ? snapshot.keys.length : null) },
    { key: 'call', title: t('checklist.steps.call.title'), description: t('checklist.steps.call.description'), action: t('checklist.steps.call.action'), path: '/requests', icon: <SendOutlined />, state: countStep(activeSummaryQuery.isSuccess, activeSummaryQuery.data ? activeSummaryQuery.data.total : null) },
  ];
  const completedCount = checklistSteps.filter((step) => step.state === 'done').length;
  const allComplete = checklistSteps.every((step) => step.state === 'done');
  const nextStep = checklistSteps.find((step) => step.state !== 'done') ?? null;
  const checklistLoading = !secondaryEnabled || routingQuery.isLoading || activeSummaryQuery.isLoading;
  const stepLabels: Record<StepState, string> = {
    done: t('checklist.status.done'), todo: t('checklist.status.todo'), unknown: t('checklist.status.unknown'),
  };

  const times = {
    routing: snapshot ? formatShortTime(snapshot.meta.capturedAtUtc, locale, timeZone) : DASH,
    requests: timeText(activeSummaryQuery.dataUpdatedAt, locale, timeZone),
    finance: timeText(Math.max(activeConsQuery.dataUpdatedAt, activeProfitQuery.dataUpdatedAt), locale, timeZone),
    billing: billing?.generatedAt ? formatShortTime(billing.generatedAt, locale, timeZone) : DASH,
  };

  const onboardPanel = () => (
    <section className="mh-hb-onboard" aria-label={t('checklist.title')}>
      <div className="mh-hb-onboard-head">
        <div>
          <span className="mh-hb-onboard-kicker">{t('checklist.title')}</span>
          <h2>{t('checklist.progress', { done: formatNumber(completedCount, locale), total: formatNumber(checklistSteps.length, locale) })}</h2>
          <p>{t('checklist.description')}</p>
        </div>
        <div className="mh-hb-onboard-actions">
          <Button size="sm" variant="ghost" onPress={() => setChecklistCollapsed((value) => !value)}>
            {checklistCollapsed ? t('checklist.expand') : t('checklist.collapse')}
          </Button>
          <Button size="sm" variant="ghost" onPress={dismissChecklist}>
            <CloseOutlined aria-hidden="true" />
            {t('checklist.dismiss')}
          </Button>
        </div>
      </div>
      {!checklistCollapsed ? (
        <>
          <ol className="mh-hb-onboard-steps">
            {checklistSteps.map((step) => (
              <li key={step.key}>
                <span className="mh-hb-step-icon" aria-hidden="true">{step.icon}</span>
                <div className="mh-hb-step-copy">
                  <div><strong>{step.title}</strong><span className={`mh-hb-step-state is-${step.state}`}>{stepLabels[step.state]}</span></div>
                  <p>{step.description}</p>
                </div>
                <Button size="sm" variant="secondary" onPress={() => navigate(step.path)}>
                  {step.action}<ArrowRightOutlined aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ol>
          {nextStep ? (
            <Button size="sm" onPress={() => navigate(nextStep.path)}>
              {t('checklist.next', { step: nextStep.title })}<ArrowRightOutlined aria-hidden="true" />
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );

  return (
    <div className="mh-hb">
      <header className="mh-hb-topbar">
        <h1 className="mh-hb-sr-only">{t('common:nav.overview')}</h1>
        <div className="mh-hb-snapshot">
          <i className={`mh-hb-snapshot-dot${healthy ? ' is-live' : ' is-attention'}`} aria-hidden="true" />
          <span>{t('header.snapshotAt', { time: snapshotTime })}</span>
        </div>
        <div className="mh-hb-toolbar">
          <div className="mh-hb-seg" role="group" aria-label={t('range.aria')}>
            <button type="button" className={`mh-hb-seg-btn${range === 'today' ? ' is-active' : ''}`} aria-pressed={range === 'today'} onClick={() => setRange('today')}>{t('range.today')}</button>
            <button type="button" className={`mh-hb-seg-btn${range === 'week' ? ' is-active' : ''}`} aria-pressed={range === 'week'} onClick={() => setRange('week')}>{t('range.week')}</button>
          </div>
          <button type="button" className="mh-hb-link" onClick={() => setProvenanceOpen(true)}>{t('actions.provenance')}</button>
          <Button size="sm" variant="ghost" className="mh-hb-refresh" isPending={refreshing} isDisabled={refreshing} onPress={() => void refresh()}>
            {({ isPending }) => (<>{isPending ? null : <ReloadOutlined aria-hidden="true" />}{t('common:action.refresh')}</>)}
          </Button>
        </div>
      </header>

      {hasError ? (
        <Alert status={allOverviewFailed ? 'danger' : 'warning'} className="mh-hb-alert">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{allOverviewFailed ? t('common:state.errorTitle') : t('error.partialTitle')}</Alert.Title>
            <Alert.Description>{allOverviewFailed
              ? t('error.fullDescription', { message: errorText(firstError) })
              : t('error.partialDescription', { message: errorText(firstError) })}</Alert.Description>
            <Button className="mt-2" size="sm" variant={allOverviewFailed ? 'danger' : 'secondary'} isPending={refreshing} isDisabled={refreshing} onPress={() => void refresh()}>
              <ReloadOutlined aria-hidden="true" />{t('common:action.retry')}
            </Button>
          </Alert.Content>
        </Alert>
      ) : null}

      {!checklistDismissed && !checklistLoading && !allComplete ? onboardPanel() : null}

      <section className="mh-hb-kpis" aria-label={t('common:nav.overview')}>
        <article className="mh-hb-kpi mh-hb-kpi-primary">
          <div className="mh-hb-kpi-head"><span>{t('kpi.spend.label')}</span></div>
          {activeConsQuery.isLoading && !consumption ? <Skeleton className="mh-hb-skel mh-hb-skel-value" /> : <div className="mh-hb-kpi-value">{spendValue}</div>}
          <div className="mh-hb-kpi-split">
            <span>{t('kpi.spend.request')} <b>{formatUsd(spend?.actualUsd, locale, { minFractionDigits: 4, maxFractionDigits: 4 })}</b></span>
            <span>{t('kpi.spend.probe')} <b>{formatUsd(spend?.probe.actualUsd, locale, { minFractionDigits: 4, maxFractionDigits: 4 })}</b></span>
          </div>
          <div className="mh-hb-kpi-foot is-end"><span className="mh-hb-mini-badge">{t('kpi.spend.ratio', { value: spendRatio })}</span></div>
          <div className="mh-hb-orbit mh-hb-orbit-a" /><div className="mh-hb-orbit mh-hb-orbit-b" />
        </article>

        <article className="mh-hb-kpi">
          <div className="mh-hb-kpi-head"><span>{t('kpi.requests.label')}</span></div>
          {activeSummaryQuery.isLoading && !activeSummaryQuery.data ? <Skeleton className="mh-hb-skel mh-hb-skel-value" /> : <div className="mh-hb-kpi-value">{formatNumber(requests.total, locale)}</div>}
          <div className="mh-hb-success-row"><span>{t('kpi.requests.success', { count: formatNumber(requests.succeeded, locale) })}</span><strong>{successRate}</strong></div>
          <div className="mh-hb-meter"><i style={{ width: `${clampPercent(requests.successRatePct)}%` }} /></div>
        </article>

        <article className="mh-hb-kpi">
          <div className="mh-hb-kpi-head"><span>{t('kpi.margin.label')}</span><span className="mh-hb-chip mh-hb-chip-plain">{t('kpi.margin.chip')}</span></div>
          {activeProfitQuery.isLoading && !profit ? <Skeleton className="mh-hb-skel mh-hb-skel-value" /> : <div className="mh-hb-kpi-value">{marginValue}</div>}
          <div className="mh-hb-margin-grid">
            <div><span>{t('kpi.margin.rate')}</span><b>{marginRate}</b></div>
            <div><span>{t('kpi.margin.revenue')}</span><b>{formatUsd(profit?.totals.attributedRevenueUsd, locale, { minFractionDigits: 4, maxFractionDigits: 4 })}</b></div>
            <div><span>{t('kpi.margin.cost')}</span><b>{formatUsd(profit?.totals.confirmedCostUsd, locale, { minFractionDigits: 4, maxFractionDigits: 4 })}</b></div>
          </div>
        </article>

        <article className="mh-hb-kpi">
          <div className="mh-hb-kpi-head"><span>{t('kpi.anomalies.label')}</span></div>
          {activeSummaryQuery.isLoading && !activeSummaryQuery.data ? <Skeleton className="mh-hb-skel mh-hb-skel-value" /> : <div className="mh-hb-kpi-value is-warm">{formatNumber(requests.nonSuccess, locale)}</div>}
          <div className="mh-hb-kpi-label">{t('kpi.anomalies.notSuccess')}</div>
          <div className="mh-hb-anomaly-list">
            {anomalyRows.map(([label, value, cls]) => (
              <div key={label} className={cls}><span>{label}</span><b>{formatNumber(value, locale)}</b></div>
            ))}
          </div>
        </article>
      </section>

      <section className="mh-hb-main-grid">
        <article className="mh-hb-card mh-hb-chart-card">
          <header className="mh-hb-card-head">
            <div><h2>{range === 'today' ? t('chart.titleToday') : t('chart.titleWeek')}</h2></div>
            <div className="mh-hb-legend"><span><i className="mh-hb-dot is-ok" />{t('chart.legendOk')}</span><span><i className="mh-hb-dot is-warn" />{t('chart.legendBad')}</span></div>
          </header>
          <div className="mh-hb-chart-top">
            <div><strong>{chartLoading ? DASH : formatNumber(hourly.total, locale)}</strong><span>{t('chart.totalLabel')}</span></div>
            <div className="mh-hb-chart-success"><strong>{chartLoading ? DASH : hourlyRate}</strong><span>{t('chart.rateLabel')}</span></div>
          </div>
          {chartLoading ? (
            <div className="mh-hb-chart-state"><Skeleton className="mh-hb-skel-chart" /></div>
          ) : chartEmpty ? (
            <div className="mh-hb-chart-state">{routingQuery.isError ? t('unavailable') : t('chart.noData')}</div>
          ) : (
            <div className={`mh-hb-chart is-${range}`} role="group" aria-label={t('chart.aria')}>
              <div className="mh-hb-plot">
                {[0, 1, 2, 3, 4].map((index) => (
                  <div key={index} className="mh-hb-gridline" style={{ bottom: `${index * 25}%` }}>
                    <span>{formatNumber(Math.round(yMax * index / 4), locale)}</span>
                  </div>
                ))}
                <div className="mh-hb-bars">
                  {hourly.rows.map((row) => {
                    const ok = row.succeeded;
                    const bad = Math.max(0, row.total - ok);
                    const tooltip = t('chart.tooltip', {
                      hour: row.hour, total: formatNumber(row.total, locale),
                      ok: formatNumber(ok, locale), bad: formatNumber(bad, locale),
                    });
                    return (
                      <div key={row.hour} className="mh-hb-col" tabIndex={0} role="img" aria-label={tooltip} title={tooltip}>
                        {row.total > 0 ? (
                          <div className="mh-hb-bar" style={{ height: `${clampPercent(row.total / yMax * 100)}%` }}>
                            {bad > 0 ? <i className="mh-hb-bar-bad" style={{ height: `${(bad / row.total) * 100}%` }} /> : null}
                            <i className="mh-hb-bar-ok" style={{ height: `${(ok / row.total) * 100}%` }} />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <div className="mh-hb-xaxis" aria-hidden="true">
                  {axisLabels.map((label) => (
                    <span key={`${label.index}-${label.text}`} style={{ left: `${((label.index + 0.5) / hourly.rows.length) * 100}%` }}>{label.text}</span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </article>

        <article className="mh-hb-card mh-hb-sites-card">
          <header className="mh-hb-card-head">
            <div><h2>{t('sites.title')}</h2></div>
            <span className="mh-hb-count-badge">{t('sites.enabledBadge', { count: formatNumber(overview?.sitesEnabled, locale) })}</span>
          </header>
          <div className="mh-hb-site-summary">
            <div><strong>{formatNumber(overview?.tokensEnabled, locale)}<small>/{formatNumber(overview?.tokens, locale)}</small></strong><span>{t('sites.keysEnabled')}</span></div>
            <div><strong>{formatNumber(overview?.tokensWithPassed, locale)}</strong><span>{t('sites.keysPassed')}</span></div>
            <div><strong>{formatNumber(overview?.sitesWithTraffic, locale)}</strong><span>{t('sites.withTraffic')}</span></div>
          </div>
          {routingLoading ? (
            <div className="mh-hb-site-skeleton">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="mh-hb-skel-row" />)}</div>
          ) : snapshot && snapshot.sites.length > 0 ? (
            <div className="mh-hb-site-list">
              {snapshot.sites.map((site) => {
                const tone = siteTone(site);
                const label = siteEvidenceLabel(t, locale, site);
                const note = site.enabled && site.accounts
                  ? `${t('sites.keyCount', { enabled: formatNumber(site.tokensEnabled, locale), total: formatNumber(site.tokensTotal, locale) })} · ${label}`
                  : label;
                const tip = site.enabled && site.accounts
                  ? t('sites.tooltip', { name: site.name, note, lanes: formatNumber(site.lanes, locale), probes: formatNumber(site.probes, locale) })
                  : t('sites.tooltipEmpty', { name: site.name });
                const width = site.passed > 0 ? Math.max(7, site.passed / maxSitePassed * 100) : site.accounts && site.enabled ? 4 : 0;
                const meta = site.enabled && site.accounts
                  ? t('sites.attempts', { count: formatNumber(site.attempts, locale) })
                  : t('sites.noSupply');
                return (
                  <button key={site.id} type="button" className={`mh-hb-site-row is-${tone}`} title={tip} onClick={() => setSelectedSiteId(site.id)}>
                    <span className="mh-hb-site-name"><i />{site.name}</span>
                    <span className="mh-hb-site-bar"><span className="mh-hb-site-track"><i style={{ width: `${width}%` }} /></span><span>{note}</span></span>
                    <span className="mh-hb-site-meta">{meta}</span>
                  </button>
                );
              })}
            </div>
          ) : <p className="mh-hb-empty">{routingQuery.isError ? t('unavailable') : t('sites.empty')}</p>}
        </article>
      </section>

      <section className="mh-hb-lower-grid">
        <article className="mh-hb-card mh-hb-probe-card">
          <header className="mh-hb-card-head"><div><h2>{t('probe.title')}</h2></div><button type="button" className="mh-hb-link" onClick={() => navigate('/runtime/probe')}>{t('probe.open')} →</button></header>
          <div className="mh-hb-probe-body">
            <div className="mh-hb-donut" style={donutStyle}><div><strong>{probePassRate}</strong><span>{t('probe.passLabel')}</span></div></div>
            <div className="mh-hb-probe-list">
              {probeRows.map((slice) => (
                <div key={slice.key} className={`mh-hb-probe-item is-${slice.key}`}><i style={{ background: probeColor(slice.key) }} /><span>{probeLabel(t, slice.key)}</span><b>{formatNumber(slice.count, locale)}</b><em>{t('probe.share', { total: formatNumber(probeTotal, locale), pct: formatPercentFloor(slice.count, probeTotal ?? 0, locale, 1) })}</em></div>
              ))}
            </div>
          </div>
        </article>

        <article className="mh-hb-card mh-hb-billing-card">
          <header className="mh-hb-card-head">
            <div><h2>{t('billing.title')}</h2></div>
            {billingState !== 'unknown' ? <span className={`mh-hb-health-pill is-${billingState}`}><i />{billingState === 'running' ? t('billing.running') : billingState === 'paused' ? t('billing.paused') : t('billing.disabled')}</span> : null}
          </header>
          {!secondaryEnabled || (billingQuery.isLoading && !billing) ? <Skeleton className="mh-hb-skel-block" /> : billingQuery.isError && !billing ? <p className="mh-hb-empty">{t('unavailable')}</p> : (
            <>
              <div className="mh-hb-billing-main">
                <div><strong>{formatNumber(freshness?.pendingRows, locale)}</strong><span>{t('billing.pending')}</span></div>
                <div className="mh-hb-billing-bar" aria-hidden="true"><i style={{ width: `${pendingSplit?.normalPct ?? 0}%` }} /><i style={{ width: `${pendingSplit?.failedPct ?? 0}%` }} /></div>
              </div>
              <div className="mh-hb-billing-split">
                <div><span className="mh-hb-dot is-ok" /><span>{t('billing.normal')}</span><b>{formatNumber(freshness?.normalPendingRows, locale)}</b><em>{t('billing.oldest', { age: ageLabel(t, locale, freshness?.oldestNormalPendingMinutes) })}</em></div>
                <div><span className="mh-hb-dot is-bad" /><span>{t('billing.failed')}</span><b>{formatNumber(freshness?.upstreamFailedPendingRows, locale)}</b><em>{t('billing.oldest', { age: ageLabel(t, locale, freshness?.oldestUpstreamFailedPendingMinutes) })}</em></div>
              </div>
              {ledger ? (
                <div className={`mh-hb-ledger-line${ledgerClean ? '' : ' is-bad'}`}>
                  <span>{t('billing.ledger')} <b>{formatNumber(ledger.rows, locale)}</b></span>
                  <span>{t('billing.conflicts')} <b>{formatNumber(ledger.conflicts, locale)}</b></span>
                  <span>{t('billing.expired')} <b>{formatNumber(ledger.expired, locale)}</b></span>
                  <span>{t('billing.pendingKeyMatch')} <b>{formatNumber(ledger.pendingKeyMatch, locale)}</b></span>
                </div>
              ) : null}
              <footer className="mh-hb-card-foot"><span>{t('billing.lastMatched', { time: formatShortTime(freshness?.lastMatchedAt, locale, timeZone) })} · {t('billing.heartbeat', { time: formatShortTime(freshness?.lastHeartbeatAt, locale, timeZone) })}</span></footer>
            </>
          )}
        </article>

        <article className="mh-hb-card mh-hb-runtime-card">
          <header className="mh-hb-card-head"><div><h2>{t('runtime.title')}</h2></div><span className="mh-hb-host-name">{status?.name ?? DASH}</span></header>
          {statusLoading && !status ? <Skeleton className="mh-hb-skel-block" /> : (
            <>
              <div className="mh-hb-runtime-status">
                {runtimeRows.map((row) => (
                  <div key={row.key}><i className={`mh-hb-state-dot ${businessDot(row.state)}`} /><span>{row.label}</span><b>{row.state ? businessLabel(row.state) : DASH}</b></div>
                ))}
              </div>
              {schedulerQuery.isError && !scheduler ? <p className="mh-hb-empty">{t('unavailable')}</p> : schedulerQuery.isLoading && !scheduler ? <Skeleton className="mh-hb-skel-row" /> : (
                <>
                  {hasUnavailableTasks ? <div className="mh-hb-runtime-note">{t('runtime.staticNote')}</div> : null}
                  <div className="mh-hb-tasks">
                    {tasks.map((task) => (
                      <span key={task.name} className={`mh-hb-task${task.available ? ' is-on' : ''}`}>
                        <i /><span>{enumLabel('schedulerTask', task.name)}</span>
                        {task.available ? <em>{t('runtime.taskRuns', { count: formatNumber(task.runs, locale) })}</em> : null}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </article>
      </section>

      {provenanceOpen ? <ProvenanceModal t={t} locale={locale} timeZone={timeZone} times={times} onClose={() => setProvenanceOpen(false)} /> : null}
      {selectedSiteId !== null && snapshot ? <SiteDrawer snapshot={snapshot} siteId={selectedSiteId} locale={locale} timeZone={timeZone} t={t} onClose={() => setSelectedSiteId(null)} /> : null}
    </div>
  );
}

function nextDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, date));
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

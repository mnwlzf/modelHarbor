import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  Drawer,
  Input,
  Pagination,
  Segmented,
  Select,
  Skeleton,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  AlertOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  CopyOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { BillingOverview, BillingOverviewHour, BillingScope } from '@/api/types';
import { PageToolbar } from '@/app/page-toolbar';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { copyText } from '@/lib/clipboard';
import { DASH, formatDateTime, formatNumber, formatShortTime } from '@/lib/format';
import BillingScheduleModal from '@/features/cost/BillingScheduleModal';
import {
  classifyScope,
  dayTaskNotice,
  hasScopeError,
  isNormalWritebackStalled,
  parseUpstreamFailedDismissedRows,
  reconcileUpstreamFailedDismissedRows,
  shouldShowUpstreamFailedNotice,
  splitPendingFreshness,
  UPSTREAM_FAILED_DISMISSED_STORAGE_KEY,
  type ScopeStatus,
} from './log-probe-model.ts';
import './LogProbePage.css';

// FR-UI-029 / FR-BILL-037: read-only on-call overview for the independent
// 日志探测 page under 运行 (DEC-034). It never contacts upstream or writes billing state.
type ScopeFilter = 'all' | 'stalled' | 'never' | 'error' | 'overdue';
type TKey = (key: string, options?: Record<string, unknown>) => string;

interface Row extends BillingScope {
  siteLabel: string;
  accountLabel: string;
  /** FR-UI-029: localized display for account-day "*" scopes; `model` stays the raw API value. */
  modelLabel: string;
  status: ScopeStatus;
  tone: string;
  rank: number;
}

const PAGE_SIZE = 8;
const ALL_MODELS = '*';
const ALERT_KEYS = {
  error: { kicker: 'alert.error.kicker', title: 'alert.error.title', badge: 'alert.error.badge', desc: 'alert.error.desc' },
  warn: { kicker: 'alert.warn.kicker', title: 'alert.warn.title', badge: 'alert.warn.badge', desc: 'alert.warn.desc', pausedDesc: 'alert.warn.pausedDesc', disabledDesc: 'alert.warn.disabledDesc' },
  ok: { kicker: 'alert.ok.kicker', title: 'alert.ok.title', badge: 'alert.ok.badge', desc: 'alert.ok.desc' },
} as const;
const STATUS_KEYS = {
  stalled: 'status.stalled', checkpoint: 'status.checkpoint', never: 'status.never',
  lookback: 'status.lookback', scanning: 'status.scanning', queued: 'status.queued',
  roundReset: 'status:billingTask.roundReset', deepScan: 'status:billingTask.deepScan',
} as const;

function humanDuration(ms: number, t: TKey, locale: string): string {
  const total = Math.max(0, Math.abs(ms));
  const seconds = Math.floor(total / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return t('duration.hm', { hours: formatNumber(hours, locale), minutes: String(minutes).padStart(2, '0') });
  }
  if (minutes > 0) return t('duration.m', { minutes: formatNumber(minutes, locale) });
  return t('duration.s', { seconds: formatNumber(seconds, locale) });
}

function compactDuration(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function relativeMoment(iso: string | null, now: number, future: boolean, t: TKey, locale: string): { text: string; overdue: boolean } {
  if (!iso) return { text: future ? DASH : t('time.never'), overdue: false };
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return { text: DASH, overdue: false };
  const diff = at - now;
  if (!future) {
    const ago = now - at;
    if (ago < 30_000) return { text: t('time.justNow'), overdue: false };
    return { text: t('time.ago', { duration: humanDuration(ago, t, locale) }), overdue: false };
  }
  if (diff > 0) {
    if (diff < 1000) return { text: t('time.now'), overdue: false };
    return { text: t('time.after', { duration: humanDuration(diff, t, locale) }), overdue: false };
  }
  return { text: t('time.overdue', { duration: humanDuration(-diff, t, locale) }), overdue: true };
}

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

function hourLabel(iso: string, locale: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hour12: false }).formatToParts(new Date(iso));
  return `${parts.find((p) => p.type === 'hour')?.value ?? '00'}:00`;
}

function readDismissedUpstreamFailedRows(): number {
  if (typeof window === 'undefined') return 0;
  try {
    return parseUpstreamFailedDismissedRows(window.localStorage.getItem(UPSTREAM_FAILED_DISMISSED_STORAGE_KEY));
  } catch {
    return 0;
  }
}

function storeDismissedUpstreamFailedRows(rows: number): void {
  try {
    if (rows > 0) window.localStorage.setItem(UPSTREAM_FAILED_DISMISSED_STORAGE_KEY, String(rows));
    else window.localStorage.removeItem(UPSTREAM_FAILED_DISMISSED_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; dismissal still applies to this page mount.
  }
}

function TrendChart({ data, locale, timeZone, silent }: { data: BillingOverviewHour[]; locale: string; timeZone: string; silent: string | null }) {
  const { t } = useTranslation('logProbe');
  const W = 820;
  const H = 250;
  const ml = 40;
  const mr = 12;
  const mt = 18;
  const mb = 31;
  const iw = W - ml - mr;
  const ih = H - mt - mb;
  const max = niceMax(Math.max(1, ...data.map((d) => Math.max(d.arrivals, d.matched))));
  const step = iw / Math.max(1, data.length);
  const bw = Math.min(17, step * 0.56);
  const cx = (i: number) => ml + step * i + step / 2;
  const y = (v: number) => mt + ih - (v / max) * ih;
  const lastMatched = data.reduce((last, d, i) => (d.matched > 0 ? i : last), -1);
  const silentStart = lastMatched >= 0 && lastMatched < data.length - 1 ? ml + step * (lastMatched + 1) - 1 : null;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round(max * ratio));
  const line = data.map((d, i) => `${i === 0 ? 'M' : 'L'}${cx(i).toFixed(1)} ${y(d.matched).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('chart.aria')} className="mh-lp-svg">
      <defs>
        <linearGradient id="mh-lp-bars" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--mh-chart-1)" stopOpacity="0.95" />
          <stop offset="1" stopColor="var(--mh-chart-1)" stopOpacity="0.42" />
        </linearGradient>
      </defs>
      {silentStart !== null ? (
        <g>
          <rect x={silentStart} y={mt - 3} width={W - mr - silentStart} height={ih + 3} rx="4" className="mh-lp-silent-zone" />
          <line x1={silentStart} x2={silentStart} y1={mt - 3} y2={mt + ih} className="mh-lp-silent-edge" />
          {silent ? <text x={Math.min(silentStart + 9, W - mr - 152)} y={mt + 11} className="mh-lp-silent-label">{t('chart.silent', { duration: silent })}</text> : null}
        </g>
      ) : null}
      {ticks.map((v) => (
        <g key={v}>
          <line x1={ml} x2={W - mr} y1={y(v)} y2={y(v)} className="mh-lp-grid" />
          <text x={ml - 8} y={y(v) + 3.5} textAnchor="end" className="mh-lp-axis">{formatNumber(v, locale)}</text>
        </g>
      ))}
      {data.map((d, i) => {
        const bh = Math.max(1, (d.arrivals / max) * ih);
        return <rect key={`b-${d.start}`} x={cx(i) - bw / 2} y={mt + ih - bh} width={bw} height={bh} rx="3.5" fill="url(#mh-lp-bars)"><title>{t('chart.barTitle', { hour: hourLabel(d.start, locale, timeZone), count: formatNumber(d.arrivals, locale) })}</title></rect>;
      })}
      <path d={line} className="mh-lp-line" />
      {data.map((d, i) => (d.matched > 0 ? <circle key={`m-${d.start}`} cx={cx(i)} cy={y(d.matched)} r="3.4" className="mh-lp-dot"><title>{t('chart.dotTitle', { hour: hourLabel(d.start, locale, timeZone), count: formatNumber(d.matched, locale) })}</title></circle> : null))}
      {lastMatched >= 0 && silentStart !== null ? <circle cx={cx(lastMatched)} cy={y(data[lastMatched].matched)} r="6.5" className="mh-lp-last-ring" /> : null}
      {data.map((d, i) => (i % 3 === 0 || i === data.length - 1 ? <text key={`x-${d.start}`} x={cx(i)} y={H - 11} textAnchor="middle" className="mh-lp-axis">{hourLabel(d.start, locale, timeZone).slice(0, 2)}</text> : null))}
    </svg>
  );
}

export default function LogProbePage() {
  const { t, i18n } = useTranslation(['logProbe', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<ScopeFilter>('all');
  const [account, setAccount] = useState<'all' | number>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Row | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissedUpstreamFailedRows, setDismissedUpstreamFailedRows] = useState(readDismissedUpstreamFailedRows);

  const query = useQuery({
    queryKey: ['billing-overview'],
    queryFn: api.billingOverview,
    refetchInterval: 30_000,
  });

  const refresh = async () => {
    const result = await query.refetch();
    if (result.isError) message.error(errorText(result.error));
    else if (!result.isFetching) message.success(t('refresh.success'));
  };

  const tr = t as unknown as TKey;
  const model = useMemo(() => buildModel(query.data, tr, locale, timeZone, filter, account, search, page), [query.data, tr, locale, timeZone, filter, account, search, page]);
  const clockNow = model?.now ?? Date.now();
  const upstreamFailedRows = model?.upstreamFailedPendingRows ?? 0;
  const showUpstreamFailed = shouldShowUpstreamFailedNotice(upstreamFailedRows, dismissedUpstreamFailedRows);

  useEffect(() => {
    if (!model) return;
    const next = reconcileUpstreamFailedDismissedRows(model.upstreamFailedPendingRows, dismissedUpstreamFailedRows);
    if (next === dismissedUpstreamFailedRows) return;
    setDismissedUpstreamFailedRows(next);
    storeDismissedUpstreamFailedRows(next);
  }, [model, dismissedUpstreamFailedRows]);

  const dismissUpstreamFailed = () => {
    setDismissedUpstreamFailedRows(upstreamFailedRows);
    storeDismissedUpstreamFailedRows(upstreamFailedRows);
  };

  const columns: TableColumnsType<Row> = [
    {
      title: t('table.scope'), key: 'scope', width: 230,
      render: (_, s) => <div><div className="mh-lp-model">{s.modelLabel}</div><div className="mh-lp-scope-sub">{s.accountLabel} · {s.siteLabel}</div></div>,
    },
    { title: t('table.day'), dataIndex: 'day', width: 108, render: (v: string) => <span className="mh-lp-mono mh-lp-day">{v}</span> },
    {
      title: t('table.cursor'), key: 'cursor', width: 151,
      render: (_, s) => <span className={`mh-lp-cursor ${s.status === 'stalled' ? 'is-warn' : ''}`}>{s.page > 1 ? t('scope.pageCursor', { page: s.page, total: s.total >= 0 ? formatNumber(s.total, locale) : DASH }) : t('scope.firstCursor')}</span>,
    },
    { title: t('table.scans'), dataIndex: 'scanCount', width: 132, render: (v: number) => <span className={`mh-lp-mono ${v > 0 ? 'mh-lp-scan' : 'mh-lp-dim'}`}>{t('scope.rounds', { count: formatNumber(v, locale) })}</span> },
    {
      title: t('table.lastRead'), dataIndex: 'lastAt', width: 124,
      render: (v: string | null) => { const r = relativeMoment(v, clockNow, false, tr, locale); return <Tooltip title={v ? formatDateTime(v, locale, timeZone) : t('time.never')}><span className={`mh-lp-rel ${r.text === t('time.justNow') ? 'is-fresh' : !v ? 'is-never' : ''}`}>{r.text}</span></Tooltip>; },
    },
    {
      title: t('table.nextRun'), dataIndex: 'nextAt', width: 130,
      render: (v: string | null) => { const r = relativeMoment(v, clockNow, true, tr, locale); return <Tooltip title={v ? formatDateTime(v, locale, timeZone) : DASH}><span className={`mh-lp-next ${r.overdue ? 'is-over' : ''}`}>{r.text}</span></Tooltip>; },
    },
    { title: t('table.status'), key: 'status', width: 125, render: (_, s) => <Tag color={s.tone} bordered={false} className="mh-lp-tag">{t(STATUS_KEYS[s.status])}</Tag> },
  ];

  const filterOptions = model ? [
    { value: 'all', label: <span>{t('filter.all')}<b>{formatNumber(model.scopes.length, locale)}</b></span> },
    { value: 'stalled', label: <span>{t('filter.stalled')}<b>{formatNumber(model.counts.stalled, locale)}</b></span> },
    { value: 'never', label: <span>{t('filter.never')}<b>{formatNumber(model.counts.never, locale)}</b></span> },
    { value: 'error', label: <span>{t('filter.error')}<b>{formatNumber(model.counts.error, locale)}</b></span> },
    { value: 'overdue', label: <span>{t('filter.overdue')}<b>{formatNumber(model.counts.overdue, locale)}</b></span> },
  ] : [];

  return (
    <div className="mh-lp-page">
      <PageToolbar>
        <Button size="small" icon={<ReloadOutlined spin={query.isFetching} />} onClick={() => void refresh()}>{t('common:action.refresh')}</Button>
        <Button size="small" icon={<ArrowRightOutlined />} onClick={() => navigate('/runtime/log-probe/backfill')}>{t('actions.backfill')}</Button>
        <Button size="small" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>{t('actions.settings')}</Button>
      </PageToolbar>

      {query.isPending ? (
        <div className="mh-lp-card mh-lp-loading"><Skeleton active paragraph={{ rows: 8 }} /></div>
      ) : query.isError || !model ? (
        <Alert type="error" showIcon message={t('load.error')} description={errorText(query.error)} action={<Button size="small" onClick={() => void query.refetch()}>{t('common:action.retry')}</Button>} />
      ) : (
        <>
          <section className={`mh-lp-alert mh-lp-alert-${model.alertTone}`} role="status">
            <div className="mh-lp-alert-ico">{model.alertTone === 'ok' ? <CheckCircleOutlined /> : model.alertTone === 'warn' ? <WarningOutlined /> : <AlertOutlined />}</div>
            <div className="mh-lp-alert-main"><div className="mh-lp-kicker">{t(ALERT_KEYS[model.alertTone].kicker)}</div><h2>{t(ALERT_KEYS[model.alertTone].title)}</h2><p>{model.alertDescription}</p></div>
            <div className="mh-lp-alert-side"><span className={`mh-lp-sev mh-lp-sev-${model.alertTone}`}><i />{t(ALERT_KEYS[model.alertTone].badge)}</span><span className="mh-lp-snapshot"><ClockCircleOutlined />{t('snapshot.label', { time: formatDateTime(model.snapshot, locale, timeZone) })}</span></div>
          </section>

          {showUpstreamFailed ? (
            <Alert
              className="mh-lp-upstream-failed"
              type="warning"
              showIcon
              closeIcon={<CloseOutlined />}
              closable={{ 'aria-label': t('upstreamFailed.dismiss') }}
              onClose={dismissUpstreamFailed}
              message={t('upstreamFailed.title', { count: formatNumber(model.upstreamFailedPendingRows, locale) })}
              description={t('upstreamFailed.desc', { count: formatNumber(model.upstreamFailedPendingRows, locale), age: model.oldestUpstreamFailedAgeText })}
            />
          ) : null}

          <section className="mh-lp-kpis" aria-label={t('kpi.aria')}>
            <div className="mh-lp-card mh-lp-kpi mh-lp-kpi-amber"><div className="mh-lp-kpi-top"><span>{t('kpi.pending')}</span><span className="mh-lp-kpi-ico"><ClockCircleOutlined /></span></div><div className="mh-lp-kpi-val">{formatNumber(model.normalPendingRows, locale)}<small>{t('unit.rows')}</small></div><div className="mh-lp-kpi-sub">{model.normalPendingRows > 0 ? t('kpi.pendingSub', { age: model.oldestNormalAgeText, target: formatNumber(Math.round(model.freshness.targetDelaySeconds / 60), locale) }) : t('kpi.pendingClearSub', { target: formatNumber(Math.round(model.freshness.targetDelaySeconds / 60), locale) })}</div></div>
            <div className="mh-lp-card mh-lp-kpi mh-lp-kpi-red"><div className="mh-lp-kpi-top"><span>{t('kpi.silence')}</span><span className="mh-lp-kpi-ico"><WarningOutlined /></span></div><div className="mh-lp-kpi-val">{model.silentCompact}<small>{t('kpi.silenceUnit')}</small></div><div className="mh-lp-kpi-sub">{t('kpi.silenceSub', { time: model.lastMatchedTime })}</div></div>
            <div className="mh-lp-card mh-lp-kpi mh-lp-kpi-green"><div className="mh-lp-kpi-top"><span>{t('kpi.heartbeat')}</span><span className="mh-lp-kpi-ico"><CheckCircleOutlined /></span></div><div className="mh-lp-kpi-val mh-lp-kpi-word">{t(model.freshness.paused ? 'kpi.paused' : 'kpi.alive')}<small>{model.heartbeatTime}</small></div><div className="mh-lp-kpi-sub">{t(model.freshness.paused ? 'kpi.pausedSub' : 'kpi.aliveSub')}</div></div>
            <div className="mh-lp-card mh-lp-kpi mh-lp-kpi-blue"><div className="mh-lp-kpi-top"><span>{t('kpi.latency')}</span><span className="mh-lp-kpi-ico"><SettingOutlined /></span></div><div className="mh-lp-kpi-val">{model.p50Text}{model.readTelemetry ? <small>{t('unit.secPerPage')}</small> : null}</div><div className="mh-lp-kpi-sub">{model.readTelemetry ? t('kpi.latencySub', { p95: model.p95Text, avg: model.avgText, samples: formatNumber(model.readTelemetry.samples, locale), failures: formatNumber(model.readTelemetry.failures, locale) }) : t('kpi.latencyUnknown')}</div></div>
            <div className="mh-lp-card mh-lp-kpi mh-lp-kpi-teal"><div className="mh-lp-kpi-top"><span>{t('kpi.scopes')}</span><span className="mh-lp-kpi-ico"><ArrowRightOutlined /></span></div><div className="mh-lp-kpi-val">{formatNumber(model.readRecently, locale)}<small>/ {formatNumber(model.scopes.length, locale)} {t('unit.scopes')}</small></div><div className="mh-lp-kpi-sub">{t('kpi.scopesSub', { overdue: formatNumber(model.counts.overdue, locale), never: formatNumber(model.counts.never, locale) })}</div></div>
          </section>

          <section className="mh-lp-mid">
            <article className="mh-lp-card mh-lp-trend-card">
              <div className="mh-lp-card-head"><div><h3>{t('chart.title')} <span className="mh-lp-mini-badge">{t('chart.window')}</span></h3><p>{t('chart.sub')}</p></div><div className="mh-lp-legend"><span><i className="is-arrival" />{t('chart.arrivals')}</span><span><i className="is-match" />{t('chart.matched')}</span></div></div>
              <div className="mh-lp-chart"><TrendChart data={model.hourly} locale={locale} timeZone={timeZone} silent={model.silentText} /></div>
              <div className="mh-lp-chart-summary"><span>{t('chart.totalArrivals')} <b>{formatNumber(model.arrivals24h, locale)}</b>{t('unit.rows')}</span><span>{t('chart.totalMatched')} <b className="ok">{formatNumber(model.matched24h, locale)}</b>{t('unit.rows')}</span><span>{t('chart.net')} <b className="warn">{model.netText}</b>{t('unit.rows')}</span></div>
            </article>
            <article className="mh-lp-card mh-lp-diag-card">
              <div className="mh-lp-card-head"><div><h3>{t('diag.title')}</h3><p>{t('diag.sub', { count: formatNumber(model.scopes.length, locale) })}</p></div><span className={`mh-lp-pill ${model.issueCount ? 'is-bad' : 'is-ok'}`}>{t('diag.issues', { count: model.issueCount })}</span></div>
              <div className="mh-lp-diag-body">
                <div className="mh-lp-insight"><span className="mh-lp-insight-no">01</span><div><h4>{model.cursorInsight.title}</h4><p>{model.cursorInsight.body}</p></div></div>
                <div className="mh-lp-insight"><span className="mh-lp-insight-no">02</span><div><h4>{model.keyInsight.title}</h4><p>{model.keyInsight.body}</p></div></div>
                <div className="mh-lp-diag-foot"><div className="mh-lp-health"><span className={`mh-lp-hchip ${model.enabled ? 'good' : 'bad'}`}>{t(model.enabled ? 'chips.enabled' : 'chips.disabled')}</span><span className={`mh-lp-hchip ${model.errorCount ? 'bad' : 'good'}`}>{model.errorCount ? t('chips.errors', { count: model.errorCount }) : t('chips.noErrors')}</span><span className={`mh-lp-hchip ${model.counts.stalled ? 'bad' : 'good'}`}>{t(model.counts.stalled ? 'chips.stalled' : 'chips.noStalled', { count: model.counts.stalled })}</span>{model.counts.lookback ? <span className="mh-lp-hchip">{t('chips.lookback', { count: model.counts.lookback })}</span> : null}</div><span className="mh-lp-diag-hint">{t('diag.hint')}</span></div>
              </div>
            </article>
          </section>

          <section className="mh-lp-card mh-lp-scope-card">
            <div className="mh-lp-scope-head">
              <div><div className="mh-lp-scope-title"><h3>{t('table.title')}</h3><span className="mh-lp-count">{formatNumber(model.scopes.length, locale)}</span></div><p>{t('table.sub')}</p></div>
              <div className="mh-lp-scope-tools">
                <Input allowClear value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} prefix={<SearchOutlined />} placeholder={t('table.searchPlaceholder')} aria-label={t('table.searchPlaceholder')} className="mh-lp-search" />
                <Select value={account} onChange={(v) => { setAccount(v); setPage(1); }} className="mh-lp-account" options={[{ value: 'all', label: t('filter.allAccounts', { count: model.accounts.length }) }, ...model.accounts.map((a) => ({ value: a.id, label: t('filter.accountOption', { account: a.account, site: a.site }) }))]} />
              </div>
            </div>
            <div className="mh-lp-chips" role="group" aria-label={t('filter.aria')}>
              <Segmented value={filter} onChange={(v) => { setFilter(v as ScopeFilter); setPage(1); }} options={filterOptions} />
            </div>
            <Table<Row> className="mh-lp-table" columns={columns} dataSource={model.paged} rowKey="key" pagination={false} scroll={{ x: 1020 }} locale={{ emptyText: t('table.empty') }} onRow={(record) => ({ onClick: () => setSelected(record), onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(record); } }, tabIndex: 0, role: 'button' })} />
            <div className="mh-lp-table-foot"><span>{t('table.footer', { from: model.from, to: model.to, total: formatNumber(model.filtered.length, locale), all: formatNumber(model.scopes.length, locale) })}</span><Pagination size="small" current={model.safePage} pageSize={PAGE_SIZE} total={model.filtered.length} showSizeChanger={false} onChange={setPage} hideOnSinglePage /></div>
          </section>
          <div className="mh-lp-footnote"><span>{t('footnote.data')}</span><span>{t('footnote.design')}</span></div>
        </>
      )}

      <Drawer open={selected !== null} onClose={() => setSelected(null)} width={490} title={selected ? <div><div className="mh-lp-drawer-kicker">{t('drawer.kicker')}</div><div className="mh-lp-drawer-title">{selected.modelLabel}</div><div className="mh-lp-drawer-sub">{selected.accountLabel} · {selected.siteLabel} · {t('drawer.day', { day: selected.day })}</div></div> : null} className="mh-lp-drawer" extra={selected ? <Button size="small" icon={<CopyOutlined />} onClick={() => void copySelected(selected)}>{t('drawer.copy')}</Button> : null}>
        {selected && model ? <ScopeDetail scope={selected} model={model} locale={locale} timeZone={timeZone} /> : null}
      </Drawer>

      {settingsOpen ? <BillingScheduleModal onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );

  async function copySelected(s: Row) {
    const text = t('drawer.copyText', { model: s.modelLabel, account: s.accountLabel, site: s.siteLabel, day: s.day, page: s.page, scans: s.scanCount, status: t(STATUS_KEYS[s.status]) });
    if (await copyText(text)) {
      message.success(t('drawer.copied'));
    } else {
      message.warning(t('drawer.copyFailed'));
    }
  }
}

function ScopeDetail({ scope, model, locale, timeZone }: { scope: Row; model: NonNullable<ReturnType<typeof buildModel>>; locale: string; timeZone: string }) {
  const { t } = useTranslation('logProbe');
  const tr = t as unknown as TKey;
  const notice = dayTaskNotice(scope.lastError);
  const noteTone = scope.stalled || hasScopeError(scope) ? 'red' : notice || scope.lookback || !scope.lastAt ? 'blue' : '';
  let noteTitle = '';
  let noteBody = '';
  if (scope.stalled) {
    noteTitle = t('drawer.noteStalled', { retries: formatNumber(scope.noProgressReads, locale) });
    noteBody = t('drawer.noteStalledBody', { rounds: formatNumber(scope.scanCount, locale), page: scope.page });
  } else if (scope.lastError === 'checkpoint_missing') {
    noteTitle = t('drawer.noteCheckpoint');
    noteBody = t('drawer.noteCheckpointBody');
  } else if (scope.lastError === 'checkpoint_abandoned') {
    noteTitle = t('drawer.noteAbandoned');
    noteBody = t('drawer.noteAbandonedBody');
  } else if (notice) {
    noteTitle = t(STATUS_KEYS[notice]);
    noteBody = t(notice === 'deepScan' ? 'errors:head_window_exhausted' : 'errors:stale_in_progress_reset');
  } else if (scope.lookback) {
    noteTitle = t('drawer.noteLookback');
    noteBody = t('drawer.noteLookbackBody', { rounds: formatNumber(scope.scanCount, locale), page: scope.page });
  } else if (!scope.lastAt) {
    noteTitle = t('drawer.noteNever');
    noteBody = t('drawer.noteNeverBody');
  } else if (scope.status === 'scanning') {
    noteTitle = t('drawer.noteScanning', { page: scope.page });
    noteBody = t('drawer.noteScanningBody', { rounds: formatNumber(scope.scanCount, locale), page: scope.page });
  } else {
    noteTitle = t('drawer.noteQueued');
    noteBody = t('drawer.noteQueuedBody');
  }
  const meaningKey = scope.stalled ? 'drawer.meaningStalled' : scope.lookback ? 'drawer.meaningLookback' : 'drawer.meaningOther';
  return (
    <div className="mh-lp-drawer-body">
      <div className={`mh-lp-dnote ${noteTone ? `is-${noteTone}` : ''}`}><WarningOutlined /><div><b>{noteTitle}</b>{noteBody}</div></div>
      <div className="mh-lp-dgrid">
        <div><small>{t('drawer.cursor')}</small><b>{scope.page > 1 ? `P${scope.page} / ${formatNumber(scope.total, locale)}` : `P${scope.page}`}<em>{t('drawer.pageSize', { size: scope.pageSize })}</em></b></div>
        <div><small>{t('drawer.scans')}</small><b>{formatNumber(scope.scanCount, locale)}<em>{t('drawer.roundsUnit')}</em></b></div>
        <div><small>{t('drawer.lastRead')}</small><b>{scope.lastAt ? formatDateTime(scope.lastAt, locale, timeZone) : t('time.never')}</b></div>
        <div><small>{t('drawer.nextRun')}</small><b>{scope.nextAt ? formatDateTime(scope.nextAt, locale, timeZone) : DASH}</b></div>
        <div><small>{t('drawer.approximate')}</small><b>{t(scope.approximate ? 'drawer.yes' : 'drawer.no')}</b></div>
        <div><small>{t('drawer.lookback')}</small><b>{t(scope.lookback ? 'drawer.yes' : 'drawer.no')}</b></div>
        <div><small>{t('drawer.noProgressReads')}</small><b>{formatNumber(scope.noProgressReads, locale)}<em>{t('drawer.noProgressUnit')}</em></b></div>
        <div><small>{t('drawer.paused')}</small><b>{t(scope.paused ? 'drawer.yes' : 'drawer.no')}</b></div>
        <div><small>{t('drawer.lastError')}</small><b className="mono">{scope.lastError || t('drawer.noError')}</b></div>
        <div><small>{t('drawer.cooldown')}</small><b>{scope.cooldownUntil ? formatShortTime(scope.cooldownUntil, locale, timeZone) : DASH}</b></div>
      </div>
      <div className="mh-lp-dsection"><h4>{t('drawer.evidence')}</h4><ul>
        <li>{t('drawer.evidenceCursor', { page: scope.page, scans: formatNumber(scope.scanCount, locale) })}</li>
        <li>{t('drawer.evidenceNoProgress', { count: formatNumber(scope.noProgressReads, locale) })}</li>
        <li>{scope.lastAt ? t('drawer.evidenceLast', { time: formatDateTime(scope.lastAt, locale, timeZone) }) : t('drawer.evidenceNever')}</li>
        <li>{scope.nextAt ? t('drawer.evidenceNext', { time: formatDateTime(scope.nextAt, locale, timeZone), relative: relativeMoment(scope.nextAt, model.now, true, tr, locale).text }) : t('drawer.evidenceNoNext')}</li>
        {scope.pausedReason ? <li>{t('drawer.pausedReason', { reason: scope.pausedReason })}</li> : null}
      </ul></div>
      <div className="mh-lp-dsection"><h4>{t('drawer.meaning')}</h4><p>{t(meaningKey)}</p></div>
    </div>
  );
}

function buildModel(data: BillingOverview | undefined, t: TKey, locale: string, timeZone: string, filter: ScopeFilter, account: 'all' | number, search: string, page: number) {
  if (!data) return null;
  const now = new Date(data.generatedAt).getTime();
  const scopes: Row[] = data.scopes.map((s) => {
    const { status, tone, rank } = classifyScope(s);
    return { ...s, key: `${s.accountId}|${s.model}|${s.day}`, siteLabel: s.siteName || t('fallback.site', { id: s.siteId }), accountLabel: s.accountName || t('fallback.account', { id: s.accountId }), modelLabel: s.model === ALL_MODELS ? t('allModels') : s.model, status, tone, rank };
  }).sort((a, b) => {
    return a.rank - b.rank || b.scanCount - a.scanCount || (a.lastAt ?? '').localeCompare(b.lastAt ?? '') || a.key.localeCompare(b.key);
  });
  const counts = {
    stalled: scopes.filter((s) => s.status === 'stalled').length,
    lookback: scopes.filter((s) => s.status === 'lookback').length,
    never: scopes.filter((s) => s.status === 'never').length,
    error: scopes.filter(hasScopeError).length,
    overdue: scopes.filter((s) => s.nextAt && new Date(s.nextAt).getTime() <= now).length,
  };
  const filtered = scopes.filter((s) => {
    if (filter === 'stalled' && s.status !== 'stalled') return false;
    if (filter === 'never' && s.status !== 'never') return false;
    if (filter === 'error' && !hasScopeError(s)) return false;
    if (filter === 'overdue' && !(s.nextAt && new Date(s.nextAt).getTime() <= now)) return false;
    if (account !== 'all' && s.accountId !== account) return false;
    const q = search.trim().toLowerCase();
    // Keep the raw "*" searchable and add the localized wording so typing either finds a "*" scope.
    if (q && !`${s.model} ${s.modelLabel} ${s.accountLabel} ${s.siteLabel} ${s.day}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), pages);
  const paged = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const accounts = [...new Map(scopes.map((s) => [s.accountId, { id: s.accountId, account: s.accountName || t('fallback.account', { id: s.accountId }), site: s.siteName || t('fallback.site', { id: s.siteId }) }])).values()].sort((a, b) => a.id - b.id);
  const lastMatched = data.freshness.lastMatchedAt;
  const silentMs = lastMatched ? Math.max(0, now - new Date(lastMatched).getTime()) : null;
  const silentText = silentMs === null ? DASH : humanDuration(silentMs, t, locale);
  const lastMatchedTime = lastMatched ? formatShortTime(lastMatched, locale, timeZone) : DASH;
  const heartbeatTime = data.freshness.lastHeartbeatAt ? formatShortTime(data.freshness.lastHeartbeatAt, locale, timeZone) : DASH;
  const pendingSplit = splitPendingFreshness(data.freshness);
  const stalled = isNormalWritebackStalled(data.freshness, silentMs);
  const alertTone: 'error' | 'warn' | 'ok' = !data.enabled ? 'warn' : data.freshness.paused ? 'warn' : stalled ? 'error' : 'ok';
  const normalPending = formatNumber(pendingSplit.normalRows, locale);
  const alertDescription = alertTone === 'warn'
    ? t(data.freshness.paused ? 'alert.warn.pausedDesc' : 'alert.warn.disabledDesc', { pending: normalPending })
    : alertTone === 'error'
      ? t('alert.error.desc', { heartbeat: heartbeatTime, last: lastMatchedTime, silent: silentText, pending: normalPending })
      : t('alert.ok.desc', { heartbeat: heartbeatTime, pending: normalPending });
  const readRecently = scopes.filter((s) => s.lastAt && now - new Date(s.lastAt).getTime() <= 3_600_000).length;
  const hourly = data.hourly;
  const arrivals24h = hourly.reduce((n, h) => n + h.arrivals, 0);
  const matched24h = hourly.reduce((n, h) => n + h.matched, 0);
  const diff = arrivals24h - matched24h;
  const netText = `${diff > 0 ? '+' : diff < 0 ? '−' : ''}${formatNumber(Math.abs(diff), locale)}`;
  const rt = data.readTelemetry;
  const fmtMs = (ms: number) => (ms / 1000).toFixed(2);
  const ledger = data.ledger;
  const hasNormalPending = pendingSplit.normalRows > 0;
  const issueCount = (counts.stalled > 0 ? 1 : 0) + (ledger.rows > 0 && ledger.pendingKeyMatch === 0 && hasNormalPending ? 1 : 0);
  const cursorInsight = counts.stalled > 0
    ? { title: t('diag.cursor.title'), body: t('diag.cursor.body', { count: formatNumber(counts.stalled, locale), lookback: formatNumber(counts.lookback, locale) }) }
    : { title: t('diag.cursor.okTitle'), body: t('diag.cursor.okBody', { count: formatNumber(scopes.length, locale), lookback: formatNumber(counts.lookback, locale) }) };
  const keyInsight = ledger.rows > 0 && ledger.pendingKeyMatch === 0 && hasNormalPending
    ? { title: t('diag.key.mismatchTitle'), body: t('diag.key.mismatchBody', { rows: formatNumber(ledger.rows, locale), conflicts: formatNumber(ledger.conflicts, locale), expired: formatNumber(ledger.expired, locale) }) }
    : ledger.rows === 0
      ? { title: t('diag.key.emptyTitle'), body: t('diag.key.emptyBody', { pending: normalPending }) }
      : { title: t('diag.key.readyTitle'), body: t('diag.key.readyBody', { matches: formatNumber(ledger.pendingKeyMatch, locale), rows: formatNumber(ledger.rows, locale) }) };
  const oldestMinutes = data.freshness.oldestPendingMinutes;
  const ageText = (minutes: number | null) => minutes === null ? DASH : humanDuration(minutes * 60_000, t, locale);
  return {
    now, scopes, counts, filtered, paged, safePage, accounts, enabled: data.enabled, freshness: data.freshness, hourly, readTelemetry: rt, readRecently, arrivals24h, matched24h, netText, snapshot: data.generatedAt,
    normalPendingRows: pendingSplit.normalRows, upstreamFailedPendingRows: pendingSplit.failedRows,
    oldestAgeText: ageText(oldestMinutes), oldestNormalAgeText: ageText(pendingSplit.oldestNormalMinutes), oldestUpstreamFailedAgeText: ageText(pendingSplit.oldestFailedMinutes),
    silentText, silentCompact: silentMs === null ? DASH : compactDuration(silentMs), lastMatchedTime, heartbeatTime, alertTone, alertDescription, errorCount: counts.error, issueCount, cursorInsight, keyInsight,
    p50Text: rt ? fmtMs(rt.p50Ms) : DASH, p95Text: rt ? fmtMs(rt.p95Ms) : DASH, avgText: rt ? fmtMs(rt.avgMs) : DASH,
    from: filtered.length ? (safePage - 1) * PAGE_SIZE + 1 : 0, to: Math.min(safePage * PAGE_SIZE, filtered.length),
  };
}

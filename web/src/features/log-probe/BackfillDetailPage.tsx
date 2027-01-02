import { useEffect, useMemo, useRef, useState, type Key } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  Empty,
  Modal,
  Radio,
  Segmented,
  Select,
  Skeleton,
  Table,
  Tooltip,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  AlertOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DownOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { BillingBackfillRead, BillingBackfillScope, BillingRepairAction } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime, formatNumber, formatShortTime } from '@/lib/format';
import {
  buildBackfillModel,
  cursorLane,
  readVerdict,
  repairInputFor,
  replayPage,
  scopeCounts,
  scopeSearchText,
  summarizeReads,
  suggestedRepairAction,
  type BackfillCategory,
  type BackfillScopeView,
  type BackfillStatus,
  type CursorCell,
  type ReadVerdict,
} from './backfill-detail';
import './BackfillDetailPage.css';

// FR-UI-031 / FR-UI-036 / DEC-034 / DEC-040: backfill detail sub page under 运行 › 日志探测.
// The snapshot comes only from GET /api/v1/admin/billing/backfill-detail and never contacts
// upstream. The sole write is the explicit, confirmed manual cursor repair
// (POST /api/v1/admin/billing/tasks/repair, FR-BILL-046) triggered from the selected scope;
// it does not read upstream, charge budget or touch bills. Cause copy is derived from cursor +
// read evidence (never from guesses about parameters the API did not return).

type TKey = (key: string, options?: Record<string, unknown>) => string;
type Tone = 'danger' | 'warn' | 'info' | 'ok' | 'neutral';

const STATUS_KEYS: Record<BackfillStatus, string> = {
  replay: 'status.replay',
  overdue: 'status.overdue',
  never: 'status.never',
  waiting: 'status.waiting',
  paused: 'status.paused',
  error: 'status.error',
  deepScan: 'status:billingTask.deepScan',
  roundReset: 'status:billingTask.roundReset',
  paging: 'status:billingTask.paging',
};
const STATUS_TONE: Record<BackfillStatus, Tone> = {
  replay: 'danger',
  overdue: 'warn',
  never: 'info',
  waiting: 'neutral',
  paused: 'warn',
  error: 'danger',
  deepScan: 'info',
  roundReset: 'neutral',
  paging: 'info',
};
const CATEGORY_KEYS: Record<BackfillCategory, string> = {
  all: 'queue.category.all',
  replay: 'queue.category.replay',
  overdue: 'queue.category.overdue',
  never: 'queue.category.never',
};
const CURSOR_LABEL_KEYS: Record<CursorCell, string> = {
  head: 'lane.point.head',
  checkpoint: 'lane.point.checkpoint',
  tail: 'lane.point.tail',
};
const LETTER_CELLS: Record<'H' | 'C' | 'T', CursorCell> = {
  H: 'head',
  C: 'checkpoint',
  T: 'tail',
};

interface CauseStep {
  title: string;
  detail: string;
}

interface CauseText {
  tone: Tone;
  kicker: string;
  title: string;
  body: string;
  steps: CauseStep[];
  conclusion: string;
  history: string;
  laneStatus: string;
}

interface CauseContext {
  t: TKey;
  locale: string;
  timeZone: string;
  now: number;
  replayCount: number;
  replayPage: number;
}

interface AlertContext {
  t: TKey;
  locale: string;
  pending: number;
  scopes: number;
  replay: number;
  emptyReplay: number;
  nonEmptyReplay: number;
  backlog: number;
  overdue: number;
  never: number;
  page: number;
  failures: string;
  samples: string;
  errors: number;
  reason: string;
}

type AlertKind = 'disabled' | 'paused' | 'replay' | 'failures' | 'errors' | 'backlog' | 'ok';

const ALERT_TONE: Record<AlertKind, 'danger' | 'warn' | 'ok'> = {
  disabled: 'warn',
  paused: 'warn',
  replay: 'danger',
  failures: 'danger',
  errors: 'danger',
  backlog: 'warn',
  ok: 'ok',
};
const ALERT_KICKER_KEYS: Record<AlertKind, string> = {
  disabled: 'alert.kicker.collector',
  paused: 'alert.kicker.collector',
  replay: 'alert.kicker.replay',
  failures: 'alert.kicker.replay',
  errors: 'alert.kicker.replay',
  backlog: 'alert.kicker.backlog',
  ok: 'alert.kicker.ok',
};
const ALERT_PILL_KEYS: Record<'danger' | 'warn' | 'ok', string> = {
  danger: 'alert.pill.danger',
  warn: 'alert.pill.warn',
  ok: 'alert.pill.ok',
};
const ALERT_ICONS = {
  danger: <AlertOutlined />,
  warn: <WarningOutlined />,
  ok: <CheckCircleOutlined />,
} as const;

function clock(value: string | null | undefined, timeZone: string, options: { date?: boolean; ms?: boolean } = {}): string {
  if (!value) return DASH;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return DASH;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      month: options.date ? '2-digit' : undefined,
      day: options.date ? '2-digit' : undefined,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    const time = `${get('hour')}:${get('minute')}:${get('second')}`;
    const withDate = options.date ? `${get('month')}-${get('day')} ${time}` : time;
    return options.ms ? `${withDate}.${String(date.getMilliseconds()).padStart(3, '0')}` : withDate;
  } catch {
    return DASH;
  }
}

function elapsedText(ms: number | null | undefined, tr: TKey, locale: string): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH;
  if (ms < 1000) return tr('duration.ms', { value: formatNumber(Math.round(ms), locale) });
  return tr('duration.sec', { value: formatNumber(ms / 1000, locale, 2) });
}

function gapText(ms: number, tr: TKey, locale: string): string {
  const total = Math.max(0, Math.abs(ms));
  const seconds = Math.floor(total / 1000);
  if (seconds < 60) return tr('gap.seconds', { value: formatNumber(seconds, locale) });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return tr('gap.minutes', { value: formatNumber(minutes, locale) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr('gap.hours', { hours: formatNumber(hours, locale), minutes: formatNumber(minutes % 60, locale) });
  return tr('gap.days', { days: formatNumber(Math.floor(hours / 24), locale), hours: formatNumber(hours % 24, locale) });
}

function overduePhrase(nextAt: string | null, now: number, tr: TKey, locale: string): string {
  if (!nextAt) return tr('time.unscheduled');
  const at = Date.parse(nextAt);
  if (!Number.isFinite(at)) return DASH;
  const diff = now - at;
  return diff >= 0 ? tr('time.overdue', { gap: gapText(diff, tr, locale) }) : tr('time.remaining', { gap: gapText(-diff, tr, locale) });
}

// FR-UI-031: account-day tasks expose model/taskModel "*". Only the display is localized;
// scope keys, read grouping and repair payloads keep the raw "*" from the API.
const ALL_MODELS = '*';

function modelText(value: string, tr: TKey): string {
  return value === ALL_MODELS ? tr('allModels') : value;
}

function isAllModelsScope(scope: Pick<BillingBackfillScope, 'model' | 'taskModel'>): boolean {
  return scope.model === ALL_MODELS || scope.taskModel === ALL_MODELS;
}

function scopeLabel(scope: Pick<BillingBackfillScope, 'accountName' | 'model'>, tr: TKey): string {
  return [scope.accountName, modelText(scope.model, tr)].filter(Boolean).join(' · ');
}

/** Raw searchable text plus the localized all-models wording, so either one finds a "*" scope. */
function scopeFilterText(
  scope: Pick<BillingBackfillScope, 'accountName' | 'siteName' | 'model' | 'taskModel' | 'day'>,
  tr: TKey,
): string {
  const raw = scopeSearchText(scope);
  if (!isAllModelsScope(scope)) return raw;
  return `${raw} ${raw.split(ALL_MODELS).join(tr('allModels').toLowerCase())}`;
}

function filterScopes(
  views: readonly BackfillScopeView[],
  category: BackfillCategory,
  query: string,
  tr: TKey,
): BackfillScopeView[] {
  const normalized = query.trim().toLowerCase();
  return views.filter(
    (view) =>
      (category === 'all' || view.status === category) &&
      (normalized === '' || scopeFilterText(view.scope, tr).includes(normalized)),
  );
}

function totalText(scope: Pick<BillingBackfillScope, 'total'>, locale: string): string {
  return Number.isFinite(scope.total) && scope.total >= 0 ? formatNumber(scope.total, locale) : DASH;
}

function verdictText(read: BillingBackfillRead, verdict: ReadVerdict, tr: TKey): string {
  switch (verdict.kind) {
    case 'failed':
      return read.errorCode ? `${tr('verdict.failed')} · ${read.errorCode}` : tr('verdict.failed');
    case 'checkpoint':
      return tr('verdict.checkpoint');
    case 'advanced':
      return tr('verdict.advanced', { page: read.nextPage ?? DASH });
    case 'stuck':
      return tr('verdict.stuck');
    case 'back':
      return tr('verdict.back', { page: read.nextPage ?? DASH });
    default:
      return tr('verdict.unknown');
  }
}

function outcomeLabel(outcome: string, tr: TKey): string {
  if (outcome === 'committed') return tr('outcome.committed');
  if (outcome === 'failed') return tr('outcome.failed');
  return outcome || DASH;
}

function causeFor(view: BackfillScopeView, ctx: CauseContext): CauseText {
  const { t, locale, timeZone, now, replayCount, replayPage: stuckPage } = ctx;
  const s = view.scope;
  const page = s.page;
  const pageLabel = `P${page}`;
  const pageText = formatNumber(page, locale);
  const pageSizeText = formatNumber(s.pageSize, locale);
  const total = totalText(s, locale);
  const offset = Math.max(0, (page - 1) * Math.max(1, s.pageSize));
  const start = formatNumber(offset + 1, locale);
  const latestCommitted = view.latestCommitted;
  const records = latestCommitted ? formatNumber(latestCommitted.records, locale) : null;
  const lookback = s.lookback ? '1' : '0';
  const tail = s.tailTime && s.tailId ? `${clock(s.tailTime, timeZone)} · #${s.tailId}` : DASH;
  const overdue = overduePhrase(s.nextAt, now, t, locale);
  const nextAtText = s.nextAt ? formatDateTime(s.nextAt, locale, timeZone) : DASH;
  const lastAtText = s.lastAt ? formatDateTime(s.lastAt, locale, timeZone) : DASH;
  const replayText = formatNumber(replayCount, locale);
  const steps: CauseStep[] = [];

  if (view.status === 'paused') {
    return {
      tone: 'warn',
      kicker: t('cause.paused.kicker'),
      title: t('cause.paused.title'),
      body: s.pausedReason ? t('cause.paused.bodyReason', { reason: s.pausedReason }) : t('cause.paused.body'),
      steps,
      conclusion: t('cause.paused.conclusion'),
      history: '',
      laneStatus: t('lane.status.paused'),
    };
  }

  if (view.status === 'roundReset' || view.status === 'deepScan' || view.status === 'paging') {
    const title = t(STATUS_KEYS[view.status]);
    const reset = view.status === 'roundReset';
    return {
      tone: STATUS_TONE[view.status],
      kicker: t('cause.dayTask.kicker'),
      title,
      body: reset ? t('errors:stale_in_progress_reset')
        : view.status === 'deepScan' ? t('errors:head_window_exhausted')
          : t('cause.dayTask.paging', { page: pageText }),
      steps,
      conclusion: reset ? t('cause.dayTask.reset') : t('cause.dayTask.scan'),
      history: s.lastError,
      laneStatus: title,
    };
  }

  if (view.status === 'error') {
    // FR-BILL-005 / FR-BILL-046: explain the two checkpoint outcome codes instead of
    // showing only a raw code; any other lastError keeps the generic read-error copy.
    if (s.lastError === 'checkpoint_missing') {
      return {
        tone: 'warn',
        kicker: t('cause.checkpointMissing.kicker'),
        title: t('cause.checkpointMissing.title'),
        body: t('cause.checkpointMissing.body', { checkpointId: s.checkpointId || DASH }),
        steps,
        conclusion: t('cause.checkpointMissing.conclusion'),
        history: '',
        laneStatus: t('lane.status.error'),
      };
    }
    if (s.lastError === 'checkpoint_abandoned') {
      return {
        tone: 'warn',
        kicker: t('cause.checkpointAbandoned.kicker'),
        title: t('cause.checkpointAbandoned.title'),
        body: t('cause.checkpointAbandoned.body'),
        steps,
        conclusion: t('cause.checkpointAbandoned.conclusion'),
        history: '',
        laneStatus: t('lane.status.error'),
      };
    }
    return {
      tone: 'danger',
      kicker: t('cause.error.kicker'),
      title: t('cause.error.title'),
      body: t('cause.error.body', { error: s.lastError }),
      steps,
      conclusion: t('cause.error.conclusion', { error: s.lastError }),
      history: '',
      laneStatus: t('lane.status.error'),
    };
  }

  if (view.status === 'replay') {
    let title: string;
    let body: string;
    if (view.emptyPage) {
      title = t('cause.replayEmpty.title', { page: pageText });
      body = records === null
        ? t('cause.replayEmpty.bodyNoRead', { total, pageSize: pageSizeText, page: pageText, start })
        : t('cause.replayEmpty.body', { total, pageSize: pageSizeText, page: pageText, start, records });
      steps.push({
        title: t('cause.steps.empty.title', { page: pageText }),
        detail: t('cause.steps.empty.detail', { total, page: pageText, offset: formatNumber(offset, locale) }),
      });
    } else {
      title = t('cause.replayFull.title', { page: pageText, records: records ?? DASH });
      body = records === null
        ? t('cause.replayFull.bodyNoRead', { total, page: pageText })
        : t('cause.replayFull.body', { total, page: pageText, records });
      steps.push({
        title: t('cause.steps.full.title', { page: pageText }),
        detail: t('cause.steps.full.detail', { total, records: records ?? DASH }),
      });
    }
    steps.push(
      { title: t('cause.steps.crossTail.title'), detail: t('cause.steps.crossTail.detail', { lookback, tail }) },
      { title: t('cause.steps.stay.title', { page: pageText }), detail: t('cause.steps.stay.detail', { page: pageText }) },
    );
    const hit = view.hitRead;
    return {
      tone: 'danger',
      kicker: t('cause.replay.kicker', { page: pageLabel }),
      title,
      body,
      steps,
      conclusion: t('cause.replay.conclusion'),
      history: hit
        ? t('cause.replay.history', {
            time: clock(hit.at, timeZone, { ms: true }),
            hitPage: formatNumber(hit.page, locale),
            checkpointId: hit.checkpointId ? String(hit.checkpointId) : DASH,
            records: formatNumber(hit.records, locale),
            nextPage: hit.nextPage ?? DASH,
            stayPage: pageText,
          })
        : '',
      laneStatus: s.lookback ? t('lane.status.replay', { page: pageText }) : t('lane.status.replayNoLookback', { page: pageText }),
    };
  }

  if (view.status === 'never') {
    const late = view.overdue;
    const gap = s.nextAt && Number.isFinite(Date.parse(s.nextAt)) ? gapText(now - Date.parse(s.nextAt), t, locale) : DASH;
    const backlog = replayCount > 0 ? t('cause.never.backlog', { replay: replayText, page: formatNumber(stuckPage, locale) }) : t('cause.never.backlogIdle');
    steps.push(
      { title: t('cause.steps.never.title'), detail: t('cause.steps.never.detail', { scanCount: formatNumber(s.scanCount, locale) }) },
      {
        title: late ? t('cause.steps.late.title') : t('cause.steps.notYet.title'),
        detail: t('cause.steps.late.detail', { nextAt: nextAtText, overdue }),
      },
      {
        title: t('cause.steps.noFailure.title'),
        detail: replayCount > 0
          ? t('cause.steps.noFailure.backlogDetail', { replay: replayText, page: formatNumber(stuckPage, locale) })
          : t('cause.steps.noFailure.idleDetail'),
      },
    );
    return {
      tone: 'info',
      kicker: t('cause.never.kicker'),
      title: late ? t('cause.neverLate.title') : t('cause.neverWaiting.title'),
      body: late ? t('cause.neverLate.body', { nextAt: nextAtText, gap, backlog }) : t('cause.neverWaiting.body', { nextAt: nextAtText }),
      steps,
      conclusion: t('cause.never.conclusion'),
      history: '',
      laneStatus: t('lane.status.never'),
    };
  }

  if (view.status === 'overdue') {
    const gap = s.nextAt && Number.isFinite(Date.parse(s.nextAt)) ? gapText(now - Date.parse(s.nextAt), t, locale) : DASH;
    steps.push(
      {
        title: t('cause.overdue.step1Title'),
        detail: t('cause.overdue.step1Detail', { lastAt: lastAtText, scanCount: formatNumber(s.scanCount, locale) }),
      },
      {
        title: t('cause.overdue.step2Title'),
        detail: t('cause.steps.late.detail', { nextAt: nextAtText, overdue }),
      },
      {
        title: t('cause.steps.noFailure.title'),
        detail: t('cause.steps.noFailure.overdueDetail', { reads: formatNumber(s.readsInWindow ?? view.reads.length, locale) }),
      },
    );
    return {
      tone: 'warn',
      kicker: t('cause.overdue.kicker'),
      title: t('cause.overdue.title'),
      body: t('cause.overdue.body', { lastAt: lastAtText, nextAt: nextAtText, gap }),
      steps,
      conclusion: replayCount > 0
        ? t('cause.overdue.conclusionBacklog', { replay: replayText, page: formatNumber(stuckPage, locale) })
        : t('cause.overdue.conclusion'),
      history: '',
      laneStatus: t('lane.status.overdue'),
    };
  }

  return {
    tone: 'neutral',
    kicker: t('cause.waiting.kicker'),
    title: t('cause.waiting.title'),
    body: t('cause.waiting.body', { nextAt: nextAtText, lastAt: lastAtText }),
    steps,
    conclusion: t('cause.waiting.conclusion'),
    history: '',
    laneStatus: t('lane.status.waiting'),
  };
}

function alertText(kind: AlertKind, ctx: AlertContext): { title: string; body: string } {
  const { t } = ctx;
  switch (kind) {
    case 'disabled':
      return { title: t('alert.disabled.title'), body: t('alert.disabled.body', { pending: formatNumber(ctx.pending, ctx.locale), scopes: formatNumber(ctx.scopes, ctx.locale) }) };
    case 'paused':
      return {
        title: t('alert.paused.title'),
        body: ctx.reason
          ? t('alert.paused.bodyReason', { pending: formatNumber(ctx.pending, ctx.locale), scopes: formatNumber(ctx.scopes, ctx.locale), reason: ctx.reason })
          : t('alert.paused.body', { pending: formatNumber(ctx.pending, ctx.locale), scopes: formatNumber(ctx.scopes, ctx.locale) }),
      };
    case 'replay':
      return {
        title: t('alert.replay.title', { page: formatNumber(ctx.page, ctx.locale) }),
        body: t('alert.replay.body', {
          replay: formatNumber(ctx.replay, ctx.locale),
          page: formatNumber(ctx.page, ctx.locale),
          empty: formatNumber(ctx.emptyReplay, ctx.locale),
          nonEmpty: formatNumber(ctx.nonEmptyReplay, ctx.locale),
          backlog: formatNumber(ctx.backlog, ctx.locale),
          pending: formatNumber(ctx.pending, ctx.locale),
          failures: ctx.failures,
        }),
      };
    case 'failures':
      return {
        title: t('alert.failures.title', { failures: ctx.failures }),
        body: t('alert.failures.body', { samples: ctx.samples, failures: ctx.failures }),
      };
    case 'errors':
      return {
        title: t('alert.errors.title', { count: formatNumber(ctx.errors, ctx.locale) }),
        body: t('alert.errors.body'),
      };
    case 'backlog':
      return {
        title: t('alert.backlog.title', { backlog: formatNumber(ctx.backlog, ctx.locale) }),
        body: t('alert.backlog.body', {
          overdue: formatNumber(ctx.overdue, ctx.locale),
          never: formatNumber(ctx.never, ctx.locale),
          pending: formatNumber(ctx.pending, ctx.locale),
          failures: ctx.failures,
        }),
      };
    default:
      return {
        title: t('alert.ok.title'),
        body: t('alert.ok.body', {
          scopes: formatNumber(ctx.scopes, ctx.locale),
          pending: formatNumber(ctx.pending, ctx.locale),
          failures: ctx.failures,
        }),
      };
  }
}

function RawFields({ read, locale, timeZone, tr }: { read: BillingBackfillRead; locale: string; timeZone: string; tr: TKey }) {
  const rows: Array<[string, string]> = [
    [tr('raw.readId'), read.readId || DASH],
    [tr('raw.at'), formatDateTime(read.at, locale, timeZone)],
    [tr('raw.page'), `P${read.page} / ${formatNumber(read.pageSize, locale)} / ${formatNumber(read.total, locale)}`],
    [tr('raw.next'), `${read.nextPage === null ? DASH : `P${read.nextPage}`} / ${formatNumber(read.scanCount, locale)}`],
    [tr('raw.hit'), String(read.checkpointHit)],
    [tr('raw.checkpoint'), `${read.checkpointTime ? formatDateTime(read.checkpointTime, locale, timeZone) : DASH} · #${read.checkpointId || DASH}`],
    [tr('raw.approx'), `${String(read.approximate)} / ${read.errorCode || DASH}`],
    [tr('raw.nextAt'), read.nextAt ? formatDateTime(read.nextAt, locale, timeZone) : DASH],
  ];
  return (
    <div className="mh-bf-raw">
      {rows.map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <code>{value}</code>
        </div>
      ))}
    </div>
  );
}

export default function BackfillDetailPage() {
  const { t, i18n } = useTranslation(['backfillDetail', 'common']);
  const tr = t as unknown as TKey;
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();
  const { message } = App.useApp();
  const queryClient = useQueryClient();

  const [category, setCategory] = useState<BackfillCategory>('all');
  const [queryText, setQueryText] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<readonly Key[]>([]);
  const readsRef = useRef<HTMLDivElement | null>(null);
  const [tableBodyHeight, setTableBodyHeight] = useState(0);
  const [repairTarget, setRepairTarget] = useState<BillingBackfillScope | null>(null);
  const [repairAction, setRepairAction] = useState<BillingRepairAction>('restart_round');
  const [repairError, setRepairError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);

  const query = useQuery({
    queryKey: ['billing-backfill-detail'],
    queryFn: api.billingBackfillDetail,
    refetchInterval: 30_000,
  });

  const model = useMemo(() => (query.data ? buildBackfillModel(query.data) : null), [query.data]);
  const views = model?.views ?? [];
  const now = model?.now ?? Date.now();
  const visible = useMemo(() => filterScopes(views, category, queryText, tr), [views, category, queryText, tr, locale]);

  // Keep a concrete selection: once a scope disappears, fall back to the first visible one.
  useEffect(() => {
    if (!query.data) return;
    setSelectedKey((previous) => {
      if (previous && views.some((view) => view.key === previous)) return previous;
      return views[0]?.key ?? null;
    });
  }, [query.data, views]);

  const selected = useMemo<BackfillScopeView | null>(() => {
    if (!views.length) return null;
    if (selectedKey) {
      const active = views.find((view) => view.key === selectedKey);
      if (active && visible.some((view) => view.key === active.key)) return active;
    }
    return visible[0] ?? (selectedKey ? views.find((view) => view.key === selectedKey) : undefined) ?? views[0];
  }, [views, visible, selectedKey]);

  const selectedViewKey = selected?.key ?? null;
  const readCount = selected?.reads.length ?? 0;

  // The read table owns the remaining height; measure its thead so the tbody scrolls
  // inside the card instead of pushing the page below the viewport (FR-UX-019).
  useEffect(() => {
    const container = readsRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const head = container.querySelector('.mh-bf-block-head');
      const thead = container.querySelector('thead');
      const headHeight = head instanceof HTMLElement ? head.getBoundingClientRect().height : 0;
      const theadHeight = thead instanceof HTMLElement ? thead.getBoundingClientRect().height : 0;
      const available = container.clientHeight - headHeight - theadHeight - 2;
      setTableBodyHeight(available > 0 ? Math.floor(available) : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selectedViewKey, readCount, query.data]);

  useEffect(() => {
    setExpandedKeys([]);
  }, [selectedViewKey]);

  useEffect(() => {
    if (!selectedKey) return;
    const row = document.querySelector<HTMLElement>('.mh-bf-scope-list .mh-bf-scope-row.is-selected');
    const list = row?.closest<HTMLElement>('.mh-bf-scope-list');
    if (!row || !list) return;
    const rowRect = row.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (rowRect.top >= listRect.top && rowRect.bottom <= listRect.bottom) return;
    list.scrollTop += rowRect.top - listRect.top - (listRect.height - rowRect.height) / 2;
  }, [selectedKey, query.data, category, queryText]);

  const refresh = async () => {
    const result = await query.refetch();
    if (result.isError) message.error(errorText(result.error));
    else message.success(tr('refresh.success'));
  };

  // FR-UI-036 / FR-BILL-046: snapshot the selected task before opening the modal so the
  // confirmation always names the exact raw-spelled task and its cursorVersion.
  const openRepair = (scope: BillingBackfillScope) => {
    setRepairTarget({ ...scope });
    setRepairAction(suggestedRepairAction(scope));
    setRepairError(null);
    setRepairing(false);
  };

  const closeRepair = () => {
    if (repairing) return;
    setRepairTarget(null);
    setRepairError(null);
  };

  const submitRepair = async () => {
    if (!repairTarget || repairing) return;
    setRepairing(true);
    setRepairError(null);
    try {
      await api.repairBillingTask(repairInputFor(repairTarget, repairAction));
      message.success(
        repairAction === 'clear_checkpoint'
          ? tr('repair.success.clear_checkpoint')
          : tr('repair.success.restart_round'),
      );
      setRepairing(false);
      setRepairTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['billing-backfill-detail'] });
    } catch (error) {
      setRepairError(errorText(error));
      setRepairing(false);
    }
  };

  const selectScope = (key: string) => {
    setSelectedKey(key);
  };

  const handleCategory = (next: BackfillCategory) => {
    setCategory(next);
    const nextVisible = filterScopes(views, next, queryText, tr);
    if (nextVisible.length > 0 && !nextVisible.some((view) => view.key === selectedKey)) {
      setSelectedKey(nextVisible[0].key);
    }
  };

  const handleSearch = (value: string) => {
    setQueryText(value);
    const nextVisible = filterScopes(views, category, value, tr);
    if (nextVisible.length > 0 && !nextVisible.some((view) => view.key === selectedKey)) {
      setSelectedKey(nextVisible[0].key);
    }
  };

  const handlePick = (value: string | undefined) => {
    if (!value) {
      setSelectedKey(null);
      setQueryText('');
      return;
    }
    const view = views.find((item) => item.key === value);
    setSelectedKey(value);
    if (view) setQueryText(scopeLabel(view.scope, tr));
  };

  const clearTypedQuery = () => {
    setQueryText('');
    const nextVisible = filterScopes(views, category, '', tr);
    if (nextVisible.length > 0 && !nextVisible.some((view) => view.key === selectedKey)) {
      setSelectedKey(nextVisible[0].key);
    }
  };

  const copySummary = async () => {
    if (!selected || !model) return;
    const cause = causeFor(selected, {
      t: tr,
      locale,
      timeZone,
      now,
      replayCount: counts.replay,
      replayPage: page,
    });
    const s = selected.scope;
    const account = s.accountName || tr('fallback.account', { id: s.accountId });
    const site = s.siteName || tr('fallback.site', { id: s.siteId });
    const latest = selected.latestRead;
    const latestCopy = latest
      ? tr('copy.latestRead', {
          page: formatNumber(latest.page, locale),
          records: formatNumber(latest.records, locale),
          total: formatNumber(latest.total, locale),
          elapsed: elapsedText(latest.elapsedMs, tr, locale),
          verdict: verdictText(latest, readVerdict(latest), tr),
        })
      : tr('copy.latestNever', { time: formatDateTime(s.lastAt, locale, timeZone) });
    const text = tr('copy.summary', {
      time: formatDateTime(query.data?.generatedAt, locale, timeZone),
      timeZone,
      model: modelText(s.model, tr),
      account,
      site,
      day: s.day,
      status: tr(STATUS_KEYS[selected.status], { page: s.page }),
      title: cause.title,
      conclusion: cause.conclusion,
      cursor: tr('copy.cursor', {
        head: s.headTime && s.headId ? `${formatDateTime(s.headTime, locale, timeZone)} #${s.headId}` : DASH,
        checkpoint: s.checkpointTime && s.checkpointId ? `${formatDateTime(s.checkpointTime, locale, timeZone)} #${s.checkpointId}` : DASH,
        tail: s.tailTime && s.tailId ? `${formatDateTime(s.tailTime, locale, timeZone)} #${s.tailId}` : DASH,
      }),
      latest: latestCopy,
    });
    try {
      await navigator.clipboard.writeText(text);
      message.success(tr('copy.copied'));
    } catch {
      message.warning(tr('copy.copyFailed'));
    }
  };

  const counts = scopeCounts(views);
  const page = replayPage(views);
  const summary = summarizeReads(views, query.data?.reads);

  const data = query.data;
  const failuresNumber = data?.readTelemetry ? data.readTelemetry.failures : null;
  const failuresText = failuresNumber === null ? DASH : formatNumber(failuresNumber, locale);
  const samplesText = data?.readTelemetry ? formatNumber(data.readTelemetry.samples, locale) : DASH;
  const backlog = counts.overdue + counts.never;
  const emptyReplay = views.filter((view) => view.status === 'replay' && view.emptyPage).length;
  let alertKind: AlertKind = 'ok';
  if (data) {
    if (!data.enabled) alertKind = 'disabled';
    else if (data.freshness.paused) alertKind = 'paused';
    else if (counts.replay > 0) alertKind = 'replay';
    else if (failuresNumber !== null && failuresNumber > 0) alertKind = 'failures';
    else if (counts.error > 0) alertKind = 'errors';
    else if (backlog > 0) alertKind = 'backlog';
  }
  const alertTone = ALERT_TONE[alertKind];
  const alertCopy = data
    ? alertText(alertKind, {
        t: tr,
        locale,
        pending: data.freshness.pendingRows,
        scopes: views.length,
        replay: counts.replay,
        emptyReplay,
        nonEmptyReplay: counts.replay - emptyReplay,
        backlog,
        overdue: counts.overdue,
        never: counts.never,
        page,
        failures: failuresText,
        samples: samplesText,
        errors: counts.error,
        reason: (data.freshness.pauseReasons ?? []).join(' · '),
      })
    : { title: '', body: '' };

  const cause = selected && data
    ? causeFor(selected, { t: tr, locale, timeZone, now, replayCount: counts.replay, replayPage: page })
    : null;

  const selectedReads = selected?.reads ?? [];
  const selectedFailed = selectedReads.filter((read) => read.outcome === 'failed' || Boolean(read.errorCode)).length;
  const latestRead = selected?.latestRead ?? null;
  const selectedLatestVerdict = latestRead ? readVerdict(latestRead) : null;
  const selectedAccount = selected
    ? selected.scope.accountName || tr('fallback.account', { id: selected.scope.accountId })
    : '';
  const selectedSite = selected
    ? selected.scope.siteName || tr('fallback.site', { id: selected.scope.siteId })
    : '';

  const columns: TableColumnsType<BillingBackfillRead> = [
    {
      title: tr('reads.col.time'),
      dataIndex: 'at',
      key: 'time',
      width: 106,
      render: (value: string) => (
        <Tooltip title={formatDateTime(value, locale, timeZone)}>
          <span className="mh-bf-mono mh-bf-read-time">{clock(value, timeZone, { ms: true })}</span>
        </Tooltip>
      ),
    },
    {
      title: tr('reads.col.page'),
      dataIndex: 'page',
      key: 'page',
      width: 50,
      render: (value: number) => <span className="mh-bf-read-page">{`P${value}`}</span>,
    },
    {
      title: tr('reads.col.count'),
      key: 'count',
      width: 106,
      render: (_, read) => (
        <span className="mh-bf-read-count">
          <b>{formatNumber(read.records, locale)}</b>
          {' / '}
          {formatNumber(read.total, locale)} <small>{tr('unit.rows')}</small>
        </span>
      ),
    },
    {
      title: tr('reads.col.elapsed'),
      dataIndex: 'elapsedMs',
      key: 'elapsed',
      width: 72,
      render: (value: number) => <span className="mh-bf-mono mh-bf-read-ms">{elapsedText(value, tr, locale)}</span>,
    },
    {
      title: tr('reads.col.verdict'),
      key: 'verdict',
      render: (_, read) => {
        const verdict = readVerdict(read);
        const text = verdictText(read, verdict, tr);
        return (
          <Tooltip title={text}>
            <span className={`mh-bf-verdict is-${verdict.tone}`}>{text}</span>
          </Tooltip>
        );
      },
    },
    {
      title: tr('reads.col.readId'),
      dataIndex: 'readId',
      key: 'readId',
      width: 92,
      render: (value: string) =>
        value ? (
          <Tooltip title={value}>
            <span className="mh-bf-mono mh-bf-read-id">{value.slice(0, 8)}</span>
          </Tooltip>
        ) : (
          <span className="mh-bf-dim">{DASH}</span>
        ),
    },
    {
      title: tr('reads.col.nextAt'),
      dataIndex: 'nextAt',
      key: 'nextAt',
      width: 78,
      render: (value: string | null) =>
        value ? (
          <Tooltip title={formatDateTime(value, locale, timeZone)}>
            <span className="mh-bf-mono mh-bf-read-next">{clock(value, timeZone)}</span>
          </Tooltip>
        ) : (
          <span className="mh-bf-dim">{DASH}</span>
        ),
    },
  ];
  columns.push(Table.EXPAND_COLUMN);

  const selectOptions = visible.map((view) => ({
    value: view.key,
    label: scopeLabel(view.scope, tr),
    searchText: `${scopeFilterText(view.scope, tr)} ${scopeLabel(view.scope, tr)}`,
  }));
  const optionsByKey = new Map(visible.map((view) => [view.key, view]));
  // Never pass a value that is not in the current options: rc-select would render the raw
  // "accountId|model|day" key as the selected label while the query matches nothing.
  const comboValue = selectedKey && optionsByKey.has(selectedKey) ? selectedKey : undefined;
  const lane = selected ? cursorLane(selected.scope) : { points: [], markers: [] };

  return (
    <div className="mh-bf-page">
      <header className="mh-bf-head">
        <div className="mh-bf-title-block">
          <h1>{tr('page.title')}</h1>
          <p>{tr('page.subtitle')}</p>
        </div>
        <div className="mh-bf-head-actions">
          <Button size="small" icon={<ReloadOutlined spin={query.isFetching} />} onClick={() => void refresh()}>
            {tr('common:action.refresh')}
          </Button>
          <Button size="small" type="primary" icon={<CopyOutlined />} disabled={!selected || !data} onClick={() => void copySummary()}>
            {tr('actions.copy')}
          </Button>
        </div>
      </header>

      {query.isPending ? (
        <div className="mh-bf-card mh-bf-loading">
          <Skeleton active paragraph={{ rows: 9 }} />
        </div>
      ) : query.isError || !data ? (
        <Alert
          type="error"
          showIcon
          message={tr('load.error')}
          description={errorText(query.error)}
          action={<Button size="small" onClick={() => void query.refetch()}>{tr('common:action.retry')}</Button>}
        />
      ) : (
        <>
          <section className={`mh-bf-alert is-${alertTone}`} role="status" aria-label={tr('alert.aria')}>
            <span className="mh-bf-alert-icon">{ALERT_ICONS[alertTone]}</span>
            <div className="mh-bf-alert-main">
              <div className="mh-bf-kicker">{tr(ALERT_KICKER_KEYS[alertKind])}</div>
              <h2>{alertCopy.title}</h2>
              <p>{alertCopy.body}</p>
            </div>
            <div className="mh-bf-alert-side">
              <span className={`mh-bf-pill is-${alertTone}`}>
                <i className="mh-bf-dot" />
                {tr(ALERT_PILL_KEYS[alertTone])}
              </span>
              <span className="mh-bf-snapshot">
                <ClockCircleOutlined />
                {tr('alert.api', { time: clock(data.generatedAt, timeZone) })}
              </span>
            </div>
          </section>

          <section className="mh-bf-kpis" aria-label={tr('kpi.aria')}>
            <div className="mh-bf-kpi is-warn">
              <div className="mh-bf-kpi-label">{tr('kpi.pending')}</div>
              <div className="mh-bf-kpi-value">
                {formatNumber(data.freshness.pendingRows, locale)}
                <small>{tr('kpi.pendingUnit')}</small>
              </div>
              <div className="mh-bf-kpi-sub">
                {data.freshness.oldestPendingMinutes === null
                  ? tr('kpi.pendingSubUnknown', { target: formatNumber(Math.round(data.freshness.targetDelaySeconds / 60), locale) })
                  : tr('kpi.pendingSub', {
                      oldest: formatNumber(data.freshness.oldestPendingMinutes, locale),
                      target: formatNumber(Math.round(data.freshness.targetDelaySeconds / 60), locale),
                    })}
              </div>
            </div>
            <div className={`mh-bf-kpi ${counts.replay > 0 ? 'is-danger' : 'is-ok'}`}>
              <div className="mh-bf-kpi-label">{tr('kpi.replay', { page: formatNumber(page, locale) })}</div>
              <div className="mh-bf-kpi-value">
                {formatNumber(counts.replay, locale)}
                <small>{tr('kpi.replayUnit', { scopes: formatNumber(views.length, locale) })}</small>
              </div>
              <div className="mh-bf-kpi-sub">
                {tr('kpi.replaySub', {
                  reads: formatNumber(summary.inWindow, locale),
                  sample: formatNumber(summary.sample, locale),
                  stuck: formatNumber(summary.stuck, locale),
                })}
              </div>
            </div>
            <div className={`mh-bf-kpi ${failuresNumber === null ? 'is-neutral' : failuresNumber > 0 ? 'is-danger' : 'is-ok'}`}>
              <div className="mh-bf-kpi-label">{tr('kpi.failures')}</div>
              <div className="mh-bf-kpi-value">
                {failuresText}
                {data.readTelemetry ? <small>{tr('kpi.failuresUnit', { samples: samplesText })}</small> : null}
              </div>
              <div className="mh-bf-kpi-sub">
                {data.readTelemetry
                  ? tr('kpi.failuresSub', {
                      p95: formatNumber(data.readTelemetry.p95Ms, locale),
                      avg: formatNumber(data.readTelemetry.avgMs, locale),
                    })
                  : tr('kpi.failuresUnknown')}
              </div>
            </div>
            <div className="mh-bf-kpi is-neutral">
              <div className="mh-bf-kpi-label">{tr('kpi.writeback')}</div>
              <div className="mh-bf-kpi-value mh-bf-kpi-time">
                {data.freshness.lastMatchedAt ? formatShortTime(data.freshness.lastMatchedAt, locale, timeZone) : DASH}
              </div>
              <div className="mh-bf-kpi-sub">
                {tr('kpi.writebackSub', {
                  rows: formatNumber(data.ledger.rows, locale),
                  matches: formatNumber(data.ledger.pendingKeyMatch, locale),
                  conflicts: formatNumber(data.ledger.conflicts, locale),
                  expired: formatNumber(data.ledger.expired, locale),
                })}
              </div>
            </div>
          </section>

          {views.length === 0 ? (
            <div className="mh-bf-card mh-bf-empty-card">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <div className="mh-bf-empty-copy">
                    <b>{tr('empty.title')}</b>
                    <span>{tr('empty.description')}</span>
                  </div>
                }
              />
            </div>
          ) : (
            <div className="mh-bf-workbench">
              <aside className="mh-bf-card mh-bf-scope-pane" aria-label={tr('queue.aria')}>
                <div className="mh-bf-pane-head">
                  <div>
                    <h3>{tr('queue.title')}</h3>
                    <p>{tr('queue.sub')}</p>
                  </div>
                  <span className="mh-bf-count">{formatNumber(views.length, locale)}</span>
                </div>
                <div className="mh-bf-chips" role="group" aria-label={tr('queue.categoryAria')}>
                  <CategoryChips category={category} counts={counts} page={page} tr={tr} locale={locale} onChange={handleCategory} />
                </div>
                <div className="mh-bf-combo-row">
                  <Select<string>
                    className="mh-bf-combo"
                    showSearch
                    allowClear
                    searchValue={queryText}
                    onSearch={handleSearch}
                    value={comboValue}
                    onChange={handlePick}
                    options={selectOptions}
                    filterOption={(input, option) =>
                      String((option as { searchText?: string } | undefined)?.searchText ?? '')
                        .toLowerCase()
                        .includes(input.trim().toLowerCase())
                    }
                    optionRender={(option) => {
                      const view = optionsByKey.get(String(option.value));
                      if (!view) return option.label;
                      return (
                        <div className="mh-bf-option">
                          <span className="mh-bf-option-main">
                            <b>{modelText(view.scope.model, tr)}</b>
                            <small>
                              {view.scope.accountName || tr('fallback.account', { id: view.scope.accountId })}
                              {' · '}
                              {view.scope.siteName || tr('fallback.site', { id: view.scope.siteId })}
                            </small>
                          </span>
                          <span className="mh-bf-option-side">
                            <span className={`mh-bf-pill is-${STATUS_TONE[view.status]}`}>
                              <i className="mh-bf-dot" />
                              {tr(STATUS_KEYS[view.status], { page: view.scope.page })}
                            </span>
                            <small>{queueReadsMeta(view, tr, locale, timeZone)}</small>
                          </span>
                        </div>
                      );
                    }}
                    popupRender={(menu) => (
                      <div className="mh-bf-combo-pop">
                        <div className="mh-bf-combo-head">
                          <span>{tr('queue.comboDropdownTitle')}</span>
                          <span>{tr('queue.comboResults', { count: formatNumber(visible.length, locale) })}</span>
                        </div>
                        {menu}
                        <div className="mh-bf-combo-foot">
                          <InfoCircleOutlined />
                          {tr('queue.comboFoot')}
                        </div>
                      </div>
                    )}
                    notFoundContent={
                      <div className="mh-bf-combo-empty">
                        <b>{tr('queue.comboNoMatch')}</b>
                        <span>{tr('queue.comboEmptyDesc')}</span>
                      </div>
                    }
                    placeholder={tr('queue.comboPlaceholder')}
                    aria-label={tr('queue.comboAria')}
                    suffixIcon={<DownOutlined />}
                  />
                  {queryText && comboValue === undefined ? (
                    <Button
                      type="text"
                      size="small"
                      className="mh-bf-combo-clear"
                      icon={<CloseCircleOutlined />}
                      aria-label={tr('queue.comboClear')}
                      onClick={clearTypedQuery}
                    />
                  ) : null}
                </div>
                <div className="mh-bf-list-caption">
                  <span>{tr('queue.caption', { shown: formatNumber(visible.length, locale), all: formatNumber(views.length, locale) })}</span>
                  <span>{tr('queue.captionMeta')}</span>
                </div>
                <div className="mh-bf-scope-list" role="listbox" aria-label={tr('queue.listAria')}>
                  {visible.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        <div className="mh-bf-empty-copy">
                          <b>{tr('queue.emptyTitle')}</b>
                          <span>{tr('queue.emptyDesc')}</span>
                        </div>
                      }
                    />
                  ) : (
                    visible.map((view) => {
                      const isSelected = view.key === selected?.key;
                      return (
                        <Button
                          key={view.key}
                          type="text"
                          block
                          role="option"
                          aria-selected={isSelected}
                          className={`mh-bf-scope-row${isSelected ? ' is-selected' : ''}`}
                          onClick={() => selectScope(view.key)}
                        >
                          <span className="mh-bf-scope-row-top">
                            <b>{modelText(view.scope.model, tr)}</b>
                            <span className={`mh-bf-pill is-${STATUS_TONE[view.status]}`}>
                              <i className="mh-bf-dot" />
                              {tr(STATUS_KEYS[view.status], { page: view.scope.page })}
                            </span>
                          </span>
                          <span className="mh-bf-scope-row-sub">
                            {view.scope.accountName || tr('fallback.account', { id: view.scope.accountId })}
                            {' · '}
                            {view.scope.siteName || tr('fallback.site', { id: view.scope.siteId })}
                            {view.scope.taskModel && view.scope.taskModel !== view.scope.model ? (
                              <>
                                {' · '}
                                <code className="mh-bf-raw-spelling">{modelText(view.scope.taskModel, tr)}</code>
                              </>
                            ) : null}
                          </span>
                          <span className="mh-bf-scope-row-meta">
                            <span className="mh-bf-mono">
                              {tr('queue.cursor', {
                                page: formatNumber(view.scope.page, locale),
                                records: readRecords(view, locale),
                                total: totalText(view.scope, locale),
                              })}
                            </span>
                            <i>·</i>
                            <span>{queueReadsMeta(view, tr, locale, timeZone)}</span>
                            <time className="mh-bf-mono">
                              {view.latestRead
                                ? clock(view.latestRead.at, timeZone)
                                : view.scope.nextAt
                                  ? clock(view.scope.nextAt, timeZone)
                                  : DASH}
                            </time>
                          </span>
                        </Button>
                      );
                    })
                  )}
                </div>
              </aside>

              <section className="mh-bf-card mh-bf-detail" aria-label={tr('detail.aria')} aria-live="polite">
                {!selected || !cause ? (
                  <div className="mh-bf-detail-empty">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('detail.selectScope')} />
                  </div>
                ) : (
                  <>
                    <div className="mh-bf-detail-head">
                      <div className="mh-bf-detail-title">
                        <div className="mh-bf-eyebrow">
                          {selectedAccount}
                          {' · '}
                          {selectedSite}
                          {' · '}
                          {selected.scope.day}
                        </div>
                        <h2>{modelText(selected.scope.model, tr)}</h2>
                        {selected.scope.taskModel && selected.scope.taskModel !== selected.scope.model ? (
                          <div className="mh-bf-task-spelling" title={tr('detail.taskModelHint')}>
                            <code>{modelText(selected.scope.taskModel, tr)}</code>
                          </div>
                        ) : null}
                      </div>
                      <div className="mh-bf-head-right">
                        <Button
                          size="small"
                          className="mh-bf-repair-trigger"
                          icon={<ToolOutlined />}
                          onClick={() => openRepair(selected.scope)}
                        >
                          {tr('repair.open')}
                        </Button>
                        <span className={`mh-bf-pill is-${STATUS_TONE[selected.status]}`}>
                          <i className="mh-bf-dot" />
                          {tr(STATUS_KEYS[selected.status], { page: selected.scope.page })}
                        </span>
                        <span className="mh-bf-snapshot">
                          <ClockCircleOutlined />
                          {selected.latestRead || selected.scope.lastAt
                            ? tr('detail.lastRead', {
                                time: clock(selected.latestRead ? selected.latestRead.at : selected.scope.lastAt, timeZone),
                              })
                            : tr('detail.neverRead')}
                        </span>
                      </div>
                    </div>

                    <div className="mh-bf-detail-body">
                      <section className={`mh-bf-cause is-${cause.tone}`} aria-label={tr('cause.aria')}>
                        <div className="mh-bf-cause-head">
                          <div className="mh-bf-kicker">{cause.kicker}</div>
                          <h3>{cause.title}</h3>
                        </div>
                        <p className="mh-bf-cause-body">{cause.body}</p>
                        {cause.steps.length > 0 ? (
                          <div className="mh-bf-cause-chain">
                            {cause.steps.map((step, index) => (
                              <span className="mh-bf-cause-step-wrap" key={`${step.title}-${index}`}>
                                {index > 0 ? (
                                  <span className="mh-bf-cause-arrow" aria-hidden="true">
                                    <span>&rarr;</span>
                                  </span>
                                ) : null}
                                <span className="mh-bf-cause-step">
                                  <i>{index + 1}</i>
                                  <span>
                                    <b>{step.title}</b>
                                    <small>{step.detail}</small>
                                  </span>
                                </span>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="mh-bf-cause-conclusion">
                          <InfoCircleOutlined />
                          <span>{cause.conclusion}</span>
                        </div>
                        {cause.history ? (
                          <div className="mh-bf-cause-history">
                            <ClockCircleOutlined />
                            <span>{cause.history}</span>
                          </div>
                        ) : null}
                      </section>

                      <div className="mh-bf-evidence">
                        <div className="mh-bf-cursor">
                          <div className="mh-bf-block-head">
                            <h4>{tr('lane.title')}</h4>
                            <span>{tr('lane.sub')}</span>
                          </div>
                          {lane.points.length === 0 ? (
                            <div className="mh-bf-lane-empty">
                              <InfoCircleOutlined />
                              {tr('lane.empty')}
                            </div>
                          ) : (
                            <>
                              <div className="mh-bf-lane-top">
                                <span>{tr('lane.newer')}</span>
                                <span className="mh-bf-lane-rule" />
                                <span>{tr('lane.older')}</span>
                              </div>
                              <div className="mh-bf-lane-track">
                                <div className="mh-bf-lane-line" />
                                {lane.markers.map((marker) => (
                                  <span
                                    key={marker.key}
                                    className={`mh-bf-lane-marker is-${marker.cls}${marker.letters.length > 1 ? ' is-stacked' : ''}`}
                                    style={{ left: `${marker.position}%` }}
                                    title={tr('lane.markerTitle', {
                                      label: marker.letters.map((letter) => tr(CURSOR_LABEL_KEYS[LETTER_CELLS[letter]])).join(' / '),
                                      time: formatDateTime(marker.time, locale, timeZone),
                                      id: marker.id,
                                    })}
                                  >
                                    {marker.letters.join(' ')}
                                  </span>
                                ))}
                              </div>
                              <div className="mh-bf-lane-legend">
                                {lane.points.map((point) => (
                                  <div key={point.letter} className={`mh-bf-lane-point is-${point.cls}`}>
                                    <i>{point.letter}</i>
                                    <div>
                                      <span>{tr(CURSOR_LABEL_KEYS[point.cls])}</span>
                                      <b className="mh-bf-mono">
                                        {clock(point.time, timeZone, { date: true })}
                                        <small> #{point.id}</small>
                                      </b>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                          <div className="mh-bf-lane-status">
                            <InfoCircleOutlined />
                            <span>{cause.laneStatus}</span>
                          </div>
                        </div>

                        <aside className={`mh-bf-now${latestRead ? '' : ' is-quiet'}`} aria-label={tr('now.aria')}>
                          <div className="mh-bf-now-head">
                            <span>{tr('now.title')}</span>
                            <span className="mh-bf-mono">
                              {latestRead
                                ? clock(latestRead.at, timeZone, { ms: true })
                                : selected.scope.lastAt
                                  ? clock(selected.scope.lastAt, timeZone)
                                  : DASH}
                            </span>
                          </div>
                          {latestRead && selectedLatestVerdict ? (
                            <>
                              <div className="mh-bf-now-top">
                                <div>
                                  <b className={selectedLatestVerdict.kind === 'failed' ? 'is-bad' : undefined}>
                                    {formatNumber(latestRead.records, locale)}
                                    <small>{tr('now.recordsUnit')}</small>
                                  </b>
                                  <span>{tr('now.total', { total: formatNumber(latestRead.total, locale) })}</span>
                                </div>
                                <div>
                                  <b>{elapsedText(latestRead.elapsedMs, tr, locale)}</b>
                                  <span>{tr('now.elapsedUnit', { outcome: outcomeLabel(latestRead.outcome, tr) })}</span>
                                </div>
                              </div>
                              <div className="mh-bf-now-answer">
                                <div>
                                  <span>{tr('now.nextPageLabel')}</span>
                                  {selectedLatestVerdict.kind === 'failed' ? (
                                    <b className="is-bad">{tr('verdict.failed')}</b>
                                  ) : latestRead.nextPage === null || latestRead.nextPage === undefined ? (
                                    <b>{tr('now.unknownNext')}</b>
                                  ) : latestRead.nextPage > latestRead.page ? (
                                    <b>{tr('now.advanced', { page: latestRead.nextPage })}</b>
                                  ) : (
                                    <b className="is-bad">{tr('now.stuck', { page: latestRead.nextPage })}</b>
                                  )}
                                </div>
                                <div>
                                  <span>{tr('now.checkpointLabel')}</span>
                                  <b>{latestRead.checkpointHit ? tr('now.hit') : tr('now.miss')}</b>
                                </div>
                              </div>
                              <div className="mh-bf-now-raw">
                                {selectedLatestVerdict.kind === 'failed'
                                  ? tr('now.rawFailed', { code: latestRead.errorCode || DASH, scanCount: formatNumber(latestRead.scanCount, locale) })
                                  : tr('now.rawNext', {
                                      nextPage: latestRead.nextPage ?? DASH,
                                      lookback: selected.scope.lookback ? 1 : 0,
                                      hit: String(latestRead.checkpointHit),
                                    })}
                              </div>
                            </>
                          ) : (
                            <>
                              <p className="mh-bf-now-none">
                                {selected.scope.lastAt ? tr('now.noneWindow') : tr('now.noneNever')}
                              </p>
                              <div className="mh-bf-now-raw">
                                {tr('now.raw', {
                                  nextAt: selected.scope.nextAt ? formatDateTime(selected.scope.nextAt, locale, timeZone) : DASH,
                                  scanCount: formatNumber(selected.scope.scanCount, locale),
                                })}
                              </div>
                            </>
                          )}
                        </aside>
                      </div>

                      <div className="mh-bf-reads" ref={readsRef}>
                        <div className="mh-bf-block-head">
                          <h4>{tr('reads.title')}</h4>
                          <span>
                            {selectedReads.length === 0
                              ? tr('reads.captionEmpty')
                              : selectedFailed > 0
                                ? tr('reads.captionMixed', {
                                    count: formatNumber(selectedReads.length, locale),
                                    failed: formatNumber(selectedFailed, locale),
                                  })
                                : tr('reads.caption', { count: formatNumber(selectedReads.length, locale) })}
                          </span>
                        </div>
                        {selectedReads.length === 0 ? (
                          <div className="mh-bf-empty-small">
                            <InfoCircleOutlined />
                            <div>
                              <b>{tr('reads.emptyTitle')}</b>
                              <span>{tr('reads.emptyDesc')}</span>
                            </div>
                          </div>
                        ) : (
                          <div className="mh-bf-reads-wrap">
                            <Table<BillingBackfillRead>
                              className="mh-bf-table"
                              size="small"
                              columns={columns}
                              dataSource={selectedReads}
                              rowKey={(read) => read.readId || `${read.accountId}|${read.model}|${read.day}|${read.at}|${read.page}`}
                              pagination={false}
                              tableLayout="fixed"
                              scroll={{ x: 620, y: Math.max(120, tableBodyHeight) }}
                              expandable={{
                                expandedRowKeys: expandedKeys,
                                onExpandedRowsChange: (keys) => setExpandedKeys(keys),
                                expandedRowRender: (read) => <RawFields read={read} locale={locale} timeZone={timeZone} tr={tr} />,
                                expandRowByClick: true,
                                columnTitle: '',
                                expandIcon: ({ expanded, onExpand, record }) => (
                                  <Button
                                    type="text"
                                    size="small"
                                    className="mh-bf-expand-btn"
                                    aria-label={expanded ? tr('reads.collapse') : tr('reads.expand')}
                                    aria-expanded={expanded}
                                    icon={<DownOutlined rotate={expanded ? 180 : 0} />}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      onExpand(record, event);
                                    }}
                                  />
                                ),
                              }}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}

          <div className="mh-bf-foot">
            <span>{tr('footer.data', { time: formatDateTime(data.generatedAt, locale, timeZone) })}</span>
            <span>{tr('footer.evidence')}</span>
          </div>
        </>
      )}

      {/* FR-UI-036 / FR-BILL-046: the only write from this page — explicit manual cursor repair. */}
      <Modal
        open={repairTarget !== null}
        width={640}
        centered
        destroyOnHidden
        maskClosable={false}
        keyboard={!repairing}
        closable={!repairing}
        title={
          <span className="mh-bf-repair-title">
            <ToolOutlined aria-hidden="true" />
            {tr('repair.title')}
          </span>
        }
        onCancel={closeRepair}
        footer={[
          <Button key="cancel" onClick={closeRepair} disabled={repairing}>
            {tr('common:action.cancel')}
          </Button>,
          <Button
            key="repair"
            type="primary"
            danger={repairAction === 'clear_checkpoint'}
            icon={<ToolOutlined />}
            loading={repairing}
            onClick={() => void submitRepair()}
          >
            {tr('repair.confirm')}
          </Button>,
        ]}
      >
        {repairTarget ? (
          <div className="mh-bf-repair-body">
            <div className="mh-bf-repair-target" aria-label={tr('repair.targetAria')}>
              <div>
                <span>{tr('repair.targetAccount')}</span>
                <b>{repairTarget.accountName || tr('fallback.account', { id: repairTarget.accountId })}</b>
              </div>
              <div>
                <span>{tr('repair.targetSite')}</span>
                <b>{repairTarget.siteName || tr('fallback.site', { id: repairTarget.siteId })}</b>
              </div>
              <div>
                <span>{tr('repair.targetDay')}</span>
                <b className="mh-bf-mono">{repairTarget.day}</b>
              </div>
              <div>
                <span>{tr('repair.targetVersion')}</span>
                <b className="mh-bf-mono">#{repairTarget.cursorVersion}</b>
              </div>
              <div className="is-wide">
                <span>{tr('repair.targetModel')}</span>
                <code>{modelText(repairTarget.taskModel, tr)}</code>
              </div>
              {repairTarget.model !== repairTarget.taskModel ? (
                <div className="is-wide">
                  <span>{tr('repair.targetDisplayModel')}</span>
                  <code>{modelText(repairTarget.model, tr)}</code>
                </div>
              ) : null}
            </div>
            <Alert
              type="warning"
              showIcon
              message={tr('repair.scopeWarning')}
              description={tr('repair.scopeWarningDetail')}
            />
            <Radio.Group
              className="mh-bf-repair-actions"
              aria-label={tr('repair.actionsAria')}
              value={repairAction}
              disabled={repairing}
              onChange={(event) => setRepairAction(event.target.value as BillingRepairAction)}
            >
              <Radio value="restart_round">
                <span className="mh-bf-repair-option">
                  <b>{tr('repair.action.restart_round')}</b>
                  <small>{tr('repair.action.restart_roundDesc')}</small>
                </span>
              </Radio>
              <Radio value="clear_checkpoint">
                <span className="mh-bf-repair-option">
                  <b>{tr('repair.action.clear_checkpoint')}</b>
                  <small>{tr('repair.action.clear_checkpointDesc')}</small>
                </span>
              </Radio>
            </Radio.Group>
            {repairAction === 'clear_checkpoint' ? (
              <Alert
                type="warning"
                showIcon
                message={tr('repair.clearWarning')}
                description={tr('repair.clearWarningDetail')}
              />
            ) : null}
            {repairError ? (
              <Alert
                className="mh-bf-repair-error"
                type="error"
                showIcon
                message={tr('repair.error')}
                description={repairError}
              />
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function CategoryChips({
  category,
  counts,
  page,
  tr,
  locale,
  onChange,
}: {
  category: BackfillCategory;
  counts: ReturnType<typeof scopeCounts>;
  page: number;
  tr: TKey;
  locale: string;
  onChange: (value: BackfillCategory) => void;
}) {
  const items: Array<{ key: BackfillCategory; count: number }> = [
    { key: 'all', count: counts.all },
    { key: 'replay', count: counts.replay },
    { key: 'overdue', count: counts.overdue },
    { key: 'never', count: counts.never },
  ];
  return (
    <Segmented<BackfillCategory>
      className="mh-bf-segmented"
      value={category}
      onChange={(value) => onChange(value)}
      options={items.map((item) => ({
        value: item.key,
        label: (
          <span className="mh-bf-chip-label">
            {tr(CATEGORY_KEYS[item.key], { page: formatNumber(page, locale) })}
            <b>{formatNumber(item.count, locale)}</b>
          </span>
        ),
      }))}
    />
  );
}

/** Latest committed records / total for the compact queue row. Unknown stays a dash. */
function readRecords(view: BackfillScopeView, locale: string): string {
  const records = view.latestCommitted?.records ?? view.latestRead?.records;
  return records === undefined || records === null || !Number.isFinite(records) ? DASH : formatNumber(records, locale);
}

function queueReadsMeta(view: BackfillScopeView, tr: TKey, locale: string, timeZone: string): string {
  if ((view.scope.readsInWindow ?? 0) > 0) return tr('queue.reads', { count: formatNumber(view.scope.readsInWindow, locale) });
  if (view.scope.lastAt) return tr('queue.lastRead', { time: formatShortTime(view.scope.lastAt, locale, timeZone) });
  return tr('queue.neverRead');
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Pagination,
  Segmented,
  Select,
  Spin,
  Table,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  ReloadOutlined,
  SearchOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { api } from '@/api/endpoints';
import { useRuntime } from '@/app/runtime';
import i18n from '@/i18n';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime, formatNumber, formatShortTime } from '@/lib/format';
import { ProcessTabs } from '@/features/probe-workspace/ProcessTabs';
import { ProbeBudgetDrawer } from './ProbeBudgetDrawer';
import {
  LEDGER_ISSUES,
  LEDGER_SORTS,
  LEDGER_URL_KEYS,
  buildLedgerModel,
  buildLedgerRows,
  countIssues,
  eventsForTarget,
  filterLedgerRows,
  firstMaxAttempts,
  ledgerPageSizeForHeight,
  ledgerUrlSearch,
  parseLedgerUrlState,
  resolveSelection,
  simulationFor,
  stripStats,
  whyOf,
  type LedgerIssue,
  type LedgerModel,
  type LedgerPhaseFilter,
  type LedgerReasonCode,
  type LedgerRow,
  type LedgerSimulation,
  type LedgerSort,
  type LedgerStageCode,
  type LedgerTarget,
  type LedgerTone,
  type LedgerUrlState,
} from './probe-ledger-model';
import './ProbeLedgerPage.css';

// FR-UI-030: "模型探测 · 因果台账"（原探测运行，DEC-034）— option 04 of the probe-observatory mockup.
// The page is the read-only combination of the 02 ledger and the 03 lifecycle inspector:
// one ledger on the left, the 5-step causal rail + real traffic window + manual simulation
// on the right. Every number, stage and reason is derived from the ledger snapshot
// (GET /admin/probe-flow/ledger) plus key-sources names/enabled flags by
// `probe-ledger-model.ts`; nothing here is a production conclusion baked into the page.

type TKey = (key: string, options?: Record<string, unknown>) => string;

const ISSUE_LABEL_KEYS: Record<LedgerIssue, string> = {
  all: 'issues.all',
  attention: 'issues.attention',
  'first-pending': 'issues.first-pending',
  'first-retry': 'issues.first-retry',
  'first-rate': 'issues.first-rate',
  'active-blocked': 'issues.active-blocked',
  traffic: 'issues.traffic',
  backoff: 'issues.backoff',
};

const ISSUE_TONES: Record<LedgerIssue, LedgerTone> = {
  all: 'blue',
  attention: 'blue',
  'first-pending': 'blue',
  'first-retry': 'amber',
  'first-rate': 'violet',
  'active-blocked': 'red',
  traffic: 'violet',
  backoff: 'red',
};

const SORT_LABEL_KEYS: Record<LedgerSort, string> = {
  urgency: 'toolbar.sort.urgency',
  next: 'toolbar.sort.next',
  source: 'toolbar.sort.source',
};

const PHASE_LABEL_KEYS: Record<'first' | 'active', string> = {
  first: 'phase.first',
  active: 'phase.active',
};

const PROTOCOL_KEYS: Record<string, string> = {
  chat: 'protocol.chat',
  messages: 'protocol.messages',
  responses: 'protocol.responses',
  gemini: 'protocol.gemini',
};

const STATUS_KEYS: Record<string, string> = {
  passed: 'status.passed',
  failed: 'status.failed',
  retry: 'status.retry',
  pending: 'status.pending',
};

const FAILURE_KEYS: Record<string, string> = {
  account: 'failure.account',
  model: 'failure.model',
  transport: 'failure.transport',
  none: 'failure.none',
};

const TIER_KEYS: Record<string, string> = {
  manual: 'tier.manual',
  recovery: 'tier.recovery',
  revalidation: 'tier.revalidation',
  discovery: 'tier.discovery',
  bootstrap: 'tier.bootstrap',
  first: 'tier.first',
};

const STAGE_KEYS: Record<LedgerStageCode, string> = {
  disabled: 'stage.disabled',
  'first-pending': 'stage.first-pending',
  'first-retry': 'stage.first-retry',
  'first-ended': 'stage.first-ended',
  'review-due': 'stage.review-due',
  'active-passed': 'stage.active-passed',
  'active-retry': 'stage.active-retry',
  'active-account': 'stage.active-account',
  'active-model': 'stage.active-model',
  'active-failed': 'stage.active-failed',
  'active-pending': 'stage.active-pending',
};

// Literal key tables keep i18n:check honest: every entry must exist in both locales.
const REASON_TITLE_KEYS: Record<LedgerReasonCode, string> = {
  disabled: 'reason.disabled.title',
  'first-queued': 'reason.first-queued.title',
  'first-expired': 'reason.first-expired.title',
  'first-rate': 'reason.first-rate.title',
  'first-next': 'reason.first-next.title',
  'first-exhausted': 'reason.first-exhausted.title',
  'first-backoff': 'reason.first-backoff.title',
  'first-retry-ready': 'reason.first-retry-ready.title',
  'first-ended': 'reason.first-ended.title',
  traffic: 'reason.traffic.title',
  'review-due': 'reason.review-due.title',
  'traffic-upcoming': 'reason.traffic-upcoming.title',
  'review-wait': 'reason.review-wait.title',
  backoff: 'reason.backoff.title',
  gate: 'reason.gate.title',
  'budget-account': 'reason.budget-account.title',
  'budget-reserved': 'reason.budget-reserved.title',
  'budget-rate': 'reason.budget-rate.title',
  'backoff-row': 'reason.backoff-row.titleDefault',
  'retry-paused': 'reason.retry-paused.title',
  'queued-check': 'reason.queued-check.title',
  'policy-class-disabled': 'reason.policy-class-disabled.title',
  'policy-coverage': 'reason.policy-coverage.title',
  'policy-recovery': 'reason.policy-recovery.title',
};

const REASON_DETAIL_KEYS: Record<LedgerReasonCode, string> = {
  disabled: 'reason.disabled.detail',
  'first-queued': 'reason.first-queued.detail',
  'first-expired': 'reason.first-expired.detail',
  'first-rate': 'reason.first-rate.detailMinute',
  'first-next': 'reason.first-next.detail',
  'first-exhausted': 'reason.first-exhausted.detail',
  'first-backoff': 'reason.first-backoff.detail',
  'first-retry-ready': 'reason.first-retry-ready.detail',
  'first-ended': 'reason.first-ended.detail',
  traffic: 'reason.traffic.detail',
  'review-due': 'reason.review-due.detail',
  'traffic-upcoming': 'reason.traffic-upcoming.detail',
  'review-wait': 'reason.review-wait.detail',
  backoff: 'reason.backoff.detail',
  gate: 'reason.gate.detail',
  'budget-account': 'reason.budget-account.detail',
  'budget-reserved': 'reason.budget-reserved.detail',
  'budget-rate': 'reason.budget-rate.detail',
  'backoff-row': 'reason.backoff-row.detailDefault',
  'retry-paused': 'reason.retry-paused.detail',
  'queued-check': 'reason.queued-check.detail',
  'policy-class-disabled': 'reason.policy-class-disabled.detail',
  'policy-coverage': 'reason.policy-coverage.detail',
  'policy-recovery': 'reason.policy-recovery.detail',
};

const DECISION_REASON_KEYS: Record<string, string> = {
  queue_empty: 'reasons.queue_empty',
  not_due: 'reasons.not_due',
  budget_rate: 'reasons.budget_rate',
  gate_cooldown: 'reasons.gate_cooldown',
  backoff: 'reasons.backoff',
  traffic_fresh: 'reasons.traffic_fresh',
  billing: 'reasons.billing',
  credential: 'reasons.credential',
  lease_held: 'reasons.lease_held',
  first_rate_limited: 'reasons.first_rate_limited',
  first_daily_limit: 'reasons.first_daily_limit',
  first_lease_held: 'reasons.first_lease_held',
  first_expired: 'reasons.first_expired',
  first_pending: 'reasons.first_pending',
  passed: 'reasons.passed',
  failed: 'reasons.failed',
  retry: 'reasons.retry',
  disabled: 'reasons.disabled',
  model_class_disabled: 'reasons.model_class_disabled',
  coverage_saturated: 'reasons.coverage_saturated',
  recovery_exhausted: 'reasons.recovery_exhausted',
  text_traffic_hot: 'reasons.text_traffic_hot',
  budget_account: 'reasons.budget_account',
  budget_reserved: 'reasons.budget_reserved',
  retry_paused: 'reasons.retry_paused',
};

function protocolLabel(protocol: string, t: TKey): string {
  const key = PROTOCOL_KEYS[protocol];
  return key ? t(key) : protocol || DASH;
}

function policyClassLabel(value: string | undefined, t: TKey): string {
  return value === 'image' ? t('policy.classImage') : t('policy.classText');
}

function policyCoverageLabel(value: string | undefined, t: TKey): string {
  if (value === 'covered') return t('policy.coverageCovered');
  if (value === 'candidate') return t('policy.coverageCandidate');
  if (value === 'unlimited') return t('policy.coverageUnlimited');
  return DASH;
}

function stageLabel(code: LedgerStageCode, t: TKey): string {
  return t(STAGE_KEYS[code]);
}

function phaseLabel(phase: 'first' | 'active', t: TKey): string {
  return t(PHASE_LABEL_KEYS[phase]);
}

function statusLabel(status: string | null | undefined, t: TKey): string {
  if (!status) return DASH;
  const key = STATUS_KEYS[status];
  return key ? t(key) : status;
}

function failureLabel(value: string | null | undefined, t: TKey): string {
  if (!value) return DASH;
  const key = FAILURE_KEYS[value];
  return key ? t(key) : value;
}

function tierLabel(tier: string | null | undefined, t: TKey): string {
  if (!tier) return DASH;
  const key = TIER_KEYS[tier];
  return key ? t(key) : tier;
}

function reasonLabel(raw: string, t: TKey): string {
  if (!raw) return DASH;
  const key = DECISION_REASON_KEYS[raw];
  if (key) return t(key);
  const errorKey = `errors:${raw}`;
  if (i18n.exists(errorKey)) return t(errorKey);
  return raw;
}

function reasonTitle(row: LedgerRow, t: TKey): string {
  if (row.why.code === 'backoff-row') {
    switch (row.target.failureClass) {
      case 'transport':
        return t('reason.backoff-row.titleTransport');
      case 'account':
        return t('reason.backoff-row.titleAccount');
      case 'model':
        return t('reason.backoff-row.titleModel');
      default:
        return t('reason.backoff-row.titleDefault');
    }
  }
  return t(REASON_TITLE_KEYS[row.why.code]);
}

function reasonDetail(row: LedgerRow, t: TKey, locale: string, timeZone: string): string {
  const { why, target } = row;
  const params = why.params;
  if (why.code === 'first-rate') {
    const key = params.window === 'hour' ? 'reason.first-rate.detailHour' : 'reason.first-rate.detailMinute';
    return t(key, {
      used: formatNumber(Number(params.used), locale),
      limit: formatNumber(Number(params.limit), locale),
    });
  }
  if (why.code === 'traffic-upcoming') {
    return t('reason.traffic-upcoming.detail', {
      dueTime: formatShortTime(String(params.dueAt ?? ''), locale, timeZone),
      untilTime: formatShortTime(String(params.untilAt ?? ''), locale, timeZone),
      seconds: formatNumber(Number(params.seconds ?? 0), locale),
      minutes: formatNumber(Number(params.minutes ?? 0), locale),
    });
  }
  if (why.code === 'backoff') {
    return t('reason.backoff.detail', { reason: reasonLabel(String(params.reason ?? ''), t) });
  }
  if (why.code === 'backoff-row') {
    if (target.failureClass === 'transport') return t('reason.backoff-row.detailTransport');
    if (target.failureClass === 'account') return t('reason.backoff-row.detailAccount');
    if (target.failureClass === 'model') return t('reason.backoff-row.detailModel');
    return t('reason.backoff-row.detailDefault');
  }
  const values: Record<string, unknown> = { ...params };
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'number') values[name] = formatNumber(value, locale);
  }
  return t(REASON_DETAIL_KEYS[why.code], values);
}

/** Countdown copy ("还剩 9分 56秒" / "9m 56s left"), updated by the page clock every second. */
function countdownText(value: string | null | undefined, at: number, t: TKey, locale: string): string {
  if (!value) return DASH;
  const targetMs = Date.parse(value);
  if (!Number.isFinite(targetMs)) return DASH;
  const diff = targetMs - at;
  const past = diff < 0;
  const totalSeconds = Math.floor(Math.abs(diff) / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  let text: string;
  if (days > 0) {
    text = t('countdown.days', { days: formatNumber(days, locale), hours: formatNumber(hours, locale) });
  } else if (hours > 0) {
    text = t('countdown.hours', { hours: formatNumber(hours, locale), minutes: formatNumber(minutes, locale) });
  } else if (minutes > 0) {
    text = t('countdown.minutes', {
      minutes: formatNumber(minutes, locale),
      seconds: String(seconds).padStart(2, '0'),
    });
  } else {
    text = t('countdown.seconds', { seconds: formatNumber(seconds, locale) });
  }
  return past ? t('countdown.ago', { text }) : t('countdown.remaining', { text });
}

/** Compact table time in the business time zone (same "MM/DD HH:mm:ss" shape as the mock). */
function compactDateTime(value: string | null | undefined, timeZone: string): string {
  if (!value) return DASH;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return DASH;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${pick('month')}/${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')}`;
  } catch {
    return formatDateTime(value, 'en-US', 'UTC');
  }
}

function nextActionText(
  row: LedgerRow,
  now: number,
  t: TKey,
  locale: string,
  timeZone: string,
  intervalSeconds: number,
): { main: string; sub: string | null } {
  if (row.why.until) {
    return {
      main: countdownText(row.why.until, now, t, locale),
      sub: compactDateTime(row.why.until, timeZone),
    };
  }
  switch (row.why.code) {
    case 'first-rate':
    case 'first-expired':
      return { main: t('rowNext.rate'), sub: t('rowNext.rateHint') };
    case 'budget-account':
    case 'budget-reserved':
    case 'budget-rate':
      return { main: t('rowNext.budget'), sub: t('rowNext.budgetHint') };
    case 'first-next':
    case 'first-retry-ready':
      return {
        main: t('rowNext.scan'),
        sub: t('rowNext.scanHint', { interval: formatNumber(intervalSeconds, locale) }),
      };
    case 'review-due':
    case 'queued-check':
      return { main: t('rowNext.worker'), sub: t('rowNext.workerHint') };
    case 'first-ended':
      return { main: t('rowNext.ended'), sub: t('rowNext.endedHint') };
    case 'retry-paused':
      return { main: t('rowNext.paused'), sub: t('rowNext.pausedHint') };
    case 'disabled':
      return { main: t('rowNext.disabled'), sub: t('rowNext.disabledHint') };
    default:
      return { main: DASH, sub: null };
  }
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand('copy');
  } finally {
    area.remove();
  }
}

/** The page clock starts at the snapshot's generatedAt and advances locally, so the
 * countdown never treats the browser's current date as the data time (BRIEF: 真实数据). */
function useLedgerClock(generatedAt: string | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!generatedAt) return;
    const snapshot = Date.parse(generatedAt);
    if (!Number.isFinite(snapshot)) return;
    const anchorWall = Date.now();
    const tick = () => setNow(snapshot + (Date.now() - anchorWall));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [generatedAt]);
  return now;
}

function simulationCopy(
  simulation: LedgerSimulation,
  t: TKey,
  now: number,
  locale: string,
  timeZone: string,
): { title: string; detail: string } {
  if (simulation.state === 'blocked') {
    switch (simulation.code) {
      case 'disabled':
        return { title: t('sim.blockedDisabledTitle'), detail: t('sim.blockedDisabledDetail') };
      case 'first':
        return { title: t('sim.blockedFirstTitle'), detail: t('sim.blockedFirstDetail') };
      case 'backoff':
        return {
          title: t('sim.blockedBackoffTitle'),
          detail: t('sim.blockedBackoffDetail', {
            countdown: countdownText(simulation.until, now, t, locale),
            time: formatShortTime(simulation.until, locale, timeZone),
          }),
        };
      case 'gate':
      default:
        return {
          title: t('sim.blockedGateTitle'),
          detail: t('sim.blockedGateDetail', { countdown: countdownText(simulation.until, now, t, locale) }),
        };
    }
  }
  const dueLabel = t(simulation.status === 'passed' ? 'sim.reviewLabel' : 'sim.resumeLabel');
  let bypassKey = 'sim.bypassNone';
  if (simulation.variant === 'traffic') bypassKey = 'sim.bypassTraffic';
  else if (simulation.variant === 'traffic-upcoming') bypassKey = 'sim.bypassUpcoming';
  else if (simulation.variant === 'traffic-window') bypassKey = 'sim.bypassWindow';
  return {
    title: t('sim.okTitle'),
    detail: t('sim.okDetail', { dueLabel, bypass: t(bypassKey) }),
  };
}

interface InspectorProps {
  model: LedgerModel;
  row: LedgerRow;
  index: number;
  total: number;
  now: number;
  t: TKey;
  locale: string;
  timeZone: string;
  simulating: boolean;
  copied: boolean;
  delayMinutes: number;
  maxAttempts: number;
  intervalSeconds: number;
  onToggleSim: () => void;
  onStep: (delta: number) => void;
  onCopy: () => void;
}

function causalRowClass(state: 'done' | 'wait' | 'current' | 'muted'): string {
  return `mh-ledger-causal-row is-${state}`;
}

function LedgerInspector({
  model,
  row,
  index,
  total,
  now,
  t,
  locale,
  timeZone,
  simulating,
  copied,
  delayMinutes,
  maxAttempts,
  intervalSeconds,
  onToggleSim,
  onStep,
  onCopy,
}: InspectorProps) {
  const target = row.target;
  const why = row.why;
  const events = eventsForTarget(model, target.key);
  const latest = events[0] ?? null;
  const disabled = !row.operational;
  const traffic = row.traffic;
  const upcoming = row.upcoming;
  const trafficBlocking = why.code === 'traffic' || why.code === 'traffic-upcoming';
  const naturalDue =
    target.phase === 'first'
      ? target.queue?.status === 'failed'
        ? target.queue?.nextAt
        : target.nextAt
      : target.status === 'passed'
        ? target.dueAt || target.nextAt
        : target.nextAt;
  const keyName = target.tokenName ?? t('table.unknownToken');
  const siteName = target.siteName ?? t('table.unknownSite');
  const accountName = target.accountName ?? t('table.unknownAccount');

  // 04 TIME: what the row is waiting for, in the same precedence the scheduler uses.
  let timeTitle: string;
  let timeDesc: string;
  if (disabled) {
    timeTitle = t('causal.timeDisabledTitle');
    timeDesc = t('causal.timeDisabledDesc');
  } else if (trafficBlocking) {
    timeTitle = t('causal.timeWindowTitle');
    timeDesc = t('causal.timeWindowDesc', {
      naturalDue: formatShortTime(naturalDue, locale, timeZone),
      until: formatShortTime(why.until, locale, timeZone),
    });
  } else if (why.code === 'retry-paused') {
    timeTitle = t('causal.timePausedTitle');
    timeDesc = t('causal.timePausedDesc');
  } else if (why.until) {
    timeTitle = formatShortTime(why.until, locale, timeZone);
    timeDesc = t('causal.timeUntilDesc', { dateTime: formatDateTime(why.until, locale, timeZone) });
  } else if (
    why.code === 'first-rate' ||
    why.code === 'budget-account' ||
    why.code === 'budget-reserved' ||
    why.code === 'budget-rate'
  ) {
    timeTitle = t('causal.timeRateTitle');
    timeDesc = t('causal.timeRateDesc');
  } else if (why.code === 'first-next' || why.code === 'first-retry-ready') {
    timeTitle = t('causal.timeScanTitle');
    timeDesc = t('causal.timeScanDesc', { interval: formatNumber(intervalSeconds, locale) });
  } else if (why.code === 'review-due' || why.code === 'queued-check') {
    timeTitle = t('causal.timeWorkerTitle');
    timeDesc = t('causal.timeWorkerDesc');
  } else if (why.code === 'first-ended') {
    timeTitle = t('causal.timeEndedTitle');
    timeDesc = t('causal.timeEndedDesc');
  } else {
    timeTitle = t('causal.timeNoneTitle');
    timeDesc = t('causal.timeNoneDesc');
  }

  let checkDesc: string;
  if (
    why.code === 'first-rate' ||
    why.code === 'budget-account' ||
    why.code === 'budget-reserved' ||
    why.code === 'budget-rate'
  ) checkDesc = t('causal.checkRate');
  else if (trafficBlocking) checkDesc = t('causal.checkTraffic');
  else if (why.code === 'retry-paused') checkDesc = t('causal.checkPaused');
  else if (why.code === 'backoff' || why.code === 'backoff-row' || why.code === 'gate') checkDesc = t('causal.checkGate');
  else if (why.code === 'review-wait') checkDesc = t('causal.checkWait');
  else checkDesc = t('causal.checkDefault');

  let evidenceDesc: string;
  if (target.status === 'passed') {
    evidenceDesc = t('causal.evidencePassed', {
      validUntil: formatDateTime(target.validUntil, locale, timeZone),
    });
  } else if (target.status === 'pending') {
    evidenceDesc = t('causal.evidencePending');
  } else {
    evidenceDesc = t('causal.evidenceFailed', { failureClass: failureLabel(target.failureClass, t) });
  }

  // Real traffic window geometry: x axis = lastSuccessAt → window end.
  let windowBlock: React.ReactNode;
  if (!traffic) {
    windowBlock = (
      <div className="mh-ledger-window is-off">
        <div className="mh-ledger-window-head">
          <span>{t('window.kicker')}</span>
          <span>{t('window.noMatch')}</span>
        </div>
        <h4>{t('window.offTitle')}</h4>
        <p>
          {target.phase === 'first' ? <b>{t('window.offFirst')} </b> : null}
          {t('window.offBody', { minutes: formatNumber(delayMinutes, locale) })}
        </p>
      </div>
    );
  } else {
    const startMs = traffic.lastSuccessMs;
    const endMs = traffic.untilMs;
    const span = Math.max(1, endMs - startMs);
    const nowPct = Math.max(0, Math.min(100, ((now - startMs) / span) * 100));
    const dueMs = naturalDue ? Date.parse(naturalDue) : Number.NaN;
    const dueInside = Number.isFinite(dueMs) && dueMs > startMs && dueMs < endMs;
    const duePct = dueInside ? ((dueMs - startMs) / span) * 100 : null;
    let windowTitle: string;
    if (target.phase === 'first') windowTitle = t('window.titleFirst');
    else if (why.code === 'traffic') windowTitle = t('window.titleDue');
    else if (why.code === 'traffic-upcoming') windowTitle = t('window.titleUpcoming');
    else windowTitle = t('window.titleHit');
    let windowDetail: string;
    if (why.code === 'traffic-upcoming' && upcoming) {
      windowDetail = t('window.detailUpcoming', {
        dueTime: formatShortTime(upcoming.dueAt, locale, timeZone),
        seconds: formatNumber(Math.max(1, Math.round(upcoming.delayMs / 1000)), locale),
      });
    } else if (why.code === 'traffic') {
      windowDetail = t('window.detailDue');
    } else {
      windowDetail = t('window.detailNotDue', {
        nextAt: formatShortTime(target.nextAt, locale, timeZone),
      });
    }
    windowBlock = (
      <div className="mh-ledger-window">
        <div className="mh-ledger-window-head">
          <span>{t('window.kicker')}</span>
          <span>{t('window.matchMode')}</span>
        </div>
        <h4>{windowTitle}</h4>
        <p>
          {t('window.summary', {
            model: traffic.model,
            key: keyName,
            time: formatShortTime(traffic.lastSuccessAt, locale, timeZone),
            countdown: countdownText(traffic.until, now, t, locale),
          })}
        </p>
        <div
          className="mh-ledger-window-track"
          role="img"
          aria-label={t('window.progressAria', {
            start: formatShortTime(traffic.lastSuccessAt, locale, timeZone),
            end: formatShortTime(traffic.until, locale, timeZone),
          })}
        >
          <span className="mh-ledger-window-fill" style={{ width: `${nowPct.toFixed(1)}%` }} />
          {duePct !== null ? (
            <span
              className="mh-ledger-window-marker"
              style={{ left: `${duePct.toFixed(1)}%` }}
              title={t('window.markerTitle')}
            />
          ) : null}
        </div>
        <div className="mh-ledger-window-labels">
          <b title={formatDateTime(traffic.lastSuccessAt, locale, timeZone)}>
            {formatShortTime(traffic.lastSuccessAt, locale, timeZone)}
          </b>
          <span>{t('window.now')}</span>
          <b title={formatDateTime(traffic.until, locale, timeZone)}>
            {formatShortTime(traffic.until, locale, timeZone)}
          </b>
        </div>
        <div className="mh-ledger-window-legend">
          <span>
            <i />
            {t('window.legendSuccess')}
          </span>
          {dueInside ? (
            <span className="is-due">
              <i />
              {t('window.legendDue', { time: formatShortTime(naturalDue, locale, timeZone) })}
            </span>
          ) : null}
        </div>
        <div className="mh-ledger-window-detail">
          <p>{target.phase === 'first' ? t('window.detailFirst') : windowDetail}</p>
        </div>
      </div>
    );
  }

  const simulation = simulationFor(model, target, now);
  const sim = simulationCopy(simulation, t, now, locale, timeZone);

  const nextField = why.until
    ? `${formatDateTime(why.until, locale, timeZone)} · ${countdownText(why.until, now, t, locale)}`
    : why.code === 'retry-paused'
      ? t('inspector.nextPaused')
      : why.code === 'first-rate' ||
          why.code === 'first-expired' ||
          why.code === 'budget-account' ||
          why.code === 'budget-reserved' ||
          why.code === 'budget-rate'
        ? t('inspector.nextRate')
        : why.code === 'first-next' || why.code === 'first-retry-ready'
          ? t('inspector.nextScan')
          : why.code === 'review-due' || why.code === 'queued-check'
            ? t('inspector.nextWorker')
            : DASH;
  const attemptsText =
    target.phase === 'first'
      ? target.queue
        ? `${formatNumber(target.queue.attempts ?? 0, locale)} / ${formatNumber(maxAttempts, locale)}`
        : DASH
      : target.failCount === null
        ? DASH
        : formatNumber(target.failCount, locale);
  const httpField = latest
    ? `${latest.httpStatus === 0 ? t('inspector.eventNoResponse') : t('inspector.eventHttp', { status: latest.httpStatus })} · ${formatNumber(latest.durationMs, locale)} ms`
    : DASH;

  return (
    <>
      <div className="mh-ledger-li-top">
        <span className="mh-ledger-kicker">{t('inspector.kicker')}</span>
        <span className="mh-ledger-li-nav">
          <span className="mh-ledger-li-pos">
            {t('inspector.position', {
              index: formatNumber(index + 1, locale),
              total: formatNumber(total, locale),
            })}
          </span>
          <Button
            type="text"
            size="small"
            className="mh-ledger-icon-btn"
            icon={<ArrowLeftOutlined />}
            aria-label={t('inspector.prev')}
            title={t('inspector.prev')}
            disabled={index <= 0}
            onClick={() => onStep(-1)}
          />
          <Button
            type="text"
            size="small"
            className="mh-ledger-icon-btn"
            icon={<ArrowRightOutlined />}
            aria-label={t('inspector.next')}
            title={t('inspector.next')}
            disabled={index >= total - 1}
            onClick={() => onStep(1)}
          />
          <Button
            type="text"
            size="small"
            className="mh-ledger-icon-btn"
            icon={copied ? <CheckOutlined /> : <CopyOutlined />}
            aria-label={t('inspector.copy')}
            title={t('inspector.copy')}
            onClick={onCopy}
          />
        </span>
      </div>

      <div className="mh-ledger-li-title">
        <h2>{target.model}</h2>
        <span className="mh-ledger-proto">{protocolLabel(target.protocol, t)}</span>
      </div>
      <div className="mh-ledger-li-path">
        <b>{siteName}</b>
        <span> › </span>
        {accountName}
        <span> / </span>
        <b>{keyName}</b>
        <span> · </span>
        {t('inspector.keyId', { id: formatNumber(target.tokenId, locale) })}
        <span> · </span>
        {phaseLabel(target.phase, t)}
        <span> · </span>
        {statusLabel(target.status, t)}
      </div>
      {target.policy ? (
        <div className="mh-ledger-policy-line" title={t('policy.source')}>
          <span className="mh-ledger-policy-badge">{policyClassLabel(target.policy.class, t)}</span>
          {target.policy.class === 'text' ? (
            <span className={`mh-ledger-policy-badge${target.policy.textHot ? ' is-hot' : ''}`}>
              {target.policy.textHot ? t('policy.textHot') : t('policy.textCold')}
            </span>
          ) : null}
          {target.policy.class === 'image' ? (
            <span className="mh-ledger-policy-badge">
              {policyCoverageLabel(target.policy.imageCoverage, t)}
            </span>
          ) : null}
          {!target.policy.autoProbeEnabled ? (
            <span className="mh-ledger-policy-badge is-off">{t('policy.autoOff')}</span>
          ) : null}
        </div>
      ) : null}

      <div className={`mh-ledger-why tone-${why.tone}`}>
        <div className="mh-ledger-why-label">
          {target.phase === 'first' ? t('inspector.whyFirst') : t('inspector.whyActive')}
        </div>
        <h3>{reasonTitle(row, t)}</h3>
        <p>{reasonDetail(row, t, locale, timeZone)}</p>
        {why.until ? (
          <div className="mh-ledger-why-wait">
            <ClockCircleOutlined aria-hidden="true" />
            <span>{countdownText(why.until, now, t, locale)}</span>
          </div>
        ) : null}
      </div>

      <div className="mh-ledger-causal">
        <div className="mh-ledger-ci-head">
          <span>{t('causal.kicker')}</span>
          <span>{t('causal.checks')}</span>
        </div>
        <div className="mh-ledger-causal-rail">
          <div className={causalRowClass('done')}>
            <span className="mh-ledger-r-no">01</span>
            <i className="mh-ledger-r-dot" aria-hidden="true" />
            <div className="mh-ledger-r-main">
              <small>{t('causal.candidateKicker')}</small>
              <b>{t('causal.candidateTitle')}</b>
              <em>
                {t('causal.candidateDetail', {
                  protocol: protocolLabel(target.protocol, t),
                  tokenId: formatNumber(target.tokenId, locale),
                })}
                <br />
                {t('causal.candidateSub')}
              </em>
            </div>
          </div>
          <div className={causalRowClass(disabled ? 'muted' : 'done')}>
            <span className="mh-ledger-r-no">02</span>
            <i className="mh-ledger-r-dot" aria-hidden="true" />
            <div className="mh-ledger-r-main">
              <small>{t('causal.ownerKicker')}</small>
              <b>{phaseLabel(target.phase, t)}</b>
              <em>
                {t('causal.ownerDetail', { owner: target.phase })}
                <br />
                {target.phase === 'first' ? t('causal.ownerFirst') : t('causal.ownerActive')}
              </em>
            </div>
          </div>
          <div
            className={causalRowClass(
              disabled ? 'muted' : target.status === 'passed' ? 'done' : 'current',
            )}
          >
            <span className="mh-ledger-r-no">03</span>
            <i className="mh-ledger-r-dot" aria-hidden="true" />
            <div className="mh-ledger-r-main">
              <small>{t('causal.checkKicker')}</small>
              <b>{reasonTitle(row, t)}</b>
              <em>{checkDesc}</em>
            </div>
          </div>
          <div className={causalRowClass(disabled ? 'muted' : 'wait')}>
            <span className="mh-ledger-r-no">04</span>
            <i className="mh-ledger-r-dot" aria-hidden="true" />
            <div className="mh-ledger-r-main">
              <small>{t('causal.timeKicker')}</small>
              <b>{timeTitle}</b>
              <em>{timeDesc}</em>
            </div>
          </div>
          <div
            className={causalRowClass(
              target.status === 'passed' ? 'done' : disabled ? 'muted' : 'wait',
            )}
          >
            <span className="mh-ledger-r-no">05</span>
            <i className="mh-ledger-r-dot" aria-hidden="true" />
            <div className="mh-ledger-r-main">
              <small>{t('causal.evidenceKicker')}</small>
              <b>
                {statusLabel(target.status, t)} · {failureLabel(target.failureClass, t)}
              </b>
              <em>{evidenceDesc}</em>
            </div>
          </div>
        </div>
      </div>

      {windowBlock}

      <div className="mh-ledger-window mh-ledger-sim">
        <div className="mh-ledger-window-head">
          <span>{t('sim.kicker')}</span>
          <span>{t('sim.local')}</span>
        </div>
        <h4>{t('sim.title')}</h4>
        <p>{t('sim.intro')}</p>
        <Button
          size="small"
          className="mh-ledger-sim-btn"
          aria-pressed={simulating}
          onClick={onToggleSim}
        >
          {simulating ? t('sim.close') : t('sim.open')}
        </Button>
        {simulating ? (
          <div className={`mh-ledger-sim-result is-${simulation.state}`} role="status">
            <span className="mh-ledger-sim-flag">{t('sim.flag')}</span>
            <strong>{sim.title}</strong>
            <span>{sim.detail}</span>
          </div>
        ) : null}
      </div>

      <details className="mh-ledger-more" key={target.key}>
        <summary>
          <span>{t('inspector.moreSummary')}</span>
          <span className="mh-ledger-more-count">
            {t('inspector.moreEvents', { count: formatNumber(events.length, locale) })}
          </span>
        </summary>
        <div className="mh-ledger-more-body">
          <section className="mh-ledger-li-section">
            <div className="mh-ledger-li-section-head">
              <h4>{t('inspector.fieldsTitle')}</h4>
              <span>{t('inspector.fieldsSource')}</span>
            </div>
            <dl className="mh-ledger-fields">
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelOwner')}</dt>
                <dd className="is-mono">
                  {t('inspector.ownerValue', {
                    owner: target.phase === 'first' ? 'first' : 'active',
                    phase: phaseLabel(target.phase, t),
                  })}
                </dd>
              </div>
              {target.policy ? (
                <>
                  <div className="mh-ledger-field">
                    <dt>{t('policy.labelClass')}</dt>
                    <dd>{policyClassLabel(target.policy.class, t)}</dd>
                  </div>
                  {target.policy.class === 'text' ? (
                    <>
                      <div className="mh-ledger-field">
                        <dt>{t('policy.labelTextState')}</dt>
                        <dd className={target.policy.textHot ? 'is-good' : ''}>
                          {target.policy.textHot ? t('policy.textHot') : t('policy.textCold')}
                        </dd>
                      </div>
                      <div className="mh-ledger-field">
                        <dt>{t('policy.labelSuccess24h')}</dt>
                        <dd className="is-mono">{formatNumber(target.policy.textSuccess24h, locale)}</dd>
                      </div>
                      <div className="mh-ledger-field">
                        <dt>{t('policy.labelSuccess7d')}</dt>
                        <dd className="is-mono">{formatNumber(target.policy.textSuccess7d, locale)}</dd>
                      </div>
                      {target.policy.textHotMin24hSuccess !== undefined &&
                      target.policy.textHotMin7dSuccess !== undefined &&
                      target.policy.textHotFreshHours !== undefined ? (
                        <>
                          <div className="mh-ledger-field">
                            <dt>{t('policy.labelCalibration')}</dt>
                            <dd className={target.policy.textHotCalibrated ? 'is-good' : ''}>
                              {t(
                                target.policy.textHotCalibrated
                                  ? 'policy.calibrationCalibrated'
                                  : 'policy.calibrationFallback',
                                {
                                  samples: formatNumber(
                                    target.policy.textHotCalibrationSamples ?? 0,
                                    locale,
                                  ),
                                },
                              )}
                            </dd>
                          </div>
                          <div className="mh-ledger-field">
                            <dt>{t('policy.labelEffectiveThresholds')}</dt>
                            <dd className="is-mono">
                              {t('policy.effectiveThresholds', {
                                d24: formatNumber(target.policy.textHotMin24hSuccess, locale),
                                d7: formatNumber(target.policy.textHotMin7dSuccess, locale),
                                fresh: formatNumber(target.policy.textHotFreshHours, locale),
                              })}
                            </dd>
                          </div>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <div className="mh-ledger-field">
                      <dt>{t('policy.labelCoverage')}</dt>
                      <dd>{policyCoverageLabel(target.policy.imageCoverage, t)}</dd>
                    </div>
                  )}
                  <div className="mh-ledger-field">
                    <dt>{t('policy.labelLastSuccess')}</dt>
                    <dd className="is-mono">
                      {formatDateTime(target.policy.lastSuccessAt, locale, timeZone)}
                    </dd>
                  </div>
                  <div className="mh-ledger-field">
                    <dt>{t('policy.labelBlock')}</dt>
                    <dd className={target.policy.policyBlockReason ? 'is-warn' : ''}>
                      {target.policy.policyBlockReason
                        ? reasonLabel(target.policy.policyBlockReason, t)
                        : t('policy.blockNone')}
                    </dd>
                  </div>
                </>
              ) : null}
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelHealth')}</dt>
                <dd className={target.status === 'passed' ? 'is-good' : target.status === 'failed' ? 'is-bad' : ''}>
                  {statusLabel(target.status, t)} · {failureLabel(target.failureClass, t)}
                </dd>
              </div>
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelTestedAt')}</dt>
                <dd className="is-mono">{formatDateTime(target.testedAt, locale, timeZone)}</dd>
              </div>
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelNext')}</dt>
                <dd className="is-mono">{nextField}</dd>
              </div>
              {target.autoRetryPaused ? (
                <div className="mh-ledger-field">
                  <dt>{t('inspector.labelAutoRetry')}</dt>
                  <dd className="is-warn">{t('inspector.autoRetryPaused')}</dd>
                </div>
              ) : null}
              {target.staggerOffsetSeconds !== null ? (
                <div className="mh-ledger-field">
                  <dt>{t('inspector.labelStagger')}</dt>
                  <dd className="is-mono">
                    {t('inspector.staggerValue', {
                      seconds: formatNumber(target.staggerOffsetSeconds, locale),
                    })}
                  </dd>
                </div>
              ) : null}
              <div className="mh-ledger-field">
                <dt>
                  {target.phase === 'first' ? t('inspector.labelAttempts') : t('inspector.labelFailCount')}
                </dt>
                <dd className="is-mono">{attemptsText}</dd>
              </div>
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelValidUntil')}</dt>
                <dd className="is-mono">{formatDateTime(target.validUntil, locale, timeZone)}</dd>
              </div>
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelHttp')}</dt>
                <dd className="is-mono">{httpField}</dd>
              </div>
              <div className="mh-ledger-field">
                <dt>{t('inspector.labelErrorCode')}</dt>
                <dd className="is-mono">{latest?.errorCode || target.errorCode || DASH}</dd>
              </div>
            </dl>
          </section>

          <section className="mh-ledger-li-section">
            <div className="mh-ledger-li-section-head">
              <h4>{t('inspector.eventsTitle')}</h4>
              <span>
                {t('inspector.eventsSource', { count: formatNumber(events.length, locale) })}
              </span>
            </div>
            {events.length > 0 ? (
              <div className="mh-ledger-events">
                {events.map((event) => (
                  <div className="mh-ledger-event" key={event.id}>
                    <time dateTime={event.at}>
                      {formatShortTime(event.at, locale, timeZone)}
                    </time>
                    <span className="mh-ledger-event-main" title={event.errorCode || event.status}>
                      {t('inspector.eventMain', {
                        tier: tierLabel(event.tier, t),
                        result: event.errorCode || statusLabel(event.status, t),
                      })}
                    </span>
                    <span className="mh-ledger-event-meta">
                      {t('inspector.eventMeta', {
                        http:
                          event.httpStatus === 0
                            ? t('inspector.eventNoResponse')
                            : t('inspector.eventHttp', { status: event.httpStatus }),
                        duration: formatNumber(event.durationMs, locale),
                      })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mh-ledger-note">{t('inspector.eventsEmpty')}</p>
            )}
          </section>

          <section className="mh-ledger-li-section">
            <div className="mh-ledger-li-section-head">
              <h4>{t('inspector.boundaryTitle')}</h4>
              <span>{target.phase}</span>
            </div>
            <p className="mh-ledger-note">
              {target.phase === 'first'
                ? t('inspector.boundaryFirst')
                : t('inspector.boundaryActive', { minutes: formatNumber(delayMinutes, locale) })}
            </p>
          </section>
        </div>
      </details>
    </>
  );
}

type StripId = 'all' | 'first-pending' | 'first-retry' | 'active-blocked' | 'traffic';

const STRIP_FILTERS: Record<StripId, Pick<LedgerUrlState, 'phase' | 'issue'>> = {
  all: { phase: 'all', issue: 'all' },
  'first-pending': { phase: 'first', issue: 'first-pending' },
  'first-retry': { phase: 'first', issue: 'first-retry' },
  'active-blocked': { phase: 'active', issue: 'active-blocked' },
  traffic: { phase: 'active', issue: 'traffic' },
};

export default function ProbeLedgerPage() {
  const { t, i18n: translator } = useTranslation(['probeLedger', 'common']);
  const tr = t as unknown as TKey;
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { timeZone } = useRuntime();
  const rawLocale = translator.resolvedLanguage ?? translator.language ?? 'zh-CN';
  const locale = rawLocale === 'pseudo' ? 'zh-CN' : rawLocale;

  const ledgerQuery = useQuery({
    queryKey: ['probe-flow-ledger'],
    queryFn: api.probeFlowLedger,
    refetchInterval: 30_000,
  });
  const keySourcesQuery = useQuery({
    queryKey: ['key-sources'],
    queryFn: api.keySources,
  });

  const [ui, setUi] = useState<LedgerUrlState>(() => parseLedgerUrlState(window.location.search));
  const [simulating, setSimulating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [innerHeight, setInnerHeight] = useState(() => window.innerHeight);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const copiedTimer = useRef<number | null>(null);

  const now = useLedgerClock(ledgerQuery.data?.generatedAt);
  const model = useMemo(() => {
    if (!ledgerQuery.data || !keySourcesQuery.data) return null;
    return buildLedgerModel(ledgerQuery.data, keySourcesQuery.data);
  }, [ledgerQuery.data, keySourcesQuery.data]);
  const allRows = useMemo(() => (model ? buildLedgerRows(model, now) : []), [model, now]);
  const pageSize = ledgerPageSizeForHeight(innerHeight);
  const rows = useMemo(
    () =>
      model
        ? filterLedgerRows(allRows, {
            phase: ui.phase,
            issue: ui.issue,
            query: ui.query,
            sort: ui.sort,
          })
        : [],
    [model, allRows, ui.phase, ui.issue, ui.query, ui.sort],
  );
  const resolved = useMemo(
    () => resolveSelection(rows, ui.target, ui.page, pageSize),
    [rows, ui.target, ui.page, pageSize],
  );

  useEffect(() => {
    const onResize = () => setInnerHeight(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onPopState = () => setUi(parseLedgerUrlState(window.location.search));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    return () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  // A new target resets the hypothetical manual result, copy feedback and inspector scroll.
  useEffect(() => {
    setSimulating(false);
    setCopied(false);
    if (inspectorRef.current) inspectorRef.current.scrollTop = 0;
  }, [resolved.selectedKey]);

  // FR-UI-004 / FR-UI-030 深链: write non-default state with history.replaceState and keep
  // unrelated query params (for example `lang`) intact. Works under file:// as well.
  useEffect(() => {
    if (!model) return;
    const next = ledgerUrlSearch({
      phase: ui.phase,
      issue: ui.issue,
      sort: ui.sort,
      page: resolved.page,
      query: ui.query,
      target: resolved.selectedKey,
    });
    const params = new URLSearchParams(window.location.search);
    for (const key of LEDGER_URL_KEYS) params.delete(key);
    for (const [key, value] of next) params.append(key, value);
    const search = params.toString();
    const { pathname, hash } = window.location;
    const url = `${pathname}${search ? `?${search}` : ''}${hash}`;
    if (url === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    try {
      window.history.replaceState(window.history.state, '', url);
    } catch {
      // Restricted history (e.g. some file:// contexts): filters keep working in memory.
    }
  }, [model, ui.phase, ui.issue, ui.sort, ui.query, resolved.page, resolved.selectedKey]);

  const loading = ledgerQuery.isLoading || keySourcesQuery.isLoading;
  const fatalError = !model
    ? ledgerQuery.isError
      ? ledgerQuery.error
      : keySourcesQuery.isError
        ? keySourcesQuery.error
        : null
    : null;

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['probe-flow-ledger'] }, { throwOnError: true }),
        queryClient.invalidateQueries({ queryKey: ['key-sources'] }, { throwOnError: true }),
      ]);
      message.success(tr('page.refreshed'));
    } catch (error) {
      message.error(tr('page.refreshFailed', { message: errorText(error) }));
    } finally {
      setRefreshing(false);
    }
  };

  const header = (
    <header className="mh-ledger-head">
      <div className="mh-ledger-head-main">
        <div className="mh-ledger-title-row">
          <h1 className="mh-ledger-title">{tr('page.title')}</h1>
          <span className="mh-ledger-tag">{tr('page.tag')}</span>
        </div>
        <p className="mh-ledger-sub">{tr('page.subtitle')}</p>
      </div>
      <div className="mh-ledger-head-actions">
        <Button
          size="small"
          icon={<WalletOutlined aria-hidden="true" />}
          className="mh-ledger-budget-open"
          aria-label={tr('probeBudget.aria')}
          disabled={!ledgerQuery.data}
          onClick={() => setBudgetOpen(true)}
        >
          {tr('probeBudget.open')}
        </Button>
        {ledgerQuery.data ? (
          <span
            className="mh-ledger-snapshot"
            title={tr('page.snapshotTitle', { generatedAt: ledgerQuery.data.generatedAt })}
          >
            {tr('page.snapshot', {
              time: formatDateTime(ledgerQuery.data.generatedAt, locale, timeZone),
              timeZone,
            })}
          </span>
        ) : null}
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={refreshing}
          className="mh-ledger-refresh"
          onClick={() => void refresh()}
        >
          {refreshing ? tr('page.refreshing') : tr('page.refresh')}
        </Button>
      </div>
    </header>
  );

  if (loading) {
    return (
      <div className="mh-ledger-page" aria-busy="true">
        <ProcessTabs active="ledger" />
        {header}
        <div className="mh-ledger-state">
          <Spin size="large" />
          <p>{tr('page.loading')}</p>
        </div>
      </div>
    );
  }

  if (!model) {
    return (
      <div className="mh-ledger-page">
        <ProcessTabs active="ledger" />
        {header}
        <div className="mh-ledger-state">
          <Alert
            type="error"
            showIcon
            message={tr('page.errorTitle')}
            description={fatalError ? errorText(fatalError) : undefined}
            action={
              <Button
                size="small"
                onClick={() => {
                  void ledgerQuery.refetch();
                  void keySourcesQuery.refetch();
                }}
              >
                {tr('page.retry')}
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const stats = stripStats(model, allRows);
  const baseRows = filterLedgerRows(allRows, {
    phase: ui.phase,
    issue: 'all',
    query: ui.query,
    sort: ui.sort,
  });
  const issueCounts = countIssues(baseRows);
  const maxAttempts = firstMaxAttempts(model);
  const delayMinutes = Number(model.settings.trafficDelayMinutes);
  const intervalSeconds = Number(model.settings.firstIntervalSeconds);
  const selectedRow = resolved.selectedKey
    ? rows.find((row) => row.target.key === resolved.selectedKey) ?? null
    : null;
  const selectedIndex = selectedRow
    ? rows.findIndex((row) => row.target.key === selectedRow.target.key)
    : -1;
  const pageRows = rows.slice((resolved.page - 1) * pageSize, resolved.page * pageSize);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const datasetEmpty = allRows.length === 0;

  const changeFilter = (
    patch: Partial<Pick<LedgerUrlState, 'phase' | 'issue' | 'query' | 'sort'>>,
  ) => {
    setSimulating(false);
    setUi((prev) => ({ ...prev, ...patch, target: null, page: 1 }));
  };
  const clearFilters = () =>
    changeFilter({ phase: 'all', issue: 'all', query: '', sort: 'urgency' });
  const selectTarget = (key: string) => {
    setSimulating(false);
    setUi((prev) => (prev.target === key ? prev : { ...prev, target: key }));
  };
  const goPage = (nextPage: number) => {
    setSimulating(false);
    const first = rows[(nextPage - 1) * pageSize];
    setUi((prev) => ({
      ...prev,
      page: nextPage,
      target: first ? first.target.key : null,
    }));
  };
  const stepTarget = (delta: number) => {
    if (!selectedRow) return;
    const nextIndex = selectedIndex + delta;
    const nextRow = rows[nextIndex];
    if (!nextRow) return;
    setSimulating(false);
    setUi((prev) => ({
      ...prev,
      page: Math.floor(nextIndex / pageSize) + 1,
      target: nextRow.target.key,
    }));
  };
  const handleCopy = async () => {
    if (!selectedRow) return;
    const key = selectedRow.target.key;
    try {
      await copyText(key);
      setCopied(true);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1800);
      message.success(tr('inspector.copyDone', { target: key }));
    } catch {
      message.error(tr('inspector.copyFailed'));
    }
  };

  const issueLabel = tr(ISSUE_LABEL_KEYS[ui.issue]);
  const filterSummary =
    ui.issue !== 'all'
      ? tr('panel.filtered', { count: formatNumber(rows.length, locale), issue: issueLabel })
      : tr('panel.current', { count: formatNumber(rows.length, locale) });
  const pageSummary =
    rows.length === 0
      ? tr('pager.empty')
      : tr('pager.summary', {
          from: formatNumber((resolved.page - 1) * pageSize + 1, locale),
          to: formatNumber(Math.min(rows.length, resolved.page * pageSize), locale),
          total: formatNumber(rows.length, locale),
          page: formatNumber(resolved.page, locale),
          pages: formatNumber(totalPages, locale),
        });

  const stripCells: {
    id: StripId;
    tone: LedgerTone;
    label: string;
    value: number;
    sub: string;
    active: boolean;
  }[] = [
    {
      id: 'all',
      tone: 'blue',
      label: tr('strip.all'),
      value: stats.total,
      sub: tr('strip.subAll', {
        first: formatNumber(stats.first, locale),
        active: formatNumber(stats.active, locale),
      }),
      active: ui.phase === 'all' && ui.issue === 'all',
    },
    {
      id: 'first-pending',
      tone: 'blue',
      label: tr('strip.firstPending'),
      value: stats.firstPending,
      sub: tr('strip.subFirstPending'),
      active: ui.phase === 'first' && ui.issue === 'first-pending',
    },
    {
      id: 'first-retry',
      tone: 'amber',
      label: tr('strip.firstRetry'),
      value: stats.firstRetry,
      sub: tr('strip.subFirstRetry', {
        minutes: formatNumber(Number(model.settings.firstRetryDelayMinutes), locale),
        max: formatNumber(maxAttempts, locale),
      }),
      active: ui.phase === 'first' && ui.issue === 'first-retry',
    },
    {
      id: 'active-blocked',
      tone: 'red',
      label: tr('strip.activeBlocked'),
      value: stats.activeBlocked,
      sub: tr('strip.subActiveBlocked', {
        account: formatNumber(stats.blockedAccount, locale),
        model: formatNumber(stats.blockedModel, locale),
        transport: formatNumber(stats.blockedTransport, locale),
      }),
      active: ui.phase === 'active' && ui.issue === 'active-blocked',
    },
    {
      id: 'traffic',
      tone: 'violet',
      label: tr('strip.traffic'),
      value: stats.trafficRecords,
      sub: tr('strip.subTraffic', {
        records: formatNumber(stats.trafficRecords, locale),
        targets: formatNumber(stats.trafficHits, locale),
      }),
      active: ui.phase === 'active' && ui.issue === 'traffic',
    },
  ];
  const topDecision = stats.topDecision;
  const decisionsSub = topDecision
    ? tr('strip.subDecisions', {
        reason: reasonLabel(topDecision.reason, tr),
        percent: formatNumber(stats.topDecisionShare * 100, locale, 1),
      })
    : tr('strip.subDecisionsEmpty');
  const decisionsTitle = tr('strip.tooltip', {
    label: tr('strip.decisions'),
    value: formatNumber(stats.decisionsTotal, locale),
    sub: decisionsSub,
  });

  const scopeOptions = [
    {
      value: 'all' as const,
      label: (
        <span className="mh-ledger-seg-label">
          {tr('scope.all')}
          <em>{formatNumber(stats.total, locale)}</em>
        </span>
      ),
    },
    {
      value: 'first' as const,
      label: (
        <span className="mh-ledger-seg-label">
          {tr('scope.first')}
          <em>{formatNumber(stats.first, locale)}</em>
        </span>
      ),
    },
    {
      value: 'active' as const,
      label: (
        <span className="mh-ledger-seg-label">
          {tr('scope.active')}
          <em>{formatNumber(stats.active, locale)}</em>
        </span>
      ),
    },
  ];

  const sortOptions = LEDGER_SORTS.map((value) => ({
    value,
    label: tr(SORT_LABEL_KEYS[value]),
  }));

  const columns: TableColumnsType<LedgerRow> = [
    {
      key: 'target',
      title: tr('columns.target'),
      width: '21%',
      className: 'mh-ledger-col-target',
      render: (_, row) => (
        <div className={`mh-ledger-target tone-${row.why.tone}`}>
          <i className="mh-ledger-tone-dot" aria-hidden="true" />
          <div className="mh-ledger-target-text">
            <span className="mh-ledger-target-name">
              <b title={row.target.model}>{row.target.model}</b>
              <span className="mh-ledger-proto">{protocolLabel(row.target.protocol, tr)}</span>
            </span>
            {row.target.policy ? (
              <span className="mh-ledger-policy-badges" title={tr('policy.source')}>
                <span className="mh-ledger-policy-badge">
                  {policyClassLabel(row.target.policy.class, tr)}
                </span>
                {row.target.policy.class === 'text' ? (
                  <span className={`mh-ledger-policy-badge${row.target.policy.textHot ? ' is-hot' : ''}`}>
                    {row.target.policy.textHot ? tr('policy.textHot') : tr('policy.textCold')}
                  </span>
                ) : null}
                {row.target.policy.class === 'image' && row.target.policy.imageCoverage ? (
                  <span className="mh-ledger-policy-badge">
                    {policyCoverageLabel(row.target.policy.imageCoverage, tr)}
                  </span>
                ) : null}
                {!row.target.policy.autoProbeEnabled ? (
                  <span className="mh-ledger-policy-badge is-off">{tr('policy.autoOff')}</span>
                ) : null}
              </span>
            ) : null}
            <small>
              {tr('table.tokenMeta', {
                token: row.target.tokenName ?? tr('table.unknownToken'),
                id: formatNumber(row.target.tokenId, locale),
              })}
            </small>
          </div>
        </div>
      ),
    },
    {
      key: 'source',
      title: tr('columns.source'),
      width: '16%',
      className: 'mh-ledger-col-source',
      render: (_, row) => (
        <div className="mh-ledger-source">
          <b>{row.target.siteName ?? tr('table.unknownSite')}</b>
          <small>{row.target.accountName ?? tr('table.unknownAccount')}</small>
        </div>
      ),
    },
    {
      key: 'owner',
      title: tr('columns.owner'),
      width: '9%',
      className: 'mh-ledger-col-owner',
      render: (_, row) => <span className="mh-ledger-owner">{phaseLabel(row.target.phase, tr)}</span>,
    },
    {
      key: 'result',
      title: tr('columns.result'),
      width: '12%',
      className: 'mh-ledger-col-result',
      render: (_, row) => (
        <span className={`mh-ledger-stage tone-${row.stage.tone}`}>
          {stageLabel(row.stage.code, tr)}
        </span>
      ),
    },
    {
      key: 'count',
      title: tr('columns.count'),
      width: '6%',
      align: 'center',
      className: 'mh-ledger-col-count',
      render: (_, row) => {
        const attemptsText =
          row.target.phase === 'first'
            ? row.target.queue
              ? `${formatNumber(row.target.queue.attempts ?? 0, locale)}/${formatNumber(maxAttempts, locale)}`
              : DASH
            : row.target.failCount === null
              ? DASH
              : formatNumber(row.target.failCount, locale);
        return (
          <span
            className="mh-ledger-count"
            title={row.target.phase === 'first' ? tr('table.countFirstTitle') : tr('table.countActiveTitle')}
          >
            {attemptsText}
          </span>
        );
      },
    },
    {
      key: 'next',
      title: tr('columns.next'),
      width: '15%',
      className: 'mh-ledger-col-next',
      render: (_, row) => {
        const next = nextActionText(row, now, tr, locale, timeZone, intervalSeconds);
        return (
          <div className="mh-ledger-next">
            <span>{next.main}</span>
            {next.sub ? <small>{next.sub}</small> : null}
          </div>
        );
      },
    },
    {
      key: 'reason',
      title: tr('columns.reason'),
      width: '21%',
      className: 'mh-ledger-col-reason',
      render: (_, row) => (
        <span
          className={`mh-ledger-reason tone-${row.why.tone}`}
          title={reasonDetail(row, tr, locale, timeZone)}
        >
          {reasonTitle(row, tr)}
        </span>
      ),
    },
  ];

  return (
    <div className="mh-ledger-page">
      <ProcessTabs active="ledger" />
      {header}

      <section className="mh-ledger-strip" aria-label={tr('strip.aria')}>
        {stripCells.map((cell) => {
          const title = tr('strip.tooltip', {
            label: cell.label,
            value: formatNumber(cell.value, locale),
            sub: cell.sub,
          });
          return (
            <button
              key={cell.id}
              type="button"
              className={`mh-ledger-strip-cell tone-${cell.tone}${cell.active ? ' is-active' : ''}`}
              title={title}
              aria-label={title}
              aria-pressed={cell.active}
              onClick={() => changeFilter(STRIP_FILTERS[cell.id])}
            >
              <span className="mh-ledger-strip-label">
                <i className="mh-ledger-dot" aria-hidden="true" />
                {cell.label}
              </span>
              <b>{formatNumber(cell.value, locale)}</b>
            </button>
          );
        })}
        <div className="mh-ledger-strip-cell is-static" title={decisionsTitle}>
          <span className="mh-ledger-strip-label">
            <i className="mh-ledger-dot is-primary" aria-hidden="true" />
            {tr('strip.decisions')}
          </span>
          <b>{formatNumber(stats.decisionsTotal, locale)}</b>
        </div>
      </section>

      <div className="mh-ledger-grid">
        <section className="mh-ledger-panel" aria-labelledby="mh-ledger-panel-title">
          <div className="mh-ledger-panel-head">
            <div className="mh-ledger-panel-head-left">
              <span className="mh-ledger-kicker">
                {tr('panel.kicker', { count: formatNumber(allRows.length, locale) })}
              </span>
              <h2 id="mh-ledger-panel-title">{tr('panel.allTargets')}</h2>
            </div>
            <div className="mh-ledger-panel-head-right">
              <span className="mh-ledger-filter-summary">{filterSummary}</span>
              <span className="mh-ledger-page-size">
                {tr('panel.pageSize', { size: formatNumber(pageSize, locale) })}
              </span>
            </div>
          </div>

          <div className="mh-ledger-toolbar">
            <Segmented<LedgerPhaseFilter>
              value={ui.phase}
              aria-label={tr('scope.aria')}
              options={scopeOptions}
              onChange={(value) => changeFilter({ phase: value, issue: 'all' })}
              className="mh-ledger-scope"
            />
            <Input
              allowClear
              prefix={<SearchOutlined aria-hidden="true" />}
              value={ui.query}
              placeholder={tr('toolbar.searchPlaceholder')}
              aria-label={tr('toolbar.searchAria')}
              className="mh-ledger-search"
              onChange={(event) => changeFilter({ query: event.target.value })}
            />
            <Select<LedgerSort>
              value={ui.sort}
              options={sortOptions}
              aria-label={tr('toolbar.sortAria')}
              className="mh-ledger-sort"
              popupMatchSelectWidth={false}
              onChange={(value) => changeFilter({ sort: value })}
            />
            <Button
              size="small"
              className="mh-ledger-clear"
              onClick={clearFilters}
            >
              {tr('toolbar.clear')}
            </Button>
          </div>

          <div className="mh-ledger-chips" role="group" aria-label={tr('issues.aria')}>
            {LEDGER_ISSUES.map((issue) => {
              const active = ui.issue === issue;
              return (
                <Button
                  key={issue}
                  size="small"
                  className={`mh-ledger-chip tone-${ISSUE_TONES[issue]}${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => changeFilter({ issue })}
                >
                  <i className="mh-ledger-dot" aria-hidden="true" />
                  {tr(ISSUE_LABEL_KEYS[issue])}
                  <em>{formatNumber(issueCounts[issue], locale)}</em>
                </Button>
              );
            })}
          </div>

          {rows.length === 0 ? (
            <div className="mh-ledger-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <div className="mh-ledger-empty-copy">
                    <strong>{datasetEmpty ? tr('panel.noTargetsTitle') : tr('panel.emptyTitle')}</strong>
                    <p>
                      {datasetEmpty
                        ? tr('panel.noTargetsDescription')
                        : tr('panel.emptyDescription')}
                    </p>
                  </div>
                }
              >
                {datasetEmpty ? null : (
                  <Button size="small" onClick={clearFilters}>
                    {tr('panel.emptyClear')}
                  </Button>
                )}
              </Empty>
            </div>
          ) : (
            <div
              className="mh-ledger-table-wrap"
              role="region"
              aria-label={tr('table.aria')}
            >
              <Table<LedgerRow>
                className="mh-ledger-table"
                columns={columns}
                dataSource={pageRows}
                rowKey={(row) => row.target.key}
                pagination={false}
                size="small"
                tableLayout="fixed"
                showHeader
                rowClassName={(row) =>
                  `mh-ledger-row${row.target.key === resolved.selectedKey ? ' is-selected' : ''}`
                }
                onRow={(row) => ({
                  tabIndex: 0,
                  'aria-selected': row.target.key === resolved.selectedKey,
                  onClick: () => selectTarget(row.target.key),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      selectTarget(row.target.key);
                    }
                  },
                })}
              />
            </div>
          )}

          <div className="mh-ledger-foot">
            <span className="mh-ledger-page-summary">{pageSummary}</span>
            <nav aria-label={tr('pager.aria')}>
              <Pagination
                size="small"
                current={resolved.page}
                pageSize={pageSize}
                total={rows.length}
                showSizeChanger={false}
                showLessItems
                hideOnSinglePage={false}
                onChange={goPage}
              />
            </nav>
          </div>
        </section>

        <aside
          className="mh-ledger-inspector"
          ref={inspectorRef}
          aria-label={tr('inspector.aria')}
        >
          <span className="mh-ledger-sr" aria-live="polite">
            {selectedRow
              ? `${selectedRow.target.model} · ${protocolLabel(selectedRow.target.protocol, tr)} · ${stageLabel(selectedRow.stage.code, tr)}`
              : ''}
          </span>
          {selectedRow ? (
            <LedgerInspector
              model={model}
              row={selectedRow}
              index={selectedIndex}
              total={rows.length}
              now={now}
              t={tr}
              locale={locale}
              timeZone={timeZone}
              simulating={simulating}
              copied={copied}
              delayMinutes={delayMinutes}
              maxAttempts={maxAttempts}
              intervalSeconds={intervalSeconds}
              onToggleSim={() => setSimulating((value) => !value)}
              onStep={stepTarget}
              onCopy={() => void handleCopy()}
            />
          ) : (
            <div className="mh-ledger-empty mh-ledger-inspector-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <div className="mh-ledger-empty-copy">
                    <strong>{tr('inspector.emptyTitle')}</strong>
                    <p>{tr('inspector.emptyDescription')}</p>
                  </div>
                }
              />
            </div>
          )}
        </aside>
      </div>
      <ProbeBudgetDrawer
        open={budgetOpen}
        onClose={() => setBudgetOpen(false)}
        budget={ledgerQuery.data?.probeBudget}
        locale={locale}
        timeZone={timeZone}
      />
    </div>
  );
}

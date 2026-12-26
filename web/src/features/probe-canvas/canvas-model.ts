// FR-UI-042: derive the read-only five-stage process canvas from one probe-flow
// ledger snapshot (FR-POOL-034/035/038/039).
//
// Pure derivation only: no fetch, no persistence, no browser clock. Every due /
// expired / backoff judgment is made at the snapshot instant (`ledger.generatedAt`
// unless an explicit `at` is passed), so the model is deterministic and can be
// tested with `node --test`.
//
// Text fields are ASCII English fallbacks on purpose: `wc -l`/lint:web forbids CJK
// literals in src. The stable `node.id` / `state.id` (and the evidence stage code
// used as `CanvasItem.meta`) are the i18n keys; the page localizes them by id.

import type { KeySources, ProbeFlowLedger } from '../../api/types.ts';
import {
  accountBackoffFor,
  activePassedDue,
  buildLedgerModel,
  gateFor,
  targetKey,
  trafficForTarget,
  whyOf,
} from '../probe-ledger/probe-ledger-model.ts';
import type { LedgerModel, LedgerTarget } from '../probe-ledger/probe-ledger-model.ts';
import type {
  CanvasExecutionEvent,
  CanvasItem,
  CanvasFlow,
  CanvasModelFlow,
  CanvasModel,
  CanvasNode,
  CanvasNodeId,
  CanvasSiteBudget,
  CanvasState,
  CanvasTone,
} from './canvas-contract.ts';

/** Stable node order = process order. */
export const CANVAS_NODE_IDS: readonly CanvasNodeId[] = ['entry', 'queue', 'gates', 'execute', 'next'];

/**
 * Required state order per node. A trailing `other` state is appended only when
 * the snapshot really contains rows/events that fit none of these states.
 */
export const CANVAS_STATE_IDS = {
  entry: ['ready', 'disabled', 'account_backoff'],
  queue: ['p0', 'p1', 'p2', 'waiting', 'idle', 'off'],
  gates: ['budget', 'pass', 'account', 'site_gate', 'waiting', 'idle', 'off'],
  execute: ['passed', 'failed', 'retry'],
  next: [
    'healthy',
    'review_due',
    'expired',
    'recovery_due',
    'recovery_waiting',
    'traffic_fresh',
    'account_backoff',
    'site_gate',
    'disabled',
    'policy_blocked',
  ],
} as const;

/**
 * FR-POOL-010 / FR-POOL-047: fallback hourly site budget for active probing.
 * New snapshots carry the effective value in `settings.activeSiteRatePerHour`;
 * old snapshots without it keep the historical 30 reads/hour default.
 */
export const CANVAS_SITE_PROBE_BUDGET_PER_HOUR = 30;

/** Active-probe site reads, when the backend snapshot provides them. */
export interface CanvasSiteProbeUsageRow {
  siteId: number;
  minuteUsed: number;
  hourUsed: number;
}

/**
 * Optional additions the ledger snapshot may carry. `siteProbeUsage` is being
 * added to `GET /probe-flow/ledger`; reading it structurally keeps this module
 * independent of when the shared API type lands.
 */
type CanvasLedger = ProbeFlowLedger & {
  siteProbeUsage?: readonly CanvasSiteProbeUsageRow[] | null;
};

/** Effective active-probe site hour budget from the snapshot settings, with legacy fallback. */
export function canvasSiteProbeBudget(ledger: Pick<ProbeFlowLedger, 'settings'>): number {
  const configured = finiteNumber((ledger.settings as Partial<ProbeFlowLedger['settings']> | undefined)?.activeSiteRatePerHour);
  return configured !== null && configured > 0 ? Math.floor(configured) : CANVAS_SITE_PROBE_BUDGET_PER_HOUR;
}

export interface CanvasModelOptions {
  /** Snapshot instant for all due/expired/backoff judgments. Default: `ledger.generatedAt`. */
  at?: string | number;
  /** IANA business time zone used for `when` labels. Default: `Asia/Shanghai`. */
  timeZone?: string;
  /** Locale for the Intl-generated relative day/now words. Default: `zh-CN`. */
  locale?: string;
}

type EvidenceStage =
  | 'healthy'
  | 'review_due'
  | 'expired'
  | 'recovery_due'
  | 'recovery_waiting'
  | 'traffic_fresh'
  | 'account_backoff'
  | 'site_gate'
  | 'disabled'
  | 'policy_blocked'
  | 'other';

const STAGE_TONE: Record<EvidenceStage, CanvasTone> = {
  healthy: 'good',
  review_due: 'info',
  expired: 'danger',
  recovery_due: 'danger',
  recovery_waiting: 'muted',
  traffic_fresh: 'info',
  account_backoff: 'danger',
  site_gate: 'warning',
  disabled: 'muted',
  policy_blocked: 'muted',
  other: 'muted',
};

const HOUR_MS = 3_600_000;
const DASH = '\u2014';
const SEP = ' \u00b7 ';

interface StateSpec {
  id: string;
  label: string;
  tone: CanvasTone;
  description: string;
}

type BucketMap = Record<string, CanvasItem[]>;

interface TokenDisplay {
  name: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
}

interface EvidenceRecord {
  key: string;
  tokenId: number;
  model: string;
  protocol: string;
  siteId: number | null;
  siteName: string;
  tokenName: string;
  failureClass: string | null;
  stage: EvidenceStage;
  budget: 'full' | 'open' | 'unknown' | 'none';
  /** Sort key: the moment the row is waiting for, `at` when it is due now. */
  whenMs: number;
  item: CanvasItem;
}

interface ExecuteRecord {
  id: number;
  atMs: number;
  state: 'passed' | 'failed' | 'retry' | 'other';
  item: CanvasItem;
}

// ---------------------------------------------------------------------------
// small pure helpers
// ---------------------------------------------------------------------------

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseMs(value: string | null | undefined): number {
  if (typeof value !== 'string' || value === '') return Number.NaN;
  return Date.parse(value);
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function textOrDash(value: string | null | undefined): string {
  return nonEmpty(value) ?? DASH;
}

function formatCount(value: number): string {
  const whole = Math.max(0, Math.trunc(value));
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function isDueStage(stage: EvidenceStage): boolean {
  return stage === 'review_due' || stage === 'expired' || stage === 'recovery_due';
}

function pushItem(buckets: BucketMap, stateId: string, item: CanvasItem): void {
  const list = buckets[stateId] ?? (buckets[stateId] = []);
  list.push(item);
}

// ---------------------------------------------------------------------------
// snapshot-instant formatting (`when`)
// ---------------------------------------------------------------------------

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface FormatContext {
  atMs: number;
  nowWord: string;
  parts: Intl.DateTimeFormat | null;
  relative: Intl.RelativeTimeFormat | null;
  timeZone: string;
}

function buildFormatContext(atMs: number, timeZone: string | undefined, locale: string | undefined): FormatContext {
  const lang = nonEmpty(locale) ?? 'zh-CN';
  let zone = nonEmpty(timeZone) ?? 'Asia/Shanghai';
  let parts: Intl.DateTimeFormat | null = null;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    parts.formatToParts(new Date(Number.isFinite(atMs) ? atMs : 0));
  } catch {
    // Unknown IANA zone: degrade to UTC instead of throwing from a pure model.
    zone = 'UTC';
    try {
      parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      parts = null;
    }
  }
  let relative: Intl.RelativeTimeFormat | null = null;
  try {
    relative = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  } catch {
    relative = null;
  }
  let nowWord = 'now';
  if (relative) {
    try {
      nowWord = relative.format(0, 'second');
    } catch {
      nowWord = 'now';
    }
  }
  return { atMs, nowWord, parts, relative, timeZone: zone };
}

function localParts(ctx: FormatContext, ms: number): LocalParts | null {
  if (!ctx.parts || !Number.isFinite(ms)) return null;
  let year = Number.NaN;
  let month = Number.NaN;
  let day = Number.NaN;
  let hour = Number.NaN;
  let minute = Number.NaN;
  let second = Number.NaN;
  for (const part of ctx.parts.formatToParts(new Date(ms))) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value);
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
      default:
        break;
    }
  }
  if (![year, month, day, hour, minute, second].every((value) => Number.isFinite(value))) return null;
  return { year, month, day, hour, minute, second };
}

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** `today 14:32` / `12-24 14:32` (plus seconds for same-day execution events). */
function formatWhen(ctx: FormatContext, ms: number, withSeconds: boolean): string {
  const local = localParts(ctx, ms);
  const base = localParts(ctx, ctx.atMs);
  if (!local || !base) return DASH;
  const sameDay = local.year === base.year && local.month === base.month && local.day === base.day;
  const time = `${two(local.hour)}:${two(local.minute)}${withSeconds && sameDay ? `:${two(local.second)}` : ''}`;
  const dayDiff = Math.round(
    (Date.UTC(local.year, local.month - 1, local.day) - Date.UTC(base.year, base.month - 1, base.day)) / 86_400_000,
  );
  if (ctx.relative && dayDiff >= -1 && dayDiff <= 1) {
    try {
      return `${ctx.relative.format(dayDiff, 'day')} ${time}`;
    } catch {
      // Fall through to the numeric date.
    }
  }
  return `${two(local.month)}-${two(local.day)} ${time}`;
}

// ---------------------------------------------------------------------------
// snapshot helpers
// ---------------------------------------------------------------------------

function resolveSnapshotMs(ledger: ProbeFlowLedger, explicit: string | number | undefined): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
  if (typeof explicit === 'string') {
    const parsed = Date.parse(explicit);
    if (Number.isFinite(parsed)) return parsed;
  }
  const generated = parseMs(ledger?.generatedAt);
  if (Number.isFinite(generated)) return generated;
  // The endpoint always returns generatedAt; only a malformed fixture gets here.
  return Date.now();
}

function buildTokenIndex(keySources: KeySources | null | undefined): Map<number, TokenDisplay> {
  const index = new Map<number, TokenDisplay>();
  for (const site of keySources?.sites ?? []) {
    for (const account of site.accounts ?? []) {
      for (const token of account.tokens ?? []) {
        index.set(token.id, {
          name: token.name,
          siteId: site.id,
          siteName: site.name,
          accountId: account.id,
          accountName: account.name,
        });
      }
    }
  }
  return index;
}

function probeSiteNameByToken(ledger: ProbeFlowLedger): Map<number, { siteName: string | null; tokenName: string | null }> {
  const index = new Map<number, { siteName: string | null; tokenName: string | null }>();
  for (const probe of ledger.probes ?? []) {
    if (index.has(probe.tokenId)) continue;
    index.set(probe.tokenId, {
      siteName: nonEmpty(probe.siteName),
      tokenName: nonEmpty(probe.tokenName),
    });
  }
  return index;
}

// ---------------------------------------------------------------------------
// evidence classification (FR-POOL-038/039 + the validated process prototype)
// ---------------------------------------------------------------------------

/**
 * Precedence mirrors the prototype's classification and the scheduler's hard
 * gates: disabled > account backoff > site short backoff > evidence status.
 * `buildLedgerModel` already owns the "is this target operational" filter, so
 * rows present in `base.targetByKey` are the enabled / key-source-verified ones.
 */
function evidenceMeta(record: EvidenceRecord, budgetKnown: boolean): string {
  if (budgetKnown && isDueStage(record.stage) && record.budget === 'full') return 'budget';
  return record.stage;
}

function enabledEvidence(
  base: LedgerModel,
  target: LedgerTarget,
  at: number,
  ctx: FormatContext,
): EvidenceRecord {
  const accountId = target.token?.accountId ?? target.accountId;
  const siteId = target.token?.siteId ?? target.siteId;
  const backoff = accountBackoffFor(base, accountId, at);
  const gate = gateFor(base, siteId, at);
  // FR-POOL-039 v2: only the same failed/retry row (Key + model + protocol) can
  // be postponed by real traffic; due renewals of passed rows are never skipped.
  const traffic = trafficForTarget(base, target, at);

  let stage: EvidenceStage = 'other';
  let whenMs = Number.POSITIVE_INFINITY;
  let when = DASH;

  const policyWhy = whyOf(base, target, at).code;
  if (policyWhy.startsWith('policy-')) {
    // FR-POOL-048/049: a due target held back by class/hot/coverage/recovery
    // policy is not "due work"; keep it visible on the next-round station.
    stage = 'policy_blocked';
    whenMs = at;
    when = ctx.nowWord;
  } else if (backoff) {
    stage = 'account_backoff';
    whenMs = parseMs(backoff.nextAt);
    when = formatWhen(ctx, whenMs, false);
  } else if (gate) {
    stage = 'site_gate';
    whenMs = parseMs(gate.nextAt);
    when = formatWhen(ctx, whenMs, false);
  } else if (target.status === 'passed') {
    const validMs = parseMs(target.validUntil);
    if (!target.validUntil || !(validMs > at)) {
      stage = 'expired';
      whenMs = at;
      when = ctx.nowWord;
    } else if (activePassedDue(base, target, at)) {
      // FR-POOL-042: P0 revalidation when due_at is reached or validity is in its last sixth.
      stage = 'review_due';
      whenMs = at;
      when = ctx.nowWord;
    } else {
      stage = 'healthy';
      const dueMs = parseMs(target.dueAt);
      whenMs = Number.isFinite(dueMs) ? dueMs : at;
      when = formatWhen(ctx, whenMs, false);
    }
  } else if (target.status === 'failed' || target.status === 'retry') {
    const nextMs = parseMs(target.nextAt);
    if (Number.isFinite(nextMs) && nextMs > at) {
      stage = 'recovery_waiting';
      whenMs = nextMs;
      when = formatWhen(ctx, whenMs, false);
    } else if (traffic) {
      // FR-POOL-039 v2: real successful traffic only delays this failed/retry row
      // when the same Key, model and call protocol succeeded inside the window.
      stage = 'traffic_fresh';
      whenMs = traffic.untilMs;
      when = formatWhen(ctx, whenMs, false);
    } else {
      stage = 'recovery_due';
      whenMs = at;
      when = ctx.nowWord;
    }
  }

  const record: EvidenceRecord = {
    key: target.key,
    tokenId: target.tokenId,
    model: target.model,
    protocol: target.protocol,
    siteId,
    siteName: textOrDash(target.siteName),
    tokenName: textOrDash(target.tokenName),
    failureClass: target.failureClass,
    stage,
    budget: isDueStage(stage) ? 'unknown' : 'none',
    whenMs,
    item: {
      id: `evidence:${target.key}`,
      title: target.model,
      protocol: target.protocol,
      subtitle: `${textOrDash(target.siteName)}${SEP}${textOrDash(target.tokenName)}`,
      meta: stage,
      when,
      tone: STAGE_TONE[stage],
    },
  };
  return record;
}

function disabledEvidence(
  probe: ProbeFlowLedger['probes'][number],
  tokens: Map<number, TokenDisplay>,
): EvidenceRecord {
  const token = tokens.get(probe.tokenId);
  const siteName = textOrDash(token?.siteName ?? nonEmpty(probe.siteName));
  const tokenName = textOrDash(token?.name ?? nonEmpty(probe.tokenName));
  const key = targetKey(probe.tokenId, probe.model, probe.protocol);
  return {
    key,
    tokenId: probe.tokenId,
    model: probe.model,
    protocol: probe.protocol,
    siteId: token?.siteId ?? (typeof probe.siteId === 'number' ? probe.siteId : null),
    siteName,
    tokenName,
    failureClass: probe.failureClass ?? null,
    stage: 'disabled',
    budget: 'none',
    whenMs: Number.POSITIVE_INFINITY,
    item: {
      id: `evidence:${key}`,
      title: probe.model,
      protocol: probe.protocol,
      subtitle: `${siteName}${SEP}${tokenName}`,
      meta: 'disabled',
      when: DASH,
      tone: STAGE_TONE.disabled,
    },
  };
}

function compareEvidence(a: EvidenceRecord, b: EvidenceRecord): number {
  if (a.whenMs !== b.whenMs) return a.whenMs < b.whenMs ? -1 : 1;
  if (a.model !== b.model) return a.model < b.model ? -1 : 1;
  if (a.siteName !== b.siteName) return a.siteName < b.siteName ? -1 : 1;
  if (a.tokenName !== b.tokenName) return a.tokenName < b.tokenName ? -1 : 1;
  if (a.protocol !== b.protocol) return a.protocol < b.protocol ? -1 : 1;
  if (a.tokenId !== b.tokenId) return a.tokenId - b.tokenId;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

// ---------------------------------------------------------------------------
// node/state membership
// ---------------------------------------------------------------------------

function entryStateOf(stage: EvidenceStage): string {
  if (stage === 'disabled') return 'disabled';
  if (stage === 'account_backoff') return 'account_backoff';
  return 'ready';
}

function queueStateOf(record: EvidenceRecord): string {
  switch (record.stage) {
    case 'review_due':
    case 'expired':
      return 'p0';
    case 'recovery_due':
    case 'recovery_waiting':
      return record.failureClass === 'model' ? 'p2' : 'p1';
    case 'account_backoff':
    case 'site_gate':
    case 'traffic_fresh':
    case 'policy_blocked':
      return 'waiting';
    case 'healthy':
      return 'idle';
    case 'disabled':
      return 'off';
    default:
      return 'other';
  }
}

function gateStateOf(record: EvidenceRecord, budgetKnown: boolean): string {
  switch (record.stage) {
    case 'disabled':
      return 'off';
    case 'account_backoff':
      return 'account';
    case 'site_gate':
      return 'site_gate';
    case 'healthy':
      return 'idle';
    case 'recovery_waiting':
    case 'traffic_fresh':
    case 'policy_blocked':
      return 'waiting';
    case 'review_due':
    case 'expired':
    case 'recovery_due':
      return budgetKnown && record.budget === 'full' ? 'budget' : 'pass';
    default:
      return 'other';
  }
}

// ---------------------------------------------------------------------------
// state specs (English fallback copy; localized by node.id / state.id)
// ---------------------------------------------------------------------------

const ENTRY_STATES: StateSpec[] = [
  {
    id: 'ready',
    label: 'Ready this round',
    tone: 'good',
    description: 'Site, account, Key, probe switch and auto-probe are all on, and the account is not in backoff.',
  },
  {
    id: 'disabled',
    label: 'Disabled / skipped',
    tone: 'muted',
    description: 'Site, account, upstream Key, probe switch or auto-probe is off; this round makes no request and spends no budget.',
  },
  {
    id: 'account_backoff',
    label: 'Account backoff',
    tone: 'danger',
    description: 'The account-level backoff has not ended; every path under this account waits first.',
  },
];

const QUEUE_STATES: StateSpec[] = [
  {
    id: 'p0',
    label: 'P0 health recheck',
    tone: 'danger',
    description: 'Previously passed and now due or expired; health evidence is replenished first.',
  },
  {
    id: 'p1',
    label: 'P1 recovery',
    tone: 'warning',
    description: 'Failed / retry rows queued by recovery priority, whether due or still backing off.',
  },
  {
    id: 'p2',
    label: 'P2 capability recheck',
    tone: 'info',
    description: 'Capability-failed rows queued for recheck, whether due or still backing off; 24 hours or 7 days later.',
  },
  {
    id: 'waiting',
    label: 'Waiting window',
    tone: 'muted',
    description: 'Account or site backoff is still active, or real successful traffic just renewed the row.',
  },
  {
    id: 'idle',
    label: 'Not due yet',
    tone: 'good',
    description: 'Evidence is still valid and the review window has not arrived.',
  },
  {
    id: 'off',
    label: 'Out of scheduling',
    tone: 'muted',
    description: 'Entry conditions are not met; the row does not enter this round.',
  },
];

const NEXT_STATES: StateSpec[] = [
  {
    id: 'healthy',
    label: 'Healthy',
    tone: 'good',
    description: 'passed and still valid, not at due_at yet; waiting for the review window.',
  },
  {
    id: 'review_due',
    label: 'Review due',
    tone: 'info',
    description: 'passed and still valid but due_at has arrived; next round enters P0 health recheck.',
  },
  {
    id: 'expired',
    label: 'Expired',
    tone: 'danger',
    description: 'passed but valid_until has passed; next round enters P0 health recheck.',
  },
  {
    id: 'recovery_due',
    label: 'Recovery due',
    tone: 'danger',
    description: 'failed / retry and next_at has arrived; next round enters P1 / P2.',
  },
  {
    id: 'recovery_waiting',
    label: 'Recovery waiting',
    tone: 'muted',
    description: 'failed / retry and next_at is still ahead; keep backing off.',
  },
  {
    id: 'traffic_fresh',
    label: 'Traffic renewed',
    tone: 'info',
    description: 'The failed / retry row was just renewed by real successful traffic; recovery is postponed.',
  },
  {
    id: 'account_backoff',
    label: 'Account backoff',
    tone: 'danger',
    description: 'Account backoff has not ended; every path under the account waits.',
  },
  {
    id: 'site_gate',
    label: 'Site short backoff',
    tone: 'warning',
    description: 'The site 1-minute short backoff has not ended; the whole site waits.',
  },
  {
    id: 'disabled',
    label: 'Disabled',
    tone: 'muted',
    description: 'Site / account / Key / probe switch is off; excluded from scheduling.',
  },
  {
    id: 'policy_blocked',
    label: 'Policy blocked',
    tone: 'muted',
    description: 'Class, hot-text, image coverage or image recovery policy holds this target out of automatic scheduling.',
  },
];

const EXECUTE_STATES: StateSpec[] = [
  {
    id: 'passed',
    label: 'Passed',
    tone: 'good',
    description: 'Upstream returned success with usable content; evidence validity restarts.',
  },
  {
    id: 'failed',
    label: 'Failed',
    tone: 'danger',
    description: 'A clear failure; capability, account or path state is written by failure class.',
  },
  {
    id: 'retry',
    label: 'Retry',
    tone: 'warning',
    description: 'Transient failure; old evidence is kept and the row backs off before retrying.',
  },
];

const OTHER_STATE: StateSpec = {
  id: 'other',
  label: 'Other',
  tone: 'muted',
  description: 'Could not be mapped to the states above.',
};

interface ResolvedStates {
  states: CanvasState[];
  items: Record<string, CanvasItem[]>;
}

function resolveStates(specs: StateSpec[], buckets: BucketMap, allowOther: boolean): ResolvedStates {
  const full: StateSpec[] =
    allowOther && (buckets.other?.length ?? 0) > 0 ? [...specs, OTHER_STATE] : specs;
  const items: Record<string, CanvasItem[]> = {};
  const states: CanvasState[] = full.map((spec) => {
    const list = buckets[spec.id] ?? [];
    items[spec.id] = list;
    return { id: spec.id, label: spec.label, tone: spec.tone, count: list.length, description: spec.description };
  });
  return { states, items };
}

function pickDefault(
  states: CanvasState[],
  preferred: readonly string[],
  emptyFallback: string = preferred[0] ?? '',
): string {
  for (const id of preferred) {
    const state = states.find((candidate) => candidate.id === id);
    if (state && state.count > 0) return id;
  }
  if (emptyFallback && states.some((candidate) => candidate.id === emptyFallback)) return emptyFallback;
  for (const id of preferred) {
    if (states.some((candidate) => candidate.id === id)) return id;
  }
  return states[0]?.id ?? '';
}

function countOf(buckets: BucketMap, stateId: string): number {
  return buckets[stateId]?.length ?? 0;
}

// ---------------------------------------------------------------------------
// execution events: active probes only, last hour up to the snapshot instant
// ---------------------------------------------------------------------------

function executionEvents(
  ledger: ProbeFlowLedger,
  at: number,
  ctx: FormatContext,
  tokens: Map<number, TokenDisplay>,
  fallbackNames: Map<number, { siteName: string | null; tokenName: string | null }>,
): ExecuteRecord[] {
  const records: ExecuteRecord[] = [];
  for (const event of ledger.recentEvents ?? []) {
    // The first-probe queue is a separate lane and is not counted here.
    if (event.tier === 'first') continue;
    const atMs = parseMs(event.at);
    if (!Number.isFinite(atMs) || atMs < at - HOUR_MS || atMs > at) continue;
    const token = tokens.get(event.tokenId);
    const fallback = fallbackNames.get(event.tokenId);
    const siteName = textOrDash(token?.siteName ?? fallback?.siteName);
    const tokenName = textOrDash(token?.name ?? fallback?.tokenName);
    const state: ExecuteRecord['state'] =
      event.status === 'passed'
        ? 'passed'
        : event.status === 'failed'
          ? 'failed'
          : event.status === 'retry'
            ? 'retry'
            : 'other';
    const tone: CanvasTone =
      state === 'passed' ? 'good' : state === 'failed' ? 'danger' : state === 'retry' ? 'warning' : 'muted';
    const meta = [event.tier, event.status]
      .map((part) => nonEmpty(part))
      .filter((part): part is string => part !== null)
      .join(SEP);
    records.push({
      id: event.id,
      atMs,
      state,
      item: {
        id: `event:${event.id}`,
        title: event.model,
        protocol: event.protocol,
        subtitle: `${siteName}${SEP}${tokenName}`,
        meta: meta || DASH,
        when: formatWhen(ctx, atMs, true),
        tone,
      },
    });
  }
  records.sort((a, b) => {
    if (a.atMs !== b.atMs) return b.atMs - a.atMs;
    if (a.id !== b.id) return b.id - a.id;
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });
  return records;
}

// ---------------------------------------------------------------------------
// public model
// ---------------------------------------------------------------------------

/**
 * Derive the whole process canvas from one read-only ledger snapshot.
 *
 * - Evidence rows are the active (`owner !== 'first'`) probes. Disabled rows stay
 *   visible: `buildLedgerModel` drops non-operational targets, so they are
 *   recovered from the raw snapshot by key and classified as `disabled`.
 * - A site-hour budget block is only claimed when `ledger.siteProbeUsage` is
 *   present AND covers every due row's site. Otherwise the `budget` state stays
 *   empty and the gates metric is `—` (unknown, never 0). First-probe
 *   `siteUsage` is never used for this.
 * - Every `state.count` equals `itemsFor[node.id][state.id].length`.
 */
function buildSingleCanvasModel(
  ledger: ProbeFlowLedger,
  keySources: KeySources | null = null,
  options: CanvasModelOptions = {},
): CanvasModel {
  const generatedAt = typeof ledger?.generatedAt === 'string' ? ledger.generatedAt : '';
  const at = resolveSnapshotMs(ledger, options.at);
  const ctx = buildFormatContext(at, options.timeZone, options.locale);
  const base = buildLedgerModel(ledger, keySources);
  const tokens = buildTokenIndex(keySources);
  const siteHourBudget = canvasSiteProbeBudget(ledger);

  // Active-probe site budget usage. Absent / incomplete -> unknown, never 0.
  const rawUsage = (ledger as CanvasLedger).siteProbeUsage;
  const usageAvailable = Array.isArray(rawUsage);
  const usageBySite = new Map<number, number>();
  if (usageAvailable) {
    for (const row of rawUsage as readonly CanvasSiteProbeUsageRow[]) {
      if (!row || typeof row.siteId !== 'number' || !Number.isFinite(row.siteId)) continue;
      const hourUsed = finiteNumber(row.hourUsed);
      if (hourUsed === null) continue;
      usageBySite.set(row.siteId, Math.max(0, hourUsed));
    }
  }

  // Enabled active evidence comes from the shared ledger model (operational chain
  // already applied). Disabled active probes are the raw rows it filtered out.
  const records: EvidenceRecord[] = [];
  for (const target of base.targets) {
    if (target.phase !== 'active') continue;
    records.push(enabledEvidence(base, target, at, ctx));
  }
  for (const probe of ledger.probes ?? []) {
    if (probe.owner === 'first') continue;
    const key = targetKey(probe.tokenId, probe.model, probe.protocol);
    if (base.targetByKey.has(key)) continue;
    records.push(disabledEvidence(probe, tokens));
  }

  // Budget can only be asserted when the active-probe usage is present and every
  // due row's site has a usage row. A partial snapshot is treated as unknown.
  const dueRecords = records.filter((record) => isDueStage(record.stage));
  const budgetKnown =
    usageAvailable && dueRecords.every((record) => record.siteId !== null && usageBySite.has(record.siteId));
  if (budgetKnown) {
    for (const record of dueRecords) {
      const used = usageBySite.get(record.siteId as number) ?? 0;
      record.budget = used >= siteHourBudget ? 'full' : 'open';
    }
  }
  for (const record of records) record.item.meta = evidenceMeta(record, budgetKnown);
  records.sort(compareEvidence);

  const entryBuckets: BucketMap = {};
  const queueBuckets: BucketMap = {};
  const gateBuckets: BucketMap = {};
  const nextBuckets: BucketMap = {};
  for (const record of records) {
    pushItem(entryBuckets, entryStateOf(record.stage), record.item);
    pushItem(queueBuckets, queueStateOf(record), record.item);
    pushItem(gateBuckets, gateStateOf(record, budgetKnown), record.item);
    pushItem(nextBuckets, record.stage, record.item);
  }

  const eventRecords = executionEvents(ledger, at, ctx, tokens, probeSiteNameByToken(ledger));
  const executeBuckets: BucketMap = {};
  for (const record of eventRecords) pushItem(executeBuckets, record.state, record.item);

  // --- entry ---------------------------------------------------------------
  const entry = resolveStates(ENTRY_STATES, entryBuckets, false);
  const readyCount = countOf(entryBuckets, 'ready');
  const disabledCount = countOf(entryBuckets, 'disabled');
  const entryBackoffCount = countOf(entryBuckets, 'account_backoff');
  const entryNode: CanvasNode = {
    id: 'entry',
    num: '01',
    name: 'Entry check',
    eyebrow: 'Every Key passes first',
    tone: 'good',
    metric: formatCount(readyCount),
    metricUnit: 'ready',
    headline:
      `${formatCount(readyCount)} ready${SEP}${formatCount(disabledCount)} disabled` +
      (entryBackoffCount > 0 ? `${SEP}${formatCount(entryBackoffCount)} account backoff` : ''),
    caption:
      'Site, account and Key are enabled and probe plus auto-probe are on; the account is not in backoff.',
    states: entry.states,
    rowKind: 'evidence',
    defaultState: pickDefault(entry.states, ['ready', 'disabled', 'account_backoff', 'other']),
  };

  // --- queue ---------------------------------------------------------------
  const queue = resolveStates(QUEUE_STATES, queueBuckets, true);
  const p0Count = countOf(queueBuckets, 'p0');
  const p1Count = countOf(queueBuckets, 'p1');
  const p2Count = countOf(queueBuckets, 'p2');
  const queueNode: CanvasNode = {
    id: 'queue',
    num: '02',
    name: 'Route queue',
    eyebrow: 'One pick per Key per round',
    tone: 'accent',
    metric: formatCount(p0Count + p1Count + p2Count),
    metricUnit: 'queued',
    headline: `P0 ${formatCount(p0Count)}${SEP}P1 ${formatCount(p1Count)}${SEP}P2 ${formatCount(p2Count)}`,
    caption:
      'Manual first, then P0 health recheck, then recovery; when a Key has healthy evidence, recovery gets at most 1 of every 4 slots.',
    states: queue.states,
    rowKind: 'evidence',
    defaultState: pickDefault(queue.states, ['p0', 'p1', 'p2', 'waiting', 'idle', 'off', 'other']),
  };

  // --- gates ---------------------------------------------------------------
  const gatesResolved = resolveStates(
    [
      {
        id: 'budget',
        label: 'Site hour budget full',
        tone: 'danger',
        description: budgetKnown
          ? `A due recheck or recovery should run, but the site ${siteHourBudget}-per-hour budget is used up.`
          : 'Active-probe site hour budget usage is not in this snapshot; this is unknown, not 0.',
      },
      {
        id: 'pass',
        label: 'Ready to dispatch',
        tone: 'good',
        description: budgetKnown
          ? 'Due and not held by site budget or backoff; waiting to be selected next round.'
          : 'Due and not held by account or site backoff; site hour budget is not counted because its usage is unknown.',
      },
      {
        id: 'account',
        label: 'Account backoff',
        tone: 'danger',
        description: 'Account-level backoff has not ended; the whole account waits.',
      },
      {
        id: 'site_gate',
        label: 'Site short backoff',
        tone: 'warning',
        description: 'The site just had a transport failure; all models and Keys share a 1-minute short backoff.',
      },
      {
        id: 'waiting',
        label: 'Waiting window',
        tone: 'muted',
        description: 'Failed / retry rows are still backing off, or real traffic just renewed them.',
      },
      {
        id: 'idle',
        label: 'Not due yet',
        tone: 'good',
        description: 'Evidence is still valid and the review window has not arrived.',
      },
      {
        id: 'off',
        label: 'Out of scheduling',
        tone: 'muted',
        description: 'Entry conditions are not met.',
      },
    ],
    gateBuckets,
    true,
  );
  const budgetCount = countOf(gateBuckets, 'budget');
  const knownGateTone: CanvasTone = budgetCount > 0 ? 'danger' : 'good';
  const gateNode: CanvasNode = {
    id: 'gates',
    num: '03',
    name: 'Shared gates',
    eyebrow: 'Shared by site / account / Key',
    tone: budgetKnown ? knownGateTone : 'muted',
    metric: budgetKnown ? formatCount(budgetCount) : DASH,
    metricUnit: budgetKnown ? 'blocked by budget' : 'budget usage unknown',
    headline: budgetKnown
      ? `budget blocks ${formatCount(budgetCount)}` +
        (fullSites(usageBySite, siteHourBudget) > 0
          ? `${SEP}${formatCount(fullSites(usageBySite, siteHourBudget))} sites at cap`
          : '')
      : 'budget blocks unknown (no active-probe site usage in snapshot)',
    caption: budgetKnown
      ? 'Site short backoff, site hour budget, account backoff and Key concurrency slots are shared; manual triggers cannot skip short backoff.'
      : 'Active-probe site hour budget usage is not in this snapshot, so budget blocks are unknown (not 0). Site short backoff, account backoff and real-traffic windows are judged from the snapshot.',
    states: gatesResolved.states,
    rowKind: 'evidence',
    defaultState: pickDefault(gatesResolved.states, [
      'budget',
      'pass',
      'account',
      'site_gate',
      'waiting',
      'idle',
      'off',
      'other',
    ], 'pass'),
  };

  // --- execute -------------------------------------------------------------
  const execute = resolveStates(EXECUTE_STATES, executeBuckets, true);
  const eventPassed = countOf(executeBuckets, 'passed');
  const eventFailed = countOf(executeBuckets, 'failed');
  const eventRetry = countOf(executeBuckets, 'retry');
  const executeNode: CanvasNode = {
    id: 'execute',
    num: '04',
    name: 'Execute probes',
    eyebrow: 'Real requests \u00b7 last hour',
    tone: 'good',
    metric: formatCount(eventRecords.length),
    metricUnit: 'executions',
    headline: `${formatCount(eventPassed)} passed${SEP}${formatCount(eventFailed)} failed${SEP}${formatCount(eventRetry)} retry`,
    caption:
      'Active probes run at most 3 at a time; the first-probe queue for new Keys is separate and not counted here.',
    states: execute.states,
    rowKind: 'event',
    defaultState: pickDefault(execute.states, ['passed', 'failed', 'retry', 'other']),
  };

  // --- next ----------------------------------------------------------------
  const next = resolveStates(NEXT_STATES, nextBuckets, true);
  const healthyCount = countOf(nextBuckets, 'healthy');
  const reviewDueCount = countOf(nextBuckets, 'review_due');
  const expiredCount = countOf(nextBuckets, 'expired');
  const recoveryDueCount = countOf(nextBuckets, 'recovery_due');
  const recoveryWaitingCount = countOf(nextBuckets, 'recovery_waiting');
  const trafficFreshCount = countOf(nextBuckets, 'traffic_fresh');
  const nextDueCount = reviewDueCount + expiredCount + recoveryDueCount;
  const nextWaitingCount = recoveryWaitingCount + trafficFreshCount;
  const nextNode: CanvasNode = {
    id: 'next',
    num: '05',
    name: 'Next round',
    eyebrow: 'Release slot \u00b7 back to entry',
    tone: 'accent',
    metric: formatCount(healthyCount + reviewDueCount),
    metricUnit: 'still valid',
    headline: `healthy ${formatCount(healthyCount)}${SEP}due ${formatCount(nextDueCount)}${SEP}waiting ${formatCount(nextWaitingCount)}`,
    caption:
      'Write the result and scheduling decision, release the Key probe slot, then re-judge from entry; the evidence pool state is where this round lands.',
    states: next.states,
    rowKind: 'evidence',
    defaultState: pickDefault(next.states, [
      'expired',
      'review_due',
      'recovery_due',
      'recovery_waiting',
      'healthy',
      'traffic_fresh',
      'account_backoff',
      'site_gate',
      'disabled',
      'other',
    ]),
  };

  return {
    generatedAt,
    timeZone: ctx.timeZone,
    total: records.length,
    nodes: [entryNode, queueNode, gateNode, executeNode, nextNode],
    itemsFor: {
      entry: entry.items,
      queue: queue.items,
      gates: gatesResolved.items,
      execute: execute.items,
      next: next.items,
    },
  };
}

interface FlowScope {
  id: string;
  siteId: number;
  accountId: number;
  siteName: string;
  accountName: string;
  tokenIds: Set<number>;
}

function scopeIdOf(probe: ProbeFlowLedger['probes'][number], tokens: Map<number, TokenDisplay>): string | null {
  const token = tokens.get(probe.tokenId);
  const siteId = typeof probe.siteId === 'number' ? probe.siteId : token?.siteId;
  const accountId = typeof probe.accountId === 'number' ? probe.accountId : token?.accountId;
  if (typeof siteId !== 'number' || typeof accountId !== 'number') return null;
  return `${siteId}:${accountId}`;
}

function collectFlowScopes(
  ledger: ProbeFlowLedger,
  tokens: Map<number, TokenDisplay>,
): FlowScope[] {
  const scopes = new Map<string, FlowScope>();
  for (const probe of ledger.probes ?? []) {
    if (probe.owner === 'first') continue;
    const id = scopeIdOf(probe, tokens);
    if (!id) continue;
    const token = tokens.get(probe.tokenId);
    const siteId = typeof probe.siteId === 'number' ? probe.siteId : token?.siteId;
    const accountId = typeof probe.accountId === 'number' ? probe.accountId : token?.accountId;
    if (typeof siteId !== 'number' || typeof accountId !== 'number') continue;
    let scope = scopes.get(id);
    if (!scope) {
      scope = {
        id,
        siteId,
        accountId,
        siteName: probe.siteName || token?.siteName || `#${siteId}`,
        accountName: probe.accountName || token?.accountName || `#${accountId}`,
        tokenIds: new Set<number>(),
      };
      scopes.set(id, scope);
    }
    if (typeof probe.tokenId === 'number') scope.tokenIds.add(probe.tokenId);
    if (probe.siteName) scope.siteName = probe.siteName;
    if (probe.accountName) scope.accountName = probe.accountName;
  }
  // Events belong to an account, not to one probe path: include every Key of the
  // account so the flow's execute stage sees that account's real events even when
  // some Keys have no active evidence row in this snapshot.
  for (const [tokenId, token] of tokens) {
    const scope = scopes.get(`${token.siteId}:${token.accountId}`);
    if (scope) scope.tokenIds.add(tokenId);
  }
  return [...scopes.values()];
}

function scopeLedger(
  ledger: ProbeFlowLedger,
  scope: FlowScope,
  tokens: Map<number, TokenDisplay>,
): ProbeFlowLedger {
  return {
    ...ledger,
    probes: (ledger.probes ?? []).filter(
      (probe) => probe.owner !== 'first' && scopeIdOf(probe, tokens) === scope.id,
    ),
    recentEvents: (ledger.recentEvents ?? []).filter((event) =>
      scope.tokenIds.has(event.tokenId),
    ),
    traffic: (ledger.traffic ?? []).filter((row) => scope.tokenIds.has(row.tokenId)),
  };
}

function collectSiteBudgets(
  ledger: ProbeFlowLedger,
  scopes: readonly FlowScope[],
): CanvasSiteBudget[] {
  const hourBudget = canvasSiteProbeBudget(ledger);
  const usage = new Map<number, number>();
  const raw = (ledger as CanvasLedger).siteProbeUsage;
  if (Array.isArray(raw)) {
    for (const row of raw as readonly CanvasSiteProbeUsageRow[]) {
      if (!row || typeof row.siteId !== 'number' || !Number.isFinite(row.siteId)) continue;
      const hourUsed = finiteNumber(row.hourUsed);
      if (hourUsed !== null) usage.set(row.siteId, Math.max(0, hourUsed));
    }
  }
  const names = new Map<number, string>();
  for (const scope of scopes) {
    if (!names.has(scope.siteId)) names.set(scope.siteId, scope.siteName);
  }
  return [...names.entries()].map(([siteId, siteName]) => {
    const hourUsed = usage.has(siteId) ? usage.get(siteId) ?? null : null;
    return {
      siteId,
      siteName,
      hourUsed,
      hourBudget,
      full: hourUsed === null ? null : hourUsed >= hourBudget,
    };
  });
}

/**
 * FR-UI-044: split one account's active-probe snapshot into model-level flows.
 *
 * A flow is one routing model name under this account and aggregates every
 * upstream Key × protocol evidence row that carries that model, so its five
 * stage counts add up to the account lane's counts. Models that only have an
 * active execution in the last hour still get a lane (zero evidence rows but a
 * real execution count) so node 04 never loses rows the account lane counted.
 * First-probe rows/events stay out exactly like the account canvas.
 */
function collectModelFlows(
  scopedLedger: ProbeFlowLedger,
  scope: FlowScope,
  at: number,
  keySources: KeySources | null,
  options: CanvasModelOptions,
): CanvasModelFlow[] {
  const protocolsByModel = new Map<string, Set<string>>();
  const tokensByModel = new Map<string, Set<number>>();
  const register = (model: string, protocol: string, tokenId: number): void => {
    let protocols = protocolsByModel.get(model);
    if (!protocols) {
      protocols = new Set<string>();
      protocolsByModel.set(model, protocols);
    }
    if (protocol) protocols.add(protocol);
    let tokenIds = tokensByModel.get(model);
    if (!tokenIds) {
      tokenIds = new Set<number>();
      tokensByModel.set(model, tokenIds);
    }
    if (typeof tokenId === 'number' && Number.isFinite(tokenId)) tokenIds.add(tokenId);
  };

  for (const probe of scopedLedger.probes ?? []) {
    if (probe.owner === 'first') continue;
    register(probe.model, probe.protocol, probe.tokenId);
  }
  // Only executions that the account lane's node 04 can actually count create a
  // model lane; stale or future events must not add empty ghost flows.
  for (const event of scopedLedger.recentEvents ?? []) {
    if (event.tier === 'first') continue;
    const eventMs = parseMs(event.at);
    if (!Number.isFinite(eventMs) || eventMs < at - HOUR_MS || eventMs > at) continue;
    register(event.model, event.protocol, event.tokenId);
  }

  const flows: CanvasModelFlow[] = [...protocolsByModel.keys()].map((model) => {
    const modelLedger: ProbeFlowLedger = {
      ...scopedLedger,
      probes: (scopedLedger.probes ?? []).filter(
        (probe) => probe.owner !== 'first' && probe.model === model,
      ),
      recentEvents: (scopedLedger.recentEvents ?? []).filter((event) => event.model === model),
      traffic: (scopedLedger.traffic ?? []).filter((row) => row.model === model),
    };
    const derived = buildSingleCanvasModel(modelLedger, keySources, options);
    const executeNode = derived.nodes.find((node) => node.id === 'execute');
    const recentExecutions =
      executeNode?.states.reduce((sum, state) => sum + state.count, 0) ?? 0;
    return {
      id: `${scope.id}:model:${encodeURIComponent(model)}`,
      siteId: scope.siteId,
      accountId: scope.accountId,
      siteName: scope.siteName,
      accountName: scope.accountName,
      model,
      protocols: [...(protocolsByModel.get(model) ?? [])].sort(),
      tokenCount: tokensByModel.get(model)?.size ?? 0,
      recentExecutions,
      total: derived.total,
      nodes: derived.nodes,
      itemsFor: derived.itemsFor,
    };
  });
  flows.sort(
    (a, b) =>
      b.total - a.total ||
      b.recentExecutions - a.recentExecutions ||
      (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
  );
  return flows;
}

/**
 * FR-UI-044: raw active execution records of one account slice, sorted in real
 * time order. The pipeline view animates these real events along the shared line;
 * the same last-hour window and first-tier exclusion as node 04 apply here.
 */
function collectExecutionEvents(ledger: ProbeFlowLedger, at: number): CanvasExecutionEvent[] {
  const events: CanvasExecutionEvent[] = [];
  for (const event of ledger.recentEvents ?? []) {
    if (event.tier === 'first') continue;
    const atMs = parseMs(event.at);
    if (!Number.isFinite(atMs) || atMs < at - HOUR_MS || atMs > at) continue;
    events.push({
      id: event.id,
      tokenId: event.tokenId,
      model: event.model,
      protocol: event.protocol,
      status: event.status,
      at: event.at,
      atMs,
    });
  }
  events.sort((a, b) => a.atMs - b.atMs || a.id - b.id);
  return events;
}

/**
 * FR-UI-042: the page-level model keeps the aggregate process for compatibility,
 * and adds one independent flow per real `(site, account)` pair. Each flow is
 * derived by the same pure classifier on a tightly scoped slice of the ledger,
 * so its nodes/items never leak evidence from another account.
 *
 * FR-UI-044: every account flow also carries `modelFlows`, derived by the same
 * classifier on the account slice narrowed to one model; account totals stay the
 * sum of their model flows.
 */
export function buildCanvasModel(
  ledger: ProbeFlowLedger,
  keySources: KeySources | null = null,
  options: CanvasModelOptions = {},
): CanvasModel {
  const model = buildSingleCanvasModel(ledger, keySources, options);
  const tokens = buildTokenIndex(keySources);
  const scopes = collectFlowScopes(ledger, tokens);
  const at = resolveSnapshotMs(ledger, options.at);
  const flows: CanvasFlow[] = scopes
    .map((scope) => {
      const scopedLedger = scopeLedger(ledger, scope, tokens);
      const scoped = buildSingleCanvasModel(scopedLedger, keySources, options);
      return {
        id: scope.id,
        siteId: scope.siteId,
        accountId: scope.accountId,
        siteName: scope.siteName,
        accountName: scope.accountName,
        total: scoped.total,
        nodes: scoped.nodes,
        itemsFor: scoped.itemsFor,
        modelFlows: collectModelFlows(scopedLedger, scope, at, keySources, options),
        executions: collectExecutionEvents(scopedLedger, at),
      };
    })
    .filter((flow) => flow.total > 0)
    .sort((a, b) => b.total - a.total || a.siteId - b.siteId || a.accountId - b.accountId);
  model.flows = flows;
  model.siteBudgets = collectSiteBudgets(ledger, scopes);
  return model;
}

function fullSites(usageBySite: Map<number, number>, hourBudget: number): number {
  let count = 0;
  for (const used of usageBySite.values()) {
    if (used >= hourBudget) count += 1;
  }
  return count;
}

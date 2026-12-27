// FR-UI-030: pure derivation model for the "模型探测 · 因果台账" page (原探测运行, option 04).
//
// The confirmed mockup (mockups/probe-observatory/source/option-04) derives every
// count, stage, reason, traffic window and manual-trigger simulation from one
// snapshot. This module carries those rules as plain functions so the page, the
// URL state and `node --test` all share the same facts.
//
// It deliberately imports types only: Node's type stripping removes the import so
// `web/tests/probe-ledger-model.test.ts` can load this file without a bundler.
// Every user-visible string lives in the `probeLedger` locale namespace; this file
// returns stable codes plus interpolation params, never display copy.

import type {
  KeySources,
  ProbeBudgetSnapshot,
  ProbeFlowLedger,
  ProbeFlowLedgerAccountBackoff,
  ProbeFlowLedgerEvent,
  ProbeFlowLedgerFirstQueueRow,
  ProbeFlowLedgerGate,
  ProbeFlowLedgerPolicyTarget,
  ProbeFlowLedgerSiteUsage,
  ProbeFlowLedgerTokenConfigValues,
  ProbeFlowLedgerTrafficRow,
  ProbeSettings,
} from '../../api/types';

export const LEDGER_PHASES = ['all', 'first', 'active'] as const;
export type LedgerPhaseFilter = (typeof LEDGER_PHASES)[number];
export type LedgerPhase = 'first' | 'active';

export const LEDGER_ISSUES = [
  'all',
  'attention',
  'first-pending',
  'first-retry',
  'first-rate',
  'active-blocked',
  'traffic',
  'backoff',
] as const;
export type LedgerIssue = (typeof LEDGER_ISSUES)[number];

export const LEDGER_SORTS = ['urgency', 'next', 'source'] as const;
export type LedgerSort = (typeof LEDGER_SORTS)[number];

/** Query-string keys owned by this page (FR-UI-004 / FR-UI-030 深链). */
export const LEDGER_URL_KEYS = ['target', 'phase', 'issue', 'q', 'sort', 'page'] as const;

/** Every per-target event list comes from the backend's "latest 3 per pair" query. */
export const LEDGER_EVENTS_PER_TARGET = 3;

export type LedgerTone = 'blue' | 'amber' | 'red' | 'violet' | 'green' | 'muted';

export type LedgerReasonCode =
  | 'disabled'
  | 'first-queued'
  | 'first-expired'
  | 'first-rate'
  | 'first-next'
  | 'first-exhausted'
  | 'first-backoff'
  | 'first-retry-ready'
  | 'first-ended'
  | 'traffic'
  | 'review-due'
  | 'traffic-upcoming'
  | 'review-wait'
  | 'backoff'
  | 'gate'
  | 'budget-account'
  | 'budget-reserved'
  | 'budget-rate'
  | 'backoff-row'
  | 'retry-paused'
  | 'queued-check'
  | 'policy-class-disabled'
  | 'policy-coverage'
  | 'policy-recovery';

export interface LedgerReason {
  code: LedgerReasonCode;
  tone: LedgerTone;
  /** ISO instant the current wait ends at (countdown source), when there is one. */
  until: string | null;
  /** Interpolation values for the `reason.*` locale entries. */
  params: Record<string, string | number>;
}

export type LedgerStageCode =
  | 'disabled'
  | 'first-pending'
  | 'first-retry'
  | 'first-ended'
  | 'review-due'
  | 'active-passed'
  | 'active-retry'
  | 'active-account'
  | 'active-model'
  | 'active-failed'
  | 'active-pending';

export interface LedgerStage {
  code: LedgerStageCode;
  tone: LedgerTone;
}

export interface LedgerTokenInfo {
  id: number;
  name: string;
  enabled: boolean;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  siteEnabled: boolean;
  accountEnabled: boolean;
}

export interface LedgerTarget {
  /** Stable identity shared by table rows, the inspector and the URL `target` param. */
  key: string;
  tokenId: number;
  model: string;
  protocol: string;
  owner: 'first' | 'active';
  phase: LedgerPhase;
  status: string;
  testedAt: string | null;
  validUntil: string | null;
  dueAt: string | null;
  nextAt: string | null;
  errorCode: string | null;
  failureClass: string | null;
  httpStatus: number | null;
  failCount: number | null;
  /** FR-POOL-052: persisted stagger offset (seconds); null when an old snapshot omits it. */
  staggerOffsetSeconds: number | null;
  /** FR-POOL-053: automatic retry paused after the longest wait; waits for manual/real success. */
  autoRetryPaused: boolean;
  queue: ProbeFlowLedgerFirstQueueRow | null;
  token: LedgerTokenInfo | null;
  siteId: number | null;
  accountId: number | null;
  siteName: string | null;
  accountName: string | null;
  tokenName: string | null;
  /** FR-POOL-048/049 policy observation row; absent for older snapshots. */
  policy: ProbeFlowLedgerPolicyTarget | null;
}

export interface TrafficWindow {
  tokenId: number;
  model: string;
  protocol: string;
  lastSuccessAt: string;
  lastSuccessMs: number;
  /** Window end = lastSuccessAt + settings.trafficDelayMinutes. */
  until: string;
  untilMs: number;
}

export interface TrafficUpcoming extends TrafficWindow {
  /** The target's natural next dispatch time, which falls inside the window. */
  dueAt: string;
  dueMs: number;
  delayMs: number;
}

export interface LedgerDecisionGroup {
  reason: string;
  count: number;
}

export interface LedgerModel {
  generatedAt: string;
  settings: ProbeSettings;
  targets: LedgerTarget[];
  targetByKey: Map<string, LedgerTarget>;
  eventsByKey: Map<string, ProbeFlowLedgerEvent[]>;
  tokenConfigs: Map<number, ProbeFlowLedgerTokenConfigValues>;
  traffic: ProbeFlowLedgerTrafficRow[];
  accountBackoffs: ProbeFlowLedgerAccountBackoff[];
  gates: ProbeFlowLedgerGate[];
  siteUsage: Map<number, ProbeFlowLedgerSiteUsage>;
  siteProbeUsage: Map<number, ProbeFlowLedgerSiteUsage>;
  probeBudget: ProbeBudgetSnapshot | null;
  decisions: LedgerDecisionGroup[];
}

export interface LedgerRow {
  target: LedgerTarget;
  why: LedgerReason;
  stage: LedgerStage;
  /** Open window that matches the same (tokenId, model, protocol) on a failed/retry row. */
  traffic: TrafficWindow | null;
  upcoming: TrafficUpcoming | null;
  workDue: boolean;
  trafficHit: boolean;
  operational: boolean;
}

export interface LedgerFilter {
  phase: LedgerPhaseFilter;
  issue: LedgerIssue;
  query: string;
  sort: LedgerSort;
}

export interface LedgerStripStats {
  total: number;
  first: number;
  active: number;
  firstPending: number;
  firstRetry: number;
  activeBlocked: number;
  blockedAccount: number;
  blockedModel: number;
  blockedTransport: number;
  trafficRecords: number;
  trafficHits: number;
  decisionsTotal: number;
  topDecision: LedgerDecisionGroup | null;
  topDecisionShare: number;
}

export type LedgerSimulation =
  | {
      state: 'blocked';
      code: 'disabled' | 'first' | 'backoff' | 'gate';
      until: string | null;
      reason: string | null;
    }
  | {
      state: 'ok';
      variant: 'traffic' | 'traffic-upcoming' | 'traffic-window' | 'none';
      status: string;
    };

export interface LedgerUrlState {
  phase: LedgerPhaseFilter;
  issue: LedgerIssue;
  sort: LedgerSort;
  page: number;
  query: string;
  target: string | null;
}

export interface LedgerSelection {
  selectedKey: string | null;
  page: number;
}

function finiteNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseMs(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function nullable(value: string | null | undefined): string | null {
  return value === null || value === undefined || value === '' ? null : value;
}

/** Stable target identity: `tokenId|model|protocol` (same shape as the mock deep link). */
export function targetKey(tokenId: number, model: string, protocol: string): string {
  return `${tokenId}|${model}|${protocol}`;
}

/**
 * FR-UI-030 / FR-POOL-038: the local enable chain the scheduler checks before a
 * target can ever be probed. A disabled site, account or upstream Key, a
 * config.enabled/autoProbe switch that is off, or a Key missing from key-sources
 * makes the target non-operational.
 */
function tokenIsOperational(
  token: LedgerTokenInfo | null,
  config: ProbeFlowLedgerTokenConfigValues | undefined,
): boolean {
  if (!token) return false;
  return (
    token.enabled === true &&
    token.siteEnabled === true &&
    token.accountEnabled === true &&
    config?.enabled !== false &&
    config?.autoProbe !== false
  );
}

/** Build the read model from the ledger snapshot + key sources (names and enabled flags). */
export function buildLedgerModel(
  ledger: ProbeFlowLedger,
  keySources: KeySources | null | undefined,
): LedgerModel {
  const tokenInfo = new Map<number, LedgerTokenInfo>();
  for (const site of keySources?.sites ?? []) {
    for (const account of site.accounts ?? []) {
      for (const token of account.tokens ?? []) {
        tokenInfo.set(token.id, {
          id: token.id,
          name: token.name,
          enabled: token.enabled,
          siteId: site.id,
          siteName: site.name,
          accountId: account.id,
          accountName: account.name,
          siteEnabled: site.enabled,
          accountEnabled: account.enabled,
        });
      }
    }
  }

  const queueByKey = new Map<string, ProbeFlowLedgerFirstQueueRow>();
  for (const row of ledger.firstQueue ?? []) {
    queueByKey.set(targetKey(row.tokenId, row.model, row.protocol), row);
  }

  const eventsByKey = new Map<string, ProbeFlowLedgerEvent[]>();
  for (const event of ledger.recentEvents ?? []) {
    const key = targetKey(event.tokenId, event.model, event.protocol);
    const list = eventsByKey.get(key) ?? [];
    list.push(event);
    eventsByKey.set(key, list);
  }
  for (const [key, list] of eventsByKey) {
    list.sort((a, b) => {
      const diff = (parseMs(b.at) || 0) - (parseMs(a.at) || 0);
      return diff !== 0 ? diff : b.id - a.id;
    });
    if (list.length > LEDGER_EVENTS_PER_TARGET) {
      eventsByKey.set(key, list.slice(0, LEDGER_EVENTS_PER_TARGET));
    }
  }

  const tokenConfigs = new Map<number, ProbeFlowLedgerTokenConfigValues>();
  for (const row of ledger.tokenConfigs ?? []) {
    tokenConfigs.set(row.tokenId, row.config ?? {});
  }

  const policyByKey = new Map<string, ProbeFlowLedgerPolicyTarget>();
  for (const row of ledger.policyTargets ?? []) {
    if (!row || typeof row.tokenId !== 'number') continue;
    policyByKey.set(targetKey(row.tokenId, row.model, row.protocol), row);
  }

  const siteUsage = new Map<number, ProbeFlowLedgerSiteUsage>();
  for (const row of ledger.siteUsage ?? []) siteUsage.set(row.siteId, row);
  const siteProbeUsage = new Map<number, ProbeFlowLedgerSiteUsage>();
  for (const row of ledger.siteProbeUsage ?? []) {
    if (row && typeof row.siteId === 'number' && Number.isFinite(row.siteId)) {
      siteProbeUsage.set(row.siteId, row);
    }
  }
  const probeBudget =
    ledger.probeBudget &&
    Array.isArray(ledger.probeBudget.accounts) &&
    Array.isArray(ledger.probeBudget.entries)
      ? ledger.probeBudget
      : null;

  const decisions = new Map<string, number>();
  for (const row of ledger.decisions24h ?? []) {
    const reason = row.reason || '';
    decisions.set(reason, (decisions.get(reason) ?? 0) + Math.max(0, finiteNumber(row.count)));
  }

  const allTargets: LedgerTarget[] = (ledger.probes ?? []).map((probe) => {
    const key = targetKey(probe.tokenId, probe.model, probe.protocol);
    const token = tokenInfo.get(probe.tokenId) ?? null;
    const owner: LedgerPhase = probe.owner === 'first' ? 'first' : 'active';
    return {
      key,
      tokenId: probe.tokenId,
      model: probe.model,
      protocol: probe.protocol,
      owner,
      phase: owner,
      status: probe.status,
      testedAt: nullable(probe.testedAt),
      validUntil: nullable(probe.validUntil),
      dueAt: nullable(probe.dueAt),
      nextAt: nullable(probe.nextAt),
      errorCode: nullable(probe.errorCode),
      failureClass: nullable(probe.failureClass),
      httpStatus: typeof probe.httpStatus === 'number' ? probe.httpStatus : null,
      failCount: typeof probe.failCount === 'number' ? probe.failCount : null,
      staggerOffsetSeconds:
        typeof probe.staggerOffsetSeconds === 'number' &&
        Number.isFinite(probe.staggerOffsetSeconds) &&
        probe.staggerOffsetSeconds >= 0
          ? probe.staggerOffsetSeconds
          : null,
      autoRetryPaused: probe.autoRetryPaused === true,
      queue: queueByKey.get(key) ?? null,
      token,
      siteId: token?.siteId ?? (typeof probe.siteId === 'number' ? probe.siteId : null),
      accountId: token?.accountId ?? (typeof probe.accountId === 'number' ? probe.accountId : null),
      siteName: token?.siteName ?? nullable(probe.siteName),
      accountName: token?.accountName ?? nullable(probe.accountName),
      tokenName: token?.name ?? nullable(probe.tokenName),
      policy: policyByKey.get(key) ?? null,
    };
  });

  // FR-UI-030: 停用目标（站点/账号/Key 任一停用，或模型池 enabled/autoProbe 关闭）不进入
  // 模型探测列表，也不参与概览计数与状态筛选；既有证据仍留在库里，重新启用后下一轮快照恢复展示。
  const targets = allTargets.filter((target) =>
    tokenIsOperational(target.token, tokenConfigs.get(target.tokenId)),
  );

  const targetByKey = new Map<string, LedgerTarget>();
  for (const target of targets) targetByKey.set(target.key, target);

  return {
    generatedAt: ledger.generatedAt,
    settings: ledger.settings,
    targets,
    targetByKey,
    eventsByKey,
    tokenConfigs,
    traffic: ledger.traffic ?? [],
    accountBackoffs: ledger.accountBackoffs ?? [],
    gates: ledger.gates ?? [],
    siteUsage,
    siteProbeUsage,
    probeBudget,
    decisions: [...decisions.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => (b.count - a.count) || a.reason.localeCompare(b.reason)),
  };
}

export function firstMaxAttempts(model: LedgerModel): number {
  const value = finiteNumber(model.settings?.firstMaxAttempts);
  return value > 0 ? Math.floor(value) : 0;
}

/**
 * FR-UI-030 / FR-POOL-038: a target only participates when the local chain is on:
 * site enabled + account enabled + token enabled + model-pool config enabled/autoProbe.
 * A target missing from key-sources cannot be verified as enabled and stays disabled.
 */
export function isTokenOperational(model: LedgerModel, target: LedgerTarget): boolean {
  return tokenIsOperational(target.token, model.tokenConfigs.get(target.tokenId));
}

export interface FirstSiteRate {
  siteId: number | null;
  minuteUsed: number;
  hourUsed: number;
  minuteLimit: number;
  hourLimit: number;
  minuteFull: boolean;
  hourFull: boolean;
  anyFull: boolean;
}

/** First-probe has its own site read budget (settings.firstSiteRate* + siteUsage). */
export function firstSiteRate(model: LedgerModel, target: LedgerTarget): FirstSiteRate {
  const siteId = target.token?.siteId ?? target.siteId;
  const usage = siteId === null ? undefined : model.siteUsage.get(siteId);
  const minuteUsed = Math.max(0, finiteNumber(usage?.minuteUsed));
  const hourUsed = Math.max(0, finiteNumber(usage?.hourUsed));
  const minuteLimit = finiteNumber(model.settings?.firstSiteRatePerMinute);
  const hourLimit = finiteNumber(model.settings?.firstSiteRatePerHour);
  const minuteFull = minuteLimit > 0 && minuteUsed >= minuteLimit;
  const hourFull = hourLimit > 0 && hourUsed >= hourLimit;
  return {
    siteId: siteId ?? null,
    minuteUsed,
    hourUsed,
    minuteLimit,
    hourLimit,
    minuteFull,
    hourFull,
    anyFull: minuteFull || hourFull,
  };
}

/**
 * FR-POOL-050/056: first probes only use the legacy firstSiteRate* limits when
 * the account budget is explicitly off. Missing accountBudget (old snapshot) or
 * the default `enabled=true` means v2, where the account budget / first-probe
 * reserve / lending replaces the shared first-probe site rate.
 */
function firstLegacySiteRateActive(model: LedgerModel): boolean {
  return model.settings?.accountBudget?.enabled === false;
}

function firstLegacySiteRateReason(model: LedgerModel, target: LedgerTarget): LedgerReason | null {
  if (!firstLegacySiteRateActive(model)) return null;
  const rate = firstSiteRate(model, target);
  if (!rate.anyFull) return null;
  return {
    code: 'first-rate',
    tone: 'amber',
    until: null,
    params: rate.hourFull
      ? { window: 'hour', used: rate.hourUsed, limit: rate.hourLimit }
      : { window: 'minute', used: rate.minuteUsed, limit: rate.minuteLimit },
  };
}

/**
 * FR-POOL-050/051/056 / GAP-72: explain a first-probe row held by the v2
 * account budget instead of falling through to "wait for the next scan".
 *
 * This mirrors the reservation decision in persistence.ReserveProbeBudget:
 * explicit site caps first, then the account's own first-probe fit (usedOwn +
 * due reserve), then a same-site lender's hourly/minute lendable budget.
 * Missing budget observation is unknown: never claim a block in that case.
 */
function firstBudgetReason(model: LedgerModel, target: LedgerTarget): LedgerReason | null {
  if (model.settings?.accountBudget?.enabled === false) return null;
  const budget = model.probeBudget;
  if (!budget) return null;
  const accountId = target.token?.accountId ?? target.accountId;
  const siteId = target.token?.siteId ?? target.siteId;
  if (accountId === null || siteId === null) return null;
  const account = budget.accounts.find((row) => row.accountId === accountId);
  if (!account) return null;
  const policy = model.settings?.accountBudget;
  const siteMinuteCap = finiteNumber(policy?.siteCapPerMinute);
  const siteHourCap = finiteNumber(policy?.siteCapPerHour);
  const explicitSiteCap = siteMinuteCap > 0 || siteHourCap > 0;
  if (explicitSiteCap) {
    const usage = model.siteProbeUsage.get(siteId);
    if (!usage) return null;
    const siteMinuteUsed = finiteNumber(usage.minuteUsed);
    const siteHourUsed = finiteNumber(usage.hourUsed);
    if (
      (siteMinuteCap > 0 && siteMinuteUsed + 1 > siteMinuteCap) ||
      (siteHourCap > 0 && siteHourUsed + 1 > siteHourCap)
    ) {
      return { code: 'budget-rate', tone: 'amber', until: null, params: {} };
    }
  }
  const baseMinute = finiteNumber(account.baseMinute);
  const baseHour = finiteNumber(account.baseHour);
  if (!(baseMinute > 0) || !(baseHour > 0)) return null;
  const usedOwnMinute = finiteNumber(account.usedOwnMinute);
  const usedOwnHour = finiteNumber(account.usedOwnHour);
  const dueReservedMinute = finiteNumber(account.reservedMinute);
  const dueReservedHour = finiteNumber(account.reservedHour);
  const ownFits =
    usedOwnMinute + dueReservedMinute < baseMinute &&
    usedOwnHour + dueReservedHour < baseHour;
  if (ownFits) return null;
  if (policy?.lendingEnabled !== false) {
    const lenderAvailable = budget.accounts.some(
      (row) =>
        row.accountId !== accountId &&
        row.siteId === siteId &&
        finiteNumber(row.lendableMinute) > 0 &&
        finiteNumber(row.lendableHour) > 0,
    );
    if (lenderAvailable) return null;
  }
  const exhausted = usedOwnMinute >= baseMinute || usedOwnHour >= baseHour;
  return exhausted
    ? { code: 'budget-account', tone: 'amber', until: null, params: {} }
    : { code: 'budget-reserved', tone: 'amber', until: null, params: {} };
}

/**
 * FR-POOL-054/056: v2 first probes share the account-level backoff and sites
 * gate with active probes; only traffic delay stays active-probe-only.
 */
function firstSharedGateReason(model: LedgerModel, target: LedgerTarget, at: number): LedgerReason | null {
  const accountId = target.token?.accountId ?? target.accountId;
  const siteId = target.token?.siteId ?? target.siteId;
  const backoff = accountBackoffFor(model, accountId, at);
  if (backoff) {
    return {
      code: 'backoff',
      tone: 'red',
      until: backoff.nextAt,
      params: { reason: backoff.reason || '' },
    };
  }
  const gate = gateFor(model, siteId, at);
  if (gate) {
    return { code: 'gate', tone: 'amber', until: gate.nextAt, params: {} };
  }
  return null;
}

/** Only an unexpired account backoff counts; expired rows are history, not a gate. */
export function accountBackoffFor(
  model: LedgerModel,
  accountId: number | null | undefined,
  at: number,
): ProbeFlowLedgerAccountBackoff | null {
  if (accountId === null || accountId === undefined) return null;
  let best: ProbeFlowLedgerAccountBackoff | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const row of model.accountBackoffs) {
    if (row.accountId !== accountId) continue;
    const ms = parseMs(row.nextAt);
    if (Number.isFinite(ms) && ms > at && ms > bestMs) {
      best = row;
      bestMs = ms;
    }
  }
  return best;
}

/** Only an unexpired gate for this site's origin counts; `site:<id>` is the origin shape. */
export function gateFor(
  model: LedgerModel,
  siteId: number | null | undefined,
  at: number,
): ProbeFlowLedgerGate | null {
  if (siteId === null || siteId === undefined) return null;
  const origin = `site:${siteId}`;
  let best: ProbeFlowLedgerGate | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const row of model.gates) {
    if (row.origin !== origin) continue;
    const ms = parseMs(row.nextAt);
    if (Number.isFinite(ms) && ms > at && ms > bestMs) {
      best = row;
      bestMs = ms;
    }
  }
  return best;
}

/**
 * FR-POOL-039 v2: real successful traffic only postpones a failed/retry row and
 * must match the same (Key, model, call protocol). Other protocols or models do
 * not inherit this success. `trafficDelayMinutes=0` switches the delay off;
 * expired windows (until <= now) do not count. Whether the target is the right
 * kind of row (failed/retry, never first/passed) is enforced by `trafficForTarget`.
 */
export function trafficWindowFor(
  model: LedgerModel,
  tokenId: number,
  modelName: string,
  protocol: string,
  at: number,
): TrafficWindow | null {
  const policy =
    model.targets.find((item) => item.tokenId === tokenId && item.model === modelName && item.protocol === protocol)
      ?.policy ??
    model.targets.find((item) => item.tokenId === tokenId && item.model === modelName)?.policy;
  const targetClass = targetModelClassOfModel(modelName, policy);
  const delay = trafficDelayMinutesFor(model, targetClass);
  const delayMinutes = delay;
  if (delayMinutes <= 0) return null;
  let best: ProbeFlowLedgerTrafficRow | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const row of model.traffic) {
    if (row.tokenId !== tokenId || row.model !== modelName || row.protocol !== protocol) continue;
    const ms = parseMs(row.lastSuccessAt);
    if (Number.isFinite(ms) && ms > bestMs) {
      best = row;
      bestMs = ms;
    }
  }
  if (!best) return null;
  const untilMs = bestMs + delayMinutes * 60_000;
  if (untilMs <= at) return null;
  return {
    tokenId: best.tokenId,
    model: best.model,
    protocol: best.protocol,
    lastSuccessAt: best.lastSuccessAt,
    lastSuccessMs: bestMs,
    until: new Date(untilMs).toISOString(),
    untilMs,
  };
}

/**
 * Convenience wrapper for a target: traffic delay only applies to active rows
 * that previously failed and wait for a retry, and only when the same Key,
 * model and call protocol has a recent real success. Passed rows are renewed by
 * real traffic, never postponed/skipped by the failure-retry window.
 */
export function trafficForTarget(
  model: LedgerModel,
  target: LedgerTarget,
  at: number,
): TrafficWindow | null {
  if (target.phase !== 'active') return null;
  if (target.status !== 'failed' && target.status !== 'retry') return null;
  // Paused retries wait for a manual/real-success wake-up; they are not merely
  // postponed by the traffic window (TouchTraffic clears the pause on success).
  if (target.autoRetryPaused) return null;
  return trafficWindowFor(model, target.tokenId, target.model, target.protocol, at);
}

function modelLooksImage(modelName: string): boolean {
  return /(image|imagen|dall-e|banana|flux|midjourney|sora)/i.test(modelName);
}

function targetModelClassOfModel(modelName: string, policy: ProbeFlowLedgerPolicyTarget | null | undefined): 'text' | 'image' {
  if (policy?.class === 'image' || policy?.class === 'text') return policy.class;
  return modelLooksImage(modelName) ? 'image' : 'text';
}

function trafficDelayMinutesFor(model: LedgerModel, targetClass: 'text' | 'image'): number {
  if (targetClass === 'image') {
    const imagePolicy = model.settings?.imagePolicy;
    if (imagePolicy && typeof imagePolicy.trafficDelayMinutes === 'number') {
      return Math.max(0, finiteNumber(imagePolicy.trafficDelayMinutes));
    }
  }
  return Math.max(0, finiteNumber(model.settings?.trafficDelayMinutes));
}

function validityHoursFor(model: LedgerModel, target: LedgerTarget): number {
  // FR-POOL-047: active probe validity is a global queue parameter. Old snapshots
  // without the field keep the per-Key config so historical fixtures still work.
  if (targetModelClassOfModel(target.model, target.policy) === 'image') {
    const imageValidity = finiteNumber(model.settings?.imagePolicy?.validityHours);
    if (imageValidity > 0) return imageValidity;
  }
  const global = finiteNumber(model.settings?.activeValidityHours);
  if (global > 0) return global;
  const configured = finiteNumber(model.tokenConfigs.get(target.tokenId)?.probeValidityHours);
  return configured > 0 ? configured : 24;
}

/**
 * FR-POOL-052: stagger is on by default (v2) and off only when explicitly set to
 * false (or when a legacy snapshot carries the old shape; missing = v2 default).
 */
export function staggerEnabledFor(model: LedgerModel): boolean {
  return model.settings?.scheduling?.staggerEnabled !== false;
}

/**
 * A passed active row is due for review:
 * - stagger on (v2 default): only when its own dueAt is reached/missing; the old
 *   "remaining validity < validity/6" trigger must not pull rows in earlier than
 *   the staggered dueAt (off is allowed to run close to the end of the window).
 * - stagger off (legacy): dueAt reached/missing, or the row carries a positive
 *   stagger offset and is past `validUntil - validity/3`, or remaining validity
 *   is below validity/6.
 */
export function activePassedDue(model: LedgerModel, target: LedgerTarget, at: number): boolean {
  if (target.status !== 'passed') return false;
  if (!target.dueAt) return true;
  const dueMs = parseMs(target.dueAt);
  if (!Number.isFinite(dueMs) || dueMs <= at) return true;
  if (staggerEnabledFor(model)) return false;
  const window = validityHoursFor(model, target) * 3_600_000;
  const validMs = target.validUntil ? parseMs(target.validUntil) : Number.NaN;
  if (
    target.staggerOffsetSeconds !== null &&
    target.staggerOffsetSeconds > 0 &&
    Number.isFinite(validMs) &&
    window > 0 &&
    validMs - window / 3 <= at
  ) {
    return true;
  }
  if (target.validUntil) {
    if (Number.isFinite(validMs) && validMs - at < window / 6) return true;
  }
  return false;
}

/** Is the active row's natural work due? First-probe rows are never active work. */
export function isWorkDue(model: LedgerModel, target: LedgerTarget, at: number): boolean {
  if (target.phase === 'first') return false;
  if (target.status === 'failed' || target.status === 'retry') {
    if (!target.nextAt) return true;
    return parseMs(target.nextAt) <= at;
  }
  if (target.status === 'passed') return activePassedDue(model, target, at);
  return false;
}

/**
 * Traffic delay only applies when the active row is already due. If its natural
 * nextAt falls inside a currently open window, the dispatch will be postponed to
 * the window end when it comes due — "即将被流量顺延", not blocked right now.
 */
export function trafficUpcoming(
  model: LedgerModel,
  target: LedgerTarget,
  at: number,
): TrafficUpcoming | null {
  // Only failed/retry rows can be postponed; a due renewal is never held back.
  if (target.phase !== 'active' || target.status === 'passed' || isWorkDue(model, target, at)) return null;
  const traffic = trafficForTarget(model, target, at);
  if (!traffic) return null;
  const rawDue = target.status === 'passed' ? target.dueAt || target.nextAt : target.nextAt;
  if (!rawDue) return null;
  const dueMs = parseMs(rawDue);
  if (!Number.isFinite(dueMs)) return null;
  if (!(dueMs > at && dueMs < traffic.untilMs)) return null;
  return {
    ...traffic,
    dueAt: new Date(dueMs).toISOString(),
    dueMs,
    delayMs: traffic.untilMs - dueMs,
  };
}

function upcomingReason(upcoming: TrafficUpcoming, delayMinutes: number): LedgerReason {
  return {
    code: 'traffic-upcoming',
    tone: 'violet',
    until: upcoming.until,
    params: {
      dueAt: upcoming.dueAt,
      untilAt: upcoming.until,
      seconds: Math.max(1, Math.round(upcoming.delayMs / 1000)),
      minutes: delayMinutes,
    },
  };
}

/**
 * "Why not probed yet" for one target. The precedence mirrors the scheduler:
 * first queue = enabled → queue row → TTL / exhausted → account backoff → site
 * gate → legacy firstSiteRate* (only accountBudget.enabled=false) → next scan or
 * retry-ready; active = enabled → passed (review due → upcoming → wait; never
 * traffic-delayed) / failed-retry (traffic → account backoff → site gate → upcoming
 * → row backoff → queued check).
 */
export function whyOf(model: LedgerModel, target: LedgerTarget, at: number): LedgerReason {
  if (target.phase === 'first') {
    const queue = target.queue;
    if (!isTokenOperational(model, target)) {
      return { code: 'disabled', tone: 'muted', until: null, params: {} };
    }
    if (policyReasonCode(target.policy?.policyBlockReason) === 'policy-class-disabled') {
      return { code: 'policy-class-disabled', tone: 'muted', until: null, params: {} };
    }
    if (!queue) {
      return { code: 'first-queued', tone: 'muted', until: null, params: {} };
    }
    const expiresMs = parseMs(queue.expiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= at) {
      return { code: 'first-expired', tone: 'red', until: null, params: {} };
    }
    const maxAttempts = firstMaxAttempts(model);
    if (queue.status === 'pending') {
      const shared = firstSharedGateReason(model, target, at);
      if (shared) return shared;
      const rate = firstLegacySiteRateReason(model, target);
      if (rate) return rate;
      const nextMs = parseMs(queue.nextAt);
      if (!Number.isFinite(nextMs) || nextMs <= at) {
        const budget = firstBudgetReason(model, target);
        if (budget) return budget;
      }
      return {
        code: 'first-next',
        tone: 'blue',
        until: null,
        params: { interval: finiteNumber(model.settings?.firstIntervalSeconds) },
      };
    }
    if (queue.status === 'failed') {
      const attempts = finiteNumber(queue.attempts);
      if (maxAttempts > 0 && attempts >= maxAttempts) {
        return { code: 'first-exhausted', tone: 'muted', until: null, params: { max: maxAttempts } };
      }
      const untilMs = parseMs(queue.nextAt);
      if (Number.isFinite(untilMs) && untilMs > at) {
        return {
          code: 'first-backoff',
          tone: 'amber',
          until: queue.nextAt,
          params: { minutes: finiteNumber(model.settings?.firstRetryDelayMinutes) },
        };
      }
      const shared = firstSharedGateReason(model, target, at);
      if (shared) return shared;
      const rate = firstLegacySiteRateReason(model, target);
      if (rate) return rate;
      const budget = firstBudgetReason(model, target);
      if (budget) return budget;
      return { code: 'first-retry-ready', tone: 'blue', until: null, params: {} };
    }
    return { code: 'first-ended', tone: 'muted', until: null, params: {} };
  }

  if (!isTokenOperational(model, target)) {
    return { code: 'disabled', tone: 'muted', until: null, params: {} };
  }
  const dueNow = isWorkDue(model, target, at);
  if (policyReasonCode(target.policy?.policyBlockReason) === 'policy-class-disabled') {
    return { code: 'policy-class-disabled', tone: 'muted', until: null, params: {} };
  }
  if (dueNow && target.policy?.policyBlockReason) {
    const policyCode = policyReasonCode(target.policy.policyBlockReason);
    if (policyCode) {
      return {
        code: policyCode,
        tone: 'amber',
        until: null,
        params: {},
      };
    }
  }
  // FR-POOL-053: a row paused after the longest retry wait is no longer waiting
  // for an ordinary backoff window; it waits for a manual success or a real
  // success on the same target (which clears auto_retry_paused). Checked before
  // traffic/off gates so the reason column says "paused", not "backoff".
  if (target.status !== 'passed' && target.autoRetryPaused) {
    return { code: 'retry-paused', tone: 'amber', until: null, params: {} };
  }

  const accountId = target.token?.accountId ?? target.accountId;
  const siteId = target.token?.siteId ?? target.siteId;
  const backoff = accountBackoffFor(model, accountId, at);
  const gate = gateFor(model, siteId, at);
  const delayMinutes = trafficDelayMinutesFor(model, targetModelClassOfModel(target.model, target.policy));
  const traffic = dueNow ? trafficForTarget(model, target, at) : null;
  const upcoming = trafficUpcoming(model, target, at);

  if (target.status === 'passed') {
    if (activePassedDue(model, target, at)) {
      return { code: 'review-due', tone: 'blue', until: null, params: {} };
    }
    if (upcoming) return upcomingReason(upcoming, delayMinutes);
    return { code: 'review-wait', tone: 'green', until: target.nextAt, params: {} };
  }

  if (traffic) {
    return { code: 'traffic', tone: 'violet', until: traffic.until, params: { minutes: delayMinutes } };
  }
  if (backoff) {
    return {
      code: 'backoff',
      tone: 'red',
      until: backoff.nextAt,
      params: { reason: backoff.reason || '' },
    };
  }
  if (gate) {
    return { code: 'gate', tone: 'amber', until: gate.nextAt, params: {} };
  }
  if (upcoming) return upcomingReason(upcoming, delayMinutes);
  if (target.nextAt && parseMs(target.nextAt) > at) {
    return {
      code: 'backoff-row',
      tone: 'amber',
      until: target.nextAt,
      params: { failureClass: target.failureClass || 'none' },
    };
  }
  return { code: 'queued-check', tone: 'blue', until: null, params: {} };
}

/**
 * Map a backend FR-POOL-048/049 policy block to the ledger's read-only reason code.
 * v2 keeps `textHot` as display-only classification, so `text_traffic_hot` is
 * deliberately not a blocking reason even if an older snapshot still reports it.
 */
export function policyReasonCode(reason: string | null | undefined): LedgerReasonCode | null {
  switch (reason) {
    case 'model_class_disabled':
      return 'policy-class-disabled';
    case 'coverage_saturated':
      return 'policy-coverage';
    case 'recovery_exhausted':
      return 'policy-recovery';
    default:
      return null;
  }
}

/** Result-column stage chip. Disabled wins over every evidence/queue state. */
export function stageOf(model: LedgerModel, target: LedgerTarget, at: number): LedgerStage {
  if (!isTokenOperational(model, target)) return { code: 'disabled', tone: 'muted' };
  if (target.phase === 'first') {
    if (target.queue?.status === 'pending') return { code: 'first-pending', tone: 'blue' };
    if (target.queue?.status === 'failed') return { code: 'first-retry', tone: 'amber' };
    return { code: 'first-ended', tone: 'muted' };
  }
  if (target.status === 'passed') {
    return activePassedDue(model, target, at)
      ? { code: 'review-due', tone: 'green' }
      : { code: 'active-passed', tone: 'green' };
  }
  if (target.status === 'retry') return { code: 'active-retry', tone: 'amber' };
  if (target.status === 'failed' && target.failureClass === 'account') {
    return { code: 'active-account', tone: 'red' };
  }
  if (target.status === 'failed' && target.failureClass === 'model') {
    return { code: 'active-model', tone: 'red' };
  }
  if (target.status === 'failed') return { code: 'active-failed', tone: 'red' };
  return { code: 'active-pending', tone: 'muted' };
}

/** Search covers model, protocol, Key name, site and account (never credentials). */
export function searchHaystack(target: LedgerTarget): string {
  return [target.model, target.protocol, target.tokenName, target.siteName, target.accountName]
    .filter((part): part is string => !!part)
    .join(' ')
    .toLowerCase();
}

const URGENCY_ORDER: Partial<Record<LedgerReasonCode, number>> = {
  traffic: 0,
  'traffic-upcoming': 1,
  backoff: 2,
  'retry-paused': 2.5,
  gate: 3,
  'budget-rate': 3.5,
  'budget-account': 3.6,
  'budget-reserved': 3.7,
  'first-rate': 4,
  'backoff-row': 5,
  'first-backoff': 6,
  'first-retry-ready': 7,
  'review-due': 8,
  'queued-check': 9,
  'first-next': 10,
  'review-wait': 11,
  'first-ended': 12,
  disabled: 13,
  'policy-class-disabled': 14,
  'policy-coverage': 15,
  'policy-recovery': 16,
};

export function urgencyOf(code: LedgerReasonCode): number {
  return URGENCY_ORDER[code] ?? 20;
}

/** Time the row's next action/state change is waiting for (0 when none). */
export function nextActionMs(target: LedgerTarget, why: LedgerReason): number {
  const raw = why.until || target.queue?.nextAt || target.nextAt;
  const ms = parseMs(raw);
  return Number.isFinite(ms) ? ms : 0;
}

const NORMAL_CODES: ReadonlySet<LedgerReasonCode> = new Set([
  'first-next',
  'first-ended',
  'review-wait',
  'review-due',
  'policy-class-disabled',
  'policy-coverage',
  'policy-recovery',
]);

/** Status chip membership — the exact mockup issue definitions. */
export function passesIssue(row: LedgerRow, issue: LedgerIssue): boolean {
  const target = row.target;
  switch (issue) {
    case 'all':
      return true;
    case 'attention':
      return !NORMAL_CODES.has(row.why.code) && row.why.code !== 'disabled';
    case 'first-pending':
      return target.phase === 'first' && target.queue?.status === 'pending';
    case 'first-retry':
      return target.phase === 'first' && target.queue?.status === 'failed';
    case 'first-rate':
      return row.why.code === 'first-rate';
    case 'active-blocked':
      return (
        target.phase === 'active' &&
        row.operational &&
        (target.status === 'failed' || target.status === 'retry')
      );
    case 'traffic':
      return target.phase === 'active' && row.trafficHit;
    case 'backoff':
      return row.why.code === 'backoff';
    default:
      return true;
  }
}

/** Derive why/stage/traffic once at `at` for every probe target. */
export function buildLedgerRows(model: LedgerModel, at: number): LedgerRow[] {
  return model.targets.map((target) => {
    const why = whyOf(model, target, at);
    const traffic = trafficForTarget(model, target, at);
    return {
      target,
      why,
      stage: stageOf(model, target, at),
      traffic,
      upcoming: trafficUpcoming(model, target, at),
      workDue: isWorkDue(model, target, at),
      trafficHit: target.phase === 'active' && traffic !== null,
      operational: isTokenOperational(model, target),
    };
  });
}

function compareRows(a: LedgerRow, b: LedgerRow, sort: LedgerSort): number {
  const aNext = nextActionMs(a.target, a.why) || Number.MAX_SAFE_INTEGER;
  const bNext = nextActionMs(b.target, b.why) || Number.MAX_SAFE_INTEGER;
  if (sort === 'next') {
    if (aNext !== bNext) return aNext - bNext;
  } else if (sort === 'source') {
    const sa = `${a.target.siteName ?? ''}${a.target.tokenName ?? ''}${a.target.model}`;
    const sb = `${b.target.siteName ?? ''}${b.target.tokenName ?? ''}${b.target.model}`;
    const cmp = sa.localeCompare(sb, 'zh-CN');
    if (cmp !== 0) return cmp;
  } else {
    const urgency = urgencyOf(a.why.code) - urgencyOf(b.why.code);
    if (urgency !== 0) return urgency;
  }
  if (aNext !== bNext) return aNext - bNext;
  const byModel = a.target.model.localeCompare(b.target.model);
  return byModel !== 0 ? byModel : a.target.protocol.localeCompare(b.target.protocol);
}

/** Filter + sort the ledger for the current phase/issue/search/sort controls. */
export function filterLedgerRows(rows: LedgerRow[], filter: LedgerFilter): LedgerRow[] {
  const query = filter.query.trim().toLowerCase();
  return rows
    .filter(
      (row) =>
        (filter.phase === 'all' || row.target.phase === filter.phase) &&
        (!query || searchHaystack(row.target).includes(query)) &&
        passesIssue(row, filter.issue),
    )
    .sort((a, b) => compareRows(a, b, filter.sort));
}

/** Issue chip counters: phase + search applied, issue filter ignored. */
export function countIssues(baseRows: LedgerRow[]): Record<LedgerIssue, number> {
  const counts = {} as Record<LedgerIssue, number>;
  for (const issue of LEDGER_ISSUES) {
    counts[issue] = baseRows.reduce((total, row) => total + (passesIssue(row, issue) ? 1 : 0), 0);
  }
  return counts;
}

/** Six-cell overview strip, derived from the same rows as the table. */
export function stripStats(model: LedgerModel, rows: LedgerRow[]): LedgerStripStats {
  const firstRows = rows.filter((row) => row.target.phase === 'first');
  const activeRows = rows.filter((row) => row.target.phase === 'active');
  const firstPendingRows = firstRows.filter((row) => row.target.queue?.status === 'pending');
  const activeBlockedRows = activeRows.filter(
    (row) => row.operational && (row.target.status === 'failed' || row.target.status === 'retry'),
  );
  const decisionsTotal = model.decisions.reduce((total, item) => total + item.count, 0);
  const topDecision = model.decisions[0] ?? null;
  return {
    total: rows.length,
    first: firstRows.length,
    active: activeRows.length,
    firstPending: firstPendingRows.length,
    firstRetry: firstRows.filter((row) => row.target.queue?.status === 'failed').length,
    activeBlocked: activeBlockedRows.length,
    blockedAccount: activeBlockedRows.filter((row) => row.target.failureClass === 'account').length,
    blockedModel: activeBlockedRows.filter((row) => row.target.failureClass === 'model').length,
    blockedTransport: activeBlockedRows.filter(
      (row) => row.target.failureClass === 'transport' || row.target.status === 'retry',
    ).length,
    trafficRecords: model.traffic.length,
    trafficHits: activeRows.filter((row) => row.trafficHit).length,
    decisionsTotal,
    topDecision,
    topDecisionShare: topDecision && decisionsTotal > 0 ? topDecision.count / decisionsTotal : 0,
  };
}

/**
 * Read-only "what if manual trigger now" — mirrors the scheduler's manual branch:
 * manual bypasses nextAt and the real-traffic delay for owner=active, but cannot
 * bypass local disabled flags, account backoff or an unexpired site gate; first-probe
 * targets cannot switch to manual at all.
 */
export function simulationFor(model: LedgerModel, target: LedgerTarget, at: number): LedgerSimulation {
  if (!isTokenOperational(model, target)) {
    return { state: 'blocked', code: 'disabled', until: null, reason: null };
  }
  if (target.phase === 'first') {
    return { state: 'blocked', code: 'first', until: null, reason: null };
  }
  const accountId = target.token?.accountId ?? target.accountId;
  const siteId = target.token?.siteId ?? target.siteId;
  const backoff = accountBackoffFor(model, accountId, at);
  if (backoff) {
    return { state: 'blocked', code: 'backoff', until: backoff.nextAt, reason: backoff.reason || null };
  }
  const gate = gateFor(model, siteId, at);
  if (gate) {
    return { state: 'blocked', code: 'gate', until: gate.nextAt, reason: null };
  }
  const traffic = trafficForTarget(model, target, at);
  let variant: 'traffic' | 'traffic-upcoming' | 'traffic-window' | 'none' = 'none';
  if (traffic) {
    const why = whyOf(model, target, at);
    if (why.code === 'traffic') variant = 'traffic';
    else if (why.code === 'traffic-upcoming') variant = 'traffic-upcoming';
    else variant = 'traffic-window';
  }
  return { state: 'ok', variant, status: target.status };
}

/**
 * Keep the selected row valid after filters/page size/data changes and move the
 * page to wherever the selected target lives (mockup: 目标切换到对应页).
 */
export function resolveSelection(
  rows: LedgerRow[],
  selectedKey: string | null,
  page: number,
  pageSize: number,
): LedgerSelection {
  const size = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  let currentPage = Math.min(Math.max(1, Math.floor(finiteNumber(page, 1))), totalPages);
  let key = selectedKey && rows.some((row) => row.target.key === selectedKey) ? selectedKey : null;
  if (!key) {
    const candidate = rows[(currentPage - 1) * size];
    key = candidate ? candidate.target.key : null;
  }
  const index = key ? rows.findIndex((row) => row.target.key === key) : -1;
  if (index >= 0) currentPage = Math.floor(index / size) + 1;
  return { selectedKey: key, page: currentPage };
}

/** Height-driven page size: 1440x1000 → 10, 1366x768 & 1280x800 → 6, 830–949 → 8. */
export function ledgerPageSizeForHeight(height: number): number {
  return height >= 950 ? 10 : height >= 830 ? 8 : 6;
}

/**
 * Parse deep-link state from a query string. Unknown/out-of-range values fall back
 * to the defaults instead of throwing, so a shared link always opens the page.
 */
export function parseLedgerUrlState(search: string): LedgerUrlState {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    params = new URLSearchParams();
  }
  const phaseRaw = params.get('phase') ?? '';
  const issueRaw = params.get('issue') ?? '';
  const sortRaw = params.get('sort') ?? '';
  const pageRaw = Number(params.get('page') ?? '1');
  return {
    phase: (LEDGER_PHASES as readonly string[]).includes(phaseRaw)
      ? (phaseRaw as LedgerPhaseFilter)
      : 'all',
    issue: (LEDGER_ISSUES as readonly string[]).includes(issueRaw)
      ? (issueRaw as LedgerIssue)
      : 'all',
    sort: (LEDGER_SORTS as readonly string[]).includes(sortRaw) ? (sortRaw as LedgerSort) : 'urgency',
    page: Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1,
    query: params.get('q') ?? '',
    target: params.get('target') || null,
  };
}

/** Serialize only non-default filter values plus the always-present phase/target. */
export function ledgerUrlSearch(state: LedgerUrlState): URLSearchParams {
  const params = new URLSearchParams();
  params.set('phase', state.phase);
  const query = state.query.trim();
  if (query) params.set('q', query);
  if (state.issue !== 'all') params.set('issue', state.issue);
  if (state.sort !== 'urgency') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  if (state.target) params.set('target', state.target);
  return params;
}

/** Event list for one target, newest first, capped at the backend's per-pair limit. */
export function eventsForTarget(model: LedgerModel, key: string): ProbeFlowLedgerEvent[] {
  return model.eventsByKey.get(key) ?? [];
}

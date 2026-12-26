// FR-UI-043 / FR-POOL-047: pure what-if projection for the two probe queues.
// It only reads one local probe-flow ledger snapshot plus a draft ProbeSettings;
// it never writes, never fetches, and never uses the browser clock.
//
// The projection deliberately stays explainable:
//   - queue membership, due/expired/exhausted and waits come from the snapshot's
//     stored timestamps/attempts and the draft rule values that the worker applies
//     to existing rows (enabled, max attempts, rates, daily limit, validity, traffic);
//   - throughput is a bounded estimate from configured concurrency, scan cadence,
//     timeout and the number of keys that really have runnable work in the snapshot.

import type { KeySources, ProbeFlowLedger, ProbeSettings } from '../../api/types.ts';
import {
  accountBackoffFor,
  buildLedgerModel,
  gateFor,
  isWorkDue,
  trafficForTarget,
} from '../probe-ledger/probe-ledger-model.ts';
import type { LedgerModel, LedgerTarget } from '../probe-ledger/probe-ledger-model.ts';

/** Defaults mirrored from internal/domain/probe_settings.go for partial/old payloads. */
export const PROBE_SETTING_DEFAULTS: ProbeSettings = {
  trafficDelayMinutes: 10,
  activeEnabled: true,
  activeIntervalSeconds: 15,
  activeConcurrency: 3,
  activeTimeoutSeconds: 45,
  activeSiteRatePerMinute: 2,
  activeSiteRatePerHour: 30,
  activeValidityHours: 24,
  imagePolicy: {
    enabled: true,
    validityHours: 168,
    firstValidityHours: 168,
    trafficDelayMinutes: 10,
    maxRecoveryAttempts: 3,
    coverageK: 1,
  },
  textHot: {
    enabled: false,
    min24hSuccess: 20,
    min7dSuccess: 100,
    freshHours: 6,
  },
  firstEnabled: true,
  firstIntervalSeconds: 2,
  firstConcurrency: 2,
  firstTimeoutSeconds: 45,
  firstSiteRatePerMinute: 4,
  firstSiteRatePerHour: 60,
  firstKeyDailyLimit: 0,
  firstQueueTtlHours: 24,
  firstMaxAttempts: 3,
  firstRetryDelayMinutes: 10,
  firstMaxOutputTokens: 32,
  firstValidityHours: 24,
  accountBudget: {
    enabled: true,
    perMinute: 4,
    perHour: 60,
    siteCapPerMinute: 0,
    siteCapPerHour: 0,
    lendingEnabled: true,
    reserveWindowMinutes: 60,
    firstReservePercent: 10,
  },
  scheduling: {
    staggerEnabled: true,
    revisitSafetyMinutes: 120,
    lookaheadHours: 6,
    adaptiveRetryEnabled: true,
    priorityRecentUseDays: 7,
    firstOnboardingBatch: 1,
    priorityTargets: '',
  },
};

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Fill missing fields from defaults while preserving real zero/false values. */
export function normalizeProbeSettings(input?: Partial<ProbeSettings> | null): ProbeSettings {
  const d = PROBE_SETTING_DEFAULTS;
  const raw = input ?? {};
  return {
    trafficDelayMinutes: numberOr(raw.trafficDelayMinutes, d.trafficDelayMinutes),
    activeEnabled: boolOr(raw.activeEnabled, d.activeEnabled),
    activeIntervalSeconds: numberOr(raw.activeIntervalSeconds, d.activeIntervalSeconds),
    activeConcurrency: numberOr(raw.activeConcurrency, d.activeConcurrency),
    activeTimeoutSeconds: numberOr(raw.activeTimeoutSeconds, d.activeTimeoutSeconds),
    activeSiteRatePerMinute: numberOr(raw.activeSiteRatePerMinute, d.activeSiteRatePerMinute),
    activeSiteRatePerHour: numberOr(raw.activeSiteRatePerHour, d.activeSiteRatePerHour),
    activeValidityHours: numberOr(raw.activeValidityHours, d.activeValidityHours),
    imagePolicy: {
      enabled: boolOr(raw.imagePolicy?.enabled, d.imagePolicy.enabled),
      validityHours: numberOr(raw.imagePolicy?.validityHours, d.imagePolicy.validityHours),
      firstValidityHours: numberOr(raw.imagePolicy?.firstValidityHours, d.imagePolicy.firstValidityHours),
      trafficDelayMinutes: numberOr(raw.imagePolicy?.trafficDelayMinutes, d.imagePolicy.trafficDelayMinutes),
      maxRecoveryAttempts: numberOr(raw.imagePolicy?.maxRecoveryAttempts, d.imagePolicy.maxRecoveryAttempts),
      coverageK: numberOr(raw.imagePolicy?.coverageK, d.imagePolicy.coverageK),
    },
    textHot: {
      enabled: boolOr(raw.textHot?.enabled, d.textHot.enabled),
      min24hSuccess: numberOr(raw.textHot?.min24hSuccess, d.textHot.min24hSuccess),
      min7dSuccess: numberOr(raw.textHot?.min7dSuccess, d.textHot.min7dSuccess),
      freshHours: numberOr(raw.textHot?.freshHours, d.textHot.freshHours),
    },
    firstEnabled: boolOr(raw.firstEnabled, d.firstEnabled),
    firstIntervalSeconds: numberOr(raw.firstIntervalSeconds, d.firstIntervalSeconds),
    firstConcurrency: numberOr(raw.firstConcurrency, d.firstConcurrency),
    firstTimeoutSeconds: numberOr(raw.firstTimeoutSeconds, d.firstTimeoutSeconds),
    firstSiteRatePerMinute: numberOr(raw.firstSiteRatePerMinute, d.firstSiteRatePerMinute),
    firstSiteRatePerHour: numberOr(raw.firstSiteRatePerHour, d.firstSiteRatePerHour),
    firstKeyDailyLimit: numberOr(raw.firstKeyDailyLimit, d.firstKeyDailyLimit),
    firstQueueTtlHours: numberOr(raw.firstQueueTtlHours, d.firstQueueTtlHours),
    firstMaxAttempts: numberOr(raw.firstMaxAttempts, d.firstMaxAttempts),
    firstRetryDelayMinutes: numberOr(raw.firstRetryDelayMinutes, d.firstRetryDelayMinutes),
    firstMaxOutputTokens: numberOr(raw.firstMaxOutputTokens, d.firstMaxOutputTokens),
    firstValidityHours: numberOr(raw.firstValidityHours, d.firstValidityHours),
    // FR-POOL-050/051: old snapshots may lack the whole nested policy; fill the
    // documented defaults without turning a real false/0 into the default.
    accountBudget: {
      enabled: boolOr(raw.accountBudget?.enabled, d.accountBudget.enabled),
      perMinute: numberOr(raw.accountBudget?.perMinute, d.accountBudget.perMinute),
      perHour: numberOr(raw.accountBudget?.perHour, d.accountBudget.perHour),
      siteCapPerMinute: numberOr(raw.accountBudget?.siteCapPerMinute, d.accountBudget.siteCapPerMinute),
      siteCapPerHour: numberOr(raw.accountBudget?.siteCapPerHour, d.accountBudget.siteCapPerHour),
      lendingEnabled: boolOr(raw.accountBudget?.lendingEnabled, d.accountBudget.lendingEnabled),
      reserveWindowMinutes: numberOr(raw.accountBudget?.reserveWindowMinutes, d.accountBudget.reserveWindowMinutes),
      firstReservePercent: numberOr(raw.accountBudget?.firstReservePercent, d.accountBudget.firstReservePercent),
    },
    // FR-POOL-052/053: stagger/adaptive retry policy defaults.
    scheduling: {
      staggerEnabled: boolOr(raw.scheduling?.staggerEnabled, d.scheduling.staggerEnabled),
      revisitSafetyMinutes: numberOr(raw.scheduling?.revisitSafetyMinutes, d.scheduling.revisitSafetyMinutes),
      lookaheadHours: numberOr(raw.scheduling?.lookaheadHours, d.scheduling.lookaheadHours),
      adaptiveRetryEnabled: boolOr(raw.scheduling?.adaptiveRetryEnabled, d.scheduling.adaptiveRetryEnabled),
      priorityRecentUseDays: numberOr(raw.scheduling?.priorityRecentUseDays, d.scheduling.priorityRecentUseDays),
      firstOnboardingBatch: numberOr(raw.scheduling?.firstOnboardingBatch, d.scheduling.firstOnboardingBatch),
      priorityTargets:
        typeof raw.scheduling?.priorityTargets === 'string'
          ? raw.scheduling.priorityTargets
          : d.scheduling.priorityTargets,
    },
  };
}

/** Overlay only real numbers/booleans from a live form draft onto a saved baseline. */
export function mergeProbeDraft(
  base: Partial<ProbeSettings> | null | undefined,
  draft: Partial<ProbeSettings> | null | undefined,
): ProbeSettings {
  const merged = normalizeProbeSettings(base);
  if (!draft) return merged;
  const target = merged as unknown as Record<string, unknown>;
  const overlay = (dst: Record<string, unknown>, src: Record<string, unknown>) => {
    for (const key of Object.keys(dst)) {
      const value = src[key];
      if (typeof value === 'boolean' && typeof dst[key] === 'boolean') {
        dst[key] = value;
      } else if (typeof value === 'number' && Number.isFinite(value) && typeof dst[key] === 'number') {
        dst[key] = value;
      } else if (typeof value === 'string' && typeof dst[key] === 'string') {
        dst[key] = value;
      } else if (
        value && typeof value === 'object' && !Array.isArray(value) &&
        dst[key] && typeof dst[key] === 'object' && !Array.isArray(dst[key])
      ) {
        overlay(dst[key] as Record<string, unknown>, value as Record<string, unknown>);
      }
    }
  };
  overlay(target, draft as unknown as Record<string, unknown>);
  return merged;
}

export const PRIORITY_TARGETS_MAX_LINES = 100;
export const PRIORITY_TARGETS_MAX_LINE_LENGTH = 512;

export type PriorityTargetsIssueCode = 'tooManyLines' | 'lineTooLong' | 'badFormat';

export interface PriorityTargetsIssue {
  code: PriorityTargetsIssueCode;
  /** 1-based physical line number for per-line problems. */
  line?: number;
  /** Number of non-empty lines seen so far. */
  count?: number;
}

export interface PriorityTargetsValidation {
  ok: boolean;
  count: number;
  issue: PriorityTargetsIssue | null;
}

/**
 * FR-POOL-053: validate the multiline `tokenId|model|protocol` priority list the
 * same way the backend PUT contract does (domain.ParseProbePriorityTargets):
 * blank lines are ignored, each trimmed line is <=512 chars, tokenId parses as a
 * positive int64, model / protocol are non-empty after trimming, duplicates keep
 * the first and at most 100 unique entries are allowed.
 */
export function validatePriorityTargets(value: unknown): PriorityTargetsValidation {
  const text = typeof value === 'string' ? value : '';
  const lines = text.split(/\r?\n/);
  let count = 0;
  const seen = new Set<string>();
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line === '') continue;
    if (line.length > PRIORITY_TARGETS_MAX_LINE_LENGTH) {
      return { ok: false, count, issue: { code: 'lineTooLong', line: index + 1 } };
    }
    const parts = line.split('|');
    if (parts.length !== 3) {
      return { ok: false, count, issue: { code: 'badFormat', line: index + 1 } };
    }
    const [tokenId, model, protocol] = parts.map((part) => part.trim());
    let parsedTokenId: bigint | null = null;
    if (/^[+-]?\d+$/.test(tokenId)) {
      try {
        parsedTokenId = BigInt(tokenId);
      } catch {
        parsedTokenId = null;
      }
    }
    if (
      parsedTokenId === null ||
      parsedTokenId <= 0n ||
      parsedTokenId > 9223372036854775807n ||
      model === '' ||
      protocol === ''
    ) {
      return { ok: false, count, issue: { code: 'badFormat', line: index + 1 } };
    }
    const key = `${parsedTokenId.toString()}\u0000${model}\u0000${protocol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    count += 1;
    if (count > PRIORITY_TARGETS_MAX_LINES) {
      return { ok: false, count, issue: { code: 'tooManyLines', count } };
    }
  }
  return { ok: true, count, issue: null };
}

export interface ProbeThroughputProjection {
  intervalSeconds: number;
  concurrency: number;
  timeoutSeconds: number;
  /** Distinct enabled Keys that have at least one runnable item in this snapshot. */
  readyKeys: number;
  /** min(configured concurrency, readyKeys) — one item per Key per round. */
  slots: number;
  /** Ignores upstream latency: slots * 60 / interval. */
  optimisticPerMinute: number;
  /** Assumes every selected probe uses its full timeout: slots * 60 / (interval + timeout). */
  conservativePerMinute: number;
  /** null when there is no runnable backlog. */
  optimisticDrainMinutes: number | null;
  conservativeDrainMinutes: number | null;
}

export interface ProbeSiteProjection {
  siteId: number;
  siteName: string;
  minuteUsed: number;
  hourUsed: number;
  minuteLimit: number;
  hourLimit: number;
  minuteRemaining: number;
  hourRemaining: number;
  minuteFull: boolean;
  hourFull: boolean;
  due: number;
  readyNow: number;
  blocked: number;
  paused: number;
}

export interface FirstQueueProjection {
  enabled: boolean;
  /** pending + failed rows that are neither expired nor exhausted in enabled targets. */
  live: number;
  pending: number;
  retryWaiting: number;
  pendingWaiting: number;
  /** Runnable next round after site and daily gates under the draft. */
  readyNow: number;
  blockedByRate: number;
  blockedByMinute: number;
  blockedByHour: number;
  blockedByDaily: number;
  /** Items that would be runnable but for firstEnabled=false. */
  paused: number;
  expired: number;
  exhausted: number;
  ended: number;
  disabled: number;
  dailyUsageKnown: boolean;
  dailyCheckUnknown: number;
  sites: ProbeSiteProjection[];
  throughput: ProbeThroughputProjection;
}

export interface ActiveQueueProjection {
  enabled: boolean;
  evidence: number;
  reviewDue: number;
  recoveryDue: number;
  /** reviewDue + recoveryDue from stored due_at/next_at/valid_until + draft validity. */
  due: number;
  notDue: number;
  readyNow: number;
  blockedByRate: number;
  blockedByMinute: number;
  blockedByHour: number;
  blockedByAccount: number;
  blockedByGate: number;
  blockedByTraffic: number;
  /** FR-POOL-048/049: due targets skipped by class/hot/coverage/recovery policy. */
  blockedByPolicy: number;
  paused: number;
  disabled: number;
  sites: ProbeSiteProjection[];
  throughput: ProbeThroughputProjection;
}

export interface ProbeSimulation {
  atMs: number;
  first: FirstQueueProjection;
  active: ActiveQueueProjection;
}

export interface ProbeSimulationInput {
  ledger: ProbeFlowLedger;
  keySources: KeySources | null | undefined;
  draft?: Partial<ProbeSettings> | null;
  at?: string | number;
}

interface SiteAccumulator {
  siteId: number;
  siteName: string;
  minuteUsed: number;
  hourUsed: number;
  minuteLimit: number;
  hourLimit: number;
  due: number;
  readyNow: number;
  blocked: number;
  paused: number;
}

function finiteMs(value: string | null | undefined): number {
  if (typeof value !== 'string' || value === '') return Number.NaN;
  return Date.parse(value);
}

function snapshotMs(ledger: ProbeFlowLedger, at: string | number | undefined): number {
  if (typeof at === 'number') return Number.isFinite(at) ? at : Number.NaN;
  if (typeof at === 'string') return Date.parse(at);
  return finiteMs(ledger.generatedAt);
}

function usageMap(rows: ProbeFlowLedger['siteUsage'] | undefined): Map<number, { minuteUsed: number; hourUsed: number }> {
  const map = new Map<number, { minuteUsed: number; hourUsed: number }>();
  for (const row of rows ?? []) {
    if (!row || typeof row.siteId !== 'number' || !Number.isFinite(row.siteId)) continue;
    map.set(row.siteId, {
      minuteUsed: Math.max(0, numberOr(row.minuteUsed, 0)),
      hourUsed: Math.max(0, numberOr(row.hourUsed, 0)),
    });
  }
  return map;
}

function limitValue(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function throughputProjection(
  intervalSeconds: number,
  concurrency: number,
  timeoutSeconds: number,
  readyKeys: number,
  readyNow: number,
): ProbeThroughputProjection {
  const interval = Math.max(1, limitValue(intervalSeconds, 1));
  const parallel = Math.max(1, limitValue(concurrency, 1));
  const timeout = Math.max(1, limitValue(timeoutSeconds, 1));
  const slots = Math.min(parallel, Math.max(0, readyKeys));
  const optimisticPerMinute = slots > 0 ? (slots * 60) / interval : 0;
  const conservativePerMinute = slots > 0 ? (slots * 60) / (interval + timeout) : 0;
  return {
    intervalSeconds: interval,
    concurrency: parallel,
    timeoutSeconds: timeout,
    readyKeys,
    slots,
    optimisticPerMinute,
    conservativePerMinute,
    optimisticDrainMinutes:
      readyNow > 0 && optimisticPerMinute > 0 ? readyNow / optimisticPerMinute : null,
    conservativeDrainMinutes:
      readyNow > 0 && conservativePerMinute > 0 ? readyNow / conservativePerMinute : null,
  };
}

function siteRow(
  siteId: number,
  siteName: string,
  usage: { minuteUsed: number; hourUsed: number } | undefined,
  minuteLimit: number,
  hourLimit: number,
  acc: SiteAccumulator,
): ProbeSiteProjection {
  const minuteUsed = usage?.minuteUsed ?? 0;
  const hourUsed = usage?.hourUsed ?? 0;
  return {
    siteId,
    siteName: siteName || `#${siteId}`,
    minuteUsed,
    hourUsed,
    minuteLimit,
    hourLimit,
    minuteRemaining: Math.max(0, minuteLimit - minuteUsed),
    hourRemaining: Math.max(0, hourLimit - hourUsed),
    minuteFull: minuteUsed >= minuteLimit,
    hourFull: hourUsed >= hourLimit,
    due: acc.due,
    readyNow: acc.readyNow,
    blocked: acc.blocked,
    paused: acc.paused,
  };
}

function liveTargets(model: LedgerModel, phase: 'first' | 'active'): LedgerTarget[] {
  return model.targets.filter((target) => target.phase === phase);
}

const HOUR_MS = 60 * 60 * 1000;

function targetSiteIdOf(target: LedgerTarget): number | null {
  const siteId = target.token?.siteId ?? target.siteId;
  return typeof siteId === 'number' && Number.isFinite(siteId) ? siteId : null;
}

function isRecentSuccess(target: LedgerTarget, at: number): boolean {
  const last = finiteMs(target.policy?.lastSuccessAt);
  return Number.isFinite(last) && last <= at && at - last <= 24 * HOUR_MS;
}

/** Recompute the image coverage set under the draft K, using the read-only policy snapshot. */
function imageCoveredByDraft(targets: LedgerTarget[], draft: ProbeSettings, at: number): Set<string> | null {
  const k = Math.max(0, Math.floor(numberOr(draft.imagePolicy.coverageK, 0)));
  if (k === 0) return null;
  const groups = new Map<string, LedgerTarget[]>();
  for (const target of targets) {
    if (target.phase !== 'active' || target.policy?.class !== 'image') continue;
    const siteId = targetSiteIdOf(target);
    if (siteId === null) continue;
    const key = `${siteId}\u0000${target.model}`;
    const list = groups.get(key) ?? [];
    list.push(target);
    groups.set(key, list);
  }
  const covered = new Set<string>();
  for (const rows of groups.values()) {
    const healthy: LedgerTarget[] = [];
    const recovery: LedgerTarget[] = [];
    for (const target of rows) {
      if (isRecentSuccess(target, at)) {
        covered.add(target.key);
        continue;
      }
      const valid = target.status === 'passed' ? finiteMs(target.validUntil) : Number.NaN;
      if (Number.isFinite(valid) && valid > at) {
        healthy.push(target);
        continue;
      }
      const max = Math.max(0, Math.floor(numberOr(draft.imagePolicy.maxRecoveryAttempts, 0)));
      if (max > 0 && (target.failCount ?? 0) > max) continue;
      recovery.push(target);
    }
    healthy.sort((a, b) => {
      const av = finiteMs(a.validUntil);
      const bv = finiteMs(b.validUntil);
      if (Number.isFinite(av) && Number.isFinite(bv) && av !== bv) return bv - av;
      if (a.tokenId !== b.tokenId) return a.tokenId - b.tokenId;
      return a.protocol.localeCompare(b.protocol);
    });
    recovery.sort((a, b) => {
      const ap = a.status === 'passed' ? 0 : 1;
      const bp = b.status === 'passed' ? 0 : 1;
      if (ap !== bp) return ap - bp;
      if ((a.failCount ?? 0) !== (b.failCount ?? 0)) return (a.failCount ?? 0) - (b.failCount ?? 0);
      if (a.tokenId !== b.tokenId) return a.tokenId - b.tokenId;
      return a.protocol.localeCompare(b.protocol);
    });
    let taken = 0;
    for (const target of [...healthy, ...recovery]) {
      if (taken >= k) break;
      covered.add(target.key);
      taken += 1;
    }
  }
  return covered;
}

function isPolicyBlockedByDraft(
  target: LedgerTarget,
  draft: ProbeSettings,
  coveredImage: Set<string> | null,
): boolean {
  const policy = target.policy;
  if (!policy || target.phase !== 'active') return false;
  if (policy.class === 'image') {
    if (!draft.imagePolicy.enabled) return true;
    const max = Math.max(0, Math.floor(numberOr(draft.imagePolicy.maxRecoveryAttempts, 0)));
    if (target.status !== 'passed' && max > 0 && (target.failCount ?? 0) > max) return true;
    return coveredImage !== null && !coveredImage.has(target.key);
  }
  // FR-POOL-049 v2: hot-text is display-only and never skips a due review.
  return false;
}

/**
 * Project both queues from the snapshot instant. `draft` may be partial or contain
 * real zeros/false; missing fields fall back to documented defaults, never to 0.
 */
export function simulateProbeQueues(input: ProbeSimulationInput): ProbeSimulation {
  const { ledger, keySources } = input;
  const draft = normalizeProbeSettings(input.draft ?? ledger.settings);
  const at = snapshotMs(ledger, input.at);
  const ledgerWithDraft: ProbeFlowLedger = { ...ledger, settings: draft };
  const model = buildLedgerModel(ledgerWithDraft, keySources);

  const first = projectFirst(ledger, model, draft, at);
  const active = projectActive(ledger, model, draft, at);
  return { atMs: at, first, active };
}

function projectFirst(
  ledger: ProbeFlowLedger,
  model: LedgerModel,
  draft: ProbeSettings,
  at: number,
): FirstQueueProjection {
  const targets = liveTargets(model, 'first');
  const rawFirst = (ledger.probes ?? []).filter((probe) => probe.owner === 'first');
  const siteUsage = usageMap(ledger.siteUsage);
  const dailyUsageKnown = Array.isArray(ledger.firstKeyUsage);
  const dailyUsage = new Map<number, number>();
  for (const row of ledger.firstKeyUsage ?? []) {
    if (!row || typeof row.tokenId !== 'number' || !Number.isFinite(row.tokenId)) continue;
    dailyUsage.set(row.tokenId, Math.max(0, numberOr(row.dayUsed, 0)));
  }
  const minuteLimit = limitValue(draft.firstSiteRatePerMinute, PROBE_SETTING_DEFAULTS.firstSiteRatePerMinute);
  const hourLimit = limitValue(draft.firstSiteRatePerHour, PROBE_SETTING_DEFAULTS.firstSiteRatePerHour);
  const maxAttempts = limitValue(draft.firstMaxAttempts, PROBE_SETTING_DEFAULTS.firstMaxAttempts);
  const dailyLimit = Math.max(0, Math.floor(numberOr(draft.firstKeyDailyLimit, 0)));

  let pending = 0;
  let retryWaiting = 0;
  let pendingWaiting = 0;
  let rawReady = 0;
  let blockedByMinute = 0;
  let blockedByHour = 0;
  let blockedByDaily = 0;
  let expired = 0;
  let exhausted = 0;
  let ended = 0;
  let dailyCheckUnknown = 0;
  const readyKeySet = new Set<number>();
  const sites = new Map<number, SiteAccumulator>();
  const ensureSite = (target: LedgerTarget): SiteAccumulator | null => {
    const siteId = target.token?.siteId ?? target.siteId;
    if (typeof siteId !== 'number' || !Number.isFinite(siteId)) return null;
    let acc = sites.get(siteId);
    if (!acc) {
      acc = {
        siteId,
        siteName: target.token?.siteName ?? target.siteName ?? `#${siteId}`,
        minuteUsed: 0,
        hourUsed: 0,
        minuteLimit,
        hourLimit,
        due: 0,
        readyNow: 0,
        blocked: 0,
        paused: 0,
      };
      sites.set(siteId, acc);
    }
    return acc;
  };

  for (const target of targets) {
    const queue = target.queue;
    if (!queue) continue;
    if (queue.status === 'done') {
      ended += 1;
      continue;
    }
    if (queue.status !== 'pending' && queue.status !== 'failed') {
      if (queue.status === 'expired') expired += 1;
      else if (queue.status === 'done') ended += 1;
      continue;
    }
    const expiresMs = finiteMs(queue.expiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= at) {
      expired += 1;
      continue;
    }
    const attempts = Math.max(0, numberOr(queue.attempts, 0));
    if (attempts >= maxAttempts) {
      exhausted += 1;
      continue;
    }
    if (queue.status === 'pending') pending += 1;
    const nextMs = finiteMs(queue.nextAt);
    if (Number.isFinite(nextMs) && nextMs > at) {
      if (queue.status === 'failed') retryWaiting += 1;
      else pendingWaiting += 1;
      continue;
    }
    // This row is due now; judge the draft gates without mutating the snapshot.
    const siteId = target.token?.siteId ?? target.siteId;
    const usage = typeof siteId === 'number' ? siteUsage.get(siteId) : undefined;
    const minuteUsed = usage?.minuteUsed ?? 0;
    const hourUsed = usage?.hourUsed ?? 0;
    const acc = ensureSite(target);
    if (acc) acc.due += 1;
    if (hourUsed >= hourLimit) {
      blockedByHour += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    if (minuteUsed >= minuteLimit) {
      blockedByMinute += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    if (dailyLimit > 0) {
      const used = dailyUsage.get(target.tokenId);
      if (used === undefined && !dailyUsageKnown) {
        // Old snapshot without per-Key usage: do not invent a daily block (unknown != 0).
        dailyCheckUnknown += 1;
      } else if ((used ?? 0) >= dailyLimit) {
        blockedByDaily += 1;
        if (acc) acc.blocked += 1;
        continue;
      }
    }
    rawReady += 1;
    if (acc) acc.readyNow += 1;
    readyKeySet.add(target.tokenId);
  }

  const live = pending + retryWaiting + rawReady + blockedByMinute + blockedByHour + blockedByDaily;
  const enabled = draft.firstEnabled;
  const rawBlocked = blockedByMinute + blockedByHour + blockedByDaily;
  const siteRows: ProbeSiteProjection[] = [...sites.values()].map((acc) =>
    siteRow(
      acc.siteId,
      acc.siteName,
      siteUsage.get(acc.siteId),
      minuteLimit,
      hourLimit,
      enabled
        ? acc
        : {
            ...acc,
            readyNow: 0,
            blocked: 0,
            paused: acc.readyNow + acc.blocked,
          },
    ),
  );
  const readyNow = enabled ? rawReady : 0;
  return {
    enabled,
    live,
    pending,
    retryWaiting,
    pendingWaiting,
    readyNow,
    blockedByRate: enabled ? blockedByMinute + blockedByHour : 0,
    blockedByMinute: enabled ? blockedByMinute : 0,
    blockedByHour: enabled ? blockedByHour : 0,
    blockedByDaily: enabled ? blockedByDaily : 0,
    paused: enabled ? 0 : rawReady + rawBlocked,
    expired,
    exhausted,
    ended,
    disabled: Math.max(0, rawFirst.length - targets.length),
    dailyUsageKnown,
    dailyCheckUnknown,
    sites: siteRows.filter((row) => row.due > 0 || row.paused > 0),
    throughput: throughputProjection(
      draft.firstIntervalSeconds,
      draft.firstConcurrency,
      draft.firstTimeoutSeconds,
      enabled ? readyKeySet.size : 0,
      readyNow,
    ),
  };
}

function projectActive(
  ledger: ProbeFlowLedger,
  model: LedgerModel,
  draft: ProbeSettings,
  at: number,
): ActiveQueueProjection {
  const targets = liveTargets(model, 'active');
  const rawActive = (ledger.probes ?? []).filter((probe) => probe.owner !== 'first');
  const siteUsage = usageMap(ledger.siteProbeUsage);
  const minuteLimit = limitValue(draft.activeSiteRatePerMinute, PROBE_SETTING_DEFAULTS.activeSiteRatePerMinute);
  const hourLimit = limitValue(draft.activeSiteRatePerHour, PROBE_SETTING_DEFAULTS.activeSiteRatePerHour);

  let reviewDue = 0;
  let recoveryDue = 0;
  let notDue = 0;
  let rawReady = 0;
  let blockedByMinute = 0;
  let blockedByHour = 0;
  let blockedByAccount = 0;
  let blockedByGate = 0;
  let blockedByTraffic = 0;
  let blockedByPolicy = 0;
  const readyKeySet = new Set<number>();
  const sites = new Map<number, SiteAccumulator>();
  const coveredImage = imageCoveredByDraft(targets, draft, at);
  const ensureSite = (target: LedgerTarget): SiteAccumulator | null => {
    const siteId = target.token?.siteId ?? target.siteId;
    if (typeof siteId !== 'number' || !Number.isFinite(siteId)) return null;
    let acc = sites.get(siteId);
    if (!acc) {
      acc = {
        siteId,
        siteName: target.token?.siteName ?? target.siteName ?? `#${siteId}`,
        minuteUsed: 0,
        hourUsed: 0,
        minuteLimit,
        hourLimit,
        due: 0,
        readyNow: 0,
        blocked: 0,
        paused: 0,
      };
      sites.set(siteId, acc);
    }
    return acc;
  };

  for (const target of targets) {
    if (!isWorkDue(model, target, at)) {
      notDue += 1;
      continue;
    }
    const isReview = target.status === 'passed';
    if (isReview) reviewDue += 1;
    else recoveryDue += 1;
    const acc = ensureSite(target);
    if (acc) acc.due += 1;

    const accountId = target.token?.accountId ?? target.accountId;
    const siteId = target.token?.siteId ?? target.siteId;
    if (accountBackoffFor(model, accountId, at)) {
      blockedByAccount += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    if (isPolicyBlockedByDraft(target, draft, coveredImage)) {
      blockedByPolicy += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    // P0 health review is selected before the traffic-delay filter; only recovery
    // (failed / retry) is postponed by a fresh real-traffic window.
    if (!isReview && trafficForTarget(model, target, at)) {
      blockedByTraffic += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    if (gateFor(model, siteId, at)) {
      blockedByGate += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    const usage = typeof siteId === 'number' ? siteUsage.get(siteId) : undefined;
    const minuteUsed = usage?.minuteUsed ?? 0;
    const hourUsed = usage?.hourUsed ?? 0;
    if (hourUsed >= hourLimit) {
      blockedByHour += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    if (minuteUsed >= minuteLimit) {
      blockedByMinute += 1;
      if (acc) acc.blocked += 1;
      continue;
    }
    rawReady += 1;
    if (acc) acc.readyNow += 1;
    readyKeySet.add(target.tokenId);
  }

  const due = reviewDue + recoveryDue;
  const enabled = draft.activeEnabled;
  const rawBlocked = blockedByAccount + blockedByGate + blockedByTraffic + blockedByPolicy + blockedByMinute + blockedByHour;
  const siteRows: ProbeSiteProjection[] = [...sites.values()].map((acc) =>
    siteRow(
      acc.siteId,
      acc.siteName,
      siteUsage.get(acc.siteId),
      minuteLimit,
      hourLimit,
      enabled
        ? acc
        : {
            ...acc,
            readyNow: 0,
            blocked: 0,
            paused: acc.readyNow + acc.blocked,
          },
    ),
  );
  const readyNow = enabled ? rawReady : 0;
  return {
    enabled,
    evidence: targets.length,
    reviewDue,
    recoveryDue,
    due,
    notDue,
    readyNow,
    blockedByRate: enabled ? blockedByMinute + blockedByHour : 0,
    blockedByMinute: enabled ? blockedByMinute : 0,
    blockedByHour: enabled ? blockedByHour : 0,
    blockedByAccount: enabled ? blockedByAccount : 0,
    blockedByGate: enabled ? blockedByGate : 0,
    blockedByTraffic: enabled ? blockedByTraffic : 0,
    blockedByPolicy: enabled ? blockedByPolicy : 0,
    paused: enabled ? 0 : rawReady + rawBlocked,
    disabled: Math.max(0, rawActive.length - targets.length),
    sites: siteRows.filter((row) => row.due > 0 || row.paused > 0),
    throughput: throughputProjection(
      draft.activeIntervalSeconds,
      draft.activeConcurrency,
      draft.activeTimeoutSeconds,
      enabled ? readyKeySet.size : 0,
      readyNow,
    ),
  };
}

/** Small helper so callers can format a missing snapshot time without inventing one. */
export function simulationSnapshotAgeMs(simulation: ProbeSimulation, atMs: number): number | null {
  if (!Number.isFinite(simulation.atMs) || !Number.isFinite(atMs)) return null;
  return Math.max(0, atMs - simulation.atMs);
}

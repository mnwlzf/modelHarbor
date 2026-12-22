// FR-UI-034: pure, read-only derivation model for the Route Tower view and the local
// what-if dispatch drawer. Everything here is computed from the immutable RoutingSnapshot;
// nothing is invented, nothing is written back, and unknown values stay unknown.
import type {
  RoutingLaneEvidence,
  RoutingLanePrices,
  RoutingSnapshotKey,
  RoutingSnapshotLane,
  RoutingSnapshotRoute,
} from '@/api/types';
// Keep runtime imports relative with explicit `.ts` extensions so `node --test` can
// load this pure model without the Vite alias resolver. Type-only imports are erased.
import { DASH, formatMicro, formatNumber } from '../../../lib/format.ts';
import {
  formatCompletionPct,
  formatMultiplier,
  formatSeconds,
  laneSupplyState,
  sortedRoutesByDemand,
} from '../model-pool-routing.ts';

export type TranslateFunction = (
  key: string,
  params?: Record<string, string | number>,
) => string;

const compareCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareNumberAsc(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Ascending order with unknown (null/undefined) always last; never uses Infinity-Infinity. */
function compareNullableAsc(a: number | null | undefined, b: number | null | undefined): number {
  const aMissing = a === null || a === undefined || !Number.isFinite(a);
  const bMissing = b === null || b === undefined || !Number.isFinite(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return compareNumberAsc(a as number, b as number);
}

/** Descending order with unknown (null/undefined) always last. */
function compareNullableDesc(a: number | null | undefined, b: number | null | undefined): number {
  return -compareNullableAsc(a, b);
}

function formatPercentValue(pct: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(pct);
}

function formatSecondsValue(ms: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ms / 1000);
}

// ---------------------------------------------------------------------------
// Rail: demand routes
// ---------------------------------------------------------------------------

export type TowerScope = 'real' | 'all';

export function railScopeCounts(routes: readonly RoutingSnapshotRoute[]): {
  realCount: number;
  totalCount: number;
  enabledZeroTrafficCount: number;
} {
  const realCount = routes.filter((route) => route.demand.total > 0).length;
  const enabledZeroTrafficCount = routes.filter(
    (route) => route.enabled && route.demand.total === 0,
  ).length;
  return { realCount, totalCount: routes.length, enabledZeroTrafficCount };
}

/**
 * Visible routes for a scope and search query.
 * - real: routes with real demand only; all: every route including zero-traffic routes.
 * - Both scopes sort by demand.total descending, then route id ascending.
 * - Search matches the route/model name, case-insensitively, after trimming the query.
 */
export function visibleRoutes(
  routes: readonly RoutingSnapshotRoute[],
  scope: TowerScope,
  query: string,
): RoutingSnapshotRoute[] {
  const scoped = scope === 'real' ? routes.filter((route) => route.demand.total > 0) : routes;
  const needle = query.trim().toLowerCase();
  const ordered = sortedRoutesByDemand(scoped);
  if (!needle) return ordered;
  return ordered.filter((route) => route.name.toLowerCase().includes(needle));
}

/**
 * Initial rail scope. A zero-traffic selected route always opens in the full list
 * (otherwise it would be invisible). A legacy `?search=` deep link that only matches
 * zero-traffic routes also opens the full list so the first paint shows its matches.
 */
export function resolveInitialScope(
  routes: readonly RoutingSnapshotRoute[],
  selectedRouteName: string,
  initialSearch: string | undefined,
): TowerScope {
  const selected = routes.find((route) => route.name === selectedRouteName);
  if (selected && selected.demand.total === 0) return 'all';
  const query = (initialSearch ?? '').trim();
  if (query) {
    const realMatches = visibleRoutes(routes, 'real', query);
    const allMatches = visibleRoutes(routes, 'all', query);
    if (realMatches.length === 0 && allMatches.length > 0) return 'all';
  }
  return 'real';
}

/** Real-traffic bar width: relative to the largest demand, with a readable floor; zero stays hidden. */
export function trafficBarWidth(total: number, maxDemand: number): number {
  if (!(total > 0)) return 0;
  if (!(maxDemand > 0)) return 0;
  const pct = (total / maxDemand) * 100;
  return Math.min(100, Math.max(1.6, pct));
}

export function maxRouteDemand(routes: readonly RoutingSnapshotRoute[]): number {
  let max = 0;
  for (const route of routes) {
    if (Number.isFinite(route.demand.total) && route.demand.total > max) max = route.demand.total;
  }
  return max;
}

export function routeNo(route: RoutingSnapshotRoute): string {
  return String(route.id).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// Cap / rate highlight
// ---------------------------------------------------------------------------

/**
 * Downstream multiplier cap that applies to a route: the highest maxRate among the
 * distribution keys that actually carried this route; if the route has no known key,
 * fall back to the highest maxRate of any key; if no key has a cap, null (unknown).
 */
export function keyCapForRoute(
  route: RoutingSnapshotRoute,
  keys: readonly RoutingSnapshotKey[],
): number | null {
  const routeKeyNames = new Set(route.demand.keys ?? []);
  const capped = keys.filter(
    (key): key is RoutingSnapshotKey & { maxRate: number } =>
      typeof key.maxRate === 'number' && Number.isFinite(key.maxRate),
  );
  const matching = capped.filter((key) => routeKeyNames.has(key.name));
  const pool = matching.length > 0 ? matching : capped;
  if (pool.length === 0) return null;
  return pool.reduce((max, key) => Math.max(max, key.maxRate), -Infinity);
}

/** A rate chip is highlighted only when both the rate and the cap are known and rate > cap. */
export function isRateAboveCap(
  rate: number | null | undefined,
  cap: number | null | undefined,
): boolean {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return false;
  if (cap === null || cap === undefined || !Number.isFinite(cap)) return false;
  return rate > cap;
}

// ---------------------------------------------------------------------------
// Lanes: layers, ordering and row facts
// ---------------------------------------------------------------------------

export type TowerLaneClass = 'chosen' | 'candidate' | 'blocked' | 'idle';

const LANE_CLASS_RANK: Record<TowerLaneClass, number> = {
  chosen: 0,
  candidate: 1,
  blocked: 2,
  idle: 3,
};

/** Lane layer, evaluated in priority order (idle wins on zero-traffic routes). */
export function laneClass(lane: RoutingSnapshotLane, route: RoutingSnapshotRoute): TowerLaneClass {
  if (route.demand.total === 0) return 'idle';
  if (lane.actual.attempts > 0) return 'chosen';
  if (lane.observedEligibleIn > 0) return 'candidate';
  return 'blocked';
}

/** Reason counts sorted by count descending, then reason code ascending (deterministic). */
export function sortedReasons(
  reasons: Record<string, number> | null | undefined,
): Array<[string, number]> {
  return Object.entries(reasons ?? {})
    .filter((entry): entry is [string, number] => Number.isFinite(entry[1]) && entry[1] > 0)
    .sort((a, b) => b[1] - a[1] || compareCode(a[0], b[0]));
}

/** Highest non-eligible reason for a lane (count descending, code ascending); null when none. */
export function topReason(lane: RoutingSnapshotLane): string | null {
  const entries = sortedReasons(lane.observedReasons).filter(([code]) => code !== 'eligible');
  return entries.length > 0 ? entries[0][0] : null;
}

/** Layer order, then the approved within-layer rules, with channelId as the final tie-break. */
export function sortedLanes(route: RoutingSnapshotRoute): RoutingSnapshotLane[] {
  const classes = new Map<number, TowerLaneClass>();
  for (const lane of route.lanes) classes.set(lane.channelId, laneClass(lane, route));
  return route.lanes.slice().sort((a, b) => {
    const ca = classes.get(a.channelId) ?? 'idle';
    const cb = classes.get(b.channelId) ?? 'idle';
    if (LANE_CLASS_RANK[ca] !== LANE_CLASS_RANK[cb]) {
      return LANE_CLASS_RANK[ca] - LANE_CLASS_RANK[cb];
    }
    if (ca === 'chosen') {
      return b.actual.attempts - a.actual.attempts || a.channelId - b.channelId;
    }
    if (ca === 'candidate') {
      return b.observedEligibleIn - a.observedEligibleIn || a.channelId - b.channelId;
    }
    if (ca === 'blocked') {
      return compareNullableAsc(a.rate, b.rate) || a.channelId - b.channelId;
    }
    return Number(b.tokenEnabled) - Number(a.tokenEnabled) || a.channelId - b.channelId;
  });
}

const PROTOCOL_ORDER = ['chat', 'messages', 'responses'] as const;

function protocolRank(protocol: string): number {
  const index = (PROTOCOL_ORDER as readonly string[]).indexOf(protocol);
  return index < 0 ? PROTOCOL_ORDER.length : index;
}

/**
 * Evidence rows in the canonical protocol order (chat, messages, responses), then any
 * extra declared protocol alphabetically. A missing evidence entry is kept as null.
 */
export function laneEvidenceList(
  lane: RoutingSnapshotLane,
): Array<[string, RoutingLaneEvidence | null]> {
  const evidence = lane.evidence ?? {};
  const names = Array.from(new Set([...(lane.protocols ?? []), ...Object.keys(evidence)])).sort(
    (a, b) => protocolRank(a) - protocolRank(b) || compareCode(a, b),
  );
  return names.map((protocol) => [protocol, evidence[protocol] ?? null]);
}

/** Protocol is flagged "?" when its evidence is missing or not passed. */
export function protocolNeedsAttention(lane: RoutingSnapshotLane, protocol: string): boolean {
  const evidence = lane.evidence?.[protocol];
  return !evidence || evidence.status !== 'passed';
}

export interface LaneActualSummary {
  observed: boolean;
  attempts: number;
  completion: string;
  /** null = unknown; a real 0 ms renders as "0.0s" and is never collapsed into a dash here. */
  ttft: string | null;
  duration: string | null;
}

export function laneActualSummary(lane: RoutingSnapshotLane): LaneActualSummary {
  const actual = lane.actual;
  return {
    observed: actual.attempts > 0,
    attempts: actual.attempts,
    completion: formatCompletionPct(actual.completionPct),
    ttft:
      actual.p50TtftMs === null || actual.p50TtftMs === undefined
        ? null
        : formatSeconds(actual.p50TtftMs),
    duration:
      actual.p50DurationMs === null || actual.p50DurationMs === undefined
        ? null
        : formatSeconds(actual.p50DurationMs),
  };
}

// ---------------------------------------------------------------------------
// Stage / lane headline facts
// ---------------------------------------------------------------------------

export interface PriorityInfo {
  count: number;
  allZero: boolean;
  min: number | null;
  max: number | null;
}

export function priorityInfo(lanes: readonly RoutingSnapshotLane[]): PriorityInfo {
  const values = lanes
    .map((lane) => lane.priority)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (values.length === 0) {
    return { count: lanes.length, allZero: false, min: null, max: null };
  }
  const min = values.reduce((acc, value) => Math.min(acc, value), values[0]);
  const max = values.reduce((acc, value) => Math.max(acc, value), values[0]);
  return {
    count: lanes.length,
    allZero: lanes.length > 0 && values.every((value) => value === 0),
    min,
    max,
  };
}

/** Priority when every lane shares one value; "mixed" otherwise; null when there are no lanes. */
export function commonPriority(route: RoutingSnapshotRoute): number | 'mixed' | null {
  if (route.lanes.length === 0) return null;
  const values = route.lanes.map((lane) => lane.priority);
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  const first = values[0];
  return values.every((value) => value === first) ? first : 'mixed';
}

// ---------------------------------------------------------------------------
// Dossier: price configuration
// ---------------------------------------------------------------------------

export type PriceField = 'input' | 'output' | 'cacheRead' | 'cacheWrite';

export interface PriceItem {
  field: PriceField;
  micro: number | null;
  /** "$0", "$1.5"; unknown stays a bare dash and a real zero is preserved as "$0". */
  display: string;
}

function formatPriceMicro(value: number | null | undefined, locale: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `$${formatMicro(value, locale)}`;
}

export function priceItems(
  prices: RoutingLanePrices | null | undefined,
  locale: string,
): PriceItem[] {
  const source = prices ?? {
    inputPriceMicro: null,
    outputPriceMicro: null,
    cacheReadPriceMicro: null,
    cacheWritePriceMicro: null,
  };
  return [
    { field: 'input', micro: source.inputPriceMicro ?? null, display: formatPriceMicro(source.inputPriceMicro, locale) },
    { field: 'output', micro: source.outputPriceMicro ?? null, display: formatPriceMicro(source.outputPriceMicro, locale) },
    { field: 'cacheRead', micro: source.cacheReadPriceMicro ?? null, display: formatPriceMicro(source.cacheReadPriceMicro, locale) },
    { field: 'cacheWrite', micro: source.cacheWritePriceMicro ?? null, display: formatPriceMicro(source.cacheWritePriceMicro, locale) },
  ];
}

export function allPricesUnset(items: readonly PriceItem[]): boolean {
  return items.every((item) => item.micro === null);
}

// ---------------------------------------------------------------------------
// Dispatch brief: data-driven risk narrative
// ---------------------------------------------------------------------------

export type RiskTone = 'warn' | 'info' | 'good' | 'neutral';

export type RiskKind =
  | 'zeroFlow'
  | 'sameSource'
  | 'lowCompletion'
  | 'lowPriceDependency'
  | 'underused'
  | 'tinySample'
  | 'sameAccount'
  | 'singlePoint'
  | 'review'
  | 'noLanding';

export interface RiskCard {
  kind: RiskKind;
  tone: RiskTone;
  tag: string;
  title: string;
  body: string;
}

export interface RiskContext {
  /** All routes in the snapshot; used to compare this route's completion against its peers. */
  routes: readonly RoutingSnapshotRoute[];
  /** Distribution keys; used to derive the downstream multiplier cap. */
  keys: readonly RoutingSnapshotKey[];
  locale: string;
  t: TranslateFunction;
}

export const RISK_THRESHOLDS = {
  /** Below this completion rate a route may be flagged as stalling. */
  stallCompletionPct: 90,
  /** Lanes at or below this effective multiplier count as the low-price group. */
  lowPriceRateMax: 0.06,
  /** A primary lane carrying at least this share is treated as concentrated. */
  concentrationSharePct: 80,
  /** Up to this many real requests is too small to judge stability. */
  tinySampleMax: 2,
  /** The discount dependency rule only applies once a real sample exists. */
  smallSampleMinTotal: 3,
} as const;

function byAttemptsDesc(a: RoutingSnapshotLane, b: RoutingSnapshotLane): number {
  return b.actual.attempts - a.actual.attempts || a.channelId - b.channelId;
}

/**
 * Data-driven risk narrative. There are no route ids, model names, token names or
 * snapshot-specific counts in the rules: every fact is derived from the route, its lanes
 * and the snapshot around it. Order (shared contract §2.5.2):
 * zero flow -> same source -> primary stalling -> low-price dependency -> backup unused
 * -> tiny sample -> same account -> single point -> general review; the zero-attempt
 * guard prevents any division by zero.
 */
export function assessRisk(route: RoutingSnapshotRoute, ctx: RiskContext): RiskCard {
  const { locale, t } = ctx;
  const demand = route.demand;
  const num = (value: number): string => formatNumber(value, locale);

  if (demand.total === 0) {
    let ready = 0;
    let partial = 0;
    let stopped = 0;
    for (const lane of route.lanes) {
      const state = laneSupplyState(lane);
      if (state === 'ready') ready += 1;
      else if (state === 'stopped') stopped += 1;
      else partial += 1;
    }
    return {
      kind: 'zeroFlow',
      tone: 'neutral',
      tag: t('routingTower:risk.zeroFlow.tag'),
      title: t('routingTower:risk.zeroFlow.title'),
      body: t('routingTower:risk.zeroFlow.body', {
        lanes: num(route.lanes.length),
        ready: num(ready),
        partial: num(partial),
        stopped: num(stopped),
      }),
    };
  }

  const chosen = route.lanes.filter((lane) => lane.actual.attempts > 0).sort(byAttemptsDesc);
  const totalAtt = chosen.reduce((sum, lane) => sum + lane.actual.attempts, 0);
  const k = chosen.length;

  if (k === 0 || totalAtt === 0) {
    return {
      kind: 'noLanding',
      tone: 'info',
      tag: t('routingTower:risk.review.tag'),
      title: t('routingTower:risk.noLanding.title'),
      body: t('routingTower:risk.noLanding.body'),
    };
  }

  const top = chosen[0];
  const share = (100 * top.actual.attempts) / totalAtt;
  const src = route.lanes.filter((lane) => lane.observedEligibleIn > 0);
  const accounts = new Set(src.map((lane) => lane.accountId));
  const tokens = new Set(src.map((lane) => lane.tokenId));
  const cap = keyCapForRoute(route, ctx.keys);
  const enumeration = t('routingTower:common.enumeration');
  const comma = t('routingTower:common.comma');

  // 1. Same source: one real lane, several candidate lanes, but they all sit on one
  //    token of one account (same tokenId); a cap-blocked lane is named when present.
  if (
    k === 1 &&
    src.length > 1 &&
    accounts.size === 1 &&
    demand.total > RISK_THRESHOLDS.tinySampleMax &&
    tokens.size === 1
  ) {
    const ordered = src.slice().sort((a, b) => a.channelId - b.channelId);
    const [first, second] = ordered;
    let body = t('routingTower:risk.sameSource.pair', {
      a: String(first.channelId),
      b: String(second.channelId),
      and: t('routingTower:common.and'),
      site: first.site,
      account: first.account,
      token: first.tokenName,
    });
    const blocked = route.lanes
      .filter(
        (lane) =>
          lane.actual.attempts === 0 &&
          lane.observedEligibleIn === 0 &&
          lane.rate !== null &&
          lane.rate !== undefined &&
          cap !== null &&
          lane.rate > cap,
      )
      .sort((a, b) => compareNullableAsc(a.rate, b.rate) || a.channelId - b.channelId)[0];
    if (blocked) {
      body += t('routingTower:risk.sameSource.blocked', {
        token: blocked.tokenName,
        rate: formatMultiplier(blocked.rate),
        cap: formatMultiplier(cap),
      });
    }
    body += t('routingTower:risk.sameSource.tail');
    return {
      kind: 'sameSource',
      tone: 'warn',
      tag: t('routingTower:risk.sameSource.tag'),
      title: t('routingTower:risk.sameSource.title', {
        candidates: num(src.length),
        accounts: num(accounts.size),
      }),
      body,
    };
  }

  // 2. Primary stall: this route is the weakest on completion among routes with traffic,
  //    the completion rate is below the stall threshold, real completions exist, the
  //    low-price group completes worse than the route average, and a higher-price group
  //    still completes. Buckets keep the narrative readable without naming any route.
  const pct = demand.completionPct;
  if (
    k >= 2 &&
    pct !== null &&
    pct !== undefined &&
    pct < RISK_THRESHOLDS.stallCompletionPct &&
    demand.succeeded > 0
  ) {
    const peerPcts = ctx.routes
      .filter((peer) => peer.demand.total > 0)
      .map((peer) => peer.demand.completionPct)
      .filter(
        (value): value is number =>
          value !== null && value !== undefined && Number.isFinite(value),
      );
    const lowest = peerPcts.length === 0 || pct <= Math.min(...peerPcts);
    const low = chosen
      .filter(
        (lane) =>
          lane.rate !== null &&
          lane.rate !== undefined &&
          lane.rate <= RISK_THRESHOLDS.lowPriceRateMax &&
          lane.actual.completionPct !== null &&
          lane.actual.completionPct !== undefined &&
          lane.actual.completionPct < pct,
      )
      .sort((a, b) => a.channelId - b.channelId);
    const high = chosen.filter(
      (lane) =>
        lane.rate !== null && lane.rate !== undefined && lane.rate > RISK_THRESHOLDS.lowPriceRateMax,
    );
    if (lowest && low.length > 0 && high.length > 0) {
      let title: string;
      if (pct < 70) {
        title = t('routingTower:risk.lowCompletion.titleLow', {
          pct: formatPercentValue(pct, locale),
        });
      } else if (pct < 80) {
        title = t('routingTower:risk.lowCompletion.titleBand');
      } else {
        title = t('routingTower:risk.lowCompletion.titleHigh', {
          pct: formatPercentValue(pct, locale),
        });
      }
      const summaryParts: string[] = [
        t('routingTower:risk.lowCompletion.intro', {
          total: num(demand.total),
          succeeded: num(demand.succeeded),
        }),
      ];
      if (demand.cancelled > 0) {
        summaryParts.push(
          t('routingTower:risk.lowCompletion.cancelled', { count: num(demand.cancelled) }),
        );
      }
      if (demand.outcomeUnknown > 0) {
        summaryParts.push(
          t('routingTower:risk.lowCompletion.outcomeUnknown', {
            count: num(demand.outcomeUnknown),
          }),
        );
      }
      if (demand.failed > 0) {
        summaryParts.push(
          t('routingTower:risk.lowCompletion.failed', { count: num(demand.failed) }),
        );
      }
      if (demand.running > 0) {
        summaryParts.push(
          t('routingTower:risk.lowCompletion.running', { count: num(demand.running) }),
        );
      }
      const summary = `${summaryParts.join(enumeration)}${t('routingTower:common.period')}`;
      const weak = low
        .map((lane) =>
          t('routingTower:risk.lowCompletion.weakLane', {
            token: lane.tokenName,
            attempts: num(lane.actual.attempts),
            succeeded: num(lane.actual.succeeded),
          }),
        )
        .join(comma);
      const strongest = high
        .slice()
        .sort(
          (a, b) =>
            compareNullableDesc(a.actual.completionPct, b.actual.completionPct) ||
            b.actual.attempts - a.actual.attempts ||
            a.channelId - b.channelId,
        )[0];
      const ttftMs = strongest.actual.p50TtftMs;
      const strong =
        ttftMs === null || ttftMs === undefined
          ? t('routingTower:risk.lowCompletion.strongLaneNoTtft', {
              token: strongest.tokenName,
              attempts: num(strongest.actual.attempts),
              succeeded: num(strongest.actual.succeeded),
            })
          : t('routingTower:risk.lowCompletion.strongLane', {
              token: strongest.tokenName,
              attempts: num(strongest.actual.attempts),
              succeeded: num(strongest.actual.succeeded),
              ttft: formatSecondsValue(ttftMs, locale),
            });
      return {
        kind: 'lowCompletion',
        tone: 'warn',
        tag: t('routingTower:risk.lowCompletion.tag'),
        title,
        body: `${summary}${weak}${t('routingTower:common.semicolon')}${strong}`,
      };
    }
  }

  // 3. Low-price dependency: one lane carries at least 80% of all real attempts.
  if (k >= 2 && share >= RISK_THRESHOLDS.concentrationSharePct) {
    return {
      kind: 'lowPriceDependency',
      tone: 'warn',
      tag: t('routingTower:risk.lowPrice.tag'),
      title: t('routingTower:risk.lowPrice.title', {
        token: top.tokenName,
        attempts: num(top.actual.attempts),
        total: num(totalAtt),
      }),
      body: t('routingTower:risk.lowPrice.body', {
        eligible: num(demand.eligibleLanes),
        chosen: num(demand.chosenLanes),
        rest: num(totalAtt - top.actual.attempts),
        rate: formatMultiplier(top.rate),
      }),
    };
  }

  // 4. Backup unused: several lanes were allowed by planning, fewer ever took traffic,
  //    and the primary lane is not dominant; the second real lane is named from data.
  if (
    k >= 2 &&
    demand.eligibleLanes > demand.chosenLanes &&
    share < RISK_THRESHOLDS.concentrationSharePct &&
    totalAtt - top.actual.attempts > 0
  ) {
    return {
      kind: 'underused',
      tone: 'info',
      tag: t('routingTower:risk.underused.tag'),
      title: t('routingTower:risk.underused.title', {
        eligible: num(demand.eligibleLanes),
        chosen: num(demand.chosenLanes),
      }),
      body: t('routingTower:risk.underused.body', {
        top: top.tokenName,
        topRate: formatMultiplier(top.rate),
        second: chosen[1].tokenName,
        secondRate: formatMultiplier(chosen[1].rate),
      }),
    };
  }

  // 5a. Tiny sample: a single real lane with at most two requests.
  if (k === 1 && demand.total <= RISK_THRESHOLDS.tinySampleMax) {
    const only = chosen[0];
    return {
      kind: 'tinySample',
      tone: 'info',
      tag: t('routingTower:risk.tinySample.tag'),
      title: t('routingTower:risk.tinySample.title', { total: num(demand.total) }),
      body: t('routingTower:risk.tinySample.body', {
        token: only.tokenName,
        rate: formatMultiplier(only.rate),
        extra: num(Math.max(0, src.length - 1)),
      }),
    };
  }

  // 5b. Same account: several different keys look like backups, but they all belong to
  //     one upstream account while only one lane receives traffic.
  if (
    k === 1 &&
    src.length > 1 &&
    accounts.size === 1 &&
    demand.total > RISK_THRESHOLDS.tinySampleMax &&
    tokens.size > 1
  ) {
    const only = chosen[0];
    const tokensText = src
      .slice()
      .sort((a, b) => a.channelId - b.channelId)
      .map((lane) => lane.tokenName)
      .join(enumeration);
    return {
      kind: 'sameAccount',
      tone: 'warn',
      tag: t('routingTower:risk.sameAccount.tag'),
      title: t('routingTower:risk.sameAccount.title', {
        candidates: num(src.length),
        account: only.account,
      }),
      body: t('routingTower:risk.sameAccount.body', {
        token: only.tokenName,
        tokens: tokensText,
      }),
    };
  }

  // 5c. Single point of traffic: one lane took every real attempt.
  if (k === 1) {
    const only = chosen[0];
    return {
      kind: 'singlePoint',
      tone: 'info',
      tag: t('routingTower:risk.singlePoint.tag'),
      title: t('routingTower:risk.singlePoint.title', {
        lanes: num(k),
        token: only.tokenName,
        attempts: num(only.actual.attempts),
      }),
      body: t('routingTower:risk.singlePoint.body', { candidates: num(src.length) }),
    };
  }

  // 6. General review: everything else with real attempts.
  return {
    kind: 'review',
    tone: 'info',
    tag: t('routingTower:risk.review.tag'),
    title: t('routingTower:risk.review.title', {
      chosen: num(demand.chosenLanes),
      attempts: num(totalAtt),
      share: formatNumber(share, locale, 1),
    }),
    body: t('routingTower:risk.review.body', { eligible: num(demand.eligibleLanes) }),
  };
}

// ---------------------------------------------------------------------------
// What-if dispatch drawer: local, transparent reordering of real candidates
// ---------------------------------------------------------------------------

export type SimulationObjective = 'steady' | 'price' | 'fast';

export const STEADY_TIER_THRESHOLD = 5;

export interface SteadyTier {
  /** 0 = primary candidate (real attempts >= 5); 1 = observer (1-4); 2 = reserve (0). */
  rank: 0 | 1 | 2;
}

export function steadyTier(lane: RoutingSnapshotLane): SteadyTier {
  const attempts = lane.actual.attempts;
  if (attempts >= STEADY_TIER_THRESHOLD) {
    return { rank: 0 };
  }
  if (attempts > 0) {
    return { rank: 1 };
  }
  return { rank: 2 };
}

/** Only lanes that real planning actually allowed into the candidate set are reorderable. */
export function eligibleCandidates(route: RoutingSnapshotRoute): RoutingSnapshotLane[] {
  return route.lanes.filter((lane) => lane.observedEligibleIn > 0);
}

/**
 * Reliability comparison: completion rate descending with unknown treated as -1 (so a
 * real 0% still ranks ahead of unknown), then real attempts descending. Never uses
 * floating-point Infinity arithmetic.
 */
function compareReliability(a: RoutingSnapshotLane, b: RoutingSnapshotLane): number {
  const aPct = a.actual.completionPct;
  const bPct = b.actual.completionPct;
  const aValue = aPct === null || aPct === undefined || !Number.isFinite(aPct) ? -1 : aPct;
  const bValue = bPct === null || bPct === undefined || !Number.isFinite(bPct) ? -1 : bPct;
  if (aValue !== bValue) return bValue - aValue;
  return b.actual.attempts - a.actual.attempts;
}

export interface RankedCandidate {
  lane: RoutingSnapshotLane;
  tier: SteadyTier;
}

/**
 * Full ordering for one objective. Every comparator ends with channelId ascending, so
 * the result is deterministic and independent of engine sort stability:
 * - steady: tier -> reliable -> p50 TTFT asc (null last) -> channelId
 * - price:  rate asc (null last) -> tier -> reliable -> p50 TTFT asc (null last) -> channelId
 * - fast:   p50 TTFT asc (null last) -> tier -> reliable -> channelId
 */
export function rankEligibleLanes(
  route: RoutingSnapshotRoute,
  objective: SimulationObjective,
): RankedCandidate[] {
  const ranked: RankedCandidate[] = eligibleCandidates(route).map((lane) => ({
    lane,
    tier: steadyTier(lane),
  }));
  ranked.sort((a, b) => {
    if (objective === 'price') {
      const byRate = compareNullableAsc(a.lane.rate, b.lane.rate);
      if (byRate !== 0) return byRate;
      if (a.tier.rank !== b.tier.rank) return a.tier.rank - b.tier.rank;
      const byReliability = compareReliability(a.lane, b.lane);
      if (byReliability !== 0) return byReliability;
      return (
        compareNullableAsc(a.lane.actual.p50TtftMs, b.lane.actual.p50TtftMs) ||
        a.lane.channelId - b.lane.channelId
      );
    }
    if (objective === 'fast') {
      const byTtft = compareNullableAsc(a.lane.actual.p50TtftMs, b.lane.actual.p50TtftMs);
      if (byTtft !== 0) return byTtft;
      if (a.tier.rank !== b.tier.rank) return a.tier.rank - b.tier.rank;
      return compareReliability(a.lane, b.lane) || a.lane.channelId - b.lane.channelId;
    }
    if (a.tier.rank !== b.tier.rank) return a.tier.rank - b.tier.rank;
    const byReliability = compareReliability(a.lane, b.lane);
    if (byReliability !== 0) return byReliability;
    return (
      compareNullableAsc(a.lane.actual.p50TtftMs, b.lane.actual.p50TtftMs) ||
      a.lane.channelId - b.lane.channelId
    );
  });
  return ranked;
}

export type SimulationRole = 'primary' | 'relay' | 'watch' | 'reserve';

export type SimulationCalloutTone = 'warn' | 'info' | 'good';

export interface SimulationRow {
  lane: RoutingSnapshotLane;
  tier: SteadyTier;
  position: string;
  role: SimulationRole;
  /** Localized badge text: suggested primary / relay backup / observer / reserve. */
  roleLabel: string;
  /** Localized tier explanation for the badge title (core / observer / reserve). */
  tierTitle: string;
  /** Real or probe-only facts, already localized with locale-aware numbers. */
  actualText: string;
}

export interface SimulationCallout {
  tone: SimulationCalloutTone;
  title: string;
  body: string;
}

export interface SimulationEmpty {
  title: string;
  hint: string;
}

export interface SimulationView {
  objective: SimulationObjective;
  ranked: RankedCandidate[];
  rows: SimulationRow[];
  /** null when there is nothing to reorder. */
  callout: SimulationCallout | null;
  empty: SimulationEmpty | null;
  ruleLead: string;
  ruleBody: string;
  ruleBox: string;
}

export interface SimulationContext {
  locale: string;
  t: TranslateFunction;
}

function rowRole(index: number, tier: SteadyTier): SimulationRole {
  if (index === 0) return 'primary';
  if (tier.rank === 0) return 'relay';
  if (tier.rank === 1) return 'watch';
  return 'reserve';
}

/**
 * Compose the whole what-if drawer view for a route and objective. Candidate eligibility
 * and ordering are pure; this adds localized role labels, real/probe-only facts, the
 * coverage callout and the empty state for zero candidates.
 */
export function buildSimulation(
  route: RoutingSnapshotRoute,
  objective: SimulationObjective,
  ctx: SimulationContext,
): SimulationView {
  const { locale, t } = ctx;
  const num = (value: number): string => formatNumber(value, locale);
  const ranked = rankEligibleLanes(route, objective);

  const priority = commonPriority(route);
  const level =
    priority === 'mixed'
      ? t('routingTower:sim.rule.levelMixed')
      : priority === null
        ? DASH
        : formatNumber(priority, locale);
  const ruleBox = t('routingTower:sim.rule.box', {
    strategy: route.strategy,
    level,
  });
  // Literal t() calls per objective keep every copy key statically verifiable.
  const ruleLead =
    objective === 'steady'
      ? t('routingTower:sim.rule.steady.lead')
      : objective === 'price'
        ? t('routingTower:sim.rule.price.lead')
        : t('routingTower:sim.rule.fast.lead');
  const ruleBody =
    objective === 'steady'
      ? t('routingTower:sim.rule.steady.body')
      : objective === 'price'
        ? t('routingTower:sim.rule.price.body')
        : t('routingTower:sim.rule.fast.body');

  if (ranked.length === 0) {
    const hasTraffic = route.demand.total > 0;
    const emptyTitle = hasTraffic
      ? t('routingTower:sim.empty.noCandidateTitle')
      : t('routingTower:sim.empty.noTrafficTitle');
    const emptyHint = hasTraffic
      ? t('routingTower:sim.empty.noCandidateHint', { lanes: num(route.lanes.length) })
      : t('routingTower:sim.empty.noTrafficHint', { lanes: num(route.lanes.length) });
    return {
      objective,
      ranked,
      rows: [],
      callout: null,
      empty: { title: emptyTitle, hint: emptyHint },
      ruleLead,
      ruleBody,
      ruleBox,
    };
  }

  const rows: SimulationRow[] = ranked.map((candidate, index) => {
    const { lane, tier } = candidate;
    const role = rowRole(index, tier);
    const roleLabel =
      role === 'primary'
        ? t('routingTower:sim.role.primary')
        : role === 'relay'
          ? t('routingTower:sim.role.relay')
          : role === 'watch'
            ? t('routingTower:sim.role.watch')
            : t('routingTower:sim.role.reserve');
    const tierTitle =
      tier.rank === 0
        ? t('routingTower:sim.tier.main')
        : tier.rank === 1
          ? t('routingTower:sim.tier.observe')
          : t('routingTower:sim.tier.reserve');
    const actual = lane.actual;
    const actualText =
      actual.attempts > 0
        ? t('routingTower:sim.actual.observed', {
            attempts: num(actual.attempts),
            pct: formatCompletionPct(actual.completionPct),
            ttft:
              actual.p50TtftMs === null || actual.p50TtftMs === undefined
                ? DASH
                : formatSeconds(actual.p50TtftMs),
          })
        : t('routingTower:sim.actual.zero');
    return {
      lane,
      tier,
      position: String(index + 1).padStart(2, '0'),
      role,
      roleLabel,
      tierTitle,
      actualText,
    };
  });

  const lanes = ranked.map((candidate) => candidate.lane);
  const tokenIds = new Set(lanes.map((lane) => lane.tokenId));
  const accountIds = new Set(lanes.map((lane) => lane.accountId));
  const accountNames = Array.from(new Set(lanes.map((lane) => lane.account)));
  const withFlow = lanes.filter((lane) => lane.actual.attempts > 0).length;
  const withoutFlow = ranked.length - withFlow;
  const enumeration = t('routingTower:common.enumeration');
  const total = num(ranked.length);
  const flow = num(withFlow);
  const noFlow = num(withoutFlow);
  const keyCount = num(tokenIds.size);
  const accountCount = num(accountIds.size);

  let callout: SimulationCallout;
  if (accountIds.size === 1) {
    callout = {
      tone: 'warn',
      title: t('routingTower:sim.callout.oneAccount.title'),
      body: t('routingTower:sim.callout.oneAccount.body', {
        tokens: lanes.map((lane) => lane.tokenName).join(enumeration),
        accounts: accountNames.join(enumeration),
        keys: keyCount,
      }),
    };
  } else if (withFlow <= 1) {
    callout = {
      tone: 'warn',
      title: t('routingTower:sim.callout.lowFlow.title'),
      body: t('routingTower:sim.callout.lowFlow.body', {
        total,
        withFlow: flow,
        withoutFlow: noFlow,
      }),
    };
  } else if (objective === 'price') {
    const knownRates = lanes
      .map((lane) => lane.rate)
      .filter((rate): rate is number => rate !== null && rate !== undefined && Number.isFinite(rate));
    const minRate = knownRates.length > 0 ? Math.min(...knownRates) : null;
    callout = {
      tone: 'info',
      title: t('routingTower:sim.callout.price.title'),
      body:
        minRate === null
          ? t('routingTower:sim.callout.price.bodyNoRate', { withFlow: flow })
          : t('routingTower:sim.callout.price.body', {
              rate: formatMultiplier(minRate),
              withFlow: flow,
            }),
    };
  } else {
    callout = {
      tone: 'good',
      title: t('routingTower:sim.callout.good.title'),
      body: t('routingTower:sim.callout.good.body', {
        total,
        keys: keyCount,
        accounts: accountCount,
        withFlow: flow,
        withoutFlow: noFlow,
      }),
    };
  }

  return {
    objective,
    ranked,
    rows,
    callout,
    empty: null,
    ruleLead,
    ruleBody,
    ruleBox,
  };
}

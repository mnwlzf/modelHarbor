// FR-UI-011 / Harbor Brief: pure view-model helpers for the runtime overview.
// Unknown stays null; only bounded ratios are converted to Number for SVG/CSS geometry.

import type {
  ConsumptionFreshness,
  RequestSummary,
  RoutingHourlyPoint,
  RoutingProbeEvent,
  RoutingSnapshot,
  RoutingSnapshotOverview,
  RoutingSnapshotRoute,
  RoutingSnapshotSite,
} from '../../api/types.ts';

export type OverviewRange = 'today' | 'week';

export type GreetingKey = 'morning' | 'afternoon' | 'evening' | 'night';

/** Business timezone decides the greeting, never the browser's local clock. */
export function businessHour(timeZone: string, at: Date = new Date()): number {
  try {
    const hour = new Intl.DateTimeFormat('en-US', {
      timeZone, hour: 'numeric', hourCycle: 'h23',
    }).format(at);
    const parsed = Number.parseInt(hour, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

export function greetingKey(hour: number): GreetingKey {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'night';
}

export interface RequestSummaryView {
  total: number | null;
  succeeded: number | null;
  failed: number | null;
  outcomeUnknown: number | null;
  cancelled: number | null;
  running: number | null;
  other: number | null;
  nonSuccess: number | null;
  /** Bounded 0..100 geometry only; displayed text uses formatPercentFloor. */
  successRatePct: number | null;
}

/** FR-UI-011: request totals and success come from one summary payload; absent buckets mean real zero. */
export function summarizeRequests(summary: RequestSummary | undefined): RequestSummaryView {
  if (!summary) {
    return {
      total: null, succeeded: null, failed: null, outcomeUnknown: null,
      cancelled: null, running: null, other: null, nonSuccess: null, successRatePct: null,
    };
  }
  const total = summary.total;
  const succeeded = summary.byStatus.succeeded ?? 0;
  const failed = summary.byStatus.failed ?? 0;
  const outcomeUnknown = summary.byStatus.outcome_unknown ?? 0;
  const cancelled = summary.byStatus.cancelled ?? 0;
  const running = summary.byStatus.running ?? 0;
  const nonSuccess = Math.max(0, total - succeeded);
  const other = Math.max(0, nonSuccess - failed - outcomeUnknown - cancelled - running);
  return {
    total, succeeded, failed, outcomeUnknown, cancelled, running, other, nonSuccess,
    successRatePct: total > 0 ? Math.min(100, Math.max(0, (succeeded / total) * 100)) : null,
  };
}

/** Inclusive business-day window; week = today plus the previous six business days. */
export function rangeStart(today: string, range: OverviewRange): string {
  if (range === 'today') return today;
  const [year, month, day] = today.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - 6);
  return date.toISOString().slice(0, 10);
}

export interface HourlySeries {
  rows: RoutingHourlyPoint[];
  total: number;
  succeeded: number;
  nonSuccess: number;
  successRatePct: number | null;
}

/**
 * Routing snapshot hourly points are already bucketed in the business timezone.
 * Today uses the MM-DD prefix from the business-day key; week uses the full 7d snapshot.
 */
export function hourlySeries(
  points: readonly RoutingHourlyPoint[],
  range: OverviewRange,
  today: string,
): HourlySeries {
  const dayPrefix = today.slice(5);
  const rows = range === 'today' ? points.filter((point) => point.hour.startsWith(dayPrefix)) : [...points];
  let total = 0;
  let succeeded = 0;
  for (const row of rows) {
    total += row.total;
    succeeded += row.succeeded;
  }
  return {
    rows, total, succeeded,
    nonSuccess: Math.max(0, total - succeeded),
    successRatePct: total > 0 ? Math.min(100, Math.max(0, (succeeded / total) * 100)) : null,
  };
}

export interface HourAxisLabel {
  index: number;
  text: string;
}

/** Sparse x-axis labels: every other hour for today, one centred label per day for week. */
export function hourlyAxisLabels(
  rows: readonly RoutingHourlyPoint[],
  range: OverviewRange,
): HourAxisLabel[] {
  if (rows.length === 0) return [];
  if (range === 'today') {
    const labels: HourAxisLabel[] = [];
    rows.forEach((row, index) => {
      if (index % 2 === 0 || index === rows.length - 1) {
        labels.push({ index, text: `${row.hour.slice(-5, -3)}:00` });
      }
    });
    return labels;
  }
  const groups = new Map<string, [number, number]>();
  rows.forEach((row, index) => {
    const day = row.hour.slice(0, 5);
    const current = groups.get(day);
    if (current) current[1] = index;
    else groups.set(day, [index, index]);
  });
  return [...groups.entries()].map(([day, [first, last]]) => ({
    index: Math.floor((first + last) / 2),
    text: day.replace('-', '/'),
  }));
}

export function clampPercent(value: number | null): number {
  if (value === null || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export function ratioPercent(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return clampPercent((numerator / denominator) * 100);
}

export type ProbeKey = 'passed' | 'pending' | 'retry' | 'failed';

export interface ProbeSlice {
  key: ProbeKey;
  count: number;
  sharePct: number | null;
}

/** Raw probe buckets are disjoint and sum to overview.probes; categories keep their API spelling. */
export function probeSlices(overview: RoutingSnapshotOverview | undefined): ProbeSlice[] {
  if (!overview) return [];
  const raw: Array<[ProbeKey, number]> = [
    ['passed', overview.probesPassed],
    ['pending', overview.probesPending],
    ['retry', overview.probesRetry],
    ['failed', overview.probesFailed],
  ];
  return raw.map(([key, count]) => ({
    key, count, sharePct: ratioPercent(count, overview.probes),
  }));
}

export type SiteTone = 'ok' | 'warn' | 'off';

/** Site-level evidence summary. Disabled/empty supply is never painted as a failure of a healthy site. */
export function siteTone(site: RoutingSnapshotSite): SiteTone {
  if (!site.enabled || !site.accounts) return 'off';
  return site.passed > 0 ? 'ok' : 'warn';
}

export interface SiteRouteLoad {
  route: RoutingSnapshotRoute;
  lanes: number;
  attempts: number;
  succeeded: number;
  successRatePct: number | null;
}

/** All routes with at least one channel on this site, ordered by observed attempts on that site. */
export function siteRouteLoads(snapshot: RoutingSnapshot | undefined, siteName: string): SiteRouteLoad[] {
  if (!snapshot) return [];
  return snapshot.routes
    .map((route) => {
      const lanes = route.lanes.filter((lane) => lane.site === siteName);
      const attempts = lanes.reduce((sum, lane) => sum + lane.actual.attempts, 0);
      const succeeded = lanes.reduce((sum, lane) => sum + lane.actual.succeeded, 0);
      return {
        route, lanes: lanes.length, attempts, succeeded,
        successRatePct: attempts > 0 ? (succeeded / attempts) * 100 : null,
      };
    })
    .filter((row) => row.lanes > 0)
    .sort((a, b) => b.attempts - a.attempts || b.lanes - a.lanes || a.route.id - b.route.id);
}

export function siteProbeEvents(
  snapshot: RoutingSnapshot | undefined,
  siteName: string,
  limit = 5,
): RoutingProbeEvent[] {
  if (!snapshot) return [];
  return snapshot.recentProbeEvents.filter((event) => event.site === siteName).slice(0, limit);
}

export interface BillingAge {
  amount: number;
  unit: 'minutes' | 'hours' | 'days';
}

/** Human-readable age buckets; caller formats the number and localizes the unit. */
export function billingAge(minutes: number | null | undefined): BillingAge | null {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return null;
  if (minutes < 60) return { amount: Math.round(minutes), unit: 'minutes' };
  if (minutes < 1440) return { amount: Math.round((minutes / 60) * 10) / 10, unit: 'hours' };
  return { amount: Math.round((minutes / 1440) * 10) / 10, unit: 'days' };
}

export function pendingSplitPercent(freshness: ConsumptionFreshness | undefined): {
  normalPct: number;
  failedPct: number;
} | null {
  if (!freshness) return null;
  const total = freshness.normalPendingRows + freshness.upstreamFailedPendingRows;
  if (total <= 0) return null;
  const normalPct = clampPercent((freshness.normalPendingRows / total) * 100);
  return { normalPct, failedPct: 100 - normalPct };
}

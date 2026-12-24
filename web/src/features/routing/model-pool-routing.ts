// FR-UI-013 / FR-UI-034: shared contract for the model pool & routing cockpit.
// Tower and Atlas consume the same immutable read-only snapshot and share one selected
// model; neither view calls an upstream or writes configuration.
import type {
  RoutingLaneEvidence,
  RoutingSnapshot,
  RoutingSnapshotLane,
  RoutingSnapshotRoute,
  RoutingWindow,
} from '@/api/types';

// Keep this module free of runtime `@/` imports so node --test can load it (and
// the pure view models that import it) without the Vite alias resolver.
const DASH = '—';

export type RoutingView = 'tower' | 'atlas';

// FR-UI-034 / DEC-044: traffic window. 7d is the default so the page never scans the
// whole request history on first paint; unknown URL values fall back to the default.
export const ROUTING_WINDOWS: readonly RoutingWindow[] = ['7d', '30d', 'all'];

export function parseRoutingWindow(raw: string | null | undefined): RoutingWindow {
  return raw === '30d' || raw === 'all' ? raw : '7d';
}

export interface RoutingSelectOptions {
  /** Which view originated the selection; the shell keeps URL state in sync. */
  source?: RoutingView;
}

export interface RoutingViewSharedProps {
  snapshot: RoutingSnapshot;
  selectedRouteName: string;
  onSelectRoute: (routeName: string, options?: RoutingSelectOptions) => void;
}

export interface RoutingTowerProps extends RoutingViewSharedProps {
  simulationOpen: boolean;
  onCloseSimulation: () => void;
  onManageRoute?: (routeId: number) => void;
  /** Legacy ?search= deep links from global search seed the route search box. */
  initialSearch?: string;
}

export interface RoutingAtlasProps extends RoutingViewSharedProps {
  /** Incremented by the shell when "reset view" is pressed in either view. */
  resetSignal: number;
  /**
   * Ask the shell to reset the shared selection to the highest-demand route.
   * Atlas calls this from its "reset view" button; the shell then increments
   * resetSignal so the view resets even when the default route was already selected.
   */
  onResetView: () => void;
}

/** Routes with real demand first; ties fall back to the stable route id. */
export function sortedRoutesByDemand(routes: readonly RoutingSnapshotRoute[]): RoutingSnapshotRoute[] {
  return routes
    .slice()
    .sort((a, b) => b.demand.total - a.demand.total || a.id - b.id);
}

export function routesWithTraffic(routes: readonly RoutingSnapshotRoute[]): RoutingSnapshotRoute[] {
  return sortedRoutesByDemand(routes.filter((route) => route.demand.total > 0));
}

/** Default route of both views: highest real demand (id ascending on a tie). */
export function defaultRouteName(snapshot: RoutingSnapshot): string {
  return sortedRoutesByDemand(snapshot.routes)[0]?.name ?? '';
}

export function findRouteByName(
  snapshot: RoutingSnapshot,
  name: string,
): RoutingSnapshotRoute | undefined {
  return snapshot.routes.find((route) => route.name === name);
}

export function laneAllPassed(lane: RoutingSnapshotLane): boolean {
  const evidence = Object.values(lane.evidence ?? {});
  return evidence.length > 0 && evidence.every((item) => item !== null && item.status === 'passed');
}

export type LaneSupplyState = 'ready' | 'partial' | 'disabled' | 'stopped';

/** Supply-side lane state; mirrors the approved cockpit derivation. */
export function laneSupplyState(lane: RoutingSnapshotLane): LaneSupplyState {
  if (!lane.tokenEnabled) return 'stopped';
  if (!lane.enabled) return 'disabled';
  if (!laneAllPassed(lane)) return 'partial';
  return 'ready';
}

export function laneEvidenceEntries(
  lane: RoutingSnapshotLane,
): Array<[string, RoutingLaneEvidence | null]> {
  return Object.entries(lane.evidence ?? {});
}

/**
 * Multiplier display: unknown stays a dash; real values keep at least two decimals and
 * preserve extra significant decimals (0.05×, 1.00×, 0.125×). A multiplier is never USD.
 */
export function formatMultiplier(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return DASH;
  const trimmed = Number(rate).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  const decimals = (trimmed.split('.')[1] ?? '').length;
  return `${Number(rate).toFixed(Math.max(2, decimals))}×`;
}

/** Completion percentages trim trailing ".0" (100%, 98.5%); unknown is a dash. */
export function formatCompletionPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return DASH;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(1))}%`;
}

/** Compact latency: "7.5s", "3.0s"; a real 0 ms is shown as 0.00s, unknown as dash. */
export function formatSeconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatSecondsPrecise(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** A multiplier chip is highlighted only when both the rate and the cap are known. */
export function isRateAboveCap(
  rate: number | null | undefined,
  cap: number | null | undefined,
): boolean {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return false;
  if (cap === null || cap === undefined || !Number.isFinite(cap)) return false;
  return rate > cap;
}

const SITE_COLOR_VARS = [
  'var(--mh-chart-1)',
  'var(--mh-chart-2)',
  'var(--mh-chart-3)',
  'var(--mh-chart-4)',
  'var(--mh-chart-5)',
  'var(--mh-status-info)',
  'var(--mh-status-warning)',
  'var(--mh-status-success)',
] as const;

// Shared stable site palette: same site id gets the same color in Tower and Atlas,
// derived from the theme tokens so light and dark modes stay legible.
export function siteColor(snapshot: RoutingSnapshot, siteId: number): string {
  const ordered = snapshot.sites.slice().sort((a, b) => a.id - b.id);
  const index = ordered.findIndex((site) => site.id === siteId);
  if (index < 0) return 'var(--mh-text-tertiary)';
  return SITE_COLOR_VARS[index % SITE_COLOR_VARS.length];
}

const REASON_COLOR_VARS: Record<string, string> = {
  eligible: 'var(--mh-status-success)',
  effective_rate_above_maximum: 'var(--mh-status-warning)',
  evidence_failed: 'var(--mh-chart-4)',
  upstream_status_expired: 'var(--mh-text-tertiary)',
  protocol_conversion_unsupported: 'var(--mh-chart-3)',
};

export function reasonColor(reason: string): string {
  return REASON_COLOR_VARS[reason] ?? 'var(--mh-text-tertiary)';
}

export function siteInitials(siteName: string): string {
  const trimmed = siteName.trim();
  return trimmed ? [...trimmed].slice(0, 2).join('') : '?';
}

export function shortenName(name: string, max = 16): string {
  if (name.length <= max) return name;
  return `${name.slice(0, Math.max(1, max - 1))}…`;
}

/** Convert an ISO timestamp to the business zone's parts without a date library plugin. */
export function zonedParts(
  iso: string | null | undefined,
  timeZone: string,
): { year: string; month: string; day: string; hour: string; minute: string; second: string } | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const pick = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value ?? '';
    return {
      year: pick('year'),
      month: pick('month'),
      day: pick('day'),
      hour: pick('hour'),
      minute: pick('minute'),
      second: pick('second'),
    };
  } catch {
    return null;
  }
}

export function formatZoneTime(iso: string | null | undefined, timeZone: string, seconds = false): string {
  const parts = zonedParts(iso, timeZone);
  if (!parts) return DASH;
  return `${parts.hour}:${parts.minute}${seconds ? `:${parts.second}` : ''}`;
}

export function formatZoneDateTime(
  iso: string | null | undefined,
  timeZone: string,
  seconds = false,
): string {
  const parts = zonedParts(iso, timeZone);
  if (!parts) return DASH;
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}${seconds ? `:${parts.second}` : ''}`;
}

// FR-UI-013 / FR-UI-034: pure view model for the Pool Atlas view.
//
// Everything here is deterministic and side-effect free: SVG geometry, highlight
// sets, focus/layer state transitions and the data-driven inspector inputs. The
// component layer only renders these values and translates copy. No runtime `@/`
// imports live here so `node --test` can load the module directly; shared cockpit
// helpers are imported from the sibling contract module through a relative `.ts`
// specifier.
import type {
  RoutingSnapshot,
  RoutingSnapshotAccount,
  RoutingSnapshotLane,
  RoutingSnapshotRoute,
  RoutingSnapshotSite,
  RoutingSnapshotToken,
} from '../../../api/types.ts';
import { DASH, formatNumber, formatUsdValue } from '../../../lib/format.ts';
import {
  defaultRouteName,
  findRouteByName,
  formatCompletionPct,
  formatMultiplier,
  formatSeconds,
  formatZoneDateTime,
  laneSupplyState,
  routesWithTraffic,
  shortenName,
  siteColor,
  sortedRoutesByDemand,
} from '../model-pool-routing.ts';
import type { LaneSupplyState } from '../model-pool-routing.ts';

export {
  DASH,
  formatCompletionPct,
  formatMultiplier,
  formatSeconds,
  formatZoneDateTime,
  formatUsdValue,
  laneSupplyState,
  shortenName,
  siteColor,
};

/**
 * Account snapshot amounts displayed as USD with two decimals (the approved
 * cockpit's `$991.61` / `$0.39` shape). Unknown stays a dash; a real zero stays
 * `$0.00`; tiny non-zero amounts keep the formatter's "<$0.01" bound instead of
 * collapsing to zero. No arithmetic is ever performed on the amount.
 */
export function formatUsdAmount(value: number | null | undefined, locale: string): string {
  return formatUsdValue(value, locale, { minFractionDigits: 2, maxFractionDigits: 2 });
}

// ── Layout constants (SVG user units, viewBox 0 0 860 620) ─────────────────────

export const ATLAS_VIEWBOX = { width: 860, height: 620 } as const;

export const DEMAND_LAYOUT = {
  top: 27,
  height: 568,
  gapLeft: 12,
  gapRight: 10,
  xLeft: 124,
  xRight: 692,
  nodeWidth: 15,
  ribbonStartX: 140,
  ribbonEndX: 692,
  labelLeftX: 112,
  labelRightX: 724,
} as const;

export const SUPPLY_LAYOUT = {
  top: 29,
  height: 563,
  gapLeft: 8,
  gapRight: 3,
  xLeft: 126,
  xRight: 692,
  nodeWidth: 13,
  siteBase: 8,
  routeBase: 4,
  pathStartX: 140,
  pathEndX: 692,
  labelLeftX: 114,
  labelRightX: 718,
} as const;

/**
 * Destination palette for real-traffic models, in the same order as the shared
 * site palette: five chart tokens followed by the semantic info / warning /
 * success tokens. Only real-traffic models take a color; zero-traffic models
 * fall back to the neutral tertiary text token.
 */
export const ROUTE_COLOR_VARS = [
  'var(--mh-chart-1)',
  'var(--mh-chart-2)',
  'var(--mh-chart-3)',
  'var(--mh-chart-4)',
  'var(--mh-status-info)',
  'var(--mh-status-warning)',
  'var(--mh-status-success)',
] as const;

export const ROUTE_NEUTRAL_COLOR = 'var(--mh-text-tertiary)';

// ── Formatting (unknown stays a dash, a real zero stays zero) ──────────────────

/** Locale-aware integer/count. `null`/`undefined`/non-finite → dash; `0` → "0". */
export function formatCount(value: number | null | undefined, locale: string): string {
  return formatNumber(value, locale);
}

/** Percentage-of-total rounded to one decimal; zero denominator → unknown. */
export function sharePct(part: number | null | undefined, total: number | null | undefined): number | null {
  if (part === null || part === undefined || total === null || total === undefined) return null;
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null;
  return Math.round((100 * part / total) * 10) / 10;
}

/** One-decimal share text ("66.9%", "3.0%"); unknown → dash. */
export function formatSharePct(pct: number | null | undefined, locale: string): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return DASH;
  return `${formatNumber(pct, locale, 1)}%`;
}

const ASCII_ADVANCE = 0.55;
const WIDE_ADVANCE = 1;

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

/**
 * Truncate a graph label so its estimated advance width fits the column budget.
 * ASCII glyphs use the monospace advance (0.55em), CJK/emoji use 1em. The full
 * name always remains available through the tooltip, aria-label and inspector.
 */
export function fitTextWidth(text: string, maxPx: number, fontSize: number): string {
  if (!text) return '';
  const ellipsis = '…';
  const ellipsisWidth = fontSize * WIDE_ADVANCE;
  const widthOf = (ch: string) => fontSize * (isWideCodePoint(ch.codePointAt(0) ?? 0) ? WIDE_ADVANCE : ASCII_ADVANCE);
  const chars = [...text];
  let total = 0;
  for (const ch of chars) total += widthOf(ch);
  if (total <= maxPx) return text;
  let used = 0;
  let out = '';
  for (const ch of chars) {
    const w = widthOf(ch);
    if (used + w + ellipsisWidth > maxPx) break;
    out += ch;
    used += w;
  }
  return `${out}${ellipsis}`;
}

// ── Colors ────────────────────────────────────────────────────────────────────

/**
 * Destination color for a model: active routes rank by real demand (the same
 * order as the shared `routesWithTraffic`), cycling through ROUTE_COLOR_VARS.
 * Zero-traffic or unknown routes use the neutral token. Mirrors the approved
 * cockpit, but resolves through theme CSS variables so light/dark follow tokens.
 */
export function routeColor(snapshot: RoutingSnapshot, routeId: number): string {
  const ordered = routesWithTraffic(snapshot.routes);
  const index = ordered.findIndex((route) => route.id === routeId);
  if (index < 0) return ROUTE_NEUTRAL_COLOR;
  return ROUTE_COLOR_VARS[index % ROUTE_COLOR_VARS.length];
}

// ── Demand layer model ────────────────────────────────────────────────────────

export interface DemandEdge {
  channelId: number;
  tokenId: number;
  routeId: number;
  siteId: number;
  attempts: number;
  /** 1 + √attempts: keeps a single attempt visible next to a huge flow. */
  weight: number;
  /** Ribbon thickness in viewBox units. */
  h: number;
  sy: number;
  ty: number;
  token: RoutingSnapshotToken;
  route: RoutingSnapshotRoute;
  lane: RoutingSnapshotLane;
}

export interface DemandTokenNode {
  id: number;
  token: RoutingSnapshotToken;
  name: string;
  siteId: number;
  siteName: string;
  attempts: number;
  effectiveRate: number | null;
  y: number;
  h: number;
  edges: DemandEdge[];
}

export interface DemandRouteNode {
  id: number;
  route: RoutingSnapshotRoute;
  name: string;
  total: number;
  completionPct: number | null;
  servedLanes: number;
  y: number;
  h: number;
  edges: DemandEdge[];
}

export interface AtlasDemandModel {
  tokens: DemandTokenNode[];
  routes: DemandRouteNode[];
  edges: DemandEdge[];
  totalAttempts: number;
  totalWeight: number;
  scale: number;
  empty: boolean;
}

const EMPTY_DEMAND: AtlasDemandModel = {
  tokens: [],
  routes: [],
  edges: [],
  totalAttempts: 0,
  totalWeight: 0,
  scale: 0,
  empty: true,
};

const finiteOr = (value: number | null | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/**
 * Real-traffic layer: only keys that actually served attempts and models with
 * real demand appear; a node without an incident real-flow lane is omitted so
 * every rendered height equals the sum of its ribbon weights.
 */
export function buildDemandModel(snapshot: RoutingSnapshot): AtlasDemandModel {
  const routes = routesWithTraffic(snapshot.routes);
  const supplyingTokens = snapshot.tokens
    .filter((token) => token.attempts > 0)
    .sort((a, b) => b.attempts - a.attempts || a.id - b.id);
  const tokenById = new Map(supplyingTokens.map((token) => [token.id, token]));

  const edges: DemandEdge[] = [];
  for (const route of routes) {
    for (const lane of route.lanes ?? []) {
      const attempts = finiteOr(lane.actual?.attempts, 0);
      if (attempts <= 0) continue;
      const token = tokenById.get(lane.tokenId);
      if (!token) continue;
      edges.push({
        channelId: lane.channelId,
        tokenId: lane.tokenId,
        routeId: route.id,
        siteId: lane.siteId,
        attempts,
        weight: 1 + Math.sqrt(attempts),
        h: 0,
        sy: 0,
        ty: 0,
        token,
        route,
        lane,
      });
    }
  }
  if (edges.length === 0) return { ...EMPTY_DEMAND };

  const tokens = supplyingTokens.filter((token) => edges.some((edge) => edge.tokenId === token.id));
  const routesWithEdges = routes.filter((route) => edges.some((edge) => edge.routeId === route.id));
  const totalWeight = edges.reduce((sum, edge) => sum + edge.weight, 0);
  const totalAttempts = edges.reduce((sum, edge) => sum + edge.attempts, 0);
  const availableLeft = DEMAND_LAYOUT.height - DEMAND_LAYOUT.gapLeft * Math.max(0, tokens.length - 1);
  const availableRight = DEMAND_LAYOUT.height - DEMAND_LAYOUT.gapRight * Math.max(0, routesWithEdges.length - 1);
  const scale = totalWeight > 0 ? Math.max(0, Math.min(availableLeft, availableRight) / totalWeight) : 0;

  let y = DEMAND_LAYOUT.top;
  const tokenNodes: DemandTokenNode[] = tokens.map((token) => {
    const own = edges.filter((edge) => edge.tokenId === token.id);
    const height = Math.max(2, own.reduce((sum, edge) => sum + edge.weight * scale, 0));
    const node: DemandTokenNode = {
      id: token.id,
      token,
      name: token.name,
      siteId: token.siteId,
      siteName: token.site,
      attempts: token.attempts,
      effectiveRate: token.effectiveRate,
      y,
      h: height,
      edges: own,
    };
    y += height + DEMAND_LAYOUT.gapLeft;
    return node;
  });

  y = DEMAND_LAYOUT.top;
  const routeNodes: DemandRouteNode[] = routesWithEdges.map((route) => {
    const own = edges.filter((edge) => edge.routeId === route.id);
    const height = Math.max(2, own.reduce((sum, edge) => sum + edge.weight * scale, 0));
    const node: DemandRouteNode = {
      id: route.id,
      route,
      name: route.name,
      total: route.demand.total,
      completionPct: route.demand.completionPct,
      servedLanes: (route.lanes ?? []).filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0).length,
      y,
      h: height,
      edges: own,
    };
    y += height + DEMAND_LAYOUT.gapRight;
    return node;
  });

  const leftById = new Map(tokenNodes.map((node) => [node.id, node]));
  const rightById = new Map(routeNodes.map((node) => [node.id, node]));

  for (const edge of edges) edge.h = edge.weight * scale;

  // Slices are ordered by the opposite node's top y to avoid needless crossings.
  for (const node of tokenNodes) {
    let offset = 0;
    const ordered = node.edges
      .slice()
      .sort((a, b) => (rightById.get(a.routeId)?.y ?? 0) - (rightById.get(b.routeId)?.y ?? 0) || a.channelId - b.channelId);
    for (const edge of ordered) {
      edge.sy = node.y + offset;
      offset += edge.h;
    }
    node.edges = ordered;
  }
  for (const node of routeNodes) {
    let offset = 0;
    const ordered = node.edges
      .slice()
      .sort((a, b) => (leftById.get(a.tokenId)?.y ?? 0) - (leftById.get(b.tokenId)?.y ?? 0) || a.channelId - b.channelId);
    for (const edge of ordered) {
      edge.ty = node.y + offset;
      offset += edge.h;
    }
    node.edges = ordered;
  }

  return {
    tokens: tokenNodes,
    routes: routeNodes,
    edges,
    totalAttempts,
    totalWeight,
    scale,
    empty: false,
  };
}

const round2 = (value: number): number => (Number.isFinite(value) ? Math.round(value * 100) / 100 : 0);

/** Closed ribbon path between the left key column and the right model column. */
export function demandRibbonPath(edge: Pick<DemandEdge, 'sy' | 'ty' | 'h'>): string {
  const x1 = DEMAND_LAYOUT.ribbonStartX;
  const x2 = DEMAND_LAYOUT.ribbonEndX;
  const xm = (x1 + x2) / 2;
  const sy = edge.sy;
  const ty = edge.ty;
  const h = edge.h;
  return [
    `M${round2(x1)},${round2(sy)}`,
    `C${round2(xm)},${round2(sy)} ${round2(xm)},${round2(ty)} ${round2(x2)},${round2(ty)}`,
    `L${round2(x2)},${round2(ty + h)}`,
    `C${round2(xm)},${round2(ty + h)} ${round2(xm)},${round2(sy + h)} ${round2(x1)},${round2(sy + h)}`,
    'Z',
  ].join(' ');
}

// ── Supply layer model ────────────────────────────────────────────────────────

export interface SupplySiteNode {
  id: number;
  site: RoutingSnapshotSite;
  name: string;
  lanes: number;
  attempts: number;
  y: number;
  h: number;
}

export interface SupplyRouteNode {
  id: number;
  route: RoutingSnapshotRoute;
  name: string;
  total: number;
  laneCount: number;
  active: boolean;
  y: number;
  h: number;
}

export interface SupplyEdge {
  key: string;
  siteId: number;
  routeId: number;
  count: number;
  lanes: RoutingSnapshotLane[];
  site: RoutingSnapshotSite;
  route: RoutingSnapshotRoute;
  demand: number;
  activeLanes: number;
  sy: number;
  ty: number;
  width: number;
}

export interface AtlasSupplyModel {
  sites: SupplySiteNode[];
  routes: SupplyRouteNode[];
  edges: SupplyEdge[];
  laneTotal: number;
  scaleLeft: number;
  scaleRight: number;
  disabledKeyLanes: number;
  empty: boolean;
}

const EMPTY_SUPPLY: AtlasSupplyModel = {
  sites: [],
  routes: [],
  edges: [],
  laneTotal: 0,
  scaleLeft: 0,
  scaleRight: 0,
  disabledKeyLanes: 0,
  empty: true,
};

/**
 * In-pool supply layer: every site (also zero-lane sites) on the left, every
 * route (also zero-traffic routes, dimmed) on the right. Each lane is aggregated
 * into one site→route edge; node heights and line widths scale with lane counts.
 */
export function buildSupplyModel(snapshot: RoutingSnapshot): AtlasSupplyModel {
  const siteList = snapshot.sites.slice().sort((a, b) => b.lanes - a.lanes || a.id - b.id);
  const routeList = sortedRoutesByDemand(snapshot.routes);
  const siteById = new Map(siteList.map((site) => [site.id, site]));
  const laneTotal = routeList.reduce((sum, route) => sum + (route.lanes ?? []).length, 0);

  const edges: SupplyEdge[] = [];
  for (const route of snapshot.routes) {
    const bySite = new Map<number, RoutingSnapshotLane[]>();
    for (const lane of route.lanes ?? []) {
      const bucket = bySite.get(lane.siteId);
      if (bucket) bucket.push(lane);
      else bySite.set(lane.siteId, [lane]);
    }
    for (const [siteId, lanes] of bySite) {
      const site = siteById.get(siteId);
      if (!site) continue;
      edges.push({
        key: `${siteId}:${route.id}`,
        siteId,
        routeId: route.id,
        count: lanes.length,
        lanes,
        site,
        route,
        demand: route.demand.total,
        activeLanes: lanes.filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0).length,
        sy: 0,
        ty: 0,
        width: 0,
      });
    }
  }

  const disabledKeyLanes = snapshot.routes.reduce(
    (sum, route) => sum + (route.lanes ?? []).filter((lane) => !lane.tokenEnabled).length,
    0,
  );

  if (siteList.length === 0 && routeList.length === 0) {
    return { ...EMPTY_SUPPLY, disabledKeyLanes };
  }

  // With zero in-pool lanes every node keeps only its base height and no line is
  // drawn; the layer reveals an honest empty state instead of dividing by zero.
  const scaleLeft = laneTotal > 0
    ? Math.max(
        0,
        (SUPPLY_LAYOUT.height - SUPPLY_LAYOUT.gapLeft * (siteList.length - 1) - SUPPLY_LAYOUT.siteBase * siteList.length) / laneTotal,
      )
    : 0;
  const scaleRight = laneTotal > 0
    ? Math.max(
        0,
        (SUPPLY_LAYOUT.height - SUPPLY_LAYOUT.gapRight * (routeList.length - 1) - SUPPLY_LAYOUT.routeBase * routeList.length) / laneTotal,
      )
    : 0;

  let y = SUPPLY_LAYOUT.top;
  const siteNodes: SupplySiteNode[] = siteList.map((site) => {
    const height = SUPPLY_LAYOUT.siteBase + Math.max(0, site.lanes) * scaleLeft;
    const node: SupplySiteNode = {
      id: site.id,
      site,
      name: site.name,
      lanes: site.lanes,
      attempts: site.attempts,
      y,
      h: height,
    };
    y += height + SUPPLY_LAYOUT.gapLeft;
    return node;
  });

  y = SUPPLY_LAYOUT.top;
  const routeNodes: SupplyRouteNode[] = routeList.map((route) => {
    const laneCount = (route.lanes ?? []).length;
    const height = SUPPLY_LAYOUT.routeBase + laneCount * scaleRight;
    const node: SupplyRouteNode = {
      id: route.id,
      route,
      name: route.name,
      total: route.demand.total,
      laneCount,
      active: route.demand.total > 0,
      y,
      h: height,
    };
    y += height + SUPPLY_LAYOUT.gapRight;
    return node;
  });

  const leftById = new Map(siteNodes.map((node) => [node.id, node]));
  const rightById = new Map(routeNodes.map((node) => [node.id, node]));
  const leftUsed = new Map<number, number>();
  const rightUsed = new Map<number, number>();

  // Slot bands inside both endpoint nodes: sites in ascending id order, wider
  // bands first within a site. The right node therefore stacks its sources by
  // site id, matching the approved cockpit geometry.
  const ordered = edges
    .slice()
    .sort((a, b) => a.siteId - b.siteId || b.count - a.count || a.routeId - b.routeId);
  for (const edge of ordered) {
    const left = leftById.get(edge.siteId);
    const right = rightById.get(edge.routeId);
    if (!left || !right) continue;
    const leftOffset = leftUsed.get(edge.siteId) ?? 0;
    const rightOffset = rightUsed.get(edge.routeId) ?? 0;
    edge.sy = left.y + SUPPLY_LAYOUT.siteBase / 2 + leftOffset + (edge.count * scaleLeft) / 2;
    edge.ty = right.y + SUPPLY_LAYOUT.routeBase / 2 + rightOffset + (edge.count * scaleRight) / 2;
    edge.width = Math.max(1.0, edge.count * Math.min(scaleLeft, scaleRight) * 0.84);
    leftUsed.set(edge.siteId, leftOffset + edge.count * scaleLeft);
    rightUsed.set(edge.routeId, rightOffset + edge.count * scaleRight);
  }

  return {
    sites: siteNodes,
    routes: routeNodes,
    edges,
    laneTotal,
    scaleLeft,
    scaleRight,
    disabledKeyLanes,
    empty: edges.length === 0,
  };
}

/** Cubic supply band from the left node's right edge to the right node's left edge. */
export function supplyEdgePath(edge: Pick<SupplyEdge, 'sy' | 'ty'>): string {
  const x1 = SUPPLY_LAYOUT.pathStartX;
  const x2 = SUPPLY_LAYOUT.pathEndX;
  const xm = x1 + (x2 - x1) * 0.48;
  return `M${round2(x1)},${round2(edge.sy)} C${round2(xm)},${round2(edge.sy)} ${round2(xm)},${round2(edge.ty)} ${round2(x2)},${round2(edge.ty)}`;
}

// ── Focus, layer and reset state machine ──────────────────────────────────────

export type AtlasLayer = 'demand' | 'supply';

export type AtlasFocus =
  | { type: 'route'; routeId: number }
  | { type: 'token'; tokenId: number }
  | { type: 'edge'; tokenId: number; routeId: number; channelId?: number }
  | { type: 'site'; siteId: number }
  | { type: 'sr'; siteId: number; routeId: number };

export interface AtlasState {
  layer: AtlasLayer;
  focus: AtlasFocus | null;
  /**
   * The route the shared cockpit should have selected. The view compares this
   * with `selectedRouteName` to push selections up and to tell an echo of its
   * own `onSelectRoute` call apart from a tower-side change.
   */
  syncedRouteId: number | null;
}

export type AtlasAction =
  | { type: 'select'; focus: AtlasFocus }
  | { type: 'switch-layer'; layer: AtlasLayer }
  | { type: 'reset' }
  | { type: 'external-route'; routeId: number };

/** Default shared route id: highest real demand, then lowest id; no routes → null. */
export function defaultAtlasRouteId(snapshot: RoutingSnapshot): number | null {
  const byName = findRouteByName(snapshot, defaultRouteName(snapshot));
  if (byName) return byName.id;
  return sortedRoutesByDemand(snapshot.routes)[0]?.id ?? null;
}

export function routeIdByName(snapshot: RoutingSnapshot, name: string): number | null {
  return snapshot.routes.find((route) => route.name === name)?.id ?? null;
}

/** Stable key for a focus value, used for hover de-duplication and React keys. */
export function focusKey(focus: AtlasFocus | null): string {
  if (!focus) return 'none';
  switch (focus.type) {
    case 'route':
      return `route:${focus.routeId}`;
    case 'token':
      return `token:${focus.tokenId}`;
    case 'edge':
      return focus.channelId !== undefined
        ? `edge:${focus.channelId}`
        : `edge:${focus.tokenId}:${focus.routeId}`;
    case 'site':
      return `site:${focus.siteId}`;
    case 'sr':
      return `sr:${focus.siteId}:${focus.routeId}`;
    default:
      return 'none';
  }
}

/** The shared route implied by a focus, if any (token/site do not imply one). */
export function focusRouteId(focus: AtlasFocus | null): number | null {
  if (!focus) return null;
  if (focus.type === 'route') return focus.routeId;
  if (focus.type === 'edge') return focus.routeId;
  if (focus.type === 'sr') return focus.routeId;
  return null;
}

export function initialAtlasState(snapshot: RoutingSnapshot, selectedRouteName: string): AtlasState {
  const routeId = routeIdByName(snapshot, selectedRouteName) ?? defaultAtlasRouteId(snapshot);
  return {
    layer: 'demand',
    focus: routeId === null ? null : { type: 'route', routeId },
    syncedRouteId: routeId,
  };
}

function knownRouteId(snapshot: RoutingSnapshot, ...candidates: Array<number | null | undefined>): number | null {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    if (snapshot.routes.some((route) => route.id === candidate)) return candidate;
  }
  return defaultAtlasRouteId(snapshot);
}

/** The route owning the largest real-flow lane of a key, tie-broken by route id. */
export function topDemandRouteForToken(snapshot: RoutingSnapshot, tokenId: number): number | null {
  const edges = buildDemandModel(snapshot).edges.filter((edge) => edge.tokenId === tokenId);
  if (edges.length === 0) return null;
  edges.sort((a, b) => b.attempts - a.attempts || a.routeId - b.routeId || a.channelId - b.channelId);
  return edges[0].routeId;
}

/**
 * Map a focus when the user switches layers.
 *
 * demand → supply: route stays; edge collapses to its route; a key maps to the
 * route of its largest real-flow lane (and that route is synced); leftovers fall
 * back to the currently synced route.
 * supply → demand: route/edge/token are kept; a site or aggregated supply line
 * collapses to the currently synced route.
 */
export function switchLayerFocus(
  snapshot: RoutingSnapshot,
  state: AtlasState,
  layer: AtlasLayer,
): AtlasState {
  if (layer === state.layer) return state;
  const focus = state.focus;
  const synced = knownRouteId(snapshot, state.syncedRouteId);
  const routeFocus = (routeId: number | null): AtlasFocus | null =>
    routeId === null ? null : { type: 'route', routeId };
  const fallback = routeFocus(knownRouteId(snapshot, state.syncedRouteId));
  const withSynced = (next: AtlasFocus | null): AtlasState => ({
    layer,
    focus: next,
    syncedRouteId: focusRouteId(next) ?? synced,
  });

  if (layer === 'supply') {
    if (!focus) return { layer, focus: fallback, syncedRouteId: synced };
    switch (focus.type) {
      case 'route':
        return { layer, focus, syncedRouteId: knownRouteId(snapshot, focus.routeId) };
      case 'edge':
        return { layer, focus: routeFocus(knownRouteId(snapshot, focus.routeId)), syncedRouteId: knownRouteId(snapshot, focus.routeId) };
      case 'token': {
        const top = topDemandRouteForToken(snapshot, focus.tokenId) ?? knownRouteId(snapshot, state.syncedRouteId);
        return { layer, focus: routeFocus(top), syncedRouteId: top };
      }
      case 'site':
      case 'sr':
      default:
        return { layer, focus: fallback, syncedRouteId: synced };
    }
  }

  // → demand
  if (!focus) return { layer, focus: fallback, syncedRouteId: synced };
  switch (focus.type) {
    case 'route':
      return { layer, focus, syncedRouteId: knownRouteId(snapshot, focus.routeId) };
    case 'edge':
      return { layer, focus, syncedRouteId: knownRouteId(snapshot, focus.routeId) };
    case 'token':
      return { layer, focus, syncedRouteId: state.syncedRouteId };
    case 'site':
    case 'sr':
    default:
      return { layer, focus: fallback, syncedRouteId: synced };
  }
}

/**
 * Pure state transitions for the Atlas view. `select` records the user's click;
 * `external-route` is the shell/tower selection; `reset` returns to the highest
 * real-demand route while keeping the current layer (as the approved cockpit does).
 */
export function atlasReducer(snapshot: RoutingSnapshot, state: AtlasState, action: AtlasAction): AtlasState {
  switch (action.type) {
    case 'select': {
      const implied = focusRouteId(action.focus);
      return {
        ...state,
        focus: action.focus,
        syncedRouteId: implied !== null && snapshot.routes.some((route) => route.id === implied)
          ? implied
          : state.syncedRouteId,
      };
    }
    case 'switch-layer':
      return switchLayerFocus(snapshot, state, action.layer);
    case 'reset': {
      const routeId = defaultAtlasRouteId(snapshot);
      return {
        layer: state.layer,
        focus: routeId === null ? null : { type: 'route', routeId },
        syncedRouteId: routeId,
      };
    }
    case 'external-route': {
      const routeId = knownRouteId(snapshot, action.routeId);
      return {
        layer: state.layer,
        focus: routeId === null ? null : { type: 'route', routeId },
        syncedRouteId: routeId,
      };
    }
    default:
      return state;
  }
}

/**
 * Validate a stored focus against the current snapshot. Missing references fall
 * back to the current route and finally to the default route; never throws and
 * never returns a dangling edge/site/key.
 */
export function resolveAtlasFocus(
  snapshot: RoutingSnapshot,
  layer: AtlasLayer,
  focus: AtlasFocus | null,
  fallbackRouteId?: number | null,
): AtlasFocus | null {
  const fallbackId = knownRouteId(snapshot, fallbackRouteId);
  const fallbackFocus: AtlasFocus | null = fallbackId === null ? null : { type: 'route', routeId: fallbackId };
  const routeOrFallback = (routeId: number | null | undefined): AtlasFocus | null => {
    const id = knownRouteId(snapshot, routeId, fallbackId);
    return id === null ? fallbackFocus : { type: 'route', routeId: id };
  };
  if (!focus) return fallbackFocus;

  if (layer === 'demand') {
    switch (focus.type) {
      case 'route':
        return snapshot.routes.some((route) => route.id === focus.routeId) ? focus : routeOrFallback(null);
      case 'token':
        return snapshot.tokens.some((token) => token.id === focus.tokenId) ? focus : fallbackFocus;
      case 'edge': {
        const edge = findDemandEdge(snapshot, focus);
        if (edge) return { type: 'edge', tokenId: edge.tokenId, routeId: edge.routeId, channelId: edge.channelId };
        return routeOrFallback(focus.routeId);
      }
      case 'sr':
        return routeOrFallback(focus.routeId);
      case 'site':
      default:
        return fallbackFocus;
    }
  }

  switch (focus.type) {
    case 'route':
      return snapshot.routes.some((route) => route.id === focus.routeId) ? focus : routeOrFallback(null);
    case 'site':
      return snapshot.sites.some((site) => site.id === focus.siteId) ? focus : fallbackFocus;
    case 'token':
      return snapshot.tokens.some((token) => token.id === focus.tokenId) ? focus : fallbackFocus;
    case 'sr': {
      const edge = findSupplyEdge(snapshot, focus.siteId, focus.routeId);
      if (edge) return { type: 'sr', siteId: edge.siteId, routeId: edge.routeId };
      return routeOrFallback(focus.routeId);
    }
    case 'edge':
    default:
      return routeOrFallback(focus.routeId);
  }
}

// ── Lookups ───────────────────────────────────────────────────────────────────

export function findDemandEdge(
  snapshot: RoutingSnapshot,
  target: { channelId?: number; tokenId?: number; routeId?: number },
): DemandEdge | undefined {
  const edges = buildDemandModel(snapshot).edges;
  if (target.channelId !== undefined) {
    return edges.find((edge) => edge.channelId === target.channelId);
  }
  return edges.find((edge) => edge.tokenId === target.tokenId && edge.routeId === target.routeId);
}

export function findSupplyEdge(
  snapshot: RoutingSnapshot,
  siteId: number,
  routeId: number,
): SupplyEdge | undefined {
  const site = snapshot.sites.find((item) => item.id === siteId);
  const route = snapshot.routes.find((item) => item.id === routeId);
  if (!site || !route) return undefined;
  const lanes = (route.lanes ?? []).filter((lane) => lane.siteId === siteId);
  if (lanes.length === 0) return undefined;
  return {
    key: `${siteId}:${routeId}`,
    siteId,
    routeId,
    count: lanes.length,
    lanes,
    site,
    route,
    demand: route.demand.total,
    activeLanes: lanes.filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0).length,
    sy: 0,
    ty: 0,
    width: 0,
  };
}

export function findToken(snapshot: RoutingSnapshot, tokenId: number): RoutingSnapshotToken | undefined {
  return snapshot.tokens.find((token) => token.id === tokenId);
}

// ── Highlight sets ────────────────────────────────────────────────────────────

export interface AtlasActiveSets {
  /** Demand layer: channel ids as strings; supply layer: `siteId:routeId` keys. */
  ribbons: Set<string>;
  /** Node keys: `t<id>` (key), `r<id>` (route/model), `s<id>` (site). */
  nodes: Set<string>;
}

export const tokenNodeKey = (id: number): string => `t${id}`;
export const routeNodeKey = (id: number): string => `r${id}`;
export const siteNodeKey = (id: number): string => `s${id}`;
export const demandRibbonKey = (channelId: number): string => String(channelId);

/**
 * Full related chain for a focus/hover target.
 * - demand: key → its real edges + target models; model → incoming edges + keys;
 *   edge → itself + both endpoints; site/sr have no meaning in this layer.
 * - supply: site → all its supply edges + target models; model → incoming supply
 *   edges + sites; aggregated line → itself + both endpoints; a key being
 *   inspected from a site archive → its site, the supply lines that contain its
 *   lanes, and their target models; an edge is treated as its route.
 */
export function activeSets(
  snapshot: RoutingSnapshot,
  layer: AtlasLayer,
  focus: AtlasFocus | null,
): AtlasActiveSets {
  const ribbons = new Set<string>();
  const nodes = new Set<string>();
  if (!focus) return { ribbons, nodes };

  if (layer === 'demand') {
    const model = buildDemandModel(snapshot);
    if (focus.type === 'route') {
      nodes.add(routeNodeKey(focus.routeId));
      for (const edge of model.edges) {
        if (edge.routeId !== focus.routeId) continue;
        ribbons.add(demandRibbonKey(edge.channelId));
        nodes.add(tokenNodeKey(edge.tokenId));
      }
    } else if (focus.type === 'token') {
      nodes.add(tokenNodeKey(focus.tokenId));
      for (const edge of model.edges) {
        if (edge.tokenId !== focus.tokenId) continue;
        ribbons.add(demandRibbonKey(edge.channelId));
        nodes.add(routeNodeKey(edge.routeId));
      }
    } else if (focus.type === 'edge') {
      const edge = findDemandEdge(snapshot, focus);
      if (edge) {
        ribbons.add(demandRibbonKey(edge.channelId));
        nodes.add(tokenNodeKey(edge.tokenId));
        nodes.add(routeNodeKey(edge.routeId));
      }
    }
    return { ribbons, nodes };
  }

  const model = buildSupplyModel(snapshot);
  if (focus.type === 'site') {
    nodes.add(siteNodeKey(focus.siteId));
    for (const edge of model.edges) {
      if (edge.siteId !== focus.siteId) continue;
      ribbons.add(edge.key);
      nodes.add(routeNodeKey(edge.routeId));
    }
  } else if (focus.type === 'route') {
    nodes.add(routeNodeKey(focus.routeId));
    for (const edge of model.edges) {
      if (edge.routeId !== focus.routeId) continue;
      ribbons.add(edge.key);
      nodes.add(siteNodeKey(edge.siteId));
    }
  } else if (focus.type === 'sr') {
    const key = `${focus.siteId}:${focus.routeId}`;
    const edge = model.edges.find((item) => item.key === key);
    if (edge) {
      ribbons.add(edge.key);
      nodes.add(siteNodeKey(edge.siteId));
      nodes.add(routeNodeKey(edge.routeId));
    }
  } else if (focus.type === 'token') {
    const token = snapshot.tokens.find((item) => item.id === focus.tokenId);
    if (token) {
      nodes.add(siteNodeKey(token.siteId));
      for (const edge of model.edges) {
        if (edge.siteId !== token.siteId) continue;
        if (!edge.lanes.some((lane) => lane.tokenId === token.id)) continue;
        ribbons.add(edge.key);
        nodes.add(routeNodeKey(edge.routeId));
      }
    }
  } else if (focus.type === 'edge') {
    nodes.add(routeNodeKey(focus.routeId));
    for (const edge of model.edges) {
      if (edge.routeId !== focus.routeId) continue;
      ribbons.add(edge.key);
      nodes.add(siteNodeKey(edge.siteId));
    }
  }
  return { ribbons, nodes };
}

/** Union of the persistent focus highlight and the transient hover highlight. */
export function mergeActiveSets(...sets: Array<AtlasActiveSets | null | undefined>): AtlasActiveSets {
  const ribbons = new Set<string>();
  const nodes = new Set<string>();
  for (const set of sets) {
    if (!set) continue;
    for (const key of set.ribbons) ribbons.add(key);
    for (const key of set.nodes) nodes.add(key);
  }
  return { ribbons, nodes };
}

// ── Inspector derivations ─────────────────────────────────────────────────────

export interface RouteFunnel {
  live: boolean;
  inPool: number;
  /** Unknown for zero-traffic routes and missing snapshots (`—`). */
  eligible: number | null;
  /** Real attempt-bearing lane count; a real zero stays 0. */
  chosen: number;
  succeededLanes: number;
  withTraffic: number;
}

export function routeFunnel(route: RoutingSnapshotRoute): RouteFunnel {
  const lanes = route.lanes ?? [];
  const demand = route.demand;
  const live = demand.total > 0;
  const withTraffic = lanes.filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0).length;
  const withSuccess = lanes.filter((lane) => finiteOr(lane.actual?.succeeded, 0) > 0).length;
  const eligibleRaw = demand.eligibleLanes;
  const eligible = live && typeof eligibleRaw === 'number' && Number.isFinite(eligibleRaw) ? eligibleRaw : null;
  const chosenRaw = demand.chosenLanes;
  const chosen = typeof chosenRaw === 'number' && Number.isFinite(chosenRaw) ? chosenRaw : withTraffic;
  return { live, inPool: lanes.length, eligible, chosen, succeededLanes: withSuccess, withTraffic };
}

export interface RouteSiteGroup {
  siteId: number;
  siteName: string;
  accounts: string[];
  lanes: RoutingSnapshotLane[];
  attempts: number;
  succeeded: number;
  rates: number[];
  states: Record<LaneSupplyState, number>;
}

/** Supply sites of one route, grouped by site and ordered by real attempts. */
export function routeSiteGroups(route: RoutingSnapshotRoute): RouteSiteGroup[] {
  const bySite = new Map<number, RoutingSnapshotLane[]>();
  for (const lane of route.lanes ?? []) {
    const bucket = bySite.get(lane.siteId);
    if (bucket) bucket.push(lane);
    else bySite.set(lane.siteId, [lane]);
  }
  const groups: RouteSiteGroup[] = [];
  for (const [siteId, lanes] of bySite) {
    const states: Record<LaneSupplyState, number> = { ready: 0, partial: 0, disabled: 0, stopped: 0 };
    const accounts: string[] = [];
    for (const lane of lanes) {
      states[laneSupplyState(lane)] += 1;
      if (!accounts.includes(lane.account)) accounts.push(lane.account);
    }
    const rates = [...new Set(lanes.map((lane) => lane.rate).filter((rate): rate is number => rate !== null && Number.isFinite(rate)))].sort((a, b) => a - b);
    groups.push({
      siteId,
      siteName: lanes[0]?.site ?? '',
      accounts,
      lanes,
      attempts: lanes.reduce((sum, lane) => sum + finiteOr(lane.actual?.attempts, 0), 0),
      succeeded: lanes.reduce((sum, lane) => sum + finiteOr(lane.actual?.succeeded, 0), 0),
      rates,
      states,
    });
  }
  return groups.sort((a, b) => b.attempts - a.attempts || b.lanes.length - a.lanes.length || a.siteId - b.siteId);
}

export interface TokenFlow {
  edge: DemandEdge;
  route: RoutingSnapshotRoute;
  lane: RoutingSnapshotLane;
  attempts: number;
  /** Percentage of the key's own attempts, rounded to one decimal. */
  sharePct: number;
  /** Unrounded percentage for the bar geometry only. */
  shareValue: number;
}

/** Models a key actually supplied, ordered by attempts desc then route id. */
export function tokenFlows(snapshot: RoutingSnapshot, token: RoutingSnapshotToken): TokenFlow[] {
  const total = finiteOr(token.attempts, 0);
  const edges = buildDemandModel(snapshot)
    .edges.filter((edge) => edge.tokenId === token.id)
    .sort((a, b) => b.attempts - a.attempts || a.routeId - b.routeId || a.channelId - b.channelId);
  return edges.map((edge) => {
    const shareValue = sharePct(edge.attempts, total) ?? 0;
    return {
      edge,
      route: edge.route,
      lane: edge.lane,
      attempts: edge.attempts,
      sharePct: shareValue,
      shareValue,
    };
  });
}

/** All upstream keys of a site: enabled first, then real attempts, then id. */
export function siteTokens(snapshot: RoutingSnapshot, siteId: number): RoutingSnapshotToken[] {
  return snapshot.tokens
    .filter((token) => token.siteId === siteId)
    .slice()
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.attempts - a.attempts || a.id - b.id);
}

export function siteAccounts(snapshot: RoutingSnapshot, siteId: number): RoutingSnapshotAccount[] {
  return snapshot.accounts.filter((account) => account.siteId === siteId);
}

export interface SiteLaneGroup {
  route: RoutingSnapshotRoute;
  lanes: RoutingSnapshotLane[];
  attempts: number;
  activeLanes: number;
}

/** Every in-pool lane of a site, grouped by route in demand order. */
export function siteLaneGroups(snapshot: RoutingSnapshot, siteId: number): SiteLaneGroup[] {
  const groups: SiteLaneGroup[] = [];
  for (const route of sortedRoutesByDemand(snapshot.routes)) {
    const lanes = (route.lanes ?? [])
      .filter((lane) => lane.siteId === siteId)
      .sort((a, b) => finiteOr(b.actual?.attempts, 0) - finiteOr(a.actual?.attempts, 0) || a.channelId - b.channelId);
    if (lanes.length === 0) continue;
    groups.push({
      route,
      lanes,
      attempts: lanes.reduce((sum, lane) => sum + finiteOr(lane.actual?.attempts, 0), 0),
      activeLanes: lanes.filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0).length,
    });
  }
  return groups;
}

export interface LaneEvidenceItem {
  protocol: string;
  status: string | null;
  passed: boolean;
}

/** Per-protocol evidence in the lane's declared order, including null rows. */
export function laneEvidenceList(lane: RoutingSnapshotLane): LaneEvidenceItem[] {
  const evidence = lane.evidence ?? {};
  const protocols: string[] = [];
  for (const protocol of lane.protocols ?? []) {
    if (!protocols.includes(protocol)) protocols.push(protocol);
  }
  for (const protocol of Object.keys(evidence)) {
    if (!protocols.includes(protocol)) protocols.push(protocol);
  }
  return protocols.map((protocol) => {
    const entry = evidence[protocol] ?? null;
    const status = entry && typeof entry.status === 'string' && entry.status.length > 0 ? entry.status : null;
    return { protocol, status, passed: status === 'passed' };
  });
}

/** True when any of the four model price fields is configured (even a real 0). */
export function hasConfiguredPrice(lane: RoutingSnapshotLane): boolean {
  const prices = lane.prices;
  if (!prices) return false;
  return Object.values(prices).some((value) => value !== null && value !== undefined);
}

export function countDisabledKeyLanes(snapshot: RoutingSnapshot): number {
  return snapshot.routes.reduce(
    (sum, route) => sum + (route.lanes ?? []).filter((lane) => !lane.tokenEnabled).length,
    0,
  );
}

// ── Data-driven observations (never keyed on a specific site/model/route id) ──

export type RouteObservation =
  | { kind: 'zeroTraffic'; lanes: number; ready: number }
  | { kind: 'zeroTrafficEmpty'; lanes: number; ready: number }
  | {
      kind: 'singleWaterway';
      lanes: number;
      eligible: number;
      site: string;
      account: string;
      rate: number | null;
      channelId: number;
      otherLanes: number;
    }
  | { kind: 'lowestCompletion'; lanes: number; eligible: number; chosen: number; completionPct: number; activeRoutes: number }
  | { kind: 'concentrated'; eligible: number; chosen: number; site: string; token: string }
  | { kind: 'partialSupply'; supplySites: number; activeSites: number; activeNames: string; idleNames: string }
  | { kind: 'lossNormal'; lanes: number; eligible: number; chosen: number; succeededLanes: number };

/**
 * Observation notes for a route inspector, derived only from the snapshot:
 * zero traffic; one key/account carrying every candidate (a single waterway);
 * lowest completion among active models; real attempts concentrated on one lane;
 * only some supplying sites having actually served; otherwise the normal
 * supply → candidates → attempts loss. `supplySites`/`activeSites` count sites
 * that hold in-pool lanes for this route.
 */
export function routeObservations(
  snapshot: RoutingSnapshot,
  route: RoutingSnapshotRoute,
  _layer: AtlasLayer,
): RouteObservation[] {
  const lanes = route.lanes ?? [];
  const demand = route.demand;
  const ready = lanes.filter((lane) => laneSupplyState(lane) === 'ready').length;
  if (!(demand.total > 0)) {
    return lanes.length > 0
      ? [{ kind: 'zeroTraffic', lanes: lanes.length, ready }]
      : [{ kind: 'zeroTrafficEmpty', lanes: 0, ready: 0 }];
  }

  const observations: RouteObservation[] = [];
  const chosen = lanes
    .filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0)
    .sort((a, b) => finiteOr(b.actual?.attempts, 0) - finiteOr(a.actual?.attempts, 0) || a.channelId - b.channelId);
  const candidateLanes = lanes.filter((lane) => finiteOr(lane.observedEligibleIn, 0) > 0);
  const totalAttempts = chosen.reduce((sum, lane) => sum + finiteOr(lane.actual?.attempts, 0), 0);
  const withTraffic = chosen.length;
  const withSuccess = lanes.filter((lane) => finiteOr(lane.actual?.succeeded, 0) > 0).length;
  const eligible = candidateLanes.length;
  const funnel = routeFunnel(route);

  // 1) One key, one account, one rate behind every candidate lane.
  const first = candidateLanes[0];
  if (first && chosen.length === 1 && candidateLanes.length > 1 && demand.total > 2) {
    const accounts = new Set(candidateLanes.map((lane) => lane.accountId));
    const tokens = new Set(candidateLanes.map((lane) => lane.tokenId));
    const sameOrigin = candidateLanes.every(
      (lane) => lane.siteId === first.siteId && lane.accountId === first.accountId && lane.rate === first.rate,
    );
    if (accounts.size === 1 && tokens.size === 1 && sameOrigin) {
      const allLanes = snapshot.routes.reduce((sum, item) => sum + (item.lanes ?? []).length, 0);
      observations.push({
        kind: 'singleWaterway',
        lanes: lanes.length,
        eligible: candidateLanes.length,
        site: first.site,
        account: first.account,
        rate: first.rate,
        channelId: chosen[0].channelId,
        otherLanes: Math.max(0, allLanes - lanes.length),
      });
    }
  }

  // 2) Lowest completion among models that actually have traffic (below 90%).
  const activeRoutes = routesWithTraffic(snapshot.routes);
  const knownCompletion = activeRoutes
    .map((item) => item.demand.completionPct)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (
    typeof demand.completionPct === 'number' &&
    Number.isFinite(demand.completionPct) &&
    demand.completionPct < 90 &&
    knownCompletion.length > 0 &&
    demand.completionPct === Math.min(...knownCompletion)
  ) {
    observations.push({
      kind: 'lowestCompletion',
      lanes: lanes.length,
      eligible: funnel.eligible ?? eligible,
      chosen: withTraffic,
      completionPct: demand.completionPct,
      activeRoutes: activeRoutes.length,
    });
  }

  // 3) Real attempts highly concentrated on one lane (≥80%).
  if (chosen.length >= 2 && totalAttempts > 0) {
    const top = chosen[0];
    const share = (100 * finiteOr(top.actual?.attempts, 0)) / totalAttempts;
    if (share >= 80) {
      observations.push({
        kind: 'concentrated',
        eligible: funnel.eligible ?? eligible,
        chosen: withTraffic,
        site: top.site,
        token: top.tokenName,
      });
    }
  }

  // 4) Real traffic exists, but only part of the supplying sites served any.
  const groups = routeSiteGroups(route);
  const activeGroups = groups.filter((group) => group.attempts > 0);
  const idleGroups = groups.filter((group) => group.attempts <= 0);
  if (groups.length > 0 && activeGroups.length > 0 && idleGroups.length > 0) {
    observations.push({
      kind: 'partialSupply',
      supplySites: groups.length,
      activeSites: activeGroups.length,
      activeNames: activeGroups.map((group) => group.siteName).join(' / '),
      idleNames: idleGroups.map((group) => group.siteName).join(' / '),
    });
  }

  if (observations.length === 0) {
    observations.push({
      kind: 'lossNormal',
      lanes: lanes.length,
      eligible: funnel.eligible ?? eligible,
      chosen: withTraffic,
      succeededLanes: withSuccess,
    });
  }
  return observations;
}

export type SiteInsight =
  | { kind: 'biggestBalance'; siteName: string; tokensEnabled: number; rate: number; attempts: number }
  | { kind: 'thickestSupply'; siteName: string; tokensEnabled: number; lanes: number; attempts: number }
  | { kind: 'rateNameMismatch'; tokenName: string; effectiveRate: number; lanes: number; passed: number }
  | { kind: 'hasBalanceNoEntry'; accountName: string; tokensEnabled: number; tokenName: string; failed: number; effectiveRate: number | null };

/**
 * One data-driven observation for a site archive (or none):
 * 1) highest balance and highest real attempts, single account/key, one serving lane;
 * 2) thickest in-pool supply while real attempts stay below the lane count;
 * 3) a single key whose numeric name differs from its effective multiplier;
 * 4) an account with balance and enabled keys but zero probes passed / lanes.
 */
export function siteInsight(snapshot: RoutingSnapshot, site: RoutingSnapshotSite): SiteInsight | null {
  const sites = snapshot.sites;
  if (sites.length === 0) return null;
  const tokens = siteTokens(snapshot, site.id);
  const accounts = siteAccounts(snapshot, site.id);
  const siteLanes = snapshot.routes.flatMap((route) => (route.lanes ?? []).filter((lane) => lane.siteId === site.id));
  const liveLanes = siteLanes.filter((lane) => finiteOr(lane.actual?.attempts, 0) > 0);

  const maxAttempts = Math.max(...sites.map((item) => finiteOr(item.attempts, 0)));
  const knownBalances = sites.map((item) => item.balance).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const maxBalance = knownBalances.length > 0 ? Math.max(...knownBalances) : null;

  // 1) Highest balance and most real traffic: single account, single enabled key, one serving lane.
  if (
    site.attempts > 0 &&
    site.attempts === maxAttempts &&
    typeof site.balance === 'number' &&
    maxBalance !== null &&
    site.balance === maxBalance &&
    site.accounts === 1 &&
    site.tokensEnabled === 1 &&
    liveLanes.length === 1 &&
    typeof liveLanes[0].rate === 'number' &&
    Number.isFinite(liveLanes[0].rate)
  ) {
    return {
      kind: 'biggestBalance',
      siteName: site.name,
      tokensEnabled: site.tokensEnabled,
      rate: liveLanes[0].rate,
      attempts: site.attempts,
    };
  }

  // 2) Thickest supply, rarely selected.
  const maxLanes = Math.max(...sites.map((item) => finiteOr(item.lanes, 0)));
  if (site.lanes > 0 && site.lanes === maxLanes && site.attempts > 0 && site.attempts < site.lanes) {
    return {
      kind: 'thickestSupply',
      siteName: site.name,
      tokensEnabled: site.tokensEnabled,
      lanes: site.lanes,
      attempts: site.attempts,
    };
  }

  // 3) A single, purely numeric key name that differs from its effective multiplier.
  if (tokens.length === 1 && site.attempts === 0) {
    const token = tokens[0];
    if (
      /^\d+(\.\d+)?$/.test(token.name) &&
      typeof token.effectiveRate === 'number' &&
      Number.isFinite(token.effectiveRate) &&
      Number(token.name) !== token.effectiveRate
    ) {
      return {
        kind: 'rateNameMismatch',
        tokenName: token.name,
        effectiveRate: token.effectiveRate,
        lanes: site.lanes,
        passed: site.passed,
      };
    }
  }

  // 4) Balance exists and keys are enabled, yet probes never passed and no lane was generated.
  const account = accounts[0];
  if (account && site.lanes === 0 && site.passed === 0 && site.tokensEnabled > 0 && account.balance !== null && tokens.length > 0) {
    const first = tokens[0];
    return {
      kind: 'hasBalanceNoEntry',
      accountName: account.name,
      tokensEnabled: site.tokensEnabled,
      tokenName: first.name,
      failed: finiteOr(first.probes?.failed, 0),
      effectiveRate: first.effectiveRate,
    };
  }
  return null;
}

// FR-UI-013 / FR-UI-034: Pool Atlas pure-model, state-machine, i18n and static
// guard tests. The golden fixture is the approved mockup snapshot (data.json),
// which has the same shape as GET /model-pool-routing/snapshot.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { RoutingSnapshot, RoutingSnapshotLane, RoutingSnapshotRoute } from '../src/api/types.ts';
import {
  DEMAND_LAYOUT,
  ROUTE_NEUTRAL_COLOR,
  activeSets,
  atlasReducer,
  buildDemandModel,
  buildSupplyModel,
  countDisabledKeyLanes,
  defaultAtlasRouteId,
  demandRibbonKey,
  demandRibbonPath,
  findDemandEdge,
  findSupplyEdge,
  fitTextWidth,
  focusKey,
  formatCompletionPct,
  formatCount,
  formatMultiplier,
  formatSeconds,
  formatSharePct,
  formatUsdAmount,
  formatUsdValue,
  formatZoneDateTime,
  hasConfiguredPrice,
  initialAtlasState,
  laneEvidenceList,
  laneSupplyState,
  mergeActiveSets,
  resolveAtlasFocus,
  routeColor,
  routeFunnel,
  routeNodeKey,
  routeObservations,
  routeSiteGroups,
  sharePct,
  siteAccounts,
  siteColor,
  siteInsight,
  siteLaneGroups,
  siteNodeKey,
  siteTokens,
  supplyEdgePath,
  tokenFlows,
  tokenNodeKey,
  topDemandRouteForToken,
  type AtlasFocus,
  type AtlasState,
} from '../src/features/routing/atlas/atlas-model.ts';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../mockups/model-pool-routing-redesign/data.json', import.meta.url)), 'utf8'),
) as RoutingSnapshot;

const approx = (actual: number, expected: number, epsilon = 0.02): void => {
  assert.ok(Number.isFinite(actual), `expected a finite number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${actual} to be within ${epsilon} of ${expected}`);
};

const assertFiniteGeometry = (values: number[], label: string): void => {
  for (const value of values) assert.ok(Number.isFinite(value), `${label} must be finite, got ${value}`);
};

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Minimal snapshot factory for boundary cases not present in the golden fixture. */
function syntheticSnapshot(partial: Partial<RoutingSnapshot>): RoutingSnapshot {
  return {
    meta: FIXTURE.meta,
    overview: FIXTURE.overview,
    keys: [],
    sites: [],
    accounts: [],
    tokens: [],
    routes: [],
    hourly: [],
    recentProbeEvents: [],
    ...partial,
  };
}

function syntheticLane(overrides: Partial<RoutingSnapshotLane>): RoutingSnapshotLane {
  const base: RoutingSnapshotLane = {
    channelId: 1,
    tokenId: 1,
    tokenName: 'tok',
    tokenEnabled: true,
    siteId: 1,
    site: 'site',
    accountId: 1,
    account: 'acct',
    upstreamModel: 'model',
    priority: 0,
    enabled: true,
    protocols: ['chat'],
    prices: { inputPriceMicro: null, outputPriceMicro: null, cacheReadPriceMicro: null, cacheWritePriceMicro: null },
    rate: 1,
    groupRate: 1,
    snapshotRate: 1,
    billingValidUntil: null,
    evidence: { chat: { status: 'passed', http_status: 200, error_code: null, failure_class: 'none', tested_at: null, valid_until: null, fail_count: 0, owner: 'first' } },
    observedEligibleIn: 0,
    observedChosenIn: 0,
    observedReasons: {},
    actual: {
      attempts: 0,
      succeeded: 0,
      outcomeUnknown: 0,
      cancelled: 0,
      failed: 0,
      completionPct: null,
      p50TtftMs: null,
      p50DurationMs: null,
      p95DurationMs: null,
      ttftSamples: 0,
      requestStatuses: {},
    },
    ...overrides,
  };
  return base;
}

// ── 1. Real-traffic (demand) layer ────────────────────────────────────────────

test('demand model: 6 supplying keys, 7 models with real demand, 14 real lanes, 1,213 attempts', () => {
  const model = buildDemandModel(FIXTURE);
  assert.equal(model.empty, false);
  assert.equal(model.tokens.length, 6);
  assert.equal(model.routes.length, 7);
  assert.equal(model.edges.length, 14);
  assert.equal(model.totalAttempts, 1213);
  assert.equal(model.totalAttempts, FIXTURE.overview.attempts);

  // Left column: attempts desc, id asc. Right column: demand desc, id asc.
  assert.deepEqual(model.tokens.map((node) => node.id), [1, 17, 10, 30, 20, 21]);
  assert.deepEqual(model.tokens.map((node) => node.attempts), [881, 166, 95, 46, 24, 1]);
  assert.deepEqual(model.routes.map((node) => node.id), [1, 15, 11, 14, 12, 10, 4]);
  assert.deepEqual(model.routes.map((node) => node.total), [881, 131, 125, 69, 6, 2, 1]);

  // Every edge comes from a lane with real attempts and keeps its exact count/channel.
  for (const edge of model.edges) {
    assert.ok(edge.attempts > 0);
    assert.equal(edge.attempts, edge.lane.actual.attempts);
    assert.equal(edge.channelId, edge.lane.channelId);
    assert.equal(edge.tokenId, edge.lane.tokenId);
    assert.equal(edge.routeId, edge.route.id);
    approx(edge.weight, 1 + Math.sqrt(edge.attempts), 1e-9);
  }
  const edgeCounts = model.edges.map((edge) => `${edge.tokenId}:${edge.routeId}`).sort();
  assert.equal(new Set(edgeCounts).size, 14, 'mockup fixture has one real lane per token×route pair');
  const big = model.edges.find((edge) => edge.tokenId === 1 && edge.routeId === 1);
  assert.ok(big, 'largest ribbon (881 attempts) exists');
  assert.equal(big.attempts, 881);
  assert.equal(
    model.edges.filter((edge) => edge.tokenId === 17).length,
    5,
    'limited-time key supplies 5 models',
  );
  assert.equal(model.edges.filter((edge) => edge.routeId === 11).length, 5);
});

test('demand layout: weights, heights and positions are finite, monotonic and fill the band', () => {
  const model = buildDemandModel(FIXTURE);
  const weightSum = model.edges.reduce((sum, edge) => sum + edge.weight, 0);
  approx(model.totalWeight, weightSum, 1e-9);
  approx(model.totalWeight, 94.6953, 0.001);
  approx(model.scale, 508 / 94.6953, 0.001);

  assertFiniteGeometry(model.edges.flatMap((edge) => [edge.weight, edge.h, edge.sy, edge.ty]), 'demand edges');
  for (const edge of model.edges) assert.ok(edge.h > 0, 'ribbon thickness must be positive');

  // Token nodes: heights equal the sum of incident ribbon weights; y increases.
  let previousBottom = -Infinity;
  for (const node of model.tokens) {
    approx(node.h, node.edges.reduce((sum, edge) => sum + edge.h, 0), 0.001);
    assert.ok(node.y >= previousBottom);
    assert.ok(node.y >= DEMAND_LAYOUT.top);
    assert.ok(node.y + node.h <= DEMAND_LAYOUT.top + DEMAND_LAYOUT.height + 0.05);
    previousBottom = node.y + node.h + DEMAND_LAYOUT.gapLeft;
  }
  let previousRightBottom = -Infinity;
  for (const node of model.routes) {
    approx(node.h, node.edges.reduce((sum, edge) => sum + edge.h, 0), 0.001);
    assert.ok(node.y >= previousRightBottom);
    assert.ok(node.y + node.h <= DEMAND_LAYOUT.top + DEMAND_LAYOUT.height + 0.05);
    previousRightBottom = node.y + node.h + DEMAND_LAYOUT.gapRight;
  }

  // Node proportions match the approved cockpit: deepseek key and route are the tallest.
  const deepseekKey = model.tokens.find((node) => node.id === 1)!;
  const astraRoute = model.routes.find((node) => node.id === 15)!;
  approx(deepseekKey.y, 27, 0.01);
  approx(deepseekKey.h, 164.59, 0.05);
  approx(astraRoute.y, 201.59, 0.08);
  approx(astraRoute.h, 96.67, 0.05);

  // Ribbon slices stay inside both endpoint nodes and are ordered by the opposite y.
  for (const node of model.tokens) {
    let previous = -Infinity;
    for (const edge of node.edges) {
      assert.ok(edge.sy >= node.y - 0.01 && edge.sy + edge.h <= node.y + node.h + 0.02, `left slice ${edge.channelId} inside node ${node.id}`);
      assert.ok(edge.sy >= previous - 0.001, `left slices monotonic in node ${node.id}`);
      previous = edge.sy;
    }
  }
  for (const node of model.routes) {
    let previous = -Infinity;
    for (const edge of node.edges) {
      assert.ok(edge.ty >= node.y - 0.01 && edge.ty + edge.h <= node.y + node.h + 0.02, `right slice ${edge.channelId} inside node ${node.id}`);
      assert.ok(edge.ty >= previous - 0.001, `right slices monotonic in node ${node.id}`);
      previous = edge.ty;
    }
  }

  // The 881-attempt main flow is the largest ribbon; a 1-attempt ribbon stays visible.
  const oneAttempt = model.edges.find((edge) => edge.attempts === 1)!;
  assert.ok(oneAttempt.h > 8, 'single-attempt ribbon keeps a visible thickness via 1+√attempts');
  const big = model.edges.find((edge) => edge.channelId === 1)!;
  assert.ok(big.h > oneAttempt.h * 10);

  for (const edge of model.edges) {
    const path = demandRibbonPath(edge);
    assert.ok(path.startsWith('M140,'), `ribbon starts at the left key column: ${path.slice(0, 20)}`);
    assert.ok(!/NaN|undefined|Infinity/.test(path), `path must be clean: ${path}`);
    assert.ok(path.endsWith('Z'));
  }
  assert.ok(demandRibbonPath({ sy: 10, ty: 20, h: 5 }).includes('C416,10 416,20 692,20'));
});

test('demand model: empty and inconsistent snapshots never produce NaN or fake flows', () => {
  const empty = buildDemandModel(syntheticSnapshot({}));
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.tokens, []);
  assert.deepEqual(empty.routes, []);
  assert.deepEqual(empty.edges, []);
  assert.equal(empty.totalAttempts, 0);
  assert.equal(empty.scale, 0);

  // Tokens with attempts but no route/lane evidence do not fabricate a graph.
  const tokenOnly = clone(FIXTURE);
  tokenOnly.routes = tokenOnly.routes.map((route) => ({ ...route, lanes: route.lanes.map((lane) => ({ ...lane, actual: { ...lane.actual, attempts: 0 } })) }));
  const model = buildDemandModel(tokenOnly);
  assert.equal(model.empty, true);
  assert.equal(model.edges.length, 0);
});

// ── 2. In-pool supply layer ───────────────────────────────────────────────────

test('supply model: 8 sites, 30 routes, 56 aggregated lines, 191 in-pool lanes', () => {
  const model = buildSupplyModel(FIXTURE);
  assert.equal(model.empty, false);
  assert.equal(model.sites.length, 8);
  assert.equal(model.routes.length, 30);
  assert.equal(model.edges.length, 56);
  assert.equal(model.laneTotal, 191);
  assert.equal(model.laneTotal, FIXTURE.overview.lanes);
  assert.equal(model.disabledKeyLanes, 4);

  // Left column: lanes desc, id asc; zero-lane sites remain visible. Right: demand desc then id.
  assert.deepEqual(model.sites.map((node) => node.id), [6, 5, 3, 2, 1, 4, 7, 8]);
  assert.deepEqual(model.sites.map((node) => node.lanes), [75, 63, 38, 11, 4, 0, 0, 0]);
  assert.deepEqual(model.routes.slice(0, 7).map((node) => node.id), [1, 15, 11, 14, 12, 10, 4]);
  assert.equal(model.routes.filter((node) => node.active).length, 7);
  assert.equal(model.routes.filter((node) => !node.active).length, 23);
  assert.ok(model.routes.every((node) => node.laneCount > 0 || node.h === 4));

  // Aggregation: each line is one site×route pair, counts sum to every in-pool lane.
  assert.equal(model.edges.reduce((sum, edge) => sum + edge.count, 0), 191);
  assert.equal(model.edges.reduce((sum, edge) => sum + edge.activeLanes, 0), 14);
  assert.equal(new Set(model.edges.map((edge) => edge.key)).size, 56);
  for (const edge of model.edges) {
    assert.equal(edge.key, `${edge.siteId}:${edge.routeId}`);
    assert.equal(edge.count, edge.lanes.length);
    assert.ok(edge.lanes.every((lane) => lane.siteId === edge.siteId));
    assert.equal(edge.activeLanes, edge.lanes.filter((lane) => lane.actual.attempts > 0).length);
  }
  const specDeepseek = model.edges.find((edge) => edge.key === '1:1')!;
  assert.equal(specDeepseek.count, 2);
  assert.equal(specDeepseek.activeLanes, 1);
  assert.equal(specDeepseek.demand, 881);
  const sailAstra = model.edges.find((edge) => edge.key === '6:15')!;
  assert.equal(sailAstra.count, 7);
  assert.equal(sailAstra.activeLanes, 0);
  const magicSol = model.edges.find((edge) => edge.key === '5:11')!;
  assert.equal(magicSol.count, 7);
  assert.equal(magicSol.activeLanes, 3);
  assert.equal(model.edges.filter((edge) => edge.siteId === 4).length, 0, 'site with zero lanes has no supply line');

  // Scale and node heights match the approved supply geometry.
  approx(model.scaleLeft, 2.31937, 0.001);
  approx(model.scaleRight, 1.86387, 0.001);
  const heights = Object.fromEntries(model.sites.map((node) => [node.id, node.h]));
  approx(heights[6], 181.95, 0.05);
  approx(heights[5], 154.12, 0.05);
  approx(heights[3], 96.14, 0.05);
  approx(heights[2], 33.51, 0.05);
  approx(heights[1], 17.28, 0.05);
  approx(heights[4], 8, 0.001);
  const routeHeight = (id: number) => model.routes.find((node) => node.id === id)!.h;
  approx(routeHeight(1), 9.59, 0.03);
  approx(routeHeight(15), 41.28, 0.03);
  approx(routeHeight(11), 41.28, 0.03);
  approx(routeHeight(14), 41.28, 0.03);
  approx(routeHeight(8), 46.87, 0.03);

  assertFiniteGeometry(model.sites.flatMap((node) => [node.y, node.h]), 'site nodes');
  assertFiniteGeometry(model.routes.flatMap((node) => [node.y, node.h]), 'route nodes');
  assertFiniteGeometry(model.edges.flatMap((edge) => [edge.sy, edge.ty, edge.width]), 'supply edges');
  for (const node of model.sites) {
    assert.ok(node.h >= 8);
    assert.ok(node.y + node.h <= 29 + 563 + 0.5);
  }
  for (const node of model.routes) {
    assert.ok(node.h >= 4);
    assert.ok(node.y + node.h <= 29 + 563 + 0.5);
  }
  let previousSite = -Infinity;
  for (const node of model.sites) {
    assert.ok(node.y > previousSite);
    previousSite = node.y;
  }
  let previousRoute = -Infinity;
  for (const node of model.routes) {
    assert.ok(node.y > previousRoute);
    previousRoute = node.y;
  }
  // Every supply line ends inside both of its endpoint nodes and stays at least 1 unit wide.
  const siteById = new Map(model.sites.map((node) => [node.id, node]));
  const routeById = new Map(model.routes.map((node) => [node.id, node]));
  for (const edge of model.edges) {
    const left = siteById.get(edge.siteId)!;
    const right = routeById.get(edge.routeId)!;
    assert.ok(edge.sy >= left.y + 4 && edge.sy <= left.y + left.h + 0.01, `sy inside site ${edge.key}`);
    assert.ok(edge.ty >= right.y + 2 && edge.ty <= right.y + right.h + 0.01, `ty inside route ${edge.key}`);
    assert.ok(edge.width >= 1, `width of ${edge.key}`);
    const path = supplyEdgePath(edge);
    assert.ok(path.startsWith('M140,'), 'supply band starts at the left node edge');
    assert.ok(!/NaN|undefined|Infinity/.test(path), `supply path must be clean: ${path}`);
  }
  // Wider bands belong to lanes with more aggregated in-pool lanes.
  const wide = model.edges.find((edge) => edge.key === '6:8')!;
  const thin = model.edges.find((edge) => edge.key === '6:19')!;
  assert.ok(wide.width > thin.width);
  assert.ok(thin.width >= 1);
  approx(thin.width, 1 * Math.min(model.scaleLeft, model.scaleRight) * 0.84, 0.001);
});

test('supply model: zero-lane snapshots and zero-lane routes guard against division by zero', () => {
  const base = clone(FIXTURE);
  for (const route of base.routes) route.lanes = [];
  for (const site of base.sites) site.lanes = 0;
  const zero = buildSupplyModel(base);
  assert.equal(zero.empty, true);
  assert.equal(zero.laneTotal, 0);
  assert.equal(zero.scaleLeft, 0);
  assert.equal(zero.scaleRight, 0);
  assert.equal(zero.edges.length, 0);
  assert.equal(zero.routes.length, 30);
  assert.ok(zero.routes.every((node) => node.h === 4 && Number.isFinite(node.y)));
  assert.ok(zero.sites.every((node) => node.h === 8 && Number.isFinite(node.y)));
  // Active means "real demand" only; with lanes cleared the seven live routes keep their demand flag but draw no line.
  assert.equal(zero.routes.filter((node) => node.active).length, 7);

  const empty = buildSupplyModel(syntheticSnapshot({}));
  assert.equal(empty.empty, true);
  assert.equal(empty.edges.length, 0);
});

// ── 3. Colors: theme tokens, never hardcoded palette values ───────────────────

test('route and site colors resolve to theme tokens; zero-traffic models stay neutral', () => {
  assert.equal(routeColor(FIXTURE, 1), 'var(--mh-chart-1)');
  assert.equal(routeColor(FIXTURE, 15), 'var(--mh-chart-2)');
  assert.equal(routeColor(FIXTURE, 11), 'var(--mh-chart-3)');
  assert.equal(routeColor(FIXTURE, 14), 'var(--mh-chart-4)');
  assert.equal(routeColor(FIXTURE, 12), 'var(--mh-status-info)');
  assert.equal(routeColor(FIXTURE, 10), 'var(--mh-status-warning)');
  assert.equal(routeColor(FIXTURE, 4), 'var(--mh-status-success)');
  assert.equal(routeColor(FIXTURE, 2), ROUTE_NEUTRAL_COLOR, 'zero-traffic route is neutral');
  assert.equal(routeColor(FIXTURE, 17), ROUTE_NEUTRAL_COLOR);
  assert.equal(routeColor(FIXTURE, 9999), ROUTE_NEUTRAL_COLOR);
  // Shared stable site palette: site id ascending → chart tokens, then status tokens.
  assert.equal(siteColor(FIXTURE, 1), 'var(--mh-chart-1)');
  assert.equal(siteColor(FIXTURE, 5), 'var(--mh-chart-5)');
  assert.equal(siteColor(FIXTURE, 6), 'var(--mh-status-info)');
  assert.equal(siteColor(FIXTURE, 8), 'var(--mh-status-success)');
  assert.equal(siteColor(FIXTURE, 999), 'var(--mh-text-tertiary)');
  for (let id = 1; id <= 8; id += 1) assert.ok(siteColor(FIXTURE, id).startsWith('var(--mh-'));
});

// ── 4. Formatting: unknown is never zero, a real zero is never hidden ─────────

test('formatting keeps unknown as a dash and real zero as 0', () => {
  assert.equal(formatCount(null, 'en-US'), '—');
  assert.equal(formatCount(undefined, 'en-US'), '—');
  assert.equal(formatCount(0, 'en-US'), '0');
  assert.equal(formatCount(1213, 'en-US'), '1,213');
  assert.equal(formatCount(1213, 'zh-CN'), '1,213');

  assert.equal(formatMultiplier(null), '—');
  assert.equal(formatMultiplier(undefined), '—');
  assert.equal(formatMultiplier(0), '0.00×');
  assert.equal(formatMultiplier(0.05), '0.05×');
  assert.equal(formatMultiplier(1), '1.00×');
  assert.equal(formatMultiplier(0.125), '0.125×');

  assert.equal(formatCompletionPct(null), '—');
  assert.equal(formatCompletionPct(0), '0%');
  assert.equal(formatCompletionPct(100), '100%');
  assert.equal(formatCompletionPct(98.5), '98.5%');
  assert.equal(formatCompletionPct(78.3), '78.3%');

  assert.equal(formatSeconds(null), '—');
  assert.equal(formatSeconds(0), '0.0s');
  assert.equal(formatSeconds(7475), '7.5s');
  assert.equal(formatSeconds(3043), '3.0s');
  assert.equal(formatSeconds(42940), '42.9s');

  assert.equal(sharePct(111, 125), 88.8);
  assert.equal(sharePct(84, 131), 64.1);
  assert.equal(sharePct(1, 166), 0.6);
  assert.equal(sharePct(0, 0), null);
  assert.equal(sharePct(5, 0), null);
  assert.equal(sharePct(0, 10), 0);
  assert.equal(formatSharePct(null, 'en-US'), '—');
  assert.equal(formatSharePct(0, 'en-US'), '0.0%');
  assert.equal(formatSharePct(66.9, 'en-US'), '66.9%');
  assert.equal(formatSharePct(3, 'en-US'), '3.0%');

  assert.equal(formatUsdValue(null, 'en-US'), '—');
  assert.equal(formatUsdValue(undefined, 'en-US'), '—');
  assert.equal(formatUsdAmount(0, 'en-US'), '$0.00');
  assert.equal(formatUsdAmount(991.61475078, 'en-US'), '$991.61');
  assert.equal(formatUsdAmount(0.3930494163, 'en-US'), '$0.39');
  assert.equal(formatUsdAmount(7.860988326, 'en-US'), '$7.86');
  assert.equal(formatUsdAmount(36.18164475, 'zh-CN'), '$36.18');
  assert.equal(formatUsdAmount(0.004, 'en-US'), '<$0.01', 'a tiny non-zero amount stays a bound, not zero');
  // The raw shared formatter keeps up to six decimals when called directly.
  assert.equal(formatUsdValue(991.61475078, 'en-US'), '$991.61475');

  assert.equal(formatZoneDateTime(null, 'Asia/Shanghai'), '—');
  assert.equal(formatZoneDateTime(undefined, 'Asia/Shanghai'), '—');
  assert.equal(formatZoneDateTime('2026-12-21T14:32:37.760Z', 'Asia/Shanghai'), '12-21 22:32');
});

test('fitTextWidth truncates long labels within the column budget without breaking short ones', () => {
  assert.equal(fitTextWidth('workbuddy-deepseek', 108, 10.6), 'workbuddy-deepseek');
  assert.equal(fitTextWidth('限时特价', 108, 10.6), '限时特价');
  const long = 'gemini-2.5-flash-image-preview-with-an-extra-long-suffix';
  const fitted = fitTextWidth(long, 134, 9.3);
  assert.ok(fitted.endsWith('…'));
  assert.ok(fitted.length < long.length);
  assert.ok(fitted.length > 8);
  assert.equal(fitTextWidth('', 100, 10), '');
});

// ── 5. Highlight chains (activeSets) ──────────────────────────────────────────

test('demand highlight: key → its real lanes + target models; model → incoming lanes + keys; edge → both ends', () => {
  const model = buildDemandModel(FIXTURE);

  const route11 = activeSets(FIXTURE, 'demand', { type: 'route', routeId: 11 });
  const expectedRoute11 = model.edges.filter((edge) => edge.routeId === 11);
  assert.equal(route11.ribbons.size, 5);
  assert.deepEqual([...route11.ribbons].sort(), expectedRoute11.map((edge) => demandRibbonKey(edge.channelId)).sort());
  assert.deepEqual(route11.nodes, new Set(['r11', 't10', 't17', 't20', 't21', 't30']));
  assert.ok(route11.nodes.has(routeNodeKey(11)));

  const key17 = activeSets(FIXTURE, 'demand', { type: 'token', tokenId: 17 });
  assert.equal(key17.ribbons.size, 5);
  assert.deepEqual([...key17.ribbons].sort(), model.edges.filter((edge) => edge.tokenId === 17).map((edge) => demandRibbonKey(edge.channelId)).sort());
  assert.deepEqual(key17.nodes, new Set(['t17', 'r15', 'r11', 'r14', 'r10', 'r4']));
  assert.ok(key17.nodes.has(tokenNodeKey(17)));

  const edge = model.edges.find((item) => item.tokenId === 10 && item.routeId === 15)!;
  const edgeSet = activeSets(FIXTURE, 'demand', { type: 'edge', tokenId: 10, routeId: 15 });
  assert.deepEqual([...edgeSet.ribbons], [demandRibbonKey(edge.channelId)]);
  assert.deepEqual(edgeSet.nodes, new Set(['t10', 'r15']));
  // Edge focus may come without a channel id (first matching lane).
  const edgeByPair = activeSets(FIXTURE, 'demand', { type: 'edge', tokenId: 17, routeId: 11 });
  assert.deepEqual([...edgeByPair.ribbons], ['26305']);
  assert.deepEqual(edgeByPair.nodes, new Set(['t17', 'r11']));

  // A key with a single 1-attempt lane still highlights its full chain.
  const tiny = activeSets(FIXTURE, 'demand', { type: 'token', tokenId: 21 });
  assert.equal(tiny.ribbons.size, 1);
  assert.deepEqual(tiny.nodes, new Set(['t21', 'r11']));

  // Site / aggregated-line focus has no meaning in the demand layer.
  assert.equal(activeSets(FIXTURE, 'demand', { type: 'site', siteId: 1 }).ribbons.size, 0);
  assert.equal(activeSets(FIXTURE, 'demand', { type: 'sr', siteId: 1, routeId: 1 }).nodes.size, 0);
  assert.equal(activeSets(FIXTURE, 'demand', null).ribbons.size, 0);
  assert.equal(activeSets(FIXTURE, 'demand', null).nodes.size, 0);
});

test('supply highlight: site → its lines + target models; route → incoming lines + sites; line → both ends', () => {
  const model = buildSupplyModel(FIXTURE);

  const site6 = activeSets(FIXTURE, 'supply', { type: 'site', siteId: 6 });
  const site6Edges = model.edges.filter((edge) => edge.siteId === 6);
  assert.ok(site6Edges.length > 1);
  assert.deepEqual([...site6.ribbons].sort(), site6Edges.map((edge) => edge.key).sort());
  assert.deepEqual(site6.nodes, new Set(['s6', ...site6Edges.map((edge) => `r${edge.routeId}`)]));

  // Zero-lane site: only its own node lights up, no ribbon or target.
  const site4 = activeSets(FIXTURE, 'supply', { type: 'site', siteId: 4 });
  assert.equal(site4.ribbons.size, 0);
  assert.deepEqual(site4.nodes, new Set(['s4']));

  const route15 = activeSets(FIXTURE, 'supply', { type: 'route', routeId: 15 });
  const route15Edges = model.edges.filter((edge) => edge.routeId === 15);
  assert.equal(route15Edges.length, 4);
  assert.deepEqual([...route15.ribbons].sort(), route15Edges.map((edge) => edge.key).sort());
  assert.deepEqual(route15.nodes, new Set(['r15', ...route15Edges.map((edge) => `s${edge.siteId}`)]));

  // Zero-traffic route still highlights its incoming supply lines and sites.
  const route3 = activeSets(FIXTURE, 'supply', { type: 'route', routeId: 3 });
  assert.equal(route3.ribbons.size, 1);
  assert.deepEqual(route3.nodes, new Set(['r3', 's2']));

  const sr = activeSets(FIXTURE, 'supply', { type: 'sr', siteId: 1, routeId: 1 });
  assert.deepEqual([...sr.ribbons], ['1:1']);
  assert.deepEqual(sr.nodes, new Set(['s1', 'r1']));

  // Missing aggregated line → nothing highlighted rather than a broken chain.
  const missing = activeSets(FIXTURE, 'supply', { type: 'sr', siteId: 4, routeId: 1 });
  assert.equal(missing.ribbons.size, 0);
  assert.equal(missing.nodes.size, 0);

  // Inspecting a key from a site archive highlights its site, its containing lines and their models.
  const token17 = activeSets(FIXTURE, 'supply', { type: 'token', tokenId: 17 });
  const expected = model.edges.filter((edge) => edge.siteId === 5 && edge.lanes.some((lane) => lane.tokenId === 17));
  assert.ok(expected.length >= 2);
  assert.deepEqual([...token17.ribbons].sort(), expected.map((edge) => edge.key).sort());
  assert.deepEqual(token17.nodes, new Set(['s5', ...expected.map((edge) => `r${edge.routeId}`)]));

  // A legacy edge focus maps onto its route's supply chain.
  const legacyEdge = activeSets(FIXTURE, 'supply', { type: 'edge', tokenId: 1, routeId: 1 });
  assert.deepEqual([...legacyEdge.ribbons].sort(), model.edges.filter((edge) => edge.routeId === 1).map((edge) => edge.key).sort());

  // Focus ∪ hover: hovering another chain never removes the persistent focus chain.
  const route1Focus = activeSets(FIXTURE, 'supply', { type: 'route', routeId: 1 });
  const merged = mergeActiveSets(route1Focus, site6, null, undefined);
  assert.equal(merged.nodes.size, new Set([...route1Focus.nodes, ...site6.nodes]).size);
  assert.ok(merged.ribbons.has('1:1'));
  assert.ok(merged.ribbons.has('6:15'));
  assert.ok(merged.nodes.has('r1'));
  assert.ok(merged.nodes.has('s6'));
});

// ── 6. Focus / layer / reset state machine ────────────────────────────────────

test('initial state follows the shared selected model, falling back to the highest-demand route', () => {
  const selected = initialAtlasState(FIXTURE, 'gpt-6.1-sol');
  assert.equal(selected.layer, 'demand');
  assert.deepEqual(selected.focus, { type: 'route', routeId: 11 });
  assert.equal(selected.syncedRouteId, 11);

  const unknown = initialAtlasState(FIXTURE, 'not-a-real-route');
  assert.deepEqual(unknown.focus, { type: 'route', routeId: 1 });
  assert.equal(unknown.syncedRouteId, 1);
  assert.equal(defaultAtlasRouteId(FIXTURE), 1);

  // All-zero traffic snapshot: default is the lowest-id route, not a hardcoded id.
  const zero = clone(FIXTURE);
  zero.routes = zero.routes.map((route) => ({ ...route, demand: { ...route.demand, total: 0 } }));
  assert.equal(defaultAtlasRouteId(zero), 1);
  assert.equal(defaultAtlasRouteId(syntheticSnapshot({})), null);
  const empty = initialAtlasState(syntheticSnapshot({}), 'anything');
  assert.equal(empty.focus, null);
  assert.equal(empty.syncedRouteId, null);
});

test('selecting a model/line updates the shared route; selecting a key or site does not', () => {
  let state = initialAtlasState(FIXTURE, 'deepseek-v4.1-flash');
  state = atlasReducer(FIXTURE, state, { type: 'select', focus: { type: 'edge', tokenId: 10, routeId: 15, channelId: 25201 } });
  assert.deepEqual(state.focus, { type: 'edge', tokenId: 10, routeId: 15, channelId: 25201 });
  assert.equal(state.syncedRouteId, 15);

  state = atlasReducer(FIXTURE, state, { type: 'select', focus: { type: 'token', tokenId: 17 } });
  assert.deepEqual(state.focus, { type: 'token', tokenId: 17 });
  assert.equal(state.syncedRouteId, 15, 'inspecting a key keeps the shared model');

  state = atlasReducer(FIXTURE, state, { type: 'select', focus: { type: 'route', routeId: 14 } });
  assert.deepEqual(state.focus, { type: 'route', routeId: 14 });
  assert.equal(state.syncedRouteId, 14);

  state = atlasReducer(FIXTURE, { ...state, layer: 'supply' }, { type: 'select', focus: { type: 'site', siteId: 6 } });
  assert.deepEqual(state.focus, { type: 'site', siteId: 6 });
  assert.equal(state.syncedRouteId, 14, 'inspecting a site keeps the shared model');

  state = atlasReducer(FIXTURE, state, { type: 'select', focus: { type: 'sr', siteId: 6, routeId: 15 } });
  assert.deepEqual(state.focus, { type: 'sr', siteId: 6, routeId: 15 });
  assert.equal(state.syncedRouteId, 15, 'a supply line selects its route');
});

test('layer switch demand → supply maps every focus kind and syncs a mapped route', () => {
  const start: AtlasState = { layer: 'demand', focus: { type: 'route', routeId: 15 }, syncedRouteId: 15 };
  // Route stays; clicking the already-active layer is a no-op (no reset to id 1).
  const same = atlasReducer(FIXTURE, start, { type: 'switch-layer', layer: 'demand' });
  assert.equal(same, start);

  const kept = atlasReducer(FIXTURE, start, { type: 'switch-layer', layer: 'supply' });
  assert.deepEqual(kept, { layer: 'supply', focus: { type: 'route', routeId: 15 }, syncedRouteId: 15 });

  // Edge → route and syncs.
  const edgeState: AtlasState = { layer: 'demand', focus: { type: 'edge', tokenId: 10, routeId: 15, channelId: 25201 }, syncedRouteId: 1 };
  const edgeMapped = atlasReducer(FIXTURE, edgeState, { type: 'switch-layer', layer: 'supply' });
  assert.deepEqual(edgeMapped, { layer: 'supply', focus: { type: 'route', routeId: 15 }, syncedRouteId: 15 });

  // Key → route of its largest real lane, and syncs (token 17 → 111 attempts on route 11).
  const tokenState: AtlasState = { layer: 'demand', focus: { type: 'token', tokenId: 17 }, syncedRouteId: 15 };
  const tokenMapped = atlasReducer(FIXTURE, tokenState, { type: 'switch-layer', layer: 'supply' });
  assert.deepEqual(tokenMapped, { layer: 'supply', focus: { type: 'route', routeId: 11 }, syncedRouteId: 11 });
  assert.equal(topDemandRouteForToken(FIXTURE, 17), 11);
  assert.equal(topDemandRouteForToken(FIXTURE, 1), 1);
  assert.equal(topDemandRouteForToken(FIXTURE, 21), 11);
  assert.equal(topDemandRouteForToken(FIXTURE, 23), null, 'zero-attempt key has no real lane to map');

  // A key with no real flow falls back to the currently synced route.
  const idleToken: AtlasState = { layer: 'demand', focus: { type: 'token', tokenId: 23 }, syncedRouteId: 14 };
  assert.deepEqual(atlasReducer(FIXTURE, idleToken, { type: 'switch-layer', layer: 'supply' }), {
    layer: 'supply',
    focus: { type: 'route', routeId: 14 },
    syncedRouteId: 14,
  });

  // Leftover site/sr focus falls back to the synced route.
  const siteInDemand: AtlasState = { layer: 'demand', focus: { type: 'site', siteId: 6 }, syncedRouteId: 14 };
  assert.deepEqual(atlasReducer(FIXTURE, siteInDemand, { type: 'switch-layer', layer: 'supply' }), {
    layer: 'supply',
    focus: { type: 'route', routeId: 14 },
    syncedRouteId: 14,
  });
});

test('layer switch supply → demand keeps routes, maps site/supply-line to the synced route and keeps a key focus', () => {
  const site: AtlasState = { layer: 'supply', focus: { type: 'site', siteId: 6 }, syncedRouteId: 11 };
  const fromSite = atlasReducer(FIXTURE, site, { type: 'switch-layer', layer: 'demand' });
  assert.deepEqual(fromSite, { layer: 'demand', focus: { type: 'route', routeId: 11 }, syncedRouteId: 11 });

  const sr: AtlasState = { layer: 'supply', focus: { type: 'sr', siteId: 6, routeId: 15 }, syncedRouteId: 15 };
  const fromSr = atlasReducer(FIXTURE, sr, { type: 'switch-layer', layer: 'demand' });
  assert.deepEqual(fromSr, { layer: 'demand', focus: { type: 'route', routeId: 15 }, syncedRouteId: 15 });

  const route: AtlasState = { layer: 'supply', focus: { type: 'route', routeId: 14 }, syncedRouteId: 14 };
  assert.deepEqual(atlasReducer(FIXTURE, route, { type: 'switch-layer', layer: 'demand' }), {
    layer: 'demand',
    focus: { type: 'route', routeId: 14 },
    syncedRouteId: 14,
  });

  // A key inspected inside a site archive keeps its inspector focus while the shared route is untouched.
  const tokenInSupply: AtlasState = { layer: 'supply', focus: { type: 'token', tokenId: 17 }, syncedRouteId: 15 };
  const tokenKept = atlasReducer(FIXTURE, tokenInSupply, { type: 'switch-layer', layer: 'demand' });
  assert.deepEqual(tokenKept, { layer: 'demand', focus: { type: 'token', tokenId: 17 }, syncedRouteId: 15 });

  // Clicking the active supply layer is a no-op and keeps the sr focus.
  assert.equal(atlasReducer(FIXTURE, sr, { type: 'switch-layer', layer: 'supply' }), sr);
});

test('reset returns focus and the shared route to the highest-demand model while keeping the layer', () => {
  const fromSite: AtlasState = { layer: 'supply', focus: { type: 'site', siteId: 6 }, syncedRouteId: 14 };
  const resetSupply = atlasReducer(FIXTURE, fromSite, { type: 'reset' });
  assert.deepEqual(resetSupply, { layer: 'supply', focus: { type: 'route', routeId: 1 }, syncedRouteId: 1 });

  // Reset works even when the default route was already selected and a key was being inspected.
  const fromToken: AtlasState = { layer: 'demand', focus: { type: 'token', tokenId: 17 }, syncedRouteId: 1 };
  const resetDemand = atlasReducer(FIXTURE, fromToken, { type: 'reset' });
  assert.deepEqual(resetDemand, { layer: 'demand', focus: { type: 'route', routeId: 1 }, syncedRouteId: 1 });

  // State transitions are pure: the input object is never mutated.
  assert.deepEqual(fromToken.focus, { type: 'token', tokenId: 17 });
  assert.equal(fromToken.syncedRouteId, 1);

  // With no routes, reset yields no focus instead of throwing.
  assert.deepEqual(atlasReducer(syntheticSnapshot({}), { layer: 'supply', focus: null, syncedRouteId: null }, { type: 'reset' }), {
    layer: 'supply',
    focus: null,
    syncedRouteId: null,
  });
});

test('tower-side route changes replace the inspector focus with the new model and preserve the layer', () => {
  const supply: AtlasState = { layer: 'supply', focus: { type: 'site', siteId: 6 }, syncedRouteId: 14 };
  const changed = atlasReducer(FIXTURE, supply, { type: 'external-route', routeId: 15 });
  assert.deepEqual(changed, { layer: 'supply', focus: { type: 'route', routeId: 15 }, syncedRouteId: 15 });

  const demand: AtlasState = { layer: 'demand', focus: { type: 'token', tokenId: 17 }, syncedRouteId: 1 };
  const next = atlasReducer(FIXTURE, demand, { type: 'external-route', routeId: 11 });
  assert.deepEqual(next, { layer: 'demand', focus: { type: 'route', routeId: 11 }, syncedRouteId: 11 });

  // Unknown route ids fall back to the default route instead of leaving a dangling focus.
  const fallback = atlasReducer(FIXTURE, demand, { type: 'external-route', routeId: 9999 });
  assert.deepEqual(fallback.focus, { type: 'route', routeId: 1 });
  assert.equal(fallback.syncedRouteId, 1);
});

test('resolveAtlasFocus repairs stale references with the current/default route and never throws', () => {
  // Valid focus types are kept.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'token', tokenId: 17 }, 15), { type: 'token', tokenId: 17 });
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'supply', { type: 'site', siteId: 6 }, 15), { type: 'site', siteId: 6 });
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'supply', { type: 'sr', siteId: 6, routeId: 14 }, 15), { type: 'sr', siteId: 6, routeId: 14 });
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'edge', tokenId: 17, routeId: 11 }, 15), {
    type: 'edge',
    tokenId: 17,
    routeId: 11,
    channelId: 26305,
  });

  // Missing key / site / route → fallback route.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'token', tokenId: 9999 }, 15), { type: 'route', routeId: 15 });
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'supply', { type: 'site', siteId: 9999 }, 15), { type: 'route', routeId: 15 });
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'route', routeId: 9999 }, 15), { type: 'route', routeId: 15 });
  // Invalid fallback → default route.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'token', tokenId: 9999 }, 9999), { type: 'route', routeId: 1 });
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', null, 15), { type: 'route', routeId: 15 });

  // Missing edge falls back to its route when that route still exists.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'edge', tokenId: 1, routeId: 15, channelId: 999999 }, 1), { type: 'route', routeId: 15 });
  // Missing supply line falls back to its route.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'supply', { type: 'sr', siteId: 4, routeId: 14 }, 1), { type: 'route', routeId: 14 });
  // Legacy edge focus in supply layer normalises to a route.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'supply', { type: 'edge', tokenId: 10, routeId: 15 }, 1), { type: 'route', routeId: 15 });
  // A site focus that leaked into the demand layer is repaired.
  assert.deepEqual(resolveAtlasFocus(FIXTURE, 'demand', { type: 'site', siteId: 6 }, 15), { type: 'route', routeId: 15 });
  // Empty snapshot → null focus.
  assert.equal(resolveAtlasFocus(syntheticSnapshot({}), 'demand', { type: 'token', tokenId: 1 }, 1), null);

  // focusKey is stable and distinguishes every focus kind.
  const keys = [
    focusKey(null),
    focusKey({ type: 'route', routeId: 1 }),
    focusKey({ type: 'token', tokenId: 1 }),
    focusKey({ type: 'edge', tokenId: 1, routeId: 1, channelId: 1 }),
    focusKey({ type: 'site', siteId: 1 }),
    focusKey({ type: 'sr', siteId: 1, routeId: 1 }),
  ];
  assert.equal(new Set(keys).size, keys.length);
});

// ── 7. Inspector derivations ──────────────────────────────────────────────────

test('route funnel: in-pool = lanes.length, shortlisted = eligibleLanes, chosen = chosenLanes, completed = lanes with succeeded > 0', () => {
  const route = (id: number): RoutingSnapshotRoute => FIXTURE.routes.find((item) => item.id === id)!;
  const deepseek = routeFunnel(route(1));
  assert.equal(deepseek.live, true);
  assert.equal(deepseek.inPool, 3);
  assert.equal(deepseek.eligible, 2);
  assert.equal(deepseek.chosen, 1);
  assert.equal(deepseek.succeededLanes, 1);

  const astra = routeFunnel(route(15));
  assert.deepEqual([astra.inPool, astra.eligible, astra.chosen, astra.succeededLanes], [20, 7, 2, 2]);

  const sol = routeFunnel(route(11));
  assert.deepEqual([sol.inPool, sol.eligible, sol.chosen, sol.succeededLanes], [20, 8, 5, 3]);

  const gpt62 = routeFunnel(route(14));
  assert.deepEqual([gpt62.inPool, gpt62.eligible, gpt62.chosen, gpt62.succeededLanes], [20, 5, 3, 3]);

  // Zero-traffic route: real zero lanes/attempts/results, but no observed candidate planning (unknown → null).
  const idle = routeFunnel(route(2));
  assert.equal(idle.live, false);
  assert.equal(idle.inPool, 2);
  assert.equal(idle.eligible, null);
  assert.equal(idle.chosen, 0);
  assert.equal(idle.succeededLanes, 0);
  assert.equal(idle.withTraffic, 0);

  // A live route whose snapshot omits chosenLanes falls back to the real attempt-bearing lanes.
  const missing: RoutingSnapshotRoute = { ...route(1), demand: { ...route(1).demand, chosenLanes: undefined as unknown as number } };
  assert.equal(routeFunnel(missing).chosen, 1);
});

test('route site groups: real attempts, merged lanes and probe states by site', () => {
  const route11 = FIXTURE.routes.find((route) => route.id === 11)!;
  const groups = routeSiteGroups(route11);
  assert.deepEqual(groups.map((group) => group.siteName), ['magic', 'star', 'sail', '折云']);
  assert.deepEqual(groups.map((group) => group.attempts), [113, 11, 1, 0]);
  const magic = groups[0];
  assert.equal(magic.lanes.length, 7);
  assert.deepEqual(magic.accounts, ['magic-lc']);
  assert.deepEqual(magic.rates, [0.05, 0.12, 0.14, 0.16, 0.25, 0.3]);
  assert.deepEqual(magic.states, { ready: 7, partial: 0, disabled: 0, stopped: 0 });
  const star = groups[1];
  assert.equal(star.states.ready, 4);
  assert.equal(star.states.partial, 1);
  assert.equal(star.succeeded, 10);
  const zero = groups[3];
  assert.equal(zero.attempts, 0);
  assert.equal(zero.rates.length, 1);
  assert.equal(zero.states.ready, 1);

  // Route 14: two supplying sites never served real traffic.
  const route14 = routeSiteGroups(FIXTURE.routes.find((route) => route.id === 14)!);
  assert.deepEqual(route14.map((group) => group.siteName), ['sail', 'magic', 'star', '折云']);
  assert.deepEqual(route14.map((group) => group.attempts), [39, 28, 0, 0]);
  assert.equal(route14[2].states.partial, 2);
  assert.equal(route14[2].lanes.length, 5);
});

test('route observations are data-driven: zero traffic, single waterway, lowest completion, concentration, partial supply, normal loss', () => {
  const route = (id: number): RoutingSnapshotRoute => FIXTURE.routes.find((item) => item.id === id)!;

  // Baseline: highest-demand route: one key/account/rate behind its candidate lanes + only 1 of 2 sites actually served.
  const deepseek = routeObservations(FIXTURE, route(1), 'demand');
  assert.deepEqual(deepseek.map((item) => item.kind), ['singleWaterway', 'partialSupply']);
  const single = deepseek[0];
  assert.equal(single.kind, 'singleWaterway');
  if (single.kind === 'singleWaterway') {
    assert.deepEqual([single.lanes, single.eligible, single.channelId, single.otherLanes], [3, 2, 1, 188]);
    assert.equal(single.site, 'spec');
    assert.equal(single.account, 'agent2api');
    assert.equal(single.rate, 0.05);
  }
  const partial = deepseek[1];
  if (partial.kind === 'partialSupply') {
    assert.deepEqual([partial.supplySites, partial.activeSites], [2, 1]);
    assert.equal(partial.activeNames, 'spec');
    assert.equal(partial.idleNames, 'star');
  }

  // Lowest completion among the 7 active models.
  const gpt62 = routeObservations(FIXTURE, route(14), 'demand');
  assert.deepEqual(gpt62.map((item) => item.kind), ['lowestCompletion', 'partialSupply']);
  const lowest = gpt62[0];
  if (lowest.kind === 'lowestCompletion') {
    assert.deepEqual([lowest.lanes, lowest.eligible, lowest.chosen, lowest.completionPct, lowest.activeRoutes], [20, 5, 3, 78.3, 7]);
  }

  // Real attempts concentrated on one lane (111 of 125 = 88.8%).
  const gpt61 = routeObservations(FIXTURE, route(11), 'demand');
  assert.deepEqual(gpt61.map((item) => item.kind), ['concentrated', 'partialSupply']);
  const concentrated = gpt61[0];
  if (concentrated.kind === 'concentrated') {
    assert.deepEqual([concentrated.eligible, concentrated.chosen, concentrated.site, concentrated.token], [8, 5, 'magic', '限时特价']);
  }

  // Healthy-looking route: only the partial-supply note remains.
  assert.deepEqual(routeObservations(FIXTURE, route(15), 'demand').map((item) => item.kind), ['partialSupply']);

  // Zero-traffic routes: supply exists → note with lane/ready counts; no lanes → the empty variant.
  const zero = routeObservations(FIXTURE, route(2), 'supply');
  assert.deepEqual(zero, [{ kind: 'zeroTraffic', lanes: 2, ready: 0 }]);
  assert.deepEqual(routeObservations(FIXTURE, route(17), 'demand'), [{ kind: 'zeroTraffic', lanes: 1, ready: 0 }]);

  const noLanes: RoutingSnapshotRoute = {
    ...clone(route(3)),
    lanes: [],
    demand: { ...clone(route(3).demand), total: 0, eligibleLanes: 0, chosenLanes: 0 },
  };
  assert.deepEqual(routeObservations(FIXTURE, noLanes, 'demand'), [{ kind: 'zeroTrafficEmpty', lanes: 0, ready: 0 }]);

  // Synthetic route where every supplying site served and the two lanes split traffic evenly → normal loss note.
  const laneA = syntheticLane({
    channelId: 11,
    tokenId: 101,
    tokenName: 'alpha',
    siteId: 1,
    observedEligibleIn: 3,
    actual: { attempts: 5, succeeded: 5, outcomeUnknown: 0, cancelled: 0, failed: 0, completionPct: 100, p50TtftMs: 100, p50DurationMs: 200, p95DurationMs: 300, ttftSamples: 5, requestStatuses: { succeeded: 5 } },
  });
  const laneB = syntheticLane({
    ...laneA,
    channelId: 12,
    tokenId: 102,
    tokenName: 'beta',
    siteId: 2,
    accountId: 2,
    account: 'acct-b',
  });
  const syntheticRoute: RoutingSnapshotRoute = {
    ...clone(route(3)),
    id: 50,
    name: 'synthetic-balanced',
    demand: { ...clone(route(3).demand), total: 10, succeeded: 10, completionPct: 100, eligibleLanes: 2, chosenLanes: 2, protocols: ['chat'] },
    lanes: [laneA, laneB],
  };
  const loss = routeObservations(FIXTURE, syntheticRoute, 'demand');
  assert.deepEqual(loss, [{ kind: 'lossNormal', lanes: 2, eligible: 2, chosen: 2, succeededLanes: 2 }]);
});

test('token flows: models supplied by a key, ordered and shared with real attempts', () => {
  const token17 = FIXTURE.tokens.find((token) => token.id === 17)!;
  const flows = tokenFlows(FIXTURE, token17);
  assert.deepEqual(flows.map((flow) => flow.route.id), [11, 15, 14, 10, 4]);
  assert.deepEqual(flows.map((flow) => flow.attempts), [111, 47, 5, 2, 1]);
  assert.deepEqual(flows.map((flow) => flow.sharePct), [66.9, 28.3, 3.0, 1.2, 0.6]);
  assert.equal(flows.reduce((sum, flow) => sum + flow.attempts, 0), token17.attempts);
  assert.equal(flows[0].lane.channelId, 26305);
  assert.equal(flows[0].lane.rate, 0.05);
  assert.equal(flows[0].lane.actual.succeeded, 108);
  assert.equal(flows[0].lane.actual.outcomeUnknown, 3);
  // Tiny shares still get a visible bar width in the inspector.
  assert.ok(flows[4].shareValue > 0 && flows[4].shareValue < 1);

  const deepseek = tokenFlows(FIXTURE, FIXTURE.tokens.find((token) => token.id === 1)!);
  assert.equal(deepseek.length, 1);
  assert.equal(deepseek[0].attempts, 881);
  assert.equal(deepseek[0].sharePct, 100);
  assert.equal(deepseek[0].shareValue, 100);

  // Zero-attempt keys have no flow rows (the inspector shows an honest empty note instead).
  assert.deepEqual(tokenFlows(FIXTURE, FIXTURE.tokens.find((token) => token.id === 23)!), []);
});

test('site derivations: key ordering, full lane summary, accounts and probe evidence', () => {
  const sail = FIXTURE.sites.find((site) => site.id === 6)!;
  const tokens = siteTokens(FIXTURE, 6);
  assert.equal(tokens.length, 14);
  assert.equal(tokens[0].id, 30, 'enabled key with real attempts comes first');
  assert.deepEqual([tokens[12].id, tokens[13].id], [24, 25], 'disabled keys sort last');
  assert.equal(tokens.filter((token) => token.enabled).length, 12);
  assert.ok(tokens[0].attempts > tokens[1].attempts);

  const laneGroups = siteLaneGroups(FIXTURE, 6);
  assert.equal(laneGroups.reduce((sum, group) => sum + group.lanes.length, 0), sail.lanes);
  assert.equal(laneGroups[0].route.id, 15, 'groups follow route demand order');
  assert.equal(laneGroups[0].lanes.length, 7);
  assert.ok(laneGroups.every((group) => group.lanes.every((lane) => lane.siteId === 6)));
  for (let index = 1; index < laneGroups.length; index += 1) {
    assert.ok(laneGroups[index - 1].route.demand.total >= laneGroups[index].route.demand.total);
  }
  // Site 4 has keys but zero lanes → no lane groups; site 7 has neither → empty too.
  assert.deepEqual(siteLaneGroups(FIXTURE, 4), []);
  assert.deepEqual(siteLaneGroups(FIXTURE, 7), []);

  // Every key of a site is listed for the archive, including zero-attempt and disabled keys.
  assert.deepEqual(siteTokens(FIXTURE, 4).map((token) => token.name), ['聪明企业']);
  assert.equal(siteTokens(FIXTURE, 7).length, 0);
  assert.equal(siteAccounts(FIXTURE, 6).length, 1);
  assert.equal(siteAccounts(FIXTURE, 6)[0].name, 'sail-lc');
  assert.deepEqual(siteAccounts(FIXTURE, 7), []);

  // Evidence summaries: passed lanes list every protocol as ✓; a partial lane keeps its non-passed status.
  const deepseekLane = FIXTURE.routes[0].lanes.find((lane) => lane.channelId === 1)!;
  assert.deepEqual(laneEvidenceList(deepseekLane), [
    { protocol: 'chat', status: 'passed', passed: true },
    { protocol: 'messages', status: 'passed', passed: true },
  ]);
  const partialGroup = routeSiteGroups(FIXTURE.routes.find((route) => route.id === 11)!)[1];
  const partialLane = partialGroup.lanes.find((lane) => laneSupplyState(lane) === 'partial')!;
  const evidence = laneEvidenceList(partialLane);
  assert.ok(evidence.length >= 1);
  assert.ok(evidence.some((item) => !item.passed && item.status !== null), 'partial lane exposes a non-passed status code');
  assert.ok(evidence.some((item) => item.passed));
  // Disabled key lane → stopped; evidence rows keep null entries and extra protocol keys.
  const stoppedLane = FIXTURE.routes.flatMap((route) => route.lanes).find((lane) => !lane.tokenEnabled)!;
  assert.equal(laneSupplyState(stoppedLane), 'stopped');
  const oddLane = clone(deepseekLane);
  oddLane.protocols = ['chat'];
  oddLane.evidence = { chat: { ...deepseekLane.evidence.chat!, status: 'passed' }, extra: null, retryProto: { ...deepseekLane.evidence.chat!, status: 'retry' } };
  assert.deepEqual(laneEvidenceList(oddLane), [
    { protocol: 'chat', status: 'passed', passed: true },
    { protocol: 'extra', status: null, passed: false },
    { protocol: 'retryProto', status: 'retry', passed: false },
  ]);
  assert.equal(countDisabledKeyLanes(FIXTURE), 4);
});

test('site insights are data-driven and match the approved cockpit narrative', () => {
  const site = (id: number) => FIXTURE.sites.find((item) => item.id === id)!;
  const biggest = siteInsight(FIXTURE, site(1));
  assert.deepEqual(biggest, { kind: 'biggestBalance', siteName: 'spec', tokensEnabled: 1, rate: 0.05, attempts: 881 });
  const thickest = siteInsight(FIXTURE, site(6));
  assert.deepEqual(thickest, { kind: 'thickestSupply', siteName: 'sail', tokensEnabled: 12, lanes: 75, attempts: 46 });
  const mismatch = siteInsight(FIXTURE, site(2));
  assert.deepEqual(mismatch, { kind: 'rateNameMismatch', tokenName: '0.25', effectiveRate: 0.15, lanes: 11, passed: 22 });
  const noEntry = siteInsight(FIXTURE, site(4));
  assert.deepEqual(noEntry, { kind: 'hasBalanceNoEntry', accountName: '聪明-lc', tokensEnabled: 1, tokenName: '聪明企业', failed: 18, effectiveRate: 0.085 });
  assert.equal(siteInsight(FIXTURE, site(3)), null);
  assert.equal(siteInsight(FIXTURE, site(5)), null);
  assert.equal(siteInsight(FIXTURE, site(7)), null, 'site without account/tokens has no narrative');
  assert.equal(siteInsight(FIXTURE, site(8)), null);
});

test('real-traffic lane details: shares, anomalies, prices and optional buckets never fabricate costs or zeros', () => {
  const edge = findDemandEdge(FIXTURE, { channelId: 26305 })!;
  assert.ok(edge);
  assert.equal(edge.tokenId, 17);
  assert.equal(edge.routeId, 11);
  assert.equal(edge.attempts, 111);
  assert.equal(sharePct(edge.attempts, edge.route.demand.total), 88.8);
  assert.equal(sharePct(edge.attempts, edge.token.attempts), 66.9);
  // Anomaly counts are real: 111 attempts → 108 succeeded, 3 unknown.
  assert.equal(edge.lane.actual.outcomeUnknown, 3);
  assert.equal(edge.lane.actual.succeeded, 108);
  assert.equal(edge.lane.actual.p50TtftMs, 3998);

  // Price fields: snapshot has none configured on any lane → no USD cost is inferred.
  const allLanes = FIXTURE.routes.flatMap((route) => route.lanes);
  assert.ok(allLanes.every((lane) => !hasConfiguredPrice(lane)));
  const priced = clone(edge.lane);
  priced.prices = { inputPriceMicro: 0, outputPriceMicro: null, cacheReadPriceMicro: null, cacheWritePriceMicro: null };
  assert.equal(hasConfiguredPrice(priced), true, 'a real zero price still counts as configured');
  priced.prices = { inputPriceMicro: null, outputPriceMicro: null, cacheReadPriceMicro: null, cacheWritePriceMicro: null };
  assert.equal(hasConfiguredPrice(priced), false);

  // Finding by token+route (without channelId) resolves the first matching real lane.
  assert.equal(findDemandEdge(FIXTURE, { tokenId: 10, routeId: 15 })?.channelId, 25201);
  assert.equal(findDemandEdge(FIXTURE, { tokenId: 1, routeId: 15 }), undefined);
  assert.equal(findSupplyEdge(FIXTURE, 6, 15)?.count, 7);
  assert.equal(findSupplyEdge(FIXTURE, 4, 1), undefined);
});

test('optional backend buckets: sparse keys.outcomes, zero concurrency, empty rates and unknown evidence never break Atlas', () => {
  const sparse = clone(FIXTURE);
  // Backend emits only the status buckets that actually occurred.
  sparse.keys = sparse.keys.map((key) => ({ ...key, outcomes: { succeeded: key.succeeded } }));
  sparse.accounts = sparse.accounts.map((account) => ({ ...account, concurrency: 0, upstreamStatus: null, todayActualCost: null, todayRequests: null }));
  sparse.sites = sparse.sites.map((site) => ({ ...site, rates: [] }));
  // A lane may carry a null rate and null evidence rows.
  sparse.routes[0].lanes[0].rate = null;
  sparse.routes[0].lanes[0].evidence = { chat: { ...sparse.routes[0].lanes[0].evidence.chat!, status: 'passed' }, messages: null };

  const demand = buildDemandModel(sparse);
  const supply = buildSupplyModel(sparse);
  assert.equal(demand.edges.length, 14);
  assert.equal(demand.totalAttempts, 1213);
  assert.equal(supply.edges.length, 56);
  assert.equal(supply.laneTotal, 191);
  assert.equal(hasConfiguredPrice(sparse.routes[0].lanes[0]), false);
  assert.equal(formatMultiplier(sparse.routes[0].lanes[0].rate), '—');
  assert.equal(formatMultiplier(sparse.routes[0].lanes[0].groupRate), '0.05×');
  // Zero concurrency is a real zero, not unknown; null costs stay dashes.
  assert.equal(formatCount(sparse.accounts[0].concurrency, 'en-US'), '0');
  assert.equal(formatUsdAmount(sparse.accounts[0].todayActualCost, 'en-US'), '—');
  assert.equal(formatUsdAmount(sparse.accounts[0].todayActualCost ?? null, 'zh-CN'), '—');
  // Empty site.rates is tolerated (the UI never reads it); group rates still come from lane rates.
  assert.deepEqual(sparse.sites[0].rates, []);
  assert.equal(routeSiteGroups(sparse.routes[0])[0].rates.length, 1);
  // A lane with a missing evidence row is no longer "all passed" → partial.
  assert.equal(laneSupplyState(sparse.routes[0].lanes[0]), 'partial');
  assert.deepEqual(laneEvidenceList(sparse.routes[0].lanes[0]).map((item) => item.passed), [true, false]);
  // The demand model still finds every edge, and token flows stay stable.
  const flows = tokenFlows(sparse, sparse.tokens.find((token) => token.id === 17)!);
  assert.deepEqual(flows.map((flow) => flow.attempts), [111, 47, 5, 2, 1]);
  // A null rate breaks the "all candidates share one rate" premise, so only the partial-supply observation remains.
  assert.deepEqual(routeObservations(sparse, sparse.routes.find((route) => route.id === 1)!, 'demand').map((item) => item.kind), ['partialSupply']);
});

// ── 8. Locales and static guards ──────────────────────────────────────────────

const ATLAS_DIR = fileURLToPath(new URL('../src/features/routing/atlas/', import.meta.url));
const atlasSources = readdirSync(ATLAS_DIR)
  .filter((name) => /\.(ts|tsx|css)$/.test(name))
  .map((name) => ({ name, content: readFileSync(`${ATLAS_DIR}${name}`, 'utf8') }));
const atlasCode = atlasSources.filter((file) => /\.(ts|tsx)$/.test(file.name));

function flatten(value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flatten(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else {
    out[prefix] = String(value);
  }
  return out;
}

const zh = flatten(JSON.parse(readFileSync(`${WEB_ROOT}/src/locales/zh-CN/routingAtlas.json`, 'utf8')));
const en = flatten(JSON.parse(readFileSync(`${WEB_ROOT}/src/locales/en-US/routingAtlas.json`, 'utf8')));

test('routingAtlas locales: zh-CN and en-US are key-identical with matching interpolation placeholders', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.ok(Object.keys(zh).length > 100);
  for (const key of Object.keys(zh)) {
    assert.ok(zh[key].trim().length > 0, `zh ${key} must not be empty`);
    if (!key.startsWith('units.')) assert.ok(en[key].trim().length > 0, `en ${key} must not be empty`);
    const placeholders = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
    assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), `placeholder parity for ${key}`);
  }
  // Every Atlas copy key is referenced literally in the Atlas TS/TSX sources (i18n:check counts them as used).
  const allCode = atlasCode.map((file) => file.content).join('\n');
  for (const key of Object.keys(zh)) {
    assert.ok(allCode.includes(`'${key}'`) || allCode.includes(`"${key}"`), `routingAtlas key ${key} must be referenced literally`);
  }
  // No multi-tenant vocabulary (web-check FR-SU-012) sneaks into either locale.
  const forbidden = /团队|成员|邀请|席位|工作区|组织|空间|协作|\bteams?\b|\bmembers?\b|\binvite(?:s|d|r)?\b|\bseats?\b|\bworkspaces?\b|\borganizations?\b|\bcollaborat(?:e|ion|ive)?\b/i;
  assert.equal(forbidden.test(JSON.stringify(zh)), false);
  assert.equal(forbidden.test(JSON.stringify(en)), false);
});

test('static guards: no hardcoded copy, mockup names, route-id special cases or palette hex in atlas sources', () => {
  const forbiddenNames = [
    'workbuddy',
    'deepseek',
    'gpt-6',
    'gpt-5',
    'gpt-image',
    'claude',
    'gemini-3',
    'gemini-4',
    '限时特价',
    '福利组',
    '不降智',
    '折云',
    '聪明',
    '启元',
    '玩具',
  ];
  for (const file of atlasSources) {
    for (const name of forbiddenNames) {
      assert.equal(file.content.includes(name), false, `${file.name} must not hardcode snapshot-specific name ${name}`);
    }
    // Harbor light mockup hex values must never appear; colors come from --mh-* tokens / color-mix.
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(file.content), false, `${file.name} must not contain hex color literals`);
  }
  const stripComments = (content: string) => content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const file of atlasSources) {
    if (/\b(?:spec|magic|star|sail)\b/.test(stripComments(file.content))) {
      assert.fail(`${file.name} must not hardcode a mockup site name`);
    }
  }
  for (const file of atlasCode) {
    // No hardcoded CJK copy in TS/TSX (comments included; copy lives in routingAtlas.json).
    assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(stripComments(file.content)), false, `${file.name} must not contain CJK text outside comments`);
    // No id-specific branches such as `route.id === 1` or `siteId === 6`.
    assert.equal(/\b(?:routeId|route\.id|siteId|site\.id|tokenId|token\.id|channelId)\s*===\s*\d+/.test(file.content), false, `${file.name} must not special-case numeric ids`);
    assert.equal(/\b\d+\s*===\s*(?:routeId|route\.id|siteId|site\.id|tokenId|token\.id)\b/.test(file.content), false, `${file.name} must not special-case numeric ids`);
    // No direct DOM history/network access: the shell owns URL state and the view is read-only.
    assert.equal(/\bhistory\.(?:pushState|replaceState)\b/.test(file.content), false, `${file.name} must not touch history`);
    assert.equal(/\bfetch\s*\(/.test(file.content), false, `${file.name} must not fetch`);
  }
  // The CSS is self-contained under the mh-atlas- prefix and never imports another palette.
  const css = atlasSources.find((file) => file.name === 'atlas.css')!.content;
  assert.ok(css.includes('.mh-atlas'));
  assert.equal(/@import\b/.test(css), false);
  // Only theme tokens drive color: every color-ish declaration resolves through var(--mh-*.
  const colorDeclarations = [...css.matchAll(/(?:color|background|fill|stroke|border-color|outline-color|stop-color|box-shadow|text-shadow)\s*:\s*([^;]+);/g)].map((match) => match[1]);
  for (const declaration of colorDeclarations) {
    if (!/var\(--mh-|var\(--atlas-|currentColor|transparent|inherit|none|normal/.test(declaration)) {
      assert.fail(`unexpected color source in atlas.css: ${declaration}`);
    }
  }
});

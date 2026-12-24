import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROUTING_WINDOWS,
  defaultRouteName,
  formatCompletionPct,
  formatMultiplier,
  formatSeconds,
  formatZoneDateTime,
  formatZoneTime,
  laneSupplyState,
  parseRoutingWindow,
  routesWithTraffic,
  sortedRoutesByDemand,
} from '../src/features/routing/model-pool-routing.ts';

// FR-UI-034: contract checks for the single-page cockpit shell and its shared
// read-only derivations. Browser behaviour is covered separately by the QA run.
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const srcRoot = join(root, 'src');
const snapshot = JSON.parse(
  readFileSync(join(root, '..', 'mockups/model-pool-routing-redesign/data.json'), 'utf8'),
);

test('default model follows real demand, never route id order', () => {
  assert.equal(defaultRouteName(snapshot), 'deepseek-v4.1-flash');
  const shuffled = {
    ...snapshot,
    routes: snapshot.routes.slice().reverse(),
  };
  assert.equal(defaultRouteName(shuffled), 'deepseek-v4.1-flash');

  // Equal demand keeps the lower id stable; zero-demand snapshots still pick one route.
  const tied = {
    ...snapshot,
    routes: [
      { ...snapshot.routes[0], id: 9, name: 'tie-high-id', demand: { ...snapshot.routes[0].demand, total: 4 } },
      { ...snapshot.routes[0], id: 2, name: 'tie-low-id', demand: { ...snapshot.routes[0].demand, total: 4 } },
    ],
  };
  assert.equal(defaultRouteName(tied), 'tie-low-id');
  assert.equal(defaultRouteName({ ...snapshot, routes: [] }), '');
});

test('real-traffic routes are sorted by demand and exclude zero-traffic models', () => {
  const live = routesWithTraffic(snapshot.routes);
  assert.equal(live.length, 7);
  assert.equal(live[0].name, 'deepseek-v4.1-flash');
  assert.equal(live.at(-1)?.name, 'gpt-5.6-sol');
  for (let index = 1; index < live.length; index += 1) {
    const previous = live[index - 1].demand.total;
    const current = live[index].demand.total;
    assert.ok(previous >= current, 'demand must be non-increasing');
  }
  assert.equal(sortedRoutesByDemand(snapshot.routes).length, 30);
  assert.equal(sortedRoutesByDemand(snapshot.routes)[0].id, 1);
});

test('supply-side lane state distinguishes real disabled keys and missing evidence', () => {
  const lanes = snapshot.routes.flatMap((route: any) => route.lanes);
  const anyLane = lanes[0];
  assert.equal(laneSupplyState(anyLane), 'ready');
  assert.equal(laneSupplyState({ ...anyLane, tokenEnabled: false }), 'stopped');
  assert.equal(laneSupplyState({ ...anyLane, enabled: false }), 'disabled');
  assert.equal(laneSupplyState({ ...anyLane, evidence: {} }), 'partial');
  assert.equal(
    laneSupplyState({ ...anyLane, evidence: { chat: null, messages: { ...anyLane.evidence.chat, status: 'passed' } } }),
    'partial',
  );
  const stopped = lanes.find((lane: any) => !lane.tokenEnabled);
  assert.ok(stopped, 'fixture must contain a lane whose parent key is disabled');
  assert.equal(laneSupplyState(stopped), 'stopped');
});

test('unknown stays a dash; real zero stays zero; multipliers are not dollars', () => {
  assert.equal(formatMultiplier(null), '—');
  assert.equal(formatMultiplier(undefined), '—');
  assert.equal(formatMultiplier(0), '0.00×');
  assert.equal(formatMultiplier(0.05), '0.05×');
  assert.equal(formatMultiplier(1), '1.00×');
  assert.equal(formatMultiplier(0.125), '0.125×');
  assert.equal(formatCompletionPct(null), '—');
  assert.equal(formatCompletionPct(0), '0%');
  assert.equal(formatCompletionPct(78.3), '78.3%');
  assert.equal(formatCompletionPct(100), '100%');
  assert.equal(formatSeconds(null), '—');
  assert.equal(formatSeconds(0), '0.0s');
  assert.equal(formatSeconds(7500), '7.5s');
});

test('zone formatting uses the business zone and never hardcodes UTC+8', () => {
  assert.equal(formatZoneTime('2026-12-21T14:37:19Z', 'Asia/Shanghai'), '22:37');
  assert.equal(formatZoneTime('2026-12-21T14:37:19Z', 'Asia/Shanghai', true), '22:37:19');
  assert.equal(formatZoneTime('2026-12-21T14:37:19Z', 'UTC', true), '14:37:19');
  assert.equal(formatZoneDateTime('2026-12-21T14:37:19Z', 'Asia/Shanghai'), '12-21 22:37');
  assert.equal(formatZoneDateTime(null, 'Asia/Shanghai'), '—');
  assert.equal(formatZoneTime('not-a-date', 'Asia/Shanghai'), '—');
});

test('shell wires one snapshot request, deep links, both views and retained management', () => {
  const page = readFileSync(join(srcRoot, 'features/routing/RoutingPage.tsx'), 'utf8');
  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  const routes = readFileSync(join(srcRoot, 'app/routes.ts'), 'utf8');
  assert.ok(endpoints.includes('/model-pool-routing/snapshot'));
  assert.ok(endpoints.includes('modelPoolRoutingSnapshot'));
  assert.ok(page.includes('api.modelPoolRoutingSnapshot'));
  assert.equal((page.match(/api\.modelPoolRoutingSnapshot/g) ?? []).length, 1);
  assert.ok(page.includes("searchParams.get('view')"));
  assert.ok(page.includes("searchParams.get('route')"));
  assert.ok(page.includes('initialSearch={legacySearch}'));
  assert.ok(page.includes('<TowerView'));
  assert.ok(page.includes('<AtlasView'));
  assert.ok(page.includes('resetSignal={resetSignal}'));
  assert.ok(page.includes('onResetView={handleResetView}'));
  assert.ok(page.includes('simulationOpen={simulationOpen}'));
  assert.ok(page.includes('<RouteDrawer'));
  assert.ok(page.includes('routingKeys.routes()'));
  assert.ok(page.includes("event.key === '1'"));
  assert.ok(page.includes("event.key === '3'"));
  assert.ok(routes.includes("'/routing': () => import('@/features/routing/RoutingPage')"));
  for (const removed of ['ModelPoolDrawer', 'PoolViews', 'ConclusionBand']) {
    assert.equal(page.includes(removed), false, `retired ${removed} must not return to the shell`);
  }
});

// FR-UI-034 / DEC-044: traffic window defaults to 7d, accepts only 7d/30d/all and keeps
// each window in its own query cache entry; "all" never auto-refreshes.
test('routing snapshot window defaults to 7d, validates values and only all skips polling', () => {
  assert.deepEqual([...ROUTING_WINDOWS], ['7d', '30d', 'all']);
  assert.equal(parseRoutingWindow(null), '7d');
  assert.equal(parseRoutingWindow(''), '7d');
  assert.equal(parseRoutingWindow('7d'), '7d');
  assert.equal(parseRoutingWindow('30d'), '30d');
  assert.equal(parseRoutingWindow('all'), 'all');
  assert.equal(parseRoutingWindow('24h'), '7d', 'unknown window falls back to the default');
  assert.equal(parseRoutingWindow('ALL'), '7d', 'window values are lower-case stable codes');

  const page = readFileSync(join(srcRoot, 'features/routing/RoutingPage.tsx'), 'utf8');
  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  assert.ok(page.includes("searchParams.get('window')"));
  assert.ok(page.includes('parseRoutingWindow(rawWindow)'));
  assert.ok(page.includes('queryKey: [...SNAPSHOT_KEY, snapshotWindow]'));
  assert.ok(page.includes('queryFn: () => api.modelPoolRoutingSnapshot(snapshotWindow)'));
  assert.ok(page.includes("refetchInterval: snapshotWindow === 'all' ? false : 30_000"));
  assert.ok(page.includes("refetchOnWindowFocus: snapshotWindow !== 'all'"));
  assert.ok(page.includes('data-testid="routing-window-switch"'));
  assert.ok(page.includes('aria-pressed={snapshotWindow === item}'));
  assert.ok(endpoints.includes('modelPoolRoutingSnapshot: (window: RoutingWindow = \'7d\')'));
  assert.ok(endpoints.includes('snapshot?window=${window}'));
  for (const language of ['zh-CN', 'en-US']) {
    const routing = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'routing.json'), 'utf8'));
    for (const key of ['windowGroupAria', 'windowOption7d', 'windowOption30d', 'windowOptionAll', 'windowScopeHint', 'windowAllHint']) {
      assert.equal(typeof routing.page[key], 'string', `${language} routing.page.${key}`);
      assert.ok(routing.page[key].trim().length > 0);
    }
  }
});

test('old cards/matrix components are retired; kept drawer + locales are still present', () => {
  assert.equal(existsSync(join(srcRoot, 'features/routing/ModelPoolDrawer.tsx')), false);
  assert.equal(existsSync(join(srcRoot, 'features/routing/PoolViews.tsx')), false);
  assert.ok(existsSync(join(srcRoot, 'features/routing/RouteDrawer.tsx')));
  assert.ok(existsSync(join(srcRoot, 'features/routing/RouteSettingsForm.tsx')));
  for (const language of ['zh-CN', 'en-US']) {
    const routing: any = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'routing.json'), 'utf8'));
    for (const key of ['titleTower', 'titleAtlas', 'viewSwitchAria', 'simulation', 'manageRoute', 'snapshot', 'stamp']) {
      assert.equal(typeof routing.page[key], 'string', `${language} routing.page.${key}`);
      assert.ok(routing.page[key].trim().length > 0);
    }
    for (const key of ['loading', 'errorTitle', 'emptyTitle', 'emptyDescription', 'staleWarning']) {
      assert.equal(typeof routing.state[key], 'string', `${language} routing.state.${key}`);
    }
    for (const key of ['priority', 'stable_first', 'round_robin', 'fair_share', 'cost_first', 'balanced']) {
      assert.equal(typeof routing.domain.strategy[key], 'string', `${language} routing.domain.strategy.${key}`);
    }
    for (const key of ['eligible', 'effective_rate_above_maximum', 'evidence_failed', 'upstream_status_expired', 'protocol_conversion_unsupported']) {
      assert.equal(typeof routing.domain.reason[key], 'string', `${language} routing.domain.reason.${key}`);
    }
    for (const key of ['ready', 'partial', 'disabled', 'stopped']) {
      assert.equal(typeof routing.domain.laneState[key], 'string', `${language} routing.domain.laneState.${key}`);
    }
    // Retained route-management drawer still resolves its existing copy.
    assert.equal(typeof routing.routes.drawer.title, 'string');
    assert.equal(typeof routing.settings.conversionHint, 'string');
  }
});

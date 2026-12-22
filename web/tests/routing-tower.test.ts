// FR-UI-034: Route Tower + what-if drawer model tests.
// Pure functions run against the checked-in mockup snapshot (data.json) plus synthetic
// routes that prove the rules are data-driven, never keyed on a route id or model name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DASH,
  formatMicro,
  formatNumber,
} from '../src/lib/format.ts';
import {
  formatCompletionPct,
  formatMultiplier,
  formatSeconds,
  formatSecondsPrecise,
  routesWithTraffic,
  sortedRoutesByDemand,
} from '../src/features/routing/model-pool-routing.ts';
import {
  allPricesUnset,
  assessRisk,
  buildSimulation,
  commonPriority,
  eligibleCandidates,
  isRateAboveCap,
  keyCapForRoute,
  laneActualSummary,
  laneClass,
  laneEvidenceList,
  maxRouteDemand,
  priceItems,
  priorityInfo,
  protocolNeedsAttention,
  railScopeCounts,
  rankEligibleLanes,
  resolveInitialScope,
  routeNo,
  sortedLanes,
  sortedReasons,
  steadyTier,
  STEADY_TIER_THRESHOLD,
  topReason,
  trafficBarWidth,
  visibleRoutes,
} from '../src/features/routing/tower/tower-model.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const repoRoot = resolve(webRoot, '..');
const towerDir = resolve(webRoot, 'src/features/routing/tower');
const zhDict = JSON.parse(readFileSync(resolve(webRoot, 'src/locales/zh-CN/routingTower.json'), 'utf8'));
const enDict = JSON.parse(readFileSync(resolve(webRoot, 'src/locales/en-US/routingTower.json'), 'utf8'));
const snapshot = JSON.parse(
  readFileSync(resolve(repoRoot, 'mockups/model-pool-routing-redesign/data.json'), 'utf8'),
);

function flatten(value, prefix = '', out = new Set()) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, out);
  } else if (prefix) {
    out.add(prefix);
  }
  return out;
}

/** Minimal i18next-compatible interpolator over a routingTower dictionary. */
function makeT(dict) {
  return (key, params = {}) => {
    const path = key.replace(/^routingTower:/, '').split('.');
    let value = dict;
    for (const part of path) value = value?.[part];
    if (typeof value !== 'string') throw new Error(`missing locale key ${key}`);
    return value.replace(/\{\{(\w+)\}\}/g, (_, name) => (params[name] === undefined || params[name] === null ? '' : String(params[name])));
  };
}

const zhT = makeT(zhDict);
const enT = makeT(enDict);
const routeById = (id) => snapshot.routes.find((route) => route.id === id);
const realCtxZh = { routes: snapshot.routes, keys: snapshot.keys, locale: 'zh-CN', t: zhT };
const realCtxEn = { routes: snapshot.routes, keys: snapshot.keys, locale: 'en-US', t: enT };

const NIL_PRICES = {
  inputPriceMicro: null,
  outputPriceMicro: null,
  cacheReadPriceMicro: null,
  cacheWritePriceMicro: null,
};

function actual(overrides = {}) {
  return {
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
    ...overrides,
  };
}

function passedEvidence() {
  return {
    status: 'passed',
    http_status: 200,
    error_code: null,
    failure_class: 'none',
    tested_at: '2026-12-21T10:00:00Z',
    valid_until: '2026-12-22T10:00:00Z',
    fail_count: 0,
    owner: 'active',
  };
}

function makeLane(id, overrides = {}) {
  const { actual: actualOverrides, evidence, protocols, ...rest } = overrides;
  return {
    channelId: id,
    tokenId: id,
    tokenName: `tok-${id}`,
    tokenEnabled: true,
    siteId: 1,
    site: 'site-a',
    accountId: 1,
    account: 'acct-a',
    upstreamModel: 'synthetic-upstream',
    priority: 0,
    enabled: true,
    protocols: protocols ?? ['chat'],
    prices: { ...NIL_PRICES },
    rate: 0.1,
    groupRate: 0.1,
    snapshotRate: 0.1,
    billingValidUntil: null,
    evidence: evidence ?? { chat: passedEvidence() },
    observedEligibleIn: 0,
    observedChosenIn: 0,
    observedReasons: {},
    actual: actual(actualOverrides ?? {}),
    ...rest,
  };
}

function makeDemand(overrides = {}) {
  return {
    total: 0,
    succeeded: 0,
    cancelled: 0,
    outcomeUnknown: 0,
    failed: 0,
    running: 0,
    completionPct: null,
    promptTokens: 0,
    completionTokens: 0,
    avgDurationMs: null,
    p50DurationMs: null,
    p95DurationMs: null,
    p50TtftMs: null,
    p95TtftMs: null,
    ttftSamples: 0,
    firstAt: null,
    lastAt: null,
    keys: [],
    protocols: [],
    reasons: {},
    avgCandidates: null,
    eligibleLanes: 0,
    chosenLanes: 0,
    eligibleIn: {},
    chosenIn: {},
    anomalies: [],
    ...overrides,
  };
}

function makeRoute(id, overrides = {}) {
  const { lanes = [], demand = {}, ...rest } = overrides;
  return {
    id,
    name: `synthetic-model-${id}`,
    enabled: true,
    strategy: 'priority',
    settings: {
      strategy: 'priority',
      maxAttempts: 3,
      timeoutSeconds: 300,
      allowConversion: false,
      allowContinuation: false,
    },
    createdAt: '2026-12-21T00:00:00Z',
    demand: makeDemand(demand),
    lanes,
    ...rest,
  };
}

function makeKey(name, maxRate) {
  return { id: 1, name, maxRate };
}

/** A single chosen lane that already carries real traffic. */
function chosenLane(id, overrides = {}) {
  const { actual: actualOverrides, attempts: attemptsOverride, succeeded: succeededOverride, ...rest } = overrides;
  const attempts = attemptsOverride ?? 10;
  const succeeded = succeededOverride ?? attempts;
  return makeLane(id, {
    rate: 0.1,
    observedEligibleIn: attempts,
    observedChosenIn: attempts,
    observedReasons: { eligible: attempts },
    ...rest,
    actual: {
      attempts,
      succeeded,
      completionPct: attempts > 0 ? Math.round((succeeded / attempts) * 1000) / 10 : null,
      p50TtftMs: 1000,
      p50DurationMs: 2000,
      ttftSamples: succeeded,
      ...(actualOverrides ?? {}),
    },
  });
}

function listTowerSources() {
  return readdirSync(towerDir)
    .filter((name) => /\.(ts|tsx)$/.test(name))
    .map((name) => ({ name, text: readFileSync(join(towerDir, name), 'utf8') }));
}

function stripComments(content) {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// ---------------------------------------------------------------------------
// 1. Rail: visible routes, scope counts, search and initial scope
// ---------------------------------------------------------------------------

test('real scope lists only routes with traffic, ordered by demand desc then id asc', () => {
  const real = visibleRoutes(snapshot.routes, 'real', '');
  assert.deepEqual(real.map((route) => route.id), [1, 15, 11, 14, 12, 10, 4]);
  assert.deepEqual(real.map((route) => route.demand.total), [881, 131, 125, 69, 6, 2, 1]);
  assert.deepEqual(routesWithTraffic(snapshot.routes).map((route) => route.id), real.map((route) => route.id));
});

test('all scope includes zero-traffic routes sorted by demand desc then id asc; counts stay true', () => {
  const all = visibleRoutes(snapshot.routes, 'all', '');
  assert.equal(all.length, 30);
  assert.deepEqual(all.slice(0, 7).map((route) => route.id), [1, 15, 11, 14, 12, 10, 4]);
  assert.deepEqual(all.slice(7).map((route) => route.id), [2, 3, 5, 6, 7, 8, 9, 13, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  const zeroCount = all.filter((route) => route.demand.total === 0).length;
  assert.equal(zeroCount, 23);
  assert.equal(all[all.length - 1].demand.total, 0);
  assert.deepEqual(railScopeCounts(snapshot.routes), { realCount: 7, totalCount: 30, enabledZeroTrafficCount: 23 });
});

test('rail search is case-insensitive on the route/model name only and reports matching counts', () => {
  const image = visibleRoutes(snapshot.routes, 'all', 'IMAGE');
  assert.equal(image.length, 7);
  assert.ok(image.every((route) => route.name.toLowerCase().includes('image')));
  assert.ok(image.every((route) => route.demand.total === 0));
  assert.equal(visibleRoutes(snapshot.routes, 'real', 'image').length, 0);
  assert.deepEqual(visibleRoutes(snapshot.routes, 'real', '  GPT-6.1 ').map((route) => route.id), [11, 12]);
  // Matches both the active gpt-6.2-sol and the zero-traffic gpt-6.2-astra route.
  assert.deepEqual(visibleRoutes(snapshot.routes, 'all', 'gpt-6.2').map((route) => route.id), [14, 13]);
  assert.deepEqual(visibleRoutes(snapshot.routes, 'real', 'gpt-6.2').map((route) => route.id), [14]);
  // Token names, site names and upstream model names are not searchable.
  assert.equal(visibleRoutes(snapshot.routes, 'all', '限时特价').length, 0);
  assert.equal(visibleRoutes(snapshot.routes, 'all', 'magic').length, 0);
  assert.equal(visibleRoutes(snapshot.routes, 'all', 'agent2api').length, 0);
  assert.equal(visibleRoutes(snapshot.routes, 'all', 'zzz-no-such-route').length, 0);
});

test('initial scope: zero-traffic selection opens all; legacy search with only zero-traffic matches opens all', () => {
  assert.equal(resolveInitialScope(snapshot.routes, 'deepseek-v4.1-flash', undefined), 'real');
  assert.equal(resolveInitialScope(snapshot.routes, 'deepseek-v4.1-flash', ''), 'real');
  assert.equal(resolveInitialScope(snapshot.routes, 'deepseek-v4.1-flash', 'gpt-6.1'), 'real');
  assert.equal(resolveInitialScope(snapshot.routes, 'deepseek-v4.1-flash', 'zzz'), 'real');
  // Zero-traffic route selected (e.g. synced from Atlas or a deep link): it must be visible.
  assert.equal(resolveInitialScope(snapshot.routes, 'gpt-image-2', undefined), 'all');
  // Legacy ?search=image only matches zero-traffic routes: first paint must show them.
  assert.equal(resolveInitialScope(snapshot.routes, 'deepseek-v4.1-flash', 'image'), 'all');
  // Zero real traffic anywhere: selected top route is zero-traffic -> all.
  const zeroOnly = [
    makeRoute(71, { demand: { total: 0 } }),
    makeRoute(72, { demand: { total: 0 } }),
  ];
  assert.equal(resolveInitialScope(zeroOnly, 'synthetic-model-71', undefined), 'all');
});

test('TowerView consumes initialSearch once to seed the query and never writes it back', () => {
  const view = readFileSync(join(towerDir, 'TowerView.tsx'), 'utf8');
  assert.match(view, /useState<string>\(\(\) => initialSearch \?\? ''\)/);
  assert.match(view, /resolveInitialScope\(snapshot\.routes, route\.name, initialSearch\)/);
  assert.match(view, /visibleRoutes\(snapshot\.routes, scope, query\)/);
  assert.match(view, /onChange=\{\(event\) => setQuery\(event\.target\.value\)\}/);
  // Typing only mutates local state; no history/searchParams write from the tower view.
  assert.doesNotMatch(view, /setSearchParams|history\.replaceState|history\.pushState|location\.search\s*=/);
});

test('traffic bar width is relative to the maximum demand with a visible floor; zero has no bar', () => {
  const max = maxRouteDemand(snapshot.routes);
  assert.equal(max, 881);
  assert.equal(trafficBarWidth(0, max), 0);
  assert.equal(trafficBarWidth(881, max), 100);
  assert.equal(trafficBarWidth(131, max), (131 / 881) * 100);
  assert.equal(trafficBarWidth(1, max), 1.6);
  assert.equal(trafficBarWidth(1, 0), 0);
  // The maximum is derived from the data, not from the first route being the largest.
  assert.equal(maxRouteDemand([makeRoute(1, { demand: { total: 5 } }), makeRoute(2, { demand: { total: 50 } })]), 50);
});

test('route number and priority headline facts are derived from data', () => {
  assert.equal(routeNo(routeById(1)), '01');
  assert.equal(routeNo(routeById(11)), '11');
  assert.equal(routeNo(makeRoute(125)), '125');
  assert.deepEqual(priorityInfo(sortedLanes(routeById(11))), { count: 20, allZero: true, min: 0, max: 0 });
  assert.equal(commonPriority(routeById(11)), 0);
  const mixed = makeRoute(800, {
    lanes: [makeLane(1, { priority: 0 }), makeLane(2, { priority: 2 })],
  });
  assert.deepEqual(priorityInfo(mixed.lanes), { count: 2, allZero: false, min: 0, max: 2 });
  assert.equal(commonPriority(mixed), 'mixed');
  const noLanes = makeRoute(801, { lanes: [] });
  assert.equal(commonPriority(noLanes), null);
  assert.deepEqual(priorityInfo([]), { count: 0, allZero: false, min: null, max: null });
});

// ---------------------------------------------------------------------------
// 2. Lanes: layers, ordering and row facts
// ---------------------------------------------------------------------------

test('lane layers follow chosen > candidate > blocked, and every lane is idle on a zero-traffic route', () => {
  const r1 = routeById(1);
  const byId = new Map(r1.lanes.map((lane) => [lane.channelId, lane]));
  assert.equal(laneClass(byId.get(1), r1), 'chosen');
  assert.equal(laneClass(byId.get(40), r1), 'candidate');
  assert.equal(laneClass(byId.get(564), r1), 'blocked');
  const r17 = routeById(17);
  assert.equal(laneClass(r17.lanes[0], r17), 'idle');
  // Even a lane with historic attempts is shown as supply-only on a zero-traffic route.
  const zeroWithHistory = makeRoute(810, {
    demand: { total: 0 },
    lanes: [makeLane(1, { actual: { attempts: 3, succeeded: 3, completionPct: 100 } })],
  });
  assert.equal(laneClass(zeroWithHistory.lanes[0], zeroWithHistory), 'idle');
  const active = makeRoute(811, { demand: { total: 5 }, lanes: [makeLane(1)] });
  assert.equal(laneClass(active.lanes[0], active), 'blocked');
});

test('lane ordering matches the contract for snapshot route 1 (chosen, candidate, blocked by rate asc)', () => {
  assert.deepEqual(sortedLanes(routeById(1)).map((lane) => lane.channelId), [1, 40, 564]);
});

test('lane ordering matches the contract for snapshot route 11 (attempts desc, eligible desc, rate asc, channelId ties)', () => {
  const route = routeById(11);
  const sorted = sortedLanes(route);
  assert.deepEqual(sorted.map((lane) => lane.channelId), [
    // chosen: attempts desc, ties by channelId asc
    26305, 1301, 26673, 106289, 121094,
    // candidate: observedEligibleIn desc
    121096, 168746, 201296,
    // blocked: rate asc (0.15 ... 0.30), ties by channelId asc
    530, 1299, 121095, 103420, 24005, 124669, 24002, 24004, 102329, 273495, 275759, 171383,
  ]);
  assert.equal(sorted.length, route.lanes.length);
  assert.deepEqual(sorted.map((lane) => laneClass(lane, route)), [
    ...Array(5).fill('chosen'),
    ...Array(3).fill('candidate'),
    ...Array(12).fill('blocked'),
  ]);
});

test('lane ordering matches the contract for snapshot route 14', () => {
  const route = routeById(14);
  const sorted = sortedLanes(route);
  assert.deepEqual(sorted.slice(0, 5).map((lane) => lane.channelId), [196642, 59201, 59008, 196688, 175905]);
  assert.deepEqual(sorted.slice(0, 5).map((lane) => laneClass(lane, route)), ['chosen', 'chosen', 'chosen', 'candidate', 'candidate']);
  const blocked = sorted.slice(5);
  assert.ok(blocked.every((lane) => laneClass(lane, route) === 'blocked'));
  for (let i = 1; i < blocked.length; i += 1) {
    const prev = blocked[i - 1];
    const curr = blocked[i];
    const prevRate = prev.rate ?? Number.POSITIVE_INFINITY;
    const currRate = curr.rate ?? Number.POSITIVE_INFINITY;
    assert.ok(prevRate < currRate || (prevRate === currRate && prev.channelId < curr.channelId));
  }
});

test('lane ordering handles tie-breaks and unknown rates on synthetic lanes', () => {
  const route = makeRoute(820, {
    demand: { total: 10, chosenLanes: 2 },
    lanes: [
      makeLane(3, { actual: { attempts: 1, succeeded: 1, completionPct: 100 } }),
      makeLane(2, { actual: { attempts: 1, succeeded: 1, completionPct: 100 } }),
      makeLane(1, { actual: { attempts: 5, succeeded: 5, completionPct: 100 } }),
      // blocked lanes: unknown rates go last; equal rates tie by channelId
      makeLane(13, { rate: null }),
      makeLane(11, { rate: 0.3 }),
      makeLane(12, { rate: 0.2 }),
    ],
  });
  assert.deepEqual(sortedLanes(route).map((lane) => lane.channelId), [1, 2, 3, 12, 11, 13]);
  // idle lanes keep token-enabled lanes first, then channelId ascending
  const zero = makeRoute(821, {
    demand: { total: 0 },
    lanes: [
      makeLane(22, { tokenEnabled: false }),
      makeLane(21, { tokenEnabled: true }),
      makeLane(20, { tokenEnabled: true }),
    ],
  });
  assert.deepEqual(sortedLanes(zero).map((lane) => lane.channelId), [20, 21, 22]);
});

test('topReason ignores eligible, sorts by count desc then code asc, and falls back to raw unknown codes', () => {
  const lane = makeLane(1, {
    observedReasons: { eligible: 999, upstream_status_expired: 3, effective_rate_above_maximum: 7, evidence_failed: 3 },
  });
  assert.equal(topReason(lane), 'effective_rate_above_maximum');
  // Tie between two codes: alphabetical code order makes the result deterministic.
  const tie = makeLane(2, { observedReasons: { upstream_status_expired: 5, evidence_failed: 5 } });
  assert.equal(topReason(tie), 'evidence_failed');
  // Only eligible (candidate / chosen lanes): no blocking reason.
  const candidate = makeLane(3, { observedReasons: { eligible: 12 } });
  assert.equal(topReason(candidate), null);
  // New backend reason code: surfaced verbatim, never hidden or mapped to "unknown".
  const novel = makeLane(4, { observedReasons: { brand_new_reason: 4, effective_rate_above_maximum: 1 } });
  assert.equal(topReason(novel), 'brand_new_reason');
  assert.deepEqual(sortedReasons({ b: 2, a: 2, c: 5, zero: 0 }), [['c', 5], ['a', 2], ['b', 2]]);
  assert.deepEqual(sortedReasons(undefined), []);
});

test('protocol evidence rows are canonical (chat, messages, responses), keep missing entries and flag non-passed protocols', () => {
  const r1ch1 = routeById(1).lanes.find((lane) => lane.channelId === 1);
  // This lane only carries chat + messages evidence in the snapshot.
  assert.deepEqual(laneEvidenceList(r1ch1).map(([protocol]) => protocol), ['chat', 'messages']);
  assert.equal(protocolNeedsAttention(r1ch1, 'chat'), false);
  const r1ch564 = routeById(1).lanes.find((lane) => lane.channelId === 564);
  assert.deepEqual(laneEvidenceList(r1ch564).map(([protocol]) => protocol), ['chat', 'messages', 'responses']);
  assert.ok(laneEvidenceList(r1ch564).every(([, item]) => item !== null && item.status === 'passed'));

  const messy = makeLane(5, {
    protocols: ['responses', 'chat', 'gemini'],
    evidence: {
      responses: { ...passedEvidence(), status: 'retry' },
      chat: passedEvidence(),
      gemini: null,
    },
  });
  // Known protocols first in canonical order, unknown declared protocol after them; missing evidence = null.
  assert.deepEqual(laneEvidenceList(messy).map(([protocol]) => protocol), ['chat', 'responses', 'gemini']);
  assert.equal(laneEvidenceList(messy)[1][1].status, 'retry');
  assert.equal(laneEvidenceList(messy)[2][1], null);
  assert.equal(protocolNeedsAttention(messy, 'chat'), false);
  assert.equal(protocolNeedsAttention(messy, 'responses'), true);
  assert.equal(protocolNeedsAttention(messy, 'gemini'), true);
  assert.equal(protocolNeedsAttention(messy, 'messages'), true);
  assert.deepEqual(laneEvidenceList(makeLane(6, { protocols: [], evidence: {} })), []);
});

test('real 0 ms TTFT/duration is kept as a value; null stays unknown; 0% completion is not a dash', () => {
  const zeroMs = laneActualSummary(
    makeLane(1, { actual: { attempts: 3, succeeded: 3, completionPct: 100, p50TtftMs: 0, p50DurationMs: 0 } }),
  );
  assert.equal(zeroMs.observed, true);
  assert.equal(zeroMs.completion, '100%');
  assert.equal(zeroMs.ttft, '0.0s');
  assert.equal(zeroMs.duration, '0.0s');

  const zeroPct = laneActualSummary(
    makeLane(2, { actual: { attempts: 4, succeeded: 0, completionPct: 0, p50TtftMs: null, p50DurationMs: null } }),
  );
  assert.equal(zeroPct.observed, true);
  assert.equal(zeroPct.completion, '0%');
  assert.equal(zeroPct.ttft, null);
  assert.equal(zeroPct.duration, null);

  const unknown = laneActualSummary(makeLane(3));
  assert.equal(unknown.observed, false);
  assert.equal(unknown.completion, DASH);
  assert.equal(unknown.ttft, null);
  assert.equal(unknown.duration, null);
});

test('shared formatting distinguishes unknown from a real zero', () => {
  assert.equal(formatMultiplier(null), DASH);
  assert.equal(formatMultiplier(undefined), DASH);
  assert.equal(formatMultiplier(Number.NaN), DASH);
  assert.equal(formatMultiplier(0), '0.00×');
  assert.equal(formatMultiplier(0.05), '0.05×');
  assert.equal(formatMultiplier(0.125), '0.125×');
  assert.equal(formatMultiplier(1), '1.00×');

  assert.equal(formatCompletionPct(null), DASH);
  assert.equal(formatCompletionPct(undefined), DASH);
  assert.equal(formatCompletionPct(0), '0%');
  assert.equal(formatCompletionPct(100), '100%');
  assert.equal(formatCompletionPct(78.3), '78.3%');

  assert.equal(formatSeconds(null), DASH);
  assert.equal(formatSeconds(undefined), DASH);
  assert.equal(formatSeconds(0), '0.0s');
  assert.equal(formatSeconds(3043), '3.0s');
  assert.equal(formatSeconds(24184), '24.2s');
  assert.equal(formatSecondsPrecise(null), DASH);
  assert.equal(formatSecondsPrecise(0), '0.00 s');

  // A real 0 always renders as a number, never as the unknown dash.
  assert.equal(formatNumber(0, 'zh-CN'), '0');
  assert.equal(formatNumber(0, 'en-US'), '0');
  assert.equal(formatNumber(null, 'zh-CN'), DASH);
  assert.equal(formatNumber(881, 'en-US'), '881');
  assert.equal(formatNumber(1215, 'en-US'), '1,215');
  assert.equal(formatMicro(0, 'en-US'), '0');
  assert.equal(formatMicro(null, 'en-US'), DASH);
});

// ---------------------------------------------------------------------------
// 3. Risk narrative: snapshot behaviour + data-driven rules on synthetic routes
// ---------------------------------------------------------------------------

test('risk narrative on the snapshot: every active route gets the expected rule and wording', () => {
  const expected = {
    1: 'sameSource',
    4: 'tinySample',
    10: 'tinySample',
    11: 'lowPriceDependency',
    12: 'sameAccount',
    14: 'lowCompletion',
    15: 'underused',
  };
  for (const [id, kind] of Object.entries(expected)) {
    const risk = assessRisk(routeById(Number(id)), realCtxZh);
    assert.equal(risk.kind, kind, `route ${id}`);
  }
  // Every zero-traffic route falls back to the neutral supply observation.
  for (const route of snapshot.routes.filter((item) => item.demand.total === 0)) {
    const risk = assessRisk(route, realCtxZh);
    assert.equal(risk.kind, 'zeroFlow', `route ${route.id}`);
    assert.equal(risk.tone, 'neutral');
    assert.equal(risk.tag, '供给观察');
    assert.equal(risk.title, '没有真实调用，不等于没有供给。');
    assert.match(risk.body, /是否值得保留，要看需求是否到来。$/);
  }

  const r1 = assessRisk(routeById(1), realCtxZh);
  assert.equal(r1.tone, 'warn');
  assert.equal(r1.tag, '同源风险');
  assert.equal(r1.title, '表面有 2 条候选，实际只有 1 个上游账户。');
  assert.equal(
    r1.body,
    'ch#1 与 ch#40 都指向 spec / agent2api / workbuddy-deepseek。另一条 deepseek原厂 倍率 0.65×，被 0.10× 的 Key 上限挡住。同账户故障时，候选池没有跨账户备援。',
  );

  const r4 = assessRisk(routeById(4), realCtxZh);
  assert.equal(r4.title, '只有 1 次请求，还不能给稳定性下结论。');
  assert.equal(
    r4.body,
    '目前只验证过 限时特价（0.05×）。候选池里还有 6 条曾被规划放行，但都没有实证样本；保留证据，不急着封神或淘汰。',
  );

  const r10 = assessRisk(routeById(10), realCtxZh);
  assert.equal(r10.title, '只有 2 次请求，还不能给稳定性下结论。');
  assert.equal(
    r10.body,
    '目前只验证过 限时特价（0.05×）。候选池里还有 5 条曾被规划放行，但都没有实证样本；保留证据，不急着封神或淘汰。',
  );

  const r11 = assessRisk(routeById(11), realCtxZh);
  assert.equal(r11.tone, 'warn');
  assert.equal(r11.tag, '低价依赖');
  assert.equal(r11.title, '限时特价 一条接走 111 / 125 次请求。');
  assert.equal(
    r11.body,
    '候选池有 8 条曾被规划放行，但 5 条上场后，其他航道合计只分担 14 次。一旦这条 0.05× 的低价航道受阻，备用航道几乎没有实战证据。',
  );

  const r12 = assessRisk(routeById(12), realCtxZh);
  assert.equal(r12.tone, 'warn');
  assert.equal(r12.tag, '同账户风险');
  assert.equal(r12.title, '2 条候选看似有备援，其实都挂在 sail-lc。');
  assert.equal(
    r12.body,
    '本路由实际只由 astra不降智 接过单。入过候选的 astra不降智、不降智焚决 同属一个上游账户，账户限流或封禁会同时失效。',
  );

  const r14 = assessRisk(routeById(14), realCtxZh);
  assert.equal(r14.tone, 'warn');
  assert.equal(r14.tag, '主力失速');
  assert.equal(r14.title, '每 4 次请求只有约 3 次完成，慢与中断都集中在低价航道。');
  assert.equal(
    r14.body,
    '69 次请求：54 完成、10 取消、3 结果未知、2 次遗留运行中。限时特价 5 次仅 3 次完成，低价引流 23 次仅 12 次完成；astra不降智 39/39 完成，却只被选中 39 次，TTFT 中位 24.2 秒。',
  );

  const r15 = assessRisk(routeById(15), realCtxZh);
  assert.equal(r15.tone, 'info');
  assert.equal(r15.tag, '备而不用');
  assert.equal(r15.title, '7 条入过候选，只有 2 条真正接管过流量。');
  // The second real lane is read from data: the mockup's duplicated "福利组…与福利组" bug is fixed.
  assert.equal(
    r15.body,
    '福利组（0.06×）与限时特价（0.05×）承担了全部请求。其余候选即便证据通过，也缺少真实延迟与完成率样本，降级时只能“盲切”。',
  );

  const r17 = assessRisk(routeById(17), realCtxZh);
  assert.equal(
    r17.body,
    '快照内 1 条航道：0 条探测全通、0 条部分待复验、1 条挂在停用 Key 下。是否值得保留，要看需求是否到来。',
  );
});

test('English risk copy is complete, interpolated and keeps sentence spacing', () => {
  const r1 = assessRisk(routeById(1), realCtxEn);
  assert.equal(r1.tag, 'Single-source risk');
  assert.equal(r1.title, '2 candidates on the surface, but only 1 upstream account.');
  assert.equal(
    r1.body,
    'ch#1 and ch#40 both point to spec / agent2api / workbuddy-deepseek. Another lane, deepseek原厂, sits at 0.65× and is blocked by the Key cap of 0.10×. When this account fails, the candidate pool has no cross-account backup.',
  );
  const r14 = assessRisk(routeById(14), realCtxEn);
  assert.equal(r14.title, 'Only about 3 of every 4 requests complete; slowness and interruptions concentrate on low-price lanes.');
  assert.equal(
    r14.body,
    '69 requests: 54 completed, 10 cancelled, 3 outcome unknown, 2 still running from earlier. 限时特价 completed only 3 of 5 attempts, 低价引流 completed only 12 of 23 attempts; astra不降智 completed 39/39 yet was selected only 39 times; median TTFT 24.2 s.',
  );
  const r15 = assessRisk(routeById(15), realCtxEn);
  assert.equal(r15.body, '福利组 (0.06×) and 限时特价 (0.05×) carried every request. The other candidates, even with passing evidence, lack real latency and completion samples; a fallback would be a blind switch.');
  assert.equal(assessRisk(routeById(17), realCtxEn).title, 'No real calls does not mean no supply.');
  assert.doesNotMatch(assessRisk(routeById(17), realCtxEn).body, /\{\{|\}\}/);
});

test('same-source, same-account, tiny-sample, single-point, low-price, underused and review rules are generic', () => {
  // Same source (same token/account, two channel rows) – no snapshot ids/names involved.
  const sameSource = makeRoute(901, {
    demand: { total: 10, succeeded: 10, completionPct: 100, keys: ['cap-a'], eligibleLanes: 2, chosenLanes: 1 },
    lanes: [
      chosenLane(11, { tokenId: 7, tokenName: 'alpha-key', accountId: 1, account: 'acct-one', rate: 0.05, attempts: 10 }),
      makeLane(12, { tokenId: 7, tokenName: 'alpha-key', accountId: 1, account: 'acct-one', rate: 0.05, observedEligibleIn: 10, observedReasons: { eligible: 10 } }),
      makeLane(13, { tokenId: 9, tokenName: 'premium-key', rate: 0.5 }),
    ],
  });
  const ss = assessRisk(sameSource, { routes: [sameSource], keys: [makeKey('cap-a', 0.2)], locale: 'zh-CN', t: zhT });
  assert.equal(ss.kind, 'sameSource');
  assert.equal(ss.tone, 'warn');
  assert.equal(ss.title, '表面有 2 条候选，实际只有 1 个上游账户。');
  assert.match(ss.body, /^ch#11 与 ch#12 都指向 site-a \/ acct-one \/ alpha-key。另一条 premium-key 倍率 0\.50×，被 0\.20× 的 Key 上限挡住。/);
  assert.match(ss.body, /同账户故障时，候选池没有跨账户备援。$/);
  // No blocked lane above the cap -> the "another lane" sentence is omitted entirely.
  const sameSourceNoCap = structuredClone(sameSource);
  sameSourceNoCap.lanes[2].rate = 0.15;
  const ss2 = assessRisk(sameSourceNoCap, { routes: [sameSourceNoCap], keys: [makeKey('cap-a', 0.2)], locale: 'zh-CN', t: zhT });
  assert.equal(ss2.kind, 'sameSource');
  assert.equal(ss2.body, 'ch#11 与 ch#12 都指向 site-a / acct-one / alpha-key。同账户故障时，候选池没有跨账户备援。');

  // Same account via different keys (tokenIds differ).
  const sameAccount = makeRoute(902, {
    demand: { total: 10, succeeded: 10, completionPct: 100, eligibleLanes: 2, chosenLanes: 1 },
    lanes: [
      chosenLane(21, { tokenId: 21, tokenName: 'key-one', accountId: 4, account: 'shared-acct', rate: 0.08, attempts: 10 }),
      makeLane(22, { tokenId: 22, tokenName: 'key-two', accountId: 4, account: 'shared-acct', rate: 0.09, observedEligibleIn: 10, observedReasons: { eligible: 10 } }),
    ],
  });
  const sa = assessRisk(sameAccount, { routes: [sameAccount], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(sa.kind, 'sameAccount');
  assert.equal(sa.tone, 'warn');
  assert.equal(sa.title, '2 条候选看似有备援，其实都挂在 shared-acct。');
  assert.match(sa.body, /^本路由实际只由 key-one 接过单。入过候选的 key-one、key-two 同属一个上游账户/);

  // Tiny sample: single real lane with two requests, candidates span accounts.
  const tiny = makeRoute(903, {
    demand: { total: 2, succeeded: 2, completionPct: 100, eligibleLanes: 3, chosenLanes: 1 },
    lanes: [
      chosenLane(31, { tokenId: 31, tokenName: 'only-real', rate: 0.03, attempts: 2 }),
      makeLane(32, { tokenId: 32, tokenName: 'paper-a', accountId: 2, account: 'acct-b', observedEligibleIn: 2 }),
      makeLane(33, { tokenId: 33, tokenName: 'paper-b', accountId: 3, account: 'acct-c', observedEligibleIn: 2 }),
    ],
  });
  const ts = assessRisk(tiny, { routes: [tiny], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(ts.kind, 'tinySample');
  assert.equal(ts.tone, 'info');
  assert.equal(ts.title, '只有 2 次请求，还不能给稳定性下结论。');
  assert.match(ts.body, /^目前只验证过 only-real（0\.03×）。候选池里还有 2 条曾被规划放行/);

  // Single point of traffic: one real lane, candidates across accounts, enough requests.
  const single = makeRoute(904, {
    demand: { total: 8, succeeded: 8, completionPct: 100, eligibleLanes: 3, chosenLanes: 1 },
    lanes: [
      chosenLane(41, { tokenId: 41, tokenName: 'solo', rate: 0.08, attempts: 8 }),
      makeLane(42, { tokenId: 42, tokenName: 'backup-one', accountId: 2, account: 'acct-b', observedEligibleIn: 8 }),
      makeLane(43, { tokenId: 43, tokenName: 'backup-two', accountId: 3, account: 'acct-c', observedEligibleIn: 8 }),
    ],
  });
  const sp = assessRisk(single, { routes: [single], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(sp.kind, 'singlePoint');
  assert.equal(sp.tone, 'info');
  assert.equal(sp.title, '1 条航道接单，solo 一条包办全部 8 次。');
  assert.match(sp.body, /^候选池有 3 条曾被规划放行/);

  // Low-price dependency: one lane holds >= 80% of all real attempts.
  const lowPrice = makeRoute(905, {
    demand: { total: 100, succeeded: 100, completionPct: 100, eligibleLanes: 4, chosenLanes: 2 },
    lanes: [
      chosenLane(51, { tokenId: 51, tokenName: 'cheap-primary', accountId: 1, rate: 0.08, attempts: 90 }),
      chosenLane(52, { tokenId: 52, tokenName: 'second', accountId: 2, account: 'acct-b', rate: 0.12, attempts: 10 }),
      makeLane(53, { tokenId: 53, tokenName: 'paper', accountId: 3, account: 'acct-c', rate: 0.2, observedEligibleIn: 100 }),
      makeLane(54, { tokenId: 54, tokenName: 'paper-2', accountId: 4, account: 'acct-d', rate: 0.2, observedEligibleIn: 100 }),
    ],
  });
  const lp = assessRisk(lowPrice, { routes: [lowPrice], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(lp.kind, 'lowPriceDependency');
  assert.equal(lp.tone, 'warn');
  assert.equal(lp.title, 'cheap-primary 一条接走 90 / 100 次请求。');
  assert.match(lp.body, /^候选池有 4 条曾被规划放行，但 2 条上场后，其他航道合计只分担 10 次。一旦这条 0\.08× 的低价航道受阻/);

  // Backup unused: several candidates, fewer real lanes, primary below the concentration line.
  const underused = makeRoute(906, {
    demand: { total: 100, succeeded: 100, completionPct: 100, eligibleLanes: 5, chosenLanes: 2 },
    lanes: [
      chosenLane(61, { tokenId: 61, tokenName: 'lead-lane', accountId: 1, rate: 0.08, attempts: 55 }),
      chosenLane(62, { tokenId: 62, tokenName: 'runner-up', accountId: 2, account: 'acct-b', rate: 0.09, attempts: 45 }),
      makeLane(63, { tokenId: 63, tokenName: 'paper-a', observedEligibleIn: 100 }),
      makeLane(64, { tokenId: 64, tokenName: 'paper-b', accountId: 3, account: 'acct-c', observedEligibleIn: 100 }),
      makeLane(65, { tokenId: 65, tokenName: 'paper-c', accountId: 4, account: 'acct-d', observedEligibleIn: 100 }),
    ],
  });
  const uu = assessRisk(underused, { routes: [underused], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(uu.kind, 'underused');
  assert.equal(uu.tone, 'info');
  assert.equal(uu.title, '5 条入过候选，只有 2 条真正接管过流量。');
  assert.match(uu.body, /^lead-lane（0\.08×）与runner-up（0\.09×）承担了全部请求。/);

  // General review: two real lanes split traffic evenly and every candidate took the stage.
  const review = makeRoute(907, {
    demand: { total: 100, succeeded: 100, completionPct: 100, eligibleLanes: 2, chosenLanes: 2 },
    lanes: [
      chosenLane(71, { tokenId: 71, tokenName: 'lane-a', accountId: 1, rate: 0.08, attempts: 50 }),
      chosenLane(72, { tokenId: 72, tokenName: 'lane-b', accountId: 2, account: 'acct-b', rate: 0.09, attempts: 50 }),
    ],
  });
  const rr = assessRisk(review, { routes: [review], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(rr.kind, 'review');
  assert.equal(rr.tone, 'info');
  assert.equal(rr.tag, '复盘观察');
  assert.equal(rr.title, '2 条航道分享了 100 次请求，主航道占 50.0%。');
  assert.equal(rr.body, '首次请求量 2 条候选曾入池；真实结果可用于下一次排序，而不是只看“探测通过”。');
});

test('low-completion stall only fires for the weakest active route and interpolates every fact from data', () => {
  const stalled = makeRoute(910, {
    demand: {
      total: 100,
      succeeded: 65,
      cancelled: 20,
      outcomeUnknown: 5,
      failed: 10,
      running: 0,
      completionPct: 65,
      eligibleLanes: 2,
      chosenLanes: 2,
    },
    lanes: [
      chosenLane(81, { tokenId: 81, tokenName: 'discount-a', rate: 0.05, attempts: 50, succeeded: 25, actual: { p50TtftMs: 30000 } }),
      chosenLane(82, { tokenId: 82, tokenName: 'steady-b', accountId: 2, account: 'acct-b', rate: 0.12, attempts: 50, succeeded: 40, actual: { p50TtftMs: 12345 } }),
    ],
  });
  const weaker = makeRoute(911, { demand: { total: 4, succeeded: 4, completionPct: 100, chosenLanes: 1 }, lanes: [chosenLane(83, { attempts: 4 })] });
  const low = assessRisk(stalled, { routes: [stalled, weaker], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(low.kind, 'lowCompletion');
  assert.equal(low.tone, 'warn');
  assert.equal(low.title, '实际完成率只有 65%，慢与中断都集中在低价航道。');
  assert.equal(
    low.body,
    '100 次请求：65 完成、20 取消、5 结果未知、10 失败。discount-a 50 次仅 25 次完成；steady-b 40/50 完成，却只被选中 50 次，TTFT 中位 12.3 秒。',
  );

  // Same route is no longer the weakest when another active route completes worse -> falls through to review.
  const worse = makeRoute(912, {
    demand: { total: 20, succeeded: 8, completionPct: 40, chosenLanes: 1 },
    lanes: [chosenLane(84, { attempts: 20, succeeded: 8 })],
  });
  const notLowest = assessRisk(stalled, { routes: [stalled, worse], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(notLowest.kind, 'review');
  assert.doesNotMatch(`${notLowest.title}${notLowest.body}`, /NaN|undefined/);

  // 70–80 bucket keeps the editorial "3 of 4" phrasing from the mockup.
  assert.equal(assessRisk(routeById(14), realCtxZh).title, '每 4 次请求只有约 3 次完成，慢与中断都集中在低价航道。');

  // 80–90 bucket interpolates the real completion rate, and a real 0 ms TTFT is shown as 0.0 s.
  const high = makeRoute(913, {
    demand: { total: 100, succeeded: 85, cancelled: 10, outcomeUnknown: 5, failed: 0, running: 0, completionPct: 85, eligibleLanes: 2, chosenLanes: 2 },
    lanes: [
      chosenLane(85, { tokenId: 85, tokenName: 'cheap-x', rate: 0.06, attempts: 50, succeeded: 35, actual: { p50TtftMs: 5000 } }),
      chosenLane(86, { tokenId: 86, tokenName: 'pricey-y', accountId: 2, account: 'acct-b', rate: 0.2, attempts: 50, succeeded: 50, actual: { p50TtftMs: 0 } }),
    ],
  });
  const highRisk = assessRisk(high, { routes: [high], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(highRisk.kind, 'lowCompletion');
  assert.equal(highRisk.title, '实际完成率 85%，完成率偏低，中断集中在低价航道。');
  assert.equal(
    highRisk.body,
    '100 次请求：85 完成、10 取消、5 结果未知。cheap-x 50 次仅 35 次完成；pricey-y 50/50 完成，却只被选中 50 次，TTFT 中位 0.0 秒。',
  );
});

test('zero-attempt guard and zero-lane routes never divide by zero or print NaN', () => {
  const noLanding = makeRoute(920, {
    demand: { total: 5, succeeded: 0, completionPct: 0, cancelled: 2, running: 3, eligibleLanes: 0, chosenLanes: 0 },
    lanes: [makeLane(91, { actual: { attempts: 0 }, observedEligibleIn: 0 })],
  });
  const risk = assessRisk(noLanding, { routes: [noLanding], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(risk.kind, 'noLanding');
  assert.equal(risk.tone, 'info');
  assert.equal(risk.tag, '复盘观察');
  assert.equal(risk.title, '有真实请求，但快照里没有落到任何航道的尝试。');
  assert.equal(risk.body, '请求可能仍在运行或未产生尝试记录；暂不能据此判断哪条航道上场。');
  assert.doesNotMatch(JSON.stringify(risk), /NaN|undefined|Infinity/);

  const empty = makeRoute(921, { demand: { total: 0 }, lanes: [] });
  const zero = assessRisk(empty, { routes: [empty], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(zero.kind, 'zeroFlow');
  assert.equal(zero.body, '快照内 0 条航道：0 条探测全通、0 条部分待复验、0 条挂在停用 Key 下。是否值得保留，要看需求是否到来。');

  const enEmpty = assessRisk(empty, { routes: [empty], keys: [], locale: 'en-US', t: enT });
  assert.match(enEmpty.body, /^Lanes in the snapshot: 0 — 0 fully probed/);
});

test('zero-flow supply counts include disabled lanes as partial and stopped keys separately', () => {
  const zero = makeRoute(930, {
    demand: { total: 0 },
    lanes: [
      makeLane(1), // passed, enabled -> ready
      makeLane(2, { enabled: false }), // partially recheck-due / disabled group
      makeLane(3, { tokenEnabled: false }), // stopped
      makeLane(4, { evidence: { chat: { ...passedEvidence(), status: 'failed' } } }), // partial
    ],
  });
  const risk = assessRisk(zero, { routes: [zero], keys: [], locale: 'zh-CN', t: zhT });
  assert.equal(risk.kind, 'zeroFlow');
  assert.equal(risk.body, '快照内 4 条航道：1 条探测全通、2 条部分待复验、1 条挂在停用 Key 下。是否值得保留，要看需求是否到来。');
});

test('risk rules do not depend on route ids, names or snapshot-specific labels', () => {
  // A clone with an unrelated id/name still receives the same rule and uses cloned token names.
  const clone = structuredClone(routeById(14));
  clone.id = 987654;
  clone.name = 'zzz-synthetic-model';
  for (const lane of clone.lanes) {
    lane.tokenName = `renamed-${lane.channelId}`;
    lane.site = 'renamed-site';
    lane.account = `renamed-acct-${lane.accountId}`;
  }
  const clonedRisk = assessRisk(clone, { routes: snapshot.routes.map((route) => (route.id === 14 ? clone : route)), keys: snapshot.keys, locale: 'zh-CN', t: zhT });
  assert.equal(clonedRisk.kind, 'lowCompletion');
  assert.match(clonedRisk.title, /每 4 次请求只有约 3 次完成/);
  assert.doesNotMatch(clonedRisk.body, /限时特价|低价引流|astra不降智/);
  assert.match(clonedRisk.body, /renamed-59008 5 次仅 3 次完成，renamed-59201 23 次仅 12 次完成；renamed-196642 39\/39 完成/);

  // A fully synthetic clone of the low-price route keeps the rule without the original names.
  const lp = structuredClone(routeById(11));
  lp.id = 42;
  lp.name = 'another-model';
  for (const lane of lp.lanes) lane.tokenName = `t-${lane.channelId}`;
  const lpRisk = assessRisk(lp, { routes: [lp, ...snapshot.routes.filter((route) => route.id !== 11)], keys: snapshot.keys, locale: 'zh-CN', t: zhT });
  assert.equal(lpRisk.kind, 'lowPriceDependency');
  assert.equal(lpRisk.title, 't-26305 一条接走 111 / 125 次请求。');

  // The what-if simulation is equally name/id agnostic: renaming the route and its tokens
  // changes only the displayed labels, never the ranking or the callout rule.
  const renamed = structuredClone(routeById(11));
  renamed.id = 777;
  renamed.name = 'zzz-what-if-model';
  for (const lane of renamed.lanes) lane.tokenName = `renamed-token-${lane.channelId}`;
  const sim = buildSimulation(renamed, 'price', { locale: 'zh-CN', t: zhT });
  assert.deepEqual(sim.ranked.map((row) => row.lane.channelId), [26305, 26673, 201296, 1301, 121094, 121096, 168746, 106289]);
  assert.equal(sim.ruleBox, '线上仍是 priority / 同级 0。');
  assert.equal(sim.callout.tone, 'info');
  assert.match(sim.callout.body, /^当前顺序里，0\.05× 的低价候选排在前列/);
  assert.match(sim.rows[0].actualText, /^实战 111 次/);
  assert.ok(sim.rows.every((row) => !row.actualText.includes('限时特价')));
});

// ---------------------------------------------------------------------------
// 4. What-if simulation: ranking, tiers, callouts and empty states
// ---------------------------------------------------------------------------

test('steadyTier uses the real-attempt threshold of 5', () => {
  assert.equal(STEADY_TIER_THRESHOLD, 5);
  const tier = (attempts) => steadyTier(makeLane(1, { actual: { attempts } })).rank;
  assert.equal(tier(5), 0);
  assert.equal(tier(6), 0);
  assert.equal(tier(4), 1);
  assert.equal(tier(1), 1);
  assert.equal(tier(0), 2);
});

test('only lanes that real planning allowed (observedEligibleIn > 0) are reorderable', () => {
  const route = makeRoute(1000, {
    demand: { total: 50, chosenLanes: 1 },
    lanes: [
      makeLane(1, { actual: { attempts: 50, succeeded: 50, completionPct: 100 }, observedEligibleIn: 0, rate: 0.01 }),
      makeLane(2, { observedEligibleIn: 3, rate: 0.5 }),
      makeLane(3, { observedEligibleIn: 1, rate: 0.4 }),
    ],
  });
  assert.deepEqual(eligibleCandidates(route).map((lane) => lane.channelId), [2, 3]);
  // steady/fast: both lanes are reserve-tier with no TTFT -> channelId ascending.
  assert.deepEqual(rankEligibleLanes(route, 'steady').map((row) => row.lane.channelId), [2, 3]);
  // price: lower known rate first (0.4 before 0.5).
  assert.deepEqual(rankEligibleLanes(route, 'price').map((row) => row.lane.channelId), [3, 2]);
  assert.deepEqual(rankEligibleLanes(route, 'fast').map((row) => row.lane.channelId), [2, 3]);
  assert.equal(eligibleCandidates(makeRoute(1001, { lanes: [makeLane(1)] })).length, 0);
});

test('snapshot route gpt-6.1-sol: exact golden sequences for steady, price and fast', () => {
  const route = routeById(11);
  const ids = (objective) => rankEligibleLanes(route, objective).map((row) => row.lane.channelId);
  assert.deepEqual(ids('steady'), [26305, 1301, 121094, 26673, 106289, 121096, 168746, 201296]);
  assert.deepEqual(ids('price'), [26305, 26673, 201296, 1301, 121094, 121096, 168746, 106289]);
  assert.deepEqual(ids('fast'), [26305, 1301, 121094, 26673, 106289, 121096, 168746, 201296]);
  // Every eligible lane is present exactly once; blocked/below-threshold lanes never appear.
  assert.equal(ids('steady').length, 8);
  assert.equal(new Set(ids('steady')).size, 8);
  assert.ok(ids('steady').every((id) => route.lanes.find((lane) => lane.channelId === id).observedEligibleIn > 0));
});

test('snapshot route deepseek-v4.1-flash: both candidates stay in the same order under all objectives', () => {
  const route = routeById(1);
  for (const objective of ['steady', 'price', 'fast']) {
    assert.deepEqual(rankEligibleLanes(route, objective).map((row) => row.lane.channelId), [1, 40], objective);
  }
});

test('ranking is a total order for every active route under every objective', () => {
  const objectives = ['steady', 'price', 'fast'];
  for (const route of snapshot.routes.filter((item) => item.demand.total > 0)) {
    const eligible = eligibleCandidates(route).map((lane) => lane.channelId).sort((a, b) => a - b);
    for (const objective of objectives) {
      const ids = rankEligibleLanes(route, objective).map((row) => row.lane.channelId);
      assert.deepEqual([...ids].sort((a, b) => a - b), eligible, `route ${route.id} ${objective}`);
      assert.equal(new Set(ids).size, ids.length);
    }
  }
});

test('steady ordering: tier first, then completion desc (null last), then TTFT asc (null last), then channelId', () => {
  const route = makeRoute(1010, {
    demand: { total: 20 },
    lanes: [
      makeLane(101, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 5, succeeded: 5, completionPct: 90, p50TtftMs: null } }),
      makeLane(102, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 5, succeeded: 5, completionPct: 90, p50TtftMs: 500 } }),
      makeLane(103, { observedEligibleIn: 1, rate: 0.01, actual: { attempts: 10, succeeded: 8, completionPct: 80, p50TtftMs: 100 } }),
      makeLane(104, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 4, succeeded: 4, completionPct: 100, p50TtftMs: 50 } }),
      makeLane(105, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 0 }, ttft: 1 }),
    ],
  });
  // rank0: 102 and 101 tie on tier+completion+attempts, TTFT puts 102 before unknown 101; 103 has lower completion.
  // rank1: 104 (attempts 4) only; rank2: 105 has no real traffic -> after every ranked lane.
  assert.deepEqual(rankEligibleLanes(route, 'steady').map((row) => row.lane.channelId), [102, 101, 103, 104, 105]);
  assert.equal(rankEligibleLanes(route, 'steady')[0].tier.rank, 0);
  assert.equal(rankEligibleLanes(route, 'steady')[3].tier.rank, 1);
  assert.equal(rankEligibleLanes(route, 'steady')[4].tier.rank, 2);
});

test('reliability treats unknown completion as -1: a real 0% ranks ahead of unknown, then attempts desc tie-break', () => {
  const route = makeRoute(1011, {
    demand: { total: 100 },
    lanes: [
      makeLane(201, { observedEligibleIn: 1, actual: { attempts: 1, succeeded: 0, completionPct: 0, p50TtftMs: null } }),
      makeLane(202, { observedEligibleIn: 1, actual: { attempts: 1, succeeded: 0, completionPct: null, p50TtftMs: null } }),
      makeLane(203, { observedEligibleIn: 1, actual: { attempts: 4, succeeded: 0, completionPct: null, p50TtftMs: null } }),
      makeLane(204, { observedEligibleIn: 1, actual: { attempts: 2, succeeded: 0, completionPct: null, p50TtftMs: null } }),
    ],
  });
  // All four are rank 1 (attempts 1-4). 0% first; then unknown completion: attempts 4 > 2 > 1.
  assert.deepEqual(rankEligibleLanes(route, 'steady').map((row) => row.lane.channelId), [201, 203, 204, 202]);
  assert.deepEqual(rankEligibleLanes(route, 'fast').map((row) => row.lane.channelId), [201, 203, 204, 202]);
});

test('price ordering: rate asc with unknown last, then tier, reliability, TTFT (unknown last), channelId', () => {
  const route = makeRoute(1012, {
    demand: { total: 50 },
    lanes: [
      makeLane(301, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 0, completionPct: null, p50TtftMs: null } }),
      makeLane(302, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 5, succeeded: 5, completionPct: 100, p50TtftMs: 100 } }),
      makeLane(303, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 5, succeeded: 5, completionPct: 100, p50TtftMs: 50 } }),
      makeLane(304, { observedEligibleIn: 1, rate: null, actual: { attempts: 100, succeeded: 100, completionPct: 100, p50TtftMs: 10 } }),
      makeLane(305, { observedEligibleIn: 1, rate: 0.2, actual: { attempts: 10, succeeded: 10, completionPct: 100, p50TtftMs: 20 } }),
      makeLane(306, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 0, succeeded: 0, completionPct: 100, p50TtftMs: 1 } }),
    ],
  });
  // 0.1 group: 303 & 302 are rank0 and tie on rate/tier/completion/attempts -> TTFT 50 before 100.
  // Then 301 (rank2, no attempts) and 306 (rank2, attempts 0? rank2 but completion 100; attempts tie -> TTFT 1 before null) ...
  // Wait: tie rates are only compared inside the same tier, so rank2 group comes after both rank0 lanes: 306 then 301.
  // Then 0.2 (305), then unknown rate (304) regardless of its perfect history.
  assert.deepEqual(rankEligibleLanes(route, 'price').map((row) => row.lane.channelId), [303, 302, 306, 301, 305, 304]);
});

test('fast ordering: TTFT asc with unknown last (real 0 first), then tier, reliability, channelId', () => {
  const route = makeRoute(1013, {
    demand: { total: 50 },
    lanes: [
      makeLane(401, { observedEligibleIn: 1, rate: 0.05, actual: { attempts: 10, succeeded: 10, completionPct: 100, p50TtftMs: null } }),
      makeLane(402, { observedEligibleIn: 1, rate: 0.5, actual: { attempts: 2, succeeded: 2, completionPct: 100, p50TtftMs: 0 } }),
      makeLane(403, { observedEligibleIn: 1, rate: 0.4, actual: { attempts: 5, succeeded: 5, completionPct: 100, p50TtftMs: 100 } }),
      makeLane(404, { observedEligibleIn: 1, rate: 0.4, actual: { attempts: 5, succeeded: 4, completionPct: 80, p50TtftMs: 100 } }),
      makeLane(405, { observedEligibleIn: 1, rate: 0.4, actual: { attempts: 4, succeeded: 4, completionPct: 100, p50TtftMs: 100 } }),
    ],
  });
  // 402: real 0 ms ranks first (not treated as unknown, not pushed behind). At 100 ms: 403/404 rank0 (completion 100 > 80),
  // then 405 rank1. Unknown latency 401 goes last despite its 10 attempts and low price.
  assert.deepEqual(rankEligibleLanes(route, 'fast').map((row) => row.lane.channelId), [402, 403, 404, 405, 401]);
  // In steady, completion ties are broken by real attempts (401: 10 > 403/404: 5); 404 has lower completion (80%);
  // then rank1 by attempts (405: 4 > 402: 2). Unknown TTFT is not used ahead of real attempts.
  assert.deepEqual(rankEligibleLanes(route, 'steady').map((row) => row.lane.channelId), [401, 403, 404, 405, 402]);
});

test('equal keys fall back to channelId ascending for all three objectives', () => {
  const route = makeRoute(1014, {
    demand: { total: 10 },
    lanes: [
      makeLane(502, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 5, succeeded: 5, completionPct: 100, p50TtftMs: 100 } }),
      makeLane(401, { observedEligibleIn: 1, rate: 0.1, actual: { attempts: 5, succeeded: 5, completionPct: 100, p50TtftMs: 100 } }),
    ],
  });
  for (const objective of ['steady', 'price', 'fast']) {
    assert.deepEqual(rankEligibleLanes(route, objective).map((row) => row.lane.channelId), [401, 502], objective);
  }
});

test('snapshot callouts: coverage tone and wording follow accounts, real flow and objective', () => {
  const callout = (id, objective, t = zhT, locale = 'zh-CN') =>
    buildSimulation(routeById(id), objective, { locale, t }).callout;

  // One upstream account -> warn, even when priced differently.
  const r1 = callout(1, 'steady');
  assert.equal(r1.tone, 'warn');
  assert.equal(r1.title, '怎么重排都只有 1 个上游账户。');
  assert.match(r1.body, /^候选里的 workbuddy-deepseek、workbuddy-deepseek 共属 agent2api，只覆盖 1 个 Key。/);
  assert.equal(callout(12, 'price').tone, 'warn');

  // Multiple accounts but at most one real lane -> warn "almost none have seen traffic".
  const r10 = callout(10, 'steady');
  assert.equal(r10.tone, 'warn');
  assert.equal(r10.title, '备援很多，但几乎都没实战过。');
  assert.match(r10.body, /^6 条候选中只有 1 条拿到过真实流量。其余 5 条可能在故障时接不住/);
  assert.equal(callout(4, 'fast').tone, 'warn');

  // Plenty of real lanes: good for steady/fast, info for price.
  const r11Steady = callout(11, 'steady');
  assert.equal(r11Steady.tone, 'good');
  assert.equal(r11Steady.title, '候选池覆盖了多个独立账户，具备做跨账户接力的基础。');
  assert.equal(r11Steady.body, '8 条候选来自 8 个上游 Key、3 个账户；其中 5 条有真实流量，3 条仍只有探测证据。');
  assert.equal(callout(11, 'fast').tone, 'good');
  const r11Price = callout(11, 'price');
  assert.equal(r11Price.tone, 'info');
  assert.equal(r11Price.title, '便宜的不一定最稳，贵的也不一定有机会。');
  assert.match(r11Price.body, /^当前顺序里，0\.05× 的低价候选排在前列/);
  assert.match(r11Price.body, /实际只有 5 条候选有真实完成率可比较。$/);
  assert.equal(callout(15, 'price').tone, 'info');
  assert.equal(callout(15, 'steady').tone, 'good');
  assert.equal(callout(14, 'price').tone, 'info');
  assert.equal(callout(14, 'steady').tone, 'good');

  // English callout copy.
  const en = callout(11, 'price', enT, 'en-US');
  assert.equal(en.tone, 'info');
  assert.equal(en.title, 'Cheap is not always stable, and expensive may never get a chance.');
  assert.match(en.body, /the 0\.05× low-price candidates lead/);
  const enGood = callout(11, 'steady', enT, 'en-US');
  assert.equal(enGood.body, '8 candidates come from 8 upstream Keys across 3 accounts; 5 have real traffic, while 3 still have only probe evidence.');
  const enOne = callout(1, 'steady', enT, 'en-US');
  assert.match(enOne.body, /^The candidates workbuddy-deepseek, workbuddy-deepseek all belong to agent2api; the upstream Key count is 1\./);
});

test('synthetic callouts cover zero real lanes and the low-price fallback when no rate is known', () => {
  const noFlow = makeRoute(1100, {
    demand: { total: 5 },
    lanes: [
      makeLane(1, { observedEligibleIn: 5, tokenId: 1, accountId: 1, account: 'acct-a', actual: { attempts: 0 } }),
      makeLane(2, { observedEligibleIn: 5, tokenId: 2, accountId: 2, account: 'acct-b', actual: { attempts: 0 } }),
    ],
  });
  const view = buildSimulation(noFlow, 'steady', { locale: 'zh-CN', t: zhT });
  assert.equal(view.callout.tone, 'warn');
  assert.equal(view.callout.title, '备援很多，但几乎都没实战过。');
  assert.match(view.callout.body, /^2 条候选中只有 0 条拿到过真实流量。其余 2 条可能在故障时接不住/);
  assert.equal(view.rows.every((row) => row.actualText.includes('0 次实流')), true);

  // No known rate at all: the price callout falls back to the neutral "lowest-price" wording.
  const noRates = makeRoute(1101, {
    demand: { total: 20 },
    lanes: [
      chosenLane(3, { observedEligibleIn: 20, rate: null, tokenId: 3, accountId: 1, attempts: 10 }),
      chosenLane(4, { observedEligibleIn: 20, rate: null, tokenId: 4, accountId: 2, account: 'acct-b', attempts: 10 }),
    ],
  });
  const priceView = buildSimulation(noRates, 'price', { locale: 'zh-CN', t: zhT });
  assert.equal(priceView.callout.tone, 'info');
  assert.match(priceView.callout.body, /^当前顺序里，最低价的候选排在前列/);
  assert.doesNotMatch(priceView.callout.body, /Infinity|NaN|undefined|null/);
  // Rows with unknown rate show the dash, never "null" or "0.00×".
  assert.ok(priceView.rows.every((row) => row.actualText.includes('TTFT') && !row.actualText.includes('null')));
});

test('simulation rows carry positions, roles and locale-aware real/probe-only facts', () => {
  const r11 = buildSimulation(routeById(11), 'steady', { locale: 'zh-CN', t: zhT });
  assert.deepEqual(r11.rows.map((row) => row.position), ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.deepEqual(r11.rows.map((row) => row.role), ['primary', 'relay', 'watch', 'watch', 'watch', 'reserve', 'reserve', 'reserve']);
  assert.deepEqual(r11.rows.map((row) => row.roleLabel), ['建议主航道', '接力备援', '观察席', '观察席', '观察席', '储备席', '储备席', '储备席']);
  assert.equal(r11.rows[0].tierTitle, '主力候选');
  assert.equal(r11.rows[2].tierTitle, '观察席 · 样本<5');
  assert.equal(r11.rows[5].tierTitle, '储备席 · 仅探测');
  assert.equal(r11.rows[0].actualText, '实战 111 次 · 完成 97.3% · TTFT 4.0s');
  assert.equal(r11.rows[2].actualText, '实战 1 次 · 完成 100% · TTFT 10.3s');
  assert.equal(r11.rows[3].actualText, '实战 1 次 · 完成 0% · TTFT —');
  assert.equal(r11.rows[5].actualText, '0 次实流 · 仅探测通过，延迟与稳定性未知');
  assert.equal(r11.rows[0].lane.tokenName, '限时特价');
  assert.equal(r11.rows[0].lane.rate, 0.05);

  const r14 = buildSimulation(routeById(14), 'fast', { locale: 'zh-CN', t: zhT });
  assert.deepEqual(r14.rows.map((row) => row.lane.channelId), [196642, 59008, 59201, 175905, 196688]);
  assert.equal(r14.rows[0].roleLabel, '建议主航道');
  assert.equal(r14.rows[1].roleLabel, '接力备援');

  const en = buildSimulation(routeById(11), 'steady', { locale: 'en-US', t: enT });
  assert.equal(en.rows[0].roleLabel, 'Suggested primary');
  assert.equal(en.rows[1].roleLabel, 'Relay backup');
  assert.equal(en.rows[2].roleLabel, 'Observer');
  assert.equal(en.rows[5].roleLabel, 'Reserve');
  assert.equal(en.rows[0].actualText, '111 real attempts · 97.3% completed · TTFT 4.0s');
  assert.equal(en.rows[5].actualText, '0 real attempts · probe passed only; latency and stability unknown');
});

test('simulation rule box: objective copy and live priority level come from data', () => {
  const r11 = buildSimulation(routeById(11), 'steady', { locale: 'zh-CN', t: zhT });
  assert.equal(r11.ruleBox, '线上仍是 priority / 同级 0。');
  assert.equal(r11.ruleLead, '稳态优先：');
  assert.match(r11.ruleBody, /^先看真实完成率。实战 ≥5 次才可当主力/);
  const price = buildSimulation(routeById(11), 'price', { locale: 'zh-CN', t: zhT });
  assert.equal(price.ruleLead, '低价优先：');
  assert.match(price.ruleBody, /^按生效倍率从低到高/);
  const fast = buildSimulation(routeById(11), 'fast', { locale: 'zh-CN', t: zhT });
  assert.equal(fast.ruleLead, '低延迟优先：');
  assert.match(fast.ruleBody, /^按已观测的首 Token 中位数升序/);

  const mixed = makeRoute(1200, {
    strategy: 'balanced',
    demand: { total: 20 },
    lanes: [
      chosenLane(1, { priority: 0, observedEligibleIn: 10 }),
      chosenLane(2, { priority: 3, observedEligibleIn: 10 }),
    ],
  });
  const mixedView = buildSimulation(mixed, 'steady', { locale: 'zh-CN', t: zhT });
  assert.equal(mixedView.ruleBox, '线上仍是 balanced / 同级 混合。');
  const mixedEn = buildSimulation(mixed, 'steady', { locale: 'en-US', t: enT });
  assert.equal(mixedEn.ruleBox, 'Live routing is still balanced / priority mixed.');

  const even = makeRoute(1201, { lanes: [chosenLane(1, { priority: 2 }), chosenLane(2, { priority: 2 })] });
  assert.equal(buildSimulation(even, 'steady', { locale: 'zh-CN', t: zhT }).ruleBox, '线上仍是 priority / 同级 2。');
});

test('simulation empty states distinguish zero traffic from real traffic without candidates', () => {
  const zero = buildSimulation(routeById(17), 'steady', { locale: 'zh-CN', t: zhT });
  assert.equal(zero.rows.length, 0);
  assert.equal(zero.callout, null);
  assert.equal(zero.empty.title, '这条路由没有真实请求，快照里没有“曾进入候选”的航道可以重排。');
  assert.equal(zero.empty.hint, '它的 1 条航道只反映供给侧；先有真实流量，才谈得上用结果排序。');

  const noEligible = makeRoute(1202, {
    demand: { total: 9, chosenLanes: 0, eligibleLanes: 0 },
    lanes: [makeLane(1, { rate: 0.2 }), makeLane(2, { rate: 0.3 })],
  });
  const view = buildSimulation(noEligible, 'steady', { locale: 'zh-CN', t: zhT });
  assert.equal(view.rows.length, 0);
  assert.equal(view.callout, null);
  assert.equal(view.empty.title, '这条路由有真实请求，但快照里没有“曾进入候选”的航道可以重排。');
  assert.equal(view.empty.hint, '它的 2 条航道只反映供给侧；先有真实规划放行，才谈得上用结果排序。');
  assert.doesNotMatch(JSON.stringify(view), /NaN|Infinity|undefined/);

  const emptyLanes = makeRoute(1203, { demand: { total: 0 }, lanes: [] });
  const none = buildSimulation(emptyLanes, 'fast', { locale: 'en-US', t: enT });
  assert.equal(none.empty.hint, 'Its lane count is 0, reflecting supply only; real traffic must arrive before outcomes can drive the order.');
  assert.equal(none.ruleBox, 'Live routing is still priority / priority —.');
});

test('snapshot route gpt-6.2-sol: fast and steady sequences follow the observed data', () => {
  const route = routeById(14);
  assert.deepEqual(rankEligibleLanes(route, 'steady').map((row) => row.lane.channelId), [196642, 59008, 59201, 175905, 196688]);
  assert.deepEqual(rankEligibleLanes(route, 'fast').map((row) => row.lane.channelId), [196642, 59008, 59201, 175905, 196688]);
  // price: 0.05 group (59008 att 5 rank0, 59201 att 23 rank0 -> reliability 60% vs 52.2%: 59008 first), then 0.10 group, then 0.14.
  assert.deepEqual(rankEligibleLanes(route, 'price').map((row) => row.lane.channelId), [59008, 59201, 196642, 196688, 175905]);
});

// ---------------------------------------------------------------------------
// 5. Keys, caps, prices and other dossier facts
// ---------------------------------------------------------------------------

test('downstream multiplier cap is derived from the snapshot keys, not from a hardcoded 0.14', () => {
  assert.equal(keyCapForRoute(routeById(1), snapshot.keys), 0.1);
  assert.equal(keyCapForRoute(routeById(11), snapshot.keys), 0.14);
  // Zero-traffic routes have no carrying key: fall back to the highest cap among all keys.
  assert.equal(keyCapForRoute(routeById(17), snapshot.keys), 0.14);
  assert.equal(keyCapForRoute(routeById(17), []), null);
  assert.equal(keyCapForRoute(routeById(17), [makeKey('no-cap', null)]), null);

  const keys = [makeKey('cap-a', 0.2), makeKey('cap-b', 0.3), makeKey('cap-c', null)];
  const routeA = makeRoute(1300, { demand: { keys: ['cap-a'] } });
  assert.equal(keyCapForRoute(routeA, keys), 0.2);
  const routeUnmatched = makeRoute(1301, { demand: { keys: ['unknown-key'] } });
  assert.equal(keyCapForRoute(routeUnmatched, keys), 0.3);
  const routeMulti = makeRoute(1302, { demand: { keys: ['cap-a', 'cap-b'] } });
  assert.equal(keyCapForRoute(routeMulti, keys), 0.3);

  assert.equal(isRateAboveCap(0.15, 0.14), true);
  assert.equal(isRateAboveCap(0.14, 0.14), false);
  assert.equal(isRateAboveCap(0.05, 0.1), false);
  assert.equal(isRateAboveCap(null, 0.14), false);
  assert.equal(isRateAboveCap(0.5, null), false);
  assert.equal(isRateAboveCap(0.5, undefined), false);

  // Snapshot check: only lanes above their route's cap carry the high chip flag.
  const highIds = (route) => {
    const cap = keyCapForRoute(route, snapshot.keys);
    return route.lanes.filter((lane) => isRateAboveCap(lane.rate, cap)).map((lane) => lane.channelId).sort((a, b) => a - b);
  };
  assert.ok(highIds(routeById(1)).includes(564));
  assert.ok(!highIds(routeById(1)).includes(1));
  // Route 11 uses cap 0.14: 0.30 and 0.25 lanes are highlighted, 0.14 itself is not.
  assert.ok(highIds(routeById(11)).includes(171383));
  assert.ok(!highIds(routeById(11)).includes(106289));
});

test('price items preserve real zero vs unknown and never derive prices from multipliers', () => {
  const allNull = priceItems(NIL_PRICES, 'zh-CN');
  assert.equal(allNull.length, 4);
  assert.deepEqual(allNull.map((item) => item.field), ['input', 'output', 'cacheRead', 'cacheWrite']);
  assert.ok(allNull.every((item) => item.display === DASH));
  assert.equal(allPricesUnset(allNull), true);
  assert.equal(allPricesUnset(priceItems(undefined, 'en-US')), true);

  const configured = priceItems(
    { inputPriceMicro: 0, outputPriceMicro: 1_500_000, cacheReadPriceMicro: null, cacheWritePriceMicro: 250_000 },
    'en-US',
  );
  assert.equal(allPricesUnset(configured), false);
  assert.deepEqual(configured.map((item) => item.display), ['$0', '$1.5', DASH, '$0.25']);
  assert.deepEqual(configured.map((item) => item.micro), [0, 1_500_000, null, 250_000]);

  // Every snapshot lane still has all four price fields unset, so the dossier shows the "all unset" sentence.
  const lanes = snapshot.routes.flatMap((route) => route.lanes);
  assert.equal(lanes.length, 191);
  assert.ok(lanes.every((lane) => allPricesUnset(priceItems(lane.prices, 'zh-CN'))));
});

// ---------------------------------------------------------------------------
// 6. Static contract checks: locales, no hardcoded data, no hardcoded colours
// ---------------------------------------------------------------------------

test('locale files have identical key sets, matching placeholders, and every tower key is referenced', () => {
  const zhKeys = [...flatten(zhDict)];
  const enKeys = [...flatten(enDict)];
  assert.deepEqual([...zhKeys].sort(), [...enKeys].sort());
  assert.equal(zhKeys.length, 217);
  const placeholders = (value) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
  const lookup = (dict, key) => key.split('.').reduce((acc, part) => acc?.[part], dict);
  for (const key of zhKeys) {
    const zhValue = lookup(zhDict, key);
    const enValue = lookup(enDict, key);
    assert.equal(typeof zhValue, 'string');
    assert.equal(typeof enValue, 'string');
    assert.ok(zhValue.trim().length > 0, `zh ${key} empty`);
    assert.ok(enValue.trim().length > 0, `en ${key} empty`);
    assert.deepEqual(placeholders(enValue), placeholders(zhValue), `placeholder mismatch for ${key}`);
  }

  // Every routingTower:* key appears as a literal t('routingTower:key') call in tower source.
  const sources = listTowerSources().map((file) => file.text).join('\n');
  const used = new Set();
  for (const match of sources.matchAll(/(?<![\w.])t\(\s*['"]([^'"]+)['"]/g)) used.add(match[1]);
  const unreferenced = zhKeys.filter((key) => !used.has(`routingTower:${key}`));
  assert.deepEqual(unreferenced, []);
  // Every value returned by dynamic branches is also a literal call; no backtick-built keys.
  assert.doesNotMatch(sources, /t\(\s*`/);

  // All routed domain dictionaries consumed by the tower are declared in routing.json.
  const routingDict = JSON.parse(readFileSync(resolve(webRoot, 'src/locales/zh-CN/routing.json'), 'utf8'));
  const routingKeys = [...flatten(routingDict.domain)].map((key) => `routing:domain.${key}`);
  const domainUsed = routingKeys.filter((key) => used.has(key));
  assert.equal(domainUsed.length, routingKeys.length);
  assert.equal(domainUsed.length, 20);
});

test('tower TypeScript has no hardcoded CJK, no native dialogs and no route-id/model-name special cases', () => {
  const sources = listTowerSources();
  for (const { name, text } of sources) {
    const code = stripComments(text);
    assert.doesNotMatch(code, /[\u3400-\u4dbf\u4e00-\u9fff]/, `${name} contains hardcoded CJK`);
    assert.doesNotMatch(code, /\bwindow\.(?:alert|confirm|prompt)\s*\(/, `${name} uses native dialogs`);
  }
  const all = sources.map((file) => stripComments(file.text)).join('\n');
  // No literal route ids from the mockup or any id-based branch in the risk/sim code.
  assert.doesNotMatch(all, /(?:route|r|item)\.id\s*===\s*\d+/);
  assert.doesNotMatch(all, /\.id\s*===\s*(?:1|4|10|11|12|14|15|17)\b/);
  // No snapshot model route names, token names or site names are baked into source.
  for (const route of snapshot.routes) {
    assert.ok(!all.includes(`'${route.name}'`) && !all.includes(`"${route.name}"`), `hardcoded route name ${route.name}`);
  }
  for (const route of snapshot.routes) {
    for (const lane of route.lanes) {
      for (const value of [lane.tokenName, lane.site, lane.account]) {
        if (value.length < 3) continue; // short fragments like "pro"/"0.25" could collide with generic tokens; covered by behaviour tests
        assert.ok(!all.includes(`'${value}'`) && !all.includes(`"${value}"`), `hardcoded snapshot label ${value}`);
      }
    }
  }
  // The risk narrative and simulation never compare route ids/names to choose a rule
  // (route.id is only formatted as "ROUTE ##"; route.name is only displayed/passed as data,
  // and the single name comparison in the model is the initial-route lookup, not a rule).
  const model = stripComments(sources.find((file) => file.name === 'tower-model.ts').text);
  assert.doesNotMatch(model, /route\.id\s*===|\.id\s*===\s*\d+/);
  assert.doesNotMatch(model, /route\.name\s*===\s*['"]/);
});

test('tower CSS is self-contained: prefixed classes, theme tokens, no Harbor hex, reduced motion', () => {
  const css = readFileSync(join(towerDir, 'tower.css'), 'utf8');
  // No hardcoded palette hex values; colors come from tokens/color-mix.
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(css, /var\(--mh-brand\)/);
  assert.match(css, /var\(--mh-status-success\)/);
  assert.match(css, /color-mix\(in srgb/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.mh-tower-work\s*\{/);
  assert.match(css, /\.mh-tower-sim-drawer\s*\{/);
  // The tower stylesheet never overrides shell classes.
  assert.doesNotMatch(css, /\.mh-rp-/);
  // Class selectors are namespaced with the mh-tower- prefix (ignoring keyframes).
  const withoutKeyframes = css.replace(/@keyframes[\s\S]*?\n\}/g, '');
  const classNames = [...withoutKeyframes.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((match) => match[1]);
  const bad = classNames.filter((name) => !name.startsWith('mh-tower'));
  assert.deepEqual(bad, []);
  // Drawer tokens are also defined on the portal root because it mounts under <body>.
  assert.match(css, /\.mh-tower,\s*\n\.mh-tower-sim-root\s*\{/);
});

test('state modifier classes are prefixed consistently in both TSX and CSS', () => {
  const tsx = listTowerSources()
    .filter((file) => file.name.endsWith('.tsx'))
    .map((file) => file.text)
    .join('\n');
  // No bare `is-*` or template `is-${...}` class tokens remain in JSX; every state modifier
  // is `mh-tower-is-*`, matching the selectors in tower.css (regression guard: a half-applied
  // rename would silently drop risk/lane/simulation colours).
  const withoutPrefixedModifiers = tsx.replaceAll('mh-tower-is-', '');
  assert.doesNotMatch(withoutPrefixedModifiers, /(?<![A-Za-z0-9_-])is-(?:[a-z]|\$\{)/);
  // Drawer/view templates carry the dynamic state modifiers explicitly.
  assert.match(tsx, /mh-tower-lane-row mh-tower-is-\$\{cls\}/);
  assert.match(tsx, /mh-tower-lane-badge mh-tower-is-\$\{cls\}/);
  assert.match(tsx, /mh-tower-lane-note mh-tower-is-\$\{noteTone\}/);
  assert.match(tsx, /mh-tower-risk mh-tower-is-\$\{risk\.tone\}/);
  assert.match(tsx, /mh-tower-proto-status mh-tower-is-\$\{item\.status\}/);
  assert.match(tsx, /mh-tower-sim-rank mh-tower-is-\$\{row\.role\}/);
  assert.match(tsx, /mh-tower-sim-callout mh-tower-is-\$\{view\.callout\.tone\}/);
  // Every dynamic state value has a matching compound selector in the stylesheet.
  const css = readFileSync(join(towerDir, 'tower.css'), 'utf8');
  const selectors = [
    '.mh-tower-risk.mh-tower-is-warn',
    '.mh-tower-risk.mh-tower-is-info',
    '.mh-tower-risk.mh-tower-is-good',
    '.mh-tower-risk.mh-tower-is-neutral',
    '.mh-tower-lane-row.mh-tower-is-chosen',
    '.mh-tower-lane-row.mh-tower-is-candidate',
    '.mh-tower-lane-row.mh-tower-is-blocked',
    '.mh-tower-lane-row.mh-tower-is-idle',
    '.mh-tower-lane-badge.mh-tower-is-chosen',
    '.mh-tower-lane-badge.mh-tower-is-candidate',
    '.mh-tower-lane-badge.mh-tower-is-blocked',
    '.mh-tower-lane-badge.mh-tower-is-idle',
    '.mh-tower-lane-note.mh-tower-is-good',
    '.mh-tower-lane-note.mh-tower-is-dim',
    '.mh-tower-proto-status.mh-tower-is-passed',
    '.mh-tower-proto-status.mh-tower-is-retry',
    '.mh-tower-proto-status.mh-tower-is-failed',
    '.mh-tower-proto-status.mh-tower-is-pending',
    '.mh-tower-sim-rank.mh-tower-is-primary',
    '.mh-tower-sim-rank.mh-tower-is-watch',
    '.mh-tower-sim-rank.mh-tower-is-reserve',
    '.mh-tower-sim-callout.mh-tower-is-warn',
    '.mh-tower-sim-callout.mh-tower-is-info',
    '.mh-tower-sim-callout.mh-tower-is-good',
    '.mh-tower-d-chip.mh-tower-is-ok',
    '.mh-tower-d-chip.mh-tower-is-warn',
    '.mh-tower-d-chip.mh-tower-is-bad',
  ];
  for (const selector of selectors) assert.ok(css.includes(selector), `missing CSS selector ${selector}`);
});

test('drawer and view markup keep the required accessibility hooks', () => {
  const view = readFileSync(join(towerDir, 'TowerView.tsx'), 'utf8');
  const drawer = readFileSync(join(towerDir, 'SimulationDrawer.tsx'), 'utf8');
  const brief = readFileSync(join(towerDir, 'TowerBrief.tsx'), 'utf8');
  // Search + listbox semantics
  assert.match(view, /type="search"/);
  assert.match(view, /aria-label=\{t\('routingTower:rail\.searchAria'\)\}/);
  assert.match(view, /role="listbox"/);
  assert.match(view, /role="option"/);
  assert.match(view, /aria-selected=\{isSelected\}/);
  assert.match(view, /aria-pressed=\{isOpened\}/);
  // Arrow key handling on the search box moves selection and focus to the row.
  assert.match(view, /event\.key !== 'ArrowDown' && event\.key !== 'ArrowUp'/);
  assert.match(view, /focusRouteRow\(next\.name\)/);
  // Drawer: dialog semantics, Esc, backdrop, focus entry + restore, body scroll lock.
  assert.match(drawer, /role="dialog"/);
  assert.match(drawer, /aria-modal="true"/);
  assert.match(drawer, /aria-labelledby="mh-tower-sim-title"/);
  assert.match(drawer, /event\.key === 'Escape'/);
  assert.match(drawer, /event\.key !== 'Tab'/);
  assert.match(drawer, /closeRef\.current\?\.focus\(\)/);
  assert.match(drawer, /previouslyFocused\.focus\(\)/);
  assert.match(drawer, /document\.body\.style\.overflow = 'hidden'/);
  assert.match(drawer, /onClick=\{handleBackdropClick\}/);
  assert.match(drawer, /createPortal\(layer, document\.body\)/);
  // Risk card carries an explicit tone and kind for tests/assistive styling.
  assert.match(brief, /data-tone=\{risk\.tone\}/);
  assert.match(brief, /data-kind=\{risk\.kind\}/);
  // Zero-lane and zero-traffic copy paths exist in the brief/dossier.
  assert.match(brief, /routingTower:dossier\.attemptsNoteZero/);
  assert.match(brief, /routingTower:dossier\.planningNone/);
  assert.match(brief, /routingTower:dossier\.pricesAllUnsetStrong/);
});

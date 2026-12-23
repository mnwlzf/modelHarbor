import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBackfillModel,
  buildReadsByScope,
  classifyScope,
  cursorLane,
  filterScopeViews,
  isFailedRead,
  isScopeEmptyPage,
  matchesScopeQuery,
  readVerdict,
  readMatchesScope,
  repairInputFor,
  replayPage,
  scopeCounts,
  scopeKey,
  scopeSearchText,
  summarizeReads,
  suggestedRepairAction,
  taskIdentity,
} from '../src/features/log-probe/backfill-detail.ts';
import type {
  BillingBackfillDetail,
  BillingBackfillRead,
  BillingBackfillScope,
} from '../src/api/types.ts';

// FR-UI-031: derive the backfill page's causes/counts from the real API fields only.
const NOW = '2026-12-21T14:29:26+08:00';
const NOW_MS = Date.parse(NOW);

function makeScope(over: Partial<BillingBackfillScope> = {}): BillingBackfillScope {
  const model = over.model ?? 'model-a';
  return {
    accountId: 1,
    accountName: 'Acme',
    siteId: 1,
    siteName: 'Main',
    model,
    taskModel: over.taskModel ?? model,
    day: '2026-12-21',
    page: 1,
    pageSize: 50,
    total: 10,
    scanCount: 0,
    nextAt: '2026-12-21T14:40:00+08:00',
    lastAt: null,
    lastError: '',
    approximate: false,
    noProgressReads: 0,
    stalled: false,
    paused: false,
    pausedReason: '',
    cooldownUntil: null,
    headTime: null,
    headId: 0,
    tailTime: null,
    tailId: 0,
    lookback: false,
    checkpointTime: null,
    checkpointId: 0,
    checkpointHit: false,
    cursorVersion: 0,
    activeUntil: null,
    readsInWindow: 0,
    ...over,
  };
}

function makeRead(over: Partial<BillingBackfillRead> = {}): BillingBackfillRead {
  const model = over.model ?? 'model-a';
  return {
    readId: 'a1b2c3d4e5f60718',
    accountId: 1,
    accountName: 'Acme',
    siteId: 1,
    siteName: 'Main',
    model,
    taskModel: over.taskModel ?? model,
    day: '2026-12-21',
    page: 2,
    pageSize: 50,
    outcome: 'committed',
    records: 0,
    total: 15,
    elapsedMs: 325,
    errorCode: '',
    at: '2026-12-21T14:29:22+08:00',
    nextPage: 2,
    scanCount: 1,
    checkpointHit: false,
    approximate: true,
    checkpointId: 54250,
    checkpointTime: '2026-12-21T13:16:39+08:00',
    nextAt: '2026-12-21T14:29:24+08:00',
    ...over,
  };
}

function makeDetail(scopes: BillingBackfillScope[], reads: BillingBackfillRead[] = []): BillingBackfillDetail {
  return {
    enabled: true,
    generatedAt: NOW,
    freshness: {
      lastMatchedAt: null,
      lastHeartbeatAt: NOW,
      oldestPendingMinutes: 54,
      nextQueryAt: null,
      targetDelaySeconds: 300,
      pendingRows: 148,
      normalPendingRows: 148,
      oldestNormalPendingMinutes: 54,
      upstreamFailedPendingRows: 0,
      oldestUpstreamFailedPendingMinutes: null,
      paused: false,
      pauseReasons: [],
    },
    pendingByModel: [],
    ledger: { rows: 1773, conflicts: 0, expired: 0, pendingKeyMatch: 0 },
    readTelemetry: { windowHours: 24, samples: 1589, failures: 0, avgMs: 343, p50Ms: 273, p90Ms: 500, p95Ms: 716, maxMs: 2000 },
    scopes,
    reads,
  };
}

test('scope status classifies paused > error > replay > never > overdue > waiting', () => {
  const replay = makeScope({ model: 'replay', page: 2, total: 15, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00', checkpointHit: false });
  const never = makeScope({ model: 'never', nextAt: '2026-12-21T14:20:00+08:00' });
  const overdue = makeScope({ model: 'overdue', lastAt: '2026-12-21T13:00:00+08:00', nextAt: '2026-12-21T14:00:00+08:00' });
  const waiting = makeScope({ model: 'waiting', lastAt: '2026-12-21T14:20:00+08:00', nextAt: '2026-12-21T14:40:00+08:00' });
  const paused = makeScope({ model: 'paused', paused: true, pausedReason: 'account paused', page: 2, total: 15 });
  const error = makeScope({ model: 'error', lastError: 'upstream_unauthorized', page: 2, total: 15 });

  assert.equal(classifyScope(replay, NOW_MS), 'replay');
  assert.equal(classifyScope(never, NOW_MS), 'never');
  assert.equal(classifyScope(overdue, NOW_MS), 'overdue');
  assert.equal(classifyScope(waiting, NOW_MS), 'waiting');
  assert.equal(classifyScope(paused, NOW_MS), 'paused');
  assert.equal(classifyScope(error, NOW_MS), 'error');

  const model = buildBackfillModel(makeDetail([waiting, never, overdue, error, paused, replay]));
  assert.deepEqual(model.views.map((view) => view.status), ['replay', 'error', 'paused', 'overdue', 'never', 'waiting']);
  assert.deepEqual(scopeCounts(model.views), { all: 6, replay: 1, overdue: 1, never: 1, error: 1, paused: 1 });
  assert.equal(model.now, NOW_MS);
});

test('empty page is derived from the scope total, never from a failed read reporting total 0', () => {
  assert.equal(isScopeEmptyPage(makeScope({ page: 2, pageSize: 50, total: 15 })), true);
  assert.equal(isScopeEmptyPage(makeScope({ page: 2, pageSize: 50, total: 50 })), true);
  assert.equal(isScopeEmptyPage(makeScope({ page: 2, pageSize: 50, total: 137 })), false);
  assert.equal(isScopeEmptyPage(makeScope({ page: 2, pageSize: 50, total: -1 })), false);

  // A committed P2 read on a 137-row scope is not an empty page even though a failed read has total=0.
  const scope = makeScope({ page: 2, total: 137, lastAt: '2026-12-21T14:29:20+08:00', nextAt: '2026-12-21T14:29:24+08:00' });
  const failed = makeRead({ outcome: 'failed', errorCode: 'upstream_unavailable', records: 0, total: 0, nextPage: null, at: '2026-12-21T14:29:21+08:00' });
  const model = buildBackfillModel(makeDetail([scope], [failed]));
  assert.equal(model.views[0].status, 'replay');
  assert.equal(model.views[0].emptyPage, false);
});

test('reads are grouped per account+model+day, newest first, with failed rows kept but never used as cursor evidence', () => {
  const scope = makeScope({ page: 2, total: 15, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00', readsInWindow: 44 });
  const other = makeScope({ accountId: 2, accountName: 'Other', model: 'model-b', page: 2, total: 7 });
  const old = makeRead({ readId: 'old-hit', at: '2026-12-21T14:27:04+08:00', page: 1, records: 7, total: 7, nextPage: 2, checkpointHit: true, checkpointId: 704323297, checkpointTime: '2026-12-21T12:21:42+08:00' });
  const newest = makeRead({ readId: 'newest', at: '2026-12-21T14:29:22+08:00', elapsedMs: 325 });
  const failed = makeRead({ readId: 'failed', outcome: 'failed', errorCode: 'upstream_rate_limited', at: '2026-12-21T14:29:10+08:00', records: 0, total: 0, nextPage: null });
  const another = makeRead({ readId: 'other', accountId: 2, model: 'model-b', at: '2026-12-21T14:29:20+08:00' });

  const grouped = buildReadsByScope([old, failed, another, newest]);
  assert.deepEqual(grouped.get(scopeKey(scope))?.map((read) => read.readId), ['newest', 'failed', 'old-hit']);
  assert.deepEqual(grouped.get(scopeKey(other))?.map((read) => read.readId), ['other']);

  const model = buildBackfillModel(makeDetail([scope, other], [old, failed, another, newest]));
  const view = model.views.find((item) => item.key === scopeKey(scope));
  assert.ok(view);
  assert.equal(view.latestRead?.readId, 'newest');
  assert.equal(view.latestCommitted?.readId, 'newest');
  assert.equal(view.hitRead?.readId, 'old-hit');
  assert.equal(isFailedRead(failed), true);
  assert.equal(isFailedRead(newest), false);

  // Failed newest row: latestRead is the failed sample, latestCommitted still falls back to committed evidence.
  const failedLater = makeRead({ readId: 'failed-latest', outcome: 'failed', errorCode: 'upstream_rate_limited', at: '2026-12-21T14:29:25+08:00', records: 0, total: 0, nextPage: null });
  const failedNewest = buildBackfillModel(makeDetail([scope], [failedLater, newest]));
  assert.equal(failedNewest.views[0].latestRead?.readId, 'failed-latest');
  assert.equal(failedNewest.views[0].latestCommitted?.readId, 'newest');
});

test('read verdict separates failed, checkpoint hit, advanced, stuck, back and legacy-unknown', () => {
  assert.deepEqual(readVerdict(makeRead({ outcome: 'failed', errorCode: 'upstream_forbidden', nextPage: null })), { kind: 'failed', tone: 'danger' });
  assert.deepEqual(readVerdict(makeRead({ errorCode: 'upstream_unauthorized', nextPage: 3 })), { kind: 'failed', tone: 'danger' });
  assert.deepEqual(readVerdict(makeRead({ page: 1, nextPage: 2, checkpointHit: true })), { kind: 'checkpoint', tone: 'warning' });
  assert.deepEqual(readVerdict(makeRead({ page: 2, nextPage: 3 })), { kind: 'advanced', tone: 'success' });
  assert.deepEqual(readVerdict(makeRead({ page: 2, nextPage: 2 })), { kind: 'stuck', tone: 'danger' });
  assert.deepEqual(readVerdict(makeRead({ page: 2, nextPage: 1 })), { kind: 'back', tone: 'warning' });
  assert.deepEqual(readVerdict(makeRead({ nextPage: null })), { kind: 'unknown', tone: 'neutral' });
  assert.deepEqual(readVerdict(makeRead({ nextPage: 0 })), { kind: 'unknown', tone: 'neutral' });
});

test('H/C/T cursor lane positions newest on the left, groups identical positions, and stays empty without a cursor', () => {
  const lane = cursorLane(makeScope({
    headTime: '2026-12-21T14:00:00+08:00', headId: 3,
    checkpointTime: '2026-12-21T13:00:00+08:00', checkpointId: 2,
    tailTime: '2026-12-21T12:00:00+08:00', tailId: 1,
  }));
  assert.deepEqual(lane.points.map((point) => [point.letter, point.cls, point.id]), [['H', 'head', 3], ['C', 'checkpoint', 2], ['T', 'tail', 1]]);
  assert.deepEqual(lane.markers.map((marker) => [marker.letters.join(''), marker.cls, marker.position]), [['H', 'head', 6], ['C', 'checkpoint', 50], ['T', 'tail', 94]]);

  // H and C share the same timestamp+id: one grouped marker, tail remains separate.
  const grouped = cursorLane(makeScope({
    headTime: '2026-12-21T14:00:00+08:00', headId: 9,
    checkpointTime: '2026-12-21T14:00:00+08:00', checkpointId: 9,
    tailTime: '2026-12-21T12:00:00+08:00', tailId: 1,
  }));
  assert.equal(grouped.points.length, 3);
  assert.deepEqual(grouped.markers.map((marker) => [marker.letters.join(''), marker.cls, marker.position]), [['HC', 'head', 6], ['T', 'tail', 94]]);

  // Everything identical: a single stacked marker in the middle.
  const stacked = cursorLane(makeScope({
    headTime: '2026-12-21T14:00:00+08:00', headId: 9,
    checkpointTime: '2026-12-21T14:00:00+08:00', checkpointId: 9,
    tailTime: '2026-12-21T14:00:00+08:00', tailId: 9,
  }));
  assert.deepEqual(stacked.markers.map((marker) => [marker.letters.join(''), marker.position]), [['HCT', 50]]);

  // No cursor yet (null times / 0 ids): the page shows the "not read yet" lane empty state.
  const empty = cursorLane(makeScope());
  assert.deepEqual(empty, { points: [], markers: [] });
  // A null time with a non-zero id must not produce a marker.
  assert.deepEqual(cursorLane(makeScope({ headId: 5, headTime: null })).points, []);
});

test('scope queue filters by status chip and by typed account/model/site/day text', () => {
  const scopes = [
    makeScope({ accountId: 2, accountName: '折云-zf', siteName: '折云', model: 'gpt-5.6-luna', page: 2, total: 15, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00' }),
    makeScope({ accountId: 3, accountName: 'star-lc', siteName: 'star', model: 'codex-auto-review', page: 2, total: 137, lastAt: '2026-12-21T14:29:21+08:00', nextAt: '2026-12-21T14:29:23+08:00' }),
    makeScope({ accountId: 4, accountName: '聪明-lc', siteName: '聪明', model: 'gpt-6-astra', lastAt: '2026-12-21T13:00:00+08:00', nextAt: '2026-12-21T14:20:00+08:00' }),
    makeScope({ accountId: 5, accountName: 'magic-lc', siteName: 'magic', model: 'gpt-5.6-sol', nextAt: '2026-12-21T14:20:00+08:00' }),
  ];
  const model = buildBackfillModel(makeDetail(scopes));
  assert.equal(replayPage(model.views), 2);
  assert.equal(filterScopeViews(model.views, 'replay', '').length, 2);
  assert.equal(filterScopeViews(model.views, 'overdue', '').length, 1);
  assert.equal(filterScopeViews(model.views, 'never', '').length, 1);
  assert.deepEqual(filterScopeViews(model.views, 'all', 'luna').map((view) => view.scope.model), ['gpt-5.6-luna']);
  assert.deepEqual(filterScopeViews(model.views, 'all', '折云-zf · gpt-5.6-luna').map((view) => view.scope.model), ['gpt-5.6-luna']);
  assert.deepEqual(filterScopeViews(model.views, 'all', 'STAR').map((view) => view.scope.model), ['codex-auto-review']);
  assert.deepEqual(filterScopeViews(model.views, 'never', 'luna'), []);
  assert.equal(matchesScopeQuery(scopes[0], '  '), true);
  assert.equal(matchesScopeQuery(scopes[0], '2026-12-21'), true);
  assert.equal(matchesScopeQuery(scopes[0], 'not-there'), false);

  // Replay page is the most common stuck page; defaults to 2 when nothing is replaying.
  const pages = buildBackfillModel(makeDetail([
    makeScope({ model: 'p3a', page: 3, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00' }),
    makeScope({ model: 'p3b', page: 3, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00' }),
    makeScope({ model: 'p2', page: 2, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00' }),
  ])).views;
  assert.equal(replayPage(pages), 3);
  assert.equal(replayPage(buildBackfillModel(makeDetail([makeScope()])).views), 2);
});

test('read summary uses the full-window count for totals while stuck/failed counts stay sample-accurate', () => {
  const scopes = [
    makeScope({ readsInWindow: 44, page: 2, total: 15, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00' }),
    makeScope({ accountId: 2, model: 'b', readsInWindow: 3, page: 2, total: 7, lastAt: '2026-12-21T14:29:22+08:00', nextAt: '2026-12-21T14:29:24+08:00' }),
  ];
  const reads = [
    makeRead({ readId: 'stuck', page: 2, nextPage: 2 }),
    makeRead({ readId: 'failed', outcome: 'failed', errorCode: 'upstream_unavailable', nextPage: null }),
    makeRead({ readId: 'advanced', page: 2, nextPage: 3 }),
  ];
  const model = buildBackfillModel(makeDetail(scopes, reads));
  const summary = summarizeReads(model.views, reads);
  assert.deepEqual(summary, { inWindow: 47, sample: 3, stuck: 1, failed: 1, capped: false });

  // 200 returned rows means the API sample is capped; inWindow still reports the full window.
  const many = Array.from({ length: 200 }, (_, index) => makeRead({ readId: `r${index}`, at: `2026-12-21T14:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}+08:00` }));
  const capped = summarizeReads(model.views, many);
  assert.equal(capped.sample, 200);
  assert.equal(capped.capped, true);
  assert.equal(capped.inWindow, 47);
});

// FR-BILL-046 / FR-UI-036: raw-spelling variants on the same account/day are separate
// tasks. Their UI keys, reads, search and repair input must never collapse into one.
test('raw-spelling task variants keep distinct keys, reads and repair targets', () => {
  const upper = makeScope({
    model: 'deepseek-v4.1-flash',
    taskModel: 'DeepSeek-V4.1-Flash',
    cursorVersion: 412,
    page: 2,
    total: 1899,
    lastError: '',
    stalled: true,
    noProgressReads: 362,
  });
  const lower = makeScope({
    model: 'deepseek-v4.1-flash',
    taskModel: 'deepseek-v4.1-flash',
    cursorVersion: 97,
    page: 1,
    total: 300,
  });
  assert.notEqual(scopeKey(upper), scopeKey(lower));
  assert.equal(taskIdentity(upper), 'DeepSeek-V4.1-Flash');
  assert.equal(taskIdentity(lower), 'deepseek-v4.1-flash');

  const upperRead = makeRead({
    readId: 'raw-upper',
    model: 'deepseek-v4.1-flash',
    taskModel: 'DeepSeek-V4.1-Flash',
    page: 2,
  });
  const lowerRead = makeRead({
    readId: 'raw-lower',
    model: 'deepseek-v4.1-flash',
    taskModel: 'deepseek-v4.1-flash',
    page: 1,
  });
  assert.equal(readMatchesScope(upperRead, upper), true);
  assert.equal(readMatchesScope(upperRead, lower), false);
  assert.equal(readMatchesScope(lowerRead, upper), false);
  assert.equal(readMatchesScope(lowerRead, lower), true);

  const model = buildBackfillModel(makeDetail([upper, lower], [upperRead, lowerRead]));
  assert.equal(model.views.length, 2);
  assert.equal(new Set(model.views.map((view) => view.key)).size, 2);
  const upperView = model.views.find((view) => view.scope.taskModel === 'DeepSeek-V4.1-Flash');
  assert.ok(upperView);
  assert.deepEqual(upperView?.reads.map((read) => read.readId), ['raw-upper']);
  assert.equal(scopeSearchText(upper).includes('deepseek-v4.1-flash'), true);
  assert.equal(matchesScopeQuery(upper, 'DEEPSEEK-V4.1-FLASH'), true);

  assert.equal(suggestedRepairAction(upper), 'restart_round');
  assert.equal(suggestedRepairAction(makeScope({ lastError: 'checkpoint_missing' })), 'clear_checkpoint');
  assert.equal(suggestedRepairAction(makeScope({ lastError: 'upstream_unavailable' })), 'restart_round');
  assert.deepEqual(repairInputFor(upper, 'restart_round'), {
    accountId: 1,
    model: 'DeepSeek-V4.1-Flash',
    day: '2026-12-21',
    action: 'restart_round',
    expectedCursorVersion: 412,
  });
  assert.deepEqual(repairInputFor(makeScope({ lastError: 'checkpoint_missing', cursorVersion: 7 }), 'clear_checkpoint'), {
    accountId: 1,
    model: 'model-a',
    day: '2026-12-21',
    action: 'clear_checkpoint',
    expectedCursorVersion: 7,
  });
});

test('manual repair is explicit in the page: snapshot taskModel + cursorVersion, confirm modal, invalidation', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(resolve(here, '..'), 'src/features/log-probe/BackfillDetailPage.tsx'), 'utf8');
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.match(stripped, /api\.repairBillingTask\(repairInputFor\(repairTarget, repairAction\)\)/);
  assert.match(stripped, /<Modal[\s\S]*open=\{repairTarget !== null\}/);
  assert.match(stripped, /<Radio\.Group[\s\S]*value=\{repairAction\}/);
  assert.match(stripped, /type="primary"[\s\S]*onClick=\{\(\) => void submitRepair\(\)\}/);
  assert.match(stripped, /invalidateQueries\(\{ queryKey: \['billing-backfill-detail'\] \}\)/);
  assert.match(stripped, /setRepairTarget\(\{ \.\.\.scope \}\)/);
  assert.equal(stripped.includes('api.billingBackfillDetail'), true);
  assert.match(stripped, /queryFn:\s*api\.billingBackfillDetail/);
  // Only the explicit repair endpoint may be called for writes; the snapshot read stays local GET.
  const calls = [...stripped.matchAll(/api\.([A-Za-z0-9_]+)\(/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(calls)].sort(), ['repairBillingTask']);
  assert.equal(stripped.includes('setRepairing(true)'), true);
  assert.equal(stripped.includes('setRepairError(errorText(error))'), true);
});

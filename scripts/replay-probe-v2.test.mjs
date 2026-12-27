import test from 'node:test';
import assert from 'node:assert/strict';
import {
  V2_REPLAY_DEFAULTS,
  hourlyHistogram,
  pickStaggerOffset,
  replayBudgetReserves,
  replayStagger,
  staggerWindowSeconds,
} from './replay-probe-v2.mjs';

// FR-POOL-052 / GAP-68: pure offline replay helpers. These tests pin the
// deterministic offset, the peak comparison and the reserve response to traffic.
test('replay stagger spreads identical due rows deterministically inside the 6h window', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const probes = Array.from({ length: 24 }, (_, i) => ({
    tokenId: i + 1, siteId: 1, accountId: 10, model: `text-${i}`, protocol: 'chat',
    status: 'passed', owner: 'active', testedAt: new Date(now - 16 * 3600_000).toISOString(),
    validUntil: new Date(now + 8 * 3600_000).toISOString(),
  }));
  const ledger = { generatedAt: new Date(now).toISOString(), settings: {}, probes, firstQueue: [] };
  const replay = replayStagger(ledger);
  assert.equal(replay.rows.length, 24);
  assert.equal(staggerWindowSeconds(24, 120), 6 * 3600);
  for (const row of replay.rows) {
    assert.ok(row.offsetSeconds >= 0 && row.offsetSeconds < 6 * 3600);
    assert.equal(row.dueMs, row.baselineDueMs + row.offsetSeconds * 1000);
    assert.equal(row.validUntilMs - row.baselineDueMs, row.validityMs / 3, 'stagger never changes validity');
  }
  const baseline = hourlyHistogram(replay.rows, now, 48, 'baselineDueMs');
  const staggered = hourlyHistogram(replay.rows, now, 48, 'dueMs');
  assert.equal(baseline.reduce((sum, b) => sum + b.total, 0), 24);
  assert.equal(staggered.reduce((sum, b) => sum + b.total, 0), 24);
  assert.ok(Math.max(...staggered.map((b) => b.total)) < Math.max(...baseline.map((b) => b.total)), 'stagger reduces the peak');
  assert.deepEqual(
    replayStagger(ledger).rows.map((r) => r.offsetSeconds),
    replay.rows.map((r) => r.offsetSeconds),
    'same input and stable hash produce the same offsets',
  );
});

test('pickStaggerOffset preserves preferred bucket on equal load and balances later rows', () => {
  const loads = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const first = pickStaggerOffset('1\x00m\x00chat', loads, 21600);
  assert.ok(first >= 0 && first < 21600);
  assert.equal(loads.reduce((sum, n) => sum + n, 0), 1);
  const secondLoads = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.equal(pickStaggerOffset('1\x00m\x00chat', secondLoads, 21600), first);
});

test('replay reserves respond to traffic stop: passed rows due now reserve quota, all succeed now releases it', () => {
  const now = Date.parse('2026-12-27T00:00:00Z');
  const probes = Array.from({ length: 4 }, (_, i) => ({
    tokenId: 1, siteId: 1, accountId: 10, model: `m-${i}`, protocol: 'chat', status: 'passed', owner: 'active',
    testedAt: new Date(now - 16 * 3600_000).toISOString(), validUntil: new Date(now + 8 * 3600_000).toISOString(),
    staggerOffsetSeconds: 0,
  }));
  const ledger = { generatedAt: new Date(now).toISOString(), settings: {}, probes, firstQueue: [] };
  const replay = replayStagger(ledger);
  const [account] = replayBudgetReserves(ledger, replay);
  assert.equal(account.dueWindow, 4);
  assert.equal(account.dueAfterTrafficNow, 0);
  assert.equal(account.firstReserved, 0);
  assert.equal(account.baseHour, V2_REPLAY_DEFAULTS.accountBudget.perHour);
  assert.equal(account.lendableBeforeStop, 56);
  assert.equal(account.lendableAfterSuccessNow, 60);
});

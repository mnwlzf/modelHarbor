import test from 'node:test';
import assert from 'node:assert/strict';
import type { CacheHour } from '../src/api/types.ts';
import { sumCache } from '../src/features/cache/cache-analysis.ts';
import { resolveStudioLevels } from '../src/features/cache/cache-studio.ts';

const hour = (data: Partial<CacheHour>): CacheHour => {
  const tokens = {
    matched: data.matched ?? 1,
    unpriced: data.unpriced ?? 0,
    pending: data.pending ?? 0,
    unknown: data.unknown ?? 0,
    notApplicable: data.notApplicable ?? 0,
    unreported: data.unreported ?? 0,
    input: data.input ?? 50,
    cacheRead: data.cacheRead ?? 50,
    cacheCreation: data.cacheCreation ?? 0,
    output: data.output ?? 0,
    savingsRows: data.savingsRows ?? 1,
  };
  return {
    ...sumCache([]),
    day: '2026-12-27',
    hour: 8,
    siteId: 1,
    siteName: 'North',
    accountId: 2,
    accountName: 'Team A',
    tokenId: 4,
    tokenName: 'upstream-a',
    keyId: 3,
    keyName: 'customer-a',
    model: 'm-1',
    ...data,
    ...tokens,
    prompt: tokens.input + tokens.cacheRead + tokens.cacheCreation,
  };
};

const rows = [
  hour({}),
  hour({ accountId: 5, accountName: 'Team C', tokenId: 7, tokenName: 'upstream-c', keyId: 6, keyName: 'customer-c', input: 70, cacheRead: 30 }),
  hour({ siteId: 2, siteName: 'South', accountId: 8, accountName: 'Team S', tokenId: 9, tokenName: 'upstream-s', keyId: 10, keyName: 'customer-s', model: 'm-2', input: 40, cacheRead: 60 }),
];

test('studio resolves site -> account -> upstream Key -> model and orders each level by prompt', () => {
  const levels = resolveStudioLevels(rows, 'upstream', {});
  assert.deepEqual(levels.siteGroups.map((group) => group.name), ['North', 'South']);
  assert.deepEqual(levels.accountGroups.map((group) => group.name), ['Team A', 'Team C']);
  assert.deepEqual(levels.keyGroups.map((group) => group.name), ['upstream-a']);
  assert.deepEqual(levels.modelGroups.map((group) => group.name), ['m-1']);
  assert.equal(levels.siteId, 1);
  assert.equal(levels.accountId, 2);
  assert.equal(levels.keyId, 4);
});

test('studio requested path stays scoped to the chosen parent and falls back when invalid', () => {
  const selected = resolveStudioLevels(rows, 'upstream', { siteId: 2 });
  assert.equal(selected.siteId, 2);
  assert.equal(selected.accountId, 8);
  assert.equal(selected.keyId, 9);
  assert.deepEqual(selected.modelGroups.map((group) => group.name), ['m-2']);

  const invalid = resolveStudioLevels(rows, 'upstream', { siteId: 999, accountId: 999, keyId: 999 });
  assert.equal(invalid.siteId, 1);
  assert.equal(invalid.accountId, 2);
  assert.equal(invalid.keyId, 4);
});

test('studio key lens switches between upstream token and distribution key without changing accounts', () => {
  const upstream = resolveStudioLevels(rows, 'upstream', { siteId: 1, accountId: 2 });
  const downstream = resolveStudioLevels(rows, 'downstream', { siteId: 1, accountId: 2 });
  assert.equal(upstream.keyId, 4);
  assert.equal(downstream.keyId, 3);
  assert.deepEqual(upstream.keyGroups.map((group) => group.name), ['upstream-a']);
  assert.deepEqual(downstream.keyGroups.map((group) => group.name), ['customer-a']);
});

test('studio model groups only contain rows under the selected Key', () => {
  const levels = resolveStudioLevels(rows, 'upstream', { siteId: 1, accountId: 2, keyId: 4 });
  const tokenIds = new Set(levels.modelGroups.flatMap((group) => group.rows.map((row) => row.tokenId)));
  assert.deepEqual([...tokenIds], [4]);
  assert.equal(levels.modelGroups.length, 1);
});

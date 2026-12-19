import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CacheHour } from '../src/api/types.ts';
import {
  addCosts,
  cacheFormat,
  cacheTimeline,
  cacheValue,
  groupCacheRows,
  sumCache,
} from '../src/features/cache/cache-analysis.ts';

const row = (data: Partial<CacheHour>): CacheHour => ({
  ...sumCache([]),
  day: '2026-12-18',
  hour: 8,
  siteId: 1,
  accountId: 2,
  tokenId: 3,
  keyId: 0,
  siteName: 'Alpha',
  accountName: 'A',
  tokenName: 'Key',
  keyName: '',
  model: 'm',
  ...data,
});
test('sums decimal money without floats and distinguishes null from zero', () => {
  assert.equal(addCosts([null, null]), null);
  assert.equal(addCosts(['0.0000001', '-0.20', '0.2']), '0.0000001');
  assert.equal(addCosts(['-0.1', '0.10']), '0.00');
  assert.equal(cacheFormat(row({ netSavedUsd: '-0.0000001' }), 'netSavedUsd', 'en-US'), '−<$0.000001');
});
test('keeps ordered grouping dimensions and narrows by parent path', () => {
  const rows = [
    row({ matched: 1, prompt: 12, cacheRead: 10 }),
    row({ siteId: 2, prompt: 9, cacheRead: 8, unpriced: 1 }),
    row({ model: 'n', pending: 1 }),
  ];
  const groups = groupCacheRows(rows, ['model', 'site']);
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups[0].parts.map((p) => p.dim),
    ['model', 'site'],
  );
  const under = groupCacheRows(rows, ['model'], [groups[0].parts[1]]);
  assert.deepEqual(
    under.map((g) => g.stats.prompt),
    [12, 0],
  );
  assert.equal(cacheValue(under[1].stats, 'rate'), null);
  assert.equal(cacheValue(under[1].stats, 'cacheRead'), null);
});
test('time buckets do not fill empty hours, and coverage excludes unpriced numerator', () => {
  const rows = [
    row({ matched: 1, unpriced: 1, pending: 1, cacheRead: 99, prompt: 100 }),
    row({ hour: 10, pending: 5 }),
  ];
  const a = cacheTimeline(rows, ['2026-12-18T08', '2026-12-18T09', '2026-12-18T10']);
  assert.equal(a[1], null);
  assert.equal(cacheValue(a[0]!, 'coverage'), 33.33);
  assert.equal(cacheValue(a[2]!, 'rate'), null);
  assert.equal(cacheTimeline(rows, ['2026-12-18'])[0]?.pending, 6);
});

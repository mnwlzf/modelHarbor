import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CacheHour } from '../src/api/types.ts';
import { sumCache } from '../src/features/cache/cache-analysis.ts';
import {
  cacheHitAt,
  cacheHitAxis,
  cacheHitColor,
  cacheHitModel,
  cacheHitRate,
  cacheHitRateText,
  cacheHitRestore,
  cacheHitSeries,
  type CacheHitSelection,
} from '../src/features/cache/cache-hit-trends.ts';

const hour = (data: Partial<CacheHour> = {}): CacheHour => {
  const tokens = { matched: data.matched ?? 0, unpriced: data.unpriced ?? 0, pending: data.pending ?? 0,
    unknown: data.unknown ?? 0, notApplicable: data.notApplicable ?? 0, unreported: data.unreported ?? 0,
    input: data.input ?? 0, cacheRead: data.cacheRead ?? 0, cacheCreation: data.cacheCreation ?? 0, output: data.output ?? 0, savingsRows: data.savingsRows ?? 0 };
  return { ...sumCache([]), day: '2026-12-27', hour: 8, siteId: 1, accountId: 2, keyId: 3, tokenId: 4,
    siteName: 'North', accountName: 'Team A', keyName: 'customer-a', tokenName: 'key', model: 'm-1',
    ...data, ...tokens, prompt: tokens.input + tokens.cacheRead + tokens.cacheCreation,
  };
};
const site: CacheHitSelection = { site: { dim: 'site', value: 1, label: 'North' } };
const account: CacheHitSelection = { ...site, account: { dim: 'account', value: 2, label: 'Team A' } };
const rows = [
  hour({ matched: 1, input: 30, cacheRead: 50, cacheCreation: 20, output: 999 }),
  hour({ siteId: 2, siteName: 'South', matched: 1, input: 20, cacheRead: 80 }),
  hour({ accountId: 5, accountName: 'Team C', keyId: 7, keyName: 'c-custom', matched: 1, input: 25, cacheRead: 75 }),
  hour({ hour: 10, matched: 1, input: 40, cacheRead: 60 }),
  hour({ hour: 10, keyId: 4, keyName: 'customer-b', matched: 1, input: 10, cacheRead: 90, unpriced: 1 }),
];

test('FR-UI-047 site series contain only distinct versions of the same site', () => {
  const model = cacheHitModel(rows, {}, ['2026-12-27'], 'active', 'en-US');
  assert.equal(model.dimension, 'site');
  assert.deepEqual(model.series.map((part) => part.value), [1, 2]);
  assert.deepEqual(model.points.map((point) => point.display['1']), ['62.5%', '75%']);
  assert.deepEqual(model.points.map((point) => point.display['2']), ['80%', '—']);
  const rateRows = cacheHitAt(rows, site);
  assert.equal(rateRows.length, 4);
  assert.equal(cacheHitRate(rateRows), 68.75); // Output excluded; pooled tokens, not an average of rates.
  assert.equal(cacheHitRate([hour({ matched: 1, input: 5 })]), 0); // A true zero is distinct from unknown.
  assert.equal(cacheHitRate([hour({ matched: 1 })]), null); // Zero prompt tokens: unknown, not a zero hit rate.
  assert.equal(cacheHitRate([{ ...hour({}), prompt: 5 }]), null); // No reconciled row: unknown even if prompt was reported.
});

test('FR-UI-047 account drill shows only that account\'s distribution keys, not another site with the same ID', () => {
  const model = cacheHitModel(rows, site, ['2026-12-27'], 'active', 'en-US');
  assert.equal(model.dimension, 'account');
  assert.deepEqual(model.series.map((part) => part.value), [2, 5]);
  assert.equal(model.points[0].display['2'], '50%');
  assert.equal(model.points[0].display['5'], '75%');
  const keys = cacheHitModel(rows, account, ['2026-12-27'], 'active', 'en-US');
  assert.equal(keys.dimension, 'key');
  assert.deepEqual(keys.series.map((part) => part.value), [3, 4]);
  assert.equal(keys.points[1].display['4'], '90%');
  assert.equal(keys.points[0].display['4'], '—');
  assert.equal(keys.points[1].display['3'], '60%');
});

test('FR-UI-047 key drill shows value only for models with samples, against the whole key denominator', () => {
  const model = cacheHitModel(rows, account, ['2026-12-27'], 'active', 'en-US');
  assert.equal(model.dimension, 'key');
  assert.equal(model.points[1].display['3'], '60%');
  assert.equal(model.points[0].display['3'], '50%');
  assert.deepEqual(model.points[1], { label: '12-27 10:00', values: { '3': 60, '4': 90 }, display: { '3': '60%', '4': '90%' }, gapBefore: true });
  const scoped = rows.map((row) => row.keyId === 3 ? { ...row, model: row.hour === 8 ? 'm-1' : 'm-2' } : row);
  const onKey = { ...account, key: { dim: 'key', value: 3, label: 'customer-a' } as const };
  const models = cacheHitModel(scoped, onKey, ['2026-12-27'], 'active', 'zh-CN');
  assert.equal(models.dimension, 'model');
  assert.deepEqual(models.points.map((point) => point.display['"m-1"']), ['50%', '—']);
  assert.deepEqual(models.points.map((point) => point.display['"m-2"']), ['—', '60%']);
  const dayModels = cacheHitModel(scoped, onKey, ['2026-12-27'], 'daily', 'en-US');
  assert.deepEqual(dayModels.points[0].display, { '"m-1"': '50%', '"m-2"': '60%' });
  assert.deepEqual(dayModels.lines.slice(0, 2).map((line) => line.summary), ['50%', '60%']);
});

test('FR-UI-047 absent metrics, unversioned IDs and unknown keys stay unknown or are excluded', () => {
  const scoped = [
    hour({ matched: 1, input: 20, cacheRead: 80, model: 'm-unknown-price' }),
  ];
  const onKey = { ...account, key: { dim: 'key', value: 3, label: 'customer-a' } as const };
  const model = cacheHitModel(scoped, onKey, ['2026-12-27'], 'active', 'en-US');
  assert.equal(model.lines.length, 1);
  assert.deepEqual(model.points[0].display, { '"m-unknown-price"': '80%' });
  const orphan = cacheHitModel([...scoped, hour({ siteId: 0, accountId: 0, keyId: 0, input: 100, cacheRead: 0 })], onKey, ['2026-12-27'], 'active', 'en-US');
  assert.equal(orphan.points[0].display['"m-unknown-price"'], '80%');
  assert.equal(orphan.points[0].values['"m-unknown-price"'], 80);
  assert.deepEqual(cacheHitRestore(rows, { ...site, account: { dim: 'account', value: 99, label: 'Missing' }, key: { dim: 'key', value: 7, label: 'c-custom' } }), site);
  assert.deepEqual(cacheHitRestore(rows, { ...account, key: { dim: 'key', value: 7, label: 'Wrong' } }), account);
  const noData = cacheHitModel(rows, {}, ['2026-12-27'], 'active', 'en-US');
  const emptyKey = cacheHitModel(rows, { ...account, key: { dim: 'key', value: 7, label: 'other' } }, ['2026-12-27'], 'active', 'en-US');
  assert.equal(noData.dimension, 'site');
  assert.equal(emptyKey.selection.key, undefined); // An orphan key restores to its valid parent.
  assert.equal(emptyKey.dimension, 'key');
  assert.equal(emptyKey.scoped.length, 3);
});

test('FR-UI-047 day and actual hour buckets preserve line identity and flat display precision', () => {
  const bucket = (data: Partial<CacheHour>) => hour({ matched: 1, input: 1, cacheRead: 9996, ...data });
  const data = [bucket({}), bucket({ hour: 9, keyId: 4 }), bucket({ hour: 10, keyId: 4 }), bucket({ day: '2026-12-28', keyId: 4 })];
  assert.deepEqual(cacheHitAxis(['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'], data, 'active').map((b) => b.key),
    ['2026-12-27T08', '2026-12-27T09', '2026-12-27T10', '2026-12-28T08']);
  const continuous = cacheHitAxis(['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'], data, 'continuous');
  assert.equal(continuous.length, 25);
  assert.equal(continuous[0].key, '2026-12-27T08');
  assert.equal(continuous.at(-1)?.key, '2026-12-28T08');
  assert.equal(cacheHitAxis(['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'], data, 'daily').length, 4);
  assert.deepEqual(cacheHitSeries(data, 'key').map((item) => item.value), [3, 4]);
  const daily = cacheHitModel(data, account, ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'], 'daily', 'en-US');
  assert.deepEqual(daily.points.map((point) => point.values['3']), [null, null, 99.98, null]);
  assert.deepEqual(daily.points.map((point) => point.display['3']), ['—', '—', '99.98%', '—']);
  assert.deepEqual(daily.points.map((point) => point.gapBefore), [false, false, false, false]);
  assert.equal(cacheHitModel(data, account, ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'], 'continuous', 'en-US').points.length, 25);
  assert.equal(cacheHitColor(1), cacheHitColor(1));
  assert.notEqual(cacheHitColor(1), cacheHitColor(2));
  const page = cacheHitColor(18);
  assert.equal(page.includes('var(--mh-'), true);
});

test('FR-UI-047 history and separate granularities share the selected row and never mutate source data', () => {
  const input = structuredClone(rows);
  const hourly = cacheHitModel(input, site, ['2026-12-27'], 'active', 'en-US');
  const daily = cacheHitModel(input, site, ['2026-12-27'], 'daily', 'en-US');
  assert.equal(hourly.points[0].display['1'], daily.points[0].display['1']);
  assert.equal(hourly.points[0].values['1'], daily.points[0].values['1']);
  assert.deepEqual(input, rows);
  const timeKeys = new Set(hourly.points.map((p) => p.label));
  for (const point of hourly.points) assert.equal(timeKeys.has(point.label), true);
  assert.equal(hourly.points[0].label, '12-27 08:00');
  assert.equal(daily.points.length, 1);
  assert.equal(daily.dimension, 'account');
  assert.equal(cacheHitRateText([], 'en-US'), '—');
});

test('FR-UI-047 integration keeps URL-driven filters, billing-only data, and no extra dependency', () => {
  const page = readFileSync(new URL('../src/features/cache/CachePage.tsx', import.meta.url), 'utf8');
  const legacy = readFileSync(new URL('../src/features/cache/CacheLegacy.tsx', import.meta.url), 'utf8');
  const component = readFileSync(new URL('../src/features/cache/CacheHitTrends.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/features/cache/CacheHitTrends.css', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
  assert.ok(page.includes('includeHours: true') && page.includes('<CacheCharts'));
  assert.ok(page.includes('CacheLegacy') && page.includes('resolveStudioLevels'));
  assert.ok(legacy.includes('<CacheHitTrends') && legacy.includes('includeHours: true'));
  assert.ok(legacy.indexOf('<CacheHitTrends') < legacy.indexOf('<CacheCharts'));
  assert.ok(legacy.includes('controller.setMany(Object.fromEntries(cacheHitLevels'));
  assert.ok(component.includes("type=\"button\" className=\"mh-hit-item\"") && component.includes('onInspect'));
  assert.ok(component.includes('aria-pressed={isVisible && keys.includes(key)}') && component.includes('t(\'hit.noRows\')'));
  assert.ok(css.includes('.mh-hit-plot svg') && css.includes('@container (max-width: 620px)'));
  assert.ok(!Object.keys(pkg.dependencies).some((name) => /chart|graph|recharts|echarts|d3/i.test(name)));
});

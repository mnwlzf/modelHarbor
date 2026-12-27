import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTE_KITS } from '../src/app/ui-kit.ts';
import { FLUSH_ROUTES, isFlushRoute } from '../src/app/page-layout.ts';
import {
  buildPlatformOptions,
  buildProviderPlatformOptions,
  clampKeyPage,
  filterKeyRows,
  flattenKeySources,
  hasActiveKeyFilters,
  isKeyAvailable,
  keyAvailability,
  keyPageCount,
  keyPageRange,
  KEY_PAGE_SIZE,
  nextRateSort,
  nextKeyPageAfterChange,
  normalizeKeyRateSource,
  orderToRateSort,
  parseRateSort,
  PROVIDER_PLATFORM_LABELS,
  providerPlatformLabel,
  rateSortToOrder,
  sortKeyRowsByRate,
} from '../src/features/upstream/upstream-key-list.ts';
import type { KeyRateSort, UpstreamKeyRow } from '../src/features/upstream/upstream-key-list.ts';
import type { KeySources } from '../src/api/types.ts';

// FR-UI-046: the upstream key overview (/upstream/keys) is a read-only, fully
// client-side list over GET /key-sources. Pure derivations are covered below,
// then the page/route/nav/i18n/style contract is pinned statically.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function dictionary(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function leafKeys(value: any, prefix = '', out: string[] = []): string[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      leafKeys(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.push(prefix);
  }
  return out;
}

function leafValue(value: any, path: string): any {
  return path.split('.').reduce((current, part) => (current == null ? undefined : current[part]), value);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function ids(rows: readonly UpstreamKeyRow[]): number[] {
  return rows.map((row) => row.keyId);
}

function row(overrides: Partial<UpstreamKeyRow> & { keyId: number }): UpstreamKeyRow {
  return {
    keyId: overrides.keyId,
    keyName: `key-${overrides.keyId}`,
    keyEnabled: true,
    accountId: 1,
    accountName: 'acct',
    accountEnabled: true,
    siteId: 1,
    siteName: 'site',
    siteEnabled: true,
    platform: 'sub2api',
    providerPlatform: '',
    modelCount: 0,
    rate: null,
    rateSource: 'unknown',
    ...overrides,
  };
}

// Three sites / five accounts / eight keys:
//   site 3 new-api  (enabled)  -> acct 30 (on)  -> 300 (0.8 snapshot), 301 (1.2 manual)
//                               -> acct 31 (off) -> 310 (0.5 log)
//   site 1 sub2api  (enabled)  -> acct 10 (on)  -> 100 (0 log), 101 (1.2 effective), 102 (null)
//                               -> acct 11 (on)  -> 110 (0.9 snapshot, key disabled)
//   site 2 sub2api  (disabled) -> acct 20 (on)  -> 200 (0.6 effective)
// Traversal order deliberately differs from the default site -> account -> key order.
function makeSources(): KeySources {
  return {
    sites: [
      {
        id: 3,
        name: 'Beta Site',
        platform: 'new-api',
        enabled: true,
        accounts: [
          {
            id: 30,
            name: 'beta-ops',
            enabled: true,
            tokens: [
              {
                id: 300,
                name: 'beta-primary',
                enabled: true,
                hasKey: true,
                modelCount: 4,
                windowRate: 0.8,
                windowRateSource: 'snapshot',
                providerPlatform: 'deepseek',
              },
              {
                id: 301,
                name: 'beta-standby',
                enabled: true,
                hasKey: true,
                modelCount: 2,
                windowRate: 1.2,
                windowRateSource: 'manual',
                providerPlatform: 'kimi',
              },
            ],
          },
          {
            id: 31,
            name: 'beta-paused',
            enabled: false,
            tokens: [
              {
                id: 310,
                name: 'beta-locked',
                enabled: true,
                hasKey: true,
                modelCount: 0,
                windowRate: 0.5,
                windowRateSource: 'log',
                providerPlatform: 'anthropic',
              },
            ],
          },
        ],
      },
      {
        id: 1,
        name: 'Alpha Site',
        platform: 'sub2api',
        enabled: true,
        accounts: [
          {
            id: 10,
            name: 'alpha-main',
            enabled: true,
            tokens: [
              {
                id: 100,
                name: 'alpha-zero',
                enabled: true,
                hasKey: true,
                modelCount: 1,
                windowRate: 0,
                windowRateSource: 'log',
                providerPlatform: 'openai',
              },
              {
                id: 101,
                name: 'alpha-shared',
                enabled: true,
                hasKey: true,
                modelCount: 7,
                windowRate: 1.2,
                windowRateSource: 'effective',
                providerPlatform: 'openai',
              },
              {
                id: 102,
                name: 'alpha-unknown',
                enabled: true,
                hasKey: true,
                modelCount: 0,
                windowRate: null,
                windowRateSource: 'unknown',
                providerPlatform: '   ',
              },
            ],
          },
          {
            id: 11,
            name: 'alpha-off',
            enabled: true,
            tokens: [
              {
                id: 110,
                name: 'alpha-retired',
                enabled: false,
                hasKey: true,
                modelCount: 3,
                windowRate: 0.9,
                windowRateSource: 'snapshot',
                providerPlatform: 'minimax',
              },
            ],
          },
        ],
      },
      {
        id: 2,
        name: 'Gamma Site',
        platform: 'sub2api',
        enabled: false,
        accounts: [
          {
            id: 20,
            name: 'gamma-main',
            enabled: true,
            tokens: [
              {
                id: 200,
                name: 'gamma-main-key',
                enabled: true,
                hasKey: true,
                modelCount: 5,
                windowRate: 0.6,
                windowRateSource: 'effective',
                providerPlatform: 'gemini',
              },
            ],
          },
        ],
      },
    ],
  };
}

function frozenRows(): UpstreamKeyRow[] {
  return flattenKeySources(deepFreeze(makeSources()));
}

test('flattenKeySources walks every site, account and key and keeps unknown rates null', () => {
  const sources = deepFreeze(makeSources());
  const before = JSON.stringify(sources);
  const rows = flattenKeySources(sources);

  assert.equal(rows.length, 8);
  // Traversal order is preserved; the page sorts explicitly.
  assert.deepEqual(ids(rows), [300, 301, 310, 100, 101, 102, 110, 200]);
  // The flatten itself never mutates the snapshot.
  assert.equal(JSON.stringify(sources), before);

  const zero = rows.find((item) => item.keyId === 100)!;
  assert.equal(zero.rate, 0, 'a real zero rate stays 0, not unknown');
  assert.equal(zero.rateSource, 'log');

  const unknown = rows.find((item) => item.keyId === 102)!;
  assert.equal(unknown.rate, null, 'null rate stays null and never becomes 0');
  assert.equal(unknown.rateSource, 'unknown');

  const paused = rows.find((item) => item.keyId === 310)!;
  assert.equal(paused.siteId, 3);
  assert.equal(paused.accountId, 31);
  assert.equal(paused.siteEnabled, true);
  assert.equal(paused.accountEnabled, false);
  assert.equal(paused.keyEnabled, true);
  assert.equal(paused.modelCount, 0, 'a real zero model count stays 0');
  assert.equal(paused.rate, 0.5);
  assert.equal(paused.rateSource, 'log');

  // The row is a display projection: the snapshot's hasKey flag and any other
  // credential-shaped field are not carried into the page model.
  assert.deepEqual(Object.keys(rows[0]).sort(), [
    'accountEnabled',
    'accountId',
    'accountName',
    'keyEnabled',
    'keyId',
    'keyName',
    'modelCount',
    'platform',
    'providerPlatform',
    'rate',
    'rateSource',
    'siteEnabled',
    'siteId',
    'siteName',
  ]);
  assert.equal('hasKey' in rows[0], false);
  assert.equal(rows.find((item) => item.keyId === 300)!.providerPlatform, 'deepseek');
  assert.equal(rows.find((item) => item.keyId === 102)!.providerPlatform, '', 'blank provider platform is unknown');
  assert.equal(rows.find((item) => item.keyId === 200)!.platform, 'sub2api', 'site access platform is kept');
});

test('flattenKeySources tolerates empty trees and turns non-finite or unknown rates into null/unknown', () => {
  assert.deepEqual(flattenKeySources(null), []);
  assert.deepEqual(flattenKeySources(undefined), []);
  assert.deepEqual(flattenKeySources({ sites: [] }), []);

  const ragged = {
    sites: [
      {
        id: 1,
        name: '  Ragged Site  ',
        platform: ' new-api ',
        enabled: true,
        accounts: [
          { id: 2, name: 'acct', enabled: true, tokens: [] },
          { id: 3, name: 'no-tokens', enabled: false },
        ],
      },
    ],
  } as unknown as KeySources;
  assert.deepEqual(flattenKeySources(ragged), []);

  const edge = {
    sites: [
      {
        id: 1,
        name: ' Edge ',
        platform: ' sub2api ',
        enabled: true,
        accounts: [
          {
            id: 2,
            name: ' acct ',
            enabled: true,
            tokens: [
              { id: 10, name: ' nan ', enabled: true, hasKey: false, modelCount: 2, windowRate: Number.NaN, windowRateSource: 'log' },
              { id: 11, name: 'inf', enabled: true, hasKey: false, modelCount: 0, windowRate: Number.POSITIVE_INFINITY, windowRateSource: 'manual' },
              { id: 12, name: 'neg-inf', enabled: false, hasKey: false, modelCount: 1, windowRate: Number.NEGATIVE_INFINITY, windowRateSource: 'snapshot' },
              { id: 13, name: 'bogus-source', enabled: true, hasKey: false, modelCount: 1, windowRate: 0.75, windowRateSource: 'mystery', providerPlatform: '  openai  ' },
              { id: 14, name: 'empty-source', enabled: true, hasKey: false, modelCount: 1, windowRate: 0.5, windowRateSource: '' },
            ],
          },
        ],
      },
    ],
  } as unknown as KeySources;
  const rows = flattenKeySources(edge);
  assert.equal(rows.length, 5);
  for (const unknownId of [10, 11, 12]) {
    const item = rows.find((entry) => entry.keyId === unknownId)!;
    assert.equal(item.rate, null, `non-finite rate ${unknownId} must be null`);
    assert.equal(item.rateSource, 'unknown', `non-finite rate ${unknownId} must have unknown source`);
  }
  assert.equal(rows.find((item) => item.keyId === 13)!.rate, 0.75, 'a finite rate survives an unrecognised source');
  assert.equal(rows.find((item) => item.keyId === 13)!.rateSource, 'unknown');
  assert.equal(rows.find((item) => item.keyId === 14)!.rateSource, 'unknown');
  assert.equal(rows[0].siteName, 'Edge', 'display names are trimmed');
  assert.equal(rows[0].accountName, 'acct');
  assert.equal(rows[0].platform, 'sub2api');
  assert.equal(rows.find((item) => item.keyId === 13)!.providerPlatform, 'openai', 'provider platform is trimmed');
  assert.equal(rows.find((item) => item.keyId === 14)!.providerPlatform, '', 'older payloads without the field stay unknown');
  assert.equal(rows.find((item) => item.keyId === 10)!.providerPlatform, '');
  assert.equal(rows[0].keyName, 'nan');

  assert.equal(normalizeKeyRateSource(' LOG '), 'log');
  assert.equal(normalizeKeyRateSource('manual'), 'manual');
  assert.equal(normalizeKeyRateSource('snapshot'), 'snapshot');
  assert.equal(normalizeKeyRateSource('effective'), 'effective');
  assert.equal(normalizeKeyRateSource(''), 'unknown');
  assert.equal(normalizeKeyRateSource('mystery'), 'unknown');
  assert.equal(normalizeKeyRateSource(null), 'unknown');
});

test('buildPlatformOptions dedupes present platforms, drops blanks and sorts ascending', () => {
  const rows = frozenRows();
  assert.deepEqual(buildPlatformOptions(rows), ['new-api', 'sub2api']);
  assert.deepEqual(
    buildPlatformOptions([
      row({ keyId: 1, platform: 'sub2api' }),
      row({ keyId: 2, platform: 'new-api' }),
      row({ keyId: 3, platform: 'sub2api' }),
      row({ keyId: 4, platform: '  ' }),
      row({ keyId: 5, platform: 'anthropic-like' }),
    ]),
    ['anthropic-like', 'new-api', 'sub2api'],
  );
  assert.deepEqual(buildPlatformOptions([]), []);
});

test('provider platform labels cover the Sub2API group platforms and pass unknown ids through raw', () => {
  // D:\code\sub2api backend/internal/domain/platforms.go (display order + names)
  // plus composite. Brands are not translated; the raw id stays the filter value.
  assert.deepEqual(Object.entries(PROVIDER_PLATFORM_LABELS), [
    ['anthropic', 'Anthropic'],
    ['openai', 'OpenAI'],
    ['openai_bps', 'OpenAI BPS'],
    ['gemini', 'Gemini'],
    ['antigravity', 'Antigravity'],
    ['grok', 'Grok'],
    ['kimi', 'Kimi'],
    ['zhipu', 'Zhipu GLM'],
    ['deepseek', 'DeepSeek'],
    ['minimax', 'MiniMax'],
    ['opencode_go', 'OpenCode'],
    ['typesafe', 'TypeSafe / Jev'],
    ['command_code', 'Command Code'],
    ['cline', 'Cline'],
    ['composite', 'Composite'],
  ]);
  for (const [id, label] of Object.entries(PROVIDER_PLATFORM_LABELS)) {
    assert.equal(providerPlatformLabel(id), label);
    assert.equal(providerPlatformLabel(`  ${id}  `), label, `${id} is trimmed`);
  }
  assert.equal(providerPlatformLabel('openai'), 'OpenAI');
  assert.equal(providerPlatformLabel('deepseek'), 'DeepSeek');
  assert.equal(providerPlatformLabel('kimi'), 'Kimi');
  assert.equal(providerPlatformLabel('gemini'), 'Gemini');
  assert.equal(providerPlatformLabel('minimax'), 'MiniMax');
  assert.equal(providerPlatformLabel('acme_router'), 'acme_router', 'a future platform id is shown raw');
  assert.equal(providerPlatformLabel('  acme_router  '), 'acme_router');
  assert.equal(providerPlatformLabel(''), '');
  assert.equal(providerPlatformLabel('   '), '');
  assert.equal(providerPlatformLabel(null), '');
  assert.equal(providerPlatformLabel(undefined), '');
});

test('buildProviderPlatformOptions lists only present providers, in Sub2API display order, unknown ids last', () => {
  const rows = frozenRows();
  assert.deepEqual(buildProviderPlatformOptions(rows), [
    'anthropic',
    'openai',
    'gemini',
    'kimi',
    'deepseek',
    'minimax',
  ]);
  assert.deepEqual(
    buildProviderPlatformOptions([
      row({ keyId: 1, providerPlatform: 'zeta' }),
      row({ keyId: 2, providerPlatform: 'minimax' }),
      row({ keyId: 3, providerPlatform: 'openai' }),
      row({ keyId: 4, providerPlatform: '  ' }),
      row({ keyId: 5, providerPlatform: 'acme_router' }),
      row({ keyId: 6, providerPlatform: ' openai ' }),
      row({ keyId: 7, providerPlatform: 'composite' }),
      row({ keyId: 8, providerPlatform: 'Alpha_Vendor' }),
    ]),
    ['openai', 'minimax', 'composite', 'acme_router', 'Alpha_Vendor', 'zeta'],
  );
  assert.deepEqual(buildProviderPlatformOptions([]), []);
  assert.deepEqual(buildProviderPlatformOptions([row({ keyId: 1, providerPlatform: '' })]), []);
});

test('filterKeyRows matches names, numeric IDs and platform case-insensitively with trimmed input', () => {
  const rows = frozenRows();
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'ALPHA' })), [100, 101, 102, 110]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'gamma' })), [200]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'BETA-PRIMARY' })), [300]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: '  beta-primary  ' })), [300], 'keyword is trimmed');
  // Key ID, account ID, site ID and platform all participate in the keyword.
  assert.deepEqual(ids(filterKeyRows(rows, { q: '300' })), [300]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: '30' })), [300, 301]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'sub2api' })), [100, 101, 102, 110, 200]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'new-api' })), [300, 301, 310]);
  // The AI provider platform participates through both its raw id and its display label.
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'openai' })), [100, 101]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'DeepSeek' })), [300]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'minimax' })), [110]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'KIMI' })), [301]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'gemini' })), [200]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'anthropic' })), [310]);
  assert.deepEqual(ids(filterKeyRows(rows, { q: 'no-such-key' })), []);
  assert.deepEqual(ids(filterKeyRows(rows, { q: '   ' })), ids(rows), 'whitespace-only keyword does not filter');
  assert.deepEqual(ids(filterKeyRows(rows, { q: '' })), ids(rows));
});

test('filterKeyRows applies platform and keyword together and never mutates its input', () => {
  const rows = frozenRows();
  const before = ids(rows);

  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'sub2api' })), [100, 101, 102, 110, 200]);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'new-api' })), [300, 301, 310]);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'sub2api', q: 'unknown' })), [102]);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'new-api', q: 'unknown' })), []);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'sub2api', q: 'gamma' })), [200]);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: '  ' })), ids(rows), 'blank platform clears the filter');
  assert.deepEqual(ids(filterKeyRows(rows, { platform: null, q: null })), ids(rows));
  assert.deepEqual(ids(rows), before, 'filtering leaves the source rows untouched');

  const copy = filterKeyRows(rows, {});
  assert.notEqual(copy, rows, 'no-filter result is still a fresh array');
  assert.deepEqual(ids(copy), before);
  const filtered = filterKeyRows(rows, { platform: 'new-api' });
  assert.notEqual(filtered, rows);

  assert.equal(hasActiveKeyFilters({}), false);
  assert.equal(hasActiveKeyFilters({ q: '', platform: null }), false);
  assert.equal(hasActiveKeyFilters({ q: '   ', platform: '  ' }), false);
  assert.equal(hasActiveKeyFilters({ q: ' alpha ' }), true);
  assert.equal(hasActiveKeyFilters({ platform: 'sub2api' }), true);
  assert.equal(hasActiveKeyFilters({ providerPlatform: 'openai' }), true);
  assert.equal(hasActiveKeyFilters({ providerPlatform: '   ' }), false);
});

test('filterKeyRows filters by AI provider platform, alone and combined with access platform and keyword', () => {
  const rows = frozenRows();
  const before = ids(rows);

  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'openai' })), [100, 101]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'anthropic' })), [310]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'gemini' })), [200]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'kimi' })), [301]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'deepseek' })), [300]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'minimax' })), [110]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'composite' })), []);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: '  ' })), ids(rows), 'blank provider clears the filter');
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: null })), ids(rows));

  // Unknown provider rows (102) never match a named provider filter and are not
  // guessed from the model name, key name or site access platform.
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'unknown' })), []);
  assert.equal(ids(filterKeyRows(rows, { providerPlatform: 'openai' })).includes(102), false);

  // Every active condition must hold (intersection, not union).
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'sub2api', providerPlatform: 'openai' })), [100, 101]);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'new-api', providerPlatform: 'deepseek' })), [300]);
  assert.deepEqual(ids(filterKeyRows(rows, { platform: 'sub2api', providerPlatform: 'deepseek' })), []);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'kimi', q: 'beta' })), [301]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'openai', q: '101' })), [101]);
  assert.deepEqual(ids(filterKeyRows(rows, { providerPlatform: 'openai', q: 'gamma' })), []);
  assert.deepEqual(
    ids(filterKeyRows(rows, { platform: 'sub2api', providerPlatform: 'openai', q: 'alpha' })),
    [100, 101],
  );

  // Filtering never reorders or mutates the source rows.
  assert.deepEqual(ids(rows), before);
  const filtered = filterKeyRows(rows, { providerPlatform: 'gemini' });
  assert.notEqual(filtered, rows);
  assert.deepEqual(ids(sortKeyRowsByRate(filtered, 'desc')), [200]);
  assert.deepEqual(
    ids(sortKeyRowsByRate(filterKeyRows(rows, { providerPlatform: 'openai' }), 'desc')),
    [101, 100],
  );
});

test('sortKeyRowsByRate keeps unknown rates last in both directions and keeps the default order for ties', () => {
  const rows = frozenRows();
  const before = ids(rows);

  assert.deepEqual(ids(sortKeyRowsByRate(rows, null)), [100, 101, 102, 110, 200, 300, 301, 310]);
  assert.deepEqual(ids(sortKeyRowsByRate(rows, 'asc')), [100, 310, 200, 300, 110, 101, 301, 102]);
  assert.deepEqual(ids(sortKeyRowsByRate(rows, 'desc')), [101, 301, 110, 300, 200, 310, 100, 102]);

  for (const sort of ['asc', 'desc'] as const) {
    const ordered = sortKeyRowsByRate(rows, sort);
    const last = ordered[ordered.length - 1];
    assert.equal(last.keyId, 102);
    assert.equal(last.rate, null, 'the unknown row is last');
  }

  // Equal rates fall back to site -> account -> key ID, both directions.
  for (const sort of ['asc', 'desc'] as const) {
    const tied = sortKeyRowsByRate(rows, sort).filter((item) => item.rate === 1.2);
    assert.deepEqual(ids(tied), [101, 301], `1.2 tie order for ${sort}`);
  }

  // A real zero is known: it sorts before positive rates ascending and after
  // them descending, but never after the unknown row.
  const asc = ids(sortKeyRowsByRate(rows, 'asc'));
  const desc = ids(sortKeyRowsByRate(rows, 'desc'));
  assert.ok(asc.indexOf(100) < asc.indexOf(300));
  assert.ok(desc.indexOf(100) > desc.indexOf(300));
  assert.ok(asc.indexOf(100) < asc.indexOf(102));
  assert.ok(desc.indexOf(100) < desc.indexOf(102));
  assert.equal(rows.find((item) => item.keyId === 100)!.rate, 0);

  assert.deepEqual(ids(rows), before, 'sorting never reorders the input array');
  const ascRows = sortKeyRowsByRate(rows, 'asc');
  assert.notEqual(ascRows, rows, 'sort returns a fresh array');
});

test('sortKeyRowsByRate treats NaN and Infinity as unknown, is order-independent and never mutates', () => {
  const rows = deepFreeze([
    row({ keyId: 1, siteId: 4, rate: 1.5, rateSource: 'snapshot' }),
    row({ keyId: 2, siteId: 3, rate: Number.NaN, rateSource: 'snapshot' }),
    row({ keyId: 3, siteId: 1, rate: null }),
    row({ keyId: 4, siteId: 2, rate: Number.POSITIVE_INFINITY, rateSource: 'effective' }),
    row({ keyId: 5, siteId: 1, rate: 0, rateSource: 'log' }),
  ]);
  // Unknown rows (site 1 key 3, site 2 key 4, site 3 key 2) stay last in default order.
  assert.deepEqual(ids(sortKeyRowsByRate(rows, 'asc')), [5, 1, 3, 4, 2]);
  assert.deepEqual(ids(sortKeyRowsByRate(rows, 'desc')), [1, 5, 3, 4, 2]);
  assert.deepEqual(ids(sortKeyRowsByRate(rows, null)), [3, 5, 4, 2, 1]);

  // Shuffling the input yields the same deterministic order.
  const shuffled = [rows[3], rows[0], rows[4], rows[1], rows[2]];
  assert.deepEqual(ids(sortKeyRowsByRate(shuffled, 'asc')), [5, 1, 3, 4, 2]);
  assert.deepEqual(ids(sortKeyRowsByRate(shuffled, 'desc')), [1, 5, 3, 4, 2]);
  assert.deepEqual(ids(shuffled), [4, 1, 5, 2, 3], 'the shuffled input is not mutated either');
});

test('the rate sort runs on the filtered list and keeps working across filters', () => {
  const rows = frozenRows();
  const filtered = filterKeyRows(rows, { platform: 'sub2api' });
  assert.deepEqual(ids(sortKeyRowsByRate(filtered, 'asc')), [100, 200, 110, 101, 102]);
  assert.deepEqual(ids(sortKeyRowsByRate(filtered, 'desc')), [101, 110, 200, 100, 102]);
  assert.deepEqual(ids(sortKeyRowsByRate(filterKeyRows(rows, { q: 'unknown' }), 'desc')), [102]);
  assert.deepEqual(
    ids(sortKeyRowsByRate(filterKeyRows(rows, { platform: 'new-api' }), 'desc')),
    [301, 300, 310],
  );
  assert.deepEqual(
    ids(sortKeyRowsByRate(filterKeyRows(rows, { providerPlatform: 'openai' }), 'asc')),
    [100, 101],
  );
  assert.deepEqual(
    ids(sortKeyRowsByRate(filterKeyRows(rows, { providerPlatform: 'openai' }), 'desc')),
    [101, 100],
  );
});

test('keyAvailability follows the site -> account -> key enable chain and is not health', () => {
  assert.deepEqual(keyAvailability({ siteEnabled: true, accountEnabled: true, keyEnabled: true }), {
    available: true,
    disabledLevels: [],
  });
  assert.deepEqual(keyAvailability({ siteEnabled: false, accountEnabled: true, keyEnabled: true }), {
    available: false,
    disabledLevels: ['site'],
  });
  assert.deepEqual(keyAvailability({ siteEnabled: true, accountEnabled: false, keyEnabled: true }), {
    available: false,
    disabledLevels: ['account'],
  });
  assert.deepEqual(keyAvailability({ siteEnabled: true, accountEnabled: true, keyEnabled: false }), {
    available: false,
    disabledLevels: ['key'],
  });
  assert.deepEqual(keyAvailability({ siteEnabled: false, accountEnabled: false, keyEnabled: false }), {
    available: false,
    disabledLevels: ['site', 'account', 'key'],
  });
  assert.equal(isKeyAvailable({ siteEnabled: true, accountEnabled: true, keyEnabled: true }), true);
  assert.equal(isKeyAvailable({ siteEnabled: false, accountEnabled: true, keyEnabled: true }), false);

  const rows = frozenRows();
  const byId = new Map(rows.map((item) => [item.keyId, item]));
  assert.deepEqual(keyAvailability(byId.get(310)!).disabledLevels, ['account']);
  assert.deepEqual(keyAvailability(byId.get(110)!).disabledLevels, ['key']);
  assert.deepEqual(keyAvailability(byId.get(200)!).disabledLevels, ['site']);
  assert.equal(rows.filter(isKeyAvailable).length, 5, 'only fully enabled keys count as available');
});

test('parseRateSort accepts only asc/desc and the controlled sorter walks default -> asc -> desc -> default', () => {
  assert.equal(parseRateSort('asc'), 'asc');
  assert.equal(parseRateSort('desc'), 'desc');
  assert.equal(parseRateSort(' ASC '), 'asc');
  assert.equal(parseRateSort('DESC'), 'desc');
  assert.equal(parseRateSort(''), null);
  assert.equal(parseRateSort('default'), null);
  assert.equal(parseRateSort('sideways'), null);
  assert.equal(parseRateSort('1'), null);
  assert.equal(parseRateSort(null), null);
  assert.equal(parseRateSort(undefined), null);

  assert.equal(rateSortToOrder('asc'), 'ascend');
  assert.equal(rateSortToOrder('desc'), 'descend');
  assert.equal(rateSortToOrder(null), null);
  assert.equal(rateSortToOrder(undefined), null);
  assert.equal(orderToRateSort('ascend'), 'asc');
  assert.equal(orderToRateSort('descend'), 'desc');
  assert.equal(orderToRateSort(undefined), null);
  assert.equal(orderToRateSort(null), null);
  assert.equal(orderToRateSort('none'), null);

  // Ant Design's nextSortDirection over ['ascend', 'descend', null], mapped
  // back through the page's pure helpers.
  const sortDirections = ['ascend', 'descend', null] as const;
  let current: KeyRateSort | null = null;
  for (const expected of ['asc', 'desc', null] as const) {
    const order = rateSortToOrder(current);
    const index = sortDirections.findIndex((item) => item === order);
    const nextOrder = index < 0 ? sortDirections[0] : sortDirections[(index + 1) % sortDirections.length];
    current = orderToRateSort(nextOrder);
    assert.equal(current, expected);
  }
  assert.equal(nextRateSort(null), 'asc');
  assert.equal(nextRateSort('asc'), 'desc');
  assert.equal(nextRateSort('desc'), null);
});

test('pagination helpers default to ten rows and clamp out-of-range local pages', () => {
  assert.equal(KEY_PAGE_SIZE, 10);
  assert.equal(keyPageCount(0), 1);
  assert.equal(keyPageCount(1), 1);
  assert.equal(keyPageCount(10), 1);
  assert.equal(keyPageCount(11), 2);
  assert.equal(keyPageCount(21), 3);

  assert.equal(clampKeyPage(0, 21), 1);
  assert.equal(clampKeyPage(-3, 21), 1);
  assert.equal(clampKeyPage(Number.NaN, 21), 1);
  assert.equal(clampKeyPage(1, 21), 1);
  assert.equal(clampKeyPage(2, 21), 2);
  assert.equal(clampKeyPage(9, 21), 3);
  assert.equal(clampKeyPage(2, 0), 1);

  assert.deepEqual(keyPageRange(3, 21), { page: 3, pageCount: 3, start: 21, end: 21, total: 21 });
  assert.deepEqual(keyPageRange(1, 25), { page: 1, pageCount: 3, start: 1, end: 10, total: 25 });
  assert.deepEqual(keyPageRange(99, 25), { page: 3, pageCount: 3, start: 21, end: 25, total: 25 });
  assert.deepEqual(keyPageRange(2, 0), { page: 1, pageCount: 1, start: 0, end: 0, total: 0 });
  assert.deepEqual(keyPageRange(1, 8), { page: 1, pageCount: 1, start: 1, end: 8, total: 8 });
});

test('a filter or sort change always resets to page 1, even when the new result still has several pages', () => {
  // Regression for the late-page filter case: page 5 -> a 12-row (2-page) result.
  // A clamp-only decision would land on page 2 and hide the first ten rows; the
  // reset must win. At the same time a pure data-size change still clamps.
  assert.equal(nextKeyPageAfterChange({ previousPage: 5, filterChanged: true, total: 12 }), 1);
  assert.equal(nextKeyPageAfterChange({ previousPage: 5, filterChanged: true, total: 16 }), 1);
  assert.equal(nextKeyPageAfterChange({ previousPage: 2, filterChanged: true, total: 0 }), 1);
  assert.equal(nextKeyPageAfterChange({ previousPage: 2, filterChanged: false, total: 16 }), 2);
  assert.equal(nextKeyPageAfterChange({ previousPage: 5, filterChanged: false, total: 12 }), 2);
  assert.equal(nextKeyPageAfterChange({ previousPage: 9, filterChanged: false, total: 21 }), 3);
  assert.equal(nextKeyPageAfterChange({ previousPage: 2, filterChanged: false, total: 0 }), 1);
  assert.equal(nextKeyPageAfterChange({ previousPage: 3, filterChanged: false, total: 21, pageSize: 5 }), 3);
  assert.equal(nextKeyPageAfterChange({ previousPage: 99, filterChanged: false, total: 21, pageSize: 5 }), 5);
  // The page wires the decision through one effect/ref rather than two competing
  // page writes; the old clamp-only effect must stay gone.
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  assert.ok(page.includes('const filterSignature = '));
  assert.ok(page.includes('const lastFilterSignature = useRef(filterSignature);'));
  assert.ok(page.includes('const filterChanged = lastFilterSignature.current !== filterSignature;'));
  assert.ok(page.includes('nextKeyPageAfterChange({'));
  assert.ok(page.includes('}, [filterSignature, orderedRows.length]);'));
  assert.equal(
    page.includes('if (pageRange.page !== page) setPage(pageRange.page);'),
    false,
    'the separate clamp effect must not overwrite the filter page reset',
  );
});

test('route, lazy chunk, ui-kit entry and flush layout are registered', () => {
  const routes = source('app/routes.ts');
  assert.ok(routes.includes("'/upstream/keys': () => import('@/features/upstream/UpstreamKeysPage')"));

  const app = source('app/App.tsx');
  assert.ok(app.includes("const UpstreamKeysPage = lazy(routeChunks['/upstream/keys']);"));
  assert.ok(app.includes('<Route path="/upstream/keys" element={<UpstreamKeysPage />} />'));

  const entries = ROUTE_KITS.filter((item) => item.route === '/upstream/keys');
  assert.equal(entries.length, 1, 'ui-kit registers /upstream/keys exactly once');
  assert.equal(entries[0].file, 'features/upstream/UpstreamKeysPage');
  assert.equal(entries[0].kit, 'antd');

  assert.ok(FLUSH_ROUTES.includes('/upstream/keys'), 'FLUSH_ROUTES must list /upstream/keys');
  assert.equal(isFlushRoute('/upstream/keys'), true);
  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes("location.pathname.startsWith('/upstream')"), 'shell keeps the upstream content gutter');
  assert.ok(shell.includes('mh-upstream-content'));
});

test('the upstream sidebar lists sites, accounts and then the key page with bilingual labels', () => {
  const shell = source('app/AppShell.tsx');
  const group = shell.indexOf("t('nav.group.upstream')");
  const sites = shell.indexOf("key: '/upstream/sites'");
  const accounts = shell.indexOf("key: '/upstream/accounts'");
  const keys = shell.indexOf("key: '/upstream/keys'");
  assert.ok(group > -1 && sites > group && accounts > sites && keys > accounts, '上游 group order');
  const nextGroup = shell.indexOf("t('nav.group.distribution')");
  assert.ok(keys < nextGroup, '/upstream/keys stays inside the upstream group');
  assert.ok(shell.includes("t('nav.upstreamKeys')"));
  assert.ok(shell.includes('<SafetyCertificateOutlined />'));
  assert.ok(shell.includes("'/upstream/keys': 'nav.upstreamKeys'"));

  assert.equal(dictionary('zh-CN', 'common').nav.upstreamKeys, '上游 Key');
  assert.equal(dictionary('en-US', 'common').nav.upstreamKeys, 'Upstream keys');
  assert.equal(typeof dictionary('zh-CN', 'common').nav.upstream, 'undefined');
});

test('the page reads only the cached key-sources query and exposes no write or credential surface', () => {
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  assert.ok(page.includes("queryKey: ['key-sources']"));
  assert.ok(page.includes('queryFn: api.keySources'));
  assert.equal((page.match(/useQuery\(/g) ?? []).length, 1, 'exactly one read query');
  assert.deepEqual([...page.matchAll(/api\.(\w+)/g)].map((match) => match[1]), ['keySources']);
  assert.equal(page.includes('useMutation'), false);
  assert.equal(page.includes('mutationFn'), false);
  assert.equal(page.includes('useQueries'), false);
  assert.equal(/<Switch\b/.test(page), false, 'status cells are read-only; no switches');
  assert.equal(/\bfetch\(/.test(page), false, 'no raw fetch; the cached query client owns network reads');
  assert.equal(page.includes('window.alert'), false);

  for (const token of ['hasKey', 'secret', 'Secret', 'credential', 'Credential', 'cipher', 'encrypt', 'decrypt', 'reveal', 'sk-', 'Bearer']) {
    assert.equal(page.includes(token), false, `page must not reference ${token}`);
  }
  // Refresh / retry only re-read the same endpoint.
  assert.equal((page.match(/\.refetch\(/g) ?? []).length, 2, 'refresh button and error retry refetch the query');

  const pure = source('features/upstream/upstream-key-list.ts');
  assert.match(pure, /import type \{ KeySources \} from '\.\.\/\.\.\/api\/types';/);
  assert.equal(pure.includes('api/endpoints'), false);
  assert.equal(pure.includes('hasKey'), false);

  for (const file of ['features/upstream/UpstreamKeysPage.tsx', 'features/upstream/upstream-key-list.ts']) {
    assert.equal(CJK.test(source(file)), false, `${file} hardcodes CJK`);
  }
});

test('the page renders the compact hero, four-cell strip, single panel and eight-column table', () => {
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  for (const token of [
    'mh-dp-page mh-us-page mh-uk-page',
    'mh-us-hero',
    'mh-us-hero-copy',
    'mh-us-eyebrow',
    'mh-us-title-row',
    'mh-us-count',
    'mh-us-lead',
    'mh-us-hero-actions',
    'mh-us-quiet-btn',
    '<UpstreamStatStrip items={stats} ariaLabel={t(\'summary.label\')} />',
    'mh-uk-panel',
    'mh-uk-toolbar',
    'mh-uk-search',
    'mh-uk-filter',
    'mh-uk-filter-label',
    'mh-uk-platform-select',
    'mh-uk-provider-select',
    'mh-uk-showcount',
    'mh-uk-table-wrap',
    'mh-uk-table',
    'mh-us-pager mh-uk-pager',
    'mh-us-platform-tag',
    'mh-uk-provider-tag',
    'providerPlatformLabel',
    'mh-dp-numeric',
    'mh-us-dash',
    'DASH',
    'formatRate',
    'formatNumber',
    '<Input',
    '<Select<string>',
    'allowClear',
    'prefix={<SearchOutlined />}',
    't(\'page.eyebrow\')',
    't(\'page.title\')',
    't(\'page.lead\')',
    't(\'page.count\'',
    't(\'page.availableCount\'',
    't(\'summary.total\')',
    't(\'summary.available\')',
    't(\'summary.rateKnown\')',
    't(\'summary.platforms\')',
    't(\'table.key\')',
    't(\'table.account\')',
    't(\'table.site\')',
    't(\'table.platform\')',
    't(\'table.providerPlatform\')',
    't(\'common:field.status\')',
    't(\'table.modelCount\')',
    't(\'table.rate\')',
    't(\'common:action.refresh\')',
    't(\'common:action.clearFilters\')',
    't(\'toolbar.searchLabel\')',
    't(\'toolbar.searchPlaceholder\')',
    't(\'toolbar.platformAria\')',
    't(\'toolbar.sitePlatformLabel\')',
    't(\'toolbar.allPlatforms\')',
    't(\'toolbar.providerPlatformLabel\')',
    't(\'toolbar.providerAria\')',
    't(\'toolbar.allProviders\')',
    't(\'toolbar.showCount\'',
    't(\'pager.label\')',
    't(\'pager.range\'',
  ]) {
    assert.ok(page.includes(token), `page missing ${token}`);
  }

  // Hero badges and the stat strip only show real numbers once the snapshot exists.
  assert.equal((page.match(/formatNumber\(rows\.length, locale\)/g) ?? []).length, 3);
  assert.ok(page.includes('statsReady ? formatNumber(rows.length, locale) : DASH'));
  assert.ok(page.includes('statsReady ? formatNumber(availableCount, locale) : DASH'));
  assert.ok(page.includes('statsReady ? formatNumber(knownRateCount, locale) : DASH'));
  assert.ok(page.includes('statsReady ? formatNumber(platformChoices.length, locale) : DASH'));
  // Summary cells use all rows, never the filtered set.
  assert.ok(page.includes('const availableCount = useMemo(() => rows.filter(isKeyAvailable).length, [rows]);'));
  assert.ok(page.includes('rows.filter((row) => row.rate !== null)'));
  assert.ok(page.includes('const platformChoices = useMemo(() => buildPlatformOptions(rows), [rows]);'));
  assert.ok(page.includes('const providerChoices = useMemo(() => buildProviderPlatformOptions(rows), [rows]);'));
  assert.equal((page.match(/<Select<string>/g) ?? []).length, 2, 'one select for each platform dimension');

  // Eight column header entries in the agreed order.
  const headerOrder = [
    "title: t('table.key')",
    "title: t('table.account')",
    "title: t('table.site')",
    "title: t('table.platform')",
    "title: t('table.providerPlatform')",
    "title: t('common:field.status')",
    "title: t('table.modelCount')",
    "title: t('table.rate')",
  ].map((token) => page.indexOf(token));
  assert.ok(headerOrder.every((index) => index > -1));
  assert.deepEqual([...headerOrder].sort((a, b) => a - b), headerOrder, 'column order');
});

test('the five states keep distinct copy, real retry/refresh and honest loading', () => {
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  for (const token of [
    "t('state.staleTitle')",
    "t('state.errorPlaceholder')",
    "t('empty.title')",
    "t('empty.description')",
    "t('empty.action')",
    "t('noMatch.title')",
    "t('noMatch.description')",
    "navigate('/upstream/accounts')",
    '<ErrorAlert',
    'onRetry={() => void keySourcesQuery.refetch()}',
    'keySourcesQuery.isError',
    'keySourcesQuery.isLoading',
    'keySourcesQuery.isFetching && statsReady',
    'keySourcesQuery.isFetching',
    '<Skeleton active paragraph={{ rows: 3 }} />',
    'statsReady ? t(\'state.staleTitle\') : undefined',
    'keySourcesQuery.isError && !statsReady',
    'rows.length === 0',
    'loading={keySourcesQuery.isFetching}',
    'onClick={() => void keySourcesQuery.refetch()}',
    'const tableEmpty = keySourcesQuery.isLoading ?',
  ]) {
    assert.ok(page.includes(token), `page missing state token ${token}`);
  }
  assert.ok(page.includes('image={Empty.PRESENTED_IMAGE_SIMPLE}'));
  // No fake zero: unknown/unloaded stat values are DASH.
  assert.equal(page.includes('formatNumber(rows.length, locale) : 0'), false);
});

test('the rate column is controlled, comparator-free and always sorts unknown rates last', () => {
  const page = stripComments(source('features/upstream/UpstreamKeysPage.tsx'));
  const sorterValues = [...page.matchAll(/\bsorter:\s*([^,\n}]+)/g)].map((match) => match[1].trim());
  assert.deepEqual(sorterValues, ['true'], 'the rate sorter is the boolean flag only, never an antd comparator');
  assert.ok(page.includes('sortOrder: rateSortToOrder(rateSort)'));
  assert.ok(page.includes("sortDirections: ['ascend', 'descend', null]"), 'default -> asc -> desc -> default');
  assert.ok(page.includes("showSorterTooltip: { title: t('table.rateSortHint') }"));
  assert.equal(page.includes('compare'), false);
  assert.equal(/sortDirections:\s*\[\s*'descend'/.test(page), false, 'ascending must be the first direction');

  // Controlled state comes from the URL and is written back through onChange.
  assert.ok(page.includes("const rateSort = parseRateSort(searchParams.get('rateSort'));"));
  assert.ok(page.includes('onChange={handleTableChange}'));
  assert.ok(page.includes('const nextSort = orderToRateSort(active?.order);'));
  assert.ok(page.includes('applyParams({ rateSort: nextSort })'));
  assert.ok(page.includes("if (value === null || value === '') next.delete(key)"));
  assert.ok(page.includes("rateSort: nextSort"));

  // Accessible state: explicit aria-sort, a described-by hint and the tooltip copy.
  assert.ok(page.includes("'aria-sort':"));
  assert.ok(page.includes("'ascending' as const"));
  assert.ok(page.includes("'descending' as const"));
  assert.ok(page.includes("'none' as const"));
  assert.ok(page.includes("'aria-describedby': RATE_SORT_HINT_ID"));
  assert.ok(page.includes("const RATE_SORT_HINT_ID = 'mh-uk-rate-sort-hint';"));
  assert.ok(page.includes('<span id={RATE_SORT_HINT_ID} className="mh-uk-sr-only">'));
  assert.ok(page.includes("t('aria.sortHint')"));

  // The pure function orders the filtered rows, and the page feeds that order
  // to the table (no antd comparator, no unsorted dataSource).
  assert.ok(page.includes('sortKeyRowsByRate(filteredRows, rateSort)'));
  assert.ok(
    page.indexOf(
      'filterKeyRows(rows, {\n        q: committedSearch,\n        platform: platformFilter,\n        providerPlatform: providerPlatformFilter,\n      })',
    ) < page.indexOf('sortKeyRowsByRate(filteredRows, rateSort)'),
  );
  assert.ok(page.includes('dataSource={pageRows}'));
  assert.equal(page.includes('dataSource={orderedRows}'), false);
  assert.ok(page.includes('const pageRows = orderedRows.slice('));
  assert.ok(page.includes('scroll={{ x: 1140, y: tableBodyHeight > 0 ? tableBodyHeight : undefined }}'));
  assert.ok(page.includes('new ResizeObserver(measure)'));
});

test('search, both platform filters and rate sort are URL state with a debounce, page reset and filter-preserving clear', () => {
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  assert.ok(page.includes("searchParams.get('q')"));
  assert.ok(page.includes("searchParams.get('platform')"));
  assert.ok(page.includes("searchParams.get('providerPlatform')"));
  assert.ok(page.includes("searchParams.get('rateSort')"));
  assert.ok(page.includes('const ALL_PLATFORMS = \'all\';'));
  assert.ok(page.includes('value={platformFilter ?? ALL_PLATFORMS}'));
  assert.ok(page.includes('onChange={(value) => applyParams({ platform: value === ALL_PLATFORMS ? null : value })}'));
  assert.ok(page.includes('value={providerPlatformFilter ?? ALL_PLATFORMS}'));
  assert.ok(page.includes('applyParams({ providerPlatform: value === ALL_PLATFORMS ? null : value })'));
  assert.ok(
    page.includes("rawProviderPlatform && rawProviderPlatform !== ALL_PLATFORMS ? rawProviderPlatform : null"),
    'URL value "all" is the same as no provider filter',
  );
  assert.ok(page.includes('if (searchDraft === \'\') next.delete(\'q\');'));
  assert.ok(page.includes('else next.set(\'q\', searchDraft);'));
  assert.ok(page.includes('}, 300);'), 'search is debounced by 300ms');
  assert.ok(page.includes('t(\'common:action.clearFilters\')'));
  assert.ok(page.includes('applyParams({ q: null, platform: null, providerPlatform: null })'));
  assert.equal(page.includes('applyParams({ q: null, platform: null })'), false, 'clearing also removes the provider filter');
  assert.equal(page.includes('applyParams({ q: null, platform: null, rateSort: null })'), false, 'clearing filters keeps the rate sort');
  assert.equal(page.includes('providerPlatform: null, rateSort: null'), false, 'clearing filters keeps the rate sort');

  assert.ok(page.includes('const filterSignature = '));
  assert.ok(
    page.includes("const filterSignature = `${keyword}\\u0000${platformFilter ?? ''}\\u0000${providerPlatformFilter ?? ''}\\u0000${rateSort ?? ''}`;"),
    'a provider filter change resets to page 1 through the same signature',
  );
  assert.ok(page.includes('const filterChanged = lastFilterSignature.current !== filterSignature;'));
  assert.ok(page.includes('nextKeyPageAfterChange({'));
  assert.ok(page.includes('}, [filterSignature, orderedRows.length]);'));
  assert.equal(
    page.includes('if (pageRange.page !== page) setPage(pageRange.page);'),
    false,
    'page reset and clamping share one effect',
  );
  assert.ok(page.includes('const pageRange = keyPageRange(page, orderedRows.length, KEY_PAGE_SIZE);'));
  assert.ok(page.includes('<Pagination'));
  assert.ok(page.includes('showSizeChanger={false}'));
  assert.ok(page.includes('pageSize={KEY_PAGE_SIZE}'));
  assert.ok(page.includes('current={pageRange.page}'));
  assert.ok(page.includes('onChange={(target) => setPage(clampKeyPage(target, orderedRows.length, KEY_PAGE_SIZE))}'));
  assert.ok(page.includes('{orderedRows.length > 0 ? ('), 'pager only renders with real results');
  assert.ok(page.includes('t(\'pager.range\''));
  assert.ok(page.includes('{hasFilters ? ('));
  assert.ok(page.includes('hasActiveKeyFilters({'));
  assert.ok(page.includes('providerPlatform: providerPlatformFilter,'));
  assert.ok(page.includes('visible: formatNumber(filteredRows.length, locale)'));
});

test('unknown rate cells show a dash plus "unknown" and never a multiplication sign', () => {
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  const unknownStart = page.indexOf('if (row.rate === null || !Number.isFinite(row.rate)) {');
  const knownStart = page.indexOf('return (\n          <span className="mh-uk-rate">', unknownStart);
  assert.ok(unknownStart > -1 && knownStart > unknownStart, 'both rate branches exist');
  const unknownBranch = page.slice(unknownStart, knownStart);
  assert.ok(unknownBranch.includes('{DASH}'), 'unknown rate value is the dash');
  assert.equal(unknownBranch.includes('×'), false, 'unknown rate never shows a multiplication sign');
  assert.equal(unknownBranch.includes('formatRate('), false, 'unknown rate never formats as a number');
  assert.ok(unknownBranch.includes('RATE_SOURCE_LABEL_KEYS[row.rateSource])') === false);
  assert.ok(unknownBranch.includes('t(\'table.rateUnknown\')'));
  // The known branch is the only place that adds the multiplication sign.
  const knownBranch = page.slice(knownStart, page.indexOf('];', knownStart));
  assert.ok(knownBranch.includes('{`×${formatRate(row.rate, locale)}`}'));
  assert.ok(knownBranch.includes('RATE_SOURCE_LABEL_KEYS[row.rateSource]'));
  // Source labels are wired through an explicit literal map for all five values.
  for (const [source, key] of [
    ['log', 'rate.source.log'],
    ['manual', 'rate.source.manual'],
    ['snapshot', 'rate.source.snapshot'],
    ['effective', 'rate.source.effective'],
    ['unknown', 'rate.source.unknown'],
  ]) {
    assert.ok(page.includes(`${source}: '${key}'`), `rate source map missing ${source}`);
  }
  // Status cells: dot + word, a focusable tooltip and per-level reasons.
  for (const token of [
    'mh-uk-status',
    'mh-uk-status-dot',
    'tabIndex={0}',
    'status.availableHint',
    'status.disabledHint',
    "site: 'status.reason.site'",
    "account: 'status.reason.account'",
    "key: 'status.reason.key'",
    'status.reasonSeparator',
  ]) {
    assert.ok(page.includes(token), `status cell missing ${token}`);
  }
});

test('upstream key styles stay on semantic theme tokens and reuse the shared upstream shell', () => {
  const css = source('features/upstream/upstream-keys.css');
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  assert.ok(page.includes("import './upstream-split.css'"), 'shared upstream styles are loaded');
  assert.ok(page.includes("import './upstream-keys.css'"));

  const vars = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]);
  assert.ok(vars.length > 10);
  for (const token of vars) {
    assert.ok(token.startsWith('--mh-'), `non-semantic CSS variable ${token}`);
  }
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'no hard-coded hex colours');
  assert.equal(/\b(?:rgb|rgba|hsl|hsla)\(/.test(css), false, 'no raw colour functions');
  assert.equal(CJK.test(css), false, 'no CJK copy in CSS');

  for (const token of [
    '.mh-dp-page.mh-us-page.mh-uk-page',
    '.mh-uk-panel',
    '.mh-uk-toolbar',
    '.mh-uk-search',
    '.mh-uk-filter',
    '.mh-uk-filter-label',
    '.mh-uk-platform-select',
    '.mh-uk-provider-select',
    '.mh-uk-table-wrap',
    '.mh-uk-table',
    '.mh-uk-entity',
    '.mh-uk-provider-tag',
    '.mh-uk-status',
    '.mh-uk-status-dot',
    '.mh-uk-rate',
    '.mh-uk-rate-source',
    '.mh-uk-pager',
    '.mh-uk-sr-only',
    'var(--mh-brand)',
    'var(--mh-text-secondary)',
    'var(--mh-text-tertiary)',
    'var(--mh-bg-container)',
    'var(--mh-border-subtle)',
    'var(--mh-status-success)',
    'overflow: hidden;',
    'height: 47px;',
    '@media (max-width: 1100px)',
  ]) {
    assert.ok(css.includes(token), `upstream-keys.css missing ${token}`);
  }
});

test('the upstreamKeys namespace ships identical keys and every page key is referenced literally', () => {
  const zh = dictionary('zh-CN', 'upstreamKeys');
  const en = dictionary('en-US', 'upstreamKeys');
  const zhKeys = leafKeys(zh).sort();
  const enKeys = leafKeys(en).sort();
  assert.deepEqual(enKeys, zhKeys, 'zh-CN and en-US must ship the same upstreamKeys keys');

  for (const language of ['zh-CN', 'en-US']) {
    const all = dictionary(language, 'upstreamKeys');
    for (const key of zhKeys) {
      const value = leafValue(all, key);
      assert.equal(typeof value, 'string', `${language}: upstreamKeys.${key} must be a string`);
      assert.ok(String(value).trim().length > 0, `${language}: upstreamKeys.${key} must not be empty`);
    }
  }

  // i18n-check only reports unused keys up to its threshold; pin the new
  // namespace's own contract: every key appears as a literal in the page (the
  // dynamic source/status labels live in explicit literal maps there too).
  const page = source('features/upstream/UpstreamKeysPage.tsx');
  for (const key of zhKeys) {
    assert.ok(page.includes(`'${key}'`), `upstreamKeys.${key} is not referenced literally in UpstreamKeysPage.tsx`);
  }
  assert.ok(zhKeys.length >= 45, `expected the full copy set, got ${zhKeys.length} keys`);
});

test('upstream key copy carries the agreed wording in both languages', () => {
  const zh = dictionary('zh-CN', 'upstreamKeys');
  const en = dictionary('en-US', 'upstreamKeys');

  assert.equal(zh.page.eyebrow, 'UPSTREAM · KEYS');
  assert.equal(zh.page.title, '上游 Key');
  assert.equal(zh.page.count, '{{count}} 把 Key');
  assert.equal(zh.page.availableCount, '可用 {{count}}');
  assert.ok(zh.page.lead.length > 20);
  assert.equal(zh.summary.label, '上游 Key 概况');
  assert.equal(zh.summary.total, 'Key 总数');
  assert.equal(zh.summary.available, '可用 Key');
  assert.equal(zh.summary.rateKnown, '已知倍率');
  assert.equal(zh.summary.platforms, '接入平台');
  assert.ok(zh.summary.platformsHint.includes('AI 供应商平台'));
  assert.ok(zh.summary.availableHint.includes('启用链'));
  assert.ok(zh.summary.availableHint.includes('不代表模型、路由或健康'));
  assert.ok(zh.summary.rateKnownHint.includes('未知'));
  assert.equal(zh.toolbar.sitePlatformLabel, '接入平台');
  assert.equal(zh.toolbar.allPlatforms, '全部接入平台');
  assert.equal(zh.toolbar.providerPlatformLabel, 'AI 供应商平台');
  assert.equal(zh.toolbar.allProviders, '全部 AI 供应商平台');
  assert.ok(zh.toolbar.platformAria.includes('接入平台'));
  assert.ok(zh.toolbar.providerAria.includes('AI 供应商平台'));
  assert.ok(zh.toolbar.searchLabel.includes('搜索'));
  assert.ok(zh.toolbar.searchLabel.includes('AI 供应商平台'));
  assert.ok(zh.toolbar.searchPlaceholder.includes('搜索'));
  assert.ok(zh.toolbar.showCount.includes('显示'));
  assert.ok(zh.toolbar.showCount.includes('{{visible}}'));
  assert.ok(zh.toolbar.showCount.includes('{{total}}'));
  assert.ok(zh.toolbar.showCount.includes('把 Key'));

  assert.equal(zh.table.key, 'Key');
  assert.equal(zh.table.account, '账号');
  assert.equal(zh.table.site, '站点');
  assert.equal(zh.table.platform, '接入平台');
  assert.equal(zh.table.providerPlatform, 'AI 供应商平台');
  assert.equal(zh.table.modelCount, '模型数');
  assert.equal(zh.table.rate, '倍率');
  for (const part of ['默认', '升序', '降序', '倍率窗口', '未知', '最后', '站点 ID', '账号 ID', 'Key ID']) {
    assert.ok(zh.table.rateSortHint.includes(part), `rateSortHint missing ${part}`);
  }
  for (const part of ['升序', '降序', '未知', '最后']) {
    assert.ok(zh.aria.sortHint.includes(part), `sortHint missing ${part}`);
  }

  assert.equal(zh.rate.source.log, '24 小时日志');
  assert.equal(zh.rate.source.manual, '人工锁定');
  assert.equal(zh.rate.source.snapshot, '快照');
  assert.equal(zh.rate.source.effective, '实际有效');
  assert.equal(zh.rate.source.unknown, '未知');

  assert.equal(zh.status.available, '可用');
  assert.equal(zh.status.disabled, '停用');
  assert.ok(zh.status.availableHint.includes('不代表模型、路由或健康'));
  assert.ok(zh.status.disabledHint.includes('{{reasons}}'));
  assert.ok(zh.status.disabledHint.includes('不代表模型、路由或健康'));
  assert.equal(zh.status.reason.site, '站点已停用');
  assert.equal(zh.status.reason.account, '账号已停用');
  assert.equal(zh.status.reason.key, 'Key 已停用');

  assert.equal(zh.empty.title, '还没有上游 Key');
  assert.ok(zh.empty.description.includes('账号'));
  assert.equal(zh.empty.action, '前往账号页');
  assert.equal(zh.noMatch.title, '没有匹配的上游 Key');
  assert.ok(zh.state.staleTitle.length > 4);
  assert.equal(zh.pager.label, '上游 Key 分页');
  assert.ok(zh.pager.range.includes('{{start}}') && zh.pager.range.includes('{{end}}') && zh.pager.range.includes('{{total}}'));

  assert.equal(en.page.eyebrow, 'UPSTREAM · KEYS');
  assert.equal(en.page.title, 'Upstream keys');
  assert.ok(en.page.count.includes('{{count}}'));
  assert.ok(en.page.count.includes('keys'));
  assert.ok(en.page.availableCount.includes('{{count}}'));
  assert.equal(en.table.rate, 'Rate');
  assert.equal(en.table.modelCount, 'Models');
  assert.equal(en.table.platform, 'Access platform');
  assert.equal(en.table.providerPlatform, 'AI provider');
  assert.equal(en.toolbar.sitePlatformLabel, 'Access platform');
  assert.equal(en.toolbar.providerPlatformLabel, 'AI provider');
  assert.ok(en.toolbar.allProviders.includes('AI providers'));
  assert.ok(en.toolbar.providerAria.includes('AI provider platform'));
  assert.ok(en.summary.platformsHint.includes('AI-provider-platform'));
  assert.match(en.table.rateSortHint, /Unknown rates always sort last/);
  assert.match(en.table.rateSortHint, /rate window/i);
  assert.match(en.aria.sortHint, /rateSort/);
  assert.equal(en.rate.source.log, '24h log');
  assert.equal(en.rate.source.manual, 'Manual lock');
  assert.equal(en.rate.source.snapshot, 'Snapshot');
  assert.equal(en.rate.source.effective, 'Effective');
  assert.equal(en.rate.source.unknown, 'Unknown');
  assert.equal(en.status.available, 'Available');
  assert.equal(en.status.disabled, 'Disabled');
  assert.ok(en.status.availableHint.includes('not model, routing or health'));
  assert.ok(en.status.disabledHint.includes('not model, routing or health'));
  assert.ok(en.empty.title.toLowerCase().includes('no upstream keys'));
  assert.ok(en.noMatch.title.toLowerCase().includes('no matching upstream keys'));
  assert.ok(en.toolbar.searchLabel.toLowerCase().includes('search'));
  assert.ok(en.toolbar.searchPlaceholder.toLowerCase().includes('search'));
});

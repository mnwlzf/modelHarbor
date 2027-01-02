import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KEY_MODEL_MAPPINGS_QUERY_KEY,
  KEY_RAIL_PAGE_SIZE,
  MAX_MODEL_NAME_RUNES,
  MODEL_ROWS_PAGE_SIZE,
  TARGET_OPTIONS_PAGE_SIZE,
  canAttemptSave,
  formatRateWindowRange,
  hasTraffic,
  isSelfMapping,
  isTargetPicked,
  keyModelMappingInvalidationKeys,
  keyModelRowsQueryKey,
  keyRailQueryKey,
  keyStateOf,
  modelMappingPayload,
  normalizeModelName,
  pageAfterDelete,
  pageRange,
  parsePageValue,
  scopeCounts,
  selectedTargetFromOption,
  selectedTargetFromRow,
  sourceNameIssue,
  targetOptionsQueryKey,
  targetSelectable,
  trafficBreakdownKeys,
  trafficSegments,
  trimModelName,
} from '../src/features/key-model-mappings/model.ts';

// FR-POOL-040 / FR-UI-009: KeyScope — per-key model mappings. The page is a real,
// server-paginated workspace; the old global alias settings and draft-only prototype
// actions are retired. These tests pin the pure helpers, the API wiring, the menu/route
// registration, the i18n contract and the red lines without a DOM.
const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');
const featureDir = join(srcRoot, 'features/key-model-mappings');
const FEATURE_FILES = [
  'KeyModelMappingsPage.tsx',
  'KeyRail.tsx',
  'KeyScopePanel.tsx',
  'MappingDrawer.tsx',
  'parts.tsx',
];

function read(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function feature(name: string): string {
  return readFileSync(join(featureDir, name), 'utf8');
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function locale(language: string, namespace: string): any {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function flatten(value: any, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      flatten(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out[prefix] = String(value);
  }
  return out;
}

function listFeatureFiles(dir: string, collected: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) listFeatureFiles(path, collected);
    else collected.push(path);
  }
  return collected;
}

const ELIGIBLE_TARGET = {
  name: 'gpt-6.3-astra',
  routeId: 7,
  enabled: true,
  activeChannels: 22,
  ratePassChannels: 15,
  rateMin: 0.05,
  rateMax: 0.3,
  upstreamNames: ['gpt-6.3-astra'],
  eligible: true,
  reasonCode: '',
  reasonMessage: '',
};

const MISSING_TARGET = {
  routeId: null,
  enabled: false,
  activeChannels: 0,
  ratePassChannels: 0,
  rateMin: null,
  rateMax: null,
  upstreamNames: [],
  eligible: false,
  reasonCode: 'target_not_found',
  reasonMessage: '目标路由不存在',
};

// ── pure helpers ──────────────────────────────────────────────────────────────────────────

test('source names trim, normalize, and reject blank / wildcard / overlong / control shapes', () => {
  assert.equal(trimModelName('  GPT-6.2-Sol \t'), 'GPT-6.2-Sol');
  assert.equal(trimModelName(undefined), '');
  assert.equal(normalizeModelName('  GPT-6.2-Sol '), 'gpt-6.2-sol');
  assert.equal(normalizeModelName(null), '');

  assert.equal(sourceNameIssue(''), 'blank');
  assert.equal(sourceNameIssue(' \t\n '), 'blank');
  assert.equal(sourceNameIssue('gpt-*'), 'wildcard');
  assert.equal(sourceNameIssue('gpt-?'), 'wildcard');
  assert.equal(sourceNameIssue('gpt-6.2-sol'), null);
  assert.equal(sourceNameIssue('  GPT-6.2-Sol  '), null);
  assert.equal(sourceNameIssue('a'.repeat(MAX_MODEL_NAME_RUNES)), null);
  assert.equal(sourceNameIssue('a'.repeat(MAX_MODEL_NAME_RUNES + 1)), 'tooLong');
  assert.equal(sourceNameIssue('gpt\u0001sol'), 'control');

  assert.deepEqual(modelMappingPayload('  GPT-6.2-Sol ', ' gpt-6.3-astra '), {
    sourceModel: 'GPT-6.2-Sol',
    targetModel: 'gpt-6.3-astra',
  });
  assert.equal(isSelfMapping(' GPT-6.2-Sol ', 'gpt-6.2-sol'), true);
  assert.equal(isSelfMapping('gpt-6.2-sol', 'gpt-6.3-astra'), false);
  assert.equal(isSelfMapping('', ''), false);
});

test('save is gated on a non-blank source and a statically eligible selected target', () => {
  const eligible = selectedTargetFromOption(ELIGIBLE_TARGET);
  assert.equal(eligible.name, 'gpt-6.3-astra');
  assert.equal(eligible.routeId, 7);
  assert.equal(targetSelectable(ELIGIBLE_TARGET), true);
  assert.equal(isTargetPicked(eligible, ELIGIBLE_TARGET), true);
  assert.equal(isTargetPicked(null, ELIGIBLE_TARGET), false);
  assert.equal(isTargetPicked(eligible, { routeId: 8 }), false);

  assert.equal(canAttemptSave('', eligible), false);
  assert.equal(canAttemptSave('   ', eligible), false);
  assert.equal(canAttemptSave('gpt-6.2-sol', null), false);
  assert.equal(canAttemptSave('gpt-6.2-sol', eligible), true);
  assert.equal(canAttemptSave('gpt-6.2-sol', eligible, true), false, 'saving disables the button');

  // Editing a mapping whose route disappeared keeps the saved target pinned, but it is not
  // eligible and cannot be saved until another target is picked.
  const stale = selectedTargetFromRow({ targetModel: 'old-model', target: MISSING_TARGET });
  assert.equal(stale.name, 'old-model');
  assert.equal(stale.routeId, null);
  assert.equal(stale.eligible, false);
  assert.equal(targetSelectable(MISSING_TARGET), false);
  assert.equal(canAttemptSave('gpt-6.2-sol', stale), false);
});

test('traffic segments keep outcome-unknown separate from failure and show nothing for no history', () => {
  const traffic = {
    total: 882,
    succeeded: 833,
    failed: 4,
    outcomeUnknown: 33,
    cancelled: 11,
    running: 1,
    protocols: ['responses'],
  };
  assert.equal(hasTraffic(traffic), true);
  const segments = trafficSegments(traffic);
  assert.deepEqual(
    segments.map((segment) => segment.key),
    ['succeeded', 'failed', 'outcomeUnknown', 'cancelled', 'running'],
  );
  assert.equal(segments.find((segment) => segment.key === 'outcomeUnknown')?.count, 33);
  assert.equal(segments.find((segment) => segment.key === 'failed')?.count, 4);
  const totalPercent = segments.reduce((sum, segment) => sum + segment.percent, 0);
  assert.ok(Math.abs(totalPercent - 100) < 1e-9, `segments should fill the bar, got ${totalPercent}`);
  assert.deepEqual(trafficBreakdownKeys(traffic), ['failed', 'outcomeUnknown', 'cancelled', 'running']);

  const allSucceeded = { total: 5, succeeded: 5, failed: 0, outcomeUnknown: 0, cancelled: 0, running: 0 };
  assert.deepEqual(trafficBreakdownKeys(allSucceeded), []);
  const zero = { total: 0, succeeded: 0, failed: 0, outcomeUnknown: 0, cancelled: 0, running: 0 };
  assert.equal(hasTraffic(zero), false);
  assert.deepEqual(trafficSegments(zero), [], 'new aliases get no fake zero-percent bar');
  assert.deepEqual(trafficBreakdownKeys(zero), []);
});

test('rate windows and scope summaries format honest ranges without inventing bounds', () => {
  assert.equal(formatRateWindowRange(null, null, 'en-US'), '');
  assert.equal(formatRateWindowRange(null, 0.14, 'en-US'), '≤0.14×');
  assert.equal(formatRateWindowRange(0.1, null, 'en-US'), '≥0.1×');
  assert.equal(formatRateWindowRange(0.05, 0.3, 'en-US'), '0.05×–0.3×');
  assert.equal(formatRateWindowRange(0.05, 0.3, 'zh-CN'), '0.05×–0.3×');

  assert.deepEqual(scopeCounts({ mode: 'all', allow: [], exclude: [] }), { mode: 'all', allow: 0, exclude: 0 });
  assert.deepEqual(scopeCounts({ mode: 'allow', allow: ['gpt-*', 'claude-*'], exclude: ['gpt-image-*'] }), {
    mode: 'allow',
    allow: 2,
    exclude: 1,
  });
  assert.equal(keyStateOf({ enabled: true }), 'enabled');
  assert.equal(keyStateOf({ enabled: false }), 'disabled');
  assert.equal(keyStateOf({ enabled: false, revoked: true }), 'revoked');
});

test('server page helpers parse safely and step back after deleting the last row on a page', () => {
  assert.equal(parsePageValue('3'), 3);
  assert.equal(parsePageValue(2), 2);
  assert.equal(parsePageValue('0'), 1);
  assert.equal(parsePageValue('-2'), 1);
  assert.equal(parsePageValue('abc'), 1);
  assert.equal(parsePageValue('2.5'), 1);
  assert.equal(parsePageValue(null), 1);
  assert.equal(parsePageValue(null, 0), 0);

  assert.deepEqual(pageRange(25, 3, 10), { start: 21, end: 25 });
  assert.deepEqual(pageRange(10, 1, 10), { start: 1, end: 10 });
  assert.deepEqual(pageRange(0, 1, 10), { start: 0, end: 0 });

  // 21 rows → page 3 has one row; removing it leaves 20 rows / 2 pages, so step back to 2.
  assert.equal(pageAfterDelete(3, 10, 21), 2);
  // 25 rows → page 3 still has rows after one delete; stay.
  assert.equal(pageAfterDelete(3, 10, 25), 3);
  // 11 rows → page 2 held the only extra row; removing it leaves a single page.
  assert.equal(pageAfterDelete(2, 10, 11), 1);
  // A single row on page 1 never produces page 0.
  assert.equal(pageAfterDelete(1, 10, 1), 1);
  assert.equal(pageAfterDelete(3, 10, 25, 5), 2);
});

test('query keys carry server pagination and one invalidation root covers keys, rows and targets', () => {
  assert.deepEqual([...KEY_MODEL_MAPPINGS_QUERY_KEY], ['key-model-mappings']);
  assert.deepEqual([...keyRailQueryKey('openai', 2)], [
    'key-model-mappings',
    'keys',
    { q: 'openai', page: 2, pageSize: 6 },
  ]);
  assert.deepEqual([...keyModelRowsQueryKey(3, 'gpt-6', 4)], [
    'key-model-mappings',
    'rows',
    3,
    { q: 'gpt-6', page: 4, pageSize: 10 },
  ]);
  assert.deepEqual([...targetOptionsQueryKey(3, 'astra', 2)], [
    'key-model-mappings',
    'targets',
    3,
    { q: 'astra', page: 2, pageSize: 8 },
  ]);

  const invalidated = keyModelMappingInvalidationKeys().map((key) => [...key]);
  assert.deepEqual(invalidated[0], ['key-model-mappings']);
  assert.ok(
    invalidated.some((key) => JSON.stringify(key) === JSON.stringify(['key-model-mappings'])),
    'the shared root must be invalidated so keys / rows / targets all refetch',
  );
  assert.ok(
    invalidated.some((key) => JSON.stringify(key) === JSON.stringify(['keys'])),
    'the downstream key list is invalidated as a related surface',
  );
});

// ── route / menu / i18n ───────────────────────────────────────────────────────────────────

test('the page is a lazy antd route with a menu item right after 分发 Key', async () => {
  const { ROUTE_KITS } = await import('../src/app/ui-kit.ts');
  const entry = ROUTE_KITS.find((item) => item.route === '/key-model-mappings');
  assert.ok(entry, 'missing /key-model-mappings route registration');
  assert.equal(entry.file, 'features/key-model-mappings/KeyModelMappingsPage');
  assert.equal(entry.kit, 'antd');
  assert.ok(
    existsSync(join(srcRoot, 'features/key-model-mappings/KeyModelMappingsPage.tsx')),
    'page component file missing',
  );

  const routes = read('app/routes.ts');
  assert.ok(
    routes.includes("'/key-model-mappings': () => import('@/features/key-model-mappings/KeyModelMappingsPage')"),
    'route must be lazy-loaded through routes.ts',
  );
  const app = read('app/App.tsx');
  assert.ok(app.includes("const KeyModelMappingsPage = lazy(routeChunks['/key-model-mappings']);"));
  assert.ok(app.includes('<Route path="/key-model-mappings" element={<KeyModelMappingsPage />} />'));
  assert.ok(read('app/page-layout.ts').includes("'/key-model-mappings'"), 'full-height data route must be registered');

  const shell = read('app/AppShell.tsx');
  assert.ok(shell.includes("'/key-model-mappings': 'nav.keyModelMappings'"), 'breadcrumb page label');
  const distributionStart = shell.indexOf("t('nav.group.distribution')");
  const usageStart = shell.indexOf("t('nav.group.usage')");
  assert.ok(distributionStart > 0 && usageStart > distributionStart, 'distribution menu group missing');
  const distribution = shell.slice(distributionStart, usageStart);
  const routing = distribution.indexOf("key: '/routing'");
  const keys = distribution.indexOf("key: '/keys'");
  const mappings = distribution.indexOf("key: '/key-model-mappings'");
  assert.ok(routing >= 0 && keys > routing && mappings > keys, 'order must be 模型池与路由 → 分发 Key → Key 模型映射');
  assert.match(
    distribution.slice(keys),
    /^[^\n]*\/keys'[\s\S]*?\n\s*\{ key: '\/key-model-mappings'/,
    'Key 模型映射 must be the next item right after 分发 Key',
  );
  assert.ok(distribution.includes('NodeIndexOutlined'), 'menu item needs an @ant-design/icons icon');
});

test('nav labels, the new namespace and the new error/reason codes exist in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const common = locale(language, 'common');
    assert.equal(typeof common.nav.keyModelMappings, 'string');
    assert.ok(common.nav.keyModelMappings.trim().length > 0);
  }
  assert.equal(locale('zh-CN', 'common').nav.keyModelMappings, 'Key 模型映射');
  assert.equal(locale('en-US', 'common').nav.keyModelMappings, 'Key model mapping');

  const zh = flatten(locale('zh-CN', 'keyModelMappings'));
  const en = flatten(locale('en-US', 'keyModelMappings'));
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh-CN and en-US key sets must match');
  for (const key of [
    'page.hint',
    'page.refresh',
    'key.railTitle',
    'key.searchPlaceholder',
    'key.stateEnabled',
    'key.stateDisabled',
    'key.stateRevoked',
    'key.emptyTitle',
    'key.noMatchTitle',
    'key.pager',
    'context.requests',
    'context.succeeded',
    'context.observed',
    'context.explicit',
    'context.onlyThisKey',
    'context.add',
    'context.keyNotFound',
    'table.title',
    'table.columns.source',
    'table.columns.traffic',
    'table.columns.mode',
    'table.columns.target',
    'table.columns.actions',
    'table.searchPlaceholder',
    'table.staticHint',
    'table.emptyTitle',
    'table.noMatchTitle',
    'table.summary',
    'table.pageIndicator',
    'table.deleteConfirmTitle',
    'table.deleteConfirmDescription',
    'source.directHint',
    'source.mappedHint',
    'source.deniedMapped',
    'source.deniedDirect',
    'mode.direct',
    'mode.mapped',
    'traffic.empty',
    'traffic.unknown',
    'traffic.failed',
    'traffic.allSucceeded',
    'traffic.barAria',
    'target.routable',
    'target.selectable',
    'target.unavailable',
    'target.channels',
    'target.rateWindow',
    'target.upstream',
    'drawer.createTitle',
    'drawer.editTitle',
    'drawer.sourceLabel',
    'drawer.sourceHelp',
    'drawer.sourceRequired',
    'drawer.sourceWildcard',
    'drawer.sourceSelf',
    'drawer.targetLabel',
    'drawer.targetSearchPlaceholder',
    'drawer.targetSelected',
    'drawer.pinnedHint',
    'drawer.targetRequired',
    'drawer.targetUnavailableSelected',
    'drawer.targetEmptyTitle',
    'drawer.targetNoMatchTitle',
    'drawer.previewTitle',
    'drawer.previewHint',
    'drawer.save',
    'drawer.saveFailed',
    'drawer.createSuccess',
    'drawer.updateSuccess',
    'message.deleted',
  ]) {
    assert.ok(zh[key] && zh[key].trim().length > 0, `zh-CN missing keyModelMappings:${key}`);
    assert.ok(en[key] && en[key].trim().length > 0, `en-US missing keyModelMappings:${key}`);
  }
  for (const key of ['table.deleteConfirmDescription', 'table.summary', 'key.pager', 'drawer.sourceTooLong']) {
    for (const dictionary of [zh, en]) {
      assert.match(dictionary[key], /\{\{\w+\}\}/, `${key} should interpolate values`);
    }
  }
  assert.match(zh['table.deleteConfirmDescription'], /\{\{source\}\}[\s\S]*\{\{target\}\}/);
  assert.match(en['table.deleteConfirmDescription'], /\{\{source\}\}[\s\S]*\{\{target\}\}/);

  for (const language of ['zh-CN', 'en-US']) {
    const errors = locale(language, 'errors');
    for (const code of [
      'invalid_key_model_mapping',
      'model_mapping_source_denied',
      'model_mapping_target_unavailable',
      'duplicate_key_model_mapping',
      'key_model_mapping_not_found',
      'key_not_found',
    ]) {
      assert.equal(typeof errors[code], 'string', `${language}: errors.${code}`);
      assert.ok(errors[code].trim().length > 0, `${language}: empty errors.${code}`);
    }
    const status = locale(language, 'status');
    for (const code of [
      'target_not_found',
      'route_disabled',
      'target_not_allowed',
      'no_active_channel',
      'no_rate_match',
    ]) {
      assert.equal(typeof status.keyModelTarget?.[code], 'string', `${language}: status.keyModelTarget.${code}`);
      assert.ok(status.keyModelTarget[code].trim().length > 0);
    }
  }
});

test('the page starts with functional UI: no prototype hero, draft wording or sample/reset buttons', () => {
  const visibleSource = FEATURE_FILES.map((name) => stripComments(feature(name))).join('\n');
  const visibleCopy =
    visibleSource +
    JSON.stringify(locale('zh-CN', 'keyModelMappings')) +
    JSON.stringify(locale('en-US', 'keyModelMappings'));

  for (const phrase of [
    '模型怎么叫',
    '由每把 Key 自己决定',
    '方案 01',
    '随 Key 生效',
    '映射不再是全局设置',
    '载入样例',
    '样例草案',
    '重置草案',
    '加入草案',
    '草案',
    '示例',
  ]) {
    assert.equal(visibleCopy.includes(phrase), false, `prototype/marketing copy leaked into the page: ${phrase}`);
  }
  const localeCopy = JSON.stringify(locale('zh-CN', 'keyModelMappings')) + JSON.stringify(locale('en-US', 'keyModelMappings'));
  assert.equal(localeCopy.toLowerCase().includes('keyscope'), false, 'prototype brand copy leaked into visible locale strings');
  for (const phrase of ['load sample', 'reset draft', 'add to draft', 'draft', 'sample']) {
    assert.equal(localeCopy.toLowerCase().includes(phrase), false, `prototype wording leaked into locale copy: ${phrase}`);
  }
  // Source identifiers such as `sourceDraft` are fine; only visible prototype actions are banned.
  for (const phrase of ['Load sample', 'Reset draft', 'Add to draft', '重置方案', '载入样例', '重置草案', '加入草案']) {
    assert.equal(visibleSource.includes(phrase), false, `prototype action leaked into JSX: ${phrase}`);
  }

  // The top strip is a compact functional toolbar: page name + rule hint + refresh, no hero.
  const page = stripComments(feature('KeyModelMappingsPage.tsx'));
  assert.ok(page.includes('mh-kmm-top'), 'compact toolbar missing');
  assert.ok(page.includes('<h1 className="mh-kmm-top-title">{t(\'common:nav.keyModelMappings\')}</h1>'));
  assert.ok(page.includes('page.hint'), 'rule hint missing');
  assert.ok(page.includes('page.refresh'), 'refresh action missing');
  assert.equal(page.includes('mh-kmm-hero'), false, 'no hero block is allowed');
  assert.equal(page.includes('mh-us-hero'), false);
  // The top hint is a short, single functional rule sentence (not a marketing headline).
  assert.ok(locale('zh-CN', 'keyModelMappings').page.hint.length <= 120);
});

// ── contract wiring ───────────────────────────────────────────────────────────────────────

test('types mirror the shared key-model-mappings contract', () => {
  const types = read('api/types.ts');
  const block = (name: string) => {
    const match = types.match(new RegExp(`export interface ${name}(?: extends [^{]+)? \\{[\\s\\S]*?\\n\\}`));
    assert.ok(match, `missing type ${name}`);
    return match![0];
  };

  const scopeKey = block('KeyScopeKey');
  for (const field of [
    'id: number;',
    'name: string;',
    'prefix: string;',
    'enabled: boolean;',
    'revoked?: boolean;',
    'minRate: number | null;',
    'maxRate: number | null;',
    'strategy: string;',
    'version: number;',
    'scope: KeyModelScope;',
    'createdAt: string;',
    'stats: KeyScopeStats;',
  ]) {
    assert.ok(scopeKey.includes(field), `KeyScopeKey missing ${field}`);
  }
  for (const field of ['requestCount: number;', 'succeeded: number;', 'failed: number;', 'outcomeUnknown: number;', 'cancelled: number;', 'running: number;', 'modelCount: number;', 'mappingCount: number;']) {
    assert.ok(block('KeyScopeStats').includes(field), `KeyScopeStats missing ${field}`);
  }

  const row = block('KeyModelRow');
  for (const field of [
    'sourceModel: string;',
    'mapped: boolean;',
    'mappingId: number | null;',
    'targetModel: string;',
    'createdAt: string | null;',
    'updatedAt: string | null;',
    'sourceAllowed: boolean;',
    'traffic: KeyModelTraffic;',
    'target: KeyModelTargetInfo;',
  ]) {
    assert.ok(row.includes(field), `KeyModelRow missing ${field}`);
  }
  for (const field of ['total: number;', 'succeeded: number;', 'failed: number;', 'outcomeUnknown: number;', 'cancelled: number;', 'running: number;', 'protocols: string[];']) {
    assert.ok(block('KeyModelTraffic').includes(field), `KeyModelTraffic missing ${field}`);
  }
  for (const field of [
    'routeId: number | null;',
    'enabled: boolean;',
    'activeChannels: number;',
    'ratePassChannels: number;',
    'rateMin: number | null;',
    'rateMax: number | null;',
    'upstreamNames: string[];',
    'eligible: boolean;',
    'reasonCode: string;',
    'reasonMessage: string;',
  ]) {
    assert.ok(block('KeyModelTargetInfo').includes(field), `KeyModelTargetInfo missing ${field}`);
  }
  const option = block('KeyModelTargetOption');
  assert.ok(option.includes('name: string;'));
  assert.ok(option.includes('routeId: number;'), 'picker options always carry a non-null routeId');
  assert.ok(option.includes("Omit<KeyModelTargetInfo, 'routeId'>"));
  for (const field of ['id: number;', 'keyId: number;', 'sourceModel: string;', 'targetModel: string;', 'createdAt: string;', 'updatedAt: string;']) {
    assert.ok(block('KeyModelMapping').includes(field), `KeyModelMapping missing ${field}`);
  }
  for (const page of ['KeyScopeKeyPage', 'KeyModelMappingPage', 'KeyModelTargetOptionPage']) {
    const body = block(page);
    for (const field of ['total: number;', 'page: number;', 'pageSize: number;', 'totalPages: number;']) {
      assert.ok(body.includes(field), `${page} missing ${field}`);
    }
  }
  const mappingPage = block('KeyModelMappingPage');
  assert.ok(mappingPage.includes('key: KeyScopeKey;'));
  assert.ok(mappingPage.includes('items: KeyModelRow[];'));
  assert.ok(mappingPage.includes('summary: KeyModelMappingSummary;'));
  for (const field of ['observedModelCount: number;', 'explicitMappingCount: number;', 'rowCount: number;']) {
    assert.ok(block('KeyModelMappingSummary').includes(field));
  }
  assert.ok(block('KeyScopeKeyPage').includes('items: KeyScopeKey[];'));
  assert.ok(block('KeyModelTargetOptionPage').includes('items: KeyModelTargetOption[];'));
});

test('endpoints target the shared paths and send server pagination params for every list', () => {
  const endpoints = read('api/endpoints.ts');
  assert.ok(endpoints.includes('get<KeyScopeKeyPage>(withQuery(`${ADMIN}/key-model-mappings/keys`, query))'));
  assert.ok(endpoints.includes('get<KeyModelMappingPage>(withQuery(`${ADMIN}/key-model-mappings`, query))'));
  assert.ok(endpoints.includes('get<KeyModelTargetOptionPage>(withQuery(`${ADMIN}/key-model-mappings/targets`, query))'));
  assert.ok(endpoints.includes('post<KeyModelMapping>(`${ADMIN}/key-model-mappings`, input)'));
  assert.ok(endpoints.includes('put<KeyModelMapping>(`${ADMIN}/key-model-mappings/${id}`, input)'));
  assert.ok(endpoints.includes('del<{ deleted: true; id: number }>(`${ADMIN}/key-model-mappings/${id}`)'));

  assert.match(
    endpoints,
    /keyModelMappingKeys: \(query: \{ page\?: number; pageSize\?: number; q\?: string \} = \{\}\)/,
    'keys list accepts page/pageSize/q',
  );
  assert.match(
    endpoints,
    /keyModelMappings: \(query: \{ keyId: number; page\?: number; pageSize\?: number; q\?: string \}\)/,
    'rows list requires keyId and accepts page/pageSize/q',
  );
  assert.match(
    endpoints,
    /keyModelMappingTargets: \(query: \{\s*keyId: number;\s*page\?: number;\s*pageSize\?: number;\s*q\?: string;\s*\}\)/,
    'targets list requires keyId and accepts page/pageSize/q',
  );
  assert.match(
    endpoints,
    /createKeyModelMapping: \(input: \{ keyId: number; sourceModel: string; targetModel: string \}\)/,
    'create payload is keyId + both model names',
  );
  assert.match(
    endpoints,
    /updateKeyModelMapping: \([\s\S]*?id: number,[\s\S]*?input: \{ sourceModel: string; targetModel: string \},?[\s\S]*?\)/,
    'update payload only carries the two model names',
  );

  // The page sends the pager + search to the server; it never prefetches everything.
  const page = read('features/key-model-mappings/KeyModelMappingsPage.tsx');
  assert.ok(page.includes('page: keyPage'));
  assert.ok(page.includes('pageSize: KEY_RAIL_PAGE_SIZE'));
  assert.ok(page.includes('q: keyQ || undefined'));
  assert.ok(page.includes('page: rowPage'));
  assert.ok(page.includes('pageSize: MODEL_ROWS_PAGE_SIZE'));
  assert.ok(page.includes('q: rowQ || undefined'));
  assert.ok(page.includes('enabled: selectedKeyId !== null'));
  const drawer = read('features/key-model-mappings/MappingDrawer.tsx');
  assert.ok(drawer.includes('page: targetPage'));
  assert.ok(drawer.includes('pageSize: TARGET_OPTIONS_PAGE_SIZE'));
  assert.ok(drawer.includes('q: debouncedTargetQuery || undefined'));
});

// ── page behaviour (source contracts) ─────────────────────────────────────────────────────

test('key rail, model list and target picker use the server page directly (no client-side slicing)', () => {
  assert.equal(KEY_RAIL_PAGE_SIZE, 6, 'key rail default page size');
  assert.equal(MODEL_ROWS_PAGE_SIZE, 10, 'selected key model list default page size');
  assert.ok([8, 10].includes(TARGET_OPTIONS_PAGE_SIZE), 'target picker page size should be 8 or 10');
  assert.equal(TARGET_OPTIONS_PAGE_SIZE, 8);

  for (const path of listFeatureFiles(featureDir)) {
    if (!/\.(ts|tsx)$/.test(path)) continue;
    const content = readFileSync(path, 'utf8');
    assert.equal(content.includes('.slice('), false, `${path} must not slice server pages client-side`);
    assert.equal(content.includes('paginateItems'), false, `${path} must not paginate client-side`);
  }

  const rail = feature('KeyRail.tsx');
  assert.ok(rail.includes('items.map((key) =>'), 'rail renders the server page items directly');
  assert.ok(rail.includes('data.totalPages') && rail.includes('page <= 1') && rail.includes('page >= data.totalPages'));
  assert.ok(rail.includes('onPageChange(page - 1)') && rail.includes('onPageChange(page + 1)'));

  const panel = feature('KeyScopePanel.tsx');
  assert.ok(panel.includes('dataSource={rows.items}'), 'table rows are exactly the server page');
  assert.ok(panel.includes('rows.totalPages') && panel.includes('rows.page'));
  assert.ok(panel.includes('onPageChange(rows.page + 1)') && panel.includes('onPageChange(Math.max(1, rows.page - 1))'));
  assert.ok(panel.includes('rows.page >= rows.totalPages'));

  // Page changes are real server requests keyed by the URL page and search.
  const page = feature('KeyModelMappingsPage.tsx');
  assert.ok(page.includes('keyRailQueryKey(keyQ, keyPage)'));
  assert.ok(page.includes('keyModelRowsQueryKey(selectedKeyId ?? 0, rowQ, rowPage)'));
  assert.ok(page.includes('updateParams({ page: next > 1 ? next : null })'));
  assert.ok(page.includes('keyPage: next > 1 ? next : null'));
});

test('key rail shows real identity, state, rate and stats with loading/empty/error states', () => {
  const rail = stripComments(feature('KeyRail.tsx'));
  assert.ok(rail.includes("key.stats.requestCount"), 'requests stat from API');
  assert.ok(rail.includes("key.stats.modelCount"), 'observed-model stat from API');
  assert.ok(rail.includes("key.stats.mappingCount"), 'explicit-mapping stat from API');
  assert.ok(rail.includes('key.name'), 'real key name');
  assert.ok(rail.includes('key.prefix'), 'masked prefix');
  assert.ok(rail.includes('KeyStateText'), 'enabled/disabled/revoked state with text');
  assert.ok(rail.includes('formatRateWindowRange(key.minRate, key.maxRate, locale)'), 'rate policy from API');
  assert.ok(rail.includes('aria-pressed={selected}'));
  assert.ok(rail.includes('type="button"'), 'key cards are real buttons');
  assert.ok(rail.includes('Skeleton'), 'loading skeleton');
  assert.ok(rail.includes("t('key.emptyTitle')") && rail.includes("t('key.noMatchTitle')"), 'distinct no-keys vs no-match states');
  assert.ok(rail.includes("t('key.errorTitle')") && rail.includes("t('key.refreshError')"), 'error and stale-refresh error states');
  assert.ok(rail.includes('onRetry') && rail.includes("t('common:action.retry')"));
  assert.ok(rail.includes('onPressEnter={onSearchSubmit}'), 'Enter commits the key search');
  assert.ok(rail.includes('value={searchDraft}'));
  assert.ok(rail.includes('aria-label={t(\'key.searchAria\')}'));
  assert.ok(rail.includes("t('key.pager'"), 'current page / total pages');
});

test('the selected-key table shows traffic, handling and static target preflight with real values', () => {
  const panel = stripComments(feature('KeyScopePanel.tsx'));
  for (const call of [
    '<TrafficCell traffic={row.traffic} locale={locale} />',
    '<ModeCell row={row} locale={locale} timeZone={timeZone} />',
    '<TargetFacts info={row.target} locale={locale} />',
    'row.sourceAllowed',
    "t('source.deniedMapped')",
    "t('source.deniedDirect')",
    'row.mapped ?',
    'row.target.routeId !== null',
    'row.traffic.protocols',
    'Popconfirm',
    'onDelete(row)',
    'onEdit(row)',
    'onRewrite(row)',
    'onClearSearch',
    "t('table.emptyTitle')",
    "t('table.noMatchTitle')",
    "t('common:action.clearFilters')",
    'onAdd',
    'rows.totalPages',
    'TrafficLegend',
  ]) {
    assert.ok(panel.includes(call), `KeyScopePanel missing ${call}`);
  }
  // Distinct empty actions: no rows → add mapping; search miss → clear search.
  assert.ok(panel.includes("t('table.emptyAction')"));
  assert.ok(panel.includes("t('common:action.clearFilters')"));
  assert.ok(panel.includes("t('context.keyNotFound')"), 'missing key error is explained');
  assert.ok(panel.includes('onSelectFirst'), 'missing key offers a way back to the first key');
  assert.ok(panel.includes('Skeleton'), 'loading skeleton');
  assert.ok(panel.includes("t('table.refreshError')"), 'failed refresh keeps stale rows and explains');
  assert.ok(panel.includes("t('context.requests')") && panel.includes("t('context.observed')") && panel.includes("t('context.explicit')"));
  assert.ok(panel.includes("t('context.add')"), 'primary add action');
  assert.ok(panel.includes('onClick={onAdd}'));
  assert.ok(panel.includes("t('context.onlyThisKey')"), 'context states rules are for this key only');

  const parts = stripComments(feature('parts.tsx'));
  assert.ok(parts.includes("t('traffic.empty')"), 'zero-history text instead of fake 0');
  assert.ok(parts.includes('traffic.outcomeUnknown') && parts.includes("t('traffic.unknown',"), 'unknown is read from outcomeUnknown and shown separately');
  assert.ok(parts.includes("t('traffic.failed',") && parts.includes("t('traffic.succeeded',"));
  assert.ok(parts.includes('role="img"') && parts.includes('aria-label={t(\'traffic.barAria\''));
  assert.ok(parts.includes('mh-kmm-bar-seg'), 'stacked mini bar segments');
  assert.ok(parts.includes('mh-kmm-mode is-mapped') && parts.includes('mh-kmm-mode is-direct'));
  assert.ok(parts.includes("t('source.mappedHint')") && parts.includes("t('source.directHint')"), 'handling cell explains saved/live state');
  assert.ok(parts.includes("enumLabel('keyModelTarget', code)"), 'reason codes localized via the shared dictionary');
  assert.ok(parts.includes("t('target.fallback')"), 'empty reason fallback');
  assert.ok(parts.includes('mh-kmm-legend'), 'traffic legend + static hint');
  assert.ok(parts.includes("t('table.staticHint')"), 'static preflight caveat is shown next to the legend');
  assert.ok(feature('KeyRail.tsx').includes("enumLabel('strategy', key.strategy)"), 'rail strategy label via dictionary');
  assert.ok(panel.includes("enumLabel('strategy', activeKey.strategy)"), 'context strategy label via dictionary');
});

test('the workspace fills the viewport and only the key list / model table body scroll', () => {
  const panel = stripComments(feature('KeyScopePanel.tsx'));
  const css = feature('KeyModelMappingsPage.css');

  // FR-UI-038 / FR-UX-019: the model table body is measured from its remaining flex height
  // and handed to AntD scroll.y, exactly like the site table (DEC-037).
  for (const token of [
    'new ResizeObserver(measure)',
    "const header = container.querySelector('thead');",
    'const available = container.clientHeight - headerHeight - 2;',
    'setTableBodyHeight(available > 0 ? Math.floor(available) : 0);',
    'tableBodyHeight > 0 ? tableBodyHeight : undefined',
    'className="mh-kmm-table-scroll" ref={tableScrollRef}',
    'scroll={{ x: 936, y: tableBodyHeight > 0 ? tableBodyHeight : undefined }}',
    "window.matchMedia('(min-width: 992px)')",
    'observer.observe(container)',
    'observer.disconnect()',
    "desktop?.addEventListener('change', measure)",
  ]) {
    assert.ok(panel.includes(token), `KeyScopePanel missing scroll ownership: ${token}`);
  }

  // Extract one flat CSS rule from a source fragment (rules never contain nested braces).
  const rule = (source: string, selector: string): string => {
    const start = source.indexOf(selector);
    assert.ok(start >= 0, `missing ${selector}`);
    const open = source.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
    throw new Error(`unterminated rule ${selector}`);
  };

  // Desktop only: the page root no longer scrolls; the workspace takes the remaining height
  // and each inner list is the only scroll container (with scroll chaining contained).
  const mediaAt = css.indexOf('@media (min-width: 992px)');
  assert.ok(mediaAt >= 0, 'missing desktop media query');
  const desktop = css.slice(mediaAt);
  assert.match(rule(desktop, '.mh-dp-page.mh-kmm-page'), /overflow:\s*hidden/);
  const layout = rule(desktop, '.mh-dp-page > .mh-kmm-layout');
  assert.match(layout, /flex:\s*1 1 0/);
  assert.match(layout, /min-height:\s*0/);
  assert.match(layout, /align-items:\s*stretch/);
  assert.match(rule(desktop, '.mh-kmm-main'), /min-height:\s*0/);
  assert.match(rule(desktop, '.mh-kmm-main > .mh-kmm-panel'), /min-height:\s*0/);
  const railList = rule(desktop, '.mh-kmm-rail > .mh-kmm-key-list');
  assert.match(railList, /flex:\s*1 1 auto/);
  assert.match(railList, /overflow-y:\s*auto/);
  assert.match(railList, /overscroll-behavior:\s*contain/);
  assert.match(railList, /scrollbar-width:\s*thin/);
  const tableBody = rule(css, '.mh-kmm-table-scroll .ant-table-body');
  assert.match(tableBody, /overscroll-behavior:\s*contain/);
  assert.match(tableBody, /scrollbar-width:\s*thin/);
  assert.match(css, /@media \(max-width: 991px\)\s*\{[\s\S]*?\.mh-kmm-layout\s*\{[^}]*flex-direction:\s*column/,
    'below 992px the stacked layout keeps its page-level scroll fallback');
});

test('the drawer debounces target search, keeps server paging and shows ineligible targets disabled with reasons', () => {
  const drawer = stripComments(feature('MappingDrawer.tsx'));
  assert.ok(drawer.includes('useDebouncedValue(targetQuery.trim(), TARGET_SEARCH_DEBOUNCE_MS)'));
  assert.ok(drawer.includes('queryKey: targetOptionsQueryKey(keyId, debouncedTargetQuery, targetPage)'));
  assert.ok(drawer.includes('setTargetPage(1)'));
  assert.match(
    drawer,
    /useEffect\(\(\) => \{\s*setTargetPage\(1\);\s*\}, \[debouncedTargetQuery, keyId\]\)/,
    'target page resets to 1 on query/key change',
  );
  assert.match(
    drawer,
    /const changeTargetQuery = \(value: string\) => \{\s*setTargetQuery\(value\);\s*setTargetPage\(1\);/,
    'typing resets the pager immediately',
  );
  assert.ok(drawer.includes('setTargetPage(targetsPage + 1)'));
  assert.ok(drawer.includes('Math.max(1, targetsPage - 1)'));

  // Options: real name + channel/rate facts + consistent disabled state + localized reason.
  assert.ok(drawer.includes('<Radio.Group'), 'target picker uses antd Radio.Group');
  assert.ok(drawer.includes('disabled={!targetSelectable(option)}'), 'ineligible options disabled');
  assert.ok(drawer.includes('disabled={!targetSelectable(option)}') && drawer.includes('option.eligible ?'));
  assert.ok(drawer.includes('<TargetReason code={option.reasonCode} />'), 'ineligible reason localized from reasonCode');
  assert.ok(drawer.includes('<TargetFacts info={option} locale={locale} showReason={false} />'));
  assert.ok(drawer.includes('option.activeChannels') === false, 'facts come from the shared TargetFacts component');
  assert.ok(drawer.includes("t('target.selectable')") && drawer.includes("t('target.unavailable')"));
  assert.ok(drawer.includes("t('drawer.targetNoMatchTitle')") && drawer.includes("t('drawer.targetEmptyTitle')"));
  assert.ok(drawer.includes('clearTargetQuery'));
  assert.ok(drawer.includes('targetsQuery.isError') && drawer.includes('targetsQuery.refetch()'));

  // Selected target is pinned even when it is not on the visible page/search.
  assert.ok(drawer.includes("t('drawer.targetSelected'"));
  assert.ok(drawer.includes('selectedVisible') && drawer.includes("t('drawer.pinnedHint')"));
  assert.ok(drawer.includes('showPinnedHint'));
  assert.ok(drawer.includes('selectedTargetFromRow(editRow)'), 'editing prefills the saved target');
  assert.ok(drawer.includes('selectedTargetFromOption(option)'));

  // Save gating + server-authoritative errors shown inline; 409 duplicate stays in the drawer.
  assert.ok(drawer.includes('disabled={!canAttempt}'));
  assert.ok(drawer.includes('canAttemptSave(sourceDraft, selectedTarget, saving)'));
  assert.match(drawer, /onClick=\{\(\) => form\.submit\(\)\}/);
  assert.ok(drawer.includes('errorText(saveError)'));
  assert.ok(drawer.includes('requestIdOf(saveError)'));
  assert.ok(drawer.includes('type="error"'), 'save failure alert');
  assert.ok(drawer.includes('scrollToFirstError'), 'shape errors scroll to the first invalid field');
  assert.ok(drawer.includes("t('drawer.sourceWildcard')"));
  assert.ok(drawer.includes("t('drawer.sourceSelf')"));
  assert.ok(drawer.includes('isSelfMapping(value, selectedTarget?.name)'));

  // Real writes with the shared payload shape.
  assert.ok(drawer.includes('api.createKeyModelMapping({ keyId, ...payload })'));
  assert.ok(drawer.includes('api.updateKeyModelMapping(mappingId, payload)'));
  assert.ok(drawer.includes('modelMappingPayload(values.sourceModel ?? \'\', selectedTarget.name)'));
  assert.ok(drawer.includes('onSaved(editing ? \'edit\' : \'create\')'));
  assert.ok(drawer.includes('width="min(560px, 100vw)"'), 'responsive drawer width');
});

test('create/edit/delete are live writes that invalidate the shared caches and refetch after delete', () => {
  const page = stripComments(feature('KeyModelMappingsPage.tsx'));
  assert.ok(page.includes('api.deleteKeyModelMapping(mappingId)'));
  assert.ok(page.includes('message.success(t(\'message.deleted\', { source: row.sourceModel }))'));
  assert.ok(page.includes('message.error(errorText(deleteError))'), 'delete failure surfaces the localized error');
  assert.ok(page.includes('keyModelMappingInvalidationKeys().map'));
  assert.ok(page.includes('void invalidateMappings();'));
  assert.ok(page.includes('queryClient.invalidateQueries({ queryKey: KEY_MODEL_MAPPINGS_QUERY_KEY })'));
  assert.ok(page.includes('pageAfterDelete(rowsData.page, rowsData.pageSize, rowsData.total)'));
  assert.match(
    page,
    /const nextPage = pageAfterDelete\(rowsData\.page, rowsData\.pageSize, rowsData\.total\);[\s\S]*?updateParams\(\{ page: nextPage > 1 \? nextPage : null \}\);/,
    'deleting the only row on a page moves the URL to the previous server page',
  );
  assert.ok(page.includes('onSaved={handleSaved}'));
  assert.ok(page.includes('void invalidateMappings();'), 'saving invalidates after the drawer closes');
  assert.ok(page.includes('enabled: selectedKeyId !== null'));

  // Success feedback and failure retention live in the drawer; no draft/local-storage state.
  const drawer = stripComments(feature('MappingDrawer.tsx'));
  assert.ok(drawer.includes("void message.success(editing ? t('drawer.updateSuccess') : t('drawer.createSuccess'))"));
  assert.ok(drawer.includes('saveMutation.reset()'));
  for (const name of FEATURE_FILES) {
    const content = stripComments(feature(name));
    assert.equal(/localStorage|sessionStorage/.test(content), false, `${name} must not keep drafts in browser storage`);
  }
});

// ── red lines ─────────────────────────────────────────────────────────────────────────────

test('the new feature follows antd, i18n and accessibility red lines', () => {
  for (const name of FEATURE_FILES) {
    const content = stripComments(feature(name));
    assert.ok(/from 'antd'/.test(content), `${name} should compose antd components`);
    assert.equal(/@heroui\/react/.test(content), false, `${name} must not import a second UI library`);
    assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(content), false, `${name} hardcodes CJK text outside locales`);
    assert.equal(/\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(content), false, `${name} uses a native dialog`);
    assert.equal(/\balert\s*\(/.test(content), false, `${name} uses alert()`);
  }
  // No select/option hacks or raw tables: keys are native buttons, picker is antd Radio.Group,
  // the row list is antd Table and destructive actions use Popconfirm.
  const all = FEATURE_FILES.map((name) => stripComments(feature(name))).join('\n');
  assert.equal(/<select\b/i.test(all), false);
  assert.ok(all.includes('Table<KeyModelRow>'));
  assert.ok(all.includes('Popconfirm'));
  assert.ok(all.includes('Radio.Group'));
  assert.ok(all.includes('aria-label={t(\'key.searchAria\')}'));
  assert.ok(all.includes('aria-label={t(\'table.searchAria\')}'));
  assert.ok(all.includes('aria-label={t(\'drawer.targetSearchAria\')}'));
  assert.ok(all.includes('aria-label={t(\'drawer.targetLabel\')}'), 'radio group has an accessible name');
  assert.ok(all.includes('role="status"'), 'loading states announce themselves');
});

test('the old global model-mapping settings card and API surface are fully retired', () => {
  for (const relative of [
    'features/settings/ModelMappingsCard.tsx',
    'features/settings/model-mapping-utils.ts',
  ]) {
    assert.equal(existsSync(join(srcRoot, relative)), false, `retired file still exists: ${relative}`);
  }

  const settingsPage = stripComments(read('features/settings/SettingsPage.tsx'));
  assert.equal(settingsPage.includes('ModelMappingsCard'), false, 'settings page still mounts the global mapping card');
  assert.equal(settingsPage.includes('api.modelMappings'), false, 'settings page still fetches global mappings');
  assert.equal(settingsPage.includes('MODEL_MAPPINGS_QUERY_KEY') || settingsPage.includes('MODEL_MAPPINGS'), false);
  assert.equal(settingsPage.includes("key: 'mappings'"), false, 'settings summary no longer counts global mappings');
  assert.ok(settingsPage.includes('<SchedulerCard />') && settingsPage.includes('<AppearanceCard />'));

  for (const language of ['zh-CN', 'en-US']) {
    const raw = locale(language, 'settings');
    assert.equal(raw.mappings, undefined, `${language}: obsolete settings.mappings block still present`);
    assert.equal(raw.layout.status.mappings, undefined, `${language}: obsolete settings stat still present`);
    assert.equal(typeof raw.layout.status.issues, 'string');
    assert.equal(/名称映射|model name mappings/i.test(JSON.stringify(raw.tabs)), false, `${language}: tabs still mention global mappings`);
  }

  const endpoints = stripComments(read('api/endpoints.ts'));
  for (const legacy of ['modelMappings:', 'createModelMapping:', 'updateModelMapping:', 'deleteModelMapping:']) {
    assert.equal(endpoints.includes(legacy), false, `retired global endpoint still present: ${legacy}`);
  }
  assert.equal(endpoints.includes('${ADMIN}/model-mappings'), false, 'retired global endpoint path still present');

  const types = read('api/types.ts');
  assert.equal(/\bModelNameMapping\b/.test(types), false, 'retired ModelNameMapping type still present');
  assert.equal(/\bModelNameMappingList\b/.test(types), false, 'retired ModelNameMappingList type still present');

  // The new page is the only mapping surface: no old-modelMappings API usage remains in src.
  const leftovers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(path) && !path.includes(`${join('src', 'locales')}`)) {
        const content = stripComments(readFileSync(path, 'utf8'));
        if (/\bapi\.(?:modelMappings|createModelMapping|updateModelMapping|deleteModelMapping)\b/.test(content)) {
          leftovers.push(path.slice(srcRoot.length + 1));
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(leftovers, [], 'retired global mapping API calls still referenced');
});

test('the new page is registered in the UI kit and only uses the approved antd feature directory', async () => {
  const { ROUTE_KITS } = await import('../src/app/ui-kit.ts');
  const entries = ROUTE_KITS.filter((item) => item.file.startsWith('features/key-model-mappings'));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].route, '/key-model-mappings');
  assert.equal(entries[0].kit, 'antd');
  // Every page file under the feature directory is covered by the one route registration.
  const pageFiles = listFeatureFiles(featureDir).filter((path) => /Page\.tsx$/.test(path));
  assert.equal(pageFiles.length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allowedModelRules,
  buildInflightCounts,
  buildSourceNameIndex,
  clampPage,
  hasKeyLimits,
  inflightCountFor,
  isSourceLimited,
  keySearchText,
  pageRange,
  sourceNamesOf,
  type KeyRowLike,
} from '../src/features/keys/key-row.ts';

// FR-UI-014: distribution key table follows the reference API key list —
// name and scope, key, concurrency, usage limit, created, enabled switch and actions.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function locale(language: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'keys.json'), 'utf8'));
}

function key(overrides: Partial<KeyRowLike> = {}): KeyRowLike {
  return {
    id: 1,
    name: 'demo-key',
    prefix: 'sk-demo',
    enabled: true,
    maxRpm: 0,
    maxInflight: 0,
    budgetMicro: null,
    maxRequestMicro: null,
    ...overrides,
  };
}

const sources = {
  sites: [
    {
      id: 10,
      name: 'WorkBuddy 国内版',
      accounts: [{ id: 20, name: '主账号', tokens: [{ id: 30, name: '上游 Key A' }] }],
    },
    { id: 11, name: 'Qoder 国际版', accounts: [] },
  ],
};

test('source names resolve in site, account and upstream key order and keep unknown ids', () => {
  const index = buildSourceNameIndex(sources);
  assert.deepEqual(sourceNamesOf(key({ siteIds: [10, 11], accountIds: [20], tokenIds: [30, 99] }), index), [
    'WorkBuddy 国内版',
    'Qoder 国际版',
    '主账号',
    '上游 Key A',
    '#99',
  ]);
  assert.deepEqual(
    sourceNamesOf(key({ sourceRules: { site: ['vip'], account: [], token: [' '] } }), index),
    ['vip'],
  );
  assert.equal(isSourceLimited(key()), false);
  assert.equal(isSourceLimited(key({ tokenIds: [30] })), true);
  assert.deepEqual(buildSourceNameIndex(undefined), { site: new Map(), account: new Map(), token: new Map() });
});

test('the limited filter counts quota, rate window, RPM and concurrency limits only', () => {
  assert.equal(hasKeyLimits(key()), false);
  assert.equal(hasKeyLimits(key({ budgetMicro: 0 })), true);
  assert.equal(hasKeyLimits(key({ maxRequestMicro: 100 })), true);
  assert.equal(hasKeyLimits(key({ maxRpm: 60 })), true);
  assert.equal(hasKeyLimits(key({ maxInflight: 3 })), true);
  assert.equal(hasKeyLimits(key({ minRate: 0.5 })), true);
  assert.equal(hasKeyLimits(key({ maxRate: 2 })), true);
  // Scope and source restrictions are not usage limits.
  assert.equal(hasKeyLimits(key({ siteIds: [10], scope: { mode: 'allow', allow: ['gpt-5'] } })), false);
});

test('search text covers name, prefix, source names and model rules', () => {
  const index = buildSourceNameIndex(sources);
  const row = key({
    siteIds: [11],
    scope: { mode: 'allow', allow: ['DeepSeek-V4'], exclude: ['gpt-4o'] },
  });
  const text = keySearchText(row, sourceNamesOf(row, index));
  for (const needle of ['demo-key', 'sk-demo', 'qoder', 'deepseek-v4', 'gpt-4o']) {
    assert.ok(text.includes(needle), `search text missing ${needle}: ${text}`);
  }
  assert.deepEqual(allowedModelRules(row), ['DeepSeek-V4']);
  assert.deepEqual(allowedModelRules(key({ models: ['legacy-model'] })), ['legacy-model']);
  assert.deepEqual(allowedModelRules(key({ scope: { mode: 'all', allow: ['ignored'] } })), []);
});

test('paging helpers clamp pages and report the visible range', () => {
  assert.equal(clampPage(0, 5), 1);
  assert.equal(clampPage(9, 5), 5);
  assert.equal(clampPage(3, 5), 3);
  assert.equal(clampPage(Number.NaN, 0), 1);
  assert.deepEqual(pageRange(0, 1, 20), { start: 0, end: 0 });
  assert.deepEqual(pageRange(7, 1, 20), { start: 1, end: 7 });
  assert.deepEqual(pageRange(45, 2, 20), { start: 21, end: 40 });
  assert.deepEqual(pageRange(45, 3, 20), { start: 41, end: 45 });
});

test('actual concurrency keeps unavailable unknown and treats absence in a valid snapshot as real zero', () => {
  const unknown = buildInflightCounts(null);
  assert.equal(unknown, null);
  assert.equal(inflightCountFor(unknown, 1), null);
  assert.equal(buildInflightCounts(undefined), null);

  const idle = buildInflightCounts([]);
  assert.ok(idle);
  assert.equal(inflightCountFor(idle, 1), 0);

  const live = buildInflightCounts([
    { keyId: 1, inflight: 3 },
    { keyId: 2, inflight: 0 },
    { keyId: 3, inflight: -1 },
    { keyId: 4.5, inflight: 2 },
  ]);
  assert.ok(live);
  assert.equal(inflightCountFor(live, 1), 3);
  assert.equal(inflightCountFor(live, 2), 0);
  assert.equal(inflightCountFor(live, 9), 0);
  assert.equal(inflightCountFor(live, 3), 0);
  assert.equal(inflightCountFor(live, 4), 0);
});

test('key table renders the reference columns, per-row switch and data-page shell', () => {
  const source = readFileSync(join(srcRoot, 'features/keys/KeysPage.tsx'), 'utf8');
  for (const token of [
    "key: 'name'",
    "key: 'secret'",
    "key: 'concurrency'",
    "key: 'inflight'",
    "key: 'quota'",
    "key: 'createdAt'",
    "key: 'enabled'",
    "key: 'actions'",
    'className="mh-key-scope-line"',
    // FR-UX-019: the page shares the /requests full-screen data-page skeleton.
    'className="mh-dp-page mh-key-list"',
    'className="mh-dp-filters mh-key-filters"',
    'className="mh-dp-toolbar-right"',
    'className="mh-dp-panel"',
    'className="mh-key-heading"',
    'className="mh-key-status"',
    '<Segmented',
    'state === status',
    'value={status}',
    'onChange={(value) => changeStatus(value)}',
    "t('page.summary'",
    'alwaysShow: true',
    'Typography.Title',
    "value: 'expired', label: t('filter.status.expired'), count: counts.expired",
    'className="mh-dp-table-scroll"',
    'className="mh-dp-table-footer"',
    '<PageToolbar>',
    '<Switch',
    '<Popover',
    '<InputNumber',
    'dataSource={pagedKeys}',
    'pagination={false}',
    'scroll={{ x: 1226',
    "t('table.nameScope')",
    "t('table.secret')",
    "t('table.concurrency')",
    "t('table.inflight')",
    "t('table.quota')",
    "t('table.createdAt')",
    "t('table.expires'",
    "t('list.times.lastUsed')",
    "t('table.enabled')",
    "t('actions.copySecret')",
    "t('footer.authHint')",
    "t('footer.rules')",
    "t('footer.pageIndicator'",
    "t('filter.resultCount'",
    'refetchInterval: 3000',
    'refetchIntervalInBackground: false',
    "buildInflightCounts(inflightQuery.data?.items)",
    "inflightQuery.isError ? null",
    "inflightCountFor(inflightCounts, key.id)",
    'void inflightQuery.refetch()',
  ]) {
    assert.ok(source.includes(token), `key table missing ${token}`);
  }
  for (const removed of [
    'rowSelection',
    'is-checked',
    'list.batch',
    'stats.',
    "t('table.scope')",
    'scroll={{ x: 1124 }}',
    'scroll={{ x: 1142',
    'MetricCard',
    // The old page header, toolbar and panel are replaced by the shared data-page shell.
    'mh-keys-page',
    'mh-keys-toolbar',
    'mh-keys-table-panel',
    'mh-keys-table-footer',
    'mh-keys-row',
    "t('header.counts'",
  ]) {
    assert.equal(source.includes(removed), false, `key table still has old layout marker ${removed}`);
  }
});

test('actual concurrency uses the dedicated read-only snapshot endpoint and never replaces the full list query', () => {
  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  const types = readFileSync(join(srcRoot, 'api/types.ts'), 'utf8');
  const page = readFileSync(join(srcRoot, 'features/keys/KeysPage.tsx'), 'utf8');
  assert.ok(
    endpoints.includes(
      "keyInflight: () => get<KeyInflightSnapshot>(`${ADMIN}/downstream-keys/inflight`)",
    ),
  );
  assert.ok(types.includes('items: KeyInflightItem[] | null;'));
  assert.ok(page.includes("queryKey: ['keys', 'inflight']"));
  assert.ok(page.includes('queryFn: api.keyInflight'));
  assert.ok(page.includes("queryKey: ['keys', 'list'], queryFn: api.listKeys"));
  assert.equal(
    page.includes("queryKey: ['keys', 'list'], queryFn: api.listKeys, refetchInterval"),
    false,
    'the full list must not be polled for the live concurrency column',
  );
});

test('key rows open details while switches, menus and icon buttons keep their own click', () => {
  const source = readFileSync(join(srcRoot, 'features/keys/KeysPage.tsx'), 'utf8');
  for (const token of [
    'onRow={(key) => ({',
    "role: 'button'",
    "t('table.openDetail'",
    "event.key === 'Enter' || event.key === ' '",
    "target?.closest('button, a, input, label, [role=\"menuitem\"]')",
    "t('table.toggleEnabled'",
    "t('table.deleteKey'",
    "onClick={() => openTypedConfirm('delete', key)}",
    'onClick={() => void copySecret(key)}',
    'rowClassName={(key) => `mh-dp-row',
  ]) {
    assert.ok(source.includes(token), `key table interaction missing ${token}`);
  }
  const css = readFileSync(join(srcRoot, 'styles.css'), 'utf8');
  for (const token of [
    '.mh-dp-page',
    '.mh-dp-filters',
    '.mh-dp-panel',
    '.mh-dp-table-scroll',
    '.mh-dp-row',
    '.mh-dp-row.is-detail > td',
    '.mh-dp-table-footer',
    '.mh-dp-page-jump',
    '.mh-key-scope-line',
    '.mh-key-scope-text',
    '.mh-key-prefix',
  ]) {
    assert.ok(css.includes(token), `key table style missing ${token}`);
  }
  assert.equal(css.includes('.mh-keys-row.is-checked'), false, 'selection highlight should be gone');
});

test('reference key table labels exist in both languages and superseded keys are removed', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const dictionary = locale(language);
    for (const key of [
      'nameScope',
      'secret',
      'concurrency',
      'inflight',
      'quota',
      'createdAt',
      'enabled',
      'more',
      'openDetail',
      'toggleEnabled',
      'deleteKey',
      'moreActions',
    ]) {
      assert.equal(typeof dictionary.table[key], 'string', `${language}: missing table.${key}`);
      assert.ok(dictionary.table[key].trim().length > 0, `${language}: empty table.${key}`);
    }
    assert.equal('scope' in dictionary.table, false, `${language}: obsolete table.scope remains`);
    assert.equal('stats' in dictionary, false, `${language}: obsolete stats block remains`);
    assert.equal('batch' in dictionary.list, false, `${language}: obsolete list.batch block remains`);
    // The page header is gone: the shell breadcrumb names the page and the count pill
    // reports the filtered result count instead.
    assert.equal('header' in dictionary, false, `${language}: obsolete header block remains`);
    assert.equal(typeof dictionary.filter.resultCount, 'string', `${language}: filter.resultCount`);
    assert.equal('subtitle' in dictionary.page, false, `${language}: obsolete page.subtitle remains`);
    for (const key of ['all', 'active', 'disabled', 'expired', 'limited', 'revoked']) {
      assert.equal(typeof dictionary.filter.status[key], 'string', `${language}: filter.status.${key}`);
    }
    for (const key of ['authHint', 'rules', 'rulesTitle', 'summary', 'prev', 'next', 'pageIndicator']) {
      assert.equal(typeof dictionary.footer[key], 'string', `${language}: footer.${key}`);
    }
    assert.equal(typeof dictionary.actions.copySecret, 'string', `${language}: actions.copySecret`);
    assert.equal(typeof dictionary.list.budget.used, 'string', `${language}: list.budget.used`);
    assert.equal(typeof dictionary.list.budget.unlimited, 'string', `${language}: list.budget.unlimited`);
    assert.equal(typeof dictionary.list.inflightHint, 'string', `${language}: list.inflightHint`);
    assert.ok(dictionary.list.inflightHint.includes('—'), `${language}: unknown marker must be explained`);
  }
  assert.equal(locale('zh-CN').table.nameScope, '名称与范围');
  assert.equal(locale('en-US').table.nameScope, 'Name and scope');
  assert.equal(locale('zh-CN').table.concurrency, '并发上限');
  assert.equal(locale('zh-CN').table.inflight, '并发');
  assert.equal(locale('en-US').table.inflight, 'In-flight');
  assert.ok(locale('zh-CN').list.inflightHint.includes('3 秒'));
});

test('issuing a key closes the editor with a toast and never reopens a secret dialog', () => {
  const source = readFileSync(join(srcRoot, 'features/keys/KeysPage.tsx'), 'utf8');
  const modals = readFileSync(join(srcRoot, 'features/keys/KeysModals.tsx'), 'utf8');
  assert.equal(source.includes("kind: 'created'"), false, 'creation must not enter the secret dialog');
  assert.equal(modals.includes("'created'"), false, 'the created secret kind is gone');
  const start = source.indexOf('const handleSave = async');
  const end = source.indexOf('const reloadEditingKey', start);
  const save = source.slice(start, end);
  assert.ok(save.includes('await api.createKey(draft)'), 'creation still calls the issue API');
  assert.equal(save.includes('setSecretState'), false, 'creation must not store the issued secret for a modal');
  assert.ok(save.includes("message.success(t('messages.created'))"), 'creation reports success with a toast');
  assert.ok(save.includes('setEditor(null)'), 'creation closes the editor');
  for (const language of ['zh-CN', 'en-US']) {
    const dictionary = locale(language);
    assert.equal(typeof dictionary.messages.created, 'string', `${language}: messages.created`);
    assert.ok(dictionary.messages.created.trim().length > 0, `${language}: messages.created is empty`);
    assert.equal(dictionary.secret.title.created, undefined, `${language}: obsolete created dialog title remains`);
  }
});

test('key copy uses the shared fallback and reveals the secret when copying is denied', () => {
  const source = readFileSync(join(srcRoot, 'features/keys/KeysPage.tsx'), 'utf8');
  const modals = readFileSync(join(srcRoot, 'features/keys/KeysModals.tsx'), 'utf8');
  assert.ok(source.includes("import { copyText } from '@/lib/clipboard';"));
  assert.ok(source.includes('if (await copyText(result.secret))'), 'the list copy button awaits the shared helper');
  assert.ok(
    source.includes("setSecretState({ kind: 'revealed', name: key.name, secret: result.secret })"),
    'a denied copy opens the reveal dialog so the secret can still be copied by hand',
  );
  assert.equal(source.includes('navigator.clipboard'), false, 'no raw Clipboard API call remains in the list');
  assert.ok(modals.includes('if (await copyText(secret))'), 'the secret dialog copy button uses the shared helper');
  assert.equal(modals.includes('navigator.clipboard'), false, 'no raw Clipboard API call remains in the dialog');
  assert.ok(modals.includes('area.focus('), 'the revealed secret is focused for manual copy');
  assert.ok(modals.includes('area.select()'), 'the revealed secret is fully selected for manual copy');
});

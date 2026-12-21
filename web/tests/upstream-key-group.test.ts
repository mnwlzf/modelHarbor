import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mergeTokenRow,
  tokenGroupDeleted,
} from '../src/features/upstream/management-display.ts';

// FR-UP-043 / FR-UI-012: deleted upstream groups stay visibly distinct from keys that
// simply have no group, and a status write is applied to the row before refetch completes.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const source = (relative: string): string => readFileSync(join(srcRoot, relative), 'utf8');
const dictionary = (language: string): Record<string, any> =>
  JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'upstream.json'), 'utf8'));

test('a group id with no resolved group is marked deleted, an ungrouped key is not', () => {
  assert.equal(tokenGroupDeleted({ groupId: 7, groupName: '' }), true);
  assert.equal(tokenGroupDeleted({ groupId: 7, groupDeleted: true }), true);
  assert.equal(tokenGroupDeleted({ groupId: 7, groupName: 'vip' }), false);
  assert.equal(tokenGroupDeleted({ groupId: 7, groupDeleted: false, groupName: 'vip' }), false);
  assert.equal(tokenGroupDeleted({ groupId: null }), false);
  assert.equal(tokenGroupDeleted({}), false);
  assert.equal(tokenGroupDeleted(null), false);
});

test('a returned token patch flips enabled immediately and keeps enriched fields', () => {
  const rows = [
    { id: 1, enabled: true, groupId: 7, groupName: 'vip', groupRate: 1.5, quota: 12, groupDeleted: true },
    { id: 2, enabled: false, groupName: 'other' },
  ];
  const next = mergeTokenRow(rows, { id: 1, enabled: false });
  assert.notEqual(next, rows);
  assert.equal(next[0].enabled, false);
  assert.equal(next[0].groupName, 'vip');
  assert.equal(next[0].groupRate, 1.5);
  assert.equal(next[0].quota, 12);
  assert.equal(next[0].groupDeleted, true);
  assert.equal(next[1], rows[1]);
  assert.equal(mergeTokenRow(rows, { id: 99, enabled: false }), rows);
});

test('the account key table shrinks the key column and wraps the full group name', () => {
  const page = source('features/upstream/AccountsPage.tsx');
  const start = page.indexOf("title: t('token.table.group')");
  const end = page.indexOf('title: t(\'token.table.quota\')', start);
  const groupColumn = page.slice(start, end);
  assert.ok(start > 0 && end > start, 'group column source block not found');
  assert.ok(groupColumn.includes('width: 152'), 'group column should use the wider 152px budget');
  assert.equal(groupColumn.includes('ellipsis: true'), false, 'group names must not be clipped');
  assert.ok(groupColumn.includes('tokenGroupDeleted(token)'), 'deleted groups need an explicit branch');
  assert.ok(groupColumn.includes("t('token.table.groupDeleted')"), 'deleted groups need the visible label');
  const nameColumn = page.slice(
    page.indexOf("title: t('sitePage.table.key')"),
    page.indexOf("title: t('token.table.group')"),
  );
  assert.ok(nameColumn.includes('width: 150'), 'the key column should be narrower (150px)');
  assert.ok(page.includes('scroll={{ x: 860 }}'), 'the table horizontal floor stays unchanged');

  const css = source('features/upstream/site-keys.css');
  const groupCss = css.slice(css.indexOf('.mh-sk-groupname {'), css.indexOf('.mh-sk-rate {'));
  assert.ok(groupCss.includes('white-space: normal'));
  assert.ok(groupCss.includes('overflow-wrap: anywhere'));
  assert.equal(css.slice(css.indexOf('.mh-sk-groupcell {'), css.indexOf('.mh-sk-quota {')).includes('text-overflow: ellipsis'), false);
  assert.ok(css.includes('.mh-sk-groupdel.ant-tag'));
});

test('status writes are merged into the token cache before invalidation refetch', () => {
  const page = source('features/upstream/AccountsPage.tsx');
  assert.ok(page.includes('mergeAccountTokenCache(queryClient, result.token)'));
  assert.ok(page.includes('const [editingTokenId, setEditingTokenId] = useState<number | null>(null)'));
  assert.ok(page.includes('const editingToken = editingTokenId === null ? null : tokenById.get(editingTokenId) ?? null'));
  assert.ok(page.includes('const modelsToken = modelsTokenId === null ? null : tokenById.get(modelsTokenId) ?? null'));
  assert.equal(page.includes('useState<UpstreamToken | null>'), false, 'selected rows must not keep stale token snapshots');

  const modal = source('features/upstream/TokenFormModal.tsx');
  assert.ok(modal.includes('mergeAccountTokenCache(queryClient, result.token)'));
  const models = source('features/upstream/TokenModelsDrawer.tsx');
  assert.ok(models.includes('queryClient.setQueryData(upstreamQueryKeys.tokenModels(tokenId), data)'));
  const shared = source('features/upstream/shared.tsx');
  assert.ok(shared.includes('export function mergeAccountTokenCache('));
});

test('deleted-group wording and row labels exist in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const table = dictionary(language).token.table;
    for (const key of ['group', 'groupRate', 'groupDeleted', 'groupDeletedHint']) {
      assert.equal(typeof table[key], 'string', `${language}: token.table.${key}`);
      assert.ok(table[key].trim().length > 0, `${language}: empty token.table.${key}`);
    }
  }
  assert.equal(dictionary('zh-CN').token.table.groupDeleted, '分组已删除');
});

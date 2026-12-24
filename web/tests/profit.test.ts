import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ProfitMarginReport, ProfitRules } from '../src/api/types.ts';
import {
  buildProfitConnection, PROFIT_CONNECTION_DEFAULTS, resolveProfitRange, sameRules,
} from '../src/features/profit/profit-utils.ts';
import {
  decAdd, decFixed, formatPercentOf, formatScaled, formatUsd, parseDec, percentage, scaledRound, ZERO,
} from '../src/features/profit/profit-decimal.ts';
import { computeMarginMetrics, paginate, revenueRowScope } from '../src/features/profit/profit-margin.ts';

test('profit decimal arithmetic is exact, never uses floats for money, and never turns unknown into zero', () => {
  const tiny = parseDec('0.30000000000000000001');
  const half = parseDec('0.50');
  assert.ok(tiny && half);
  const sum = decAdd(tiny, half);
  assert.equal(formatScaled(scaledRound(sum, 20), 20, false), '0.80000000000000000001');
  assert.equal(formatUsd(parseDec('4.7608605895'), 4), '$4.7609');
  assert.equal(formatUsd(parseDec('0'), 4), '$0.0000');
  assert.equal(formatUsd(parseDec('-1.23456'), 4), '-$1.2346');
  assert.equal(formatUsd(null, 4), '—');
  assert.equal(formatUsd(parseDec('not-a-number'), 4), '—');
  assert.equal(decFixed(parseDec('123456789.123456789012'), 10), '123456789.1234567890');
  assert.equal(formatPercentOf(null, ZERO), '—');
  assert.ok(Math.abs((percentage(parseDec('2.4101915264'), parseDec('2.50857768')) ?? 0) - 96.07801048441122) < 1e-9);
});

test('profit connection input collects key fields and never sends an empty password', () => {
  assert.equal(buildProfitConnection({}), undefined);
  assert.deepEqual(buildProfitConnection({
    host: ' db.example ', database: ' sub2api ', username: ' read ', password: '',
  }), {
    host: 'db.example', database: 'sub2api', username: 'read',
    port: PROFIT_CONNECTION_DEFAULTS.port,
    sslMode: PROFIT_CONNECTION_DEFAULTS.sslMode,
    connectTimeoutSeconds: PROFIT_CONNECTION_DEFAULTS.connectTimeoutSeconds,
  });
  const edited = buildProfitConnection({
    host: 'db.example', port: 5433, database: 'sub2api', username: 'read',
    password: 'p@ss word', sslMode: 'require', connectTimeoutSeconds: 2,
  });
  assert.deepEqual(edited, {
    host: 'db.example', port: 5433, database: 'sub2api', username: 'read',
    password: 'p@ss word', sslMode: 'require', connectTimeoutSeconds: 2,
  });
  const kept = buildProfitConnection({ host: 'db.example', database: 'sub2api', username: 'read' });
  assert.equal(kept !== undefined && 'password' in kept, false, 'blank password must keep the saved one');
});

test('profit rules equality ignores ordering of user rules and key mappings', () => {
  const base: ProfitRules = {
    groupIds: ['12', '52'], excludedGroupIds: [], excludedUsers: [{ groupId: '12', userId: '8' }],
    keyAccounts: [{ keyId: '1', accountId: '31752' }, { keyId: '2', accountId: '31751' }],
  };
  assert.equal(sameRules(base, {
    ...base, excludedUsers: [{ groupId: '12', userId: '8' }], keyAccounts: [...base.keyAccounts].reverse(),
  }), true);
  assert.equal(sameRules(base, { ...base, excludedUsers: [] }), false);
  assert.equal(sameRules(base, { ...base, keyAccounts: [{ keyId: '1', accountId: '31752' }] }), false);
});

function money(value: string | null) {
  return value;
}

function reportFixture(): ProfitMarginReport {
  const day = '2026-12-21';
  return {
    status: 'ok',
    window: { start: day, end: day, days: 1, timeZone: 'Asia/Shanghai' },
    scope: {
      groupIds: ['12', '52'], excludedGroupIds: ['52'], excludedUsers: [{ groupId: '12', userId: '8' }],
      keyAccounts: [{ keyId: '1', accountId: '101' }, { keyId: '2', accountId: '102' }],
    },
    keys: [
      { keyId: '1', name: 'Key One', enabled: true, accounts: [{ accountId: '101', accountName: 'acct-one', platform: 'openai', status: 'active', deleted: false }] },
      { keyId: '2', name: 'Key Two', enabled: true, accounts: [{ accountId: '102', accountName: 'acct-two', platform: 'deepseek', status: 'active', deleted: false }] },
      { keyId: '3', name: 'Key Three', enabled: true, accounts: [] },
    ],
    costs: [
      { day, keyId: '1', model: 'model-a', siteId: '1', siteName: 'site-one', accountId: '11', accountName: 'a1', status: 'confirmed', confirmedUsd: money('0.12'), count: 3 },
      { day, keyId: '1', model: 'model-a', siteId: '1', siteName: 'site-one', accountId: '11', accountName: 'a1', status: 'pending', confirmedUsd: null, count: 2 },
      { day, keyId: '2', model: 'model-b', siteId: '2', siteName: 'site-two', accountId: '22', accountName: 'a2', status: 'confirmed', confirmedUsd: money('0.30'), count: 5 },
      { day, keyId: '3', model: 'model-c', siteId: '3', siteName: 'site-three', accountId: '33', accountName: 'a3', status: 'confirmed', confirmedUsd: money('0.02'), count: 1 },
    ],
    probes: { confirmedUsd: '0.05', confirmedCount: 2, unpricedCount: 1, sites: [{ siteId: '9', siteName: 'probe-site', confirmedUsd: '0.05', count: 2 }] },
    revenueRows: [
      { day, keyId: '1', accountId: '101', accountName: 'acct-one', groupId: '12', groupName: 'Stable', userId: '7', model: 'model-a', requests: 2, amountUsd: money('0.30') },
      { day, keyId: '1', accountId: '101', accountName: 'acct-one', groupId: '12', groupName: 'Stable', userId: '8', model: 'model-a', requests: 1, amountUsd: money('1.25') },
      { day, keyId: '2', accountId: '102', accountName: 'acct-two', groupId: '12', groupName: 'Stable', userId: '7', model: 'model-b', requests: 4, amountUsd: money('0.50') },
      { day, keyId: '2', accountId: '102', accountName: 'acct-two', groupId: '52', groupName: 'Student', userId: '7', model: 'model-b', requests: 1, amountUsd: money('4.10') },
      { day, keyId: '2', accountId: '102', accountName: 'acct-two', groupId: '99', groupName: 'Not counted', userId: '7', model: 'model-b', requests: 1, amountUsd: money('9') },
    ],
    evidence: {
      requestRows: 11, confirmedRows: 9, pendingRows: 2, unmatchableRows: 0, otherUnknownRows: 0, unseededRows: 0,
      notApplicableRows: 0, probeConfirmedRows: 2, probeUnpricedRows: 1,
    },
    totals: {
      attributedRevenueUsd: '0.8', excludedUsd: '14.35', excludedByGroupUsd: '13.1', excludedByUserUsd: '1.25',
      requestConfirmedCostUsd: '0.44', probeConfirmedCostUsd: '0.05', confirmedCostUsd: '0.49', confirmedMarginUsd: '0.31',
    },
    archive: { mode: 'live', archivedDays: [], liveDays: [day], missingDays: [] },
  };
}

test('Margin Lens draft recomputes exclusions exactly while cost stays fixed and unknown stays unknown', () => {
  const report = reportFixture();
  const metrics = computeMarginMetrics(report, report.scope);
  assert.equal(formatUsd(metrics.revenue, 4), '$0.8000');
  assert.equal(formatUsd(metrics.excludedByGroup, 4), '$13.1000');
  assert.equal(formatUsd(metrics.excludedByUser, 4), '$1.2500');
  assert.equal(formatUsd(metrics.excluded, 4), '$14.3500');
  assert.equal(formatUsd(metrics.requestCost, 4), '$0.4400');
  assert.equal(formatUsd(metrics.probeCost, 4), '$0.0500');
  assert.equal(formatUsd(metrics.cost, 4), '$0.4900');
  assert.equal(formatUsd(metrics.margin, 4), '$0.3100');
  assert.equal(metrics.requests, 6);
  assert.equal(metrics.keys[0].evidence.confirmed, 3);
  assert.equal(metrics.keys[0].evidence.unknown, 2);
  assert.equal(metrics.evidence.confirmed, 11);
  assert.equal(metrics.evidence.unknown, 3);
  assert.equal(metrics.evidence.coverage, 11 / 14 * 100);
  assert.equal(formatPercentOf(metrics.margin, metrics.revenue), '38.75%');
  assert.deepEqual(metrics.keys.map((key) => [key.key.keyId, formatUsd(key.revenue, 4), formatUsd(key.cost, 4), formatUsd(key.margin, 4)]), [
    ['1', '$0.3000', '$0.1200', '$0.1800'],
    ['2', '$0.5000', '$0.3000', '$0.2000'],
    ['3', '—', '$0.0200', '—'],
  ]);
  assert.equal(metrics.unmappedKey, true);
  assert.deepEqual(metrics.sites.map((site) => [site.siteName, formatUsd(site.cost, 4)]), [
    ['site-two', '$0.3000'], ['site-one', '$0.1200'], ['probe-site', '$0.0500'], ['site-three', '$0.0200'],
  ]);
  assert.equal(formatUsd(metrics.modelsAll.find((model) => model.id === 'model-c')?.margin ?? null, 4), '-$0.0200');
  assert.equal(formatUsd(metrics.modelsByKey['3'].find((model) => model.id === 'model-c')?.margin ?? null, 4), '—');
  assert.equal(metrics.modelsByKey['1'].length, 1, 'a key view only shows its own model costs and revenue');
  assert.equal(metrics.modelsByKey['1'][0].evidence.unknown, 2);
  const allUser7 = metrics.usersAll.find((row) => row.groupId === '12' && row.userId === '7');
  assert.equal(formatUsd(allUser7?.amount ?? null, 4), '$0.8000');
  assert.equal(allUser7?.requests, 6);
  assert.equal(metrics.usersAll.find((row) => row.groupId === '12' && row.userId === '8')?.state, 'user-out');
  assert.equal(metrics.usersAll.find((row) => row.groupId === '52')?.state, 'group-out');

  // What-if: 恢复被排除用户只增加收入，成本不变。
  const restored = computeMarginMetrics(report, { ...report.scope, excludedUsers: [] });
  assert.equal(formatUsd(restored.revenue, 4), '$2.0500');
  assert.equal(formatUsd(restored.margin, 4), '$1.5600');
  assert.equal(formatUsd(restored.cost, 4), '$0.4900');
  assert.equal(formatUsd(restored.excludedByUser, 4), '$0.0000');

  // 整组未计入时，用户规则金额不会重复扣减。
  const onlyStable = computeMarginMetrics(report, { ...report.scope, groupIds: ['12'], excludedGroupIds: [], excludedUsers: [{ groupId: '12', userId: '8' }, { groupId: '52', userId: '7' }] });
  assert.equal(formatUsd(onlyStable.revenue, 4), '$0.8000');
  assert.equal(formatUsd(onlyStable.excludedByGroup, 4), '$13.1000');
  assert.equal(formatUsd(onlyStable.excludedByUser, 4), '$1.2500');
  assert.equal(onlyStable.usersAll.find((row) => row.groupId === '52')?.state, 'group-out');

  // 未知收入不补 0，也不抹掉已确认成本。
  const withUnknown = reportFixture();
  withUnknown.revenueRows.push({ day: '2026-12-21', keyId: '1', accountId: '101', accountName: 'acct-one', groupId: '12', groupName: 'Stable', userId: '9', model: 'model-a', requests: 2, amountUsd: null });
  const unknown = computeMarginMetrics(withUnknown, withUnknown.scope);
  assert.equal(unknown.revenue, null);
  assert.equal(unknown.margin, null);
  assert.equal(formatUsd(unknown.cost, 4), '$0.4900');
  assert.equal(unknown.keys[0].revenue, null);
  assert.equal(unknown.keys[1].revenue !== null, true, 'other mapped key revenue remains known');
});

// 回归：添加分组不再把卡片插到目录上方导致弹窗翻滚。目录在选择弹层内固定高度滚动，
// 点击只原地切换选中状态，不改变行顺序、不禁用行、不把选中卡片插入列表。
test('group picker stays in a fixed dialog and toggles rows in place without reflowing the dialog', () => {
  const dialog = readFileSync(new URL('../src/features/profit/ScopeDialog.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  assert.match(dialog, /import \{[^}]*\bModal\b[^}]*\} from 'antd';/);
  assert.ok(dialog.includes('className="mh-ml-gm-list"'), 'directory list uses the stable modal list');
  assert.ok(dialog.includes('role="listbox" aria-multiselectable="true"'), 'directory list is a multi-select listbox');
  assert.ok(dialog.includes('mh-ml-gm-row'), 'rows have their own stable layout class');
  assert.ok(dialog.includes('onClick={() => setGroupIncluded(group.id, !included)}'), 'clicking a row toggles inclusion in place');
  assert.ok(!dialog.includes('disabled={included}'), 'included rows must stay in place instead of being disabled');
  assert.ok(!dialog.includes('className="mh-ml-group-panel"'), 'the old inline picker below selected cards must be gone');
  assert.match(css, /\.mh-ml-gm-list \{[^}]*height:\s*min\(56vh,\s*460px\);[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/s);
  assert.ok(css.includes('.mh-ml-group-modal .ant-modal-content'), 'dialog is themed with semantic tokens');
  assert.ok(css.includes('.mh-ml-group-modal .ant-modal-body { padding: 0; }'), 'dialog body has no extra scroll padding');
});

test('deleted downstream groups stay in the profit directory and remain selectable', () => {
  const dialog = readFileSync(new URL('../src/features/profit/ScopeDialog.tsx', import.meta.url), 'utf8');
  const types = readFileSync(new URL('../src/api/types.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  const zh = JSON.parse(readFileSync(new URL('../src/locales/zh-CN/profit.json', import.meta.url), 'utf8')) as { scope: Record<string, string> };
  const en = JSON.parse(readFileSync(new URL('../src/locales/en-US/profit.json', import.meta.url), 'utf8')) as { scope: Record<string, string> };
  assert.match(types, /export interface ProfitDirectoryGroup \{[\s\S]*?deleted: boolean;[\s\S]*?\}/, 'directory groups expose the downstream deleted flag');
  assert.ok(dialog.includes('group?.deleted ? <em className="is-deleted">{t(\'scope.groupDeleted\')}</em> : null'), 'included groups keep a deleted marker');
  assert.ok(dialog.includes("group.deleted ? ` · ${t('scope.groupDeleted')}` : ''"), 'deleted groups stay selectable and are labelled in both pickers');
  assert.ok(zh.scope.groupDeleted && en.scope.groupDeleted, 'deleted group label exists in both languages');
  assert.ok(css.includes('em.is-deleted'), 'deleted marker has a visible semantic style');
});

// 回归：统计口径与排除改用居中 dialog（antd Modal），不再使用侧边抽屉；
// 头部/底部固定，仅弹窗主体滚动，内容超高时也不溢出视口。
test('profit scope editor is a centered dialog with fixed header and footer and a scrollable body', () => {
  const dialog = readFileSync(new URL('../src/features/profit/ScopeDialog.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  assert.ok(dialog.includes('<Modal open={open} onCancel={onClose} width={960} centered className="mh-ml-dialog"'), 'scope editor opens as a centered antd Modal');
  assert.ok(!dialog.includes('<Drawer'), 'scope editor no longer renders a Drawer');
  assert.ok(!/import \{[^}]*\bDrawer\b[^}]*\} from 'antd';/.test(dialog), 'Drawer is no longer imported');
  assert.match(css, /\.mh-ml-dialog \.ant-modal-content \{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*max-height:[^}]*\}/s);
  assert.match(css, /\.mh-ml-dialog \.ant-modal-body \{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/s);
  assert.match(css, /\.mh-ml-dialog \.ant-modal-header \{[^}]*flex:\s*none;/s);
  assert.match(css, /\.mh-ml-dialog \.ant-modal-footer \{[^}]*flex:\s*none;/s);
  assert.ok(!css.includes('.mh-ml-drawer'), 'old scope drawer styles are gone');
});

// 回归：/profit 属于 flush 全高路由，AppShell 的 Content 是 overflow:hidden。
// 页面根必须自己占满剩余高度并纵向滚动，子项不得被压缩，否则模型/用户贡献被裁掉且滚轮无效。
test('profit page root owns vertical scrolling inside the hidden flush app-shell content', () => {
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  const root = /\.mh-ml \{([^}]*)\}/s.exec(css)?.[1] ?? '';
  assert.match(root, /flex:\s*1 1 auto;/);
  assert.match(root, /min-height:\s*0;/);
  assert.match(root, /overflow-y:\s*auto;/);
  assert.match(root, /overflow-x:\s*hidden;/);
  assert.match(root, /overscroll-behavior:\s*contain;/);
  assert.match(css, /\.mh-ml > \* \{[^}]*flex:\s*none;[^}]*min-width:\s*0;[^}]*\}/s);
});

// 回归：/profit 与其它 flush 数据页共用应用壳 `.mh-content-flush` 的左右留白。
// 页面根自设 max-width + margin:0 auto 会在宽屏叠加第二层留白，改分辨率时两侧过渡区
// 与其它页面、页脚错位（金额与消费页同样约束）。
test('profit page root shares the flush shell gutters instead of capping its own width', () => {
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  const root = /\.mh-ml \{([^}]*)\}/s.exec(css)?.[1];
  assert.ok(root, '.mh-ml root rule exists');
  assert.doesNotMatch(root, /(?:^|[;\s])max-width\s*:/, 'page root must not cap width locally');
  assert.doesNotMatch(root, /(?:^|[;\s])margin(?:-[a-z]+)?\s*:/, 'page root must not add centering margins');
  assert.doesNotMatch(root, /(?:^|[;\s])padding-(?:left|right|inline)/, 'horizontal gutter belongs to the shell');
  const shell = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(shell, /\.mh-content-flush \{[^}]*--mh-flush-gutter:\s*clamp\(16px,\s*2\.5vw,\s*40px\);/s);
});

test('profit pagination clamps out-of-range pages and never drops or duplicates rows', () => {
  const rows = Array.from({ length: 23 }, (_, index) => index + 1);
  assert.deepEqual(paginate(rows, 1, 10), { items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], page: 1, pages: 3, pageSize: 10, total: 23, from: 1, to: 10 });
  assert.deepEqual(paginate(rows, 2, 10), { items: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20], page: 2, pages: 3, pageSize: 10, total: 23, from: 11, to: 20 });
  const last = paginate(rows, 3, 10);
  assert.deepEqual(last.items, [21, 22, 23]);
  assert.equal(last.from, 21);
  assert.equal(last.to, 23);
  assert.equal(paginate(rows, 99, 10).page, 3);
  assert.deepEqual(paginate(rows, 99, 10).items, last.items);
  assert.equal(paginate(rows, 0, 10).page, 1);
  assert.equal(paginate(rows, -2, 10).page, 1);
  assert.equal(paginate(rows, 2.9, 10).page, 2);
  assert.deepEqual(paginate([], 5, 10), { items: [], page: 1, pages: 1, pageSize: 10, total: 0, from: 0, to: 0 });
  assert.deepEqual(paginate(rows, 1, 30).items, rows);
  assert.throws(() => paginate(rows, 1, 0));
  assert.throws(() => paginate(rows, 1, 2.5));
});

// 回归：Key 台账不再占据主页面顶部，而是与模型贡献/用户贡献并列的独立 Tab；三者均有分页。
test('key ledger has its own default tab and all three profit views render the shared pager', () => {
  const page = readFileSync(new URL('../src/features/profit/ProfitPage.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  assert.match(page, /type ContributionTab = 'keys' \| 'models' \| 'users';/);
  assert.ok(page.includes("useState<ContributionTab>('keys')"), 'Key ledger is the default first tab');
  assert.ok(page.includes("t('tabs.keys')"), 'Key ledger tab is labeled and counted');
  assert.ok(page.includes("tab === 'keys' ? ("), 'Key ledger renders inside the tab stage, not above the tabs');
  assert.equal((page.match(/<Pager view=\{view\}/g) ?? []).length, 3, 'key, model and user views each render a pager');
  assert.match(page, /const KEY_PAGE_SIZE = 10;/);
  assert.match(page, /const MODEL_PAGE_SIZE = 10;/);
  assert.match(page, /const USER_PAGE_SIZE = 10;/);
  assert.match(css, /\.mh-ml-key-scroll \{[^}]*overflow-y:\s*hidden;[^}]*\}/s);
  assert.ok(!css.includes('max-height: 318px'), 'the old fixed-height inner scroll area is gone');
  assert.match(css, /\.mh-ml-pager \{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between;/s);
});

// FR-BILL-048: 指定业务日（profitDay）单日查看；非法/未来日期忽略并退回预设。
test('profit range resolves a specific business day and falls back to presets', () => {
  const today = '2026-12-23';
  const q = (s: string) => new URLSearchParams(s);
  assert.deepEqual(resolveProfitRange(q(''), today), { preset: 'today', start: today, end: today });
  assert.deepEqual(resolveProfitRange(q('profitDay=2026-12-18'), today), { preset: 'day', start: '2026-12-18', end: '2026-12-18' });
  assert.deepEqual(resolveProfitRange(q('profitPreset=30d&profitDay=2026-12-18'), today), { preset: 'day', start: '2026-12-18', end: '2026-12-18' });
  assert.deepEqual(resolveProfitRange(q('profitPreset=7d'), today), { preset: '7d', start: '2026-12-17', end: '2026-12-23' });
  assert.deepEqual(resolveProfitRange(q('profitPreset=30d'), today), { preset: '30d', start: '2026-11-24', end: '2026-12-23' });
  assert.deepEqual(resolveProfitRange(q('profitDay=2026-12-24&profitPreset=7d'), today), { preset: '7d', start: '2026-12-17', end: '2026-12-23' }, 'future day ignored');
  assert.deepEqual(resolveProfitRange(q('profitDay=2026-02-30'), today), { preset: 'today', start: today, end: today }, 'invalid calendar day ignored');
  assert.deepEqual(resolveProfitRange(q('profitDay=2026-12-23'), today), { preset: 'day', start: today, end: today });
  assert.deepEqual(resolveProfitRange(q('profitDay=2026-09-01'), today), { preset: 'day', start: '2026-09-01', end: '2026-09-01' }, 'historical archive days stay selectable');
});

// FR-BILL-048: 页面提供指定日期输入；partial 状态继续展示已存档数据并给出缺失说明；
// not_archived 给出空态；存档/混合取数有可见来源提示；partial 仍可打开统计口径。
test('profit page exposes a day picker and archive-aware states', () => {
  const page = readFileSync(new URL('../src/features/profit/ProfitPage.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/features/profit/ProfitPage.css', import.meta.url), 'utf8');
  assert.ok(page.includes('resolveProfitRange(params, today)'), 'range comes from profitDay/profitPreset');
  assert.ok(page.includes('type="date"'), 'native date picker for a specific business day');
  assert.ok(page.includes("updated.set('profitDay', picked)"), 'picked day is kept in the URL');
  assert.ok(page.includes("t('toolbar.pickDay')"), 'picker has a localized accessible label');
  assert.ok(page.includes("report.status === 'not_archived'"), 'missing old archive has its own empty state');
  assert.ok(page.includes("report.status === 'partial'"), 'partial status is handled explicitly');
  assert.ok(page.includes("t('archive.archivedBanner'") && page.includes("t('archive.mixedBanner'"), 'archive source is visible');
  assert.ok(page.includes("(report.status === 'ok' || report.status === 'partial') && metrics"), 'partial reports still render archived metrics');
  assert.ok(page.includes('row.frozenOnly'), 'archived-only user rows cannot be changed by the What-if draft');
  assert.match(css, /\.mh-ml-daypick \{[^}]*display:\s*inline-flex;[^}]*\}/s);
  assert.match(css, /\.mh-ml-archive \{[^}]*display:\s*flex;[^}]*\}/s);
});

// FR-BILL-048: 已封存行的 scopeState 固化归档当时的分组/用户排除状态；当前口径或草稿
// 后续取消/新增排除都不改写历史行。实时行没有 scopeState，仍按当前规则判定。
test('archived revenue rows keep their recorded exclusions regardless of later rule changes', () => {
  const report = reportFixture();
  for (const row of report.revenueRows) {
    if (row.groupId === '12' && row.userId === '8') row.scopeState = 'excluded_user';
    else if (row.groupId === '52' || row.groupId === '99') row.scopeState = 'excluded_group';
    else row.scopeState = 'included';
  }
  // 当前规则/草稿改为全部计入且不排除任何用户：已封存行仍按固化状态归类。
  const allIn: ProfitRules = {
    ...report.scope, groupIds: ['12', '52', '99'], excludedGroupIds: [], excludedUsers: [],
    keyAccounts: report.scope.keyAccounts,
  };
  const metrics = computeMarginMetrics(report, allIn);
  assert.equal(formatUsd(metrics.revenue, 4), '$0.8000');
  assert.equal(formatUsd(metrics.excludedByGroup, 4), '$13.1000');
  assert.equal(formatUsd(metrics.excludedByUser, 4), '$1.2500');
  assert.equal(formatUsd(metrics.cost, 4), '$0.4900');
  assert.equal(formatUsd(metrics.margin, 4), '$0.3100');
  const user8 = metrics.usersAll.find((row) => row.groupId === '12' && row.userId === '8');
  assert.equal(user8?.state, 'user-out');
  assert.equal(user8?.frozenOnly, true);
  const user7 = metrics.usersAll.find((row) => row.groupId === '12' && row.userId === '7');
  assert.equal(user7?.state, 'in');
  assert.equal(user7?.frozenOnly, true);
  assert.equal(formatUsd(metrics.modelsAll.find((model) => model.id === 'model-b')?.revenue ?? null, 4), '$0.5000');

  // 归档时计入的用户 8，即使当前规则排除他也不受影响。
  const restored = reportFixture();
  restored.revenueRows.find((row) => row.groupId === '12' && row.userId === '8')!.scopeState = 'included';
  const frozenIncluded = computeMarginMetrics(restored, restored.scope);
  assert.equal(formatUsd(frozenIncluded.revenue, 4), '$2.0500');
  assert.equal(revenueRowScope({ groupId: '12', userId: '8', scopeState: 'included' }, restored.scope).included, true);
  // 实时行仍按当前规则即时判定。
  assert.equal(revenueRowScope({ groupId: '12', userId: '8' }, restored.scope).userOut, true);
  assert.equal(revenueRowScope({ groupId: '52', userId: '7' }, restored.scope).inGroup, false);
});

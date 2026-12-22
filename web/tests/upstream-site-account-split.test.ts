import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyPageSizeForHeight, LEDGER_PAGE_SIZE } from '../src/features/upstream/account-page-size.ts';
import { isInteractiveTarget, ROW_INTERACTIVE_SELECTOR } from '../src/features/upstream/row-target.ts';
import { sumCompleteUsd } from '../src/lib/format.ts';

// FR-UI-012: sites and accounts are separate pages. The site page is list-only, while
// accounts own a workbench / ledger switch and adaptive key pagination.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function dictionary(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

test('routes and navigation split upstream into sites and accounts', () => {
  const routes = source('app/routes.ts');
  assert.ok(routes.includes("'/upstream/sites': () => import('@/features/upstream/UpstreamPage')"));
  assert.ok(routes.includes("'/upstream/accounts': () => import('@/features/upstream/AccountsPage')"));
  assert.equal(routes.includes('SiteKeysPage'), false);

  const app = source('app/App.tsx');
  for (const token of [
    'path="/upstream/sites"',
    'path="/upstream/accounts"',
    '<UpstreamRedirect',
    '<LegacySiteRedirect',
    '/upstream/accounts?site=',
  ]) {
    assert.ok(app.includes(token), `App.tsx missing ${token}`);
  }

  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes("key: '/upstream/sites'"));
  assert.ok(shell.includes("key: '/upstream/accounts'"));
  assert.ok(shell.includes('t(\'nav.sites\')'));
  assert.ok(shell.includes('t(\'nav.accounts\')'));
  assert.equal(shell.includes("key: '/upstream', icon:"), false, 'old combined nav entry remains');

  const registry = source('app/ui-kit.ts');
  assert.ok(registry.includes("route: '/upstream/sites', file: 'features/upstream/UpstreamPage'"));
  assert.ok(registry.includes("route: '/upstream/accounts', file: 'features/upstream/AccountsPage'"));
  assert.equal(registry.includes('SiteKeysPage'), false);
});

test('site page is list-only and uses the compact shared summary', () => {
  const page = source('features/upstream/UpstreamPage.tsx');
  assert.equal(page.includes('sitePage.viewKeys'), false, 'site page still links to the old key view');
  assert.equal(page.includes('onRow={(site)'), false, 'site rows still navigate to a retired detail page');
  for (const token of [
    'UpstreamStatStrip',
    "className=\"mh-us-hero\"",
    'mh-us-site-page',
    'sumCompleteUsd',
    "label: t('page.summary.balance')",
    "label: t('page.summary.todayCost')",
    'const SITE_PAGE_SIZE = 10',
    "t('page.eyebrow')",
    "t('page.lead')",
    "t('page.table.site')",
    "t('page.table.accounts')",
    'className="mh-us-sites-panel"',
    'className="mh-us-site-toolbar"',
    'className="mh-us-site-chipgroup"',
    'className="mh-us-site-pager"',
    'className="mh-us-site-cell"',
    'className="mh-us-platform-tag"',
    'className="mh-us-site-status-cell"',
    'className="mh-us-row-actions"',
    'visiblePageNumbers(safePage, pageCount)',
    "t('page.toolbar.showPrefix')",
    "t('page.footer.pageAria'",
    'new ResizeObserver(measure)',
    'className="mh-dp-table-scroll mh-us-site-table-wrap" ref={tableScrollRef}',
    'scroll={{ x: 1090, y: tableBodyHeight > 0 ? tableBodyHeight : undefined }}',
  ]) {
    assert.ok(page.includes(token), `site page missing ${token}`);
  }
  for (const removed of [
    'rowSelection',
    'useColumnSettings',
    'sorter:',
    'createdAt',
    'page.batch',
    'page.footer.pageSize',
    'page.footer.jump',
    'page.notes',
    'mh-dp-notes',
  ]) {
    assert.equal(page.includes(removed), false, `site page still contains retired ${removed}`);
  }
});

test('site table fills the remaining height and scrolls only its body', () => {
  const page = source('features/upstream/UpstreamPage.tsx');
  assert.match(page, /container\.clientHeight - headerHeight - 2/);
  assert.match(page, /observer\.observe\(container\)/);
  assert.match(page, /observer\.observe\(header\)/);
  assert.match(page, /setTableBodyHeight\(available > 0 \? Math\.floor\(available\) : 0\)/);

  const css = source('features/upstream/upstream-split.css');
  const sitePage = css.slice(css.indexOf('.mh-dp-page.mh-us-page.mh-us-site-page {'));
  const sitePageRule = sitePage.slice(0, sitePage.indexOf('}') + 1);
  assert.ok(sitePageRule.includes('overflow: hidden;'));
  assert.ok(sitePage.includes('.mh-dp-page > .mh-us-sites-panel {'));
  assert.ok(sitePage.includes('flex: 1 1 0;'));
  assert.ok(sitePage.includes('flex-direction: column;'));
  assert.ok(sitePage.includes('min-height: 0;'));
  assert.ok(sitePage.includes('flex: 1 1 auto;'));
});

test('accounts page combines workbench and ledger with URL state and real pagination', () => {
  const page = source('features/upstream/AccountsPage.tsx');
  for (const token of [
    'Segmented<AccountView>',
    "searchParams.get('view')",
    "searchParams.get('account')",
    "searchParams.get('site')",
    'useQueries',
    'api.listAccounts',
    'api.listAccounts(site.id)',
    'api.listTokens(account.id)',
    'keyPageSizeForHeight(window.innerHeight)',
    'LEDGER_PAGE_SIZE',
    '<Pagination',
    'onClick={() => openAccountFromLedger(account)}',
    'setSelectedAccountId(account.id)',
    "params.set('view', 'workbench')",
    "params.set('account', String(account.id))",
    'className="mh-us-hero"',
    'className="mh-us-view-switch"',
    '<UpstreamStatStrip',
    '<AccountFormModal',
    '<AccountManagementDrawer',
    '<TokenFormModal',
    '<KeyGroupCreatorModal',
  ]) {
    assert.ok(page.includes(token), `accounts page missing ${token}`);
  }
  assert.equal(page.includes('SiteKeysPage'), false);
  assert.equal(page.includes('ConclusionBand'), false, 'accounts page uses the compact shared strip');
});

test('account pagination adapts to viewport height and keeps ledger rows at five', () => {
  assert.equal(keyPageSizeForHeight(1000), 7);
  assert.equal(keyPageSizeForHeight(920), 7);
  assert.equal(keyPageSizeForHeight(919), 6);
  assert.equal(keyPageSizeForHeight(900), 6);
  assert.equal(keyPageSizeForHeight(860), 6);
  assert.equal(keyPageSizeForHeight(859), 5);
  assert.equal(keyPageSizeForHeight(820), 5);
  assert.equal(keyPageSizeForHeight(770), 4);
  assert.equal(keyPageSizeForHeight(768), 3);
  assert.equal(LEDGER_PAGE_SIZE, 5);
});

// FR-UI-012: Ant Design injects its pagination CSS after the application bundle. The
// account pagers must outrank those runtime rules so their smaller type and hit area are
// centered instead of inheriting Ant Design's 32px line box.
test('account pagination overrides Ant Design runtime styles and centers its controls', () => {
  const css = source('features/upstream/upstream-split.css');
  const pagerCss = css.slice(css.indexOf('.mh-us-pager {'), css.indexOf('.mh-us-empty'));
  assert.ok(pagerCss.includes('.mh-us-pager .ant-pagination.ant-pagination .ant-pagination-item'));
  assert.ok(pagerCss.includes('.mh-us-pager .ant-pagination.ant-pagination .ant-pagination-prev'));
  assert.ok(pagerCss.includes('.mh-us-pager .ant-pagination.ant-pagination .ant-pagination-next'));
  assert.ok(pagerCss.includes('display: inline-flex;'));
  assert.ok(pagerCss.includes('align-items: center;'));
  assert.ok(pagerCss.includes('justify-content: center;'));
  assert.ok(pagerCss.includes('height: 25px;'));
  assert.ok(pagerCss.includes('font-size: 10px;'));
});

test('upstream sums are exact decimals and unknown when any amount is missing', () => {
  assert.equal(sumCompleteUsd(['1.10', '2.205']), '3.305');
  assert.equal(sumCompleteUsd(['1', '0.1', '0.02']), '1.12');
  assert.equal(sumCompleteUsd(['0.000000000000000001']), '0.000000000000000001');
  assert.equal(sumCompleteUsd(['1', null]), null);
  assert.equal(sumCompleteUsd(['1', 'not-a-number']), null);
  assert.equal(sumCompleteUsd([]), '0');
});

test('compact sidebar and shared header styles exist', () => {
  const css = source('features/upstream/upstream-split.css');
  for (const token of [
    '.mh-us-hero',
    '.mh-us-view-switch',
    '.mh-us-strip',
    '.mh-us-sites-panel',
    '.mh-us-site-toolbar',
    '.mh-us-site-chip',
    '.mh-us-site-cell',
    '.mh-us-platform-tag',
    '.mh-us-site-pager',
    '.mh-us-pagebtn',
    '.mh-us-rail-tools',
    '.mh-us-ledger-toolbar',
    '.mh-app-menu .ant-menu-item',
    '.mh-app-menu .ant-menu-item-group-title',
    '.mh-content-flush.mh-upstream-content',
  ]) {
    assert.ok(css.includes(token), `upstream-split.css missing ${token}`);
  }
  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes('itemHeight: 30'));
  assert.ok(shell.includes('className="mh-app-menu min-h-0 flex-1 overflow-auto"'));
  assert.ok(shell.includes('className="mh-app-sider border-r border-separator"'));
});

test('the split copy exists in both languages and obsolete copy is gone', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const upstream = dictionary(language, 'upstream');
    assert.equal(typeof upstream.accountsPage.eyebrow, 'string', `${language}: accountsPage.eyebrow`);
    assert.equal(typeof upstream.accountsPage.lead, 'string', `${language}: accountsPage.lead`);
    assert.equal(typeof upstream.accountsPage.views.workbench, 'string', `${language}: accountsPage.views.workbench`);
    assert.equal(typeof upstream.accountsPage.views.ledger, 'string', `${language}: accountsPage.views.ledger`);
    assert.equal(typeof upstream.accountsPage.ledger.noteBody, 'string', `${language}: accountsPage.ledger.noteBody`);
    assert.equal(typeof upstream.accountsPage.keys.pageSummary, 'string', `${language}: accountsPage.keys.pageSummary`);
    assert.equal(typeof upstream.account.chooseSiteTitle, 'string', `${language}: account.chooseSiteTitle`);
    assert.equal(typeof upstream.page.lead, 'string', `${language}: page.lead`);
    assert.equal(typeof upstream.page.summary.balance, 'string', `${language}: page.summary.balance`);
    assert.equal(typeof upstream.page.summary.todayCost, 'string', `${language}: page.summary.todayCost`);
    assert.equal(typeof upstream.page.table.site, 'string', `${language}: page.table.site`);
    assert.equal(typeof upstream.page.table.accounts, 'string', `${language}: page.table.accounts`);
    assert.equal(typeof upstream.page.filter.all, 'string', `${language}: page.filter.all`);
    assert.equal(typeof upstream.page.toolbar.showPrefix, 'string', `${language}: page.toolbar.showPrefix`);
    assert.equal(typeof upstream.page.footer.pageAria, 'string', `${language}: page.footer.pageAria`);
    assert.equal(upstream.sitePage.viewKeys, undefined, `${language}: obsolete viewKeys copy remains`);
    assert.equal(upstream.sitePage.drawer, undefined, `${language}: obsolete drawer copy remains`);
    assert.equal(upstream.page.summary.syncFailed, undefined, `${language}: obsolete syncFailed copy remains`);
    assert.equal(upstream.page.batch, undefined, `${language}: obsolete batch copy remains`);
    assert.equal(upstream.page.notes, undefined, `${language}: obsolete notes copy remains`);
    assert.equal(upstream.page.quick, undefined, `${language}: obsolete quick-filter copy remains`);
    const common = dictionary(language, 'common');
    assert.equal(typeof common.nav.sites, 'string');
    assert.equal(typeof common.nav.accounts, 'string');
    assert.equal(common.nav.upstream, undefined);
  }
});

// FR-UX-020: a row shortcut must ignore clicks that belong to a control inside the row.
// SVG glyphs are Elements (not HTMLElements), so the check goes through Element.closest;
// the account card's chevron is its own labelled button that opens the detail stage.
test('row shortcuts ignore SVG icon clicks and the account chevron is an explicit button', () => {
  assert.match(ROW_INTERACTIVE_SELECTOR, /button/);
  assert.match(ROW_INTERACTIVE_SELECTOR, /\[data-row-action\]/);

  let selectorPassed = '';
  const svgInsideButton = {
    closest(selector: string) {
      selectorPassed = selector;
      return { tagName: 'BUTTON' };
    },
  };
  assert.equal(isInteractiveTarget(svgInsideButton as unknown as EventTarget), true);
  assert.equal(selectorPassed, ROW_INTERACTIVE_SELECTOR);
  assert.equal(isInteractiveTarget({ closest: () => null } as unknown as EventTarget), false);
  assert.equal(isInteractiveTarget(null), false);
  assert.equal(isInteractiveTarget({} as EventTarget), false);

  const page = source('features/upstream/AccountsPage.tsx');
  assert.equal(page.includes('instanceof HTMLElement'), false, 'SVG icon targets must not fall through');
  assert.ok(page.includes('data-row-action="true"'), 'the key action cell is marked as a row action');
  assert.ok(page.includes('className="mh-sk-account-open"'), 'the account chevron is its own control');
  assert.ok(page.includes("t('accountsPage.workbench.openAccount'"), 'the chevron has an accessible name');
  assert.ok(page.includes('onClick={() => openAccount(account.id)}'));
  assert.ok(page.includes('ref={stageRef} tabIndex={-1}'));
  assert.ok(page.includes('stage.focus({ preventScroll: true })'));

  const css = source('features/upstream/site-keys.css') + source('features/upstream/upstream-split.css');
  for (const token of ['.mh-sk-account-shell', '.mh-sk-account-open', 'width: 24px;', 'height: 24px;']) {
    assert.ok(css.includes(token), `account chevron styles missing ${token}`);
  }
  for (const language of ['zh-CN', 'en-US']) {
    assert.equal(
      typeof dictionary(language, 'upstream').accountsPage.workbench.openAccount,
      'string',
      `${language}: accountsPage.workbench.openAccount`,
    );
  }
});

// FR-UI-012: disabled rows in a token's model catalog must look disabled at a glance,
// not only differ by the colour of a small status dot.
test('disabled models are visually distinct in the token catalog', () => {
  const drawer = source('features/upstream/TokenModelsDrawer.tsx');
  assert.ok(drawer.includes("import './token-models.css'"));
  assert.ok(drawer.includes('className="mh-dp-table mh-tm-table"'));
  assert.ok(
    drawer.includes("rowClassName={(model) => (model.enabled ? 'mh-tm-row' : 'mh-tm-row is-disabled')}"),
  );
  const css = source('features/upstream/token-models.css');
  for (const token of [
    'tr.mh-tm-row.is-disabled > td',
    'tr.mh-tm-row.is-disabled .ant-typography',
    'line-through',
    'var(--mh-bg-sunken)',
    'var(--mh-text-tertiary)',
  ]) {
    assert.ok(css.includes(token), `token-models.css missing ${token}`);
  }
  assert.equal(css.includes('#'), false, 'disabled model styling must stay on semantic theme tokens');
});

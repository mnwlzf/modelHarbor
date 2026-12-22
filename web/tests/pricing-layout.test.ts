import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// FR-UI-033 / FR-UX-019: the pricing page used to render a 165px-tall filter card (the
// model Input.Search stretched to a whole row and the always-on window tag added another)
// and clip the ledger/downstream cards inside a non-scrolling panel. These regressions are
// pinned with source/CSS assertions; the real-browser check in the delivery notes drove
// the same DOM at 1440×760 and 1280×760.

function requireText(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), 'utf8');
}

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  const matches = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^{}]*)\\}`, 'g'))];
  assert.ok(matches.length > 0, `missing CSS rule ${selector}`);
  return matches.map((match) => match[1]).join(';');
}

test('the pricing tab panel is the scroll container and its cards never shrink', () => {
  const css = requireText('../src/features/pricing/PricingPage.css');
  const panel = rule(css, '.mh-dp-page.mh-px-page > .mh-px-panel');
  assert.match(panel, /flex\s*:\s*1 1 auto/);
  assert.match(panel, /min-height\s*:\s*0/);
  assert.match(panel, /overflow-y\s*:\s*auto/);
  assert.match(panel, /overflow-x\s*:\s*hidden/);
  assert.match(panel, /scrollbar-width\s*:\s*thin/);
  assert.match(css, /\.mh-px-panel::-webkit-scrollbar\s*\{[^}]*width\s*:\s*8px/);

  const children = rule(css, '.mh-px-panel > :not(.mh-px-rec-card)');
  assert.match(children, /flex\s*:\s*none/);
  // The records pane is excluded explicitly (not by source order) and still owns its
  // inner table-body scroll: flex: 1 1 auto. A short viewport drops its 360px floor so
  // the panel does not add a second scrollbar around the already-scrolling table body.
  const records = rule(css, '.mh-px-rec-card');
  assert.match(records, /flex\s*:\s*1 1 auto/);
  assert.match(css, /@media\s*\(max-height:\s*700px\)\s*\{[\s\S]*?\.mh-px-rec-card\s*\{[^}]*min-height\s*:\s*0/);
});

test('the pricing filter card renders the compact, single-row variant', () => {
  const page = requireText('../src/features/pricing/PricingPage.tsx');
  const toolbar = requireText('../src/features/pricing/ReportFilterToolbar.tsx');
  const css = requireText('../src/features/pricing/PricingPage.css');
  const shared = requireText('../src/styles.css');

  assert.match(page, /<ReportFilterToolbar[\s\S]*?compact\b/);
  assert.match(toolbar, /compact\?:\s*boolean/);
  assert.match(toolbar, /mh-dp-filters-compact/);
  assert.match(toolbar, /className="mh-dp-window-range"/);
  assert.match(toolbar, /className="mh-dp-model-search"/);
  // The old full-width Input.Search (a whole extra row) is gone; the compact input keeps
  // Enter/blur commit and clear-to-all-models behaviour.
  assert.equal(toolbar.includes('<Input.Search'), false);
  assert.match(toolbar, /onPressEnter=\{applyModelDraft\}/);
  assert.match(toolbar, /onBlur=\{applyModelDraft\}/);
  assert.match(shared, /\.mh-dp-toolbar \.ant-input-affix-wrapper\.mh-dp-model-search/);
  assert.match(shared, /width\s*:\s*200px/);
  assert.match(shared, /\.mh-dp-window-range\s*\{/);
  assert.match(css, /\.mh-dp-filters\.mh-dp-filters-compact\s*\{[^}]*padding\s*:\s*6px 10px/);
});

test('the compact toolbar hides the always-on window tag but keeps active-filter tags', () => {
  const toolbar = requireText('../src/features/pricing/ReportFilterToolbar.tsx');
  assert.match(toolbar, /if \(!compact \|\| range\.preset !== DEFAULT_REPORT_PRESET\)\s*\{/);
  assert.match(toolbar, /compact && range\.preset !== 'custom' && range\.violations\.length === 0/);
  assert.match(toolbar, /const allTags = \[\.\.\.tags, \.\.\.extraTags\];/);
  assert.match(toolbar, /\{allTags\.length > 0 \? \(/);
});

test('clearing the pricing filters also restores the default window and scroll resets on tab switches', () => {
  const page = requireText('../src/features/pricing/PricingPage.tsx');
  assert.match(page, /const clearAll = \(\) => \{[\s\S]*?controller\.clearFilters\(\);/);
  assert.match(page, /const panelRef = useRef<HTMLDivElement \| null>\(null\)/);
  assert.match(page, /panelRef\.current\?\.scrollTo\(\{ top: 0 \}\)/);
  assert.match(page, /ref=\{panelRef\}/);
});

test('same-tick URL writes merge against the latest params instead of overwriting each other', () => {
  // Blur-committing the model field and clicking a tab / next page in the same tick used
  // to write from the render-time params twice; the second write dropped the model.
  const hook = requireText('../src/features/cost/use-report-filters.ts');
  assert.match(hook, /const latestParams = useRef\(searchParams\)/);
  assert.match(hook, /const next = new URLSearchParams\(latestParams\.current\)/);
  assert.match(hook, /latestParams\.current = next;[\s\S]*?setSearchParams\(next, \{ replace: true \}\)/);
  assert.doesNotMatch(hook, /setSearchParams\(\s*\(previous\)/);
});

test('pricing updated label and model placeholder stay short enough for the compact row', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const raw = JSON.parse(requireText(`../src/locales/${language}/pricing.json`)) as {
      updatedAt: string;
      updatedHint: string;
    };
    assert.equal(raw.updatedAt.includes('手动刷新') || raw.updatedAt.includes('manual refresh'), false);
    assert.match(raw.updatedAt, /\{\{time\}\}/);
    // The manual-refresh rule stays discoverable through the tooltip.
    assert.match(raw.updatedHint, language === 'zh-CN' ? /手动刷新/ : /refresh manually/);
    const common = JSON.parse(requireText(`../src/locales/${language}/common.json`)) as {
      filter: { modelPlaceholder: string };
    };
    assert.equal(common.filter.modelPlaceholder, language === 'zh-CN' ? '搜索模型名' : 'Search model');
  }
  const page = requireText('../src/features/pricing/PricingPage.tsx');
  assert.match(page, /<Tooltip title=\{t\('updatedHint'\)\} trigger=\{\['hover', 'focus'\]\}>/);
  assert.match(page, /<span className="mh-px-updated" tabIndex=\{0\}>/);
});

test('pricing separates downstream key cards from the mapping tab and paginates both', () => {
  const page = requireText('../src/features/pricing/PricingPage.tsx');
  const downstream = requireText('../src/features/pricing/PricingDownstream.tsx');
  const css = requireText('../src/features/pricing/PricingPage.css');

  assert.match(page, /const PRICE_TABS = \['upstreams', 'downstream', 'mappings', 'models', 'records'\] as const;/);
  assert.match(page, /mappings:\s*'tabs\.mappings'/);
  assert.match(page, /view="keys"/);
  assert.match(page, /view="mappings"/);
  assert.match(page, /downstream-keys\|\$\{start\}\|\$\{end\}/);
  assert.match(page, /downstream-mappings\|\$\{start\}\|\$\{end\}/);

  assert.match(downstream, /const KEY_PAGE_SIZE = 6;/);
  assert.match(downstream, /const MAPPING_PAGE_SIZE = 20;/);
  assert.match(downstream, /const mappingPageState = paginateItems\(rows, mappingPage, MAPPING_PAGE_SIZE\);/);
  assert.match(downstream, /const keyPageState = paginateItems\(data\.keys, keyPage, KEY_PAGE_SIZE\);/);
  assert.match(downstream, /keyPageState\.items\.map\(/);
  assert.match(downstream, /dataSource=\{mappingPageState\.items\}/);
  assert.match(downstream, /t\('downstream\.keyPager\.summary'/);
  assert.match(downstream, /t\('downstream\.table\.pageSummary'/);
  assert.match(downstream, /view === 'keys' \?/);
  assert.match(downstream, /view === 'mappings' \?/);

  assert.match(css, /\.mh-px-pager\s*\{/);
  assert.match(css, /\.mh-px-pager \.ant-pagination\s*\{[^}]*margin\s*:\s*0/);

  for (const language of ['zh-CN', 'en-US']) {
    const raw = JSON.parse(requireText(`../src/locales/${language}/pricing.json`)) as {
      tabs: { mappings: string };
      downstream: {
        keyPager: { summary: string; empty: string; aria: string };
        table: { pageSummary: string; pageAria: string };
      };
    };
    assert.ok(raw.tabs.mappings.trim().length > 0);
    assert.match(raw.downstream.keyPager.summary, /\{\{start\}\}.*\{\{end\}\}.*\{\{total\}\}/);
    assert.match(raw.downstream.keyPager.empty, /\S/);
    assert.match(raw.downstream.keyPager.aria, /\S/);
    assert.match(raw.downstream.table.pageSummary, /\{\{start\}\}.*\{\{end\}\}.*\{\{total\}\}/);
    assert.match(raw.downstream.table.pageAria, /\S/);
  }
});

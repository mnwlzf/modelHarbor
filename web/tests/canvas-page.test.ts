import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeChunks, routeForPath } from '../src/app/routes.ts';
import { ROUTE_KITS } from '../src/app/ui-kit.ts';
import { FLUSH_ROUTES, isFlushRoute } from '../src/app/page-layout.ts';

// FR-UI-042: static / contract checks for the probe workspace canvas tab.
//
// The behaviour of the pure canvas model (state membership, real counts, budget and
// snapshot-time semantics) is covered by canvas-model.test.ts. This file pins the
// integration seams that a model-only test cannot see: the lazy route and flush
// layout registration, the shared ProcessTabs on both workspace views, the aligned
// probeWorkspace dictionaries, the read-only API surface, numeric headline
// interpolation, and the full-height / no-page-scroll CSS contract.

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');
const repoRoot = resolve(webRoot, '..');

const LEDGER_ROUTE = '/runtime/probe';
const CANVAS_ROUTE = '/runtime/probe/canvas';
const MODELS_ROUTE = '/runtime/probe/models';

const CANVAS_PAGE = 'features/probe-workspace/ProbeCanvasPage.tsx';
const MODELS_PAGE = 'features/probe-workspace/ProbeModelsPage.tsx';
const CANVAS_PAGE_CSS = 'features/probe-workspace/ProbeCanvasPage.css';
const PROCESS_TABS = 'features/probe-workspace/ProcessTabs.tsx';
const PROCESS_TABS_CSS = 'features/probe-workspace/ProcessTabs.css';
const MULTI_FLOW_CANVAS = 'features/probe-canvas/MultiFlowCanvas.tsx';
const MULTI_FLOW_CANVAS_CSS = 'features/probe-canvas/MultiFlowCanvas.css';
const CANVAS_MODEL = 'features/probe-canvas/canvas-model.ts';
const CANVAS_CONTRACT = 'features/probe-canvas/canvas-contract.ts';
const MODEL_PIPELINE = 'features/probe-canvas/ModelPipelineCanvas.tsx';
const MODEL_PIPELINE_CSS = 'features/probe-canvas/ModelPipelineCanvas.css';
const PIPELINE_MODEL = 'features/probe-canvas/pipeline-model.ts';

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function repoFile(relative: string): string {
  return readFileSync(join(repoRoot, relative), 'utf8');
}

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function flattenKeys(value: unknown, prefix = '', out = new Set<string>()): Set<string> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flattenKeys(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.add(prefix);
  }
  return out;
}

function hasKey(dictionary: Record<string, any>, key: string): boolean {
  return flattenKeys(dictionary).has(key);
}

/** Remove comments so "must not mention X" checks cannot trip over explanatory prose. */
function stripComments(content: string): string {
  return content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** First flat CSS rule block for an exact selector. */
function cssRule(css: string, selector: string): string {
  const needle = `${selector} {`;
  const start = css.indexOf(needle);
  assert.ok(start >= 0, `missing CSS rule ${selector}`);
  const end = css.indexOf('}', start);
  assert.ok(end > start, `unterminated CSS rule ${selector}`);
  return css.slice(start, end + 1);
}

function headlinePlaceholders(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((match) => match[1]).sort();
}

const pageSource = source(CANVAS_PAGE);
const pageCss = source(CANVAS_PAGE_CSS);
const tabsSource = source(PROCESS_TABS);
const tabsCss = source(PROCESS_TABS_CSS);
const canvasSource = source(MULTI_FLOW_CANVAS);
const canvasCss = source(MULTI_FLOW_CANVAS_CSS);
const modelSource = source(CANVAS_MODEL);
const contractSource = source(CANVAS_CONTRACT);
const pipelineSource = source(MODEL_PIPELINE);
const pipelineCss = source(MODEL_PIPELINE_CSS);
const pipelineModelSource = source(PIPELINE_MODEL);
const ledgerPageSource = source('features/probe-ledger/ProbeLedgerPage.tsx');
const appSource = source('app/App.tsx');
const shellSource = source('app/AppShell.tsx');

test('the canvas route is registered as its own lazy antd page and keeps the flush layout', () => {
  // routes.ts: separate chunk with the page loader.
  assert.equal(typeof routeChunks[CANVAS_ROUTE], 'function', 'routes.ts must register the /runtime/probe/canvas chunk');
  assert.notEqual(routeChunks[CANVAS_ROUTE], routeChunks[LEDGER_ROUTE], 'canvas and ledger must be separate lazy chunks');
  assert.equal(routeForPath(CANVAS_ROUTE), CANVAS_ROUTE);
  assert.equal(routeForPath(`${CANVAS_ROUTE}/entry`), CANVAS_ROUTE, 'nested canvas paths resolve to the canvas page');
  assert.equal(typeof routeChunks[MODELS_ROUTE], 'function', 'routes.ts must register the /runtime/probe/models chunk');
  assert.equal(routeForPath(MODELS_ROUTE), MODELS_ROUTE);
  assert.equal(routeForPath(`${MODELS_ROUTE}/some-model`), MODELS_ROUTE);
  assert.equal(routeForPath(LEDGER_ROUTE), LEDGER_ROUTE);
  assert.equal(
    Object.keys(routeChunks).filter((path) => path.startsWith(`${LEDGER_ROUTE}/`)).join(','),
    `${CANVAS_ROUTE},${MODELS_ROUTE}`,
    'only the canvas and model-flow tabs are real routes; reserved tabs must stay placeholders',
  );

  // App.tsx: lazily loaded component + nested shell route.
  assert.match(appSource, /const ProbeCanvasPage = lazy\(routeChunks\['\/runtime\/probe\/canvas'\]\);/);
  assert.match(appSource, /<Route path="\/runtime\/probe\/canvas" element=\{<ProbeCanvasPage \/>\} \/>/);
  assert.match(appSource, /const ProbeModelsPage = lazy\(routeChunks\['\/runtime\/probe\/models'\]\);/);
  assert.match(appSource, /<Route path="\/runtime\/probe\/models" element=\{<ProbeModelsPage \/>\} \/>/);
  assert.match(appSource, /<Route path="\/runtime\/probe" element=\{<ProbeLedgerPage \/>\} \/>/);

  // ui-kit.ts: exactly one antd registration; the page file exists.
  const entry = ROUTE_KITS.find((item) => item.route === CANVAS_ROUTE);
  assert.ok(entry, 'ui-kit.ts is missing the canvas route');
  assert.equal(entry.file, 'features/probe-workspace/ProbeCanvasPage');
  assert.equal(entry.kit, 'antd');
  assert.equal(ROUTE_KITS.filter((item) => item.route === CANVAS_ROUTE).length, 1);
  assert.equal(existsSync(join(srcRoot, `${entry.file}.tsx`)), true);
  const modelsEntry = ROUTE_KITS.find((item) => item.route === MODELS_ROUTE);
  assert.ok(modelsEntry, 'ui-kit.ts is missing the model-flow route');
  assert.equal(modelsEntry.file, 'features/probe-workspace/ProbeModelsPage');
  assert.equal(modelsEntry.kit, 'antd');
  assert.equal(ROUTE_KITS.filter((item) => item.route === MODELS_ROUTE).length, 1);
  assert.equal(existsSync(join(srcRoot, `${modelsEntry.file}.tsx`)), true);
  assert.equal(existsSync(join(srcRoot, MODELS_PAGE)), true);

  // page-layout.ts: flush / full-height content area, same as the ledger.
  assert.ok(FLUSH_ROUTES.includes(CANVAS_ROUTE), 'FLUSH_ROUTES must include /runtime/probe/canvas');
  assert.ok(FLUSH_ROUTES.includes(MODELS_ROUTE), 'FLUSH_ROUTES must include /runtime/probe/models');
  assert.ok(FLUSH_ROUTES.includes(LEDGER_ROUTE));
  assert.equal(isFlushRoute(CANVAS_ROUTE), true);
  assert.equal(isFlushRoute(`${CANVAS_ROUTE}/entry`), true);
  assert.equal(isFlushRoute(MODELS_ROUTE), true);
  assert.equal(isFlushRoute('/runtime/probe-other'), false, 'the new route must not be a prefix match for unrelated paths');

  // AppShell: /runtime/probe/canvas resolves to the existing 模型探测 nav item and
  // breadcrumb (运行 › 模型探测) through the pageLabelKeys prefix fallback.
  const labelStart = shellSource.indexOf('const pageLabelKeys');
  assert.ok(labelStart >= 0, 'missing pageLabelKeys in AppShell');
  const labelEnd = shellSource.indexOf('};', labelStart);
  const labelBlock = shellSource.slice(labelStart, labelEnd);
  assert.ok(labelBlock.includes(`'${LEDGER_ROUTE}': 'nav.modelProbe'`), '模型探测 nav label is missing');
  assert.equal(labelBlock.includes(`'${CANVAS_ROUTE}'`), false, 'the canvas tab shares the 模型探测 nav item, not a new one');
  assert.equal(labelBlock.includes(`'${MODELS_ROUTE}'`), false, 'the model-flow tab shares the 模型探测 nav item, not a new one');
  assert.match(shellSource, /Object\.keys\(pageLabelKeys\)\.find\(/);
  assert.match(shellSource, /location\.pathname\.startsWith\(`\$\{key\}\/`\)/);
});

test('both workspace pages render the shared ProcessTabs with the correct active view', () => {
  // Ledger page: tabs stay mounted in loading, error and data states.
  assert.match(ledgerPageSource, /import \{ ProcessTabs \} from '@\/features\/probe-workspace\/ProcessTabs';/);
  assert.equal(
    (ledgerPageSource.match(/<ProcessTabs active="ledger" \/>/g) ?? []).length,
    3,
    'ProbeLedgerPage must render ProcessTabs in loading, error and data states',
  );
  assert.equal(ledgerPageSource.includes('<ProcessTabs active="canvas"'), false);

  // Canvas and model-flow pages share one component; the prop selects the active tab
  // and the model-flow renderer. Tabs render before the header in every state.
  assert.match(pageSource, /import \{ ProcessTabs \} from '\.\/ProcessTabs';/);
  const renderedTabs = (pageSource.match(/<ProcessTabs active=\{isModelView \? 'models' : 'canvas'\} \/>/g) ?? []).length;
  assert.equal(renderedTabs, 1, 'ProbeCanvasPage must render the shared ProcessTabs with the view-specific active tab');
  assert.match(source(MODELS_PAGE), /<ProbeCanvasPage view="model" \/>/);
  assert.ok(
    pageSource.indexOf("<ProcessTabs active={isModelView ? 'models' : 'canvas'} />") < pageSource.indexOf('{header}'),
    'tabs must sit above the page header',
  );
  assert.match(pageSource, /className="mh-probe-canvas-page"/);

  // ProcessTabs: sibling links, correct targets and active semantics.
  assert.match(tabsSource, /import \{ Link \} from 'react-router-dom';/);
  const ledgerLinkAt = tabsSource.indexOf(`to="${LEDGER_ROUTE}"`);
  const canvasLinkAt = tabsSource.indexOf(`to="${CANVAS_ROUTE}"`);
  const modelsLinkAt = tabsSource.indexOf(`to="${MODELS_ROUTE}"`);
  assert.ok(ledgerLinkAt >= 0, 'missing the ledger tab link');
  assert.ok(canvasLinkAt > ledgerLinkAt, 'canvas tab link must follow the ledger tab link');
  assert.ok(modelsLinkAt > canvasLinkAt, 'model-flow tab link must follow the canvas tab link');
  assert.match(tabsSource, /active === 'ledger' \? ' is-active' : ''/);
  assert.match(tabsSource, /active === 'ledger' \? 'page' : undefined/);
  assert.match(tabsSource, /active === 'canvas' \? ' is-active' : ''/);
  assert.match(tabsSource, /active === 'canvas' \? 'page' : undefined/);
  assert.match(tabsSource, /aria-current=\{active === 'ledger' \? 'page' : undefined\}/);
  assert.match(tabsSource, /aria-current=\{active === 'canvas' \? 'page' : undefined\}/);
  assert.match(tabsSource, /active === 'models' \? ' is-active' : ''/);
  assert.match(tabsSource, /active === 'models' \? 'page' : undefined/);
  assert.match(tabsSource, /aria-current=\{active === 'models' \? 'page' : undefined\}/);

  // Reserved tabs: non-interactive placeholders, no links / routes behind them.
  const reservedAt = tabsSource.indexOf('mh-probe-tabs-reserved');
  assert.ok(reservedAt >= 0, 'missing the reserved-tabs group');
  const reserved = tabsSource.slice(reservedAt);
  assert.equal((reserved.match(/aria-disabled="true"/g) ?? []).length, 2, 'two reserved placeholders expected');
  assert.equal((reserved.match(/className="mh-probe-tab is-reserved"/g) ?? []).length, 2);
  assert.equal((reserved.match(/title=\{t\('tabs\.reservedHint'\)\}/g) ?? []).length, 2);
  assert.equal((reserved.match(/\{t\('tabs\.reserved'\)\}/g) ?? []).length, 2, 'each reserved entry needs its badge');
  assert.ok(reserved.includes("t('tabs.timeline')"), 'the scheduling-timeline placeholder is missing');
  assert.ok(reserved.includes("t('tabs.more')"), 'the more-views placeholder is missing');
  assert.equal(reserved.includes('<Link'), false, 'reserved tabs must not be links');
  assert.equal(reserved.includes('<button'), false, 'reserved tabs must not be clickable buttons');
  assert.equal(Object.keys(routeChunks).includes(MODELS_ROUTE), true, 'the model-flow tab must be routable');
  for (const placeholder of ['/runtime/probe/timeline', '/runtime/probe/more']) {
    assert.equal(Object.keys(routeChunks).includes(placeholder), false, `reserved path must not be routable: ${placeholder}`);
  }

  // Shared tab styles use semantic theme tokens, not hardcoded palette colors.
  assert.match(tabsCss, /\.mh-probe-tab\.is-reserved \{/);
  assert.match(tabsCss, /var\(--mh-brand\)/);
  assert.match(tabsCss, /@media \(prefers-reduced-motion: reduce\)/);
});

test('probeWorkspace dictionaries exist in both languages with aligned canvas.node and canvas.state keys', () => {
  // i18n auto-discovers every locales/<language>/<namespace>.json file, so adding
  // the files is the registration; keep the glob contract pinned.
  const i18nSource = source('i18n/index.ts');
  assert.ok(i18nSource.includes("import.meta.glob('../locales/*/*.json', { eager: true })"));

  const zh = locale('zh-CN', 'probeWorkspace');
  const en = locale('en-US', 'probeWorkspace');
  assert.deepEqual(
    [...flattenKeys(zh)].sort(),
    [...flattenKeys(en)].sort(),
    'zh-CN and en-US probeWorkspace dictionaries must expose identical keys',
  );
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify(en)), false, 'en-US probeWorkspace must not carry CJK copy');

  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeWorkspace');
    for (const tab of ['aria', 'ledger', 'canvas', 'models', 'timeline', 'more', 'reserved', 'reservedHint']) {
      assert.ok(isNonEmptyString(messages.tabs?.[tab]), `${language}: tabs.${tab} must be a non-empty string`);
    }
    for (const field of ['title', 'tag', 'subtitle', 'snapshot', 'refresh', 'loading', 'errorTitle', 'emptyTitle']) {
      assert.ok(isNonEmptyString(messages.canvas?.[field]), `${language}: canvas.${field} must be a non-empty string`);
    }
    for (const field of ['title', 'tag', 'subtitle']) {
      assert.ok(isNonEmptyString(messages.canvas?.models?.[field]), `${language}: canvas.models.${field} must be a non-empty string`);
    }
    for (const node of ['entry', 'queue', 'gates', 'execute', 'next']) {
      for (const field of ['name', 'eyebrow', 'headline', 'caption', 'metricUnit']) {
        assert.ok(
          isNonEmptyString(messages.canvas?.node?.[node]?.[field]),
          `${language}: canvas.node.${node}.${field} must be a non-empty string`,
        );
      }
    }
  }

  // Every static node/state text key referenced by MultiFlowCanvas must exist in both
  // locales (these are literal lookup tables, so i18n:check cannot see them as t()).
  for (const match of canvasSource.matchAll(/canvas\.(?:node|state)\.[A-Za-z0-9_.]+/g)) {
    const key = match[0];
    assert.ok(hasKey(zh, key), `zh-CN probeWorkspace is missing ${key}`);
    assert.ok(hasKey(en, key), `en-US probeWorkspace is missing ${key}`);
  }
  const nodeKeys = new Set(
    [...canvasSource.matchAll(/canvas\.node\.([a-z]+)\.(name|eyebrow|headline|caption|metricUnit)/g)]
      .map((match) => `${match[1]}.${match[2]}`),
  );
  assert.equal(nodeKeys.size, 25, 'expected 5 nodes x 5 localized text fields');
  const stateKeys = new Set(
    [...canvasSource.matchAll(/canvas\.state\.([a-z_]+)\.label/g)].map((match) => match[1]),
  );
  assert.equal(
    stateKeys.size,
    [...canvasSource.matchAll(/canvas\.state\.([a-z_]+)\.description/g)].length,
    'every localized state needs both label and description keys',
  );
  assert.ok(stateKeys.size >= 20, 'the canvas state vocabulary must be localized');
  for (const state of stateKeys) {
    for (const language of ['zh-CN', 'en-US'] as const) {
      const messages = locale(language, 'probeWorkspace');
      assert.ok(isNonEmptyString(messages.canvas?.state?.[state]?.label), `${language}: missing canvas.state.${state}.label`);
      assert.ok(
        isNonEmptyString(messages.canvas?.state?.[state]?.description),
        `${language}: missing canvas.state.${state}.description`,
      );
    }
  }

  // Every literal t('...') call in the new UI files must resolve in both dictionaries.
  for (const [name, content] of Object.entries({
    'ProbeCanvasPage.tsx': pageSource,
    'ProcessTabs.tsx': tabsSource,
    'MultiFlowCanvas.tsx': canvasSource,
    'ProbeParamsDrawer.tsx': source('features/probe-workspace/ProbeParamsDrawer.tsx'),
  })) {
    for (const match of content.matchAll(/(?<![\w.])t\(\s*'([^']+)'/g)) {
      const key = match[1];
      assert.ok(hasKey(zh, key), `${name}: zh-CN probeWorkspace is missing literal t key ${key}`);
      assert.ok(hasKey(en, key), `${name}: en-US probeWorkspace is missing literal t key ${key}`);
    }
  }
});

test('the canvas page reads only ledger + keySources and derives the view through buildCanvasModel', () => {
  assert.match(pageSource, /import \{ buildCanvasModel \} from '@\/features\/probe-canvas\/canvas-model';/);
  assert.match(pageSource, /import \{ MultiFlowCanvas \} from '@\/features\/probe-canvas\/MultiFlowCanvas';/);
  assert.match(pageSource, /import \{ ProcessTabs \} from '\.\/ProcessTabs';/);
  assert.match(pageSource, /import \{ ProbeParamsDrawer \} from '\.\/ProbeParamsDrawer';/);

  const apiMembers = [...pageSource.matchAll(/\bapi\.(\w+)/g)].map((match) => match[1]);
  assert.deepEqual(
    [...new Set(apiMembers)].sort(),
    ['keySources', 'probeFlowLedger'],
    'the canvas page must call only the two read-only snapshot endpoints',
  );
  assert.equal(apiMembers.length, 2, 'each read-only endpoint is wired exactly once');

  // Same query keys as the ledger so every view shares one snapshot. The account canvas
  // keeps 30s polling; the real-time model pipeline asks for a fresher 5s snapshot.
  assert.match(pageSource, /queryKey: \['probe-flow-ledger'\]/);
  assert.match(pageSource, /queryKey: \['key-sources'\]/);
  assert.match(pageSource, /queryFn: api\.probeFlowLedger/);
  assert.match(pageSource, /queryFn: api\.keySources/);
  assert.match(pageSource, /export const MODEL_PIPELINE_POLL_MS = 5_000;/);
  assert.match(pageSource, /refetchInterval: isModelView \? MODEL_PIPELINE_POLL_MS : 30_000/);
  assert.equal((pageSource.match(/refetchInterval:/g) ?? []).length, 1, 'only the ledger poll carries a refresh interval');

  // The model is built from both snapshot sources + runtime tz/locale, then the page
  // filters only the visible account or model flows and hands that derived model to
  // the pure canvas.
  assert.match(
    pageSource,
    /buildCanvasModel\(ledgerQuery\.data, keySourcesQuery\.data, \{ timeZone, locale \}\)/,
  );
  assert.match(
    pageSource,
    /<MultiFlowCanvas model=\{filteredModel\} \/>/,
  );
  assert.match(pageSource, /<ModelPipelineCanvas model=\{model\} \/>/);
  assert.match(pageSource, /const allFlows = useMemo\(\(\) => model\?\.flows \?\? \[\], \[model\]\);/);
  assert.match(pageSource, /const allModelFlows = useMemo/);
  assert.match(pageSource, /const visibleAccountFlows = useMemo/);
  assert.match(pageSource, /\.flatMap\(\(flow\) => flow\.modelFlows \?\? \[\]\)/);
  assert.match(pageSource, /setSiteFilter/);
  assert.match(pageSource, /setAccountFilter/);
  assert.match(pageSource, /mode="multiple"/);
  assert.match(pageSource, /canvas\.filters\.siteLabel/);
  assert.match(pageSource, /canvas\.filters\.accountLabel/);

  // No writes / no client-side fetching / no bypass of the query layer.
  for (const forbidden of ['useMutation', 'XMLHttpRequest', 'axios', 'sendBeacon', '.post(', '.put(', '.patch(', '.delete(']) {
    assert.equal(pageSource.includes(forbidden), false, `ProbeCanvasPage must stay read-only; found ${forbidden}`);
  }
  assert.equal(/\bfetch\(/.test(pageSource), false, 'ProbeCanvasPage must not call fetch() directly');
  for (const [name, content] of Object.entries({
    'MultiFlowCanvas.tsx': canvasSource,
    'ProcessTabs.tsx': tabsSource,
    'canvas-contract.ts': contractSource,
  })) {
    for (const forbidden of ['useQuery', 'useMutation', 'api.', 'XMLHttpRequest', 'axios', 'sendBeacon']) {
      assert.equal(content.includes(forbidden), false, `${name} must be presentational; found ${forbidden}`);
    }
    assert.equal(/\bfetch\(/.test(content), false, `${name} must not call fetch() directly`);
  }
  // canvas-model is pure derivation: it must not fetch. (Its malformed-snapshot
  // fallback is allowed to use Date.now(); real snapshots are judged at generatedAt,
  // which canvas-model.test.ts pins separately.)
  const modelCode = stripComments(modelSource);
  for (const forbidden of ['XMLHttpRequest', 'axios', 'useQuery']) {
    assert.equal(modelCode.includes(forbidden), false, `canvas-model.ts must be pure; found ${forbidden}`);
  }
  assert.equal(/\bfetch\(/.test(modelCode), false, 'canvas-model.ts must not call fetch() directly');

  // The two endpoints really are GET-only reads.
  const endpoints = source('api/endpoints.ts');
  assert.match(endpoints, /keySources: \(\) => get<KeySources>\(`\$\{ADMIN\}\/key-sources`\)/);
  assert.match(endpoints, /probeFlowLedger: \(\) => get<ProbeFlowLedger>\(`\$\{ADMIN\}\/probe-flow\/ledger`\)/);
});

test('MultiFlowCanvas renders one real flow per site/account with site budgets and live state counts', () => {
  // Each flow layout is built from model.flows, never from a static global node row.
  assert.match(canvasSource, /const flowList = model\.flows \?\? \[\];/);
  assert.match(canvasSource, /buildLayout\(flowList, model\.siteBudgets\)/);
  assert.match(canvasSource, /const flowList = model\.flows \?\? \[\];/);
  assert.match(canvasSource, /const \{ flow, y \} = flowLayout;/);
  assert.match(canvasSource, /flow\.accountName/);
  assert.match(canvasSource, /targetFlow\.itemsFor\[targetNode\.id\]\?\.\[activeState\.id\]/);

  // Node cards show real counts: metric from node.metric plus live state chips at the bottom.
  assert.match(canvasSource, /node\.metric/);
  assert.match(canvasSource, /node\.states[\s\S]*?\.filter\(\(state\) => state\.count > 0\)[\s\S]*?\.slice\(0, 2\)/);
  assert.match(canvasSource, /stateLabel\(state\)\} \$\{fmt\(state\.count\)\}/);

  // Site groups expose the per-site rule and real siteProbeUsage value; unknown is DASH.
  assert.match(canvasSource, /t\('canvas\.flow\.siteBudget', \{[\s\S]*?used: known \? fmt\(budget\?\.hourUsed \?\? 0\) : DASH/);
  assert.match(canvasSource, /t\('canvas\.flow\.siteAccounts', \{ count: group\.flows\.length \}\)/);
  assert.match(canvasSource, /t\('canvas\.flow\.statusFlows', \{[\s\S]*?flows: flowList\.length/);
  assert.match(canvasSource, /mf-budget-\$\{tone\}/);
  assert.match(canvasSource, /canvas\.flow\.accountOverline/);
  assert.match(canvasSource, /canvas\.flow\.loopLabel/);

  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeWorkspace');
    assert.deepEqual(
      headlinePlaceholders(messages.canvas.flow.siteBudget),
      ['budget', 'used'],
      `${language}: site budget label must interpolate the real usage and rule`,
    );
    for (const key of [
      'canvas.filters.aria',
      'canvas.filters.siteLabel',
      'canvas.filters.accountLabel',
      'canvas.filters.summary',
      'canvas.filters.clear',
      'canvas.flow.siteFull',
      'canvas.flow.siteOpen',
      'canvas.flow.siteUnknown',
      'canvas.labels.emptyFilter',
      'params.button',
      'params.title',
      'params.validityTitle',
      'params.validityEffect',
      'params.siteUsageTitle',
      'params.firstEffect',
    ]) {
      const [namespace, ...rest] = key.split('.');
      const root = namespace === 'canvas' ? messages.canvas : namespace === 'params' ? messages.params : undefined;
      assert.ok(root && hasKey(root, rest.join('.')), `${language}: missing ${key}`);
    }
  }
});

test('FR-UI-042: one flow spreads across alternating rows, separated into site sections and account swimlanes', () => {
  // Previous single-flow distribution restored inside each account lane:
  // entry (low) -> queue (high) -> gates (low) -> execute (high) -> next (low).
  assert.match(
    canvasSource,
    /const STAGE_Y: Record<CanvasNodeId, number> = \{[\s\S]*?entry: 118,[\s\S]*?queue: 16,[\s\S]*?gates: 118,[\s\S]*?execute: 16,[\s\S]*?next: 118,[\s\S]*?\};/,
  );
  assert.match(canvasSource, /const LANE_H = 238;/);
  assert.match(canvasSource, /const LANE_GAP = 16;/);
  assert.match(canvasSource, /const SITE_GAP = 26;/);
  assert.match(canvasSource, /const SITE_HEADER_H = 46;/);
  assert.match(canvasSource, /y: startY \+ SITE_HEADER_H \+ flowIndex \* \(LANE_H \+ LANE_GAP\)/);
  assert.match(canvasSource, /const height =\s*SITE_HEADER_H \+/);
  assert.match(canvasSource, /className=\{`mf-site-group mf-site-tone-\$\{group\.accent\}`\}/);
  assert.match(canvasSource, /className=\{`mf-lane\$\{laneActive \? ' is-active' : ''\}`\}/);
  assert.match(canvasSource, /className="mf-lane-rail"/);
  assert.match(canvasSource, /className="mf-site-badge"/);
  assert.match(canvasSource, /top: STAGE_Y\[node\.id\]/);
  assert.match(canvasSource, /d=\{stagePath\(stage, next, y\)\}/);
  assert.match(canvasSource, /d=\{loopPath\(y\)\}/);
  // Theme: base palette is light like the console, dark indigo only under data-theme=dark.
  assert.match(cssRule(canvasCss, '.mf'), /--mf-canvas:\s*#f2f0fa/);
  assert.match(canvasCss, /\[data-theme="dark"\] \.mf \{[\s\S]*?--mf-canvas:\s*#12102c/);
  assert.equal((canvasCss.match(/--mf-canvas:/g) ?? []).length, 2, 'exactly one light and one dark canvas base');
  assert.match(cssRule(canvasCss, '.mf-site-group'), /background:\s*var\(--mf-site-bg\)/);
  assert.match(cssRule(canvasCss, '.mf-lane'), /background:\s*var\(--mf-lane-bg\)/);
  assert.equal(/#fff(?:fff)?\b/.test(canvasSource), false, 'theme colours belong to CSS variables, not inline literals');
});

test('canvas page CSS keeps the flush full-height layout and never scrolls the page', () => {
  assert.equal(pageCss.includes('100vh'), false, 'use the flush shell height; no viewport-height hacks');
  assert.equal(canvasCss.includes('100vh'), false);

  // Flush shell content is a non-scrolling flex column; the page fills it and clips.
  const flushRule = cssRule(source('styles.css'), '.mh-content-flush');
  assert.match(flushRule, /display:\s*flex/);
  assert.match(flushRule, /flex-direction:\s*column/);
  assert.match(flushRule, /flex:\s*1 1 auto/);
  assert.match(flushRule, /min-height:\s*0/);
  assert.match(flushRule, /overflow:\s*hidden/);

  const pageRule = cssRule(pageCss, '.mh-probe-canvas-page');
  assert.match(pageRule, /display:\s*flex/);
  assert.match(pageRule, /flex-direction:\s*column/);
  assert.match(pageRule, /flex:\s*1 1 auto/);
  assert.match(pageRule, /min-width:\s*0/);
  assert.match(pageRule, /min-height:\s*0/);
  assert.match(pageRule, /overflow:\s*hidden/, 'the page root must not be a scroll container');
  assert.equal(/overflow(?:-y)?:\s*(?:auto|scroll)/.test(pageRule), false, 'the page root must not scroll');

  const stageRule = cssRule(pageCss, '.mh-probe-canvas-stage');
  assert.match(stageRule, /flex:\s*1 1 auto/, 'the stage must consume the remaining height');
  assert.match(stageRule, /min-height:\s*0/);
  assert.match(stageRule, /overflow:\s*hidden/);
  assert.match(stageRule, /position:\s*relative/);

  // The canvas itself is the full-height surface inside the stage; panning/zooming is
  // internal (the world transforms inside an overflow-hidden viewport).
  const canvasRule = cssRule(canvasCss, '.mf');
  assert.match(canvasRule, /flex:\s*1 1 0/);
  assert.match(canvasRule, /height:\s*100%/);
  assert.match(canvasRule, /min-height:\s*0/);
  assert.match(canvasRule, /overflow:\s*hidden/);
  assert.match(canvasRule, /position:\s*relative/);

  const viewportRule = cssRule(canvasCss, '.mf-viewport');
  assert.match(viewportRule, /position:\s*absolute/);
  assert.match(viewportRule, /inset:\s*0/);
  assert.match(viewportRule, /overflow:\s*hidden/);

  // The only vertical scrolling lives inside the inspector's paginated list.
  assert.match(cssRule(canvasCss, '.mf-list'), /overflow-y:\s*auto/);
  assert.match(cssRule(canvasCss, '.mf'), /overflow:\s*hidden/);

  // Wheel handling prevents the browser from scrolling/zooming the page around the canvas.
  assert.match(canvasSource, /event\.preventDefault\(\)/);
  assert.match(canvasSource, /onWheel=\{onWheel\}/);
  assert.match(canvasSource, /event\.preventDefault\(\)/);
  assert.match(canvasCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(pageCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(tabsCss, /@media \(prefers-reduced-motion: reduce\)/);
});

test('canvas budget keeps active-probe usage, legacy 30/h fallback, and v2 account-budget gates', () => {
  const modelCode = stripComments(modelSource);

  // Budget inputs: active-probe usage, read structurally; first-probe `siteUsage` is
  // never consulted, not even as a fallback.
  assert.match(modelCode, /const rawUsage = \(ledger as CanvasLedger\)\.siteProbeUsage;/);
  assert.match(modelCode, /const usageAvailable = Array\.isArray\(rawUsage\);/);
  assert.match(modelCode, /let budgetKnown = false;/);
  assert.match(modelCode, /if \(!accountBudget\.enabled\) \{[\s\S]*?usageAvailable &&[\s\S]*?siteHourBudget !== null &&[\s\S]*?dueRecords\.every\(/);
  assert.match(modelCode, /const budgetAccounts = ledger\.probeBudget\?\.accounts;/);
  assert.match(modelCode, /evaluateProbeBudgetGate\(\{/);
  assert.match(modelCode, /budgetKnown = dueRecords\.every\(\(record\) => record\.budget !== 'unknown'\);/);
  assert.match(modelCode, /CANVAS_SITE_PROBE_BUDGET_PER_HOUR = 30/);
  assert.match(modelCode, /export function canvasSiteProbeBudget\(/);
  assert.match(modelCode, /export function canvasLegacySiteProbeBudget\(/);
  assert.match(modelCode, /activeSiteRatePerHour/);
  assert.match(modelCode, /if \(!policy\.enabled\) return canvasLegacySiteProbeBudget\(ledger\);/);
  assert.match(modelCode, /if \(policy\.siteCapPerHour > 0\) return Math\.floor\(policy\.siteCapPerHour\);/);
  assert.match(modelCode, /const siteHourBudget = accountBudget\.enabled[\s\S]*?canvasLegacySiteProbeBudget\(ledger\)/);
  assert.match(modelCode, /used >= \(siteHourBudget as number\) \? 'full' : 'open'/);
  assert.match(modelCode, /const hourBudget = effectiveSiteHourBudget\(ledger, keySources, siteId\);/);
  assert.match(modelCode, /full: hourUsed === null \|\| hourBudget === null \? null : hourUsed >= hourBudget/);
  assert.match(modelCode, /function fullSites\(usageBySite: Map<number, number>, hourBudget: number\): number/);
  assert.equal(/\bsiteUsage\b/.test(modelCode), false, 'canvas-model.ts must never read the first-probe siteUsage field');
  assert.equal(/\bsiteProbeUsage\b/.test(modelCode), true);
  assert.equal(/\bsiteProbeUsage\?:\s*readonly CanvasSiteProbeUsageRow\[\] \| null/.test(stripComments(source(CANVAS_CONTRACT))), false);

  // The structural extension keeps old snapshots (without siteProbeUsage) type-valid.
  assert.match(modelSource, /siteProbeUsage\?: readonly CanvasSiteProbeUsageRow\[\] \| null;/);

  // Shared API type: new field is optional so old servers can omit it; siteUsage stays required.
  const types = source('api/types.ts');
  const typeStart = types.indexOf('export interface ProbeFlowLedger {');
  assert.ok(typeStart >= 0, 'missing ProbeFlowLedger interface');
  const typeEnd = types.indexOf('\n}', typeStart);
  const ledgerInterface = types.slice(typeStart, typeEnd);
  assert.match(ledgerInterface, /\bsiteProbeUsage\?: ProbeFlowLedgerSiteUsage\[\];/, 'siteProbeUsage must be optional in the shared type');
  assert.match(ledgerInterface, /\bsiteUsage: ProbeFlowLedgerSiteUsage\[\];/, 'existing siteUsage must remain required');
  assert.equal(/\bsiteProbeUsage: ProbeFlowLedgerSiteUsage\[\];/.test(ledgerInterface), false);
  assert.match(ledgerInterface, /\bfirstKeyUsage\?: ProbeFlowLedgerKeyUsage\[\];/, 'firstKeyUsage stays optional for older servers');

  // Backend: the ledger response emits siteProbeUsage next to siteUsage and always as
  // an array (never null), including for an empty database.
  const handler = repoFile('internal/httpapi/routeapi/probe_ledger.go');
  assert.match(handler, /SiteProbeUsage\s+\[\]probeLedgerSiteProbeUsageItem\s+`json:"siteProbeUsage"`/);
  assert.match(handler, /SiteProbeUsage:\s+make\(\[\]probeLedgerSiteProbeUsageItem, 0, len\(siteProbeUsage\)\)/);
  assert.match(handler, /siteProbeUsage, err := d\.Store\.ListSiteProbeUsage\(ctx, now\)/);
  const store = repoFile('internal/persistence/probe_ledger.go');
  assert.match(store, /func \(s \*Store\) ListSiteProbeUsage\(ctx context\.Context, now time\.Time\) \(\[\]ProbeLedgerSiteUsage, error\)/);
  assert.match(store, /WHERE kind = 'probe' AND at_ms >= \?/);
});

test('FR-UI-044: the 模型全流程 tab is one shared real-time pipeline per account, not a flow per model', () => {
  // Page: a real third tab on the same snapshot; the model view renders the pipeline
  // component for each visible account line and polls fresh snapshots every 5s.
  assert.match(pageSource, /export default function ProbeCanvasPage\(\{ view = 'account' \}: ProbeCanvasPageProps\)/);
  assert.match(pageSource, /const isModelView = view === 'model';/);
  assert.match(pageSource, /export const MODEL_PIPELINE_POLL_MS = 5_000;/);
  assert.match(pageSource, /refetchInterval: isModelView \? MODEL_PIPELINE_POLL_MS : 30_000/);
  assert.match(pageSource, /import \{ ModelPipelineCanvas \} from '@\/features\/probe-canvas\/ModelPipelineCanvas';/);
  assert.match(pageSource, /const visibleFlows = visibleAccountFlows;/);
  assert.match(pageSource, /<ModelPipelineCanvas model=\{model\} \/>/);
  assert.match(pageSource, /mh-probe-canvas-stage-pipeline/);
  assert.match(pageSource, /isModelView \? \(\s*<div className="mh-probe-canvas-stage mh-probe-canvas-stage-pipeline">/);
  assert.match(pageSource, /<MultiFlowCanvas model=\{filteredModel\} \/>/);
  assert.equal(pageSource.includes('summaryModels'), false, 'the dark pipeline view owns its account tabs instead of the light filter bar');
  assert.match(pageSource, /isModelView \? t\('canvas\.models\.title'\) : t\('canvas\.title'\)/);

  // Pure pipeline model: one shared line, one real station per model.
  assert.match(pipelineModelSource, /export const PIPELINE_STATION_IDS: readonly CanvasNodeId\[\] = \[/);
  assert.match(pipelineModelSource, /export const PIPELINE_VISIBLE_CAP = 4;/);
  assert.match(pipelineModelSource, /export function isHealthyParked\(chip: Pick<PipelineChip, 'station' \| 'state'>\): boolean/);
  assert.match(pipelineModelSource, /return chip\.station === 'next' && chip\.state === 'healthy';/);
  assert.match(pipelineModelSource, /export function chipPosition\(flow: CanvasModelFlow\): ChipPosition/);
  assert.match(pipelineModelSource, /export function buildPipelineAccounts\(flows: readonly CanvasFlow\[\]\): PipelineAccount\[\]/);
  assert.match(pipelineModelSource, /if \(count\('gates', 'budget'\) > 0\) return at\('gates', 'budget'\);/);
  assert.match(pipelineModelSource, /if \(count\('gates', 'site_gate'\) > 0\) return at\('gates', 'site_gate'\);/);
  assert.match(pipelineModelSource, /if \(count\('gates', 'account'\) > 0\) return at\('gates', 'account'\);/);
  assert.match(pipelineModelSource, /if \(queue\.p0 > 0\) return at\('queue', 'p0'\);/);
  assert.match(pipelineModelSource, /if \(count\('next', 'traffic_fresh'\) > 0\) return at\('next', 'traffic_fresh'\);/);
  assert.match(pipelineModelSource, /if \(count\('next', 'healthy'\) > 0\) return at\('next', 'healthy'\);/);
  assert.match(pipelineModelSource, /if \(flow\.total > 0 && count\('entry', 'disabled'\) === flow\.total\) return at\('entry', 'disabled'\);/);
  assert.match(pipelineModelSource, /if \(modelFlow\.total <= 0\) continue;/);
  assert.match(pipelineModelSource, /const events = \[\.\.\.\(flow\.executions \?\? \[\]\)\]/);

  // Component: one shared belt per account, chips are absolute at real station centers,
  // only a real station change moves the same chip; no timers, no loop, no replay tokens.
  assert.match(pipelineSource, /export function ModelPipelineCanvas\(/);
  assert.match(pipelineSource, /buildPipelineAccounts\(model\.flows \?\? \[\]\)/);
  assert.match(pipelineSource, /const accounts = useMemo\(\(\) => buildPipelineAccounts/);
  assert.match(pipelineSource, /export const PIPELINE_BELT_TOP = 132;/);
  assert.match(pipelineSource, /export const PIPELINE_CHIP_TOP = PIPELINE_BELT_TOP \+ 24;/);
  assert.match(pipelineSource, /export const PIPELINE_CHIP_ROW_STEP = 52;/);
  assert.match(pipelineSource, /const \[focusAccountId, setFocusAccountId\] = useState<string \| null>\(null\);/);
  assert.match(pipelineSource, /const focused = accounts\.find\(\(account\) => account\.id === focusAccountId\) \?\? accounts\[0\];/);
  assert.match(pipelineSource, /className="mp-account-tabs" role="tablist"/);
  assert.match(pipelineSource, /role="tab"/);
  assert.match(pipelineSource, /aria-selected=\{active\}/);
  assert.match(pipelineSource, /onClick=\{\(\) => \{\s*setFocusAccountId\(account\.id\);\s*setDrawer\(null\);/);
  assert.match(pipelineSource, /focused\.chips\.map\(\(chip\) =>/);
  assert.match(pipelineSource, /PIPELINE_STATION_IDS\.map\(\(station\) =>/);
  assert.match(pipelineSource, /className="mp-orb"/);
  assert.match(pipelineSource, /mp-station-\$\{station\}/);
  assert.match(pipelineSource, /className="mp-chip-layer"/);
  assert.match(pipelineSource, /const healthy = station === 'next' \? all\.filter\(\(chip\) => isHealthyParked\(chip\)\) : \[\];/);
  assert.match(pipelineSource, /const eligible = station === 'next' \? all\.filter\(\(chip\) => !isHealthyParked\(chip\)\) : all;/);
  assert.match(pipelineSource, /const visible = eligible\.slice\(0, PIPELINE_VISIBLE_CAP\);/);
  assert.match(pipelineSource, /const hidden = eligible\.slice\(PIPELINE_VISIBLE_CAP\);/);
  assert.match(pipelineSource, /poolTop = PIPELINE_CHIP_TOP \+ rows \* PIPELINE_CHIP_ROW_STEP;/);
  assert.match(pipelineSource, /placements\.set\(chip\.id, \{/);
  assert.match(pipelineSource, /pooled: true,/);
  assert.match(pipelineSource, /overflow: true,/);
  assert.match(pipelineSource, /aria-hidden=\{placement\.pooled \|\| placement\.overflow\}/);
  assert.match(pipelineSource, /placement\.pooled \? ' is-pooled' : ''/);
  assert.match(pipelineSource, /placement\.overflow \? ' is-overflow' : ''/);
  assert.match(pipelineSource, /left: placement\.left,\s*top: placement\.top,/);
  assert.match(pipelineSource, /key=\{chip\.id\}/);
  assert.match(pipelineSource, /className="mp-pool mp-tone-good"/);
  assert.match(pipelineSource, /openDrawer\(\{ accountId: focused\.id, kind: 'healthy' \}\)/);
  assert.match(pipelineSource, /className="mp-more"/);
  assert.match(pipelineSource, /openDrawer\(\{ accountId: focused\.id, kind: 'station', station \}\)/);
  assert.match(pipelineSource, /canvas\.models\.healthyPool/);
  assert.match(pipelineSource, /canvas\.models\.poolAria/);
  assert.match(pipelineSource, /canvas\.models\.moreAria/);
  assert.match(pipelineSource, /className="mp-drawer"/);
  assert.match(pipelineSource, /role="dialog"/);
  assert.match(pipelineSource, /className="mp-drawer-search"/);
  assert.match(pipelineSource, /type="search"/);
  assert.match(pipelineSource, /visibleDrawerChips\.map\(\(chip\) =>/);
  assert.match(pipelineSource, /event\.key === 'Escape' && drawer/);
  assert.match(pipelineSource, /canvas\.models\.liveNow/);
  assert.match(pipelineSource, /canvas\.models\.executionSummary/);
  assert.match(pipelineSource, /canvas\.models\.latestEvent/);
  assert.match(pipelineSource, /canvas\.labels\.modelCanvasAria/);
  assert.match(pipelineSource, /canvas\.labels\.emptyFilterModels/);
  assert.equal(/\bsetInterval\(|\brequestAnimationFrame\(|animationDelay|eventToken|replayCycle|REPLAY_SECONDS/.test(pipelineSource), false, 'the pipeline must not loop or replay anything');
  assert.equal(/(?:useQuery|useMutation|\bapi\.|XMLHttpRequest|axios|sendBeacon)/.test(pipelineSource), false, 'pipeline presentation must stay pure');
  assert.equal(/\bfetch\(/.test(pipelineSource), false);
  assert.equal(/(?:useQuery|useMutation|\bapi\.|XMLHttpRequest|axios|sendBeacon)/.test(pipelineModelSource), false, 'pipeline model must stay pure');

  // CSS: no @keyframes / animation declarations at all (only real-state transitions);
  // board scrolls inside .mp-scroll; the pool, +N and drawer share the dark palette.
  assert.equal(/@keyframes|animation(?:-name)?\s*:/.test(pipelineCss), false, 'there must be no looping animation in the pipeline CSS');
  assert.match(pipelineCss, /\.mp-chip[\s\S]*?transition:[\s\S]*?left 0\.95s cubic-bezier[\s\S]*?top 0\.95s cubic-bezier/);
  assert.match(pipelineCss, /\.mp-chip-layer[\s\S]*?position:\s*absolute[\s\S]*?pointer-events:\s*none/);
  assert.match(cssRule(pipelineCss, '.mp-belt'), /left:\s*calc\(10% - 104px\)/);
  assert.match(cssRule(pipelineCss, '.mp'), /--mp-bg-deep:\s*#060a1c/);
  assert.match(cssRule(pipelineCss, '.mp'), /background-color:\s*var\(--mp-bg-deep\)/);
  assert.match(cssRule(pipelineCss, '.mp'), /overflow-y:\s*hidden/);
  assert.match(cssRule(pipelineCss, '.mp-scroll'), /overflow-y:\s*auto/);
  assert.match(pipelineCss, /\.mp-chip\.is-pooled,\s*\.mp-chip\.is-overflow \{[\s\S]*?opacity:\s*0;/);
  assert.match(cssRule(pipelineCss, '.mp-pool'), /position:\s*absolute/);
  assert.match(cssRule(pipelineCss, '.mp-more'), /border:\s*1px dashed/);
  assert.match(cssRule(pipelineCss, '.mp-drawer'), /position:\s*absolute/);
  assert.match(cssRule(pipelineCss, '.mp-drawer-grid'), /overflow-y:\s*auto/);
  assert.match(cssRule(pipelineCss, '.mp-orb-ring'), /conic-gradient/);
  assert.match(cssRule(pipelineCss, '.mp-chip'), /border-radius:\s*999px/);
  assert.match(cssRule(pipelineCss, '.mp-account'), /flex:\s*1 0 auto/, 'the focused account must grow with its content so the board can scroll vertically');
  assert.match(cssRule(pipelineCss, '.mp-line'), /flex:\s*1 0 auto/, 'the shared line must never be squeezed and clipped by a short viewport');
  assert.equal(pipelineCss.includes('[data-theme='), false, 'the command-center board is always dark and does not switch with the console theme');
  assert.match(pipelineCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition:\s*none !important/);
  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeWorkspace');
    for (const key of [
      'tabs.models',
      'canvas.models.title',
      'canvas.models.tag',
      'canvas.models.subtitle',
      'canvas.models.boardTitle',
      'canvas.models.accountTabsAria',
      'canvas.models.statModels',
      'canvas.models.statEvidence',
      'canvas.models.statExecutions',
      'canvas.models.liveNow',
      'canvas.models.chipsAria',
      'canvas.models.executeHint',
      'canvas.models.executionSummary',
      'canvas.models.latestEvent',
      'canvas.models.noEvents',
      'canvas.models.healthyPool',
      'canvas.models.poolHint',
      'canvas.models.poolAria',
      'canvas.models.moreLabel',
      'canvas.models.moreAria',
      'canvas.models.drawerHealthyTitle',
      'canvas.models.drawerHealthySubtitle',
      'canvas.models.drawerStationTitle',
      'canvas.models.drawerStationSubtitle',
      'canvas.models.drawerSearchPlaceholder',
      'canvas.models.drawerShowing',
      'canvas.models.drawerEmpty',
      'canvas.models.closeDrawer',
      'canvas.labels.modelCanvasAria',
      'canvas.labels.emptyFilterModels',
      'canvas.flow.accountModels',
      'canvas.flow.modelKeys',
    ]) {
      assert.ok(hasKey(messages, key), `${language}: missing ${key}`);
    }
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.executionSummary), ['events', 'failed', 'passed', 'retry']);
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.latestEvent), ['model', 'status', 'time']);
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.poolAria), ['count']);
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.moreAria), ['count']);
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.drawerStationTitle), ['station']);
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.drawerStationSubtitle), ['count']);
    assert.deepEqual(headlinePlaceholders(messages.canvas.models.drawerShowing), ['total', 'visible']);
  }
});

test('the new canvas UI sources carry no hardcoded CJK copy (comments excluded)', () => {
  for (const relative of [
    CANVAS_PAGE,
    PROCESS_TABS,
    MULTI_FLOW_CANVAS,
    'features/probe-workspace/ProbeParamsDrawer.tsx',
    CANVAS_MODEL,
    CANVAS_CONTRACT,
    MODEL_PIPELINE,
    PIPELINE_MODEL,
  ]) {
    const code = stripComments(source(relative));
    assert.equal(
      /[\u3400-\u4dbf\u4e00-\u9fff]/.test(code),
      false,
      `${relative} hardcodes CJK text outside comments/locales`,
    );
  }
  // The locale dictionaries, not the components, hold the Chinese copy.
  assert.ok(/[\u4e00-\u9fff]/.test(JSON.stringify(locale('zh-CN', 'probeWorkspace'))));
});

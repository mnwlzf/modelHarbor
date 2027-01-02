import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildBackfillModel,
  classifyScope as classifyBackfill,
  repairInputFor,
  scopeCounts,
  scopeKey,
  scopeSearchText,
  taskIdentity,
} from '../src/features/log-probe/backfill-detail.ts';
import { classifyScope, hasScopeError } from '../src/features/log-probe/log-probe-model.ts';
import type { BillingBackfillScope } from '../src/api/types.ts';

// Account-day billing tasks expose model/taskModel "*" from the read-only APIs. The console
// localizes it for display only; keys, grouping and repair payloads must keep the raw "*".
const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');
const readJson = (relative: string): any => JSON.parse(read(relative));

function makeScope(over: Partial<BillingBackfillScope> = {}): BillingBackfillScope {
  const model = over.model ?? 'model-a';
  return {
    accountId: 1,
    accountName: 'Acme',
    siteId: 1,
    siteName: 'Main',
    model,
    taskModel: over.taskModel ?? model,
    day: '2027-01-02',
    page: 1,
    pageSize: 50,
    total: 10,
    scanCount: 0,
    nextAt: null,
    lastAt: null,
    lastError: '',
    approximate: false,
    noProgressReads: 0,
    stalled: false,
    paused: false,
    pausedReason: '',
    cooldownUntil: null,
    headTime: null,
    headId: 0,
    tailTime: null,
    tailId: 0,
    lookback: false,
    checkpointTime: null,
    checkpointId: 0,
    checkpointHit: false,
    cursorVersion: 7,
    activeUntil: null,
    readsInWindow: 0,
    ...over,
  };
}

test('all three namespaces ship the localized all-models label in zh-CN and en-US', () => {
  for (const namespace of ['backfillDetail', 'logProbe', 'cost']) {
    assert.equal(readJson(`../src/locales/zh-CN/${namespace}.json`).allModels, '全部模型', namespace);
    assert.equal(readJson(`../src/locales/en-US/${namespace}.json`).allModels, 'All models', namespace);
  }
});

test('day-task notices are not read errors or replays; real stalls and pauses take priority', () => {
  const reset = makeScope({ model: '*', lastError: 'stale_in_progress_reset' });
  const deep = makeScope({ model: '*', accountId: 2, page: 4, lastError: 'head_window_exhausted' });
  const paging = makeScope({ model: '*', accountId: 3, page: 6, lookback: true });
  for (const [scope, status] of [[reset, 'roundReset'], [deep, 'deepScan']] as const) {
    assert.equal(classifyScope(scope).status, status);
    assert.notEqual(classifyScope(scope).tone, 'red');
    assert.equal(hasScopeError(scope), false);
    assert.equal(classifyBackfill(scope, 0), status);
    assert.equal(classifyBackfill({ ...scope, paused: true }, 0), 'paused');
  }
  assert.equal(classifyBackfill(paging, 0), 'paging');
  assert.equal(classifyBackfill({ ...deep, stalled: true }, 0), 'replay');
  assert.equal(classifyScope({ ...deep, stalled: true }).status, 'stalled');
  const failed = makeScope({ model: '*', accountId: 4, lastError: 'upstream_unauthorized' });
  assert.equal(hasScopeError(failed), true);
  const snapshot = { generatedAt: '2027-01-02T12:00:00Z', scopes: [reset, deep, paging, failed], reads: [] };
  const { views } = buildBackfillModel(snapshot);
  assert.deepEqual(views.map((view) => view.status), ['error', 'deepScan', 'paging', 'roundReset']);
  assert.deepEqual(scopeCounts(views), { all: 4, replay: 0, overdue: 0, never: 0, error: 1, paused: 0 });
});

test('both languages explain the reset and head-to-deep handoff without reporting read errors', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const reasons = readJson(`../src/locales/${language}/errors.json`);
    const labels = readJson(`../src/locales/${language}/status.json`).billingTask;
    const cause = readJson(`../src/locales/${language}/backfillDetail.json`).cause.dayTask;
    assert.match(reasons.stale_in_progress_reset, language === 'zh-CN' ? /第 1 页.*检查点/ : /page 1.*checkpoint/i);
    assert.match(reasons.head_window_exhausted, language === 'zh-CN' ? /深扫/ : /deep scan/i);
    assert.match(cause.paging, /\{\{page\}\}/);
    assert.match(cause.reset, language === 'zh-CN' ? /自动唤醒/ : /wake.*automatically/i);
    for (const key of ['deepScan', 'roundReset', 'paging']) assert.ok(labels[key]);
  }
});

test('the "*" display mapping never changes keys, task identity, search text or the repair payload', () => {
  const dayScope = makeScope({ model: '*', taskModel: '*', cursorVersion: 7 });
  assert.equal(taskIdentity(dayScope), '*');
  assert.equal(scopeKey(dayScope), '1|*|2027-01-02');
  assert.notEqual(scopeKey(dayScope), scopeKey(makeScope({ model: 'model-a' })));
  assert.match(scopeSearchText(dayScope), /\*/);
  assert.deepEqual(repairInputFor(dayScope, 'restart_round'), {
    accountId: 1,
    model: '*',
    day: '2027-01-02',
    action: 'restart_round',
    expectedCursorVersion: 7,
  });
  // No taskScope field was introduced: the account-day scope is still identified by the raw "*".
  assert.equal(read('../src/features/log-probe/backfill-detail.ts').includes('taskScope'), false);
});

test('the localized all-models wording expands a "*" scope search text without matching named scopes', () => {
  const dayScope = makeScope({ model: '*', taskModel: '*' });
  const raw = scopeSearchText(dayScope);
  // The raw API text keeps "*" searchable and does not already contain either localized label.
  assert.ok(raw.includes('*'));
  assert.equal(raw.includes('全部模型'), false);
  assert.equal(raw.includes('all models'), false);
  // Mirrors scopeFilterText in BackfillDetailPage.tsx: raw text plus the localized wording.
  for (const label of ['全部模型', 'All models']) {
    const searchable = `${raw} ${raw.split('*').join(label.toLowerCase())}`;
    assert.ok(searchable.includes(label.toLowerCase()), label);
  }
  const named = scopeSearchText(makeScope({ model: 'gpt-5.6-luna' }));
  assert.equal(named.includes('全部模型'), false);
  assert.equal(named.includes('all models'), false);
});

test('backfill detail displays "*" as the localized label in labels, rows, detail, copy and repair', () => {
  const source = read('../src/features/log-probe/BackfillDetailPage.tsx');
  assert.match(source, /const ALL_MODELS = '\*';/);
  assert.match(source, /function modelText\(value: string, tr: TKey\): string \{\s*return value === ALL_MODELS \? tr\('allModels'\) : value;/);
  assert.match(source, /\[scope\.accountName, modelText\(scope\.model, tr\)\]/);
  // Dropdown option label, queue row, raw spelling, detail title, copy summary and repair modal.
  assert.match(source, /label: scopeLabel\(view\.scope, tr\)/);
  assert.match(source, /<b>\{modelText\(view\.scope\.model, tr\)\}<\/b>/);
  assert.match(source, /<code className="mh-bf-raw-spelling">\{modelText\(view\.scope\.taskModel, tr\)\}<\/code>/);
  assert.match(source, /<h2>\{modelText\(selected\.scope\.model, tr\)\}<\/h2>/);
  assert.match(source, /<code>\{modelText\(selected\.scope\.taskModel, tr\)\}<\/code>/);
  assert.match(source, /model: modelText\(s\.model, tr\)/);
  assert.match(source, /<code>\{modelText\(repairTarget\.taskModel, tr\)\}<\/code>/);
  assert.match(source, /<code>\{modelText\(repairTarget\.model, tr\)\}<\/code>/);
  // No user-visible model/taskModel is rendered raw anymore.
  for (const raw of [
    '{view.scope.model}',
    '{view.scope.taskModel}',
    '{selected.scope.model}',
    '{selected.scope.taskModel}',
    '{repairTarget.taskModel}',
    '{repairTarget.model}',
  ]) {
    assert.equal(source.includes(raw), false, `${raw} must go through modelText`);
  }
});

test('backfill detail search matches a "*" scope by both the raw key and the localized wording', () => {
  const source = read('../src/features/log-probe/BackfillDetailPage.tsx');
  // Raw scopeSearchText stays searchable and the localized all-models label is appended for "*" scopes.
  assert.match(source, /if \(!isAllModelsScope\(scope\)\) return raw;/);
  assert.match(source, /raw\.split\(ALL_MODELS\)\.join\(tr\('allModels'\)\.toLowerCase\(\)\)/);
  // Every filter path (visible list, category switch, typed search, clear, picker options) uses it.
  assert.match(source, /filterScopes\(views, category, queryText, tr\)/);
  assert.match(source, /filterScopes\(views, next, queryText, tr\)/);
  assert.match(source, /filterScopes\(views, category, value, tr\)/);
  assert.match(source, /searchText: `\$\{scopeFilterText\(view\.scope, tr\)\} \$\{scopeLabel\(view\.scope, tr\)\}`/);
  // Picking a "*" option fills the search box with the localized label, which the filter accepts.
  assert.match(source, /if \(view\) setQueryText\(scopeLabel\(view\.scope, tr\)\)/);
});

test('log probe shows "*" as the localized label in the model column, drawer title, copy text and search', () => {
  const source = read('../src/features/log-probe/LogProbePage.tsx');
  assert.match(source, /const ALL_MODELS = '\*';/);
  assert.match(source, /modelLabel: s\.model === ALL_MODELS \? t\('allModels'\) : s\.model/);
  assert.match(source, /className="mh-lp-model">\{s\.modelLabel\}</);
  assert.match(source, /className="mh-lp-drawer-title">\{selected\.modelLabel\}</);
  assert.match(source, /model: s\.modelLabel, account: s\.accountLabel/);
  assert.match(source, /\$\{s\.model\} \$\{s\.modelLabel\} \$\{s\.accountLabel\} \$\{s\.siteLabel\} \$\{s\.day\}/);
  // The row key keeps the raw model, so grouping never depends on the localized label.
  assert.match(source, /key: `\$\{s\.accountId\}\|\$\{s\.model\}\|\$\{s\.day\}`/);
});

test('cost freshness localizes "*" in the scope model column while keeping the raw row key', () => {
  const source = read('../src/features/cost/CostFresh.tsx');
  assert.match(source, /const ALL_MODELS = '\*';/);
  assert.match(source, /const label = value === ALL_MODELS \? t\('allModels'\) : value;/);
  assert.match(source, /return label \? <span className="mh-dp-wrap">\{label\}<\/span> : DASH;/);
  assert.match(source, /rowKey=\{\(scope\) => `\$\{scope\.accountId\}:\$\{scope\.siteId\}:\$\{scope\.model\}:\$\{scope\.day\}`\}/);
});

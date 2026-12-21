import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeChunks, routeForPath } from '../src/app/routes.ts';

// FR-UI-029 / FR-UI-030 / FR-UI-031 / DEC-034: the 运行 group exposes only two direct
// pages — 模型探测（原探测运行）and 日志探测. The old /runtime model-probe page is gone.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

test('运行 exposes only the renamed 模型探测 and 日志探测 as direct menu items', () => {
  const shell = source('app/AppShell.tsx');
  const start = shell.indexOf("label: t('nav.group.operations')");
  assert.ok(start >= 0, 'missing the 运行 group');
  const end = shell.indexOf("type: 'group'", start);
  assert.ok(end > start, 'missing the group boundary after 运行');
  const group = shell.slice(start, end);

  const modelAt = group.indexOf("key: '/runtime/probe', icon: <AimOutlined />, label: menuLabel('/runtime/probe', t('nav.modelProbe'))");
  const logAt = group.indexOf("key: '/runtime/log-probe', icon: <FileSearchOutlined />, label: menuLabel('/runtime/log-probe', t('nav.logProbe'))");
  assert.ok(modelAt >= 0, 'missing the renamed 模型探测 menu item');
  assert.ok(logAt > modelAt, 'missing the 日志探测 menu item after 模型探测');
  assert.equal(group.includes("key: '/runtime',"), false, 'the old 模型探测 /runtime menu item must be gone');
  assert.equal(group.includes('nav.probeLedger'), false, 'the 探测运行 label must be gone');
  assert.equal(group.includes('nav.runtime'), false, 'the 探测与观测 parent label must be gone');
  assert.equal(group.includes('<AimOutlined />, label: menuLabel(\'/runtime/probe\''), true);
  assert.equal(group.includes('<FileSearchOutlined />'), true);

  assert.equal(shell.includes('RUNTIME_SECTION_KEY'), false, 'the 探测与观测 submenu was removed');
  assert.equal(shell.includes('defaultOpenKeys'), false, 'no submenu should be opened by default anymore');
  assert.match(shell, /const selectedNavKey = isBackfillDetail \? '\/runtime\/log-probe' : currentPath;/);
  assert.match(shell, /selectedKeys=\{\[selectedNavKey\]\}/);
});

test('old model probe is deleted; retained pages keep routes, labels and breadcrumbs', () => {
  assert.equal(existsSync(join(srcRoot, 'features/runtime/RuntimePage.tsx')), false, 'old model probe page file is still present');
  assert.equal(existsSync(join(srcRoot, 'locales/zh-CN/runtime.json')), false, 'old runtime locale is still present');
  assert.equal(existsSync(join(srcRoot, 'locales/en-US/runtime.json')), false, 'old runtime locale is still present');

  const app = source('app/App.tsx');
  assert.equal(app.includes('RuntimePage'), false, 'old model probe must not be imported or routed');
  assert.match(app, /path="\/runtime\/probe" element=\{<ProbeLedgerPage \/>\}/);
  assert.match(app, /path="\/runtime\/log-probe" element=\{<LogProbePage \/>\}/);
  assert.match(app, /path="\/runtime\/log-probe\/backfill" element=\{<BackfillDetailPage \/>\}/);
  assert.match(app, /<Route path="\/runtime" element=\{<LegacyRedirect to="\/runtime\/probe" \/>\} \/>/);
  assert.match(app, /<Route path="\/probe-flow" element=\{<LegacyRedirect to="\/runtime\/probe" \/>\} \/>/);

  assert.equal(Object.keys(routeChunks).includes('/runtime'), false, 'old model probe chunk must be gone');
  assert.notEqual(routeChunks['/runtime/probe'], routeChunks['/runtime/log-probe']);
  assert.notEqual(routeChunks['/runtime/log-probe'], routeChunks['/runtime/log-probe/backfill']);
  assert.equal(routeForPath('/runtime'), undefined);
  assert.equal(routeForPath('/runtime/probe'), '/runtime/probe');
  assert.equal(routeForPath('/runtime/log-probe'), '/runtime/log-probe');
  assert.equal(routeForPath('/runtime/log-probe/backfill'), '/runtime/log-probe/backfill');
  assert.equal(routeForPath('/runtime/log-probe/backfill/evidence'), '/runtime/log-probe/backfill');
  assert.equal(routeForPath('/runtime/log-probe/evidence'), '/runtime/log-probe');
  assert.equal(routeForPath('/runtime-extra'), undefined);

  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes("'/runtime/probe': 'nav.modelProbe'"));
  assert.ok(shell.includes("'/runtime/log-probe': 'nav.logProbe'"));
  assert.ok(shell.includes("'/runtime/log-probe/backfill': 'nav.logProbeBackfill'"));
  assert.equal(shell.includes("'/runtime': 'nav.modelProbe'"), false, 'old /runtime page label must be gone');
  const pathsStart = shell.indexOf('const RUNTIME_PAGE_PATHS');
  const pathsEnd = shell.indexOf('];', pathsStart);
  const runtimePaths = shell.slice(pathsStart, pathsEnd);
  for (const path of [
    '/runtime/probe',
    '/runtime/log-probe',
    '/runtime/log-probe/backfill',
  ]) {
    assert.ok(runtimePaths.includes(`'${path}'`), `RUNTIME_PAGE_PATHS missing ${path}`);
  }
  assert.ok(shell.includes('...(inRuntimeSection'));
  assert.ok(shell.includes("{ title: t('nav.group.operations') }"));
  assert.equal(shell.includes("{ title: t('nav.runtime') }"), false, 'breadcrumb must not use 探测与观测');
  assert.ok(shell.includes("...(isBackfillDetail ? [{ title: t('nav.logProbe') }] : [])"));
  assert.ok(shell.includes('{ title: pageLabel }'));

  assert.ok(source('features/probe-ledger/ProbeLedgerPage.tsx').includes('api.probeFlowLedger'));
  assert.ok(source('features/log-probe/LogProbePage.tsx').includes('api.billingOverview'));
  assert.ok(source('features/log-probe/BackfillDetailPage.tsx').includes('api.billingBackfillDetail'));
});

test('probe labels use the agreed names in both languages', () => {
  const zh = locale('zh-CN', 'common');
  assert.equal(zh.nav.group.operations, '运行');
  assert.equal(zh.nav.modelProbe, '模型探测');
  assert.equal(zh.nav.logProbe, '日志探测');
  assert.equal(zh.nav.logProbeBackfill, '回填明细');
  assert.equal(zh.nav.runtime, undefined, '探测与观测 is no longer a navigation label');
  assert.equal(zh.nav.probeLedger, undefined, '探测运行 is no longer a navigation label');
  assert.equal(locale('zh-CN', 'probeLedger').page.title, '模型探测 · 因果台账');
  assert.equal(JSON.stringify(locale('zh-CN', 'logProbe')).includes('日志探针'), false);

  const en = locale('en-US', 'common');
  for (const key of ['modelProbe', 'logProbe', 'logProbeBackfill'] as const) {
    assert.equal(typeof en.nav[key], 'string');
    assert.ok(en.nav[key].trim().length > 0);
  }
  assert.equal(en.nav.runtime, undefined);
  assert.equal(en.nav.probeLedger, undefined);
  assert.equal(locale('en-US', 'probeLedger').page.title, 'Model probing · Causal ledger');
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify(locale('en-US', 'logProbe'))), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeChunks, routeForPath } from '../src/app/routes.ts';

// FR-UI-019 / FR-UI-029 / FR-UI-030 / FR-UI-031 / DEC-033: the probe pages are
// explicit children under 探测与观测, each with its own route and selected state.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

test('navigation exposes the runtime pages as independent children of 探测与观测', () => {
  const shell = source('app/AppShell.tsx');
  const start = shell.indexOf('key: RUNTIME_SECTION_KEY');
  assert.ok(start >= 0, 'missing the 探测与观测 submenu');
  const end = shell.indexOf("type: 'group'", start);
  const section = shell.slice(start, end);
  assert.ok(section.includes("label: t('nav.runtime')"));
  const modelAt = section.indexOf("key: '/runtime', label: menuLabel('/runtime', t('nav.modelProbe'))");
  const probeAt = section.indexOf("key: '/runtime/probe', label: menuLabel('/runtime/probe', t('nav.probeLedger'))");
  const logAt = section.indexOf("key: '/runtime/log-probe', label: menuLabel('/runtime/log-probe', t('nav.logProbe'))");
  assert.ok(modelAt >= 0, 'missing the 模型探测 menu item');
  assert.ok(probeAt > modelAt, 'missing the 探测运行 menu item');
  assert.ok(logAt > probeAt, 'missing the 日志探测 menu item');
  assert.match(shell, /defaultOpenKeys=\{\[RUNTIME_SECTION_KEY\]\}/);
  assert.match(shell, /const selectedNavKey = logProbeSection && isBackfillDetail \? '\/runtime\/log-probe' : currentPath;/);
  assert.match(shell, /selectedKeys=\{\[selectedNavKey\]\}/);
  assert.equal(shell.includes("currentPath === '/runtime/log-probe' ? '/runtime'"), false,
    'log probing must not keep 模型探测 selected');
});

test('each runtime page has its own route, page label, chunk and breadcrumb', () => {
  const app = source('app/App.tsx');
  assert.match(app, /path="\/runtime" element=\{<RuntimePage \/>\}/);
  assert.match(app, /path="\/runtime\/probe" element=\{<ProbeLedgerPage \/>\}/);
  assert.match(app, /path="\/runtime\/log-probe" element=\{<LogProbePage \/>\}/);
  assert.match(app, /path="\/runtime\/log-probe\/backfill" element=\{<BackfillDetailPage \/>\}/);
  assert.notEqual(routeChunks['/runtime'], routeChunks['/runtime/probe']);
  assert.notEqual(routeChunks['/runtime/log-probe'], routeChunks['/runtime/log-probe/backfill']);
  assert.equal(routeForPath('/runtime'), '/runtime');
  assert.equal(routeForPath('/runtime/probe'), '/runtime/probe');
  assert.equal(routeForPath('/runtime/log-probe'), '/runtime/log-probe');
  assert.equal(routeForPath('/runtime/log-probe/backfill'), '/runtime/log-probe/backfill');
  assert.equal(routeForPath('/runtime/log-probe/backfill/evidence'), '/runtime/log-probe/backfill');
  assert.equal(routeForPath('/runtime/log-probe/evidence'), '/runtime/log-probe');
  assert.equal(routeForPath('/runtime-extra'), undefined);

  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes("'/runtime': 'nav.modelProbe'"));
  assert.ok(shell.includes("'/runtime/probe': 'nav.probeLedger'"));
  assert.ok(shell.includes("'/runtime/log-probe': 'nav.logProbe'"));
  assert.ok(shell.includes("'/runtime/log-probe/backfill': 'nav.logProbeBackfill'"));
  const pathsStart = shell.indexOf('const RUNTIME_CHILD_PATHS');
  const pathsEnd = shell.indexOf('];', pathsStart);
  const runtimePaths = shell.slice(pathsStart, pathsEnd);
  for (const path of [
    '/runtime',
    '/runtime/probe',
    '/runtime/log-probe',
    '/runtime/log-probe/backfill',
  ]) {
    assert.ok(runtimePaths.includes(`'${path}'`), `RUNTIME_CHILD_PATHS missing ${path}`);
  }
  assert.ok(shell.includes('...(inRuntimeSection'));
  assert.ok(shell.includes("{ title: t('nav.group.operations') }"));
  assert.ok(shell.includes("{ title: t('nav.runtime') }"));
  assert.ok(shell.includes("...(isBackfillDetail ? [{ title: t('nav.logProbe') }] : [])"));
  assert.ok(shell.includes('{ title: pageLabel }'));

  assert.ok(source('features/runtime/RuntimePage.tsx').includes('ProbeOverview'));
  assert.ok(source('features/probe-ledger/ProbeLedgerPage.tsx').includes('api.probeFlowLedger'));
  assert.ok(source('features/log-probe/LogProbePage.tsx').includes('api.billingOverview'));
  assert.ok(source('features/log-probe/BackfillDetailPage.tsx').includes('api.billingBackfillDetail'));
});

test('probe labels use the agreed names in both languages', () => {
  const zh = locale('zh-CN', 'common');
  assert.equal(zh.nav.group.operations, '运行');
  assert.equal(zh.nav.runtime, '探测与观测');
  assert.equal(zh.nav.modelProbe, '模型探测');
  assert.equal(zh.nav.probeLedger, '探测运行');
  assert.equal(zh.nav.logProbe, '日志探测');
  assert.equal(zh.nav.logProbeBackfill, '回填明细');
  assert.equal(locale('zh-CN', 'runtime').workbench.title, '模型探测工作台');
  assert.equal(JSON.stringify(locale('zh-CN', 'logProbe')).includes('日志探针'), false);

  const en = locale('en-US', 'common');
  for (const key of ['modelProbe', 'probeLedger', 'logProbe', 'logProbeBackfill', 'runtime'] as const) {
    assert.equal(typeof en.nav[key], 'string');
    assert.ok(en.nav[key].trim().length > 0);
  }
  assert.equal(locale('en-US', 'runtime').workbench.title, 'Model probing workbench');
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify(locale('en-US', 'logProbe'))), false);
});

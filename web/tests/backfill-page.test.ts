import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTE_KITS } from '../src/app/ui-kit.ts';
import { isFlushRoute } from '../src/app/page-layout.ts';

// FR-UI-031: the backfill detail workbench is a native sub-page of 探测与观测 › 日志探测.
const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');
const read = (relative: string) => readFileSync(join(srcRoot, relative), 'utf8');
const readJson = (relative: string): any => JSON.parse(read(relative));
const flatten = (value: any, prefix = '', out: string[] = []): string[] => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, out);
  } else if (prefix) out.push(prefix);
  return out;
};

test('backfill detail is registered as an antd route, lazy chunk and flush data page', () => {
  const entry = ROUTE_KITS.find((item) => item.route === '/runtime/log-probe/backfill');
  assert.ok(entry, 'missing /runtime/log-probe/backfill route registration');
  assert.equal(entry.file, 'features/log-probe/BackfillDetailPage');
  assert.equal(entry.kit, 'antd');
  assert.ok(existsSync(join(srcRoot, `${entry.file}.tsx`)), 'missing BackfillDetailPage page file');

  const routes = read('app/routes.ts');
  assert.match(routes, /'\/runtime\/log-probe\/backfill': \(\) => import\('@\/features\/log-probe\/BackfillDetailPage'\)/);
  // More specific prefixes must come first so hover/idle prefetch warms the backfill chunk,
  // not just the /runtime overview chunk.
  assert.ok(
    routes.indexOf("'/runtime/log-probe/backfill':") < routes.indexOf("'/runtime':"),
    'backfill loader must precede /runtime for prefix prefetch',
  );
  assert.ok(routes.indexOf("'/runtime/log-probe':") < routes.indexOf("'/runtime':"));

  const app = read('app/App.tsx');
  assert.match(app, /lazy\(routeChunks\['\/runtime\/log-probe\/backfill'\]\)/);
  assert.match(app, /<Route path="\/runtime\/log-probe\/backfill" element=\{<BackfillDetailPage \/>\} \/>/);

  // Long reads must scroll inside the read table, so the route belongs to the flush data layout.
  assert.equal(isFlushRoute('/runtime/log-probe/backfill'), true);
  assert.equal(isFlushRoute('/runtime/log-probe'), true);
});

test('shell names the backfill page, extends the breadcrumb and keeps 日志探测 active', () => {
  const shell = read('app/AppShell.tsx');
  assert.match(shell, /'\/runtime\/log-probe\/backfill': 'nav\.logProbeBackfill'/);
  assert.match(shell, /const logProbeSection = currentPath === '\/runtime\/log-probe' \|\| currentPath === '\/runtime\/log-probe\/backfill'/);
  assert.match(shell, /const isBackfillDetail = currentPath === '\/runtime\/log-probe\/backfill'/);
  assert.match(shell, /const selectedNavKey = logProbeSection && isBackfillDetail \? '\/runtime\/log-probe' : currentPath;/);
  assert.match(shell, /selectedKeys=\{\[selectedNavKey\]\}/);
  assert.match(shell, /isBackfillDetail \? \[\{ title: t\('nav\.logProbe'\) \}\] : \[\]/);
  assert.match(shell, /\{ title: t\('nav\.runtime'\) \}/);

  for (const language of ['zh-CN', 'en-US']) {
    const common = readJson(`locales/${language}/common.json`);
    assert.equal(typeof common.nav.logProbeBackfill, 'string');
    assert.ok(common.nav.logProbeBackfill.length > 0);
    assert.equal(typeof common.nav.logProbe, 'string');
    assert.equal(typeof common.nav.runtime, 'string');
  }
  assert.equal(readJson('locales/zh-CN/common.json').nav.logProbeBackfill, '回填明细');

  // Both entry paths stay reachable: 探测与观测 -> 日志探测 -> 回填明细.
  assert.match(read('features/runtime/RuntimePage.tsx'), /navigate\('\/runtime\/log-probe'\)/);
  assert.match(read('features/log-probe/LogProbePage.tsx'), /navigate\('\/runtime\/log-probe\/backfill'\)/);
  for (const language of ['zh-CN', 'en-US']) {
    assert.equal(typeof readJson(`locales/${language}/logProbe.json`).actions.backfill, 'string');
  }
});

test('backfill detail ships a complete zh-CN / en-US namespace and antd-only page', () => {
  const zh = readJson('locales/zh-CN/backfillDetail.json');
  const en = readJson('locales/en-US/backfillDetail.json');
  const zhKeys = flatten(zh).sort();
  const enKeys = flatten(en).sort();
  assert.deepEqual(zhKeys, enKeys, 'backfillDetail key sets must match');
  assert.ok(zhKeys.length > 150, 'namespace should cover page, alert, KPIs, queue, cause, lane, table, copy');
  assert.equal(zh.page.title, '回填明细');
  // Required states from the approved option A are present in both languages.
  for (const key of [
    'cause.replayEmpty.title',
    'cause.replayFull.title',
    'cause.neverLate.title',
    'cause.neverWaiting.title',
    'cause.overdue.title',
    'cause.paused.title',
    'cause.error.title',
    'lane.status.replay',
    'reads.emptyTitle',
    'empty.title',
    'load.error',
  ]) {
    assert.ok(zhKeys.includes(key), `missing backfillDetail key ${key}`);
  }

  const page = read('features/log-probe/BackfillDetailPage.tsx');
  assert.match(page, /from 'antd'/);
  assert.equal(/@heroui\/react/.test(page), false, 'backfill page must stay on antd');
  // Comments are allowed to reference the spec section names; user-visible JSX copy must be i18n.
  const code = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(code), false, 'page must not hardcode CJK copy');
  for (const primitive of ['Select', 'Table', 'Segmented', 'Button', 'Alert', 'Empty', 'Skeleton', 'Tooltip']) {
    assert.ok(new RegExp(`\\b${primitive}\\b`).test(page), `page should compose antd ${primitive}`);
  }
  // Live data: the read query is polled and the page calls the dedicated read-only endpoint.
  assert.match(page, /api\.billingBackfillDetail/);
  assert.match(page, /refetchInterval:\s*30_000/);
  assert.match(page, /navigator\.clipboard\.writeText/);
  // The expand control is the 8th, right-most column via the shared EXPAND_COLUMN token;
  // the deprecated expandIconColumnIndex prop must not come back (it logs an antd error).
  assert.match(page, /columns\.push\(Table\.EXPAND_COLUMN\)/);
  assert.match(page, /expandIcon:/);
  assert.equal(/expandIconColumnIndex/.test(page), false, 'do not use deprecated expandIconColumnIndex');
  // No mock/review/offline labels survive from the approved prototype.
  for (const language of ['zh-CN', 'en-US']) {
    const text = JSON.stringify(readJson(`locales/${language}/backfillDetail.json`));
    assert.equal(/评审稿|review draft|review tag|离线快照|offline snapshot/i.test(text), false, `${language}: prototype labels leaked`);
  }
});

test('css consumes only semantic MH tokens and supports both modes', () => {
  const css = read('features/log-probe/BackfillDetailPage.css');
  assert.ok(css.length > 3000);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'no raw hex colors');
  assert.equal(/\brgba?\(/.test(css), false, 'no raw rgb/rgba colors');
  assert.equal(/\bhsla?\(/.test(css), false, 'no raw hsl colors');
  assert.match(css, /var\(--mh-bg-container\)/);
  assert.match(css, /var\(--mh-status-error\)/);
  assert.match(css, /var\(--mh-text-secondary\)/);
  assert.match(css, /@media \(max-width: 1180px\)/);
});

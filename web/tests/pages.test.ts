import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_SHELL, ROUTE_KITS } from '../src/app/ui-kit.ts';

// Page-level contract checks for M2 Wave A: the three billing routes are real antd pages,
// the M1 placeholder is gone, and every language ships the cost/pricing/cache namespaces.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

test('billing pages are registered as antd routes and the placeholder is removed', () => {
  const expected: Record<string, string> = {
    '/cost': 'features/cost/CostPage',
    '/pricing': 'features/pricing/PricingPage',
    '/cache': 'features/cache/CachePage',
  };
  for (const [route, file] of Object.entries(expected)) {
    const entry = ROUTE_KITS.find((item) => item.route === route);
    assert.ok(entry, `missing route ${route}`);
    assert.equal(entry.file, file);
    assert.equal(entry.kit, 'antd');
    assert.ok(existsSync(join(srcRoot, `${file}.tsx`)), `missing page file for ${route}`);
  }
  assert.equal(ROUTE_KITS.some((item) => item.file.includes('unavailable')), false);
  assert.equal(existsSync(join(srcRoot, 'features/unavailable')), false);
  assert.equal(APP_SHELL.kit, 'antd');
});

test('the three billing namespaces exist in every language and unavailable is gone', () => {
  for (const language of ['zh-CN', 'en-US']) {
    for (const namespace of ['cost', 'pricing', 'cache']) {
      const file = join(srcRoot, 'locales', language, `${namespace}.json`);
      assert.ok(existsSync(file), `missing ${language}/${namespace}.json`);
      const dictionary: unknown = JSON.parse(readFileSync(file, 'utf8'));
      assert.ok(dictionary !== null && typeof dictionary === 'object', `${language}/${namespace}.json is not an object`);
    }
    assert.equal(existsSync(join(srcRoot, 'locales', language, 'unavailable.json')), false);
  }
});

test('browser smoke only flags dotted i18n keys and checks project profit settings copy', () => {
  const smoke = readFileSync(join(resolve(here, '..', '..'), 'scripts/browser-smoke.mjs'), 'utf8');
  assert.match(smoke, /const rawI18nLeafKeys = new Set\(dottedLeafKeys\)/);
  assert.match(smoke, /zh-settings-profit/);
  assert.match(smoke, /en-settings-profit/);
  for (const language of ['zh-CN', 'en-US']) {
    const settings: any = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'settings.json'), 'utf8'));
    const profit: any = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'profit.json'), 'utf8'));
    assert.equal(typeof settings.tabs.profit.label, 'string');
    assert.equal(typeof profit.settings.connectionTitle, 'string');
  }
});

test('report pages use antd and localized copy', () => {
  const pageFiles = [
    'features/cost/CostPage.tsx',
    'features/pricing/PricingPage.tsx',
    'features/cache/CachePage.tsx',
  ];
  for (const relative of pageFiles) {
    const content = readFileSync(join(srcRoot, relative), 'utf8');
    assert.equal(/@heroui\/react/.test(content), false, `${relative} imports @heroui/react`);
    assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(content), false, `${relative} hardcodes CJK`);
    assert.ok(/from 'antd'/.test(content), `${relative} should compose antd components`);
  }
});

test('the standalone reports page is retired and old links redirect to cost', () => {
  assert.equal(ROUTE_KITS.some((item) => item.route === '/reports'), false);
  for (const file of ['ReportsPage.tsx', 'DailyUsageChart.tsx', 'report-data.ts']) {
    assert.equal(existsSync(join(srcRoot, 'features', 'reports', file)), false, `retired reports file still exists: ${file}`);
  }
  for (const language of ['zh-CN', 'en-US']) {
    assert.equal(existsSync(join(srcRoot, 'locales', language, 'reports.json')), false);
    const common = JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'common.json'), 'utf8'));
    assert.equal(common.nav.reports, undefined, `${language} still ships the reports navigation label`);
  }

  const app = readFileSync(join(srcRoot, 'app', 'App.tsx'), 'utf8');
  assert.equal(app.includes('ReportsPage'), false);
  assert.match(app, /<Route path="\/reports" element=\{<LegacyRedirect to="\/cost" \/>\} \/>/);
  const shell = readFileSync(join(srcRoot, 'app', 'AppShell.tsx'), 'utf8');
  assert.equal(shell.includes("'/reports'"), false);
  assert.equal(shell.includes('nav.reports'), false);
  const routes = readFileSync(join(srcRoot, 'app', 'routes.ts'), 'utf8');
  assert.equal(routes.includes("'/reports'"), false);
});

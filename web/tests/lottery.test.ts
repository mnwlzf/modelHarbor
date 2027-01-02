// FR-LOTTERY-001~008: settings payload, money rendering, route registration and label parity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildLotterySettingsInput,
  canRetryLotteryDraw,
  formatLotteryMoney,
  formatLotteryPercent,
  LOTTERY_TABS,
  lotterySettingsDraft,
  maskLotteryEmail,
  parseLotteryTab,
} from '../src/features/lottery/lottery-model.ts';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const srcRoot = join(root, 'src');
const settings = {
  enabled: true,
  sub2apiBaseUrl: 'https://sub2.example',
  hasSub2apiAdminKey: true,
  smtpEnabled: true,
  smtpHost: 'smtp.example',
  smtpPort: 465,
  smtpUsername: 'bot@example',
  smtpFrom: 'bot@example',
  smtpFromName: 'ModelHarbor',
  smtpUseTls: true,
  hasSmtpPassword: true,
  minUsageDaily: '10.0000000000',
  payoutRatioPercent: '3.0000',
  multiplierMin: '0.8000',
  multiplierMax: '1.2000',
  maxReward: '5.0000',
  dailyBudget: '50.0000',
};

test('lottery settings draft omits blank secrets and sends explicit clear flags', () => {
  const draft = lotterySettingsDraft(settings);
  const input = buildLotterySettingsInput(draft);
  assert.equal('sub2apiAdminKey' in input, false);
  assert.equal('smtpPassword' in input, false);
  assert.equal(input.clearSub2apiAdminKey, false);
  assert.equal(input.smtpPort, 465);
  const replaced = buildLotterySettingsInput({ ...draft, sub2apiAdminKey: ' new-key ', smtpPassword: 'p@ss' });
  assert.equal(replaced.sub2apiAdminKey, 'new-key');
  assert.equal(replaced.smtpPassword, 'p@ss');
  const cleared = buildLotterySettingsInput({ ...draft, sub2apiAdminKey: 'ignored', clearSub2apiAdminKey: true });
  assert.equal(cleared.clearSub2apiAdminKey, true);
  assert.equal('sub2apiAdminKey' in cleared, false);
});

test('lottery money and percent render with bounded decimals and unknown stays a dash', () => {
  assert.equal(formatLotteryMoney('3.6000000000'), '$3.60');
  assert.equal(formatLotteryMoney('0.00'), '$0.00');
  assert.equal(formatLotteryMoney(null), '—');
  assert.equal(formatLotteryMoney(''), '—');
  assert.equal(formatLotteryPercent('0.03000000'), '3.00%');
  assert.equal(formatLotteryPercent(undefined), '—');
  assert.equal(maskLotteryEmail('user@example.com'), 'use***@example.com');
  assert.equal(maskLotteryEmail('ab@example.com'), 'a***@example.com');
});

test('lottery tabs are URL-backed and failed draws alone are retryable', () => {
  assert.deepEqual([...LOTTERY_TABS], ['draws', 'bindings', 'commands']);
  for (const tab of LOTTERY_TABS) assert.equal(parseLotteryTab(tab), tab);
  assert.equal(parseLotteryTab('bad'), 'draws');
  assert.equal(parseLotteryTab(null), 'draws');
  assert.equal(parseLotteryTab('settings'), 'draws', 'legacy settings tab falls back while the page redirects');
  assert.equal(canRetryLotteryDraw({ status: 'failed' }), true);
  for (const status of ['pending', 'unknown', 'credited', 'no_prize'] as const) {
    assert.equal(canRetryLotteryDraw({ status }), false);
  }
});

test('lottery routes and bilingual namespaces are registered', () => {
  const routes = readFileSync(join(srcRoot, 'app', 'routes.ts'), 'utf8');
  const app = readFileSync(join(srcRoot, 'app', 'App.tsx'), 'utf8');
  const kit = readFileSync(join(srcRoot, 'app', 'ui-kit.ts'), 'utf8');
  const shell = readFileSync(join(srcRoot, 'app', 'AppShell.tsx'), 'utf8');
  assert.match(routes, /'\/lottery': \(\) => import\('@\/features\/lottery\/LotteryPage'\)/);
  assert.match(app, /<Route path="\/lottery" element=\{<LotteryPage \/>\} \/>/);
  assert.match(kit, /route: '\/lottery'.*kit: 'antd'/);
  assert.match(shell, /key: '\/lottery'.*nav\.lottery/);

  const zh = JSON.parse(readFileSync(join(srcRoot, 'locales', 'zh-CN', 'lottery.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(srcRoot, 'locales', 'en-US', 'lottery.json'), 'utf8'));
  const flatten = (value: unknown, prefix = ''): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key))
      : [prefix];
  assert.deepEqual(flatten(zh).sort(), flatten(en).sort());
  for (const file of ['zh-CN', 'en-US']) {
    const errors = JSON.parse(readFileSync(join(srcRoot, 'locales', file, 'errors.json'), 'utf8'));
    assert.ok(errors.invalid_lottery_settings);
    assert.ok(errors.lottery_not_configured);
    const common = JSON.parse(readFileSync(join(srcRoot, 'locales', file, 'common.json'), 'utf8'));
    assert.ok(common.nav.lottery);
  }
});

test('lottery settings panel calls every hook before loading/error early returns', () => {
  // Regression: Form.useWatch used to sit inside JSX after the loading return. The
  // first render had fewer hooks than the data-arrival render, so React crashed with
  // "Rendered more hooks than during the previous render" and blanked the page.
  const page = readFileSync(join(srcRoot, 'features', 'lottery', 'LotterySettingsPanel.tsx'), 'utf8');
  const loadingReturn = page.indexOf('if (settingsQuery.isLoading)');
  const firstHook = page.indexOf('Form.useWatch(');
  assert.ok(loadingReturn > 0, 'loading branch should exist');
  assert.ok(firstHook > 0 && firstHook < loadingReturn, 'Form.useWatch must be before the loading return');
  assert.equal((page.match(/Form\.useWatch\(/g) ?? []).length, 2);
  assert.equal(page.includes('disabled={Form.useWatch'), false, 'do not call hooks inline inside JSX');
  assert.match(page, /const clearSub2apiAdminKey = Form\.useWatch\('clearSub2apiAdminKey', form\) === true/);
  assert.match(page, /const clearSmtpPassword = Form\.useWatch\('clearSmtpPassword', form\) === true/);
  assert.match(page, /disabled=\{clearSub2apiAdminKey\}/);
  assert.match(page, /disabled=\{clearSmtpPassword\}/);
});

test('lottery page keeps only operational ledgers and links activity settings to Global Settings', () => {
  const page = readFileSync(join(srcRoot, 'features', 'lottery', 'LotteryPage.tsx'), 'utf8');
  assert.equal(page.includes('LotterySettingsForm'), false, 'the activity form must not be duplicated on /lottery');
  assert.equal(page.includes("key: 'settings'"), false, 'the four-tab settings page is retired');
  assert.ok(page.includes("navigate('/settings?tab=lottery')"), 'the page links to the Global Settings lottery tab');
  assert.ok(page.includes("rawTab === 'settings'"), 'old ?tab=settings bookmarks are redirected');
  for (const tab of ['draws', 'bindings', 'commands']) {
    assert.ok(page.includes(`key: '${tab}'`), `lottery page keeps the ${tab} tab`);
  }
  const panel = readFileSync(join(srcRoot, 'features', 'lottery', 'LotterySettingsPanel.tsx'), 'utf8');
  assert.equal((panel.match(/id="lottery\./g) ?? []).length, 19, 'lottery settings keeps all 19 fields');
  assert.ok(panel.includes('SettingsSaveDock scope="lottery"'));
  assert.ok(panel.includes("useSettingsDirtyReporter('lottery', dirty)"));
});

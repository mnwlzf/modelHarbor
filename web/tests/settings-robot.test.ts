import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isSettingsAnchor,
  parseSettingsTab,
  resolveSettingsTab,
  SETTING_ANCHORS,
  SETTINGS_TABS,
  settingsTabHref,
} from '../src/features/settings/SettingsPageModel.ts';

// FR-UI-020 / FR-QQ-001 / DEC-062: robot credentials remain the single editable surface
// on the Global Settings robot tab; the QQ bot page keeps only operating ledgers.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const source = (path: string) => readFileSync(join(srcRoot, path), 'utf8');
const locale = (language: string, namespace: string) =>
  JSON.parse(readFileSync(join(srcRoot, `locales/${language}/${namespace}.json`), 'utf8'));

test('settings tabs keep legacy links working and deep-link robot directly', () => {
  assert.deepEqual([...SETTING_ANCHORS], [
    'settings-gateway',
    'settings-retention',
    'settings-scheduler',
    'settings-appearance',
    'settings-about',
    'settings-danger',
  ]);
  assert.deepEqual([...SETTINGS_TABS], [
    'entry', 'first', 'active', 'budget', 'schedule', 'media', 'tasks', 'profit', 'robot', 'lottery', 'system',
  ]);
  assert.equal(parseSettingsTab(null), 'entry');
  assert.equal(parseSettingsTab('mystery'), 'entry');
  assert.equal(parseSettingsTab('general'), 'entry');
  assert.equal(parseSettingsTab('probe'), 'first');
  for (const tab of SETTINGS_TABS) {
    assert.equal(parseSettingsTab(tab), tab);
    if (tab !== 'entry') assert.equal(settingsTabHref(tab), `/settings?tab=${tab}`);
  }
  assert.equal(settingsTabHref('entry'), '/settings');
  assert.equal(resolveSettingsTab(null, 'settings-about'), 'system');
  assert.equal(resolveSettingsTab(null, 'settings-retention'), 'tasks');
  assert.equal(resolveSettingsTab('robot', null, '#first'), 'robot');
  assert.equal(isSettingsAnchor('settings-about'), true);
  assert.equal(isSettingsAnchor('unknown'), false);
});

test('global settings is the only editable credential surface and mounts the robot panel', () => {
  const settings = source('features/settings/SettingsPage.tsx');
  assert.ok(settings.includes("import { QqbotSettingsTab } from '@/features/qqbot/QqbotSettingsTab';"));
  assert.ok(settings.includes('<QqbotSettingsTab overview={qqbotOverviewQuery.data} />'));
  assert.ok(settings.includes("import { SettingsDirtyProvider, SettingsPanel } from './SettingsUi';"));
  assert.ok(settings.includes('parseLotteryTab') === false);
  assert.ok(settings.includes("import './SettingsPage.css';"));
  assert.equal(settings.includes('SettingsQqbotCard'), false);
  assert.equal(existsSync(join(srcRoot, 'features/settings/SettingsQqbotCard.tsx')), false, 'the old wrapper card is retired');

  const panel = source('features/qqbot/QqbotSettingsTab.tsx');
  assert.ok(panel.includes('SettingsSaveDock scope="qqbot"'));
  assert.ok(panel.includes("useSettingsDirtyReporter('qqbot', dirty)"));
  assert.ok(panel.includes('Input.Password'));
  assert.ok(panel.includes('autoComplete="new-password"'));
  assert.ok(panel.includes('api.qqbotSettings'));
  assert.ok(panel.includes('api.updateQqbotSettings'));
  assert.ok(panel.includes('api.verifyQqbot'));
  assert.ok(panel.includes('SettingsSection'));
  assert.equal(panel.includes('embedded = false'), false, 'the panel is no longer a dual-mode legacy card');
});

test('the QQ bot page links to global robot settings and no longer renders the credential form', () => {
  const page = source('features/qqbot/QqbotPage.tsx');
  assert.ok(!page.includes('QqbotSettingsTab'));
  assert.ok(page.includes('navigate(qqbotSettingsHref())'));
  assert.ok(page.includes("t('page.settingsAction')"));
  assert.ok(page.includes("key: 'targets'"));
  assert.ok(!page.includes("key: 'settings'"));
});

test('settings typography and navigation use bilingual labels and semantic tokens', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    assert.equal(Object.keys(settings.tabs).length, 11);
    assert.equal(typeof settings.tabs.robot.label, 'string');
    assert.equal(typeof settings.tabs.lottery.label, 'string');
    assert.equal(typeof settings.layout.search, 'string');
    assert.equal(typeof settings.layout.status.issues, 'string');
    for (const key of ['gateway', 'probe', 'retention', 'profit', 'qqbot', 'lottery']) {
      assert.equal(typeof settings.layout.save[key], 'string');
      assert.equal(typeof settings.layout.saveNote[key], 'string');
    }
    const qqbot = locale(language, 'qqbot');
    assert.ok(qqbot.page.settingsAction);
    assert.ok(qqbot.page.description);
  }
  const css = source('features/settings/SettingsPage.css');
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css));
  assert.ok(!/\brgba?\(/i.test(css));
  assert.ok(css.includes('var(--mh-brand)'));
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes('@media (max-width: 1020px)'));
  assert.ok(css.includes('scroll-margin-top'));
});

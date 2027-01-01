import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isSettingsAnchor,
  parseSettingsTab,
  SETTING_ANCHORS,
  settingsTabHref,
} from '../src/features/settings/SettingsPageModel.ts';

// FR-UI-020 / FR-QQ-001：机器人凭证在全局设置中只有一份，原 /qqbot 仍处理运营对象。
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const source = (path: string) => readFileSync(join(srcRoot, path), 'utf8');
const locale = (language: string, namespace: string) =>
  JSON.parse(readFileSync(join(srcRoot, `locales/${language}/${namespace}.json`), 'utf8'));

test('settings tabs keep unknown values on general and deep-link robot directly', () => {
  assert.deepEqual([...SETTING_ANCHORS], [
    'settings-gateway',
    'settings-retention',
    'settings-scheduler',
    'settings-appearance',
    'settings-about',
    'settings-danger',
  ]);
  assert.equal(parseSettingsTab(null), 'general');
  assert.equal(parseSettingsTab('mystery'), 'general');
  for (const tab of ['probe', 'profit', 'robot'] as const) {
    assert.equal(parseSettingsTab(tab), tab);
    assert.equal(settingsTabHref(tab), `/settings?tab=${tab}`);
  }
  assert.equal(settingsTabHref('general'), '/settings');
  assert.equal(isSettingsAnchor('settings-about'), true);
  assert.equal(isSettingsAnchor('unknown'), false);
});

test('global settings is the only editable credential surface', () => {
  const settings = source('features/settings/SettingsPage.tsx');
  assert.ok(settings.includes("import { SettingsQqbotCard } from './SettingsQqbotCard';"));
  assert.ok(settings.includes('<SettingsQqbotCard overview={qqbotOverviewQuery.data} />'));
  assert.ok(settings.includes("const ROBOT_TAB = 'robot';"));
  assert.ok(settings.includes('parseSettingsTab(searchParams.get(TAB_PARAM))'));
  assert.ok(settings.includes("['qqbot', 'overview']"));
  assert.ok(settings.includes('t(\'page.eyebrow\')'));
  assert.ok(!settings.includes('Harbor Control'));
  assert.ok(settings.includes('SETTING_ANCHORS[0]'));
  assert.ok(settings.includes('aria-current='));
  assert.ok(settings.includes("import './SettingsPage.css';"));

  const card = source('features/settings/SettingsQqbotCard.tsx');
  assert.ok(card.includes("from '@/features/qqbot/QqbotSettingsTab'"));
  assert.ok(card.includes('<QqbotSettingsTab overview={overview} embedded />'));
  assert.ok(card.includes("useTranslation(['settings', 'common'])"));
});

test('the QQ bot page links to global robot settings and no longer renders the credential form', () => {
  const page = source('features/qqbot/QqbotPage.tsx');
  assert.ok(!page.includes('QqbotSettingsTab'));
  assert.ok(page.includes('navigate(qqbotSettingsHref())'));
  assert.ok(page.includes("t('page.settingsAction')"));
  assert.ok(page.includes("key: 'targets'"));
  assert.ok(!page.includes("key: 'settings'"));

  const settings = source('features/qqbot/QqbotSettingsTab.tsx');
  assert.ok(settings.includes('embedded = false'));
  assert.ok(settings.includes("embedded ? 'small' : 'middle'"));
  assert.ok(settings.includes("embedded ? null :"));
  assert.ok(settings.includes('Input.Password'));
  assert.ok(settings.includes('autoComplete="new-password"'));
  assert.ok(settings.includes('api.qqbotSettings'));
  assert.ok(settings.includes('api.updateQqbotSettings'));
  assert.ok(settings.includes('api.verifyQqbot'));
});

test('settings typography and navigation use bilingual labels and semantic tokens', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    assert.ok(settings.tabs.robot);
    assert.ok(settings.robot.cardTitle);
    assert.ok(settings.robot.cardDescription);
    assert.ok(settings.runtime.timezone.includes('{{timeZone}}'));
    for (const key of ['gateway', 'retention', 'scheduler', 'appearance', 'about', 'danger']) {
      assert.ok(settings.index[`${key}Hint`]);
      assert.ok(settings.sections[`${key}Hint`]);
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

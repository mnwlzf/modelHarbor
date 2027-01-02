import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SETTINGS_FIELD_TOTAL,
  SETTINGS_PROBE_TABS,
  SETTINGS_SAVE_SCOPES,
  SETTINGS_TABS,
  SETTINGS_TAB_COUNTS,
  SETTINGS_TAB_SCOPE,
  isSettingsAnchor,
  parseSettingsTab,
  resolveSettingsTab,
  settingsTabHref,
} from '../src/features/settings/SettingsPageModel.ts';

// FR-UI-020 / FR-UI-043 / FR-UI-037 / FR-LOTTERY-008 (DEC-062):
// Global Settings is an 11-tab top rail with 86 fields. Probe tabs share one draft;
// daily lottery configuration moved from /lottery to the Global Settings lottery tab.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const source = (relative: string) => readFileSync(join(srcRoot, relative), 'utf8');
const stripComments = (content: string) =>
  content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const locale = (language: string, namespace: string): Record<string, any> =>
  JSON.parse(readFileSync(join(srcRoot, `locales/${language}/${namespace}.json`), 'utf8'));

const DESIGN_TABS = [
  'entry',
  'first',
  'active',
  'budget',
  'schedule',
  'media',
  'tasks',
  'profit',
  'robot',
  'lottery',
  'system',
] as const;

const DESIGN_COUNTS: Record<string, number> = {
  entry: 2,
  first: 12,
  active: 8,
  budget: 8,
  schedule: 7,
  media: 10,
  tasks: 1,
  profit: 7,
  robot: 10,
  lottery: 19,
  system: 2,
};

test('the settings rail has eleven top tabs and 86 visible fields', () => {
  assert.deepEqual([...SETTINGS_TABS], [...DESIGN_TABS]);
  assert.deepEqual(SETTINGS_TAB_COUNTS, DESIGN_COUNTS);
  assert.equal(SETTINGS_FIELD_TOTAL, 86);
  assert.deepEqual([...SETTINGS_PROBE_TABS], ['first', 'active', 'budget', 'schedule', 'media']);

  let sum = 0;
  for (const tab of SETTINGS_PROBE_TABS) {
    assert.equal(SETTINGS_TAB_SCOPE[tab], 'probe', `${tab} shares the probe save domain`);
    sum += SETTINGS_TAB_COUNTS[tab];
  }
  assert.equal(sum, 45, 'five probe tabs carry all 45 probe fields');
  assert.deepEqual([...SETTINGS_SAVE_SCOPES], ['gateway', 'probe', 'retention', 'profit', 'qqbot', 'lottery']);
});

test('tab and anchor deep links keep old bookmarks usable', () => {
  assert.equal(parseSettingsTab(null), 'entry');
  assert.equal(parseSettingsTab('mystery'), 'entry');
  assert.equal(parseSettingsTab('general'), 'entry');
  assert.equal(parseSettingsTab('probe'), 'first');
  for (const tab of SETTINGS_TABS) assert.equal(parseSettingsTab(tab), tab);

  assert.equal(resolveSettingsTab(null, 'settings-retention'), 'tasks');
  assert.equal(resolveSettingsTab('general', 'settings-appearance'), 'system');
  assert.equal(resolveSettingsTab(null, null, '#budget'), 'budget');
  assert.equal(resolveSettingsTab('robot', null, '#first'), 'robot', 'explicit tab wins over hash');
  assert.equal(resolveSettingsTab('probe'), 'first');
  assert.equal(isSettingsAnchor('settings-danger'), true);
  assert.equal(isSettingsAnchor('unknown'), false);

  assert.equal(settingsTabHref('entry'), '/settings');
  for (const tab of SETTINGS_TABS.filter((key) => key !== 'entry')) {
    assert.equal(settingsTabHref(tab), `/settings?tab=${tab}`);
  }
});

test('both languages ship the eleven tab metadata and shared page layout copy', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    assert.deepEqual(Object.keys(settings.tabs).sort(), [...DESIGN_TABS].sort());
    for (const tab of DESIGN_TABS) {
      for (const field of ['label', 'kicker', 'description']) {
        assert.equal(typeof settings.tabs[tab][field], 'string', `${language}: tabs.${tab}.${field}`);
        assert.ok(settings.tabs[tab][field].trim().length > 0, `${language}: empty tabs.${tab}.${field}`);
      }
    }
    for (const key of [
      'search',
      'searchAria',
      'searchPlaceholder',
      'searchEmpty',
      'closeSearch',
      'tablistAria',
      'scrollPrev',
      'scrollNext',
      'tabHint',
      'fieldHint',
      'sharedProbe',
      'statusAria',
      'writable',
      'mixed',
      'localPrefs',
      'saved',
      'dirty',
      'reset',
    ]) {
      assert.equal(typeof settings.layout[key], 'string', `${language}: layout.${key}`);
      assert.ok(settings.layout[key].trim().length > 0, `${language}: empty layout.${key}`);
    }
    for (const key of ['database', 'gateway', 'workers', 'robot', 'lottery', 'issues', 'timezone', 'available', 'unavailable', 'enabled', 'disabled']) {
      assert.equal(typeof settings.layout.status[key], 'string', `${language}: layout.status.${key}`);
    }
    for (const key of SETTINGS_SAVE_SCOPES) {
      assert.equal(typeof settings.layout.save[key], 'string', `${language}: layout.save.${key}`);
      assert.equal(typeof settings.layout.saveNote[key], 'string', `${language}: layout.saveNote.${key}`);
    }
    if (language === 'en-US') {
      assert.equal(
        /[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify({ tabs: settings.tabs, layout: settings.layout })),
        false,
        'English tab/layout copy must not contain CJK',
      );
    }
  }
});

test('the page renders top tabs, searchable fields and independent save domains', () => {
  const page = stripComments(source('features/settings/SettingsPage.tsx'));
  for (const token of [
    "import { SettingsDirtyProvider, SettingsPanel } from './SettingsUi';",
    "import { ProbeSettingsPanels } from './ProbeSettingsCard';",
    "import { GatewaySettingsPanel } from './GatewaySettingsCard';",
    "import { RetentionSettingsPanel } from './RetentionSettingsCard';",
    "import { ProfitSettingsPanel } from './ProfitSettingsCard';",
    "import { QqbotSettingsTab } from '@/features/qqbot/QqbotSettingsTab';",
    "import { LotterySettingsPanel } from '@/features/lottery/LotterySettingsPanel';",
    'collectFieldCommands',
    'data-settings-field',
    "t('layout.searchShortcut')",
    'SETTINGS_TABS.map',
    'useSearchParams',
    '{ replace: true }',
    '<ProbeSettingsPanels activeTab={activeTab} />',
    '<QqbotSettingsTab overview={qqbotOverviewQuery.data} />',
    '<LotterySettingsPanel />',
  ]) {
    assert.ok(page.includes(token), `SettingsPage missing ${token}`);
  }
  assert.equal(page.includes('SettingsQqbotCard'), false, 'robot settings must mount the shared QQ bot form directly');
  assert.equal(page.includes('<Tabs'), false, 'the top rail replaces the old four-tab Tabs component');
  assert.equal(page.includes('mh-settings-index'), false, 'the old secondary index navigation is retired');
  assert.equal(page.includes('indexItems'), false, 'there is no second-level directory');
  assert.equal(page.includes('SettingsStatBar'), false, 'the old stat bar is replaced by compact status chips');
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(page), false, 'settings page hardcodes CJK');

  const css = source('features/settings/SettingsPage.css');
  assert.ok(css.includes('position: sticky'), 'the tab rail stays visible while scrolling');
  assert.ok(css.includes('.mh-st-tab-dirty'), 'dirty tabs expose a dot');
  assert.ok(css.includes('.mh-st-save-dock'), 'each save domain uses the shared save dock');
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes('@media (max-width: 1020px)'));
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, 'settings CSS uses semantic tokens only');
  assert.equal(/\brgba?\(/i.test(css), false, 'settings CSS uses color-mix, not raw rgba');
});

test('the searchable field contract is anchored on rendered fields rather than a hard-coded duplicate list', () => {
  const page = stripComments(source('features/settings/SettingsPage.tsx'));
  assert.ok(page.includes('querySelectorAll<HTMLElement>(\'[data-settings-field]\')'));
  assert.ok(page.includes('panel?.dataset.settingsPanel'));
  assert.ok(page.includes('node.dataset.settingsLabel'));
  assert.ok(page.includes('closeSearch'));
  assert.ok(page.includes('ArrowDown'));
  assert.ok(page.includes("event.key.toLowerCase() === 'k'"));
  assert.ok(page.includes('mh-st-palette-overlay'));
  assert.ok(page.includes('aria-modal="true"'));
});

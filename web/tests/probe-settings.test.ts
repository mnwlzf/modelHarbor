import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// FR-POOL-038/039/047/048/049/050/051/052/053 + FR-UI-043 / DEC-062:
// probe settings are split across five top tabs that share one draft and one save.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function flatten(value: unknown, prefix = '', out: Set<string> = new Set()): Set<string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flatten(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) out.add(prefix);
  return out;
}

const FIELD_KEYS = [
  'trafficDelayMinutes',
  'activeEnabled',
  'activeIntervalSeconds',
  'activeConcurrency',
  'activeTimeoutSeconds',
  'activeSiteRatePerMinute',
  'activeSiteRatePerHour',
  'activeValidityHours',
  'firstEnabled',
  'firstIntervalSeconds',
  'firstConcurrency',
  'firstTimeoutSeconds',
  'firstSiteRatePerMinute',
  'firstSiteRatePerHour',
  'firstKeyDailyLimit',
  'firstQueueTtlHours',
  'firstMaxAttempts',
  'firstRetryDelayMinutes',
  'firstMaxOutputTokens',
  'firstValidityHours',
];

const POLICY_FIELD_KEYS = [
  'imagePolicyEnabled',
  'imagePolicyValidityHours',
  'imagePolicyFirstValidityHours',
  'imagePolicyTrafficDelayMinutes',
  'imagePolicyMaxRecoveryAttempts',
  'imagePolicyCoverageK',
  'textHotEnabled',
  'textHotMin24hSuccess',
  'textHotMin7dSuccess',
  'textHotFreshHours',
  'accountBudgetEnabled',
  'accountBudgetPerMinute',
  'accountBudgetPerHour',
  'accountBudgetSiteCapPerMinute',
  'accountBudgetSiteCapPerHour',
  'accountBudgetLendingEnabled',
  'accountBudgetReserveWindowMinutes',
  'accountBudgetFirstReservePercent',
  'schedulingStaggerEnabled',
  'schedulingRevisitSafetyMinutes',
  'schedulingLookaheadHours',
  'schedulingAdaptiveRetryEnabled',
  'schedulingPriorityRecentUseDays',
  'schedulingFirstOnboardingBatch',
  'schedulingPriorityTargets',
];

const SECTION_KEYS = [
  'firstRun', 'firstRunDesc', 'legacyRate', 'legacyRateDesc',
  'activeRun', 'activeRunDesc', 'activeEvidence', 'activeEvidenceDesc',
  'activeLegacy', 'activeLegacyDesc',
  'budgetBase', 'budgetBaseDesc', 'budgetSiteCap', 'budgetSiteCapDesc',
  'budgetLending', 'budgetLendingDesc',
  'scheduleStagger', 'scheduleStaggerDesc', 'scheduleRetry', 'scheduleRetryDesc',
  'mediaImage', 'mediaImageDesc', 'mediaText', 'mediaTextDesc',
];

const SIMULATION_KEYS = [
  'title', 'draftBadge', 'savedBadge', 'subtitle', 'snapshot', 'draftHint', 'loading',
  'errorTitle', 'retry', 'missing', 'units.perMinute', 'units.minutes', 'units.lessThanMinute',
  'units.dash', 'throughput.title', 'throughput.optimistic', 'throughput.conservative',
  'throughput.drain', 'throughput.drainRange', 'throughput.drainSingle', 'throughput.drainEmpty',
  'throughput.slots', 'throughput.formula', 'sites.title', 'sites.minute', 'sites.hour',
  'sites.due', 'sites.ready', 'sites.blocked', 'sites.paused', 'sites.retryPaused',
  'sites.minuteFull', 'sites.hourFull', 'sites.open', 'budget.line', 'first.title', 'first.enabled',
  'first.disabled', 'first.pausedTitle', 'first.pausedDesc', 'first.live', 'first.liveHint',
  'first.ready', 'first.readyHint', 'first.limited', 'first.limitedHint', 'first.retry',
  'first.retryHint', 'first.foot', 'first.sitesEmpty', 'first.notes.usage', 'first.notes.dailyUnknown',
  'first.notes.stored', 'first.notes.futureOnly', 'active.title', 'active.enabled', 'active.disabled',
  'active.pausedTitle', 'active.pausedDesc', 'active.due', 'active.dueHint', 'active.ready',
  'active.readyHint', 'active.blocked', 'active.blockedHint', 'active.notDue', 'active.notDueHint',
  'active.retryPaused', 'active.retryPausedHint', 'active.earlyLine', 'active.foot',
  'active.sitesEmpty', 'active.notes.usage', 'active.notes.traffic', 'active.notes.accountBudget',
  'active.notes.validity', 'active.notes.snapshotOnly',
];

test('both languages ship all 45 probe fields, five-tab copy and the same probe/tab key sets', () => {
  const sets = new Map<string, string[]>();
  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    assert.equal(Object.keys(settings.tabs).length, 11, `${language}: eleven top tabs`);
    for (const tab of ['first', 'active', 'budget', 'schedule', 'media']) {
      assert.equal(typeof settings.tabs[tab].label, 'string', `${language}: tabs.${tab}.label`);
      assert.ok(settings.tabs[tab].label.trim().length > 0);
    }
    assert.ok(settings.probe && typeof settings.probe === 'object');

    for (const field of [...FIELD_KEYS, ...POLICY_FIELD_KEYS]) {
      for (const part of ['label', 'help']) {
        const value = settings.probe.fields[field]?.[part];
        assert.equal(typeof value, 'string', `${language}: probe.fields.${field}.${part}`);
        assert.ok(value.trim().length > 0, `${language}: empty probe.fields.${field}.${part}`);
      }
    }
    assert.deepEqual(Object.keys(settings.probe.sections).sort(), [...SECTION_KEYS].sort());
    for (const key of SECTION_KEYS) {
      assert.equal(typeof settings.probe.sections[key], 'string', `${language}: probe.sections.${key}`);
      assert.ok(settings.probe.sections[key].trim().length > 0);
    }
    for (const key of SIMULATION_KEYS) {
      const value = key.split('.').reduce<any>((node, part) => node?.[part], settings.probe.simulation);
      assert.equal(typeof value, 'string', `${language}: probe.simulation.${key}`);
      assert.ok(value.trim().length > 0);
    }
    for (const key of ['seconds', 'minutes', 'hours', 'times', 'tokens', 'concurrency', 'percent', 'days']) {
      assert.equal(typeof settings.probe.unit[key], 'string', `${language}: probe.unit.${key}`);
    }
    for (const key of ['hourlyBelowMinute', 'saveSuccess', 'saveFailed', 'accountBudgetPerHourBelowMinute', 'siteCapHourBelowMinute', 'priorityTargetsTooManyLines', 'priorityTargetsLineTooLong', 'priorityTargetsBadFormat']) {
      assert.equal(typeof settings.probe[key], 'string', `${language}: probe.${key}`);
    }

    const actual = [...flatten({ tabs: settings.tabs, layout: settings.layout, probe: settings.probe })].sort();
    if (language === 'en-US') {
      assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify({ tabs: settings.tabs, layout: settings.layout, probe: settings.probe })), false, 'English probe/tab copy must not contain CJK');
    }
    sets.set(language, actual);
  }
  assert.deepEqual(sets.get('zh-CN'), sets.get('en-US'), 'probe/tabs/layout key sets must match');
});

test('the probe error codes are localized in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const errors = locale(language, 'errors');
    for (const code of ['invalid_probe_settings', 'invalid_probe_target', 'probe_target_not_found']) {
      assert.equal(typeof errors[code], 'string', `${language}: errors.${code}`);
      assert.ok(errors[code].trim().length > 0, `${language}: empty errors.${code}`);
    }
  }
});

test('types and endpoints keep the probe settings contract', () => {
  const types = readFileSync(join(srcRoot, 'api/types.ts'), 'utf8');
  assert.match(types, /export interface ProbeSettings \{/);
  for (const field of FIELD_KEYS) {
    assert.match(types, new RegExp(`\\b${field}:`), `types.ts missing ${field}`);
  }
  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  for (const token of ['probeSettings:', 'updateProbeSettings:']) {
    assert.ok(endpoints.includes(token), `endpoints.ts missing ${token}`);
  }
  const lines = endpoints.split('\n').filter((line) => line.includes('/settings/probe'));
  assert.equal(lines.length, 2, 'expected exactly two /settings/probe endpoint lines');
  assert.ok(lines.some((line) => line.includes('get<ProbeSettings>')));
  assert.ok(endpoints.includes('updateProbeSettings: (input: Partial<ProbeSettings>)'));
});

test('the probe panels and settings page follow antd and safety red lines', () => {
  for (const relative of ['features/settings/ProbeSettingsCard.tsx', 'features/settings/SettingsPage.tsx']) {
    const content = stripComments(readFileSync(join(srcRoot, relative), 'utf8'));
    assert.ok(/from 'antd'/.test(content), `${relative} should compose antd components`);
    assert.equal(/@heroui\/react/.test(content), false, `${relative} must not import a second UI library`);
    assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(content), false, `${relative} hardcodes CJK`);
    assert.equal(/\bwindow\.(?:alert|confirm|prompt)\(/.test(content), false, `${relative} uses a native dialog`);
  }

  const card = stripComments(readFileSync(join(srcRoot, 'features/settings/ProbeSettingsCard.tsx'), 'utf8'));
  for (const token of [
    'export function ProbeSettingsPanels({ activeTab }',
    'api.probeSettings',
    'api.updateProbeSettings',
    "['settings', 'probe']",
    'App.useApp()',
    'Skeleton',
    'Empty',
    'SettingsErrorAlert',
    'SettingsSwitchField',
    'SettingsField',
    'SettingsPanel',
    'SettingsSaveDock',
    "useSettingsDirtyReporter('probe', dirty)",
    'ProbeSimulationPanel',
    'api.probeFlowLedger',
    'api.keySources',
    'mergeProbeDraft',
    'normalizeProbeSettings',
    'onValuesChange',
    'enabled: simulationOpen',
    'Drawer',
    'layout.sharedProbe',
    'layout.badge.sharedProbe',
    'firstSiteRatePerMinute',
    'activeSiteRatePerMinute',
  ]) {
    assert.ok(card.includes(token), `ProbeSettingsPanels missing ${token}`);
  }

  const explicitIds = [
    ...[...card.matchAll(/id="(probe\.[^"]+)"/g)].map((match) => match[1]),
    ...[...card.matchAll(/id:\s*'(probe\.[^']+)'/g)].map((match) => match[1]),
  ];
  assert.equal(new Set(explicitIds).size, 45, 'the five probe tabs expose exactly 45 searchable field ids');
  assert.ok(card.includes('PROBE_PANEL_TABS'), 'the five panels follow the canonical tab order');
  assert.equal(card.includes('mh-probe-sim-col'), false, 'the old right-hand simulation column is gone');
});

test('the settings page mounts the five probe panels from URL-backed tabs', () => {
  const page = stripComments(readFileSync(join(srcRoot, 'features/settings/SettingsPage.tsx'), 'utf8'));
  assert.ok(page.includes("import { ProbeSettingsPanels } from './ProbeSettingsCard';"));
  assert.ok(page.includes('<ProbeSettingsPanels activeTab={activeTab} />'));
  assert.ok(page.includes('useSearchParams'), 'the active tab lives in the URL');
  assert.ok(page.includes('{ replace: true }'), 'tab switches replace the history entry');
  assert.ok(page.includes('resolveSettingsTab'), 'legacy probe links resolve to the new tabs');
  assert.ok(page.includes('SETTINGS_TABS.map'), 'all eleven tabs are rendered from the shared metadata');
  assert.equal(page.includes('<Tabs'), false, 'the old four-tab Tabs component is retired');
  assert.equal(page.includes("const GENERAL_TAB = 'general';"), false);
  assert.equal(page.includes("const PROBE_TAB = 'probe';"), false);
  assert.equal(page.includes("const PROFIT_TAB = 'profit';"), false);

  const card = stripComments(readFileSync(join(srcRoot, 'features/settings/ProbeSettingsCard.tsx'), 'utf8'));
  assert.ok(card.includes("const PROBE_PANEL_TABS: readonly SettingsProbeTabKey[] = SETTINGS_TABS.filter(isProbeTab);"));
  assert.ok(card.includes('active={activeTab === tab}'));
  for (const tab of ['first:', 'active:', 'budget:', 'schedule:', 'media:']) {
    assert.ok(card.includes(tab), `missing probe panel ${tab}`);
  }
});

test('the five probe panels keep every range, cross-field rule and the full-width priorityTargets control', () => {
  const card = stripComments(readFileSync(join(srcRoot, 'features/settings/ProbeSettingsCard.tsx'), 'utf8'));
  for (const field of [
    ...POLICY_FIELD_KEYS,
    'accountBudgetEnabled',
    'accountBudgetLendingEnabled',
    'schedulingStaggerEnabled',
    'schedulingAdaptiveRetryEnabled',
  ]) {
    assert.ok(card.includes(`probe.fields.${field}.label`) || card.includes(`probe.fields.${field}.help`), `card missing field ${field}`);
  }
  for (const name of [
    "['accountBudget', 'enabled']",
    "['accountBudget', 'lendingEnabled']",
    "['scheduling', 'staggerEnabled']",
    "['scheduling', 'adaptiveRetryEnabled']",
    "['scheduling', 'priorityTargets']",
  ]) {
    assert.ok(card.includes(`name={${name}}`), `card missing control name={${name}}`);
  }
  for (const [group, field, min, max] of [
    ['accountBudget', 'perMinute', 1, 60],
    ['accountBudget', 'perHour', 1, 1000],
    ['accountBudget', 'siteCapPerMinute', 0, 600],
    ['accountBudget', 'siteCapPerHour', 0, 10000],
    ['accountBudget', 'reserveWindowMinutes', 1, 1440],
    ['accountBudget', 'firstReservePercent', 0, 100],
    ['scheduling', 'revisitSafetyMinutes', 0, 1440],
    ['scheduling', 'lookaheadHours', 0, 72],
    ['scheduling', 'priorityRecentUseDays', 0, 90],
    ['scheduling', 'firstOnboardingBatch', 0, 50],
  ] as const) {
    const pattern = new RegExp(`name: \\['${group}', '${field}'\\][\\s\\S]*?min: ${min},[\\s\\S]*?max: ${max},`);
    assert.match(card, pattern, `range for ${group}.${field} must be ${min}–${max}`);
  }
  assert.ok(card.includes("t('probe.accountBudgetPerHourBelowMinute')"));
  assert.ok(card.includes("t('probe.siteCapHourBelowMinute')"));
  assert.ok(card.includes('validatePriorityTargets'));
  assert.ok(card.includes('Input.TextArea'));
  assert.ok(card.includes('mh-st-mono-input'));
  assert.ok(card.includes('mh-st-field-full'));

  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    for (const field of ['activeSiteRatePerMinute', 'activeSiteRatePerHour', 'firstSiteRatePerMinute', 'firstSiteRatePerHour']) {
      assert.ok(settings.probe.fields[field].help.includes('accountBudget.enabled=false'), `${language}: ${field} help must mark legacy fallback`);
      const label: string = settings.probe.fields[field].label;
      if (language === 'zh-CN') assert.ok(label.includes('旧规则回退'), `${language}: ${field} label must say legacy fallback`);
      else assert.ok(label.toLowerCase().includes('legacy fallback'), `${language}: ${field} label must say legacy fallback`);
    }
  }
});

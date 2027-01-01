import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// FR-POOL-038/039: probe strategy tab contracts — dictionary alignment, endpoints,
// and the frontend red lines for the card and the settings page.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function flatten(value: unknown, prefix = '', out: string[] = []): string[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flatten(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.push(prefix);
  }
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

// FR-UI-043: the settings tab carries a live projection for both queues.
const SIMULATION_KEYS = [
  'title',
  'draftBadge',
  'savedBadge',
  'subtitle',
  'snapshot',
  'draftHint',
  'loading',
  'errorTitle',
  'retry',
  'missing',
  'units.perMinute',
  'units.minutes',
  'units.lessThanMinute',
  'units.dash',
  'throughput.title',
  'throughput.optimistic',
  'throughput.conservative',
  'throughput.drain',
  'throughput.drainRange',
  'throughput.drainSingle',
  'throughput.drainEmpty',
  'throughput.slots',
  'throughput.formula',
  'sites.title',
  'sites.minute',
  'sites.hour',
  'sites.due',
  'sites.ready',
  'sites.blocked',
  'sites.paused',
  'sites.retryPaused',
  'sites.minuteFull',
  'sites.hourFull',
  'sites.open',
  'budget.line',
  'first.title',
  'first.enabled',
  'first.disabled',
  'first.pausedTitle',
  'first.pausedDesc',
  'first.live',
  'first.liveHint',
  'first.ready',
  'first.readyHint',
  'first.limited',
  'first.limitedHint',
  'first.retry',
  'first.retryHint',
  'first.foot',
  'first.sitesEmpty',
  'first.notes.usage',
  'first.notes.dailyUnknown',
  'first.notes.stored',
  'first.notes.futureOnly',
  'active.title',
  'active.enabled',
  'active.disabled',
  'active.pausedTitle',
  'active.pausedDesc',
  'active.due',
  'active.dueHint',
  'active.ready',
  'active.readyHint',
  'active.blocked',
  'active.blockedHint',
  'active.notDue',
  'active.notDueHint',
  'active.retryPaused',
  'active.retryPausedHint',
  'active.earlyLine',
  'active.foot',
  'active.sitesEmpty',
  'active.notes.usage',
  'active.notes.traffic',
  'active.notes.accountBudget',
  'active.notes.validity',
  'active.notes.snapshotOnly',
];

const NEW_GROUP_KEYS = [
  'probe.accountBudget.title',
  'probe.accountBudget.description',
  'probe.scheduling.title',
  'probe.scheduling.description',
  'probe.fields.schedulingPriorityTargets.placeholder',
  'probe.unit.percent',
  'probe.unit.days',
  'probe.accountBudgetPerHourBelowMinute',
  'probe.siteCapHourBelowMinute',
  'probe.priorityTargetsTooManyLines',
  'probe.priorityTargetsLineTooLong',
  'probe.priorityTargetsBadFormat',
];

test('both languages ship the tabs and probe keys with identical key sets', () => {
  const sets = new Map<string, string[]>();
  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    assert.ok(settings.tabs && typeof settings.tabs === 'object', `${language}: missing settings.tabs`);
    for (const key of ['general', 'probe', 'profit', 'robot']) {
      assert.equal(typeof settings.tabs[key], 'string', `${language}: settings.tabs.${key}`);
      assert.ok(settings.tabs[key].trim().length > 0, `${language}: empty settings.tabs.${key}`);
    }
    assert.ok(settings.probe && typeof settings.probe === 'object', `${language}: missing settings.probe`);

    const expected: string[] = ['tabs.general', 'tabs.probe', 'tabs.profit', 'tabs.robot'];
    for (const key of [...FIELD_KEYS, ...POLICY_FIELD_KEYS]) {
      expected.push(`probe.fields.${key}.label`, `probe.fields.${key}.help`);
    }
    expected.push(
      'probe.active.title',
      'probe.active.description',
      'probe.first.title',
      'probe.first.description',
      'probe.imagePolicy.title',
      'probe.imagePolicy.description',
      'probe.textHot.title',
      'probe.textHot.description',
      'probe.unit.seconds',
      'probe.unit.minutes',
      'probe.unit.hours',
      'probe.unit.times',
      'probe.unit.tokens',
      'probe.unit.concurrency',
      'probe.hourlyBelowMinute',
      'probe.activeHourlyBelowMinute',
      'probe.save',
      'probe.reset',
      'probe.saveSuccess',
      'probe.saveFailed',
      ...NEW_GROUP_KEYS,
    );
    for (const key of SIMULATION_KEYS) expected.push(`probe.simulation.${key}`);
    const actual = flatten({ tabs: settings.tabs, probe: settings.probe }).sort();
    assert.deepEqual(actual, [...expected].sort(), `${language}: probe/tabs key set mismatch`);

    for (const key of expected) {
      const [group, ...rest] = key.split('.');
      let value: any = settings[group];
      for (const part of rest) value = value?.[part];
      assert.equal(typeof value, 'string', `${language}: ${key} must be a string`);
      assert.ok(value.trim().length > 0, `${language}: ${key} must not be empty`);
    }

    const english = language === 'en-US';
    if (english) {
      const raw = JSON.stringify({ tabs: settings.tabs, probe: settings.probe });
      assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(raw), false, 'en-US probe copy must not contain CJK');
    }
    sets.set(language, actual);
  }
  assert.deepEqual(sets.get('zh-CN'), sets.get('en-US'));
});

test('the probe error codes are localized in both languages', () => {
  const codes = ['invalid_probe_settings', 'invalid_probe_target', 'probe_target_not_found'];
  for (const language of ['zh-CN', 'en-US']) {
    const errors = locale(language, 'errors');
    for (const code of codes) {
      assert.equal(typeof errors[code], 'string', `${language}: errors.${code}`);
      assert.ok(errors[code].trim().length > 0, `${language}: empty errors.${code}`);
    }
  }
});

test('types and endpoints declare the probe settings contract', () => {
  const types = readFileSync(join(srcRoot, 'api/types.ts'), 'utf8');
  assert.match(types, /export interface ProbeSettings \{/);
  for (const field of FIELD_KEYS) {
    assert.match(types, new RegExp(`\\b${field}:`), `types.ts missing ${field}`);
  }

  const endpoints = readFileSync(join(srcRoot, 'api/endpoints.ts'), 'utf8');
  assert.ok(endpoints.includes('probeSettings:'), 'endpoints.ts missing probeSettings');
  assert.ok(endpoints.includes('updateProbeSettings:'), 'endpoints.ts missing updateProbeSettings');
  const lines = endpoints.split('\n').filter((line) => line.includes('/settings/probe'));
  assert.equal(lines.length, 2, 'expected exactly two /settings/probe endpoint lines');
  assert.ok(
    lines.some((line) => line.includes('get<ProbeSettings>')),
    'GET must return ProbeSettings',
  );
  assert.ok(
    endpoints.includes('updateProbeSettings: (input: Partial<ProbeSettings>)'),
    'PUT must accept a partial ProbeSettings',
  );
});

test('the card and the settings page follow the antd red lines', () => {
  for (const relative of [
    'features/settings/ProbeSettingsCard.tsx',
    'features/settings/SettingsPage.tsx',
  ]) {
    const content = stripComments(readFileSync(join(srcRoot, relative), 'utf8'));
    assert.ok(/from 'antd'/.test(content), `${relative} should compose antd components`);
    assert.equal(/@heroui\/react/.test(content), false, `${relative} must not import a second UI library`);
    assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(content), false, `${relative} hardcodes CJK`);
    assert.equal(/\bwindow\.(?:alert|confirm|prompt)\(/.test(content), false, `${relative} uses a native dialog`);
  }

  const card = stripComments(readFileSync(join(srcRoot, 'features/settings/ProbeSettingsCard.tsx'), 'utf8'));
  for (const call of ['api.probeSettings', 'api.updateProbeSettings']) {
    assert.ok(card.includes(call), `card missing ${call}`);
  }
  assert.ok(card.includes("['settings', 'probe']"), 'card must use the settings/probe query key');
  assert.ok(card.includes('App.useApp()'), 'feedback must come from App.useApp');
  assert.ok(card.includes('Skeleton'), 'card must render a loading skeleton');
  assert.ok(card.includes('Empty'), 'card must render an empty state');
  assert.ok(card.includes('SettingsErrorAlert'), 'card must render the shared error alert');
  assert.ok(card.includes('Switch'), 'firstEnabled must use a Switch');
  assert.ok(card.includes('firstSiteRatePerMinute'), 'hourly limit must validate against the per-minute limit');
  assert.ok(card.includes('activeSiteRatePerMinute'), 'active hourly limit must validate against the per-minute limit');
  assert.ok(card.includes('ProbeSimulationPanel'), 'the card must mount the live projection panel');
  assert.ok(card.includes('api.probeFlowLedger'), 'projection must read the real probe ledger snapshot');
  assert.ok(card.includes('api.keySources'), 'projection must read the key-source snapshot for enabled chains');
  assert.ok(card.includes('mergeProbeDraft'), 'projection must overlay only valid draft values onto saved settings');
  assert.ok(card.includes('onValuesChange'), 'projection must react to unsaved form edits');
  assert.equal(card.includes('api.updateProbeSettings') && card.includes('api.probeSettings'), true);
});

test('the settings page mounts probe and profit cards on their URL-backed tabs', () => {
  const page = stripComments(readFileSync(join(srcRoot, 'features/settings/SettingsPage.tsx'), 'utf8'));
  assert.match(page, /import \{ ProbeSettingsCard \} from '\.\/ProbeSettingsCard';/);
  assert.ok(page.includes('<ProbeSettingsCard />'), 'page must mount the probe card');
  assert.ok(page.includes('useSearchParams'), 'the tab must live in the URL');
  assert.ok(page.includes('{ replace: true }'), 'tab switches must replace the history entry');
  assert.ok(page.includes("const GENERAL_TAB = 'general';"), 'general tab key');
  assert.ok(page.includes("const PROBE_TAB = 'probe';"), 'probe tab key');
  assert.ok(page.includes("const PROFIT_TAB = 'profit';"), 'profit tab key');
  assert.ok(page.includes('<ProfitSettingsCard />'), 'profit settings tab must mount its card');
  assert.ok(page.includes('<Tabs'), 'page must use antd Tabs');
  // The general tab keeps every existing card in order.
  // The global ModelMappingsCard is retired; key-scoped mappings live on /key-model-mappings.
  const order = ['<GatewaySettingsCard />', '<SchedulerCard />', '<AppearanceCard />', '<AboutCard />', '<DangerZoneCard />'];
  let cursor = -1;
  for (const card of order) {
    const index = page.indexOf(card);
    assert.ok(index > cursor, `${card} must stay in order`);
    cursor = index;
  }
});

test('FR-POOL-050/051/052/053: types and ledger declare the accountBudget / scheduling / probeBudget contracts', () => {
  const types = readFileSync(join(srcRoot, 'api/types.ts'), 'utf8');
  const accountStart = types.indexOf('export interface ProbeAccountBudgetPolicy {');
  const accountEnd = types.indexOf('\n}', accountStart);
  const accountPolicy = types.slice(accountStart, accountEnd);
  assert.ok(accountStart >= 0 && accountEnd > accountStart, 'missing ProbeAccountBudgetPolicy');
  for (const field of [
    'enabled: boolean',
    'perMinute: number',
    'perHour: number',
    'siteCapPerMinute: number',
    'siteCapPerHour: number',
    'lendingEnabled: boolean',
    'reserveWindowMinutes: number',
    'firstReservePercent: number',
  ]) {
    assert.ok(accountPolicy.includes(field), `ProbeAccountBudgetPolicy missing ${field}`);
  }

  const scheduleStart = types.indexOf('export interface ProbeSchedulingPolicy {');
  const scheduleEnd = types.indexOf('\n}', scheduleStart);
  const schedulePolicy = types.slice(scheduleStart, scheduleEnd);
  assert.ok(scheduleStart >= 0 && scheduleEnd > scheduleStart, 'missing ProbeSchedulingPolicy');
  for (const field of [
    'staggerEnabled: boolean',
    'revisitSafetyMinutes: number',
    'lookaheadHours: number',
    'adaptiveRetryEnabled: boolean',
    'priorityRecentUseDays: number',
    'firstOnboardingBatch: number',
    'priorityTargets: string',
  ]) {
    assert.ok(schedulePolicy.includes(field), `ProbeSchedulingPolicy missing ${field}`);
  }

  const settingsStart = types.indexOf('export interface ProbeSettings {');
  const settingsEnd = types.indexOf('\n}', settingsStart);
  const probeSettings = types.slice(settingsStart, settingsEnd);
  assert.ok(probeSettings.includes('accountBudget: ProbeAccountBudgetPolicy;'));
  assert.ok(probeSettings.includes('scheduling: ProbeSchedulingPolicy;'));

  const ledgerStart = types.indexOf('export interface ProbeFlowLedger {');
  const ledgerEnd = types.indexOf('\n}', ledgerStart);
  const probeLedger = types.slice(ledgerStart, ledgerEnd);
  assert.ok(probeLedger.includes('probeBudget?: ProbeBudgetSnapshot;'), 'probeBudget must stay optional for old snapshots');
  for (const field of [
    'baseMinute', 'baseHour', 'siteCapMinute', 'siteCapHour',
    'usedOwnMinute', 'usedOwnHour', 'selfUsedMinute', 'selfUsedHour',
    'borrowedMinute', 'borrowedHour', 'lentMinute', 'lentHour',
    'reservedMinute', 'reservedHour', 'firstReservedMinute', 'firstReservedHour',
    'lendableMinute', 'lendableHour', 'firstPending', 'borrowers',
  ]) {
    assert.match(types, new RegExp(`\\b${field}:`), `probeBudget account view missing ${field}`);
  }
  assert.match(types, /export interface ProbeBudgetEntry \{[\s\S]*?workKind: string;[\s\S]*?borrowed: boolean;/);
});

test('the card renders both new editable groups with full ranges, cross-field rules and the multiline priorityTargets control', () => {
  const card = stripComments(readFileSync(join(srcRoot, 'features/settings/ProbeSettingsCard.tsx'), 'utf8'));
  assert.ok(card.includes("title={t('probe.accountBudget.title')}"), 'missing account budget group');
  assert.ok(card.includes("title={t('probe.scheduling.title')}"), 'missing scheduling group');
  for (const field of [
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
  ]) {
    assert.ok(card.includes(`probe.fields.${field}.label`), `card missing field ${field}`);
  }
  for (const name of [
    "['accountBudget', 'enabled']",
    "['accountBudget', 'lendingEnabled']",
    "['scheduling', 'staggerEnabled']",
    "['scheduling', 'adaptiveRetryEnabled']",
    "['scheduling', 'priorityTargets']",
  ]) {
    assert.ok(card.includes(name), `card missing control ${name}`);
  }
  // Ranges from the design §2.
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
    const pattern = new RegExp(
      `name: \\['${group}', '${field}'\\][\\s\\S]*?min: ${min},[\\s\\S]*?max: ${max},`,
    );
    assert.match(card, pattern, `card range for ${group}.${field} must be ${min}–${max}`);
  }
  assert.ok(card.includes("t('probe.accountBudgetPerHourBelowMinute')"), 'perHour >= perMinute validation is missing');
  assert.ok(card.includes("t('probe.siteCapHourBelowMinute')"), 'siteCap hour >= minute validation is missing');
  assert.ok(card.includes('validatePriorityTargets'), 'priorityTargets must be validated before save');
  assert.ok(card.includes('Input.TextArea'), 'priorityTargets must be a multiline text control');
  assert.ok(card.includes('mh-probe-field-wide'), 'priorityTargets textarea must span the full form row');
  assert.ok(card.includes('mh-probe-field-switch'), 'switches keep the shared switch layout');

  for (const language of ['zh-CN', 'en-US']) {
    const settings = locale(language, 'settings');
    for (const field of ['activeSiteRatePerMinute', 'activeSiteRatePerHour', 'firstSiteRatePerMinute', 'firstSiteRatePerHour']) {
      assert.ok(
        settings.probe.fields[field].help.includes('accountBudget.enabled=false'),
        `${language}: ${field} help must mark it as the legacy fallback`,
      );
      const label = settings.probe.fields[field].label;
      if (language === 'zh-CN') assert.ok(label.includes('旧规则回退'), `${language}: ${field} label must say legacy fallback`);
      else assert.ok(label.toLowerCase().includes('legacy fallback'), `${language}: ${field} label must say legacy fallback`);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTE_KITS } from '../src/app/ui-kit.ts';
import { FLUSH_ROUTES, isFlushRoute } from '../src/app/page-layout.ts';
import { routeChunks } from '../src/app/routes.ts';
import {
  boundQqTargetId,
  buildRecipientCreateInput,
  buildRecipientPatch,
  buildRuleInput,
  compareDecimalStrings,
  DEFAULT_NOTIFICATION_RECIPIENT_DRAFT,
  DEFAULT_NOTIFICATION_RULE_DRAFT,
  deliveryCycleIsInitial,
  deliveryIsTerminal,
  isDecimalAmountString,
  isRepeatIntervalMinutesValid,
  isRetryableDelivery,
  isSnapshotAgeMinutesValid,
  minutesToSeconds,
  normalizeModelNames,
  normalizeRecipientIds,
  NOTIFICATION_KIND,
  NOTIFICATION_REASON_CODES,
  NOTIFICATION_TABS,
  parseModelNames,
  parseNotificationTab,
  previewBalanceText,
  recipientToDraft,
  retryBlockedReason,
  ruleToDraft,
  secondsToMinutes,
  testResultOutcome,
  validateRuleDraft,
  type NotificationRecipientDraft,
  type NotificationRuleDraft,
} from '../src/features/notifications/notifications-model.ts';

// PROP-003 / DEC-056: the notification console is a padded antd page with five URL-owned
// tabs. These contracts pin the route/nav/API/i18n surface and the pure rules that keep
// amounts as decimal strings, keep unknown delivery results out of retry, and never show
// an unknown test result as success.

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

const FEATURE_FILES = [
  'features/notifications/NotificationsPage.tsx',
  'features/notifications/NotificationOverviewTab.tsx',
  'features/notifications/NotificationRulesTab.tsx',
  'features/notifications/NotificationRecipientsTab.tsx',
  'features/notifications/NotificationEventsTab.tsx',
  'features/notifications/NotificationDeliveriesTab.tsx',
  'features/notifications/NotificationTabHeader.tsx',
  'features/notifications/notifications-model.ts',
  'features/notifications/notification-labels.ts',
];

const NOTIFICATION_ERROR_CODES = [
  'invalid_notification_rule',
  'invalid_notification_recipient',
  'notification_rule_not_found',
  'notification_recipient_not_found',
  'notification_not_found',
  'notification_not_retryable',
  'notification_send_unknown',
];

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function dictionary(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function leafKeys(value: any, prefix = '', out: string[] = []): string[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      leafKeys(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.push(prefix);
  }
  return out;
}

function leafValue(value: any, path: string): any {
  return path
    .split('.')
    .reduce((current, part) => (current == null ? undefined : current[part]), value);
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
}

function validDraft(overrides: Partial<NotificationRuleDraft> = {}): NotificationRuleDraft {
  return {
    ...DEFAULT_NOTIFICATION_RULE_DRAFT,
    name: 'Balance alert',
    thresholdUsd: '20.000000',
    recoveryThresholdUsd: '25.000000',
    ...overrides,
  };
}

const RULE_FIXTURE = {
  id: 7,
  name: 'Balance alert',
  kind: 'model.balance_low' as const,
  typeVersion: 1 as const,
  enabled: true,
  modelNames: ['deepseek-chat'],
  includeDisabledAccounts: false,
  thresholdUsd: '20.000000',
  recoveryThresholdUsd: '25.000000',
  maxSnapshotAgeSeconds: 900,
  initialEnabled: true,
  repeatMode: 'fixed' as const,
  repeatIntervalSeconds: 3600,
  recoveryInitialEnabled: true,
  recoveryRepeatMode: 'never' as const,
  recoveryRepeatIntervalSeconds: 0,
  recipientIds: [3],
  currentVersion: 2,
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
};

const RECIPIENT_WITH_BINDING = {
  id: 3,
  name: 'On call',
  notes: 'night shift',
  enabled: true,
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
  bindings: [
    {
      id: 11,
      channel: 'qq' as const,
      targetId: 5,
      targetName: 'Ops group',
      targetEnabled: true,
      enabled: true,
      createdAt: '2027-01-01T00:00:00Z',
    },
  ],
};

test('the notifications route, lazy chunk, navigation entry and antd kit registration exist', () => {
  const routes = source('app/routes.ts');
  assert.ok(
    routes.includes("'/notifications': () => import('@/features/notifications/NotificationsPage')"),
    'the route chunk table must lazy-load the notifications page',
  );
  assert.equal(typeof routeChunks['/notifications'], 'function');

  const app = source('app/App.tsx');
  assert.ok(app.includes("const NotificationsPage = lazy(routeChunks['/notifications']);"));
  assert.ok(app.includes('<Route path="/notifications" element={<NotificationsPage />} />'));

  const entries = ROUTE_KITS.filter((entry) => entry.route === '/notifications');
  assert.equal(entries.length, 1, 'ui-kit registers /notifications exactly once');
  assert.equal(entries[0].file, 'features/notifications/NotificationsPage');
  assert.equal(entries[0].kit, 'antd');
  assert.ok(existsSync(join(srcRoot, 'features/notifications/NotificationsPage.tsx')));
  assert.equal(
    ROUTE_KITS.filter((entry) => entry.file === 'features/notifications/NotificationsPage').length,
    1,
    'no duplicate file registrations',
  );

  // A padded page like /qqbot, not a flush table route.
  assert.equal(FLUSH_ROUTES.includes('/notifications'), false);
  assert.equal(isFlushRoute('/notifications'), false);

  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes('NotificationOutlined'), 'the menu icon uses NotificationOutlined');
  assert.ok(shell.includes("'/notifications': 'nav.notifications'"), 'page label is registered');
  assert.ok(shell.includes("t('nav.group.notifications')"), 'the notifications group label is used');
  assert.ok(shell.includes("t('nav.notifications')"), 'the notifications item label is used');
  assert.ok(shell.includes("key: '/notifications'"), 'the menu item points at /notifications');

  const qqbotGroup = shell.indexOf("t('nav.group.qqbot')");
  const notificationsGroup = shell.indexOf("t('nav.group.notifications')");
  const settingsGroup = shell.indexOf("t('nav.group.settings')");
  assert.ok(
    qqbotGroup > -1 && notificationsGroup > qqbotGroup && settingsGroup > notificationsGroup,
    'notifications is its own first-level group between QQ bot and Settings',
  );

  const zh = dictionary('zh-CN', 'common');
  const en = dictionary('en-US', 'common');
  assert.equal(zh.nav.group.notifications, '通知');
  assert.equal(zh.nav.notifications, '通知');
  assert.equal(en.nav.group.notifications, 'Notifications');
  assert.equal(en.nav.notifications, 'Notifications');
});

test('the notifications namespace ships identical keys and placeholders in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    assert.ok(existsSync(join(srcRoot, 'locales', language, 'notifications.json')));
  }
  const zh = dictionary('zh-CN', 'notifications');
  const en = dictionary('en-US', 'notifications');
  const zhKeys = leafKeys(zh).sort();
  const enKeys = leafKeys(en).sort();
  assert.deepEqual(enKeys, zhKeys, 'zh-CN and en-US must ship the same notification keys');
  assert.ok(zhKeys.length > 140, 'the namespace covers all five tabs and the rule editor');

  for (const key of zhKeys) {
    const zhValue = leafValue(zh, key);
    const enValue = leafValue(en, key);
    assert.equal(typeof zhValue, 'string', `zh-CN notifications:${key} must be a string`);
    assert.equal(typeof enValue, 'string', `en-US notifications:${key} must be a string`);
    assert.ok(zhValue.trim().length > 0, `zh-CN notifications:${key} is empty`);
    assert.ok(enValue.trim().length > 0, `en-US notifications:${key} is empty`);
    assert.equal(CJK.test(enValue), false, `en-US notifications:${key} contains CJK text`);
    assert.deepEqual(
      placeholders(enValue),
      placeholders(zhValue),
      `notifications:${key} placeholders differ between languages`,
    );
  }
});

test('every notification reason code and error code is localized in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const errors = dictionary(language, 'errors');
    const notifications = dictionary(language, 'notifications');
    for (const code of NOTIFICATION_REASON_CODES) {
      assert.equal(typeof notifications.reasons[code], 'string', `${language}/notifications: missing reason ${code}`);
      assert.ok(notifications.reasons[code].trim().length > 0, `${language}: reason ${code} is empty`);
      // docs/10 §5.1 lists every notify reason as a stable code, so errors.json needs it too.
      assert.equal(typeof errors[code], 'string', `${language}/errors: missing reason code ${code}`);
      assert.ok(errors[code].trim().length > 0, `${language}/errors: reason code ${code} is empty`);
    }
    for (const code of NOTIFICATION_ERROR_CODES) {
      assert.equal(typeof errors[code], 'string', `${language}/errors: missing ${code}`);
      assert.ok(errors[code].trim().length > 0, `${language}/errors: ${code} is empty`);
    }
  }
  // The labels hook maps every backend reason code to a literal key; unknown codes stay raw.
  const labels = source('features/notifications/notification-labels.ts');
  for (const code of NOTIFICATION_REASON_CODES) {
    assert.ok(labels.includes(`: 'reasons.${code}'`), `labels hook must map reason ${code}`);
  }
  assert.ok(labels.includes('return key ? t(key) : value;'), 'unknown codes fall back to the raw code');
  assert.ok(labels.includes('i18n.exists(errorKey)'), 'error codes resolve through errors.json first');

  // Every literal key in the labels hook exists in the notifications dictionary.
  const zh = dictionary('zh-CN', 'notifications');
  for (const match of labels.matchAll(/'([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)'/g)) {
    const key = match[1];
    if (key.startsWith('reasons.') || key.includes('.') === false) continue;
    assert.equal(
      typeof leafValue(zh, key),
      'string',
      `notification-labels.ts references missing notifications key ${key}`,
    );
  }
});

test('tab parsing accepts only the five known tabs and falls back to the overview', () => {
  assert.deepEqual([...NOTIFICATION_TABS], ['overview', 'rules', 'recipients', 'events', 'deliveries']);
  for (const tab of NOTIFICATION_TABS) assert.equal(parseNotificationTab(tab), tab);
  for (const value of [null, undefined, '', 'mystery', 'RULES', 'rule', 'events/1', 'notifications']) {
    assert.equal(parseNotificationTab(value), 'overview', `unexpected tab value ${String(value)}`);
  }
});

test('amount thresholds are validated and passed through as exact decimal strings', () => {
  for (const value of ['0', '20', '20.000000', '0.000001', '123456789.123456789', ' 20.5 ']) {
    assert.equal(isDecimalAmountString(value), true, `${value} should be accepted`);
  }
  for (const value of ['', '   ', '-1', '+1', '1e3', '20,00', '20.', '.5', 'NaN', 'Infinity', '20 00']) {
    assert.equal(isDecimalAmountString(value), false, `${value} should be rejected`);
  }

  assert.equal(compareDecimalStrings('20', '20.000000'), 0);
  assert.equal(compareDecimalStrings('20.000001', '20'), 1);
  assert.equal(compareDecimalStrings('19.999999', '20'), -1);
  assert.equal(compareDecimalStrings('25.000000', '20.000000'), 1);
  assert.equal(compareDecimalStrings('0', '0.0'), 0);
  assert.equal(compareDecimalStrings('0.09', '0.1'), -1);
  assert.equal(compareDecimalStrings('100', '99.999999'), 1);
  assert.equal(compareDecimalStrings('1e3', '20'), null);
  assert.equal(compareDecimalStrings('', '20'), null);

  const draft = validDraft({
    thresholdUsd: ' 20.000000 ',
    recoveryThresholdUsd: '25.000000',
    maxSnapshotAgeMinutes: 15,
    repeatEnabled: true,
    repeatIntervalMinutes: 360,
    recoveryInitialEnabled: true,
    recoveryRepeatEnabled: true,
    recoveryRepeatIntervalMinutes: 720,
    modelNames: [' DeepSeek-Chat ', 'deepseek-chat', '', 'gpt-4o'],
    recipientIds: [3, 3, 0, -1, 8],
    includeDisabledAccounts: true,
  });
  const input = buildRuleInput(draft);
  assert.equal(input.thresholdUsd, '20.000000');
  assert.equal(input.recoveryThresholdUsd, '25.000000');
  assert.equal(typeof input.thresholdUsd, 'string');
  assert.equal(typeof input.recoveryThresholdUsd, 'string');
  assert.equal(input.thresholdUsd, '20.000000', 'threshold must not be normalized through Number');
  assert.equal(input.kind, NOTIFICATION_KIND);
  assert.equal(input.kind, 'model.balance_low');
  assert.equal(input.typeVersion, 1);
  assert.equal(input.maxSnapshotAgeSeconds, 900);
  assert.equal(input.repeatMode, 'fixed');
  assert.equal(input.repeatIntervalSeconds, 21600);
  assert.equal(input.recoveryRepeatMode, 'fixed');
  assert.equal(input.recoveryRepeatIntervalSeconds, 43200);
  assert.equal(input.includeDisabledAccounts, true);
  assert.equal(input.initialEnabled, true);
  assert.equal(input.recoveryInitialEnabled, true);
  assert.deepEqual(input.modelNames, ['DeepSeek-Chat', 'deepseek-chat', 'gpt-4o']);
  assert.deepEqual(input.recipientIds, [3, 8]);

  // A tiny threshold keeps every digit; the value never collapses to 0.
  const tiny = buildRuleInput(validDraft({ thresholdUsd: '0.000001', recoveryThresholdUsd: '0.000002' }));
  assert.equal(tiny.thresholdUsd, '0.000001');
  assert.equal(tiny.recoveryThresholdUsd, '0.000002');

  // Repeat switches map to never/fixed; intervals still travel as integer seconds.
  const never = buildRuleInput(validDraft({ repeatEnabled: false, recoveryRepeatEnabled: false }));
  assert.equal(never.repeatMode, 'never');
  assert.equal(never.recoveryRepeatMode, 'never');
  assert.equal(never.repeatIntervalSeconds, 3600);
  assert.equal(never.recoveryRepeatIntervalSeconds, 3600);
});

test('rule validation covers required fields, formats, ranges and recovery ordering', () => {
  assert.deepEqual(validateRuleDraft(validDraft()), []);

  assert.ok(validateRuleDraft(validDraft({ name: '   ' })).includes('nameRequired'));
  assert.ok(validateRuleDraft(validDraft({ thresholdUsd: '' })).includes('thresholdRequired'));
  assert.ok(validateRuleDraft(validDraft({ thresholdUsd: '1e3' })).includes('thresholdInvalid'));
  assert.ok(validateRuleDraft(validDraft({ recoveryThresholdUsd: '' })).includes('recoveryThresholdRequired'));
  assert.ok(validateRuleDraft(validDraft({ recoveryThresholdUsd: 'abc' })).includes('recoveryThresholdInvalid'));
  assert.ok(
    validateRuleDraft(validDraft({ thresholdUsd: '25', recoveryThresholdUsd: '20' })).includes(
      'recoveryBelowThreshold',
    ),
  );
  assert.equal(
    validateRuleDraft(validDraft({ thresholdUsd: '20.000000', recoveryThresholdUsd: '20' })).length,
    0,
    'equal thresholds are allowed',
  );

  assert.equal(isSnapshotAgeMinutesValid(1), true);
  assert.equal(isSnapshotAgeMinutesValid(1440), true);
  assert.equal(isSnapshotAgeMinutesValid(0.5), false);
  assert.equal(isSnapshotAgeMinutesValid(1441), false);
  assert.equal(isSnapshotAgeMinutesValid(null), false);
  assert.ok(validateRuleDraft(validDraft({ maxSnapshotAgeMinutes: 0.5 })).includes('snapshotAgeInvalid'));
  assert.ok(validateRuleDraft(validDraft({ maxSnapshotAgeMinutes: 2000 })).includes('snapshotAgeInvalid'));

  assert.equal(isRepeatIntervalMinutesValid(1), true);
  assert.equal(isRepeatIntervalMinutesValid(525600), true);
  assert.equal(isRepeatIntervalMinutesValid(0.5), false);
  assert.equal(isRepeatIntervalMinutesValid(525601), false);
  assert.ok(validateRuleDraft(validDraft({ repeatIntervalMinutes: 0.5 })).includes('repeatIntervalInvalid'));
  assert.ok(
    validateRuleDraft(validDraft({ recoveryRepeatIntervalMinutes: null })).includes(
      'recoveryRepeatIntervalInvalid',
    ),
  );

  const empty = validateRuleDraft({ ...DEFAULT_NOTIFICATION_RULE_DRAFT });
  assert.deepEqual(empty, ['nameRequired', 'thresholdRequired', 'recoveryThresholdRequired']);
});

test('minute/second conversions and rule drafts keep existing values editable', () => {
  assert.equal(minutesToSeconds(15), 900);
  assert.equal(minutesToSeconds(1.5), 90);
  assert.equal(minutesToSeconds(null), 0);
  assert.equal(minutesToSeconds(Number.NaN), 0);
  assert.equal(secondsToMinutes(900, 15), 15);
  assert.equal(secondsToMinutes(90, 60), 1.5);
  assert.equal(secondsToMinutes(0, 60), 60, 'a never-repeat rule falls back to the default interval');
  assert.equal(secondsToMinutes(0, 15), 15);
  assert.equal(secondsToMinutes(Number.NaN, 15), 15);

  const draft = ruleToDraft(RULE_FIXTURE);
  assert.equal(draft.name, 'Balance alert');
  assert.equal(draft.thresholdUsd, '20.000000');
  assert.equal(draft.recoveryThresholdUsd, '25.000000');
  assert.equal(draft.maxSnapshotAgeMinutes, 15);
  assert.equal(draft.repeatEnabled, true);
  assert.equal(draft.repeatIntervalMinutes, 60);
  assert.equal(draft.recoveryInitialEnabled, true);
  assert.equal(draft.recoveryRepeatEnabled, false);
  assert.equal(draft.recoveryRepeatIntervalMinutes, 60, 'a zero recovery interval falls back to 60 minutes');
  assert.deepEqual(draft.modelNames, ['deepseek-chat']);
  assert.deepEqual(draft.recipientIds, [3]);

  const neverRule = { ...RULE_FIXTURE, repeatMode: 'never' as const, repeatIntervalSeconds: 0 };
  const neverDraft = ruleToDraft(neverRule);
  assert.equal(neverDraft.repeatEnabled, false);
  assert.equal(neverDraft.repeatIntervalMinutes, 60);
  assert.equal(buildRuleInput(neverDraft).repeatMode, 'never');
});

test('model and recipient id normalization trims, drops blanks and de-duplicates', () => {
  assert.deepEqual(parseModelNames(' gpt-4o, deepseek-chat ,, gpt-4o\nclaude '), [
    'gpt-4o',
    'deepseek-chat',
    'claude',
  ]);
  assert.deepEqual(parseModelNames(''), []);
  assert.deepEqual(normalizeModelNames([' a ', 'a', '', '  ', 'b']), ['a', 'b']);
  assert.deepEqual(normalizeRecipientIds([3, 3, 0, -1, 8, 1.5, 8]), [3, 8]);
});

test('only an explicitly accepted test result is a success; unknown is never success', () => {
  assert.equal(testResultOutcome({ ok: true, status: 'sent' }), 'success');
  assert.equal(testResultOutcome({ ok: false, status: 'failed' }), 'failed');
  assert.equal(testResultOutcome({ ok: false, status: 'unknown' }), 'unknown');
  assert.equal(
    testResultOutcome({ ok: true, status: 'unknown' }),
    'unknown',
    'ok:true with an unknown status must not be shown as success',
  );
  assert.equal(testResultOutcome({ ok: true, status: 'failed' }), 'failed');
  assert.equal(testResultOutcome({ ok: false, status: 'sent' }), 'failed');
  assert.equal(testResultOutcome({ ok: true, status: 'sending' }), 'failed');
  assert.equal(
    testResultOutcome({ ok: false, status: 'unknown', errorCode: 'notification_send_unknown' }),
    'unknown',
  );
});

test('only a definitive failure is retryable; unknown results stay blocked and explained', () => {
  assert.equal(isRetryableDelivery('failed'), true);
  for (const status of ['pending', 'sent', 'unknown', 'cancelled', 'sending', '', 'weird']) {
    assert.equal(isRetryableDelivery(status), false, `${status} must not be retryable`);
  }
  assert.equal(retryBlockedReason('failed'), null);
  assert.equal(retryBlockedReason('unknown'), 'unknown');
  assert.equal(retryBlockedReason('sent'), 'sent');
  assert.equal(retryBlockedReason('cancelled'), 'cancelled');
  assert.equal(retryBlockedReason('pending'), 'pending');
  assert.equal(retryBlockedReason('sending'), 'unknown', 'unrecognized statuses default to the safe block');
  assert.equal(retryBlockedReason('weird'), 'unknown');

  assert.equal(deliveryCycleIsInitial(0), true);
  assert.equal(deliveryCycleIsInitial(1), false);
  assert.equal(deliveryCycleIsInitial(-1), true);
  assert.equal(deliveryIsTerminal({ status: 'sent' } as any), true);
  assert.equal(deliveryIsTerminal({ status: 'failed' } as any), true);
  assert.equal(deliveryIsTerminal({ status: 'cancelled' } as any), true);
  assert.equal(deliveryIsTerminal({ status: 'unknown' } as any), false);
  assert.equal(deliveryIsTerminal({ status: 'pending' } as any), false);
});

test('preview balances keep decimal precision and show unknown as a dash, never zero', () => {
  assert.equal(previewBalanceText(null, 'en-US'), '—');
  assert.equal(previewBalanceText(undefined, 'en-US'), '—');
  assert.equal(previewBalanceText('', 'en-US'), '—');
  assert.equal(previewBalanceText('0', 'en-US'), '$0.00', 'a real zero balance stays zero');
  assert.equal(previewBalanceText('20.000000', 'en-US'), '$20.00');
  assert.equal(previewBalanceText('0.000001', 'en-US'), '$0.000001');
  assert.equal(previewBalanceText('12.345678', 'en-US'), '$12.345678');
  assert.equal(previewBalanceText('12.345678', 'zh-CN'), '$12.345678');
});

test('recipient patch semantics: bind, replace, unbind with 0, omit when unchanged', () => {
  const base: NotificationRecipientDraft = {
    ...DEFAULT_NOTIFICATION_RECIPIENT_DRAFT,
    name: '  On call  ',
    notes: '  night shift  ',
    enabled: true,
    qqTargetId: 5,
  };
  assert.equal(boundQqTargetId(RECIPIENT_WITH_BINDING), 5);
  assert.equal(boundQqTargetId(null), 0);

  // Unchanged target: omit qqTargetId so the binding is untouched.
  const unchanged = buildRecipientPatch(base, RECIPIENT_WITH_BINDING);
  assert.deepEqual(unchanged, { name: 'On call', notes: 'night shift', enabled: true });
  assert.equal('qqTargetId' in unchanged, false);

  // Replace: qqTargetId > 0.
  assert.equal(buildRecipientPatch({ ...base, qqTargetId: 7 }, RECIPIENT_WITH_BINDING).qqTargetId, 7);

  // Unbind: clearing an existing binding sends 0.
  assert.equal(buildRecipientPatch({ ...base, qqTargetId: null }, RECIPIENT_WITH_BINDING).qqTargetId, 0);
  assert.equal(buildRecipientPatch({ ...base, qqTargetId: 0 }, RECIPIENT_WITH_BINDING).qqTargetId, 0);

  // No original binding and nothing chosen: omit the field entirely.
  const noBinding = { ...RECIPIENT_WITH_BINDING, bindings: [] };
  const created = buildRecipientPatch({ ...base, qqTargetId: null }, noBinding);
  assert.equal('qqTargetId' in created, false);
  assert.equal(buildRecipientPatch({ ...base, qqTargetId: 9 }, noBinding).qqTargetId, 9);

  // A disabled historical binding still counts as bound, so clearing it sends 0.
  const disabledBinding = {
    ...RECIPIENT_WITH_BINDING,
    bindings: [{ ...RECIPIENT_WITH_BINDING.bindings[0], enabled: false, targetEnabled: false }],
  };
  assert.equal(boundQqTargetId(disabledBinding), 5);
  assert.equal(buildRecipientPatch({ ...base, qqTargetId: null }, disabledBinding).qqTargetId, 0);

  // POST body omits qqTargetId when no QQ target is chosen.
  const createNone = buildRecipientCreateInput({ ...base, qqTargetId: null });
  assert.deepEqual(createNone, { name: 'On call', notes: 'night shift' });
  assert.equal('qqTargetId' in createNone, false);
  assert.equal(buildRecipientCreateInput({ ...base, qqTargetId: 5 }).qqTargetId, 5);

  // Draft round-trip from a recipient with an enabled binding.
  assert.deepEqual(recipientToDraft(RECIPIENT_WITH_BINDING), {
    name: 'On call',
    notes: 'night shift',
    enabled: true,
    qqTargetId: 5,
  });
  assert.equal(recipientToDraft(noBinding).qqTargetId, null);
});

test('the notifications feature stays antd-only, localized and free of raw browser calls', () => {
  for (const relative of FEATURE_FILES) {
    const content = stripComments(source(relative));
    assert.equal(CJK.test(content), false, `${relative} hardcodes CJK text`);
    assert.equal(content.includes('@heroui/react'), false, `${relative} imports the second UI kit`);
    assert.equal(/\bfetch\s*\(/.test(content), false, `${relative} uses raw fetch`);
    assert.equal(/\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(content), false, `${relative} uses browser dialogs`);
  }
  for (const relative of FEATURE_FILES.filter((file) => file.endsWith('.tsx'))) {
    const content = source(relative);
    assert.ok(/from 'antd'/.test(content), `${relative} should compose antd components`);
  }
  // The page must not bypass the API client with its own transport.
  const model = source('features/notifications/notifications-model.ts');
  assert.equal(/from ['"]@\/api|fetch\s*\(/.test(model), false, 'the pure model has no network concerns');
});

test('the page owns five URL-backed tabs that load the overview, rules, recipients, events and deliveries', () => {
  const page = source('features/notifications/NotificationsPage.tsx');
  for (const token of [
    "const TAB_PARAM = 'tab';",
    'parseNotificationTab(searchParams.get(TAB_PARAM))',
    'next.set(TAB_PARAM, parseNotificationTab(key))',
    '<Tabs',
    'activeKey={activeTab}',
    'onChange={changeTab}',
    "key: 'overview'",
    "key: 'rules'",
    "key: 'recipients'",
    "key: 'events'",
    "key: 'deliveries'",
    '<NotificationOverviewTab',
    '<NotificationRulesTab />',
    '<NotificationRecipientsTab />',
    '<NotificationEventsTab />',
    '<NotificationDeliveriesTab />',
    'useQuery',
    'api.notificationOverview',
    "queryKey: ['notifications', 'overview']",
    'formatNumber(value, locale)',
    'DASH',
    '<Alert',
    'overviewQuery.refetch()',
    'BellOutlined',
  ]) {
    assert.ok(page.includes(token), `NotificationsPage missing ${token}`);
  }
});

test('the overview tab exposes counts and alert entries that jump to the other tabs', () => {
  const overview = source('features/notifications/NotificationOverviewTab.tsx');
  for (const token of [
    'overview.activeIssueCount > 0',
    'overview.failedCount > 0',
    'overview.unknownCount > 0',
    '!overview.qqReady',
    'overview.alertIssues',
    'overview.alertFailed',
    'overview.alertUnknown',
    'overview.alertQq',
    'overview.allClear',
    'overview.openQqbot',
    "navigate('/qqbot')",
    "onSelectTab('events')",
    "onSelectTab('deliveries')",
    "onSelectTab('rules')",
    "onSelectTab('recipients')",
    'errorText(error)',
    '<Skeleton',
    '<Alert',
  ]) {
    assert.ok(overview.includes(token), `NotificationOverviewTab missing ${token}`);
  }
});

test('the rules tab lists rules, edits via a drawer and previews the draft read-only', () => {
  const rules = source('features/notifications/NotificationRulesTab.tsx');
  for (const token of [
    'api.notificationRules',
    'api.previewNotificationRule',
    'api.createNotificationRule',
    'api.updateNotificationRule',
    'buildRuleInput',
    'validateRuleDraft',
    'ruleToDraft',
    'previewBalanceText',
    'previewQuery.data?.items',
    'labels.reason(value)',
    'labels.matched(value)',
    'labels.previewIssueState(value)',
    'rules.preview.columns.balance',
    'rules.preview.columns.reason',
    'rules.preview.columns.matched',
    'rules.preview.columns.issueState',
    'rules.preview.columns.eligible',
    'rules.preview.evaluatedAt',
    'rules.preview.invalidHint',
    'rules.preview.failed',
    'rules.preview.emptyTitle',
    'invalidateRuleScopes(queryClient)',
    '<Drawer',
    '<Table',
    '<Switch',
    '<Select',
    'mode="tags"',
    'mode="multiple"',
    'App.useApp()',
    'errorText(error)',
    '<Skeleton',
    '<Alert',
    '<Empty',
  ]) {
    assert.ok(rules.includes(token), `NotificationRulesTab missing ${token}`);
  }
  // Threshold and recovery threshold must be plain text inputs bound to the string draft.
  for (const field of ['thresholdUsd', 'recoveryThresholdUsd']) {
    const start = rules.indexOf(`name="${field}"`);
    assert.ok(start > -1, `missing form item ${field}`);
    const block = rules.slice(start, rules.indexOf('</Form.Item>', start));
    assert.ok(block.includes('<Input'), `${field} must be a plain Input`);
    assert.ok(block.includes('inputMode="decimal"'), `${field} should ask for a decimal keyboard`);
    assert.equal(block.includes('InputNumber'), false, `${field} must not be a numeric input`);
  }
  assert.ok(rules.includes('name="repeatIntervalMinutes"'));
  assert.ok(rules.includes('isSnapshotAgeMinutesValid(value as number)'));
  assert.ok(rules.includes('isRepeatIntervalMinutesValid(value as number)'));
  assert.ok(rules.includes('compareDecimalStrings(recovery, threshold) === -1'));
});

test('the recipients tab binds QQ targets, toggles enabled state and never treats unknown tests as success', () => {
  const recipients = source('features/notifications/NotificationRecipientsTab.tsx');
  for (const token of [
    'api.notificationRecipients',
    'api.createNotificationRecipient',
    'api.updateNotificationRecipient',
    'api.testNotificationRecipient',
    'api.qqbotTargets',
    'testResultOutcome(result)',
    "outcome === 'success'",
    "outcome === 'unknown'",
    'buildRecipientPatch(draft, recipient)',
    'buildRecipientCreateInput(draft)',
    'recipientToDraft(recipient)',
    'labels.code(testResult.result.errorCode)',
    'recipients.testUnknownHint',
    'recipients.testFailedHint',
    'recipients.testFailed',
    'recipients.testUnknown',
    'recipients.testSuccess',
    'recipients.testResultTitle',
    'recipients.toggleSuccess',
    'recipients.toggleFailed',
    'invalidateRecipientScopes(queryClient)',
    '<Modal',
    '<Table',
    '<Switch',
    '<Select',
    'allowClear',
    'App.useApp()',
    'errorText',
    '<Skeleton',
    '<Alert',
    '<Empty',
  ]) {
    assert.ok(recipients.includes(token), `NotificationRecipientsTab missing ${token}`);
  }
  // The success toast must be inside the explicit success branch, not the default path.
  const toastIndex = recipients.indexOf("message.success(t('recipients.testSuccess'))");
  const successBranch = recipients.indexOf("if (outcome === 'success')");
  const unknownBranch = recipients.indexOf("else if (outcome === 'unknown')");
  assert.ok(successBranch > -1 && toastIndex > successBranch && toastIndex < unknownBranch);
});

test('the events tab shows issues with balance, snapshot/evaluation times and reason codes', () => {
  const events = source('features/notifications/NotificationEventsTab.tsx');
  for (const token of [
    'api.notificationIssues',
    'NOTIFICATION_EVENTS_LIMIT',
    'labels.issueState(value)',
    'labels.reason(value)',
    'formatUsd(value, locale, { maxFractionDigits: 6 })',
    'events.columns.balance',
    'events.columns.snapshotAt',
    'events.columns.evalAt',
    'events.columns.reason',
    'events.columns.notifyReason',
    'events.stateHintResolved',
    'events.stateHintLow',
    'formatDateTime(value, locale, timeZone)',
    'DASH',
    '<Table',
    'scroll={{ x:',
    '<Skeleton',
    '<Alert',
    '<Empty',
  ]) {
    assert.ok(events.includes(token), `NotificationEventsTab missing ${token}`);
  }
  // The resolved state must not borrow any delivery/success wording.
  assert.equal(events.includes('delivery.status'), false);
  assert.equal(events.includes('已发送'), false);
});

test('the deliveries tab retries only failed notices, explains unknown and expands content', () => {
  const deliveries = source('features/notifications/NotificationDeliveriesTab.tsx');
  for (const token of [
    'api.notificationDeliveries',
    'api.retryNotification',
    'isRetryableDelivery(delivery.status)',
    'labels.retryBlocked(delivery.status)',
    'labels.retryResult(status)',
    'labels.deliveryStatus(value)',
    'labels.deliveryKind(value)',
    'labels.cycle(value)',
    'labels.code(delivery.errorCode)',
    'labels.reason(delivery.reasonCode)',
    'modal.confirm',
    'deliveries.retryConfirmTitle',
    'deliveries.retryConfirmContent',
    'deliveries.noRetry',
    'DELIVERY_STATUS_COLORS',
    'DELIVERY_KIND_COLORS',
    'expandable',
    'expandedRowRender',
    'deliveries.contentTitle',
    'deliveries.sentAt',
    'deliveries.lastAttemptAt',
    'deliveries.messageId',
    'formatDateTime',
    'DASH',
    '<Table',
    '<Tag',
    '<Skeleton',
    '<Alert',
    '<Empty',
  ]) {
    assert.ok(deliveries.includes(token), `NotificationDeliveriesTab missing ${token}`);
  }
  // Unknown/sent/cancelled must not render a retry button: the button lives only inside
  // the `isRetryableDelivery` branch and every other status renders the blocked copy.
  const retryButton = deliveries.indexOf('{t(\'deliveries.retry\')}');
  const retryGuard = deliveries.indexOf('if (isRetryableDelivery(delivery.status))');
  const blocked = deliveries.indexOf('const blocked = labels.retryBlocked(delivery.status);');
  assert.ok(retryGuard > -1 && retryButton > retryGuard && retryButton < blocked);
  assert.equal(deliveries.includes('errorMessage'), false, 'raw server prose is never rendered');

  // The blocked/result copy is mapped in the labels hook (literal keys keep i18n:check green).
  const labels = source('features/notifications/notification-labels.ts');
  for (const key of [
    'deliveries.retryBlockedUnknown',
    'deliveries.retryBlockedSent',
    'deliveries.retryBlockedCancelled',
    'deliveries.retryBlockedPending',
    'deliveries.retrySent',
    'deliveries.retryFailed',
    'deliveries.retryUnknown',
    'deliveries.retryPending',
    'deliveries.retryCancelled',
    'deliveries.retrySuccess',
  ]) {
    assert.ok(labels.includes(`'${key}'`), `notification-labels.ts missing ${key}`);
  }
});

test('the API client exposes every notification admin endpoint with the agreed verb and path', () => {
  const endpoints = source('api/endpoints.ts');
  for (const token of [
    'notificationOverview: () => get<NotificationOverview>(`${ADMIN}/notifications/overview`)',
    'get<NotificationRecipientListResponse>(`${ADMIN}/notifications/recipients`)',
    'post<{ recipient: NotificationRecipient }>(`${ADMIN}/notifications/recipients`, input)',
    'patch<{ recipient: NotificationRecipient }>(',
    '`${ADMIN}/notifications/recipients/${encodeURIComponent(String(id))}`',
    'post<NotificationTestResult>(',
    '`${ADMIN}/notifications/recipients/${encodeURIComponent(String(id))}/test`',
    'notificationRules: () => get<NotificationRuleListResponse>(`${ADMIN}/notifications/rules`)',
    'post<{ rule: NotificationRule }>(`${ADMIN}/notifications/rules`, input)',
    'put<{ rule: NotificationRule }>(',
    '`${ADMIN}/notifications/rules/${encodeURIComponent(String(id))}`',
    'post<NotificationPreview>(`${ADMIN}/notifications/rules/preview`, input)',
    'get<NotificationIssueListResponse>(withQuery(`${ADMIN}/notifications/issues`, { limit }))',
    'get<NotificationDeliveryListResponse>(',
    'withQuery(`${ADMIN}/notifications/notifications`, { limit })',
    'post<{ notification: NotificationDelivery }>(',
    '`${ADMIN}/notifications/notifications/${encodeURIComponent(String(id))}/retry`',
    'notificationIssues: (limit = 100) =>',
    'notificationDeliveries: (limit = 100) =>',
  ]) {
    assert.ok(endpoints.includes(token), `api/endpoints.ts missing ${token}`);
  }

  const types = source('api/types.ts');
  for (const token of [
    'export interface NotificationRuleInput {',
    "kind: NotificationRuleKind;",
    'typeVersion: 1;',
    'thresholdUsd: string;',
    'recoveryThresholdUsd: string;',
    'maxSnapshotAgeSeconds: number;',
    'repeatIntervalSeconds: number;',
    'export interface NotificationRule extends NotificationRuleInput {',
    'export interface NotificationBinding {',
    'export interface NotificationRecipient {',
    'export interface NotificationRecipientInput {',
    'export interface NotificationRecipientPatch {',
    'qqTargetId?: number;',
    'export interface NotificationTestResult {',
    'export interface NotificationPreviewItem {',
    'balanceUsd: string | null;',
    "issueState: 'normal' | 'low';",
    'eligibleRecipientCount: number;',
    'export interface NotificationIssue {',
    "state: 'low' | 'resolved';",
    'lastBalanceUsd?: string;',
    'notifyReasonCode?: string;',
    'export interface NotificationDelivery {',
    "kind: 'low' | 'recovery';",
    "status: NotificationDeliveryStatus;",
    "export type NotificationDeliveryStatus = 'pending' | 'sent' | 'failed' | 'unknown' | 'cancelled';",
    'attemptCount: number;',
    'export interface NotificationOverview {',
    'qqReady: boolean;',
    'export interface NotificationDeliveryListResponse {',
    'notifications: NotificationDelivery[];',
    'export interface NotificationRecipientListResponse {',
    'recipients: NotificationRecipient[];',
    'export interface NotificationRuleListResponse {',
    'export interface NotificationIssueListResponse {',
  ]) {
    assert.ok(types.includes(token), `api/types.ts missing ${token}`);
  }
  // Balance-like values stay strings or null; they must never be typed as numbers.
  assert.equal(types.includes('thresholdUsd: number'), false);
  assert.equal(types.includes('balanceUsd: number'), false);
  assert.equal(types.includes('lastBalanceUsd: number'), false);
});

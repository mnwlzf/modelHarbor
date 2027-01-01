// PROP-003 / DEC-056: pure helpers for the generic notification console.
// No React, network or i18n imports here so node tests can exercise the rules directly.
// Amount thresholds are decimal strings end to end; nothing in this file converts them
// through Number.

import { DASH, formatUsd } from '../../lib/format.ts';
import type {
  NotificationDelivery,
  NotificationRecipient,
  NotificationRecipientInput,
  NotificationRecipientPatch,
  NotificationRule,
  NotificationRuleInput,
  NotificationTestResult,
} from '../../api/types';

export const NOTIFICATION_TABS = ['overview', 'rules', 'recipients', 'events', 'deliveries'] as const;
export type NotificationTab = (typeof NOTIFICATION_TABS)[number];

export const NOTIFICATION_KIND = 'model.balance_low' as const;
export const NOTIFICATION_TYPE_VERSION = 1 as const;
export const NOTIFICATION_EVENTS_LIMIT = 100;
export const NOTIFICATION_DELIVERIES_LIMIT = 100;
export const NOTIFICATION_MAX_LIMIT = 200;

// Backend limits (internal/domain/notification.go).
export const NOTIFICATION_MIN_SNAPSHOT_AGE_SECONDS = 60;
export const NOTIFICATION_MAX_SNAPSHOT_AGE_SECONDS = 24 * 60 * 60;
export const NOTIFICATION_MIN_REPEAT_SECONDS = 60;
export const NOTIFICATION_MAX_REPEAT_SECONDS = 365 * 24 * 60 * 60;
export const NOTIFICATION_DEFAULT_SNAPSHOT_AGE_MINUTES = 15;
export const NOTIFICATION_DEFAULT_REPEAT_MINUTES = 60;

/** Unknown or missing `tab` values never hide the page; they fall back to the overview. */
export function parseNotificationTab(value: string | null | undefined): NotificationTab {
  return value === 'rules' ||
    value === 'recipients' ||
    value === 'events' ||
    value === 'deliveries' ||
    value === 'overview'
    ? value
    : 'overview';
}

/** Whole minutes for the UI; non-divisible legacy seconds keep two decimals. */
export function secondsToMinutes(seconds: number, fallbackMinutes: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMinutes;
  return Math.round((seconds / 60) * 100) / 100;
}

/** Minutes from the form converted to integer seconds; null/empty/invalid becomes 0. */
export function minutesToSeconds(minutes: number | null | undefined): number {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.round(minutes * 60);
}

/**
 * Thresholds stay decimal strings. Accept only non-negative plain decimals (no sign,
 * exponent, thousands separator or empty string); the backend still validates the range.
 */
export function isDecimalAmountString(value: string): boolean {
  return /^\d+(?:\.\d+)?$/.test(value.trim());
}

/**
 * Compare two non-negative decimal strings without floating point.
 * Returns -1, 0 or 1; invalid input returns null.
 */
export function compareDecimalStrings(left: string, right: string): -1 | 0 | 1 | null {
  if (!isDecimalAmountString(left) || !isDecimalAmountString(right)) return null;
  const normalize = (raw: string): { integer: string; fraction: string } => {
    const [integerRaw, fractionRaw = ''] = raw.trim().split('.');
    return {
      integer: integerRaw.replace(/^0+(?=\d)/, ''),
      fraction: fractionRaw.replace(/0+$/, ''),
    };
  };
  const a = normalize(left);
  const b = normalize(right);
  if (a.integer.length !== b.integer.length) return a.integer.length < b.integer.length ? -1 : 1;
  if (a.integer !== b.integer) return a.integer < b.integer ? -1 : 1;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const af = a.fraction.padEnd(width, '0');
  const bf = b.fraction.padEnd(width, '0');
  if (af === bf) return 0;
  return af < bf ? -1 : 1;
}

/** Split a comma-separated model scope; tags input also uses this on paste. */
export function parseModelNames(raw: string): string[] {
  return normalizeModelNames(raw.split(/[,\n]/));
}

/** Trim, drop blanks and de-duplicate model names while keeping the input order. */
export function normalizeModelNames(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const name = value.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** Positive integer recipient ids, de-duplicated; the backend rejects duplicates. */
export function normalizeRecipientIds(values: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const value of values) {
    if (!Number.isInteger(value) || value <= 0 || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export type NotificationRepeatMode = 'never' | 'fixed';

export interface NotificationRuleDraft {
  name: string;
  enabled: boolean;
  thresholdUsd: string;
  recoveryThresholdUsd: string;
  maxSnapshotAgeMinutes: number | null;
  modelNames: string[];
  recipientIds: number[];
  includeDisabledAccounts: boolean;
  initialEnabled: boolean;
  repeatEnabled: boolean;
  repeatIntervalMinutes: number | null;
  recoveryInitialEnabled: boolean;
  recoveryRepeatEnabled: boolean;
  recoveryRepeatIntervalMinutes: number | null;
}

export const DEFAULT_NOTIFICATION_RULE_DRAFT: NotificationRuleDraft = {
  name: '',
  enabled: true,
  thresholdUsd: '',
  recoveryThresholdUsd: '',
  maxSnapshotAgeMinutes: NOTIFICATION_DEFAULT_SNAPSHOT_AGE_MINUTES,
  modelNames: [],
  recipientIds: [],
  includeDisabledAccounts: false,
  initialEnabled: true,
  repeatEnabled: false,
  repeatIntervalMinutes: NOTIFICATION_DEFAULT_REPEAT_MINUTES,
  recoveryInitialEnabled: false,
  recoveryRepeatEnabled: false,
  recoveryRepeatIntervalMinutes: NOTIFICATION_DEFAULT_REPEAT_MINUTES,
};

export type NotificationRuleFieldError =
  | 'nameRequired'
  | 'thresholdRequired'
  | 'thresholdInvalid'
  | 'recoveryThresholdRequired'
  | 'recoveryThresholdInvalid'
  | 'recoveryBelowThreshold'
  | 'snapshotAgeInvalid'
  | 'repeatIntervalInvalid'
  | 'recoveryRepeatIntervalInvalid';

export function isSnapshotAgeMinutesValid(minutes: number | null | undefined): boolean {
  const seconds = minutesToSeconds(minutes);
  return (
    seconds >= NOTIFICATION_MIN_SNAPSHOT_AGE_SECONDS &&
    seconds <= NOTIFICATION_MAX_SNAPSHOT_AGE_SECONDS
  );
}

export function isRepeatIntervalMinutesValid(minutes: number | null | undefined): boolean {
  const seconds = minutesToSeconds(minutes);
  return seconds >= NOTIFICATION_MIN_REPEAT_SECONDS && seconds <= NOTIFICATION_MAX_REPEAT_SECONDS;
}

/**
 * Basic client-side validation (non-empty / decimal format / ranges / recovery >= threshold).
 * The backend remains the source of truth for every limit.
 */
export function validateRuleDraft(draft: NotificationRuleDraft): NotificationRuleFieldError[] {
  const errors: NotificationRuleFieldError[] = [];
  if (!draft.name.trim()) errors.push('nameRequired');
  if (!draft.thresholdUsd.trim()) {
    errors.push('thresholdRequired');
  } else if (!isDecimalAmountString(draft.thresholdUsd)) {
    errors.push('thresholdInvalid');
  }
  if (!draft.recoveryThresholdUsd.trim()) {
    errors.push('recoveryThresholdRequired');
  } else if (!isDecimalAmountString(draft.recoveryThresholdUsd)) {
    errors.push('recoveryThresholdInvalid');
  } else if (isDecimalAmountString(draft.thresholdUsd)) {
    const order = compareDecimalStrings(draft.recoveryThresholdUsd, draft.thresholdUsd);
    if (order === -1) errors.push('recoveryBelowThreshold');
  }
  if (!isSnapshotAgeMinutesValid(draft.maxSnapshotAgeMinutes)) errors.push('snapshotAgeInvalid');
  if (!isRepeatIntervalMinutesValid(draft.repeatIntervalMinutes)) errors.push('repeatIntervalInvalid');
  if (!isRepeatIntervalMinutesValid(draft.recoveryRepeatIntervalMinutes)) {
    errors.push('recoveryRepeatIntervalInvalid');
  }
  return errors;
}

/** The exact request body for POST/PUT/preview. Threshold strings are only trimmed. */
export function buildRuleInput(draft: NotificationRuleDraft): NotificationRuleInput {
  return {
    name: draft.name.trim(),
    kind: NOTIFICATION_KIND,
    typeVersion: NOTIFICATION_TYPE_VERSION,
    enabled: draft.enabled,
    modelNames: normalizeModelNames(draft.modelNames ?? []),
    includeDisabledAccounts: draft.includeDisabledAccounts,
    thresholdUsd: draft.thresholdUsd.trim(),
    recoveryThresholdUsd: draft.recoveryThresholdUsd.trim(),
    maxSnapshotAgeSeconds: minutesToSeconds(draft.maxSnapshotAgeMinutes),
    initialEnabled: draft.initialEnabled,
    repeatMode: draft.repeatEnabled ? 'fixed' : 'never',
    repeatIntervalSeconds: minutesToSeconds(draft.repeatIntervalMinutes),
    recoveryInitialEnabled: draft.recoveryInitialEnabled,
    recoveryRepeatMode: draft.recoveryRepeatEnabled ? 'fixed' : 'never',
    recoveryRepeatIntervalSeconds: minutesToSeconds(draft.recoveryRepeatIntervalMinutes),
    recipientIds: normalizeRecipientIds(draft.recipientIds ?? []),
  };
}

export function ruleToDraft(rule: NotificationRule): NotificationRuleDraft {
  return {
    name: rule.name,
    enabled: rule.enabled,
    thresholdUsd: rule.thresholdUsd,
    recoveryThresholdUsd: rule.recoveryThresholdUsd,
    maxSnapshotAgeMinutes: secondsToMinutes(
      rule.maxSnapshotAgeSeconds,
      NOTIFICATION_DEFAULT_SNAPSHOT_AGE_MINUTES,
    ),
    modelNames: [...(rule.modelNames ?? [])],
    recipientIds: [...(rule.recipientIds ?? [])],
    includeDisabledAccounts: rule.includeDisabledAccounts,
    initialEnabled: rule.initialEnabled,
    repeatEnabled: rule.repeatMode === 'fixed',
    repeatIntervalMinutes: secondsToMinutes(
      rule.repeatIntervalSeconds,
      NOTIFICATION_DEFAULT_REPEAT_MINUTES,
    ),
    recoveryInitialEnabled: rule.recoveryInitialEnabled,
    recoveryRepeatEnabled: rule.recoveryRepeatMode === 'fixed',
    recoveryRepeatIntervalMinutes: secondsToMinutes(
      rule.recoveryRepeatIntervalSeconds,
      NOTIFICATION_DEFAULT_REPEAT_MINUTES,
    ),
  };
}

export interface NotificationRecipientDraft {
  name: string;
  notes: string;
  enabled: boolean;
  qqTargetId: number | null;
}

export const DEFAULT_NOTIFICATION_RECIPIENT_DRAFT: NotificationRecipientDraft = {
  name: '',
  notes: '',
  enabled: true,
  qqTargetId: null,
};

/** The QQ target currently bound to the recipient (prefer an enabled binding). */
export function boundQqTargetId(recipient: NotificationRecipient | null | undefined): number {
  if (!recipient) return 0;
  const bindings = recipient.bindings ?? [];
  const active =
    bindings.find((binding) => binding.channel === 'qq' && binding.enabled) ??
    bindings.find((binding) => binding.channel === 'qq');
  return active ? active.targetId : 0;
}

export function recipientToDraft(recipient: NotificationRecipient): NotificationRecipientDraft {
  return {
    name: recipient.name,
    notes: recipient.notes ?? '',
    enabled: recipient.enabled,
    qqTargetId: boundQqTargetId(recipient) || null,
  };
}

/** POST body: omit qqTargetId when no QQ target is chosen. */
export function buildRecipientCreateInput(
  draft: NotificationRecipientDraft,
): NotificationRecipientInput {
  const input: NotificationRecipientInput = {
    name: draft.name.trim(),
    notes: draft.notes.trim(),
  };
  if (typeof draft.qqTargetId === 'number' && draft.qqTargetId > 0) {
    input.qqTargetId = draft.qqTargetId;
  }
  return input;
}

/**
 * PATCH body: `qqTargetId > 0` sets/replaces the QQ channel, `0` unbinds it and an omitted
 * field leaves the binding untouched. Clearing an existing binding therefore sends 0.
 */
export function buildRecipientPatch(
  draft: NotificationRecipientDraft,
  original: NotificationRecipient,
): NotificationRecipientPatch {
  const patch: NotificationRecipientPatch = {
    name: draft.name.trim(),
    notes: draft.notes.trim(),
    enabled: draft.enabled,
  };
  const hasQqBinding = (original.bindings ?? []).some((binding) => binding.channel === 'qq');
  const currentTargetId = boundQqTargetId(original);
  const nextTargetId =
    typeof draft.qqTargetId === 'number' && draft.qqTargetId > 0 ? draft.qqTargetId : 0;
  if (nextTargetId > 0) {
    if (nextTargetId !== currentTargetId) patch.qqTargetId = nextTargetId;
  } else if (hasQqBinding) {
    patch.qqTargetId = 0;
  }
  return patch;
}

export type NotificationTestOutcome = 'success' | 'failed' | 'unknown';

/**
 * Only an explicit accepted result is a success. `ok: true` with an unknown/failed status
 * is never shown as success, and `unknown` is never collapsed into `failed`.
 */
export function testResultOutcome(result: NotificationTestResult): NotificationTestOutcome {
  if (result.ok === true && result.status === 'sent') return 'success';
  if (result.status === 'unknown') return 'unknown';
  return 'failed';
}

export type NotificationRetryBlock = 'unknown' | 'sent' | 'cancelled' | 'pending';

/** Only a definitive failure may be retried by hand. Everything else stays blocked. */
export function isRetryableDelivery(status: string): boolean {
  return status === 'failed';
}

/** Why a delivery has no retry action; `null` means the retry button is allowed. */
export function retryBlockedReason(status: string): NotificationRetryBlock | null {
  if (status === 'failed') return null;
  if (status === 'sent') return 'sent';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'pending') return 'pending';
  // Unknown results (and any unrecognized status) must never be replayed.
  return 'unknown';
}

/** Preview balances are decimal strings or null; unknown is shown as a dash, never 0. */
export function previewBalanceText(raw: string | null | undefined, locale: string): string {
  if (raw === null || raw === undefined || raw === '') return DASH;
  return formatUsd(raw, locale, { maxFractionDigits: 6 });
}

/** Delivery row display helpers kept pure so the cycle wording can be pinned by tests. */
export function deliveryCycleIsInitial(cycle: number): boolean {
  return !Number.isFinite(cycle) || cycle <= 0;
}

export function deliveryIsTerminal(delivery: NotificationDelivery): boolean {
  return delivery.status === 'sent' || delivery.status === 'failed' || delivery.status === 'cancelled';
}

/** Backend notify/evaluation reason codes that the console knows how to translate. */
export const NOTIFICATION_REASON_CODES = [
  'matched',
  'not_below_threshold',
  'not_at_or_above_recovery',
  'balance_unknown',
  'snapshot_stale',
  'account_disabled',
  'out_of_scope',
  'rule_disabled',
  'recovered',
  'on_initial_disabled',
  'on_recovery_disabled',
  'no_recipient',
  'recipient_disabled',
  'recipient_removed',
  'missing_destination',
  'target_disabled',
  'repeat_never',
  'awaiting_repeat',
  'already_sent_this_cycle',
  'recipient_inactive_at_send',
  'target_disabled_at_send',
  'channel_disabled_at_send',
  'message_unavailable',
  'issue_superseded',
  'rule_changed',
  'qqbot_not_configured',
] as const;

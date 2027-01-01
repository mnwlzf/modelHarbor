// PROP-003 / DEC-056: localized labels for notification dictionaries.
// Stable backend codes are mapped here to literal i18n keys; an unknown code falls back to
// the raw code instead of disappearing (FR-I18N-007). Keeping every literal key in this
// file lets i18n:check see the dynamic lookups as used.

import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { DASH } from '@/lib/format';
import {
  retryBlockedReason,
  type NotificationRetryBlock,
  type NotificationTestOutcome,
} from './notifications-model';

const REASON_KEYS: Record<string, string> = {
  matched: 'reasons.matched',
  not_below_threshold: 'reasons.not_below_threshold',
  not_at_or_above_recovery: 'reasons.not_at_or_above_recovery',
  balance_unknown: 'reasons.balance_unknown',
  snapshot_stale: 'reasons.snapshot_stale',
  account_disabled: 'reasons.account_disabled',
  out_of_scope: 'reasons.out_of_scope',
  rule_disabled: 'reasons.rule_disabled',
  recovered: 'reasons.recovered',
  on_initial_disabled: 'reasons.on_initial_disabled',
  on_recovery_disabled: 'reasons.on_recovery_disabled',
  no_recipient: 'reasons.no_recipient',
  recipient_disabled: 'reasons.recipient_disabled',
  recipient_removed: 'reasons.recipient_removed',
  missing_destination: 'reasons.missing_destination',
  target_disabled: 'reasons.target_disabled',
  repeat_never: 'reasons.repeat_never',
  awaiting_repeat: 'reasons.awaiting_repeat',
  already_sent_this_cycle: 'reasons.already_sent_this_cycle',
  recipient_inactive_at_send: 'reasons.recipient_inactive_at_send',
  target_disabled_at_send: 'reasons.target_disabled_at_send',
  channel_disabled_at_send: 'reasons.channel_disabled_at_send',
  message_unavailable: 'reasons.message_unavailable',
  issue_superseded: 'reasons.issue_superseded',
  rule_changed: 'reasons.rule_changed',
  qqbot_not_configured: 'reasons.qqbot_not_configured',
};

const DELIVERY_STATUS_KEYS: Record<string, string> = {
  pending: 'deliveries.status.pending',
  sent: 'deliveries.status.sent',
  failed: 'deliveries.status.failed',
  unknown: 'deliveries.status.unknown',
  cancelled: 'deliveries.status.cancelled',
};

const DELIVERY_KIND_KEYS: Record<string, string> = {
  low: 'deliveries.kind.low',
  recovery: 'deliveries.kind.recovery',
};

const ISSUE_STATE_KEYS: Record<string, string> = {
  low: 'events.state.low',
  resolved: 'events.state.resolved',
};

const PREVIEW_ISSUE_STATE_KEYS: Record<string, string> = {
  normal: 'rules.preview.issueState.normal',
  low: 'rules.preview.issueState.low',
};

const TEST_OUTCOME_KEYS: Record<NotificationTestOutcome, string> = {
  success: 'recipients.testSuccess',
  failed: 'recipients.testFailed',
  unknown: 'recipients.testUnknown',
};

const RETRY_BLOCKED_KEYS: Record<NotificationRetryBlock, string> = {
  unknown: 'deliveries.retryBlockedUnknown',
  sent: 'deliveries.retryBlockedSent',
  cancelled: 'deliveries.retryBlockedCancelled',
  pending: 'deliveries.retryBlockedPending',
};

const RETRY_RESULT_KEYS: Record<string, string> = {
  sent: 'deliveries.retrySent',
  failed: 'deliveries.retryFailed',
  unknown: 'deliveries.retryUnknown',
  pending: 'deliveries.retryPending',
  cancelled: 'deliveries.retryCancelled',
};

function lookup(t: (key: string) => string, map: Record<string, string>, value: string | null | undefined): string {
  if (!value) return DASH;
  const key = map[value];
  return key ? t(key) : value;
}

export function useNotificationLabels() {
  const { t } = useTranslation(['notifications', 'common']);

  /** Error codes first (errors.json), then notify reasons, then the raw code. */
  const code = (value: string | null | undefined): string => {
    if (!value) return DASH;
    const errorKey = `errors:${value}`;
    if (i18n.exists(errorKey)) return i18n.t(errorKey);
    const reasonKey = REASON_KEYS[value];
    return reasonKey ? t(reasonKey) : value;
  };

  return {
    code,
    reason: (value: string | null | undefined): string => lookup(t, REASON_KEYS, value),
    deliveryStatus: (value: string | null | undefined): string =>
      lookup(t, DELIVERY_STATUS_KEYS, value),
    deliveryKind: (value: string | null | undefined): string =>
      lookup(t, DELIVERY_KIND_KEYS, value),
    issueState: (value: string | null | undefined): string => lookup(t, ISSUE_STATE_KEYS, value),
    previewIssueState: (value: string | null | undefined): string =>
      lookup(t, PREVIEW_ISSUE_STATE_KEYS, value),
    matched: (matched: boolean): string =>
      t(matched ? 'rules.preview.matched.yes' : 'rules.preview.matched.no'),
    enabledTag: (enabled: boolean): string => t(enabled ? 'enabled.yes' : 'enabled.no'),
    testOutcome: (outcome: NotificationTestOutcome): string => t(TEST_OUTCOME_KEYS[outcome]),
    retryBlocked: (status: string): string | null => {
      const reason = retryBlockedReason(status);
      return reason ? t(RETRY_BLOCKED_KEYS[reason]) : null;
    },
    retryResult: (status: string | undefined): string => {
      const key = status ? RETRY_RESULT_KEYS[status] : undefined;
      return key ? t(key) : t('deliveries.retrySuccess');
    },
    cycle: (cycle: number): string =>
      cycle > 0 ? t('deliveries.cycleN', { cycle }) : t('deliveries.cycleInitial'),
  };
}

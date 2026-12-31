// FR-QQ-001~008: pure helpers for the QQ bot page. No network or UI concerns here.

import type { QQBotSettingsInput } from '../../api/types';

export const QQBOT_TABS = ['settings', 'targets', 'events', 'deliveries'] as const;
export type QqbotTab = (typeof QQBOT_TABS)[number];

export const QQBOT_EVENTS_LIMIT = 100;
export const QQBOT_DELIVERIES_LIMIT = 100;
export const QQBOT_MESSAGE_MAX = 2000;

/** Unknown or missing `tab` values never hide the page; they fall back to settings. */
export function parseQqbotTab(value: string | null | undefined): QqbotTab {
  return value === 'targets' || value === 'events' || value === 'deliveries' ? value : 'settings';
}

export interface QqbotSettingsDraft {
  enabled: boolean;
  appId: string;
  appSecret: string;
  callbackUrl: string;
}

/**
 * The AppSecret is write-only: a blank field means "keep the saved secret", so the
 * key is omitted instead of sending an empty string.
 */
export function buildQqbotSettingsInput(draft: QqbotSettingsDraft): QQBotSettingsInput {
  const input: QQBotSettingsInput = {
    enabled: draft.enabled,
    appId: draft.appId.trim(),
    callbackUrl: draft.callbackUrl.trim(),
  };
  const secret = draft.appSecret.trim();
  if (secret.length > 0) input.appSecret = secret;
  return input;
}

/** A blank callback display URL is allowed; a non-blank one must be https. */
export function isHttpsCallbackUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  return /^https:\/\/[^\s/?#]+(?:\/[^\s]*)?$/i.test(trimmed);
}

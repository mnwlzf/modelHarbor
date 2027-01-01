// FR-QQ-001~008: pure helpers for the QQ bot page. No network or UI concerns here.
// FR-QQ-009/010: LLM draft builders, write-only key handling and model discovery.

import type {
  KeyItem,
  QQBotLLMKeySource,
  QQBotLLMModelsInput,
  QQBotSettings,
  QQBotSettingsInput,
} from '../../api/types';

export const QQBOT_TABS = ['targets', 'events', 'deliveries'] as const;
export type QqbotTab = (typeof QQBOT_TABS)[number];

export const QQBOT_EVENTS_LIMIT = 100;
export const QQBOT_DELIVERIES_LIMIT = 100;
export const QQBOT_MESSAGE_MAX = 2000;
export const QQBOT_LLM_HISTORY_DEFAULT = 6;
export const QQBOT_LLM_HISTORY_MIN = 1;
export const QQBOT_LLM_HISTORY_MAX = 20;

/** Legacy ?tab=settings deep links land on the tool-oriented default; robot credentials live in Global Settings. */
export function parseQqbotTab(value: string | null | undefined): QqbotTab {
  return value === 'events' || value === 'deliveries' ? value : 'targets';
}

/** Keep old bookmarks usable while sharing the canonical robot configuration route. */
export function qqbotSettingsHref(): string {
  return '/settings?tab=robot';
}

export interface QqbotSettingsDraft {
  enabled: boolean;
  appId: string;
  appSecret: string;
  callbackUrl: string;
  // FR-QQ-009: optional so the original bot-only draft stays valid.
  llmEnabled?: boolean;
  llmBaseUrl?: string;
  llmKeySource?: QQBotLLMKeySource;
  llmDownstreamKeyId?: number;
  llmApiKey?: string;
  llmClearApiKey?: boolean;
  llmDefaultModel?: string;
  llmHistoryTurns?: number;
}

export interface QqbotLLMModelsDraft {
  baseUrl?: string;
  keySource?: QQBotLLMKeySource;
  downstreamKeyId?: number;
  apiKey?: string;
}

/** Unknown key sources never leak into a request; downstream is the safe default. */
export function normalizeQqbotLLMKeySource(value: string | null | undefined): QQBotLLMKeySource {
  return value === 'custom' ? 'custom' : 'downstream';
}

/**
 * FR-QQ-009: maps a saved settings response back into form values. Both secrets are
 * write-only, so they always start blank; an out-of-range saved turn count falls back
 * to the documented default instead of rendering an invalid control.
 */
export function qqbotSettingsDraft(settings: QQBotSettings): QqbotSettingsDraft {
  const turns = settings.llmHistoryTurns;
  return {
    enabled: settings.enabled,
    appId: settings.appId,
    appSecret: '',
    callbackUrl: settings.callbackUrl,
    llmEnabled: settings.llmEnabled,
    llmBaseUrl: settings.llmBaseUrl,
    llmKeySource: normalizeQqbotLLMKeySource(settings.llmKeySource),
    llmDownstreamKeyId: settings.llmDownstreamKeyId > 0 ? settings.llmDownstreamKeyId : undefined,
    llmApiKey: '',
    llmClearApiKey: false,
    llmDefaultModel: settings.llmDefaultModel,
    llmHistoryTurns:
      turns >= QQBOT_LLM_HISTORY_MIN && turns <= QQBOT_LLM_HISTORY_MAX
        ? turns
        : QQBOT_LLM_HISTORY_DEFAULT,
  };
}

/**
 * The AppSecret is write-only: a blank field means "keep the saved secret", so the
 * key is omitted instead of sending an empty string.
 * FR-QQ-009: the LLM custom key follows the same write-only rule; the other LLM
 * fields are only sent when the draft carries them.
 */
export function buildQqbotSettingsInput(draft: QqbotSettingsDraft): QQBotSettingsInput {
  const input: QQBotSettingsInput = {
    enabled: draft.enabled,
    appId: draft.appId.trim(),
    callbackUrl: draft.callbackUrl.trim(),
  };
  const secret = draft.appSecret.trim();
  if (secret.length > 0) input.appSecret = secret;

  if (draft.llmEnabled !== undefined) input.llmEnabled = draft.llmEnabled;
  if (draft.llmBaseUrl !== undefined) input.llmBaseUrl = draft.llmBaseUrl.trim();
  if (draft.llmKeySource !== undefined) {
    input.llmKeySource = normalizeQqbotLLMKeySource(draft.llmKeySource);
  }
  // A cleared selector must be able to reset the saved key id to 0.
  if (draft.llmDownstreamKeyId !== undefined || draft.llmEnabled !== undefined) {
    input.llmDownstreamKeyId = draft.llmDownstreamKeyId ?? 0;
  }
  if (draft.llmDefaultModel !== undefined) input.llmDefaultModel = draft.llmDefaultModel.trim();
  if (typeof draft.llmHistoryTurns === 'number') {
    input.llmHistoryTurns = draft.llmHistoryTurns;
  }
  if (draft.llmClearApiKey === true) {
    // An explicit empty string clears the saved custom key; an omitted field keeps it.
    input.llmApiKey = '';
  } else {
    const llmKey = (draft.llmApiKey ?? '').trim();
    if (llmKey.length > 0) input.llmApiKey = llmKey;
  }
  return input;
}

/** A blank callback display URL is allowed; a non-blank one must be https. */
export function isHttpsCallbackUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  return /^https:\/\/[^\s/?#]+(?:\/[^\s]*)?$/i.test(trimmed);
}

/**
 * FR-QQ-009: a blank base URL is allowed while LLM replies are off; a non-blank one
 * must pass the same shape checks as the server-side normalize: absolute http(s) URL,
 * no control characters, at most 512 runes, and no userinfo, query or fragment.
 */
export function isHttpBaseUrl(value: string): boolean {
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if ([...trimmed].length > 512) return false;
  if (/\s/.test(trimmed)) return false;
  if (trimmed.includes('?') || trimmed.includes('#')) return false;
  // `https://@host` has empty username/password in WHATWG URL, so check the raw authority.
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(trimmed)?.[1] ?? '';
  if (authority.includes('@')) return false;
  if (/%(?![0-9a-fA-F]{2})/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host.length > 0;
  } catch {
    return false;
  }
}

/** The host[:port] of a base URL, or null when it is blank or unparseable. */
export function llmBaseUrlHost(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.host.length > 0 ? parsed.host : null;
  } catch {
    return null;
  }
}

/**
 * FR-QQ-009: a downstream key is a platform credential. When the base URL points at a
 * different host, the settings page warns that the key leaves this platform and is not
 * billed or rate-limited here. The warning never blocks saving.
 */
export function isExternalLLMBaseUrl(baseUrl: string, platformHost: string): boolean {
  const host = llmBaseUrlHost(baseUrl);
  if (host === null) return false;
  return host.toLowerCase() !== platformHost.trim().toLowerCase();
}

/** "Fill this platform's address": the same origin serving this admin page plus /v1. */
export function platformLLMBaseUrl(origin: string): string {
  return `${origin.trim().replace(/\/+$/, '')}/v1`;
}

/**
 * FR-QQ-010: model discovery accepts a draft. Blank secrets and blank URLs are omitted
 * so the server falls back to the saved settings instead of failing on an empty Key.
 */
export function buildQqbotLLMModelsInput(draft: QqbotLLMModelsDraft): QQBotLLMModelsInput {
  const input: QQBotLLMModelsInput = {
    keySource: normalizeQqbotLLMKeySource(draft.keySource),
  };
  const baseUrl = (draft.baseUrl ?? '').trim();
  if (baseUrl.length > 0) input.baseUrl = baseUrl;
  if (typeof draft.downstreamKeyId === 'number' && draft.downstreamKeyId > 0) {
    input.downstreamKeyId = draft.downstreamKeyId;
  }
  const apiKey = (draft.apiKey ?? '').trim();
  if (apiKey.length > 0) input.apiKey = apiKey;
  return input;
}

/** The saved default model stays selectable even before a model list is fetched. */
export function mergeQqbotModelOptions(
  models: readonly string[],
  current?: string | null,
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [current ?? '', ...models]) {
    const trimmed = candidate.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    merged.push(trimmed);
  }
  return merged;
}

/**
 * FR-QQ-009: disabled, revoked or expired keys cannot be selected for LLM replies.
 * This is display filtering only; the server remains the authority on key usability.
 */
export function isUsableDownstreamKey(
  key: Pick<KeyItem, 'enabled' | 'revoked' | 'expiresAt'>,
  now: number = Date.now(),
): boolean {
  if (!key.enabled || key.revoked) return false;
  if (key.expiresAt) {
    const expires = Date.parse(key.expiresAt);
    if (Number.isFinite(expires) && expires <= now) return false;
  }
  return true;
}

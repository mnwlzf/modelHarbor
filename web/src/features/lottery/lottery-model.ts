// FR-LOTTERY-001~008: admin form normalization. Money stays a decimal string end-to-end.
import type { LotteryDraw, LotterySettings, LotterySettingsInput } from '@/api/types';

// FR-UI-020: the activity settings form moved to Global Settings (tab=lottery); this
// page keeps only the operational ledgers. The old `settings` tab is no longer one.
export const LOTTERY_TABS = ['draws', 'bindings', 'commands'] as const;
export type LotteryTab = (typeof LOTTERY_TABS)[number];

export interface LotteryDraft {
  enabled: boolean;
  sub2apiBaseUrl: string;
  sub2apiAdminKey: string;
  clearSub2apiAdminKey: boolean;
  smtpEnabled: boolean;
  smtpHost: string;
  smtpPort: string;
  smtpUsername: string;
  smtpPassword: string;
  clearSmtpPassword: boolean;
  smtpFrom: string;
  smtpFromName: string;
  smtpUseTls: boolean;
  minUsageDaily: string;
  payoutRatioPercent: string;
  multiplierMin: string;
  multiplierMax: string;
  maxReward: string;
  dailyBudget: string;
}

export function parseLotteryTab(raw: string | null): LotteryTab {
  if (raw === 'bindings' || raw === 'commands') return raw;
  // Legacy ?tab=settings bookmarks land on the default ledger; LotteryPage also
  // redirects that exact URL to /settings?tab=lottery.
  return 'draws';
}

export function lotterySettingsDraft(settings: LotterySettings): LotteryDraft {
  return {
    enabled: settings.enabled,
    sub2apiBaseUrl: settings.sub2apiBaseUrl ?? '',
    sub2apiAdminKey: '',
    clearSub2apiAdminKey: false,
    smtpEnabled: settings.smtpEnabled,
    smtpHost: settings.smtpHost ?? '',
    smtpPort: String(settings.smtpPort || 465),
    smtpUsername: settings.smtpUsername ?? '',
    smtpPassword: '',
    clearSmtpPassword: false,
    smtpFrom: settings.smtpFrom ?? '',
    smtpFromName: settings.smtpFromName ?? '',
    smtpUseTls: settings.smtpUseTls,
    minUsageDaily: settings.minUsageDaily,
    payoutRatioPercent: settings.payoutRatioPercent,
    multiplierMin: settings.multiplierMin,
    multiplierMax: settings.multiplierMax,
    maxReward: settings.maxReward,
    dailyBudget: settings.dailyBudget,
  };
}

// Blank secrets mean "preserve the saved value"; they are omitted from the JSON body.
export function buildLotterySettingsInput(draft: LotteryDraft): LotterySettingsInput {
  const trimmed = (raw: string): string => raw.trim();
  const input: LotterySettingsInput = {
    enabled: draft.enabled,
    sub2apiBaseUrl: trimmed(draft.sub2apiBaseUrl),
    clearSub2apiAdminKey: draft.clearSub2apiAdminKey,
    smtpEnabled: draft.smtpEnabled,
    smtpHost: trimmed(draft.smtpHost),
    // InputNumber yields a number after user input while the saved draft is a string;
    // normalize both without turning the amount into a float.
    smtpPort: Number(String(draft.smtpPort ?? '').trim()),
    smtpUsername: trimmed(draft.smtpUsername),
    clearSmtpPassword: draft.clearSmtpPassword,
    smtpFrom: trimmed(draft.smtpFrom),
    smtpFromName: trimmed(draft.smtpFromName),
    smtpUseTls: draft.smtpUseTls,
    minUsageDaily: trimmed(draft.minUsageDaily),
    payoutRatioPercent: trimmed(draft.payoutRatioPercent),
    multiplierMin: trimmed(draft.multiplierMin),
    multiplierMax: trimmed(draft.multiplierMax),
    maxReward: trimmed(draft.maxReward),
    dailyBudget: trimmed(draft.dailyBudget),
  };
  const adminKey = trimmed(draft.sub2apiAdminKey);
  const smtpPassword = draft.smtpPassword;
  if (!draft.clearSub2apiAdminKey && adminKey) input.sub2apiAdminKey = adminKey;
  if (!draft.clearSmtpPassword && smtpPassword) input.smtpPassword = smtpPassword;
  return input;
}

export function formatLotteryMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === '') return '—';
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return '—';
  return `$${parsed.toFixed(2)}`;
}

export function formatLotteryPercent(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === '') return '—';
  const parsed = Number(value);
  return Number.isFinite(parsed) ? `${(parsed * 100).toFixed(2)}%` : '—';
}

export function maskLotteryEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const chars = Array.from(local);
  return `${chars.length <= 3 ? chars[0] : chars.slice(0, 3).join('')}***@${domain}`;
}

export function canRetryLotteryDraw(draw: Pick<LotteryDraw, 'status'>): boolean {
  return draw.status === 'failed';
}

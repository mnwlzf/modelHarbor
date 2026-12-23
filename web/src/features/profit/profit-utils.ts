import type { ProfitConnectionInput } from '@/api/types';
import { parseDateKey, presetRange } from '../cost/report-range.ts';

// FR-BILL-036/045: 系统设置只保存数据库连接；统计口径由盈亏分析页独立读写。
export const PROFIT_SETTINGS_QUERY_KEY = ['profit-settings'] as const;
export const PROFIT_SCOPE_QUERY_KEY = ['profit-scope'] as const;
export const PROFIT_DIRECTORY_QUERY_KEY = ['profit-directory'] as const;
export const PROFIT_MARGIN_QUERY_KEY = ['profit-margin'] as const;
export const PROFIT_REPORT_QUERY_KEY = ['profit-report'] as const;
export const PROFIT_SETTINGS_PATH = '/settings?tab=profit';

export const PROFIT_CONNECTION_DEFAULTS = {
  port: 5432,
  sslMode: 'verify-full',
  connectTimeoutSeconds: 5,
} as const;

export const PROFIT_SSL_MODES = ['verify-full', 'verify-ca', 'require', 'disable'] as const;

export interface ProfitConnectionDraft {
  host?: string;
  port?: number | null;
  database?: string;
  username?: string;
  password?: string;
  sslMode?: string;
  connectTimeoutSeconds?: number | null;
}

export function buildProfitConnection(draft: ProfitConnectionDraft): ProfitConnectionInput | undefined {
  const host = (draft.host ?? '').trim();
  const database = (draft.database ?? '').trim();
  const username = (draft.username ?? '').trim();
  if (!host && !database && !username) return undefined;
  const connection: ProfitConnectionInput = {
    host,
    port: draft.port ?? PROFIT_CONNECTION_DEFAULTS.port,
    database,
    username,
    sslMode: draft.sslMode ?? PROFIT_CONNECTION_DEFAULTS.sslMode,
    connectTimeoutSeconds: draft.connectTimeoutSeconds ?? PROFIT_CONNECTION_DEFAULTS.connectTimeoutSeconds,
  };
  if (draft.password) connection.password = draft.password;
  return connection;
}

export function sameRules(a: { groupIds: string[]; excludedGroupIds: string[]; excludedUsers: { groupId: string; userId: string }[]; keyAccounts: { keyId: string; accountId: string }[] }, b: typeof a): boolean {
  const normalize = (rules: typeof a) => JSON.stringify({
    groupIds: [...rules.groupIds], excludedGroupIds: [...rules.excludedGroupIds],
    excludedUsers: [...rules.excludedUsers].map(({ groupId, userId }) => `${groupId}:${userId}`).sort(),
    keyAccounts: [...rules.keyAccounts].map(({ keyId, accountId }) => `${keyId}:${accountId}`).sort(),
  });
  return normalize(a) === normalize(b);
}

// FR-BILL-048: 盈亏页的统计区间。profitDay 指定业务日 YYYY-MM-DD 时只看该单日；
// 否则回到 today / 7d / 30d 预设。非法、未来或缺失的 profitDay 被忽略，退回预设。
export type ProfitRangePreset = 'today' | '7d' | '30d' | 'day';

export function resolveProfitRange(
  params: { get(name: string): string | null },
  today: string,
): { preset: ProfitRangePreset; start: string; end: string } {
  const day = parseDateKey(params.get('profitDay'));
  if (day && day <= today) return { preset: 'day', start: day, end: day };
  const requested = params.get('profitPreset');
  const preset = requested === 'today' || requested === '7d' || requested === '30d' ? requested : 'today';
  const range = presetRange(preset, today);
  return { preset, start: range.start, end: range.end };
}

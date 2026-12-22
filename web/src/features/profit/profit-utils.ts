import type { ProfitConnectionInput } from '@/api/types';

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

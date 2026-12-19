import type { ProfitConnectionInput, ProfitSettingsInput } from '@/api/types';

export const PROFIT_SETTINGS_QUERY_KEY = ['profit-settings'] as const;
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

// FR-BILL-036: 设置页只收集主机、端口、库名、账号、密码等关键数据，
// 连接字符串由服务端组装。密码留空表示沿用已保存密码。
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

const ID_PATTERN = /^\d+$/;
const MAX_ID = '9223372036854775807';
const MAX_RULES = 1000;

function checkedId(value: string): string {
  const id = value.replace(/^0+/, '');
  if (!ID_PATTERN.test(value) || !id || id.length > MAX_ID.length ||
      (id.length === MAX_ID.length && id > MAX_ID)) throw new Error('invalid_id');
  return id;
}

export function parseProfitIds(text: string): string[] {
  const ids = new Set(text.split(/[\s,，]+/).filter(Boolean).map(checkedId));
  if (ids.size > MAX_RULES) throw new Error('too_many_rules');
  return [...ids];
}

export function parseProfitUserExclusions(text: string): ProfitSettingsInput['excludedUsers'] {
  const pairs = new Map<string, ProfitSettingsInput['excludedUsers'][number]>();
  for (const line of text.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
    const match = /^(\d+)\s*:\s*(\d+)$/.exec(line);
    if (!match) throw new Error('invalid_pair');
    const groupId = checkedId(match[1]);
    const userId = checkedId(match[2]);
    pairs.set(`${groupId}:${userId}`, { groupId, userId });
  }
  if (pairs.size > MAX_RULES) throw new Error('too_many_rules');
  return [...pairs.values()];
}

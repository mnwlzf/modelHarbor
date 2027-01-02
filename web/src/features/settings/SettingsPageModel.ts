// FR-UI-020: Global Settings information architecture. The settings page has eleven
// URL-backed top tabs (FR-UI-020/043); the five probe tabs share one draft.
export const SETTINGS_TABS = [
  'entry',
  'first',
  'active',
  'budget',
  'schedule',
  'media',
  'tasks',
  'profit',
  'robot',
  'lottery',
  'system',
] as const;
export type SettingsTabKey = (typeof SETTINGS_TABS)[number];

export const SETTINGS_PROBE_TABS = ['first', 'active', 'budget', 'schedule', 'media'] as const;
export type SettingsProbeTabKey = (typeof SETTINGS_PROBE_TABS)[number];

export const SETTINGS_TAB_COUNTS: Record<SettingsTabKey, number> = {
  entry: 2,
  first: 12,
  active: 8,
  budget: 8,
  schedule: 7,
  media: 10,
  tasks: 1,
  profit: 7,
  robot: 10,
  lottery: 19,
  system: 2,
};
export const SETTINGS_FIELD_TOTAL = Object.values(SETTINGS_TAB_COUNTS).reduce((sum, count) => sum + count, 0);

/** Tabs that edit a persisted form domain. One scope can cover several top tabs. */
export const SETTINGS_SAVE_SCOPES = ['gateway', 'probe', 'retention', 'profit', 'qqbot', 'lottery'] as const;
export type SettingsSaveScope = (typeof SETTINGS_SAVE_SCOPES)[number];

export const SETTINGS_TAB_SCOPE: Record<SettingsTabKey, SettingsSaveScope | null> = {
  entry: 'gateway',
  first: 'probe',
  active: 'probe',
  budget: 'probe',
  schedule: 'probe',
  media: 'probe',
  tasks: 'retention',
  profit: 'profit',
  robot: 'qqbot',
  lottery: 'lottery',
  system: null,
};

/** Legacy anchors from the previous general tab stay addressable by mapping to their new tab. */
export const SETTING_ANCHORS = [
  'settings-gateway',
  'settings-retention',
  'settings-scheduler',
  'settings-appearance',
  'settings-about',
  'settings-danger',
] as const;
export type SettingsAnchor = (typeof SETTING_ANCHORS)[number];

const ANCHOR_TABS: Record<SettingsAnchor, SettingsTabKey> = {
  'settings-gateway': 'entry',
  'settings-retention': 'tasks',
  'settings-scheduler': 'tasks',
  'settings-appearance': 'system',
  'settings-about': 'system',
  'settings-danger': 'system',
};

export function isSettingsAnchor(value: string | null | undefined): value is SettingsAnchor {
  return SETTING_ANCHORS.some((anchor) => anchor === value);
}

/**
 * Parse a tab key. Unknown values fall back to the first tab, matching the old page's
 * safe fallback. Legacy `general`/`probe` bookmarks land on the equivalent new tabs.
 */
export function parseSettingsTab(value: string | null | undefined): SettingsTabKey {
  if (value === 'general') return 'entry';
  if (value === 'probe') return 'first';
  return (SETTINGS_TABS as readonly string[]).includes(value ?? '') ? (value as SettingsTabKey) : 'entry';
}

/** Resolve `?tab=` plus the retired `?anchor=` navigation without losing old links. */
export function resolveSettingsTab(
  tab: string | null | undefined,
  anchor?: string | null,
  hash?: string | null,
): SettingsTabKey {
  const rawTab = tab || (hash ? hash.replace(/^#/, '') : null);
  const parsed = parseSettingsTab(rawTab);
  if ((!rawTab || rawTab === 'general') && isSettingsAnchor(anchor)) {
    return ANCHOR_TABS[anchor];
  }
  return parsed;
}

export function settingsTabHref(tab: SettingsTabKey): string {
  return tab === 'entry' ? '/settings' : `/settings?tab=${tab}`;
}

export function isProbeTab(tab: SettingsTabKey): tab is SettingsProbeTabKey {
  return (SETTINGS_PROBE_TABS as readonly string[]).includes(tab);
}

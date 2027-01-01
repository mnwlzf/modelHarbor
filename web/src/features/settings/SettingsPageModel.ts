// FR-UI-020：设置页纯导航模型；不负责保存，测试不需要渲染 React。
export const SETTING_TABS = ['general', 'probe', 'profit', 'robot'] as const;
export type SettingsTabKey = (typeof SETTING_TABS)[number];

export const SETTING_ANCHORS = [
  'settings-gateway',
  'settings-retention',
  'settings-scheduler',
  'settings-appearance',
  'settings-about',
  'settings-danger',
] as const;
export type SettingsAnchor = (typeof SETTING_ANCHORS)[number];

export function parseSettingsTab(value: string | null | undefined): SettingsTabKey {
  return value === 'probe' || value === 'profit' || value === 'robot' ? value : 'general';
}

export function isSettingsAnchor(value: string | null | undefined): value is SettingsAnchor {
  return SETTING_ANCHORS.some((anchor) => anchor === value);
}

export function settingsTabHref(tab: SettingsTabKey): string {
  return tab === 'general' ? '/settings' : `/settings?tab=${tab}`;
}

// Literal i18n keys for the settings tab rail and save domains. Keeping the keys in
// one map lets `i18n:check` verify every entry and keeps the UI metadata declarative.
import { useTranslation } from 'react-i18next';
import type { SettingsSaveScope, SettingsTabKey } from './SettingsPageModel';

/** The map lives in this module so both the page shell and shared panels resolve the
 * same tab labels; the hook declaration also gives i18n:check this file's namespace. */
export function useSettingsTranslation() {
  return useTranslation(['settings', 'common']);
}

export const TAB_LABEL_KEYS: Record<SettingsTabKey, string> = {
  entry: 'tabs.entry.label',
  first: 'tabs.first.label',
  active: 'tabs.active.label',
  budget: 'tabs.budget.label',
  schedule: 'tabs.schedule.label',
  media: 'tabs.media.label',
  tasks: 'tabs.tasks.label',
  profit: 'tabs.profit.label',
  robot: 'tabs.robot.label',
  lottery: 'tabs.lottery.label',
  system: 'tabs.system.label',
};

export const TAB_KICKER_KEYS: Record<SettingsTabKey, string> = {
  entry: 'tabs.entry.kicker',
  first: 'tabs.first.kicker',
  active: 'tabs.active.kicker',
  budget: 'tabs.budget.kicker',
  schedule: 'tabs.schedule.kicker',
  media: 'tabs.media.kicker',
  tasks: 'tabs.tasks.kicker',
  profit: 'tabs.profit.kicker',
  robot: 'tabs.robot.kicker',
  lottery: 'tabs.lottery.kicker',
  system: 'tabs.system.kicker',
};

export const TAB_DESCRIPTION_KEYS: Record<SettingsTabKey, string> = {
  entry: 'tabs.entry.description',
  first: 'tabs.first.description',
  active: 'tabs.active.description',
  budget: 'tabs.budget.description',
  schedule: 'tabs.schedule.description',
  media: 'tabs.media.description',
  tasks: 'tabs.tasks.description',
  profit: 'tabs.profit.description',
  robot: 'tabs.robot.description',
  lottery: 'tabs.lottery.description',
  system: 'tabs.system.description',
};

export const SAVE_LABEL_KEYS: Record<SettingsSaveScope, string> = {
  gateway: 'layout.save.gateway',
  probe: 'layout.save.probe',
  retention: 'layout.save.retention',
  profit: 'layout.save.profit',
  qqbot: 'layout.save.qqbot',
  lottery: 'layout.save.lottery',
};

export const SAVE_NOTE_KEYS: Record<SettingsSaveScope, string> = {
  gateway: 'layout.saveNote.gateway',
  probe: 'layout.saveNote.probe',
  retention: 'layout.saveNote.retention',
  profit: 'layout.saveNote.profit',
  qqbot: 'layout.saveNote.qqbot',
  lottery: 'layout.saveNote.lottery',
};

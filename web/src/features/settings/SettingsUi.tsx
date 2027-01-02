// FR-UI-020/043: shared settings-page primitives: save-domain dirty reporting,
// section layout, searchable field wrappers, panel headers and the sticky save bar.
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import { Button, Form, Switch, type FormItemProps } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  SETTINGS_TABS,
  SETTINGS_TAB_COUNTS,
  type SettingsSaveScope,
  type SettingsTabKey,
} from './SettingsPageModel';
import {
  SAVE_LABEL_KEYS,
  SAVE_NOTE_KEYS,
  TAB_DESCRIPTION_KEYS,
  TAB_KICKER_KEYS,
  TAB_LABEL_KEYS,
} from './settings-i18n';

type DirtyReporter = (scope: SettingsSaveScope, dirty: boolean) => void;

const SettingsDirtyContext = createContext<DirtyReporter | null>(null);

export function SettingsDirtyProvider({
  onDirtyChange,
  children,
}: {
  onDirtyChange: DirtyReporter;
  children: ReactNode;
}) {
  return (
    <SettingsDirtyContext.Provider value={onDirtyChange}>{children}</SettingsDirtyContext.Provider>
  );
}

/** Report the current save-domain draft state so the tab rail can show dirty dots. */
export function useSettingsDirtyReporter(scope: SettingsSaveScope, dirty: boolean): void {
  const report = useContext(SettingsDirtyContext);
  useEffect(() => {
    if (!report) return undefined;
    report(scope, dirty);
    return () => report(scope, false);
  }, [dirty, report, scope]);
}

export function SettingsSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`mh-st-section${className ? ` ${className}` : ''}`}>
      <div className="mh-st-section-head">
        <div className="mh-st-section-copy">
          <h3>{title}</h3>
          {description ? <p>{description}</p> : null}
        </div>
        {actions ? <div className="mh-st-section-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Searchable field wrapper. The field id is the search anchor; the label drives the
 * settings palette. Only rendered fields are indexed, so conditional fields keep the
 * visible count exact.
 */
export function SettingsField({
  id,
  label,
  name,
  help,
  rules,
  full = false,
  className,
  children,
  dependencies,
  valuePropName,
}: {
  id: string;
  label: string;
  name?: FormItemProps['name'];
  help?: ReactNode;
  rules?: FormItemProps['rules'];
  full?: boolean;
  className?: string;
  children: ReactNode;
  dependencies?: FormItemProps['dependencies'];
  valuePropName?: string;
}) {
  return (
    <div
      className={`mh-st-field${full ? ' mh-st-field-full' : ''}${className ? ` ${className}` : ''}`}
      data-settings-field={id}
      data-settings-label={label}
    >
      <Form.Item
        label={label}
        name={name}
        extra={help}
        rules={rules}
        dependencies={dependencies}
        valuePropName={valuePropName}
      >
        {children}
      </Form.Item>
    </div>
  );
}

/** Full-width toggle row used by queue switches and boolean settings. */
export function SettingsSwitchField({
  id,
  label,
  help,
  name,
}: {
  id: string;
  label: string;
  help?: ReactNode;
  name: FormItemProps['name'];
}) {
  return (
    <div
      className="mh-st-field mh-st-field-full"
      data-settings-field={id}
      data-settings-label={label}
    >
      <div className="mh-st-toggle">
        <div className="mh-st-toggle-copy">
          <strong>{label}</strong>
          {help ? <span>{help}</span> : null}
        </div>
        <Form.Item name={name} valuePropName="checked" noStyle>
          <Switch aria-label={label} />
        </Form.Item>
      </div>
    </div>
  );
}

export interface SettingsBadge {
  text: string;
  tone?: 'brand' | 'ok' | 'warn';
}

export function SettingsPanel({
  tab,
  active,
  badges,
  meta,
  actions,
  children,
}: {
  tab: SettingsTabKey;
  active: boolean;
  badges?: SettingsBadge[];
  meta?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation(['settings']);
  const index = SETTINGS_TABS.indexOf(tab) + 1;
  return (
    <section
      className="mh-st-panel"
      id={`settings-panel-${tab}`}
      data-settings-panel={tab}
      role="tabpanel"
      aria-labelledby={`settings-tab-${tab}`}
      hidden={!active}
    >
      <header className="mh-st-panel-head">
        <div className="mh-st-panel-copy">
          <div className="mh-st-panel-kicker">
            {String(index).padStart(2, '0')} / {t(TAB_KICKER_KEYS[tab])}
          </div>
          <h2>{t(TAB_LABEL_KEYS[tab])}</h2>
          <p>{t(TAB_DESCRIPTION_KEYS[tab])}</p>
        </div>
        <div className="mh-st-panel-side">
          {badges?.map((badge) => (
            <span
              key={badge.text}
              className={`mh-st-badge${badge.tone ? ` is-${badge.tone}` : ''}`}
            >
              {badge.text}
            </span>
          ))}
          <span className="mh-st-panel-meta">
            {meta ?? t('layout.writable', { count: SETTINGS_TAB_COUNTS[tab] })}
          </span>
          {actions}
        </div>
      </header>
      <div className="mh-st-panel-body">{children}</div>
    </section>
  );
}

/**
 * Sticky per-domain save bar. The submit button is disabled while the draft matches
 * the saved baseline (FR-UI-020); probe tabs all submit the same shared draft.
 */
export function SettingsSaveDock({
  scope,
  dirty,
  pending,
  onReset,
}: {
  scope: SettingsSaveScope;
  dirty: boolean;
  pending: boolean;
  onReset: () => void;
}) {
  const { t } = useTranslation(['settings']);
  return (
    <div className={`mh-st-save-dock${dirty ? ' is-dirty' : ''}`}>
      <div className="mh-st-save-info">
        <span className="mh-st-save-state" data-save-state>
          <span className="mh-st-save-dot" aria-hidden="true" />
          {dirty ? t('layout.dirty') : t('layout.saved')}
        </span>
        <span className="mh-st-save-note">{t(SAVE_NOTE_KEYS[scope])}</span>
      </div>
      <div className="mh-st-save-actions">
        <Button onClick={onReset} disabled={pending || !dirty} data-settings-reset-scope={scope}>
          {t('layout.reset')}
        </Button>
        <Button
          type="primary"
          htmlType="submit"
          loading={pending}
          disabled={pending || !dirty}
          data-settings-save-scope={scope}
        >
          {t(SAVE_LABEL_KEYS[scope])}
        </Button>
      </div>
    </div>
  );
}

/** Utility hook for forms: compare the normalized draft against the saved baseline. */
export function useSettingsDirty<T>(saved: T | undefined, draft: T | undefined): boolean {
  return useMemo(
    () => Boolean(saved !== undefined && draft !== undefined && JSON.stringify(saved) !== JSON.stringify(draft)),
    [saved, draft],
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CloseOutlined, LeftOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, type InputRef } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import { useRuntime } from '@/app/runtime';
import { DASH, formatNumber } from '@/lib/format';
import { AboutCard } from './AboutCard';
import { AppearanceCard } from './AppearanceCard';
import { DangerZoneCard } from './DangerZoneCard';
import { GatewaySettingsPanel } from './GatewaySettingsCard';
import { ProfitSettingsPanel } from './ProfitSettingsCard';
import { ProbeSettingsPanels } from './ProbeSettingsCard';
import { PROFIT_SETTINGS_QUERY_KEY } from '@/features/profit/profit-utils';
import { RetentionSettingsPanel } from './RetentionSettingsCard';
import { SchedulerCard } from './SchedulerCard';
import { SettingsDirtyProvider, SettingsPanel } from './SettingsUi';
import {
  SETTINGS_TABS,
  SETTINGS_TAB_COUNTS,
  SETTINGS_TAB_SCOPE,
  resolveSettingsTab,
  type SettingsSaveScope,
  type SettingsTabKey,
} from './SettingsPageModel';
import { TAB_LABEL_KEYS } from './settings-i18n';
import { QqbotSettingsTab } from '@/features/qqbot/QqbotSettingsTab';
import { LotterySettingsPanel } from '@/features/lottery/LotterySettingsPanel';
import './SettingsPage.css';

const TAB_PARAM = 'tab';

interface PaletteCommand {
  kind: 'tab' | 'field';
  key: string;
  label: string;
  hint: string;
  tab: SettingsTabKey;
  fieldId?: string;
}

function statusChipTone(value: string | undefined): 'success' | 'warning' | 'error' | 'default' {
  if (value === 'available' || value === 'enabled' || value === 'ready') return 'success';
  if (value === 'pending' || value === 'warning') return 'warning';
  if (value === 'unavailable' || value === 'blocked' || value === 'error') return 'error';
  return 'default';
}

// FR-UI-020/043: global settings is a single page with eleven URL-backed top tabs.
// Every tab panel stays mounted so changing tabs never drops an unsaved draft; only
// the active panel is visible. Probe tracks share one Form and one save domain.
export default function SettingsPage() {
  const { t, i18n } = useTranslation(['settings', 'common', 'profit']);
  const [searchParams, setSearchParams] = useSearchParams();
  const { status, timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  const [hashHint, setHashHint] = useState(() => (typeof window !== 'undefined' ? window.location.hash : ''));
  const activeTab = resolveSettingsTab(
    searchParams.get(TAB_PARAM),
    searchParams.get('anchor'),
    hashHint,
  );

  const [dirtyScopes, setDirtyScopes] = useState<Partial<Record<SettingsSaveScope, boolean>>>({});
  const reportDirty = useCallback((scope: SettingsSaveScope, dirty: boolean) => {
    setDirtyScopes((current) => (Boolean(current[scope]) === dirty ? current : { ...current, [scope]: dirty }));
  }, []);

  const tabScrollRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<SettingsTabKey, HTMLButtonElement | null>>>({});
  const [tabTools, setTabTools] = useState({ overflow: false, atStart: true, atEnd: false });

  const schedulerQuery = useQuery({ queryKey: ['scheduler'], queryFn: api.scheduler });
  const qqbotOverviewQuery = useQuery({
    queryKey: ['qqbot', 'overview'],
    queryFn: api.qqbotOverview,
    refetchOnWindowFocus: false,
  });
  const profitQuery = useQuery({
    queryKey: PROFIT_SETTINGS_QUERY_KEY,
    queryFn: api.profitSettings,
  });
  const lotteryQuery = useQuery({
    queryKey: ['lottery', 'settings'],
    queryFn: api.lotterySettings,
    refetchOnWindowFocus: false,
  });
  const notificationsQuery = useQuery({
    queryKey: ['notifications', 'overview'],
    queryFn: api.notificationOverview,
    refetchOnWindowFocus: false,
  });

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [fieldCommands, setFieldCommands] = useState<PaletteCommand[]>([]);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const paletteInputRef = useRef<InputRef>(null);

  const syncTabTools = useCallback(() => {
    const element = tabScrollRef.current;
    if (!element) return;
    const overflow = element.scrollWidth > element.clientWidth + 1;
    const atStart = element.scrollLeft <= 1;
    const atEnd = element.scrollLeft + element.clientWidth >= element.scrollWidth - 2;
    setTabTools((current) =>
      current.overflow === overflow && current.atStart === atStart && current.atEnd === atEnd
        ? current
        : { overflow, atStart, atEnd },
    );
  }, []);

  useEffect(() => {
    syncTabTools();
    const element = tabScrollRef.current;
    if (!element) return undefined;
    element.addEventListener('scroll', syncTabTools, { passive: true });
    window.addEventListener('resize', syncTabTools);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncTabTools);
      observer.observe(element);
    }
    return () => {
      element.removeEventListener('scroll', syncTabTools);
      window.removeEventListener('resize', syncTabTools);
      observer?.disconnect();
    };
  }, [syncTabTools]);

  useEffect(() => {
    syncTabTools();
  }, [activeTab, i18n.resolvedLanguage, syncTabTools]);

  // `#first` links from the design prototype land on the same tab. Canonicalize
  // them into `?tab=` on first load and drop the hash so later tab clicks stay put.
  useEffect(() => {
    if (!hashHint) return;
    const key = hashHint.replace(/^#/, '');
    setHashHint('');
    if (!(SETTINGS_TABS as readonly string[]).includes(key)) return;
    const next = new URLSearchParams(searchParams);
    if (key !== 'entry') next.set(TAB_PARAM, key);
    setSearchParams(next, { replace: true });
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${next.toString() ? `?${next.toString()}` : ''}`,
      );
    }
    // Only the initial hash needs migration; later tab changes write `?tab=`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const tab = tabRefs.current[activeTab];
    if (tab) tab.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [activeTab]);

  const changeTab = useCallback(
    (key: string, options: { focusField?: string | null; fromSearch?: boolean } = {}) => {
      const next = new URLSearchParams(searchParams);
      const target = resolveSettingsTab(key);
      if (target === 'entry') next.delete(TAB_PARAM);
      else next.set(TAB_PARAM, target);
      next.delete('anchor');
      setHashHint('');
      setSearchParams(next, { replace: true });
      setPendingFocus(options.focusField ?? null);
      if (!options.focusField && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          const workspace = document.querySelector('.mh-st-workspace');
          if (workspace instanceof HTMLElement) workspace.scrollIntoView({ block: 'start', behavior: 'auto' });
        });
      }
    },
    [searchParams, setSearchParams],
  );

  useEffect(() => {
    if (!pendingFocus) return undefined;
    let removeTimer: number | undefined;
    let focusTimer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      focusTimer = window.setTimeout(() => {
        const target = document.querySelector<HTMLElement>(
          `[data-settings-field="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(pendingFocus) : pendingFocus}"]`,
        );
        if (!target) {
          setPendingFocus(null);
          return;
        }
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        target.classList.add('mh-st-found');
        removeTimer = window.setTimeout(() => {
          target.classList.remove('mh-st-found');
          setPendingFocus(null);
        }, 1800);
      }, 60);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (focusTimer) window.clearTimeout(focusTimer);
      if (removeTimer) window.clearTimeout(removeTimer);
    };
  }, [activeTab, pendingFocus]);

  const collectFieldCommands = useCallback((): PaletteCommand[] => {
    if (typeof document === 'undefined') return [];
    return Array.from(document.querySelectorAll<HTMLElement>('[data-settings-field]')).flatMap((node) => {
      const fieldId = node.dataset.settingsField;
      const panel = node.closest<HTMLElement>('[data-settings-panel]');
      const tab = panel?.dataset.settingsPanel as SettingsTabKey | undefined;
      if (!fieldId || !tab || !(SETTINGS_TABS as readonly string[]).includes(tab)) return [];
      const label = node.dataset.settingsLabel?.trim() || node.textContent?.trim() || fieldId;
      return [
        {
          kind: 'field' as const,
          key: `field:${fieldId}`,
          label,
          hint: t('layout.fieldHint', { tab: t(TAB_LABEL_KEYS[tab]) }),
          tab,
          fieldId,
        },
      ];
    });
  }, [t]);

  useEffect(() => {
    if (!paletteOpen) return;
    setFieldCommands(collectFieldCommands());
  }, [collectFieldCommands, paletteOpen, paletteQuery, i18n.resolvedLanguage, activeTab]);

  useEffect(() => {
    if (!paletteOpen) return undefined;
    const frame = window.requestAnimationFrame(() => paletteInputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [paletteOpen]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => {
          if (!open) setPaletteQuery('');
          return !open;
        });
      } else if (event.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const tabCommands: PaletteCommand[] = useMemo(
    () =>
      SETTINGS_TABS.map((tab, index) => ({
        kind: 'tab' as const,
        key: `tab:${tab}`,
        label: t(TAB_LABEL_KEYS[tab]),
        hint: t('layout.tabHint', {
          index: String(index + 1).padStart(2, '0'),
          count: SETTINGS_TAB_COUNTS[tab],
        }),
        tab,
      })),
    [t],
  );

  const filteredCommands = useMemo(() => {
    const query = paletteQuery.trim().toLowerCase();
    if (!query) return tabCommands;
    return [...tabCommands, ...fieldCommands].filter((command) =>
      `${command.label} ${command.hint}`.toLowerCase().includes(query),
    );
  }, [fieldCommands, paletteQuery, tabCommands]);

  const runCommand = (command: PaletteCommand) => {
    setPaletteOpen(false);
    setPaletteQuery('');
    if (command.kind === 'field' && command.fieldId) {
      changeTab(command.tab, { focusField: command.fieldId, fromSearch: true });
    } else {
      changeTab(command.tab, { fromSearch: true });
    }
  };

  const onPaletteKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (filteredCommands[0]) runCommand(filteredCommands[0]);
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const first = document.querySelector<HTMLElement>('.mh-st-palette-item');
      first?.focus();
    }
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    let next = index;
    if (event.key === 'ArrowLeft') next = Math.max(0, index - 1);
    if (event.key === 'ArrowRight') next = Math.min(SETTINGS_TABS.length - 1, index + 1);
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = SETTINGS_TABS.length - 1;
    const target = SETTINGS_TABS[next];
    changeTab(target);
    window.requestAnimationFrame(() => tabRefs.current[target]?.focus());
  };

  const scrollTabs = (direction: -1 | 1) => {
    const element = tabScrollRef.current;
    if (!element) return;
    const step = Math.max(180, element.clientWidth * 0.55);
    element.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  const databaseValue = status
    ? status.database === 'ready'
      ? t('layout.status.available')
      : status.database === 'unavailable'
        ? t('layout.status.unavailable')
        : undefined
    : undefined;
  const gatewayValue = status
    ? status.capabilities.gateway
      ? t('layout.status.available')
      : t('layout.status.unavailable')
    : undefined;
  const workersValue = schedulerQuery.data
    ? schedulerQuery.data.workersEnabled
      ? t('layout.status.available')
      : t('layout.status.unavailable')
    : undefined;
  const robotValue = qqbotOverviewQuery.data
    ? qqbotOverviewQuery.data.enabled
      ? t('layout.status.enabled')
      : t('layout.status.disabled')
    : undefined;
  const lotteryValue = lotteryQuery.data
    ? lotteryQuery.data.enabled
      ? t('layout.status.enabled')
      : t('layout.status.disabled')
    : undefined;
  const issuesValue = notificationsQuery.data
    ? formatNumber(notificationsQuery.data.activeIssueCount, locale)
    : DASH;

  const statusChips = [
    {
      key: 'database',
      label: t('layout.status.database'),
      value: databaseValue ?? DASH,
      tone: statusChipTone(status?.database === 'ready' ? 'available' : status?.database === 'unavailable' ? 'unavailable' : undefined),
    },
    {
      key: 'gateway',
      label: t('layout.status.gateway'),
      value: gatewayValue ?? DASH,
      tone: statusChipTone(status?.capabilities.gateway ? 'available' : status ? 'unavailable' : undefined),
    },
    {
      key: 'workers',
      label: t('layout.status.workers'),
      value: workersValue ?? DASH,
      tone: statusChipTone(schedulerQuery.data ? (schedulerQuery.data.workersEnabled ? 'available' : 'unavailable') : undefined),
    },
    {
      key: 'robot',
      label: t('layout.status.robot'),
      value: robotValue ?? DASH,
      tone: statusChipTone(qqbotOverviewQuery.data ? (qqbotOverviewQuery.data.enabled ? 'enabled' : 'disabled') : undefined),
    },
    {
      key: 'lottery',
      label: t('layout.status.lottery'),
      value: lotteryValue ?? DASH,
      tone: statusChipTone(lotteryQuery.data ? (lotteryQuery.data.enabled ? 'enabled' : 'disabled') : undefined),
    },
    {
      key: 'issues',
      label: t('layout.status.issues'),
      value: issuesValue,
      tone: hostTone(notificationsQuery.data?.activeIssueCount),
    },
    {
      key: 'timezone',
      label: t('layout.status.timezone'),
      value: timeZone || status?.timeZone || DASH,
      tone: 'default' as const,
    },
  ];

  const entryBadges = [{ text: t('layout.badge.independent'), tone: 'brand' as const }];
  const profitBadges = [
    ...(profitQuery.data
      ? [
          {
            text: profitQuery.data.configured
              ? t('profit:settings.configured')
              : t('profit:settings.unconfigured'),
            tone: profitQuery.data.configured ? ('ok' as const) : ('warn' as const),
          },
        ]
      : []),
    { text: t('layout.badge.independent'), tone: 'brand' as const },
  ];
  const robotBadges = [
    ...(qqbotOverviewQuery.data
      ? [
          {
            text: qqbotOverviewQuery.data.enabled
              ? t('layout.status.enabled')
              : t('layout.status.disabled'),
            tone: qqbotOverviewQuery.data.enabled ? ('ok' as const) : ('warn' as const),
          },
        ]
      : []),
    { text: t('layout.badge.independent'), tone: 'brand' as const },
  ];
  const lotteryBadges = [
    ...(lotteryQuery.data
      ? [
          {
            text: lotteryQuery.data.enabled ? t('layout.status.enabled') : t('layout.status.disabled'),
            tone: lotteryQuery.data.enabled ? ('ok' as const) : ('warn' as const),
          },
        ]
      : []),
    { text: t('layout.badge.independent'), tone: 'brand' as const },
  ];

  return (
    <SettingsDirtyProvider onDirtyChange={reportDirty}>
      <div className="mh-st-page">
        <header className="mh-st-page-head">
          <div className="mh-st-page-head-main">
            <div className="mh-st-title-row">
              <h1>{t('page.title')}</h1>
            </div>
            <div className="mh-st-status-row" aria-label={t('layout.statusAria')}>
              {statusChips.map((chip) => (
                <span key={chip.key} className="mh-st-status-chip">
                  <span className={`mh-dp-dot is-${chip.tone}`} aria-hidden="true" />
                  {chip.label} <b>{chip.value}</b>
                </span>
              ))}
            </div>
          </div>
          <div className="mh-st-head-side">
            <button
              type="button"
              className="mh-st-search-trigger"
              onClick={() => {
                setPaletteQuery('');
                setPaletteOpen(true);
              }}
              aria-label={t('layout.searchAria')}
            >
              <SearchOutlined aria-hidden="true" />
              <span>{t('layout.search')}</span>
              <kbd className="mh-st-kbd">{t('layout.searchShortcut')}</kbd>
            </button>
          </div>
        </header>

        <div className="mh-st-workspace">
          <div className="mh-st-tab-rail">
            <div
              className="mh-st-tab-scroll"
              role="tablist"
              aria-label={t('layout.tablistAria')}
              ref={tabScrollRef}
            >
              {SETTINGS_TABS.map((tab, index) => {
                const scope = SETTINGS_TAB_SCOPE[tab];
                const dirty = Boolean(scope && dirtyScopes[scope]);
                return (
                  <button
                    key={tab}
                    ref={(node) => {
                      tabRefs.current[tab] = node;
                    }}
                    id={`settings-tab-${tab}`}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab}
                    aria-controls={`settings-panel-${tab}`}
                    tabIndex={activeTab === tab ? 0 : -1}
                    className={`mh-st-top-tab${activeTab === tab ? ' is-active' : ''}${dirty ? ' is-dirty' : ''}`}
                    data-tab={tab}
                    data-label={t(TAB_LABEL_KEYS[tab])}
                    onClick={() => changeTab(tab)}
                    onKeyDown={(event) => onTabKeyDown(event, index)}
                  >
                    <span>{t(TAB_LABEL_KEYS[tab])}</span>
                    <span className="mh-st-tab-dirty" aria-hidden="true" />
                    <span
                      className="mh-st-tab-count"
                      aria-label={t('layout.fieldCountAria', { count: SETTINGS_TAB_COUNTS[tab] })}
                    >
                      {SETTINGS_TAB_COUNTS[tab]}
                    </span>
                  </button>
                );
              })}
            </div>
            {tabTools.overflow ? (
              <div className="mh-st-tab-tools">
                <button
                  type="button"
                  className="mh-st-tab-tool"
                  onClick={() => scrollTabs(-1)}
                  disabled={tabTools.atStart}
                  aria-label={t('layout.scrollPrev')}
                >
                  <LeftOutlined aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="mh-st-tab-tool"
                  onClick={() => scrollTabs(1)}
                  disabled={tabTools.atEnd}
                  aria-label={t('layout.scrollNext')}
                >
                  <RightOutlined aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>

          <div className="mh-st-tab-sheet">
            <SettingsPanel
              tab="entry"
              active={activeTab === 'entry'}
              badges={entryBadges}
              meta={t('layout.writable', { count: SETTINGS_TAB_COUNTS.entry })}
            >
              <GatewaySettingsPanel />
            </SettingsPanel>

            <ProbeSettingsPanels activeTab={activeTab} />

            <SettingsPanel
              tab="tasks"
              active={activeTab === 'tasks'}
              badges={[{ text: t('layout.badge.readOnly') }]}
              meta={t('layout.mixed', { writable: 1, readable: 6 })}
            >
              <SchedulerCard />
              <RetentionSettingsPanel />
            </SettingsPanel>

            <SettingsPanel
              tab="profit"
              active={activeTab === 'profit'}
              badges={profitBadges}
              meta={t('layout.writable', { count: SETTINGS_TAB_COUNTS.profit })}
            >
              <ProfitSettingsPanel />
            </SettingsPanel>

            <SettingsPanel
              tab="robot"
              active={activeTab === 'robot'}
              badges={robotBadges}
              meta={t('layout.writable', { count: SETTINGS_TAB_COUNTS.robot })}
            >
              <QqbotSettingsTab overview={qqbotOverviewQuery.data} />
            </SettingsPanel>

            <SettingsPanel
              tab="lottery"
              active={activeTab === 'lottery'}
              badges={lotteryBadges}
              meta={t('layout.writable', { count: SETTINGS_TAB_COUNTS.lottery })}
            >
              <LotterySettingsPanel />
            </SettingsPanel>

            <SettingsPanel
              tab="system"
              active={activeTab === 'system'}
              badges={[{ text: t('layout.badge.browser') }]}
              meta={t('layout.localPrefs', { count: SETTINGS_TAB_COUNTS.system })}
            >
              <AppearanceCard />
              <AboutCard />
              <DangerZoneCard />
            </SettingsPanel>
          </div>
        </div>

        {paletteOpen ? (
          <div
            className="mh-st-palette-overlay"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setPaletteOpen(false);
            }}
          >
            <div className="mh-st-palette" role="dialog" aria-modal="true" aria-label={t('layout.searchTitle')}>
              <div className="mh-st-palette-head">
                <Input
                  ref={paletteInputRef}
                  value={paletteQuery}
                  onChange={(event) => setPaletteQuery(event.target.value)}
                  onKeyDown={onPaletteKeyDown}
                  prefix={<SearchOutlined aria-hidden="true" />}
                  placeholder={t('layout.searchPlaceholder')}
                  aria-label={t('layout.searchPlaceholder')}
                  autoFocus
                />
                <Button
                  className="mh-st-palette-close"
                  type="text"
                  icon={<CloseOutlined aria-hidden="true" />}
                  onClick={() => setPaletteOpen(false)}
                  aria-label={t('layout.closeSearch')}
                />
              </div>
              <div className="mh-st-palette-list">
                {filteredCommands.length === 0 ? (
                  <div className="mh-st-palette-empty">{t('layout.searchEmpty')}</div>
                ) : (
                  filteredCommands.map((command) => (
                    <button
                      key={command.key}
                      type="button"
                      className="mh-st-palette-item"
                      onClick={() => runCommand(command)}
                    >
                      <span>{command.label}</span>
                      <small>{command.hint}</small>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </SettingsDirtyProvider>
  );
}

function hostTone(count: number | undefined): 'warning' | 'default' {
  if (typeof count === 'number' && count > 0) return 'warning';
  return 'default';
}

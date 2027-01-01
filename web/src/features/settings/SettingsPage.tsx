import { useEffect, type ReactNode } from 'react';
import {
  ApiOutlined,
  AppstoreOutlined,
  BellOutlined,
  ClockCircleOutlined,
  ClearOutlined,
  InfoCircleOutlined,
  PercentageOutlined,
  RobotOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Button, Flex, Tabs } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import { useRuntime } from '@/app/runtime';
import { DASH, formatNumber } from '@/lib/format';
import { toggleBusinessState, type BusinessState } from '@/lib/status';
import { AboutCard } from './AboutCard';
import { AppearanceCard } from './AppearanceCard';
import { DangerZoneCard } from './DangerZoneCard';
import { GatewaySettingsCard } from './GatewaySettingsCard';
import { ProfitSettingsCard } from './ProfitSettingsCard';
import { ProbeSettingsCard } from './ProbeSettingsCard';
import { PROBE_SETTINGS_QUERY_KEY } from './ProbeSettingsCard';
import { RetentionSettingsCard } from './RetentionSettingsCard';
import { SchedulerCard } from './SchedulerCard';
import { SettingsStatBar, SettingsStatus, type SettingsStat } from './SettingsCard';
import { SettingsQqbotCard } from './SettingsQqbotCard';
import {
  SETTING_ANCHORS,
  isSettingsAnchor,
  parseSettingsTab,
  type SettingsAnchor,
} from './SettingsPageModel';
import './SettingsPage.css';

const TAB_PARAM = 'tab';
const GENERAL_TAB = 'general';
const PROBE_TAB = 'probe';
const PROFIT_TAB = 'profit';
const ROBOT_TAB = 'robot';

function databaseBusinessState(database: string | undefined): BusinessState | null {
  if (!database) return null;
  if (database === 'ready') return 'available';
  if (database === 'unavailable') return 'blocked';
  return 'pending';
}

// FR-UI-020: global settings page composed of independently loading cards.
// FR-POOL-038/039: the probe strategy lives on its own tab, kept in the URL so a refresh
// or a shared link restores the same tab; unknown values fall back to the general tab.
// FR-UX-019: the page keeps the padded app-shell content area (it is not a table page)
// but states the situation first: one compact conclusion bar above the tabs.
export default function SettingsPage() {
  const { t, i18n } = useTranslation(['settings', 'common']);
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { status, statusLoading, statusError, timeZone } = useRuntime();
  const activeTab = parseSettingsTab(searchParams.get(TAB_PARAM));
  const requestedAnchor = searchParams.get('anchor');
  const activeAnchor =
    activeTab === GENERAL_TAB && isSettingsAnchor(requestedAnchor) ? requestedAnchor : null;
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  const changeTab = (key: string) => {
    const next = new URLSearchParams(searchParams);
    const target = parseSettingsTab(key);
    if (target === GENERAL_TAB) next.delete(TAB_PARAM);
    else next.set(TAB_PARAM, target);
    next.delete('anchor');
    setSearchParams(next, { replace: true });
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        const tab = document.querySelector('.mh-settings-panel');
        if (tab instanceof HTMLElement) {
          tab.scrollIntoView({ block: 'start', behavior: 'auto' });
        }
      });
    }
  };

  const jumpToAnchor = (anchor: SettingsAnchor) => {
    const next = new URLSearchParams(searchParams);
    next.delete(TAB_PARAM);
    next.set('anchor', anchor);
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    if (!activeAnchor || typeof window.requestAnimationFrame !== 'function') return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(activeAnchor)?.scrollIntoView({ block: 'start', behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeAnchor]);

  // The bar reuses the cache entries the cards below already own; no extra endpoint.
  const schedulerQuery = useQuery({ queryKey: ['scheduler'], queryFn: api.scheduler });
  const probeQuery = useQuery({
    queryKey: PROBE_SETTINGS_QUERY_KEY,
    queryFn: api.probeSettings,
  });
  const qqbotOverviewQuery = useQuery({
    queryKey: ['qqbot', 'overview'],
    queryFn: api.qqbotOverview,
    refetchOnWindowFocus: false,
  });

  const queries = [schedulerQuery, probeQuery, qqbotOverviewQuery];
  const settled = queries.every((query) => query.isSuccess || query.isError) && !statusLoading;
  const errorCount = queries.filter((query) => query.isError).length + (statusError ? 1 : 0);
  // Unknown is never 0: the issue count is only a number once every source has answered.
  const issuesValue = settled ? formatNumber(errorCount, locale) : DASH;

  const databaseState = databaseBusinessState(status?.database);
  const gatewayState = status ? toggleBusinessState(status.capabilities.gateway) : null;
  const workersState = schedulerQuery.data
    ? toggleBusinessState(schedulerQuery.data.workersEnabled)
    : null;
  const probeState = probeQuery.data ? toggleBusinessState(probeQuery.data.firstEnabled) : null;
  const robotState = qqbotOverviewQuery.data
    ? toggleBusinessState(qqbotOverviewQuery.data.enabled)
    : null;

  const stats: SettingsStat[] = [
    {
      key: 'database',
      label: t('about.database'),
      value: databaseState ? <SettingsStatus state={databaseState} /> : DASH,
    },
    {
      key: 'gateway',
      label: t('about.gatewayCapability'),
      value: gatewayState ? <SettingsStatus state={gatewayState} /> : DASH,
    },
    {
      key: 'workers',
      label: t('scheduler.workers'),
      value: workersState ? <SettingsStatus state={workersState} /> : DASH,
    },
    {
      key: 'probeQueue',
      label: t('probe.fields.firstEnabled.label'),
      value: probeState ? <SettingsStatus state={probeState} /> : DASH,
    },
    {
      key: 'robot',
      label: t('robot.previewLabel'),
      value: robotState ? <SettingsStatus state={robotState} /> : DASH,
    },
    {
      key: 'issues',
      label: t('page.stats.issues'),
      value: issuesValue,
      tone: errorCount > 0 ? 'error' : 'default',
    },
  ];

  const retryAll = () => {
    for (const queryKey of [
      ['status'],
      ['scheduler'],
      PROBE_SETTINGS_QUERY_KEY,
      ['settings', 'gateway'],
      ['settings', 'retention'],
      ['qqbot', 'overview'],
      ['qqbot', 'settings'],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  const indexItems: Array<{
    anchor: SettingsAnchor;
    icon: ReactNode;
    label: string;
    hint: string;
  }> = [
    { anchor: 'settings-gateway', icon: <ApiOutlined />, label: t('index.gateway'), hint: t('index.gatewayHint') },
    { anchor: 'settings-retention', icon: <ClearOutlined />, label: t('index.retention'), hint: t('index.retentionHint') },
    { anchor: 'settings-scheduler', icon: <ClockCircleOutlined />, label: t('index.scheduler'), hint: t('index.schedulerHint') },
    { anchor: 'settings-appearance', icon: <AppstoreOutlined />, label: t('index.appearance'), hint: t('index.appearanceHint') },
    { anchor: 'settings-about', icon: <InfoCircleOutlined />, label: t('index.about'), hint: t('index.aboutHint') },
    { anchor: 'settings-danger', icon: <BellOutlined />, label: t('index.danger'), hint: t('index.dangerHint') },
  ];

  const generalContent = (
    <div className="mh-settings-layout">
      <aside className="mh-settings-index" aria-label={t('index.label')}>
        <span className="mh-settings-index-title">{t('index.label')}</span>
        <nav className="mh-settings-index-list">
          {indexItems.map((item) => (
            <button
              key={item.anchor}
              type="button"
              className={`mh-settings-index-item${activeAnchor === item.anchor ? ' is-active' : ''}`}
              aria-current={activeAnchor === item.anchor ? 'true' : undefined}
              onClick={() => jumpToAnchor(item.anchor)}
            >
              <span className="mh-settings-index-icon" aria-hidden="true">{item.icon}</span>
              <span>
                <span className="mh-settings-index-label">{item.label}</span>
                <span className="mh-settings-index-hint">{item.hint}</span>
              </span>
            </button>
          ))}
        </nav>
        <div className="mh-settings-scopes">
          <span>{t('index.browserOnly')}</span>
          <span>{t('index.workerScope')}</span>
        </div>
      </aside>
      <div className="mh-settings-content">
        <div id={SETTING_ANCHORS[0]} className="mh-settings-section">
          <div className="mh-settings-section-heading">
            <h2>{t('sections.gateway')}</h2>
            <p>{t('sections.gatewayHint')}</p>
          </div>
          <GatewaySettingsCard />
        </div>
        <div id={SETTING_ANCHORS[2]} className="mh-settings-section">
          <div className="mh-settings-section-heading">
            <h2>{t('sections.scheduler')}</h2>
            <p>{t('sections.schedulerHint')}</p>
          </div>
          <SchedulerCard />
        </div>
        <div className="mh-settings-two-col">
          <div id={SETTING_ANCHORS[1]} className="mh-settings-section">
            <div className="mh-settings-section-heading">
              <h2>{t('sections.retention')}</h2>
              <p>{t('sections.retentionHint')}</p>
            </div>
            <RetentionSettingsCard />
          </div>
          <div id={SETTING_ANCHORS[3]} className="mh-settings-section">
            <div className="mh-settings-section-heading">
              <h2>{t('sections.appearance')}</h2>
              <p>{t('sections.appearanceHint')}</p>
            </div>
            <AppearanceCard />
          </div>
        </div>
        <div className="mh-settings-two-col">
          <div id={SETTING_ANCHORS[4]} className="mh-settings-section">
            <div className="mh-settings-section-heading">
              <h2>{t('sections.about')}</h2>
              <p>{t('sections.aboutHint')}</p>
            </div>
            <AboutCard />
          </div>
          <div id={SETTING_ANCHORS[5]} className="mh-settings-section">
            <div className="mh-settings-section-heading">
              <h2>{t('sections.danger')}</h2>
              <p>{t('sections.dangerHint')}</p>
            </div>
            <DangerZoneCard />
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <Flex vertical className="mh-settings-page">
      <section className="mh-settings-hero">
        <div>
          <span className="mh-settings-eyebrow"><SettingOutlined aria-hidden="true" /> {t('page.eyebrow')}</span>
          <h1>{t('page.title')}</h1>
          <p>{t('page.description')}</p>
        </div>
        <div className="mh-settings-runtime">
          <span className="mh-settings-runtime-label"><ClockCircleOutlined aria-hidden="true" /> {t('runtime.label')}</span>
          <div className="mh-settings-runtime-value">{databaseState ? <SettingsStatus state={databaseState} /> : DASH}</div>
          <span className="mh-settings-runtime-label">{t('runtime.timezone', { timeZone })}</span>
        </div>
      </section>
      <SettingsStatBar items={stats} meta={`${t('common:timezone.label')} ${timeZone}`} />
      <section className="mh-settings-panel">
        <Tabs
          className="mh-settings-tabs"
          size="large"
          activeKey={activeTab}
          onChange={changeTab}
          items={[
            {
              key: GENERAL_TAB,
              label: <span><SettingOutlined aria-hidden="true" /> {t('tabs.general')}</span>,
              children: generalContent,
            },
            {
              key: PROBE_TAB,
              label: <span><PercentageOutlined aria-hidden="true" /> {t('tabs.probe')}</span>,
              children: activeTab === PROBE_TAB ? <ProbeSettingsCard /> : null,
            },
            {
              key: PROFIT_TAB,
              label: <span><PercentageOutlined aria-hidden="true" /> {t('common:nav.profit')}</span>,
              children: activeTab === PROFIT_TAB ? <ProfitSettingsCard /> : null,
            },
            {
              key: ROBOT_TAB,
              label: <span><RobotOutlined aria-hidden="true" /> {t('tabs.robot')}</span>,
              children: activeTab === ROBOT_TAB ? (
                <div className="mh-settings-content">
                  <SettingsQqbotCard overview={qqbotOverviewQuery.data} />
                </div>
              ) : null,
            },
          ]}
        />
      </section>
      {errorCount > 0 ? (
        <Flex wrap gap="small" align="center">
          <Button size="small" onClick={retryAll}>
            {t('common:action.retry')}
          </Button>
        </Flex>
      ) : null}
    </Flex>
  );
}

// FR-QQ-001~008: QQ official bot platform capability page.
// This page exposes credentials, callback information, targets, inbound events, delivery
// records and passive LLM reply settings. Balance-alert rules, lotteries and group
// administration are out of scope.

import type { ReactNode } from 'react';
import { Alert, Button, Flex, Tabs, Tooltip } from 'antd';
import { ReloadOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime, formatNumber, formatShortTime } from '@/lib/format';
import { parseQqbotTab, qqbotSettingsHref } from './qqbot-model';
import { QqbotDeliveriesTab } from './QqbotDeliveriesTab';
import { QqbotEventsTab } from './QqbotEventsTab';
import { QqbotTargetsTab } from './QqbotTargetsTab';

const TAB_PARAM = 'tab';

function QqbotDot({ tone }: { tone: 'success' | 'warning' | 'default' }) {
  return <span className={`mh-dp-dot is-${tone}`} aria-hidden="true" />;
}

// FR-UX-019: the page keeps the padded app-shell content area (not a flush data page)
// and states the situation first: one compact status bar above the URL-owned tabs.
export default function QqbotPage() {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { timeZone } = useRuntime();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const activeTab = parseQqbotTab(searchParams.get(TAB_PARAM));
  const overviewQuery = useQuery({
    queryKey: ['qqbot', 'overview'],
    queryFn: api.qqbotOverview,
  });
  const overview = overviewQuery.data;

  const changeTab = (key: string) => {
    const next = new URLSearchParams(searchParams);
    next.set(TAB_PARAM, parseQqbotTab(key));
    setSearchParams(next, { replace: true });
  };

  // Unknown is never 0: counts only render once the overview snapshot exists.
  const countText = (value: number | undefined): string =>
    typeof value === 'number' && Number.isFinite(value) ? formatNumber(value, locale) : DASH;
  const lastEventAt = overview?.lastEventAt;
  const lastEventText = lastEventAt ? formatShortTime(lastEventAt, locale, timeZone) : DASH;

  const configuredValue: ReactNode = overview ? (
    <span className="inline-flex items-center gap-1">
      <QqbotDot tone={overview.configured ? 'success' : 'default'} />
      {t(overview.configured ? 'stats.configuredYes' : 'stats.configuredNo')}
    </span>
  ) : (
    DASH
  );
  const enabledValue: ReactNode = overview ? (
    <span className="inline-flex items-center gap-1">
      <QqbotDot tone={overview.enabled ? 'success' : 'default'} />
      {t(overview.enabled ? 'stats.enabledYes' : 'stats.enabledNo')}
    </span>
  ) : (
    DASH
  );
  const stats: Array<{ key: string; label: string; value: ReactNode }> = [
    { key: 'configured', label: t('stats.configured'), value: configuredValue },
    { key: 'enabled', label: t('stats.enabled'), value: enabledValue },
    { key: 'targets', label: t('stats.targets'), value: countText(overview?.targetCount) },
    { key: 'events', label: t('stats.events'), value: countText(overview?.eventCount) },
    { key: 'deliveries', label: t('stats.deliveries'), value: countText(overview?.deliveryCount) },
    { key: 'failed', label: t('stats.failed'), value: countText(overview?.failedDeliveryCount) },
    { key: 'unknown', label: t('stats.unknown'), value: countText(overview?.unknownDeliveryCount) },
  ];

  return (
    <Flex vertical gap="small">
      <section className="mh-dp-card flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <RobotOutlined aria-hidden="true" />
          <h1 className="text-sm font-semibold text-foreground">{t('page.title')}</h1>
          <Button
            size="small"
            icon={<SettingOutlined aria-hidden="true" />}
            onClick={() => navigate(qqbotSettingsHref())}
          >
            {t('page.settingsAction')}
          </Button>
          <Tooltip title={t('page.refreshOverview')}>
            <Button
              size="small"
              type="text"
              icon={<ReloadOutlined />}
              loading={overviewQuery.isFetching}
              onClick={() => void overviewQuery.refetch()}
              aria-label={t('page.refreshOverview')}
              className="ml-auto"
            />
          </Tooltip>
        </div>
        <p className="mh-dp-secondary">{t('page.description')}</p>
        <div className={`mh-dp-statbar${overviewQuery.isLoading ? ' is-loading' : ''}`}>
          {stats.map((item) => (
            <span key={item.key} className="mh-dp-stat">
              <span>{item.label}</span>
              <b className="mh-dp-stat-value">{item.value}</b>
            </span>
          ))}
          <Tooltip title={lastEventAt ? formatDateTime(lastEventAt, locale, timeZone) : undefined}>
            <span className="mh-dp-statbar-meta">{t('stats.lastEvent', { time: lastEventText })}</span>
          </Tooltip>
        </div>
        {overviewQuery.isError ? (
          <Alert
            type="error"
            showIcon
            message={t('state.overviewFailed')}
            description={errorText(overviewQuery.error)}
            action={
              <Button
                size="small"
                loading={overviewQuery.isFetching}
                onClick={() => void overviewQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
      </section>
      <Tabs
        size="small"
        activeKey={activeTab}
        onChange={changeTab}
        items={[
          {
            key: 'targets',
            label: t('tabs.targets'),
            children: activeTab === 'targets' ? <QqbotTargetsTab /> : null,
          },
          {
            key: 'events',
            label: t('tabs.events'),
            children: activeTab === 'events' ? <QqbotEventsTab /> : null,
          },
          {
            key: 'deliveries',
            label: t('tabs.deliveries'),
            children: activeTab === 'deliveries' ? <QqbotDeliveriesTab /> : null,
          },
        ]}
      />
    </Flex>
  );
}

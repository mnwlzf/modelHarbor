// PROP-003 / DEC-056: generic notification console.
// Overview, rules with live preview, recipients, issue events and delivery records.
// The page only reads/writes the local admin API; it never contacts QQ or any upstream.

import type { ReactNode } from 'react';
import { Alert, Button, Flex, Tabs, Tooltip } from 'antd';
import { BellOutlined, ReloadOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import { errorText } from '@/lib/errors';
import { DASH, formatNumber } from '@/lib/format';
import { parseNotificationTab, type NotificationTab } from './notifications-model';
import { NotificationOverviewTab } from './NotificationOverviewTab';
import { NotificationRulesTab } from './NotificationRulesTab';
import { NotificationRecipientsTab } from './NotificationRecipientsTab';
import { NotificationEventsTab } from './NotificationEventsTab';
import { NotificationDeliveriesTab } from './NotificationDeliveriesTab';
import './notifications.css';

const TAB_PARAM = 'tab';

function NotificationDot({ tone }: { tone: 'success' | 'warning' | 'default' }) {
  return <span className={`mh-dp-dot is-${tone}`} aria-hidden="true" />;
}

// FR-UX-019: the page keeps the padded app-shell content area (not a flush data page)
// and states the situation first: one compact status bar above the URL-owned tabs.
export default function NotificationsPage() {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const [searchParams, setSearchParams] = useSearchParams();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const activeTab = parseNotificationTab(searchParams.get(TAB_PARAM));
  const overviewQuery = useQuery({
    queryKey: ['notifications', 'overview'],
    queryFn: api.notificationOverview,
  });
  const overview = overviewQuery.data;

  const changeTab = (key: string) => {
    const next = new URLSearchParams(searchParams);
    next.set(TAB_PARAM, parseNotificationTab(key));
    setSearchParams(next, { replace: true });
  };
  const selectTab = (tab: NotificationTab) => changeTab(tab);

  // Unknown is never 0: counts only render once the overview snapshot exists.
  const countText = (value: number | undefined): string =>
    typeof value === 'number' && Number.isFinite(value) ? formatNumber(value, locale) : DASH;

  const qqReadyValue: ReactNode = overview ? (
    <span className="inline-flex items-center gap-1">
      <NotificationDot tone={overview.qqReady ? 'success' : 'warning'} />
      {t(overview.qqReady ? 'stats.qqReadyYes' : 'stats.qqReadyNo')}
    </span>
  ) : (
    DASH
  );

  const stats: Array<{ key: string; label: string; value: ReactNode }> = [
    { key: 'rules', label: t('stats.rules'), value: countText(overview?.ruleCount) },
    { key: 'enabledRules', label: t('stats.enabledRules'), value: countText(overview?.enabledRuleCount) },
    { key: 'recipients', label: t('stats.recipients'), value: countText(overview?.recipientCount) },
    { key: 'activeIssues', label: t('stats.activeIssues'), value: countText(overview?.activeIssueCount) },
    { key: 'pending', label: t('stats.pending'), value: countText(overview?.pendingCount) },
    { key: 'failed', label: t('stats.failed'), value: countText(overview?.failedCount) },
    { key: 'unknown', label: t('stats.unknown'), value: countText(overview?.unknownCount) },
    { key: 'qqReady', label: t('stats.qqReady'), value: qqReadyValue },
  ];

  return (
    <Flex vertical gap="small">
      <section className="mh-dp-card flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <BellOutlined aria-hidden="true" />
          <h1 className="text-sm font-semibold text-foreground">{t('page.title')}</h1>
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
            key: 'overview',
            label: t('tabs.overview'),
            children:
              activeTab === 'overview' ? (
                <NotificationOverviewTab
                  overview={overview}
                  loading={overviewQuery.isLoading}
                  error={overviewQuery.isError ? overviewQuery.error : null}
                  onRetry={() => void overviewQuery.refetch()}
                  onSelectTab={selectTab}
                />
              ) : null,
          },
          {
            key: 'rules',
            label: t('tabs.rules'),
            children: activeTab === 'rules' ? <NotificationRulesTab /> : null,
          },
          {
            key: 'recipients',
            label: t('tabs.recipients'),
            children: activeTab === 'recipients' ? <NotificationRecipientsTab /> : null,
          },
          {
            key: 'events',
            label: t('tabs.events'),
            children: activeTab === 'events' ? <NotificationEventsTab /> : null,
          },
          {
            key: 'deliveries',
            label: t('tabs.deliveries'),
            children: activeTab === 'deliveries' ? <NotificationDeliveriesTab /> : null,
          },
        ]}
      />
    </Flex>
  );
}

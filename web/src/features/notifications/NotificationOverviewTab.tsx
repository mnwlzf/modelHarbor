// PROP-003 / DEC-056: overview tab. States the current situation and offers alert entries.
// Counts come from the overview snapshot; "resolved" never implies a recovery notice was sent.

import { Alert, Button, Flex, Skeleton } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { NotificationOverview } from '@/api/types';
import { errorText } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import type { NotificationTab } from './notifications-model';

interface OverviewCard {
  key: string;
  title: string;
  value: string;
  detail: string;
  actionLabel: string;
  action: () => void;
  tone?: 'warning' | 'error';
}

export function NotificationOverviewTab({
  overview,
  loading,
  error,
  onRetry,
  onSelectTab,
}: {
  overview: NotificationOverview | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onSelectTab: (tab: NotificationTab) => void;
}) {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const navigate = useNavigate();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  if (loading && !overview) {
    return <Skeleton active paragraph={{ rows: 6 }} />;
  }
  if (error && !overview) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('overview.loadFailed')}
        description={errorText(error)}
        action={
          <Button size="small" loading={loading} onClick={onRetry}>
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  }
  if (!overview) {
    return <Skeleton active paragraph={{ rows: 6 }} />;
  }

  const count = (value: number): string => formatNumber(value, locale);
  const cards: OverviewCard[] = [
    {
      key: 'rules',
      title: t('overview.rulesCard'),
      value: count(overview.ruleCount),
      detail: t('overview.rulesDetail', {
        enabled: count(overview.enabledRuleCount),
        total: count(overview.ruleCount),
      }),
      actionLabel: t('overview.manageRules'),
      action: () => onSelectTab('rules'),
    },
    {
      key: 'recipients',
      title: t('overview.recipientsCard'),
      value: count(overview.recipientCount),
      detail: t('overview.recipientsDetail', { total: count(overview.recipientCount) }),
      actionLabel: t('overview.manageRecipients'),
      action: () => onSelectTab('recipients'),
    },
    {
      key: 'issues',
      title: t('overview.issuesCard'),
      value: count(overview.activeIssueCount),
      detail: t('overview.issuesDetail'),
      actionLabel: t('overview.viewIssues'),
      action: () => onSelectTab('events'),
      tone: overview.activeIssueCount > 0 ? 'warning' : undefined,
    },
    {
      key: 'pending',
      title: t('overview.pendingCard'),
      value: count(overview.pendingCount),
      detail: t('overview.pendingDetail'),
      actionLabel: t('overview.viewDeliveries'),
      action: () => onSelectTab('deliveries'),
    },
    {
      key: 'failed',
      title: t('overview.failedCard'),
      value: count(overview.failedCount),
      detail: t('overview.failedDetail'),
      actionLabel: t('overview.viewFailed'),
      action: () => onSelectTab('deliveries'),
      tone: overview.failedCount > 0 ? 'error' : undefined,
    },
    {
      key: 'unknown',
      title: t('overview.unknownCard'),
      value: count(overview.unknownCount),
      detail: t('overview.unknownDetail'),
      actionLabel: t('overview.viewUnknown'),
      action: () => onSelectTab('deliveries'),
      tone: overview.unknownCount > 0 ? 'warning' : undefined,
    },
  ];

  const alerts: Array<{ key: string; type: 'warning' | 'error'; message: string; action: string; run: () => void }> = [];
  if (overview.activeIssueCount > 0) {
    alerts.push({
      key: 'issues',
      type: 'warning',
      message: t('overview.alertIssues', { count: count(overview.activeIssueCount) }),
      action: t('overview.viewIssues'),
      run: () => onSelectTab('events'),
    });
  }
  if (overview.failedCount > 0) {
    alerts.push({
      key: 'failed',
      type: 'error',
      message: t('overview.alertFailed', { count: count(overview.failedCount) }),
      action: t('overview.viewFailed'),
      run: () => onSelectTab('deliveries'),
    });
  }
  if (overview.unknownCount > 0) {
    alerts.push({
      key: 'unknown',
      type: 'warning',
      message: t('overview.alertUnknown', { count: count(overview.unknownCount) }),
      action: t('overview.viewUnknown'),
      run: () => onSelectTab('deliveries'),
    });
  }
  if (!overview.qqReady) {
    alerts.push({
      key: 'qq',
      type: 'warning',
      message: t('overview.alertQq'),
      action: t('overview.openQqbot'),
      run: () => navigate('/qqbot'),
    });
  }

  return (
    <Flex vertical gap="small">
      <section className="mh-dp-card mh-nt-overview">
        <h2 className="mh-dp-card-title">{t('overview.title')}</h2>
        <p className="mh-dp-secondary">{t('overview.description')}</p>
        <div className="mh-nt-cards">
          {cards.map((card) => (
            <div key={card.key} className="mh-nt-card">
              <span className="mh-nt-card-title">{card.title}</span>
              <b className={`mh-nt-card-value${card.tone ? ` is-${card.tone}` : ''}`}>{card.value}</b>
              <span className="mh-dp-secondary mh-nt-card-detail">{card.detail}</span>
              <Button size="small" type="link" className="mh-nt-card-action px-0" onClick={card.action}>
                {card.actionLabel}
              </Button>
            </div>
          ))}
        </div>
      </section>
      <section className="mh-dp-card mh-nt-alerts">
        <h2 className="mh-dp-card-title">{t('overview.alertsTitle')}</h2>
        {alerts.length === 0 ? (
          <Alert type="success" showIcon message={t('overview.allClear')} />
        ) : (
          <Flex vertical gap="small">
            {alerts.map((alert) => (
              <Alert
                key={alert.key}
                type={alert.type}
                showIcon
                message={alert.message}
                action={
                  <Button size="small" onClick={alert.run}>
                    {alert.action}
                  </Button>
                }
              />
            ))}
          </Flex>
        )}
      </section>
      <section className="mh-dp-card">
        <Flex wrap justify="space-between" align="center" gap="small">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="mh-dp-card-title">{t('overview.qqTitle')}</h2>
            <p className="mh-dp-secondary">
              {t(overview.qqReady ? 'overview.qqReady' : 'overview.qqNotReady')}
            </p>
          </div>
          <Button size="small" onClick={() => navigate('/qqbot')}>
            {t('overview.openQqbot')}
          </Button>
        </Flex>
      </section>
    </Flex>
  );
}

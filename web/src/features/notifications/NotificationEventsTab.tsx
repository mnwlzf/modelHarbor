// PROP-003 / DEC-056: balance-low issues (problem periods) and their evaluation reasons.
// A resolved issue only means the balance recovered; it never claims that a recovery
// notification was delivered. Delivery state lives in the deliveries tab.

import type { ReactNode } from 'react';
import {
  Alert,
  Button,
  Empty,
  Flex,
  Skeleton,
  Table,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { NotificationIssue } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime, formatUsd } from '@/lib/format';
import { useNotificationLabels } from './notification-labels';
import { NOTIFICATION_EVENTS_LIMIT } from './notifications-model';
import { NotificationTabHeader } from './NotificationTabHeader';

export function NotificationEventsTab() {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const labels = useNotificationLabels();

  const issuesQuery = useQuery({
    queryKey: ['notifications', 'events', NOTIFICATION_EVENTS_LIMIT],
    queryFn: () => api.notificationIssues(NOTIFICATION_EVENTS_LIMIT),
  });

  const columns: TableColumnsType<NotificationIssue> = [
    {
      title: t('events.columns.state'),
      dataIndex: 'state',
      width: 106,
      render: (value: string) => (
        <Tooltip title={t(value === 'resolved' ? 'events.stateHintResolved' : 'events.stateHintLow')}>
          <Tag color={value === 'resolved' ? 'success' : 'warning'}>{labels.issueState(value)}</Tag>
        </Tooltip>
      ),
    },
    {
      title: t('events.columns.account'),
      key: 'account',
      width: 190,
      render: (_value, issue) => (
        <Flex vertical gap={0}>
          <span className="mh-dp-wrap break-all">
            {t('events.accountLine', {
              site: issue.siteName || DASH,
              account: issue.accountName || DASH,
            })}
          </span>
          <span className="mh-dp-secondary">#{issue.accountId}</span>
        </Flex>
      ),
    },
    {
      title: t('events.columns.rule'),
      key: 'rule',
      width: 176,
      render: (_value, issue) => (
        <Flex vertical gap={0}>
          <span className="mh-dp-wrap break-all">
            {t('events.ruleVersion', {
              name: issue.ruleName || t('events.ruleFallback', { id: issue.ruleId }),
              version: issue.ruleVersion,
            })}
          </span>
          <span className="mh-dp-secondary">#{issue.ruleId}</span>
        </Flex>
      ),
    },
    {
      title: t('events.columns.models'),
      dataIndex: 'modelNames',
      width: 170,
      render: (value: string[]) => {
        const names = value ?? [];
        if (names.length === 0) return DASH;
        const shown = names.slice(0, 2);
        const rest = names.slice(2);
        return (
          <Flex wrap gap={2}>
            {shown.map((name) => (
              <Tag key={name}>{name}</Tag>
            ))}
            {rest.length > 0 ? (
              <Tooltip title={rest.join(', ')}>
                <Tag>+{rest.length}</Tag>
              </Tooltip>
            ) : null}
          </Flex>
        );
      },
    },
    {
      title: t('events.columns.balance'),
      dataIndex: 'lastBalanceUsd',
      width: 126,
      align: 'right',
      render: (value: string | undefined) => (
        <span className="mh-nt-amount">{formatUsd(value, locale, { maxFractionDigits: 6 })}</span>
      ),
    },
    {
      title: t('events.columns.snapshotAt'),
      dataIndex: 'lastSnapshotAt',
      width: 166,
      render: (value: string | undefined) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('events.columns.evalAt'),
      dataIndex: 'lastEvalAt',
      width: 166,
      render: (value: string | undefined) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('events.columns.reason'),
      dataIndex: 'lastReasonCode',
      width: 170,
      render: (value: string | undefined) => (
        <Tooltip title={value || undefined}>
          <span className="mh-dp-wrap">{labels.reason(value)}</span>
        </Tooltip>
      ),
    },
    {
      title: t('events.columns.notifyReason'),
      dataIndex: 'notifyReasonCode',
      width: 170,
      render: (value: string | undefined) => (
        <Tooltip title={value || undefined}>
          <span className={value ? 'mh-dp-wrap' : 'mh-dp-secondary'}>
            {value ? labels.reason(value) : DASH}
          </span>
        </Tooltip>
      ),
    },
    {
      title: t('events.columns.openedAt'),
      dataIndex: 'openedAt',
      width: 166,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('events.columns.resolvedAt'),
      dataIndex: 'resolvedAt',
      width: 166,
      render: (value: string | undefined) => formatDateTime(value, locale, timeZone),
    },
  ];

  const header = (
    <NotificationTabHeader
      title={t('events.title')}
      description={t('events.description')}
      refreshing={issuesQuery.isFetching}
      onRefresh={() => void issuesQuery.refetch()}
    />
  );

  let body: ReactNode;
  if (issuesQuery.isLoading) {
    body = <Skeleton active paragraph={{ rows: 6 }} />;
  } else if (issuesQuery.isError && !issuesQuery.data) {
    body = (
      <Alert
        type="error"
        showIcon
        message={t('events.loadFailed')}
        description={errorText(issuesQuery.error)}
        action={
          <Button size="small" loading={issuesQuery.isFetching} onClick={() => void issuesQuery.refetch()}>
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  } else {
    const issues = issuesQuery.data?.issues ?? [];
    body = (
      <Flex vertical gap="small">
        {issuesQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('events.loadFailed')}
            description={errorText(issuesQuery.error)}
            action={
              <Button size="small" loading={issuesQuery.isFetching} onClick={() => void issuesQuery.refetch()}>
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        <section className="mh-dp-card">
          {issues.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Flex vertical gap={4} align="center">
                  <span>{t('events.emptyTitle')}</span>
                  <span className="mh-dp-secondary">{t('events.emptyDescription')}</span>
                </Flex>
              }
            />
          ) : (
            <Table<NotificationIssue>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={issues}
              loading={issuesQuery.isFetching && Boolean(issuesQuery.data)}
              scroll={{ x: 1760 }}
              pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
            />
          )}
        </section>
      </Flex>
    );
  }

  return (
    <Flex vertical gap="small">
      {header}
      {body}
    </Flex>
  );
}

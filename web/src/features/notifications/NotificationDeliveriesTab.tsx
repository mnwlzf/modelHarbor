// PROP-003 / DEC-056: notification deliveries. Failed and unknown results stay visually
// separate; only a definitive failure offers a manual retry. Unknown results are never
// replayed automatically and are never shown as success.

import type { ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Descriptions,
  Empty,
  Flex,
  Skeleton,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { NotificationDelivery } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime, formatNumber } from '@/lib/format';
import { useNotificationLabels } from './notification-labels';
import {
  isRetryableDelivery,
  NOTIFICATION_DELIVERIES_LIMIT,
} from './notifications-model';
import { NotificationTabHeader } from './NotificationTabHeader';

const DELIVERY_STATUS_COLORS: Record<string, string> = {
  pending: 'default',
  sent: 'success',
  failed: 'error',
  unknown: 'warning',
  cancelled: 'default',
};

const DELIVERY_KIND_COLORS: Record<string, string> = {
  low: 'warning',
  recovery: 'success',
};

export function NotificationDeliveriesTab() {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const labels = useNotificationLabels();

  const deliveriesQuery = useQuery({
    queryKey: ['notifications', 'deliveries', NOTIFICATION_DELIVERIES_LIMIT],
    queryFn: () => api.notificationDeliveries(NOTIFICATION_DELIVERIES_LIMIT),
  });

  const retryMutation = useMutation({
    mutationFn: (id: number) => api.retryNotification(id),
    onSuccess: (data) => {
      const status = data.notification.status;
      const tone: 'success' | 'warning' | 'error' | 'info' =
        status === 'sent'
          ? 'success'
          : status === 'unknown'
            ? 'warning'
            : status === 'failed'
              ? 'error'
              : 'info';
      void message.open({ type: tone, content: labels.retryResult(status) });
      void queryClient.invalidateQueries({ queryKey: ['notifications', 'deliveries'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications', 'overview'] });
    },
    onError: (error) => {
      modal.error({ title: t('deliveries.retryRequestFailed'), content: errorText(error) });
    },
  });

  const confirmRetry = (delivery: NotificationDelivery) => {
    modal.confirm({
      title: t('deliveries.retryConfirmTitle'),
      content: t('deliveries.retryConfirmContent'),
      okText: t('deliveries.retryConfirmOk'),
      cancelText: t('common:action.cancel'),
      onOk: () => retryMutation.mutate(delivery.id),
    });
  };

  const columns: TableColumnsType<NotificationDelivery> = [
    {
      title: t('deliveries.columns.time'),
      dataIndex: 'createdAt',
      width: 166,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('deliveries.columns.rule'),
      key: 'rule',
      width: 176,
      render: (_value, delivery) => (
        <Flex vertical gap={0}>
          <span className="mh-dp-wrap break-all">
            {t('deliveries.ruleLine', {
              name: delivery.ruleName || t('deliveries.ruleFallback', { id: delivery.ruleId }),
              version: delivery.ruleVersion,
            })}
          </span>
          <span className="mh-dp-secondary">#{delivery.ruleId}</span>
        </Flex>
      ),
    },
    {
      title: t('deliveries.columns.kind'),
      dataIndex: 'kind',
      width: 78,
      render: (value: string) => (
        <Tag color={DELIVERY_KIND_COLORS[value] ?? 'default'}>{labels.deliveryKind(value)}</Tag>
      ),
    },
    {
      title: t('deliveries.columns.cycle'),
      dataIndex: 'cycle',
      width: 92,
      render: (value: number) => labels.cycle(value),
    },
    {
      title: t('deliveries.columns.status'),
      dataIndex: 'status',
      width: 108,
      render: (value: string) => (
        <Tag color={DELIVERY_STATUS_COLORS[value] ?? 'default'}>{labels.deliveryStatus(value)}</Tag>
      ),
    },
    {
      title: t('deliveries.columns.recipient'),
      key: 'recipient',
      width: 230,
      render: (_value, delivery) => (
        <Flex vertical gap={2}>
          <span className="mh-dp-wrap break-all">
            {t('deliveries.recipientLine', {
              recipient:
                delivery.recipientName ||
                t('deliveries.recipientFallback', { id: delivery.recipientId }),
              target:
                delivery.targetName || t('deliveries.targetFallback', { id: delivery.targetId }),
            })}
          </span>
          <Flex wrap align="center" gap={4}>
            <Tag>{t('deliveries.channelQQ')}</Tag>
            <span className="mh-dp-secondary">#{delivery.targetId}</span>
          </Flex>
        </Flex>
      ),
    },
    {
      title: t('deliveries.columns.account'),
      key: 'account',
      width: 190,
      render: (_value, delivery) => (
        <Flex vertical gap={0}>
          <span className="mh-dp-wrap break-all">
            {t('deliveries.accountLine', {
              account: delivery.accountName || DASH,
              issue: delivery.issueId,
            })}
          </span>
          <span className="mh-dp-secondary">#{delivery.accountId}</span>
        </Flex>
      ),
    },
    {
      title: t('deliveries.columns.content'),
      dataIndex: 'content',
      width: 230,
      render: (value: string | undefined) =>
        value ? (
          <Tooltip title={value}>
            <span className="mh-dp-wrap inline-block max-w-52 truncate">{value}</span>
          </Tooltip>
        ) : (
          DASH
        ),
    },
    {
      title: t('deliveries.columns.error'),
      key: 'error',
      width: 200,
      render: (_value, delivery) => {
        if (!delivery.errorCode && !delivery.upstreamCode) return DASH;
        return (
          <Flex vertical gap={2}>
            {delivery.errorCode ? (
              <Tooltip title={delivery.errorCode}>
                <span className="mh-dp-wrap">{labels.code(delivery.errorCode)}</span>
              </Tooltip>
            ) : null}
            {delivery.upstreamCode ? (
              <Typography.Text code className="mh-dp-wrap">
                {delivery.upstreamCode}
              </Typography.Text>
            ) : null}
          </Flex>
        );
      },
    },
    {
      title: t('deliveries.columns.attempts'),
      dataIndex: 'attemptCount',
      width: 92,
      align: 'right',
      render: (value: number) => formatNumber(value, locale),
    },
    {
      title: t('deliveries.columns.actions'),
      key: 'actions',
      width: 190,
      render: (_value, delivery) => {
        if (isRetryableDelivery(delivery.status)) {
          return (
            <Button
              size="small"
              type="link"
              loading={retryMutation.isPending && retryMutation.variables === delivery.id}
              onClick={() => confirmRetry(delivery)}
            >
              {t('deliveries.retry')}
            </Button>
          );
        }
        const blocked = labels.retryBlocked(delivery.status);
        return (
          <Tooltip title={blocked ?? undefined}>
            <span className="mh-dp-secondary mh-dp-wrap inline-block max-w-44">
              {blocked ?? t('deliveries.noRetry')}
            </span>
          </Tooltip>
        );
      },
    },
  ];

  const header = (
    <NotificationTabHeader
      title={t('deliveries.title')}
      description={t('deliveries.description')}
      refreshing={deliveriesQuery.isFetching}
      onRefresh={() => void deliveriesQuery.refetch()}
    />
  );

  let body: ReactNode;
  if (deliveriesQuery.isLoading) {
    body = <Skeleton active paragraph={{ rows: 6 }} />;
  } else if (deliveriesQuery.isError && !deliveriesQuery.data) {
    body = (
      <Alert
        type="error"
        showIcon
        message={t('deliveries.loadFailed')}
        description={errorText(deliveriesQuery.error)}
        action={
          <Button
            size="small"
            loading={deliveriesQuery.isFetching}
            onClick={() => void deliveriesQuery.refetch()}
          >
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  } else {
    const deliveries = deliveriesQuery.data?.notifications ?? [];
    body = (
      <Flex vertical gap="small">
        {deliveriesQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('deliveries.loadFailed')}
            description={errorText(deliveriesQuery.error)}
            action={
              <Button
                size="small"
                loading={deliveriesQuery.isFetching}
                onClick={() => void deliveriesQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        <section className="mh-dp-card">
          {deliveries.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Flex vertical gap={4} align="center">
                  <span>{t('deliveries.emptyTitle')}</span>
                  <span className="mh-dp-secondary">{t('deliveries.emptyDescription')}</span>
                </Flex>
              }
            />
          ) : (
            <Table<NotificationDelivery>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={deliveries}
              loading={deliveriesQuery.isFetching && Boolean(deliveriesQuery.data)}
              scroll={{ x: 1820 }}
              pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
              expandable={{
                expandedRowRender: (delivery) => <DeliveryDetail delivery={delivery} />,
                rowExpandable: () => true,
              }}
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

function DeliveryDetail({ delivery }: { delivery: NotificationDelivery }) {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const labels = useNotificationLabels();

  const text = (value: string | undefined): ReactNode =>
    value ? <span className="mh-dp-wrap break-all">{value}</span> : DASH;

  return (
    <Flex vertical gap="small" className="mh-nt-delivery-detail">
      <div className="flex flex-col gap-1">
        <span className="mh-dp-secondary">{t('deliveries.contentTitle')}</span>
        <pre className="mh-nt-content">{delivery.content || DASH}</pre>
      </div>
      <Descriptions
        size="small"
        bordered
        column={{ xs: 1, sm: 2 }}
        items={[
          {
            key: 'sentAt',
            label: t('deliveries.sentAt'),
            children: formatDateTime(delivery.sentAt, locale, timeZone),
          },
          {
            key: 'lastAttemptAt',
            label: t('deliveries.lastAttemptAt'),
            children: formatDateTime(delivery.lastAttemptAt, locale, timeZone),
          },
          {
            key: 'messageId',
            label: t('deliveries.messageId'),
            children: text(delivery.messageId),
          },
          {
            key: 'reasonCode',
            label: t('deliveries.reasonCode'),
            children: delivery.reasonCode ? labels.reason(delivery.reasonCode) : DASH,
          },
          {
            key: 'errorCode',
            label: t('deliveries.errorCode'),
            children: delivery.errorCode ? labels.code(delivery.errorCode) : DASH,
          },
          {
            key: 'upstreamCode',
            label: t('deliveries.upstreamCode'),
            children: text(delivery.upstreamCode),
          },
        ]}
      />
    </Flex>
  );
}

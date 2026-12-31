// FR-QQ-005: delivery records distinguish sent, failed and unknown without hiding failures.
// Error copy comes from the stable code dictionary, never from the server message.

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
  Typography,
  type TableColumnsType,
} from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { QQBotDelivery } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { codeText, errorText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import { QQBOT_DELIVERIES_LIMIT } from './qqbot-model';
import { QqbotTabHeader } from './QqbotTabHeader';

const TARGET_TYPE_KEYS: Record<string, string> = {
  c2c: 'targets.type.c2c',
  group: 'targets.type.group',
};

const DELIVERY_STATUS_KEYS: Record<string, string> = {
  sent: 'deliveries.status.sent',
  failed: 'deliveries.status.failed',
  unknown: 'deliveries.status.unknown',
  pending: 'deliveries.status.pending',
};

const DELIVERY_STATUS_COLORS: Record<string, string> = {
  sent: 'success',
  failed: 'error',
  unknown: 'warning',
  pending: 'default',
};

export function QqbotDeliveriesTab() {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  const deliveriesQuery = useQuery({
    queryKey: ['qqbot', 'deliveries', QQBOT_DELIVERIES_LIMIT],
    queryFn: () => api.qqbotDeliveries(QQBOT_DELIVERIES_LIMIT),
  });

  const statusLabel = (status: string): string => {
    const key = DELIVERY_STATUS_KEYS[status];
    return key ? t(key) : status || DASH;
  };

  const columns: TableColumnsType<QQBotDelivery> = [
    {
      title: t('deliveries.columns.time'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('deliveries.columns.target'),
      key: 'target',
      width: 170,
      render: (_value, delivery) => {
        const label = delivery.targetName || t('deliveries.targetFallback', { id: delivery.targetId });
        return (
          <Tooltip title={delivery.openid || undefined}>
            <span className="mh-dp-wrap inline-block max-w-40 truncate">{label}</span>
          </Tooltip>
        );
      },
    },
    {
      title: t('deliveries.columns.type'),
      dataIndex: 'targetType',
      width: 78,
      render: (value: string) => (
        <Tag>{TARGET_TYPE_KEYS[value] ? t(TARGET_TYPE_KEYS[value]) : value || DASH}</Tag>
      ),
    },
    {
      title: t('deliveries.columns.content'),
      dataIndex: 'content',
      render: (value: string | undefined) =>
        value ? (
          <Tooltip title={value}>
            <span className="mh-dp-wrap inline-block max-w-80 truncate">{value}</span>
          </Tooltip>
        ) : (
          DASH
        ),
    },
    {
      title: t('deliveries.columns.status'),
      dataIndex: 'status',
      width: 112,
      render: (value: string) => (
        <Tag color={DELIVERY_STATUS_COLORS[value] ?? 'default'}>{statusLabel(value)}</Tag>
      ),
    },
    {
      title: t('deliveries.columns.error'),
      key: 'error',
      width: 220,
      render: (_value, delivery) => {
        if (!delivery.errorCode && !delivery.upstreamCode) return DASH;
        return (
          <Flex vertical gap={2}>
            {delivery.errorCode ? (
              <Tooltip title={delivery.errorCode}>
                <span className="mh-dp-wrap">{codeText(delivery.errorCode)}</span>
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
      title: t('deliveries.columns.messageId'),
      dataIndex: 'messageId',
      width: 190,
      render: (value: string | undefined) =>
        value ? (
          <Tooltip title={value}>
            <span className="mh-dp-wrap inline-block max-w-44 truncate">{value}</span>
          </Tooltip>
        ) : (
          DASH
        ),
    },
  ];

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
    const deliveries = deliveriesQuery.data?.deliveries ?? [];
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
            <Table<QQBotDelivery>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={deliveries}
              loading={deliveriesQuery.isFetching && Boolean(deliveriesQuery.data)}
              scroll={{ x: 1120 }}
              pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
            />
          )}
        </section>
      </Flex>
    );
  }

  return (
    <Flex vertical gap="small">
      <QqbotTabHeader
        title={t('deliveries.title')}
        description={t('deliveries.description')}
        refreshing={deliveriesQuery.isFetching}
        onRefresh={() => void deliveriesQuery.refetch()}
      />
      {body}
    </Flex>
  );
}

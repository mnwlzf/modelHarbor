// FR-QQ-006: inbound QQ events are admin-only and expire with the retention window.
// The list never carries payload; the detail modal fetches the full raw JSON.

import { useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Flex,
  Modal,
  Skeleton,
  Table,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { QQBotEvent } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import { QQBOT_EVENTS_LIMIT } from './qqbot-model';
import { QqbotTabHeader } from './QqbotTabHeader';

export function QqbotEventsTab() {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const [detailId, setDetailId] = useState<number | null>(null);

  const eventsQuery = useQuery({
    queryKey: ['qqbot', 'events', QQBOT_EVENTS_LIMIT],
    queryFn: () => api.qqbotEvents(QQBOT_EVENTS_LIMIT),
  });
  const detailQuery = useQuery({
    queryKey: ['qqbot', 'event', detailId],
    queryFn: () => api.qqbotEvent(detailId as number),
    enabled: detailId !== null,
    refetchOnWindowFocus: false,
  });

  const columns: TableColumnsType<QQBotEvent> = [
    {
      title: t('events.columns.receivedAt'),
      dataIndex: 'receivedAt',
      width: 170,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('events.columns.eventType'),
      dataIndex: 'eventType',
      width: 210,
      render: (value: string, event) => (
        <Button
          size="small"
          type="link"
          className="px-0"
          onClick={(click) => {
            click.stopPropagation();
            setDetailId(event.id);
          }}
        >
          {value || DASH}
        </Button>
      ),
    },
    {
      title: t('events.columns.participant'),
      key: 'participant',
      width: 230,
      render: (_value, event) => {
        const parts: ReactNode[] = [];
        if (event.userOpenid) {
          parts.push(
            <span key="user" className="mh-dp-wrap break-all">
              <span className="mh-dp-secondary">{t('events.sender')}: </span>
              {event.userOpenid}
            </span>,
          );
        }
        if (event.groupOpenid) {
          parts.push(
            <span key="group" className="mh-dp-wrap break-all">
              <span className="mh-dp-secondary">{t('events.group')}: </span>
              {event.groupOpenid}
            </span>,
          );
        }
        return parts.length > 0 ? (
          <Flex vertical gap={2}>
            {parts}
          </Flex>
        ) : (
          DASH
        );
      },
    },
    {
      title: t('events.columns.content'),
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
      title: t('events.columns.messageId'),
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

  const header = (
    <QqbotTabHeader
      title={t('events.title')}
      description={t('events.description')}
      refreshing={eventsQuery.isFetching}
      onRefresh={() => void eventsQuery.refetch()}
    />
  );

  let body: ReactNode;
  if (eventsQuery.isLoading) {
    body = <Skeleton active paragraph={{ rows: 6 }} />;
  } else if (eventsQuery.isError && !eventsQuery.data) {
    body = (
      <Alert
        type="error"
        showIcon
        message={t('events.loadFailed')}
        description={errorText(eventsQuery.error)}
        action={
          <Button
            size="small"
            loading={eventsQuery.isFetching}
            onClick={() => void eventsQuery.refetch()}
          >
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  } else {
    const events = eventsQuery.data?.events ?? [];
    body = (
      <Flex vertical gap="small">
        {eventsQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('events.loadFailed')}
            description={errorText(eventsQuery.error)}
            action={
              <Button
                size="small"
                loading={eventsQuery.isFetching}
                onClick={() => void eventsQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        <section className="mh-dp-card">
          {events.length === 0 ? (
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
            <Table<QQBotEvent>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={events}
              loading={eventsQuery.isFetching && Boolean(eventsQuery.data)}
              scroll={{ x: 980 }}
              pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
              onRow={(event) => ({
                onClick: () => setDetailId(event.id),
                style: { cursor: 'pointer' },
              })}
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
      {detailId !== null ? (
        <Modal
          open
          width={760}
          title={t('events.detailTitle')}
          onCancel={() => setDetailId(null)}
          footer={
            <Button onClick={() => setDetailId(null)}>{t('common:action.close')}</Button>
          }
          destroyOnHidden
        >
          {detailQuery.isLoading ? (
            <Skeleton active paragraph={{ rows: 6 }} />
          ) : detailQuery.isError ? (
            <Alert
              type="error"
              showIcon
              message={t('events.detailLoadFailed')}
              description={errorText(detailQuery.error)}
              action={
                <Button
                  size="small"
                  loading={detailQuery.isFetching}
                  onClick={() => void detailQuery.refetch()}
                >
                  {t('common:action.retry')}
                </Button>
              }
            />
          ) : detailQuery.data ? (
            <EventDetail event={detailQuery.data.event} />
          ) : (
            <Empty description={t('common:state.emptyTitle')} />
          )}
        </Modal>
      ) : null}
    </Flex>
  );
}

function EventDetail({ event }: { event: QQBotEvent }) {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const payload =
    event.payload === undefined ? t('events.noPayload') : JSON.stringify(event.payload, null, 2);

  const textValue = (value: string | undefined): ReactNode =>
    value ? <span className="mh-dp-wrap break-all">{value}</span> : DASH;

  return (
    <Flex vertical gap="small">
      <Descriptions
        size="small"
        bordered
        column={{ xs: 1, sm: 2 }}
        items={[
          { key: 'id', label: t('events.field.id'), children: String(event.id) },
          {
            key: 'eventId',
            label: t('events.field.eventId'),
            children: textValue(event.eventId),
          },
          {
            key: 'eventType',
            label: t('events.field.eventType'),
            children: textValue(event.eventType),
          },
          {
            key: 'messageId',
            label: t('events.field.messageId'),
            children: textValue(event.messageId),
          },
          {
            key: 'userOpenid',
            label: t('events.field.userOpenid'),
            children: textValue(event.userOpenid),
          },
          {
            key: 'groupOpenid',
            label: t('events.field.groupOpenid'),
            children: textValue(event.groupOpenid),
          },
          {
            key: 'occurredAt',
            label: t('events.field.occurredAt'),
            children: formatDateTime(event.occurredAt, locale, timeZone),
          },
          {
            key: 'receivedAt',
            label: t('events.field.receivedAt'),
            children: formatDateTime(event.receivedAt, locale, timeZone),
          },
          {
            key: 'content',
            label: t('events.field.content'),
            span: 2,
            children: textValue(event.content),
          },
        ]}
      />
      <div className="flex flex-col gap-1">
        <span className="mh-dp-secondary">{t('events.field.payload')}</span>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-separator bg-surface-secondary p-2 text-xs">
          {payload}
        </pre>
      </div>
    </Flex>
  );
}

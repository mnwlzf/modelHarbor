// FR-QQ-003~006: send targets (manual or event-registered), plus manual sends.

import { useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Skeleton,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd';
import { CopyOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type {
  QQBotDelivery,
  QQBotTarget,
  QQBotTargetInput,
  QQBotTargetPatch,
} from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { copyText } from '@/lib/clipboard';
import { codeText, errorText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import { QQBOT_MESSAGE_MAX } from './qqbot-model';
import { QqbotTabHeader } from './QqbotTabHeader';

const TARGET_TYPE_KEYS: Record<string, string> = {
  c2c: 'targets.type.c2c',
  group: 'targets.type.group',
};

const TARGET_SOURCE_KEYS: Record<string, string> = {
  manual: 'targets.source.manual',
  event: 'targets.source.event',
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

export function QqbotTargetsTab() {
  const { t, i18n } = useTranslation(['qqbot', 'common']);
  const { message, modal } = App.useApp();
  const { timeZone } = useRuntime();
  const queryClient = useQueryClient();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const [editor, setEditor] = useState<{ target: QQBotTarget | null } | null>(null);
  const [sendTarget, setSendTarget] = useState<QQBotTarget | null>(null);

  const targetsQuery = useQuery({
    queryKey: ['qqbot', 'targets'],
    queryFn: api.qqbotTargets,
  });
  const deleteTarget = useMutation({
    mutationFn: (id: number) => api.deleteQqbotTarget(id),
  });

  const copyOpenid = async (value: string) => {
    if (await copyText(value)) {
      void message.success(t('common:action.copied'));
    } else {
      void message.error(t('targets.copyFailed'));
    }
  };

  const remove = (target: QQBotTarget) => {
    const label = target.name || t('targets.nameFallback', { id: target.id });
    modal.confirm({
      title: t('targets.deleteTitle'),
      content: t('targets.deleteContent', { name: label }),
      okText: t('common:action.delete'),
      cancelText: t('common:action.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteTarget.mutateAsync(target.id);
          void message.success(t('targets.deleteSuccess'));
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['qqbot', 'targets'] }),
            queryClient.invalidateQueries({ queryKey: ['qqbot', 'overview'] }),
          ]);
        } catch (error) {
          void message.error(errorText(error));
          throw error;
        }
      },
    });
  };

  const columns: TableColumnsType<QQBotTarget> = [
    {
      title: t('targets.columns.type'),
      dataIndex: 'type',
      width: 78,
      render: (value: string) => (
        <Tag>{TARGET_TYPE_KEYS[value] ? t(TARGET_TYPE_KEYS[value]) : value || DASH}</Tag>
      ),
    },
    {
      title: t('targets.columns.name'),
      dataIndex: 'name',
      width: 160,
      render: (value: string) => (
        <Tooltip title={value || undefined}>
          <span className="mh-dp-wrap inline-block max-w-40 truncate">{value || DASH}</span>
        </Tooltip>
      ),
    },
    {
      title: t('targets.columns.openid'),
      dataIndex: 'openid',
      width: 250,
      render: (value: string) => (
        <Flex align="center" gap={4}>
          <Tooltip title={value || undefined}>
            <span className="mh-dp-wrap inline-block max-w-48 truncate">{value || DASH}</span>
          </Tooltip>
          {value ? (
            <Tooltip title={t('targets.copyOpenid')}>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                aria-label={t('targets.copyOpenid')}
                onClick={() => void copyOpenid(value)}
              />
            </Tooltip>
          ) : null}
        </Flex>
      ),
    },
    {
      title: t('targets.columns.enabled'),
      dataIndex: 'enabled',
      width: 84,
      render: (value: boolean) => (
        <Tag color={value ? 'success' : 'default'}>
          {t(value ? 'targets.enabled.yes' : 'targets.enabled.no')}
        </Tag>
      ),
    },
    {
      title: t('targets.columns.source'),
      dataIndex: 'source',
      width: 104,
      render: (value: string) => (
        <span>{TARGET_SOURCE_KEYS[value] ? t(TARGET_SOURCE_KEYS[value]) : value || DASH}</span>
      ),
    },
    {
      title: t('targets.columns.lastEventAt'),
      dataIndex: 'lastEventAt',
      width: 170,
      render: (value: string | undefined) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('targets.columns.actions'),
      key: 'actions',
      width: 210,
      render: (_value, target) => (
        <Flex wrap gap={2}>
          <Button size="small" type="link" onClick={() => setSendTarget(target)}>
            {t('targets.send')}
          </Button>
          <Button size="small" type="link" onClick={() => setEditor({ target })}>
            {t('common:action.edit')}
          </Button>
          <Button
            size="small"
            type="link"
            danger
            loading={deleteTarget.isPending && deleteTarget.variables === target.id}
            onClick={() => remove(target)}
          >
            {t('common:action.delete')}
          </Button>
        </Flex>
      ),
    },
  ];

  const header = (
    <QqbotTabHeader
      title={t('targets.title')}
      description={t('targets.description')}
      refreshing={targetsQuery.isFetching}
      onRefresh={() => void targetsQuery.refetch()}
      extra={
        <Button
          type="primary"
          size="small"
          icon={<PlusOutlined />}
          onClick={() => setEditor({ target: null })}
        >
          {t('targets.add')}
        </Button>
      }
    />
  );

  let body: ReactNode;
  if (targetsQuery.isLoading) {
    body = <Skeleton active paragraph={{ rows: 6 }} />;
  } else if (targetsQuery.isError && !targetsQuery.data) {
    body = (
      <Alert
        type="error"
        showIcon
        message={t('targets.loadFailed')}
        description={errorText(targetsQuery.error)}
        action={
          <Button
            size="small"
            loading={targetsQuery.isFetching}
            onClick={() => void targetsQuery.refetch()}
          >
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  } else {
    const targets = targetsQuery.data?.targets ?? [];
    body = (
      <Flex vertical gap="small">
        {targetsQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('targets.loadFailed')}
            description={errorText(targetsQuery.error)}
            action={
              <Button
                size="small"
                loading={targetsQuery.isFetching}
                onClick={() => void targetsQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        <section className="mh-dp-card">
          {targets.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Flex vertical gap={4} align="center">
                  <span>{t('targets.emptyTitle')}</span>
                  <span className="mh-dp-secondary">{t('targets.emptyDescription')}</span>
                </Flex>
              }
            />
          ) : (
            <Table<QQBotTarget>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={targets}
              loading={targetsQuery.isFetching && Boolean(targetsQuery.data)}
              scroll={{ x: 1080 }}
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
      {editor ? <TargetEditorModal target={editor.target} onClose={() => setEditor(null)} /> : null}
      {sendTarget ? (
        <SendMessageModal target={sendTarget} onClose={() => setSendTarget(null)} />
      ) : null}
    </Flex>
  );
}

interface TargetFormValues {
  type: 'c2c' | 'group';
  openid: string;
  name?: string;
  enabled: boolean;
}

function invalidateTargets(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: ['qqbot', 'targets'] });
  void queryClient.invalidateQueries({ queryKey: ['qqbot', 'overview'] });
}

function TargetEditorModal({ target, onClose }: { target: QQBotTarget | null; onClose: () => void }) {
  const { t } = useTranslation(['qqbot', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<TargetFormValues>();
  const [submitError, setSubmitError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: (input: QQBotTargetInput) => api.createQqbotTarget(input),
    onSuccess: () => {
      void message.success(t('targets.createSuccess'));
      invalidateTargets(queryClient);
      onClose();
    },
    onError: (error) => {
      setSubmitError(errorText(error));
    },
  });
  const updateMutation = useMutation({
    mutationFn: (variables: { id: number; input: QQBotTargetPatch }) =>
      api.updateQqbotTarget(variables.id, variables.input),
    onSuccess: () => {
      void message.success(t('targets.saveSuccess'));
      invalidateTargets(queryClient);
      onClose();
    },
    onError: (error) => {
      setSubmitError(errorText(error));
    },
  });
  const pending = createMutation.isPending || updateMutation.isPending;

  const submit = (values: TargetFormValues) => {
    setSubmitError(null);
    const name = (values.name ?? '').trim();
    if (target) {
      updateMutation.mutate({
        id: target.id,
        input: { name, enabled: values.enabled },
      });
    } else {
      createMutation.mutate({
        type: values.type,
        openid: values.openid.trim(),
        name: name || undefined,
        enabled: values.enabled,
      });
    }
  };

  return (
    <Modal
      open
      title={target ? t('targets.editTitle') : t('targets.createTitle')}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText={target ? t('common:action.save') : t('targets.createSubmit')}
      cancelText={t('common:action.cancel')}
      confirmLoading={pending}
      maskClosable={false}
      destroyOnHidden
    >
      <Form<TargetFormValues>
        form={form}
        layout="vertical"
        onFinish={submit}
        disabled={pending}
        initialValues={
          target
            ? { type: target.type, openid: target.openid, name: target.name, enabled: target.enabled }
            : { type: 'c2c', openid: '', name: '', enabled: true }
        }
      >
        {target ? (
          <>
            <Form.Item label={t('targets.fieldType')}>
              <span>
                {TARGET_TYPE_KEYS[target.type] ? t(TARGET_TYPE_KEYS[target.type]) : target.type}
              </span>
            </Form.Item>
            <Form.Item label={t('targets.fieldOpenid')}>
              <span className="mh-dp-wrap break-all">{target.openid || DASH}</span>
            </Form.Item>
          </>
        ) : (
          <>
            <Form.Item
              name="type"
              label={t('targets.fieldType')}
              rules={[{ required: true, message: t('common:validation.required') }]}
            >
              <Select
                options={[
                  { value: 'c2c', label: t('targets.type.c2c') },
                  { value: 'group', label: t('targets.type.group') },
                ]}
              />
            </Form.Item>
            <Form.Item
              name="openid"
              label={t('targets.fieldOpenid')}
              rules={[{ required: true, whitespace: true, message: t('targets.targetRequired') }]}
            >
              <Input placeholder={t('targets.openidPlaceholder')} autoComplete="off" />
            </Form.Item>
          </>
        )}
        <Form.Item name="name" label={t('targets.fieldName')}>
          <Input placeholder={t('targets.namePlaceholder')} autoComplete="off" />
        </Form.Item>
        <Form.Item name="enabled" label={t('targets.fieldEnabled')} valuePropName="checked">
          <Switch />
        </Form.Item>
        {submitError ? (
          <Alert type="error" showIcon message={t('targets.submitFailed')} description={submitError} />
        ) : null}
      </Form>
    </Modal>
  );
}

function SendMessageModal({ target, onClose }: { target: QQBotTarget; onClose: () => void }) {
  const { t } = useTranslation(['qqbot', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ content: string }>();
  const content = Form.useWatch('content', form) ?? '';
  const [result, setResult] = useState<QQBotDelivery | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const remaining = Math.max(0, QQBOT_MESSAGE_MAX - content.length);

  const targetLabel = target.name || t('targets.nameFallback', { id: target.id });
  const targetType = TARGET_TYPE_KEYS[target.type] ? t(TARGET_TYPE_KEYS[target.type]) : target.type;

  const send = useMutation({
    mutationFn: (text: string) => api.sendQqbotMessage({ targetId: target.id, content: text }),
    onSuccess: (data) => {
      setResult(data.delivery);
      if (data.delivery.status === 'sent') {
        void message.success(t('targets.sendSent'));
      }
      void queryClient.invalidateQueries({ queryKey: ['qqbot', 'deliveries'] });
      void queryClient.invalidateQueries({ queryKey: ['qqbot', 'overview'] });
    },
    onError: (error) => {
      setRequestError(errorText(error));
      void message.error(errorText(error));
    },
  });

  const submit = (values: { content: string }) => {
    setResult(null);
    setRequestError(null);
    send.mutate(values.content);
  };

  const statusLabel = (status: string): string => {
    const key = DELIVERY_STATUS_KEYS[status];
    return key ? t(key) : status || DASH;
  };

  return (
    <Modal
      open
      title={t('targets.sendTitle')}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText={t('targets.sendSubmit')}
      cancelText={t('common:action.close')}
      confirmLoading={send.isPending}
      maskClosable={false}
      destroyOnHidden
    >
      <Flex vertical gap="small">
        <p className="mh-dp-secondary">
          {t('targets.sendTo', { type: targetType, target: targetLabel })}
        </p>
        <Form<{ content: string }>
          form={form}
          layout="vertical"
          onFinish={submit}
          disabled={send.isPending}
          initialValues={{ content: '' }}
        >
          <Form.Item
            name="content"
            label={t('targets.sendContent')}
            extra={`${t('targets.sendFormatHint')} · ${t('targets.sendRemaining', { remaining, max: QQBOT_MESSAGE_MAX })}`}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t('targets.sendRequired'),
              },
            ]}
          >
            <Input.TextArea
              maxLength={QQBOT_MESSAGE_MAX}
              showCount
              autoSize={{ minRows: 4, maxRows: 10 }}
              placeholder={t('targets.sendPlaceholder')}
            />
          </Form.Item>
        </Form>
        {requestError ? (
          <Alert
            type="error"
            showIcon
            message={t('targets.sendRequestFailed')}
            description={requestError}
          />
        ) : null}
        {result ? (
          <Alert
            type={
              result.status === 'sent'
                ? 'success'
                : result.status === 'unknown'
                  ? 'warning'
                  : 'error'
            }
            showIcon
            message={
              <Flex wrap align="center" gap="small">
                <span>{t('targets.sendResult')}</span>
                <Tag color={DELIVERY_STATUS_COLORS[result.status] ?? 'default'}>
                  {statusLabel(result.status)}
                </Tag>
              </Flex>
            }
            description={
              <Flex vertical gap={4}>
                {result.status === 'failed' ? <span>{t('targets.sendFailedHint')}</span> : null}
                {result.status === 'unknown' ? <span>{t('targets.sendUnknownHint')}</span> : null}
                {result.errorCode ? (
                  <span>
                    {t('targets.sendErrorCode')}: {codeText(result.errorCode)}
                  </span>
                ) : null}
                {result.upstreamCode ? (
                  <span>
                    {t('targets.sendUpstreamCode')}:{' '}
                    <Typography.Text code>{result.upstreamCode}</Typography.Text>
                  </span>
                ) : null}
              </Flex>
            }
          />
        ) : null}
      </Flex>
    </Modal>
  );
}

// PROP-003 / DEC-056: notification recipients. A recipient owns at most one QQ channel,
// bound to an existing QQ bot target. Test sends distinguish failure and unknown results;
// only an explicit accepted result is shown as success.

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
  type TableColumnsType,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type {
  NotificationRecipient,
  NotificationRecipientInput,
  NotificationRecipientPatch,
  NotificationTestResult,
} from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import { useNotificationLabels } from './notification-labels';
import {
  buildRecipientCreateInput,
  buildRecipientPatch,
  DEFAULT_NOTIFICATION_RECIPIENT_DRAFT,
  recipientToDraft,
  testResultOutcome,
  type NotificationRecipientDraft,
} from './notifications-model';
import { NotificationTabHeader } from './NotificationTabHeader';

const RECIPIENTS_QUERY_KEY = ['notifications', 'recipients'] as const;

function invalidateRecipientScopes(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: RECIPIENTS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: ['notifications', 'overview'] });
  void queryClient.invalidateQueries({ queryKey: ['notifications', 'rules'] });
}

export function NotificationRecipientsTab() {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const labels = useNotificationLabels();
  const [editor, setEditor] = useState<{ recipient: NotificationRecipient | null } | null>(null);
  const [testResult, setTestResult] = useState<{
    recipient: NotificationRecipient;
    result: NotificationTestResult;
  } | null>(null);
  const [testError, setTestError] = useState<{ recipient: NotificationRecipient; error: unknown } | null>(
    null,
  );

  const recipientsQuery = useQuery({
    queryKey: RECIPIENTS_QUERY_KEY,
    queryFn: api.notificationRecipients,
  });

  const toggleMutation = useMutation({
    mutationFn: (variables: { recipient: NotificationRecipient; enabled: boolean }) =>
      api.updateNotificationRecipient(variables.recipient.id, { enabled: variables.enabled }),
    onSuccess: (_data, variables) => {
      void message.success(
        t(variables.enabled ? 'recipients.toggleSuccess' : 'recipients.toggleDisabled'),
      );
      invalidateRecipientScopes(queryClient);
    },
    onError: (error) => {
      modal.error({ title: t('recipients.toggleFailed'), content: errorText(error) });
    },
  });

  const testMutation = useMutation({
    mutationFn: (recipient: NotificationRecipient) => api.testNotificationRecipient(recipient.id),
    onSuccess: (result, recipient) => {
      setTestError(null);
      setTestResult({ recipient, result });
      const outcome = testResultOutcome(result);
      if (outcome === 'success') {
        void message.success(t('recipients.testSuccess'));
      } else if (outcome === 'unknown') {
        void message.warning(t('recipients.testUnknown'));
      } else {
        void message.error(t('recipients.testFailed'));
      }
      void queryClient.invalidateQueries({ queryKey: ['notifications', 'deliveries'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications', 'overview'] });
    },
    onError: (error, recipient) => {
      setTestResult(null);
      setTestError({ recipient, error });
      void message.error(t('recipients.testRequestFailed'));
    },
  });

  const columns: TableColumnsType<NotificationRecipient> = [
    {
      title: t('recipients.columns.name'),
      dataIndex: 'name',
      width: 160,
      render: (value: string) => (
        <Tooltip title={value || undefined}>
          <span className="mh-dp-wrap inline-block max-w-36 truncate">{value || DASH}</span>
        </Tooltip>
      ),
    },
    {
      title: t('recipients.columns.notes'),
      dataIndex: 'notes',
      width: 200,
      render: (value: string | undefined) =>
        value ? (
          <Tooltip title={value}>
            <span className="mh-dp-wrap inline-block max-w-44 truncate">{value}</span>
          </Tooltip>
        ) : (
          DASH
        ),
    },
    {
      title: t('recipients.columns.enabled'),
      dataIndex: 'enabled',
      width: 112,
      render: (value: boolean, recipient) => (
        <Flex align="center" gap={6}>
          <Switch
            size="small"
            checked={value}
            loading={
              toggleMutation.isPending && toggleMutation.variables?.recipient.id === recipient.id
            }
            onChange={(checked) => toggleMutation.mutate({ recipient, enabled: checked })}
            aria-label={t('recipients.columns.enabled')}
          />
          <span>{labels.enabledTag(value)}</span>
        </Flex>
      ),
    },
    {
      title: t('recipients.columns.bindings'),
      key: 'bindings',
      width: 250,
      render: (_value, recipient) => {
        const bindings = recipient.bindings ?? [];
        if (bindings.length === 0) {
          return <span className="mh-dp-secondary">{t('recipients.noBinding')}</span>;
        }
        return (
          <Flex vertical gap={2}>
            {bindings.map((binding) => (
              <Flex key={binding.id} wrap align="center" gap={4}>
                <Tag color={binding.enabled && binding.targetEnabled ? 'success' : 'default'}>
                  {t('deliveries.channelQQ')}
                </Tag>
                <span className="mh-dp-wrap">
                  {binding.targetName ||
                    t('recipients.qqTargetFallback', { id: binding.targetId })}
                </span>
                {!binding.enabled ? <Tag>{t('recipients.bindingDisabled')}</Tag> : null}
                {binding.enabled && !binding.targetEnabled ? (
                  <Tag color="warning">{t('recipients.targetDisabled')}</Tag>
                ) : null}
              </Flex>
            ))}
          </Flex>
        );
      },
    },
    {
      title: t('recipients.columns.updatedAt'),
      dataIndex: 'updatedAt',
      width: 166,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('recipients.columns.actions'),
      key: 'actions',
      width: 190,
      render: (_value, recipient) => {
        const hasBinding = (recipient.bindings ?? []).length > 0;
        const testing = testMutation.isPending && testMutation.variables?.id === recipient.id;
        return (
          <Flex wrap gap={2}>
            <Tooltip title={hasBinding ? undefined : t('recipients.testNoBinding')}>
              <span>
                <Button
                  size="small"
                  type="link"
                  disabled={!hasBinding}
                  loading={testing}
                  onClick={() => testMutation.mutate(recipient)}
                >
                  {testing ? t('recipients.testPending') : t('recipients.test')}
                </Button>
              </span>
            </Tooltip>
            <Button size="small" type="link" onClick={() => setEditor({ recipient })}>
              {t('common:action.edit')}
            </Button>
          </Flex>
        );
      },
    },
  ];

  const header = (
    <NotificationTabHeader
      title={t('recipients.title')}
      description={t('recipients.description')}
      refreshing={recipientsQuery.isFetching}
      onRefresh={() => void recipientsQuery.refetch()}
      extra={
        <Button
          type="primary"
          size="small"
          icon={<PlusOutlined />}
          onClick={() => setEditor({ recipient: null })}
        >
          {t('recipients.add')}
        </Button>
      }
    />
  );

  const outcome = testResult ? testResultOutcome(testResult.result) : null;
  const testAlert: ReactNode = testResult && outcome ? (
    <Alert
      type={outcome === 'success' ? 'success' : outcome === 'unknown' ? 'warning' : 'error'}
      showIcon
      closable
      onClose={() => setTestResult(null)}
      message={
        <Flex wrap align="center" gap="small">
          <span>{t('recipients.testResultTitle', { name: testResult.recipient.name })}</span>
          <Tag color={outcome === 'success' ? 'success' : outcome === 'unknown' ? 'warning' : 'error'}>
            {labels.testOutcome(outcome)}
          </Tag>
        </Flex>
      }
      description={
        <Flex vertical gap={4}>
          {outcome === 'failed' ? <span>{t('recipients.testFailedHint')}</span> : null}
          {outcome === 'unknown' ? <span>{t('recipients.testUnknownHint')}</span> : null}
          {testResult.result.errorCode ? (
            <span>
              {t('recipients.testErrorCode')}: {labels.code(testResult.result.errorCode)}
            </span>
          ) : null}
        </Flex>
      }
    />
  ) : null;

  const testRequestError: ReactNode = testError ? (
    <Alert
      type="error"
      showIcon
      closable
      onClose={() => setTestError(null)}
      message={t('recipients.testResultTitle', { name: testError.recipient.name })}
      description={
        <Flex vertical gap={4}>
          <span>{t('recipients.testRequestFailed')}</span>
          <span>{errorText(testError.error)}</span>
        </Flex>
      }
    />
  ) : null;

  let body: ReactNode;
  if (recipientsQuery.isLoading) {
    body = <Skeleton active paragraph={{ rows: 6 }} />;
  } else if (recipientsQuery.isError && !recipientsQuery.data) {
    body = (
      <Alert
        type="error"
        showIcon
        message={t('recipients.loadFailed')}
        description={errorText(recipientsQuery.error)}
        action={
          <Button
            size="small"
            loading={recipientsQuery.isFetching}
            onClick={() => void recipientsQuery.refetch()}
          >
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  } else {
    const recipients = recipientsQuery.data?.recipients ?? [];
    body = (
      <Flex vertical gap="small">
        {recipientsQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('recipients.loadFailed')}
            description={errorText(recipientsQuery.error)}
            action={
              <Button
                size="small"
                loading={recipientsQuery.isFetching}
                onClick={() => void recipientsQuery.refetch()}
              >
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        {testAlert}
        {testRequestError}
        <section className="mh-dp-card">
          {recipients.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Flex vertical gap={4} align="center">
                  <span>{t('recipients.emptyTitle')}</span>
                  <span className="mh-dp-secondary">{t('recipients.emptyDescription')}</span>
                </Flex>
              }
            />
          ) : (
            <Table<NotificationRecipient>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={recipients}
              loading={recipientsQuery.isFetching && Boolean(recipientsQuery.data)}
              scroll={{ x: 1160 }}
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
      {editor ? (
        <RecipientEditorModal
          key={editor.recipient ? `recipient-${editor.recipient.id}` : 'recipient-new'}
          recipient={editor.recipient}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </Flex>
  );
}

function RecipientEditorModal({
  recipient,
  onClose,
}: {
  recipient: NotificationRecipient | null;
  onClose: () => void;
}) {
  const { t } = useTranslation(['notifications', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<NotificationRecipientDraft>();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const initialDraft = recipient
    ? recipientToDraft(recipient)
    : { ...DEFAULT_NOTIFICATION_RECIPIENT_DRAFT };

  const targetsQuery = useQuery({
    queryKey: ['qqbot', 'targets'],
    queryFn: api.qqbotTargets,
  });

  const createMutation = useMutation({
    mutationFn: (input: NotificationRecipientInput) => api.createNotificationRecipient(input),
    onSuccess: () => {
      void message.success(t('recipients.createSuccess'));
      invalidateRecipientScopes(queryClient);
      onClose();
    },
    onError: (error) => setSubmitError(errorText(error)),
  });
  const updateMutation = useMutation({
    mutationFn: (variables: { id: number; input: NotificationRecipientPatch }) =>
      api.updateNotificationRecipient(variables.id, variables.input),
    onSuccess: () => {
      void message.success(t('recipients.saveSuccess'));
      invalidateRecipientScopes(queryClient);
      onClose();
    },
    onError: (error) => setSubmitError(errorText(error)),
  });
  const pending = createMutation.isPending || updateMutation.isPending;

  const targetOptions = (() => {
    const options = (targetsQuery.data?.targets ?? [])
      .filter((target) => target.type === 'c2c')
      .map((target) => {
        const name = target.name || t('recipients.qqTargetFallback', { id: target.id });
        return {
          value: target.id,
          label: target.enabled ? name : t('recipients.qqTargetDisabledOption', { name }),
          disabled: !target.enabled,
        };
      });
    const current = recipient?.bindings.find((binding) => binding.channel === 'qq');
    if (current && !options.some((option) => option.value === current.targetId)) {
      options.push({
        value: current.targetId,
        label:
          current.targetName || t('recipients.qqTargetFallback', { id: current.targetId }),
        disabled: !current.targetEnabled,
      });
    }
    return options;
  })();

  const submit = (values: NotificationRecipientDraft) => {
    setSubmitError(null);
    const draft = { ...initialDraft, ...values };
    if (recipient) {
      updateMutation.mutate({ id: recipient.id, input: buildRecipientPatch(draft, recipient) });
    } else {
      createMutation.mutate(buildRecipientCreateInput(draft));
    }
  };

  return (
    <Modal
      open
      width={560}
      title={recipient ? t('recipients.editTitle') : t('recipients.createTitle')}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText={recipient ? t('common:action.save') : t('recipients.create')}
      cancelText={t('common:action.cancel')}
      confirmLoading={pending}
      maskClosable={false}
      destroyOnHidden
    >
      <Form<NotificationRecipientDraft>
        form={form}
        layout="vertical"
        initialValues={initialDraft}
        onFinish={submit}
        disabled={pending}
        scrollToFirstError
      >
        <Form.Item
          name="name"
          label={t('recipients.fieldName')}
          rules={[{ required: true, whitespace: true, message: t('recipients.nameRequired') }]}
        >
          <Input
            placeholder={t('recipients.namePlaceholder')}
            autoComplete="off"
            maxLength={120}
          />
        </Form.Item>
        <Form.Item name="notes" label={t('recipients.fieldNotes')}>
          <Input.TextArea
            placeholder={t('recipients.notesPlaceholder')}
            autoSize={{ minRows: 2, maxRows: 5 }}
            maxLength={1000}
          />
        </Form.Item>
        <Form.Item
          name="enabled"
          label={t('recipients.fieldEnabled')}
          valuePropName="checked"
          extra={t('recipients.enabledHelp')}
        >
          <Switch />
        </Form.Item>
        <Form.Item
          name="qqTargetId"
          label={t('recipients.fieldQqTarget')}
          extra={t('recipients.qqTargetHelp')}
        >
          <Select
            allowClear
            loading={targetsQuery.isLoading}
            options={targetOptions}
            placeholder={t('recipients.qqTargetPlaceholder')}
            notFoundContent={t('recipients.qqTargetNone')}
          />
        </Form.Item>
        {targetsQuery.isError ? (
          <Alert
            className="mh-nt-form-alert"
            type="warning"
            showIcon
            message={t('recipients.qqTargetsFailed')}
          />
        ) : null}
        {submitError ? (
          <Alert
            className="mh-nt-form-alert"
            type="error"
            showIcon
            message={t('recipients.submitFailed')}
            description={submitError}
          />
        ) : null}
      </Form>
    </Modal>
  );
}

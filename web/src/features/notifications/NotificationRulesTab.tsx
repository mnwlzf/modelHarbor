// PROP-003 / DEC-056: notification rules list and editor.
// Threshold fields stay plain text (decimal strings) and are never parsed through Number.
// The editor previews the draft through the read-only preview endpoint as the form changes.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Col,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  Skeleton,
  Switch,
  Table,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type {
  NotificationPreviewItem,
  NotificationRule,
  NotificationRuleInput,
} from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { DASH, formatDateTime, formatDecimal, formatNumber, formatUsd } from '@/lib/format';
import { useNotificationLabels } from './notification-labels';
import {
  buildRuleInput,
  compareDecimalStrings,
  DEFAULT_NOTIFICATION_RULE_DRAFT,
  isDecimalAmountString,
  isRepeatIntervalMinutesValid,
  isSnapshotAgeMinutesValid,
  minutesToSeconds,
  NOTIFICATION_DEFAULT_REPEAT_MINUTES,
  NOTIFICATION_DEFAULT_SNAPSHOT_AGE_MINUTES,
  previewBalanceText,
  ruleToDraft,
  secondsToMinutes,
  validateRuleDraft,
  type NotificationRuleDraft,
} from './notifications-model';
import { NotificationTabHeader } from './NotificationTabHeader';

const RULES_QUERY_KEY = ['notifications', 'rules'] as const;
const RECIPIENTS_QUERY_KEY = ['notifications', 'recipients'] as const;

function invalidateRuleScopes(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: ['notifications', 'overview'] });
  void queryClient.invalidateQueries({ queryKey: ['notifications', 'events'] });
  void queryClient.invalidateQueries({ queryKey: ['notifications', 'deliveries'] });
}

function minutesText(seconds: number, fallback: number, locale: string): string {
  const minutes = secondsToMinutes(seconds, fallback);
  return formatDecimal(String(minutes), locale, { minFractionDigits: 0 });
}

export function NotificationRulesTab() {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const labels = useNotificationLabels();
  const [editor, setEditor] = useState<{ rule: NotificationRule | null } | null>(null);

  const rulesQuery = useQuery({
    queryKey: RULES_QUERY_KEY,
    queryFn: api.notificationRules,
  });
  const recipientsQuery = useQuery({
    queryKey: RECIPIENTS_QUERY_KEY,
    queryFn: api.notificationRecipients,
  });

  const recipientNames = (ids: number[]): string[] => {
    const list = recipientsQuery.data?.recipients ?? [];
    return ids.map((id) => list.find((item) => item.id === id)?.name ?? t('rules.recipientFallback', { id }));
  };

  const columns: TableColumnsType<NotificationRule> = [
    {
      title: t('rules.columns.name'),
      dataIndex: 'name',
      width: 180,
      render: (value: string) => (
        <Tooltip title={value || undefined}>
          <span className="mh-dp-wrap inline-block max-w-44 truncate">{value || DASH}</span>
        </Tooltip>
      ),
    },
    {
      title: t('rules.columns.kind'),
      dataIndex: 'kind',
      width: 132,
      render: (value: string) => (
        <Tag>{value === 'model.balance_low' ? t('rules.kind.balanceLow') : value || DASH}</Tag>
      ),
    },
    {
      title: t('rules.columns.enabled'),
      dataIndex: 'enabled',
      width: 78,
      render: (value: boolean) => (
        <Tag color={value ? 'success' : 'default'}>{labels.enabledTag(value)}</Tag>
      ),
    },
    {
      title: t('rules.columns.thresholds'),
      key: 'thresholds',
      width: 190,
      render: (_value, rule) => (
        <Tooltip title={`${rule.thresholdUsd} / ${rule.recoveryThresholdUsd}`}>
          <Flex vertical gap={2}>
            <span>{t('rules.thresholdLow', { value: formatUsd(rule.thresholdUsd, locale) })}</span>
            <span className="mh-dp-secondary">
              {t('rules.thresholdRecovery', { value: formatUsd(rule.recoveryThresholdUsd, locale) })}
            </span>
          </Flex>
        </Tooltip>
      ),
    },
    {
      title: t('rules.columns.snapshotAge'),
      dataIndex: 'maxSnapshotAgeSeconds',
      width: 112,
      render: (value: number) => (
        <span>
          {t('rules.snapshotAgeValue', {
            minutes: minutesText(value, NOTIFICATION_DEFAULT_SNAPSHOT_AGE_MINUTES, locale),
          })}
        </span>
      ),
    },
    {
      title: t('rules.columns.models'),
      dataIndex: 'modelNames',
      width: 200,
      render: (value: string[]) => {
        const names = value ?? [];
        if (names.length === 0) return <Tag>{t('rules.allModels')}</Tag>;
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
      title: t('rules.columns.recipients'),
      dataIndex: 'recipientIds',
      width: 180,
      render: (value: number[]) => {
        const names = recipientNames(value ?? []);
        if (names.length === 0) return <span className="mh-dp-secondary">{t('rules.noRecipients')}</span>;
        return (
          <Tooltip title={names.join(', ')}>
            <span className="mh-dp-wrap inline-block max-w-40 truncate">{names.join(', ')}</span>
          </Tooltip>
        );
      },
    },
    {
      title: t('rules.columns.policy'),
      key: 'policy',
      width: 210,
      render: (_value, rule) => {
        const lines: string[] = [
          t(rule.initialEnabled ? 'rules.policyInitialOn' : 'rules.policyInitialOff'),
          rule.repeatMode === 'fixed'
            ? t('rules.policyRepeatFixed', {
                minutes: minutesText(rule.repeatIntervalSeconds, NOTIFICATION_DEFAULT_REPEAT_MINUTES, locale),
              })
            : t('rules.policyRepeatNever'),
          t(rule.recoveryInitialEnabled ? 'rules.policyRecoveryOn' : 'rules.policyRecoveryOff'),
        ];
        if (rule.recoveryInitialEnabled && rule.recoveryRepeatMode === 'fixed') {
          lines.push(
            t('rules.policyRecoveryRepeat', {
              minutes: minutesText(
                rule.recoveryRepeatIntervalSeconds,
                NOTIFICATION_DEFAULT_REPEAT_MINUTES,
                locale,
              ),
            }),
          );
        }
        return (
          <Flex vertical gap={2}>
            {lines.map((line, index) => (
              <span key={`${index}-${line}`} className={index === 0 ? undefined : 'mh-dp-secondary'}>
                {line}
              </span>
            ))}
          </Flex>
        );
      },
    },
    {
      title: t('rules.columns.version'),
      dataIndex: 'currentVersion',
      width: 72,
      render: (value: number) => t('rules.versionValue', { version: formatNumber(value, locale) }),
    },
    {
      title: t('rules.columns.updatedAt'),
      dataIndex: 'updatedAt',
      width: 166,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('rules.columns.actions'),
      key: 'actions',
      width: 82,
      render: (_value, rule) => (
        <Button size="small" type="link" onClick={() => setEditor({ rule })}>
          {t('common:action.edit')}
        </Button>
      ),
    },
  ];

  const header = (
    <NotificationTabHeader
      title={t('rules.title')}
      description={t('rules.description')}
      refreshing={rulesQuery.isFetching}
      onRefresh={() => void rulesQuery.refetch()}
      extra={
        <Button
          type="primary"
          size="small"
          icon={<PlusOutlined />}
          onClick={() => setEditor({ rule: null })}
        >
          {t('rules.add')}
        </Button>
      }
    />
  );

  let body: ReactNode;
  if (rulesQuery.isLoading) {
    body = <Skeleton active paragraph={{ rows: 6 }} />;
  } else if (rulesQuery.isError && !rulesQuery.data) {
    body = (
      <Alert
        type="error"
        showIcon
        message={t('rules.loadFailed')}
        description={errorText(rulesQuery.error)}
        action={
          <Button size="small" loading={rulesQuery.isFetching} onClick={() => void rulesQuery.refetch()}>
            {t('common:action.retry')}
          </Button>
        }
      />
    );
  } else {
    const rules = rulesQuery.data?.rules ?? [];
    body = (
      <Flex vertical gap="small">
        {rulesQuery.isError ? (
          <Alert
            type="warning"
            showIcon
            message={t('rules.loadFailed')}
            description={errorText(rulesQuery.error)}
            action={
              <Button size="small" loading={rulesQuery.isFetching} onClick={() => void rulesQuery.refetch()}>
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        {recipientsQuery.isError ? (
          <Alert type="warning" showIcon message={t('rules.loadRecipientsFailed')} />
        ) : null}
        <section className="mh-dp-card">
          {rules.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Flex vertical gap={4} align="center">
                  <span>{t('rules.emptyTitle')}</span>
                  <span className="mh-dp-secondary">{t('rules.emptyDescription')}</span>
                </Flex>
              }
            />
          ) : (
            <Table<NotificationRule>
              rowKey="id"
              size="small"
              columns={columns}
              dataSource={rules}
              loading={rulesQuery.isFetching && Boolean(rulesQuery.data)}
              scroll={{ x: 1520 }}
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
        <NotificationRuleDrawer
          key={editor.rule ? `rule-${editor.rule.id}` : 'rule-new'}
          rule={editor.rule}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </Flex>
  );
}

function NotificationRuleDrawer({
  rule,
  onClose,
}: {
  rule: NotificationRule | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation(['notifications', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const labels = useNotificationLabels();
  const [form] = Form.useForm<NotificationRuleDraft>();
  const initialDraft = useMemo<NotificationRuleDraft>(
    () => (rule ? ruleToDraft(rule) : { ...DEFAULT_NOTIFICATION_RULE_DRAFT }),
    [rule],
  );
  const [draft, setDraft] = useState<NotificationRuleDraft>(initialDraft);
  const [previewInput, setPreviewInput] = useState<NotificationRuleInput | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const recipientsQuery = useQuery({
    queryKey: RECIPIENTS_QUERY_KEY,
    queryFn: api.notificationRecipients,
  });

  // Debounce the read-only preview; invalid drafts show a hint instead of calling the API.
  useEffect(() => {
    if (validateRuleDraft(draft).length > 0) {
      setPreviewInput(null);
      return;
    }
    const timer = window.setTimeout(() => setPreviewInput(buildRuleInput(draft)), 400);
    return () => window.clearTimeout(timer);
  }, [draft]);

  const previewQuery = useQuery({
    queryKey: ['notifications', 'preview', previewInput ? JSON.stringify(previewInput) : 'invalid'],
    queryFn: () => api.previewNotificationRule(previewInput as NotificationRuleInput),
    enabled: previewInput !== null,
    retry: false,
    placeholderData: keepPreviousData,
  });

  const createMutation = useMutation({
    mutationFn: (input: NotificationRuleInput) => api.createNotificationRule(input),
    onSuccess: () => {
      void message.success(t('rules.createSuccess'));
      invalidateRuleScopes(queryClient);
      onClose();
    },
    onError: (error) => setSubmitError(errorText(error)),
  });
  const updateMutation = useMutation({
    mutationFn: (variables: { id: number; input: NotificationRuleInput }) =>
      api.updateNotificationRule(variables.id, variables.input),
    onSuccess: () => {
      void message.success(t('rules.saveSuccess'));
      invalidateRuleScopes(queryClient);
      onClose();
    },
    onError: (error) => setSubmitError(errorText(error)),
  });
  const pending = createMutation.isPending || updateMutation.isPending;

  const submit = (values: NotificationRuleDraft) => {
    setSubmitError(null);
    const input = buildRuleInput({ ...initialDraft, ...values });
    if (rule) {
      updateMutation.mutate({ id: rule.id, input });
    } else {
      createMutation.mutate(input);
    }
  };

  const recipientOptions = useMemo(() => {
    const list = recipientsQuery.data?.recipients ?? [];
    const options = list.map((recipient) => ({
      value: recipient.id,
      label: recipient.enabled
        ? recipient.name
        : `${recipient.name} · ${t('enabled.no')}`,
    }));
    const known = new Set(options.map((option) => option.value));
    for (const id of draft.recipientIds ?? []) {
      if (!known.has(id)) {
        options.push({ value: id, label: t('rules.recipientFallback', { id }) });
      }
    }
    return options;
  }, [recipientsQuery.data, draft.recipientIds, t]);

  const previewColumns: TableColumnsType<NotificationPreviewItem> = [
    {
      title: t('rules.preview.columns.site'),
      dataIndex: 'siteName',
      width: 120,
      render: (value: string) => (
        <Tooltip title={value || undefined}>
          <span className="mh-dp-wrap inline-block max-w-28 truncate">{value || DASH}</span>
        </Tooltip>
      ),
    },
    {
      title: t('rules.preview.columns.account'),
      key: 'account',
      width: 168,
      render: (_value, item) => (
        <Flex vertical gap={0}>
          <span className="mh-dp-wrap break-all">{item.accountName || DASH}</span>
          <span className="mh-dp-secondary">#{item.accountId}</span>
        </Flex>
      ),
    },
    {
      title: t('rules.preview.columns.models'),
      dataIndex: 'models',
      width: 168,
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
      title: t('rules.preview.columns.balance'),
      dataIndex: 'balanceUsd',
      width: 124,
      align: 'right',
      render: (value: string | null) => (
        <span className="mh-nt-amount">{previewBalanceText(value, locale)}</span>
      ),
    },
    {
      title: t('rules.preview.columns.snapshot'),
      key: 'snapshot',
      width: 168,
      render: (_value, item) =>
        item.snapshotAt ? (
          <Tooltip
            title={
              item.snapshotExpiresAt
                ? t('rules.preview.snapshotExpires', {
                    time: formatDateTime(item.snapshotExpiresAt, locale, timeZone),
                  })
                : undefined
            }
          >
            <span>{formatDateTime(item.snapshotAt, locale, timeZone)}</span>
          </Tooltip>
        ) : (
          DASH
        ),
    },
    {
      title: t('rules.preview.columns.reason'),
      dataIndex: 'reasonCode',
      width: 150,
      render: (value: string) => (
        <Tooltip title={value || undefined}>
          <span className="mh-dp-wrap">{labels.reason(value)}</span>
        </Tooltip>
      ),
    },
    {
      title: t('rules.preview.columns.matched'),
      dataIndex: 'matched',
      width: 84,
      render: (value: boolean) => (
        <Tag color={value ? 'success' : 'default'}>{labels.matched(value)}</Tag>
      ),
    },
    {
      title: t('rules.preview.columns.issueState'),
      dataIndex: 'issueState',
      width: 96,
      render: (value: string) => (
        <Tag color={value === 'low' ? 'warning' : 'default'}>{labels.previewIssueState(value)}</Tag>
      ),
    },
    {
      title: t('rules.preview.columns.eligible'),
      dataIndex: 'eligibleRecipientCount',
      width: 116,
      align: 'right',
      render: (value: number) => formatNumber(value, locale),
    },
  ];

  const previewBody: ReactNode = (() => {
    if (previewInput === null) {
      return <Alert type="info" showIcon message={t('rules.preview.invalidHint')} />;
    }
    if (previewQuery.isError) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('rules.preview.failed')}
          description={errorText(previewQuery.error)}
          action={
            <Button size="small" loading={previewQuery.isFetching} onClick={() => void previewQuery.refetch()}>
              {t('common:action.retry')}
            </Button>
          }
        />
      );
    }
    if (previewQuery.isLoading && !previewQuery.data) {
      return <Skeleton active paragraph={{ rows: 4 }} />;
    }
    const items = previewQuery.data?.items ?? [];
    if (items.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <Flex vertical gap={4} align="center">
              <span>{t('rules.preview.emptyTitle')}</span>
              <span className="mh-dp-secondary">{t('rules.preview.emptyDescription')}</span>
            </Flex>
          }
        />
      );
    }
    return (
      <Table<NotificationPreviewItem>
        rowKey={(item) => `${item.siteId}-${item.accountId}`}
        size="small"
        columns={previewColumns}
        dataSource={items}
        loading={previewQuery.isFetching && Boolean(previewQuery.data)}
        pagination={{ pageSize: 8, showSizeChanger: false, hideOnSinglePage: true }}
        scroll={{ x: 1180 }}
      />
    );
  })();

  const repeatSeconds = minutesToSeconds(draft.repeatIntervalMinutes);
  const recoveryRepeatSeconds = minutesToSeconds(draft.recoveryRepeatIntervalMinutes);
  const snapshotSeconds = minutesToSeconds(draft.maxSnapshotAgeMinutes);

  return (
    <Drawer
      open
      title={rule ? t('rules.editTitle') : t('rules.createTitle')}
      onClose={onClose}
      width="min(920px, 100vw)"
      destroyOnHidden
      maskClosable={false}
      footer={
        <Flex justify="flex-end" gap="small">
          <Button onClick={onClose} disabled={pending}>
            {t('common:action.cancel')}
          </Button>
          <Button type="primary" loading={pending} onClick={() => form.submit()}>
            {rule ? t('rules.save') : t('rules.create')}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap="middle">
        <Form<NotificationRuleDraft>
          form={form}
          layout="vertical"
          initialValues={initialDraft}
          onValuesChange={(_changed, allValues) => setDraft({ ...initialDraft, ...allValues })}
          onFinish={submit}
          disabled={pending}
          scrollToFirstError
        >
          <section className="mh-nt-form-section">
            <h3 className="mh-dp-card-title">{t('rules.sections.basic')}</h3>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="name"
                  label={t('rules.fields.name')}
                  rules={[
                    { required: true, whitespace: true, message: t('rules.fields.nameRequired') },
                  ]}
                >
                  <Input placeholder={t('rules.fields.namePlaceholder')} autoComplete="off" maxLength={120} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  label={t('rules.fields.kind')}
                  extra={t('rules.fields.kindHelp')}
                >
                  <span>{t('rules.fields.kindFixed')}</span>
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="enabled"
                  label={t('rules.fields.enabled')}
                  valuePropName="checked"
                  extra={t('rules.fields.enabledHelp')}
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="includeDisabledAccounts"
                  label={t('rules.fields.includeDisabledAccounts')}
                  valuePropName="checked"
                  extra={t('rules.fields.includeDisabledAccountsHelp')}
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
          </section>

          <section className="mh-nt-form-section">
            <h3 className="mh-dp-card-title">{t('rules.sections.conditions')}</h3>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="thresholdUsd"
                  label={t('rules.fields.thresholdUsd')}
                  extra={t('rules.fields.thresholdHelp')}
                  rules={[
                    { required: true, whitespace: true, message: t('rules.fields.thresholdRequired') },
                    {
                      validator: (_rule, value) =>
                        value === undefined ||
                        value === null ||
                        String(value).trim() === '' ||
                        isDecimalAmountString(String(value))
                          ? Promise.resolve()
                          : Promise.reject(new Error(t('rules.fields.thresholdInvalid'))),
                    },
                  ]}
                >
                  <Input
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={t('rules.fields.thresholdPlaceholder')}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="recoveryThresholdUsd"
                  label={t('rules.fields.recoveryThresholdUsd')}
                  extra={t('rules.fields.recoveryHelp')}
                  dependencies={['thresholdUsd']}
                  rules={[
                    { required: true, whitespace: true, message: t('rules.fields.recoveryRequired') },
                    {
                      validator: (_rule, value) => {
                        const recovery = String(value ?? '').trim();
                        if (recovery === '') return Promise.resolve();
                        if (!isDecimalAmountString(recovery)) {
                          return Promise.reject(new Error(t('rules.fields.recoveryInvalid')));
                        }
                        const threshold = String(form.getFieldValue('thresholdUsd') ?? '').trim();
                        if (
                          isDecimalAmountString(threshold) &&
                          compareDecimalStrings(recovery, threshold) === -1
                        ) {
                          return Promise.reject(
                            new Error(t('rules.fields.recoveryBelowThreshold')),
                          );
                        }
                        return Promise.resolve();
                      },
                    },
                  ]}
                >
                  <Input
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={t('rules.fields.recoveryPlaceholder')}
                  />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="maxSnapshotAgeMinutes"
                  label={t('rules.fields.maxSnapshotAge')}
                  extra={t('rules.fields.snapshotAgeHelp', { seconds: snapshotSeconds })}
                  rules={[
                    { required: true, message: t('rules.fields.snapshotAgeInvalid') },
                    {
                      validator: (_rule, value) =>
                        value === undefined ||
                        value === null ||
                        isSnapshotAgeMinutesValid(value as number)
                          ? Promise.resolve()
                          : Promise.reject(new Error(t('rules.fields.snapshotAgeInvalid'))),
                    },
                  ]}
                >
                  <InputNumber className="w-full" min={1} max={1440} step={1} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="modelNames"
                  label={t('rules.fields.models')}
                  extra={t('rules.fields.modelsHelp')}
                >
                  <Select
                    mode="tags"
                    tokenSeparators={[',', '\n']}
                    placeholder={t('rules.fields.modelsPlaceholder')}
                    notFoundContent={null}
                    suffixIcon={null}
                  />
                </Form.Item>
              </Col>
            </Row>
          </section>

          <section className="mh-nt-form-section">
            <h3 className="mh-dp-card-title">{t('rules.sections.policy')}</h3>
            <Form.Item
              name="recipientIds"
              label={t('rules.fields.recipients')}
              extra={t('rules.fields.recipientsHelp')}
            >
              <Select
                mode="multiple"
                allowClear
                optionFilterProp="label"
                loading={recipientsQuery.isLoading}
                options={recipientOptions}
                placeholder={t('rules.fields.recipientsPlaceholder')}
              />
            </Form.Item>
            {recipientsQuery.isError ? (
              <Alert
                className="mh-nt-form-alert"
                type="warning"
                showIcon
                message={t('rules.loadRecipientsFailed')}
              />
            ) : null}
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="initialEnabled"
                  label={t('rules.fields.initialEnabled')}
                  valuePropName="checked"
                  extra={t('rules.fields.initialEnabledHelp')}
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="repeatEnabled"
                  label={t('rules.fields.repeat')}
                  valuePropName="checked"
                  extra={t('rules.fields.repeatHelp')}
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="repeatIntervalMinutes"
                  label={t('rules.fields.repeatInterval')}
                  extra={t('rules.fields.repeatIntervalHelp', { seconds: repeatSeconds })}
                  rules={[
                    { required: true, message: t('rules.fields.repeatIntervalInvalid') },
                    {
                      validator: (_rule, value) =>
                        value === undefined ||
                        value === null ||
                        isRepeatIntervalMinutesValid(value as number)
                          ? Promise.resolve()
                          : Promise.reject(new Error(t('rules.fields.repeatIntervalInvalid'))),
                    },
                  ]}
                >
                  <InputNumber
                    className="w-full"
                    min={1}
                    max={525600}
                    step={1}
                    disabled={!draft.repeatEnabled || pending}
                  />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="recoveryInitialEnabled"
                  label={t('rules.fields.recoveryInitialEnabled')}
                  valuePropName="checked"
                  extra={t('rules.fields.recoveryInitialEnabledHelp')}
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="recoveryRepeatEnabled"
                  label={t('rules.fields.recoveryRepeat')}
                  valuePropName="checked"
                  extra={t('rules.fields.recoveryRepeatHelp')}
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="recoveryRepeatIntervalMinutes"
                  label={t('rules.fields.recoveryRepeatInterval')}
                  extra={t('rules.fields.recoveryRepeatIntervalHelp', { seconds: recoveryRepeatSeconds })}
                  rules={[
                    { required: true, message: t('rules.fields.repeatIntervalInvalid') },
                    {
                      validator: (_rule, value) =>
                        value === undefined ||
                        value === null ||
                        isRepeatIntervalMinutesValid(value as number)
                          ? Promise.resolve()
                          : Promise.reject(new Error(t('rules.fields.repeatIntervalInvalid'))),
                    },
                  ]}
                >
                  <InputNumber
                    className="w-full"
                    min={1}
                    max={525600}
                    step={1}
                    disabled={!draft.recoveryRepeatEnabled || pending}
                  />
                </Form.Item>
              </Col>
            </Row>
          </section>
          {submitError ? (
            <Alert
              className="mh-nt-form-alert"
              type="error"
              showIcon
              message={t('rules.submitFailed')}
              description={submitError}
            />
          ) : null}
        </Form>

        <section className="mh-nt-preview">
          <Flex wrap justify="space-between" align="baseline" gap="small">
            <div className="flex min-w-0 flex-col gap-1">
              <h3 className="mh-dp-card-title">{t('rules.preview.title')}</h3>
              <p className="mh-dp-secondary">{t('rules.preview.description')}</p>
            </div>
            <span className="mh-dp-secondary">
              {previewQuery.data?.evaluatedAt
                ? t('rules.preview.evaluatedAt', {
                    time: formatDateTime(previewQuery.data.evaluatedAt, locale, timeZone),
                  })
                : previewQuery.isFetching && previewInput !== null
                  ? t('rules.preview.loading')
                  : DASH}
            </span>
          </Flex>
          {previewBody}
        </section>
      </Flex>
    </Drawer>
  );
}

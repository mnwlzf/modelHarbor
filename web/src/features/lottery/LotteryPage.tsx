// FR-LOTTERY-001~008: admin configuration, draw ledger, verified email bindings and
// asynchronous QQ command audit. Secrets are write-only and never shown after save.
import { useEffect, useState, type ReactNode } from 'react';
import {
  Alert,
  App,
  Button,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Skeleton,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import {
  GiftOutlined,
  ReloadOutlined,
  SendOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { LotteryBinding, LotteryCommandJob, LotteryDraw, LotterySettingsInput } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText, codeText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import {
  buildLotterySettingsInput,
  formatLotteryMoney,
  formatLotteryPercent,
  lotterySettingsDraft,
  maskLotteryEmail,
  parseLotteryTab,
  type LotteryDraft,
  type LotteryTab,
} from './lottery-model';

const DRAW_STATUS: Record<string, { color: string; key: string }> = {
  pending: { color: 'processing', key: 'draws.status.pending' },
  credited: { color: 'success', key: 'draws.status.credited' },
  failed: { color: 'error', key: 'draws.status.failed' },
  unknown: { color: 'warning', key: 'draws.status.unknown' },
  no_prize: { color: 'default', key: 'draws.status.no_prize' },
};

const COMMAND_STATUS: Record<string, { color: string; key: string }> = {
  pending: { color: 'default', key: 'commands.status.pending' },
  sending: { color: 'processing', key: 'commands.status.sending' },
  done: { color: 'success', key: 'commands.status.done' },
  failed: { color: 'error', key: 'commands.status.failed' },
  unknown: { color: 'warning', key: 'commands.status.unknown' },
};

function LotterySettingsForm() {
  const { t } = useTranslation(['lottery', 'common']);
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<LotteryDraft>();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testState, setTestState] = useState<string | null>(null);
  const settingsQuery = useQuery({
    queryKey: ['lottery', 'settings'],
    queryFn: api.lotterySettings,
    refetchOnWindowFocus: false,
  });
  const settings = settingsQuery.data;
  // Hooks must run on every render before the loading/error early returns below;
  // otherwise the data-arrival render has two more hooks than the first one.
  const clearSub2apiAdminKey = Form.useWatch('clearSub2apiAdminKey', form);
  const clearSmtpPassword = Form.useWatch('clearSmtpPassword', form);

  useEffect(() => {
    if (settings) form.setFieldsValue(lotterySettingsDraft(settings));
  }, [form, settings]);

  const save = useMutation({
    mutationFn: (input: LotterySettingsInput) => api.updateLotterySettings(input),
    onSuccess: (data) => {
      setSaveError(null);
      queryClient.setQueryData(['lottery', 'settings'], data);
      form.setFieldsValue(lotterySettingsDraft(data));
      void message.success(t('settings.saveSuccess'));
    },
    onError: (error) => setSaveError(errorText(error)),
  });
  const test = useMutation({
    mutationFn: () => api.testLotterySmtp(),
    onSuccess: () => {
      setTestState(t('settings.testSuccess'));
      void message.success(t('settings.testSuccess'));
    },
    onError: (error) => {
      setTestState(errorText(error));
      void message.error(t('settings.testFailed'));
    },
  });

  if (settingsQuery.isLoading) return <Skeleton active paragraph={{ rows: 8 }} />;
  if (settingsQuery.isError && !settings) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('settings.loadFailed')}
        description={errorText(settingsQuery.error)}
        action={<Button size="small" onClick={() => void settingsQuery.refetch()}>{t('common:action.retry')}</Button>}
      />
    );
  }
  if (!settings) return <Empty description={t('common:state.emptyTitle')} />;

  const submit = (draft: LotteryDraft) => {
    setSaveError(null);
    save.mutate(buildLotterySettingsInput(draft));
  };

  return (
    <Form<LotteryDraft>
      form={form}
      layout="vertical"
      onFinish={submit}
      className="mh-lottery-form"
      initialValues={lotterySettingsDraft(settings)}
    >
      {saveError ? <Alert type="error" showIcon message={t('settings.saveFailed')} description={saveError} /> : null}
      {testState ? (
        <Alert
          type={testState === t('settings.testSuccess') ? 'success' : 'error'}
          showIcon
          message={testState}
          closable
          onClose={() => setTestState(null)}
        />
      ) : null}
      <section className="mh-dp-card">
        <h2 className="text-sm font-semibold">{t('settings.activityTitle')}</h2>
        <p className="mh-dp-secondary">{t('settings.activityDescription')}</p>
        <div className="grid gap-x-4 md:grid-cols-2 xl:grid-cols-3">
          <Form.Item name="enabled" valuePropName="checked" label={t('settings.enabled')} extra={t('settings.enabledHelp')}>
            <Switch />
          </Form.Item>
          <Form.Item
            name="sub2apiBaseUrl"
            label={t('settings.sub2apiBaseUrl')}
            extra={t('settings.sub2apiBaseUrlHelp')}
            rules={[{ required: true, whitespace: true, message: t('settings.baseUrlRequired') }]}
          >
            <Input placeholder="http://127.0.0.1:3000" autoComplete="off" />
          </Form.Item>
          <Form.Item name="sub2apiAdminKey" label={t('settings.sub2apiAdminKey')} extra={t('settings.secretHelp')}>
            <Input.Password
              autoComplete="new-password"
              disabled={clearSub2apiAdminKey}
              placeholder={settings.hasSub2apiAdminKey ? t('settings.savedSecret') : t('settings.newSecret')}
            />
          </Form.Item>
          <Form.Item name="clearSub2apiAdminKey" valuePropName="checked">
            <Switch checkedChildren={t('settings.clear')} unCheckedChildren={t('settings.keep')} />
          </Form.Item>
          <Form.Item name="minUsageDaily" label={t('settings.minUsageDaily')} rules={[{ required: true, message: t('settings.required') }]}>
            <Input inputMode="decimal" />
          </Form.Item>
          <Form.Item name="payoutRatioPercent" label={t('settings.payoutRatioPercent')} rules={[{ required: true, message: t('settings.required') }]}>
            <Input inputMode="decimal" />
          </Form.Item>
          <Form.Item name="multiplierMin" label={t('settings.multiplierMin')} rules={[{ required: true, message: t('settings.required') }]}>
            <Input inputMode="decimal" />
          </Form.Item>
          <Form.Item name="multiplierMax" label={t('settings.multiplierMax')} rules={[{ required: true, message: t('settings.required') }]}>
            <Input inputMode="decimal" />
          </Form.Item>
          <Form.Item name="maxReward" label={t('settings.maxReward')} rules={[{ required: true, message: t('settings.required') }]}>
            <Input inputMode="decimal" />
          </Form.Item>
          <Form.Item name="dailyBudget" label={t('settings.dailyBudget')} rules={[{ required: true, message: t('settings.required') }]}>
            <Input inputMode="decimal" />
          </Form.Item>
        </div>
        <p className="mh-dp-secondary">{t('settings.moneyHint')}</p>
      </section>
      <section className="mh-dp-card mt-3">
        <h2 className="text-sm font-semibold">{t('settings.smtpTitle')}</h2>
        <p className="mh-dp-secondary">{t('settings.smtpDescription')}</p>
        <div className="grid gap-x-4 md:grid-cols-2 xl:grid-cols-3">
          <Form.Item name="smtpEnabled" valuePropName="checked" label={t('settings.smtpEnabled')}>
            <Switch />
          </Form.Item>
          <Form.Item name="smtpHost" label={t('settings.smtpHost')} rules={[{ required: true, whitespace: true, message: t('settings.required') }]}>
            <Input placeholder="smtp.example.com" autoComplete="off" />
          </Form.Item>
          <Form.Item name="smtpPort" label={t('settings.smtpPort')} rules={[{ required: true, message: t('settings.required') }]}>
            <InputNumber min={1} max={65535} precision={0} className="w-full" />
          </Form.Item>
          <Form.Item name="smtpUsername" label={t('settings.smtpUsername')} extra={t('settings.usernameHelp')}>
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item name="smtpPassword" label={t('settings.smtpPassword')} extra={t('settings.secretHelp')}>
            <Input.Password
              autoComplete="new-password"
              disabled={clearSmtpPassword}
              placeholder={settings.hasSmtpPassword ? t('settings.savedSecret') : t('settings.newSecret')}
            />
          </Form.Item>
          <Form.Item name="clearSmtpPassword" valuePropName="checked">
            <Switch checkedChildren={t('settings.clear')} unCheckedChildren={t('settings.keep')} />
          </Form.Item>
          <Form.Item name="smtpFrom" label={t('settings.smtpFrom')} rules={[{ required: true, whitespace: true, message: t('settings.required') }]}>
            <Input placeholder="noreply@example.com" autoComplete="off" />
          </Form.Item>
          <Form.Item name="smtpFromName" label={t('settings.smtpFromName')}>
            <Input placeholder="ModelHarbor" autoComplete="off" />
          </Form.Item>
          <Form.Item name="smtpUseTls" valuePropName="checked" label={t('settings.smtpUseTls')} extra={t('settings.tlsHelp')}>
            <Switch />
          </Form.Item>
        </div>
        <Flex wrap gap="small">
          <Button type="primary" htmlType="submit" icon={<SettingOutlined />} loading={save.isPending}>
            {t('common:action.save')}
          </Button>
          <Button
            icon={<SendOutlined />}
            loading={test.isPending}
            onClick={() => test.mutate()}
            className="ml-auto"
          >
            {t('settings.testSmtp')}
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => void settingsQuery.refetch()} aria-label={t('common:action.refresh')} />
        </Flex>
        <p className="mh-dp-secondary mt-2">{t('settings.testHint')}</p>
      </section>
    </Form>
  );
}

function DrawsTab() {
  const { t, i18n } = useTranslation(['lottery', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const query = useQuery({ queryKey: ['lottery', 'draws'], queryFn: () => api.lotteryDraws(50), refetchInterval: 15000 });
  const columns: TableColumnsType<LotteryDraw> = [
    { title: t('draws.columns.date'), dataIndex: 'drawDate', width: 110 },
    {
      title: t('draws.columns.user'),
      key: 'user',
      width: 180,
      render: (_v, row) => (
        <Flex vertical gap={2}>
          <span>{maskLotteryEmail(row.email)}</span>
          <Tooltip title={row.externalUserId}><span className="mh-dp-secondary mh-dp-wrap">{row.externalUserId}</span></Tooltip>
        </Flex>
      ),
    },
    { title: t('draws.columns.usage'), dataIndex: 'eligibleUsageUsd', width: 104, render: formatLotteryMoney },
    { title: t('draws.columns.ratio'), dataIndex: 'payoutRatio', width: 88, render: formatLotteryPercent },
    {
      title: t('draws.columns.multiplier'),
      dataIndex: 'multiplier',
      width: 96,
      render: (value: string) => (value || DASH).slice(0, 6),
    },
    { title: t('draws.columns.reward'), dataIndex: 'rewardUsd', width: 120, render: formatLotteryMoney },
    {
      title: t('draws.columns.status'),
      dataIndex: 'status',
      width: 104,
      render: (status: keyof typeof DRAW_STATUS) => {
        const spec = DRAW_STATUS[status];
        return <Tag color={spec?.color ?? 'default'}>{spec ? t(spec.key) : status || DASH}</Tag>;
      },
    },
    {
      title: t('draws.columns.createdAt'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value, locale, timeZone),
    },
    {
      title: t('draws.columns.key'),
      dataIndex: 'idempotencyKey',
      width: 260,
      render: (value: string, row) => (
        <Tooltip title={row.failureReason || value}>
          <span className="mh-dp-wrap">{value}</span>
        </Tooltip>
      ),
    },
  ];
  return (
    <Flex vertical gap="small">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mh-dp-secondary flex-1">{t('draws.description')}</p>
        <Button size="small" icon={<ReloadOutlined />} loading={query.isFetching} onClick={() => void query.refetch()} />
      </div>
      {query.isError ? (
        <Alert type="error" showIcon message={t('draws.loadFailed')} description={errorText(query.error)} />
      ) : null}
      <Table<LotteryDraw>
        size="small"
        rowKey="id"
        loading={query.isLoading}
        columns={columns}
        dataSource={query.data?.draws ?? []}
        scroll={{ x: 1280 }}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: <Empty description={t('draws.emptyText')} /> }}
      />
    </Flex>
  );
}

function BindingsTab() {
  const { t, i18n } = useTranslation(['lottery', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const query = useQuery({ queryKey: ['lottery', 'bindings'], queryFn: () => api.lotteryBindings(50), refetchInterval: 30000 });
  const columns: TableColumnsType<LotteryBinding> = [
    { title: t('bindings.columns.email'), dataIndex: 'email', render: maskLotteryEmail },
    { title: t('bindings.columns.qq'), dataIndex: 'externalUserId', render: (value: string) => <span className="mh-dp-wrap">{value}</span> },
    { title: t('bindings.columns.verifiedAt'), dataIndex: 'verifiedAt', width: 180, render: (value: string) => formatDateTime(value, locale, timeZone) },
    { title: t('bindings.columns.updatedAt'), dataIndex: 'updatedAt', width: 180, render: (value: string) => formatDateTime(value, locale, timeZone) },
  ];
  return (
    <Flex vertical gap="small">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mh-dp-secondary flex-1">{t('bindings.description')}</p>
        <Button size="small" icon={<ReloadOutlined />} loading={query.isFetching} onClick={() => void query.refetch()} />
      </div>
      {query.isError ? <Alert type="error" showIcon message={t('bindings.loadFailed')} description={errorText(query.error)} /> : null}
      <Table<LotteryBinding>
        size="small"
        rowKey="id"
        loading={query.isLoading}
        columns={columns}
        dataSource={query.data?.bindings ?? []}
        scroll={{ x: 760 }}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: <Empty description={t('bindings.emptyText')} /> }}
      />
    </Flex>
  );
}

function CommandsTab() {
  const { t, i18n } = useTranslation(['lottery', 'common']);
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const query = useQuery({ queryKey: ['lottery', 'commands'], queryFn: () => api.lotteryCommands(50), refetchInterval: 15000 });
  const columns: TableColumnsType<LotteryCommandJob> = [
    { title: t('commands.columns.createdAt'), dataIndex: 'createdAt', width: 170, render: (value: string) => formatDateTime(value, locale, timeZone) },
    {
      title: t('commands.columns.user'),
      dataIndex: 'userOpenid',
      width: 150,
      render: (value: string) => <Tooltip title={value}><span className="mh-dp-wrap">{value}</span></Tooltip>,
    },
    {
      title: t('commands.columns.content'),
      dataIndex: 'content',
      width: 230,
      render: (value: string) => (
        <Tooltip title={value}><span className="mh-dp-wrap">{/^\d{6}$/.test(value.trim()) ? '******' : value}</span></Tooltip>
      ),
    },
    {
      title: t('commands.columns.status'),
      dataIndex: 'status',
      width: 106,
      render: (status: keyof typeof COMMAND_STATUS) => {
        const spec = COMMAND_STATUS[status];
        return <Tag color={spec?.color ?? 'default'}>{spec ? t(spec.key) : status || DASH}</Tag>;
      },
    },
    {
      title: t('commands.columns.response'),
      key: 'response',
      width: 220,
      render: (_v, row) => {
        const text = row.responseText || row.errorMessage || row.resultCode;
        return text ? (
          <Tooltip title={text}><span className="mh-dp-wrap">{row.errorMessage ? codeText(row.errorMessage) : text}</span></Tooltip>
        ) : DASH;
      },
    },
  ];
  return (
    <Flex vertical gap="small">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mh-dp-secondary flex-1">{t('commands.description')}</p>
        <Button size="small" icon={<ReloadOutlined />} loading={query.isFetching} onClick={() => void query.refetch()} />
      </div>
      {query.isError ? <Alert type="error" showIcon message={t('commands.loadFailed')} description={errorText(query.error)} /> : null}
      <Table<LotteryCommandJob>
        size="small"
        rowKey="id"
        loading={query.isLoading}
        columns={columns}
        dataSource={query.data?.commands ?? []}
        scroll={{ x: 900 }}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: <Empty description={t('commands.emptyText')} /> }}
      />
    </Flex>
  );
}

export default function LotteryPage() {
  const { t } = useTranslation(['lottery', 'common']);
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseLotteryTab(searchParams.get('tab'));
  const changeTab = (tab: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', parseLotteryTab(tab));
    setSearchParams(next, { replace: true });
  };
  const tabs: Array<{ key: LotteryTab; label: string; content: ReactNode }> = [
    { key: 'settings', label: t('tabs.settings'), content: <LotterySettingsForm /> },
    { key: 'draws', label: t('tabs.draws'), content: <DrawsTab /> },
    { key: 'bindings', label: t('tabs.bindings'), content: <BindingsTab /> },
    { key: 'commands', label: t('tabs.commands'), content: <CommandsTab /> },
  ];
  return (
    <Flex vertical gap="small">
      <section className="mh-dp-card flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <GiftOutlined aria-hidden="true" />
          <h1 className="text-sm font-semibold text-foreground">{t('page.title')}</h1>
        </div>
        <p className="mh-dp-secondary">{t('page.description')}</p>
        <Flex wrap gap="small">
          <Tag>{t('page.ruleWindow')}</Tag>
          <Tag color="blue">{t('page.ruleWallet')}</Tag>
          <Tag color="gold">{t('page.ruleReward')}</Tag>
        </Flex>
      </section>
      <Tabs
        size="small"
        activeKey={activeTab}
        onChange={changeTab}
        items={tabs.map((tab) => ({ key: tab.key, label: tab.label, children: activeTab === tab.key ? tab.content : null }))}
      />
    </Flex>
  );
}

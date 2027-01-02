// FR-LOTTERY-001~008: draw ledger, verified email bindings and asynchronous QQ command
// audit. Admin configuration lives in Global Settings (tab=lottery) since FR-UI-020.
import { useEffect, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Empty,
  Flex,
  Table,
  Tabs,
  Tag,
  Tooltip,
  type TableColumnsType,
} from 'antd';
import { GiftOutlined, ReloadOutlined, SettingOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { LotteryBinding, LotteryCommandJob, LotteryDraw } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText, codeText } from '@/lib/errors';
import { DASH, formatDateTime } from '@/lib/format';
import {
  formatLotteryMoney,
  formatLotteryPercent,
  maskLotteryEmail,
  parseLotteryTab,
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
  const navigate = useNavigate();
  const rawTab = searchParams.get('tab');
  // Old ?tab=settings bookmarks move to the Global Settings lottery tab; the ledger
  // tabs remain addressable here.
  useEffect(() => {
    if (rawTab === 'settings') navigate('/settings?tab=lottery', { replace: true });
  }, [navigate, rawTab]);
  const activeTab = parseLotteryTab(rawTab);
  const changeTab = (tab: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', parseLotteryTab(tab));
    setSearchParams(next, { replace: true });
  };
  const tabs: Array<{ key: LotteryTab; label: string; content: ReactNode }> = [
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
          <Button
            size="small"
            icon={<SettingOutlined aria-hidden="true" />}
            onClick={() => navigate('/settings?tab=lottery')}
          >
            {t('tabs.settings')}
          </Button>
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

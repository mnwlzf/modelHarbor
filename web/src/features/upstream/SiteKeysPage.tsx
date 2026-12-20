import { useMemo, useState } from 'react';
import {
  App,
  Button,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Input,
  Skeleton,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  AppstoreAddOutlined,
  ArrowLeftOutlined,
  BulbOutlined,
  CheckOutlined,
  MoreOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { Account, Site, UpstreamToken } from '@/api/types';
import {
  DASH,
  formatDate,
  formatDateTime,
  formatNumber,
  formatRate,
  formatUsd,
  formatUsdValue,
} from '@/lib/format';
import { businessColor, businessLabel, enumLabel, toggleBusinessState } from '@/lib/status';
import { useRuntime } from '@/app/runtime';
import { AccountManagementDrawer } from './AccountManagementDrawer';
import { AccountsTab } from './AccountsTab';
import { KeyGroupCreatorModal } from './KeyGroupCreatorModal';
import { SyncTab } from './SyncTab';
import { TokenBillingDrawer } from './TokenBillingDrawer';
import { TokenFormModal } from './TokenFormModal';
import { TokenModelsDrawer } from './TokenModelsDrawer';
import { TokenSecretModal } from './TokenSecretModal';
import { tokenUpstreamBound } from './management-display';
import {
  ErrorAlert,
  errorToastText,
  invalidateUpstreamSurface,
  upstreamLocale,
  upstreamQueryKeys,
} from './shared';
import './site-keys.css';

// FR-UI-012 / FR-UX-013: one page per site. Keys are the primary content and live on
// the page itself, so reaching a key takes one click from the site list instead of
// walking site -> drawer -> account -> key drawer.
// FR-UX-019: the page follows the shared full-height data-page skeleton; the key groups
// live in the single scroll container of the page.

const TAB_KEYS = ['keys', 'accounts', 'sync'] as const;
const KEY_PREVIEW_LIMIT = 7;

type TabKey = (typeof TAB_KEYS)[number];
type QuickState = 'enabled' | 'disabled' | null;
type QuickBinding = 'bound' | 'unbound' | null;

function isTabKey(value: string | null): value is TabKey {
  return value !== null && (TAB_KEYS as readonly string[]).includes(value);
}

// FR-UX-020: a clickable row must not hijack clicks that belong to a control inside it.
function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest('button, a, input, textarea, .ant-switch, .ant-select, .ant-typography-copy'),
  );
}

export default function SiteKeysPage() {
  const { t, i18n } = useTranslation(['upstream', 'common']);
  const locale = upstreamLocale(i18n.resolvedLanguage ?? i18n.language);
  const { timeZone } = useRuntime();
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const siteId = params.siteId && /^\d+$/.test(params.siteId) ? Number(params.siteId) : null;

  const tabParam = searchParams.get('tab');
  const tab: TabKey = isTabKey(tabParam) ? tabParam : 'keys';
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [nameFilter, setNameFilter] = useState('');
  const [quickState, setQuickState] = useState<QuickState>(null);
  const [quickBinding, setQuickBinding] = useState<QuickBinding>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formAccountId, setFormAccountId] = useState<number>(0);
  const [editingToken, setEditingToken] = useState<UpstreamToken | null>(null);
  const [modelsToken, setModelsToken] = useState<UpstreamToken | null>(null);
  const [billingToken, setBillingToken] = useState<UpstreamToken | null>(null);
  const [secretToken, setSecretToken] = useState<UpstreamToken | null>(null);
  const [groupCreatorOpen, setGroupCreatorOpen] = useState(false);
  const [managementAccount, setManagementAccount] = useState<Account | null>(null);
  const [accountFormOpen, setAccountFormOpen] = useState(false);
  const [allKeysOpen, setAllKeysOpen] = useState(false);
  const [allKeysSearch, setAllKeysSearch] = useState('');

  const sitesQuery = useQuery({ queryKey: upstreamQueryKeys.sites, queryFn: api.listSites });
  const site: Site | undefined = sitesQuery.data?.sites.find((item) => item.id === siteId);

  const accountsQuery = useQuery({
    queryKey: siteId ? upstreamQueryKeys.siteAccounts(siteId) : ['site-accounts', 'none'],
    queryFn: () => api.listAccounts(siteId ?? 0),
    enabled: siteId !== null,
  });
  const accounts: Account[] = accountsQuery.data?.accounts ?? [];
  const selectedAccount =
    accounts.find((account) => account.id === selectedAccountId) ?? accounts[0] ?? null;

  // One request per account; the page merges them so selecting an account is immediate.
  const tokenQueries = useQueries({
    queries: accounts.map((account) => ({
      queryKey: upstreamQueryKeys.accountTokens(account.id),
      queryFn: () => api.listTokens(account.id),
    })),
  });
  const tokensLoading = tokenQueries.some((query) => query.isLoading);
  const tokensError = tokenQueries.find((query) => query.isError)?.error;
  const selectedTokenQuery = selectedAccount
    ? tokenQueries[accounts.findIndex((account) => account.id === selectedAccount.id)]
    : undefined;
  const selectedTokensError = Boolean(selectedTokenQuery?.isError);
  const allTokens = useMemo(() => {
    const rows: UpstreamToken[] = [];
    tokenQueries.forEach((query, index) => {
      const account = accounts[index];
      (query.data?.tokens ?? []).forEach((token) => {
        rows.push({ ...token, accountName: token.accountName ?? account?.name, accountId: token.accountId ?? account?.id });
      });
    });
    return rows;
  }, [tokenQueries, accounts]);

  const selectedAccountTokens = useMemo(
    () =>
      selectedAccount
        ? allTokens.filter((token) => token.accountId === selectedAccount.id)
        : [],
    [allTokens, selectedAccount],
  );

  const filteredTokens = useMemo(() => {
    const needle = nameFilter.trim().toLowerCase();
    return selectedAccountTokens.filter((token) => {
      if (needle && !token.name.toLowerCase().includes(needle)) return false;
      if (quickState === 'enabled' && !token.enabled) return false;
      if (quickState === 'disabled' && token.enabled) return false;
      if (quickBinding === 'bound' && !tokenUpstreamBound(token)) return false;
      if (quickBinding === 'unbound' && tokenUpstreamBound(token)) return false;
      return true;
    });
  }, [selectedAccountTokens, nameFilter, quickState, quickBinding]);

  // The default key is always worth keeping on the first screen. Everything else
  // keeps its API order so enabling a key never makes the list jump unexpectedly.
  const orderedTokens = useMemo(
    () =>
      [...filteredTokens].sort(
        (left, right) => Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)),
      ),
    [filteredTokens],
  );
  const previewTokens = orderedTokens.slice(0, KEY_PREVIEW_LIMIT);
  const remainingTokens = orderedTokens.slice(KEY_PREVIEW_LIMIT);

  const drawerTokens = useMemo(() => {
    const base = [...selectedAccountTokens].sort(
      (left, right) => Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)),
    );
    const needle = allKeysSearch.trim().toLowerCase();
    if (!needle) return base;
    return base.filter((token) => {
      const group = token.groupName ?? '';
      const upstreamId = token.upstreamId === null || token.upstreamId === undefined
        ? ''
        : String(token.upstreamId);
      return (
        token.name.toLowerCase().includes(needle)
        || group.toLowerCase().includes(needle)
        || upstreamId.includes(needle)
      );
    });
  }, [selectedAccountTokens, allKeysSearch]);

  const hasActiveFilters =
    nameFilter.trim() !== '' || quickState !== null || quickBinding !== null;

  const updateParams = (mutate: (next: URLSearchParams) => void) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        mutate(next);
        return next;
      },
      { replace: true },
    );
  };

  const setTab = (next: TabKey) => {
    if (next !== 'keys') setAllKeysOpen(false);
    updateParams((params2) => {
      if (next === 'keys') params2.delete('tab');
      else params2.set('tab', next);
    });
  };

  const selectAccount = (accountId: number) => {
    if (accountId === selectedAccountId) return;
    setSelectedAccountId(accountId);
    setNameDraft('');
    setNameFilter('');
    setQuickState(null);
    setQuickBinding(null);
    setAllKeysOpen(false);
    setAllKeysSearch('');
  };

  const clearFilters = () => {
    setNameFilter('');
    setNameDraft('');
    setQuickState(null);
    setQuickBinding(null);
  };

  const toggleMutation = useMutation({
    mutationFn: (token: UpstreamToken) =>
      api.updateToken(token.id, { name: token.name, enabled: !token.enabled }),
    onSuccess: (result) => {
      invalidateUpstreamSurface(queryClient);
      if (result?.upstreamSynced === false) message.warning(t('token.message.localOnly'));
      else message.success(t('common:message.saved'));
    },
    onError: (error) => {
      message.error(errorToastText(error));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (tokenId: number) => api.deleteToken(tokenId),
    onSuccess: () => {
      invalidateUpstreamSurface(queryClient);
      message.success(t('common:message.deleted'));
    },
    onError: (error) => {
      message.error(errorToastText(error));
    },
  });

  const syncMutation = useMutation({
    mutationFn: () => api.syncSite(siteId ?? 0),
    onSuccess: () => {
      invalidateUpstreamSurface(queryClient);
      message.success(t('common:message.refreshSuccess'));
    },
    onError: (error) => {
      message.error(errorToastText(error));
    },
  });

  const busy =
    sitesQuery.isFetching ||
    accountsQuery.isFetching ||
    tokenQueries.some((query) => query.isFetching) ||
    syncMutation.isPending;

  const refresh = async () => {
    const results = await Promise.all([
      sitesQuery.refetch(),
      accountsQuery.refetch(),
      ...tokenQueries.map((query) => query.refetch()),
    ]);
    // FR-UX-004: a failed refresh is reported by the error banners; the toast only
    // confirms success so one event never shows on two feedback levels.
    if (!results.some((result) => result.error)) {
      message.success(t('common:message.refreshSuccess'));
    }
  };

  const confirmDelete = (token: UpstreamToken) => {
    const bound = tokenUpstreamBound(token);
    modal.confirm({
      title: t('token.delete.title'),
      content: bound
        ? t('token.delete.boundContent', { name: token.name })
        : t('token.delete.content', { name: token.name }),
      okText: t('common:action.delete'),
      cancelText: t('common:action.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMutation.mutateAsync(token.id);
        } catch {
          // The mutation's own onError toast reports the failure.
        }
      },
    });
  };

  const openCreate = () => {
    setEditingToken(null);
    if (!selectedAccount) return;
    setFormAccountId(selectedAccount.id);
    setFormOpen(true);
  };

  const openCreateFor = (accountId: number) => {
    setEditingToken(null);
    setFormAccountId(accountId);
    setFormOpen(true);
  };

  const openEdit = (token: UpstreamToken) => {
    setEditingToken(token);
    setFormAccountId(token.accountId ?? 0);
    setFormOpen(true);
  };

  const quotaText = (token: UpstreamToken): string => {
    if (token.quota === null || token.quota === undefined) {
      if (token.quotaUsed === null || token.quotaUsed === undefined) return DASH;
      return t('token.table.quotaUsedOnly', { used: formatUsdValue(token.quotaUsed, locale) });
    }
    return t('token.table.quotaValue', {
      quota: formatUsdValue(token.quota, locale),
      used: formatUsdValue(token.quotaUsed, locale),
    });
  };

  const timeCell = (value: string | null | undefined) => (
    <time className="mh-sk-time" dateTime={value ?? undefined}>
      {formatDateTime(value, locale, timeZone)}
    </time>
  );

  const tokenMenuItems = (token: UpstreamToken) => [
    { key: 'reveal', label: t('token.actions.reveal'), onClick: () => setSecretToken(token) },
    { key: 'edit', label: t('common:action.edit'), onClick: () => openEdit(token) },
    {
      key: 'delete',
      label: t('common:action.delete'),
      danger: true,
      onClick: () => confirmDelete(token),
    },
  ];

  const tokenActions = (token: UpstreamToken) => (
    <Space size={2} align="center" className="mh-sk-actions">
      {/* FR-UX-020: Button links keep a real focus target and a stable hit area. */}
      <Button type="text" size="small" onClick={() => setModelsToken(token)}>
        {t('token.actions.models')}
      </Button>
      <Button type="text" size="small" onClick={() => setBillingToken(token)}>
        {t('token.actions.billing')}
      </Button>
      <Dropdown trigger={['click']} menu={{ items: tokenMenuItems(token) }}>
        <Button
          type="text"
          size="small"
          icon={<MoreOutlined />}
          aria-label={t('site.table.moreActions', { name: token.name })}
        />
      </Dropdown>
    </Space>
  );

  const quotaPercent = (token: UpstreamToken): number | null => {
    if (
      token.quota === null
      || token.quota === undefined
      || token.quota <= 0
      || token.quotaUsed === null
      || token.quotaUsed === undefined
    ) {
      return null;
    }
    return Math.max(0, Math.min(100, (token.quotaUsed / token.quota) * 100));
  };

  const columns: TableColumnsType<UpstreamToken> = [
    {
      title: t('sitePage.table.key'),
      dataIndex: 'name',
      key: 'name',
      render: (_, token) => (
        <div className="mh-sk-keycell">
          <span className="mh-sk-keyname-row">
            <Tooltip title={token.name}>
              <span className="mh-sk-keyname">{token.name}</span>
            </Tooltip>
            {token.isDefault ? <span className="mh-sk-default">{t('token.list.default')}</span> : null}
          </span>
          <span className="mh-sk-keysub">
            {tokenUpstreamBound(token)
              ? `#${formatNumber(token.upstreamId ?? null, locale)}`
              : t('token.table.unbound')}
            {token.upstreamStatus ? (
              <>
                <i>·</i>
                {enumLabel('upstreamStatus', token.upstreamStatus)}
              </>
            ) : null}
          </span>
        </div>
      ),
    },
    {
      title: t('token.table.group'),
      key: 'group',
      width: 102,
      ellipsis: true,
      render: (_, token) => {
        if (!token.groupName && (token.groupId === null || token.groupId === undefined)) {
          return <span className="mh-sk-dash">{DASH}</span>;
        }
        return (
          <Tooltip title={token.groupName ?? undefined}>
            <span className="mh-sk-groupcell">
              <span className="mh-sk-groupname">
                {token.groupName || `#${formatNumber(token.groupId ?? null, locale)}`}
              </span>
              {token.groupRate !== null && token.groupRate !== undefined ? (
                <span className="mh-sk-rate">
                  {t('token.table.groupRate', { rate: formatRate(token.groupRate, locale) })}
                </span>
              ) : null}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: t('token.table.quota'),
      key: 'quota',
      width: 146,
      render: (_, token) => {
        const percent = quotaPercent(token);
        return (
          <div className="mh-sk-quota">
            <span className="mh-sk-numeric">{quotaText(token)}</span>
            {percent !== null ? (
              <span className="mh-sk-quota-track" aria-hidden="true">
                <i style={{ width: `${percent.toFixed(1)}%` }} />
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      title: t('token.table.expiresAt'),
      key: 'expiresAt',
      width: 122,
      render: (_, token) => timeCell(token.upstreamExpiresAt),
    },
    {
      title: t('common:field.status'),
      key: 'status',
      width: 118,
      render: (_, token) => {
        const state = toggleBusinessState(token.enabled);
        const pending = toggleMutation.isPending && toggleMutation.variables?.id === token.id;
        return (
          <Space size="small" align="center" className="mh-sk-statecell">
            <span className="mh-sk-status">
              <i className={`mh-sk-dot is-${businessColor(state)}`} />
              {businessLabel(state)}
            </span>
            <Switch
              size="small"
              checked={token.enabled}
              loading={pending}
              disabled={pending}
              onChange={() => toggleMutation.mutate(token)}
              aria-label={t('token.table.toggleAria', { name: token.name })}
            />
          </Space>
        );
      },
    },
    {
      title: t('common:field.actions'),
      key: 'actions',
      width: 172,
      render: (_, token) => tokenActions(token),
    },
  ];

  if (sitesQuery.isLoading || accountsQuery.isLoading) {
    return (
      <Flex vertical gap="middle" className="mh-sk-page">
        <div className="mh-sk-state-card">
          <Skeleton active paragraph={{ rows: 7 }} />
        </div>
      </Flex>
    );
  }

  if (!site) {
    return (
      <Flex vertical gap="middle" className="mh-sk-page">
        <div className="mh-sk-state-card">
          <Empty description={t('site.detail.notFound')}>
            <Button type="primary" onClick={() => navigate('/upstream')}>
              {t('sitePage.back')}
            </Button>
          </Empty>
        </div>
      </Flex>
    );
  }

  const siteState = toggleBusinessState(site.enabled);
  // "Create by group" follows the account currently in focus.
  const groupAccountId = selectedAccount?.id ?? null;

  const boundCount = selectedAccountTokens.filter((token) => tokenUpstreamBound(token)).length;
  const enabledCount = selectedAccountTokens.filter((token) => token.enabled).length;
  const remainingEnabled = remainingTokens.filter((token) => token.enabled).length;
  const countsKnown =
    accountsQuery.isSuccess
    && !tokensLoading
    && !tokenQueries.some((query) => query.isError);
  const accountCountLabel = accountsQuery.isSuccess
    ? formatNumber(accounts.length, locale)
    : DASH;
  const totalKeyCountLabel = countsKnown ? formatNumber(allTokens.length, locale) : DASH;
  const totalEnabledLabel = countsKnown
    ? formatNumber(allTokens.filter((token) => token.enabled).length, locale)
    : DASH;
  const heroSummary = t('sitePage.hero.summary', {
    accounts: accountCountLabel,
    total: totalKeyCountLabel,
    enabled: totalEnabledLabel,
  });

  const liveManagementAccount = managementAccount
    ? accounts.find((item) => item.id === managementAccount.id) ?? managementAccount
    : null;

  const keysEmpty =
    accounts.length === 0 ? (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <Space direction="vertical" size={2} align="center">
            <Typography.Text strong>{t('sitePage.keys.noAccountTitle')}</Typography.Text>
            <Typography.Text type="secondary">{t('sitePage.keys.noAccountDescription')}</Typography.Text>
          </Space>
        }
      >
        <Button type="primary" onClick={() => setTab('accounts')}>
          {t('account.createAction')}
        </Button>
      </Empty>
    ) : (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <Space direction="vertical" size={2} align="center">
            <Typography.Text strong>{t('token.list.empty.title')}</Typography.Text>
            <Typography.Text type="secondary">{t('token.list.empty.description')}</Typography.Text>
          </Space>
        }
      >
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          {t('token.list.createAction')}
        </Button>
      </Empty>
    );

  const filterTags: Array<{ key: string; label: string; onClose: () => void }> = [];
  if (nameFilter.trim() !== '') {
    filterTags.push({
      key: 'name',
      label: `${t('common:field.name')}: ${nameFilter.trim()}`,
      onClose: () => {
        setNameFilter('');
        setNameDraft('');
      },
    });
  }
  if (quickState) {
    filterTags.push({
      key: 'state',
      label: `${t('common:field.status')}: ${
        quickState === 'enabled' ? t('sitePage.quick.enabled') : t('sitePage.quick.disabled')
      }`,
      onClose: () => setQuickState(null),
    });
  }
  if (quickBinding) {
    filterTags.push({
      key: 'binding',
      label: `${t('sitePage.quick.binding')}: ${
        quickBinding === 'bound' ? t('sitePage.quick.bound') : t('sitePage.quick.unbound')
      }`,
      onClose: () => setQuickBinding(null),
    });
  }

  return (
    <>
      <div className="mh-sk-page" aria-label={t('page.title')}>
        <header className="mh-sk-hero">
          <div className="mh-sk-hero-main">
            <div className="mh-sk-hero-topline">
              <Button
                type="text"
                size="small"
                className="mh-sk-back"
                icon={<ArrowLeftOutlined />}
                onClick={() => navigate('/upstream')}
              >
                {t('sitePage.back')}
              </Button>
              <span className="mh-sk-eyebrow">{t('sitePage.hero.eyebrow')}</span>
            </div>
            <div className="mh-sk-title-row">
              <h1>{site.name}</h1>
              <Tag className="mh-sk-platform">{site.platform}</Tag>
              <span className={`mh-sk-site-state is-${siteState}`}>
                <i />
                {businessLabel(siteState)}
              </span>
            </div>
            <div className="mh-sk-hero-meta">
              <Typography.Text
                className="mh-sk-base-url"
                copyable={{
                  text: site.baseUrl,
                  tooltips: [t('common:action.copy'), t('common:action.copied')],
                }}
              >
                {site.baseUrl}
              </Typography.Text>
              <span className="mh-sk-hero-summary">{heroSummary}</span>
            </div>
          </div>
          <div className="mh-sk-hero-actions">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={busy}
              disabled={busy}
              onClick={() => void refresh()}
            >
              {t('common:action.refresh')}
            </Button>
            <Tooltip title={site.enabled ? undefined : t('sitePage.header.siteDisabled')}>
              <span>
                <Button
                  size="small"
                  icon={<SyncOutlined />}
                  loading={syncMutation.isPending}
                  disabled={!site.enabled || syncMutation.isPending}
                  onClick={() => syncMutation.mutate()}
                >
                  {t('sitePage.header.syncAll')}
                </Button>
              </span>
            </Tooltip>
            {tab === 'keys' && site.platform === 'sub2api' ? (
              <Button
                size="small"
                icon={<AppstoreAddOutlined />}
                disabled={groupAccountId === null}
                onClick={() => setGroupCreatorOpen(true)}
              >
                {t('token.list.createByGroup')}
              </Button>
            ) : null}
            {tab === 'keys' ? (
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                onClick={openCreate}
                disabled={accounts.length === 0}
              >
                {t('token.list.createAction')}
              </Button>
            ) : null}
            {tab === 'accounts' ? (
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => setAccountFormOpen(true)}
              >
                {t('account.createAction')}
              </Button>
            ) : null}
          </div>
        </header>

        <div className="mh-sk-subnav">
          <Tabs
            className="mh-sk-tabs"
            size="small"
            activeKey={tab}
            onChange={(key) => setTab(key as TabKey)}
            items={[
              {
                key: 'keys',
                label: (
                  <span className="mh-sk-tab-label">
                    {t('sitePage.tabs.keys')}
                    <span className="mh-sk-tab-count">{totalKeyCountLabel}</span>
                  </span>
                ),
              },
              {
                key: 'accounts',
                label: (
                  <span className="mh-sk-tab-label">
                    {t('sitePage.tabs.accounts')}
                    <span className="mh-sk-tab-count">{accountCountLabel}</span>
                  </span>
                ),
              },
              { key: 'sync', label: t('sitePage.tabs.sync') },
            ]}
          />
        </div>

        {tab === 'keys' ? (
          <div className="mh-sk-layout">
            <aside className="mh-sk-accounts" aria-label={t('sitePage.filter.account')}>
              <div className="mh-sk-accounts-head">
                <span className="mh-sk-accounts-title">{t('sitePage.filter.account')}</span>
                <span className="mh-sk-accounts-count">{accountCountLabel}</span>
                <Button
                  type="text"
                  size="small"
                  icon={<PlusOutlined />}
                  aria-label={t('account.createAction')}
                  onClick={() => {
                    setTab('accounts');
                    setAccountFormOpen(true);
                  }}
                  disabled={accountsQuery.isError}
                />
              </div>
              <div className="mh-sk-account-list">
                {accounts.map((account) => {
                  const accountRows = allTokens.filter((token) => token.accountId === account.id);
                  const accountKeyCount = tokensLoading || tokensError ? null : accountRows.length;
                  const accountEnabledCount =
                    tokensLoading || tokensError
                      ? null
                      : accountRows.filter((token) => token.enabled).length;
                  const accountState = toggleBusinessState(account.enabled);
                  const active = selectedAccount?.id === account.id;
                  return (
                    <button
                      key={account.id}
                      type="button"
                      className={`mh-sk-account${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      onClick={() => selectAccount(account.id)}
                    >
                      <span className="mh-sk-account-top">
                        <span className="mh-sk-account-avatar">
                          {account.name.trim().slice(0, 1) || '#'}
                        </span>
                        <span className="mh-sk-account-name">{account.name}</span>
                        <span className="mh-sk-account-state" data-state={accountState}>
                          <i />
                          {businessLabel(accountState)}
                        </span>
                      </span>
                      <span className="mh-sk-account-stats">
                        <span>
                          <b>{formatNumber(accountKeyCount, locale)}</b>
                          <small>{t('account.table.keyCount')}</small>
                        </span>
                        <span>
                          <b>{formatNumber(accountEnabledCount, locale)}</b>
                          <small>{t('common:field.enabled')}</small>
                        </span>
                        <span>
                          <b>{formatUsd(account.balance ?? null, locale)}</b>
                          <small>{t('site.table.balanceWithUnit')}</small>
                        </span>
                      </span>
                      <span className="mh-sk-account-foot">
                        <span className="mh-sk-account-sync">
                          {account.costSyncedAt
                            ? t('account.table.costSyncedAt', {
                              time: formatDate(account.costSyncedAt, locale, timeZone),
                            })
                            : t('account.table.costUnknown')}
                        </span>
                        <RightOutlined />
                      </span>
                    </button>
                  );
                })}
              </div>
              {accounts.length > 0 ? (
                <div className="mh-sk-account-note">
                  <span className="mh-sk-account-note-icon">
                    <BulbOutlined />
                  </span>
                  <div>
                    <b>{t('sitePage.accountsRail.noteTitle')}</b>
                    <p>{t('sitePage.accountsRail.noteBody')}</p>
                  </div>
                </div>
              ) : null}
            </aside>

            <section className="mh-sk-stage">
              {(accountsQuery.isError || tokensError) ? (
                <Flex vertical gap="small" className="mh-sk-errors">
                  {accountsQuery.isError ? (
                    <ErrorAlert
                      error={accountsQuery.error}
                      onRetry={() => void accountsQuery.refetch()}
                    />
                  ) : null}
                  {tokensError ? (
                    <ErrorAlert
                      error={tokensError}
                      onRetry={() => tokenQueries.forEach((query) => void query.refetch())}
                    />
                  ) : null}
                </Flex>
              ) : null}

              {selectedAccount ? (
                <>
                  <div className="mh-sk-stage-head">
                    <div className="mh-sk-stage-ident">
                      <span className="mh-sk-account-avatar mh-sk-account-avatar-lg">
                        {selectedAccount.name.trim().slice(0, 1) || '#'}
                      </span>
                      <div className="mh-sk-stage-ident-copy">
                        <div className="mh-sk-stage-title">
                          <h2>{selectedAccount.name}</h2>
                          <span
                            className={`mh-sk-site-state is-${toggleBusinessState(selectedAccount.enabled)}`}
                          >
                            <i />
                            {businessLabel(toggleBusinessState(selectedAccount.enabled))}
                          </span>
                        </div>
                        <p className="mh-sk-stage-meta">
                          <span>
                            {selectedAccount.hasManagementCredential
                              ? t('account.credentialConfigured')
                              : t('account.credentialMissing')}
                          </span>
                          <i>·</i>
                          <span>
                            {t('sitePage.keys.group.balance', {
                              amount: formatUsd(selectedAccount.balance ?? null, locale),
                            })}
                          </span>
                          <i>·</i>
                          <span>
                            {t('sitePage.keys.group.todayCost', {
                              amount: formatUsd(selectedAccount.todayCost ?? null, locale),
                            })}
                          </span>
                          <i>·</i>
                          <span>
                            {selectedAccount.costSyncedAt
                              ? t('account.table.costSyncedAt', {
                                time: formatDateTime(
                                  selectedAccount.costSyncedAt,
                                  locale,
                                  timeZone,
                                ),
                              })
                              : t('account.table.costUnknown')}
                          </span>
                        </p>
                      </div>
                    </div>
                    <div className="mh-sk-stage-actions">
                      <Button
                        size="small"
                        type="text"
                        onClick={() => setManagementAccount(selectedAccount)}
                      >
                        {t('account.managementAction')}
                      </Button>
                      <Button
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() => openCreateFor(selectedAccount.id)}
                      >
                        {t('token.list.createAction')}
                      </Button>
                    </div>
                  </div>

                  <div className="mh-sk-listhead">
                    <div className="mh-sk-listheading">
                      <div className="mh-sk-listheading-row">
                        <h3>{t('sitePage.keys.listTitle')}</h3>
                        <span className="mh-sk-count-badge">
                          {formatNumber(orderedTokens.length, locale)}
                        </span>
                      </div>
                      <p>
                        {t('sitePage.keys.previewHint', {
                          shown: previewTokens.length,
                          total: orderedTokens.length,
                        })}
                      </p>
                    </div>
                    <div className="mh-sk-filterline">
                      <div
                        className="mh-sk-segment"
                        role="group"
                        aria-label={t('common:field.status')}
                      >
                        <button
                          type="button"
                          className={quickState === null ? 'is-active' : ''}
                          aria-pressed={quickState === null}
                          disabled={busy}
                          onClick={() => setQuickState(null)}
                        >
                          {t('sitePage.quick.all')}
                          <b>{formatNumber(selectedAccountTokens.length, locale)}</b>
                        </button>
                        <button
                          type="button"
                          className={quickState === 'enabled' ? 'is-active' : ''}
                          aria-pressed={quickState === 'enabled'}
                          disabled={busy}
                          onClick={() => setQuickState(quickState === 'enabled' ? null : 'enabled')}
                        >
                          {t('sitePage.quick.enabled')}
                          <b>{formatNumber(enabledCount, locale)}</b>
                        </button>
                        <button
                          type="button"
                          className={quickState === 'disabled' ? 'is-active' : ''}
                          aria-pressed={quickState === 'disabled'}
                          disabled={busy}
                          onClick={() => setQuickState(quickState === 'disabled' ? null : 'disabled')}
                        >
                          {t('sitePage.quick.disabled')}
                          <b>{formatNumber(selectedAccountTokens.length - enabledCount, locale)}</b>
                        </button>
                      </div>
                      <div
                        className="mh-sk-bindfilters"
                        role="group"
                        aria-label={t('sitePage.quick.binding')}
                      >
                        <span className="mh-sk-filter-label">{t('sitePage.quick.binding')}</span>
                        <button
                          type="button"
                          className={`mh-sk-chip${quickBinding === 'bound' ? ' is-active' : ''}`}
                          aria-pressed={quickBinding === 'bound'}
                          disabled={busy}
                          onClick={() => setQuickBinding(quickBinding === 'bound' ? null : 'bound')}
                        >
                          {t('sitePage.quick.bound')}
                          <b>{formatNumber(boundCount, locale)}</b>
                        </button>
                        <button
                          type="button"
                          className={`mh-sk-chip${quickBinding === 'unbound' ? ' is-active' : ''}`}
                          aria-pressed={quickBinding === 'unbound'}
                          disabled={busy}
                          onClick={() => setQuickBinding(quickBinding === 'unbound' ? null : 'unbound')}
                        >
                          {t('sitePage.quick.unbound')}
                          <b>{formatNumber(selectedAccountTokens.length - boundCount, locale)}</b>
                        </button>
                      </div>
                    </div>
                    <div className="mh-sk-listtools">
                      <Input
                        allowClear
                        size="small"
                        className="mh-sk-search"
                        prefix={<SearchOutlined />}
                        value={nameDraft}
                        placeholder={t('sitePage.filter.namePlaceholder')}
                        aria-label={t('common:field.name')}
                        onChange={(event) => {
                          const next = event.target.value;
                          setNameDraft(next);
                          setNameFilter(next.trim());
                        }}
                      />
                    </div>
                  </div>

                  {filterTags.length > 0 ? (
                    <div className="mh-sk-activefilters">
                      <div className="mh-sk-filter-tags">
                        {filterTags.map((tag) => (
                          <Tag key={tag.key} closable onClose={tag.onClose}>
                            {tag.label}
                          </Tag>
                        ))}
                      </div>
                      <Button
                        type="link"
                        size="small"
                        disabled={!hasActiveFilters || busy}
                        onClick={clearFilters}
                      >
                        {t('common:action.clearFilters')}
                      </Button>
                    </div>
                  ) : null}

                  {tokensLoading ? (
                    <div className="mh-sk-table-loading">
                      <Skeleton active paragraph={{ rows: 6 }} />
                    </div>
                  ) : selectedTokensError ? null : selectedAccountTokens.length === 0 ? (
                    <div className="mh-sk-stage-empty">{keysEmpty}</div>
                  ) : filteredTokens.length === 0 ? (
                    <div className="mh-sk-stage-empty">
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={t('common:state.noMatchTitle')}
                      >
                        <Button onClick={clearFilters}>{t('common:action.clearFilters')}</Button>
                      </Empty>
                    </div>
                  ) : (
                    <>
                      <div className="mh-sk-table-wrap">
                        <Table<UpstreamToken>
                          className="mh-sk-table"
                          rowKey="id"
                          size="small"
                          tableLayout="fixed"
                          columns={columns}
                          dataSource={previewTokens}
                          scroll={{ x: 860 }}
                          pagination={false}
                          rowClassName={(token) =>
                            `mh-sk-row${
                              modelsToken?.id === token.id || billingToken?.id === token.id
                                ? ' is-detail'
                                : ''
                            }`
                          }
                          onRow={(token) => ({
                            tabIndex: 0,
                            role: 'button',
                            'aria-label': t('sitePage.row.label', { name: token.name }),
                            onClick: (event) => {
                              // FR-UX-020: the row shortcut never hijacks a control inside the row.
                              if (isInteractiveTarget(event.target)) return;
                              setModelsToken(token);
                            },
                            onKeyDown: (event) => {
                              if (event.target !== event.currentTarget) return;
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                setModelsToken(token);
                              }
                            },
                          })}
                        />
                      </div>

                      {remainingTokens.length > 0 ? (
                        <button
                          type="button"
                          className="mh-sk-overflow"
                          onClick={() => {
                            setAllKeysSearch('');
                            setAllKeysOpen(true);
                          }}
                        >
                          <span className="mh-sk-overflow-count">+{remainingTokens.length}</span>
                          <span className="mh-sk-overflow-copy">
                            <b>
                              {t('sitePage.keys.moreTitle', { count: remainingTokens.length })}
                            </b>
                            <small>
                              {t('sitePage.keys.moreHint', {
                                enabled: remainingEnabled,
                                disabled: remainingTokens.length - remainingEnabled,
                              })}
                            </small>
                          </span>
                          <span className="mh-sk-overflow-action">
                            {t('sitePage.keys.moreAction', {
                              count: selectedAccountTokens.length,
                            })}
                            <RightOutlined />
                          </span>
                        </button>
                      ) : (
                        <div className="mh-sk-allshown">
                          <CheckOutlined />
                          {hasActiveFilters
                            ? t('sitePage.keys.filteredShown', { count: filteredTokens.length })
                            : t('sitePage.keys.allShown', { count: filteredTokens.length })}
                        </div>
                      )}
                    </>
                  )}
                </>
              ) : accountsQuery.isError ? null : (
                <div className="mh-sk-stage-empty">{keysEmpty}</div>
              )}
            </section>
          </div>
        ) : tab === 'accounts' ? (
          <AccountsTab
            site={site}
            active
            flush
            createOpen={accountFormOpen}
            onCreateOpenChange={setAccountFormOpen}
            onViewKeys={(accountId) => {
              selectAccount(accountId);
              clearFilters();
              setTab('keys');
            }}
          />
        ) : (
          <SyncTab site={site} active flush />
        )}

        <details className="mh-sk-notes">
          <summary>{t('sitePage.notes.title')}</summary>
          <ul>
            <li>{t('token.list.credentialNote')}</li>
            <li>{t('sitePage.notes.click')}</li>
            <li>{t('sitePage.notes.unknown')}</li>
            <li>{t('sitePage.notes.groups')}</li>
          </ul>
        </details>
      </div>

      {selectedAccount ? (
        <Drawer
          open={allKeysOpen}
          onClose={() => {
            setAllKeysOpen(false);
            setAllKeysSearch('');
          }}
          width="min(980px, 100vw)"
          rootClassName="mh-sk-drawer"
          title={(
            <div className="mh-sk-drawer-title">
              <span>{t('sitePage.drawer.eyebrow')}</span>
              <strong>{t('sitePage.drawer.title')}</strong>
            </div>
          )}
        >
          <div className="mh-sk-drawer-body">
            <div className="mh-sk-drawer-meta">
              <p>
                {selectedAccount.name}
                <span>·</span>
                {t('sitePage.keys.group.summary', {
                  count: formatNumber(selectedAccountTokens.length, locale),
                  enabled: formatNumber(enabledCount, locale),
                })}
              </p>
              <span className="mh-sk-drawer-total">
                {t('sitePage.toolbar.count', {
                  count: formatNumber(drawerTokens.length, locale),
                })}
              </span>
            </div>
            <div className="mh-sk-drawer-tools">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                className="mh-sk-drawer-search"
                value={allKeysSearch}
                placeholder={t('sitePage.drawer.searchPlaceholder')}
                aria-label={t('sitePage.drawer.searchPlaceholder')}
                onChange={(event) => setAllKeysSearch(event.target.value)}
              />
              <Button
                size="small"
                icon={<PlusOutlined />}
                onClick={() => {
                  setAllKeysOpen(false);
                  openCreateFor(selectedAccount.id);
                }}
              >
                {t('token.list.createAction')}
              </Button>
            </div>
            <Table<UpstreamToken>
              className="mh-sk-table mh-sk-drawer-table"
              rowKey="id"
              size="small"
              tableLayout="fixed"
              columns={columns}
              dataSource={drawerTokens}
              scroll={{ x: 860 }}
              pagination={false}
              locale={{ emptyText: t('common:state.noMatchTitle') }}
              rowClassName={(token) =>
                `mh-sk-row${
                  modelsToken?.id === token.id || billingToken?.id === token.id
                    ? ' is-detail'
                    : ''
                }`
              }
              onRow={(token) => ({
                tabIndex: 0,
                role: 'button',
                'aria-label': t('sitePage.row.label', { name: token.name }),
                onClick: (event) => {
                  if (isInteractiveTarget(event.target)) return;
                  setModelsToken(token);
                },
                onKeyDown: (event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setModelsToken(token);
                  }
                },
              })}
            />
          </div>
        </Drawer>
      ) : null}

      <TokenFormModal
        open={formOpen}
        accountId={formAccountId}
        platform={site.platform}
        token={editingToken}
        onClose={() => {
          setFormOpen(false);
          setEditingToken(null);
        }}
      />
      <TokenModelsDrawer token={modelsToken} onClose={() => setModelsToken(null)} />
      <TokenBillingDrawer token={billingToken} onClose={() => setBillingToken(null)} />
      <TokenSecretModal token={secretToken} onClose={() => setSecretToken(null)} />
      <KeyGroupCreatorModal
        open={groupCreatorOpen}
        accountId={groupAccountId ?? 0}
        accountName={accounts.find((account) => account.id === groupAccountId)?.name ?? ''}
        onClose={() => {
          setGroupCreatorOpen(false);
          invalidateUpstreamSurface(queryClient, groupAccountId ?? undefined);
        }}
      />
      <AccountManagementDrawer
        account={liveManagementAccount}
        site={site}
        onClose={() => setManagementAccount(null)}
      />
    </>
  );
}

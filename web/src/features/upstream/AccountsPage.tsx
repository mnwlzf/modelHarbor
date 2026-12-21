import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  App,
  Button,
  Dropdown,
  Empty,
  Flex,
  Input,
  Modal,
  Pagination,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { MenuProps, TableColumnsType } from 'antd';
import {
  AppstoreAddOutlined,
  MoreOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { Account, Site, SyncResponse, UpstreamToken } from '@/api/types';
import {
  DASH,
  formatDate,
  formatDateTime,
  formatNumber,
  formatRate,
  formatUsd,
  formatUsdValue,
  sumCompleteUsd,
} from '@/lib/format';
import { businessColor, businessLabel, enumLabel, toggleBusinessState } from '@/lib/status';
import { useRuntime } from '@/app/runtime';
import { AccountFormModal } from './AccountFormModal';
import { AccountManagementDrawer } from './AccountManagementDrawer';
import { KeyGroupCreatorModal } from './KeyGroupCreatorModal';
import { SyncResultAlert } from './SyncResultAlert';
import { TokenBillingDrawer } from './TokenBillingDrawer';
import { TokenFormModal } from './TokenFormModal';
import { TokenModelsDrawer } from './TokenModelsDrawer';
import { TokenSecretModal } from './TokenSecretModal';
import { tokenGroupDeleted, tokenUpstreamBound } from './management-display';
import {
  ErrorAlert,
  errorToastText,
  invalidateUpstreamSurface,
  mergeAccountTokenCache,
  upstreamLocale,
  upstreamQueryKeys,
  UpstreamStatStrip,
} from './shared';
import { keyPageSizeForHeight, LEDGER_PAGE_SIZE } from './account-page-size';
import { isInteractiveTarget } from './row-target';
import './site-keys.css';
import './upstream-split.css';

// FR-UI-012: accounts are a first-class surface across all sites. The workbench view
// keeps the selected account's keys in reach; the ledger view makes accounts themselves
// comparable. The two views are one page, switched explicitly and kept in the URL.

type AccountView = 'workbench' | 'ledger';
type QuickState = 'enabled' | 'disabled' | null;
type QuickBinding = 'bound' | 'unbound' | null;
type AccountStateFilter = 'all' | 'enabled' | 'disabled';

function accountInitial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || '#';
}

function useKeyPageSize(): number {
  const [size, setSize] = useState(() => keyPageSizeForHeight(window.innerHeight));
  useEffect(() => {
    const onResize = () => {
      const next = keyPageSizeForHeight(window.innerHeight);
      setSize((previous) => (previous === next ? previous : next));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

export default function AccountsPage() {
  const { t, i18n } = useTranslation(['upstream', 'common']);
  const locale = upstreamLocale(i18n.resolvedLanguage ?? i18n.language);
  const { timeZone } = useRuntime();
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedView = searchParams.get('view');
  const view: AccountView = requestedView === 'ledger' ? 'ledger' : 'workbench';
  const siteParam = searchParams.get('site');
  const accountParam = searchParams.get('account');
  const keyPageSize = useKeyPageSize();

  const [accountQuery, setAccountQuery] = useState('');
  const [accountStateFilter, setAccountStateFilter] = useState<AccountStateFilter>('all');
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(() =>
    accountParam && /^\d+$/.test(accountParam) ? Number(accountParam) : null,
  );
  const [ledgerPage, setLedgerPage] = useState(1);
  const [keyPage, setKeyPage] = useState(1);
  const [tokenQuery, setTokenQuery] = useState('');
  const [quickState, setQuickState] = useState<QuickState>(null);
  const [quickBinding, setQuickBinding] = useState<QuickBinding>(null);

  const [tokenFormOpen, setTokenFormOpen] = useState(false);
  const [formAccountId, setFormAccountId] = useState<number>(0);
  // Selected rows are tracked by id and resolved from the latest list data, so a drawer
  // reopened while a write/refetch is in flight still shows the saved value (FR-UI-012).
  const [editingTokenId, setEditingTokenId] = useState<number | null>(null);
  const [modelsTokenId, setModelsTokenId] = useState<number | null>(null);
  const [billingTokenId, setBillingTokenId] = useState<number | null>(null);
  const [secretTokenId, setSecretTokenId] = useState<number | null>(null);
  const [groupCreatorOpen, setGroupCreatorOpen] = useState(false);
  const [managementAccount, setManagementAccount] = useState<Account | null>(null);
  const [accountForm, setAccountForm] = useState<{ site: Site; account: Account | null } | null>(null);
  const [pickSiteOpen, setPickSiteOpen] = useState(false);
  const [newAccountSiteId, setNewAccountSiteId] = useState<number | null>(null);
  const [lastSync, setLastSync] = useState<SyncResponse | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);

  const sitesQuery = useQuery({ queryKey: upstreamQueryKeys.sites, queryFn: api.listSites });
  const sites = sitesQuery.data?.sites ?? [];
  const siteById = useMemo(() => new Map(sites.map((site) => [site.id, site])), [sites]);

  // The API lists accounts per site. Fetch all site account lists in parallel and merge
  // them here; an account cannot be addressed globally by the backend yet.
  const accountQueries = useQueries({
    queries: sites.map((site) => ({
      queryKey: upstreamQueryKeys.siteAccounts(site.id),
      queryFn: () => api.listAccounts(site.id),
      enabled: sitesQuery.isSuccess,
    })),
  });
  const accounts = useMemo(() => {
    const rows: Account[] = [];
    accountQueries.forEach((query, index) => {
      const site = sites[index];
      for (const account of query.data?.accounts ?? []) {
        rows.push({ ...account, siteName: account.siteName ?? site?.name });
      }
    });
    return rows;
  }, [accountQueries, sites]);
  const accountsLoading = sitesQuery.isLoading || accountQueries.some((query) => query.isLoading);
  const accountsFetching = sitesQuery.isFetching || accountQueries.some((query) => query.isFetching);
  const accountsError = sitesQuery.error ?? accountQueries.find((query) => query.isError)?.error ?? null;
  const accountsReady =
    sitesQuery.isSuccess
    && siteById.size === sites.length
    && accountQueries.length === sites.length
    && accountQueries.every((query) => query.isSuccess);

  const tokenQueries = useQueries({
    queries: accounts.map((account) => ({
      queryKey: upstreamQueryKeys.accountTokens(account.id),
      queryFn: () => api.listTokens(account.id),
    })),
  });
  const tokensLoading = tokenQueries.some((query) => query.isLoading);
  const tokensFetching = tokenQueries.some((query) => query.isFetching);
  const tokensError = tokenQueries.find((query) => query.isError)?.error ?? null;
  const tokensReady = accountsReady && tokenQueries.length === accounts.length
    && tokenQueries.every((query) => query.isSuccess);

  const allTokens = useMemo(() => {
    const rows: UpstreamToken[] = [];
    tokenQueries.forEach((query, index) => {
      const account = accounts[index];
      if (!account) return;
      const site = siteById.get(account.siteId);
      for (const token of query.data?.tokens ?? []) {
        rows.push({
          ...token,
          accountName: token.accountName ?? account.name,
          accountId: token.accountId ?? account.id,
          siteId: token.siteId ?? account.siteId,
          siteName: token.siteName ?? account.siteName,
          platform: token.platform ?? site?.platform,
        });
      }
    });
    return rows;
  }, [accounts, siteById, tokenQueries]);
  const tokenById = useMemo(() => new Map(allTokens.map((token) => [token.id, token])), [allTokens]);
  const editingToken = editingTokenId === null ? null : tokenById.get(editingTokenId) ?? null;
  const modelsToken = modelsTokenId === null ? null : tokenById.get(modelsTokenId) ?? null;
  const billingToken = billingTokenId === null ? null : tokenById.get(billingTokenId) ?? null;
  const secretToken = secretTokenId === null ? null : tokenById.get(secretTokenId) ?? null;

  const tokenStatsByAccount = useMemo(() => {
    const map = new Map<number, { total: number; enabled: number }>();
    accounts.forEach((account, index) => {
      const query = tokenQueries[index];
      if (!query?.isSuccess) return;
      const rows = query.data?.tokens ?? [];
      map.set(account.id, { total: rows.length, enabled: rows.filter((token) => token.enabled).length });
    });
    return map;
  }, [accounts, tokenQueries]);

  const sortedAccounts = useMemo(
    () => [...accounts].sort((left, right) => {
      const leftCount = tokenStatsByAccount.get(left.id)?.total;
      const rightCount = tokenStatsByAccount.get(right.id)?.total;
      if (leftCount === undefined && rightCount === undefined) return left.id - right.id;
      if (leftCount === undefined) return 1;
      if (rightCount === undefined) return -1;
      return rightCount - leftCount || left.id - right.id;
    }),
    [accounts, tokenStatsByAccount],
  );

  const siteFilter = siteParam && sites.some((site) => String(site.id) === siteParam)
    ? Number(siteParam)
    : null;
  const filteredAccounts = useMemo(() => {
    const needle = accountQuery.trim().toLowerCase();
    return sortedAccounts.filter((account) => {
      if (siteFilter !== null && account.siteId !== siteFilter) return false;
      if (accountStateFilter === 'enabled' && !account.enabled) return false;
      if (accountStateFilter === 'disabled' && account.enabled) return false;
      if (!needle) return true;
      return [account.name, account.siteName ?? '', String(account.id)]
        .some((value) => value.toLowerCase().includes(needle));
    });
  }, [accountQuery, accountStateFilter, siteFilter, sortedAccounts]);

  const selectedAccount = filteredAccounts.find((account) => account.id === selectedAccountId)
    ?? filteredAccounts[0]
    ?? null;
  const activeAccountId = selectedAccount?.id ?? null;
  const selectedAccountSite = selectedAccount ? siteById.get(selectedAccount.siteId) : undefined;
  const selectedAccountTokens = useMemo(
    () => (selectedAccount ? allTokens.filter((token) => token.accountId === selectedAccount.id) : []),
    [allTokens, selectedAccount],
  );

  const updateParams = (mutate: (next: URLSearchParams) => void) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      mutate(next);
      return next;
    }, { replace: true });
  };

  // Keep the focused account reachable by URL after a fallback selection.
  // Normalise default view/account before paint. Keeping this in a layout effect avoids
  // a late setSearchParams racing a click on the sidebar immediately after this page mounts.
  useLayoutEffect(() => {
    if (view !== 'workbench' || activeAccountId === null || !tokensReady) return;
    if (selectedAccountId !== activeAccountId) setSelectedAccountId(activeAccountId);
    if (accountParam !== String(activeAccountId) || requestedView !== 'workbench') {
      updateParams((next) => {
        next.set('view', 'workbench');
        next.set('account', String(activeAccountId));
      });
    }
  }, [accountParam, activeAccountId, requestedView, selectedAccountId, tokensReady, view]);

  useEffect(() => {
    setLedgerPage(1);
  }, [accountQuery, accountStateFilter, siteFilter]);

  useEffect(() => {
    setKeyPage(1);
  }, [activeAccountId, quickBinding, quickState, tokenQuery]);

  const filteredTokens = useMemo(() => {
    const needle = tokenQuery.trim().toLowerCase();
    return selectedAccountTokens.filter((token) => {
      if (needle && !token.name.toLowerCase().includes(needle)) return false;
      if (quickState === 'enabled' && !token.enabled) return false;
      if (quickState === 'disabled' && token.enabled) return false;
      if (quickBinding === 'bound' && !tokenUpstreamBound(token)) return false;
      if (quickBinding === 'unbound' && tokenUpstreamBound(token)) return false;
      return true;
    });
  }, [quickBinding, quickState, selectedAccountTokens, tokenQuery]);

  // Default keys stay first so turning a key on never makes the list jump.
  const orderedTokens = useMemo(
    () => [...filteredTokens].sort(
      (left, right) => Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)),
    ),
    [filteredTokens],
  );
  const keyPageCount = Math.max(1, Math.ceil(orderedTokens.length / keyPageSize));
  const safeKeyPage = Math.min(Math.max(1, keyPage), keyPageCount);
  const pagedTokens = orderedTokens.slice((safeKeyPage - 1) * keyPageSize, safeKeyPage * keyPageSize);

  const ledgerPageCount = Math.max(1, Math.ceil(filteredAccounts.length / LEDGER_PAGE_SIZE));
  const safeLedgerPage = Math.min(Math.max(1, ledgerPage), ledgerPageCount);
  const pagedAccounts = filteredAccounts.slice(
    (safeLedgerPage - 1) * LEDGER_PAGE_SIZE,
    safeLedgerPage * LEDGER_PAGE_SIZE,
  );

  const hasKeyFilters = tokenQuery.trim() !== '' || quickState !== null || quickBinding !== null;
  const hasAccountFilters = accountQuery.trim() !== '' || accountStateFilter !== 'all' || siteFilter !== null;
  const enabledCount = selectedAccountTokens.filter((token) => token.enabled).length;
  const boundCount = selectedAccountTokens.filter((token) => tokenUpstreamBound(token)).length;
  const tokensByAccountCounts = selectedAccount
    ? tokenStatsByAccount.get(selectedAccount.id) ?? null
    : null;

  const accountsCountLabel = accountsReady ? formatNumber(accounts.length, locale) : DASH;
  const totalKeyCountLabel = tokensReady ? formatNumber(allTokens.length, locale) : DASH;
  const totalEnabledLabel = tokensReady
    ? formatNumber(allTokens.filter((token) => token.enabled).length, locale)
    : DASH;
  const credentialCount = accountsReady
    ? accounts.filter((account) => account.hasManagementCredential).length
    : null;
  const totalTodayCost = accountsReady
    ? sumCompleteUsd(accounts.map((account) => account.todayCost ?? null))
    : null;
  const totalKeyCountRaw = tokensReady ? allTokens.length : null;
  const totalEnabledRaw = tokensReady ? allTokens.filter((token) => token.enabled).length : null;

  const statsItems = [
    {
      key: 'accounts',
      label: t('accountsPage.summary.accounts'),
      value: accountsCountLabel,
      note: accountsReady ? t('accountsPage.summary.accountsNote', { count: formatNumber(sites.length, locale) }) : undefined,
    },
    {
      key: 'tokens',
      label: t('accountsPage.summary.tokens'),
      value: totalKeyCountLabel,
      note: totalKeyCountRaw !== null && totalEnabledRaw !== null
        ? t('accountsPage.summary.tokensNote', {
            enabled: formatNumber(totalEnabledRaw, locale),
            disabled: formatNumber(totalKeyCountRaw - totalEnabledRaw, locale),
          })
        : undefined,
    },
    {
      key: 'credentials',
      label: t('account.table.credential'),
      value: credentialCount === null
        ? DASH
        : `${formatNumber(credentialCount, locale)} / ${formatNumber(accounts.length, locale)}`,
      note: accountsReady ? t('accountsPage.summary.credentialsNote') : undefined,
    },
    {
      key: 'todayCost',
      label: t('accountsPage.summary.todayCost'),
      hint: t('accountsPage.summary.todayCostHint'),
      value: <span className="mh-us-strip-cost">{formatUsd(totalTodayCost, locale)}</span>,
      note: t('accountsPage.summary.todayCostNote'),
    },
  ];

  const toggleTokenMutation = useMutation({
    mutationFn: (token: UpstreamToken) => api.setTokenEnabled(token.id, !token.enabled),
    onSuccess: (result) => {
      mergeAccountTokenCache(queryClient, result.token);
      invalidateUpstreamSurface(queryClient);
      message.success(t('token.message.localOnly'));
    },
    onError: (error) => message.error(errorToastText(error)),
  });

  const deleteTokenMutation = useMutation({
    mutationFn: (tokenId: number) => api.deleteToken(tokenId),
    onSuccess: () => {
      invalidateUpstreamSurface(queryClient);
      message.success(t('common:message.deleted'));
    },
    onError: (error) => message.error(errorToastText(error)),
  });

  const accountToggleMutation = useMutation({
    mutationFn: (account: Account) => api.updateAccount(account.id, {
      name: account.name,
      enabled: !account.enabled,
    }),
    onSuccess: () => {
      invalidateUpstreamSurface(queryClient);
      message.success(t('common:message.saved'));
    },
    onError: (error) => message.error(errorToastText(error)),
  });

  const accountDeleteMutation = useMutation({
    mutationFn: (accountId: number) => api.deleteAccount(accountId),
    onSuccess: () => {
      invalidateUpstreamSurface(queryClient);
      message.success(t('common:message.deleted'));
    },
    onError: (error) => message.error(errorToastText(error)),
  });

  const syncAllMutation = useMutation({
    mutationFn: () => api.syncAll(),
    onSuccess: (result) => {
      setLastSync(result);
      invalidateUpstreamSurface(queryClient);
    },
    onError: (error) => message.error(errorToastText(error)),
  });

  const busy = accountsFetching || tokensFetching || syncAllMutation.isPending;
  const reloadUpstream = () => {
    void queryClient.invalidateQueries({ queryKey: ['sites'] });
    void queryClient.invalidateQueries({ queryKey: ['site-accounts'] });
    void queryClient.invalidateQueries({ queryKey: ['account-tokens'] });
  };

  const changeView = (next: AccountView) => {
    updateParams((params) => {
      if (next === 'ledger') {
        params.set('view', 'ledger');
        params.delete('account');
      } else {
        params.set('view', 'workbench');
        if (activeAccountId !== null) params.set('account', String(activeAccountId));
      }
    });
    if (next === 'workbench') setAccountStateFilter('all');
  };

  const selectAccount = (accountId: number) => {
    setSelectedAccountId(accountId);
    updateParams((params) => params.set('account', String(accountId)));
  };

  // FR-UX-020: the chevron is a real "open this account" control. Selecting a
  // card already swaps the stage; on stacked layouts the stage sits below the
  // account grid, so bring it into view and move focus there as well.
  const openAccount = (accountId: number) => {
    selectAccount(accountId);
    requestAnimationFrame(() => {
      const stage = stageRef.current;
      if (!stage) return;
      const { top, bottom } = stage.getBoundingClientRect();
      const scroller = stage.closest('.mh-sk-page');
      const visibleTop = scroller?.getBoundingClientRect().top ?? 0;
      const visibleBottom = Math.min(window.innerHeight, scroller?.getBoundingClientRect().bottom ?? window.innerHeight);
      if (top < visibleTop || bottom > visibleBottom) {
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        stage.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
      }
      stage.focus({ preventScroll: true });
    });
  };

  const openAccountFromLedger = (account: Account) => {
    setSelectedAccountId(account.id);
    setAccountStateFilter('all');
    setTokenQuery('');
    setQuickState(null);
    setQuickBinding(null);
    setKeyPage(1);
    updateParams((params) => {
      params.set('view', 'workbench');
      params.set('account', String(account.id));
    });
  };

  const clearAccountFilters = () => {
    setAccountQuery('');
    setAccountStateFilter('all');
    setLedgerPage(1);
    updateParams((params) => params.delete('site'));
  };

  const clearKeyFilters = () => {
    setTokenQuery('');
    setQuickState(null);
    setQuickBinding(null);
    setKeyPage(1);
  };

  const openCreateToken = () => {
    if (!selectedAccount) return;
    setEditingTokenId(null);
    setFormAccountId(selectedAccount.id);
    setTokenFormOpen(true);
  };

  const openEditToken = (token: UpstreamToken) => {
    setEditingTokenId(token.id);
    setFormAccountId(token.accountId ?? selectedAccount?.id ?? 0);
    setTokenFormOpen(true);
  };

  const confirmDeleteToken = (token: UpstreamToken) => {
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
          await deleteTokenMutation.mutateAsync(token.id);
        } catch {
          // the mutation's onError toast reports the failure
        }
      },
    });
  };

  const openCreateAccount = () => {
    if (sites.length === 0) return;
    if (sites.length === 1) {
      setAccountForm({ site: sites[0], account: null });
      return;
    }
    setNewAccountSiteId(selectedAccount?.siteId ?? sites[0].id);
    setPickSiteOpen(true);
  };

  const confirmCreateAccountSite = () => {
    const site = newAccountSiteId === null ? undefined : siteById.get(newAccountSiteId);
    if (!site) return;
    setPickSiteOpen(false);
    setAccountForm({ site, account: null });
  };

  const openEditAccount = (account: Account) => {
    const site = siteById.get(account.siteId);
    if (!site) return;
    setAccountForm({ site, account });
  };

  const confirmDeleteAccount = (account: Account) => {
    modal.confirm({
      title: t('account.delete.title'),
      content: t('account.delete.content', { name: account.name }),
      okText: t('common:action.delete'),
      cancelText: t('common:action.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await accountDeleteMutation.mutateAsync(account.id);
        } catch {
          // the mutation's onError toast reports the failure
        }
      },
    });
  };

  const accountMenuItems = (account: Account): MenuProps['items'] => [
    { key: 'edit', label: t('common:action.edit'), onClick: () => openEditAccount(account) },
    {
      key: 'toggle',
      label: account.enabled ? t('common:action.disable') : t('common:action.enable'),
      onClick: () => accountToggleMutation.mutate(account),
    },
    { type: 'divider' },
    {
      key: 'delete',
      label: t('common:action.delete'),
      danger: true,
      onClick: () => confirmDeleteAccount(account),
    },
  ];

  const tokenMenuItems = (token: UpstreamToken): MenuProps['items'] => [
    { key: 'reveal', label: t('token.actions.reveal'), onClick: () => setSecretTokenId(token.id) },
    { key: 'edit', label: t('common:action.edit'), onClick: () => openEditToken(token) },
    {
      key: 'delete',
      label: t('common:action.delete'),
      danger: true,
      onClick: () => confirmDeleteToken(token),
    },
  ];

  const tokenActions = (token: UpstreamToken) => (
    <Space size={2} align="center" className="mh-sk-actions" data-row-action="true">
      <Button type="text" size="small" onClick={() => setModelsTokenId(token.id)}>
        {t('token.actions.models')}
      </Button>
      <Button type="text" size="small" onClick={() => setBillingTokenId(token.id)}>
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

  const columns: TableColumnsType<UpstreamToken> = [
    {
      title: t('sitePage.table.key'),
      dataIndex: 'name',
      key: 'name',
      // FR-UI-012: give the freed width to the group column; long names still keep
      // their full text in the hover tooltip.
      width: 150,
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
      // FR-UI-012: group names wrap instead of clipping; the column is wider than the
      // old 102px and takes the width the key column no longer needs.
      width: 152,
      render: (_, token) => {
        if (!token.groupName && (token.groupId === null || token.groupId === undefined)) {
          return <span className="mh-sk-dash">{DASH}</span>;
        }
        const deleted = tokenGroupDeleted(token);
        return (
          <Tooltip title={token.groupName || (deleted ? t('token.table.groupDeletedHint') : undefined)}>
            <span className={`mh-sk-groupcell${deleted ? ' is-deleted' : ''}`}>
              <span className="mh-sk-groupname">
                {token.groupName || `#${formatNumber(token.groupId ?? null, locale)}`}
              </span>
              {deleted ? (
                <Tag color="error" className="mh-sk-groupdel">
                  {t('token.table.groupDeleted')}
                </Tag>
              ) : token.groupRate !== null && token.groupRate !== undefined ? (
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
        if (
          token.quota === null
          || token.quota === undefined
          || token.quota <= 0
          || token.quotaUsed === null
          || token.quotaUsed === undefined
        ) {
          return <span className="mh-sk-numeric">{quotaText(token)}</span>;
        }
        const percent = Math.max(0, Math.min(100, (token.quotaUsed / token.quota) * 100));
        return (
          <div className="mh-sk-quota">
            <span className="mh-sk-numeric">{quotaText(token)}</span>
            <span className="mh-sk-quota-track" aria-hidden="true">
              <i style={{ width: `${percent.toFixed(1)}%` }} />
            </span>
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
        const pending = toggleTokenMutation.isPending && toggleTokenMutation.variables?.id === token.id;
        return (
          <Space size="small" align="center" className="mh-sk-statecell">
            <span className="mh-sk-status">
              <i className={`mh-sk-dot is-${businessColor(state)}`} />
              {businessLabel(state)}
            </span>
            <Tooltip title={t('token.table.toggleHint')}>
              <Switch
                size="small"
                checked={token.enabled}
                loading={pending}
                disabled={pending}
                onChange={() => toggleTokenMutation.mutate(token)}
                aria-label={t('token.table.toggleAria', { name: token.name })}
              />
            </Tooltip>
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

  const ledgerColumns: TableColumnsType<Account> = [
    {
      title: t('accountsPage.ledger.account'),
      key: 'account',
      render: (_, account) => (
        <div className="mh-us-account-cell">
          <span className="mh-us-account-avatar" aria-hidden="true">{accountInitial(account.name)}</span>
          <div className="mh-us-account-copy">
            <strong title={account.name}>{account.name}</strong>
            <small>
              {account.siteName ?? siteById.get(account.siteId)?.name ?? DASH}
              {' · '}
              {siteById.get(account.siteId)?.platform ?? DASH}
            </small>
          </div>
        </div>
      ),
    },
    {
      title: t('account.table.credential'),
      key: 'credential',
      width: 110,
      render: (_, account) => (
        <span className={`mh-us-credential${account.hasManagementCredential ? '' : ' is-missing'}`}>
          {account.hasManagementCredential ? t('account.credentialConfigured') : t('account.credentialMissing')}
        </span>
      ),
    },
    {
      title: t('account.table.balanceCost'),
      key: 'balanceCost',
      width: 196,
      align: 'right',
      render: (_, account) => (
        <div className="mh-us-ledger-amounts">
          <span className="mh-dp-numeric">{formatUsd(account.balance ?? null, locale)}</span>
          <small>{t('accountsPage.ledger.todayCost', { amount: formatUsd(account.todayCost ?? null, locale) })}</small>
        </div>
      ),
    },
    {
      title: t('account.table.keyCount'),
      key: 'keyCount',
      width: 180,
      align: 'right',
      render: (_, account) => {
        const counts = tokenStatsByAccount.get(account.id);
        return counts ? (
          <span className="mh-dp-numeric">
            {t('accountsPage.ledger.keySummary', {
              total: formatNumber(counts.total, locale),
              enabled: formatNumber(counts.enabled, locale),
              disabled: formatNumber(counts.total - counts.enabled, locale),
            })}
          </span>
        ) : <span className="mh-dp-numeric">{DASH}</span>;
      },
    },
    {
      title: t('site.table.snapshotAt'),
      key: 'costSyncedAt',
      width: 160,
      render: (_, account) => timeCell(account.costSyncedAt),
    },
    {
      title: t('common:field.status'),
      key: 'status',
      width: 84,
      render: (_, account) => {
        const state = toggleBusinessState(account.enabled);
        return <Tag color={businessColor(state)} className="m-0">{businessLabel(state)}</Tag>;
      },
    },
    {
      title: t('common:field.actions'),
      key: 'actions',
      width: 205,
      align: 'right',
      render: (_, account) => (
        <Space size={3} align="center" className="mh-us-ledger-actions">
          <Button type="text" size="small" onClick={() => openAccountFromLedger(account)}>
            {t('account.viewKeysAction')}
          </Button>
          <Button type="text" size="small" onClick={() => setManagementAccount(account)}>
            {t('account.managementAction')}
          </Button>
          <Dropdown trigger={['click']} menu={{ items: accountMenuItems(account) }}>
            <Button
              type="text"
              size="small"
              icon={<MoreOutlined />}
              aria-label={t('accountsPage.ledger.moreActions', { name: account.name })}
            />
          </Dropdown>
        </Space>
      ),
    },
  ];

  if (accountsLoading) {
    return (
      <Flex vertical gap="middle" className="mh-sk-page mh-us-page mh-ac-page">
        <div className="mh-sk-state-card">
          <Skeleton active paragraph={{ rows: 7 }} />
        </div>
      </Flex>
    );
  }

  const liveManagementAccount = managementAccount
    ? accounts.find((account) => account.id === managementAccount.id) ?? managementAccount
    : null;
  const liveManagementSite = liveManagementAccount
    ? siteById.get(liveManagementAccount.siteId)
    : undefined;

  const keysEmpty = !selectedAccount ? (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={2} align="center">
          <Typography.Text strong>{t('account.empty.title')}</Typography.Text>
          <Typography.Text type="secondary">{t('account.empty.description')}</Typography.Text>
        </Space>
      }
    >
      <Button type="primary" icon={<PlusOutlined />} onClick={openCreateAccount} disabled={sites.length === 0}>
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
      <Button type="primary" icon={<PlusOutlined />} onClick={openCreateToken}>
        {t('token.list.createAction')}
      </Button>
    </Empty>
  );

  const filterTags: Array<{ key: string; label: string; onClose: () => void }> = [];
  if (tokenQuery.trim() !== '') {
    filterTags.push({
      key: 'name',
      label: `${t('common:field.name')}: ${tokenQuery.trim()}`,
      onClose: () => setTokenQuery(''),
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

  const keyRangeStart = orderedTokens.length ? (safeKeyPage - 1) * keyPageSize + 1 : 0;
  const keyRangeEnd = Math.min(safeKeyPage * keyPageSize, orderedTokens.length);
  const ledgerRangeStart = filteredAccounts.length ? (safeLedgerPage - 1) * LEDGER_PAGE_SIZE + 1 : 0;
  const ledgerRangeEnd = Math.min(safeLedgerPage * LEDGER_PAGE_SIZE, filteredAccounts.length);

  return (
    <>
      <Flex vertical gap="middle" className="mh-sk-page mh-us-page mh-ac-page" aria-label={t('accountsPage.title')}>
        <header className="mh-us-hero">
          <div className="mh-us-hero-copy">
            <div className="mh-us-hero-topline">
              <span className="mh-us-eyebrow">{t('accountsPage.eyebrow')}</span>
              <div className="mh-us-title-row">
                <h1>{t('accountsPage.title')}</h1>
                <span className="mh-us-count">
                  {t('accountsPage.counts.accounts', { count: accountsCountLabel })}
                </span>
                <span className="mh-us-count is-muted">
                  {t('accountsPage.counts.keys', { count: totalKeyCountLabel })}
                </span>
              </div>
            </div>
            <p className="mh-us-lead">{t('accountsPage.lead')}</p>
          </div>
          <div className="mh-us-hero-actions">
            <div className="mh-us-view-switch" role="group" aria-label={t('accountsPage.viewSwitchLabel')}>
              <Segmented<AccountView>
                size="small"
                value={view}
                onChange={changeView}
                options={[
                  { value: 'workbench', label: t('accountsPage.views.workbench') },
                  { value: 'ledger', label: t('accountsPage.views.ledger') },
                ]}
              />
            </div>
            <Button
              size="small"
              icon={<SyncOutlined />}
              loading={syncAllMutation.isPending}
              disabled={syncAllMutation.isPending}
              onClick={() => {
                setLastSync(null);
                syncAllMutation.mutate();
              }}
            >
              {t('sitePage.header.syncAll')}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateAccount}
              disabled={sites.length === 0}
            >
              {t('account.createAction')}
            </Button>
          </div>
        </header>

        <UpstreamStatStrip items={statsItems} ariaLabel={t('accountsPage.summary.label')} />

        {lastSync ? <SyncResultAlert result={lastSync} onClose={() => setLastSync(null)} /> : null}
        {accountsError || tokensError ? (
          <ErrorAlert error={accountsError ?? tokensError} onRetry={reloadUpstream} />
        ) : null}

        {view === 'ledger' ? (
          <>
            <section className="mh-dp-filters mh-us-ledger-filters">
              <div className="mh-us-ledger-toolbar">
                <Input
                  allowClear
                  size="small"
                  prefix={<SearchOutlined />}
                  value={accountQuery}
                  placeholder={t('accountsPage.ledger.searchPlaceholder')}
                  aria-label={t('accountsPage.ledger.searchAria')}
                  onChange={(event) => setAccountQuery(event.target.value)}
                />
                <Select<string>
                  size="small"
                  value={siteFilter === null ? 'all' : String(siteFilter)}
                  aria-label={t('accountsPage.ledger.siteFilterAria')}
                  options={[
                    { value: 'all', label: t('accountsPage.ledger.allSites') },
                    ...sites.map((site) => ({ value: String(site.id), label: site.name })),
                  ]}
                  onChange={(value) => updateParams((params) => {
                    if (value === 'all') params.delete('site');
                    else params.set('site', value);
                  })}
                />
                <Segmented<AccountStateFilter>
                  size="small"
                  value={accountStateFilter}
                  onChange={setAccountStateFilter}
                  options={[
                    { value: 'all', label: t('accountsPage.ledger.allAccounts') },
                    { value: 'enabled', label: t('sitePage.quick.enabled') },
                    { value: 'disabled', label: t('sitePage.quick.disabled') },
                  ]}
                />
                {hasAccountFilters ? (
                  <Button type="link" size="small" onClick={clearAccountFilters}>
                    {t('common:action.clearFilters')}
                  </Button>
                ) : null}
                <span className="mh-us-ledger-count">
                  {t('accountsPage.ledger.count', {
                    visible: formatNumber(filteredAccounts.length, locale),
                    total: formatNumber(accounts.length, locale),
                  })}
                </span>
              </div>
            </section>

            <section className="mh-dp-panel mh-us-ledger-panel">
              {filteredAccounts.length === 0 ? (
                <div className="mh-us-empty">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t('common:state.noMatchTitle')}
                  >
                    {hasAccountFilters ? (
                      <Button size="small" onClick={clearAccountFilters}>
                        {t('common:action.clearFilters')}
                      </Button>
                    ) : (
                      <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreateAccount}>
                        {t('account.createAction')}
                      </Button>
                    )}
                  </Empty>
                </div>
              ) : (
                <>
                  <Table<Account>
                    className="mh-sk-table mh-us-ledger-table"
                    rowKey="id"
                    size="small"
                    tableLayout="fixed"
                    columns={ledgerColumns}
                    dataSource={pagedAccounts}
                    scroll={{ x: 1080 }}
                    loading={busy && !accountsReady}
                    pagination={false}
                  />
                  <div className="mh-us-pager">
                    <span>
                      {t('accountsPage.range', {
                        start: formatNumber(ledgerRangeStart, locale),
                        end: formatNumber(ledgerRangeEnd, locale),
                        total: formatNumber(filteredAccounts.length, locale),
                      })}
                    </span>
                    <Pagination
                      size="small"
                      showSizeChanger={false}
                      current={safeLedgerPage}
                      pageSize={LEDGER_PAGE_SIZE}
                      total={filteredAccounts.length}
                      onChange={setLedgerPage}
                    />
                  </div>
                </>
              )}
            </section>

            <div className="mh-us-ledger-note">
              <b>{t('accountsPage.ledger.noteTitle')}</b>{' '}
              {t('accountsPage.ledger.noteBody')}
            </div>
          </>
        ) : (
          <div className="mh-sk-layout">
            <aside className="mh-sk-accounts" aria-label={t('accountsPage.workbench.railLabel')}>
              <div className="mh-sk-accounts-head">
                <span className="mh-sk-accounts-title">{t('accountsPage.workbench.title')}</span>
                <span className="mh-sk-accounts-count">{formatNumber(filteredAccounts.length, locale)}</span>
              </div>
              <div className="mh-us-rail-tools">
                <Input
                  allowClear
                  size="small"
                  prefix={<SearchOutlined />}
                  value={accountQuery}
                  placeholder={t('accountsPage.ledger.searchPlaceholder')}
                  aria-label={t('accountsPage.ledger.searchAria')}
                  onChange={(event) => setAccountQuery(event.target.value)}
                />
                <Select<string>
                  size="small"
                  value={siteFilter === null ? 'all' : String(siteFilter)}
                  aria-label={t('accountsPage.ledger.siteFilterAria')}
                  options={[
                    { value: 'all', label: t('accountsPage.ledger.allSites') },
                    ...sites.map((site) => ({ value: String(site.id), label: site.name })),
                  ]}
                  onChange={(value) => updateParams((params) => {
                    if (value === 'all') params.delete('site');
                    else params.set('site', value);
                  })}
                />
              </div>
              {hasAccountFilters ? (
                <Button type="link" size="small" className="mh-us-rail-clear" onClick={clearAccountFilters}>
                  {t('common:action.clearFilters')}
                </Button>
              ) : null}
              <div className="mh-sk-account-list">
                {filteredAccounts.map((account) => {
                  const counts = tokenStatsByAccount.get(account.id);
                  const accountState = toggleBusinessState(account.enabled);
                  const active = selectedAccount?.id === account.id;
                  const site = siteById.get(account.siteId);
                  const accountTitle = t('accountsPage.workbench.accountTitle', {
                    name: account.name,
                    site: account.siteName ?? site?.name ?? DASH,
                  });
                  return (
                    <div
                      key={account.id}
                      className={`mh-sk-account-shell${active ? ' is-active' : ''}`}
                    >
                      <button
                        type="button"
                        className={`mh-sk-account${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        title={accountTitle}
                        onClick={() => selectAccount(account.id)}
                      >
                        <span className="mh-sk-account-top">
                          <span className="mh-sk-account-avatar">{accountInitial(account.name)}</span>
                          <span className="mh-sk-account-name">{account.name}</span>
                          <span className="mh-sk-account-state" data-state={accountState}>
                            <i />
                            {businessLabel(accountState)}
                          </span>
                        </span>
                        <span className="mh-sk-account-stats">
                          <span>
                            <b>{counts ? formatNumber(counts.total, locale) : DASH}</b>
                            <small>{t('account.table.keyCount')}</small>
                          </span>
                          <span>
                            <b>{counts ? formatNumber(counts.enabled, locale) : DASH}</b>
                            <small>{t('common:field.enabled')}</small>
                          </span>
                          <span>
                            <b>{formatUsd(account.balance ?? null, locale)}</b>
                            <small>{t('site.table.balanceWithUnit')}</small>
                          </span>
                        </span>
                        <span className="mh-sk-account-foot">
                          <span className="mh-sk-account-sync">
                            {account.siteName ?? site?.name ?? DASH}
                            {site ? ` · ${site.platform}` : ''}
                            {' · '}
                            {account.costSyncedAt
                              ? formatDate(account.costSyncedAt, locale, timeZone)
                              : t('account.table.costUnknown')}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mh-sk-account-open"
                        aria-label={t('accountsPage.workbench.openAccount', { name: account.name })}
                        title={t('accountsPage.workbench.openAccount', { name: account.name })}
                        onClick={() => openAccount(account.id)}
                      >
                        <RightOutlined aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </aside>

            <section className="mh-sk-stage" ref={stageRef} tabIndex={-1}>
              {selectedAccount ? (
                <>
                  <div className="mh-sk-stage-head">
                    <div className="mh-sk-stage-ident">
                      <span className="mh-sk-account-avatar mh-sk-account-avatar-lg">
                        {accountInitial(selectedAccount.name)}
                      </span>
                      <div className="mh-sk-stage-ident-copy">
                        <div className="mh-sk-stage-title">
                          <h2>{selectedAccount.name}</h2>
                          <span className="mh-us-stage-site">
                            {selectedAccount.siteName ?? selectedAccountSite?.name ?? DASH}
                          </span>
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
                                time: formatDateTime(selectedAccount.costSyncedAt, locale, timeZone),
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
                      {selectedAccountSite?.platform === 'sub2api' ? (
                        <Button
                          size="small"
                          icon={<AppstoreAddOutlined />}
                          onClick={() => setGroupCreatorOpen(true)}
                        >
                          {t('token.list.createByGroup')}
                        </Button>
                      ) : null}
                      <Button size="small" icon={<PlusOutlined />} onClick={openCreateToken}>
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
                        {t('accountsPage.keys.pageSummary', {
                          total: formatNumber(orderedTokens.length, locale),
                          page: formatNumber(safeKeyPage, locale),
                          pages: formatNumber(keyPageCount, locale),
                        })}
                      </p>
                    </div>
                    <div className="mh-sk-filterline">
                      <div className="mh-sk-segment" role="group" aria-label={t('common:field.status')}>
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
                      <div className="mh-sk-bindfilters" role="group" aria-label={t('sitePage.quick.binding')}>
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
                        value={tokenQuery}
                        placeholder={t('sitePage.filter.namePlaceholder')}
                        aria-label={t('common:field.name')}
                        onChange={(event) => setTokenQuery(event.target.value)}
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
                        disabled={!hasKeyFilters || busy}
                        onClick={clearKeyFilters}
                      >
                        {t('common:action.clearFilters')}
                      </Button>
                    </div>
                  ) : null}

                  {tokensLoading ? (
                    <div className="mh-sk-table-loading">
                      <Skeleton active paragraph={{ rows: 6 }} />
                    </div>
                  ) : selectedAccountTokens.length === 0 ? (
                    <div className="mh-sk-stage-empty">{keysEmpty}</div>
                  ) : filteredTokens.length === 0 ? (
                    <div className="mh-sk-stage-empty">
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={t('common:state.noMatchTitle')}
                      >
                        <Button onClick={clearKeyFilters}>{t('common:action.clearFilters')}</Button>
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
                          dataSource={pagedTokens}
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
                              if (isInteractiveTarget(event.target)) return;
                              setModelsTokenId(token.id);
                            },
                            onKeyDown: (event) => {
                              if (event.target !== event.currentTarget) return;
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                setModelsTokenId(token.id);
                              }
                            },
                          })}
                        />
                      </div>
                      <div className="mh-us-pager">
                        <span>
                          {t('accountsPage.range', {
                            start: formatNumber(keyRangeStart, locale),
                            end: formatNumber(keyRangeEnd, locale),
                            total: formatNumber(orderedTokens.length, locale),
                          })}
                        </span>
                        <Pagination
                          size="small"
                          showSizeChanger={false}
                          current={safeKeyPage}
                          pageSize={keyPageSize}
                          total={orderedTokens.length}
                          onChange={setKeyPage}
                        />
                      </div>
                    </>
                  )}
                </>
              ) : (
                <div className="mh-sk-stage-empty">
                  {!filteredAccounts.length ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={t('common:state.noMatchTitle')}
                    >
                      {hasAccountFilters ? (
                        <Button onClick={clearAccountFilters}>{t('common:action.clearFilters')}</Button>
                      ) : (
                        <Button type="primary" onClick={openCreateAccount} disabled={sites.length === 0}>
                          {t('account.createAction')}
                        </Button>
                      )}
                    </Empty>
                  ) : keysEmpty}
                </div>
              )}
            </section>
          </div>
        )}
      </Flex>

      <TokenFormModal
        open={tokenFormOpen}
        accountId={formAccountId}
        platform={selectedAccountSite?.platform ?? ''}
        token={editingToken}
        onClose={() => {
          setTokenFormOpen(false);
          setEditingTokenId(null);
        }}
      />
      <TokenModelsDrawer token={modelsToken} onClose={() => setModelsTokenId(null)} />
      <TokenBillingDrawer token={billingToken} onClose={() => setBillingTokenId(null)} />
      <TokenSecretModal token={secretToken} onClose={() => setSecretTokenId(null)} />
      {selectedAccount ? (
        <KeyGroupCreatorModal
          open={groupCreatorOpen}
          accountId={selectedAccount.id}
          accountName={selectedAccount.name}
          onClose={() => {
            setGroupCreatorOpen(false);
            invalidateUpstreamSurface(queryClient, selectedAccount.id);
          }}
        />
      ) : null}
      {liveManagementAccount && liveManagementSite ? (
        <AccountManagementDrawer
          account={liveManagementAccount}
          site={liveManagementSite}
          onClose={() => setManagementAccount(null)}
        />
      ) : null}
      {accountForm ? (
        <AccountFormModal
          open
          site={accountForm.site}
          account={accountForm.account}
          onClose={() => setAccountForm(null)}
        />
      ) : null}
      <Modal
        open={pickSiteOpen}
        title={t('account.chooseSiteTitle')}
        okText={t('common:action.confirm')}
        cancelText={t('common:action.cancel')}
        okButtonProps={{ disabled: newAccountSiteId === null }}
        onOk={confirmCreateAccountSite}
        onCancel={() => setPickSiteOpen(false)}
        destroyOnHidden
      >
        <Space direction="vertical" size="small" className="w-full">
          <Typography.Text type="secondary">{t('account.chooseSiteHint')}</Typography.Text>
          <Select<number>
            className="w-full"
            value={newAccountSiteId}
            placeholder={t('account.chooseSitePlaceholder')}
            aria-label={t('account.chooseSiteTitle')}
            options={sites.map((site) => ({
              value: site.id,
              label: `${site.name} · ${site.platform}`,
            }))}
            onChange={setNewAccountSiteId}
          />
        </Space>
      </Modal>
    </>
  );
}

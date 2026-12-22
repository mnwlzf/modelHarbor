import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  App,
  Button,
  Dropdown,
  Empty,
  Flex,
  Input,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { CopyOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { Site, SyncResponse } from '@/api/types';
import { copyText } from '@/lib/clipboard';
import {
  DASH,
  formatDateTime,
  formatNumber,
  formatUsd,
  sumCompleteUsd,
} from '@/lib/format';
import { businessColor, businessLabel, toggleBusinessState } from '@/lib/status';
import { useRuntime } from '@/app/runtime';
import { PageToolbar } from '@/app/page-toolbar';
import { SiteDeleteModal } from './SiteDeleteModal';
import { SiteFormModal } from './SiteFormModal';
import { SyncResultAlert } from './SyncResultAlert';
import {
  ErrorAlert,
  errorToastText,
  UpstreamStatStrip,
  upstreamLocale,
  upstreamQueryKeys,
} from './shared';
import './upstream-split.css';

// FR-FE-009 / FR-UX-013 / DEC-037: the site screen pages ten rows by default and
// lets the table body use the height left by the viewport instead of growing the
// whole page. The site list is small enough to slice on the client.
const SITE_PAGE_SIZE = 10;

function siteInitial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || '#';
}

function visiblePageNumbers(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const start = Math.max(1, Math.min(current - 2, total - 4));
  const end = Math.min(total, start + 4);
  const pages: Array<number | 'ellipsis'> = [];
  if (start > 1) {
    pages.push(1);
    if (start > 2) pages.push('ellipsis');
  }
  for (let page = start; page <= end; page += 1) pages.push(page);
  if (end < total) {
    if (end < total - 1) pages.push('ellipsis');
    pages.push(total);
  }
  return pages;
}

// FR-UX-022 / AGENTS §3.2: the amount is never re-parsed or rounded — only its emphasis
// is split, so the integer part reads first and the fraction stops competing with it.
// Unknown ("—") and bound values ("<$0.000001") keep their exact text.
// DEC-018: the two amount columns carry different inks (balance stays in the body ink,
// today's cost uses the accent), and a real zero drops to the muted ink so it stops
// competing with the values that need attention (DEC-013).
function MoneyAmount({ text, tone }: { text: string; tone: 'balance' | 'cost' }) {
  const parts = /^([^.]*)(\.\d+)$/.exec(text);
  if (!parts) return <span className="mh-dp-numeric">{text}</span>;
  const zero = !/[1-9]/.test(text);
  const integerClass = zero
    ? 'font-semibold text-muted'
    : tone === 'cost'
      ? 'font-semibold text-accent'
      : 'font-semibold';
  const fractionClass = zero ? 'text-muted' : tone === 'cost' ? 'text-accent' : 'text-muted';
  return (
    <span className="mh-dp-numeric">
      <span className={integerClass}>{parts[1]}</span>
      <span className={fractionClass}>{parts[2]}</span>
    </span>
  );
}

export default function UpstreamPage() {
  const { t, i18n } = useTranslation(['upstream', 'common']);
  const locale = upstreamLocale(i18n.resolvedLanguage ?? i18n.language);
  const { timeZone } = useRuntime();
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [searchDraft, setSearchDraft] = useState(searchParams.get('siteSearch') ?? '');
  const [formOpen, setFormOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<Site | null>(null);
  const [deletingSite, setDeletingSite] = useState<Site | null>(null);
  const [lastSync, setLastSync] = useState<SyncResponse | null>(null);
  const [page, setPage] = useState(1);
  // FR-UX-019 / DEC-037: the page itself never scrolls. The table body is measured
  // from the panel's remaining height and AntD's scroll.y keeps overflow inside it,
  // so the toolbar, column headers and pager stay visible at any viewport height.
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [tableBodyHeight, setTableBodyHeight] = useState(0);

  const committedSearch = searchParams.get('siteSearch') ?? '';
  const stateFilter =
    searchParams.get('state') === 'enabled' || searchParams.get('state') === 'disabled'
      ? searchParams.get('state')
      : undefined;

  const sitesQuery = useQuery({
    queryKey: upstreamQueryKeys.sites,
    queryFn: api.listSites,
  });
  const sites = sitesQuery.data?.sites ?? [];

  useEffect(() => {
    setSearchDraft(committedSearch);
  }, [committedSearch]);

  useEffect(() => {
    if (searchDraft === committedSearch) return;
    const timer = window.setTimeout(() => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (searchDraft) next.set('siteSearch', searchDraft);
          else next.delete('siteSearch');
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, committedSearch, setSearchParams]);

  const keyword = committedSearch.trim().toLowerCase();
  const filteredSites = useMemo(() => {
    const byKeyword = keyword
      ? sites.filter((site) =>
          [String(site.id), site.name, site.platform, site.baseUrl].some((value) =>
            value.toLowerCase().includes(keyword),
          ),
        )
      : sites;
    return byKeyword.filter((site) => {
      if (stateFilter === 'enabled' && !site.enabled) return false;
      if (stateFilter === 'disabled' && site.enabled) return false;
      return true;
    });
  }, [sites, keyword, stateFilter]);

  // A new keyword or state chip means a new result set, so paging restarts at page one.
  useEffect(() => {
    setPage(1);
  }, [keyword, stateFilter]);

  useEffect(() => {
    const container = tableScrollRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const header = container.querySelector('thead');
      const headerHeight = header instanceof HTMLElement ? header.getBoundingClientRect().height : 0;
      const available = container.clientHeight - headerHeight - 2;
      setTableBodyHeight(available > 0 ? Math.floor(available) : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    const header = container.querySelector('thead');
    if (header) observer.observe(header);
    return () => observer.disconnect();
  }, [sitesQuery.isLoading]);

  const total = filteredSites.length;
  const pageCount = Math.max(1, Math.ceil(total / SITE_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageSites = filteredSites.slice(
    (safePage - 1) * SITE_PAGE_SIZE,
    safePage * SITE_PAGE_SIZE,
  );
  const rangeStart = total > 0 ? (safePage - 1) * SITE_PAGE_SIZE + 1 : 0;
  const rangeEnd = total > 0 ? Math.min(safePage * SITE_PAGE_SIZE, total) : 0;

  const toggleSiteMutation = useMutation({
    mutationFn: (site: Site) =>
      api.updateSite(site.id, {
        name: site.name,
        platform: site.platform,
        baseUrl: site.baseUrl,
        enabled: !site.enabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.sites });
    },
    onError: (error) => {
      message.error(errorToastText(error));
    },
  });

  // FR-UX-005: disabling one site removes every account and upstream key below it
  // from routing, so it gets the same consequence-first confirmation as batch disable.
  const toggleSite = (site: Site) => {
    if (!site.enabled) {
      toggleSiteMutation.mutate(site);
      return;
    }
    modal.confirm({
      title: t('site.disable.title', { name: site.name }),
      content: t('site.disable.content', {
        accounts: site.accounts === undefined ? DASH : formatNumber(site.accounts, locale),
      }),
      okText: t('common:action.disable'),
      cancelText: t('common:action.cancel'),
      okButtonProps: { danger: true },
      onOk: () => toggleSiteMutation.mutateAsync(site),
    });
  };

  const invalidateAfterSync = () => {
    queryClient.invalidateQueries({ queryKey: upstreamQueryKeys.syncJobs });
    queryClient.invalidateQueries({ queryKey: ['token-models'] });
    queryClient.invalidateQueries({ queryKey: ['account-tokens'] });
  };

  const syncAllMutation = useMutation({
    mutationFn: () => api.syncAll(),
    onSuccess: (result) => {
      setLastSync(result);
      invalidateAfterSync();
    },
    onError: (error) => {
      message.error(errorToastText(error));
    },
  });

  const siteSyncMutation = useMutation({
    mutationFn: (siteId: number) => api.syncSite(siteId),
    onSuccess: (result) => {
      setLastSync(result);
      invalidateAfterSync();
    },
    onError: (error) => {
      message.error(errorToastText(error));
    },
  });

  const applyFilters = (patch: Record<string, string | undefined>) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined || value === '') next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );
  };

  const clearFilters = () => {
    setSearchDraft('');
    applyFilters({ siteSearch: undefined, platform: undefined, state: undefined });
  };

  const openCreate = () => {
    setEditingSite(null);
    setFormOpen(true);
  };

  const openEdit = (site: Site) => {
    setEditingSite(site);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingSite(null);
  };

  const syncPending = syncAllMutation.isPending || siteSyncMutation.isPending;
  const busy = sitesQuery.isFetching;

  const copyBaseUrl = async (value: string) => {
    if (await copyText(value)) {
      message.success(t('common:message.copied'));
    } else {
      message.error(t('page.copyFailed'));
    }
  };

  // FR-UI-012 / DEC-029: this is the approved combined site screen — one panel,
  // nine columns, no selection / sort / created-at / page-size chrome. The table
  // columns mirror the design mockup 1:1: 站点 / 平台 / 根地址 / 账号 / 余额 /
  // 今日消耗 / 数据时间 / 状态 / 操作.
  const columns: TableColumnsType<Site> = [
    {
      title: t('page.table.site'),
      key: 'name',
      width: 180,
      render: (_, site) => (
        <div className="mh-us-site-cell">
          <span className="mh-us-site-mark" aria-hidden="true">{siteInitial(site.name)}</span>
          <strong title={site.name}>{site.name}</strong>
        </div>
      ),
    },
    {
      title: t('site.table.platform'),
      dataIndex: 'platform',
      key: 'platform',
      width: 86,
      render: (value: string) => <span className="mh-us-platform-tag">{value}</span>,
    },
    {
      title: t('site.table.baseUrl'),
      dataIndex: 'baseUrl',
      key: 'baseUrl',
      render: (value: string) => (
        <div className="mh-us-url-cell">
          <span title={value}>{value}</span>
          <Tooltip title={t('common:action.copy')}>
            <Button
              type="text"
              size="small"
              className="mh-us-copy-btn"
              icon={<CopyOutlined />}
              aria-label={t('common:action.copy')}
              onClick={() => void copyBaseUrl(value)}
            />
          </Tooltip>
        </div>
      ),
    },
    {
      title: t('page.table.accounts'),
      dataIndex: 'accounts',
      key: 'accounts',
      width: 60,
      align: 'right',
      render: (value: number | undefined) => (
        // FR-UX-013 / AGENTS §3.1: an absent account count is unknown, never zero.
        <span className="mh-dp-numeric">{formatNumber(value, locale)}</span>
      ),
    },
    {
      // FR-UI-012: site-level upstream amounts; unknown is a dash, never 0.
      title: (
        <Tooltip title={t('site.table.balanceHint')}>
          <span>{t('site.table.balanceWithUnit')}</span>
        </Tooltip>
      ),
      dataIndex: 'balance',
      key: 'balance',
      width: 130,
      align: 'right',
      render: (value: string | null | undefined) => (
        <MoneyAmount text={formatUsd(value, locale)} tone="balance" />
      ),
    },
    {
      title: (
        <Tooltip title={t('site.table.todayCostHint')}>
          <span>{t('site.table.todayCostWithUnit')}</span>
        </Tooltip>
      ),
      dataIndex: 'todayCost',
      key: 'todayCost',
      width: 138,
      align: 'right',
      render: (value: string | null | undefined) => (
        <MoneyAmount text={formatUsd(value, locale)} tone="cost" />
      ),
    },
    {
      // DEC-018: balance and today's cost come from the same upstream management snapshot,
      // so the list shows when that snapshot was taken instead of leaving the reader to guess.
      title: (
        <Tooltip title={t('site.table.snapshotAtHint')}>
          <span>{t('site.table.snapshotAt')}</span>
        </Tooltip>
      ),
      dataIndex: 'snapshotSyncedAt',
      key: 'snapshotSyncedAt',
      width: 150,
      render: (value: string | null | undefined) =>
        value ? (
          <time className="mh-us-time" dateTime={value}>
            {formatDateTime(value, locale, timeZone)}
          </time>
        ) : (
          <span className="mh-us-dash">{DASH}</span>
        ),
    },
    {
      title: t('common:field.status'),
      key: 'status',
      width: 110,
      render: (_, site) => {
        const state = toggleBusinessState(site.enabled);
        const color = businessColor(state);
        const pending = toggleSiteMutation.isPending && toggleSiteMutation.variables?.id === site.id;
        return (
          <div className="mh-us-site-status-cell">
            {/* FR-UX-019 / FR-PAL-012: the state word is always present, so the dot
                colour is never the only carrier of the state. */}
            <span className={`mh-us-site-status is-${color}`}>
              <i className={`mh-sk-dot is-${color}`} aria-hidden="true" />
              {businessLabel(state)}
            </span>
            <Switch
              size="small"
              checked={site.enabled}
              loading={pending}
              disabled={pending}
              onChange={() => toggleSite(site)}
              aria-label={t('site.table.toggleAria', { name: site.name })}
            />
          </div>
        );
      },
    },
    {
      title: t('common:field.actions'),
      key: 'actions',
      // FR-UI-012: sites are a list-only surface; account and key work happens on
      // /upstream/accounts. Only sync and the overflow menu stay here.
      width: 104,
      align: 'right',
      render: (_, site) => {
        const syncing = siteSyncMutation.isPending && siteSyncMutation.variables === site.id;
        return (
          <div className="mh-us-row-actions">
            <Button
              type="link"
              size="small"
              className="mh-us-link-btn"
              loading={syncing}
              disabled={syncPending}
              onClick={() => {
                setLastSync(null);
                siteSyncMutation.mutate(site.id);
              }}
            >
              {t('common:action.sync')}
            </Button>
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  {
                    key: 'edit',
                    label: t('common:action.edit'),
                    onClick: () => openEdit(site),
                  },
                  {
                    key: 'delete',
                    label: t('common:action.delete'),
                    danger: true,
                    onClick: () => setDeletingSite(site),
                  },
                ],
              }}
            >
              <Button
                type="text"
                size="small"
                className="mh-us-more-btn"
                aria-label={t('site.table.moreActions', { name: site.name })}
              >
                <span aria-hidden="true">⋯</span>
              </Button>
            </Dropdown>
          </div>
        );
      },
    },
  ];

  const tableEmpty = sitesQuery.isLoading ? (
    <Skeleton active paragraph={{ rows: 3 }} />
  ) : sites.length === 0 ? (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={2} align="center">
          <Typography.Text strong>{t('page.empty.title')}</Typography.Text>
          <Typography.Text type="secondary">{t('page.empty.description')}</Typography.Text>
        </Space>
      }
    >
      <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreate}>
        {t('page.empty.action')}
      </Button>
    </Empty>
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={2} align="center">
          <Typography.Text strong>{t('page.noMatch.title')}</Typography.Text>
          <Typography.Text type="secondary">{t('page.noMatch.description')}</Typography.Text>
        </Space>
      }
    >
      <Button size="small" onClick={clearFilters}>
        {t('common:action.clearFilters')}
      </Button>
    </Empty>
  );

  const enabledSites = sites.filter((site) => site.enabled).length;
  const statsReady = sitesQuery.data !== undefined;
  // Unknown is never zero: one missing snapshot amount hides the whole aggregate.
  const totalBalance = statsReady ? sumCompleteUsd(sites.map((site) => site.balance ?? null)) : null;
  const totalTodayCost = statsReady ? sumCompleteUsd(sites.map((site) => site.todayCost ?? null)) : null;
  const snapshotSites = sites.filter((site) => Boolean(site.snapshotSyncedAt)).length;
  const pageState = sites.length === 0 ? null : enabledSites > 0 ? 'available' : 'disabled';
  const troubleshootAction: ReactNode = (
    <Button size="small" onClick={() => navigate('/runtime/probe')}>
      {t('page.error.troubleshoot')}
    </Button>
  );

  const stats = [
    {
      key: 'total',
      label: t('page.summary.total'),
      hint: t('page.summary.totalHint'),
      value: statsReady ? formatNumber(sites.length, locale) : DASH,
      note: statsReady ? t('page.summary.totalNote') : undefined,
    },
    {
      key: 'enabled',
      label: t('page.summary.enabled'),
      hint: t('page.summary.enabledHint'),
      value: statsReady ? formatNumber(enabledSites, locale) : DASH,
      // FR-UX-010: "enabled" must never read as "available", so the card says so in place.
      note: statsReady
        ? t('page.summary.enabledNote', { count: formatNumber(sites.length - enabledSites, locale) })
        : undefined,
    },
    {
      key: 'balance',
      label: t('page.summary.balance'),
      hint: t('site.table.balanceHint'),
      value: statsReady ? formatUsd(totalBalance, locale) : DASH,
      note: statsReady ? t('page.summary.balanceNote', { count: formatNumber(snapshotSites, locale) }) : undefined,
    },
    {
      key: 'todayCost',
      label: t('page.summary.todayCost'),
      hint: t('site.table.todayCostHint'),
      value: statsReady ? formatUsd(totalTodayCost, locale) : DASH,
      note: t('page.summary.todayCostNote'),
    },
  ];

  const hasSiteFilters = committedSearch.trim() !== '' || stateFilter !== undefined;
  const siteStateChips = [
    {
      key: 'all',
      label: t('page.filter.all'),
      count: sites.length,
      active: stateFilter === undefined,
      onClick: () => applyFilters({ state: undefined, platform: undefined }),
    },
    {
      key: 'enabled',
      label: t('common:field.enabled'),
      count: enabledSites,
      active: stateFilter === 'enabled',
      onClick: () => applyFilters({ state: 'enabled' }),
    },
    {
      key: 'disabled',
      label: t('common:field.disabled'),
      count: sites.length - enabledSites,
      active: stateFilter === 'disabled',
      onClick: () => applyFilters({ state: 'disabled' }),
    },
  ];

  const resultCountLabel = statsReady
    ? t('page.toolbar.count', { count: formatNumber(sites.length, locale) })
    : DASH;
  const pageNumbers = visiblePageNumbers(safePage, pageCount);

  const goToPage = (target: number) => {
    const parsed = Number.isFinite(target) ? Math.trunc(target) : 1;
    setPage(Math.min(Math.max(1, parsed), pageCount));
  };

  return (
    <Flex vertical gap="middle" className="mh-dp-page mh-us-page mh-us-site-page">
      {/* FR-UX-001: the shell breadcrumb already names the page; the state tag sits in the
          shell utility bar. The approved combined design renders one compact site panel
          holding its own toolbar, nine-column table and text pager. */}
      <PageToolbar>
        {pageState ? <Tag color={businessColor(pageState)}>{businessLabel(pageState)}</Tag> : null}
      </PageToolbar>

      <header className="mh-us-hero">
        <div className="mh-us-hero-copy">
          <div className="mh-us-hero-topline">
            <span className="mh-us-eyebrow">{t('page.eyebrow')}</span>
            <div className="mh-us-title-row">
              <h1>{t('page.title')}</h1>
              <span className="mh-us-count">{resultCountLabel}</span>
              {statsReady ? (
                <span className="mh-us-count is-muted">
                  {t('page.enabledCount', { count: formatNumber(enabledSites, locale) })}
                </span>
              ) : null}
            </div>
          </div>
          <p className="mh-us-lead">{t('page.lead')}</p>
        </div>
        <div className="mh-us-hero-actions">
          <Button
            size="small"
            className="mh-us-quiet-btn"
            loading={syncAllMutation.isPending}
            disabled={syncPending}
            onClick={() => {
              setLastSync(null);
              syncAllMutation.mutate();
            }}
          >
            {t('page.syncAll')}
          </Button>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('page.createSite')}
          </Button>
        </div>
      </header>
      <UpstreamStatStrip items={stats} ariaLabel={t('page.summary.title')} />

      <section className="mh-us-sites-panel">
        <div className="mh-us-site-toolbar">
          <div className="mh-us-site-search">
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={t('page.searchPlaceholder')}
              aria-label={t('page.searchLabel')}
            />
          </div>
          <div
            className="mh-us-site-chipgroup"
            role="group"
            aria-label={t('page.filter.stateAria')}
          >
            {siteStateChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                className={`mh-us-site-chip${chip.active ? ' is-active' : ''}`}
                aria-pressed={chip.active}
                disabled={busy}
                onClick={chip.onClick}
              >
                <span>{chip.label}</span>
                <b>{formatNumber(chip.count, locale)}</b>
              </button>
            ))}
          </div>
          {hasSiteFilters ? (
            <Button
              type="link"
              size="small"
              className="mh-us-site-clear"
              onClick={clearFilters}
            >
              {t('common:action.clearFilters')}
            </Button>
          ) : null}
          <span className="mh-us-site-showcount">
            {statsReady ? (
              <>
                {t('page.toolbar.showPrefix')}{' '}
                <b>{formatNumber(total, locale)}</b>
                {' / '}
                {formatNumber(sites.length, locale)} {t('page.toolbar.showSuffix')}
              </>
            ) : DASH}
          </span>
        </div>

        {(sitesQuery.isError || lastSync) ? (
          <div className="mh-us-site-alerts">
            {sitesQuery.isError ? (
              <ErrorAlert
                error={sitesQuery.error}
                onRetry={() => sitesQuery.refetch()}
                troubleshoot={troubleshootAction}
              />
            ) : null}
            {lastSync ? <SyncResultAlert result={lastSync} onClose={() => setLastSync(null)} /> : null}
          </div>
        ) : null}

        <div className="mh-dp-table-scroll mh-us-site-table-wrap" ref={tableScrollRef}>
          <Table<Site>
            className="mh-dp-table mh-us-site-table"
            rowKey="id"
            size="small"
            tableLayout="fixed"
            scroll={{ x: 1090, y: tableBodyHeight > 0 ? tableBodyHeight : undefined }}
            columns={columns}
            dataSource={pageSites}
            loading={sitesQuery.isFetching && sitesQuery.data !== undefined}
            locale={{ emptyText: tableEmpty }}
            pagination={false}
          />
        </div>

        {total > 0 ? (
          <nav className="mh-us-site-pager" aria-label={t('page.footer.aria')}>
            <span className="mh-us-site-pager-summary">
              {t('accountsPage.range', {
                start: formatNumber(rangeStart, locale),
                end: formatNumber(rangeEnd, locale),
                total: formatNumber(total, locale),
              })}
            </span>
            <div className="mh-us-site-pager-buttons">
              <button
                type="button"
                className="mh-us-pagebtn mh-us-pagearrow"
                disabled={safePage <= 1}
                onClick={() => goToPage(safePage - 1)}
              >
                {'‹'} {t('page.footer.prev')}
              </button>
              {pageNumbers.map((number, index) => (
                number === 'ellipsis' ? (
                  <span key={`ellipsis-${index}`} className="mh-us-pageellipsis" aria-hidden="true">
                    …
                  </span>
                ) : (
                  <button
                    key={number}
                    type="button"
                    className={`mh-us-pagebtn${number === safePage ? ' is-active' : ''}`}
                    aria-current={number === safePage ? 'page' : undefined}
                    aria-label={t('page.footer.pageAria', { page: formatNumber(number, locale) })}
                    onClick={() => goToPage(number)}
                  >
                    {formatNumber(number, locale)}
                  </button>
                )
              ))}
              <button
                type="button"
                className="mh-us-pagebtn mh-us-pagearrow"
                disabled={safePage >= pageCount}
                onClick={() => goToPage(safePage + 1)}
              >
                {t('page.footer.next')} {'›'}
              </button>
            </div>
          </nav>
        ) : null}
      </section>

      <SiteFormModal open={formOpen} site={editingSite} onClose={closeForm} />
      <SiteDeleteModal
        open={deletingSite !== null}
        site={deletingSite}
        onClose={() => setDeletingSite(null)}
      />
    </Flex>
  );
}

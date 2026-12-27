import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Empty,
  Flex,
  Input,
  Pagination,
  Select,
  Skeleton,
  Space,
  Table,
  Tooltip,
  Typography,
} from 'antd';
import type { TableColumnsType, TableProps } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import { DASH, formatNumber, formatRate } from '@/lib/format';
import { ErrorAlert, UpstreamStatStrip, upstreamLocale } from './shared';
import type { UpstreamStripItem } from './shared';
import {
  buildPlatformOptions,
  buildProviderPlatformOptions,
  clampKeyPage,
  filterKeyRows,
  flattenKeySources,
  hasActiveKeyFilters,
  isKeyAvailable,
  keyAvailability,
  keyPageRange,
  KEY_PAGE_SIZE,
  nextKeyPageAfterChange,
  orderToRateSort,
  parseRateSort,
  providerPlatformLabel,
  rateSortToOrder,
  sortKeyRowsByRate,
} from './upstream-key-list';
import type { KeyDisabledLevel, KeyRateSource, UpstreamKeyRow } from './upstream-key-list';
import './upstream-split.css';
import './upstream-keys.css';

// FR-UI-046: the upstream key overview is read-only and reads one cached snapshot
// (GET /api/v1/admin/key-sources). It never calls an upstream and never writes:
// only names, numeric IDs, enable flags, catalog counts and the rate-window
// value/source returned by that snapshot are rendered.
const ALL_PLATFORMS = 'all';
const RATE_SORT_HINT_ID = 'mh-uk-rate-sort-hint';

// FR-I18N-006: every dynamic label maps to an explicit literal key so the i18n
// checker and reviewers can see exactly which copy is reachable.
const RATE_SOURCE_LABEL_KEYS: Record<KeyRateSource, string> = {
  log: 'rate.source.log',
  manual: 'rate.source.manual',
  snapshot: 'rate.source.snapshot',
  effective: 'rate.source.effective',
  unknown: 'rate.source.unknown',
};

const DISABLED_REASON_KEYS: Record<KeyDisabledLevel, string> = {
  site: 'status.reason.site',
  account: 'status.reason.account',
  key: 'status.reason.key',
};

export default function UpstreamKeysPage() {
  const { t, i18n } = useTranslation(['upstreamKeys', 'common']);
  const locale = upstreamLocale(i18n.resolvedLanguage ?? i18n.language);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const committedSearch = searchParams.get('q') ?? '';
  const rawPlatform = searchParams.get('platform') ?? '';
  const platformFilter = rawPlatform && rawPlatform !== ALL_PLATFORMS ? rawPlatform : null;
  const rawProviderPlatform = searchParams.get('providerPlatform') ?? '';
  const providerPlatformFilter =
    rawProviderPlatform && rawProviderPlatform !== ALL_PLATFORMS ? rawProviderPlatform : null;
  const rateSort = parseRateSort(searchParams.get('rateSort'));
  const keyword = committedSearch.trim().toLowerCase();

  const [searchDraft, setSearchDraft] = useState(committedSearch);
  const [page, setPage] = useState(1);
  // FR-UX-019: the page fills the viewport; the table body is measured from the
  // panel's remaining height so the toolbar and pager stay visible.
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [tableBodyHeight, setTableBodyHeight] = useState(0);

  const keySourcesQuery = useQuery({
    queryKey: ['key-sources'],
    queryFn: api.keySources,
  });
  const statsReady = keySourcesQuery.data !== undefined;

  const rows = useMemo(() => flattenKeySources(keySourcesQuery.data), [keySourcesQuery.data]);
  const platformChoices = useMemo(() => buildPlatformOptions(rows), [rows]);
  const providerChoices = useMemo(() => buildProviderPlatformOptions(rows), [rows]);
  const filteredRows = useMemo(
    () =>
      filterKeyRows(rows, {
        q: committedSearch,
        platform: platformFilter,
        providerPlatform: providerPlatformFilter,
      }),
    [rows, committedSearch, platformFilter, providerPlatformFilter],
  );
  const orderedRows = useMemo(
    () => sortKeyRowsByRate(filteredRows, rateSort),
    [filteredRows, rateSort],
  );
  const pageRange = keyPageRange(page, orderedRows.length, KEY_PAGE_SIZE);

  useEffect(() => {
    setSearchDraft(committedSearch);
  }, [committedSearch]);

  // 300ms debounce writes the draft into the URL (raw draft: trimming the input
  // on every pause would swallow the space the operator is still typing).
  useEffect(() => {
    if (searchDraft === committedSearch) return;
    const timer = window.setTimeout(() => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (searchDraft === '') next.delete('q');
          else next.set('q', searchDraft);
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, committedSearch, setSearchParams]);

  // FR-UI-046: a new keyword, access platform, AI provider platform or rate
  // order is a new result set and must always start at page 1 — even when that
  // result still spans several pages.
  // A data-size change alone only clamps the current page. Both rules share one
  // effect so a stale clamp can never overwrite the reset (page 5 -> a filter that
  // leaves 2 pages used to end on page 2). The pure decision lives in the list model.
  const filterSignature = `${keyword}\u0000${platformFilter ?? ''}\u0000${providerPlatformFilter ?? ''}\u0000${rateSort ?? ''}`;
  const lastFilterSignature = useRef(filterSignature);
  useEffect(() => {
    const filterChanged = lastFilterSignature.current !== filterSignature;
    lastFilterSignature.current = filterSignature;
    setPage((current) =>
      nextKeyPageAfterChange({
        previousPage: current,
        filterChanged,
        total: orderedRows.length,
        pageSize: KEY_PAGE_SIZE,
      }),
    );
  }, [filterSignature, orderedRows.length]);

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
  }, [keySourcesQuery.isLoading]);

  const applyParams = (patch: Record<string, string | null>) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );
  };

  const clearFilters = () => {
    setSearchDraft('');
    // Clearing filters keeps the rate order: sorting is not a filter.
    applyParams({ q: null, platform: null, providerPlatform: null });
  };

  const handleTableChange: TableProps<UpstreamKeyRow>['onChange'] = (_pagination, _filters, sorter) => {
    const active = Array.isArray(sorter) ? sorter[0] : sorter;
    const nextSort = orderToRateSort(active?.order);
    if (nextSort === rateSort) return;
    applyParams({ rateSort: nextSort });
  };

  const siteCount = useMemo(() => new Set(rows.map((row) => row.siteId)).size, [rows]);
  const accountCount = useMemo(
    () => new Set(rows.map((row) => `${row.siteId}:${row.accountId}`)).size,
    [rows],
  );
  const availableCount = useMemo(() => rows.filter(isKeyAvailable).length, [rows]);
  const knownRateCount = useMemo(() => rows.filter((row) => row.rate !== null).length, [rows]);
  const hasFilters = hasActiveKeyFilters({
    q: committedSearch,
    platform: platformFilter,
    providerPlatform: providerPlatformFilter,
  });

  const stats: UpstreamStripItem[] = [
    {
      key: 'total',
      label: t('summary.total'),
      hint: t('summary.totalHint'),
      value: statsReady ? formatNumber(rows.length, locale) : DASH,
      note: statsReady
        ? t('summary.totalNote', {
            sites: formatNumber(siteCount, locale),
            accounts: formatNumber(accountCount, locale),
          })
        : undefined,
    },
    {
      key: 'available',
      label: t('summary.available'),
      hint: t('summary.availableHint'),
      value: statsReady ? formatNumber(availableCount, locale) : DASH,
      note: statsReady
        ? t('summary.availableNote', { count: formatNumber(rows.length - availableCount, locale) })
        : undefined,
    },
    {
      key: 'rateKnown',
      label: t('summary.rateKnown'),
      hint: t('summary.rateKnownHint'),
      value: statsReady ? formatNumber(knownRateCount, locale) : DASH,
      note: statsReady
        ? t('summary.rateKnownNote', { count: formatNumber(rows.length - knownRateCount, locale) })
        : undefined,
    },
    {
      key: 'platforms',
      label: t('summary.platforms'),
      hint: t('summary.platformsHint'),
      value: statsReady ? formatNumber(platformChoices.length, locale) : DASH,
      note: statsReady
        ? platformChoices.length > 0
          ? platformChoices.join(' · ')
          : t('summary.platformsEmpty')
        : undefined,
    },
  ];

  // FR-UI-046: eight columns, no row actions and no switches; the rate column is
  // the only sortable column and Ant Design drives the click cycle. `sorter: true`
  // keeps Ant Design out of the comparison: the pure function above already
  // ordered the rows, with unknown rates last in both directions.
  const columns: TableColumnsType<UpstreamKeyRow> = [
    {
      title: t('table.key'),
      key: 'key',
      dataIndex: 'keyName',
      width: 200,
      render: (_, row) => (
        <div className="mh-uk-entity">
          <strong title={row.keyName || undefined}>{row.keyName || DASH}</strong>
          <small>#{row.keyId}</small>
        </div>
      ),
    },
    {
      title: t('table.account'),
      key: 'account',
      dataIndex: 'accountName',
      width: 178,
      render: (_, row) => (
        <div className="mh-uk-entity">
          <strong title={row.accountName || undefined}>{row.accountName || DASH}</strong>
          <small>#{row.accountId}</small>
        </div>
      ),
    },
    {
      title: t('table.site'),
      key: 'site',
      dataIndex: 'siteName',
      width: 184,
      render: (_, row) => (
        <div className="mh-uk-entity">
          <strong title={row.siteName || undefined}>{row.siteName || DASH}</strong>
          <small>#{row.siteId}</small>
        </div>
      ),
    },
    {
      title: t('table.platform'),
      key: 'platform',
      dataIndex: 'platform',
      width: 104,
      render: (_, row) =>
        row.platform ? (
          <span className="mh-us-platform-tag">{row.platform}</span>
        ) : (
          <span className="mh-us-dash">{DASH}</span>
        ),
    },
    {
      title: t('table.providerPlatform'),
      key: 'providerPlatform',
      dataIndex: 'providerPlatform',
      width: 132,
      render: (_, row) => {
        // FR-UI-046: derived from the key's Sub2API group platform; unknown
        // stays a dash and is never guessed from the model name or site type.
        const label = providerPlatformLabel(row.providerPlatform);
        return label ? (
          <span className="mh-us-platform-tag mh-uk-provider-tag" title={row.providerPlatform}>
            {label}
          </span>
        ) : (
          <span className="mh-us-dash">{DASH}</span>
        );
      },
    },
    {
      title: t('common:field.status'),
      key: 'status',
      width: 108,
      render: (_, row) => {
        const availability = keyAvailability(row);
        const reasons = availability.disabledLevels
          .map((level) => t(DISABLED_REASON_KEYS[level]))
          .join(t('status.reasonSeparator'));
        const hint = availability.available
          ? t('status.availableHint')
          : t('status.disabledHint', { reasons });
        // FR-UX-020: the status pill is a focus stop, so the scope/level hint
        // must open on keyboard focus as well as hover (a hover-only tooltip
        // leaves the focus stop silent and its aria-describedby dangling).
        return (
          <Tooltip title={hint} trigger={['hover', 'focus']}>
            <span
              className={`mh-uk-status${availability.available ? ' is-success' : ' is-muted'}`}
              tabIndex={0}
            >
              <i className="mh-uk-status-dot" aria-hidden="true" />
              {availability.available ? t('status.available') : t('status.disabled')}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: t('table.modelCount'),
      key: 'modelCount',
      dataIndex: 'modelCount',
      width: 84,
      align: 'right',
      render: (_, row) => (
        <span className="mh-dp-numeric">{formatNumber(row.modelCount, locale)}</span>
      ),
    },
    {
      title: t('table.rate'),
      key: 'rate',
      dataIndex: 'rate',
      width: 150,
      align: 'right',
      sorter: true,
      sortOrder: rateSortToOrder(rateSort),
      // Explicit cycle: default -> ascending -> descending -> default (cancel).
      sortDirections: ['ascend', 'descend', null],
      showSorterTooltip: { title: t('table.rateSortHint') },
      onHeaderCell: () => ({
        'aria-sort':
          rateSort === 'asc'
            ? ('ascending' as const)
            : rateSort === 'desc'
              ? ('descending' as const)
              : ('none' as const),
        'aria-describedby': RATE_SORT_HINT_ID,
      }),
      render: (_, row) => {
        // Unknown stays a dash and never reads as zero. The source note is the
        // literal "unknown" label; the value part contains no multiplication sign.
        if (row.rate === null || !Number.isFinite(row.rate)) {
          return (
            <span className="mh-uk-rate" aria-label={t('table.rateUnknown')}>
              <span className="mh-us-dash mh-uk-rate-value">{DASH}</span>
              <small className="mh-uk-rate-source">{t(RATE_SOURCE_LABEL_KEYS.unknown)}</small>
            </span>
          );
        }
        return (
          <span className="mh-uk-rate">
            <span className="mh-uk-rate-value">{`×${formatRate(row.rate, locale)}`}</span>
            <small className="mh-uk-rate-source">{t(RATE_SOURCE_LABEL_KEYS[row.rateSource])}</small>
          </span>
        );
      },
    },
  ];

  const tableEmpty = keySourcesQuery.isLoading ? (
    <Skeleton active paragraph={{ rows: 3 }} />
  ) : keySourcesQuery.isError && !statsReady ? (
    <div className="mh-uk-empty is-error">
      <Typography.Text type="secondary">{t('state.errorPlaceholder')}</Typography.Text>
    </div>
  ) : rows.length === 0 ? (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={2} align="center">
          <Typography.Text strong>{t('empty.title')}</Typography.Text>
          <Typography.Text type="secondary">{t('empty.description')}</Typography.Text>
        </Space>
      }
    >
      <Button type="primary" size="small" onClick={() => navigate('/upstream/accounts')}>
        {t('empty.action')}
      </Button>
    </Empty>
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Space direction="vertical" size={2} align="center">
          <Typography.Text strong>{t('noMatch.title')}</Typography.Text>
          <Typography.Text type="secondary">{t('noMatch.description')}</Typography.Text>
        </Space>
      }
    >
      <Button size="small" onClick={clearFilters}>
        {t('common:action.clearFilters')}
      </Button>
    </Empty>
  );

  const pageRows = orderedRows.slice(
    (pageRange.page - 1) * KEY_PAGE_SIZE,
    pageRange.page * KEY_PAGE_SIZE,
  );

  return (
    <Flex vertical gap="middle" className="mh-dp-page mh-us-page mh-uk-page">
      <header className="mh-us-hero">
        <div className="mh-us-hero-copy">
          <div className="mh-us-hero-topline">
            <span className="mh-us-eyebrow">{t('page.eyebrow')}</span>
            <div className="mh-us-title-row">
              <h1>{t('page.title')}</h1>
              {statsReady ? (
                <>
                  <span className="mh-us-count">
                    {t('page.count', { count: formatNumber(rows.length, locale) })}
                  </span>
                  <span className="mh-us-count is-muted">
                    {t('page.availableCount', { count: formatNumber(availableCount, locale) })}
                  </span>
                </>
              ) : (
                <span className="mh-us-count is-muted">{DASH}</span>
              )}
            </div>
          </div>
          <p className="mh-us-lead">{t('page.lead')}</p>
        </div>
        <div className="mh-us-hero-actions">
          <Tooltip title={t('page.refreshHint')}>
            <Button
              size="small"
              className="mh-us-quiet-btn"
              icon={<ReloadOutlined />}
              loading={keySourcesQuery.isFetching}
              onClick={() => void keySourcesQuery.refetch()}
            >
              {t('common:action.refresh')}
            </Button>
          </Tooltip>
        </div>
      </header>

      <UpstreamStatStrip items={stats} ariaLabel={t('summary.label')} />

      <section className="mh-uk-panel">
        <div className="mh-uk-toolbar">
          <div className="mh-uk-search">
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={t('toolbar.searchPlaceholder')}
              aria-label={t('toolbar.searchLabel')}
            />
          </div>
          <span className="mh-uk-filter">
            <span className="mh-uk-filter-label">{t('toolbar.sitePlatformLabel')}</span>
            <Select<string>
              size="small"
              className="mh-uk-platform-select"
              value={platformFilter ?? ALL_PLATFORMS}
              aria-label={t('toolbar.platformAria')}
              options={[
                { value: ALL_PLATFORMS, label: t('toolbar.allPlatforms') },
                ...platformChoices.map((platform) => ({ value: platform, label: platform })),
              ]}
              onChange={(value) => applyParams({ platform: value === ALL_PLATFORMS ? null : value })}
            />
          </span>
          <span className="mh-uk-filter">
            <span className="mh-uk-filter-label">{t('toolbar.providerPlatformLabel')}</span>
            <Select<string>
              size="small"
              className="mh-uk-platform-select mh-uk-provider-select"
              value={providerPlatformFilter ?? ALL_PLATFORMS}
              aria-label={t('toolbar.providerAria')}
              options={[
                { value: ALL_PLATFORMS, label: t('toolbar.allProviders') },
                ...providerChoices.map((provider) => ({
                  value: provider,
                  label: providerPlatformLabel(provider),
                })),
              ]}
              onChange={(value) =>
                applyParams({ providerPlatform: value === ALL_PLATFORMS ? null : value })
              }
            />
          </span>
          {hasFilters ? (
            <Button type="link" size="small" className="mh-uk-clear" onClick={clearFilters}>
              {t('common:action.clearFilters')}
            </Button>
          ) : null}
          <span className="mh-uk-showcount">
            {statsReady
              ? t('toolbar.showCount', {
                  visible: formatNumber(filteredRows.length, locale),
                  total: formatNumber(rows.length, locale),
                })
              : DASH}
          </span>
        </div>

        {keySourcesQuery.isError ? (
          <div className="mh-uk-alerts">
            <ErrorAlert
              error={keySourcesQuery.error}
              title={statsReady ? t('state.staleTitle') : undefined}
              onRetry={() => void keySourcesQuery.refetch()}
            />
          </div>
        ) : null}

        <span id={RATE_SORT_HINT_ID} className="mh-uk-sr-only">
          {t('aria.sortHint')}
        </span>

        <div className="mh-dp-table-scroll mh-uk-table-wrap" ref={tableScrollRef}>
          <Table<UpstreamKeyRow>
            className="mh-dp-table mh-uk-table"
            rowKey="keyId"
            size="small"
            tableLayout="fixed"
            scroll={{ x: 1140, y: tableBodyHeight > 0 ? tableBodyHeight : undefined }}
            columns={columns}
            dataSource={pageRows}
            loading={keySourcesQuery.isFetching && statsReady}
            locale={{ emptyText: tableEmpty }}
            pagination={false}
            onChange={handleTableChange}
          />
        </div>

        {orderedRows.length > 0 ? (
          <nav className="mh-us-pager mh-uk-pager" aria-label={t('pager.label')}>
            <span className="mh-uk-pager-summary">
              {t('pager.range', {
                start: formatNumber(pageRange.start, locale),
                end: formatNumber(pageRange.end, locale),
                total: formatNumber(pageRange.total, locale),
              })}
            </span>
            <Pagination
              size="small"
              showSizeChanger={false}
              current={pageRange.page}
              pageSize={KEY_PAGE_SIZE}
              total={orderedRows.length}
              onChange={(target) => setPage(clampKeyPage(target, orderedRows.length, KEY_PAGE_SIZE))}
            />
          </nav>
        ) : null}
      </section>
    </Flex>
  );
}

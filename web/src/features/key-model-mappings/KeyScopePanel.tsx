import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, Popconfirm, Skeleton, Table, Tag } from 'antd';
import type { TableColumnsType } from 'antd';
import {
  KeyOutlined,
  PlusOutlined,
  SearchOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/api/client';
import type { KeyModelMappingPage, KeyModelRow, KeyScopeKey } from '@/api/types';
import { errorText } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { enumLabel } from '@/lib/status';
import { formatRateWindowRange, pageRange, scopeCounts } from './model';
import { KeyStateText, ModeCell, TargetFacts, TrafficCell, TrafficLegend } from './parts';

type StandbyView = 'loading' | 'error' | 'noKeys' | 'noMatch';

interface KeyScopeStandbyProps {
  view: StandbyView;
  error?: unknown;
  retrying?: boolean;
  onRetry?: () => void;
  onClearSearch?: () => void;
  onGoKeys?: () => void;
}

/**
 * Right-hand area when no key is selected: initial load, key-rail failure, no keys at all
 * (distinct from "this key has no rows" and "search has no match"), or a search with no keys.
 */
export function KeyScopeStandby({
  view,
  error,
  retrying = false,
  onRetry,
  onClearSearch,
  onGoKeys,
}: KeyScopeStandbyProps) {
  const { t } = useTranslation(['keyModelMappings', 'common']);
  return (
    <div className="mh-kmm-main">
      <section className="mh-dp-panel mh-kmm-panel mh-kmm-standby">
        {view === 'loading' ? (
          <div
            className="mh-kmm-panel-loading"
            role="status"
            aria-label={t('context.loading')}
            aria-busy="true"
          >
            <Skeleton active title paragraph={{ rows: 7 }} />
          </div>
        ) : view === 'error' ? (
          <Alert
            type="error"
            showIcon
            message={t('context.errorTitle')}
            description={errorText(error)}
            action={
              <Button size="small" loading={retrying} onClick={onRetry}>
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : view === 'noKeys' ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="mh-kmm-empty-text">
                <b>{t('key.emptyTitle')}</b>
                <span>{t('key.emptyDescription')}</span>
              </span>
            }
          >
            <Button type="primary" icon={<KeyOutlined aria-hidden="true" />} onClick={onGoKeys}>
              {t('key.emptyAction')}
            </Button>
          </Empty>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="mh-kmm-empty-text">
                <b>{t('key.noMatchTitle')}</b>
                <span>{t('key.noMatchDescription')}</span>
              </span>
            }
          >
            <Button onClick={onClearSearch}>{t('common:action.clearFilters')}</Button>
          </Empty>
        )}
      </section>
    </div>
  );
}

interface KeyScopePanelProps {
  /** Key context from the rows response, or the rail card while rows are still loading. */
  activeKey: KeyScopeKey | null;
  /** Rows for the selected key only; never another key's placeholder data. */
  rows: KeyModelMappingPage | undefined;
  loading: boolean;
  fetching: boolean;
  error: unknown;
  hasKeys: boolean;
  locale: string;
  timeZone: string;
  searchDraft: string;
  committedSearch: string;
  deletingId: number | null;
  deletePending: boolean;
  onSearchChange: (value: string) => void;
  onSearchSubmit: () => void;
  onClearSearch: () => void;
  onRetry: () => void;
  onPageChange: (next: number) => void;
  onSelectFirst: () => void;
  onAdd: () => void;
  onEdit: (row: KeyModelRow) => void;
  onRewrite: (row: KeyModelRow) => void;
  onDelete: (row: KeyModelRow) => void;
}

/**
 * Right-hand workspace: selected-key context (name, prefix, state, rate/strategy/scope
 * chips, real summary counts, primary "新增映射") followed by the server-paginated model
 * table with traffic, handling, static target preflight and row actions.
 */
export function KeyScopePanel({
  activeKey,
  rows,
  loading,
  fetching,
  error,
  hasKeys,
  locale,
  timeZone,
  searchDraft,
  committedSearch,
  deletingId,
  deletePending,
  onSearchChange,
  onSearchSubmit,
  onClearSearch,
  onRetry,
  onPageChange,
  onSelectFirst,
  onAdd,
  onEdit,
  onRewrite,
  onDelete,
}: KeyScopePanelProps) {
  const { t } = useTranslation(['keyModelMappings', 'common']);
  // FR-UI-038 / FR-UX-019: the page root never scrolls on a desktop viewport. The model
  // table body owns its overflow: measure the flex wrapper minus the column header and
  // hand the remaining height to AntD's scroll.y, so the context card, panel head, legend
  // and pager stay in view while only the rows scroll.
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [tableBodyHeight, setTableBodyHeight] = useState(0);
  const tableMounted = rows !== undefined && activeKey !== null;
  useEffect(() => {
    const container = tableScrollRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    // Below 992px the columns stack and the page keeps its own scroll; scroll.y would
    // otherwise pin the table to the last desktop measurement after a live resize.
    const desktop = typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 992px)')
      : null;
    const measure = () => {
      if (desktop && !desktop.matches) {
        setTableBodyHeight(0);
        return;
      }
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
    desktop?.addEventListener('change', measure);
    return () => {
      observer.disconnect();
      desktop?.removeEventListener('change', measure);
    };
    // Re-subscribe after the first scroll.y render: antd swaps the single table for a
    // header table + body table, so the `thead` node that was observed above is replaced.
  }, [tableMounted, tableBodyHeight]);
  const notFound = error instanceof ApiError && error.code === 'key_not_found';
  const errorAction = (
    <span className="mh-kmm-error-actions">
      <Button size="small" loading={fetching} onClick={onRetry}>
        {t('common:action.retry')}
      </Button>
      {notFound && hasKeys ? (
        <Button size="small" onClick={onSelectFirst}>
          {t('context.selectFirst')}
        </Button>
      ) : null}
    </span>
  );

  // A deep link (or a stale selection) to a key the server no longer knows: there is no
  // rail card to draw context from, so the error card owns the whole right-hand area.
  if (!activeKey) {
    if (error) {
      return (
        <div className="mh-kmm-main">
          <section className="mh-dp-panel mh-kmm-panel mh-kmm-standby">
            <Alert
              type="error"
              showIcon
              message={notFound ? t('context.keyNotFound') : t('context.errorTitle')}
              description={errorText(error)}
              action={errorAction}
            />
          </section>
        </div>
      );
    }
    return (
      <div className="mh-kmm-main">
        <div
          className="mh-dp-card mh-kmm-context mh-kmm-context-skeleton"
          role="status"
          aria-label={t('context.loading')}
          aria-busy="true"
        >
          <Skeleton active title paragraph={{ rows: 2 }} />
        </div>
        <section className="mh-dp-panel mh-kmm-panel">
          <div
            className="mh-kmm-panel-loading"
            role="status"
            aria-label={t('table.loading')}
            aria-busy="true"
          >
            <Skeleton active title={false} paragraph={{ rows: 8 }} />
          </div>
        </section>
      </div>
    );
  }

  const stats = activeKey.stats;
  const summary = rows?.summary;
  const observed = summary?.observedModelCount ?? stats.modelCount;
  const explicit = summary?.explicitMappingCount ?? stats.mappingCount;
  const scope = scopeCounts(activeKey.scope);
  const rateRange = formatRateWindowRange(activeKey.minRate, activeKey.maxRate, locale) || t('rate.any');
  const strategy = enumLabel('strategy', activeKey.strategy);
  const scopeLabel =
    scope.mode === 'all'
      ? scope.exclude > 0
        ? t('context.scopeAllExclude', { count: formatNumber(scope.exclude, locale) })
        : t('context.scopeAll')
      : scope.exclude > 0
        ? t('context.scopeAllowExclude', {
            allow: formatNumber(scope.allow, locale),
            exclude: formatNumber(scope.exclude, locale),
          })
        : t('context.scopeAllow', { count: formatNumber(scope.allow, locale) });
  const scopeTitleParts = [
    ...(activeKey.scope.allow ?? []),
    ...(activeKey.scope.exclude ?? []).map((rule) => `!${rule}`),
  ];
  const scopeTitle = scopeTitleParts.length > 0 ? scopeTitleParts.join(', ') : undefined;

  const hasSearch = committedSearch !== '';
  const total = rows?.total ?? 0;
  const rowCount = rows?.summary.rowCount ?? 0;
  const range = rows ? pageRange(rows.total, rows.page, rows.pageSize) : { start: 0, end: 0 };
  const summaryText = rows
    ? rows.total > 0
      ? t('table.summary', {
          start: formatNumber(range.start, locale),
          end: formatNumber(range.end, locale),
          total: formatNumber(rows.total, locale),
        })
      : hasSearch
        ? t('table.matchCount', {
            shown: formatNumber(0, locale),
            total: formatNumber(rowCount, locale),
          })
        : t('table.summaryEmpty')
    : '';

  const emptyText = hasSearch ? (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <span className="mh-kmm-empty-text">
          <b>{t('table.noMatchTitle')}</b>
          <span>{t('table.noMatchDescription')}</span>
        </span>
      }
    >
      <Button size="small" onClick={onClearSearch}>
        {t('common:action.clearFilters')}
      </Button>
    </Empty>
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <span className="mh-kmm-empty-text">
          <b>{t('table.emptyTitle')}</b>
          <span>{t('table.emptyDescription')}</span>
        </span>
      }
    >
      <Button size="small" type="primary" icon={<PlusOutlined aria-hidden="true" />} onClick={onAdd}>
        {t('table.emptyAction')}
      </Button>
    </Empty>
  );

  const columns: TableColumnsType<KeyModelRow> = [
    {
      title: t('table.columns.source'),
      dataIndex: 'sourceModel',
      key: 'source',
      width: 190,
      render: (_value, row) => (
        <span className="mh-kmm-source">
          <span className="mh-kmm-model" title={row.sourceModel}>
            {row.sourceModel}
          </span>
          {row.traffic.protocols.length > 0 ? (
            <span className="mh-kmm-protocols">{row.traffic.protocols.join(' · ')}</span>
          ) : null}
          {!row.sourceAllowed ? (
            <span className="mh-kmm-warn-line">
              <WarningFilled aria-hidden="true" />
              {row.mapped ? t('source.deniedMapped') : t('source.deniedDirect')}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      title: t('table.columns.traffic'),
      key: 'traffic',
      width: 196,
      render: (_value, row) => <TrafficCell traffic={row.traffic} locale={locale} />,
    },
    {
      title: t('table.columns.mode'),
      key: 'mode',
      width: 132,
      render: (_value, row) => <ModeCell row={row} locale={locale} timeZone={timeZone} />,
    },
    {
      title: t('table.columns.target'),
      key: 'target',
      width: 302,
      render: (_value, row) => (
        <span className="mh-kmm-target-cell">
          <span className="mh-kmm-target-line">
            {row.mapped ? (
              <span className="mh-kmm-target-arrow" aria-hidden="true">
                →
              </span>
            ) : null}
            <span
              className={`mh-kmm-model${row.mapped ? ' is-target' : ''}`}
              title={row.targetModel}
            >
              {row.targetModel}
            </span>
            {row.target.routeId !== null ? (
              <span className="mh-kmm-route-id">#{row.target.routeId}</span>
            ) : null}
          </span>
          <TargetFacts info={row.target} locale={locale} />
        </span>
      ),
    },
    {
      title: t('table.columns.actions'),
      key: 'actions',
      width: 116,
      render: (_value, row) => (
        <span className="mh-kmm-actions">
          {row.mapped ? (
            <Button
              type="link"
              size="small"
              disabled={deletePending}
              onClick={() => onEdit(row)}
            >
              {t('common:action.edit')}
            </Button>
          ) : (
            <Button
              type="link"
              size="small"
              disabled={deletePending}
              onClick={() => onRewrite(row)}
            >
              {t('table.rewrite')}
            </Button>
          )}
          {row.mapped ? (
            <Popconfirm
              title={t('table.deleteConfirmTitle')}
              description={t('table.deleteConfirmDescription', {
                source: row.sourceModel,
                target: row.targetModel,
              })}
              okText={t('common:action.delete')}
              cancelText={t('common:action.cancel')}
              okButtonProps={{ danger: true }}
              disabled={row.mappingId === null || deletePending}
              onConfirm={() => onDelete(row)}
            >
              <Button
                type="link"
                size="small"
                danger
                loading={deletingId !== null && deletingId === row.mappingId}
                disabled={deletePending || row.mappingId === null}
              >
                {t('common:action.delete')}
              </Button>
            </Popconfirm>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <div className="mh-kmm-main">
      <header className="mh-dp-card mh-kmm-context">
        <div className="mh-kmm-context-main">
          <span className="mh-kmm-context-icon" aria-hidden="true">
            <KeyOutlined />
          </span>
          <div className="mh-kmm-context-text">
            <div className="mh-kmm-context-title-row">
              <h2 className="mh-kmm-context-name" title={activeKey.name}>
                {activeKey.name}
              </h2>
              <KeyStateText keyInfo={activeKey} />
              <Tag bordered={false} className="mh-kmm-only-tag">
                {t('context.onlyThisKey')}
              </Tag>
            </div>
            <div className="mh-kmm-context-meta">
              {activeKey.prefix ? (
                <code className="mh-kmm-prefix" title={activeKey.prefix}>
                  {`${activeKey.prefix}…`}
                </code>
              ) : null}
              <span>#{activeKey.id}</span>
            </div>
            <div className="mh-kmm-context-chips">
              <Tag bordered={false} className="mh-kmm-chip">
                {t('context.rate', { range: rateRange })}
              </Tag>
              <Tag bordered={false} className="mh-kmm-chip">
                {t('context.strategy', { strategy })}
              </Tag>
              <Tag bordered={false} className="mh-kmm-chip" title={scopeTitle}>
                {scopeLabel}
              </Tag>
            </div>
          </div>
        </div>
        <div className="mh-kmm-context-side">
          <div className="mh-kmm-context-stats">
            <span className="mh-kmm-stat">
              <span className="mh-kmm-stat-label">{t('context.requests')}</span>
              <b className="mh-kmm-stat-value">{formatNumber(stats.requestCount, locale)}</b>
            </span>
            <span className="mh-kmm-stat">
              <span className="mh-kmm-stat-label">{t('context.succeeded')}</span>
              <b className="mh-kmm-stat-value is-ok">{formatNumber(stats.succeeded, locale)}</b>
            </span>
            <span className="mh-kmm-stat">
              <span className="mh-kmm-stat-label">{t('context.observed')}</span>
              <b className="mh-kmm-stat-value">{formatNumber(observed, locale)}</b>
            </span>
            <span className="mh-kmm-stat">
              <span className="mh-kmm-stat-label">{t('context.explicit')}</span>
              <b className="mh-kmm-stat-value is-brand">{formatNumber(explicit, locale)}</b>
            </span>
          </div>
          <Button type="primary" icon={<PlusOutlined aria-hidden="true" />} onClick={onAdd}>
            {t('context.add')}
          </Button>
        </div>
      </header>

      <section className="mh-dp-panel mh-kmm-panel" aria-label={t('table.title')}>
        <div className="mh-kmm-panel-head">
          <div className="mh-kmm-panel-title-row">
            <h3 className="mh-kmm-panel-title">{t('table.title')}</h3>
            {rows ? (
              <span className="mh-kmm-count-pill">
                {hasSearch
                  ? t('table.matchCount', {
                      shown: formatNumber(total, locale),
                      total: formatNumber(rowCount, locale),
                    })
                  : t('table.count', { count: formatNumber(rowCount, locale) })}
              </span>
            ) : null}
          </div>
          <Input
            size="small"
            className="mh-kmm-table-search"
            prefix={<SearchOutlined aria-hidden="true" />}
            allowClear
            value={searchDraft}
            onChange={(event) => onSearchChange(event.target.value)}
            onPressEnter={onSearchSubmit}
            placeholder={t('table.searchPlaceholder')}
            aria-label={t('table.searchAria')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        {rows && error ? (
          <Alert
            className="mh-kmm-panel-alert"
            type="warning"
            showIcon
            message={t('table.refreshError')}
            action={
              <Button size="small" loading={fetching} onClick={onRetry}>
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}

        {rows ? (
          <>
            <div className="mh-kmm-table-scroll" ref={tableScrollRef}>
              <Table<KeyModelRow>
                className="mh-dp-table mh-kmm-table"
                rowKey="sourceModel"
                size="small"
                tableLayout="fixed"
                columns={columns}
                dataSource={rows.items}
                loading={fetching}
                pagination={false}
                scroll={{ x: 936, y: tableBodyHeight > 0 ? tableBodyHeight : undefined }}
                locale={{ emptyText }}
                rowClassName={(row) => (row.mapped ? 'mh-kmm-row is-mapped' : 'mh-kmm-row')}
              />
            </div>
            <TrafficLegend />
            <div className="mh-dp-table-footer mh-kmm-pager">
              <span className="mh-dp-table-footer-summary">{summaryText}</span>
              <div className="mh-dp-table-footer-controls">
                <Button
                  size="small"
                  disabled={fetching || rows.page <= 1}
                  onClick={() => onPageChange(Math.max(1, rows.page - 1))}
                >
                  {t('pager.prev')}
                </Button>
                <Button
                  size="small"
                  disabled={fetching || rows.page >= rows.totalPages}
                  onClick={() => onPageChange(rows.page + 1)}
                >
                  {t('pager.next')}
                </Button>
                <span className="mh-dp-page-indicator">
                  {t('table.pageIndicator', {
                    page: formatNumber(rows.page, locale),
                    pages: formatNumber(rows.totalPages, locale),
                  })}
                </span>
              </div>
            </div>
          </>
        ) : loading ? (
          <div
            className="mh-kmm-panel-loading"
            role="status"
            aria-label={t('table.loading')}
            aria-busy="true"
          >
            <Skeleton active title={false} paragraph={{ rows: 8 }} />
          </div>
        ) : error ? (
          <div className="mh-kmm-panel-error">
            <Alert
              type="error"
              showIcon
              message={notFound ? t('context.keyNotFound') : t('context.errorTitle')}
              description={errorText(error)}
              action={errorAction}
            />
          </div>
        ) : (
          <div
            className="mh-kmm-panel-loading"
            role="status"
            aria-label={t('table.loading')}
            aria-busy="true"
          >
            <Skeleton active title={false} paragraph={{ rows: 8 }} />
          </div>
        )}
      </section>
    </div>
  );
}

import { Alert, Button, Empty, Input, Skeleton } from 'antd';
import {
  CheckCircleFilled,
  KeyOutlined,
  LeftOutlined,
  RightOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { KeyScopeKey, KeyScopeKeyPage } from '@/api/types';
import { errorText } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { enumLabel } from '@/lib/status';
import { formatRateWindowRange } from './model';
import { KeyStateText } from './parts';

interface KeyRailProps {
  data: KeyScopeKeyPage | undefined;
  /** First load with no data yet: show skeleton cards. */
  loading: boolean;
  fetching: boolean;
  error: unknown;
  locale: string;
  /** Committed server search, used to tell "no keys yet" from "no match". */
  query: string;
  searchDraft: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: () => void;
  onClearSearch: () => void;
  selectedKeyId: number | null;
  onSelect: (key: KeyScopeKey) => void;
  page: number;
  onPageChange: (next: number) => void;
  onRetry: () => void;
  onGoKeys: () => void;
}

/**
 * Left rail: server-paginated distribution keys (pageSize 6) with server-side search.
 * Every number on a card comes from the API: requests, observed models, explicit mappings,
 * rate window and enabled/revoked state. Clicking a card selects that key only.
 */
export function KeyRail({
  data,
  loading,
  fetching,
  error,
  locale,
  query,
  searchDraft,
  onSearchChange,
  onSearchSubmit,
  onClearSearch,
  selectedKeyId,
  onSelect,
  page,
  onPageChange,
  onRetry,
  onGoKeys,
}: KeyRailProps) {
  const { t } = useTranslation(['keyModelMappings', 'common']);
  const hasData = data !== undefined;
  const items = data?.items ?? [];
  const showSkeleton = loading && !hasData;

  return (
    <aside className="mh-dp-card mh-kmm-rail" aria-label={t('key.railTitle')}>
      <div className="mh-kmm-rail-head">
        <div className="mh-kmm-rail-title-row">
          <h2 className="mh-kmm-rail-title">
            <KeyOutlined aria-hidden="true" />
            {t('key.railTitle')}
          </h2>
          {hasData ? (
            <span className="mh-kmm-count-pill">
              {t('key.count', { total: formatNumber(data.total, locale) })}
            </span>
          ) : null}
        </div>
        <Input
          size="small"
          className="mh-kmm-rail-search"
          prefix={<SearchOutlined aria-hidden="true" />}
          allowClear
          value={searchDraft}
          onChange={(event) => onSearchChange(event.target.value)}
          onPressEnter={onSearchSubmit}
          placeholder={t('key.searchPlaceholder')}
          aria-label={t('key.searchAria')}
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      {showSkeleton ? (
        <div
          className="mh-kmm-key-list"
          role="status"
          aria-label={t('key.loading')}
          aria-busy="true"
        >
          {[0, 1, 2].map((item) => (
            <div key={item} className="mh-kmm-key mh-kmm-key-skeleton">
              <Skeleton active title={false} paragraph={{ rows: 2 }} />
            </div>
          ))}
        </div>
      ) : error && !hasData ? (
        <Alert
          className="mh-kmm-rail-alert"
          type="error"
          showIcon
          message={t('key.errorTitle')}
          description={errorText(error)}
          action={
            <Button size="small" loading={fetching} onClick={onRetry}>
              {t('common:action.retry')}
            </Button>
          }
        />
      ) : hasData && items.length === 0 ? (
        query ? (
          <Empty
            className="mh-kmm-rail-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="mh-kmm-empty-text">
                <b>{t('key.noMatchTitle')}</b>
                <span>{t('key.noMatchDescription')}</span>
              </span>
            }
          >
            <Button size="small" onClick={onClearSearch}>
              {t('common:action.clearFilters')}
            </Button>
          </Empty>
        ) : (
          <Empty
            className="mh-kmm-rail-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="mh-kmm-empty-text">
                <b>{t('key.emptyTitle')}</b>
                <span>{t('key.emptyDescription')}</span>
              </span>
            }
          >
            <Button size="small" type="primary" onClick={onGoKeys}>
              {t('key.emptyAction')}
            </Button>
          </Empty>
        )
      ) : hasData ? (
        <>
          {error ? (
            <Alert
              className="mh-kmm-rail-alert"
              type="warning"
              showIcon
              message={t('key.refreshError')}
              action={
                <Button size="small" loading={fetching} onClick={onRetry}>
                  {t('common:action.retry')}
                </Button>
              }
            />
          ) : null}
          <div
            className={`mh-kmm-key-list${fetching ? ' is-fetching' : ''}`}
            aria-busy={fetching}
          >
            {items.map((key) => {
              const selected = key.id === selectedKeyId;
              const rateRange =
                formatRateWindowRange(key.minRate, key.maxRate, locale) || t('rate.any');
              return (
                <button
                  key={key.id}
                  type="button"
                  className={`mh-kmm-key${selected ? ' is-selected' : ''}`}
                  aria-pressed={selected}
                  onClick={() => onSelect(key)}
                >
                  <span className="mh-kmm-key-head">
                    <span className="mh-kmm-key-icon" aria-hidden="true">
                      <KeyOutlined />
                    </span>
                    <span className="mh-kmm-key-main">
                      <span className="mh-kmm-key-name-row">
                        <span className="mh-kmm-key-name" title={key.name}>
                          {key.name}
                        </span>
                        <KeyStateText keyInfo={key} />
                      </span>
                      <span className="mh-kmm-key-meta">
                        {key.prefix ? (
                          <code className="mh-kmm-prefix" title={key.prefix}>
                            {`${key.prefix}…`}
                          </code>
                        ) : null}
                        <span>#{key.id}</span>
                        <span className="mh-kmm-key-strategy">
                          {enumLabel('strategy', key.strategy)}
                        </span>
                      </span>
                    </span>
                    {selected ? (
                      <CheckCircleFilled className="mh-kmm-key-check" aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className="mh-kmm-key-stats">
                    <span>{t('key.requests', { count: formatNumber(key.stats.requestCount, locale) })}</span>
                    <span>{t('key.models', { count: formatNumber(key.stats.modelCount, locale) })}</span>
                    <span>{t('key.mappings', { count: formatNumber(key.stats.mappingCount, locale) })}</span>
                    <span className="mh-kmm-key-rate" title={t('context.rate', { range: rateRange })}>
                      {rateRange}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mh-kmm-rail-foot">
            <span className="mh-kmm-pager-info">
              {t('key.pager', {
                page: formatNumber(page, locale),
                pages: formatNumber(data.totalPages, locale),
              })}
            </span>
            <div className="mh-kmm-pager-actions">
              <Button
                size="small"
                icon={<LeftOutlined aria-hidden="true" />}
                aria-label={t('pager.prev')}
                disabled={fetching || page <= 1}
                onClick={() => onPageChange(page - 1)}
              >
                {t('pager.prev')}
              </Button>
              <Button
                size="small"
                aria-label={t('pager.next')}
                disabled={fetching || page >= data.totalPages}
                onClick={() => onPageChange(page + 1)}
              >
                {t('pager.next')}
                <RightOutlined aria-hidden="true" />
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </aside>
  );
}

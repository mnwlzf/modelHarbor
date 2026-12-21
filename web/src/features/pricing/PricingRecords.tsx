import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Empty, Flex, Select, Table, Tag, Tooltip, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import type { PricingDownstreamKey, PricingRecord } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { DASH, formatDateTime, formatNumber, formatRateString, formatUsd } from '@/lib/format';
import { labelOrRaw, upstreamLabel } from '../cost/report-labels';
import type { ReportFilterController } from '../cost/use-report-filters';
import { recordDownstreamKeyName } from './pricing-utils';

const CHECK_KEYS: Record<string, string> = {
  ok: 'records.check.ok',
  incomplete: 'records.check.incomplete',
  components_mismatch: 'records.check.components_mismatch',
  rate_mismatch: 'records.check.rate_mismatch',
};

const SOURCE_KEYS: Record<string, string> = {
  actual: 'records.source.actual',
  rate_derived: 'records.source.rate_derived',
  quota_derived: 'records.source.quota_derived',
  explicit_rejection: 'records.source.explicit_rejection',
  unknown: 'records.source.unknown',
};

export function usePricingRecordsColumns(keyLookup: Record<number, string>): TableColumnsType<PricingRecord> {
  const { t, i18n } = useTranslation(['pricing', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();

  return [
    {
      title: t('records.startedAt'),
      dataIndex: 'startedAt',
      width: 138,
      render: (value: string | null) => (
        <time className="mh-px-time" dateTime={value ?? undefined}>
          {formatDateTime(value, locale, timeZone)}
        </time>
      ),
    },
    {
      title: t('records.request'),
      key: 'request',
      width: 100,
      render: (_, record) => {
        // Same dual-parameter deep link as before: q for the request-log plan query and
        // request for the current request-log detail drawer.
        const id = encodeURIComponent(String(record.requestId));
        return (
          <Tooltip title={t('records.requestLink', { id: record.requestId })}>
            <Typography.Text copyable={{ text: String(record.requestId) }}>
              <Link
                to={`/requests?q=${id}&request=${id}`}
                aria-label={t('records.requestLink', { id: record.requestId })}
                onClick={(event) => event.stopPropagation()}
              >
                #{record.requestId}
              </Link>
            </Typography.Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('records.model'),
      dataIndex: 'model',
      width: 144,
      render: (value: string) =>
        value ? (
          <Tooltip title={value}>
            <span className="mh-px-wrap">{value}</span>
          </Tooltip>
        ) : (
          <span className="mh-px-muted">{DASH}</span>
        ),
    },
    {
      title: t('records.upstream'),
      key: 'upstream',
      width: 196,
      render: (_, record) => {
        const label = upstreamLabel({
          siteName: record.siteName,
          siteId: record.siteId,
          accountName: record.accountName,
          accountId: record.accountId,
          tokenName: record.tokenName,
          tokenId: record.tokenId,
        });
        return (
          <Tooltip title={label}>
            <span className="mh-px-wrap">{label}</span>
          </Tooltip>
        );
      },
    },
    {
      title: t('records.downstreamKey'),
      key: 'downstreamKey',
      width: 122,
      render: (_, record) => {
        const name = recordDownstreamKeyName(record.keyId, keyLookup);
        return name === DASH ? (
          <span className="mh-px-muted">{DASH}</span>
        ) : (
          <Tag className="mh-px-key-tag">{name}</Tag>
        );
      },
    },
    {
      title: t('records.inputPrice'),
      dataIndex: 'inputPrice',
      width: 92,
      align: 'right',
      render: (value: string | null) => <span className="mh-px-num">{formatUsd(value, locale)}</span>,
    },
    {
      title: t('records.outputPrice'),
      dataIndex: 'outputPrice',
      width: 92,
      align: 'right',
      render: (value: string | null) => <span className="mh-px-num">{formatUsd(value, locale)}</span>,
    },
    {
      title: t('records.cachePrice'),
      key: 'cachePrice',
      width: 140,
      align: 'right',
      render: (_, record) => (
        <span className="mh-px-num">
          {t('records.cachePriceValue', {
            read: formatUsd(record.cacheReadPrice, locale),
            write: formatUsd(record.cacheCreationPrice, locale),
          })}
        </span>
      ),
    },
    {
      title: t('records.effective'),
      key: 'effective',
      width: 152,
      align: 'right',
      render: (_, record) => (
        <span className="mh-px-num">
          {t('records.effectiveValue', {
            input: formatUsd(record.effectiveInputPrice, locale),
            output: formatUsd(record.effectiveOutputPrice, locale),
          })}
        </span>
      ),
    },
    {
      title: t('records.rate'),
      dataIndex: 'rateMultiplier',
      width: 64,
      align: 'right',
      render: (value: string | null) => <span className="mh-px-num">{formatRateString(value, locale)}</span>,
    },
    {
      title: t('records.cost'),
      key: 'cost',
      width: 176,
      align: 'right',
      render: (_, record) => (
        <span className="mh-px-num">
          {t('records.costValue', {
            actual: formatUsd(record.actualCostUsd, locale, { maxFractionDigits: 8 }),
            listed: formatUsd(record.listedCostUsd, locale),
          })}
        </span>
      ),
    },
    {
      title: t('records.tokens'),
      key: 'tokens',
      width: 216,
      render: (_, record) => (
        <span className="mh-px-num">
          {t('records.tokensValue', {
            input: formatNumber(record.inputTokens, locale),
            output: formatNumber(record.outputTokens, locale),
            read: formatNumber(record.cacheReadTokens, locale),
            write: formatNumber(record.cacheCreationTokens, locale),
          })}
        </span>
      ),
    },
    {
      title: t('records.checkColumn'),
      key: 'check',
      width: 160,
      render: (_, record) => (
        <Flex wrap gap={4} align="center">
          {record.costCheck ? (
            <Tag color={record.costCheck === 'ok' ? 'green' : 'orange'} className="mh-px-tag">
              {labelOrRaw(CHECK_KEYS, record.costCheck, 'pricing')}
            </Tag>
          ) : null}
          {record.costSource ? (
            <Tag className="mh-px-tag">{labelOrRaw(SOURCE_KEYS, record.costSource, 'pricing')}</Tag>
          ) : null}
        </Flex>
      ),
    },
    {
      title: t('records.longContext'),
      dataIndex: 'longContext',
      width: 88,
      render: (value: boolean) =>
        value ? (
          <Tag color="orange" className="mh-px-tag">
            {t('records.longTag')}
          </Tag>
        ) : (
          <span className="mh-px-muted">{DASH}</span>
        ),
    },
    {
      title: t('records.serviceTier'),
      dataIndex: 'serviceTier',
      width: 86,
      render: (value: string) =>
        value === 'priority' ? (
          <Tag color="blue" className="mh-px-tag">
            {t('records.tierPriority')}
          </Tag>
        ) : (
          <span className="mh-px-muted">{t('records.tierStandard')}</span>
        ),
    },
  ];
}

export interface PricingRecordsProps {
  items: PricingRecord[];
  total: number;
  loading: boolean;
  error: unknown;
  controller: ReportFilterController;
  keyLookup: Record<number, string>;
  keys: PricingDownstreamKey[];
  onKeyChange: (keyId: number | undefined) => void;
  bodyHeight: number;
  onOpenRequest: (requestId: number) => void;
}

// FR-BILL-028 / FR-UI-031: per-row reconciled unit prices with server-side paging and
// filters. Downstream key attribution maps record.keyId through the downstream-check key
// list; unknown ids show a dash. Rows and request IDs keep the /requests deep link.
export default function PricingRecords({
  items,
  total,
  loading,
  error,
  controller,
  keyLookup,
  keys,
  onKeyChange,
  bodyHeight,
  onOpenRequest,
}: PricingRecordsProps) {
  const { t, i18n } = useTranslation(['pricing', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const columns = usePricingRecordsColumns(keyLookup);
  const keyFilterActive = controller.filters.keyId !== undefined;
  const keyName = keyFilterActive ? recordDownstreamKeyName(controller.filters.keyId, keyLookup) : DASH;

  const emptyText = error ? (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('common:state.errorTitle')} />
  ) : controller.page > 1 && total > 0 ? (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('records.pageEmpty')}>
      <Button type="primary" size="small" onClick={() => controller.setPage(1)}>
        {t('records.firstPage')}
      </Button>
    </Empty>
  ) : controller.hasEntityFilters || keyFilterActive ? (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Flex vertical gap={4}>
          <Typography.Text strong>{t('common:state.noMatchTitle')}</Typography.Text>
          <Typography.Text type="secondary">{t('common:state.noMatchDescription')}</Typography.Text>
          <Button size="small" onClick={() => controller.clearFiltersWith({ KeyId: undefined })}>
            {t('common:action.clearFilters')}
          </Button>
        </Flex>
      }
    />
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <Flex vertical gap={4}>
          <Typography.Text strong>{t('records.empty')}</Typography.Text>
          <Typography.Text type="secondary">{t('records.emptyHint')}</Typography.Text>
        </Flex>
      }
    />
  );

  return (
    <>
      <div className="mh-px-rec-head">
        <div className="mh-px-rec-title">
          <h2>{t('records.title')}</h2>
          <span>{t('records.subtitle', { count: formatNumber(total, locale) })}</span>
        </div>
        <div className="mh-px-rec-tools">
          {keyFilterActive ? (
            <Tag closable onClose={() => onKeyChange(undefined)} className="mh-px-key-tag">
              {t('records.keyTag', { name: keyName })}
            </Tag>
          ) : null}
          <Select<number>
            size="small"
            allowClear
            showSearch
            optionFilterProp="label"
            className="mh-px-key-select"
            value={keyFilterActive ? controller.filters.keyId : undefined}
            placeholder={t('records.keyFilterPlaceholder')}
            aria-label={t('records.keyFilterAria')}
            options={keys.map((key) => ({ value: key.id, label: key.name }))}
            onChange={(value) => onKeyChange(value)}
          />
        </div>
      </div>
      <Table<PricingRecord>
        className="mh-px-table mh-px-rec-table"
        rowKey={(record) => `${record.requestId}:${record.sequence}`}
        size="small"
        tableLayout="fixed"
        loading={loading}
        columns={columns}
        dataSource={items}
        scroll={{ x: 1880, y: bodyHeight > 0 ? bodyHeight : undefined }}
        locale={{ emptyText }}
        rowClassName={() => 'mh-px-rec-row'}
        onRow={(record) => ({
          tabIndex: 0,
          role: 'button',
          'aria-label': t('records.requestLink', { id: record.requestId }),
          onClick: () => onOpenRequest(record.requestId),
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpenRequest(record.requestId);
            }
          },
        })}
        pagination={false}
      />
    </>
  );
}

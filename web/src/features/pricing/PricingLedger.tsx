import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Alert, Button, Empty, Input, Select, Table, Tag } from 'antd';
import type { TableColumnsType } from 'antd';
import { LineChartOutlined, RightOutlined } from '@ant-design/icons';
import type {
  PricingBenchmarkReport,
  PricingBenchmarkRow,
  PricingDownstreamPair,
  PricingDownstreamReport,
  PricingReport,
  PricingStandardsStatus,
  PricingUpstream,
} from '@/api/types';
import {
  DASH,
  formatDateTime,
  formatNumber,
  formatPercentFloor,
  formatRateString,
} from '@/lib/format';
import type { PricingSeriesFocus } from './PricingSeriesDrawer';
import {
  ALERT_DIRECTIONS,
  PRICE_CLASSES,
  auditClassOf,
  auditRowReason,
  classEffectivePrice,
  classWeightedEffectivePrice,
  compareDecimalStrings,
  downstreamBillingRateOf,
  effectiveRateOf,
  filterLedgerUpstreams,
  flaggedClasses,
  formatCostUsd,
  formatMultiplier,
  formatPriceUsd,
  hasLedgerSignal,
  laneDownstreamVerdict,
  laneDownstreamNames,
  laneKeyOf,
  ledgerModelOptions,
  matchAuditRow,
  pairsForLane,
  signedMultiplierX,
  subtractDecimalStrings,
  type PriceClass,
} from './pricing-utils';

const CLASS_KEYS: Record<string, string> = {
  input: 'class.input',
  output: 'class.output',
  cacheRead: 'class.cacheRead',
  cacheCreation: 'class.cacheCreation',
};

const DIRECTION_KEYS: Record<string, string> = {
  flat: 'direction.flat',
  up: 'direction.up',
  down: 'direction.down',
  tiered: 'direction.tiered',
  mixed: 'direction.mixed',
};

const FLAG_KEYS: Record<string, string> = {
  raised: 'flag.raised',
  lowered: 'flag.lowered',
  tiered: 'flag.tiered',
  mixed: 'flag.mixed',
  above_peers: 'flag.above_peers',
  above_configured: 'flag.above_configured',
  rate_changed: 'flag.rate_changed',
};

const REASON_KEYS: Record<string, string> = {
  standard_not_found: 'reason.standard_not_found',
  standard_ambiguous: 'reason.standard_ambiguous',
  standard_price_missing: 'reason.standard_price_missing',
  standard_price_zero: 'reason.standard_price_zero',
  group_multiplier_missing: 'reason.group_multiplier_missing',
  upstream_price_missing: 'reason.upstream_price_missing',
  upstream_weighted_missing: 'reason.upstream_weighted_missing',
  audit_failed: 'reason.audit_failed',
};

const STANDARD_STATUS_KEYS: Record<string, string> = {
  below: 'standardStatus.below',
  equal: 'standardStatus.equal',
  inverted: 'standardStatus.inverted',
  unavailable: 'standardStatus.unavailable',
};

const FLAG_COLORS: Record<string, string> = {
  raised: 'orange',
  lowered: 'orange',
  tiered: 'blue',
  mixed: 'blue',
  above_peers: 'orange',
  above_configured: 'orange',
  rate_changed: 'default',
};

const DIRECTION_COLORS: Record<string, string> = {
  flat: 'default',
  up: 'orange',
  down: 'blue',
  tiered: 'blue',
  mixed: 'orange',
};

const STANDARD_STATUS_COLORS: Record<string, string> = {
  below: 'green',
  equal: 'orange',
  inverted: 'red',
  unavailable: 'default',
};

const PRICE_COL_KEYS: Record<PriceClass, string> = {
  input: 'ledger.col.input',
  output: 'ledger.col.output',
  cacheRead: 'ledger.col.cacheRead',
  cacheCreation: 'ledger.col.cacheCreation',
};

function statusLabel(t: TFunction, status: string): string {
  return t(STANDARD_STATUS_KEYS[status] ?? 'standardStatus.unavailable');
}

function reasonLabel(t: TFunction, code: string | null | undefined): string {
  return t(REASON_KEYS[code ?? ''] ?? 'reason.unknown');
}

function classLabel(t: TFunction, code: string | null | undefined): string {
  if (!code) return '';
  return CLASS_KEYS[code] ? t(CLASS_KEYS[code]) : code;
}

function flagLabel(t: TFunction, code: string): string {
  return FLAG_KEYS[code] ? t(FLAG_KEYS[code]) : code;
}

function directionLabel(t: TFunction, code: string): string {
  return DIRECTION_KEYS[code] ? t(DIRECTION_KEYS[code]) : code;
}

export interface PricingLedgerProps {
  report?: PricingReport;
  audit?: PricingBenchmarkReport;
  downstream?: PricingDownstreamReport;
  standards?: PricingStandardsStatus;
  reportLoading: boolean;
  reportError: unknown;
  auditError: unknown;
  downstreamError: unknown;
  filter: { siteId?: number; accountId?: number; tokenId?: number; model?: string };
  onModelChange: (model: string | undefined) => void;
  onOpenSeries: (focus: PricingSeriesFocus) => void;
  onGotoDownstream: () => void;
  onRetryAudit: () => void;
  onRetryDownstream: () => void;
  locale: string;
  timeZone: string;
}

// FR-BILL-043 / FR-UI-033: the upstream quote ledger (option B). The window report is
// fetched without entity filters; every control here filters in memory, so the summary
// bar is always the window total and the standard/downstream read models never drift.
export default function PricingLedger({
  report,
  audit,
  downstream,
  standards,
  reportLoading,
  reportError,
  auditError,
  downstreamError,
  filter,
  onModelChange,
  onOpenSeries,
  onGotoDownstream,
  onRetryAudit,
  onRetryDownstream,
  locale,
  timeZone,
}: PricingLedgerProps) {
  const { t } = useTranslation(['pricing', 'common']);
  const [onlySignal, setOnlySignal] = useState(false);
  const [search, setSearch] = useState('');
  const [expandedLane, setExpandedLane] = useState<string | null>(null);

  const upstreams = report?.upstreams ?? [];
  const pairs = downstream?.pairs ?? [];
  const totals = report?.totals;
  const auditSummary = audit?.summary;
  const ds = downstream?.summary;

  const filtered = useMemo(
    () =>
      filterLedgerUpstreams(
        upstreams,
        {
          siteId: filter.siteId,
          accountId: filter.accountId,
          tokenId: filter.tokenId,
          model: filter.model,
          onlySignal,
          search,
        },
        (upstream) => laneDownstreamNames(pairs, upstream),
      ),
    [upstreams, pairs, filter.siteId, filter.accountId, filter.tokenId, filter.model, onlySignal, search],
  );

  const linkedModels = useMemo(
    () =>
      ledgerModelOptions(upstreams, {
        siteId: filter.siteId,
        accountId: filter.accountId,
        tokenId: filter.tokenId,
      }),
    [upstreams, filter.siteId, filter.accountId, filter.tokenId],
  );
  const modelOptions = useMemo(() => {
    const list = [...linkedModels];
    if (filter.model && !list.includes(filter.model)) list.unshift(filter.model);
    return list;
  }, [linkedModels, filter.model]);

  const sourceCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const upstream of upstreams) counts.set(upstream.model, (counts.get(upstream.model) ?? 0) + 1);
    return counts;
  }, [upstreams]);

  const activeExpanded = expandedLane && filtered.some((upstream) => laneKeyOf(upstream) === expandedLane) ? expandedLane : null;
  const toggleLane = (key: string) => setExpandedLane((previous) => (previous === key ? null : key));

  const auditFor = (upstream: PricingUpstream): PricingBenchmarkRow | null => matchAuditRow(audit?.rows ?? [], upstream);

  const coverageText = totals && totals.rows > 0 ? formatPercentFloor(totals.matched, totals.rows, locale, 1) : DASH;
  const coverageWidth =
    totals && totals.rows > 0 ? `${Math.min(100, Math.max(0, (totals.matched / totals.rows) * 100)).toFixed(1)}%` : '0%';
  const fmt = (value: number | null | undefined): string => (value === null || value === undefined ? DASH : formatNumber(value, locale));

  const snapshotTime = report?.generatedAt ? formatDateTime(report.generatedAt, locale, timeZone) : null;
  const syncTime = standards?.state.lastSuccessAt ? formatDateTime(standards.state.lastSuccessAt, locale, timeZone) : null;

  const priceColumns: TableColumnsType<PricingUpstream> = PRICE_CLASSES.map((cls) => ({
    title: t(PRICE_COL_KEYS[cls]),
    key: cls,
    width: 108,
    render: (_: unknown, upstream: PricingUpstream) => {
      const item = upstream[cls];
      if (item.current === null || item.current === undefined) {
        return (
          <div className="mh-px-price is-missing">
            <span className="mh-px-price-now">{DASH}</span>
            <span className="mh-px-price-base">{t('ledger.cell.noUsage')}</span>
          </div>
        );
      }
      const effective = classEffectivePrice(upstream, cls);
      return (
        <div className="mh-px-price">
          <span className="mh-px-price-now">{formatPriceUsd(item.current, locale)}</span>
          <span className="mh-px-price-base">
            {t('ledger.cell.baseline', { price: formatPriceUsd(item.baseline, locale) })}
            {item.levels > 1 ? t('ledger.cell.levelsSuffix', { count: formatNumber(item.levels, locale) }) : ''}
          </span>
          <span className="mh-px-price-eff">{t('ledger.cell.effective', { price: formatPriceUsd(effective, locale) })}</span>
        </div>
      );
    },
  }));

  const columns: TableColumnsType<PricingUpstream> = [
    {
      title: t('ledger.col.model'),
      key: 'model',
      width: 142,
      render: (_, upstream) => (
        <div className="mh-px-model">
          <strong>{upstream.model || DASH}</strong>
          <span>{sourceCount.get(upstream.model) && sourceCount.get(upstream.model)! > 1 ? t('ledger.cell.dualSource') : t('ledger.cell.singleSource')}</span>
        </div>
      ),
    },
    {
      title: t('ledger.col.upstream'),
      key: 'upstream',
      width: 226,
      render: (_, upstream) => {
        const lanePairs = pairsForLane(pairs, upstream);
        return (
          <div className="mh-px-upstream">
            <strong>{upstream.siteName || DASH}</strong>
            <small>
              {upstream.accountName} · {upstream.tokenName} · Key #{upstream.tokenId}
            </small>
            {lanePairs.length === 0 ? (
              <span className="mh-px-downlink is-muted">{downstreamError && !downstream ? t('ledger.cell.downUnavailable') : t('ledger.cell.downNone')}</span>
            ) : (
              lanePairs.map((pair) => {
                const verdict = laneDownstreamVerdict(pair, upstream.model);
                const tone = verdict === 'inverted' ? 'is-danger' : verdict === 'clear' ? '' : 'is-unverified';
                const suffix = verdict === 'inverted'
                  ? t('ledger.cell.downInverted')
                  : verdict === 'clear'
                    ? t('ledger.cell.downClear')
                    : t('ledger.cell.downUnverified');
                const capText = pair.downstream.maxRate !== null && pair.downstream.maxRate !== undefined
                  ? t('ledger.cell.downTitle', { rate: pair.downstream.maxRate })
                  : t('ledger.cell.downTitleUnlimited');
                return (
                  <span key={pair.id} className={`mh-px-downlink ${tone}`} title={capText}>
                    {t('ledger.cell.downPrefix', { name: pair.downstream.name })}{' '}
                    <em>{t('ledger.cell.downRate', { rate: formatRateString(downstreamBillingRateOf(pair), locale) })}</em>
                    {suffix}
                  </span>
                );
              })
            )}
          </div>
        );
      },
    },
    {
      title: t('ledger.col.rate'),
      key: 'rate',
      width: 64,
      render: (_, upstream) => {
        const rate = effectiveRateOf(upstream);
        return <span className="mh-px-rate">× {rate === null ? DASH : formatRateString(rate, locale)}</span>;
      },
    },
    {
      title: t('ledger.col.priceGroup'),
      key: 'prices',
      children: priceColumns,
    },
    {
      title: t('ledger.col.rows'),
      key: 'rows',
      width: 78,
      render: (_, upstream) => (
        <span className="mh-px-rows">
          {formatNumber(upstream.rows, locale)}
          <small>{t('ledger.cell.priced', { count: formatNumber(upstream.priced, locale) })}</small>
        </span>
      ),
    },
    {
      title: (
        <span>
          {t('ledger.col.standard')}
          <small className="mh-px-th-sub">{t('ledger.col.standardSub')}</small>
        </span>
      ),
      key: 'standard',
      width: 142,
      render: (_, upstream) => {
        const row = auditFor(upstream);
        if (!row) {
          const message = auditError && !audit ? t('ledger.cell.standardMissingAudit') : !audit ? t('common:state.loading') : t('ledger.cell.standardMissing', { reason: reasonLabel(t, 'standard_not_found') });
          return <span className="mh-px-missing-note">{message}</span>;
        }
        if (row.maxEquivalentMultiplier !== null && row.maxEquivalentMultiplier !== undefined) {
          const inverted = row.inverted;
          return (
            <>
              <div className="mh-px-eq">
                <b className={inverted ? 'is-danger' : ''}>{formatMultiplier(row.maxEquivalentMultiplier, locale)}×</b>
                <Tag className="mh-px-tag" color={inverted ? 'red' : 'green'}>
                  {t(inverted ? 'standardStatus.inverted' : 'standardStatus.below')}
                </Tag>
              </div>
              <span className="mh-px-sub">{t('ledger.cell.highest', { class: classLabel(t, row.maxEquivalentClass) })}</span>
              {row.weightedInverted ? <span className="mh-px-sub is-danger">{t('ledger.cell.weightedInverted')}</span> : null}
            </>
          );
        }
        return <span className="mh-px-missing-note">{t('ledger.cell.standardMissing', { reason: reasonLabel(t, auditRowReason(row)) })}</span>;
      },
    },
    {
      title: t('ledger.col.status'),
      key: 'status',
      width: 132,
      render: (_, upstream) => {
        const flags = upstream.flags ?? [];
        if (flags.length === 0) {
          const allFlat = PRICE_CLASSES.every((cls) => !upstream[cls].direction || upstream[cls].direction === 'flat');
          return <Tag className="mh-px-tag">{allFlat ? t('ledger.cell.allFlat') : t('ledger.cell.noFlag')}</Tag>;
        }
        return (
          <div className="mh-px-status">
            {flags.map((flag) => (
              <Tag key={flag} className="mh-px-tag" color={FLAG_COLORS[flag] ?? 'default'}>
                {flagLabel(t, flag)}
              </Tag>
            ))}
          </div>
        );
      },
    },
  ];

  const emptyText = reportError ? (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('common:state.errorTitle')} />
  ) : (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={upstreams.length > 0 ? t('ledger.empty.filtered') : t('ledger.empty.none')}
    />
  );

  return (
    <>
      <section className="mh-px-card mh-px-ledger" aria-label={t('ledger.aria')}>
        <div className="mh-px-ledger-toolbar">
          <div className="mh-px-field">
            <span className="mh-px-field-label">{t('ledger.toolbar.modelLabel')}</span>
            <Select<string>
              size="small"
              allowClear
              showSearch
              optionFilterProp="label"
              className="mh-px-model-select"
              value={filter.model}
              placeholder={t('ledger.toolbar.allModels')}
              aria-label={t('ledger.toolbar.modelLabel')}
              options={modelOptions.map((model) => ({ value: model, label: model }))}
              onChange={(value) => onModelChange(value || undefined)}
            />
          </div>
          <label className="mh-px-check">
            <input type="checkbox" checked={onlySignal} onChange={(event) => setOnlySignal(event.target.checked)} />
            <span>{t('ledger.toolbar.onlySignal')}</span>
          </label>
          <span className="mh-px-toolbar-spacer" />
          <Input
            size="small"
            allowClear
            className="mh-px-search"
            type="search"
            value={search}
            placeholder={t('ledger.toolbar.searchPlaceholder')}
            aria-label={t('ledger.toolbar.searchAria')}
            onChange={(event) => {
              setSearch(event.target.value);
              setExpandedLane(null);
            }}
          />
        </div>

        <div className="mh-px-summary" role="group" aria-label={t('ledger.summary.windowTotal')}>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.matched')}</span>
            <b>{fmt(totals?.matched)}</b>
          </span>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.pending')}</span>
            <b className={totals && totals.pending > 0 ? 'is-warn' : ''}>{fmt(totals?.pending)}</b>
          </span>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.unknown')}</span>
            <b>{fmt(totals?.unknown)}</b>
          </span>
          <span className="mh-px-sum-item mh-px-sum-cov">
            <span>{t('ledger.summary.coverage')}</span>
            <b>{coverageText}</b>
            <span className="mh-px-progress">
              <i className="is-warn" style={{ width: coverageWidth }} />
            </span>
          </span>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.raises')}</span>
            <b className={totals && totals.raises + totals.lowers > 0 ? 'is-warn' : 'is-ok'}>{totals ? fmt(totals.raises + totals.lowers) : DASH}</b>
          </span>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.multiLevel')}</span>
            <b className={totals && totals.multiLevel > 0 ? 'is-warn' : ''}>{fmt(totals?.multiLevel)}</b>
          </span>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.abovePeers')}</span>
            <b className={totals && totals.abovePeers > 0 ? 'is-warn' : ''}>{fmt(totals?.abovePeers)}</b>
          </span>
          <span className="mh-px-sum-item">
            <span>{t('ledger.summary.auditInverted')}</span>
            <b className={auditSummary ? (auditSummary.invertedRows > 0 ? 'is-warn' : 'is-ok') : ''}>{fmt(auditSummary?.invertedRows)}</b>
          </span>
          <button
            type="button"
            className="mh-px-sum-item mh-px-sum-link"
            title={t('ledger.summary.downInvertedTitle')}
            onClick={onGotoDownstream}
          >
            <span>{t('ledger.summary.downInverted')}</span>
            <b className={ds ? (ds.invertedPairs > 0 ? 'is-danger' : ds.verifiedPairs > 0 ? 'is-ok' : '') : ''}>
              {ds ? t('ledger.summary.downInvertedValue', { count: formatNumber(ds.invertedPairs, locale) }) : DASH}
            </b>
          </button>
          <button
            type="button"
            className="mh-px-sum-item mh-px-sum-link"
            title={t('ledger.summary.downUnverifiedTitle')}
            onClick={onGotoDownstream}
          >
            <span>{t('ledger.summary.downUnverified')}</span>
            <b className={ds ? (ds.unverifiedPairs > 0 ? 'is-warn' : 'is-ok') : ''}>
              {ds ? t('ledger.summary.downUnverifiedValue', { count: formatNumber(ds.unverifiedPairs, locale) }) : DASH}
            </b>
          </button>
          <span className="mh-px-sum-tail">{t('ledger.summary.windowTotal')}</span>
        </div>

        {auditError ? (
          <Alert
            className="mh-px-inline-alert"
            type="warning"
            showIcon
            message={t('error.auditInline')}
            action={
              <Button size="small" onClick={onRetryAudit}>
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}
        {downstreamError ? (
          <Alert
            className="mh-px-inline-alert"
            type="warning"
            showIcon
            message={t('error.downstreamInline')}
            action={
              <Button size="small" onClick={onRetryDownstream}>
                {t('common:action.retry')}
              </Button>
            }
          />
        ) : null}

        <Table<PricingUpstream>
          className="mh-px-table mh-px-ledger-table"
          rowKey={(upstream) => laneKeyOf(upstream)}
          size="small"
          tableLayout="fixed"
          loading={reportLoading && !report}
          columns={columns}
          dataSource={filtered}
          pagination={false}
          scroll={{ x: 1260 }}
          locale={{ emptyText }}
          rowClassName={(upstream) =>
            ['mh-px-ledger-row', hasLedgerSignal(upstream) ? 'is-flagged' : '', activeExpanded === laneKeyOf(upstream) ? 'is-expanded' : '']
              .filter(Boolean)
              .join(' ')
          }
          expandable={{
            expandedRowKeys: activeExpanded ? [activeExpanded] : [],
            onExpand: (expanded, upstream) => setExpandedLane(expanded ? laneKeyOf(upstream) : null),
            expandRowByClick: true,
            columnWidth: 38,
            expandIcon: ({ expanded, onExpand, record }) => (
              <button
                type="button"
                className="mh-px-expand-btn"
                aria-label={expanded ? t('ledger.col.collapse') : t('ledger.col.expand')}
                aria-expanded={expanded}
                onClick={(event) => {
                  event.stopPropagation();
                  onExpand(record, event);
                }}
              >
                <RightOutlined />
              </button>
            ),
            expandedRowRender: (upstream) => (
              <LedgerDetail
                upstream={upstream}
                auditRow={auditFor(upstream)}
                auditLoading={!audit && !auditError}
                auditError={Boolean(auditError)}
                pairs={pairsForLane(pairs, upstream)}
                downstreamLoading={!downstream && !downstreamError}
                downstreamError={Boolean(downstreamError)}
                onOpenSeries={onOpenSeries}
                locale={locale}
              />
            ),
          }}
          onRow={(upstream) => ({
            tabIndex: 0,
            role: 'button',
            'aria-expanded': activeExpanded === laneKeyOf(upstream),
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggleLane(laneKeyOf(upstream));
              }
            },
          })}
        />

        <div className="mh-px-ledger-foot">
          <span>
            {t('ledger.foot.showing', { shown: formatNumber(filtered.length, locale), total: formatNumber(upstreams.length, locale) })}
            {activeExpanded ? t('ledger.foot.expanded') : ''}
          </span>
          <span className="mh-px-foot-hint">{t('ledger.foot.clickHint')}</span>
        </div>
      </section>

      <div className="mh-px-foot">
        <span>
          {snapshotTime ? t('ledger.foot.snapshot', { time: snapshotTime, timeZone }) : null}
          {syncTime && standards?.state
            ? ` · ${t('ledger.foot.sync', {
                time: syncTime,
                models: formatNumber(standards.state.standardCount, locale),
                aliases: formatNumber(standards.state.aliasCount, locale),
              })}`
            : ''}
        </span>
        <span>{t('ledger.foot.source')}</span>
      </div>
    </>
  );
}

interface LedgerDetailProps {
  upstream: PricingUpstream;
  auditRow: PricingBenchmarkRow | null;
  auditLoading: boolean;
  auditError: boolean;
  pairs: PricingDownstreamPair[];
  downstreamLoading: boolean;
  downstreamError: boolean;
  onOpenSeries: (focus: PricingSeriesFocus) => void;
  locale: string;
}

function LedgerDetail({
  upstream,
  auditRow,
  auditLoading,
  auditError,
  pairs,
  downstreamLoading,
  downstreamError,
  onOpenSeries,
  locale,
}: LedgerDetailProps) {
  const { t } = useTranslation(['pricing', 'common']);
  const rate = effectiveRateOf(upstream);
  const rateText = rate === null ? DASH : formatRateString(rate, locale);
  const pair = pairs[0] ?? null;

  // Downstream strip for this lane (model × upstream token): recompute the highest upstream
  // equivalent from the pair's class rows for this model only, then compare with the
  // downstream billing rate. No reconciled classes → not comparable, never "passed".
  let strip: ReactNode;
  if (downstreamLoading) {
    strip = (
      <div className="mh-px-downstrip is-muted">
        <div className="mh-px-bds-left">
          <span className="mh-px-bds-label">{t('detail.down.label')}</span>
          <span className="mh-px-bds-billing">{t('common:state.loading')}</span>
        </div>
      </div>
    );
  } else if (downstreamError && !pair) {
    strip = (
      <div className="mh-px-downstrip is-muted">
        <div className="mh-px-bds-left">
          <span className="mh-px-bds-label">{t('detail.down.label')}</span>
          <span className="mh-px-bds-billing">{t('detail.down.failed')}</span>
        </div>
      </div>
    );
  } else if (!pair) {
    strip = (
      <div className="mh-px-downstrip is-muted">
        <div className="mh-px-bds-left">
          <span className="mh-px-bds-label">{t('detail.down.label')}</span>
          <span className="mh-px-bds-billing">{t('detail.down.none')}</span>
        </div>
      </div>
    );
  } else {
    const billingRate = downstreamBillingRateOf(pair);
    const classes = pair.classes.filter((item) => item.model === upstream.model);
    const comparable = classes.filter((item) => item.equivalentMultiplier !== null && item.equivalentMultiplier !== undefined);
    const weightedComparable = classes.filter(
      (item) => item.weightedEquivalentMultiplier !== null && item.weightedEquivalentMultiplier !== undefined,
    );
    const curMax = comparable.reduce<PricingDownstreamPair['classes'][number] | null>(
      (best, item) =>
        best === null || compareDecimalStrings(item.equivalentMultiplier, best.equivalentMultiplier) > 0 ? item : best,
      null,
    );
    const wMax = weightedComparable.reduce<PricingDownstreamPair['classes'][number] | null>(
      (best, item) =>
        best === null || compareDecimalStrings(item.weightedEquivalentMultiplier, best.weightedEquivalentMultiplier) > 0
          ? item
          : best,
      null,
    );
    let worst: string | null = null;
    if (curMax?.equivalentMultiplier) worst = curMax.equivalentMultiplier;
    if (wMax?.weightedEquivalentMultiplier && (worst === null || compareDecimalStrings(wMax.weightedEquivalentMultiplier, worst) > 0)) {
      worst = wMax.weightedEquivalentMultiplier;
    }
    const verified = comparable.length > 0;
    const inverted = classes.some((item) => item.status === 'inverted' || item.weightedStatus === 'inverted');
    const weightedInverted = classes.some((item) => item.weightedStatus === 'inverted');
    const currentInverted = classes.some((item) => item.status === 'inverted');
    const headroom = verified && worst !== null ? subtractDecimalStrings(billingRate, worst) : null;
    const capRate = pair.downstream.maxRate ?? billingRate;
    const billingText =
      pair.downstream.maxRate !== null && pair.downstream.maxRate !== undefined
        ? t('detail.down.billing', { rate: capRate })
        : t('detail.down.billingUnlimited', { rate: billingRate });
    const stripTone = inverted ? 'is-danger' : '';

    strip = (
      <div className={`mh-px-downstrip ${stripTone}`}>
        <div className="mh-px-bds-left">
          <span className="mh-px-bds-label">{t('detail.down.label')}</span>
          <span className="mh-px-bds-key">{t('detail.down.key', { name: pair.downstream.name })}</span>
          <span className="mh-px-bds-billing">{billingText}</span>
        </div>
        <div className="mh-px-bds-right">
          {verified && worst !== null ? (
            <>
              <span>
                {t('detail.down.maxEquiv', { mult: formatMultiplier(worst, locale) })}
                {curMax ? t('detail.down.maxEquivClass', { class: classLabel(t, curMax.class) }) : ''}
              </span>
              <span>
                {t('detail.down.headroom', { value: signedMultiplierX(headroom, locale) })}
              </span>
              {inverted ? (
                <Tag className="mh-px-tag" color="red">
                  {weightedInverted && !currentInverted ? t('detail.down.invertedWeighted') : t('detail.down.inverted')}
                </Tag>
              ) : (
                <Tag className="mh-px-tag" color="green">
                  {t('detail.down.clear')}
                </Tag>
              )}
            </>
          ) : (
            <>
              <span>{t('detail.down.noEvidence')}</span>
              <Tag className="mh-px-tag">{t('detail.down.uncomparable')}</Tag>
            </>
          )}
        </div>
      </div>
    );
  }

  const flagged = flaggedClasses(upstream);
  const peerNote =
    (upstream.flags ?? []).includes('above_peers') && (upstream.peerInput !== null || upstream.peerOutput !== null)
      ? t('detail.peerNote', {
          input: formatPriceUsd(upstream.peerInput, locale),
          output: formatPriceUsd(upstream.peerOutput, locale),
        })
      : '';

  return (
    <div className={`mh-px-expand ${flagged.length > 0 ? '' : 'is-neutral'}`}>
      <div className="mh-px-expand-top">
        <strong>{t('detail.title', { model: upstream.model, site: upstream.siteName, token: upstream.tokenName })}</strong>
        <span className="mh-px-expand-meta">
          {t('detail.meta', {
            rate: rateText,
            rows: formatNumber(upstream.rows, locale),
            actual: formatCostUsd(upstream.actualCostUsd, locale),
            listed: formatCostUsd(upstream.listedCostUsd, locale),
          })}
          <Button
            type="link"
            size="small"
            icon={<LineChartOutlined />}
            className="mh-px-trend-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpenSeries({
                model: upstream.model,
                siteId: upstream.siteId,
                accountId: upstream.accountId,
                tokenId: upstream.tokenId,
                label: `${upstream.siteName} · ${upstream.accountName} · ${upstream.tokenName}`,
              });
            }}
          >
            {t('detail.trend')}
          </Button>
        </span>
      </div>

      {strip}

      <div className="mh-px-xf-grid">
        {PRICE_CLASSES.map((cls) => {
          const item = upstream[cls];
          const dir = item.direction || 'flat';
          const isFlag = ALERT_DIRECTIONS.includes(dir);
          const ac = auditClassOf(auditRow, cls);
          let anchor: ReactNode;
          if (ac && ac.equivalentMultiplier !== null && ac.equivalentMultiplier !== undefined) {
            const inverted = ac.status === 'inverted';
            anchor = (
              <div className={`mh-px-anchor${inverted ? ' is-inverted' : ''}`}>
                <div className="mh-px-anchor-top">
                  <span className="mh-px-anchor-std">{t('detail.anchor.standardPrice', { price: formatPriceUsd(ac.standardPrice, locale) })}</span>
                  <Tag className="mh-px-tag" color={STANDARD_STATUS_COLORS[ac.status] ?? 'default'}>
                    {statusLabel(t, ac.status)}
                  </Tag>
                </div>
                <div className="mh-px-anchor-eq">
                  <b>{formatMultiplier(ac.equivalentMultiplier, locale)}×</b>
                  <span>
                    {t('detail.anchor.equivFormula', {
                      discounted: formatPriceUsd(ac.discountedCurrent, locale),
                      standard: formatPriceUsd(ac.standardPrice, locale),
                    })}
                  </span>
                </div>
                {ac.weightedEquivalentMultiplier !== null && ac.weightedEquivalentMultiplier !== undefined ? (
                  <div className={`mh-px-anchor-weighted${ac.weightedStatus === 'inverted' ? ' is-danger' : ''}`}>
                    {ac.weightedStatus === 'inverted'
                      ? t('detail.anchor.weightedInverted', { mult: formatMultiplier(ac.weightedEquivalentMultiplier, locale) })
                      : t('detail.anchor.weighted', {
                          mult: formatMultiplier(ac.weightedEquivalentMultiplier, locale),
                          status: statusLabel(t, ac.weightedStatus),
                        })}
                  </div>
                ) : (
                  <div className="mh-px-anchor-weighted">{t('detail.anchor.weightedMissing')}</div>
                )}
              </div>
            );
          } else if (auditError && !auditRow) {
            anchor = (
              <div className="mh-px-anchor is-missing">
                <b>—</b>
                {t('ledger.cell.standardMissingAudit')}
              </div>
            );
          } else if (auditLoading && !auditRow) {
            anchor = (
              <div className="mh-px-anchor is-missing">
                <b>…</b>
                {t('common:state.loading')}
              </div>
            );
          } else {
            const reason = ac ? ac.reason || auditRowReason(auditRow) : auditRowReason(auditRow);
            const knownStandard =
              ac && ac.standardPrice !== null && ac.standardPrice !== undefined
                ? t('detail.anchor.knownStandard', { price: formatPriceUsd(ac.standardPrice, locale) })
                : '';
            anchor = (
              <div className="mh-px-anchor is-missing">
                <b>—</b>
                {t('detail.anchor.unavailable', { reason: reasonLabel(t, reason) })}
                {knownStandard}
              </div>
            );
          }

          if (item.current === null || item.current === undefined) {
            return (
              <div key={cls} className={`mh-px-xf-card${isFlag ? ' is-flagged' : ''}`}>
                <div className="mh-px-xf-head">
                  <strong>{classLabel(t, cls)}</strong>
                  <Tag className="mh-px-tag">{t('detail.noUsageTitle')}</Tag>
                </div>
                <div className="mh-px-xf-empty">
                  <b>—</b>
                  {t('detail.noUsage')}
                </div>
                {anchor}
              </div>
            );
          }

          const effective = classEffectivePrice(upstream, cls);
          const weightedEffective = classWeightedEffectivePrice(upstream, cls);
          return (
            <div key={cls} className={`mh-px-xf-card${isFlag ? ' is-flagged' : ''}`}>
              <div className="mh-px-xf-head">
                <strong>{classLabel(t, cls)}</strong>
                <Tag className="mh-px-tag" color={DIRECTION_COLORS[dir] ?? 'default'}>
                  {directionLabel(t, dir)}
                </Tag>
              </div>
              <div className="mh-px-xf-main">
                <b>{formatPriceUsd(item.current, locale)}</b>
                <span>{t('detail.lastTier', { price: formatPriceUsd(effective, locale) })}</span>
              </div>
              <div className="mh-px-xf-values">
                <span>
                  {t('detail.baseline')} <b>{formatPriceUsd(item.baseline, locale)}</b>
                </span>
                <span>
                  {t('detail.weightedRaw')} <b>{formatPriceUsd(item.weighted, locale)}</b>
                </span>
                <span className="is-wide">
                  {t('detail.weightedEffective')} <b className="is-primary">{formatPriceUsd(weightedEffective, locale)}</b>
                </span>
              </div>
              {item.levels > 1 ? (
                <div className="mh-px-xf-tiers">
                  <div className="mh-px-tierbar is-range">
                    <i style={{ width: '100%' }} />
                  </div>
                  <div className="mh-px-tier-meta">
                    <span>
                      {t('detail.tiersRange', {
                        count: formatNumber(item.levels, locale),
                        min: formatPriceUsd(item.min, locale),
                        max: formatPriceUsd(item.max, locale),
                        direction: directionLabel(t, dir),
                      })}
                    </span>
                    <span className="mh-px-tier-hint">{t('detail.tiersHint')}</span>
                  </div>
                </div>
              ) : (
                <div className="mh-px-xf-tiers">
                  <div className="mh-px-tierbar">
                    <i style={{ width: '100%' }} />
                  </div>
                  <div className="mh-px-tier-meta">
                    <span>
                      {t('detail.singleTier', {
                        price: formatPriceUsd(item.current, locale),
                        count: formatNumber(item.levels, locale),
                      })}
                    </span>
                  </div>
                </div>
              )}
              {anchor}
            </div>
          );
        })}
      </div>
      <p className="mh-px-expand-note">
        {t('detail.readNote')}
        {peerNote}
      </p>
    </div>
  );
}

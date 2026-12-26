import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, Drawer, Empty, Input, Pagination, Select, Skeleton, Table, Tag } from 'antd';
import type { TableColumnsType } from 'antd';
import { api } from '@/api/endpoints';
import type {
  PricingDownstreamClass,
  PricingDownstreamPair,
  PricingInversionArchiveEvent,
  PricingInversionArchiveQuery,
  PricingInversionArchiveSource,
  PricingInversionArchiveState,
  PricingInversionIncident,
  PricingInversionIncidentDetail,
} from '@/api/types';
import { DASH, formatDate, formatDateTime, formatNumber, formatRateString } from '@/lib/format';
import { ReportError } from '../cost/report-parts';
import {
  formatCostUsd,
  formatMultiplier,
  formatPercentText,
  formatPriceUsd,
  signedMultiplierX,
  signedUsd,
} from './pricing-utils';

// FR-BILL-050：倒挂归档是只读的历史事件列表。列表只在页签挂载时请求；详情只在点开某一行后
// 请求。归档数据只来自后端归档两张表，详情中的快照是写入时冻结的判定，不回查当前价格/名称/账单。

const PAGE_SIZE = 20;

const SOURCE_KEYS: Record<string, string> = {
  auto: 'archive.source.auto',
  manual: 'archive.source.manual',
  system: 'archive.source.system',
};

const STATE_KEYS: Record<string, string> = {
  blocked: 'archive.state.blocked',
  released: 'archive.state.released',
};

const RELEASE_REASON_KEYS: Record<string, string> = {
  expired: 'archive.releaseReason.expired',
  manual_release: 'archive.releaseReason.manual_release',
  superseded: 'archive.releaseReason.superseded',
  key_deleted: 'archive.releaseReason.key_deleted',
};

const TRIGGER_KEYS: Record<string, string> = {
  initial_detection: 'archive.trigger.initial_detection',
  fresh_evidence: 'archive.trigger.fresh_evidence',
  manual_disable: 'archive.trigger.manual_disable',
  minimal: 'archive.trigger.minimal',
};

const VERDICT_STATUS_KEYS: Record<string, string> = {
  inverted: 'archive.verdict.statusValue.inverted',
  clear: 'archive.verdict.statusValue.clear',
  unverified: 'archive.verdict.statusValue.unverified',
  unavailable: 'archive.verdict.statusValue.unavailable',
  below: 'archive.verdict.statusValue.below',
  equal: 'archive.verdict.statusValue.equal',
};

const EVIDENCE_KEYS: Record<string, string> = {
  priced: 'archive.verdict.evidenceValue.priced',
  none: 'archive.verdict.evidenceValue.none',
};

const EVENT_KIND_KEYS: Record<string, string> = {
  blocked: 'archive.drawer.event.blocked',
  released: 'archive.drawer.event.released',
};

const BILLING_MODE_KEYS: Record<string, string> = {
  default_standard: 'archive.billing.modeValue.default_standard',
};

const BILLING_RATE_SOURCE_KEYS: Record<string, string> = {
  downstream_key_max_rate: 'archive.billing.rateSourceValue.downstream_key_max_rate',
};

const CLASS_KEYS: Record<string, string> = {
  input: 'class.input',
  output: 'class.output',
  cacheRead: 'class.cacheRead',
  cacheCreation: 'class.cacheCreation',
};

const CLASS_STATUS_KEYS: Record<string, string> = {
  below: 'downstream.status.below',
  equal: 'downstream.status.equal',
  inverted: 'downstream.status.inverted',
  unavailable: 'downstream.status.unavailable',
};

const CLASS_STATUS_COLORS: Record<string, string> = {
  below: 'green',
  equal: 'orange',
  inverted: 'red',
  unavailable: 'default',
};

const WEIGHTED_STATUS_COLORS: Record<string, string> = {
  below: 'cyan',
  equal: 'gold',
  inverted: 'magenta',
  unavailable: 'default',
};

const CLASS_ORDER: Record<string, number> = { input: 0, output: 1, cacheRead: 2, cacheCreation: 3 };

const REASON_KEYS: Record<string, string> = {
  disabled: 'downstream.reason.disabled',
  rate_unknown: 'downstream.reason.rate_unknown',
  rate_above_caps: 'downstream.reason.rate_above_caps',
  no_visible_model: 'downstream.reason.no_visible_model',
  upstream_cost_above_downstream_rate: 'downstream.reason.upstream_cost_above_downstream_rate',
  upstream_weighted_cost_above_downstream_rate: 'downstream.reason.upstream_weighted_cost_above_downstream_rate',
  standard_not_found: 'downstream.reason.standard_not_found',
  standard_ambiguous: 'downstream.reason.standard_ambiguous',
  standard_price_missing: 'downstream.reason.standard_price_missing',
  standard_price_zero: 'downstream.reason.standard_price_zero',
  group_multiplier_missing: 'downstream.reason.group_multiplier_missing',
  upstream_price_missing: 'downstream.reason.upstream_price_missing',
  upstream_weighted_missing: 'downstream.reason.upstream_weighted_missing',
};

function sourceLabel(t: TFunction, code: string | null | undefined): string {
  if (!code) return t('archive.source.unknown');
  // FR-BILL-050：事件流水来源新增 system；未来/未知来源保留原始码，既不猜测也不崩溃。
  return SOURCE_KEYS[code] ? t(SOURCE_KEYS[code]) : code;
}

function stateLabel(t: TFunction, code: string | null | undefined): string {
  return t(STATE_KEYS[code ?? ''] ?? 'archive.state.unknown');
}

function releaseReasonLabel(t: TFunction, code: string | null | undefined): string {
  return t(RELEASE_REASON_KEYS[code ?? ''] ?? 'archive.releaseReason.unknown');
}

function triggerLabel(t: TFunction, code: string | null | undefined): string {
  return t(TRIGGER_KEYS[code ?? ''] ?? 'archive.trigger.unknown');
}

function verdictStatusLabel(t: TFunction, status: string | null | undefined): string {
  if (!status) return DASH;
  return t(VERDICT_STATUS_KEYS[status] ?? 'archive.verdict.statusValue.unavailable');
}

function evidenceLabel(t: TFunction, evidence: string | null | undefined): string {
  if (!evidence) return DASH;
  return t(EVIDENCE_KEYS[evidence] ?? 'archive.verdict.evidenceValue.unknown');
}

function eventKindLabel(t: TFunction, kind: string | null | undefined): string {
  return t(EVENT_KIND_KEYS[kind ?? ''] ?? 'archive.drawer.event.unknown');
}

function billingModeLabel(t: TFunction, mode: string | null | undefined): string {
  if (!mode) return DASH;
  return t(BILLING_MODE_KEYS[mode] ?? 'archive.billing.modeUnknown');
}

function billingRateSourceLabel(t: TFunction, rateSource: string | null | undefined): string {
  if (!rateSource) return DASH;
  return t(BILLING_RATE_SOURCE_KEYS[rateSource] ?? 'archive.billing.rateSourceUnknown');
}

function classLabel(t: TFunction, code: string | null | undefined): string {
  if (!code) return DASH;
  return CLASS_KEYS[code] ? t(CLASS_KEYS[code]) : code;
}

function classStatusLabel(t: TFunction, status: string | null | undefined): string {
  return t(CLASS_STATUS_KEYS[status ?? ''] ?? 'downstream.status.unavailable');
}

function reasonLabel(t: TFunction, code: string | null | undefined): string {
  if (!code) return DASH;
  return t(REASON_KEYS[code] ?? 'downstream.reason.unknown');
}

function yesNo(t: TFunction, value: boolean | null | undefined): string {
  if (value === null || value === undefined) return DASH;
  return t(value ? 'archive.verdict.yes' : 'archive.verdict.no');
}

function multiplierX(raw: string | null | undefined, locale: string): string {
  if (raw === null || raw === undefined || raw === '') return DASH;
  const formatted = formatMultiplier(raw, locale);
  return formatted === DASH ? DASH : `${formatted}×`;
}

function rateX(raw: string | null | undefined, locale: string): string {
  if (raw === null || raw === undefined || raw === '') return DASH;
  const formatted = formatRateString(raw, locale);
  return formatted === DASH ? DASH : `×${formatted}`;
}

function perMillion(formatted: string): string {
  return formatted === DASH ? DASH : `${formatted}/M`;
}

function textOrDash(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : DASH;
}

function sortEvents(events: readonly PricingInversionArchiveEvent[]): PricingInversionArchiveEvent[] {
  return [...events].sort((left, right) => {
    const leftAt = Date.parse(left.at);
    const rightAt = Date.parse(right.at);
    const leftTime = Number.isFinite(leftAt) ? leftAt : 0;
    const rightTime = Number.isFinite(rightAt) ? rightAt : 0;
    return leftTime - rightTime || left.id - right.id;
  });
}

export interface InversionArchiveProps {
  locale: string;
  timeZone: string;
}

export default function InversionArchive({ locale, timeZone }: InversionArchiveProps) {
  const { t } = useTranslation(['pricing', 'common']);
  const [draftQuery, setDraftQuery] = useState('');
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<PricingInversionArchiveSource | undefined>(undefined);
  const [state, setState] = useState<PricingInversionArchiveState | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<number | null>(null);

  const filters: PricingInversionArchiveQuery = {
    page,
    pageSize: PAGE_SIZE,
    ...(source ? { source } : {}),
    ...(state ? { state } : {}),
    ...(query ? { q: query } : {}),
  };

  const archiveQuery = useQuery({
    queryKey: ['pricing', 'inversion-archive', 'list', page, source ?? '', state ?? '', query],
    queryFn: () => api.pricingInversionArchive(filters),
    placeholderData: keepPreviousData,
    refetchInterval: false,
    staleTime: 30_000,
  });

  const detailQuery = useQuery({
    queryKey: ['pricing', 'inversion-archive', 'detail', openId],
    queryFn: () => api.pricingInversionArchiveDetail(openId as number),
    enabled: openId !== null,
    refetchInterval: false,
  });

  const data = archiveQuery.data;
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageStart = total > 0 ? (Math.min(page, pageCount) - 1) * PAGE_SIZE + 1 : 0;
  const pageEnd = total > 0 ? Math.min(Math.min(page, pageCount) * PAGE_SIZE, total) : 0;

  useEffect(() => {
    if (archiveQuery.data && page > pageCount) setPage(pageCount);
  }, [archiveQuery.data, page, pageCount]);

  const applySearch = () => {
    setQuery(draftQuery.trim());
    setPage(1);
  };

  const clearFilters = () => {
    setDraftQuery('');
    setQuery('');
    setSource(undefined);
    setState(undefined);
    setPage(1);
  };

  const hasFilters = source !== undefined || state !== undefined || query !== '' || draftQuery !== '';
  const openIncident = openId !== null ? data?.items.find((item) => item.id === openId) ?? null : null;
  const detail = detailQuery.data ?? null;
  const drawerIncident = detail ?? openIncident;

  const columns: TableColumnsType<PricingInversionIncident> = [
    {
      title: t('archive.table.col.id'),
      key: 'id',
      width: 82,
      render: (_, incident) => <span className="mh-px-ar-id">{t('archive.drawer.valueId', { id: incident.id })}</span>,
    },
    {
      title: t('archive.table.col.downstream'),
      key: 'downstream',
      width: 150,
      render: (_, incident) => (
        <div className="mh-px-up">
          <strong title={incident.downstreamKeyName}>{textOrDash(incident.downstreamKeyName)}</strong>
          <small>{t('archive.table.downstreamSub', { id: incident.downstreamKeyId ?? DASH })}</small>
        </div>
      ),
    },
    {
      title: t('archive.table.col.upstream'),
      key: 'upstream',
      width: 194,
      render: (_, incident) => (
        <div className="mh-px-up">
          <strong title={`${incident.siteName} · ${incident.upstreamTokenName}`}>
            {textOrDash(incident.siteName)} · {textOrDash(incident.upstreamTokenName)}
          </strong>
          <small>
            {t('archive.table.upstreamSub', {
              account: textOrDash(incident.accountName),
              id: incident.upstreamTokenId ?? DASH,
            })}
          </small>
        </div>
      ),
    },
    {
      title: t('archive.table.col.model'),
      key: 'model',
      width: 168,
      render: (_, incident) => (
        <span className="mh-px-ar-model" title={incident.model}>
          {textOrDash(incident.model)}
        </span>
      ),
    },
    {
      title: t('archive.table.col.source'),
      key: 'source',
      width: 76,
      render: (_, incident) => (
        <Tag className="mh-px-tag" color={incident.source === 'manual' ? 'blue' : 'default'}>
          {sourceLabel(t, incident.source)}
        </Tag>
      ),
    },
    {
      title: t('archive.table.col.state'),
      key: 'state',
      width: 88,
      render: (_, incident) => (
        <Tag className="mh-px-tag" color={incident.state === 'blocked' ? 'warning' : 'default'}>
          {stateLabel(t, incident.state)}
        </Tag>
      ),
    },
    {
      title: t('archive.table.col.detectedAt'),
      key: 'detectedAt',
      width: 144,
      render: (_, incident) => (
        <span className="mh-px-ar-time">{formatDateTime(incident.detectedAt, locale, timeZone)}</span>
      ),
    },
    {
      title: t('archive.table.col.released'),
      key: 'released',
      width: 190,
      render: (_, incident) => {
        if (incident.state !== 'released') {
          return (
            <>
              <span className="mh-px-dash">{DASH}</span>
              <span className="mh-px-sub">
                {t('archive.table.blockedUntil', { time: formatDateTime(incident.blockedUntil, locale, timeZone) })}
              </span>
            </>
          );
        }
        return (
          <>
            <span className="mh-px-ar-time">{formatDateTime(incident.releasedAt, locale, timeZone)}</span>
            <span className="mh-px-sub">
              {incident.releaseReason ? releaseReasonLabel(t, incident.releaseReason) : DASH}
            </span>
          </>
        );
      },
    },
  ];

  const emptyText = (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={hasFilters ? t('archive.emptyFiltered') : t('archive.empty')}
    />
  );

  if (archiveQuery.isError && !data) {
    return (
      <section className="mh-px-card mh-px-down-card" aria-label={t('archive.title')}>
        <ReportError
          title={t('archive.error')}
          error={archiveQuery.error}
          onRetry={() => {
            void archiveQuery.refetch();
          }}
          retrying={archiveQuery.isFetching}
        />
      </section>
    );
  }

  if (!data) {
    return (
      <section className="mh-px-card mh-px-down-card mh-px-ar-card" aria-label={t('archive.title')}>
        {archiveQuery.isLoading ? (
          <Skeleton active paragraph={{ rows: 8 }} className="mh-px-skeleton" />
        ) : (
          <Empty description={t('archive.empty')} />
        )}
      </section>
    );
  }

  // FR-BILL-050：手动事件只有最小身份快照；只有自动判定快照才展示窗口、口径、verdict 与价类。
  const drawerSnapshot = detail?.snapshot ?? null;
  const hasAutoSnapshot = Boolean(drawerSnapshot && (drawerSnapshot.pair || drawerSnapshot.verdict || drawerSnapshot.classes));

  return (
    <>
      <section className="mh-px-card mh-px-down-card mh-px-ar-card" aria-label={t('archive.title')}>
        <div className="mh-px-down-head">
          <div>
            <h3>
              {t('archive.title')}{' '}
              <span className="mh-px-count-pill">{t('archive.pager.total', { total: formatNumber(total, locale) })}</span>
            </h3>
            <p>{t('archive.subtitle')}</p>
          </div>
        </div>

        <div className="mh-px-ar-toolbar">
          <Input
            size="small"
            allowClear
            type="search"
            className="mh-px-ar-search"
            value={draftQuery}
            placeholder={t('archive.filter.keywordPlaceholder')}
            aria-label={t('archive.filter.keywordAria')}
            onChange={(event) => {
              const next = event.target.value;
              setDraftQuery(next);
              if (next === '') {
                setQuery('');
                setPage(1);
              }
            }}
            onPressEnter={applySearch}
          />
          <Button size="small" onClick={applySearch}>
            {t('archive.filter.search')}
          </Button>
          <Select<PricingInversionArchiveSource>
            size="small"
            allowClear
            className="mh-px-ar-select"
            placeholder={t('archive.filter.allSources')}
            aria-label={t('archive.filter.sourceAria')}
            value={source}
            options={[
              { value: 'auto', label: t('archive.source.auto') },
              { value: 'manual', label: t('archive.source.manual') },
            ]}
            onChange={(value) => {
              setSource(value);
              setPage(1);
            }}
          />
          <Select<PricingInversionArchiveState>
            size="small"
            allowClear
            className="mh-px-ar-select"
            placeholder={t('archive.filter.allStates')}
            aria-label={t('archive.filter.stateAria')}
            value={state}
            options={[
              { value: 'blocked', label: t('archive.state.blocked') },
              { value: 'released', label: t('archive.state.released') },
            ]}
            onChange={(value) => {
              setState(value);
              setPage(1);
            }}
          />
          <Button size="small" onClick={clearFilters} disabled={!hasFilters}>
            {t('archive.filter.clear')}
          </Button>
        </div>

        <Table<PricingInversionIncident>
          className="mh-px-table mh-px-down-table mh-px-ar-table"
          rowKey={(incident) => incident.id}
          size="small"
          tableLayout="fixed"
          loading={archiveQuery.isFetching}
          columns={columns}
          dataSource={data.items}
          pagination={false}
          scroll={{ x: 1092 }}
          locale={{ emptyText }}
          rowClassName="mh-px-down-row"
          onRow={(incident) => ({
            tabIndex: 0,
            role: 'button',
            'aria-label': t('archive.table.rowAria', { id: incident.id }),
            onClick: () => setOpenId(incident.id),
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                setOpenId(incident.id);
              }
            },
          })}
        />

        {total > 0 ? (
          <div className="mh-px-pager mh-px-ar-pager">
            <span>
              {t('archive.pager.summary', {
                start: formatNumber(pageStart, locale),
                end: formatNumber(pageEnd, locale),
                total: formatNumber(total, locale),
              })}
            </span>
            {pageCount > 1 ? (
              <nav aria-label={t('archive.pager.aria')}>
                <Pagination
                  size="small"
                  current={Math.min(page, pageCount)}
                  pageSize={PAGE_SIZE}
                  total={total}
                  showSizeChanger={false}
                  onChange={setPage}
                />
              </nav>
            ) : null}
          </div>
        ) : null}
      </section>

      <Drawer
        open={openId !== null}
        onClose={() => setOpenId(null)}
        width="min(960px, 96vw)"
        rootClassName="mh-px-drawer"
        title={
          openId !== null ? (
            <div className="mh-px-drawer-title">
              <h3>{t('archive.drawer.title', { id: openId })}</h3>
              <p>
                {t('archive.drawer.subtitle', {
                  model: textOrDash(drawerIncident?.model),
                  downstream: textOrDash(drawerIncident?.downstreamKeyName),
                  upstream: textOrDash(drawerIncident?.upstreamTokenName),
                  site: textOrDash(drawerIncident?.siteName),
                })}
              </p>
            </div>
          ) : null
        }
      >
        {detailQuery.isLoading ? (
          <div className="mh-px-drawer-body">
            <Skeleton active paragraph={{ rows: 8 }} className="mh-px-skeleton" />
          </div>
        ) : detailQuery.isError && !detail ? (
          <div className="mh-px-drawer-body">
            <ReportError
              title={t('archive.detailError')}
              error={detailQuery.error}
              onRetry={() => {
                void detailQuery.refetch();
              }}
              retrying={detailQuery.isFetching}
            />
          </div>
        ) : detail ? (
          <ArchiveDetailBody detail={detail} locale={locale} timeZone={timeZone} />
        ) : (
          <div className="mh-px-drawer-body">
            <Empty description={openIncident && !hasAutoSnapshot ? t('archive.manualNoSnapshot') : t('archive.snapshotMissing')} />
          </div>
        )}
      </Drawer>
    </>
  );
}

function ArchiveDetailBody({
  detail,
  locale,
  timeZone,
}: {
  detail: PricingInversionIncidentDetail;
  locale: string;
  timeZone: string;
}) {
  const { t } = useTranslation(['pricing', 'common']);
  const snapshot = detail.snapshot ?? null;
  const events = sortEvents(detail.events ?? []);
  const hasAutoSnapshot = Boolean(snapshot && (snapshot.pair || snapshot.verdict || snapshot.classes));
  const manual = !hasAutoSnapshot && (detail.source === 'manual' || snapshot?.source === 'manual' || snapshot?.trigger === 'manual_disable');
  const pair = snapshot?.pair ?? null;
  const classes = [...(snapshot?.classes ?? [])].sort(
    (left, right) => left.model.localeCompare(right.model) || (CLASS_ORDER[left.class] ?? 9) - (CLASS_ORDER[right.class] ?? 9),
  );
  const verdict = snapshot?.verdict ?? null;
  const window = snapshot?.window ?? null;
  const billing = snapshot?.billing ?? null;

  return (
    <div className="mh-px-drawer-body mh-px-ar-detail">
      <div className="mh-px-notice mh-px-ar-frozen">{t('archive.frozenNotice')}</div>

      <section className="mh-px-drawer-section">
        <h4>{t('archive.drawer.identityTitle')}</h4>
        <div className="mh-px-metric-grid">
          <MetricRow label={t('archive.drawer.field.incidentId')} value={t('archive.drawer.valueId', { id: detail.id })} />
          <MetricRow label={t('archive.drawer.field.source')} value={sourceLabel(t, detail.source)} />
          <MetricRow
            label={t('archive.drawer.field.downstream')}
            value={t('archive.drawer.valueKey', {
              name: textOrDash(detail.downstreamKeyName),
              id: detail.downstreamKeyId ?? DASH,
            })}
          />
          <MetricRow
            label={t('archive.drawer.field.upstream')}
            value={t('archive.drawer.valueKey', {
              name: textOrDash(detail.upstreamTokenName),
              id: detail.upstreamTokenId ?? DASH,
            })}
          />
          <MetricRow label={t('archive.drawer.field.site')} value={textOrDash(detail.siteName)} />
          <MetricRow label={t('archive.drawer.field.account')} value={textOrDash(detail.accountName)} />
          <MetricRow label={t('archive.drawer.field.model')} value={textOrDash(detail.model)} />
          <MetricRow label={t('archive.drawer.field.state')} value={stateLabel(t, detail.state)} />
          <MetricRow label={t('archive.drawer.field.detectedAt')} value={formatDateTime(detail.detectedAt, locale, timeZone)} />
          <MetricRow label={t('archive.drawer.field.blockedUntil')} value={formatDateTime(detail.blockedUntil, locale, timeZone)} />
          <MetricRow label={t('archive.drawer.field.releasedAt')} value={formatDateTime(detail.releasedAt, locale, timeZone)} />
          <MetricRow
            label={t('archive.drawer.field.releaseReason')}
            value={detail.releaseReason ? releaseReasonLabel(t, detail.releaseReason) : DASH}
          />
          <MetricRow label={t('archive.drawer.field.observeAfter')} value={formatDateTime(detail.observeAfter, locale, timeZone)} />
          <MetricRow
            label={t('archive.drawer.field.previousIncidentId')}
            value={detail.previousIncidentId ? t('archive.drawer.valueId', { id: detail.previousIncidentId }) : DASH}
          />
        </div>
      </section>

      <section className="mh-px-drawer-section">
        <h4>{t('archive.drawer.timelineTitle')}</h4>
        {events.length > 0 ? (
          <ol className="mh-px-ar-timeline">
            {events.map((event) => (
              <li key={event.id} className="mh-px-ar-event">
                <div className="mh-px-ar-eventhead">
                  <Tag className="mh-px-tag" color={event.kind === 'blocked' ? 'warning' : 'default'}>
                    {eventKindLabel(t, event.kind)}
                  </Tag>
                  <b>{t('archive.drawer.eventAt', { time: formatDateTime(event.at, locale, timeZone) })}</b>
                </div>
                <span className="mh-px-ar-eventmeta">
                  {t('archive.drawer.eventRecordedAt', { time: formatDateTime(event.recordedAt, locale, timeZone) })}
                </span>
                <span className="mh-px-ar-eventmeta">
                  {t('archive.drawer.eventSource', { source: sourceLabel(t, event.source) })}
                </span>
                {event.reason ? (
                  <span className="mh-px-ar-eventmeta">
                    {t('archive.drawer.eventReason', { reason: releaseReasonLabel(t, event.reason) })}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="mh-px-drawer-note">{t('archive.drawer.timelineEmpty')}</p>
        )}
      </section>

      {manual ? (
        <div className="mh-px-notice mh-px-ar-manual">{t('archive.manualNoSnapshot')}</div>
      ) : !hasAutoSnapshot ? (
        <div className="mh-px-notice mh-px-ar-manual">
          {snapshot ? t('archive.minimalSnapshot') : t('archive.snapshotMissing')}
        </div>
      ) : snapshot ? (
        <>
          <section className="mh-px-drawer-section">
            <h4>{t('archive.drawer.snapshotTitle')}</h4>
            <div className="mh-px-metric-grid">
              <MetricRow label={t('archive.drawer.field.trigger')} value={triggerLabel(t, snapshot.trigger)} />
              <MetricRow label={t('archive.drawer.field.capturedAt')} value={formatDateTime(snapshot.capturedAt, locale, timeZone)} />
              <MetricRow label={t('archive.drawer.field.schema')} value={formatNumber(snapshot.schema, locale)} />
              <MetricRow label={t('archive.drawer.field.source')} value={sourceLabel(t, snapshot.source)} />
            </div>
          </section>

          <section className="mh-px-drawer-section">
            <h4>{t('archive.billing.title')}</h4>
            <div className="mh-px-metric-grid">
              <MetricRow
                label={t('archive.billing.window')}
                value={
                  window
                    ? t('archive.billing.windowValue', {
                        start: formatDate(window.start, locale, timeZone),
                        end: formatDate(window.end, locale, timeZone),
                        days: formatNumber(window.days, locale),
                        timeZone: textOrDash(window.timeZone),
                      })
                    : DASH
                }
              />
              <MetricRow label={t('archive.billing.mode')} value={billingModeLabel(t, billing?.mode)} />
              <MetricRow label={t('archive.billing.rateSource')} value={billingRateSourceLabel(t, billing?.rateSource)} />
              <MetricRow label={t('archive.verdict.evidence')} value={evidenceLabel(t, verdict?.evidence)} />
            </div>
            <div className="mh-px-ar-formula">
              <span>{t('downstream.formula.billing')}</span>
              <span>{t('downstream.formula.cost')}</span>
              <span>{t('downstream.formula.rule')}</span>
            </div>
          </section>

          <section className="mh-px-drawer-section">
            <h4>{t('archive.verdict.title')}</h4>
            <div className="mh-px-metric-grid">
              <MetricRow label={t('archive.verdict.status')} value={verdictStatusLabel(t, verdict?.status)} />
              <MetricRow label={t('archive.verdict.inverted')} value={yesNo(t, verdict?.inverted)} />
              <MetricRow label={t('archive.verdict.weightedInverted')} value={yesNo(t, verdict?.weightedInverted)} />
              <MetricRow label={t('archive.verdict.invertedClasses')} value={formatNumber(verdict?.invertedClasses, locale)} />
              <MetricRow
                label={t('archive.verdict.weightedInvertedClasses')}
                value={formatNumber(verdict?.weightedInvertedClasses, locale)}
              />
              <MetricRow label={t('archive.verdict.comparableClasses')} value={formatNumber(verdict?.comparableClasses, locale)} />
              <MetricRow
                label={t('archive.verdict.weightedComparableClasses')}
                value={formatNumber(verdict?.weightedComparableClasses, locale)}
              />
            </div>
            <p className="mh-px-drawer-note">{t('archive.verdict.statusNote')}</p>
          </section>

          <section className="mh-px-drawer-section">
            <h4>{t('archive.drawer.classesTitle')}</h4>
            {classes.length > 0 ? (
              <div className="mh-px-dp-table-wrap mh-px-ar-classes-wrap">
                <table className="mh-px-dp-table mh-px-ar-classes-table">
                  <thead>
                    <tr>
                      <th>{t('archive.class.col.modelClass')}</th>
                      <th>{t('archive.class.col.status')}</th>
                      <th>{t('archive.class.col.weightedStatus')}</th>
                      <th>{t('archive.class.col.standard')}</th>
                      <th>{t('archive.class.col.upstream')}</th>
                      <th>{t('archive.class.col.billing')}</th>
                      <th>{t('archive.class.col.margin')}</th>
                      <th>{t('archive.class.col.reason')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {classes.map((item) => (
                      <ArchiveClassRow key={`${item.model}|${item.class}`} item={item} pair={pair} locale={locale} t={t} />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mh-px-drawer-note">{t('archive.drawer.classesEmpty')}</p>
            )}
            <p className="mh-px-drawer-note">{t('archive.drawer.classesNote')}</p>
          </section>

          {pair ? (
            <section className="mh-px-drawer-section">
              <h4>{t('archive.drawer.pairTitle')}</h4>
              <div className="mh-px-pnl mh-px-ar-pnl">
                <div>
                  <span>{t('archive.pair.trafficRows')}</span>
                  <b>{formatNumber(pair.trafficRows, locale)}</b>
                </div>
                <div>
                  <span>{t('archive.pair.actualCost')}</span>
                  <b>{formatCostUsd(pair.actualCostUsd, locale)}</b>
                </div>
                <div>
                  <span>{t('archive.pair.downstreamRevenue')}</span>
                  <b>{formatCostUsd(pair.downstreamRevenueUsd, locale)}</b>
                </div>
                <div>
                  <span>{t('archive.pair.modeledMargin')}</span>
                  <b>
                    {signedUsd(pair.modeledMarginUsd, locale)}
                    {pair.modeledMarginPct !== null && pair.modeledMarginPct !== undefined ? (
                      <small> {formatPercentText(pair.modeledMarginPct)}</small>
                    ) : null}
                  </b>
                </div>
              </div>
              <div className="mh-px-ar-pairmeta">
                <div>
                  <span>{t('downstream.drawer.upstreamLabel')}</span>
                  <b>
                    {t('archive.pair.upstreamValue', {
                      site: textOrDash(pair.upstream.siteName),
                      account: textOrDash(pair.upstream.accountName),
                      token: textOrDash(pair.upstream.tokenName),
                      rate: pair.upstream.rate ?? DASH,
                    })}
                  </b>
                </div>
                <div>
                  <span>{t('downstream.drawer.downstreamLabel')}</span>
                  <b>
                    {t('archive.pair.downstreamValue', {
                      name: textOrDash(pair.downstream.name),
                      cap: pair.downstream.maxRate ?? DASH,
                      rate: pair.downstream.billingRate ?? DASH,
                    })}
                  </b>
                </div>
              </div>
              <p className="mh-px-drawer-note">{t('archive.drawer.pairNote')}</p>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="mh-px-metric-row">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function ArchiveClassRow({
  item,
  pair,
  locale,
  t,
}: {
  item: PricingDownstreamClass;
  pair: PricingDownstreamPair | null;
  locale: string;
  t: TFunction;
}) {
  // FR-BILL-050：价类快照行若属于已释放/观察中且未被禁止的模型，只显示中性“已释放”，
  // 不留红色高亮或倒挂标签；其它模型按快照自身的原始判定显示。
  const released =
    (pair?.releasedModels ?? []).includes(item.model) && !(pair?.blockedModels ?? []).includes(item.model);
  const currentInverted = item.status === 'inverted' && !released;
  const weightedInverted = item.weightedStatus === 'inverted' && !released;

  return (
    <tr className={currentInverted || weightedInverted ? 'is-inverted' : ''}>
      <td>
        <div className="mh-px-dp-model">
          <strong>{textOrDash(item.model)}</strong>
          <Tag className="mh-px-tag">{classLabel(t, item.class)}</Tag>
        </div>
      </td>
      <td>
        {released ? (
          <Tag className="mh-px-tag">{t('downstream.verdictTag.released')}</Tag>
        ) : (
          <Tag className="mh-px-tag" color={CLASS_STATUS_COLORS[item.status] ?? 'default'}>
            {classStatusLabel(t, item.status)}
          </Tag>
        )}
      </td>
      <td>
        {released ? (
          <Tag className="mh-px-tag">{t('downstream.verdictTag.released')}</Tag>
        ) : (
          <Tag className="mh-px-tag" color={WEIGHTED_STATUS_COLORS[item.weightedStatus] ?? 'default'}>
            {classStatusLabel(t, item.weightedStatus)}
          </Tag>
        )}
      </td>
      <td>
        <span className="mh-px-ar-num">{formatPriceUsd(item.standardPrice, locale)}</span>
      </td>
      <td>
        <div className="mh-px-ar-strong">{formatPriceUsd(item.discountedCurrent, locale)}</div>
        <span className="mh-px-sub">{t('archive.class.weightedValue', { value: formatPriceUsd(item.discountedWeighted, locale) })}</span>
        <div className="mh-px-ar-strong">{multiplierX(item.equivalentMultiplier, locale)}</div>
        <span className="mh-px-sub">
          {item.weightedEquivalentMultiplier !== null && item.weightedEquivalentMultiplier !== undefined
            ? t('archive.class.weightedEquivalentX', { mult: formatMultiplier(item.weightedEquivalentMultiplier, locale) })
            : t('archive.class.weightedEquivalentMissing')}
        </span>
      </td>
      <td>
        <div className="mh-px-ar-strong">{rateX(item.downstreamBillingRate, locale)}</div>
        <span className="mh-px-sub">{perMillion(formatPriceUsd(item.downstreamRevenuePerMillion, locale))}</span>
        <span className="mh-px-sub">
          {t('archive.class.weightedValue', { value: perMillion(formatPriceUsd(item.downstreamWeightedRevenuePerMillion, locale)) })}
        </span>
      </td>
      <td>
        <div className="mh-px-ar-strong">{perMillion(signedUsd(item.marginPerMillion, locale))}</div>
        <span className="mh-px-sub">
          {t('archive.class.weightedValue', { value: perMillion(signedUsd(item.weightedMarginPerMillion, locale)) })}
        </span>
        <div className="mh-px-ar-strong">{signedMultiplierX(item.marginMultiplier, locale)}</div>
        <span className="mh-px-sub">
          {t('archive.class.weightedValue', { value: signedMultiplierX(item.weightedMarginMultiplier, locale) })}
        </span>
      </td>
      <td>
        <div className={`mh-px-ar-reason${currentInverted ? ' is-danger' : ''}`}>{reasonLabel(t, item.reason)}</div>
        {item.weightedReason ? (
          <span className="mh-px-sub">{t('archive.class.weightedValue', { value: reasonLabel(t, item.weightedReason) })}</span>
        ) : null}
      </td>
    </tr>
  );
}

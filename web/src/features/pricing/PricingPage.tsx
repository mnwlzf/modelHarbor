import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { App, Button, InputNumber, Select, Tag, Tooltip } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { PricingDownstreamReport } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { PageToolbar } from '@/app/page-toolbar';
import { DASH, formatNumber, formatPercentFloor, formatShortTime } from '@/lib/format';
import { ReportError } from '../cost/report-parts';
import { useReportFilters } from '../cost/use-report-filters';
import InversionArchive from './InversionArchive';
import PricingDownstream from './PricingDownstream';
import PricingLedger from './PricingLedger';
import PricingModels from './PricingModels';
import PricingRecords from './PricingRecords';
import PricingSeriesDrawer, { type PricingSeriesFocus } from './PricingSeriesDrawer';
import ReportFilterToolbar from './ReportFilterToolbar';
import { downstreamKeyLookup, recordDownstreamKeyName } from './pricing-utils';
import './PricingPage.css';

// FR-BILL-043 / FR-UI-033 / FR-BILL-050: price audit, option B. Six top-level tabs live in
// `priceTab` (upstreams | downstream | mappings | models | records | archive; default upstreams). Legacy `changes`
// links fall back to upstreams. The window report, standard-price check and downstream-key
// check are all fetched for {start,end} only and run in parallel; ledger filters are applied
// in memory so the summary bar stays the window total. Records are requested only when their
// tab is open, the inversion archive only when its tab is open, and /pricing/series only
// after a trend button is clicked. Nothing auto-refreshes.
const PRICE_TABS = ['upstreams', 'downstream', 'mappings', 'models', 'records', 'archive'] as const;
type PriceTab = (typeof PRICE_TABS)[number];

const TAB_KEYS: Record<PriceTab, string> = {
  upstreams: 'tabs.upstreams',
  downstream: 'tabs.downstream',
  mappings: 'tabs.mappings',
  models: 'tabs.models',
  records: 'tabs.records',
  archive: 'tabs.archive',
};

const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 20;

function isPriceTab(value: string | null): value is PriceTab {
  return value !== null && (PRICE_TABS as readonly string[]).includes(value);
}

export default function PricingPage() {
  const { t, i18n } = useTranslation(['pricing', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const controller = useReportFilters('price', { includeKey: false });
  const [seriesFocus, setSeriesFocus] = useState<PricingSeriesFocus | null>(null);
  const [mappingSeed, setMappingSeed] = useState('');
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [jumpDraft, setJumpDraft] = useState('');
  const [tableBodyHeight, setTableBodyHeight] = useState(0);
  const recordsScrollRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const rawTab = controller.getExtra('Tab');
  const tab: PriceTab = isPriceTab(rawTab) ? rawTab : 'upstreams';
  const previousTabRef = useRef<PriceTab>(tab);
  const setTab = (next: PriceTab) => controller.setExtra('Tab', next === 'upstreams' ? undefined : next, true);
  const changeTab = (next: PriceTab) => {
    if (next === 'mappings') setMappingSeed('');
    setTab(next);
  };
  const openMappingsForLane = (query: string) => {
    setMappingSeed(query);
    setTab('mappings');
  };

  // Window-only query for the three read models; entity filters never reach these requests.
  const { start, end } = controller.range;
  const windowQuery = useMemo(() => ({ start, end }), [start, end]);

  const reportQuery = useQuery({
    queryKey: ['pricing', 'report', start, end],
    queryFn: () => api.pricing(windowQuery),
    refetchInterval: false,
  });

  const auditQuery = useQuery({
    queryKey: ['pricing', 'standard-check', start, end],
    queryFn: () => api.pricingStandardCheck(windowQuery),
    refetchInterval: false,
  });

  const downstreamQuery = useQuery({
    queryKey: ['pricing', 'downstream-check', start, end],
    queryFn: () => api.pricingDownstreamCheck(windowQuery),
    refetchInterval: false,
  });

  // Optional: models.dev sync state for the ledger footer. A missing/failed endpoint is
  // silent and never blocks the page.
  const standardsQuery = useQuery({
    queryKey: ['pricing', 'standards'],
    queryFn: () => api.pricingStandards(),
    retry: false,
    staleTime: 60_000,
    refetchInterval: false,
  });

  const keyIdFilter = controller.filters.keyId;
  const recordsEnabled = tab === 'records';
  const recordsQuery = useQuery({
    queryKey: ['pricing', 'records', controller.query, keyIdFilter, controller.page, pageSize],
    queryFn: () =>
      api.pricingRecords({
        ...controller.query,
        ...(keyIdFilter !== undefined ? { keyId: keyIdFilter } : {}),
        page: controller.page,
        pageSize,
      }),
    enabled: recordsEnabled,
    refetchInterval: false,
    // Re-entering the records tab within the same window shows the cached page instead of
    // re-issuing the full window query on every tab switch; an explicit refresh invalidates it.
    staleTime: 30_000,
  });

  const report = reportQuery.data;
  const totals = report?.totals;
  const audit = auditQuery.data;
  const downstream = downstreamQuery.data;
  const ds = downstream?.summary;
  const keyLookup = useMemo(
    () => downstreamKeyLookup(downstream?.keys ?? []),
    [downstream],
  );

  const busy =
    reportQuery.isFetching ||
    auditQuery.isFetching ||
    downstreamQuery.isFetching ||
    (recordsEnabled && recordsQuery.isFetching);

  // FR-UX-004: a failed load is one error banner; the toast only confirms a manual refresh.
  const refresh = async () => {
    const [reportResult] = await Promise.all([
      reportQuery.refetch(),
      auditQuery.refetch(),
      downstreamQuery.refetch(),
      standardsQuery.refetch(),
    ]);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['pricing', 'records'] }),
      queryClient.invalidateQueries({ queryKey: ['pricing', 'series'] }),
      queryClient.invalidateQueries({ queryKey: ['pricing', 'inversion-archive'] }),
    ]);
    if (!reportResult.error) message.success(t('common:message.refreshSuccess'));
  };

  const updatedLabel =
    reportQuery.dataUpdatedAt > 0
      ? t('updatedAt', {
          time: formatShortTime(new Date(reportQuery.dataUpdatedAt).toISOString(), locale, timeZone),
        })
      : null;

  const coverage = totals && totals.rows > 0 ? formatPercentFloor(totals.matched, totals.rows, locale, 1) : DASH;
  const coverageNumber = coverage === DASH ? DASH : coverage.replace('%', '');
  let headerState: { key: string; color: string } | null = null;
  if (totals) {
    if (totals.rows === 0) headerState = { key: 'header.stateEmpty', color: 'default' };
    else if (totals.pending > 0) headerState = { key: 'header.statePending', color: 'warning' };
    else if (
      totals.raises + totals.lowers > 0 ||
      (audit?.summary.invertedRows ?? 0) > 0 ||
      (ds?.currentInvertedPairs ?? 0) > 0
    ) {
      headerState = { key: 'header.stateAttention', color: 'warning' };
    } else {
      headerState = { key: 'header.stateOk', color: 'success' };
    }
  }

  // Records pagination: server-side, URL `pricePage` is the source of truth.
  const recordsTotal = recordsQuery.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(recordsTotal / pageSize));
  const safePage = Math.min(controller.page, pageCount);
  const rangeStart = recordsTotal > 0 ? (safePage - 1) * pageSize + 1 : 0;
  const rangeEnd = recordsTotal > 0 ? Math.min(safePage * pageSize, recordsTotal) : 0;

  useEffect(() => {
    setJumpDraft('');
  }, [controller.page, pageSize, tab, start, end]);

  // A search seeded from a ledger row only applies to that one trip to the mappings tab.
  // Clear it only after actually leaving the tab: the URL-backed tab update can arrive a
  // render later than the local seed, so an unconditional effect would wipe a fresh seed.
  useEffect(() => {
    if (previousTabRef.current === 'mappings' && tab !== 'mappings') setMappingSeed('');
    previousTabRef.current = tab;
  }, [tab]);

  // FR-UI-033 / FR-UX-019: the panel is now the page's scroll container. A tab or window
  // switch must start from the top instead of inheriting the previous pane's scroll offset.
  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
  }, [tab, start, end]);

  const goToPage = (target: number) => {
    const parsed = Number.isFinite(target) ? Math.trunc(target) : 1;
    const next = Math.min(Math.max(1, parsed), pageCount);
    controller.setPage(next);
  };
  const submitJump = () => {
    const parsed = Number.parseInt(jumpDraft, 10);
    if (Number.isFinite(parsed)) goToPage(parsed);
    else setJumpDraft('');
  };
  const changePageSize = (nextSize: number) => {
    setPageSize(nextSize);
    controller.setPage(1);
  };

  // The records table owns the remaining viewport height; its body is the scroll container.
  useEffect(() => {
    if (tab !== 'records') {
      setTableBodyHeight(0);
      return;
    }
    const container = recordsScrollRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const head = container.querySelector('thead');
      const recHead = container.querySelector('.mh-px-rec-head');
      const headHeight = head instanceof HTMLElement ? head.getBoundingClientRect().height : 0;
      const recHeadHeight = recHead instanceof HTMLElement ? recHead.getBoundingClientRect().height : 0;
      const available = container.clientHeight - headHeight - recHeadHeight - 4;
      setTableBodyHeight(available > 0 ? Math.floor(available) : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [tab, recordsQuery.dataUpdatedAt, pageSize, start, end]);

  const hasAnyFilter = controller.hasFilters || keyIdFilter !== undefined;
  const clearAll = () => {
    // A non-default window is a filter too (FR-UX-008), so clearing puts the page back on
    // the default preset as well as dropping every entity filter.
    controller.clearFilters();
  };

  const keyTag =
    keyIdFilter !== undefined
      ? [
          {
            key: 'key',
            label: t('records.keyTag', { name: recordDownstreamKeyName(keyIdFilter, keyLookup) }),
            onClose: () => controller.selectKey(undefined),
          },
        ]
      : [];

  const onPickModel = (model: string) => {
    if (!model) return;
    controller.setMany({
      Model: model,
      Tab: 'upstreams',
      SiteId: undefined,
      AccountId: undefined,
      TokenId: undefined,
      KeyId: undefined,
    });
    setSeriesFocus(null);
  };

  const downstreamBadge = (() => {
    if (!ds) return null;
    if (ds.currentInvertedPairs > 0) {
      return { text: t('tabs.downInverted', { count: formatNumber(ds.currentInvertedPairs, locale) }), tone: 'is-danger' };
    }
    // FR-BILL-050: released/observing is a neutral badge, never the inversion danger color.
    if (ds.currentReleasedPairs > 0) {
      return { text: t('tabs.downReleased', { count: formatNumber(ds.currentReleasedPairs, locale) }), tone: '' };
    }
    if (ds.verifiedPairs > 0) return { text: t('tabs.downClear'), tone: '' };
    return { text: t('tabs.downUnverified'), tone: 'is-warn' };
  })();

  const recordsBadge = recordsQuery.data
    ? t('tabs.recordsBadge', { count: formatNumber(recordsQuery.data.total, locale) })
    : null;

  return (
    <div className="mh-dp-page mh-px-page">
      <PageToolbar>
        {headerState ? (
          <Tag color={headerState.color}>
            {t(headerState.key, { coverage: coverageNumber })}
          </Tag>
        ) : null}
      </PageToolbar>

      <ReportFilterToolbar
        controller={controller}
        compact
        extraTags={keyTag}
        onClearAll={clearAll}
        clearDisabled={!hasAnyFilter || busy}
        right={
          <>
            <Tooltip title={t('updatedHint')} trigger={['hover', 'focus']}>
              <span className="mh-px-updated" tabIndex={0}>
                {updatedLabel ?? t('updatedHint')}
              </span>
            </Tooltip>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={busy}
              disabled={busy}
              onClick={() => void refresh()}
            >
              {t('common:action.refresh')}
            </Button>
          </>
        }
      />

      {reportQuery.isError ? (
        <ReportError
          title={t('error.report')}
          error={reportQuery.error}
          onRetry={() => {
            void reportQuery.refetch();
          }}
          retrying={reportQuery.isFetching}
          triage={<Link to="/requests">{t('error.triage')}</Link>}
        />
      ) : null}

      {tab === 'records' && recordsQuery.isError ? (
        <ReportError
          title={t('error.records')}
          error={recordsQuery.error}
          onRetry={() => {
            void recordsQuery.refetch();
          }}
          retrying={recordsQuery.isFetching}
          triage={<Link to="/requests">{t('error.triage')}</Link>}
        />
      ) : null}

      <div className="mh-px-tabs" role="tablist" aria-label={t('tabs.label')}>
        {PRICE_TABS.map((key) => {
          const active = tab === key;
          return (
            <button
              key={key}
              id={`price-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`price-panel-${key}`}
              tabIndex={active ? 0 : -1}
              className={`mh-px-tab${active ? ' is-active' : ''}`}
              onClick={() => changeTab(key)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                event.preventDefault();
                const index = PRICE_TABS.indexOf(key);
                const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : PRICE_TABS.length - 1)) % PRICE_TABS.length;
                const next = PRICE_TABS[nextIndex];
                changeTab(next);
                const target = document.getElementById(`price-tab-${next}`);
                target?.focus();
              }}
            >
              <span>{t(TAB_KEYS[key])}</span>
              {key === 'downstream' && downstreamBadge ? (
                <span className={`mh-px-pt-count ${downstreamBadge.tone}`} aria-hidden="true">
                  {downstreamBadge.text}
                </span>
              ) : null}
              {key === 'records' && recordsBadge ? (
                <span className="mh-px-pt-count" aria-hidden="true">
                  {recordsBadge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div
        className="mh-px-panel"
        id={`price-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`price-tab-${tab}`}
        ref={panelRef}
      >
        {tab === 'upstreams' ? (
          <PricingLedger
            key={`${start}|${end}`}
            report={report}
            audit={audit}
            downstream={downstream}
            standards={standardsQuery.data}
            reportLoading={reportQuery.isLoading}
            reportError={reportQuery.error}
            auditError={auditQuery.error}
            downstreamError={downstreamQuery.error}
            filter={{
              siteId: controller.filters.siteId,
              accountId: controller.filters.accountId,
              tokenId: controller.filters.tokenId,
              model: controller.filters.model,
            }}
            onModelChange={(model) => controller.setModel(model)}
            onOpenSeries={setSeriesFocus}
            onGotoDownstream={() => setTab('downstream')}
            onGotoMappings={openMappingsForLane}
            onRetryAudit={() => {
              void auditQuery.refetch();
            }}
            onRetryDownstream={() => {
              void downstreamQuery.refetch();
            }}
            locale={locale}
            timeZone={timeZone}
          />
        ) : null}

        {tab === 'downstream' ? (
          <PricingDownstream
            key={`downstream-keys|${start}|${end}`}
            view="keys"
            data={downstream}
            loading={downstreamQuery.isLoading}
            error={downstreamQuery.error}
            onRetry={() => {
              void downstreamQuery.refetch();
            }}
            retrying={downstreamQuery.isFetching}
            locale={locale}
          />
        ) : null}

        {tab === 'mappings' ? (
          <PricingDownstream
            key={`downstream-mappings|${start}|${end}`}
            view="mappings"
            data={downstream}
            initialQuery={mappingSeed}
            loading={downstreamQuery.isLoading}
            error={downstreamQuery.error}
            onRetry={() => {
              void downstreamQuery.refetch();
            }}
            retrying={downstreamQuery.isFetching}
            locale={locale}
          />
        ) : null}

        {tab === 'models' ? (
          <PricingModels
            models={report?.models ?? []}
            loading={reportQuery.isLoading}
            error={reportQuery.error}
            onPickModel={onPickModel}
            onOpenSeries={setSeriesFocus}
            locale={locale}
          />
        ) : null}

        {tab === 'records' ? (
          <section className="mh-px-card mh-px-rec-card" aria-label={t('records.title')}>
            <div className="mh-dp-table-scroll mh-px-rec-scroll" ref={recordsScrollRef}>
              <PricingRecords
                items={recordsQuery.data?.items ?? []}
                total={recordsTotal}
                loading={recordsQuery.isLoading}
                error={recordsQuery.error}
                controller={controller}
                keyLookup={keyLookup}
                keys={downstream?.keys ?? []}
                onKeyChange={(keyId) => controller.selectKey(keyId)}
                bodyHeight={tableBodyHeight}
                onOpenRequest={(requestId) => {
                  const id = encodeURIComponent(String(requestId));
                  navigate(`/requests?q=${id}&request=${id}`);
                }}
              />
            </div>
            <div className="mh-dp-table-footer">
              <span className="mh-dp-table-footer-summary">
                {recordsTotal > 0
                  ? t('footer.summary', {
                      total: formatNumber(recordsTotal, locale),
                      start: formatNumber(rangeStart, locale),
                      end: formatNumber(rangeEnd, locale),
                    })
                  : t('footer.empty', { total: formatNumber(0, locale) })}
              </span>
              <div className="mh-dp-table-footer-controls">
                <span className="mh-dp-page-size">
                  <span>{t('footer.pageSizePrefix')}</span>
                  <Select<number>
                    size="small"
                    className="mh-dp-page-size-select"
                    value={pageSize}
                    aria-label={t('footer.pageSizeAria')}
                    options={PAGE_SIZES.map((size) => ({ value: size, label: String(size) }))}
                    onChange={changePageSize}
                  />
                  <span>{t('footer.pageSizeSuffix')}</span>
                </span>
                <span className="mh-dp-page-jump-wrap">
                  <span>{t('footer.jumpPrefix')}</span>
                  <InputNumber
                    size="small"
                    controls={false}
                    className="mh-dp-page-jump"
                    min={1}
                    max={pageCount}
                    value={jumpDraft === '' ? null : Number(jumpDraft)}
                    aria-label={t('footer.jumpAria')}
                    onChange={(value) => setJumpDraft(value === null || value === undefined ? '' : String(value))}
                    onPressEnter={submitJump}
                  />
                  <span>{t('footer.jumpSuffix')}</span>
                </span>
                <Button
                  size="small"
                  disabled={safePage <= 1 || busy || recordsTotal === 0}
                  onClick={() => goToPage(safePage - 1)}
                >
                  {t('footer.prev')}
                </Button>
                <Button
                  size="small"
                  disabled={safePage >= pageCount || busy || recordsTotal === 0}
                  onClick={() => goToPage(safePage + 1)}
                >
                  {t('footer.next')}
                </Button>
                <span className="mh-dp-page-indicator">
                  {t('footer.pageIndicator', {
                    page: formatNumber(safePage, locale),
                    pages: formatNumber(pageCount, locale),
                  })}
                </span>
              </div>
            </div>
          </section>
        ) : null}

        {tab === 'archive' ? <InversionArchive locale={locale} timeZone={timeZone} /> : null}
      </div>

      <PricingSeriesDrawer
        open={seriesFocus !== null}
        focus={seriesFocus}
        range={controller.range}
        filters={controller.filters}
        onClose={() => setSeriesFocus(null)}
      />
    </div>
  );
}

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import { Drawer, Empty, Input, Pagination, Skeleton, Table, Tag } from 'antd';
import type { TableColumnsType } from 'antd';
import type {
  PricingDownstreamClass,
  PricingDownstreamKey,
  PricingDownstreamPair,
  PricingDownstreamReport,
  PricingDownstreamScope,
} from '@/api/types';
import { DASH, formatNumber } from '@/lib/format';
import { ReportError } from '../cost/report-parts';
import {
  DOWNSTREAM_FILTERS,
  compareDecimalStrings,
  currentInvertedClassCounts,
  downstreamBillingRateOf,
  downstreamFilterCounts,
  downstreamVerdict,
  filterDownstreamPairs,
  formatCostUsd,
  formatMultiplier,
  formatPercentText,
  formatPriceUsd,
  isPairVerified,
  paginateItems,
  pairHeadroomValue,
  scopeLists,
  signedMultiplierX,
  signedUsd,
  type DownstreamFilter,
} from './pricing-utils';

const CLASS_KEYS: Record<string, string> = {
  input: 'class.input',
  output: 'class.output',
  cacheRead: 'class.cacheRead',
  cacheCreation: 'class.cacheCreation',
};

const FILTER_KEYS: Record<DownstreamFilter, string> = {
  all: 'downstream.filter.all',
  inverted: 'downstream.filter.inverted',
  released: 'downstream.filter.released',
  clear: 'downstream.filter.clear',
  unverified: 'downstream.filter.unverified',
};

const RATE_SOURCE_KEYS: Record<string, string> = {
  log: 'downstream.rateSource.log',
  manual: 'downstream.rateSource.manual',
  snapshot: 'downstream.rateSource.snapshot',
  effective: 'downstream.rateSource.effective',
  unknown: 'downstream.rateSource.unknown',
};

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

const REASON_SHORT_KEYS: Record<string, string> = {
  disabled: 'downstream.reasonShort.disabled',
  rate_unknown: 'downstream.reasonShort.rate_unknown',
  rate_above_caps: 'downstream.reasonShort.rate_above_caps',
  no_visible_model: 'downstream.reasonShort.no_visible_model',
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

// FR-UI-033: 当前档与加权口径是同一价类的两个独立判定，颜色必须可区分。
// 当前档沿用绿/橙/红；加权口径使用独立色系（加权倒挂=magenta，不与当前档倒挂的 red 同色）。
const WEIGHTED_STATUS_COLORS: Record<string, string> = {
  below: 'cyan',
  equal: 'gold',
  inverted: 'magenta',
  unavailable: 'default',
};

const CLASS_ORDER: Record<string, number> = { input: 0, output: 1, cacheRead: 2, cacheCreation: 3 };
const KEY_PAGE_SIZE = 6;
const MAPPING_PAGE_SIZE = 20;

function classLabel(t: TFunction, code: string | null | undefined): string {
  if (!code) return '';
  return CLASS_KEYS[code] ? t(CLASS_KEYS[code]) : code;
}

function statusText(t: TFunction, status: string): string {
  return t(CLASS_STATUS_KEYS[status] ?? 'downstream.status.unavailable');
}

function reasonLabel(t: TFunction, code: string | null | undefined): string {
  return t(REASON_KEYS[code ?? ''] ?? 'downstream.reason.unknown');
}

function reasonShort(t: TFunction, code: string): string {
  return REASON_SHORT_KEYS[code] ? t(REASON_SHORT_KEYS[code]) : code;
}

function rateSourceLabel(t: TFunction, code: string | null | undefined): string {
  return t(RATE_SOURCE_KEYS[code ?? ''] ?? 'downstream.rateSource.unknown');
}

function scopeLabel(t: TFunction, scope: PricingDownstreamScope | null | undefined): string {
  const { all, allow, exclude } = scopeLists(scope);
  if (all) return t('downstream.scope.all');
  const parts: string[] = [];
  if (allow.length > 0) parts.push(t('downstream.scope.allow', { models: allow.join(', ') }));
  if (exclude.length > 0) parts.push(t('downstream.scope.exclude', { models: exclude.join(', ') }));
  return parts.length > 0 ? parts.join(' · ') : t('downstream.scope.fallback');
}

// Billing label composed from structured fields so the English page never mixes in the
// backend's Chinese display strings (billingLabel / scopeLabel / title / note).
function billingText(t: TFunction, maxRate: string | null | undefined, billingRate: string | null | undefined): string {
  const rate = billingRate ?? maxRate ?? '1';
  return maxRate !== null && maxRate !== undefined
    ? t('downstream.key.billing', { rate })
    : t('downstream.key.unlimitedNote', { rate });
}

function sortClasses(classes: readonly PricingDownstreamClass[]): PricingDownstreamClass[] {
  return [...classes].sort(
    (left, right) =>
      left.model.localeCompare(right.model) || (CLASS_ORDER[left.class] ?? 9) - (CLASS_ORDER[right.class] ?? 9),
  );
}

function isNegative(raw: string | null | undefined): boolean {
  return raw !== null && raw !== undefined && compareDecimalStrings(raw, '0') < 0;
}

// FR-UI-033：下游页签与上游台账抽屉共用同一份逐 pair 结论，避免两处口径漂移。
export function DownstreamPairVerdict({
  pair,
  withSub,
  locale,
}: {
  pair: PricingDownstreamPair;
  withSub: boolean;
  locale: string;
}) {
  const { t } = useTranslation(['pricing', 'common']);
  const zeroTag = pair.zeroHeadroom ? (
    <Tag className="mh-px-tag" color="orange">
      {t('downstream.verdictTag.zeroHeadroom')}
    </Tag>
  ) : null;
  // FR-BILL-050：只有 currentStatus=inverted 才显示红色倒挂标志；已释放/观察中是
  // 中性提示（默认 Tag，无危险色），且不计入当前倒挂计数。
  const status = downstreamVerdict(pair);
  if (status === 'inverted') {
    const counts = currentInvertedClassCounts(pair);
    return (
      <>
        <span className="mh-px-verdict-line">
          <Tag className="mh-px-tag" color="red">
            {t('downstream.verdictTag.inverted')}
          </Tag>
          {zeroTag}
        </span>
        {withSub ? (
          <span className="mh-px-sub">
            {t('downstream.verdictSub.inverted', {
              current: formatNumber(counts.current, locale),
              weighted: formatNumber(counts.weighted, locale),
            })}
          </span>
        ) : null}
      </>
    );
  }
  if (status === 'released') {
    return (
      <>
        <span className="mh-px-verdict-line">
          <Tag className="mh-px-tag">{t('downstream.verdictTag.released')}</Tag>
          {zeroTag}
        </span>
        {withSub ? (
          <span className="mh-px-sub">
            {t('downstream.verdictSub.released', { count: formatNumber((pair.releasedModels ?? []).length, locale) })}
          </span>
        ) : null}
      </>
    );
  }
  if (isPairVerified(pair)) {
    return (
      <>
        <span className="mh-px-verdict-line">
          <Tag className="mh-px-tag" color="green">
            {t('downstream.verdictTag.clear')}
          </Tag>
          {zeroTag}
        </span>
        {withSub ? (
          <span className="mh-px-sub">
            {t('downstream.verdictSub.clear', { classes: formatNumber(pair.comparableClasses, locale) })}
          </span>
        ) : null}
      </>
    );
  }
  return (
    <>
      <span className="mh-px-verdict-line">
        <Tag className="mh-px-tag">{t('downstream.verdictTag.unverified')}</Tag>
        {zeroTag}
      </span>
      {withSub ? <span className="mh-px-sub">{t('downstream.verdictSub.unverified')}</span> : null}
    </>
  );
}

export type PricingDownstreamView = 'keys' | 'mappings';

export interface PricingDownstreamProps {
  view?: PricingDownstreamView;
  data?: PricingDownstreamReport;
  initialQuery?: string;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  locale: string;
}

// FR-BILL-043 / FR-UI-033: `view="keys"` is the downstream key inversion summary (KPI +
// paginated downstream key cards); `view="mappings"` is the independent upstream key →
// eligible downstream key tab. Unverified mappings are explained (nominal headroom only)
// and are never given fabricated quotes, margins or a pass verdict.
export default function PricingDownstream({ view = 'keys', data, initialQuery, loading, error, onRetry, retrying, locale }: PricingDownstreamProps) {
  const { t } = useTranslation(['pricing', 'common']);
  const [filter, setFilter] = useState<DownstreamFilter>('all');
  const [query, setQuery] = useState(initialQuery ?? '');
  const [openPairId, setOpenPairId] = useState<string | null>(null);
  const [mappingPage, setMappingPage] = useState(1);
  const [keyPage, setKeyPage] = useState(1);

  const pairs = data?.pairs ?? [];
  const counts = useMemo(() => downstreamFilterCounts(pairs), [pairs]);
  const rows = useMemo(
    () =>
      filterDownstreamPairs(pairs, filter, query, (pair) => {
        const words: string[] = [];
        const status = downstreamVerdict(pair);
        if (status === 'inverted') words.push(t('downstream.verdictTag.inverted'), 'inverted');
        if (status === 'released') words.push(t('downstream.verdictTag.released'), 'released');
        if (pair.evidence !== 'priced') words.push(t('downstream.verdictTag.unverified'), 'unverified');
        else if (status === 'clear') words.push(t('downstream.verdictTag.clear'), 'clear');
        if (pair.zeroHeadroom) words.push(t('downstream.verdictTag.zeroHeadroom'), 'zero');
        if (pair.blocked) words.push(t('downstream.blockedTag'), 'blocked', ...(pair.blockedModels ?? []));
        return words;
      }),
    [pairs, filter, query, t],
  );
  const mappingPageState = paginateItems(rows, mappingPage, MAPPING_PAGE_SIZE);

  const openPair = openPairId ? pairs.find((pair) => pair.id === openPairId) ?? null : null;
  const keyById = useMemo(() => {
    const map = new Map<number, PricingDownstreamKey>();
    for (const key of data?.keys ?? []) map.set(key.id, key);
    return map;
  }, [data]);

  if (error && !data) {
    return (
      <ReportError
        title={t('error.downstream')}
        error={error}
        onRetry={onRetry}
        retrying={retrying}
        triage={<Link to="/requests">{t('error.triage')}</Link>}
      />
    );
  }

  if (!data) {
    return (
      <section className="mh-px-card mh-px-down-card">
        {loading ? <Skeleton active paragraph={{ rows: 8 }} className="mh-px-skeleton" /> : <Empty description={t('downstream.empty')} />}
      </section>
    );
  }

  const summary = data.summary;
  const keyPageState = paginateItems(data.keys, keyPage, KEY_PAGE_SIZE);
  // FR-BILL-050：当前倒挂只读 current* 字段；原始窗口的 invertedPairs/invertedClasses
  // 仍是后端保留的窗口统计，不再驱动页面上的“当前倒挂”KPI、标签或徽标。
  const inverted = summary.currentInvertedPairs > 0;
  const released = summary.currentReleasedPairs > 0;
  const zeroUnverified = pairs.filter((pair) => pair.zeroHeadroom && pair.evidence !== 'priced').length;
  const excludedEntries = Object.entries(summary.excludedByReason ?? {}).sort((left, right) => right[1] - left[1]);
  const excludedText = excludedEntries.map(([code, count]) => `${reasonShort(t, code)} ${formatNumber(count, locale)}`).join(' · ');
  const verdictSub = inverted
    ? `${t('downstream.verdict.inverted', {
        invertedPairs: formatNumber(summary.currentInvertedPairs, locale),
        invertedClasses: formatNumber(summary.currentInvertedClasses, locale),
        weightedInvertedClasses: formatNumber(summary.currentWeightedInvertedClasses, locale),
      })}${released ? ` ${t('downstream.verdict.releasedExtra', { releasedPairs: formatNumber(summary.currentReleasedPairs, locale) })}` : ''}`
    : released
      ? `${t('downstream.verdict.releasedOnly', { releasedPairs: formatNumber(summary.currentReleasedPairs, locale) })}${
          summary.unverifiedPairs > 0
            ? ` ${t('downstream.verdict.unverifiedExtra', { unverifiedPairs: formatNumber(summary.unverifiedPairs, locale) })}`
            : ''
        }`
      : summary.verifiedPairs > 0
        ? t('downstream.verdict.clear', {
            verifiedPairs: formatNumber(summary.verifiedPairs, locale),
            comparableClasses: formatNumber(summary.comparableClasses, locale),
            unverifiedPairs: formatNumber(summary.unverifiedPairs, locale),
          })
        : t('downstream.verdict.unverified', { unverifiedPairs: formatNumber(summary.unverifiedPairs, locale) });

  const headline = inverted
    ? t('downstream.headline.inverted', { count: formatNumber(summary.currentInvertedPairs, locale) })
    : released
      ? t('downstream.headline.released', { count: formatNumber(summary.currentReleasedPairs, locale) })
      : summary.verifiedPairs > 0
        ? t('downstream.headline.clear')
        : t('downstream.headline.unverified');

  const columns: TableColumnsType<PricingDownstreamPair> = [
    {
      title: t('downstream.table.col.upstream'),
      key: 'upstream',
      width: 178,
      render: (_, pair) => (
        <div className="mh-px-up">
          <strong>
            {pair.upstream.siteName} · {pair.upstream.tokenName}
          </strong>
          <small>{t('downstream.table.upstreamSub', { account: pair.upstream.accountName, id: pair.upstream.tokenId })}</small>
        </div>
      ),
    },
    {
      title: t('downstream.table.col.rate'),
      key: 'rate',
      width: 112,
      render: (_, pair) => (
        <>
          <span className="mh-px-rate-chip">× {pair.upstream.rate ?? DASH}</span>
          <span className="mh-px-sub">{t('downstream.table.rateSub', { source: rateSourceLabel(t, pair.upstream.rateSource) })}</span>
        </>
      ),
    },
    {
      title: t('downstream.table.col.downstream'),
      key: 'downstream',
      width: 158,
      render: (_, pair) => (
        <>
          <span className="mh-px-key-chip">→ {pair.downstream.name}</span>
          <span className="mh-px-sub">
            {pair.downstream.maxRate !== null && pair.downstream.maxRate !== undefined
              ? t('downstream.table.downSub', { rate: pair.downstream.maxRate })
              : t('downstream.table.downSubUnlimited', { rate: downstreamBillingRateOf(pair) })}
          </span>
        </>
      ),
    },
    {
      title: t('downstream.table.col.verified'),
      key: 'verified',
      width: 118,
      render: (_, pair) => {
        const verified = isPairVerified(pair);
        return (
          <>
            <span className={`mh-px-verified${verified ? '' : ' is-missing'}`}>
              {formatNumber(verified ? pair.pricedModels.length : 0, locale)} / {formatNumber(pair.eligibleModels.length, locale)}
            </span>
            <span className="mh-px-sub">
              {pair.trafficRows > 0
                ? t('downstream.table.verifiedSub', { count: formatNumber(pair.trafficRows, locale) })
                : t('downstream.table.verifiedNoRows')}
            </span>
          </>
        );
      },
    },
    {
      title: t('downstream.table.col.equivalent'),
      key: 'equivalent',
      width: 172,
      render: (_, pair) => {
        const verified = isPairVerified(pair);
        if (!verified || pair.maxEquivalent === null || pair.maxEquivalent === undefined) {
          return (
            <>
              <span className="mh-px-dash">{DASH}</span>
              <span className="mh-px-sub">{t('downstream.table.noQuote')}</span>
            </>
          );
        }
        return (
          <>
            <div className="mh-px-d-eq">
              <b>{formatMultiplier(pair.maxEquivalent, locale)}×</b>
              <span className="mh-px-d-eq-sub">
                {pair.maxEquivalentModel} · {classLabel(t, pair.maxEquivalentClass)}
              </span>
            </div>
            <span className="mh-px-sub">
              {t('downstream.table.currentHighest')}
              {pair.maxWeightedEquivalent !== null && pair.maxWeightedEquivalent !== undefined ? (
                <b>{t('downstream.table.weightedHighest', { mult: formatMultiplier(pair.maxWeightedEquivalent, locale) })}</b>
              ) : null}
            </span>
          </>
        );
      },
    },
    {
      title: t('downstream.table.col.headroom'),
      key: 'headroom',
      width: 138,
      render: (_, pair) => {
        const verified = isPairVerified(pair);
        const tone = pair.zeroHeadroom ? 'is-danger' : verified ? 'is-ok' : 'is-muted';
        const noCap = pair.downstream.maxRate === null || pair.downstream.maxRate === undefined;
        const subKey = pair.zeroHeadroom
          ? verified
            ? noCap
              ? 'downstream.table.headroomZeroVerifiedNoCap'
              : 'downstream.table.headroomZeroVerified'
            : noCap
              ? 'downstream.table.headroomZeroNominalNoCap'
              : 'downstream.table.headroomZeroNominal'
          : verified
            ? 'downstream.table.headroomMin'
            : 'downstream.table.headroomNominal';
        return (
          <>
            <div className={`mh-px-d-headroom ${tone}`}>{signedMultiplierX(pairHeadroomValue(pair), locale)}</div>
            <span className="mh-px-sub">{t(subKey)}</span>
          </>
        );
      },
    },
    {
      title: t('downstream.table.col.margin'),
      key: 'margin',
      width: 172,
      render: (_, pair) => {
        const verified = isPairVerified(pair);
        if (!verified || pair.modeledMarginUsd === null || pair.modeledMarginUsd === undefined) {
          return (
            <>
              <span className="mh-px-dash">{DASH}</span>
              <span className="mh-px-sub">{t('downstream.table.noSample')}</span>
            </>
          );
        }
        const negative = isNegative(pair.modeledMarginUsd);
        return (
          <>
            <div className={`mh-px-d-margin ${negative ? 'is-danger' : 'is-ok'}`}>{signedUsd(pair.modeledMarginUsd, locale)}</div>
            <span className="mh-px-sub">
              {t('downstream.table.marginSub', {
                revenue: formatCostUsd(pair.downstreamRevenueUsd, locale),
                cost: formatCostUsd(pair.actualCostUsd, locale),
              })}
              {pair.modeledMarginPct !== null && pair.modeledMarginPct !== undefined
                ? t('downstream.table.marginPct', { pct: formatPercentText(pair.modeledMarginPct) })
                : ''}
            </span>
          </>
        );
      },
    },
    {
      title: t('downstream.table.col.verdict'),
      key: 'verdict',
      width: 174,
      render: (_, pair) => (
        <div className="mh-px-d-verdict">
          <DownstreamPairVerdict pair={pair} withSub locale={locale} />
          {pair.blocked ? (
            <Tag className="mh-px-tag" color="warning">{t('downstream.blockedTag')}</Tag>
          ) : null}
        </div>
      ),
    },
  ];

  const emptyText = (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={pairs.length > 0 ? t('downstream.table.emptyFiltered') : t('downstream.table.emptyNone')}
    />
  );

  const drawerContent = openPair ? (
    <DownstreamDrawerBody
      pair={openPair}
      keyInfo={keyById.get(openPair.downstreamKeyId) ?? null}
      data={data}
      locale={locale}
    />
  ) : null;

  return (
    <>
      {view === 'keys' ? (
        <>
          <section className="mh-px-card mh-px-hero" aria-label={t('tabs.downstream')}>
            <div className="mh-px-hero-main">
              <div className="mh-px-eyebrow">
                {t('downstream.eyebrow', { start: data.window.start, end: data.window.end, days: formatNumber(data.window.days, locale) })}
              </div>
              <h2>{headline}</h2>
              <p>{verdictSub}</p>
              <div className="mh-px-formula">
                <span>{t('downstream.formula.billing')}</span>
                <span>{t('downstream.formula.cost')}</span>
                <span>{t('downstream.formula.rule')}</span>
              </div>
            </div>
            <div className="mh-px-kpis">
              <div className="mh-px-kpi">
                <span>{t('downstream.kpi.pairs')}</span>
                <b>
                  {formatNumber(summary.pairs, locale)}
                  <small>{t('downstream.kpi.pairsUnit')}</small>
                </b>
                <em>{t('downstream.kpi.pairsNote', { eligible: formatNumber(summary.eligibleUpstreamKeys, locale), keys: formatNumber(summary.downstreamKeysTotal, locale) })}</em>
              </div>
              <div className="mh-px-kpi">
                <span>{t('downstream.kpi.verified')}</span>
                <b>
                  {formatNumber(summary.verifiedPairs, locale)}
                  <small>{t('downstream.kpi.pairsUnit')}</small>
                </b>
                <em>{t('downstream.kpi.verifiedNote', { classes: formatNumber(summary.comparableClasses, locale), rows: formatNumber(summary.trafficRows, locale) })}</em>
              </div>
              <div className={`mh-px-kpi${inverted ? ' is-danger' : ''}`}>
                <span>{t('downstream.kpi.inverted')}</span>
                <b className={inverted ? 'is-danger' : released ? '' : 'is-ok'}>
                  {formatNumber(summary.currentInvertedPairs, locale)}
                  <small>{t('downstream.kpi.pairsUnit')}</small>
                </b>
                <em>{t('downstream.kpi.invertedNote', { current: formatNumber(summary.currentInvertedClasses, locale), weighted: formatNumber(summary.currentWeightedInvertedClasses, locale) })}</em>
                {released ? (
                  <em>{t('downstream.kpi.releasedNote', { count: formatNumber(summary.currentReleasedPairs, locale) })}</em>
                ) : null}
              </div>
              <div className="mh-px-kpi">
                <span>{t('downstream.kpi.unverified')}</span>
                <b className={summary.unverifiedPairs > 0 ? 'is-warn' : ''}>
                  {formatNumber(summary.unverifiedPairs, locale)}
                  <small>{t('downstream.kpi.pairsUnit')}</small>
                </b>
                <em>{zeroUnverified > 0 ? t('downstream.kpi.unverifiedZero', { count: formatNumber(zeroUnverified, locale) }) : t('downstream.kpi.unverifiedNote')}</em>
              </div>
            </div>
          </section>

          <div className="mh-px-keys">
            {keyPageState.items.map((key) => {
              const src = key.sourcesSummary ?? { sites: 0, accounts: 0, tokens: 0 };
              const marginNegative = isNegative(key.modeledMarginUsd);
              const billingRate = key.billingRate ?? key.maxRate ?? '1';
              return (
                <div key={key.id} className={`mh-px-keycard${key.enabled ? '' : ' is-off'}`}>
                  <div className="mh-px-ak-head">
                    <div className="mh-px-ak-name">
                      <strong>{key.name}</strong>
                      <Tag className="mh-px-tag" color={key.enabled ? 'green' : 'default'}>
                        {t(key.enabled ? 'downstream.key.enabled' : 'downstream.key.disabled')}
                      </Tag>
                      <span className="mh-px-ak-prefix">{key.prefix}…</span>
                    </div>
                    <div className="mh-px-ak-kpis">
                      <span>{t('downstream.key.eligible', { count: formatNumber(key.eligibleTokenIds.length, locale) })}</span>
                      <span className="mh-px-sep">·</span>
                      <span>{t('downstream.key.visibleModels', { count: formatNumber(key.visibleModelCount, locale) })}</span>
                    </div>
                  </div>
                  <div className="mh-px-ak-body">
                    <div className="mh-px-ak-rate">
                      <span className="mh-px-ak-rate-label">{t('downstream.key.maxRateLabel')}</span>
                      <b>{key.maxRate !== null && key.maxRate !== undefined ? `× ${key.maxRate}` : t('downstream.key.unlimited')}</b>
                      <span className="mh-px-ak-billing">
                        {key.maxRate !== null && key.maxRate !== undefined
                          ? t('downstream.key.billing', { rate: billingRate })
                          : t('downstream.key.unlimitedNote', { rate: billingRate })}
                      </span>
                    </div>
                    <div className="mh-px-ak-facts">
                      <span>
                        <i>{t('downstream.key.scopeModel')}</i>
                        {scopeLabel(t, key.scope)}
                      </span>
                      <span>
                        <i>{t('downstream.key.scopeSource')}</i>
                        {t('downstream.key.sources', {
                          sites: formatNumber(src.sites ?? 0, locale),
                          accounts: formatNumber(src.accounts ?? 0, locale),
                          tokens: formatNumber(src.tokens ?? 0, locale),
                        })}
                      </span>
                    </div>
                    <div className="mh-px-ak-result">
                      <Tag
                        className="mh-px-tag"
                        color={
                          key.currentInvertedPairs > 0
                            ? 'red'
                            : key.currentReleasedPairs > 0 && key.verifiedPairs === 0
                              ? 'default'
                              : key.verifiedPairs > 0
                                ? 'green'
                                : 'default'
                        }
                      >
                        {key.currentInvertedPairs > 0
                          ? t('downstream.key.invertedCount', { count: formatNumber(key.currentInvertedPairs, locale) })
                          : key.currentReleasedPairs > 0 && key.verifiedPairs === 0
                            ? t('downstream.key.releasedCount', { count: formatNumber(key.currentReleasedPairs, locale) })
                            : key.verifiedPairs > 0
                              ? t('downstream.key.noInversion')
                              : t('downstream.key.unverifiedThisWindow')}
                      </Tag>
                      {key.currentReleasedPairs > 0 && (key.currentInvertedPairs > 0 || key.verifiedPairs > 0) ? (
                        <Tag className="mh-px-tag">
                          {t('downstream.key.releasedCount', { count: formatNumber(key.currentReleasedPairs, locale) })}
                        </Tag>
                      ) : null}
                      {key.zeroHeadroomPairs > 0 ? (
                        <Tag className="mh-px-tag" color="orange">
                          {t('downstream.key.zeroHeadroom', { count: formatNumber(key.zeroHeadroomPairs, locale) })}
                        </Tag>
                      ) : null}
                      <span className="mh-px-ak-counts">
                        {t('downstream.key.verifiedCount', { count: formatNumber(key.verifiedPairs, locale) })}
                        {key.unverifiedPairs > 0
                          ? t('downstream.key.unverifiedCount', { count: formatNumber(key.unverifiedPairs, locale) })
                          : ''}
                        {key.verifiedPairs > 0 ? (
                          <b className={marginNegative ? 'is-danger' : 'is-ok'}>
                            {t('downstream.key.modeledMargin', { value: signedUsd(key.modeledMarginUsd, locale) })}
                          </b>
                        ) : null}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mh-px-pager mh-px-key-pager">
            <span>
              {data.keys.length > 0
                ? t('downstream.keyPager.summary', {
                    start: formatNumber(keyPageState.start, locale),
                    end: formatNumber(keyPageState.end, locale),
                    total: formatNumber(data.keys.length, locale),
                  })
                : t('downstream.keyPager.empty')}
            </span>
            {keyPageState.pageCount > 1 ? (
              <nav aria-label={t('downstream.keyPager.aria')}>
                <Pagination
                  size="small"
                  current={keyPageState.page}
                  pageSize={KEY_PAGE_SIZE}
                  total={data.keys.length}
                  showSizeChanger={false}
                  onChange={setKeyPage}
                />
              </nav>
            ) : null}
          </div>
        </>
      ) : null}

      {view === 'mappings' ? (
        <>
          <section className="mh-px-card mh-px-down-card" aria-label={t('downstream.table.title')}>
            <div className="mh-px-down-head">
              <div>
                <h3>
                  {t('downstream.table.title')}{' '}
                  <span className="mh-px-count-pill">
                    {t('downstream.table.count', { shown: formatNumber(rows.length, locale), total: formatNumber(pairs.length, locale) })}
                  </span>
                </h3>
                <p>{t('downstream.table.subtitle')}</p>
              </div>
              <div className="mh-px-down-tools">
                <div className="mh-px-chips" role="group" aria-label={t('downstream.table.col.verdict')}>
                  {DOWNSTREAM_FILTERS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={`mh-px-chip${filter === key ? ' is-active' : ''}`}
                      aria-pressed={filter === key}
                      onClick={() => {
                        setFilter(key);
                        setMappingPage(1);
                      }}
                    >
                      <span>{t(FILTER_KEYS[key])}</span>
                      <span className="mh-px-chip-count">{formatNumber(counts[key], locale)}</span>
                    </button>
                  ))}
                </div>
                <Input
                  size="small"
                  allowClear
                  type="search"
                  className="mh-px-down-search"
                  value={query}
                  placeholder={t('downstream.table.searchPlaceholder')}
                  aria-label={t('downstream.table.searchAria')}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setMappingPage(1);
                  }}
                />
              </div>
            </div>
            <Table<PricingDownstreamPair>
              className="mh-px-table mh-px-down-table"
              rowKey={(pair) => pair.id}
              size="small"
              tableLayout="fixed"
              columns={columns}
              dataSource={mappingPageState.items}
              pagination={false}
              scroll={{ x: 1224 }}
              locale={{ emptyText }}
              rowClassName={(pair) => `mh-px-down-row${downstreamVerdict(pair) === 'inverted' ? ' is-inverted' : ''}`}
              onRow={(pair) => ({
                tabIndex: 0,
                role: 'button',
                onClick: () => setOpenPairId(pair.id),
                onKeyDown: (event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setOpenPairId(pair.id);
                  }
                },
              })}
            />
            {rows.length > 0 ? (
              <div className="mh-px-pager mh-px-mapping-pager">
                <span>
                  {t('downstream.table.pageSummary', {
                    start: formatNumber(mappingPageState.start, locale),
                    end: formatNumber(mappingPageState.end, locale),
                    total: formatNumber(rows.length, locale),
                  })}
                </span>
                {mappingPageState.pageCount > 1 ? (
                  <nav aria-label={t('downstream.table.pageAria')}>
                    <Pagination
                      size="small"
                      current={mappingPageState.page}
                      pageSize={MAPPING_PAGE_SIZE}
                      total={rows.length}
                      showSizeChanger={false}
                      onChange={setMappingPage}
                    />
                  </nav>
                ) : null}
              </div>
            ) : null}
            <div className="mh-px-down-foot">
              <span>
                {summary.excludedUpstreamKeys > 0
                  ? t('downstream.table.footExcluded', {
                      count: formatNumber(summary.excludedUpstreamKeys, locale),
                      reasons: excludedText,
                    })
                  : t('downstream.table.footExcludedNone', { count: formatNumber(summary.upstreamKeysTotal, locale) })}
              </span>
              <span>{t('downstream.table.footNote')}</span>
            </div>
          </section>

          <Drawer
            open={openPair !== null}
            onClose={() => setOpenPairId(null)}
            width="min(840px, 96vw)"
            rootClassName="mh-px-drawer"
            title={
              openPair ? (
                <div className="mh-px-drawer-title">
                  <h3>
                    {t('downstream.drawer.title', {
                      site: openPair.upstream.siteName,
                      token: openPair.upstream.tokenName,
                      downstream: openPair.downstream.name,
                    })}
                  </h3>
                  <p>
                    {t('downstream.drawer.subtitle', {
                      tokenId: openPair.upstreamTokenId,
                      keyId: openPair.downstreamKeyId,
                      start: data.window.start,
                      end: data.window.end,
                    })}
                  </p>
                </div>
              ) : null
            }
          >
            {drawerContent}
          </Drawer>
        </>
      ) : null}
    </>
  );
}

interface DownstreamDrawerBodyProps {
  pair: PricingDownstreamPair;
  keyInfo: PricingDownstreamKey | null;
  data: PricingDownstreamReport;
  locale: string;
}

// FR-UI-033：上游台账的「本模型可用下游 Key」抽屉也复用这份逐 pair 核对明细。
export function DownstreamDrawerBody({ pair, keyInfo, data, locale }: DownstreamDrawerBodyProps) {
  const { t } = useTranslation(['pricing', 'common']);
  const verified = isPairVerified(pair);
  const billingRate = downstreamBillingRateOf(pair);
  const capRate = pair.downstream.maxRate ?? billingRate;
  const scopeText = scopeLabel(t, keyInfo?.scope);
  const billing = billingText(t, pair.downstream.maxRate, billingRate);
  const sorted = sortClasses(pair.classes);
  const unpriced = pair.unpricedModels ?? [];
  const marginNegative = isNegative(pair.modeledMarginUsd);

  return (
    <div className="mh-px-drawer-body">
      <div className="mh-px-dp-top">
        <div className="mh-px-dp-side">
          <span>{t('downstream.drawer.upstreamLabel')}</span>
          <strong>
            {pair.upstream.siteName} / {pair.upstream.accountName} / {pair.upstream.tokenName}
          </strong>
          <small>
            {t('downstream.drawer.upstreamModels', {
              rate: pair.upstream.rate ?? DASH,
              source: rateSourceLabel(t, pair.upstream.rateSource),
              models: formatNumber(pair.eligibleModels.length, locale),
            })}
          </small>
        </div>
        <div className="mh-px-dp-arrow">→</div>
        <div className="mh-px-dp-side">
          <span>{t('downstream.drawer.downstreamLabel')}</span>
          <strong>
            {pair.downstream.name} <em>× {capRate}</em>
          </strong>
          <small>
            {t('downstream.drawer.downstreamMeta', {
              billing,
              scope: scopeText,
              models: formatNumber(keyInfo?.visibleModelCount ?? 0, locale),
            })}
          </small>
        </div>
        <div className="mh-px-dp-verdict">
          <DownstreamPairVerdict pair={pair} withSub locale={locale} />
          {pair.blocked ? (
            <>
              <Tag className="mh-px-tag" color="warning">{t('downstream.blockedTag')}</Tag>
              <small>{t('downstream.blockedModelsNote', { models: (pair.blockedModels ?? []).join('、') })}</small>
            </>
          ) : null}
        </div>
      </div>

      {!verified ? (
        <>
          <div className="mh-px-notice is-warn">
            {pair.zeroHeadroom
              ? t('downstream.drawer.unverifiedZero', {
                  upstream: pair.upstream.rate ?? DASH,
                  cap: capRate,
                })
              : t('downstream.drawer.unverifiedNormal', {
                  nominal: signedMultiplierX(pair.nominalHeadroom, locale),
                  upstream: pair.upstream.rate ?? DASH,
                  cap: capRate,
                })}
          </div>
          <div className="mh-px-drawer-section">
            <h4>{t('downstream.drawer.whyTitle')}</h4>
            <div className="mh-px-metric-grid">
              <div className="mh-px-metric-row">
                <span>{t('downstream.drawer.whySource')}</span>
                <b>{t('downstream.drawer.whySourceValue', { site: pair.upstream.siteName, account: pair.upstream.accountName, downstream: pair.downstream.name })}</b>
              </div>
              <div className="mh-px-metric-row">
                <span>{t('downstream.drawer.whyModel')}</span>
                <b>{scopeText}</b>
              </div>
              <div className="mh-px-metric-row">
                <span>{t('downstream.drawer.whyRate')}</span>
                <b>
                  {pair.downstream.maxRate !== null && pair.downstream.maxRate !== undefined
                    ? t('downstream.drawer.whyRateValue', { upstream: pair.upstream.rate ?? DASH, cap: capRate })
                    : t('downstream.drawer.whyRateUnlimited', { upstream: pair.upstream.rate ?? DASH, cap: capRate })}
                </b>
              </div>
              <div className="mh-px-metric-row">
                <span>{t('downstream.drawer.whyChannels')}</span>
                <b>{t('downstream.drawer.whyChannelsValue', { count: formatNumber(pair.eligibleModels.length, locale) })}</b>
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="mh-px-drawer-section">
            <h4>
              {t('downstream.drawer.classesTitle')}{' '}
              <small>{t('downstream.drawer.classesSub', { rate: capRate })}</small>
            </h4>
            <div className="mh-px-dp-table-wrap">
              <table className="mh-px-dp-table">
                <thead>
                  <tr>
                    <th>{t('downstream.drawer.classCol.model')}</th>
                    <th>{t('downstream.drawer.classCol.equivalent')}</th>
                    <th>{t('downstream.drawer.classCol.billing')}</th>
                    <th>{t('downstream.drawer.classCol.margin')}</th>
                    <th>{t('downstream.drawer.classCol.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((item) => {
                    // FR-BILL-050：已释放/观察中且当前未被禁用的模型不再红色高亮/倒挂标签，
                    // 该行改为中性“已释放”；其它模型仍按各自价类的原始状态正常显示。
                    const modelReleased =
                      (pair.releasedModels ?? []).includes(item.model) &&
                      !(pair.blockedModels ?? []).includes(item.model);
                    const curInverted = item.status === 'inverted' && !modelReleased;
                    const wInverted = item.weightedStatus === 'inverted' && !modelReleased;
                    const hasEquivalent = item.equivalentMultiplier !== null && item.equivalentMultiplier !== undefined;
                    const hasStandard = item.standardPrice !== null && item.standardPrice !== undefined;
                    return (
                      <tr key={`${item.model}|${item.class}`} className={curInverted || wInverted ? 'is-inverted' : ''}>
                        <td>
                          <div className="mh-px-dp-model">
                            <strong>{item.model}</strong>
                            <Tag className="mh-px-tag">{classLabel(t, item.class)}</Tag>
                            {(pair.blockedModels ?? []).includes(item.model) ? (
                              <Tag className="mh-px-tag" color="warning">{t('downstream.blockedTag')}</Tag>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          {hasEquivalent ? (
                            <>
                              <div className="mh-px-dp-eq">
                                <b>{formatMultiplier(item.equivalentMultiplier, locale)}×</b>
                                <span>
                                  {formatPriceUsd(item.discountedCurrent, locale)} ÷ {formatPriceUsd(item.standardPrice, locale)}
                                </span>
                              </div>
                              <span className="mh-px-sub">
                                {item.weightedEquivalentMultiplier !== null && item.weightedEquivalentMultiplier !== undefined
                                  ? t('downstream.drawer.weightedEquivalent', { mult: formatMultiplier(item.weightedEquivalentMultiplier, locale) })
                                  : t('downstream.drawer.weightedEquivalentMissing')}
                              </span>
                            </>
                          ) : (
                            <>
                              <div className="mh-px-dp-eq">
                                <b className="mh-px-dash">{DASH}</b>
                              </div>
                              <span className="mh-px-sub">{reasonLabel(t, item.reason)}</span>
                            </>
                          )}
                        </td>
                        <td>
                          {item.status !== 'unavailable' || hasStandard ? (
                            <>
                              <div className="mh-px-dp-rate">×{item.downstreamBillingRate}</div>
                              <span className="mh-px-sub">
                                {t('downstream.drawer.perMillion', {
                                  value: `${formatPriceUsd(item.standardPrice, locale)} × ${item.downstreamBillingRate} = ${formatPriceUsd(item.downstreamRevenuePerMillion, locale)}`,
                                })}
                              </span>
                            </>
                          ) : (
                            <span className="mh-px-dash">{DASH}</span>
                          )}
                        </td>
                        <td>
                          {item.status !== 'unavailable' ? (
                            <>
                              <div className={`mh-px-dp-margin ${modelReleased ? '' : curInverted ? 'is-danger' : 'is-ok'}`}>
                                {signedMultiplierX(item.marginMultiplier, locale)}
                              </div>
                              <span className="mh-px-sub">
                                {t('downstream.drawer.perMillion', { value: signedUsd(item.marginPerMillion, locale) })}
                                {item.weightedMarginMultiplier !== null && item.weightedMarginMultiplier !== undefined
                                  ? t('downstream.drawer.weightedMargin', { margin: signedMultiplierX(item.weightedMarginMultiplier, locale) })
                                  : ''}
                              </span>
                            </>
                          ) : (
                            <span className="mh-px-dash">{DASH}</span>
                          )}
                        </td>
                        <td>
                          <div className="mh-px-dp-status">
                            {modelReleased ? (
                              <Tag className="mh-px-tag">{t('downstream.verdictTag.released')}</Tag>
                            ) : (
                              <>
                                <Tag className="mh-px-tag" color={CLASS_STATUS_COLORS[item.status] ?? 'default'}>
                                  {statusText(t, item.status)}
                                </Tag>
                                {item.weightedStatus !== 'unavailable' && item.weightedStatus !== 'below' ? (
                                  <Tag className="mh-px-tag" color={WEIGHTED_STATUS_COLORS[item.weightedStatus] ?? 'default'}>
                                    {wInverted
                                      ? t('downstream.drawer.weightedInverted')
                                      : t('downstream.drawer.weightedStatus', { status: statusText(t, item.weightedStatus) })}
                                  </Tag>
                                ) : null}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mh-px-drawer-note">{t('downstream.drawer.classesNote', { rate: capRate })}</p>
          </div>

          <div className="mh-px-drawer-section">
            <h4>{t('downstream.drawer.pnlTitle')}</h4>
            <div className="mh-px-pnl">
              <div>
                <span>{t('downstream.drawer.pnlRows')}</span>
                <b>{formatNumber(pair.trafficRows, locale)}</b>
              </div>
              <div>
                <span>{t('downstream.drawer.pnlCost')}</span>
                <b>{formatCostUsd(pair.actualCostUsd, locale)}</b>
              </div>
              <div>
                <span>{t('downstream.drawer.pnlRevenue')}</span>
                <b>{formatCostUsd(pair.downstreamRevenueUsd, locale)}</b>
              </div>
              <div>
                <span>{t('downstream.drawer.pnlMargin')}</span>
                <b className={marginNegative ? 'is-danger' : 'is-ok'}>
                  {signedUsd(pair.modeledMarginUsd, locale)}
                  {pair.modeledMarginPct !== null && pair.modeledMarginPct !== undefined ? (
                    <small> {formatPercentText(pair.modeledMarginPct)}</small>
                  ) : null}
                </b>
              </div>
            </div>
            <p className="mh-px-drawer-note">{t('downstream.drawer.pnlNote', { rate: capRate })}</p>
          </div>
        </>
      )}

      {unpriced.length > 0 ? (
        <div className="mh-px-drawer-section">
          <h4>
            {t('downstream.drawer.unpricedTitle')} <small>{t('downstream.drawer.unpricedSub')}</small>
          </h4>
          <div className="mh-px-unpriced">
            {unpriced.map((model) => (
              <Tag key={model} className="mh-px-tag">
                {model}
              </Tag>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mh-px-drawer-section">
        <h4>{t('downstream.drawer.boundaryTitle')}</h4>
        <div className="mh-px-notice">{t('downstream.drawer.boundaryNote')}</div>
      </div>

    </div>
  );
}

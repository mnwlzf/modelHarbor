import { analysisLabels, dimensionLabels, metricsLabels } from './cache-labels';
import { useCacheTranslation } from './cache-labels';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import CacheLedger from './CacheLedger';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Drawer, Flex, Segmented, Skeleton, Tooltip } from 'antd';
import {
  AimOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  FileDoneOutlined,
  ReloadOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { api } from '@/api/endpoints';
import type { CacheHour, CacheStats, CacheReport } from '@/api/types';
import { formatShortTime, formatUsd } from '@/lib/format';
import { useReportFilters } from '../cost/use-report-filters';
import { buildCostComparisonLink } from '../cost/report-range';
import { ReportError } from '../cost/report-parts';
import ReportFilterToolbar from '../pricing/ReportFilterToolbar';
import { CacheCharts, type CacheChartSpec } from './CacheCharts';
import { CacheHitTrends } from './CacheHitTrends';
import { CacheExplore } from './CacheExplore';
import { cacheHitLevels, type CacheHitMode, type CacheHitSelection } from './cache-hit-trends';
import {
  cacheFormat,
  cacheHourKey,
  cacheMetrics,
  cacheTimeline,
  cacheValue,
  sumCache,
  type CacheMetric,
  type CachePart,
} from './cache-analysis';
import './CachePage.css';

const palette = ['#ef7929', '#179b84', '#566bd2', '#925ecc', '#e2a037', '#cc556e'];
const trends: [keyof typeof analysisLabels, string, CacheMetric[], number[]][] = [
  ['hit', '%', ['rate'], [0]],
  ['profit', 'USD', ['netSavedUsd', 'cacheCostUsd'], [1, 4]],
  ['tokens', 'Token', ['cacheRead', 'input', 'cacheCreation'], [2, 0, 1]],
  ['progress', '', ['settled', 'pending', 'unknown'], [3, 4, 5]],
];
function exportHours(hours: CacheHour[], headers: string[]) {
  const csv = [
    headers,
    ...hours.map((r) => [
      cacheHourKey(r),
      r.model,
      r.siteName,
      r.accountName,
      r.tokenName,
      r.keyName,
      ...cacheMetrics.map((k) =>
        k === 'rate' || k === 'coverage' || k === 'settled'
          ? cacheValue(r, k)
          : k.endsWith('Usd')
            ? r[k]
            : cacheValue(r, k),
      ),
    ]),
  ]
    .map((line) =>
      line
        .map((v) => {
          const text = String(v ?? '');
          const safe =
            typeof v === 'string' && /^[\s]*[=+@-]/.test(text) && !/^-\d+(\.\d+)?$/.test(text)
              ? "'" + text
              : text;
          return `"${safe.replaceAll('"', '""')}"`;
        })
        .join(','),
    )
    .join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'cache-hours.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// FR-UI-018: all views use one filtered business snapshot.
export default function CachePage() {
  const [params] = useSearchParams();
  const ledger = ['View', 'Dim', 'Search', 'Detail', 'Page'].some((name) => params.has(`cache${name}`));
  return ledger ? <CacheLedger /> : <CacheAnalysis />;
}

function CacheAnalysis() {
  const { t } = useTranslation(['cache', 'common']);
  const controller = useReportFilters('cache', { includeKey: true });
  const query = { ...controller.query, includeHours: true };
  const report = useQuery({ queryKey: ['cache', 'report', query], queryFn: () => api.cache(query) });
  const hours = report.data?.hours ?? [];
  const [hitSelection, setHitSelection] = useState<CacheHitSelection>(() => Object.fromEntries(
    ([['site', 'SiteId'], ['account', 'AccountId'], ['key', 'KeyId']] as const).flatMap(([level, param]) => {
      const value = Number(controller.getExtra(param) ?? NaN);
      return Number.isInteger(value) && value > 0 ? [[level, { dim: level, value, label: '—' }]] : [];
    }),
  ) as CacheHitSelection);
  const updateSelection = (next: CacheHitSelection) => controller.setMany(Object.fromEntries(cacheHitLevels.map((level) => [
    `${level[0].toUpperCase()}${level.slice(1)}Id`,
    next[level] ? String(next[level].value) : undefined,
  ])), false);
  const apply = (parts: CachePart[]) => {
    const params: Record<string, string> = {};
    for (const { dim, value } of parts) {
      if (!value) return;
      params[dim === 'model' ? 'Model' : dim[0].toUpperCase() + dim.slice(1) + 'Id'] = String(value);
    }
    controller.setMany(params);
  };
  return (
    <div className="mh-cache-page">
      <ReportFilterToolbar
        controller={controller}
        onClearAll={controller.clearFilters}
        clearDisabled={!controller.hasFilters}
        right={
          <>
            <Button size="small" onClick={() => controller.setExtra('View', 'dims')}>
              {t('switchView.ledger')}
            </Button>
            <Link to={buildCostComparisonLink(controller.range, controller.filters)}>{t('compareCost')}</Link>
            <Button
              size="small"
              loading={report.isFetching}
              onClick={() => void report.refetch()}
              icon={<ReloadOutlined />}
            >
              {t('common:action.refresh')}
            </Button>
            <Button
              size="small"
              type="primary"
              disabled={!hours.length}
              icon={<DownloadOutlined />}
              onClick={() =>
                exportHours(hours, [
                  t('analysis.hour'),
                  ...Object.values(dimensionLabels).map((k) => t(k)),
                  ...cacheMetrics.map((k) => t(metricsLabels[k])),
                ])
              }
            >
              {t('analysis.export')}
            </Button>
          </>
        }
      />
      {report.isError && (
        <ReportError
          title={t('error.report')}
          error={report.error}
          onRetry={() => void report.refetch()}
          retrying={report.isFetching}
          triage={<Link to="/requests">{t('error.triage')}</Link>}
        />
      )}
      {report.isLoading && <Skeleton active paragraph={{ rows: 10 }} />}
      {report.data && (
        <Dashboard
          report={report.data}
          zone={controller.timeZone}
          onFilter={apply}
          selection={hitSelection}
          onSelection={(next) => {
            setHitSelection(next);
            updateSelection(next);
          }}
        />
      )}
    </div>
  );
}
function Dashboard({
  report,
  zone,
  onFilter,
  selection,
  onSelection,
}: {
  report: CacheReport;
  zone: string;
  onFilter: (parts: CachePart[]) => void;
  selection: CacheHitSelection;
  onSelection: (selection: CacheHitSelection) => void;
}) {
  const { t, i18n } = useCacheTranslation();
  const [hitFilter, setHitFilter] = useState(0);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { totals: s, hours = [] } = report;
  const [grain, setGrain] = useState<CacheHitMode>(
    report.days.length > 7 || !hours.some((r) => r.matched + r.unpriced > 0)
      ? hours.length && report.days.length <= 7
        ? 'continuous'
        : 'daily'
      : 'active',
  );
  const [detail, setDetail] = useState<{ rows: CacheHour[]; title: string; stats: CacheStats } | null>(null);
  const [limit, setLimit] = useState(25);
  const inspect = (rows: CacheHour[], title: string, stats = sumCache(rows)) => {
    setDetail({ rows, title, stats });
    setLimit(25);
  };
  const f = (k: CacheMetric, a = s) => cacheFormat(a, k, locale);
  const label = (k: CacheMetric) => t(metricsLabels[k]);
  // FR-UI-047: every bucket follows the report's business-day window.
  const axis = (() => {
    if (grain === 'daily') return report.days.map((r) => r.day);
    const active = [
      ...new Set(hours.filter((r) => grain !== 'active' || r.matched + r.unpriced > 0).map(cacheHourKey)),
    ].sort();
    if (grain === 'active' || !active.length) return active;
    return report.days
      .flatMap((d) => Array.from({ length: 24 }, (_, i) => `${d.day}T${String(i).padStart(2, '0')}`))
      .filter((k) => k >= active[0] && k <= active[active.length - 1]);
  })();
  const timeline = (() =>
    grain === 'daily'
      ? report.days.map((r) => (r.matched + r.pending + r.unknown + r.unpriced ? r : null))
      : cacheTimeline(hours, axis))();
  const charts: CacheChartSpec[] = trends.map(([id, unit, keys, colors]) => ({
    id,
    title: t(analysisLabels[id]),
    unit,
    lines: keys.map((key, i) => ({ key, label: label(key), color: palette[colors[i]] })),
    summary: Object.fromEntries(keys.map((k) => [k, f(k)])),
    points: timeline.map((a, i) => ({
      label: axis[i].slice(5).replace('T', ' ') + (grain === 'daily' ? '' : ':00'),
      gapBefore:
        grain === 'active' &&
        i > 0 &&
        Date.parse(axis[i] + ':00Z') - Date.parse(axis[i - 1] + ':00Z') > 3600000,
      values: Object.fromEntries(keys.map((k) => [k, a ? cacheValue(a, k) : null])),
      display: Object.fromEntries(keys.map((k) => [k, a ? f(k, a) : '—'])),
    })),
  }));
  const tiles = [
    ['rate', <AimOutlined />, `${label('cacheRead')} ${f('cacheRead')}`],
    ['prompt', <DatabaseOutlined />, `${label('input')} ${f('input')}`],
    ['cacheCostUsd', <WalletOutlined />, `${f('cacheReadCostUsd')} + ${f('cacheCreationCostUsd')}`],
    [
      'settled',
      <FileDoneOutlined />,
      `${label('pending')} ${f('pending')} · ${label('coverage')} ${f('coverage')}`,
    ],
  ] as const;
  const facts = (a: CacheStats) => (
    <dl className="cache-facts">
      {cacheMetrics.map((k) => (
        <div key={k}>
          <dt>{label(k)}</dt>
          <dd>
            {k.endsWith('Usd') ? formatUsd(a[k as keyof CacheStats] as string | null, locale) : f(k, a)}
          </dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      <div className="cache-meta">
        {t('updatedAt', { time: formatShortTime(report.generatedAt, locale, zone) })} · {zone}
      </div>
      {!s.matched && !s.unpriced && (
        <Alert type="info" showIcon message={s.pending ? t('empty.pending') : t('empty.all')} />
      )}
      {!!s.unreported && (
        <Alert type="warning" showIcon message={t('card.unreported', { count: s.unreported })} />
      )}
      <section className="cache-hero">
        <div className="cache-banner">
          <Tooltip title={t('card.netSavedHint')}>
            <button type="button" onClick={() => inspect(hours, label('netSavedUsd'), s)}>
              {label('netSavedUsd')} ↗
            </button>
          </Tooltip>
          <strong>
            {f('netSavedUsd')} <small>USD</small>
          </strong>
          <div>
            {label('grossSavedUsd')} <b>{f('grossSavedUsd')}</b> − {label('writePremiumUsd')}{' '}
            <b>{f('writePremiumUsd')}</b>
          </div>
          <small>
            {label('savingsRows')} {f('savingsRows')} / {f('settled')}
          </small>
        </div>
        <div className="cache-tiles">
          {tiles.map(([k, icon, note]) => (
            <button type="button" key={k} onClick={() => inspect(hours, label(k), s)}>
              <span>
                {icon} {label(k)} ↗
              </span>
              <strong>{f(k)}</strong>
              <small>{note}</small>
            </button>
          ))}
        </div>
      </section>
      {!report.hours && !!(s.matched + s.unpriced + s.pending + s.unknown) && (
        <Alert type="warning" message={t('analysis.missing')} />
      )}
      <Flex align="center" wrap gap={10} justify="space-between">
        <h2>{t('analysis.title')}</h2>
        <Segmented
          value={grain}
          onChange={setGrain}
          options={(['active', 'continuous', 'daily'] as const).map((value) => ({
            label: t(analysisLabels[value]),
            value,
            disabled: value !== 'daily' && !hours.length,
          }))}
        />
      </Flex>
      <small>{t(grain === 'active' ? 'analysis.gaps' : 'analysis.hover')}</small>
      <CacheHitTrends
        key={hitFilter}
        rows={hours}
        days={report.days.map((day) => day.day)}
        mode={grain}
        selection={selection}
        locale={locale}
        onChange={onSelection}
        onInspect={inspect}
        onFilter={(parts) => { onFilter(parts); setHitFilter((count) => count + 1); }}
      />
      <CacheCharts
        charts={charts}
        onInspect={(i) =>
          inspect(
            hours.filter((r) => cacheHourKey(r).startsWith(axis[i])),
            axis[i],
            timeline[i] ?? sumCache([]),
          )
        }
      />
      {report.hours != null && (
        <CacheExplore hours={hours} axis={axis} locale={locale} onFilter={onFilter} onInspect={inspect} />
      )}
      <section className="cache-bottom">
        <h2>{t('analysis.breakdown')}</h2>
        <div className="cache-bar">
          {(['cacheRead', 'input', 'cacheCreation'] as const).map((k) => (
            <i key={k} style={{ flexGrow: s[k] }} />
          ))}
        </div>
        {facts(s)}
        <p>{t('docHint')}</p>
        <p>{t('card.coverageHint')}</p>
        <p>{t('compose.costNote')}</p>
      </section>
      <Drawer open={!!detail} width="min(100vw, 530px)" title={detail?.title} onClose={() => setDetail(null)}>
        {detail && (
          <>
            {facts(detail.stats)}
            <h3>
              {t('analysis.detail')} · {detail.rows.length}
            </h3>
            {detail.rows.slice(0, limit).map((r, i) => (
              <details className="cache-chain" key={i}>
                <summary>
                  {cacheHourKey(r).replace('T', ' ')}:00 · {r.model} · {f('rate', r)}
                  <br />
                  {r.siteName} › {r.accountName} › {r.tokenName} · {t('dims.keys')}: {r.keyName}
                </summary>
                {facts(r)}
              </details>
            ))}
            {detail.rows.length > limit && (
              <Button onClick={() => setLimit(limit + 25)}>{t('analysis.more')}</Button>
            )}
          </>
        )}
      </Drawer>
    </>
  );
}

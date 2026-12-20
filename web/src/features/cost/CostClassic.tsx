import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, ConfigProvider, DatePicker, Drawer, Flex, Grid, Segmented, Select, Space, Tabs, Tag, Tooltip, theme } from 'antd';
import { CalendarOutlined, FilterOutlined, InfoCircleOutlined, ReloadOutlined, SettingOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { api } from '@/api/endpoints';
import { PageToolbar } from '@/app/page-toolbar';
import { formatNumber, formatShortTime } from '@/lib/format';
import BillingScheduleModal from './BillingScheduleModal';
import CostDims from './CostDims';
import CostFresh from './CostFresh';
import CostMix from './CostMix';
import CostRecords from './CostRecords';
import CostSources from './CostSources';
import CostStatement, { type LedgerState } from './CostStatement';
import CostTrend from './CostTrend';
import { CostFilterFields, CostScopePath, useCostScope } from './CostFilterFields';
import { COST_VIEWS, costViewParam, resolveCostView, type CostView } from './cost-views';
import { codeLabel } from './report-labels';
import { ReportError } from './report-parts';
import { REPORT_PRESETS, shiftDay, type RangeViolation, type ReportPreset } from './report-range';
import { useReportFilters } from './use-report-filters';

const PRESET_KEYS: Record<ReportPreset, string> = {
  today: 'common:filter.presetToday', yesterday: 'common:filter.presetYesterday',
  '7d': 'common:filter.preset7d', '30d': 'common:filter.preset30d', custom: 'common:filter.presetCustom',
};
const VIOLATION_KEYS: Record<RangeViolation, string> = {
  order: 'common:filter.violationOrder', future: 'common:filter.violationFuture',
  too_old: 'common:filter.violationTooOld', too_long: 'common:filter.violationTooLong',
};
const TAB_KEYS: Record<CostView, string> = {
  sources: 'sources.tab', trend: 'tab.trend', mix: 'tab.mix',
  fresh: 'tab.fresh', dims: 'tab.dims', records: 'tab.records',
};
const TABLE_VIEWS: readonly CostView[] = ['trend', 'dims', 'records'];
const NOTE_KEYS = [
  'notes.unknown', 'notes.coverage', 'notes.money', 'notes.probe', 'notes.states', 'notes.window',
  'notes.delay', 'notes.freshness', 'notes.quota', 'notes.source', 'notes.tiny',
] as const;

// FR-UI-016 / FR-UX-019 (DEC-024): a statement and spending explorer, not a report card grid.
export default function CostPage() {
  const { t, i18n } = useTranslation(['cost', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const queryClient = useQueryClient();
  const controller = useReportFilters('cost', { includeKey: true });
  const { range, today, timeZone } = controller;
  const tab = resolveCostView(controller.getExtra('Tab'));
  const setTab = (next: CostView) => controller.setExtra('Tab', costViewParam(next), true);
  const [drawer, setDrawer] = useState<'filters' | 'notes' | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const tabTheme = useMemo(() => ({ components: { Tabs: {
    horizontalMargin: '0', horizontalItemGutter: token.marginLG,
  } } }), [token.marginLG]);
  const reportQuery = useQuery({
    queryKey: ['consumption', 'report', controller.query],
    queryFn: () => api.consumption(controller.query),
    refetchInterval: 30_000,
  });
  const report = reportQuery.data;
  const scope = useCostScope(controller, report);
  const totals = report?.totals;
  const freshness = report?.freshness;
  const loading = reportQuery.isLoading;
  const ledgerState: LedgerState = !freshness ? 'unknown' : freshness.paused ? 'paused'
    : freshness.pendingRows > 0 || (totals?.pending ?? 0) > 0 ? 'pending' : 'normal';
  const updateLabel = reportQuery.dataUpdatedAt > 0 ? t('updatedAt', {
    time: formatShortTime(new Date(reportQuery.dataUpdatedAt).toISOString(), locale, timeZone),
  }) : null;
  const windowSummary = range.start === range.end
    ? t('scope.singleDay', { date: range.start, timeZone })
    : t('scope.window', { start: range.start, end: range.end, days: formatNumber(range.days, locale), timeZone });
  const presets = REPORT_PRESETS.map((preset) => ({ value: preset, label: t(PRESET_KEYS[preset]) }));
  const noData = totals && totals.requests === 0 && totals.matched === 0 && totals.pending === 0 &&
    totals.unknown === 0 && totals.notApplicable === 0 && totals.probe.calls === 0;
  const refreshReport = () => { void reportQuery.refetch(); };
  const refresh = async () => {
    const result = await reportQuery.refetch();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['consumption', 'records'] }),
      queryClient.invalidateQueries({ queryKey: ['billing-sync'] }),
      queryClient.invalidateQueries({ queryKey: ['account-billing-scopes'] }),
    ]);
    if (!result.error) message.success(t('common:message.refreshSuccess'));
  };

  const panels = {
    sources: <CostSources report={report} loading={loading || scope.sources.isLoading} hasError={reportQuery.isError}
      controller={controller} scope={scope.path} sites={scope.sites} onPick={scope.pick} />,
    trend: <CostTrend days={report?.days ?? []} windowCombined={totals?.combinedActualUsd ?? null}
      loading={loading} hasError={reportQuery.isError}
      onPickDay={(day) => controller.setCustomRange(day, day)} onClearFilters={controller.clearFilters}
      hasFilters={controller.hasFilters} />,
    mix: <CostMix totals={totals} loading={loading} />,
    dims: <CostDims report={report} loading={loading} hasFilters={controller.hasFilters} controller={controller} />,
    records: <CostRecords controller={controller} />,
    fresh: <CostFresh freshness={freshness} controller={controller} />,
  };

  return (
    <Flex vertical className="mh-cost-page">
      <PageToolbar>
        {updateLabel ? <span className="mh-cost-meta">{updateLabel}</span> : null}
      </PageToolbar>
      <section className="mh-cost-scope" aria-label={t('scope.label')}>
        <Flex justify="space-between" align="center" gap={12} wrap="wrap">
          <Flex align="center" gap={10} wrap="wrap" className="mh-cost-date-controls">
            {screens.xl && range.preset !== 'custom' ? (
              <Segmented<ReportPreset> aria-label={t('common:filter.preset')} value={range.preset}
                options={presets} onChange={controller.setPreset} />
            ) : (
              <Select<ReportPreset> size="small" aria-label={t('common:filter.preset')} value={range.preset}
                options={presets} onChange={controller.setPreset} />
            )}
            {range.preset === 'custom' ? (
              <DatePicker.RangePicker size="small" allowClear={false} value={[dayjs(range.start), dayjs(range.end)]}
                format="YYYY-MM-DD" disabledDate={(date) => {
                  const day = date.format('YYYY-MM-DD');
                  return day > today || day < shiftDay(today, -30);
                }}
                placeholder={[t('common:filter.fromDate'), t('common:filter.toDate')]}
                onChange={(dates) => {
                  if (dates?.[0] && dates[1]) controller.setCustomRange(dates[0].format('YYYY-MM-DD'), dates[1].format('YYYY-MM-DD'));
                }} />
            ) : null}
            <span className="mh-cost-meta">
              <CalendarOutlined /> {range.preset === 'custom' ? timeZone : windowSummary}
            </span>
            {!screens.lg && updateLabel ? <span className="mh-cost-meta">{updateLabel}</span> : null}
          </Flex>
          <Space size={6} wrap>
            <Button size="small" icon={<FilterOutlined />} type={scope.count ? 'primary' : 'default'}
              onClick={() => setDrawer('filters')}>
              {scope.count ? t('scope.active', { count: scope.count }) : t('scope.button')}
            </Button>
            <Tooltip title={t('schedule.title')}>
              <Button size="small" icon={<SettingOutlined />} aria-label={t('schedule.title')}
                onClick={() => setScheduleOpen(true)}>{screens.xxl ? t('schedule.title') : null}</Button>
            </Tooltip>
            <Tooltip title={t('actions.notes')}>
              <Button size="small" icon={<InfoCircleOutlined />} aria-label={t('actions.notes')}
                onClick={() => setDrawer('notes')}>{screens.xl ? t('actions.notes') : null}</Button>
            </Tooltip>
            <Tooltip title={t('common:action.refresh')}>
              <Button size="small" icon={<ReloadOutlined />} aria-label={t('common:action.refresh')}
                loading={reportQuery.isFetching} onClick={() => void refresh()} />
            </Tooltip>
          </Space>
        </Flex>
        {scope.count > 0 ? (
          <Flex gap={6} align="center" wrap="wrap" className="mh-cost-tags">
            <CostScopePath scope={scope} />
            {scope.tags.map(({ key, label, value, clear }) => (
              <Tooltip key={key} title={value}>
                <Tag className="mh-cost-tag" closable onClose={(event) => { event.preventDefault(); clear(); }}>
                  {t('scope.chip', { label, value })}
                </Tag>
              </Tooltip>
            ))}
            <Button size="small" type="link" onClick={controller.clearFilters}>{t('common:action.clearFilters')}</Button>
          </Flex>
        ) : null}
      </section>
      {range.violations.length ? (
        <Alert type="warning" showIcon message={t('common:filter.rangeInvalid', {
          reasons: range.violations.map((violation) => t(VIOLATION_KEYS[violation])).join(', '),
        })} action={<Button size="small" onClick={() => controller.setPreset(controller.defaultPreset)}>{t('empty.restoreWindow')}</Button>} />
      ) : reportQuery.isError ? (
        <ReportError title={t('error.report')} error={reportQuery.error} onRetry={refreshReport}
          retrying={reportQuery.isFetching} triage={<Link to="/requests">{t('error.triage')}</Link>} />
      ) : null}
      {freshness?.paused && tab !== 'fresh' ? (
        <Alert type="error" showIcon message={t('status.pausedTitle')}
          description={t('status.pausedDescription', { reasons: freshness.pauseReasons.map(codeLabel).join(', ') || t('status.pausedFallback') })}
          action={<Button size="small" onClick={() => setTab('fresh')}>{t('status.openFresh')}</Button>} />
      ) : null}
      <CostStatement totals={totals} loading={loading} compact={tab !== 'sources'}
        ledgerState={ledgerState} onCollection={() => setTab('fresh')} />
      {noData && tab === 'sources' ? (
        <Alert type="info" showIcon message={controller.hasFilters ? t('common:state.noMatchTitle') : t('empty.title')}
          description={controller.hasFilters ? t('common:state.noMatchDescription') : t('empty.description')}
          action={controller.hasFilters ? (
            <Button size="small" onClick={controller.clearFilters}>{t('common:action.clearFilters')}</Button>
          ) : <Link to="/upstream">{t('empty.openUpstream')}</Link>} />
      ) : null}
      <ConfigProvider theme={tabTheme}>
        <Tabs className={`mh-cost-views${TABLE_VIEWS.includes(tab) ? ' is-table' : ''}`}
          activeKey={tab} destroyOnHidden animated={false}
          onChange={(key) => setTab(resolveCostView(key))}
          items={COST_VIEWS.map((key) => ({ key, label: t(TAB_KEYS[key]), className: 'mh-cost-pane',
            children: TABLE_VIEWS.includes(key) ? (
              <section className="mh-dp-panel mh-cost-detail-panel">{panels[key]}</section>
            ) : panels[key],
          }))} />
      </ConfigProvider>
      {scheduleOpen ? <BillingScheduleModal onClose={() => setScheduleOpen(false)} /> : null}
      <Drawer title={t('scope.button')} open={drawer === 'filters'} width="min(420px, 100vw)"
        onClose={() => setDrawer(null)} destroyOnHidden>
        <CostFilterFields key={controller.filters.model ?? ''} controller={controller} scope={scope} />
      </Drawer>
      <Drawer title={t('notes.title')} open={drawer === 'notes'} width="min(560px, 100vw)"
        onClose={() => setDrawer(null)} destroyOnHidden>
        <p>{t('subtitle')}</p>
        <ul className="mh-cost-notes-list">{NOTE_KEYS.map((key) => <li key={key}>{t(key)}</li>)}</ul>
      </Drawer>
    </Flex>
  );
}

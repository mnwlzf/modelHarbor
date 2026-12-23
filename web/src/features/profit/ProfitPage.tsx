import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightOutlined, CalendarOutlined, CheckCircleOutlined, DatabaseOutlined, DownloadOutlined, FilterOutlined,
  InfoCircleOutlined, KeyOutlined, ReloadOutlined, SafetyCertificateOutlined, SearchOutlined,
  SlidersOutlined, TagsOutlined, TeamOutlined, WarningOutlined,
} from '@ant-design/icons';
import { Alert, App, Button, Pagination, Skeleton } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '@/api/endpoints';
import type {
  ProfitArchiveMeta, ProfitDirectory, ProfitDirectoryUser, ProfitLedgerAccount, ProfitLedgerKey, ProfitMarginReport, ProfitRules,
} from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { formatDateTime, formatNumber, todayInZone } from '@/lib/format';
import { parseDateKey } from '../cost/report-range';
import { ScopeDialog } from './ScopeDialog';
import {
  computeMarginMetrics, paginate, type EvidenceCounts, type MarginMetrics, type ModelMetrics, type PageSlice, type UserMetrics,
} from './profit-margin';
import {
  decCmp, decFixed, formatPercent, formatUsd, formatUsdDiv, percentage, type Dec,
} from './profit-decimal';
import {
  PROFIT_DIRECTORY_QUERY_KEY, PROFIT_MARGIN_QUERY_KEY, PROFIT_SETTINGS_PATH, resolveProfitRange, sameRules,
} from './profit-utils';
import './ProfitPage.css';

type Preset = 'today' | '7d' | '30d';
type ContributionTab = 'keys' | 'models' | 'users';
type ModelFilter = 'all' | 'unknown' | 'loss';
type ModelSort = 'margin' | 'rate' | 'revenue';
const KEY_PAGE_SIZE = 10;
const MODEL_PAGE_SIZE = 10;
const USER_PAGE_SIZE = 10;

function cloneRules(rules: ProfitRules): ProfitRules {
  return {
    groupIds: [...rules.groupIds],
    excludedGroupIds: [...rules.excludedGroupIds],
    excludedUsers: rules.excludedUsers.map((row) => ({ ...row })),
    keyAccounts: rules.keyAccounts.map((row) => ({ ...row })),
  };
}

function monthDay(day: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day.slice(5, 7)}/${day.slice(8, 10)}` : day;
}

function rateClass(rate: number | null): string {
  if (rate === null || rate < 40) return 'is-low';
  if (rate >= 65) return 'is-hot';
  if (rate >= 50) return 'is-good';
  return 'is-mid';
}

function isPositive(value: Dec | null): boolean {
  return value !== null && value.raw > 0n;
}

// FR-BILL-048: partial 状态说明——已存档日照常展示，实时失败或未存档的业务日单列、不计入。
function liveStatusLabel(t: TFn, status: string | undefined): string {
  switch (status) {
    case 'unconfigured': return t('state.unconfigured');
    case 'scope_required': return t('state.scopeRequired');
    case 'mapping_required': return t('state.mappingRequired');
    case 'unavailable': return t('state.unavailable');
    default: return t('state.unavailable');
  }
}

function partialDescription(t: TFn, archive: ProfitArchiveMeta | undefined): string {
  const archived = archive?.archivedDays.length ?? 0;
  const missing = archive?.missingDays.length ?? 0;
  const live = archive?.liveDays.length ?? 0;
  const status = liveStatusLabel(t, archive?.liveStatus);
  if (missing > 0 && archive?.liveStatus) return t('state.partialBoth', { archived, missing, live, status });
  if (missing > 0) return t('state.partialMissing', { archived, missing });
  return t('state.partialLive', { archived, live, status });
}

function csvDownload(filename: string, header: string[], rows: (string | number)[][]): void {
  const cell = (value: string | number) => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const csv = [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');
  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function EvidenceBar({ counts, notApplicableFirst = false }: { counts: EvidenceCounts; notApplicableFirst?: boolean }) {
  const total = counts.total || (counts.confirmed + counts.pending + counts.unmatchable + counts.otherUnknown + counts.unseeded + counts.notApplicable) || 1;
  const segments: { value: number; color: string }[] = [
    { value: counts.confirmed, color: 'var(--ml-teal)' },
    { value: counts.pending, color: 'var(--ml-amber)' },
    { value: counts.unmatchable, color: 'var(--ml-coral)' },
    { value: counts.otherUnknown + counts.unseeded, color: 'var(--ml-rose)' },
    { value: counts.notApplicable, color: 'var(--ml-line-strong)' },
  ];
  if (notApplicableFirst) segments.reverse();
  const visible = segments.filter((segment) => segment.value > 0);
  return (
    <span className="mh-ml-evbar" aria-hidden="true">
      {visible.length === 0 ? <i style={{ width: '100%', background: 'var(--ml-line-soft)' }} /> : visible.map((segment, index) => (
        <i key={index} style={{ width: `${(segment.value / total) * 100}%`, background: segment.color }} />
      ))}
    </span>
  );
}

function evidenceText(t: (key: string, options?: Record<string, unknown>) => string, counts: EvidenceCounts): string {
  const unknown = counts.pending + counts.unmatchable + counts.otherUnknown + counts.unseeded;
  if (unknown > 0) return `${t('keys.evidenceMatched', { count: String(counts.confirmed) })} · ${t('keys.evidenceUnknown', { count: String(unknown) })}`;
  if (counts.notApplicable > 0) return `${t('keys.evidenceMatched', { count: String(counts.confirmed) })} · ${t('keys.evidenceZero', { count: String(counts.notApplicable) })}`;
  if (counts.confirmed > 0) return `${t('keys.evidenceMatched', { count: String(counts.confirmed) })} · 100%`;
  return t('keys.evidenceNone');
}

function Pager({ view, onPage, locale, t }: { view: PageSlice<unknown>; onPage: (page: number) => void; locale: string; t: TFn }) {
  if (view.total === 0) return null;
  return (
    <div className="mh-ml-pager">
      <span>{t('pager.range', { from: formatNumber(view.from, locale), to: formatNumber(view.to, locale), total: formatNumber(view.total, locale) })}</span>
      <Pagination size="small" current={view.page} pageSize={view.pageSize} total={view.total} showSizeChanger={false}
        showQuickJumper={view.pages > 5} onChange={onPage} />
    </div>
  );
}

export default function ProfitPage() {
  const { t, i18n } = useTranslation(['profit', 'common']);
  const { message } = App.useApp();
  const { timeZone } = useRuntime();
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const today = todayInZone(timeZone, new Date(now));
  const { preset, start: rangeStart, end: rangeEnd } = resolveProfitRange(params, today);
  const singleDay = rangeStart === rangeEnd;
  const setPreset = (next: Preset) => {
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      if (next === 'today') updated.delete('profitPreset');
      else updated.set('profitPreset', next);
      updated.delete('profitDay');
      updated.delete('profitStart');
      updated.delete('profitEnd');
      return updated;
    }, { replace: true });
  };
  // FR-BILL-048: 选择任意业务日（含已存档的历史日期）；选到今天等同「今日」预设。
  const setDay = (value: string) => {
    const picked = parseDateKey(value);
    if (!picked || picked > today) return;
    if (picked === today) {
      setPreset('today');
      return;
    }
    setParams((previous) => {
      const updated = new URLSearchParams(previous);
      updated.set('profitDay', picked);
      updated.delete('profitPreset');
      updated.delete('profitStart');
      updated.delete('profitEnd');
      return updated;
    }, { replace: true });
  };

  const reportQuery = useQuery({
    queryKey: [...PROFIT_MARGIN_QUERY_KEY, rangeStart, rangeEnd, timeZone],
    queryFn: () => api.profitMargin({ start: rangeStart, end: rangeEnd }),
  });
  const report = reportQuery.data;
  const directoryQuery = useQuery({
    queryKey: [...PROFIT_DIRECTORY_QUERY_KEY, timeZone],
    queryFn: api.profitDirectory,
    enabled: Boolean(report && (report.status === 'ok' || report.status === 'partial' || report.status === 'scope_required' || report.status === 'mapping_required')),
    staleTime: 30_000,
    retry: false,
  });
  const directory: ProfitDirectory | undefined = directoryQuery.data;

  const [draft, setDraft] = useState<ProfitRules | null>(null);
  const serverKey = report?.scope ? JSON.stringify(report.scope) : '';
  useEffect(() => {
    if (!serverKey) return;
    setDraft(cloneRules(JSON.parse(serverKey) as ProfitRules));
  }, [serverKey]);
  const effectiveRules = draft ?? report?.scope ?? null;
  const dirty = Boolean(draft && report && !sameRules(draft, report.scope));

  const [scopeOpen, setScopeOpen] = useState(false);
  const [selectedKey, setSelectedKey] = useState('all');
  const [tab, setTab] = useState<ContributionTab>('keys');
  const [keyQuery, setKeyQuery] = useState('');
  const [modelFilter, setModelFilter] = useState<ModelFilter>('all');
  const [modelSort, setModelSort] = useState<ModelSort>('margin');

  const metrics = useMemo<MarginMetrics | null>(() => {
    if (!report || (report.status !== 'ok' && report.status !== 'partial') || !effectiveRules) return null;
    return computeMarginMetrics(report, effectiveRules);
  }, [report, effectiveRules]);

  const saveScope = useMutation({
    mutationFn: (rules: ProfitRules) => api.updateProfitScope(rules),
    onSuccess: (saved) => {
      setDraft(cloneRules(saved));
      void queryClient.invalidateQueries({ queryKey: PROFIT_MARGIN_QUERY_KEY });
      void message.success(t('scope.saved'));
    },
    onError: () => {
      void message.error(t('scope.saveError'));
    },
  });

  const userById = useMemo(() => new Map((directory?.users ?? []).map((user: ProfitDirectoryUser) => [user.id, user])), [directory]);
  const selectedMeta = selectedKey === 'all' ? null : report?.keys.find((key) => key.keyId === selectedKey) ?? null;
  useEffect(() => {
    if (selectedKey !== 'all' && report && !report.keys.some((key) => key.keyId === selectedKey)) setSelectedKey('all');
  }, [report, selectedKey]);

  const refresh = () => {
    void reportQuery.refetch();
    if (directoryQuery.data || directoryQuery.isError) void directoryQuery.refetch();
  };
  const canOpenScope = Boolean(report && (report.status === 'ok' || report.status === 'partial' || report.status === 'scope_required' || report.status === 'mapping_required'));
  const openScope = () => {
    if (canOpenScope) setScopeOpen(true);
  };

  const dateNote = singleDay
    ? `${t('toolbar.businessDay', { date: monthDay(rangeStart) })} · ${t('toolbar.businessTimeZone', { timeZone })}`
    : `${monthDay(rangeStart)}–${monthDay(rangeEnd)} · ${t('toolbar.businessTimeZone', { timeZone })}`;
  const scopeSuffix = dirty
    ? t('toolbar.scopeDraft')
    : isPositive(metrics?.excluded ?? null) ? t('toolbar.scopeExcluded') : t('toolbar.scopeSaved');

  return (
    <div className="mh-ml">
      <div className="mh-ml-toolbar">
        <div className="mh-ml-toolbar-left">
          <div className="mh-ml-seg" role="group" aria-label={t('toolbar.rangeLabel')}>
            {(['today', '7d', '30d'] as Preset[]).map((value) => (
              <button key={value} type="button" className={preset === value ? 'on' : ''} aria-pressed={preset === value} onClick={() => setPreset(value)}>
                {value === 'today' ? t('toolbar.today') : value === '7d' ? t('toolbar.week') : t('toolbar.month')}
              </button>
            ))}
          </div>
          {/* FR-BILL-048: 指定业务日单日查询；历史日期读取每日存档。 */}
          <label className={`mh-ml-daypick${preset === 'day' ? ' on' : ''}`} title={t('toolbar.pickDayTitle')}>
            <CalendarOutlined />
            <span className="mh-ml-daypick-label">{t('toolbar.pickDayLabel')}</span>
            <input type="date" value={singleDay ? rangeStart : ''} max={today}
              aria-label={t('toolbar.pickDay')} onChange={(event) => setDay(event.target.value)} />
          </label>
          <span className="mh-ml-range-note">{dateNote}</span>
        </div>
        <div className="mh-ml-toolbar-right">
          <Link className="mh-ml-btn" to={PROFIT_SETTINGS_PATH}><DatabaseOutlined />{t('toolbar.databaseSettings')}</Link>
          <button type="button" className="mh-ml-btn is-primary" onClick={openScope} disabled={!canOpenScope} title={!canOpenScope ? t('scope.configureFirst') : undefined}>
            <SlidersOutlined />{t('toolbar.scope')} <span>{scopeSuffix}</span>
          </button>
          <button type="button" className="mh-ml-icon-btn" onClick={refresh} aria-label={t('toolbar.refresh')} title={t('toolbar.refresh')}>
            <ReloadOutlined spin={reportQuery.isFetching} />
          </button>
        </div>
      </div>

      {report && report.status !== 'not_archived' && report.archive && (report.archive.mode === 'archived' || report.archive.mode === 'mixed') ? (
        <div className={`mh-ml-archive ${report.archive.mode === 'archived' ? 'is-archived' : 'is-mixed'}`} role="status">
          <CalendarOutlined />
          {report.archive.mode === 'archived' ? (
            <span>{t('archive.archivedBanner', {
              days: formatNumber(report.archive.archivedDays.length, locale),
              at: formatDateTime(report.archive.capturedAt, locale, timeZone),
            })}</span>
          ) : (
            <span>{t('archive.mixedBanner', {
              archived: formatNumber(report.archive.archivedDays.length, locale),
              live: formatNumber(report.archive.liveDays.length, locale),
              at: formatDateTime(report.archive.capturedAt, locale, timeZone),
            })}</span>
          )}
        </div>
      ) : null}

      {!report && reportQuery.isError ? (
        <Alert className="mh-ml-alert" type="error" showIcon message={t('state.loadError')} description={String((reportQuery.error as Error)?.message ?? '')}
          action={<Button size="small" onClick={refresh}>{t('state.retry')}</Button>} />
      ) : null}

      {!report && reportQuery.isPending ? (
        <div className="mh-ml-loading">
          <div className="mh-ml-summary is-skeleton"><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>
          <div className="mh-ml-card"><Skeleton active paragraph={{ rows: 5 }} /></div>
        </div>
      ) : null}

      {report && report.status === 'unconfigured' ? (
        <div className="mh-ml-state mh-ml-card">
          <span className="mh-ml-state-icon"><DatabaseOutlined /></span>
          <div><h2>{t('state.unconfigured')}</h2><p>{t('state.unconfiguredHelp')}</p></div>
          <Link className="mh-ml-btn is-primary" to={PROFIT_SETTINGS_PATH}><DatabaseOutlined />{t('state.goDatabase')}</Link>
        </div>
      ) : null}
      {report && report.status === 'scope_required' ? (
        <div className="mh-ml-state mh-ml-card">
          <span className="mh-ml-state-icon"><SlidersOutlined /></span>
          <div><h2>{t('state.scopeRequired')}</h2><p>{t('state.scopeHelp')}</p></div>
          <button type="button" className="mh-ml-btn is-primary" onClick={openScope}><SlidersOutlined />{t('state.goScope')}</button>
        </div>
      ) : null}
      {report && report.status === 'mapping_required' ? (
        <div className="mh-ml-state mh-ml-card">
          <span className="mh-ml-state-icon"><KeyOutlined /></span>
          <div><h2>{t('state.mappingRequired')}</h2><p>{t('state.mappingHelp')}</p></div>
          <button type="button" className="mh-ml-btn is-primary" onClick={openScope}><SlidersOutlined />{t('state.goScope')}</button>
        </div>
      ) : null}
      {report && report.status === 'unavailable' ? (
        <Alert className="mh-ml-alert" type="warning" showIcon message={t('state.unavailable')} description={t('state.unavailableHelp')}
          action={<Button size="small" loading={reportQuery.isFetching} onClick={refresh}>{t('state.retry')}</Button>} />
      ) : null}
      {report && report.status === 'not_archived' ? (
        <div className="mh-ml-state mh-ml-card">
          <span className="mh-ml-state-icon"><CalendarOutlined /></span>
          <div><h2>{t('state.notArchived')}</h2><p>{t('state.notArchivedHelp')}</p></div>
          <button type="button" className="mh-ml-btn is-primary" onClick={() => setPreset('today')}><CalendarOutlined />{t('state.backToday')}</button>
        </div>
      ) : null}
      {report && report.status === 'partial' ? (
        <Alert className="mh-ml-alert" type="warning" showIcon message={t('state.partial')}
          description={partialDescription(t as unknown as TFn, report.archive)} />
      ) : null}
      {reportQuery.isError && report ? (
        <Alert className="mh-ml-alert" type="warning" showIcon message={t('state.refreshError')} description={String((reportQuery.error as Error)?.message ?? '')}
          action={<Button size="small" onClick={refresh}>{t('state.retry')}</Button>} />
      ) : null}

      {report && (report.status === 'ok' || report.status === 'partial') && metrics ? (
        <>
          <SummaryBand metrics={metrics} locale={locale} t={t as unknown as TFn} />
          <ContributionTabs tab={tab} onTab={setTab} metrics={metrics} selectedKey={selectedKey} selectedName={selectedMeta?.name ?? t('tabs.allKeys')}
            onBackAll={() => setSelectedKey('all')} keyCount={metrics.keys.length} models={metrics.modelsByKey[selectedKey] ?? metrics.modelsAll}
            users={metrics.usersByKey[selectedKey] ?? metrics.usersAll} locale={locale} t={t as unknown as TFn} />
          {tab === 'keys' ? (
            <KeyLedger report={report} metrics={metrics} selectedKey={selectedKey}
              onSelect={(key) => {
                setSelectedKey(key);
                if (key !== 'all') setTab('models');
              }}
              keyQuery={keyQuery} onKeyQuery={setKeyQuery} locale={locale} t={t as unknown as TFn} />
          ) : tab === 'models' ? (
            <div className="mh-ml-workspace">
              <ModelMatrix metrics={metrics} selectedKey={selectedKey} selectedName={selectedMeta?.name ?? t('tabs.allKeys')}
                filter={modelFilter} onFilter={setModelFilter} sort={modelSort} onSort={setModelSort} locale={locale} t={t as unknown as TFn} />
              <EvidenceCard metrics={metrics} locale={locale} t={t as unknown as TFn} />
            </div>
          ) : (
            <UserContribution metrics={metrics} selectedKey={selectedKey} selectedName={selectedMeta?.name ?? t('tabs.allKeys')}
              directory={directory} userById={userById} locale={locale} t={t as unknown as TFn}
              onToggle={(row) => {
                if (!effectiveRules || row.state === 'group-out' || row.frozenOnly) return;
                const exists = effectiveRules.excludedUsers.some((item) => item.groupId === row.groupId && item.userId === row.userId);
                const excludedUsers = exists
                  ? effectiveRules.excludedUsers.filter((item) => item.groupId !== row.groupId || item.userId !== row.userId)
                  : [...effectiveRules.excludedUsers, { groupId: row.groupId, userId: row.userId }];
                setDraft({ ...cloneRules(effectiveRules), excludedUsers });
              }} />
          )}
          {dirty ? <div className="mh-ml-draftbar"><InfoCircleOutlined /><span>{t('toolbar.draftBanner')}</span>
            <button type="button" onClick={openScope}>{t('state.goScope')}</button></div> : null}
          <MethodFooter timeZone={timeZone} t={t as unknown as TFn} />
        </>
      ) : null}

      {report && effectiveRules && draft ? (
        <ScopeDialog open={scopeOpen} onClose={() => setScopeOpen(false)} draft={draft} onChange={setDraft} dirty={dirty}
          saving={saveScope.isPending} onSave={() => saveScope.mutate(draft)} onReset={() => setDraft(cloneRules(report.scope))}
          report={report} directory={directory} directoryLoading={directoryQuery.isFetching && !directory}
          directoryError={directoryQuery.isError && !directory} onRetryDirectory={() => void directoryQuery.refetch()} preview={metrics} />
      ) : null}
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TFn = (key: any, options?: any) => string;

function SummaryBand({ metrics, locale, t }: { metrics: MarginMetrics; locale: string; t: TFn }) {
  const costRatio = percentage(metrics.cost, metrics.revenue);
  const coverage = metrics.evidence.coverage;
  const width = (value: number | null) => `${Math.max(0, Math.min(100, value ?? 0))}%`;
  const unknown = metrics.evidence.unknown;
  const pending = metrics.evidence.request.pending;
  const costColor = metrics.margin !== null && metrics.margin.raw < 0n ? ' is-neg' : '';
  return (
    <section className="mh-ml-summary" aria-label={t('summary.label')}>
      <div className="mh-ml-sm main">
        <div className="mh-ml-sm-label"><i style={{ background: 'var(--ml-blue)' }} />{t('summary.marginLabel')}</div>
        <div className={`mh-ml-sm-value${costColor}`}>{formatUsd(metrics.margin, 4)}<small>{t('summary.marginHint')}</small></div>
      </div>
      <div className="mh-ml-sm">
        <div className="mh-ml-sm-label"><i style={{ background: 'var(--ml-teal)' }} />{t('summary.revenueLabel')}</div>
        <div className="mh-ml-sm-value is-blue">{formatUsd(metrics.revenue, 4)}<small>{t('summary.revenueHint', { count: formatNumber(metrics.requests, locale) })}</small></div>
        {metrics.unmappedKey ? <div className="mh-ml-sm-note"><WarningOutlined />{t('summary.unmappedPartial')}</div> : null}
      </div>
      <div className="mh-ml-sm">
        <div className="mh-ml-sm-label"><i style={{ background: 'var(--ml-coral)' }} />{t('summary.costLabel')}</div>
        <div className="mh-ml-sm-value is-coral">{formatUsd(metrics.cost, 4)}<small>{t('summary.costHint', { count: formatNumber(metrics.evidence.confirmed, locale) })}</small></div>
        <div className="mh-ml-sbar"><i style={{ width: width(costRatio), background: 'linear-gradient(90deg,#ff9d7d,#ff6b4a)' }} /></div>
      </div>
      <div className="mh-ml-sm">
        <div className="mh-ml-sm-label"><i style={{ background: 'var(--ml-teal)' }} />{t('summary.coverageLabel')}</div>
        <div className="mh-ml-sm-value is-ink">{formatPercent(coverage, 2)}<small>{coverage === null ? t('summary.coverageEmpty') : unknown > 0 ? t('summary.coveragePartial') : t('summary.coverageComplete')}</small></div>
        <div className="mh-ml-sbar">
          <i style={{ width: width(metrics.evidence.billable > 0 ? (metrics.evidence.confirmed / metrics.evidence.billable) * 100 : null), background: 'var(--ml-teal)' }} />
          <i style={{ width: width(metrics.evidence.billable > 0 ? (unknown / metrics.evidence.billable) * 100 : null), background: 'var(--ml-amber)' }} />
        </div>
        {unknown > 0 ? (
          <div className="mh-ml-banner"><WarningOutlined /><span>{t('summary.unknownBanner', { unknown: formatNumber(unknown, locale), pending: formatNumber(pending, locale), other: formatNumber(unknown - pending, locale) })}</span></div>
        ) : <div className="mh-ml-banner is-ok"><CheckCircleOutlined /><span>{t('summary.completeBanner', { count: formatNumber(metrics.evidence.confirmed, locale) })}</span></div>}
      </div>
    </section>
  );
}

function accountSummary(key: ProfitLedgerKey, t: TFn): string {
  if (key.accounts.length === 0) return t('keys.accountUnmapped');
  const first = key.accounts[0];
  const label = `${t('keys.accountPrefix', { id: first.accountId })}${first.accountName ? ` · ${first.accountName}` : ''}`;
  return key.accounts.length > 1 ? `${label} ${t('keys.accountMore', { count: key.accounts.length - 1 })}` : label;
}

function KeyLedger({ report, metrics, selectedKey, onSelect, keyQuery, onKeyQuery, locale, t }: {
  report: ProfitMarginReport; metrics: MarginMetrics; selectedKey: string; onSelect: (key: string) => void;
  keyQuery: string; onKeyQuery: (value: string) => void; locale: string; t: TFn;
}) {
  const query = keyQuery.trim().toLowerCase();
  const rows = metrics.keys.filter((item) => {
    if (!query) return true;
    const search = [item.key.name, item.key.keyId, ...item.key.accounts.flatMap((account: ProfitLedgerAccount) => [account.accountId, account.accountName, account.platform, account.status])].join(' ').toLowerCase();
    return search.includes(query);
  });
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [keyQuery]);
  const view = paginate(rows, page, KEY_PAGE_SIZE);
  const current = selectedKey === 'all' ? null : metrics.keys.find((item) => item.key.keyId === selectedKey);
  return (
    <section className="mh-ml-card mh-ml-keys" aria-label={t('keys.title')}>
      <div className="mh-ml-card-head mh-ml-keys-head">
        <div>
          <div className="mh-ml-card-title"><span className="mh-ml-title-ic"><KeyOutlined /></span>{t('keys.title')}</div>
          <div className="mh-ml-card-sub">{t('keys.subtitle')}</div>
        </div>
        <div className="mh-ml-key-tools">
          <label className="mh-ml-key-search"><SearchOutlined />
            <input type="search" value={keyQuery} onChange={(event) => onKeyQuery(event.target.value)} placeholder={t('keys.searchPlaceholder')} aria-label={t('keys.searchLabel')} />
          </label>
          <span className="mh-ml-key-count">{t('keys.count', { count: metrics.keys.length })}</span>
          <button type="button" className={`mh-ml-allkey ${selectedKey === 'all' ? 'on' : ''}`} aria-pressed={selectedKey === 'all'} onClick={() => onSelect('all')}>{t('keys.all')}</button>
        </div>
      </div>
      <div className="mh-ml-key-scroll">
        <div className="mh-ml-key-table" role="table" aria-label={t('keys.tableLabel')}>
          <div className="mh-ml-keyhead" role="row">
            <span>{t('keys.colKey')}</span><span>{t('keys.colRevenue')}</span><span>{t('keys.colCost')}</span><span>{t('keys.colMargin')}</span><span>{t('keys.colRate')}</span><span>{t('keys.colEvidence')}</span>
          </div>
          {view.items.map((item) => {
            const active = selectedKey === item.key.keyId;
            const neg = item.margin !== null && item.margin.raw < 0n;
            return (
              <button type="button" role="row" key={item.key.keyId} className={`mh-ml-keyrow ${active ? 'on' : ''}`} aria-pressed={active}
                title={t('keys.rowTitle', { name: item.key.name })} onClick={() => onSelect(item.key.keyId)}>
                <span className="mh-ml-key-id">
                  <span className="mh-ml-key-ico"><KeyOutlined /></span>
                  <span className="mh-ml-key-info">
                    <span className="mh-ml-key-title"><b>{item.key.name}</b>{!item.key.enabled ? <em>{t('keys.disabled')}</em> : null}</span>
                    <span className="mh-ml-key-acct">{accountSummary(item.key, t)}</span>
                    <span className="mh-ml-key-meta">{t('keys.meta', { requests: formatNumber(item.requests, locale), users: formatNumber(item.users, locale), groups: formatNumber(item.groups, locale) })}</span>
                    <span className="mh-ml-key-mini"><i style={{ width: `${Math.max(0, Math.min(100, percentage(item.cost, item.revenue) ?? 0))}%`, background: 'var(--ml-coral)' }} /><i style={{ background: active ? 'var(--ml-blue)' : 'var(--ml-violet)' }} /></span>
                  </span>
                </span>
                <span className="mh-ml-kv">{formatUsd(item.revenue, 4)}</span>
                <span className="mh-ml-kv is-cost">{formatUsd(item.cost, 4)}</span>
                <span className={`mh-ml-kv is-margin${neg ? ' is-neg' : ''}`}>{formatUsd(item.margin, 4)}</span>
                <span><span className={`mh-ml-rate ${rateClass(item.rate)}`}>{formatPercent(item.rate, 2)}</span></span>
                <span className="mh-ml-key-evi">
                  <span className={`mh-ml-evi-text ${item.evidence.unknown > 0 ? 'is-warn' : item.evidence.confirmed > 0 ? 'is-ok' : ''}`}>{evidenceText(t, item.evidence)}</span>
                  <EvidenceBar counts={item.evidence} notApplicableFirst />
                </span>
              </button>
            );
          })}
          {rows.length === 0 && metrics.keys.length > 0 ? (
            <div className="mh-ml-key-empty">{t('keys.empty', { query: keyQuery })}<button type="button" onClick={() => onKeyQuery('')}>{t('keys.clearSearch')}</button></div>
          ) : null}
          {metrics.keys.length === 0 ? <div className="mh-ml-key-empty">{t('keys.noKeys')}</div> : null}
        </div>
      </div>
      <Pager view={view} onPage={setPage} locale={locale} t={t} />
      <div className="mh-ml-keys-foot">
        <span><b>{t('keys.currentView')}</b> {current ? current.key.name : t('keys.all')}{current ? ` · ${t('keys.currentViewHint')}` : ''}</span>
        <span>{t('keys.footHint')}</span>
      </div>
      {metrics.unmappedKey ? <div className="mh-ml-keys-warn"><WarningOutlined />{t('keys.unmappedWarning', { count: metrics.keys.filter((item) => !item.mapped).length })}</div> : null}
      <div className="mh-ml-keys-reconcile">{t('keys.poolNote', { direct: formatUsd(metrics.requestCost, 4), probe: formatUsd(metrics.probeCost, 4), total: formatUsd(metrics.cost, 4) })}</div>
    </section>
  );
}

function ContributionTabs({ tab, onTab, metrics, selectedKey, selectedName, onBackAll, keyCount, models, users, locale, t }: {
  tab: ContributionTab; onTab: (tab: ContributionTab) => void; metrics: MarginMetrics; selectedKey: string;
  selectedName: string; onBackAll: () => void; keyCount: number; models: ModelMetrics[]; users: UserMetrics[]; locale: string; t: TFn;
}) {
  return (
    <div className="mh-ml-viewtabs">
      <div className="mh-ml-vtabs" role="tablist" aria-label={t('tabs.label')}>
        <button type="button" role="tab" aria-selected={tab === 'keys'} className={tab === 'keys' ? 'on' : ''} onClick={() => onTab('keys')}>
          <KeyOutlined />{t('tabs.keys')}<span className="mh-ml-vt-count">{formatNumber(keyCount, locale)}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'models'} className={tab === 'models' ? 'on' : ''} onClick={() => onTab('models')}>
          <TagsOutlined />{t('tabs.models')}<span className="mh-ml-vt-count">{formatNumber(models.length, locale)}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'users'} className={tab === 'users' ? 'on' : ''} onClick={() => onTab('users')}>
          <TeamOutlined />{t('tabs.users')}<span className="mh-ml-vt-count">{formatNumber(users.length, locale)}</span>
        </button>
      </div>
      <div className="mh-ml-vtabs-right">
        <span className="mh-ml-vscope"><FilterOutlined />{t('tabs.keyView')} <b>{selectedKey === 'all' ? t('tabs.allKeys') : selectedName}</b>
          {selectedKey !== 'all' ? <button type="button" onClick={onBackAll}>{t('tabs.backAll')}</button> : null}
        </span>
        <span className="mh-ml-vscope-known">{t('tabs.totalLabel')} {formatUsd(metrics.margin, 4)}</span>
      </div>
    </div>
  );
}

function compareModels(a: ModelMetrics, b: ModelMetrics, sort: ModelSort): number {
  if (sort === 'rate') {
    const left = a.rate ?? Number.NEGATIVE_INFINITY;
    const right = b.rate ?? Number.NEGATIVE_INFINITY;
    return right === left ? 0 : right > left ? 1 : -1;
  }
  const pick = (model: ModelMetrics) => sort === 'revenue' ? model.revenue : model.margin;
  const left = pick(a);
  const right = pick(b);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return decCmp(right, left);
}

function ModelMatrix({ metrics, selectedKey, selectedName, filter, onFilter, sort, onSort, locale, t }: {
  metrics: MarginMetrics; selectedKey: string; selectedName: string;
  filter: ModelFilter; onFilter: (value: ModelFilter) => void; sort: ModelSort; onSort: (value: ModelSort) => void; locale: string; t: TFn;
}) {
  const base = selectedKey === 'all' ? metrics.modelsAll : metrics.modelsByKey[selectedKey] ?? [];
  const counts = {
    all: base.length,
    unknown: base.filter((model) => model.evidence.unknown > 0).length,
    loss: base.filter((model) => model.margin !== null && model.margin.raw < 0n).length,
  };
  const rows = base.filter((model) => filter === 'unknown' ? model.evidence.unknown > 0 : filter === 'loss' ? model.margin !== null && model.margin.raw < 0n : true)
    .sort((a, b) => compareModels(a, b, sort) || a.id.localeCompare(b.id));
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [selectedKey, filter, sort]);
  const view = paginate(rows, page, MODEL_PAGE_SIZE);
  const exportCsv = () => {
    csvDownload('margin-lens-model-matrix.csv', [
      t('models.csvModel'), t('models.csvRevenue'), t('models.csvCost'), t('models.csvMargin'), t('models.csvRate'),
      t('models.csvConfirmed'), t('models.csvUnknown'), t('models.csvZero'), t('models.csvRequests'),
    ], rows.map((model) => [
      model.model, decFixed(model.revenue, 10), decFixed(model.cost, 10), decFixed(model.margin, 10), model.rate === null ? '' : model.rate.toFixed(2),
      model.evidence.confirmed, model.evidence.unknown, model.evidence.notApplicable, model.requests,
    ]));
  };
  return (
    <section className="mh-ml-card mh-ml-matrix-card">
      <div className="mh-ml-card-head">
        <div>
          <div className="mh-ml-card-title"><span className="mh-ml-title-ic"><TagsOutlined /></span>{t('models.title')}</div>
          <div className="mh-ml-card-sub">{t('models.subtitle', { view: selectedKey === 'all' ? t('tabs.allKeys') : selectedName })}</div>
        </div>
        <div className="mh-ml-model-tools">
          <div className="mh-ml-filter-pills" role="group" aria-label={t('models.filterLabel')}>
            {(['all', 'unknown', 'loss'] as ModelFilter[]).map((value) => (
              <button key={value} type="button" className={filter === value ? 'on' : ''} aria-pressed={filter === value} onClick={() => onFilter(value)}>
                {value === 'all' ? t('models.filterAll') : value === 'unknown' ? t('models.filterUnknown') : t('models.filterLoss')} <b>{counts[value]}</b>
              </button>
            ))}
          </div>
          <label className="mh-ml-sort">
            <select aria-label={t('models.sortLabel')} value={sort} onChange={(event) => onSort(event.target.value as ModelSort)}>
              <option value="margin">{t('models.sortMargin')}</option>
              <option value="rate">{t('models.sortRate')}</option>
              <option value="revenue">{t('models.sortRevenue')}</option>
            </select>
          </label>
          <button type="button" className="mh-ml-export" onClick={exportCsv}><DownloadOutlined />{t('models.export')}</button>
        </div>
      </div>
      <div className="mh-ml-matrix" role="table" aria-label={t('models.title')}>
        <div className="mh-ml-mrow head" role="row">
          <span>{t('models.colModel')}</span><span className="v">{t('models.colRevenue')}</span><span className="v">{t('models.colCost')}</span>
          <span className="v">{t('models.colMargin')}</span><span>{t('models.colRate')}</span><span>{t('models.colEvidence')}</span>
        </div>
        {view.items.map((model, index) => {
          const neg = model.margin !== null && model.margin.raw < 0n;
          const tone = (view.from - 1 + index) % 4;
          return (
            <div className="mh-ml-mrow" role="row" key={model.id}>
              <span className="mh-ml-mname"><i className={`mh-ml-mdot tone-${tone}`} /><span><b>{model.model}</b><small>{t('models.requests', { count: formatNumber(model.requests, locale) })}</small></span></span>
              <span className="mh-ml-mv">{formatUsd(model.revenue, 4)}</span>
              <span className="mh-ml-mv is-cost">{formatUsd(model.cost, 4)}</span>
              <span className={`mh-ml-mv is-margin${neg ? ' is-neg' : ''}`}>{formatUsd(model.margin, 4)}</span>
              <span><span className={`mh-ml-rate ${rateClass(model.rate)}`}>{formatPercent(model.rate, 2)}</span></span>
              <span className="mh-ml-mevi"><span className={`mh-ml-evi-text ${model.evidence.unknown > 0 ? 'is-warn' : model.evidence.confirmed > 0 ? 'is-ok' : ''}`}>{evidenceText(t, model.evidence)}</span><EvidenceBar counts={model.evidence} /></span>
            </div>
          );
        })}
        {rows.length === 0 ? <div className="mh-ml-matrix-empty">{t('models.empty')}</div> : null}
      </div>
      <Pager view={view} onPage={setPage} locale={locale} t={t} />
      <div className="mh-ml-legend">
        <span><i style={{ background: 'var(--ml-teal)' }} />{t('models.legendConfirmed')}</span>
        <span><i style={{ background: 'var(--ml-amber)' }} />{t('models.legendPending')}</span>
        <span><i style={{ background: 'var(--ml-coral)' }} />{t('models.legendUnmatchable')}</span>
        <span><i style={{ background: 'var(--ml-rose)' }} />{t('models.legendOther')}</span>
        <span><i style={{ background: 'var(--ml-line-strong)' }} />{t('models.legendNotApplicable')}</span>
      </div>
      <div className="mh-ml-matrix-foot">
        <span>{t('models.footProbe', { amount: formatUsd(metrics.probeCost, 4) })}</span>
      </div>
    </section>
  );
}

function EvidenceCard({ metrics, locale, t }: { metrics: MarginMetrics; locale: string; t: TFn }) {
  const { evidence } = metrics;
  const coverage = evidence.coverage ?? 0;
  const padding = Math.max(0, Math.min(100, coverage));
  const totalCost = metrics.cost;
  const share = (site: Dec) => percentage(site, totalCost) ?? 0;
  const palette = ['var(--ml-blue)', 'var(--ml-violet)', 'var(--ml-teal)', 'var(--ml-coral)', 'var(--ml-amber)', 'var(--ml-sky)'];
  const pending = evidence.request.pending;
  const unmatchable = evidence.request.unmatchable;
  const other = evidence.request.otherUnknown + evidence.request.unseeded;
  return (
    <section className="mh-ml-card mh-ml-evidence">
      <div className="mh-ml-card-head">
        <div>
          <div className="mh-ml-card-title"><span className="mh-ml-title-ic is-teal"><SafetyCertificateOutlined /></span>{t('evidence.title')}</div>
          <div className="mh-ml-card-sub">{t('evidence.subtitle')}</div>
        </div>
        <span className={`mh-ml-ev-badge ${evidence.unknown > 0 ? 'is-warn' : 'is-ok'}`}>{evidence.unknown > 0 ? t('evidence.badgePending') : t('evidence.badgeComplete')}</span>
      </div>
      <div className="mh-ml-ev-body">
        <div className="mh-ml-ring-row">
          <div className="mh-ml-ring" style={{ background: `conic-gradient(var(--ml-teal) ${padding}%, var(--ml-line-soft) 0)` }}>
            <div><b>{formatPercent(evidence.coverage, 2)}</b><small>{t('evidence.ringLabel')}</small></div>
          </div>
          <div className="mh-ml-ring-copy">
            <h4>{evidence.unknown > 0 ? t('evidence.headlineOpen', { confirmed: formatNumber(evidence.confirmed, locale) }) : t('evidence.headlineComplete', { confirmed: formatNumber(evidence.confirmed, locale) })}</h4>
            <p>{t('evidence.body', { confirmed: formatNumber(evidence.confirmed, locale), unknown: formatNumber(evidence.unknown, locale) })}</p>
          </div>
        </div>
        <div className="mh-ml-ev-counts">
          <div className="is-teal"><b>{formatNumber(evidence.confirmed, locale)}</b><span>{t('evidence.confirmed')}</span></div>
          <div className="is-amber"><b>{formatNumber(evidence.unknown, locale)}</b><span>{t('evidence.unknown')}</span></div>
          <div><b>{formatNumber(evidence.explicitZero, locale)}</b><span>{t('evidence.explicitZero')}</span></div>
        </div>
        <div className="mh-ml-ev-flowhead"><span>{t('evidence.flowTitle', { total: formatUsd(totalCost, 4) })}</span><small>{t('evidence.flowSub')}</small></div>
        <div className="mh-ml-pool">
          {metrics.sites.length === 0 ? <i style={{ width: '100%', background: 'var(--ml-line-soft)' }} /> : metrics.sites.map((site, index) => (
            <i key={site.siteId} style={{ width: `${share(site.cost)}%`, background: palette[index % palette.length] }} />
          ))}
        </div>
        <div className="mh-ml-pool-rows">
          {metrics.sites.length === 0 ? <div className="mh-ml-pool-empty">{t('evidence.emptySites')}</div> : metrics.sites.map((site, index) => (
            <div className="mh-ml-prow" key={site.siteId}>
              <i style={{ background: palette[index % palette.length] }} />
              <span className="mh-ml-prow-name">{site.siteName || t('evidence.unknownSite', { id: site.siteId })}</span>
              <span className="mh-ml-prow-count">{t('evidence.siteCount', { count: formatNumber(site.count, locale) })}</span>
              <span className="mh-ml-prow-amount">{formatUsd(site.cost, 4)}</span>
              <span className="mh-ml-prow-pct">{formatPercent(share(site.cost), 1)}</span>
            </div>
          ))}
        </div>
        {evidence.unknown > 0 ? (
          <div className="mh-ml-ev-unknown"><WarningOutlined /><span>{t('evidence.unknownNote', {
            pending: formatNumber(pending, locale), unmatchable: formatNumber(unmatchable, locale),
            other: formatNumber(other, locale), probe: formatNumber(evidence.probeUnpriced, locale),
          })}</span></div>
        ) : null}
      </div>
    </section>
  );
}

function UserContribution({ metrics, selectedKey, selectedName, directory, userById, locale, t, onToggle }: {
  metrics: MarginMetrics; selectedKey: string; selectedName: string;
  directory: ProfitDirectory | undefined; userById: Map<string, ProfitDirectoryUser>; locale: string; t: TFn;
  onToggle: (row: UserMetrics) => void;
}) {
  const base = selectedKey === 'all' ? metrics.usersAll : metrics.usersByKey[selectedKey] ?? [];
  const people = [...base].sort((a, b) => {
    if (a.amount === null && b.amount === null) return a.userId.localeCompare(b.userId);
    if (a.amount === null) return 1;
    if (b.amount === null) return -1;
    const diff = decCmp(b.amount, a.amount);
    return diff !== 0 ? diff : a.userId.localeCompare(b.userId);
  });
  const selectedKeyMetric = selectedKey === 'all' ? null : metrics.keys.find((item) => item.key.keyId === selectedKey) ?? null;
  const lens = selectedKeyMetric ? {
    revenue: selectedKeyMetric.revenue, excluded: selectedKeyMetric.excluded, margin: selectedKeyMetric.margin,
    cost: selectedKeyMetric.cost, groupExcluded: selectedKeyMetric.excludedByGroup,
    userCount: people.filter((row) => row.state === 'user-out').length,
  } : {
    revenue: metrics.revenue, excluded: metrics.excluded, margin: metrics.margin, cost: metrics.cost,
    groupExcluded: metrics.excludedByGroup, userCount: people.filter((row) => row.state === 'user-out').length,
  };
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [selectedKey]);
  const view = paginate(people, page, USER_PAGE_SIZE);
  const exportCsv = () => {
    csvDownload('margin-lens-user-contribution.csv', [
      t('users.csvUser'), t('users.csvUserId'), t('users.csvGroup'), t('users.csvGroupId'), t('users.csvModels'),
      t('users.csvRequests'), t('users.csvRevenue'), t('users.csvAvg'), t('users.csvState'),
    ], people.map((row) => [
      userById.get(row.userId)?.display ?? `#${row.userId}`, row.userId, row.groupName, row.groupId, row.models, row.requests,
      decFixed(row.amount, 10), row.amount && row.requests > 0 ? formatUsdDiv(row.amount, row.requests, 6).replace(/[$,]/g, '') : '',
      row.state === 'in' ? t('users.stateIn') : row.state === 'user-out' ? t('users.stateUserOut') : t('users.stateGroupOut'),
    ]));
  };
  return (
    <section className="mh-ml-card mh-ml-people">
      <div className="mh-ml-card-head">
        <div>
          <div className="mh-ml-card-title"><span className="mh-ml-title-ic"><TeamOutlined /></span>{t('users.title')}</div>
          <div className="mh-ml-card-sub">{t('users.subtitle', { view: selectedKey === 'all' ? t('tabs.allKeys') : selectedName, count: formatNumber(people.length, locale) })}</div>
        </div>
        <span className="mh-ml-live-badge">{t('users.badge')}</span>
      </div>
      <div className="mh-ml-people-body">
        <div className="mh-ml-whatif">
          <div className="mh-ml-wi"><span>{t('users.included')}</span><b>{formatUsd(lens.revenue, 4)}</b></div>
          <span className="mh-ml-wi-arrow"><ArrowRightOutlined /></span>
          <div className="mh-ml-wi"><span>{t('users.excluded')}</span><b>{formatUsd(lens.excluded, 4)}</b><small>{t('users.excludedRuleMeta', { count: lens.userCount, group: formatUsd(lens.groupExcluded, 4) })}</small></div>
          <span className="mh-ml-wi-arrow"><ArrowRightOutlined /></span>
          <div className="mh-ml-wi is-excluded"><span>{t('users.margin')}</span><b>{formatUsd(lens.margin, 4)}</b></div>
          <div className="mh-ml-wi-tip">{isPositive(lens.excluded) ? t('users.tipExcluded', { cost: formatUsd(lens.cost, 4) }) : t('users.tipDefault')}</div>
        </div>
        {!directory && people.length > 0 ? <div className="mh-ml-people-note"><InfoCircleOutlined />{t('users.directoryFallback')}</div> : null}
        <div className="mh-ml-utable-wrap">
          <table className="mh-ml-utable">
            <thead><tr>
              <th>{t('users.colUser')}</th><th>{t('users.colGroup')}</th><th className="r">{t('users.colModels')}</th><th className="r">{t('users.colRequests')}</th>
              <th className="r">{t('users.colRevenue')}</th><th className="r">{t('users.colAvg')}</th><th className="r">{t('users.colState')}</th><th className="r">{t('users.colAction')}</th>
            </tr></thead>
            <tbody>
              {view.items.map((row) => {
                const out = row.state !== 'in';
                const display = userById.get(row.userId)?.display ?? t('users.labelFallback', { id: row.userId });
                return (
                  <tr key={`${row.groupId}:${row.userId}`} className={out ? 'out' : ''}>
                    <td><span className="mh-ml-uav">{row.userId.slice(-2)}</span><span className="mh-ml-u-name">{display}</span><small className="mh-ml-u-id">#{row.userId}</small></td>
                    <td><span className="mh-ml-ugroup"><i />{row.groupName || t('users.groupFallback', { id: row.groupId })} <em>#{row.groupId}</em></span></td>
                    <td className="r"><span className="mh-ml-u-num">{row.models}</span><small className="mh-ml-u-sub">{t('users.modelsUnit')}</small></td>
                    <td className="r"><span className="mh-ml-u-num">{formatNumber(row.requests, locale)}</span></td>
                    <td className="r"><span className="mh-ml-u-num is-rev" title={row.amount === null ? undefined : formatUsd(row.amount, 10, false)}>{formatUsd(row.amount, 4)}</span></td>
                    <td className="r"><span className="mh-ml-u-num">{formatUsdDiv(row.amount, row.requests, 6)}</span></td>
                    <td className="r">{out ? <span className="mh-ml-state-pill is-off">{row.state === 'group-out' ? t('users.stateGroupOut') : t('users.stateUserOut')}</span> : <span className="mh-ml-state-pill">{t('users.stateIn')}</span>}</td>
                    <td className="r">
                      {row.state === 'group-out' ? <span className="mh-ml-act is-locked" title={t('users.groupOutHint')}>—</span> : row.frozenOnly ? (
                        <span className="mh-ml-act is-locked" title={t('users.frozenHint')}>—</span>
                      ) : (
                        <button type="button" className={`mh-ml-act ${out ? 'is-restore' : 'is-exclude'}`} aria-label={out ? t('users.restoreLabel', { user: display }) : t('users.excludeLabel', { user: display })} onClick={() => onToggle(row)}>
                          {out ? t('users.actionRestore') : t('users.actionExclude')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {people.length === 0 ? <tr><td colSpan={8} className="mh-ml-utable-empty">{t('users.empty')}</td></tr> : null}
            </tbody>
          </table>
        </div>
        <Pager view={view} onPage={setPage} locale={locale} t={t} />
        <div className="mh-ml-people-foot">
          <span>{t('users.foot', { revenue: formatUsd(lens.revenue, 4), excluded: formatUsd(lens.excluded, 4), cost: formatUsd(lens.cost, 4) })}</span>
          <button type="button" className="mh-ml-btn" onClick={exportCsv}><DownloadOutlined />{t('users.export')}</button>
        </div>
      </div>
    </section>
  );
}

function MethodFooter({ timeZone, t }: { timeZone: string; t: TFn }) {
  return (
    <footer className="mh-ml-method">
      <div><strong>{t('method.revenueTitle')}</strong><span>{t('method.revenueBody')}</span></div>
      <div><strong>{t('method.costTitle')}</strong><span>{t('method.costBody')}</span></div>
      <div><strong>{t('method.scopeTitle')}</strong><span>{t('method.scopeBody', { timeZone })}</span></div>
    </footer>
  );
}

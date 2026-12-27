import { useMemo } from 'react';
import { Alert, Button, Skeleton, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import type { KeySources, ProbeFlowLedger, ProbeSettings } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { errorText } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import {
  simulateProbeQueues,
  type ProbeBudgetProjection,
  type ProbeSiteProjection,
  type ProbeThroughputProjection,
} from './probe-simulation';
import './ProbeSimulationPanel.css';

// FR-UI-043: live what-if panel on the probe-strategy settings tab. It reads the
// same cached probe ledger + key-sources as the canvas, overlays the current form
// draft and renders only pure, explainable projections. No writes happen here.

export interface ProbeSimulationPanelProps {
  ledger: ProbeFlowLedger | undefined;
  keySources: KeySources | null | undefined;
  draft: ProbeSettings;
  dirty: boolean;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}

function clampPct(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

function meterTone(used: number, limit: number): 'full' | 'near' | 'open' {
  if (limit > 0 && used >= limit) return 'full';
  if (limit > 0 && used / limit >= 0.8) return 'near';
  return 'open';
}

function budgetBlocked(budget: ProbeBudgetProjection): number {
  return budget.blockedAccount + budget.blockedReserved + budget.blockedRate;
}

export function ProbeSimulationPanel({
  ledger,
  keySources,
  draft,
  dirty,
  loading,
  error,
  onRetry,
}: ProbeSimulationPanelProps) {
  const { t, i18n } = useTranslation('settings');
  const { timeZone } = useRuntime();
  const rawLocale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN';
  const locale = rawLocale === 'en-US' ? 'en-US' : 'zh-CN';
  const simulation = useMemo(() => {
    if (!ledger || !keySources) return null;
    return simulateProbeQueues({ ledger, keySources, draft });
  }, [ledger, keySources, draft]);

  const nf1 = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 0 }), [locale]);
  const nf0 = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }), [locale]);

  const count = (value: number): string => nf0.format(Math.max(0, Number.isFinite(value) ? value : 0));
  const rate = (value: number): string => nf1.format(Number.isFinite(value) && value > 0 ? value : 0);
  const duration = (minutes: number): string => {
    if (!Number.isFinite(minutes) || minutes <= 0) return t('probe.simulation.units.dash');
    if (minutes < 1) return t('probe.simulation.units.lessThanMinute');
    return `${nf0.format(Math.ceil(minutes))} ${t('probe.simulation.units.minutes')}`;
  };

  const header = (
    <header className="mh-probe-sim-head">
      <div className="mh-probe-sim-head-main">
        <h2 className="mh-probe-sim-title">{t('probe.simulation.title')}</h2>
        <p className="mh-probe-sim-sub">{t('probe.simulation.subtitle')}</p>
      </div>
      <Tag color={dirty ? 'gold' : 'green'} className="mh-probe-sim-badge">
        {dirty ? t('probe.simulation.draftBadge') : t('probe.simulation.savedBadge')}
      </Tag>
    </header>
  );

  if (loading) {
    return (
      <aside className="mh-probe-sim mh-probe-sim-state" aria-label={t('probe.simulation.title')} aria-busy="true">
        {header}
        <Skeleton active paragraph={{ rows: 8 }} title={false} />
        <p role="status" className="mh-probe-sim-loading">{t('probe.simulation.loading')}</p>
      </aside>
    );
  }

  if (!ledger || !keySources || !simulation) {
    return (
      <aside className="mh-probe-sim mh-probe-sim-state" aria-label={t('probe.simulation.title')}>
        {header}
        <Alert
          type="warning"
          showIcon
          message={t('probe.simulation.errorTitle')}
          description={error ? errorText(error) : t('probe.simulation.missing')}
          action={
            <Button size="small" onClick={onRetry}>
              {t('probe.simulation.retry')}
            </Button>
          }
        />
      </aside>
    );
  }

  const { first, active } = simulation;
  const firstBudgetBlocked = budgetBlocked(first.budget);
  const activeBudgetBlocked = budgetBlocked(active.budget);
  const earlyReview = active.earlyReview;
  const earlyBlocked =
    earlyReview.blockedAccount + earlyReview.blockedReserved + earlyReview.blockedRate;
  const showEarly =
    draft.accountBudget.enabled &&
    draft.scheduling.staggerEnabled &&
    draft.scheduling.lookaheadHours > 0;
  const firstLimited =
    first.blockedByRate +
    first.blockedByDaily +
    first.blockedByAccount +
    first.blockedByGate +
    firstBudgetBlocked;
  const activeBlocked =
    active.blockedByAccount +
    active.blockedByGate +
    active.blockedByTraffic +
    active.blockedByPolicy +
    active.blockedByRate +
    activeBudgetBlocked;

  const budgetLine = (budget: ProbeBudgetProjection) =>
    draft.accountBudget.enabled ? (
      <p className="mh-probe-sim-budgetline">
        {t('probe.simulation.budget.line', {
          own: count(budget.ownReady),
          borrowed: count(budget.borrowedReady),
          account: count(budget.blockedAccount),
          reserved: count(budget.blockedReserved),
          rate: count(budget.blockedRate),
          unknown: count(budget.unknown),
        })}
      </p>
    ) : null;

  const renderSites = (sites: ProbeSiteProjection[], emptyText: string) => {
    if (sites.length === 0) return <p className="mh-probe-sim-empty">{emptyText}</p>;
    return (
      <ul className="mh-probe-sim-sites">
        {sites.map((site) => {
          const minuteTone = meterTone(site.minuteUsed, site.minuteLimit);
          const hourTone = meterTone(site.hourUsed, site.hourLimit);
          return (
            <li key={site.siteId} className="mh-probe-sim-site">
              <div className="mh-probe-sim-site-top">
                <b className="mh-probe-sim-site-name">{site.siteName}</b>
                <span className="mh-probe-sim-site-chips">
                  <span className="mh-probe-sim-chip">{t('probe.simulation.sites.due', { count: count(site.due) })}</span>
                  <span className="mh-probe-sim-chip is-good">
                    {t('probe.simulation.sites.ready', { count: count(site.readyNow) })}
                  </span>
                  {site.blocked > 0 ? (
                    <span className="mh-probe-sim-chip is-warn">
                      {t('probe.simulation.sites.blocked', { count: count(site.blocked) })}
                    </span>
                  ) : null}
                  {site.paused > 0 ? (
                    <span className="mh-probe-sim-chip is-muted">
                      {t('probe.simulation.sites.paused', { count: count(site.paused) })}
                    </span>
                  ) : null}
                  {site.retryPaused > 0 ? (
                    <span className="mh-probe-sim-chip is-warn">
                      {t('probe.simulation.sites.retryPaused', { count: count(site.retryPaused) })}
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="mh-probe-sim-meters">
                <div className={`mh-probe-sim-meter is-${minuteTone}`}>
                  <span className="mh-probe-sim-meter-label">{t('probe.simulation.sites.minute')}</span>
                  <span className="mh-probe-sim-bar" aria-hidden="true">
                    <i style={{ width: `${clampPct(site.minuteUsed, site.minuteLimit)}%` }} />
                  </span>
                  <span className="mh-probe-sim-meter-num">
                    {count(site.minuteUsed)} / {count(site.minuteLimit)}
                  </span>
                </div>
                <div className={`mh-probe-sim-meter is-${hourTone}`}>
                  <span className="mh-probe-sim-meter-label">{t('probe.simulation.sites.hour')}</span>
                  <span className="mh-probe-sim-bar" aria-hidden="true">
                    <i style={{ width: `${clampPct(site.hourUsed, site.hourLimit)}%` }} />
                  </span>
                  <span className="mh-probe-sim-meter-num">
                    {count(site.hourUsed)} / {count(site.hourLimit)}
                  </span>
                </div>
              </div>
              <div className="mh-probe-sim-site-state">
                {site.hourFull ? (
                  <Tag color="error">{t('probe.simulation.sites.hourFull')}</Tag>
                ) : site.minuteFull ? (
                  <Tag color="warning">{t('probe.simulation.sites.minuteFull')}</Tag>
                ) : (
                  <Tag color="success">{t('probe.simulation.sites.open')}</Tag>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  const renderThroughput = (throughput: ProbeThroughputProjection, ready: number) => {
    const optimistic = duration(throughput.optimisticDrainMinutes ?? Number.NaN);
    const conservative = duration(throughput.conservativeDrainMinutes ?? Number.NaN);
    return (
      <div className="mh-probe-sim-throughput">
        <h4>{t('probe.simulation.throughput.title')}</h4>
        <div className="mh-probe-sim-trow">
          <span>{t('probe.simulation.throughput.optimistic')}</span>
          <b>
            ≈ {rate(throughput.optimisticPerMinute)} {t('probe.simulation.units.perMinute')}
          </b>
        </div>
        <div className="mh-probe-sim-trow">
          <span>{t('probe.simulation.throughput.conservative')}</span>
          <b>
            ≈ {rate(throughput.conservativePerMinute)} {t('probe.simulation.units.perMinute')}
          </b>
        </div>
        <div className="mh-probe-sim-trow is-drain">
          <span>{t('probe.simulation.throughput.drain', { ready: count(ready) })}</span>
          <b>
            {throughput.optimisticDrainMinutes === null || throughput.conservativeDrainMinutes === null
              ? t('probe.simulation.throughput.drainEmpty')
              : optimistic === conservative
                ? t('probe.simulation.throughput.drainSingle', { value: optimistic })
                : t('probe.simulation.throughput.drainRange', { min: optimistic, max: conservative })}
          </b>
        </div>
        <p className="mh-probe-sim-slots">
          {t('probe.simulation.throughput.slots', {
            slots: count(throughput.slots),
            concurrency: count(throughput.concurrency),
            readyKeys: count(throughput.readyKeys),
          })}
        </p>
        <p className="mh-probe-sim-formula">{t('probe.simulation.throughput.formula')}</p>
      </div>
    );
  };

  return (
    <aside className="mh-probe-sim" aria-label={t('probe.simulation.title')}>
      {header}
      <div className="mh-probe-sim-meta">
        <span className="mh-probe-sim-snapshot">
          {t('probe.simulation.snapshot', {
            time: formatDateTime(ledger.generatedAt, locale, timeZone),
            timeZone,
          })}
        </span>
      </div>
      {dirty ? (
        <div className="mh-probe-sim-dirty" role="status">
          {t('probe.simulation.draftHint')}
        </div>
      ) : null}

      <section className="mh-probe-sim-section" aria-labelledby="mh-probe-sim-first-title">
        <div className="mh-probe-sim-section-head">
          <h3 id="mh-probe-sim-first-title">{t('probe.simulation.first.title')}</h3>
          <Tag color={first.enabled ? 'green' : 'default'}>
            {first.enabled ? t('probe.simulation.first.enabled') : t('probe.simulation.first.disabled')}
          </Tag>
        </div>
        {!first.enabled ? (
          <Alert
            className="mh-probe-sim-paused"
            type="info"
            showIcon
            message={t('probe.simulation.first.pausedTitle')}
            description={t('probe.simulation.first.pausedDesc')}
          />
        ) : null}
        <div className="mh-probe-sim-metrics">
          <div className="mh-probe-sim-metric">
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.first.live')}</span>
            <strong>{count(first.live)}</strong>
            <span className="mh-probe-sim-metric-hint">
              {t('probe.simulation.first.liveHint', { pending: count(first.pending), retry: count(first.retryWaiting) })}
            </span>
          </div>
          <div className="mh-probe-sim-metric is-good">
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.first.ready')}</span>
            <strong>{count(first.readyNow)}</strong>
            <span className="mh-probe-sim-metric-hint">{t('probe.simulation.first.readyHint')}</span>
          </div>
          <div className={`mh-probe-sim-metric${firstLimited > 0 ? ' is-warn' : ''}`}>
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.first.limited')}</span>
            <strong>{count(firstLimited)}</strong>
            <span className="mh-probe-sim-metric-hint">
              {t('probe.simulation.first.limitedHint', {
                rate: count(first.blockedByRate),
                daily: count(first.blockedByDaily),
                budget: count(firstBudgetBlocked),
                account: count(first.blockedByAccount),
                gate: count(first.blockedByGate),
              })}
            </span>
          </div>
          <div className="mh-probe-sim-metric">
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.first.retry')}</span>
            <strong>{count(first.retryWaiting)}</strong>
            <span className="mh-probe-sim-metric-hint">
              {t('probe.simulation.first.retryHint', { pendingWaiting: count(first.pendingWaiting) })}
            </span>
          </div>
        </div>
        <p className="mh-probe-sim-foot">
          {t('probe.simulation.first.foot', {
            expired: count(first.expired),
            exhausted: count(first.exhausted),
            ended: count(first.ended),
            disabled: count(first.disabled),
          })}
        </p>
        {budgetLine(first.budget)}
        {first.enabled ? renderThroughput(first.throughput, first.readyNow) : null}
        <h4 className="mh-probe-sim-subhead">{t('probe.simulation.sites.title')}</h4>
        {renderSites(first.sites, t('probe.simulation.first.sitesEmpty'))}
        <ul className="mh-probe-sim-notes">
          <li>{t('probe.simulation.first.notes.usage')}</li>
          {!first.dailyUsageKnown && draft.firstKeyDailyLimit > 0 ? (
            <li className="is-note-warn">
              {t('probe.simulation.first.notes.dailyUnknown', { count: count(first.dailyCheckUnknown) })}
            </li>
          ) : null}
          <li>{t('probe.simulation.first.notes.stored')}</li>
          <li>{t('probe.simulation.first.notes.futureOnly')}</li>
        </ul>
      </section>

      <section className="mh-probe-sim-section" aria-labelledby="mh-probe-sim-active-title">
        <div className="mh-probe-sim-section-head">
          <h3 id="mh-probe-sim-active-title">{t('probe.simulation.active.title')}</h3>
          <Tag color={active.enabled ? 'green' : 'default'}>
            {active.enabled ? t('probe.simulation.active.enabled') : t('probe.simulation.active.disabled')}
          </Tag>
        </div>
        {!active.enabled ? (
          <Alert
            className="mh-probe-sim-paused"
            type="info"
            showIcon
            message={t('probe.simulation.active.pausedTitle')}
            description={t('probe.simulation.active.pausedDesc')}
          />
        ) : null}
        <div className="mh-probe-sim-metrics">
          <div className="mh-probe-sim-metric">
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.active.due')}</span>
            <strong>{count(active.due)}</strong>
            <span className="mh-probe-sim-metric-hint">
              {t('probe.simulation.active.dueHint', { review: count(active.reviewDue), recovery: count(active.recoveryDue) })}
            </span>
          </div>
          <div className="mh-probe-sim-metric is-good">
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.active.ready')}</span>
            <strong>{count(active.readyNow)}</strong>
            <span className="mh-probe-sim-metric-hint">{t('probe.simulation.active.readyHint')}</span>
          </div>
          <div className={`mh-probe-sim-metric${activeBlocked > 0 ? ' is-warn' : ''}`}>
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.active.blocked')}</span>
            <strong>{count(activeBlocked)}</strong>
            <span className="mh-probe-sim-metric-hint">
              {t('probe.simulation.active.blockedHint', {
                account: count(active.blockedByAccount),
                gate: count(active.blockedByGate),
                traffic: count(active.blockedByTraffic),
                rate: count(active.blockedByRate),
                policy: count(active.blockedByPolicy),
                budget: count(activeBudgetBlocked),
              })}
            </span>
          </div>
          <div className="mh-probe-sim-metric">
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.active.notDue')}</span>
            <strong>{count(active.notDue)}</strong>
            <span className="mh-probe-sim-metric-hint">{t('probe.simulation.active.notDueHint')}</span>
          </div>
          <div className={`mh-probe-sim-metric is-wide${active.retryPaused > 0 ? ' is-warn' : ''}`}>
            <span className="mh-probe-sim-metric-label">{t('probe.simulation.active.retryPaused')}</span>
            <strong>{count(active.retryPaused)}</strong>
            <span className="mh-probe-sim-metric-hint">{t('probe.simulation.active.retryPausedHint')}</span>
          </div>
        </div>
        <p className="mh-probe-sim-foot">
          {t('probe.simulation.active.foot', { evidence: count(active.evidence), disabled: count(active.disabled) })}
        </p>
        {budgetLine(active.budget)}
        {showEarly ? (
          <p className="mh-probe-sim-budgetline">
            {t('probe.simulation.active.earlyLine', {
              candidates: count(earlyReview.candidates),
              own: count(earlyReview.ownReady),
              borrowed: count(earlyReview.borrowedReady),
              blocked: count(earlyBlocked),
              unknown: count(earlyReview.unknown),
            })}
          </p>
        ) : null}
        {active.enabled ? renderThroughput(active.throughput, active.readyNow) : null}
        <h4 className="mh-probe-sim-subhead">{t('probe.simulation.sites.title')}</h4>
        {renderSites(active.sites, t('probe.simulation.active.sitesEmpty'))}
        <ul className="mh-probe-sim-notes">
          <li>{t('probe.simulation.active.notes.usage')}</li>
          <li>{t('probe.simulation.active.notes.traffic')}</li>
          <li>{t('probe.simulation.active.notes.accountBudget')}</li>
          <li>{t('probe.simulation.active.notes.validity')}</li>
          <li>{t('probe.simulation.active.notes.snapshotOnly')}</li>
        </ul>
      </section>
    </aside>
  );
}

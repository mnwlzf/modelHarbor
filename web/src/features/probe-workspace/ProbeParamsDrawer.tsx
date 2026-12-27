import { Drawer, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ProbeFlowLedger } from '@/api/types';
import type { CanvasModel, CanvasSiteBudget } from '@/features/probe-canvas/canvas-contract';
import './ProbeParamsDrawer.css';

// FR-UI-042: a read-only explanation of which probe settings shape which canvas
// nodes. The drawer separates rule values from the live snapshot, and shows the
// real per-site hour budget usage that drives the shared-gate state.

export interface ProbeParamsDrawerProps {
  open: boolean;
  onClose: () => void;
  ledger: ProbeFlowLedger | undefined;
  model: CanvasModel;
  snapshotText: string;
}

interface ConfigValues {
  enabled: number;
  total: number;
}

function configValues(ledger: ProbeFlowLedger | undefined): ConfigValues {
  const configs = (ledger?.tokenConfigs ?? []).map((row) => row.config);
  return {
    enabled: configs.filter((config) => config.enabled).length,
    total: configs.length,
  };
}

function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function budgetStatus(budget: CanvasSiteBudget, labels: { unknown: string; full: string; open: string }): string {
  if (budget.hourUsed === null || budget.hourBudget === null) return labels.unknown;
  return budget.full ? labels.full : labels.open;
}

export function ProbeParamsDrawer({
  open,
  onClose,
  ledger,
  model,
  snapshotText,
}: ProbeParamsDrawerProps) {
  const { t } = useTranslation('probeWorkspace');
  const config = configValues(ledger);
  const budgets = model.siteBudgets ?? [];
  const settings = ledger?.settings;
  // FR-UI-042/043: these are the live global probe-strategy values, not per-Key
  // legacy config. Old snapshots that predate a field fall back to its documented
  // default instead of showing a fabricated per-Key mixture.
  const validity = settings ? `${numberOr(settings.activeValidityHours, 24)}h` : t('params.unknown');
  const budgetOn = settings?.accountBudget?.enabled !== false;
  const perMinute = numberOr(settings?.accountBudget?.perMinute, 4);
  const perHour = numberOr(settings?.accountBudget?.perHour, 60);
  const siteCapPerMinute = numberOr(settings?.accountBudget?.siteCapPerMinute, 0);
  const siteCapPerHour = numberOr(settings?.accountBudget?.siteCapPerHour, 0);
  const rate = settings
    ? budgetOn
      ? siteCapPerMinute > 0
        ? `${siteCapPerMinute}/min`
        : `${t('params.auto')} · ${perMinute}/min × ${config.enabled}`
      : `${numberOr(settings.activeSiteRatePerMinute, 2)}/min`
    : t('params.unknown');
  const hourBudget = settings
    ? budgetOn
      ? siteCapPerHour > 0
        ? `${siteCapPerHour}/hour`
        : `${t('params.auto')} · ${perHour}/hour × ${config.enabled}`
      : `${numberOr(settings.activeSiteRatePerHour, 30)}/hour`
    : t('params.unknown');
  const accountBudgetValue = settings
    ? budgetOn
      ? t('params.accountBudgetValue', {
          minute: perMinute,
          hour: perHour,
          lending: settings.accountBudget?.lendingEnabled !== false ? t('params.on') : t('params.off'),
          reserve: numberOr(settings.accountBudget?.reserveWindowMinutes, 60),
          first: numberOr(settings.accountBudget?.firstReservePercent, 10),
        })
      : t('params.legacyValue')
    : t('params.unknown');
  const pace = settings
    ? t('params.paceValue', {
        concurrency: numberOr(settings.activeConcurrency, 3),
        interval: numberOr(settings.activeIntervalSeconds, 15),
        timeout: numberOr(settings.activeTimeoutSeconds, 45),
      })
    : t('params.unknown');
  const trafficDelay = settings
    ? `${numberOr(settings.trafficDelayMinutes, 10)} min`
    : t('params.unknown');
  const budgetLabels = {
    unknown: t('canvas.flow.siteUnknown'),
    full: t('canvas.flow.siteFull'),
    open: t('canvas.flow.siteOpen'),
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={520}
      title={t('params.title')}
      className="mh-probe-params-drawer"
      destroyOnHidden
    >
      <div className="mh-probe-params">
        <p className="mh-probe-params-sub">{t('params.subtitle')}</p>
        <div className="mh-probe-params-notes">
          <p>{t('params.ruleNote')}</p>
          <p className="mh-probe-params-snapshot">
            {t('params.snapshot', { time: snapshotText })}
            <span> · GET /api/v1/admin/probe-flow/ledger</span>
          </p>
        </div>

        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.validityTitle')}</h3>
            <Tag>{t('params.current')}: {validity}</Tag>
          </div>
          <p>{t('params.validityEffect')}</p>
        </div>
        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.accountBudgetTitle')}</h3>
            <Tag>{t('params.current')}: {accountBudgetValue}</Tag>
          </div>
          <p>{t('params.accountBudgetEffect')}</p>
        </div>
        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.trafficTitle')}</h3>
            <Tag>{t('params.current')}: {trafficDelay}</Tag>
          </div>
          <p>{t('params.trafficEffect')}</p>
        </div>
        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.rateTitle')}</h3>
            <Tag>{t('params.current')}: {rate}</Tag>
          </div>
          <p>{t('params.rateEffect')}</p>
        </div>
        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
              <h3>{t('params.siteTitle')}</h3>
              <Tag>{t('params.current')}: {hourBudget}</Tag>
          </div>
          <p>{t('params.siteEffect')}</p>
        </div>
        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.paceTitle')}</h3>
            <Tag>{pace}</Tag>
          </div>
          <p>{t('params.paceEffect')}</p>
        </div>
        <div className="mh-probe-params-card">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.entryTitle')}</h3>
            <Tag>{t('params.current')}: {config.enabled}/{config.total}</Tag>
          </div>
          <p>{t('params.entryEffect')}</p>
        </div>

        <section className="mh-probe-params-sites" aria-labelledby="mh-probe-params-sites-title">
          <h3 id="mh-probe-params-sites-title">{t('params.siteUsageTitle')}</h3>
          {budgets.length ? (
            <table className="mh-probe-params-table">
              <thead>
                <tr>
                  <th>{t('params.siteColumn')}</th>
                  <th>{t('params.usageColumn')}</th>
                  <th>{t('params.stateColumn')}</th>
                </tr>
              </thead>
              <tbody>
                {budgets.map((budget) => (
                  <tr key={budget.siteId}>
                    <td>{budget.siteName}</td>
                    <td className="mh-probe-params-num">
                      {budget.hourUsed === null ? '—' : budget.hourUsed} /{' '}
                      {budget.hourBudget === null ? '—' : budget.hourBudget}
                    </td>
                    <td>
                      <Tag
                        color={
                          budget.hourUsed === null || budget.hourBudget === null
                            ? 'default'
                            : budget.full
                              ? 'error'
                              : 'success'
                        }
                      >
                        {budgetStatus(budget, budgetLabels)}
                      </Tag>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="mh-probe-params-empty">{t('params.unknown')}</p>
          )}
        </section>

        <div className="mh-probe-params-card is-muted">
          <div className="mh-probe-params-card-head">
            <h3>{t('params.firstTitle')}</h3>
            <Tag>{t('params.firstValue')}</Tag>
          </div>
          <p>{t('params.firstEffect')}</p>
        </div>
      </div>
    </Drawer>
  );
}

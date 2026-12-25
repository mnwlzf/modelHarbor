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
  validity: number[];
  rate: number[];
  enabled: number;
  total: number;
}

function uniquePositive(values: Array<number | undefined>): number[] {
  return [...new Set(values.filter((value): value is number => typeof value === 'number' && value > 0))].sort(
    (a, b) => a - b,
  );
}

function configValues(ledger: ProbeFlowLedger | undefined): ConfigValues {
  const configs = (ledger?.tokenConfigs ?? []).map((row) => row.config);
  return {
    validity: uniquePositive(configs.map((config) => config.probeValidityHours)),
    rate: uniquePositive(configs.map((config) => config.probeRatePerMinute)),
    enabled: configs.filter((config) => config.enabled).length,
    total: configs.length,
  };
}

function budgetStatus(budget: CanvasSiteBudget, labels: { unknown: string; full: string; open: string }): string {
  if (budget.hourUsed === null) return labels.unknown;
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
  const validity = config.validity.length
    ? config.validity.map((value) => `${value}h`).join(' / ')
    : t('params.unknown');
  const rate = config.rate.length
    ? config.rate.map((value) => `${value}/min`).join(' / ')
    : t('params.unknown');
  const trafficDelay = ledger ? `${ledger.settings.trafficDelayMinutes} min` : t('params.unknown');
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
            <Tag>{t('params.current')}: 30/hour</Tag>
          </div>
          <p>{t('params.siteEffect')}</p>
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
                      {budget.hourUsed === null ? '—' : budget.hourUsed} / {budget.hourBudget}
                    </td>
                    <td>
                      <Tag color={budget.hourUsed === null ? 'default' : budget.full ? 'error' : 'success'}>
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

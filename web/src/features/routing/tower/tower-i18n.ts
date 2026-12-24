// FR-UI-034 / FR-I18N-007: enum-to-locale-key maps for the Route Tower. Known codes use
// the shared `routing` domain dictionaries; unknown codes fall back to the raw code so a
// newly added backend reason/status never renders as a missing key or an empty string.
// Every lookup is a literal translation call so i18n:check can verify the references.
import type { LaneSupplyState } from '../model-pool-routing.ts';
import type { PriceField, SimulationObjective, TranslateFunction } from './tower-model.ts';

/** "顺序优先 · priority" for known codes; the raw code alone for unknown ones. */
export function strategyDisplay(t: TranslateFunction, strategy: string): string {
  switch (strategy) {
    case 'priority':
      return `${t('routing:domain.strategy.priority')} · priority`;
    case 'stable_first':
      return `${t('routing:domain.strategy.stable_first')} · stable_first`;
    case 'round_robin':
      return `${t('routing:domain.strategy.round_robin')} · round_robin`;
    case 'fair_share':
      return `${t('routing:domain.strategy.fair_share')} · fair_share`;
    case 'cost_first':
      return `${t('routing:domain.strategy.cost_first')} · cost_first`;
    case 'balanced':
      return `${t('routing:domain.strategy.balanced')} · balanced`;
    default:
      return strategy;
  }
}

export function reasonLabel(t: TranslateFunction, code: string): string {
  switch (code) {
    case 'eligible':
      return t('routing:domain.reason.eligible');
    case 'effective_rate_above_maximum':
      return t('routing:domain.reason.effective_rate_above_maximum');
    case 'evidence_failed':
      return t('routing:domain.reason.evidence_failed');
    case 'upstream_status_expired':
      return t('routing:domain.reason.upstream_status_expired');
    case 'protocol_conversion_unsupported':
      return t('routing:domain.reason.protocol_conversion_unsupported');
    case 'inversion_blocked':
      return t('routing:domain.reason.inversion_blocked');
    case 'unknown':
      return t('routing:domain.reason.unknown');
    default:
      // New backend reason codes stay readable even before a locale entry exists.
      return code;
  }
}

export function probeStatusLabel(t: TranslateFunction, status: string): string {
  switch (status) {
    case 'passed':
      return t('routing:domain.probeStatus.passed');
    case 'failed':
      return t('routing:domain.probeStatus.failed');
    case 'retry':
      return t('routing:domain.probeStatus.retry');
    case 'pending':
      return t('routing:domain.probeStatus.pending');
    default:
      return status;
  }
}

export function laneStateLabel(t: TranslateFunction, state: LaneSupplyState): string {
  switch (state) {
    case 'ready':
      return t('routing:domain.laneState.ready');
    case 'partial':
      return t('routing:domain.laneState.partial');
    case 'disabled':
      return t('routing:domain.laneState.disabled');
    case 'stopped':
      return t('routing:domain.laneState.stopped');
    default:
      return state;
  }
}

export function priceFieldLabel(t: TranslateFunction, field: PriceField): string {
  switch (field) {
    case 'input':
      return t('routingTower:dossier.priceInput');
    case 'output':
      return t('routingTower:dossier.priceOutput');
    case 'cacheRead':
      return t('routingTower:dossier.priceCacheRead');
    case 'cacheWrite':
      return t('routingTower:dossier.priceCacheWrite');
    default:
      return field;
  }
}

export const SIM_OBJECTIVE_IDS: readonly SimulationObjective[] = ['steady', 'price', 'fast'];

export function objectiveLabel(t: TranslateFunction, objective: SimulationObjective): string {
  switch (objective) {
    case 'price':
      return t('routingTower:sim.objectives.price.label');
    case 'fast':
      return t('routingTower:sim.objectives.fast.label');
    default:
      return t('routingTower:sim.objectives.steady.label');
  }
}

export function objectiveHint(t: TranslateFunction, objective: SimulationObjective): string {
  switch (objective) {
    case 'price':
      return t('routingTower:sim.objectives.price.hint');
    case 'fast':
      return t('routingTower:sim.objectives.fast.hint');
    default:
      return t('routingTower:sim.objectives.steady.hint');
  }
}

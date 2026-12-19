import { useTranslation } from 'react-i18next';

export function useCacheTranslation() {
  return useTranslation('cache');
}

// Literal keys keep dynamic report labels visible to the locale checker.
export const metricsLabels = {
  rate: 'metrics.rate',
  netSavedUsd: 'metrics.netSavedUsd',
  cacheCostUsd: 'metrics.cacheCostUsd',
  prompt: 'metrics.prompt',
  cacheRead: 'metrics.cacheRead',
  input: 'metrics.input',
  cacheCreation: 'metrics.cacheCreation',
  output: 'metrics.output',
  settled: 'metrics.settled',
  pending: 'metrics.pending',
  unknown: 'metrics.unknown',
  savingsRows: 'metrics.savingsRows',
  coverage: 'metrics.coverage',
  cacheReadCostUsd: 'metrics.cacheReadCostUsd',
  cacheCreationCostUsd: 'metrics.cacheCreationCostUsd',
  inputCostUsd: 'metrics.inputCostUsd',
  outputCostUsd: 'metrics.outputCostUsd',
  grossSavedUsd: 'metrics.grossSavedUsd',
  writePremiumUsd: 'metrics.writePremiumUsd',
} as const;
export const analysisLabels = {
  hit: 'analysis.hit',
  profit: 'analysis.profit',
  tokens: 'analysis.tokens',
  progress: 'analysis.progress',
  active: 'analysis.active',
  continuous: 'analysis.continuous',
  daily: 'analysis.daily',
} as const;
export const dimensionLabels = {
  model: 'explore.dims.model',
  site: 'explore.dims.site',
  account: 'explore.dims.account',
  token: 'explore.dims.token',
  key: 'explore.dims.key',
} as const;
export const viewLabels = {
  models: 'explore.views.models',
  resources: 'explore.views.resources',
  downstream: 'explore.views.downstream',
  custom: 'explore.views.custom',
} as const;

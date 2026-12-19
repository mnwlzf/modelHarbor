export const COST_VIEWS = ['sources', 'trend', 'mix', 'fresh', 'dims', 'records'] as const;
export type CostView = (typeof COST_VIEWS)[number];

export function resolveCostView(raw: string | null): CostView {
  return COST_VIEWS.find((view) => view === raw) ?? 'sources';
}

export function costViewParam(view: CostView): string | undefined {
  return view === 'sources' ? undefined : view;
}

// FR-POOL-040: KeyScope dual-name visibility for the request detail drawer.
// Pure helpers only so node --test can load this file without DOM or alias imports.
//
// `data.model` is the routed target. New backend rows also record `requestedModel` (the
// normalized client request name) and, only when a per-key explicit mapping was hit,
// `appliedModelMapping` — a snapshot that later rule edits/deletes never rewrite.

export interface AppliedMappingView {
  id: number;
  sourceModel: string;
  targetModel: string;
  updatedAt?: string;
}

export interface RequestModelInput {
  model?: string;
  requestedModel?: string;
  appliedModelMapping?: AppliedMappingView;
}

export interface RequestModelView {
  /** True only when the overview should explain more than the single routed model. */
  showDual: boolean;
  requested: string | null;
  routed: string | null;
  applied: AppliedMappingView | null;
}

export function requestModelView(data: RequestModelInput): RequestModelView {
  const requested = (data.requestedModel ?? '').trim();
  const routed = (data.model ?? '').trim();
  const applied = data.appliedModelMapping ?? null;
  // Passthrough rows (requested === routed, no mapping) and legacy rows without
  // requestedModel keep the original single "model" row: no noise on ordinary requests.
  const showDual = applied !== null || (requested !== '' && requested !== routed);
  return {
    showDual,
    requested: requested || null,
    routed: routed || null,
    applied,
  };
}

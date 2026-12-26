// FR-UI-042 / FR-UI-044: shared display contract between the probe-flow canvas view
// model and its pure React canvas. No data fetching or production mutations live here.

export type CanvasTone =
  | 'good'
  | 'danger'
  | 'warning'
  | 'info'
  | 'accent'
  | 'muted';

export type CanvasNodeId = 'entry' | 'queue' | 'gates' | 'execute' | 'next';
export type CanvasRowKind = 'evidence' | 'event';

export interface CanvasState {
  id: string;
  label: string;
  tone: CanvasTone;
  count: number;
  description: string;
}

export interface CanvasNode {
  id: CanvasNodeId;
  num: string;
  name: string;
  eyebrow: string;
  tone: CanvasTone;
  metric: string;
  metricUnit: string;
  headline: string;
  caption: string;
  states: CanvasState[];
  rowKind: CanvasRowKind;
  defaultState: string;
}

export interface CanvasItem {
  id: string;
  title: string;
  protocol: string;
  subtitle: string;
  meta: string;
  when: string;
  tone: CanvasTone;
}

export interface CanvasFlow {
  id: string;
  siteId: number;
  accountId: number;
  siteName: string;
  accountName: string;
  total: number;
  nodes: CanvasNode[];
  itemsFor: Record<string, Record<string, CanvasItem[]>>;
  /** Account-level flow: its model-level flows for the FR-UI-044 tab. */
  modelFlows?: CanvasModelFlow[];
}

/**
 * FR-UI-044: one model-level flow under an account. A model may have evidence on
 * several upstream Keys and protocols inside the same account; those rows all
 * belong to this one flow. `total` stays the number of active evidence rows,
 * `recentExecutions` is the last-hour active execution count (node 04 metric).
 */
export interface CanvasModelFlow extends CanvasFlow {
  model: string;
  /** Distinct upstream protocols carrying active evidence or recent execution. */
  protocols: string[];
  /** Distinct upstream Keys (tokens) that carry evidence or recent execution. */
  tokenCount: number;
  recentExecutions: number;
}

export interface CanvasSiteBudget {
  siteId: number;
  siteName: string;
  hourUsed: number | null;
  hourBudget: number;
  full: boolean | null;
}

export interface CanvasModel {
  generatedAt: string;
  timeZone?: string;
  total: number;
  nodes: CanvasNode[];
  itemsFor: Record<string, Record<string, CanvasItem[]>>;
  /** FR-UI-042: one independent flow per site + account pair. */
  flows?: CanvasFlow[];
  /** Per-site real active-probe hour usage; null means unknown, never 0. */
  siteBudgets?: CanvasSiteBudget[];
}

// FR-UI-042: shared display contract between the probe-flow canvas view model and
// its pure React canvas. No data fetching or production mutations live here.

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

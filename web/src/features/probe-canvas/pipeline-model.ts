// FR-UI-044: pure derivation for the shared "model pipeline" view.
//
// One account is one production line. Every routing model is a single chip on
// that line; its current station is chosen from the same real evidence state
// machine as the account canvas. The chips do not replace the account totals:
// they are a reading aid for "where is each model right now", while the station
// metrics stay the real totals of the account flow.

import type {
  CanvasExecutionEvent,
  CanvasFlow,
  CanvasModelFlow,
  CanvasNodeId,
  CanvasTone,
} from './canvas-contract.ts';

export interface PipelineChip {
  /** Stable model-flow id (account + model). */
  id: string;
  model: string;
  protocols: string[];
  tokenCount: number;
  total: number;
  recentExecutions: number;
  station: CanvasNodeId;
  /** The real state id that put the model on this station. */
  state: string;
  tone: CanvasTone;
}

export interface PipelineEventCounts {
  passed: number;
  failed: number;
  retry: number;
  other: number;
}

export interface PipelineAccount {
  id: string;
  siteId: number;
  accountId: number;
  siteName: string;
  accountName: string;
  total: number;
  modelCount: number;
  /** Account flow with the real node metrics and model flows. */
  flow: CanvasFlow;
  chips: PipelineChip[];
  events: CanvasExecutionEvent[];
  eventCounts: PipelineEventCounts;
}

/** Station order = process order, also used for stable dock ordering. */
export const PIPELINE_STATION_IDS: readonly CanvasNodeId[] = [
  'entry',
  'queue',
  'gates',
  'execute',
  'next',
];

/** FR-UI-044: visible capsules on the main line per station before folding into +N. */
export const PIPELINE_VISIBLE_CAP = 4;

/**
 * FR-UI-044: a healthy model is parked in the "healthy pool" at the next-round
 * station instead of occupying a full capsule row on the main line. Waiting,
 * traffic-renewed, due, gated and disabled models stay on the line.
 */
export function isHealthyParked(chip: Pick<PipelineChip, 'station' | 'state'>): boolean {
  return chip.station === 'next' && chip.state === 'healthy';
}

interface ChipPosition {
  station: CanvasNodeId;
  state: string;
  tone: CanvasTone;
}

/**
 * Pick the single station a model chip currently occupies.
 *
 * A model can own several evidence rows (Keys × protocols). The chip shows the
 * most actionable real condition first, so a due row stuck on the hourly budget
 * keeps the whole model at the gate instead of hiding behind a healthy sibling.
 * Precedence: budget block > site short backoff > account backoff > queued
 * P0/P1/P2 > traffic-renewed window > healthy > disabled > fallback.
 */
export function chipPosition(flow: CanvasModelFlow): ChipPosition {
  const nodeOf = (nodeId: CanvasNodeId) => flow.nodes.find((node) => node.id === nodeId);
  const stateOf = (nodeId: CanvasNodeId, stateId: string) =>
    nodeOf(nodeId)?.states.find((state) => state.id === stateId);
  const count = (nodeId: CanvasNodeId, stateId: string): number => stateOf(nodeId, stateId)?.count ?? 0;
  const at = (nodeId: CanvasNodeId, stateId: string): ChipPosition => ({
    station: nodeId,
    state: stateId,
    tone: stateOf(nodeId, stateId)?.tone ?? 'muted',
  });

  if (count('gates', 'budget') > 0) return at('gates', 'budget');
  if (count('gates', 'site_gate') > 0) return at('gates', 'site_gate');
  if (count('gates', 'account') > 0) return at('gates', 'account');
  const queue = {
    p0: count('queue', 'p0'),
    p1: count('queue', 'p1'),
    p2: count('queue', 'p2'),
  };
  if (queue.p0 + queue.p1 + queue.p2 > 0) {
    if (queue.p0 > 0) return at('queue', 'p0');
    if (queue.p1 > 0) return at('queue', 'p1');
    return at('queue', 'p2');
  }
  if (count('next', 'paused') > 0) return at('next', 'paused');
  if (count('next', 'traffic_fresh') > 0) return at('next', 'traffic_fresh');
  if (count('next', 'policy_blocked') > 0) return at('next', 'policy_blocked');
  if (count('next', 'healthy') > 0) return at('next', 'healthy');
  if (flow.total > 0 && count('entry', 'disabled') === flow.total) return at('entry', 'disabled');
  if (count('gates', 'pass') > 0) return at('queue', 'pass');
  if (count('gates', 'waiting') > 0) return at('next', 'waiting');
  if (count('gates', 'idle') > 0) return at('next', 'idle');
  return at('next', 'other');
}

function eventCountsOf(events: readonly CanvasExecutionEvent[]): PipelineEventCounts {
  const counts: PipelineEventCounts = { passed: 0, failed: 0, retry: 0, other: 0 };
  for (const event of events) {
    if (event.status === 'passed') counts.passed += 1;
    else if (event.status === 'failed') counts.failed += 1;
    else if (event.status === 'retry') counts.retry += 1;
    else counts.other += 1;
  }
  return counts;
}

/**
 * Build the per-account pipeline: account totals come straight from the account
 * flow, chips only from models with real evidence rows (an event-only model is
 * still represented by its moving execution tokens), and the replay list is the
 * account's real last-hour active execution events.
 */
export function buildPipelineAccounts(flows: readonly CanvasFlow[]): PipelineAccount[] {
  return flows.map((flow) => {
    const chips: PipelineChip[] = [];
    for (const modelFlow of flow.modelFlows ?? []) {
      if (modelFlow.total <= 0) continue;
      const position = chipPosition(modelFlow);
      chips.push({
        id: modelFlow.id,
        model: modelFlow.model,
        protocols: modelFlow.protocols,
        tokenCount: modelFlow.tokenCount,
        total: modelFlow.total,
        recentExecutions: modelFlow.recentExecutions,
        station: position.station,
        state: position.state,
        tone: position.tone,
      });
    }
    chips.sort(
      (a, b) =>
        PIPELINE_STATION_IDS.indexOf(a.station) - PIPELINE_STATION_IDS.indexOf(b.station) ||
        (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
    );
    const events = [...(flow.executions ?? [])].sort((a, b) => a.atMs - b.atMs || a.id - b.id);
    return {
      id: flow.id,
      siteId: flow.siteId,
      accountId: flow.accountId,
      siteName: flow.siteName,
      accountName: flow.accountName,
      total: flow.total,
      modelCount: (flow.modelFlows ?? []).length,
      flow,
      chips,
      events,
      eventCounts: eventCountsOf(events),
    };
  });
}

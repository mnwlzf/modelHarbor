// FR-UI-042: multi-flow probe canvas. Every visible lane is one real
// (site, account) process derived by canvas-model.ts; this file only presents it.
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import type {
  CanvasFlow,
  CanvasModel,
  CanvasModelFlow,
  CanvasNode,
  CanvasNodeId,
  CanvasSiteBudget,
  CanvasState,
} from './canvas-contract';
import './MultiFlowCanvas.css';

export interface MultiFlowCanvasProps {
  model: CanvasModel;
  empty?: boolean;
  /**
   * FR-UI-044: 'model' renders one section per account and one swimlane per
   * model under it; the default 'account' view stays the site/account canvas.
   */
  view?: 'account' | 'model';
}

type NodeTextField = 'name' | 'eyebrow' | 'headline' | 'caption' | 'metricUnit';

const STAGE_ORDER: readonly CanvasNodeId[] = ['entry', 'queue', 'gates', 'execute', 'next'];
const NODE_TEXT_KEYS: Record<CanvasNodeId, Record<NodeTextField, string>> = {
  entry: {
    name: 'canvas.node.entry.name',
    eyebrow: 'canvas.node.entry.eyebrow',
    headline: 'canvas.node.entry.headline',
    caption: 'canvas.node.entry.caption',
    metricUnit: 'canvas.node.entry.metricUnit',
  },
  queue: {
    name: 'canvas.node.queue.name',
    eyebrow: 'canvas.node.queue.eyebrow',
    headline: 'canvas.node.queue.headline',
    caption: 'canvas.node.queue.caption',
    metricUnit: 'canvas.node.queue.metricUnit',
  },
  gates: {
    name: 'canvas.node.gates.name',
    eyebrow: 'canvas.node.gates.eyebrow',
    headline: 'canvas.node.gates.headline',
    caption: 'canvas.node.gates.caption',
    metricUnit: 'canvas.node.gates.metricUnit',
  },
  execute: {
    name: 'canvas.node.execute.name',
    eyebrow: 'canvas.node.execute.eyebrow',
    headline: 'canvas.node.execute.headline',
    caption: 'canvas.node.execute.caption',
    metricUnit: 'canvas.node.execute.metricUnit',
  },
  next: {
    name: 'canvas.node.next.name',
    eyebrow: 'canvas.node.next.eyebrow',
    headline: 'canvas.node.next.headline',
    caption: 'canvas.node.next.caption',
    metricUnit: 'canvas.node.next.metricUnit',
  },
};

const STATE_TEXT_KEYS: Record<string, { label: string; description: string }> = {
  ready: { label: 'canvas.state.ready.label', description: 'canvas.state.ready.description' },
  disabled: { label: 'canvas.state.disabled.label', description: 'canvas.state.disabled.description' },
  account_backoff: { label: 'canvas.state.account_backoff.label', description: 'canvas.state.account_backoff.description' },
  p0: { label: 'canvas.state.p0.label', description: 'canvas.state.p0.description' },
  p1: { label: 'canvas.state.p1.label', description: 'canvas.state.p1.description' },
  p2: { label: 'canvas.state.p2.label', description: 'canvas.state.p2.description' },
  traffic: { label: 'canvas.state.traffic.label', description: 'canvas.state.traffic.description' },
  gate_wait: { label: 'canvas.state.gate_wait.label', description: 'canvas.state.gate_wait.description' },
  idle: { label: 'canvas.state.idle.label', description: 'canvas.state.idle.description' },
  off: { label: 'canvas.state.off.label', description: 'canvas.state.off.description' },
  other: { label: 'canvas.state.other.label', description: 'canvas.state.other.description' },
  budget: { label: 'canvas.state.budget.label', description: 'canvas.state.budget.description' },
  pass: { label: 'canvas.state.pass.label', description: 'canvas.state.pass.description' },
  account: { label: 'canvas.state.account.label', description: 'canvas.state.account.description' },
  site_gate: { label: 'canvas.state.site_gate.label', description: 'canvas.state.site_gate.description' },
  waiting: { label: 'canvas.state.waiting.label', description: 'canvas.state.waiting.description' },
  passed: { label: 'canvas.state.passed.label', description: 'canvas.state.passed.description' },
  failed: { label: 'canvas.state.failed.label', description: 'canvas.state.failed.description' },
  retry: { label: 'canvas.state.retry.label', description: 'canvas.state.retry.description' },
  healthy: { label: 'canvas.state.healthy.label', description: 'canvas.state.healthy.description' },
  review_due: { label: 'canvas.state.review_due.label', description: 'canvas.state.review_due.description' },
  expired: { label: 'canvas.state.expired.label', description: 'canvas.state.expired.description' },
  recovery_due: { label: 'canvas.state.recovery_due.label', description: 'canvas.state.recovery_due.description' },
  recovery_waiting: { label: 'canvas.state.recovery_waiting.label', description: 'canvas.state.recovery_waiting.description' },
  traffic_fresh: { label: 'canvas.state.traffic_fresh.label', description: 'canvas.state.traffic_fresh.description' },
};

// FR-UI-042 (2026-12-26): one flow is a real swimlane, not a single compressed row.
// Stages alternate between an upper and a lower row like the original single-flow
// canvas (entry low -> queue high -> gates low -> execute high -> next low), and
// every site is wrapped in its own tinted section with a header and breathing room.
const WORLD_W = 1420;
const NODE_W = 176;
const NODE_H = 82;
const SITE_X = 16;
const SITE_W = WORLD_W - SITE_X * 2;
const LANE_X = SITE_X + 14;
const LANE_W = SITE_W - 28;
const ACCOUNT_W = 148;
const MODEL_LABEL_W = 186;
const STAGE_X: Record<CanvasNodeId, number> = {
  entry: 208,
  queue: 444,
  gates: 680,
  execute: 916,
  next: 1152,
};
const STAGE_Y: Record<CanvasNodeId, number> = {
  entry: 118,
  queue: 16,
  gates: 118,
  execute: 16,
  next: 118,
};
const SITE_HEADER_H = 46;
const LANE_H = 238;
const LANE_GAP = 16;
const SITE_PAD_BOTTOM = 18;
const SITE_GAP = 26;
const WORLD_PAD_TOP = 52;
const WORLD_PAD_BOTTOM = 28;
const MINIMAP_W = 178;
const MINIMAP_H = 104;
const PAGE_SIZE = 10;
const DASH = '—';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.8;

interface FlowLayout {
  flow: CanvasFlow;
  y: number;
  index: number;
}

interface GroupLayout {
  siteId: number;
  accountId?: number;
  siteName: string;
  accountName?: string;
  modelView?: boolean;
  budget: CanvasSiteBudget | undefined;
  flows: FlowLayout[];
  total: number;
  y: number;
  height: number;
  accent: number;
}

function buildLayout(
  flows: CanvasFlow[],
  siteBudgets: CanvasSiteBudget[] | undefined,
): { groups: GroupLayout[]; worldHeight: number } {
  const budgetBySite = new Map((siteBudgets ?? []).map((budget) => [budget.siteId, budget]));
  const bySite = new Map<number, CanvasFlow[]>();
  for (const flow of flows) {
    const current = bySite.get(flow.siteId) ?? [];
    current.push(flow);
    bySite.set(flow.siteId, current);
  }
  const groupSeed = [...bySite.entries()].map(([siteId, siteFlows]) => ({
    siteId,
    siteName: siteFlows[0]?.siteName ?? `#${siteId}`,
    budget: budgetBySite.get(siteId),
    siteFlows: [...siteFlows].sort((a, b) => b.total - a.total || a.accountId - b.accountId),
    total: siteFlows.reduce((sum, flow) => sum + flow.total, 0),
  }));
  groupSeed.sort((a, b) => b.total - a.total || a.siteId - b.siteId);
  let y = WORLD_PAD_TOP;
  const groups: GroupLayout[] = groupSeed.map((group, groupIndex) => {
    const startY = y;
    const groupFlows: FlowLayout[] = group.siteFlows.map((flow, flowIndex) => {
      const item = {
        flow,
        y: startY + SITE_HEADER_H + flowIndex * (LANE_H + LANE_GAP),
        index: flowIndex,
      };
      return item;
    });
    const height =
      SITE_HEADER_H +
      group.siteFlows.length * LANE_H +
      Math.max(0, group.siteFlows.length - 1) * LANE_GAP +
      SITE_PAD_BOTTOM;
    y = startY + height + SITE_GAP;
    return {
      siteId: group.siteId,
      siteName: group.siteName,
      budget: group.budget,
      flows: groupFlows,
      total: group.total,
      y: startY,
      height,
      accent: groupIndex % 6,
    };
  });
  return { groups, worldHeight: Math.max(560, Math.ceil(y - SITE_GAP + WORLD_PAD_BOTTOM)) };
}

/**
 * FR-UI-044: group the account's model-level flows by real `(site, account)`.
 * Each group header is one upstream account, each lane is one routing model.
 */
function buildModelLayout(
  flows: CanvasFlow[],
  siteBudgets: CanvasSiteBudget[] | undefined,
): { groups: GroupLayout[]; worldHeight: number } {
  void siteBudgets;
  const byAccount = new Map<
    string,
    {
      siteId: number;
      accountId: number;
      siteName: string;
      accountName: string;
      flows: CanvasModelFlow[];
      total: number;
    }
  >();
  for (const flow of flows) {
    const modelFlow = flow as CanvasModelFlow;
    if (typeof modelFlow.model !== 'string') continue;
    const key = `${flow.siteId}:${flow.accountId}`;
    let group = byAccount.get(key);
    if (!group) {
      group = {
        siteId: flow.siteId,
        accountId: flow.accountId,
        siteName: flow.siteName,
        accountName: flow.accountName,
        flows: [],
        total: 0,
      };
      byAccount.set(key, group);
    }
    group.flows.push(modelFlow);
    group.total += flow.total;
  }
  const seed = [...byAccount.values()].sort(
    (a, b) => b.total - a.total || a.siteId - b.siteId || a.accountId - b.accountId,
  );
  let y = WORLD_PAD_TOP;
  const groups: GroupLayout[] = seed.map((group, groupIndex) => {
    const startY = y;
    const groupFlows: FlowLayout[] = [...group.flows]
      .sort(
        (a, b) =>
          b.total - a.total ||
          b.recentExecutions - a.recentExecutions ||
          (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
      )
      .map((flow, flowIndex) => ({
        flow,
        y: startY + SITE_HEADER_H + flowIndex * (LANE_H + LANE_GAP),
        index: flowIndex,
      }));
    const height =
      SITE_HEADER_H +
      groupFlows.length * LANE_H +
      Math.max(0, groupFlows.length - 1) * LANE_GAP +
      SITE_PAD_BOTTOM;
    y = startY + height + SITE_GAP;
    return {
      siteId: group.siteId,
      accountId: group.accountId,
      siteName: group.siteName,
      accountName: group.accountName,
      modelView: true,
      budget: undefined,
      flows: groupFlows,
      total: group.total,
      y: startY,
      height,
      accent: groupIndex % 6,
    };
  });
  return { groups, worldHeight: Math.max(560, Math.ceil(y - SITE_GAP + WORLD_PAD_BOTTOM)) };
}

/** Smooth S-curve between the right edge of one stage and the left edge of the next. */
function stagePath(from: CanvasNodeId, to: CanvasNodeId, laneY: number): string {
  const x1 = STAGE_X[from] + NODE_W;
  const y1 = laneY + STAGE_Y[from] + NODE_H / 2;
  const x2 = STAGE_X[to];
  const y2 = laneY + STAGE_Y[to] + NODE_H / 2;
  const gap = x2 - x1;
  return `M ${x1} ${y1} C ${x1 + gap * 0.55} ${y1}, ${x2 - gap * 0.55} ${y2}, ${x2} ${y2}`;
}

/** Dashed return path: next (low) -> lane bottom -> up through the gap into queue (high). */
function loopPath(laneY: number): string {
  const nextCx = STAGE_X.next + NODE_W / 2;
  const queueCx = STAGE_X.queue + NODE_W / 2;
  const nextBottom = laneY + STAGE_Y.next + NODE_H;
  const queueBottom = laneY + STAGE_Y.queue + NODE_H;
  const loopY = laneY + LANE_H - 14;
  const radius = 10;
  return (
    `M ${nextCx} ${nextBottom} L ${nextCx} ${loopY - radius} ` +
    `Q ${nextCx} ${loopY} ${nextCx - radius} ${loopY} ` +
    `L ${queueCx + radius} ${loopY} Q ${queueCx} ${loopY} ${queueCx} ${loopY - radius} ` +
    `L ${queueCx} ${queueBottom}`
  );
}

function fmt(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function MultiFlowCanvas({ model, empty = false, view: canvasView = 'account' }: MultiFlowCanvasProps) {
  const { t, i18n } = useTranslation('probeWorkspace');
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '') || 'mf';
  const isModelView = canvasView === 'model';
  const flowList = model.flows ?? [];
  const layout = useMemo(
    () => (isModelView ? buildModelLayout(flowList, model.siteBudgets) : buildLayout(flowList, model.siteBudgets)),
    [isModelView, flowList, model.siteBudgets],
  );
  const { groups, worldHeight } = layout;
  const layoutKey = groups
    .map(
      (group) =>
        `${group.siteId}:${group.accountId ?? ''}:${group.flows.map((flow) => flow.flow.id).join(',')}`,
    )
    .join('|');
  const showEmpty = empty || (!isModelView && model.total === 0) || flowList.length === 0;
  const isFilteredEmpty = !empty && model.total > 0 && flowList.length === 0;
  const filteredEmptyText = isModelView
    ? t('canvas.labels.emptyFilterModels')
    : t('canvas.labels.emptyFilter');

  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const closeRef = useRef<HTMLButtonElement>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [selected, setSelected] = useState<{ flowId: string; nodeId: CanvasNodeId; stateId: string } | null>(null);
  const [page, setPage] = useState(1);
  const dragRef = useRef<{ pointerId: number; x: number; y: number; vx: number; vy: number } | null>(null);

  const translate = useCallback(
    (key: string, fallback: string): string => {
      const value = t(key, { defaultValue: fallback });
      return value === key && !fallback ? '' : value;
    },
    [t],
  );
  const nodeText = useCallback(
    (node: CanvasNode, field: NodeTextField): string =>
      translate(NODE_TEXT_KEYS[node.id][field], node[field]),
    [translate],
  );
  const stateLabel = useCallback(
    (state: CanvasState): string => {
      const keys = STATE_TEXT_KEYS[state.id];
      return keys ? translate(keys.label, state.label) : state.label;
    },
    [translate],
  );
  const metaText = useCallback(
    (meta: string): string => {
      const keys = STATE_TEXT_KEYS[meta];
      return keys ? translate(keys.label, meta) : meta;
    },
    [translate],
  );

  const fit = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width <= 0 || height <= 0) return;
    // FR-UI-042: readability first. The canvas fits width (readable node text) and
    // lets the taller swimlane stack pan vertically instead of shrinking every
    // node until it is unreadable just to show all sites at once.
    const usableWidth = Math.max(320, width - 24);
    const k = Math.max(MIN_ZOOM, Math.min(usableWidth / WORLD_W, 1.04));
    const scaledHeight = worldHeight * k;
    setView({
      k,
      x: (width - WORLD_W * k) / 2,
      y: scaledHeight + 20 <= height ? (height - scaledHeight) / 2 : 12,
    });
  }, [worldHeight]);

  useEffect(() => {
    const frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [fit, layoutKey]);

  useEffect(() => {
    const onResize = () => fit();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fit]);

  useEffect(() => {
    if (selected && !flowList.some((flow) => flow.id === selected.flowId)) {
      setSelected(null);
    }
  }, [flowList, selected]);

  const zoomAt = useCallback((clientX: number, clientY: number, factor: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    setView((current) => {
      const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.k * factor));
      const wx = (px - current.x) / current.k;
      const wy = (py - current.y) / current.k;
      return { k, x: px - wx * k, y: py - wy * k };
    });
  }, []);

  const onWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0014));
      } else {
        setView((current) => ({
          ...current,
          x: current.x - event.deltaX,
          y: current.y - event.deltaY,
        }));
      }
    },
    [zoomAt],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('.mf-node, .mf-toolbar, .mf-status, .mf-minimap, .mf-inspector')) return;
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      vx: view.x,
      vy: view.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.classList.add('is-dragging');
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setView((current) => ({
      ...current,
      x: drag.vx + (event.clientX - drag.x),
      y: drag.vy + (event.clientY - drag.y),
    }));
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.classList.remove('is-dragging');
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be gone after a cancelled drag.
    }
  };

  const targetFlow = selected ? flowList.find((flow) => flow.id === selected.flowId) : undefined;
  const targetModelFlow =
    targetFlow && isModelView ? (targetFlow as CanvasModelFlow) : undefined;
  const targetNode = selected ? targetFlow?.nodes.find((node) => node.id === selected.nodeId) : undefined;
  const activeState =
    targetNode && selected
      ? targetNode.states.find((state) => state.id === selected.stateId)
        ?? targetNode.states.find((state) => state.id === targetNode.defaultState)
        ?? targetNode.states[0]
      : undefined;
  const items =
    targetFlow && targetNode && activeState
      ? targetFlow.itemsFor[targetNode.id]?.[activeState.id] ?? []
      : [];
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageItems = items.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const countUnit = targetNode?.rowKind === 'event'
    ? t('canvas.labels.eventUnit')
    : t('canvas.labels.evidenceUnit');

  useEffect(() => {
    if (!selected) return;
    const frame = requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [selected?.flowId, selected?.nodeId]);

  const openNode = (flow: CanvasFlow, node: CanvasNode) => {
    lastFocusRef.current = nodeRefs.current.get(`${flow.id}:${node.id}`) ?? null;
    setSelected({ flowId: flow.id, nodeId: node.id, stateId: node.defaultState });
    setPage(1);
  };

  const closeInspector = () => {
    setSelected(null);
    const last = lastFocusRef.current;
    if (last) requestAnimationFrame(() => last.focus({ preventScroll: true }));
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && selected) {
      event.stopPropagation();
      closeInspector();
    }
  };

  if (showEmpty) {
    return (
      <section
        className="mf mf-empty-shell"
        aria-label={isModelView ? t('canvas.labels.modelCanvasAria') : t('canvas.labels.canvasAria')}
      >
        <div className="mf-empty" role="status">
          <span className="mf-empty-mark" aria-hidden="true" />
          <p>{isFilteredEmpty ? filteredEmptyText : t('canvas.labels.empty')}</p>
        </div>
      </section>
    );
  }

  const viewport = typeof window !== 'undefined' ? viewportRef.current : null;
  const viewportWidth = viewport?.clientWidth ?? 0;
  const viewportHeight = viewport?.clientHeight ?? 0;
  const miniSx = MINIMAP_W / WORLD_W;
  const miniSy = MINIMAP_H / worldHeight;
  const visibleWorldX = viewportWidth > 0 ? Math.max(0, -view.x / view.k) : 0;
  const visibleWorldY = viewportHeight > 0 ? Math.max(0, -view.y / view.k) : 0;
  const visibleWorldW = viewportWidth > 0 ? Math.min(WORLD_W, viewportWidth / view.k) : WORLD_W;
  const visibleWorldH = viewportHeight > 0 ? Math.min(worldHeight, viewportHeight / view.k) : worldHeight;

  const budgetStatus = (budget: CanvasSiteBudget | undefined): string => {
    if (!budget || budget.hourUsed === null) return t('canvas.flow.siteUnknown');
    return budget.full ? t('canvas.flow.siteFull') : t('canvas.flow.siteOpen');
  };

  return (
    <section
      className="mf"
      aria-label={isModelView ? t('canvas.labels.modelCanvasAria') : t('canvas.labels.canvasAria')}
      onKeyDown={handleKeyDown}
    >
      <div
        className="mf-viewport"
        ref={viewportRef}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        title={t('canvas.labels.hint')}
        onDoubleClick={(event) => {
          const target = event.target as HTMLElement;
          if (!target.closest('.mf-node, .mf-toolbar, .mf-status, .mf-minimap, .mf-inspector')) fit();
        }}
      >
        <div
          className="mf-world"
          ref={worldRef}
          style={{
            width: WORLD_W,
            height: worldHeight,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
          }}
        >
          <svg
            className="mf-edges"
            width={WORLD_W}
            height={worldHeight}
            viewBox={`0 0 ${WORLD_W} ${worldHeight}`}
            aria-hidden="true"
          >
            <defs>
              <marker
                id={`${uid}-arrow`}
                viewBox="0 0 10 10"
                refX="8.4"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
              </marker>
            </defs>
            {groups.flatMap((group) =>
              group.flows.flatMap((flowLayout) => {
                const { flow, y } = flowLayout;
                const active = selected?.flowId === flow.id;
                const edgeClass = `mf-edge${selected ? (active ? ' is-hot' : ' is-dim') : ''}`;
                const edges = STAGE_ORDER.slice(0, -1).map((stage, index) => {
                  const next = STAGE_ORDER[index + 1];
                  return (
                    <path
                      key={`${flow.id}-${stage}-${next}`}
                      className={edgeClass}
                      d={stagePath(stage, next, y)}
                      markerEnd={`url(#${uid}-arrow)`}
                    />
                  );
                });
                edges.push(
                  <path
                    key={`${flow.id}-loop`}
                    className={`${edgeClass} is-loop`}
                    d={loopPath(y)}
                    markerEnd={`url(#${uid}-arrow)`}
                  />,
                );
                return edges;
              }),
            )}
          </svg>

          {groups.map((group, groupIndex) => {
            const budget = group.budget;
            const known = Boolean(budget && budget.hourUsed !== null);
            const tone = !known ? 'unknown' : budget?.full ? 'full' : 'open';
            return (
              <section
                key={`${group.modelView ? 'account' : 'site'}-${group.siteId}-${group.accountId ?? ''}`}
                className={`mf-site-group mf-site-tone-${group.accent}${group.modelView ? ' mf-model-group' : ''}`}
                style={{ top: group.y, left: SITE_X, width: SITE_W, height: group.height }}
                aria-label={group.modelView ? `${group.siteName} / ${group.accountName ?? ''}` : group.siteName}
              >
                {group.modelView ? (
                  <header className="mf-site-row mf-account-row">
                    <span className="mf-site-badge" aria-hidden="true">
                      {String(groupIndex + 1).padStart(2, '0')}
                    </span>
                    <span className="mf-account-row-overline">
                      {t('canvas.flow.accountOverline')}
                    </span>
                    <span className="mf-site-name">
                      {group.siteName} / {group.accountName}
                    </span>
                    <span className="mf-site-counts">
                      <span className="mf-site-meta">
                        {t('canvas.flow.accountModels', { count: group.flows.length })}
                      </span>
                      <span className="mf-site-meta">
                        {t('canvas.flow.siteTotal', { count: fmt(group.total) })}
                      </span>
                    </span>
                  </header>
                ) : (
                  <header className="mf-site-row">
                    <span className="mf-site-badge" aria-hidden="true">
                      {String(groupIndex + 1).padStart(2, '0')}
                    </span>
                    <span className="mf-site-name">{group.siteName}</span>
                    <span className={`mf-budget mf-budget-${tone}`}>
                      {t('canvas.flow.siteBudget', {
                        used: known ? fmt(budget?.hourUsed ?? 0) : DASH,
                        budget: budget?.hourBudget ?? 30,
                      })}
                      <i aria-hidden="true">·</i>
                      {budgetStatus(budget)}
                    </span>
                    <span className="mf-site-counts">
                      <span className="mf-site-meta">
                        {t('canvas.flow.siteAccounts', { count: group.flows.length })}
                      </span>
                      <span className="mf-site-meta">
                        {t('canvas.flow.siteTotal', { count: fmt(group.total) })}
                      </span>
                    </span>
                  </header>
                )}

                {group.flows.map((flowLayout) => {
                  const { flow, y } = flowLayout;
                  const modelFlow = isModelView ? (flow as CanvasModelFlow) : null;
                  const nodeMap = new Map(flow.nodes.map((node) => [node.id, node]));
                  const laneActive = selected?.flowId === flow.id;
                  return (
                    <div
                      key={`flow-${flow.id}`}
                      className={`mf-lane${laneActive ? ' is-active' : ''}`}
                      style={{ top: y - group.y, left: LANE_X - SITE_X, width: LANE_W, height: LANE_H }}
                    >
                      <span className="mf-lane-rail" aria-hidden="true" />
                      {modelFlow ? (
                        <div
                          className="mf-account-label mf-model-label"
                          style={{ top: 66, left: 18, width: MODEL_LABEL_W }}
                          title={modelFlow.model}
                        >
                          <span className="mf-account-overline">
                            {t('canvas.flow.modelOverline')}
                          </span>
                          <span className="mf-account-name">{modelFlow.model}</span>
                          <span className="mf-model-protocols">
                            {(modelFlow.protocols ?? []).join(' / ') || DASH}
                          </span>
                          <span className="mf-account-total">
                            {fmt(flow.total)} {t('canvas.labels.evidenceUnit')} ·{' '}
                            {t('canvas.flow.modelKeys', { count: modelFlow.tokenCount ?? 0 })}
                          </span>
                        </div>
                      ) : (
                        <div
                          className="mf-account-label"
                          style={{ top: 76, left: 18, width: ACCOUNT_W }}
                        >
                          <span className="mf-account-overline">
                            {t('canvas.flow.accountOverline')}
                          </span>
                          <span className="mf-account-name">{flow.accountName}</span>
                          <span className="mf-account-total">
                            {fmt(flow.total)} {t('canvas.labels.evidenceUnit')}
                          </span>
                        </div>
                      )}
                      {STAGE_ORDER.map((stageId) => {
                        const node = nodeMap.get(stageId);
                        if (!node) return null;
                        const active = selected?.flowId === flow.id && selected.nodeId === node.id;
                        const refKey = `${flow.id}:${node.id}`;
                        const micro = node.states
                          .filter((state) => state.count > 0)
                          .slice(0, 2)
                          .map((state) => `${stateLabel(state)} ${fmt(state.count)}`)
                          .join(' · ');
                        return (
                          <button
                            key={refKey}
                            type="button"
                            ref={(element) => {
                              if (element) nodeRefs.current.set(refKey, element);
                              else nodeRefs.current.delete(refKey);
                            }}
                            className={`mf-node mf-tone-${node.tone}${active ? ' is-selected' : ''}`}
                            style={{
                              left: STAGE_X[node.id] - LANE_X,
                              top: STAGE_Y[node.id],
                              width: NODE_W,
                              height: NODE_H,
                            }}
                            onClick={() => openNode(flow, node)}
                            aria-label={`${node.num} ${nodeText(node, 'name')} — ${node.metric} ${nodeText(node, 'metricUnit')}`}
                          >
                            <span className="mf-node-top">
                              <span className="mf-node-num">{node.num}</span>
                              <span className="mf-node-name">{nodeText(node, 'name')}</span>
                            </span>
                            <span className="mf-node-metric">
                              {node.metric}
                              <span className="mf-node-unit">{nodeText(node, 'metricUnit')}</span>
                            </span>
                            <span className="mf-node-states">{micro}</span>
                          </button>
                        );
                      })}
                      <span
                        className="mf-loop-mark"
                        aria-hidden="true"
                        style={{
                          left:
                            (STAGE_X.next + NODE_W / 2 + STAGE_X.queue + NODE_W / 2) / 2 - LANE_X,
                          top: LANE_H - 14,
                        }}
                      >
                        ↻ {t('canvas.flow.loopLabel')}
                      </span>
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>

        <div className="mf-toolbar" role="toolbar" aria-label={t('canvas.labels.toolbarAria')}>
          <button
            type="button"
            aria-label={t('canvas.labels.zoomOut')}
            onClick={() => {
              const viewport = viewportRef.current;
              if (viewport) {
                const rect = viewport.getBoundingClientRect();
                zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.86);
              }
            }}
          >
            −
          </button>
          <span className="mf-zoom-label">{Math.round(view.k * 100)}%</span>
          <button
            type="button"
            aria-label={t('canvas.labels.zoomIn')}
            onClick={() => {
              const viewport = viewportRef.current;
              if (viewport) {
                const rect = viewport.getBoundingClientRect();
                zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.16);
              }
            }}
          >
            +
          </button>
          <span className="mf-toolbar-sep" aria-hidden="true" />
          <button type="button" className="mf-fit" onClick={fit}>
            {t('canvas.labels.fit')}
          </button>
        </div>

        <div className="mf-status">
          <span className="mf-status-dot" aria-hidden="true" />
          <span>
            {isModelView
              ? t('canvas.flow.statusModels', {
                  flows: flowList.length,
                  accounts: groups.length,
                })
              : t('canvas.flow.statusFlows', {
                  flows: flowList.length,
                  sites: groups.length,
                })}
          </span>
          <span className="mf-status-sep" aria-hidden="true" />
          <span>{t('canvas.labels.snapshot', { time: model.generatedAt ? new Date(model.generatedAt).toLocaleString(i18n.language === 'en-US' ? 'en-US' : 'zh-CN', { timeZone: model.timeZone ?? 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : DASH })}</span>
        </div>

        <div className="mf-minimap" aria-label={t('canvas.labels.minimapAria')}>
          {groups.map((group) => (
            <span
              key={`mini-site-${group.siteId}-${group.accountId ?? ''}`}
              className={`mf-mini-site mf-site-tone-${group.accent}`}
              style={{
                left: SITE_X * miniSx,
                top: group.y * miniSy,
                width: SITE_W * miniSx,
                height: Math.max(3, group.height * miniSy),
              }}
            >
              {group.flows.map((flowLayout) => (
                <span
                  key={`mini-${flowLayout.flow.id}`}
                  className="mf-mini-flow"
                  style={{
                    left: (LANE_X - SITE_X) * miniSx,
                    top: (flowLayout.y - group.y) * miniSy,
                    width: LANE_W * miniSx,
                    height: Math.max(2, LANE_H * miniSy),
                  }}
                />
              ))}
            </span>
          ))}
          <span
            className="mf-mini-view"
            style={{
              left: visibleWorldX * miniSx,
              top: visibleWorldY * miniSy,
              width: Math.max(8, visibleWorldW * miniSx),
              height: Math.max(6, visibleWorldH * miniSy),
            }}
          />
        </div>
      </div>

      <aside
        className={`mf-inspector${targetNode ? ' is-open' : ''}`}
        role="dialog"
        aria-modal="false"
        aria-label={t('canvas.labels.inspectorAria')}
        aria-hidden={!targetNode}
      >
        {targetNode && targetFlow && activeState ? (
          <>
            <header className="mf-inspector-head">
              <div>
                <div className="mf-inspector-kicker">
                  {targetModelFlow
                    ? `${t('canvas.flow.modelInspectorKicker')} · ${targetFlow.siteName} / ${targetFlow.accountName} / ${targetModelFlow.model}`
                    : `${t('canvas.flow.inspectorKicker')} · ${targetFlow.siteName} / ${targetFlow.accountName}`}
                </div>
                <h2>
                  {targetNode.num} {nodeText(targetNode, 'name')}
                </h2>
                <p>{nodeText(targetNode, 'caption')}</p>
              </div>
              <button
                type="button"
                className="mf-close"
                ref={closeRef}
                onClick={closeInspector}
                aria-label={t('canvas.labels.close')}
              >
                ×
              </button>
            </header>
            <div className="mf-state-list">
              {targetNode.states.map((state) => (
                <button
                  key={state.id}
                  type="button"
                  className={`mf-state-chip${state.id === activeState.id ? ' is-active' : ''}`}
                  aria-pressed={state.id === activeState.id}
                  onClick={() => {
                    setSelected((current) =>
                      current ? { ...current, stateId: state.id } : current,
                    );
                    setPage(1);
                  }}
                >
                  {stateLabel(state)} <b>{fmt(state.count)}</b>
                </button>
              ))}
            </div>
            <div className="mf-list-head">
              <span>{stateLabel(activeState)}</span>
              <span>
                {fmt(activeState.count)} {countUnit}
              </span>
            </div>
            <div className="mf-list">
              {pageItems.length === 0 ? (
                <div className="mf-list-empty">{t('canvas.labels.emptyState')}</div>
              ) : (
                pageItems.map((item) => (
                  <div key={item.id} className="mf-row">
                    <div className="mf-row-top">
                      <span className="mf-row-title">{item.title}</span>
                      <span className="mf-proto">{item.protocol}</span>
                      <span className="mf-row-when">{item.when}</span>
                    </div>
                    <div className="mf-row-sub">
                      <span>{item.subtitle}</span>
                      {item.meta ? (
                        <>
                          <span className="mf-row-sep" aria-hidden="true">·</span>
                          <span>{metaText(item.meta)}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
            <footer className="mf-pager">
              <button
                type="button"
                onClick={() => setPage(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
              >
                {t('canvas.labels.prev')}
              </button>
              <span>{t('canvas.labels.page', { page: safePage, total: totalPages })}</span>
              <button
                type="button"
                onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
              >
                {t('canvas.labels.next')}
              </button>
            </footer>
          </>
        ) : null}
      </aside>
    </section>
  );
}

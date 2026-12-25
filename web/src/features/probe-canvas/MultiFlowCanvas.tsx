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
  CanvasNode,
  CanvasNodeId,
  CanvasSiteBudget,
  CanvasState,
} from './canvas-contract';
import './MultiFlowCanvas.css';

export interface MultiFlowCanvasProps {
  model: CanvasModel;
  empty?: boolean;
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

const WORLD_W = 1240;
const NODE_W = 168;
const NODE_H = 68;
const ACCOUNT_X = 12;
const ACCOUNT_W = 150;
const STAGE_X: Record<CanvasNodeId, number> = {
  entry: 176,
  queue: 394,
  gates: 612,
  execute: 830,
  next: 1048,
};
const GROUP_HEADER_H = 24;
const FLOW_ROW_H = 86;
const GROUP_GAP = 8;
const MINIMAP_W = 178;
const MINIMAP_H = 78;
const PAGE_SIZE = 10;
const DASH = '—';
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 1.8;

interface FlowLayout {
  flow: CanvasFlow;
  y: number;
}

interface GroupLayout {
  siteId: number;
  siteName: string;
  budget: CanvasSiteBudget | undefined;
  flows: FlowLayout[];
  total: number;
  y: number;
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
  let y = 34;
  const groups: GroupLayout[] = groupSeed.map((group) => {
    const startY = y;
    y += GROUP_HEADER_H;
    const groupFlows: FlowLayout[] = group.siteFlows.map((flow) => {
      const item = { flow, y };
      y += FLOW_ROW_H;
      return item;
    });
    y += GROUP_GAP;
    return {
      siteId: group.siteId,
      siteName: group.siteName,
      budget: group.budget,
      flows: groupFlows,
      total: group.total,
      y: startY,
    };
  });
  return { groups, worldHeight: Math.max(520, Math.ceil(y)) };
}

function fmt(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function MultiFlowCanvas({ model, empty = false }: MultiFlowCanvasProps) {
  const { t, i18n } = useTranslation('probeWorkspace');
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '') || 'mf';
  const flowList = model.flows ?? [];
  const layout = useMemo(() => buildLayout(flowList, model.siteBudgets), [flowList, model.siteBudgets]);
  const { groups, worldHeight } = layout;
  const layoutKey = groups
    .map((group) => `${group.siteId}:${group.flows.map((flow) => flow.flow.id).join(',')}`)
    .join('|');
  const showEmpty = empty || model.total === 0 || flowList.length === 0;
  const isFilteredEmpty = !empty && model.total > 0 && flowList.length === 0;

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
    const usableWidth = width > 980 ? width - 200 : width;
    const k = Math.max(
      MIN_ZOOM,
      Math.min((usableWidth - 26) / WORLD_W, (height - 28) / worldHeight, 1.08),
    );
    setView({
      k,
      x: 12 + (usableWidth - WORLD_W * k) / 2,
      y: (height - worldHeight * k) / 2,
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
      <section className="mf mf-empty-shell" aria-label={t('canvas.labels.canvasAria')}>
        <div className="mf-empty" role="status">
          <span className="mf-empty-mark" aria-hidden="true" />
          <p>{t(isFilteredEmpty ? 'canvas.labels.emptyFilter' : 'canvas.labels.empty')}</p>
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
      aria-label={t('canvas.labels.canvasAria')}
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
                  const x1 = STAGE_X[stage] + NODE_W;
                  const y1 = y + NODE_H / 2;
                  const x2 = STAGE_X[next];
                  return (
                    <path
                      key={`${flow.id}-${stage}-${next}`}
                      className={edgeClass}
                      d={`M ${x1} ${y1} L ${x2} ${y1}`}
                      markerEnd={`url(#${uid}-arrow)`}
                    />
                  );
                });
                const nextX = STAGE_X.next + NODE_W / 2;
                const queueX = STAGE_X.queue + NODE_W / 2;
                const bottom = y + NODE_H - 2;
                edges.push(
                  <path
                    key={`${flow.id}-loop`}
                    className={`${edgeClass} is-loop`}
                    d={`M ${nextX} ${bottom} C ${nextX} ${bottom + 18} ${queueX} ${bottom + 18} ${queueX} ${bottom}`}
                    markerEnd={`url(#${uid}-arrow)`}
                  />,
                );
                return edges;
              }),
            )}
          </svg>

          {groups.map((group) => {
            const budget = group.budget;
            const known = Boolean(budget && budget.hourUsed !== null);
            const tone = !known ? 'unknown' : budget?.full ? 'full' : 'open';
            return (
              <div
                key={`site-${group.siteId}`}
                className="mf-site-row"
                style={{ top: group.y, left: 10, width: WORLD_W - 20 }}
              >
                <span className="mf-site-name">{group.siteName}</span>
                <span className={`mf-budget mf-budget-${tone}`}>
                  {t('canvas.flow.siteBudget', {
                    used: known ? fmt(budget?.hourUsed ?? 0) : DASH,
                    budget: budget?.hourBudget ?? 30,
                  })}
                  <i aria-hidden="true">·</i>
                  {budgetStatus(budget)}
                </span>
                <span className="mf-site-meta">
                  {t('canvas.flow.siteAccounts', { count: group.flows.length })}
                </span>
                <span className="mf-site-meta">
                  {t('canvas.flow.siteTotal', { count: fmt(group.total) })}
                </span>
              </div>
            );
          })}

          {groups.flatMap((group) =>
            group.flows.map((flowLayout) => {
              const { flow, y } = flowLayout;
              const nodeMap = new Map(flow.nodes.map((node) => [node.id, node]));
              return (
                <div key={`flow-${flow.id}`}>
                  <div
                    className="mf-account-label"
                    style={{ top: y + 10, left: ACCOUNT_X, width: ACCOUNT_W }}
                  >
                    <span className="mf-account-name">{flow.accountName}</span>
                    <span className="mf-account-total">
                      {fmt(flow.total)} {t('canvas.labels.evidenceUnit')}
                    </span>
                  </div>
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
                        style={{ left: STAGE_X[node.id], top: y, width: NODE_W, height: NODE_H }}
                        onClick={() => openNode(flow, node)}
                        aria-label={`${node.num} ${nodeText(node, 'name')} — ${fmt(Number(node.metric.replaceAll(',', '')) || 0)} ${nodeText(node, 'metricUnit')}`}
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
                      left: (STAGE_X.next + NODE_W / 2 + STAGE_X.queue + NODE_W / 2) / 2,
                      top: y + NODE_H + 2,
                    }}
                  >
                    ↻
                  </span>
                </div>
              );
            }),
          )}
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
            {t('canvas.flow.statusFlows', {
              flows: flowList.length,
              sites: groups.length,
            })}
          </span>
          <span className="mf-status-sep" aria-hidden="true" />
          <span>{t('canvas.labels.snapshot', { time: model.generatedAt ? new Date(model.generatedAt).toLocaleString(i18n.language === 'en-US' ? 'en-US' : 'zh-CN', { timeZone: model.timeZone ?? 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : DASH })}</span>
        </div>

        <div className="mf-minimap" aria-label={t('canvas.labels.minimapAria')}>
          {groups.map((group) =>
            group.flows.map((flowLayout) => (
              <span
                key={`mini-${flowLayout.flow.id}`}
                className="mf-mini-flow"
                style={{
                  left: STAGE_X.entry * miniSx,
                  top: (flowLayout.y + 8) * miniSy,
                  width: (STAGE_X.next + NODE_W - STAGE_X.entry) * miniSx,
                  height: Math.max(2, (NODE_H - 8) * miniSy),
                }}
              />
            )),
          )}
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
                  {t('canvas.flow.inspectorKicker')} · {targetFlow.siteName} / {targetFlow.accountName}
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

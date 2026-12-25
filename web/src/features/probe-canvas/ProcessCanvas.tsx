// FR-UI-042: canvas-first probe flow view. This component is purely presentational:
// it consumes the CanvasModel contract, never fetches data and never writes state.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AimOutlined,
  CloseOutlined,
  LeftOutlined,
  MinusOutlined,
  PlusOutlined,
  RightOutlined,
} from '@ant-design/icons';
import type {
  CanvasModel,
  CanvasNode,
  CanvasNodeId,
  CanvasState,
  CanvasTone,
} from './canvas-contract';
import './ProcessCanvas.css';

export interface ProcessCanvasProps {
  /** Model built by canvas-model.ts from the real ledger snapshot. */
  model: CanvasModel;
  /** Forces the empty state even when a model is present (no snapshot yet). */
  empty?: boolean;
}

type NodeTextField = 'name' | 'eyebrow' | 'headline' | 'caption' | 'metricUnit';

// FR-UI-042: node copy is localized by stable node id. The model string is only the
// fallback (`defaultValue`) so a missing translation never renders a raw key.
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

// FR-UI-042: state labels/descriptions are localized by the shared state id vocabulary.
// Unknown state ids (new backend states) fall back to the model description verbatim.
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

const WORLD_W = 1420;
const WORLD_H = 730;
const MINIMAP_W = 178;
const MINIMAP_H = 78;
const MINI_X = MINIMAP_W / WORLD_W;
const MINI_Y = MINIMAP_H / WORLD_H;
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 1.8;
const PAGE_SIZE = 10;
const DASH = '—';

const STAGE_ORDER: readonly CanvasNodeId[] = ['entry', 'queue', 'gates', 'execute', 'next'];

interface Geometry {
  x: number;
  y: number;
  w: number;
  h: number;
}

// World geometry mirrors artifacts/process-design/canvas/canvas.js. Branch cards are a
// little taller than the prototype so their two-line description never clips.
const STAGE_GEOMETRY: Record<CanvasNodeId, Geometry> = {
  entry: { x: 30, y: 170, w: 230, h: 142 },
  queue: { x: 320, y: 60, w: 230, h: 142 },
  gates: { x: 610, y: 200, w: 230, h: 142 },
  execute: { x: 900, y: 60, w: 230, h: 142 },
  next: { x: 1190, y: 200, w: 230, h: 142 },
};

type BranchId = 'skip' | 'wait';
type SelectedId = CanvasNodeId | BranchId;
type EdgeKind = 'main' | 'loop' | 'branch' | 'warn';

const BRANCH_IDS: readonly BranchId[] = ['skip', 'wait'];

const BRANCH_GEOMETRY: Record<BranchId, Geometry> = {
  skip: { x: 45, y: 470, w: 200, h: 108 },
  wait: { x: 625, y: 480, w: 210, h: 108 },
};

// FR-UI-042: the two waiting branches are shortcuts into a concrete state of a stage
// node. Clicking "skip" opens entry/disabled; clicking "wait" opens gates/waiting.
const BRANCH_META: Record<BranchId, { target: CanvasNodeId; state: string; tone: CanvasTone }> = {
  skip: { target: 'entry', state: 'disabled', tone: 'muted' },
  wait: { target: 'gates', state: 'waiting', tone: 'warning' },
};

interface EdgeDef {
  id: string;
  from: SelectedId;
  to: SelectedId;
  d: string;
  kind: EdgeKind;
  labelPos: readonly [number, number];
}

const EDGE_DEFS: readonly EdgeDef[] = [
  { id: 'entry-queue', from: 'entry', to: 'queue', d: 'M260 241 C292 241 288 131 320 131', kind: 'main', labelPos: [292, 188] },
  { id: 'queue-gates', from: 'queue', to: 'gates', d: 'M550 131 C582 131 578 271 610 271', kind: 'main', labelPos: [581, 199] },
  { id: 'gates-execute', from: 'gates', to: 'execute', d: 'M840 271 C872 271 868 131 900 131', kind: 'main', labelPos: [871, 199] },
  { id: 'execute-next', from: 'execute', to: 'next', d: 'M1130 131 C1162 131 1158 271 1190 271', kind: 'main', labelPos: [1160, 199] },
  { id: 'next-queue', from: 'next', to: 'queue', d: 'M1305 342 C1305 690 435 690 435 202', kind: 'loop', labelPos: [870, 664] },
  { id: 'entry-skip', from: 'entry', to: 'skip', d: 'M145 312 C145 382 145 400 145 470', kind: 'branch', labelPos: [145, 390] },
  { id: 'gates-wait', from: 'gates', to: 'wait', d: 'M725 342 C725 408 730 424 730 480', kind: 'warn', labelPos: [728, 410] },
];

const MARKER_KINDS: readonly EdgeKind[] = ['main', 'loop', 'branch', 'warn'];

interface ViewState {
  x: number;
  y: number;
  k: number;
}

const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

function fmtCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH;
  return NUMBER_FORMAT.format(value);
}

/** Keep the status bar compact when the model exposes an ISO timestamp. */
function shortStamp(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .formatToParts(date)
    .reduce<Record<string, string>>((result, part) => {
      result[part.type] = part.value;
      return result;
    }, {});
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function toneClass(tone: CanvasTone): string {
  return `pc-tone-${tone}`;
}

export function ProcessCanvas({ model, empty = false }: ProcessCanvasProps) {
  const { t } = useTranslation('probeWorkspace');
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '') || 'pc';
  const hintId = `${uid}-hint`;
  const inspectorId = `${uid}-inspector`;
  const inspectorTitleId = `${uid}-inspector-title`;
  const listId = `${uid}-list`;

  const nodeById = useMemo(() => {
    const map = new Map<CanvasNodeId, CanvasNode>();
    for (const node of model?.nodes ?? []) map.set(node.id, node);
    return map;
  }, [model]);

  const stageNodes = useMemo(
    () => STAGE_ORDER
      .map((id) => nodeById.get(id))
      .filter((node): node is CanvasNode => node !== undefined),
    [nodeById],
  );

  const branchInfo = useMemo(() => {
    const build = (branch: BranchId) => {
      const meta = BRANCH_META[branch];
      const target = nodeById.get(meta.target);
      const state = target?.states.find((item) => item.id === meta.state);
      return { target, state };
    };
    return { skip: build('skip'), wait: build('wait') };
  }, [nodeById]);

  const [selectedId, setSelectedId] = useState<SelectedId | null>(null);
  const [activeStateId, setActiveStateId] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  const targetNode: CanvasNode | undefined = selectedId === null
    ? undefined
    : selectedId === 'skip' || selectedId === 'wait'
      ? branchInfo[selectedId].target
      : nodeById.get(selectedId);

  let activeState: CanvasState | undefined;
  if (targetNode) {
    if (selectedId === 'skip') {
      activeState = targetNode.states.find((state) => state.id === 'disabled');
    } else if (selectedId === 'wait') {
      activeState = targetNode.states.find((state) => state.id === 'waiting');
    } else {
      activeState = targetNode.states.find((state) => state.id === activeStateId)
        ?? targetNode.states.find((state) => state.id === targetNode.defaultState)
        ?? targetNode.states[0];
    }
  }
  const inspectorOpen = targetNode !== undefined;

  const items = targetNode && activeState
    ? model?.itemsFor?.[targetNode.id]?.[activeState.id] ?? []
    : [];
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageItems = items.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const countUnit = targetNode?.rowKind === 'event'
    ? t('canvas.labels.eventUnit')
    : t('canvas.labels.evidenceUnit');

  const showEmpty = empty || stageNodes.length === 0;

  const viewportRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Map<SelectedId, HTMLButtonElement>>(new Map());
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const lastSelectedRef = useRef<SelectedId | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const [view, setView] = useState<ViewState>({ x: 0, y: 0, k: 1 });
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 });
  const [dragging, setDragging] = useState(false);

  const fitView = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (vw <= 0 || vh <= 0) return;
    const k = Math.max(MIN_ZOOM, Math.min((vw - 32) / WORLD_W, (vh - 28) / WORLD_H, 1.12));
    setView({ k, x: (vw - WORLD_W * k) / 2, y: (vh - WORLD_H * k) / 2 });
  }, []);

  const zoomAt = useCallback((clientX: number, clientY: number, factor: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    setView((old) => {
      const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, old.k * factor));
      if (k === old.k) return old;
      const wx = (px - old.x) / old.k;
      const wy = (py - old.y) / old.k;
      return { k, x: px - wx * k, y: py - wy * k };
    });
  }, []);

  const zoomBy = useCallback((factor: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }, [zoomAt]);

  const closeInspector = useCallback(() => {
    setSelectedId(null);
    setActiveStateId(null);
    setPage(1);
  }, []);

  const openNode = useCallback((id: SelectedId) => {
    if (id === 'skip' || id === 'wait') {
      const info = branchInfo[id];
      if (!info.target || !info.state) return;
      setSelectedId(id);
      setActiveStateId(info.state.id);
    } else {
      const node = nodeById.get(id);
      if (!node) return;
      const defaultState = node.states.find((state) => state.id === node.defaultState) ?? node.states[0];
      setSelectedId(id);
      setActiveStateId(defaultState?.id ?? null);
    }
    setPage(1);
  }, [branchInfo, nodeById]);

  const visibleEdges = useMemo(
    () => EDGE_DEFS.filter((edge) => {
      const fromExists = edge.from === 'skip' || edge.from === 'wait' || nodeById.has(edge.from);
      const toExists = edge.to === 'skip' || edge.to === 'wait' || nodeById.has(edge.to);
      return fromExists && toExists;
    }),
    [nodeById],
  );

  const minimapView = useMemo(() => {
    const rx = Math.max(0, -view.x / view.k);
    const ry = Math.max(0, -view.y / view.k);
    const rw = Math.min(WORLD_W - rx, (viewportSize.w || 0) / view.k);
    const rh = Math.min(WORLD_H - ry, (viewportSize.h || 0) / view.k);
    return {
      left: Math.min(MINIMAP_W, Math.max(0, rx * MINI_X)),
      top: Math.min(MINIMAP_H, Math.max(0, ry * MINI_Y)),
      width: Math.max(10, Math.min(MINIMAP_W, rw * MINI_X)),
      height: Math.max(8, Math.min(MINIMAP_H, rh * MINI_Y)),
    };
  }, [view, viewportSize]);

  // Fit once the canvas has a real size; a zero-height mount waits for ResizeObserver.
  useLayoutEffect(() => {
    if (showEmpty) return;
    fitView();
  }, [showEmpty, fitView]);

  useEffect(() => {
    if (showEmpty) return;
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    setViewportSize({ w: viewport.clientWidth, h: viewport.clientHeight });
    let timer: number | undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setViewportSize({ w: width, h: height });
      if (width <= 0 || height <= 0) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => fitView(), 80);
    });
    observer.observe(viewport);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [showEmpty, fitView]);

  // Wheel needs a non-passive native listener so Ctrl/Meta + wheel can suppress the
  // browser's own page zoom and plain wheel can pan the canvas instead of the page.
  useEffect(() => {
    if (showEmpty) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      if (event.ctrlKey || event.metaKey) {
        zoomAt(event.clientX, event.clientY, Math.exp(-dy * 0.0014));
      } else {
        setView((old) => ({ ...old, x: old.x - dx, y: old.y - dy }));
      }
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [showEmpty, zoomAt]);

  // FR-UI-042: Escape closes the inspector; focus returns to the node that opened it.
  useEffect(() => {
    if (!inspectorOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      closeInspector();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectorOpen, closeInspector]);

  useEffect(() => {
    const previous = lastSelectedRef.current;
    lastSelectedRef.current = selectedId;
    if (selectedId !== null) {
      if (selectedId !== previous) closeButtonRef.current?.focus({ preventScroll: true });
      return;
    }
    if (previous !== null) nodeRefs.current.get(previous)?.focus({ preventScroll: true });
  }, [selectedId]);

  // A model refresh can remove the selected node; never leave a stale inspector open.
  useEffect(() => {
    if (selectedId !== null && !targetNode) {
      setSelectedId(null);
      setActiveStateId(null);
      setPage(1);
    }
  }, [selectedId, targetNode]);

  if (showEmpty) {
    return (
      <section className="pc pc-empty-shell" aria-label={t('canvas.labels.canvasAria')}>
        <div className="pc-empty" role="status">
          <span className="pc-empty-mark" aria-hidden="true" />
          <p className="pc-empty-text">{t('canvas.labels.empty')}</p>
        </div>
      </section>
    );
  }

  const translate = (
    key: string,
    fallback: string,
    params?: Record<string, string | number>,
  ): string => {
    const value = t(key, { defaultValue: fallback, ...params });
    return value === key && !fallback ? '' : value;
  };
  const countOf = (node: CanvasNode, ...ids: string[]): number =>
    node.states
      .filter((state) => ids.includes(state.id))
      .reduce((sum, state) => sum + (Number.isFinite(state.count) ? state.count : 0), 0);
  const headlineParams = (node: CanvasNode): Record<string, string> => {
    const count = (...ids: string[]) => fmtCount(countOf(node, ...ids));
    if (node.id === 'entry') {
      return { ready: count('ready'), disabled: count('disabled') };
    }
    if (node.id === 'queue') {
      return { p0: count('p0'), p1: count('p1'), p2: count('p2') };
    }
    if (node.id === 'gates') {
      return {
        budget: node.metric === DASH ? DASH : count('budget'),
        pass: count('pass'),
        waiting: count('waiting'),
      };
    }
    if (node.id === 'execute') {
      return { passed: count('passed'), failed: count('failed'), retry: count('retry') };
    }
    return {
      healthy: count('healthy'),
      due: count('review_due', 'expired', 'recovery_due'),
      waiting: count('recovery_waiting', 'traffic_fresh'),
    };
  };
  const nodeText = (
    node: CanvasNode,
    field: NodeTextField,
    params?: Record<string, string | number>,
  ): string => translate(NODE_TEXT_KEYS[node.id][field], node[field], params);
  const stateLabel = (state: CanvasState): string => {
    const keys = STATE_TEXT_KEYS[state.id];
    return keys ? translate(keys.label, state.label) : state.label;
  };
  const stateDescription = (state: CanvasState): string => {
    const keys = STATE_TEXT_KEYS[state.id];
    return keys ? translate(keys.description, state.description) : state.description;
  };
  const metaText = (meta: string): string => {
    const keys = STATE_TEXT_KEYS[meta];
    return keys ? translate(keys.label, meta) : meta;
  };
  const metricOf = (node: CanvasNode): string => node.metric || DASH;
  const joinParts = (parts: Array<string | undefined>): string => parts
    .filter((part): part is string => Boolean(part))
    .join(' ');

  const edgeLabels: Record<string, string> = {};
  {
    const entry = nodeById.get('entry');
    const queue = nodeById.get('queue');
    const gates = nodeById.get('gates');
    const execute = nodeById.get('execute');
    const next = nodeById.get('next');

    if (entry && queue) {
      edgeLabels['entry-queue'] = joinParts([metricOf(entry), nodeText(entry, 'metricUnit')]);
    }
    if (queue && gates) {
      edgeLabels['queue-gates'] = joinParts([metricOf(queue), nodeText(queue, 'metricUnit')]);
    }
    if (gates && execute) {
      const pass = gates.states.find((state) => state.id === 'pass');
      if (pass) edgeLabels['gates-execute'] = `${stateLabel(pass)} ${fmtCount(pass.count)}`;
    }
    if (execute && next) {
      const passed = execute.states.find((state) => state.id === 'passed')
        ?? execute.states.find((state) => state.id === execute.defaultState);
      if (passed) {
        const others = execute.states.filter((state) => state.id !== passed.id);
        const otherCount = others.reduce(
          (sum, state) => sum + (Number.isFinite(state.count) ? state.count : 0),
          0,
        );
        const head = `${stateLabel(passed)} ${fmtCount(passed.count)}`;
        edgeLabels['execute-next'] = others.length > 0
          ? `${head} · ${t('canvas.labels.other')} ${fmtCount(otherCount)}`
          : head;
      }
    }
    if (queue && next) edgeLabels['next-queue'] = t('canvas.labels.loop');
    if (entry && branchInfo.skip.state) {
      const state = branchInfo.skip.state;
      edgeLabels['entry-skip'] = `${fmtCount(state.count)} ${stateLabel(state)}`;
    }
    if (gates && branchInfo.wait.state) {
      const state = branchInfo.wait.state;
      edgeLabels['gates-wait'] = `${fmtCount(state.count)} ${stateLabel(state)}`;
    }
  }

  const targetTitle = targetNode ? `${targetNode.num} ${nodeText(targetNode, 'name')}` : '';
  const targetCaption = targetNode
    ? nodeText(targetNode, 'caption') || nodeText(targetNode, 'headline', headlineParams(targetNode))
    : '';

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest('[data-pc-pan-ignore], button, a, input, select, textarea')) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: view.x,
      originY: view.y,
    };
    try {
      viewport.setPointerCapture?.(event.pointerId);
    } catch {
      // Pointer capture is an enhancement; dragging still works without it.
    }
    setDragging(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setView((old) => ({
      ...old,
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    }));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const viewport = viewportRef.current;
    if (viewport?.hasPointerCapture?.(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    if (target?.closest('[data-pc-pan-ignore], button, a, input, select, textarea')) return;
    fitView();
  };

  const onViewportKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 120 : 40;
    switch (event.key) {
      case 'ArrowLeft':
        setView((old) => ({ ...old, x: old.x + step }));
        event.preventDefault();
        break;
      case 'ArrowRight':
        setView((old) => ({ ...old, x: old.x - step }));
        event.preventDefault();
        break;
      case 'ArrowUp':
        setView((old) => ({ ...old, y: old.y + step }));
        event.preventDefault();
        break;
      case 'ArrowDown':
        setView((old) => ({ ...old, y: old.y - step }));
        event.preventDefault();
        break;
      case '+':
      case '=':
        zoomBy(1.16);
        event.preventDefault();
        break;
      case '-':
      case '_':
        zoomBy(1 / 1.16);
        event.preventDefault();
        break;
      case '0':
        fitView();
        event.preventDefault();
        break;
      default:
        break;
    }
  };

  return (
    <section className="pc" aria-label={t('canvas.labels.canvasAria')} aria-describedby={hintId}>
      <div
        ref={viewportRef}
        className={`pc-viewport${dragging ? ' is-dragging' : ''}`}
        role="group"
        aria-label={t('canvas.labels.canvasAria')}
        aria-describedby={hintId}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => {
          dragRef.current = null;
          setDragging(false);
        }}
        onDoubleClick={onDoubleClick}
        onKeyDown={onViewportKeyDown}
      >
        <div
          className="pc-world"
          style={{
            width: WORLD_W,
            height: WORLD_H,
            transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.k})`,
          }}
        >
          <svg
            className="pc-edges"
            width={WORLD_W}
            height={WORLD_H}
            viewBox={`0 0 ${WORLD_W} ${WORLD_H}`}
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              {MARKER_KINDS.map((kind) => (
                <marker
                  key={kind}
                  id={`${uid}-arrow-${kind}`}
                  className={`pc-marker pc-marker-${kind}`}
                  viewBox="0 0 10 10"
                  refX="8.4"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" />
                </marker>
              ))}
            </defs>
            {visibleEdges.map((edge) => {
              const connected = selectedId === null
                || edge.from === selectedId
                || edge.to === selectedId;
              const className = `pc-edge pc-edge-${edge.kind}${connected ? '' : ' is-dim'}${selectedId !== null && connected ? ' is-hot' : ''}`;
              return (
                <path
                  key={edge.id}
                  className={className}
                  d={edge.d}
                  markerEnd={`url(#${uid}-arrow-${edge.kind})`}
                />
              );
            })}
          </svg>

          <div className="pc-edge-labels" aria-hidden="true">
            {visibleEdges.map((edge) => {
              const text = edgeLabels[edge.id];
              if (!text) return null;
              const connected = selectedId === null
                || edge.from === selectedId
                || edge.to === selectedId;
              const className = `pc-edge-label pc-edge-label-${edge.kind}${connected ? '' : ' is-dim'}${selectedId !== null && connected ? ' is-hot' : ''}`;
              return (
                <span
                  key={edge.id}
                  className={className}
                  style={{ left: edge.labelPos[0], top: edge.labelPos[1] }}
                >
                  {text}
                </span>
              );
            })}
          </div>

          <div className="pc-nodes">
            {stageNodes.map((node) => {
              const geometry = STAGE_GEOMETRY[node.id];
              const selected = selectedId === node.id;
              const microStates = node.states.filter((state) => state.count > 0).slice(0, 2);
              const name = nodeText(node, 'name');
              const eyebrow = nodeText(node, 'eyebrow');
              const headline = nodeText(node, 'headline', headlineParams(node));
              const unit = nodeText(node, 'metricUnit');
              const metric = metricOf(node);
              const ariaLabel = `${node.num} ${name} — ${metric}${unit ? ` ${unit}` : ''}${headline ? `. ${headline}` : ''}`;
              return (
                <button
                  key={node.id}
                  type="button"
                  ref={(element) => {
                    if (element) nodeRefs.current.set(node.id, element);
                    else nodeRefs.current.delete(node.id);
                  }}
                  className={`pc-card ${toneClass(node.tone)}${selected ? ' is-selected' : ''}`}
                  style={{
                    left: geometry.x,
                    top: geometry.y,
                    width: geometry.w,
                    height: geometry.h,
                  }}
                  aria-pressed={selected}
                  aria-label={ariaLabel}
                  onClick={() => openNode(node.id)}
                >
                  <span className="pc-card-top">
                    <span className="pc-card-num">{node.num}</span>
                    <span className="pc-card-dot" aria-hidden="true" />
                    <span className="pc-card-name">{name}</span>
                    {eyebrow ? <span className="pc-card-eyebrow">{eyebrow}</span> : null}
                  </span>
                  <span className="pc-card-metric">
                    {metric}
                    {unit ? <span className="pc-card-unit">{unit}</span> : null}
                  </span>
                  {headline ? <span className="pc-card-headline">{headline}</span> : null}
                  {microStates.length > 0 ? (
                    <span className="pc-card-foot">
                      {microStates.map((state) => (
                        <span key={state.id} className="pc-micro">
                          {stateLabel(state)} {fmtCount(state.count)}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </button>
              );
            })}

            {BRANCH_IDS.map((branch) => {
              const geometry = BRANCH_GEOMETRY[branch];
              const info = branchInfo[branch];
              const state = info.state;
              const selected = selectedId === branch;
              const disabled = !info.target || !state;
              const tone = BRANCH_META[branch].tone;
              const name = branch === 'skip' ? t('canvas.labels.skipName') : t('canvas.labels.waitName');
              const eyebrow = branch === 'skip' ? t('canvas.labels.skipEyebrow') : t('canvas.labels.waitEyebrow');
              const unit = branch === 'skip' ? t('canvas.labels.skipUnit') : t('canvas.labels.waitUnit');
              const metric = state ? fmtCount(state.count) : DASH;
              const headline = state ? stateDescription(state) : '';
              const micro = branch === 'skip'
                ? [t('canvas.labels.skipNote')]
                : state
                  ? [`${stateLabel(state)} ${fmtCount(state.count)}`]
                  : [];
              const ariaLabel = `${name} — ${metric} ${unit}${headline ? `. ${headline}` : ''}`;
              return (
                <button
                  key={branch}
                  type="button"
                  disabled={disabled}
                  ref={(element) => {
                    if (element) nodeRefs.current.set(branch, element);
                    else nodeRefs.current.delete(branch);
                  }}
                  className={`pc-card pc-card-branch ${toneClass(tone)}${selected ? ' is-selected' : ''}`}
                  style={{
                    left: geometry.x,
                    top: geometry.y,
                    width: geometry.w,
                    height: geometry.h,
                  }}
                  aria-pressed={selected}
                  aria-label={ariaLabel}
                  onClick={() => openNode(branch)}
                >
                  <span className="pc-card-top">
                    <span className="pc-card-num" aria-hidden="true">↳</span>
                    <span className="pc-card-dot" aria-hidden="true" />
                    <span className="pc-card-name">{name}</span>
                    {eyebrow ? <span className="pc-card-eyebrow">{eyebrow}</span> : null}
                  </span>
                  <span className="pc-card-metric">
                    {metric}
                    <span className="pc-card-unit">{unit}</span>
                  </span>
                  {headline ? <span className="pc-card-headline">{headline}</span> : null}
                  {micro.length > 0 ? (
                    <span className="pc-card-foot">
                      {micro.map((text) => (
                        <span key={text} className="pc-micro">{text}</span>
                      ))}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <p id={hintId} className="pc-hint">{t('canvas.labels.hint')}</p>

      <div
        className="pc-toolbar"
        role="toolbar"
        aria-label={t('canvas.labels.toolbarAria')}
        data-pc-pan-ignore
      >
        <button
          type="button"
          className="pc-tool"
          onClick={() => zoomBy(1 / 1.16)}
          aria-label={t('canvas.labels.zoomOut')}
          title={t('canvas.labels.zoomOut')}
        >
          <MinusOutlined aria-hidden="true" />
        </button>
        <span className="pc-zoom">{Math.round(view.k * 100)}%</span>
        <button
          type="button"
          className="pc-tool"
          onClick={() => zoomBy(1.16)}
          aria-label={t('canvas.labels.zoomIn')}
          title={t('canvas.labels.zoomIn')}
        >
          <PlusOutlined aria-hidden="true" />
        </button>
        <span className="pc-toolbar-divider" aria-hidden="true" />
        <button
          type="button"
          className="pc-fit"
          onClick={fitView}
          aria-label={t('canvas.labels.fit')}
          title={t('canvas.labels.fit')}
        >
          <AimOutlined aria-hidden="true" />
          <span>{t('canvas.labels.fit')}</span>
        </button>
      </div>

      <div className="pc-status" data-pc-pan-ignore>
        <span className="pc-status-dot" aria-hidden="true" />
        <span>{t('canvas.labels.statusStages')}</span>
        <span className="pc-status-sep" aria-hidden="true" />
        <span>{t('canvas.labels.statusBranches')}</span>
        <span className="pc-status-sep" aria-hidden="true" />
        <span>{t('canvas.labels.statusLoop')}</span>
        {model.generatedAt ? (
          <>
            <span className="pc-status-sep" aria-hidden="true" />
            <span className="pc-status-time">
            {t('canvas.labels.snapshot', {
              time: shortStamp(model.generatedAt, model.timeZone ?? 'Asia/Shanghai'),
            })}
            </span>
          </>
        ) : null}
      </div>

      <div
        className="pc-minimap"
        role="img"
        aria-label={t('canvas.labels.minimapAria')}
        data-pc-pan-ignore
      >
        {stageNodes.map((node) => {
          const geometry = STAGE_GEOMETRY[node.id];
          return (
            <span
              key={node.id}
              className={`pc-minimap-node ${toneClass(node.tone)}`}
              style={{
                left: geometry.x * MINI_X,
                top: geometry.y * MINI_Y,
                width: geometry.w * MINI_X,
                height: geometry.h * MINI_Y,
              }}
              aria-hidden="true"
            />
          );
        })}
        {BRANCH_IDS.map((branch) => {
          const geometry = BRANCH_GEOMETRY[branch];
          return (
            <span
              key={branch}
              className={`pc-minimap-node ${toneClass(BRANCH_META[branch].tone)}`}
              style={{
                left: geometry.x * MINI_X,
                top: geometry.y * MINI_Y,
                width: geometry.w * MINI_X,
                height: geometry.h * MINI_Y,
              }}
              aria-hidden="true"
            />
          );
        })}
        <span className="pc-minimap-view" style={minimapView} aria-hidden="true" />
      </div>

      <aside
        id={inspectorId}
        className={`pc-inspector${inspectorOpen ? ' is-open' : ''}`}
        role="dialog"
        aria-modal="false"
        aria-labelledby={inspectorOpen ? inspectorTitleId : undefined}
        aria-hidden={!inspectorOpen}
        inert={!inspectorOpen}
        data-pc-pan-ignore
      >
        {inspectorOpen && targetNode ? (
          <>
            <header className="pc-insp-head">
              <div className="pc-insp-heading">
                <span className="pc-insp-kicker">{t('canvas.labels.inspectorAria')}</span>
                <h2 id={inspectorTitleId} className="pc-insp-title">{targetTitle}</h2>
                {targetCaption ? <p className="pc-insp-caption">{targetCaption}</p> : null}
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                className="pc-insp-close"
                onClick={closeInspector}
                aria-label={t('canvas.labels.close')}
                title={t('canvas.labels.close')}
              >
                <CloseOutlined aria-hidden="true" />
              </button>
            </header>

            <div className="pc-insp-states">
              {targetNode.states.map((state) => {
                const active = activeState?.id === state.id;
                return (
                  <button
                    key={state.id}
                    type="button"
                    className={`pc-state ${toneClass(state.tone)}${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    aria-controls={listId}
                    title={stateDescription(state) || undefined}
                    onClick={() => {
                      setActiveStateId(state.id);
                      setPage(1);
                    }}
                  >
                    <span className="pc-state-label">{stateLabel(state)}</span>
                    <b className="pc-state-count">{fmtCount(state.count)}</b>
                  </button>
                );
              })}
            </div>

            {activeState ? (
              <div className="pc-insp-list-head">
                <span className="pc-insp-state-title">{stateLabel(activeState)}</span>
                <span className="pc-insp-count">
                  {fmtCount(activeState.count)} {countUnit}
                </span>
              </div>
            ) : null}

            <ul
              className="pc-insp-list"
              id={listId}
              aria-label={activeState ? stateLabel(activeState) : undefined}
            >
              {pageItems.length === 0 ? (
                <li className="pc-insp-empty">{t('canvas.labels.emptyState')}</li>
              ) : (
                pageItems.map((item) => (
                  <li key={item.id} className="pc-row">
                    <div className="pc-row-top">
                      <span className={`pc-row-dot ${toneClass(item.tone)}`} aria-hidden="true" />
                      <span className="pc-row-title">{item.title}</span>
                      {item.protocol ? <span className="pc-row-proto">{item.protocol}</span> : null}
                      {item.when ? <span className="pc-row-when">{item.when}</span> : null}
                    </div>
                    {item.subtitle || item.meta ? (
                      <div className="pc-row-sub">
                        {item.subtitle ? <span className="pc-row-subtitle">{item.subtitle}</span> : null}
                        {item.subtitle && item.meta ? (
                          <span className="pc-row-sep" aria-hidden="true">·</span>
                        ) : null}
                        {item.meta ? <span className="pc-row-meta">{metaText(item.meta)}</span> : null}
                      </div>
                    ) : null}
                  </li>
                ))
              )}
            </ul>

            <footer className="pc-insp-pager">
              <button
                type="button"
                className="pc-page"
                onClick={() => setPage(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
                aria-label={t('canvas.labels.prev')}
              >
                <LeftOutlined aria-hidden="true" />
                <span>{t('canvas.labels.prev')}</span>
              </button>
              <span className="pc-page-indicator" aria-live="polite">
                {t('canvas.labels.page', { page: safePage, total: totalPages })}
              </span>
              <button
                type="button"
                className="pc-page"
                onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
                aria-label={t('canvas.labels.next')}
              >
                <span>{t('canvas.labels.next')}</span>
                <RightOutlined aria-hidden="true" />
              </button>
            </footer>
          </>
        ) : null}
      </aside>
    </section>
  );
}

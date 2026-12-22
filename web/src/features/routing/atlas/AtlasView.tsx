// FR-UI-013 / FR-UI-034: Pool Atlas view. Renders the whole-pool supply &
// demand graph from one read-only snapshot: real-traffic layer (default) and
// in-pool supply layer, a pointer-following tooltip, an evidence-linked inspector
// and a shared selected model with the Route Tower. URL state stays in the shell;
// this view only pushes selections through `onSelectRoute` / `onResetView`.
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRuntime } from '@/app/runtime';
import { AtlasGraph } from './AtlasGraph';
import { AtlasInspector } from './AtlasInspector';
import { AtlasTooltip } from './AtlasTooltip';
import {
  activeSets,
  atlasReducer,
  buildDemandModel,
  buildSupplyModel,
  defaultAtlasRouteId,
  focusKey,
  formatCount,
  initialAtlasState,
  mergeActiveSets,
  routeIdByName,
  resolveAtlasFocus,
  type AtlasAction,
  type AtlasFocus,
  type AtlasLayer,
  type AtlasState,
} from './atlas-model';
import type { RoutingAtlasProps } from '../model-pool-routing';
import './atlas.css';

export default function AtlasView({ snapshot, selectedRouteName, onSelectRoute, resetSignal, onResetView }: RoutingAtlasProps) {
  const { t, i18n } = useTranslation(['routingAtlas', 'routing']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();
  const fmt = useCallback((value: number | null | undefined) => formatCount(value, locale), [locale]);

  const [state, dispatch] = useReducer(
    (current: AtlasState, action: AtlasAction) => atlasReducer(snapshot, current, action),
    snapshot,
    (initial) => initialAtlasState(initial, selectedRouteName),
  );
  const stateRef = useRef(state);
  stateRef.current = state;

  // -- Hover / tooltip state ------------------------------------------------
  const stageRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<AtlasFocus | null>(null);
  const pointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [hoverFocus, setHoverFocus] = useState<AtlasFocus | null>(null);

  const clearHover = useCallback(() => {
    if (hoverRef.current === null) return;
    hoverRef.current = null;
    setHoverFocus(null);
  }, []);

  const positionTip = useCallback(() => {
    const stage = stageRef.current;
    const tip = tipRef.current;
    if (!stage || !tip) return;
    const { x: px, y: py } = pointerRef.current;
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    let x = px + 15;
    let y = py + 17;
    if (x + width > stage.clientWidth - 8) x = px - width - 15;
    if (y + height > stage.clientHeight - 6) y = py - height - 13;
    const clampedX = Math.max(4, Math.min(x, Math.max(4, stage.clientWidth - width - 4)));
    const clampedY = Math.max(4, Math.min(y, Math.max(4, stage.clientHeight - height - 4)));
    tip.style.transform = `translate(${Math.round(clampedX)}px, ${Math.round(clampedY)}px)`;
  }, []);

  const handleHover = useCallback(
    (focus: AtlasFocus | null, clientX: number, clientY: number) => {
      if (!focus) {
        clearHover();
        return;
      }
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      pointerRef.current = { x: clientX - rect.left, y: clientY - rect.top };
      if (hoverRef.current === null || focusKey(hoverRef.current) !== focusKey(focus)) {
        hoverRef.current = focus;
        setHoverFocus(focus);
        return;
      }
      positionTip();
    },
    [clearHover, positionTip],
  );

  useLayoutEffect(() => {
    if (hoverFocus) positionTip();
  }, [hoverFocus, positionTip]);

  // -- Shared selection + reset wiring --------------------------------------
  const lastPropRef = useRef(selectedRouteName);
  const lastResetRef = useRef(resetSignal);

  // A tower-side (or deep-link) change of the shared model replaces the focus
  // with that model. When the shell is only echoing a selection this view pushed
  // (`syncedRouteId` already matches), the inspector keeps its edge/key/site focus.
  useEffect(() => {
    if (selectedRouteName === lastPropRef.current) return;
    lastPropRef.current = selectedRouteName;
    const targetId = routeIdByName(snapshot, selectedRouteName) ?? defaultAtlasRouteId(snapshot);
    if (targetId === null) return;
    if (stateRef.current.syncedRouteId === targetId) return;
    clearHover();
    dispatch({ type: 'external-route', routeId: targetId });
  }, [selectedRouteName, snapshot, clearHover]);

  // Push local route-bearing selections (model node, real-flow lane, supply line,
  // layer switch that maps a key to a route, reset) up to the shared shell.
  const syncedRouteName = useMemo(() => {
    if (state.syncedRouteId === null) return null;
    return snapshot.routes.find((route) => route.id === state.syncedRouteId)?.name ?? null;
  }, [snapshot, state.syncedRouteId]);

  useEffect(() => {
    if (syncedRouteName === null) return;
    if (syncedRouteName === selectedRouteName) return;
    onSelectRoute(syncedRouteName, { source: 'atlas' });
  }, [syncedRouteName, selectedRouteName, onSelectRoute]);

  // Shell-driven reset (the shell increments resetSignal and clears the URL route).
  useEffect(() => {
    if (resetSignal === lastResetRef.current) return;
    lastResetRef.current = resetSignal;
    clearHover();
    dispatch({ type: 'reset' });
  }, [resetSignal, clearHover]);

  const handleReset = useCallback(() => {
    clearHover();
    dispatch({ type: 'reset' });
    // Let the shell own the reset signal + URL so the inspector resets even when
    // the default route was already selected.
    onResetView();
  }, [clearHover, onResetView]);

  const handleLayerChange = useCallback(
    (next: AtlasLayer) => {
      if (next === stateRef.current.layer) return;
      clearHover();
      dispatch({ type: 'switch-layer', layer: next });
    },
    [clearHover],
  );

  const handlePick = useCallback(
    (focus: AtlasFocus) => {
      clearHover();
      dispatch({ type: 'select', focus });
    },
    [clearHover],
  );

  // -- Models + highlights --------------------------------------------------
  const demand = useMemo(() => buildDemandModel(snapshot), [snapshot]);
  const supply = useMemo(() => buildSupplyModel(snapshot), [snapshot]);
  const activeFocus = useMemo(
    () => resolveAtlasFocus(snapshot, state.layer, state.focus, state.syncedRouteId),
    [snapshot, state.layer, state.focus, state.syncedRouteId],
  );
  const focusSets = useMemo(() => activeSets(snapshot, state.layer, activeFocus), [snapshot, state.layer, activeFocus]);
  const hoverSets = useMemo(
    () => (hoverFocus ? activeSets(snapshot, state.layer, hoverFocus) : null),
    [snapshot, state.layer, hoverFocus],
  );
  const active = useMemo(() => mergeActiveSets(focusSets, hoverSets), [focusSets, hoverSets]);

  const layer = state.layer;
  const demandCount = demand.edges.length;
  const supplyCount = supply.laneTotal;
  const description = layer === 'demand'
    ? t('panel.descDemand', {
        keys: fmt(demand.tokens.length),
        routes: fmt(demand.routes.length),
        attempts: fmt(demand.totalAttempts),
      })
    : t('panel.descSupply', {
        sites: fmt(supply.sites.length),
        models: fmt(supply.routes.length),
        lanes: fmt(supply.laneTotal),
      });

  const empty = layer === 'demand' ? demand.empty : supply.empty;
  const otherLayerHasData = layer === 'demand' ? !supply.empty : !demand.empty;
  const emptyTitle = layer === 'demand' ? t('empty.demandTitle') : t('empty.supplyTitle');
  const emptyBody = layer === 'demand' ? t('empty.demandBody') : t('empty.supplyBody');
  const emptyAction = layer === 'demand' ? t('empty.demandAction') : t('empty.supplyAction');
  const otherLayer: AtlasLayer = layer === 'demand' ? 'supply' : 'demand';

  const footLead = layer === 'demand' ? t('panel.footDemandLead') : t('panel.footSupplyLead');
  const footRest = layer === 'demand' ? t('panel.footDemandRest') : t('panel.footSupplyRest');
  const footHint = layer === 'demand'
    ? t('panel.footDemandHint', { requests: fmt(snapshot.overview?.requests) })
    : supply.disabledKeyLanes > 0 || supply.empty
      ? t('panel.footSupplyHint', { disabled: fmt(supply.disabledKeyLanes) })
      : t('panel.footSupplyHintAll');

  return (
    <div className="mh-atlas" data-testid="atlas-view" data-layer={layer} data-focus={focusKey(activeFocus)}>
      <section className="mh-atlas-flow" data-testid="atlas-flow-card" aria-label={t('panel.title')}>
        <header className="mh-atlas-flow-head">
          <div className="mh-atlas-flow-head-left">
            <h2 className="mh-atlas-flow-title">
              <i aria-hidden="true" />
              {t('panel.title')}
            </h2>
            <span className="mh-atlas-flow-desc" title={description} data-testid="atlas-flow-desc">
              {description}
            </span>
          </div>
          <div className="mh-atlas-flow-tools">
            <div className="mh-atlas-seg" role="tablist" aria-label={t('panel.layerSwitchAria')} data-testid="atlas-layer-switch">
              <button
                type="button"
                role="tab"
                aria-selected={layer === 'demand'}
                className={`mh-atlas-seg-btn${layer === 'demand' ? ' is-active' : ''}`}
                onClick={() => handleLayerChange('demand')}
                data-testid="atlas-layer-demand"
              >
                <span>{t('panel.layerDemand')}</span>
                <b>{t('panel.layerDemandCount', { count: fmt(demandCount) })}</b>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={layer === 'supply'}
                className={`mh-atlas-seg-btn${layer === 'supply' ? ' is-active' : ''}`}
                onClick={() => handleLayerChange('supply')}
                data-testid="atlas-layer-supply"
              >
                <span>{t('panel.layerSupply')}</span>
                <b>{t('panel.layerSupplyCount', { count: fmt(supplyCount) })}</b>
              </button>
            </div>
            <button
              type="button"
              className="mh-atlas-reset"
              title={t('panel.resetTitle')}
              onClick={handleReset}
              data-testid="atlas-reset"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 12a8 8 0 1 0 2.3-5.7" />
                <path d="M4 4v4h4" />
              </svg>
              <span>{t('panel.reset')}</span>
            </button>
          </div>
        </header>

        <div className="mh-atlas-stage" ref={stageRef} data-testid="atlas-stage" data-layer={layer}>
          {empty ? (
            <div className="mh-atlas-stage-empty" role="status" data-testid="atlas-empty">
              <strong>{emptyTitle}</strong>
              <p>{emptyBody}</p>
              {otherLayerHasData ? (
                <button
                  type="button"
                  className="mh-atlas-stage-action"
                  onClick={() => handleLayerChange(otherLayer)}
                  data-testid="atlas-empty-switch"
                >
                  {emptyAction}
                </button>
              ) : null}
            </div>
          ) : (
            <AtlasGraph
              snapshot={snapshot}
              layer={layer}
              demand={demand}
              supply={supply}
              active={active}
              onHover={handleHover}
              onPick={handlePick}
            />
          )}
          {hoverFocus ? (
            <AtlasTooltip tipRef={tipRef} snapshot={snapshot} layer={layer} focus={hoverFocus} demand={demand} supply={supply} />
          ) : null}
        </div>

        <footer className="mh-atlas-flow-foot" data-testid="atlas-flow-foot">
          <span className="mh-atlas-foot-text" title={`${footLead}${footRest}`}>
            <b>{footLead}</b>
            {footRest}
          </span>
          <span className="mh-atlas-foot-hint" title={footHint}>
            {footHint}
          </span>
        </footer>
      </section>

      <aside className="mh-atlas-ins" aria-label={t('panel.inspectorAria')} data-testid="atlas-inspector">
        <AtlasInspector
          key={`${layer}:${focusKey(activeFocus)}`}
          snapshot={snapshot}
          layer={layer}
          focus={activeFocus}
          demand={demand}
          supply={supply}
          timeZone={timeZone}
          onSelect={handlePick}
          onSwitchLayer={handleLayerChange}
        />
      </aside>
    </div>
  );
}

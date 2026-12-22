// FR-UI-034: SVG supply/demand graph for the Pool Atlas. Pure rendering of the
// geometry from atlas-model plus pointer/keyboard hit handling; every node and
// ribbon is a focusable button, so drilling into the inspector never depends on
// hover. Colors come from theme tokens (via CSS variables) only.
import { useId } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { RoutingSnapshot } from '@/api/types';
import {
  ATLAS_VIEWBOX,
  DEMAND_LAYOUT,
  ROUTE_NEUTRAL_COLOR,
  SUPPLY_LAYOUT,
  demandRibbonKey,
  demandRibbonPath,
  fitTextWidth,
  formatCompletionPct,
  formatCount,
  formatMultiplier,
  routeColor,
  routeNodeKey,
  siteColor,
  siteNodeKey,
  supplyEdgePath,
  tokenNodeKey,
  type AtlasActiveSets,
  type AtlasDemandModel,
  type AtlasFocus,
  type AtlasLayer,
  type AtlasSupplyModel,
  type DemandEdge,
  type DemandRouteNode,
  type DemandTokenNode,
  type SupplyEdge,
  type SupplyRouteNode,
  type SupplySiteNode,
} from './atlas-model';

export interface AtlasGraphProps {
  snapshot: RoutingSnapshot;
  layer: AtlasLayer;
  demand: AtlasDemandModel;
  supply: AtlasSupplyModel;
  active: AtlasActiveSets;
  /** Called on pointer movement over a hit element (or with `null` when none). */
  onHover: (focus: AtlasFocus | null, clientX: number, clientY: number) => void;
  /** Called by click and by Enter/Space on a focused element. */
  onPick: (focus: AtlasFocus) => void;
}

const numAttr = (el: Element, name: string): number | null => {
  const raw = el.getAttribute(name);
  if (raw === null || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

/** Rebuild a focus from the `data-atlas-*` attributes of a hit element. */
function focusFromElement(el: Element, layer: AtlasLayer): AtlasFocus | null {
  const kind = el.getAttribute('data-atlas-kind');
  if (kind === 'token') {
    const tokenId = numAttr(el, 'data-token-id');
    return tokenId === null ? null : { type: 'token', tokenId };
  }
  if (kind === 'route') {
    const routeId = numAttr(el, 'data-route-id');
    return routeId === null ? null : { type: 'route', routeId };
  }
  if (kind === 'site') {
    const siteId = numAttr(el, 'data-site-id');
    return siteId === null ? null : { type: 'site', siteId };
  }
  if (kind === 'edge' && layer === 'demand') {
    const tokenId = numAttr(el, 'data-token-id');
    const routeId = numAttr(el, 'data-route-id');
    const channelId = numAttr(el, 'data-channel-id');
    if (tokenId === null || routeId === null || channelId === null) return null;
    return { type: 'edge', tokenId, routeId, channelId };
  }
  if (kind === 'sr' && layer === 'supply') {
    const siteId = numAttr(el, 'data-site-id');
    const routeId = numAttr(el, 'data-route-id');
    if (siteId === null || routeId === null) return null;
    return { type: 'sr', siteId, routeId };
  }
  return null;
}

function handleKeyDown(event: ReactKeyboardEvent<Element>, focus: AtlasFocus, onPick: (focus: AtlasFocus) => void): void {
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
  event.preventDefault();
  event.stopPropagation();
  onPick(focus);
}

export function AtlasGraph({ snapshot, layer, demand, supply, active, onHover, onPick }: AtlasGraphProps) {
  const { t, i18n } = useTranslation(['routingAtlas', 'routing']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradientId = (suffix: string) => `mh-atlas-${uid}-${suffix}`;

  const hasHighlight = active.ribbons.size > 0 || active.nodes.size > 0;
  const svgClass = `mh-atlas-svg${hasHighlight ? ' has-highlight' : ''}`;

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const target = event.target as Element | null;
    const el = target?.closest?.('[data-atlas-kind]') ?? null;
    if (!el) {
      onHover(null, 0, 0);
      return;
    }
    const focus = focusFromElement(el, layer);
    if (!focus) {
      onHover(null, 0, 0);
      return;
    }
    onHover(focus, event.clientX, event.clientY);
  };

  const handlePointerLeave = () => {
    onHover(null, 0, 0);
  };

  const handleClick = (event: ReactPointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>) => {
    const target = event.target as Element | null;
    const el = target?.closest?.('[data-atlas-kind]') ?? null;
    if (!el) return;
    const focus = focusFromElement(el, layer);
    if (focus) onPick(focus);
  };

  const ribbonClass = (hot: boolean, dim: boolean) => `mh-atlas-ribbon${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}`;
  const supplyEdgeClass = (hot: boolean, dim: boolean) => `mh-atlas-supply-edge${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}`;

  if (layer === 'demand') {
    const { tokens, routes, edges } = demand;
    const renderToken = (node: DemandTokenNode) => {
      const color = siteColor(snapshot, node.siteId);
      const hot = active.nodes.has(tokenNodeKey(node.id));
      const dim = active.nodes.size > 0 && !hot;
      const label = fitTextWidth(node.name, DEMAND_LAYOUT.labelLeftX - 4, 10.6);
      const sub = fitTextWidth(
        t('node.tokenSub', { attempts: formatCount(node.attempts, locale), site: node.siteName }),
        DEMAND_LAYOUT.labelLeftX - 4,
        8.6,
      );
      const focus: AtlasFocus = { type: 'token', tokenId: node.id };
      const cy = node.y + node.h / 2;
      return (
        <g
          key={`token-${node.id}`}
          className={`mh-atlas-node mh-atlas-node--token${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}`}
          data-atlas-kind="token"
          data-token-id={node.id}
          role="button"
          tabIndex={0}
          aria-label={t('graph.ariaToken', {
            name: node.name,
            attempts: formatCount(node.attempts, locale),
            rate: formatMultiplier(node.effectiveRate),
          })}
          onKeyDown={(event) => handleKeyDown(event, focus, onPick)}
        >
          <rect className="mh-atlas-node-rect" x={DEMAND_LAYOUT.xLeft} y={node.y} width={DEMAND_LAYOUT.nodeWidth} height={node.h} rx={4.5} style={{ fill: color }} />
          <circle cx={DEMAND_LAYOUT.xLeft - 7} cy={cy} r={2.3} style={{ fill: color }} />
          <text className="mh-atlas-node-label" x={DEMAND_LAYOUT.labelLeftX} y={cy - 2} textAnchor="end" fontSize={10.6}>
            {label}
          </text>
          <text className="mh-atlas-node-sub" x={DEMAND_LAYOUT.labelLeftX} y={cy + 10} textAnchor="end" fontSize={8.6}>
            {sub}
          </text>
        </g>
      );
    };

    const renderRoute = (node: DemandRouteNode) => {
      const color = routeColor(snapshot, node.id);
      const hot = active.nodes.has(routeNodeKey(node.id));
      const dim = active.nodes.size > 0 && !hot;
      const budget = ATLAS_VIEWBOX.width - DEMAND_LAYOUT.labelRightX - 8;
      const label = fitTextWidth(node.name, budget, 10.4);
      const completion = formatCompletionPct(node.completionPct);
      const sub = fitTextWidth(
        t('node.routeSub', { requests: formatCount(node.total, locale), completion }),
        budget,
        8.5,
      );
      const focus: AtlasFocus = { type: 'route', routeId: node.id };
      const cy = node.y + node.h / 2;
      return (
        <g
          key={`route-${node.id}`}
          className={`mh-atlas-node mh-atlas-node--route${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}`}
          data-atlas-kind="route"
          data-route-id={node.id}
          role="button"
          tabIndex={0}
          aria-label={t('graph.ariaDemandRoute', {
            name: node.name,
            requests: formatCount(node.total, locale),
            completion,
          })}
          onKeyDown={(event) => handleKeyDown(event, focus, onPick)}
        >
          <rect className="mh-atlas-node-rect" x={DEMAND_LAYOUT.xRight} y={node.y} width={DEMAND_LAYOUT.nodeWidth} height={node.h} rx={4.5} style={{ fill: color }} />
          <circle cx={DEMAND_LAYOUT.xRight + DEMAND_LAYOUT.nodeWidth + 7} cy={cy} r={2.3} style={{ fill: color }} />
          <text className="mh-atlas-node-label" x={DEMAND_LAYOUT.labelRightX} y={cy - 1.5} fontSize={10.4}>
            {label}
          </text>
          <text className="mh-atlas-node-sub" x={DEMAND_LAYOUT.labelRightX} y={cy + 10} fontSize={8.5}>
            {sub}
          </text>
        </g>
      );
    };

    const renderEdge = (edge: DemandEdge) => {
      const hot = active.ribbons.has(demandRibbonKey(edge.channelId));
      const dim = active.ribbons.size > 0 && !hot;
      const focus: AtlasFocus = { type: 'edge', tokenId: edge.tokenId, routeId: edge.routeId, channelId: edge.channelId };
      return (
        <path
          key={`edge-${edge.channelId}`}
          className={ribbonClass(hot, dim)}
          data-atlas-kind="edge"
          data-edge-key={`${edge.tokenId}:${edge.routeId}`}
          data-token-id={edge.tokenId}
          data-route-id={edge.routeId}
          data-channel-id={edge.channelId}
          d={demandRibbonPath(edge)}
          fill={`url(#${gradientId(`dg-${edge.channelId}`)})`}
          role="button"
          tabIndex={0}
          aria-label={t('graph.ariaEdge', {
            token: edge.token.name,
            route: edge.route.name,
            attempts: formatCount(edge.attempts, locale),
          })}
          onKeyDown={(event) => handleKeyDown(event, focus, onPick)}
        />
      );
    };

    return (
      <svg
        className={svgClass}
        viewBox={`0 0 ${ATLAS_VIEWBOX.width} ${ATLAS_VIEWBOX.height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t('graph.ariaDemand')}
        data-testid="atlas-svg"
        data-layer="demand"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onClick={handleClick}
      >
        <defs>
          {edges.map((edge) => {
            const siteTone = siteColor(snapshot, edge.siteId);
            const routeTone = routeColor(snapshot, edge.routeId);
            return (
              <linearGradient key={edge.channelId} id={gradientId(`dg-${edge.channelId}`)} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" style={{ stopColor: siteTone, stopOpacity: 0.96 }} />
                <stop offset="52%" style={{ stopColor: siteTone, stopOpacity: 0.72 }} />
                <stop offset="100%" style={{ stopColor: routeTone, stopOpacity: 0.92 }} />
              </linearGradient>
            );
          })}
        </defs>
        <text className="mh-atlas-caption" x={118} y={15} textAnchor="end" aria-hidden="true">
          {t('graph.captionKeys', { count: formatCount(tokens.length, locale) })}
        </text>
        <text className="mh-atlas-caption" x={704} y={15} aria-hidden="true">
          {t('graph.captionDemandModels', { count: formatCount(routes.length, locale) })}
        </text>
        <line className="mh-atlas-rule" x1={142} y1={20} x2={546} y2={20} aria-hidden="true" />
        <line className="mh-atlas-rule" x1={692} y1={20} x2={840} y2={20} aria-hidden="true" />
        <g className="mh-atlas-ribbons">{edges.map(renderEdge)}</g>
        <g className="mh-atlas-nodes">{tokens.map(renderToken)}</g>
        <g className="mh-atlas-nodes">{routes.map(renderRoute)}</g>
      </svg>
    );
  }

  const { sites, routes, edges } = supply;
  const renderSite = (node: SupplySiteNode) => {
    const color = siteColor(snapshot, node.id);
    const hot = active.nodes.has(siteNodeKey(node.id));
    const dim = active.nodes.size > 0 && !hot;
    const emptySite = !(node.lanes > 0);
    const budget = SUPPLY_LAYOUT.labelLeftX - 4;
    const label = fitTextWidth(node.name, budget, emptySite ? 9.2 : 10.8);
    const cy = node.y + node.h / 2;
    const sub = emptySite
      ? ''
      : fitTextWidth(
          node.attempts > 0
            ? t('node.siteSubLive', {
                lanes: formatCount(node.lanes, locale),
                attempts: formatCount(node.attempts, locale),
              })
            : t('node.siteSubIdle', { lanes: formatCount(node.lanes, locale) }),
          budget,
          8.4,
        );
    const focus: AtlasFocus = { type: 'site', siteId: node.id };
    return (
      <g
        key={`site-${node.id}`}
        className={`mh-atlas-node mh-atlas-node--site${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}${emptySite ? ' is-zero' : ''}`}
        data-atlas-kind="site"
        data-site-id={node.id}
        role="button"
        tabIndex={0}
        aria-label={t('graph.ariaSite', {
          name: node.name,
          lanes: formatCount(node.lanes, locale),
          attempts: formatCount(node.attempts, locale),
        })}
        onKeyDown={(event) => handleKeyDown(event, focus, onPick)}
      >
        <rect className="mh-atlas-node-rect" x={SUPPLY_LAYOUT.xLeft} y={node.y} width={SUPPLY_LAYOUT.nodeWidth} height={node.h} rx={4} style={{ fill: color }} />
        <text
          className="mh-atlas-node-label"
          x={SUPPLY_LAYOUT.labelLeftX}
          y={emptySite ? cy + 3 : cy - 2}
          textAnchor="end"
          fontSize={emptySite ? 9.2 : 10.8}
        >
          {label}
        </text>
        {emptySite ? null : (
          <text className="mh-atlas-node-sub" x={SUPPLY_LAYOUT.labelLeftX} y={cy + 9.5} textAnchor="end" fontSize={8.4}>
            {sub}
          </text>
        )}
      </g>
    );
  };

  const renderSupplyRoute = (node: SupplyRouteNode) => {
    const color = node.active ? routeColor(snapshot, node.id) : ROUTE_NEUTRAL_COLOR;
    const hot = active.nodes.has(routeNodeKey(node.id));
    const dim = active.nodes.size > 0 && !hot;
    const budget = ATLAS_VIEWBOX.width - SUPPLY_LAYOUT.labelRightX - 8;
    const label = fitTextWidth(node.name, budget, 9.3);
    const focus: AtlasFocus = { type: 'route', routeId: node.id };
    const cy = node.y + node.h / 2;
    return (
      <g
        key={`supply-route-${node.id}`}
        className={`mh-atlas-node mh-atlas-node--route mh-atlas-node--supply${hot ? ' is-hot' : ''}${dim ? ' is-dim' : ''}${node.active ? '' : ' is-zero'}`}
        data-atlas-kind="route"
        data-route-id={node.id}
        role="button"
        tabIndex={0}
        aria-label={t('graph.ariaSupplyRoute', {
          name: node.name,
          lanes: formatCount(node.laneCount, locale),
          requests: formatCount(node.total, locale),
        })}
        onKeyDown={(event) => handleKeyDown(event, focus, onPick)}
      >
        <rect
          className="mh-atlas-node-rect"
          x={SUPPLY_LAYOUT.xRight}
          y={node.y}
          width={SUPPLY_LAYOUT.nodeWidth}
          height={node.h}
          rx={3.5}
          style={{ fill: color }}
          opacity={node.active ? 1 : 0.72}
        />
        {node.active ? <circle className="mh-atlas-live-mark" cx={SUPPLY_LAYOUT.xRight + 18} cy={cy} r={1.5} /> : null}
        <text className="mh-atlas-node-label" x={SUPPLY_LAYOUT.labelRightX} y={cy + 3.35} fontSize={9.3}>
          {label}
        </text>
      </g>
    );
  };

  const renderSupplyGradient = (edge: SupplyEdge, index: number) => {
    const destTone = edge.demand > 0 ? routeColor(snapshot, edge.routeId) : ROUTE_NEUTRAL_COLOR;
    return (
      <linearGradient
        key={`supply-gradient-${edge.key}`}
        id={gradientId(`sg-${index}`)}
        gradientUnits="userSpaceOnUse"
        x1={139}
        y1={edge.sy}
        x2={SUPPLY_LAYOUT.pathEndX}
        y2={edge.ty}
      >
        <stop offset="0%" style={{ stopColor: siteColor(snapshot, edge.siteId), stopOpacity: 0.88 }} />
        <stop offset="100%" style={{ stopColor: destTone, stopOpacity: 0.7 }} />
      </linearGradient>
    );
  };

  const renderSupplyEdge = (edge: SupplyEdge, index: number) => {
    const hot = active.ribbons.has(edge.key);
    const dim = active.ribbons.size > 0 && !hot;
    const focus: AtlasFocus = { type: 'sr', siteId: edge.siteId, routeId: edge.routeId };
    const gradient = gradientId(`sg-${index}`);
    return (
      <path
        key={`supply-edge-${edge.key}`}
        className={supplyEdgeClass(hot, dim)}
        data-atlas-kind="sr"
        data-site-route-key={edge.key}
        data-site-id={edge.siteId}
        data-route-id={edge.routeId}
        d={supplyEdgePath(edge)}
        stroke={`url(#${gradient})`}
        strokeWidth={edge.width}
        fill="none"
        role="button"
        tabIndex={0}
        aria-label={t('graph.ariaSupplyEdge', {
          site: edge.site.name,
          route: edge.route.name,
          lanes: formatCount(edge.count, locale),
        })}
        onKeyDown={(event) => handleKeyDown(event, focus, onPick)}
      />
    );
  };

  return (
    <svg
      className={svgClass}
      viewBox={`0 0 ${ATLAS_VIEWBOX.width} ${ATLAS_VIEWBOX.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={t('graph.ariaSupply')}
      data-testid="atlas-svg"
      data-layer="supply"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
    >
      <defs>{edges.map(renderSupplyGradient)}</defs>
      <text className="mh-atlas-caption" x={116} y={15} textAnchor="end" aria-hidden="true">
        {t('graph.captionSites', { count: formatCount(sites.length, locale) })}
      </text>
      <text className="mh-atlas-caption" x={704} y={15} aria-hidden="true">
        {t('graph.captionAllModels', { count: formatCount(routes.length, locale) })}
      </text>
      <g className="mh-atlas-ribbons">{edges.map(renderSupplyEdge)}</g>
      <g className="mh-atlas-nodes">{sites.map(renderSite)}</g>
      <g className="mh-atlas-nodes">{routes.map(renderSupplyRoute)}</g>
    </svg>
  );
}

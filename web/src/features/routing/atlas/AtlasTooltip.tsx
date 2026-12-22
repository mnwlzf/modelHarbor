// FR-UI-034: pointer-following tooltip for the Pool Atlas graph. Content is
// derived from the same snapshot as the inspector; the element is positioned by
// AtlasView (clamped inside the stage) and never receives pointer events.
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { RoutingSnapshot } from '@/api/types';
import {
  findDemandEdge,
  findSupplyEdge,
  formatCompletionPct,
  formatCount,
  formatMultiplier,
  type AtlasDemandModel,
  type AtlasFocus,
  type AtlasLayer,
  type AtlasSupplyModel,
} from './atlas-model';

export interface AtlasTooltipProps {
  tipRef: RefObject<HTMLDivElement | null>;
  snapshot: RoutingSnapshot;
  layer: AtlasLayer;
  focus: AtlasFocus;
  demand: AtlasDemandModel;
  supply: AtlasSupplyModel;
}

export function AtlasTooltip({ tipRef, snapshot, layer, focus, demand, supply }: AtlasTooltipProps) {
  const { t, i18n } = useTranslation('routingAtlas');
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';

  let title: string | null = null;
  let meta = '';

  if (focus.type === 'token') {
    const token = snapshot.tokens.find((item) => item.id === focus.tokenId);
    if (token) {
      title = token.name;
      meta = t('tip.tokenMeta', {
        site: token.site,
        account: token.account,
        attempts: formatCount(token.attempts, locale),
        rate: formatMultiplier(token.effectiveRate),
      });
    }
  } else if (focus.type === 'site') {
    const site = snapshot.sites.find((item) => item.id === focus.siteId);
    if (site) {
      title = t('tip.siteTitle', { name: site.name });
      meta = t('tip.siteMeta', {
        enabled: formatCount(site.tokensEnabled, locale),
        total: formatCount(site.tokensTotal, locale),
        lanes: formatCount(site.lanes, locale),
        attempts: formatCount(site.attempts, locale),
      });
    }
  } else if (focus.type === 'route') {
    const route = snapshot.routes.find((item) => item.id === focus.routeId);
    if (route) {
      const served = (route.lanes ?? []).filter((lane) => (lane.actual?.attempts ?? 0) > 0).length;
      title = route.name;
      meta = layer === 'supply'
        ? t('tip.supplyRouteMeta', {
            lanes: formatCount((route.lanes ?? []).length, locale),
            served: formatCount(served, locale),
            requests: formatCount(route.demand.total, locale),
          })
        : t('tip.demandRouteMeta', {
            requests: formatCount(route.demand.total, locale),
            completion: formatCompletionPct(route.demand.completionPct),
            served: formatCount(served, locale),
          });
    }
  } else if (focus.type === 'edge') {
    const edge = demand.edges.find((item) =>
      focus.channelId !== undefined ? item.channelId === focus.channelId : item.tokenId === focus.tokenId && item.routeId === focus.routeId,
    ) ?? findDemandEdge(snapshot, focus);
    if (edge) {
      title = t('tip.demandEdgeTitle', { token: edge.token.name, route: edge.route.name });
      meta = t('tip.demandEdgeMeta', {
        attempts: formatCount(edge.attempts, locale),
        completion: formatCompletionPct(edge.lane.actual?.completionPct),
        rate: formatMultiplier(edge.lane.rate),
      });
    }
  } else if (focus.type === 'sr') {
    const edge = supply.edges.find((item) => item.siteId === focus.siteId && item.routeId === focus.routeId)
      ?? findSupplyEdge(snapshot, focus.siteId, focus.routeId);
    if (edge) {
      title = t('tip.supplyEdgeTitle', { site: edge.site.name, route: edge.route.name });
      meta = t('tip.supplyEdgeMeta', {
        lanes: formatCount(edge.count, locale),
        active: formatCount(edge.activeLanes, locale),
        requests: formatCount(edge.route.demand.total, locale),
      });
    }
  }

  if (title === null) return null;
  return (
    <div ref={tipRef} className="mh-atlas-tip" data-testid="atlas-tip" role="tooltip">
      <b>{title}</b>
      <small>{meta}</small>
    </div>
  );
}

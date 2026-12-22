// FR-UI-034: Route Tower ("运行态 · 单模型深入"). Left rail lists demand routes,
// the stage dissects the selected route's lanes and the right panel shows either the
// dispatch brief or a lane file. Every number is derived from the read-only snapshot;
// the only local state is view state (scope, search, selected lane, what-if objective).
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { RoutingSnapshotRoute } from '@/api/types';
import { useRuntime } from '@/app/runtime';
import { DASH, formatNumber } from '@/lib/format';
import {
  findRouteByName,
  formatCompletionPct,
  formatMultiplier,
  formatSeconds,
  isRateAboveCap,
  laneSupplyState,
  shortenName,
  siteColor,
  siteInitials,
  sortedRoutesByDemand,
  type RoutingTowerProps,
} from '../model-pool-routing';
import SimulationDrawer from './SimulationDrawer';
import { DispatchBrief, LaneDossier } from './TowerBrief';
import { laneStateLabel, reasonLabel, strategyDisplay } from './tower-i18n';
import {
  assessRisk,
  keyCapForRoute,
  laneActualSummary,
  laneClass,
  maxRouteDemand,
  priorityInfo,
  protocolNeedsAttention,
  railScopeCounts,
  resolveInitialScope,
  routeNo,
  sortedLanes,
  topReason,
  trafficBarWidth,
  visibleRoutes,
  type SimulationObjective,
  type TowerScope,
  type TranslateFunction,
} from './tower-model';
import './tower.css';

export default function TowerView(props: RoutingTowerProps) {
  const { snapshot, selectedRouteName } = props;
  const route =
    findRouteByName(snapshot, selectedRouteName) ?? sortedRoutesByDemand(snapshot.routes)[0];
  if (!route) {
    return <div className="mh-tower" data-testid="tower-view" />;
  }
  return <TowerWorkspace {...props} route={route} />;
}

type TowerWorkspaceProps = RoutingTowerProps & { route: RoutingSnapshotRoute };

function TowerWorkspace({
  snapshot,
  route,
  initialSearch,
  simulationOpen,
  onCloseSimulation,
  onSelectRoute,
}: TowerWorkspaceProps) {
  const { t: i18nT, i18n } = useTranslation(['routing', 'routingTower']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const { timeZone } = useRuntime();
  // Single translator shape for both JSX and the pure model builders; every key carries
  // its explicit namespace so routing:domain.* and routingTower:* resolve unambiguously.
  const t: TranslateFunction = useCallback(
    (key, params) => String(i18nT(key, params as never)),
    [i18nT],
  );

  // FR-UI-034: a legacy `?search=` deep link seeds the rail search exactly once; later
  // typing only changes local state and is never written back to the URL.
  const [scope, setScope] = useState<TowerScope>(() =>
    resolveInitialScope(snapshot.routes, route.name, initialSearch),
  );
  const [query, setQuery] = useState<string>(() => initialSearch ?? '');
  const [laneId, setLaneId] = useState<number | null>(null);
  const [objective, setObjective] = useState<SimulationObjective>('steady');

  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const laneRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const lastRouteRef = useRef(route.name);
  const pendingFocusRef = useRef<string | null>(null);

  const counts = useMemo(() => railScopeCounts(snapshot.routes), [snapshot.routes]);
  const visible = useMemo(
    () => visibleRoutes(snapshot.routes, scope, query),
    [snapshot.routes, scope, query],
  );
  const maxDemand = useMemo(() => maxRouteDemand(snapshot.routes), [snapshot.routes]);
  const lanes = useMemo(() => sortedLanes(route), [route]);
  const cap = useMemo(() => keyCapForRoute(route, snapshot.keys), [route, snapshot.keys]);
  const risk = assessRisk(route, {
    routes: snapshot.routes,
    keys: snapshot.keys,
    locale,
    t,
  });
  const selectedLane =
    laneId === null ? null : route.lanes.find((lane) => lane.channelId === laneId) ?? null;

  // Selecting a different route (rail, keyboard or the linked Atlas view) clears the
  // open lane file. A zero-traffic route opens the full list so it stays visible.
  useEffect(() => {
    if (lastRouteRef.current === route.name) return;
    lastRouteRef.current = route.name;
    setLaneId(null);
    if (route.demand.total === 0) setScope('all');
  }, [route.name, route.demand.total]);

  // A refreshed snapshot may remove the open lane; fall back to the brief cleanly.
  useEffect(() => {
    if (laneId === null) return;
    if (!route.lanes.some((lane) => lane.channelId === laneId)) setLaneId(null);
  }, [route, laneId]);

  // Arrow-key selection focuses the newly selected route row once it has rendered.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    const node = rowRefs.current[pending];
    if (node) {
      pendingFocusRef.current = null;
      node.focus();
    }
  }, [route.name, scope, query, visible]);

  const changeScope = (next: TowerScope) => {
    setScope(next);
    setLaneId(null);
  };

  const selectRoute = (name: string) => {
    const target = findRouteByName(snapshot, name);
    if (!target) return;
    if (target.demand.total === 0) setScope('all');
    setLaneId(null);
    onSelectRoute(name, { source: 'tower' });
  };

  const focusRouteRow = (name: string) => {
    const node = rowRefs.current[name];
    if (node) {
      pendingFocusRef.current = null;
      node.focus();
    } else {
      pendingFocusRef.current = name;
    }
  };

  // In the search box ArrowUp/ArrowDown cycle through the currently visible routes,
  // select the next one and move focus to that row. An empty result list is a no-op.
  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (visible.length === 0) return;
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const current = visible.findIndex((item) => item.name === route.name);
    const nextIndex =
      current < 0
        ? delta > 0
          ? 0
          : visible.length - 1
        : (current + delta + visible.length) % visible.length;
    const next = visible[nextIndex];
    selectRoute(next.name);
    focusRouteRow(next.name);
  };

  const backToBrief = () => {
    const previous = laneId;
    setLaneId(null);
    if (previous !== null) laneRefs.current[previous]?.focus();
  };

  // ----- rail facts ---------------------------------------------------------
  const railCountText = query.trim()
    ? t('routingTower:rail.countMatch', { count: formatNumber(visible.length, locale) })
    : scope === 'real'
      ? t('routingTower:rail.countReal')
      : t('routingTower:rail.countAll', { count: formatNumber(counts.totalCount, locale) });

  // ----- stage facts --------------------------------------------------------
  const demand = route.demand;
  const live = demand.total > 0;
  const settings = route.settings;
  const allowConversion = settings?.allowConversion === true;
  const strategyText = strategyDisplay(t, route.strategy);
  const completionWarn = !live || demand.completionPct === null || demand.completionPct === undefined || demand.completionPct < 90;
  const completionText = live ? formatCompletionPct(demand.completionPct) : DASH;
  const p50DurationText = live ? formatSeconds(demand.p50DurationMs) : DASH;
  // Real 0 ms is a value and renders "0.0s"; only null/undefined is unknown ("—").
  const p50TtftText = formatSeconds(demand.p50TtftMs);

  const priority = priorityInfo(lanes);
  const laneCountText = formatNumber(lanes.length, locale);
  let laneHeadSummary: string;
  if (lanes.length === 0 || priority.min === null || priority.max === null) {
    laneHeadSummary = t('routingTower:laneHead.countOnly', { count: laneCountText });
  } else if (priority.allZero) {
    laneHeadSummary = t('routingTower:laneHead.allZero', { count: laneCountText });
  } else if (priority.min === priority.max) {
    laneHeadSummary = t('routingTower:laneHead.samePriority', {
      count: laneCountText,
      priority: formatNumber(priority.min, locale),
    });
  } else {
    laneHeadSummary = t('routingTower:laneHead.priorityRange', {
      count: laneCountText,
      min: formatNumber(priority.min, locale),
      max: formatNumber(priority.max, locale),
    });
  }

  return (
    <div
      className="mh-tower"
      data-testid="tower-view"
      data-route-name={route.name}
      data-scope={scope}
      data-sim-open={simulationOpen ? 'true' : 'false'}
    >
      <div className="mh-tower-work">
        {/* ── Left rail: demand routes ─────────────────────────────────── */}
        <aside
          className="mh-tower-panel mh-tower-rail"
          aria-label={t('routingTower:rail.aria')}
          data-testid="tower-rail"
        >
          <div className="mh-tower-rail-head">
            <div className="mh-tower-rail-title">
              <h2>{t('routingTower:rail.title')}</h2>
              <span data-testid="tower-rail-count">{railCountText}</span>
            </div>
            <div
              className="mh-tower-scope-tabs"
              role="tablist"
              aria-label={t('routingTower:rail.scopeAria')}
            >
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'real'}
                className={`mh-tower-scope-tab${scope === 'real' ? ' mh-tower-is-active' : ''}`}
                onClick={() => changeScope('real')}
                data-testid="tower-scope-real"
              >
                {t('routingTower:rail.scopeReal')}{' '}
                <b>{formatNumber(counts.realCount, locale)}</b>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'all'}
                className={`mh-tower-scope-tab${scope === 'all' ? ' mh-tower-is-active' : ''}`}
                onClick={() => changeScope('all')}
                data-testid="tower-scope-all"
              >
                {t('routingTower:rail.scopeAll')}{' '}
                <b>{formatNumber(counts.totalCount, locale)}</b>
              </button>
            </div>
            <div className="mh-tower-search">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m16 16 4 4" />
              </svg>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onSearchKeyDown}
                placeholder={t('routingTower:rail.searchPlaceholder')}
                aria-label={t('routingTower:rail.searchAria')}
                autoComplete="off"
                spellCheck={false}
                data-testid="tower-search"
              />
            </div>
          </div>

          <div
            className="mh-tower-route-list"
            role="listbox"
            aria-label={t('routingTower:rail.listAria')}
            data-testid="tower-route-list"
          >
            {visible.length === 0 ? (
              <div className="mh-tower-rail-empty" data-testid="tower-rail-empty">
                <p>{t('routingTower:rail.emptyTitle', { query: query.trim() })}</p>
                <p>{t('routingTower:rail.emptyHint')}</p>
              </div>
            ) : (
              visible.map((item) => {
                const isSelected = item.name === route.name;
                const isZero = item.demand.total === 0;
                const protocols = item.demand.protocols ?? [];
                const laneTotal = formatNumber(item.lanes.length, locale);
                return (
                  <button
                    key={item.name}
                    ref={(node) => {
                      rowRefs.current[item.name] = node;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`mh-tower-route-row${isSelected ? ' mh-tower-is-selected' : ''}${
                      isZero ? ' mh-tower-is-zero' : ''
                    }`}
                    onClick={() => selectRoute(item.name)}
                    data-route-name={item.name}
                    data-testid="tower-route-row"
                  >
                    <span className="mh-tower-rr-top">
                      <span className="mh-tower-rr-name" title={item.name}>
                        {item.name}
                      </span>
                      <span className="mh-tower-rr-count">
                        {formatNumber(item.demand.total, locale)}
                      </span>
                    </span>
                    <span className="mh-tower-rr-meta">
                      {protocols.slice(0, 3).map((protocol) => (
                        <span className="mh-tower-rr-tag" key={protocol}>
                          {protocol}
                        </span>
                      ))}
                      {isZero ? (
                        <span className="mh-tower-rr-tag mh-tower-rr-tag-warm">
                          {t('routingTower:rail.zeroTraffic')}
                        </span>
                      ) : null}
                      <span className="mh-tower-rr-pct">
                        {isZero
                          ? t('routingTower:rail.lanesOnly', { count: laneTotal })
                          : t('routingTower:rail.lanesReview', { count: laneTotal })}
                      </span>
                    </span>
                    {isZero ? null : (
                      <span className="mh-tower-rr-bar" aria-hidden="true">
                        <i
                          style={{
                            width: `${trafficBarWidth(item.demand.total, maxDemand)}%`,
                          }}
                        />
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="mh-tower-rail-foot" data-testid="tower-rail-foot">
            {scope === 'real' ? (
              <p>
                <b>{formatNumber(counts.enabledZeroTrafficCount, locale)}</b>{' '}
                {counts.enabledZeroTrafficCount === 1
                  ? t('routingTower:rail.footerZeroLeadOne')
                  : t('routingTower:rail.footerZeroLead')}{' '}
                <button
                  type="button"
                  className="mh-tower-show-all"
                  onClick={() => changeScope('all')}
                  data-testid="tower-show-all"
                >
                  {t('routingTower:rail.showAll', {
                    count: formatNumber(counts.totalCount, locale),
                  })}
                </button>
              </p>
            ) : (
              <p>
                <b>{t('routingTower:rail.footerAllLead')}</b>
                {t('routingTower:rail.footerAllBody')}
              </p>
            )}
          </div>
        </aside>

        {/* ── Middle stage: selected route and its lanes ───────────────── */}
        <section
          className="mh-tower-panel mh-tower-stage"
          aria-label={t('routingTower:stage.aria')}
          data-testid="tower-stage"
        >
          <div className="mh-tower-stage-head">
            <div className="mh-tower-stage-title-row">
              <span className="mh-tower-route-no">{t('routingTower:stage.routeNo', { no: routeNo(route) })}</span>
              <h2 className="mh-tower-stage-title" title={route.name}>
                {route.name}
              </h2>
              <span
                className={`mh-tower-state-chip ${live ? 'mh-tower-is-live' : 'mh-tower-is-idle'}`}
                data-testid="tower-route-state"
              >
                <i aria-hidden="true" />
                {live ? t('routingTower:stage.live') : t('routingTower:stage.idle')}
              </span>
            </div>
            <div className="mh-tower-stage-meta">
              <span className="mh-tower-meta-pill mh-tower-meta-strat">{strategyText}</span>
              <span className="mh-tower-meta-pill">
                {t('routingTower:stage.maxAttempts', {
                  value: formatNumber(settings?.maxAttempts ?? null, locale),
                })}
              </span>
              <span className="mh-tower-meta-pill">
                {t('routingTower:stage.timeout', {
                  value: formatNumber(settings?.timeoutSeconds ?? null, locale),
                })}
              </span>
              <span className="mh-tower-meta-pill">
                {t('routingTower:stage.conversion', {
                  state: allowConversion
                    ? t('routingTower:stage.on')
                    : t('routingTower:stage.off'),
                })}
              </span>
            </div>
            <div className="mh-tower-stage-stats">
              <div className="mh-tower-stat" data-testid="tower-stat-requests">
                <small>{t('routingTower:stage.requests')}</small>
                <b>
                  {formatNumber(demand.total, locale)}
                  <em>{t('routingTower:stage.requestsUnit')}</em>
                </b>
              </div>
              <div
                className={`mh-tower-stat${completionWarn ? ' mh-tower-is-warn' : ''}`}
                data-testid="tower-stat-completion"
              >
                <small>{t('routingTower:stage.completion')}</small>
                <b>{completionText}</b>
              </div>
              <div className="mh-tower-stat" data-testid="tower-stat-duration">
                <small>{t('routingTower:stage.p50Duration')}</small>
                <b>{p50DurationText}</b>
              </div>
              <div className="mh-tower-stat" data-testid="tower-stat-ttft">
                <small>{t('routingTower:stage.p50Ttft')}</small>
                <b>{p50TtftText}</b>
              </div>
            </div>
          </div>

          <div className="mh-tower-lane-head">
            <div className="mh-tower-lane-head-title">
              {t('routingTower:laneHead.title')} <span data-testid="tower-lane-summary">{laneHeadSummary}</span>
            </div>
            <div className="mh-tower-lane-legend">
              <span>
                <i className="mh-tower-legend-dot mh-tower-is-chosen" aria-hidden="true" />
                {t('routingTower:laneHead.legendChosen')}
              </span>
              <span>
                <i className="mh-tower-legend-dot mh-tower-is-candidate" aria-hidden="true" />
                {t('routingTower:laneHead.legendCandidate')}
              </span>
              <span>
                <i className="mh-tower-legend-dot mh-tower-is-blocked" aria-hidden="true" />
                {t('routingTower:laneHead.legendBlocked')}
              </span>
            </div>
          </div>

          <div
            className="mh-tower-lane-list"
            role="group"
            aria-label={t('routingTower:laneHead.aria')}
            data-testid="tower-lane-list"
          >
            {lanes.length === 0 ? (
              <div className="mh-tower-empty-state" data-testid="tower-lane-empty">
                {t('routingTower:lane.empty')}
              </div>
            ) : (
              lanes.map((lane) => {
                const cls = laneClass(lane, route);
                const isOpened = selectedLane?.channelId === lane.channelId;
                const siteTint = siteColor(snapshot, lane.siteId);
                const rateHigh = isRateAboveCap(lane.rate, cap);
                const protocols = lane.protocols ?? [];
                let badge: string;
                let note: string;
                let noteTone: 'good' | 'dim';
                if (cls === 'chosen') {
                  const summary = laneActualSummary(lane);
                  badge = t('routingTower:lane.badgeChosen', {
                    count: formatNumber(lane.actual.attempts, locale),
                  });
                  note =
                    summary.ttft !== null
                      ? t('routingTower:lane.noteChosenTtft', {
                          pct: summary.completion,
                          ttft: summary.ttft,
                        })
                      : t('routingTower:lane.noteChosen', { pct: summary.completion });
                  noteTone = 'good';
                } else if (cls === 'candidate') {
                  badge = t('routingTower:lane.badgeCandidate');
                  note = t('routingTower:lane.noteCandidate', {
                    count: formatNumber(lane.observedEligibleIn, locale),
                  });
                  noteTone = 'dim';
                } else if (cls === 'blocked') {
                  const reason = topReason(lane);
                  badge = reason ? reasonLabel(t, reason) : t('routingTower:lane.badgeBlockedFallback');
                  note = t('routingTower:lane.noteBlocked');
                  noteTone = 'dim';
                } else {
                  badge = laneStateLabel(t, laneSupplyState(lane));
                  note = t('routingTower:lane.noteIdle');
                  noteTone = 'dim';
                }
                const hasUpstreamMapping =
                  lane.upstreamModel.toLowerCase() !== route.name.toLowerCase();
                return (
                  <button
                    key={lane.channelId}
                    ref={(node) => {
                      laneRefs.current[lane.channelId] = node;
                    }}
                    type="button"
                    className={`mh-tower-lane-row mh-tower-is-${cls}${isOpened ? ' mh-tower-is-opened' : ''}`}
                    title={t('routingTower:lane.rowTitle', { id: String(lane.channelId) })}
                    aria-pressed={isOpened}
                    onClick={() => setLaneId(lane.channelId)}
                    data-channel-id={lane.channelId}
                    data-lane-class={cls}
                    data-testid="tower-lane-row"
                  >
                    <span
                      className="mh-tower-lane-mark"
                      style={{
                        background: `color-mix(in srgb, ${siteTint} 12%, transparent)`,
                        color: siteTint,
                      }}
                      aria-hidden="true"
                    >
                      {siteInitials(lane.site)}
                    </span>
                    <span className="mh-tower-lane-main">
                      <span className="mh-tower-lane-title">
                        <strong title={lane.tokenName}>{lane.tokenName}</strong>
                        <span
                          className={`mh-tower-rate-chip${rateHigh ? ' mh-tower-is-high' : ''}`}
                          title={t('routingTower:lane.rateChipTitle')}
                        >
                          {formatMultiplier(lane.rate)}
                        </span>
                      </span>
                      <span className="mh-tower-lane-sub">
                        <i
                          className="mh-tower-dot"
                          style={{ background: siteTint }}
                          aria-hidden="true"
                        />
                        <span title={lane.site}>{lane.site}</span>
                        <span className="mh-tower-slash">/</span>
                        <span title={lane.account}>{lane.account}</span>
                        <span className="mh-tower-slash">·</span>
                        {protocols.map((protocol, index) => {
                          const needsAttention = protocolNeedsAttention(lane, protocol);
                          return (
                            <Fragment key={protocol}>
                              {index > 0 ? <span className="mh-tower-slash">/</span> : null}
                              <span className={needsAttention ? 'mh-tower-proto-warn' : undefined}>
                                {protocol}
                                {needsAttention ? ' ?' : ''}
                              </span>
                            </Fragment>
                          );
                        })}
                        {hasUpstreamMapping ? (
                          <>
                            <span className="mh-tower-slash">↳</span>
                            <span className="mh-tower-upstream-model" title={lane.upstreamModel}>
                              {shortenName(lane.upstreamModel, 24)}
                            </span>
                          </>
                        ) : null}
                      </span>
                    </span>
                    <span className="mh-tower-lane-side">
                      <span className={`mh-tower-lane-badge mh-tower-is-${cls}`}>{badge}</span>
                      <span className={`mh-tower-lane-note mh-tower-is-${noteTone}`}>{note}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="mh-tower-lane-foot" data-testid="tower-lane-foot">
            {live ? (
              <p>
                {t('routingTower:lane.footLiveLead')}
                <b>{t('routingTower:lane.footLiveStrong1')}</b>
                {t('routingTower:lane.footLiveMid')}
                <b>{t('routingTower:lane.footLiveStrong2')}</b>
                {t('routingTower:lane.footLiveTail')}
              </p>
            ) : (
              <p>
                {t('routingTower:lane.footZeroLead')}
                <b>{t('routingTower:lane.footZeroStrong')}</b>
                {t('routingTower:lane.footZeroTail')}
              </p>
            )}
          </div>
        </section>

        {/* ── Right panel: dispatch brief or lane file ─────────────────── */}
        <aside
          className="mh-tower-panel mh-tower-brief"
          aria-label={t('routingTower:brief.aria')}
          data-testid="tower-brief"
        >
          {selectedLane ? (
            <LaneDossier
              route={route}
              lane={selectedLane}
              snapshot={snapshot}
              locale={locale}
              timeZone={timeZone}
              t={t}
              onBack={backToBrief}
            />
          ) : (
            <DispatchBrief
              route={route}
              snapshot={snapshot}
              risk={risk}
              locale={locale}
              t={t}
            />
          )}
        </aside>
      </div>

      <SimulationDrawer
        open={simulationOpen}
        route={route}
        objective={objective}
        onObjectiveChange={setObjective}
        onClose={onCloseSimulation}
        locale={locale}
        t={t}
      />
    </div>
  );
}

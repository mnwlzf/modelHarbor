// FR-UI-013 / FR-UI-034: model pool & routing page. Replaces the old cards/matrix page
// with the approved two-view cockpit: Route Tower (runtime, single model) and Pool
// Atlas (whole-pool supply & demand), sharing one selected model inside one page.
// Data comes from one local read-only snapshot; the only write surface is the retained
// route-management drawer, opened explicitly from the hero.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Alert, Button, Empty, Skeleton, Tooltip } from 'antd';
import { ControlOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/endpoints';
import type { RoutingSnapshot, RoutingWindow } from '@/api/types';
import { PageToolbar } from '@/app/page-toolbar';
import { errorText } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import AtlasView from './atlas/AtlasView';
import { ROUTING_WINDOWS, defaultRouteName, parseRoutingWindow, type RoutingView } from './model-pool-routing';
import { RouteDrawer } from './RouteDrawer';
import { routingKeys } from './routing-utils';
import TowerView from './tower/TowerView';
import './routing-page.css';

const SNAPSHOT_KEY = ['model-pool-routing', 'snapshot'] as const;

const WINDOW_LABEL_KEYS: Record<RoutingWindow, string> = {
  '7d': 'routing:page.windowOption7d',
  '30d': 'routing:page.windowOption30d',
  all: 'routing:page.windowOptionAll',
};

function TowerGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 18c3-7 6-10 9-8s4 2 7-3" />
      <circle cx="4" cy="18" r="1.5" />
      <circle cx="20" cy="7" r="1.5" />
    </svg>
  );
}

function AtlasGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="5" cy="6" r="2" />
      <circle cx="19" cy="6" r="2" />
      <circle cx="12" cy="18" r="2" />
      <path d="M7 6h10M6 8l5 8M18 8l-5 8" />
    </svg>
  );
}

function snapshotTime(meta: RoutingSnapshot['meta']): string {
  const local = meta.capturedAtLocal?.trim();
  if (local) return local.replace(/\s*[+-]\d{2}:?\d{2}$/, '');
  return meta.capturedAtUtc?.replace('T', ' ').replace(/\.\d+Z$/, 'Z') ?? '';
}

export default function RoutingPage() {
  const { t, i18n } = useTranslation(['routing', 'common']);
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en-US' : 'zh-CN';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [resetSignal, setResetSignal] = useState(0);
  const [simulationOpen, setSimulationOpen] = useState(false);
  const [manageRouteId, setManageRouteId] = useState<number | null>(null);
  const viewTabRefs = useRef<Record<RoutingView, HTMLButtonElement | null>>({
    tower: null,
    atlas: null,
  });

  // FR-UI-034 / DEC-044: traffic window from the URL (?window=7d|30d|all), default 7d.
  // Each window has its own cache entry; "all" is manual-refresh only because it scans
  // the whole request history.
  const rawWindow = searchParams.get('window');
  const snapshotWindow = parseRoutingWindow(rawWindow);
  const snapshotQuery = useQuery({
    queryKey: [...SNAPSHOT_KEY, snapshotWindow],
    queryFn: () => api.modelPoolRoutingSnapshot(snapshotWindow),
    staleTime: 15_000,
    refetchInterval: snapshotWindow === 'all' ? false : 30_000,
    refetchOnWindowFocus: snapshotWindow !== 'all',
  });
  const snapshot = snapshotQuery.data;

  // Only needed when the explicit management drawer is opened; the cockpit itself
  // renders exclusively from the snapshot above.
  const routesQuery = useQuery({
    queryKey: routingKeys.routes(),
    queryFn: api.listRoutes,
    enabled: manageRouteId !== null,
  });

  const rawView = searchParams.get('view');
  const rawRoute = searchParams.get('route') ?? '';
  const legacySearch = searchParams.get('search') ?? '';
  const view: RoutingView = rawView === 'atlas' ? 'atlas' : 'tower';
  const defaultName = snapshot ? defaultRouteName(snapshot) : '';

  // Drop unknown window values (e.g. legacy ?window=24h) and fall back to the default.
  useEffect(() => {
    if (rawWindow === null) return;
    if (ROUTING_WINDOWS.includes(rawWindow as RoutingWindow)) return;
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('window');
        return next;
      },
      { replace: true },
    );
  }, [rawWindow, setSearchParams]);

  // Route names are the public deep-link key. Legacy numeric ?route=<id> links are
  // resolved to the current name so old bookmarks keep landing on the same model.
  const selectedRouteName = useMemo(() => {
    if (!snapshot) return '';
    if (rawRoute && snapshot.routes.some((route) => route.name === rawRoute)) return rawRoute;
    if (/^\d+$/.test(rawRoute)) {
      const legacy = snapshot.routes.find((route) => String(route.id) === rawRoute);
      if (legacy) return legacy.name;
    }
    return defaultName;
  }, [snapshot, rawRoute, defaultName]);

  const selectedRoute = useMemo(
    () => snapshot?.routes.find((route) => route.name === selectedRouteName),
    [snapshot, selectedRouteName],
  );

  // Repair invalid / legacy deep links without adding history entries. A route that
  // vanished after a refresh falls back to the highest-demand route (or empty state).
  useEffect(() => {
    if (!snapshot) return;
    const byName = rawRoute !== '' && snapshot.routes.some((route) => route.name === rawRoute);
    const legacy =
      rawRoute !== '' && /^\d+$/.test(rawRoute)
        ? snapshot.routes.find((route) => String(route.id) === rawRoute)
        : undefined;
    if (byName) return;
    if (legacy) {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.set('route', legacy.name);
          return next;
        },
        { replace: true },
      );
      return;
    }
    if (rawRoute !== '' || searchParams.has('tab')) {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('route');
          next.delete('tab');
          return next;
        },
        { replace: true },
      );
    }
  }, [snapshot, rawRoute, searchParams, setSearchParams]);

  const setView = useCallback(
    (next: RoutingView) => {
      setSimulationOpen(false);
      setSearchParams(
        (previous) => {
          const params = new URLSearchParams(previous);
          if (next === 'atlas') params.set('view', 'atlas');
          else params.delete('view');
          return params;
        },
        { replace: false },
      );
    },
    [setSearchParams],
  );

  const handleSelectRoute = useCallback(
    (routeName: string) => {
      if (!snapshot?.routes.some((route) => route.name === routeName)) return;
      setSearchParams(
        (previous) => {
          const params = new URLSearchParams(previous);
          params.set('route', routeName);
          if (view === 'atlas') params.set('view', 'atlas');
          else params.delete('view');
          return params;
        },
        { replace: true },
      );
    },
    [snapshot, setSearchParams, view],
  );

  const setSnapshotWindow = useCallback(
    (next: RoutingWindow) => {
      setSearchParams(
        (previous) => {
          const params = new URLSearchParams(previous);
          if (next === '7d') params.delete('window');
          else params.set('window', next);
          return params;
        },
        { replace: false },
      );
    },
    [setSearchParams],
  );

  const handleResetView = useCallback(() => {
    setResetSignal((value) => value + 1);
    setSearchParams(
      (previous) => {
        const params = new URLSearchParams(previous);
        params.delete('route');
        if (view === 'atlas') params.set('view', 'atlas');
        else params.delete('view');
        return params;
      },
      { replace: true },
    );
  }, [setSearchParams, view]);

  // FR-UI-034: 1 / 3 switch views, ignored inside form fields and while a drawer is
  // open, mirroring the approved cockpit keyboard contract.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() ?? '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (simulationOpen || manageRouteId !== null) return;
      if (event.key === '1') setView('tower');
      else if (event.key === '3') setView('atlas');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setView, simulationOpen, manageRouteId]);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, current: RoutingView) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next: RoutingView =
      event.key === 'Home'
        ? 'tower'
        : event.key === 'End'
          ? 'atlas'
          : current === 'tower'
            ? 'atlas'
            : 'tower';
    setView(next);
    viewTabRefs.current[next]?.focus();
  };

  const handleManageClose = useCallback(() => {
    setManageRouteId(null);
    void queryClient.invalidateQueries({ queryKey: SNAPSHOT_KEY });
    void queryClient.invalidateQueries({ queryKey: routingKeys.routes() });
  }, [queryClient]);

  const handleManageDeleted = useCallback(() => {
    handleManageClose();
  }, [handleManageClose]);

  const localeDuration = useMemo(() => {
    const overview = snapshot?.overview;
    if (!overview?.firstRequestAt || !overview?.lastRequestAt) return null;
    const start = new Date(overview.firstRequestAt).getTime();
    const end = new Date(overview.lastRequestAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
    const minutes = Math.floor((end - start) / 60_000);
    if (minutes < 1) return t('routing:page.durationUnderMinute');
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return t('routing:page.durationMinutes', { minutes: rest });
    if (rest === 0) return t('routing:page.durationHours', { hours });
    return t('routing:page.durationHoursMinutes', { hours, minutes: rest });
  }, [snapshot, t]);

  const stamp = useMemo(() => {
    if (!snapshot) return '';
    const requests = formatNumber(snapshot.overview.requests, locale);
    return localeDuration
      ? t('routing:page.stamp', { requests, duration: localeDuration })
      : t('routing:page.requestsOnly', { requests });
  }, [snapshot, locale, localeDuration, t]);

  const capturedLabel = snapshot ? snapshotTime(snapshot.meta) : '';
  const meta = snapshot?.meta;
  const viewCopy = view === 'tower'
    ? {
        kicker: t('routing:page.kickerTower'),
        title: t('routing:page.titleTower'),
        sub: t('routing:page.subTower'),
      }
    : {
        kicker: t('routing:page.kickerAtlas'),
        title: t('routing:page.titleAtlas'),
        sub: t('routing:page.subAtlas'),
      };

  const loading = snapshotQuery.isPending && !snapshot;
  const failed = snapshotQuery.isError && !snapshot;
  const empty = !!snapshot && snapshot.routes.length === 0;
  const manageRoute =
    manageRouteId !== null
      ? routesQuery.data?.routes.find((route) => route.id === manageRouteId)
      : undefined;

  const refreshButton = (
    <Tooltip title={t('common:action.refresh')}>
      <Button
        type="text"
        size="small"
        className="leading-none"
        icon={<ReloadOutlined spin={snapshotQuery.isFetching} />}
        onClick={() => void snapshotQuery.refetch()}
        aria-label={t('common:action.refresh')}
        data-testid="routing-refresh"
      />
    </Tooltip>
  );

  return (
    <div className="mh-rp-page" data-testid="routing-page" data-view={view}>
      <PageToolbar>{refreshButton}</PageToolbar>

      {snapshot ? (
        <header className="mh-rp-hero" data-testid="routing-hero">
          <div className="mh-rp-hero-lead">
            <span className="mh-rp-kicker">{viewCopy.kicker}</span>
            <div className="mh-rp-heading">
              <h1 id="routing-view-title">{viewCopy.title}</h1>
              <p>{viewCopy.sub}</p>
            </div>
          </div>
          <div className="mh-rp-hero-side">
            <div className="mh-rp-hero-meta">
              <span className="mh-rp-stamp" title={meta?.windowLocal ? t('routing:page.windowHint', { window: meta.windowLocal }) : undefined}>
                {stamp}
              </span>
              <span
                className="mh-rp-snapshot"
                title={t('routing:page.snapshotTitle', {
                  source: meta?.source ?? '',
                })}
                data-testid="routing-snapshot-stamp"
              >
                {t('routing:page.snapshot', { time: capturedLabel })}
              </span>
              {snapshotQuery.isFetching ? (
                <span className="mh-rp-refreshing" role="status">
                  {t('routing:page.refreshing')}
                </span>
              ) : null}
            </div>
            <div className="mh-rp-hero-actions">
              <div
                className="mh-rp-window"
                role="group"
                aria-label={t('routing:page.windowGroupAria')}
                title={t('routing:page.windowScopeHint')}
                data-testid="routing-window-switch"
              >
                {ROUTING_WINDOWS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={`mh-rp-window-btn${snapshotWindow === item ? ' is-active' : ''}`}
                    aria-pressed={snapshotWindow === item}
                    title={item === 'all' ? t('routing:page.windowAllHint') : t('routing:page.windowScopeHint')}
                    onClick={() => setSnapshotWindow(item)}
                    data-testid={`routing-window-${item}`}
                  >
                    {t(WINDOW_LABEL_KEYS[item])}
                  </button>
                ))}
              </div>
              {view === 'tower' ? (
                <>
                  <Button
                    className="mh-rp-manage"
                    icon={<ControlOutlined />}
                    disabled={!selectedRoute}
                    onClick={() => {
                      if (selectedRoute) setManageRouteId(selectedRoute.id);
                    }}
                    data-testid="routing-manage-route"
                  >
                    {t('routing:page.manageRoute')}
                  </Button>
                  <Button
                    type="primary"
                    className="mh-rp-sim"
                    icon={<ThunderboltOutlined />}
                    disabled={!selectedRoute}
                    onClick={(event) => {
                      // Focus the trigger before opening so the modal can always
                      // restore focus here, including programmatic activation.
                      event.currentTarget.focus();
                      setSimulationOpen(true);
                    }}
                    data-testid="routing-open-simulation"
                  >
                    {t('routing:page.simulation')}
                    <span className="mh-rp-sim-arrow" aria-hidden="true">↗</span>
                  </Button>
                </>
              ) : null}
              <div
                className="mh-rp-switch"
                role="tablist"
                aria-label={t('routing:page.viewSwitchAria')}
                data-testid="routing-view-switch"
              >
                <button
                  ref={(node) => {
                    viewTabRefs.current.tower = node;
                  }}
                  id="routing-tab-tower"
                  type="button"
                  role="tab"
                  className={`mh-rp-tab${view === 'tower' ? ' is-active' : ''}`}
                  aria-selected={view === 'tower'}
                  aria-controls="routing-panel-tower"
                  tabIndex={view === 'tower' ? 0 : -1}
                  onClick={() => setView('tower')}
                  onKeyDown={(event) => handleTabKeyDown(event, 'tower')}
                  data-testid="routing-tab-tower"
                >
                  <span className="mh-rp-tab-icon"><TowerGlyph /></span>
                  <span className="mh-rp-tab-copy">
                    <b>{t('routing:page.tabTower')}</b>
                    <small>{t('routing:page.tabTowerHint')}</small>
                  </span>
                  <kbd>1</kbd>
                </button>
                <button
                  ref={(node) => {
                    viewTabRefs.current.atlas = node;
                  }}
                  id="routing-tab-atlas"
                  type="button"
                  role="tab"
                  className={`mh-rp-tab${view === 'atlas' ? ' is-active' : ''}`}
                  aria-selected={view === 'atlas'}
                  aria-controls="routing-panel-atlas"
                  tabIndex={view === 'atlas' ? 0 : -1}
                  onClick={() => setView('atlas')}
                  onKeyDown={(event) => handleTabKeyDown(event, 'atlas')}
                  data-testid="routing-tab-atlas"
                >
                  <span className="mh-rp-tab-icon"><AtlasGlyph /></span>
                  <span className="mh-rp-tab-copy">
                    <b>{t('routing:page.tabAtlas')}</b>
                    <small>{t('routing:page.tabAtlasHint')}</small>
                  </span>
                  <kbd>3</kbd>
                </button>
              </div>
            </div>
          </div>
        </header>
      ) : null}

      {snapshot && snapshotQuery.isError ? (
        <Alert
          className="mh-rp-stale"
          type="warning"
          showIcon
          message={t('routing:state.staleWarning')}
          action={
            <Button size="small" onClick={() => void snapshotQuery.refetch()}>
              {t('common:action.retry')}
            </Button>
          }
          data-testid="routing-stale-alert"
        />
      ) : null}

      {loading ? (
        <div className="mh-rp-state" role="status" aria-live="polite" data-testid="routing-loading">
          <span className="sr-only">{t('routing:state.loading')}</span>
          <Skeleton active paragraph={{ rows: 9 }} />
        </div>
      ) : failed ? (
        <div className="mh-rp-state" data-testid="routing-error">
          <Alert
            type="error"
            showIcon
            message={t('routing:state.errorTitle')}
            description={
              <>
                <p>{t('routing:state.errorDescription')}</p>
                <p className="mh-rp-error-detail">{errorText(snapshotQuery.error)}</p>
              </>
            }
            action={
              <Button type="primary" onClick={() => void snapshotQuery.refetch()} loading={snapshotQuery.isFetching}>
                {t('common:action.retry')}
              </Button>
            }
          />
        </div>
      ) : empty ? (
        <div className="mh-rp-state" data-testid="routing-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div className="mh-rp-empty-copy">
                <strong>{t('routing:state.emptyTitle')}</strong>
                <span>{t('routing:state.emptyDescription')}</span>
              </div>
            }
          >
            <div className="mh-rp-empty-actions">
              <Button type="primary" onClick={() => navigate('/upstream/sites')}>
                {t('routing:state.goUpstream')}
              </Button>
              <Button onClick={() => navigate('/runtime/probe')}>{t('routing:state.goRuntime')}</Button>
            </div>
          </Empty>
        </div>
      ) : snapshot ? (
        <div
          className="mh-rp-view"
          id={`routing-panel-${view}`}
          role="tabpanel"
          aria-labelledby={`routing-tab-${view}`}
          data-testid="routing-panel"
        >
          {view === 'tower' ? (
            <TowerView
              snapshot={snapshot}
              selectedRouteName={selectedRouteName}
              onSelectRoute={handleSelectRoute}
              simulationOpen={simulationOpen}
              onCloseSimulation={() => setSimulationOpen(false)}
              onManageRoute={(routeId) => setManageRouteId(routeId)}
              initialSearch={legacySearch}
            />
          ) : (
            <AtlasView
              snapshot={snapshot}
              selectedRouteName={selectedRouteName}
              onSelectRoute={handleSelectRoute}
              resetSignal={resetSignal}
              onResetView={handleResetView}
            />
          )}
        </div>
      ) : null}

      <RouteDrawer
        key={manageRouteId ?? 'closed'}
        open={manageRouteId !== null}
        routeId={manageRouteId}
        route={manageRoute}
        routeLoading={routesQuery.isPending && manageRouteId !== null}
        routeError={routesQuery.isError ? routesQuery.error : undefined}
        onRetryRoutes={() => void routesQuery.refetch()}
        onClose={handleManageClose}
        onDeleted={handleManageDeleted}
      />
    </div>
  );
}

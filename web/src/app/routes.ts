// FR-UX-021: route chunk table and prefetch helpers.
//
// Every page is a separate chunk. Keeping the loaders in one module lets the shell
// warm a chunk on hover and in idle time, so the first click on a menu item no
// longer waits for a network round trip to the server.

const routeLoaders = {
  '/': () => import('@/features/overview/OverviewPage'),
  '/announcements': () => import('@/features/announcements/AnnouncementsPage'),
  '/upstream/accounts': () => import('@/features/upstream/AccountsPage'),
  '/upstream/sites': () => import('@/features/upstream/UpstreamPage'),
  '/upstream/keys': () => import('@/features/upstream/UpstreamKeysPage'),
  '/routing': () => import('@/features/routing/RoutingPage'),
  '/keys': () => import('@/features/keys/KeysPage'),
  '/key-model-mappings': () => import('@/features/key-model-mappings/KeyModelMappingsPage'),
  '/requests': () => import('@/features/requests/RequestsPage'),
  '/cost': () => import('@/features/cost/CostPage'),
  '/profit': () => import('@/features/profit/ProfitPage'),
  '/pricing': () => import('@/features/pricing/PricingPage'),
  '/cache': () => import('@/features/cache/CachePage'),
  '/runtime/probe': () => import('@/features/probe-ledger/ProbeLedgerPage'),
  '/runtime/probe/canvas': () => import('@/features/probe-workspace/ProbeCanvasPage'),
  '/runtime/probe/models': () => import('@/features/probe-workspace/ProbeModelsPage'),
  '/runtime/log-probe/backfill': () => import('@/features/log-probe/BackfillDetailPage'),
  '/runtime/log-probe': () => import('@/features/log-probe/LogProbePage'),
  '/qqbot': () => import('@/features/qqbot/QqbotPage'),
  '/lottery': () => import('@/features/lottery/LotteryPage'),
  '/notifications': () => import('@/features/notifications/NotificationsPage'),
  '/settings': () => import('@/features/settings/SettingsPage'),
  '/404': () => import('@/features/not-found/NotFoundPage'),
  '/login': () => import('@/features/auth/LoginPage'),
};

export type RoutePath = keyof typeof routeLoaders;

const ROUTE_PATHS = Object.keys(routeLoaders) as RoutePath[];

export const routeChunks = routeLoaders;

/** Resolve a pathname to the most specific page chunk. */
export function routeForPath(path: string): RoutePath | undefined {
  if (path === '/') return '/';
  let match: RoutePath | undefined;
  for (const candidate of ROUTE_PATHS) {
    if (candidate === '/') continue;
    if (path !== candidate && !path.startsWith(`${candidate}/`)) continue;
    if (!match || candidate.length > match.length) match = candidate;
  }
  return match;
}

/** Warm one page chunk; a repeated call resolves from the module cache. */
export function prefetchRoute(path: string): void {
  const match = routeForPath(path);
  const loader = match ? routeLoaders[match] : undefined;
  if (loader) void loader();
}

/** Warm every page chunk, used once after the first paint. */
export function prefetchAllRoutes(): void {
  for (const loader of Object.values(routeLoaders)) void loader();
}

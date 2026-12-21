// FR-UX-021: route chunk table and prefetch helpers.
//
// Every page is a separate chunk. Keeping the loaders in one module lets the shell
// warm a chunk on hover and in idle time, so the first click on a menu item no
// longer waits for a network round trip to the server.

const routeLoaders = {
  '/': () => import('@/features/overview/OverviewPage'),
  '/upstream/accounts': () => import('@/features/upstream/AccountsPage'),
  '/upstream/sites': () => import('@/features/upstream/UpstreamPage'),
  '/routing': () => import('@/features/routing/RoutingPage'),
  '/keys': () => import('@/features/keys/KeysPage'),
  '/requests': () => import('@/features/requests/RequestsPage'),
  '/cost': () => import('@/features/cost/CostPage'),
  '/reports': () => import('@/features/reports/ReportsPage'),
  '/profit': () => import('@/features/profit/ProfitPage'),
  '/pricing': () => import('@/features/pricing/PricingPage'),
  '/cache': () => import('@/features/cache/CachePage'),
  '/runtime/probe': () => import('@/features/probe-ledger/ProbeLedgerPage'),
  '/runtime/log-probe/backfill': () => import('@/features/log-probe/BackfillDetailPage'),
  '/runtime/log-probe': () => import('@/features/log-probe/LogProbePage'),
  '/runtime': () => import('@/features/runtime/RuntimePage'),
  '/settings': () => import('@/features/settings/SettingsPage'),
  '/404': () => import('@/features/not-found/NotFoundPage'),
  '/login': () => import('@/features/auth/LoginPage'),
};

export type RoutePath = keyof typeof routeLoaders;

/** Insertion order matters for prefix matching when pages have sub-routes. */
const ROUTE_PREFETCH_ORDER = Object.keys(routeLoaders) as RoutePath[];

export const routeChunks = routeLoaders;

function resolveLoader(path: string): (() => Promise<unknown>) | undefined {
  if (path === '/') return routeLoaders['/'];
  const match = ROUTE_PREFETCH_ORDER.find(
    (candidate) => candidate !== '/' && path.startsWith(candidate),
  );
  return match ? routeLoaders[match] : undefined;
}

/** Warm one page chunk; a repeated call resolves from the module cache. */
export function prefetchRoute(path: string): void {
  const loader = resolveLoader(path);
  if (loader) void loader();
}

/** Warm every page chunk, used once after the first paint. */
export function prefetchAllRoutes(): void {
  for (const loader of Object.values(routeLoaders)) void loader();
}

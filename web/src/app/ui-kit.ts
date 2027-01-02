// FR-FE-013: every page is registered with exactly one component library.
// The application shell is registered separately and is always antd.

export type UiKit = 'antd' | 'heroui';

export interface UiKitEntry {
  route: string;
  file: string;
  kit: UiKit;
  reason: string;
}

export const APP_SHELL: UiKitEntry = {
  route: 'shell',
  file: 'app/AppShell',
  kit: 'antd',
  reason: 'Application navigation shell is the registered antd exception.',
};

export const ROUTE_KITS: UiKitEntry[] = [
  { route: '/login', file: 'features/auth/LoginPage', kit: 'antd', reason: 'Single-field authentication form.' },
  { route: '/', file: 'features/overview/OverviewPage', kit: 'heroui', reason: 'Display-led overview cards and status presentation.' },
  { route: '/announcements', file: 'features/announcements/AnnouncementsPage', kit: 'antd', reason: 'Announcement chronicle with month index, inline expansion, source coverage and a local read marker.' },
  { route: '/upstream/sites', file: 'features/upstream/UpstreamPage', kit: 'antd', reason: 'Site-only upstream list with compact summary and pagination.' },
  { route: '/upstream/accounts', file: 'features/upstream/AccountsPage', kit: 'antd', reason: 'Account workbench / ledger switch with paginated upstream keys and accounts.' },
  { route: '/upstream/keys', file: 'features/upstream/UpstreamKeysPage', kit: 'antd', reason: 'Read-only upstream key overview with platform filter and rate-column sorting.' },
  { route: '/routing', file: 'features/routing/RoutingPage', kit: 'antd', reason: 'Route Tower and Pool Atlas cockpit; retained route-management drawer uses antd forms.' },
  { route: '/keys', file: 'features/keys/KeysPage', kit: 'antd', reason: 'Data-dense distribution key table and policy form.' },
  { route: '/key-model-mappings', file: 'features/key-model-mappings/KeyModelMappingsPage', kit: 'antd', reason: 'KeyScope workspace: paginated key rail, server-paginated mapping table and target-picker drawer.' },
  { route: '/requests', file: 'features/requests/RequestsPage', kit: 'antd', reason: 'Server-paginated request log with filters.' },
  { route: '/cost', file: 'features/cost/CostPage', kit: 'antd', reason: 'Billing Bento cockpit with aggregate drill-down drawers.' },
  { route: '/profit', file: 'features/profit/ProfitPage', kit: 'antd', reason: 'Profit report: date filters, conclusion cards and breakdown tables.' },
  { route: '/pricing', file: 'features/pricing/PricingPage', kit: 'antd', reason: 'Price audit tables, clickable stat filters and trend drawer.' },
  { route: '/cache', file: 'features/cache/CachePage', kit: 'antd', reason: 'Cache reuse report: cards, composition bars, trend and dimension tabs.' },
  { route: '/runtime/probe', file: 'features/probe-ledger/ProbeLedgerPage', kit: 'antd', reason: 'Model probe causal ledger: dense table, causal inspector and traffic-window detail.' },
  { route: '/runtime/probe/canvas', file: 'features/probe-workspace/ProbeCanvasPage', kit: 'antd', reason: 'Model probe workspace canvas tab: pan/zoom stage graph, node inspector and paginated real instances.' },
  { route: '/runtime/probe/models', file: 'features/probe-workspace/ProbeModelsPage', kit: 'antd', reason: 'Model probe workspace model-flow tab: one account section per account with one pan/zoom five-stage lane per model.' },
  { route: '/runtime/log-probe', file: 'features/log-probe/LogProbePage', kit: 'antd', reason: 'Log probe on-call overview: cards, SVG trends and a paginated scope table.' },
  { route: '/runtime/log-probe/backfill', file: 'features/log-probe/BackfillDetailPage', kit: 'antd', reason: 'Backfill detail workbench: searchable scope selector, cause cards, cursor lane and expandable read table.' },
  { route: '/qqbot', file: 'features/qqbot/QqbotPage', kit: 'antd', reason: 'QQ bot settings, target table, event log and delivery records use antd forms, tables and modals.' },
  { route: '/lottery', file: 'features/lottery/LotteryPage', kit: 'antd', reason: 'Lottery settings, draw ledger, bindings and command audit use antd forms and tables.' },
  { route: '/notifications', file: 'features/notifications/NotificationsPage', kit: 'antd', reason: 'Notification overview, rule editor with live preview, recipients, issue events and delivery retry use antd forms, drawers and tables.' },
  { route: '/settings', file: 'features/settings/SettingsPage', kit: 'antd', reason: 'Global settings and appearance forms.' },
  { route: '/404', file: 'features/not-found/NotFoundPage', kit: 'antd', reason: 'Simple result page.' },
];

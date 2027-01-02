import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { App as AntdApp, Skeleton } from 'antd';
import { AuthProvider, useAuth } from './auth';
import { RuntimeProvider } from './runtime';
import { ThemeProvider } from './theme';
import AppShell, { RequireAuth } from './AppShell';
import { routeChunks } from './routes';
import { queryClient } from '@/lib/query-client';

const LoginPage = lazy(routeChunks['/login']);
const OverviewPage = lazy(routeChunks['/']);
const AnnouncementsPage = lazy(routeChunks['/announcements']);
const UpstreamPage = lazy(routeChunks['/upstream/sites']);
const AccountsPage = lazy(routeChunks['/upstream/accounts']);
const UpstreamKeysPage = lazy(routeChunks['/upstream/keys']);
const RoutingPage = lazy(routeChunks['/routing']);
const KeysPage = lazy(routeChunks['/keys']);
const KeyModelMappingsPage = lazy(routeChunks['/key-model-mappings']);
const RequestsPage = lazy(routeChunks['/requests']);
const CostPage = lazy(routeChunks['/cost']);
const ProfitPage = lazy(routeChunks['/profit']);
const PricingPage = lazy(routeChunks['/pricing']);
const CachePage = lazy(routeChunks['/cache']);
const ProbeLedgerPage = lazy(routeChunks['/runtime/probe']);
const ProbeCanvasPage = lazy(routeChunks['/runtime/probe/canvas']);
const ProbeModelsPage = lazy(routeChunks['/runtime/probe/models']);
const LogProbePage = lazy(routeChunks['/runtime/log-probe']);
const BackfillDetailPage = lazy(routeChunks['/runtime/log-probe/backfill']);
const QqbotPage = lazy(routeChunks['/qqbot']);
const LotteryPage = lazy(routeChunks['/lottery']);
const NotificationsPage = lazy(routeChunks['/notifications']);
const SettingsPage = lazy(routeChunks['/settings']);
const NotFoundPage = lazy(routeChunks['/404']);

function PublicOnly() {
  const { authenticated } = useAuth();
  if (authenticated) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={<div className="p-6"><Skeleton active paragraph={{ rows: 6 }} /></div>}>
      <LoginPage />
    </Suspense>
  );
}

function LegacyRedirect({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate to={{ pathname: to, search: location.search }} replace />;
}

function TrafficRedirect() {
  const location = useLocation();
  const tab = new URLSearchParams(location.search).get('tab');
  return <Navigate to={{ pathname: tab === 'cost' ? '/cost' : '/requests', search: location.search }} replace />;
}

// FR-UI-012: the old combined page is split into sites and accounts. Keep bookmarks
// working: the legacy ?site= shortcut and /upstream/sites/:id route land on the account
// ledger's site filter instead of an already-retired site detail page.
function UpstreamRedirect() {
  const location = useLocation();
  const site = new URLSearchParams(location.search).get('site');
  if (site && /^\d+$/.test(site)) {
    return <Navigate to={`/upstream/accounts?site=${site}`} replace />;
  }
  return <Navigate to={{ pathname: '/upstream/sites', search: location.search }} replace />;
}

function LegacySiteRedirect() {
  const { siteId } = useParams();
  return <Navigate to={`/upstream/accounts?site=${siteId ?? ''}`} replace />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ThemeProvider>
          <RuntimeProvider>
            <AntdApp>
              <BrowserRouter>
                <Routes>
                  <Route path="/login" element={<PublicOnly />} />
                  <Route element={<RequireAuth />}>
                    <Route path="/sites" element={<LegacyRedirect to="/upstream/sites" />} />
                    <Route path="/logs" element={<LegacyRedirect to="/requests" />} />
                    <Route path="/consumption" element={<LegacyRedirect to="/cost" />} />
                    <Route path="/reports" element={<LegacyRedirect to="/cost" />} />
                    <Route path="/probe-flow" element={<LegacyRedirect to="/runtime/probe" />} />
                    <Route path="/runtime" element={<LegacyRedirect to="/runtime/probe" />} />
                    <Route path="/traffic" element={<TrafficRedirect />} />
                    <Route element={<AppShell />}>
                      <Route index element={<OverviewPage />} />
                      <Route path="/announcements" element={<AnnouncementsPage />} />
                      <Route path="/upstream" element={<UpstreamRedirect />} />
                      <Route path="/upstream/sites" element={<UpstreamPage />} />
                      <Route path="/upstream/accounts" element={<AccountsPage />} />
                      <Route path="/upstream/keys" element={<UpstreamKeysPage />} />
                      <Route path="/upstream/sites/:siteId" element={<LegacySiteRedirect />} />
                      <Route path="/routing" element={<RoutingPage />} />
                      <Route path="/keys" element={<KeysPage />} />
                      <Route path="/key-model-mappings" element={<KeyModelMappingsPage />} />
                      <Route path="/requests" element={<RequestsPage />} />
                      <Route path="/cost" element={<CostPage />} />
                      <Route path="/profit" element={<ProfitPage />} />
                      <Route path="/pricing" element={<PricingPage />} />
                      <Route path="/cache" element={<CachePage />} />
                      <Route path="/runtime/probe" element={<ProbeLedgerPage />} />
                      <Route path="/runtime/probe/canvas" element={<ProbeCanvasPage />} />
                      <Route path="/runtime/probe/models" element={<ProbeModelsPage />} />
                      <Route path="/runtime/log-probe" element={<LogProbePage />} />
                      <Route path="/runtime/log-probe/backfill" element={<BackfillDetailPage />} />
                      <Route path="/qqbot" element={<QqbotPage />} />
                      <Route path="/lottery" element={<LotteryPage />} />
                      <Route path="/notifications" element={<NotificationsPage />} />
                      <Route path="/settings" element={<SettingsPage />} />
                      <Route path="/404" element={<NotFoundPage />} />
                      <Route path="*" element={<NotFoundPage />} />
                    </Route>
                  </Route>
                </Routes>
              </BrowserRouter>
            </AntdApp>
          </RuntimeProvider>
        </ThemeProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

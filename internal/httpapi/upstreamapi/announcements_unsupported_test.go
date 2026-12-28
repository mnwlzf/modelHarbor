package upstreamapi

import (
	"bytes"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/managementauth"
	"modelharbor/internal/mockupstream"
	"modelharbor/internal/persistence"
	"modelharbor/internal/platform"
	"modelharbor/internal/secure"
	"modelharbor/internal/upstreamsync"
)

type lockedAnnouncementLog struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedAnnouncementLog) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedAnnouncementLog) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type upstreamCallLog struct {
	mu    sync.Mutex
	calls []string
}

func (l *upstreamCallLog) handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		l.mu.Lock()
		l.calls = append(l.calls, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		l.mu.Unlock()
		next.ServeHTTP(w, r)
	})
}

func (l *upstreamCallLog) count(methodAndPath string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, call := range l.calls {
		if strings.HasPrefix(call, methodAndPath+"?") {
			n++
		}
	}
	return n
}

// assertNoUpstreamAnnouncementWrites 断言只读边界：零标记已读 POST、零管理员公告端点、
// 用户公告 GET 不携带 unread_only 等查询参数。
func (l *upstreamCallLog) assertNoUpstreamAnnouncementWrites(t *testing.T) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, call := range l.calls {
		if strings.Contains(call, "/api/v1/admin/announcements") {
			t.Fatalf("upstream admin announcements endpoint called: %s", call)
		}
		if strings.HasPrefix(call, "POST /api/v1/announcements") ||
			strings.HasPrefix(call, "PUT /api/v1/announcements") ||
			strings.HasPrefix(call, "PATCH /api/v1/announcements") {
			t.Fatalf("upstream announcement write called: %s", call)
		}
		if strings.HasPrefix(call, "GET /api/v1/announcements?") && !strings.HasSuffix(call, "GET /api/v1/announcements?") {
			t.Fatalf("upstream announcements must not receive query params (unread_only): %s", call)
		}
	}
}

func newAnnouncementLogEnv(t *testing.T) (*apiEnv, *lockedAnnouncementLog) {
	t.Helper()
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatalf("open vault: %v", err)
	}
	store.SetVault(vault)
	t.Cleanup(func() { _ = store.Close() })
	logBuf := &lockedAnnouncementLog{}
	logger := slog.New(slog.NewTextHandler(logBuf, nil))
	clock := bizclock.New(time.UTC)
	adapter := platform.New()
	svc := &upstreamsync.Service{
		Store: store, Vault: vault, Clock: clock, Adapter: adapter, Logger: logger,
	}
	auth := managementauth.New(store, clock, logger)
	mgmt := upstreamsync.NewManagementService(store, clock, auth, logger, nil, svc.DiscoverToken)
	mux := http.NewServeMux()
	Mount(mux, Deps{
		Store: store, Vault: vault, Clock: clock, Adapter: adapter, Sync: svc,
		Auth: auth, Management: mgmt, Logger: logger,
	})
	return &apiEnv{t: t, store: store, vault: vault, mux: mux, dbPath: filepath.Join(dir, "test.db")}, logBuf
}

func newMockUpstreamServer(t *testing.T, log *upstreamCallLog, middleware func(http.ResponseWriter, *http.Request) bool, announcements ...mockupstream.ManagementAnnouncementConfig) string {
	t.Helper()
	opts, _ := mgmtMockOptions()
	opts.Management.Announcements = announcements
	base := mockupstream.NewHandler(opts)
	srv := httptest.NewServer(log.handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if middleware != nil && middleware(w, r) {
			return
		}
		base.ServeHTTP(w, r)
	})))
	t.Cleanup(srv.Close)
	return srv.URL
}

func connectAnnouncementUpstream(t *testing.T, env *apiEnv, baseURL, name string) (int64, int64) {
	t.Helper()
	status, body := env.do(http.MethodPost, "/api/v1/admin/sites", map[string]any{
		"name": name, "platform": "sub2api", "baseUrl": baseURL,
	})
	if status != http.StatusCreated {
		t.Fatalf("create site %s: %d %s", name, status, body)
	}
	siteID := nestedID(t, body, "site")
	accountID := connectViaAPI(t, env, siteID, map[string]any{
		"name": name + "-account", "accessToken": testMgmtAccess, "refreshToken": testMgmtRefresh,
		"tokenExpiresAt": time.Now().Add(time.Hour).UnixMilli(),
	})
	return siteID, accountID
}

func announcementSourcesByAccount(t *testing.T, raw []byte) map[int64]map[string]any {
	t.Helper()
	out := map[int64]map[string]any{}
	for _, item := range decodeMap(t, raw)["sources"].([]any) {
		source := item.(map[string]any)
		out[int64(source["accountId"].(float64))] = source
	}
	return out
}

func assertFailedAnnouncementSource(t *testing.T, source map[string]any, wantCode string) {
	t.Helper()
	if source["status"] != "failed" || source["errorCode"] != wantCode {
		t.Fatalf("source = %#v, want failed/%s", source, wantCode)
	}
	items, ok := source["announcements"].([]any)
	if !ok || items == nil || len(items) != 0 {
		t.Fatalf("failed source announcements = %#v, want []", source["announcements"])
	}
	encoded := string(mustJSON(t, source))
	if !strings.Contains(encoded, `"announcements":[]`) {
		t.Fatalf("announcements must serialize as []: %s", encoded)
	}
}

func TestListAnnouncementsMaps404And405ToUnsupported(t *testing.T) {
	for _, code := range []int{http.StatusNotFound, http.StatusMethodNotAllowed} {
		t.Run(fmt.Sprintf("HTTP %d", code), func(t *testing.T) {
			const secretMarker = "upstream-404-secret-detail"
			log := &upstreamCallLog{}
			baseURL := newMockUpstreamServer(t, log, func(w http.ResponseWriter, r *http.Request) bool {
				if r.URL.Path == "/api/v1/announcements" {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(code)
					_, _ = fmt.Fprintf(w, `{"code":%d,"message":%q}`, code, secretMarker)
					return true
				}
				return false
			}, mockupstream.ManagementAnnouncementConfig{
				ID: 1, Title: "Must not appear", Content: "Hidden", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
			})
			env, logBuf := newAnnouncementLogEnv(t)
			_, accountID := connectAnnouncementUpstream(t, env, baseURL, fmt.Sprintf("site-%d", code))

			status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
			if status != http.StatusOK {
				t.Fatalf("status = %d, body = %s", status, raw)
			}
			assertNoLeak(t, raw, "unsupported response", secretMarker, testMgmtAccess, testMgmtRefresh, testMgmtKey, baseURL)
			assertFailedAnnouncementSource(t, announcementSourcesByAccount(t, raw)[accountID], codeAnnouncementsUnsupported)
			if log.count("GET /api/v1/announcements") != 1 {
				t.Fatalf("unsupported must not retry: calls = %#v", log.calls)
			}
			log.assertNoUpstreamAnnouncementWrites(t)
			logs := logBuf.String()
			if strings.Contains(logs, secretMarker) || strings.Contains(logs, testMgmtAccess) ||
				strings.Contains(logs, testMgmtRefresh) || strings.Contains(logs, baseURL) ||
				!strings.Contains(logs, codeAnnouncementsUnsupported) {
				t.Fatalf("unexpected log content: %s", logs)
			}
		})
	}
}

func TestListAnnouncementsPartialUnsupportedAcrossIndependentSites(t *testing.T) {
	log404, log405, logOK, logEmpty := &upstreamCallLog{}, &upstreamCallLog{}, &upstreamCallLog{}, &upstreamCallLog{}
	failWith := func(code int) func(http.ResponseWriter, *http.Request) bool {
		return func(w http.ResponseWriter, r *http.Request) bool {
			if r.URL.Path == "/api/v1/announcements" {
				w.WriteHeader(code)
				_, _ = w.Write([]byte(`{"code":404,"message":"injected upstream private failure"}`))
				return true
			}
			return false
		}
	}
	url404 := newMockUpstreamServer(t, log404, failWith(http.StatusNotFound))
	url405 := newMockUpstreamServer(t, log405, failWith(http.StatusMethodNotAllowed))
	urlOK := newMockUpstreamServer(t, logOK, nil,
		mockupstream.ManagementAnnouncementConfig{
			ID: 17, Title: "Visible on ok site", Content: "Body", NotifyMode: "silent", ReadAt: "2026-12-24T01:02:03Z",
			CreatedAt: "2026-12-19T00:00:00Z", UpdatedAt: "2026-12-20T00:00:00Z",
		},
		mockupstream.ManagementAnnouncementConfig{
			ID: 18, Title: "Unread on ok site", Content: "Body 2", NotifyMode: "popup",
			CreatedAt: "2026-12-21T00:00:00Z", UpdatedAt: "2026-12-21T00:00:00Z",
		})
	urlEmpty := newMockUpstreamServer(t, logEmpty, nil)

	env, _ := newAnnouncementLogEnv(t)
	_, acc404 := connectAnnouncementUpstream(t, env, url404, "site-404")
	_, acc405 := connectAnnouncementUpstream(t, env, url405, "site-405")
	siteOK, accOK := connectAnnouncementUpstream(t, env, urlOK, "site-ok")
	_, accEmpty := connectAnnouncementUpstream(t, env, urlEmpty, "site-empty")

	status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", status, raw)
	}
	assertNoLeak(t, raw, "partial response", "injected upstream private failure", testMgmtAccess, testMgmtRefresh, testMgmtKey)
	byAccount := announcementSourcesByAccount(t, raw)
	if len(byAccount) != 4 {
		t.Fatalf("sources = %d, want 4: %s", len(byAccount), raw)
	}
	assertFailedAnnouncementSource(t, byAccount[acc404], codeAnnouncementsUnsupported)
	assertFailedAnnouncementSource(t, byAccount[acc405], codeAnnouncementsUnsupported)

	okSource := byAccount[accOK]
	if okSource["status"] != "ok" || okSource["siteId"].(float64) != float64(siteOK) {
		t.Fatalf("ok source = %#v", okSource)
	}
	okItems := okSource["announcements"].([]any)
	if len(okItems) != 2 {
		t.Fatalf("ok items = %#v, want 2", okItems)
	}
	if okItems[0].(map[string]any)["readAt"] != "2026-12-24T01:02:03Z" {
		t.Fatalf("upstream readAt missing: %#v", okItems[0])
	}
	if _, exists := okItems[1].(map[string]any)["readAt"]; exists {
		t.Fatalf("unread item must keep omitted readAt: %#v", okItems[1])
	}
	emptySource := byAccount[accEmpty]
	if emptySource["status"] != "ok" {
		t.Fatalf("empty source = %#v", emptySource)
	}
	if items, ok := emptySource["announcements"].([]any); !ok || items == nil || len(items) != 0 {
		t.Fatalf("zero-announcement account must be ok + [], got %#v", emptySource)
	}
	if !strings.Contains(string(mustJSON(t, emptySource)), `"announcements":[]`) {
		t.Fatalf("empty ok announcements must serialize as []: %#v", emptySource)
	}
	for _, l := range []*upstreamCallLog{log404, log405, logOK, logEmpty} {
		l.assertNoUpstreamAnnouncementWrites(t)
		if l.count("GET /api/v1/announcements") != 1 {
			t.Fatalf("expected exactly one announcement GET per source, got %#v", l.calls)
		}
	}
}

func TestListAnnouncementsReauthAfterRefreshAndServerError(t *testing.T) {
	const secretMarker = "persistent-401-private-detail"
	log401, log500 := &upstreamCallLog{}, &upstreamCallLog{}
	url401 := newMockUpstreamServer(t, log401, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path == "/api/v1/announcements" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = fmt.Fprintf(w, `{"code":401,"message":%q}`, secretMarker)
			return true
		}
		return false
	})
	url500 := newMockUpstreamServer(t, log500, func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path == "/api/v1/announcements" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"code":500,"message":"500 internal secret body"}`))
			return true
		}
		return false
	})

	env, logBuf := newAnnouncementLogEnv(t)
	_, acc401 := connectAnnouncementUpstream(t, env, url401, "site-reauth")
	_, acc500 := connectAnnouncementUpstream(t, env, url500, "site-500")

	status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", status, raw)
	}
	assertNoLeak(t, raw, "reauth response", secretMarker, "500 internal secret body", testMgmtAccess, testMgmtRefresh, url401)
	byAccount := announcementSourcesByAccount(t, raw)
	assertFailedAnnouncementSource(t, byAccount[acc401], domain.CodeReauthRequired)
	assertFailedAnnouncementSource(t, byAccount[acc500], codeAnnouncementFetchFailed)

	if got := log401.count("GET /api/v1/announcements"); got != 2 {
		t.Fatalf("401 announcement GET count = %d, want 2: %#v", got, log401.calls)
	}
	if got := log401.count("POST /api/v1/auth/refresh"); got != 1 {
		t.Fatalf("refresh count = %d, want 1: %#v", got, log401.calls)
	}
	if got := log500.count("GET /api/v1/announcements"); got != 1 {
		t.Fatalf("500 announcement GET count = %d, want 1", got)
	}
	log401.assertNoUpstreamAnnouncementWrites(t)
	log500.assertNoUpstreamAnnouncementWrites(t)
	logs := logBuf.String()
	for _, forbidden := range []string{secretMarker, "500 internal secret body", testMgmtAccess, testMgmtRefresh, "mock-access-"} {
		if strings.Contains(logs, forbidden) {
			t.Fatalf("logs leaked %q: %s", forbidden, logs)
		}
	}
}

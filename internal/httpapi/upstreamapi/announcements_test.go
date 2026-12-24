package upstreamapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/mockupstream"
)

func announcementEnv(t *testing.T, announcements ...mockupstream.ManagementAnnouncementConfig) (*apiEnv, *mockupstream.ManagementConfig) {
	t.Helper()
	opts, cfg := mgmtMockOptions()
	cfg.Announcements = announcements
	env := newAPIEnv(t, opts)
	siteID := createMgmtSite(t, env)
	connectViaAPI(t, env, siteID, map[string]any{
		"name": "announcement-reader", "accessToken": testMgmtAccess, "refreshToken": testMgmtRefresh,
		"tokenExpiresAt": time.Now().Add(time.Hour).UnixMilli(),
	})
	return env, cfg
}

func TestListAnnouncementsAggregatesVisibleItems(t *testing.T) {
	env, _ := announcementEnv(t,
		mockupstream.ManagementAnnouncementConfig{
			ID: 17, Title: "Scheduled notice", Content: "First line\nSecond line", NotifyMode: "popup",
			StartsAt: "2026-12-20T08:00:00Z", EndsAt: "2026-12-31T08:00:00Z",
			ReadAt: "2026-12-24T01:02:03Z", CreatedAt: "2026-12-19T00:00:00Z", UpdatedAt: "2026-12-20T00:00:00Z",
		},
		mockupstream.ManagementAnnouncementConfig{
			ID: 18, Title: "Unread notice", Content: "Body", NotifyMode: "silent",
			CreatedAt: "2026-12-18T00:00:00Z", UpdatedAt: "2026-12-18T00:00:00Z",
		},
	)
	status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", status, raw)
	}
	assertNoLeak(t, raw, "announcements", testMgmtAccess, testMgmtRefresh, testMgmtKey)
	payload := decodeMap(t, raw)
	if generatedAt, _ := payload["generatedAt"].(string); generatedAt == "" {
		t.Fatalf("generatedAt missing: %s", raw)
	}
	sources, ok := payload["sources"].([]any)
	if !ok || len(sources) != 1 {
		t.Fatalf("sources = %#v, want one", payload["sources"])
	}
	source := sources[0].(map[string]any)
	if source["status"] != "ok" || source["accountName"] != "announcement-reader" ||
		source["siteId"].(float64) <= 0 || source["accountId"].(float64) <= 0 {
		t.Fatalf("source = %#v", source)
	}
	if _, hasError := source["errorCode"]; hasError {
		t.Fatalf("ok source must not carry errorCode: %#v", source)
	}
	items := source["announcements"].([]any)
	if len(items) != 2 {
		t.Fatalf("announcements = %#v", items)
	}
	first := items[0].(map[string]any)
	if first["id"].(float64) != 17 || first["title"] != "Scheduled notice" ||
		first["content"] != "First line\nSecond line" || first["notifyMode"] != "popup" ||
		first["readAt"] != "2026-12-24T01:02:03Z" || first["startsAt"] != "2026-12-20T08:00:00Z" ||
		first["endsAt"] != "2026-12-31T08:00:00Z" || first["createdAt"] == "" || first["updatedAt"] == "" {
		t.Fatalf("first item = %#v", first)
	}
	second := items[1].(map[string]any)
	if _, hasReadAt := second["readAt"]; hasReadAt {
		t.Fatalf("unread item must omit readAt: %#v", second)
	}
}

func TestListAnnouncementsReportsSourceFailureWithoutClaimingEmpty(t *testing.T) {
	env, cfg := announcementEnv(t, mockupstream.ManagementAnnouncementConfig{
		ID: 1, Title: "Hidden by failure", Content: "Body", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
	})
	cfg.FailPaths = map[string]int{"GET /api/v1/announcements": http.StatusInternalServerError}
	status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", status, raw)
	}
	assertNoLeak(t, raw, "announcements failure", testMgmtAccess, testMgmtRefresh, testMgmtKey)
	payload := decodeMap(t, raw)
	sources := payload["sources"].([]any)
	if len(sources) != 1 {
		t.Fatalf("sources = %#v", sources)
	}
	source := sources[0].(map[string]any)
	if source["status"] != "failed" || source["errorCode"] != "announcements_fetch_failed" {
		t.Fatalf("source = %#v", source)
	}
	items, ok := source["announcements"].([]any)
	if !ok || len(items) != 0 {
		t.Fatalf("failed source announcements = %#v, want []", source["announcements"])
	}
}

func TestListAnnouncementsSkipsDisabledSitesAndReturnsEmptyArray(t *testing.T) {
	env, _ := announcementEnv(t)
	status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", status, raw)
	}
	if _, ok := decodeMap(t, raw)["sources"].([]any); !ok {
		t.Fatalf("sources must be an array: %s", raw)
	}
	sites, err := env.store.ListSites(context.Background())
	if err != nil || len(sites) != 1 {
		t.Fatalf("list sites: %v %#v", err, sites)
	}
	if err := env.store.SetSiteEnabled(context.Background(), sites[0].ID, false); err != nil {
		t.Fatalf("disable site: %v", err)
	}
	status, raw = env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, body = %s", status, raw)
	}
	sources := decodeMap(t, raw)["sources"].([]any)
	if len(sources) != 0 {
		t.Fatalf("disabled site must not be fetched: %#v", sources)
	}
}

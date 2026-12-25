package upstreamapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/mockupstream"
	"modelharbor/internal/persistence"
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

func TestAnnouncementLocalReadIsAttachedWithoutChangingUpstreamReadAt(t *testing.T) {
	env, cfg := announcementEnv(t,
		mockupstream.ManagementAnnouncementConfig{
			ID: 17, Title: "Read upstairs", Content: "Body", NotifyMode: "popup",
			ReadAt: "2026-12-24T01:02:03Z", CreatedAt: "2026-12-19T00:00:00Z", UpdatedAt: "2026-12-20T00:00:00Z",
		},
		mockupstream.ManagementAnnouncementConfig{
			ID: 18, Title: "Still new here", Content: "Body", NotifyMode: "silent",
			CreatedAt: "2026-12-18T00:00:00Z", UpdatedAt: "2026-12-18T00:00:00Z",
		},
	)
	status, raw := env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("initial GET status = %d, body = %s", status, raw)
	}
	source := decodeMap(t, raw)["sources"].([]any)[0].(map[string]any)
	siteID := int64(source["siteId"].(float64))
	before := source["announcements"].([]any)
	if _, exists := before[0].(map[string]any)["localReadAt"]; exists {
		t.Fatalf("fresh local read must omit localReadAt: %#v", before[0])
	}
	// GET 只读：尚未标记前本地表必须为空。
	if reads, err := env.store.ListAnnouncementLocalReads(context.Background()); err != nil || len(reads) != 0 {
		t.Fatalf("GET must not write local reads: %#v, %v", reads, err)
	}

	status, raw = env.do(http.MethodPost, "/api/v1/admin/announcements/read", map[string]any{"siteId": siteID, "id": 17})
	if status != http.StatusOK {
		t.Fatalf("mark status = %d, body = %s", status, raw)
	}
	assertNoLeak(t, raw, "announcement local read", testMgmtAccess, testMgmtRefresh, testMgmtKey)
	marked := decodeMap(t, raw)
	localReadAt, _ := marked["localReadAt"].(string)
	if localReadAt == "" || marked["siteId"].(float64) != float64(siteID) || marked["id"].(float64) != 17 {
		t.Fatalf("mark response = %#v", marked)
	}
	// 幂等：重复标记返回首次本地时间。
	status, raw = env.do(http.MethodPost, "/api/v1/admin/announcements/read", map[string]any{"siteId": siteID, "id": 17})
	if status != http.StatusOK || decodeMap(t, raw)["localReadAt"] != localReadAt {
		t.Fatalf("repeat mark status=%d body=%s want localReadAt=%s", status, raw, localReadAt)
	}

	// 上游不可用不影响本地标记；本地标记也不需要访问上游。
	cfg.FailPaths = map[string]int{"GET /api/v1/announcements": http.StatusInternalServerError}
	status, raw = env.do(http.MethodPost, "/api/v1/admin/announcements/read", map[string]any{"siteId": siteID, "id": 18})
	if status != http.StatusOK {
		t.Fatalf("local mark should not depend on upstream: status=%d body=%s", status, raw)
	}
	delete(cfg.FailPaths, "GET /api/v1/announcements")

	status, raw = env.do(http.MethodGet, "/api/v1/admin/announcements", nil)
	if status != http.StatusOK {
		t.Fatalf("GET after mark status = %d, body = %s", status, raw)
	}
	items := decodeMap(t, raw)["sources"].([]any)[0].(map[string]any)["announcements"].([]any)
	first := items[0].(map[string]any)
	second := items[1].(map[string]any)
	if first["localReadAt"] != localReadAt {
		t.Fatalf("localReadAt = %#v, want %s", first["localReadAt"], localReadAt)
	}
	if first["readAt"] != "2026-12-24T01:02:03Z" {
		t.Fatalf("upstream readAt changed: %#v", first["readAt"])
	}
	if second["localReadAt"] == nil {
		t.Fatalf("second locally-read item missing localReadAt: %#v", second)
	}
	if _, exists := second["readAt"]; exists {
		t.Fatalf("local read must not fabricate upstream readAt: %#v", second)
	}
	reads, err := env.store.ListAnnouncementLocalReads(context.Background())
	if err != nil || len(reads) != 2 {
		t.Fatalf("local reads = %#v, %v", reads, err)
	}
	if _, ok := reads[persistence.AnnouncementReadKey{SiteID: siteID, AnnouncementID: 17}]; !ok {
		t.Fatalf("missing key site=%d id=17 in %#v", siteID, reads)
	}
}

func TestMarkAnnouncementLocalReadRejectsInvalidRequests(t *testing.T) {
	env, _ := announcementEnv(t)
	cases := []struct {
		name string
		body any
		code int
		want string
	}{
		{"missing fields", map[string]any{}, http.StatusBadRequest, "invalid_announcement_read"},
		{"zero site", map[string]any{"siteId": 0, "id": 1}, http.StatusBadRequest, "invalid_announcement_read"},
		{"negative announcement", map[string]any{"siteId": 1, "id": -1}, http.StatusBadRequest, "invalid_announcement_read"},
		{"unknown field", map[string]any{"siteId": 1, "id": 1, "readAt": "2026-12-25T00:00:00Z"}, http.StatusBadRequest, "invalid_json"},
		{"missing site", map[string]any{"siteId": 999999, "id": 1}, http.StatusNotFound, "site_not_found"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, raw := env.do(http.MethodPost, "/api/v1/admin/announcements/read", tc.body)
			if status != tc.code || errorCode(t, raw) != tc.want {
				t.Fatalf("status=%d body=%s, want %d %s", status, raw, tc.code, tc.want)
			}
		})
	}
}

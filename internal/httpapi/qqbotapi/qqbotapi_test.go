package qqbotapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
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
	"modelharbor/internal/httpapi"
	"modelharbor/internal/httpapi/qqbotapi"
	"modelharbor/internal/persistence"
	"modelharbor/internal/qqbot"
	"modelharbor/internal/secure"
)

const testAdminToken = "qqbot-api-test-admin-token-0123456789"

type fakeQQ struct {
	mu         sync.Mutex
	tokenCalls int
	sendCalls  int
	invalid    bool
	sendStatus []int
	sendBodies []string
}

func (f *fakeQQ) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.URL.Path == "/app/getAppAccessToken" {
			f.tokenCalls++
			if f.invalid {
				_, _ = io.WriteString(w, `{"code":100016,"message":"invalid appid or secret"}`)
				return
			}
			_, _ = io.WriteString(w, `{"access_token":"tok-1","expires_in":"7200"}`)
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/messages") {
			http.NotFound(w, r)
			return
		}
		f.sendCalls++
		status := http.StatusOK
		body := `{"id":"msg-1"}`
		idx := f.sendCalls - 1
		if idx < len(f.sendStatus) && f.sendStatus[idx] != 0 {
			status = f.sendStatus[idx]
		}
		if idx < len(f.sendBodies) && f.sendBodies[idx] != "" {
			body = f.sendBodies[idx]
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	})
}

type apiEnv struct {
	store *persistence.Store
	fake  *fakeQQ
	base  string
}

func newAPIEnv(t *testing.T) *apiEnv {
	t.Helper()
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "qqbot.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatalf("open vault: %v", err)
	}
	store.SetVault(vault)
	fake := &fakeQQ{}
	qqSrv := httptest.NewServer(fake.handler())
	t.Cleanup(qqSrv.Close)
	svc := qqbot.NewService(store, bizclock.New(time.UTC), slog.New(slog.NewTextHandler(io.Discard, nil)), qqbot.Options{
		APIBase: qqSrv.URL, HTTPClient: qqSrv.Client(),
	})
	mux := http.NewServeMux()
	qqbotapi.Mount(mux, qqbotapi.Deps{Store: store, Service: svc, ListenerEnabled: true})
	srv := httptest.NewServer(httpapi.AdminAuth(testAdminToken, mux))
	t.Cleanup(srv.Close)
	return &apiEnv{store: store, fake: fake, base: srv.URL}
}

func (e *apiEnv) do(t *testing.T, method, path string, body any) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, e.base+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+testAdminToken)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

func (e *apiEnv) configure(t *testing.T) {
	t.Helper()
	secret := "secret-1"
	if _, err := e.store.PutQQBotSettings(context.Background(), domain.QQBotSettings{
		Enabled: true, AppID: "app-1", CallbackURL: "https://example.com/qqbot/callback",
	}, &secret); err != nil {
		t.Fatalf("configure: %v", err)
	}
}

func TestQQBotSettingsAndVerifyAPI(t *testing.T) {
	env := newAPIEnv(t)
	status, raw := env.do(t, http.MethodGet, "/api/v1/admin/qqbot/settings", nil)
	if status != http.StatusOK || strings.Contains(string(raw), "appSecret") {
		t.Fatalf("initial settings status=%d body=%s", status, raw)
	}
	// 未配置时校验返回 409。
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/verify", nil)
	if status != http.StatusConflict || !strings.Contains(string(raw), domain.CodeQQBotNotConfigured) {
		t.Fatalf("verify unconfigured status=%d body=%s", status, raw)
	}
	status, raw = env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"enabled": true, "appId": "app-1", "appSecret": "secret-1", "callbackUrl": "https://example.com/qqbot/callback",
	})
	if status != http.StatusOK {
		t.Fatalf("put settings status=%d body=%s", status, raw)
	}
	if strings.Contains(string(raw), "secret-1") || strings.Contains(string(raw), "appSecret") {
		t.Fatalf("settings response leaked secret: %s", raw)
	}
	var settings domain.QQBotSettings
	if err := json.Unmarshal(raw, &settings); err != nil || !settings.Enabled || !settings.HasAppSecret || settings.AppID != "app-1" {
		t.Fatalf("settings = %+v err=%v", settings, err)
	}
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/verify", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"ok":true`) || strings.Contains(string(raw), "tok-1") {
		t.Fatalf("verify status=%d body=%s", status, raw)
	}
	// 空 appSecret 必须 400；启用但缺少凭证也必须 400。
	status, raw = env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{"appSecret": ""})
	if status != http.StatusBadRequest || !strings.Contains(string(raw), domain.CodeInvalidQQBotSettings) {
		t.Fatalf("empty secret status=%d body=%s", status, raw)
	}
	// 无效凭证校验 400。
	env.fake.invalid = true
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/verify", nil)
	if status != http.StatusBadRequest || !strings.Contains(string(raw), domain.CodeQQBotCredentialsInvalid) {
		t.Fatalf("invalid verify status=%d body=%s", status, raw)
	}
}

func TestQQBotSettingsValidationAndUnauthorized(t *testing.T) {
	env := newAPIEnv(t)
	// 无令牌 401。
	req, _ := http.NewRequest(http.MethodGet, env.base+"/api/v1/admin/qqbot/settings", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d", resp.StatusCode)
	}
	// 空更新 400。
	if status, _ := env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{}); status != http.StatusBadRequest {
		t.Fatalf("empty update status = %d", status)
	}
	// 启用但没有凭证 400。
	if status, raw := env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{"enabled": true}); status != http.StatusBadRequest || !strings.Contains(string(raw), domain.CodeInvalidQQBotSettings) {
		t.Fatalf("enable without credentials status=%d body=%s", status, raw)
	}
	// 非 https 回调地址 400。
	status, raw := env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"appId": "app-1", "appSecret": "secret-1", "callbackUrl": "http://example.com/callback",
	})
	if status != http.StatusBadRequest || !strings.Contains(string(raw), domain.CodeInvalidQQBotSettings) {
		t.Fatalf("http callback status=%d body=%s", status, raw)
	}
}

func TestQQBotTargetsCRUDAndSend(t *testing.T) {
	env := newAPIEnv(t)
	env.configure(t)
	status, raw := env.do(t, http.MethodPost, "/api/v1/admin/qqbot/targets", map[string]any{
		"type": "c2c", "openid": "user-1", "name": "Alice",
	})
	if status != http.StatusCreated {
		t.Fatalf("create target status=%d body=%s", status, raw)
	}
	var created struct {
		Target domain.QQBotTarget `json:"target"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Target.ID == 0 || created.Target.Source != "manual" {
		t.Fatalf("created = %+v err=%v", created, err)
	}
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/targets", map[string]any{"type": "c2c", "openid": "user-1"})
	if status != http.StatusConflict || !strings.Contains(string(raw), domain.CodeDuplicateRecord) {
		t.Fatalf("duplicate target status=%d body=%s", status, raw)
	}
	status, raw = env.do(t, http.MethodGet, "/api/v1/admin/qqbot/targets", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"total":1`) {
		t.Fatalf("list targets status=%d body=%s", status, raw)
	}
	status, raw = env.do(t, http.MethodPatch, "/api/v1/admin/qqbot/targets/1", map[string]any{"name": "Alice 2", "enabled": false})
	if status != http.StatusOK || !strings.Contains(string(raw), `"enabled":false`) {
		t.Fatalf("patch target status=%d body=%s", status, raw)
	}
	// 停用目标发送 409。
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": 1, "content": "hello"})
	if status != http.StatusConflict || !strings.Contains(string(raw), domain.CodeQQBotTargetDisabled) {
		t.Fatalf("send disabled status=%d body=%s", status, raw)
	}
	// 重新启用并发送成功。
	status, raw = env.do(t, http.MethodPatch, "/api/v1/admin/qqbot/targets/1", map[string]any{"enabled": true})
	if status != http.StatusOK {
		t.Fatalf("enable target status=%d body=%s", status, raw)
	}
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": 1, "content": " hello "})
	if status != http.StatusOK {
		t.Fatalf("send status=%d body=%s", status, raw)
	}
	var sent struct {
		Delivery domain.QQBotDelivery `json:"delivery"`
	}
	if err := json.Unmarshal(raw, &sent); err != nil || sent.Delivery.Status != domain.QQBotDeliverySent || sent.Delivery.MessageID != "msg-1" || sent.Delivery.Content != "hello" {
		t.Fatalf("delivery = %+v err=%v", sent.Delivery, err)
	}
	status, raw = env.do(t, http.MethodGet, "/api/v1/admin/qqbot/deliveries?limit=10", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"total":1`) {
		t.Fatalf("deliveries status=%d body=%s", status, raw)
	}
	// 空内容 400，目标不存在 404。
	if status, _ := env.do(t, http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": 1, "content": " "}); status != http.StatusBadRequest {
		t.Fatalf("empty content status=%d", status)
	}
	if status, raw := env.do(t, http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": 999, "content": "x"}); status != http.StatusNotFound || !strings.Contains(string(raw), domain.CodeQQBotTargetNotFound) {
		t.Fatalf("missing target status=%d body=%s", status, raw)
	}
	// 删除后 404。
	status, raw = env.do(t, http.MethodDelete, "/api/v1/admin/qqbot/targets/1", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"deleted":true`) {
		t.Fatalf("delete target status=%d body=%s", status, raw)
	}
	if status, _ := env.do(t, http.MethodDelete, "/api/v1/admin/qqbot/targets/1", nil); status != http.StatusNotFound {
		t.Fatalf("delete missing target status=%d", status)
	}
}

func TestQQBotSendFailureReturnsDelivery(t *testing.T) {
	env := newAPIEnv(t)
	env.configure(t)
	status, raw := env.do(t, http.MethodPost, "/api/v1/admin/qqbot/targets", map[string]any{"type": "c2c", "openid": "user-1"})
	if status != http.StatusCreated {
		t.Fatalf("create target status=%d body=%s", status, raw)
	}
	env.fake.sendStatus = []int{http.StatusBadRequest, http.StatusInternalServerError}
	env.fake.sendBodies = []string{`{"code":40054013,"message":"rejected"}`, `{"code":50055002,"message":"send error"}`}
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": 1, "content": "one"})
	if status != http.StatusOK {
		t.Fatalf("failed send should return 200 with delivery, status=%d body=%s", status, raw)
	}
	var failed struct {
		Delivery domain.QQBotDelivery `json:"delivery"`
	}
	if err := json.Unmarshal(raw, &failed); err != nil || failed.Delivery.Status != domain.QQBotDeliveryFailed || failed.Delivery.ErrorCode != domain.CodeQQBotSendFailed {
		t.Fatalf("failed delivery = %+v err=%v", failed.Delivery, err)
	}
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": 1, "content": "two"})
	if status != http.StatusOK {
		t.Fatalf("unknown send status=%d body=%s", status, raw)
	}
	var unknown struct {
		Delivery domain.QQBotDelivery `json:"delivery"`
	}
	if err := json.Unmarshal(raw, &unknown); err != nil || unknown.Delivery.Status != domain.QQBotDeliveryUnknown || unknown.Delivery.ErrorCode != domain.CodeQQBotSendUnknown {
		t.Fatalf("unknown delivery = %+v err=%v", unknown.Delivery, err)
	}
}

func TestQQBotEventsAndOverviewAPI(t *testing.T) {
	env := newAPIEnv(t)
	env.configure(t)
	now := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	if _, err := env.store.RecordQQBotEvent(context.Background(), domain.QQBotEvent{
		EventID: "evt-1", EventType: "C2C_MESSAGE_CREATE", MessageID: "msg-1", UserOpenID: "user-1",
		Content: "hello", OccurredAt: now.Format(time.RFC3339Nano), ReceivedAt: now.Format(time.RFC3339Nano),
		Payload: []byte(`{"id":"evt-1","op":0,"t":"C2C_MESSAGE_CREATE"}`),
	}, &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: "user-1", Name: "Alice"}); err != nil {
		t.Fatalf("record event: %v", err)
	}
	status, raw := env.do(t, http.MethodGet, "/api/v1/admin/qqbot/events?limit=10", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"total":1`) || strings.Contains(string(raw), `"payload"`) {
		t.Fatalf("events status=%d body=%s", status, raw)
	}
	var list struct {
		Events []domain.QQBotEvent `json:"events"`
	}
	if err := json.Unmarshal(raw, &list); err != nil || len(list.Events) != 1 || list.Events[0].Content != "hello" {
		t.Fatalf("events = %+v err=%v", list.Events, err)
	}
	status, raw = env.do(t, http.MethodGet, "/api/v1/admin/qqbot/events/1", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"payload"`) {
		t.Fatalf("event detail status=%d body=%s", status, raw)
	}
	if status, _ := env.do(t, http.MethodGet, "/api/v1/admin/qqbot/events/999", nil); status != http.StatusNotFound {
		t.Fatalf("missing event status=%d", status)
	}
	if status, _ := env.do(t, http.MethodGet, "/api/v1/admin/qqbot/events?limit=0", nil); status != http.StatusBadRequest {
		t.Fatalf("bad limit status=%d", status)
	}
	status, raw = env.do(t, http.MethodGet, "/api/v1/admin/qqbot/overview", nil)
	if status != http.StatusOK {
		t.Fatalf("overview status=%d body=%s", status, raw)
	}
	var overview domain.QQBotOverview
	if err := json.Unmarshal(raw, &overview); err != nil || !overview.Configured || !overview.CallbackListenerEnabled || overview.TargetCount != 1 || overview.EventCount != 1 {
		t.Fatalf("overview = %+v err=%v", overview, err)
	}
}

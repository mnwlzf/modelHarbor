package e2e

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"modelharbor/internal/app"
	"modelharbor/internal/config"
	"modelharbor/internal/domain"
)

type qqFake struct {
	mu       sync.Mutex
	token    int
	send     int
	sendBody string
}

func (f *qqFake) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch r.URL.Path {
		case "/app/getAppAccessToken":
			f.token++
			_, _ = io.WriteString(w, `{"access_token":"tok-e2e","expires_in":"7200"}`)
		case "/v2/users/user-1/messages":
			f.send++
			raw, _ := io.ReadAll(r.Body)
			f.sendBody = string(raw)
			_, _ = io.WriteString(w, `{"id":"msg-e2e"}`)
		default:
			http.NotFound(w, r)
		}
	})
}

func newQQBotE2E(t *testing.T) (*app.App, string, string, *qqFake) {
	t.Helper()
	fake := &qqFake{}
	qqSrv := httptest.NewServer(fake.handler())
	t.Cleanup(qqSrv.Close)
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{
		Address: "127.0.0.1:0", DataDir: t.TempDir(), AdminToken: adminToken,
		BusinessZone: "Asia/Shanghai", Location: loc, LogLevel: slog.LevelError, DisableWorkers: true,
		SSEMaxLineBytes: 1 << 20, SSEMaxEventBytes: 1 << 20, SSEMaxEventLines: 4096,
		BillingTickInterval: 10 * time.Millisecond, BillingFirstReadDelay: 0,
		BillingPageInterval: 0, BillingPageJitter: 0, BillingRoundInterval: 100 * time.Millisecond,
		BillingAccountBudgetPerHour: 100, BillingOriginBudgetPerHour: 100,
		QQBotAPIBase: qqSrv.URL, QQBotAddress: "127.0.0.1:0", QQBotRetentionDays: 30,
	}
	logger := slog.New(slog.NewJSONHandler(io.Discard, &slog.HandlerOptions{Level: slog.LevelError}))
	application, err := app.Build(cfg, "e2e", logger)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = application.Close() })
	mainSrv := httptest.NewServer(application.Handler)
	t.Cleanup(mainSrv.Close)
	callbackSrv := httptest.NewServer(application.QQBotHandler)
	t.Cleanup(callbackSrv.Close)
	return application, mainSrv.URL, callbackSrv.URL, fake
}

func (e *qqFake) counts() (int, int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.token, e.send
}

func signQQEvent(t *testing.T, secret string, body []byte, ts string) (string, string) {
	t.Helper()
	seed := secret
	for len(seed) < ed25519.SeedSize {
		seed = strings.Repeat(seed, 2)
	}
	seed = seed[:ed25519.SeedSize]
	private := ed25519.NewKeyFromSeed([]byte(seed))
	return ts, hex.EncodeToString(ed25519.Sign(private, append([]byte(ts), body...)))
}

func TestQQBotCapabilityEndToEnd(t *testing.T) {
	application, base, callbackBase, fake := newQQBotE2E(t)
	if application.QQBotServer() == nil {
		t.Fatal("QQBotServer must be available when QQBotAddress is set")
	}
	admin := func(method, path string, body any) (int, []byte) {
		var reader io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			reader = bytes.NewReader(raw)
		}
		req, err := http.NewRequest(method, base+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+adminToken)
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

	status, raw := admin(http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"enabled": true, "appId": "app-1", "appSecret": "secret-1", "callbackUrl": "https://example.com/qqbot/callback",
	})
	if status != http.StatusOK || strings.Contains(string(raw), "secret-1") {
		t.Fatalf("settings status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/qqbot/verify", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("verify status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/qqbot/targets", map[string]any{"type": "c2c", "openid": "user-1", "name": "Alice"})
	if status != http.StatusCreated {
		t.Fatalf("create target status=%d body=%s", status, raw)
	}
	var created struct {
		Target domain.QQBotTarget `json:"target"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Target.ID == 0 {
		t.Fatalf("target = %+v err=%v", created.Target, err)
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/qqbot/send", map[string]any{"targetId": created.Target.ID, "content": "hello"})
	if status != http.StatusOK {
		t.Fatalf("send status=%d body=%s", status, raw)
	}
	var sent struct {
		Delivery domain.QQBotDelivery `json:"delivery"`
	}
	if err := json.Unmarshal(raw, &sent); err != nil || sent.Delivery.Status != domain.QQBotDeliverySent || sent.Delivery.MessageID != "msg-e2e" {
		t.Fatalf("delivery = %+v err=%v", sent.Delivery, err)
	}
	if fake.sendBody == "" {
		t.Fatal("fake QQ API did not receive send request")
	}
	var sentPayload struct {
		MsgType  int `json:"msg_type"`
		Markdown struct {
			Content string `json:"content"`
		} `json:"markdown"`
	}
	if err := json.Unmarshal([]byte(fake.sendBody), &sentPayload); err != nil || sentPayload.MsgType != 2 || sentPayload.Markdown.Content != "hello" {
		t.Fatalf("manual QQ send must use Markdown msg_type=2: %s err=%v", fake.sendBody, err)
	}

	// 回调地址验证：op 13 不要求签名。
	validation := []byte(`{"d":{"plain_token":"token-1","event_ts":"1725442341"},"op":13}`)
	resp, err := http.Post(callbackBase+"/qqbot/callback", "application/json", bytes.NewReader(validation))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), `"plain_token":"token-1"`) || !strings.Contains(string(raw), `"signature"`) {
		t.Fatalf("validation status=%d body=%s", resp.StatusCode, raw)
	}

	// 普通事件：Ed25519 验签、落库、自动登记目标、ACK。
	eventBody := []byte(`{"id":"evt-e2e","op":0,"t":"C2C_MESSAGE_CREATE","d":{"id":"msg-in","author":{"user_openid":"user-2","username":"Bob"},"content":"hello from QQ","timestamp":"2026-07-21T10:00:00+08:00"}}`)
	ts, sig := signQQEvent(t, "secret-1", eventBody, "1725442341")
	req, _ := http.NewRequest(http.MethodPost, callbackBase+"/qqbot/callback", bytes.NewReader(eventBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Signature-Timestamp", ts)
	req.Header.Set("X-Signature-Ed25519", sig)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), `"op":12`) {
		t.Fatalf("callback status=%d body=%s", resp.StatusCode, raw)
	}
	if _, err := application.Store.GetQQBotAIReplyByEventID(context.Background(), "evt-e2e"); err == nil {
		t.Fatal("LLM disabled must not enqueue an AI reply task")
	}
	status, raw = admin(http.MethodGet, "/api/v1/admin/qqbot/events?limit=10", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), "hello from QQ") || strings.Contains(string(raw), `"payload"`) {
		t.Fatalf("events status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodGet, "/api/v1/admin/qqbot/targets", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"openid":"user-2"`) {
		t.Fatalf("targets status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodGet, "/api/v1/admin/qqbot/overview", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"eventCount":1`) || !strings.Contains(string(raw), `"deliveryCount":1`) {
		t.Fatalf("overview status=%d body=%s", status, raw)
	}
	tokens, sends := fake.counts()
	if tokens == 0 || sends != 1 {
		t.Fatalf("fake QQ calls tokens=%d sends=%d", tokens, sends)
	}
	// 主服务不能处理回调路径。
	mainResp, err := http.Post(base+"/qqbot/callback", "application/json", bytes.NewReader(validation))
	if err != nil {
		t.Fatal(err)
	}
	mainResp.Body.Close()
	if mainResp.StatusCode == http.StatusOK {
		t.Fatalf("main server must not expose QQ callback, got %d", mainResp.StatusCode)
	}
}

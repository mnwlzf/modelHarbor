package qqbot

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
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
	"modelharbor/internal/persistence"
	"modelharbor/internal/secure"
)

type fakeQQ struct {
	mu           sync.Mutex
	tokenCalls   int
	sendCalls    int
	lastAuth     string
	lastBody     string
	failToken    bool
	invalidToken bool
	sendStatus   []int
	sendBodies   []string
	sendDelay    time.Duration
}

func (f *fakeQQ) handler(t *testing.T) http.Handler {
	t.Helper()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch r.URL.Path {
		case "/app/getAppAccessToken":
			f.tokenCalls++
			if f.failToken {
				w.WriteHeader(http.StatusBadGateway)
				_, _ = io.WriteString(w, `{"code":100001,"message":"too many requests"}`)
				return
			}
			if f.invalidToken {
				_, _ = io.WriteString(w, `{"code":100016,"message":"invalid appid or secret"}`)
				return
			}
			_, _ = io.WriteString(w, `{"access_token":"tok-1","expires_in":"7200"}`)
		default:
			if !strings.HasSuffix(r.URL.Path, "/messages") {
				http.NotFound(w, r)
				return
			}
			if f.sendDelay > 0 {
				time.Sleep(f.sendDelay)
			}
			f.sendCalls++
			f.lastAuth = r.Header.Get("Authorization")
			raw, _ := io.ReadAll(r.Body)
			f.lastBody = string(raw)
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
		}
	})
}

func newServiceTestEnv(t *testing.T) (*Service, *persistence.Store, *fakeQQ, *httptest.Server) {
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
	secret := "secret-1"
	if _, err := store.PutQQBotSettings(context.Background(), domain.QQBotSettings{
		Enabled: true, AppID: "app-1", CallbackURL: "https://example.com/qqbot/callback",
	}, &secret); err != nil {
		t.Fatalf("put settings: %v", err)
	}
	fake := &fakeQQ{}
	srv := httptest.NewServer(fake.handler(t))
	t.Cleanup(srv.Close)
	svc := NewService(store, bizclock.New(time.UTC), slog.New(slog.NewTextHandler(io.Discard, nil)), Options{
		APIBase: srv.URL, HTTPClient: srv.Client(),
	})
	return svc, store, fake, srv
}

func TestServiceVerifyAndTokenCache(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	result, err := svc.Verify(ctx)
	if err != nil || !result.OK || result.ExpiresIn != 7200 {
		t.Fatalf("verify = %+v, err=%v", result, err)
	}
	if fake.tokenCalls != 1 {
		t.Fatalf("token calls = %d", fake.tokenCalls)
	}
	target, err := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Send(ctx, target.ID, "first"); err != nil {
		t.Fatalf("send first: %v", err)
	}
	if _, err := svc.Send(ctx, target.ID, "second"); err != nil {
		t.Fatalf("send second: %v", err)
	}
	if fake.tokenCalls != 1 {
		t.Fatalf("token cache should reuse token, calls = %d", fake.tokenCalls)
	}
	if fake.sendCalls != 2 || fake.lastAuth != "QQBot tok-1" {
		t.Fatalf("send calls=%d auth=%s", fake.sendCalls, fake.lastAuth)
	}
}

func TestServiceVerifyErrorsAndMissingConfig(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	fake.invalidToken = true
	if _, err := svc.Verify(ctx); err == nil {
		t.Fatal("invalid credentials must fail")
	} else {
		svcErr, ok := err.(*Error)
		if !ok || svcErr.Code != domain.CodeQQBotCredentialsInvalid || svcErr.Status != http.StatusBadRequest {
			t.Fatalf("invalid credentials error = %#v", err)
		}
	}
	// 清空凭证后：校验和发送都要求配置；已停用但凭证存在时校验仍允许（由另一用例覆盖）。
	empty := ""
	if _, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{Enabled: false, AppID: "", CallbackURL: ""}, &empty); err != nil {
		t.Fatalf("clear settings: %v", err)
	}
	if _, err := svc.Verify(ctx); err == nil {
		t.Fatal("missing credentials must fail")
	}
}

func TestServiceVerifyWorksWhileDisabled(t *testing.T) {
	svc, store, _, _ := newServiceTestEnv(t)
	ctx := context.Background()
	if _, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{Enabled: false, AppID: "app-1", CallbackURL: ""}, nil); err != nil {
		t.Fatalf("disable settings: %v", err)
	}
	result, err := svc.Verify(ctx)
	if err != nil || !result.OK {
		t.Fatalf("verify while disabled = %+v, err=%v", result, err)
	}
}

func TestServiceTokenRefreshesWithin60Seconds(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, err := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	// 缓存只剩 30 秒：必须在剩余 60 秒内重新获取，不能继续使用旧 token。
	svc.cache = tokenCache{
		appID:      "app-1",
		secretHash: secure.Hash("app-1\x00secret-1"),
		token:      "old-token",
		expiresAt:  svc.now().Add(30 * time.Second),
	}
	if _, err := svc.Send(ctx, target.ID, "hello"); err != nil {
		t.Fatalf("send: %v", err)
	}
	if fake.tokenCalls != 1 || fake.lastAuth != "QQBot tok-1" {
		t.Fatalf("token refresh calls=%d auth=%s", fake.tokenCalls, fake.lastAuth)
	}
}

func TestServiceSendSuccessAndRecords(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, err := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Name: "Alice", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	delivery, err := svc.Send(ctx, target.ID, "  # 标题\n**hello**  ")
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if delivery.Status != domain.QQBotDeliverySent || delivery.MessageID != "msg-1" || delivery.Content != "# 标题\n**hello**" || delivery.SentAt == "" {
		t.Fatalf("delivery = %+v", delivery)
	}
	var payload struct {
		MsgType  int `json:"msg_type"`
		Markdown struct {
			Content string `json:"content"`
		} `json:"markdown"`
	}
	if err := json.Unmarshal([]byte(fake.lastBody), &payload); err != nil || payload.MsgType != 2 || payload.Markdown.Content != "# 标题\n**hello**" {
		t.Fatalf("QQ payload must use msg_type=2 and markdown.content, got %s err=%v", fake.lastBody, err)
	}
	list, err := store.ListQQBotDeliveries(ctx, 10)
	if err != nil || len(list) != 1 || list[0].Status != domain.QQBotDeliverySent {
		t.Fatalf("deliveries = %+v, err=%v", list, err)
	}
}

func TestServiceSendFailureAndUnknown(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, err := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	fake.sendStatus = []int{http.StatusBadRequest, http.StatusInternalServerError}
	fake.sendBodies = []string{`{"code":40054013,"message":"rejected"}`, `{"code":50055002,"message":"send error"}`}
	first, err := svc.Send(ctx, target.ID, "one")
	if err != nil {
		t.Fatalf("send first: %v", err)
	}
	if first.Status != domain.QQBotDeliveryFailed || first.ErrorCode != domain.CodeQQBotSendFailed || first.UpstreamCode != "40054013" {
		t.Fatalf("failed delivery = %+v", first)
	}
	second, err := svc.Send(ctx, target.ID, "two")
	if err != nil {
		t.Fatalf("send second: %v", err)
	}
	if second.Status != domain.QQBotDeliveryUnknown || second.ErrorCode != domain.CodeQQBotSendUnknown || second.UpstreamCode != "50055002" {
		t.Fatalf("unknown delivery = %+v", second)
	}
	// 目标停用/不存在/空内容：返回稳定错误，不写发送记录。
	disabled, _ := store.UpdateQQBotTarget(ctx, target.ID, "", false)
	if _, err := svc.Send(ctx, disabled.ID, "x"); err == nil {
		t.Fatal("disabled target must fail")
	} else if svcErr, ok := err.(*Error); !ok || svcErr.Code != domain.CodeQQBotTargetDisabled {
		t.Fatalf("disabled target error = %#v", err)
	}
	if _, err := svc.Send(ctx, 999999, "x"); err == nil {
		t.Fatal("missing target must fail")
	} else if svcErr, ok := err.(*Error); !ok || svcErr.Code != domain.CodeQQBotTargetNotFound {
		t.Fatalf("missing target error = %#v", err)
	}
	if _, err := svc.Send(ctx, target.ID, "   "); err == nil {
		t.Fatal("empty content must fail")
	} else if svcErr, ok := err.(*Error); !ok || svcErr.Code != domain.CodeInvalidQQBotMessage {
		t.Fatalf("empty content error = %#v", err)
	}
}

func TestServiceSendRetriesUnauthorizedOnce(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, _ := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	fake.sendStatus = []int{http.StatusUnauthorized, http.StatusOK}
	fake.sendBodies = []string{`{"code":11253,"message":"unauthorized"}`, `{"id":"msg-retry"}`}
	delivery, err := svc.Send(ctx, target.ID, "hello")
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if delivery.Status != domain.QQBotDeliverySent || delivery.MessageID != "msg-retry" {
		t.Fatalf("delivery = %+v", delivery)
	}
	if fake.sendCalls != 2 || fake.tokenCalls != 2 {
		t.Fatalf("sendCalls=%d tokenCalls=%d", fake.sendCalls, fake.tokenCalls)
	}
}

func TestServiceSendUnauthorizedAfterRetryBecomesCredentialFailure(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, _ := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	fake.sendStatus = []int{http.StatusUnauthorized, http.StatusUnauthorized}
	fake.sendBodies = []string{`{"code":11253,"message":"unauthorized"}`, `{"code":11253,"message":"unauthorized"}`}
	delivery, err := svc.Send(ctx, target.ID, "hello")
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if delivery.Status != domain.QQBotDeliveryFailed || delivery.ErrorCode != domain.CodeQQBotCredentialsInvalid || delivery.UpstreamCode != "11253" {
		t.Fatalf("delivery = %+v", delivery)
	}
	if fake.sendCalls != 2 || fake.tokenCalls != 2 {
		t.Fatalf("sendCalls=%d tokenCalls=%d", fake.sendCalls, fake.tokenCalls)
	}
}

func TestServiceSendTokenFailureRecordsFailedDelivery(t *testing.T) {
	svc, store, fake, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, _ := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	fake.failToken = true
	delivery, err := svc.Send(ctx, target.ID, "hello")
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if delivery.Status != domain.QQBotDeliveryFailed || delivery.ErrorCode != domain.CodeQQBotUpstreamUnavailable {
		t.Fatalf("delivery = %+v", delivery)
	}
	if fake.sendCalls != 0 {
		t.Fatalf("send calls = %d, want 0", fake.sendCalls)
	}
}

func TestServiceSendTimeoutRecordsUnknown(t *testing.T) {
	svc, store, fake, srv := newServiceTestEnv(t)
	ctx := context.Background()
	target, _ := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	fake.sendDelay = 200 * time.Millisecond
	// 替换为短超时客户端；token 与发送共用同一客户端。先预热 token 缓存，避免把本机高负载下
	// 第一次换 token 的延迟误判成发送超时（发送才是该用例要覆盖的路径）。
	svc.client = NewClient(ClientOptions{BaseURL: srv.URL, HTTPClient: &http.Client{Timeout: 30 * time.Millisecond}})
	svc.cache = tokenCache{appID: "app-1", secretHash: secure.Hash("app-1\x00secret-1"), token: "tok", expiresAt: svc.now().Add(time.Hour)}
	delivery, err := svc.Send(ctx, target.ID, "hello")
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if delivery.Status != domain.QQBotDeliveryUnknown || delivery.ErrorCode != domain.CodeQQBotSendUnknown {
		t.Fatalf("delivery = %+v", delivery)
	}
}

func signEvent(t *testing.T, secret string, body []byte, timestamp string) http.Header {
	t.Helper()
	_, private, err := deriveKey(secret)
	if err != nil {
		t.Fatalf("deriveKey: %v", err)
	}
	headers := http.Header{}
	headers.Set("X-Signature-Timestamp", timestamp)
	headers.Set("X-Signature-Ed25519", hex.EncodeToString(ed25519.Sign(private, append([]byte(timestamp), body...))))
	return headers
}

func TestServiceCallbackValidationAndEvent(t *testing.T) {
	svc, store, _, _ := newServiceTestEnv(t)
	ctx := context.Background()
	validationBody := []byte(`{"d":{"plain_token":"Arq0D5A61EgUu4OxUvOp","event_ts":"1725442341"},"op":13}`)
	status, payload, err := svc.HandleCallback(ctx, http.Header{}, validationBody)
	if err != nil || status != http.StatusOK {
		t.Fatalf("validation status=%d err=%v", status, err)
	}
	validation, ok := payload.(ValidationResponse)
	if !ok || validation.PlainToken != "Arq0D5A61EgUu4OxUvOp" || validation.Signature == "" {
		t.Fatalf("validation payload = %#v", payload)
	}
	body := []byte(`{"id":"evt-1","op":0,"t":"C2C_MESSAGE_CREATE","d":{"id":"msg-1","author":{"user_openid":"user-1","username":"Alice"},"content":"hello","timestamp":"2026-07-21T10:00:00+08:00"}}`)
	headers := signEvent(t, "secret-1", body, "1725442341")
	status, payload, err = svc.HandleCallback(ctx, headers, body)
	if err != nil || status != http.StatusOK {
		t.Fatalf("event status=%d err=%v", status, err)
	}
	if ack, ok := payload.(CallbackAck); !ok || ack.Op != 12 || ack.D != 0 {
		t.Fatalf("ack = %#v", payload)
	}
	events, _ := store.ListQQBotEvents(ctx, 10)
	if len(events) != 1 || events[0].Content != "hello" {
		t.Fatalf("events = %+v", events)
	}
	targets, _ := store.ListQQBotTargets(ctx)
	if len(targets) != 1 || targets[0].OpenID != "user-1" || targets[0].Name != "Alice" {
		t.Fatalf("auto targets = %+v", targets)
	}
	// 重复事件仍 ACK，但不新增。
	if _, _, err := svc.HandleCallback(ctx, headers, body); err != nil {
		t.Fatalf("duplicate callback: %v", err)
	}
	events, _ = store.ListQQBotEvents(ctx, 10)
	if len(events) != 1 {
		t.Fatalf("duplicate inserted: %+v", events)
	}
	// 非法签名 401。
	badHeaders := http.Header{}
	badHeaders.Set("X-Signature-Timestamp", "1725442341")
	badHeaders.Set("X-Signature-Ed25519", "00")
	if _, _, err := svc.HandleCallback(ctx, badHeaders, body); err == nil {
		t.Fatal("bad signature must fail")
	} else if svcErr, ok := err.(*Error); !ok || svcErr.Code != domain.CodeQQBotCallbackVerificationFail || svcErr.Status != http.StatusUnauthorized {
		t.Fatalf("bad signature error = %#v", err)
	}
	// 未知事件也可验签落库，但不自动登记目标。
	unknownBody := []byte(`{"id":"evt-2","op":0,"t":"SOME_EVENT","d":{}}`)
	if _, _, err := svc.HandleCallback(ctx, signEvent(t, "secret-1", unknownBody, "1725442341"), unknownBody); err != nil {
		t.Fatalf("unknown event: %v", err)
	}
}

func TestServiceCallbackDisabledAndBadAppID(t *testing.T) {
	svc, store, _, _ := newServiceTestEnv(t)
	ctx := context.Background()
	if _, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{Enabled: false, AppID: "app-1"}, nil); err != nil {
		t.Fatalf("disable: %v", err)
	}
	body := []byte(`{"d":{"plain_token":"x","event_ts":"1"},"op":13}`)
	if _, _, err := svc.HandleCallback(ctx, http.Header{}, body); err == nil {
		t.Fatal("disabled callback must fail")
	} else if svcErr, ok := err.(*Error); !ok || svcErr.Status != http.StatusServiceUnavailable {
		t.Fatalf("disabled callback error = %#v", err)
	}
	if _, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{Enabled: true, AppID: "app-1"}, nil); err != nil {
		t.Fatalf("enable: %v", err)
	}
	headers := http.Header{"X-Bot-Appid": []string{"other-app"}}
	if _, _, err := svc.HandleCallback(ctx, headers, body); err == nil {
		t.Fatal("wrong appid must fail")
	}
}

func TestServiceOverview(t *testing.T) {
	svc, store, _, _ := newServiceTestEnv(t)
	ctx := context.Background()
	target, _ := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true})
	_, _ = svc.Send(ctx, target.ID, "hello")
	overview, err := svc.Overview(ctx, true)
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if !overview.Configured || !overview.Enabled || !overview.HasAppSecret || !overview.CallbackListenerEnabled || overview.CallbackPath != CallbackPath {
		t.Fatalf("overview flags = %+v", overview)
	}
	if overview.TargetCount != 1 || overview.DeliveryCount != 1 || overview.FailedDeliveryCount != 0 {
		t.Fatalf("overview counts = %+v", overview)
	}
	raw, _ := json.Marshal(overview)
	if strings.Contains(string(raw), "secret-1") || strings.Contains(string(raw), "tok-1") {
		t.Fatalf("overview leaked secret/token: %s", raw)
	}
}

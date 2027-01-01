package qqbot

import (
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
	"modelharbor/internal/persistence"
	"modelharbor/internal/secure"
)

type fakeLLM struct {
	mu       sync.Mutex
	models   []string
	reply    string
	status   int
	calls    int
	lastAuth string
	lastBody string
	baseURL  string
}

func (f *fakeLLM) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch r.URL.Path {
		case "/v1/models":
			f.lastAuth = r.Header.Get("Authorization")
			data := make([]map[string]string, 0, len(f.models))
			for _, name := range f.models {
				data = append(data, map[string]string{"id": name})
			}
			raw, _ := json.Marshal(map[string]any{"data": data})
			_, _ = w.Write(raw)
		case "/v1/chat/completions":
			f.calls++
			f.lastAuth = r.Header.Get("Authorization")
			raw, _ := io.ReadAll(r.Body)
			f.lastBody = string(raw)
			if f.status != 0 {
				w.WriteHeader(f.status)
				_, _ = io.WriteString(w, `{"error":"upstream failed"}`)
				return
			}
			raw, _ = json.Marshal(map[string]any{
				"choices": []map[string]any{{"message": map[string]any{"content": f.reply}}},
			})
			_, _ = w.Write(raw)
		default:
			http.NotFound(w, r)
		}
	})
}

func newAIEnv(t *testing.T) (*Service, *persistence.Store, *fakeQQ, *fakeLLM, *secure.Vault) {
	t.Helper()
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "ai.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatalf("open vault: %v", err)
	}
	store.SetVault(vault)
	fakeQQ := &fakeQQ{}
	qqSrv := httptest.NewServer(fakeQQ.handler(t))
	t.Cleanup(qqSrv.Close)
	fakeLLM := &fakeLLM{models: []string{"m1", "m2"}, reply: "hello from model"}
	llmSrv := httptest.NewServer(fakeLLM.handler())
	t.Cleanup(llmSrv.Close)
	fakeLLM.baseURL = llmSrv.URL
	svc := NewService(store, bizclock.New(time.UTC), slog.New(slog.NewTextHandler(io.Discard, nil)), Options{
		APIBase: qqSrv.URL, HTTPClient: qqSrv.Client(), Vault: vault, LLMHTTPClient: llmSrv.Client(),
	})
	appSecret := "secret-1"
	customKey := "sk-custom"
	if _, err := store.PutQQBotSettingsWithLLM(context.Background(), domain.QQBotSettings{
		Enabled: true, AppID: "app-1",
		LLMEnabled: true, LLMBaseURL: llmSrv.URL + "/v1", LLMKeySource: domain.QQBotLLMKeySourceCustom,
		LLMDefaultModel: "m1", LLMHistoryTurns: 2,
	}, &appSecret, &customKey); err != nil {
		t.Fatalf("put settings: %v", err)
	}
	return svc, store, fakeQQ, fakeLLM, vault
}

func c2cEvent(id, content string) (domain.QQBotEvent, *domain.QQBotTargetCandidate) {
	return domain.QQBotEvent{
		EventID: id, EventType: "C2C_MESSAGE_CREATE", MessageID: "in-" + id, UserOpenID: "user-1",
		Content: content, OccurredAt: "2027-01-01T00:00:00Z", ReceivedAt: "2027-01-01T00:00:01Z",
	}, &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: "user-1", Name: "Alice"}
}

func TestAIReplyPassiveMultiTurnAndHistory(t *testing.T) {
	svc, store, fakeQQ, fakeLLM, _ := newAIEnv(t)
	ctx := context.Background()
	event, target := c2cEvent("evt-1", "first question")
	inserted, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true)
	if err != nil || !inserted {
		t.Fatalf("record inserted=%v err=%v", inserted, err)
	}
	processed, err := svc.ProcessNextAIReply(ctx)
	if err != nil || !processed {
		t.Fatalf("processed=%v err=%v", processed, err)
	}
	var sentBody map[string]any
	if err := json.Unmarshal([]byte(fakeQQ.lastBody), &sentBody); err != nil {
		t.Fatalf("sent body: %v", err)
	}
	markdown, _ := sentBody["markdown"].(map[string]any)
	if sentBody["msg_type"] != float64(2) || markdown["content"] != "hello from model" ||
		sentBody["msg_id"] != "in-evt-1" || sentBody["msg_seq"] != float64(1) {
		t.Fatalf("passive body = %#v", sentBody)
	}
	if fakeLLM.lastAuth != "Bearer sk-custom" {
		t.Fatalf("llm auth = %q", fakeLLM.lastAuth)
	}
	job, err := store.GetQQBotAIReplyByEventID(ctx, "evt-1")
	if err != nil || job.Status != domain.QQBotAIReplySent || job.FallbackUsed {
		t.Fatalf("job = %+v err=%v", job, err)
	}
	history, err := store.ListQQBotAIMessages(ctx, domain.QQBotTargetC2C, "user-1", 10)
	if err != nil || len(history) != 2 || history[0].Role != "user" || history[1].Role != "assistant" {
		t.Fatalf("history = %+v err=%v", history, err)
	}
	// 第二轮请求必须携带上一轮历史，但仍只带当前用户消息一次。
	event2, target2 := c2cEvent("evt-2", "second question")
	if _, err := store.RecordQQBotEventWithAIReply(ctx, event2, target2, true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ProcessNextAIReply(ctx); err != nil {
		t.Fatal(err)
	}
	var chat map[string]any
	if err := json.Unmarshal([]byte(fakeLLM.lastBody), &chat); err != nil {
		t.Fatalf("chat body: %v", err)
	}
	messages, _ := chat["messages"].([]any)
	if len(messages) != 4 {
		t.Fatalf("messages = %#v, want system + 2 history + current", messages)
	}
	if messages[3].(map[string]any)["content"] != "second question" {
		t.Fatalf("last message = %#v", messages[3])
	}
}

func TestAIReplyFallbackOnLLMFailure(t *testing.T) {
	svc, store, fakeQQ, fakeLLM, _ := newAIEnv(t)
	ctx := context.Background()
	fakeLLM.mu.Lock()
	fakeLLM.status = http.StatusInternalServerError
	fakeLLM.mu.Unlock()
	event, target := c2cEvent("evt-fallback", "question")
	if _, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ProcessNextAIReply(ctx); err != nil {
		t.Fatal(err)
	}
	var sentBody map[string]any
	if err := json.Unmarshal([]byte(fakeQQ.lastBody), &sentBody); err != nil {
		t.Fatal(err)
	}
	markdown, _ := sentBody["markdown"].(map[string]any)
	if sentBody["msg_type"] != float64(2) || markdown["content"] != domain.QQBotLLMFallbackMessage {
		t.Fatalf("fallback Markdown body = %#v", sentBody)
	}
	job, err := store.GetQQBotAIReplyByEventID(ctx, "evt-fallback")
	if err != nil || job.Status != domain.QQBotAIReplySent || !job.FallbackUsed || job.ErrorCode != domain.CodeQQBotLLMUpstreamUnavailable {
		t.Fatalf("job = %+v err=%v", job, err)
	}
	history, _ := store.ListQQBotAIMessages(ctx, domain.QQBotTargetC2C, "user-1", 10)
	if len(history) != 0 {
		t.Fatalf("fallback must not pollute history: %+v", history)
	}
}

func TestAIReplyUnknownSendIsNotReplayed(t *testing.T) {
	svc, store, fakeQQ, _, _ := newAIEnv(t)
	ctx := context.Background()
	fakeQQ.mu.Lock()
	fakeQQ.sendStatus = []int{http.StatusInternalServerError}
	fakeQQ.mu.Unlock()
	event, target := c2cEvent("evt-unknown", "question")
	if _, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ProcessNextAIReply(ctx); err != nil {
		t.Fatal(err)
	}
	job, err := store.GetQQBotAIReplyByEventID(ctx, "evt-unknown")
	if err != nil || job.Status != domain.QQBotAIReplyUnknown {
		t.Fatalf("job = %+v err=%v", job, err)
	}
	fakeQQ.mu.Lock()
	calls := fakeQQ.sendCalls
	fakeQQ.mu.Unlock()
	if calls != 1 {
		t.Fatalf("send calls = %d, want 1", calls)
	}
	processed, err := svc.ProcessNextAIReply(ctx)
	if err != nil || processed {
		t.Fatalf("unknown job must not be replayed: processed=%v err=%v", processed, err)
	}
}

func TestAIReplyGroupAtUsesGroupTarget(t *testing.T) {
	svc, store, fakeQQ, _, _ := newAIEnv(t)
	ctx := context.Background()
	event := domain.QQBotEvent{
		EventID: "evt-group", EventType: "GROUP_AT_MESSAGE_CREATE", MessageID: "in-group",
		GroupOpenID: "group-1", Content: "hello group", OccurredAt: "2027-01-01T00:00:00Z", ReceivedAt: "2027-01-01T00:00:01Z",
	}
	target := &domain.QQBotTargetCandidate{Type: domain.QQBotTargetGroup, OpenID: "group-1"}
	if _, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true); err != nil {
		t.Fatal(err)
	}
	if processed, err := svc.ProcessNextAIReply(ctx); err != nil || !processed {
		t.Fatalf("processed=%v err=%v", processed, err)
	}
	job, err := store.GetQQBotAIReplyByEventID(ctx, "evt-group")
	if err != nil || job.TargetType != domain.QQBotTargetGroup || job.OpenID != "group-1" || job.Status != domain.QQBotAIReplySent {
		t.Fatalf("job = %+v err=%v", job, err)
	}
	var sent map[string]any
	if err := json.Unmarshal([]byte(fakeQQ.lastBody), &sent); err != nil {
		t.Fatal(err)
	}
	if sent["msg_id"] != "in-group" || sent["msg_seq"] != float64(1) {
		t.Fatalf("group passive body = %#v", sent)
	}
}

func TestAIReplyDisabledAfterEnqueueDoesNotSend(t *testing.T) {
	svc, store, fakeQQ, _, _ := newAIEnv(t)
	ctx := context.Background()
	event, target := c2cEvent("evt-disabled", "question")
	if _, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true); err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutQQBotSettingsWithLLM(ctx, domain.QQBotSettings{
		Enabled: true, AppID: "app-1", LLMEnabled: false, LLMBaseURL: "https://example.com/v1",
		LLMKeySource: domain.QQBotLLMKeySourceCustom, LLMDefaultModel: "m1", LLMHistoryTurns: 2,
	}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if processed, err := svc.ProcessNextAIReply(ctx); err != nil || !processed {
		t.Fatalf("processed=%v err=%v", processed, err)
	}
	job, err := store.GetQQBotAIReplyByEventID(ctx, "evt-disabled")
	if err != nil || job.Status != domain.QQBotAIReplyFailed || job.ErrorCode != domain.CodeQQBotLLMDisabled {
		t.Fatalf("job = %+v err=%v", job, err)
	}
	fakeQQ.mu.Lock()
	defer fakeQQ.mu.Unlock()
	if fakeQQ.sendCalls != 0 {
		t.Fatalf("disabled AI must not send fallback; sendCalls=%d", fakeQQ.sendCalls)
	}
}

func TestLLMModelsCanUseDownstreamKey(t *testing.T) {
	svc, store, _, fakeLLM, vault := newAIEnv(t)
	ctx := context.Background()
	cipher, err := vault.Encrypt("sk-downstream")
	if err != nil {
		t.Fatal(err)
	}
	key, err := store.CreateKey(ctx, domain.KeyPolicy{Name: "bot-key", Enabled: true, MaxRPM: 60, MaxInflight: 1}, secure.Hash("sk-downstream"), cipher)
	if err != nil {
		t.Fatal(err)
	}
	appSecret := "secret-1"
	if _, err := store.PutQQBotSettingsWithLLM(ctx, domain.QQBotSettings{
		Enabled: true, AppID: "app-1",
		LLMEnabled: true, LLMBaseURL: fakeLLM.baseURL, LLMKeySource: domain.QQBotLLMKeySourceDownstream,
		LLMDownstreamKeyID: key.ID, LLMDefaultModel: "m1", LLMHistoryTurns: 6,
	}, &appSecret, nil); err != nil {
		t.Fatal(err)
	}
	models, err := svc.ListLLMModels(ctx, domain.QQBotLLMModelsInput{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(models, ",") != "m1,m2" {
		t.Fatalf("models = %v", models)
	}
	if fakeLLM.lastAuth != "Bearer sk-downstream" {
		t.Fatalf("llm auth = %q", fakeLLM.lastAuth)
	}
}

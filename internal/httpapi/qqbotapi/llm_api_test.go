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

type fakeLLMAPI struct {
	mu       sync.Mutex
	models   []string
	status   int
	lastAuth string
}

func (f *fakeLLMAPI) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.lastAuth = r.Header.Get("Authorization")
		if f.status != 0 {
			w.WriteHeader(f.status)
			_, _ = io.WriteString(w, `{"error":"upstream"}`)
			return
		}
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		data := make([]map[string]string, 0, len(f.models))
		for _, name := range f.models {
			data = append(data, map[string]string{"id": name})
		}
		raw, _ := json.Marshal(map[string]any{"data": data})
		_, _ = w.Write(raw)
	})
}

type llmAPIEnv struct {
	store      *persistence.Store
	vault      *secure.Vault
	fake       *fakeLLMAPI
	base       string
	llmBaseURL string
}

func newLLMAPIEnv(t *testing.T) *llmAPIEnv {
	t.Helper()
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "qqbot.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	store.SetVault(vault)
	fakeQQ := &fakeQQ{}
	qqSrv := httptest.NewServer(fakeQQ.handler())
	t.Cleanup(qqSrv.Close)
	fakeLLM := &fakeLLMAPI{models: []string{"m2", "m1", "m1"}}
	llmSrv := httptest.NewServer(fakeLLM.handler())
	t.Cleanup(llmSrv.Close)
	svc := qqbot.NewService(store, bizclock.New(time.UTC), slog.New(slog.NewTextHandler(io.Discard, nil)), qqbot.Options{
		APIBase: qqSrv.URL, HTTPClient: qqSrv.Client(), Vault: vault, LLMHTTPClient: llmSrv.Client(),
	})
	mux := http.NewServeMux()
	qqbotapi.Mount(mux, qqbotapi.Deps{Store: store, Service: svc, ListenerEnabled: true})
	srv := httptest.NewServer(httpapi.AdminAuth(testAdminToken, mux))
	t.Cleanup(srv.Close)
	return &llmAPIEnv{store: store, vault: vault, fake: fakeLLM, base: srv.URL, llmBaseURL: llmSrv.URL + "/v1"}
}

func (e *llmAPIEnv) do(t *testing.T, method, path string, body any) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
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

func (e *llmAPIEnv) configureQQ(t *testing.T) {
	t.Helper()
	status, raw := e.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"enabled": true, "appId": "app-1", "appSecret": "secret-1",
	})
	if status != http.StatusOK {
		t.Fatalf("configure QQ status=%d body=%s", status, raw)
	}
}

func TestQQBotLLMSettingsAndModelDiscoveryAPI(t *testing.T) {
	env := newLLMAPIEnv(t)
	env.configureQQ(t)
	status, raw := env.do(t, http.MethodGet, "/api/v1/admin/qqbot/settings", nil)
	if status != http.StatusOK {
		t.Fatalf("get settings status=%d body=%s", status, raw)
	}
	var initial domain.QQBotSettings
	if err := json.Unmarshal(raw, &initial); err != nil {
		t.Fatal(err)
	}
	if initial.LLMEnabled || initial.LLMKeySource != domain.QQBotLLMKeySourceDownstream || initial.LLMHistoryTurns != domain.QQBotLLMHistoryDefault || initial.HasLLMApiKey {
		t.Fatalf("initial LLM settings = %+v", initial)
	}

	status, raw = env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"llmEnabled": true, "llmBaseUrl": env.llmBaseURL, "llmKeySource": "custom",
		"llmApiKey": "sk-custom-secret", "llmDefaultModel": "m1", "llmHistoryTurns": 4,
	})
	if status != http.StatusOK {
		t.Fatalf("put custom LLM settings status=%d body=%s", status, raw)
	}
	if strings.Contains(string(raw), "sk-custom-secret") || strings.Contains(string(raw), "llmApiKey") {
		t.Fatalf("settings response leaked custom key: %s", raw)
	}
	var saved domain.QQBotSettings
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if !saved.LLMEnabled || !saved.HasLLMApiKey || saved.LLMHistoryTurns != 4 || saved.LLMDefaultModel != "m1" {
		t.Fatalf("saved LLM settings = %+v", saved)
	}

	// 模型发现：省略草稿字段时使用已保存设置，结果去重排序。
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/llm/models", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("models status=%d body=%s", status, raw)
	}
	var models struct {
		Models []string `json:"models"`
		Total  int      `json:"total"`
	}
	if err := json.Unmarshal(raw, &models); err != nil || models.Total != 2 || strings.Join(models.Models, ",") != "m1,m2" {
		t.Fatalf("models = %+v err=%v", models, err)
	}
	env.fake.mu.Lock()
	auth := env.fake.lastAuth
	env.fake.mu.Unlock()
	if auth != "Bearer sk-custom-secret" {
		t.Fatalf("custom key auth = %q", auth)
	}

	// 下游 Key 作为 LLM Key：内部解密，响应不泄露。
	cipher, err := env.vault.Encrypt("sk-downstream")
	if err != nil {
		t.Fatal(err)
	}
	key, err := env.store.CreateKey(context.Background(), domain.KeyPolicy{Name: "bot-key", Enabled: true, MaxRPM: 60, MaxInflight: 1}, secure.Hash("sk-downstream"), cipher)
	if err != nil {
		t.Fatal(err)
	}
	status, raw = env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"llmKeySource": "downstream", "llmDownstreamKeyId": key.ID,
	})
	if status != http.StatusOK || strings.Contains(string(raw), "sk-downstream") {
		t.Fatalf("put downstream settings status=%d body=%s", status, raw)
	}
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/llm/models", map[string]any{})
	if status != http.StatusOK {
		t.Fatalf("models downstream status=%d body=%s", status, raw)
	}
	env.fake.mu.Lock()
	auth = env.fake.lastAuth
	env.fake.mu.Unlock()
	if auth != "Bearer sk-downstream" {
		t.Fatalf("downstream key auth = %q", auth)
	}
	// 草稿可以覆盖 Base URL/Key 来源；不写库。
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/llm/models", map[string]any{
		"baseUrl": "http://127.0.0.1:1", "keySource": "custom", "apiKey": "sk-draft",
	})
	if status != http.StatusBadGateway || !strings.Contains(string(raw), domain.CodeQQBotLLMUpstreamUnavailable) {
		t.Fatalf("draft upstream failure status=%d body=%s", status, raw)
	}
}

func TestQQBotLLMSettingsValidationAndModelErrors(t *testing.T) {
	env := newLLMAPIEnv(t)
	env.configureQQ(t)
	for _, tc := range []struct {
		name string
		body map[string]any
		code string
	}{
		{"enabled without base url", map[string]any{"llmEnabled": true, "llmKeySource": "custom", "llmApiKey": "sk-x", "llmDefaultModel": "m1", "llmHistoryTurns": 6}, domain.CodeInvalidQQBotLLMSettings},
		{"enabled without model", map[string]any{"llmEnabled": true, "llmBaseUrl": "https://example.com/v1", "llmKeySource": "custom", "llmApiKey": "sk-x", "llmHistoryTurns": 6}, domain.CodeInvalidQQBotLLMSettings},
		{"enabled without custom key", map[string]any{"llmEnabled": true, "llmBaseUrl": "https://example.com/v1", "llmKeySource": "custom", "llmDefaultModel": "m1", "llmHistoryTurns": 6}, domain.CodeQQBotLLMNotConfigured},
		{"enabled with missing downstream key", map[string]any{"llmEnabled": true, "llmBaseUrl": env.llmBaseURL, "llmKeySource": "downstream", "llmDownstreamKeyId": 999, "llmDefaultModel": "m1", "llmHistoryTurns": 6}, domain.CodeInvalidQQBotLLMSettings},
		{"invalid base url", map[string]any{"llmEnabled": true, "llmBaseUrl": "ftp://example.com", "llmKeySource": "custom", "llmApiKey": "sk-x", "llmDefaultModel": "m1", "llmHistoryTurns": 6}, domain.CodeInvalidQQBotLLMSettings},
		{"invalid history", map[string]any{"llmHistoryTurns": 0}, domain.CodeInvalidQQBotLLMSettings},
		{"invalid key source", map[string]any{"llmKeySource": "other"}, domain.CodeInvalidQQBotLLMSettings},
	} {
		status, raw := env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", tc.body)
		if status == http.StatusOK || !strings.Contains(string(raw), tc.code) {
			t.Fatalf("%s: status=%d body=%s want code %s", tc.name, status, raw, tc.code)
		}
	}
	// 模型发现：缺少 Base URL 400；上游 401/500 分别映射。
	status, raw := env.do(t, http.MethodPost, "/api/v1/admin/qqbot/llm/models", map[string]any{})
	if status != http.StatusBadRequest || !strings.Contains(string(raw), domain.CodeInvalidQQBotLLMSettings) {
		t.Fatalf("models without config status=%d body=%s", status, raw)
	}
	status, raw = env.do(t, http.MethodPut, "/api/v1/admin/qqbot/settings", map[string]any{
		"llmEnabled": true, "llmBaseUrl": env.llmBaseURL, "llmKeySource": "custom",
		"llmApiKey": "sk-x", "llmDefaultModel": "m1", "llmHistoryTurns": 6,
	})
	if status != http.StatusOK {
		t.Fatalf("configure LLM status=%d body=%s", status, raw)
	}
	env.fake.mu.Lock()
	env.fake.status = http.StatusUnauthorized
	env.fake.mu.Unlock()
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/llm/models", map[string]any{})
	if status != http.StatusBadRequest || !strings.Contains(string(raw), domain.CodeQQBotLLMCredentialsInvalid) {
		t.Fatalf("models 401 status=%d body=%s", status, raw)
	}
	env.fake.mu.Lock()
	env.fake.status = http.StatusInternalServerError
	env.fake.mu.Unlock()
	status, raw = env.do(t, http.MethodPost, "/api/v1/admin/qqbot/llm/models", map[string]any{})
	if status != http.StatusBadGateway || !strings.Contains(string(raw), domain.CodeQQBotLLMUpstreamUnavailable) {
		t.Fatalf("models 500 status=%d body=%s", status, raw)
	}
}

package qqbot

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

func TestNormalizeLLMBaseURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"https://metapi.trovebox.online", "https://metapi.trovebox.online/v1", true},
		{"https://metapi.trovebox.online/", "https://metapi.trovebox.online/v1", true},
		{"https://metapi.trovebox.online/v1", "https://metapi.trovebox.online/v1", true},
		{"https://metapi.trovebox.online/v1/", "https://metapi.trovebox.online/v1", true},
		{"http://127.0.0.1:18080/api/v1/", "http://127.0.0.1:18080/api/v1", true},
		{"ftp://example.com", "", false},
		{"https://user:pass@example.com", "", false},
		{"https://example.com?x=1", "", false},
		{"https://example.com#frag", "", false},
		{"", "", false},
		{"https://example.com/\n", "", false},
	}
	for _, tc := range cases {
		got, err := normalizeLLMBaseURL(tc.in)
		if (err == nil) != tc.ok || (tc.ok && got != tc.want) {
			t.Fatalf("normalize(%q) = %q, err=%v; want %q ok=%v", tc.in, got, err, tc.want, tc.ok)
		}
	}
}

func TestLLMListModelsSortsAndDeduplicates(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		_, _ = io.WriteString(w, `{"data":[{"id":"b"},{"id":"a"},{"id":"a"},{"id":" "}]}`)
	}))
	defer srv.Close()
	models, err := NewLLMClient(srv.URL+"/v1", "test-key", srv.Client()).ListModels(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if gotAuth != "Bearer test-key" {
		t.Fatalf("authorization = %q", gotAuth)
	}
	if strings.Join(models, ",") != "a,b" {
		t.Fatalf("models = %v", models)
	}
}

func TestLLMChatParsesStringAndContentParts(t *testing.T) {
	for _, content := range []string{`"hello"`, `[{"type":"text","text":"hel"},{"type":"text","text":"lo"}]`} {
		var got map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/chat/completions" {
				http.NotFound(w, r)
				return
			}
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &got)
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":`+content+`}}]}`)
		}))
		reply, err := NewLLMClient(srv.URL+"/v1", "k", srv.Client()).Chat(context.Background(), "m1", []LLMMessage{{Role: "user", Content: "hi"}})
		srv.Close()
		if err != nil || reply != "hello" {
			t.Fatalf("content %s: reply=%q err=%v", content, reply, err)
		}
		if got["model"] != "m1" || got["stream"] != false {
			t.Fatalf("request body = %#v", got)
		}
	}
}

func TestLLMErrorsAreStable(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		kind   LLMErrorKind
	}{
		{http.StatusUnauthorized, `{}`, LLMKindCredentialsInvalid},
		{http.StatusForbidden, `{}`, LLMKindCredentialsInvalid},
		{http.StatusBadGateway, `{}`, LLMKindUnavailable},
		{http.StatusOK, `not-json`, LLMKindInvalidResponse},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.body)
		}))
		_, err := NewLLMClient(srv.URL+"/v1", "k", srv.Client()).ListModels(context.Background())
		srv.Close()
		var llmErr *LLMError
		if !errors.As(err, &llmErr) || llmErr.Kind != tc.kind {
			t.Fatalf("status=%d body=%q err=%#v want kind=%s", tc.status, tc.body, err, tc.kind)
		}
	}
}

func TestBuildLLMMessagesKeepsLatestHistoryAndCurrentUser(t *testing.T) {
	history := []domain.QQBotAIMessage{
		{Role: "user", Content: strings.Repeat("old", 3000)},
		{Role: "assistant", Content: "older answer"},
		{Role: "user", Content: "recent question"},
		{Role: "assistant", Content: "recent answer"},
	}
	messages := buildLLMMessages(history, "now")
	if len(messages) < 3 || messages[0].Role != "system" {
		t.Fatalf("messages = %#v", messages)
	}
	if messages[len(messages)-1].Content != "now" {
		t.Fatalf("current user message must be last: %#v", messages)
	}
	foundRecent := false
	for _, m := range messages {
		if m.Content == "recent answer" {
			foundRecent = true
		}
	}
	if !foundRecent {
		t.Fatalf("recent history missing: %#v", messages)
	}
}

func TestTruncateQQReply(t *testing.T) {
	got := truncateQQReply(strings.Repeat("字", 2001), 2000)
	if len([]rune(got)) != 2000 || !strings.HasSuffix(got, "…") {
		t.Fatalf("truncated runes=%d suffix=%q", len([]rune(got)), got[len(got)-3:])
	}
	if got := truncateQQReply("  hi  ", 2000); got != "hi" {
		t.Fatalf("trim = %q", got)
	}
}

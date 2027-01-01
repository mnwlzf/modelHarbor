package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

func TestQQBotPassiveAIReplyEndToEnd(t *testing.T) {
	application, base, callbackBase, fakeQQ := newQQBotE2E(t)
	llmCalls := 0
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			llmCalls++
			var body struct {
				Model    string `json:"model"`
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Model != "m1" || len(body.Messages) != 2 || body.Messages[1].Content != "hello from QQ" {
				t.Errorf("LLM request body = %+v", body)
			}
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"你好，我是 AI"}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer llm.Close()
	admin := func(method, path string, body any) (int, []byte) {
		var reader io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			reader = bytes.NewReader(raw)
		}
		req, _ := http.NewRequest(method, base+path, reader)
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
		"enabled": true, "appId": "app-ai", "appSecret": "secret-ai",
		"llmEnabled": true, "llmBaseUrl": llm.URL + "/v1", "llmKeySource": "custom",
		"llmApiKey": "sk-ai", "llmDefaultModel": "m1", "llmHistoryTurns": 3,
	})
	if status != http.StatusOK || strings.Contains(string(raw), "sk-ai") {
		t.Fatalf("settings status=%d body=%s", status, raw)
	}
	eventBody := []byte(`{"id":"evt-ai","op":0,"t":"C2C_MESSAGE_CREATE","d":{"id":"msg-ai-in","author":{"user_openid":"user-1","username":"Alice"},"content":"hello from QQ","timestamp":"2027-01-01T00:00:00Z"}}`)
	ts, sig := signQQEvent(t, "secret-ai", eventBody, "1725442341")
	req, _ := http.NewRequest(http.MethodPost, callbackBase+"/qqbot/callback", bytes.NewReader(eventBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Signature-Timestamp", ts)
	req.Header.Set("X-Signature-Ed25519", sig)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), `"op":12`) {
		t.Fatalf("callback status=%d body=%s", resp.StatusCode, raw)
	}
	if llmCalls != 0 {
		t.Fatalf("callback must ACK without calling LLM synchronously; calls=%d", llmCalls)
	}
	processed, err := application.QQBot.ProcessNextAIReply(context.Background())
	if err != nil || !processed {
		t.Fatalf("process AI reply processed=%v err=%v", processed, err)
	}
	var sent map[string]any
	if err := json.Unmarshal([]byte(fakeQQ.sendBody), &sent); err != nil {
		t.Fatalf("sent body: %v", err)
	}
	markdown, _ := sent["markdown"].(map[string]any)
	if sent["msg_type"] != float64(2) || markdown["content"] != "你好，我是 AI" ||
		sent["msg_id"] != "msg-ai-in" || sent["msg_seq"] != float64(1) {
		t.Fatalf("passive body = %#v", sent)
	}
	job, err := application.Store.GetQQBotAIReplyByEventID(context.Background(), "evt-ai")
	if err != nil || job.Status != domain.QQBotAIReplySent || job.FallbackUsed {
		t.Fatalf("job = %+v err=%v", job, err)
	}
}

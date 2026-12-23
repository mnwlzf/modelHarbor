package gateway

import (
	"net/http"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

const (
	responsesStreamBody = `{"model":"` + testPublicModel + `","input":"hi","stream":true}`
	responsesCompleted  = `{"type":"response.completed","response":{"id":"resp_1","object":"response","status":"completed","model":"upstream-model","output":[{"id":"msg_1","type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"Hello","annotations":[]}]}],"usage":{"input_tokens":3,"output_tokens":5,"total_tokens":8}}}`
	responsesIncomplete = `{"type":"response.incomplete","response":{"id":"resp_1","object":"response","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"model":"upstream-model","output":[{"id":"msg_1","type":"message","status":"incomplete","role":"assistant","content":[{"type":"output_text","text":"He","annotations":[]}]}],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}`
)

const responsesDataOnlyCompletedSSE = "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\",\"object\":\"response\",\"status\":\"in_progress\"}}\n\n" +
	"data: {\"type\":\"response.output_text.delta\",\"item_id\":\"msg_1\",\"output_index\":0,\"content_index\":0,\"delta\":\"Hello\"}\n\n" +
	"data: " + responsesCompleted + "\n\n"

const responsesDataOnlyIncompleteSSE = "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\",\"object\":\"response\",\"status\":\"in_progress\"}}\n\n" +
	"data: {\"type\":\"response.output_text.delta\",\"item_id\":\"msg_1\",\"output_index\":0,\"content_index\":0,\"delta\":\"He\"}\n\n" +
	"data: " + responsesIncomplete + "\n\n"

const responsesEventHeaderCompletedSSE = "event: response.completed\ndata: " + responsesCompleted + "\n\n"

func TestResponsesStreamTerminalAcceptsEventHeaderAndDataOnly(t *testing.T) {
	cases := []struct {
		name        string
		stream      string
		wantSettled int64
	}{
		{name: "data-only completed", stream: responsesDataOnlyCompletedSSE, wantSettled: 13},
		{name: "data-only incomplete", stream: responsesDataOnlyIncompleteSSE, wantSettled: 7},
		{name: "legacy event header", stream: responsesEventHeaderCompletedSSE, wantSettled: 13},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv, upstream := newRecordingUpstream(t, func(w http.ResponseWriter, r *http.Request, _ string) {
				if r.URL.Path != "/v1/responses" {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				writeSSE(w, tc.stream)
			})
			env := newEnv(t, srv.URL, testGoodUpstreamKey)

			rec := env.post(t, "/v1/responses", responsesStreamBody)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
			}
			body := rec.Body.String()
			if strings.Contains(body, domain.ReasonUpstreamStreamIncomplete) {
				t.Fatalf("完整终止事件被误判为断流: %s", body)
			}
			if !strings.Contains(body, `"type":"response.completed"`) &&
				!strings.Contains(body, `"type":"response.incomplete"`) {
				t.Fatalf("客户端响应缺少终止事件: %s", body)
			}
			if got := upstream.count(); got != 1 {
				t.Fatalf("上游请求数 = %d, want 1", got)
			}

			record := env.onlyRequest(t)
			if record.Status != domain.RequestSucceeded || record.Data.ErrorCode != "" {
				t.Fatalf("请求状态 = %q / %q, want succeeded", record.Status, record.Data.ErrorCode)
			}
			if record.SettledMicro == nil || *record.SettledMicro != tc.wantSettled {
				t.Fatalf("settled_micro = %v, want %d", record.SettledMicro, tc.wantSettled)
			}
			if record.Data.Usage == nil || record.Data.Usage.PromptTokens == nil ||
				*record.Data.Usage.PromptTokens != 3 || record.Data.Usage.CompletionTokens == nil {
				t.Fatalf("请求 usage 未从终止事件提取: %+v", record.Data.Usage)
			}
			attempts := env.attempts(t, record.ID)
			if len(attempts) != 1 || attempts[0].Status != attemptSucceeded {
				t.Fatalf("尝试记录 = %+v, want 1 succeeded", attempts)
			}
		})
	}
}

func TestResponsesStreamWithoutTerminalStillIncomplete(t *testing.T) {
	srv, _ := newRecordingUpstream(t, func(w http.ResponseWriter, r *http.Request, _ string) {
		writeSSE(w, "data: {\"type\":\"response.output_text.delta\",\"output_index\":0,\"content_index\":0,\"delta\":\"response.completed is only text\"}\n\n")
	})
	env := newEnv(t, srv.URL, testGoodUpstreamKey)

	rec := env.post(t, "/v1/responses", responsesStreamBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), domain.ReasonUpstreamStreamIncomplete) {
		t.Fatalf("缺少终止事件时应返回断流错误: %s", rec.Body.String())
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestUnknown || record.Data.ErrorCode != domain.ReasonUpstreamStreamIncomplete {
		t.Fatalf("请求状态 = %q / %q, want outcome_unknown / %s",
			record.Status, record.Data.ErrorCode, domain.ReasonUpstreamStreamIncomplete)
	}
	if record.SettledMicro != nil {
		t.Fatalf("断流不应结算: %v", *record.SettledMicro)
	}
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 || attempts[0].Status != attemptUnknown {
		t.Fatalf("尝试记录 = %+v, want 1 outcome_unknown", attempts)
	}
}

// TestConvertedResponsesDataOnlyTerminalAccepted covers the converted stream path:
// a Responses upstream must be recognized as terminal without an event: line, and the
// downstream chat stream must still get its own single [DONE].
func TestConvertedResponsesDataOnlyTerminalAccepted(t *testing.T) {
	srv, upstream := newRecordingUpstream(t, func(w http.ResponseWriter, r *http.Request, _ string) {
		if r.URL.Path != "/v1/responses" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		writeSSE(w, responsesDataOnlyCompletedSSE)
	})
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	tok := env.tokens[0]
	env.installPlan(t, nil, env.candidate(tok, domain.ProtocolChat, domain.ProtocolResponses))

	rec := env.post(t, "/v1/chat/completions", validChatStreamBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, domain.ReasonUpstreamStreamIncomplete) {
		t.Fatalf("转换路径把 data-only 终止事件误判为断流: %s", body)
	}
	if got := strings.Count(body, "data: [DONE]"); got != 1 {
		t.Fatalf("客户端 [DONE] 数量 = %d, want 1: %s", got, body)
	}
	if got := upstream.count(); got != 1 {
		t.Fatalf("上游请求数 = %d, want 1", got)
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestSucceeded || record.Data.ErrorCode != "" {
		t.Fatalf("请求状态 = %q / %q, want succeeded", record.Status, record.Data.ErrorCode)
	}
	if record.SettledMicro == nil || *record.SettledMicro != 13 {
		t.Fatalf("settled_micro = %v, want 13", record.SettledMicro)
	}
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 || attempts[0].Status != attemptSucceeded {
		t.Fatalf("尝试记录 = %+v, want 1 succeeded", attempts)
	}
	data := attempts[0].Data
	if data.ClientProtocol != domain.ProtocolChat || data.UpstreamProtocol != domain.ProtocolResponses || !data.Converted {
		t.Fatalf("attempt 协议字段 = client %q / upstream %q / converted %v",
			data.ClientProtocol, data.UpstreamProtocol, data.Converted)
	}
}

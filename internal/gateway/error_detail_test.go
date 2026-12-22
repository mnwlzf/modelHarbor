package gateway

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/mockupstream"
	"modelharbor/internal/protocol"
)

// TestNon2xxErrorBodyCapturedRaw 覆盖上游所有非 2xx 分支：原始错误正文原样进
// attempts[].data.errorDetail（含多行/JSON/中文，不 trim/转义/改写），来源
// upstream_http_body；不返回下游、不写 slog；既有状态/冷却/结算语义不变。
// FR-RT-047 / NFR-SEC-016。
func TestNon2xxErrorBodyCapturedRaw(t *testing.T) {
	statuses := []int{
		http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden,
		http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusConflict,
		http.StatusUnprocessableEntity, http.StatusTooManyRequests,
		http.StatusInternalServerError, http.StatusServiceUnavailable, http.StatusFound,
	}
	for _, status := range statuses {
		status := status
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			body := fmt.Sprintf("上游错误原文 status=%d\n{\"error\":{\"message\":\"中文报错 %d\",\"type\":\"server_error\"}}\n", status, status)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, body)
			}))
			t.Cleanup(srv.Close)
			env := newEnv(t, srv.URL, testGoodUpstreamKey)
			var logBuf bytes.Buffer
			env.gw.log = slog.New(slog.NewTextHandler(&logBuf, nil))

			rec := env.post(t, "/v1/chat/completions", validChatBody)
			if rec.Code == http.StatusOK {
				t.Fatalf("status = 200, want non-2xx passthrough/envelope; body=%s", rec.Body.String())
			}
			// 原文绝不返回下游客户端（下游只拿稳定错误码 + 安全文案）。
			if strings.Contains(rec.Body.String(), "上游错误原文") || strings.Contains(rec.Body.String(), "中文报错") {
				t.Fatalf("downstream response leaked raw upstream error: %s", rec.Body.String())
			}
			// 原文绝不写 slog（运行日志只允许不含原文的结构化字段）。
			if strings.Contains(logBuf.String(), "上游错误原文") || strings.Contains(logBuf.String(), "中文报错") {
				t.Fatalf("slog leaked raw upstream error: %s", logBuf.String())
			}

			record := env.onlyRequest(t)
			attempts := env.attempts(t, record.ID)
			if len(attempts) != 1 {
				t.Fatalf("attempts = %d, want 1", len(attempts))
			}
			data := attempts[0].Data
			if data.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody {
				t.Fatalf("errorDetailSource = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceHTTPBody)
			}
			if data.ErrorDetail != body {
				t.Fatalf("errorDetail changed:\n got %q\nwant %q", data.ErrorDetail, body)
			}
			if data.ErrorDetailTruncated {
				t.Fatalf("errorDetailTruncated = true, want false for %d-byte body", len(body))
			}
			// 候选/尝试名称快照（FR-RT-047）：端到端从规划器事实到落库。
			if data.SiteName != "site-1" || data.AccountName != "account-1" || data.TokenName != "token-1" {
				t.Fatalf("attempt identity names = %q/%q/%q, want site-1/account-1/token-1",
					data.SiteName, data.AccountName, data.TokenName)
			}
			if len(record.Data.Decision.Candidates) != 1 ||
				record.Data.Decision.Candidates[0].SiteName != "site-1" ||
				record.Data.Decision.Candidates[0].AccountName != "account-1" ||
				record.Data.Decision.Candidates[0].TokenName != "token-1" {
				t.Fatalf("candidate identity names = %+v", record.Data.Decision.Candidates)
			}

			// 既有语义不回归：各类状态仍走原分支。
			switch status {
			case http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict:
				if record.Status != domain.RequestFailed || record.SettledMicro == nil || *record.SettledMicro != 0 {
					t.Errorf("failure semantics changed: status=%q settled=%v", record.Status, record.SettledMicro)
				}
				if len(env.cooldowns(t)) != 0 {
					t.Errorf("rejected 4xx must not cool: %+v", env.cooldowns(t))
				}
			case http.StatusUnauthorized, http.StatusForbidden:
				if _, ok := env.cooldowns(t)["token:"+itoa(env.tokens[0].ID)]; !ok {
					t.Errorf("401/403 must cool token: %+v", env.cooldowns(t))
				}
			case http.StatusTooManyRequests:
				if _, ok := env.cooldowns(t)["account:"+itoa(env.accountID)]; !ok {
					t.Errorf("429 must cool account: %+v", env.cooldowns(t))
				}
			case http.StatusNotFound, http.StatusMethodNotAllowed:
				if len(env.cooldowns(t)) != 0 {
					t.Errorf("404/405 must not cool: %+v", env.cooldowns(t))
				}
				if _, ok := findEvidence(t, env, env.tokens[0].ID, domain.ProtocolChat, domain.ProtocolChat, domain.SupportUnsupported); !ok {
					t.Errorf("404/405 unsupported evidence missing")
				}
			case http.StatusInternalServerError, http.StatusServiceUnavailable:
				if record.Status != domain.RequestUnknown || record.SettledMicro != nil {
					t.Errorf("5xx semantics changed: status=%q settled=%v", record.Status, record.SettledMicro)
				}
				if _, ok := env.cooldowns(t)["channel:"+itoa(env.tokens[0].ChannelID)]; !ok {
					t.Errorf("5xx must cool channel: %+v", env.cooldowns(t))
				}
			case http.StatusFound:
				if record.Status != domain.RequestUnknown {
					t.Errorf("3xx status = %q, want outcome_unknown", record.Status)
				}
				if _, ok := env.cooldowns(t)["channel:"+itoa(env.tokens[0].ChannelID)]; !ok {
					t.Errorf("3xx invalid reply must cool channel: %+v", env.cooldowns(t))
				}
			}
		})
	}
}

// TestErrorDetailTruncatedAt64KiB：errorDetail 最多保留前 65536 字节；超过时只保留
// 前 64 KiB 并设置 errorDetailTruncated=true（FR-RT-047）。
func TestErrorDetailTruncatedAt64KiB(t *testing.T) {
	cases := []struct {
		name          string
		size          int
		wantTruncated bool
	}{
		{"exact-limit", 64 << 10, false},
		{"limit-plus-one", 64<<10 + 1, true},
		{"larger", 100 << 10, true},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			body := strings.Repeat("A", tc.size)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/plain; charset=utf-8")
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, body)
			}))
			t.Cleanup(srv.Close)
			env := newEnv(t, srv.URL, testGoodUpstreamKey)
			_ = env.post(t, "/v1/chat/completions", validChatBody)
			record := env.onlyRequest(t)
			attempts := env.attempts(t, record.ID)
			if len(attempts) != 1 {
				t.Fatalf("attempts = %d, want 1", len(attempts))
			}
			data := attempts[0].Data
			if data.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody {
				t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceHTTPBody)
			}
			wantLen := tc.size
			if wantLen > 64<<10 {
				wantLen = 64 << 10
			}
			if len(data.ErrorDetail) != wantLen {
				t.Fatalf("len(errorDetail) = %d, want %d", len(data.ErrorDetail), wantLen)
			}
			if data.ErrorDetail != body[:wantLen] {
				t.Fatalf("errorDetail is not the exact prefix (first mismatch or rewrite)")
			}
			if data.ErrorDetailTruncated != tc.wantTruncated {
				t.Fatalf("errorDetailTruncated = %v, want %v", data.ErrorDetailTruncated, tc.wantTruncated)
			}
		})
	}
}

// TestEmptyNon2xxBodySetsSourceOnly：空错误正文只写 errorDetailSource，不写 errorDetail/
// errorDetailTruncated（均 omitempty）；FR-RT-047。
func TestEmptyNon2xxBodySetsSourceOnly(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	_ = env.post(t, "/v1/chat/completions", validChatBody)
	record := env.onlyRequest(t)
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceHTTPBody)
	}
	if data.ErrorDetail != "" {
		t.Fatalf("errorDetail = %q, want empty", data.ErrorDetail)
	}
	if data.ErrorDetailTruncated {
		t.Fatalf("errorDetailTruncated = true, want false")
	}
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("marshal attempt data: %v", err)
	}
	jsonText := string(raw)
	if strings.Contains(jsonText, `"errorDetail":`) || strings.Contains(jsonText, `"errorDetailTruncated"`) {
		t.Fatalf("empty detail must omit errorDetail/errorDetailTruncated: %s", jsonText)
	}
	if !strings.Contains(jsonText, `"errorDetailSource":"upstream_http_body"`) {
		t.Fatalf("empty body must still set errorDetailSource: %s", jsonText)
	}
}

// TestNativeStreamErrorEventDetail：原生 SSE 流内 error event 的原始事件文本进
// errorDetail（source=upstream_stream_event），原文不做 trim/转义/改写；请求状态/failed
// 语义不变；下游响应不含捕获字段（原文原本随 SSE 透传是既有协议行为）。
func TestNativeStreamErrorEventDetail(t *testing.T) {
	normalEvent := `data: {"id":"c1","object":"chat.completion.chunk","model":"upstream-model","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}`
	errEvent := `data: {"error":{"message":"上游错误：第一行\n第二行","type":"server_error","code":"boom"}}`
	stream := normalEvent + "\n\n" + errEvent + "\n\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeSSE(w, stream)
	}))
	t.Cleanup(srv.Close)
	env := newEnv(t, srv.URL, testGoodUpstreamKey)

	rec := env.post(t, "/v1/chat/completions", validChatStreamBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestFailed {
		t.Fatalf("request status = %q, want failed", record.Status)
	}
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorDetailSource != domain.ErrorDetailSourceStreamEvent {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceStreamEvent)
	}
	// 原生缓冲区保留事件行结尾的换行；原文其余字节不变。
	if data.ErrorDetail != errEvent+"\n" {
		t.Fatalf("errorDetail =\n%q\nwant\n%q", data.ErrorDetail, errEvent+"\n")
	}
	if data.ErrorDetailTruncated {
		t.Fatalf("errorDetailTruncated = true, want false")
	}
	if data.ErrorCode != codeUpstreamRequestRejected || data.ErrorClass != classUpstreamError {
		t.Fatalf("error classification changed: %q/%q", data.ErrorCode, data.ErrorClass)
	}
	if !strings.Contains(rec.Body.String(), "data:") {
		t.Fatalf("native stream response missing SSE data: %s", rec.Body.String())
	}
}

// TestNativeStreamErrorEventTruncated：流内 error event 同样受 64 KiB 上限约束。
func TestNativeStreamErrorEventTruncated(t *testing.T) {
	payload, err := json.Marshal(map[string]any{
		"error": map[string]any{"message": strings.Repeat("x", 70<<10), "type": "server_error"},
	})
	if err != nil {
		t.Fatalf("marshal error event: %v", err)
	}
	stream := "data: " + string(payload) + "\n\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeSSE(w, stream)
	}))
	t.Cleanup(srv.Close)
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	_ = env.post(t, "/v1/chat/completions", validChatStreamBody)
	record := env.onlyRequest(t)
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorDetailSource != domain.ErrorDetailSourceStreamEvent {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceStreamEvent)
	}
	if len(data.ErrorDetail) != 64<<10 {
		t.Fatalf("len(errorDetail) = %d, want %d", len(data.ErrorDetail), 64<<10)
	}
	if !strings.HasPrefix(data.ErrorDetail, `data: {"error":`) {
		t.Fatalf("errorDetail prefix = %q", data.ErrorDetail[:min(40, len(data.ErrorDetail))])
	}
	if !data.ErrorDetailTruncated {
		t.Fatalf("errorDetailTruncated = false, want true")
	}
}

// TestConvertedStreamUpstreamErrorDetail：转换路径把流内错误事件原文经哨兵错误安全带到
// convertedStreamUpstreamError 并落库（source=upstream_stream_event）；客户端仍只见稳定
// 错误事件，不泄漏原文（FR-RT-047 / NFR-SEC-016）。
func TestConvertedStreamUpstreamErrorDetail(t *testing.T) {
	srv, upstream := newRecordingUpstream(t, func(w http.ResponseWriter, r *http.Request, _ string) {
		if r.URL.Path != "/v1/chat/completions" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		writeSSE(w, chatStreamUpstreamError)
	})
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	tok := env.tokens[0]
	env.installPlan(t, nil, env.candidate(tok, domain.ProtocolMessages, domain.ProtocolChat))

	rec := env.post(t, "/v1/messages", validMessagesStreamBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (committed stream); body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "upstream boom secret") {
		t.Fatalf("downstream error event leaked raw upstream error: %s", rec.Body.String())
	}
	if got := upstream.count(); got != 1 {
		t.Fatalf("upstream requests = %d, want 1 (no replay)", got)
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestFailed {
		t.Fatalf("request status = %q, want failed", record.Status)
	}
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	wantEvent := `data: {"error":{"message":"upstream boom secret","type":"server_error","code":"server_error"}}`
	if data.ErrorDetailSource != domain.ErrorDetailSourceStreamEvent {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceStreamEvent)
	}
	if data.ErrorDetail != wantEvent {
		t.Fatalf("errorDetail =\n%q\nwant\n%q", data.ErrorDetail, wantEvent)
	}
	if data.ErrorDetailTruncated {
		t.Fatalf("errorDetailTruncated = true, want false")
	}
	if data.ErrorCode != codeUpstreamRequestRejected || data.ErrorClass != classUpstreamError {
		t.Fatalf("error classification changed: %q/%q", data.ErrorCode, data.ErrorClass)
	}
	// 既有 usage 结算语义不变（3/5 → 13）。
	if record.SettledMicro == nil || *record.SettledMicro != 13 {
		t.Fatalf("settled = %v, want 13", record.SettledMicro)
	}
}

// TestStreamNotSSEDetailCaptured：2xx 但不是 SSE（原生路径）的响应正文原样进
// errorDetail（source=upstream_http_body），仅失败场景捕获，状态/冷却语义不变。
func TestStreamNotSSEDetailCaptured(t *testing.T) {
	body := "{\"id\":\"x\",\"object\":\"chat.completion\",\"model\":\"upstream-model\",\"error\":\"非 SSE 原文\"}\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	rec := env.post(t, "/v1/chat/completions", validChatStreamBody)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body=%s", rec.Code, rec.Body.String())
	}
	record := env.onlyRequest(t)
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorCode != domain.ReasonUpstreamNotSSE {
		t.Fatalf("errorCode = %q, want %q", data.ErrorCode, domain.ReasonUpstreamNotSSE)
	}
	if data.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceHTTPBody)
	}
	if data.ErrorDetail != body {
		t.Fatalf("errorDetail = %q, want exact body %q", data.ErrorDetail, body)
	}
	if data.ErrorDetailTruncated {
		t.Fatalf("errorDetailTruncated = true, want false")
	}
}

// TestConvertedStreamNotSSEDetailCaptured：转换路径 2xx 非 SSE 同样保留原始正文；
// 语义仍为 upstream_not_sse / 结果未知 / 不重放。
func TestConvertedStreamNotSSEDetailCaptured(t *testing.T) {
	body := "{\"error\":\"转换路径 2xx 非 SSE 原文\"}"
	srv, _ := newRecordingUpstream(t, func(w http.ResponseWriter, r *http.Request, _ string) {
		if r.URL.Path != "/v1/chat/completions" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	})
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	tok := env.tokens[0]
	env.installPlan(t, nil, env.candidate(tok, domain.ProtocolMessages, domain.ProtocolChat))

	rec := env.post(t, "/v1/messages", validMessagesStreamBody)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "转换路径 2xx 非 SSE 原文") {
		t.Fatalf("downstream leaked non-SSE raw body: %s", rec.Body.String())
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestUnknown {
		t.Fatalf("request status = %q, want outcome_unknown", record.Status)
	}
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorCode != domain.ReasonUpstreamNotSSE {
		t.Fatalf("errorCode = %q, want %q", data.ErrorCode, domain.ReasonUpstreamNotSSE)
	}
	if data.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody || data.ErrorDetail != body || data.ErrorDetailTruncated {
		t.Fatalf("converted non-SSE detail = %q/%q/%v", data.ErrorDetail, data.ErrorDetailSource, data.ErrorDetailTruncated)
	}
}

// TestTransportErrorDetailExcludesFullURL：Forward 传输错误保存内层 cause 文本
// （source=transport_error），不含完整 URL；原有网络错误分类/冷却/不重放不变。
func TestTransportErrorDetailExcludesFullURL(t *testing.T) {
	env := newEnv(t, "http://127.0.0.1:1", testGoodUpstreamKey)
	rec := env.post(t, "/v1/chat/completions", validChatBody)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body=%s", rec.Code, rec.Body.String())
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestUnknown || record.SettledMicro != nil {
		t.Fatalf("network error semantics changed: status=%q settled=%v", record.Status, record.SettledMicro)
	}
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1 (network errors are not replayed)", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorCode != domain.ReasonUpstreamExecutionStopped || data.ErrorClass != classNetwork {
		t.Fatalf("error classification changed: %q/%q", data.ErrorCode, data.ErrorClass)
	}
	if data.ErrorDetailSource != domain.ErrorDetailSourceTransport {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceTransport)
	}
	if data.ErrorDetail == "" {
		t.Fatalf("transport error detail is empty")
	}
	if strings.Contains(data.ErrorDetail, "http://") || strings.Contains(data.ErrorDetail, "https://") ||
		strings.Contains(data.ErrorDetail, "/v1/chat/completions") {
		t.Fatalf("errorDetail includes full URL: %q", data.ErrorDetail)
	}
	if _, ok := env.cooldowns(t)["channel:"+itoa(env.tokens[0].ChannelID)]; !ok {
		t.Fatalf("network error must still cool channel: %+v", env.cooldowns(t))
	}
}

// TestForwardDeadlineTransportErrorDetail：Forward 超时同样记录 transport_error 文本（取
// 内层 cause，不写完整 URL），分类仍为 timeout / 504 / outcome_unknown。
func TestForwardDeadlineTransportErrorDetail(t *testing.T) {
	env := newEnv(t, "http://127.0.0.1:1", testGoodUpstreamKey)
	ctx := context.Background()
	reqID, err := env.store.CreateRequest(ctx, domain.RequestRecord{
		Status: domain.RequestRunning, StartedAt: env.clock.Now(),
		Data: domain.RequestData{Model: testPublicModel, Protocol: domain.ProtocolChat},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	attemptCtx, cancel := context.WithTimeout(ctx, time.Nanosecond)
	defer cancel()
	<-attemptCtx.Done()
	cand := domain.Candidate{
		RouteID: env.routeID, ChannelID: env.tokens[0].ChannelID, TokenID: env.tokens[0].ID,
		SiteID: env.siteID, AccountID: env.accountID, PublicModel: testPublicModel,
		UpstreamModel: testUpstreamModel, ClientProtocol: domain.ProtocolChat,
		UpstreamProtocol: domain.ProtocolChat, Reason: domain.ReasonEligible,
	}
	transportErr := fmt.Errorf("上游请求失败: %w", &url.Error{
		Op: "Post", URL: "http://127.0.0.1:1/v1/chat/completions?api_key=should-not-leak", Err: context.DeadlineExceeded,
	})
	res := env.gw.handleForwardError(ctx, attemptCtx, reqID, 1,
		requestMeta{kind: protocol.KindChat, model: testUpstreamModel}, cand, false, env.clock.Now(), transportErr)
	if res == nil || res.errorCode != domain.ReasonRequestDeadlineExceeded || res.httpStatus != http.StatusGatewayTimeout {
		t.Fatalf("deadline classification changed: %+v", res)
	}
	attempts := env.attempts(t, reqID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorDetailSource != domain.ErrorDetailSourceTransport || data.ErrorClass != classTimeout {
		t.Fatalf("deadline attempt = %q/%q", data.ErrorDetailSource, data.ErrorClass)
	}
	if data.ErrorDetail != "context deadline exceeded" {
		t.Fatalf("errorDetail = %q, want inner cause only", data.ErrorDetail)
	}
	if strings.Contains(data.ErrorDetail, "http://") || strings.Contains(data.ErrorDetail, "api_key") {
		t.Fatalf("errorDetail leaked URL/query: %q", data.ErrorDetail)
	}
}

// TestTransportErrorCaptureSanitizesURLs：非 *url.Error 的本地说明若含完整 URL 也脱敏；
// 直接单测捕获 helper（不依赖真实网络）。
func TestTransportErrorCaptureSanitizesURLs(t *testing.T) {
	capture := transportErrorCapture(errors.New(`Post "https://secret.example/v1/chat/completions?key=1": boom`))
	if capture.Source != domain.ErrorDetailSourceTransport {
		t.Fatalf("source = %q", capture.Source)
	}
	if strings.Contains(capture.Text, "https://") || strings.Contains(capture.Text, "secret.example") {
		t.Fatalf("capture kept full URL: %q", capture.Text)
	}
	if !strings.Contains(capture.Text, "[url]") || !strings.Contains(capture.Text, "boom") {
		t.Fatalf("capture lost cause text: %q", capture.Text)
	}
}

// TestBodyReadFailureSource：上游错误正文读取失败（连接提前关闭）→
// source=upstream_body_read_error，detail 为本地说明；不改变 5xx 分类语义。
func TestBodyReadFailureSource(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hj, ok := w.(http.Hijacker)
		if !ok {
			return
		}
		conn, buf, err := hj.Hijack()
		if err != nil {
			return
		}
		_, _ = buf.WriteString("HTTP/1.1 502 Bad Gateway\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\npartial")
		_ = buf.Flush()
		_ = conn.Close()
	}))
	t.Cleanup(srv.Close)
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	_ = env.post(t, "/v1/chat/completions", validChatBody)
	record := env.onlyRequest(t)
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorDetailSource != domain.ErrorDetailSourceBodyReadError {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceBodyReadError)
	}
	if data.ErrorDetail == "" {
		t.Fatalf("body read failure should keep a local explanation")
	}
	if strings.Contains(data.ErrorDetail, "http://") || strings.Contains(data.ErrorDetail, "partial") {
		t.Fatalf("body read failure detail = %q, want local explanation only", data.ErrorDetail)
	}
	if data.ErrorDetailTruncated {
		t.Fatalf("errorDetailTruncated = true, want false")
	}
	if record.Status != domain.RequestUnknown {
		t.Fatalf("request status = %q, want outcome_unknown", record.Status)
	}
}

// TestErrorBodyReadTimeoutIsBounded：上游返回错误状态后卡住正文读取，最多等待约 2 秒
// 即放弃（source=upstream_body_read_error），不会拖到整条路由的 10 秒超时（FR-RT-047）。
func TestErrorBodyReadTimeoutIsBounded(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, "partial")
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		select {
		case <-r.Context().Done():
		case <-time.After(15 * time.Second):
		}
	}))
	t.Cleanup(srv.Close)
	env := newEnv(t, srv.URL, testGoodUpstreamKey)
	start := time.Now()
	_ = env.post(t, "/v1/chat/completions", validChatBody)
	elapsed := time.Since(start)
	if elapsed < 1500*time.Millisecond {
		t.Fatalf("returned after %v, want to wait for the body-read timeout guard (~2s)", elapsed)
	}
	if elapsed > 6*time.Second {
		t.Fatalf("took %v, body-read timeout guard did not bound wait below route timeout (FR-RT-047)", elapsed)
	}
	record := env.onlyRequest(t)
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(attempts))
	}
	data := attempts[0].Data
	if data.ErrorDetailSource != domain.ErrorDetailSourceBodyReadError {
		t.Fatalf("source = %q, want %q", data.ErrorDetailSource, domain.ErrorDetailSourceBodyReadError)
	}
	if data.ErrorDetail == "" {
		t.Fatalf("timeout should keep a local explanation")
	}
	if strings.Contains(data.ErrorDetail, "partial") || strings.Contains(data.ErrorDetail, "http://") {
		t.Fatalf("timeout detail = %q, want local explanation only", data.ErrorDetail)
	}
	if record.Status != domain.RequestUnknown {
		t.Fatalf("request status = %q, want outcome_unknown", record.Status)
	}
}

// TestRecordAttemptCarriesIdentityNames：recordAttempt 把候选名称复制进 attempt.data；
// 显式给出的名称保留（按字段），不伪造未提供的名称（FR-RT-047）。
func TestRecordAttemptCarriesIdentityNames(t *testing.T) {
	env := newEnv(t, "http://127.0.0.1:1", testGoodUpstreamKey)
	ctx := context.Background()
	cases := []struct {
		name     string
		cand     [3]string // site/account/token
		explicit [3]string
		want     [3]string
	}{
		{
			name: "copied from candidate",
			cand: [3]string{"站点A", "账号A", "KeyA"},
			want: [3]string{"站点A", "账号A", "KeyA"},
		},
		{
			name:     "explicit names preserved",
			cand:     [3]string{"站点A", "账号A", "KeyA"},
			explicit: [3]string{"显式站点", "显式账号", "显式Key"},
			want:     [3]string{"显式站点", "显式账号", "显式Key"},
		},
		{
			name:     "explicit per field, rest from candidate",
			cand:     [3]string{"站点A", "账号A", "KeyA"},
			explicit: [3]string{"显式站点", "", "显式Key"},
			want:     [3]string{"显式站点", "账号A", "显式Key"},
		},
		{
			name: "empty stays empty",
			want: [3]string{"", "", ""},
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			reqID, err := env.store.CreateRequest(ctx, domain.RequestRecord{
				Status: domain.RequestSucceeded, StartedAt: env.clock.Now(), Data: domain.RequestData{},
			})
			if err != nil {
				t.Fatalf("create request: %v", err)
			}
			cand := domain.Candidate{
				RouteID: env.routeID, ChannelID: env.tokens[0].ChannelID, TokenID: env.tokens[0].ID,
				SiteID: env.siteID, AccountID: env.accountID, PublicModel: testPublicModel,
				UpstreamModel: testUpstreamModel, ClientProtocol: domain.ProtocolChat,
				UpstreamProtocol: domain.ProtocolChat, Reason: domain.ReasonEligible,
				SiteName: tc.cand[0], AccountName: tc.cand[1], TokenName: tc.cand[2],
			}
			env.gw.recordAttempt(ctx, reqID, 1,
				requestMeta{kind: protocol.KindChat, model: testUpstreamModel}, cand, false, attemptSucceeded,
				domain.AttemptData{
					SiteName: tc.explicit[0], AccountName: tc.explicit[1], TokenName: tc.explicit[2],
				})
			attempts := env.attempts(t, reqID)
			if len(attempts) != 1 {
				t.Fatalf("attempts = %d, want 1", len(attempts))
			}
			got := attempts[0].Data
			if got.SiteName != tc.want[0] || got.AccountName != tc.want[1] || got.TokenName != tc.want[2] {
				t.Fatalf("attempt names = %q/%q/%q, want %q/%q/%q",
					got.SiteName, got.AccountName, got.TokenName, tc.want[0], tc.want[1], tc.want[2])
			}
		})
	}
}

// TestRequestDataSnapshotExcludesErrorDetail：成功请求里失败尝试的原文只写
// proxy_attempts.data；proxy_requests.data.attempts[] 快照剔除 errorDetail*（名称/错误码/
// usage 等保留），GetRequest 合并尝试表后详情/列表仍按契约返回（FR-RT-047 / NFR-SEC-016）。
func TestRequestDataSnapshotExcludesErrorDetail(t *testing.T) {
	env, _ := newMockEnv(t, mockupstream.Options{RequireKey: testGoodUpstreamKey})
	badCipher, err := env.vault.Encrypt(testBadUpstreamKey)
	if err != nil {
		t.Fatalf("encrypt bad upstream key: %v", err)
	}
	if err := env.store.UpdateToken(env.ctx, env.tokens[0].ID, "token-1", badCipher); err != nil {
		t.Fatalf("update bad token: %v", err)
	}
	env.addToken(t, testGoodUpstreamKey, 1)

	rec := env.post(t, "/v1/chat/completions", validChatBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 after failover; body=%s", rec.Code, rec.Body.String())
	}
	record := env.onlyRequest(t)
	if record.Status != domain.RequestSucceeded {
		t.Fatalf("request status = %q, want succeeded", record.Status)
	}
	if len(record.Data.Attempts) != 2 {
		t.Fatalf("request.data.attempts = %d, want 2", len(record.Data.Attempts))
	}
	// 请求快照里的失败尝试仍保留错误码/名称等，但不含诊断原文。
	snap := record.Data.Attempts[0]
	if snap.Status != attemptFailed || snap.Data.ErrorCode == "" ||
		snap.Data.SiteName != "site-1" || snap.Data.AccountName != "account-1" || snap.Data.TokenName != "token-1" {
		t.Errorf("request snapshot lost existing attempt fields: %+v", snap)
	}
	if snap.Data.ErrorDetail != "" || snap.Data.ErrorDetailSource != "" || snap.Data.ErrorDetailTruncated {
		t.Errorf("request snapshot leaked errorDetail: %+v", snap.Data)
	}

	// proxy_attempts.data 仍保留完整原文与来源（仅失败尝试）。
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 2 {
		t.Fatalf("attempt table rows = %d, want 2", len(attempts))
	}
	first := attempts[0].Data
	if first.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody {
		t.Fatalf("attempt table errorDetailSource = %q, want %q", first.ErrorDetailSource, domain.ErrorDetailSourceHTTPBody)
	}
	if first.ErrorDetail == "" || !strings.Contains(first.ErrorDetail, "invalid api key") {
		t.Fatalf("attempt table errorDetail = %q, want raw 401 body", first.ErrorDetail)
	}
	if attempts[1].Data.ErrorDetail != "" || attempts[1].Data.ErrorDetailSource != "" {
		t.Fatalf("successful attempt must not capture response body: %+v", attempts[1].Data)
	}

	// 直接读库确认落库边界：proxy_requests.data 无 errorDetail*/原文；proxy_attempts.data 有。
	db, err := sql.Open("sqlite", filepath.Join(env.dir, "test.db"))
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	defer db.Close()
	var rawRequest string
	if err := db.QueryRow(`SELECT data FROM proxy_requests WHERE id=?`, record.ID).Scan(&rawRequest); err != nil {
		t.Fatalf("read raw request data: %v", err)
	}
	if strings.Contains(rawRequest, "errorDetail") || strings.Contains(rawRequest, "invalid api key") {
		t.Fatalf("proxy_requests.data contains errorDetail/raw body: %s", rawRequest)
	}
	var rawAttempt string
	if err := db.QueryRow(`SELECT data FROM proxy_attempts WHERE request_id=? AND sequence=1`, record.ID).Scan(&rawAttempt); err != nil {
		t.Fatalf("read raw attempt data: %v", err)
	}
	if !strings.Contains(rawAttempt, `"errorDetail"`) || !strings.Contains(rawAttempt, "invalid api key") ||
		!strings.Contains(rawAttempt, `"errorDetailSource":"upstream_http_body"`) {
		t.Fatalf("proxy_attempts.data missing raw errorDetail: %s", rawAttempt)
	}

	// 详情读取合并尝试表：top-level attempts 与 data.attempts 均能读到原文（仅详情返回）。
	detail, err := env.store.GetRequest(env.ctx, record.ID)
	if err != nil {
		t.Fatalf("get request: %v", err)
	}
	if len(detail.Attempts) != 2 || detail.Attempts[0].Data.ErrorDetail == "" {
		t.Fatalf("detail attempts missing errorDetail: %+v", detail.Attempts)
	}
	if len(detail.Data.Attempts) != 2 || detail.Data.Attempts[0].Data.ErrorDetail == "" {
		t.Fatalf("detail data.attempts missing errorDetail: %+v", detail.Data.Attempts)
	}
}

// TestErrorDetailHelpers：截断边界与读取超时的 helper 级验证（2s 常量、64 KiB 边界）。
func TestErrorDetailHelpers(t *testing.T) {
	if errorDetailReadTimeout != 2*time.Second {
		t.Fatalf("errorDetailReadTimeout = %v, want 2s", errorDetailReadTimeout)
	}
	if errorDetailMaxBytes != 64<<10 {
		t.Fatalf("errorDetailMaxBytes = %d, want 65536", errorDetailMaxBytes)
	}
	detail, truncated := boundedErrorDetail([]byte("  原文  \n"))
	if detail != "  原文  \n" || truncated {
		t.Fatalf("boundedErrorDetail must not trim/rewrite: %q truncated=%v", detail, truncated)
	}
	// 读取超时 helper：使用短超时验证超时路径返回错误且不会无限阻塞。
	pr, pw := io.Pipe()
	defer pw.Close()
	start := time.Now()
	_, _, err := readBoundedErrorDetail(pr, 50*time.Millisecond)
	if err == nil {
		t.Fatalf("readBoundedErrorDetail on stalled body returned nil error")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("readBoundedErrorDetail stalled for %v", elapsed)
	}
}

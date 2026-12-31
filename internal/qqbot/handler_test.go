package qqbot

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

func TestCallbackHandlerMethodPathAndBodyGuards(t *testing.T) {
	svc, _, _, _ := newServiceTestEnv(t)
	h := NewCallbackHandler(svc, nil)

	// 非回调路径 404；GET 回调路径不匹配 POST 路由，按兜底 404。
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/other"},
		{http.MethodGet, CallbackPath},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s %s status = %d, want 404", tc.method, tc.path, rec.Code)
		}
	}

	// 超 1 MiB 请求体 413。
	req := httptest.NewRequest(http.MethodPost, CallbackPath, strings.NewReader(strings.Repeat("a", MaxCallbackBodyBytes+1)))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized callback status = %d, want 413; body=%s", rec.Code, rec.Body.String())
	}

	// 非 JSON 400。
	req = httptest.NewRequest(http.MethodPost, CallbackPath, strings.NewReader("not-json"))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid callback status = %d, want 400; body=%s", rec.Code, rec.Body.String())
	}

	// 未配置 503。
	empty := ""
	if _, err := svc.store.PutQQBotSettings(context.Background(), domain.QQBotSettings{Enabled: false}, &empty); err != nil {
		t.Fatal(err)
	}
	req = httptest.NewRequest(http.MethodPost, CallbackPath, strings.NewReader(`{"op":13,"d":{"plain_token":"p","event_ts":"1"}}`))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured callback status = %d, want 503; body=%s", rec.Code, rec.Body.String())
	}
}

func TestCallbackHandlerOp13AndBadAppID(t *testing.T) {
	svc, _, _, _ := newServiceTestEnv(t)
	h := NewCallbackHandler(svc, nil)
	body := []byte(`{"op":13,"d":{"plain_token":"token-1","event_ts":"1725442341"}}`)

	req := httptest.NewRequest(http.MethodPost, CallbackPath, bytes.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("op13 status = %d body=%s", rec.Code, rec.Body.String())
	}
	var validation ValidationResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &validation); err != nil || validation.PlainToken != "token-1" || validation.Signature == "" {
		t.Fatalf("op13 response = %s err=%v", rec.Body.String(), err)
	}

	req = httptest.NewRequest(http.MethodPost, CallbackPath, bytes.NewReader(body))
	req.Header.Set("X-Bot-Appid", "other-app")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong appid status = %d, want 401; body=%s", rec.Code, rec.Body.String())
	}

	eventBody := []byte(`{"id":"evt-1","op":0,"t":"C2C_MESSAGE_CREATE","d":{"id":"msg-1","author":{"user_openid":"u"},"content":"hi"}}`)
	req = httptest.NewRequest(http.MethodPost, CallbackPath, bytes.NewReader(eventBody))
	req.Header.Set("X-Signature-Timestamp", "1725442341")
	req.Header.Set("X-Signature-Ed25519", "00")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad signature status = %d, want 401; body=%s", rec.Code, rec.Body.String())
	}
}

func TestCallbackHandlerOtherOpAcksWithoutStorage(t *testing.T) {
	svc, _, _, _ := newServiceTestEnv(t)
	h := NewCallbackHandler(svc, nil)
	req := httptest.NewRequest(http.MethodPost, CallbackPath, strings.NewReader(`{"op":7,"d":{}}`))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"op":12`) {
		t.Fatalf("other op status=%d body=%s", rec.Code, rec.Body.String())
	}
}

package qqbot

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestClientFetchTokenAndSend(t *testing.T) {
	var tokenCalls, sendCalls int
	var gotPath, gotAuth, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/app/getAppAccessToken":
			tokenCalls++
			body, _ := io.ReadAll(r.Body)
			if !strings.Contains(string(body), `"appId":"app-1"`) || !strings.Contains(string(body), `"clientSecret":"secret-1"`) {
				t.Errorf("token request body = %s", body)
			}
			_, _ = io.WriteString(w, `{"access_token":"tok-1","expires_in":"7200"}`)
		case "/v2/users/user-1/messages":
			sendCalls++
			gotPath = r.URL.Path
			gotAuth = r.Header.Get("Authorization")
			raw, _ := io.ReadAll(r.Body)
			gotBody = string(raw)
			_, _ = io.WriteString(w, `{"id":"msg-1","timestamp":"2026-07-21T10:00:00+08:00"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewClient(ClientOptions{BaseURL: srv.URL, HTTPClient: srv.Client()})
	info, err := c.FetchToken(context.Background(), "app-1", "secret-1")
	if err != nil {
		t.Fatalf("FetchToken: %v", err)
	}
	if info.AccessToken != "tok-1" || info.ExpiresIn != 7200 {
		t.Fatalf("token info = %+v", info)
	}
	content := "# 标题\n**hello**"
	result, err := c.SendMarkdown(context.Background(), "tok-1", "c2c", "user-1", content)
	if err != nil {
		t.Fatalf("SendMarkdown: %v", err)
	}
	if result.MessageID != "msg-1" || tokenCalls != 1 || sendCalls != 1 {
		t.Fatalf("result=%+v tokenCalls=%d sendCalls=%d", result, tokenCalls, sendCalls)
	}
	if gotPath != "/v2/users/user-1/messages" || gotAuth != "QQBot tok-1" {
		t.Fatalf("path/auth = %s / %s", gotPath, gotAuth)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(gotBody), &payload); err != nil {
		t.Fatalf("send body = %s err=%v", gotBody, err)
	}
	markdown, _ := payload["markdown"].(map[string]any)
	if payload["msg_type"].(float64) != 2 || markdown["content"] != content {
		t.Fatalf("send body must be QQ Markdown (msg_type=2): %s", gotBody)
	}
	if _, legacy := payload["content"]; legacy {
		t.Fatalf("Markdown request must not carry the plain-text content field: %s", gotBody)
	}
}

func TestClientSendGroupAndErrorClassification(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		body       string
		targetType string
		wantKind   ErrorKind
		wantCode   string
		wantID     string
	}{
		{name: "group success", status: 200, body: `{"id":"msg-g"}`, targetType: "group", wantID: "msg-g"},
		{name: "401 unauthorized", status: 401, body: `{"code":11253,"message":"no permission"}`, targetType: "c2c", wantKind: KindUnauthorized, wantCode: "11253"},
		{name: "4xx failed", status: 400, body: `{"code":40054013,"message":"rejected"}`, targetType: "c2c", wantKind: KindSendFailed, wantCode: "40054013"},
		{name: "5xx unknown", status: 500, body: `{"code":50055002,"message":"send error"}`, targetType: "c2c", wantKind: KindSendUnknown, wantCode: "50055002"},
		{name: "2xx no id unknown", status: 200, body: `{}`, targetType: "c2c", wantKind: KindSendUnknown},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotPath string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotPath = r.URL.Path
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			c := NewClient(ClientOptions{BaseURL: srv.URL, HTTPClient: srv.Client()})
			result, err := c.SendMarkdown(context.Background(), "tok", tc.targetType, "target-1", "**hi**")
			if tc.wantID != "" {
				if err != nil || result.MessageID != tc.wantID {
					t.Fatalf("result=%+v err=%v", result, err)
				}
				if tc.targetType == "group" && gotPath != "/v2/groups/target-1/messages" {
					t.Fatalf("group path = %s", gotPath)
				}
				return
			}
			apiErr, ok := err.(*APIError)
			if !ok {
				t.Fatalf("err = %T %v, want *APIError", err, err)
			}
			if apiErr.Kind != tc.wantKind {
				t.Fatalf("kind = %s, want %s", apiErr.Kind, tc.wantKind)
			}
			if tc.wantCode != "" && apiErr.Code != tc.wantCode {
				t.Fatalf("code = %s, want %s", apiErr.Code, tc.wantCode)
			}
		})
	}
}

func TestClientFetchTokenErrors(t *testing.T) {
	cases := []struct {
		name     string
		status   int
		body     string
		wantKind ErrorKind
	}{
		{name: "bad credentials", status: 200, body: `{"code":100016,"message":"invalid appid or secret"}`, wantKind: KindCredentialsInvalid},
		{name: "upstream 500", status: 500, body: `oops`, wantKind: KindUpstreamUnavailable},
		{name: "malformed", status: 200, body: `not-json`, wantKind: KindUpstreamUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			c := NewClient(ClientOptions{BaseURL: srv.URL, HTTPClient: srv.Client()})
			_, err := c.FetchToken(context.Background(), "app", "secret")
			apiErr, ok := err.(*APIError)
			if !ok || apiErr.Kind != tc.wantKind {
				t.Fatalf("err = %T %v, want %s", err, err, tc.wantKind)
			}
		})
	}
}

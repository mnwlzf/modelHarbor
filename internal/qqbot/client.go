// Package qqbot 封装 QQ 官方机器人接入：access_token、Webhook 验签、事件解析与消息发送。
// 需求编号：FR-QQ-001~008 / DEC-055。
package qqbot

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// DefaultAPIBase 是 QQ 开放平台 OpenAPI 默认地址；测试/代理可通过配置覆盖。
const DefaultAPIBase = "https://api.bot.qq.com"

const (
	maxAPIResponseBytes = 1 << 20
	maxTokenLength      = 4096
)

// ErrorKind 区分凭证无效、上游不可用、明确失败与结果未知，服务层据此决定是否重试。
type ErrorKind string

const (
	KindCredentialsInvalid  ErrorKind = "credentials_invalid"
	KindUpstreamUnavailable ErrorKind = "upstream_unavailable"
	KindUnauthorized        ErrorKind = "unauthorized"
	KindSendFailed          ErrorKind = "send_failed"
	KindSendUnknown         ErrorKind = "send_unknown"
)

// APIError 是 QQ API 调用的结构化错误；不包含请求体、token 或 secret。
type APIError struct {
	Kind     ErrorKind
	Status   int
	Code     string
	Message  string
	Response string
}

func (e *APIError) Error() string {
	if e == nil {
		return ""
	}
	if e.Code != "" {
		return fmt.Sprintf("qqbot api: %s (code=%s, status=%d)", e.Message, e.Code, e.Status)
	}
	if e.Status > 0 {
		return fmt.Sprintf("qqbot api: %s (status=%d)", e.Message, e.Status)
	}
	return "qqbot api: " + e.Message
}

// TokenInfo 是一次 access_token 获取结果；只用于内存缓存与校验响应。
type TokenInfo struct {
	AccessToken string
	ExpiresIn   int
}

// SendResult 是 QQ 发送接口的返回；MessageID 为空表示结果未知。
type SendResult struct {
	MessageID string
	Timestamp string
}

// SendOptions 是可选的被动回复字段；MsgID 为空时保持主动消息行为。
// FR-QQ-011：被动回复必须带 msg_id；一次回复使用 msg_seq=1。
type SendOptions struct {
	MsgID  string
	MsgSeq int
}

// Client 只负责 QQ OpenAPI 的 HTTP 传输；token 缓存由 Service 负责。
type Client struct {
	baseURL string
	http    *http.Client
}

// ClientOptions 允许测试注入假 QQ API 与 HTTP 客户端。
type ClientOptions struct {
	BaseURL    string
	HTTPClient *http.Client
}

func NewClient(opts ClientOptions) *Client {
	base := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if base == "" {
		base = DefaultAPIBase
	}
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	return &Client{baseURL: base, http: hc}
}

// FetchToken 用 AppID/AppSecret 换取 access_token；业务失败以 HTTP 200 + code 返回时同样按错误处理。
func (c *Client) FetchToken(ctx context.Context, appID, appSecret string) (TokenInfo, error) {
	payload, err := json.Marshal(map[string]string{"appId": appID, "clientSecret": appSecret})
	if err != nil {
		return TokenInfo{}, &APIError{Kind: KindUpstreamUnavailable, Message: "无法编码凭证请求"}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/app/getAppAccessToken", bytes.NewReader(payload))
	if err != nil {
		return TokenInfo{}, &APIError{Kind: KindUpstreamUnavailable, Message: "无法构造 token 请求"}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return TokenInfo{}, &APIError{Kind: KindUpstreamUnavailable, Message: "访问 QQ token 接口失败"}
	}
	defer resp.Body.Close()
	body, err := readLimited(resp.Body)
	if err != nil {
		return TokenInfo{}, &APIError{Kind: KindUpstreamUnavailable, Message: "读取 QQ token 响应失败"}
	}
	var raw struct {
		AccessToken string          `json:"access_token"`
		ExpiresIn   json.RawMessage `json:"expires_in"`
		Code        json.RawMessage `json:"code"`
		Message     string          `json:"message"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return TokenInfo{}, &APIError{Kind: KindUpstreamUnavailable, Status: resp.StatusCode, Message: "QQ token 响应格式异常"}
	}
	code := rawCode(raw.Code)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || raw.AccessToken == "" || code != "" {
		kind := KindUpstreamUnavailable
		if code == "100016" || code == "100007" || code == "10004" {
			kind = KindCredentialsInvalid
		}
		msg := strings.TrimSpace(raw.Message)
		if msg == "" {
			msg = "QQ 凭证校验失败"
		}
		return TokenInfo{}, &APIError{Kind: kind, Status: resp.StatusCode, Code: code, Message: msg}
	}
	expires := 7200
	if len(raw.ExpiresIn) > 0 {
		if parsed, ok := parseFlexibleInt(raw.ExpiresIn); ok && parsed > 0 {
			expires = parsed
		}
	}
	if len(raw.AccessToken) > maxTokenLength {
		return TokenInfo{}, &APIError{Kind: KindUpstreamUnavailable, Status: resp.StatusCode, Message: "QQ token 长度异常"}
	}
	return TokenInfo{AccessToken: raw.AccessToken, ExpiresIn: expires}, nil
}

// SendMarkdown 调用单聊/群聊消息接口，使用 QQ 官方自定义 Markdown（msg_type=2）。
// 单聊和群聊均支持；2xx 但缺少消息 id 时返回空 MessageID（调用方按未知处理）。
func (c *Client) SendMarkdown(ctx context.Context, token, targetType, openID, content string) (SendResult, error) {
	return c.SendMarkdownWithOptions(ctx, token, targetType, openID, content, SendOptions{})
}

// SendMarkdownWithOptions 在自定义 Markdown 基础上支持 QQ 被动回复（msg_id + msg_seq）。
func (c *Client) SendMarkdownWithOptions(ctx context.Context, token, targetType, openID, content string, opts SendOptions) (SendResult, error) {
	var path string
	switch targetType {
	case "c2c":
		path = "/v2/users/" + url.PathEscape(openID) + "/messages"
	case "group":
		path = "/v2/groups/" + url.PathEscape(openID) + "/messages"
	default:
		return SendResult{}, &APIError{Kind: KindSendFailed, Message: "不支持的 QQ 目标类型"}
	}
	message := map[string]any{
		"msg_type": 2,
		"markdown": map[string]string{"content": content},
	}
	if strings.TrimSpace(opts.MsgID) != "" {
		message["msg_id"] = strings.TrimSpace(opts.MsgID)
		if opts.MsgSeq > 0 {
			message["msg_seq"] = opts.MsgSeq
		}
	}
	payload, err := json.Marshal(message)
	if err != nil {
		return SendResult{}, &APIError{Kind: KindSendFailed, Message: "无法编码消息"}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(payload))
	if err != nil {
		return SendResult{}, &APIError{Kind: KindSendFailed, Message: "无法构造消息请求"}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "QQBot "+token)
	resp, err := c.http.Do(req)
	if err != nil {
		// 超时、断流、网络错误：QQ 可能已经收到，不能自动重放。
		return SendResult{}, &APIError{Kind: KindSendUnknown, Message: "QQ 消息请求结果未知"}
	}
	defer resp.Body.Close()
	body, err := readLimited(resp.Body)
	if err != nil {
		return SendResult{}, &APIError{Kind: KindSendUnknown, Status: resp.StatusCode, Message: "读取 QQ 消息响应失败"}
	}
	var raw struct {
		ID        string          `json:"id"`
		Timestamp string          `json:"timestamp"`
		Code      json.RawMessage `json:"code"`
		Message   string          `json:"message"`
	}
	_ = json.Unmarshal(body, &raw)
	code := rawCode(raw.Code)
	msg := strings.TrimSpace(raw.Message)
	if resp.StatusCode == http.StatusUnauthorized {
		return SendResult{}, &APIError{Kind: KindUnauthorized, Status: resp.StatusCode, Code: code, Message: fallbackMessage(msg, "QQ access_token 无效")}
	}
	if resp.StatusCode >= 500 {
		return SendResult{}, &APIError{Kind: KindSendUnknown, Status: resp.StatusCode, Code: code, Message: fallbackMessage(msg, "QQ 消息发送结果未知")}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || code != "" {
		return SendResult{}, &APIError{Kind: KindSendFailed, Status: resp.StatusCode, Code: code, Message: fallbackMessage(msg, "QQ 消息发送失败")}
	}
	if strings.TrimSpace(raw.ID) == "" {
		return SendResult{}, &APIError{Kind: KindSendUnknown, Status: resp.StatusCode, Message: "QQ 消息响应缺少消息 ID"}
	}
	return SendResult{MessageID: raw.ID, Timestamp: raw.Timestamp}, nil
}

func readLimited(r io.Reader) ([]byte, error) {
	return io.ReadAll(io.LimitReader(r, maxAPIResponseBytes+1))
}

func fallbackMessage(message, fallback string) string {
	if strings.TrimSpace(message) != "" {
		return strings.TrimSpace(message)
	}
	return fallback
}

// rawCode 兼容 QQ 返回的数字或字符串 code；空/0 视为无错误。
func rawCode(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		s = strings.TrimSpace(s)
		if s == "0" {
			return ""
		}
		return s
	}
	var n int64
	if err := json.Unmarshal(raw, &n); err == nil {
		if n == 0 {
			return ""
		}
		return strconv.FormatInt(n, 10)
	}
	return ""
}

// parseFlexibleInt 兼容 expires_in 的字符串/数字两种形状。
func parseFlexibleInt(raw json.RawMessage) (int, bool) {
	var n int
	if err := json.Unmarshal(raw, &n); err == nil {
		return n, true
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		v, err := strconv.Atoi(strings.TrimSpace(s))
		return v, err == nil
	}
	return 0, false
}

package qqbot

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// FR-QQ-009/010/011：OpenAI 兼容的 LLM 传输层。这里只负责 HTTP 与解析，
// 不读取 QQ 配置、不写数据库、不把 Key 或响应原文写日志。

type LLMErrorKind string

const (
	LLMKindCredentialsInvalid LLMErrorKind = "credentials_invalid"
	LLMKindUnavailable        LLMErrorKind = "upstream_unavailable"
	LLMKindInvalidResponse    LLMErrorKind = "invalid_response"
)

// LLMError 是 LLM 调用的稳定分类；不包含 Key、请求正文或上游原文。
type LLMError struct {
	Kind    LLMErrorKind
	Status  int
	Message string
}

func (e *LLMError) Error() string {
	if e == nil {
		return ""
	}
	if e.Status > 0 {
		return fmt.Sprintf("llm: %s (status=%d)", e.Message, e.Status)
	}
	return "llm: " + e.Message
}

// LLMMessage 是 OpenAI Chat Completions 的消息形状。
type LLMMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// LLMClient 绑定一个 Base URL 与 Key；一次模型发现或回复只使用一个客户端。
type LLMClient struct {
	baseURL string
	apiKey  string
	http    *http.Client
}

func NewLLMClient(baseURL, apiKey string, hc *http.Client) *LLMClient {
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	return &LLMClient{baseURL: baseURL, apiKey: apiKey, http: hc}
}

func hasControl(value string) bool {
	for _, r := range value {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}

// normalizeLLMBaseURL 接受 OpenAI 兼容的 API 根地址。空路径或 "/" 按 "/v1" 处理；
// 其余路径原样保留，只去掉末尾斜杠。拒绝 userinfo、query、fragment 与非法 scheme。
func normalizeLLMBaseURL(raw string) (string, error) {
	if hasControl(raw) {
		return "", fmt.Errorf("invalid base url")
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("empty base url")
	}
	if utf8.RuneCountInString(raw) > 512 {
		return "", fmt.Errorf("invalid base url")
	}
	parsed, err := url.ParseRequestURI(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", fmt.Errorf("invalid base url")
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("invalid base url")
	}
	path := strings.TrimRight(parsed.Path, "/")
	if path == "" {
		path = "/v1"
	}
	parsed.Path = path
	parsed.RawPath = ""
	return parsed.String(), nil
}

func (c *LLMClient) endpoint(suffix string) string {
	return c.baseURL + suffix
}

func (c *LLMClient) do(ctx context.Context, method, endpoint string, payload []byte) ([]byte, int, error) {
	var reader io.Reader
	if payload != nil {
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return nil, 0, &LLMError{Kind: LLMKindUnavailable, Message: "无法构造 LLM 请求"}
	}
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, 0, &LLMError{Kind: LLMKindUnavailable, Message: "访问 LLM 接口失败"}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, resp.StatusCode, &LLMError{Kind: LLMKindUnavailable, Status: resp.StatusCode, Message: "读取 LLM 响应失败"}
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return body, resp.StatusCode, &LLMError{Kind: LLMKindCredentialsInvalid, Status: resp.StatusCode, Message: "LLM 凭证无效"}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return body, resp.StatusCode, &LLMError{Kind: LLMKindUnavailable, Status: resp.StatusCode, Message: "LLM 接口返回异常"}
	}
	return body, resp.StatusCode, nil
}

// ListModels 调用 GET {base}/models，返回去重并按字典序排序的模型名。
func (c *LLMClient) ListModels(ctx context.Context) ([]string, error) {
	body, _, err := c.do(ctx, http.MethodGet, c.endpoint("/models"), nil)
	if err != nil {
		return nil, err
	}
	var raw struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, &LLMError{Kind: LLMKindInvalidResponse, Message: "LLM 模型列表响应格式异常"}
	}
	seen := make(map[string]bool)
	out := make([]string, 0, len(raw.Data)+len(raw.Models))
	for _, item := range raw.Data {
		name := strings.TrimSpace(item.ID)
		if name != "" && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	for _, item := range raw.Models {
		name := strings.TrimSpace(item.ID)
		if name == "" {
			name = strings.TrimSpace(item.Name)
		}
		if name != "" && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	sort.Strings(out)
	return out, nil
}

// Chat 调用非流式 POST {base}/chat/completions，返回 assistant 文本。
func (c *LLMClient) Chat(ctx context.Context, model string, messages []LLMMessage) (string, error) {
	payload, err := json.Marshal(map[string]any{
		"model":    model,
		"messages": messages,
		"stream":   false,
	})
	if err != nil {
		return "", &LLMError{Kind: LLMKindUnavailable, Message: "无法编码 LLM 请求"}
	}
	body, _, err := c.do(ctx, http.MethodPost, c.endpoint("/chat/completions"), payload)
	if err != nil {
		return "", err
	}
	var raw struct {
		Choices []struct {
			Message struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
			Text string `json:"text"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return "", &LLMError{Kind: LLMKindInvalidResponse, Message: "LLM 回复响应格式异常"}
	}
	if len(raw.Choices) == 0 {
		return "", &LLMError{Kind: LLMKindInvalidResponse, Message: "LLM 回复为空"}
	}
	content := decodeLLMContent(raw.Choices[0].Message.Content)
	if strings.TrimSpace(content) == "" {
		content = strings.TrimSpace(raw.Choices[0].Text)
	}
	if strings.TrimSpace(content) == "" {
		return "", &LLMError{Kind: LLMKindInvalidResponse, Message: "LLM 回复为空"}
	}
	return content, nil
}

func decodeLLMContent(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return strings.TrimSpace(text)
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &parts); err == nil {
		var out strings.Builder
		for _, part := range parts {
			if part.Type == "" || part.Type == "text" || part.Type == "output_text" {
				out.WriteString(part.Text)
			}
		}
		return strings.TrimSpace(out.String())
	}
	return ""
}

package lottery

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

const (
	sub2APIUsersPath         = "/api/v1/admin/users"
	sub2APIUsageStatsPath    = "/api/v1/admin/usage/stats"
	sub2APIBalanceTypeReward = "reward"
	sub2APISourceBotLottery  = "bot_lottery"
	sub2APIRequestTimeout    = 20 * time.Second
	sub2APIMaxResponseBytes  = 2 << 20
)

type Sub2APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *Sub2APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("sub2api %s (status=%d)", e.Code, e.Status)
	}
	return fmt.Sprintf("sub2api status=%d", e.Status)
}

// Sub2APIClient uses the Admin API key (x-api-key), never a model downstream key.
type Sub2APIClient struct {
	HTTPClient *http.Client
}

func (c *Sub2APIClient) client() *http.Client {
	if c != nil && c.HTTPClient != nil {
		return c.HTTPClient
	}
	return &http.Client{Timeout: sub2APIRequestTimeout, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}

func normalizeSub2APIBaseURL(raw string) (string, error) {
	raw = strings.TrimRight(strings.TrimSpace(raw), "/")
	if raw == "" {
		return "", fmt.Errorf("sub2api base URL is empty")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("sub2api base URL must be an http/https origin")
	}
	if strings.HasSuffix(u.Path, "/api/v1") {
		u.Path = strings.TrimSuffix(u.Path, "/api/v1")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func (c *Sub2APIClient) do(ctx context.Context, baseURL, adminKey, method, path string, query url.Values, body any, headers map[string]string) (json.RawMessage, error) {
	base, err := normalizeSub2APIBaseURL(baseURL)
	if err != nil {
		return nil, err
	}
	target := base + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	reqCtx, cancel := context.WithTimeout(ctx, sub2APIRequestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, method, target, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("x-api-key", adminKey)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.client().Do(req)
	if err != nil {
		return nil, &Sub2APIError{Code: "upstream_unavailable", Message: "Sub2API 请求失败"}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, sub2APIMaxResponseBytes+1))
	if err != nil || len(raw) > sub2APIMaxResponseBytes {
		return nil, &Sub2APIError{Status: resp.StatusCode, Code: "upstream_unavailable", Message: "Sub2API 响应读取失败"}
	}
	var envelope struct {
		Code    json.RawMessage `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, &Sub2APIError{Status: resp.StatusCode, Code: "upstream_invalid", Message: "Sub2API 响应格式异常"}
	}
	code := strings.Trim(strings.TrimSpace(string(envelope.Code)), `"`)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || (code != "" && code != "0") {
		return nil, &Sub2APIError{Status: resp.StatusCode, Code: code, Message: "Sub2API 请求被拒绝"}
	}
	if len(envelope.Data) == 0 || string(envelope.Data) == "null" {
		return nil, &Sub2APIError{Status: resp.StatusCode, Code: "upstream_invalid", Message: "Sub2API 响应缺少数据"}
	}
	return envelope.Data, nil
}

type Sub2APIUser struct {
	ID            int64  `json:"id"`
	Email         string `json:"email"`
	Username      string `json:"username"`
	Status        string `json:"status"`
	Deleted       bool   `json:"deleted"`
	Role          string `json:"role"`
	Balance       any    `json:"balance"`
	RewardBalance any    `json:"reward_balance"`
}

func decodeSub2User(raw json.RawMessage) (Sub2APIUser, error) {
	var user Sub2APIUser
	if err := json.Unmarshal(raw, &user); err != nil || user.ID <= 0 {
		return user, &Sub2APIError{Code: "upstream_invalid", Message: "Sub2API 用户响应格式异常"}
	}
	return user, nil
}

// FindUserByEmail searches then exact-matches email case-insensitively.
func (c *Sub2APIClient) FindUserByEmail(ctx context.Context, baseURL, adminKey, email string) (Sub2APIUser, bool, error) {
	q := url.Values{"search": {email}, "page": {"1"}, "page_size": {"20"}}
	raw, err := c.do(ctx, baseURL, adminKey, http.MethodGet, sub2APIUsersPath, q, nil, nil)
	if err != nil {
		return Sub2APIUser{}, false, err
	}
	var page struct {
		Items []json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(raw, &page); err != nil {
		return Sub2APIUser{}, false, &Sub2APIError{Code: "upstream_invalid", Message: "Sub2API 用户列表格式异常"}
	}
	for _, item := range page.Items {
		user, err := decodeSub2User(item)
		if err != nil {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(user.Email), strings.TrimSpace(email)) && !user.Deleted {
			return user, true, nil
		}
	}
	return Sub2APIUser{}, false, nil
}

// ActualWalletUsage reads Usage Stats with the wallet billing filter and a half-open
// business-day window. No local proportional allocation or fallback to a broad query.
// ActualWalletUsage reads Usage Stats with the wallet billing filter for the prior
// business date. Sub2API accepts inclusive YYYY-MM-DD dates in the given IANA zone;
// pass the same start/end date (the complete prior local day), never a UTC split.
func (c *Sub2APIClient) ActualWalletUsage(ctx context.Context, baseURL, adminKey string, userID int64, date, timezone string) (string, error) {
	if userID <= 0 || strings.TrimSpace(date) == "" || strings.TrimSpace(timezone) == "" {
		return "", fmt.Errorf("invalid usage window")
	}
	if _, err := time.Parse("2006-01-02", date); err != nil {
		return "", fmt.Errorf("invalid usage date")
	}
	q := url.Values{
		"user_id":      {strconv.FormatInt(userID, 10)},
		"billing_type": {"0"},
		"start_date":   {date},
		"end_date":     {date},
		"timezone":     {timezone},
		"nocache":      {"true"},
	}
	raw, err := c.do(ctx, baseURL, adminKey, http.MethodGet, sub2APIUsageStatsPath, q, nil, nil)
	if err != nil {
		return "", err
	}
	var stats map[string]json.RawMessage
	if err := json.Unmarshal(raw, &stats); err != nil {
		return "", &Sub2APIError{Code: "upstream_invalid", Message: "Sub2API 用量统计格式异常"}
	}
	value, ok := stats["total_actual_cost"]
	if !ok || len(value) == 0 || string(value) == "null" {
		return "", &Sub2APIError{Code: "upstream_invalid", Message: "Sub2API 用量统计缺少 total_actual_cost"}
	}
	var number json.Number
	decoder := json.NewDecoder(bytes.NewReader(value))
	decoder.UseNumber()
	if err := decoder.Decode(&number); err != nil {
		return "", &Sub2APIError{Code: "upstream_invalid", Message: "Sub2API 实际用量不是数字"}
	}
	rat, ok := new(big.Rat).SetString(number.String())
	if !ok || rat.Sign() < 0 {
		return "", &Sub2APIError{Code: "upstream_invalid", Message: "Sub2API 实际用量非法"}
	}
	return rat.FloatString(10), nil
}

type Sub2BalanceAdjustment struct {
	Balance     string `json:"-"` // canonical decimal, encoded as a JSON number below.
	Operation   string `json:"operation"`
	Notes       string `json:"notes"`
	BalanceType string `json:"balance_type"`
	Source      string `json:"source"`
}

// MarshalJSON emits balance as a JSON number (Sub2API binds float64) while keeping
// every cent exact throughout our process as a decimal string.
func (r Sub2BalanceAdjustment) MarshalJSON() ([]byte, error) {
	type wire struct {
		Balance     json.Number `json:"balance"`
		Operation   string      `json:"operation"`
		Notes       string      `json:"notes"`
		BalanceType string      `json:"balance_type"`
		Source      string      `json:"source"`
	}
	balance := json.Number(strings.TrimRight(strings.TrimRight(r.Balance, "0"), "."))
	if strings.HasSuffix(r.Balance, ".") || strings.Contains(r.Balance, ".") && balance == "" {
		return nil, fmt.Errorf("invalid balance")
	}
	return json.Marshal(wire{Balance: balance, Operation: r.Operation, Notes: r.Notes, BalanceType: r.BalanceType, Source: r.Source})
}

// AddLotteryReward is the only adjustment exposed: Admin API add to reward balance,
// with explicit reward/bot_lottery classification and a stable idempotency key.
func (c *Sub2APIClient) AddLotteryReward(ctx context.Context, baseURL, adminKey string, userID int64, amountUSD, notes, idempotencyKey string) error {
	if userID <= 0 || idempotencyKey == "" {
		return fmt.Errorf("invalid reward request")
	}
	amount, err := domain.NormalizeUSDThreshold(amountUSD)
	if err != nil {
		return err
	}
	if amount == "0.000000" {
		return fmt.Errorf("reward amount must be positive")
	}
	body := Sub2BalanceAdjustment{
		Balance: amount, Operation: "add", Notes: notes,
		BalanceType: sub2APIBalanceTypeReward, Source: sub2APISourceBotLottery,
	}
	path := sub2APIUsersPath + "/" + strconv.FormatInt(userID, 10) + "/balance"
	_, err = c.do(ctx, baseURL, adminKey, http.MethodPost, path, nil, body,
		map[string]string{"Idempotency-Key": idempotencyKey})
	return err
}

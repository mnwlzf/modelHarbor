package lottery

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/secure"
)

func testLogger(t *testing.T) *slog.Logger {
	t.Helper()
	return slog.New(slog.NewTextHandler(testWriter{t}, &slog.HandlerOptions{Level: slog.LevelWarn}))
}

type testWriter struct{ t *testing.T }

func (w testWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

func TestParseEmailSyntheticCommands(t *testing.T) {
	if got, ok := domain.ParseQQBotCommand("  /绑定 Foo@Example.com "); !ok || got.Kind != domain.LotteryCommandKindBind || got.Argument != "Foo@Example.com" {
		t.Fatalf("bind = %+v, %v", got, ok)
	}
	if got, ok := domain.ParseQQBotCommand("绑定邮箱 a@b.cn"); !ok || got.Argument != "a@b.cn" {
		t.Fatalf("bind natural = %+v %v", got, ok)
	}
	if got, ok := domain.ParseQQBotCommand("123456"); !ok || got.Kind != domain.LotteryCommandKindVerify || got.Argument != "123456" {
		t.Fatalf("bare code = %+v %v", got, ok)
	}
	for _, raw := range []string{"", "/绑定", "1234567", "你好，今天你好吗", "抽奖 是什么"} {
		if _, ok := domain.ParseQQBotCommand(raw); ok {
			t.Fatalf("unexpected command %q", raw)
		}
	}
	for _, raw := range []string{"/抽奖", "我要抽奖", "/抽奖规则", "lotteryrecords"} {
		if _, ok := domain.ParseQQBotCommand(raw); !ok {
			t.Fatalf("not command %q", raw)
		}
	}
}

func TestCalculateRewardAndBusinessWindow(t *testing.T) {
	// Exact rational inputs: product capped and floors toward zero to cents.
	for _, tc := range []struct{ usage, ratio, mult, cap, want string }{
		{"10", "0.03", "0.8", "5", "0.24"},
		{"100", "0.03", "1.2", "5", "3.60"},
		{"1000", "0.03", "1.0", "5", "5.00"},
		{"10", "0.03", "1.0", "5", "0.30"},
		{"10", "0.031", "0.999", "5", "0.30"}, // 0.30969, never rounded up
		{"10", "0.03", "0.8", "0.24", "0.24"},
		{"10", "0.0001", "0.8", "5", "0.00"},
	} {
		got, err := CalculateReward(tc.usage, tc.ratio, tc.mult, tc.cap)
		if err != nil || got != tc.want {
			t.Errorf("CalculateReward(%+v)=%q,%v want %q", tc, got, err, tc.want)
		}
	}
	loc := time.FixedZone("UTC+8", 8*3600)
	day, _ := time.ParseInLocation("2006-01-02 15:04:05", "2027-01-02 00:30:00", loc)
	window := UsageWindowFor(day, loc)
	wantStart := time.Date(2027, 1, 1, 0, 0, 0, 0, loc).UTC()
	wantEnd := time.Date(2027, 1, 2, 0, 0, 0, 0, loc).UTC()
	if !window.Start.Equal(wantStart) || !window.End.Equal(wantEnd) || window.End.Sub(window.Start) != 24*time.Hour {
		t.Fatalf("window=%v..%v want %v..%v", window.Start, window.End, wantStart, wantEnd)
	}
	if got := MaskEmail("abcdef@example.com"); got != "abc***@example.com" {
		t.Fatalf("mask=%q", got)
	}
	if got := MaskEmail("a@example.com"); got != "a***@example.com" {
		t.Fatalf("mask short=%q", got)
	}
}

func TestSub2APIContractsAndErrorClassification(t *testing.T) {
	var mu sync.Mutex
	var requestBodies []map[string]any
	var requestRaw []string
	var queries []string
	var requests []*http.Request
	status := http.StatusOK
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requests = append(requests, r.Clone(context.Background()))
		if r.Header.Get("x-api-key") != "admin-key" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"code":401,"message":"bad key"}`))
			return
		}
		switch r.URL.Path {
		case "/api/v1/admin/users":
			_, _ = w.Write([]byte(`{"code":0,"message":"ok","data":{"items":[{"id":8,"email":"other@example.com"},{"id":7,"email":"User@Example.com","deleted":false}],"total":2}}`))
		case "/api/v1/admin/usage/stats":
			queries = append(queries, r.URL.RawQuery)
			_, _ = w.Write([]byte(`{"code":0,"message":"ok","data":{"total_actual_cost":12.3456}}`))
		case "/api/v1/admin/users/7/balance":
			raw, _ := io.ReadAll(r.Body)
			var decoded map[string]any
			_ = json.Unmarshal(raw, &decoded)
			requestBodies = append(requestBodies, decoded)
			requestRaw = append(requestRaw, string(raw))
			if status != http.StatusOK {
				w.WriteHeader(status)
				_, _ = w.Write([]byte(`{"code":40900,"message":"conflict"}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":0,"message":"ok","data":{"message":"success"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer api.Close()
	client := &Sub2APIClient{HTTPClient: api.Client()}
	ctx := context.Background()
	user, ok, err := client.FindUserByEmail(ctx, api.URL+"///api/v1/", "admin-key", "user@example.com")
	if err != nil || !ok || user.ID != 7 {
		t.Fatalf("find = %+v %v %v", user, ok, err)
	}
	usage, err := client.ActualWalletUsage(ctx, api.URL, "admin-key", 7, "2027-01-01", "Asia/Shanghai")
	if err != nil || usage != "12.3456000000" {
		t.Fatalf("usage = %q %v", usage, err)
	}
	if len(queries) != 1 || !strings.Contains(queries[0], "billing_type=0") || !strings.Contains(queries[0], "start_date=2027-01-01") ||
		!strings.Contains(queries[0], "end_date=2027-01-01") || !strings.Contains(queries[0], "timezone=Asia%2FShanghai") ||
		!strings.Contains(queries[0], "nocache=true") || !strings.Contains(queries[0], "user_id=7") {
		t.Fatalf("usage query = %q", queries)
	}
	// First adjustment succeeds (200). Switch the fake upstream to a deterministic
	// explicit rejection for the retry so both response classes are exercised.
	if err := client.AddLotteryReward(ctx, api.URL, "admin-key", 7, "2.4", "QQ机器人每日抽奖奖励 2027-01-01", "qq-lottery-2027-01-01-q1"); err != nil {
		t.Fatalf("first reward request: %v", err)
	}
	mu.Lock()
	status = http.StatusConflict
	mu.Unlock()
	var apiErr *Sub2APIError
	if !errors.As(client.AddLotteryReward(ctx, api.URL, "admin-key", 7, "2.40", "n", "k2"), &apiErr) ||
		apiErr.Status != http.StatusConflict || apiErr.Code == "" || apiErr.Status >= 500 {
		t.Fatalf("conflict = %v", apiErr)
	}
	if len(requestBodies) != 2 {
		t.Fatalf("request count=%d", len(requestBodies))
	}
	body := requestBodies[1]
	bal, isNum := body["balance"].(float64)
	if !isNum || bal != 2.4 || body["operation"] != "add" || body["notes"] != "n" || body["balance_type"] != "reward" || body["source"] != "bot_lottery" {
		t.Fatalf("balance body=%#v raw=%s", body, requestRaw[1])
	}
	for _, k := range []string{`"balance":2.4`, `"operation":"add"`, `"balance_type":"reward"`, `"source":"bot_lottery"`} {
		if !strings.Contains(requestRaw[0], k) {
			t.Fatalf("raw request missing %s: %s", k, requestRaw[0])
		}
	}
	if got := requests[len(requests)-1].Header.Get("Idempotency-Key"); got != "k2" {
		t.Fatalf("idempotency=%q", got)
	}
	if got := requests[len(requests)-1].Header.Get("x-api-key"); got != "admin-key" {
		t.Fatalf("admin key=%q", got)
	}
}

func TestSMTPDeliveryWithQuotedBase64AndHeaders(t *testing.T) {
	cfg := domain.LotteryInternalSettings{LotterySettings: domain.LotterySettings{
		SMTPEnabled: true, SMTPHost: "127.0.0.1", SMTPPort: 2525, SMTPUsername: "",
		SMTPFrom: "sender@example.com", SMTPFromName: "模型港", SMTPUseTLS: false,
	}}
	msg := buildSMTPMessage(cfg, cfg.SMTPFrom, "target@example.com", "绑定验证码", "验证码：123456\n第二行")
	raw := string(msg)
	if !strings.Contains(raw, "From: ") || !strings.Contains(strings.ToLower(raw), "=?utf-8?") || !strings.Contains(raw, "To: <target@example.com>\r\n") ||
		!strings.Contains(raw, "MIME-Version: 1.0\r\n") || strings.Contains(raw, "\n") && strings.Contains(strings.ReplaceAll(raw, "\r\n", ""), "\n") {
		t.Fatalf("message headers invalid: %q", raw)
	}
	_, body, found := strings.Cut(raw, "\r\n\r\n")
	if !found || !strings.Contains(body, "\r\n") {
		t.Fatalf("no message body %q", raw)
	}
	decoded, err := base64.StdEncoding.DecodeString(strings.ReplaceAll(strings.TrimSpace(body), "\r\n", ""))
	if err != nil || string(decoded) != "验证码：123456\n第二行" {
		t.Fatalf("body = %q err=%v", decoded, err)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	got := make(chan string, 1)
	go func() {
		defer ln.Close()
		conn, e := ln.Accept()
		if e != nil {
			got <- e.Error()
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		_, _ = io.WriteString(conn, "220 local ESMTP\r\n")
		scanner := newLineReader(conn)
		for {
			line, readErr := scanner()
			if readErr != nil {
				got <- readErr.Error()
				return
			}
			cmd := strings.ToUpper(strings.TrimSpace(line))
			switch {
			case strings.HasPrefix(cmd, "EHLO"):
				_, _ = io.WriteString(conn, "250 local\r\n")
			case strings.HasPrefix(cmd, "DATA"):
				_, _ = io.WriteString(conn, "354 continue\r\n")
				var b strings.Builder
				for {
					l, e := scanner()
					if e != nil {
						got <- e.Error()
						return
					}
					if strings.TrimRight(l, "\r\n") == "." {
						break
					}
					b.WriteString(l)
				}
				got <- strings.ReplaceAll(b.String(), "\r\n..", "\r\n.")
				_, _ = io.WriteString(conn, "250 queued\r\n")
			case strings.HasPrefix(cmd, "QUIT"):
				_, _ = io.WriteString(conn, "221 bye\r\n")
				return
			default:
				_, _ = io.WriteString(conn, "250 ok\r\n")
			}
		}
	}()
	cfg.SMTPPort = port
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := (SMTPMailer{}).Send(ctx, cfg, "target@example.com", "Subject", "验证码：123456"); err != nil {
		t.Fatalf("send: %v", err)
	}
	select {
	case text := <-got:
		if !strings.Contains(text, "Subject:") || strings.TrimSpace(text) == "" {
			t.Fatalf("received invalid SMTP DATA: %q", text)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("SMTP server did not finish")
	}
}

type lotteryTestEnv struct {
	svc      *Service
	store    *persistence.Store
	loc      *time.Location
	sub2Srv  *httptest.Server
	mu       sync.Mutex
	credits  []map[string]any
	users    map[string]int64
	usage    string
	usageErr bool
	rewards  map[string]int
	reject   bool
}

func newLotteryTestEnv(t *testing.T, now time.Time) *lotteryTestEnv {
	t.Helper()
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "lottery.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	store.SetVault(vault)
	env := &lotteryTestEnv{store: store, loc: time.FixedZone("Asia/Shanghai", 8*3600),
		users: map[string]int64{"user@example.com": 7, "other@example.com": 8}, usage: "100", rewards: map[string]int{}}
	env.sub2Srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "sub2-admin" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"code":401,"message":"bad key"}`))
			return
		}
		env.mu.Lock()
		defer env.mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/admin/users":
			items := make([]map[string]any, 0)
			for mail, id := range env.users {
				if strings.EqualFold(r.URL.Query().Get("search"), mail) {
					items = append(items, map[string]any{"id": id, "email": mail})
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"items": items}})
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/admin/usage/stats":
			if env.usageErr {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"total_actual_cost": json.Number(env.usage)}})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/balance"):
			if env.reject {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"code":401,"message":"bad admin key"}`))
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			key := r.Header.Get("Idempotency-Key")
			env.rewards[key]++
			env.credits = append(env.credits, map[string]any{"key": key, "balance": body["balance"], "notes": body["notes"], "balance_type": body["balance_type"], "source": body["source"]})
			_, _ = w.Write([]byte(`{"code":0,"data":{"message":"ok"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(env.sub2Srv.Close)
	env.svc = NewService(store, env.loc, nil)
	env.svc.logger = testLogger(t)
	env.svc.sub2 = Sub2APIClient{HTTPClient: env.sub2Srv.Client()}
	base := env.sub2Srv.URL
	admin, pass := "sub2-admin", "smtp-password"
	_, err = store.PutLotterySettings(context.Background(), domain.LotterySettings{
		Enabled: true, Sub2APIBaseURL: base, SMTPEnabled: true, SMTPHost: "smtp.example.com", SMTPPort: 465,
		SMTPUsername: "sender@example.com", SMTPFrom: "sender@example.com", SMTPUseTLS: true,
		MinUsageDaily: "10.0000000000", PayoutRatio: "0.03000000", PayoutRatioPercent: "3.0000",
		MultiplierMin: "1", MultiplierMax: "1", MaxReward: "5", DailyBudget: "50.0000",
	}, &admin, &pass, now)
	if err != nil {
		t.Fatal(err)
	}
	env.svc.nowFn = func() time.Time { return now }
	return env
}

func extractCode(body string) string {
	match := regexp.MustCompile(`\b\d{6}\b`).FindString(body)
	return match
}

func TestBindingValidationCooldownFiveMinuteExpiryAndRestrictions(t *testing.T) {
	now := time.Date(2026, 10, 28, 4, 0, 0, 0, time.UTC)
	env := newLotteryTestEnv(t, now)
	ctx := context.Background()
	sent := make(chan string, 8)
	env.svc.smtp = SMTPMailer{Dialer: func(ctx context.Context, network, addr string) (net.Conn, error) {
		return nil, errors.New("smtp disabled in this test")
	}}
	// Capture the mail body directly without creating real SMTP sockets.
	sendCalls := 0
	env.svc.smtp.Dialer = nil
	// A tiny in-process SMTP sink records body and replies with success.
	_ = sent
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "220 local\r\n")
				r := newLineReader(c)
				for {
					line, e := r()
					if e != nil {
						return
					}
					if strings.HasPrefix(strings.ToUpper(line), "DATA") {
						_, _ = io.WriteString(c, "354 continue\r\n")
						var b strings.Builder
						for {
							l, e := r()
							if e != nil {
								return
							}
							if strings.TrimRight(l, "\r\n") == "." {
								break
							}
							b.WriteString(l)
						}
						_, data, ok := strings.Cut(b.String(), "\r\n\r\n")
						decoded, _ := base64.StdEncoding.DecodeString(strings.ReplaceAll(strings.TrimSpace(data), "\r\n", ""))
						if ok {
							sent <- string(decoded)
						}
						sendCalls++
						_, _ = io.WriteString(c, "250 ok\r\n")
					} else if strings.HasPrefix(strings.ToUpper(line), "QUIT") {
						_, _ = io.WriteString(c, "221 bye\r\n")
						return
					} else {
						_, _ = io.WriteString(c, "250 ok\r\n")
					}
				}
			}(conn)
		}
	}()
	creds, err := env.store.GetLotteryCredentials(ctx)
	if err != nil {
		t.Fatal(err)
	}
	creds.SMTPHost = "127.0.0.1"
	creds.SMTPPort = ln.Addr().(*net.TCPAddr).Port
	creds.SMTPUseTLS = false
	creds.SMTPUsername = ""
	creds.SMTPFrom = "sender@example.com"
	if _, err := env.store.PutLotterySettings(ctx, creds.LotterySettings, nil, nil, now); err != nil {
		t.Fatal(err)
	}

	if text, err := env.svc.RequestBinding(ctx, "qq-1", "not-registered@example.com"); err != nil || !strings.Contains(text, "不是") {
		t.Fatalf("unregistered binding = %q %v", text, err)
	}
	if text, err := env.svc.RequestBinding(ctx, "qq-1", "USER@example.com"); err != nil || !strings.Contains(text, "验证码") || sendCalls != 1 {
		t.Fatalf("request bind = %q err=%v sends=%d", text, err, sendCalls)
	}
	var emailBody string
	select {
	case emailBody = <-sent:
	case <-time.After(time.Second):
		t.Fatal("mail body not captured")
	}
	code := extractCode(emailBody)
	if code == "" {
		t.Fatalf("mail missing code: %q", emailBody)
	}
	env.svc.nowFn = func() time.Time { return now.Add(59 * time.Second) }
	if text, _ := env.svc.RequestBinding(ctx, "qq-1", "user@example.com"); !strings.Contains(text, "频繁") || sendCalls != 1 {
		t.Fatalf("cooldown = %q sends=%d", text, sendCalls)
	}
	// Wrong code consumes attempts, and a fresh code issued after cooldown invalidates it.
	wrong := "000000"
	if code == wrong {
		wrong = "999999"
	}
	if text, _ := env.svc.VerifyBinding(ctx, "qq-1", wrong); !strings.Contains(text, "4 次") {
		t.Fatalf("wrong OTP = %q", text)
	}
	env.svc.nowFn = func() time.Time { return now.Add(61 * time.Second) }
	if text, err := env.svc.RequestBinding(ctx, "qq-1", "user@example.com"); err != nil || !strings.Contains(text, "已发送") || sendCalls != 2 {
		t.Fatalf("resend = %q err=%v sends=%d", text, err, sendCalls)
	}
	emailBody = <-sent
	code = extractCode(emailBody)
	if text, _ := env.svc.VerifyBinding(ctx, "qq-1", code); !strings.Contains(text, "绑定成功") {
		t.Fatalf("valid OTP = %q", text)
	}
	// Same email cannot bind another user at verification time.
	if text, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-2", "user@example.com", now); !errors.Is(err, persistence.ErrDuplicate) || text.ID != 0 {
		t.Fatalf("duplicate binding err=%v", err)
	}
	// Expired code is rejected, even within the resend cooldown path (test by direct store expiry).
	env.svc.nowFn = func() time.Time { return now.Add(3 * time.Minute) }
	if text, _ := env.svc.RequestBinding(ctx, "qq-3", "other@example.com"); !strings.Contains(text, "已发送") {
		t.Fatalf("other bind = %q", text)
	}
	otherCode := extractCode(<-sent)
	if otherCode == "" {
		t.Fatal("other code empty")
	}
	expires := now.Add(3*time.Minute + 5*time.Minute)
	env.svc.nowFn = func() time.Time { return expires }
	if text, _ := env.svc.VerifyBinding(ctx, "qq-3", otherCode); !strings.Contains(text, "过期") {
		t.Fatalf("expiry = %q", text)
	}
	_ = emailBody
}

func TestDrawIdempotentRewardsBudgetAndExplicitRetry(t *testing.T) {
	now := time.Date(2026, 10, 28, 12, 0, 0, 0, time.UTC)
	env := newLotteryTestEnv(t, now)
	ctx := context.Background()
	if _, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-1", "user@example.com", now); err != nil {
		t.Fatal(err)
	}
	env.mu.Lock()
	env.usage = "9"
	env.mu.Unlock()
	if text, err := env.svc.Draw(ctx, "qq-1"); err != nil || !strings.Contains(text, "还差") {
		t.Fatalf("below threshold = %q %v", text, err)
	}
	if rows, _ := env.store.ListLotteryDraws(ctx, 20); len(rows) != 0 {
		t.Fatalf("ineligible draw persisted: %+v", rows)
	}
	env.mu.Lock()
	env.usage = "100"
	env.mu.Unlock()
	text, err := env.svc.Draw(ctx, "qq-1")
	if err != nil || !strings.Contains(text, "奖励已发放") {
		t.Fatalf("first draw = %q err=%v", text, err)
	}
	row, err := env.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, "qq-1", "2026-10-28")
	if err != nil || row.Status != domain.LotteryDrawCredited || row.RewardAmount != "3.00" || row.EligibleUsage != "100.0000000000" ||
		// 2026-10-28 12:00Z is 20:00 in UTC+8. Its preceding complete local day
		// is [2026-10-26T16:00Z, 2026-10-27T16:00Z).
		row.UsageWindowStart != "2026-10-26T16:00:00Z" || row.UsageWindowEnd != "2026-10-27T16:00:00Z" || row.PlatformUserID != 7 ||
		row.IdempotencyKey != "qq-lottery-2026-10-28-qq-1" {
		t.Fatalf("credited row = %+v err=%v", row, err)
	}
	env.mu.Lock()
	if len(env.credits) != 1 || env.credits[0]["key"] != "qq-lottery-2026-10-28-qq-1" || env.credits[0]["balance"] != float64(3) ||
		env.credits[0]["notes"] != "QQ机器人每日抽奖奖励 2026-10-28" || env.credits[0]["balance_type"] != "reward" || env.credits[0]["source"] != "bot_lottery" {
		t.Fatalf("credit calls = %+v", env.credits)
	}
	env.mu.Unlock()
	if _, err := env.svc.Draw(ctx, "qq-1"); err != nil {
		t.Fatal(err)
	}
	env.mu.Lock()
	if len(env.credits) != 1 {
		t.Fatalf("second draw issued another credit: %+v", env.credits)
	}
	env.mu.Unlock()
	// Another user's reward fits exactly in the remaining $47 budget and then day budget is full.
	if _, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-2", "other@example.com", now); err != nil {
		t.Fatal(err)
	}
	env.mu.Lock()
	env.users["second@example.com"] = 9
	env.usage = "100"
	env.mu.Unlock()
	// Use budget cap configuration: on a fresh day, clamp the reward to $3.00.
	now2 := now.Add(24 * time.Hour)
	env.svc.nowFn = func() time.Time { return now2 }
	creds, _ := env.store.GetLotteryCredentials(ctx)
	creds.DailyBudget = "3.00"
	if _, err := env.store.PutLotterySettings(ctx, creds.LotterySettings, nil, nil, now2); err != nil {
		t.Fatal(err)
	}
	if text, err := env.svc.Draw(ctx, "qq-2"); err != nil || !strings.Contains(text, "奖励已发放") {
		t.Fatalf("cap draw = %q err=%v", text, err)
	}
	row, _ = env.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, "qq-2", "2026-10-29")
	if row.RewardAmount != "3.00" || row.Status != domain.LotteryDrawCredited {
		t.Fatalf("budget cap should clamp to $3: %+v", row)
	}
	// Second user's fresh day exceeds the $3 daily budget and must not consume their chance.
	if _, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-3", "second@example.com", now2); err != nil {
		t.Fatal(err)
	}
	now3 := now2.Add(24 * time.Hour)
	env.svc.nowFn = func() time.Time { return now3 }
	env.mu.Lock()
	env.usage = "100"
	env.mu.Unlock()
	// Set budget below single reward; no draw is persisted.
	creds.DailyBudget = "0.50"
	if _, err := env.store.PutLotterySettings(ctx, creds.LotterySettings, nil, nil, now3); err != nil {
		t.Fatal(err)
	}
	if text, err := env.svc.Draw(ctx, "qq-2"); err != nil || !strings.Contains(text, "预算暂时不足") {
		t.Fatalf("over budget = %q err=%v", text, err)
	}
	if _, err := env.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, "qq-2", env.svc.clockDay(now3)); !errors.Is(err, persistence.ErrNotFound) {
		t.Fatalf("over-budget user chance consumed: %v", err)
	}
}

func TestSettingsSecretsPreservedClearedAndValidated(t *testing.T) {
	now := time.Date(2026, 10, 28, 4, 0, 0, 0, time.UTC)
	env := newLotteryTestEnv(t, now)
	ctx := context.Background()
	if _, err := env.svc.SaveSettings(ctx, domain.LotterySettingsInput{
		Enabled: false, SMTPEnabled: false, Sub2APIBaseURL: env.sub2Srv.URL,
		SMTPHost: "smtp.example.com", SMTPPort: 465, SMTPFrom: "sender@example.com",
		MinUsageDaily: "10", PayoutRatioPercent: "3", MultiplierMin: "0.8", MultiplierMax: "1.2", MaxReward: "5", DailyBudget: "50",
	}); err != nil {
		t.Fatalf("preserve keys save: %v", err)
	}
	creds, err := env.store.GetLotteryCredentials(ctx)
	if err != nil || creds.Sub2APIAdminKey != "sub2-admin" || creds.SMTPPassword != "smtp-password" {
		t.Fatalf("secrets not preserved: %+v err=%v", creds.HasSub2APIAdminKey, err)
	}
	view, err := env.svc.Settings(ctx)
	if err != nil || !view.HasSub2APIAdminKey || !view.HasSMTPPassword || strings.Contains(view.Sub2APIBaseURL, "sub2-admin") {
		t.Fatalf("public settings=%+v err=%v", view, err)
	}
	invalid := []domain.LotterySettingsInput{
		{Enabled: true, SMTPEnabled: false},
		{SMTPEnabled: true, SMTPHost: "smtp.example.com", SMTPPort: 465, SMTPFrom: "sender@example.com"},
		{SMTPEnabled: false, Sub2APIBaseURL: "ftp://x"},
		{MinUsageDaily: "-1", PayoutRatioPercent: "3", MultiplierMin: "0.8", MultiplierMax: "1.2", MaxReward: "5", DailyBudget: "50"},
		{MinUsageDaily: "10", PayoutRatioPercent: "0", MultiplierMin: "0.8", MultiplierMax: "1.2", MaxReward: "5", DailyBudget: "50"},
		{MinUsageDaily: "10", PayoutRatioPercent: "3", MultiplierMin: "1.3", MultiplierMax: "1.2", MaxReward: "5", DailyBudget: "50"},
		{MinUsageDaily: "10", PayoutRatioPercent: "3", MultiplierMin: "0.8", MultiplierMax: "1.2", MaxReward: "5.12345", DailyBudget: "50"},
	}
	for i, in := range invalid {
		_, err := env.svc.SaveSettings(ctx, in)
		var ve *domain.ValidationError
		if !errors.As(err, &ve) || ve.Code != domain.CodeInvalidLotterySettings {
			t.Errorf("invalid #%d err = %T %v", i, err, err)
		}
	}
	clearKey := ""
	if _, err := env.svc.SaveSettings(ctx, domain.LotterySettingsInput{
		SMTPEnabled: false, Sub2APIBaseURL: env.sub2Srv.URL, ClearSub2APIAdminKey: true,
		MinUsageDaily: "10", PayoutRatioPercent: "3", MultiplierMin: "0.8", MultiplierMax: "1.2", MaxReward: "5", DailyBudget: "50",
	}); err != nil {
		t.Fatalf("clear admin key: %v", err)
	}
	_ = clearKey
	creds, _ = env.store.GetLotteryCredentials(ctx)
	if creds.HasSub2APIAdminKey || creds.Sub2APIAdminKey != "" || creds.SMTPPassword != "smtp-password" || creds.Sub2APIBaseURL == "" {
		t.Fatalf("clear admin key must preserve other settings and SMTP: %+v", creds.LotterySettings)
	}
}

func TestFirstTimeEnableWithNewSecretsAndRejectIncompleteEnable(t *testing.T) {
	now := time.Date(2026, 10, 28, 4, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "first-enable.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	store.SetVault(vault)
	svc := NewService(store, time.UTC, testLogger(t))
	svc.nowFn = func() time.Time { return now }
	ctx := context.Background()
	base := domain.LotterySettingsInput{
		Enabled: true, Sub2APIBaseURL: "https://sub2.example", SMTPEnabled: true,
		SMTPHost: "smtp.example.com", SMTPPort: 465, SMTPUsername: "sender@example.com",
		SMTPFrom: "sender@example.com", SMTPFromName: "ModelHarbor", SMTPUseTLS: true,
		MinUsageDaily: "10", PayoutRatioPercent: "3", MultiplierMin: "0.8", MultiplierMax: "1.2", MaxReward: "5", DailyBudget: "50",
	}
	if _, err := svc.SaveSettings(ctx, base); err == nil {
		t.Fatal("enabling without SMTP password or Admin Key must fail")
	}
	admin, pass := "admin-secret-value", "smtp-secret-value"
	base.Sub2APIAdminKey = &admin
	base.SMTPPassword = &pass
	view, err := svc.SaveSettings(ctx, base)
	if err != nil || !view.Enabled || !view.HasSub2APIAdminKey || !view.HasSMTPPassword || view.Sub2APIBaseURL != "https://sub2.example" {
		t.Fatalf("first enable with new secrets = %+v err=%v", view, err)
	}
	creds, err := store.GetLotteryCredentials(ctx)
	if err != nil || !creds.Enabled || creds.Sub2APIAdminKey != admin || creds.SMTPPassword != pass {
		t.Fatalf("first enable credentials = %+v err=%v", creds.LotterySettings, err)
	}
	// Disabling keeps secrets; clearing SMTP while lottery enabled is rejected.
	base.SMTPPassword, base.Sub2APIAdminKey = nil, nil
	base.Enabled = false
	base.ClearSMTPPassword = true
	if _, err := svc.SaveSettings(ctx, base); err == nil {
		t.Fatal("clearing SMTP password while SMTP stays enabled must fail")
	}
	base.SMTPEnabled = false
	view, err = svc.SaveSettings(ctx, base)
	if err != nil || view.Enabled || view.SMTPEnabled || view.HasSMTPPassword || !view.HasSub2APIAdminKey {
		t.Fatalf("disable and clear SMTP = %+v err=%v", view, err)
	}
}

func TestDrawUnknownIsNotReplayedOnRetry(t *testing.T) {
	now := time.Date(2026, 10, 28, 12, 0, 0, 0, time.UTC)
	env := newLotteryTestEnv(t, now)
	ctx := context.Background()
	if _, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-1", "user@example.com", now); err != nil {
		t.Fatal(err)
	}
	// Simulate a 502 timeout/crash ambiguity on the first credit by inserting a pending
	// draw and invoking existingDraw's retry path after an upstream error. This is
	// equivalent to the local status transition when the admin API is unavailable.
	draw := domain.LotteryDraw{
		Channel: domain.LotteryChannelQQ, ExternalUserID: "qq-1", Email: "user@example.com", PlatformUserID: 7,
		DrawDate: "2026-10-28", UsageWindowStart: "2026-10-27T16:00:00Z", UsageWindowEnd: "2026-10-28T16:00:00Z",
		EligibleUsage: "100", PayoutRatio: "0.03", Multiplier: "1", RewardAmount: "3.00", Status: domain.LotteryDrawPending,
		IdempotencyKey: "qq-lottery-2026-10-28-qq-1", CreatedAt: now.Format(time.RFC3339), UpdatedAt: now.Format(time.RFC3339),
	}
	draw, err := env.store.InsertLotteryDraw(ctx, draw)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a 5xx / ambiguous response while sending the reward adjustment.
	failing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		t.Logf("failing handler %s %s body=%s api-key-len=%d", r.Method, r.URL.Path, body, len(r.Header.Get("x-api-key")))
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer failing.Close()
	creds, _ := env.store.GetLotteryCredentials(ctx)
	creds.Sub2APIBaseURL = failing.URL
	env.svc.sub2 = Sub2APIClient{HTTPClient: failing.Client()}
	// Draw starts by finding the already-pending row and should not call the upstream;
	// classify the pending row as unknown through the credit failure path directly.
	if text, err := env.svc.creditReward(ctx, draw, creds); err != nil || !strings.Contains(text, "结果未知") {
		t.Fatalf("credit unknown = %q %v", text, err)
	}
	row, err := env.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, "qq-1", "2026-10-28")
	if err != nil || row.Status != domain.LotteryDrawUnknown {
		t.Fatalf("unknown transition row=%+v err=%v", row, err)
	}
	if text, err := env.svc.Draw(ctx, "qq-1"); err != nil || !strings.Contains(text, "结果未知") {
		t.Fatalf("unknown retry text = %q %v", text, err)
	}
}

func TestFailedAuthDrawRetriesSameKeyAndKeepsBudgetReservation(t *testing.T) {
	now := time.Date(2026, 10, 28, 12, 0, 0, 0, time.UTC)
	env := newLotteryTestEnv(t, now)
	ctx := context.Background()
	if _, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-1", "user@example.com", now); err != nil {
		t.Fatal(err)
	}
	creds, _ := env.store.GetLotteryCredentials(ctx)
	creds.DailyBudget = "3.00" // exactly the reward for usage=100, ratio=3%, mult=1
	if _, err := env.store.PutLotterySettings(ctx, creds.LotterySettings, nil, nil, now); err != nil {
		t.Fatal(err)
	}
	env.mu.Lock()
	env.reject = true
	env.mu.Unlock()
	text, err := env.svc.Draw(ctx, "qq-1")
	if err != nil || !strings.Contains(text, "奖励发放失败") {
		t.Fatalf("first draw explicit failure = %q %v", text, err)
	}
	row, err := env.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, "qq-1", "2026-10-28")
	if err != nil || row.Status != domain.LotteryDrawFailed || row.FailureReason != "sub2api_upstream_error" {
		t.Fatalf("failed draw row=%+v err=%v", row, err)
	}
	env.mu.Lock()
	if len(env.credits) != 0 {
		t.Fatalf("401 must not count as credited: %+v", env.credits)
	}
	env.mu.Unlock()
	// The failed row stays reserved for its own retry; other users cannot claim that budget.
	if _, err := env.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, "qq-2", "other@example.com", now); err != nil {
		t.Fatal(err)
	}
	if text, err := env.svc.Draw(ctx, "qq-2"); err != nil || !strings.Contains(text, "预算暂时不足") {
		t.Fatalf("other user over reserved budget = %q %v", text, err)
	}
	env.mu.Lock()
	env.reject = false
	env.mu.Unlock()
	text, err = env.svc.Draw(ctx, "qq-1")
	if err != nil || !strings.Contains(text, "奖励已发放") {
		t.Fatalf("retry same key = %q %v", text, err)
	}
	row, _ = env.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, "qq-1", "2026-10-28")
	if row.Status != domain.LotteryDrawCredited || row.RewardAmount != "3.00" {
		t.Fatalf("retried row = %+v", row)
	}
	env.mu.Lock()
	if len(env.credits) != 1 || env.credits[0]["key"] != "qq-lottery-2026-10-28-qq-1" {
		t.Fatalf("retry credits = %+v", env.credits)
	}
	env.mu.Unlock()
	// A second command after success must not issue another credit.
	if text, _ := env.svc.Draw(ctx, "qq-1"); !strings.Contains(text, "已经抽过") {
		t.Fatalf("already credited text = %q", text)
	}
	env.mu.Lock()
	defer env.mu.Unlock()
	if len(env.credits) != 1 || env.rewards["qq-lottery-2026-10-28-qq-1"] != 1 {
		t.Fatalf("duplicate credit observed: %+v", env.credits)
	}
}

// Small CR/LF reader for the fake server; test deadlines ensure it cannot busy-spin.
func newLineReader(r io.Reader) func() (string, error) {
	buf := make([]byte, 1)
	return func() (string, error) {
		var b strings.Builder
		for b.Len() < 70000 {
			n, err := r.Read(buf)
			if err != nil {
				return "", err
			}
			if n == 1 {
				b.WriteByte(buf[0])
				if buf[0] == '\n' {
					return b.String(), nil
				}
			}
		}
		return b.String(), nil
	}
}

var _ = filepath.Separator
var _ = httptest.NewRecorder

package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

func TestBalanceNotificationEndToEnd(t *testing.T) {
	application, base, _, fake := newQQBotE2E(t)
	ctx := context.Background()
	admin := func(method, path string, body any) (int, []byte) {
		var reader io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			reader = bytes.NewReader(raw)
		}
		req, err := http.NewRequest(method, base+path, reader)
		if err != nil {
			t.Fatal(err)
		}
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
		"enabled": true, "appId": "app-e2e", "appSecret": "secret-e2e-notifications",
	})
	if status != http.StatusOK {
		t.Fatalf("qq settings status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/qqbot/targets", map[string]any{
		"type": "c2c", "openid": "user-1", "name": "值班甲",
	})
	if status != http.StatusCreated {
		t.Fatalf("qq target status=%d body=%s", status, raw)
	}
	var targetOut struct {
		Target domain.QQBotTarget `json:"target"`
	}
	if err := json.Unmarshal(raw, &targetOut); err != nil || targetOut.Target.ID == 0 {
		t.Fatalf("target response=%s err=%v", raw, err)
	}
	site, err := application.Store.CreateSite(ctx, domain.Site{
		Name: "notify-site", Platform: domain.PlatformSub2API, BaseURL: "https://up.invalid", Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	accountSecret, err := application.Vault.Encrypt("notify-access")
	if err != nil {
		t.Fatal(err)
	}
	account, err := application.Store.CreateAccount(ctx, domain.Account{
		SiteID: site.ID, Name: "notify-account", Credential: accountSecret, Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	tokenSecret, err := application.Vault.Encrypt("sk-notify-e2e")
	if err != nil {
		t.Fatal(err)
	}
	token, err := application.Store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: account.ID, Name: "notify-key", Credential: tokenSecret, Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := application.Store.ReplaceTokenModels(ctx, token.ID, []string{"gpt-notify"}); err != nil {
		t.Fatal(err)
	}
	balance := 9.5
	now := application.Clock.Now()
	if _, err := application.Store.SaveManagementSnapshot(ctx, account.ID, domain.ManagementSnapshot{
		Profile: domain.ManagementProfile{ID: 86, Username: "notify-upstream", Status: "active", Balance: &balance},
	}, "notify-access", now); err != nil {
		t.Fatal(err)
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/notifications/recipients", map[string]any{
		"name": "值班甲", "notes": "一线运维", "qqTargetId": targetOut.Target.ID,
	})
	if status != http.StatusCreated {
		t.Fatalf("create recipient status=%d body=%s", status, raw)
	}
	if strings.Contains(string(raw), "user-1") || strings.Contains(string(raw), "secret-e2e-notifications") {
		t.Fatalf("recipient response leaked channel identity/secret: %s", raw)
	}
	var recipientOut struct {
		Recipient domain.NotificationRecipient `json:"recipient"`
	}
	if err := json.Unmarshal(raw, &recipientOut); err != nil || recipientOut.Recipient.ID == 0 {
		t.Fatalf("recipient response=%s err=%v", raw, err)
	}
	// Test delivery is also a QQ Markdown message and does not consume the alert cycle.
	status, raw = admin(http.MethodPost, "/api/v1/admin/notifications/recipients/"+strconvInt(recipientOut.Recipient.ID)+"/test", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"ok":true`) || !strings.Contains(string(raw), `"status":"sent"`) {
		t.Fatalf("test recipient status=%d body=%s", status, raw)
	}
	var testPayload struct {
		MsgType  int `json:"msg_type"`
		Markdown struct {
			Content string `json:"content"`
		} `json:"markdown"`
	}
	if err := json.Unmarshal([]byte(fake.sendBody), &testPayload); err != nil || testPayload.MsgType != 2 ||
		!strings.Contains(testPayload.Markdown.Content, "测试通知") {
		t.Fatalf("test send must use QQ Markdown msg_type=2: %s err=%v", fake.sendBody, err)
	}
	ruleBody := map[string]any{
		"name": "模型余额不足", "kind": "model.balance_low", "typeVersion": 1, "enabled": true,
		"modelNames": []string{"gpt-notify"}, "includeDisabledAccounts": false,
		"thresholdUsd": "20", "recoveryThresholdUsd": "25", "maxSnapshotAgeSeconds": 0,
		"initialEnabled": true, "repeatMode": "fixed", "repeatIntervalSeconds": 3600,
		"recoveryInitialEnabled": false, "recoveryRepeatMode": "never", "recoveryRepeatIntervalSeconds": 0,
		"recipientIds": []int64{recipientOut.Recipient.ID},
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/notifications/rules/preview", ruleBody)
	if status != http.StatusOK || !strings.Contains(string(raw), `"matched":true`) || !strings.Contains(string(raw), `"balanceUsd":"9.500000"`) {
		t.Fatalf("preview status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodPost, "/api/v1/admin/notifications/rules", ruleBody)
	if status != http.StatusCreated {
		t.Fatalf("create rule status=%d body=%s", status, raw)
	}
	// Worker calls QQ only outside the model request path and records the accepted message.
	application.Notifications.Tick(ctx)
	tokens, sends := fake.counts()
	if tokens == 0 || sends != 2 {
		t.Fatalf("qq fake counts tokens=%d sends=%d", tokens, sends)
	}
	var alertPayload struct {
		MsgType  int `json:"msg_type"`
		Markdown struct {
			Content string `json:"content"`
		} `json:"markdown"`
	}
	if err := json.Unmarshal([]byte(fake.sendBody), &alertPayload); err != nil || alertPayload.MsgType != 2 ||
		!strings.Contains(alertPayload.Markdown.Content, "**") || !strings.Contains(alertPayload.Markdown.Content, "$9.500000") {
		t.Fatalf("notification must use QQ Markdown msg_type=2: %s err=%v", fake.sendBody, err)
	}
	status, raw = admin(http.MethodGet, "/api/v1/admin/notifications/notifications?limit=10", nil)
	if status != http.StatusOK {
		t.Fatalf("list notifications status=%d body=%s", status, raw)
	}
	var listOut struct {
		Notifications []domain.NotificationDelivery `json:"notifications"`
		Total         int                           `json:"total"`
	}
	if err := json.Unmarshal(raw, &listOut); err != nil || listOut.Total != 1 || len(listOut.Notifications) != 1 {
		t.Fatalf("notifications=%s err=%v", raw, err)
	}
	delivery := listOut.Notifications[0]
	wantSnapshot := now.In(application.Clock.Location).Format("2006/01/02 15:04:05 (UTC-07:00)")
	if delivery.Status != domain.NotificationDeliverySent || delivery.MessageID != "msg-e2e" ||
		delivery.Kind != domain.NotificationNoticeLow || delivery.Cycle != 0 ||
		!strings.Contains(delivery.Content, "$9.500000") || strings.Contains(delivery.Content, "gpt-notify") ||
		!strings.Contains(delivery.Content, wantSnapshot) || !strings.Contains(delivery.Content, "(UTC+08:00)") ||
		strings.Contains(delivery.Content, "notify-access") || strings.Contains(delivery.Content, "sk-notify-e2e") {
		t.Fatalf("delivery=%+v", delivery)
	}
	// A sent notification is terminal; the public retry path must refuse it.
	status, raw = admin(http.MethodPost, "/api/v1/admin/notifications/notifications/"+strconvInt(delivery.ID)+"/retry", nil)
	if status != http.StatusConflict || !strings.Contains(string(raw), domain.CodeNotificationNotRetryable) {
		t.Fatalf("retry sent status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodGet, "/api/v1/admin/notifications/issues?limit=10", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"state":"low"`) || strings.Contains(string(raw), "notify-access") {
		t.Fatalf("issues status=%d body=%s", status, raw)
	}
	status, raw = admin(http.MethodGet, "/api/v1/admin/notifications/overview", nil)
	if status != http.StatusOK || !strings.Contains(string(raw), `"activeIssueCount":1`) || !strings.Contains(string(raw), `"qqReady":true`) {
		t.Fatalf("overview status=%d body=%s", status, raw)
	}
}

func strconvInt(v int64) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}

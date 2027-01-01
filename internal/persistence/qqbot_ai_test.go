package persistence

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

func TestQQBotLLMSettingsEncryptedAndPreserved(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	appSecret := "app-secret"
	customKey := "sk-custom-secret"
	saved, err := store.PutQQBotSettingsWithLLM(ctx, domain.QQBotSettings{
		Enabled: true, AppID: "app-1",
		LLMEnabled: true, LLMBaseURL: "https://metapi.trovebox.online/v1", LLMKeySource: domain.QQBotLLMKeySourceCustom,
		LLMDefaultModel: "gpt-test", LLMHistoryTurns: 4,
	}, &appSecret, &customKey)
	if err != nil {
		t.Fatalf("put settings: %v", err)
	}
	if !saved.LLMEnabled || !saved.HasLLMApiKey || saved.LLMBaseURL != "https://metapi.trovebox.online/v1" ||
		saved.LLMKeySource != domain.QQBotLLMKeySourceCustom || saved.LLMDefaultModel != "gpt-test" || saved.LLMHistoryTurns != 4 {
		t.Fatalf("saved = %+v", saved)
	}
	creds, err := store.GetQQBotCredentials(ctx)
	if err != nil || creds.LLMDefaultModel != "gpt-test" || creds.LLMHistoryTurns != 4 {
		t.Fatalf("credentials = %+v err=%v", creds, err)
	}
	plainKey, err := store.GetQQBotLLMApiKey(ctx)
	if err != nil || plainKey != customKey {
		t.Fatalf("llm api key = %q err=%v", plainKey, err)
	}
	var cipher string
	if err := store.db.QueryRow(`SELECT llm_api_key FROM qqbot_settings WHERE id=1`).Scan(&cipher); err != nil {
		t.Fatal(err)
	}
	if cipher == "" || cipher == customKey || strings.Contains(cipher, customKey) {
		t.Fatalf("llm api key must be encrypted, got %q", cipher)
	}
	// 不传 llmAPIKey 时保留旧密文；其他 LLM 字段可更新。
	updated, err := store.PutQQBotSettingsWithLLM(ctx, domain.QQBotSettings{
		Enabled: true, AppID: "app-1", LLMEnabled: false, LLMBaseURL: "https://example.com/v1",
		LLMKeySource: domain.QQBotLLMKeySourceCustom, LLMDefaultModel: "gpt-other", LLMHistoryTurns: 6,
	}, nil, nil)
	if err != nil || !updated.HasLLMApiKey || updated.LLMEnabled {
		t.Fatalf("partial update = %+v err=%v", updated, err)
	}
	plainKey, err = store.GetQQBotLLMApiKey(ctx)
	if err != nil || plainKey != customKey {
		t.Fatalf("preserved key = %q err=%v", plainKey, err)
	}
	// 空串表示清除自定义 Key。
	empty := ""
	cleared, err := store.PutQQBotSettingsWithLLM(ctx, domain.QQBotSettings{Enabled: true, AppID: "app-1", LLMKeySource: domain.QQBotLLMKeySourceDownstream, LLMHistoryTurns: 6}, nil, &empty)
	if err != nil || cleared.HasLLMApiKey {
		t.Fatalf("cleared = %+v err=%v", cleared, err)
	}
	if _, err := store.GetQQBotLLMApiKey(ctx); !errors.Is(err, ErrSecretUnavailable) {
		t.Fatalf("cleared llm api key err=%v, want ErrSecretUnavailable", err)
	}
}

func TestQQBotAIReplyQueueDedupeAndHistory(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	event := domain.QQBotEvent{
		EventID: "evt-1", EventType: "C2C_MESSAGE_CREATE", MessageID: "in-1", UserOpenID: "user-1",
		Content: "hello", OccurredAt: "2027-01-01T00:00:00Z", ReceivedAt: "2027-01-01T00:00:01Z",
	}
	target := &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: "user-1", Name: "Alice"}
	inserted, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true)
	if err != nil || !inserted {
		t.Fatalf("record inserted=%v err=%v", inserted, err)
	}
	again, err := store.RecordQQBotEventWithAIReply(ctx, event, target, true)
	if err != nil || again {
		t.Fatalf("duplicate inserted=%v err=%v", again, err)
	}
	job, err := store.GetQQBotAIReplyByEventID(ctx, "evt-1")
	if err != nil || job.Status != domain.QQBotAIReplyPending || job.InboundMessageID != "in-1" {
		t.Fatalf("job = %+v err=%v", job, err)
	}
	claimed, ok, err := store.ClaimQQBotAIReply(ctx)
	if err != nil || !ok || claimed.ID != job.ID || claimed.Status != domain.QQBotAIReplySending {
		t.Fatalf("claim = %+v ok=%v err=%v", claimed, ok, err)
	}
	if _, ok, err := store.ClaimQQBotAIReply(ctx); err != nil || ok {
		t.Fatalf("second claim ok=%v err=%v", ok, err)
	}
	if err := store.FinishQQBotAIReply(ctx, job.ID, domain.QQBotAIReplySent, "", "", false, "2027-01-01T00:00:02Z", 120); err != nil {
		t.Fatal(err)
	}
	job, _ = store.GetQQBotAIReplyByEventID(ctx, "evt-1")
	if job.Status != domain.QQBotAIReplySent || job.SentAt == "" || job.DurationMS != 120 {
		t.Fatalf("finished = %+v", job)
	}
	// 每目标只保留最近 N 条；历史按旧到新返回。
	for i := 0; i < 3; i++ {
		if err := store.SaveQQBotAITurn(ctx, domain.QQBotTargetC2C, "user-1", "q"+string(rune('1'+i)), "a"+string(rune('1'+i)), 4); err != nil {
			t.Fatal(err)
		}
	}
	history, err := store.ListQQBotAIMessages(ctx, domain.QQBotTargetC2C, "user-1", 10)
	if err != nil || len(history) != 4 {
		t.Fatalf("history len=%d err=%v", len(history), err)
	}
	if history[0].Content != "q2" || history[3].Content != "a3" {
		t.Fatalf("history = %+v", history)
	}
	// 遗留 sending 启动恢复为 unknown，不能再次领取。
	event2 := event
	event2.EventID = "evt-2"
	event2.MessageID = "in-2"
	if _, err := store.RecordQQBotEventWithAIReply(ctx, event2, target, true); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := store.ClaimQQBotAIReply(ctx); err != nil || !ok {
		t.Fatalf("claim second ok=%v err=%v", ok, err)
	}
	if err := store.RecoverQQBotAIReplySending(ctx); err != nil {
		t.Fatal(err)
	}
	recovered, _ := store.GetQQBotAIReplyByEventID(ctx, "evt-2")
	if recovered.Status != domain.QQBotAIReplyUnknown || recovered.ErrorCode != domain.CodeQQBotLLMReplyFailed {
		t.Fatalf("recovered = %+v", recovered)
	}
	if _, ok, err := store.ClaimQQBotAIReply(ctx); err != nil || ok {
		t.Fatalf("recovered job must not be claimable: ok=%v err=%v", ok, err)
	}
}

func TestQQBotAIReplyEligibility(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	c2cTarget := &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: "user-1"}
	groupTarget := &domain.QQBotTargetCandidate{Type: domain.QQBotTargetGroup, OpenID: "group-1"}
	base := domain.QQBotEvent{
		EventType: "C2C_MESSAGE_CREATE", MessageID: "in-1", UserOpenID: "user-1",
		Content: "hello", OccurredAt: "2027-01-01T00:00:00Z", ReceivedAt: "2027-01-01T00:00:01Z",
	}
	for _, tc := range []struct {
		name    string
		event   domain.QQBotEvent
		target  *domain.QQBotTargetCandidate
		aiReply bool
		wantJob bool
	}{
		{"disabled", base, c2cTarget, false, false},
		{"empty content", func() domain.QQBotEvent { e := base; e.Content = "  "; return e }(), c2cTarget, true, false},
		{"missing message id", func() domain.QQBotEvent { e := base; e.MessageID = ""; return e }(), c2cTarget, true, false},
		{"group all message", func() domain.QQBotEvent {
			e := base
			e.EventType = "GROUP_MESSAGE_CREATE"
			e.UserOpenID = ""
			e.GroupOpenID = "group-1"
			return e
		}(), groupTarget, true, false},
		{"c2c enabled", base, c2cTarget, true, true},
		{"group at enabled", func() domain.QQBotEvent {
			e := base
			e.EventType = "GROUP_AT_MESSAGE_CREATE"
			e.UserOpenID = ""
			e.GroupOpenID = "group-1"
			return e
		}(), groupTarget, true, true},
	} {
		event := tc.event
		event.EventID = "evt-" + strings.ReplaceAll(tc.name, " ", "-")
		if _, err := store.RecordQQBotEventWithAIReply(ctx, event, tc.target, tc.aiReply); err != nil {
			t.Fatalf("%s: record: %v", tc.name, err)
		}
		_, err := store.GetQQBotAIReplyByEventID(ctx, event.EventID)
		if tc.wantJob && err != nil {
			t.Fatalf("%s: expected job, err=%v", tc.name, err)
		}
		if !tc.wantJob && !errors.Is(err, ErrNotFound) {
			t.Fatalf("%s: expected no job, err=%v", tc.name, err)
		}
	}
}

func TestQQBotOldSettingsMigrationAddsLLMColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`
		CREATE TABLE qqbot_settings (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			enabled INTEGER NOT NULL DEFAULT 0,
			app_id TEXT NOT NULL DEFAULT '',
			app_secret TEXT NOT NULL DEFAULT '',
			callback_url TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);
		INSERT INTO qqbot_settings(id, enabled, app_id, app_secret, callback_url, updated_at)
		VALUES(1, 0, 'old-app', '', '', '2027-01-01T00:00:00Z');`); err != nil {
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer store.Close()
	settings, err := store.GetQQBotSettings(context.Background())
	if err != nil || settings.AppID != "old-app" || settings.LLMEnabled || settings.LLMHistoryTurns != domain.QQBotLLMHistoryDefault || settings.LLMKeySource != domain.QQBotLLMKeySourceDownstream {
		t.Fatalf("migrated settings = %+v err=%v", settings, err)
	}
	for _, col := range []string{"llm_enabled", "llm_base_url", "llm_key_source", "llm_downstream_key_id", "llm_api_key", "llm_default_model", "llm_history_turns"} {
		var found int
		if err := store.db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('qqbot_settings') WHERE name=?`, col).Scan(&found); err != nil || found != 1 {
			t.Fatalf("column %s found=%d err=%v", col, found, err)
		}
	}
}

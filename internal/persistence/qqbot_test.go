package persistence

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/secure"
)

func openQQBotStore(t *testing.T) (*Store, *secure.Vault) {
	t.Helper()
	dir := t.TempDir()
	store, err := Open(filepath.Join(dir, "qqbot.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatalf("open vault: %v", err)
	}
	store.SetVault(vault)
	return store, vault
}

func TestQQBotSettingsEncryptedAndSecretNotExposed(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()

	initial, err := store.GetQQBotSettings(ctx)
	if err != nil || initial.Enabled || initial.AppID != "" || initial.HasAppSecret {
		t.Fatalf("initial settings = %+v, err=%v", initial, err)
	}
	secret := "app-secret-plain"
	saved, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{
		Enabled: true, AppID: "app-1", CallbackURL: "https://example.com/qqbot/callback",
	}, &secret)
	if err != nil {
		t.Fatalf("put settings: %v", err)
	}
	if !saved.Enabled || saved.AppID != "app-1" || !saved.HasAppSecret || saved.CallbackURL != "https://example.com/qqbot/callback" {
		t.Fatalf("saved settings = %+v", saved)
	}
	creds, err := store.GetQQBotCredentials(ctx)
	if err != nil || creds.AppSecret != secret || creds.AppID != "app-1" {
		t.Fatalf("credentials = %+v, err=%v", creds, err)
	}
	var cipher string
	if err := store.db.QueryRow(`SELECT app_secret FROM qqbot_settings WHERE id=1`).Scan(&cipher); err != nil {
		t.Fatalf("read cipher: %v", err)
	}
	if cipher == "" || cipher == secret {
		t.Fatalf("app secret must be stored encrypted, got %q", cipher)
	}
	// 不传 appSecret 时保留旧密文。
	updated, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{Enabled: false, AppID: "app-2", CallbackURL: ""}, nil)
	if err != nil || updated.AppID != "app-2" || !updated.HasAppSecret || updated.Enabled {
		t.Fatalf("partial update = %+v, err=%v", updated, err)
	}
	creds, err = store.GetQQBotCredentials(ctx)
	if err != nil || creds.AppSecret != secret {
		t.Fatalf("preserved secret = %+v, err=%v", creds, err)
	}
	// 新 secret 覆盖旧密文。
	next := "app-secret-2"
	if _, err := store.PutQQBotSettings(ctx, domain.QQBotSettings{Enabled: true, AppID: "app-2"}, &next); err != nil {
		t.Fatalf("rotate secret: %v", err)
	}
	creds, err = store.GetQQBotCredentials(ctx)
	if err != nil || creds.AppSecret != next {
		t.Fatalf("rotated secret = %+v, err=%v", creds, err)
	}
}

func TestQQBotTargetsCRUDAndDuplicate(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	target, err := store.CreateQQBotTarget(ctx, domain.QQBotTarget{
		Type: domain.QQBotTargetC2C, OpenID: "user-1", Name: "Alice", Enabled: true,
	})
	if err != nil || target.ID == 0 || target.Source != domain.QQBotTargetSourceManual {
		t.Fatalf("create target = %+v, err=%v", target, err)
	}
	if _, err := store.CreateQQBotTarget(ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "user-1", Enabled: true}); !errors.Is(err, ErrDuplicate) {
		t.Fatalf("duplicate err = %v, want ErrDuplicate", err)
	}
	updated, err := store.UpdateQQBotTarget(ctx, target.ID, "Alice 2", false)
	if err != nil || updated.Name != "Alice 2" || updated.Enabled {
		t.Fatalf("update target = %+v, err=%v", updated, err)
	}
	list, err := store.ListQQBotTargets(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list targets = %+v, err=%v", list, err)
	}
	if err := store.DeleteQQBotTarget(ctx, target.ID); err != nil {
		t.Fatalf("delete target: %v", err)
	}
	if _, err := store.GetQQBotTarget(ctx, target.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get deleted target err = %v, want ErrNotFound", err)
	}
}

func TestQQBotEventsDedupTargetUpsertAndDetail(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	event := domain.QQBotEvent{
		EventID: "evt-1", EventType: "C2C_MESSAGE_CREATE", MessageID: "msg-1",
		UserOpenID: "user-1", Content: "hello", OccurredAt: now.Format(time.RFC3339Nano),
		ReceivedAt: now.Format(time.RFC3339Nano), Payload: []byte(`{"id":"evt-1"}`),
	}
	target := &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: "user-1", Name: "Alice"}
	inserted, err := store.RecordQQBotEvent(ctx, event, target)
	if err != nil || !inserted {
		t.Fatalf("record event inserted=%v err=%v", inserted, err)
	}
	// 重复 event_id 不新增、不覆盖目标。
	event.Content = "changed"
	inserted, err = store.RecordQQBotEvent(ctx, event, target)
	if err != nil || inserted {
		t.Fatalf("duplicate event inserted=%v err=%v", inserted, err)
	}
	events, err := store.ListQQBotEvents(ctx, 10)
	if err != nil || len(events) != 1 || events[0].Content != "hello" || len(events[0].Payload) != 0 {
		t.Fatalf("events = %+v, err=%v", events, err)
	}
	detail, err := store.GetQQBotEvent(ctx, events[0].ID)
	if err != nil || string(detail.Payload) != `{"id":"evt-1"}` {
		t.Fatalf("detail = %+v, err=%v", detail, err)
	}
	targets, err := store.ListQQBotTargets(ctx)
	if err != nil || len(targets) != 1 || targets[0].OpenID != "user-1" || targets[0].Name != "Alice" || targets[0].Source != domain.QQBotTargetSourceEvent {
		t.Fatalf("auto target = %+v, err=%v", targets, err)
	}
	// 事件自动登记不覆盖人工名称。
	if _, err := store.UpdateQQBotTarget(ctx, targets[0].ID, "Ops Alice", true); err != nil {
		t.Fatalf("rename target: %v", err)
	}
	event.EventID = "evt-2"
	event.Content = "again"
	if _, err := store.RecordQQBotEvent(ctx, event, target); err != nil {
		t.Fatalf("record second event: %v", err)
	}
	targets, _ = store.ListQQBotTargets(ctx)
	if len(targets) != 1 || targets[0].Name != "Ops Alice" {
		t.Fatalf("auto target overwrote manual name: %+v", targets)
	}
	// 群事件自动登记 group 目标。
	groupEvent := domain.QQBotEvent{
		EventID: "evt-3", EventType: "GROUP_AT_MESSAGE_CREATE", MessageID: "msg-2",
		UserOpenID: "member-1", GroupOpenID: "group-1", Content: "hi",
		OccurredAt: now.Format(time.RFC3339Nano), ReceivedAt: now.Format(time.RFC3339Nano), Payload: []byte(`{}`),
	}
	if _, err := store.RecordQQBotEvent(ctx, groupEvent, &domain.QQBotTargetCandidate{Type: domain.QQBotTargetGroup, OpenID: "group-1"}); err != nil {
		t.Fatalf("record group event: %v", err)
	}
	targets, _ = store.ListQQBotTargets(ctx)
	if len(targets) != 2 {
		t.Fatalf("targets after group event = %+v", targets)
	}
}

func TestQQBotDeliveriesStatsAndRetention(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	old := now.Add(-40 * 24 * time.Hour)
	if _, err := store.RecordQQBotEvent(ctx, domain.QQBotEvent{
		EventID: "old-evt", EventType: "C2C_MESSAGE_CREATE", ReceivedAt: old.Format(time.RFC3339Nano),
		OccurredAt: old.Format(time.RFC3339Nano), Payload: []byte(`{}`),
	}, nil); err != nil {
		t.Fatalf("record old event: %v", err)
	}
	if _, err := store.RecordQQBotEvent(ctx, domain.QQBotEvent{
		EventID: "new-evt", EventType: "C2C_MESSAGE_CREATE", ReceivedAt: now.Format(time.RFC3339Nano),
		OccurredAt: now.Format(time.RFC3339Nano), Payload: []byte(`{}`),
	}, nil); err != nil {
		t.Fatalf("record new event: %v", err)
	}
	if _, err := store.InsertQQBotDelivery(ctx, domain.QQBotDelivery{
		TargetID: 1, TargetType: domain.QQBotTargetC2C, OpenID: "u", Status: domain.QQBotDeliverySent,
		Kind: domain.QQBotDeliveryKindManual, Content: "hi", CreatedAt: now.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("insert sent delivery: %v", err)
	}
	if _, err := store.InsertQQBotDelivery(ctx, domain.QQBotDelivery{
		TargetID: 1, TargetType: domain.QQBotTargetC2C, OpenID: "u", Status: domain.QQBotDeliveryFailed,
		ErrorCode: domain.CodeQQBotSendFailed, Kind: domain.QQBotDeliveryKindManual, Content: "hi",
		CreatedAt: old.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("insert old failed delivery: %v", err)
	}
	stats, err := store.QQBotStats(ctx)
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	if stats.EventCount != 2 || stats.DeliveryCount != 2 || stats.FailedDeliveryCount != 1 || stats.LastEventAt == "" || stats.LastDeliveryStatus != domain.QQBotDeliverySent {
		t.Fatalf("stats = %+v", stats)
	}
	deliveries, err := store.ListQQBotDeliveries(ctx, 10)
	if err != nil || len(deliveries) != 2 || deliveries[0].Status != domain.QQBotDeliverySent {
		t.Fatalf("deliveries = %+v, err=%v", deliveries, err)
	}
	cutoff := now.Add(-30 * 24 * time.Hour)
	eventsDeleted, deliveriesDeleted, err := store.DeleteQQBotDataBefore(ctx, cutoff)
	if err != nil || eventsDeleted != 1 || deliveriesDeleted != 1 {
		t.Fatalf("prune events=%d deliveries=%d err=%v", eventsDeleted, deliveriesDeleted, err)
	}
	stats, _ = store.QQBotStats(ctx)
	if stats.EventCount != 1 || stats.DeliveryCount != 1 {
		t.Fatalf("stats after prune = %+v", stats)
	}
}

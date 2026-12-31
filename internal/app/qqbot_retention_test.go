package app

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/config"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/secure"
)

// FR-QQ-006 / DEC-055：QQ 事件与发送记录按保留期清理；目标/设置不清理。
func TestQQBotRetentionPrune(t *testing.T) {
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "qqbot.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	vault, err := secure.Open(dir)
	if err != nil {
		t.Fatalf("open vault: %v", err)
	}
	store.SetVault(vault)
	ctx := context.Background()
	now := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	old := now.Add(-40 * 24 * time.Hour)
	if _, err := store.RecordQQBotEvent(ctx, domain.QQBotEvent{
		EventID: "old-evt", EventType: "C2C_MESSAGE_CREATE", OccurredAt: old.Format(time.RFC3339Nano),
		ReceivedAt: old.Format(time.RFC3339Nano), Payload: []byte(`{}`),
	}, nil); err != nil {
		t.Fatalf("record old event: %v", err)
	}
	if _, err := store.RecordQQBotEvent(ctx, domain.QQBotEvent{
		EventID: "new-evt", EventType: "C2C_MESSAGE_CREATE", OccurredAt: now.Format(time.RFC3339Nano),
		ReceivedAt: now.Format(time.RFC3339Nano), Payload: []byte(`{}`),
	}, nil); err != nil {
		t.Fatalf("record new event: %v", err)
	}
	if _, err := store.InsertQQBotDelivery(ctx, domain.QQBotDelivery{
		TargetID: 1, TargetType: domain.QQBotTargetC2C, OpenID: "u", Status: domain.QQBotDeliveryFailed,
		Kind: domain.QQBotDeliveryKindManual, Content: "old", CreatedAt: old.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("insert old delivery: %v", err)
	}
	if _, err := store.InsertQQBotDelivery(ctx, domain.QQBotDelivery{
		TargetID: 1, TargetType: domain.QQBotTargetC2C, OpenID: "u", Status: domain.QQBotDeliverySent,
		Kind: domain.QQBotDeliveryKindManual, Content: "new", CreatedAt: now.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("insert new delivery: %v", err)
	}
	application := &App{
		Store:  store,
		Config: config.Config{QQBotRetentionDays: 30},
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	application.pruneQQBotDataOnce(ctx, now)
	stats, err := store.QQBotStats(ctx)
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	if stats.EventCount != 1 || stats.DeliveryCount != 1 {
		t.Fatalf("after prune stats = %+v", stats)
	}
	// 保留期为 0 时不清理（测试/禁用路径的安全行为）。
	application.Config.QQBotRetentionDays = 0
	application.pruneQQBotDataOnce(ctx, now.Add(48*time.Hour))
	stats, _ = store.QQBotStats(ctx)
	if stats.EventCount != 1 || stats.DeliveryCount != 1 {
		t.Fatalf("disabled retention changed stats = %+v", stats)
	}
}

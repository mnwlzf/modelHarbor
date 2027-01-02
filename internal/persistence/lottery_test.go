package persistence

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestLotterySettingsSecretsPersistedEncryptedAndOnlyClearedExplicitly(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(filepath.Join(dir, "lottery.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	if _, err := store.PutLotterySettings(ctx, domain.LotterySettings{}, strPtr("admin"), strPtr("smtp"), time.Now()); err == nil {
		t.Fatalf("secret write without vault must fail: %v", err)
	}
	sealed, err := store.encrypt("x")
	if err == nil || strings.Contains(sealed, "x") {
		t.Fatalf("unexpected encryption without vault: %q %v", sealed, err)
	}
}

func strPtr(s string) *string { return &s }

func TestLotterySchemaDefaultsAndSettingsPersistence(t *testing.T) {
	store, vault := openQQBotStore(t)
	ctx := context.Background()
	settings, err := store.GetLotterySettings(ctx)
	if err != nil || settings.Enabled || settings.MinUsageDaily != "10.0000000000" || settings.PayoutRatioPercent != "3.0000" ||
		settings.MultiplierMin != "0.8000" || settings.MultiplierMax != "1.2000" || settings.MaxReward != "5.0000" ||
		settings.DailyBudget != "50.0000" || settings.SMTPPort != 465 || !settings.SMTPUseTLS ||
		settings.HasSub2APIAdminKey || settings.HasSMTPPassword {
		t.Fatalf("defaults = %+v err=%v", settings, err)
	}
	admin, pass := "sub2admin-secret", "smtp-secret"
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	base := domain.LotterySettings{Enabled: true, Sub2APIBaseURL: "https://sub2.example", SMTPEnabled: true, SMTPHost: "smtp.example",
		SMTPPort: 587, SMTPUsername: "u", SMTPFrom: "a@example.com", SMTPFromName: "MH", SMTPUseTLS: false,
		MinUsageDaily: "2.0000000000", PayoutRatio: "0.10000000", PayoutRatioPercent: "10.0000", MultiplierMin: "0.1", MultiplierMax: "2", MaxReward: "7", DailyBudget: "100"}
	if _, err := store.PutLotterySettings(ctx, base, &admin, &pass, now); err != nil {
		t.Fatal(err)
	}
	var adminCipher, smtpCipher string
	if err := store.db.QueryRowContext(ctx, `SELECT sub2api_admin_key, smtp_password FROM lottery_settings WHERE id=1`).Scan(&adminCipher, &smtpCipher); err != nil {
		t.Fatal(err)
	}
	if adminCipher == "" || adminCipher == admin || strings.Contains(adminCipher, "secret") || smtpCipher == "" || smtpCipher == pass || strings.Contains(smtpCipher, "secret") {
		t.Fatalf("secrets must be encrypted at rest: %q / %q", adminCipher, smtpCipher)
	}
	public, err := store.GetLotterySettings(ctx)
	if err != nil || !public.HasSub2APIAdminKey || !public.HasSMTPPassword || public.UpdatedAt != "2026-01-02T03:04:05Z" {
		t.Fatalf("display = %+v err=%v", public, err)
	}
	creds, err := store.GetLotteryCredentials(ctx)
	if err != nil || creds.Sub2APIAdminKey != admin || creds.SMTPPassword != pass || creds.PayoutRatio != "0.10000000" {
		t.Fatalf("decrypted = %+v err=%v", creds.LotterySettings, err)
	}
	base.DailyBudget = "120"
	updated, err := store.PutLotterySettings(ctx, base, nil, nil, now.Add(time.Minute))
	if err != nil || !updated.HasSub2APIAdminKey || !updated.HasSMTPPassword {
		t.Fatalf("nil preserves secrets: %+v %v", updated, err)
	}
	creds, _ = store.GetLotteryCredentials(ctx)
	if creds.Sub2APIAdminKey != admin || creds.SMTPPassword != pass || creds.DailyBudget != "120" {
		t.Fatalf("preserved credentials = %+v", creds.LotterySettings)
	}
	empty := ""
	cleared, err := store.PutLotterySettings(ctx, base, &empty, &empty, now.Add(2*time.Minute))
	if err != nil || cleared.HasSub2APIAdminKey || cleared.HasSMTPPassword || cleared.Sub2APIBaseURL != "https://sub2.example" {
		t.Fatalf("explicit clear = %+v %v", cleared, err)
	}
	if _, err := store.GetLotteryCredentials(ctx); err != nil {
		t.Fatalf("credentials after clear: %v", err)
	}
	// Encrypted secrets round-trip inside the same store before the final disk reopen.
	if _, err := store.PutLotterySettings(ctx, base, &admin, &pass, now.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if creds, err = store.GetLotteryCredentials(ctx); err != nil || creds.Sub2APIAdminKey != admin || creds.SMTPPassword != pass || creds.DailyBudget != "120" {
		t.Fatalf("reloaded credentials = %+v err=%v", creds.LotterySettings, err)
	}
	// A fresh store restores the persisted config and ciphertext from disk after close.
	_ = store.Close()
	reopened, err := Open(store.path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopened.SetVault(vault)
	if got, err := reopened.GetLotterySettings(ctx); err != nil || got.DailyBudget != "120" || got.PayoutRatioPercent != "10.0000" || got.Sub2APIBaseURL != "https://sub2.example" {
		t.Fatalf("reopened = %+v %v", got, err)
	}
	if creds, err := reopened.GetLotteryCredentials(ctx); err != nil || creds.Sub2APIAdminKey != admin || creds.SMTPPassword != pass {
		t.Fatalf("reopened credentials = %+v err=%v", creds.LotterySettings, err)
	}
}

func TestLotteryBindingDrawAndCommandPersistenceInvariants(t *testing.T) {
	store, _ := openQQBotStore(t)
	ctx := context.Background()
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	first, err := store.UpsertLotteryBinding(ctx, "qq", "user-1", "a@example.com", now)
	if err != nil || first.ID == 0 || first.Email != "a@example.com" {
		t.Fatalf("upsert = %+v %v", first, err)
	}
	if _, err := store.UpsertLotteryBinding(ctx, "qq", "user-2", "A@Example.com", now); !errors.Is(err, ErrDuplicate) {
		t.Fatalf("dup email err=%v", err)
	}
	if updated, err := store.UpsertLotteryBinding(ctx, "qq", "user-1", "b@example.com", now); err != nil || updated.Email != "b@example.com" {
		t.Fatalf("replace own binding = %+v %v", updated, err)
	}
	if _, err := store.GetLotteryBindingByEmail(ctx, "qq", "B@example.com"); err != nil {
		t.Fatalf("case insensitive email lookup: %v", err)
	}
	if _, err := store.GetLotteryBindingByUser(ctx, "qq", "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing binding=%v", err)
	}
	if err := store.PutLotteryVerification(ctx, "qq", "user-1", "a@example.com", "salt", "hash", now.Add(5*time.Minute), now); err != nil {
		t.Fatal(err)
	}
	firstV, err := store.GetLotteryVerification(ctx, "qq", "user-1")
	if err != nil || firstV.Attempts != 0 || firstV.ExpiresAt != "2026-01-02T03:09:05Z" {
		t.Fatalf("verification = %+v %v", firstV, err)
	}
	if err := store.IncrementLotteryVerificationAttempts(ctx, firstV.ID, 2, now); err != nil {
		t.Fatal(err)
	}
	if err := store.PutLotteryVerification(ctx, "qq", "user-1", "b@example.com", "salt2", "hash2", now.Add(5*time.Minute), now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	replaced, _ := store.GetLotteryVerification(ctx, "qq", "user-1")
	if replaced.Attempts != 0 || replaced.Email != "b@example.com" || replaced.CodeHash != "hash2" {
		t.Fatalf("new code must overwrite and reset attempts: %+v", replaced)
	}
	if err := store.DeleteLotteryVerification(ctx, replaced.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetLotteryVerification(ctx, "qq", "user-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted verification err=%v", err)
	}

	// Atomic rate limits: 60s per user, 5/hour per user and per email.
	for i := 0; i < 5; i++ {
		at := now.Add(time.Duration(i*61) * time.Second)
		if wait, err := store.ReserveLotteryVerificationSend(ctx, "qq", "user-9", "limit@example.com", at); err != nil || wait != 0 {
			t.Fatalf("send #%d = %d %v", i, wait, err)
		}
	}
	// Check the rolling-hour windows at the last send's instant (the test's monotonic clock
	// advanced across those sends; production requests always pass current time).
	if wait, err := store.ReserveLotteryVerificationSend(ctx, "qq", "other-user", "LIMIT@example.com", now.Add(4*time.Minute+30*time.Second)); !errors.Is(err, ErrRateLimited) || wait != 0 {
		t.Fatalf("email hourly cap = %d %v", wait, err)
	}
	if wait, err := store.ReserveLotteryVerificationSend(ctx, "qq", "user-9", "new-email@example.com", now.Add(4*time.Minute+30*time.Second)); !errors.Is(err, ErrRateLimited) || wait < 1 {
		t.Fatalf("cooldown = %d %v", wait, err)
	}
	if _, err := store.ReserveLotteryVerificationSend(ctx, "qq", "user-9", "new-email@example.com", now.Add(5*time.Minute)); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("user hourly cap = %v", err)
	}
	// The 5 test sends were held at 03:04:05Z..03:08:09Z. At 03:09:05Z the rolling-hour
	// bucket is still full; after 04:04:05Z the first send has aged out of the hour.
	if _, err := store.ReserveLotteryVerificationSend(ctx, "qq", "user-9", "new-email@example.com", now.Add(55*time.Minute)); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("within rolling hour: %v", err)
	}
	if _, err := store.ReserveLotteryVerificationSend(ctx, "qq", "user-9", "new-email@example.com", now.Add(61*time.Minute)); err != nil {
		t.Fatalf("next hour bucket: %v", err)
	}

	draw := domain.LotteryDraw{Channel: "qq", ExternalUserID: "user-1", Email: "b@example.com", PlatformUserID: 7, DrawDate: "2026-01-02",
		UsageWindowStart: "2026-01-01T00:00:00Z", UsageWindowEnd: "2026-01-02T00:00:00Z", EligibleUsage: "10.0000000000", PayoutRatio: "0.03000000",
		Multiplier: "0.8000", RewardAmount: "0.24", Status: domain.LotteryDrawPending, IdempotencyKey: "qq-lottery-2026-01-02-user-1",
		CreatedAt: "2026-01-02T00:00:00Z", UpdatedAt: "2026-01-02T00:00:00Z"}
	saved, err := store.InsertLotteryDraw(ctx, draw)
	if err != nil || saved.ID == 0 || saved.RewardAmount != "0.24" || saved.EligibleUsage != "10.0000000000" {
		t.Fatalf("insert draw = %+v %v", saved, err)
	}
	if _, err := store.InsertLotteryDraw(ctx, draw); err == nil {
		t.Fatal("same user/date duplicate must fail")
	}
	other := draw
	other.ExternalUserID = "user-2"
	if _, err := store.InsertLotteryDraw(ctx, other); err == nil {
		t.Fatal("duplicate idempotency key must fail")
	}
	if err := store.UpdateLotteryDrawStatus(ctx, saved.ID, domain.LotteryDrawUnknown, "sub2api_reward_unknown", "", now); err != nil {
		t.Fatal(err)
	}
	got, err := store.GetLotteryDrawByUserDate(ctx, "qq", "user-1", "2026-01-02")
	if err != nil || got.Status != domain.LotteryDrawUnknown || got.FailureReason != "sub2api_reward_unknown" || got.RewardAmount != "0.24" {
		t.Fatalf("updated draw=%+v %v", got, err)
	}
	other.Status = domain.LotteryDrawNoPrize
	other.RewardAmount = "0.00"
	other.ExternalUserID = "user-3"
	other.IdempotencyKey = "free-key"
	if _, err := store.InsertLotteryDraw(ctx, other); err != nil {
		t.Fatal(err)
	}
	committed, err := store.LotteryCommittedRewards(ctx, "2026-01-02")
	if err != nil || len(committed) != 1 || committed[0] != "0.24" {
		t.Fatalf("committed = %v err=%v", committed, err)
	}
	rows, err := store.ListLotteryDrawsByUser(ctx, "qq", "user-1", 10)
	if err != nil || len(rows) != 1 || rows[0].ID != saved.ID {
		t.Fatalf("user draws=%v err=%v", rows, err)
	}

	evt := domain.QQBotEvent{EventID: "evt-1", EventType: "C2C_MESSAGE_CREATE", MessageID: "msg-1", UserOpenID: "user-1", Content: "/抽奖", ReceivedAt: "2026-01-02T00:00:00Z"}
	target := &domain.QQBotTargetCandidate{Type: "c2c", OpenID: "user-1", Name: "User"}
	if _, err := store.RecordQQBotEventWithAIReply(ctx, evt, target, true); err != nil {
		t.Fatal(err)
	}
	if jobs, err := store.ListQQBotCommands(ctx, 20); err != nil || len(jobs) != 1 || jobs[0].Status != domain.LotteryCommandPending {
		t.Fatalf("command jobs=%+v err=%v", jobs, err)
	}
	// Duplicate event must not enqueue a second command.
	if inserted, err := store.RecordQQBotEventWithAIReply(ctx, evt, target, true); err != nil || inserted {
		t.Fatalf("duplicate event=%v %v", inserted, err)
	}
	if jobs, _ := store.ListQQBotCommands(ctx, 20); len(jobs) != 1 {
		t.Fatalf("duplicate event enqueued command twice: %d", len(jobs))
	}
	job, ok, err := store.ClaimQQBotCommand(ctx, now)
	if err != nil || !ok || job.Status != domain.LotteryCommandSending || job.Content != "/抽奖" {
		t.Fatalf("claim=%+v %v %v", job, ok, err)
	}
	if _, ok, err := store.ClaimQQBotCommand(ctx, now); err != nil || ok {
		t.Fatalf("claimed twice: %v %v", ok, err)
	}
	if err := store.RecoverQQBotCommandsSending(ctx, now); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := store.ClaimQQBotCommand(ctx, now); ok {
		t.Fatal("recovered sending job must not be claimable")
	}
	if err := store.FinishQQBotCommand(ctx, job.ID, domain.LotteryCommandDone, "ok", "ok", "", now); err != nil {
		t.Fatal(err)
	}
	jobs, _ := store.ListQQBotCommands(ctx, 20)
	if len(jobs) != 1 || jobs[0].Status != domain.LotteryCommandUnknown {
		t.Fatalf("finish must only affect sending; after recovery job=%+v", jobs)
	}
}

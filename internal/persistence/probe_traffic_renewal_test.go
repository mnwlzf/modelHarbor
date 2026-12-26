package persistence

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// TestTouchTrafficRenewsOnlyMatchingPassedHealthLease 覆盖 FR-POOL-042：
// 真实成功流量只续期同一 (Key, 模型, 上游协议) 的 passed 行，TTL 取全局探测策略的
// activeValidityHours（per-key probeValidityHours 不再驱动续期），
// 并同步把 tested_at/valid_until/due_at/next_at 推到新窗口；retry/failed 行不受影响。
func TestTouchTrafficRenewsOnlyMatchingPassedHealthLease(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	// 全局 activeValidityHours=12 决定续期窗口；同时把 per-key probeValidityHours 设成不同值，
	// 证明续期只认全局设置。
	settings := domain.DefaultProbeSettings()
	settings.ActiveValidityHours = 12
	if err := store.PutProbeSettings(ctx, settings); err != nil {
		t.Fatalf("put probe settings: %v", err)
	}
	cfg := domain.DefaultModelPoolConfig()
	cfg.ProbeValidityHours = 3
	if _, err := store.PutPoolState(ctx, token.ID, cfg, nil, 0); err != nil {
		t.Fatalf("put pool config: %v", err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	oldTested := now.Add(-10 * time.Hour)
	oldValid := now.Add(2 * time.Hour)
	oldDue := now.Add(-2 * time.Hour)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &oldTested, ValidUntil: &oldValid, DueAt: &oldDue, NextAt: &oldDue,
	}); err != nil {
		t.Fatalf("upsert passed chat probe: %v", err)
	}
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m", Protocol: domain.ProtocolResponses, Status: domain.ProbeRetry,
		FailureClass: "transport", TestedAt: &oldTested, ValidUntil: &oldValid, DueAt: &oldDue,
		NextAt: &oldDue, FailCount: 2, ErrorCode: "upstream_server_error",
	}); err != nil {
		t.Fatalf("upsert retry responses probe: %v", err)
	}
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "other", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &oldTested, ValidUntil: &oldValid, DueAt: &oldDue, NextAt: &oldDue,
	}); err != nil {
		t.Fatalf("upsert other model probe: %v", err)
	}

	if err := store.TouchTraffic(ctx, token.ID, "m", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch traffic: %v", err)
	}
	renewed, err := store.GetProbe(ctx, token.ID, "m", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get renewed probe: %v", err)
	}
	if renewed.Status != domain.ProbePassed || renewed.TestedAt == nil || !renewed.TestedAt.Equal(now) {
		t.Fatalf("renewed tested_at = %v status=%s, want now/passed", renewed.TestedAt, renewed.Status)
	}
	wantValid := now.Add(12 * time.Hour)
	wantDue := now.Add(8 * time.Hour)
	if renewed.ValidUntil == nil || !renewed.ValidUntil.Equal(wantValid) {
		t.Fatalf("valid_until = %v, want %v (activeValidityHours 12h)", renewed.ValidUntil, wantValid)
	}
	if renewed.DueAt == nil || !renewed.DueAt.Equal(wantDue) || renewed.NextAt == nil || !renewed.NextAt.Equal(wantDue) {
		t.Fatalf("due_at/next_at = %v/%v, want %v", renewed.DueAt, renewed.NextAt, wantDue)
	}
	if renewed.FailCount != 0 || renewed.ErrorCode != "" || renewed.FailureClass != "" || renewed.HTTPStatus != 200 {
		t.Fatalf("renewed probe failure fields not reset cleanly: %+v", renewed)
	}

	// 不同协议、不同模型都不续期；retry 也不能借真实流量绕过健康判定。
	responses, _ := store.GetProbe(ctx, token.ID, "m", domain.ProtocolResponses)
	if responses.Status != domain.ProbeRetry || responses.TestedAt == nil || !responses.TestedAt.Equal(oldTested) ||
		responses.ValidUntil == nil || !responses.ValidUntil.Equal(oldValid) || responses.FailCount != 2 ||
		responses.ErrorCode != "upstream_server_error" {
		t.Fatalf("retry row must not be renewed by traffic: %+v", responses)
	}
	other, _ := store.GetProbe(ctx, token.ID, "other", domain.ProtocolChat)
	if other.TestedAt == nil || !other.TestedAt.Equal(oldTested) || other.ValidUntil == nil || !other.ValidUntil.Equal(oldValid) {
		t.Fatalf("other model must not be renewed: %+v", other)
	}

	// 较旧的流量时间不得把刚续期的行回退；仍必须能看到已通过的响应续期后的新 valid_until。
	newerTested := now.Add(time.Minute)
	newerValid := now.Add(20 * time.Hour)
	newerDue := now.Add(14 * time.Hour)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &newerTested, ValidUntil: &newerValid, DueAt: &newerDue, NextAt: &newerDue,
	}); err != nil {
		t.Fatalf("seed newer probe: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, "m", domain.ProtocolChat, now); err != nil {
		t.Fatalf("older touch traffic: %v", err)
	}
	kept, _ := store.GetProbe(ctx, token.ID, "m", domain.ProtocolChat)
	if kept.TestedAt == nil || !kept.TestedAt.Equal(newerTested) || kept.ValidUntil == nil || !kept.ValidUntil.Equal(newerValid) {
		t.Fatalf("older traffic regressed newer probe: %+v", kept)
	}
}

// TestTouchTrafficRenewalFallsBackTo24h 覆盖缺省与旧存储兼容：
//   - 没有任何 probe_settings 行 → 续期窗口 24h；
//   - 旧库 JSON 只保存了旧字段（缺失 activeValidityHours）→ 在默认值上解码，仍为 24h；
//   - 旧 JSON 显式保存了 activeValidityHours → 使用保存值。
func TestTouchTrafficRenewalFallsBackTo24h(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	oldTested := now.Add(-time.Hour)
	oldValid := now.Add(time.Hour)
	oldDue := now
	seedPassed := func(t *testing.T) {
		t.Helper()
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: token.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
			TestedAt: &oldTested, ValidUntil: &oldValid, DueAt: &oldDue, NextAt: &oldDue,
		}); err != nil {
			t.Fatalf("seed passed probe: %v", err)
		}
	}
	checkRenewed := func(t *testing.T, wantValidity time.Duration, label string) {
		t.Helper()
		renewed, err := store.GetProbe(ctx, token.ID, "m", domain.ProtocolChat)
		if err != nil {
			t.Fatalf("%s: get renewed probe: %v", label, err)
		}
		wantValid := now.Add(wantValidity)
		wantDue := wantValid.Add(-wantValidity / 3)
		if renewed.ValidUntil == nil || !renewed.ValidUntil.Equal(wantValid) {
			t.Fatalf("%s: valid_until = %v, want %v", label, renewed.ValidUntil, wantValid)
		}
		if renewed.DueAt == nil || !renewed.DueAt.Equal(wantDue) || renewed.NextAt == nil || !renewed.NextAt.Equal(wantDue) {
			t.Fatalf("%s: due_at/next_at = %v/%v, want %v", label, renewed.DueAt, renewed.NextAt, wantDue)
		}
	}

	// 1) 无 probe_settings 行：默认 24h。
	seedPassed(t)
	if err := store.TouchTraffic(ctx, token.ID, "m", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch traffic without settings: %v", err)
	}
	checkRenewed(t, 24*time.Hour, "no settings row")

	// 2) 旧库只保存了旧字段的 JSON：activeValidityHours 缺失 → 保留默认 24h，
	//    且模型池 per-key 的 probeValidityHours 不参与续期。
	cfg := domain.DefaultModelPoolConfig()
	cfg.ProbeValidityHours = 3
	if _, err := store.PutPoolState(ctx, token.ID, cfg, nil, 0); err != nil {
		t.Fatalf("put pool config: %v", err)
	}
	legacy := `{"trafficDelayMinutes":15,"firstEnabled":false,"firstIntervalSeconds":7,` +
		`"firstConcurrency":4,"firstTimeoutSeconds":30,"firstSiteRatePerMinute":5,` +
		`"firstSiteRatePerHour":70,"firstKeyDailyLimit":9,"firstQueueTtlHours":12,` +
		`"firstMaxAttempts":4,"firstRetryDelayMinutes":11,"firstMaxOutputTokens":16,"firstValidityHours":48}`
	if _, err := store.db.ExecContext(ctx,
		`INSERT INTO probe_settings(id, settings, updated_at) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings`,
		legacy, nowString()); err != nil {
		t.Fatalf("seed legacy probe settings: %v", err)
	}
	// 旧字段仍读回；新字段为默认值。
	got, err := store.GetProbeSettings(ctx)
	if err != nil {
		t.Fatalf("get legacy probe settings: %v", err)
	}
	wantLegacy := domain.DefaultProbeSettings()
	wantLegacy.TrafficDelayMinutes = 15
	wantLegacy.FirstEnabled = false
	wantLegacy.FirstIntervalSeconds = 7
	wantLegacy.FirstConcurrency = 4
	wantLegacy.FirstTimeoutSeconds = 30
	wantLegacy.FirstSiteRatePerMinute = 5
	wantLegacy.FirstSiteRatePerHour = 70
	wantLegacy.FirstKeyDailyLimit = 9
	wantLegacy.FirstQueueTTLHours = 12
	wantLegacy.FirstMaxAttempts = 4
	wantLegacy.FirstRetryDelayMinutes = 11
	wantLegacy.FirstMaxOutputTokens = 16
	wantLegacy.FirstValidityHours = 48
	// 旧库没有 imagePolicy：图像类按默认 168h，但独立流量延迟继承旧的
	// trafficDelayMinutes，保证升级瞬间不改变既有延迟窗口。
	wantLegacy.ImagePolicy.TrafficDelayMinutes = 15
	if got != wantLegacy {
		t.Fatalf("legacy settings decode = %+v, want %+v", got, wantLegacy)
	}
	seedPassed(t)
	if err := store.TouchTraffic(ctx, token.ID, "m", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch traffic with legacy settings: %v", err)
	}
	checkRenewed(t, 24*time.Hour, "legacy JSON missing activeValidityHours")

	// 3) 旧 JSON 里已有 activeValidityHours 时按保存值续期。
	withActive := `{"trafficDelayMinutes":15,"activeValidityHours":6}`
	if _, err := store.db.ExecContext(ctx,
		`UPDATE probe_settings SET settings=? WHERE id=1`, withActive); err != nil {
		t.Fatalf("seed active validity settings: %v", err)
	}
	seedPassed(t)
	if err := store.TouchTraffic(ctx, token.ID, "m", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch traffic with activeValidityHours: %v", err)
	}
	checkRenewed(t, 6*time.Hour, "saved activeValidityHours")
}

// TestProbeDecisionDetailRoundTrip 覆盖 FR-POOL-043 调度观测字段的持久化与读取。
func TestProbeDecisionDetailRoundTrip(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	slack := int64(-5 * time.Minute / time.Millisecond)
	want := domain.ProbeDecision{
		TokenID: token.ID, Decision: "skipped", Reason: "budget_rate", Tier: "revalidation",
		Model: "gpt-6.2-astra", Protocol: domain.ProtocolChat, Selected: false, SlackMS: &slack, At: now,
	}
	if err := store.AddProbeDecisionDetail(ctx, want); err != nil {
		t.Fatalf("add detail decision: %v", err)
	}
	got, err := store.ListProbeDecisions(ctx, now.Add(-time.Minute), 10)
	if err != nil || len(got) != 1 {
		t.Fatalf("list decisions = %+v err=%v", got, err)
	}
	d := got[0]
	if d.TokenID != want.TokenID || d.Model != want.Model || d.Protocol != want.Protocol ||
		d.Tier != want.Tier || d.Reason != want.Reason || d.Selected || d.SlackMS == nil || *d.SlackMS != slack {
		t.Fatalf("decision detail = %+v, want %+v", d, want)
	}
	if !d.At.Equal(now) {
		t.Fatalf("decision at = %v, want %v", d.At, now)
	}
}

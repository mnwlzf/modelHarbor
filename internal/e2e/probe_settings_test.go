package e2e

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// TestActiveProbeSettingsPutTakesEffectNextRound 覆盖 FR-POOL-010/016/024/038/039：
// 经真实管理面 PUT /api/v1/admin/settings/probe 保存的主动探测参数在 worker 下一轮生效：
//   - activeEnabled=false 时 RunOnce 不出网探测，到期证据行保持原样；
//   - 只把 activeEnabled 改回 true（其余字段保持上次保存值）后，下一轮立即按已保存的
//     activeValidityHours=6 与放宽后的 activeSiteRatePerMinute/PerHour 执行 recovery 探针，
//     通过后的 valid_until=tested_at+6h、due_at/next_at=valid_until-2h。
func TestActiveProbeSettingsPutTakesEffectNextRound(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()

	var siteResp struct {
		Site domain.Site `json:"site"`
	}
	mustOK(t, e.admin(t, http.MethodPost, "/api/v1/admin/sites", map[string]any{
		"name": "probe-settings", "platform": "sub2api", "baseUrl": e.mock.URL(), "enabled": true,
	}, &siteResp), nil)
	var accountResp struct {
		Account domain.Account `json:"account"`
	}
	mustOK(t, e.admin(t, http.MethodPost, fmt.Sprintf("/api/v1/admin/sites/%d/accounts", siteResp.Site.ID),
		map[string]any{"name": "main", "credential": "sk-upstream", "enabled": true}, &accountResp), nil)
	var tokenResp struct {
		Token domain.UpstreamToken `json:"token"`
	}
	mustOK(t, e.admin(t, http.MethodPost, fmt.Sprintf("/api/v1/admin/accounts/%d/tokens", accountResp.Account.ID),
		map[string]any{"name": "key-1", "credential": "sk-upstream", "enabled": true}, &tokenResp), nil)
	tokenID := tokenResp.Token.ID
	validUntil := time.Now().Add(24 * time.Hour).UTC()
	mustOK(t, e.admin(t, http.MethodPut, fmt.Sprintf("/api/v1/admin/tokens/%d/gateway", tokenID), map[string]any{
		"billingMode": "balance", "billingValidUntil": validUntil, "concurrency": 0, "rpmLimit": 0, "manualRate": 1.0,
	}, nil), nil)

	// 主动探测只调度 owner=active 的行：摆一条已到期的 retry 行（recovery 档）。
	cfg := domain.DefaultModelPoolConfig()
	cfg.Protocols = []string{domain.ProtocolChat}
	if _, err := e.app.Store.PutPoolState(ctx, tokenID, cfg, nil, 0); err != nil {
		t.Fatalf("put pool state: %v", err)
	}
	past := time.Now().UTC().Add(-time.Minute)
	if err := e.app.Store.UpsertProbe(ctx, domain.Probe{
		TokenID: tokenID, Model: "deepseek-v4-pro", Protocol: domain.ProtocolChat,
		Status: domain.ProbeRetry, Owner: domain.ProbeOwnerActive, NextAt: &past,
	}); err != nil {
		t.Fatalf("seed active recovery probe: %v", err)
	}

	// 1) PUT activeEnabled=false，并同时保存有效期 6h 与放宽后的同源上限。
	var settings domain.ProbeSettings
	mustOK(t, e.admin(t, http.MethodPut, "/api/v1/admin/settings/probe", map[string]any{
		"activeEnabled": false, "activeValidityHours": 6,
		"activeSiteRatePerMinute": 60, "activeSiteRatePerHour": 600,
	}, &settings), nil)
	if settings.ActiveEnabled || settings.ActiveValidityHours != 6 ||
		settings.ActiveSiteRatePerMinute != 60 || settings.ActiveSiteRatePerHour != 600 {
		t.Fatalf("PUT active settings not applied: %+v", settings)
	}
	// 未提供的 active* 字段保持默认值，且响应是完整对象。
	if settings.ActiveIntervalSeconds != 15 || settings.ActiveConcurrency != 3 ||
		settings.ActiveTimeoutSeconds != 45 || !settings.FirstEnabled {
		t.Fatalf("PUT partial should keep other defaults: %+v", settings)
	}

	// 2) 关闭后下一轮：不得出网探测，到期行保持原样。
	if err := e.app.Worker.RunOnce(ctx); err != nil {
		t.Fatalf("worker run while disabled: %v", err)
	}
	probe, err := e.app.Store.GetProbe(ctx, tokenID, "deepseek-v4-pro", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe after disabled run: %v", err)
	}
	if probe.Status != domain.ProbeRetry || probe.TestedAt != nil {
		t.Fatalf("activeEnabled=false 时不得执行或改动探针：%+v", probe)
	}
	if last := e.mock.LastRequest(); last.Path == "/v1/chat/completions" {
		t.Fatalf("activeEnabled=false 时 worker 仍访问了上游：%+v", last)
	}

	// 3) 只把 activeEnabled 改回 true：上次保存的 activeValidityHours/速率上限必须保留。
	mustOK(t, e.admin(t, http.MethodPut, "/api/v1/admin/settings/probe", map[string]any{
		"activeEnabled": true,
	}, &settings), nil)
	if !settings.ActiveEnabled || settings.ActiveValidityHours != 6 ||
		settings.ActiveSiteRatePerMinute != 60 || settings.ActiveSiteRatePerHour != 600 {
		t.Fatalf("PUT partial activeEnabled lost other saved active settings: %+v", settings)
	}

	// 4) 下一轮即按新设置执行：recovery 探针出网通过，有效期取 activeValidityHours=6h。
	if err := e.app.Worker.RunOnce(ctx); err != nil {
		t.Fatalf("worker run after enable: %v", err)
	}
	probe, err = e.app.Store.GetProbe(ctx, tokenID, "deepseek-v4-pro", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe after enabled run: %v", err)
	}
	if probe.Status != domain.ProbePassed || probe.TestedAt == nil {
		t.Fatalf("activeEnabled=true 后下一轮应执行探针并通过：%+v", probe)
	}
	wantValid := probe.TestedAt.Add(6 * time.Hour)
	wantDue := wantValid.Add(-(6 * time.Hour) / 3)
	if probe.ValidUntil == nil || !probe.ValidUntil.Equal(wantValid) {
		t.Fatalf("valid_until = %v, want %v (activeValidityHours=6h)", probe.ValidUntil, wantValid)
	}
	if probe.DueAt == nil || !probe.DueAt.Equal(wantDue) || probe.NextAt == nil || !probe.NextAt.Equal(wantDue) {
		t.Fatalf("due_at/next_at = %v/%v, want %v", probe.DueAt, probe.NextAt, wantDue)
	}
	if last := e.mock.LastRequest(); last.Path != "/v1/chat/completions" {
		t.Fatalf("enabled worker probe did not reach upstream chat completions: %+v", last)
	}
	events, err := e.app.Store.ListProbeEvents(ctx, tokenID, 10)
	if err != nil {
		t.Fatalf("list probe events: %v", err)
	}
	found := false
	for _, ev := range events {
		if ev.Protocol == domain.ProtocolChat && ev.Status == domain.ProbePassed && ev.Tier == "recovery" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("missing recovery/passed probe event after enabling: %+v", events)
	}
}

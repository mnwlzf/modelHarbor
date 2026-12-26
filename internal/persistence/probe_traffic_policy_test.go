package persistence

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestListTrafficSuccessCountsUsesDistinctSucceededRequests(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	add := func(startedAt time.Time, status string, model, protocol string) int64 {
		t.Helper()
		id, err := store.CreateRequest(ctx, domain.RequestRecord{StartedAt: startedAt, Status: status})
		if err != nil {
			t.Fatalf("create request: %v", err)
		}
		if err := store.AddAttempt(ctx, domain.Attempt{
			RequestID: id, Sequence: 1, TokenID: token.ID, Status: status,
			Data: domain.AttemptData{UpstreamModel: model, UpstreamProtocol: protocol},
		}); err != nil {
			t.Fatalf("add attempt: %v", err)
		}
		return id
	}
	today, _ := time.Parse(time.RFC3339, "2026-12-26T09:00:00Z")
	// 在 24h 内 2 个成功请求；同一请求再有一条失败尝试，不应重复计数。
	first := add(today.Add(-time.Hour), "succeeded", "gpt-x", "chat")
	if err := store.AddAttempt(ctx, domain.Attempt{
		RequestID: first, Sequence: 2, TokenID: token.ID, Status: "failed",
		Data: domain.AttemptData{UpstreamModel: "gpt-x", UpstreamProtocol: "chat"},
	}); err != nil {
		t.Fatalf("add failed attempt: %v", err)
	}
	add(today.Add(-2*time.Hour), "succeeded", "gpt-x", "chat")
	// 一个 3 天前（在 7d 内、24h 外）成功请求，只进入 n7。
	add(today.Add(-3*24*time.Hour), "succeeded", "gpt-x", "chat")
	// 失败请求不进入统计。
	add(today.Add(-time.Hour), "failed", "gpt-x", "chat")
	// 另一协议分开统计。
	add(today.Add(-30*time.Minute), "succeeded", "gpt-x", "responses")

	got, err := store.ListTrafficSuccessCounts(ctx, today)
	if err != nil {
		t.Fatalf("list traffic success counts: %v", err)
	}
	byTarget := map[domain.ProbeTrafficTarget]ProbeTrafficSuccess{}
	for _, row := range got {
		byTarget[row.Target] = row
	}
	chat := byTarget[domain.ProbeTrafficTarget{TokenID: token.ID, Model: "gpt-x", Protocol: "chat"}]
	if chat.Success24h != 2 || chat.Success7d != 3 {
		t.Fatalf("chat traffic = %+v, want n24=2 n7=3 (distinct succeeded requests only)", chat)
	}
	resp := byTarget[domain.ProbeTrafficTarget{TokenID: token.ID, Model: "gpt-x", Protocol: "responses"}]
	if resp.Success24h != 1 || resp.Success7d != 1 {
		t.Fatalf("responses traffic = %+v, want 1/1 (protocol kept separate)", resp)
	}
	if _, ok := byTarget[domain.ProbeTrafficTarget{TokenID: token.ID, Model: "gpt-x", Protocol: "messages"}]; ok {
		t.Fatalf("failed attempts must not create a target: %+v", got)
	}
}

func TestTouchTrafficUsesImageClassValidity(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	oldTested := now.Add(-2 * time.Hour)
	oldValid := now.Add(-time.Minute)
	oldDue := now.Add(-time.Hour)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "gpt-image-1", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &oldTested, ValidUntil: &oldValid, DueAt: &oldDue, NextAt: &oldDue,
	}); err != nil {
		t.Fatalf("seed image evidence: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, "gpt-image-1", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch image traffic: %v", err)
	}
	probe, err := store.GetProbe(ctx, token.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get image probe: %v", err)
	}
	wantValid := now.Add(168 * time.Hour)
	wantDue := wantValid.Add(-56 * time.Hour)
	if probe.ValidUntil == nil || !probe.ValidUntil.Equal(wantValid) {
		t.Fatalf("image valid_until = %v, want %v", probe.ValidUntil, wantValid)
	}
	if probe.DueAt == nil || !probe.DueAt.Equal(wantDue) {
		t.Fatalf("image due_at = %v, want %v", probe.DueAt, wantDue)
	}
}

func TestTextHotStateRoundTrip(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	target := domain.ProbeTrafficTarget{TokenID: token.ID, Model: "gpt-x", Protocol: "chat"}
	if err := store.SaveTextHotTarget(ctx, target, true, time.Now().UTC()); err != nil {
		t.Fatalf("save text hot: %v", err)
	}
	got, err := store.ListTextHotTargets(ctx)
	if err != nil {
		t.Fatalf("list text hot: %v", err)
	}
	if !got[target] {
		t.Fatalf("saved hot target missing: %+v", got)
	}
	if err := store.SaveTextHotTarget(ctx, target, false, time.Now().UTC()); err != nil {
		t.Fatalf("clear text hot: %v", err)
	}
	got, _ = store.ListTextHotTargets(ctx)
	if got[target] {
		t.Fatalf("cleared hot target still present: %+v", got)
	}
}

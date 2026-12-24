package persistence

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestKeyInversionBlockLifecycleAndPolicyEditPreservation(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)

	// 客户端签发时回传的 blocks 一律忽略。
	key, err := s.CreateKey(ctx, domain.KeyPolicy{
		Name: "agent", Enabled: true,
		InversionBlocks: []domain.InversionBlock{{TokenID: 9, Model: "x", Until: now.Add(time.Hour)}},
	}, "inv-hash", "cipher")
	if err != nil {
		t.Fatalf("create key: %v", err)
	}
	if len(key.InversionBlocks) != 0 {
		t.Fatalf("create accepted client inversion blocks: %+v", key.InversionBlocks)
	}

	updated, err := s.DisableKeyInversionBlock(ctx, key.ID, 7, " GPT-X ", now)
	if err != nil {
		t.Fatalf("disable block: %v", err)
	}
	if updated.Version != 1 {
		t.Fatalf("runtime block changed policy version: %d", updated.Version)
	}
	if len(updated.InversionBlocks) != 1 {
		t.Fatalf("blocks = %+v, want 1", updated.InversionBlocks)
	}
	block := updated.InversionBlocks[0]
	if block.TokenID != 7 || block.Model != "gpt-x" || block.Source != domain.InversionBlockSourceManual ||
		block.State != domain.InversionBlockStateBlocked || !block.Until.Equal(now.Add(domain.InversionBlockDuration)) {
		t.Fatalf("unexpected block: %+v", block)
	}
	got, err := s.GetKeyByHash(ctx, "inv-hash")
	if err != nil {
		t.Fatalf("get key by hash: %v", err)
	}
	if !got.ActiveInversionBlock(7, "gpt-x", now.Add(29*time.Minute)) {
		t.Fatal("block must be active before TTL")
	}
	if got.ActiveInversionBlock(7, "gpt-x", now.Add(domain.InversionBlockDuration)) {
		t.Fatal("block must expire at TTL")
	}

	// 旧客户端 PUT 整对象（不带/清空 blocks）不得清除服务端状态。
	incoming := got
	incoming.Name = "renamed"
	incoming.Version = got.Version
	incoming.InversionBlocks = nil
	saved, err := s.UpdateKeyPolicy(ctx, key.ID, incoming)
	if err != nil {
		t.Fatalf("update policy: %v", err)
	}
	if saved.Version != 2 || len(saved.InversionBlocks) != 1 || saved.InversionBlocks[0].TokenID != 7 {
		t.Fatalf("policy edit lost blocks: %+v", saved)
	}
	// 旧客户端尝试伪造 blocks 也不生效。
	incoming2 := saved
	incoming2.Version = saved.Version
	incoming2.InversionBlocks = []domain.InversionBlock{{TokenID: 99, Model: "forged", Until: now.Add(time.Hour)}}
	again, err := s.UpdateKeyPolicy(ctx, key.ID, incoming2)
	if err != nil || len(again.InversionBlocks) != 1 || again.InversionBlocks[0].TokenID != 7 {
		t.Fatalf("client forged blocks accepted: %+v err=%v", again.InversionBlocks, err)
	}

	released, err := s.ReleaseKeyInversionBlock(ctx, key.ID, 7, "gpt-x", now.Add(time.Minute))
	if err != nil {
		t.Fatalf("release block: %v", err)
	}
	if len(released.InversionBlocks) != 1 || released.InversionBlocks[0].State != domain.InversionBlockStateReleased ||
		!released.InversionBlocks[0].Until.Equal(now.Add(31*time.Minute)) {
		t.Fatalf("unexpected released block: %+v", released.InversionBlocks)
	}
	if released.ActiveInversionBlock(7, "gpt-x", now.Add(2*time.Minute)) {
		t.Fatal("released snooze must allow traffic")
	}

	// 自动巡检续禁/重新写入：放行窗口过期后，同一三元组可以再次 blocked。
	nextNow := now.Add(32 * time.Minute)
	reblocked, changed, err := s.MutateKeyInversionBlocks(ctx, key.ID, nextNow, func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
		return append(blocks, domain.InversionBlock{
			TokenID: 7, Model: "gpt-x", State: domain.InversionBlockStateBlocked,
			Source: domain.InversionBlockSourceAuto, Until: now.Add(domain.InversionBlockDuration), UpdatedAt: now,
		})
	})
	if err != nil || !changed {
		t.Fatalf("mutate reblock: changed=%v err=%v", changed, err)
	}
	if len(reblocked.InversionBlocks) != 1 || reblocked.InversionBlocks[0].Source != domain.InversionBlockSourceAuto ||
		!reblocked.ActiveInversionBlock(7, "gpt-x", nextNow) {
		t.Fatalf("unexpected reblocked state: %+v", reblocked.InversionBlocks)
	}
	// 过期条目在下次读改写时清理（不写库即不再影响调度）。
	pruned, changed, err := s.MutateKeyInversionBlocks(ctx, key.ID, nextNow.Add(2*time.Hour), func(blocks []domain.InversionBlock, _ time.Time) []domain.InversionBlock {
		return blocks
	})
	if err != nil || !changed || len(pruned.InversionBlocks) != 0 {
		t.Fatalf("prune expired: changed=%v err=%v blocks=%+v", changed, err, pruned.InversionBlocks)
	}
}

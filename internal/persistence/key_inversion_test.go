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
		!released.InversionBlocks[0].Until.Equal(now.Add(31*time.Minute)) ||
		!released.InversionBlocks[0].ObserveAfter.Equal(now.Add(time.Minute)) {
		t.Fatalf("unexpected released block: %+v", released.InversionBlocks)
	}
	if released.ActiveInversionBlock(7, "gpt-x", now.Add(2*time.Minute)) {
		t.Fatal("released snooze must allow traffic")
	}

	// 到期/窗口结束的记录不能在被读改写前静默丢弃：状态机需要把它们转成观察态并保留水位。
	nextNow := now.Add(32 * time.Minute)
	sawExpiredReleased := false
	observing, changed, err := s.MutateKeyInversionBlocks(ctx, key.ID, nextNow, func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
		if len(blocks) == 1 && blocks[0].State == domain.InversionBlockStateReleased {
			sawExpiredReleased = true
		}
		return []domain.InversionBlock{{
			TokenID: 7, Model: " GPT-X ", State: domain.InversionBlockStateObserving,
			Source: domain.InversionBlockSourceAuto, ObserveAfter: now, UpdatedAt: now,
		}}
	})
	if err != nil || !changed {
		t.Fatalf("mutate to observing: changed=%v err=%v", changed, err)
	}
	if !sawExpiredReleased {
		t.Fatal("expired released entry was dropped before callback; state machine lost its release watermark")
	}
	if len(observing.InversionBlocks) != 1 || observing.InversionBlocks[0].Model != "gpt-x" ||
		observing.InversionBlocks[0].State != domain.InversionBlockStateObserving ||
		!observing.InversionBlocks[0].Until.IsZero() || !observing.InversionBlocks[0].ObserveAfter.Equal(nextNow) {
		t.Fatalf("unexpected observing state: %+v", observing.InversionBlocks)
	}
	if observing.ActiveInversionBlock(7, "gpt-x", nextNow) {
		t.Fatal("observing must allow traffic")
	}
	// observing 记录（Until 为零）必须持久化保留，供后续只认新流量水位。
	persisted, err := s.GetKeyByHash(ctx, "inv-hash")
	if err != nil || len(persisted.InversionBlocks) != 1 ||
		persisted.InversionBlocks[0].State != domain.InversionBlockStateObserving ||
		!persisted.InversionBlocks[0].ObserveAfter.Equal(nextNow) {
		t.Fatalf("observing entry lost on read: %+v err=%v", persisted.InversionBlocks, err)
	}
	// 没有状态机转换时，读改写不再自行按时间清理；过期 blocked/released 与 observing 都交给巡检处理。
	kept, same, err := s.MutateKeyInversionBlocks(ctx, key.ID, nextNow.Add(2*time.Hour), func(blocks []domain.InversionBlock, _ time.Time) []domain.InversionBlock {
		return blocks
	})
	if err != nil || same || len(kept.InversionBlocks) != 1 || kept.InversionBlocks[0].State != domain.InversionBlockStateObserving {
		t.Fatalf("observing should be retained: changed=%v err=%v blocks=%+v", same, err, kept.InversionBlocks)
	}
}

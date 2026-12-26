package domain

import (
	"testing"
	"time"
)

func TestActiveInversionBlockScopeAndExpiry(t *testing.T) {
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	policy := KeyPolicy{InversionBlocks: []InversionBlock{
		{TokenID: 7, Model: " GPT-X ", State: InversionBlockStateBlocked, Until: now.Add(InversionBlockDuration)},
		{TokenID: 8, Model: "gpt-x", State: InversionBlockStateReleased, Until: now.Add(InversionBlockDuration)},
	}}
	if !policy.ActiveInversionBlock(7, "gpt-x", now) {
		t.Fatal("blocked token/model must be blocked")
	}
	if policy.ActiveInversionBlock(7, "other-model", now) {
		t.Fatal("other model under same token must remain usable")
	}
	if policy.ActiveInversionBlock(9, "gpt-x", now) {
		t.Fatal("other upstream token must remain usable")
	}
	if policy.ActiveInversionBlock(8, "gpt-x", now) {
		t.Fatal("manual release snooze must allow traffic")
	}
	if policy.ActiveInversionBlock(7, "gpt-x", now.Add(InversionBlockDuration)) {
		t.Fatal("block must expire exactly at until")
	}
	observing := KeyPolicy{InversionBlocks: []InversionBlock{{
		TokenID: 7, Model: "gpt-x", State: InversionBlockStateObserving, ObserveAfter: now,
	}}}
	if observing.ActiveInversionBlock(7, "gpt-x", now) {
		t.Fatal("observing state must allow traffic")
	}
	if got := len(observing.CurrentInversionBlocks(now)); got != 0 {
		t.Fatalf("observing should not be shown as active/visible block, got %d", got)
	}
	if got := len(policy.CurrentInversionBlocks(now)); got != 2 {
		t.Fatalf("current blocks = %d, want 2 (released snooze is visible)", got)
	}
	if got := len(policy.CurrentInversionBlocks(now.Add(InversionBlockDuration))); got != 0 {
		t.Fatalf("expired blocks = %d, want 0", got)
	}
}

// FR-BILL-050：只有生效 blocked 算当前禁用；observing、手动放行窗口与过期记录
// 都算“已释放”，用于页面隐藏倒挂标志但保留观察水位。
func TestHasReleasedInversionRecord(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	policy := KeyPolicy{InversionBlocks: []InversionBlock{
		{TokenID: 1, Model: "gpt-x", State: InversionBlockStateBlocked, Until: now.Add(time.Minute)},
		{TokenID: 2, Model: "gpt-x", State: InversionBlockStateObserving, ObserveAfter: now.Add(-time.Hour)},
		{TokenID: 3, Model: "gpt-x", State: InversionBlockStateReleased, Until: now.Add(time.Minute)},
		{TokenID: 4, Model: "gpt-x", State: InversionBlockStateBlocked, Until: now.Add(-time.Second)},
	}}
	if policy.HasReleasedInversionRecord(1, "gpt-x", now) {
		t.Fatal("actively blocked record must not be treated as released")
	}
	for _, id := range []int64{2, 3, 4} {
		if !policy.HasReleasedInversionRecord(id, " GPT-X ", now) {
			t.Fatalf("token %d should be displayed as released/observing", id)
		}
	}
	if policy.HasReleasedInversionRecord(99, "gpt-x", now) || policy.HasReleasedInversionRecord(1, "gpt-other", now) {
		t.Fatal("unrelated triple must not be treated as released")
	}
	// 手动放行窗口结束后在巡检推进水位之前仍是已释放放行状态。
	if !policy.HasReleasedInversionRecord(3, "gpt-x", now.Add(2*time.Minute)) {
		t.Fatal("expired manual release window must remain a released record until guard advances it")
	}
}

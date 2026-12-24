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

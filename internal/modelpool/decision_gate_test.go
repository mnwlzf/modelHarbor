package modelpool

import (
	"testing"
	"time"
)

func TestDecisionTraceChangesAndHeartbeat(t *testing.T) {
	trace := &decisionTrace{}
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)

	if !trace.allow(7, decisionSkipped, reasonFirstRateLimited, TierFirst, now) {
		t.Fatal("first skipped state must be recorded")
	}
	if trace.allow(7, decisionSkipped, reasonFirstRateLimited, TierFirst, now.Add(2*time.Second)) {
		t.Fatal("unchanged skipped state inside heartbeat must be suppressed")
	}
	if !trace.allow(7, decisionSkipped, reasonFirstLeaseHeld, TierFirst, now.Add(4*time.Second)) {
		t.Fatal("reason change must be recorded immediately")
	}
	if !trace.allow(7, decisionSkipped, reasonFirstLeaseHeld, TierFirst, now.Add(4*time.Second+decisionHeartbeat)) {
		t.Fatal("unchanged state must emit a heartbeat after the interval")
	}
	if !trace.allow(7, decisionProbed, "passed", "", now.Add(5*time.Second+decisionHeartbeat)) {
		t.Fatal("real probe outcome must always be recorded")
	}
	if !trace.allow(7, decisionProbed, "passed", "", now.Add(6*time.Second+decisionHeartbeat)) {
		t.Fatal("real probe outcomes must never be coalesced")
	}
	if !trace.allow(7, decisionSkipped, "passed", "", now.Add(7*time.Second+decisionHeartbeat)) {
		t.Fatal("skipped after a probed state must be recorded")
	}
}

func TestDecisionTraceSeparatesTokens(t *testing.T) {
	trace := &decisionTrace{}
	now := time.Now()
	if !trace.allow(1, decisionSkipped, reasonNotDue, "", now) ||
		!trace.allow(2, decisionSkipped, reasonNotDue, "", now) {
		t.Fatal("different tokens must not deduplicate each other")
	}
}

package domain

import (
	"testing"
	"time"
)

func TestProbeStaggerWindowAndReviewStart(t *testing.T) {
	if got := ProbeStaggerWindow(24*time.Hour, 120); got != 6*time.Hour {
		t.Fatalf("window = %s, want 6h", got)
	}
	if got := ProbeStaggerWindow(6*time.Hour, 120); got != 0 {
		t.Fatalf("window with R >= validity/3 = %s, want 0", got)
	}
	if got := ProbeStaggerWindow(24*time.Hour, 1800); got != 0 {
		t.Fatalf("window with oversized safety = %s, want 0", got)
	}
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	if got := ProbeReviewStart(now, 24*time.Hour, 3600, 120); !got.Equal(now.Add(17 * time.Hour)) {
		t.Fatalf("review start = %s, want now+17h (16h + 1h offset)", got)
	}
	if got := ProbeClampStaggerOffset(6*3600, 24*time.Hour, 120); got != 6*3600-1 {
		t.Fatalf("clamp = %d, want 21600-1", got)
	}
	if got := ProbeClampStaggerOffset(-5, 24*time.Hour, 120); got != 0 {
		t.Fatalf("negative clamp = %d, want 0", got)
	}
	if got := ProbeClampStaggerOffset(123, 6*time.Hour, 120); got != 0 {
		t.Fatalf("zero-window clamp = %d, want 0", got)
	}
}

func TestParseProbePriorityTargets(t *testing.T) {
	got, err := ParseProbePriorityTargets(" 12|gpt-test|chat\n\n12|gpt-test|chat\n13|qwen-max|messages \n")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(got) != 2 || got[0] != (ProbePriorityTarget{TokenID: 12, Model: "gpt-test", Protocol: "chat"}) ||
		got[1] != (ProbePriorityTarget{TokenID: 13, Model: "qwen-max", Protocol: "messages"}) {
		t.Fatalf("targets = %+v", got)
	}
	if empty, err := ParseProbePriorityTargets(" \n\t"); err != nil || len(empty) != 0 {
		t.Fatalf("empty targets = %+v err=%v", empty, err)
	}
	for _, raw := range []string{"1|m", "0|m|chat", "1||chat", "1|m|", "x|m|chat", "1|m|chat\nbad"} {
		if _, err := ParseProbePriorityTargets(raw); err == nil {
			t.Fatalf("parse %q should fail", raw)
		}
	}
}

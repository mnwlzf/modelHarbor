package routing

import (
	"context"
	"fmt"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func inversionBlockFor(tokenID int64, model string, until time.Time) []domain.InversionBlock {
	return []domain.InversionBlock{{
		TokenID: tokenID, Model: model, State: domain.InversionBlockStateBlocked,
		Source: domain.InversionBlockSourceAuto, Until: until,
	}}
}

func TestPlanInversionBlockScopedToKeyTokenAndModel(t *testing.T) {
	f := newFixtureWithChannels(t, 2)
	tok0, tok1 := f.route.Channels[0].TokenID, f.route.Channels[1].TokenID
	until := f.now.Add(domain.InversionBlockDuration)
	f.key.InversionBlocks = inversionBlockFor(tok0, f.model, until)

	plan := f.plan(t, f.input())
	if plan.Degraded {
		t.Fatal("blocked candidate must not degrade the plan")
	}
	for _, cand := range plan.Candidates {
		switch cand.TokenID {
		case tok0:
			if cand.Reason != domain.ReasonInversionBlocked {
				t.Fatalf("blocked token reason = %q, want %q", cand.Reason, domain.ReasonInversionBlocked)
			}
		case tok1:
			if cand.Reason != domain.ReasonEligible {
				t.Fatalf("other upstream token reason = %q, want eligible", cand.Reason)
			}
		}
	}
	first, ok := plan.First()
	if !ok || first.TokenID != tok1 {
		t.Fatalf("first eligible = %+v ok=%v, want token %d", first, ok, tok1)
	}

	// 同一上游 Key 的另一个模型不受影响。
	f.key.InversionBlocks = inversionBlockFor(tok0, "another-model", until)
	if got := f.planReason(t, f.input()); got != domain.ReasonEligible {
		t.Fatalf("other model reason = %q, want eligible", got)
	}

	// 其他下游 Key（没有该禁用记录）仍可使用该上游 Key。
	otherKey := f.key
	otherKey.ID = 2
	otherKey.InversionBlocks = nil
	in := f.input()
	in.Key = otherKey
	in.KeyID = otherKey.ID
	if got := f.planReason(t, in); got != domain.ReasonEligible {
		t.Fatalf("other downstream key reason = %q, want eligible", got)
	}

	// 30 分钟到期自动恢复，无需额外写库。
	f.key.InversionBlocks = inversionBlockFor(tok0, f.model, until)
	expired := f.input()
	expired.Now = until.Add(time.Second)
	if got := f.planReason(t, expired); got != domain.ReasonEligible {
		t.Fatalf("expired block reason = %q, want eligible", got)
	}
}

func TestPlanInversionBlockedIsNotCoolingFallback(t *testing.T) {
	f := newFixtureWithChannels(t, 2)
	tok0, tok1 := f.route.Channels[0].TokenID, f.route.Channels[1].TokenID
	f.key.InversionBlocks = inversionBlockFor(tok0, f.model, f.now.Add(domain.InversionBlockDuration))
	if err := f.store.SetCooldown(context.Background(), fmt.Sprintf("token:%d", tok1), f.now.Add(10*time.Minute), "rate_limited"); err != nil {
		t.Fatalf("set cooldown: %v", err)
	}
	plan := f.plan(t, f.input())
	if !plan.Degraded {
		t.Fatal("only the cooling candidate should be eligible for degraded fallback")
	}
	for _, cand := range plan.Candidates {
		switch cand.TokenID {
		case tok0:
			if cand.Reason != domain.ReasonInversionBlocked {
				t.Fatalf("blocked token promoted by fallback: %+v", cand)
			}
		case tok1:
			if cand.Reason != domain.ReasonAllCoolingFallback {
				t.Fatalf("cooling token reason = %q, want all_cooling_fallback", cand.Reason)
			}
		}
	}
}

func TestPlanAllInversionBlockedHasNoFallback(t *testing.T) {
	f := newFixtureWithChannels(t, 2)
	until := f.now.Add(domain.InversionBlockDuration)
	for _, channel := range f.route.Channels {
		f.key.InversionBlocks = append(f.key.InversionBlocks, domain.InversionBlock{
			TokenID: channel.TokenID, Model: f.model, State: domain.InversionBlockStateBlocked, Until: until,
		})
	}
	plan := f.plan(t, f.input())
	if plan.Degraded {
		t.Fatal("all inversion-blocked must not be marked degraded fallback")
	}
	if _, ok := plan.First(); ok {
		t.Fatal("inversion-blocked candidates must never be eligible")
	}
	if len(plan.Candidates) != 2 {
		t.Fatalf("candidates = %d, want 2 excluded rows", len(plan.Candidates))
	}
	for _, cand := range plan.Candidates {
		if cand.Reason != domain.ReasonInversionBlocked {
			t.Fatalf("reason = %q, want %q", cand.Reason, domain.ReasonInversionBlocked)
		}
	}
}

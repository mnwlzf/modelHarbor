package catalog

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestInversionBlockHidesOnlyBoundModelAndExpires(t *testing.T) {
	ctx := context.Background()
	f := seed(t)
	cat := f.build(t, nil)
	now := time.Now().UTC()
	key := enabledKey()
	key.InversionBlocks = []domain.InversionBlock{{
		TokenID: f.token.ID, Model: "alpha", State: domain.InversionBlockStateBlocked,
		Source: domain.InversionBlockSourceAuto, Until: now.Add(domain.InversionBlockDuration),
	}}
	names, err := cat.Visible(ctx, key)
	if err != nil {
		t.Fatalf("visible: %v", err)
	}
	if want := []string{"beta"}; !equalStrings(names, want) {
		t.Fatalf("visible with alpha blocked = %v, want %v", names, want)
	}
	if visible, reason := cat.Explain(ctx, key, "alpha"); visible || reason != domain.ReasonInversionBlocked {
		t.Fatalf("explain alpha = (%v, %q), want (false, %q)", visible, reason, domain.ReasonInversionBlocked)
	}
	// 其他下游 Key（无该记录）仍可见两个模型。
	names, err = cat.Visible(ctx, enabledKey())
	if err != nil || !equalStrings(names, []string{"alpha", "beta"}) {
		t.Fatalf("other downstream key visible = %v err=%v", names, err)
	}
	// TTL 到期后自动恢复可见。
	expired := key
	expired.InversionBlocks = []domain.InversionBlock{{
		TokenID: f.token.ID, Model: "alpha", State: domain.InversionBlockStateBlocked, Until: now.Add(-time.Second),
	}}
	names, err = cat.Visible(ctx, expired)
	if err != nil || !equalStrings(names, []string{"alpha", "beta"}) {
		t.Fatalf("expired block visible = %v err=%v", names, err)
	}
	// 手动解除的放行窗口不隐藏。
	released := key
	released.InversionBlocks = []domain.InversionBlock{{
		TokenID: f.token.ID, Model: "alpha", State: domain.InversionBlockStateReleased, Until: now.Add(time.Minute),
	}}
	names, err = cat.Visible(ctx, released)
	if err != nil || !equalStrings(names, []string{"alpha", "beta"}) {
		t.Fatalf("released snooze visible = %v err=%v", names, err)
	}
	if got := PreviewReason(domain.ReasonInversionBlocked); got != "inversion_blocked" {
		t.Fatalf("PreviewReason(inversion_blocked) = %q", got)
	}
}

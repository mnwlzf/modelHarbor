package gateway

import (
	"context"
	"net/http"
	"testing"

	"modelharbor/internal/domain"
	"modelharbor/internal/mockupstream"
	"modelharbor/internal/routing"
)

type inversionHookPlanner struct {
	inner routing.Engine
	after func()
}

func (p *inversionHookPlanner) Plan(ctx context.Context, in routing.Input) (routing.Plan, error) {
	plan, err := p.inner.Plan(ctx, in)
	if p.after != nil {
		p.after()
	}
	return plan, err
}

// TestInversionBlockRecheckedBeforeAttempt 覆盖 FR-RT-049：已规划候选在发包前被倒挂保护
// 禁用时不再出站，记一条未执行尝试并切到下一候选；其他上游 Key 仍可成功。
func TestInversionBlockRecheckedBeforeAttempt(t *testing.T) {
	env, _ := newMockEnv(t, mockupstream.Options{})
	second := env.addToken(t, testGoodUpstreamKey, 1)
	firstToken := env.tokens[0].ID
	hooked := false
	env.gw.planner = &inversionHookPlanner{
		inner: env.gw.planner,
		after: func() {
			if hooked {
				return
			}
			hooked = true
			if _, err := env.store.DisableKeyInversionBlock(env.ctx, env.keyID, firstToken, testPublicModel, env.clock.Now()); err != nil {
				t.Errorf("disable block: %v", err)
			}
		},
	}
	rec := env.post(t, "/v1/chat/completions", validChatBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	record := env.onlyRequest(t)
	attempts := env.attempts(t, record.ID)
	if len(attempts) != 2 {
		t.Fatalf("attempts = %d, want 2 (blocked + sent): %+v", len(attempts), attempts)
	}
	if attempts[0].TokenID != firstToken || attempts[0].Status != attemptFailed ||
		attempts[0].Data.ErrorCode != domain.ReasonInversionBlocked {
		t.Fatalf("first attempt should be blocked without sending: %+v", attempts[0])
	}
	if attempts[1].TokenID != second.ID || attempts[1].Status != attemptSucceeded {
		t.Fatalf("second attempt should succeed on other token: %+v", attempts[1])
	}
}

// TestInversionBlockedPlanNeverContactsUpstream 覆盖规划阶段即被禁用时直接 503，
// 不产生任何已发送尝试。
func TestInversionBlockedPlanNeverContactsUpstream(t *testing.T) {
	env, _ := newMockEnv(t, mockupstream.Options{})
	if _, err := env.store.DisableKeyInversionBlock(env.ctx, env.keyID, env.tokens[0].ID, testPublicModel, env.clock.Now()); err != nil {
		t.Fatalf("disable block: %v", err)
	}
	rec := env.post(t, "/v1/chat/completions", validChatBody)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503; body=%s", rec.Code, rec.Body.String())
	}
	if len(env.requests(t)) != 0 {
		t.Fatalf("blocked plan must not create a request or attempt any upstream: %+v", env.requests(t))
	}
}

package notifications

import (
	"context"
	"errors"
	"testing"

	"modelharbor/internal/domain"
)

func validRuleInput() domain.NotificationRuleInput {
	return domain.NotificationRuleInput{
		Name: "余额提醒", Kind: domain.NotificationKindBalanceLow, TypeVersion: 1, Enabled: true,
		NotificationRuleConfig: domain.NotificationRuleConfig{
			ModelNames: []string{" GPT-X ", "gpt-x"}, ThresholdUSD: "20", RecoveryThresholdUSD: "25.5",
			InitialEnabled: true, RepeatMode: domain.NotificationRepeatFixed, RepeatIntervalSeconds: 3600,
			RecoveryInitialEnabled: false, RecoveryRepeatMode: domain.NotificationRepeatNever,
		},
	}
}

func TestValidateRuleDecimalAndPolicyBoundaries(t *testing.T) {
	ctx := context.Background()
	in, err := validateRuleInput(ctx, nil, validRuleInput())
	if err != nil {
		t.Fatalf("valid rule rejected: %v", err)
	}
	if in.ThresholdUSD != "20.000000" || in.RecoveryThresholdUSD != "25.500000" {
		t.Fatalf("amounts must normalize as decimal strings: %+v", in)
	}
	if len(in.ModelNames) != 1 || in.ModelNames[0] != "gpt-x" {
		t.Fatalf("models not normalized/deduplicated: %+v", in.ModelNames)
	}
	badCases := map[string]func(*domain.NotificationRuleInput){
		"negative amount":          func(in *domain.NotificationRuleInput) { in.ThresholdUSD = "-1" },
		"float exponent":           func(in *domain.NotificationRuleInput) { in.ThresholdUSD = "1e3" },
		"over precision":           func(in *domain.NotificationRuleInput) { in.ThresholdUSD = "1.1234567" },
		"recovery below threshold": func(in *domain.NotificationRuleInput) { in.RecoveryThresholdUSD = "19.999999" },
		"invalid repeat mode":      func(in *domain.NotificationRuleInput) { in.RepeatMode = "hourly" },
		"repeat too short":         func(in *domain.NotificationRuleInput) { in.RepeatIntervalSeconds = 59 },
		"unknown event kind":       func(in *domain.NotificationRuleInput) { in.Kind = "anything.else" },
		"snapshot age too small":   func(in *domain.NotificationRuleInput) { in.MaxSnapshotAgeSeconds = 59 },
		"recipient duplicate":      func(in *domain.NotificationRuleInput) { in.RecipientIDs = []int64{1, 1} },
		"empty name":               func(in *domain.NotificationRuleInput) { in.Name = " " },
	}
	for name, mutate := range badCases {
		t.Run(name, func(t *testing.T) {
			candidate := validRuleInput()
			mutate(&candidate)
			_, err := validateRuleInput(ctx, nil, candidate)
			var svcErr *Error
			if !errors.As(err, &svcErr) || svcErr.Code != domain.CodeInvalidNotificationRule || svcErr.Status != 400 {
				t.Fatalf("err=%v want invalid_notification_rule", err)
			}
		})
	}
}

func TestValidateRuleAcceptsNeverWithoutInterval(t *testing.T) {
	in := validRuleInput()
	in.RepeatMode = domain.NotificationRepeatNever
	in.RepeatIntervalSeconds = 0
	got, err := validateRuleInput(context.Background(), nil, in)
	if err != nil || got.RepeatMode != domain.NotificationRepeatNever || got.RepeatIntervalSeconds != 0 {
		t.Fatalf("got=%+v err=%v", got, err)
	}
}

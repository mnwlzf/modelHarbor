package persistence

import (
	"context"
	"reflect"
	"testing"
	"time"
)

func TestProbeCostFactsSurviveEventPrune(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	at := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	in, out := int64(100), int64(20)
	eventID, err := s.AddProbeBillingEvent(ctx, ProbeBillingEvent{
		TokenID: 1, AccountID: 1, Model: "m", Protocol: "chat", Tier: "manual",
		Status: "passed", HTTPStatus: 200, At: at, InputTokens: &in, OutputTokens: &out,
	})
	if err != nil {
		t.Fatalf("add probe event: %v", err)
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE model_pool_probe_events SET cost_usd='0.5', cost_source='actual',
			input_tokens=100, output_tokens=20 WHERE id=?`, eventID); err != nil {
		t.Fatalf("set probe cost: %v", err)
	}

	filter := ReportFilter{Start: "2026-12-22", End: "2026-12-22"}
	before, err := s.ConsumptionReport(ctx, filter, now, time.UTC)
	if err != nil {
		t.Fatalf("consumption before prune: %v", err)
	}
	if before.Totals.Probe.ActualUSD == nil || *before.Totals.Probe.ActualUSD != "0.5" ||
		before.Totals.Probe.Calls != 1 || before.Totals.Probe.Unpriced != 0 {
		t.Fatalf("probe totals before prune = %+v, want 0.5 / 1 call / 0 unpriced", before.Totals.Probe)
	}

	res, err := s.PruneProbeHistory(ctx, now.Add(8*24*time.Hour), 7*24*time.Hour, 7*24*time.Hour, 1000, 10)
	if err != nil {
		t.Fatalf("prune probe history: %v", err)
	}
	if res.Events != 1 {
		t.Fatalf("pruned probe events = %d, want 1", res.Events)
	}
	var events, facts int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM model_pool_probe_events`).Scan(&events); err != nil {
		t.Fatalf("count events: %v", err)
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM model_pool_probe_cost_facts`).Scan(&facts); err != nil {
		t.Fatalf("count facts: %v", err)
	}
	if events != 0 || facts != 1 {
		t.Fatalf("after prune events/facts = %d/%d, want 0/1", events, facts)
	}

	after, err := s.ConsumptionReport(ctx, filter, now, time.UTC)
	if err != nil {
		t.Fatalf("consumption after prune: %v", err)
	}
	if !reflect.DeepEqual(before.Totals, after.Totals) {
		t.Fatalf("consumption totals changed after probe-event prune:\nbefore=%+v\nafter=%+v", before.Totals, after.Totals)
	}
	if after.Totals.Probe.ActualUSD == nil || *after.Totals.Probe.ActualUSD != "0.5" {
		t.Fatalf("probe cost lost after prune: %+v", after.Totals.Probe)
	}
}

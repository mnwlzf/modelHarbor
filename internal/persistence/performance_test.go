package persistence

import (
	"context"
	"strings"
	"testing"
	"time"
)

func queryPlan(t *testing.T, s *Store, query string, args ...any) string {
	t.Helper()
	rows, err := s.db.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("explain query: %v", err)
	}
	defer rows.Close()
	var parts []string
	for rows.Next() {
		var id, parent, notUsed int
		var detail string
		if err := rows.Scan(&id, &parent, &notUsed, &detail); err != nil {
			t.Fatalf("scan query plan: %v", err)
		}
		parts = append(parts, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate query plan: %v", err)
	}
	return strings.Join(parts, "\n")
}

func TestHotQueryPlansUseIndexes(t *testing.T) {
	s := openTestStore(t)
	cases := []struct {
		name  string
		query string
		args  []any
		want  []string
		avoid []string
	}{
		{
			name: "probe decisions timeline",
			query: `SELECT id FROM model_pool_probe_decisions
				WHERE at_ms >= ? ORDER BY at_ms DESC, id DESC LIMIT 50`,
			args:  []any{int64(1)},
			want:  []string{"idx_probe_decisions_at_ms_id"},
			avoid: []string{"TEMP B-TREE FOR ORDER BY"},
		},
		{
			name: "key latest request",
			query: `SELECT k.id,
				(SELECT r.started_at FROM proxy_requests r WHERE r.key_id=k.id
				 ORDER BY r.started_at_ms DESC, r.id DESC LIMIT 1)
				FROM downstream_keys k ORDER BY k.id`,
			want:  []string{"idx_proxy_requests_key_started_ms_id"},
			avoid: []string{"TEMP B-TREE FOR ORDER BY"},
		},
		{
			name: "token log rate",
			query: `SELECT rate FROM token_log_rates WHERE token_id=?
				ORDER BY occurred_at_ms DESC, id DESC LIMIT 1`,
			args:  []any{int64(1)},
			want:  []string{"idx_token_log_rates_token_ms_id"},
			avoid: []string{"TEMP B-TREE FOR ORDER BY"},
		},
		{
			name: "billing match prune",
			query: `DELETE FROM billing_ledger WHERE EXISTS(
				SELECT 1 FROM billing_matches m
				WHERE m.account_id=billing_ledger.account_id
				  AND m.external_id=billing_ledger.external_id
				  AND m.account_epoch=COALESCE((SELECT management_epoch FROM accounts WHERE id=m.account_id),0))`,
			want:  []string{"idx_billing_matches_account_external_epoch"},
			avoid: []string{"SCAN billing_matches", "SCAN m"},
		},
		{
			name: "request model filter",
			query: `SELECT id FROM proxy_requests WHERE model_norm IN (?)
				ORDER BY id DESC LIMIT 20`,
			args: []any{"deepseek-v4.1-flash"},
			want: []string{"idx_proxy_requests_model_norm_id"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plan := queryPlan(t, s, tc.query, tc.args...)
			for _, want := range tc.want {
				if !strings.Contains(plan, want) {
					t.Errorf("plan does not use %q:\n%s", want, plan)
				}
			}
			for _, avoid := range tc.avoid {
				if strings.Contains(plan, avoid) {
					t.Errorf("plan still contains %q:\n%s", avoid, plan)
				}
			}
		})
	}
}

func TestPruneProbeHistory(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 22, 4, 0, 0, 0, time.UTC)
	old := now.Add(-8 * 24 * time.Hour)
	for _, at := range []time.Time{old, now} {
		if err := s.AddProbeDecision(ctx, 1, "probed", "passed", "", at); err != nil {
			t.Fatal(err)
		}
		if _, err := s.AddProbeEvent(ctx, 1, "m", "chat", "manual", "passed", 200, "", "", 1, at); err != nil {
			t.Fatal(err)
		}
		if err := s.AddFirstRead(ctx, "site:1", "probe", at, 1); err != nil {
			t.Fatal(err)
		}
		if err := s.AddOriginRead(ctx, "site:1", "probe", at, 1); err != nil {
			t.Fatal(err)
		}
		if err := s.AddTransportFailure(ctx, 1, 2, at, "upstream_timeout"); err != nil {
			t.Fatal(err)
		}
	}
	// 19h 前保留（48h 窗口内），49h 前的读取预算应清除。
	if err := s.AddFirstRead(ctx, "site:1", "probe", now.Add(-49*time.Hour), 1); err != nil {
		t.Fatal(err)
	}
	if err := s.AddOriginRead(ctx, "site:1", "probe", now.Add(-49*time.Hour), 1); err != nil {
		t.Fatal(err)
	}
	if err := s.AddTransportFailure(ctx, 1, 2, now.Add(-49*time.Hour), "upstream_timeout"); err != nil {
		t.Fatal(err)
	}
	res, err := s.PruneProbeHistory(ctx, now, 7*24*time.Hour, 7*24*time.Hour, 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if res.Decisions != 1 || res.Events != 1 || res.FirstReads != 2 || res.OriginReads != 2 || res.TransportFailures != 2 {
		t.Fatalf("prune result = %+v", res)
	}
	for table, want := range map[string]int{
		"model_pool_probe_decisions": 1, "model_pool_probe_events": 1,
		"model_pool_first_reads": 1, "model_pool_origin_reads": 1, "model_pool_transport_failures": 1,
	} {
		var got int
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("%s rows=%d, want %d", table, got, want)
		}
	}
}

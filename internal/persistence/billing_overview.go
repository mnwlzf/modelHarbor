package persistence

import (
	"context"
	"sort"
	"time"

	"modelharbor/internal/domain"
)

const (
	billingTelemetryRetention = 7 * 24 * time.Hour
	billingOverviewWindow     = 24
)

// BillingReadSample is one measured upstream usage page read. It is telemetry only:
// no credential, response body or raw upstream error is stored here.
//
// FR-BILL-038: the cursor outcome fields (NextPage, ScanCount, CheckpointHit,
// Approximate, CheckpointID, CheckpointTime, NextAt) record the task cursor as it
// stood after the read. Failed reads leave NextPage at 0 (rendered as null) because
// no page was committed; zero/empty values mean "not recorded" for legacy rows.
type BillingReadSample struct {
	ReadID         string
	AccountID      int64
	SiteID         int64
	Model          string
	Day            string
	Page           int
	PageSize       int
	Outcome        string
	Records        int
	Total          int
	ElapsedMs      int64
	ErrorCode      string
	NextPage       int
	ScanCount      int
	CheckpointHit  bool
	Approximate    bool
	CheckpointID   int64
	CheckpointTime time.Time
	NextAt         time.Time
	At             time.Time
}

// RecordBillingReadSample persists one page-read latency sample and prunes samples
// older than seven days. FR-BILL-037: observation must not affect the worker outcome;
// callers treat a telemetry failure as non-fatal.
func (s *Store) RecordBillingReadSample(ctx context.Context, in BillingReadSample) error {
	if in.At.IsZero() {
		in.At = time.Now().UTC()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin billing read sample", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO billing_read_telemetry(read_id,account_id,site_id,model,day,page,page_size,outcome,records,total,elapsed_ms,error_code,
			next_page,scan_count,checkpoint_hit,approximate,checkpoint_id,checkpoint_time,next_at,at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		in.ReadID, in.AccountID, in.SiteID, in.Model, in.Day, in.Page, in.PageSize, in.Outcome,
		in.Records, in.Total, in.ElapsedMs, in.ErrorCode,
		in.NextPage, in.ScanCount, boolInt(in.CheckpointHit), boolInt(in.Approximate),
		in.CheckpointID, billingTime(in.CheckpointTime), billingTime(in.NextAt), billingTime(in.At)); err != nil {
		return wrap("insert billing read sample", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM billing_read_telemetry WHERE at < ?`,
		billingTime(in.At.Add(-billingTelemetryRetention))); err != nil {
		return wrap("prune billing read samples", err)
	}
	return wrap("commit billing read sample", tx.Commit())
}

// BillingOverview assembles the read-only 值班总览 response (FR-BILL-037 / FR-UI-029).
// It reuses BillingSync as the single source of truth for freshness and scope progress,
// then adds queue mix, a complete 24-business-hour event series, ledger key diagnostics
// and page-read latency telemetry. It never writes billing_reads or calls upstream.
func (s *Store) BillingOverview(ctx context.Context, now time.Time, loc *time.Location, enabled bool) (domain.BillingOverview, error) {
	out := domain.BillingOverview{}
	sync, err := s.BillingSync(ctx, now, loc, enabled)
	if err != nil {
		return out, err
	}
	out.BillingSync = sync
	if loc == nil {
		loc = time.UTC
	}

	// Queue composition: pending rows grouped by account and model.
	rows, err := s.db.QueryContext(ctx, `
		SELECT p.account_id, COALESCE(a.name,''), p.model, COUNT(*)
		FROM billing_pending p LEFT JOIN accounts a ON a.id = p.account_id
		WHERE p.status = ?
		GROUP BY p.account_id, p.model
		ORDER BY COUNT(*) DESC, p.account_id, p.model LIMIT 12`, domain.BillingStatusPending)
	if err != nil {
		return out, wrap("billing overview pending buckets", err)
	}
	for rows.Next() {
		var b domain.BillingPendingBucket
		if err := rows.Scan(&b.AccountID, &b.AccountName, &b.Model, &b.Rows); err != nil {
			rows.Close()
			return out, wrap("scan billing overview pending bucket", err)
		}
		out.PendingByModel = append(out.PendingByModel, b)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return out, wrap("iterate billing overview pending buckets", err)
	}
	rows.Close()
	if out.PendingByModel == nil {
		out.PendingByModel = []domain.BillingPendingBucket{}
	}

	// 24 complete business-local hours ending before the current hour.
	localNow := now.In(loc)
	end := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), localNow.Hour(), 0, 0, 0, loc)
	start := end.Add(-(billingOverviewWindow - 1) * time.Hour)
	hourly := make([]domain.BillingOverviewHour, billingOverviewWindow)
	index := make(map[int64]int, billingOverviewWindow)
	for i := range hourly {
		st := start.Add(time.Duration(i) * time.Hour)
		hourly[i].Start = st
		index[st.UTC().Unix()] = i
	}
	bucketOf := func(t time.Time) (int, bool) {
		l := t.In(loc)
		h := time.Date(l.Year(), l.Month(), l.Day(), l.Hour(), 0, 0, 0, loc)
		i, ok := index[h.UTC().Unix()]
		return i, ok
	}
	from, to := billingTime(start), billingTime(end)
	addEvents := func(query string, assign func(*domain.BillingOverviewHour, int)) error {
		r, err := s.db.QueryContext(ctx, query, from, to)
		if err != nil {
			return err
		}
		defer r.Close()
		for r.Next() {
			var bucket string
			var count int
			if err := r.Scan(&bucket, &count); err != nil {
				return err
			}
			t, err := time.Parse("2006-01-02T15", bucket)
			if err != nil {
				continue
			}
			if i, ok := bucketOf(t); ok {
				assign(&hourly[i], count)
			}
		}
		return r.Err()
	}
	// 账单时间统一为固定宽度 UTC，按 UTC 小时分组后再映回业务时区，避免把窗口内
	// 每一行事件都搬到 Go 里分桶。
	if err := addEvents(`SELECT substr(queued_at,1,13), COUNT(*) FROM billing_pending
		WHERE queued_at >= ? AND queued_at < ? GROUP BY 1`,
		func(h *domain.BillingOverviewHour, n int) { h.Arrivals += n }); err != nil {
		return out, wrap("billing overview hourly arrivals", err)
	}
	if err := addEvents(`SELECT substr(matched_at,1,13), COUNT(*) FROM billing_matches
		WHERE matched_at >= ? AND matched_at < ? GROUP BY 1`,
		func(h *domain.BillingOverviewHour, n int) { h.Matched += n }); err != nil {
		return out, wrap("billing overview hourly matches", err)
	}
	out.Hourly = hourly

	// Ledger cache diagnostics. PendingKeyMatch mirrors the strict correlation key
	// (account, request_id, model) before the worker's uniqueness/epoch guards.
	nowText := billingTime(now)
	var ledger domain.BillingLedgerSummary
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*),
		       COALESCE(SUM(CASE WHEN expires_at <= ? THEN 1 ELSE 0 END),0),
		       COALESCE(SUM(CASE WHEN conflicted <> 0 THEN 1 ELSE 0 END),0)
		FROM billing_ledger`, nowText).Scan(&ledger.Rows, &ledger.Expired, &ledger.Conflicts); err != nil {
		return out, wrap("billing overview ledger summary", err)
	}
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM billing_ledger l
		WHERE l.conflicted = 0 AND l.expires_at > ?
		  AND EXISTS(
		    SELECT 1 FROM billing_pending p
		    WHERE p.account_id = l.account_id AND p.upstream_id = l.request_id
		      AND p.model = l.model AND p.status = ?
		  )`, nowText, domain.BillingStatusPending).Scan(&ledger.PendingKeyMatch); err != nil {
		return out, wrap("billing overview ledger key match", err)
	}
	out.Ledger = ledger

	// Read latency telemetry for the last 24 hours. No samples => null (unknown), never zero.
	since := billingTime(now.Add(-billingOverviewWindow * time.Hour))
	trows, err := s.db.QueryContext(ctx, `
		SELECT outcome, elapsed_ms FROM billing_read_telemetry WHERE at >= ? ORDER BY elapsed_ms ASC`, since)
	if err != nil {
		return out, wrap("billing overview read telemetry", err)
	}
	latencies := make([]int64, 0, 256)
	failures := 0
	var total int64
	for trows.Next() {
		var outcome string
		var ms int64
		if err := trows.Scan(&outcome, &ms); err != nil {
			trows.Close()
			return out, wrap("scan billing overview read telemetry", err)
		}
		if ms < 0 {
			ms = 0
		}
		latencies = append(latencies, ms)
		total += ms
		if outcome != "committed" {
			failures++
		}
	}
	if err := trows.Err(); err != nil {
		trows.Close()
		return out, wrap("iterate billing overview read telemetry", err)
	}
	trows.Close()
	if len(latencies) > 0 {
		sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
		at := func(p float64) int64 {
			idx := int(p*float64(len(latencies))+0.999999999) - 1
			if idx < 0 {
				idx = 0
			}
			if idx >= len(latencies) {
				idx = len(latencies) - 1
			}
			return latencies[idx]
		}
		out.ReadTelemetry = &domain.BillingReadTelemetry{
			WindowHours: billingOverviewWindow,
			Samples:     len(latencies),
			Failures:    failures,
			AvgMs:       total / int64(len(latencies)),
			P50Ms:       at(0.50),
			P90Ms:       at(0.90),
			P95Ms:       at(0.95),
			MaxMs:       latencies[len(latencies)-1],
		}
	}
	return out, nil
}

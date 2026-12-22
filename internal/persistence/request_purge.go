package persistence

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// RequestPurgePreview is a read-only description of which request logs can be cleared.
//
// FR-UI-028: clearing request logs is independent from billing. A terminal request is
// eligible only when every upstream-sent attempt has already entered billing_pending.
// In-flight requests, requests inside the retention cutoff, and upstream attempts not
// yet seeded for reconciliation are always retained. Billing rows, matches, tasks,
// settings, keys and credentials are never deleted by the cleanup.
type RequestPurgePreview struct {
	Before                    string `json:"before,omitempty"`
	EligibleRequests          int    `json:"eligibleRequests"`
	EligibleAttempts          int    `json:"eligibleAttempts"`
	RetainedBillingRequests   int    `json:"retainedBillingRequests"`
	CarriedCommitmentRequests int    `json:"carriedCommitmentRequests"`
	CarriedCommitmentMicro    int64  `json:"carriedCommitmentMicro"`
	RunningRequests           int    `json:"runningRequests"`
	RecentRequests            int    `json:"recentRequests"`
	UnseededRequests          int    `json:"unseededRequests"`
	TotalRequests             int    `json:"totalRequests"`
}

// RequestPurgeResult reports the exact rows removed and retained side effects carried
// into other tables by one successful cleanup transaction.
type RequestPurgeResult struct {
	Before                    string `json:"before,omitempty"`
	DeletedRequests           int    `json:"deletedRequests"`
	DeletedAttempts           int    `json:"deletedAttempts"`
	RetainedBillingRequests   int    `json:"retainedBillingRequests"`
	CarriedCommitmentRequests int    `json:"carriedCommitmentRequests"`
	CarriedCommitmentMicro    int64  `json:"carriedCommitmentMicro"`
}

type requestPurgeRow struct {
	id         int64
	category   string
	keyID      int64
	startedAt  string
	commitment int64
	hasBilling bool
	attempts   int
}

const (
	purgeCategoryEligible = "eligible"
	purgeCategoryRunning  = "running"
	purgeCategoryRecent   = "recent"
	purgeCategoryUnseeded = "unseeded"
)

type purgeQueryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// classifyRequests classifies every request in one pass. Classification order is
// deliberate: in-flight requests are retained first; recent terminal requests are next;
// then terminal requests with upstream-sent attempts still missing from billing_pending;
// only the remainder is eligible. The query is shared by preview and destructive
// execution so their definition of safety cannot drift.
func classifyRequests(ctx context.Context, q purgeQueryer, before *time.Time) (RequestPurgePreview, []requestPurgeRow, error) {
	cutoff := ""
	cutoffMS := int64(-1)
	if before != nil {
		cutoff = FormatTime(*before)
		cutoffMS = ceilUnixMilli(*before)
	}
	rows, err := q.QueryContext(ctx, `
		WITH params AS (SELECT ? AS cutoff_ms),
		classified AS (
			SELECT r.id AS id,
				COALESCE(r.key_id, 0) AS key_id,
				r.started_at AS started_at,
				COALESCE(r.settled_micro, r.reserved_micro, 0) AS commitment,
				CASE WHEN EXISTS (SELECT 1 FROM billing_pending p WHERE p.request_id = r.id)
					OR EXISTS (SELECT 1 FROM billing_matches m WHERE m.request_id = r.id)
					THEN 1 ELSE 0 END AS has_billing,
				CASE
					WHEN r.status = 'running'
						OR EXISTS (SELECT 1 FROM proxy_attempts a
							WHERE a.request_id = r.id AND a.status = 'running') THEN 'running'
					WHEN (SELECT cutoff_ms FROM params) >= 0
						AND r.started_at_ms >= (SELECT cutoff_ms FROM params) THEN 'recent'
					WHEN EXISTS (
						SELECT 1 FROM proxy_attempts a
						WHERE a.request_id = r.id
							AND COALESCE(CAST(json_extract(a.data, '$.upstreamSent') AS INTEGER), 0) = 1
							AND NOT EXISTS (
								SELECT 1 FROM billing_pending p
								WHERE p.request_id = r.id AND p.sequence = a.sequence
							)
					) THEN 'unseeded'
					ELSE 'eligible'
				END AS category
			FROM proxy_requests r
		)
		SELECT c.id, c.category, c.key_id, c.started_at, c.commitment, c.has_billing,
			(SELECT COUNT(*) FROM proxy_attempts a WHERE a.request_id = c.id)
		FROM classified c ORDER BY c.id`, cutoffMS)
	if err != nil {
		return RequestPurgePreview{}, nil, wrap("classify request logs", err)
	}
	defer rows.Close()
	preview := RequestPurgePreview{Before: cutoff}
	result := make([]requestPurgeRow, 0, 64)
	for rows.Next() {
		var row requestPurgeRow
		var hasBilling int
		if err := rows.Scan(&row.id, &row.category, &row.keyID, &row.startedAt, &row.commitment, &hasBilling, &row.attempts); err != nil {
			return preview, nil, wrap("scan request log classification", err)
		}
		row.hasBilling = hasBilling != 0
		result = append(result, row)
		preview.TotalRequests++
		switch row.category {
		case purgeCategoryEligible:
			preview.EligibleRequests++
			preview.EligibleAttempts += row.attempts
			if row.hasBilling {
				preview.RetainedBillingRequests++
			}
			if row.keyID > 0 && row.commitment != 0 {
				preview.CarriedCommitmentRequests++
				preview.CarriedCommitmentMicro += row.commitment
			}
		case purgeCategoryRunning:
			preview.RunningRequests++
		case purgeCategoryRecent:
			preview.RecentRequests++
		case purgeCategoryUnseeded:
			preview.UnseededRequests++
		}
	}
	if err := rows.Err(); err != nil {
		return preview, nil, wrap("iterate request log classification", err)
	}
	return preview, result, nil
}

// PreviewRequestPurge describes the logs that would be removed for an optional cutoff.
// It never mutates data and is safe to call repeatedly.
func (s *Store) PreviewRequestPurge(ctx context.Context, before *time.Time) (RequestPurgePreview, error) {
	preview, _, err := classifyRequests(ctx, s.db, before)
	return preview, err
}

// PurgeRequestLogs removes eligible proxy_requests and their proxy_attempts in one
// transaction. Reconciliation data is retained: billing rows and matches stay in place,
// lifetime budget commitments are carried into downstream_keys.committed_offset_micro,
// and the latest key usage time is carried into downstream_keys.last_used_at. If any
// deletion or carry update fails, the whole transaction rolls back.
func (s *Store) PurgeRequestLogs(ctx context.Context, before *time.Time) (RequestPurgeResult, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return RequestPurgeResult{}, wrap("begin request log purge", err)
	}
	defer tx.Rollback()

	preview, rows, err := classifyRequests(ctx, tx, before)
	if err != nil {
		return RequestPurgeResult{}, err
	}
	ids := make([]int64, 0, preview.EligibleRequests)
	carried := make(map[int64]int64)
	latestUsed := make(map[int64]time.Time)
	carriedRequests := 0
	carriedMicro := int64(0)
	for _, row := range rows {
		if row.category != purgeCategoryEligible {
			continue
		}
		ids = append(ids, row.id)
		if row.keyID <= 0 {
			continue
		}
		if row.commitment != 0 {
			carried[row.keyID] += row.commitment
			carriedRequests++
			carriedMicro += row.commitment
		}
		if started := parseTime(row.startedAt); !started.IsZero() {
			if previous, ok := latestUsed[row.keyID]; !ok || started.After(previous) {
				latestUsed[row.keyID] = started
			}
		}
	}

	// FR-DK-025: deleting logs must not free lifetime budget. Carry their committed
	// amounts into the key-owned offset in the same transaction as the deletion.
	for keyID, amount := range carried {
		if _, err := tx.ExecContext(ctx, `
			UPDATE downstream_keys
			SET committed_offset_micro = committed_offset_micro + ?
			WHERE id = ?`, amount, keyID); err != nil {
			return RequestPurgeResult{}, wrap("carry key budget commitment", err)
		}
	}
	// FR-UI-015: key last-used is derived from logs; retain the newest deleted time.
	for keyID, started := range latestUsed {
		latest := FormatTime(started)
		var current string
		err := tx.QueryRowContext(ctx, `SELECT last_used_at FROM downstream_keys WHERE id = ?`, keyID).Scan(&current)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return RequestPurgeResult{}, wrap("read key last used time", err)
		}
		if current != "" && !parseTime(current).Before(started) {
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE downstream_keys SET last_used_at = ? WHERE id = ?`, latest, keyID); err != nil {
			return RequestPurgeResult{}, wrap("carry key last used time", err)
		}
	}

	result := RequestPurgeResult{
		Before:                    preview.Before,
		RetainedBillingRequests:   preview.RetainedBillingRequests,
		CarriedCommitmentRequests: carriedRequests,
		CarriedCommitmentMicro:    carriedMicro,
	}
	const chunkSize = 300
	for start := 0; start < len(ids); start += chunkSize {
		end := start + chunkSize
		if end > len(ids) {
			end = len(ids)
		}
		chunk := ids[start:end]
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		attemptRes, err := tx.ExecContext(ctx, `DELETE FROM proxy_attempts WHERE request_id IN (`+placeholders+`)`, args...)
		if err != nil {
			return RequestPurgeResult{}, wrap("delete request attempts", err)
		}
		attemptCount, err := attemptRes.RowsAffected()
		if err != nil {
			return RequestPurgeResult{}, wrap("count deleted request attempts", err)
		}
		requestRes, err := tx.ExecContext(ctx, `DELETE FROM proxy_requests WHERE id IN (`+placeholders+`)`, args...)
		if err != nil {
			return RequestPurgeResult{}, wrap("delete request logs", err)
		}
		requestCount, err := requestRes.RowsAffected()
		if err != nil {
			return RequestPurgeResult{}, wrap("count deleted request logs", err)
		}
		result.DeletedAttempts += int(attemptCount)
		result.DeletedRequests += int(requestCount)
	}
	if err := tx.Commit(); err != nil {
		return RequestPurgeResult{}, wrap("commit request log purge", err)
	}
	return result, nil
}

// Compile-time assertion that sql.DB satisfies the query surface used above.
var _ purgeQueryer = (*sql.DB)(nil)

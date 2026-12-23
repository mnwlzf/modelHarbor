package app

import (
	"context"
	"time"
)

// Request-log retention (NFR-REL-009 / FR-UI-028 / FR-UI-037): the admin-configurable retention
// applies only to proxy_requests + proxy_attempts. The hourly job reuses the exact
// safe-purge predicate shared with the manual cleanup and deletes in bounded batches.
const (
	requestLogRetentionInterval   = time.Hour
	requestLogRetentionBatchSize  = 500
	requestLogRetentionMaxBatches = 20
)

// runRequestLogRetention starts the hourly retention loop. It runs one pass at startup
// and then once per hour until ctx is cancelled. It is not started when workers are
// disabled (NFR-OPS-001 MODELHARBOR_DISABLE_WORKERS).
func (a *App) runRequestLogRetention(ctx context.Context) {
	a.pruneRequestLogRetentionOnce(ctx, a.Clock.Now())
	ticker := time.NewTicker(requestLogRetentionInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.pruneRequestLogRetentionOnce(ctx, a.Clock.Now())
		}
	}
}

// pruneRequestLogRetentionOnce removes at most requestLogRetentionMaxBatches batches.
// A batch is one transaction (including the key budget/last-used carry), so a large
// backlog can never hold SQLite's single writer connection for the whole cleanup.
func (a *App) pruneRequestLogRetentionOnce(ctx context.Context, now time.Time) {
	days, err := a.Store.GetRequestLogRetentionDays(ctx, a.Config.RequestLogRetentionDays)
	if err != nil {
		if a.Logger != nil {
			a.Logger.Warn("request_log.retention_failed", "error_class", "storage_error")
		}
		return
	}
	cutoff := now.UTC().Add(-time.Duration(days) * 24 * time.Hour)

	var deletedRequests, deletedAttempts int
	var carriedRequests int
	var carriedMicro int64
	afterID := int64(0)
	for batch := 0; batch < requestLogRetentionMaxBatches; batch++ {
		if err := ctx.Err(); err != nil {
			return
		}
		result, lastID, err := a.Store.PurgeRequestLogsBatch(ctx, cutoff, afterID, requestLogRetentionBatchSize)
		if err != nil {
			if a.Logger != nil {
				a.Logger.Warn("request_log.retention_failed", "error_class", "storage_error")
			}
			// Earlier batches are already committed; the next hourly pass retries the rest.
			break
		}
		deletedRequests += result.DeletedRequests
		deletedAttempts += result.DeletedAttempts
		carriedRequests += result.CarriedCommitmentRequests
		carriedMicro += result.CarriedCommitmentMicro
		if result.DeletedRequests == 0 {
			break
		}
		afterID = lastID
		if result.DeletedRequests < requestLogRetentionBatchSize {
			break
		}
	}

	if deletedRequests > 0 && a.Logger != nil {
		a.Logger.Info("request_log.retention_pruned",
			"deletedRequests", deletedRequests,
			"deletedAttempts", deletedAttempts,
			"carriedCommitmentRequests", carriedRequests,
			"carriedCommitmentMicro", carriedMicro,
			"retentionDays", days)
	}
}

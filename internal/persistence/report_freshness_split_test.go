package persistence

import (
	"context"
	"testing"

	"modelharbor/internal/domain"
)

// FR-BILL-018 / FR-UI-029：待回写总数与最久等待保持全量口径；另按来源尝试状态
// 拆出正常待回写与上游失败待确认。失败/取消/结果未知行仍为 pending，但不参与
// 正常回写停滞判定；尝试日志缺失时保守归入正常待回写。
func TestFreshnessSplitsNormalAndUpstreamFailedPending(t *testing.T) {
	f := newReportFixture(t)
	seed := f.seedDefault()
	addPending := func(model, queuedAt, matchedAt, status, attemptStatus string) {
		t.Helper()
		requestID := f.newRequest(seed.keyID)
		f.insertBilling(rptBillingRow{
			requestID: requestID, sequence: 1, keyID: seed.keyID,
			accountID: seed.accountID, siteID: seed.siteID, tokenID: seed.tokenID,
			model: model, day: "2026-12-15", status: status, queuedAt: queuedAt, matchedAt: matchedAt,
		})
		if attemptStatus != "" {
			f.exec(`INSERT INTO proxy_attempts(request_id,sequence,token_id,status,data) VALUES(?,1,?,?, '{}')`,
				requestID, seed.tokenID, attemptStatus)
		}
	}
	// 正常积压：succeeded（最久 30 分钟）与尝试日志缺失（10 分钟，保守计入）。
	addPending("normal-ok", "2026-12-15T00:30:00Z", "", domain.BillingStatusPending, domain.RequestSucceeded)
	addPending("normal-orphan-log", "2026-12-15T00:50:00Z", "", domain.BillingStatusPending, "")
	// 上游失败待确认：failed（4 小时）、outcome_unknown（2 小时）、cancelled（15 分钟）。
	addPending("failed-rejected", "2026-12-14T21:00:00Z", "", domain.BillingStatusPending, domain.RequestFailed)
	addPending("failed-unknown", "2026-12-14T23:00:00Z", "", domain.BillingStatusPending, domain.RequestUnknown)
	addPending("failed-cancelled", "2026-12-15T00:45:00Z", "", domain.BillingStatusPending, domain.RequestCancelled)
	// 非 pending 行不计入任何一类。
	addPending("matched-ok", "2026-12-15T00:55:00Z", "2026-12-15T00:58:00Z", domain.BillingStatusMatched, domain.RequestSucceeded)
	addPending("expired-failed", "2026-12-15T00:56:00Z", "", domain.BillingStatusExpired, domain.RequestFailed)

	got, err := f.store.reportFreshness(context.Background(), f.now, f.loc)
	if err != nil {
		t.Fatalf("reportFreshness: %v", err)
	}
	if got.PendingRows != 5 || got.OldestPendingMinutes == nil || *got.OldestPendingMinutes != 240 {
		t.Fatalf("total pending = %d/%v, want 5/240", got.PendingRows, got.OldestPendingMinutes)
	}
	if got.NormalPendingRows != 2 || got.OldestNormalPendingMinutes == nil || *got.OldestNormalPendingMinutes != 30 {
		t.Fatalf("normal pending = %d/%v, want 2/30", got.NormalPendingRows, got.OldestNormalPendingMinutes)
	}
	if got.UpstreamFailedPendingRows != 3 || got.OldestUpstreamFailedPendingMinutes == nil || *got.OldestUpstreamFailedPendingMinutes != 240 {
		t.Fatalf("upstream failed pending = %d/%v, want 3/240", got.UpstreamFailedPendingRows, got.OldestUpstreamFailedPendingMinutes)
	}
	if got.NormalPendingRows+got.UpstreamFailedPendingRows != got.PendingRows {
		t.Fatalf("split does not add up: %d+%d != %d", got.NormalPendingRows, got.UpstreamFailedPendingRows, got.PendingRows)
	}
}

// 只有上游失败待确认行时，正常待回写计数为真实 0、最久等待未知为 nil；总量仍如实保留。
func TestFreshnessOnlyUpstreamFailedPendingKeepsNormalBucketEmpty(t *testing.T) {
	f := newReportFixture(t)
	seed := f.seedDefault()
	requestID := f.newRequest(seed.keyID)
	f.insertBilling(rptBillingRow{
		requestID: requestID, sequence: 1, keyID: seed.keyID,
		accountID: seed.accountID, siteID: seed.siteID, tokenID: seed.tokenID,
		model: "failed-only", day: "2026-12-15", status: domain.BillingStatusPending,
		queuedAt: "2026-12-14T22:00:00Z",
	})
	f.exec(`INSERT INTO proxy_attempts(request_id,sequence,token_id,status,data) VALUES(?,1,?,?, '{}')`,
		requestID, seed.tokenID, domain.RequestFailed)

	got, err := f.store.reportFreshness(context.Background(), f.now, f.loc)
	if err != nil {
		t.Fatalf("reportFreshness: %v", err)
	}
	if got.PendingRows != 1 || got.OldestPendingMinutes == nil || *got.OldestPendingMinutes != 180 {
		t.Fatalf("total pending = %d/%v, want 1/180", got.PendingRows, got.OldestPendingMinutes)
	}
	if got.NormalPendingRows != 0 || got.OldestNormalPendingMinutes != nil {
		t.Fatalf("normal pending = %d/%v, want 0/nil", got.NormalPendingRows, got.OldestNormalPendingMinutes)
	}
	if got.UpstreamFailedPendingRows != 1 || got.OldestUpstreamFailedPendingMinutes == nil || *got.OldestUpstreamFailedPendingMinutes != 180 {
		t.Fatalf("upstream failed pending = %d/%v, want 1/180", got.UpstreamFailedPendingRows, got.OldestUpstreamFailedPendingMinutes)
	}
}

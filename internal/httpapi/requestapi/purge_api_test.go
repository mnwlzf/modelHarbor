package requestapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func postPurgeJSON(t *testing.T, srv string, path, body string, out any) int {
	t.Helper()
	resp, err := http.Post(srv+path, "application/json", bytes.NewBufferString(body))
	if err != nil {
		t.Fatalf("POST %s: %v", path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read %s response: %v", path, err)
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			t.Fatalf("decode %s response %s: %v", path, raw, err)
		}
	}
	return resp.StatusCode
}

func TestRequestPurgePreviewAndExecuteOnlySafeLogs(t *testing.T) {
	store := newTestStore(t)
	ctx := context.Background()
	now := time.Now().UTC()
	cutoff := now.Add(-time.Hour)
	old := now.Add(-2 * time.Hour)
	site, err := store.CreateSite(ctx, domain.Site{
		Name: "purge-site", Platform: domain.PlatformSub2API,
		BaseURL: "https://up.example.com", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create purge site: %v", err)
	}
	account, err := store.CreateAccount(ctx, domain.Account{
		SiteID: site.ID, Name: "purge-account", Credential: "enc", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create purge account: %v", err)
	}
	token, err := store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: account.ID, Name: "purge-token", Credential: "enc", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create purge token: %v", err)
	}
	mk := func(started time.Time, reqStatus string, upstreamSent bool, attemptRunning bool) int64 {
		id, err := store.CreateRequest(ctx, domain.RequestRecord{
			StartedAt: started, Status: reqStatus,
			Data: domain.RequestData{Model: "purge-model", Protocol: domain.ProtocolChat},
		})
		if err != nil {
			t.Fatalf("create purge fixture request: %v", err)
		}
		attemptStatus := reqStatus
		if attemptRunning {
			attemptStatus = domain.RequestRunning
		}
		if err := store.AddAttempt(ctx, domain.Attempt{
			RequestID: id, Sequence: 1, TokenID: token.ID, Status: attemptStatus,
			Data: domain.AttemptData{
				UpstreamSent: upstreamSent, UpstreamModel: "purge-model",
				UpstreamClientRequestID: "cid-purge-api",
			},
		}); err != nil {
			t.Fatalf("add purge fixture attempt: %v", err)
		}
		return id
	}
	eligible := mk(old, domain.RequestSucceeded, false, false)
	billable := mk(old, domain.RequestSucceeded, true, false)
	recent := mk(now.Add(-time.Minute), domain.RequestSucceeded, false, false)
	running := mk(old, domain.RequestRunning, false, false)
	attemptRunning := mk(old, domain.RequestSucceeded, false, true)
	if err := store.SeedBillingPending(ctx, now); err != nil {
		t.Fatalf("seed purge billing row: %v", err)
	}
	// A real upstream attempt created after seeding has not entered billing_pending yet;
	// it must be retained so the next billing seed round can still account for it.
	unseeded := mk(old, domain.RequestSucceeded, true, false)

	srv := newTestServer(t, store)
	var preview struct {
		Before                    string `json:"before"`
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
	beforeText := cutoff.Format(time.RFC3339Nano)
	if status := postPurgeJSON(t, srv.URL, "/api/v1/admin/requests/purge/preview", `{"before":"`+beforeText+`"}`, &preview); status != http.StatusOK {
		t.Fatalf("preview status = %d, want 200", status)
	}
	if preview.EligibleRequests != 2 || preview.EligibleAttempts != 2 || preview.RetainedBillingRequests != 1 ||
		preview.CarriedCommitmentRequests != 0 || preview.CarriedCommitmentMicro != 0 ||
		preview.RunningRequests != 2 || preview.RecentRequests != 1 || preview.UnseededRequests != 1 ||
		preview.TotalRequests != 6 || preview.Before == "" {
		t.Fatalf("preview = %+v", preview)
	}

	// Wrong confirmation never deletes anything.
	for _, body := range []string{`{}`, `{"confirm":"clear"}`, `{"before":"` + beforeText + `","confirm":"wrong"}`} {
		var env errorEnvelope
		if status := postPurgeJSON(t, srv.URL, "/api/v1/admin/requests/purge", body, &env); status != http.StatusBadRequest || env.Error.Code != domain.CodeInvalidLogPurge {
			t.Fatalf("bad confirmation %s = status %d code %q", body, status, env.Error.Code)
		}
	}
	var listed listEnvelope
	if status := getJSON(t, srv, "/api/v1/admin/requests?pageSize=100", &listed); status != http.StatusOK || listed.Total != 6 {
		t.Fatalf("list after rejected purges = status %d total %d, want 6", status, listed.Total)
	}

	var result struct {
		Before                    string `json:"before"`
		DeletedRequests           int    `json:"deletedRequests"`
		DeletedAttempts           int    `json:"deletedAttempts"`
		RetainedBillingRequests   int    `json:"retainedBillingRequests"`
		CarriedCommitmentRequests int    `json:"carriedCommitmentRequests"`
		CarriedCommitmentMicro    int64  `json:"carriedCommitmentMicro"`
	}
	body := `{"before":"` + beforeText + `","confirm":"PURGE REQUEST LOGS"}`
	if status := postPurgeJSON(t, srv.URL, "/api/v1/admin/requests/purge", body, &result); status != http.StatusOK {
		t.Fatalf("purge status = %d, want 200", status)
	}
	if result.DeletedRequests != 2 || result.DeletedAttempts != 2 || result.RetainedBillingRequests != 1 ||
		result.CarriedCommitmentRequests != 0 || result.CarriedCommitmentMicro != 0 || result.Before == "" {
		t.Fatalf("purge result = %+v", result)
	}
	if status := getJSON(t, srv, "/api/v1/admin/requests?pageSize=100", &listed); status != http.StatusOK || listed.Total != 4 {
		t.Fatalf("list after purge = status %d total %d, want 4", status, listed.Total)
	}
	var env errorEnvelope
	for _, deleted := range []int64{eligible, billable} {
		if status := getJSON(t, srv, "/api/v1/admin/requests/"+strconv.FormatInt(deleted, 10), &env); status != http.StatusNotFound {
			t.Fatalf("deleted request %d detail status = %d, want 404", deleted, status)
		}
	}
	for _, id := range []int64{unseeded, recent, running, attemptRunning} {
		if status := getJSON(t, srv, "/api/v1/admin/requests/"+strconv.FormatInt(id, 10), nil); status != http.StatusOK {
			t.Fatalf("protected/recent request %d detail status = %d, want 200", id, status)
		}
	}
	// Repeating the same cleanup is safe and idempotent.
	if status := postPurgeJSON(t, srv.URL, "/api/v1/admin/requests/purge", body, &result); status != http.StatusOK || result.DeletedRequests != 0 || result.DeletedAttempts != 0 || result.RetainedBillingRequests != 0 {
		t.Fatalf("repeated purge = status %d result %+v, want no-op", status, result)
	}
}

func TestRequestPurgeValidation(t *testing.T) {
	srv := newTestServer(t, newTestStore(t))
	for _, tc := range []struct {
		path, body, code string
	}{
		{"/api/v1/admin/requests/purge/preview", `{"before":"not-a-time"}`, domain.CodeInvalidLogPurge},
		{"/api/v1/admin/requests/purge/preview", `{"before":"2999-01-01T00:00:00Z"}`, domain.CodeInvalidLogPurge},
		{"/api/v1/admin/requests/purge", `{"before":"not-a-time","confirm":"PURGE REQUEST LOGS"}`, domain.CodeInvalidLogPurge},
		{"/api/v1/admin/requests/purge", `{"before":"2999-01-01T00:00:00Z","confirm":"PURGE REQUEST LOGS"}`, domain.CodeInvalidLogPurge},
		{"/api/v1/admin/requests/purge/preview", `{`, domain.CodeInvalidJSON},
		{"/api/v1/admin/requests/purge", `{"confirm":"PURGE REQUEST LOGS","extra":true}`, domain.CodeInvalidJSON},
		{"/api/v1/admin/requests/purge", `{"confirm":123}`, domain.CodeInvalidJSON},
	} {
		var env errorEnvelope
		status := postPurgeJSON(t, srv.URL, tc.path, tc.body, &env)
		if status != http.StatusBadRequest || env.Error.Code != tc.code {
			t.Errorf("POST %s %s = status %d code %q, want 400 %q", tc.path, tc.body, status, env.Error.Code, tc.code)
		}
	}
	// Both endpoints accept an empty JSON object: preview with no cutoff is read-only;
	// execute without a cutoff still requires the exact confirmation phrase.
	var preview struct {
		EligibleRequests int `json:"eligibleRequests"`
		TotalRequests    int `json:"totalRequests"`
	}
	if status := postPurgeJSON(t, srv.URL, "/api/v1/admin/requests/purge/preview", `{}`, &preview); status != http.StatusOK {
		t.Fatalf("preview without cutoff status = %d, want 200", status)
	}
	var env errorEnvelope
	if status := postPurgeJSON(t, srv.URL, "/api/v1/admin/requests/purge", `{}`, &env); status != http.StatusBadRequest || env.Error.Code != domain.CodeInvalidLogPurge {
		t.Fatalf("execute without confirm = status %d code %q, want 400 invalid_log_purge", status, env.Error.Code)
	}
}

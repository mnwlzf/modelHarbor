package routeapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestProbeFlowLedgerIncludesReadOnlyPolicyTargets(t *testing.T) {
	f := newAPIFixture(t, 1)
	now := time.Now().UTC()
	valid := now.Add(2 * time.Hour)
	tested := now.Add(-time.Hour)
	due := now.Add(-time.Minute)
	if err := f.store.UpsertProbe(context.Background(), domain.Probe{
		TokenID: f.token.ID, Model: "gpt-image-1", Protocol: domain.ProtocolChat,
		Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	}); err != nil {
		t.Fatalf("seed image probe: %v", err)
	}
	rec := f.do(t, http.MethodGet, "/api/v1/admin/probe-flow/ledger", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("ledger status = %d (body %s)", rec.Code, rec.Body.String())
	}
	var body struct {
		PolicyTargets []struct {
			TokenID          int64  `json:"tokenId"`
			Model            string `json:"model"`
			Protocol         string `json:"protocol"`
			Class            string `json:"class"`
			AutoProbeEnabled bool   `json:"autoProbeEnabled"`
			ImageCoverage    string `json:"imageCoverage"`
		} `json:"policyTargets"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode policyTargets: %v", err)
	}
	found := false
	for _, row := range body.PolicyTargets {
		if row.TokenID == f.token.ID && row.Model == "gpt-image-1" && row.Protocol == domain.ProtocolChat {
			found = true
			if row.Class != domain.ProbeModelClassImage || !row.AutoProbeEnabled || row.ImageCoverage != "covered" {
				t.Fatalf("image policy row = %+v, want class=image auto=true coverage=covered", row)
			}
		}
	}
	if !found {
		t.Fatalf("ledger policyTargets missing seeded image probe: %s", rec.Body.String())
	}
}

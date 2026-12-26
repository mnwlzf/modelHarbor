package persistence

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestProbeV2FieldsRoundTrip(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "probe-v2.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	site, err := store.CreateSite(ctx, domain.Site{Name: "s", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:1", Enabled: true})
	if err != nil {
		t.Fatalf("create site: %v", err)
	}
	account, err := store.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "a", Credential: "c", Enabled: true})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	token, err := store.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "k", Credential: "c", Enabled: true})
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbeFailed,
		TestedAt: &now, FailCount: 2, StaggerOffsetSeconds: 123, AutoRetryPaused: true,
	}); err != nil {
		t.Fatalf("upsert probe: %v", err)
	}
	got, err := store.GetProbe(ctx, token.ID, "m", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe: %v", err)
	}
	if got.FailCount != 2 || got.StaggerOffsetSeconds != 123 || !got.AutoRetryPaused {
		t.Fatalf("GetProbe = %+v, want fail=2 offset=123 paused=true", got)
	}
	all, err := store.ListAllProbes(ctx)
	if err != nil {
		t.Fatalf("list all probes: %v", err)
	}
	if len(all) != 1 || all[0].FailCount != 2 || all[0].StaggerOffsetSeconds != 123 || !all[0].AutoRetryPaused {
		t.Fatalf("ListAllProbes = %+v, want fail=2 offset=123 paused=true", all)
	}
}

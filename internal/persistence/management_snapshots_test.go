package persistence

import (
	"testing"

	"modelharbor/internal/domain"
)

func TestManagementSnapshotsBatchReadsOnlyStoredSnapshots(t *testing.T) {
	f := newMgmtFixture(t)
	ctx := f.ctx

	before, err := f.store.ManagementSnapshots(ctx)
	if err != nil {
		t.Fatalf("empty batch read: %v", err)
	}
	if len(before) != 0 {
		t.Fatalf("empty database snapshots = %d, want 0", len(before))
	}

	withSnapshot := f.newAccount(t, "with-snapshot", "access-batch")
	f.newToken(t, withSnapshot.ID, "batch-key", "sk-batch", 0)
	snapshot := mgmtSnapshot(42, domain.ManagementKey{
		ID: 301, Name: "batch-key", GroupID: mgmtI64(3), Status: "active", Secret: "sk-batch",
	})
	snapshot.Groups[2].Platform = "deepseek"
	if _, err := f.store.SaveManagementSnapshot(ctx, withSnapshot.ID, snapshot, "access-batch", f.now); err != nil {
		t.Fatalf("save snapshot: %v", err)
	}

	// 只有设置行、没有快照的账号（以及完全没有管理状态的账号）不得出现在批量结果中。
	settingsOnly := f.newAccount(t, "settings-only", "access-settings")
	if err := f.store.SetManagementSettings(ctx, settingsOnly.ID, domain.ManagementSettings{IntervalMinutes: 30}, f.now); err != nil {
		t.Fatalf("set settings: %v", err)
	}
	_ = f.newAccount(t, "no-management-row", "access-none")

	all, err := f.store.ManagementSnapshots(ctx)
	if err != nil {
		t.Fatalf("batch read: %v", err)
	}
	if len(all) != 1 {
		t.Fatalf("snapshots = %d, want only the stored one", len(all))
	}
	stored := all[withSnapshot.ID]
	if stored == nil || stored.Profile.ID != 42 {
		t.Fatalf("stored snapshot missing or wrong: %+v", stored)
	}
	key := stored.KeyByUpstreamID(301)
	if key == nil || key.LocalTokenID == 0 {
		t.Fatalf("stored key binding missing: %+v", key)
	}
	if got := stored.ProviderPlatform(0, key.LocalTokenID); got != "deepseek" {
		t.Fatalf("provider platform = %q, want deepseek", got)
	}
	if all[settingsOnly.ID] != nil {
		t.Fatal("settings-only account must not be reported as having a snapshot")
	}
}

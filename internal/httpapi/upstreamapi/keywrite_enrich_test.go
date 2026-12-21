package upstreamapi

import (
	"encoding/json"
	"testing"

	"modelharbor/internal/domain"
)

func enrichTestInt64(v int64) *int64       { return &v }
func enrichTestFloat64(v float64) *float64 { return &v }

// FR-UP-043: a key whose groupId is still present but whose group is missing from the
// current snapshot must be marked as deleted; a key without any group is not.
func TestEnrichTokensMarksGroupDeleted(t *testing.T) {
	deletedGroup := int64(7)
	presentGroup := int64(8)
	rate := 1.5
	state := domain.ManagementState{
		Snapshot: &domain.ManagementSnapshot{
			SyncedAt: "2026-12-21T12:00:00Z",
			Groups: []domain.ManagementGroup{
				{ID: presentGroup, Name: "existing", Rate: enrichTestFloat64(rate)},
			},
			Keys: []domain.ManagementKey{
				{ID: 101, GroupID: &deletedGroup, Status: "active"},
				{ID: 102, GroupID: &presentGroup, Status: "active"},
			},
		},
	}
	tokens := []domain.UpstreamToken{
		{ID: 1, Name: "deleted-group", UpstreamID: 101},
		{ID: 2, Name: "existing-group", UpstreamID: 102},
		{ID: 3, Name: "no-group", UpstreamID: 0},
	}

	out := enrichTokens(tokens, state, true)

	if !out[0].GroupDeleted || out[0].GroupName != "" || out[0].GroupRate != nil {
		t.Fatalf("deleted group enrichment = %+v, want groupDeleted=true with no name/rate", out[0])
	}
	if out[0].GroupID == nil || *out[0].GroupID != deletedGroup {
		t.Fatalf("deleted group id = %v, want %d", out[0].GroupID, deletedGroup)
	}
	if out[1].GroupDeleted || out[1].GroupName != "existing" || out[1].GroupRate == nil {
		t.Fatalf("existing group enrichment = %+v, want name/rate and no deletion mark", out[1])
	}
	if out[2].GroupDeleted || out[2].GroupID != nil {
		t.Fatalf("unbound key enrichment = %+v, want no group and no deletion mark", out[2])
	}

	raw, err := json.Marshal(out[0])
	if err != nil {
		t.Fatalf("marshal deleted-group token: %v", err)
	}
	var view map[string]any
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatalf("unmarshal deleted-group token: %v", err)
	}
	if view["groupDeleted"] != true {
		t.Fatalf("JSON groupDeleted = %v, want true (body=%s)", view["groupDeleted"], raw)
	}
	if _, ok := view["groupName"]; ok {
		t.Fatalf("deleted-group JSON must not carry a stale groupName: %s", raw)
	}
}

// An old snapshot with no groups at all is still a snapshot: the referenced group is gone.
func TestEnrichTokensMarksGroupDeletedWhenSnapshotHasNoGroups(t *testing.T) {
	groupID := int64(9)
	state := domain.ManagementState{Snapshot: &domain.ManagementSnapshot{
		SyncedAt: "2026-12-21T12:00:00Z",
		Keys:     []domain.ManagementKey{{ID: 201, GroupID: &groupID, Status: "active"}},
	}}
	out := enrichTokens([]domain.UpstreamToken{{ID: 4, UpstreamID: 201}}, state, true)
	if !out[0].GroupDeleted || out[0].GroupID == nil || *out[0].GroupID != groupID {
		t.Fatalf("empty-groups snapshot enrichment = %+v, want deleted marker with groupId", out[0])
	}
}

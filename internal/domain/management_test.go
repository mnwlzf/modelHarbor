package domain

import "testing"

func int64Ptr(v int64) *int64 { return &v }

func TestManagementSnapshotKeyForTokenPrefersUpstreamIDThenLocalID(t *testing.T) {
	groupLocal := int64(2)
	groupUpstream := int64(1)
	snapshot := ManagementSnapshot{
		Groups: []ManagementGroup{
			{ID: 1, Name: "openai", Platform: "openai"},
			{ID: 2, Name: "deepseek", Platform: "deepseek"},
		},
		Keys: []ManagementKey{
			{ID: 501, Name: "upstream", GroupID: &groupUpstream, LocalTokenID: 7},
			{ID: 502, Name: "local-only", GroupID: &groupLocal, LocalTokenID: 8},
		},
	}

	if key := snapshot.KeyForToken(501, 8); key == nil || key.ID != 501 {
		t.Fatalf("upstream_id must win over localTokenId fallback, got %+v", key)
	}
	if got := snapshot.ProviderPlatform(501, 8); got != "openai" {
		t.Fatalf("provider platform by upstream_id = %q, want openai", got)
	}
	// FR-UP-019 兼容旧行：upstream_id 为 0 时按 localTokenId 回退。
	if got := snapshot.ProviderPlatform(0, 8); got != "deepseek" {
		t.Fatalf("provider platform by localTokenId fallback = %q, want deepseek", got)
	}
	// upstream_id 有值但快照中查无此项时同样回退，不把另一把 Key 的平台安上去。
	if got := snapshot.ProviderPlatform(999, 8); got != "deepseek" {
		t.Fatalf("provider platform fallback after upstream miss = %q, want deepseek", got)
	}
}

func TestManagementSnapshotProviderPlatformIsRawGroupPlatformOrUnknown(t *testing.T) {
	groupIDs := map[string]*int64{
		"openai":       int64Ptr(1),
		"deepseek":     int64Ptr(2),
		"kimi":         int64Ptr(3),
		"gemini":       int64Ptr(4),
		"minimax":      int64Ptr(5),
		"new-provider": int64Ptr(6),
		"blank":        int64Ptr(7),
		"deleted":      int64Ptr(404),
		"no-group":     nil,
	}
	groups := []ManagementGroup{
		{ID: 1, Platform: "openai"},
		{ID: 2, Platform: " deepseek "},
		{ID: 3, Platform: "kimi"},
		{ID: 4, Platform: "gemini"},
		{ID: 5, Platform: "minimax"},
		{ID: 6, Platform: "future_vendor"},
		{ID: 7, Platform: "   "},
	}
	keys := make([]ManagementKey, 0, len(groupIDs))
	localIDByProvider := map[string]int64{}
	var nextID int64 = 100
	var nextLocal int64 = 1
	for provider, groupID := range groupIDs {
		nextID++
		nextLocal++
		localIDByProvider[provider] = nextLocal
		keys = append(keys, ManagementKey{ID: nextID, Name: provider, GroupID: groupID, LocalTokenID: nextLocal})
	}
	snapshot := ManagementSnapshot{Groups: groups, Keys: keys}

	want := map[string]string{
		"openai":       "openai",
		"deepseek":     "deepseek",
		"kimi":         "kimi",
		"gemini":       "gemini",
		"minimax":      "minimax",
		"new-provider": "future_vendor", // 新登记/未知平台原样透传，不靠白名单。
		"blank":        "",
		"deleted":      "", // 分组不在当前快照：未知，不回填旧值。
		"no-group":     "", // 未绑定分组：未知。
	}
	for provider, expected := range want {
		if got := snapshot.ProviderPlatform(0, localIDByProvider[provider]); got != expected {
			t.Errorf("provider %s: platform = %q, want %q", provider, got, expected)
		}
	}
	if got := snapshot.ProviderPlatform(0, 9999); got != "" {
		t.Fatalf("unmatched local token = %q, want unknown", got)
	}
	if got := snapshot.ProviderPlatform(0, 0); got != "" {
		t.Fatalf("unbound token = %q, want unknown", got)
	}
	var zero ManagementSnapshot
	if got := zero.ProviderPlatform(1, 1); got != "" {
		t.Fatalf("empty snapshot = %q, want unknown", got)
	}
}

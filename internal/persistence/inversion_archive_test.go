package persistence

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-050：每次生效禁用周期一条不可变事件；到期、新证据再禁、手动禁用/解除与
// 覆盖都在归档留下独立轨迹，快照写入后不改写，查询不依赖当前业务表。
func TestInversionArchiveLifecycleSnapshotsAndIndependence(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	base := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	site, err := s.CreateSite(ctx, domain.Site{Name: "站点A", Platform: domain.PlatformSub2API, BaseURL: "https://up.example.com", Enabled: true})
	if err != nil {
		t.Fatalf("create site: %v", err)
	}
	account, err := s.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "账号A", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	token, err := s.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "上游Key-A", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	key, err := s.CreateKey(ctx, domain.KeyPolicy{Name: "下游Key-A", Enabled: true}, "archive-hash", "secret")
	if err != nil {
		t.Fatalf("create key: %v", err)
	}
	model := "gpt-archive"
	providerCalls := 0
	provider := func(tokenID int64, gotModel, source string, blockedAt time.Time) (string, bool) {
		providerCalls++
		if tokenID != token.ID || gotModel != model || source != domain.InversionBlockSourceAuto {
			t.Fatalf("snapshot provider got token=%d model=%q source=%q", tokenID, gotModel, source)
		}
		if providerCalls == 1 {
			if !blockedAt.Equal(base) {
				t.Fatalf("first snapshot blockedAt=%v want %v", blockedAt, base)
			}
			return `{"schema":1,"trigger":"initial_detection","frozen":"first"}`, true
		}
		if !blockedAt.Equal(base.Add(50 * time.Minute)) {
			t.Fatalf("second snapshot blockedAt=%v want %v", blockedAt, base.Add(50*time.Minute))
		}
		return `{"schema":1,"trigger":"fresh_evidence","frozen":"second"}`, true
	}
	mutateTo := func(block domain.InversionBlock) func([]domain.InversionBlock, time.Time) []domain.InversionBlock {
		return func([]domain.InversionBlock, time.Time) []domain.InversionBlock {
			return []domain.InversionBlock{block}
		}
	}

	// 1) 首次自动命中：打开事件并固化名称与快照。
	firstBlock := domain.InversionBlock{
		TokenID: token.ID, Model: model, State: domain.InversionBlockStateBlocked,
		Source: domain.InversionBlockSourceAuto, Until: base.Add(domain.InversionBlockDuration), UpdatedAt: base,
	}
	if _, changed, err := s.MutateKeyInversionBlocksArchived(ctx, key.ID, base, mutateTo(firstBlock), provider); err != nil || !changed {
		t.Fatalf("first block: changed=%v err=%v", changed, err)
	}
	items, total, err := s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{})
	if err != nil || total != 1 || len(items) != 1 {
		t.Fatalf("after first block: total=%d len=%d err=%v", total, len(items), err)
	}
	first := items[0]
	if first.State != domain.InversionIncidentStateBlocked || first.Source != domain.InversionBlockSourceAuto ||
		first.DownstreamKeyName != "下游Key-A" || first.UpstreamTokenName != "上游Key-A" ||
		first.SiteName != "站点A" || first.AccountName != "账号A" || first.Model != model ||
		first.DetectedAt.UTC().Format(time.RFC3339) != base.Format(time.RFC3339) ||
		first.BlockedUntil.UTC().Format(time.RFC3339) != base.Add(domain.InversionBlockDuration).Format(time.RFC3339) ||
		first.PreviousIncidentID != 0 || first.ReleasedAt != nil || first.Snapshot != nil {
		t.Fatalf("unexpected first incident: %+v", first)
	}
	detail, err := s.GetInversionIncident(ctx, first.ID)
	if err != nil {
		t.Fatalf("get first detail: %v", err)
	}
	snapshot, _ := detail.Snapshot.(map[string]any)
	if snapshot["frozen"] != "first" || snapshot["trigger"] != "initial_detection" {
		t.Fatalf("first snapshot = %#v", detail.Snapshot)
	}
	if len(detail.Events) != 1 || detail.Events[0].Kind != "blocked" || detail.Events[0].Source != domain.InversionBlockSourceAuto {
		t.Fatalf("first events = %+v", detail.Events)
	}

	// 2) 活跃禁用期内巡检不提前续禁：同一周期不重复建档，也不调用快照提供器。
	if _, changed, err := s.MutateKeyInversionBlocksArchived(ctx, key.ID, base.Add(10*time.Minute),
		func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock { return blocks }, provider); err != nil || changed {
		t.Fatalf("unchanged active block: changed=%v err=%v", changed, err)
	}
	if providerCalls != 1 {
		t.Fatalf("provider called %d times while block still active", providerCalls)
	}
	if _, total, _ := s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{}); total != 1 {
		t.Fatalf("active tick duplicated archive: total=%d", total)
	}

	// 3) 到期无条件恢复为 observing：关闭事件（expired），释放时间=原 Until。
	expireAt := base.Add(domain.InversionBlockDuration)
	observing := domain.InversionBlock{
		TokenID: token.ID, Model: model, State: domain.InversionBlockStateObserving,
		ObserveAfter: expireAt, UpdatedAt: expireAt,
	}
	if _, changed, err := s.MutateKeyInversionBlocksArchived(ctx, key.ID, expireAt, mutateTo(observing), provider); err != nil || !changed {
		t.Fatalf("expire: changed=%v err=%v", changed, err)
	}
	closed, err := s.GetInversionIncident(ctx, first.ID)
	if err != nil {
		t.Fatalf("get closed: %v", err)
	}
	if closed.State != domain.InversionIncidentStateReleased || closed.ReleaseReason != domain.InversionReleaseExpired ||
		closed.ReleasedAt == nil || closed.ReleasedAt.UTC().Format(time.RFC3339) != expireAt.Format(time.RFC3339) ||
		len(closed.Events) != 2 || closed.Events[1].Kind != "released" || closed.Events[1].Reason != domain.InversionReleaseExpired {
		t.Fatalf("closed first incident = %+v events=%+v", closed, closed.Events)
	}
	// 释放快照仍原样保留。
	if snap, _ := closed.Snapshot.(map[string]any); snap["frozen"] != "first" {
		t.Fatalf("release rewrote snapshot: %#v", closed.Snapshot)
	}

	// 4) 恢复后新证据仍倒挂：另起一条事件并关联上一条，前一条历史不变。
	reblockAt := expireAt.Add(20 * time.Minute)
	secondBlock := domain.InversionBlock{
		TokenID: token.ID, Model: model, State: domain.InversionBlockStateBlocked,
		Source: domain.InversionBlockSourceAuto, Until: reblockAt.Add(domain.InversionBlockDuration), UpdatedAt: reblockAt,
	}
	if _, changed, err := s.MutateKeyInversionBlocksArchived(ctx, key.ID, reblockAt, mutateTo(secondBlock), provider); err != nil || !changed {
		t.Fatalf("reblock: changed=%v err=%v", changed, err)
	}
	items, total, _ = s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{})
	if total != 2 || len(items) != 2 || items[0].ID <= first.ID {
		t.Fatalf("reblock archive: total=%d items=%+v", total, items)
	}
	second := items[0]
	if second.State != domain.InversionIncidentStateBlocked || second.PreviousIncidentID != first.ID || second.Source != domain.InversionBlockSourceAuto {
		t.Fatalf("second incident = %+v", second)
	}
	secondDetail, _ := s.GetInversionIncident(ctx, second.ID)
	if snap, _ := secondDetail.Snapshot.(map[string]any); snap["frozen"] != "second" || snap["trigger"] != "fresh_evidence" {
		t.Fatalf("second snapshot = %#v", secondDetail.Snapshot)
	}

	// 5) 手动解除：事件以 manual_release 关闭，放行起点记 observeAfter。
	releaseAt := reblockAt.Add(5 * time.Minute)
	if _, err := s.ReleaseKeyInversionBlock(ctx, key.ID, token.ID, model, releaseAt); err != nil {
		t.Fatalf("manual release: %v", err)
	}
	secondClosed, _ := s.GetInversionIncident(ctx, second.ID)
	if secondClosed.State != domain.InversionIncidentStateReleased || secondClosed.ReleaseReason != domain.InversionReleaseManual ||
		secondClosed.ReleasedAt == nil || !secondClosed.ReleasedAt.Equal(releaseAt) ||
		secondClosed.ObserveAfter == nil || !secondClosed.ObserveAfter.Equal(releaseAt) {
		t.Fatalf("manual release archive = %+v", secondClosed)
	}

	// 6) 放行窗口到期、无新证据：转 observing 不新建事件。
	windowEnd := releaseAt.Add(domain.InversionBlockDuration)
	if _, _, err := s.MutateKeyInversionBlocksArchived(ctx, key.ID, windowEnd,
		func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
			for i := range blocks {
				blocks[i].State = domain.InversionBlockStateObserving
				blocks[i].Until = time.Time{}
				blocks[i].ObserveAfter = now
				blocks[i].UpdatedAt = now
			}
			return blocks
		}, provider); err != nil {
		t.Fatalf("window end: %v", err)
	}
	if _, total, _ := s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{}); total != 2 {
		t.Fatalf("window end created extra incident: total=%d", total)
	}

	// 7) 观察态下手动禁用：新建 manual 事件，previous 指向最近一条。
	manualAt := windowEnd.Add(10 * time.Minute)
	if _, err := s.DisableKeyInversionBlock(ctx, key.ID, token.ID, model, manualAt); err != nil {
		t.Fatalf("manual disable: %v", err)
	}
	items, total, _ = s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{State: domain.InversionIncidentStateBlocked})
	if total != 1 || len(items) != 1 || items[0].Source != domain.InversionBlockSourceManual || items[0].PreviousIncidentID != second.ID {
		t.Fatalf("manual incident: total=%d items=%+v", total, items)
	}
	third := items[0]
	thirdDetail, _ := s.GetInversionIncident(ctx, third.ID)
	if snap, _ := thirdDetail.Snapshot.(map[string]any); snap["trigger"] != "manual_disable" || snap["source"] != domain.InversionBlockSourceManual {
		t.Fatalf("manual snapshot = %#v", thirdDetail.Snapshot)
	}

	// 8) 活跃手动禁用被再次手动禁用覆盖：旧事件 superseded，新事件另起。
	overrideAt := manualAt.Add(5 * time.Minute)
	if _, err := s.DisableKeyInversionBlock(ctx, key.ID, token.ID, model, overrideAt); err != nil {
		t.Fatalf("override manual disable: %v", err)
	}
	items, total, _ = s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{})
	if total != 4 {
		t.Fatalf("after override total=%d items=%+v", total, items)
	}
	oldThird, _ := s.GetInversionIncident(ctx, third.ID)
	if oldThird.State != domain.InversionIncidentStateReleased || oldThird.ReleaseReason != domain.InversionReleaseSuperseded ||
		oldThird.ReleasedAt == nil || !oldThird.ReleasedAt.Equal(overrideAt) {
		t.Fatalf("superseded incident = %+v", oldThird)
	}
	fourth := items[0]
	if fourth.State != domain.InversionIncidentStateBlocked || fourth.Source != domain.InversionBlockSourceManual || fourth.PreviousIncidentID != third.ID {
		t.Fatalf("replacement manual incident = %+v", fourth)
	}

	// 9) 独立性：删除下游 Key 与上游 Key、改名都不影响归档查询结果和冻结快照。
	if err := s.DeleteKey(ctx, key.ID); err != nil {
		t.Fatalf("delete key: %v", err)
	}
	if err := s.DeleteToken(ctx, token.ID); err != nil {
		t.Fatalf("delete token: %v", err)
	}
	archived, err := s.GetInversionIncident(ctx, third.ID)
	if err != nil {
		t.Fatalf("read archive after deletions: %v", err)
	}
	if archived.DownstreamKeyName != "下游Key-A" || archived.UpstreamTokenName != "上游Key-A" || archived.SiteName != "站点A" || archived.AccountName != "账号A" {
		t.Fatalf("archive names changed after source deletion: %+v", archived)
	}
	if snap, _ := archived.Snapshot.(map[string]any); snap["frozen"] != "first" && snap["trigger"] != "manual_disable" {
		t.Fatalf("archive snapshot lost after source deletion: %#v", archived.Snapshot)
	}
	// 删除下游 Key 令运行时保护消失：仍在活跃的第四条事件随删除关闭为 key_deleted，
	// 而不是永久停在“禁用中”；快照仍保留。
	closedByDelete, err := s.GetInversionIncident(ctx, fourth.ID)
	if err != nil {
		t.Fatalf("read deleted-key active incident: %v", err)
	}
	if closedByDelete.State != domain.InversionIncidentStateReleased || closedByDelete.ReleaseReason != domain.InversionReleaseKeyDeleted ||
		closedByDelete.ReleasedAt == nil || len(closedByDelete.Events) != 2 || closedByDelete.Events[1].Source != "system" {
		t.Fatalf("active incident after key deletion = %+v events=%+v", closedByDelete, closedByDelete.Events)
	}
	all, total, err := s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{Page: 1, PageSize: 2})
	if err != nil || total != 4 || len(all) != 2 || all[0].ID != fourth.ID {
		t.Fatalf("paged archive after deletions: total=%d len=%d err=%v", total, len(all), err)
	}
}

func TestInversionArchiveFiltersAndFallbackSnapshot(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	key, err := s.CreateKey(ctx, domain.KeyPolicy{Name: "openai-订阅独享-0.26", Enabled: true}, "archive-filter-hash", "secret")
	if err != nil {
		t.Fatalf("create key: %v", err)
	}
	block := domain.InversionBlock{
		TokenID: 37, Model: "gpt-6-sol", State: domain.InversionBlockStateBlocked,
		Source: domain.InversionBlockSourceAuto, Until: now.Add(domain.InversionBlockDuration), UpdatedAt: now,
	}
	// 提供器返回非法 JSON 时仍写入最小来源标记，不能出现“已禁用但无归档”。
	if _, _, err := s.MutateKeyInversionBlocksArchived(ctx, key.ID, now,
		func([]domain.InversionBlock, time.Time) []domain.InversionBlock {
			return []domain.InversionBlock{block}
		},
		func(int64, string, string, time.Time) (string, bool) { return "{not-json", true }); err != nil {
		t.Fatalf("archive with fallback snapshot: %v", err)
	}
	items, total, err := s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{Query: "订阅", Source: "auto", State: "blocked"})
	if err != nil || total != 1 || len(items) != 1 {
		t.Fatalf("filter by query/source/state: total=%d err=%v", total, err)
	}
	detail, err := s.GetInversionIncident(ctx, items[0].ID)
	if err != nil {
		t.Fatalf("detail: %v", err)
	}
	if snap, _ := detail.Snapshot.(map[string]any); snap["trigger"] != "minimal" || snap["model"] != "gpt-6-sol" {
		t.Fatalf("fallback snapshot = %#v", detail.Snapshot)
	}
	from := now.Add(-time.Hour)
	to := now.Add(time.Hour)
	_, total, _ = s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{From: &from, To: &to, DownstreamKeyID: key.ID, UpstreamTokenID: 37, Model: " GPT-6-SOL "})
	if total != 1 {
		t.Fatalf("window/triple filter total=%d", total)
	}
	outside := now.Add(2 * time.Hour)
	_, total, _ = s.ListInversionIncidents(ctx, domain.InversionIncidentFilter{From: &outside})
	if total != 0 {
		t.Fatalf("from filter outside window total=%d", total)
	}
	if _, err := s.GetInversionIncident(ctx, 999999); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing incident err=%v want ErrNotFound", err)
	}
	// 原始窗口字段在归档快照里是合法可解析 JSON。
	if raw, err := json.Marshal(detail.Snapshot); err != nil || len(raw) == 0 {
		t.Fatalf("snapshot remarshal: %v", err)
	}
}

package persistence

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

type keyMappingFixture struct {
	store                          *Store
	ctx                            context.Context
	now                            time.Time
	key1, key2                     domain.KeyPolicy
	targetA, targetB, targetC      domain.Route
	targetDisabled, targetNoActive domain.Route
}

func f64(v float64) *float64 { return &v }

func newKeyMappingFixture(t *testing.T) *keyMappingFixture {
	t.Helper()
	s := openTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 23, 4, 0, 0, 0, time.UTC)
	site, err := s.CreateSite(ctx, domain.Site{Name: "mapping-site", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:1", Enabled: true})
	if err != nil {
		t.Fatalf("create site: %v", err)
	}
	account, err := s.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "mapping-account", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	credential, err := s.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "rate-010", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("create token1: %v", err)
	}
	expensive, err := s.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "rate-030", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("create token2: %v", err)
	}
	valid := now.Add(24 * time.Hour)
	if err := s.PutTokenSettings(ctx, credential.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance, BillingValidUntil: &valid, EffectiveRate: f64(0.10)}); err != nil {
		t.Fatalf("settings token1: %v", err)
	}
	if err := s.PutTokenSettings(ctx, expensive.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance, BillingValidUntil: &valid, EffectiveRate: f64(0.30)}); err != nil {
		t.Fatalf("settings token2: %v", err)
	}
	mustRoute := func(name string) domain.Route {
		r, err := s.CreateRoute(ctx, name, domain.StrategyPriority)
		if err != nil {
			t.Fatalf("create route %s: %v", name, err)
		}
		return r
	}
	f := &keyMappingFixture{store: s, ctx: ctx, now: now}
	f.targetA = mustRoute("gpt-target-a")
	f.targetB = mustRoute("gpt-target-b")
	f.targetC = mustRoute("deepseek-target-c")
	f.targetDisabled = mustRoute("gpt-target-disabled")
	f.targetNoActive = mustRoute("gpt-target-empty")
	link := func(route domain.Route, token domain.UpstreamToken, upstream string) {
		if _, err := s.UpsertChannel(ctx, route.ID, token.ID, upstream, 0); err != nil {
			t.Fatalf("link channel %s: %v", route.Name, err)
		}
	}
	link(f.targetA, credential, "Upstream-A")
	link(f.targetB, expensive, "Upstream-B")
	link(f.targetC, credential, "Upstream-C")
	link(f.targetDisabled, credential, "Upstream-Disabled")
	if err := s.SetRouteEnabled(ctx, f.targetDisabled.ID, false); err != nil {
		t.Fatalf("disable target: %v", err)
	}
	createKey := func(name, hash string, scope *domain.ModelScope, min, max *float64) domain.KeyPolicy {
		k, err := s.CreateKey(ctx, domain.KeyPolicy{Name: name, Prefix: "sk-" + name + "…", Enabled: true, Scope: scope, MinRate: min, MaxRate: max}, hash, "cipher")
		if err != nil {
			t.Fatalf("create key %s: %v", name, err)
		}
		return k
	}
	f.key1 = createKey("key-alpha", "hash-alpha", &domain.ModelScope{Mode: "allow", Allow: []string{"gpt-*"}, Exclude: []string{"gpt-image-*"}}, nil, f64(0.14))
	f.key2 = createKey("key-beta", "hash-beta", &domain.ModelScope{Mode: "all"}, nil, nil)
	return f
}

func (f *keyMappingFixture) addRequest(t *testing.T, keyID int64, model, protocol, status string, count int) {
	t.Helper()
	for i := 0; i < count; i++ {
		if _, err := f.store.CreateRequest(f.ctx, domain.RequestRecord{
			KeyID: keyID, StartedAt: f.now.Add(time.Duration(i) * time.Millisecond), Status: status,
			Data: domain.RequestData{Model: model, RequestedModel: model, Protocol: protocol},
		}); err != nil {
			t.Fatalf("create request %s/%s: %v", model, status, err)
		}
	}
}

func TestKeyModelMappingCRUDValidationAndIsolation(t *testing.T) {
	f := newKeyMappingFixture(t)
	s, ctx, now := f.store, f.ctx, f.now
	created, err := s.CreateKeyModelMapping(ctx, f.key1.ID, "  GPT-Alias-A  ", " GPT-Target-A ", now)
	if err != nil {
		t.Fatalf("create valid mapping: %v", err)
	}
	if created.KeyID != f.key1.ID || created.SourceModel != "gpt-alias-a" || created.TargetModel != "gpt-target-a" || created.ID == 0 || created.CreatedAt.IsZero() {
		t.Fatalf("created mapping = %+v", created)
	}
	if _, err := s.CreateKeyModelMapping(ctx, f.key1.ID, "GPT-ALIAS-A", "gpt-target-a", now); !errors.Is(err, ErrDuplicate) {
		t.Fatalf("duplicate in same key err=%v want ErrDuplicate", err)
	}
	// 同名同目标在另一把 Key 下完全独立。
	other, err := s.CreateKeyModelMapping(ctx, f.key2.ID, "GPT-Alias-A", "gpt-target-a", now)
	if err != nil {
		t.Fatalf("same source on other key: %v", err)
	}
	if other.ID == created.ID || other.KeyID != f.key2.ID {
		t.Fatalf("other key mapping = %+v", other)
	}
	// 非法名称 / 自映射 / 越界源 / 不可用目标。
	cases := []struct {
		name, source, target, code string
	}{
		{"empty source", "  ", "gpt-target-a", domain.CodeInvalidKeyModelMapping},
		{"empty target", "gpt-alias-b", "", domain.CodeInvalidKeyModelMapping},
		{"wildcard source", "gpt-*", "gpt-target-a", domain.CodeInvalidKeyModelMapping},
		{"question source", "gpt-?", "gpt-target-a", domain.CodeInvalidKeyModelMapping},
		{"control", "gpt-alias\u0000x", "gpt-target-a", domain.CodeInvalidKeyModelMapping},
		{"too long", "gpt-" + string(make([]byte, 0)) + fmt.Sprintf("%0201d", 0), "gpt-target-a", domain.CodeInvalidKeyModelMapping},
		{"self", "gpt-alias-self", "gpt-alias-self", domain.CodeInvalidKeyModelMapping},
		{"source out of scope", "deepseek-alias", "gpt-target-a", domain.CodeModelMappingSourceDenied},
		{"excluded source", "gpt-image-x", "gpt-target-a", domain.CodeModelMappingSourceDenied},
		{"target out of scope", "gpt-alias-c", "deepseek-target-c", domain.CodeModelMappingTargetUnavailable},
		{"target missing", "gpt-alias-d", "no-such-route", domain.CodeModelMappingTargetUnavailable},
		{"target disabled", "gpt-alias-e", "gpt-target-disabled", domain.CodeModelMappingTargetUnavailable},
		{"target no active", "gpt-alias-f", "gpt-target-empty", domain.CodeModelMappingTargetUnavailable},
		{"target rate", "gpt-alias-g", "gpt-target-b", domain.CodeModelMappingTargetUnavailable},
	}
	for _, tc := range cases {
		_, err := s.CreateKeyModelMapping(ctx, f.key1.ID, tc.source, tc.target, now)
		var invalid *domain.ValidationError
		if !errors.As(err, &invalid) || invalid.Code != tc.code {
			t.Errorf("%s: err=%v want code %s", tc.name, err, tc.code)
		}
	}
	if _, err := s.CreateKeyModelMapping(ctx, 999999, "gpt-alias-x", "gpt-target-a", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing key err=%v want ErrNotFound", err)
	}
	// 更新可改源名和目标；重复源名（即使大小写不同）冲突。
	renamed, err := s.UpdateKeyModelMapping(ctx, created.ID, "gpt-alias-renamed", "gpt-target-a", now.Add(time.Minute))
	if err != nil {
		t.Fatalf("rename mapping: %v", err)
	}
	if renamed.ID != created.ID || renamed.SourceModel != "gpt-alias-renamed" || renamed.TargetModel != "gpt-target-a" || !renamed.CreatedAt.Equal(created.CreatedAt) || !renamed.UpdatedAt.After(created.UpdatedAt) {
		t.Fatalf("renamed mapping = %+v created=%+v", renamed, created)
	}
	if _, err := s.ResolveKeyModelMapping(ctx, f.key1.ID, "gpt-alias-a"); err != nil {
		t.Fatalf("resolve old source: %v", err)
	}
	if got, err := s.ResolveKeyModelMapping(ctx, f.key1.ID, "gpt-alias-a"); err != nil || got != nil {
		t.Fatalf("old source after rename = %+v err=%v, want miss nil", got, err)
	}
	got, err := s.ResolveKeyModelMapping(ctx, f.key1.ID, "gpt-alias-renamed")
	if err != nil || got == nil || got.ID != created.ID || got.TargetModel != "gpt-target-a" {
		t.Fatalf("resolved renamed mapping = %+v err=%v", got, err)
	}
	if _, err := s.UpdateKeyModelMapping(ctx, created.ID, "gpt-alias-renamed", "gpt-target-b", now.Add(2*time.Minute)); err == nil {
		t.Fatalf("update to rate-ineligible target should fail")
	}
	if _, err := s.UpdateKeyModelMapping(ctx, other.ID, "gpt-alias-renamed", "gpt-target-a", now); err != nil {
		t.Fatalf("same source on other key must not conflict: %v", err)
	}
	if _, err := s.UpdateKeyModelMapping(ctx, 999999, "gpt-x", "gpt-target-a", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update missing err=%v", err)
	}
	// 目标 Key 的宽松策略应能使用倍率更高的目标（静态窗口按各自 Key 判定）。
	if _, err := s.CreateKeyModelMapping(ctx, f.key2.ID, "gpt-target-b-is-not-source", "gpt-target-b", now); err != nil {
		// key2 是 all 且无倍率下限/上限，应可用。
		t.Fatalf("key2 all/no-rate-window should accept gpt-target-b: %v", err)
	}
	// 删除只影响该 Key 的该行。
	if err := s.DeleteKeyModelMapping(ctx, created.ID); err != nil {
		t.Fatalf("delete mapping: %v", err)
	}
	if err := s.DeleteKeyModelMapping(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete err=%v want ErrNotFound", err)
	}
	if got, _ := s.ResolveKeyModelMapping(ctx, f.key1.ID, "gpt-alias-renamed"); got != nil {
		t.Fatalf("deleted mapping still resolves: %+v", got)
	}
	if got, _ := s.ResolveKeyModelMapping(ctx, f.key2.ID, "gpt-alias-renamed"); got == nil || got.ID != other.ID {
		t.Fatalf("delete leaked to other key: %+v", got)
	}
	// 删除分发 Key：FK 级联清理其映射，其他 Key 映射保留。
	if err := s.DeleteKey(ctx, f.key2.ID); err != nil {
		t.Fatalf("delete key2: %v", err)
	}
	if got, _ := s.ResolveKeyModelMapping(ctx, f.key2.ID, "gpt-alias-renamed"); got != nil {
		t.Fatalf("key deletion left mapping behind: %+v", got)
	}
}

func TestKeyModelMappingPreflightAndPagination(t *testing.T) {
	f := newKeyMappingFixture(t)
	s, ctx, now := f.store, f.ctx, f.now
	// 统计用真实请求：key1 13 个模型；重模型 8 次含所有状态。
	heavyStatuses := []string{domain.RequestSucceeded, domain.RequestSucceeded, domain.RequestSucceeded, domain.RequestFailed, domain.RequestUnknown, domain.RequestCancelled, domain.RequestRunning, domain.RequestSucceeded}
	for _, st := range heavyStatuses {
		f.addRequest(t, f.key1.ID, "gpt-observed-heavy", domain.ProtocolResponses, st, 1)
	}
	models := []string{"gpt-observed-heavy"}
	for i := 0; i < 12; i++ {
		name := fmt.Sprintf("gpt-observed-%02d", i)
		models = append(models, name)
		f.addRequest(t, f.key1.ID, name, domain.ProtocolChat, domain.RequestSucceeded, 12-i)
	}
	f.addRequest(t, f.key1.ID, "gpt-observed-heavy", domain.ProtocolChat, domain.RequestRunning, 1)
	f.addRequest(t, f.key2.ID, "deepseek-only", domain.ProtocolChat, domain.RequestSucceeded, 3)

	// 两个显式映射：一个是已有流量名改写，一个是目录外新别名（零流量）。
	remap, err := s.CreateKeyModelMapping(ctx, f.key1.ID, "gpt-observed-heavy", "gpt-target-a", now)
	if err != nil {
		t.Fatalf("remap observed: %v", err)
	}
	newAlias, err := s.CreateKeyModelMapping(ctx, f.key1.ID, "gpt-new-alias", "gpt-target-a", now)
	if err != nil {
		t.Fatalf("create new alias: %v", err)
	}

	// 目标目录：全部真实路由（含不可用项及准确原因），eligible 优先。
	targets, total, err := s.ListKeyModelTargetOptions(ctx, f.key1.ID, "", 1, 20, now)
	if err != nil || total != 5 {
		t.Fatalf("targets total=%d err=%v items=%+v", total, err, targets)
	}
	if len(targets) != 5 || targets[0].Name != "gpt-target-a" || !targets[0].Eligible || targets[0].ActiveChannels != 1 || targets[0].RatePassChannels != 1 {
		t.Fatalf("first target = %+v", targets[0])
	}
	if targets[0].RateMin == nil || targets[0].RateMax == nil || *targets[0].RateMin != 0.10 || *targets[0].RateMax != 0.10 {
		t.Fatalf("rate range = %v..%v", targets[0].RateMin, targets[0].RateMax)
	}
	if len(targets[0].UpstreamNames) != 1 || targets[0].UpstreamNames[0] != "Upstream-A" {
		t.Fatalf("upstreamNames = %+v", targets[0].UpstreamNames)
	}
	reasons := map[string]string{}
	for _, item := range targets {
		reasons[item.Name] = item.ReasonCode
	}
	wantReasons := map[string]string{
		"gpt-target-a": "", "gpt-target-b": domain.ModelMappingNoRateMatch, "deepseek-target-c": domain.ModelMappingTargetNotAllowed,
		"gpt-target-disabled": domain.ModelMappingRouteDisabled, "gpt-target-empty": domain.ModelMappingNoActiveChannel,
	}
	for name, want := range wantReasons {
		if reasons[name] != want {
			t.Errorf("target %s reason=%q want %q", name, reasons[name], want)
		}
	}
	// 服务端搜索 + 分页。
	found, total, err := s.ListKeyModelTargetOptions(ctx, f.key1.ID, "target-b", 1, 1, now)
	if err != nil || total != 1 || len(found) != 1 || found[0].Name != "gpt-target-b" {
		t.Fatalf("target search = %+v total=%d err=%v", found, total, err)
	}
	found, total, _ = s.ListKeyModelTargetOptions(ctx, f.key1.ID, "upstream-a", 1, 1, now)
	if total != 1 || len(found) != 1 || found[0].Name != "gpt-target-a" {
		t.Fatalf("target search by upstream = %+v total=%d", found, total)
	}
	page1, total, _ := s.ListKeyModelTargetOptions(ctx, f.key1.ID, "", 1, 2, now)
	page2, _, _ := s.ListKeyModelTargetOptions(ctx, f.key1.ID, "", 2, 2, now)
	if total != 5 || len(page1) != 2 || len(page2) != 2 || page1[0].Name != "gpt-target-a" || page2[0].Name == page1[0].Name {
		t.Fatalf("target pagination p1=%+v p2=%+v", page1, page2)
	}

	// Key 卡片分页：再加 6 把 Key，共 8；每页 6 → 两页，统计只对当前页真实计算。
	for i := 0; i < 6; i++ {
		if _, err := s.CreateKey(ctx, domain.KeyPolicy{Name: fmt.Sprintf("key-extra-%02d", i), Prefix: fmt.Sprintf("sk-extra%d", i), Enabled: true, Scope: &domain.ModelScope{Mode: "all"}}, fmt.Sprintf("hash-extra-%d", i), "cipher"); err != nil {
			t.Fatalf("create extra key: %v", err)
		}
	}
	keysPage1, keyTotal, page, size, pages, err := s.ListKeyModelMappingKeys(ctx, "", 1, 6)
	if err != nil || keyTotal != 8 || page != 1 || size != 6 || pages != 2 || len(keysPage1) != 6 {
		t.Fatalf("keys page1 total=%d page=%d size=%d pages=%d len=%d err=%v", keyTotal, page, size, pages, len(keysPage1), err)
	}
	k1 := keysPage1[0]
	if k1.Stats.ModelCount != 13 || k1.Stats.MappingCount != 2 || k1.Stats.Running != 2 || k1.Stats.Cancelled != 1 || k1.Stats.Failed != 1 || k1.Stats.OutcomeUnknown != 1 || k1.Stats.Succeeded != 82 {
		t.Fatalf("K1 stats = %+v", k1.Stats)
	}
	if k1.Stats.RequestCount != k1.Stats.Succeeded+k1.Stats.Failed+k1.Stats.OutcomeUnknown+k1.Stats.Cancelled+k1.Stats.Running {
		t.Fatalf("K1 status counts do not add up: %+v", k1.Stats)
	}
	if !k1.Enabled || k1.MaxRate == nil || *k1.MaxRate != 0.14 || k1.Scope.Mode != "allow" || len(k1.Scope.Allow) != 1 {
		t.Fatalf("K1 policy display = %+v", k1)
	}
	keysPage2, _, page, _, _, _ := s.ListKeyModelMappingKeys(ctx, "", 2, 6)
	if page != 2 || len(keysPage2) != 2 || keysPage2[0].ID == keysPage1[0].ID {
		t.Fatalf("keys page2 page=%d items=%+v", page, keysPage2)
	}
	clamped, _, page, _, _, _ := s.ListKeyModelMappingKeys(ctx, "", 99, 6)
	if page != 2 || len(clamped) != 2 {
		t.Fatalf("keys page clamp page=%d len=%d", page, len(clamped))
	}
	foundKeys, total, _, _, _, _ := s.ListKeyModelMappingKeys(ctx, "ALPHA", 1, 6)
	if total != 1 || len(foundKeys) != 1 || foundKeys[0].ID != f.key1.ID {
		t.Fatalf("key search = %+v total=%d", foundKeys, total)
	}
	foundKeys, total, _, _, _, _ = s.ListKeyModelMappingKeys(ctx, "key-beta", 1, 6)
	if total != 1 || len(foundKeys) != 1 || foundKeys[0].ID != f.key2.ID {
		t.Fatalf("key search by id = %+v total=%d", foundKeys, total)
	}

	// Key 内模型行：真实 13 个名 + 新别名 1 个 =14 行；服务端分页每页5 → 3 页。
	keyView, rows, total, page, size, pages, summary, err := s.GetKeyModelMappingRows(ctx, f.key1.ID, "", 1, 5, now)
	if err != nil || total != 14 || page != 1 || size != 5 || pages != 3 || len(rows) != 5 {
		t.Fatalf("rows page1 key=%+v total=%d page=%d size=%d pages=%d len=%d err=%v", keyView, total, page, size, pages, len(rows), err)
	}
	if summary.ObservedModelCount != 13 || summary.ExplicitMappingCount != 2 || summary.RowCount != 14 || keyView.Stats.MappingCount != 2 {
		t.Fatalf("rows summary=%+v keyStats=%+v", summary, keyView.Stats)
	}
	// 按真实流量降序：流量 12 的直通模型在页首；重模型流量 9（与另一模型并列时按源名）在页内。
	if rows[0].SourceModel != "gpt-observed-00" || rows[0].Mapped || rows[0].Traffic.Total != 12 || rows[0].Target.Eligible {
		t.Fatalf("first row = %+v", rows[0])
	}
	var heavy *domain.KeyModelRow
	for idx := range rows {
		if rows[idx].SourceModel == "gpt-observed-heavy" {
			heavy = &rows[idx]
		}
	}
	if heavy == nil {
		t.Fatalf("heavy row not on first page: %+v", rows)
	}
	// 它被显式改写但仍保留真实历史流量，不伪造映射后状态。
	if !heavy.Mapped || heavy.MappingID == nil || *heavy.MappingID != remap.ID || heavy.TargetModel != "gpt-target-a" ||
		heavy.Traffic.Total != 9 || heavy.Traffic.Succeeded != 4 || heavy.Traffic.Failed != 1 || heavy.Traffic.OutcomeUnknown != 1 || heavy.Traffic.Cancelled != 1 || heavy.Traffic.Running != 2 {
		t.Fatalf("heavy row = %+v", *heavy)
	}
	if !heavy.SourceAllowed || !heavy.Target.Eligible || heavy.Target.RatePassChannels != 1 || heavy.UpdatedAt == nil {
		t.Fatalf("heavy row mapping preflight = %+v", *heavy)
	}
	// 第二页/第三页稳定不重叠。
	_, page2Rows, _, page, _, _, _, _ := s.GetKeyModelMappingRows(ctx, f.key1.ID, "", 2, 5, now)
	_, page3Rows, _, page3, _, _, _, _ := s.GetKeyModelMappingRows(ctx, f.key1.ID, "", 3, 5, now)
	if page != 2 || page3 != 3 || len(page2Rows) != 5 || len(page3Rows) != 4 || page2Rows[0].SourceModel == rows[0].SourceModel {
		t.Fatalf("row pages overlap/wrong size p2=%d p3=%d p2first=%s p3=%+v", len(page2Rows), page3, page2Rows[0].SourceModel, page3Rows)
	}
	// 零流量新别名排在最后：Mapped、流量全 0、Protocols 为空数组、目标预检真实可用。
	last := page3Rows[len(page3Rows)-1]
	if last.SourceModel != "gpt-new-alias" || !last.Mapped || last.MappingID == nil || *last.MappingID != newAlias.ID || last.Traffic.Total != 0 || last.Traffic.Protocols == nil || len(last.Traffic.Protocols) != 0 || !last.Target.Eligible {
		t.Fatalf("new alias row = %+v", last)
	}
	// 搜索只筛视图不改 summary；按目标名可找到两条显式映射。
	_, byTarget, total, _, _, _, summary2, _ := s.GetKeyModelMappingRows(ctx, f.key1.ID, "GPT-TARGET-A", 1, 10, now)
	if total != 2 || len(byTarget) != 2 || summary2.RowCount != 14 || summary2.ObservedModelCount != 13 {
		t.Fatalf("rows search by target total=%d items=%+v summary=%+v", total, byTarget, summary2)
	}
	// 只有直通流量的 Key：只返回真实请求名行，不凭路由目录伪造模型行。
	_, empty, emptyTotal, _, _, emptyPages, emptySummary, err := s.GetKeyModelMappingRows(ctx, f.key2.ID, "", 1, 10, now)
	if err != nil || emptyTotal != 1 || len(empty) != 1 || emptyPages != 1 || emptySummary.RowCount != 1 || emptySummary.ObservedModelCount != 1 || emptySummary.ExplicitMappingCount != 0 ||
		empty[0].SourceModel != "deepseek-only" || empty[0].Mapped || empty[0].TargetModel != "deepseek-only" || empty[0].Target.Eligible || empty[0].Target.ReasonCode != domain.ModelMappingTargetNotFound || empty[0].Traffic.Total != 3 {
		t.Fatalf("key2 rows = %+v total=%d pages=%d summary=%+v err=%v", empty, emptyTotal, emptyPages, emptySummary, err)
	}
	if _, _, _, _, _, _, _, err := s.GetKeyModelMappingRows(ctx, 999999, "", 1, 10, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("rows missing key err=%v", err)
	}
	if _, _, err := s.ListKeyModelTargetOptions(ctx, 999999, "", 1, 20, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("targets missing key err=%v", err)
	}
}

package persistence

import (
	"context"
	"strconv"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

const (
	staggerTestTextWindowSeconds  = 6 * 3600  // 24h 文本：24h/3 - 120m = 6h
	staggerTestImageWindowSeconds = 54 * 3600 // 168h 图像：168h/3 - 120m = 54h
)

func mustPickStaggerOffset(t *testing.T, store *Store, tokenID int64, model, protocol string, window int) int {
	t.Helper()
	offset, err := store.PickStaggerOffset(context.Background(), tokenID, model, protocol, window)
	if err != nil {
		t.Fatalf("PickStaggerOffset(%s): %v", model, err)
	}
	return offset
}

// TestPickStaggerOffsetDeterministicAndLoadAware 覆盖 FR-POOL-052 offset 分配：
// 稳定 hash、范围 [0,W)、分桶负载感知（同站点 passed active）、同负载距 preferred 最近、
// 桶内第二段 hash、W=0 与不同窗口。
func TestPickStaggerOffsetDeterministicAndLoadAware(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)

	// W<=0 → 0。
	for _, w := range []int{0, -1} {
		if off := mustPickStaggerOffset(t, store, acc.Token.ID, "m", domain.ProtocolChat, w); off != 0 {
			t.Fatalf("window %d offset = %d, want 0", w, off)
		}
	}
	// 不同窗口范围。
	for _, w := range []int{1, 100, 299, 300, 301, 600, 3600, 7200, 21600} {
		model := "range-" + strconv.Itoa(w)
		off := mustPickStaggerOffset(t, store, acc.Token.ID, model, domain.ProtocolChat, w)
		if off < 0 || off >= w {
			t.Fatalf("window %d offset = %d, out of [0,%d)", w, off, w)
		}
	}

	// 空负载：preferred bucket = hash(key)%12；桶内秒 = secondHash%300；结果稳定。
	model := "stagger-target"
	window := 3600
	bucketCount := window / 300
	width := window / bucketCount
	key := strconv.FormatInt(acc.Token.ID, 10) + "\x00" + model + "\x00" + domain.ProtocolChat
	preferred := int(probeStaggerHash(key) % uint64(bucketCount))
	second := probeStaggerHash(key + "\x01offset")
	want := preferred*width + int(second%uint64(width))
	got := mustPickStaggerOffset(t, store, acc.Token.ID, model, domain.ProtocolChat, window)
	if got != want {
		t.Fatalf("empty-load offset = %d, want preferred %d*width %d + second %% width = %d", got, preferred, width, want)
	}
	if again := mustPickStaggerOffset(t, store, acc.Token.ID, model, domain.ProtocolChat, window); again != got {
		t.Fatalf("PickStaggerOffset not deterministic: %d vs %d", got, again)
	}

	// 同站点 passed active 行在 preferred 桶各放 1 条 → 改选最近的空桶（同负载顺时针优先）。
	for i := 0; i < 2; i++ {
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: acc.Token.ID, Model: "occupant-" + strconv.Itoa(i), Protocol: domain.ProtocolChat,
			Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
			StaggerOffsetSeconds: preferred*width + 10,
			TestedAt:             &now, ValidUntil: &now,
		}); err != nil {
			t.Fatalf("seed passed occupant %d: %v", i, err)
		}
	}
	clockExpected := (preferred + 1) % bucketCount
	wantLoaded := clockExpected*width + int(second%uint64(width))
	if gotLoaded := mustPickStaggerOffset(t, store, acc.Token.ID, model, domain.ProtocolChat, window); gotLoaded != wantLoaded {
		t.Fatalf("load-aware offset = %d, want next-bucket %d (preferred %d loaded by 2 passed rows)", gotLoaded, wantLoaded, preferred)
	}

	// 非 passed / 非 active 的 offset 不参与负载；别的站点也不参与。
	t.Run("load counts only same-site passed active", func(t *testing.T) {
		store := openTestStore(t)
		ctx := context.Background()
		_, siteAccs := createBudgetTestSite(t, store, "site-a", "a")
		_, otherAccs := createBudgetTestSite(t, store, "site-b", "b")
		acc := siteAccs[0]
		key := strconv.FormatInt(acc.Token.ID, 10) + "\x00target\x00" + domain.ProtocolChat
		pref := int(probeStaggerHash(key) % 12)
		sec := probeStaggerHash(key + "\x01offset")
		want := pref*300 + int(sec%300)
		// 另一个站点在 preferred 桶放一条 passed active。
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: otherAccs[0].Token.ID, Model: "other-site-occ", Protocol: domain.ProtocolChat,
			Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
			StaggerOffsetSeconds: pref*300 + 5, TestedAt: &now, ValidUntil: &now,
		}); err != nil {
			t.Fatalf("seed other-site occupant: %v", err)
		}
		if got := mustPickStaggerOffset(t, store, acc.Token.ID, "target", domain.ProtocolChat, 3600); got != want {
			t.Fatalf("other-site offset affected load: got %d want %d", got, want)
		}
		// 同站点但 status=failed / owner=first 的行也不计入负载。
		for _, p := range []domain.Probe{
			{TokenID: acc.Token.ID, Model: "failed-occ", Protocol: domain.ProtocolChat, Status: domain.ProbeFailed, Owner: domain.ProbeOwnerActive, StaggerOffsetSeconds: pref*300 + 6},
			{TokenID: acc.Token.ID, Model: "first-occ", Protocol: domain.ProtocolChat, Status: domain.ProbePassed, Owner: domain.ProbeOwnerFirst, StaggerOffsetSeconds: pref*300 + 7},
		} {
			if err := store.UpsertProbe(ctx, p); err != nil {
				t.Fatalf("seed non-load occupant: %v", err)
			}
		}
		if got := mustPickStaggerOffset(t, store, acc.Token.ID, "target", domain.ProtocolChat, 3600); got != want {
			t.Fatalf("non-passed/non-active offset affected load: got %d want %d", got, want)
		}
	})
}

// TestBackfillStaggerSchedules 覆盖旧 passed active 行的错峰铺开：
// 只处理 offset<0 或 >=W；不改 valid_until/tested_at；按类别 validity；无 tested_at 用
// valid_until-validity/3；owner=first/failed/有效 offset 行不动；StaggerEnabled=false 不铺开。
func TestBackfillStaggerSchedules(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	tok := acc.Token
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := domain.DefaultProbeSettings()
	if !settings.Scheduling.StaggerEnabled || settings.Scheduling.RevisitSafetyMinutes != 120 {
		t.Fatalf("unexpected default scheduling settings: %+v", settings.Scheduling)
	}
	oldDue := now.Add(-10 * time.Hour)
	oldNext := now.Add(-9 * time.Hour)
	seed := func(p domain.Probe) {
		t.Helper()
		if err := store.UpsertProbe(ctx, p); err != nil {
			t.Fatalf("seed probe %s/%s: %v", p.Model, p.Protocol, err)
		}
	}

	testedNeg := now.Add(-2 * time.Hour)
	validNeg := testedNeg.Add(24 * time.Hour)
	seed(domain.Probe{
		TokenID: tok.ID, Model: "text-neg", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: &testedNeg, ValidUntil: &validNeg,
		DueAt: &oldDue, NextAt: &oldNext, StaggerOffsetSeconds: -1,
	})
	testedOver := now.Add(-1 * time.Hour)
	validOver := testedOver.Add(24 * time.Hour)
	seed(domain.Probe{
		TokenID: tok.ID, Model: "text-over", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: &testedOver, ValidUntil: &validOver,
		DueAt: &oldDue, NextAt: &oldNext, StaggerOffsetSeconds: staggerTestTextWindowSeconds,
	})
	// 已有有效 offset=0：不在铺开范围，due/next 原样保留。
	testedValid := now.Add(-8 * time.Hour)
	validValid := testedValid.Add(24 * time.Hour)
	keepDue := now.Add(-3 * time.Hour)
	keepNext := now.Add(-2 * time.Hour)
	seed(domain.Probe{
		TokenID: tok.ID, Model: "text-valid", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: &testedValid, ValidUntil: &validValid,
		DueAt: &keepDue, NextAt: &keepNext, StaggerOffsetSeconds: 0,
	})
	// 无 tested_at：用 valid_until - validity/3。
	validNoTested := now.Add(10 * time.Hour)
	seed(domain.Probe{
		TokenID: tok.ID, Model: "text-notested", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: nil, ValidUntil: &validNoTested,
		DueAt: &oldDue, NextAt: &oldNext, StaggerOffsetSeconds: -1,
	})
	// owner=first / status=failed：不铺开。
	seed(domain.Probe{
		TokenID: tok.ID, Model: "first-row", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerFirst, TestedAt: &testedNeg, ValidUntil: &validNeg,
		DueAt: &oldDue, NextAt: &oldNext, StaggerOffsetSeconds: -1,
	})
	seed(domain.Probe{
		TokenID: tok.ID, Model: "failed-row", Protocol: domain.ProtocolChat, Status: domain.ProbeFailed,
		Owner: domain.ProbeOwnerActive, TestedAt: &testedNeg, NextAt: &oldNext, StaggerOffsetSeconds: -1,
	})
	// 图像类：validity 168h → W=54h，due 起点 112h。
	testedImg := now.Add(-1 * time.Hour)
	validImg := testedImg.Add(168 * time.Hour)
	seed(domain.Probe{
		TokenID: tok.ID, Model: "gpt-image-1", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: &testedImg, ValidUntil: &validImg,
		DueAt: &oldDue, NextAt: &oldNext, StaggerOffsetSeconds: -1,
	})

	// gpt-image-1 在按 (token, model) 排序的铺开顺序里第一个被处理（failed/first 被跳过），
	// 此时同站点还没有任何有效 offset，expected 可直接在铺开前算出。
	expImage := mustPickStaggerOffset(t, store, tok.ID, "gpt-image-1", domain.ProtocolChat, staggerTestImageWindowSeconds)

	changed, err := store.BackfillStaggerSchedules(ctx, settings, now)
	if err != nil {
		t.Fatalf("BackfillStaggerSchedules: %v", err)
	}
	if changed != 4 {
		t.Fatalf("backfill changed = %d, want 4 (text-neg, text-over, text-notested, gpt-image-1)", changed)
	}

	textValidity := 24 * time.Hour
	safety := settings.Scheduling.RevisitSafetyMinutes

	// text-neg：offset/in [0,21600)、due=next=ProbeReviewStart、valid_until/tested_at 不变。
	neg, err := store.GetProbe(ctx, tok.ID, "text-neg", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get text-neg: %v", err)
	}
	if neg.StaggerOffsetSeconds < 0 || neg.StaggerOffsetSeconds >= staggerTestTextWindowSeconds {
		t.Fatalf("text-neg offset = %d, out of [0,21600)", neg.StaggerOffsetSeconds)
	}
	if neg.ValidUntil == nil || !neg.ValidUntil.Equal(validNeg) {
		t.Fatalf("text-neg valid_until changed: %v want %v", neg.ValidUntil, validNeg)
	}
	if neg.TestedAt == nil || !neg.TestedAt.Equal(testedNeg) {
		t.Fatalf("text-neg tested_at changed: %v want %v", neg.TestedAt, testedNeg)
	}
	wantNegDue := domain.ProbeReviewStart(testedNeg, textValidity, neg.StaggerOffsetSeconds, safety)
	if neg.DueAt == nil || !neg.DueAt.Equal(wantNegDue) || neg.NextAt == nil || !neg.NextAt.Equal(wantNegDue) {
		t.Fatalf("text-neg due/next = %v/%v, want %v", neg.DueAt, neg.NextAt, wantNegDue)
	}

	// text-over：offset==W 视为无效并重新分配；valid_until 不变。
	over, err := store.GetProbe(ctx, tok.ID, "text-over", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get text-over: %v", err)
	}
	if over.StaggerOffsetSeconds < 0 || over.StaggerOffsetSeconds >= staggerTestTextWindowSeconds {
		t.Fatalf("text-over offset = %d, out of [0,21600)", over.StaggerOffsetSeconds)
	}
	wantOverDue := domain.ProbeReviewStart(testedOver, textValidity, over.StaggerOffsetSeconds, safety)
	if over.DueAt == nil || !over.DueAt.Equal(wantOverDue) || over.NextAt == nil || !over.NextAt.Equal(wantOverDue) {
		t.Fatalf("text-over due/next = %v/%v, want %v", over.DueAt, over.NextAt, wantOverDue)
	}
	if over.ValidUntil == nil || !over.ValidUntil.Equal(validOver) {
		t.Fatalf("text-over valid_until changed: %v want %v", over.ValidUntil, validOver)
	}

	// text-valid：有效 offset 不动，due/next 保留。
	validRow, err := store.GetProbe(ctx, tok.ID, "text-valid", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get text-valid: %v", err)
	}
	if validRow.StaggerOffsetSeconds != 0 || validRow.DueAt == nil || !validRow.DueAt.Equal(keepDue) ||
		validRow.NextAt == nil || !validRow.NextAt.Equal(keepNext) {
		t.Fatalf("valid-offset row was rewritten: %+v", validRow)
	}

	// text-notested：tested_at 仍为 nil；due=next=(valid_until-validity/3)+16h+offset。
	noTested, err := store.GetProbe(ctx, tok.ID, "text-notested", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get text-notested: %v", err)
	}
	if noTested.TestedAt != nil {
		t.Fatalf("text-notested tested_at was fabricated: %v", noTested.TestedAt)
	}
	derived := validNoTested.Add(-textValidity / 3)
	wantNoTestedDue := domain.ProbeReviewStart(derived, textValidity, noTested.StaggerOffsetSeconds, safety)
	if noTested.DueAt == nil || !noTested.DueAt.Equal(wantNoTestedDue) || noTested.NextAt == nil || !noTested.NextAt.Equal(wantNoTestedDue) {
		t.Fatalf("text-notested due/next = %v/%v, want %v", noTested.DueAt, noTested.NextAt, wantNoTestedDue)
	}
	if noTested.ValidUntil == nil || !noTested.ValidUntil.Equal(validNoTested) {
		t.Fatalf("text-notested valid_until changed: %v", noTested.ValidUntil)
	}

	// owner=first / failed 不动。
	firstRow, _ := store.GetProbe(ctx, tok.ID, "first-row", domain.ProtocolChat)
	if firstRow.StaggerOffsetSeconds != -1 || firstRow.DueAt == nil || !firstRow.DueAt.Equal(oldDue) {
		t.Fatalf("owner=first row was backfilled: %+v", firstRow)
	}
	failedRow, _ := store.GetProbe(ctx, tok.ID, "failed-row", domain.ProtocolChat)
	if failedRow.StaggerOffsetSeconds != -1 || failedRow.NextAt == nil || !failedRow.NextAt.Equal(oldNext) {
		t.Fatalf("failed row was backfilled: %+v", failedRow)
	}

	// 图像按类别 validity：offset ∈ [0,194400)，due=tested+112h+offset，valid_until 不变。
	img, err := store.GetProbe(ctx, tok.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get gpt-image-1: %v", err)
	}
	if img.StaggerOffsetSeconds != expImage {
		t.Fatalf("image offset = %d, want load-aware pick %d", img.StaggerOffsetSeconds, expImage)
	}
	if img.StaggerOffsetSeconds < 0 || img.StaggerOffsetSeconds >= staggerTestImageWindowSeconds {
		t.Fatalf("image offset = %d, out of [0,194400)", img.StaggerOffsetSeconds)
	}
	imageValidity := 168 * time.Hour
	wantImgDue := domain.ProbeReviewStart(testedImg, imageValidity, img.StaggerOffsetSeconds, safety)
	if img.DueAt == nil || !img.DueAt.Equal(wantImgDue) || img.NextAt == nil || !img.NextAt.Equal(wantImgDue) {
		t.Fatalf("image due/next = %v/%v, want %v", img.DueAt, img.NextAt, wantImgDue)
	}
	if img.ValidUntil == nil || !img.ValidUntil.Equal(validImg) {
		t.Fatalf("image valid_until changed: %v want %v", img.ValidUntil, validImg)
	}

	// 再次铺开：不应再改任何行。
	again, err := store.BackfillStaggerSchedules(ctx, settings, now)
	if err != nil || again != 0 {
		t.Fatalf("second backfill = %d err=%v, want 0", again, err)
	}

	// StaggerEnabled=false：不铺开、不改 due/offset。
	t.Run("disabled does nothing", func(t *testing.T) {
		store := openTestStore(t)
		ctx := context.Background()
		_, accs := createBudgetTestSite(t, store, "site-disabled", "a")
		tok := accs[0].Token
		now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
		tested := now.Add(-2 * time.Hour)
		valid := tested.Add(24 * time.Hour)
		oldDue := now.Add(-10 * time.Hour)
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: tok.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
			Owner: domain.ProbeOwnerActive, TestedAt: &tested, ValidUntil: &valid,
			DueAt: &oldDue, NextAt: &oldDue, StaggerOffsetSeconds: -1,
		}); err != nil {
			t.Fatalf("seed: %v", err)
		}
		settings := domain.DefaultProbeSettings()
		settings.Scheduling.StaggerEnabled = false
		changed, err := store.BackfillStaggerSchedules(ctx, settings, now)
		if err != nil || changed != 0 {
			t.Fatalf("disabled backfill = %d err=%v, want 0", changed, err)
		}
		got, _ := store.GetProbe(ctx, tok.ID, "m", domain.ProtocolChat)
		if got.StaggerOffsetSeconds != -1 || got.DueAt == nil || !got.DueAt.Equal(oldDue) {
			t.Fatalf("disabled backfill modified row: %+v", got)
		}
	})

	// W=0（R 很大）：任何非 0 offset 都视为无效，重算 offset=0、due=tested+validity-validity/3。
	t.Run("zero window clamps offset to zero", func(t *testing.T) {
		store := openTestStore(t)
		ctx := context.Background()
		_, accs := createBudgetTestSite(t, store, "site-zero", "a")
		tok := accs[0].Token
		now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
		tested := now.Add(-2 * time.Hour)
		valid := tested.Add(24 * time.Hour)
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: tok.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
			Owner: domain.ProbeOwnerActive, TestedAt: &tested, ValidUntil: &valid,
			DueAt: &oldDue, NextAt: &oldDue, StaggerOffsetSeconds: 42,
		}); err != nil {
			t.Fatalf("seed: %v", err)
		}
		settings := domain.DefaultProbeSettings()
		settings.Scheduling.RevisitSafetyMinutes = 1440 // 24h/3 - 24h < 0 → W=0
		changed, err := store.BackfillStaggerSchedules(ctx, settings, now)
		if err != nil || changed != 1 {
			t.Fatalf("zero-window backfill = %d err=%v, want 1", changed, err)
		}
		got, _ := store.GetProbe(ctx, tok.ID, "m", domain.ProtocolChat)
		wantDue := domain.ProbeReviewStart(tested, 24*time.Hour, 0, settings.Scheduling.RevisitSafetyMinutes)
		if got.StaggerOffsetSeconds != 0 || got.DueAt == nil || !got.DueAt.Equal(wantDue) || got.NextAt == nil || !got.NextAt.Equal(wantDue) {
			t.Fatalf("zero-window row = offset %d due %v next %v, want offset 0 due/next %v", got.StaggerOffsetSeconds, got.DueAt, got.NextAt, wantDue)
		}
		if got.ValidUntil == nil || !got.ValidUntil.Equal(valid) {
			t.Fatalf("zero-window valid_until changed: %v", got.ValidUntil)
		}
	})
}

// TestTouchTrafficStaggerRenewal 覆盖真实成功流量续期：已有有效 offset 沿用、无效则分配并持久化，
// 按类别 validity，due=next=ProbeReviewStart，重置失败字段。
func TestTouchTrafficStaggerRenewal(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	oldTested := now.Add(-10 * time.Hour)
	oldValid := now.Add(2 * time.Hour)
	oldDue := now.Add(-2 * time.Hour)
	seed := func(model string, offset int, tested, valid, due time.Time, fails int, paused bool, errCode, failClass string, httpStatus int) {
		t.Helper()
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: token.ID, Model: model, Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
			Owner: domain.ProbeOwnerActive, TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
			StaggerOffsetSeconds: offset, AutoRetryPaused: paused, FailCount: fails,
			ErrorCode: errCode, FailureClass: failClass, HTTPStatus: httpStatus,
		}); err != nil {
			t.Fatalf("seed %s: %v", model, err)
		}
	}
	// 先放一条有效 offset=500 的行（会参与 renew-new 的桶负载）。
	seed("renew-keep", 500, oldTested, oldValid, oldDue, 2, true, "x", "transport", 500)
	// renew-new 的 offset=-1 无效，铺开前可直接算 expected（它自己不参与负载）。
	expNew := mustPickStaggerOffset(t, store, token.ID, "renew-new", domain.ProtocolChat, staggerTestTextWindowSeconds)
	seed("renew-new", -1, oldTested, oldValid, oldDue, 2, true, "upstream_server_error", "transport", 500)
	// offset >= W 也视为无效并重新分配。
	seed("renew-over", staggerTestTextWindowSeconds, oldTested, oldValid, oldDue, 0, false, "", "", 200)
	// 图像类：validity 168h；offset=-1 重新分配。
	seed("gpt-image-1", -1, oldTested, oldValid, oldDue, 0, false, "", "", 200)

	for _, model := range []string{"renew-new", "renew-keep", "renew-over", "gpt-image-1"} {
		if err := store.TouchTraffic(ctx, token.ID, model, domain.ProtocolChat, now); err != nil {
			t.Fatalf("TouchTraffic(%s): %v", model, err)
		}
	}

	// renew-new：重新分配 offset（== 铺开前期望），滚动到新窗口，失败字段清空。
	newRow, _ := store.GetProbe(ctx, token.ID, "renew-new", domain.ProtocolChat)
	if newRow.StaggerOffsetSeconds != expNew {
		t.Fatalf("renew-new offset = %d, want %d", newRow.StaggerOffsetSeconds, expNew)
	}
	wantValid := now.Add(24 * time.Hour)
	wantDue := domain.ProbeReviewStart(now, 24*time.Hour, expNew, 120)
	if newRow.TestedAt == nil || !newRow.TestedAt.Equal(now) || newRow.ValidUntil == nil || !newRow.ValidUntil.Equal(wantValid) ||
		newRow.DueAt == nil || !newRow.DueAt.Equal(wantDue) || newRow.NextAt == nil || !newRow.NextAt.Equal(wantDue) {
		t.Fatalf("renew-new times = tested %v valid %v due %v next %v, want now/%v/%v", newRow.TestedAt, newRow.ValidUntil, newRow.DueAt, newRow.NextAt, wantValid, wantDue)
	}
	if newRow.FailCount != 0 || newRow.AutoRetryPaused || newRow.ErrorCode != "" || newRow.FailureClass != "" || newRow.HTTPStatus != 200 {
		t.Fatalf("renew-new failure fields not reset: %+v", newRow)
	}

	// renew-keep：已有有效 offset=500 沿用，不重新分配。
	keepRow, _ := store.GetProbe(ctx, token.ID, "renew-keep", domain.ProtocolChat)
	if keepRow.StaggerOffsetSeconds != 500 {
		t.Fatalf("renew-keep offset = %d, want existing 500", keepRow.StaggerOffsetSeconds)
	}
	wantKeepDue := domain.ProbeReviewStart(now, 24*time.Hour, 500, 120)
	if keepRow.DueAt == nil || !keepRow.DueAt.Equal(wantKeepDue) || keepRow.NextAt == nil || !keepRow.NextAt.Equal(wantKeepDue) {
		t.Fatalf("renew-keep due/next = %v/%v, want %v", keepRow.DueAt, keepRow.NextAt, wantKeepDue)
	}
	if keepRow.FailCount != 0 || keepRow.AutoRetryPaused || keepRow.HTTPStatus != 200 {
		t.Fatalf("renew-keep failure fields not reset: %+v", keepRow)
	}

	// renew-over：offset >= W 被重新分配到 [0,W)；due 用新 offset。
	overRow, _ := store.GetProbe(ctx, token.ID, "renew-over", domain.ProtocolChat)
	if overRow.StaggerOffsetSeconds < 0 || overRow.StaggerOffsetSeconds >= staggerTestTextWindowSeconds {
		t.Fatalf("renew-over offset = %d, out of [0,21600)", overRow.StaggerOffsetSeconds)
	}
	wantOverDue := domain.ProbeReviewStart(now, 24*time.Hour, overRow.StaggerOffsetSeconds, 120)
	if overRow.DueAt == nil || !overRow.DueAt.Equal(wantOverDue) || overRow.NextAt == nil || !overRow.NextAt.Equal(wantOverDue) {
		t.Fatalf("renew-over due/next = %v/%v, want %v", overRow.DueAt, overRow.NextAt, wantOverDue)
	}

	// 图像类：validity 168h → valid=now+168h，due=now+112h+offset；offset ∈ [0,54h)。
	imgRow, _ := store.GetProbe(ctx, token.ID, "gpt-image-1", domain.ProtocolChat)
	if imgRow.StaggerOffsetSeconds < 0 || imgRow.StaggerOffsetSeconds >= staggerTestImageWindowSeconds {
		t.Fatalf("image offset = %d, out of [0,194400)", imgRow.StaggerOffsetSeconds)
	}
	wantImgValid := now.Add(168 * time.Hour)
	wantImgDue := domain.ProbeReviewStart(now, 168*time.Hour, imgRow.StaggerOffsetSeconds, 120)
	if imgRow.ValidUntil == nil || !imgRow.ValidUntil.Equal(wantImgValid) ||
		imgRow.DueAt == nil || !imgRow.DueAt.Equal(wantImgDue) || imgRow.NextAt == nil || !imgRow.NextAt.Equal(wantImgDue) {
		t.Fatalf("image renewal times = valid %v due %v next %v, want %v/%v", imgRow.ValidUntil, imgRow.DueAt, imgRow.NextAt, wantImgValid, wantImgDue)
	}

	// last_success_at 记录为 now。
	traffic, err := store.ListAllTraffic(ctx)
	if err != nil {
		t.Fatalf("list traffic: %v", err)
	}
	for _, tr := range traffic {
		if !tr.LastSuccessAt.Equal(now) {
			t.Fatalf("traffic %+v last_success = %v, want now", tr, tr.LastSuccessAt)
		}
	}
}

// TestTouchTrafficStaggerDisabledUsesLegacyDue 覆盖错峰关闭时的续期口径：与通过路径一致，
// 清 offset=-1，due=next=valid_until-validity/3（不分配/不沿用 offset）；唤醒逻辑不受影响。
func TestTouchTrafficStaggerDisabledUsesLegacyDue(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	settings := domain.DefaultProbeSettings()
	settings.Scheduling.StaggerEnabled = false
	if err := store.PutProbeSettings(ctx, settings); err != nil {
		t.Fatalf("put probe settings: %v", err)
	}
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	oldTested := now.Add(-10 * time.Hour)
	oldValid := now.Add(2 * time.Hour)
	oldDue := now.Add(-2 * time.Hour)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: &oldTested, ValidUntil: &oldValid,
		DueAt: &oldDue, NextAt: &oldDue, StaggerOffsetSeconds: 500, FailCount: 2,
		AutoRetryPaused: true, ErrorCode: "x", FailureClass: "transport", HTTPStatus: 500,
	}); err != nil {
		t.Fatalf("seed passed probe: %v", err)
	}
	// 唤醒仍独立于错峰：同目标 retry 行也应被唤醒。
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m-retry", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		Owner: domain.ProbeOwnerActive, TestedAt: &oldTested, NextAt: &oldValid,
		FailCount: 3, AutoRetryPaused: true, ErrorCode: "x", FailureClass: "transport",
	}); err != nil {
		t.Fatalf("seed retry probe: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, "m", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch passed row: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, "m-retry", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch retry row: %v", err)
	}
	got, _ := store.GetProbe(ctx, token.ID, "m", domain.ProtocolChat)
	wantValid := now.Add(24 * time.Hour)
	wantDue := wantValid.Add(-24 * time.Hour / 3)
	if got.StaggerOffsetSeconds != -1 {
		t.Fatalf("stagger-disabled renewal offset = %d, want -1", got.StaggerOffsetSeconds)
	}
	if got.TestedAt == nil || !got.TestedAt.Equal(now) || got.ValidUntil == nil || !got.ValidUntil.Equal(wantValid) ||
		got.DueAt == nil || !got.DueAt.Equal(wantDue) || got.NextAt == nil || !got.NextAt.Equal(wantDue) {
		t.Fatalf("stagger-disabled renewal times = %v/%v/%v/%v, want now/%v/%v",
			got.TestedAt, got.ValidUntil, got.DueAt, got.NextAt, wantValid, wantDue)
	}
	if got.FailCount != 0 || got.AutoRetryPaused || got.ErrorCode != "" || got.HTTPStatus != 200 {
		t.Fatalf("stagger-disabled renewal fields not reset: %+v", got)
	}
	retry, _ := store.GetProbe(ctx, token.ID, "m-retry", domain.ProtocolChat)
	if retry.Status != domain.ProbeRetry || retry.NextAt == nil || !retry.NextAt.Equal(now) || retry.FailCount != 0 || retry.AutoRetryPaused {
		t.Fatalf("stagger-disabled wake = %+v, want retry woken at now", retry)
	}
}

// TestTouchTrafficWakesRetryAndFailed 覆盖同目标真实成功唤醒 failed/retry：
// 只清重试状态；不改 status、不造 passed、不续 valid_until；旧于 tested_at 或更晚已处理成功
// 的乱序流量不回退。
func TestTouchTrafficWakesRetryAndFailed(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	oldTested := now.Add(-10 * time.Minute)
	oldValid := now.Add(-5 * time.Minute) // transport 类失败可能保留旧 valid_until，唤醒不得续它。
	futureNext := now.Add(2 * time.Hour)

	for i, status := range []string{domain.ProbeRetry, domain.ProbeFailed} {
		model := "wake-" + status
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: token.ID, Model: model, Protocol: domain.ProtocolChat, Status: status,
			Owner: domain.ProbeOwnerActive, TestedAt: &oldTested, ValidUntil: &oldValid,
			NextAt: &futureNext, FailCount: 3 + i, AutoRetryPaused: true,
			ErrorCode: "upstream_timeout", FailureClass: "transport", HTTPStatus: 503,
		}); err != nil {
			t.Fatalf("seed %s: %v", model, err)
		}
		if err := store.TouchTraffic(ctx, token.ID, model, domain.ProtocolChat, now); err != nil {
			t.Fatalf("touch %s: %v", model, err)
		}
		got, _ := store.GetProbe(ctx, token.ID, model, domain.ProtocolChat)
		if got.Status != status {
			t.Fatalf("%s status = %q, want unchanged %q", model, got.Status, status)
		}
		if got.TestedAt == nil || !got.TestedAt.Equal(oldTested) {
			t.Fatalf("%s tested_at = %v, want unchanged %v (wake must not fake a pass)", model, got.TestedAt, oldTested)
		}
		if got.ValidUntil == nil || !got.ValidUntil.Equal(oldValid) {
			t.Fatalf("%s valid_until = %v, want unchanged %v (wake must not renew validity)", model, got.ValidUntil, oldValid)
		}
		if got.NextAt == nil || !got.NextAt.Equal(now) || got.FailCount != 0 || got.AutoRetryPaused {
			t.Fatalf("%s after wake = next %v failCount %d paused %v, want next=now failCount=0 paused=false",
				model, got.NextAt, got.FailCount, got.AutoRetryPaused)
		}
		// 唤醒只清重试状态，不清错误字段。
		if got.ErrorCode != "upstream_timeout" || got.FailureClass != "transport" {
			t.Fatalf("%s error fields changed by wake: %q/%q", model, got.ErrorCode, got.FailureClass)
		}
	}

	// 旧于当前 tested_at 的流量不唤醒：retry 行 tested_at=now-1m，流量 at=now-5m。
	staleModel := "wake-stale"
	staleTested := now.Add(-1 * time.Minute)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: staleModel, Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		Owner: domain.ProbeOwnerActive, TestedAt: &staleTested, NextAt: &futureNext,
		FailCount: 4, AutoRetryPaused: true, ErrorCode: "upstream_timeout", FailureClass: "transport",
	}); err != nil {
		t.Fatalf("seed stale row: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, staleModel, domain.ProtocolChat, now.Add(-5*time.Minute)); err != nil {
		t.Fatalf("older touch: %v", err)
	}
	staleRow, _ := store.GetProbe(ctx, token.ID, staleModel, domain.ProtocolChat)
	if staleRow.NextAt == nil || !staleRow.NextAt.Equal(futureNext) || staleRow.FailCount != 4 || !staleRow.AutoRetryPaused {
		t.Fatalf("older traffic woke newer failure: %+v", staleRow)
	}
	// 较新的流量可以唤醒。
	if err := store.TouchTraffic(ctx, token.ID, staleModel, domain.ProtocolChat, now); err != nil {
		t.Fatalf("newer touch: %v", err)
	}
	woken, _ := store.GetProbe(ctx, token.ID, staleModel, domain.ProtocolChat)
	if woken.NextAt == nil || !woken.NextAt.Equal(now) || woken.FailCount != 0 || woken.AutoRetryPaused {
		t.Fatalf("newer traffic did not wake: %+v", woken)
	}

	// 唤醒后再次失败（tested_at 前进）→ 之前时刻的乱序流量不得回退它。
	failTested := now.Add(1 * time.Minute)
	failNext := now.Add(30 * time.Minute)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: staleModel, Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		Owner: domain.ProbeOwnerActive, TestedAt: &failTested, NextAt: &failNext,
		FailCount: 1, AutoRetryPaused: true, ErrorCode: "upstream_timeout", FailureClass: "transport",
	}); err != nil {
		t.Fatalf("re-seed failure: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, staleModel, domain.ProtocolChat, now.Add(30*time.Second)); err != nil {
		t.Fatalf("delayed touch: %v", err)
	}
	reFailed, _ := store.GetProbe(ctx, token.ID, staleModel, domain.ProtocolChat)
	if reFailed.NextAt == nil || !reFailed.NextAt.Equal(failNext) || reFailed.FailCount != 1 || !reFailed.AutoRetryPaused {
		t.Fatalf("delayed traffic regressed newer failure: %+v", reFailed)
	}
	// 更新的流量唤醒。
	if err := store.TouchTraffic(ctx, token.ID, staleModel, domain.ProtocolChat, now.Add(2*time.Minute)); err != nil {
		t.Fatalf("fresh touch: %v", err)
	}
	wokenAgain, _ := store.GetProbe(ctx, token.ID, staleModel, domain.ProtocolChat)
	if wokenAgain.NextAt == nil || !wokenAgain.NextAt.Equal(now.Add(2*time.Minute)) || wokenAgain.FailCount != 0 || wokenAgain.AutoRetryPaused {
		t.Fatalf("fresh traffic did not wake re-failed row: %+v", wokenAgain)
	}

	// last_success 守卫：即便行 tested_at 较老，旧于已处理的更晚成功流量也不唤醒。
	// （模拟并发下迟到流量：last_success=now+2m，而流量 at=now+1m。）
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: staleModel, Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		Owner: domain.ProbeOwnerActive, TestedAt: &now, NextAt: &failNext,
		FailCount: 3, AutoRetryPaused: true, ErrorCode: "upstream_timeout", FailureClass: "transport",
	}); err != nil {
		t.Fatalf("seed last_success guard row: %v", err)
	}
	if err := store.TouchTraffic(ctx, token.ID, staleModel, domain.ProtocolChat, now.Add(time.Minute)); err != nil {
		t.Fatalf("stale-vs-last_success touch: %v", err)
	}
	guarded, _ := store.GetProbe(ctx, token.ID, staleModel, domain.ProtocolChat)
	if guarded.NextAt == nil || !guarded.NextAt.Equal(failNext) || guarded.FailCount != 3 || !guarded.AutoRetryPaused {
		t.Fatalf("traffic older than last_success woke row: %+v", guarded)
	}

	// last_success_at 不回退：之后用更早时间 touch 不得把表里的 now+2m 写回去。
	if err := store.TouchTraffic(ctx, token.ID, staleModel, domain.ProtocolChat, now.Add(-time.Hour)); err != nil {
		t.Fatalf("very old touch: %v", err)
	}
	var lastRaw string
	if err := store.db.QueryRowContext(ctx, `
		SELECT last_success_at FROM model_pool_traffic WHERE token_id=? AND model=? AND protocol=?`,
		token.ID, staleModel, domain.ProtocolChat).Scan(&lastRaw); err != nil {
		t.Fatalf("read last_success: %v", err)
	}
	if !parseTime(lastRaw).Equal(now.Add(2 * time.Minute)) {
		t.Fatalf("last_success_at = %s, want %v (monotonic, no regression)", lastRaw, now.Add(2*time.Minute))
	}
}

// TestProbeV2FieldRoundTrip 覆盖 UpsertProbe/GetProbe/ListProbesByToken/ListAllProbes 的
// offset/paused 透传（含零值 offset=0 合法，不得改写为 -1），以及转换探测 paused 读写。
func TestProbeV2FieldRoundTrip(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)

	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		Owner: domain.ProbeOwnerActive, TestedAt: &now, ValidUntil: &now,
		StaggerOffsetSeconds: 123, AutoRetryPaused: true, FailCount: 4,
	}); err != nil {
		t.Fatalf("upsert probe with v2 fields: %v", err)
	}
	// 零值 offset=0 是有效 offset（不是"未分配"的 -1）。
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: token.ID, Model: "zero-offset", Protocol: domain.ProtocolChat, Status: domain.ProbePending,
	}); err != nil {
		t.Fatalf("upsert zero-offset probe: %v", err)
	}

	got, err := store.GetProbe(ctx, token.ID, "m", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe: %v", err)
	}
	if got.StaggerOffsetSeconds != 123 || !got.AutoRetryPaused {
		t.Fatalf("GetProbe v2 fields = offset %d paused %v, want 123/true", got.StaggerOffsetSeconds, got.AutoRetryPaused)
	}
	byToken, err := store.ListProbesByToken(ctx, token.ID)
	if err != nil || len(byToken) != 2 {
		t.Fatalf("ListProbesByToken = %+v err=%v, want 2", byToken, err)
	}
	foundZero := false
	for _, p := range byToken {
		switch p.Model {
		case "m":
			if p.StaggerOffsetSeconds != 123 || !p.AutoRetryPaused {
				t.Fatalf("ListProbesByToken m v2 fields = %+v", p)
			}
		case "zero-offset":
			foundZero = true
			if p.StaggerOffsetSeconds != 0 || p.AutoRetryPaused {
				t.Fatalf("zero-value offset must stay 0 (valid offset), got %+v", p)
			}
		}
	}
	if !foundZero {
		t.Fatalf("zero-offset probe missing from ListProbesByToken")
	}
	all, err := store.ListAllProbes(ctx)
	if err != nil || len(all) != 2 {
		t.Fatalf("ListAllProbes = %+v err=%v, want 2", all, err)
	}
	for _, p := range all {
		if p.Model == "m" && (p.StaggerOffsetSeconds != 123 || !p.AutoRetryPaused) {
			t.Fatalf("ListAllProbes m v2 fields = %+v", p)
		}
		if p.Model == "zero-offset" && (p.StaggerOffsetSeconds != 0 || p.AutoRetryPaused) {
			t.Fatalf("ListAllProbes zero-offset v2 fields = %+v", p)
		}
	}

	// 转换探测 paused 往返（Upsert false→true→false；List 两个入口都透传）。
	cp := domain.ConversionProbe{
		TokenID: token.ID, Model: "m", ClientProtocol: domain.ProtocolChat,
		UpstreamProtocol: domain.ProtocolMessages, Status: domain.ConversionProbeRetry,
		TestedAt: &now, NextAt: &now, FailCount: 5, ErrorCode: "upstream_timeout", AutoRetryPaused: true,
	}
	if err := store.UpsertConversionProbe(ctx, cp); err != nil {
		t.Fatalf("upsert conversion probe paused: %v", err)
	}
	list, err := store.ListConversionProbesByToken(ctx, token.ID)
	if err != nil || len(list) != 1 || !list[0].AutoRetryPaused || list[0].FailCount != 5 {
		t.Fatalf("ListConversionProbesByToken paused = %+v err=%v", list, err)
	}
	allConv, err := store.ListAllConversionProbes(ctx)
	if err != nil || len(allConv) != 1 || !allConv[0].AutoRetryPaused {
		t.Fatalf("ListAllConversionProbes paused = %+v err=%v", allConv, err)
	}
	// EnsureConversionProbe 不覆盖已有行（paused 保持 true）。
	if inserted, err := store.EnsureConversionProbe(ctx, domain.ConversionProbe{
		TokenID: token.ID, Model: "m", ClientProtocol: domain.ProtocolChat,
		UpstreamProtocol: domain.ProtocolMessages, AutoRetryPaused: false,
	}); err != nil || inserted {
		t.Fatalf("EnsureConversionProbe existing = inserted %v err=%v, want false/nil", inserted, err)
	}
	list, _ = store.ListConversionProbesByToken(ctx, token.ID)
	if !list[0].AutoRetryPaused {
		t.Fatalf("EnsureConversionProbe overwrote existing paused row")
	}
	// 清 paused 后读回 false。
	cp.AutoRetryPaused = false
	if err := store.UpsertConversionProbe(ctx, cp); err != nil {
		t.Fatalf("upsert conversion probe unpaused: %v", err)
	}
	list, _ = store.ListConversionProbesByToken(ctx, token.ID)
	if list[0].AutoRetryPaused || list[0].FailCount != 5 {
		t.Fatalf("conversion probe after unpause = %+v", list[0])
	}
}

package downstreamcheck

import (
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/modelsdev"
)

// FR-BILL-050：只有尚未释放的倒挂证据才驱动当前倒挂展示与计数。
func TestCurrentPairVerdictReleasedAndRedetected(t *testing.T) {
	classes := []PairClass{
		{Model: "model-a", Class: "input", Status: modelsdev.StatusInverted, WeightedStatus: modelsdev.StatusBelow},
		{Model: "model-a", Class: "output", Status: modelsdev.StatusBelow, WeightedStatus: modelsdev.StatusInverted},
		{Model: "model-b", Class: "input", Status: modelsdev.StatusInverted, WeightedStatus: modelsdev.StatusInverted},
		{Model: "model-c", Class: "input", Status: modelsdev.StatusBelow, WeightedStatus: modelsdev.StatusBelow},
	}
	base := Pair{Status: StatusInverted, Inverted: true, WeightedInverted: true, Classes: classes}

	t.Run("active blocked models remain inverted", func(t *testing.T) {
		p := base
		p.BlockedModels = []string{"model-a", "model-b"}
		p.Blocked = true
		p.ReleasedModels = []string{"model-c"}
		status, current, classes, weighted := currentPairVerdict(p)
		if status != StatusInverted || !current || classes != 2 || weighted != 2 {
			t.Fatalf("status=%q current=%v classes=%d weighted=%d", status, current, classes, weighted)
		}
	})
	t.Run("all inverted models released is neutral released", func(t *testing.T) {
		p := base
		p.ReleasedModels = []string{"model-a", "model-b"}
		status, current, classes, weighted := currentPairVerdict(p)
		if status != StatusReleased || current || classes != 0 || weighted != 0 {
			t.Fatalf("status=%q current=%v classes=%d weighted=%d", status, current, classes, weighted)
		}
	})
	t.Run("one released model does not hide another live inverted model", func(t *testing.T) {
		p := base
		p.ReleasedModels = []string{"model-a"}
		status, current, classes, weighted := currentPairVerdict(p)
		if status != StatusInverted || !current || classes != 1 || weighted != 1 {
			t.Fatalf("status=%q current=%v classes=%d weighted=%d", status, current, classes, weighted)
		}
	})
	t.Run("raw clear with a released record stays clear not inverted", func(t *testing.T) {
		p := Pair{Status: StatusClear, Inverted: false, WeightedInverted: false, ReleasedModels: []string{"model-a"}}
		status, current, classes, weighted := currentPairVerdict(p)
		if status != StatusClear || current || classes != 0 || weighted != 0 {
			t.Fatalf("status=%q current=%v classes=%d weighted=%d", status, current, classes, weighted)
		}
	})
	t.Run("margin-only inverted without released models stays inverted", func(t *testing.T) {
		p := Pair{Status: StatusInverted, Inverted: true}
		status, current, classes, weighted := currentPairVerdict(p)
		if status != StatusInverted || !current || classes != 0 || weighted != 0 {
			t.Fatalf("status=%q current=%v classes=%d weighted=%d", status, current, classes, weighted)
		}
	})
	t.Run("margin-only inverted with released models is suppressed", func(t *testing.T) {
		p := Pair{Status: StatusInverted, Inverted: true, ReleasedModels: []string{"model-a"}}
		status, current, _, _ := currentPairVerdict(p)
		if status != StatusReleased || current {
			t.Fatalf("status=%q current=%v", status, current)
		}
	})
}

// Build 集成：给倒挂 pair 的倒挂模型写入 observing 释放记录后，原始窗口统计/金额
// 不变，但当前状态变为 released、不计入当前倒挂 KPI；写入生效 blocked 后立即恢复。
func TestBuildReleasedRecordsHideCurrentInversionOnly(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.10), "snapshot")
	f.route("m-a", true, ch(1, true))
	f.route("m-b", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)})
	// m-a：当前档与加权档都倒挂；m-b：当前档 below、仅加权档倒挂。
	f.benchRow("m-a", 1,
		comparableBench("input", "10", "40", "4.0", "0.4", "40", "4.0", "0.4"),
		comparableBench("output", "10", "30", "2.1", "0.21", "31", "2.17", "0.217"),
	)
	f.benchRow("m-b", 1,
		comparableBench("input", "10", "1.666", "1.0", "0.1", "2", "2.0", "0.2"),
	)

	baseline := f.run()
	bp := pairByID(t, baseline, "1|1")
	if !bp.CurrentInverted || bp.CurrentStatus != StatusInverted || bp.CurrentInvertedClasses != 2 || bp.CurrentWeightedInvertedClasses != 3 ||
		len(bp.ReleasedModels) != 0 || bp.Blocked {
		t.Fatalf("baseline pair current verdict = %+v", bp)
	}
	if baseline.Summary.CurrentInvertedPairs != 1 || baseline.Summary.InvertedPairs != 1 ||
		baseline.Summary.CurrentInvertedClasses != 2 || baseline.Summary.CurrentWeightedInvertedClasses != 3 {
		t.Fatalf("baseline summary = %+v", baseline.Summary)
	}
	now := f.now
	// 释放态：两个倒挂模型的 observing 记录，不阻断。
	f.keys[0].InversionBlocks = []domain.InversionBlock{
		{TokenID: 1, Model: "m-a", State: domain.InversionBlockStateObserving, Source: domain.InversionBlockSourceAuto, ObserveAfter: now.Add(-time.Hour), UpdatedAt: now.Add(-time.Hour)},
		{TokenID: 1, Model: "m-b", State: domain.InversionBlockStateObserving, Source: domain.InversionBlockSourceAuto, ObserveAfter: now.Add(-time.Hour), UpdatedAt: now.Add(-time.Hour)},
	}
	released := f.run()
	rp := pairByID(t, released, "1|1")
	if rp.Status != StatusInverted || !rp.Inverted || !rp.WeightedInverted || rp.InvertedClasses != 2 || rp.WeightedInvertedClasses != 3 {
		t.Fatalf("released pair raw window verdict changed: %+v", rp)
	}
	if rp.CurrentStatus != StatusReleased || rp.CurrentInverted || rp.Blocked ||
		rp.CurrentInvertedClasses != 0 || rp.CurrentWeightedInvertedClasses != 0 ||
		len(rp.ReleasedModels) != 2 {
		t.Fatalf("released pair current verdict = %q inverted=%v classes=%d/%d released=%v",
			rp.CurrentStatus, rp.CurrentInverted, rp.CurrentInvertedClasses, rp.CurrentWeightedInvertedClasses, rp.ReleasedModels)
	}
	if released.Summary.InvertedPairs != 1 || released.Summary.InvertedClasses != 2 || released.Summary.WeightedInvertedClasses != 3 || released.Summary.WeightedInvertedPairs != 1 {
		t.Fatalf("raw summary changed after release: %+v", released.Summary)
	}
	if released.Summary.CurrentInvertedPairs != 0 || released.Summary.CurrentReleasedPairs != 1 ||
		released.Summary.CurrentInvertedClasses != 0 || released.Summary.CurrentWeightedInvertedClasses != 0 {
		t.Fatalf("current summary after release = %+v", released.Summary)
	}
	kv := keyByID(t, released, 1)
	if kv.InvertedPairs != 1 || kv.CurrentInvertedPairs != 0 || kv.CurrentReleasedPairs != 1 || kv.CurrentInvertedClasses != 0 {
		t.Fatalf("key current counts after release = %+v", kv)
	}
	// 金额/窗口原始数值不因展示口径改变。
	if strVal(rp.DownstreamRevenueUSD) != strVal(bp.DownstreamRevenueUSD) || strVal(rp.ModeledMarginUSD) != strVal(bp.ModeledMarginUSD) {
		t.Fatalf("released pair amounts changed: before=%+v after=%+v", bp, rp)
	}

	// 仅对 m-a 再次写入生效 blocked：m-a 的价类重新计入当前倒挂；仍释放的 m-b 不计入。
	f.keys[0].InversionBlocks[0] = domain.InversionBlock{
		TokenID: 1, Model: "m-a", State: domain.InversionBlockStateBlocked, Source: domain.InversionBlockSourceAuto,
		Until: now.Add(20 * time.Minute), UpdatedAt: now,
	}
	reblocked := f.run()
	abp := pairByID(t, reblocked, "1|1")
	if abp.CurrentStatus != StatusInverted || !abp.CurrentInverted || !abp.Blocked || len(abp.BlockedModels) != 1 || abp.BlockedModels[0] != "m-a" {
		t.Fatalf("reblocked pair current verdict = %q inverted=%v blocked=%v models=%v", abp.CurrentStatus, abp.CurrentInverted, abp.Blocked, abp.BlockedModels)
	}
	if len(abp.ReleasedModels) != 1 || abp.ReleasedModels[0] != "m-b" {
		t.Fatalf("released models after reblock = %v", abp.ReleasedModels)
	}
	// m-a 原始倒挂价类：input 当前+加权、output 当前+加权 = 当前档 2、加权 2；m-b 仍被释放，不计入。
	if abp.CurrentInvertedClasses != 2 || abp.CurrentWeightedInvertedClasses != 2 {
		t.Fatalf("reblocked current class counts = %d/%d", abp.CurrentInvertedClasses, abp.CurrentWeightedInvertedClasses)
	}
	if reblocked.Summary.CurrentInvertedPairs != 1 || reblocked.Summary.CurrentReleasedPairs != 0 ||
		reblocked.Summary.CurrentInvertedClasses != 2 || reblocked.Summary.CurrentWeightedInvertedClasses != 2 {
		t.Fatalf("reblocked current summary = %+v", reblocked.Summary)
	}
	// m-a 之后也释放，则 pair 重新回到 release（不是 clear，原始倒挂仍保留）。
	f.keys[0].InversionBlocks[0].State = domain.InversionBlockStateObserving
	f.keys[0].InversionBlocks[0].Until = time.Time{}
	f.keys[0].InversionBlocks[0].ObserveAfter = now
	releasedAgain := f.run()
	if p := pairByID(t, releasedAgain, "1|1"); p.CurrentStatus != StatusReleased || p.CurrentInverted {
		t.Fatalf("released-again pair = %q inverted=%v", p.CurrentStatus, p.CurrentInverted)
	}
}

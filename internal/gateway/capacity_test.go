package gateway

import (
	"testing"
	"time"
)

// TestCapacityKeyInflight 覆盖 FR-DK-024：分发 Key 并发上限，0 = 无限制。
func TestCapacityKeyInflight(t *testing.T) {
	capacity := NewCapacity()
	for i := 0; i < 5; i++ {
		if !capacity.AcquireKey(1, 0) {
			t.Fatalf("0 应表示无限制")
		}
	}
	for i := 0; i < 5; i++ {
		capacity.ReleaseKey(1)
	}
	if got := capacity.KeyInflight(1); got != 0 {
		t.Fatalf("KeyInflight = %d, want 0", got)
	}

	if !capacity.AcquireKey(2, 2) || !capacity.AcquireKey(2, 2) {
		t.Fatalf("前两个请求应被允许")
	}
	if capacity.AcquireKey(2, 2) {
		t.Fatalf("超过 maxInflight 仍被允许")
	}
	capacity.ReleaseKey(2)
	if !capacity.AcquireKey(2, 2) {
		t.Fatalf("释放后应重新可用")
	}
	if got := capacity.KeyInflight(2); got != 2 {
		t.Fatalf("KeyInflight = %d, want 2", got)
	}
}

// TestCapacityKeyInflightCountsSnapshot 覆盖 FR-DK-024 / FR-UI-014：
// 管理面快照只返回正数在途条目、按实际计数拷贝，不与限流内部 map 共享存储。
func TestCapacityKeyInflightCountsSnapshot(t *testing.T) {
	capacity := NewCapacity()
	if snapshot := capacity.KeyInflightCounts(); len(snapshot) != 0 {
		t.Fatalf("初始快照应为空: %+v", snapshot)
	}
	if !capacity.AcquireKey(1, 0) || !capacity.AcquireKey(1, 0) || !capacity.AcquireKey(2, 3) {
		t.Fatal("前三个请求应被允许")
	}
	snapshot := capacity.KeyInflightCounts()
	if len(snapshot) != 2 || snapshot[1] != 2 || snapshot[2] != 1 {
		t.Fatalf("快照 = %+v, want map[1:2 2:1]", snapshot)
	}
	// 修改快照不影响真实计数。
	snapshot[1] = 99
	delete(snapshot, 2)
	if capacity.KeyInflight(1) != 2 || capacity.KeyInflight(2) != 1 {
		t.Fatalf("快照必须独立拷贝: key1=%d key2=%d", capacity.KeyInflight(1), capacity.KeyInflight(2))
	}
	// 释放到 0 后从快照消失（空闲 Key 不在 map 中，读侧按 0 解释）。
	capacity.ReleaseKey(2)
	if after := capacity.KeyInflightCounts(); len(after) != 1 || after[1] != 2 {
		t.Fatalf("释放后快照 = %+v, want map[1:2]", after)
	}
	// 并发放行仍计入快照（不限并发的 Key 也计数）。
	for i := 0; i < 5; i++ {
		if !capacity.AcquireKey(3, 0) {
			t.Fatal("maxInflight=0 应无限制")
		}
	}
	if snapshot := capacity.KeyInflightCounts(); snapshot[3] != 5 {
		t.Fatalf("不限并发 Key 的实际在途 = %d, want 5", snapshot[3])
	}
}

// TestCapacityTokenAndBusyTokens 覆盖 FR-DK-024/FR-RT-029：上游 Key 并发与
// BusyTokens 传给规划器以 upstream_concurrency_full 排除。
func TestCapacityTokenAndBusyTokens(t *testing.T) {
	capacity := NewCapacity()
	if busy := capacity.BusyTokens(); len(busy) != 0 {
		t.Fatalf("初始不应有 busy token: %+v", busy)
	}
	if !capacity.AcquireToken(7, 2) {
		t.Fatalf("第一个请求应被允许")
	}
	if busy := capacity.BusyTokens(); busy[7] {
		t.Fatalf("未达上限却被标记 busy")
	}
	if !capacity.AcquireToken(7, 2) {
		t.Fatalf("第二个请求应被允许")
	}
	if busy := capacity.BusyTokens(); !busy[7] {
		t.Fatalf("达到上限未标记 busy")
	}
	if capacity.AcquireToken(7, 2) {
		t.Fatalf("超过并发上限仍被允许")
	}
	capacity.ReleaseToken(7)
	if busy := capacity.BusyTokens(); busy[7] {
		t.Fatalf("释放一个名额后不应再 busy")
	}
	capacity.ReleaseToken(7)
	if got := capacity.TokenInflight(7); got != 0 {
		t.Fatalf("TokenInflight = %d, want 0", got)
	}
	if busy := capacity.BusyTokens(); busy[7] {
		t.Fatalf("没有在途请求时不应 busy")
	}

	// 0 表示无限制。
	for i := 0; i < 10; i++ {
		if !capacity.AcquireToken(8, 0) {
			t.Fatalf("0 应表示无限制")
		}
	}
}

// TestCapacityTokenLoads 覆盖 plan-m3 §4.3/§5.1：TokenLoads 返回每个上游 Key 的
// 在途数供 balanced 负载项使用；并发上限 0（不限）的 token 同样计数，释放后消失。
func TestCapacityTokenLoads(t *testing.T) {
	capacity := NewCapacity()
	if loads := capacity.TokenLoads(); len(loads) != 0 {
		t.Fatalf("初始不应有在途负载: %+v", loads)
	}
	// 上限 >0：在途 2 个。
	if !capacity.AcquireToken(7, 2) || !capacity.AcquireToken(7, 2) {
		t.Fatalf("前两个请求应被允许")
	}
	// 上限 0（不限并发）：在途 3 个。
	for i := 0; i < 3; i++ {
		if !capacity.AcquireToken(8, 0) {
			t.Fatalf("0 应表示无限制")
		}
	}
	loads := capacity.TokenLoads()
	if loads[7] != 2 || loads[8] != 3 {
		t.Fatalf("TokenLoads = %+v, want 7→2、8→3", loads)
	}
	// 返回独立副本：修改返回值不影响计数器。
	loads[7] = 99
	if got := capacity.TokenInflight(7); got != 2 {
		t.Fatalf("TokenLoads 返回了共享 map: TokenInflight = %d", got)
	}
	// 释放后没有在途请求的 token 不再出现。
	capacity.ReleaseToken(7)
	capacity.ReleaseToken(7)
	loads = capacity.TokenLoads()
	if _, ok := loads[7]; ok {
		t.Fatalf("释放后仍出现在 TokenLoads: %+v", loads)
	}
	if loads[8] != 3 {
		t.Fatalf("TokenLoads[8] = %d, want 3", loads[8])
	}
	for i := 0; i < 3; i++ {
		capacity.ReleaseToken(8)
	}
	if loads := capacity.TokenLoads(); len(loads) != 0 {
		t.Fatalf("全部释放后应为空: %+v", loads)
	}
}

// TestCapacityRPMWindow 覆盖 FR-DK-024：分发 Key 的 1 分钟滑动窗口。
func TestCapacityRPMWindow(t *testing.T) {
	capacity := NewCapacity()
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	capacity.now = func() time.Time { return now }

	for i := 0; i < 3; i++ {
		if !capacity.AllowRPM(1, 3) {
			t.Fatalf("第 %d 个请求应被允许", i+1)
		}
	}
	if capacity.AllowRPM(1, 3) {
		t.Fatalf("超出 RPM 仍被允许")
	}
	if got := capacity.RPMUsed(1); got != 3 {
		t.Fatalf("RPMUsed = %d, want 3", got)
	}

	// 窗口滑过后旧记录失效。
	now = now.Add(61 * time.Second)
	if !capacity.AllowRPM(1, 3) {
		t.Fatalf("窗口滑过后应重新允许")
	}
	if got := capacity.RPMUsed(1); got != 1 {
		t.Fatalf("窗口滑过后 RPMUsed = %d, want 1", got)
	}

	// 0 = 无限制，不记录窗口。
	if !capacity.AllowRPM(2, 0) {
		t.Fatalf("0 应表示无限制")
	}
	if got := capacity.RPMUsed(2); got != 0 {
		t.Fatalf("无限制时不应记录窗口: %d", got)
	}
}

// TestCapacityConcurrentSafety 用并发压测确认计数不丢（-race 下也能跑）。
func TestCapacityConcurrentSafety(t *testing.T) {
	capacity := NewCapacity()
	const workers = 32
	done := make(chan struct{}, workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer func() { done <- struct{}{} }()
			if capacity.AcquireKey(1, 8) {
				defer capacity.ReleaseKey(1)
			}
			if capacity.AcquireToken(2, 4) {
				defer capacity.ReleaseToken(2)
			}
			capacity.AllowRPM(1, 1000)
			capacity.BusyTokens()
			capacity.TokenLoads()
		}()
	}
	for i := 0; i < workers; i++ {
		<-done
	}
	if got := capacity.KeyInflight(1); got != 0 {
		t.Fatalf("KeyInflight 泄漏 = %d", got)
	}
	if got := capacity.TokenInflight(2); got != 0 {
		t.Fatalf("TokenInflight 泄漏 = %d", got)
	}
}

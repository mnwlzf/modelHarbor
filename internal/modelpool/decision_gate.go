package modelpool

import (
	"sync"
	"time"
)

// decisionHeartbeat 是相同 skipped 状态的最长静默期：期间不重复落库，
// 到期再写一条心跳，保证页面仍能解释“这一轮为什么没有探测”。
const decisionHeartbeat = time.Hour

type decisionTraceState struct {
	decision  string
	reason    string
	tier      string
	writtenAt time.Time
}

// decisionTrace 负责探测决策的事件化留痕（FR-POOL-022）：
//   - probed 是真实探测结果，每次都写；
//   - 同一 token 的 skipped 状态发生变化则立即写；
//   - 相同状态在心跳间隔内不重复写。
//
// 数据目录只允许单进程（NFR-REL-005），因此进程内缓存即可；重启最多为每个
// token 重写一条当前状态。主动探测和首探各自持有独立实例，互不吞掉对方的状态。
type decisionTrace struct {
	mu        sync.Mutex
	last      map[int64]decisionTraceState
	heartbeat time.Duration
}

func (d *decisionTrace) allow(tokenID int64, decision, reason, tier string, at time.Time) bool {
	d.mu.Lock()
	defer d.mu.Unlock()

	if d.last == nil {
		d.last = make(map[int64]decisionTraceState)
	}
	prev, seen := d.last[tokenID]
	if decision == decisionSkipped && seen &&
		prev.decision == decision && prev.reason == reason && prev.tier == tier {
		heartbeat := d.heartbeat
		if heartbeat <= 0 {
			heartbeat = decisionHeartbeat
		}
		elapsed := at.Sub(prev.writtenAt)
		if elapsed >= 0 && elapsed < heartbeat {
			return false
		}
	}
	d.last[tokenID] = decisionTraceState{
		decision: decision, reason: reason, tier: tier, writtenAt: at,
	}
	return true
}

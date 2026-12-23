package persistence

import (
	"context"
	"database/sql"
)

// billingStuckLookbackRepairMigration 是一次性存量修复迁移在 schema_migrations 中的守卫名。
// 迁移只执行一次：即便守卫丢失后重跑，目标谓词已无行可改，不会重复递增 cursor_version。
const billingStuckLookbackRepairMigration = "billing_stuck_lookback_repair_v1"

// migrateBillingStuckLookbackV1 修复旧版本回填游标遗留的 lookback 僵死任务（FR-BILL-005）。
//
// 背景：旧状态机在命中旧检查点后安排一页 lookback；若 lookback 页越过末尾返回空页，
// 或整页都比持久化 tail 新，progressed=false 会让任务永久停在 page>1、lookback=1、
// approximate=1，每轮重读同一页而既不完成本轮也不推进 checkpoint。游标代码修好后，
// 这些存量行仍可能按旧游标继续空转（且每行占住账号/同源读取门），因此启动时做一次性
// 归一化，把它们放回“页 1 开始新一轮”的干净状态：
//
//   - 只命中 lookback=1 AND page>1 的行（生产快照 33/33 卡死任务均为此形状；lookback=1
//     只可能与 page>=2 一同产生，page>1 且 lookback=0 的在途防漂移重试、空闲任务均不动）；
//   - 清空本轮状态 page=1、total=-1、head_time/head_id=”/0、tail_time/tail_id=”/0、
//     lookback=0、checkpoint_hit=0、approximate=0；next_at 设为迁移时刻，使任务立即到期；
//   - 保留 checkpoint_time/checkpoint_id（下一轮从页 1 重扫并在命中旧检查点后单调前进）、
//     scan_count、last_at、last_error、page_size、active_until、account_epoch；
//   - cursor_version 递增，令任何持有旧游标的迟到提交在 CAS 处失败，不会覆盖修复结果；
//   - 不触碰 billing_pending/billing_ledger/billing_matches/billing_reads/billing_gates，
//     不伪造 matched、金额或读取审计；预算与门仍由 ReserveBillingRead 强制执行。
//
// 与 billing_page_size_default_v1 一样，迁移在 Open 的 migrate 事务内执行，守卫写入同一事务，
// 失败整体回滚（NFR-REL-002）。若迁移提交后进程再重启，守卫直接短路，不再重置。
func migrateBillingStuckLookbackV1(ctx context.Context, tx *sql.Tx) error {
	var applied int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM schema_migrations WHERE name=?`, billingStuckLookbackRepairMigration).Scan(&applied); err != nil {
		return wrap("check billing stuck lookback repair migration", err)
	}
	if applied > 0 {
		return nil
	}
	now := nowString()
	// 先归一化目标行，再登记守卫：两者同一事务，失败一起回滚。谓词只依赖本轮状态，
	// 不写 matched/金额列。next_at 置于迁移时刻，任务下一 tick 即可从页 1 重扫。
	if _, err := tx.ExecContext(ctx, `
		UPDATE billing_tasks SET page=1, total=-1, head_time='', head_id=0, tail_time='', tail_id=0,
			lookback=0, no_progress_reads=0, checkpoint_missing_reads=0, checkpoint_hit=0, approximate=0, next_at=?, cursor_version=cursor_version+1
		WHERE lookback=1 AND page>1`, now); err != nil {
		return wrap("repair stuck billing lookback tasks", err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO schema_migrations(name, applied_at) VALUES(?, ?)`,
		billingStuckLookbackRepairMigration, now); err != nil {
		return wrap("record billing stuck lookback repair migration", err)
	}
	return nil
}

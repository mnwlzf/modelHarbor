package persistence

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-046：管理员手动修复单个账单任务的游标。
//
// 仅修改指定 (account_id, model, day) 任务的游标列，不联网、不扣读取预算，
// 不触碰 billing_pending / billing_ledger / billing_matches / billing_reads /
// billing_gates / billing_options / billing_schedule，也不伪造 matched 或金额。
// 任务模型按原始拼写（区分大小写）精确定位；expectedCursorVersion 与 cursor_version
// 做乐观并发校验，任何并发读取提交或其它修复都会使版本不匹配而拒绝覆盖。

// ErrBillingTaskNotFound 表示指定的账单任务不存在（FR-BILL-046）。
var ErrBillingTaskNotFound = errors.New("billing task not found")

// BillingTaskRepairInput 是一次手动游标修复请求（FR-BILL-046）。
type BillingTaskRepairInput struct {
	AccountID             int64
	Model                 string // billing_tasks.model 的原始拼写，区分大小写
	Day                   string
	Action                string
	ExpectedCursorVersion int64
}

// RepairBillingTaskCursor 原子地重置一个账单任务的游标并返回修复后的游标事实。
//
//   - restart_round：page=1,total=-1，清空 head/tail/lookback/no_progress_reads/
//     checkpoint_hit/checkpoint_missing_reads，last_error 清空，approximate=1，
//     next_at=now；保留 checkpoint_time/checkpoint_id、scan_count、last_at、page_size、
//     active_until、account_epoch。
//   - clear_checkpoint：在 restart_round 基础上清空 checkpoint_time/checkpoint_id，
//     让任务下一轮从页 1 重新建立检查点基线；历史上游记录不再可用时仍保留
//     approximate=1 作为“结果可能不完整”的如实标注。
//
// cursor_version 自增，令任何持有旧游标的迟到提交 CAS 失败。任务不存在返回
// ErrBillingTaskNotFound；版本不匹配返回 ErrBillingCursorConflict。
func (s *Store) RepairBillingTaskCursor(ctx context.Context, in BillingTaskRepairInput,
	now time.Time) (domain.BillingTaskRepairResult, error) {

	out := domain.BillingTaskRepairResult{}
	clearCheckpoint := false
	switch in.Action {
	case domain.BillingRepairRestartRound:
	case domain.BillingRepairClearCheckpoint:
		clearCheckpoint = true
	default:
		return out, domain.Invalid(domain.CodeInvalidBillingRepair, "未知的游标修复动作")
	}
	if in.AccountID <= 0 || in.Model == "" || in.Day == "" || in.ExpectedCursorVersion <= 0 {
		return out, domain.Invalid(domain.CodeInvalidBillingRepair, "游标修复目标不完整")
	}
	// FR-BILL-046 / DEC-061：账号日模式下只允许修复 billing_day_tasks，并统一以 "*"
	// 作为「全部模型」的 API/展示标识；旧模型级任务在该模式下不再暴露给管理面。
	dayMode := BillingDayTasksEnabled()
	if dayMode && in.Model != domain.BillingAllModelsLabel {
		return out, ErrBillingTaskNotFound
	}
	if !dayMode && in.Model == domain.BillingAllModelsLabel {
		return out, ErrBillingTaskNotFound
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return out, wrap("begin billing task repair", err)
	}
	defer tx.Rollback()

	now = now.UTC()
	var res sql.Result
	table, where, args := "billing_tasks", "account_id=? AND model=? AND day=?", []any{in.AccountID, in.Model, in.Day}
	if dayMode {
		table, where, args = "billing_day_tasks", "account_id=? AND day=?", []any{in.AccountID, in.Day}
	}
	execArgs := make([]any, 0, len(args)+2)
	execArgs = append(execArgs, billingTime(now))
	execArgs = append(execArgs, args...)
	execArgs = append(execArgs, in.ExpectedCursorVersion)
	if clearCheckpoint {
		res, err = tx.ExecContext(ctx, fmt.Sprintf(`
			UPDATE %s SET
				page=1, total=-1, head_time='', head_id=0, tail_time='', tail_id=0, lookback=0,
				no_progress_reads=0, checkpoint_missing_reads=0, checkpoint_hit=0,
				checkpoint_time='', checkpoint_id=0,
				approximate=1, last_error='', next_at=?, cursor_version=cursor_version+1
			WHERE %s AND cursor_version=?`, table, where), execArgs...)
	} else {
		res, err = tx.ExecContext(ctx, fmt.Sprintf(`
			UPDATE %s SET
				page=1, total=-1, head_time='', head_id=0, tail_time='', tail_id=0, lookback=0,
				no_progress_reads=0, checkpoint_missing_reads=0, checkpoint_hit=0,
				approximate=1, last_error='', next_at=?, cursor_version=cursor_version+1
			WHERE %s AND cursor_version=?`, table, where), execArgs...)
	}
	if err != nil {
		return out, wrap("repair billing task cursor", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return out, wrap("billing task repair rows affected", err)
	}
	if affected != 1 {
		var exists int
		if qerr := tx.QueryRowContext(ctx, fmt.Sprintf(`SELECT COUNT(*) FROM %s WHERE %s`, table, where),
			args...).Scan(&exists); qerr != nil {
			return out, wrap("check billing task for repair", qerr)
		}
		if exists == 0 {
			return out, ErrBillingTaskNotFound
		}
		return out, ErrBillingCursorConflict
	}

	var scanCount int
	var checkpointID int64
	if err := tx.QueryRowContext(ctx, fmt.Sprintf(`
		SELECT scan_count, checkpoint_id FROM %s WHERE %s`, table, where),
		args...).Scan(&scanCount, &checkpointID); err != nil {
		return out, wrap("read repaired billing task", err)
	}
	if err := tx.Commit(); err != nil {
		return out, wrap("commit billing task repair", err)
	}

	out = domain.BillingTaskRepairResult{
		AccountID:             in.AccountID,
		Model:                 in.Model,
		Day:                   in.Day,
		Action:                in.Action,
		PreviousCursorVersion: in.ExpectedCursorVersion,
		CursorVersion:         in.ExpectedCursorVersion + 1,
		Page:                  1,
		Total:                 -1,
		ScanCount:             scanCount,
		CheckpointID:          checkpointID,
		Approximate:           true,
		NextAt:                now,
		RepairedAt:            now,
	}
	return out, nil
}

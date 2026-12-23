package billingapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/observability"
	"modelharbor/internal/persistence"
)

// FR-BILL-046 / FR-UI-036：管理员手动修复单个账单任务的游标。
//
// 仅接受严格 JSON；expectedCursorVersion 必填，用于乐观并发保护。端点不联网、
// 不扣读取预算，不触碰账单/待回写/门/设置；只重置目标任务的扫描游标。
type billingTaskRepairInput struct {
	AccountID             int64  `json:"accountId"`
	Model                 string `json:"model"`
	Day                   string `json:"day"`
	Action                string `json:"action"`
	ExpectedCursorVersion int64  `json:"expectedCursorVersion"`
}

func (h *handlers) handleBillingTaskRepair(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	var in billingTaskRepairInput
	if err := httpx.Decode(w, r, &in, 64<<10); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体必须是包含 accountId、model、day、action、expectedCursorVersion 的 JSON 对象")
		return
	}
	if in.AccountID <= 0 || in.ExpectedCursorVersion <= 0 || in.Model == "" || len(in.Model) > 200 ||
		strings.ContainsAny(in.Model, "\r\n\x00") || !validBillingRepairDay(in.Day) {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidBillingRepair, "游标修复参数非法：需要正整数 accountId、原始拼写 model、YYYY-MM-DD day 与正整数 expectedCursorVersion")
		return
	}
	if in.Action != domain.BillingRepairRestartRound && in.Action != domain.BillingRepairClearCheckpoint {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidBillingRepair, "action 只允许 restart_round 或 clear_checkpoint")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	result, err := h.store.RepairBillingTaskCursor(ctx, persistence.BillingTaskRepairInput{
		AccountID:             in.AccountID,
		Model:                 in.Model,
		Day:                   in.Day,
		Action:                in.Action,
		ExpectedCursorVersion: in.ExpectedCursorVersion,
	}, h.clock.Now())
	if err != nil {
		var invalid *domain.ValidationError
		switch {
		case errors.As(err, &invalid):
			httpx.WriteError(w, http.StatusBadRequest, invalid.Code, invalid.Message)
		case errors.Is(err, persistence.ErrBillingTaskNotFound):
			httpx.WriteError(w, http.StatusNotFound, domain.CodeBillingTaskNotFound, "账单任务不存在")
		case errors.Is(err, persistence.ErrBillingCursorConflict):
			httpx.WriteError(w, http.StatusConflict, domain.CodeBillingCursorConflict, "游标已被其它操作更新，请刷新快照后重试")
		default:
			if h.logger != nil {
				h.logger.Error("management.billing_task_repair_failed",
					"request_id", httpx.RequestID(r),
					"accountId", in.AccountID,
					"day", in.Day,
					"action", in.Action,
					"error_class", observability.ErrorClass(err),
				)
			}
			httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "保存账单游标修复失败")
		}
		return
	}
	if h.logger != nil {
		h.logger.Info("management.billing_task_repaired",
			"request_id", httpx.RequestID(r),
			"accountId", result.AccountID,
			"model", result.Model,
			"day", result.Day,
			"action", result.Action,
			"previousCursorVersion", result.PreviousCursorVersion,
			"cursorVersion", result.CursorVersion,
			"scanCount", result.ScanCount,
			"checkpointId", result.CheckpointID,
		)
	}
	h.writeJSON(w, result)
}

func validBillingRepairDay(raw string) bool {
	if len(raw) != len("2006-01-02") {
		return false
	}
	day, err := time.Parse("2006-01-02", raw)
	return err == nil && day.Format("2006-01-02") == raw
}

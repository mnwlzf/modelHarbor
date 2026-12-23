package billingapi

import (
	"context"
	"net/http"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/profit"
)

// FR-BILL-045: 下游目录只读；未配置连接时不访问网络，直接返回明确冲突。
func (h *handlers) handleProfitDirectory(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	settings, cipher, err := h.store.ProfitSettings(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	if !settings.Configured {
		httpx.WriteError(w, http.StatusConflict, domain.CodeInvalidFilter, "请先配置下游数据库连接")
		return
	}
	dsn, err := h.store.OpenProfitDSN(cipher)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	directory, err := profit.LoadDirectory(r.Context(), dsn, h.clock.Location)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	h.writeJSON(w, directory)
}

// FR-BILL-045: 承接账号映射选择器的按需精确查询（最近列表之外的账号）。
func (h *handlers) handleProfitAccount(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	id := r.PathValue("id")
	if id == "" || len(id) > 19 || id[0] == '0' {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "下游账号 ID 无效")
		return
	}
	for _, c := range id {
		if c < '0' || c > '9' {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "下游账号 ID 无效")
			return
		}
	}
	settings, cipher, err := h.store.ProfitSettings(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	if !settings.Configured {
		httpx.WriteError(w, http.StatusConflict, domain.CodeInvalidFilter, "请先配置下游数据库连接")
		return
	}
	dsn, err := h.store.OpenProfitDSN(cipher)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	account, err := profit.LoadAccount(r.Context(), dsn, id)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	h.writeJSON(w, account)
}

// FR-BILL-044/045/048: Margin Lens 报表。已封存的历史业务日只读本地每日存档，
// 未封存业务日（含今日）实时计算；窗口可混合两者，archive 元数据说明每一天的
// 取数来源。GET 不写存档、不查询已封存日期的下游收入。
func (h *handlers) handleProfitMargin(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	service := profit.NewMarginService(h.store, h.clock.Now, h.clock.Location)
	report, err := service.MarginReport(ctx, r.URL.Query().Get("start"), r.URL.Query().Get("end"))
	if err != nil {
		h.writeReportError(w, r, "management.profit_failed", err)
		return
	}
	h.writeJSON(w, report)
}

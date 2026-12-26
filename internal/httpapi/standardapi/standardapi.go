// Package standardapi 暴露标准价同步状态、手动触发与管理面折算结果。
// 所有 GET 只读本地库，不访问 models.dev；只有 POST /pricing/standards/sync 会主动拉取公开目录。
package standardapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/downstreamcheck"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/modelsdev"
	"modelharbor/internal/observability"
	"modelharbor/internal/persistence"
)

type Deps struct {
	Store  *persistence.Store
	Clock  *bizclock.Clock
	Logger *slog.Logger
	Worker *modelsdev.Worker
	// Catalog 提供路由/渠道/上游 Key 的静态事实（启停、凭证、有效倍率），供下游 Key
	// 倒挂映射使用（FR-BILL-043）；只读快照，不触发联网。
	Catalog *catalog.Catalog
}

type handlers struct {
	deps Deps
}

func Mount(mux *http.ServeMux, d Deps) {
	h := &handlers{deps: d}
	mux.HandleFunc("GET /api/v1/admin/pricing/standards", h.handleStatus)
	mux.HandleFunc("POST /api/v1/admin/pricing/standards/sync", h.handleSync)
	mux.HandleFunc("GET /api/v1/admin/pricing/standard-check", h.handleCheck)
	// FR-BILL-043：下游 Key 映射、默认标准计费与倒挂判定（窗口全量，只读）。
	mux.HandleFunc("GET /api/v1/admin/pricing/downstream-check", h.handleDownstreamCheck)
	// FR-BILL-050：倒挂保护事件独立归档（只读归档两表，不依赖任何当前业务数据）。
	mux.HandleFunc("GET /api/v1/admin/pricing/inversion-archive", h.handleInversionArchiveList)
	mux.HandleFunc("GET /api/v1/admin/pricing/inversion-archive/{id}", h.handleInversionArchiveDetail)
}

func (h *handlers) ready(w http.ResponseWriter) bool {
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
		return false
	}
	return true
}

// handleStatus 返回最近同步状态与已落库的官方标准价；不返回 models.dev 原始响应。
func (h *handlers) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	state, err := h.deps.Store.GetModelsDevSyncState(r.Context())
	if err != nil {
		h.fail(w, r, "management.pricing_standards_state_failed", err)
		return
	}
	items, err := h.deps.Store.ListModelStandardPrices(r.Context())
	if err != nil {
		h.fail(w, r, "management.pricing_standards_list_failed", err)
		return
	}
	httpx.NoStore(w)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"state": state, "items": items})
}

// handleSync 手动触发一次与定时任务相同的同步；成功返回最新状态。
func (h *handlers) handleSync(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	if h.deps.Worker == nil {
		httpx.WriteError(w, http.StatusServiceUnavailable, "modelsdev_sync_unavailable", "标准价同步器未配置")
		return
	}
	if err := h.deps.Worker.RunOnce(r.Context()); err != nil {
		var syncErr *modelsdev.Error
		if errors.As(err, &syncErr) && syncErr.Code == "sync_in_progress" {
			httpx.WriteError(w, http.StatusConflict, "modelsdev_sync_in_progress", "标准价同步正在进行中，请稍后重试")
			return
		}
		code := "sync_failed"
		if errors.As(err, &syncErr) && syncErr.Code != "" {
			code = syncErr.Code
		}
		httpx.WriteError(w, http.StatusBadGateway, "modelsdev_sync_failed", "同步 models.dev 标准价失败："+code)
		return
	}
	state, err := h.deps.Store.GetModelsDevSyncState(r.Context())
	if err != nil {
		h.fail(w, r, "management.pricing_standards_state_failed", err)
		return
	}
	httpx.NoStore(w)
	httpx.WriteJSON(w, http.StatusOK, state)
}

// handleCheck 按报表同口径统计已对账行，再逐上游、逐价类折算等效分组倍率并识别倒挂。
func (h *handlers) handleCheck(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	clock := h.deps.Clock
	if clock == nil {
		clock = bizclock.New(nil)
	}
	filter, err := parseFilter(r)
	if err != nil {
		var invalid *domain.ValidationError
		if errors.As(err, &invalid) {
			httpx.WriteError(w, http.StatusBadRequest, invalid.Code, invalid.Message)
		} else {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "查询参数非法")
		}
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	report, err := h.deps.Store.PricingReport(ctx, filter, clock.Now(), clock.Location)
	if err != nil {
		switch {
		case errors.Is(err, persistence.ErrReportInvalidRange):
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidRange, "日期范围无效：请选择业务今日前 30 天内的日期，跨度不超过 31 天且不晚于今日")
		case errors.Is(err, persistence.ErrReportInvalidFilter):
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "筛选条件无效")
		default:
			h.fail(w, r, "management.pricing_standard_check_failed", err)
		}
		return
	}
	state, err := h.deps.Store.GetModelsDevSyncState(ctx)
	if err != nil {
		h.fail(w, r, "management.pricing_standards_state_failed", err)
		return
	}
	result, err := modelsdev.CheckStandardPrices(ctx, report, h.deps.Store, state, clock.Now())
	if err != nil {
		h.fail(w, r, "management.pricing_standard_check_failed", err)
		return
	}
	httpx.NoStore(w)
	httpx.WriteJSON(w, http.StatusOK, result)
}

// handleDownstreamCheck 返回窗口全量的下游 Key 映射、默认标准计费与倒挂判定（FR-BILL-043）。
// 只读本地库与目录快照：不联网、不写账本、不写标准价；只接受 start/end 窗口参数，
// 站点/账号/上游 Key/模型/下游 Key 筛选一律忽略（映射是窗口全量视图）。
func (h *handlers) handleDownstreamCheck(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	if h.deps.Catalog == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "目录快照未初始化")
		return
	}
	clock := h.deps.Clock
	if clock == nil {
		clock = bizclock.New(nil)
	}
	q := r.URL.Query()
	// 只读取 start/end；与报表同口径：空默认业务今日，非法窗口由 PricingReport 返回 400 invalid_range。
	filter := persistence.ReportFilter{Start: strings.TrimSpace(q.Get("start")), End: strings.TrimSpace(q.Get("end"))}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	now := clock.Now()
	report, err := h.deps.Store.PricingReport(ctx, filter, now, clock.Location)
	if err != nil {
		if errors.Is(err, persistence.ErrReportInvalidRange) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidRange, "日期范围无效：请选择业务今日前 30 天内的日期，跨度不超过 31 天且不晚于今日")
			return
		}
		h.failMsg(w, r, "management.pricing_downstream_check_failed", "读取下游 Key 倒挂数据失败", err)
		return
	}
	// 标准价锚点复用标准价核查的同一份报表与只读解析，保证 /standard-check 与
	// /downstream-check 的 rows/classes 完全同源。
	state, err := h.deps.Store.GetModelsDevSyncState(ctx)
	if err != nil {
		h.fail(w, r, "management.pricing_standards_state_failed", err)
		return
	}
	bench, err := modelsdev.CheckStandardPrices(ctx, report, h.deps.Store, state, now)
	if err != nil {
		h.failMsg(w, r, "management.pricing_downstream_check_failed", "读取下游 Key 倒挂数据失败", err)
		return
	}
	facts, err := h.deps.Catalog.Snapshot(ctx)
	if err != nil {
		h.failMsg(w, r, "management.pricing_downstream_check_failed", "读取下游 Key 倒挂数据失败", err)
		return
	}
	keys, err := h.deps.Store.ListKeys(ctx)
	if err != nil {
		h.failMsg(w, r, "management.pricing_downstream_check_failed", "读取下游 Key 倒挂数据失败", err)
		return
	}
	result, err := downstreamcheck.Build(downstreamcheck.Input{
		Facts: facts, Keys: keys, Report: report, Benchmark: bench, Now: now, Location: clock.Location,
	})
	if err != nil {
		h.failMsg(w, r, "management.pricing_downstream_check_failed", "读取下游 Key 倒挂数据失败", err)
		return
	}
	httpx.NoStore(w)
	httpx.WriteJSON(w, http.StatusOK, result)
}

func parseFilter(r *http.Request) (persistence.ReportFilter, error) {
	var f persistence.ReportFilter
	q := r.URL.Query()
	f.Start, f.End, f.Model = strings.TrimSpace(q.Get("start")), strings.TrimSpace(q.Get("end")), strings.TrimSpace(q.Get("model"))
	for _, item := range []struct {
		name   string
		target *int64
	}{
		{"siteId", &f.SiteID}, {"accountId", &f.AccountID}, {"tokenId", &f.TokenID}, {"keyId", &f.KeyID},
	} {
		raw := strings.TrimSpace(q.Get(item.name))
		if raw == "" {
			continue
		}
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			return f, domain.Invalid(domain.CodeInvalidFilter, "%s 必须是正整数", item.name)
		}
		*item.target = id
	}
	if len(f.Model) > 200 {
		return f, domain.Invalid(domain.CodeInvalidFilter, "model 过长")
	}
	return f, nil
}

func (h *handlers) fail(w http.ResponseWriter, r *http.Request, event string, err error) {
	h.failMsg(w, r, event, "读取标准价数据失败", err)
}

func (h *handlers) failMsg(w http.ResponseWriter, r *http.Request, event, message string, err error) {
	if h.deps.Logger != nil {
		h.deps.Logger.Error(event, "request_id", httpx.RequestID(r), "error_class", observability.ErrorClass(err))
	}
	httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, message)
}

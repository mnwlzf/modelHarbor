package routeapi

import (
	"net/http"
	"time"

	"modelharbor/internal/domain"
)

// model_pool_routing.go 提供「模型池与路由」单页（路由塔台 + 池谱）一次加载的只读本地快照端点。
//
// 端点契约：GET /api/v1/admin/model-pool-routing/snapshot
//   - 只读本地 SQLite：不联网、不写库、不触发探测/同步/目录版本；
//   - 响应字段形状对齐 mockups/model-pool-routing-redesign/data.json；
//   - 所有派生统计与脱敏在 internal/persistence/model_pool_routing*.go 完成，本包不写裸 SQL；
//   - 未知数值为 null（不补 0），真实 0 保留 0；错误只返回稳定错误码与安全文案。

// handleModelPoolRoutingSnapshot 返回路由塔台 / 池谱共用的只读快照。
// 可选查询参数 window=7d|30d|all（缺省 7d）只过滤流量统计窗口；非法值返回 400 invalid_filter。
func (d Deps) handleModelPoolRoutingSnapshot(w http.ResponseWriter, r *http.Request) {
	if d.Store == nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取模型池与路由快照失败")
		return
	}
	window, ok := domain.ParseRoutingWindow(r.URL.Query().Get("window"))
	if !ok {
		writeError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "window 仅支持 7d、30d、all")
		return
	}
	snapshot, err := d.Store.LoadModelPoolRoutingSnapshotWindow(r.Context(), d.now(), d.businessLocation(), window)
	if err != nil {
		// 内部日志只记错误链；响应不含 SQL/上游原文，只给稳定码与通用文案。
		d.logger().Error("load model pool routing snapshot failed", "error", err.Error())
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取模型池与路由快照失败")
		return
	}
	writeOK(w, snapshot)
}

// businessLocation 返回业务时区（小时桶、本地时间文本、meta.timezone 的口径）。
// 未注入时钟时按 UTC 兜底，与 Deps.now() 的兜底保持一致。
func (d Deps) businessLocation() *time.Location {
	if d.Clock != nil && d.Clock.Location != nil {
		return d.Clock.Location
	}
	return time.UTC
}

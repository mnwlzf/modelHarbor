package httpapi

import (
	"net/http"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/observability"
)

// 请求日志自动保留（FR-UI-028 / FR-UI-037 / NFR-REL-009）：
//   - GET  /api/v1/admin/settings/retention  返回生效的请求日志保留天数
//   - PUT  /api/v1/admin/settings/retention  仅接受 requestLogRetentionDays（1–3650）
//
// 设置持久化在 gateway_settings；未保存过时使用配置默认值（默认 30 天，可用
// MODELHARBOR_REQUEST_LOG_RETENTION_DAYS 覆盖）。保存后下一个清理周期生效，无需重启。

const codeInvalidLogRetention = "invalid_log_retention"

type retentionSettingsInput struct {
	RequestLogRetentionDays *int `json:"requestLogRetentionDays"`
}

func (c *Core) handleGetRetentionSettings(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
		return
	}
	days, err := c.Store.GetRequestLogRetentionDays(r.Context(), c.Config.RequestLogRetentionDays)
	if err != nil {
		if c.Logger != nil {
			c.Logger.Error("management.retention_settings_read_failed", "error_class", observability.ErrorClass(err))
		}
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取日志保留设置失败")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, domain.RequestLogRetentionSettings{RequestLogRetentionDays: days})
}

func (c *Core) handlePutRetentionSettings(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
		return
	}
	var in retentionSettingsInput
	if err := httpx.Decode(w, r, &in, 64<<10); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体非法："+err.Error())
		return
	}
	if in.RequestLogRetentionDays == nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "没有可更新的字段")
		return
	}
	days := *in.RequestLogRetentionDays
	if days < domain.RequestLogRetentionDaysMin || days > domain.RequestLogRetentionDaysMax {
		httpx.WriteError(w, http.StatusBadRequest, codeInvalidLogRetention,
			"requestLogRetentionDays 必须在 1–3650 天之间")
		return
	}
	if err := c.Store.SetRequestLogRetentionDays(r.Context(), days); err != nil {
		if c.Logger != nil {
			c.Logger.Error("management.retention_settings_write_failed", "error_class", observability.ErrorClass(err))
		}
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "保存日志保留设置失败")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, domain.RequestLogRetentionSettings{RequestLogRetentionDays: days})
}

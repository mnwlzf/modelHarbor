package qqbot

import (
	"errors"
	"io"
	"log/slog"
	"net/http"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
)

// NewCallbackHandler 返回独立回调监听的 handler；只挂 QQ 回调路径，不挂管理 API 或网关。
func NewCallbackHandler(service *Service, logger *slog.Logger) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+CallbackPath, func(w http.ResponseWriter, r *http.Request) {
		if service == nil {
			httpx.WriteError(w, http.StatusServiceUnavailable, domain.CodeQQBotNotConfigured, "QQ 机器人服务未初始化")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxCallbackBodyBytes))
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				httpx.WriteError(w, http.StatusRequestEntityTooLarge, domain.CodeInvalidJSON, "回调请求体过大")
				return
			}
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "读取回调请求失败")
			return
		}
		status, payload, err := service.HandleCallback(r.Context(), r.Header, body)
		if err != nil {
			var svcErr *Error
			if errors.As(err, &svcErr) {
				httpx.WriteError(w, svcErr.Status, svcErr.Code, svcErr.Message)
				return
			}
			if logger != nil {
				logger.Warn("qqbot.callback_failed", "error_class", "internal")
			}
			httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "处理 QQ 回调失败")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		httpx.WriteJSON(w, status, payload)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, http.StatusNotFound, domain.CodeNotFound, "接口不存在")
	})
	return mux
}

// Package lotteryapi exposes admin configuration and audit views for daily consumption draws.
// FR-LOTTERY-001~008 / DEC-060.
package lotteryapi

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/lottery"
)

const (
	prefix              = "/api/v1/admin"
	maxRequestBodyBytes = 1 << 20
)

type Deps struct {
	Service *lottery.Service
	Logger  *slog.Logger
}

func Mount(mux *http.ServeMux, deps Deps) {
	h := &handler{deps: deps}
	base := prefix + "/lottery"
	mux.HandleFunc("GET "+base+"/settings", h.getSettings)
	mux.HandleFunc("PUT "+base+"/settings", h.putSettings)
	mux.HandleFunc("POST "+base+"/smtp/test", h.testSMTP)
	mux.HandleFunc("GET "+base+"/draws", h.listDraws)
	mux.HandleFunc("GET "+base+"/bindings", h.listBindings)
	mux.HandleFunc("GET "+base+"/commands", h.listCommands)
}

type handler struct{ deps Deps }

func (h *handler) readJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := httpx.Decode(w, r, dst, maxRequestBodyBytes); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体非法")
		return false
	}
	return true
}

func (h *handler) error(w http.ResponseWriter, err error) {
	var validation *domain.ValidationError
	if errors.As(err, &validation) {
		status := http.StatusBadRequest
		if validation.Code == domain.CodeLotteryNotConfigured {
			status = http.StatusConflict
		}
		httpx.WriteError(w, status, validation.Code, validation.Message)
		return
	}
	if h.deps.Logger != nil {
		h.deps.Logger.Error("lottery.request_failed", "error_class", "storage")
	}
	httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "抽奖配置或记录操作失败")
}

func (h *handler) getSettings(w http.ResponseWriter, r *http.Request) {
	httpx.NoStore(w)
	out, err := h.deps.Service.Settings(r.Context())
	if err != nil {
		h.error(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *handler) putSettings(w http.ResponseWriter, r *http.Request) {
	httpx.NoStore(w)
	var in domain.LotterySettingsInput
	if !h.readJSON(w, r, &in) {
		return
	}
	out, err := h.deps.Service.SaveSettings(r.Context(), in)
	if err != nil {
		h.error(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *handler) testSMTP(w http.ResponseWriter, r *http.Request) {
	httpx.NoStore(w)
	if err := h.deps.Service.TestSMTP(r.Context()); err != nil {
		h.error(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *handler) limit(r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return domain.LotteryDrawsDefaultLimit, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > domain.LotteryDrawsMaxLimit {
		return 0, false
	}
	return n, true
}

func (h *handler) listDraws(w http.ResponseWriter, r *http.Request) {
	httpx.NoStore(w)
	limit, ok := h.limit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 须为 1–200")
		return
	}
	rows, err := h.deps.Service.ListDraws(r.Context(), limit)
	if err != nil {
		h.error(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"draws": rows, "total": len(rows)})
}

func (h *handler) listBindings(w http.ResponseWriter, r *http.Request) {
	httpx.NoStore(w)
	limit, ok := h.limit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 须为 1–200")
		return
	}
	rows, err := h.deps.Service.ListBindings(r.Context(), limit)
	if err != nil {
		h.error(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"bindings": rows, "total": len(rows)})
}

func (h *handler) listCommands(w http.ResponseWriter, r *http.Request) {
	httpx.NoStore(w)
	limit, ok := h.limit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 须为 1–200")
		return
	}
	rows, err := h.deps.Service.ListCommands(r.Context(), limit)
	if err != nil {
		h.error(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"commands": rows, "total": len(rows)})
}

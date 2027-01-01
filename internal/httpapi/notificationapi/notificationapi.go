// Package notificationapi exposes the generic notification administration surface (FR-NTF-005 / DEC-056).
// All routes are under the existing admin bearer auth and never call model upstreams.
package notificationapi

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/notifications"
)

const (
	prefix              = "/api/v1/admin"
	maxRequestBodyBytes = 1 << 20
)

type Deps struct {
	Service *notifications.Service
	Logger  *slog.Logger
}

func Mount(mux *http.ServeMux, deps Deps) {
	h := &handler{deps: deps}
	if h.deps.Logger == nil {
		h.deps.Logger = slog.Default()
	}
	base := prefix + "/notifications"
	mux.HandleFunc("GET "+base+"/overview", h.overview)
	mux.HandleFunc("GET "+base+"/recipients", h.listRecipients)
	mux.HandleFunc("POST "+base+"/recipients", h.createRecipient)
	mux.HandleFunc("PATCH "+base+"/recipients/{id}", h.patchRecipient)
	mux.HandleFunc("POST "+base+"/recipients/{id}/test", h.testRecipient)
	mux.HandleFunc("GET "+base+"/rules", h.listRules)
	mux.HandleFunc("POST "+base+"/rules", h.createRule)
	mux.HandleFunc("PUT "+base+"/rules/{id}", h.updateRule)
	mux.HandleFunc("POST "+base+"/rules/preview", h.previewRule)
	mux.HandleFunc("GET "+base+"/issues", h.listIssues)
	mux.HandleFunc("GET "+base+"/notifications", h.listNotifications)
	mux.HandleFunc("POST "+base+"/notifications/{id}/retry", h.retryNotification)
	mux.HandleFunc("GET "+base+"/facts", h.listFacts)
}

type handler struct{ deps Deps }

func (h *handler) noStore(w http.ResponseWriter) { httpx.NoStore(w) }

func (h *handler) readJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := httpx.Decode(w, r, dst, maxRequestBodyBytes); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体非法")
		return false
	}
	return true
}

func (h *handler) pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := httpx.PathID(r, "id")
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidID, "路径 ID 非法")
		return 0, false
	}
	return id, true
}

func (h *handler) serviceError(w http.ResponseWriter, err error) {
	var svcErr *notifications.Error
	if errors.As(err, &svcErr) {
		httpx.WriteError(w, svcErr.Status, svcErr.Code, svcErr.Message)
		return
	}
	h.deps.Logger.Error("notifications.service_failed", "error_class", "internal")
	httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "通知操作失败")
}

func (h *handler) limit(r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return domain.NotificationDefaultLimit, true
	}
	n, err := strconv.Atoi(raw)
	return n, err == nil
}

func (h *handler) overview(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	out, err := h.deps.Service.Overview(r.Context())
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *handler) listRecipients(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	out, err := h.deps.Service.ListRecipients(r.Context())
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"recipients": out, "total": len(out)})
}

func (h *handler) createRecipient(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	var in struct {
		Name       string `json:"name"`
		Notes      string `json:"notes"`
		Enabled    *bool  `json:"enabled"`
		QQTargetID *int64 `json:"qqTargetId"`
	}
	if !h.readJSON(w, r, &in) {
		return
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	out, err := h.deps.Service.CreateRecipient(r.Context(), in.Name, in.Notes, enabled, in.QQTargetID)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"recipient": out})
}

func (h *handler) patchRecipient(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	var in domain.NotificationRecipientPatch
	if !h.readJSON(w, r, &in) {
		return
	}
	out, err := h.deps.Service.UpdateRecipient(r.Context(), id, in)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"recipient": out})
}

func (h *handler) testRecipient(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	out, err := h.deps.Service.TestRecipient(r.Context(), id)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *handler) listRules(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	out, err := h.deps.Service.ListRules(r.Context())
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"rules": out, "total": len(out)})
}

func (h *handler) createRule(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	var in domain.NotificationRuleInput
	if !h.readJSON(w, r, &in) {
		return
	}
	out, err := h.deps.Service.CreateRule(r.Context(), in)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"rule": out})
}

func (h *handler) updateRule(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	var in domain.NotificationRuleInput
	if !h.readJSON(w, r, &in) {
		return
	}
	out, err := h.deps.Service.UpdateRule(r.Context(), id, in)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"rule": out})
}

func (h *handler) previewRule(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	var in domain.NotificationRuleInput
	if !h.readJSON(w, r, &in) {
		return
	}
	out, err := h.deps.Service.PreviewRule(r.Context(), in)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *handler) listIssues(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	limit, ok := h.limit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 非法")
		return
	}
	out, total, err := h.deps.Service.ListIssues(r.Context(), limit)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"issues": out, "total": total})
}

func (h *handler) listNotifications(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	limit, ok := h.limit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 非法")
		return
	}
	out, total, err := h.deps.Service.ListDeliveries(r.Context(), limit)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"notifications": out, "total": total})
}

func (h *handler) retryNotification(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	out, err := h.deps.Service.RetryDelivery(r.Context(), id)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"notification": out})
}

func (h *handler) listFacts(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	limit, ok := h.limit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 非法")
		return
	}
	out, total, err := h.deps.Service.ListFacts(r.Context(), limit)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"facts": out, "total": total})
}

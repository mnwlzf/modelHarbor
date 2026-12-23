// Package keymappingapi 提供 Key 级模型映射的管理面端点（FR-POOL-040 / DEC-042）。
//
// GET    /api/v1/admin/key-model-mappings/keys      分发 Key 分页卡片（真实流量/映射计数）
// GET    /api/v1/admin/key-model-mappings           某 Key 的模型行分页（真实请求名 ∪ 显式映射）
// GET    /api/v1/admin/key-model-mappings/targets   真实路由目标分页 + 该 Key 的静态预检
// POST   /api/v1/admin/key-model-mappings           新增/启用一条 Key 级映射
// PUT    /api/v1/admin/key-model-mappings/{id}      修改某条映射
// DELETE /api/v1/admin/key-model-mappings/{id}      删除后仅该 Key 对该请求名恢复直通
//
// 旧全局 /model-mappings 端点已退役。本包不修改路由目录、不写历史日志或账本。
package keymappingapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/persistence"
)

const maxQueryRunes = 200

type Deps struct {
	Store  *persistence.Store
	Clock  *bizclock.Clock
	Logger *slog.Logger
}

type handlers struct {
	store  *persistence.Store
	clock  *bizclock.Clock
	logger *slog.Logger
}

func Mount(mux *http.ServeMux, d Deps) {
	h := &handlers{store: d.Store, clock: d.Clock, logger: d.Logger}
	mux.HandleFunc("GET /api/v1/admin/key-model-mappings/keys", h.listKeys)
	// 注意：literal /keys 与 /targets 比 {id} 更具体；ID 端点不接受关键字。
	mux.HandleFunc("GET /api/v1/admin/key-model-mappings", h.listRows)
	mux.HandleFunc("GET /api/v1/admin/key-model-mappings/targets", h.listTargets)
	mux.HandleFunc("POST /api/v1/admin/key-model-mappings", h.create)
	mux.HandleFunc("PUT /api/v1/admin/key-model-mappings/{id}", h.update)
	mux.HandleFunc("DELETE /api/v1/admin/key-model-mappings/{id}", h.remove)
}

func (h *handlers) now() time.Time {
	if h.clock != nil {
		return h.clock.Now()
	}
	return time.Now().UTC()
}

func write(w http.ResponseWriter, status int, value any) {
	httpx.NoStore(w)
	httpx.WriteJSON(w, status, value)
}

func (h *handlers) log(op string, err error) {
	if h.logger != nil {
		h.logger.Error("keymappingapi."+op, "error", err.Error())
	}
}

func (h *handlers) fail(w http.ResponseWriter, op string, err error, notFoundCode string) {
	var invalid *domain.ValidationError
	switch {
	case errors.As(err, &invalid):
		status := http.StatusBadRequest
		switch invalid.Code {
		case domain.CodeKeyModelMappingNotFound, domain.CodeKeyNotFound:
			status = http.StatusNotFound
		case domain.CodeDuplicateKeyModelMapping:
			status = http.StatusConflict
		}
		writeError(w, status, invalid.Code, invalid.Message)
	case errors.Is(err, persistence.ErrNotFound):
		writeError(w, http.StatusNotFound, notFoundCode, "记录不存在")
	case errors.Is(err, persistence.ErrDuplicate):
		writeError(w, http.StatusConflict, domain.CodeDuplicateKeyModelMapping, "本 Key 已存在同名映射")
	default:
		h.log(op, err)
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "存储操作失败，请稍后重试")
	}
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	httpx.WriteError(w, status, code, message)
}

func badPagination(message string) error {
	return domain.Invalid(domain.CodeInvalidPagination, "%s", message)
}

func queryText(r *http.Request) (string, error) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(q) > maxQueryRunes {
		return "", domain.Invalid(domain.CodeInvalidFilter, "搜索词过长（最多 %d 个字符）", maxQueryRunes)
	}
	return q, nil
}

func queryPage(r *http.Request, name string, def int) (int, error) {
	raw := strings.TrimSpace(r.URL.Query().Get(name))
	if raw == "" {
		return def, nil
	}
	n, err := httpx.QueryInt(r, name, def)
	if err != nil || n < 1 {
		return 0, badPagination(name + " 必须是正整数")
	}
	return n, nil
}

func queryKeyID(r *http.Request) (int64, error) {
	raw := strings.TrimSpace(r.URL.Query().Get("keyId"))
	if raw == "" {
		return 0, domain.Invalid(domain.CodeInvalidID, "keyId 不能为空")
	}
	n, err := httpx.QueryInt(r, "keyId", 0)
	if err != nil || n <= 0 {
		return 0, domain.Invalid(domain.CodeInvalidID, "keyId 必须是正整数")
	}
	return int64(n), nil
}

type pageMeta struct {
	Total      int `json:"total"`
	Page       int `json:"page"`
	PageSize   int `json:"pageSize"`
	TotalPages int `json:"totalPages"`
}

type keyPageResponse struct {
	Items []domain.KeyScopeKey `json:"items"`
	pageMeta
}

func (h *handlers) listKeys(w http.ResponseWriter, r *http.Request) {
	q, err := queryText(r)
	if err != nil {
		h.fail(w, "list_keys", err, domain.CodeKeyNotFound)
		return
	}
	page, err := queryPage(r, "page", 1)
	if err != nil {
		h.fail(w, "list_keys", err, domain.CodeKeyNotFound)
		return
	}
	pageSize, err := queryPage(r, "pageSize", 6)
	if err != nil || pageSize > 50 {
		h.fail(w, "list_keys", badPagination("pageSize 必须在 1–50 之间"), domain.CodeKeyNotFound)
		return
	}
	items, total, actualPage, actualSize, totalPages, err := h.store.ListKeyModelMappingKeys(r.Context(), q, page, pageSize)
	if err != nil {
		h.fail(w, "list_keys", err, domain.CodeKeyNotFound)
		return
	}
	write(w, http.StatusOK, keyPageResponse{Items: items, pageMeta: pageMeta{Total: total, Page: actualPage, PageSize: actualSize, TotalPages: totalPages}})
}

type rowPageResponse struct {
	Key     domain.KeyScopeKey            `json:"key"`
	Items   []domain.KeyModelRow          `json:"items"`
	Summary domain.KeyModelMappingSummary `json:"summary"`
	pageMeta
}

func (h *handlers) listRows(w http.ResponseWriter, r *http.Request) {
	keyID, err := queryKeyID(r)
	if err != nil {
		h.fail(w, "list_rows", err, domain.CodeKeyNotFound)
		return
	}
	q, err := queryText(r)
	if err != nil {
		h.fail(w, "list_rows", err, domain.CodeKeyNotFound)
		return
	}
	page, err := queryPage(r, "page", 1)
	if err != nil {
		h.fail(w, "list_rows", err, domain.CodeKeyNotFound)
		return
	}
	pageSize, err := queryPage(r, "pageSize", 10)
	if err != nil || pageSize > 100 {
		h.fail(w, "list_rows", badPagination("pageSize 必须在 1–100 之间"), domain.CodeKeyNotFound)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	key, items, total, actualPage, actualSize, totalPages, summary, err := h.store.GetKeyModelMappingRows(ctx, keyID, q, page, pageSize, h.now())
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			writeError(w, http.StatusNotFound, domain.CodeKeyNotFound, "分发 Key 不存在")
			return
		}
		h.fail(w, "list_rows", err, domain.CodeKeyNotFound)
		return
	}
	write(w, http.StatusOK, rowPageResponse{Key: key, Items: items, Summary: summary, pageMeta: pageMeta{Total: total, Page: actualPage, PageSize: actualSize, TotalPages: totalPages}})
}

type targetPageResponse struct {
	Items []domain.KeyModelTargetOption `json:"items"`
	pageMeta
}

func (h *handlers) listTargets(w http.ResponseWriter, r *http.Request) {
	keyID, err := queryKeyID(r)
	if err != nil {
		h.fail(w, "list_targets", err, domain.CodeKeyNotFound)
		return
	}
	q, err := queryText(r)
	if err != nil {
		h.fail(w, "list_targets", err, domain.CodeKeyNotFound)
		return
	}
	page, err := queryPage(r, "page", 1)
	if err != nil {
		h.fail(w, "list_targets", err, domain.CodeKeyNotFound)
		return
	}
	pageSize, err := queryPage(r, "pageSize", 20)
	if err != nil || pageSize > 100 {
		h.fail(w, "list_targets", badPagination("pageSize 必须在 1–100 之间"), domain.CodeKeyNotFound)
		return
	}
	items, total, err := h.store.ListKeyModelTargetOptions(r.Context(), keyID, q, page, pageSize, h.now())
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			writeError(w, http.StatusNotFound, domain.CodeKeyNotFound, "分发 Key 不存在")
			return
		}
		h.fail(w, "list_targets", err, domain.CodeKeyNotFound)
		return
	}
	totalPages := (total + pageSize - 1) / pageSize
	if totalPages < 1 {
		totalPages = 1
	}
	if page > totalPages {
		page = totalPages
	}
	write(w, http.StatusOK, targetPageResponse{Items: items, pageMeta: pageMeta{Total: total, Page: page, PageSize: pageSize, TotalPages: totalPages}})
}

type createInput struct {
	KeyID       int64  `json:"keyId"`
	SourceModel string `json:"sourceModel"`
	TargetModel string `json:"targetModel"`
}

type updateInput struct {
	SourceModel string `json:"sourceModel"`
	TargetModel string `json:"targetModel"`
}

func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := httpx.Decode(w, r, dst, 1<<20); err != nil {
		writeError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体非法："+err.Error())
		return false
	}
	return true
}

func (h *handlers) create(w http.ResponseWriter, r *http.Request) {
	var in createInput
	if !decode(w, r, &in) {
		return
	}
	if in.KeyID <= 0 {
		writeError(w, http.StatusBadRequest, domain.CodeInvalidKeyModelMapping, "keyId 必须是正整数")
		return
	}
	m, err := h.store.CreateKeyModelMapping(r.Context(), in.KeyID, in.SourceModel, in.TargetModel, h.now())
	if err != nil {
		h.fail(w, "create", err, domain.CodeKeyNotFound)
		return
	}
	write(w, http.StatusCreated, m)
}

func (h *handlers) update(w http.ResponseWriter, r *http.Request) {
	id, err := httpx.PathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, domain.CodeInvalidID, "路径参数非法")
		return
	}
	var in updateInput
	if !decode(w, r, &in) {
		return
	}
	m, err := h.store.UpdateKeyModelMapping(r.Context(), id, in.SourceModel, in.TargetModel, h.now())
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			writeError(w, http.StatusNotFound, domain.CodeKeyModelMappingNotFound, "模型映射不存在")
			return
		}
		h.fail(w, "update", err, domain.CodeKeyModelMappingNotFound)
		return
	}
	write(w, http.StatusOK, m)
}

func (h *handlers) remove(w http.ResponseWriter, r *http.Request) {
	id, err := httpx.PathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, domain.CodeInvalidID, "路径参数非法")
		return
	}
	if err := h.store.DeleteKeyModelMapping(r.Context(), id); err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			writeError(w, http.StatusNotFound, domain.CodeKeyModelMappingNotFound, "模型映射不存在")
			return
		}
		h.fail(w, "remove", err, domain.CodeKeyModelMappingNotFound)
		return
	}
	write(w, http.StatusOK, map[string]any{"deleted": true, "id": id})
}

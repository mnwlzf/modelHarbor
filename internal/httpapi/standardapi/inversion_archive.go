package standardapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/persistence"
)

const (
	inversionArchiveDefaultPageSize = 20
	inversionArchiveMaxPageSize     = 100
)

type inversionArchiveListResponse struct {
	GeneratedAt string                     `json:"generatedAt"`
	Page        int                        `json:"page"`
	PageSize    int                        `json:"pageSize"`
	Total       int                        `json:"total"`
	Items       []domain.InversionIncident `json:"items"`
}

func invalidFilter(w http.ResponseWriter, message string) {
	httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, message)
}

// handleInversionArchiveList 返回倒挂事件归档分页列表。数据只来自 inversion_incidents，
// 支持按来源/状态/下游 Key/上游 Key/模型/关键字/检测日期（业务时区）筛选；不读取现网
// Key、路由、价格、账单或日志表，因此历史记录不会随这些数据变化。
func (h *handlers) handleInversionArchiveList(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	clock := h.deps.Clock
	if clock == nil {
		clock = bizclock.New(nil)
	}
	q := r.URL.Query()
	f := domain.InversionIncidentFilter{Page: 1, PageSize: inversionArchiveDefaultPageSize}
	parsePos := func(name string, dest *int) bool {
		raw := strings.TrimSpace(q.Get(name))
		if raw == "" {
			return true
		}
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 {
			invalidFilter(w, "查询参数非法："+name)
			return false
		}
		*dest = n
		return true
	}
	parseID := func(name string, dest *int64) bool {
		raw := strings.TrimSpace(q.Get(name))
		if raw == "" {
			return true
		}
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n <= 0 {
			invalidFilter(w, "查询参数非法："+name)
			return false
		}
		*dest = n
		return true
	}
	if !parsePos("page", &f.Page) || !parsePos("pageSize", &f.PageSize) {
		return
	}
	if f.PageSize > inversionArchiveMaxPageSize {
		f.PageSize = inversionArchiveMaxPageSize
	}
	if !parseID("downstreamKeyId", &f.DownstreamKeyID) || !parseID("upstreamTokenId", &f.UpstreamTokenID) {
		return
	}
	f.Model = domain.NormalizeModelName(q.Get("model"))
	f.Query = strings.TrimSpace(q.Get("q"))
	f.Source = strings.TrimSpace(q.Get("source"))
	if f.Source != "" && f.Source != domain.InversionBlockSourceAuto && f.Source != domain.InversionBlockSourceManual {
		invalidFilter(w, "查询参数非法：source")
		return
	}
	f.State = strings.TrimSpace(q.Get("state"))
	if f.State != "" && f.State != domain.InversionIncidentStateBlocked && f.State != domain.InversionIncidentStateReleased {
		invalidFilter(w, "查询参数非法：state")
		return
	}
	rawFrom, rawTo := strings.TrimSpace(q.Get("from")), strings.TrimSpace(q.Get("to"))
	if rawFrom != "" || rawTo != "" {
		loc := clock.Location
		if loc == nil {
			loc = time.UTC
		}
		parseDay := func(raw string) (time.Time, bool) {
			if raw == "" {
				return time.Time{}, true
			}
			t, err := time.ParseInLocation("2006-01-02", raw, loc)
			if err != nil {
				return time.Time{}, false
			}
			return t, true
		}
		from, okFrom := parseDay(rawFrom)
		to, okTo := parseDay(rawTo)
		if !okFrom || !okTo {
			invalidFilter(w, "查询参数非法：from/to 需为 YYYY-MM-DD")
			return
		}
		if !from.IsZero() && !to.IsZero() && from.After(to) {
			invalidFilter(w, "查询参数非法：from 不能晚于 to")
			return
		}
		if !from.IsZero() {
			f.From = &from
		}
		if !to.IsZero() {
			toExclusive := to.AddDate(0, 0, 1)
			f.To = &toExclusive
		}
	}
	items, total, err := h.deps.Store.ListInversionIncidents(r.Context(), f)
	if err != nil {
		h.failMsg(w, r, "management.pricing_inversion_archive_failed", "读取倒挂归档失败", err)
		return
	}
	httpx.NoStore(w)
	httpx.WriteJSON(w, http.StatusOK, inversionArchiveListResponse{
		GeneratedAt: clock.Now().Format(time.RFC3339),
		Page:        f.Page, PageSize: f.PageSize, Total: total, Items: items,
	})
}

// handleInversionArchiveDetail 返回单条归档事件（含写入时冻结的快照与生命周期流水）。
func (h *handlers) handleInversionArchiveDetail(w http.ResponseWriter, r *http.Request) {
	if !h.ready(w) {
		return
	}
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		invalidFilter(w, "归档事件 ID 非法")
		return
	}
	incident, err := h.deps.Store.GetInversionIncident(r.Context(), id)
	if errors.Is(err, persistence.ErrNotFound) {
		httpx.WriteError(w, http.StatusNotFound, domain.CodeInversionIncidentNotFound, "倒挂归档事件不存在")
		return
	}
	if err != nil {
		h.failMsg(w, r, "management.pricing_inversion_archive_failed", "读取倒挂归档失败", err)
		return
	}
	httpx.NoStore(w)
	httpx.WriteJSON(w, http.StatusOK, incident)
}

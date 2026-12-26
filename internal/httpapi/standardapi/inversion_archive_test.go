package standardapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-050：归档列表/详情只读归档表，参数校验与不存在错误码稳定。
func TestInversionArchiveHTTPListDetailFiltersAndErrors(t *testing.T) {
	f := newDownstreamAPI(t)
	ctx := context.Background()
	now := f.clock.Now()
	keyID, tokenID := f.key.ID, f.tokens[0].ID
	model := "gpt-test"
	frozen := `{"schema":1,"trigger":"initial_detection","frozen":"http-snapshot"}`
	_, _, err := f.store.MutateKeyInversionBlocksArchived(ctx, keyID, now,
		func([]domain.InversionBlock, time.Time) []domain.InversionBlock {
			return []domain.InversionBlock{{
				TokenID: tokenID, Model: model, State: domain.InversionBlockStateBlocked,
				Source: domain.InversionBlockSourceAuto, Until: now.Add(domain.InversionBlockDuration), UpdatedAt: now,
			}}
		},
		func(int64, string, string, time.Time) (string, bool) { return frozen, true })
	if err != nil {
		t.Fatalf("seed archived incident: %v", err)
	}

	listPath := "/api/v1/admin/pricing/inversion-archive"
	rec := doJSON(t, f.mux, http.MethodGet, listPath)
	if rec.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("list Cache-Control=%q, want no-store", rec.Header().Get("Cache-Control"))
	}
	var list struct {
		GeneratedAt string                     `json:"generatedAt"`
		Page        int                        `json:"page"`
		PageSize    int                        `json:"pageSize"`
		Total       int                        `json:"total"`
		Items       []domain.InversionIncident `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode list: %v body=%s", err, rec.Body.String())
	}
	if list.GeneratedAt == "" || list.Page != 1 || list.PageSize != 20 || list.Total != 1 || len(list.Items) != 1 {
		t.Fatalf("unexpected list envelope: %+v", list)
	}
	first := list.Items[0]
	if first.ID <= 0 || first.DownstreamKeyID != keyID || first.UpstreamTokenID != tokenID || first.Model != model ||
		first.State != domain.InversionIncidentStateBlocked || first.Source != domain.InversionBlockSourceAuto ||
		first.DownstreamKeyName != f.key.Name || first.UpstreamTokenName != f.tokens[0].Name ||
		first.Snapshot != nil || first.Events != nil {
		t.Fatalf("unexpected list item: %+v", first)
	}

	rec = doJSON(t, f.mux, http.MethodGet, listPath+"/"+itoa(first.ID))
	if rec.Code != http.StatusOK {
		t.Fatalf("detail status=%d body=%s", rec.Code, rec.Body.String())
	}
	var detail domain.InversionIncident
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail: %v body=%s", err, rec.Body.String())
	}
	snapshot, _ := detail.Snapshot.(map[string]any)
	if snapshot["frozen"] != "http-snapshot" || snapshot["trigger"] != "initial_detection" {
		t.Fatalf("detail snapshot=%#v", detail.Snapshot)
	}
	if len(detail.Events) != 1 || detail.Events[0].Kind != "blocked" || detail.Events[0].IncidentID != first.ID {
		t.Fatalf("detail events=%+v", detail.Events)
	}

	// 查询条件只作用于归档快照列；非法参数 400 invalid_filter。
	for _, tc := range []struct {
		query string
		want  int
	}{
		{"?source=auto&state=blocked&q=" + f.tokens[0].Name, 1},
		{"?source=manual", 0},
		{"?state=released", 0},
		{"?pageSize=500", 1}, // 超过上限钳制到 100，不报错
	} {
		rec = doJSON(t, f.mux, http.MethodGet, listPath+tc.query)
		if rec.Code != http.StatusOK {
			t.Fatalf("list %s status=%d body=%s", tc.query, rec.Code, rec.Body.String())
		}
		var got struct {
			PageSize int                        `json:"pageSize"`
			Total    int                        `json:"total"`
			Items    []domain.InversionIncident `json:"items"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		if got.Total != tc.want || len(got.Items) != tc.want {
			t.Fatalf("list %s total=%d items=%d want=%d", tc.query, got.Total, len(got.Items), tc.want)
		}
		if strings.Contains(tc.query, "pageSize=500") && got.PageSize != 100 {
			t.Fatalf("pageSize not clamped: %d", got.PageSize)
		}
	}
	for _, query := range []string{"?page=0", "?pageSize=x", "?source=cron", "?state=observing", "?from=2026/12/26", "?from=2026-12-27&to=2026-12-26", "?downstreamKeyId=abc"} {
		rec = doJSON(t, f.mux, http.MethodGet, listPath+query)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), domain.CodeInvalidFilter) {
			t.Fatalf("list %s: status=%d body=%s, want 400 invalid_filter", query, rec.Code, rec.Body.String())
		}
	}
	rec = doJSON(t, f.mux, http.MethodGet, listPath+"/999999")
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), domain.CodeInversionIncidentNotFound) {
		t.Fatalf("missing detail status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, f.mux, http.MethodGet, listPath+"/abc")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), domain.CodeInvalidFilter) {
		t.Fatalf("bad detail id status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, f.mux, http.MethodPost, listPath)
	if rec.Code == http.StatusOK {
		t.Fatalf("archive must be read-only, POST got 200")
	}

	// 手动解除只改变生命周期字段，详情仍返回冻结快照。
	releaseAt := now.Add(5 * time.Minute)
	if _, err := f.store.ReleaseKeyInversionBlock(ctx, keyID, tokenID, model, releaseAt); err != nil {
		t.Fatalf("release: %v", err)
	}
	rec = doJSON(t, f.mux, http.MethodGet, listPath+"/"+itoa(first.ID))
	if rec.Code != http.StatusOK {
		t.Fatalf("detail after release status=%d body=%s", rec.Code, rec.Body.String())
	}
	detail = domain.InversionIncident{}
	_ = json.Unmarshal(rec.Body.Bytes(), &detail)
	if detail.State != domain.InversionIncidentStateReleased || detail.ReleaseReason != domain.InversionReleaseManual ||
		detail.ReleasedAt == nil || !detail.ReleasedAt.Equal(releaseAt) || len(detail.Events) != 2 {
		t.Fatalf("released detail=%+v", detail)
	}
	if snap, _ := detail.Snapshot.(map[string]any); snap["frozen"] != "http-snapshot" {
		t.Fatalf("snapshot changed on release: %#v", detail.Snapshot)
	}
	rec = doJSON(t, f.mux, http.MethodGet, listPath+"?state=released&source=auto")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"total":1`) {
		t.Fatalf("released filter status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func itoa(v int64) string {
	// Small helper to avoid importing strconv just for URL building twice.
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}

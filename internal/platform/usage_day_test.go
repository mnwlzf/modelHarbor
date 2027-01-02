package platform

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// FR-BILL-002/004：账号级全模型 usage 页查询不带 model；混合模型行通过且模型归一化为小写。
func TestFetchSub2APIUsageDayAllModelsQuery(t *testing.T) {
	SetUsageTimezone("Asia/Shanghai")
	defer SetUsageTimezone("Asia/Shanghai")

	var gotQuery map[string]string
	var gotPath, gotAuth string
	body := usageDayPageJSON(3, 1, 20, "1",
		usageDayRowJSON(3, "2026-12-15T10:00:00Z", "DeepSeek-V4-Pro"),
		usageDayRowJSON(2, "2026-12-15T09:00:00Z", "  GPT-5-Mini  "),
		usageDayRowJSON(1, "2026-12-15T08:00:00Z", "deepseek-v4-pro"),
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotQuery = map[string]string{}
		for k := range r.URL.Query() {
			gotQuery[k] = r.URL.Query().Get(k)
		}
		_, _ = io.WriteString(w, body)
	}))
	defer srv.Close()

	page, err := FetchSub2APIUsageDay(context.Background(), srv.Client(), srv.URL, "mgmt-secret", "2026-12-15", 1, 20, false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if gotPath != "/api/v1/usage" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotAuth != "Bearer mgmt-secret" {
		t.Fatalf("Authorization = %q", gotAuth)
	}
	if _, ok := gotQuery["model"]; ok {
		t.Fatalf("account-level query must omit model, got %v", gotQuery)
	}
	wantQuery := map[string]string{
		"page": "1", "page_size": "20", "sort_by": "created_at", "sort_order": "desc",
		"start_date": "2026-12-15", "end_date": "2026-12-15", "timezone": "Asia/Shanghai",
	}
	if len(gotQuery) != len(wantQuery) {
		t.Fatalf("query keys = %v, want %v", gotQuery, wantQuery)
	}
	for k, want := range wantQuery {
		if gotQuery[k] != want {
			t.Fatalf("query %s = %q, want %q (all=%v)", k, gotQuery[k], want, gotQuery)
		}
	}
	if page.Total != 3 || page.Page != 1 || page.PageSize != 20 || len(page.Records) != 3 {
		t.Fatalf("page meta = %+v", page)
	}
	if page.Approximate {
		t.Fatalf("consistent page must not be approximate: %+v", page)
	}
	wantModels := []string{"deepseek-v4-pro", "gpt-5-mini", "deepseek-v4-pro"}
	wantIDs := []int64{3, 2, 1}
	for i, rec := range page.Records {
		if rec.ID != wantIDs[i] {
			t.Fatalf("record[%d].ID = %d, want %d", i, rec.ID, wantIDs[i])
		}
		if rec.Model != wantModels[i] {
			t.Fatalf("record[%d].Model = %q, want %q", i, rec.Model, wantModels[i])
		}
	}
}

// FR-BILL-004：lenient 只放宽 total/items/pages 一致性；strict 下几何不一致仍报 invalid_pagination。
func TestFetchSub2APIUsageDayPaginationModes(t *testing.T) {
	SetUsageTimezone("UTC")
	defer SetUsageTimezone("Asia/Shanghai")

	row2 := usageDayRowJSON(2, "2026-12-15T10:00:00Z", "model-b")
	row1 := usageDayRowJSON(1, "2026-12-15T09:00:00Z", "model-a")
	cases := []struct {
		name        string
		body        string
		lenient     bool
		page        int
		pageSize    int
		wantCode    string
		wantTotal   int
		wantRecords int
		wantApprox  bool
	}{
		{
			name:        "strict consistent page passes",
			body:        usageDayPageJSON(2, 1, 20, "1", row2, row1),
			page:        1,
			pageSize:    20,
			wantTotal:   2,
			wantRecords: 2,
		},
		{
			name:        "lenient total smaller than items",
			body:        usageDayPageJSON(0, 1, 20, "", row1),
			lenient:     true,
			page:        1,
			pageSize:    20,
			wantTotal:   0,
			wantRecords: 1,
			wantApprox:  true,
		},
		{
			name:        "lenient total larger than items",
			body:        usageDayPageJSON(100, 1, 20, "5", row1),
			lenient:     true,
			page:        1,
			pageSize:    20,
			wantTotal:   100,
			wantRecords: 1,
			wantApprox:  true,
		},
		{
			name:        "lenient total larger with empty page",
			body:        usageDayPageJSON(50, 1, 20, ""),
			lenient:     true,
			page:        1,
			pageSize:    20,
			wantTotal:   50,
			wantRecords: 0,
			wantApprox:  true,
		},
		{
			name:        "lenient pages mismatch",
			body:        usageDayPageJSON(2, 1, 20, "9", row2, row1),
			lenient:     true,
			page:        1,
			pageSize:    20,
			wantTotal:   2,
			wantRecords: 2,
			wantApprox:  true,
		},
		{
			name:     "strict total smaller than items",
			body:     usageDayPageJSON(0, 1, 20, "", row1),
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "strict total larger than items",
			body:     usageDayPageJSON(100, 1, 20, "5", row1),
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "strict pages mismatch",
			body:     usageDayPageJSON(2, 1, 20, "9", row2, row1),
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "lenient page echo mismatch",
			body:     usageDayPageJSON(0, 2, 20, ""),
			lenient:  true,
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "lenient page size echo mismatch",
			body:     usageDayPageJSON(0, 1, 10, ""),
			lenient:  true,
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "lenient negative total",
			body:     usageDayPageJSON(-1, 1, 20, ""),
			lenient:  true,
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "lenient items exceed page size",
			body:     usageDayPageJSON(2, 1, 1, "", row2, row1),
			lenient:  true,
			page:     1,
			pageSize: 1,
			wantCode: UsageCodeInvalidPagination,
		},
		{
			name:     "lenient malformed pages still rejected",
			body:     usageDayPageJSON(2, 1, 20, `"not-a-number"`, row2, row1),
			lenient:  true,
			page:     1,
			pageSize: 20,
			wantCode: UsageCodeInvalidPagination,
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			got, err := FetchSub2APIUsageDay(context.Background(), srv.Client(), srv.URL, "c", "2026-12-15", tc.page, tc.pageSize, tc.lenient)
			if tc.wantCode != "" {
				assertUsageDayErrorCode(t, err, tc.wantCode)
				if len(got.Records) != 0 {
					t.Fatalf("rejected page must carry no records: %+v", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.Total != tc.wantTotal || len(got.Records) != tc.wantRecords {
				t.Fatalf("page = total %d records %d, want total %d records %d", got.Total, len(got.Records), tc.wantTotal, tc.wantRecords)
			}
			if got.Approximate != tc.wantApprox {
				t.Fatalf("Approximate = %v, want %v", got.Approximate, tc.wantApprox)
			}
			if got.Page != tc.page || got.PageSize != tc.pageSize {
				t.Fatalf("page echo = %d/%d, want %d/%d", got.Page, got.PageSize, tc.page, tc.pageSize)
			}
		})
	}
}

// FR-BILL-004：全模型页的行级校验与单模型页同样严格；任何非法行都拒绝整页（lenient 不放宽行级）。
func TestFetchSub2APIUsageDayRejectsInvalidRows(t *testing.T) {
	SetUsageTimezone("UTC")
	defer SetUsageTimezone("Asia/Shanghai")

	wrap := func(rows ...string) string {
		return usageDayPageJSON(len(rows), 1, 20, "", rows...)
	}
	row := func(id int64, created, model string) string {
		return usageDayRowJSON(id, created, model)
	}
	cases := []struct {
		name     string
		body     string
		wantCode string
	}{
		{
			name:     "empty model",
			body:     wrap(row(2, "2026-12-15T10:00:00Z", "")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "whitespace model",
			body:     wrap(row(2, "2026-12-15T10:00:00Z", "   ")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "missing model",
			body:     wrap(`{"id":2,"request_id":"client:2","created_at":"2026-12-15T10:00:00Z","input_tokens":1,"output_tokens":1}`),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "numeric model",
			body:     wrap(`{"id":2,"request_id":"client:2","model":123,"created_at":"2026-12-15T10:00:00Z","input_tokens":1,"output_tokens":1}`),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "non-positive id",
			body:     wrap(row(0, "2026-12-15T10:00:00Z", "model-a")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "unparseable created_at",
			body:     wrap(row(2, "yesterday", "model-a")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "ascending order",
			body:     wrap(row(1, "2026-12-15T09:00:00Z", "model-a"), row(2, "2026-12-15T10:00:00Z", "model-b")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "same timestamp with increasing id",
			body:     wrap(row(1, "2026-12-15T10:00:00Z", "model-a"), row(2, "2026-12-15T10:00:00Z", "model-b")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "duplicate id",
			body:     wrap(row(2, "2026-12-15T10:00:00Z", "model-b"), row(2, "2026-12-15T09:00:00Z", "model-a")),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "wrong business day",
			body:     wrap(row(2, "2026-12-14T23:00:00Z", "model-a")),
			wantCode: UsageCodeIgnoredDateFilter,
		},
		{
			name:     "negative tokens",
			body:     wrap(`{"id":2,"request_id":"client:2","model":"model-a","created_at":"2026-12-15T10:00:00Z","input_tokens":-1,"output_tokens":1}`),
			wantCode: UsageCodeInvalidUsageRecord,
		},
		{
			name:     "negative cost",
			body:     wrap(`{"id":2,"request_id":"client:2","model":"model-a","created_at":"2026-12-15T10:00:00Z","input_tokens":1,"output_tokens":1,"actual_cost":"-0.1"}`),
			wantCode: UsageCodeInvalidCost,
		},
		{
			name: "valid row followed by invalid row rejects whole page",
			body: wrap(
				row(2, "2026-12-15T10:00:00Z", "model-b"),
				row(1, "2026-12-15T09:00:00Z", ""),
			),
			wantCode: UsageCodeInvalidUsageRecord,
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			// lenient=true 只放宽分页几何，行级非法仍必须拒绝整页。
			got, err := FetchSub2APIUsageDay(context.Background(), srv.Client(), srv.URL, "c", "2026-12-15", 1, 20, true)
			assertUsageDayErrorCode(t, err, tc.wantCode)
			if len(got.Records) != 0 {
				t.Fatalf("invalid row must reject whole page, got %d records", len(got.Records))
			}
		})
	}
}

// FR-BILL-004：全模型页的 model 长度边界为 trim 后 200 个字符；超出拒绝整页。
func TestFetchSub2APIUsageDayModelLengthBoundary(t *testing.T) {
	SetUsageTimezone("UTC")
	defer SetUsageTimezone("Asia/Shanghai")

	cases := []struct {
		name      string
		model     string
		wantCode  string
		wantModel string
	}{
		{
			name:      "trimmed 200 characters accepted and lowercased",
			model:     "  " + strings.Repeat("A", 200) + "  ",
			wantModel: strings.Repeat("a", 200),
		},
		{
			name:     "201 characters rejected",
			model:    strings.Repeat("A", 201),
			wantCode: UsageCodeInvalidUsageRecord,
		},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			body := usageDayPageJSON(1, 1, 20, "", usageDayRowJSON(2, "2026-12-15T10:00:00Z", tc.model))
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.WriteString(w, body)
			}))
			defer srv.Close()
			got, err := FetchSub2APIUsageDay(context.Background(), srv.Client(), srv.URL, "c", "2026-12-15", 1, 20, false)
			if tc.wantCode != "" {
				assertUsageDayErrorCode(t, err, tc.wantCode)
				if len(got.Records) != 0 {
					t.Fatalf("invalid model length must reject whole page, got %d records", len(got.Records))
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if len(got.Records) != 1 || got.Records[0].Model != tc.wantModel {
				t.Fatalf("records = %+v, want model %q", got.Records, tc.wantModel)
			}
		})
	}
}

func usageDayRowJSON(id int64, created, model string) string {
	return fmt.Sprintf(
		`{"id":%d,"request_id":"client:%d","model":%q,"created_at":%q,"input_tokens":1,"output_tokens":1}`,
		id, id, model, created)
}

func usageDayPageJSON(total, page, pageSize int, pages string, rows ...string) string {
	pagesPart := ""
	if pages != "" {
		pagesPart = `,"pages":` + pages
	}
	return fmt.Sprintf(
		`{"code":0,"data":{"items":[%s],"total":%d,"page":%d,"page_size":%d%s}}`,
		strings.Join(rows, ","), total, page, pageSize, pagesPart)
}

func assertUsageDayErrorCode(t *testing.T, err error, want string) {
	t.Helper()
	var fetchErr *UsageFetchError
	if !errors.As(err, &fetchErr) {
		t.Fatalf("err = %v, want UsageFetchError %s", err, want)
	}
	if fetchErr.Code != want {
		t.Fatalf("code = %q, want %q", fetchErr.Code, want)
	}
}

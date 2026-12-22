package requestapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-RT-047 / NFR-SEC-016：详情接口返回失败诊断原文与上游身份名称快照；旧记录按当前库
// 回填缺失名称（已保存快照优先），列表接口不返回 errorDetail* 但保留 attempts 语义。
func TestRequestDetailErrorDetailAndListRedaction(t *testing.T) {
	store := newTestStore(t)
	ctx := context.Background()
	site, err := store.CreateSite(ctx, domain.Site{
		Name: "详情站点", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:1", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site: %v", err)
	}
	account, err := store.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "详情账号", Credential: "cipher", Enabled: true})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	token, err := store.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "详情上游 Key", Credential: "cipher", Enabled: true})
	if err != nil {
		t.Fatalf("create token: %v", err)
	}

	rawDetail := "上游原文第一行\n{\"error\":\"中文报错\"}"
	attemptData := domain.AttemptData{
		SiteID: site.ID, AccountID: account.ID, HTTPStatus: 400,
		ErrorCode: "upstream_request_rejected", ErrorClass: "upstream_rejected", DurationMS: 12,
		ErrorDetail: rawDetail, ErrorDetailSource: domain.ErrorDetailSourceHTTPBody, ErrorDetailTruncated: true,
	}
	prompt, completion := int64(3), int64(5)
	attemptData.Usage = &domain.Usage{PromptTokens: &prompt, CompletionTokens: &completion, Source: "upstream_reported"}
	// 请求快照里的尝试带已存名称（列表应保留）；proxy_attempts 行的尝试名称留空
	// （详情按当前库回填）。
	snapshotData := attemptData
	snapshotData.SiteName = "列表快照站点"
	snapshotData.AccountName = "列表快照账号"
	snapshotData.TokenName = "列表快照 Key"

	started := time.Date(2026, 12, 22, 5, 0, 0, 0, time.UTC)
	reqID, err := store.CreateRequest(ctx, domain.RequestRecord{
		StartedAt: started, Status: domain.RequestFailed,
		Data: domain.RequestData{
			Model: "gpt-test", Protocol: domain.ProtocolChat, ErrorCode: "upstream_request_rejected", HTTPStatus: 400,
			Decision: domain.Decision{CapturedAt: started, Candidates: []domain.Candidate{
				// 旧记录候选：没有名称，按当前库回填。
				{RouteID: 1, ChannelID: 11, TokenID: token.ID, SiteID: site.ID, AccountID: account.ID,
					PublicModel: "gpt-test", UpstreamModel: "gpt-test", Reason: domain.ReasonEligible},
				// 已保存名称优先，不被当前库改名覆盖。
				{RouteID: 1, ChannelID: 12, TokenID: token.ID, SiteID: site.ID, AccountID: account.ID,
					PublicModel: "gpt-test", UpstreamModel: "gpt-test", Reason: domain.ReasonEligible,
					SiteName: "快照站点", AccountName: "快照账号", TokenName: "快照上游 Key"},
			}},
			// 请求快照里的尝试同样带原文：列表必须剔除，详情保留。
			Attempts: []domain.Attempt{{
				Sequence: 1, TokenID: token.ID, ChannelID: 11, Status: domain.RequestFailed,
				Data: snapshotData,
			}},
		},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	attemptData.Usage = &domain.Usage{PromptTokens: &prompt, CompletionTokens: &completion, Source: "upstream_reported"}
	attemptData.ErrorDetail = rawDetail
	attemptData.ErrorDetailSource = domain.ErrorDetailSourceHTTPBody
	attemptData.ErrorDetailTruncated = true
	if err := store.AddAttempt(ctx, domain.Attempt{
		RequestID: reqID, Sequence: 1, TokenID: token.ID, ChannelID: 11, Status: domain.RequestFailed,
		Data: attemptData,
	}); err != nil {
		t.Fatalf("add attempt: %v", err)
	}

	srv := newTestServer(t, store)

	// —— 详情：完整原文 + 名称回填/快照优先 ——
	var detail struct {
		ID   int64 `json:"id"`
		Data struct {
			Decision struct {
				Candidates []struct {
					SiteName    string `json:"siteName"`
					AccountName string `json:"accountName"`
					TokenName   string `json:"tokenName"`
				} `json:"candidates"`
			} `json:"decision"`
			Attempts []struct {
				Data struct {
					SiteName             string `json:"siteName"`
					AccountName          string `json:"accountName"`
					TokenName            string `json:"tokenName"`
					ErrorDetail          string `json:"errorDetail"`
					ErrorDetailSource    string `json:"errorDetailSource"`
					ErrorDetailTruncated bool   `json:"errorDetailTruncated"`
					ErrorCode            string `json:"errorCode"`
				} `json:"data"`
			} `json:"attempts"`
		} `json:"data"`
		Attempts []struct {
			Status string `json:"status"`
			Data   struct {
				SiteName             string `json:"siteName"`
				AccountName          string `json:"accountName"`
				TokenName            string `json:"tokenName"`
				ErrorDetail          string `json:"errorDetail"`
				ErrorDetailSource    string `json:"errorDetailSource"`
				ErrorDetailTruncated bool   `json:"errorDetailTruncated"`
				ErrorCode            string `json:"errorCode"`
				ErrorClass           string `json:"errorClass"`
				Usage                *struct {
					PromptTokens     *int64 `json:"promptTokens"`
					CompletionTokens *int64 `json:"completionTokens"`
				} `json:"usage"`
			} `json:"data"`
		} `json:"attempts"`
	}
	if status := getJSON(t, srv, "/api/v1/admin/requests/"+strconv.FormatInt(reqID, 10), &detail); status != http.StatusOK {
		t.Fatalf("detail status = %d, want 200", status)
	}
	if len(detail.Data.Decision.Candidates) != 2 {
		t.Fatalf("detail candidates = %d, want 2", len(detail.Data.Decision.Candidates))
	}
	c0 := detail.Data.Decision.Candidates[0]
	if c0.SiteName != "详情站点" || c0.AccountName != "详情账号" || c0.TokenName != "详情上游 Key" {
		t.Errorf("old candidate names not backfilled: %+v", c0)
	}
	c1 := detail.Data.Decision.Candidates[1]
	if c1.SiteName != "快照站点" || c1.AccountName != "快照账号" || c1.TokenName != "快照上游 Key" {
		t.Errorf("saved candidate snapshot overwritten: %+v", c1)
	}
	if len(detail.Attempts) != 1 {
		t.Fatalf("detail attempts = %d, want 1", len(detail.Attempts))
	}
	ad := detail.Attempts[0].Data
	if ad.SiteName != "详情站点" || ad.AccountName != "详情账号" || ad.TokenName != "详情上游 Key" {
		t.Errorf("attempt names not backfilled: %q/%q/%q", ad.SiteName, ad.AccountName, ad.TokenName)
	}
	if ad.ErrorDetail != rawDetail || ad.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody || !ad.ErrorDetailTruncated {
		t.Errorf("detail attempt errorDetail = %q/%q/%v, want raw preserved with truncated flag",
			ad.ErrorDetail, ad.ErrorDetailSource, ad.ErrorDetailTruncated)
	}
	if ad.ErrorCode != "upstream_request_rejected" || ad.ErrorClass != "upstream_rejected" ||
		ad.Usage == nil || ad.Usage.PromptTokens == nil || *ad.Usage.PromptTokens != 3 {
		t.Errorf("detail attempt existing fields changed: %+v", ad)
	}
	if len(detail.Data.Attempts) != 1 || detail.Data.Attempts[0].Data.ErrorDetail != rawDetail ||
		detail.Data.Attempts[0].Data.SiteName != "详情站点" {
		t.Errorf("detail data.attempts not backfilled/preserved: %+v", detail.Data.Attempts)
	}

	// —— 列表：不返回任何 errorDetail* 原文；attempts 数量/错误码/usage/名称等语义保留 ——
	status, rawList := getRawJSON(t, srv, "/api/v1/admin/requests?page=1&pageSize=20")
	if status != http.StatusOK {
		t.Fatalf("list status = %d, want 200", status)
	}
	if strings.Contains(string(rawList), "errorDetail") {
		t.Errorf("list JSON leaked errorDetail* fields: %s", rawList)
	}
	if strings.Contains(string(rawList), rawDetail) || strings.Contains(string(rawList), "中文报错") {
		t.Errorf("list JSON leaked raw upstream error text: %s", rawList)
	}
	var list struct {
		Items []struct {
			ID   int64 `json:"id"`
			Data struct {
				Decision struct {
					Candidates []struct {
						SiteName string `json:"siteName"`
					} `json:"candidates"`
				} `json:"decision"`
				Attempts []struct {
					Status string `json:"status"`
					Data   struct {
						ErrorCode  string `json:"errorCode"`
						ErrorClass string `json:"errorClass"`
						SiteName   string `json:"siteName"`
						Usage      *struct {
							PromptTokens *int64 `json:"promptTokens"`
						} `json:"usage"`
					} `json:"data"`
				} `json:"attempts"`
			} `json:"data"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rawList, &list); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].ID != reqID {
		t.Fatalf("list items = %+v, want request %d", list.Items, reqID)
	}
	item := list.Items[0].Data
	if len(item.Attempts) != 1 {
		t.Fatalf("list data.attempts = %d, want 1 unchanged", len(item.Attempts))
	}
	la := item.Attempts[0]
	if la.Status != domain.RequestFailed || la.Data.ErrorCode != "upstream_request_rejected" ||
		la.Data.ErrorClass != "upstream_rejected" {
		t.Errorf("list attempt semantics changed: %+v", la)
	}
	if la.Data.Usage == nil || la.Data.Usage.PromptTokens == nil || *la.Data.Usage.PromptTokens != 3 {
		t.Errorf("list attempt usage lost: %+v", la.Data.Usage)
	}
	if la.Data.SiteName != "列表快照站点" {
		t.Errorf("list attempt name = %q, want stored snapshot name kept", la.Data.SiteName)
	}
	// 列表不对旧记录回填名称（只有详情回填），但已存快照名称必须保留。
	if len(item.Decision.Candidates) != 2 || item.Decision.Candidates[0].SiteName != "" ||
		item.Decision.Candidates[1].SiteName != "快照站点" {
		t.Errorf("list candidate names changed: %+v", item.Decision.Candidates)
	}
}

func getRawJSON(t *testing.T, srv *httptest.Server, path string) (int, []byte) {
	t.Helper()
	resp, err := http.Get(srv.URL + path)
	if err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return resp.StatusCode, body
}

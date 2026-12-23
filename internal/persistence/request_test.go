package persistence

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// seedIdentityEntities 建一套站点/账号/上游 Key，供名称回填测试使用（FR-RT-047）。
func seedIdentityEntities(t *testing.T, s *Store) (domain.Site, domain.Account, domain.UpstreamToken) {
	t.Helper()
	ctx := context.Background()
	site, err := s.CreateSite(ctx, domain.Site{
		Name: "当前站点名", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:1", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site: %v", err)
	}
	account, err := s.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "当前账号名", Credential: "cipher", Enabled: true})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	token, err := s.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "当前上游 Key 名", Credential: "cipher", Enabled: true})
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	return site, account, token
}

// TestGetRequestBackfillsMissingIdentityNames：旧记录没有名称快照时，按当前库 ID 回填真实
// 名称；已保存名称优先、不被当前库改名覆盖；attempts 的 data.attempts 快照同步；已有
// errorDetail 原样保留（FR-RT-047 / NFR-SEC-016）。
func TestGetRequestBackfillsMissingIdentityNames(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	site, account, token := seedIdentityEntities(t, s)
	started := time.Date(2026, 12, 22, 2, 0, 0, 0, time.UTC)

	reqID, err := s.CreateRequest(ctx, domain.RequestRecord{
		StartedAt: started, Status: domain.RequestFailed,
		Data: domain.RequestData{
			Model: "gpt-test", Protocol: domain.ProtocolChat,
			Decision: domain.Decision{CapturedAt: started, Candidates: []domain.Candidate{
				{RouteID: 1, ChannelID: 11, TokenID: token.ID, SiteID: site.ID, AccountID: account.ID,
					PublicModel: "gpt-test", Reason: domain.ReasonEligible},
				{RouteID: 1, ChannelID: 12, TokenID: token.ID, SiteID: site.ID, AccountID: account.ID,
					PublicModel: "gpt-test", Reason: domain.ReasonEligible,
					SiteName: "旧快照站点", AccountName: "旧快照账号", TokenName: "旧快照 Key"},
			}},
		},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	if err := s.AddAttempt(ctx, domain.Attempt{
		RequestID: reqID, Sequence: 1, TokenID: token.ID, ChannelID: 11, Status: domain.RequestFailed,
		Data: domain.AttemptData{
			SiteID: site.ID, AccountID: account.ID, ErrorCode: "upstream_request_rejected",
			ErrorDetail: "上游原文第一行\n第二行", ErrorDetailSource: domain.ErrorDetailSourceHTTPBody,
		},
	}); err != nil {
		t.Fatalf("add attempt 1: %v", err)
	}
	if err := s.AddAttempt(ctx, domain.Attempt{
		RequestID: reqID, Sequence: 2, TokenID: token.ID, ChannelID: 12, Status: domain.RequestFailed,
		Data: domain.AttemptData{
			SiteID: site.ID, AccountID: account.ID, SiteName: "旧快照站点",
			AccountName: "旧快照账号", TokenName: "旧快照 Key", ErrorDetail: "第二条原文",
		},
	}); err != nil {
		t.Fatalf("add attempt 2: %v", err)
	}
	// 只带 tokenId（旧尝试可能没有 data.siteId/accountId）：沿当前 token 链路回填真实名称。
	if err := s.AddAttempt(ctx, domain.Attempt{
		RequestID: reqID, Sequence: 3, TokenID: token.ID, ChannelID: 13, Status: domain.RequestFailed,
		Data: domain.AttemptData{ErrorCode: "upstream_request_rejected"},
	}); err != nil {
		t.Fatalf("add attempt 3: %v", err)
	}

	got, err := s.GetRequest(ctx, reqID)
	if err != nil {
		t.Fatalf("get request: %v", err)
	}
	cands := got.Data.Decision.Candidates
	if len(cands) != 2 {
		t.Fatalf("candidates = %d, want 2", len(cands))
	}
	c0 := cands[0]
	if c0.SiteName != site.Name || c0.AccountName != account.Name || c0.TokenName != token.Name {
		t.Errorf("candidate[0] names = %q/%q/%q, want current %q/%q/%q",
			c0.SiteName, c0.AccountName, c0.TokenName, site.Name, account.Name, token.Name)
	}
	c1 := cands[1]
	if c1.SiteName != "旧快照站点" || c1.AccountName != "旧快照账号" || c1.TokenName != "旧快照 Key" {
		t.Errorf("candidate[1] saved names overwritten: %q/%q/%q", c1.SiteName, c1.AccountName, c1.TokenName)
	}
	// 名称与 ID 并存：回填不改 ID。
	if c0.SiteID != site.ID || c0.AccountID != account.ID || c0.TokenID != token.ID {
		t.Errorf("candidate[0] ids changed: %+v", c0)
	}

	if len(got.Attempts) != 3 || len(got.Data.Attempts) != 3 {
		t.Fatalf("attempts = %d / data.attempts = %d, want 3/3", len(got.Attempts), len(got.Data.Attempts))
	}
	a0 := got.Attempts[0].Data
	if a0.SiteName != site.Name || a0.AccountName != account.Name || a0.TokenName != token.Name {
		t.Errorf("attempt[1] names = %q/%q/%q, want current names", a0.SiteName, a0.AccountName, a0.TokenName)
	}
	if a0.ErrorDetail != "上游原文第一行\n第二行" || a0.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody ||
		a0.ErrorDetailTruncated {
		t.Errorf("attempt[1] errorDetail not preserved: %+v", a0)
	}
	a1 := got.Attempts[1].Data
	if a1.SiteName != "旧快照站点" || a1.AccountName != "旧快照账号" || a1.TokenName != "旧快照 Key" {
		t.Errorf("attempt[2] saved names overwritten: %q/%q/%q", a1.SiteName, a1.AccountName, a1.TokenName)
	}
	if a1.ErrorDetail != "第二条原文" {
		t.Errorf("attempt[2] errorDetail = %q, want preserved", a1.ErrorDetail)
	}
	a2 := got.Attempts[2].Data
	if a2.SiteName != site.Name || a2.AccountName != account.Name || a2.TokenName != token.Name {
		t.Errorf("attempt[3] names via token link = %q/%q/%q, want current names", a2.SiteName, a2.AccountName, a2.TokenName)
	}
	// Data.Attempts 与 Attempts 是同一份尝试快照；名称回填与原文保持不变。
	if got.Data.Attempts[0].Data.SiteName != site.Name ||
		got.Data.Attempts[0].Data.ErrorDetail != "上游原文第一行\n第二行" {
		t.Errorf("data.attempts not backfilled/preserved: %+v", got.Data.Attempts[0].Data)
	}
}

// TestGetRequestBackfillLeavesMissingNamesEmpty：实体删除/查不到时名称保持空串（不写
// 中文占位，由管理台按语言本地化回退 ID），且不报错；旧记录不补造 errorDetail。
func TestGetRequestBackfillLeavesMissingNamesEmpty(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	site, account, token := seedIdentityEntities(t, s)
	started := time.Date(2026, 12, 22, 3, 0, 0, 0, time.UTC)

	reqID, err := s.CreateRequest(ctx, domain.RequestRecord{
		StartedAt: started, Status: domain.RequestFailed,
		Data: domain.RequestData{
			Model: "gpt-test", Protocol: domain.ProtocolChat,
			Decision: domain.Decision{CapturedAt: started, Candidates: []domain.Candidate{
				{RouteID: 1, ChannelID: 11, TokenID: token.ID, SiteID: site.ID, AccountID: account.ID,
					PublicModel: "gpt-test", Reason: domain.ReasonEligible},
				{RouteID: 1, ChannelID: 12, TokenID: token.ID, SiteID: site.ID, AccountID: account.ID,
					PublicModel: "gpt-test", Reason: domain.ReasonEligible, SiteName: "已保存的站点快照"},
				// 完全查不到的 ID：仍不报错、不写占位。
				{RouteID: 1, ChannelID: 13, TokenID: 999999, SiteID: 999998, AccountID: 999997,
					PublicModel: "gpt-test", Reason: domain.ReasonEligible},
			}},
		},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	if err := s.AddAttempt(ctx, domain.Attempt{
		RequestID: reqID, Sequence: 1, TokenID: token.ID, ChannelID: 11, Status: domain.RequestFailed,
		Data: domain.AttemptData{SiteID: site.ID, AccountID: account.ID, ErrorCode: "upstream_request_rejected"},
	}); err != nil {
		t.Fatalf("add attempt: %v", err)
	}
	// 删除站点会级联删除账号与上游 Key：旧记录仍可读，名称留空。
	if _, err := s.db.ExecContext(ctx, `DELETE FROM sites WHERE id=?`, site.ID); err != nil {
		t.Fatalf("delete site: %v", err)
	}

	got, err := s.GetRequest(ctx, reqID)
	if err != nil {
		t.Fatalf("get request after entity deletion: %v", err)
	}
	c0 := got.Data.Decision.Candidates[0]
	if c0.SiteName != "" || c0.AccountName != "" || c0.TokenName != "" {
		t.Errorf("candidate[0] names = %q/%q/%q, want empty (no Chinese placeholder, no error)",
			c0.SiteName, c0.AccountName, c0.TokenName)
	}
	if got.Data.Decision.Candidates[1].SiteName != "已保存的站点快照" {
		t.Errorf("saved candidate snapshot name lost: %q", got.Data.Decision.Candidates[1].SiteName)
	}
	c2 := got.Data.Decision.Candidates[2]
	if c2.SiteName != "" || c2.AccountName != "" || c2.TokenName != "" {
		t.Errorf("unknown ids must leave names empty: %q/%q/%q", c2.SiteName, c2.AccountName, c2.TokenName)
	}
	if len(got.Attempts) != 1 {
		t.Fatalf("attempts = %d, want 1", len(got.Attempts))
	}
	a0 := got.Attempts[0].Data
	if a0.SiteName != "" || a0.AccountName != "" || a0.TokenName != "" {
		t.Errorf("deleted-entity attempt names = %q/%q/%q, want empty", a0.SiteName, a0.AccountName, a0.TokenName)
	}
	if a0.ErrorDetail != "" || a0.ErrorDetailSource != "" || a0.ErrorDetailTruncated {
		t.Errorf("old record must not fabricate errorDetail: %+v", a0)
	}
}

// TestListRequestsOmitsAttemptErrorDetail：GET /requests 列表不返回失败诊断原文，但保留
// attempts 数量、错误码、usage、名称等既有语义；详情 GetRequest 仍返回完整原文
// （FR-RT-047 / NFR-SEC-016）。
func TestListRequestsOmitsAttemptErrorDetail(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	site, account, token := seedIdentityEntities(t, s)
	started := time.Date(2026, 12, 22, 4, 0, 0, 0, time.UTC)
	prompt, completion := int64(10), int64(5)

	attempt := domain.Attempt{
		Sequence: 1, TokenID: token.ID, ChannelID: 11, Status: domain.RequestFailed,
		Data: domain.AttemptData{
			SiteID: site.ID, AccountID: account.ID, SiteName: site.Name, AccountName: account.Name, TokenName: token.Name,
			HTTPStatus: 502, ErrorCode: "upstream_execution_interrupted", ErrorClass: "upstream_error",
			Usage:       &domain.Usage{PromptTokens: &prompt, CompletionTokens: &completion, Source: "upstream_reported"},
			ErrorDetail: "上游敏感原文-only-detail", ErrorDetailSource: domain.ErrorDetailSourceHTTPBody,
			ErrorDetailTruncated: true,
		},
	}
	reqID, err := s.CreateRequest(ctx, domain.RequestRecord{
		StartedAt: started, Status: domain.RequestFailed,
		Data: domain.RequestData{
			Model: "gpt-test", Protocol: domain.ProtocolChat,
			ErrorCode: "upstream_execution_interrupted", HTTPStatus: 502,
			Decision: domain.Decision{CapturedAt: started, Candidates: []domain.Candidate{
				{TokenID: token.ID, SiteID: site.ID, AccountID: account.ID, PublicModel: "gpt-test",
					SiteName: site.Name, AccountName: account.Name, TokenName: token.Name, Reason: domain.ReasonEligible},
			}},
			Attempts: []domain.Attempt{attempt},
		},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	attempt.RequestID = reqID
	if err := s.AddAttempt(ctx, attempt); err != nil {
		t.Fatalf("add attempt: %v", err)
	}

	list, err := s.ListRequests(ctx, domain.RequestFilter{Page: 1, PageSize: 20})
	if err != nil || len(list) != 1 {
		t.Fatalf("list requests: len=%d err=%v", len(list), err)
	}
	item := list[0]
	if len(item.Data.Attempts) != 1 {
		t.Fatalf("list data.attempts = %d, want 1 (attempt count must be unchanged)", len(item.Data.Attempts))
	}
	la := item.Data.Attempts[0].Data
	if la.ErrorDetail != "" || la.ErrorDetailSource != "" || la.ErrorDetailTruncated {
		t.Errorf("list leaked attempt error detail: %+v", la)
	}
	// 既有列表语义不变：错误码/错误分类/HTTP/usage/名称仍在。
	if la.ErrorCode != "upstream_execution_interrupted" || la.ErrorClass != "upstream_error" || la.HTTPStatus != 502 {
		t.Errorf("list attempt error fields changed: %+v", la)
	}
	if la.Usage == nil || la.Usage.PromptTokens == nil || *la.Usage.PromptTokens != 10 ||
		la.Usage.CompletionTokens == nil || *la.Usage.CompletionTokens != 5 {
		t.Errorf("list attempt usage changed: %+v", la.Usage)
	}
	if la.SiteName != site.Name || la.AccountName != account.Name || la.TokenName != token.Name {
		t.Errorf("list attempt names lost: %q/%q/%q", la.SiteName, la.AccountName, la.TokenName)
	}
	if len(item.Data.Decision.Candidates) != 1 || item.Data.Decision.Candidates[0].SiteName != site.Name ||
		item.Data.Decision.Candidates[0].AccountName != account.Name || item.Data.Decision.Candidates[0].TokenName != token.Name {
		t.Errorf("list candidate names lost: %+v", item.Data.Decision.Candidates)
	}

	detail, err := s.GetRequest(ctx, reqID)
	if err != nil {
		t.Fatalf("get request: %v", err)
	}
	if len(detail.Attempts) != 1 {
		t.Fatalf("detail attempts = %d, want 1", len(detail.Attempts))
	}
	da := detail.Attempts[0].Data
	if da.ErrorDetail != "上游敏感原文-only-detail" || da.ErrorDetailSource != domain.ErrorDetailSourceHTTPBody ||
		!da.ErrorDetailTruncated {
		t.Errorf("detail attempt errorDetail = %+v, want full preserved", da)
	}
	if len(detail.Data.Attempts) != 1 || detail.Data.Attempts[0].Data.ErrorDetail != "上游敏感原文-only-detail" {
		t.Errorf("detail data.attempts errorDetail missing: %+v", detail.Data.Attempts)
	}
}

// TestListRequestsUsesStoredAttemptIdentityAfterDelete：列表显示的是请求发生时
// 落库的站点/账号/上游 Key 名称和 ID 快照；即使上游 Key 后续改名或删除，也不会
// 改读当前实体表或丢失历史身份（FR-RT-047 / FR-UI-015）。
func TestListRequestsUsesStoredAttemptIdentityAfterDelete(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	site, account, token := seedIdentityEntities(t, s)
	started := time.Date(2026, 12, 22, 4, 0, 0, 0, time.UTC)
	reqID, err := s.CreateRequest(ctx, domain.RequestRecord{
		StartedAt: started, Status: domain.RequestSucceeded,
		Data: domain.RequestData{
			Model: "gpt-test", Protocol: domain.ProtocolChat,
			Attempts: []domain.Attempt{{
				Sequence: 1, TokenID: token.ID, ChannelID: 11, Status: domain.RequestSucceeded,
				Data: domain.AttemptData{
					SiteID: site.ID, AccountID: account.ID,
					SiteName: site.Name, AccountName: account.Name, TokenName: token.Name,
				},
			}},
		},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	if err := s.UpdateTokenName(ctx, token.ID, "后续改名的 Key"); err != nil {
		t.Fatalf("rename token: %v", err)
	}
	if err := s.DeleteToken(ctx, token.ID); err != nil {
		t.Fatalf("delete token: %v", err)
	}

	list, err := s.ListRequests(ctx, domain.RequestFilter{Page: 1, PageSize: 20})
	if err != nil || len(list) != 1 {
		t.Fatalf("ListRequests: len=%d err=%v", len(list), err)
	}
	if list[0].ID != reqID || len(list[0].Data.Attempts) != 1 {
		t.Fatalf("list row = %+v, want request %d with 1 attempt snapshot", list[0], reqID)
	}
	got := list[0].Data.Attempts[0].Data
	if got.SiteName != site.Name || got.AccountName != account.Name || got.TokenName != token.Name ||
		got.SiteID != site.ID || got.AccountID != account.ID {
		t.Errorf("stored attempt identity changed after token rename/delete: %+v", got)
	}
}

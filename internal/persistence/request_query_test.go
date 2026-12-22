package persistence

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestRequestListSQLPaginationFilteringAndSummary(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	base := time.Date(2026, 12, 22, 4, 0, 0, 0, time.UTC)
	for i := 0; i < 25; i++ {
		model := "DeepSeek-v4.1-flash"
		if i%5 == 0 {
			model = "GPT-6"
		}
		prompt, completion := int64(10+i), int64(2)
		attempts := 1
		if i%2 == 0 {
			attempts = 2
		}
		data := domain.RequestData{
			Model: model, Protocol: domain.ProtocolChat, DurationMS: int64(i + 1),
			Decision: domain.Decision{Candidates: []domain.Candidate{
				{PublicModel: model, Reason: domain.ReasonEligible},
				{PublicModel: model, Reason: "rate_limited"},
			}},
			Usage: &domain.Usage{PromptTokens: &prompt, CompletionTokens: &completion},
		}
		for j := 0; j < attempts; j++ {
			data.Attempts = append(data.Attempts, domain.Attempt{Sequence: j + 1})
		}
		if _, err := s.CreateRequest(ctx, domain.RequestRecord{
			KeyID: 7, StartedAt: base.Add(time.Duration(i) * time.Second),
			Status: domain.RequestSucceeded, Data: data,
		}); err != nil {
			t.Fatalf("create request %d: %v", i, err)
		}
	}

	page1, err := s.ListRequests(ctx, domain.RequestFilter{Page: 1, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	page2, err := s.ListRequests(ctx, domain.RequestFilter{Page: 2, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	page3, err := s.ListRequests(ctx, domain.RequestFilter{Page: 3, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(page1) != 10 || len(page2) != 10 || len(page3) != 5 {
		t.Fatalf("pages = %d/%d/%d, want 10/10/5", len(page1), len(page2), len(page3))
	}
	if page1[0].ID <= page2[0].ID || page2[0].ID <= page3[0].ID ||
		page1[9].ID <= page2[0].ID {
		t.Fatalf("pages are not stable id-desc order: %d..%d / %d..%d / %d..%d",
			page1[0].ID, page1[9].ID, page2[0].ID, page2[9].ID, page3[0].ID, page3[4].ID)
	}
	total, err := s.CountRequests(ctx, domain.RequestFilter{})
	if err != nil || total != 25 {
		t.Fatalf("total = %d err=%v, want 25", total, err)
	}

	modelList, err := s.ListRequests(ctx, domain.RequestFilter{Model: "DeepSeek-V4.1-FLASH", Page: 1, PageSize: 100})
	if err != nil || len(modelList) != 20 {
		t.Fatalf("model filter len=%d err=%v, want 20", len(modelList), err)
	}
	platformList, err := s.ListRequests(ctx, domain.RequestFilter{Platform: "deepseek", Page: 1, PageSize: 100})
	if err != nil || len(platformList) != 20 {
		t.Fatalf("platform filter len=%d err=%v, want 20", len(platformList), err)
	}
	switched, err := s.ListRequests(ctx, domain.RequestFilter{Switched: true, Page: 1, PageSize: 100})
	if err != nil || len(switched) != 13 {
		t.Fatalf("switched filter len=%d err=%v, want 13", len(switched), err)
	}
	from := base.Add(5 * time.Second)
	to := base.Add(10 * time.Second)
	window, err := s.ListRequests(ctx, domain.RequestFilter{From: &from, To: &to, Page: 1, PageSize: 100})
	if err != nil || len(window) != 5 {
		t.Fatalf("time window len=%d err=%v, want 5", len(window), err)
	}

	summary, err := s.SummarizeRequests(ctx, domain.RequestFilter{Model: "DeepSeek-v4.1-flash"})
	if err != nil {
		t.Fatal(err)
	}
	if summary.Total != 20 || summary.Models["deepseek-v4.1-flash"] != 20 || summary.Switched != 10 {
		t.Fatalf("summary = %+v", summary)
	}
	if summary.ByStatus[domain.RequestSucceeded] != 20 || summary.Reasons["rate_limited"] != 20 ||
		summary.Reasons[domain.ReasonEligible] != 0 {
		t.Fatalf("summary dimensions = %+v", summary)
	}
	wantInput := int64(0)
	for i := 0; i < 25; i++ {
		if i%5 != 0 {
			wantInput += int64(10 + i)
		}
	}
	if summary.InputTokens != wantInput || summary.OutputTokens != 40 || summary.UsageKnown != 20 {
		t.Fatalf("usage summary = in %d out %d known %d, want %d/40/20",
			summary.InputTokens, summary.OutputTokens, summary.UsageKnown, wantInput)
	}
}

func TestRequestModelMappingFilterUsesCanonicalAliases(t *testing.T) {
	s := openTestStore(t)
	ctx := context.Background()
	if _, err := s.CreateModelMapping(ctx, "vendor-flash", "deepseek-v4.1-flash"); err != nil {
		t.Fatal(err)
	}
	for i, raw := range []string{"DeepSeek-v4.1-flash", "Vendor-FLASH"} {
		if _, err := s.CreateRequest(ctx, domain.RequestRecord{
			StartedAt: time.Now().UTC().Add(time.Duration(i) * time.Second),
			Status:    domain.RequestSucceeded,
			Data:      domain.RequestData{Model: raw, Protocol: domain.ProtocolChat},
		}); err != nil {
			t.Fatal(err)
		}
	}
	items, err := s.ListRequests(ctx, domain.RequestFilter{Model: "deepseek-v4.1-flash", Page: 1, PageSize: 20})
	if err != nil || len(items) != 2 {
		t.Fatalf("canonical alias filter len=%d err=%v", len(items), err)
	}
	summary, err := s.SummarizeRequests(ctx, domain.RequestFilter{Model: "deepseek-v4.1-flash"})
	if err != nil || summary.Models["deepseek-v4.1-flash"] != 2 || summary.Total != 2 {
		t.Fatalf("canonical alias summary=%+v err=%v", summary, err)
	}
}

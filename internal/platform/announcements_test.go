package platform

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func announcementServer(t *testing.T, body string, status int) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/announcements" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer access-token" {
			t.Errorf("authorization = %q", r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestFetchSub2APIAnnouncementsSuccess(t *testing.T) {
	srv := announcementServer(t, `{"code":0,"data":[
		{"id":17,"title":"Notice","content":"Line one\nLine two","notify_mode":"popup",
		 "starts_at":"2026-12-20T08:00:00Z","ends_at":"2026-12-31T08:00:00Z",
		 "read_at":"2026-12-24T01:02:03.5Z","created_at":"2026-12-19T00:00:00Z","updated_at":"2026-12-20T00:00:00Z"},
		{"id":18,"title":"Older","content":"Body","notify_mode":"","created_at":"2026-12-18T00:00:00Z","updated_at":"2026-12-18T00:00:00Z"}
	]}`, http.StatusOK)
	items, err := FetchSub2APIAnnouncements(context.Background(), domain.Site{BaseURL: srv.URL}, "access-token")
	if err != nil {
		t.Fatalf("FetchSub2APIAnnouncements: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("len = %d, want 2", len(items))
	}
	got := items[0]
	if got.ID != 17 || got.Title != "Notice" || got.Content != "Line one\nLine two" || got.NotifyMode != "popup" {
		t.Fatalf("item = %#v", got)
	}
	if got.StartsAt == nil || !got.StartsAt.Equal(time.Date(2026, 12, 20, 8, 0, 0, 0, time.UTC)) {
		t.Fatalf("startsAt = %v", got.StartsAt)
	}
	if got.EndsAt == nil || !got.EndsAt.Equal(time.Date(2026, 12, 31, 8, 0, 0, 0, time.UTC)) {
		t.Fatalf("endsAt = %v", got.EndsAt)
	}
	if got.ReadAt == nil || got.ReadAt.IsZero() {
		t.Fatalf("readAt = %v", got.ReadAt)
	}
	if got.CreatedAt.IsZero() || got.UpdatedAt.IsZero() {
		t.Fatalf("created/updated missing: %#v", got)
	}
	if items[1].NotifyMode != "silent" {
		t.Fatalf("missing notify_mode = %q, want silent", items[1].NotifyMode)
	}
}

func TestFetchSub2APIAnnouncementsEmpty(t *testing.T) {
	srv := announcementServer(t, `{"code":0,"data":[]}`, http.StatusOK)
	items, err := FetchSub2APIAnnouncements(context.Background(), domain.Site{BaseURL: srv.URL}, "access-token")
	if err != nil {
		t.Fatalf("FetchSub2APIAnnouncements: %v", err)
	}
	if items == nil || len(items) != 0 {
		t.Fatalf("items = %#v, want non-nil empty", items)
	}
}

func TestFetchSub2APIAnnouncementsRejectsInvalidPayloads(t *testing.T) {
	cases := map[string]string{
		"bad envelope":    `{"code":7,"data":[]}`,
		"null data":       `{"code":0,"data":null}`,
		"object data":     `{"code":0,"data":{"items":[]}}`,
		"invalid id":      `{"code":0,"data":[{"id":0,"title":"t","content":"c","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"empty title":     `{"code":0,"data":[{"id":1,"title":" ","content":"c","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"empty content":   `{"code":0,"data":[{"id":1,"title":"t","content":" ","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"notify mode":     `{"code":0,"data":[{"id":1,"title":"t","content":"c","notify_mode":"loud","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"invalid start":   `{"code":0,"data":[{"id":1,"title":"t","content":"c","starts_at":"tomorrow","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"invalid range":   `{"code":0,"data":[{"id":1,"title":"t","content":"c","starts_at":"2026-01-02T00:00:00Z","ends_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"invalid read at": `{"code":0,"data":[{"id":1,"title":"t","content":"c","read_at":"","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"missing created": `{"code":0,"data":[{"id":1,"title":"t","content":"c","updated_at":"2026-01-01T00:00:00Z"}]}`,
		"duplicate id":    `{"code":0,"data":[{"id":1,"title":"a","content":"a","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"},{"id":1,"title":"b","content":"b","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]}`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			srv := announcementServer(t, body, http.StatusOK)
			items, err := FetchSub2APIAnnouncements(context.Background(), domain.Site{BaseURL: srv.URL}, "access-token")
			if err == nil || items != nil {
				t.Fatalf("want error, got items=%#v err=%v", items, err)
			}
		})
	}
}

func TestFetchSub2APIAnnouncementsMapsUpstreamFailureSafely(t *testing.T) {
	srv := announcementServer(t, `{"code":401,"message":"upstream-secret-body"}`, http.StatusUnauthorized)
	_, err := FetchSub2APIAnnouncements(context.Background(), domain.Site{BaseURL: srv.URL}, "access-token")
	if err == nil {
		t.Fatal("want error")
	}
	if !strings.Contains(err.Error(), "unauthorized") && err != ErrManagementUnauthorized {
		// The HTTP status is mapped to the sentinel; wording is not part of the contract.
		t.Fatalf("err = %v, want ErrManagementUnauthorized", err)
	}
	if strings.Contains(err.Error(), "upstream-secret-body") || strings.Contains(err.Error(), "access-token") {
		t.Fatalf("error leaked upstream body or credential: %v", err)
	}
}

func TestFetchSub2APIAnnouncementsStatusClassification(t *testing.T) {
	cases := []struct {
		name             string
		status           int
		wantUnsupported  bool
		wantUnauthorized bool
	}{
		{"404 unsupported", http.StatusNotFound, true, false},
		{"405 unsupported", http.StatusMethodNotAllowed, true, false},
		{"403 forbidden", http.StatusForbidden, false, false},
		{"500 server error", http.StatusInternalServerError, false, false},
		{"302 redirect not followed", http.StatusFound, false, false},
		{"401 unauthorized", http.StatusUnauthorized, false, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var followed atomic.Int32
			mux := http.NewServeMux()
			mux.HandleFunc("/redirected", func(w http.ResponseWriter, r *http.Request) {
				followed.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"code":0,"data":[]}`))
			})
			mux.HandleFunc("/api/v1/announcements", func(w http.ResponseWriter, r *http.Request) {
				if tc.status == http.StatusFound {
					w.Header().Set("Location", "/redirected")
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(`{"code":401,"message":"upstream-private-detail"}`))
			})
			srv := httptest.NewServer(mux)
			t.Cleanup(srv.Close)

			items, err := FetchSub2APIAnnouncements(context.Background(), domain.Site{BaseURL: srv.URL}, "access-token")
			if err == nil || items != nil {
				t.Fatalf("want failure, got items=%#v err=%v", items, err)
			}
			if got := errors.Is(err, ErrAnnouncementsUnsupported); got != tc.wantUnsupported {
				t.Fatalf("ErrAnnouncementsUnsupported = %v, want %v (err=%v)", got, tc.wantUnsupported, err)
			}
			if got := errors.Is(err, ErrManagementUnauthorized); got != tc.wantUnauthorized {
				t.Fatalf("ErrManagementUnauthorized = %v, want %v (err=%v)", got, tc.wantUnauthorized, err)
			}
			if strings.Contains(err.Error(), "upstream-private-detail") ||
				strings.Contains(err.Error(), "access-token") || strings.Contains(err.Error(), srv.URL) {
				t.Fatalf("error leaked body/credential/url: %v", err)
			}
			if tc.status != http.StatusUnauthorized && tc.status != http.StatusNotFound &&
				tc.status != http.StatusMethodNotAllowed && !strings.Contains(err.Error(), "HTTP") {
				t.Fatalf("expected HTTP status error, got %v", err)
			}
			if tc.status == http.StatusFound && followed.Load() != 0 {
				t.Fatalf("redirect was followed %d times", followed.Load())
			}
		})
	}
}

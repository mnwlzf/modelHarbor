package persistence

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestAnnouncementLocalReadsAreIdempotentAndScoped(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)
	site, err := store.CreateSite(ctx, domain.Site{Name: "ann-site", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:9999", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	newAPI, err := store.CreateSite(ctx, domain.Site{Name: "other-site", Platform: domain.PlatformNewAPI, BaseURL: "http://127.0.0.1:9998", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	first := time.Date(2026, 12, 25, 5, 0, 0, 123000000, time.UTC)
	second := first.Add(3 * time.Hour)
	got, err := store.MarkAnnouncementLocallyRead(ctx, site.ID, 17, first)
	if err != nil || !got.Equal(first) {
		t.Fatalf("first mark = %v, %v; want %v", got, err, first)
	}
	// 重复提交必须幂等：返回首次写入时间，不刷新为第二次时间。
	again, err := store.MarkAnnouncementLocallyRead(ctx, site.ID, 17, second)
	if err != nil || !again.Equal(first) {
		t.Fatalf("repeat mark = %v, %v; want first %v", again, err, first)
	}
	reads, err := store.ListAnnouncementLocalReads(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(reads) != 1 || !reads[AnnouncementReadKey{SiteID: site.ID, AnnouncementID: 17}].Equal(first) {
		t.Fatalf("reads = %#v", reads)
	}
	if _, err := store.MarkAnnouncementLocallyRead(ctx, newAPI.ID, 17, first); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-sub2api mark err = %v, want ErrNotFound", err)
	}
	if _, err := store.MarkAnnouncementLocallyRead(ctx, 999999, 17, first); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing site mark err = %v, want ErrNotFound", err)
	}
	if _, err := store.MarkAnnouncementLocallyRead(ctx, site.ID, 0, first); err == nil {
		t.Fatal("zero announcement id must be rejected")
	}
	if _, err := store.MarkAnnouncementLocallyRead(ctx, site.ID, 18, time.Time{}); err == nil {
		t.Fatal("zero timestamp must be rejected")
	}
	// 删除站点级联清理本地标记，不留下孤立行。
	if err := store.DeleteSite(ctx, site.ID); err != nil {
		t.Fatal(err)
	}
	reads, err = store.ListAnnouncementLocalReads(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(reads) != 0 {
		t.Fatalf("reads after site delete = %#v, want empty", reads)
	}
}

func TestAnnouncementLocalReadsSurviveReopen(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "reopen.db")
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	site, err := store.CreateSite(ctx, domain.Site{Name: "persist-site", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:9997", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	first := time.Date(2026, 12, 25, 6, 30, 0, 0, time.UTC)
	if _, err := store.MarkAnnouncementLocallyRead(ctx, site.ID, 42, first); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	reads, err := reopened.ListAnnouncementLocalReads(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(reads) != 1 || !reads[AnnouncementReadKey{SiteID: site.ID, AnnouncementID: 42}].Equal(first) {
		t.Fatalf("reads after reopen = %#v, want first timestamp %v", reads, first)
	}
}

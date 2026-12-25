package persistence

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// AnnouncementReadKey 标识一条上游公告在本项目内的本地已读记录。
// FR-UP-045：身份是 (siteId, 上游公告 id)，与可见账号数量无关。
type AnnouncementReadKey struct {
	SiteID         int64
	AnnouncementID int64
}

// ListAnnouncementLocalReads 返回全部本地公告已读时间，供聚合读取附加 localReadAt。
// 读取本表不触达上游，也不改变上游账号的 read_at。
func (s *Store) ListAnnouncementLocalReads(ctx context.Context) (map[AnnouncementReadKey]time.Time, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT site_id, announcement_id, local_read_at
		FROM announcement_local_reads`)
	if err != nil {
		return nil, wrap("list announcement local reads", err)
	}
	defer rows.Close()
	out := make(map[AnnouncementReadKey]time.Time)
	for rows.Next() {
		var key AnnouncementReadKey
		var raw string
		if err := rows.Scan(&key.SiteID, &key.AnnouncementID, &raw); err != nil {
			return nil, wrap("scan announcement local read", err)
		}
		at := parseTime(raw)
		if at.IsZero() {
			return nil, fmt.Errorf("scan announcement local read: invalid timestamp %q", raw)
		}
		out[key] = at
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate announcement local reads", err)
	}
	return out, nil
}

// MarkAnnouncementLocallyRead 幂等记录本项目已读时间：首次写入 at，重复调用返回原值。
// 站点不存在或不是 sub2api 时返回 ErrNotFound；不调用任何上游接口。
func (s *Store) MarkAnnouncementLocallyRead(ctx context.Context, siteID, announcementID int64, at time.Time) (time.Time, error) {
	if siteID <= 0 || announcementID <= 0 {
		return time.Time{}, fmt.Errorf("mark announcement local read: invalid key")
	}
	if at.IsZero() {
		return time.Time{}, fmt.Errorf("mark announcement local read: zero time")
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO announcement_local_reads(site_id, announcement_id, local_read_at)
		SELECT ?, ?, ?
		WHERE EXISTS (SELECT 1 FROM sites WHERE id=? AND platform='sub2api')
		ON CONFLICT(site_id, announcement_id) DO NOTHING`,
		siteID, announcementID, FormatTime(at), siteID); err != nil {
		return time.Time{}, wrap("insert announcement local read", err)
	}
	var raw string
	if err := s.db.QueryRowContext(ctx, `
		SELECT local_read_at FROM announcement_local_reads
		WHERE site_id=? AND announcement_id=?`, siteID, announcementID).Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return time.Time{}, ErrNotFound
		}
		return time.Time{}, wrap("select announcement local read", err)
	}
	readAt := parseTime(raw)
	if readAt.IsZero() {
		return time.Time{}, fmt.Errorf("select announcement local read: invalid timestamp %q", raw)
	}
	return readAt, nil
}

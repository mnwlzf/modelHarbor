// 本文件实现 Sub2API 用户可见公告的只读读取与严格校验（MH-SPEC-02 FR-UP-044、
// MH-SPEC-10 §3.2）。
//
// 上游契约来自 Sub2API：
//   - 用户会话 GET /api/v1/announcements，返回当前用户可见、仍在生效时间内且命中
//     定向规则的公告（已含当前用户的 read_at）；不是 /api/v1/admin/announcements
//     的管理员全量列表。
//   - 响应信封 {code:0,data:[...]}；公告字段
//     id,title,content,notify_mode,starts_at?,ends_at?,read_at?,created_at,updated_at。
//
// 约束：复用 managementClient（15s 单请求、4 MiB 响应上限、不跟随重定向、站点自定义头）；
// 错误不携带上游正文、URL 或凭证（NFR-SEC-010）；只读，不调用标记已读接口。
package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// announcementsPath 是 Sub2API 用户可见公告接口。
const announcementsPath = "/api/v1/announcements"

// ErrAnnouncementsUnsupported 表示上游返回 404/405，未提供用户公告端点。
// FR-UP-044 旧版上游不支持用户公告时单独归类，不与读取失败或空公告混淆。
var ErrAnnouncementsUnsupported = errors.New("Sub2API 用户公告接口不支持")

// Sub2APIAnnouncement 是一条当前账号可见的公告（显式映射为 camelCase 响应字段）。
type Sub2APIAnnouncement struct {
	ID         int64
	Title      string
	Content    string
	NotifyMode string
	StartsAt   *time.Time
	EndsAt     *time.Time
	ReadAt     *time.Time
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// sub2APIAnnouncementWire 是上游响应的 snake_case 形状（只白名单读取所需字段）。
type sub2APIAnnouncementWire struct {
	ID         int64   `json:"id"`
	Title      string  `json:"title"`
	Content    string  `json:"content"`
	NotifyMode string  `json:"notify_mode"`
	StartsAt   *string `json:"starts_at"`
	EndsAt     *string `json:"ends_at"`
	ReadAt     *string `json:"read_at"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
}

// FetchSub2APIAnnouncements 读取一个 Sub2API 账号当前可见的公告（只读）。
//
// 该函数不做分页：用户公告端点一次返回完整数组。任何字段/时间/信封非法均整体失败，
// 由调用方按来源失败呈现，不把失败当成"该账号没有公告"。
func FetchSub2APIAnnouncements(
	ctx context.Context,
	site domain.Site,
	management string,
) ([]Sub2APIAnnouncement, error) {
	if !ValidSessionSecret(management) {
		return nil, errManagementInvalidResponse
	}
	client, err := newManagementClient(site)
	if err != nil {
		return nil, err
	}
	status, raw, err := client.do(ctx, http.MethodGet, announcementsPath, management, nil)
	if err != nil {
		return nil, err
	}
	if status == http.StatusUnauthorized {
		return nil, ErrManagementUnauthorized
	}
	if status == http.StatusNotFound || status == http.StatusMethodNotAllowed {
		return nil, ErrAnnouncementsUnsupported
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("Sub2API 管理接口返回 HTTP %d", status)
	}
	data, err := parseManagementData(raw)
	if err != nil {
		return nil, err
	}
	if bytes.Equal(data, []byte("null")) || len(data) == 0 || data[0] != '[' {
		return nil, errManagementInvalidResponse
	}
	var wire []sub2APIAnnouncementWire
	if err := json.Unmarshal(data, &wire); err != nil || wire == nil || len(wire) > managementMaxItems {
		return nil, errManagementInvalidResponse
	}

	out := make([]Sub2APIAnnouncement, 0, len(wire))
	seen := make(map[int64]struct{}, len(wire))
	for _, item := range wire {
		if item.ID <= 0 {
			return nil, errManagementInvalidResponse
		}
		if _, exists := seen[item.ID]; exists {
			return nil, errManagementInvalidResponse
		}
		seen[item.ID] = struct{}{}

		title := strings.TrimSpace(item.Title)
		content := strings.TrimSpace(item.Content)
		if title == "" || len(title) > 200 || content == "" {
			return nil, errManagementInvalidResponse
		}
		notifyMode := strings.TrimSpace(item.NotifyMode)
		if notifyMode == "" {
			// notify_mode 在旧版 Sub2API 可能缺省；语义与当前默认 silent 一致。
			notifyMode = "silent"
		}
		if notifyMode != "silent" && notifyMode != "popup" {
			return nil, errManagementInvalidResponse
		}

		startsAt, err := parseAnnouncementTime(item.StartsAt)
		if err != nil {
			return nil, errManagementInvalidResponse
		}
		endsAt, err := parseAnnouncementTime(item.EndsAt)
		if err != nil {
			return nil, errManagementInvalidResponse
		}
		readAt, err := parseAnnouncementTime(item.ReadAt)
		if err != nil {
			return nil, errManagementInvalidResponse
		}
		if startsAt != nil && endsAt != nil && !startsAt.Before(*endsAt) {
			return nil, errManagementInvalidResponse
		}
		createdAt, err := parseAnnouncementRequiredTime(item.CreatedAt)
		if err != nil {
			return nil, errManagementInvalidResponse
		}
		updatedAt, err := parseAnnouncementRequiredTime(item.UpdatedAt)
		if err != nil {
			return nil, errManagementInvalidResponse
		}

		out = append(out, Sub2APIAnnouncement{
			ID:         item.ID,
			Title:      item.Title,
			Content:    item.Content,
			NotifyMode: notifyMode,
			StartsAt:   startsAt,
			EndsAt:     endsAt,
			ReadAt:     readAt,
			CreatedAt:  createdAt,
			UpdatedAt:  updatedAt,
		})
	}
	return out, nil
}

func parseAnnouncementTime(raw *string) (*time.Time, error) {
	if raw == nil {
		return nil, nil
	}
	value, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(*raw))
	if err != nil || value.IsZero() {
		return nil, errManagementInvalidResponse
	}
	return &value, nil
}

func parseAnnouncementRequiredTime(raw string) (time.Time, error) {
	value, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	if err != nil || value.IsZero() {
		return time.Time{}, errManagementInvalidResponse
	}
	return value, nil
}

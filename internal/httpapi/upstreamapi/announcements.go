// 公告聚合读取（FR-UP-044 / FR-UI-040；MH-SPEC-10 §3.2）。
//
// GET /api/v1/admin/announcements 只读地汇总所有启用中、已配置管理凭证的
// Sub2API 账号当前可见的公告。每个账号在 managementauth.Manager.Do 的托管会话内
// 调用 Sub2API 用户公告端点 GET /api/v1/announcements；不使用管理员全量端点，
// 不调用标记已读接口，不写本地库（会话续期/状态回写仍由 Manager 负责）。
//
// 单个来源失败只影响自己的 status/errorCode，整体仍 200；失败来源的 announcements
// 为空数组但绝不代表"没有公告"。错误只返回稳定码，不返回上游正文、URL 或凭证。
package upstreamapi

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/managementauth"
	"modelharbor/internal/persistence"
	"modelharbor/internal/platform"
)

// announcementSourceConcurrency 限制同一次聚合读取同时访问的上游账号数，避免
// 大部署下一次刷新打满上游面板限流。
const announcementSourceConcurrency = 4

// codeAnnouncementFetchFailed 是单个来源读取/解析失败的稳定码（MH-SPEC-10 §5.1）。
const codeAnnouncementFetchFailed = "announcements_fetch_failed"

// FR-UP-044 codeAnnouncementsUnsupported 表示上游版本未提供用户公告接口（404/405）。
const codeAnnouncementsUnsupported = "announcements_unsupported"

type announcementSourceResponse struct {
	AccountID     int64                      `json:"accountId"`
	AccountName   string                     `json:"accountName"`
	SiteID        int64                      `json:"siteId"`
	SiteName      string                     `json:"siteName"`
	Status        string                     `json:"status"`
	ErrorCode     string                     `json:"errorCode,omitempty"`
	Announcements []announcementItemResponse `json:"announcements"`
}

type announcementItemResponse struct {
	ID          int64      `json:"id"`
	Title       string     `json:"title"`
	Content     string     `json:"content"`
	NotifyMode  string     `json:"notifyMode"`
	StartsAt    *time.Time `json:"startsAt,omitempty"`
	EndsAt      *time.Time `json:"endsAt,omitempty"`
	ReadAt      *time.Time `json:"readAt,omitempty"`
	LocalReadAt *time.Time `json:"localReadAt,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
}

type announcementListResponse struct {
	GeneratedAt time.Time                    `json:"generatedAt"`
	Sources     []announcementSourceResponse `json:"sources"`
}

type announcementReadRequest struct {
	SiteID int64 `json:"siteId"`
	ID     int64 `json:"id"`
}

type announcementReadResponse struct {
	SiteID      int64     `json:"siteId"`
	ID          int64     `json:"id"`
	LocalReadAt time.Time `json:"localReadAt"`
}

type announcementSourceJob struct {
	accountID   int64
	accountName string
	siteID      int64
	siteName    string
}

// listAnnouncements 返回所有符合条件的账号的公告与逐来源状态。
func (h *handler) listAnnouncements(w http.ResponseWriter, r *http.Request) {
	if h.deps.Store == nil || h.deps.Auth == nil {
		h.fail(w, http.StatusInternalServerError, domain.CodeStorageError, "公告数据暂不可用")
		return
	}
	sites, err := h.deps.Store.ListSites(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeStorageError)
		return
	}
	jobs := make([]announcementSourceJob, 0)
	for _, site := range sites {
		if !site.Enabled || site.Platform != domain.PlatformSub2API {
			continue
		}
		accounts, err := h.deps.Store.ListAccounts(r.Context(), site.ID)
		if err != nil {
			h.storeError(w, err, domain.CodeStorageError)
			return
		}
		for _, account := range accounts {
			if !account.Enabled || !account.HasManagementCredential {
				continue
			}
			jobs = append(jobs, announcementSourceJob{
				accountID: account.ID, accountName: account.Name, siteID: site.ID, siteName: site.Name,
			})
		}
	}

	results := make([]announcementSourceResponse, len(jobs))
	sem := make(chan struct{}, announcementSourceConcurrency)
	var wg sync.WaitGroup
	for i, job := range jobs {
		results[i] = announcementSourceResponse{
			AccountID: job.accountID, AccountName: job.accountName,
			SiteID: job.siteID, SiteName: job.siteName,
			Status: "failed", ErrorCode: codeAnnouncementFetchFailed,
			Announcements: []announcementItemResponse{},
		}
		if r.Context().Err() != nil {
			continue
		}
		wg.Add(1)
		go func(index int, source announcementSourceJob) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-r.Context().Done():
				return
			}
			results[index] = h.fetchAnnouncementSource(r.Context(), source)
		}(i, job)
	}
	wg.Wait()

	// FR-UP-045：localReadAt 是 ModelHarbor 自己的已读时间，独立于上游 readAt。
	// 本地标记读取失败时不能把“未知是否已读”静默降级成全未读。
	localReads, err := h.deps.Store.ListAnnouncementLocalReads(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeStorageError)
		return
	}
	for sourceIndex := range results {
		source := &results[sourceIndex]
		for itemIndex := range source.Announcements {
			item := &source.Announcements[itemIndex]
			if readAt, ok := localReads[persistence.AnnouncementReadKey{
				SiteID: source.SiteID, AnnouncementID: item.ID,
			}]; ok {
				at := readAt.UTC()
				item.LocalReadAt = &at
			}
		}
	}

	h.noStore(w)
	httpx.WriteJSON(w, http.StatusOK, announcementListResponse{
		GeneratedAt: h.now(),
		Sources:     results,
	})
}

// markAnnouncementLocallyRead 记录管理员在本项目看过某条公告。
// FR-UP-045：只写本地 announcement_local_reads，不访问上游、不改账号 read_at；
// 同一 (siteId,id) 重复提交幂等并返回首次写入的时间。
func (h *handler) markAnnouncementLocallyRead(w http.ResponseWriter, r *http.Request) {
	if h.deps.Store == nil {
		h.fail(w, http.StatusInternalServerError, domain.CodeStorageError, "公告本地已读状态暂不可用")
		return
	}
	var request announcementReadRequest
	if !h.readJSON(w, r, &request) {
		return
	}
	if request.SiteID <= 0 || request.ID <= 0 {
		h.fail(w, http.StatusBadRequest, domain.CodeInvalidAnnouncementRead, "公告标识非法")
		return
	}
	readAt, err := h.deps.Store.MarkAnnouncementLocallyRead(r.Context(), request.SiteID, request.ID, h.now())
	if err != nil {
		h.storeError(w, err, domain.CodeSiteNotFound)
		return
	}
	h.noStore(w)
	httpx.WriteJSON(w, http.StatusOK, announcementReadResponse{
		SiteID: request.SiteID, ID: request.ID, LocalReadAt: readAt.UTC(),
	})
}

// fetchAnnouncementSource 读取一个账号的公告；任何失败都归一为来源级稳定错误码。
func (h *handler) fetchAnnouncementSource(
	ctx context.Context,
	job announcementSourceJob,
) announcementSourceResponse {
	response := announcementSourceResponse{
		AccountID: job.accountID, AccountName: job.accountName,
		SiteID: job.siteID, SiteName: job.siteName,
		Status: "ok", Announcements: []announcementItemResponse{},
	}
	var fetched []platform.Sub2APIAnnouncement
	err := h.deps.Auth.Do(ctx, job.accountID, func(site domain.Site, credential string) error {
		items, fetchErr := platform.FetchSub2APIAnnouncements(ctx, site, credential)
		if fetchErr != nil {
			return fetchErr
		}
		fetched = items
		return nil
	})
	if err != nil {
		response.Status = "failed"
		response.ErrorCode = announcementSourceErrorCode(err)
		h.logger().Warn("upstreamapi.announcement_source_failed",
			"accountId", job.accountID, "siteId", job.siteID, "errorCode", response.ErrorCode)
		return response
	}
	for _, item := range fetched {
		response.Announcements = append(response.Announcements, announcementItemResponse{
			ID: item.ID, Title: item.Title, Content: item.Content, NotifyMode: item.NotifyMode,
			StartsAt: item.StartsAt, EndsAt: item.EndsAt, ReadAt: item.ReadAt,
			CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		})
	}
	return response
}

// announcementSourceErrorCode 复用既有管理面稳定码；没有更具体语义时用
// announcements_fetch_failed 作为"上游读取失败"，不泄漏上游原始错误。
func announcementSourceErrorCode(err error) string {
	switch {
	case errors.Is(err, managementauth.ErrDisabled):
		return domain.CodeSyncDisabled
	case errors.Is(err, managementauth.ErrUnsupported):
		return domain.CodeSyncUnsupported
	case errors.Is(err, platform.ErrAnnouncementsUnsupported):
		return codeAnnouncementsUnsupported
	case errors.Is(err, managementauth.ErrReauthRequired),
		errors.Is(err, platform.ErrManagementUnauthorized):
		return domain.CodeReauthRequired
	case errors.Is(err, managementauth.ErrRefreshBackoff):
		return domain.CodeManagementBackoff
	case errors.Is(err, persistence.ErrManagementChanged),
		errors.Is(err, persistence.ErrManagementIdentity),
		errors.Is(err, persistence.ErrSessionAccountDuplicate):
		return domain.CodeSyncIdentityChanged
	case errors.Is(err, persistence.ErrNotFound):
		return domain.CodeAccountNotFound
	default:
		return codeAnnouncementFetchFailed
	}
}

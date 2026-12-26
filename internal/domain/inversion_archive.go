package domain

import "time"

// 倒挂事件归档（FR-BILL-050）。运行时保护状态仍在 KeyPolicy.InversionBlocks，
// 归档是独立的追加式历史：每次实际生效的禁用周期一条事件，写入时固化当时快照，
// 之后只追加释放信息，不依赖现有 Key/上游/路由/价格/账单回算。
const (
	InversionIncidentStateBlocked  = "blocked"
	InversionIncidentStateReleased = "released"

	// 释放原因。
	InversionReleaseExpired    = "expired"        // 30 分钟保护期到期（或运行时记录已被移除/到期）
	InversionReleaseManual     = "manual_release" // 操作员手动解除
	InversionReleaseSuperseded = "superseded"     // 活跃禁用被新的手动禁用/新的禁用窗口覆盖
	InversionReleaseKeyDeleted = "key_deleted"    // 下游 Key 被删除，运行时保护记录随之消失
	InversionReleaseUnknown    = "unknown"
)

// InversionIncident 是一条倒挂保护事件（归档主表行 + 可选冻结快照与事件流水）。
// 列表查询只读取归档表本身，不关联下游 Key、上游 Key、路由、价格或账单表。
type InversionIncident struct {
	ID                 int64                    `json:"id"`
	DownstreamKeyID    int64                    `json:"downstreamKeyId"`
	DownstreamKeyName  string                   `json:"downstreamKeyName"`
	UpstreamTokenID    int64                    `json:"upstreamTokenId"`
	UpstreamTokenName  string                   `json:"upstreamTokenName"`
	SiteName           string                   `json:"siteName"`
	AccountName        string                   `json:"accountName"`
	Model              string                   `json:"model"`
	Source             string                   `json:"source"`
	State              string                   `json:"state"`
	DetectedAt         time.Time                `json:"detectedAt"`
	BlockedUntil       time.Time                `json:"blockedUntil"`
	ReleasedAt         *time.Time               `json:"releasedAt,omitempty"`
	ReleaseReason      string                   `json:"releaseReason,omitempty"`
	ObserveAfter       *time.Time               `json:"observeAfter,omitempty"`
	PreviousIncidentID int64                    `json:"previousIncidentId,omitempty"`
	Snapshot           any                      `json:"snapshot,omitempty"`
	Events             []InversionIncidentEvent `json:"events,omitempty"`
}

// InversionIncidentEvent 是归档事件的追加式生命周期流水（blocked / released）。
type InversionIncidentEvent struct {
	ID         int64     `json:"id"`
	IncidentID int64     `json:"incidentId"`
	Kind       string    `json:"kind"`
	At         time.Time `json:"at"`
	RecordedAt time.Time `json:"recordedAt"`
	Source     string    `json:"source"`
	Reason     string    `json:"reason,omitempty"`
}

// InversionIncidentFilter 是归档列表的只读筛选条件。归档查询只读归档两张表。
type InversionIncidentFilter struct {
	Page            int
	PageSize        int
	DownstreamKeyID int64
	UpstreamTokenID int64
	Model           string
	Source          string
	State           string
	Query           string
	From            *time.Time
	To              *time.Time
}

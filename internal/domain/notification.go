package domain

import "encoding/json"

// 通用通知与首条余额不足规则（FR-NTF-001~006 / PROP-003 / DEC-056）。
// 金额阈值仅用十进制字符串传输和保存；事件/通知的金额也只用字符串或 null，禁止用 float 承载。
const (
	NotificationKindBalanceLow    = "model.balance_low"
	NotificationNoticeLow         = "low"
	NotificationNoticeRecovery    = "recovery"
	NotificationChannelQQ         = "qq"
	NotificationRepeatNever       = "never"
	NotificationRepeatFixed       = "fixed"
	NotificationDeliveryPending   = "pending"
	NotificationDeliverySending   = "sending"
	NotificationDeliverySent      = "sent"
	NotificationDeliveryFailed    = "failed"
	NotificationDeliveryUnknown   = "unknown"
	NotificationDeliveryCancelled = "cancelled"
	NotificationIssueLow          = "low"
	NotificationIssueResolved     = "resolved"

	NotificationMaxLimit       = 200
	NotificationDefaultLimit   = 100
	NotificationMaxRuleName    = 120
	NotificationMaxRecipient   = 120
	NotificationMaxNotes       = 1000
	NotificationMaxModels      = 100
	NotificationMaxModelRunes  = 200
	NotificationMaxRecipients  = 100
	NotificationMinRepeatSecs  = 60
	NotificationMaxRepeatSecs  = 365 * 24 * 60 * 60
	NotificationMinSnapshotAge = 60
	NotificationMaxSnapshotAge = 24 * 60 * 60
	NotificationMaxTextRunes   = 2000
)

const (
	CodeInvalidNotificationRule       = "invalid_notification_rule"
	CodeInvalidNotificationRecipient  = "invalid_notification_recipient"
	CodeNotificationRuleNotFound      = "notification_rule_not_found"
	CodeNotificationRecipientNotFound = "notification_recipient_not_found"
	CodeNotificationNotFound          = "notification_not_found"
	CodeNotificationNotRetryable      = "notification_not_retryable"
)

// 通知/评估原因码（统一登记在 docs/10 §5）。
const (
	NotifyReasonMatched                 = "matched"
	NotifyReasonRecovered               = "recovered"
	NotifyReasonNotBelowThreshold       = "not_below_threshold"
	NotifyReasonNotRecovered            = "not_at_or_above_recovery"
	NotifyReasonBalanceUnknown          = "balance_unknown"
	NotifyReasonSnapshotStale           = "snapshot_stale"
	NotifyReasonAccountDisabled         = "account_disabled"
	NotifyReasonOutOfScope              = "out_of_scope"
	NotifyReasonRuleDisabled            = "rule_disabled"
	NotifyReasonOnInitialDisabled       = "on_initial_disabled"
	NotifyReasonOnRecoveryDisabled      = "on_recovery_disabled"
	NotifyReasonNoRecipient             = "no_recipient"
	NotifyReasonRecipientDisabled       = "recipient_disabled"
	NotifyReasonRecipientRemoved        = "recipient_removed"
	NotifyReasonMissingDestination      = "missing_destination"
	NotifyReasonTargetDisabled          = "target_disabled"
	NotifyReasonRepeatNever             = "repeat_never"
	NotifyReasonAwaitingRepeat          = "awaiting_repeat"
	NotifyReasonAlreadySentThisCycle    = "already_sent_this_cycle"
	NotifyReasonRecipientInactiveAtSend = "recipient_inactive_at_send"
	NotifyReasonTargetDisabledAtSend    = "target_disabled_at_send"
	NotifyReasonChannelDisabledAtSend   = "channel_disabled_at_send"
	NotifyReasonMessageUnavailable      = "message_unavailable"
	NotifyReasonIssueSuperseded         = "issue_superseded"
	NotifyReasonRuleChanged             = "rule_changed"
	NotifyReasonQQBotNotConfigured      = "qqbot_not_configured"
)

// NotificationRuleConfig 是不可变的规则版本内容。
type NotificationRuleConfig struct {
	ModelNames                    []string `json:"modelNames"`
	IncludeDisabledAccounts       bool     `json:"includeDisabledAccounts"`
	ThresholdUSD                  string   `json:"thresholdUsd"`
	RecoveryThresholdUSD          string   `json:"recoveryThresholdUsd"`
	MaxSnapshotAgeSeconds         int      `json:"maxSnapshotAgeSeconds"`
	InitialEnabled                bool     `json:"initialEnabled"`
	RepeatMode                    string   `json:"repeatMode"`
	RepeatIntervalSeconds         int      `json:"repeatIntervalSeconds"`
	RecoveryInitialEnabled        bool     `json:"recoveryInitialEnabled"`
	RecoveryRepeatMode            string   `json:"recoveryRepeatMode"`
	RecoveryRepeatIntervalSeconds int      `json:"recoveryRepeatIntervalSeconds"`
	RecipientIDs                  []int64  `json:"recipientIds"`
}

// NotificationRuleInput 是管理台完整保存/预览一条规则的请求体。
type NotificationRuleInput struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	TypeVersion int    `json:"typeVersion"`
	Enabled     bool   `json:"enabled"`
	NotificationRuleConfig
}

type NotificationRule struct {
	ID int64 `json:"id"`
	NotificationRuleInput
	CurrentVersion int    `json:"currentVersion"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

type NotificationRuleVersion struct {
	RuleID    int64                  `json:"ruleId"`
	Version   int                    `json:"version"`
	Config    NotificationRuleConfig `json:"config"`
	CreatedAt string                 `json:"createdAt"`
}

// NotificationBinding 是接收人当前/历史 QQ 渠道；响应不返回 openid。
type NotificationBinding struct {
	ID            int64  `json:"id"`
	Channel       string `json:"channel"`
	TargetID      int64  `json:"targetId"`
	TargetName    string `json:"targetName"`
	TargetEnabled bool   `json:"targetEnabled"`
	Enabled       bool   `json:"enabled"`
	CreatedAt     string `json:"createdAt"`
}

type NotificationRecipient struct {
	ID        int64                 `json:"id"`
	Name      string                `json:"name"`
	Notes     string                `json:"notes"`
	Enabled   bool                  `json:"enabled"`
	CreatedAt string                `json:"createdAt"`
	UpdatedAt string                `json:"updatedAt"`
	Bindings  []NotificationBinding `json:"bindings"`
}

type NotificationRecipientInput struct {
	Name       string `json:"name"`
	Notes      string `json:"notes"`
	Enabled    bool   `json:"enabled"`
	QQTargetID *int64 `json:"qqTargetId"`
}

type NotificationRecipientPatch struct {
	Name       *string `json:"name"`
	Notes      *string `json:"notes"`
	Enabled    *bool   `json:"enabled"`
	QQTargetID *int64  `json:"qqTargetId"`
}

type NotificationTestResult struct {
	OK        bool   `json:"ok"`
	Status    string `json:"status"`
	ErrorCode string `json:"errorCode,omitempty"`
}

type NotificationPreviewItem struct {
	AccountID              int64    `json:"accountId"`
	SiteID                 int64    `json:"siteId"`
	SiteName               string   `json:"siteName"`
	AccountName            string   `json:"accountName"`
	Models                 []string `json:"models"`
	BalanceUSD             *string  `json:"balanceUsd"`
	SnapshotAt             string   `json:"snapshotAt,omitempty"`
	SnapshotExpiresAt      string   `json:"snapshotExpiresAt,omitempty"`
	ReasonCode             string   `json:"reasonCode"`
	Matched                bool     `json:"matched"`
	IssueState             string   `json:"issueState"`
	EligibleRecipientCount int      `json:"eligibleRecipientCount"`
}

type NotificationPreview struct {
	Items       []NotificationPreviewItem `json:"items"`
	EvaluatedAt string                    `json:"evaluatedAt"`
}

type NotificationIssue struct {
	ID                 int64    `json:"id"`
	RuleID             int64    `json:"ruleId"`
	RuleName           string   `json:"ruleName"`
	RuleVersion        int      `json:"ruleVersion"`
	AccountID          int64    `json:"accountId"`
	SiteID             int64    `json:"siteId"`
	SiteName           string   `json:"siteName"`
	AccountName        string   `json:"accountName"`
	ModelNames         []string `json:"modelNames"`
	State              string   `json:"state"`
	OpenedAt           string   `json:"openedAt"`
	ResolvedAt         string   `json:"resolvedAt,omitempty"`
	OpenedSnapshotAt   string   `json:"openedSnapshotAt"`
	ResolvedSnapshotAt string   `json:"resolvedSnapshotAt,omitempty"`
	LastBalanceUSD     *string  `json:"lastBalanceUsd,omitempty"`
	LastSnapshotAt     string   `json:"lastSnapshotAt,omitempty"`
	LastEvalAt         string   `json:"lastEvalAt,omitempty"`
	LastReasonCode     string   `json:"lastReasonCode"`
	NotifyReasonCode   string   `json:"notifyReasonCode,omitempty"`
}

type NotificationDelivery struct {
	ID            int64  `json:"id"`
	RuleID        int64  `json:"ruleId"`
	RuleName      string `json:"ruleName"`
	RuleVersion   int    `json:"ruleVersion"`
	RecipientID   int64  `json:"recipientId"`
	RecipientName string `json:"recipientName"`
	Channel       string `json:"channel"`
	TargetID      int64  `json:"targetId"`
	TargetName    string `json:"targetName"`
	IssueID       int64  `json:"issueId"`
	AccountID     int64  `json:"accountId"`
	AccountName   string `json:"accountName"`
	Kind          string `json:"kind"`
	Cycle         int    `json:"cycle"`
	Status        string `json:"status"`
	ReasonCode    string `json:"reasonCode,omitempty"`
	ErrorCode     string `json:"errorCode,omitempty"`
	UpstreamCode  string `json:"upstreamCode,omitempty"`
	MessageID     string `json:"messageId,omitempty"`
	Content       string `json:"content"`
	CreatedAt     string `json:"createdAt"`
	SentAt        string `json:"sentAt,omitempty"`
	LastAttemptAt string `json:"lastAttemptAt,omitempty"`
	AttemptCount  int    `json:"attemptCount"`
}

// NotificationDeliveryRow adds internal fields used by the delivery worker.
type NotificationDeliveryRow struct {
	NotificationDelivery
	BindingID    int64
	OnboardingID int64
	SubjectID    string `json:"-"`
}

type NotificationAttempt struct {
	ID             int64  `json:"id"`
	NotificationID int64  `json:"notificationId"`
	AttemptNo      int    `json:"attemptNo"`
	Status         string `json:"status"`
	StartedAt      string `json:"startedAt"`
	FinishedAt     string `json:"finishedAt,omitempty"`
	ErrorCode      string `json:"errorCode,omitempty"`
	UpstreamCode   string `json:"upstreamCode,omitempty"`
	MessageID      string `json:"messageId,omitempty"`
	DurationMS     int64  `json:"durationMs"`
	QQDeliveryID   int64  `json:"qqDeliveryId,omitempty"`
}

type NotificationFact struct {
	ID           int64           `json:"id"`
	Type         string          `json:"type"`
	TypeVersion  int             `json:"typeVersion"`
	RuleID       int64           `json:"ruleId"`
	OnboardingID int64           `json:"onboardingId"`
	IssueID      int64           `json:"issueId"`
	AccountID    int64           `json:"accountId"`
	SnapshotAt   string          `json:"snapshotAt"`
	RecordedAt   string          `json:"recordedAt"`
	Payload      json.RawMessage `json:"payload"`
}

type NotificationOverview struct {
	RuleCount        int  `json:"ruleCount"`
	EnabledRuleCount int  `json:"enabledRuleCount"`
	RecipientCount   int  `json:"recipientCount"`
	ActiveIssueCount int  `json:"activeIssueCount"`
	PendingCount     int  `json:"pendingCount"`
	FailedCount      int  `json:"failedCount"`
	UnknownCount     int  `json:"unknownCount"`
	QQReady          bool `json:"qqReady"`
}

type NotificationList[T any] struct {
	Items []T `json:"-"`
	Total int `json:"total"`
}

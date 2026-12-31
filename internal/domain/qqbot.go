package domain

import "encoding/json"

// QQ 官方机器人能力接入（FR-QQ-001~008 / DEC-055）。
// 本文件只放共享类型与稳定错误码；HTTP/QQ 传输细节留在 internal/qqbot。
const (
	QQBotTargetC2C   = "c2c"
	QQBotTargetGroup = "group"

	QQBotTargetSourceManual = "manual"
	QQBotTargetSourceEvent  = "event"

	QQBotDeliverySent    = "sent"
	QQBotDeliveryFailed  = "failed"
	QQBotDeliveryUnknown = "unknown"

	QQBotDeliveryKindManual = "manual"

	QQBotMaxAppIDRunes       = 128
	QQBotMaxAppSecretRunes   = 256
	QQBotMaxCallbackURLRunes = 512
	QQBotMaxOpenIDRunes      = 256
	QQBotMaxTargetNameRunes  = 200
	QQBotMaxMessageRunes     = 2000
	QQBotDefaultListLimit    = 100
	QQBotMaxListLimit        = 200

	QQBotRetentionDaysDefault = 30
	QQBotRetentionDaysMin     = 1
	QQBotRetentionDaysMax     = 3650
)

// QQ 机器人稳定错误码（docs/10 §5.1）。
const (
	CodeInvalidQQBotSettings          = "invalid_qqbot_settings"
	CodeQQBotNotConfigured            = "qqbot_not_configured"
	CodeQQBotCredentialsInvalid       = "qqbot_credentials_invalid"
	CodeQQBotUpstreamUnavailable      = "qqbot_upstream_unavailable"
	CodeInvalidQQBotTarget            = "invalid_qqbot_target"
	CodeQQBotTargetNotFound           = "qqbot_target_not_found"
	CodeQQBotTargetDisabled           = "qqbot_target_disabled"
	CodeInvalidQQBotMessage           = "invalid_qqbot_message"
	CodeQQBotSendFailed               = "qqbot_send_failed"
	CodeQQBotSendUnknown              = "qqbot_send_unknown"
	CodeQQBotCallbackVerificationFail = "qqbot_callback_verification_failed"
	CodeQQBotEventNotFound            = "qqbot_event_not_found"
)

// QQBotSettings 是管理 API 返回的机器人设置；AppSecret 只写不回显。
type QQBotSettings struct {
	Enabled      bool   `json:"enabled"`
	AppID        string `json:"appId"`
	HasAppSecret bool   `json:"hasAppSecret"`
	CallbackURL  string `json:"callbackUrl"`
	UpdatedAt    string `json:"updatedAt,omitempty"`
}

// QQBotCredentials 是服务端内部使用的完整凭证；不得进入 API 响应或日志。
type QQBotCredentials struct {
	Enabled     bool
	AppID       string
	AppSecret   string
	CallbackURL string
}

// QQBotTarget 是单聊用户或群聊目标；openid 为官方应用维度标识。
type QQBotTarget struct {
	ID          int64  `json:"id"`
	Type        string `json:"type"`
	OpenID      string `json:"openid"`
	Name        string `json:"name"`
	Enabled     bool   `json:"enabled"`
	Source      string `json:"source"`
	LastEventAt string `json:"lastEventAt,omitempty"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

// QQBotEvent 是已验签入站事件。Payload 仅在详情 API 返回，列表为空。
type QQBotEvent struct {
	ID          int64           `json:"id"`
	EventID     string          `json:"eventId"`
	EventType   string          `json:"eventType"`
	MessageID   string          `json:"messageId,omitempty"`
	UserOpenID  string          `json:"userOpenid,omitempty"`
	GroupOpenID string          `json:"groupOpenid,omitempty"`
	Content     string          `json:"content,omitempty"`
	OccurredAt  string          `json:"occurredAt,omitempty"`
	ReceivedAt  string          `json:"receivedAt"`
	Payload     json.RawMessage `json:"payload,omitempty"`
}

// QQBotTargetCandidate 是由入站事件推导出的目标；用于自动登记，不覆盖人工名称/启停。
type QQBotTargetCandidate struct {
	Type   string
	OpenID string
	Name   string
}

// QQBotDelivery 是一次文本发送尝试的记录；status=sent/failed/unknown。
type QQBotDelivery struct {
	ID           int64  `json:"id"`
	TargetID     int64  `json:"targetId"`
	TargetType   string `json:"targetType"`
	OpenID       string `json:"openid"`
	TargetName   string `json:"targetName"`
	Kind         string `json:"kind"`
	Content      string `json:"content"`
	Status       string `json:"status"`
	ErrorCode    string `json:"errorCode,omitempty"`
	UpstreamCode string `json:"upstreamCode,omitempty"`
	ErrorMessage string `json:"errorMessage,omitempty"`
	MessageID    string `json:"messageId,omitempty"`
	CreatedAt    string `json:"createdAt"`
	SentAt       string `json:"sentAt,omitempty"`
	DurationMS   int64  `json:"durationMs"`
}

// QQBotOverview 是管理台首屏的只读概览；不触发 QQ 网络请求。
type QQBotOverview struct {
	Configured              bool   `json:"configured"`
	Enabled                 bool   `json:"enabled"`
	AppID                   string `json:"appId"`
	HasAppSecret            bool   `json:"hasAppSecret"`
	CallbackURL             string `json:"callbackUrl"`
	CallbackListenerEnabled bool   `json:"callbackListenerEnabled"`
	CallbackPath            string `json:"callbackPath"`
	TargetCount             int    `json:"targetCount"`
	EventCount              int    `json:"eventCount"`
	DeliveryCount           int    `json:"deliveryCount"`
	FailedDeliveryCount     int    `json:"failedDeliveryCount"`
	UnknownDeliveryCount    int    `json:"unknownDeliveryCount"`
	LastEventAt             string `json:"lastEventAt,omitempty"`
	LastDeliveryAt          string `json:"lastDeliveryAt,omitempty"`
	LastDeliveryStatus      string `json:"lastDeliveryStatus,omitempty"`
	LastDeliveryErrorCode   string `json:"lastDeliveryErrorCode,omitempty"`
}

// QQBotStats 是本地库聚合；未知/空库返回真实 0 与空串。
type QQBotStats struct {
	TargetCount           int
	EventCount            int
	DeliveryCount         int
	FailedDeliveryCount   int
	UnknownDeliveryCount  int
	LastEventAt           string
	LastDeliveryAt        string
	LastDeliveryStatus    string
	LastDeliveryErrorCode string
}

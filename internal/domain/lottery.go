package domain

import "strings"

// 每日消费抽奖与 QQ 邮箱验证绑定（FR-LOTTERY-001~008 / DEC-060）。
const (
	LotteryChannelQQ             = "qq"
	LotteryDrawPending           = "pending"
	LotteryDrawCredited          = "credited"
	LotteryDrawFailed            = "failed"
	LotteryDrawUnknown           = "unknown"
	LotteryDrawNoPrize           = "no_prize"
	LotteryCodeTTLMinutes        = 5
	LotteryResendCooldownSeconds = 60
	LotteryMaxSendsPerHour       = 5
	LotteryMaxVerifyAttempts     = 5
	LotteryDefaultSMTPServerPort = 465
	LotteryMaxEmailRunes         = 320
	LotteryMaxConfigTextRunes    = 512
	LotteryMaxPasswordRunes      = 512
	LotteryMaxUsernameRunes      = 255
	LotteryMaxFromNameRunes      = 200
	LotteryMaxReasonRunes        = 300
	LotteryDrawsDefaultLimit     = 50
	LotteryDrawsMaxLimit         = 200
	LotteryCommandPending        = "pending"
	LotteryCommandSending        = "sending"
	LotteryCommandDone           = "done"
	LotteryCommandFailed         = "failed"
	LotteryCommandUnknown        = "unknown"
	LotteryCommandKindBind       = "bind_email"
	LotteryCommandKindVerify     = "verify_email"
	LotteryCommandKindDraw       = "draw"
	LotteryCommandKindRules      = "rules"
	LotteryCommandKindRecords    = "records"
	LotteryDeliveryKindReply     = "lottery_reply"
)

const (
	CodeInvalidLotterySettings = "invalid_lottery_settings"
	CodeLotteryNotConfigured   = "lottery_not_configured"
)

// LotterySettings 是管理 API 可读的配置；secret 只以 has* 表示。
type LotterySettings struct {
	Enabled            bool   `json:"enabled"`
	Sub2APIBaseURL     string `json:"sub2apiBaseUrl"`
	HasSub2APIAdminKey bool   `json:"hasSub2apiAdminKey"`
	SMTPEnabled        bool   `json:"smtpEnabled"`
	SMTPHost           string `json:"smtpHost"`
	SMTPPort           int    `json:"smtpPort"`
	SMTPUsername       string `json:"smtpUsername"`
	SMTPFrom           string `json:"smtpFrom"`
	SMTPFromName       string `json:"smtpFromName"`
	SMTPUseTLS         bool   `json:"smtpUseTls"`
	HasSMTPPassword    bool   `json:"hasSmtpPassword"`
	MinUsageDaily      string `json:"minUsageDaily"`
	PayoutRatioPercent string `json:"payoutRatioPercent"`
	MultiplierMin      string `json:"multiplierMin"`
	MultiplierMax      string `json:"multiplierMax"`
	MaxReward          string `json:"maxReward"`
	DailyBudget        string `json:"dailyBudget"`
	UpdatedAt          string `json:"updatedAt,omitempty"`
	// PayoutRatio is the normalized decimal ratio (0.03) used internally; never serialized.
	PayoutRatio string `json:"-"`
}

// LotterySettingsInput 允许省略 secret 保留原值；clear 显式清除。
type LotterySettingsInput struct {
	Enabled              bool    `json:"enabled"`
	Sub2APIBaseURL       string  `json:"sub2apiBaseUrl"`
	Sub2APIAdminKey      *string `json:"sub2apiAdminKey"`
	ClearSub2APIAdminKey bool    `json:"clearSub2apiAdminKey"`
	SMTPEnabled          bool    `json:"smtpEnabled"`
	SMTPHost             string  `json:"smtpHost"`
	SMTPPort             int     `json:"smtpPort"`
	SMTPUsername         string  `json:"smtpUsername"`
	SMTPPassword         *string `json:"smtpPassword"`
	ClearSMTPPassword    bool    `json:"clearSmtpPassword"`
	SMTPFrom             string  `json:"smtpFrom"`
	SMTPFromName         string  `json:"smtpFromName"`
	SMTPUseTLS           bool    `json:"smtpUseTls"`
	MinUsageDaily        string  `json:"minUsageDaily"`
	PayoutRatioPercent   string  `json:"payoutRatioPercent"`
	MultiplierMin        string  `json:"multiplierMin"`
	MultiplierMax        string  `json:"multiplierMax"`
	MaxReward            string  `json:"maxReward"`
	DailyBudget          string  `json:"dailyBudget"`
}

// LotteryInternalSettings 仅供进程内使用，含解密后的密钥；永不序列化/记日志。
type LotteryInternalSettings struct {
	LotterySettings
	Sub2APIAdminKey string
	SMTPPassword    string
}

type LotteryBinding struct {
	ID             int64  `json:"id"`
	Channel        string `json:"channel"`
	ExternalUserID string `json:"externalUserId"`
	Email          string `json:"email"`
	VerifiedAt     string `json:"verifiedAt"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

type LotteryVerification struct {
	ID             int64
	Channel        string
	ExternalUserID string
	Email          string
	CodeSalt       string
	CodeHash       string
	Attempts       int
	ExpiresAt      string
	CreatedAt      string
	UpdatedAt      string
}

type LotteryDraw struct {
	ID               int64  `json:"id"`
	Channel          string `json:"channel"`
	ExternalUserID   string `json:"externalUserId"`
	Email            string `json:"email"`
	PlatformUserID   int64  `json:"platformUserId"`
	DrawDate         string `json:"drawDate"`
	UsageWindowStart string `json:"usageWindowStart"`
	UsageWindowEnd   string `json:"usageWindowEnd"`
	EligibleUsage    string `json:"eligibleUsageUsd"`
	PayoutRatio      string `json:"payoutRatio"`
	Multiplier       string `json:"multiplier"`
	RewardAmount     string `json:"rewardUsd"`
	Status           string `json:"status"`
	IdempotencyKey   string `json:"idempotencyKey"`
	FailureReason    string `json:"failureReason,omitempty"`
	CreatedAt        string `json:"createdAt"`
	CreditedAt       string `json:"creditedAt,omitempty"`
	UpdatedAt        string `json:"updatedAt"`
}

type QQBotCommandJob struct {
	ID               int64  `json:"id"`
	EventID          string `json:"eventId"`
	TargetType       string `json:"targetType"`
	OpenID           string `json:"openid"`
	InboundMessageID string `json:"inboundMessageId"`
	UserOpenID       string `json:"userOpenid"`
	Content          string `json:"content"`
	Status           string `json:"status"`
	ResponseText     string `json:"responseText,omitempty"`
	ResultCode       string `json:"resultCode,omitempty"`
	ErrorMessage     string `json:"errorMessage,omitempty"`
	CreatedAt        string `json:"createdAt"`
	FinishedAt       string `json:"finishedAt,omitempty"`
}

// ParsedQQCommand 是一次入站消息解析出的受支持命令。
type ParsedQQCommand struct {
	Kind     string
	Argument string
}

// ParseQQBotCommand 只识别明确的邮箱/抽奖命令，避免普通聊天被误入队。
func ParseQQBotCommand(raw string) (ParsedQQCommand, bool) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ParsedQQCommand{}, false
	}
	lower := strings.ToLower(text)
	fields := strings.Fields(text)
	head := strings.ToLower(fields[0])
	rest := strings.TrimSpace(text[len(fields[0]):])
	switch head {
	case "/绑定", "/bind":
		if len(fields) >= 2 {
			return ParsedQQCommand{Kind: LotteryCommandKindBind, Argument: rest}, true
		}
	case "绑定邮箱":
		if rest != "" {
			return ParsedQQCommand{Kind: LotteryCommandKindBind, Argument: rest}, true
		}
	}
	switch {
	case lower == "/验证" || lower == "/verify" || lower == "验证码":
		return ParsedQQCommand{Kind: LotteryCommandKindVerify}, true
	case (head == "/验证" || head == "/verify" || head == "验证码") && len(fields) >= 2:
		return ParsedQQCommand{Kind: LotteryCommandKindVerify, Argument: rest}, true
	case len(fields) == 1 && len(text) == 6 && isSixDigits(text):
		// Pending binding: a bare 6-digit OTP completes verification, matching the reference.
		return ParsedQQCommand{Kind: LotteryCommandKindVerify, Argument: text}, true
	case lower == "/抽奖" || lower == "抽奖" || lower == "我要抽奖" || lower == "参与抽奖" || lower == "开始抽奖" || lower == "lottery":
		return ParsedQQCommand{Kind: LotteryCommandKindDraw}, true
	case lower == "/抽奖规则" || lower == "抽奖规则" || lower == "lotteryrules":
		return ParsedQQCommand{Kind: LotteryCommandKindRules}, true
	case lower == "/抽奖记录" || lower == "抽奖记录" || lower == "lotteryrecords":
		return ParsedQQCommand{Kind: LotteryCommandKindRecords}, true
	}
	return ParsedQQCommand{}, false
}

func isSixDigits(v string) bool {
	for i := 0; i < len(v); i++ {
		if v[i] < '0' || v[i] > '9' {
			return false
		}
	}
	return true
}

package domain

// 探测调度归属（FR-POOL-038 / DEC-014）：
//   - first：从未验证的组合，归独立首探队列调度；
//   - active：首探已给出结论（通过、明确失败或尝试次数用尽），归主动探测调度复审与恢复。
const (
	ProbeOwnerFirst  = "first"
	ProbeOwnerActive = "active"
)

// ProbeAccountBudgetPolicy 是 FR-POOL-050/051 的账号预算与同站点互借策略。
// 默认开启：每个启用账号拥有自己的 perMinute/perHour 基础额度，站点只保留
// 可选的上游保护总闸（SiteCap*=0 表示随启用账号数自动增长）。
type ProbeAccountBudgetPolicy struct {
	Enabled              bool `json:"enabled"`
	PerMinute            int  `json:"perMinute"`
	PerHour              int  `json:"perHour"`
	SiteCapPerMinute     int  `json:"siteCapPerMinute"`
	SiteCapPerHour       int  `json:"siteCapPerHour"`
	LendingEnabled       bool `json:"lendingEnabled"`
	ReserveWindowMinutes int  `json:"reserveWindowMinutes"`
	FirstReservePercent  int  `json:"firstReservePercent"`
}

// ProbeSchedulingPolicy 是 FR-POOL-052/053 的错峰、提前与失败重试自适应策略。
type ProbeSchedulingPolicy struct {
	StaggerEnabled        bool `json:"staggerEnabled"`
	RevisitSafetyMinutes  int  `json:"revisitSafetyMinutes"`
	LookaheadHours        int  `json:"lookaheadHours"`
	AdaptiveRetryEnabled  bool `json:"adaptiveRetryEnabled"`
	PriorityRecentUseDays int  `json:"priorityRecentUseDays"`
	FirstOnboardingBatch  int  `json:"firstOnboardingBatch"`
	// PriorityTargets 每行一个 `tokenId|model|protocol`；保持 string 让 ProbeSettings 可比较。
	PriorityTargets string `json:"priorityTargets"`
}

// 首探队列行状态（model_pool_first_queue.status）。
const (
	FirstQueuePending = "pending"
	FirstQueueDone    = "done"
	FirstQueueFailed  = "failed"
	FirstQueueExpired = "expired"
)

// ProbeSettings 是全局探测策略（FR-POOL-038/039；DEC-014）。
// 首探队列的参数与主动探测完全独立：两条队列各有自己的预算、租约、并发与超时。
type ProbeSettings struct {
	// TrafficDelayMinutes 是主动探测的流量延迟窗口（分钟），按 (Key, 模型) 粒度生效；
	// 0 表示关闭延迟。该 Key 的 trafficFreshMinutes 不再参与调度。
	TrafficDelayMinutes int `json:"trafficDelayMinutes"`

	// FirstEnabled 关闭后首探队列不再发探测（已有队列行与证据保留）。
	FirstEnabled bool `json:"firstEnabled"`
	// FirstIntervalSeconds 是首探队列的扫描节拍（秒）。
	FirstIntervalSeconds int `json:"firstIntervalSeconds"`
	// FirstConcurrency 是首探队列的进程内并发。
	FirstConcurrency int `json:"firstConcurrency"`
	// FirstTimeoutSeconds 是首探单次访问超时（秒）。
	FirstTimeoutSeconds int `json:"firstTimeoutSeconds"`
	// FirstSiteRatePerMinute / FirstSiteRatePerHour 是首探自己的站点同源上限。
	FirstSiteRatePerMinute int `json:"firstSiteRatePerMinute"`
	FirstSiteRatePerHour   int `json:"firstSiteRatePerHour"`
	// FirstKeyDailyLimit 是每 Key 每业务日的首探上限；0 = 不限。
	FirstKeyDailyLimit int `json:"firstKeyDailyLimit"`
	// FirstQueueTTLHours 是队列行有效期（小时）。
	FirstQueueTTLHours int `json:"firstQueueTtlHours"`
	// FirstMaxAttempts 是每对最多尝试次数（仅账号类与传输类结果重试）。
	FirstMaxAttempts int `json:"firstMaxAttempts"`
	// FirstRetryDelayMinutes 是首探失败后的重试间隔（分钟）。
	FirstRetryDelayMinutes int `json:"firstRetryDelayMinutes"`
	// FirstMaxOutputTokens 是首探挑战请求的输出上限。
	FirstMaxOutputTokens int `json:"firstMaxOutputTokens"`
	// FirstValidityHours 是首探通过后的健康证据有效期（小时）。
	FirstValidityHours int `json:"firstValidityHours"`

	// ActiveEnabled 关闭后主动探测 worker 不再规划/执行任何探针（含定向人工复测），
	// 但既有维护（Maintain）与清理仍照常执行；关闭后不出网探测。
	ActiveEnabled bool `json:"activeEnabled"`
	// ActiveIntervalSeconds 是主动探测循环的扫描节拍（秒）；每轮结束后按当前值新建 timer。
	ActiveIntervalSeconds int `json:"activeIntervalSeconds"`
	// ActiveConcurrency 是主动探测一轮内的进程内并发上限。
	ActiveConcurrency int `json:"activeConcurrency"`
	// ActiveTimeoutSeconds 是主动探测单次访问超时（秒）。
	ActiveTimeoutSeconds int `json:"activeTimeoutSeconds"`
	// ActiveSiteRatePerMinute / ActiveSiteRatePerHour 是主动探测（非 manual 档）的站点同源上限。
	ActiveSiteRatePerMinute int `json:"activeSiteRatePerMinute"`
	ActiveSiteRatePerHour   int `json:"activeSiteRatePerHour"`
	// ActiveValidityHours 是主动探测通过后的健康证据有效期（小时）；
	// 真实成功流量续期同一 (Key, 模型, 协议) 的 passed 行也使用这个全局值。
	// per-key 的 probeValidityHours 仍保存/展示，但不再驱动调度。
	// FR-POOL-048：该字段只作为文本类的旧配置来源；图像类取 ImagePolicy 的独立值。
	ActiveValidityHours int `json:"activeValidityHours"`

	// ImagePolicy 是图像类（FR-POOL-048）独立探测策略。缺失时按默认图像策略
	// 读取，不受旧的 activeValidityHours 覆盖。
	ImagePolicy ProbeClassPolicy `json:"imagePolicy"`
	// TextHot 是文本类真实流量分层的独立开关（FR-POOL-049）；默认关闭。
	TextHot ProbeHotPolicy `json:"textHot"`

	// AccountBudget 是账号预算/互借策略（FR-POOL-050/051）。
	AccountBudget ProbeAccountBudgetPolicy `json:"accountBudget"`
	// Scheduling 是错峰/提前/失败重试自适应策略（FR-POOL-052/053）。
	Scheduling ProbeSchedulingPolicy `json:"scheduling"`
}

// 探测策略的取值范围（FR-POOL-038 参数表）。越界由管理面明确拒绝（invalid_probe_settings）。
const (
	ProbeTrafficDelayMin = 0
	ProbeTrafficDelayMax = 1440

	ProbeFirstIntervalMin = 1
	ProbeFirstIntervalMax = 60

	ProbeFirstConcurrencyMin = 1
	ProbeFirstConcurrencyMax = 8

	ProbeFirstTimeoutMin = 5
	ProbeFirstTimeoutMax = 120

	ProbeFirstRatePerMinuteMin = 1
	ProbeFirstRatePerMinuteMax = 60

	ProbeFirstRatePerHourMin = 1
	ProbeFirstRatePerHourMax = 1000

	ProbeFirstKeyDailyLimitMax = 100000

	ProbeFirstQueueTTLMin = 1
	ProbeFirstQueueTTLMax = 168

	ProbeFirstMaxAttemptsMin = 1
	ProbeFirstMaxAttemptsMax = 10

	ProbeFirstRetryDelayMin = 1
	ProbeFirstRetryDelayMax = 1440

	ProbeFirstMaxOutputTokensMin = 8
	ProbeFirstMaxOutputTokensMax = 256

	ProbeFirstValidityMin = 1
	ProbeFirstValidityMax = 720

	ProbeActiveIntervalMin = 1
	ProbeActiveIntervalMax = 300

	ProbeActiveConcurrencyMin = 1
	ProbeActiveConcurrencyMax = 16

	ProbeActiveTimeoutMin = 5
	ProbeActiveTimeoutMax = 120

	ProbeActiveRatePerMinuteMin = 1
	ProbeActiveRatePerMinuteMax = 60

	ProbeActiveRatePerHourMin = 1
	ProbeActiveRatePerHourMax = 1000

	ProbeActiveValidityMin = 1
	ProbeActiveValidityMax = 720

	// FR-POOL-050/051/052/053 新策略边界。
	ProbeAccountPerMinuteMin       = 1
	ProbeAccountPerMinuteMax       = 60
	ProbeAccountPerHourMin         = 1
	ProbeAccountPerHourMax         = 1000
	ProbeAccountSiteCapMinuteMin   = 0
	ProbeAccountSiteCapMinuteMax   = 600
	ProbeAccountSiteCapHourMin     = 0
	ProbeAccountSiteCapHourMax     = 10000
	ProbeAccountReserveWindowMin   = 1
	ProbeAccountReserveWindowMax   = 1440
	ProbeAccountFirstReservePctMin = 0
	ProbeAccountFirstReservePctMax = 100
	ProbeSchedulingSafetyMin       = 0
	ProbeSchedulingSafetyMax       = 1440
	ProbeSchedulingLookaheadMin    = 0
	ProbeSchedulingLookaheadMax    = 72
	ProbeSchedulingRecentUseMin    = 0
	ProbeSchedulingRecentUseMax    = 90
	ProbeSchedulingOnboardingMin   = 0
	ProbeSchedulingOnboardingMax   = 50
	ProbeSchedulingTargetsMaxLines = 100
	ProbeSchedulingTargetMaxLength = 512
)

// DefaultProbeSettings 是未保存任何设置时的默认值。
func DefaultProbeSettings() ProbeSettings {
	return ProbeSettings{
		TrafficDelayMinutes:     10,
		FirstEnabled:            true,
		FirstIntervalSeconds:    2,
		FirstConcurrency:        2,
		FirstTimeoutSeconds:     45,
		FirstSiteRatePerMinute:  4,
		FirstSiteRatePerHour:    60,
		FirstKeyDailyLimit:      0,
		FirstQueueTTLHours:      24,
		FirstMaxAttempts:        3,
		FirstRetryDelayMinutes:  10,
		FirstMaxOutputTokens:    32,
		FirstValidityHours:      24,
		ActiveEnabled:           true,
		ActiveIntervalSeconds:   15,
		ActiveConcurrency:       3,
		ActiveTimeoutSeconds:    45,
		ActiveSiteRatePerMinute: 2,
		ActiveSiteRatePerHour:   30,
		ActiveValidityHours:     24,
		ImagePolicy:             DefaultImageProbePolicy(),
		TextHot:                 DefaultProbeHotPolicy(),
		AccountBudget: ProbeAccountBudgetPolicy{
			Enabled:              true,
			PerMinute:            4,
			PerHour:              60,
			SiteCapPerMinute:     0,
			SiteCapPerHour:       0,
			LendingEnabled:       true,
			ReserveWindowMinutes: 60,
			FirstReservePercent:  10,
		},
		Scheduling: ProbeSchedulingPolicy{
			StaggerEnabled:        true,
			RevisitSafetyMinutes:  120,
			LookaheadHours:        6,
			AdaptiveRetryEnabled:  true,
			PriorityRecentUseDays: 7,
			FirstOnboardingBatch:  1,
			PriorityTargets:       "",
		},
	}
}

// 说明：这里刻意不提供"零值补默认"的 Normalize——`trafficDelayMinutes=0`（关闭延迟）、
// `firstKeyDailyLimit=0`（不限）与 `firstEnabled=false` 都是显式取值，保存后必须原样读回；
// 未保存过设置时由持久层直接返回 DefaultProbeSettings()。

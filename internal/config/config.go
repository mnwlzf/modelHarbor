// Package config 读取并校验环境变量；非法配置直接拒绝启动（NFR-REL-008）。
package config

import (
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	_ "time/tzdata" // 保证最小镜像也能解析 IANA 时区

	"modelharbor/internal/domain"
)

type Config struct {
	Address        string
	DataDir        string
	AdminToken     string
	BusinessZone   string
	Location       *time.Location
	LogLevel       slog.Level
	DisableWorkers bool

	SSEMaxLineBytes      int64
	SSEMaxEventBytes     int64
	SSEMaxEventLines     int
	AllowPaidServerTools bool

	ProbeEventRetentionHours    int
	ProbeDecisionRetentionHours int
	ProbePruneIntervalMinutes   int
	RequestLogRetentionDays     int

	// M2 上游账单对账采集节拍（MH-SPEC-07 FR-BILL-003/007）。默认值即规格值；
	// 环境变量只用于测试与运维调优，见 MH-SPEC-09 环境变量表。
	BillingTickInterval         time.Duration
	BillingFirstReadDelay       time.Duration
	BillingPageInterval         time.Duration
	BillingPageJitter           time.Duration
	BillingRoundInterval        time.Duration
	BillingAccountBudgetPerHour int
	BillingOriginBudgetPerHour  int
	// FR-BILL-003 / DEC-061：账号日任务（billing_day_tasks）开关与生命周期默认值。
	// 关闭时回退旧的模型级任务路径，便于升级回滚。
	BillingDayTasks               bool
	BillingTaskRetentionDays      int
	BillingStaleInProgressMinutes int
	BillingDayClosingGraceMinutes int

	// models.dev 标准价目录定时同步（与请求路径无关；只在后台 worker 中访问公开目录）。
	ModelsDevURL          string
	ModelsDevSyncInterval time.Duration
	ModelsDevTimeout      time.Duration

	// FR-QQ-002/006（DEC-055）：QQ 官方机器人回调独立监听与事件/发送记录留存。
	// 回调监听为空即关闭；API 地址默认官方，测试/代理可覆盖；凭证存管理台 Vault，不走环境变量。
	QQBotAddress       string
	QQBotAPIBase       string
	QQBotRetentionDays int
}

// BillingSchedule returns the environment-backed startup settings; a persisted
// override is resolved separately by the caller.
func (cfg Config) BillingSchedule() domain.BillingSchedule {
	return domain.BillingSchedule{
		FirstReadDelaySeconds: int(cfg.BillingFirstReadDelay / time.Second),
		PageIntervalSeconds:   int(cfg.BillingPageInterval / time.Second),
		JitterSeconds:         int(cfg.BillingPageJitter / time.Second),
		RoundIntervalSeconds:  int(cfg.BillingRoundInterval / time.Second),
		AccountBudgetPerHour:  cfg.BillingAccountBudgetPerHour,
		OriginBudgetPerHour:   cfg.BillingOriginBudgetPerHour,
	}
}

const (
	MaxRequestBodyBytes = 32 << 20  // 32 MiB（FR-PROTO-005 / FR-RT-029）
	MaxResponseBytes    = 64 << 20  // 64 MiB
	MaxSSEBytes         = 512 << 20 // 512 MiB
)

func Load() (Config, error) {
	schedule := domain.DefaultBillingSchedule()
	cfg := Config{
		Address:                       envOr("MODELHARBOR_ADDRESS", "127.0.0.1:18080"),
		DataDir:                       envOr("MODELHARBOR_DATA_DIR", "./data"),
		AdminToken:                    os.Getenv("MODELHARBOR_ADMIN_TOKEN"),
		BusinessZone:                  envOr("MODELHARBOR_BUSINESS_ZONE", "Asia/Shanghai"),
		LogLevel:                      slog.LevelInfo,
		SSEMaxLineBytes:               256 << 20,
		SSEMaxEventBytes:              256 << 20,
		SSEMaxEventLines:              4096,
		ProbeEventRetentionHours:      168,
		ProbeDecisionRetentionHours:   168,
		ProbePruneIntervalMinutes:     60,
		RequestLogRetentionDays:       domain.RequestLogRetentionDaysDefault,
		BillingTickInterval:           10 * time.Second,
		BillingFirstReadDelay:         time.Duration(schedule.FirstReadDelaySeconds) * time.Second,
		BillingPageInterval:           time.Duration(schedule.PageIntervalSeconds) * time.Second,
		BillingPageJitter:             time.Duration(schedule.JitterSeconds) * time.Second,
		BillingRoundInterval:          time.Duration(schedule.RoundIntervalSeconds) * time.Second,
		BillingAccountBudgetPerHour:   schedule.AccountBudgetPerHour,
		BillingOriginBudgetPerHour:    schedule.OriginBudgetPerHour,
		BillingDayTasks:               true,
		BillingTaskRetentionDays:      7,
		BillingStaleInProgressMinutes: 60,
		BillingDayClosingGraceMinutes: 30,
		ModelsDevURL:                  "https://models.dev/api.json",
		ModelsDevSyncInterval:         6 * time.Hour,
		ModelsDevTimeout:              30 * time.Second,
		QQBotAPIBase:                  "https://api.bot.qq.com",
		QQBotRetentionDays:            domain.QQBotRetentionDaysDefault,
	}
	if _, _, err := net.SplitHostPort(cfg.Address); err != nil {
		return cfg, fmt.Errorf("MODELHARBOR_ADDRESS must be host:port: %w", err)
	}
	if cfg.BusinessZone == "Local" {
		return cfg, fmt.Errorf("MODELHARBOR_BUSINESS_ZONE must be an IANA zone, not Local")
	}
	loc, err := time.LoadLocation(cfg.BusinessZone)
	if err != nil {
		return cfg, fmt.Errorf("invalid MODELHARBOR_BUSINESS_ZONE %q: %w", cfg.BusinessZone, err)
	}
	cfg.Location = loc

	if raw := os.Getenv("MODELHARBOR_LOG_LEVEL"); raw != "" {
		var level slog.Level
		if err := level.UnmarshalText([]byte(strings.TrimSpace(raw))); err != nil {
			return cfg, fmt.Errorf("invalid MODELHARBOR_LOG_LEVEL %q (DEBUG/INFO/WARN/ERROR)", raw)
		}
		cfg.LogLevel = level
	}
	if raw := os.Getenv("MODELHARBOR_DISABLE_WORKERS"); raw != "" {
		v, err := parseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("MODELHARBOR_DISABLE_WORKERS: %w", err)
		}
		cfg.DisableWorkers = v
	}
	if raw := os.Getenv("MODELHARBOR_BILLING_DAY_TASKS"); raw != "" {
		v, err := parseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("MODELHARBOR_BILLING_DAY_TASKS: %w", err)
		}
		cfg.BillingDayTasks = v
	}
	if raw := os.Getenv("MODELHARBOR_BILLING_TASK_RETENTION_DAYS"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 365 {
			return cfg, fmt.Errorf("MODELHARBOR_BILLING_TASK_RETENTION_DAYS must be an integer between 1 and 365")
		}
		cfg.BillingTaskRetentionDays = v
	}
	if raw := os.Getenv("MODELHARBOR_BILLING_STALE_IN_PROGRESS_MINUTES"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 1440 {
			return cfg, fmt.Errorf("MODELHARBOR_BILLING_STALE_IN_PROGRESS_MINUTES must be an integer between 1 and 1440")
		}
		cfg.BillingStaleInProgressMinutes = v
	}
	if raw := os.Getenv("MODELHARBOR_BILLING_DAY_CLOSING_GRACE_MINUTES"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 120 {
			return cfg, fmt.Errorf("MODELHARBOR_BILLING_DAY_CLOSING_GRACE_MINUTES must be an integer between 1 and 120")
		}
		cfg.BillingDayClosingGraceMinutes = v
	}
	if raw := os.Getenv("MODELHARBOR_ALLOW_PAID_SERVER_TOOLS"); raw != "" {
		v, err := parseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("MODELHARBOR_ALLOW_PAID_SERVER_TOOLS: %w", err)
		}
		cfg.AllowPaidServerTools = v
	}
	if raw := os.Getenv("MODELHARBOR_SSE_MAX_LINE_BYTES"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 1<<20 {
			return cfg, fmt.Errorf("MODELHARBOR_SSE_MAX_LINE_BYTES must be an integer >= 1 MiB")
		}
		cfg.SSEMaxLineBytes = v
		cfg.SSEMaxEventBytes = v
	}
	if raw := os.Getenv("MODELHARBOR_SSE_EVENT_MAX_BYTES"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 1<<20 {
			return cfg, fmt.Errorf("MODELHARBOR_SSE_EVENT_MAX_BYTES must be an integer >= 1 MiB")
		}
		cfg.SSEMaxEventBytes = v
	}
	if raw := os.Getenv("MODELHARBOR_SSE_EVENT_MAX_LINES"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			return cfg, fmt.Errorf("MODELHARBOR_SSE_EVENT_MAX_LINES must be a positive integer")
		}
		cfg.SSEMaxEventLines = v
	}
	if raw := os.Getenv("MODELHARBOR_PROBE_EVENT_RETENTION_HOURS"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			return cfg, fmt.Errorf("MODELHARBOR_PROBE_EVENT_RETENTION_HOURS must be a positive integer")
		}
		cfg.ProbeEventRetentionHours = v
	}
	if raw := os.Getenv("MODELHARBOR_PROBE_DECISION_RETENTION_HOURS"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			return cfg, fmt.Errorf("MODELHARBOR_PROBE_DECISION_RETENTION_HOURS must be a positive integer")
		}
		cfg.ProbeDecisionRetentionHours = v
	}
	if raw := os.Getenv("MODELHARBOR_PROBE_PRUNE_INTERVAL_MINUTES"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			return cfg, fmt.Errorf("MODELHARBOR_PROBE_PRUNE_INTERVAL_MINUTES must be a positive integer")
		}
		cfg.ProbePruneIntervalMinutes = v
	}
	if raw := os.Getenv("MODELHARBOR_REQUEST_LOG_RETENTION_DAYS"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < domain.RequestLogRetentionDaysMin || v > domain.RequestLogRetentionDaysMax {
			return cfg, fmt.Errorf("MODELHARBOR_REQUEST_LOG_RETENTION_DAYS must be an integer between %d and %d",
				domain.RequestLogRetentionDaysMin, domain.RequestLogRetentionDaysMax)
		}
		cfg.RequestLogRetentionDays = v
	}
	for _, item := range []struct {
		name string
		// nonNegative 为 true 时允许 0（测试/验收用），否则必须为正。
		min int
		dst *time.Duration
	}{
		{"MODELHARBOR_BILLING_TICK_SECONDS", 1, &cfg.BillingTickInterval},
		{"MODELHARBOR_BILLING_FIRST_READ_DELAY_SECONDS", 0, &cfg.BillingFirstReadDelay},
		{"MODELHARBOR_BILLING_PAGE_INTERVAL_SECONDS", 0, &cfg.BillingPageInterval},
		{"MODELHARBOR_BILLING_PAGE_JITTER_SECONDS", 0, &cfg.BillingPageJitter},
		{"MODELHARBOR_BILLING_ROUND_INTERVAL_SECONDS", 1, &cfg.BillingRoundInterval},
	} {
		raw := os.Getenv(item.name)
		if raw == "" {
			continue
		}
		v, err := strconv.Atoi(raw)
		if err != nil || v < item.min {
			return cfg, fmt.Errorf("%s must be an integer >= %d", item.name, item.min)
		}
		*item.dst = time.Duration(v) * time.Second
	}
	for _, item := range []struct {
		name string
		dst  *int
	}{
		{"MODELHARBOR_BILLING_ACCOUNT_BUDGET_PER_HOUR", &cfg.BillingAccountBudgetPerHour},
		{"MODELHARBOR_BILLING_ORIGIN_BUDGET_PER_HOUR", &cfg.BillingOriginBudgetPerHour},
	} {
		raw := os.Getenv(item.name)
		if raw == "" {
			continue
		}
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			return cfg, fmt.Errorf("%s must be a positive integer", item.name)
		}
		*item.dst = v
	}
	if raw := strings.TrimSpace(os.Getenv("MODELHARBOR_MODELS_DEV_URL")); raw != "" {
		cfg.ModelsDevURL = raw
	}
	if parsed, err := url.ParseRequestURI(cfg.ModelsDevURL); err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return cfg, fmt.Errorf("MODELHARBOR_MODELS_DEV_URL must be an absolute http(s) URL")
	}
	if raw := strings.TrimSpace(os.Getenv("MODELHARBOR_MODELS_DEV_SYNC_INTERVAL_SECONDS")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 30 || v > 7*24*3600 {
			return cfg, fmt.Errorf("MODELHARBOR_MODELS_DEV_SYNC_INTERVAL_SECONDS must be an integer between 30 and 604800")
		}
		cfg.ModelsDevSyncInterval = time.Duration(v) * time.Second
	}
	if raw := strings.TrimSpace(os.Getenv("MODELHARBOR_MODELS_DEV_TIMEOUT_SECONDS")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 300 {
			return cfg, fmt.Errorf("MODELHARBOR_MODELS_DEV_TIMEOUT_SECONDS must be an integer between 1 and 300")
		}
		cfg.ModelsDevTimeout = time.Duration(v) * time.Second
	}
	if raw := strings.TrimSpace(os.Getenv("MODELHARBOR_QQBOT_ADDRESS")); raw != "" {
		if _, _, err := net.SplitHostPort(raw); err != nil {
			return cfg, fmt.Errorf("MODELHARBOR_QQBOT_ADDRESS must be host:port: %w", err)
		}
		cfg.QQBotAddress = raw
	}
	if raw := strings.TrimSpace(os.Getenv("MODELHARBOR_QQBOT_API_BASE")); raw != "" {
		cfg.QQBotAPIBase = raw
	}
	if parsed, err := url.ParseRequestURI(cfg.QQBotAPIBase); err != nil || parsed.Host == "" ||
		(parsed.Scheme != "https" && parsed.Scheme != "http") {
		return cfg, fmt.Errorf("MODELHARBOR_QQBOT_API_BASE must be an absolute http(s) URL")
	}
	if raw := strings.TrimSpace(os.Getenv("MODELHARBOR_QQBOT_RETENTION_DAYS")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < domain.QQBotRetentionDaysMin || v > domain.QQBotRetentionDaysMax {
			return cfg, fmt.Errorf("MODELHARBOR_QQBOT_RETENTION_DAYS must be an integer between %d and %d",
				domain.QQBotRetentionDaysMin, domain.QQBotRetentionDaysMax)
		}
		cfg.QQBotRetentionDays = v
	}
	return cfg, nil
}

func envOr(name, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		return v
	}
	return fallback
}

func parseBool(raw string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true, nil
	case "0", "false", "no", "off":
		return false, nil
	default:
		return false, fmt.Errorf("invalid boolean %q", raw)
	}
}

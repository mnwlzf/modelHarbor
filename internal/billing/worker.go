// Package billing 中本文件实现上游账单的对账采集 worker（MH-SPEC-07 FR-BILL-001~012；
// docs/plan-m2.md §3.2）。
//
// 职责边界（与 billing.go 的本地额度结算互不混淆——两套账，AGENTS.md §3）：
//   - 每轮：播种（SeedBillingPending）→ 本地缓存匹配（不联网）→ 到期任务（≤30，按 next_at
//     先到先服务、同到期时间按账号轮转，并优先门打开的可服务任务）逐页读取；
//   - 先扣预算（写 billing_reads）再联网；被门/预算挡住只记 billing.page_waiting（不是错误）；
//   - 全局同一时刻只允许 1 个分页读；每页间隔 + 抖动、首读延迟、轮间隔、检查点缺失重扫
//     由 WorkerOptions 控制（测试可设为 0）；
//   - 失败状态用 context.WithoutCancel 落库；worker 故障不影响转发与报表接口；
//   - 日志只记 ID / 错误分类 / 状态，不打印凭证、请求正文、上游错误原文（NFR-SEC-010）。
package billing

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/config"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/platform"
	"modelharbor/internal/secure"
)

// 默认节拍与上限（MH-SPEC-07 FR-BILL-003；docs/plan-m2.md §3.2）。
const (
	DefaultInterval        = 10 * time.Second
	DefaultRoundGap        = 30 * time.Minute
	DefaultHTTPTimeout     = 20 * time.Second
	DefaultMaxTasksPerTick = 30
	DefaultMaxSeedPerRound = 500

	// credentialFailureCode 表示任务所属账号缺少可用的管理凭证（FR-BILL-007：账号 scope 暂停）。
	credentialFailureCode = "management_credential_required"
	// managementEpochChangedReason 表示任务所属账号的管理代次已变化（换绑；FR-UP-012 / FR-BILL-009）：
	// 旧代次任务本轮停止，不扣预算、不联网、不写账，也绝不视为内部错误或重试打转。
	managementEpochChangedReason = "management_epoch_changed"
	// commitTimeout 是一次分页提交/失败落库的时间上限（与请求上下文解耦）。
	commitTimeout = 10 * time.Second
	// 账号级头部探测窗口（FR-BILL-003 / DEC-061）：只追最近 10 分钟入队的 pending，
	// 最早目标入队时间前留 5 分钟余量（覆盖异步落账早于播种的正常情况）。
	headProbePendingWindow = 10 * time.Minute
	headProbeMargin        = 5 * time.Minute
	// billingAllModelsLabel 是账号日任务在日志/遥测中的展示名（不是任务身份）。
	billingAllModelsLabel = domain.BillingAllModelsLabel
)

// errBillingPaginationRetryDeferred 表示短重试/近似页读取被预算/门挡住：
// 不是上游失败，worker 应保留任务到下一 tick，而不是写入冷却。
var errBillingPaginationRetryDeferred = errors.New("billing pagination retry deferred")

// 采集节拍与预算默认值取自 domain.DefaultBillingSchedule（FR-BILL-003 / DEC-030），
// 与持久层回退默认、配置层默认共用同一份数值，避免三处各写一组数字后漂移。
var (
	billingScheduleDefaults = domain.DefaultBillingSchedule()
	DefaultFirstReadDelay   = time.Duration(billingScheduleDefaults.FirstReadDelaySeconds) * time.Second
	DefaultPageInterval     = time.Duration(billingScheduleDefaults.PageIntervalSeconds) * time.Second
	DefaultPageJitter       = time.Duration(billingScheduleDefaults.JitterSeconds) * time.Second
	DefaultRoundInterval    = time.Duration(billingScheduleDefaults.RoundIntervalSeconds) * time.Second
	DefaultAccountBudget    = billingScheduleDefaults.AccountBudgetPerHour
	DefaultOriginBudget     = billingScheduleDefaults.OriginBudgetPerHour
)

// WorkerOptions 是可调节拍与上限。语义（docs/plan-m2.md §3.2）：
//
//   - Interval / AccountBudget / OriginBudget / HTTPTimeout / MaxTasksPerTick / MaxSeedPerRound：
//     零值（或负值）取规格默认；
//   - RoundGap：零值取默认 30 分钟，负值表示 0（测试把检查点缺失重扫设成立即）；
//   - FirstReadDelay / PageInterval / PageJitter / RoundInterval：按字面值生效（0 即不等待），
//     方便验收把间隔设小；生产值来自 config（Load 已填默认 90s/2s/1s/300s）。
//     负值一律按 0 处理。
//
// 需要规格默认值时用 DefaultWorkerOptions()；从配置装配用 OptionsFromConfig(cfg)。
type WorkerOptions struct {
	Interval        time.Duration // tick 间隔，默认 10s
	FirstReadDelay  time.Duration // 播种/探测建任务后的首读延迟，默认 90s
	PageInterval    time.Duration // 相邻两次上游分页读的最小间隔，默认 2s
	PageJitter      time.Duration // 0–PageJitter 抖动，默认 1s
	RoundInterval   time.Duration // 一轮扫完到下一轮，默认 5min
	RoundGap        time.Duration // 检查点缺失重扫，默认 30min
	AccountBudget   int           // 每账号每小时读预算，默认 1200
	OriginBudget    int           // 每同源每小时读预算，默认 1800
	HTTPTimeout     time.Duration // 分页读取 HTTP 超时，默认 20s
	MaxTasksPerTick int           // 单 tick 任务数上限，默认 30
	MaxSeedPerRound int           // 每轮播种上限，默认 500（只能调低）
	// DayTasks 启用 v5 账号日任务（billing_day_tasks）与待回写驱动调度；
	// 默认关闭以保留旧模型级路径/回滚，config.Load 默认开启。
	DayTasks          bool
	HeadMaxPages      int           // 头部探测最大页数 H_max，默认 10
	TaskRetentionDays int           // 已完成账号日任务保留天数，默认 7
	StaleInProgress   time.Duration // 在途僵尸回收阈值，默认 1h
	// PaginationDelay 是账号日深扫收到 invalid_pagination 后、下一次严格重试前的等待
	// （默认 1.5s；测试可设 0）。仅用于短重试，不影响普通页间最小间隔/预算。
	PaginationDelay time.Duration
	// DaySafetyInterval 是当前业务日空闲账号日的低频 page 1 安全探测间隔（默认 10min）。
	DaySafetyInterval time.Duration
	// DayClosingGrace 是业务日结束后的宽限期（默认 30min）：宽限期内仍对上一业务日
	// 空闲账号日做 page 1 安全探测；负值关闭（测试），零值取默认。
	DayClosingGrace time.Duration
}

// DefaultWorkerOptions 返回规格默认值（docs/plan-m2.md §3.2）。
func DefaultWorkerOptions() WorkerOptions {
	return WorkerOptions{
		Interval:          DefaultInterval,
		FirstReadDelay:    DefaultFirstReadDelay,
		PageInterval:      DefaultPageInterval,
		PageJitter:        DefaultPageJitter,
		RoundInterval:     DefaultRoundInterval,
		RoundGap:          DefaultRoundGap,
		AccountBudget:     DefaultAccountBudget,
		OriginBudget:      DefaultOriginBudget,
		HTTPTimeout:       DefaultHTTPTimeout,
		MaxTasksPerTick:   DefaultMaxTasksPerTick,
		MaxSeedPerRound:   DefaultMaxSeedPerRound,
		HeadMaxPages:      10,
		TaskRetentionDays: 7,
		StaleInProgress:   time.Hour,
		PaginationDelay:   1500 * time.Millisecond,
		DaySafetyInterval: 10 * time.Minute,
		DayClosingGrace:   30 * time.Minute,
	}
}

// OptionsFromConfig 从服务配置装配 WorkerOptions（供 internal/app 调用）。
//
// 延迟类字段按 cfg 原值映射：config.Load 已填入规格默认，显式环境变量（含 0）原样生效；
// 手工构造的零值 config（如 e2e）得到 0 延迟与规格默认的预算/上限，便于测试。
func OptionsFromConfig(cfg config.Config) WorkerOptions {
	o := DefaultWorkerOptions()
	o.Interval = cfg.BillingTickInterval
	o.FirstReadDelay = cfg.BillingFirstReadDelay
	o.PageInterval = cfg.BillingPageInterval
	o.PageJitter = cfg.BillingPageJitter
	o.RoundInterval = cfg.BillingRoundInterval
	o.AccountBudget = cfg.BillingAccountBudgetPerHour
	o.OriginBudget = cfg.BillingOriginBudgetPerHour
	o.DayTasks = cfg.BillingDayTasks
	if cfg.BillingTaskRetentionDays > 0 {
		o.TaskRetentionDays = cfg.BillingTaskRetentionDays
	}
	if cfg.BillingStaleInProgressMinutes > 0 {
		o.StaleInProgress = time.Duration(cfg.BillingStaleInProgressMinutes) * time.Minute
	}
	if cfg.BillingDayClosingGraceMinutes > 0 {
		o.DayClosingGrace = time.Duration(cfg.BillingDayClosingGraceMinutes) * time.Minute
	}
	return o.normalized()
}

// normalized 把零值/负值归一为可运行的安全取值（规则见 WorkerOptions 注释）。
func (o WorkerOptions) normalized() WorkerOptions {
	if o.Interval <= 0 {
		o.Interval = DefaultInterval
	}
	if o.FirstReadDelay < 0 {
		o.FirstReadDelay = 0
	}
	if o.PageInterval < 0 {
		o.PageInterval = 0
	}
	if o.PageJitter < 0 {
		o.PageJitter = 0
	}
	if o.RoundInterval < 0 {
		o.RoundInterval = 0
	}
	if o.RoundGap == 0 {
		o.RoundGap = DefaultRoundGap
	} else if o.RoundGap < 0 {
		o.RoundGap = 0
	}
	if o.AccountBudget <= 0 {
		o.AccountBudget = DefaultAccountBudget
	}
	if o.OriginBudget <= 0 {
		o.OriginBudget = DefaultOriginBudget
	}
	if o.HTTPTimeout <= 0 {
		o.HTTPTimeout = DefaultHTTPTimeout
	}
	if o.MaxTasksPerTick <= 0 {
		o.MaxTasksPerTick = DefaultMaxTasksPerTick
	}
	if o.MaxSeedPerRound <= 0 || o.MaxSeedPerRound > DefaultMaxSeedPerRound {
		o.MaxSeedPerRound = DefaultMaxSeedPerRound
	}
	if o.HeadMaxPages <= 0 {
		o.HeadMaxPages = 10
	}
	if o.TaskRetentionDays <= 0 {
		o.TaskRetentionDays = 7
	}
	if o.StaleInProgress <= 0 {
		o.StaleInProgress = time.Hour
	}
	if o.PaginationDelay < 0 {
		o.PaginationDelay = 0
	}
	if o.DaySafetyInterval < 0 {
		// 显式负值关闭当前日安全探测（测试）；零值取默认 10min。
		o.DaySafetyInterval = 0
	} else if o.DaySafetyInterval == 0 {
		o.DaySafetyInterval = 10 * time.Minute
	}
	if o.DayClosingGrace < 0 {
		o.DayClosingGrace = 0
	} else if o.DayClosingGrace == 0 {
		o.DayClosingGrace = 30 * time.Minute
	}
	return o
}

type headWindowKey struct {
	account, epoch int64
	day            string
}

// Worker 是上游账单对账采集器。它只读本地任务表、只通过 platform.FetchSub2APIUsage
// 访问上游账单端点；不触碰额度/价格/路由（FR-BILL-003/020）。
type Worker struct {
	store  *persistence.Store
	vault  *secure.Vault
	clock  *bizclock.Clock
	logger *slog.Logger
	opts   WorkerOptions
	client *http.Client

	// runMu 防止上一轮未结束时叠加执行（TryLock 失败直接跳过本轮）。
	runMu sync.Mutex
	// pageMu 保证全局同一时刻只允许 1 个分页读（FR-BILL-003）。
	pageMu sync.Mutex

	// jitter 可被测试替换；nil 时用 crypto/rand 在 [0, PageJitter] 取抖动。
	jitter func() time.Duration
	// oldestPendingSince 记录“正常 pending 最老年龄 >5 分钟”首次被观测到的时间，
	// 连续超过 3 分钟才输出告警；状态只在 RunOnce（runMu 串行）内读写。
	oldestPendingSince time.Time
	oldestPendingAlert bool
	capacitySince      time.Time
	capacityAlert      bool
	// 单独记录头部窗口，不能用深扫每页都刷新的 last_at，否则持续深扫时新行永远拿不到窗口。
	headWindows map[headWindowKey]time.Time
	// seedGapReportedID 记录已经告警过的漏播种缺口 attempt id，避免每个 tick 重复告警。
	seedGapReportedID int64
}

// NewWorker 构造采集 worker；logger/clock 为空时取安全默认值。
//
// 同时把业务时区、首读延迟、播种上限注入持久层与平台适配层（docs/plan-m2.md §3.2/§3.4），
// 保证切日、usage 查询时区与任务调度同口径（FR-BILL-002/017）。
func NewWorker(store *persistence.Store, vault *secure.Vault, clock *bizclock.Clock,
	logger *slog.Logger, opts WorkerOptions) *Worker {

	if logger == nil {
		logger = slog.Default()
	}
	if clock == nil {
		clock = bizclock.New(time.UTC)
	}
	opts = opts.normalized()

	loc := clock.Location
	if loc == nil {
		loc = time.UTC
	}
	persistence.SetBillingLocation(loc)
	persistence.SetBillingFirstReadDelay(opts.FirstReadDelay)
	if store != nil {
		store.SetBillingFirstReadJitter(opts.PageJitter)
	}
	persistence.SetBillingSeedLimit(opts.MaxSeedPerRound)
	persistence.SetBillingDayTasksEnabled(opts.DayTasks)
	persistence.SetBillingLifecycle(opts.TaskRetentionDays, opts.StaleInProgress)
	platform.SetUsageTimezone(loc.String())

	client := &http.Client{
		Timeout: opts.HTTPTimeout,
		// NFR-SEC-006：不跟随重定向（3xx 按上游不可达处理）。
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return &Worker{
		store:  store,
		vault:  vault,
		clock:  clock,
		logger: logger,
		opts:   opts,
		client: client,
		// 默认 rng：crypto/rand 在 [0, PageJitter] 取整数纳秒。
		jitter: nil,
	}
}

func (w *Worker) effectiveOptions(ctx context.Context) (WorkerOptions, error) {
	opts := w.opts
	s, err := w.store.GetBillingSchedule(ctx)
	if err != nil || s == nil {
		return opts, err
	}
	opts.FirstReadDelay = time.Duration(s.FirstReadDelaySeconds) * time.Second
	opts.PageInterval = time.Duration(s.PageIntervalSeconds) * time.Second
	opts.PageJitter = time.Duration(s.JitterSeconds) * time.Second
	opts.RoundInterval = time.Duration(s.RoundIntervalSeconds) * time.Second
	opts.AccountBudget = s.AccountBudgetPerHour
	opts.OriginBudget = s.OriginBudgetPerHour
	return opts, nil
}

// Options 返回生效的 worker 选项（测试/诊断用）。
func (w *Worker) Options() WorkerOptions { return w.opts }

// Start 启动采集循环（非阻塞）：立即跑一轮，之后每 Interval tick 一次（FR-BILL-003）。
// ctx 取消后 goroutine 退出；在途分页由调用方关闭存储前等待（或依赖数据库关闭）。
func (w *Worker) Start(ctx context.Context) {
	go func() {
		w.runOnceLogged(ctx)
		ticker := time.NewTicker(w.opts.Interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				w.runOnceLogged(ctx)
			}
		}
	}()
}

func (w *Worker) runOnceLogged(ctx context.Context) {
	if err := w.RunOnce(ctx); err != nil && !errors.Is(err, context.Canceled) {
		w.logger.Warn("billing.tick_failed", "errorCode", "storage_error")
	}
}

// RunOnce 执行一轮采集（可测试入口）：
//
//	播种（≤MaxSeedPerRound）→ 本地缓存匹配（不联网）→ 到期任务（≤MaxTasksPerTick）逐页读取
//	→ 清理过期账本与 48h 前读取审计。
//
// 单个任务失败不阻断其它任务；返回本轮可记录的错误汇总。
func (w *Worker) RunOnce(ctx context.Context) error {
	if !w.runMu.TryLock() {
		// 上一轮还在跑：直接跳过，避免同一范围被重复调度（并发安全由 runMu 保证）。
		return nil
	}
	defer w.runMu.Unlock()

	now := w.clock.Now()
	var errs []error

	// 1) 播种（FR-BILL-001）：只入已完成且真正发往上游的尝试；幂等。
	if err := w.store.SeedBillingPending(ctx, now); err != nil {
		w.logger.Warn("billing.seed_failed", "errorCode", "storage_error")
		return err
	}
	if w.opts.DayTasks {
		w.logSeedGapAlert(ctx)
	}

	// 2) 本地缓存匹配（FR-BILL-006）：已缓存页对回 pending/探测事件，不联网，暂停期间也可用。
	if outcome, err := w.store.MatchCachedBilling(ctx, now); err != nil {
		w.logger.Warn("billing.local_match_failed", "errorCode", "storage_error")
		errs = append(errs, err)
	} else {
		w.logMatched(outcome.Matched, outcome.ProbeMatched)
	}

	// 3) 到期任务（≤MaxTasksPerTick）：按真实到期时间 next_at 先到先服务、同到期时间按
	//    账号轮转，并优先可服务（账号/同源门打开）的任务，避免被门挡住的在途旧任务占满
	//    名额（FR-BILL-003/005）。旧的 DueBillingTasks 保留原排序语义，不再供 worker 使用。
	opts, err := w.effectiveOptions(ctx)
	if err != nil {
		w.logger.Warn("billing.schedule_load_failed", "errorCode", "storage_error")
		return errors.Join(append(errs, err)...)
	}
	var tasks []persistence.BillingTask
	if w.opts.DayTasks {
		for key, until := range w.headWindows {
			if !until.After(now) {
				delete(w.headWindows, key)
			}
		}
		tasks, err = w.store.DueBillingDayTasksFair(ctx, now, w.opts.MaxTasksPerTick)
	} else {
		tasks, err = w.store.DueBillingTasksFair(ctx, now, w.opts.MaxTasksPerTick)
	}
	if err != nil {
		w.logger.Warn("billing.task_load_failed", "errorCode", "storage_error")
		return errors.Join(append(errs, err)...)
	}
	// skippedAccounts 记录本轮因管理代次变化而停止的账号（FR-UP-012 / FR-BILL-009）：
	// 同一账号的后续任务直接跳过，不重复尝试、不重试打转，也不影响其它账号。
	skippedAccounts := make(map[int64]string)
	for _, task := range tasks {
		if ctx.Err() != nil {
			break
		}
		if reason, skipped := skippedAccounts[task.AccountID]; skipped {
			w.logger.Debug("billing.task_skipped",
				"accountId", task.AccountID, "siteId", task.SiteID,
				"model", billingTaskLogModel(task), "day", task.Day, "page", task.Page,
				"reason", reason)
			continue
		}
		skipReason, err := w.processTask(ctx, task, w.clock.Now(), opts)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if skipReason != "" {
			skippedAccounts[task.AccountID] = skipReason
		}
	}

	// 3.5) 当前业务日空闲账号日的低频 page 1 安全探测（DEC-061）：防止上游落账早于
	//      播种/唤醒造成空窗；只在常规到期任务之后执行，不与 pending 驱动抢优先级。
	if room := opts.MaxTasksPerTick - len(tasks); w.opts.DayTasks && room > 0 {
		if err := w.runDaySafetySweep(ctx, w.clock.Now(), opts, room); err != nil {
			w.logger.Warn("billing.day_safety_failed", "errorCode", "storage_error")
			errs = append(errs, err)
		}
	}

	// 4) 清理过期账本 / 缓存上限外行 / 48h 前读取审计（FR-BILL-003/007）。
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
	defer cancel()
	if report, err := w.store.CleanupBillingReport(cleanupCtx, now); err != nil {
		w.logger.Warn("billing.cleanup_failed", "errorCode", "storage_error")
		errs = append(errs, err)
	} else {
		if report.StaleInProgressReset > 0 {
			w.logger.Warn("billing.stale_in_progress_reset",
				"count", report.StaleInProgressReset)
		}
		if report.TasksDeleted > 0 {
			w.logger.Info("billing.tasks_deleted", "count", report.TasksDeleted)
		}
	}
	// 5) 账号日采集健康快照与告警（FR-BILL-012/018；DEC-061）。只读、不改变本轮结果。
	if w.opts.DayTasks {
		w.logDayBacklogSnapshot(ctx, w.clock.Now())
	}
	return errors.Join(errs...)
}

// runDaySafetySweep 对当前业务日空闲账号日执行低频 page 1 探测（DEC-061）：
//   - 候选：page=1/head_id=0、active_until 活跃、无当前日 pending、最近读取早于间隔；
//   - 先复核 BillingDayOutstanding（pending/未回写探测），有活则跳过，交给常规调度；
//   - 走普通 ReserveBillingRead（受门与预算约束，不与深扫抢优先级），只读一页、
//     只缓存+匹配、不推进游标；无论成功失败都更新 last_at，避免每 tick 重试；
//   - 安全探测失败不写账号/同源冷却（它是兜底而非主路径），仅记录遥测与日志。
func (w *Worker) runDaySafetySweep(ctx context.Context, now time.Time, opts WorkerOptions, room int) error {
	if opts.DaySafetyInterval <= 0 {
		return nil
	}
	candidates, err := w.store.DueBillingDaySafetyTasks(ctx, now, now.Add(-opts.DaySafetyInterval),
		opts.DayClosingGrace, room)
	if err != nil {
		return err
	}
	for _, task := range candidates {
		now = w.clock.Now()
		if ctx.Err() != nil {
			return nil
		}
		pending, probes, err := w.store.BillingDayOutstanding(ctx, task.AccountID, task.Day, now.Add(-7*24*time.Hour))
		if err != nil {
			return err
		}
		if pending > 0 || probes > 0 {
			continue
		}
		credential, err := w.managementCredential(ctx, task.AccountID)
		if err != nil {
			// 凭证缺失由常规失败路径处理；安全探测直接跳过，不写冷却。
			continue
		}
		jitter := w.jitterDuration(opts.PageJitter)
		accepted, err := w.store.ReserveBillingRead(ctx, task, now, opts.PageInterval, jitter,
			opts.AccountBudget, opts.OriginBudget)
		if err != nil {
			if errors.Is(err, persistence.ErrManagementChanged) {
				continue
			}
			return err
		}
		if !accepted {
			continue
		}
		readID := newReadID()
		started := time.Now()
		page, fetchErr := w.fetchDayPageAt(ctx, task, credential, 1)
		if fetchErr != nil {
			if ctx.Err() != nil {
				return nil
			}
			failure := platform.ClassifyUsageError(fetchErr)
			w.logger.Warn("billing.day_safety_failed",
				"accountId", task.AccountID, "day", task.Day, "readId", readID,
				"errorCode", failure.Code, "elapsedMs", time.Since(started).Milliseconds())
			w.recordReadSample(ctx, persistence.BillingReadSample{
				ReadID: readID, AccountID: task.AccountID, SiteID: task.SiteID,
				Model: billingAllModelsLabel, Day: task.Day, Page: 1, PageSize: task.PageSize,
				Outcome: "failed", ErrorCode: failure.Code,
				ElapsedMs: time.Since(started).Milliseconds(), At: w.clock.Now(),
			})
			// 即使失败也记一次安全探测时间，避免每 tick 反复联网。
			if err := w.store.MarkBillingDayRead(ctx, task, w.clock.Now(), false); err != nil {
				return err
			}
			continue
		}
		if len(page.Records) > 0 {
			outcome, err := w.store.ApplyBillingHeadPage(ctx, task, page.Records, now)
			if err != nil {
				if errors.Is(err, persistence.ErrManagementChanged) {
					continue
				}
				w.logger.Error("billing.day_safety_commit_failed",
					"accountId", task.AccountID, "day", task.Day, "readId", readID,
					"records", len(page.Records), "errorCode", "storage_error")
				return err
			}
			w.logMatched(outcome.Matched, outcome.ProbeMatched)
		}
		if err := w.store.MarkBillingDayRead(ctx, task, w.clock.Now(), false); err != nil {
			return err
		}
		w.recordReadSample(ctx, persistence.BillingReadSample{
			ReadID: readID, AccountID: task.AccountID, SiteID: task.SiteID,
			Model: billingAllModelsLabel, Day: task.Day, Page: 1, PageSize: task.PageSize,
			Outcome: "committed", Records: len(page.Records), Total: page.Total, Approximate: page.Approximate,
			ElapsedMs: time.Since(started).Milliseconds(), At: w.clock.Now(),
		})
		w.logger.Debug("billing.day_safety_read",
			"accountId", task.AccountID, "day", task.Day, "readId", readID,
			"records", len(page.Records), "total", page.Total,
			"elapsedMs", time.Since(started).Milliseconds())
	}
	return nil
}

// logDayBacklogSnapshot 输出账号日采集健康快照，并在正常 pending 最老年龄持续
// 超过 5 分钟、到达量持续超过读口吞吐或在途僵尸残留时输出结构化告警日志。
func (w *Worker) logDayBacklogSnapshot(ctx context.Context, now time.Time) {
	stats, err := w.store.BillingDayBacklogStats(ctx, now)
	if err != nil {
		w.logger.Warn("billing.backlog_stats_failed", "errorCode", "storage_error")
		return
	}
	args := []any{
		"pendingRows", stats.PendingRows,
		"pendingAccounts", stats.PendingAccounts,
		"arrivalRowsLastMinute", stats.ArrivalRowsLastMinute,
		"committedRowsLastMinute", stats.CommittedRowsLastMinute,
		"pageReadsLastMinute", stats.PageReadsLastMinute,
		"invalidPaginationLastMinute", stats.InvalidPaginationLastMinute,
		"normalPendingRows", stats.NormalPendingRows,
		"oldestNormalPendingMinutes", stats.OldestNormalPendingMinutes,
		"activeDayTasks", stats.ActiveDayTasks,
		"dormantDayTasks", stats.DormantDayTasks,
		"staleInProgressTasks", stats.StaleInProgressTasks,
		"headExhaustedTasks", stats.HeadExhaustedTasks,
		"ledgerRows", stats.LedgerRows,
		"ledgerConflictedRows", stats.LedgerConflictedRows,
	}
	if stats.PendingRows > 0 || stats.ActiveDayTasks > 0 || stats.HeadExhaustedTasks > 0 {
		w.logger.Info("billing.backlog_snapshot", args...)
	} else {
		w.logger.Debug("billing.backlog_snapshot", args...)
	}
	alert := func(condition bool, since *time.Time, reported *bool, reason string) {
		if !condition {
			*since, *reported = time.Time{}, false
			return
		}
		if since.IsZero() {
			*since = now
		}
		if !*reported && now.Sub(*since) >= 3*time.Minute {
			*reported = true
			w.logger.Warn("billing.backlog_alert", append(args, "reason", reason)...)
		}
	}
	alert(!stats.OldestNormalPendingAt.IsZero() && now.Sub(stats.OldestNormalPendingAt) > 5*time.Minute,
		&w.oldestPendingSince, &w.oldestPendingAlert, "oldest_pending_over_threshold")
	alert(stats.PendingRows > 0 && stats.ArrivalRowsLastMinute > stats.CommittedRowsLastMinute,
		&w.capacitySince, &w.capacityAlert, "arrival_exceeds_read_capacity")
	if stats.StaleInProgressTasks > 0 {
		alertArgs := append(append([]any{}, args...), "reason", "stale_in_progress_remaining")
		w.logger.Warn("billing.backlog_alert", alertArgs...)
	}
}

// logSeedGapAlert 在播种游标自愈发现并回拨缺口时输出一次告警日志（按缺口 id 去重）。
func (w *Worker) logSeedGapAlert(ctx context.Context) {
	id, err := w.store.BillingSeedGapLastRepaired(ctx)
	if err != nil {
		w.logger.Warn("billing.seed_gap_status_failed", "errorCode", "storage_error")
		return
	}
	if id > 0 && id != w.seedGapReportedID {
		w.seedGapReportedID = id
		w.logger.Warn("billing.seed_gap_repaired",
			"gapAttemptId", id, "reason", "seed_cursor_rewound")
	}
}

// processTask 处理一个到期任务：取凭证 → 扣预算 → 读一页 → 提交/失败落库 → 记日志。
//
// 返回值 skipReason 非空表示该任务所属账号本轮因管理代次变化而停止（FR-UP-012）：调用方
// 据此跳过同账号剩余任务；这种停止是预期状态而不是错误，不计入 RunOnce 的错误汇总。
// error 只用于汇总存储类错误；上游失败与预算等待已在内部落库并记日志。
func (w *Worker) processTask(ctx context.Context, task persistence.BillingTask, now time.Time, opts WorkerOptions) (string, error) {

	logModel := billingTaskLogModel(task)
	base := []any{
		"accountId", task.AccountID,
		"siteId", task.SiteID,
		"model", logModel,
		"day", task.Day,
		"page", task.Page,
		"pageSize", task.PageSize,
	}

	// 管理凭证：缺失/不可解密不是上游事实，按 FR-BILL-007 记账号 scope 暂停 15 分钟。
	credential, err := w.managementCredential(ctx, task.AccountID)
	if err != nil {
		w.logger.Warn("billing.page_blocked", append(base, "reason", credentialFailureCode)...)
		failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
		defer cancel()
		if ferr := w.store.BillingReadFailed(failCtx, task, now, credentialFailureCode, 15*time.Minute, true); ferr != nil {
			if errors.Is(ferr, persistence.ErrManagementChanged) {
				// 账号被换绑/删除：旧代次任务不得把暂停写进新代次的门。
				w.logAccountSkipped(base)
				return managementEpochChangedReason, nil
			}
			w.logger.Error("billing.failure_state_persist_failed", append(base, "errorCode", "storage_error")...)
			return "", ferr
		}
		return "", nil
	}

	// FR-BILL-003 / DEC-061：账号日任务先跑自适应头部窗口（只匹配、不改深扫游标）。
	// 头部命中后若已无待回写/探测，任务立即休眠，不再为旧轮次继续读；仍有余量时深扫
	// 会在下一 tick 继续（头部读取已推进分页门，从而自然让位）。
	if task.AccountDay {
		key := headWindowKey{task.AccountID, task.AccountEpoch, task.Day}
		prior := w.headWindows[key]
		skipReason, err := w.runHeadProbe(ctx, task, credential, now, opts)
		if err != nil {
			return "", err
		}
		if skipReason != "" {
			return skipReason, nil
		}
		pending, probes, err := w.store.BillingDayOutstanding(ctx, task.AccountID, task.Day, now.Add(-7*24*time.Hour))
		if err != nil {
			w.logger.Error("billing.day_backlog_check_failed", append(base, "errorCode", "storage_error")...)
			return "", err
		}
		if pending == 0 && probes == 0 {
			// 仍停在轮次中间（例如头部命中把 pending 清零）时，暂停并回到第 1 页基线；
			// 任务不删除，下一笔 pending 会重新唤醒从最新页开始，避免从旧页中间续扫漏新行。
			if err := w.store.PauseBillingDayTaskRound(ctx, task, now); err != nil {
				w.logger.Error("billing.day_pause_failed", append(base, "errorCode", "storage_error")...)
				return "", err
			}
			return "", nil
		}
		// 本轮刚用过头部窗口（含失败）就让出读口，下一 tick 由深扫推进。
		if !w.headWindows[key].Equal(prior) {
			return "", nil
		}
	}

	// 先扣预算（写 billing_reads）再联网（FR-BILL-003）；被门/预算挡住不是错误。
	jitter := w.jitterDuration(opts.PageJitter)
	accepted, err := w.store.ReserveBillingRead(ctx, task, now, opts.PageInterval, jitter,
		opts.AccountBudget, opts.OriginBudget)
	if err != nil {
		if errors.Is(err, persistence.ErrManagementChanged) {
			// 管理代次已变（FR-UP-012 / FR-BILL-009）：旧任务不扣预算、不联网、不写账；
			// 记录可读原因并停止该账号本轮，不当作内部错误。
			w.logAccountSkipped(base)
			return managementEpochChangedReason, nil
		}
		w.logger.Error("billing.read_budget_check_failed", append(base, "errorCode", "storage_error")...)
		return "", err
	}
	if !accepted {
		w.logger.Debug("billing.page_waiting", append(base, "reason", "gate_or_budget")...)
		return "", nil
	}

	readID := newReadID()
	// 事件顺序（FR-BILL-012）：read_reserved → page_started → (page_failed | page_committed)。
	w.logger.Debug("billing.read_reserved", append(base,
		"readId", readID,
		"cursorVersion", task.CursorVersion,
		"jitterSeconds", int64(jitter/time.Second))...)
	w.logger.Info("billing.page_started", append(base,
		"readId", readID,
		"totalBefore", task.Total,
		"scanCount", task.ScanCount,
		"approximate", task.Approximate,
		"checkpointTime", logTimeText(task.CheckpointTime),
		"checkpointId", task.CheckpointID,
		"headId", task.HeadID)...)

	started := time.Now()
	var page platform.Sub2APIUsagePage
	var fetchErr error
	if task.AccountDay {
		page, fetchErr = w.fetchDayPageWithRetry(ctx, task, credential, opts)
	} else {
		page, fetchErr = w.fetchPage(ctx, task, credential)
	}
	if fetchErr != nil {
		if ctx.Err() != nil {
			// 进程收尾/取消：预算已计次，但不把取消当成上游失败（不冷却账号）。
			w.logger.Debug("billing.page_aborted", append(base, "readId", readID, "reason", "context_cancelled")...)
			return "", nil
		}
		if errors.Is(fetchErr, errBillingPaginationRetryDeferred) {
			// 短重试/近似页读取被预算或门挡住：任务保留原状，下一 tick 继续，不写失败冷却。
			w.logger.Debug("billing.page_waiting", append(base, "readId", readID, "reason", "pagination_retry_budget")...)
			return "", nil
		}
		if errors.Is(fetchErr, persistence.ErrManagementChanged) {
			w.logAccountSkipped(base)
			return managementEpochChangedReason, nil
		}
		failure := platform.ClassifyUsageError(fetchErr)
		failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
		perr := w.store.BillingReadFailed(failCtx, task, w.clock.Now(), failure.Code, failure.Retry, failure.Pause)
		cancel()
		if perr != nil {
			if errors.Is(perr, persistence.ErrManagementChanged) {
				// 读取期间发生换绑：失败状态不得写进新代次的冷却/暂停门与任务。
				w.logAccountSkipped(append(base, "readId", readID))
				return managementEpochChangedReason, nil
			}
			w.logger.Error("billing.failure_state_persist_failed",
				append(base, "readId", readID, "errorCode", "storage_error")...)
			return "", perr
		}
		w.logger.Warn("billing.page_failed", append(base,
			"readId", readID,
			"errorCode", failure.Code,
			"retryAfterSeconds", int64(failure.Retry/time.Second),
			"paused", failure.Pause,
			"elapsedMs", time.Since(started).Milliseconds())...)
		// FR-BILL-038: the failure path pushes task.next_at to the cooldown, while the
		// caller's snapshot still holds the old due time. Reload the persisted task so
		// the telemetry row records the real next attempt; if the reload fails, leave
		// next_at unknown (zero → null) rather than persisting a stale due time.
		// next_page stays 0 (null): a failed read commits no page.
		failed := task
		failed.NextAt = time.Time{}
		reloadCtx, reloadCancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
		var latest persistence.BillingTask
		var lerr error
		if task.AccountDay {
			latest, lerr = w.store.GetBillingDayTask(reloadCtx, task.AccountID, task.Day)
		} else {
			latest, lerr = w.store.GetBillingTask(reloadCtx, task.AccountID, task.Model, task.Day)
		}
		reloadCancel()
		if lerr == nil {
			failed = latest
		}
		w.recordReadSample(ctx, persistence.BillingReadSample{
			ReadID: readID, AccountID: task.AccountID, SiteID: task.SiteID, Model: logModel,
			Day: task.Day, Page: task.Page, PageSize: task.PageSize, Outcome: "failed",
			ErrorCode: failure.Code, ElapsedMs: time.Since(started).Milliseconds(), At: w.clock.Now(),
			ScanCount: failed.ScanCount, Approximate: failed.Approximate,
			CheckpointID: failed.CheckpointID, CheckpointTime: failed.CheckpointTime,
			NextAt: failed.NextAt,
		})
		return "", nil
	}

	// 提交：即使父 context 在读取后被取消，已取回的页也要落库（原子事务）。
	commitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
	outcome, applyErr := w.applyPage(commitCtx, task, page, now, opts, jitter)
	cancel()
	if applyErr != nil {
		if errors.Is(applyErr, persistence.ErrBillingCursorConflict) {
			// 检查点被并发修改（如操作员改了页大小）：整页回滚，下一轮按新游标重扫。
			w.logger.Warn("billing.page_failed", append(base,
				"readId", readID,
				"errorCode", "checkpoint_conflict",
				"elapsedMs", time.Since(started).Milliseconds())...)
			return "", nil
		}
		if errors.Is(applyErr, persistence.ErrManagementChanged) {
			// 读取期间发生换绑（FR-UP-012 / FR-BILL-009）：整页回滚，旧代次数据不写入新代次
			// 账目/游标；保留旧账与旧 pending，记录可读原因并停止该账号本轮。
			w.logAccountSkipped(append(base, "readId", readID))
			return managementEpochChangedReason, nil
		}
		w.logger.Error("billing.page_commit_failed", append(base,
			"readId", readID,
			"errorCode", "storage_error",
			"records", len(page.Records),
			"total", page.Total,
			"elapsedMs", time.Since(started).Milliseconds())...)
		return "", applyErr
	}
	// FR-BILL-037: latency is observational only and never changes the commit outcome.
	w.recordReadSample(ctx, persistence.BillingReadSample{
		ReadID: readID, AccountID: task.AccountID, SiteID: task.SiteID, Model: logModel,
		Day: task.Day, Page: task.Page, PageSize: task.PageSize, Outcome: "committed",
		Records: len(page.Records), Total: page.Total, ElapsedMs: time.Since(started).Milliseconds(), At: w.clock.Now(),
		// FR-BILL-038: persist the post-commit cursor outcome for the detail page.
		NextPage: outcome.Task.Page, ScanCount: outcome.Task.ScanCount,
		CheckpointHit: outcome.Task.CheckpointHit, Approximate: outcome.Task.Approximate,
		CheckpointID: outcome.Task.CheckpointID, CheckpointTime: outcome.Task.CheckpointTime,
		NextAt: outcome.Task.NextAt,
	})

	w.logger.Info("billing.page_committed", append(base,
		"readId", readID,
		"records", len(page.Records),
		"total", page.Total,
		"nextPage", outcome.Task.Page,
		"scanCount", outcome.Task.ScanCount,
		"checkpointTime", logTimeText(outcome.Task.CheckpointTime),
		"checkpointId", outcome.Task.CheckpointID,
		"checkpointHit", outcome.Task.CheckpointHit,
		"headId", outcome.Task.HeadID,
		"approximate", outcome.Task.Approximate,
		"lastError", outcome.Task.LastError,
		"nextAt", logTimeText(outcome.Task.NextAt),
		"elapsedMs", time.Since(started).Milliseconds())...)

	// billing.request_matched / billing.probe_matched 只在事务提交后打印（FR-BILL-012）。
	w.logMatched(outcome.Matched, outcome.ProbeMatched)
	return "", nil
}

// runHeadProbe 对账号日任务执行一次自适应头部窗口（page 1..H_max）只读匹配（DEC-061）：
//   - 只追最近 10 分钟入队的 pending；按最新页顺序读到所有目标匹配，或当前页最老一行
//     早于最老目标 queued_at-5min，或达到 H_max / 短页/空页；
//   - 每次读取都扣账号/同源预算并写 billing_reads，忽略相邻分页门以便同一 tick 连续页；
//   - 只写账本缓存与匹配，不改深扫 page/checkpoint/tail；命中后立即重新查询目标，全部
//     匹配则返回，由调用方判断任务休眠。
func (w *Worker) runHeadProbe(ctx context.Context, task persistence.BillingTask, credential string,
	now time.Time, opts WorkerOptions) (string, error) {

	key := headWindowKey{task.AccountID, task.AccountEpoch, task.Day}
	if task.LastError == domain.BillingErrorHeadWindowExhausted || w.headWindows[key].After(now) {
		// 上一轮头部窗口已耗尽：交给深扫，避免每个 tick 重复读 page 1..H 挤占深扫预算。
		return "", nil
	}
	targets, err := w.store.BillingHeadProbeTargets(ctx, task.AccountID, task.Day,
		now.Add(-headProbePendingWindow))
	if err != nil {
		w.logger.Error("billing.head_targets_failed", "accountId", task.AccountID, "day", task.Day,
			"errorCode", "storage_error")
		return "", err
	}
	if len(targets) == 0 {
		return "", nil
	}
	oldestTarget := targets[0]
	exhausted := false
	readAny := false
	base := []any{
		"accountId", task.AccountID,
		"siteId", task.SiteID,
		"model", billingAllModelsLabel,
		"day", task.Day,
	}
	for pageNo := 1; pageNo <= opts.HeadMaxPages; pageNo++ {
		if ctx.Err() != nil {
			return "", nil
		}
		jitter := w.jitterDuration(opts.PageJitter)
		reserve := w.store.ReserveBillingRead
		if pageNo > 1 {
			reserve = w.store.ReserveBillingHeadRead
		}
		now = w.clock.Now()
		accepted, rerr := reserve(ctx, task, now, opts.PageInterval, jitter,
			opts.AccountBudget, opts.OriginBudget)
		if rerr != nil {
			if errors.Is(rerr, persistence.ErrManagementChanged) {
				w.logAccountSkipped(base)
				return managementEpochChangedReason, nil
			}
			w.logger.Error("billing.head_budget_check_failed", append(base, "errorCode", "storage_error")...)
			return "", rerr
		}
		if !accepted {
			w.logger.Debug("billing.page_waiting", append(base, "reason", "head_gate_or_budget")...)
			break
		}
		if w.headWindows == nil {
			w.headWindows = make(map[headWindowKey]time.Time)
		}
		w.headWindows[key] = now.Add(time.Minute)
		readID := newReadID()
		started := time.Now()
		page, fetchErr := w.fetchDayPageAt(ctx, task, credential, pageNo)
		if fetchErr != nil {
			if ctx.Err() != nil {
				return "", nil
			}
			failure := platform.ClassifyUsageError(fetchErr)
			failCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
			perr := w.store.BillingReadFailed(failCtx, task, w.clock.Now(), failure.Code, failure.Retry, failure.Pause)
			cancel()
			if perr != nil {
				if errors.Is(perr, persistence.ErrManagementChanged) {
					w.logAccountSkipped(append(base, "readId", readID))
					return managementEpochChangedReason, nil
				}
				return "", perr
			}
			w.logger.Warn("billing.head_failed", append(base,
				"readId", readID, "headPage", pageNo,
				"errorCode", failure.Code,
				"retryAfterSeconds", int64(failure.Retry/time.Second),
				"paused", failure.Pause,
				"elapsedMs", time.Since(started).Milliseconds())...)
			w.recordReadSample(ctx, persistence.BillingReadSample{
				ReadID: readID, AccountID: task.AccountID, SiteID: task.SiteID, Model: billingAllModelsLabel,
				Day: task.Day, Page: pageNo, PageSize: task.PageSize, Outcome: "failed",
				ErrorCode: failure.Code, ElapsedMs: time.Since(started).Milliseconds(), At: w.clock.Now(),
			})
			return "", nil
		}
		outcome, applyErr := w.store.ApplyBillingHeadPage(ctx, task, page.Records, now)
		if applyErr != nil {
			if errors.Is(applyErr, persistence.ErrManagementChanged) {
				w.logAccountSkipped(append(base, "readId", readID))
				return managementEpochChangedReason, nil
			}
			w.logger.Error("billing.head_commit_failed", append(base,
				"readId", readID, "headPage", pageNo, "errorCode", "storage_error",
				"records", len(page.Records), "elapsedMs", time.Since(started).Milliseconds())...)
			return "", applyErr
		}
		w.logMatched(outcome.Matched, outcome.ProbeMatched)
		readAny = true
		w.recordReadSample(ctx, persistence.BillingReadSample{
			ReadID: readID, AccountID: task.AccountID, SiteID: task.SiteID, Model: billingAllModelsLabel,
			Day: task.Day, Page: pageNo, PageSize: task.PageSize, Outcome: "committed",
			Records: len(page.Records), Total: page.Total, Approximate: page.Approximate,
			ElapsedMs: time.Since(started).Milliseconds(), At: w.clock.Now(),
		})
		if len(page.Records) == 0 {
			break
		}
		targets, err = w.store.BillingHeadProbeTargets(ctx, task.AccountID, task.Day,
			now.Add(-headProbePendingWindow))
		if err != nil {
			w.logger.Error("billing.head_targets_failed", append(base, "errorCode", "storage_error")...)
			return "", err
		}
		if len(targets) == 0 {
			break
		}
		if len(page.Records) < task.PageSize {
			break
		}
		// 当前页最老一行（严格倒序的最后一条）已早于最老目标 queued_at-5min：目标一定在
		// 已读页内或更靠前，不再继续扩大头部窗口。
		oldestRow, perr := time.Parse(time.RFC3339Nano, strings.TrimSpace(page.Records[len(page.Records)-1].CreatedAt))
		if perr == nil && oldestRow.Before(oldestTarget.Add(-headProbeMargin)) {
			break
		}
		if pageNo == opts.HeadMaxPages {
			exhausted = true
			w.logger.Warn("billing.head_window_exhausted", append(base,
				"headPage", pageNo, "remainingTargets", len(targets))...)
		}
	}
	if readAny {
		// 头部页读取也算最近一次读取，供心跳与当前日安全探测间隔判断。
		if err := w.store.MarkBillingDayRead(ctx, task, w.clock.Now(), exhausted); err != nil {
			return "", err
		}
	}
	return "", nil
}

// recordReadSample stores page-read latency for the observation page. A telemetry
// failure is logged with a stable code and never fails the billing work itself.
func (w *Worker) recordReadSample(ctx context.Context, sample persistence.BillingReadSample) {
	if w.store == nil {
		return
	}
	telemetryCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), commitTimeout)
	defer cancel()
	if err := w.store.RecordBillingReadSample(telemetryCtx, sample); err != nil {
		w.logger.Warn("billing.telemetry_failed", "errorCode", "storage_error")
	}
}

// logAccountSkipped 记录"该账号本轮因管理代次变化停止补账"的可读原因（FR-UP-012 /
// FR-BILL-009）：不是内部错误，不重试；旧账、旧 pending 与任务游标保持原样。
func (w *Worker) logAccountSkipped(args []any) {
	fields := make([]any, 0, len(args)+2)
	fields = append(fields, args...)
	fields = append(fields, "reason", managementEpochChangedReason)
	w.logger.Info("billing.account_skipped", fields...)
}

// managementCredential 读取并解密账号的管理凭证（usage 端点用）。
func (w *Worker) managementCredential(ctx context.Context, accountID int64) (string, error) {
	if w.vault == nil {
		return "", errors.New("vault unavailable")
	}
	account, err := w.store.GetAccount(ctx, accountID)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(account.Credential) == "" {
		return "", errors.New("credential missing")
	}
	plain, err := w.vault.Decrypt(account.Credential)
	if err != nil || strings.TrimSpace(plain) == "" {
		return "", errors.New("credential unavailable")
	}
	return plain, nil
}

// fetchPage 执行一次分页读；pageMu 保证全局同一时刻只允许 1 个分页读（FR-BILL-003）。
func (w *Worker) fetchPage(ctx context.Context, task persistence.BillingTask, credential string) (platform.Sub2APIUsagePage, error) {
	if task.AccountDay {
		// 账号日任务一律不带 model；深扫宽松分页在行级校验全部通过时接受近似页。
		return w.fetchDayPageAt(ctx, task, credential, task.Page)
	}
	w.pageMu.Lock()
	defer w.pageMu.Unlock()
	fetchCtx, cancel := context.WithTimeout(ctx, w.opts.HTTPTimeout)
	defer cancel()
	return platform.FetchSub2APIUsage(fetchCtx, w.client, task.BaseURL, credential,
		task.Model, task.Day, task.Page, task.PageSize)
}

// fetchDayPageAt 读取账号级全模型的一页（不带 model），头部窗口与深扫共用同一全局分页锁。
// lenientPagination 始终开启：行级校验仍严格，COUNT/LIST 不一致时由页面 Approximate 标记，
// 交由持久层按“满页继续、不以 total 截断”处理，避免瞬时不一致把任务停 15 分钟。
func (w *Worker) fetchDayPageAt(ctx context.Context, task persistence.BillingTask, credential string, pageNo int) (platform.Sub2APIUsagePage, error) {
	return w.fetchDayPageAtMode(ctx, task, credential, pageNo, true)
}

// fetchDayPageAtMode 与 fetchDayPageAt 相同，但允许调用方指定是否宽松分页：
// 头部探测直接宽松（只做行级校验）；深扫先严格、短重试后再降级为宽松。
func (w *Worker) fetchDayPageAtMode(ctx context.Context, task persistence.BillingTask, credential string, pageNo int, lenient bool) (platform.Sub2APIUsagePage, error) {
	w.pageMu.Lock()
	defer w.pageMu.Unlock()
	fetchCtx, cancel := context.WithTimeout(ctx, w.opts.HTTPTimeout)
	defer cancel()
	return platform.FetchSub2APIUsageDay(fetchCtx, w.client, task.BaseURL, credential,
		task.Day, pageNo, task.PageSize, lenient)
}

// fetchDayPageWithRetry 是账号日深扫的并发分页容错（FR-BILL-004 / DEC-061）：
//   - 先严格读取；遇 invalid_pagination 最多再严格重试 2 次（默认间隔 1.5s，可配测试为 0）；
//   - 重试仍是几何不一致时，再宽松读取一次；行级校验仍严格，全部通过才以 Approximate
//     页提交（满页继续、不以 total 截断）；
//   - 每次额外重试/降级读取都经 ReserveBillingHeadRead 计预算并写 billing_reads，
//     被预算/门挡住时返回 errBillingPaginationRetryDeferred，由 worker 下一 tick 继续；
//   - 每次严格 invalid_pagination 记录一条 failed 遥测，便于观察瞬时不一致率。
func (w *Worker) fetchDayPageWithRetry(ctx context.Context, task persistence.BillingTask, credential string,
	opts WorkerOptions) (platform.Sub2APIUsagePage, error) {

	const strictAttempts = 3
	reserveRetry := func() error {
		accepted, err := w.store.ReserveBillingHeadRead(ctx, task, w.clock.Now(), opts.PageInterval, w.jitterDuration(opts.PageJitter),
			opts.AccountBudget, opts.OriginBudget)
		if err != nil {
			return err
		}
		if !accepted {
			return errBillingPaginationRetryDeferred
		}
		return nil
	}
	waitRetry := func() error {
		if opts.PaginationDelay <= 0 {
			return nil
		}
		timer := time.NewTimer(opts.PaginationDelay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			return nil
		}
	}
	for attempt := 1; attempt <= strictAttempts; attempt++ {
		if attempt > 1 {
			if err := waitRetry(); err != nil {
				return platform.Sub2APIUsagePage{}, err
			}
			if err := reserveRetry(); err != nil {
				return platform.Sub2APIUsagePage{}, err
			}
		}
		started := time.Now()
		page, err := w.fetchDayPageAtMode(ctx, task, credential, task.Page, false)
		if err == nil {
			return page, nil
		}
		if ctx.Err() != nil {
			return page, ctx.Err()
		}
		failure := platform.ClassifyUsageError(err)
		if failure.Code != platform.UsageCodeInvalidPagination {
			return page, err
		}
		w.logger.Warn("billing.page_retry",
			"accountId", task.AccountID, "day", task.Day, "page", task.Page,
			"attempt", attempt, "errorCode", failure.Code,
			"elapsedMs", time.Since(started).Milliseconds())
		w.recordReadSample(ctx, persistence.BillingReadSample{
			ReadID: newReadID(), AccountID: task.AccountID, SiteID: task.SiteID,
			Model: billingAllModelsLabel, Day: task.Day, Page: task.Page, PageSize: task.PageSize,
			Outcome: "failed", ErrorCode: failure.Code, ElapsedMs: time.Since(started).Milliseconds(),
			At: w.clock.Now(),
		})
	}
	// 严格重试耗尽：再宽松读一次，行级通过即按近似页接受。
	if err := waitRetry(); err != nil {
		return platform.Sub2APIUsagePage{}, err
	}
	if err := reserveRetry(); err != nil {
		return platform.Sub2APIUsagePage{}, err
	}
	page, err := w.fetchDayPageAtMode(ctx, task, credential, task.Page, true)
	if err != nil {
		return page, err
	}
	w.logger.Info("billing.page_approximate",
		"accountId", task.AccountID, "day", task.Day, "page", task.Page,
		"records", len(page.Records), "total", page.Total)
	return page, nil
}

// applyPage 提交一页；页间进展由持久化 tail 游标判定（FR-BILL-005）。
func (w *Worker) applyPage(ctx context.Context, task persistence.BillingTask,
	page platform.Sub2APIUsagePage, now time.Time, opts WorkerOptions, jitter time.Duration) (persistence.BillingPageOutcome, error) {
	return w.store.ApplyBillingPage(ctx, task, page.Records, page.Total, now, persistence.BillingPageInput{
		Approximate: page.Approximate,
		Timing: persistence.BillingTiming{
			PageInterval:  opts.PageInterval,
			RoundInterval: opts.RoundInterval,
			RoundGap:      opts.RoundGap,
			Jitter:        jitter,
		},
	})
}

// jitterDuration 返回本次分页的随机抖动（0..PageJitter）；测试可注入 jitter。
func (w *Worker) jitterDuration(max time.Duration) time.Duration {
	if w.jitter != nil {
		return w.jitter()
	}
	if max <= 0 {
		return 0
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(max)+1))
	if err != nil {
		return 0
	}
	return time.Duration(n.Int64())
}

// newReadID 生成一次分页读的关联 ID（只用于日志串联，不含任何敏感信息）。
func newReadID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%016x", uint64(time.Now().UnixNano()))
	}
	return hex.EncodeToString(buf)
}

// billingRef 把账本关联 ID（client:<id>）折成日志用的短哈希，不打印原始关联 ID
// （FR-BILL-012：billing_ref 是哈希）。
func billingRef(upstreamID string) string {
	sum := sha256.Sum256([]byte(upstreamID))
	return hex.EncodeToString(sum[:8])
}

// logMatched 在事务提交后记录匹配事件（FR-BILL-012）。金额不写日志，只记是否取到；
// 原始 client 关联 ID 只输出哈希。
func (w *Worker) logMatched(matches []persistence.BillingMatch, probes []persistence.ProbeBillingMatch) {
	for _, m := range matches {
		args := []any{
			"requestId", m.RequestID,
			"sequence", m.Sequence,
			"accountId", m.AccountID,
			"billingRef", billingRef(m.UpstreamID),
			"costSource", m.CostSource,
			"costPresent", m.CostPresent,
		}
		if m.InputTokens != nil {
			args = append(args, "inputTokens", *m.InputTokens)
		}
		if m.OutputTokens != nil {
			args = append(args, "outputTokens", *m.OutputTokens)
		}
		if m.CacheRead != nil {
			args = append(args, "cacheReadTokens", *m.CacheRead)
		}
		if m.CacheCreation != nil {
			args = append(args, "cacheWriteTokens", *m.CacheCreation)
		}
		w.logger.Info("billing.request_matched", args...)
	}
	for _, p := range probes {
		w.logger.Info("billing.probe_matched",
			"eventId", p.EventID,
			"accountId", p.AccountID,
			"tokenId", p.TokenID,
			"model", p.Model,
			"billingRef", billingRef(domain.Sub2APIBillingRequestID(p.ExternalID)),
			"costPresent", p.CostPresent)
	}
}

// logTimeText 输出日志用的 RFC3339 时间文本；零值输出空串（不伪造时间）。
func logTimeText(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// billingTaskLogModel 返回日志/遥测里的任务展示名：账号日任务为 "*"（全部模型），
// 旧模型级任务保留原始拼写。
func billingTaskLogModel(task persistence.BillingTask) string {
	if task.AccountDay {
		return billingAllModelsLabel
	}
	return task.Model
}

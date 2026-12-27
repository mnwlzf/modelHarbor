// Package modelpool 实现模型池主动探测 worker、证据写入与路由/渠道自动维护。
//
// 需求编号：
//   - MH-SPEC-04 FR-POOL-001（目录是候选来源）、003（路由自动生成）、004（删除不复活）、
//     009（探测请求形态）、010（预算与并发）、011（判定与归因）、013（探测正文不落库）、
//     015/016（调度节拍与四档优先级）、017（排期）、018（发现额度）、019（流量新鲜期停探）、
//     022（决策留痕）、024/025（证据身份与有效期）、029/030/031（协议支持发现）、
//     033（证据失效触发）
//   - MH-SPEC-05 FR-RT-001（路由自动维护）、005（停用的传播）
//   - MH-SPEC-06 FR-PROTO-013/033（M3 转换链探测与转换证据，docs/plan-m3.md §3）
package modelpool

import (
	"context"
	"errors"
	"log/slog"
	"sort"
	"strconv"
	"sync"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/platform"
	"modelharbor/internal/secure"
)

// 调度上限与默认值（MH-SPEC-04 FR-POOL-010 表格）。
const (
	DefaultInterval          = 15 * time.Second
	DefaultConcurrency       = 3
	DefaultTimeout           = 45 * time.Second
	DefaultSiteRatePerMinute = 2
	DefaultSiteRatePerHour   = 30
	// DefaultValidity 是主动探测通过后的默认证据有效期，与 probe_settings.activeValidityHours 默认值一致。
	DefaultValidity = 24 * time.Hour

	// leaseTTL 是工作租约（进程崩溃后自动过期），FR-POOL-010。
	leaseTTL = 5 * time.Minute
	// manualTargetTTL 是定向人工探测请求的最长等待时间；到期未执行则丢弃，
	// 不允许一次人工操作把整个实例长期切到高优先级档（FR-POOL-044）。
	ManualTargetTTL = time.Minute
	// recoveryEvery 是同一 Key 存在健康 passed 行时，普通轮次中允许 recovery 的最小间隔：
	// 每 4 个「有恢复任务可做」的轮次最多 1 次恢复，其余留给复核/转换（FR-POOL-042）。
	recoveryEvery = 4
	// accountBackoff 是账号级拒绝的最小退避，FR-POOL-010/011。
	accountBackoff = 15 * time.Minute
	// unsupportedRetryAfter 是"端点不存在"的复审间隔，FR-POOL-031。
	unsupportedRetryAfter = 30 * 24 * time.Hour
	// capabilityRetryAfter / capabilityRepeatRetryAfter 是能力类失败的休眠阶梯
	//（FR-POOL-045）：首次明确不支持休眠 24h，再次确认拉长到 7 天。
	capabilityRetryAfter       = 24 * time.Hour
	capabilityRepeatRetryAfter = 7 * 24 * time.Hour
	// pathRejectThreshold 是同一路径连续 403 的阈值：达到后按路径级拒绝休眠 24h，
	// 不再把它当作账号级故障每轮恢复，也不牵连同账号其他模型/协议。
	pathRejectThreshold  = 3
	pathRejectRetryAfter = 24 * time.Hour
	// transportGateBackoff 是传输类失败后的站点级短退避，FR-POOL-011。
	transportGateBackoff = time.Minute
)

// 主动探测的档位（FR-POOL-016）。原生探测只有 manual / recovery / revalidation 三档：
// "从未验证"的组合归首探队列（FR-POOL-038），不再有原生 discovery / bootstrap 档；
// TierDiscovery 只用于按需的转换链探测。
const (
	TierManual       = "manual"
	TierRecovery     = "recovery"
	TierRevalidation = "revalidation"
	TierDiscovery    = "discovery"
)

// 决策值（FR-POOL-022：每次 tick 看过某个 Key 就落一条决策）。
const (
	decisionProbed  = "probed"
	decisionSkipped = "skipped"
)

// 决策原因码（FR-POOL-022 权威清单；未列出的档位用 tier 表示）。
const (
	reasonNotDue         = "not_due"
	reasonQueueEmpty     = "queue_empty"
	reasonBudgetRate     = "budget_rate"
	reasonGateCooldown   = "gate_cooldown"
	reasonBackoff        = "backoff"
	reasonTrafficFresh   = "traffic_fresh"
	reasonLeaseHeld      = "lease_held"
	reasonCredential     = "credential"
	reasonRecoveryBudget = "recovery_budget"
)

// 同源预算的 kind（model_pool_origin_reads.kind）。
// kindDiscovery 主动探测已不再写入（pending 归首探队列，FR-POOL-038）；保留给历史行与回归断言。
const (
	kindProbe     = "probe"
	kindDiscovery = "discovery"
)

// Options 是 worker 的可调上限（测试显式覆盖用）。
// 零值表示"未覆盖"：运行时改用全局探测策略 probe_settings 的 active* 设置；
// 非零字段优先于持久化设置（例如现有测试用 60ms 的 Timeout 覆盖设置值）。
type Options struct {
	Interval          time.Duration
	Concurrency       int
	Timeout           time.Duration
	SiteRatePerMinute int
	SiteRatePerHour   int
}

// activePlan 是一轮主动探测实际采用的参数快照（FR-POOL-010/016/024/038）。
// 一个轮次内的规划（同源速率、证据有效期、并发）与执行（单次超时、有效期）都取自这一份，
// 保证整轮一致；下一轮重新读取保存的设置。
type activePlan struct {
	Concurrency       int
	Timeout           time.Duration
	SiteRatePerMinute int
	SiteRatePerHour   int
	Validity          time.Duration
}

// activePlanOf 把持久化的 active* 设置与 Options 显式覆盖合并为本轮有效参数：
//   - Options 字段 >0 时优先（测试显式覆盖）；
//   - 为零时使用 probe_settings 的 active* 值；
//   - 设置本身缺省/非正时回退旧默认值（与 domain.DefaultProbeSettings 一致）。
func activePlanOf(settings domain.ProbeSettings, opts Options) activePlan {
	plan := activePlan{
		Concurrency:       settings.ActiveConcurrency,
		Timeout:           time.Duration(settings.ActiveTimeoutSeconds) * time.Second,
		SiteRatePerMinute: settings.ActiveSiteRatePerMinute,
		SiteRatePerHour:   settings.ActiveSiteRatePerHour,
		Validity:          time.Duration(settings.ActiveValidityHours) * time.Hour,
	}
	// 旧库/损坏 JSON 可能出现非正值：回退到与旧常量一致的默认值，避免零并发/零超时。
	if plan.Concurrency <= 0 {
		plan.Concurrency = DefaultConcurrency
	}
	if plan.Timeout <= 0 {
		plan.Timeout = DefaultTimeout
	}
	if plan.SiteRatePerMinute <= 0 {
		plan.SiteRatePerMinute = DefaultSiteRatePerMinute
	}
	if plan.SiteRatePerHour <= 0 {
		plan.SiteRatePerHour = DefaultSiteRatePerHour
	}
	if plan.Validity <= 0 {
		plan.Validity = DefaultValidity
	}
	// Options 显式覆盖（测试注入）优先于持久化设置。
	if opts.Concurrency > 0 {
		plan.Concurrency = opts.Concurrency
	}
	if opts.Timeout > 0 {
		plan.Timeout = opts.Timeout
	}
	if opts.SiteRatePerMinute > 0 {
		plan.SiteRatePerMinute = opts.SiteRatePerMinute
	}
	if opts.SiteRatePerHour > 0 {
		plan.SiteRatePerHour = opts.SiteRatePerHour
	}
	return plan
}

// activeIntervalOf 返回主动探测循环的下一轮节拍：Options.Interval 显式覆盖优先，
// 否则取设置 activeIntervalSeconds，设置缺省时回退 15 秒。
func activeIntervalOf(settings domain.ProbeSettings, opts Options) time.Duration {
	if opts.Interval > 0 {
		return opts.Interval
	}
	if settings.ActiveIntervalSeconds > 0 {
		return time.Duration(settings.ActiveIntervalSeconds) * time.Second
	}
	return DefaultInterval
}

// Worker 是池维护与探测调度器。它只读本地事实，唯一出网口是 platform.Adapter。
type Worker struct {
	store   *persistence.Store
	vault   *secure.Vault
	clock   *bizclock.Clock
	adapter platform.Adapter
	logger  *slog.Logger
	opts    Options

	trigger   chan struct{}
	runMu     sync.Mutex // 防止上一轮未结束时叠加执行
	decisions decisionTrace

	// manualMu 保护定向人工探测请求：只把点名的那一行临时提到 manual 档。
	manualMu         sync.Mutex
	manualNative     map[manualNativeTarget]time.Time
	manualConversion map[manualConversionTarget]time.Time

	// recoveryDenied 是每 Key 自上次 recovery 以来被配额挡下的次数；
	// 仅由单轮 RunOnce 的串行规划路径读写。
	recoveryDenied map[int64]int
}

type manualNativeTarget struct {
	TokenID  int64
	Model    string
	Protocol string
}

type manualConversionTarget struct {
	TokenID          int64
	Model            string
	ClientProtocol   string
	UpstreamProtocol string
}

// New 构造 worker；logger/clock 为空时取安全默认值。
// opts 原样保留：零值不在构造时补默认，而是在每轮运行时结合已保存的 active* 设置解析，
// 这样保存的新设置下一轮即可生效，同时 Options 的非零字段仍可显式覆盖。
func New(store *persistence.Store, vault *secure.Vault, clock *bizclock.Clock,
	adapter platform.Adapter, logger *slog.Logger, opts Options) *Worker {
	if logger == nil {
		logger = slog.Default()
	}
	if clock == nil {
		clock = bizclock.New(time.UTC)
	}
	return &Worker{
		store:            store,
		vault:            vault,
		clock:            clock,
		adapter:          adapter,
		logger:           logger,
		opts:             opts,
		trigger:          make(chan struct{}, 1),
		manualNative:     make(map[manualNativeTarget]time.Time),
		manualConversion: make(map[manualConversionTarget]time.Time),
		recoveryDenied:   make(map[int64]int),
	}
}

// Start 启动主动探测的维护/复审循环：启动先跑一次，每轮结束后按当前有效节拍
// （Options.Interval 覆盖 → 设置 activeIntervalSeconds → 默认 15 秒）新建 timer，
// 并响应 Trigger 立即唤醒（FR-POOL-015/038）。保存新 interval 后下一轮生效。
// 首次探测由完全独立的首探队列执行（FirstWorker，FR-POOL-038），不经过这里。
func (w *Worker) Start(ctx context.Context) {
	go func() {
		w.runOnceLogged(ctx)
		for {
			interval := w.interval(ctx)
			timer := time.NewTimer(interval)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			case <-w.trigger:
				timer.Stop()
			}
			w.runOnceLogged(ctx)
		}
	}()
}

// interval 读取当前有效的主动探测节拍；读取设置失败时仍尊重 Options.Interval 或回退默认值。
func (w *Worker) interval(ctx context.Context) time.Duration {
	settings, err := w.store.GetProbeSettings(ctx)
	if err != nil {
		settings = domain.ProbeSettings{}
	}
	return activeIntervalOf(settings, w.opts)
}

// loadTopology 读取站点/账号映射，供调度使用（主动探测与首探队列共用只读事实）。
func loadTopology(ctx context.Context, store *persistence.Store) ([]domain.UpstreamToken, map[int64]domain.Site, map[int64]domain.Account, error) {
	tokens, err := store.ListAllTokens(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	sites, err := store.ListSites(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	siteByID := make(map[int64]domain.Site, len(sites))
	for _, s := range sites {
		siteByID[s.ID] = s
	}
	accounts := make(map[int64]domain.Account)
	for _, s := range sites {
		list, err := store.ListAccounts(ctx, s.ID)
		if err != nil {
			return nil, nil, nil, err
		}
		for _, a := range list {
			accounts[a.ID] = a
		}
	}
	return tokens, siteByID, accounts, nil
}

// runTasks 并发执行本轮任务（最多 concurrency 个）。
// 信号量每轮按有效并发新建（RunOnce 的 runMu 保证一轮不重叠），
// 信号量在真正执行任务的 goroutine 内获取槽位，因此并发上限作用于实际出网的探测。
func (w *Worker) runTasks(ctx context.Context, tasks []probeTask, concurrency int) []error {
	if len(tasks) == 0 {
		return nil
	}
	if concurrency <= 0 {
		concurrency = DefaultConcurrency
	}
	sem := make(chan struct{}, concurrency)
	var (
		wg   sync.WaitGroup
		mu   sync.Mutex
		errs []error
	)
	for _, task := range tasks {
		wg.Add(1)
		go func(task probeTask) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if err := w.runProbe(ctx, task); err != nil {
				w.logger.Warn("model pool probe failed",
					"tokenId", task.token.ID, "model", task.probe.Model,
					"protocol", task.probe.Protocol, "error", err.Error())
				mu.Lock()
				errs = append(errs, err)
				mu.Unlock()
			}
		}(task)
	}
	wg.Wait()
	return errs
}

func (w *Worker) runOnceLogged(ctx context.Context) {
	if err := w.RunOnce(ctx); err != nil && !errors.Is(err, context.Canceled) {
		w.logger.Warn("model pool run failed", "error", err.Error())
	}
}

// Trigger 仅非阻塞地唤醒一轮，让公平调度器按自己的优先级重算，
// 不再把整个实例切成 manual 档（FR-POOL-044）。
func (w *Worker) Trigger() {
	select {
	case w.trigger <- struct{}{}:
	default:
	}
}

// TriggerProbe 请求尽快定向复测一条原生探测行。只提升该 (Key, 模型, 协议)；
// 仍遵守账号退避、计费、启停与同源预算，不改变其他行的优先级。
func (w *Worker) TriggerProbe(tokenID int64, model, protocol string) {
	if tokenID <= 0 || model == "" || protocol == "" {
		return
	}
	now := w.clock.Now()
	w.manualMu.Lock()
	for key, until := range w.manualNative {
		if !until.After(now) {
			delete(w.manualNative, key)
		}
	}
	w.manualNative[manualNativeTarget{tokenID, model, protocol}] = now.Add(ManualTargetTTL)
	w.manualMu.Unlock()
	w.Trigger()
}

// TriggerConversionProbe 定向复测一条转换链 (Key, 模型, 客户端协议, 上游协议)。
func (w *Worker) TriggerConversionProbe(tokenID int64, model, clientProtocol, upstreamProtocol string) {
	if tokenID <= 0 || model == "" || clientProtocol == "" || upstreamProtocol == "" || clientProtocol == upstreamProtocol {
		return
	}
	now := w.clock.Now()
	w.manualMu.Lock()
	for key, until := range w.manualConversion {
		if !until.After(now) {
			delete(w.manualConversion, key)
		}
	}
	w.manualConversion[manualConversionTarget{tokenID, model, clientProtocol, upstreamProtocol}] = now.Add(ManualTargetTTL)
	w.manualMu.Unlock()
	w.Trigger()
}

// manualTargetsFor 返回该 Key 当前有效的定向请求快照；不删除，执行选中后再 clear。
func (w *Worker) manualTargetsFor(tokenID int64, now time.Time) ([]manualNativeTarget, []manualConversionTarget) {
	w.manualMu.Lock()
	defer w.manualMu.Unlock()
	var native []manualNativeTarget
	var conversion []manualConversionTarget
	for key, until := range w.manualNative {
		if !until.After(now) {
			delete(w.manualNative, key)
			continue
		}
		if key.TokenID == tokenID {
			native = append(native, key)
		}
	}
	for key, until := range w.manualConversion {
		if !until.After(now) {
			delete(w.manualConversion, key)
			continue
		}
		if key.TokenID == tokenID {
			conversion = append(conversion, key)
		}
	}
	return native, conversion
}

func (w *Worker) clearManualTarget(key manualNativeTarget) {
	w.manualMu.Lock()
	delete(w.manualNative, key)
	w.manualMu.Unlock()
}

func (w *Worker) clearManualConversionTarget(key manualConversionTarget) {
	w.manualMu.Lock()
	delete(w.manualConversion, key)
	w.manualMu.Unlock()
}

// RunOnce 执行一轮：幂等补建 → 目录对账 → 逐 Key 取一件到期工作 → 并发探测。
// 它是测试入口，同时被 Start 的 ticker 与 Trigger 调用（FR-POOL-015）。
//
// FR-POOL-050：AccountBudget.Enabled=true 时走账号预算/互借/错峰的新调度；
// 关闭时完整回到旧的站点共享 activeSiteRate* 规则（仍遵守独立的错峰/重试开关）。
func (w *Worker) RunOnce(ctx context.Context) error {
	if !w.runMu.TryLock() {
		// 上一轮还在跑：本轮直接跳过，避免同一 Key 被重复调度。
		return nil
	}
	defer w.runMu.Unlock()

	now := w.clock.Now()
	var errs []error

	if err := w.store.PurgeExpiredCooldowns(ctx, now); err != nil {
		w.logger.Warn("model pool cooldown cleanup failed", "error", err.Error())
		errs = append(errs, err)
	}

	// FR-POOL-001/003/004：每轮先做一次幂等补建与目录对账。
	if err := w.Maintain(ctx, now); err != nil {
		w.logger.Warn("model pool maintain failed", "error", err.Error())
		errs = append(errs, err)
	}

	// 全局探测策略每轮读一次：保存后下一轮即生效（FR-POOL-038/039）。
	settings, err := w.store.GetProbeSettings(ctx)
	if err != nil {
		return errors.Join(append(errs, err)...)
	}
	if !settings.ActiveEnabled {
		// activeEnabled=false：已执行清理与维护（只读写本地事实、不出网），
		// 但不再规划/执行任何探针，定向人工复测也停止规划；返回已有 errs。
		return errors.Join(errs...)
	}

	tokens, siteByID, accounts, err := loadTopology(ctx, w.store)
	if err != nil {
		return errors.Join(append(errs, err)...)
	}
	if len(tokens) == 0 {
		return errors.Join(errs...)
	}

	// 本轮规划与执行共用同一份有效参数（持久化 active* + Options 显式覆盖）。
	plan := activePlanOf(settings, w.opts)
	cycle, err := w.buildPolicyCycle(ctx, now, settings, tokens, siteByID, accounts)
	if err != nil {
		return errors.Join(append(errs, err)...)
	}

	// FR-POOL-052：旧记录一次性铺开（只处理 offset<0 的 passed active 行，不改有效期）。
	if settings.Scheduling.StaggerEnabled {
		if _, err := w.store.BackfillStaggerSchedules(ctx, settings, now); err != nil {
			w.logger.Warn("model pool stagger backfill failed", "error", err.Error())
			errs = append(errs, err)
		}
	}

	if !settings.AccountBudget.Enabled {
		tasks := make([]probeTask, 0, len(tokens))
		for _, token := range tokens {
			task, err := w.planTokenLegacy(ctx, token, siteByID, accounts, now, settings, plan, cycle)
			if err != nil {
				w.logger.Warn("model pool schedule failed", "tokenId", token.ID, "error", err.Error())
				errs = append(errs, err)
				continue
			}
			if task != nil {
				tasks = append(tasks, *task)
			}
		}
		// 最多 plan.Concurrency 个探测并发（FR-POOL-010）；每个 Key 一件工作且串行领取。
		return errors.Join(append(errs, w.runTasks(ctx, tasks, plan.Concurrency)...)...)
	}

	errs = append(errs, w.runAccountBudgetOnce(ctx, now, settings, plan, cycle, tokens, siteByID, accounts)...)
	return errors.Join(errs...)
}

// budgetCandidate 是本轮已通过静态准入与策略过滤、尚未占用预算/租约的候选。
type budgetCandidate struct {
	token    domain.UpstreamToken
	site     domain.Site
	account  domain.Account
	work     *probeWork
	meta     candidateMeta
	planned  decisionDetail
	workKind string
}

// runAccountBudgetOnce 执行 FR-POOL-050/051/052 的账号预算调度：
// 先按全局优先级排序候选，再逐件拿租约、原子占预算（含同站点借入）并执行。
func (w *Worker) runAccountBudgetOnce(ctx context.Context, now time.Time,
	settings domain.ProbeSettings, plan activePlan, cycle probePolicyCycle,
	tokens []domain.UpstreamToken, siteByID map[int64]domain.Site,
	accounts map[int64]domain.Account) []error {
	var errs []error
	probes, err := w.store.ListAllProbes(ctx)
	if err != nil {
		return []error{err}
	}
	probesByToken := make(map[int64][]domain.Probe, len(tokens))
	for _, p := range probes {
		probesByToken[p.TokenID] = append(probesByToken[p.TokenID], p)
	}
	early := computeEarlyReviews(probes, tokens, accounts, siteByID, settings, now)

	uses := map[string]time.Time{}
	if days := settings.Scheduling.PriorityRecentUseDays; days > 0 {
		found, err := w.store.ListRecentTargetUses(ctx, now.Add(-time.Duration(days)*24*time.Hour))
		if err != nil {
			w.logger.Warn("model pool recent target uses failed", "error", err.Error())
			errs = append(errs, err)
		} else {
			uses = found
		}
	}
	routes, err := w.store.ListRoutes(ctx)
	if err != nil {
		w.logger.Warn("model pool route priorities failed", "error", err.Error())
		errs = append(errs, err)
	}
	deps := routeDependencies(routes)
	operator := candidatePriorityTargets(settings.Scheduling.PriorityTargets)

	candidates := make([]budgetCandidate, 0, len(tokens))
	for _, token := range tokens {
		work, skip, err := w.selectWork(ctx, token, siteByID, accounts, now, settings, plan, cycle,
			probesByToken[token.ID], early)
		if err != nil {
			w.logger.Warn("model pool schedule failed", "tokenId", token.ID, "error", err.Error())
			errs = append(errs, err)
			continue
		}
		if work == nil {
			if skip != "" {
				if err := w.recordDecision(ctx, token.ID, decisionSkipped, skip, "", now); err != nil {
					errs = append(errs, err)
				}
			}
			continue
		}
		site, ok := siteByID[token.SiteID]
		if !ok {
			continue
		}
		account, ok := accounts[token.AccountID]
		if !ok {
			continue
		}
		kind := probeWorkKind(work)
		target := probeTargetOf(work.probe)
		recentKey := targetStorageKey(target.TokenID, target.Model, target.Protocol)
		lastUse, hasUse := uses[recentKey]
		meta := candidateMeta{
			rank: candidateClassRank(work), early: work.early, kind: kind,
			protect: isRecentUse(lastUse, hasUse, settings.Scheduling.PriorityRecentUseDays, now) ||
				routeDependencyOf(deps, target),
			operator:  operator[target],
			failCount: work.probe.FailCount,
			model:     work.probe.Model, protocol: work.probe.Protocol,
			client: work.clientProtocol, tokenID: token.ID,
		}
		switch kind {
		case "renewal":
			if work.probe.DueAt != nil {
				meta.deadline = *work.probe.DueAt
			} else if work.probe.ValidUntil != nil {
				meta.deadline = *work.probe.ValidUntil
			}
		case "retry", "conversion":
			if work.probe.NextAt != nil {
				meta.deadline = *work.probe.NextAt
			}
		}
		candidates = append(candidates, budgetCandidate{
			token: token, site: site, account: account, work: work, meta: meta,
			planned: workDetail(work, now, false), workKind: kind,
		})
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidateLess(candidates[i].meta, candidates[j].meta) })

	roundID := "active:" + strconv.FormatInt(now.UnixNano(), 10)
	gates := make(map[int64]*time.Time)
	gateLoaded := make(map[int64]bool)
	tasks := make([]probeTask, 0, len(candidates))
	for _, cand := range candidates {
		if !gateLoaded[cand.site.ID] {
			gate, err := w.store.GetGate(ctx, siteOriginKey(cand.site.ID))
			if err != nil {
				errs = append(errs, err)
				continue
			}
			gates[cand.site.ID] = gate
			gateLoaded[cand.site.ID] = true
		}
		if gate := gates[cand.site.ID]; gate != nil && gate.After(now) {
			if err := w.recordDecisionDetail(ctx, cand.token.ID, decisionSkipped, reasonGateCooldown,
				cand.work.tier, now, cand.planned); err != nil {
				errs = append(errs, err)
			}
			continue
		}
		acquired, err := w.store.AcquirePoolLease(ctx, cand.token.ID, now.Add(leaseTTL))
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if !acquired {
			if err := w.recordDecisionDetail(ctx, cand.token.ID, decisionSkipped, reasonLeaseHeld,
				cand.work.tier, now, cand.planned); err != nil {
				errs = append(errs, err)
			}
			continue
		}
		res, err := w.store.ReserveProbeBudget(ctx, persistence.ProbeBudgetRequest{
			Token: cand.token, Site: cand.site, Account: cand.account,
			WorkKind: cand.workKind, Model: cand.work.probe.Model,
			Protocol: cand.work.probe.Protocol, ClientProtocol: cand.work.clientProtocol,
			Now: now, Settings: settings, RoundID: roundID,
		})
		if err != nil {
			_ = w.store.ReleasePoolLease(context.WithoutCancel(ctx), cand.token.ID)
			errs = append(errs, err)
			continue
		}
		if !res.OK {
			_ = w.store.ReleasePoolLease(context.WithoutCancel(ctx), cand.token.ID)
			reason := res.Reason
			if reason == "" {
				reason = reasonBudgetAccount
			}
			if err := w.recordDecisionDetail(ctx, cand.token.ID, decisionSkipped, reason,
				cand.work.tier, now, cand.planned); err != nil {
				errs = append(errs, err)
			}
			continue
		}
		if cand.work.manualNative != nil {
			w.clearManualTarget(*cand.work.manualNative)
		}
		if cand.work.manualConversion != nil {
			w.clearManualConversionTarget(*cand.work.manualConversion)
		}
		tasks = append(tasks, probeTask{
			token: cand.token, site: cand.site, probe: cand.work.probe, tier: cand.work.tier,
			clientProtocol: cand.work.clientProtocol, timeout: plan.Timeout,
			validity:      modelValidity(settings, cand.work.probe.Model, plan.Validity),
			reservationID: res.ID, budgetSourceID: res.SourceAccountID,
			budgetBorrowed: res.Borrowed, workKind: cand.workKind, early: cand.work.early,
			roundID: roundID,
		})
	}
	return append(errs, w.runTasks(ctx, tasks, plan.Concurrency)...)
}

// selectWork 为单个上游 Key 选出本轮候选工作，但暂不检查站点 gate、不占预算、不拿租约。
// 它覆盖静态准入、计费/治理/账号退避、定向人工、类别/覆盖/恢复上限过滤与正常排期。
//
// 返回 (nil, "", nil) 表示该 Key 当前不参与自动调度（启停/计费未就绪等），
// 返回 (nil, reason, nil) 表示需要落一条 skipped 决策。
func (w *Worker) selectWork(ctx context.Context, token domain.UpstreamToken,
	siteByID map[int64]domain.Site, accounts map[int64]domain.Account,
	now time.Time, probeSettings domain.ProbeSettings, plan activePlan, cycle probePolicyCycle,
	probes []domain.Probe, early map[probeTarget]bool) (*probeWork, string, error) {

	site, ok := siteByID[token.SiteID]
	if !ok || !site.Enabled || !token.Enabled {
		// 三层启停是运行时判定，不级联写库（MH-SPEC-01 不变量 9 / FR-POOL-002）。
		return nil, "", nil
	}
	account, ok := accounts[token.AccountID]
	if !ok || !account.Enabled {
		return nil, "", nil
	}

	state, err := w.store.GetPoolState(ctx, token.ID)
	if err != nil {
		return nil, "", err
	}
	cfg := state.Config
	if !cfg.Enabled || !cfg.AutoProbe {
		return nil, "", nil
	}

	// 只探余额型来源：订阅/未确认不参与（FR-POOL-008）。
	settings, err := w.store.GetTokenSettings(ctx, token.ID)
	if err != nil {
		return nil, "", err
	}
	if ready, _ := settings.BillingReady(now); !ready {
		return nil, "", nil
	}
	// FR-POOL-046：余额耗尽、管理快照过期、上游 Key 不可用等治理阻塞不是健康事实，
	// 不花探测预算反复试；等余额/快照/凭证恢复后下一轮自动重新评估。
	if blocked, err := w.store.UpstreamStatusReason(ctx, token.ID, now); err != nil {
		return nil, "", err
	} else if blocked != "" {
		return nil, blocked, nil
	}

	// 账号级退避未到期 → 整账号暂停（FR-POOL-011/054）。
	backoff, _, err := w.store.GetAccountBackoff(ctx, token.AccountID)
	if err != nil {
		return nil, "", err
	}
	if backoff != nil && backoff.After(now) {
		return nil, reasonBackoff, nil
	}

	if probes == nil {
		probes, err = w.store.ListProbesByToken(ctx, token.ID)
		if err != nil {
			return nil, "", err
		}
	}

	// FR-POOL-042/044：人工只按定向目标临时优先；普通轮次始终按
	// 健康复核/提前 → 瞬态恢复（限额）→ 能力休眠复验 → 转换探测 的顺序选择。
	var work *probeWork
	var skip string
	nativeTargets, conversionTargets := w.manualTargetsFor(token.ID, now)
	for _, target := range nativeTargets {
		for i := range probes {
			p := probes[i]
			if (p.Owner == "" || p.Owner == domain.ProbeOwnerActive) &&
				p.Model == target.Model && p.Protocol == target.Protocol && p.Status != domain.ProbePending {
				targetCopy := target
				work = &probeWork{probe: p, tier: TierManual, manualNative: &targetCopy}
				break
			}
		}
		if work != nil {
			break
		}
	}
	var conversions []domain.ConversionProbe
	if work == nil && len(conversionTargets) > 0 {
		conversions, err = w.store.ListConversionProbesByToken(ctx, token.ID)
		if err != nil {
			return nil, "", err
		}
		for _, target := range conversionTargets {
			for i := range conversions {
				row := conversions[i]
				if row.Model == target.Model && row.ClientProtocol == target.ClientProtocol &&
					row.UpstreamProtocol == target.UpstreamProtocol {
					targetCopy := target
					work = conversionWork(row, TierManual)
					work.manualConversion = &targetCopy
					break
				}
			}
			if work != nil {
				break
			}
		}
	}
	if work == nil {
		// FR-POOL-048：类别开关、图像覆盖 K、恢复上限只作用于普通自动档；
		// 定向人工复测在上方处理，不被这些自动策略挡住。
		// FR-POOL-055：textHot 只保留观测，不再跳过已到期的复核。
		scheduledProbes := make([]domain.Probe, 0, len(probes))
		var classDisabled, coverageSaturated, recoveryExhausted bool
		for _, p := range probes {
			if p.Owner != "" && p.Owner != domain.ProbeOwnerActive {
				// pending 行归首探队列；类别/覆盖限制只判断主动探测的行。
				continue
			}
			policy := modelPolicy(probeSettings, p.Model)
			if !policy.Enabled {
				classDisabled = true
				continue
			}
			if policy.CoverageK > 0 && !cycle.imageCovered[targetOfProbe(p)] {
				coverageSaturated = true
				continue
			}
			if p.Status != domain.ProbePassed && policy.MaxRecoveryAttempts > 0 &&
				p.FailCount > policy.MaxRecoveryAttempts {
				recoveryExhausted = true
				continue
			}
			scheduledProbes = append(scheduledProbes, p)
		}
		// FR-POOL-055：流量延迟按同一 Key+模型+同一种调用方式判断；只对失败重试生效，
		// passed 到期续期先于延迟并被 chooseWork 优先选出。
		delayed := func(p domain.Probe) bool {
			delay := modelPolicy(probeSettings, p.Model).TrafficDelayMinutes
			if delay <= 0 {
				return false
			}
			last, ok := cycle.lastTraffic[domain.ProbeTrafficTarget{
				TokenID: p.TokenID, Model: p.Model, Protocol: p.Protocol,
			}]
			return ok && last.After(now.Add(-time.Duration(delay)*time.Minute))
		}
		work, skip = chooseWork(scheduledProbes, now, chooseWorkOptions{
			validityFor: func(model string) time.Duration {
				return modelValidity(probeSettings, model, plan.Validity)
			},
			staggerEnabled: probeSettings.Scheduling.StaggerEnabled,
			delayed:        delayed,
			early:          early,
		})
		// FR-POOL-052 / DEC-052: the old 1-of-4 recovery quota belongs only to
		// the legacy shared-site path. In v2 the global order + account budget
		// decide retries; leaving this guard active would silently override it.
		if probeSettings.AccountBudget.Enabled {
			delete(w.recoveryDenied, token.ID)
		} else if work != nil && work.tier == TierRecovery && !w.allowRecovery(token.ID, probes) {
			work = nil
			skip = reasonRecoveryBudget
		}
		if work == nil {
			if conversions == nil {
				conversions, err = w.store.ListConversionProbesByToken(ctx, token.ID)
				if err != nil {
					return nil, "", err
				}
			}
			scheduledConversions := make([]domain.ConversionProbe, 0, len(conversions))
			for _, row := range conversions {
				policy := modelPolicy(probeSettings, row.Model)
				if !policy.Enabled {
					classDisabled = true
					continue
				}
				if policy.CoverageK > 0 && !cycle.imageCovered[domain.ProbeTrafficTarget{
					TokenID: row.TokenID, Model: row.Model, Protocol: row.UpstreamProtocol,
				}] {
					coverageSaturated = true
					continue
				}
				if policy.MaxRecoveryAttempts > 0 && row.FailCount > policy.MaxRecoveryAttempts {
					recoveryExhausted = true
					continue
				}
				scheduledConversions = append(scheduledConversions, row)
			}
			if len(scheduledConversions) > 0 {
				cwork, cskip := chooseConversionWork(scheduledConversions, now)
				if cwork != nil {
					work = cwork
					skip = ""
				} else if skip != reasonRecoveryBudget {
					skip = cskip
				}
			}
		}
		if work == nil && (skip == "" || skip == reasonQueueEmpty || skip == reasonNotDue ||
			skip == reasonTrafficFresh || skip == reasonRetryPaused) {
			switch {
			case classDisabled:
				skip = reasonModelClassDisabled
			case coverageSaturated:
				skip = reasonCoverageSaturated
			case recoveryExhausted:
				skip = reasonImageRecoveryLimit
			}
		}
	}
	return work, skip, nil
}

// planTokenLegacy 是 AccountBudget.Enabled=false 时的旧站点共享预算调度（FR-POOL-050 回退）。
// 自动策略（错峰/自适应重试/账号级错误隔离）仍由各自开关独立控制。
func (w *Worker) planTokenLegacy(ctx context.Context, token domain.UpstreamToken,
	siteByID map[int64]domain.Site, accounts map[int64]domain.Account,
	now time.Time, probeSettings domain.ProbeSettings, plan activePlan, cycle probePolicyCycle) (*probeTask, error) {

	work, skip, err := w.selectWork(ctx, token, siteByID, accounts, now, probeSettings, plan, cycle, nil, nil)
	if err != nil {
		return nil, err
	}
	if work == nil {
		if skip == "" {
			return nil, nil
		}
		return nil, w.recordDecision(ctx, token.ID, decisionSkipped, skip, "", now)
	}
	planned := workDetail(work, now, false)

	site := siteByID[token.SiteID]
	origin := siteOriginKey(site.ID)
	// 站点访问间隔：传输类失败达到多账号阈值后的短退避（FR-POOL-054）。
	gate, err := w.store.GetGate(ctx, origin)
	if err != nil {
		return nil, err
	}
	if gate != nil && gate.After(now) {
		return nil, w.recordDecisionDetail(ctx, token.ID, decisionSkipped, reasonGateCooldown, work.tier, now, planned)
	}

	// 旧站点闸门：先扣预算再联网（legacy 模式使用 activeSiteRate*）。
	if work.tier != TierManual {
		minuteCount, err := w.store.CountOriginReads(ctx, origin, kindProbe, now.Add(-time.Minute))
		if err != nil {
			return nil, err
		}
		if minuteCount >= plan.SiteRatePerMinute {
			return nil, w.recordDecisionDetail(ctx, token.ID, decisionSkipped, reasonBudgetRate, work.tier, now, planned)
		}
		hourCount, err := w.store.CountOriginReads(ctx, origin, kindProbe, now.Add(-time.Hour))
		if err != nil {
			return nil, err
		}
		if hourCount >= plan.SiteRatePerHour {
			return nil, w.recordDecisionDetail(ctx, token.ID, decisionSkipped, reasonBudgetRate, work.tier, now, planned)
		}
	}

	// 工作租约：同一 Key 在任一时刻只有一个 worker 在探测（FR-POOL-010）。
	acquired, err := w.store.AcquirePoolLease(ctx, token.ID, now.Add(leaseTTL))
	if err != nil {
		return nil, err
	}
	if !acquired {
		return nil, w.recordDecisionDetail(ctx, token.ID, decisionSkipped, reasonLeaseHeld, work.tier, now, planned)
	}
	if work.manualNative != nil {
		w.clearManualTarget(*work.manualNative)
	}
	if work.manualConversion != nil {
		w.clearManualConversionTarget(*work.manualConversion)
	}
	return &probeTask{
		token: token, site: site, probe: work.probe, tier: work.tier,
		clientProtocol: work.clientProtocol,
		timeout:        plan.Timeout, validity: modelValidity(probeSettings, work.probe.Model, plan.Validity),
		workKind: probeWorkKind(work), early: work.early,
	}, nil
}

// modelValidity 返回该类主动探测通过后的证据有效期（FR-POOL-048）。
func modelValidity(settings domain.ProbeSettings, model string, fallback time.Duration) time.Duration {
	validity := time.Duration(modelPolicy(settings, model).ValidityHours) * time.Hour
	if validity <= 0 {
		return fallback
	}
	return validity
}

// probeWork 是一件待执行的探测工作（(Key, 模型, 协议) × 档位）。
type probeWork struct {
	probe domain.Probe
	tier  string
	// early 表示 FR-POOL-052 的错峰提前：本行尚未到自己的 due_at，但因未来小时过载，
	// 已进入最早复审窗口（通过 + validity - validity/3）并被提前到本轮。
	early bool
	// clientProtocol 非空表示这是一件转换链探测：probe.Model 是模型、probe.Protocol 是上游协议 P，
	// clientProtocol 是客户端协议 C（plan-m3 §3.2/§3.3）。原生工作为空串。
	clientProtocol   string
	manualNative     *manualNativeTarget
	manualConversion *manualConversionTarget
}

// allowRecovery 给同一 Key 的 recovery 限流：只要该 Key 还有健康 passed 证据，
// 普通轮次每 recoveryEvery 个「有恢复任务」的机会最多执行 1 次恢复，其余留给复核/转换；
// 没有任何健康证据时不额外限制，尽快恢复可用性。
func (w *Worker) allowRecovery(tokenID int64, probes []domain.Probe) bool {
	protected := false
	for _, p := range activeProbes(probes) {
		if p.Status == domain.ProbePassed {
			protected = true
			break
		}
	}
	if !protected {
		delete(w.recoveryDenied, tokenID)
		return true
	}
	if w.recoveryDenied[tokenID] >= recoveryEvery-1 {
		w.recoveryDenied[tokenID] = 0
		return true
	}
	w.recoveryDenied[tokenID]++
	return false
}

// earlierDeadline 比较健康复核的截止时间：valid_until 越早越先做；
// 缺失 valid_until 的 passed 行视为最紧急。同截止时间按 model/protocol 稳定排序。
func earlierDeadline(a, b domain.Probe) bool {
	if a.ValidUntil == nil || b.ValidUntil == nil {
		if a.ValidUntil == nil && b.ValidUntil != nil {
			return true
		}
		if b.ValidUntil == nil && a.ValidUntil != nil {
			return false
		}
	} else if !a.ValidUntil.Equal(*b.ValidUntil) {
		return a.ValidUntil.Before(*b.ValidUntil)
	}
	if a.Model != b.Model {
		return a.Model < b.Model
	}
	return a.Protocol < b.Protocol
}

// activeProbes 只保留归主动探测调度的证据行（owner=active；空值视为 active，兼容旧行）。
func activeProbes(probes []domain.Probe) []domain.Probe {
	out := make([]domain.Probe, 0, len(probes))
	for _, p := range probes {
		if p.Owner == "" || p.Owner == domain.ProbeOwnerActive {
			out = append(out, p)
		}
	}
	return out
}

func due(at *time.Time, now time.Time) bool { return at == nil || !at.After(now) }

// chooseConversionWork 按四档优先级为转换链探测选出一件工作（plan-m3 §3.2；FR-POOL-016）：
// recovery（failed/retry 且 next_at 到期）> discovery（pending 且到期）。
//
// 与原生 chooseWork 的差异：转换链通过是永久证据（FR-POOL-030），普通轮次不再复审已 passed 的行；
// 原生健康复核(P0)与恢复优先于本函数，只有原生没有可做工作或恢复配额未获准时才轮到转换探测。
func chooseConversionWork(rows []domain.ConversionProbe, now time.Time) (*probeWork, string) {
	if len(rows) == 0 {
		return nil, reasonQueueEmpty
	}
	var best *domain.ConversionProbe
	pausedAny := false
	for i := range rows {
		row := &rows[i]
		if (row.Status != domain.ConversionProbeFailed && row.Status != domain.ConversionProbeRetry) || !due(row.NextAt, now) {
			continue
		}
		if row.AutoRetryPaused {
			pausedAny = true
			continue
		}
		if best == nil || conversionRetryEarlier(*row, *best) {
			best = row
		}
	}
	if best != nil {
		return conversionWork(*best, TierRecovery), ""
	}
	for i := range rows {
		row := rows[i]
		if row.Status == domain.ConversionProbePending && due(row.NextAt, now) {
			return conversionWork(row, TierDiscovery), ""
		}
	}
	if pausedAny {
		return nil, reasonRetryPaused
	}
	return nil, reasonNotDue
}

// conversionRetryEarlier 按等待最久（next_at 最早）、失败次数更少、稳定身份排序，
// 让与原生恢复一样遵守 FR-POOL-052/053 的失败重试公平与自适应。
func conversionRetryEarlier(a, b domain.ConversionProbe) bool {
	if a.NextAt != nil || b.NextAt != nil {
		if a.NextAt == nil && b.NextAt != nil {
			return true
		}
		if a.NextAt != nil && b.NextAt == nil {
			return false
		}
		if !a.NextAt.Equal(*b.NextAt) {
			return a.NextAt.Before(*b.NextAt)
		}
	}
	if a.FailCount != b.FailCount {
		return a.FailCount < b.FailCount
	}
	if a.Model != b.Model {
		return a.Model < b.Model
	}
	if a.ClientProtocol != b.ClientProtocol {
		return a.ClientProtocol < b.ClientProtocol
	}
	return a.UpstreamProtocol < b.UpstreamProtocol
}

// conversionWork 把一条转换探测行包装成探测工作：probe.Protocol 记上游协议 P，
// probe.FailCount 供退避阶梯使用；clientProtocol 记客户端协议 C。
func conversionWork(row domain.ConversionProbe, tier string) *probeWork {
	return &probeWork{
		probe: domain.Probe{
			TokenID: row.TokenID, Model: row.Model, Protocol: row.UpstreamProtocol, FailCount: row.FailCount,
		},
		tier:           tier,
		clientProtocol: row.ClientProtocol,
	}
}

func (w *Worker) recordDecision(ctx context.Context, tokenID int64, decision, reason, tier string, now time.Time) error {
	return w.recordDecisionDetail(ctx, tokenID, decision, reason, tier, now, decisionDetail{})
}

// decisionDetail 是可选的调度观测字段（FR-POOL-043）：记录本轮挑选或被挡住的
// 具体 (模型, 协议/客户端协议)、是否真正执行、以及健康复核的剩余宽限。
type decisionDetail struct {
	Model          string
	Protocol       string
	ClientProtocol string
	Selected       bool
	SlackMS        *int64
}

func workDetail(work *probeWork, now time.Time, selected bool) decisionDetail {
	if work == nil {
		return decisionDetail{Selected: selected}
	}
	d := decisionDetail{
		Model:          work.probe.Model,
		Protocol:       work.probe.Protocol,
		ClientProtocol: work.clientProtocol,
		Selected:       selected,
	}
	if work.tier == TierRevalidation && work.probe.ValidUntil != nil {
		slack := work.probe.ValidUntil.Sub(now).Milliseconds()
		d.SlackMS = &slack
	}
	return d
}

func (w *Worker) recordDecisionDetail(ctx context.Context, tokenID int64, decision, reason, tier string, now time.Time, detail decisionDetail) error {
	// FR-POOL-022：被闸门挡住也落一条 skipped + reason，否则"为什么没探测"只剩日志。
	if !w.decisions.allow(tokenID, decision, reason, tier, now) {
		return nil
	}
	return w.store.AddProbeDecisionDetail(ctx, domain.ProbeDecision{
		TokenID: tokenID, Decision: decision, Reason: reason, Tier: tier,
		Model: detail.Model, Protocol: detail.Protocol, ClientProtocol: detail.ClientProtocol,
		Selected: detail.Selected, SlackMS: detail.SlackMS, At: now,
	})
}

func siteOriginKey(siteID int64) string   { return "site:" + strconv.FormatInt(siteID, 10) }
func tokenOriginKey(tokenID int64) string { return "token:" + strconv.FormatInt(tokenID, 10) }

func probeKey(model, protocol string) string { return model + "\x00" + protocol }

// transportBackoff 是传输类失败的退避阶梯 10 → 20 → 40 → 60 分钟，封顶 60 分钟（FR-POOL-017）。
func transportBackoff(failCount int) time.Duration {
	switch {
	case failCount <= 0:
		return 10 * time.Minute
	case failCount == 1:
		return 20 * time.Minute
	case failCount == 2:
		return 40 * time.Minute
	default:
		return 60 * time.Minute
	}
}

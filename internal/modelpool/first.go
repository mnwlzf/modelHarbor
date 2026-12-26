package modelpool

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/platform"
	"modelharbor/internal/protocol"
	"modelharbor/internal/secure"
)

// 首探独立队列（FR-POOL-038 / DEC-014）。
//
// 与主动探测的边界：首探有自己的表（model_pool_first_queue / _reads / _leases）、自己的循环、
// 自己的互斥锁与并发、自己的站点速率与每 Key 每日上限、自己的租约、自己的超时与挑战参数；
// 不共享主动探测的 runMu、同源预算表、站点门与账号退避，也不调用 Maintain。
// 两条队列共享的只有"结果"：证据行（model_pool_probes / protocol_evidence）与路由维护。
//
// 归属：首探只处理 model_pool_probes.owner = first 的组合；给出结论后（通过、明确失败、
// 或尝试次数用尽）把行交回主动探测（owner = active）。
const (
	// TierFirst 是首探探测事件与决策的档位。
	TierFirst = "first"
	// firstLeaseTTL 是首探自己的租约（进程崩溃后自动过期）。
	firstLeaseTTL = 5 * time.Minute

	firstKindProbe = "probe"
	firstKindDaily = "daily"
)

// 首探队列的决策原因码（FR-POOL-022 的 first_* 系列）。
const (
	reasonFirstRateLimited = "first_rate_limited"
	reasonFirstDailyLimit  = "first_daily_limit"
	reasonFirstLeaseHeld   = "first_lease_held"
	reasonFirstExpired     = "first_expired"
)

// FirstWorker 是首探队列的执行器。
type FirstWorker struct {
	store   *persistence.Store
	vault   *secure.Vault
	clock   *bizclock.Clock
	adapter platform.Adapter
	logger  *slog.Logger

	mu        sync.Mutex // 防止上一轮未结束时叠加执行（首探自己的锁，与主动探测无关）
	trigger   chan struct{}
	decisions decisionTrace

	pauseMu    sync.Mutex
	pauseUntil map[string]time.Time

	// FR-POOL-056：首探首批排序的站点模型热度短缓存，避免 2 秒节拍反复扫描调用日志。
	heatMu     sync.Mutex
	heatAt     time.Time
	heatBySite map[int64]map[string]time.Time
}

// NewFirst 构造首探队列执行器；logger/clock 为空时取安全默认值。
func NewFirst(store *persistence.Store, vault *secure.Vault, clock *bizclock.Clock,
	adapter platform.Adapter, logger *slog.Logger) *FirstWorker {
	if logger == nil {
		logger = slog.Default()
	}
	if clock == nil {
		clock = bizclock.New(time.UTC)
	}
	return &FirstWorker{
		store: store, vault: vault, clock: clock, adapter: adapter, logger: logger,
		trigger: make(chan struct{}, 1),
	}
}

// Start 启动首探循环：节拍取 firstIntervalSeconds（每轮重读设置，保存后下一轮生效）。
func (f *FirstWorker) Start(ctx context.Context) {
	go func() {
		f.runOnceLogged(ctx)
		for {
			interval := f.interval(ctx)
			timer := time.NewTimer(interval)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			case <-f.trigger:
				timer.Stop()
			}
			f.runOnceLogged(ctx)
		}
	}()
}

func (f *FirstWorker) interval(ctx context.Context) time.Duration {
	settings, err := f.store.GetProbeSettings(ctx)
	if err != nil || settings.FirstIntervalSeconds <= 0 {
		return time.Duration(domain.DefaultProbeSettings().FirstIntervalSeconds) * time.Second
	}
	return time.Duration(settings.FirstIntervalSeconds) * time.Second
}

// Trigger 非阻塞地请求尽快跑一轮（目录刷新 / probe-reset 后调用）。
func (f *FirstWorker) Trigger() {
	select {
	case f.trigger <- struct{}{}:
	default:
	}
}

func (f *FirstWorker) runOnceLogged(ctx context.Context) {
	if err := f.RunOnce(ctx); err != nil && !errors.Is(err, context.Canceled) {
		f.logger.Warn("first probe queue failed", "error", err.Error())
	}
}

// firstTask 是本轮要执行的一件首探工作。
type firstTask struct {
	token    domain.UpstreamToken
	site     domain.Site
	account  domain.Account
	item     persistence.FirstQueueItem
	settings domain.ProbeSettings
	// FR-POOL-056：v2 首探与主动探测共用账号预算/互借，成功预占后携带该记录。
	reservationID  int64
	budgetSourceID int64
	budgetBorrowed bool
}

// RunOnce 跑一轮首探队列：每 Key 最多 1 件，按首探自己的预算/租约/并发执行。
func (f *FirstWorker) RunOnce(ctx context.Context) error {
	if !f.mu.TryLock() {
		return nil
	}
	defer f.mu.Unlock()

	settings, err := f.store.GetProbeSettings(ctx)
	if err != nil {
		return err
	}
	if !settings.FirstEnabled {
		return nil
	}
	now := f.clock.Now()
	tokens, siteByID, accounts, err := loadTopology(ctx, f.store)
	if err != nil {
		return err
	}
	cycle, err := f.buildFirstPolicyCycle(ctx, now, settings, tokens, siteByID, accounts)
	if err != nil {
		return err
	}
	// FR-POOL-056：站点近期真实使用热度（仅用于新 Key 首批目标排序，不改变证据）。
	modelHeat := f.siteModelHeat(ctx, now, tokens, accounts)

	tasks := make([]firstTask, 0, len(tokens))
	var errs []error
	for _, token := range tokens {
		if f.originPaused(siteOriginKey(token.SiteID), now) {
			// 同源预算耗尽后先让出一个窗口，避免每 2 秒对同一站点所有 Key
			// 反复做设置/队列/预算查询。最多暂停一分钟，设置调整后不会久等。
			continue
		}
		task, err := f.planToken(ctx, token, siteByID, accounts, now, settings, cycle, modelHeat[token.SiteID])
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if task != nil {
			tasks = append(tasks, *task)
		}
	}
	return errors.Join(append(errs, f.runTasks(ctx, tasks, settings.FirstConcurrency)...)...)
}

// siteModelHeat 返回每个站点按上游模型名记录的最近真实使用时间。
// 数据来自近期真实调用尝试（proxy_attempts），只做首批排序提示；读取失败不影响探测。
func (f *FirstWorker) siteModelHeat(ctx context.Context, now time.Time, tokens []domain.UpstreamToken,
	accounts map[int64]domain.Account) map[int64]map[string]time.Time {
	f.heatMu.Lock()
	if !f.heatAt.IsZero() && now.Sub(f.heatAt) < 30*time.Second {
		cached := f.heatBySite
		f.heatMu.Unlock()
		return cached
	}
	f.heatMu.Unlock()

	out := make(map[int64]map[string]time.Time)
	tokenSite := make(map[int64]int64, len(tokens))
	for _, t := range tokens {
		if a, ok := accounts[t.AccountID]; ok {
			tokenSite[t.ID] = a.SiteID
		}
	}
	uses, err := f.store.ListRecentTargetUses(ctx, now.Add(-7*24*time.Hour))
	if err != nil {
		f.heatMu.Lock()
		f.heatAt = now
		f.heatBySite = out
		f.heatMu.Unlock()
		return out
	}
	for key, at := range uses {
		parts := strings.SplitN(key, "\x00", 3)
		if len(parts) != 3 || parts[1] == "" {
			continue
		}
		tokenID, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil {
			continue
		}
		siteID, ok := tokenSite[tokenID]
		if !ok {
			continue
		}
		if out[siteID] == nil {
			out[siteID] = make(map[string]time.Time)
		}
		if prev, ok := out[siteID][parts[1]]; !ok || at.After(prev) {
			out[siteID][parts[1]] = at
		}
	}
	f.heatMu.Lock()
	f.heatAt = now
	f.heatBySite = out
	f.heatMu.Unlock()
	return out
}

func (f *FirstWorker) runTasks(ctx context.Context, tasks []firstTask, concurrency int) []error {
	if len(tasks) == 0 {
		return nil
	}
	if concurrency <= 0 {
		concurrency = domain.DefaultProbeSettings().FirstConcurrency
	}
	sem := make(chan struct{}, concurrency)
	var (
		wg   sync.WaitGroup
		mu   sync.Mutex
		errs []error
	)
	for _, task := range tasks {
		wg.Add(1)
		go func(task firstTask) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if err := f.runFirstProbe(ctx, task); err != nil {
				f.logger.Warn("first probe failed",
					"tokenId", task.token.ID, "model", task.item.Model,
					"protocol", task.item.Protocol, "error", err.Error())
				mu.Lock()
				errs = append(errs, err)
				mu.Unlock()
			}
		}(task)
	}
	wg.Wait()
	return errs
}

// planToken 为单个 Key 选出一件到期的首探工作；没有可做的事时返回 nil。
//
// FR-POOL-056：v2 模式下首探与主动探测共用同一份账号预算与同站点互借；
// 新 Key 尚无 passed 证据时按 FirstOnboardingBatch 先只放行少量优先目标。
func (f *FirstWorker) planToken(ctx context.Context, token domain.UpstreamToken,
	siteByID map[int64]domain.Site, accounts map[int64]domain.Account,
	now time.Time, settings domain.ProbeSettings, cycle firstProbePolicyCycle,
	heat map[string]time.Time) (*firstTask, error) {

	site, ok := siteByID[token.SiteID]
	if !ok || !site.Enabled || !token.Enabled {
		return nil, nil
	}
	account, ok := accounts[token.AccountID]
	if !ok || !account.Enabled {
		return nil, nil
	}
	state, err := f.store.GetPoolState(ctx, token.ID)
	if err != nil {
		return nil, err
	}
	cfg := state.Config
	if !cfg.Enabled || !cfg.AutoProbe {
		return nil, nil
	}
	// 只探余额型来源：订阅/未确认不参与（FR-POOL-008）。
	tokenSettings, err := f.store.GetTokenSettings(ctx, token.ID)
	if err != nil {
		return nil, err
	}
	if ready, _ := tokenSettings.BillingReady(now); !ready {
		return nil, f.recordDecision(ctx, token.ID, decisionSkipped, "billing", now)
	}
	// FR-POOL-054/056：首探与主动探测共用账号级错误退避与站点闸门；
	// 一次传输/账号错误只暂停出问题的账号，多账号同类传输错误才关站点闸门。
	if blocked, err := f.store.UpstreamStatusReason(ctx, token.ID, now); err != nil {
		return nil, err
	} else if blocked != "" {
		return nil, f.recordDecision(ctx, token.ID, decisionSkipped, blocked, now)
	}
	if backoff, _, err := f.store.GetAccountBackoff(ctx, token.AccountID); err != nil {
		return nil, err
	} else if backoff != nil && backoff.After(now) {
		return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonBackoff, now)
	}
	if gate, err := f.store.GetGate(ctx, siteOriginKey(token.SiteID)); err != nil {
		return nil, err
	} else if gate != nil && gate.After(now) {
		return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonGateCooldown, now)
	}

	items, err := f.store.ListFirstQueueByToken(ctx, token.ID)
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, nil
	}
	probes, err := f.store.ListProbesByToken(ctx, token.ID)
	if err != nil {
		return nil, err
	}
	probeByKey := make(map[string]domain.Probe, len(probes))
	onboardingBatch := settings.Scheduling.FirstOnboardingBatch
	onboardingActive := onboardingBatch > 0
	for _, p := range probes {
		probeByKey[probeKey(p.Model, p.Protocol)] = p
		if p.Status == domain.ProbePassed {
			onboardingActive = false // 一旦该 Key 有已通过证据，其余目标全部放开。
		}
	}
	// 优先 chat，再按站点近期使用热度与模型/协议稳定顺序；首批只放行 N 个目标，
	// 避免新 Key 一次铺开全部模型（0=不限时仍按优先顺序稳定排序）。
	sort.SliceStable(items, func(i, j int) bool {
		ri := onboardingProtocolRank(items[i].Protocol)
		rj := onboardingProtocolRank(items[j].Protocol)
		if ri != rj {
			return ri < rj
		}
		hi, oki := heat[items[i].Model]
		hj, okj := heat[items[j].Model]
		if oki != okj {
			return oki
		}
		if oki && !hi.Equal(hj) {
			return hi.After(hj)
		}
		if items[i].Model != items[j].Model {
			return items[i].Model < items[j].Model
		}
		return items[i].Protocol < items[j].Protocol
	})

	var (
		pick              *persistence.FirstQueueItem
		live              bool
		expiredAny        bool
		classDisabled     bool
		coverageSaturated bool
		onboardingChosen  int
	)
	for i := range items {
		item := items[i]
		if item.Status != domain.FirstQueuePending && item.Status != domain.FirstQueueFailed {
			continue
		}
		probe, ok := probeByKey[probeKey(item.Model, item.Protocol)]
		if !ok || probe.Owner != domain.ProbeOwnerFirst {
			// 已交回主动探测或证据行不存在：不是首探队列的事。
			continue
		}
		if !settings.PolicyForModel(item.Model).Enabled {
			// FR-POOL-048：类别自动探测关闭时不出网；保留 pending 队列行与证据，
			// 重新开启后下一轮继续。人工复测由主动探测入口单独处理。
			classDisabled = true
			continue
		}
		if policy := settings.PolicyForModel(item.Model); domain.ProbeModelClassOf(item.Model) == domain.ProbeModelClassImage &&
			policy.CoverageK > 0 && !cycle.imageCovered[domain.ProbeTrafficTarget{
			TokenID: token.ID, Model: item.Model, Protocol: item.Protocol,
		}] {
			// FR-POOL-048：图像类首探按 (站点, 模型) 只放行 K 个候选；其余
			// 保留 pending，不作为失败，也不占用探测预算。
			coverageSaturated = true
			continue
		}
		live = true
		if !item.ExpiresAt.After(now) {
			expiredAny = true
			item.Status = domain.FirstQueueExpired
			item.LastError = reasonFirstExpired
			if err := f.store.SaveFirstQueueItem(ctx, item); err != nil {
				return nil, err
			}
			continue
		}
		if item.Attempts >= settings.FirstMaxAttempts {
			// 尝试次数用尽：交回主动探测（FR-POOL-038）。
			if err := f.store.SetProbeOwner(ctx, token.ID, item.Model, item.Protocol, domain.ProbeOwnerActive); err != nil {
				return nil, err
			}
			continue
		}
		if onboardingActive {
			if onboardingChosen >= onboardingBatch {
				// 首批之外的 pending 保留，等首批通过/耗尽后再轮到。
				continue
			}
			onboardingChosen++
		}
		if !due(&item.NextAt, now) {
			continue
		}
		pick = &items[i]
		break
	}
	if pick == nil {
		if !live {
			if classDisabled {
				return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonModelClassDisabled, now)
			}
			if coverageSaturated {
				return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonCoverageSaturated, now)
			}
			return nil, nil
		}
		if expiredAny {
			return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonFirstExpired, now)
		}
		// 全部未到期/首批之外：首探节拍远快于主动探测（默认 2 秒），不每轮落决策。
		return nil, nil
	}

	v2 := settings.AccountBudget.Enabled
	origin := siteOriginKey(token.SiteID)
	if !v2 {
		// 旧规则：首探有自己的站点同源预算（FR-POOL-038）；v2 下由账号预算/互借替代。
		minute, err := f.store.CountFirstReads(ctx, origin, firstKindProbe, now.Add(-time.Minute))
		if err != nil {
			return nil, err
		}
		if minute >= settings.FirstSiteRatePerMinute {
			f.pauseOrigin(origin, now)
			return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonFirstRateLimited, now)
		}
		hour, err := f.store.CountFirstReads(ctx, origin, firstKindProbe, now.Add(-time.Hour))
		if err != nil {
			return nil, err
		}
		if hour >= settings.FirstSiteRatePerHour {
			f.pauseOrigin(origin, now)
			return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonFirstRateLimited, now)
		}
	}
	if settings.FirstKeyDailyLimit > 0 {
		used, err := f.store.CountFirstReads(ctx, tokenOriginKey(token.ID), firstKindDaily, f.clock.StartOfToday())
		if err != nil {
			return nil, err
		}
		if used >= settings.FirstKeyDailyLimit {
			return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonFirstDailyLimit, now)
		}
	}

	var reservation persistence.ProbeBudgetReservation
	if v2 {
		reservation, err = f.store.ReserveProbeBudget(ctx, persistence.ProbeBudgetRequest{
			Token: token, Site: site, Account: account, WorkKind: "first",
			Model: pick.Model, Protocol: pick.Protocol, Now: now, Settings: settings,
			RoundID: "first:" + strconv.FormatInt(now.UnixNano(), 10),
		})
		if err != nil {
			return nil, err
		}
		if !reservation.OK {
			reason := reservation.Reason
			if reason == "" {
				reason = reasonBudgetAccount
			}
			return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reason, now)
		}
	}

	acquired, err := f.store.AcquireFirstLease(ctx, token.ID, now.Add(firstLeaseTTL))
	if err != nil {
		if reservation.ID != 0 {
			_ = f.store.RefundProbeBudget(context.WithoutCancel(ctx), reservation.ID, now)
		}
		return nil, err
	}
	if !acquired {
		if reservation.ID != 0 {
			_ = f.store.RefundProbeBudget(context.WithoutCancel(ctx), reservation.ID, now)
		}
		return nil, f.recordDecision(ctx, token.ID, decisionSkipped, reasonFirstLeaseHeld, now)
	}
	return &firstTask{
		token: token, site: site, account: account, item: *pick, settings: settings,
		reservationID: reservation.ID, budgetSourceID: reservation.SourceAccountID,
		budgetBorrowed: reservation.Borrowed,
	}, nil
}

// onboardingProtocolRank 是首探首批的协议优先序：最常用的对话入口先试。
func onboardingProtocolRank(protocol string) int {
	switch protocol {
	case domain.ProtocolChat:
		return 0
	case domain.ProtocolMessages:
		return 1
	case domain.ProtocolResponses:
		return 2
	case domain.ProtocolGemini:
		return 3
	default:
		return 9
	}
}

func (f *FirstWorker) pauseOrigin(origin string, now time.Time) {
	f.pauseMu.Lock()
	if f.pauseUntil == nil {
		f.pauseUntil = make(map[string]time.Time)
	}
	if until := now.Add(time.Minute); until.After(f.pauseUntil[origin]) {
		f.pauseUntil[origin] = until
	}
	f.pauseMu.Unlock()
}

func (f *FirstWorker) originPaused(origin string, now time.Time) bool {
	f.pauseMu.Lock()
	defer f.pauseMu.Unlock()
	until, ok := f.pauseUntil[origin]
	if !ok {
		return false
	}
	if !now.Before(until) {
		delete(f.pauseUntil, origin)
		return false
	}
	return true
}

func (f *FirstWorker) recordDecision(ctx context.Context, tokenID int64, decision, reason string, now time.Time) error {
	if !f.decisions.allow(tokenID, decision, reason, TierFirst, now) {
		return nil
	}
	return f.store.AddProbeDecision(ctx, tokenID, decision, reason, TierFirst, now)
}

// runFirstProbe 执行一次首探并落库判定结果；正文只在内存里用于判定（FR-POOL-013）。
func (f *FirstWorker) runFirstProbe(ctx context.Context, task firstTask) error {
	cleanup := context.WithoutCancel(ctx)
	defer func() {
		if err := f.store.ReleaseFirstLease(cleanup, task.token.ID); err != nil {
			f.logger.Warn("first probe lease release failed", "tokenId", task.token.ID, "error", err.Error())
		}
		// FR-POOL-056：预占后未真正发包（停用/凭证/请求构造失败等）要退还给账号预算。
		if task.reservationID != 0 {
			if err := f.store.RefundProbeBudget(cleanup, task.reservationID, f.clock.Now()); err != nil {
				f.logger.Warn("first probe budget refund failed", "tokenId", task.token.ID, "error", err.Error())
			}
		}
	}()

	// FR-UP-006：排队期间被本地停用的 Key 必须在发包前退出首探流程。
	current, err := f.store.GetToken(ctx, task.token.ID)
	if err != nil {
		return err
	}
	if !current.Enabled {
		return nil
	}

	now := f.clock.Now()
	credential, err := f.vault.Decrypt(task.token.Credential)
	if err != nil || credential == "" {
		// 凭证不可用不是上游事实，不能伪造证据（FR-POOL-005）；只记决策。
		f.logger.Warn("first probe skipped: credential unavailable", "tokenId", task.token.ID)
		return f.recordDecision(ctx, task.token.ID, decisionSkipped, reasonCredential, now)
	}

	ch := newChallenge()
	req, err := buildProbeRequest(task.item.Protocol, task.item.Model, ch.Prompt, task.settings.FirstMaxOutputTokens)
	if err != nil {
		return f.applyFirstOutcome(ctx, task, probeOutcome{
			status:       domain.ProbeRetry,
			failureClass: failureTransport,
			errorCode:    errProbeShapeUnsupported,
		}, now)
	}

	timeout := time.Duration(task.settings.FirstTimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = time.Duration(domain.DefaultProbeSettings().FirstTimeoutSeconds) * time.Second
	}
	forwardCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	started := time.Now()
	// 首探自己的历史计数与每 Key 每日上限仍保留（FR-POOL-038/056）。
	if err := f.store.AddFirstRead(ctx, siteOriginKey(task.site.ID), firstKindProbe, now, 1); err != nil {
		return err
	}
	if err := f.store.AddFirstRead(ctx, tokenOriginKey(task.token.ID), firstKindDaily, now, 1); err != nil {
		return err
	}
	// 先扣/确认预算再联网，失败也计次（FR-POOL-010/050/056）。
	// v2 的账号预算已在 planToken 原子预占；真正发包前才把预占转成 sent，
	// 这样上面任一写入失败都会走 defer 退还，不会出现“没发包却计次”。
	if task.reservationID != 0 {
		if err := f.store.MarkProbeBudgetSent(ctx, task.reservationID, now); err != nil {
			return err
		}
	}
	resp, err := f.adapter.Forward(forwardCtx, task.site, credential, req)
	durationMS := time.Since(started).Milliseconds()
	if err != nil {
		return f.applyFirstOutcome(ctx, task, probeOutcome{
			status:       domain.ProbeRetry,
			failureClass: failureTransport,
			errorCode:    transportErrorCode(err),
			durationMS:   durationMS,
		}, now)
	}
	defer resp.Body.Close()

	externalID := probeClientRequestID(resp.Header)
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, probeBodyLimit))
	if readErr != nil {
		return f.applyFirstOutcome(ctx, task, probeOutcome{
			status:       domain.ProbeRetry,
			failureClass: failureTransport,
			errorCode:    errUpstreamNetwork,
			httpStatus:   resp.StatusCode,
			durationMS:   durationMS,
			externalID:   externalID,
		}, now)
	}

	outcome := classify(task.item.Protocol, resp.StatusCode, body)
	outcome.durationMS = durationMS
	outcome.externalID = externalID
	// 已解析用量（上游响应里报的 token）；没有 usage 保持 nil，不补 0（AGENTS.md §3）。
	outcome.usage = protocol.UsageFromResponse(protocol.Kind(task.item.Protocol), body)
	return f.applyFirstOutcome(ctx, task, outcome, now)
}

// applyFirstOutcome 落库一次首探结果：
//
//   - 通过：证据行 passed（有效期 firstValidityHours），写协议支持证据并维护路由/渠道；毕业。
//   - 模型类明确失败（400/404/405/422）：证据行 failed；端点不存在写 unsupported（30 天）；毕业。
//   - 账号类 / 传输类：证据行 failed / retry，按 firstRetryDelayMinutes 重试，
//     次数用尽后毕业；不写主动探测的账号退避与站点门（两条队列的退避互不影响）。
func (f *FirstWorker) applyFirstOutcome(ctx context.Context, task firstTask, outcome probeOutcome, now time.Time) error {
	settings := task.settings
	// FR-POOL-048：首探通过的有效期也按类别取，图像默认 168h。
	validityHours := settings.PolicyForModel(task.item.Model).FirstValidityHours
	if validityHours <= 0 {
		validityHours = settings.FirstValidityHours
	}
	validity := time.Duration(validityHours) * time.Hour
	retryDelay := time.Duration(settings.FirstRetryDelayMinutes) * time.Minute
	attempts := task.item.Attempts + 1

	probe := domain.Probe{
		TokenID:      task.token.ID,
		Model:        task.item.Model,
		Protocol:     task.item.Protocol,
		Owner:        domain.ProbeOwnerFirst,
		TestedAt:     &now,
		HTTPStatus:   outcome.httpStatus,
		FailureClass: outcome.failureClass,
		ErrorCode:    outcome.errorCode,
		FailCount:    attempts,
		// 首次通过尚未分配错峰偏移；由 scheduleReviewAfterPass 分配并持久化。
		StaggerOffsetSeconds: -1,
	}
	item := task.item
	item.TestedAt = &now
	item.LastError = outcome.errorCode
	item.Attempts = attempts

	graduate := false
	unsupportedEndpoint := false
	switch outcome.failureClass {
	case failureNone:
		validUntil := now.Add(validity)
		probe.Status = domain.ProbePassed
		probe.ValidUntil = &validUntil
		probe.FailCount = 0
		probe.ErrorCode = ""
		// FR-POOL-052：首探通过也使用同一个错峰公式。
		if err := scheduleReviewAfterPass(ctx, f.store, &probe, now, validity, settings); err != nil {
			return err
		}
		item.Status = domain.FirstQueueDone
		item.Attempts = 0
		item.LastError = ""
		graduate = true
	case failureModel:
		probe.Status = domain.ProbeFailed
		next := now.Add(retryDelay)
		if isConvertibleProtocol(task.item.Protocol) &&
			(outcome.httpStatus == http.StatusNotFound || outcome.httpStatus == http.StatusMethodNotAllowed) {
			// 端点不存在 → 协议不支持，30 天后复审一次（FR-POOL-031）。
			next = now.Add(unsupportedRetryAfter)
			unsupportedEndpoint = true
		}
		probe.NextAt = &next
		item.Status = domain.FirstQueueFailed
		item.NextAt = next
		graduate = true
	default: // failureAccount / failureTransport：按首探自己的间隔重试
		next := now.Add(retryDelay)
		probe.NextAt = &next
		if outcome.failureClass == failureAccount {
			probe.Status = domain.ProbeFailed
			// FR-POOL-054：账号类错误同步暂停该账号（与主动探测共用退避），不牵连同站点其他账号。
			if err := f.store.ExtendAccountBackoff(ctx, task.token.AccountID, next, outcome.errorCode); err != nil {
				return err
			}
		} else {
			probe.Status = domain.ProbeRetry
			// 传输错误只暂停该账号 1 分钟；同站点 >=2 个账号同类错误才设站点闸门。
			if err := noteTransportFailure(ctx, f.store, task.site.ID, task.token.AccountID, now, outcome.errorCode); err != nil {
				return err
			}
		}
		item.Status = domain.FirstQueueFailed
		item.NextAt = next
		if attempts >= settings.FirstMaxAttempts {
			graduate = true
		}
	}

	if err := f.store.UpsertProbe(ctx, probe); err != nil {
		return err
	}
	if err := f.store.SaveFirstQueueItem(ctx, item); err != nil {
		return err
	}

	switch {
	case probe.Status == domain.ProbePassed:
		if err := recordSupportedEvidence(ctx, f.store, task.token.ID, task.item.Model,
			task.item.Protocol, task.site.ID, now); err != nil {
			return err
		}
		if err := maintainOnPassed(ctx, f.store, f.logger, now, task.token, task.item.Model, task.item.Protocol); err != nil {
			return err
		}
	case unsupportedEndpoint:
		if err := recordUnsupportedEvidence(ctx, f.store, task.token.ID, task.item.Model,
			task.item.Protocol, task.site.ID, outcome, now); err != nil {
			return err
		}
	}
	if graduate {
		if err := f.store.SetProbeOwner(ctx, task.token.ID, task.item.Model, task.item.Protocol, domain.ProbeOwnerActive); err != nil {
			return err
		}
	}

	// 单次执行记录（FR-POOL-034）：正文与凭证永不落库（FR-POOL-013）。
	event := persistence.ProbeBillingEvent{
		TokenID:      task.token.ID,
		AccountID:    task.token.AccountID,
		Model:        task.item.Model,
		Protocol:     task.item.Protocol,
		Tier:         TierFirst,
		Status:       probe.Status,
		HTTPStatus:   outcome.httpStatus,
		ErrorCode:    outcome.errorCode,
		FailureClass: outcome.failureClass,
		DurationMS:   outcome.durationMS,
		At:           now,
		ExternalID:   outcome.externalID,
	}
	if outcome.usage != nil {
		// 未知 token 保持 nil（列可空），不写 0 冒充"未消耗"。
		event.InputTokens = outcome.usage.PromptTokens
		event.OutputTokens = outcome.usage.CompletionTokens
	}
	if _, err := f.store.AddProbeBillingEvent(ctx, event); err != nil {
		return err
	}
	return f.recordDecision(ctx, task.token.ID, decisionProbed, probe.Status, now)
}

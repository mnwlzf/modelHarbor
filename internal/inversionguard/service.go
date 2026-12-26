// Package inversionguard 实现倒挂自动禁用巡检（FR-BILL-049 / FR-DK-038 / FR-RT-049）。
//
// 巡检完全在本地进行：复用下游倒挂页（/pricing 下游 Key 倒挂）同一份
// downstreamcheck.Build 结果，不访问上游、不写账本、不改历史金额。判定口径与倒挂页
// 行级模型状态一致：某个「上游 Key × 下游 Key」pair 内，该模型任一价类当前档或加权
// 状态为 inverted 即算倒挂；未知/未核验不算倒挂。
//
// 禁用是半开断路器语义：命中倒挂禁用 30 分钟，到期无条件恢复放行；之后只认恢复
// 放行后新流量产生的已对账报价证据。新证据仍倒挂才重新禁用 30 分钟，已恢复/没有
// 新证据/结论未知都继续放行，绝不凭 7 天窗口里的旧报价提前续禁。
package inversionguard

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/downstreamcheck"
	"modelharbor/internal/modelsdev"
	"modelharbor/internal/persistence"
)

const (
	// DefaultInterval 是后台巡检间隔：用于发现新倒挂与检查观察态的新证据。
	DefaultInterval = time.Minute
	// WindowDays 是巡检复用的倒挂报告窗口（含业务今日，与 /pricing 默认近 7 天一致）。
	WindowDays = 7
)

// Service 是一次倒挂巡检所需的本地依赖。
type Service struct {
	Store   *persistence.Store
	Catalog *catalog.Catalog
	Clock   *bizclock.Clock
	Logger  *slog.Logger
}

// Result 是一次巡检的统计（只含计数，便于日志与测试）。
// Added 为首次发现并写入的自动禁用；Reblocked 为到期/放行窗口结束/观察态中
// 凭新流量对账证据仍倒挂而重新写入的禁用。
type Result struct {
	ScannedAt       time.Time
	Pairs           int
	InvertedTriples int
	Added           int
	Reblocked       int
	KeyErrors       int
}

// freshResult 是某个（下游 Key、上游 Key、模型）恢复后新流量对账证据的判定结果。
// evaluated=false 表示水位之后还没有新的已对账行；结论未知时不重新禁用。
type freshResult struct {
	evaluated bool
	inverted  bool
	latest    time.Time
	// snapshot 是新证据仍倒挂时冻结的归档快照（FR-BILL-050）；未倒挂/未知为空。
	snapshot string
}

// Scan 执行一轮倒挂巡检：
//   - 首次发现倒挂（无任何记录）→ 自动禁用 30 分钟；
//   - 已 blocked 且未到期 → 保持，不提前续期；
//   - blocked/released 到期 → 恢复放行并进入 observing 观察态；
//   - observing / 到期转换 / 放行窗口结束 → 只按水位之后的新对账流量证据判断：
//     新证据仍倒挂 → 重新禁用 30 分钟；已恢复/未知/无新证据 → 继续放行。
func (s *Service) Scan(ctx context.Context) (Result, error) {
	if s == nil || s.Store == nil || s.Catalog == nil || s.Clock == nil {
		return Result{}, fmt.Errorf("inversionguard: missing dependencies")
	}
	now := s.Clock.Now()
	loc := s.Clock.Location
	if loc == nil {
		loc = time.UTC
	}
	// 倒挂页默认窗口为含今日在内近 7 个业务日。缺少已对账样本会得到 unverified。
	end := now.In(loc).Format("2006-01-02")
	start := now.In(loc).AddDate(0, 0, -(WindowDays - 1)).Format("2006-01-02")
	report, err := s.Store.PricingReport(ctx, persistence.ReportFilter{Start: start, End: end}, now, loc)
	if err != nil {
		return Result{}, fmt.Errorf("inversionguard: pricing report: %w", err)
	}
	state, err := s.Store.GetModelsDevSyncState(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("inversionguard: sync state: %w", err)
	}
	bench, err := modelsdev.CheckStandardPrices(ctx, report, s.Store, state, now)
	if err != nil {
		return Result{}, fmt.Errorf("inversionguard: standard check: %w", err)
	}
	facts, err := s.Catalog.Snapshot(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("inversionguard: catalog: %w", err)
	}
	keys, err := s.Store.ListKeys(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("inversionguard: list keys: %w", err)
	}
	result, err := downstreamcheck.Build(downstreamcheck.Input{
		Facts: facts, Keys: keys, Report: report, Benchmark: bench, Now: now, Location: loc,
	})
	if err != nil {
		return Result{}, fmt.Errorf("inversionguard: downstream check: %w", err)
	}

	// inverted[keyId][tokenId][model] = true：只用于首次发现（没有任何保护记录的三元组）。
	// 已有记录（含 blocked/released/observing）的三元组不接受这份含旧行的全局窗口结论，
	// 必须等恢复后的新对账证据。
	inverted := InvertedTriples(result)
	out := Result{ScannedAt: now, Pairs: len(result.Pairs)}
	for _, byToken := range inverted {
		for _, models := range byToken {
			out.InvertedTriples += len(models)
		}
	}
	for _, key := range keys {
		if key.ID <= 0 {
			continue
		}
		perKey := inverted[key.ID]
		if len(perKey) == 0 && len(key.InversionBlocks) == 0 {
			continue
		}
		fresh, freshErrors := s.freshEvidenceForKey(ctx, key, state, facts, now, loc)
		out.KeyErrors += freshErrors
		var added, reblocked int
		_, changed, err := s.Store.MutateKeyInversionBlocksArchived(ctx, key.ID, now, func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
			next, a, r := applyScan(blocks, perKey, fresh, now, domain.InversionBlockDuration)
			added, reblocked = a, r
			return next
		}, func(tokenID int64, model, source string, blockedAt time.Time) (string, bool) {
			ref := blockRef{tokenID: tokenID, model: domain.NormalizeModelName(model)}
			if fr, ok := fresh[ref]; ok && fr.evaluated && fr.inverted {
				return fr.snapshot, fr.snapshot != ""
			}
			return snapshotForTriple(result, key.ID, tokenID, model, IncidentTriggerInitial, blockedAt)
		})
		if err != nil {
			out.KeyErrors++
			if s.Logger != nil {
				s.Logger.Warn("inversion_guard.key_update_failed", "keyId", key.ID, "error", err.Error())
			}
			continue
		}
		if changed {
			out.Added += added
			out.Reblocked += reblocked
		}
	}
	return out, nil
}

// freshCheckAfter 返回该记录需要检查新证据的水位；需要检查时 ok=true。
//   - blocked 未到期：仍在禁用，不评估、不续期；
//   - released 未到期：手动放行窗口内不重新禁用，也不提前评估；
//   - blocked/released 已到期：分别以到期时刻 / 放行起点为水位；
//   - observing：从上次水位之后继续等新对账流量。
func freshCheckAfter(block domain.InversionBlock, now time.Time) (after time.Time, ok bool) {
	switch block.State {
	case domain.InversionBlockStateObserving:
		if block.ObserveAfter.IsZero() {
			return time.Time{}, false
		}
		return block.ObserveAfter, true
	case domain.InversionBlockStateReleased:
		if block.Until.After(now) {
			return time.Time{}, false
		}
		if !block.ObserveAfter.IsZero() {
			return block.ObserveAfter, true
		}
		if !block.Until.IsZero() {
			return block.Until, true
		}
		return time.Time{}, false
	default:
		if block.Until.After(now) {
			return time.Time{}, false
		}
		if !block.Until.IsZero() {
			return block.Until, true
		}
		return time.Time{}, false
	}
}

// freshEvidenceForKey 为某把下游 Key 的观察中/已到期记录逐条读取「水位之后新产生的
// 已对账流量」，用与正常巡检完全相同的标准价与下游倒挂口径计算是否仍倒挂。
// 只读本地库；单条读取/计算失败按未知处理（不算倒挂、不重新禁用），并计入错误数。
func (s *Service) freshEvidenceForKey(ctx context.Context, key domain.KeyPolicy, state persistence.ModelsDevSyncState, facts *catalog.Facts, now time.Time, loc *time.Location) (map[blockRef]freshResult, int) {
	out := map[blockRef]freshResult{}
	errorsCount := 0
	for _, block := range key.InversionBlocks {
		model := domain.NormalizeModelName(block.Model)
		after, ok := freshCheckAfter(block, now)
		if !ok {
			continue
		}
		ref := blockRef{tokenID: block.TokenID, model: model}
		report, latest, err := s.Store.FreshPricingEvidence(ctx, key.ID, block.TokenID, model, after, now, loc)
		if err != nil {
			errorsCount++
			s.warnFreshEvidenceFailed(key.ID, block.TokenID, "read", err)
			continue
		}
		if latest.IsZero() {
			continue // 水位之后还没有新的已对账流量证据：继续观察放行
		}
		bench, err := modelsdev.CheckStandardPrices(ctx, report, s.Store, state, now)
		if err != nil {
			errorsCount++
			s.warnFreshEvidenceFailed(key.ID, block.TokenID, "standard", err)
			continue
		}
		freshReport, err := downstreamcheck.Build(downstreamcheck.Input{
			Facts: facts, Keys: []domain.KeyPolicy{key}, Report: report, Benchmark: bench, Now: now, Location: loc,
		})
		if err != nil {
			errorsCount++
			s.warnFreshEvidenceFailed(key.ID, block.TokenID, "downstream", err)
			continue
		}
		inv := InvertedTriples(freshReport)
		entry := freshResult{
			evaluated: true,
			inverted:  inv[key.ID][block.TokenID][model],
			latest:    latest,
		}
		if entry.inverted {
			entry.snapshot, _ = snapshotForTriple(freshReport, key.ID, block.TokenID, model, IncidentTriggerFresh, now)
		}
		out[ref] = entry
	}
	return out, errorsCount
}

func (s *Service) warnFreshEvidenceFailed(keyID, tokenID int64, stage string, err error) {
	if s.Logger == nil {
		return
	}
	s.Logger.Warn("inversion_guard.fresh_evidence_failed",
		"keyId", keyID, "tokenId", tokenID, "stage", stage, "error", err.Error())
}

// InvertedTriples 从下游倒挂报告抽取每个（下游 Key、上游 Key、模型）是否倒挂。
// 只按该模型自己的价类 status / weightedStatus 是否 inverted 判定；unavailable、
// below、equal 与窗口毛利口径不参与按模型判定，与倒挂页行级状态一致。
func InvertedTriples(report downstreamcheck.Report) map[int64]map[int64]map[string]bool {
	out := map[int64]map[int64]map[string]bool{}
	for _, pair := range report.Pairs {
		for _, class := range pair.Classes {
			if class.Status != modelsdev.StatusInverted && class.WeightedStatus != modelsdev.StatusInverted {
				continue
			}
			model := domain.NormalizeModelName(class.Model)
			if model == "" {
				continue
			}
			byToken := out[pair.DownstreamKeyID]
			if byToken == nil {
				byToken = map[int64]map[string]bool{}
				out[pair.DownstreamKeyID] = byToken
			}
			models := byToken[pair.UpstreamTokenID]
			if models == nil {
				models = map[string]bool{}
				byToken[pair.UpstreamTokenID] = models
			}
			models[model] = true
		}
	}
	return out
}

func blockedAuto(tokenID int64, model string, now time.Time, duration time.Duration) domain.InversionBlock {
	return domain.InversionBlock{
		TokenID: tokenID, Model: model, State: domain.InversionBlockStateBlocked,
		Source: domain.InversionBlockSourceAuto, Until: now.Add(duration), UpdatedAt: now,
	}
}

func toObserving(block domain.InversionBlock, watermark, now time.Time) domain.InversionBlock {
	block.State = domain.InversionBlockStateObserving
	block.Until = time.Time{}
	block.ObserveAfter = watermark
	block.UpdatedAt = now
	return block
}

// applyScan 是半开状态机的纯状态迁移。
// blocks 为规范化（去重/排序）后的全部现有记录，可能含已过期 blocked/released 与
// observing；inverted 是全局近 7 天窗口的倒挂集合（只用于无记录三元组的首次发现）；
// fresh 是水位之后的新对账流量判定（未评估/未知按恢复放行）。
//   - blocked 未到期：保持不动（不提前续禁）；
//   - blocked 到期：有 fresh 且仍倒挂→重新禁用 30 分钟；有 fresh 已恢复→observing
//     水位推进到最新证据时间；没有 fresh→observing 水位=原到期时刻（恢复放行）；
//   - released 未到期：保持不动；到期后按 fresh 结果处理（水位=放行起点或最新证据）；
//   - observing：有 fresh 仍倒挂→重新禁用 30 分钟；已恢复→推进水位继续观察；
//     没有新证据→保持观察放行；
//   - 没有任何记录且全局窗口仍倒挂：首次发现，禁用 30 分钟。
func applyScan(blocks []domain.InversionBlock, inverted map[int64]map[string]bool, fresh map[blockRef]freshResult, now time.Time, duration time.Duration) (out []domain.InversionBlock, added int, reblocked int) {
	out = append([]domain.InversionBlock(nil), blocks...)
	present := make(map[blockRef]bool, len(out))
	for i := range out {
		block := out[i]
		block.Model = domain.NormalizeModelName(block.Model)
		ref := blockRef{tokenID: block.TokenID, model: block.Model}
		present[ref] = true
		fr, hasFresh := fresh[ref]
		// 活跃的 blocked/released 不因 fresh 改变：禁用/放行承诺的时间窗必须走完。
		switch block.State {
		case domain.InversionBlockStateObserving:
			if hasFresh && fr.evaluated {
				if fr.inverted {
					out[i] = blockedAuto(block.TokenID, block.Model, now, duration)
					reblocked++
				} else {
					block = toObserving(block, fr.latest, now)
					out[i] = block
				}
			} else {
				out[i] = block
			}
		case domain.InversionBlockStateReleased:
			if block.Until.After(now) {
				out[i] = block
				continue
			}
			watermark := block.ObserveAfter
			if watermark.IsZero() {
				watermark = block.Until
			}
			if hasFresh && fr.evaluated {
				if fr.inverted {
					out[i] = blockedAuto(block.TokenID, block.Model, now, duration)
					reblocked++
				} else {
					out[i] = toObserving(block, fr.latest, now)
				}
				continue
			}
			if watermark.IsZero() {
				watermark = now
			}
			out[i] = toObserving(block, watermark, now)
		default: // blocked 或历史空 state
			if block.Until.After(now) {
				out[i] = block
				continue
			}
			// 到期恢复：不得用旧窗口结论立即重禁，只认恢复后的新对账证据。
			if hasFresh && fr.evaluated {
				if fr.inverted {
					out[i] = blockedAuto(block.TokenID, block.Model, now, duration)
					reblocked++
				} else {
					out[i] = toObserving(block, fr.latest, now)
				}
				continue
			}
			watermark := block.Until
			if watermark.IsZero() {
				watermark = now
			}
			out[i] = toObserving(block, watermark, now)
		}
	}

	// 首次发现：只对没有任何记录（包括 observing 水位记录）的三元组生效。
	tokenIDs := make([]int64, 0, len(inverted))
	for tokenID := range inverted {
		tokenIDs = append(tokenIDs, tokenID)
	}
	sort.Slice(tokenIDs, func(i, j int) bool { return tokenIDs[i] < tokenIDs[j] })
	for _, tokenID := range tokenIDs {
		names := make([]string, 0, len(inverted[tokenID]))
		for model := range inverted[tokenID] {
			names = append(names, model)
		}
		sort.Strings(names)
		for _, model := range names {
			ref := blockRef{tokenID: tokenID, model: model}
			if present[ref] {
				continue
			}
			present[ref] = true
			out = append(out, blockedAuto(tokenID, model, now, duration))
			added++
		}
	}
	return out, added, reblocked
}

type blockRef struct {
	tokenID int64
	model   string
}

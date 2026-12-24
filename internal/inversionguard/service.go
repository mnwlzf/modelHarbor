// Package inversionguard 实现倒挂自动禁用巡检（FR-BILL-049 / FR-DK-038 / FR-RT-049）。
//
// 巡检完全在本地进行：复用下游倒挂页（/pricing 下游 Key 倒挂）同一份
// downstreamcheck.Build 结果，不访问上游、不写账本、不改历史金额。判定口径与倒挂页
// 行级模型状态一致：某个「上游 Key × 下游 Key」pair 内，该模型任一价类当前档或加权
// 状态为 inverted 即算倒挂；未知/未核验不算倒挂。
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
	// DefaultInterval 是后台巡检间隔：远小于 30 分钟 TTL，让新倒挂尽快被禁用、到期前续禁不中断。
	DefaultInterval = time.Minute
	// RenewBefore 是剩余有效期低于该值时，若仍倒挂则续禁；避免每次巡检都写库。
	RenewBefore = 5 * time.Minute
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
type Result struct {
	ScannedAt       time.Time
	Pairs           int
	InvertedTriples int
	Added           int
	Renewed         int
	KeyErrors       int
}

// Scan 执行一轮倒挂巡检：计算倒挂判定，并为命中倒挂的（下游 Key、上游 Key、模型）
// 写入或续期 30 分钟禁用；未倒挂/未知的条目不续期，到期自动恢复。
func (s *Service) Scan(ctx context.Context) (Result, error) {
	if s == nil || s.Store == nil || s.Catalog == nil || s.Clock == nil {
		return Result{}, fmt.Errorf("inversionguard: missing dependencies")
	}
	now := s.Clock.Now()
	loc := s.Clock.Location
	if loc == nil {
		loc = time.UTC
	}
	// 倒挂页默认窗口为含今日在内近 7 个业务日。缺少已对账样本会得到 unverified，
	// 按“未知恢复放行”处理，不会误续禁。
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

	// inverted[keyId][tokenId][model] = true，口径同倒挂页行级 laneDownstreamVerdict。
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
		// 常见快速路径：该 Key 既没有倒挂三元组也没有任何保护记录（含已过期记录）时
		// 不需要开启写事务；有倒挂或已有记录才进入读改写。
		if len(perKey) == 0 && len(key.InversionBlocks) == 0 {
			continue
		}
		var added, renewed int
		_, changed, err := s.Store.MutateKeyInversionBlocks(ctx, key.ID, now, func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
			next, a, r := applyScan(blocks, perKey, now, domain.InversionBlockDuration, RenewBefore)
			added, renewed = a, r
			return next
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
			out.Renewed += renewed
		}
	}
	return out, nil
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

// applyScan 是纯状态迁移：blocks 来自已排序/去重的当前有效记录（Until > now）。
//   - 倒挂且无记录/旧记录已过期：新增 blocked 30 分钟（source=auto）；
//   - 倒挂且 blocked 剩余不足 renewBefore：续到 now+30 分钟（source=auto）；
//   - released 放行窗口内：不自动禁用；
//   - 不再倒挂/未知：不续期，保留到 Until 自然过期后由存储清理。
func applyScan(blocks []domain.InversionBlock, inverted map[int64]map[string]bool, now time.Time, duration, renewBefore time.Duration) ([]domain.InversionBlock, int, int) {
	out := append([]domain.InversionBlock(nil), blocks...)
	index := make(map[blockRef]int, len(out))
	for i := range out {
		out[i].Model = domain.NormalizeModelName(out[i].Model)
		ref := blockRef{tokenID: out[i].TokenID, model: out[i].Model}
		index[ref] = i
	}
	tokenIDs := make([]int64, 0, len(inverted))
	for tokenID := range inverted {
		tokenIDs = append(tokenIDs, tokenID)
	}
	sort.Slice(tokenIDs, func(i, j int) bool { return tokenIDs[i] < tokenIDs[j] })
	added, renewed := 0, 0
	for _, tokenID := range tokenIDs {
		models := inverted[tokenID]
		names := make([]string, 0, len(models))
		for model := range models {
			names = append(names, model)
		}
		sort.Strings(names)
		for _, model := range names {
			ref := blockRef{tokenID: tokenID, model: model}
			i, exists := index[ref]
			if exists {
				block := out[i]
				if block.State == domain.InversionBlockStateReleased && block.Until.After(now) {
					continue // 手动解除放行窗口：到期后若仍倒挂才重新自动禁用
				}
				if block.State != domain.InversionBlockStateReleased && block.Until.After(now) {
					if block.Until.Sub(now) >= renewBefore {
						continue
					}
					block.Until = now.Add(duration)
					block.State = domain.InversionBlockStateBlocked
					block.Source = domain.InversionBlockSourceAuto
					block.UpdatedAt = now
					out[i] = block
					renewed++
					continue
				}
				// 已过期（正常情况下已被存储清理）：重新写入一条自动禁用。
				out[i] = domain.InversionBlock{
					TokenID: tokenID, Model: model, State: domain.InversionBlockStateBlocked,
					Source: domain.InversionBlockSourceAuto, Until: now.Add(duration), UpdatedAt: now,
				}
				added++
				continue
			}
			index[ref] = len(out)
			out = append(out, domain.InversionBlock{
				TokenID: tokenID, Model: model, State: domain.InversionBlockStateBlocked,
				Source: domain.InversionBlockSourceAuto, Until: now.Add(duration), UpdatedAt: now,
			})
			added++
		}
	}
	return out, added, renewed
}

type blockRef struct {
	tokenID int64
	model   string
}

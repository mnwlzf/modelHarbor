package persistence

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
	"sort"
	"time"

	"modelharbor/internal/domain"
)

// 倒挂保护运行时状态（FR-DK-038 / FR-BILL-049）。
//
// 记录保存在 downstream_keys.policy JSON 的 inversionBlocks 字段中：鉴权与尝试前
// 重读拿到策略即带出记录，不需要额外查询。该字段由服务端（自动巡检、手动禁用/解除）
// 维护，不参与 PUT 整对象替换，也不递增策略 version，避免后台刷新让编辑页冲突。

// normalizeInversionBlocks 按 (tokenId, model) 去重、归一模型名并排序。
// 注意：这里不按时间清理条目——过期 blocked/released 需要由巡检转换成 observing
// 观察态（记录恢复时间/放行起点），否则会用旧报价错误地重新禁用；observing 本身
// 没有 Until，也必须保留其 ObserveAfter 水位。
func normalizeInversionBlocks(blocks []domain.InversionBlock) []domain.InversionBlock {
	if len(blocks) == 0 {
		return nil
	}
	type blockKey struct {
		tokenID int64
		model   string
	}
	latest := make(map[blockKey]domain.InversionBlock, len(blocks))
	order := make([]blockKey, 0, len(blocks))
	for _, block := range blocks {
		block.Model = domain.NormalizeModelName(block.Model)
		if block.TokenID <= 0 || block.Model == "" {
			continue
		}
		key := blockKey{tokenID: block.TokenID, model: block.Model}
		if _, exists := latest[key]; !exists {
			order = append(order, key)
		}
		latest[key] = block
	}
	out := make([]domain.InversionBlock, 0, len(latest))
	for _, key := range order {
		out = append(out, latest[key])
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].TokenID != out[j].TokenID {
			return out[i].TokenID < out[j].TokenID
		}
		return out[i].Model < out[j].Model
	})
	if len(out) == 0 {
		return nil
	}
	return out
}

// MutateKeyInversionBlocks 在事务内读改写一把下游 Key 的倒挂保护记录。
// 返回更新后的策略与是否发生变化；过期 blocked/released 与 observing 都会交给
// 调用方状态机处理，不在读改写前被静默丢弃。
func (s *Store) MutateKeyInversionBlocks(
	ctx context.Context,
	keyID int64,
	now time.Time,
	mutate func(current []domain.InversionBlock, now time.Time) []domain.InversionBlock,
) (domain.KeyPolicy, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.KeyPolicy{}, false, wrap("begin inversion blocks", err)
	}
	defer tx.Rollback()

	var raw, created string
	err = tx.QueryRowContext(ctx, `SELECT policy, created_at FROM downstream_keys WHERE id=?`, keyID).Scan(&raw, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.KeyPolicy{}, false, ErrNotFound
	}
	if err != nil {
		return domain.KeyPolicy{}, false, wrap("load key inversion blocks", err)
	}
	var current domain.KeyPolicy
	if err := decodeJSON(raw, &current); err != nil {
		return domain.KeyPolicy{}, false, wrap("decode key inversion blocks", err)
	}
	rawBefore := append([]domain.InversionBlock(nil), current.InversionBlocks...)
	before := normalizeInversionBlocks(rawBefore)
	var next []domain.InversionBlock
	if mutate != nil {
		next = mutate(append([]domain.InversionBlock(nil), before...), now)
	} else {
		next = before
	}
	next = normalizeInversionBlocks(next)
	current.ID = keyID
	current.CreatedAt = parseTime(created)
	if reflect.DeepEqual(rawBefore, next) {
		current.InversionBlocks = next
		return current, false, nil
	}
	current.InversionBlocks = next
	if _, err := tx.ExecContext(ctx, `UPDATE downstream_keys SET policy=? WHERE id=?`, jsonString(current), keyID); err != nil {
		return domain.KeyPolicy{}, false, wrap("update key inversion blocks", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.KeyPolicy{}, false, wrap("commit key inversion blocks", err)
	}
	return current, true, nil
}

// DisableKeyInversionBlock 手动禁用（下游 Key、上游 Key、模型）30 分钟（FR-DK-038）。
func (s *Store) DisableKeyInversionBlock(ctx context.Context, keyID, tokenID int64, model string, now time.Time) (domain.KeyPolicy, error) {
	model = domain.NormalizeModelName(model)
	if keyID <= 0 || tokenID <= 0 || model == "" || len([]rune(model)) > domain.MaxModelMappingNameRunes {
		return domain.KeyPolicy{}, domain.Invalid(domain.CodeInvalidInversionBlock, "禁用项需要有效的上游 Key 与模型名")
	}
	updated, _, err := s.MutateKeyInversionBlocks(ctx, keyID, now, func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
		entry := domain.InversionBlock{
			TokenID: tokenID, Model: model,
			State: domain.InversionBlockStateBlocked, Source: domain.InversionBlockSourceManual,
			Until: now.Add(domain.InversionBlockDuration), UpdatedAt: now,
		}
		for i := range blocks {
			if blocks[i].TokenID == tokenID && blocks[i].Model == model {
				blocks[i] = entry
				return blocks
			}
		}
		return append(blocks, entry)
	})
	return updated, err
}

// ReleaseKeyInversionBlock 手动解除并进入 30 分钟放行窗口（FR-DK-038）：
// 窗口内自动巡检不会重新禁用；ObserveAfter 记下放行起点，窗口结束后只有放行
// 期间新流量产生的对账证据仍倒挂时才会自动重新禁用。
func (s *Store) ReleaseKeyInversionBlock(ctx context.Context, keyID, tokenID int64, model string, now time.Time) (domain.KeyPolicy, error) {
	model = domain.NormalizeModelName(model)
	if keyID <= 0 || tokenID <= 0 || model == "" || len([]rune(model)) > domain.MaxModelMappingNameRunes {
		return domain.KeyPolicy{}, domain.Invalid(domain.CodeInvalidInversionBlock, "解除项需要有效的上游 Key 与模型名")
	}
	updated, _, err := s.MutateKeyInversionBlocks(ctx, keyID, now, func(blocks []domain.InversionBlock, now time.Time) []domain.InversionBlock {
		entry := domain.InversionBlock{
			TokenID: tokenID, Model: model,
			State: domain.InversionBlockStateReleased, Source: domain.InversionBlockSourceManual,
			Until: now.Add(domain.InversionBlockDuration), ObserveAfter: now, UpdatedAt: now,
		}
		for i := range blocks {
			if blocks[i].TokenID == tokenID && blocks[i].Model == model {
				blocks[i] = entry
				return blocks
			}
		}
		return append(blocks, entry)
	})
	return updated, err
}

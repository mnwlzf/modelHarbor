package persistence

import (
	"context"
	"database/sql"
	"errors"
	"hash/fnv"
	"strconv"
	"time"

	"modelharbor/internal/domain"
)

// probe_stagger.go 实现 FR-POOL-052 的错峰偏移分配、旧记录铺开（Backfill）与
// 真实成功流量续期/唤醒（TouchTraffic）。
//
// 约定（设计稿 .tmp/probe-v2-design.md §4）：
//   - 有效窗口 W = max(0, validity/3 - R 分钟)，offset ∈ [0, W) 秒；W=0 时 offset=0；
//   - bucketCount = clamp(W/300, 1, 12)，按同站点 status=passed AND owner=active 行的 offset
//     分桶计数；preferred bucket 由 hash(tokenID|model|protocol) 决定，
//     选负载最小、同负载距 preferred 最近（环形）的桶，桶内用第二段 hash 取秒；
//   - due_at = next_at = tested_at + validity - validity/3 + offset（ProbeReviewStart）；
//   - 通过不改 valid_until；TouchTraffic 续期时 tested_at=at、valid_until=at+validity。

const probeStaggerBucketSeconds = 300

// probeStaggerHash 是稳定、无随机种子的 FNV-1a 64 位 hash（跨进程/重启结果固定）。
func probeStaggerHash(s string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(s))
	return h.Sum64()
}

// probeStaggerOffsetValid 报告已有 offset 在当前窗口 W 下是否仍有效：
// [0, W) 秒；W=0 时只有 offset=0 有效。
func probeStaggerOffsetValid(offset, windowSeconds int) bool {
	if offset < 0 {
		return false
	}
	if windowSeconds <= 0 {
		return offset == 0
	}
	return offset < windowSeconds
}

// pickStaggerOffset 在给定 queryer 上计算错峰 offset；两者都不写库，由调用方持久化。
// key 使用 NUL 分隔的 "tokenID\x00model\x00protocol"（与 modelpool 的 targetStorageKey 同构，
// 避免模型/协议名里出现 | 时歧义）。
func pickStaggerOffset(ctx context.Context, q probeQueryer, tokenID int64, model, protocol string,
	windowSeconds int) (int, error) {
	if windowSeconds <= 0 {
		return 0, nil
	}
	bucketCount := windowSeconds / probeStaggerBucketSeconds
	if bucketCount < 1 {
		bucketCount = 1
	}
	if bucketCount > 12 {
		bucketCount = 12
	}
	width := windowSeconds / bucketCount
	if width <= 0 {
		width = 1
	}

	// 同站点 passed active 行的 offset 分桶负载（只统计落在本窗口内的 offset）。
	var siteID int64
	err := q.QueryRowContext(ctx, `
		SELECT a.site_id FROM account_tokens t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?`,
		tokenID).Scan(&siteID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, wrap("resolve stagger site", err)
	}
	loads := make([]int, bucketCount)
	if siteID > 0 {
		rows, err := q.QueryContext(ctx, `
			SELECT p.stagger_offset_seconds
			FROM model_pool_probes p
			JOIN account_tokens t ON t.id = p.token_id
			JOIN accounts a ON a.id = t.account_id
			WHERE a.site_id = ? AND p.status = ? AND p.owner = ?
			  AND p.stagger_offset_seconds >= 0 AND p.stagger_offset_seconds < ?`,
			siteID, domain.ProbePassed, domain.ProbeOwnerActive, windowSeconds)
		if err != nil {
			return 0, wrap("load stagger bucket load", err)
		}
		for rows.Next() {
			var offset int
			if err := rows.Scan(&offset); err != nil {
				rows.Close()
				return 0, wrap("scan stagger bucket load", err)
			}
			bucket := offset / width
			if bucket < 0 {
				bucket = 0
			}
			if bucket >= bucketCount {
				bucket = bucketCount - 1
			}
			loads[bucket]++
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return 0, wrap("iterate stagger bucket load", err)
		}
		rows.Close()
	}

	key := strconv.FormatInt(tokenID, 10) + "\x00" + model + "\x00" + protocol
	preferred := int(probeStaggerHash(key) % uint64(bucketCount))
	best, bestLoad := preferred, loads[preferred]
	// 按环形距离从近到远扫描；只在负载严格更小时换桶 → 同负载保留最近（同距离顺时针优先）的桶。
	for d := 1; d < bucketCount; d++ {
		clockwise := (preferred + d) % bucketCount
		if loads[clockwise] < bestLoad {
			best, bestLoad = clockwise, loads[clockwise]
		}
		counter := (preferred - d + bucketCount) % bucketCount
		if loads[counter] < bestLoad {
			best, bestLoad = counter, loads[counter]
		}
	}
	second := probeStaggerHash(key + "\x01offset")
	offset := best*width + int(second%uint64(width))
	if offset >= windowSeconds {
		offset = windowSeconds - 1
	}
	if offset < 0 {
		offset = 0
	}
	return offset, nil
}

// PickStaggerOffset 返回目标在当前窗口下的稳定错峰偏移（0 <= offset < windowSeconds）。
// 是否持久化由调用方决定（通过/续期/Backfill 各自写入对应行）。
func (s *Store) PickStaggerOffset(ctx context.Context, tokenID int64, model, protocol string, windowSeconds int) (int, error) {
	return pickStaggerOffset(ctx, s.db, tokenID, model, protocol, windowSeconds)
}

// BackfillStaggerSchedules 一次性为旧的 passed active 行铺开错峰（FR-POOL-052）：
//   - 只处理 stagger_offset_seconds < 0，或（W>0 时）offset >= W 的行；
//   - 不改 valid_until，不改 tested_at；用 tested_at（nil 用 valid_until-validity/3）重算
//     due_at = next_at = ProbeReviewStart；
//   - 每行的 validity 按类别 PolicyForModel(model) 取；StaggerEnabled=false 时不铺开。
//
// 整个过程在单个事务内完成，避免与 TouchTraffic/Applying outcome 交错造成 due 回退。
// 返回实际更新的行数。
func (s *Store) BackfillStaggerSchedules(ctx context.Context, settings domain.ProbeSettings, now time.Time) (int, error) {
	if !settings.Scheduling.StaggerEnabled {
		return 0, nil
	}
	_ = now // 契约参数：铺开只用行自身 tested_at/valid_until 与设置，不用当前时刻改期。
	safety := settings.Scheduling.RevisitSafetyMinutes

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, wrap("begin backfill stagger", err)
	}
	defer tx.Rollback()

	type staggerRow struct {
		tokenID  int64
		model    string
		protocol string
		tested   sql.NullString
		valid    sql.NullString
		offset   int
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT token_id, model, protocol, tested_at, valid_until, stagger_offset_seconds
		FROM model_pool_probes
		WHERE status = ? AND owner = ?
		ORDER BY token_id, model, protocol`, domain.ProbePassed, domain.ProbeOwnerActive)
	if err != nil {
		return 0, wrap("list probes for stagger backfill", err)
	}
	var list []staggerRow
	for rows.Next() {
		var r staggerRow
		if err := rows.Scan(&r.tokenID, &r.model, &r.protocol, &r.tested, &r.valid, &r.offset); err != nil {
			rows.Close()
			return 0, wrap("scan probe for stagger backfill", err)
		}
		list = append(list, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, wrap("iterate probes for stagger backfill", err)
	}
	rows.Close()

	updated := 0
	for _, r := range list {
		validityHours := settings.PolicyForModel(r.model).ValidityHours
		if validityHours <= 0 {
			validityHours = domain.DefaultProbeSettings().PolicyForModel(r.model).ValidityHours
		}
		validity := time.Duration(validityHours) * time.Hour
		if validity <= 0 {
			continue
		}
		windowSeconds := int(domain.ProbeStaggerWindow(validity, safety) / time.Second)
		if probeStaggerOffsetValid(r.offset, windowSeconds) {
			continue
		}
		offset := 0
		if windowSeconds > 0 {
			offset, err = pickStaggerOffset(ctx, tx, r.tokenID, r.model, r.protocol, windowSeconds)
			if err != nil {
				return 0, err
			}
		}
		testedAt := parseTimePtr(r.tested)
		if testedAt == nil {
			if validUntil := parseTimePtr(r.valid); validUntil != nil {
				t := validUntil.Add(-validity / 3)
				testedAt = &t
			}
		}
		if testedAt == nil {
			// 既无 tested_at 又无 valid_until：无法推导基准时间，保持原行不动（不伪造时间）。
			continue
		}
		due := domain.ProbeReviewStart(*testedAt, validity, offset, safety)
		res, err := tx.ExecContext(ctx, `
			UPDATE model_pool_probes
			SET stagger_offset_seconds = ?, due_at = ?, next_at = ?
			WHERE token_id = ? AND model = ? AND protocol = ? AND status = ? AND owner = ?`,
			offset, FormatTime(due), FormatTime(due),
			r.tokenID, r.model, r.protocol, domain.ProbePassed, domain.ProbeOwnerActive)
		if err != nil {
			return 0, wrap("update stagger backfill", err)
		}
		n, err := res.RowsAffected()
		if err != nil {
			return 0, wrap("update stagger backfill rows", err)
		}
		updated += int(n)
	}
	if err := tx.Commit(); err != nil {
		return 0, wrap("commit stagger backfill", err)
	}
	return updated, nil
}

// TouchTraffic 处理一次同目标 (token, model, protocol) 的真实成功流量（FR-POOL-042/052/053）：
//
//   - 先续期仍为 passed 的行：tested_at=at、valid_until=at+validity、due_at=next_at=ProbeReviewStart
//     （沿用已有有效 offset，否则分配并持久化），重置 fail_count/auto_retry_paused/错误字段；
//     旧于当前 tested_at 的流量不回退；
//   - 同目标 failed/retry 行只唤醒：next_at=at、fail_count=0、auto_retry_paused=0；
//     不改 status、不伪造 passed、不续 valid_until；旧于当前 tested_at 或旧于已处理的更晚
//     成功流量（last_success_at）时不生效，避免乱序流量回退/覆盖更新的失败状态；
//   - model_pool_traffic.last_success_at 取较晚值，不回退。
func (s *Store) TouchTraffic(ctx context.Context, tokenID int64, model, protocol string, at time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin touch traffic", err)
	}
	defer tx.Rollback()

	var priorLast sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT last_success_at FROM model_pool_traffic WHERE token_id=? AND model=? AND protocol=?`,
		tokenID, model, protocol).Scan(&priorLast)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return wrap("read prior traffic success", err)
	}
	stale := false
	if priorLast.Valid && priorLast.String != "" {
		if last := parseTime(priorLast.String); !last.IsZero() && last.After(at) {
			stale = true
		}
	}

	// FR-POOL-052：last_success_at 只前进不回退（julianday 比较真实时刻，避免小数位文本错序）。
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO model_pool_traffic(token_id, model, protocol, last_success_at) VALUES(?,?,?,?)
		ON CONFLICT(token_id, model, protocol) DO UPDATE SET last_success_at =
			CASE WHEN julianday(model_pool_traffic.last_success_at) <= julianday(excluded.last_success_at)
				THEN excluded.last_success_at ELSE model_pool_traffic.last_success_at END`,
		tokenID, model, protocol, FormatTime(at)); err != nil {
		return wrap("touch traffic", err)
	}

	// 在事务内读取探测策略（旧 JSON 在默认值上解码：缺失字段保留默认，显式 0/false 原样尊重）。
	settings := domain.DefaultProbeSettings()
	var raw string
	err = tx.QueryRowContext(ctx, `SELECT settings FROM probe_settings WHERE id=1`).Scan(&raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return wrap("read probe settings for traffic renewal", err)
	}
	if err == nil {
		_ = decodeJSON(raw, &settings)
	}
	validityHours := settings.PolicyForModel(model).ValidityHours
	if validityHours <= 0 {
		validityHours = domain.DefaultProbeSettings().PolicyForModel(model).ValidityHours
	}
	validity := time.Duration(validityHours) * time.Hour
	safety := settings.Scheduling.RevisitSafetyMinutes
	windowSeconds := int(domain.ProbeStaggerWindow(validity, safety) / time.Second)
	staggerEnabled := settings.Scheduling.StaggerEnabled

	// passed 行续期：先读已有 offset 决定沿用还是重新分配。
	var currentOffset int
	offsetErr := tx.QueryRowContext(ctx, `
		SELECT stagger_offset_seconds FROM model_pool_probes
		WHERE token_id=? AND model=? AND protocol=? AND status=?`,
		tokenID, model, protocol, domain.ProbePassed).Scan(&currentOffset)
	if offsetErr != nil && !errors.Is(offsetErr, sql.ErrNoRows) {
		return wrap("read probe stagger offset for traffic renewal", offsetErr)
	}
	if offsetErr == nil && !stale {
		offset := currentOffset
		validUntil := at.Add(validity)
		var dueAt time.Time
		if !staggerEnabled {
			// 与通过路径（modelpool.scheduleReviewAfterPass）保持一致：错峰关闭时清为 -1，
			// 复审起点回到旧口径 valid_until - validity/3（不分配 offset）；重新开启后由
			// BackfillStaggerSchedules 一次性铺开。
			offset = -1
			dueAt = validUntil.Add(-validity / 3)
		} else {
			if !probeStaggerOffsetValid(currentOffset, windowSeconds) {
				offset, err = pickStaggerOffset(ctx, tx, tokenID, model, protocol, windowSeconds)
				if err != nil {
					return err
				}
			}
			dueAt = domain.ProbeReviewStart(at, validity, offset, safety)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE model_pool_probes
			SET tested_at=?, valid_until=?, due_at=?, next_at=?, stagger_offset_seconds=?,
			    fail_count=0, auto_retry_paused=0, error_code=NULL, failure_class=NULL, http_status=200
			WHERE token_id=? AND model=? AND protocol=? AND status=?
			  AND (tested_at IS NULL OR julianday(tested_at) <= julianday(?))`,
			FormatTime(at), FormatTime(validUntil), FormatTime(dueAt), FormatTime(dueAt), offset,
			tokenID, model, protocol, domain.ProbePassed, FormatTime(at)); err != nil {
			return wrap("renew health evidence from traffic", err)
		}
	}

	// FR-POOL-053：同目标真实成功唤醒 failed/retry（只清重试状态，不改 status/valid_until）。
	// 旧于该行当前 tested_at 的流量不回退；旧于已处理的更晚成功流量也不重复唤醒。
	if !stale {
		if _, err := tx.ExecContext(ctx, `
			UPDATE model_pool_probes
			SET next_at=?, fail_count=0, auto_retry_paused=0
			WHERE token_id=? AND model=? AND protocol=? AND status IN (?, ?)
			  AND (tested_at IS NULL OR julianday(tested_at) <= julianday(?))`,
			FormatTime(at), tokenID, model, protocol, domain.ProbeFailed, domain.ProbeRetry,
			FormatTime(at)); err != nil {
			return wrap("wake retry probes from traffic", err)
		}
	}

	return wrap("commit touch traffic", tx.Commit())
}

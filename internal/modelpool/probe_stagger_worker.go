package modelpool

import (
	"context"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// applyReviewSchedule 给一条刚通过的证据写入错峰复审排期（FR-POOL-052）。
//
// 三处入口必须共用同一计算：主动通过、首探通过、真实成功流量续期（后者在
// persistence.TouchTraffic 内实现同一公式）。它只设置下一次开始检查时间，
// 不改变 valid_until；StaggerEnabled=false 时退回旧起点（valid_until - validity/3）。
func (w *Worker) applyReviewSchedule(ctx context.Context, p *domain.Probe, testedAt time.Time,
	validity time.Duration, settings domain.ProbeSettings) error {
	return scheduleReviewAfterPass(ctx, w.store, p, testedAt, validity, settings)
}

// scheduleReviewAfterPass 同时供主动探测与首探队列使用，避免两处公式漂移。
func scheduleReviewAfterPass(ctx context.Context, store *persistence.Store, p *domain.Probe,
	testedAt time.Time, validity time.Duration, settings domain.ProbeSettings) error {
	if validity <= 0 {
		validity = DefaultValidity
	}
	if !settings.Scheduling.StaggerEnabled {
		p.StaggerOffsetSeconds = -1
		review := testedAt.Add(validity - validity/3)
		p.DueAt = &review
		p.NextAt = &review
		return nil
	}
	window := int(domain.ProbeStaggerWindow(validity, settings.Scheduling.RevisitSafetyMinutes) / time.Second)
	offset := p.StaggerOffsetSeconds
	if offset < 0 || offset >= window {
		picked, err := store.PickStaggerOffset(ctx, p.TokenID, p.Model, p.Protocol, window)
		if err != nil {
			return err
		}
		offset = picked
	}
	offset = domain.ProbeClampStaggerOffset(offset, validity, settings.Scheduling.RevisitSafetyMinutes)
	p.StaggerOffsetSeconds = offset
	review := domain.ProbeReviewStart(testedAt, validity, offset, settings.Scheduling.RevisitSafetyMinutes)
	p.DueAt = &review
	p.NextAt = &review
	return nil
}

// currentProbeSettings 用于执行路径需要读取当前策略（错峰/自适应开关）的场景；
// 读取失败回退默认值，与 resolveValidity 的容错口径一致。
func (w *Worker) currentProbeSettings(ctx context.Context) domain.ProbeSettings {
	settings, err := w.store.GetProbeSettings(ctx)
	if err != nil {
		return domain.DefaultProbeSettings()
	}
	return settings
}

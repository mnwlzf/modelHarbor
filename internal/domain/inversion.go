package domain

import "time"

// 倒挂自动禁用（FR-BILL-049 / FR-DK-038 / FR-RT-049）。
//
// 倒挂保护按（下游 Key、上游 Key、模型）三元组生效：命中倒挂后禁用 30 分钟；
// 到期前仍倒挂则续禁 30 分钟；不再倒挂或结论未知时到期自动恢复。条目存在
// downstream_keys.policy 的 JSON 中，属于服务端管理的运行时状态，不参与 PUT 保存。
const (
	InversionBlockDuration = 30 * time.Minute

	InversionBlockStateBlocked  = "blocked"
	InversionBlockStateReleased = "released"

	InversionBlockSourceAuto   = "auto"
	InversionBlockSourceManual = "manual"
)

// InversionBlock 是一条倒挂保护记录。
//   - state=blocked：Until 前禁止该下游 Key 通过该上游 Key 调用该模型；
//   - state=released：操作员手动解除后的放行窗口，Until 前自动巡检不再重新禁用。
type InversionBlock struct {
	TokenID   int64     `json:"tokenId"`
	Model     string    `json:"model"`
	State     string    `json:"state,omitempty"`
	Source    string    `json:"source,omitempty"`
	Until     time.Time `json:"until"`
	UpdatedAt time.Time `json:"updatedAt,omitempty"`
}

// ActiveInversionBlock 判定该（上游 Key、模型）此刻是否被倒挂保护禁用。
// 过期条目、released 放行窗口都不算禁用；模型按路由规范名 trim+lower 比对。
func (p KeyPolicy) ActiveInversionBlock(tokenID int64, model string, now time.Time) bool {
	if tokenID <= 0 {
		return false
	}
	model = NormalizeModelName(model)
	for _, block := range p.InversionBlocks {
		if block.TokenID != tokenID || NormalizeModelName(block.Model) != model {
			continue
		}
		if !block.Until.After(now) {
			continue
		}
		if block.State == InversionBlockStateReleased {
			continue
		}
		return true
	}
	return false
}

// CurrentInversionBlocks 返回未过期的记录（含 released 放行窗口），用于展示与核对；
// 已过期的记录不可再影响调度，等待后台清理或下次写入时移除。
func (p KeyPolicy) CurrentInversionBlocks(now time.Time) []InversionBlock {
	out := make([]InversionBlock, 0, len(p.InversionBlocks))
	for _, block := range p.InversionBlocks {
		if block.Until.After(now) {
			out = append(out, block)
		}
	}
	return out
}

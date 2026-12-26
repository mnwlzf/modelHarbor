package domain

import "strings"

// 模型探测类别（FR-POOL-048）。类别只决定探测策略，不改变模型可见性或路由身份。
// 文本类继续沿用旧字段；图像类拥有独立的开关、有效期、流量延迟与恢复参数。
const (
	ProbeModelClassText  = "text"
	ProbeModelClassImage = "image"
)

// ProbeTrafficTarget 是真实成功流量与文本热门状态的键（FR-POOL-049）。
type ProbeTrafficTarget struct {
	TokenID  int64
	Model    string
	Protocol string
}

// ProbeModelClassOf 返回模型用于探测策略的类别。
// 目前由模型名做保守识别（与现有线上 gpt-image-*、gemini-*-image*、
// gemini-nano-banana-* 一致）；后续上游元数据可用后应以此替换名称兜底。
func ProbeModelClassOf(model string) string {
	name := strings.ToLower(strings.TrimSpace(model))
	for _, keyword := range []string{
		"image", "imagen", "dall-e", "banana", "flux", "midjourney", "sora",
	} {
		if strings.Contains(name, keyword) {
			return ProbeModelClassImage
		}
	}
	return ProbeModelClassText
}

// ProbeClassPolicy 是一个模型类别的独立探测参数（FR-POOL-048）。
// 图像类的 Enabled/ValidityHours 不回写旧的全局字段，也不由旧全局字段覆盖；
// 文本类继续由 ProbeSettings 的旧平铺字段派生（见 ProbeSettings.PolicyForModel）。
type ProbeClassPolicy struct {
	// Enabled 只控制该类的自动探测；关闭后不出网、不删除既有证据，人工复测仍可执行。
	Enabled bool `json:"enabled"`
	// ValidityHours 是主动探测/真实成功流量续期后的健康证据有效期。
	ValidityHours int `json:"validityHours"`
	// FirstValidityHours 是首探通过后的健康证据有效期。
	FirstValidityHours int `json:"firstValidityHours"`
	// TrafficDelayMinutes 是该类主动探测的流量延迟窗口，按 (Key, 模型) 粒度生效。
	TrafficDelayMinutes int `json:"trafficDelayMinutes"`
	// MaxRecoveryAttempts 是失败后允许的恢复探测次数上限；0 表示不限（文本类当前语义）。
	MaxRecoveryAttempts int `json:"maxRecoveryAttempts"`
	// CoverageK 是每个站点×模型自动保留的健康目标数上限；0 表示不限制。
	// 真实成功流量命中的目标不受该上限裁剪。
	CoverageK int `json:"coverageK"`
}

// ProbeHotPolicy 是文本类真实流量分层的独立配置（FR-POOL-049）。
// 默认关闭，保证不改变文本类既有调度行为；开启后仅影响满足条件的 passed 复验。
type ProbeHotPolicy struct {
	Enabled       bool `json:"enabled"`
	Min24hSuccess int  `json:"min24hSuccess"`
	Min7dSuccess  int  `json:"min7dSuccess"`
	FreshHours    int  `json:"freshHours"`
}

const (
	ProbeImageValidityMin    = 1
	ProbeImageValidityMax    = 720
	ProbeImageMaxRecoveryMin = 0
	ProbeImageMaxRecoveryMax = 100
	ProbeImageCoverageMin    = 0
	ProbeImageCoverageMax    = 100
	ProbeHotMin24hSuccessMin = 1
	ProbeHotMin24hSuccessMax = 10000000
	ProbeHotMin7dSuccessMin  = 1
	ProbeHotMin7dSuccessMax  = 100000000
	ProbeHotFreshHoursMin    = 1
	ProbeHotFreshHoursMax    = 168
)

// DefaultImageProbePolicy 是图像类的默认策略（FR-POOL-048）：
// 证据有效期 7 天、可关闭、失败恢复最多 3 次、每个站点×模型只自动保 1 个健康目标。
func DefaultImageProbePolicy() ProbeClassPolicy {
	return ProbeClassPolicy{
		Enabled:             true,
		ValidityHours:       168,
		FirstValidityHours:  168,
		TrafficDelayMinutes: 10,
		MaxRecoveryAttempts: 3,
		CoverageK:           1,
	}
}

// DefaultProbeHotPolicy 默认关闭：开启 text_hot 前文本类行为与旧版本完全一致。
func DefaultProbeHotPolicy() ProbeHotPolicy {
	return ProbeHotPolicy{
		Enabled:       false,
		Min24hSuccess: 20,
		Min7dSuccess:  100,
		FreshHours:    6,
	}
}

// PolicyForModel 解析模型的实际探测策略：文本类由旧平铺配置派生，图像类取独立策略。
// 调用方应先通过 GetProbeSettings 取默认值；这里的缺省回退只处理旧库/零值防御。
func (s ProbeSettings) PolicyForModel(model string) ProbeClassPolicy {
	if ProbeModelClassOf(model) == ProbeModelClassImage {
		p := s.ImagePolicy
		d := DefaultImageProbePolicy()
		if p.ValidityHours <= 0 && p.FirstValidityHours <= 0 {
			// 旧库/零值：整个类别按默认图像策略处理（仍可显式保存 enabled=false，
			// 保存过的策略必然带合法有效期）。
			p = d
		}
		if p.ValidityHours <= 0 {
			p.ValidityHours = d.ValidityHours
		}
		if p.FirstValidityHours <= 0 {
			p.FirstValidityHours = p.ValidityHours
		}
		if p.TrafficDelayMinutes < 0 {
			p.TrafficDelayMinutes = d.TrafficDelayMinutes
		}
		if p.MaxRecoveryAttempts < 0 {
			p.MaxRecoveryAttempts = d.MaxRecoveryAttempts
		}
		if p.CoverageK < 0 {
			p.CoverageK = d.CoverageK
		}
		return p
	}
	validity := s.ActiveValidityHours
	if validity <= 0 {
		validity = DefaultProbeSettings().ActiveValidityHours
	}
	firstValidity := s.FirstValidityHours
	if firstValidity <= 0 {
		firstValidity = DefaultProbeSettings().FirstValidityHours
	}
	delay := s.TrafficDelayMinutes
	if delay < 0 {
		delay = DefaultProbeSettings().TrafficDelayMinutes
	}
	return ProbeClassPolicy{
		Enabled:             true,
		ValidityHours:       validity,
		FirstValidityHours:  firstValidity,
		TrafficDelayMinutes: delay,
	}
}

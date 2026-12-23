package domain

import (
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// FR-POOL-040：按分发 Key 生效的模型映射（DEC-041）。
//
// 规则只属于一把分发 Key：source_model 精确匹配客户端请求名（裁剪 + 小写归一），
// 单跳解析到 target_model（已存在的规范路由名）；不再读取全局 model_name_mappings。
// 运行时是否最终可路由仍由原规划器的准入、倍率窗口、证据、冷却等决定。

const (
	CodeInvalidKeyModelMapping        = "invalid_key_model_mapping"
	CodeDuplicateKeyModelMapping      = "duplicate_key_model_mapping"
	CodeKeyModelMappingNotFound       = "key_model_mapping_not_found"
	CodeModelMappingSourceDenied      = "model_mapping_source_denied"
	CodeModelMappingTargetUnavailable = "model_mapping_target_unavailable"

	// 管理台目标目录/预检的静态原因码（不进入网关请求错误码）。
	ModelMappingTargetNotFound   = "target_not_found"
	ModelMappingRouteDisabled    = "route_disabled"
	ModelMappingTargetNotAllowed = "target_not_allowed"
	ModelMappingNoActiveChannel  = "no_active_channel"
	ModelMappingNoRateMatch      = "no_rate_match"
)

// KeyModelMapping 是 downstream_key_model_mappings 的一行。
// SourceModel/TargetModel 均为小写裁剪后的规范形式；KeyID 是分发 Key 主键。
type KeyModelMapping struct {
	ID          int64     `json:"id"`
	KeyID       int64     `json:"keyId"`
	SourceModel string    `json:"sourceModel"`
	TargetModel string    `json:"targetModel"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// AppliedKeyModelMapping 是请求命中时写入请求快照的规则快照。
// 即使规则之后被编辑或删除，历史请求仍能说明当时命中了哪一条。
type AppliedKeyModelMapping struct {
	ID          int64     `json:"id"`
	SourceModel string    `json:"sourceModel"`
	TargetModel string    `json:"targetModel"`
	UpdatedAt   time.Time `json:"updatedAt,omitempty"`
}

// KeyModelTraffic 是某分发 Key 下某个客户端请求名的历史请求状态计数。
// 没有记录时所有计数为 0 且 HasHistory=false；新别名不会被伪装成“成功 0 次”。
type KeyModelTraffic struct {
	Total          int      `json:"total"`
	Succeeded      int      `json:"succeeded"`
	Failed         int      `json:"failed"`
	OutcomeUnknown int      `json:"outcomeUnknown"`
	Cancelled      int      `json:"cancelled"`
	Running        int      `json:"running"`
	Protocols      []string `json:"protocols"`
}

// KeyModelTargetInfo 是管理台静态预检结果：只看路由/通道/Key 静态条件与倍率窗口。
// Eligible 不代表实时健康或此刻一定能转发。
type KeyModelTargetInfo struct {
	RouteID          *int64   `json:"routeId"`
	Enabled          bool     `json:"enabled"`
	ActiveChannels   int      `json:"activeChannels"`
	RatePassChannels int      `json:"ratePassChannels"`
	RateMin          *float64 `json:"rateMin"`
	RateMax          *float64 `json:"rateMax"`
	UpstreamNames    []string `json:"upstreamNames"`
	Eligible         bool     `json:"eligible"`
	ReasonCode       string   `json:"reasonCode"`
	ReasonMessage    string   `json:"reasonMessage"`
}

// KeyModelTargetOption 是抽屉目标选择器的一项（真实路由目录，分页返回）。
type KeyModelTargetOption struct {
	Name string `json:"name"`
	KeyModelTargetInfo
}

// KeyScopeStats 是 Key 侧栏的真实统计。ModelCount 只统计日志中实际出现的模型名。
type KeyScopeStats struct {
	RequestCount   int `json:"requestCount"`
	Succeeded      int `json:"succeeded"`
	Failed         int `json:"failed"`
	OutcomeUnknown int `json:"outcomeUnknown"`
	Cancelled      int `json:"cancelled"`
	Running        int `json:"running"`
	ModelCount     int `json:"modelCount"`
	MappingCount   int `json:"mappingCount"`
}

// KeyScopeKey 是 Key 级映射页面的 Key 卡片/当前 Key 上下文。
type KeyScopeKey struct {
	ID        int64         `json:"id"`
	Name      string        `json:"name"`
	Prefix    string        `json:"prefix"`
	Enabled   bool          `json:"enabled"`
	Revoked   bool          `json:"revoked,omitempty"`
	MinRate   *float64      `json:"minRate"`
	MaxRate   *float64      `json:"maxRate"`
	Strategy  string        `json:"strategy"`
	Version   int           `json:"version"`
	Scope     ModelScope    `json:"scope"`
	CreatedAt time.Time     `json:"createdAt"`
	Stats     KeyScopeStats `json:"stats"`
}

// KeyModelRow 是某把 Key 列表里的一行：真实请求名 ∪ 显式映射源名。
type KeyModelRow struct {
	SourceModel   string             `json:"sourceModel"`
	Mapped        bool               `json:"mapped"`
	MappingID     *int64             `json:"mappingId"`
	TargetModel   string             `json:"targetModel"`
	CreatedAt     *time.Time         `json:"createdAt"`
	UpdatedAt     *time.Time         `json:"updatedAt"`
	SourceAllowed bool               `json:"sourceAllowed"`
	Traffic       KeyModelTraffic    `json:"traffic"`
	Target        KeyModelTargetInfo `json:"target"`
}

// KeyModelMappingSummary 是当前 Key 行的总体计数（不随搜索变化）。
type KeyModelMappingSummary struct {
	ObservedModelCount   int `json:"observedModelCount"`
	ExplicitMappingCount int `json:"explicitMappingCount"`
	RowCount             int `json:"rowCount"`
}

// ValidateKeyModelMappingName 归一并校验一侧模型名。
// 精确名称只允许普通可见文本；* 和 ? 是准入 scope 的语法，不是映射通配符。
func ValidateKeyModelMappingName(raw string) (string, *ValidationError) {
	trimmed := strings.TrimSpace(raw)
	name := NormalizeModelName(raw)
	if name == "" {
		return "", Invalid(CodeInvalidKeyModelMapping, "模型名称不能为空")
	}
	if strings.ContainsAny(trimmed, "*?") {
		return "", Invalid(CodeInvalidKeyModelMapping, "模型映射只支持精确名称，不支持通配符")
	}
	if utf8.RuneCountInString(name) > MaxModelMappingNameRunes {
		return "", Invalid(CodeInvalidKeyModelMapping, "模型名称不能超过 %d 个字符", MaxModelMappingNameRunes)
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", Invalid(CodeInvalidKeyModelMapping, "模型名称不能包含控制字符")
		}
	}
	return name, nil
}

// ValidateKeyModelMappingShape 校验规则形状（两侧名称与自映射）；准入/目标可用性由持久层结合真实路由判定。
func ValidateKeyModelMappingShape(rawSource, rawTarget string) (string, string, *ValidationError) {
	source, err := ValidateKeyModelMappingName(rawSource)
	if err != nil {
		return "", "", err
	}
	target, err := ValidateKeyModelMappingName(rawTarget)
	if err != nil {
		return "", "", err
	}
	if source == target {
		return "", "", Invalid(CodeInvalidKeyModelMapping, "目标与原请求名相同，本身就是直通，无需映射")
	}
	return source, target, nil
}

// KeyModelMappingAllowedSource 检查请求名是否在该 Key 当前的模型准入范围内。
func KeyModelMappingAllowedSource(p KeyPolicy, source string) bool {
	ok, _, _ := p.ModelsAllow(source)
	return ok
}

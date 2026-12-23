package domain

import "strings"

// FR-POOL-036（DEC-042 后）：模型名称的基础归一，仅用于身份/展示与路由目录名称。
//
// 规范基础名 = trim(原始名) 后转小写。发往上游时不得用它覆盖渠道原始拼写：
// route_channels.upstream_model 保留上游需要的大小写与符号。真实按 Key 的请求改写
// 由 KeyModelMapping（keymodelmapping.go）完成，旧全局 alias→target 链已退役。

const (
	// MaxModelMappingNameRunes 限制 Key 级映射两侧名称长度，防止异常输入撑大配置。
	MaxModelMappingNameRunes = 200
)

// NormalizeModelName 返回模型的规范基础形式：裁剪首尾空白并转小写。
// 它只用于身份/展示归一，不得用于发往上游的请求。
func NormalizeModelName(name string) string {
	return strings.ToLower(strings.TrimSpace(name))
}

// ModelNameResolver 是历史读取/报表代码沿用的只读基础归一器。
// DEC-042 起不再持有任何全局 alias→target 映射，nil 也安全。
type ModelNameResolver map[string]string

// Canonical 只做 trim + lower；没有别名链、没有环、没有全局表读取。
func (r ModelNameResolver) Canonical(name string) string {
	return NormalizeModelName(name)
}

# DEC-026 上游 Key 启停仅本地并退出全流程

- 状态：已采纳
- 日期：2026-12-20
- 影响需求：FR-UP-006、FR-UP-027、FR-UP-028、FR-UP-031、FR-UP-032、FR-UP-033、FR-POOL-002、FR-POOL-015、FR-POOL-038、FR-RT-005

## 背景

重写版 M4 把本地 `enabled` 一并放进 `platform.KeyPatch`，在 `PUT/PATCH /tokens/{id}` 时校验完整 Key
身份并向上游发送 `status=active|inactive`。这违背"启停只是本地调度开关"的边界：用户在 ModelHarbor
里暂停一个 Key，会改变上游站点的 Key 状态，影响其它系统或人工操作。

同时，本地停用 Key 仍可能参与部分流程：账号/站点同步仍会逐个刷新它的目录；模型池 `Maintain`
仍会借旧证据补建路由/渠道、为它补首探或转换探；手工 `inspect-billing` 与 `probe-reset` 没有检查
本地开关；规划后到发包前若 Key 被停用，探测与转发仍可能发出请求。

用户要求：**Key 禁用不发送请求禁用上游，只在本地禁用，并且不参与任何流程。**

## 决策

1. **启停只写本地**：`PUT/PATCH /tokens/{id}` 的 `enabled` 只更新 `account_tokens.enabled` 并递增目录版本；
   不进入上游补丁、不校验管理身份、不刷新管理快照，上游补丁永远不含 `status`。纯本地修改返回
   `{token, upstreamSynced:false, localOnly:true}`；与名称/配额/到期同请求时，只把这三个上游字段写回。
2. **停用即退出全部流程**：
   - 路由：规划时排除；每次尝试取凭证前再重读开关，停用候选不出站、不占并发，按"未执行"换候选。
   - 探测：主动探测与首探在调度时排除，发包前再重读；在途探测完成后维护路由/渠道前也重读。
   - 模型池维护：`Maintain` 完全跳过停用 Key（不补探、不收养/重排首探、不排转换探、不用旧证据维护渠道、不做目录对账）。
   - 目录刷新：`DiscoverToken` 拒绝停用 Key；账号/站点/全量同步只刷新并返回启用 Key；手工刷新返回
     `409 account_token_disabled`，不触达上游。
   - 计费核验：自动核验继续跳过停用 Key；手工 `inspect-billing` 也返回 `409 account_token_disabled`，
     不出站、不写回。
   - 探测重置：`POST /tokens/{id}/probe-reset` 对停用 Key 返回 `409 account_token_disabled`，不清证据、
     不入队、不触发 worker。
3. **保留边界**：管理快照仍按账号读取（用于同账号其它 Key 与只读展示）；既有目录、证据、历史请求与账本保留；
   显式改名/配额/到期/删除仍可按原有边界写上游；重新启用只恢复本地参与，不会自动改上游 Key 状态。

## 与参考实现的差异

参考实现的 `PATCH /tokens/{id}` 已是本地启停（返回 `localOnly:true`），`POST /tokens/{id}/models`
也会在本地 Key 停用时返回 `409 account_token_disabled`，worker 会在执行前检查启用状态。本重写按该行为修正
了 M4 的 `status` 写回回归，并进一步收紧：

- 参考实现的手工 `inspect-billing` 与 `probe-reset` 未检查 `token.enabled`；本实现按"不参与任何流程"统一拒绝。
- 参考实现主要依赖账号级调度查询过滤停用 Key；本实现在模型池 `Maintain`、worker 发包前、网关尝试前与
  探测结果维护前增加显式重读，覆盖已排队/在途切换的竞态。

## 备选方案

- **只去掉 `status` 写回，其余流程保持现状**：实现在最小，但停用 Key 仍会消耗上游管理/探测预算、
  继续改写路由渠道，不能满足"不参与任何流程"。
- **停用时清理该 Key 的目录、证据和路由渠道**：看似彻底，但会丢失重新启用所需的本地状态与历史证据，
  且破坏"停用不级联写库"的不变量；未采用。
- **保留手工核验/重置可用**：便于启用前预检，但会用停用 Key 的密钥出网并重建证据，与本次明确口径冲突；未采用。

## 后果

- 停用/启用不再产生上游请求，不再依赖管理会话；管理会话不可用时也能本地启停。
- 上游 Key 状态不会被 ModelHarbor 的本地开关改变；若上游自身已停用/到期，重新启用本地开关仍按快照原因码被排除。
- 操作员如需现场核验计费或重置探测，必须先启用该 Key；停用期间仍可查看本地目录/用量，修改模型与计费配置、
  编辑名称/配额/到期或删除 Key。
- 账号级管理快照、自动续期与历史账单不因单个 Key 停用而停止。

## 验证

- `internal/httpapi/upstreamapi/keywrite_api_test.go`：
  - `TestTokenWritebackAndEcho`：注入上游 GET/PUT 500 后启停仍 200；仅本地生效，上游状态保持 `active`；
  - `TestTokenEnabledLocalOnlyAndSkipsFlows`：拦截并计数上游请求，停用/启用均为 0；停用期间手工目录刷新 409 且 0 请求；
    账号同步 `results=[]` 且不请求 `/v1/models`；改名+停用只写上游 `name`、不带 `status`；
  - `TestInspectBillingEndpoint`：停用 Key 现场核验 409 `account_token_disabled`。
- `internal/httpapi/routeapi/api_test.go`：`TestProbeResetRefusesDisabledToken` 验证 409 且证据保留、不入首探队列。
- `internal/upstreamsync/sync_test.go`：`TestDiscoverSkipsDisabledToken` 验证单 Key 拒绝、批量只返回启用 Key。
- `internal/modelpool/disabled_token_test.go`：`TestMaintainSkipsDisabledToken` 验证停用不补探/不借旧证据建路由，
  启用后恢复；`TestDisabledTokenIsRecheckedBeforeProbe` 验证排队后停用的主动/首探均不出网。
- `go test ./internal/httpapi/upstreamapi ./internal/httpapi/routeapi ./internal/gateway ./internal/upstreamsync ./internal/modelpool -count=1`
  全部通过；前端 `npm run check` 与 `npm run build` 见交付说明。

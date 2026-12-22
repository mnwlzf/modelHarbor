# 实施记录 · `/routing` 路由塔台 + 池谱（FR-UI-034 / DEC-038）

| 项 | 内容 |
|---|---|
| 文档性质 | 实施记录（不是需求；冲突时以 [MH-SPEC-08](08-功能需求-管理台与可观测.md) FR-UI-034、[MH-SPEC-10](10-数据与接口规格.md) §3.3 与 [DEC-038](decisions/DEC-038-模型池与路由改版为路由塔台与池谱.md) 为准） |
| 日期 | 2026-12-22 |
| 范围 | 把用户选定的 01 路由塔台 + 03 池谱合并定稿（`mockups/model-pool-routing-redesign/`）落成生产 `/routing`，替代旧模型池卡片/矩阵与路由表格（FR-UI-013 作废） |
| 合并基线 | `origin/main` 6bceb60（含远程 DEC-034 运行导航精简、DEC-035 请求失败诊断、DEC-036 热路径治理等 #21–#26）；最终合入 `origin/main` af7430f（含站点表格 DEC-037）并解决冲突：路由决策先因远程占用 DEC-034 而重编号为 DEC-037，再因远程占用 DEC-037 重编号为 **DEC-038**，远程 DEC-034~037 保持不变 |
| 状态 | 已合并交付（2026-12-22）：`cd web && npm run check` **318/318**、`npm run build`；Go 合并后 `go build ./...`、`go vet`、`go test ./internal/httpapi/routeapi ./internal/persistence -run ModelPoolRouting -count=1` 通过；lead 合并后浏览器 QA **164/164**（`generatedAt 2026-12-22T07:28:51.264Z`）；规格守卫三项通过 |

---

## 1. 范围与决策

- **单页双视图**：`/routing` 同一页头、同一份只读快照，在「路由塔台」（运行态 · 单模型深入）与「池谱」（全局 · 整池供需）间切换；两视图共用选中模型 `route=<规范模型名>`；快捷键 `1`/`3`，`←` `→` `Home` `End` 在视图 tab 上切换；输入框/可编辑区/推演抽屉/管理抽屉打开时不触发。
- **只读主体 + 保留写入口**：页面主体只调用 `GET /api/v1/admin/model-pool-routing/snapshot`；塔台页头「路由管理」按钮打开旧 `RouteDrawer`（仅塔台视图、针对当前选中路由、打开时才请求 `GET /routes`），启停/网关设置/渠道/资格预演/删除沿用旧行为；抽屉关闭或删除后失效 `routes` 与快照查询重新读取。旧的 `PoolViews.tsx`、`ModelPoolDrawer.tsx` 删除；旧路由批量启停、通道健康表、资格预演表不再直接出现在页面上。
- **数据驱动**：mockup 按 `route.id`/站点 id/模型名写死的风险叙述、默认路由、优先级汇总、Key 上限阈值（`>0.14`）、低价数值、停用 Key 计数等全部改为通用规则或数据派生；未知 `—`、真实 0 保留；未映射的 reason/strategy/probe 状态回退原始 code（仅字面 `unknown` 映射为「其他原因」）。
- **URL 用 query**：`?view=tower|atlas&route=<模型名>[&search=<词>]`；`view` 缺省为塔台；`route=<数字 id>` 旧书签解析为名称并 `replace`；无效 `route`/旧 `tab` 清理并回落默认模型；旧 `search` 作为塔台初始搜索词。默认模型 = 有实流路由中 `demand.total` 最高、并列 id 最小者；全零实流回落 id 最小路由。
- **刷新**：`useQuery` `staleTime 15s`、`refetchInterval 30s`、`refetchOnWindowFocus`；工具条手动刷新；刷新中显示「正在刷新快照」；已有数据时刷新失败保留旧数据并显示告警 + 重试。
- **生产新增五态**：加载骨架、错误 + 重试、库空（无路由 → 「前往站点与账号」`/upstream/sites` 与「查看模型探测」`/runtime/probe`；原 `/runtime` 已由远程 DEC-034 重定向到 `/runtime/probe`）、刷新失败保留上次数据、刷新中提示；mockup 的评审外壳（proposal bar、演示侧栏、`option-01/02/03`、`index.html`、`review.png`）不进入生产。
- **明暗与 i18n**：全部样式走 `--mh-*` 语义 token / `color-mix`，支持明暗；文案拆到 `routing.json`（壳 + 旧抽屉 + `domain` 字典）、`routingTower.json`、`routingAtlas.json` 三命名空间，中英 key 对齐；数字/时间按当前语言与业务时区（`useRuntime().timeZone`）格式化。

## 2. 端点与快照

- 路由：`internal/httpapi/routeapi/api.go` 注册 `GET /api/v1/admin/model-pool-routing/snapshot` → `handleModelPoolRoutingSnapshot`（`internal/httpapi/routeapi/model_pool_routing.go`）；仅 GET（POST 不匹配该模式）、无查询参数/请求体、无写库、不联网、不触发探测/同步/目录版本；`writeOK` 自带 `Cache-Control: no-store`。
- 响应：直接返回 JSON 对象，9 个顶层字段 `meta/overview/keys/sites/accounts/tokens/routes/hourly/recentProbeEvents`（前端渲染消费 `sites/accounts/tokens/routes` 与 `overview` 的 `requests/attempts/lanes` 等；`meta/keys/hourly/recentProbeEvents` 为契约完整性输出）。
- 实现：`internal/persistence/model_pool_routing.go`（DTO 与只读加载，约 13 条批量 SELECT，无逐请求/逐路由 N+1）、`internal/persistence/model_pool_routing_calc.go`（约 1,292 行聚合/派生：终态计数、完成率、分位数、候选/实流归因、证据有效状态、小时桶等）。字段口径详见 `.tmp/model-pool-routing/backend-notes.md` 与 MH-SPEC-10 §3.3。
- 关键口径：
  - 窗口 = 库内全部 `proxy_requests`/`proxy_attempts`；`demand`（请求维度）与 `lane.actual`（尝试维度）不互相推导、不强行配平。
  - 证据有效状态按 `now`：raw `passed` 且 `valid_until` 非空且晚于 `now` → `passed`；过期或 `valid_until=null` → `retry`；其余原样。`overview.probes*`、`tokens[].probes`、`sites[].passed/probes`、`lanesAllProtocolsPassed` 同源。
  - `lanes[].protocols` 取航道声明的原生协议（`route_channels.settings.Protocols`，空回退 `Protocol`；可含 `gemini`），`evidence` 与协议同键、缺 probe 行时为 `null`（前端显示「无记录」且不计全通）。
  - 分位数：线性插值（numpy 默认 / Excel `PERCENTILE.INC`，`rank=p*(n-1)`）四舍五入到整数毫秒；仅成功请求/尝试中 `>0` 的样本；均值四舍五入到整数。`promptTokens/completionTokens` 汇总请求已上报的 `data.usage`（含取消/未知请求的 partial usage；未上报不计、不补 0）。
  - 未知 `null`、真实 0 保留；停用父 Key 的航道仍返回（`tokenEnabled=false`）、航道停用仍返回（`enabled=false`）；多账号/无账号站点 `sites[]` 的余额/今日实付/并发/同步时间为 `null`。
  - 上游金额只透传 `account_management.snapshot` 的美元数值（账号全部用量，不是本站成本）；倍率只透传 number，不做美元换算。
  - 脱敏：不返回凭据/密文/哈希/分发 Key 明文、`base_url`/完整 URL、请求正文、模型输出、上游原始错误文本；错误码只用稳定枚举。
  - 错误：Store 失败/关闭 → 500 `storage_error`（安全文案，不含 SQL）；未鉴权沿用 `unauthorized`；非 GET 被拒（`Mount` 层测试 POST → 405；整机鉴权后的 lead QA 实测 POST → 404，方法约束生效）。
  - 只读：GET 前后不写表（不更新 `last_used_at`、冷却、目录版本、任务）。

## 3. 前端文件地图

| 文件 | 角色 |
|---|---|
| `web/src/features/routing/RoutingPage.tsx` | 页壳：单次快照请求与刷新策略、五态、hero、视图 tablist 与快捷键、URL 解析/旧链接兼容/默认模型回落、共享选中模型回调、推演/管理抽屉状态、旧 `RouteDrawer` 懒加载与失效、`1`/`3` 快捷键抑制 |
| `web/src/features/routing/routing-page.css` | 壳/页头/开关/状态/骨架样式；`--mh-*` token 与 `color-mix`，明暗两态 |
| `web/src/features/routing/model-pool-routing.ts` | 两视图共享纯函数：路由排序/有实流过滤/默认模型、航道状态与全通判定、协议证据遍历、倍率/完成率/秒格式化、站点色/原因色、首字母/截短、业务时区时间格式化、`isRateAboveCap` |
| `web/src/features/routing/tower/TowerView.tsx` | 塔台三栏：需求航线（范围/搜索/方向键/脚注）、航道解剖（阶段头、图例、航道行）、右栏复盘/档案切换、本地推演目标状态 |
| `web/src/features/routing/tower/TowerBrief.tsx` | 右栏调度复盘（原因条、落点、风险卡）与航道档案（证据、真实结果、规划记录、单价配置） |
| `web/src/features/routing/tower/SimulationDrawer.tsx` | 调度推演抽屉：portal、`role=dialog`、焦点陷阱与归还、`Esc`/遮罩关闭、三目标 tab、规则盒、序列、覆盖度提示、空态、免责脚注 |
| `web/src/features/routing/tower/tower-model.ts` | 塔台纯函数：可见路由/分段计数、航道分层排序、`keyCapForRoute`、风险规则 `assessRisk`（含 `noLanding` 守卫）、推演 `buildSimulation`（steady/price/fast 全序、tier、callout、空态）、Dossier 数据 |
| `web/src/features/routing/tower/tower-i18n.ts` | 枚举→本地化 key 映射；未知 code 回退原码 |
| `web/src/features/routing/tower/tower.css` | 塔台与推演样式（`mh-tower-*` 前缀、token/color-mix、明暗、动效降级） |
| `web/src/features/routing/atlas/AtlasView.tsx` | 池谱主视图：图层状态（demand/supply）、焦点状态（route/token/edge/site/sr）、hover 态、复位、与共享选中同步、Inspector 渲染 |
| `web/src/features/routing/atlas/AtlasGraph.tsx` | SVG 图谱：真实流量层带状图与在池供给层聚合线、节点/连线 hover 高亮、点击与键盘触发、可访问标签 |
| `web/src/features/routing/atlas/AtlasTooltip.tsx` | 跟随指针的工具提示（限制在图区内，内容来自真实数据） |
| `web/src/features/routing/atlas/AtlasInspector.tsx` | 右侧 Inspector：模型/上游 Key/真实连线/站点/供给聚合线五类及回退 |
| `web/src/features/routing/atlas/atlas-model.ts` | 池谱纯函数：demand/supply 图模型与布局、权重/高度/路径、`activeSets` 高亮、focus 映射与层切换、Inspector 数据与观察规则、格式化 |
| `web/src/features/routing/atlas/atlas.css` | 池谱与 Inspector 样式（`mh-atlas-*` 前缀、token/color-mix、明暗、响应式） |
| `web/src/api/types.ts`、`web/src/api/endpoints.ts` | `RoutingSnapshot*` 类型；`api.modelPoolRoutingSnapshot()`（`GET /model-pool-routing/snapshot`，`cache:'no-store'`） |
| `web/src/locales/{zh-CN,en-US}/routing.json` | 壳 `page.*`/`state.*`、`domain.*` 字典；保留旧 `RouteDrawer` 的 `routes.*`/`settings.*`/`channels.*`/`preview.*`/`delete.*`；旧 `pool.*` 删除 |
| `web/src/locales/{zh-CN,en-US}/routingTower.json`、`routingAtlas.json` | 塔台/推演与池谱/Inspector 专属文案（中英 key 对齐） |
| 保留未改 | `RouteDrawer.tsx`、`RouteSettingsForm.tsx`、`RouteEligibilityPreview.tsx`、`RouteChannelTable.tsx`、`DeleteRouteModal.tsx`、`StatusTags.tsx`、`RequestError.tsx`、`routing-utils.ts` |

## 4. 塔台功能落点

- **左栏**：`visibleRoutes`/`railScopeCounts`/`maxRouteDemand`（`tower-model.ts`）驱动「有实流 / 全部路由」计数与排序、按名称大小写不敏感搜索、无匹配提示、请求条归一宽度、零实流标签、脚注零实流路由数与「查看全部」；搜索框 `ArrowDown/ArrowUp` 在可见列表循环选中并把焦点移到新选中行（修正 mockup 表达式错位）；零实流路由自动切到「全部路由」。
- **中栏**：`sortedLanes` 四层（真实命中 → 候选未上场 → 被挡住 → 仅供给）与组内全序；`laneSupplyState`/`laneAllPassed` 处理停用 Key、航道停用、部分待复验、证据 `null`；`isRateAboveCap(keyCapForRoute(...))` 高亮超上限倍率（阈值由 `keys[].maxRate` 动态取）；priority 摘要数据化（全等/区间/混合）；协议证据非 `passed` 或缺失追加 ` ?`；上游模型名与路由名不同时显示映射。
- **右栏复盘**：原因条按计数降序/平票 code 字典序，未知码回原码；真实落点按尝试降序；`assessRisk` 规则顺序：`zeroFlow → noLanding → sameSource → lowCompletion → lowPrice → underused → tinySample → sameAccount → singlePoint → review`，全部从数据推导并可用 `data.json` 黄金输出验证；`noLanding` 防止有请求但无尝试时除零；不含 route id/站点名/模型名特例。
- **航道档案**：`TowerBrief` 渲染身份/倍率/证据（含「无记录」）/真实结果/规划记录/模型单价配置（全 `null` 保留「全部未配置（—）」文案；有值显示每百万 Token 微单位最终价并标注 `—` 未配置）；档案为本地状态，切路由/刷新/切视图后回到复盘。
- **推演抽屉**：`buildSimulation` 只取 `observedEligibleIn>0`；稳态（tier 5 次主力门槛 → 完成率 `null` 最后 → 尝试 → TTFT → channelId）、低价（rate 升序 `null` 最后 → tier → reliable → TTFT → channelId）、低延迟（TTFT 升序 `null` 最后 → tier → reliable → channelId）；标签建议主航道/接力备援/观察席/储备席；覆盖度四类与价格兜底；空态区分零实流与有请求无候选；焦点进入关闭按钮、Tab 陷阱、`Esc`/遮罩关闭后回到触发按钮；不写配置、不发请求。

## 5. 池谱功能落点

- **真实流量层**：`buildDemandModel` 以 `attempts>0` 的 Key、有实流路由为节点，`actual.attempts>0` 的航道为边（`data.json`：6 Key / 7 模型 / 14 边 / 1,213 次）；边宽 `1+√attempts`、节点高度按关联边权重和；零边节点不出现；空数据不生成路径、不除零。
- **在池供给层**：`buildSupplyModel` 左列全部站点（按在池航道数降序，含 0 航道站点）、右列全部路由（有实流在前、零实流弱化）、站点×路由聚合线（`data.json`：8 站点 / 30 路由 / 56 聚合线 / 191 航道）；`lanes=0` 守卫；停用 Key 航道数由数据派生。
- **悬停与焦点**：`activeSets(focus)` 与 hover 独立叠加（`hot = focus || hover`），离开 hover 回落选中高亮；tooltip 显示名称、次数、完成率、倍率/航道数；点击/键盘选中五个焦点类型；图层切换按映射规范化 focus，点当前已激活图层不重置；复位视角聚焦默认模型并同步塔台、不改变当前图层；失效焦点回退当前默认模型。
- **Inspector**：模型（四格指标、四步漏斗、上游供水站分组、数据驱动观察 note）；上游 Key（实/停用、供水模型与占比、探测四态堆叠条与 chips、账号余额/并发/今日实付/原价快照与口径说明、小样本与零实流提示）；真实连线（尝试/占模型尝试比例/完成率/TTFT/终态 chips/上游模型/分组倍率与单价说明/异常不可重放提示）；站点（平台、首账号、启停、四格、账户水位、全部 Key 列表与状态、空账号/空 Key 说明、数据驱动观察）；供给聚合线（航道数/接单数/模型请求/逐航道倍率、状态、证据摘要与三类说明）。
- **与塔台联动**：共享 `selectedRouteName` 来自 URL；池谱点击模型/连线/聚合线/复位调用 `onSelectRoute(route.name, { source: 'atlas' })` 同步 URL 与塔台；点击 Key/站点仅改 Inspector、不改选中路由；塔台改选后池谱切到该模型并高亮。

## 6. 保留的管理入口

- 位置：塔台视图 hero 右侧「路由管理」`data-testid=routing-manage-route`（`ControlOutlined`），池谱视图不显示；无选中模型时禁用。
- 行为：点击 → `manageRouteId = selectedRoute.id` → `RouteDrawer` 打开；`GET /routes` 仅在 `manageRouteId !== null` 时启用；抽屉复用旧组件与 `routing.json` 旧文案；保存/启停/删除后关闭抽屉并 `invalidateQueries` 快照与 `routes`；删除当前路由后由 URL 修复逻辑回落默认模型/空态。
- 边界：抽屉沿用旧版 antd 视觉与既有 M0 能力限制（如渠道优先级/启停写接口未提供等提示），不属于新定稿视觉验收范围；本轮未修改旧抽屉代码。

## 7. 测试与验证证据（2026-12-22 合并 origin/main af7430f 后最终实测）

> 合并说明：本页原分支实测已由合并后的最终实测取代；以下数字为 lead 在合并树（含远程 DEC-034 运行导航 `/runtime`→`/runtime/probe`、DEC-035/036 与 #21–#26）上重跑的结果。本分支与远程的冲突仅涉及文档；代码已同步远程导航：`RoutingPage` 空态第二按钮跳 `/runtime/probe`，`routing.json` `state.goRuntime` 中文「查看模型探测」/英文 "Open model probing"。

### 7.1 前端静态与单测（lead 合并后最终运行）

- `cd web && npm run check` → exit 0：**318 tests / 318 pass / 0 fail**；`typecheck` OK；`i18n:check` OK（2 languages, 19 namespaces, 158 error codes, 3888 literal references, 29 unused ≤ 30）；`ui:check` OK（17 routes, 17 page files）；`theme:check` OK；`lint:web` OK（155 TS files）。
- 本改版新增测试仍为：`web/tests/routing-tower.test.ts`（46 项）、`web/tests/routing-atlas.test.ts`（27 项）、`web/tests/routing-cockpit-shell.test.ts`（7 项），合计 80 项；其余为合并后的既有测试。
- `cd web && npm run build` → exit 0：`RoutingPage-CHZ_VfMG.js` 158,041 B、`RoutingPage-9aqR8UPa.css` 68,819 B，`dist/index.html` 2026-12-22 15:25:45；`go build -o .tmp/model-pool-routing/bin/qa-harbormaster.exe ./cmd/harbormaster` exit 0（30,633,984 B，15:26:18）。
- 测试覆盖：壳的默认模型按需求/排序/航道状态/未知≠0/业务时区/单次快照请求/双视图/深链/旧抽屉接线/旧组件退场/双语字典；塔台的分层排序、风险规则通用性与黄金夹具、推演三策略与边界、Dossier 数据、格式化；池谱的两层图数据（6/7/14、8/30/56/191）、高亮集合、焦点映射与层切换、复位、五类 Inspector 数据与回退、观察规则、未知值格式化。

### 7.2 Go（合并后最终运行）

工具链实测（2026-12-22）：本机安装的 `%LOCALAPPDATA%\ModelHarbor\toolchains\go\bin\go.exe` 为 **go1.27.4**；仓库内 `.tmp/toolchain/go/bin/go.exe` 为 **go1.25.0**（满足 `go.mod` 的 `go 1.25.0`），亦可构建；本轮合并后最终命令用任一均可。注：`.tmp/model-pool-routing/backend-notes.md` 中“`.tmp/toolchain` 为 go1.24.13 不可用”的记录与实测不符，以本节为准，不改 backend-notes 原文。

| 命令 | 结果 |
|---|---|
| `go build ./...`（合并后） | exit 0 |
| `go vet ./internal/httpapi/routeapi ./internal/persistence`（合并后） | exit 0 |
| `go test ./internal/httpapi/routeapi ./internal/persistence -run ModelPoolRouting -count=1`（合并后） | 两包 ok（8.551s / 2.331s），**10 条 PASS**：routeapi `TestModelPoolRoutingSnapshotHTTPWithData`、`...HTTPEmpty`、`...MountAndMethod`、`...ErrorPaths`（含 closed_store / nil_store 子项）；persistence `...SnapshotRich`、`...SnapshotEmpty`、`...SnapshotClosedStore`、`...SnapshotJSONShape` |
| `go test ./internal/persistence -count=1`（全量） | **未完整重跑通过（既有 flaky 风险保留）**：合并前分支与 routeapi 同跑时 611s 后在既有 `TestPricingTieredAndMixed`（`report_pricing_test.go:203` 的报表夹具 seed）失败，堆栈不含 `model_pool_routing*.go`；单测 `-run '^TestPricingTieredAndMixed$'` 单独通过。属既有报表夹具长跑环境/资源竞态；本端点确定性证据为合并后定向测试（10 条 PASS）。未修改既有用例或放宽断言。 |

- 覆盖：有数据关键计数/字段与逐层 JSON 键集合（与 `data.json` 一致）、空库合法空数组/零值/null、停用父 Key 航道仍返回且证据保留、未知不补 0、证据过期与 `valid_until=null` 降级 `retry`、分位数手算期望、未知 reason code 原样透传、脱敏断言、只读（`total_changes()`/行数前后不变、二次加载结果一致）、仅 GET/405、`storage_error` 不泄露 SQL、`sites[].passed/probes` 回归（合计等于 `overview`）。
- 后端交付说明：`.tmp/model-pool-routing/backend-notes.md`。

### 7.3 浏览器 QA（lead harness，合并后最终构建；主证据）

- 报告：`.tmp/model-pool-routing/qa-report.md`、`.tmp/model-pool-routing/qa-report.json`（与 `.tmp/model-pool-routing/lead-qa-report.json` 相同，均为 lead 最终 harness 结果；`generatedAt 2026-12-22T07:28:51.264Z`；15:27–15:28 在合并后最终构建上重跑并覆盖 14:05 的旧截图；`summary.total=164 / passed=164 / failed=0`）；日志 `.tmp/model-pool-routing/lead-qa-merged.log`（同内容 `lead-qa.log`）；截图目录 `.tmp/model-pool-routing/shots/`（报告登记 28 张，含 `tower-{1440,1920,1366,1280}-zh-light.png`、`tower-dossier.png`、`tower-sim.png`、`tower-route-management.png`、`atlas-demand-*`/`atlas-supply-*` 四视口、`atlas-edge.png`、`atlas-token.png`、`atlas-site.png`、`atlas-hover-edge.png`、`dark-{tower,atlas,atlas-supply}.png`、`en-{tower,atlas,atlas-supply}.png`、`state-empty.png`、`state-error.png`、`state-zero-traffic-atlas.png`）。报告/报告 md 已更新为合并后 318/164 数字、dist 15:25:45、exe 15:26:18、空态按钮「查看模型探测」→ `/runtime/probe`。独立 QA 复核记录：`.tmp/model-pool-routing/qa-independent-findings.md`（其自动 harness 因自身缺陷不作通过依据；有效真实端点/边界证据与已修 F-01 见该文件及 `qa-report.md` §5）。
- 数据来源：真实本地服务器 + 真实快照端点经 HTTP 验证（QA 临时库 + 副本中禁用 token 2）；浏览器富数据走查仅拦截 `/model-pool-routing/snapshot` 返回 `mockups/model-pool-routing-redesign/data.json`（30 路由 / 191 航道 / 14 真实边），其余 API 仍走真实本地服务；错误/空/零实流用拦截变体。**不是**对线上生产库的访问。
- 真实端点断言：缺管理员令牌 401；POST 被拒（404）；GET 200；`Cache-Control: no-store`；顶层 9 键齐全；数组不为 `null`；`sites[].passed/probes` 有值且合计等于 `overview`；停用父 Key 的航道保留（`tokenEnabled=false`，证据保留）；计数合理；未知金额为 `null`、真实 0 为 0；响应无凭据/密钥/URL/原始错误文本。
- 浏览器走查：塔台默认/切路由/20 航道/风险三类/搜索 `image`=7/`ArrowDown`/档案/推演三目标 + `Esc` + 焦点归还/`1`、`3` 快捷键/旧数字 `route` 与 `search` 深链；池谱 14 边、6 Key、7 模型、hover tooltip、真实线/Key/模型/站点/供给聚合线 Inspector、供给层 8/30/56、复位、零实流模型与空站点；空态（「查看模型探测」→ `/runtime/probe`）；管理抽屉打开/页签/关闭；1920/1366/1280 与 dark、en-US 无页面溢出；错误/空/零实流状态；各段 console 零错误（报告 `consoleErrors` 仅 2 条注入 500 变体的浏览器网络日志，属预期）。
- 未覆盖（如实）：未访问真实线上库；未对真实库执行抽屉写操作（保存/启停/删除仅打开、页签、焦点、关闭）；未单独断言英文推演/档案/管理抽屉与暗色下其他页面；未测伪本地化与读屏实时播报；极端 null/负值/已配置单价等变体仅在纯函数/Go 测试覆盖，未在真实浏览器逐一造数。

### 7.4 规格守卫（合并后复跑）

`node scripts/check-spec.mjs --strict`、`node scripts/check-spec.mjs --code internal`、`node scripts/check-spec.mjs --code web/src` 三项全部通过；合并后需求 436 条、矩阵覆盖 436/436（远程 435 条 + 本分支新增 FR-UI-034），远程 DEC-034~037 与本分支 DEC-038 引用各自有效；合并树中源码引用的 FR-UI-034 有效。

## 8. 已知偏差、风险与后续

- **航道档案不入 URL（设计取舍）**：URL 只维护 `view` 与 `route`（定稿 README §2.1 的共享选中模型承诺）+ 旧 `search` 兼容；塔台档案为本地交互态，刷新、切换视图或切路由后回到调度复盘，需要时重新点开；不登记 GAP。
- **与 mockup 的生产化偏差**：查询串替代 hash；30s 自动刷新 + 聚焦重取 + 手动刷新替代静态内联快照；明暗两态替代仅 Harbor 浅色；站点色按 `siteId` 映射主题 chart token（不按站点名固定 hex）；站点首字母取名称前 2 字符（`sp/sa/ma` 等，不是 `S/Sa/M` 特制映射）；耗时统一 `7.5s`（无空格，mockup 池谱为 `7.5 s`）；快照时刻显示 `YYYY-MM-DD HH:mm:ss`（含日期）；hero 两视图共用并多出刷新图标、「快照…」文本；`RouteDrawer` 为保留旧入口、旧版 antd 视觉不属新定稿视觉验收；推演目标状态在关闭抽屉/切路由时保留，刷新或切视图（塔台卸载）后重置。
- **口径边界**：`demand` 请求维度与 `lane.actual` 尝试维度不配平（快照 route 14：69 次请求 vs 67 次尝试）；`promptTokens/completionTokens` 为请求已上报 usage 合计（含取消/未知请求的 partial usage）；多账号站点水位仅展示首个账号（`accounts[0]`），其余为 `—`/不显示而非补 0；已删除分发 Key/航道/token 的历史请求或尝试仍计入总览但不归入已不存在的行，`Σkeys[].requests` 可小于 `overview.requests`，`keyCapForRoute` 匹配不到 Key 时回落全局 `maxRate`；`data.json` 的黄金数仅作夹具，生产真实库分位值以同一线性插值口径重算，不为对齐 mockup 改算法。
- **性能风险**：快照按库内全部请求/尝试全表扫描并在 Go 内聚合（约 13 条批量 SELECT，无 N+1），30s 自动刷新会重复读取；当前单机 SQLite 规模可用，若请求量到百万级应给端点增加时间窗/物化汇总或降低刷新频率，而不是让前端拼装或静默截断。
- **既有门禁/测试风险**：`scripts/check-no-raw-sql.mjs` 在本次改动前即失败（基线全在既有 persistence 文件；新代码只在 `internal/persistence/model_pool_routing*.go` 新增只读 SQL，`routeapi` 新代码 0 裸 SQL）；分支阶段曾记录全量 `internal/persistence` 与 routeapi 同跑时 `TestPricingTieredAndMixed` 长跑失败。合并 origin/main af7430f 并解决冲突后复验：`go test ./... -count=1` 全包通过，`go vet ./...` 与 `go build ./...` exit 0；`npm --prefix web run check` 318/318、`build` exit 0；规格守卫（含 `--code internal`/`--code web/src`）通过。
- **验收环境**：浏览器验收用合并后最终本地发布构建（dist 15:25:45 / exe 15:26:18）+ QA 临时库（富数据仅拦截快照接口使用定稿 `data.json`），未访问线上生产库；`.tmp/model-pool-routing/qa-report.md` / `qa-report.json` 为 lead 合并后最终 harness 结果（164/164，`generatedAt 2026-12-22T07:28:51.264Z`，28 张截图）；独立 QA 的自动 harness 因自身缺陷不作通过依据，其有效真实端点/边界证据与已修缺陷见 `.tmp/model-pool-routing/qa-independent-findings.md` 与 `qa-report.md` §5。
- **合并与编号**：本改版决策原编号 DEC-034 与 `origin/main` 6bceb60 的 DEC-034（运行导航精简）冲突，按「远程已占用 034/035/036」先重编号为 DEC-037；最终合入 `origin/main` af7430f 时远程 DEC-037 已被站点表格决策占用，再重编号为 **DEC-038**（文件 `docs/decisions/DEC-038-模型池与路由改版为路由塔台与池谱.md`），远程 DEC-034~037 的引用保持不变。冲突文档（04/05/07/08/10/11/13/15/docs README/decisions README）均以远程最新为基线合并、保留本分支 FR-UI-034/DEC-038 与远程全部条目；版本号冲突按顺序合并为两行并顺延路由分支行。
- **后续可选**：如需分享/刷新恢复航道档案，可在 `RoutingPage` 增加 `lane` query 并校验属于当前路由；如需页面内在线调整路由，仍通过「路由管理」抽屉（本轮不把写操作并入塔台/池谱）；请求量级增长后按上条做后端窗口/汇总优化。

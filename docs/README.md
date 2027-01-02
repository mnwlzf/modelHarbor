# ModelHarbor 需求与功能规格文档集 · 索引

| 项 | 内容 |
|---|---|
| 文档集编号 | MH-SPEC |
| 版本 | 2.07 |
| 状态 | 基线（Baseline） |
| 适用系统 | ModelHarbor（Go 网关 + React 管理台），代码基线 `E:\zf\ModelHarbor` |
| 编写依据 | 现有实现（代码）、`docs/` 下既有设计与实测记录、原始手写说明 `详细说明.md` |
| 维护方式 | 需求变更先改本文件「需求编号」对应条目，再改实现；每份文档末尾有变更记录 |

---

## 1. 这套文档解决什么问题

原始说明只有六条口语化要点（聚合分发、定时采集、分发限制、探测准入、协议兼容），
"要做什么"清楚，"做到什么程度、边界在哪、失败怎么办"不清楚。本套文档把六条要点展开为
可逐条验收的需求条目，并**逐条标注实现状态**，使文档同时具备三种用途：

1. **需求基线**：功能点、规则、阈值、异常均有编号，可直接用于排期与验收。
2. **实现现状说明书**：每条需求写明"已实现 / 部分实现 / 仅预留 / 未实现"，避免把规划当承诺。
3. **交接材料**：新人按文档地图阅读即可理解系统，不必先读 100 KB 的实施记录。

> 重要约定：**本文档描述"需求 + 现状"，不描述"应该怎样更好"**。凡代码未实现的能力，
> 一律标为 `部分实现 / 仅预留 / 未实现` 并写入对应文档的"差距"一节，不写成已具备。

---

## 2. 文档地图

| 编号 | 文档 | 回答的问题 | 主要读者 |
|---|---|---|---|
| MH-SPEC-00 | 本文件 | 怎么读、编号规则、状态图例 | 全部 |
| MH-SPEC-01 | [需求规格说明书（总体）](01-需求规格说明书-总体.md) | 产品是什么、给谁用、边界在哪、功能全景 | 产品 / 负责人 |
| MH-SPEC-02 | [上游接入与同步](02-功能需求-上游接入与同步.md) | 站点/账号/上游 Key 怎么接、同步什么、快照何时失效 | 后端 / 运维 |
| MH-SPEC-03 | [分发 Key 与准入规则](03-功能需求-分发Key与准入规则.md) | 下游拿到的 Key 受哪些限制、规则怎么匹配 | 产品 / 后端 / 前端 |
| MH-SPEC-04 | [模型池与主动探测](04-功能需求-模型池与主动探测.md) | 候选池怎么来、探测怎么做、频率怎么定 | 后端 |
| MH-SPEC-05 | [路由调度与请求转发](05-功能需求-路由调度与请求转发.md) | 一次请求怎么选路、失败怎么换、钱怎么预占 | 后端 |
| MH-SPEC-06 | [协议兼容与转换](06-功能需求-协议兼容与转换.md) | 四个协议支持到什么字段级、什么时候拒绝 | 后端 / 接入方 |
| MH-SPEC-07 | [计费对账与报表](07-功能需求-计费对账与报表.md) | 账单怎么补、金额/单价/缓存怎么算 | 财务 / 后端 |
| MH-SPEC-08 | [管理台与可观测](08-功能需求-管理台与可观测.md) | 控制台有哪些页面、每页能做什么 | 前端 / 运营 |
| MH-SPEC-09 | [非功能需求](09-非功能需求.md) | 安全、性能、可靠性、部署、上限 | 运维 / 架构 |
| MH-SPEC-10 | [数据与接口规格](10-数据与接口规格.md) | 表结构、管理 API、网关 API、错误码 | 后端 / 前端 |
| MH-SPEC-11 | [验收准则与追踪矩阵](11-验收准则与追踪矩阵.md) | 怎么算通过、需求→实现→证据 | 测试 / 负责人 |
| MH-SPEC-12 | [术语表](12-术语表.md) | 倍率、候选池、证据、对账…… 到底指什么（附录） | 全部 |
| MH-SPEC-13 | [前端规范 · 组件库与 i18n](13-前端规范-组件库与国际化.md) | 多组件库怎么选、界面怎么搭、文案怎么出、怎么校验 | 前端 / 设计 |
| MH-SPEC-14 | [主题与配色方案](14-主题与配色方案.md) | 配色怎么定义、两套组件库怎么共用一套 token、换肤怎么不返工 | 前端 / 设计 |
| MH-SPEC-15 | [商业化界面与交互规范](15-商业化界面与交互规范.md) | 页面怎么组织、操作怎么反馈、单用户意味着什么 | 产品 / 前端 / 设计 |
| MH-SPEC-16 | [技术选型与依赖规范](16-技术选型与依赖规范.md) | 哪些必须用库、数据库怎么写、依赖怎么引入 | 后端 / 架构 |
| MH-SPEC-17 | [工程规范 · 版本控制与提交信息](17-工程规范-版本控制与提交信息.md) | 提交怎么命名、中文与 Conventional Commits 怎么强制 | 全部 |

另有总述（面向业务读者的单篇说明）：[`../详细说明.md`](../详细说明.md)。

### 2.2 提案（待评审，未进入基线）

| 编号 | 提案 | 状态 | 通过后落地为 |
|---|---|---|---|
| PROP-001 | [协议处理方案](PROP-001-协议处理方案.md) | 已定稿 | 已落地 [DEC-001](decisions/DEC-001-协议内核-原生直通与成对桥接.md) + MH-SPEC-06 修订 |
| PROP-002 | [QQ 官方机器人接入与余额通知设计](PROP-002-QQ官方机器人.md) | **部分采纳（能力接入、通知、每日抽奖已落地；联系人绑定/其余待定）** | 能力接入为 [DEC-055](decisions/DEC-055-QQ官方机器人能力接入与回调隔离.md) + FR-QQ-001~008；通知为 DEC-056 + FR-NTF；抽奖为 [DEC-060](decisions/DEC-060-每日消费抽奖与QQ邮箱验证绑定.md) + FR-LOTTERY-001~008（均同步 08/09/10/11）；联系人绑定等其它设计仍待评审，不进入基线 |
| PROP-003 | [通用通知与模型余额不足规则](PROP-003-通用通知与模型余额不足规则.md) | **已实施首版（通用通知 + 余额不足；DEC-056）** | 已落地 [DEC-056](decisions/DEC-056-通用通知与余额不足提醒.md) + FR-NTF-001~006，同步 08/09/10/11；PROP-003 中多渠道回退、更多事件类型和可配置留存仍为后续评审范围 |

### 2.3 实施计划与决策记录

- [plan-profit-margin-lens.md](plan-profit-margin-lens.md)：盈亏分析按方案3 Margin Lens V3 落地记录（FR-BILL-036/044/045、FR-UI-027/035、DEC-039）：设置分离、显式 Key 承接映射、确认毛利与探测/未知成本口径、全量目录性能边界、Go/前端/隔离真实进程 E2E 验证证据与未部署线上说明（不是需求；冲突时以分册为准）。
- [DEC-044 路由塔台快照新增流量统计窗口](decisions/DEC-044-路由塔台快照新增流量统计窗口.md)（FR-UI-034、FR-FE-006）：`GET /model-pool-routing/snapshot` 新增可选 `window=7d|30d|all`（缺省 `7d`），仅按请求 `started_at_ms` UTC 包含式区间过滤 `proxy_requests` 与所属 `proxy_attempts`；站点、账号、Key、目录与探测证据保持当前全量状态，`meta.schema=2` 新增 `window`/`windowStartUtc`；前端 `/routing` 页头新增「近 7 天 / 近 30 天 / 全部」分段与 URL `window`，不同窗口独立缓存，`all` 仅手动刷新；非法窗口 400 `invalid_filter`。
- [DEC-046 公告正文安全渲染引入 Marked 与 DOMPurify](decisions/DEC-046-公告正文安全渲染引入Marked与DOMPurify.md)（FR-UI-040、FR-UI-010、FR-FE-006）：公告页正文按上游 Markdown/HTML 经 `marked` + `DOMPurify` 白名单安全渲染，禁图片/脚本/iframe/style/form 等，外链新标签页加固；新增直接依赖 `marked@^17.0.6`（MIT）与 `dompurify@^3.5.2`（MPL-2.0 OR Apache-2.0），仅公告懒加载 chunk 加载。
- [DEC-043 盈亏分析每日存档与指定业务日查询](decisions/DEC-043-盈亏分析每日存档与指定业务日查询.md)（FR-BILL-044/048、FR-UI-035、NFR-REL-009）：每个已结束业务日在业务日次日 06:00（业务时区）截档时点后封存一份单日 Margin Lens 快照到 `profit_daily_archives`；**归档时刻的分组/用户排除口径（行级 `scopeState`）与 Key 归属固化，后续口径修改不改写已封存业务日**；迟到费用回写仍归属原业务日，归档后 30 天内由后台按本地永久账本刷新存档成本/探测证据（只改成本侧，防退化守卫）；`/profit/margin` 已封存日只读本地存档、未封存且在 30 天回看内实时、更早未存档日 `not_archived`（金额全 `null`），窗口可混合并存并新增 `archive` 元数据与 `partial` 状态；页面工具栏新增「指定日期」单日查看。
- [DEC-049 公告页采用年表布局并新增本地已读标记](decisions/DEC-049-公告年表与本地已读标记.md)（FR-UP-045、FR-UI-040、FR-FE-006）：`/announcements` 按用户选定方案 03 改为月份索引条 + 纵向时间轴原地展开 + 右侧上游账号回执覆盖；新增本地表 `announcement_local_reads(site_id,announcement_id,local_read_at)` 只记录管理员在本项目首次展开时间，`GET /api/v1/admin/announcements` 附加可选 `localReadAt`，`POST /api/v1/admin/announcements/read {siteId,id}` 幂等写本地，不调用上游、不改变账号 `readAt`。有效待读=本地未读且上游非全读；展开成功才显示「本项目已读」，失败不误标；未读筛选刚读完保留至收起；标题行内 Markdown 窄白名单。最终验证：`go test ./... -count=1` 全包通过；`npm --prefix web run check` 388/388 且 typecheck/i18n/ui/theme/lint 全绿；`npm --prefix web run build`、`node scripts/check-spec.mjs --strict` 通过；真实快照构建页 74 项 headless Edge 走查通过。
- [DEC-048 探测调度公平与失败分级](decisions/DEC-048-探测调度公平与失败分级.md)（FR-POOL-042~046）：健康复核 P0（按 `valid_until` EDF）优先于同 Key 其他模型/协议的恢复，存在健康通过行时 recovery 每 4 个可恢复轮次最多 1 次；真实成功流量只续期同 `(Key, 上游模型, 上游协议)` 的 `passed` 24h 租约；决策表增 `model/protocol/client_protocol/selected/slack_ms` 观测；`Trigger` 仅唤醒，新增定向复测 `POST /tokens/{id}/probes/trigger`；连续第 3 次 403 路径级拒绝休眠 24h，明确能力失败 24h→7d，传输退避加 ≤10% 抖动；余额/快照等治理阻塞不探测。同步 MH-SPEC-04 1.12、10 1.51、11 1.95。
- [DEC-050 探测类别策略解耦](decisions/DEC-050-探测类别策略解耦.md)（FR-POOL-048/049）：图像类默认 168h 证据有效期（主动/首探/成功流量续期），独立启用开关、流量延迟、恢复失败上限 3、传输退避 1h→6h→24h、每站点×模型覆盖 K=1（24h 真实成功流量命中不受限）；文本类保持旧调度；可选 `textHot` 默认关闭，按 `(Key,模型,协议)` 的 24h/7d 去重成功请求数与新鲜期做滞回判定，仅跳过热门 `passed` 文本目标的到期复验。新增 `model_pool_text_hot`；同步 MH-SPEC-04 1.14、09 1.14、10 1.55、11、08/13、前端设置页与双语文案。
- [DEC-052 探测预算归账号与自适应调度](decisions/DEC-052-探测预算归账号与自适应调度.md)（FR-POOL-050~056 新增；FR-POOL-010/015/017/039/042/045/048/049、FR-UI-030/043、NFR-OPS-001、NFR-REL-005、NFR-PERF-006）：探测预算归启用账号（默认每账号 4/min、60/h）；站点只保留上游保护总闸（`siteCap*=0` 时等于启用账号之和、仅观测，不做站点前置拒绝；显式 >0 超限才 `budget_rate`）；先原子占额后联网、未发退还（`reserved→sent→refunded`）；每账号自留到期续期与首探预留，余量仅同站点短借给 renewal/first，retry/conversion 不借；`manual` 不因额度被拒但记账占额。调度按 `manual > due renewal > early renewal > retry > conversion`、保护优先级/运营重点清单/EDF，错峰（`W=max(0,validity/3−R)`、稳定 offset、旧记录铺开）与低峰提前（只作候选、逐件占额）；主动探测（原生+转换）失败重试自适应并在最长等待后暂停（`auto_retry_paused`；首探仍按 `firstRetryDelayMinutes`、不暂停），人工/真实成功唤醒；传输失败只退该账号≥1 分钟，同站点 1 分钟内 ≥2 个不同账号失败才设 1 分钟站点门；流量延时收窄为 `(Key,模型,协议)` 且只挡失败重试，`textHot` 仅展示、不再跳过到期复核；新 Key 首探并入同一预算并保障首批接入；总名额第一版仅人工改配置（GAP-67）；登记 GAP-68~72。同步 MH-SPEC-04 1.16、08 2.16、09 1.16、10 1.58、11 2.10、13 1.39、15 1.63。
- [DEC-058 QQ 机器人被动 AI 回复与大模型接入](decisions/DEC-058-QQ机器人被动AI回复与大模型接入.md)（FR-QQ-009~011 新增；FR-QQ-001/002/004/005/006/007/008 修订；NFR-OPS-001/005）：QQ 机器人设置增加 `llmEnabled`/`llmBaseUrl`/`llmKeySource`/`llmDownstreamKeyId`/`hasLLMApiKey`/`llmDefaultModel`/`llmHistoryTurns`，`llmApiKey` 只写并用 Vault 加密（下游 Key 仅内部解密）；`POST /qqbot/llm/models` 草稿拉取 OpenAI 兼容 `/models`；C2C 与群 @ 事件首次落库时同事务写 `qqbot_ai_replies(pending)` 并立即 ACK，后台 worker 调 `/chat/completions`、以 `msg_id`+`msg_seq=1` 被动回复、保留最近 N 轮（1–20 默认 6）、2000 截断、模型侧失败发固定提示且不自动重试/`unknown` 不重放、`sending` 启动恢复 `unknown`、`MODELHARBOR_DISABLE_WORKERS` 不启动 worker；新增 `qqbot_ai_replies`/`qqbot_ai_messages` 与 4 个管理面错误码（另 2 个任务内码不返回 HTTP）；同步 MH-SPEC-01 1.5、08 2.30、09 1.20、10 1.67、11 2.28。
- [plan-mainline.md](plan-mainline.md)：M0 主链路实施计划、任务拆分、验收证据与 M0 差距（不是需求；冲突时以分册为准）。
- [plan-frontend.md](plan-frontend.md)：M1 前端基线（React 管理台）范围、页面→API 映射、文件地图、验证证据与已知缺口（不是需求；冲突时以分册为准）。
- [plan-m2.md](plan-m2.md)：M2 Wave A（计费对账与三类报表 + 管理台 `/cost` `/pricing` `/cache`）范围、表/接口契约、任务所有权、验收与差距（不是需求；冲突时以分册为准）。
- [plan-m3.md](plan-m3.md)：M3 Wave B（跨协议转换成对桥 + 转换链探测证据 + 六策略补齐）范围、转换/规划/网关契约、任务所有权、验收与差距（不是需求；冲突时以分册为准）。
- [plan-m4.md](plan-m4.md)：M4 Wave C（管理快照同步 + 会话托管与续期 + 上游 Key 有限写回 + 计费核验 + 管理代次隔离 + 快照驱动的倍率/状态准入）范围、契约、任务所有权、验收与差距（不是需求；冲突时以分册为准）。
- [plan-b.md](plan-b.md)：方案 B 价格核查落地记录（FR-BILL-043/FR-UI-033）：后端下游倒挂接口与真实数据回归、前端四页签生产页面、验证证据与已知偏差（不是需求；冲突时以分册为准）。
- [plan-routing-cockpit.md](plan-routing-cockpit.md)：`/routing` 路由塔台 + 池谱改版落地记录（FR-UI-034、DEC-038，原 DEC-034 重编号）：只读快照端点与口径、前端文件地图、塔台/池谱功能落点、保留的 `RouteDrawer` 管理入口、合并 origin/main 后的验证证据与已知差距（不是需求；冲突时以分册为准）。
- [decisions/README.md](decisions/README.md)：DEC-001~062 决策记录（完整索引见该文件；最新为 [全局设置改为顶部多 Tab 多域工作台](decisions/DEC-062-全局设置改为顶部多Tab工作台.md)，此前为 [账单账号日任务与待回写驱动](decisions/DEC-061-账单账号日任务与待回写驱动.md)、[每日消费抽奖与 QQ 邮箱验证绑定](decisions/DEC-060-每日消费抽奖与QQ邮箱验证绑定.md) 等）。
- [DEC-061 账单账号日任务与待回写驱动](decisions/DEC-061-账单账号日任务与待回写驱动.md)：默认按账号与业务日合并全部模型，常规采集只处理开始日/结束日的待回写与同日未回写探测，头部窗口和按最早待办时间收窄的深扫共享预算。分页短重试、播种自愈、日终宽限与安全探测、多账号分时、容量告警和清理规则见 [07 §3.1](07-功能需求-计费对账与报表.md)；环境变量及生命周期见 [09](09-非功能需求.md)，`*` 作用域、修复、迁移与回滚见 [10](10-数据与接口规格.md)，验证边界见 [11](11-验收准则与追踪矩阵.md)。
- [decisions/README.md](decisions/README.md)：DEC-001~062 决策记录（完整索引见该文件；最新为 [全局设置改为顶部多 Tab 多域工作台](decisions/DEC-062-全局设置改为顶部多Tab工作台.md)，此前为 [余额通知消息不展示模型并按业务时区展示快照时间](decisions/DEC-061-余额通知消息不展示模型并按业务时区展示快照时间.md)、[每日消费抽奖与 QQ 邮箱验证绑定](decisions/DEC-060-每日消费抽奖与QQ邮箱验证绑定.md) 等）。
- [DEC-061 余额通知消息不展示模型并按业务时区展示快照时间](decisions/DEC-061-余额通知消息不展示模型并按业务时区展示快照时间.md)（FR-NTF-002/006 修订、NFR-COMPAT-001）：余额告警低余额/恢复/重复提醒不再展示匹配模型（模型仅保留为规则范围与管理面事件数据）；消息里的快照时间不再直接拼接存储的 UTC 字符串，改按启动配置的业务时区渲染 `YYYY/MM/DD HH:mm:ss (UTC±HH:MM)`（默认 UTC+8），存储/事实/API 仍为 UTC；`Store.SetBusinessLocation` 由 `app.Build` 注入；历史已生成通知不回写。同步 MH-SPEC-08 2.33、11 2.31、README 2.05。
- [DEC-047 倒挂自动禁用保护](decisions/DEC-047-倒挂自动禁用保护.md)（FR-DK-038、FR-RT-049、FR-BILL-049、FR-UI-041）：后台每分钟复用倒挂页行级口径自动判定，命中即按（下游 Key、上游 Key、实际路由模型）写入策略内 `inversionBlocks` 禁用 30min；到期无条件恢复放行并进入 observing，禁用期内不提前续禁；之后只认恢复后新流量产生的已对账报价（请求开始时间严格晚于恢复/放行水位），新证据仍倒挂才重新禁用 30min，已恢复/无新证据/未知继续放行；手动禁用/解除各 30min，解除窗口内不自动重禁，窗口结束按放行期间新证据判断；规划硬过滤 `inversion_blocked`（全冷却不提升）、可见性/预览同口径、尝试前重读命中不出站换候选、已发出不追回；倒挂页保留 pair 并标「已禁用该上游 Key」；分发 Key 编辑/详情页管理展示，`PUT` 不得清空服务端记录。

### 2.1 推荐阅读路径

- **只想搞清"这个站是干什么的"**：`详细说明.md` → MH-SPEC-01 → MH-SPEC-12。
- **要接入/排障**：MH-SPEC-01 → MH-SPEC-02 → MH-SPEC-05 → MH-SPEC-06 → MH-SPEC-10。
- **要理解调度与探测**：MH-SPEC-04 → MH-SPEC-05 → MH-SPEC-09。
- **要验收**：MH-SPEC-11（含差距清单）→ 各文档"验收要点"。
- **要改代码**：MH-SPEC-16（选型与数据访问红线）→ MH-SPEC-10（表与接口）→ 对应功能文档的"实现位置"行。
- **要写前端**：MH-SPEC-15（页面模板与交互纪律）→ MH-SPEC-13（多组件库与 i18n 红线）→ MH-SPEC-14（主题与配色）→ MH-SPEC-08（页面职责）。
- **要提交代码**：MH-SPEC-17（中文 Conventional Commits 与 hook/CI 门禁）→ AGENTS.md §6。

---

## 3. 需求编号与状态

### 3.1 编号规则

```
FR-<域>-<三位序号>      功能需求（Functional Requirement）
NFR-<域>-<三位序号>     非功能需求（Non-Functional Requirement）
```

| 域 | 含义 | 归属文档 |
|---|---|---|
| `UP` | 上游（站点 / 账号 / 上游 Key / 同步） | MH-SPEC-02 |
| `DK` | 分发 Key 与授权规则 | MH-SPEC-03 |
| `POOL` | 模型池、探测、证据 | MH-SPEC-04 |
| `RT` | 路由、调度、转发、冷却、预算 | MH-SPEC-05 |
| `PROTO` | 协议兼容与跨协议转换 | MH-SPEC-06 |
| `BILL` | 账单采集、对账、金额、价格、缓存 | MH-SPEC-07 |
| `UI` | 管理台页面与交互 | MH-SPEC-08 |
| `QQ` | QQ 官方机器人接入、回调与消息 | MH-SPEC-08 / MH-SPEC-10 |
| `LOTTERY` | QQ 邮箱验证绑定、每日消费抽奖与 SMTP | MH-SPEC-08 / MH-SPEC-10 |
| `JOB` | 后台任务与调度器 | MH-SPEC-02 / 07 交叉，见 09 |
| `SEC` / `PERF` / `REL` / `OPS` / `COMPAT` | 非功能 | MH-SPEC-09 |
| `FE` | 前端实现红线（组件库、样式、封装） | MH-SPEC-13 |
| `I18N` | 国际化 | MH-SPEC-13 |
| `PAL` | 主题与配色 | MH-SPEC-14 |
| `UX` | 页面模板、状态、反馈、可发现性 | MH-SPEC-15 |
| `SU` | 单用户边界（无多租户/RBAC/协作） | MH-SPEC-15 |
| `LIB` | 技术选型、依赖引入与门禁 | MH-SPEC-16 |
| `DB` | 数据访问层（ORM、迁移、查询、事务） | MH-SPEC-16 |
| `GIT` | 版本控制、提交信息与合并门禁 | MH-SPEC-17 |

编号一旦分配**不复用、不重排**；需求作废时保留编号并标 `已作废`。

### 3.2 优先级

| 级别 | 判定 |
|---|---|
| P0 | 缺它就不可用（启动、鉴权、转发主链路、密钥安全） |
| P1 | 当前交付范围内必须闭环（Sub2API 接入、探测准入、计费对账、管理台主页面） |
| P2 | 增强项/后续阶段（多平台完整适配、图像音频、历史归档） |

### 3.3 实现状态（全文统一）

| 标记 | 含义 | 判定标准 |
|---|---|---|
| ✅ 已实现 | 代码具备且主链路可跑通 | 有实现、有测试或无阻塞性缺口 |
| ◐ 部分实现 | 有代码，但受平台/协议/验收限制 | 典型：仅 Sub2API；或部分字段/边界未覆盖 |
| ○ 仅预留 | 有类型/常量/入口但无实际能力 | 例如 One API、订阅执行 |
| ✗ 未实现 | 无实现 | 明确写入差距清单 |

**状态判定必须可追溯到代码或文档**，正文里以「来源：`文件:行号`」或「来源：`docs/xxx.md`」标注。

---

## 4. 全文写作约定

1. **数字照抄实现**：间隔、上限、超时、阈值一律写具体数字与单位，不写"较短""较大"。
2. **字段用真实名**：JSON 字段、表名、环境变量、错误码使用实现中的原始拼写（如 `minRate`、`MODELHARBOR_BUSINESS_ZONE`、`rate_out_of_range`）。
3. **未知即未知**：系统多处遵循"未知 ≠ 0"（金额、单价、命中率、倍率）。文档同样不得把未取到的值写成 0。
4. **区分两套账**：上游美元账单与本地记账单位额度/预占互不冲抵，凡涉及金额必写明是哪一套。
5. **区分三个"平台"**：站点接入类型（`platform`）、厂商（`vendor`）、上游协议（`protocol`）不是一回事，见 MH-SPEC-12。
6. **不承诺未验收能力**：Docker 部署、桌面壳、多实例一致性等，按现状标注。

---

## 5. 版本与变更记录

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| 1.0 | 2026-12-14 | 首版：依据代码基线整理六条要点为 12 份规格文档 | 需求整理 |
| 1.1 | 2026-12-14 | 新增 MH-SPEC-13（组件库与 i18n 红线）、MH-SPEC-14（主题与配色）；补 `FE`/`I18N`/`PAL` 领域码 | 需求整理 |
| 1.2 | 2026-12-14 | 新增 MH-SPEC-15（商业化界面与交互 · 单用户）；补 `UX`/`SU` 领域码 | 需求整理 |
| 1.3 | 2026-12-14 | 新增 MH-SPEC-16（技术选型与依赖 · 数据访问层不手写 SQL）；补 `LIB`/`DB` 领域码 | 需求整理 |
| 1.4 | 2026-12-14 | 纳入 HeroUI v3（DEC-003）；新增 MH-SPEC-17（中文 Conventional Commits 门禁）；补 `GIT` 领域码 | 需求整理 |
| 1.5 | 2026-12-14 | 纳入 M0 实施计划与 DEC-004~006；标注 DEC-002 在 M0 暂缓实施 | 需求整理 |
| 1.6 | 2026-12-14 | 新增 plan-frontend（M1 前端基线：页面→API、文件地图、验证证据与缺口）；同步 T7 与 GAP-M0-08 | 需求整理 |
| 1.7 | 2026-12-15 | 新增 plan-m2（M2 Wave A：上游账单对账、金额/价格/缓存报表与三页管理台）；新增 billing 环境变量项（MH-SPEC-09） | 需求整理 |
| 1.8 | 2026-12-15 | 新增 plan-m3（M3 Wave B：成对协议桥、转换链探测证据、六策略补齐）与 DEC-008；同步 05/06/10/11 的 M3 状态与差距 | 需求整理 |
| 1.9 | 2026-12-15 | 新增 plan-m4（M4 Wave C：管理快照、会话托管与续期、上游 Key 有限写回、计费核验、管理代次隔离、快照驱动的倍率/状态准入）与 DEC-009 | 需求整理 |
| 1.10 | 2026-12-18 | 新增 DEC-015（主题收敛为明暗两态）与 DEC-016（站点页结论区卡片化与表格可读性重排）；决策索引范围改为 DEC-001~016 | 需求整理 |
| 1.11 | 2026-12-18 | 新增 DEC-017（结论区卡片化推广到全部数据页）与 DEC-018（站点金额列分色并新增数据时间列）；决策索引范围改为 DEC-001~018 | 需求整理 |
| 1.12 | 2026-12-18 | 新增 DEC-019（站点详情收敛为单页并对齐参考实现）；决策索引范围改为 DEC-001~019 | 需求整理 |
| 1.13 | 2026-12-20 | 新增 DEC-025（请求日志安全清理与账单解耦）与 FR-UI-028；同步 08/09/10/11 的清理范围、保留行与验证证据 | 需求整理 |
| 1.14 | 2026-12-20 | 新增 DEC-026（上游 Key 启停仅本地并退出全流程）；决策索引范围改为 DEC-001~026 | 需求整理 |
| 1.15 | 2026-12-20 | 新增 DEC-027（上游 Key 账号工作台与淡紫浅色主题）；决策索引范围改为 DEC-001~027 | 需求整理 |
| 1.16 | 2026-12-21 | 新增 DEC-028（金额页改为 Bento 驾驶舱与聚合明细）与 DEC-029（上游站点账号拆分与同页视图切换）；决策索引范围改为 DEC-001~029；同步 MH-SPEC-08 1.52、MH-SPEC-15 1.32、MH-SPEC-02 1.5、MH-SPEC-11 1.38 | 需求整理 |
| 1.17 | 2026-12-21 | 修订 DEC-029 站点页规格以对齐已确认的 01 + 02 组合稿：九列紧凑单面板、搜索+状态 chip、固定每页 5 个站点与自定义文字分页，移除平台筛选/勾选批量/排序/创建时间列/列显示/刷新按钮/每页条数/跳页/读表说明等旧描述；同步 MH-SPEC-08 1.53、MH-SPEC-15 1.33、MH-SPEC-02 1.6、MH-SPEC-11 1.39 | 需求整理 |
| 1.18 | 2026-12-21 | 新增 DEC-030（账单回填参数对齐 Sub2API 面板限流默认值）；决策索引范围改为 DEC-001~030；同步 MH-SPEC-07/09/10/11 的默认值 | 需求整理 |
| 1.19 | 2026-12-21 | 新增 DEC-031（分发 Key 创建不弹明文并修复复制回退）；决策索引范围改为 DEC-001~031；同步 MH-SPEC-03 1.6、08 1.56、15 1.37、11 1.43 | 需求整理 |
| 1.20 | 2026-12-21 | 新增 DEC-032（回填游标终态、调度公平、任务模型拼写与存量修复）；决策索引范围改为 DEC-001~032；同步 MH-SPEC-07 1.11、MH-SPEC-10 1.22、MH-SPEC-11 1.45 | 需求整理 |
| 1.21 | 2026-12-21 | 新增 FR-UI-030 探测运行 · 因果台账（方案 04，`/runtime/probe`）与只读端点 `GET /api/v1/admin/probe-flow/ledger`；全量 Go/前端测试、构建与真实快照 fixture 浏览器走查通过（◐ → ✅、GAP-65 关闭）；同步 MH-SPEC-08 1.58、MH-SPEC-10 1.23、MH-SPEC-11 1.46、MH-SPEC-04 1.5 | 需求整理 |
| 1.22 | 2026-12-21 | 新增 FR-UI-031（日志探针 · 回填明细子页面）与 FR-BILL-038（回填明细只读聚合与游标遥测扩展）；同步 MH-SPEC-07 1.12、08 1.59、10 1.24、11 1.47、13 1.14、15 1.39；回填明细只读诊断；P2 空页/旧 tail 回读循环另由 DEC-032 修复（原 GAP-66） | 需求整理 |
| 1.23 | 2026-12-21 | 补充 FR-UI-031 的真实管理台浏览器走查证据（1440/1920/1280、搜索下拉、展开、复制、刷新、明暗、en-US、console 零错误），同步 MH-SPEC-11 1.48 | 需求整理 |
| 1.24 | 2026-12-21 | 新增 DEC-033（探测与观测拆分为模型探测、探测运行与日志探测等独立子页面）；决策索引范围改为 DEC-001~033；同步 MH-SPEC-08 1.60、MH-SPEC-11 1.49、MH-SPEC-13 1.15、MH-SPEC-15 1.40 | 需求整理 |
| 1.25 | 2026-12-21 | 新增 FR-BILL-041 models.dev 标准价定时同步、FR-BILL-042 等效分组倍率与倒挂判定、FR-UI-032（◐）展示方向稿；同步 07/08/09/10/11 | 实现同步 |
| 1.26 | 2026-12-21 | 新增 FR-BILL-043（◐）下游 Key 映射、默认标准计费与倒挂判定、FR-UI-033（◐）下游 Key 倒挂与独立明细页签；同步 07/08/10/11 与三套设计稿 v2.2 | 实现同步 |
| 1.27 | 2026-12-21 | 方案 B 落生产：FR-BILL-043/FR-UI-032/FR-UI-033 转 ✅；`/pricing` 四页签、下游倒挂 API 与真实数据回归、前端 155 测试与 QA 真实浏览器证据；同步 07/08/10/11 | 实现同步 |
| 1.28 | 2026-12-21 | 合并 origin/main：保留 DEC-001~033 与回填明细/探测运行需求；价格核查需求重编号为 FR-BILL-041~043、FR-UI-032/033，方案 B 落地记录与游标误报修正并入本分支 | 需求整理 |
| 1.29 | 2026-12-21 | 合入 DEC-034（运行导航精简为模型探测与日志探测：删除旧 `/runtime` 模型探测，原探测运行改名模型探测，运行分组只保留两个直属菜单项）；决策索引范围改为 DEC-001~034；同步 MH-SPEC-04 1.6、08 1.66、10 1.30、11 1.55、13 1.16、15 1.41 | 需求整理 |
| 1.30 | 2026-12-21 | 修复 FR-UI-029 日志探测短视口底部被裁：`.mh-lp-page` 补纵向兜底滚动（`flex:1 1 auto; min-height:0; overflow-y:auto`，子块不收缩）；补 CSS 回归断言并 1440×760 真实浏览器验证可到达作用域表、分页与页脚；同步 MH-SPEC-08 1.67、MH-SPEC-11 1.56 | 需求整理 |
| 1.31 | 2026-12-21 | FR-UI-030 模型探测列表不再展示停用目标：站点/账号/上游 Key 停用或 `tokenConfigs.config.enabled`/`autoProbe` 关闭的目标不进入台账、概览计数、状态筛选与 inspector；移除「停用」chip；同步 MH-SPEC-04 1.7、02 1.7、08 1.68、10 1.31、11 1.57 | 需求整理 |
| 1.32 | 2026-12-21 | 新增 FR-UP-043（上游 Key 分组缺失标记）并修复 FR-UI-012 账号工作台 Key 表：Key 列收窄到 150、分组列扩到 152 并换行完整展示；快照找不到分组时以 `groupDeleted` +「分组已删除」标签标记；状态/模型启停写入用响应立即回填列表缓存，所选 Key 按 id 派生防旧值；同步 MH-SPEC-02 1.8、08 1.69、10 1.32、11 1.58、15 1.42 | 需求整理 |
| 1.33 | 2026-12-22 | 价格核查 `/pricing` 顶部搜索条件改紧凑单行（窗口日期内联、默认窗口无标签行、模型图标输入固定宽度、更新文案缩短为「更新于 HH:mm:ss」且可键盘聚焦），页签面板 `.mh-px-panel` 成为唯一纵向滚动容器并修复内容被裁无法滚动；修复模型失焦提交与页签/翻页同 tick 写入互相覆盖（FR-UI-004），矮屏逐行明细取消双层滚动；新增 `web/tests/pricing-layout.test.ts` 与真实浏览器 1440×760/1280×760/1024×700/1024×500 验证；同步 MH-SPEC-08 1.70、MH-SPEC-15 1.43、MH-SPEC-11 1.59、MH-SPEC-07 1.18 | 实现同步 |
| 1.34 | 2026-12-22 | 澄清下游倒挂计数粒度并修复台账行内状态误标：`invertedPairs` 按上游 Key × 下游 Key 组去重，`invertedClasses` 按模型 × 价类计；台账新增 `laneDownstreamVerdict` 只按本行模型过滤 `classes` 判断，不再用整组 `pair.inverted` 把同组其它模型行标成倒挂；同步 MH-SPEC-08 1.71、MH-SPEC-07 1.19、MH-SPEC-11 1.60 | 实现同步 |
| 1.35 | 2026-12-22 | 适配多下游 Key：`/pricing` 新增第五个顶层页签 `上游 Key → 可用下游 Key`（`priceTab=mappings`），将原映射表/状态筛选/搜索/抽屉迁出；`下游 Key 倒挂` 只保留结论、KPI 与下游 Key 卡片，卡片 6 张/页，映射表筛选后 20 组/页（`paginateItems`，越界钳制）；补单测与烟测；同步 MH-SPEC-08 1.72、MH-SPEC-11 1.61 | 实现同步 |
| 1.36 | 2026-12-22 | 新增 DEC-035（请求失败诊断原文与上游身份可读化）、FR-RT-047 与 NFR-SEC-016（NFR-SEC-014/015 原义不变；NFR-SEC-016 为新编号）；修订 FR-RT-032、FR-UI-007、FR-UI-015、FR-PROTO-025、FR-UX-018、NFR-SEC-010、NFR-OBS-003 并澄清 FR-I18N-006：仅管理员请求详情（`GET /requests/{id}`）返回失败诊断原文并在管理台只读展示，`GET /requests` 列表保留既有 attempts 与已存名称但剔除 `errorDetail*` 三字段；64 KiB/2s、不写应用运行日志/下游/遥测、不存凭证；同步 MH-SPEC-05 1.5、02 1.9、06 1.2、08 1.73、09 1.7、10 1.33、11 1.62、13 1.17、15 1.44；无表结构/迁移/端点/错误码变更 | 需求整理 |
| 1.37 | 2026-12-22 | DEC-035 最终实测回填：MH-SPEC-11 1.63 记录 `go test -count=1 ./...` 全绿、`go vet`/`go build`/`gofmt -l`/`git diff --check` 通过，`npm --prefix web run check` 234/234（`request-error.test.ts` 25/25）与 `build` 成功，真实 `web/dist` + 本地 mock 管理 API 的 headless Chrome 1440×900/1024×720 走查 57 次 API 调用、console errors/warnings 0（非真实 Go 进程 E2E）；记录集成时发现并修复的既有 UI bug：AntD `<Timeline items>` 误用 `content:`（AntD 5 只渲染 `children:`）导致所有尝试卡片静默不渲染，改为 `children:` 并新增静态回归测试，浏览器实测尝试卡 2/2 渲染、切换前失败尝试原文可见；同步 MH-SPEC-08 1.74、DEC-035 验证；决策索引仍为 DEC-001~035 | 需求整理 |
| 1.38 | 2026-12-22 | SQL 性能整改：请求/探测/日志倍率毫秒虚拟生成列与索引，账单清理/匹配查询与播种游标，探测决策状态变化 + 1 小时心跳与保留期分批清理，请求 SQL 分页/概览聚合，探测台账单次查询；同步 MH-SPEC-04 1.8、09 1.8、10 1.34、11 1.64 | 实现同步 |
| 1.39 | 2026-12-22 | 修复旧毫秒虚拟列的浮点舍入偏差：改 RFC3339 文本整数拆分计算，`perf_millis_integer_v1` 重建旧列，`perf_indexes_reindex_v2` 重建索引；同步 MH-SPEC-10 1.35、MH-SPEC-11 1.65 | 实现同步 |
| 1.40 | 2026-12-22 | 新增 DEC-037（站点表格填满视口并按区域内滚动）：站点页默认每页 10 个站点；面板填满剩余视口高度，toolbar/告警/表头/底部分页保持固定，`ResizeObserver` 测高后交给 `scroll.y`，仅表体内部滚动、页面与侧栏不纵向滚动；补前端布局断言与真实浏览器 1440×1000 / 1440×900 验证；同步 MH-SPEC-08 1.75、15 1.45、11 1.66、13 1.18 |

### 5.1 已知的文档级缺口

- 本文档集**不含**数据库升级脚本细节（见 `docs/implementation-progress.md` 与代码 `internal/persistence`）。
- 性能指标多为单机实测值（见各文档"性能"节），未做容量规划结论。
- 未覆盖 UI 视觉稿（`mockups/probe-observatory/` 为方案 04 的设计来源与评审素材，不是需求基线；`mockups/model-pool-routing-redesign/` 为 FR-UI-034 路由塔台 + 池谱的定稿来源与评审素材，其 `option-01/02/03`、`index.html`、`review.png` 仅供留档，生产范围以 MH-SPEC-08 FR-UI-034 为准）。
| 1.41 | 2026-12-22 | 合并 origin/main af7430f（保留远程 1.35–1.40：多下游 Key 映射页签、DEC-035/036 实测与 SQL 性能整改/毫秒列修复等全部条目）；新增 [DEC-038](decisions/DEC-038-模型池与路由改版为路由塔台与池谱.md)（模型池与路由改版为路由塔台与池谱；本决策原编号 DEC-034，经远程 DEC-034 与 DEC-037 两次占用后重编号为 DEC-038，远程 DEC-034~037 保留）与 [plan-routing-cockpit.md](plan-routing-cockpit.md) 落地记录；FR-UI-034 落生产、FR-UI-013 作废；决策索引改为 DEC-001~038；同步 MH-SPEC-08 1.76、10 1.36、11 1.67、04 1.9、05 1.6、07 1.20、13 1.19、15 1.46；合并后最终实测：`npm run check` 318/318（新增 routing 测试 80 项）、`npm run build` exit 0（RoutingPage 158,041 B / CSS 68,819 B，dist 15:25:45）、Go 定向两包 10 条 PASS、lead 浏览器 QA 164/164（`generatedAt 2026-12-22T07:28:51.264Z`，28 张截图） | 需求整理 |
| 1.42 | 2026-12-22 | 修复 MH-SPEC-08 FR-UI-029 上游失败待确认提示不可关闭：新增本地化关闭按钮与焦点环，按已确认行数在 `localStorage` 收起并在行数增长或清零后再现；不改待回写、未知金额、分桶与 P0；补 3 项测试和真实浏览器验证；同步 MH-SPEC-11 1.68 | 实现同步 |
| 1.43 | 2026-12-22 | 新增 [DEC-039](decisions/DEC-039-盈亏分析改版为Margin-Lens与确认毛利口径.md) 与 [plan-profit-margin-lens.md](plan-profit-margin-lens.md)：盈亏分析 `/profit` 按用户选定方案3 Margin Lens V3 落仓库（未部署线上），设置页只保留数据库连接、口径/Key 承接映射独立持久化、显式 `keyAccounts` 归因、确认毛利=归因实收−（请求实扣+实计探测）、未知单列不补0、全量目录30组/209用户零流量可选可预置；FR-BILL-036 改写并新增 FR-BILL-044/045、FR-UI-027 收敛、新增 FR-UI-035；同步 MH-SPEC-07 1.21、08 1.78、09 1.9、10 1.37、11 1.69；决策索引更新至 DEC-039 | 需求整理 |
| 1.44 | 2026-12-22 | 修复 FR-UI-035 统计口径抽屉添加分组时的持续滚动：内联目录改为固定高度居中弹窗，行内原地切换计入状态、不重排/不禁用/不插入卡片，背后抽屉滚动隔离；同步 MH-SPEC-08 1.79、FR-UI-035 与 `web/tests/profit.test.ts` 回归；无后端/API 变更 | 实现同步 |
| 1.45 | 2026-12-22 | 修复 FR-UI-035 模型贡献与用户贡献无法纵向滚动：`/profit` 根 `.mh-ml` 在 flush 布局中成为剩余高度滚动容器且子项不收缩，滚轮可达底部口径说明；同步 MH-SPEC-08 1.80 与 `web/tests/profit.test.ts` 回归（323/323）；无后端/API 变更 | 实现同步 |
| 1.46 | 2026-12-22 | 按用户要求删除 `FR-UI-026` 独立 `/reports` 报表页（侧栏入口、页面/路由/分块、reports locale 与 ui-kit 登记）；旧地址重定向 `/cost`，费用/缓存/价格明细与后端只读 API 不变；补 `pages.test.ts` / browser-smoke 退役断言与双语浏览器验证；同步 MH-SPEC-08 1.81、11 1.70、15 1.47 | 实现同步 |
| 1.47 | 2026-12-22 | FR-UI-035 适配多 Key：Key 台账改为独立默认 Tab，Key 台账/模型贡献/用户贡献统一每页 10 条分页（搜索跨全量并重置页、What-if 保持当前页），点击 Key 进入对应模型贡献；同步 MH-SPEC-08 1.82、`web/tests/profit.test.ts` 8/8（全套 326/326）与 Mock API 23 Key headless Edge E2E 20/20；无后端/API 变更 | 实现同步 |
| 1.48 | 2026-12-23 | 新增 [DEC-040](decisions/DEC-040-账单游标自动恢复与手动修复.md)：账单游标整页重叠自动前移追赶（保留 tail/checkpoint、继续累计无进展告警）、`checkpoint_missing` 连续 3 次自动放弃旧检查点（新列 `checkpoint_missing_reads`、原因码 `checkpoint_abandoned`）；新增管理员手动修复 `POST /billing/tasks/repair` 与回填明细「修复游标」弹窗，原始拼写任务在快照/遥测/前端分开归属（FR-BILL-005/037/038/046、FR-UI-029/031/036）；同步 MH-SPEC-07 1.22、08 1.83、10 1.38、11 1.71、13 1.20、15 1.48；本地 Go/前端全量验证通过；生产一致性备份、离线演练、headless Edge 走查与线上 13 条异常任务修复回读证据见 MH-SPEC-11 1.74 | 需求整理 |
| 1.49 | 2026-12-23 | 修复 FR-BILL-043 下游倒挂窗口测算把同一上游 Key 的整条 `(model, tokenId)` 流量复制给每个可用下游 Key 的问题：内部新增按实际下游 Key 归属的 `PricingReport.DownstreamLanes`（不进入 `/pricing` JSON），`trafficRows/actualCostUsd/downstreamRevenueUsd/modeledMarginUsd` 只读取该 Key 的已对账行；补真实多 Key 流量混用回归；同步 MH-SPEC-07 1.23、10 1.39、11 1.72 | 修复同步 |
| 1.50 | 2026-12-23 | 补齐 FR-BILL-043 按实际 Key 归属后的零流量边界：仅有价格可比但本窗口 `trafficRows=0` 的已核验 pair 不贡献且不拖累 `summary`/`keys[]` 金额；有流量但收入未知仍保持原有 `null` 口径，纯零流量 Key 的实报合计保持 `"0"`；回归覆盖双 Key 混流 + 第三个 Key 零流量场景；已部署线上 `sha-1668a90`（2026-12-23 10:28 +08），当日接口 376 行与账本 376 行/实报 `$1.5047271232` 对齐，`invertedPairs=0`；同步 MH-SPEC-07 1.24、10 1.40、11 1.73 | 修复同步 |
| 1.51 | 2026-12-23 | 回填 DEC-040 生产验证到 MH-SPEC-11 1.74：备份 98,263,040 字节 SHA-256 `70e2b425…13666c1` integrity ok；备份副本 + 新二进制 + 新内嵌前端演练 13 次修复 200、旧版本重放 409、九张表行数不变；headless Edge 1440×900 实测回填明细原始拼写、两种动作默认项、确认成功提示/快照刷新与清检查点警告；生产 01:46Z 部署 `sha-5f660e4` 并迁移列，02:14:27Z 经新 API 修复 13 条（账号1 `restart_round`，账号4 六模型×两业务日 `clear_checkpoint`），02:29:44Z 回读全表 last_error 非空 0 条、账号1 page 1→8 单调推进/7 次读取无同页重试/noProgress=0/checkpoint 保留，账号4 六条 day22 各完成一次空页基线后经额外事务置空 active_until 停空轮询（6 行），其后读取 0 次。 | 需求整理 |
| 1.52 | 2026-12-23 | FR-UI-015 请求日志新增「上游站点 / 账号 / 上游 Key」列：取最后一次实际尝试的请求时名称+ID 快照（`attempt.data.siteName/accountName/tokenName` 与 ID），不回查当前实体表，不把候选当实际使用；补快照在 Key 改名/删除后仍保留的回归；同步 MH-SPEC-05 1.7、08 1.84、10 1.41、11 1.75 | 实现同步 |
| 1.53 | 2026-12-23 | FR-UI-033 台账多下游 Key 行内收敛：行内上游列只保留固定高度汇总，不再逐条挂下游 Key 名称；新增按「上游 Key × 本行模型」限定的「本模型可用下游 Key」抽屉（筛选/搜索/每页 10 个分页、本模型结论与安全垫、复用逐 pair 核对并支持键盘返回，映射页签带 `tokenId + model` 搜索预填）；展开区 strip 同入口并删除 `pairs[0]` 代表；前端合并主流后 `npm --prefix web run check` 332/332、`npm --prefix web run build` 通过，`go test ./... -count=1` 全绿；同步 MH-SPEC-08 1.85、MH-SPEC-11 1.76。 | 实现同步 |
| 1.54 | 2026-12-23 | 新增 DEC-041：请求日志默认 30 天自动保留、设置页 1–3650 可调（FR-UI-037；`GET/PUT /settings/retention`、`gateway_settings` 持久化、每小时分批安全清理，财务表零删除）；新增探测成本事实 `model_pool_probe_cost_facts`（触发器镜像、旧库回填、报表只读），`model_pool_probe_events` 清理不再影响盈亏/消费报表（FR-BILL-047）；同步 MH-SPEC-04 1.10、07 1.25、08 1.86、09 1.11、10 1.42、11 1.77。 |
| 1.55 | 2026-12-23 | FR-UI-035 按用户要求将「统计口径与排除」由右侧抽屉改为居中 dialog（antd Modal，宽 960px，头部标题与底部重置/保存固定、仅主体纵向滚动）：`ScopeDrawer.tsx` → `ScopeDialog.tsx`，旧 `.mh-ml-drawer*` 样式移除，弹窗内目录选择/编辑/保存行为不变；补 `web/tests/profit.test.ts` dialog 静态回归；合并 origin/main 后 `npm --prefix web run check` 335/335、`npm --prefix web run build`、`node scripts/check-spec.mjs` 通过；同步 MH-SPEC-08 1.87、11 1.78、15 1.49（FR-UX-003 显式例外）。 | 实现同步 |
| 1.56 | 2026-12-23 | 新增 [DEC-042](decisions/DEC-042-模型映射改为Key级并退役全局映射.md)：模型映射改为按分发 Key 归属的显式单跳规则（新表 `downstream_key_model_mappings`、索引 `idx_key_model_mappings_key_updated`、`UNIQUE(key_id,source_model)`、`ON DELETE CASCADE`），源名与目标都必须通过该 Key 当前模型准入、目标必须是静态可用的真实路由；命中后单跳解析、目标失败不回退原模型、未知结果不重放，映射读取失败 503 `routing_unavailable` 不静默直通；请求快照记 `data.model`（实际路由目标）、`requestedModel`（归一请求名）与命中时 `appliedModelMapping` 快照，响应/计费/报表按实际路由目标与账本证据，历史不重写。新增 `/api/v1/admin/key-model-mappings` 系列 6 个端点与 5 个错误码（`invalid_key_model_mapping`、`duplicate_key_model_mapping`、`key_model_mapping_not_found`、`model_mapping_source_denied`、`model_mapping_target_unavailable`）；旧全局 `model_name_mappings` 退役为仅保留历史数据的遗留表（旧全局 CRUD 存储方法、旧 `domain` 映射类型/校验/`NewModelNameResolver` 与旧测试删除；`ModelNameResolver` 只做 trim + lower）、旧 `/model-mappings` 与设置页映射卡片移除，启动 `ReconcileModelNames` 只按基础归一合并大小写/空白变体路由/渠道。FR-POOL-036 收敛为基础归一、FR-POOL-037 作废；新增 FR-POOL-040/041、FR-DK-037、FR-RT-048、FR-UI-038（「分发 › Key 模型映射」`/key-model-mappings` KeyScope 工作台，服务端分页/搜索，无原型营销块）、FR-UI-039（请求详情抽屉双名与命中映射展示，直通/旧记录保持单行，前端列表页/列表类型不改、后端列表 data 仍按契约返回）；同步 MH-SPEC-01 1.3、02 1.11、03 1.7、04 1.10、05 1.7、07 1.25、08 1.84、10 1.41、11 1.75；文档侧实测 `node --test web/tests/key-model-mappings.test.ts` 19/19、`request-dual-name.test.ts` 6/6 与 `check-spec --strict` 通过（详见 MH-SPEC-11 1.75）。 | 需求整理 |
| 1.57 | 2026-12-23 | 下游删除分组不影响盈亏统计及相关功能（FR-BILL-044/045、FR-UI-035）：Sub2API 正常删除仅软删 `groups.deleted_at`，保留 `usage_logs` 与 `group_id`；`/profit/directory` 返回全部分组（含已删除/停用，带 `deleted`），前端已计入卡片/添加分组/组内用户排除继续可选并标「已删除分组」，不自动移出规则、不改变金额/分组名/平台/倍率；新增 `internal/profit/margin_source_test.go` 3 个 SQL/JSON 契约回归和 `web/tests/profit.test.ts` 已删除分组目录回归，`go test ./... -count=1` 与 `npm --prefix web run check` 355/355 通过；同步 MH-SPEC-07 1.27、08 1.89、10 1.44、11 1.81；仅绕过应用的物理 DELETE 不在保证范围。 | 实现同步 |
| 1.58 | 2026-12-23 | 修复 FR-UI-038「Key 模型映射」滚动归属（FR-UX-019）：桌面页面根不纵向滚动，顶部标题条固定；双栏工作区填满剩余高度，左栏 Key 列表独立滚动，右栏模型表体由 `ResizeObserver` 测高后交 antd `scroll.y` 仅滚动 `.ant-table-body`（上下文/标题/图例/分页常驻）；Key 列表与表体 `overscroll-behavior: contain` 防滚动链，<992px 保留页面级滚动并清空 `scroll.y`。补 `web/tests/key-model-mappings.test.ts` 滚动回归（20/20）；`npm --prefix web run check` 356/356、`npm --prefix web run build` 通过；headless Chrome 1440×900/1280×800/1024×768/768×800 实测通过；同步 MH-SPEC-08 1.90、11 1.82、15 1.50、13 1.21。 | 实现同步 |
| 1.59 | 2026-12-23 | 分发 Key 签发/编辑抽屉的调度策略逐项说明（FR-DK-009、FR-UI-014、FR-RT-011）：下拉显示名称与行为说明并常驻当前说明，明确“跟随路由”与策略不绕过准入/倍率/预算/冷却/协议限制；`fair_share` 说明当前与分层轮询同规则、不按 Token/消费均摊；名称对齐规格（顺序优先 / 分层轮询 / 均匀分摊（按请求）/ 成本优先 / 稳定优先 / 智能均衡）。补 `web/tests/key-strategy-guide.test.ts` 双语回归；同步 MH-SPEC-03 1.8、05 1.9、08 1.91、11 1.83。 | 实现同步 |
| 1.60 | 2026-12-23 | Responses SSE 终止兼容与请求日志费用展示收敛：FR-PROTO-020 接受 data-only `response.completed/incomplete`（原生与转换中继），FR-UI-015 请求日志/详情只保留后台账单回填的 `upstreamActualCostUsd`，移除本地预占/结算及尝试费用展示；补 `responses_stream_test.go` 与 `request-metrics.test.ts` 回归；同步 MH-SPEC-05 1.10、06 1.3、08 1.92、11 1.84。 | 实现同步 |
| 1.61 | 2026-12-23 | 新增 [DEC-043](decisions/DEC-043-盈亏分析每日存档与指定业务日查询.md) 与 FR-BILL-048（盈亏分析每日存档与指定业务日查询）：新增 `profit_daily_archives` 表，每个已结束业务日在业务日次日 06:00（业务时区）截档时点后封存一份单日 Margin Lens 快照（首次封存 `ON CONFLICT(day) DO NOTHING` 不覆盖、不随任何日志保留清理；仅 `status=ok` 入档，非 ok 不写空档）；**归档时固化分组/用户排除口径（行级 `scopeState`）与 Key 归属，后续统计口径修改不改写已封存业务日的金额、归类与合计**；**迟到费用回写归属原业务日**（次日 06:00 截档前回写直接入首个存档；截档后 30 天内每小时按本地永久账本刷新存档成本/探测证据，防退化守卫，仅改成本侧不改口径/收入/Key；超窗冻结）。后台 `runProfitArchive` 每小时新→旧巡检最近 30 天（每轮 ≤7 天、停机补档）。`GET /profit/margin` 已封存日只读本地存档（不访问下游 `usage_logs`、不依赖本地请求日志、不按当前口径重算），未封存且在 30 天回看内实时计算，更早未存档日 `not_archived` 且金额全 `null`；响应新增 `archive` 元数据、`revenueRows[].scopeState` 与 `partial` 状态，支持混合窗口（各日各自口径）、起点不再限 30 天（跨度仍 ≤31 天）、GET 保持只读。`/profit` 工具栏新增「指定日期」`input[type=date]`（URL `profitDay`）单日查看，新增存档来源条、`partial` 警告与 `not_archived` 空态，前端按 `scopeState` 固化历史归类并禁用纯存档用户的 What-if，中英 `profit.json` 同步。同步 MH-SPEC-07 1.28、08 1.93、09 1.12、10 1.45、11 1.85；验证见 DEC-043。 | 实现同步 |
| 1.62 | 2026-12-24 | 修复 FR-UI-033 展开核对区「当前档倒挂」与「加权倒挂」状态同色：当前档状态保持绿/橙/红/默认；加权口径改用独立色系（加权倒挂 `magenta`、加权持平 `gold`、加权未倒挂 `cyan`，`WEIGHTED_STATUS_COLORS`）并渲染为标签；台账展开锚点加权倒挂文字改用 `color-mix(--px-danger, --px-brand)`。`web/tests/pricing-layout.test.ts` 增状态色回归；同步 MH-SPEC-08 1.94、11 1.86。 | 修复同步 |
| 1.63 | 2026-12-24 | 修复 FR-UI-016 金额与消费、FR-UI-035 盈亏分析两侧过渡区与其它页面不一致（FR-UX-019）：两页根节点原各自设置 `max-width:1500px/1510px; margin:0 auto`，在应用壳共享留白 `--mh-flush-gutter` 外叠加第二层居中留白，改分辨率时两侧过渡区显著变化并与页脚/其它 flush 数据页错位。现移除两页本地宽度上限与居中外边距，左右留白只由 `.mh-content-flush` 的 `clamp(16px, 2.5vw, 40px)` 承担；`web/tests/cost-bento.test.ts` 与 `web/tests/profit.test.ts` 各增静态回归，`npm --prefix web run check` 364/364、`build` 通过，headless Edge 1280/1440/1600/1920/2560 实测两页根左右留白与 `/requests` 基线、版本页脚同边同宽（32/36/40/40/40px）；同步 MH-SPEC-08 1.95、13 1.22、15 1.51、11 1.87（含 §3.20 验收行）。 | 修复同步 |
| 1.64 | 2026-12-24 | 修复 FR-UI-033 上游报价台账「上游 · 站点 / 账号 / 上游 Key」聚合区下游汇总倒挂与未倒挂颜色相同：行内 `.mh-px-downsummary` 原只有品牌蓝一套样式，现按本行模型计数经 `laneDownstreamTone` 分色为倒挂红 `is-danger` / 未核验橙 `is-warn` / 未倒挂绿 `is-ok`，描边、底色、文字、箭头与 hover 同步换色；展开 `.mh-px-downstrip` 复用同一优先级并补 warn/ok 与汇总文字着色。文案仍明确写倒挂/未核验/未倒挂，计数、筛选、抽屉与口径不变。`web/tests/pricing-ledger.test.ts` 增状态优先级单测、`web/tests/pricing-layout.test.ts` 增源码/CSS 契约，`npm --prefix web run check` 366/366、`build` 通过；headless Edge 装载构建后 CSS 与内置明暗主题令牌实测三种状态计算颜色在亮/暗两态均可区分；同步 MH-SPEC-08 1.96、11 1.88（含 §3.21 验收行）。 | 修复同步 |
| 1.65 | 2026-12-24 | 路由塔台/池谱快照新增流量统计窗口（DEC-044，FR-UI-034、FR-FE-006）：`GET /model-pool-routing/snapshot?window=7d\|30d\|all`（缺省 `7d`）仅按请求 `started_at_ms` UTC 包含式区间过滤 `proxy_requests` 与所属 `proxy_attempts`，站点/账号/Key/目录/探测证据保持当前全量状态；`meta.schema=2` 新增 `window`/`windowStartUtc`（`all` 为 null），`windowLocal` 为窗口内实际首末请求。页头新增「近 7 天 / 近 30 天 / 全部」分段与 URL `window`，不同窗口独立缓存键，`all` 仅手动刷新；7d/30d 继续 30s 轮询与聚焦重取；非法窗口 400 `invalid_filter`。Go 定向 `ModelPoolRouting` 持久层/HTTP 测试通过（新增窗口过滤边界与非法参数用例）；`npm --prefix web run check` 367/367、`build` 通过；同步 MH-SPEC-08 1.97、10 1.46、11 1.89（含 §3.22 验收行）、13 1.23、DEC-044。 | 性能优化 |
| 1.66 | 2026-12-24 | 新增 [DEC-045](decisions/DEC-045-稳定优先改为稳定性加权与保底轮转.md)（FR-RT-011、FR-UI-014）：`stable_first` 从确定性稳定排序改为“稳定性加权 + 保底轮转”——同优先级层合格候选权重 `w=max(50, round(1000×SuccessRate^20))`（冷启动先验 19/20，权重刻度上限 1000、下限 50），每次真实 `Plan` 按 `(routeID, stable_first, native|conversion, priority)` 隔离的进程内信用做平滑加权轮转；信用同分按成功率→样本数→综合分→基线稳定序，任何合格候选保留保底权重 50，预演只读不推进，候选缺席一轮信用清零；硬过滤、优先级分层、原生优先、预算、冷却、并发与失败切换边界不变。同步 MH-SPEC-05 1.11、08 1.98、11 1.90；验证 `go test ./... -count=1`、`npm --prefix web run check` 367/367、`npm --prefix web run build`、`node scripts/check-spec.mjs --strict` 通过。 |
| 1.67 | 2026-12-24 | 新增公告菜单页（FR-UP-044、FR-UI-040）：只读参考 Sub2API 用户可见 `GET /api/v1/announcements` 契约，新增 `GET /api/v1/admin/announcements` 聚合启用中 sub2api 账号的公告（逐来源 `ok|failed` + 稳定错误码，单来源失败不冒充空、不标记已读、不写本地表）；新增「总览 › 公告」`/announcements` 页面：`(siteId,id)` 合并、逐账号已读态、搜索/站点/未读 URL 筛选、每页 6 条、antd Drawer/卡片摘要安全渲染 Markdown/HTML 正文（`marked` + `DOMPurify` 白名单，DEC-046）与五态；新增 `web/src/features/announcements/*`、`announcements` 双语命名空间与 `web/tests/announcements.test.ts` 11/11；Go 公告定向测试、前端 typecheck/i18n/ui/theme/lint、node:test 378/378 与 `vite build` 通过。同步 MH-SPEC-02 1.12、08 1.99、10 1.47、11 1.91、13 1.24、16 1.4、DEC-046。 | 需求整理 |
| 1.68 | 2026-12-24 | 分发 Key 页面新增「并发」列展示当前实际在途并发数（FR-UI-014、FR-DK-024）：新增只读 `GET /api/v1/admin/downstream-keys/inflight`，只读网关进程内 `Capacity.keyInflight` 快照（不查库/不重算目录/不落库，按 keyId 升序仅含正数条目，成功快照缺失为真实 0，无运行时计数源 `items:null` 为未知）；前端独立 3 秒轮询（仅前台，不重取完整列表），空闲显示 0、不可用显示 `—`，表头中文「并发」/英文 In-flight，列宽 84、`scroll.x=1226`；同步 MH-SPEC-03 1.9、08 2.00、10 1.48、11 1.92。验证：Go 定向测试、`go build ./...`、`go vet`、`gofmt` 通过；`npm --prefix web run check` 369/369、`web build`、`node scripts/check-spec.mjs --strict --code internal` 通过。 |
| 1.69 | 2026-12-24 | 新增 DEC-047 倒挂自动禁用保护（FR-DK-038、FR-RT-049、FR-BILL-049、FR-UI-041）：后台每分钟复用倒挂页行级口径（模型任一价类当前档/加权 `inverted`）自动判定，全部启用下游 Key 无需预选规则；命中写策略内 `inversionBlocks` 按（下游 Key、上游 Key、实际路由模型）禁用 30 分钟，剩余不足 5 分钟仍倒挂续禁，不再倒挂/未知到期恢复；手动禁用/解除 30 分钟，解除窗口内不自动重禁；规划硬过滤 `inversion_blocked`（不参与全冷却兜底）、可见性/预览同口径、尝试前重读不出站换候选、已发出不追回；倒挂页保留 pair 并输出 `blockedModels/blocked` 标记「已禁用该上游 Key」；分发 Key 编辑/详情页新增展示与管理区，整份 PUT 不清空服务端记录；新增错误码 `invalid_inversion_block`。验证：Go 定向包测试与 `npm --prefix web run check` 385/385、`web build`、`check-spec` 通过。 |
| 1.70 | 2026-12-24 | 同日修订 DEC-047 倒挂保护为半开恢复语义（FR-DK-038、FR-BILL-049、FR-UI-041；不改 FR-RT-049 请求链路）：禁用 30min 到期无条件恢复放行并转 `observing`（`until` 零、`observeAfter` 为新证据水位），删除提前续禁/5 分钟阈值；仅恢复后新流量产生的已对账报价（`Store.FreshPricingEvidence`，请求开始时间严格晚于水位）仍倒挂才重新禁用 30min，已恢复推进水位继续放行，无新证据/读取失败/未知也继续放行；手动 released 窗口结束按放行起点之后新证据判断；过期 blocked/released 不由存储层丢弃，交巡检转换 observing 并持久化水位。新增 `TestFreshPricingEvidenceOnlyCountsRequestsAfterWatermark`、`TestApplyScanHalfOpenLifecycle`、`TestApplyScanReleasedWindowAndFreshEvidence` 等回归；前端中英文说明与 `web/tests/inversion-guard.test.ts` 同步。同步 MH-SPEC-03 1.11、07 1.30、08 2.02、10 1.50、11 1.94、13 1.26、15 1.54、DEC-047。 |
| 1.71 | 2026-12-24 | 新增 DEC-048 探测调度公平与失败分级（FR-POOL-042~046）：健康复核按 valid_until EDF 优先于同 Key 其他模型/协议恢复，recovery 1/4 配额；真实流量续期同三元组 passed 租约；决策表增 model/protocol/client_protocol/selected/slack_ms；Trigger 仅唤醒 + 定向触发端点；连续第 3 次 403 路径休眠 24h，能力失败 24h→7d，传输退避加 ≤10% 抖动；治理阻塞停探。同步 MH-SPEC-04 1.12、10 1.51、11 1.95。 |
| 1.72 | 2026-12-25 | 合并 origin/main 374aec3（远程 4 提交：分发 Key 实际并发列、倒挂自动禁用保护及半开恢复、探测调度公平与失败分级）后补漏：DEC-048 新增的 `invalid_probe_target`/`probe_target_not_found` 缺中英文 `errors.json`，`i18n:check` 报 4 项缺失；补齐双语文案并扩展 `web/tests/probe-settings.test.ts` 覆盖两码。合并后验证：`go test ./... -count=1`、`go vet ./...`、gofmt/diff 检查、`node scripts/check-spec.mjs --strict --code internal`、`npm --prefix web run check` 385/385 与 `npm --prefix web run build` 全部通过；同步 MH-SPEC-13 1.27、11 1.96。 |
| 1.73 | 2026-12-25 | 新增 FR-UI-042 模型探测 · 流程画布页签：`/runtime/probe/canvas` 与 `/runtime/probe` 共用 `ProcessTabs` 并预留后续视图；真实 ledger + keySources → `CanvasModel`（五节点 / 状态 / 分页实例），ledger 新增 `siteProbeUsage` 主动探测站点用量；`ProcessCanvas` 画布平移缩放、连线/分支/循环、节点属性面板与本地化真实计数；`canvas-model.test.ts` 18 项、`canvas-page.test.ts` 契约测试。同步 MH-SPEC-08 2.03、10 1.52、11 1.97、13 1.28。 |
| 1.74 | 2026-12-25 | 新增 DEC-049（FR-UP-045 / FR-UI-040 / FR-FE-006）：公告页按用户选定方案 03 重做为年表（月份索引、原地展开、来源覆盖）；新增 `announcement_local_reads` 与 `GET /announcements` 可选 `localReadAt`、`POST /announcements/read` 幂等本地标记（不调用上游、不改 readAt）；有效待读本地覆盖上游部分未读，失败不误标，未读筛选读完保留至收起；标题行内安全渲染。同步 MH-SPEC-02 1.13、08 2.04、10 1.53、11 1.98、13 1.29、15 1.55；Go 定向测试、前端 announcements 14/14、真实快照构建页 headless Edge 74 项通过。 |

| 1.75 | 2026-12-25 | FR-UI-042 多流程画布：按真实站点 + 账号拆分为多条泳道流程，站点组头显示 siteProbeUsage 小时预算；顶部站点/账号多选筛选；探测参数影响 Drawer 区分规则与当前数据并展示站点小时用量；模型/画布/测试更新，旧单流 ProcessCanvas 退场。 |
| 1.76 | 2026-12-26 | 新增 FR-POOL-047（后续主动探测队列 `activeEnabled/activeIntervalSeconds/activeConcurrency/activeTimeoutSeconds/activeSiteRatePerMinute/activeSiteRatePerHour/activeValidityHours` 经 `/settings/probe` 可配，worker 每轮 `activePlan`、下一轮生效；全局有效期驱动临期判定与流量续期；ledger 新增 `firstKeyUsage`）与 FR-UI-043（探测策略页双队列表单 + 基于当前 ledger/keySources 与未保存草稿的实时只读推演：两队列指标、站点额度对照、吞吐/清空估算、口径与不追溯说明）；FR-UI-042 重做：站点着色分区 + 账号泳道、单流程五阶段恢复上下交错两排与 S 曲线/回流虚线、站点小时预算取 `activeSiteRatePerHour`（旧快照回退 30/h）、画布浅/深色调色板随 `[data-theme]` 一体切换。同步 MH-SPEC-04 1.13、08 2.06、09 1.13、10 1.54、11 2.00、13 1.31、15 1.56。 |
| 1.77 | 2026-12-26 | 新增 FR-UI-044 模型探测 · 模型全流程页签 `/runtime/probe/models`：模型探测工作区第三个真实页签，按 `(site, account)` 分区、一个路由模型一条五阶段泳道，同账号同模型跨 Key / 协议证据合并、首探排除、仅有近 1 小时执行的模型保留泳道；`CanvasFlow.modelFlows` / `CanvasModelFlow` 纯函数派生，模型各阶段状态计数与账号泳道逐状态对账一致；复用站点 / 账号筛选、30 秒轮询、画布平移缩放 / 缩略图 / 节点属性面板与明暗主题；不新增后端接口、表、配置或错误码。验证：`npm --prefix web run check` 429/429、`build` 成功、`check-spec --strict` 通过、headless Edge 41/41 走查通过。同步 MH-SPEC-08 2.07、11 2.01、13 1.32、15 1.57。 |
| 1.78 | 2026-12-26 | FR-UI-044 按反馈重做为实时共享流水线：取消每模型一条流程图与循环回放，每个上游账号一条五工位线（入口校验 / 选路排队 / 共享闸门 / 执行探测 / 下一轮），模型为停在真实工位的 chip（`pipeline-model.ts` `chipPosition` 按真实状态优先级定位）；模型页签 5 秒轮询，只有新快照改变真实工位时同一 chip 才以 `left/top 0.95s` 过渡滑到新工位，无 `@keyframes` / `animation` / 循环 token / 时钟伪造；`CanvasFlow.executions` 仅用于页脚真实执行汇总与最近一次执行；账号画布保持原样。验证：`npm --prefix web run check` 433/433、`build` 成功、`check-spec --strict` 通过、headless Edge 45/45（含真实状态变更驱动同一 chip 从下一轮到选路排队的过渡实测）。同步 MH-SPEC-08 2.08、11 2.02、13 1.33、15 1.58。 |
| 1.79 | 2026-12-26 | FR-UI-044 按用户选定「深色科技大屏」重做视觉：`.mp` 始终深色 `#060a1c` 指挥中心，五个环形发光球体工位（站点专属 conic-gradient 配色 + 真实 metric）与发光输送带，模型为 172×42px 圆角 999px 状态色发光胶囊排在带内；默认只聚焦证据最大账号，顶部 6 个账号页签切换并保留聚焦，模型页签移除浅色筛选条；输送带边界 `calc(10% - 98px)` 包住首尾胶囊；保留 5 秒轮询与只有真实工位变化才移动同一胶囊的 0.95s 过渡，仍无任何循环动画 / 回放。验证：`npm --prefix web run check` 433/433、`build` 成功、`check-spec --strict` 通过、headless Edge 53/53（深色背景与胶囊在带内实测、账号页签、真实状态变更驱动同一胶囊移动、暗色控制台一致、reduced-motion 无过渡、旧画布不回归）。同步 MH-SPEC-08 2.09、11 2.03、13 1.34、15 1.59。 |
| 1.80 | 2026-12-26 | 修复 FR-UI-044 深色流水线大屏无法上下滚动：`.mp-account` 与 `.mp-line` 改为 `flex: 1 0 auto`，账号面板按内容高度增长不被短视口裁切，由 `.mp`（`overflow-y:auto`）纵向滚动并可到达执行页脚；补静态断言与 1600×560 矮视口滚轮走查（内容高度 > 面板高度、滚轮改变 scrollTop、滚到底可见页脚）。同步 MH-SPEC-08 2.10、11 2.04、15 1.60。 |
| 1.81 | 2026-12-26 | 按方案 A 优化 FR-UI-044 长列模型排版：主线只留在途 / 待处理 / 受阻胶囊，下一轮健康模型收进绿色「健康池」聚合按钮，每工位最多 4 个胶囊、超出折叠为 `+N 更多模型`；点击健康池或 `+N` 打开右侧可搜索两列网格抽屉（`role=dialog`、自动聚焦搜索、Esc/遮罩/按钮关闭）；折叠胶囊仍挂载仅透明，健康模型真实到期时同一 DOM 从池位滑到选路排队并淡入，池计数同步减少；滚动容器明确为 `.mp-scroll`。验证：`npm --prefix web run check` 434/434、`build` 成功、`check-spec --strict` 通过、headless Edge 90/90（健康池与 `+N` 抽屉、搜索、真实出池滑动、矮视口滚动、暗色、reduced-motion、旧画布不回归）。同步 MH-SPEC-08 2.11、11 2.05、13 1.35、15 1.61。 |
| 1.82 | 2026-12-26 | 新增 FR-POOL-048/049 探测类别策略：`imagePolicy`（图像默认 168h、可关闭、流量延迟、恢复上限、覆盖 K）与 `textHot`（文本热门可选）；同步 MH-SPEC-04 1.14、08 2.12、09 1.14、10 1.55、11 2.06、13 1.36、DEC-050。 |
| 1.83 | 2026-12-26 | 页面闭环：台账 `policyTargets` 只读观测（类别、热门/冷、成功数、图像覆盖、策略阻断原因）；新增 `policy_blocked` 画布状态、策略原因双语与推演 `blockedByPolicy`，参数按类别取有效期/延迟；同步 MH-SPEC-04 1.15、08 2.13、10 1.56、11 2.07、13 1.37。 |
| 1.84 | 2026-12-26 | 新增 [DEC-051](decisions/DEC-051-倒挂事件独立归档与当前展示口径.md) 与 FR-BILL-050/051、FR-UI-045：`/pricing/downstream-check` 保留原始窗口统计/金额，追加 `currentStatus/currentInverted/currentInvertedClasses/currentWeightedInvertedClasses/releasedModels` 及 summary/keys 当前计数；已释放/观察中的倒挂默认不显示红色标志、不计当前倒挂 KPI，只认水位后新证据再次写入生效 blocked 后恢复。新增独立永久归档 `inversion_incidents`/`inversion_incident_events`，每次实际生效禁用周期一条事件，写时冻结名称/窗口/口径/完整 pair/本模型逐价类/verdict 快照，释放只追加生命周期流水；自动巡检、手动禁用解除与运行时状态同事务写入，`DeleteKey` 以 `key_deleted` 关闭活跃事件；查询只读归档两表。新增 `/pricing?tab=archive` 倒挂归档页签与详情、中性“已释放·观察中”提示。验证：Go 全量 `go test ./... -count=1`、`go vet ./...`、`check-spec --strict` 通过；前端 `npm --prefix web run check` 444/444、`build` 通过。同步 MH-SPEC-07 1.31、08 2.14、09 1.15、10 1.57、11 2.08、decisions/README。 | 实现同步 |
| 1.85 | 2026-12-27 | 新增 FR-UI-046「上游 Key · 总览与平台筛选（上游 › 上游 Key）」（MH-SPEC-08 2.15）：`/upstream/keys` 为「上游」分组第三入口，只读聚合全部上游 Key，仅复用 `GET /api/v1/admin/key-sources`（不新增端点/字段/表/错误码，不调用上游、不写库、不显示密钥明文/前缀/密文）；紧凑 hero（「N 把 Key」「可用 N」+ 刷新）+ 共享 `UpstreamStatStrip` 四格（Key 总数 / 可用 Key / 已知倍率 / 平台）+ 单面板 toolbar / 七列表格（Key、账号、站点、平台、启用链只读状态、模型数、倍率 `×<formatRate>` + 来源）/ 底部分页（antd `Pagination`，默认每页 10 条、页码本地钳制、筛选/排序回第 1 页）；`q` 300ms 防抖与 `platform`（当前数据平台去重升序 + 全部平台）写 URL 可叠加，清除筛选保留排序；点「倍率」列头循环 默认 → 升序 → 降序 → 默认（antd `sorter: true` + 受控 `sortOrder`、纯函数排序），URL `rateSort=asc\|desc`（默认省略），未知（`null`/非有限）在升序与降序都恒排最后、不按 0，同倍率与默认按 站点 ID → 账号 ID → Key ID 升序，列头 `aria-sort` 与口径悬浮；加载 / 空数据（引导 `/upstream/accounts`）/ 无匹配 / 错误（`ErrorAlert` + 重试）/ 旧数据刷新失败保留并提示五态；明暗两态、窄屏表内横滚、1440×900 约 10 行一屏；新增 `upstreamKeys` 命名空间（zh-CN/en-US）与 `common.nav.upstreamKeys`，进入 FR-UX-019 flush 名单。同步 MH-SPEC-08 2.15、11 2.09（矩阵行 + §3.28 验收行）、13 1.38、15 1.62、02 1.14。验证（2026-12-27，Node 24 文档侧实测）：`node scripts/check-spec.mjs --strict` 通过（472 条需求、矩阵 472/472）；`node --test web/tests/upstream-keys-page.test.ts` 23/23；`tsc -b`、`i18n:check`、`ui:check`、`theme:check`、`lint:web` 全通过，`node --test tests/*.test.ts` 467/467；`vite build` 成功（`UpstreamKeysPage-*.js/.css` 独立 chunk）。浏览器走查：lead 独立 headless Edge（`web/dist` + mock 管理 API，非真实 Go 进程或生产数据；`.tmp/qa/walk.mjs`）113/113 项通过（平台/搜索/倍率三击排序与未知恒最后/URL 深链/分页/五态/中英/明暗/1024 表内横滚/仅 GET `key-sources`、console 0；15 张截图 `.tmp/qa/shots/`）。 | 需求整理 |
| 1.86 | 2026-12-27 | 新增 [DEC-052](decisions/DEC-052-探测预算归账号与自适应调度.md) 与探测 v2 需求 FR-POOL-050~056：预算归启用账号（默认 4/min、60/h），站点保护总闸 `siteCap*=0` 仅观测、显式 >0 才拒 `budget_rate`；先占后发/未发退还、自留与同站点短借、续期优先/错峰/低峰提前、失败重试自适应暂停与唤醒、账号级传输错误隔离、流量延时收窄到单记录并只挡失败重试、`textHot` 仅展示、新 Key 首探预算接入与首批保障；`probe_settings` 增 `accountBudget`/`scheduling`（无新环境变量），新增 `model_pool_transport_failures` 与 origin_reads/probes/conversion_probes 新列、ledger `probeBudget`、原因码 `budget_account`/`budget_reserved`/`retry_paused`。同步 MH-SPEC-04 1.16、08 2.16、09 1.16、10 1.58、11 2.10、13 1.39、15 1.63；登记 GAP-67~72；`node scripts/check-spec.mjs --strict` 通过（479 条需求、矩阵 479/479，`--code internal` 与 `--code web/src` 亦通过）。 | 需求整理 |
| 1.87 | 2026-12-27 | 上游 Key 总览新增「AI 供应商平台」筛选（FR-UI-046、FR-DK-035）：`GET /api/v1/admin/key-sources` 的 token 增可选只读 `providerPlatform`，只从本地上游管理快照中所属 Sub2API 分组的 `platform` 原值派生（openai/deepseek/kimi/gemini/minimax/composite 等，未知省略，不按模型名推断；单次本地批量读、不访问上游、不写库、不新增端点/表/错误码）；页面原「平台」列/筛选明确为「接入平台」（`sites.platform`），新增带可见标签的 AI 供应商平台下拉 `providerPlatform` 与独立列（品牌展示名、未知 `—`、未知 id 原样），`q` 同时匹配原始 id 与展示名，未识别 Key 不命中任何具名平台；`q`/`platform`/`providerPlatform` 与倍率排序交集叠加，清除筛选只清三者、保留排序，筛选变化回第 1 页；同步 MH-SPEC-02 1.15、03 1.12、08 2.17、10 1.59、11 2.11、13 1.40、15 1.64。验证：`go test ./... -count=1`、`go vet ./...`、`npm --prefix web run check`（491/491）、`npm --prefix web run build`、`node scripts/check-spec.mjs --strict`（479/479）通过；headless Edge 走查 85/85。 |
| 1.88 | 2026-12-27 | 关闭 GAP-69/71/72：探测 v2 画布/模型全流程站点有效小时上限与账号预算逐条判定（自动总闸仅观测、未知不补 0），参数影响 Drawer 展示 v2 生效值与账号预算卡，设置页推演逐件重算账号预算/首探预留/互借/低峰提前候选并单列 `retryPaused`；画布新增 `paused` stage，首探新增 `budget-account`/`budget-reserved`/`budget-rate` 原因；`model_pool_transport_failures` 随 48h 历史清理分批删除。同步 MH-SPEC-04 1.17、08 2.18、09 1.17、10 1.60、11 2.12；GAP-67/68/70 仍开放。 | 实现同步 |
| 1.89 | 2026-12-27 | 关闭 GAP-70（DEC-053）：文本热门开启且启用链 active 文本目标中 7d 有成功流量的样本≥20 时，用样本 P90 与配置下限求本轮生效的 24h/7d 阈值及新鲜期，样本不足回退配置；不写配置、不新增表/环境变量，仍仅展示不阻断到期复核。`policyTargets` 追加可选只读 `textHotCalibrated/textHotMin24hSuccess/textHotMin7dSuccess/textHotFreshHours/textHotCalibrationSamples`，台账 inspector 展开显示。同步 MH-SPEC-04 1.18、08 2.19、10 1.61、11 2.13、13 1.42、15 1.66；GAP-67/68 仍开放。 | 实现同步 |
| 1.90 | 2026-12-27 | GAP-68 离线部分：新增只读 `scripts/replay-probe-v2.mjs` 与回归，读取历史 ledger JSON 回放稳定错峰、48h 每小时到期峰值、续期自留/流量恢复后可借变化；用 2026-12-25 真实历史快照 700 条 passed active 跑出报告 `artifacts/probe-v2-replay-2026-12-27.md`。真实上游 429/超时/5xx 与真实请求健康观察仍未执行，GAP-68 保持开放（仅离线部分关闭）。同步 MH-SPEC-04 1.19、11 2.14；GAP-67 仍开放。 | 实现同步 |
| 1.91 | 2026-12-27 | GAP-67 部分：新增 `probeBudget.suggestions[]` 只读额度建议（需求压力 +25%、账号退避/站点门 -20%、显式站点总闸余量约束、不自动调额），台账预算抽屉新增只读建议区/缺字段未知/人工确认说明；仍无自动加额、一键确认应用留痕和每日花费硬顶。同步 MH-SPEC-04 1.20、08 2.20、10 1.62、11 2.15；GAP-67/68 仍开放。 | 实现同步 |
| 1.92 | 2026-12-27 | 修复线上观察发现的 v2 恢复配额残留：旧 `allowRecovery` 1/4 配额只在 `accountBudget.enabled=false` legacy 路径执行并产生 `recovery_budget`；v2 清除旧计数按 FR-POOL-052 全局顺序选 retry。legacy 测试显式关闭账号预算，新增 v2 回归；需重新构建部署验证。同步 MH-SPEC-04 1.21、11 2.17、DEC-052。 | 修复同步 |
| 1.93 | 2026-12-27 | 基于最新 main（0106096，1.92）变基重建并同步 Sub2API 公告 404/405 不支持状态文档与追踪（FR-UP-044、FR-UI-040 `announcements_unsupported`、FR-UP-013~015 边界及无参 GET/本地未读 `unread_only` 口径），保留 main 探测 v2 恢复配额修复（11 2.17 与 §3.34）及 FR-UI-047 缓存命中率三级折线全部内容；公告验收证据小节编为 11 §3.35。同步 MH-SPEC-02 1.16、08 2.22、10 1.63、11 2.18。 | 实现同步 |
| 1.94 | 2026-12-27 | FR-UI-033 补真实浏览器明暗主题台账视觉证据（MH-SPEC-11 §3.21、2.19）：修正 `scripts/pricing-visual-evidence.mjs` 文案精确断言、浅色抽屉强制与校验、失败断言落盘、明暗颜色互异断言与导航期等待重试；在 headless Edge `Edg/159.0.4402.78` 打开 `/pricing?priceTab=upstreams` 重新生成 `light-ledger.png`、`dark-ledger.png`、明暗 strip 特写、`light-drawer.png`（已确认为浅色主题）与 `computed-styles.json` 到 `docs/evidence/pricing-downstream-tone/`。倒挂/未核验/未倒挂文案与 RGB 在明暗两态均与期望一致，32/32 断言通过、`failedAssertions=[]`；完整保留 main 侧探测 v2 恢复配额修复、公告 404/405 追踪与 FR-UI-047 验收内容。 | 证据补充 |
| 1.95 | 2026-12-28 | 新增 [DEC-054 Harbor Brief 运行概览](decisions/DEC-054-HarborBrief运行概览.md)：用户从六套真实数据设计稿中选定方案 01，`/` 运行概览按 HeroUI + 语义主题 + 容器查询落地；新增已确认毛利卡、请求节律、站点只读抽屉、探测证据、账单回写与数据口径弹窗，保留首次使用清单；同步 MH-SPEC-08 2.23、11 2.20。 | 实现同步 |

| 1.96 | 2026-12-28 | Harbor Brief 首屏性能热修：只取当前时间窗并缓存另一窗口，移除 `/key-sources`，路由快照与账单回写延迟到核心请求落定后，关闭聚焦自动重取并设置 30–60 秒缓存与有限重试；同步 MH-SPEC-08 2.24、11 2.21、DEC-054。 | 性能修复 |

| 1.97 | 2026-12-28 | Harbor Brief 数据优先紧凑化：页头只保留业务时区完整快照时间点与今日/近 7 天、数据口径、刷新控件，移除问候、解释性副标题、装饰眉题、操作提示、完成态引导、页脚品牌与废弃双语词条；保留必要指标标签、状态与风险语义。同步 MH-SPEC-08 2.25、11 2.22、DEC-054。 | 界面精简 |
| 1.98 | 2026-12-31 | 新增 [PROP-002](PROP-002-QQ官方机器人.md)（QQ 官方机器人接入与余额通知设计，待评审；能力接入部分后由 DEC-055 落地，余额通知/联系人绑定/抽奖仍待评审）。 | 需求整理 |
| 1.99 | 2026-12-31 | 新增 [DEC-055](decisions/DEC-055-QQ官方机器人能力接入与回调隔离.md) 与 FR-QQ-001~008：官方机器人底座（配置/Vault 凭证、独立回调监听与 Ed25519 验签、access_token 缓存、c2c/group 目标与事件登记、纯文本发送与 sent/failed/unknown 记录、入站事件与 30 天留存、管理 API 与 `/qqbot` 四页签页面）；移除旧 NapCat 规格；离线验证 Go 全量/vet、前端 check 519/519 与构建、规格守卫 488/488 通过，真实 QQ 回调/主动消息与浏览器走查待验收。同步 MH-SPEC-08 2.26、09 1.18、10 1.65、11 2.24。 | 实现同步 |
| 2.00 | 2027-01-01 | 新增 [DEC-056](decisions/DEC-056-通用通知与余额不足提醒.md) 与 FR-NTF-001~006：通用通知（不可变规则版本、接收人 QQ 渠道、问题事实/评估、按人独立投递与尝试），首条余额不足规则读取本地管理快照，在同事务入队，按人成功锚点重复/恢复，未知不重放；新增 `/notifications` 管理 API 与页面。同步 MH-SPEC-08 2.27、09 1.19、10 1.66、11 2.25。 | 实现同步 |
| 2.01 | 2027-01-01 | FR-UI-020 全局设置页信息架构优化：增加运行时摘要、通航目录与紧凑表单层级；QQ 机器人凭证设置并入 `/settings?tab=robot`，`/qqbot` 保留目标/事件/发送记录并跳转凭证设置。同步 MH-SPEC-08 2.29、11 2.27。 | 实现同步 |
| 2.02 | 2027-01-01 | 新增 [DEC-058](decisions/DEC-058-QQ机器人被动AI回复与大模型接入.md) 与 FR-QQ-009~011：QQ 机器人设置新增 LLM 字段（`llmEnabled`/`llmBaseUrl`/`llmKeySource`/`llmDownstreamKeyId`/`hasLLMApiKey`/`llmDefaultModel`/`llmHistoryTurns`；`llmApiKey` 只写、Vault 加密、永不回显；下游 Key 仅内部解密）；`POST /qqbot/llm/models` 拉取 OpenAI 兼容 `/models`；`C2C_MESSAGE_CREATE`/`GROUP_AT_MESSAGE_CREATE` 入站同事务写 `qqbot_ai_replies(pending)` 并立即 ACK，后台 worker 调 `/chat/completions` 以 `msg_id`+`msg_seq=1` 被动回复，保留最近 N 轮（1–20 默认 6）、2000 截断，失败发固定提示且不自动重试/`unknown` 不重放，`sending` 启动恢复 `unknown`，`MODELHARBOR_DISABLE_WORKERS` 不启动 worker；新增 `qqbot_ai_replies`/`qqbot_ai_messages` 与 4 个管理面错误码（另 2 个任务内码不返回 HTTP）。同步 MH-SPEC-01 1.5、08 2.30、09 1.20、10 1.67、11 2.28。验证：全仓 `go test ./... -count=1` 全部包通过、定向 Go 测试 29/29（含入队条件正反向 `TestQQBotAIReplyEligibility`）、`go vet` 6 包 exit 0、前端 check 564/564、`qqbot.test.ts` 17/17、构建 exit 0、`check-spec --strict` 497/497（`--code internal`/`--code web/src` 通过）；真实 QQ 被动回复、真实大模型端点与 `/qqbot` 真实浏览器走查为人工验收项。 | 实现同步 |

| 2.03 | 2027-01-02 | 新增 [DEC-059](decisions/DEC-059-QQ机器人发送统一接入Markdown.md)：QQ 机器人所有发送统一改为官方自定义 Markdown（`msg_type=2`、`markdown.content`）；手动发送、渠道测试、余额不足/恢复通知及重复提醒、被动 AI 回复与固定提示共用，被动回复保留 `msg_id`/`msg_seq`，通知动态标签转义，未知不重放语义不变。同步 MH-SPEC-08 2.31、09 1.21、10 1.68、11 2.29。 | 实现同步 |
| 2.04 | 2027-01-02 | 新增 [DEC-060](decisions/DEC-060-每日消费抽奖与QQ邮箱验证绑定.md) 与 FR-LOTTERY-001~008：按前一完整业务日钱包消费（Sub2API `usage/stats`，`billing_type=0`）精确计算随机奖励并向下截到美分，固定幂等键经管理员接口以 `balance_type=reward`、`source=bot_lottery` 入账奖励余额；邮箱绑定 6 位验证码 5 分钟/60 秒冷却/每小时 5 次/最多错 5 次，SMTP 与 Sub2API Admin Key 只写并用既有 Vault 加密（无新环境变量）；QQ 受控命令异步队列、未知不重放；新增 `/lottery` 四页签管理台。同步 MH-SPEC-08 2.32、09 1.22、10 1.69、11 2.30。 | 实现同步 |
| 2.05 | 2027-01-02 | 新增 [DEC-061](decisions/DEC-061-账单账号日任务与待回写驱动.md)：账号日聚合、待回写驱动、头部窗口和近似页；播种快照与自愈、在途回收和保留期删除；读侧和手动修复支持 `*` 作用域，旧表保留回滚。同步 MH-SPEC-07 1.32、09 1.23、10 1.70、11 2.31。 | 实现同步 |
| 2.06 | 2027-01-02 | DEC-061 补充短重试、待办时间下界、分钟预算和多账号分时、日终安全探测与清理守卫、播种/积压/容量告警、回收和头部耗尽双语提示。同步 MH-SPEC-07 1.33、08 2.34、09 1.24、10 1.71、11 2.32、13 1.44。 | 实现同步 |
| 2.05 | 2027-01-02 | 新增 [DEC-061](decisions/DEC-061-余额通知消息不展示模型并按业务时区展示快照时间.md)：余额告警通知不再展示匹配模型，快照时间由原始 UTC 改为按业务时区渲染（默认 `Asia/Shanghai` → `UTC+08:00`），存储仍为 UTC；`Store.SetBusinessLocation` 注入业务时区，历史通知不回写。同步 MH-SPEC-08 2.33、11 2.31。 | 实现同步 |
| 2.07 | 2027-01-03 | 新增 [DEC-062](decisions/DEC-062-全局设置改为顶部多Tab工作台.md)：全局设置改写为 11 个顶部 Tab / 86 个可见字段（入口与缓存、首探队列、主动探测、账号预算、调度策略、图像与文本、任务与留存、盈亏分析、机器人、每日抽奖、外观与系统）；移除左侧目录与二级导航，五个探测 Tab 共享草稿和保存，推演改为「共享探测详情」Drawer，各保存域独立脏态/保存/还原，页头提供跨 Tab 搜索与旧链接兼容；每日抽奖配置迁入 `/settings?tab=lottery`，`/lottery` 保留三页运营台。同步 MH-SPEC-08 2.35、11 §3.42、13、15、04 与 DEC-062。 | 设计改写 |

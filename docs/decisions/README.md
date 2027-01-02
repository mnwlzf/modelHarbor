# 决策记录（Decision Records）

重写过程中，凡是**偏离参考实现**或**在两个合理方案之间做了取舍**的决定，都记录在这里，
而不是散落在分册正文或聊天记录里。

## 为什么要单独放

- 分册正文只描述"现在生效的规范"。如果正文里同时写着"当初为什么这么选""后来为什么改"，
  AI 会读到互相矛盾的段落，然后挑一段照做。
- 决策记录带**状态**（提议/已采纳/已废弃），自然形成演化历史，不需要改正文就能追溯。
- 每条决策都挂需求编号，验收时能回答"这个行为是谁决定的、依据是什么"。

## 文件命名

```
docs/decisions/DEC-001-<短标题>.md
```

序号三位、单调递增、不复用；标题用中文短语（如 `DEC-001-订阅型不参与自动选路.md`）。

## 模板

```markdown
# DEC-001 标题

- 状态：提议 | 已采纳 | 已废弃（废弃时写替代它的 DEC 编号）
- 日期：YYYY-MM-DD
- 影响需求：FR-xxx-nnn、NFR-xxx-nnn
- 背景：现在遇到了什么问题，为什么必须做决定
- 决策：选了什么，一句话说清
- 与参考实现的差异：它怎么做、我们为什么不照做（没有差异就写"无"）
- 备选方案：还考虑过什么，为什么没选
- 后果：性能 / 成本 / 运维 / 用户体验 / 迁移上的代价
- 验证：怎么证明这个决定是对的（测试、指标、实验、观察周期）
```

## 与分册的关系

1. 决策被采纳 → 把结论写进对应 FR 条目（只写结论，不写争论），并在条目里链到 DEC。
2. 决策被废弃 → DEC 标"已废弃"，正文改回或改为新结论，并在该分册"变更记录"留一行。
3. 决策尚未定 → 分册里该条目保持 `◐ 部分实现` 或 `✗ 未实现`，不要写成已定。

## 当前记录

| 编号 | 标题 | 状态 |
|---|---|---|
| DEC-001 | [协议内核：原生直通 + 成对桥接](DEC-001-协议内核-原生直通与成对桥接.md) | 已采纳 |
| DEC-002 | [数据访问层选型：ent + 迁移工具 + 纯 Go SQLite](DEC-002-数据访问层选型.md) | 已采纳（M0 暂缓，见 DEC-006） |
| DEC-003 | [多前端组件库：Ant Design 与 HeroUI 页面级共存](DEC-003-多前端组件库选型.md) | 已采纳 |
| DEC-004 | [技术栈与部署形态](DEC-004-技术栈与部署形态.md) | 已采纳 |
| DEC-005 | [M0 主链路范围：同协议原生优先，转换/账单/控制台延后](DEC-005-M0主链路范围.md) | 已采纳 |
| DEC-006 | [M0 数据访问层：手写 SQL 与 schema_migrations，ent 迁移后置](DEC-006-M0数据访问层-手写SQL暂代ent.md) | 已采纳（临时偏离 DEC-002） |
| DEC-007 | [M2 Wave A 范围：先交付本地账单闭环与三页基线，转换/代次/完整度延后](DEC-007-M2账单对账与报表基线范围.md) | 已采纳 |
| DEC-008 | [M3 范围：开启成对协议桥与六策略补齐，管理快照/ent/能力矩阵延后](DEC-008-M3跨协议转换与调度策略补齐.md) | 已采纳 |
| DEC-009 | [M4 管理面闭环范围与字段对齐](DEC-009-M4管理面闭环范围与字段对齐.md) | 已采纳 |
| DEC-010 | [内置配色预设改为角色配色](DEC-010-内置配色预设改为角色配色.md) | 已采纳 |
| DEC-011 | [浅色侧栏与概览页态势化重做](DEC-011-浅色侧栏与概览页态势化重做.md) | 已采纳 |
| DEC-012 | [图表序列色邻近化并避开错误色带](DEC-012-图表序列色邻近化并避开错误色带.md) | 已采纳 |
| DEC-013 | [结论卡统一为"数字优先"并让零值安静](DEC-013-结论卡统一与零值安静.md) | 已采纳 |
| DEC-014 | [首探独立队列与按模型流量延迟](DEC-014-首探独立队列与按模型流量延迟.md) | 已采纳 |
| DEC-015 | [主题收敛为明暗两态](DEC-015-主题收敛为明暗两态.md) | 已采纳 |
| DEC-016 | [站点页结论区卡片化与表格可读性重排](DEC-016-站点页结论区卡片化与表格可读性重排.md) | 已采纳 |
| DEC-017 | [结论区卡片化推广到全部数据页](DEC-017-结论区卡片化推广到全部数据页.md) | 已采纳 |
| DEC-018 | [站点金额列分色并新增数据时间列](DEC-018-站点金额列分色并新增数据时间列.md) | 已采纳 |
| DEC-019 | [站点详情收敛为单页并对齐参考实现](DEC-019-站点详情收敛为单页并对齐参考实现.md) | 已采纳 |
| DEC-020 | [分发 Key 双栏实时预览](DEC-020-分发Key双栏实时预览.md) | 已采纳 |
| DEC-021 | [请求日志默认今日](DEC-021-请求日志默认今日.md) | 已采纳 |
| DEC-022 | [盈亏收入源与本地成本](DEC-022-盈亏收入源与本地成本.md) | 已采纳 |
| DEC-023 | [缓存分析沿用账单口径](DEC-023-缓存分析沿用账单口径.md) | 已采纳 |
| DEC-024 | [金额页按消费来源查账](DEC-024-金额页按消费来源查账.md) | 已采纳 |
| DEC-025 | [请求日志安全清理与账单解耦](DEC-025-请求日志安全清理与账单解耦.md) | 已采纳 |
| DEC-026 | [上游 Key 启停仅本地并退出全流程](DEC-026-上游Key启停仅本地并退出全流程.md) | 已采纳 |
| DEC-027 | [上游 Key 账号工作台与淡紫浅色主题](DEC-027-上游Key账号工作台与淡紫浅色主题.md) | 已采纳 |
| DEC-028 | [金额页改为 Bento 驾驶舱与聚合明细](DEC-028-金额页改为Bento驾驶舱与聚合明细.md) | 已采纳 |
| DEC-029 | [上游站点账号拆分与同页视图切换](DEC-029-上游站点账号拆分与同页视图切换.md) | 已采纳 |
| DEC-030 | [账单回填参数对齐 Sub2API 面板限流默认值](DEC-030-账单回填参数对齐Sub2API面板限流默认值.md) | 已采纳 |
| DEC-031 | [分发 Key 创建不弹明文并修复复制回退](DEC-031-分发Key创建不弹明文并修复复制回退.md) | 已采纳 |
| DEC-032 | [回填游标终态、调度公平、任务模型拼写与存量修复](DEC-032-回填游标终态调度公平任务模型拼写与存量修复.md) | 已采纳 |
| DEC-033 | [探测与观测拆分为独立探测子页面](DEC-033-探测与观测拆分为独立探测子页面.md) | 已采纳 |
| DEC-034 | [运行导航精简为模型探测与日志探测](DEC-034-运行导航精简为模型探测与日志探测.md) | 已采纳 |
| DEC-035 | [请求失败诊断原文与上游身份可读化](DEC-035-请求失败诊断原文与上游身份可读化.md) | 已采纳 |
| DEC-036 | [热路径查询治理与探测决策留痕去重](DEC-036-热路径查询治理与探测决策留痕去重.md) | 已采纳 |
| DEC-037 | [站点表格填满视口并按区域内滚动](DEC-037-站点表格填满视口并按区域内滚动.md) | 已采纳（修订 DEC-029 的站点分页与高度口径） |
| DEC-038 | [模型池与路由改版为路由塔台与池谱](DEC-038-模型池与路由改版为路由塔台与池谱.md) | 已采纳 |
| DEC-039 | [盈亏分析改版为 Margin Lens 与确认毛利口径](DEC-039-盈亏分析改版为Margin-Lens与确认毛利口径.md) | 已采纳 |
| DEC-040 | [账单游标自动恢复与手动修复](DEC-040-账单游标自动恢复与手动修复.md) | 已采纳 |
| DEC-041 | [请求日志自动保留与探测成本事实解耦](DEC-041-请求日志自动保留与探测成本事实解耦.md) | 已采纳 |
| DEC-042 | [模型映射改为 Key 级并退役全局映射](DEC-042-模型映射改为Key级并退役全局映射.md) | 已采纳 |
| DEC-043 | [盈亏分析每日存档与指定业务日查询](DEC-043-盈亏分析每日存档与指定业务日查询.md) | 已采纳 |
| DEC-044 | [路由塔台快照新增流量统计窗口](DEC-044-路由塔台快照新增流量统计窗口.md) | 已采纳 |
| DEC-045 | [稳定优先改为稳定性加权与保底轮转](DEC-045-稳定优先改为稳定性加权与保底轮转.md) | 已采纳 |
| DEC-046 | [公告正文安全渲染引入 Marked 与 DOMPurify](DEC-046-公告正文安全渲染引入Marked与DOMPurify.md) | 已采纳 |
| DEC-047 | [倒挂自动禁用保护](DEC-047-倒挂自动禁用保护.md) | 已采纳 |
| DEC-048 | [探测调度公平与失败分级](DEC-048-探测调度公平与失败分级.md) | 已采纳 |
| DEC-049 | [公告年表与本地已读标记](DEC-049-公告年表与本地已读标记.md) | 已采纳 |
| DEC-050 | [探测类别策略解耦](DEC-050-探测类别策略解耦.md) | 已采纳 |
| DEC-051 | [倒挂事件独立归档与当前展示口径](DEC-051-倒挂事件独立归档与当前展示口径.md) | 已采纳 |
| DEC-052 | [探测预算归账号与自适应调度](DEC-052-探测预算归账号与自适应调度.md) | 已采纳 |
| DEC-053 | [文本热门阈值滚动校准](DEC-053-文本热门阈值滚动校准.md) | 已采纳 |
| DEC-054 | [Harbor Brief 运行概览](DEC-054-HarborBrief运行概览.md) | 已采纳 |
| DEC-055 | [QQ 官方机器人能力接入与回调隔离](DEC-055-QQ官方机器人能力接入与回调隔离.md) | 已采纳 |
| DEC-056 | [通用通知与余额不足提醒](DEC-056-通用通知与余额不足提醒.md) | 已采纳 |
| DEC-057 | [缓存页改为缓存总览与层级折线标签](DEC-057-缓存页改为缓存总览与层级折线标签.md) | 已采纳 |
| DEC-058 | [QQ 机器人被动 AI 回复与大模型接入](DEC-058-QQ机器人被动AI回复与大模型接入.md) | 已采纳 |
| DEC-059 | [QQ 机器人发送统一接入 Markdown](DEC-059-QQ机器人发送统一接入Markdown.md) | 已采纳 |
| DEC-060 | [每日消费抽奖与 QQ 邮箱验证绑定](DEC-060-每日消费抽奖与QQ邮箱验证绑定.md) | 已采纳 |
| DEC-061 | [账单账号日任务与待回写驱动](DEC-061-账单账号日任务与待回写驱动.md) | 已采纳 |
| DEC-062 | [全局设置改为顶部多 Tab 多域工作台](DEC-062-全局设置改为顶部多Tab工作台.md) | 已采纳 |

DEC-050（2026-12-26，已采纳）记录按模型类别的探测策略解耦：图像类默认 168h 有效期（主动/首探/流量续期）、独立开关、流量延迟、恢复上限 3、传输退避 1h→6h→24h、每站点×模型覆盖 K=1（24h 真实成功流量命中豁免）；文本类保持旧调度。可选文本热门默认关闭，按 24h/7d 去重成功流量与新鲜期做滞回判定，仅跳过热门 passed 目标到期复验（FR-POOL-048/049）。

此前 DEC-047（2026-12-24，含同日用户澄清修订）：倒挂自动禁用保护采用半开断路器——后台每分钟复用倒挂页行级口径，命中即按（下游 Key、上游 Key、实际路由模型）写入 `inversionBlocks` 禁用 30 分钟；禁用期内不提前续禁，到期无条件恢复放行并进入 observing；之后只认恢复后新流量产生的已对账报价（请求开始时间严格晚于恢复/放行水位），新证据仍倒挂才重新禁用 30 分钟，已恢复/暂无新证据/未知继续放行。手动禁用/解除各 30 分钟，解除窗口内不自动重禁，窗口结束也按放行期间新证据判断；`inversion_blocked` 硬过滤不参与全冷却兜底，规划后尝试前重读不出站，已发出不追回；倒挂页保留 pair 并标 `blockedModels/blocked`；编辑/详情页展示与管理，整份 PUT 不清空服务端记录（FR-DK-038、FR-RT-049、FR-BILL-049、FR-UI-041）。

此前 DEC-046（2026-12-24）：公告页正文按上游 Markdown/HTML 经 `marked` + `DOMPurify` 白名单安全渲染（FR-UI-040、FR-UI-010、FR-FE-006）；图片/脚本/iframe/style/form 等禁止，外链新标签页加固。此前 DEC-045（2026-12-24）：`stable_first` 从确定性稳定排序改为“稳定性加权 + 保底轮转”——同优先级层合格候选权重 `w=max(50, round(1000×SuccessRate^20))`（冷启动先验 19/20，权重刻度上限 1000、下限 50），每次真实 `Plan` 按 `(routeID, stable_first, native|conversion, priority)` 隔离的进程内信用做平滑加权轮转，信用同分按成功率、样本数、综合分、基线稳定序；任何合格候选保留保底权重 50，预演只读不推进，候选缺席一轮信用清零。硬过滤、优先级分层、原生优先、预算、冷却、并发与失败切换边界不变（FR-RT-011、FR-UI-014）。此前 DEC-044 记录路由塔台快照新增流量统计窗口（`GET /api/v1/admin/model-pool-routing/snapshot?window=7d|30d|all`，缺省 `7d`，仅按请求 `started_at_ms` 的 UTC 包含式区间过滤 `proxy_requests` 与所属 `proxy_attempts`；前端 `/routing` 分段与独立缓存，`all` 仅手动刷新；FR-UI-034、FR-FE-006）；DEC-043 记录盈亏分析每日存档与指定业务日查询；DEC-042 记录模型映射改为按分发 Key 归属的显式单跳规则（FR-POOL-036/040/041、FR-DK-037、FR-RT-048、FR-UI-038/039、FR-UI-020、FR-BILL-013）；DEC-041 记录请求日志自动保留与探测成本事实解耦（FR-UI-037、FR-BILL-047）；DEC-040 记录账单游标自动恢复与手动修复（FR-BILL-005/037/038/046、FR-UI-029/031/036）；DEC-039 记录盈亏分析 Margin Lens V3（FR-BILL-044/045、FR-UI-035）；DEC-038 记录 `/routing` 路由塔台 + 池谱（FR-UI-034）；DEC-037 记录站点表格填满视口并区域内滚动（修订 DEC-029）。

DEC-043（2026-12-23，含同日用户澄清修订）记录：盈亏分析新增每日存档表 `profit_daily_archives`（每业务日一份单日 Margin Lens 快照，永久保留、不随日志保留清理），后台每小时在业务日次日 06:00（业务时区）截档时点封存最近 30 天内未档且实时状态为 `ok` 的业务日（每轮 ≤7 天、服务停机补档）；**归档时固化分组/用户排除口径（行级 `scopeState`）与 Key 归属，后续统计口径修改不改写已封存业务日的金额、归类与合计**；**迟到费用回写归属原业务日**（次日 06:00 截档前直接入首个存档，截档后 30 天内每小时按本地永久账本刷新存档成本/探测证据，防退化守卫、只改成本侧不改口径/收入/Key，超窗冻结）；`GET /profit/margin` 对已封存业务日只读本地存档、未封存且在 30 天回看内实时计算、更早未存档日返回 `not_archived`（金额全 `null`、不伪造 0），响应新增 `archive` 元数据、`revenueRows[].scopeState` 与 `partial` 状态，支持指定业务日单日查看（`profitDay`）与混合窗口（各日各自口径；FR-BILL-044/048、FR-UI-035、NFR-REL-009）。此前 DEC-042 记录模型映射改为按分发 Key 归属的显式单跳规则（FR-POOL-036/040/041、FR-DK-037、FR-RT-048、FR-UI-038/039、FR-UI-020、FR-BILL-013）；DEC-041 记录请求日志自动保留与探测成本事实解耦（FR-UI-037、FR-BILL-047）；DEC-040 记录账单游标自动恢复与手动修复（FR-BILL-005/037/038/046、FR-UI-029/031/036）；DEC-039 记录盈亏分析 Margin Lens V3（FR-BILL-044/045、FR-UI-035）；DEC-038 记录 `/routing` 路由塔台 + 池谱（FR-UI-034）；DEC-037 记录站点表格填满视口并区域内滚动（修订 DEC-029）。

DEC-041（2026-12-23）记录请求日志（`proxy_requests`/`proxy_attempts`）默认 30 天自动保留、设置页 1–3650 可调；后台按既有安全清理条件每小时分批删除，财务表零删除、预算/最近使用同事务迁移。探测成本事实从可清理的 `model_pool_probe_events` 解耦到永久表 `model_pool_probe_cost_facts`，事件 168h 清理不再影响盈亏/消费报表的探测成本。此前 DEC-040 记录账单游标自动恢复与手动修复。

DEC-048（2026-12-24，已采纳）记录探测调度公平与失败分级（FR-POOL-042~046）：健康复核 P0（EDF）优先于同 Key 其他模型/协议的失败恢复，存在健康通过行时 recovery 每 4 个可恢复轮次最多 1 次；真实成功流量只续期同 `(Key, 上游模型, 上游协议)` 的 `passed` 24h 租约；决策表增 `model/protocol/client_protocol/selected/slack_ms`；`Trigger` 仅唤醒 + 定向复测端点；连续第 3 次 403 路径级拒绝 24h，明确能力失败 24h→7d，传输退避 ≤10% 抖动；余额/快照等治理阻塞停探。

DEC-049（2026-12-25，已采纳）记录公告页采用方案 03「公告年表」并新增本地已读标记（FR-UP-045、FR-UI-040、FR-FE-006）：新增 `announcement_local_reads(site_id,announcement_id,local_read_at)` 只记录管理员在本项目首次展开时间；`GET /api/v1/admin/announcements` 附加可选 `localReadAt`，`POST /api/v1/admin/announcements/read {siteId,id}` 幂等写本地，不调用上游、不改变账号 `readAt`；有效待读=本地未读且上游非全读，展开成功才标已读，失败不误标，未读筛选刚读完保留至收起；标题行内 Markdown 窄白名单。此前 DEC-048 记录探测调度公平与失败分级。

DEC-051（2026-12-26，已采纳）记录倒挂事件独立归档与当前展示口径（FR-BILL-050、FR-BILL-051、FR-UI-045）：`/pricing/downstream-check` 保留原始窗口统计/金额，追加 `currentStatus/currentInverted/currentInvertedClasses/currentWeightedInvertedClasses/releasedModels` 及 summary/keys 当前计数；已释放/观察中的倒挂默认不再显示红色标志、不计当前倒挂 KPI，只认水位后新证据再次写入生效 `blocked` 后恢复。新增独立、追加式、永久保留的 `inversion_incidents`/`inversion_incident_events`：每次实际生效禁用周期一条事件，写入时冻结当时名称/窗口/口径/完整 pair/本模型逐价类/verdict 快照，释放只追加生命周期流水；自动巡检/手动禁用解除与运行时状态同事务写入；查询仅读归档两表，不随 Key 删除改名、改价、账单或日志清理变化；已释放记录/既有 `observing` 不补造历史。新增 `/pricing?tab=archive` 倒挂归档页签与详情，运行时半开保护语义不变。

DEC-052（2026-12-27，已采纳）记录探测预算归账号与自适应调度（FR-POOL-050~056 新增，FR-POOL-010/015/017/039/042/045/048/049 修订，FR-UI-030/043、NFR-OPS-001/REL-005/PERF-006）：探测预算归启用账号（默认每账号 `4/min、60/h`），站点只保留上游保护总闸（`siteCap*=0` 时等于启用账号基础额度之和、仅观测，不做站点前置拒绝；显式 `>0` 超限才 `budget_rate`）；`ReserveProbeBudget` 进程内互斥先占后发、未发 `refunded`（`reserved→sent→refunded`），`manual` 不因额度被拒但仍记账占额；每账号 `dueReserved`/`firstReserved` 自留永不借出，余量仅同站点短借给 `renewal`/`first`，`retry`/`conversion` 不借；候选顺序 `manual > due renewal > early renewal > retry > conversion`（保护优先级 = 近期真实使用或路由依赖 > 运营重点清单 > 普通，同级 EDF），错峰 `W=max(0,validity/3−R)`、稳定 offset 分桶+负载均衡并铺开旧记录，低峰提前只作候选、逐件占额；主动探测（原生+转换）失败重试自适应并在最长等待后暂停（`auto_retry_paused`；路径级 403 第 3→24h/第 4→7d/第 5 暂停；转换链能力失败同阶梯且 `valid_until=next_at`；首探仍按 `firstRetryDelayMinutes`、不置 `auto_retry_paused`），人工/真实成功唤醒；传输失败只退该账号≥1 分钟、同站点 1 分钟内 ≥2 个不同账号失败才设 1 分钟站点门；流量延时收窄为 `(Key,模型,协议)` 且只挡失败重试，`textHot` 仅展示不再跳过到期复核；新 Key 首探并入同一预算并保障首批接入。新增 `accountBudget`/`scheduling`（无新环境变量）、`model_pool_transport_failures` 与 origin_reads/probes/conversion_probes 新列、ledger `probeBudget`、原因码 `budget_account`/`budget_reserved`/`retry_paused`。总名额第一版仅人工调整（GAP-67），登记 GAP-68~72；同步 MH-SPEC-04 1.16、08 2.16、09 1.16、10 1.58、11 2.10、13 1.39、15 1.63。


DEC-053（2026-12-27，已采纳）记录文本热门阈值滚动校准（FR-POOL-049、FR-UI-030；GAP-70 关闭）：开启 `textHot` 且当前启用链的 active 文本目标中最近 7 天有真实成功流量的样本达到 20 个时，以配置 `min24hSuccess/min7dSuccess/freshHours` 为下限和样本不足回退；24h/7d 阈值取样本最近秩 P90 与下限的较大值，新鲜期取达标样本最近成功小时数的 P90（1–168h，向上取整）与配置下限较大值；样本少于 20 或没有达标样本时回退配置。滞回退出用 `max(1, eff24/2)`；仅内存每轮重算，不写配置、不新增表/环境变量，仍只展示不跳过复核。`policyTargets` 追加可选只读生效阈值/是否校准/样本数字段，台账 inspector 显示。

DEC-054（2026-12-28，已采纳）记录用户从六套设计稿中选择方案 01「Harbor Brief」后对 `/` 运行概览的重做（FR-UI-011、FR-UX-015、FR-UX-019、FR-PAL-001、FR-FE-013）：保留现有应用壳、HeroUI 注册、业务时区、六步首次使用清单与既有只读 API；页面按四张结论卡 → 请求节律与站点 → 探测证据 / 账单回写 / 任务与运行时组织。新增消费 `/profit/margin` 展示非最终利润的已确认毛利，消费路由快照展示供给与探针；金额仍为十进制字符串、比例向下截断、未知显示 —。浏览器不直连主机，设计稿中的主机 CPU/内存/磁盘卡在真实页面改为真实任务遥测与运行时状态，不伪造指标。新增 `overview-model.ts` 与概览单测。同日首屏性能热修：只请求当前时间窗并缓存另一窗口，移除 `/key-sources`，路由快照与账单回写延迟到核心请求落定后，关闭聚焦自动重取并设置 30–60 秒缓存与有限重试，避免真实数据下管理面聚合并发过重。随后按用户反馈改为数据优先紧凑文案：页头只保留完整快照时间点及功能控件，移除问候、解释副标题、装饰眉题、操作提示、完成态引导与页脚品牌；必要口径、风险语义和数据标签保留。

DEC-055（2026-12-31，已采纳）记录 QQ 官方机器人能力接入与回调隔离（FR-QQ-001~008 新增，NFR-OPS-001/005；替换旧 NapCat 发信规格）：用 QQ 开放平台官方机器人（AppID/AppSecret + HTTPS Webhook + Ed25519 验签）的通用能力底座，**一个产品/一个管理台/一个数据库/一个二进制，但回调独立监听**；首期只做配置/Vault 凭证（AppSecret 只写、永不回显、不写日志）、`POST /qqbot/callback`（独立 `MODELHARBOR_QQBOT_ADDRESS`，op 13 地址验证不要求签名、op 0 验签后 ACK `{"op":12,"d":0}`，1 MiB、按 `event_id` 去重、未配置/停用 503、验签失败 401）、`/app/getAppAccessToken` 内存缓存（约 7200 秒、剩余 60 秒刷新、401 失效重试一次，不落库/不返回/不写日志）、`qqbot_targets`（c2c/group，`UNIQUE(type,openid)`，人工 + 五类事件自动登记，不自动停用、无全量发现）、`POST /qqbot/send`（纯文本 `msg_type=0`，200 + `qqbot_deliveries`；4xx=failed，5xx/超时/网络/2xx 无消息 id=unknown 且不重放；发送前取 token 失败记 failed）、`qqbot_events` 全量已验签事件（列表无 payload/详情有 payload）与 30 天留存（`MODELHARBOR_QQBOT_RETENTION_DAYS` 1–3650，每小时清理 + 启动先清理，`MODELHARBOR_DISABLE_WORKERS` 不启动；凭证/目标不清理）、管理 API 与 12 个错误码、`/qqbot` 四页签管理台；**不做**余额告警规则、联系人绑定、抽奖/发奖、群管理动作、AI 对话；旧 `/qqbot`、`/qqbot/discover` 与 `MODELHARBOR_NAPCAT_URL/TOKEN` 移除且不保留兼容层。PROP-002 改为部分采纳（能力接入落地，其余待评审）；真实 QQ 回调/主动消息为人工验收项。离线验证已回填：Go 全量测试与 vet、前端 check 519/519 与构建、规格守卫 488/488 通过；`/qqbot` 真实浏览器走查与真实 QQ 链路待验收。同步 MH-SPEC-08 2.26、09 1.18、10 1.65、11 2.24、README 1.99。

DEC-058（2027-01-01，已采纳）记录 QQ 机器人被动 AI 回复与大模型接入（FR-QQ-009/010/011 新增；FR-QQ-001/002/004/005/006/007/008 修订；NFR-OPS-001/005）：把 DEC-055/PROP-002 后置的「QQ 内 AI 对话」收窄为**被动文本回复**，不做 NapCat 兼容、命令、工具调用、流式输出或群管理动作，也不新增环境变量/依赖。设置增加 `llmEnabled`、`llmBaseUrl`、`llmKeySource`（`downstream`/`custom`）、`llmDownstreamKeyId`、`hasLLMApiKey`、`llmDefaultModel`、`llmHistoryTurns`（1–20 默认 6）；`llmApiKey` 只写、Vault 加密、永不回显（空串清除、省略保留），下游 Key 只存 ID、模型调用时内部解密。`POST /qqbot/llm/models` 按草稿或已保存设置现拉 OpenAI 兼容 `/models`（去重排序、不落库、不返回 Key）；上游 401/403 → 400 `qqbot_llm_credentials_invalid`，其它失败 → 502 `qqbot_llm_upstream_unavailable`。`C2C_MESSAGE_CREATE` 与 `GROUP_AT_MESSAGE_CREATE` 事件首次落库时，在同一事务内写 `qqbot_ai_replies(pending)`（事件/目标/任务同事务、重复不入队），回调不调用模型、立即 ACK；worker 随 `StartWorkers` 启动、`MODELHARBOR_DISABLE_WORKERS` 时不启动，启动先把遗留 `sending` 记为 `unknown`，按 ID 顺序领取 `pending`，调 `/chat/completions`（固定系统提示 + 最近 N 轮历史 + 当前消息；历史约 24000 字符上限），正常回复按 rune 截断到 2000 并用 `msg_id`+`msg_seq=1`、`kind=ai_reply` 发送，**仅成功送达才写 `qqbot_ai_messages` 并按目标裁剪到 N 轮**；模型侧失败发固定提示「AI 暂时不可用，请稍后再试。」（`ai_fallback`，不写历史）；`llmEnabled` 已关闭或目标删除/停用时不发消息直接 `failed`；QQ 发送失败/未知不补发固定提示；不自动重试、`unknown` 不重放、无管理端点读取/重试任务。新增 `qqbot_ai_replies`、`qqbot_ai_messages`，`qqbot_settings` 7 个 LLM 列由 `ensureColumns` 幂等补齐；删除目标同事务清 AI 历史，终态任务随 `MODELHARBOR_QQBOT_RETENTION_DAYS` 清理。安全边界：下游 Key 仅作 Bearer 凭据——Base URL 指向本平台网关才走网关计费/限流，指向外部则不经过本平台账本且等同把 Key 交给外部；模型/Key/历史不写运行日志。真实 QQ 被动回复窗口/频控与真实大模型端点为人工验收项。离线验证已回填：全仓 `go test ./... -count=1` 全部包通过、定向 Go 测试 29/29、`go vet` 6 包 exit 0、前端 check 564/564（`qqbot.test.ts` 17/17）、构建 exit 0、`check-spec --strict` 497/497 通过；同步 MH-SPEC-01 1.5、08 2.30、09 1.20、10 1.67、11 2.28、docs/README 2.02。
下一条从 ent 迁移、11 维能力矩阵、倍率漂移门等待决事项中产生。



DEC-059（2027-01-02，已采纳）记录 QQ 机器人所有发送统一接入 Markdown（FR-QQ-005/008/011、FR-NTF-003/004；DEC-058 使用被动回复参数作为补充而非替代）：客户端 SendMarkdown / SendMarkdownWithOptions 统一使用官方自定义 Markdown msg_type=2、markdown.content（不使用模板 id），手动发送、通知渠道测试、余额不足/恢复与重复提醒、被动 AI 正常回复及固定提示共用。被动回复额外携带 msg_id、msg_seq=1；手动输入与 AI 文本为原始 Markdown，通知使用结构化标题/列表并转义动态名称。发送结果分类与未知不重放不变，失败不回退纯文本重发。

[DEC-061](DEC-061-账单账号日任务与待回写驱动.md)（2027-01-02，已采纳）：按账号 × 业务日聚合全部模型，常规调度仅处理待回写和未回写探测，保留旧模型级路径供重启回滚。头部窗口、按最早待办时间收窄的深扫和低频安全探测共享分钟与小时预算。深扫先严格短重试，数量偏差仍在且行级全通过才接受近似页。补充播种游标自愈、日终宽限、在途回收、保留期保护、跨账号分时和容量告警；读侧使用 `*`，管理台将回收和头部耗尽显示为双语提示。生产验证边界见 [MH-SPEC-11](../11-验收准则与追踪矩阵.md)。

DEC-060（2027-01-02，已采纳）记录每日消费抽奖与 QQ 邮箱验证绑定（FR-LOTTERY-001~008 新增；NFR-OPS-005 修订；PROP-002 的抽奖设计以本决策落地）：新增本地 `lottery_settings`/`lottery_email_bindings`/`lottery_email_verifications`/`lottery_verification_sends`/`lottery_draws`/`qqbot_command_jobs` 与 `/api/v1/admin/lottery/*` 管理 API、`/lottery` 四页签管理台和受控 QQ 命令 worker。Sub2API Base URL 与只写 Admin Key（Vault 密文）可配置；用量改为 `GET /admin/usage/stats`（`billing_type=0`、业务时区前一日、响应仅 `total_actual_cost`），用户按邮箱精确搜索，奖励经 `POST /admin/users/:id/balance` 以 `operation=add`、`balance_type=reward`、`source=bot_lottery`、固定幂等键 `qq-lottery-YYYY-MM-DD-<QQ>`（JSON `balance` 数字）发放；奖励精确十进制计算并向下截到 `$0.01`、每日预算不足不消耗当天机会；仅 401/403 记明确失败且同键重试不额外占预算，其余模糊失败/409 记 `unknown` 不自动重放。绑定使用 6 位随机验证码（随机盐摘要、5 分钟有效、60 秒冷却、每小时 QQ/邮箱各 5 次、最多错 5 次、新码覆盖旧码），先确认 Sub2API 注册用户再经配置的 SMTP（465 隐式 TLS 或 587 STARTTLS）发送；同一 QQ/邮箱一对一、无自助解绑、不采用参考实现的 `<QQ号>@qq.com` 隐性可信绑定。回调同事务入队命令且不为命令创建 AI 回复任务，worker 复用 `MODELHARBOR_DISABLE_WORKERS`，回复走官方 Markdown 被动消息 `msg_id`/`msg_seq=1`、`kind=lottery_reply`，`sending→unknown` 恢复且未知不重放；所有新增表不随 QQ 事件留存清理。不走直连 Sub2API 数据库、不新增环境变量/依赖，真实 SMTP、目标 Sub2API 版本与真实 QQ 联调为人工验收项。验证：新增后端与前端定向测试通过（详见 MH-SPEC-11 §3.40）；同步 MH-SPEC-08 2.32、09 1.22、10 1.69、11 2.30、README 2.04。

DEC-061（2027-01-02，已采纳）记录余额告警通知消息口径修订（FR-NTF-002/006 修订；NFR-COMPAT-001）：用户反馈消息不需要展示模型、快照时间应为 UTC+8 而当前为 UTC+0。根因是余额虽是账号级事实，旧模板仍固定输出规则匹配模型；且 `snapshot.syncedAt` 以 UTC RFC3339 存储后被原样拼进消息，未按 `MODELHARBOR_BUSINESS_ZONE` 转换。决策：低余额/恢复/重复提醒去掉模型行（模型仅保留为规则范围与管理面事件/问题数据）；消息快照时间按业务时区渲染为 `YYYY/MM/DD HH:mm:ss (UTC±HH:MM)`（默认 `Asia/Shanghai` 即 `UTC+08:00`），存储/事实/API 仍为 UTC；持久层 `Store.SetBusinessLocation` 由 `app.Build` 注入启动配置的业务时区；历史已生成通知不回写、不重发。验证：持久层 `TestNotification*` 与 E2E `TestBalanceNotificationEndToEnd` 通过（详见 MH-SPEC-11 §3.36）；同步 MH-SPEC-08 2.33、11 2.31、README 2.05。

DEC-062（2027-01-03，已采纳）记录全局设置改为顶部 11 Tab 多域工作台（FR-UI-020/043/037/027、FR-QQ-001/009~011、FR-LOTTERY-008）：入口与缓存 2、首探队列 12、主动探测 8、账号预算 8、调度策略 7、图像与文本 10、任务与留存 1（+6 只读）、盈亏分析 7、机器人 10、每日抽奖 19、外观与系统 2，共 86 个可见字段；移除左侧目录与二级导航，五个探测 Tab 共享 45 项草稿与一次 `PUT /settings/probe`，实时推演移到「共享探测详情」Drawer；网关/探测/留存/盈亏/机器人/抽奖独立脏态、还原与保存；页头只留标题、7 个运行状态摘要与「搜索设置」（Ctrl/⌘+K，空查询列 11 Tab、输入跨 Tab 搜索字段并定位高亮）；旧 `?tab=general|probe|profit|robot`、`?anchor=settings-*`、`#first/#budget/#robot/#lottery` 兼容。每日抽奖配置从 `/lottery` 迁入 `/settings?tab=lottery`（仍用独立 `GET/PUT /lottery/settings`），`/lottery` 保留抽奖记录/邮箱绑定/命令队列三页签并跳转；不新增后端 API/表/配置/错误码。验证：`npm --prefix web run check` 584/584、`npm --prefix web run build`、`node scripts/check-spec.mjs --strict` 通过；`scripts/settings-top-tabs-evidence.mjs` 真实隔离服务 + headless Edge 44/44 通过，证据见 `docs/evidence/settings-top-tabs/`；全量 `web-smoke` 在既有 `/cache` 用例处中断（非设置页路径）。同步 MH-SPEC-08 2.35、11 §3.42 与 2.33、13 1.45、15 1.68、04 1.22、docs/README 2.07。

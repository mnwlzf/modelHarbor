# 请求日志自动保留与清理方案（提案）

- 状态：初版提案，**已按 DEC-041 落地**（2026-12-23）。实现细节与最终口径以 `docs/07/08/09/10/11` 为准；本文件保留为设计依据与历史提案。实施时已按 §3.2.1 要求把探测成本事实解耦（`model_pool_probe_cost_facts`）。见 [财务数据依赖探测](audit-log-deletion-financial-impact.md)。
- 日期：2026-12-23
- 依据：对生产 `modelharbor` SQLite 库的只读实测（2026-12-23 13:24–13:48 北京时间）
- 关联：NFR-REL-009、FR-UI-028、DEC-025；本方案落地时新增 DEC-041

## 1. 目标

1. 详细请求日志（`proxy_requests`、`proxy_attempts`）默认只保留 **30 天**，超期自动清理，天数可由管理员调整。
2. 清理只删“日志”；**财务事实、对账证据、额度占用一律不删**。日志清理前后，所有金额、报表、Key 归属与额度结果必须一致。
3. 清理必须安全、可预期、有界：不赌“没有在途请求”，不丢未入账的上游调用，不让一次清理长时间占住 SQLite 唯一写连接。
4. 把“新增日志继续增长”的源头关掉，同时不泄露/不静默遗留无法清理的异常请求。

## 2. 实测基线（提案输入）

| 表 | 当前行数 | 表+索引 | 近 24h 增速 | 当前清理 |
|---|---:|---:|---:|---|
| `proxy_requests` | 4,996 | 28.36 MiB | 12.79 MiB/天 | 仅人工安全清理 |
| `proxy_attempts` | 4,990 | 3.16 MiB | 1.42 MiB/天 | 随请求人工清理 |
| `billing_reads` | 58,893 | 12.35 MiB | 7.31 MiB/天 | 48 小时自动 |
| `billing_read_telemetry` | 58,855 | 11.32 MiB | 6.68 MiB/天 | 7 天自动 |
| `model_pool_probe_events` | 13,588 | 5.75 MiB | 2.66 MiB/天 | 7 天自动（可配） |
| `billing_pending` | 4,983 | 5.32 MiB | 2.41 MiB/天 | 无（财务，保留） |
| `model_pool_probe_decisions` | 285,946 | 29.90 MiB | 1.56 MiB/天 | 7 天自动（可配） |
| `model_pool_origin_reads` | 11,917 | 1.49 MiB | 0.77 MiB/天 | 48 小时自动 |
| `billing_matches` | 4,932 | 0.61 MiB | 0.34 MiB/天 | 无（财务，保留） |
| `token_log_rates` | 4,932 | 0.71 MiB | 0.32 MiB/天 | 无（财务，保留） |

- 全库约 104.7 MiB。`page_count` 连续采样（05:37:10 → 05:41:43 UTC，26,783 → 26,810 页）约 **35–37 MiB/天**，与按表的估算一致（约 36 MiB/天）。
- 数据只有约 48 小时，`proxy_requests` 目前没有一条超过 30 天，所以上线新策略不会立刻删已有数据。
- `model_pool_probe_decisions` 的 29.9 MiB 是首日探测风暴（12-21 一天 250,928 行，最高 41k 行/小时），现已回落到约 450 行/小时、近 24h 14,929 行；7 天保留首次生效后会自然回落，不应拿它当稳定增长率外推。
- 当前已有 2 个需要单独处理的异常：
  - **7 条 `status='running'` 的请求没有任何 `proxy_attempts` 行**（最早 12-21，均早于本次进程重启）。按现有安全判定它们永远不会满足清理条件。
  - **6 条请求有 `upstreamSent=true` 的尝试但 `billing_pending` 无对应行**；这 6 条 attempt id 均小于 `billing.seed_cursor=5026`，疑似被播种游标越过，同样永远不会被安全清理。

## 3. 数据分类：删什么、留什么

### 3.1 新自动清理的对象（只有这两张表）

| 表 | 处理 |
|---|---|
| `proxy_requests` | 按请求 `started_at`（用 `started_at_ms` 走索引）超过保留期后，满足安全条件时删除整行 |
| `proxy_attempts` | 只能随所属请求一起删除（`request_id`），不允许单独删 |

`proxy_requests` 是日志，但行里的 `reserved_micro` / `settled_micro` 参与分发 Key 终身预算，`started_at` 参与 `last_used_at`。因此删除前必须在同一事务中完成既有 FR-UI-028 的迁移：

- 每个 Key 的 `COALESCE(settled_micro, reserved_micro, 0)` 累加到 `downstream_keys.committed_offset_micro`；
- 被删请求中最新的 `started_at` 前推 `downstream_keys.last_used_at`（只前进、不回退）。

复用现成 `PurgeRequestLogs` 的语义，不新写一套判定。

### 3.2 财务数据（永不随日志清理删除）

- `billing_pending`：所有状态都保留，包括 `pending` / `matched` / `expired` / `not_applicable` / `unmatchable` / `detached`；金额、币种、实际成本、未知语义、`key_id`、`token_id`、`account_id`、`model`、`day` 都不动。
- `billing_matches`（对账匹配证据）、`token_log_rates`（实测倍率证据）。
- `billing_tasks`（扫描任务与游标）、`billing_gates`、`billing_schedule`、`billing_options`。
- `downstream_keys` 及其他身份/路由/凭证/价格/证据表：不删除；清理只按 3.1 对 Key 的预算偏移与最近使用做迁移更新。
- `billing_ledger` 是临时缓存，继续走自己的 24h TTL + 账号/全局条数与字节上限，**不由本任务清理**。
- `billing_reads` 继续走自己的 48h 审计保留，不改。

因此日志清完后：报表/盈亏的**请求成本**仍来自 `billing_pending`（以及既有口径），Key 归属仍在 `billing_pending.key_id`，额度总额不变，待对账仍能匹配并写实测倍率。已被清理的请求对应的 `billing_pending.request_id` 会留下，但可能查不到请求详情——这是预期，需要页面给“该请求日志已按保留策略清理”的说明。

### 3.2.1 已发现的现有冲突（阻塞项）：探测事件同时承载“探测成本”财务数据

“只删请求日志不影响财务”这个结论**目前只在请求日志范围内成立**，不能覆盖现有的探测事件清理：

- `internal/persistence/report_consumption.go` 的 `reportProbeConsumption` 从 `model_pool_probe_events` 读取 `at,cost_usd,cost_source,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,...` 生成探测消耗；
- 该结果被 `ProfitCosts`、`ProfitMargin`、`ConsumptionReport` 直接并入金额/盈亏（盈亏的“已确认上游成本 = 请求 + 实计探测费用”）；`cost_source` 非 actual 的事件还会产生“探测未计价（unpriced）”的未知计数；
- 目前没有第二份持久化的探测成本数据（`billing_ledger` 只是 24h TTL 缓存，`billing_pending`/`billing_matches` 不含探测）；而 `PruneProbeHistory` 会在 168h 后直接删除 `model_pool_probe_events`。

实测当前库：13,718 条探测事件中 4,670 条有 `cost_usd`（合计约 0.98 USD）；全部 13,718 条还贡献 Calls/Unpriced/token 计数。7 天后这些行会被现有清理删掉，之后查 30 天/31 天窗口的 `/profit` 与消费报表，**探测成本会静默少算，且不会显示为未知**（因为无事件可读）。这违反“财务数据不能删”和“未知不能变 0”。

**实施前必须先解决该冲突，二选一：**

1. **推荐：解耦探测成本。** 在探测计费落账时把报表所需的不可变事实（`at/account/token/site/model`、`cost_usd`、`cost_source`、各类 token 数、unpriced 状态等）写入一张持久化的财务事实表（或明确的探测成本归档表），报表改读这份事实；之后 `model_pool_probe_events` 才可按日志保留期清理。必须保留“有 token 无金额”的未知语义，不能补 0。
2. **最低限度：** 先把所有承载成本的探测事件（至少 `cost_source='actual'` 或 `cost_usd IS NOT NULL`，以及影响 `unpriced`/Calls 的事件）从清理范围排除，等同财务数据对待；不再沿用 168h 删除。但这会使事件表长期增长，仍需后续归档。

在完成上述修复前，不应沿用/上线 `model_pool_probe_events` 的 168h 清理并同时宣称“盈亏不受日志清理影响”，也不要把默认 30 天套到它上面（30 天后仍会丢 31 天窗口的探测成本）。

### 3.3 其他诊断类表：维持各自现有保留期，不并进 30 天

| 表 | 保留期 | 说明 |
|---|---|---:|
| `model_pool_probe_events` | 现为 168 小时（可配，且不得短于 7 天对账窗口） | **有冲突：它是盈亏探测成本的唯一来源，见 §3.2.1；修复解耦前不能按 168h 删除** |
| `model_pool_probe_decisions` | 168 小时（可配） | 已有后台分批清理 |
| `model_pool_origin_reads` / `model_pool_first_reads` | 48 小时 | 已有后台分批清理 |
| `billing_read_telemetry` | 7 天 | 写入时清理；只被近 24h 页面使用 |
| `billing_reads` | 48 小时 | 小时预算与读取审计 |
| `billing_ledger` | 24 小时 TTL + 条数/字节上限 | 现有 worker 清理 |

不建议把以上表也拉到 30 天：它们有的承载小时预算语义，有的写入频率更高；拉长只会增加占用。若以后要“所有日志统一 30 天”，应作为另一项独立决策按表评估。
`model_pool_probes`、`model_pool_first_queue`、`model_pool_traffic` 等是调度状态（upsert 的当前状态），不是日志，不按时间清理。

## 4. 保留策略与可调项

### 4.1 默认值与边界

- 新增 `requestLogRetentionDays`，**默认 30**，整数，允许 **1–3650 天**。
- 不允许 0/负数/“永不清理”：这与“不能无限增长”的目标冲突。想长期保留应另外导出归档，而不是让在线库无界增长。
- 语义：按请求开始时刻往前滚动的精确实时长（30 天 = 720 小时），不按自然月/业务日取整；判定为 `started_at_ms < now - days*24h`。
- 30 天必须远大于 7 天计费对账窗口，保证正常请求在超过 7 天窗口后才可能被删。

### 4.2 配置来源与优先级

沿用项目里 `billing_schedule` 的做法：

1. 环境变量 `MODELHARBOR_REQUEST_LOG_RETENTION_DAYS`（默认 30，正整数校验，非法拒绝启动）提供**启动缺省值**；
2. 管理员设置持久化后的值优先于环境变量；
3. 页面可恢复为环境变量/默认值。

建议复用现有 `gateway_settings(name,value)` KV 表，键 `retention.request_log_days`，**不新增表/迁移**。如果采用独立表，也只需单行设置；不要在每次清理时重读整份大配置。

新增仅管理员可用的接口：

- `GET /api/v1/admin/settings/retention`：返回生效值、来源（saved/env/default）、范围，以及最近一次自动清理的摘要（时间、删除请求/尝试数、因未入账/进行中被保护的过期数、错误分类）。
- `PUT /api/v1/admin/settings/retention`：请求体只接受 `requestLogRetentionDays`，1–3650 的整数。非法 → 400（新错误码建议 `invalid_log_retention`，登记到 MH-SPEC-10 §5）；未知字段按现有严格 JSON 规则 → 400 `invalid_json`。保存后立即写入；**自下一个清理周期起生效，无需重启**。

### 4.3 管理台

`设置 → 通用` 增加「数据保留」卡片（沿用现有设置页组件样式：
`InputNumber` + 保存 + 当前生效值说明）：

- 字段「请求日志保留天数」，默认 30，输入范围 1–3650；
- 固定说明：「超期后自动删除请求明细与尝试明细；账单、对账匹配、实测倍率和额度数据保留」；
- 警告：「缩短后会在下一轮清理中删除更多日志，且不可恢复；调大天数不会恢复已删除的日志」；
- 保存前可复用 `POST /requests/purge/preview`（`before = now - 新天数`）只读预览将删/将受保护的请求与尝试数量；
- 显示最近一次自动清理时间/结果，以及「超过保留期但仍被保护（进行中/未入账）」的条数；非 0 时要明确提示，不假装清理成功；
- 现有 `/requests` 的「全部」时间筛选在页面说明为「保留期内全部」，请求日志页显示当前保留天数；`GET /requests` / `/requests/summary` 的 API 形状不变。

## 5. 自动清理任务

### 5.1 调度

- 在 `App.StartWorkers` 增加一个后台循环（`MODELHARBOR_DISABLE_WORKERS` 为真时不启动，与现有后台任务一致）；
- 启动后先跑一次（或延迟很短后跑一次），之后每 60 分钟跑一次；每次用 `Clock.Now()`；
- 单个 tick 用 context + 超时；不阻塞网关请求，也不与账务 worker 抢大事务。

### 5.2 每一批的安全条件（与 FR-UI-028 完全同源）

只能删满足以下全部条件的请求及其所有尝试：

1. 请求 `status <> 'running'`，且不存在 `status='running'` 的尝试；
2. `started_at_ms < cutoff`（strictly before）；
3. 每个 `upstreamSent=true` 的尝试都有同 `(request_id, sequence)` 的 `billing_pending` 行。

实现上把现有 `request_purge.go` 的分类提取成可复用函数/查询，并让**人工预览、人工执行、自动清理**共用同一条件；不要复制一份逐渐漂移的 SQL。
不满足条件的过期请求一律保留并计入「blocked」；绝不能为了提高清理率而放宽这三条。

### 5.3 分批与事务

- 不用现有人工入口那种“一次分类全表、一个大事务删完”的方式跑自动任务。
- 每批最多 **500** 个请求（实现用 `id > afterID` 的 rowid 游标分批，单轮总扫描 O(N)），每批一个短事务：
  1. 事务内重新确认候选仍满足 5.2（SQLite 单写连接下，候选选定与删除在同一事务完成）；
  2. 聚合本批的 Key 预算占用 + 最新使用时间；
  3. 更新 `downstream_keys` 的偏移/最近使用；
  4. 按 id 删除本批 `proxy_attempts`，再删 `proxy_requests`；
  5. 提交。
- 每轮最多处理 20 批（10,000 个请求），处理不完留给下一轮；批间让出写连接。当前约 2,252 请求/天的流量远低于此上限。
- 任一批失败：该批回滚、整轮停止并写错误日志（只记 error_class），下一轮重试；不留下半删请求或半迁移预算。
- 不新增清理专用索引：候选按 `proxy_requests` rowid 游标分批；`billing_pending` 主键 `(request_id,sequence)` 可供 `NOT EXISTS` 使用；`EXPLAIN QUERY PLAN` 回归确认使用 rowid 范围（`rowid>?`）而非全表扫描。

### 5.4 与人工清理的关系

- `POST /requests/purge/preview` 与 `/requests/purge` 保留，用于临时一次性清理与预览；与自动任务共用条件；
- 自动清理是新增的兜底，不替代人工入口；
- 两种清理都不可恢复；前端说明保持“不清理容器 stdout 运行日志”。

## 6. 异常与边界处理

1. **`running` 残留**（生产实测 7 条，无任何尝试）：
   - 自动清理绝不能按时间删 `running` 行；
   - 建议另做“遗留 running 收敛”：进程启动时（此时上一进程的协程已死）把**早于进程启动时间、状态 running、且没有任何 running 尝试**的请求标记为 `outcome_unknown`，之后才可在保留期后参与清理。此改动需单独测试，不与日志保留混在一个补丁里。不得给它们补造金额。
2. **未入账（unseeded）**（生产实测 6 条，attempt id 均小于 `billing.seed_cursor=5026`）：
   - 永远不删除；它们可能对应真实上游消耗，删了就丢财务线索；
   - 必须先查清播种问题（疑似游标越过）并重扫补齐 `billing_pending`，再由正常清理处理；
   - 数据保留页/日志显示“超过保留期未删的未入账条数”；此项长期非 0 是播种链路故障告警，不是清理故障；
   - 不能通过把未入账的请求当“可清理”来解决。
3. **超期但仍有 running 尝试**：保留。考虑给 `running` 加告警；没有超时证据不做自动改状态。
4. **刚好在边界**：严格 `< cutoff`，等于 cutoff 的保留到下一轮；候选和事务中复验使用同一个截止时间。
5. **日志被删后的读取**：
   - `GET /requests/{id}` 返回既有 404 时，管理台若从账单 `requestId` 跳来，显示“该请求日志已按保留策略清理，财务记录仍保留”，不要把 404 当数据丢失或财务异常；
   - `/requests` 默认今日、`time=all` 只显示保留期内；相关页面说明与文档同步更新；
   - 路由策略最近 50 条样本来自 `proxy_attempts`，清理后会移出过期样本、按既有规则退回冷启动先验 19/20——不是金额变化，需保留现有说明并写入自动清理说明。
6. **改保留期**：缩短会在下一次 tick 按新 cutoff 清理；调大不会复活已删日志。UI 必须提示。
7. **SQLite 不缩文件**：`auto_vacuum=0`、`freelist=0`。DELETE 释放的页会被复用，文件停止增长但不会自动变小；需要回收磁盘时另做维护窗口 `VACUUM`（不要每次清理都做）。

## 7. 财务不变量（上线验收必须证明）

1. 日志清理前后，`billing_pending`、`billing_matches`、`token_log_rates`、`billing_tasks`、`billing_gates`、`billing_schedule`、`billing_options` 的行数与内容完全一致。
2. 每条 Key 的 `SumKeyCommittedMicro`（`committed_offset_micro` + 剩余请求贡献）在清理前后相等；`last_used_at` 不回退。
3. `billing_pending.key_id` 保留；报表（消费/成本/缓存/盈亏）的金额、未知口径、Key 归属在清理前后一致；清理后新匹配仍能写 `billing_matches` 与 `token_log_rates`。
4. 未知金额仍是 `NULL`/“—”，不因为删日志变成 0；`reserved` 未结算的金额继续按现有规则留在 `billing_pending` 的未知语义中。
5. 仅删除第 3.1 节两张表；其它表零 DELETE（由代码归属 + 测试断言）。
6. **探测消耗在清理前后一致**：清除探测事件前必须有持久财务事实可读；`/profit`、`/profit/margin`、消费报表的探测实际金额、unpriced、token 计数不得减少，未知不得变 0。现有 168h 清理是这一条的已知反例，见 §3.2.1。

## 8. 验证清单

- **存储测试**：旧请求+尝试被批删；请求 `running`/尝试 `running`/unseeded 三类超期保护；边界 `< cutoff`；multiple batches 不重复迁移预算；中途失败整批回滚；预算与 `last_used_at` 等价；清理前后全部财务表逐行相等、报告输出相等。
- **财务回归（新增）**：清理前后 `ProfitCosts`、`ProfitMargin`、`ConsumptionReport`（含 probe 的 confirmed/unpriced/calls/token 切片）逐字段相等；`PruneProbeHistory` 后同窗口的探测成本仍存在、不变成 0 或未知。现有测试只覆盖了请求日志清理（`TestPurgeKeepsBillingReportAndProfit`、`TestPurgeKeepsPendingReconcilable`），尚无“探测事件过期后报表不变”的测试，必须补。
- **服务接口测试**：retention 设置默认/边界/非法/持久化/优先级/无需重启生效；GET 返回来源；`invalid_log_retention` 错误码；现有 purge 的 preview 与 auto 条件等价。
- **自动任务测试**：fake clock 驱动 ticker；`MODELHARBOR_DISABLE_WORKERS` 不启动；60 分钟节拍；每轮批次上限；空库无操作；重复执行幂等；SQL 慢查询计划无全表扫。
- **UI 测试**：设置卡片默认 30、范围/非法输入/保存/恢复默认；警告文案；保存后显示生效值；请求页显示保留说明；已被清理的请求详情 deep link 的提示。
- **生产只读验收**：检查 `MIN(proxy_requests.started_at_ms)` 不早于 cutoff；统计每轮删除数/blocked 数；确认 `billing_*` 行数/金额不变；观察 1–2 个清理周期 DB 页数增速收敛到只含财务与其它 TTL 表的水平。

## 9. 预期占用与我方取舍

只按最近 24h 流量折算请求日志本身：

| 保留天数 | proxy_requests + proxy_attempts 稳态大小 |
|---:|---:|
| 7 天 | 约 100 MiB |
| 14 天 | 约 199 MiB |
| **30 天（默认）** | **约 426 MiB** |

也就是说，默认 30 天后这两张表会比现在 31.5 MiB 大；这是有界的，不会无限涨。其它诊断表已有的 48h/7d 保留继续把大部分表封顶（例如 `billing_reads` 约 14.6 MiB、`billing_read_telemetry` 约 46.8 MiB、`model_pool_probe_events` 约 18.6 MiB）。
必须同时说明：被明确要求“不能删除”的财务表（`billing_pending` + `billing_matches` + `token_log_rates`）目前仍约 3.07 MiB/天（约 1.1 GiB/年）的速率长期累积；本方案不触碰它们。如果以后要控制这一部分，只能做“归档/汇总后转冷存”，不能做普通日志式删除。

## 10. 实施顺序与规格同步

0. **先修 §3.2.1 的探测成本解耦冲突**（否则“日志清理不影响财报”为假）；改造 `model_pool_probe_events` 的保留/清理策略需要同步到 MH-SPEC-04/07；
1. 接受本提案 → 新增 `docs/decisions/DEC-041-请求日志自动保留与探测成本事实解耦.md`（状态：提议→已采纳），写明相对现状（NFR-REL-009 的“不自动删除”）的行为变更与财务不变量；
2. 更新 `09-非功能需求.md` NFR-REL-009 的请求日志行、NFR-OPS-001 的 env 表（新增 `MODELHARBOR_REQUEST_LOG_RETENTION_DAYS`，默认 30，1–3650）；
3. 更新 `08-功能需求-管理台与可观测.md`：新增/扩展 FR，含设置卡片、自动清理说明、对人工 FR-UI-028 的继承；`10-数据与接口规格.md` 增补 `/api/v1/admin/settings/retention`、`invalid_log_retention`、KV 键名；`11-验收准则与追踪矩阵.md` 增补条目；`05`/`07` 只补“自动清理与人工清理同效果”的说明；
4. 按第 5–8 节实现 `config`、`persistence`（批量安全清理）、`app`（定时任务）、`httpapi` 与新设置卡片；
5. 先在一个副本/只读 preview 确认：超过 cutoff 的可清理/被保护数、SQL 查询计划；再上线。当前生产数据只有两天，上线不会触发首批删除。

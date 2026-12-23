# 日志删除 × 财务数据依赖探测（只读审计）

- 日期：2026-12-23（北京时间 14:05–14:20）
- 状态：**审计完成**；2026-12-23 已按 DEC-041 落地：探测成本事实解耦到 `model_pool_probe_cost_facts`，请求日志默认 30 天自动保留并可在设置页调整。未在线上执行任何删除
- 审计对象：`129.225.166.93` 上 `modelharbor` 的 SQLite 库；当前 checkout `677816a` 的代码（线上镜像 revision 为 `3e1a82c`，涉及清理/报表的文件与当前 HEAD 一致）
- 关联：NFR-REL-009、FR-UI-028、FR-BILL-003/006/013–020/036/037/044、DEC-025、DEC-039

## 0. 结论（先看这里）

1. **`proxy_requests` + `proxy_attempts`（请求日志）**：只要走现有 FR-UI-028 的安全条件（不只是按时间删），删除后盈亏、消费/缓存/价格报表的金额、未知口径、Key 归属、Key 终身预算和最近使用都保持不变。代码路径、回归测试、生产库副本的 before/after 回放均通过。
2. **`model_pool_probe_events`（探测事件）是硬阻塞**：它是盈亏和消费报表中“探测成本”的**唯一持久化来源**，而 `PruneProbeHistory` 现在按 168 小时直接删除它。超过 7 天的查询会静默少算探测成本，连“未计价（unpriced）”未知计数也一起消失。**在解决这一点之前，不能上线任何日志清理并宣称财务不受影响。**
3. 其余按保留期删除的表（`model_pool_probe_decisions`、`model_pool_origin_reads`、`model_pool_first_reads`、`billing_read_telemetry`、`billing_reads`）不承载金额事实；`billing_ledger` 是**财务对账缓存**、不是日志，不能纳入日志清理。
4. 已有一个会改变“非金额”财务相关展示的已知副作用：删除 `proxy_attempts` 后，待回写里的 `upstreamFailedPendingRows` 会并入 `normalPendingRows`（`pendingRows` 总数不变，金额不变）。这是既有文档明确的保守口径，不是金额丢失。

## 1. 审计口径

“跟钱有关的数据”按以下六类检查：

- 上游实扣/标价/分段费用/币种/未知语义（`billing_pending.billing`，由报表解析）；
- 对账匹配证据 `billing_matches`、实测倍率 `token_log_rates`；
- 金额的归属字段：`billing_pending.key_id/token_id/account_id/site_id/model/day`；
- 分发 Key 终身预算 `committed_offset_micro` 与 `SumKeyCommittedMicro`、`last_used_at`；
- 探测成本（`model_pool_probe_events.cost_usd/cost_source/*_tokens`），包含 `unpriced` 未知；
- 金额派生报表：`/consumption`、`/cache`、`/pricing`、`/profit`、`/profit/margin`、downstream-check。

方法：

1. 对每个会按时间删除的表，检索 `internal/**/*.go`（排除 `_test.go`）的全部 `FROM/JOIN` 引用，逐条追到调用方；
2. 读报表/盈亏的金额聚合与 fallback 分支；
3. 线上只读 SQL 核对字段取值与实际金额量；
4. 对生产库做 consistent `.backup` 副本，在**副本**上跑 `PurgeRequestLogs`，比较清理前后的报表结构、Key 预算与财务表行数（副本已删除，线上未改）；
5. 跑现有 `TestPurge*`、`TestReport*`/`TestConsumption*`/`TestProfit*` 回归（全部通过）。

## 2. 依赖矩阵

| 按保留期删除的表 | 现策略 | 是否承载金额/财务事实 | 财务读取方 / 依赖 | 判定 |
|---|---|---|---|---:|
| `proxy_requests`、`proxy_attempts` | 仅人工安全清理 | 日志；含预算字段 `reserved_micro/settled_micro` 及归属信息 | 报表全部有 orphan 分支/LEFT JOIN；预算有迁移；见 §3 | ✅ 安全清理下通过 |
| `model_pool_probe_events` | 168h（可配）自动分批删 | **是**：`cost_usd`、`cost_source`、四类 token、探测成本与 unpriced | `reportProbeConsumption` → `ConsumptionReport` / `ProfitCosts` / `ProfitMarginCosts`；还进路由塔台 recent events | ❌ **硬阻塞，不能按现策略删** |
| `model_pool_probe_decisions` | 168h（可配） | 否（仅 token_id/decision/reason） | 只供探测决策/台账诊断 | ✅ 不影响钱 |
| `model_pool_origin_reads`、`model_pool_first_reads` | 48h | 否（origin/kind/request_count） | 只用于探测读预算（近一小时/同源限流） | ✅ 不影响钱 |
| `billing_read_telemetry` | 7d，写入时清理 | 否（read/outcome/elapsed/records/total，无金额） | `/billing/overview`、`/billing/backfill-detail` 的延迟/回读诊断 | ✅ 不影响钱 |
| `billing_reads` | 48h | 否（origin/account/at） | 只用于上游读取小时预算与门控 | ✅ 不影响钱（不是财务金额） |
| `billing_ledger` | 24h TTL + 条数/字节上限（现有） | **是**：上游 usage 行的暂存记录，含费用字段，等待与 pending 匹配 | `matchBillingCacheTx` → 写 `billing_pending`/`token_log_rates` | ⚠️ **财务暂存，不是日志；不得加入任何日志保留清理** |

## 3. 请求日志：为什么金额不受影响

### 3.1 报表读取不依赖请求行存在

- `billing_pending` 是报表主表；`report_common.go` 的 `reportRowSelect` 从 `billing_pending` 主表读金额、`key_id`，`proxy_requests` 只是缺失 `key_id` 时的 `LEFT JOIN` 回退。
- `profit.go` 的 `ProfitCosts`：既有 `proxy_requests JOIN proxy_attempts` 的请求成本查询，也有 `NOT EXISTS (SELECT 1 FROM proxy_requests ...)` 的孤儿账本分支；`profit_margin.go` 的 `ProfitMarginCosts` 同样有孤儿分支。两条分支都从 `billing_pending.billing` 解析金额/未知/`costSource`。
- `ConsumptionReport`、`CacheReport`、`PricingReport` 的金额数据来自 `billing_pending` / `reportLoadRows`，不直连请求日志；本轮 grep 到的 `report_consumption.go` 只把 `proxy_attempts` 用于 `pending` 的失败分桶，不用于金额。

### 3.2 Key 预算 / 最近使用有原子迁移

- `request_purge.go` 删除请求前，按 Key 累加 `COALESCE(settled_micro, reserved_micro, 0)` 到 `downstream_keys.committed_offset_micro`，并把最新的 `started_at` 写入 `last_used_at`；
- `SumKeyCommittedMicro` 的公式（offset + 剩余请求贡献）在清理前后相等；`ListKeys/GetKey` 的最近使用取“仍存在的请求 / 已存 last_used_at”的较大值，清理后不回退；
- 该迁移与删除同一个事务；任一步失败整体回滚（现有 `TestPurgeRequestLogsRollsBackDeletionAndCarry` 覆盖）。

### 3.3 字段完整性现状（实测）

- 审计期间两次快照（`billing_pending` 5,047 → 5,059 行）中，`key_id=0` / `token_id=0` / `site_id=0` / `account_id=0` 均为 **0 行**；
- 没有“`pending.key_id=0` 而请求有 `key_id`”或“`pending.token_id=0` 而 attempt 有 `token_id`”的行；
- 当前没有孤儿 `billing_pending`（本次还没人删过日志）；没有触发器、也**没有任何财务表引用 `proxy_requests` 的 FK 级联**；日志删除不会级联删除财务表。

### 3.4 还留着的两个条件性风险（需在自动清理判定中兜住）

1. **`token_id` 回退**：匹配写入 `token_log_rates` 时，`tokenID` 取 `billing_pending.token_id`，为 0 才回退 `proxy_attempts.token_id`（`billing_collect.go`）。如果某条 pending 的 `token_id=0`，日志删除后未来的匹配就写不出该 Key 的实测倍率。当前数据无此情况；**自动清理只应删 `billing_pending.token_id>0` 且 `key_id>0`（或请求本身无归属）的请求，或先保证迁移补全**。
2. **缺字段/历史旧行**：`key_id` 的 `billing_pending` 回填只在启动迁移里从仍存在的请求计算（`store.go`）。若旧库存在 `pending.key_id=0` 且从未成功回填，过期删除会永久失去 Key 归属。当前数据为 0 行；自动清理前也应做一次断言/门禁。

### 3.5 非金额变化（确认不是钱）

- `reportFreshness` 的“上游失败待确认”用 `proxy_attempts.status` 分桶；日志删后同样的 pending 会落入 `normalPendingRows`。`pendingRows` 总数与金额不变，属于既有 FR-BILL-018 的保守口径。副本实测：清理前 `normalPending=12/upstreamFailedPending=7`，清理后 `19/0`。
- 路由 `stable_first/cost_first/balanced` 的最近 50 条成功率样本来自 `proxy_attempts`，清理会移除这些样本，按既有规则回到冷启动先验 19/20；不是金额。
- 账单行里的 `request_id` 仍保留，但对应请求详情可能 404（日志已清）；属于预期的“详情不可看”，不是账单丢失。其他路由塔台/请求日志的展示依赖日志，自然随日志减少。

## 4. 硬阻塞：`model_pool_probe_events` 同时是探测成本事实

### 4.1 代码路径

- `report_consumption.go` 的 `reportProbeSelect` / `reportProbeConsumption` 从 `model_pool_probe_events` 读 `at, cost_usd, cost_source, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens` 等，汇总为探测实际金额、calls、unpriced、tokens；
- 该结果被三处并入财务结果：
  - `ConsumptionReport`（消费报表的 probe 切片、combined 金额、按天/站点/账号/token 维度）；
  - `ProfitCosts`（旧版盈亏成本，`probe` 并入当日成本；存在 unpriced 时当日/窗口变未知）；
  - `ProfitMarginCosts`（盈亏 Margin 的 `ProbeConfirmedCostUSD`、`UnpricedCount` 等证据）；
- 另外 `model_pool_routing.go` 的“最近探测事件”也会读并展示 `cost_usd/rate_multiplier`。

### 4.2 只有这张表有这些事实

- `billing_pending` / `billing_matches` 不含探测（`probe_billing.go` 明确探测匹配不产生这两张表）；
- `billing_ledger` 只是 24h TTL 的匹配缓存，匹配后即删，且不是长期事实；
- 没有第二张持久化验存 `probe_events.cost_*` 的表；
- 而 `probe_history.go` 的 `PruneProbeHistory` 会按 `at_ms` 删除 168h 前的 `model_pool_probe_events`。

### 4.3 生产实测金额（本次查询）

- `model_pool_probe_events`：13,718 行，其中 `cost_source='actual'` **4,678 行**、`cost_usd` 合计约 **0.98 USD**；其余 9,040 行为空 `cost_source`（提供 unpriced/未知与 token/calls 计数）；
- 全部事件还带 token：input 1,052,749、output 72,330、cache_read 3,094,816、cache_write 8,155；这些也进入报表 probe 切片；
- 这些行当前都在 48h 数据内；到第 8 天，现有 7 天清理会开始删掉首批，30/31 天窗口的 `/profit` 会少算探测成本，**且不会显示为未知**。

### 4.4 结论

**在把探测成本变成持久财务事实之前，`model_pool_probe_events` 的任何按时间删除都必须停止。** 简单把它的保留期调到 30 天也不行：报表允许 31 天窗口，31 天时仍会丢；而且它本质上已经不是纯日志。可选的修复方向（下一步再定完整设计）：

1. **推荐**：探测计费落账时写一张持久化的“探测成本事实/归档”表（或扩展一个财务表），报表改读它；保留 actual、unpriced、tokens、时间、账号/站点/模型归属等全部字段。之后 `model_pool_probe_events` 才可回归日志清理；
2. 最低限度：保留所有带成本/未知/token 语义的探测事件，不再按时间删除；但这会让表继续增长，后续还得做归档。

## 5. 生产库副本回放证据

在 live DB 的 `.backup` 副本上，用 `PurgeRequestLogs(now)` 作为“按时间到期后的一次安全清理”，结果：

- 删除前：`proxy_requests=5,072`、`proxy_attempts=5,065`；
- 安全清理删除：`deletedRequests=5,057`、`deletedAttempts=5,059`、`retainedBillingRequests=5,057`，`carriedCommitmentRequests=0 / 0 micro`（当前生产请求微单位全为 0）；
- 删除后剩 15 个请求、6 个尝试（受 running/unseeded 等安全条件保护）；**没有放宽保护条件**；
- 清理前后逐项 equal：`ConsumptionReport` 的 Window/Totals/Days/Models/Sites/Accounts/Tokens/Keys（金额、unknown、probe、token 全量）；`ProfitCosts`；`ProfitMarginCosts`；`CacheReport` 的 Totals/Days/Models/Sites/Accounts/Tokens/Keys；`PricingReport`（去掉 generatedAt）；`ListKeys`；每个 Key 的 `SumKeyCommittedMicro`；
- 财务表行数完全一致：`billing_pending=5,059`、`billing_matches=5,011`、`token_log_rates=5,011`、`billing_tasks=290`、`billing_ledger=6,222`、`billing_gates=13`、`downstream_keys=4`；
- 结果通过：`TestAuditPurgeAgainstLiveCopy`（临时测试，已删除）+ 既有 `TestPurge*` / `TestReport*` / `TestConsumption*` / `TestProfit*`。

这个回放同时证明了反例：同一份副本的 `consumption.probe` 在清理前后是同一个值（`Calls=13765, Unpriced=9082, Input=1052749, Output=72330, CacheRead=3094816, CacheCreation=8155`），因为这次没有动探测事件。**若调用 `PruneProbeHistory`，这些值会消失**——这就是 §4 的阻塞。

## 6. 下一步设计前必须满足的约束

在继续“30 天日志保留”的方案前，先把这些写进设计前提：

1. **探测成本先解耦**（§4）；否则没有资格说“日志删除不影响任何跟钱有关的数据”。
2. 自动清理的判定除了现有三条，还要保证不会丢掉 `billing_pending.token_id` / `key_id` 的归属回退（当前数据满足，建议做成可测试的硬门禁）。
3. 不得删除/扩缩 `billing_ledger`、`billing_pending`、`billing_matches`、`token_log_rates`、`billing_tasks`、`billing_gates`、`billing_schedule`、`billing_options`、`downstream_keys` 的保留策略；`billing_ledger` 的 TTL 是财务暂存策略，不是“日志清理”。
4. 现有两个清理边界继续保留：本次生产快照有 8 条 stuck `running`（没有任何 attempt）和 6 条 `upstreamSent=true` 但没有 `billing_pending` 的请求。它们不能按时间快进删除；需单独定“遗留 running 收敛 / 播种修复”，且不能补造金额。
5. 账本 `billing_reads` 的 48h、`billing_read_telemetry` 的 7d、`probe_events` 的旧 168h 是现有策略，但 `probe_events` 在 §4 修复前必须暂停。是否保留其他策略，等方案确认。

## 7. 审计局限

- 线上数据只有约 48h，尚无 >30 天的真实请求行；回放把 cutoff 取为当前时刻，验证的是“安全清理 + 生成报表”的等价性，不是等 30 天后的实际运行。
- 副本回放比较的是金额/报表明细值与财务表行数；未逐字节哈希 `billing_pending.billing` 全部内容（但现有清理只对 `proxy_requests/proxy_attempts` 发 DELETE，`TestPurgeKeepsBillingReportAndProfit` 已覆盖金额、归属；全局代码检索无其它写路径）。
- 未在本轮运行完整的 `go test ./...`；只跑了相关 persistence 的 purge/report 测试。

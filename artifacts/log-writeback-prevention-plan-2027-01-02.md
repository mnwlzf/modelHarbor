# 日志回写防复发方案 v5（按账号 × 业务日聚合扫描，已定稿）

- 日期：2027-01-02
- 约束：
  - 上游 sub2api 账号只是**普通用户**：不调用 `/api/v1/admin/*`、不要管理 Key、不要求上游改代码。
  - **不使用大页**：`page_size` 保持现有上限 100（1000 会触发上游/JSON 序列化错误）；不改响应/缓存上限。
  - 全部改动在 ModelHarbor 侧；数据已恢复，本文只讨论防复发。
- 本版核心变化：**把扫描任务从 `(账号, 模型, 业务日)` 合并为 `(账号, 业务日)`，一次扫该账号当天的全部模型**。这就是“按账号分发扫描”，同时也是对“模型 A 的数据以后模型 B 能否复用”的回答。

---

## 0. 结论

可以，而且应该这样做：

1. **账号级聚合扫描**：`billing_tasks` 的任务粒度改为 `(账号, 业务日, scope=全部模型)`；请求上游时**不带 `model` 过滤**，返回该账号当天所有模型的 usage。普通用户接口天然支持（`model` 不传 = 不按模型过滤）。
2. **任务数从 219 收敛为最多 8 账号 × 2 天 ≈ 16 个**；再配合“有待回写才扫”，事故当时只扫账号 2 的热点日（加上进行中的轮次），其余账号/日期不再空转。
3. **复用**：同一账号的所有模型行进入同一个**账号级 `billing_ledger` 缓存**，匹配键仍是 `(账号, request_id, model)`。所以这次扫到的模型 A 行，如果模型 B 的 pending 已经存在或稍后才播种，可直接从缓存匹配，**不需要为模型 B 再扫一遍账号**。
   - 边界：**扫描之后才发生的新请求，其 usage 行在扫描时还不存在**，不可能从旧页复用；它由该账号的下一次头部探测 / 下一轮深扫发现（账号级页码 1 已覆盖全部模型）。
4. **新请求时效**仍用“账号级头部探测”：只读 page 1（含该账号所有模型），每 60~90 秒一次，不改深扫游标；页大小 50/100。
5. **深扫**只处理积压：账号级一页 100 行，按账号日量 1 万条约 100 页；热点独占读口约 6 页/分钟 → 约 17 分钟一轮；6,500 条 pending 约 65 页 → 约 11 分钟清空。
6. 保留 v4 的 **pending 驱动调度、播种竞态修复与巡检、告警**；这些是账号级聚合能否成立的前提。
7. **任务行当前不会自动删除**：已回写完成的旧任务仍留在 `billing_tasks`，只靠 `active_until`/pending 条件退出调度；其中“昨天已全部回写”的任务可能在 24 小时窗口内继续竞争，卡在 `page>1`/`head_id<>0` 的旧在途任务更会一直 eligible。v5 要补**任务生命周期清理 + 在途僵尸回收**（见 3.8），否则表会持续增长。

### 0.1 已接受的边界（2027-01-02 确认）

以下不再作为待修问题，而是本方案接受的约束与承诺边界：

1. **普通用户没有 `request_id` / 单条查询 / admin 能力**：新请求时效只能靠“账号级自适应头部窗口 + 深扫”；不依赖上游改代码或管理凭证。
2. **到达速率持续超过读取能力，或上游 COUNT/SELECT 持续不一致时，不承诺 5 分钟**：只做容量告警、短重试/近似页、降级与优先级调整；页大小上限保持 100，不靠大页硬扛。
3. **并发下可能接受 `approximate=true` 的页**：`total` 是上游非事务 COUNT 的结果，允许与实际 `items` 不一致；行级字段/顺序/业务日/ID 校验仍严格，不丢行、不伪造金额或 total。
4. **上游 `usage_logs` 可能被管理员清理**：被删行无法恢复，对应 pending 按 7 天窗口过期并告警；普通用户无法控制。
5. **账号级缓存复用是 best-effort**：`billing_ledger` 受 TTL 24h、每账号 2000 行/2 MiB、全局 10000 行/8 MiB 限制；正确性来自 pending + 播种修复 + 巡检，不是缓存复用。
6. **多账号同时积压不承诺每个账号 5 分钟**：按最老 pending/积压排序、头部探测留预算、深扫分时；全局读口（实测 15~18 页/分钟）和每用户 Heavy 60/min 是硬上限。
7. **账号级全模型查询的性能需压测**：不带 `model` 时 total 变大、深页 COUNT/OFFSET 可能更慢；接受这一点并通过实测确定是否局部退回模型级；仍不改响应/超时/页大小上限。
8. **默认生命周期参数**：任务保留期 7 天、在途僵尸 1 小时回收、日终 grace 10~30 分钟；这些是可配置的默认值，不是硬编码承诺。
9. **当前日 pending 清零只休眠**：新请求完成并播种后会唤醒；当前日低频 page 1 安全探测；不靠 24 小时 `active_until` 继续空转，也不在零点删任务。

---

## 1. 为什么“按账号”可行

### 1.1 普通用户接口支持不带 model

- 用户用量列表：`GET /api/v1/usage`，`model` 来自查询参数（`handler/usage_handler.go:248`）。
- `model` 为空时，模型过滤条件直接跳过：`appendUsageLogModelWhereCondition` 在 `strings.TrimSpace(model)==""` 时返回原条件（`repository/usage_log_repo.go:105` 起）。
- 查询强制 `UserID = 当前登录用户`（`usage_handler.go:245` 附近），所以“一个账号”就是**这个上游用户自己的全部模型日志**；不需要 admin，也不需要 `account_id` 过滤。
- 这里说的“账号”= ModelHarbor 的本地账号（对应 sub2api 的一个用户）。**不是** sub2api 内部的提供商账号（`usage_logs.account_id`）；按那个维度筛选是 admin 能力，普通用户不可用，本方案不涉及。

### 1.2 219 的由来与合并后的数量

`billing_tasks` 原主键是 `(account_id, model, day)`；模型按上游原始拼写区分大小写、每种拼写一条；探测事件也会建任务；`active_until>now` 让最近 24 小时用过的模型都参与轮询。

较早一次排查快照的分组（当时总数 192）：

| 账号 | 任务数 |
|---|---:|
| 8 | 68 |
| 3 | 51 |
| 5 | 20 |
| 6 | 19 |
| 7 | 14 |
| 1 | 11 |
| 4 | 6 |
| 2 | 3 |
| **合计** | **192** |

事故快照 06:28Z 的 `billing_tasks` 表里是 **219 行**（新增模型/日期任务；账号 2 从 3 个变 4 个，新增的是 `deepseek-v4-pro / 2027-01-02`）；其中 **210 行 `next_at<=now` 到期、8 行在途**。**账号 2 只有 4 个任务，其中 `deepseek-v4.1-flash / 2027-01-02` 一条就持有全部 6,500 条 pending**；账号 3、8 合计 119 个任务，但当时没有大额待回写。

说明：219 是表里的总行数，不是 219 个都在同一时刻读；但 210 个到期任务已经足够把全局读口压满，其中绝大多数没有 pending（见 3.8 的“昨天已回写仍可能参与调度”）。

合并为账号级后：

- 8 个账号 × 1~2 个业务日 ≈ **最多 16 个任务**（旧模型任务、探测模型任务都合并）；
- 加“有待回写才扫”（下面 3.3），事故当时只需要扫 **账号 2 的 2027-01-02 这一个任务**，加上 8 个正在进行的轮次（做完即退出）。

### 1.3 为什么账号级比模型级更省

- 模型级：账号 8 的 68 个、账号 3 的 51 个模型/日期任务，每个都要至少请求一次；其中很多是 0~几行的小模型，空页/小页开销大。
- 账号级：同一账号当天所有模型在一个有序流里翻页；总行数不变，但**页请求数明显减少**，尤其对“模型很多、单模型很小”的账号。
- 新模型出现不再新建任务，也不会产生大小写拼写变体任务；任务数不再随模型数量膨胀。
- 代价：账号级会读到“当前没有 pending 的模型”的行（属于预取）；对于账号 3/8 这种多小模型账号，这是划算的；对于“一个大模型 + 很多无关大模型”的账号可能多读一些。可按账号配置是否退回模型级（后续可选），但默认账号级。

---

## 2. 复用：哪些成立，哪些不成立

你的直觉大部分是对的，但要把“复用”的边界说清楚：

### 2.1 成立的复用

- 账号级扫描把**所有模型**的行写入同一个账号级 `billing_ledger` 缓存（现有表本来就是按账号维度；`cacheBillingRecordTx` 对 `client:` 前缀行全部缓存）。
- 匹配键是 `(account_id, request_id=upstream_id, model)`（`matchBillingCacheTx`）；模型 A 的行不会错配给模型 B 的 pending，但会留在同一账号缓存里。
- 如果模型 B 的 pending **已经存在**（或稍后播种）且其 usage 行已在本次扫描中读到，下一次 `MatchCachedBilling` 就能直接匹配，**不需要为模型 B 再扫账号**。这正是“模型 A 的数据对后续模型 B 可能有用”的成立部分。
- 账号级扫描也覆盖探测事件（同一账号、同一请求 ID 维度）。

### 2.2 不成立的复用

- **扫描之后才发起的新请求**：它的 usage 行是请求完成后才由 sub2api 写出来的，扫描时不可能存在。它必然需要“再读一次”——由账号级头部探测（page 1，覆盖所有模型）或下一轮深扫完成，而不是从旧页里复用。
- 旧扫描数据也不会自动支撑“未来任何模型”；它只能覆盖扫描时刻已经落库的行。

### 2.3 缓存容量限制（复用不能当唯一正确性保证）

- 当前 `billing_ledger`：TTL 24 小时，每账号 2000 行 / 2 MiB，全局 10000 行 / 8 MiB（`billing_collect.go:47-50`、`:1653-1695`）；匹配成功即删除缓存行。
- 账号 2 一天 1 万+ 行；若把“模型 A 行留给模型 B 以后复用”当可靠依赖，2000 行/2 MiB 会被换出。**正确性**应由“播种可靠 + pending 驱动 + 头部探测”保证；缓存复用只是加速。
- 如果要把复用做成可靠能力，可评估把每账号缓存随日量放大（或只缓存“尚无 pending 的行”），但必须压测 `pruneBillingLedgerTx` 的窗口函数成本；这不影响本方案的主路径。

---

## 3. 新方案

### 3.1 任务粒度与迁移

- 新身份：**`(account_id, day, scope=all)`**（建议保留业务日维度；一个账号一天一个任务）。
  - 如果还想进一步合并成“每账号一个任务”，可后续用滚动 2 日窗口实现；但会涉及跨日 checkpoint/校验，优先级低，不建议第一步就做。
- **决定：新增 `billing_day_tasks` 表**（账号日任务，列同现有任务但去掉 `model`）；worker 通过开关切到新表。旧的 `billing_tasks` 保留只读/回滚一段时间，不再被调度；稳定后再清理。这样不改旧表主键、不用 `model='*'` 这种隐式哨兵，也方便回滚。（`scope` 列方案也考虑过，但要重建旧表主键，风险更高，不选。）
- 迁移：
  - 为有 pending/进行中轮次/未回写探测事件的账号日创建账号级任务；旧模型级任务标记退役或删除，避免同一账号被扫两遍；
  - 账号级任务可以新建基线（page=1、无 checkpoint、next_at=now）先扫一轮，或从旧任务 checkpoint 推导；**pending/ledger/matches 一律不动**；
  - `usage_read_telemetry`、`billing/backfill-detail`、前端回写面板、`billing_reads` 展示都按账号级任务调整：`model` 字段显示“全部模型”或改按账号/日聚合；依赖 `LOWER(model)` 的 eligibility/报表匹配要改；
  - 探测事件合并进账号级任务；未回写探测事件的 eligibility 按账号/日/模型行判断，不再按模型建任务。
- 文档：FR-BILL-001/002/003/004/005/011/012/018、10 表结构、11 矩阵、新 DEC。

### 3.2 上游查询与严格校验

- 查询：`GET /api/v1/usage?page&page_size&sort_by=created_at&sort_order=desc&start_date=day&end_date=day&timezone=<业务时区>`，**不带 `model`**。
- 解析（新的“多模型页”）：
  - 页几何 `total/page/page_size` 与 `len(records)` 校验照旧；
  - 行级校验：`id>0`、`created_at` 可解析、`billingDay(created_at)==day`、页内 ID 唯一、全页严格 `(created_at,id)` 倒序；
  - **去掉 `row.model == 任务 model` 的强校验**；改为 `model` 非空、长度/字符合理、归一化为小写存储；
  - 行可以来自不同模型；cache/match 仍按 `(账号, request_id, model)`。
- 缓存：账号级 `billing_ledger` 对所有 `client:` 行存储（含不同模型）；匹配成功删除/按 TTL 裁剪；`billing_pending.model` 仍为小写规范键，`billing_matches`/金额/`token_log_rates` 语义不变。
- 匹配：现有 `matchBillingCacheTx` 的 join 条件已经是按账号 + upstream_id + model；不需要改成“跨模型匹配”。**“复用”是共享账号缓存，不是跨模型错配**。
- 探测：`matchProbeBillingTx` 按账号 + `client:`+external_id；账号级扫描自然覆盖；不需要按模型任务。

### 3.3 调度：只扫有活干的账号日

- `eligible`：
  - 账号日任务处于进行中（`page>1`/`head_id<>0`）**且**仍有 pending/未回写探测，或
  - 该 `(账号, 日)` 存在 `billing_pending.status='pending'`（任意模型；任务日 = pending 开始日或结束日，见 3.9），或
  - 存在未回写探测事件（`cost_source='' AND external_id<>''`，账号/日范围）；
  - **不再仅凭 `active_until > now` 入选**。
- **pending 清零立即暂停深扫**（包括在途轮次）：没有 pending/未回写探测时，不再为了让旧轮次“扫完/推进 checkpoint”继续读；保留或按规则重置游标，等新 pending 再醒。没有 pending/探测的账号日（包括刚全部回写完成的）**进入休眠**（不是删除、也不是“这一天关闭”），不再等 `active_until` 的 24 小时窗口自然过期；当天后来的新请求会重新播种并唤醒它。完整性由低频巡检/日终 grace 处理，不靠空跑旧 checkpoint。
- 新 pending 唤醒：`ensureBillingTaskTx` 对本账号日的空闲任务把 `next_at` 提前到 `min(next_at, now+FirstReadDelay)`；进行中的轮次不打断。
- 优先级：有待回写的账号日 > 仅在途 > 仅探测；同层按 `next_at`/账号轮转。
- 旧 pending 保护：一整轮完成后仍有超过阈值（如 2 小时）的 pending → 告警并降低优先级/降频，不无限占用；`no_progress_reads ≥ 3` → `stalled` 告警。
- 空闲账号日：不参与常规调度；保留极低频完整性巡检（如 24h 一次、仅无积压时）或人工触发。
- 结果：事故时 **219 个任务候选 → 约 1 个待回写账号日 + 8 个在途轮次**。

### 3.4 账号级头部探测（新请求时效）

- **只读 page 1 是不够的（v5 早期的一个漏洞）**：并发高时，一个 pending 的 usage 行可能被新记录从 page 1 推到 page 3/4；只探 page 1 永远看不到它（只能等深扫）。所以要从“固定 page 1”改成**自适应头部窗口 page 1..H**：
  - 对“有近期 pending”的账号日（例如 `queued_at` 在最近 10 分钟内；更老的交给深扫），按最新页顺序读 `page 1..H`；不带 `model`，返回该账号全部模型；
- **H 的确定**：逐页读，直到满足任一：① 该账号日所有“头部目标 pending”（`queued_at` 在最近 10 分钟内）都已匹配；② 当前页最老一行的 `created_at` 早于最老目标 pending 的 **`queued_at` 减 5 分钟余量**；③ 达到 `H_max`（决定取 **10 页**，按预算与压测微调）。**不能拿 `started_at` 当目标时间**：源码里 `usage_logs.created_at` 是落账时 `time.Now()`（`gateway_usage_billing.go:1622`），长请求的 started 可能比落账早很久，会把 H 拉得过大；用 `queued_at`（播种时刻，晚于请求结束）减余量既能覆盖异步落账早于播种的情况，也不会被长请求起点拖长。满足 ② 说明目标行一定在已读页内或更靠前；行被新数据推深时继续多读一页即可；
  - 峰值 29 条/分钟、60~90 秒一次：page_size 100 时 H≈1；突发到 150 条/分钟、90 秒约 225 条 → H≈3；page 3/4 的 target 会被 H≥4 覆盖。page_size 50 时 H 相应翻倍；
- 若 `H` 需要超过 `H_max=10`（例如老 pending 在很深页、或积压），**不要无限加长头部探测**：这部分交给深扫，并在指标里区分“头部探测命中 / 交给深扫”；
  - 只做缓存 + 匹配，**不推进深扫的 page/checkpoint/tail**（新增“只匹配不改游标”的持久层入口，不要复用会改游标的 `ApplyBillingPage`）；
  - 优先于深扫；命中后按账号缓存幂等匹配，重复行不重复写 `matched`/`token_log_rates`；
  - 没有 pending 的账号日不做头部探测。
- 这覆盖“模型 B 新请求”：B 完成 → pending 出现 → 下一次账号级头部窗口即可看到，不需要按模型单独探测；被推到 page 3/4 的也不漏。
- 仍受用户 Heavy 60 次/分钟限制；头部探测页数要计入预算（H=1~4 页/次 × 60~90s + 深扫 6 页/分钟），高并发时优先保头部，深扫节流；超过限额时按 429 退避。

### 3.5 深扫（积压/历史）

- 账号级深扫，页大小保持 50/100；`page_size=100` 时：
  - 1 万行/天 = 100 页；热点独占（约 1 页/10 秒）≈ 17 分钟一轮；
  - 6,500 条 pending = 65 页 ≈ 11 分钟清空（50 行/页则约 22 分钟）。
- **深扫只在仍有 pending/未回写探测时继续**；pending 清零即暂停，不为“完成旧轮次”空扫到旧 checkpoint（否则今天新任务只命中前几页，却还要把 100 页全扫完）。新 pending 先由头部窗口匹配，必要时重新开始/恢复深扫。
- 不负责新请求时效（由 3.4 负责）；轮间隔保持 300s 或自动；不要用 30s 提速。
- 账号级深扫会读到当前没有 pending 的模型行（预取/缓存），这是为减少任务数、便于复用的代价；`billing_ledger` 命中即删、未命中按 TTL/上限裁剪。
- 可选：若压测显示 17 分钟一轮仍过慢，在待回写驱动后把 tick 从 10s 降到 2~3s（需守住 Heavy 60/min 与全局单并发）；不是必须，先做头部探测。

### 3.6 播种竞态修复与巡检（P0）

“按账号/待回写驱动”成立的前提是 pending 不漏；如果漏播种，账号日看起来没活，永远不会被扫。必须同时修：

- `SeedBillingPending` 游标只按**同一只读快照**中实际检查过的最大 attempt id 推进；去掉提交后重新 `SELECT MAX(id)` 回写（`billing_collect.go:483-498`、`:320-331`）；无候选时只到快照水位或原地不动。
- 漏播种巡检（5~10 分钟）：`p.request_id IS NULL AND a.id <= seed_cursor` 的成功尝试；>0 持续 2 分钟 → 告警并自动回拨到 `MIN(a.id)-1`（有界、幂等、每窗口最多一次）；自动为主，人工可用程序内/运维命令触发。
- 回归测试：候选 SELECT 后、提交前插入并完成 attempt → 不漏单、cursor 不跳过。

### 3.7 告警/观测

- `oldestNormalPendingMinutes > 5` 持续 3 分钟；`stalled` 且有 pending；漏播种 >0 持续 2 分钟；旧 pending 超 2 小时未消化；头部探测空结果连续失败。
- 指标：账号日 pending 数/最老年龄/当前页/最近读取份额/头部探测命中和空结果/每账号缓存行数与被换出数（缓存复用有效性）/eligible 任务数。
- 运维页展示账号级任务（全部模型）而不是 219 个模型任务；可解释“为什么没被调度”。

### 3.8 任务生命周期：当前不会自删，v5 要补清理（回答“会不会自己删、还会不会竞争”）

**当前代码行为（现场代码，尚未改造前）：**

- `billing_tasks` 任务行**不会因为“某天的日志全部回写完成”自动删除**。`CleanupBilling` 只裁 `billing_ledger` 和 `billing_reads`，不碰 `billing_tasks`（`billing_collect.go:1638-1650`）。
- 唯一的自动删除路径是**更换管理凭证/身份变化**：`DetachAccountBilling` 把未完成 pending 置 `detached`，并删除该账号的 `billing_ledger`、`billing_tasks`（`billing_epoch.go:42-77`；`management.go:849` 调用）。
- 任务是否参与调度，不看“是否完成”，看 due 查询的 eligibility（`billing_due_fair.go:21-49`）：启用中的站点/账号、`next_at<=now`，且满足以下任一：
  1. `active_until > now`；
  2. `page>1` 或 `head_id<>0`（在途轮次）；
  3. 该 `(账号, 模型)` 仍有 `status='pending'` 且 `day` 等于任务日或前一天。
- 其中 `active_until` 在播种时设为“当时 + 24h”（`billing_collect.go:345`，`ensureBillingTaskTx` 冲突时取 MAX）。**所以：**
  - **刚全部回写完成的当天任务**：pending 没了，但 `active_until` 还没过 → **仍 eligible、仍会继续被轮询**，直到最后一次播种后 24 小时。
  - **一天前的任务**：如果它的 `active_until` 还在未来，仍可能参与；过期后若无 pending、无在途，就不 eligible，但**行仍然留在表里**。
  - **十天前的任务**：`active_until` 早已过期；pending 超过 7 天会被 `SeedBillingPending` 置为 `expired`（`billing_collect.go:230-240`）；无在途时**不 eligible、不竞争**，但行仍在表里。
  - **例外**：如果旧任务卡在 `page>1`/`head_id<>0`（如 lookback 卡死），`page>1 OR head_id<>0` 无条件成立 → **即使 active_until 过期、没有 pending，也会一直 eligible、一直抢读口**。现有一次性迁移只修了一种 lookback 形状，没有通用的在途任务回收。
- `billing_tasks` 行数只增不减：每个 `(账号, 模型, 日)` 永远留一行，因此 219 只是当时的快照，长期会继续涨（即使旧行已不参与调度）。

**v5 要做的处理：**

1. **按 pending 驱动**（3.3）：已全部回写完成的账号日立即退出调度，不再等 24 小时 `active_until`。
2. **不给旧在途任务永久资格**：深扫在 pending 清零时暂停；无 pending/未回写探测的在途状态不再 eligible；长期未恢复的进入下面的回收（不再以 `active_until` 为依据）。
3. **在途僵尸回收（janitor）**：`page>1 OR head_id<>0` 且无 pending、无未回写探测、`active_until` 已过期超过阈值（如 1 小时）→ 自动重置为 `page=1,total=-1,head_time/head_id=''/0,tail_time/tail_id=''/0,lookback=0`（保留 checkpoint 或按规则清，需在 FR/DEC 定义），记录事件并告警；不再让它永久占读口。
4. **任务保留期清理**：`CleanupBilling` 增加删除条件：无 pending、无在途、无未回写探测、`active_until < now - N 天`（N 可配，建议 7~30 天；换绑仍按现有逻辑删除）→ 删除 `billing_tasks`（或归档）。有 pending 的任务永不删；在途的交给 janitor。
5. **观测**：新增 `eligibleTasks / dormantTasks / staleInProgressTasks / tasksDeleted` 指标；总览提示 `tasks` 表增长；告警旧在途僵尸。

这样：**“十天前已回写完成”的任务在现网已经不竞争（但仍占表行，v5 会清掉）；“昨天已回写完成”的任务在现网会继续竞争到 active_until 过期，v5 改成 pending 清零即退出；卡死的在途任务在现网会永久竞争，v5 必须回收。**

### 3.9 日期、跨天与日终（回答“今天没结束但 pending 清零 / 跨天怎么办”）

**先澄清**：3.3 的“pending 清零即退出调度”指任务**进入休眠**，不是删除任务，也不是把这一天标记为结束。

- **今天还没结束，pending 清零**：只要当天之后又有请求完成并播种出新的 pending，`ensureBillingTaskTx` 就会把同一账号日任务唤醒（`next_at` 提前、重新 eligible），头部探测/深扫恢复；当天未结束不影响。任务行保留，保留期清理只针对 `active_until < now - N 天` 且无 pending/在途/探测的旧任务，**当前日绝不会被清**。
- 为了防止“播种/上游落账延迟”造成的空窗，建议对**当前业务日**保留一个很轻的安全网：即使 pending 清零，也低频读一次 page 1（例如每 5~15 分钟，每账号日 1 页；8 账号约 32 页/小时），把可能先到的行放进账号缓存；或者用“未播种 attempt 巡检”触发。它不是主路径，成本很低。
- 只有新请求完成并被播种后才需要读；播种竞态修复 + 新 pending 唤醒保证不漏。

**跨天（请求开始日 ≠ 结束日）**：

- `billing_pending.day` 仍按**开始日**（`billingDay(started)`，`billing_collect.go:448`）；播种时为**开始日**和**结束日**各建一个账号日任务（现有逻辑 `billing_collect.go:469-478`，`finishedDay != day` 时再建），账号级化后保留这条逻辑。
- 现有到期资格用 `p.day IN (t.day, date(t.day,'-1 day'))`，能覆盖“开始日任务”和“次日结束任务”；但**超过 1 天的长请求**的结束日任务不满足该条件。v5 改为**显式关联**：在 `billing_pending` 增加 `finished_day`（或从 attempt 的 `finishedAt` 推导/维护关联），任务日 ∈ `{pending.day, pending.finished_day}` 即 eligible。这样任意长度的跨天请求都不会漏结束日任务。
- **头部探测/深扫必须对 pending 关联的两个日任务都运行**：usage 行通常在**结束日**才写入，开始日 page 1 看不到；只探测开始日会漏。结束日任务在 pending 期间一直 eligible，匹配成功后两个任务一起休眠。
- 7 天窗口、跨月/跨年、配置了夏令时的业务时区：统一用业务时区的日历日键（`bizclock.DayKey` / `billingDay`）和 calendar `date(day,'-1 day')`，不用 UTC 直接切日；补跨月/跨年/夏令时测试。

**日终收尾（不靠删除关日）**：

- 不设“到 00:00 就删任务/关日”。定义 day-closing：业务日结束、该账号日 **没有 pending、没有 started 在该日的 running/unseeded attempt** 之后，才算 closed；此前即使 pending 清零也保持可唤醒。
- 可设一个 grace（如 10~30 分钟，或直到在途请求完成）做最后一次 page 1 探测/必要的深扫，然后进入 dormant；保留期 N 天后由 `CleanupBilling` 删除（仍有 pending 的永不删）。
- 长请求跨午夜：完成时播种会建开始日/结束日两个任务，pending 唤醒它们；不需要在午夜前保持扫描。例如 23:59:59 开始、00:00:05 结束的请求：pending.day=day1，day1 和 day2 任务都 eligible，day2 的 page 1 读到行并匹配。
- 保留期清理与日期：`CleanupBilling` 只删 `active_until < now - N 天` 且无 pending（含跨天关联）、无在途、无未回写探测的任务；当前日、未来日、有待回写的日绝不删。若任务被删后又有迟到的 pending，`ensureBillingTaskTx` 会幂等重建。

### 3.10 还没考虑/必须正视的情况（并发、页码漂移、上游非事务分页、休眠 checkpoint、容量）

这一节是补漏；其中有些需要新 DEC/测试才能定稿。

1. **并发导致 pending 位置漂移（page 3/4）**
   - 当前深扫不记录“某个 pending 在第几页”；`billing_tasks.page` 是任务的下一页游标，不是 pending 的位置。每次读取一页，任何一页的行都会走 cache/match；所以 target 被新记录从 page 2 推到 page 3/4，只要读取速度 > 到达速度，继续读到 page 3/4 就会匹配。
   - `stalled`（整页都比 tail 新）时不丢行、`page++` 继续；`no_progress_reads` 告警；`total` 减少走 `drift` 重开。**不会因为页码漂移直接跳过目标，但也没有时延上界：新行到达快过读取时，target 永远追不上**（现场 10.5 分钟/页 vs 6~7 行/分钟，`no_progress=103`）。所以 3.4 的 page 1 头部探测必须升级为自适应 page 1..H；这是 v5 早期的一个漏洞。
   - **不要对同一深扫任务并发读多页**：OFFSET 读之间若有新行插入，页内容会重叠/漂移；同一账号日深扫保持单页串行。头部探测与深扫可并发（只读、幂等匹配、不改游标），但 SQLite 写入串行/事务重试。
   - 到达速率 > 该账号读取能力（page_size 100 × reads/min；受 Heavy 60/min 与 tick 限制）时，扫码无法保证 5 分钟；必须容量告警/提高 tick 到限额内/接受延迟，不能靠调大页（上限 100）。峰值 29 行/分钟远低于 6 页/分钟 × 100 = 600 行/分钟；突发要监控 arrival rows/min。
2. **上游 count/list 不是同一事务快照（新漏洞）**
   - sub2api 的 `listUsageLogsWithPagination` 先 `COUNT(*)` 再 `SELECT ... LIMIT/OFFSET`（`usage_log_repo_query.go:179-195`），两次查询之间可能有新写入；用户端点带 `UserID`，走精确 total（`shouldUseFastUsageLogTotal` 在 `UserID>0` 时为 false，`:171-177`）。
   - 高并发下同一响应可能 `total` 与 `items` 数量不一致；ModelHarbor 现有严格几何会判 `invalid_pagination`（当前 15 分钟级退避），让瞬时不一致变成“停摆”。
   - **决定**：头部探测只做行级校验，不要求 total 几何；深扫遇 `invalid_pagination` 先短重试（2~3 次、1~2 秒）；若仍不一致，按新 DEC/FR-BILL-004“并发近似页”规则：仅当**行级校验全部通过**时标 `approximate=true`，用返回行推进（满页不判 end，不以旧 total 截断），绝不丢行/伪造 total；并监控 `invalid_pagination` 率。不能静默放宽规格；非法行仍拒绝整页。
3. **休眠后旧 checkpoint 的长追赶**
   - pending 驱动会让无 pending 的任务长期休眠；唤醒时 checkpoint 可能很旧。深扫从 page 1 到旧 checkpoint 会读大量无 pending 的历史行（账号级全模型更多），白占读口。
   - **决定**：深扫下界改为“最老 pending 的时间/位置”（读到该位置且所有 pending 已匹配即可结束本轮）；休眠超 1 小时后先 checkpoint fast-forward（读 page 1 把 checkpoint 推进到当前 head，保留最近 pending 窗口）；完整性交给低频巡检。需要 FR/DEC。
4. **多个账号同时有 pending（全局容量）**
   - 219→16 只解决任务碎片；若 16 个账号日同时大量 pending，全局 `pageMu`/读口（15~18 页/分钟）+ 每用户 Heavy 60/min 仍是上限。要按“最老 pending / 积压量”排序，头部探测留预算、深扫分时；对“每个账号都 5 分钟”的承诺要说明可能不成立，按容量告警。
5. **探测事件与空闲完整性**
   - 探测匹配不在 `billing_pending`；必须把“未回写探测事件（账号日、`external_id<>''`、`cost_source=''`、时间窗内）”作为 eligible，并设时间上限/过期告警，不能无限占读口。低频完整性巡检只兜底，不替代 seed 修复。
6. **缓存复用不是正确性**
   - 账号级 `billing_ledger` 共享复用只在行存在、未过期、未被裁剪时成立（2000 行/2 MiB/账号、24h）；正确性来自 pending + seed 修复 + 巡检；head/深扫/巡检并发写 ledger/matches 要有事务/幂等/唯一约束测试（`billing_matches`/`token_log_rates` 不重复）。
7. **上游查询成本**
   - 账号级不带 `model`：用户用量查询走 user/created 索引，但 total 变大、深页 COUNT/OFFSET 可能更慢；需压测 20s 超时、8 MiB 上限、`elapsedMs`；混合模型页要严格校验（模型为空/超长、时间越界拒绝整页）。每用户 Heavy 60/min 仍要守。
8. **进行中/未播种/日终**
   - 当前日 pending 清零→休眠，新 request 唤醒；当前日低频 page1；把 unseeded/running attempt 作为 day-closing 守卫；跨天/多日 `finished_day`；零点不删；保留期。长流式请求完成时才播种，完成前可休眠、完成后唤醒；不因日结束删任务。
9. **失败/回滚/迁移**
   - head/深扫 429、SQLite busy、容器重启：状态持久化、退避、dead-man 告警；不要出现 head 失败导致任务掉出调度。账号级迁移失败可回退旧模型任务；pending/ledger/matches 不动；migration guard。
10. **验收缺口（必须补）**
   - 突发并发下 pending 在 page 3/4 的头部窗口命中；`H=4+`；到达 > 容量时的告警；count/list 不一致的短重试/近似页；休眠旧 checkpoint 不白扫；多账号 pending 的全局容量；跨天/多日；探测事件；缓存复用与并发幂等。
11. **上游 usage_logs 可能被清理/删除**
    - sub2api 有 `usage_cleanup` 服务，管理员可建任务按时间/用户/Key 条件 `DELETE FROM usage_logs`（`usage_cleanup_repo.go:300-305`）；默认服务启用（`config.go:2565-2569`），是否建任务由上游管理员决定，普通用户无法控制。若某 pending 对应的行被删，它永远匹配不到。
    - 处理：pending 仍按 7 天窗口过期；`unmatchable/expired` 计数与告警；提醒上游不要清理 7 天内数据；扫描中遇 total 减少走 `drift`；无法在客户端恢复被删行，必须让用户/上游知道这是数据源缺失。上游 `usage_logs.created_at` 是落账插入时刻（`gateway_usage_billing.go:1622`、`usage_log_repo_insert.go:1271-1273`），不是请求开始时间——头部窗口用 `queued_at` 而不是 `started_at`，也用于跨天归属判断。

---

## 4. 改动清单与优先级

### P0（ModelHarbor 侧，先做）

| # | 改动 | 主要文件 | 验收 |
|---|---|---|---|
| P0-1 | **新增 `billing_day_tasks` 账号日任务表**并切换 worker；迁移/退役模型任务；探测任务合并 | `billing_collect.go`、新表 schema/迁移、`billing_due_fair.go`、`probe_billing.go`、telemetry/UI | 219→最多 16；旧任务退役后不重复扫描；pending/ledger/matches 不动；旧表可回滚 |
| P0-2 | 查询省略 `model`；多模型页解析（去模型等值校验，保留严格顺序/日/ID/几何）；账号缓存 + 按模型匹配 | `platform/usage.go`、`persistence/billing_collect.go`、`billing_ledger`/`matchBillingCacheTx` | 混合模型页通过；错配为 0；缓存/金额/倍率语义不变 |
| P0-3 | 到期资格按 pending（任意模型）/探测/“在途且有 pending 或探测”驱动；**pending 清零即暂停深扫**；pending 关联开始日+结束日（3.9）；去 active_until 单独入选；新 pending 唤醒；旧 pending 降级；当日安全探测 | `billing_due_fair.go`、`ensureBillingTaskTx`、`worker.go`、`billing_pending.finished_day` | 事故场景只调度账号 2 日 02 + 在途；已回写完成任务立即停读/不跑完旧轮次；空闲账号日不读；跨天/多日请求不漏结束日；无饿死 |
| P0-4 | 账号级头部探测升级为**自适应 page 1..H**（全模型，不改深扫游标，60~90s，优先，H_max）；覆盖被并发推到 page 3/4 的 pending | `internal/billing`、`internal/persistence`、`platform/usage.go` | 新请求 1~2 分钟命中；page 3/4 命中；重复匹配 0；深扫不受影响；H 超限交深扫 |
| P0-5 | 修 `SeedBillingPending` 竞态 + 巡检/自动回拨 | `billing_collect.go:249-260,266-286,320-331,483-498` | 并发不丢；注入 64 条自动补齐 |
| P0-6 | 任务保留期清理（决定：无 pending/在途/探测且 `active_until < now-7天` 删除）+ 在途僵尸 janitor（`active_until < now-1h`）+ 日终收尾/grace（3.9） | `billing_collect.go`（`CleanupBilling`）、`billing_epoch.go`、worker/迁移、telemetry/UI | 已回写旧任务退出并最终删除；旧在途僵尸自动回收；跨天日终不早删；表不无限增长 |
| P0-7 | 并发分页容错（决定）：`invalid_pagination` 先短重试 2~3 次（1~2s）；头部探测只做行级校验（不要求 total 几何）；深扫在行级全部通过时允许“并发近似页”`approximate=true`、不以 total 判 end；按新 DEC/FR-BILL-004 执行；监控 invalid_pagination 率 | `platform/usage.go`、`billing_collect.go`、worker、观测 | count/list 不一致时不直接停 15 分钟；不丢行；近似页有 DEC/测试；仍拒绝非法行 |
| P0-8 | 休眠 checkpoint fast-forward / 深扫下界按最老 pending + 全局容量告警（3.10） | `billing_collect.go`、`billing_due_fair.go`、worker、观测 | 苏醒不白扫旧 checkpoint；多账号 pending 有容量告警/分时 |
| P0-9 | 告警/观测/文档：新 DEC、FR-BILL-001/002/003/004/005/011/012/018、10、11 | `docs/` | `check-spec` 通过；回归测试 |

### P1（可选）

- 若要把“复用”做成可靠保证：评估提高每账号 `billing_ledger` 容量 / 只缓存尚无 pending 的行 / 按账号日量自适应；`pruneBillingLedgerTx` 压测。
- “每账号一个任务”的滚动窗口（跨日 checkpoint）；或账号级与模型级混合（超大账号按模型）。
- tick 2~3s 压测、自动调参；完整性巡检；更细的运维诊断。
- 未来若上游愿意给普通用户开放 `request_id` 查询，可作为进一步优化；本方案不依赖。

**不做的**：不改页大小/响应上限/缓存上限（保持 ≤100）；不调用 admin；不改上游；不使用管理员凭证。

---

## 5. 验收

### 5.1 场景

- 219 个旧模型任务（账号 2 占 4）；合并后最多 16 个账号日；热点账号 2 的 `2027-01-02` 日约 1 万行（所有模型合计），峰值 29 行/分钟；页大小 50（或 100）；轮间隔 300s；无大页。
- 旧实现：热点 10.5 分钟/页、`no_progress_reads` 增长、pending 增长。
- 新实现：
  - 日程只调度账号 2 日 02（以及进行中的轮次）；账号 3/8 等无 pending 的账号日不读；
  - 账号级深扫覆盖所有模型：1 万行/100 行 ≈ 100 页；约 6 页/分钟 → 约 17 分钟一轮；6,500 条 pending ≈ 65 页 ≈ 11 分钟；
  - 新请求（任意模型）经账号级头部探测在 ≤60~90s 内命中；p95 ≤5 分钟；
  - 模型 B 的 pending 若在账号扫描时已存在/稍后播种，由账号缓存直接匹配；扫描之后新发生的模型 B 请求由下一次头部探测/深扫匹配（不依赖旧页）；
  - 全账号任务均不带 `model` 查询参数，不请求 >100 的 `page_size`；
  - 无 admin 调用；无上游序列化错误；漏播种巡检 0；注入 64 条自动补齐。
  - 生命周期：**昨天已全部回写完成**的任务在 pending 清零后立即不在 eligible；**十天前**已回写完成的任务不 eligible 且被保留期清理删除；**卡在 page>1/head_id<>0 的旧在途任务**被 janitor 重置并告警，不再永久占读口；`billing_tasks` 行数不再无限增长。
  - 当前日：**今天未结束但 pending 清零** → 任务休眠但不删除；新请求播种后同一账号日任务被唤醒；当前日不会被保留期清理。
  - 跨天：23:59:59 开始、00:00:05 结束的请求 → pending.day=开始日，开始日/结束日两个账号日任务都 eligible，结束日 page 1 命中；多日请求用 `pending.finished_day` 关联，不漏结束日；跨月/跨年/夏令时用业务时区日键。
  - 日终：不靠零点删除关日；grace 结束且无 pending、无 started 在该日的 running/unseeded attempt 才算 closed；保留期 N 天后才清理。
  - 高并发：突发到达使某个 pending 落到 page 3/4 时，头部窗口 H≥4 读到并匹配；若 H 超过 H_max，指标标记“交深扫”；目标被持续推深时按 3.10 的容量/重试规则处理；同一深扫任务不并发读多页。
  - 分页一致：制造 count/list 不一致（total 比 items 少/多）时，头部探测仍能按行匹配；深扫短重试/近似页规则不丢行、不伪造 total；`invalid_pagination` 不直接导致 15 分钟停摆。
  - 休眠苏醒：旧 checkpoint 很老时，深扫不会无界扫无 pending 历史（fast-forward/最老 pending 下界）；多账号同时 pending 时有全局容量告警。

### 5.2 指标

| 指标 | 目标 |
|---|---|
| 任务候选数 | ≤ 账号数 × 活跃业务日；本场景约 16，实际调度 1 + 在途 |
| 正常 pending 最老年龄 | ≤300s（超阈值告警/自动止损） |
| 峰值 29 条/分钟 | 热点账号 pending 不持续增长；深扫完成 |
| `no_progress_reads` | 无 `stalled` >10 分钟；不出现 100+ |
| 漏播种 | 0；出现自动补 |
| 头部探测 | p95 ≤5 分钟（含 90s 首读） |
| 页大小 | 始终 ≤100 |
| 已回写完成任务 | pending 清零即退出调度（不等 active_until）；保留期后被清理 |
| 旧在途僵尸 | 无 pending/探测且 active_until 过期超过阈值 → 回收/告警 |
| 任务表规模 | 不再随天数无限增长（保留期清理） |
| 当前日/跨天 | 当前日 pending 清零仅休眠、可被新 pending 唤醒；跨天开始/结束日任务均能匹配；零点不删任务 |
| 上游限流 | 单用户 Heavy 60/min 不被打满 |
| 下游请求 | p95 不退化 |

---

## 6. 反模式

- ❌ 按账号扫却仍保留 219 个按模型任务，或每个模型任务都不带 `model` 过滤（同一账号数据被重复扫 219 遍）。
- ❌ 把 `page_size` 调到 500/1000：已实测上游/JSON 序列化报错；页大小 ≤100。
- ❌ 用 admin 端点/管理 Key/管理员 JWT：普通用户权限不允许。
- ❌ 认为“未来模型 B 请求”能从旧扫描页复用——它的 usage 行在扫描时还不存在；要靠后续账号级头部探测/深扫。
- ❌ 跨模型匹配（用模型 A 的行去匹配模型 B 的 pending）——匹配键仍含 model；复用是共享账号缓存，不是错配。
- ❌ 只把 round interval 从 300s 调到 30s 提速；只会增加空闲扫描。
- ❌ 只修参数不修播种竞态——pending 驱动/账号级聚合下漏单会更隐蔽。
- ❌ 在转发请求路径同步查上游——违反“请求路径零联网”。
- ❌ 认为“任务回写完成会自动删除”或“旧任务不会再竞争”：当前不会删；昨天完成任务在 `active_until` 到期前仍可能参与，卡住的在途任务会永久参与；v5 必须做 3.8 的清理与回收。

---

## 7. 源码依据

- 任务主键/创建：`internal/persistence/schema.go`（`billing_tasks` 主键 `(account_id, model, day)`）、`billing_collect.go:532-566`（`ensureBillingTaskTx`）；探测任务 `probe_billing.go`。
- 到期资格/排序：`internal/persistence/billing_due_fair.go:21-49`（`active_until > now OR page>1 OR head_id<>0 OR EXISTS(pending)`；`ORDER BY next_at`）。
- 账本缓存/匹配：`billing_collect.go:47-50`（TTL/上限）、`:1653-1695`（裁剪）、`:1366-1409`（`cacheBillingRecordTx`，按 `client:` 缓存）、`:1412-1546`（`matchBillingCacheTx`，匹配键含 `model`）。
- 头部探测/深扫/游标：`billing_collect.go:1107-1364`（`ApplyBillingPage` 改游标；头部探测不能用它）、`:1239,1276`；`worker.go:38,41,174-175,273-341,564-572`。
- 播种：`billing_collect.go:229-499`；竞态 `:320-331`、`:483-498`；attempt 插入 `gateway/relay.go:1262-1274`、`request.go:50-57`。
- 目标延迟：`report_common.go:33-34`。
- 任务生命周期：`billing_collect.go:1638-1650`（`CleanupBilling` 只清理 ledger/reads，不删 tasks）；`:345`（`active_until = now + 24h`）；`:230-240`（pending 7 天过期）；`billing_epoch.go:42-77` + `management.go:849`（换绑时删除该账号 ledger/tasks）；`billing_due_fair.go:21-49`（`active_until`/在途/pending 的 eligible 条件）。
- 日期/跨天：`billing_collect.go:448`（pending.day = 开始日 `billingDay(started)`）、`:469-478`（开始日任务 + 结束日任务，`finishedDay != day` 时再建）；`billing_due_fair.go:34`（`p.day IN (t.day, date(t.day,'-1 day'))`，仅覆盖次日结束，多日需 `finished_day` 显式关联）；`report_common.go:33-34`（业务日/目标延迟）。
- 并发分页：`E:\code\sub2api-main\backend\internal\repository\usage_log_repo_query.go:179-195`（`COUNT(*)` 与 `SELECT ... OFFSET` 分开，非同一事务快照）；`:171-177`（`UserID>0` 时不用 fast total，用户端点走精确 count）；`usage_handler.go:272-292`（用户列表走 `ListWithFilters`）。
- 落账时间/清理：`gateway_usage_billing.go:1622`（`CreatedAt: time.Now()`）；`usage_log_repo_insert.go:1271-1273`（零值补 `time.Now()`）；`usage_cleanup_repo.go:300-305`（`DELETE FROM usage_logs`）；`config.go:2565-2569`（`usage_cleanup` 默认启用，10s worker）。
- 普通用户用量 API 不传 model 即不过滤：`E:\code\sub2api-main\backend\internal\handler\usage_handler.go:248`（`Model: strings.TrimSpace(c.Query("model"))`）、`repository/usage_log_repo.go:105`（model 为空直接跳过条件）；用户路由 `routes/user.go:106-109`（Heavy 60/min）；`panel_rate_limit.go:65-67`。
- 普通用户无 `request_id` 过滤：`handler/usage_handler.go:107-260`（无 RequestID）；admin 才支持：`handler/admin/usage_handler.go:113,196`（本方案不使用）。
- `ParsePagination` 1000 只是解析上限：`pkg/response/response.go:178-196`（不使用大页）。

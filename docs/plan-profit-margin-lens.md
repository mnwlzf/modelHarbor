# 盈亏分析 Margin Lens V3 落地记录

- 日期：2026-12-22
- 状态：已在仓库实现并完成本地/隔离实例验证；**未部署线上服务器，未修改生产数据库/设置**。
- 设计来源：用户参考会话 `session-3ca5f042-195d-4010-aa8c-8429b12b5d28` 最终选定的方案3 V3，产物在 `mockups/profit-redesign-v1/option-c.html` 与同目录 README。该目录是设计依据，不进入生产构建、不作为运行时数据源。
- 需求：FR-BILL-036（兼容报表与连接设置）、FR-BILL-044（确认毛利与成本证据）、FR-BILL-045（独立口径、Key 承接映射、全量目录）、FR-UI-027（设置只留数据库连接）、FR-UI-035（Margin Lens 页面）；决策 [DEC-039](decisions/DEC-039-盈亏分析改版为Margin-Lens与确认毛利口径.md)。

## 1. 生产文件地图

| 层 | 文件 | 作用 |
|---|---|---|
| 领域 | `internal/domain/profit.go`、`profit_margin.go` | `ProfitRules.keyAccounts`；Margin Lens 报表/目录/证据结构；`ProfitSettings` 只保留连接 |
| 持久层 | `internal/persistence/profit.go`、`profit_margin.go` | 连接与口径分开读写；`ProfitDownstreamKeys`；请求实扣/探测实计/未知/孤儿账本聚合（`big.Rat`） |
| 下游只读源 | `internal/profit/margin_source.go`、`source.go` | 按映射账号聚合 `usage_logs`；全量目录只读事务；最近 120 账号与精确 ID 查询；分阶段内部错误（不外泄数据库原文） |
| 管理 API | `internal/httpapi/billingapi/profit.go`、`profit_margin.go`、`billingapi.go` | `/profit/settings` 只写连接；`/profit/scope`；`/profit/margin`；`/profit/directory`；`/profit/accounts/{id}`；旧 `/profit` 保留兼容 |
| 前端数据 | `web/src/features/profit/profit-decimal.ts`、`profit-margin.ts`、`profit-utils.ts`、`web/src/api/{types,endpoints}.ts` | BigInt 十进制、草稿口径实时重算、连接表单工具与类型/请求 |
| 前端页面 | `web/src/features/profit/ProfitPage.tsx`、`ScopeDialog.tsx`、`ProfitPage.css`、`web/src/features/settings/ProfitSettingsCard.tsx` | 方案3 V3 页面/统计口径弹窗/主题令牌样式；设置页只保留数据库字段 |
| i18n | `web/src/locales/{zh-CN,en-US}/profit.json` | 中英文 key 对齐；错误码词典未变（无新稳定错误码） |
| 测试 | `internal/httpapi/billingapi/profit_test.go`、`web/tests/profit.test.ts` | 后端精确算术/端点契约；前端 BigInt/草稿重算/未知/连接表单 |

## 2. 口径与行为

- **设置分离**：`GET/PUT /profit/settings` 只含 `configured,connection`，PUT 只接受连接/清空/旧 `dsn`，携带规则字段被严格解码器拒绝为 400。保存连接不改 `profit.rules`；保存口径不改 `profit.dsn`。
- **规则持久化**：`profit.rules` JSON 增 `keyAccounts[]`；无需迁移，旧值读出 `[]`。ID 正 bigint 字符串去重；单账号只能归一个 Key；同 Key 可归多个账号（含历史已删除）。
- **收入**：只读下游 `public.usage_logs`，条件 `created_at` 半开窗口 + 映射账号集合；按业务日/账号/分组/用户/模型聚合，`actual_cost` 全非空才求和，否则该聚合 `amountUsd=null`。下游账号名称关联 `accounts`。
- **成本**：请求来自 `billing_pending`（matched+actual 且金额有效），孤儿行保留；未播种已发送/运行尝试为未知；探测来自 `model_pool_probe_events`实计/未计价。已确认成本 = 请求已确认实扣 + 探测实计；未知仅计数，不进入金额。
- **展示**：顶部四格是全站合计。Key 台账/模型矩阵使用各自直接请求成本，展示探测为未分摊池并给出对账行。没有映射的 Key 实收/毛利 `—`，直接成本仍计入。下游有收入但本地完全无成本证据的模型成本/毛利 `—`。
- **草稿**：前端只重算收入/排除；整组未计入、整组排除、组内用户排除互斥。成本固定。保存后重读报表。承接映射草稿保存后才重新归因（界面标注），避免旧报表行不完整造成误读。
- **目录**：一个只读可重复读事务读取全部可用分组/用户（真实只读验证 30/209）、关联键集合；`accounts` 按 id 倒序预取最近 120（含已删除标签），更早按完整 ID 精确查询。不读取任何密码哈希、TOTP、API Key 明文或凭证；返回给已鉴权管理员的用户显示名/邮箱仅用于选择器。

## 3. 验证证据

### 3.1 Go

```
go test ./internal/profit ./internal/persistence ./internal/httpapi/billingapi -count=1
ok modelharbor/internal/profit       ~4s
ok modelharbor/internal/persistence  ~37s
ok modelharbor/internal/httpapi/billingapi ~8s
```

- `TestProfitMarginConfirmedArithmeticAndEvidence`：0.8 归因实收、排除 14.35（整组 13.1 + 用户 1.25）、直接实扣 0.42 + 探测 0.05 = 已确认成本 0.47、确认毛利 0.33；追加未知成本不改变已确认额只增未知计数；未知收入使收入/毛利 `null` 而成本仍已知；被排除未知只影响排除金额。
- `TestProfitMarginEndpointStatuses`：unconfigured → scope_required → mapping_required，未配置/未映射不联网；旧报表测试继续通过；设置/口径分离与账号唯一映射校验。
- 真实下游只读探针（临时测试，不提交配置）：`LoadMarginRevenue` 成功返回映射账号聚合（26 行，三账号标签真实）；`LoadDirectory` 成功返回 30 分组/209 用户/120 最近账号/关联集合；`LoadAccount` 精确查到 31752/31748(已删除)/31747 与不存在 ID 返回 nil。只读事务，无任何下游写操作。

### 3.2 前端

```
cd web && npm run check   # typecheck + i18n:check + ui:check + theme:check + lint:web + node:test
# 合并 origin/main 后 321 tests / 321 pass；i18n、UI 17 routes / 17 page files、theme、lint OK
npm run build             # exit 0，ProfitPage chunk 正常产出
```

`web/tests/profit.test.ts` 4 项：十进制定点（含 20 位小数、负数四舍五入、未知 `—`、连接字段不发送空密码）、规则等价（不计顺序）、Margin Lens 草稿（排除只降收入成本固定、整组/用户不重复扣减、按 Key 视图、无成本证据模型不伪造零、未知收入不补 0）。

### 3.3 隔离实例浏览器 E2E（不是纯 mock）

- 构建真实 `harbormaster.exe`（嵌入新 `web/dist`），独立临时数据目录/端口，关闭后台 workers；本地账本夹具以 2026-12-22 只读采集到的真实聚合值构造（请求 matched/actual + 探测实计/未计价 + 历史无流量用户）；连接指向生产下游只读库。没有写生产 SQLite/Sub2API。
- Headless Microsoft Edge（CDP）最终 **53/53 断言通过，0 未捕获 JS 异常**；可读报告在 `design/profit-margin-v3/e2e-report.json`，截图同目录。
- 关键实测：
  - 页面总览与浏览器实际收到的 `/profit/margin` 响应经同一精确算法重算一致：验证日确认毛利约 `$9.7075`、归因实收 `$13.2108`（实时生产收入随流量继续变化，证据文件是截图时点）：已确认成本 `$3.5033`（请求 `$3.1610` + 探测 `$0.3423`，因业务日边界仅含部分探测），证据确认 2,368 / 未知 2,029 / 覆盖 53.85%。
  - 三条本地 Key 全部显示（含第三条订阅独享 Key 与真实承接账号 31753）；证据站点占比 36.8+36.4+14.2+12.5≈100% 且按成本降序。
  - 点 OpenAI Key → 模型矩阵从 8 行收窄 7 行；用户 Tab 8 位用户。排除 `ysy #21`：全站确认毛利下降到 `$6.6415`，自开发-openai Key 毛利 `$2.5334→−$0.5327`，成本仍 `$3.5033`；抽屉规则清单同步 `ysy #21 ∈ 稳定分组 #12`。
  - 重置 → 全量目录：计入 5 组/目录 30 组；加零流量 `GPT画图专用 #23` 不改变金额，再移除；用户选择器 209 人全部可选，搜邮箱选 `injer9246@wshu.net #20`：关系纯目录、影响 `−$0.0000`，添加后规则标注「规则已预置…」，金额不变；保存 `/profit/scope` 后仅 `excludedUsers=[{groupId:"12",userId:"20"}]` 持久化，重载仍在，移除再保存清理成功。
  - Key 承接选择器预取 30 条可见最近账号（含 31748 已删除标记），输入完整旧账号 ID `25274` 精确查询出 `magic-ccmax20`，映射为草稿 chips 时不改变已确认数字，移除恢复三条保存映射。
  - 设置页签只显示主机/端口/库名/用户名/密码/SSL/超时字段及清除连接，0 个 textarea、无分组/用户规则输入，并提示口径已迁至盈亏页；`/profit/settings` 响应键仅 `configured,connection`。
  - 1600/1440/1280/1024/768 宽度 `document.documentElement.scrollWidth==innerWidth`，根容器无横向溢出；内部宽表/Key 列表各自滚动。

## 4. 合并与推送

- 功能提交先在旧分支提交，再移植到已快进到 `origin/main` 的本地 `main`（等价于合并远程最新代码）；冲突仅在文档的版本号/变更记录/决策编号：远程已占用 DEC-037（站点表格）与 DEC-038（路由塔台重编号），本功能决策改用 **DEC-039** 并保留远程全部条目。
- 合并后最终验证：`go test ./internal/profit ./internal/persistence ./internal/httpapi/billingapi -count=1` 通过、`go vet` 同三包通过、`go build ./...` exit 0、`gofmt` clean；`npm --prefix web run check` **321/321**、`npm --prefix web run build` exit 0；`check-spec --strict --code internal` 与 `--code web/src` 均通过。

## 5. 已知边界 / 后续

- 尚未构建镜像、未部署线上、未在线上保存口径或映射；上线后管理员需在 `/profit` 的统计口径弹窗保存实际计入分组和 Key↔承接账号映射。当前只读观察到的自然映射（仅作部署后核对参考，不在代码中硬编码）：Key #1 `自开发-openai-0.14` → 账号 `31752`（历史 `31750`）；Key #2 `自开发-deepseek-0.1` → `31751`（历史 `31749`）；Key #3 `openai-订阅独享-0.26` → `31753`（历史 `31748`）。真实生产状态会变化，请以管理员在下游面板核对为准。
- 目录读取依赖下游只读账号对 `usage_logs/api_keys/user_allowed_groups/groups/users/accounts` 的 SELECT 权限；现有只读账号已实测满足。目录每次打开页面读取，暂未加服务端缓存；如线上延迟更高可后续单独优化/缓存（不得改变权限边界）。
- 映射草稿保存后重新归因是刻意限制；未映射 Key 的实收未知而非零；确认毛利不是最终利润，对账完成后可能变化。
- 仅影响 `/profit`、`/settings?tab=profit` 与对应 API；请求转发/路由/上游采集/其他报表无改动。

# 日志回填明细 · 三套 ModelHarbor 子页面方案

> 状态：**方案 01 已选定并正式落地（2026-12-21）**，正式路由 `/runtime/log-probe/backfill`。正式实现见 `web/src/features/log-probe/BackfillDetailPage.tsx` / `BackfillDetailPage.css` / `backfill-detail.ts`、`web/src/locales/{zh-CN,en-US}/backfillDetail.json`、`web/src/app/{App.tsx,AppShell.tsx,routes.ts,ui-kit.ts}` 与后端 `GET /api/v1/admin/billing/backfill-detail`（`internal/persistence/billing_backfill_detail.go` 等）。本目录保留三套设计原型、生成源、快照与评审说明；产品里只有方案 01 落地，02/03 未实现。评审原型不是产品导航。

## 正式实现（2026-12-21）

- **前端**：`/runtime/log-probe/backfill` 是「探测与观测 › 日志探针 › 回填明细」子页面，原生壳不变；入口在日志探针工具条「回填明细」和运行页「日志探针 → 回填明细」。页面读取 `GET /api/v1/admin/billing/backfill-detail`，30 秒自动刷新；页内筛选/选中为临时 state；列表/原因/游标/读取表全部由真实接口字段派生，空/错/加载/无数据状态齐全。
- **后端**：只读聚合接口返回 `enabled/freshness/generatedAt/pendingByModel/ledger/readTelemetry/scopes/reads`；scopes 增加 head/tail/checkpoint/lookback/readsInWindow，reads 最近 24h 最新 200 条，包含 outcome/readId/nextPage(nullable)/checkpointHit/approximate。`billing_read_telemetry` 幂等补 7 列并由 worker 提交/失败路径写入；不查上游、不写任务/账本/读取预算。旧行 `nextPage=null`，不伪造。
- **测试与规格**：`go test ./internal/... -count=1` 全绿（含 backend 新增 8 个测试）；`npm --prefix web run check` 全绿（159/159 tests、typecheck/i18n/ui/theme/lint）；`npm run build` 输出独立 `BackfillDetailPage` chunk；`node scripts/check-spec.mjs` 通过（426/426 覆盖）。规格新增 `FR-BILL-038` 与 `FR-UI-031`（合并主线后让号）；P2 空页/旧 tail 循环随后由主线 DEC-032 修复，原 GAP-66 已关闭，本页只读展示当前状态。
- **真实页面走查**：Vite dev + 系统 Chrome headless，在 1440×900 / 1920×1080 / 1280×900 打开真实 React 路由，`status` 与 `backfill-detail` 用 14:29:26 快照模拟响应。45 作用域/8 P2/17 未首读渲染正确；手输 `gpt-6.2-sol` 下拉过滤后点选、展开原始字段、复制摘要（剪贴板 333 字符）、刷新重新请求、明暗切换、en-US 通过；页面无横向/纵向滚动，console error/warning 和 pageerror 为 0。截图见 `shots/implemented-backfill-detail-{1440,1920,select,expanded,dark,en}.png`。

## 先看哪份

| 入口 | 内容 |
|---|---|
| [index.html](index.html) | 三套对比总览（评审页，不是站点页面） |
| [option-a.html](option-a.html) | **方案 01 · 分段调查台（已按 15:27 反馈修改）**：左队列 + 可输入/下拉筛选 + 右侧“先讲原因、再给证据”；建议先看 |
| [option-b.html](option-b.html) | **方案 02 · 链路诊断板**：读取 → 游标 → 回写三段信号 + 作用域表 + 详情抽屉 |
| [option-c.html](option-c.html) | **方案 03 · 读取事件流**：82 条页提交事件时间流 + 单事件检查器 |
| [shots/review-index.png](shots/review-index.png) | 评审总览整页截图（1440px 宽） |

三份方案都基于同一份真实快照、同一份生成源；任意一句结论都能在页面上点出对应作用域/事件/字段。**推荐先看 01**：它把「总体原因 → 风险队列 → 直白原因说明 → 游标/本次读取证据 → 原始读取字段」放在同一屏，最贴近“让我知道这块的详细情况”；02 更适合先对齐阻塞层级，03 更适合核对单次读取与重复节拍。

## 页面怎么挂在站点里

- 建议路由：`/runtime/log-probe/backfill`（日志探针下的只读子页面，不新增顶级导航）。
- 面包屑：`探测与观测 / 日志探针 / 回填明细`；侧栏菜单选中态仍是「探测与观测」。
- 页头提供「刷新快照」「复制诊断摘要」；原型里刷新只提示固定快照，正式接入后才会重新请求读侧接口。
- 44px 页头 / 紧凑密度对齐 `web/src/features/log-probe/LogProbePage.*` 与 `web/src/app/AppShell.tsx` 的壳结构；颜色全部来自 `web/theme-snapshot.json` 的 `harbor` 明暗 token。
- 三套都支持：状态筛选、搜索、选中作用域/事件、读取原始字段、复制、明暗切换、收起侧栏；方案 01 额外支持“手动输入 + 直接下拉选择作用域”（上下键、Enter、Esc、清空）；方案 02 额外有真实分页与抽屉，方案 03 额外有事件类型筛选、作用域下拉、同域事件跳转。

## 快照：它为什么值得做这张页

采集时间 **2026-12-21 14:29:26 Asia/Shanghai**（API 生成时刻）；游标字段来自 **14:28:43** 的只读数据库快照。实时值会继续变化，页面里所有相对时间都相对这个快照固定，避免把离线文件说成“现在”。

| 指标 | 快照值 |
|---|---:|
| 作用域 | **45** |
| P2 反复回读 | **8** |
| 到期未跑（页 1，上次读过） | **20** |
| 从未首读 | **17** |
| 待回写 / 最久等待 | **148 条 / 54 分钟**（目标延迟 300 秒） |
| 24h 页读取样本 / 失败 / P50 / P95 | **1,589 / 0 / 273 ms / 716 ms** |
| 24h 回写事件 / 最近回写 | **0 / —（未取到，不写成 0）** |
| 账本缓存行 / 冲突 / 过期 / 严格键可关联 pending | **1,773 / 0 / 0 / 0** |
| 近段已提交页读取事件 | **82**（80 条 P2，2 条 P1 命中检查点）；`nextPage` 全部为 2 |

事件窗：**14:26:11–14:29:22**，来自 `billing.page_committed`（82 条）。页读取遥测窗：**14:21:31–14:28:43**，180 条 `billing_read_telemetry` 行；页面上“`N 次读`”和“`N 次提交`”分别来自这两个窗口，不是同一个口径。

### 八个卡在 P2 的作用域

| 账号 / 站点 | 模型 | total | 读取窗行数 | 提交窗条数 | P2 是空页 | 最近读取 |
|---|---|---:|---:|---:|---|---|
| star-lc / star | `codex-auto-review` | 137 | 43 | 17 | 否 | 14:29:21 |
| star-lc / star | `deepseek-v4-pro-0813` | 28 | 1 | 3 | 是 | 14:29:12 |
| 折云-zf / 折云 | `gpt-5.6-luna` | 15 | 44 | 20 | 是 | 14:29:22 |
| magic-lc / magic | `gpt-5.6-sol` | 255 | 44 | 20 | 否 | 14:29:22 |
| 聪明-lc / 聪明 | `gpt-6-astra` | 2 | 14 | 6 | 是 | 14:29:21 |
| 聪明-lc / 聪明 | `gpt-6-sol` | 9 | 14 | 6 | 是 | 14:29:12 |
| 聪明-lc / 聪明 | `gpt-6.1-sol` | 37 | 13 | 5 | 是 | 14:28:51 |
| 聪明-lc / 聪明 | `gpt-6.2-sol` | 7 | 2 | 3 | 是 | 14:29:01 |

## 从快照读出的因果（未改代码，供后续单独立项确认）

1. 8 个 P2 作用域全部是 `lookback=1`、`checkpointHit=false`、`approximate=true`，`nextPage` 没有从 2 往前走过。
2. 6 个是**空页**：`total` 只有 2/7/9/15/28/37，P2 的起点偏移是 50，所以 `records=0`。页面把“空页”明确标出来，而不是只显示 `P2`。
3. 另外 2 个不是空页：`codex-auto-review`（137）和 `gpt-5.6-sol`（255）的 P2 每次读回 50 条；重读同一页按现状说明“没有行越过 tail（progressed=false）”。页面用 `H / C / T` 三个位置把 head、旧检查点、tail 放到同一条游标线上，能直接看到问题不在“读取报错”。
4. 事件窗里能看到两个新卡住的作用域：`gpt-6.2-sol` 于 14:27:04、`deepseek-v4-pro-0813` 于 14:28:15 在 **P1 命中旧检查点**，当时 `nextPage` 变 2、`scanCount` 仍为 1、`approximate=false`；之后 P2 的每次提交 `checkpointHit=false`、`nextPage=2`。方案 01/02 的“怎么进入 lookback 的”提示，以及方案 03 的 P1 命中筛选，就是为这条证据链做的。
5. 页面代码口径（只读对照，不是本次改动）：[`internal/persistence/billing_collect.go`](../../internal/persistence/billing_collect.go) 的 `ApplyBillingPage` 在 `page > 1 && !progressed` 时把页码留在原页（约 1124–1127 行）；而本轮完成条件需要 `lookbackDone / hit / 无检查点到末页` 等分支（约 1129–1168 行）。当空页 `progressed=false`、又带着旧检查点处于 `lookback=1` 时，它会一直重试原页。**这是对现状的静态追踪，本目录没有修改采集逻辑、任务或数据库；修法需后续单独立项验证。**
6. 其他 37 个作用域（20 已读未续跑 + 17 从未首读）在快照里都没有新的读取事件；`读取失败 0` 的绿色信号不能覆盖这种“没有前进”的状态，所以三套页面都把 `pending / nextPage / 回写` 放到和读取失败同等显眼的位置。

## 三套方案怎么取舍

| 维度 | 01 分段调查台 | 02 链路诊断板 | 03 读取事件流 |
|---|---|---|---|
| 第一眼 | 总体原因、指标、风险队列；右侧先用中文说原因再给证据 | 三段信号：读取/游标/回写哪里停了 | 最近 82 条读取事件时间流 |
| 详情入口 | 右侧常驻；原因卡、游标与本次读取、逐页读取一次展开 | 表格行 → 右侧抽屉（Esc/遮罩） | 事件行 → 右侧检查器 |
| 最适合 | 值班逐个作用域深挖 | 先对齐阻塞层级再下钻 | 查单次读取/重复节拍/检查点命中前后 |
| 主要取舍 | 右侧信息更充足；较矮窗口里最近读取在卡片内滚动 | 看全量详情多一次点击 | 默认不展示全部作用域队列 |

### 方案 01 本轮修改（2026-12-21 15:27 反馈）

- **原因不再让人猜参数**：顶部告警直接写“P2 空转占住读取窗口，待回写被一起拖住”；右侧新增「原因说明」大卡，先用中文说清“空页为什么会被留在 P2 / 有 50 条为什么仍过不去”，再给 3 步因果（如 `P2 没有数据 → 回看要越过最旧位置 → 等不到就留在 P2`）和一句结论。`lookback / tail / nextPage / checkpointHit` 只作为步骤下的小字证据，并配中文解释；没有新读取/未续跑的作用域同样有“不是失败，是没轮到它”的直接文案。
- **右侧排版重做**：原来 4 个同权重的小参数卡改成“原因卡（全宽）→ 游标轨迹 + 最近一次读取结果（左右并排）→ 最近页读取（占满剩余高度）”。读取列表不再固定 148px 上限，底部内部滚动。
- **再次按“浪费区域”收紧（15:48 截图反馈）**：游标区底部新增“回看还没结束……”解释条，正好补满它与右侧读取卡片的约 30px 高度差；最近页读取改成**全宽 8 列数据表**（时间 / 页 / 读回·总数 / 耗时 / 结果 / readId / nextAt / 展开），列宽自适应铺满而不是把内容挤在左半边。1440×900 可见 4 行、1600×1000 可见 8 行、1920×1080 可见 11 行、2560×1200 可见 15 行，剩余在表内滚动；宽屏下不再出现整块底部空白。展开一行仍能看完整原始字段。
- **筛选区加可输入下拉**：输入框仍可手动输入模型/账号/站点，同时有独立下拉箭头；点输入框或箭头会展开 45 个作用域（含状态、读取次数、当前选中项）。支持上下键移动、Enter 选中、Esc 关闭、清空按钮、Outside 点击关闭；选中某个作用域会自动回填为 `账号 · 模型` 并只筛出该条，也可继续改字手动搜。无匹配时仍保留手动输入筛选并在下拉里给出提示。
- 仅在方案 01 变更；02 / 03 的内容和交互保持原样（因共用样式/脚本，HTML 也重新生成）。

## 文件地图

- `option-a.html` / `option-b.html` / `option-c.html`：**交付物**，各自内联 CSS、JS、完整脱敏快照和图标（约 274 KB/份），可独立双击；不请求 CDN、字体、图片或管理 API。
- `index.html`：评审总览（独立于产品壳，明确标注不是导航；截图用相对路径，移动到别处后图片需一起带）。
- `data.json`：脱敏后的真实快照，是三个 HTML 的唯一数据源。
- `build.mjs`：读取 `data.json` / `styles.css` / `runtime.js` 生成三个自包含 HTML。
- `styles.css`：站点原生壳、明暗 token、三套布局。`runtime.js`：渲染与交互（无第三方库）。
- `shots/`：`option-a.png`（1440 默认首屏）、`option-a-wide.png`（1920×1080 宽屏，验证空白区域被填满）、`option-a-select.png`（下拉展开）、`option-a-dark.png`（深色）、`option-a-reader.png`（展开读取字段）；`option-b.png`、`option-b-drawer.png`；`option-c.png`、`option-c-hit.png`；`review-index.png`（评审总览整页）。

重新生成：

```powershell
node mockups/log-backfill-detail/build.mjs
```

> `index.html` 是定稿的评审说明，不由 `build.mjs` 重写；改数据后需同步更新其中的快照数字。

## 数据来源与脱敏

- 只读来源：`GET /api/v1/admin/billing/overview`（`generatedAt=2026-12-21T14:29:26+08:00`）；`billing_tasks` 的游标列；`billing_read_telemetry` 的窗口样本；`billing.page_started/committed` stdout 事件；没有写任何数据库，也没有修改容器、设置、任务或采集状态。
- 页面用到：账号名/站点名/模型名/数量/时间/耗时/状态枚举/`readId`/上游 usage 行整数 ID。**没有**管理员令牌、SSH 密码、管理凭证、上游 Key、认证头、完整 URL、请求正文或上游原始错误。
- 失败页只显示稳定错误码（`lastError`/`errorCode`）；本次快照中为空。
- 金额/计费未在页面出现；本次只做回填观测，不涉及计费口径。

## 正式接入还需要补的读侧信息

现有 `GET /billing/overview` 只有 `BillingScope` 摘要（`page/total/scanCount/lastAt/nextAt/approximate/paused/lastError` 等）。本原型证明所需详情最小集是：

1. **游标状态**：`billing_tasks.head_time/head_id/tail_time/tail_id/lookback/checkpoint_hit/cursor_version/active_until`；
2. **单次页读取事件**：`readId, accountId, model, day, page, pageSize, records, total, elapsedMs, outcome, nextPage, scanCount, checkpointHit, approximate, checkpointId, nextAt, at`；
3. **派生字段**：`emptyPage = (page-1)*pageSize >= total`、`progressed`（本次原型由 nextPage 未变/事件上下文推断，正式接口最好直接给出，避免前端猜）。
4. 建议只读端点（名称可评审）：`GET /api/v1/admin/billing/backfill/scopes` 与 `GET /api/v1/admin/billing/backfill/reads`（分页、按账号/模型/日/页/outcome 过滤）。需复用管理鉴权、不查上游、不写 `billing_reads`、不改任务/账本/预算；详情接口仍遵守不返回上游原文与凭证的边界。
5. 若选定方案 02/03，需要将上述 `nextPage/checkpointHit` 等字段纳入读侧响应或结构化遥测表（目前它们只在 stdout 事件里有，数据库遥测只保存了部分指标）。前端不得用文本日志临时代替 API。

正式接入时要同步更新 `docs/08`（新子页面 FR）、`docs/10`（只读端点）和 `docs/11`；这一轮没有改这些文件，避免把提案写成已实现。

## 验证记录（2026-12-21）

- `node --check runtime.js`、`node --check build.mjs` 通过；`node build.mjs` 生成 3 份自包含 HTML。
- Playwright 1.66.1 + 系统 Chrome headless，以 `file://` 打开三份 HTML，**无 console error / pageerror**。
- 1440×900、1280×900、1600×1000、1920×1080：均无页面级横向/纵向滚动，页脚在视口内；三套首屏没有显示块级的溢出文本。
- 方案 01 宽屏收紧后复测：1280/1440/1600/1920 与 2560×1200 的读取表均无横向溢出（scrollWidth=clientWidth），可见行数分别为 3 / 4 / 8 / 11 / 15，剩余事件通过表内滚动查看；1920 宽屏截图中游标区底部解释条与右侧卡片底边对齐，无截断的游标时间文字。
- 方案 01：45 行 → 从未首读 17 行看到“还没首读：不是失败，是还没轮到它” → 手动输入 `luna` 3 行且下拉同步 3 项（焦点/光标留在输入框）→ 无结果时下拉与列表都显示空态 → 清空后 45 项 → 上下键 + Enter 选中第二个作用域并自动收起 → 点击清空 → 输入 `gpt-6.2-sol` 后直接点下拉选项选中 `聪明-lc · gpt-6.2-sol`，看到 P1 命中历史与“空页回看”原因 → 展开读取原始字段 → 复制摘要（含“一句话：不是读取失败”）到剪贴板 → 深色切换并刷新仍为深色 → 收起/展开侧栏 → 刷新占位提示，均通过。下拉展开时 1440×900 也验证无页面级溢出/显示文本裁切。
- 方案 02：第 1 页 10 行 / 共 5 页；翻页；从未首读筛选重置到第 1 页；搜索；点首行开抽屉（焦点进入关闭按钮）；抽屉内展开读取并复制作用域摘要；Esc 关闭并把焦点还给首行；遮罩关闭，均通过。
- 方案 03：82 条事件；P1 命中筛选为 2 条且检查器显示 P1 命中因果；P2 重读 80 条；切 `gpt-5.6-sol` 显示“50/255 条，仍未越过 tail”；搜索 readId 保留焦点；无结果可清除；复制事件字段得到含 `readId` 和 `nextPage:2` 的 JSON；切换同域事件，均通过。
- 评审页 `index.html` 三张截图均加载成功（1440×900）、无横向溢出，链接均为相对路径。
- 不包含敏感词扫描命中；三个产品页 HTML 不含任何 `http(s)://` 外链或请求。唯一会碰“网络”的只有评审总览里指向本地文件的相对链接。

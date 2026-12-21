# 探测运行 · 四套可交互子页面提案

> **要解决的问题**：模型首次探测与后续探测（含真实流量触发的延迟、失败退避）目前没有合适的专用页面。现有「探测与观测」主要展示总数、模型矩阵与时间线，无法直接回答：这一条为什么还没探？现在被哪个条件挡住？什么时候会再探？首次探测为什么不受后续探测的退避影响？

这不是独立站点，而是 **ModelHarbor 管理台“运行 › 探测与观测”下的新子页面提案**。四套方案均沿用原应用壳、原侧栏与浅紫主题 token，建议路由 `/runtime/probe`（名称：**探测运行**）。

先打开 [评审总览](index.html) 看四张首屏；再打开任一方案实际点击：

| 方案 | 独立交互 HTML | 第一眼解决的问题 | 取舍 |
|---|---|---|---|
| 01 · 值班指挥台 | [option-01-command.html](option-01-command.html) | 现在最该看哪条？哪条被什么挡住？何时解除？ | 结论最快，适合值班；全量查数不如 02 直接 |
| 02 · 双队列台账 | [option-02-ledger.html](option-02-ledger.html) | 把所有首次/后续目标摊开查，筛选、排序、翻页和逐条核对 | 信息最全，适合长时运营；叙事性较弱 |
| 03 · 探测生命周期 | [option-03-lifecycle.html](option-03-lifecycle.html) | 沿一个目标解释“为什么还没发生”；看见流量窗口与退避的因果 | 解释最清楚；一次聚焦一个目标 |
| 04 · 因果台账（02 + 03） | [option-04-hybrid.html](option-04-hybrid.html) | 在 02 的全量台账里选中一行，右侧直接展开 03 的生命线、流量窗口与人工推演 | 不用换页解释；右侧信息更长、需要内部滚动 |

四套不是同布局换色：01 是态势驱动三栏工作台，02 是表格 + 常驻 inspector，03 是目标生命线 + 推演，04 是 **02 的台账下钻到 03 的因果链**。选型前可对照 [评审总览](index.html) 底部表格；若只选一个既查数又解释原因的落地方案，优先看 04。

## 真实数据，不是示意数据

- 数据来自生产主机 `129.225.166.93` 上的 **ModelHarbor 管理 API** 与同机 SQLite **只读一致性快照**。
- 快照时间：**2026-12-21 14:33:43.813693 Asia/Shanghai**（`2026-12-21T06:33:43.813693Z`）。完整数据在 [data.json](data.json)。
- 页面把该快照完整内联进 HTML，直接双击即可打开；**不请求网络、不读 data.json、不发出探测**。快照时间内嵌于页面，倒计时从快照时间开始推进。
- 数据只保留页面所需字段，**不含管理员令牌、上游 Key / 凭据 / 密码、请求正文或上游完整 URL**。页面不显示这些内容。
- 未知显示 `—`；真实 0 显示 0。数字、时间、状态与原因均由同一快照计算，不编造“成功”。

### 快照口径

| 口径 | 数值 |
|---|---:|
| 探测证据 / 目标（`model_pool_probes`） | 684 |
| 首次探测队列：待执行 / 等待重试 / 已移交 | 421 / 89 / 174 |
| 首探队列行：`pending` / `failed` / `done` | 421 / 124 / 139 |
| 后续探测 `owner=active`：探测状态 passed / failed / retry | 130 / 30 / 14 |
| 后续失败分类：账号 account / 模型 model / 传输 transport | 11 / 19 / 14（Transport 以 retry 行存在） |
| 真实流量记录 `model_pool_traffic` | 1 条 |
| 账号退避（当前生效） | 1 条（`折云-zf`，`upstream_forbidden`） |
| 最近 24h 调度决策 | 40,837 条；`first_rate_limited` 29,238 次（71.6%），最高 |
| 单次探测事件 | 1,567 条 |
| 拓扑 | 8 个站点，其中 2 个没有 Key；共 34 个 Key |

> 首探与后续探测是两套独立队列/预算/退避（DEC-014）。首探自己的站点读额度是 4 次/分钟、60 次/小时；快照时 `star`、`magic` 两个站点的小时已用超过 60，是 `first_rate_limited` 的主因，**不能把它和后续探测的 `budget_rate` 混成一回事**。
> 另有 3 条 `passed` 证据在已停用的 Key `kiro` 上，业务状态显示「停用」，不能算作可路由；页面按启停与归属分别判断。首探待执行 421 条里有 157 条来自停用 Key；把待重试也算上，首探队列 510 条中共 159 条停用。

### 流量延迟的口径（页面重点之一）

- 真实成功流量延迟按 **(Key, 模型)** 粒度生效，窗口 `trafficDelayMinutes = 10` 分钟；**协议不参与延迟键**。`manual` 档与首探队列不受流量延迟。
- 快照的真实流量记录：`spec` / `agent2api` / `workbuddy-deepseek`，模型 `DeepSeek-V4.1-Flash`（原始大小写），最近成功 `06:33:40.285Z`，窗口截至 `06:43:40.285Z`（14:43:40 Asia/Shanghai）。
- 同 Key、同模型的三个 active 行都受 **(Key, 模型)** 匹配影响（协议不参与延迟键）：`chat` 和 `messages` 的 `nextAt` 在次日，晚于窗口；`responses` 为 `retry`，`nextAt` 是 `06:42:52`，**落在窗口截止 `06:43:40` 前 48 秒**——到点后会被真实流量顺延到窗口结束。页面明确写“即将被流量顺延”，而不是把当前 14:33:43 这一刻写成“已经挡住”。
- 近 24h 汇总有 5 次 `traffic_fresh` 跳过；快照只保留最近 500 条决策明细，里面没有这 5 条的逐条记录，页面只展示“5 次”的汇总，不为它补造明细或时间。
- 快照内有 1 个账号级退避（折云 / 折云-zf，至 14:40:22），与站点速率闸门/传输退避分开展示。

### 页面保留的产品不变量

- `first`（首次探测）与 `active`（后续探测）分开；首探不共享主动探测的站点门、账号退避、预算与重试节奏。
- 首探成功后 / 明确模型失败 / 重试次数用尽 → 证据行 `owner` 交回 `active`；页面不把历史 `done` 行当待执行。
- `nextAt` 到期不等于马上联网；先看账号退避、站点门、同源速率与租约，再交给 worker。
- `manual` 档不受流量延迟，但仍受账号退避/站点门/并发/租约等约束。03 与 04 的人工触发推演明确标注“假设，不发出请求”。
- 页面只读；按钮只做本地筛选/展开/选择/复制；不伪造写操作、暂停、重试或成功回执。

## 每个方案怎么交互

四套都支持：**搜索 / 筛选 / 清空、点击目标看详情、事件或决策下钻、明暗切换、URL 恢复选中目标**。具体入口：

- **01 值班指挥台**：四项结论可点筛选；中部切换首次/后续；右侧「拦截条件」按首探预算 → 流量窗口 → 账号退避排列，可定位对应目标；最近事件流联动目标；倒计时从快照时间推进。
- **02 双队列台账**：全部/首次/后续分段 + 状态筛选 + 站点/Key/模型搜索；真实每页 10 条分页与排序；选中行更新右侧 inspector；上一条/下一条；底部展示首探站点预算、账号退避、流量窗口和 24h 决策 Top；清空恢复全表。
- **03 探测生命周期**：目标追踪列表；5 个生命周期节点 + “为什么”解释；流量窗口可视化（标记 nextAt 在窗口内的落点）；近 24h 决策原因点击后过滤最近 500 条明细；“假设现在人工触发”只读推演。默认解释真实 active + traffic 的 `DeepSeek-V4.1-Flash · Responses`，也可切换到首探 pending、首探重试、账号退避中的目标。推演里 manual 可绕过 nextAt/流量延迟，但仍受停用、账号退避、站点闸门等硬约束，首探不能直接切 manual。
- **04 因果台账（02 + 03 合并）**：保留 02 的台账交互（真实分页、搜索、排序、阶段/状态筛选、上下条、URL 恢复）；右侧 inspector 直接加入 03 的 5 步因果链、真实流量窗口（含到期落点）与 manual 人工触发只读推演。完整字段、相关事件与调度边界默认收进「完整字段、相关事件与调度边界」折叠条，展开后在 inspector 内查看。底部决策分布/预算卡片已按反馈移除；顶部概览压成单行「标签 + 数字」（副说明放 title），页头去掉 eyebrow 并缩小标题与副标题。1440×1000 为 10 条/页，1366×768 与 1280×800 自动降到 6 条/页，整页不出现纵向滚动；1440×1000 默认内容无需滚动，1366×768 / 1280×800 仅 inspector 内部滚动。默认选中 `DeepSeek-V4.1-Flash · Responses`：到点后会被真实流量顺延 48 秒。

深链接使用查询串，例如选中目标后的 URL 可复制给同事（`?target=...`；不同方案参数名略有差异，以页面内实际选中后地址为准）。

## 文件

- [index.html](index.html)：评审总览，四张首屏截图与选型对照。
- [option-01-command.html](option-01-command.html)：值班指挥台。
- [option-02-ledger.html](option-02-ledger.html)：双队列台账。
- [option-03-lifecycle.html](option-03-lifecycle.html)：探测生命周期。
- [option-04-hybrid.html](option-04-hybrid.html)：因果台账（02 + 03 合并，推荐优先看）。
- [data.json](data.json)：服务器真实快照（仅页面所需字段）。
- `shots/option-0X.png`、`shots/review.png`：各方案 1440×1000 首屏与评审首页（Chrome headless，用于评审对照）。
- [BRIEF.md](BRIEF.md)：给设计实现的数据/交互/视觉约束；属于评审过程资料，不是正式需求文档。
- [build.mjs](build.mjs) + [mockup-shell.mjs](mockup-shell.mjs) + `source/option-0X/{body.html,style.css,client.js}`：可复现的生成源。`node build.mjs` 会从 `data.json` 重新内联完整快照并生成四个独立 HTML；页面运行时不读这些源文件。
- 本目录 **只新增 mockup**，未修改 `web/`、`docs/`、数据库、路由或正在运行的服务。选定方案后，再按 AGENTS.md 更新 08/11 等正式分册，接真实只读接口，不把 mockup 当实现。

## 复核方式

```powershell
# 直接双击任一个 HTML 即可；无需构建或安装依赖
Start-Process .\mockups\probe-observatory\index.html

# 改过 source 后重新生成（在 mockups/probe-observatory 下）
node build.mjs
```

- 用 Chrome headless（Playwright Core，deviceScaleFactor 1）在 1440×1000 截四张首屏；另在 1366×768 / 1280×800 / 1024×768 检查页面级水平溢出：四套均未溢出。
- 自动化检查 **31 项全通过**：控制台错误 0、pageerror 0、无外部网络请求；01 的 KPI/搜索/清空/点行/流量筛选/显示更多/URL 恢复/明暗切换；02 的 10 条真实分页/搜索空态/阶段筛选/排序/上下条/URL 恢复/明暗切换；03 的范围筛选/目标深链/manual 推演（active 可绕过流量延迟、首探被拒、账号退避仍挡）/决策原因及空态/明暗切换；04 的台账 + 生命线默认态/折叠详情与上下条/流量目标 manual 绕过/首探 manual 被拒/账号退避仍挡/分页搜索排序/URL 深链恢复全部成功；另验证 1440×1000、1366×768、1280×800 三种视口下 `#content.scrollHeight === clientHeight` 且表格内部不滚动。
- 评审总览四张预览图加载成功（1440×1000，naturalWidth > 0），控制台与 pageerror 0、无横向溢出。

## 正式实现（2026-12-21）

方案 04 已按确认稿落地到正式管理台：

- 路由 `/runtime/probe`（页面 `web/src/features/probe-ledger/ProbeLedgerPage.tsx`）；`/runtime` 页头提供「探测运行」入口；沿用原壳与面包屑 `运行 › 探测与观测 › 探测运行`，侧栏仍高亮「探测与观测」。
- 数据来自只读接口 `GET /api/v1/admin/probe-flow/ledger`（`internal/httpapi/routeapi/probe_ledger.go` + `internal/persistence/probe_ledger.go`），不再使用 mock 数据。
- 1440×1000 每页 10 条、1366×768 与 1280×800 每页 6 条，整页无滚动（1440×1000 默认态 inspector 也无需滚动；更矮视口仅 inspector 内部滚动）。
- 正式实现走查：[1440×1000](shots/option-04-implemented-1440x1000.png) · [1366×768](shots/option-04-implemented-1366x768.png) · [1280×800](shots/option-04-implemented-1280x800.png) · [浏览器报告](option-04-browser-report.json)。
- 验证：`go test ./...`、`npm --prefix web run check`（159 tests）、`npm --prefix web run build`、`node scripts/check-spec.mjs --strict` 全通过；FR-UI-030 已升 ✅，GAP-65 关闭。详见 `docs/08` FR-UI-030 与 `docs/11` §3.7。

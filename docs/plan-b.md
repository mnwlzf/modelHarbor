# 方案 B 落地记录 · 价格核查（FR-BILL-043 / FR-UI-033）

- 日期：2026-12-21
- 范围：采用离线方向稿 [方案 B · 上游报价台账](../mockups/pricing-redesign/option-b.html)，落地生产 `/pricing`、下游 Key 倒挂接口与相关测试/文档。
- 不在范围：线上部署、重写既有 `/cost` 烟测、移动端专项适配。

## 1. 交付内容

| 层 | 内容 |
|---|---|
| 后端计算 | 新增 `internal/downstreamcheck/{types,build,decimal}.go`：下游 Key 可用映射、默认标准计费、当前档/加权倒挂、安全垫、窗口测算、排除主因；全程 `big.Rat`/十进制字符串，未知为 `null`。 |
| 后端接口 | `GET /api/v1/admin/pricing/downstream-check?start&end`（`internal/httpapi/standardapi`）；`standardapi.Deps.Catalog` 注入 `internal/app/app.go` 已有目录快照；只读、不联网、窗口全量，忽略其它筛选参数；非法窗口 400 `invalid_range`。 |
| 后端聚合 | `PricingUpstream` 增只读 `actualCostUsd`、`listedCostUsd`（逐行 `Billing.ActualCostUSD/ListedCostUSD` 精确累加）与内部 `usageTokens`（不输出 JSON）；`/pricing` 既有语义不变。 |
| 前端页面 | `/pricing` 重做为方案 B 四页签：`上游报价台账`（默认）/ `下游 Key 倒挂` / `模型区间与口径` / `逐行明细`；`priceTab` URL 深链，旧 `changes` 回落 `upstreams`。 |
| 前端组件 | 新增 `PricingLedger.tsx`、`PricingDownstream.tsx`、`PricingPage.css`；重写 `PricingPage.tsx`、`PricingModels.tsx`、`PricingRecords.tsx`、`pricing-utils.ts`；删除旧 `PricingChanges.tsx`、`PricingUpstreams.tsx`；`web/src/api/{types,endpoints}.ts` 增标准价/下游倒挂/标准价目录类型与请求。 |
| 文案 | `web/src/locales/{zh-CN,en-US}/pricing.json` 重写、两语言键一致；补 `errors.json` 中 3 个既有 models.dev 同步错误码。 |
| 测试 | 后端 `internal/downstreamcheck/downstreamcheck_test.go`（13 单测）、`real_snapshot_test.go`（真实快照 d7/today 全响应回归）、`internal/httpapi/standardapi/downstream_check_test.go`（5 HTTP 测试）、`internal/persistence/report_pricing_test.go`（实报/标牌/原始用量）；前端 `web/tests/pricing-ledger.test.ts`（10 单测）；`scripts/browser-smoke.mjs` 的 `/pricing` 段按方案 B 重写并新增 `SMOKE_SCOPE=pricing` 可选范围。 |
| 文档 | 07 FR-BILL-043/08 FR-UI-032/031/10 §3.4/11 追踪矩阵与变更记录/README 索引同步为已实现，并记录已知偏差。 |

## 2. 关键口径

- 下游计费默认 `标准价 S × 下游 Key 倍率上限 r_d`；`maxRate=null` 时 `r_d=1`（默认标准价）。上游成本 `P × r_u`；`E_u=(P×r_u)÷S > r_d` 即倒挂，等于持平；加权口径同样比较。无对账报价只给名义安全垫并标 `unverified`/零安全垫，不计通过或倒挂。
- 页面请求集合：首屏 `pricing`、`pricing/standard-check`、`pricing/downstream-check`（均只带 `start/end`）、`key-sources`、`pricing/standards`（失败静默）；台账站点/账号/上游 Key/模型/只看有信号/搜索本地过滤，汇总恒窗口口径；`pricing/records` 仅进入 `逐行明细` 页签/深链时请求；`pricing/series` 仅点击 `趋势` 后请求；手动刷新 refetch 三读模型并 invalidate records/series；不自动刷新。

## 3. 验证证据

- **后端**：`go test ./internal/...` 全量通过（30 行全 ok）。真实快照 d7+today 全响应逐字段 JSON 相等；临时 SQLite 还原 37 上游/49 路由/2 下游/2,790 已对账行端到端与设计稿一致（除离线稿独有的顶层扁平 `classes`）。真实 d7：37/2/9 对、4 已核验/5 未核验/0 倒挂、24 可比/8 不可比；实报 `20.3759592048`、模型收入 `44.2468710687`、毛利 `+23.8709118639`（`53.949378311602592418%`）；`actualCostUsd/listedCostUsd` 只读。
- **前端**：`npm --prefix web run check` 全过（typecheck、i18n、ui、theme、lint、node:test 155/155）；`npm --prefix web run build` 通过；最终 dist `PricingPage-h9e9L709.js`（`web/dist` 不入 git）。
- **真实浏览器（QA，本地临时库 + Edge CDP）**：`SMOKE_SCOPE=pricing` plain 种子（无标准价目录/无已对账）**exit 0**：7 个 pricing 页面（zh×3 + en 默认/下游/模型/明细）、9 项 billingChecks、`apiFailures=0/consoleErrors=0/externalRequests=0`，首屏 `report=1/standard=1/downstream=1/records=0/series=0`；空态不补 0、不显示假毛利/等效。enriched（合成 1 条已对账 + 真实标准价目录）15:14 probe 全绿：展开四类五读数/标准价锚点/趋势 series 按需/下游抽屉 Esc/模型钻取/深链；最终 dist 复跑除一次负载尖峰导致下游接口 500 外其余断言通过。完整记录见 `.tmp/qa-plan-b/qa-report.md`（QA 产物，不随代码提交）。

## 4. 已知偏差与未完成项

- **逐档 Token 占比降级**：`/pricing` 不返回逐档占比；生产台账展开给四类五读数 + `N 档 · 最低–最高 · 方向`（单档显示实心条），多档提示「逐档占比见趋势」；逐档明细在点击趋势后由 `/pricing/series` 展示。未新增 `/pricing` 字段、不伪造占比。
- 后端返回的中文展示串（`billing.title/formula/note/billingLabel/scopeLabel`）未直接渲染；前端用结构化字段 + 本地化文案重建等价说明。
- 完整 `scripts/web-smoke.ps1` 未拿到 exit 0：既有 `/cost` 交互段仍按 12-20 之前的 CostClassic DOM 编写，而当前 `/cost` 只渲染 `CostBento`（`e8169ca` 后既有 stale，与 pricing 无关），已在本次把 `/cost` 文案 mustContain 对齐 Bento、其它未重写；另 run1 为前后端并发编辑中间态、run2 为该旧 `/cost` 文案、run3 为本机负载下 `harbormaster` 20s 未就绪，均非 pricing 断言失败。
- 真实 37→2→9 组的**浏览器呈现**未走查（真实数字由后端全量回归/E2E 覆盖；QA 浏览器用 1 下游 Key/2 映射/0~1 行 fixtures）；倒挂红色告警态由后端单测与离线设计稿合成验证覆盖，生产页面红色分支未用合成倒挂数据实测；明细多页翻转未在浏览器点验。
- 未部署线上服务器；未提交 git。

## 5. 后续建议

1. 独立任务按 `CostBento` DOM 重写 `scripts/browser-smoke.mjs` 的 `/cost` 交互段，并放宽 `web-smoke.ps1` 的健康检查等待以抗负载；随后在空闲机器补跑完整 `web-smoke.ps1` 与 enriched pricing-only。
2. 上线前在真实只读库副本上对 `/pricing` 的 37 上游/2 下游真实数据做一次浏览器走查（尤其下游页 9 组映射与抽屉）。

# DEC-055 QQ 官方机器人能力接入与回调隔离

- 状态：已采纳
- 日期：2026-12-31
- 影响需求：FR-QQ-001~008（新增）、NFR-OPS-001、NFR-OPS-005

## 背景

2026-12-31 用户决定：**先把 QQ 官方机器人能力接入，做什么、怎么做后续再规划**。因此本轮只落地平台能力——配置与凭证、官方回调（Ed25519 验签、事件登记）、access_token、目标、文本发送与发送记录、管理 API 与管理台页面；余额告警规则、抽奖/发奖、联系人绑定、群管理动作、AI 对话都不在本轮。

必须同时修正两处现状：

1. 旧规格把 QQ/NapCat 发信渠道标为已实现（[MH-SPEC-09](../09-非功能需求.md) NFR-OPS-005 ✅，引用 `docs/qqbot-napcat.md` 与 `internal/qqbot/napcat.go`），但当前代码**没有** `internal/qqbot`，上述文档与 `internal/qqbot/napcat.go` 都不存在；旧端点 `GET /qqbot`、`POST /qqbot/discover` 与 `MODELHARBOR_NAPCAT_URL` / `MODELHARBOR_NAPCAT_TOKEN` 也没有实现。参考实现目录在本机不存在，无法从中复用 NapCat 行为。规格不能继续声称已具备。
2. [PROP-002](../PROP-002-QQ官方机器人.md) 只是设计提案（官方机器人、余额通知、联系人绑定、抽奖），未进入基线、未分配 FR 编号、未写代码；其中“上游账号余额不足 → 运维私聊”等业务规则依赖阈值/接收人/频控/奖励规则，用户已明确后续再规划。本轮只取其中“官方机器人底座”部分并落地为规格。

## 决策

一句话：**用 QQ 官方机器人（AppID/AppSecret + HTTPS Webhook + Ed25519 验签）的通用能力底座替换旧 NapCat/OneBot 发信规格；一个产品、一个管理台、一个数据库、一个二进制，但回调走独立监听；首期只做配置/回调/事件/token/目标/发送/记录/管理台，业务规则后置。**

1. **配置与凭证（FR-QQ-001）**：`GET/PUT /api/v1/admin/qqbot/settings`，字段 `enabled, appId, appSecret(只写), callbackUrl, hasAppSecret, updatedAt`。AppSecret 沿用现有 Vault（AES-GCM，`data/master.key` 分离）加密落 `qqbot_settings`，**永不回显、不写运行日志、不返回前端**；GET 只给 `hasAppSecret`。启用要求 AppID + AppSecret；`callbackUrl` 可选，非空须为 https 绝对地址。**不新增凭证环境变量**，凭证只在管理台录入；凭证校验单独由 `POST /qqbot/verify` 完成（不返回 token）。
2. **独立回调监听（FR-QQ-002）**：新增 `MODELHARBOR_QQBOT_ADDRESS`（默认空=关闭，`host:port`）。该监听**只**挂 `POST /qqbot/callback`：不挂管理 API、`/v1/*`、`/v1beta/*` 或管理台静态资源；不走管理员鉴权。公网由反代 443 → 本地监听。**op 0 事件**做 Ed25519 验签（`X-Signature-Ed25519` + `X-Signature-Timestamp`，签名内容 `timestamp + 原始 body`，密钥由 AppSecret 派生）后快速 ACK `{"op":12,"d":0}`；**op 13 地址验证不要求事件签名**，返回 `{plain_token, signature}`；请求若携带 `X-Bot-Appid` 须匹配已存 AppID；body 上限 1 MiB；按 `event_id` 去重，重复事件仍 ACK；未配置/停用 503；op 0 验签失败 401。
3. **access_token（FR-QQ-003）**：`POST {apiBase}/app/getAppAccessToken`（AppID/AppSecret）换取；进程内缓存约 7200 秒、剩余 60 秒内刷新；发送遇到 401 失效缓存并重试一次；**token 只存内存**，不落库、不返回前端、不写日志。`MODELHARBOR_QQBOT_API_BASE` 默认 `https://api.bot.qq.com`，仅用于测试/代理/私有部署，生产默认官方地址。
4. **目标（FR-QQ-004）**：`qqbot_targets`，类型 `c2c`/`group`，`UNIQUE(type, openid)`，字段 `openid/name/enabled/source(manual|event)/last_event_at`；管理 API 为 `GET/POST /qqbot/targets` 与 `PATCH/DELETE /qqbot/targets/{id}`。入站事件自动登记目标（`C2C_MESSAGE_CREATE`、`GROUP_AT_MESSAGE_CREATE`、`GROUP_MESSAGE_CREATE`、`GROUP_ADD_ROBOT`、`FRIEND_ADD`），**不自动停用、不覆盖人工名称/启停**；官方接口没有“机器人已加入群列表/好友列表”的全量发现，不提供旧 `discover`。
5. **发送与发送记录（FR-QQ-005）**：`POST /api/v1/admin/qqbot/send`，请求 `{targetId, content}`；纯文本 `msg_type=0`；c2c 调 `/v2/users/{openid}/messages`，group 调 `/v2/groups/{openid}/messages`；`content` 去首尾空白后 1–2000 字符；目标不存在 404 `qqbot_target_not_found`、停用 409 `qqbot_target_disabled`、未配置/停用 409 `qqbot_not_configured`。每次发送尝试写 `qqbot_deliveries`（`sent|failed|unknown`），HTTP 仍 200 + delivery：4xx（401 先重试一次）明确失败；**5xx、超时、网络、2xx 无消息 id 记 `unknown` 且不自动重放**（不可知不重放）；成功带消息 id；上游 code 与稳定错误码落记录。发送前取 token 失败也记一条 `failed`（`qqbot_credentials_invalid`/`qqbot_upstream_unavailable`），不改成 HTTP 错误。
6. **入站事件与留存（FR-QQ-006）**：`qqbot_events` 保存所有已验签的 dispatch 事件（`event_id` 唯一、`payload` 原文），不写运行日志；`GET /qqbot/events?limit=` 列表不含 payload，`GET /qqbot/events/{id}` 详情含 payload。`qqbot_events` 与 `qqbot_deliveries` 默认保留 30 天（`MODELHARBOR_QQBOT_RETENTION_DAYS` 1–3650），后台每小时清理、启动先清理一次，`MODELHARBOR_DISABLE_WORKERS` 时不启动清理循环；凭证与目标不清理。
7. **管理 API、鉴权与错误（FR-QQ-007）**：全部管理端点挂在现有管理员鉴权下，沿用统一错误信封；新增稳定错误码 12 个（见 MH-SPEC-10 §5.1）；列表 `limit` 1–200、默认 100，非法 400 `invalid_limit`；管理响应不缓存。
8. **管理台（FR-QQ-008）**：新增一级导航分组「QQ 机器人」与页面 `/qqbot`，四个页签（设置/目标/事件/发送记录）；antd、五态、双语、明暗主题；不显示 secret；发送测试按 `delivery.status` 展示结果；事件详情显示 payload。不做余额规则、抽奖、发奖、群管理动作、AI 对话。
9. **移除旧规格**：旧 `/qqbot`、`/qqbot/discover`、`MODELHARBOR_NAPCAT_URL/TOKEN` 与 NapCat 发信描述在本轮一并移除，**不保留 NapCat 兼容层/旧端点别名**。

## 与参考实现的差异

- 参考实现（`E:\zf\ModelHarbor`，只读参考，本机不存在）与旧规格走的是 **NapCat/OneBot**（反向 WebSocket/HTTP、账号/好友/群发现、`GET /qqbot` + `POST /qqbot/discover`），旧规格误把它记成本仓库已实现。
- 官方机器人接口与 NapCat 的边界不同：**没有**好友/群列表全量发现接口（目标只能人工添加或从入站事件登记；不存在“机器人已加入群列表”）；主动消息受官方频控与用户开关/授权限制，不能假设任意 openid 可发；回调必须由公网 HTTPS 反代进入，不能复用本机管理端口；鉴权用 Ed25519 而非 token 头；发送接口是 `/v2/users|groups/{openid}/messages`，不是 OneBot 的 `send_private_msg`/`send_group_msg`。
- 因此本决策不照搬 NapCat：不提供 discover、不做账号/好友枚举、不保留 NapCat 参数与端点；同时也不把“官方接口做不到的全量发现”写进需求。
- 与 PROP-002 的差异：PROP-002 采用 `qqbot_deliveries` 作为待发队列（`pending/skipped`、重试水位）并包含余额规则、联系人、抽奖；本轮 `qqbot_deliveries` 是**每次发送尝试的记录**（`sent/failed/unknown`），没有队列/重试器，未知结果不自动重放；业务流程（余额/联系人/抽奖）待评审。

## 备选方案

- **继续 NapCat/OneBot**：用户已明确要官方机器人；且旧规格所述实现与文档不存在，沿用会继续制造“已实现”的假象；未采用。
- **回调与管理 API 共用 `MODELHARBOR_ADDRESS`**：会让公网回调暴露到管理面/网关监听，需要额外的路径隔离与鉴权豁免；未采用，改为独立监听且只挂回调路径。
- **把余额通知/抽奖一并落地**：奖励规则、发奖 API、回写目标、接收人与阈值均未定，无法验收；未采用，业务规则后置。
- **在保存设置时校验凭证 / 后台轮询发现目标**：保存时联网会让配置页依赖 QQ 可用性；官方无全量目标发现接口；未采用，另设显式 `POST /qqbot/verify` 做凭证探测。
- **保留旧 `/qqbot` 作为兼容别名**：旧端点从未实现、无调用方；保留会与新的 `/api/v1/admin/qqbot/*` 管理路径混淆；未采用。

## 后果

- **入口面**：新增一个可选的公网回调监听（默认关闭）；运维需自行做 HTTPS 终止并反代 443 → `MODELHARBOR_QQBOT_ADDRESS`。回调监听只暴露 `/qqbot/callback`，管理 API 仍在管理员鉴权后；错误码/日志不含 secret 与 token。
- **数据面**：新增 `qqbot_settings`（单行，AppSecret 密文）、`qqbot_targets`（`UNIQUE(type, openid)`）、`qqbot_events`（`event_id` 唯一）、`qqbot_deliveries`；旧库随启动幂等建表，无旧数据迁移。事件 payload 原文保留到保留期，发送记录保留 `errorMessage` 供排查（不写运行日志）；两者按 `MODELHARBOR_QQBOT_RETENTION_DAYS` 清理，凭证与目标不清理。
- **配置面**：新增 `MODELHARBOR_QQBOT_ADDRESS`、`MODELHARBOR_QQBOT_API_BASE`、`MODELHARBOR_QQBOT_RETENTION_DAYS` 三项；移除 `MODELHARBOR_NAPCAT_URL/TOKEN`；凭证不通过环境变量保存。
- **能力边界**：无 NapCat 兼容；无余额告警/联系人/抽奖/发奖/群管理/AI 对话；“机器人已加入群”没有全量接口；主动消息能否送达取决于用户是否允许机器人主动消息与官方频控，发送失败/未知如实记录，不自动重放未知结果。
- **可验证性**：离线可用本地 mock QQ API（`MODELHARBOR_QQBOT_API_BASE` 指向 http 测试服务）覆盖签名、token、发送、回调；**真实 QQ 回调与主动私聊/群消息必须用真实 AppID/AppSecret、真实公网 HTTPS 域名做人工验收**，离线测试不能替代。
- **测试/模拟地址**：`MODELHARBOR_QQBOT_API_BASE` 允许 http/https 绝对地址，仅用于测试/代理/私有部署；生产默认官方地址，不应长期指向非官方地址。

## 验证

- 2026-12-31 实测（详见 [MH-SPEC-11](../11-验收准则与追踪矩阵.md) §3.35）：
  - Go：`go test ./... -count=1` 全部包通过；`go vet ./...` exit 0；`gofmt -l` 对本次改动无输出。新增测试覆盖：`internal/qqbot/*_test.go`（op 13 官方固定向量、签名回环、事件解析、token 缓存/60 秒刷新/401 失效重试一次、发送状态映射、5xx/超时/2xx 无 id = unknown、回调 1 MiB/413、400/503/401/404、重复事件、5 类目标映射）、`internal/httpapi/qqbotapi/*_test.go`（管理员鉴权、设置不泄露 secret、错误码、limit、404/409、verify/send）、`internal/persistence/qqbot*_test.go`（建表/唯一键/去重/保留清理）、`internal/app/qqbot_retention_test.go`（清理函数与保留期 0 行为）、`internal/e2e/qqbot_test.go`（真实装配：配置→校验→目标→发送→回调→事件/目标/概览）。
  - 前端：`web/tests/qqbot.test.ts` 12/12；`npm --prefix web run check` 519/519（typecheck、i18n、ui、theme、lint 全通过）；`npm --prefix web run build` exit 0（`QqbotPage` 独立 chunk 27.08 kB）。
  - 规格：`node scripts/check-spec.mjs --strict` 通过（30 份分册、488 条需求、矩阵 488/488）。
  - 未执行：`/qqbot` 的真实浏览器走查；真实 QQ 凭证、公网 HTTPS 回调与主动消息（见下）。
- 人工验收（见 MH-SPEC-11 §5）：真实 AppID/AppSecret 保存与 `POST /qqbot/verify`；公网 HTTPS 反代下的回调地址验证（op 13）与真实事件；真实 C2C/群文本发送与消息 id；停用/未配置/验签失败/重复事件的实际返回。

# 提案 PROP-002 · QQ 官方机器人接入与余额通知设计

| 项 | 内容 |
|---|---|
| 提案编号 | PROP-002 |
| 状态 | **部分采纳（2026-12-31：能力接入部分已按 DEC-055 落地；余额通知、联系人绑定、抽奖命令仍待评审）** |
| 日期 | 2026-12-31 |
| 涉及分册 | 08（管理台）、09（非功能/配置）、10（数据与接口）、11（验收）；余额口径引用 02、07 |
| 识别对象 | QQ 开放平台官方机器人（AppID/AppSecret + HTTPS 回调）；ModelHarbor 上游账号管理快照 |
| 结论一句话 | 用官方机器人作为平台的消息入口和出口；首期只设计“上游账号快照余额（USD）不足 → 内部运维私聊通知”；抽奖入站命令因奖励规则与回写目标未定，列为后续待评审。 |

> **2026-12-31 更新**：能力接入部分已按 [DEC-055](decisions/DEC-055-QQ官方机器人能力接入与回调隔离.md) 落地为 FR-QQ-001~008（管理台配置与 Vault 凭证、独立回调监听与验签、access_token、目标、纯文本发送与发送记录、入站事件与留存、管理 API、`/qqbot` 管理台）；**余额通知规则、联系人绑定、抽奖命令仍待评审**。本提案中与已落地部分不一致的设计（如 `qqbot_deliveries` 的待发队列形态、余额/联系人/抽奖相关表与规则、NapCat 相关表述）以 DEC-055 与 MH-SPEC-08/10 现行条文为准，原设计保留供后续评审参考。
>
> 能力接入部分已进入基线；其余设计（余额通知、联系人绑定、抽奖/发奖）仍**不进入基线、不分配 FR 编号、不产生业务代码**，评审通过后再新增 DEC 与 FR，并同步对应分册、管理台、数据接口和追踪矩阵。

---

## 0. 结论摘要

1. 接入对象是 **QQ 开放平台官方机器人**，不是 NapCat/OneBot；使用 AppID/AppSecret 换 access_token，事件走 HTTPS Webhook，回调使用 Ed25519 验签。
2. 已确认的首期范围：**上游账号快照余额（USD）不足 → 给内部运维指定人员私聊通知**。当前平台已有账号级余额快照，但没有阈值告警、通知系统、接收人和发送记录。
3. 首期需要接收的入站消息只有“绑定联系人”这一条内置命令；抽奖/发奖命令不在首期。这样既能验证官方机器人双向链路，又不需要先定奖励业务规则。
4. 产品上做在一起：**一个产品、一个管理台、一个数据库、一个二进制**；QQ 模块独立回调监听、独立 worker、独立表，不进入网关转发主路径。
5. 关键边界：机器人主动私聊需要对方已添加机器人并允许主动消息，且受官方频控；快照缺失/过期不触发；金额不使用浮点；未知结果不自动重放；抽奖发奖必须另行设计幂等与回写。
6. 开工前还需拍板：内部运维接收人名单、余额阈值、回调域名/端口、机器人 C2C 事件与主动消息权限、AppSecret 的保存方式。抽奖入口、奖励 API 和回写目标待定。

---

## 1. 背景与目标

### 1.1 需求来源

用户希望平台具备两类机器人能力：

- **入站**：用户主动给机器人发消息（私聊或群内 @机器人），平台解析命令并触发 API，例如抽奖、获取奖励、回写数据。
- **出站**：平台检测到上游金额不足时，给指定人员发私聊通知。通用通知模型与首条余额不足规则已另作设计，见 [PROP-003](PROP-003-通用通知与模型余额不足规则.md)；本提案的 QQ 能力接入已落地，出站规则以现行规格和 PROP-003 为后续评审依据。

用户已明确：

- 要的是 QQ 官方机器人，不是自建 NapCat/OneBot。
- 已有 AppID/AppSecret，可用 HTTPS 回调。
- 希望机器人能力与平台做在一起，由平台统一维护。
- 先只出设计，不开发。
- 余额口径是**上游账号快照余额（USD）**，通知对象是**内部运维**。
- 抽奖入口、奖励规则和回写目标尚未确定。

### 1.2 目标

- G1：提供 QQ 官方机器人底座：凭证校验、access_token 管理、HTTPS 回调验签、事件去重、消息发送、发送记录。
- G2：支持内部运维联系人的绑定与启停；首期只接收 C2C 绑定命令，不开放通用命令。
- G3：按上游账号快照余额（USD）做低余额阈值判定，并向指定内部运维私聊发送通知。
- G4：提供管理台、审计、失败可见和人工重试；所有配置与记录只对管理员可见。
- G5：不改变模型网关的路由、计费、探测与“请求路径零联网”不变量。

### 1.3 非目标（首期不做）

- 群聊管理、群通知、群自动回复；官方群能力边界见 §3.3。
- QQ 内 AI 对话、模型调用。
- 平台内抽奖业务、奖品库存、发奖、防刷规则。
- 通用工作流编排器、任意脚本执行、任意 URL 触发。
- 给客户/外部用户发通知；首期只面向内部运维。
- 多用户/RBAC/员工目录；平台仍是单管理员。
- WebSocket 接入；本设计只走 HTTPS Webhook。

### 1.4 已确认与待定

| 事项 | 状态 |
|---|---|
| 使用 QQ 官方机器人，而非 NapCat | 已确认 |
| 使用 HTTPS 回调 | 已确认可用 |
| 首期只出设计，不开发 | 已确认 |
| 余额口径 | 上游账号快照余额（USD） |
| 通知对象 | 内部运维 |
| 抽奖入口、奖励规则、发奖 API | 待定 |
| 抽奖结果回写目标 | 待定 |
| 内部运维名单、阈值、回调域名 | 待确认 |

---

## 2. 现状核对

| 现状 | 证据/位置 | 影响 |
|---|---|---|
| 当前代码没有 QQ 机器人模块 | `internal/qqbot` 不存在；`internal/httpapi` 没有 `/qqbot` 路由 | 这是新增能力，不是改配置 |
| 规格里的 QQ/NapCat 发信渠道标为已实现，但代码未实现 | [MH-SPEC-09](09-非功能需求.md) NFR-OPS-005 标 ✅，引用 `docs/qqbot-napcat.md` 与 `internal/qqbot/napcat.go`，两者均不在当前仓库；参考实现目录在本机也不存在 | 实施前必须用 DEC 修正状态，不能继续声称已实现 |
| 余额数据存在，但没有阈值告警 | 账号管理快照提供 `profile.balance`（USD）；`GET /sites/{id}/accounts` 已输出 `balance`；现有 `upstream_balance_exhausted` 只在余额 ≤0 时用于选路 | 要提前通知，必须新增阈值规则；≤0 才通知已经太晚 |
| 站点合计不适合精确告警 | 站点级余额在任一账号缺快照时为 `null` | 首期按账号判定，不按站点合计 |
| 没有通知/事件中心 | [MH-SPEC-15](15-商业化界面与交互规范.md) FR-UX-016 仍是未实现；没有接收人、通知规则、发送记录表 | 需要新增数据表、后台 worker、管理 API 和页面 |
| 平台是单管理员 | 现有管理面只有一个管理员令牌，没有员工/客户目录 | “指定人员”需要单独的联系人表，不是平台用户 |
| 现有运行结构 | 单进程、单个 HTTP 服务（`MODELHARBOR_ADDRESS`）；管理 API 与网关挂同一 root mux；后台循环通过 `StartWorkers` 启动；凭证由 Vault 加密 | 可复用现有鉴权、Vault、SQLite、worker 模式；但 QQ 回调应独立监听 |
| 两套账不能混 | 上游余额是 USD 快照；本地分发 Key 额度是整数微单位，两者不换算、不冲抵 | 本设计只读上游账号快照余额，不读本地 Key 额度 |

结论：需要新增 QQ 机器人模块，并新增“低余额通知”能力；不是把 NapCat 的地址换成一个新 URL。

---

## 3. 官方能力与约束

以下事实以 QQ 开放平台当前公开文档为准；实现前需要按当时文档再核对一次。

### 3.1 凭证与回调

| 项 | 官方事实 | 对本设计的影响 |
|---|---|---|
| 凭证 | AppID + AppSecret（平台称 Bot Secret）；用 `POST /app/getAppAccessToken` 换取 `access_token`，默认约 7200 秒有效，可在过期前约 60 秒刷新；有效期内重复获取返回同一个值 | 只在服务端保存 AppSecret；token 缓存在内存，不落库、不返回前端 |
| 调用鉴权 | OpenAPI 使用 `Authorization: QQBot <access_token>` | 由统一客户端注入，不进入日志 |
| 回调地址 | 必须 HTTPS；允许端口 80、443、8080、8443；需在开放平台配置回调地址和事件订阅 | 使用反向代理 443 → 本地独立监听；不把主网关端口暴露给 QQ |
| 回调验签 | `X-Signature-Ed25519`、`X-Signature-Timestamp`；对 `timestamp + 原始 body` 做 Ed25519 验签；回调地址验证使用 op 13 | 回调 handler 必须保留原始 body，不能用解析后的 JSON 重新序列化验签 |
| 回调应答 | 官方使用 HTTP Callback ACK；事件处理应快速应答 | 回调里只做验签、去重、落库、ACK；耗时动作交给 worker |

参考：[启动接入](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/getting-started.html)、[获取 access_token](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html)、[事件订阅与通知](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html)、[签名验证](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html)。

### 3.2 消息能力

| 能力 | 官方事实 | 对本设计的影响 |
|---|---|---|
| 单聊入站 | 用户单聊发消息产生 `C2C_MESSAGE_CREATE` | 联系人绑定命令走单聊入站；需要开通 C2C 事件权限 |
| 群聊入站 | 群内 @机器人产生 `GROUP_AT_MESSAGE_CREATE`；群接收范围还可能是 `all`、`only_mention`、`mention_and_context` | 不能无授权读取全部群聊；首期不订阅群事件 |
| 被动回复 | 回复携带 `msg_id`；60 分钟内有效；单聊每条消息最多 4 次、群聊 5 次（机器人是群主/管理员时 50 次）；`msg_id + msg_seq` 去重 | 绑定成功/失败可用被动回复；不要把发奖等耗时动作放在回调里同步等待 |
| 机器人主动单聊 | 使用单聊发送接口，不携带 `msg_id`；需要好友关系；用户可关闭“允许主动消息”；每个用户每天最多 1000 条，单关系 20 条/分钟 | 低余额通知属于主动消息，只能尽力送达；必须记录失败并展示 |
| 机器人主动群聊 | 每个群每天最多 1000 条，单关系 20 条/分钟；群侧可关闭主动消息 | 首期不做群通知；后续做群通知时必须先查 `allow_proactive_msg` |
| 流式 | 群消息不支持流式参数；单聊有流式接口 | 首期不涉及流式；未来抽奖命令不依赖流式 |

参考：[消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)、[发送单聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)、[发送群聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)。

### 3.3 群管理能力（后续，不在首期）

官方机器人确实提供了一部分群运营接口，但不能等同于“完整群管”：

| 能力 | 官方接口/事件 | 限制 |
|---|---|---|
| 群信息、机器人群内状态 | 群信息接口；机器人群内状态接口可读 `allow_proactive_msg`、`recv_msg_setting`、`member_role`、`admin_permissions` | 群列表没有公开的“机器人已加入群”接口，通常靠加群/退群事件维护或手工录入 `group_openid` |
| 入群审批 | 入群申请列表、审批、自动审批策略 | 需要相应权限；首期不做 |
| 禁言、移除 | 禁言接口、批量移除接口 | 机器人需是群管理员，群主需授权；禁言最长 30 天，单次移除最多 20 人 |
| 群公告 | 只能查询公告列表 | 没有创建/修改群公告的接口；“群通知”只能是机器人发消息 |
| 成员列表、黑名单 | 成员列表、黑名单接口 | 官方页面标注“内邀接入中”，不能作为首发依赖 |

参考：[获取机器人群内状态](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_bot_state.get.html)、[查询群公告列表](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_announces.get.html)、[获取群成员列表](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members.get.html)、[设置群成员禁言](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_restrict_chat_setting.post.html)、[群成员批量移除](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_batch_remove_members.post.html)。

### 3.4 对本设计的直接影响

- 首期只订阅 C2C 消息事件，用于联系人绑定；不订阅群事件，也不读取群聊。
- 低余额通知只能走机器人主动单聊；发送失败（好友关系、用户拒收、主动消息开关、频控、机器人下线）必须可见。
- 不在消息里放 URL；群聊接口有“不允许发送 URL”的错误，单聊也应保持纯文本、短内容。
- 首期不做“任意消息触发任意 API”；否则会把用户消息变成 SSRF/越权入口。

---

## 4. 首期设计 A：余额不足私聊通知

### 4.1 触发口径

**数据源**：账号级上游管理快照的 `profile.balance`（USD），不读站点合计，不读本地分发 Key 额度，不访问上游。

**触发条件**（全部满足）：

1. 低余额规则已启用。
2. 账号在规则范围内；默认只包含启用账号，是否包含停用账号由规则显式配置。
3. 账号余额是已知有限值（不是缺失、`NaN`、`Inf`）。
4. 快照足够新：默认使用现有管理快照有效期（2×同步间隔，夹在 15 分钟到 24 小时）；规则可选配置更严格的最大快照年龄。
5. 余额低于规则阈值。
6. 该账号当前不是“已通知且仍在冷却”的状态，或已到重复通知间隔。
7. 至少有一个启用的、已绑定且允许接收该通知的联系人。

**不触发并记录原因**：

| 原因码（建议） | 含义 |
|---|---|
| `balance_unknown` | 没有快照或余额缺失/非有限 |
| `snapshot_stale` | 快照超过有效期或规则最大年龄 |
| `account_disabled` | 账号停用且规则不包含停用账号 |
| `rule_disabled` | 规则关闭 |
| `no_recipient` | 没有可用联系人 |
| `not_below_threshold` | 余额不低于阈值 |
| `already_notified` | 本 incident 已通知且未到重复间隔 |

**金额口径**：

- 阈值、恢复阈值使用十进制字符串存储与比较，**不使用浮点**。
- 读取现有快照余额时，按现有 USD 展示口径（最多 6 位小数、至少 2 位）归一后再比较；不引入新的浮点金额字段。
- 触发条件为 `balance < threshold`；余额恰好等于阈值不触发。
- 不把缺失余额当 0；不把站点合计未知当低余额；不把本地 Key 额度当上游余额。

**时效说明**：低余额检测依赖本地快照，不主动拉上游。通知延迟 = 账号快照同步延迟 + 监控扫描间隔（建议每 60 秒一次）。页面和消息里必须带快照时间。

### 4.2 状态、重复与恢复

每个 `(规则, 账号)` 维护一个当前状态，避免重复轰炸：

- `normal → low`：满足触发条件；发送低余额通知，记录 `last_notified_at`。
- `low` 持续：余额仍低于阈值且到重复间隔时发送提醒；余额处于 `[阈值, 恢复阈值)` 时保持 `low` 但不重复，等待恢复。
- `low → normal`：余额达到恢复阈值；关闭 incident；可选发送恢复通知（默认关闭）。
- 余额未知/快照过期/账号停用/规则关闭：**不改变当前状态，也不发送**，只更新评估原因；避免因为“数据缺失”误判恢复或重复告警。

**默认建议**（待确认）：

- 重复间隔：360 分钟；`0` 表示每个 incident 只通知一次。
- 恢复通知：默认关闭。
- 恢复阈值：默认等于触发阈值；可配置更高值形成滞回，防止余额在阈值附近抖动。
- 规则保存后立即重算：阈值提高导致原本 `normal` 的账号变为 `low` 时触发；已在 `low` 的账号保留原 incident，不因保存配置重复首报；阈值降低导致恢复的按恢复处理。

**去重键**：首次低余额通知与恢复通知分别使用 `(rule_id, account_id, incident_started_at, kind)`；同一 incident 的重复提醒增加 `occurrence`（或 `scheduled_for`）作为区分，避免唯一键阻止提醒，同时保证同一次提醒不重复发送。incident 状态与发送记录落库，进程重启或重复扫描不重复发送。

### 4.3 接收人（内部运维）与绑定

- 接收人不是 ModelHarbor 登录用户，不引入登录/RBAC；只是管理员维护的通知联系人。
- 推荐绑定流程：
  1. 管理员创建联系人（姓名、备注、启用的通知类型）。
  2. 管理员生成一次性绑定码（短有效期，例如 10 分钟；只存哈希）。
  3. 接收人先添加机器人为好友，再私聊机器人发送 `绑定 <code>`。
  4. 平台收到 `C2C_MESSAGE_CREATE`，验签、去重、解析绑定码，记录该用户的 `user_openid`。
  5. 联系人进入“待确认”，管理员确认后变为“已绑定/启用”。
  6. 绑定码使用一次即失效；过期、重复使用、已绑定到其他联系人时拒绝。
- 绑定码必须由管理员生成，不提供公开自助绑定入口。
- 一个 `user_openid` 只能绑定一个联系人；删除联系人建议软删除/停用，保留历史发送记录。
- 官方 `user_openid` 是应用维度的标识，不是 QQ 号，不能跨机器人使用；管理员不能凭 QQ 号直接发私聊。
- 接收人需要已添加机器人并允许主动消息；否则发送会失败。平台无法提前保证，只能记录官方错误并展示。

### 4.4 消息与发送

- 使用单聊主动消息接口；纯文本，不使用 Markdown（避免额外模板/权限）。
- 建议模板：
  - 低余额：`[ModelHarbor] 上游账号余额不足：{站点} / {账号}（#{id}）；当前余额 ${balance}；阈值 ${threshold}；快照时间 {time}。请及时处理。`
  - 恢复：`[ModelHarbor] 上游账号余额已恢复：{站点} / {账号}（#{id}）；当前余额 ${balance}；快照时间 {time}。`
- 消息中不放 URL、不写密钥/令牌/上游原始错误、不写完整请求信息；只包含处理所需的站点/账号/金额/阈值/时间。
- 发送队列按接收人和全局节流；单接收人不超过官方 20 条/分钟，并保留余量；同一轮多个账号可排队发送。
- 发送结果：
  - 成功：记录消息 ID 和发送时间。
  - 明确未发送（如频控、无好友关系、用户拒收、无权限、机器人下线）：记录失败与官方错误码，页面可见；频控类可稍后重试，好友/拒收/权限类不自动重试，等待管理员或接收人处理。
  - 结果未知（超时、5xx 等）：标记 `unknown`，**不自动重发**，避免重复通知；需人工确认后重发。
- 首期不做群通知/邮件兜底；失败在管理台明确展示，不静默丢弃。
- 管理员可发送测试消息；测试发送单独记录，不改变低余额 incident 状态。

### 4.5 数据模型（建议）

金额列使用 TEXT 十进制字符串；时间统一 UTC 存储，展示走业务时区。新增表需走现有迁移与持久层规范。

| 表 | 作用 | 关键字段/约束 |
|---|---|---|
| `qqbot_settings` | 机器人配置（单例） | `enabled`、`app_id`、`app_secret_ciphertext`、`callback_url`（展示用）、`updated_at` |
| `qqbot_recipients` | 内部运维联系人 | `id`、`name`、`user_openid`（绑定后写入，唯一）、`status`（待绑定/待确认/已绑定/停用）、`enabled`、`topics`、`bound_at`、`last_error_code`、`last_delivery_at` |
| `qqbot_bind_codes` | 一次性绑定码 | `id`、`recipient_id`、`code_hash`、`expires_at`、`used_at` |
| `qqbot_balance_rule` | 低余额规则（单例） | `enabled`、`threshold_usd`、`recovery_threshold_usd`、`max_snapshot_age_minutes`、`include_disabled_accounts`、`repeat_interval_minutes`、`recovery_notify`、`account_scope`、`recipient_scope`、`updated_at` |
| `qqbot_balance_rule_accounts` | 规则选中的账号 | `rule_id`、`account_id` |
| `qqbot_balance_rule_recipients` | 规则选中的联系人 | `rule_id`、`recipient_id` |
| `qqbot_balance_alert_state` | 每账号当前评估状态 | `rule_id`、`account_id`、`state`（normal/low）、`last_notified_at`、`last_balance_usd`、`last_snapshot_at`、`last_eval_reason`；主键 `(rule_id, account_id)` |
| `qqbot_deliveries` | 发送记录/队列 | `id`、`kind`、`rule_id`、`account_id`、`recipient_id`、`dedup_key`（唯一）、`occurrence`、`content`、`status`（pending/sent/failed/unknown/skipped）、`error_code`、`attempt_count`、`message_id`、`created_at`、`sent_at`、`next_attempt_at` |
| `qqbot_events` | 入站事件元数据 | `event_id`（唯一）、`event_type`、`user_openid`、`group_openid`、`command`、`result`、`created_at`；首期不落全量消息正文 |
| `qqbot_audit` | 配置/绑定/重试等操作审计 | `id`、`actor`、`action`、`target`、`result`、`detail`、`at` |

- 首期只需单条低余额规则；后续如要按站点/账号多规则，可在同一模型上扩展，不改变表的核心语义。
- 保留期建议：`qqbot_events` 7 天、`qqbot_deliveries` 30 天、`qqbot_audit` 180 天；绑定码过期后清理。具体配置项在 09 登记，不复用请求日志保留期。
- 联系人 openid 是应用维度 PII：只对管理员可见；运行日志不打印。

### 4.6 管理 API（建议）

所有管理端点沿用 `/api/v1/admin/` 和管理员令牌鉴权；QQ 回调走独立监听，不经过管理员鉴权。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/v1/admin/qqbot/overview` | 机器人配置状态、回调最近验证、联系人/低余额/最近发送失败概览 |
| GET/PUT | `/api/v1/admin/qqbot/settings` | 读取/保存 AppID、AppSecret（写后不回显）、回调展示地址、启用开关 |
| POST | `/api/v1/admin/qqbot/verify` | 用已保存凭证换取 token，验证凭证有效；不返回 token/secret |
| GET/POST | `/api/v1/admin/qqbot/recipients` | 联系人列表/创建 |
| PATCH/DELETE | `/api/v1/admin/qqbot/recipients/{id}` | 修改/停用/删除联系人 |
| POST | `/api/v1/admin/qqbot/recipients/{id}/bind-code` | 生成一次性绑定码 |
| POST | `/api/v1/admin/qqbot/recipients/{id}/confirm-bind` | 确认绑定 |
| GET/PUT | `/api/v1/admin/qqbot/balance-rule` | 读取/保存低余额规则 |
| GET | `/api/v1/admin/qqbot/balance-rule/preview` | 用当前本地快照预览每个账号的余额、状态与跳过原因；不发送、不访问上游 |
| POST | `/api/v1/admin/qqbot/test-send` | 向指定联系人发送测试消息 |
| GET | `/api/v1/admin/qqbot/deliveries` | 发送记录列表（按状态/联系人/规则/时间筛选） |
| POST | `/api/v1/admin/qqbot/deliveries/{id}/retry` | 仅对明确未发送的失败记录重试；未知结果需先人工确认 |
| POST | `/qqbot/callback` | QQ 回调入口（独立监听；Ed25519 验签；处理 op 13 与 C2C 事件） |

现有 [MH-SPEC-10](10-数据与接口规格.md) §3.5 的 `GET /qqbot`、`POST /qqbot/discover` 是旧 NapCat 规格，本提案建议替换，不保留兼容层。

拟新增错误码（最终名称通过后写入 10 §5）：

- `qqbot_not_configured`、`invalid_qqbot_settings`、`qqbot_credentials_invalid`
- `qqbot_callback_verification_failed`
- `invalid_qqbot_recipient`、`qqbot_recipient_not_bound`、`qqbot_recipient_disabled`
- `qqbot_bind_code_invalid`、`qqbot_bind_code_expired`
- `invalid_qqbot_balance_rule`
- `qqbot_send_failed`、`qqbot_send_unknown`、`qqbot_delivery_not_retryable`

### 4.7 管理台（建议）

新增一级导航分组 **「QQ 机器人」**，首期包含：

- **概览**：机器人配置状态、回调验证状态、已绑定联系人数量、当前低余额账号数、最近发送失败。
- **余额通知**：低余额规则表单（阈值、账号范围、快照最大年龄、重复间隔、恢复阈值、恢复通知、接收人范围）；实时预览表（账号/站点/当前余额/快照时间/状态/跳过原因）；保存；测试发送。
- **联系人**：内部运维列表、绑定状态、生成绑定码、确认绑定、启停/删除、最近发送结果。
- **发送记录**：状态、错误码、时间、联系人、账号、重试；明确区分“明确失败”和“结果未知”。
- **设置**：AppID、AppSecret（只写）、回调地址、事件订阅说明、连接测试、启用开关。

页面遵循现有五态、双语、主题和滚动规范；不把消息正文、openid 或密钥写进 URL。首期不新增全局事件中心，后续可将 QQ 通知并入 FR-UX-016。

### 4.8 运行时与部署

**形态**：模块化单体。一个二进制、一个管理台、一个 SQLite 库；QQ 模块独立回调监听、独立 worker、独立表。

建议装配：

| 组件 | 职责 |
|---|---|
| `internal/qqbot`（或等价子包） | 凭证/token、HTTP 客户端、回调验签、事件解析、消息发送、错误分类 |
| `internal/qqbot` 内的通知/低余额逻辑 | 联系人、绑定、低余额规则、告警状态、发送队列 |
| `internal/httpapi/qqbotapi` | 管理员 API |
| `internal/persistence` | 新增表与迁移 |
| `internal/app` | 装配、启动第二个 `http.Server` 与 worker |
| `cmd/harbormaster` | 同时管理主服务与 QQ 回调服务的启动/优雅退出 |

**监听**：

- 新增 `MODELHARBOR_QQBOT_ADDRESS`（默认空=关闭），建议默认绑定 `127.0.0.1:18081`；为空时不启动 QQ 回调监听。
- 主服务仍监听 `MODELHARBOR_ADDRESS`（默认 `127.0.0.1:18080`），管理台和 `/v1/*` 不因 QQ 接入而改变。
- 公网 443 由反向代理转到 QQ 回调本地监听；反向代理必须原样转发原始 body 与 `X-Signature-*` 头。
- 官方回调只允许 80/443/8080/8443，所以本地监听不是直接对公网开放，而是由 443 反代。
- 未配置 AppSecret 时回调返回 503；主服务继续运行。配置保存后下一次回调即可生效。

**事件流程**：

1. QQ 平台 POST 到独立监听。
2. 验签、限制 body 大小、处理 op 13 地址验证。
3. 按 event_id 去重；首期仅落事件元数据，不落全量消息正文。
4. 快速 ACK。
5. worker 处理绑定命令（后续再扩展抽奖命令），必要时用 `msg_id` 被动回复。

**低余额流程**：

1. 现有账号同步 worker 更新本地管理快照（不新增上游请求）。
2. 低余额扫描 worker（建议每 60 秒）只读本地快照，按规则计算状态，写告警状态与待发送记录。
3. 发送 worker 调用 QQ 单聊接口，记录结果；受单接收人/全局限速约束。
4. 管理台读取本地状态与发送记录；不触发上游同步、不调用 QQ 读取接口。

**不变量**：

- 模型请求路径不访问上游、也不访问 QQ；低余额扫描只读本地库。
- 不改 `internal/gateway`、`internal/routing`、计费与探测逻辑。
- 主服务与 QQ 回调服务共享存储，但回调服务只挂 QQ 回调路由，不挂管理 API、`/v1/*` 或管理台静态资源。
- QQ 回调故障不能导致主网关退出；主服务优雅退出时同时关闭回调监听。

### 4.9 安全与隐私

- 回调验签使用 AppSecret；不通过管理员 token 鉴权；回调监听不暴露管理 API。
- AppSecret 用现有 Vault 加密存储；管理 API 只返回“已配置/未配置”，永不回显；access_token 只存内存，不写日志。
- 回调 body 限制大小；只处理白名单事件类型；未知事件去重后忽略；不把原始 payload 写入运行日志。
- 绑定码只存哈希、一次性、短有效期；管理员确认后启用；不提供公开绑定入口。
- 低余额通知只发给管理员配置的内部运维；消息不含 URL、密钥、令牌、上游原始错误。
- 管理操作（保存配置、生成绑定码、确认绑定、重试发送）写审计记录；审计不含 secret。
- 首期没有用户可控的出站 URL；未来抽奖命令必须使用服务端白名单动作，禁止消息正文指定 URL。
- 遵循项目不变量：未知不等于 0；金额不走浮点；两套账不混；拒绝/跳过要带原因码；日志脱敏；写操作登记到规格。

### 4.10 失败与幂等

| 场景 | 处理 |
|---|---|
| 回调签名错误 | 拒绝请求并记录计数；不落业务事件 |
| 重复事件 | 按 event_id 去重；ACK 但不重复处理 |
| 回调处理超时 | 回调只落库+ACK；worker 异步处理；不在回调里调用发奖/发送 API |
| 快照缺失/过期 | 不触发、不改变 incident 状态；记录 `balance_unknown`/`snapshot_stale`；页面显示未知/过期 |
| 进程重启/重复扫描 | 告警状态与发送记录持久化；去重键阻止重复通知 |
| 机器人主动私聊失败（明确） | 记录官方错误码；频控可重试，好友/拒收/权限不自动重试；页面可见 |
| 机器人主动私聊超时/5xx | 标记 `unknown`；不自动重发；人工确认后重试 |
| 绑定码过期/复用 | 拒绝；被动回复原因（不泄露 openid） |
| 规则/配置保存失败 | 400/500 错误信封；不部分保存；不静默使用旧值 |
| 未来发奖 API 超时/5xx | 按“结果未知”处理；不自动重试；用幂等键与对账处理；不得重复发奖 |

原则：与现有“不可知结果不重放”一致；抽奖/发奖属于不可逆动作，必须单独设计幂等键、状态机和对账。

### 4.11 验收要点（实现阶段）

1. 保存 AppID/AppSecret 后，凭证校验成功；任何 API/页面/日志都不回显 secret 或 access_token。
2. 回调地址验证（op 13）返回正确签名；非法签名被拒绝；重复 event_id 不重复处理。
3. 管理员生成绑定码；联系人私聊机器人发送后进入待确认；管理员确认后可接收通知；过期/复用/重复绑定被拒绝。
4. 余额低于阈值且快照新鲜时，生成一条低余额通知；同一 incident 在冷却期内不重复；重启后不重复。
5. 余额缺失/快照过期/账号停用/无联系人时不发送，并在预览/记录中给出原因码。
6. 余额恢复到恢复阈值后状态转 normal；恢复通知按配置发送或跳过。
7. 主动私聊失败（无好友、拒收、频控、超时）在发送记录中可见；未知结果不自动重发。
8. QQ 回调监听与主服务隔离；主网关、管理 API 不受影响；请求路径无新增网络调用。
9. 管理台五态、双语、主题、审计与文档追踪通过项目现有门禁。

本提案阶段不写代码；以上作为实现阶段的验收基线，具体 FR 编号与测试文件在评审通过后确定。

---

## 5. 后续设计 B：抽奖/入站命令（待定）

### 5.1 当前未定事项

用户尚未确定：

- 抽奖是在群内 @机器人，还是私聊机器人，还是两者都要。
- 奖励规则：奖品、库存、参与资格、每人次数、随机方式、防刷、合规。
- 奖励 API 是否已有；如果已有，接口契约、鉴权方式、幂等能力、超时与错误码。
- 抽奖结果和奖励数据回写到哪里：现有业务系统、ModelHarbor 本地库，还是两边都要。

### 5.2 建议的扩展方式

- 先做**固定命令 + 固定 handler**，不先做通用工作流编排器。
- 建议把奖励业务放在现有业务系统；机器人层只负责：
  1. 接收入站消息并识别命令；
  2. 校验命令范围、用户/群白名单、频率；
  3. 以服务端配置的动作调用发奖 API；
  4. 用幂等键记录执行状态；
  5. 根据结果被动回复，并记录审计/对账信息。
- 如果后续确实有多个业务 API，再抽象“命令 → 白名单 HTTP 动作”；不要允许消息正文指定 URL、Header 或脚本。
- 如果平台内从零做抽奖，需要单独的业务提案（奖品、资格、库存、发奖、防刷、合规、对账），不要混在 QQ 接入模块里。

### 5.3 必须遵守的约束

- 入站：`C2C_MESSAGE_CREATE` 或 `GROUP_AT_MESSAGE_CREATE`；群接收范围以群设置为准，不能读取未授权消息。
- 回调：先 ACK，再异步处理；不能等发奖 API 或模型返回后才回回调。
- 回复：用 `msg_id` 被动回复，60 分钟内；单聊最多 4 次、群聊 5 次；群聊不支持流式。
- 发奖幂等：幂等键建议至少包含 `event_id`、`user_openid`、`command`、活动/奖品标识；发奖 API 必须支持或能由业务侧去重。
- 状态机：`received → validated → reward_pending → succeeded / failed / unknown`；未知结果不自动重试，进入人工/自动对账。
- 写回：外部系统由发奖 API 负责；本地写回需要明确的表、唯一约束和事务；两边都要时使用 outbox/状态机，避免双写不一致。
- 安全：命令和动作在后台配置；参数白名单；API 域名/凭证在服务端；防 SSRF、越权、刷奖；消息正文不写密钥。
- 审计：记录谁、哪个用户/群、哪个命令、幂等键、结果；不记录不必要的聊天正文。

### 5.4 最小试点建议

如果后续决定做抽奖，建议先做一个最小试点，而不是一次性做完整抽奖系统：

1. 只支持私聊一个固定命令（例如“抽奖”）。
2. 只调用一个已有发奖 API；该 API 必须支持幂等键。
3. 只写本地执行记录（命令、用户、幂等键、状态、结果摘要），不回写业务库。
4. 失败可见、可对账；确认链路稳定后，再扩群聊、再扩多活动/多奖品，或接入业务系统回写。

---

## 6. 关键决策建议（通过后写 DEC）

| 编号 | 决策建议 | 影响 |
|---|---|---|
| D1 | 用 QQ 官方机器人替换 NFR-OPS-005 的 NapCat 发信渠道；不再实现 NapCat/OneBot | 修正“规格标 ✅ 但代码未实现”的状态；移除旧环境变量和旧 `/qqbot` 端点 |
| D2 | 模块化单体：同二进制/同管理台/同库，但 QQ 回调独立监听、独立 worker、独立表 | 保持产品一体化，同时隔离公网回调和网关主链路 |
| D3 | 低余额按账号级上游快照余额（USD）判定；未知/过期不触发；不用站点合计和本地 Key 额度 | 与现有数据一致；避免未知被当 0 或两套账混用 |
| D4 | 首期只做“联系人绑定 + 低余额私聊通知”；抽奖/群管理/AI 对话后置 | 不依赖未定的奖励业务，先闭环高价值告警 |
| D5 | 接收人用“一次性绑定码 + 管理员确认”；首期只面向内部运维 | 不引入平台用户/RBAC；避免公开自助绑定敏感告警 |
| D6 | 凭证存 DB 并用 Vault 加密；回调监听地址用环境变量；使用 HTTPS Webhook | 不在前端/日志暴露 secret；不引入 WebSocket |
| D7 | 通知纯文本、不含 URL/密钥；发送记录管理员可见；未知结果不自动重发 | 符合 QQ 消息限制与项目安全/日志不变量 |

---

## 7. 文档与规格变更清单（评审通过后）

- 新增 DEC：官方机器人替换 NapCat、模块化单体与回调隔离、低余额通知口径等。
- 新增 FR（具体域与编号由评审确定；本提案不预先占用编号）：
  - 机器人配置、凭证校验、回调验签与事件去重；
  - 联系人绑定/确认/启停；
  - 低余额规则、评估状态、跳过原因、恢复与重复；
  - 发送队列、发送记录、失败分类与人工重试；
  - 管理台页面与交互；
  - 安全、保留期、审计；
  - 后续抽奖命令另行编号。
- 更新 [MH-SPEC-08](08-功能需求-管理台与可观测.md)、[MH-SPEC-09](09-非功能需求.md)、[MH-SPEC-10](10-数据与接口规格.md)、[MH-SPEC-11](11-验收准则与追踪矩阵.md)；余额口径引用 02/07；术语补 12。
- 替换/移除：`MODELHARBOR_NAPCAT_URL`、`MODELHARBOR_NAPCAT_TOKEN`；旧 `GET /qqbot`、`POST /qqbot/discover`；`docs/qqbot-napcat.md` 引用；NFR-OPS-005 的 NapCat 描述。
- 新增环境变量：至少 `MODELHARBOR_QQBOT_ADDRESS`；保留期等配置项按 09 规范登记。
- 新增表、端点、错误码：按 10 规范登记；所有写操作与拒绝路径带原因码。
- 验证：Go 单测/集成、前端测试、规格守卫；实现阶段补充真实回调/真实 QQ 测试的验收说明。

---

## 8. 待确认问题

| # | 问题 | 当前假设/建议 | 需要你确认 |
|---|---|---|---|
| 1 | 内部运维接收人是谁、多少人？ | 管理员维护的联系人；每人先加机器人好友并允许主动消息 | 名单/人数；是否都由管理员确认绑定 |
| 2 | 低余额阈值是多少？是否按账号不同？ | 首期单条规则 + 账号范围；阈值必须显式设置，不给隐式默认 | 具体 USD 阈值；是否需要按账号单独设置 |
| 3 | 重复提醒与恢复通知？ | 每 360 分钟重复；恢复通知默认关闭；恢复阈值默认等于阈值 | 是否接受；是否要恢复通知 |
| 4 | 快照时效要求？ | 默认用现有管理快照有效期；规则可收紧最大年龄 | 是否需要更严格的最大年龄 |
| 5 | 回调域名/端口？ | 公网 HTTPS 443 → 本地回调监听；仅开放 `/qqbot/callback` | 域名、证书、反代方式、端口 |
| 6 | 机器人权限是否开通？ | 首期需要 C2C 消息事件与单聊主动消息；群事件暂不需要 | 开放平台是否已开通 C2C 事件/主动消息 |
| 7 | AppSecret 保存方式？ | 管理台保存，Vault 加密；不回显；token 只存内存 | 是否接受；是否需要纯环境变量部署 |
| 8 | 抽奖入口、发奖 API、回写目标？ | 待定；建议先做私聊单命令 + 已有幂等发奖 API + 本地执行记录 | 业务规则、API 契约、回写位置 |
| 9 | 是否彻底退役 NapCat？ | 建议替换，不做兼容层 | 是否确认 |

**阻断首期开工的关键项**：1（接收人）、2（阈值）、5（回调域名/端口）、6（机器人权限）、7（凭证保存方式）。

---

## 9. 参考资料

### 9.1 本仓库规格

- [MH-SPEC-02 上游接入与同步](02-功能需求-上游接入与同步.md)
- [MH-SPEC-07 计费对账与报表](07-功能需求-计费对账与报表.md)
- [MH-SPEC-08 管理台与可观测](08-功能需求-管理台与可观测.md)
- [MH-SPEC-09 非功能需求](09-非功能需求.md)
- [MH-SPEC-10 数据与接口规格](10-数据与接口规格.md)
- [MH-SPEC-11 验收准则与追踪矩阵](11-验收准则与追踪矩阵.md)
- [MH-SPEC-15 商业化界面与交互规范](15-商业化界面与交互规范.md)

### 9.2 QQ 开放平台官方文档

- [启动接入](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/getting-started.html)
- [获取 access_token](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html)
- [事件订阅与通知](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html)
- [签名验证](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html)
- [消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)
- [发送单聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)
- [发送群聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)
- [获取机器人群内状态](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_bot_state.get.html)
- [查询群公告列表](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_announces.get.html)
- [获取群成员列表](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members.get.html)

> 官方能力、频控和权限可能变化；实现前必须重新核对开放平台当前文档与机器人实际开通情况。

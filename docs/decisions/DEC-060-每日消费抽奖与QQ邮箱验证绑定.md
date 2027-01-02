# DEC-060 每日消费抽奖与 QQ 邮箱验证绑定

- 状态：已采纳
- 影响需求：FR-LOTTERY-001~008、FR-QQ-012、NFR-OPS-005
- 背景：参考 `D:\monitor` 的每日消费抽奖需要迁入本项目：用户须绑定平台邮箱并完成验证码校验，按抽奖日前一完整自然日的钱包实际消耗获得随机奖励，并通过 Sub2API 管理员接口把奖励加到平台的奖励余额。参考实现直接读 Sub2API 只读库核算用量，且它的余额请求早于 Sub2API 现行余额分类契约；本项目要求 Sub2API 管理地址与 Admin Key 都是可配置项，因此不能照搬直连数据库与旧请求体。
- 决策：新增本地 `lottery_*` 持久层、`internal/lottery` 业务模块、QQ 命令队列、管理 API `/api/v1/admin/lottery/*` 与 `/lottery` 管理台；用量与用户身份走配置的 Sub2API Admin API，发放使用现行 `balance_type=reward`、`source=bot_lottery`，并以固定幂等键保证不重复入账。

## 核算与发放入口

- 抽奖资格统一取抽奖当天所在**业务时区**的前一完整自然日 `00:00–24:00`（全局业务时区，默认与项目一致；本项目部署常用 `Asia/Shanghai`）。例如业务日 2026-10-28 任意时刻抽奖，统计 2026-10-27 全天。
- 用量调用 `GET {sub2apiBaseUrl}/api/v1/admin/usage/stats`，参数 `user_id`、`billing_type=0`（只算钱包余额消耗，不含订阅）、`start_date=end_date=<前一日>`、`timezone=<业务时区 IANA 名>`、`nocache=true`，`x-api-key` 为配置的 Admin Key。只接受响应 `data.total_actual_cost` 的非负有限数字：先按 JSON 数字字符串转精确有理数，再以十进制字符串参与计算；缺失/格式异常视为失败，不补 0、不回退全量或普通余额。API 只允许在首次抽奖时按需查询；对已有当天记录的重试只读取本地记录与预算。
- 用户身份：按已验证绑定的邮箱调用 `GET /api/v1/admin/users?search=<email>&page=1&page_size=20`，对 `data.items` 中未删除用户做邮箱大小写不敏感的**精确**匹配。搜索模糊结果不算命中。
- 发放调用 `POST /api/v1/admin/users/{platformUserId}/balance`，请求头 `x-api-key`、`Idempotency-Key: qq-lottery-YYYY-MM-DD-<QQ OpenID>`，JSON 请求体 `{"balance": <数字>, "operation":"add", "notes":"QQ机器人每日抽奖奖励 YYYY-MM-DD", "balance_type":"reward", "source":"bot_lottery"}`。金额在进程内始终是精确十进制字符串，只在序列化时输出为 JSON 数字（Sub2API 当前按 float64 绑定）；`balance_type/source` 是 Sub2API 当前管理 API Key 对奖励入账的强制分类，缺省会把请求归入普通余额，不能省略。本模块不提供 set/subtract、不调用普通余额调整。
- 奖励 = `min(前一日钱包 actual_cost × 中奖比例 × 随机系数, 单人上限)`，随机系数从配置闭区间用 128 位加密随机均匀采样并保留 4 位；最终向下截到 `$0.01`、不设最低奖励；计算全程使用 `math/big` 有理数。奖励为 `$0.00` 记 `no_prize` 并消耗当天机会；每日预算按抽奖业务日的已占记录（`credited/pending/failed/unknown`）汇总；预算不足时**不写抽奖记录、不消耗当天机会**，提示稍后再试。
- 初始默认值：最低前日消费 `$10`、比例 `3%`、系数 `0.8–1.2`、单人单次上限 `$5`、每日总预算 `$50`；管理台可调整并严格校验。每人每天最多一次（`channel+external_user_id+draw_date` 唯一），幂等键另设唯一约束。

## 失败与未知

- 发放成功才写 `credited` 并返回实际奖励金额。Sub2API 明确 `401/403`（Admin Key 被拒）证明未执行，记 `failed`，用户再次发送 `/抽奖` 时复用同一幂等键与同一金额重试；失败记录仍预占当天预算，但重试自身不挤占额外预算。
- 其它发放失败（网络/超时/5xx、响应格式异常、409 幂等冲突、其它 4xx 等）均可能发生在请求已部分生效之后：记 `unknown`，不自动重放、不重新生成金额或更换幂等键；重发 `/抽奖` 只提示人工核对。`pending` 记录（进程中断或本地状态更新失败）只提示处理中/待确认，不自动补发。成功入账但本地状态更新失败时，提示已发放且联系管理员，不诱导重复抽奖。
- 抽奖查询（用户/用量）失败不落抽奖记录、不消耗机会，可稍后重新 `/抽奖`。

## 邮箱验证绑定与 SMTP

- 配置位于本地 `lottery_settings` 单例：`enabled`、`sub2apiBaseUrl`、`sub2apiAdminKey`（只写，Vault 密文）、`smtpEnabled`、`smtpHost`、`smtpPort`、`smtpUsername`、`smtpPassword`（只写，Vault 密文）、`smtpFrom`、`smtpFromName`、`smtpUseTls` 与奖励金额/比例设置。**不新增环境变量**；主密钥复用 `data/master.key` 既有 Vault。管理 API 只返回 `hasSub2apiAdminKey`/`hasSmtpPassword`，不返回任何形式的密钥，日志不写密钥、邮箱正文或上游错误原文。
- 绑定请求先规范化邮箱（去空白、转小写、格式与长度校验），确认邮箱属于目标 Sub2API 未删除用户，再要求 SMTP 已启用并配置。发送 6 位加密随机数字码，验证码只存加盐 SHA-256；验证码 5 分钟有效；同一 QQ 60 秒内不可重发；同一 QQ 每小时最多 5 次、同一邮箱（忽略大小写）每小时最多 5 次；最多输错 5 次，新码覆盖旧码并清零错误次数、重置有效期；成功后验证码立即删除。发送配额在 SMTP 调用前于事务中预占并记录 `lottery_verification_sends`，SMTP 失败仍消耗本次配额（保守防邮件风暴）。过期/超额/版本替换一律不通过；成功校验时再次确认平台用户存在。
- 持久绑定：一个 QQ 只能有一条绑定，一个邮箱只能绑定一个 QQ（`lower(email)` 唯一）；同一 QQ 验证新邮箱会替换自己的旧绑定，他人邮箱被占用则拒绝并提示。本版不提供用户自助解绑。
- SMTP 使用 Go `net/smtp`：`useTls=true` 隐式 TLS（通常 465）；`false` 明文连接后若服务器提供 STARTTLS 则升级（通常 587/25）。仅在测试/受控本地地址允许无 STARTTLS 明文。连接/读写超时 10s/20s；发送纯文本 UTF-8（RFC 2047 编码主题/发件人名、base64 正文）。管理台「发送测试邮件」只向已保存的 From（或 SMTP 用户名）发送，不接任意收件人；测试使用已保存配置，不保存草稿。

## QQ 命令队列与回复

- 仅已验签的 `C2C_MESSAGE_CREATE` / `GROUP_AT_MESSAGE_CREATE` 事件会解析命令；群聊沿用 QQ 侧 @ 机器人才触发事件。识别命令：`/绑定 <邮箱>`、`/bind <邮箱>`、`绑定邮箱 <邮箱>`；`/验证 <验证码>`、`/verify <验证码>`、`验证码 <验证码>`，以及待验证时裸 6 位数字；`/抽奖`、`抽奖`、`我要抽奖`、`参与抽奖`、`开始抽奖`、`lottery`；`/抽奖规则`、`抽奖规则`、`lotteryrules`；`/抽奖记录`、`抽奖记录`、`lotteryrecords`。普通聊天不命中。
- 事件首次落库的同一事务写入 `qqbot_command_jobs(pending)`，`event_id` 唯一去重；识别为命令的事件不写 AI 回复任务，避免同一条入站消息同时得到确定性回复与模型回复。回调不执行 SMTP/Sub2API 工作，仍立即 ACK。
- 后台 worker（复用 `MODELHARBOR_DISABLE_WORKERS` 启停，启动先恢复遗留 `sending→unknown`）每秒领取一条 `pending`；先确认目标仍存在且启用，再调用业务处理。处理失败回固定提示「操作失败，请稍后重试。」；回复统一走官方 Markdown `msg_type=2`、`markdown.content`，被动参数 `msg_id=<入站消息 ID>`、`msg_seq=1`，`qqbot_deliveries.kind=lottery_reply`；超过 2000 字符沿用截断规则。投递 `sent` 后按业务结果记 `done` 或 `failed`；投递 `failed` 记 `failed`；投递 `unknown` 记 `unknown` 且永不自动重放。命令任务及抽奖/绑定记录不随 QQ 事件 30 天保留清理。

## 与参考实现（D:\monitor）的差异

| 项 | 参考实现 | 本项目 | 原因 |
|---|---|---|---|
| 用量取数 | 直连 Sub2API 只读 PostgreSQL 汇总 `usage_logs` | 调用配置的 Sub2API `GET /admin/usage/stats`（`billing_type=0`，业务时区整日） | 用户要求 Sub2API 参数一致且 Admin Key 可配置；本模块不持有数据库连接信息，避免第二套取数口径与凭据 |
| 余额入账 | 旧版只发 `balance/operation/notes` | 额外发 `balance_type=reward`、`source=bot_lottery`，固定幂等键 | 对齐 Sub2API 现行 Admin API 奖励分类，奖励金额来源可区分，且普通余额不被误加 |
| 预算不足 | 参考实现可能记未中奖/占用机会 | 不写抽奖记录、不消耗当天机会 | 预算不足是临时容量约束，不应让用户永久失去当天资格 |
| 未知结果 | 仅区分失败/已发，失败可按幂等键重试 | 只有 401/403 记明确 `failed`；其余模糊错误及 409 记 `unknown`，不自动重放；`failed` 重试不额外占预算 | 遵守「未知不等于未执行」与未知不重放不变量 |
| 邮箱绑定资格 | 允许 `<QQ号>@qq.com` 自动可信或历史绑定 | 一律要求显式邮箱 + 验证码完成 Sub2API 注册用户核验 | 本次用户明确要求抽奖绑定邮箱并验证；更严格避免未验证身份取得奖励 |
| 触发范围 | 仅指定群/群临时会话 | 任意已启用 C2C 目标或已验签群 @ 事件（仍需机器人已启用并收到事件） | 本项目管理面只有 QQ 目标与通知规则，没有参考实现的「指定群」抽奖配置；不引入第二套群白名单。可按部署侧目标启停控制 |
| 验证码摘要 | Spring Security 编码/HMAC | 随机盐 + SHA-256；随机数来自 `crypto/rand`；5 分钟/60 秒/小时配额/5 次错误规则相同 | 无新增依赖，验证码只存摘要与过期时间 |

## 后果与边界

- 每次首次抽奖多两次 Sub2API 管理 API 往返（用户搜索 + 用量统计），发放再一次；仅管理员触发/用户主动 `/抽奖` 时发生，回调与模型网关请求路径不引入这些调用。Sub2API 尚未提供 `usage/stats` 的部署无法抽奖（提示稍后重试），不回退到错误的普通用量或本地估算。
- 管理台提供活动设置、抽奖记录、邮箱绑定、命令队列四个只读/配置页签；列表邮箱与裸验证码在页面脱敏，但管理 API 对管理员仍返回完整绑定邮箱与抽奖邮箱（无普通用户端点），管理员鉴权是唯一边界。
- 无新增环境变量、无新增第三方依赖。SMTP 真实投递、目标 Sub2API 版本兼容与 QQ 真实被动回复窗口仍是人工验收项；本机测试使用进程内 fake SMTP、fake Sub2API 与 fake QQ。
- 测试证据：`internal/lottery/lottery_test.go`（命令解析、精确奖励/向下截断、业务时区窗口、Sub2API 契约与错误分类、SMTP 报文与本地投递、绑定/冷却/过期/限流、抽奖预算/幂等/未知不重放/401 重试）、`internal/persistence/lottery_test.go`（表、默认值、Vault 加密、码摘要/限流、唯一约束、命令领取与恢复）、`internal/qqbot/commands_test.go`（回调入队不触发 AI、worker Markdown 被动回复、普通聊天仍走 AI、未知不重放、失败提示）。

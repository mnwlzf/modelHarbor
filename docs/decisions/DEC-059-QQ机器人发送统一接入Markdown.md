# DEC-059 QQ 机器人发送统一接入 Markdown

- 状态：已采纳
- 日期：2027-01-02
- 影响需求：FR-QQ-005、FR-QQ-008、FR-NTF-003、FR-NTF-004、NFR-OPS-005
- 依据：[QQ 官方 Markdown 消息](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/markdown.html)、[消息类型](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/overview.html)、[DEC-055](DEC-055-QQ官方机器人能力接入与回调隔离.md)、[DEC-056](DEC-056-通用通知与余额不足提醒.md)

## 背景

用户要求 QQ 机器人的所有发送入口都能使用 Markdown 渲染。此前 ModelHarbor 的客户端统一发送 `msg_type=0` + `content`，QQ 端按纯文本显示 `**`、标题和列表符号。QQ 官方文档（2026-04-23 能力更新）说明单聊、群聊自定义 Markdown 已开放给所有机器人，无需单独申请模板；频道场景仍需邀请开通。本项目目标只有 `c2c` 与 `group`。

## 决策

1. **所有主动发送统一使用自定义 Markdown。** `internal/qqbot` 的消息客户端调用改为 `SendMarkdown`，请求体使用 `msg_type=2` 与 `markdown.content`，不再发送 `msg_type=0`/顶层 `content`。手动发送、通知渠道测试、余额不足/恢复通知及其重复提醒都走同一条 `SendAs → SendMarkdown` 路径，没有某个入口仍为纯文本。
2. **不引入模板。** 使用官方自定义 Markdown `markdown.content`，不保存 `custom_template_id`/`params`，不新增配置项、表或接口字段；现有 `POST /qqbot/send {targetId, content}` 的 `content` 现在是原始 Markdown 文本，校验仍为去首尾空白后 1–2000 字符。手动输入不做转义或 HTML 渲染，管理员写的 Markdown 原样交给 QQ。
3. **通知使用结构化 Markdown 并转义动态标签。** 余额不足/恢复通知生成标题（加粗）与站点、账号、模型、余额、阈值、快照时间的列表。站点/账号/模型/接收人名称中的 Markdown 控制字符由 `EscapeMarkdownText` 转义，避免名称改变列表或标题结构；金额仍用十进制字符串。若富文本布局超过 2000 字符，退回同一事实的紧凑单行，仍按 Markdown 发送。通知 `content` 快照保存原始 Markdown 源文本，供管理台与重试使用。
4. **结果分类与安全边界不变。** 2xx 且有消息 id 为 `sent`；明确 4xx 为 `failed`；5xx、超时、网络、2xx 无 id 仍为 `unknown`，未知不自动重试或切换为纯文本重发。QQ 对 Markdown 权限/内容的明确拒绝按普通失败展示，可由管理员处理；不自动回退纯文本，因为无法在未知结果下证明不会重复。原有 QQ 入站事件仍按收到的原始内容存储/展示，不在管理台渲染 Markdown。
5. **管理台文案同步。** QQ 目标页「发送消息」标明内容按 QQ Markdown 发送并提示常用语法；全局设置机器人页、通知规则与投递流程不变。发送记录/通知投递仍显示原始内容文本，不在后台预览中执行 Markdown。

## 与参考实现/既有决策的差异

- 参考实现没有可复用的该能力；本实现依据 QQ 官方当前单聊/群聊自定义 Markdown 说明。
- DEC-055 记录的首期纯文本 `msg_type=0` 发送由本决策替换；DEC-056 的余额通知纯文本模板改为 Markdown 模板。历史发送记录、DEC 文本与旧验收证据不回写，现行规格以本决策为准。
- 不使用 Markdown 模板消息（`custom_template_id`/`params`），不扩展到频道；频道能力需要邀请，本项目没有频道目标。

## 后果

- QQ 单聊/群聊中的标题、加粗、列表、引用、链接等由 QQ 客户端渲染；管理台发送记录仍展示 Markdown 源文本。
- 现有纯文本内容仍是合法 Markdown，可直接输入；包含特殊字符的动态通知标签会显示为原字符而不是生效的 Markdown 语法。
- 不新增环境变量、数据库迁移或网络依赖；仍只通过既有 QQ 发送接口出网，模型请求路径不访问 QQ。
- 真实 QQ 渲染、Markdown 权限与 4xx 文案仍需真实 AppID/AppSecret 和目标人工验收；离线 mock 只能证明请求体与分类。

## 验证

- `internal/qqbot/client_test.go`：断言 `msg_type=2`、`markdown.content` 保留 Markdown 文本、无旧顶层 `content`，并覆盖群聊路径与错误分类。
- `internal/qqbot/service_test.go`：手动发送请求体为 Markdown，发送记录保留原始 Markdown。
- `internal/domain/markdown_test.go`：动态标签转义。
- `internal/persistence/notifications_test.go`：余额通知 Markdown 结构与动态名称转义。
- `internal/e2e/qqbot_test.go`：真实装配手动发送到本地假 QQ 的 Markdown 请求体。
- `internal/e2e/notifications_test.go`：测试通知与余额通知都发送 `msg_type=2`，并继续校验未知/重试语义。
- 前端 `web/tests/qqbot.test.ts`：手动发送表单双语 Markdown 提示。

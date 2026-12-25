# DEC-046 公告正文安全渲染引入 Marked 与 DOMPurify

- 状态：已采纳（本地已读与标题行内渲染的后续边界见 DEC-049）
- 日期：2026-12-24
- 影响需求：FR-UI-040、FR-UP-044、FR-FE-006、FR-UI-010、FR-LIB-005、FR-LIB-008
- 背景：Sub2API 的 `UserAnnouncement.content` 是上游管理员编写的 Markdown/HTML（参考实现用
  `marked` + `DOMPurify` 后 `v-html` 渲染）。本仓库公告页初版按纯文本 `pre-wrap` 展示，
  标题、列表、代码块、表格与链接语法会原样暴露而丢失格式；用户明确要求 HTML/Markdown
  需要渲染。上游内容是不可信输入，直接 `dangerouslySetInnerHTML` 会有 XSS；渲染图片/iframe
  还会让管理员打开公告页时浏览器直连第三方，违反 FR-UI-010「无浏览器侧外部请求」。
- 决策：
  1. 新增直接依赖 `marked@^17.0.6`（MIT）与 `dompurify@^3.5.2`（MPL-2.0 OR Apache-2.0），
     仅用于公告页懒加载 chunk，不进入首屏。`marked` 是公告 Markdown/GFM 与原始 HTML 的
     解析器；`DOMPurify` 是白名单净化器。两者均可从 `announcement-markdown.ts` 单点替换。
  2. 公告卡片摘要与 Drawer 详情共用 `renderAnnouncementHtml(content)`：`marked.parse` 使用
     `gfm: true`、`breaks: true`、`async: false` → `DOMPurify.sanitize` 白名单 → 外链
     `target="_blank" rel="noopener noreferrer nofollow"` 加固。
  3. 白名单仅允许 `a/p/br/hr/strong/b/em/i/del/s/blockquote/code/pre/ol/ul/li/h1~h6/
     table/thead/tbody/tr/th/td`，属性仅 `href/title/start/align/colspan/rowspan/scope`；
     禁用 `script/noscript/img/picture/source/video/audio/iframe/object/embed/form/input/
     button/select/textarea/style/link/meta/base/svg/math`；`ALLOW_DATA_ATTR=false`、
     `ALLOW_ARIA_ATTR=false`。不设置 `USE_PROFILES`（DOMPurify 明确提示它会覆盖
     `ALLOWED_TAGS`/`ALLOWED_ATTR`，初版运行时验证发现该告警后移除）。
  4. 图片、音视频与嵌入被移除，不渲染远程资源；页面因此不产生第三方请求。正文保留上游原文，
     只在展示时净化，不回写 `content`。
- 与参考实现的差异：Sub2API 使用 `marked@^17.0.1` + `dompurify@^3.5.0`，只调用
  `DOMPurify.sanitize(html)` 默认配置并 `v-html` 渲染。本仓库升级到当前解析版本
  `17.0.6`/`3.5.2`，并收窄为明确白名单、禁用媒体/嵌入与 data 属性；这是为了同时满足
  FR-UI-010（浏览器不直连第三方）与更小的 XSS 暴露面。公告仍不可编辑、不写回上游标记已读；
  管理员在本项目的本地已读由 DEC-049 单独记录，不改变本决策的正文白名单。
- 备选与未选原因：
  - `react-markdown` + `rehype-raw` + `rehype-sanitize`：需三套依赖且要额外配置 schema，
    与本项目参考实现不一致；不选。
  - 自研 Markdown 解析/正则过滤：保真度差、XSS 风险高，违反 FR-LIB-002；不选。
  - 服务端渲染 HTML：需新增写/缓存路径且仍需净化，收益不足；不选。
  - 纯文本：格式丢失，已被用户明确否定。
- 体积与维护：
  - 公告页懒加载 JS 由 17.39 kB 增至 91.55 kB（gzip 5.73 → 31.19 kB），CSS 3.95 → 5.87 kB
    （gzip 1.12 → 1.56 kB）；只有访问 `/announcements` 才下载该 chunk。`marked` 无运行时
    传递依赖；`dompurify` 仅可选类型依赖 `@types/trusted-types`。
  - `marked` MIT；`DOMPurify` 双许可 MPL-2.0 OR Apache-2.0（允许分发）。两者均活跃维护，
    DOMPurify 是 Sub2API 已在用的成熟净化库；若更换解析器只需改
    `web/src/features/announcements/announcement-markdown.ts` 与两条测试。
  - `npm audit --omit=dev`：新增依赖未被标记漏洞；报告中的 3 个 high 均来自既有
    `@ant-design/pro-components → @ant-design/pro-layout → path-to-regexp` 链，属既有依赖
    问题，不在本次变更范围；未借本次变更加入任何新豁免。
- 后果：公告标题、强调、列表、引用、代码块、GFM 表格和链接恢复格式；未知/恶意 HTML 被
  白名单净化，图片/嵌入不加载，外链新标签页打开。安全性取决于 DOMPurify 白名单；若以后允许
  图片、视频或第三方嵌入，必须重新评估 FR-UI-010 与资源代理方案，不能直接放宽本配置。
- 验证：
  - `web/tests/announcements.test.ts` **11/11**：新增「Markdown/原始 HTML 转为
    h1/strong/em/code/blockquote/pre/table/span」与「白名单只允许既定标签、明确禁用
    script/img/iframe/style/form/svg/video、不用 USE_PROFILES、配置 `marked` + `DOMPurify`
    + 外链加固」两项。
  - `node --test tests/*.test.ts` **378/378**、`tsc -b`、i18n/ui/theme/lint、`vite build` 通过。
  - 临时 `jsdom` 实例（未写入依赖）运行真实渲染管线：`<script>/<img onerror>/<iframe>/
    <style>` 被移除，`javascript:` 链接 href 被清空，`h1/strong/table` 保留，外链含
    `target="_blank"` 与 `noopener noreferrer nofollow`；同时发现并处理了
    `USE_PROFILES` 覆盖白名单的 DOMPurify 告警。
  - 规格：`node scripts/check-spec.mjs --strict`（含 `--code internal`、`--code web/src`）通过。

# 上游 Key 页面重做 · 4 套设计提案

> 状态：已选定 **01 的布局 + 04 的配色**，并已按这个方向落地到应用。
> 最初的四套是脱离现行规范限制的独立视觉探索；当前实现见
> [implemented-key-workbench.png](shots/implemented-key-workbench.png)、
> [implemented-all-keys.png](shots/implemented-all-keys.png) 与
> [implemented-overview.png](shots/implemented-overview.png)。

先看总览：[design-review.png](shots/design-review.png)（或打开 [index.html](index.html) 点击进入各套交互稿）。

## 这轮解决什么

- 演示同一个站点：3 个账号，分别有 12 / 9 / 3 个 Key，共 24 个、16 个启用。
- **设计假设：7 是首屏默认条数，不是数据上限。** 每个账号先展示 7 个，但总数、剩余数量、完整清单入口都必须明确可见。
- 完整清单分别用右侧抽屉、全屏侧滑或翻页承接；不是把第 8 个 Key 静默截掉。
- 启停、分组 / 倍率、配额 / 已用、到期、模型目录、计费入口都保留在页面里；未知金额显示 `—`，不当成 0。
- 交互稿自带演示数据，不包含真实密钥。状态都有文字，不只靠颜色。

## 四套方向

| # | 方向 | 布局 / 交互模型 | 7 条之后 | 最适合 | 取舍 |
|---|---|---|---|---|---|
| 01 | **聚光工作台 · Aperture** | 左侧账号卡 + 右侧单个账号工作台；暖白、聚光橙、圆润卡片 | 7 条后接「还有 5 个 Key · 查看全部」→ 右侧抽屉 | 日常增删改查、按账号管理 | 最稳、层级最清楚；一次只聚焦一个账号，横向对照要切换 |
| 02 | **七格阵列 · Nightshift** | 4 列卡片墙；深色玻璃 + 荧光绿 | 7 张 Key 卡 + 第 8 张「其余 5 个」磁贴 → 侧滑档案 | 巡检、看进度和状态、强调视觉冲击 | 扫视最快、最「新」；卡片承载有限，信息密度较低 |
| 03 | **Key 总账 · Ledger** | 纸质账本质感；高密度表格、行号、勾选与批量栏 | 每页 7 条，固定分页；底部始终有「1–7 / 12」 | 重度运营、搜索筛选、批量处理 | 最省空间、可扩展最多条；严肃、卡片感少 |
| 04 | **并排泳道 · Lanes** | 三栏并排，一个账号一栏，淡紫柔和色彩 | 每栏 7 个 + 栏尾「其余 5 个」→ 该账号完整清单 | 少量账号横向对照数据 | 三个账号同时可见、最轻快；账号多了需要横向滚动，单卡较窄 |

**我的首选是 01**：它在“多 Key 不丢”和每天都要操作的效率之间最平衡。若希望一眼看上去就更像新系统，选 02；如果运营强度高，选 03。也可以选一套主结构，再借另一套的局部。

## 可交互稿

- [01 聚光工作台](option-a.html)：点击左侧账号切换；点击橙色余量条或「查看全部 12 个」打开完整清单；`Esc` / 遮罩关闭。
- [02 七格阵列](option-b.html)：点击账号标签切换；点击「+5」磁贴或「查看全部 12 个」打开完整档案。
- [03 Key 总账](option-c.html)：点击账号标签切换；用表底分页进入第 2 页；`?page=2` 可直接复现第 2 页。
- [04 并排泳道](option-d.html)：三个账号同时展开；点击各栏底部「其余 N 个 Key」打开该账号的完整清单。

总览中的四张截图是 1600 × 1000 首屏；`shots/option-*-all.png` / `option-c-page2.png` 是对应「第 8 个 Key 之后」的状态。

## 文件

- [index.html](index.html)：评审总览 / 点击各截图进入交互稿
- [shots/design-review.png](shots/design-review.png)：四套方向同屏总览
- `option-a.html` … `option-d.html` + `assets/a.css` … `assets/d.css`：四套独立可交互稿
- `shots/option-a.png` … `option-d.png`：四套首屏截图
- `build.mjs`：重新生成四个 HTML（演示数据在文件顶部）

重新生成页面：

```powershell
node build.mjs
```

## 本轮不包含

这是方向稿，不是最终视觉规格：窄屏 / 移动端、明暗双态覆盖、逐项动效、所有表单弹窗、空 / 加载 / 错误状态和完整键盘路径都留到选定方向后细化。真实接口能力也以选定后的实现评估为准。

## 最终落地（2026-12-20）

最终选定 **01 的布局 + 04 的配色**，已经落到真实页面：

- 上游 Key 页面：[SiteKeysPage.tsx](../../web/src/features/upstream/SiteKeysPage.tsx) + [site-keys.css](../../web/src/features/upstream/site-keys.css)
- 全站浅色主题：[harbor.json](../../web/src/theme/presets/harbor.json)（primary `#655BFF`、sidebar `#F4F1FF`、page `#F3EFFC`、surface `#FBFAFF`、text `#28233C`、border `#C9BBE6`）；暗色覆盖不变
- 真实运行截图：[账号工作台](shots/implemented-key-workbench.png) · [完整 Key 抽屉](shots/implemented-all-keys.png) · [新色板下的运行概览](shots/implemented-overview.png)
- 验证（合并 `origin/main` 后）：`npm run check`（143/143）、`npm run build`、`scripts/web-smoke.ps1`（9 个 Key 的首屏 7 条、余量、完整抽屉、账号切换）和 `node scripts/check-spec.mjs --code web/src` 均通过

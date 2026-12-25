"""Generate the canvas-first process-node prototype using the real process data."""

import html
import json
from pathlib import Path

BASE = Path(__file__).resolve().parent
PROCESS = BASE.parent
PROJECT = PROCESS.parents[1]
ICON_ROOT = PROJECT / "web" / "node_modules" / "@ant-design" / "icons-svg" / "inline-svg"

RAW = json.loads((PROCESS / "process-data.json").read_text(encoding="utf-8"))
BASE_CSS = (PROCESS / "prototype.css").read_text(encoding="utf-8")
CANVAS_CSS = (BASE / "canvas.css").read_text(encoding="utf-8")
JS = (BASE / "canvas.js").read_text(encoding="utf-8")

NODE_KEYS = ["id", "num", "name", "eyebrow", "tone", "metric", "metricUnit", "headline", "caption", "states", "defaultState", "rowKind"]
ROW_KEYS = ["id", "model", "protocol", "site", "account", "tokenName", "stageLabel", "stageTone", "nextAction", "blocker", "whenText", "demand7d"]
EVENT_KEYS = ["id", "model", "protocol", "site", "account", "tokenName", "tierLabel", "status", "statusLabel", "when", "durationMs", "errorCode", "httpStatus"]

PAYLOAD_DATA = {
    "meta": RAW["meta"],
    "nodes": [{key: node.get(key) for key in NODE_KEYS} for node in RAW["nodes"]],
    "membership": RAW["membership"],
    "rows": [{key: row.get(key) for key in ROW_KEYS} for row in RAW["rows"]],
    "events": [{key: event.get(key) for key in EVENT_KEYS} for event in RAW["events"]],
}
(BASE / "canvas-data.json").write_text(json.dumps(PAYLOAD_DATA, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
PAYLOAD = json.dumps(PAYLOAD_DATA, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


def esc(value):
    return html.escape(str(value), quote=True)


def fmt(value):
    return f"{int(value):,}"


def icon(name, kind="outlined"):
    svg = (ICON_ROOT / kind / f"{name}.svg").read_text(encoding="utf-8").strip()
    return svg.replace("<svg ", '<svg class="ic" width="1em" height="1em" aria-hidden="true" ', 1)


def nav_html():
    groups = [
        ("总览", [("运行概览", "dashboard"), ("公告", "bell")]),
        ("上游", [("站点", "cloud-server"), ("账号", "team")]),
        ("分发", [("模型池与路由", "branches"), ("分发 Key", "key"), ("Key 模型映射", "node-index")]),
        ("用量与费用", [("请求日志", "file-search"), ("金额与消费", "dollar"), ("盈亏分析", "rise"), ("价格核查", "tags"), ("缓存与复用", "thunderbolt")]),
        ("运行", [("模型探测", "aim"), ("日志探测", "file-search")]),
        ("设置", [("全局设置", "setting")]),
    ]
    out = []
    for label, items in groups:
        out.append(f'<div class="nav-label">{esc(label)}</div>')
        for item_label, icon_name in items:
            active = " active" if item_label == "模型探测" else ""
            out.append(f'<div class="nav-item{active}">{icon(icon_name)}<span>{esc(item_label)}</span></div>')
    return "\n".join(out)


HTML = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ModelHarbor · 调度流程画布 · 真实数据交互原型</title>
<style>
{BASE_CSS}
{CANVAS_CSS}
</style>
</head>
<body>
<div class="app">
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-logo">{icon("deployment-unit")}</div>
      <div class="brand-copy">
        <div class="brand-name">ModelHarbor</div>
        <div class="brand-tag">多上游模型网关</div>
      </div>
    </div>
    <nav class="menu">{nav_html()}</nav>
  </aside>
  <div class="workspace">
    <header class="topbar">
      <div class="top-left">
        <div class="menu-btn">{icon("menu-fold")}</div>
        <i class="top-divider"></i>
        <div class="crumbs">
          <span class="home">{icon("dashboard")}</span>
          <span class="sep">/</span><span>运行</span>
          <span class="sep">/</span><span>模型探测</span>
          <span class="sep">/</span><span class="current">调度流程画布</span>
        </div>
      </div>
      <div class="top-right">
        <div class="tzchip">{icon("clock-circle")}<span>业务时区：Asia/Shanghai</span></div>
        <div class="icon-btn">{icon("search")}</div>
        <div class="lang"><span>简体中文</span><i class="lang-caret"></i></div>
        <div class="icon-btn">{icon("moon")}</div>
        <div class="icon-btn">{icon("logout")}</div>
      </div>
    </header>
    <main class="page canvas-page">
      <section class="page-head canvas-page-head">
        <div>
          <div class="eyebrow-row">
            <span class="eyebrow">RUNTIME / FLOW CANVAS</span>
            <span class="draft-badge">画布 + 流程节点</span>
          </div>
          <h1>调度流程画布</h1>
        </div>
        <div class="head-meta">
          <span class="meta-chip solid"><i class="pulse"></i>真实快照 {esc(PAYLOAD_DATA["meta"]["capturedAtLocal"][11:19])}</span>
          <span class="meta-chip">{fmt(PAYLOAD_DATA["meta"]["total"])} 条活跃证据</span>
          <span class="meta-chip">每 15 秒一轮</span>
          <a class="btn" style="text-decoration:none" href="../调度流程原型.html">打开节点流程版</a>
        </div>
      </section>

      <section class="canvas-shell" aria-label="调度流程画布">
        <div class="canvas-viewport" id="canvasViewport">
          <div class="canvas-world" id="canvasWorld">
            <svg class="canvas-edges" id="canvasEdges" viewBox="0 0 1420 730" aria-hidden="true"></svg>
            <div class="canvas-nodes" id="canvasNodes"></div>
            <div class="canvas-edge-labels" id="canvasEdgeLabels"></div>
          </div>

          <div class="canvas-toolbar" role="toolbar" aria-label="画布缩放">
            <span class="canvas-toolbar-label">画布</span>
            <button type="button" class="canvas-tool" id="zoomOut" aria-label="缩小">−</button>
            <span class="canvas-zoom-label" id="zoomLabel">100%</span>
            <button type="button" class="canvas-tool" id="zoomIn" aria-label="放大">+</button>
            <span class="canvas-toolbar-divider"></span>
            <button type="button" class="canvas-fit" id="fitCanvas">适应画布</button>
          </div>

          <div class="canvas-hint">拖动空白处平移 · Ctrl + 滚轮缩放 · 点击节点查看状态与实例</div>
          <div class="canvas-status">
            <span class="canvas-status-dot"></span>
            <span><b>5</b> 个阶段节点 · <b>2</b> 个等待分支 · <b>1</b> 条循环</span>
            <span class="canvas-status-sep"></span>
            <span>真实快照 {esc(PAYLOAD_DATA["meta"]["capturedAtLocal"][5:16])}</span>
          </div>

          <div class="canvas-minimap" aria-hidden="true">
            <div class="minimap-nodes" id="minimapNodes"></div>
            <div class="minimap-view" id="minimapView"></div>
          </div>
        </div>

        <aside class="canvas-inspector" id="inspector" aria-hidden="true" aria-labelledby="inspectorTitle">
          <header class="inspector-head">
            <div>
              <div class="inspector-kicker">NODE INSPECTOR</div>
              <h2 id="inspectorTitle"></h2>
              <p id="inspectorDesc"></p>
            </div>
            <button type="button" class="inspector-close" id="inspectorClose" aria-label="关闭节点面板">×</button>
          </header>
          <div class="inspector-states" id="inspectorStates"></div>
          <div class="inspector-list-head">
            <span id="inspectorStateTitle"></span>
            <span class="inspector-count" id="inspectorCount"></span>
          </div>
          <div class="inspector-list" id="inspectorList"></div>
          <footer class="inspector-pager">
            <button type="button" class="inspector-page" id="inspectorPrev">‹ 上一页</button>
            <span id="inspectorPage">第 1 / 1 页</span>
            <button type="button" class="inspector-page" id="inspectorNext">下一页 ›</button>
          </footer>
        </aside>
      </section>
    </main>
  </div>
</div>
<noscript>这个交互原型需要启用 JavaScript 才能操作画布节点。</noscript>
<script>window.__CANVAS__ = {PAYLOAD};</script>
<script>
{JS}
</script>
</body>
</html>
"""

out = BASE / "调度流程画布.html"
out.write_text(HTML, encoding="utf-8")
print("wrote", out.name, out.stat().st_size, "bytes")
print("canvas-data.json", (BASE / "canvas-data.json").stat().st_size, "bytes")

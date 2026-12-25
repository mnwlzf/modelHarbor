(() => {
  "use strict";

  const DATA = window.__CANVAS__;
  if (!DATA) throw new Error("canvas data missing");

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const fmt = (value) => Number(value || 0).toLocaleString("en-US");
  const esc = (value) =>
    String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  const TONE = {
    good: "#39b887",
    danger: "#e36a62",
    warning: "#e2a13f",
    info: "#4e9ed9",
    accent: "#7669ff",
    muted: "#aaa3c0",
  };

  const nodeById = new Map(DATA.nodes.map((node) => [node.id, node]));

  const POSITIONS = {
    entry: { x: 30, y: 170, w: 230, h: 142 },
    queue: { x: 320, y: 60, w: 230, h: 142 },
    gates: { x: 610, y: 200, w: 230, h: 142 },
    execute: { x: 900, y: 60, w: 230, h: 142 },
    next: { x: 1190, y: 200, w: 230, h: 142 },
    skip: { x: 45, y: 470, w: 200, h: 88 },
    wait: { x: 625, y: 480, w: 210, h: 88 },
  };

  const BRANCH_NODES = {
    skip: {
      id: "skip",
      num: "↳",
      name: "跳过本轮",
      eyebrow: "退出本轮",
      tone: "muted",
      metric: "36",
      metricUnit: "条已停用",
      headline: "站点 / 账号 / Key / 探测开关 / 自动探测不满足",
      micro: ["不联网 · 不消耗预算"],
      targetNode: "entry",
      targetState: "disabled",
    },
    wait: {
      id: "wait",
      num: "↳",
      name: "等待窗口",
      eyebrow: "暂不进入执行",
      tone: "warning",
      metric: "100",
      metricUnit: "条等待中",
      headline: "失败 / 重试项还在退避，先等下一轮",
      micro: ["退避等待 100"],
      targetNode: "gates",
      targetState: "waiting",
    },
  };

  const EDGES = [
    { id: "entry-queue", from: "entry", to: "queue", d: "M260 241 C292 241 288 131 320 131", color: "#a99dff", marker: "main", label: "1,086 可进入", labelPos: [292, 188] },
    { id: "queue-gates", from: "queue", to: "gates", d: "M550 131 C582 131 578 271 610 271", color: "#a99dff", marker: "main", label: "518 条待命", labelPos: [581, 199] },
    { id: "gates-execute", from: "gates", to: "execute", d: "M840 271 C872 271 868 131 900 131", color: "#a99dff", marker: "main", label: "下一轮可放行 2", labelPos: [871, 199] },
    { id: "execute-next", from: "execute", to: "next", d: "M1130 131 C1162 131 1158 271 1190 271", color: "#a99dff", marker: "main", label: "通过 63 · 其他 39", labelPos: [1160, 199] },
    { id: "next-queue", from: "next", to: "queue", d: "M1305 342 C1305 690 435 690 435 202", color: "#9588e8", marker: "loop", kind: "loop", label: "写下结果 · 释放名额 · 下一轮重新判断", labelPos: [870, 664] },
    { id: "entry-skip", from: "entry", to: "skip", d: "M145 312 C145 382 145 400 145 470", color: "#b0869d", marker: "branch", kind: "branch", label: "36 已停用", labelPos: [145, 390] },
    { id: "gates-wait", from: "gates", to: "wait", d: "M725 342 C725 408 730 424 730 480", color: "#d9a24c", marker: "warn", kind: "branch", label: "100 等待窗口", labelPos: [728, 410] },
  ];

  const state = {
    selectedNode: null,
    targetNode: null,
    targetState: null,
    page: 1,
    pageSize: 10,
    view: { x: 0, y: 0, k: 1 },
    drag: null,
  };

  const world = $("#canvasWorld");
  const viewport = $("#canvasViewport");

  function renderNodes() {
    const nodes = [
      ...DATA.nodes.map((node) => ({ ...node, isBranch: false })),
      ...Object.values(BRANCH_NODES).map((node) => ({ ...node, isBranch: true })),
    ];
    $("#canvasNodes").innerHTML = nodes
      .map((node) => {
        const pos = POSITIONS[node.id];
        const tone = TONE[node.tone] || TONE.muted;
        const micro = node.isBranch
          ? node.micro.map((text) => `<span class="node-micro">${esc(text)}</span>`).join("")
          : node.states
              .filter((item) => item.count > 0)
              .slice(0, 2)
              .map((item) => `<span class="node-micro">${esc(item.label)} ${fmt(item.count)}</span>`)
              .join("");
        return `
          <button type="button" class="flow-card ${node.isBranch ? "branch" : ""}" data-node="${esc(node.id)}" aria-pressed="${state.selectedNode === node.id}" style="left:${pos.x}px;top:${pos.y}px;width:${pos.w}px;height:${pos.h}px;--tone:${tone}">
            <span class="node-top"><span class="node-num">${esc(node.num)}</span><span class="node-dot"></span><span class="node-name">${esc(node.name)}</span><span class="node-eyebrow">${esc(node.eyebrow || "")}</span></span>
            <span class="node-metric">${esc(node.metric)}<span class="unit">${esc(node.metricUnit)}</span></span>
            <span class="node-headline">${esc(node.headline)}</span>
            <span class="node-foot">${micro}</span>
          </button>`;
      })
      .join("");
  }

  function renderEdges(selected = state.selectedNode) {
    const colors = {
      main: "#a99dff",
      loop: "#9588e8",
      branch: "#b0869d",
      warn: "#d9a24c",
    };
    const defs = `<defs>${Object.entries(colors)
      .map(
        ([key, color]) =>
          `<marker id="arrow-${key}" viewBox="0 0 10 10" refX="8.4" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${color}"/></marker>`
      )
      .join("")}</defs>`;
    const paths = EDGES.map((edge) => {
      const connected = !selected || edge.from === selected || edge.to === selected;
      return `<path id="edge-${edge.id}" class="edge-path ${edge.kind || ""} ${connected ? "" : "dim"} ${selected && connected ? "hot" : ""}" d="${edge.d}" stroke="${edge.color}" marker-end="url(#arrow-${edge.marker})" />`;
    }).join("");
    $("#canvasEdges").innerHTML = defs + paths;
    $("#canvasEdgeLabels").innerHTML = EDGES.map(
      (edge) =>
        `<span class="canvas-edge-label ${edge.kind || ""}" style="left:${edge.labelPos[0]}px;top:${edge.labelPos[1]}px">${esc(edge.label)}</span>`
    ).join("");
  }

  function renderMinimapNodes() {
    const nodes = [
      ...DATA.nodes.map((node) => ({ id: node.id, tone: node.tone })),
      ...Object.values(BRANCH_NODES).map((node) => ({ id: node.id, tone: node.tone })),
    ];
    const sx = 178 / 1420;
    const sy = 78 / 730;
    $("#minimapNodes").innerHTML = nodes
      .map((node) => {
        const pos = POSITIONS[node.id];
        return `<span class="minimap-node" style="left:${pos.x * sx}px;top:${pos.y * sy}px;width:${pos.w * sx}px;height:${pos.h * sy}px;--tone:${TONE[node.tone] || TONE.muted}"></span>`;
      })
      .join("");
  }

  function updateMinimap() {
    const { x, y, k } = state.view;
    const sx = 178 / 1420;
    const sy = 78 / 730;
    const rx = Math.max(0, -x / k);
    const ry = Math.max(0, -y / k);
    const rw = Math.min(1420 - rx, viewport.clientWidth / k);
    const rh = Math.min(730 - ry, viewport.clientHeight / k);
    const view = $("#minimapView");
    view.style.left = `${Math.max(0, rx * sx)}px`;
    view.style.top = `${Math.max(0, ry * sy)}px`;
    view.style.width = `${Math.max(10, Math.min(178, rw * sx))}px`;
    view.style.height = `${Math.max(8, Math.min(78, rh * sy))}px`;
  }

  function applyView() {
    const { x, y, k } = state.view;
    world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    $("#zoomLabel").textContent = `${Math.round(k * 100)}%`;
    updateMinimap();
  }

  function fitView() {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const k = Math.max(0.35, Math.min((vw - 32) / 1420, (vh - 28) / 730, 1.12));
    state.view = { k, x: (vw - 1420 * k) / 2, y: (vh - 730 * k) / 2 };
    applyView();
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = viewport.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const old = state.view;
    const nextK = Math.max(0.35, Math.min(1.8, old.k * factor));
    const wx = (px - old.x) / old.k;
    const wy = (py - old.y) / old.k;
    state.view = { k: nextK, x: px - wx * nextK, y: py - wy * nextK };
    applyView();
  }

  function stateColor(tone) {
    return TONE[tone] || TONE.muted;
  }

  function renderInspector() {
    const node = nodeById.get(state.targetNode);
    if (!node || !state.targetState) return;
    const active = node.states.find((item) => item.id === state.targetState) || node.states[0];
    if (active.id !== state.targetState) state.targetState = active.id;
    $("#inspectorTitle").textContent = `${node.num} ${node.name}`;
    $("#inspectorDesc").textContent = node.caption || node.headline;
    $("#inspectorStates").innerHTML = node.states
      .map(
        (item) =>
          `<button type="button" class="insp-state" data-state="${esc(item.id)}" aria-current="${item.id === active.id}" style="--tone:${stateColor(item.tone)}">${esc(item.label)} <b>${fmt(item.count)}</b></button>`
      )
      .join("");
    $("#inspectorStateTitle").textContent = active.label;
    $("#inspectorCount").textContent = `${fmt(active.count)} ${active.kind === "event" ? "条执行记录" : "条证据"}`;

    const members = (DATA.membership[node.id] && DATA.membership[node.id][active.id]) || [];
    const source = node.rowKind === "event" ? DATA.events : DATA.rows;
    const items = members.map((id) => source[id]).filter(Boolean);
    const totalPages = Math.max(1, Math.ceil(items.length / state.pageSize));
    state.page = Math.min(Math.max(1, state.page), totalPages);
    const start = (state.page - 1) * state.pageSize;
    const pageItems = items.slice(start, start + state.pageSize);

    if (!pageItems.length) {
      $("#inspectorList").innerHTML = '<div class="insp-empty">这个状态当前没有实例。<br>换一个状态看看。</div>';
    } else if (node.rowKind === "event") {
      $("#inspectorList").innerHTML = pageItems
        .map(
          (item) => `
            <div class="insp-row">
              <div class="insp-row-top">
                <span class="insp-model">${esc(item.model)}</span>
                <span class="insp-proto">${esc(item.protocol)}</span>
                <span class="insp-row-right">${esc(item.when)}</span>
              </div>
              <div class="insp-row-sub"><b>${esc(item.site)}</b> · ${esc(item.tokenName)} · ${esc(item.tierLabel)} · ${esc(item.statusLabel)}${item.durationMs ? ` · ${fmt(item.durationMs)} ms` : ""}</div>
            </div>`
        )
        .join("");
    } else {
      $("#inspectorList").innerHTML = pageItems
        .map(
          (item) => `
            <div class="insp-row">
              <div class="insp-row-top">
                <span class="insp-model">${esc(item.model)}</span>
                <span class="insp-proto">${esc(item.protocol)}</span>
                <span class="insp-row-right">${esc(item.whenText || "")}</span>
              </div>
              <div class="insp-row-sub"><b>${esc(item.site)}</b> · ${esc(item.tokenName)} · ${esc(item.stageLabel)}${item.blocker ? ` · ${esc(item.blocker)}` : item.nextAction ? ` · ${esc(item.nextAction)}` : ""}</div>
            </div>`
        )
        .join("");
    }
    $("#inspectorPage").textContent = `第 ${state.page} / ${fmt(totalPages)} 页`;
    $("#inspectorPrev").disabled = state.page <= 1;
    $("#inspectorNext").disabled = state.page >= totalPages;
    $("#inspector").classList.add("open");
    $("#inspector").setAttribute("aria-hidden", "false");
  }

  function selectNode(nodeId) {
    const branch = BRANCH_NODES[nodeId];
    const targetNode = branch ? branch.targetNode : nodeId;
    const canonical = nodeById.get(targetNode);
    if (!canonical) return;
    state.selectedNode = nodeId;
    state.targetNode = targetNode;
    state.targetState = branch ? branch.targetState : canonical.defaultState;
    state.page = 1;
    renderNodes();
    renderEdges(nodeId);
    renderInspector();
  }

  function closeInspector() {
    state.selectedNode = null;
    state.targetNode = null;
    state.targetState = null;
    $("#inspector").classList.remove("open");
    $("#inspector").setAttribute("aria-hidden", "true");
    renderNodes();
    renderEdges(null);
  }

  function bindCanvas() {
    $("#canvasNodes").addEventListener("click", (event) => {
      const node = event.target.closest(".flow-card");
      if (node) selectNode(node.dataset.node);
    });
    $("#inspectorClose").addEventListener("click", closeInspector);
    $("#inspectorStates").addEventListener("click", (event) => {
      const button = event.target.closest(".insp-state");
      if (!button) return;
      state.targetState = button.dataset.state;
      state.page = 1;
      renderInspector();
    });
    $("#inspectorPrev").addEventListener("click", () => {
      state.page = Math.max(1, state.page - 1);
      renderInspector();
    });
    $("#inspectorNext").addEventListener("click", () => {
      state.page += 1;
      renderInspector();
    });
    $("#zoomIn").addEventListener("click", () => {
      const rect = viewport.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.16);
    });
    $("#zoomOut").addEventListener("click", () => {
      const rect = viewport.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.86);
    });
    $("#fitCanvas").addEventListener("click", fitView);
    viewport.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      if (event.target.closest(".flow-card, .canvas-toolbar, .canvas-status, .canvas-minimap")) return;
      state.drag = { sx: event.clientX, sy: event.clientY, ox: state.view.x, oy: state.view.y };
      viewport.classList.add("dragging");
      viewport.setPointerCapture(event.pointerId);
    });
    viewport.addEventListener("pointermove", (event) => {
      if (!state.drag) return;
      state.view.x = state.drag.ox + (event.clientX - state.drag.sx);
      state.view.y = state.drag.oy + (event.clientY - state.drag.sy);
      applyView();
    });
    const endDrag = (event) => {
      if (!state.drag) return;
      state.drag = null;
      viewport.classList.remove("dragging");
      try { viewport.releasePointerCapture(event.pointerId); } catch {}
    };
    viewport.addEventListener("pointerup", endDrag);
    viewport.addEventListener("pointercancel", endDrag);
    viewport.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) {
          zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0014));
        } else {
          state.view.x -= event.deltaX;
          state.view.y -= event.deltaY;
          applyView();
        }
      },
      { passive: false },
    );
    viewport.addEventListener("dblclick", (event) => {
      if (!event.target.closest(".flow-card, .canvas-toolbar, .canvas-status, .canvas-minimap")) fitView();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && $("#inspector").classList.contains("open")) closeInspector();
    });
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        fitView();
      }, 80);
    });
  }

  renderNodes();
  renderEdges(null);
  renderMinimapNodes();
  bindCanvas();
  requestAnimationFrame(fitView);
})();

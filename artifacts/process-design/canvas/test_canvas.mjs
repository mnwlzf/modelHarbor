import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const FILE = "E:/code/modelHarbor/artifacts/process-design/canvas/调度流程画布.html";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = mkdtempSync(join(tmpdir(), "mh-canvas-test-"));
const port = 9425;
const child = spawn(
  EDGE,
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--window-size=1600,1100",
    "--force-device-scale-factor=1",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    pathToFileURL(FILE).href,
  ],
  { stdio: "ignore" },
);

let target;
for (let i = 0; i < 80; i += 1) {
  try {
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    target = pages.find((page) => page.type === "page");
    if (target) break;
  } catch {}
  await sleep(250);
}
if (!target) throw new Error("no page target");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});
let seq = 0;
const pending = new Map();
const errors = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data.toString());
  if (message.id && pending.has(message.id)) {
    const p = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) p.reject(new Error(message.error.message));
    else p.resolve(message.result);
  }
  if (message.method === "Runtime.exceptionThrown") {
    errors.push("exception: " + (message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text ?? "unknown"));
  }
  if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
    errors.push("console.error: " + (message.params?.args ?? []).map((a) => a.value ?? a.description).join(" "));
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    seq += 1;
    pending.set(seq, { resolve, reject });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception?.description ?? result.exceptionDetails.text) + ": " + expression);
  return result.result.value;
};
const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
const count = (selector) => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);

try {
  await send("Runtime.enable");
  await send("Page.enable");
  for (let i = 0; i < 50; i += 1) {
    if ((await evaluate("document.readyState")) === "complete") break;
    await sleep(100);
  }
  await sleep(700);

  // Canvas-first: a real world transform, nodes, edges, no inspector yet.
  assert.equal(await count(".flow-card"), 7);
  assert.equal(await count("#canvasEdges .edge-path"), 7);
  assert.equal(await evaluate(`document.querySelector('#inspector').classList.contains('open')`), false);
  const transform = await evaluate(`getComputedStyle(document.querySelector('#canvasWorld')).transform`);
  assert.notEqual(transform, "none");
  assert.match(await text("#zoomLabel"), /^\d+%$/);

  // Document fixed; only canvas pan/zoom, never a page scroll.
  const layout = await evaluate(`(() => {
    const shell = document.querySelector('.canvas-shell');
    return {
      docHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      docWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      htmlOverflow: getComputedStyle(document.documentElement).overflow,
      pageOverflow: getComputedStyle(document.querySelector('.page')).overflow,
      shellHeight: shell.getBoundingClientRect().height
    };
  })()`);
  assert.ok(layout.docHeight <= layout.innerHeight + 1, JSON.stringify(layout));
  assert.ok(layout.docWidth <= layout.innerWidth + 1, JSON.stringify(layout));
  assert.equal(layout.htmlOverflow, "hidden");
  assert.equal(layout.pageOverflow, "hidden");
  assert.ok(layout.shellHeight > 500, JSON.stringify(layout));

  // Zoom buttons and fit.
  const zoomBefore = await text("#zoomLabel");
  await evaluate(`document.querySelector('#zoomIn').click()`);
  assert.notEqual(await text("#zoomLabel"), zoomBefore);
  await evaluate(`document.querySelector('#fitCanvas').click()`);
  assert.equal(await text("#zoomLabel"), zoomBefore);

  // Click 03 gates: node inspector opens with real state counts.
  await evaluate(`document.querySelector('.flow-card[data-node="gates"]').click()`);
  assert.equal(await evaluate(`document.querySelector('#inspector').classList.contains('open')`), true);
  assert.equal(await text("#inspectorTitle"), "03 共享闸门");
  assert.equal(await count("#inspectorStates .insp-state"), 8);
  assert.equal(await text("#inspectorStateTitle"), "站点小时预算已满");
  assert.match(await text("#inspectorCount"), /416 条证据/);
  assert.equal(await count("#inspectorList .insp-row"), 10);
  assert.equal(await text("#inspectorPage"), "第 1 / 42 页");
  assert.match(await text("#inspectorList"), /gpt-6\.3-astra/);
  assert.equal(await count("#canvasEdges .edge-path.hot"), 3);
  assert.equal(await count("#canvasEdges .edge-path.dim"), 4);

  // Inspector pagination.
  const firstRow = await text("#inspectorList .insp-row");
  await evaluate(`document.querySelector('#inspectorNext').click()`);
  assert.equal(await text("#inspectorPage"), "第 2 / 42 页");
  assert.notEqual(await text("#inspectorList .insp-row"), firstRow);
  await evaluate(`document.querySelector('#inspectorPrev').click()`);
  assert.equal(await text("#inspectorPage"), "第 1 / 42 页");

  // State chip inside inspector.
  await evaluate(`document.querySelector('.insp-state[data-state="off"]').click()`);
  assert.equal(await text("#inspectorStateTitle"), "不参与调度");
  assert.match(await text("#inspectorCount"), /36 条证据/);
  assert.equal(await text("#inspectorPage"), "第 1 / 4 页");

  // Branch node: skip maps to entry/disabled.
  await evaluate(`document.querySelector('.flow-card[data-node="skip"]').click()`);
  assert.equal(await text("#inspectorTitle"), "01 入口校验");
  assert.equal(await text("#inspectorStateTitle"), "已停用 / 跳过");
  assert.match(await text("#inspectorCount"), /36 条证据/);
  assert.equal(await evaluate(`document.querySelector('.flow-card[data-node="skip"]').getAttribute('aria-pressed')`), "true");
  assert.equal(await count("#canvasEdges .edge-path.hot"), 1);

  // Branch node: wait maps to gates/waiting.
  await evaluate(`document.querySelector('.flow-card[data-node="wait"]').click()`);
  assert.equal(await text("#inspectorTitle"), "03 共享闸门");
  assert.equal(await text("#inspectorStateTitle"), "等待窗口");
  assert.match(await text("#inspectorCount"), /100 条证据/);
  assert.equal(await text("#inspectorPage"), "第 1 / 10 页");

  // Execute node uses real event list, not evidence rows.
  await evaluate(`document.querySelector('.flow-card[data-node="execute"]').click()`);
  assert.equal(await text("#inspectorTitle"), "04 执行探测");
  assert.equal(await text("#inspectorStateTitle"), "通过");
  assert.match(await text("#inspectorCount"), /63 条执行记录/);
  assert.equal(await text("#inspectorPage"), "第 1 / 7 页");
  assert.match(await text("#inspectorList"), /今天|12-25/);

  // Close via Esc, then via button.
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  assert.equal(await evaluate(`document.querySelector('#inspector').classList.contains('open')`), false);
  await evaluate(`document.querySelector('.flow-card[data-node="next"]').click()`);
  assert.equal(await text("#inspectorTitle"), "05 下一轮");
  await evaluate(`document.querySelector('#inspectorClose').click()`);
  assert.equal(await evaluate(`document.querySelector('#inspector').classList.contains('open')`), false);
  assert.equal(await count(".flow-card[aria-pressed=true]"), 0);

  // Drag the canvas background to pan (real pointer input).
  const beforeDrag = await evaluate(`getComputedStyle(document.querySelector('#canvasWorld')).transform`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 760, y: 930, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 820, y: 900, button: "left" });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 820, y: 900, button: "left", clickCount: 1 });
  await sleep(100);
  const afterDrag = await evaluate(`getComputedStyle(document.querySelector('#canvasWorld')).transform`);
  assert.notEqual(afterDrag, beforeDrag);
  await evaluate(`document.querySelector('#fitCanvas').click()`);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#canvasWorld')).transform`), beforeDrag);

  // Responsive: no page-level overflow at laptop / narrow widths.
  for (const [width, height] of [[1366, 900], [1024, 900], [800, 1000]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const dims = await evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      shellHeight: document.querySelector('.canvas-shell').getBoundingClientRect().height
    })`);
    assert.ok(dims.scrollWidth <= dims.clientWidth + 1, `${width}: ${JSON.stringify(dims)}`);
    assert.ok(dims.shellHeight > 300, `${width}: ${JSON.stringify(dims)}`);
  }
  await send("Emulation.clearDeviceMetricsOverride");

  assert.deepEqual(errors, []);
  console.log("PASS: canvas pan/zoom, nodes, edges, inspector states/pagination, branch mapping, responsive, zero console errors");
} finally {
  try { ws.close(); } catch {}
  try { child.kill(); } catch {}
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = "E:/code/modelHarbor/artifacts/process-design/canvas";
const FILE = `${BASE}/调度流程画布.html`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = mkdtempSync(join(tmpdir(), "mh-canvas-capture-"));
const port = 9426;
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
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data.toString());
  if (message.id && pending.has(message.id)) {
    const p = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) p.reject(new Error(message.error.message));
    else p.resolve(message.result);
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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const shot = async (name) => {
  const result = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(`${BASE}/${name}`, Buffer.from(result.data, "base64"));
  console.log("wrote", name);
};

try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setScrollbarsHidden", { hidden: true });
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
  for (let i = 0; i < 50; i += 1) {
    if ((await evaluate("document.readyState")) === "complete") break;
    await sleep(100);
  }
  await sleep(800);
  await shot("调度流程画布-全览.png");

  await evaluate(`document.querySelector('.flow-card[data-node="gates"]').click()`);
  await sleep(350);
  await shot("调度流程画布-共享闸门.png");

  await evaluate(`document.querySelector('#inspectorClose').click()`);
  await sleep(200);
  await evaluate(`document.querySelector('.flow-card[data-node="execute"]').click()`);
  await sleep(350);
  await shot("调度流程画布-执行节点.png");

  await evaluate(`document.querySelector('#inspectorClose').click()`);
  await sleep(200);
  await evaluate(`document.querySelector('.flow-card[data-node="wait"]').click()`);
  await sleep(350);
  await shot("调度流程画布-等待分支.png");
} finally {
  try { ws.close(); } catch {}
  try { child.kill(); } catch {}
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

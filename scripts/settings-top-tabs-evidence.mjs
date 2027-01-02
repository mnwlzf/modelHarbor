#!/usr/bin/env node
// FR-UI-020 / FR-UI-043 / FR-LOTTERY-008 (DEC-062): real-browser evidence for the
// 11-tab Global Settings rewrite. Starts an isolated harbormaster (temporary data
// dir, workers disabled), logs in through the real form, then drives Edge over CDP.
// No mock UI, no external network, and no write outside the temporary data dir.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.env.HARBORMASTER_EXE ?? join(root, 'bin', 'harbormaster.exe');
const shotDir = resolve(process.env.SHOT_DIR ?? join(root, 'docs', 'evidence', 'settings-top-tabs'));
const browserPath = process.env.BROWSER_PATH ?? [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((candidate) => existsSync(candidate));
const adminToken = 'settings-evidence-admin-token-0123456789';
if (!existsSync(exe)) throw new Error(`missing ${exe}; build it with scripts/build.ps1 first`);
if (!browserPath) throw new Error('No Edge/Chrome executable found; set BROWSER_PATH');
mkdirSync(shotDir, { recursive: true });
rmSync(join(shotDir, 'failure.txt'), { force: true });

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const results = [];
const apiFailures = [];
const consoleErrors = [];
const externalRequests = [];
let stage = 'init';

function check(condition, message) {
  results.push({ ok: Boolean(condition), message });
  if (!condition) throw new Error(`${stage}: ${message}`);
}

async function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

async function poll(description, fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${description}${last instanceof Error ? `: ${last.message}` : ''}`);
}

const dataDir = mkdtempSync(join(tmpdir(), 'mh-settings-evidence-'));
const profile = mkdtempSync(join(tmpdir(), 'mh-settings-browser-'));
const appPort = await freePort();
const browserPort = await freePort();
const base = `http://127.0.0.1:${appPort}`;
const baseUrl = new URL(base);
const app = spawn(exe, [], {
  cwd: root,
  env: {
    ...process.env,
    MODELHARBOR_ADDRESS: `127.0.0.1:${appPort}`,
    MODELHARBOR_DATA_DIR: dataDir,
    MODELHARBOR_ADMIN_TOKEN: adminToken,
  },
  stdio: 'ignore',
  windowsHide: true,
});
const browser = spawn(browserPath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  `--remote-debugging-port=${browserPort}`,
  `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

let socket;
let nextId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolveSend, rejectSend) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolveSend, reject: rejectSend });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? 'evaluation failed');
  return result.result?.value;
}
async function navigate(path, expected, timeoutMs = 30000) {
  await send('Page.navigate', { url: new URL(path, baseUrl).toString() });
  await poll(`load ${path}`, async () => {
    const ready = await evaluate('document.readyState');
    const text = await evaluate('document.body?.innerText || ""');
    return ready === 'complete' && text.length > 30;
  }, timeoutMs);
  if (expected) {
    await poll(`path ${expected}`, async () => (await evaluate('location.pathname + location.search')) === expected, timeoutMs);
  }
  await sleep(250);
}
async function screenshot(name) {
  const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(join(shotDir, name), Buffer.from(result.data, 'base64'));
}
async function setInput(selector, value) {
  return evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return false;
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}
async function click(selector) {
  return evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.click();
    return true;
  })()`);
}
async function activeTab() {
  return evaluate('document.querySelector(".mh-st-top-tab.is-active")?.dataset.tab || ""');
}
async function clickTab(tab, expectFields) {
  await poll(`tab ${tab}`, async () => {
    return click(`[data-tab="${tab}"]`);
  });
  await poll(`active tab ${tab}`, async () => (await activeTab()) === tab);
  if (expectFields !== undefined) {
    await poll(`visible fields in ${tab}`, async () => {
      const value = await evaluate(`(() => {
        const panel = document.querySelector('[data-settings-panel="${tab}"]');
        if (!panel) return -1;
        return [...panel.querySelectorAll('[data-settings-field]')].filter((node) => node.getClientRects().length > 0).length;
      })()`);
      return value === expectFields;
    }, 15000);
  }
  await sleep(120);
}
async function admin(method, path, body) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: { Authorization: `Bearer ${adminToken}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return response.json();
}

try {
  stage = 'server';
  await poll('harbormaster health', async () => {
    try { return (await fetch(new URL('/healthz', base))).ok; } catch { return false; }
  }, 30000);

  stage = 'browser';
  const target = await poll('browser target', async () => {
    const response = await fetch(`http://127.0.0.1:${browserPort}/json/list`);
    if (!response.ok) return null;
    const list = await response.json();
    return list.find((item) => item.type === 'page') ?? null;
  }, 20000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const handler = pending.get(message.id);
      if (!handler) return;
      pending.delete(message.id);
      if (message.error) handler.reject(new Error(message.error.message));
      else handler.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    }
    if (message.method === 'Runtime.exceptionThrown') consoleErrors.push(message.params.exceptionDetails?.text ?? 'runtime exception');
    if (message.method === 'Network.responseReceived') {
      const url = message.params.response.url;
      try {
        const parsed = new URL(url);
        if (parsed.origin === baseUrl.origin && parsed.pathname.startsWith('/api/') && message.params.response.status >= 400) {
          apiFailures.push(`${message.params.response.status} ${parsed.pathname}${parsed.search}`);
        }
        if (/^https?:/.test(url) && parsed.origin !== baseUrl.origin) externalRequests.push(url);
      } catch {}
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  stage = 'login';
  await navigate('/login');
  await poll('login form', async () => evaluate('Boolean(document.querySelector("input[type=password]"))'));
  await evaluate("localStorage.setItem('mh.language', 'zh-CN'); localStorage.setItem('mh.theme.mode', 'light');");
  await setInput('input[type=password]', adminToken);
  await evaluate('document.querySelector("button[type=submit]")?.click()');
  await poll('login submit', async () => (await evaluate('location.pathname')) === '/', 20000);
  check((await evaluate("sessionStorage.getItem('mh.admin.token')")) === adminToken, 'real login stores the admin token');

  stage = 'rail';
  await navigate('/settings', '/settings');
  await poll('settings page', async () => (await evaluate("document.querySelectorAll('.mh-st-top-tab').length")) === 11);
  const rail = await evaluate(`(() => ({
    tabs: [...document.querySelectorAll('.mh-st-top-tab')].map((b) => ({ key: b.dataset.tab, label: b.innerText.replace(/\\s+/g, ' ').trim(), count: Number(b.querySelector('.mh-st-tab-count')?.innerText || 0) })),
    title: document.querySelector('.mh-st-title-row h1')?.innerText || '',
    chips: [...document.querySelectorAll('.mh-st-status-chip')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()),
    search: document.querySelector('.mh-st-search-trigger')?.innerText.replace(/\\s+/g, ' ').trim() || '',
    secondaryNav: Boolean(document.querySelector('.mh-settings-index, .mh-settings-layout, .mh-st-sidebar')),
    headerDescription: Boolean(document.querySelector('.mh-st-page-head p')),
  }))()`);
  check(rail.tabs.length === 11, 'eleven top tabs are rendered');
  check(rail.tabs.map((tab) => tab.key).join(',') === 'entry,first,active,budget,schedule,media,tasks,profit,robot,lottery,system', 'tabs follow the designed order');
  check(rail.tabs.reduce((sum, tab) => sum + tab.count, 0) === 86, 'tab counts sum to 86 fields');
  check(rail.title === '全局设置', 'the page title is 全局设置');
  check(rail.chips.length === 7, 'seven runtime status chips are present');
  check(rail.chips.some((chip) => chip.includes('数据库')) && rail.chips.some((chip) => chip.includes('每日抽奖')) && rail.chips.some((chip) => chip.includes('待处理异常')), 'status chips cover database, lottery and open issues');
  check(rail.search.includes('搜索设置'), 'the search trigger is labelled 搜索设置');
  check(rail.secondaryNav === false, 'no left index or secondary navigation remains');
  check(rail.headerDescription === false, 'the page header has no explanatory description');
  await screenshot('01-entry-1440-light.png');

  stage = 'fields';
  const expectedCounts = {
    entry: 2, first: 12, active: 8, budget: 8, schedule: 7, media: 10, tasks: 1, profit: 7, robot: 10, lottery: 19, system: 2,
  };
  for (const [tab, count] of Object.entries(expectedCounts)) {
    await clickTab(tab, count);
    const visible = await evaluate(`(() => {
      const panel = document.querySelector('[data-settings-panel="${tab}"]');
      return [...panel.querySelectorAll('[data-settings-field]')].filter((node) => node.getClientRects().length > 0).length;
    })()`);
    check(visible === count, `${tab} renders ${count} visible fields`);
  }
  const totalFields = await evaluate("document.querySelectorAll('[data-settings-field]').length");
  check(totalFields === 86, '86 searchable field anchors exist in the mounted panels');
  await clickTab('first', 12);
  const openedSimulation = await evaluate(`(() => {
    const button = [...document.querySelectorAll('[data-settings-panel="first"] button')].find((b) => b.innerText.includes('共享探测详情'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  check(openedSimulation, 'the probe panel exposes the 共享探测详情 action');
  await poll('probe simulation drawer', async () => evaluate("Boolean(document.querySelector('.ant-drawer-open .mh-probe-sim'))"), 15000);
  await poll('probe simulation snapshot', async () => evaluate("document.querySelector('.ant-drawer-open')?.innerText.includes('参数推演')"), 15000);
  await screenshot('06-probe-drawer-1440-light.png');
  await evaluate("document.querySelector('.ant-drawer-open .ant-drawer-close')?.click()");
  await poll('probe simulation drawer closed', async () => evaluate("!document.querySelector('.ant-drawer-open')"));
  await clickTab('lottery', 19);
  await screenshot('02-lottery-1440-light.png');

  stage = 'drafts';
  await clickTab('entry', 2);
  const gatewayBefore = await admin('GET', '/api/v1/admin/settings/gateway');
  await setInput('[data-settings-field="gateway.capabilitySoftTtl"] input', String(gatewayBefore.capabilitySoftTtl + 1));
  await poll('entry dirty dot', async () => evaluate("document.querySelector('[data-tab=\"entry\"]')?.classList.contains('is-dirty')"));
  check(!(await evaluate("document.querySelector('[data-tab=\"first\"]')?.classList.contains('is-dirty')")), 'editing the gateway does not dirty probe tabs');
  await clickTab('first', 12);
  check((await evaluate("document.querySelector('[data-settings-field=\"gateway.capabilitySoftTtl\"] input')?.value")) === String(gatewayBefore.capabilitySoftTtl + 1), 'entry draft survives switching to a probe tab');
  const firstBefore = await admin('GET', '/api/v1/admin/settings/probe');
  await setInput('[data-settings-field="probe.firstIntervalSeconds"] input', String(firstBefore.firstIntervalSeconds + 1));
  await poll('all probe tabs dirty', async () => evaluate("['first','active','budget','schedule','media'].every((tab) => document.querySelector(`[data-tab=\"${tab}\"]`)?.classList.contains('is-dirty'))"));
  await clickTab('budget', 8);
  await clickTab('first', 12);
  check((await evaluate("document.querySelector('[data-settings-field=\"probe.firstIntervalSeconds\"] input')?.value")) === String(firstBefore.firstIntervalSeconds + 1), 'shared probe draft survives switching probe tabs');
  await clickTab('entry', 2);
  check((await evaluate("document.querySelector('[data-tab=\"entry\"]')?.classList.contains('is-dirty')")) === true, 'entry keeps its own dirty state while probe is dirty');
  await click('[data-settings-panel="entry"] [data-settings-reset-scope="gateway"]');
  await poll('entry reset', async () => evaluate("!document.querySelector('[data-tab=\"entry\"]')?.classList.contains('is-dirty')"));
  check((await evaluate("document.querySelector('[data-settings-field=\"gateway.capabilitySoftTtl\"] input')?.value")) === String(gatewayBefore.capabilitySoftTtl), 'gateway reset restores the saved value without touching probe');
  check((await evaluate("document.querySelector('[data-tab=\"first\"]')?.classList.contains('is-dirty')")) === true, 'resetting gateway leaves the shared probe draft dirty');
  await clickTab('first', 12);
  await click('[data-settings-panel="first"] [data-settings-reset-scope="probe"]');
  await poll('probe reset', async () => evaluate("!['first','active','budget','schedule','media'].some((tab) => document.querySelector(`[data-tab=\"${tab}\"]`)?.classList.contains('is-dirty'))"));
  check((await evaluate("document.querySelector('[data-settings-field=\"probe.firstIntervalSeconds\"] input')?.value")) === String(firstBefore.firstIntervalSeconds), 'probe reset restores the saved 45-field draft');

  stage = 'save';
  await clickTab('entry', 2);
  const targetTtl = gatewayBefore.capabilitySoftTtl + 1;
  await setInput('[data-settings-field="gateway.capabilitySoftTtl"] input', String(targetTtl));
  await poll('save enabled after edit', async () => evaluate("!document.querySelector('[data-settings-panel=\"entry\"] [data-settings-save-scope=\"gateway\"]')?.disabled"));
  await click('[data-settings-panel="entry"] [data-settings-save-scope="gateway"]');
  await poll('gateway saved via API', async () => (await admin('GET', '/api/v1/admin/settings/gateway')).capabilitySoftTtl === targetTtl, 15000);
  await poll('gateway save clears dirty', async () => evaluate("!document.querySelector('[data-tab=\"entry\"]')?.classList.contains('is-dirty')"));
  await setInput('[data-settings-field="gateway.capabilitySoftTtl"] input', String(gatewayBefore.capabilitySoftTtl));
  await click('[data-settings-panel="entry"] [data-settings-save-scope="gateway"]');
  await poll('gateway restored', async () => (await admin('GET', '/api/v1/admin/settings/gateway')).capabilitySoftTtl === gatewayBefore.capabilitySoftTtl, 15000);

  stage = 'search';
  await click('.mh-st-search-trigger');
  await poll('search palette', async () => evaluate("Boolean(document.querySelector('.mh-st-palette-overlay'))"));
  await poll('eleven search destinations', async () => (await evaluate("document.querySelectorAll('.mh-st-palette-item').length")) === 11);
  await screenshot('07-search-palette-1440-light.png');
  await evaluate("document.querySelector('.mh-st-palette input').focus()");
  await setInput('.mh-st-palette input', '中奖比例');
  await poll('field search result', async () => (await evaluate("document.querySelectorAll('.mh-st-palette-item').length")) === 1);
  const searchHint = await evaluate("document.querySelector('.mh-st-palette-item small')?.innerText || ''");
  check(searchHint.includes('每日抽奖'), 'the field search result is grouped under its top tab');
  await click('.mh-st-palette-item');
  await poll('search switched to lottery', async () => (await activeTab()) === 'lottery');
  await poll('search highlighted the field', async () => evaluate("Boolean(document.querySelector('[data-settings-field=\"lottery.payoutRatioPercent\"]')?.classList.contains('mh-st-found'))"), 4000);
  check((await evaluate("location.search")) === '?tab=lottery', 'search updates the canonical URL');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))");
  await poll('Ctrl+K opens search', async () => evaluate("Boolean(document.querySelector('.mh-st-palette-overlay'))"));
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await poll('Escape closes search', async () => evaluate("!document.querySelector('.mh-st-palette-overlay')"));

  stage = 'deep-links';
  await navigate('/settings?tab=budget', '/settings?tab=budget');
  await poll('budget deep link', async () => (await activeTab()) === 'budget');
  check((await evaluate("document.querySelectorAll('[data-settings-panel=\"budget\"] [data-settings-field]').length")) === 8, 'budget deep link renders its 8 fields');
  await navigate('/settings?tab=probe', '/settings?tab=probe');
  await poll('legacy probe link', async () => (await activeTab()) === 'first');
  await navigate('/settings?tab=general&anchor=settings-retention', '/settings?tab=general&anchor=settings-retention');
  await poll('legacy general anchor link', async () => (await activeTab()) === 'tasks');
  await navigate('/settings#robot', '/settings');
  await poll('hash robot link canonicalized', async () => (await activeTab()) === 'robot' && (await evaluate('location.search')) === '?tab=robot');
  check((await evaluate("location.hash")) === '', 'the hash is removed after canonicalization');
  await navigate('/settings?tab=lottery', '/settings?tab=lottery');
  await poll('lottery deep link', async () => (await activeTab()) === 'lottery');

  stage = 'lottery-migration';
  await navigate('/lottery', '/lottery');
  await poll('lottery page loads', async () => (await evaluate("document.querySelectorAll('.ant-tabs-tab').length")) === 3);
  check(!(await evaluate("Boolean(document.querySelector('[data-settings-field^=\"lottery.\"]'))")), '/lottery no longer mounts the settings form');
  const lotteryTabs = await evaluate("[...document.querySelectorAll('.ant-tabs-tab')].map((t) => t.innerText.trim())");
  check(lotteryTabs.join(',') === '抽奖记录,邮箱绑定,命令队列', 'the lottery page keeps exactly three operational tabs');
  const settingsButton = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => b.innerText.includes('活动设置'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  check(settingsButton, 'the lottery page exposes the 活动设置 link');
  await poll('lottery settings jump', async () => (await evaluate('location.pathname + location.search')) === '/settings?tab=lottery');
  await poll('lottery tab active', async () => (await activeTab()) === 'lottery');
  await navigate('/lottery?tab=settings', '/lottery?tab=settings');
  await poll('old lottery settings bookmark redirects', async () => (await evaluate('location.pathname + location.search')) === '/settings?tab=lottery');

  stage = 'responsive';
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await navigate('/settings', '/settings');
  await sleep(400);
  const wide = await evaluate(`(() => {
    const scroll = document.querySelector('.mh-st-tab-scroll');
    const tools = document.querySelector('.mh-st-tab-tools');
    return { overflow: scroll.scrollWidth > scroll.clientWidth + 1, toolsVisible: Boolean(tools && tools.getClientRects().length), docOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
  })()`);
  check(wide.overflow === false && wide.toolsVisible === false, 'all eleven tabs fit at 1600px without arrows');
  check(wide.docOverflow === false, 'the 1600px settings page has no page-level horizontal overflow');
  await screenshot('03-entry-1600-light.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const narrow = await evaluate(`(() => {
    const scroll = document.querySelector('.mh-st-tab-scroll');
    const tools = document.querySelector('.mh-st-tab-tools');
    return { overflow: scroll.scrollWidth > scroll.clientWidth + 1, toolsVisible: Boolean(tools && tools.getClientRects().length), docOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
  })()`);
  check(narrow.overflow === true && narrow.toolsVisible === true, 'the tab rail scrolls with arrows at 1280px');
  check(narrow.docOverflow === false, 'the 1280px settings page has no page-level horizontal overflow');
  await screenshot('04-entry-1280-light.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate("localStorage.setItem('mh.theme.mode', 'dark')");
  await send('Page.reload');
  await poll('dark settings page', async () => (await evaluate("document.querySelectorAll('.mh-st-top-tab').length")) === 11 && (await evaluate("document.documentElement.dataset.theme || ''")) === 'dark');
  await clickTab('robot', 10);
  await screenshot('05-robot-1440-dark.png');

  stage = 'final';
  check(apiFailures.length === 0, `no API failures (${apiFailures.join(', ')})`);
  check(externalRequests.length === 0, `no external requests (${externalRequests.join(', ')})`);
  check(consoleErrors.length === 0, `no console errors (${consoleErrors.slice(0, 3).join(' | ')})`);
  writeFileSync(join(shotDir, 'evidence.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    base,
    checks: results,
    apiFailures,
    externalRequests,
    consoleErrors,
    screenshots: ['01-entry-1440-light.png', '02-lottery-1440-light.png', '03-entry-1600-light.png', '04-entry-1280-light.png', '05-robot-1440-dark.png', '06-probe-drawer-1440-light.png', '07-search-palette-1440-light.png'],
  }, null, 2));
  console.log(`settings evidence: ${results.filter((item) => item.ok).length}/${results.length} checks passed; screenshots in ${shotDir}`);
} catch (error) {
  console.error(`settings evidence FAILED at ${stage}: ${error.message}`);
  writeFileSync(join(shotDir, 'failure.txt'), `${stage}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  try { socket?.close(); } catch {}
  for (const child of [browser, app]) {
    try { child.kill(); } catch {}
  }
  await sleep(300);
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

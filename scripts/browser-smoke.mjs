#!/usr/bin/env node
// Browser smoke for the embedded admin console (FR-UI-001/010, FR-FE-013, FR-I18N-010/012).
// Uses the installed Edge/Chrome through the DevTools protocol; no browser automation dependency.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = process.env.WEB_BASE;
const token = process.env.ADMIN_TOKEN;
const browserPath = process.env.BROWSER_PATH;
const shotDir = resolve(process.env.SHOT_DIR ?? '.tmp/web-smoke');
if (!base || !token || !browserPath) {
  console.error('browser-smoke: WEB_BASE, ADMIN_TOKEN and BROWSER_PATH are required');
  process.exit(2);
}
// Optional QA scope: SMOKE_SCOPE=pricing walks only the /pricing surfaces (zh interactions +
// en pricing pages) after the real login, preflight and final console/API/external checks.
// The default (unset or any other value) keeps the complete console walkthrough unchanged.
const pricingOnly = process.env.SMOKE_SCOPE === 'pricing';
const baseUrl = new URL(base);
mkdirSync(shotDir, { recursive: true });
rmSync(join(shotDir, 'failure.txt'), { force: true });

function flatten(value, prefix = '', out = []) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) flatten(item, prefix ? `${prefix}.${key}` : key, out);
  } else if (prefix) {
    out.push(prefix);
  }
  return out;
}

const localeLeafKeys = new Set();
const localesRoot = join(root, 'web', 'src', 'locales');
for (const language of readdirSync(localesRoot)) {
  for (const file of readdirSync(join(localesRoot, language)).filter((name) => name.endsWith('.json'))) {
    const dictionary = JSON.parse(readFileSync(join(localesRoot, language, file), 'utf8'));
    for (const key of flatten(dictionary)) localeLeafKeys.add(key);
  }
}
const dottedLeafKeys = [...localeLeafKeys].filter((key) => key.includes('.') && key.length >= 6);
const rawI18nLeafKeys = new Set(dottedLeafKeys);

function assertNoRawI18nKeys(text, context) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const rawLines = lines.filter((line) => rawI18nLeafKeys.has(line));
  if (rawLines.length > 0) {
    throw new Error(`${context} rendered raw i18n keys: ${rawLines.slice(0, 5).join(', ')}`);
  }
  const dotted = dottedLeafKeys.filter((key) => text.includes(key));
  if (dotted.length > 0) {
    throw new Error(`${context} contains raw i18n key text: ${dotted.slice(0, 5).join(', ')}`);
  }
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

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
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${description}${last instanceof Error ? `: ${last.message}` : ''}`);
}

const profile = mkdtempSync(join(tmpdir(), 'mh-browser-'));
const port = await freePort();
const browser = spawn(
  browserPath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore', windowsHide: true },
);

let socket;
let nextId = 0;
const pending = new Map();
const events = [];
const apiFailures = [];
const apiResponses = [];
const externalRequests = [];
const consoleErrors = [];
const pageReports = [];
let screenshotCount = 0;
let shellRail = null;

function emit(method, params) {
  events.push({ method, params });
  if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
    consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
  }
  if (method === 'Runtime.exceptionThrown') {
    consoleErrors.push(params.exceptionDetails?.text ?? 'runtime exception');
  }
  if (method === 'Network.requestWillBeSent') {
    const url = params.request.url;
    try {
      if (/^https?:/.test(url) && new URL(url).origin !== baseUrl.origin) {
        externalRequests.push(url);
      }
    } catch {
      // Ignore non-URL request entries.
    }
  }
  if (method === 'Network.responseReceived') {
    const url = params.response.url;
    try {
      const parsed = new URL(url);
      if (parsed.origin === baseUrl.origin && parsed.pathname.startsWith('/api/')) {
        apiResponses.push({ path: parsed.pathname, search: parsed.search, status: params.response.status });
        if (params.response.status >= 400) {
          apiFailures.push(`${params.response.status} ${parsed.pathname}${parsed.search}`);
        }
      }
    } catch {
      // Ignore non-URL response entries.
    }
  }
}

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
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text ?? 'evaluation failed');
  }
  return result.result?.value;
}

async function navigate(path, options = {}) {
  const url = new URL(path, baseUrl).toString();
  await send('Page.navigate', { url });
  await poll(`load ${path}`, async () => {
    const ready = await evaluate('document.readyState');
    const text = await evaluate('document.getElementById("root")?.innerText || ""');
    return ready === 'complete' && text.length > 20;
  // A cold chunk load on a busy desktop can take longer than a fixed 20s; this wait only
  // gives the SPA time to paint, every following assertion is unchanged.
  }, 45000);
  await sleep(options.waitMs ?? 900);
  if (options.expectedPath) {
    await poll(`path ${options.expectedPath}`, async () => {
      return (await evaluate('location.pathname')) === options.expectedPath;
    });
  }
}

async function pageText() {
  return evaluate('document.body.innerText');
}

async function contentText() {
  return evaluate('document.querySelector(".ant-layout-content")?.innerText || document.body.innerText');
}

async function screenshot(name) {
  const data = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(join(shotDir, name), Buffer.from(data.data, 'base64'));
  screenshotCount += 1;
}

async function waitForApiPaths(description, paths, mark, timeoutMs = 20000) {
  for (const apiPath of paths) {
    await poll(`${description} api ${apiPath}`, async () =>
      apiResponses.slice(mark).some((item) => item.path === apiPath), timeoutMs);
  }
}

// M2 billing reports: /cost, /pricing and /cache only render real data once these endpoints
// exist. Check them before driving the browser so a missing backend produces a clear
// failure instead of a page full of generic errors. Empty data is fine; the pages must
// pass without any amounts. FR-UI-033 (option B) additionally needs the two read-only
// window checks: /pricing/standard-check and /pricing/downstream-check. They accept only
// start/end (business timezone Asia/Shanghai by default, at most 31 days, ending today);
// probe them with the same rolling 7-day window the pricing page opens with.
function businessDay(offsetDays = 0) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  );
  const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offsetDays));
  return date.toISOString().slice(0, 10);
}

async function preflightBillingEndpoints() {
  const pricingStart = businessDay(-6);
  const pricingEnd = businessDay(0);
  const pricingWindow = `start=${pricingStart}&end=${pricingEnd}`;
  const paths = [
    '/api/v1/admin/consumption',
    '/api/v1/admin/consumption/records',
    '/api/v1/admin/pricing',
    `/api/v1/admin/pricing/standard-check?${pricingWindow}`,
    `/api/v1/admin/pricing/downstream-check?${pricingWindow}`,
    '/api/v1/admin/pricing/records',
    '/api/v1/admin/cache',
    '/api/v1/admin/cache/trend',
    '/api/v1/admin/billing-sync',
  ];
  const failures = [];
  for (const path of paths) {
    let status = 0;
    let detail = '';
    try {
      const response = await fetch(new URL(path, baseUrl), {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      status = response.status;
      if (status !== 200) detail = (await response.text()).slice(0, 180);
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    if (status !== 200) failures.push(`${path} -> HTTP ${status}${detail ? ` (${detail})` : ''}`);
  }
  if (failures.length > 0) {
    throw new Error(
      `M2 billing / pricing-plan-B report endpoints are not ready; /cost, /pricing and /cache cannot be verified yet:\n  - ${failures.join('\n  - ')}`,
    );
  }
}

async function openPage(name, path, options = {}) {
  const url = options.lang ? `${path}${path.includes('?') ? '&' : '?'}lang=${options.lang}` : path;
  const mark = apiResponses.length;
  await navigate(url);
  await poll(`content ${path}`, async () => (await contentText()).length > 40, 45000);
  if (options.waitApi?.length) {
    await waitForApiPaths(path, options.waitApi, mark);
    await sleep(options.waitMs ?? 500);
  } else {
    await sleep(options.waitMs ?? 900);
  }
  if (options.ready) {
    await poll(`ready ${path}`, options.ready);
    await sleep(options.settleMs ?? 350);
  }
  for (const forbidden of options.forbidApi ?? []) {
    if (apiResponses.slice(mark).some((item) => item.path === forbidden)) {
      throw new Error(`${path} requested ${forbidden} on load, before any row was selected`);
    }
  }
  const text = await contentText();
  const body = await pageText();
  const heading = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    const node = content.querySelector('h1,h2,h3,h4');
    return node ? node.innerText : '';
  })()`);
  assertNoRawI18nKeys(body, path);
  if (heading.trim() && rawI18nLeafKeys.has(heading.trim())) {
    throw new Error(`${path} heading is a raw i18n key: ${heading}`);
  }
  for (const expected of options.mustContain ?? []) {
    if (!body.includes(expected)) {
      throw new Error(`${path} did not show seeded data: ${expected}`);
    }
  }
  // FR-UX-019: check the responsive gutter independently of the CSS variable.
  const gutter = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content');
    const page = content?.querySelector('.mh-dp-page, .mh-sk-page, .mh-log-page, .mh-cost-page');
    if (!content || !page) return null;
    const outer = content.getBoundingClientRect();
    const inner = page.getBoundingClientRect();
    return {
      left: Math.round(inner.left - outer.left),
      right: Math.round(outer.right - inner.right),
      // FR-UI-012: the split upstream pages use the tighter 16–24px gutter of the
      // flush upstream content area; every other data page keeps the 16–40px clamp.
      expected: Math.round((() => {
        const upstreamSplit = /^\\/upstream\\/(?:sites|accounts)\\/?$/.test(location.pathname);
        return Math.max(16, Math.min(upstreamSplit ? 24 : 40, upstreamSplit ? innerWidth * 0.025 : innerWidth / 40));
      })()),
      top: Math.round(inner.top - outer.top),
    };
  })()`);
  if (gutter && (gutter.left !== gutter.expected || gutter.right !== gutter.expected || gutter.top !== 0)) {
    throw new Error(`${path} data-page gutter drifted: ${JSON.stringify(gutter)}`);
  }
  const report = {
    name,
    path,
    heading: heading.slice(0, 160),
    contentLength: text.length,
    bodyLength: body.length,
    ...(gutter ? { gutter } : {}),
  };
  pageReports.push(report);
  writeFileSync(join(shotDir, `${name}.txt`), body);
  if (options.screenshot) await screenshot(options.screenshot);
  return { text, body, report };
}

async function clickTabAndWait(label, paths) {
  const mark = apiResponses.length;
  const clicked = await evaluate(`(() => {
    // The data pages render their view switchers as quick-filter chips (MH-SPEC-15
    // FR-UX-019), not as antd Tabs, so both shapes have to be accepted here.
    const candidates = [
      ...document.querySelectorAll('[role="tab"]'),
      ...document.querySelectorAll('.ant-layout-content .mh-dp-chip'),
      ...document.querySelectorAll('.cache-explore .ant-segmented-item'),
    ];
// FR-UI-033: the pricing tabs carry an aria-hidden count badge, so the accessible name
    // (aria-label) or the visible text prefix identifies a role=tab control.
    const tab = candidates.find((element) => {
      const aria = (element.getAttribute('aria-label') || '').trim();
      const text = element.innerText.trim();
      if (aria === ${JSON.stringify(label)} || text === ${JSON.stringify(label)}) return true;
      return element.getAttribute('role') === 'tab' && (aria.startsWith(${JSON.stringify(label)}) || text.startsWith(${JSON.stringify(label)}));
    });
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`tab not found: ${label}`);
  if (paths.length > 0) await waitForApiPaths(`tab ${label}`, paths, mark);
  await sleep(500);
}

async function closeDrawer() {
  const closed = await evaluate(`(() => {
    const button = document.querySelector('.ant-drawer-open .ant-drawer-close') || document.querySelector('.ant-drawer-close');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!closed) throw new Error('drawer close button not found');
  await poll('drawer close', async () => !(await evaluate("Boolean(document.querySelector('.ant-drawer-open'))")));
  await sleep(300);
}

// FR-UX-019: the expanded shell rail follows the 13px menu; at 176px the longest
// zh-CN label (模型池与路由) must fit without ellipsis, and the measured rail width
// guards against drifting back to the old 196px gutter.
async function assertShellRail() {
  const rail = await evaluate(`(() => {
    const sider = document.querySelector('.ant-layout-sider');
    if (!sider) return { error: 'sidebar root missing' };
    const labels = [...document.querySelectorAll('.ant-layout-sider .ant-menu-item .ant-menu-title-content')];
    return {
      width: Math.round(sider.getBoundingClientRect().width),
      labels: labels.map((node) => ({
        text: (node.innerText || '').trim(),
        clientWidth: node.clientWidth,
        scrollWidth: node.scrollWidth,
      })),
    };
  })()`);
  if (!rail || rail.error) throw new Error(`shell rail is not measurable: ${JSON.stringify(rail)}`);
  if (rail.width !== 176) throw new Error(`expanded shell rail is ${rail.width}px, expected 176px`);
  if (rail.labels.length === 0) throw new Error('shell rail rendered no menu labels');
  const clipped = rail.labels.filter((label) => label.scrollWidth > label.clientWidth + 1);
  if (clipped.length > 0) {
    throw new Error(`shell rail clipped zh-CN menu labels: ${JSON.stringify(clipped)}`);
  }
  return rail;
}

// FR-UI-012: the upstream surface is split into a list-only sites page (/upstream/sites)
// and an accounts page (/upstream/accounts) that switches between the two-column key
// workbench and the account ledger. These helpers seed the fixtures needed by that walk
// and check the URL state, the height-adaptive key pager and the no-scroll layout.
async function adminJson(method, path, body) {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} returned HTTP ${response.status}`);
  return response.json();
}

async function locationState() {
  return evaluate(`(() => {
    const params = new URLSearchParams(location.search);
    return {
      pathname: location.pathname,
      search: location.search,
      params: Object.fromEntries(params.entries()),
    };
  })()`);
}

// FR-UI-033 option B: /pricing has five top-level tabs rendered as <button role="tab"
// aria-selected>; the active tab is read from aria-selected and matched by its accessible
// name (or visible-text prefix), because a count badge may be appended to innerText.
const PRICING_TABS_ZH = ['上游报价台账', '下游 Key 倒挂', '上游 Key → 可用下游 Key', '模型区间与口径', '逐行明细'];

async function pricingTabState() {
  return evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    const tabs = [...content.querySelectorAll('[role="tab"]')];
    const active = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') || null;
    const labelOf = (tab) => (tab.getAttribute('aria-label') || tab.innerText || '').trim();
    return {
      count: tabs.length,
      labels: tabs.map(labelOf),
      active: active ? labelOf(active) : '',
      param: new URLSearchParams(location.search).get('priceTab') || '',
      path: location.pathname,
    };
  })()`);
}

async function expectLocation(description, expected, timeoutMs = 15000) {
  let lastLocation = null;
  try {
    return await poll(description, async () => {
      const current = await locationState();
      lastLocation = current;
      if (expected.pathname !== undefined && current.pathname !== expected.pathname) return false;
      if (expected.search !== undefined && current.search !== expected.search) return false;
      for (const [key, value] of Object.entries(expected.params ?? {})) {
        if ((current.params[key] ?? null) !== value) return false;
      }
      return current;
    }, timeoutMs);
  } catch (error) {
    // A failed location wait is usually a redirect/normalization race; report what the
    // URL actually was at the last poll so the failure explains itself.
    throw new Error(
      `${description}: ${error instanceof Error ? error.message : String(error)}; lastLocation=${JSON.stringify(lastLocation)}; expected=${JSON.stringify(expected)}`,
    );
  }
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await poll(`viewport ${width}x${height}`, async () =>
    (await evaluate('innerWidth + "x" + innerHeight')) === `${width}x${height}`);
  // Give the resize listener a frame to re-render the adaptive key pagination.
  await sleep(450);
}

async function upstreamScrollState() {
  return evaluate(`(() => {
    const metrics = (node) => node ? {
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
    } : null;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      page: metrics(document.querySelector('.mh-content-flush-body .mh-us-page')),
      menu: metrics(document.querySelector('.mh-app-menu')),
      sider: metrics(document.querySelector('.mh-app-sider .ant-layout-sider-children')),
    };
  })()`);
}

function assertUpstreamNoScroll(state, context) {
  if (!state.page) throw new Error(`${context}: the upstream page container was not rendered`);
  if (state.page.scrollHeight > state.page.clientHeight + 1) {
    throw new Error(`${context}: the page scrolls vertically (${state.page.scrollHeight} > ${state.page.clientHeight})`);
  }
  if (!state.menu) throw new Error(`${context}: the sidebar menu was not rendered`);
  if (state.menu.scrollHeight > state.menu.clientHeight + 1) {
    throw new Error(`${context}: the sidebar menu scrolls vertically (${state.menu.scrollHeight} > ${state.menu.clientHeight})`);
  }
  if (state.sider && state.sider.scrollHeight > state.sider.clientHeight + 1) {
    throw new Error(`${context}: the sidebar column scrolls vertically (${state.sider.scrollHeight} > ${state.sider.clientHeight})`);
  }
}

async function siteTableScrollState() {
  return evaluate(`(() => {
    const page = document.querySelector('.mh-us-site-page');
    const panel = page?.querySelector('.mh-us-sites-panel');
    const wrapper = page?.querySelector('.mh-us-site-table-wrap');
    const body = wrapper?.querySelector('.ant-table-body');
    const pager = page?.querySelector('.mh-us-site-pager');
    const rect = (node) => node ? node.getBoundingClientRect() : null;
    return {
      rows: page?.querySelectorAll('.mh-us-site-table .ant-table-tbody > tr.ant-table-row').length ?? -1,
      pageOverflowY: page ? getComputedStyle(page).overflowY : '',
      panelBottom: rect(panel)?.bottom ?? null,
      pagerTop: rect(pager)?.top ?? null,
      pagerBottom: rect(pager)?.bottom ?? null,
      wrapperHeight: wrapper?.clientHeight ?? null,
      bodyClientHeight: body?.clientHeight ?? null,
      bodyScrollHeight: body?.scrollHeight ?? null,
      viewportHeight: innerHeight,
    };
  })()`);
}


async function expectPricingTab(label, allowedParams) {
  const state = await pricingTabState();
  if (state.count !== PRICING_TABS_ZH.length) {
    throw new Error(`/pricing expected ${PRICING_TABS_ZH.length} top-level tabs, found ${state.count}: ${JSON.stringify(state.labels)}`);
  }
  for (const expected of PRICING_TABS_ZH) {
    if (!state.labels.some((value) => value.startsWith(expected))) {
      throw new Error(`/pricing is missing tab ${expected}: ${JSON.stringify(state.labels)}`);
    }
  }
  if (!state.active.startsWith(label)) {
    throw new Error(`/pricing expected active tab ${label}, found ${JSON.stringify(state.active)}`);
  }
  if (!allowedParams.includes(state.param)) {
    throw new Error(`/pricing expected priceTab in ${JSON.stringify(allowedParams)}, found ${JSON.stringify(state.param)}`);
  }
  if (state.path !== '/pricing') throw new Error(`/pricing tab changed the path to ${state.path}`);
  return state;
}

// Sets a controlled React input/textarea value through the native setter so onChange fires.
async function setReactInput(selector, value) {
  return evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return false;
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

try {
  const target = await poll('browser target', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!response.ok) return null;
    const list = await response.json();
    return list.find((item) => item.type === 'page') ?? null;
  });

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
    emit(message.method, message.params);
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await navigate('/');
  await poll('login redirect', async () => (await evaluate('location.pathname')) === '/login');
  const initialHeading = await evaluate('document.querySelector("h2,h3")?.innerText || ""');
  if (!initialHeading) throw new Error('login page did not render');
  assertNoRawI18nKeys(await pageText(), '/login');
  if (rawI18nLeafKeys.has(initialHeading.trim())) {
    throw new Error(`login heading is a raw i18n key: ${initialHeading}`);
  }

  // Exercise the real login form (not a sessionStorage shortcut).
  await evaluate("localStorage.setItem('mh.language', 'zh-CN'); localStorage.setItem('mh.theme.mode', 'light');");
  await send('Page.reload');
  await poll('login page after language reload', async () => {
    return (await evaluate('location.pathname')) === '/login' &&
      (await pageText()).includes('本地管理控制台');
  });
  await screenshot('zh-login.png');
  const loginHeading = await evaluate('document.querySelector("h2,h3")?.innerText || ""');
  await evaluate(`(() => {
    const input = document.querySelector('input[type="password"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(token)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await evaluate('document.querySelector("button[type=submit]")?.click()');
  await poll('login submit', async () => (await evaluate('location.pathname')) === '/');
  await navigate('/', { expectedPath: '/' });
  const tokenStored = await evaluate("sessionStorage.getItem('mh.admin.token')");
  if (tokenStored !== token) throw new Error('login did not store the admin token in sessionStorage');
  await poll('overview title', async () => (await contentText()).includes('ModelHarbor') || (await contentText()).length > 100);
  shellRail = await assertShellRail();

  if (!pricingOnly) {
    // Global search: "/" opens it, entity names are grouped, and closing restores the page.
    await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))");
    await poll('global search modal', async () => (await evaluate('Boolean(document.querySelector(".ant-modal"))')));
    await evaluate(`(() => {
      const input = document.querySelector('.ant-modal input');
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Demo');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await poll('global search result', async () => (await pageText()).includes('Demo Site'));
    await evaluate('document.querySelector(".ant-modal-close")?.click()');
    await poll('global search close', async () => !(await evaluate('Boolean(document.querySelector(".ant-modal"))')));
  }

  // M2 billing reports: fail early with a precise list when the backend is not ready.
  await preflightBillingEndpoints();
  const billingChecks = [];
  // Hoisted so the pricing-only scope can still build the same report shape.
  let requestsTimeChecks = [];
  let darkTheme = '';
  let upstreamChecks = [];

  const zhPages = [
    ['/', 'overview', true, [], { waitApi: ['/api/v1/admin/consumption'] }],
    ['/upstream/sites', 'sites', true, ['Demo Site', '站点总数', '新增站点'], {}],
    [
      '/upstream/accounts',
      'accounts',
      true,
      ['双栏工作台', '账号台账', '账号总数', 'Key 清单'],
      {
        ready: async () => evaluate(`(() => {
          const page = document.querySelector('.mh-ac-page');
          return Boolean(
            page?.querySelector('.mh-sk-layout .mh-sk-account')
              && page.querySelector('.mh-sk-stage h2')?.innerText.trim()
              && page.querySelector('.mh-sk-table-wrap tbody tr.ant-table-row'),
          );
        })()`),
      },
    ],
    ['/routing', 'routing', true, ['deepseek-v4-pro'], {}],
    ['/keys', 'keys', true, ['demo-key'], {}],
    ['/requests', 'requests', true, ['deepseek-v4-pro'], {}],
    [
      '/runtime/probe',
      'model-probe',
      true,
      ['模型探测 · 因果台账', '全部目标'],
      {
        waitApi: ['/api/v1/admin/probe-flow/ledger', '/api/v1/admin/key-sources'],
        forbidApi: [
          '/api/v1/admin/probe-flow/overview',
          '/api/v1/admin/probe-flow/matrix',
          '/api/v1/admin/probe-flow/timeline',
        ],
      },
    ],
    [
      '/runtime/log-probe',
      'runtime-log-probe',
      true,
      ['采集作用域', '待回写队列'],
      {
        waitApi: ['/api/v1/admin/billing/overview'],
        forbidApi: [
          '/api/v1/admin/probe-flow/overview',
          '/api/v1/admin/probe-flow/matrix',
          '/api/v1/admin/probe-flow/timeline',
        ],
      },
    ],
    ['/settings', 'settings', true, [], {}],
    [
      '/settings?tab=probe',
      'settings-probe',
      true,
      ['首次探测队列', '主动探测'],
      { waitApi: ['/api/v1/admin/settings/probe'] },
    ],
    [
      '/cost',
      'cost',
      true,
      // /cost is the Bento cockpit since the cost redesign; these are its stable window cards.
      ['已确认实付', '业务实付', '对账进度'],
      {
        waitApi: [
          '/api/v1/admin/consumption',
          '/api/v1/admin/key-sources',
          '/api/v1/admin/downstream-keys',
        ],
      },
    ],
    [
      '/pricing',
      'pricing',
      true,
// FR-UI-033 option B: the default view is the upstream quote ledger, not a stacked
      // price-change list; the five top-level tabs are present on first paint and the two
      // window-wide checks load with the report. The trend series must not be requested yet.
      ['上游报价台账', '下游 Key 倒挂', '上游 Key → 可用下游 Key', '模型区间与口径', '逐行明细', '下游倒挂', '下游未核验'],
      {
        waitApi: [
          '/api/v1/admin/pricing',
          '/api/v1/admin/pricing/standard-check',
          '/api/v1/admin/pricing/downstream-check',
          '/api/v1/admin/key-sources',
        ],
        forbidApi: ['/api/v1/admin/pricing/series'],
      },
    ],
    [
      '/cache',
      'cache',
      true,
      ['缓存命中率', '趋势分析', '来源分析'],
      {
        waitApi: [
          '/api/v1/admin/cache',
          '/api/v1/admin/key-sources',
          '/api/v1/admin/downstream-keys',
        ],
      },
    ],
  ];
  const zhWalk = pricingOnly ? zhPages.filter(([path]) => path === '/pricing') : zhPages;
  for (const [path, name, shot, mustContain, options] of zhWalk) {
    await openPage(`zh-${name}`, path, {
      screenshot: shot ? `zh-${name}.png` : undefined,
      mustContain,
      ...options,
    });
  }
  if (!pricingOnly) {
    await navigate('/reports', { expectedPath: '/cost' });
    const reportsNavGone = await evaluate(`![...document.querySelectorAll('.mh-app-menu .ant-menu-item')]
      .some((item) => item.innerText.trim() === '报表')`);
    if (!reportsNavGone) throw new Error('retired 报表 navigation entry is still visible');
    billingChecks.push('reports-page-retired');
  }
  const runtimeChecks = [];
  if (!pricingOnly) {

  // DEC-034: 运行 exposes only two direct entries — 模型探测（原探测运行）and 日志探测.
  // The old /runtime model probe and the 探测与观测 parent are gone.
  const expectedProbeItems = ['模型探测', '日志探测'];
  const readProbeNav = () => evaluate(`(() => {
    const menu = document.querySelector('.mh-app-menu');
    return {
      items: [...(menu?.querySelectorAll('.ant-menu-item') ?? [])].map((item) => item.innerText.trim()),
      selected: menu?.querySelector('.ant-menu-item-selected')?.innerText.trim() ?? '',
      hasSubmenu: Boolean(menu?.querySelector('.ant-menu-submenu')),
      breadcrumb: document.querySelector('.ant-breadcrumb')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
    };
  })()`);
  await navigate('/runtime/probe', { expectedPath: '/runtime/probe' });
  const modelProbeNav = await poll('运行 exposes only the model and log probe entries', async () => {
    const state = await readProbeNav();
    return expectedProbeItems.every((item) => state.items.includes(item))
      && state.items.includes('探测运行') === false
      && state.items.includes('探测与观测') === false
      && state.selected === '模型探测'
      && state.hasSubmenu === false
      && state.breadcrumb.includes('运行')
      && state.breadcrumb.includes('模型探测')
      && state.breadcrumb.includes('探测与观测') === false
      ? state : false;
  });
  if (!modelProbeNav.breadcrumb.includes('模型探测')) {
    throw new Error(`model probe breadcrumb missing its page name: ${JSON.stringify(modelProbeNav)}`);
  }
  const openedLogProbe = await evaluate(`(() => {
    const item = [...document.querySelectorAll('.mh-app-menu .ant-menu-item')]
      .find((node) => node.innerText.trim() === '日志探测');
    if (!item) return false;
    item.click();
    return true;
  })()`);
  if (!openedLogProbe) throw new Error('sidebar 日志探测 entry not found');
  await expectLocation('sidebar 日志探测 opens /runtime/log-probe', { pathname: '/runtime/log-probe' });
  const logProbeNav = await poll('log probe keeps its own sidebar selection', async () => {
    const state = await readProbeNav();
    return state.selected === '日志探测'
      && state.hasSubmenu === false
      && state.breadcrumb.includes('运行')
      && state.breadcrumb.includes('日志探测')
      && state.breadcrumb.includes('探测与观测') === false
      ? state : false;
  });
  for (const item of expectedProbeItems) {
    if (!logProbeNav.items.includes(item)) {
      throw new Error(`运行 probe entries changed: ${JSON.stringify(logProbeNav)}`);
    }
  }
  for (const stale of ['探测运行', '探测与观测']) {
    if (logProbeNav.items.includes(stale)) {
      throw new Error(`stale probe navigation entry ${stale}: ${JSON.stringify(logProbeNav)}`);
    }
  }
  runtimeChecks.push('probe-sidebar-model-log-direct');
  const zhProfitSettings = await openPage('zh-settings-profit', '/settings?tab=profit', {
    mustContain: ['收益数据源与统计范围', '主机', '端口', '数据库名', '用户名', '密码', 'SSL 模式', '连接超时（秒）'],
    waitApi: ['/api/v1/admin/profit/settings'],
    screenshot: 'zh-settings-profit.png',
  });
  if (zhProfitSettings.body.includes('Sub2API PostgreSQL 连接字符串')) {
    throw new Error('profit settings still ask for a complete PostgreSQL connection string');
  }

  // FR-UI-027: the downstream PostgreSQL connection is entered as key fields.
  const setProfitInput = (id, value) => evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify('#' + id)});
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const clickProfitSave = () => evaluate(`(() => {
    const form = document.querySelector('#host')?.closest('form');
    const button = form?.querySelector('button[type="submit"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  const readProfitSettings = async () => {
    const response = await fetch(new URL('/api/v1/admin/profit/settings', baseUrl), {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`profit settings read returned HTTP ${response.status}`);
    return response.json();
  };
  for (const [id, value] of [
    ['host', '127.0.0.1'], ['database', 'sub2api'], ['username', 'read'], ['password', 'smoke-secret'],
  ]) {
    if (!(await setProfitInput(id, value))) throw new Error(`profit connection field #${id} was not rendered`);
  }
  await sleep(100);
  if (!(await clickProfitSave())) throw new Error('profit connection save button was not found');
  const savedProfitSettings = await poll('structured profit connection saved', async () => {
    const value = await readProfitSettings();
    return value.configured && value.connection?.host === '127.0.0.1' ? value : false;
  });
  if (savedProfitSettings.connection.database !== 'sub2api' || savedProfitSettings.connection.username !== 'read' ||
      savedProfitSettings.connection.passwordSet !== true || JSON.stringify(savedProfitSettings).includes('smoke-secret')) {
    throw new Error(`structured profit connection response is wrong: ${JSON.stringify(savedProfitSettings)}`);
  }
  await poll('profit password field cleared after save', async () =>
    (await evaluate("document.querySelector('#password')?.value === ''")) === true);
  const savedPasswordPlaceholder = await evaluate("document.querySelector('#password')?.placeholder || ''");
  if (!savedPasswordPlaceholder.includes('已保存密码')) throw new Error('saved-password placeholder was not shown');

  // Changing a key field with an empty password must keep the saved password.
  if (!(await setProfitInput('host', 'db.example'))) throw new Error('profit host field disappeared');
  await sleep(100);
  if (!(await clickProfitSave())) throw new Error('profit connection save button disappeared');
  await poll('profit connection password retained', async () => {
    const value = await readProfitSettings();
    return value.connection?.host === 'db.example' && value.connection?.passwordSet === true;
  });

  // Clearing the saved connection still uses the explicit confirmation.
  await poll('profit clear checkbox enabled', async () => await evaluate(`(() => {
    const label = [...document.querySelectorAll('.ant-checkbox-wrapper')]
      .find((node) => node.innerText.includes('清除已保存的连接'));
    const input = label?.querySelector('input[type="checkbox"]');
    return Boolean(input && !input.disabled);
  })()`));
  const checkedClear = await evaluate(`(() => {
    const label = [...document.querySelectorAll('.ant-checkbox-wrapper')]
      .find((node) => node.innerText.includes('清除已保存的连接'));
    const input = label?.querySelector('input[type="checkbox"]');
    if (!input) return false;
    input.click();
    return true;
  })()`);
  if (!checkedClear) throw new Error('clear saved connection checkbox was not rendered');
  await poll('profit clear checkbox checked', async () => await evaluate(`(() => {
    const label = [...document.querySelectorAll('.ant-checkbox-wrapper')]
      .find((node) => node.innerText.includes('清除已保存的连接'));
    return Boolean(label?.querySelector('input[type="checkbox"]')?.checked);
  })()`));
  if (!(await clickProfitSave())) throw new Error('profit connection clear submit was not found');
  await poll('profit clear confirmation', async () => (await evaluate("Boolean(document.querySelector('.ant-modal-confirm'))")) === true);
  const confirmedClear = await evaluate(`(() => {
    const button = document.querySelector('.ant-modal-confirm .ant-btn-primary');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!confirmedClear) throw new Error('profit clear confirmation button was not found');
  await poll('profit connection cleared', async () => {
    const value = await readProfitSettings();
    return value.configured === false && value.connection === null;
  });
  await poll('profit connection fields reset', async () =>
    (await evaluate("document.querySelector('#host')?.value === ''")) === true);
  billingChecks.push('profit-structured-connection');

  // FR-UI-015: /requests defaults to today's business day. "All" is explicit in the URL
  // (time=all) because a missing time no longer means unbounded history; the default and
  // "all" choices never show a time tag, while clearing a non-default window returns to today.
  requestsTimeChecks = [];
  const statusResponse = await fetch(new URL('/api/v1/admin/status', baseUrl), {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const businessTimeZone = (await statusResponse.json())?.timeZone || 'Asia/Shanghai';
  const businessDay = (offsetDays = 0) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: businessTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const pick = (type) => parts.find((part) => part.type === type)?.value ?? '';
    const date = new Date(`${pick('year')}-${pick('month')}-${pick('day')}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offsetDays);
    return date.toISOString().slice(0, 10);
  };
  const requestsTimeState = async () => evaluate(`(() => {
    const selected = document.querySelector('.mh-log-time-seg .ant-segmented-item-selected')?.innerText.trim() ?? '';
    const tags = [...document.querySelectorAll('.mh-log-filter-tag')].map((item) => item.innerText.trim());
    const params = new URLSearchParams(location.search);
    return {
      selected,
      tags,
      time: params.get('time'),
      from: params.get('from'),
      to: params.get('to'),
      body: document.querySelector('.mh-log-table-panel')?.innerText ?? '',
    };
  })()`);
  const expectRequestsTime = async (description, check) => {
    const state = await poll(description, async () => {
      const current = await requestsTimeState();
      return check(current) ? current : false;
    });
    return state;
  };
  const clickRequestsTime = async (label) => {
    const clicked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('.mh-log-time-seg .ant-segmented-item')]
        .find((element) => element.innerText.trim() === ${JSON.stringify(label)});
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`/requests time preset not found: ${label}`);
  };
  const expectRequestsWindow = (paths, mark, expectedFrom, expectedTo) => {
    for (const apiPath of paths) {
      const call = apiResponses.slice(mark).find((item) => item.path === apiPath);
      if (!call) throw new Error(`/requests did not query ${apiPath}`);
      const callParams = new URLSearchParams(call.search ?? '');
      const from = callParams.get('from');
      const to = callParams.get('to');
      if (expectedFrom === null) {
        if (from !== null || to !== null) {
          throw new Error(`/requests all-time ${apiPath} still sent a time window: ${call.search}`);
        }
        continue;
      }
      if (!from?.startsWith(`${expectedFrom}T00:00:00`) || !to?.startsWith(`${expectedTo}T00:00:00`)) {
        throw new Error(`/requests ${apiPath} did not use the business-day window ${expectedFrom}..${expectedTo}: ${call.search}`);
      }
    }
  };
  const requestPaths = ['/api/v1/admin/requests', '/api/v1/admin/requests/summary'];

  const defaultRequestsMark = apiResponses.length;
  await openPage('zh-requests-time', '/requests', { mustContain: ['deepseek-v4-pro'] });
  const defaultRequests = await expectRequestsTime('requests default today', (state) =>
    state.selected === '今日' &&
    state.time === null &&
    state.from === null &&
    state.to === null &&
    state.body.includes('deepseek-v4-pro'),
  );
  if (defaultRequests.tags.some((tag) => tag.startsWith('时间范围'))) {
    throw new Error(`/requests default window should not render a time tag: ${JSON.stringify(defaultRequests.tags)}`);
  }
  expectRequestsWindow(requestPaths, defaultRequestsMark, businessDay(0), businessDay(1));
  requestsTimeChecks.push('requests-default-today');

  const allRequestsMark = apiResponses.length;
  await clickRequestsTime('全部');
  const allRequests = await expectRequestsTime('requests all time explicit', (state) =>
    state.selected === '全部' &&
    state.time === 'all' &&
    state.from === null &&
    state.to === null &&
    state.body.includes('deepseek-v4-pro'),
  );
  if (allRequests.tags.some((tag) => tag.startsWith('时间范围'))) {
    throw new Error(`/requests all-time should not render a time tag: ${JSON.stringify(allRequests.tags)}`);
  }
  expectRequestsWindow(requestPaths, allRequestsMark, null, null);
  requestsTimeChecks.push('requests-all-explicit');

  await clickRequestsTime('昨天');
  const yesterdayRequests = await expectRequestsTime('requests yesterday excludes today rows', (state) =>
    state.selected === '昨天' &&
    state.time === 'yesterday' &&
    !state.body.includes('deepseek-v4-pro') &&
    state.body.includes('没有匹配的记录'),
  );
  if (!yesterdayRequests.tags.some((tag) => tag.startsWith('时间范围: 昨天'))) {
    throw new Error(`/requests yesterday should render a time tag: ${JSON.stringify(yesterdayRequests.tags)}`);
  }
  requestsTimeChecks.push('requests-yesterday-tag');

  const clearRequestsTime = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.mh-log-toolbar-chips button')]
      .find((item) => item.innerText.trim() === '清除筛选');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clearRequestsTime) throw new Error('/requests clear filters action not found');
  const restoredRequests = await expectRequestsTime('requests clear filters restores today', (state) =>
    state.selected === '今日' &&
    state.time === null &&
    state.from === null &&
    state.to === null &&
    state.body.includes('deepseek-v4-pro'),
  );
  if (restoredRequests.tags.some((tag) => tag.startsWith('时间范围'))) {
    throw new Error(`/requests restored default should not render a time tag: ${JSON.stringify(restoredRequests.tags)}`);
  }
  requestsTimeChecks.push('requests-clear-restores-today');

  // FR-UI-014 / FR-DK-033: check the real drawer and preview API without issuing a key.
  await navigate('/keys', { expectedPath: '/keys' });
  const previewPath = '/api/v1/admin/downstream-keys/preview';
  const previewMark = apiResponses.length;
  const openEditor = await poll('issue key button', async () => evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((item) => item.innerText.trim() === '新建 Key');
    if (!button) return false;
    button.click();
    return true;
  })()`));
  if (!openEditor) throw new Error('key editor did not open');
  await waitForApiPaths('initial key draft preview', [previewPath], previewMark);
  await poll('preview model and two-column layout', async () => evaluate(`(() => {
    const drawer = document.querySelector('.ant-drawer-open');
    const formInput = drawer?.querySelector('input[placeholder="例如：Claude Code 工作项目"]');
    const panel = drawer?.querySelector('section[aria-label="模型实时预览"]');
    if (!panel?.innerText.includes('deepseek-v4-pro') || !formInput) return false;
    const left = formInput.getBoundingClientRect();
    const right = panel.getBoundingClientRect();
    const submit = drawer.querySelector('button[type="submit"]').getBoundingClientRect();
    return left.right < right.left && right.top < innerHeight / 2 && submit.bottom <= innerHeight;
  })()`));
  // FR-UI-014: the strategy selector must explain every strategy without opening a tooltip.
  const strategyGuideReady = await evaluate(`(() => {
    const drawer = document.querySelector('.ant-drawer-open');
    const item = [...drawer.querySelectorAll('.ant-form-item')].find((node) =>
      node.querySelector('.ant-form-item-label')?.innerText.trim() === '调度策略');
    const help = item?.querySelector('.ant-form-item-extra')?.innerText ?? '';
    return Boolean(item?.querySelector('.ant-select-selector')) &&
      help.includes('所有策略都先经过准入') &&
      help.includes('沿用该模型路由当前的调度策略');
  })()`);
  if (!strategyGuideReady) throw new Error('key strategy guide is missing from the issuing form');
  const openedStrategies = await evaluate(`(() => {
    const drawer = document.querySelector('.ant-drawer-open');
    const item = [...drawer.querySelectorAll('.ant-form-item')].find((node) =>
      node.querySelector('.ant-form-item-label')?.innerText.trim() === '调度策略');
    const selector = item?.querySelector('.ant-select-selector');
    if (!selector) return false;
    selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    selector.click();
    return true;
  })()`);
  if (!openedStrategies) throw new Error('dispatch strategy dropdown did not open');
  const strategyPopup = await poll('dispatch strategy descriptions', async () => evaluate(`(() => {
    const popup = [...document.querySelectorAll('.ant-select-dropdown')]
      .find((node) => node.offsetParent !== null && node.querySelector('.mh-strategy-option'));
    if (!popup) return false;
    const bounds = popup.getBoundingClientRect();
    const options = [...popup.querySelectorAll('.ant-select-item-option')].map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        label: node.querySelector('.mh-strategy-option-title')?.innerText.trim() ?? '',
        description: node.querySelector('.mh-strategy-option-description')?.innerText.trim() ?? '',
        fullyVisible: rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1,
      };
    });
    return options.length === 7 && options.every((option) =>
      option.label && option.description.length > 20 && option.fullyVisible) ? options : false;
  })()`));
  for (const label of ['跟随路由', '顺序优先', '分层轮询', '均匀分摊（按请求）', '成本优先', '稳定优先', '智能均衡']) {
    if (!strategyPopup.some((option) => option.label === label)) {
      throw new Error(`dispatch strategy option is missing ${label}: ${strategyPopup.map((option) => option.label).join('|')}`);
    }
  }
  const fairShare = strategyPopup.find((option) => option.label === '均匀分摊（按请求）');
  if (!fairShare?.description.includes('不按 Token 数量或消费金额均摊')) {
    throw new Error(`fair_share description is ambiguous: ${JSON.stringify(fairShare)}`);
  }
  await screenshot('zh-key-strategy-dropdown.png');
  const pickedStrategy = await evaluate(`(() => {
    const popup = [...document.querySelectorAll('.ant-select-dropdown')]
      .find((node) => node.offsetParent !== null);
    const option = [...(popup?.querySelectorAll('.ant-select-item-option') ?? [])]
      .find((node) => node.querySelector('.mh-strategy-option-title')?.innerText.trim() === '成本优先');
    if (!option) return false;
    option.click();
    return true;
  })()`);
  if (!pickedStrategy) throw new Error('could not select the cost_first strategy option');
  await poll('selected strategy guide updates', async () => evaluate(`(() => {
    const drawer = document.querySelector('.ant-drawer-open');
    const item = [...drawer.querySelectorAll('.ant-form-item')].find((node) =>
      node.querySelector('.ant-form-item-label')?.innerText.trim() === '调度策略');
    const help = item?.querySelector('.ant-form-item-extra')?.innerText ?? '';
    return help.includes('平滑成功率不低于 90%') &&
      help.includes('不会放宽来源、模型、倍率、预算、冷却或协议的限制');
  })()`));
  await screenshot('zh-key-strategy-guide.png');
  const filterMark = apiResponses.length;
  const searched = await evaluate(`(() => {
    const search = document.querySelector('input[aria-label="在预览中搜索模型"]');
    if (!search) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'browser-smoke-no-match');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!searched) throw new Error('model preview search not found');
  await poll('model preview search filters locally', async () => evaluate(`(() => {
    const panel = document.querySelector('section[aria-label="模型实时预览"]');
    return !!panel?.querySelector('.ant-empty') && !panel.innerText.includes('deepseek-v4-pro');
  })()`));
  if (apiResponses.slice(filterMark).some(({ path }) => path === previewPath)) {
    throw new Error('local preview search unexpectedly requested the API');
  }
  await closeDrawer();

  // FR-UI-012: /upstream is now a split surface. /upstream/sites is a list-only site
  // table (no 查看 Key, no row navigation, ten rows per page); /upstream/accounts
  // combines the two-column key workbench with the account ledger in one page.
  // Seed enough fixtures for both list pagers and the height-adaptive key pager.
  upstreamChecks = [];
  const siteList = (await adminJson('GET', '/api/v1/admin/sites')).sites ?? [];
  const demoSite = siteList.find((site) => site.name === 'Demo Site');
  const managedSite = siteList.find((site) => site.name === 'Managed Site');
  if (!demoSite || !managedSite) throw new Error('the seeded Demo Site / Managed Site fixtures are missing');
  const demoSiteId = demoSite.id;
  const managedSiteId = managedSite.id;

  // Ten extra sites push the sites list past its default ten-row page.
  for (let index = 3; index <= 12; index += 1) {
    const name = `Smoke Site ${String(index).padStart(2, '0')}`;
    if (siteList.some((site) => site.name === name)) continue;
    await adminJson('POST', '/api/v1/admin/sites', {
      name, platform: 'sub2api', baseUrl: demoSite.baseUrl, enabled: true,
    });
  }
  const listSiteAccounts = async (siteId) =>
    (await adminJson('GET', `/api/v1/admin/sites/${siteId}/accounts`)).accounts ?? [];
  const listAccountTokens = async (accountId) =>
    (await adminJson('GET', `/api/v1/admin/accounts/${accountId}/tokens`)).tokens ?? [];
  const demoAccounts = await listSiteAccounts(demoSiteId);
  const mainAccount = demoAccounts.find((account) => account.name === 'Main Account');
  if (!mainAccount) throw new Error('the seeded Main Account fixture is missing');
  let batchAccount = demoAccounts.find((account) => account.name === 'Batch Account');
  if (!batchAccount) {
    batchAccount = (await adminJson('POST', `/api/v1/admin/sites/${demoSiteId}/accounts`, {
      name: 'Batch Account', credential: 'sk-batch-account', enabled: true,
    })).account;
  }
  if (!batchAccount?.id) throw new Error('the Batch Account fixture has no id');

  // Nine keys on Main Account (seven on the first page at 1440x1000, two on page 2).
  const existingMainKeys = await listAccountTokens(mainAccount.id);
  for (let index = 2; index <= 9; index += 1) {
    const name = `Page Key ${String(index).padStart(2, '0')}`;
    if (existingMainKeys.some((item) => item.name === name)) continue;
    await adminJson('POST', `/api/v1/admin/accounts/${mainAccount.id}/tokens`, {
      name, credential: `sk-page-${index}`, enabled: index % 3 !== 0,
    });
  }
  const existingBatchKeys = await listAccountTokens(batchAccount.id);
  for (let index = 1; index <= 3; index += 1) {
    const name = `Batch Key ${String(index).padStart(2, '0')}`;
    if (existingBatchKeys.some((item) => item.name === name)) continue;
    await adminJson('POST', `/api/v1/admin/accounts/${batchAccount.id}/tokens`, {
      name, credential: `sk-batch-${index}`, enabled: index !== 2,
    });
  }

  // Five more accounts under Managed Site (the last one disabled) give the ledger a
  // second page without growing the Demo Site rail used by the no-scroll checks.
  const managedAccounts = await listSiteAccounts(managedSiteId);
  for (let index = 1; index <= 5; index += 1) {
    const name = `Ledger Account ${String(index).padStart(2, '0')}`;
    if (managedAccounts.some((account) => account.name === name)) continue;
    await adminJson('POST', `/api/v1/admin/sites/${managedSiteId}/accounts`, {
      name, credential: `sk-ledger-${index}`, enabled: index !== 5,
    });
  }
  const seededSites = (await adminJson('GET', '/api/v1/admin/sites')).sites ?? [];
  const seededAccounts = [];
  for (const site of seededSites) seededAccounts.push(...await listSiteAccounts(site.id));
  const siteTotal = seededSites.length;
  const enabledSiteTotal = seededSites.filter((site) => site.enabled).length;
  const disabledSiteTotal = siteTotal - enabledSiteTotal;
  const accountTotal = seededAccounts.length;
  const enabledAccountTotal = seededAccounts.filter((account) => account.enabled).length;
  const mainKeyTotal = (await listAccountTokens(mainAccount.id)).length;
  const batchKeyTotal = (await listAccountTokens(batchAccount.id)).length;
  if (siteTotal <= 10) throw new Error(`expected more than ten sites to exercise the default site page size, got ${siteTotal}`);
  if (accountTotal <= 5) throw new Error(`expected more than five accounts to exercise ledger pagination, got ${accountTotal}`);
  if (mainKeyTotal < 8) throw new Error(`expected at least eight keys on Main Account for pagination, got ${mainKeyTotal}`);
  const sitePages = Math.max(1, Math.ceil(siteTotal / 10));
  const firstSiteRows = Math.min(10, siteTotal);
  const lastSiteRows = siteTotal - 10 * (sitePages - 1);
  const lastSiteStart = 10 * (sitePages - 1) + 1;
  const keyPagesAt1000 = Math.max(1, Math.ceil(mainKeyTotal / 7));
  const firstKeyRows = Math.min(7, mainKeyTotal);
  const compactPages = Math.max(1, Math.ceil(mainKeyTotal / 3));
  const compactLastRows = mainKeyTotal - 3 * (compactPages - 1);
  const compactLastStart = 3 * (compactPages - 1) + 1;
  const ledgerPages = Math.max(1, Math.ceil(accountTotal / 5));
  const firstLedgerRows = Math.min(5, accountTotal);
  const lastLedgerRows = accountTotal - 5 * (ledgerPages - 1);
  const lastLedgerStart = 5 * (ledgerPages - 1) + 1;

  // /upstream lands on the list-only sites page; table rows no longer open a detail.
  await navigate('/upstream');
  await expectLocation('/upstream redirects to /upstream/sites', { pathname: '/upstream/sites' });
  const siteRowCount = () => evaluate(
    `document.querySelectorAll('.mh-us-site-page .mh-us-site-table .ant-table-tbody > tr.ant-table-row').length`,
  );
  await poll('sites list renders after the /upstream redirect', async () => (await siteRowCount()) > 0);
  await poll(`sites page 1 shows ${firstSiteRows} rows`, async () => (await siteRowCount()) === firstSiteRows);
  const sitePager = await evaluate(`(() => {
    const page = document.querySelector('.mh-us-site-page');
    const buttons = [...(page?.querySelectorAll('.mh-us-site-pager .mh-us-pagearrow') ?? [])];
    const headers = [...(page?.querySelectorAll('.mh-us-site-table thead th') ?? [])]
      .map((node) => node.innerText.trim())
      // AntD adds an empty scrollbar-gutter header cell when scroll.y is set.
      .filter(Boolean);
    return {
      headers,
      summary: page?.querySelector('.mh-us-site-pager-summary')?.innerText.trim() ?? '',
      showCount: page?.querySelector('.mh-us-site-showcount')?.innerText.trim() ?? '',
      selectionColumns: page?.querySelectorAll('.mh-us-site-table .ant-table-selection-column').length ?? -1,
      oldFooter: page?.querySelectorAll('.mh-dp-table-footer').length ?? -1,
      pageSizeControls: page?.querySelectorAll('.mh-dp-page-size, .mh-dp-page-jump-wrap').length ?? -1,
      notes: page?.querySelectorAll('.mh-dp-notes').length ?? -1,
      viewKeys: [...(page?.querySelectorAll('button') ?? [])].filter((button) => button.innerText.trim() === '查看 Key').length,
      workbench: Boolean(page?.querySelector('.mh-sk-layout')),
      viewSwitch: Boolean(page?.querySelector('.mh-us-view-switch')),
      prevDisabled: buttons.find((button) => button.innerText.includes('上一页'))?.disabled ?? null,
      nextDisabled: buttons.find((button) => button.innerText.includes('下一页'))?.disabled ?? null,
    };
  })()`);
  const expectedSiteHeaders = ['站点', '平台', '根地址', '账号', '余额 (USD)', '今日消耗 (USD)', '数据时间', '状态', '操作'];
  if (JSON.stringify(sitePager.headers) !== JSON.stringify(expectedSiteHeaders)) {
    throw new Error(`sites table should match the approved nine-column design: ${JSON.stringify(sitePager.headers)}`);
  }
  if (sitePager.summary !== `第 1–${firstSiteRows} 个 / 共 ${siteTotal} 个`) {
    throw new Error(`sites footer summary is wrong: ${JSON.stringify(sitePager)}`);
  }
  if (sitePager.showCount !== `显示 ${siteTotal} / ${siteTotal} 个站点`) {
    throw new Error(`sites toolbar count is wrong: ${JSON.stringify(sitePager)}`);
  }
  if (sitePager.viewKeys !== 0 || sitePager.workbench || sitePager.viewSwitch) {
    throw new Error(`sites page should be list-only without 查看 Key / workbench / view switch: ${JSON.stringify(sitePager)}`);
  }
  if (sitePager.selectionColumns !== 0 || sitePager.oldFooter !== 0 || sitePager.pageSizeControls !== 0 || sitePager.notes !== 0) {
    throw new Error(`sites page still has retired table/footer/notes chrome: ${JSON.stringify(sitePager)}`);
  }
  if (sitePager.prevDisabled !== true || sitePager.nextDisabled !== false) {
    throw new Error(`sites pager button states are wrong on page 1: ${JSON.stringify(sitePager)}`);
  }
  upstreamChecks.push('sites-list-only-default-page-size');

  // The approved combined site screen is one panel holding the toolbar (search + status
  // chips + clear + count), the nine-column table and the custom text pager. Row
  // selection, sorting, page-size/jump chrome, the column picker, the toolbar refresh
  // button, the platform filter and the old notes block are all gone.
  const siteChrome = await evaluate(`(() => {
    const page = document.querySelector('.mh-us-site-page');
    const panel = page?.querySelector('.mh-us-sites-panel');
    const buttonTexts = [...(page?.querySelectorAll('button') ?? [])].map((button) => button.innerText.trim());
    const pagerButtons = [...(panel?.querySelectorAll('.mh-us-site-pager .mh-us-pagebtn') ?? [])];
    return {
      panels: page?.querySelectorAll('.mh-us-sites-panel').length ?? -1,
      legacyPanels: page?.querySelectorAll('.mh-dp-panel, .mh-dp-filters, .mh-dp-card, .mh-dp-notes, .mh-dp-table-footer').length ?? -1,
      panelHasToolbar: Boolean(panel?.querySelector('.mh-us-site-toolbar')),
      panelHasTable: Boolean(panel?.querySelector('.mh-us-site-table-wrap .mh-us-site-table')),
      panelHasPager: Boolean(panel?.querySelector('.mh-us-site-pager')),
      chips: [...(panel?.querySelectorAll('.mh-us-site-chipgroup .mh-us-site-chip') ?? [])].map((chip) => ({
        label: chip.querySelector('span')?.innerText.trim() ?? '',
        count: chip.querySelector('b')?.innerText.trim() ?? '',
        active: chip.classList.contains('is-active'),
        pressed: chip.getAttribute('aria-pressed'),
      })),
      clearLinks: panel?.querySelectorAll('.mh-us-site-clear').length ?? -1,
      sorters: page?.querySelectorAll('.ant-table-column-sorter, .ant-table-column-sorters, th.ant-table-column-has-sorters').length ?? -1,
      antPagers: page?.querySelectorAll('.ant-pagination').length ?? -1,
      pagerArrows: pagerButtons.filter((button) => button.classList.contains('mh-us-pagearrow'))
        .map((button) => ({ text: button.innerText.replace(/\\s+/g, ' ').trim(), disabled: button.disabled })),
      pagerNumbers: pagerButtons.filter((button) => !button.classList.contains('mh-us-pagearrow'))
        .map((button) => button.innerText.trim()),
      checkboxes: page?.querySelectorAll('.ant-checkbox, .ant-table-selection-column').length ?? -1,
      hasColumnPicker: buttonTexts.some((text) => text.includes('列显示')),
      hasRefreshButton: buttonTexts.some((text) => text === '刷新'),
      hasPlatformFilter: Boolean(page?.querySelector('.mh-dp-quickgroup, .mh-dp-chip')),
      hasCreateTimeHeader: (page?.querySelector('.mh-us-site-table thead')?.innerText ?? '').includes('创建时间'),
    };
  })()`);
  const expectedChips = [
    { label: '全部', count: String(siteTotal), active: true },
    { label: '启用', count: String(enabledSiteTotal), active: false },
    { label: '停用', count: String(disabledSiteTotal), active: false },
  ];
  if (siteChrome.panels !== 1 || siteChrome.legacyPanels !== 0
      || !siteChrome.panelHasToolbar || !siteChrome.panelHasTable || !siteChrome.panelHasPager) {
    throw new Error(`sites page is not the approved single panel: ${JSON.stringify(siteChrome)}`);
  }
  if (siteChrome.chips.length !== expectedChips.length || siteChrome.chips.some((chip, index) =>
    chip.label !== expectedChips[index].label || chip.count !== expectedChips[index].count
      || chip.active !== expectedChips[index].active || chip.pressed !== String(expectedChips[index].active))) {
    throw new Error(`sites status chips are wrong: ${JSON.stringify(siteChrome.chips)}`);
  }
  if (siteChrome.clearLinks !== 0) throw new Error('the sites clear link should stay hidden without filters');
  if (siteChrome.sorters !== 0 || siteChrome.checkboxes !== 0
      || siteChrome.hasCreateTimeHeader || siteChrome.hasPlatformFilter) {
    throw new Error(`sites table still has retired selection/sort/platform/created-at chrome: ${JSON.stringify(siteChrome)}`);
  }
  if (siteChrome.antPagers !== 0 || siteChrome.hasColumnPicker || siteChrome.hasRefreshButton) {
    throw new Error(`sites page still has a retired antd pager, column picker or toolbar refresh: ${JSON.stringify(siteChrome)}`);
  }
  const expectedPagerNumbers = Array.from({ length: sitePages }, (_, index) => String(index + 1)).join(',');
  if (siteChrome.pagerNumbers.join(',') !== expectedPagerNumbers) {
    throw new Error(`sites text pager page buttons are wrong: ${JSON.stringify(siteChrome.pagerNumbers)}`);
  }
  if (!siteChrome.pagerArrows[0]?.text.includes('上一页') || siteChrome.pagerArrows[0]?.disabled !== true
      || !siteChrome.pagerArrows[1]?.text.includes('下一页') || siteChrome.pagerArrows[1]?.disabled !== false) {
    throw new Error(`sites text pager arrows are wrong: ${JSON.stringify(siteChrome.pagerArrows)}`);
  }
  upstreamChecks.push('sites-single-panel-nine-columns-text-pager');

  const siteRowClicked = await evaluate(`(() => {
    const row = document.querySelector('.mh-us-site-page .mh-us-site-table .ant-table-tbody > tr.ant-table-row');
    const cell = row?.querySelector('td:nth-child(1)');
    if (!cell) return false;
    cell.click();
    return true;
  })()`);
  if (!siteRowClicked) throw new Error('the first site row has no site cell to click');
  await sleep(450);
  const afterSiteRowClick = await evaluate(`(() => {
    // AntD keeps a once-mounted Modal in the DOM with display:none; only a visible
    // overlay proves that clicking the row opened something.
    const visible = (selector) => [...document.querySelectorAll(selector)]
      .some((node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden');
    return {
      path: location.pathname + location.search,
      modal: visible('.ant-modal'),
      drawer: visible('.ant-drawer-open'),
    };
  })()`);
  if (afterSiteRowClick.path !== '/upstream/sites' || afterSiteRowClick.modal || afterSiteRowClick.drawer) {
    throw new Error(`a sites table row still opens a site detail or overlay: ${JSON.stringify(afterSiteRowClick)}`);
  }
  upstreamChecks.push('sites-row-does-not-navigate');

  const nextSitePage = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.mh-us-site-page .mh-us-site-pager .mh-us-pagearrow')]
      .find((item) => item.innerText.includes('下一页'));
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!nextSitePage) throw new Error('the sites next-page button was not available on page 1');
  await poll('sites bottom pager reaches the final page', async () => (await siteRowCount()) === lastSiteRows);
  const sitePageTwo = await evaluate(`(() => ({
    activePage: document.querySelector('.mh-us-site-page .mh-us-site-pager .mh-us-pagebtn.is-active')?.innerText.trim() ?? '',
    summary: document.querySelector('.mh-us-site-page .mh-us-site-pager-summary')?.innerText.trim() ?? '',
  }))()`);
  if (sitePageTwo.activePage !== String(sitePages)) {
    throw new Error(`sites final page button is wrong: ${JSON.stringify(sitePageTwo)}`);
  }
  if (sitePageTwo.summary !== `第 ${lastSiteStart}–${siteTotal} 个 / 共 ${siteTotal} 个`) {
    throw new Error(`sites final page summary is wrong: ${JSON.stringify(sitePageTwo)}`);
  }
  await screenshot('zh-sites-page2.png');
  upstreamChecks.push('sites-bottom-pager');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.mh-us-site-page .mh-us-site-pager .mh-us-pagearrow')]
      .find((item) => item.innerText.includes('上一页'));
    if (button && !button.disabled) button.click();
  })()`);
  await poll('sites pager returns to page 1', async () => (await siteRowCount()) === firstSiteRows);
  assertUpstreamNoScroll(await upstreamScrollState(), 'sites list at 1440x1000');
  upstreamChecks.push('sites-no-page-scroll');
  const siteTable1000 = await siteTableScrollState();
  if (siteTable1000.pageOverflowY !== 'hidden') {
    throw new Error(`sites page should own no vertical scroll: ${JSON.stringify(siteTable1000)}`);
  }
  if (
    siteTable1000.rows !== firstSiteRows
    || siteTable1000.bodyClientHeight == null
    || siteTable1000.bodyScrollHeight == null
    || siteTable1000.bodyScrollHeight > siteTable1000.bodyClientHeight + 1
  ) {
    throw new Error(`sites page should show ten rows without table scrolling at 1440x1000: ${JSON.stringify(siteTable1000)}`);
  }
  if (
    siteTable1000.pagerTop == null
    || siteTable1000.pagerBottom == null
    || siteTable1000.pagerTop < 0
    || siteTable1000.pagerBottom > siteTable1000.viewportHeight + 1
  ) {
    throw new Error(`sites pager should stay inside the viewport at 1440x1000: ${JSON.stringify(siteTable1000)}`);
  }
  upstreamChecks.push('sites-table-ten-rows-one-viewport');

  await setViewport(1440, 900);
  await poll('sites table becomes its own scroll region at 1440x900', async () => {
    const state = await siteTableScrollState();
    return state.rows === firstSiteRows
      && state.bodyClientHeight != null
      && state.bodyScrollHeight != null
      && state.bodyScrollHeight > state.bodyClientHeight + 2;
  });
  const siteTable900 = await siteTableScrollState();
  assertUpstreamNoScroll(await upstreamScrollState(), 'sites list with inner table scroll at 1440x900');
  if (
    siteTable900.pagerTop == null
    || siteTable900.pagerBottom == null
    || siteTable900.pagerTop < 0
    || siteTable900.pagerBottom > siteTable900.viewportHeight + 1
  ) {
    throw new Error(`sites pager should stay visible while the table scrolls at 1440x900: ${JSON.stringify(siteTable900)}`);
  }
  await screenshot('zh-sites-table-scroll-1440x900.png');
  upstreamChecks.push('sites-table-scrolls-inside-at-1440x900');
  await setViewport(1440, 1000);
  await poll('sites table fits ten rows again at 1440x1000', async () => {
    const state = await siteTableScrollState();
    return state.bodyClientHeight != null
      && state.bodyScrollHeight != null
      && state.bodyScrollHeight <= state.bodyClientHeight + 1;
  });

  // Status chips and the debounced search write URL state, narrow the list, and the
  // clear link restores the unfiltered first page.
  const clickSiteChip = async (label) => {
    const clicked = await evaluate(`(() => {
      const chip = [...document.querySelectorAll('.mh-us-site-page .mh-us-site-chipgroup .mh-us-site-chip')]
        .find((node) => node.querySelector('span')?.innerText.trim() === ${JSON.stringify(label)});
      if (!chip || chip.disabled) return false;
      chip.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`site status chip not found or disabled: ${label}`);
  };
  await clickSiteChip('停用');
  await poll('sites 停用 chip filters to the empty state and writes state=disabled', async () => {
    const state = await locationState();
    if (state.pathname !== '/upstream/sites' || state.params.state !== 'disabled') return false;
    const view = await evaluate(`(() => {
      const page = document.querySelector('.mh-us-site-page');
      const activeChip = [...(page?.querySelectorAll('.mh-us-site-chip.is-active') ?? [])]
        .find((node) => node.querySelector('span')?.innerText.trim() === '停用');
      return {
        rows: page?.querySelectorAll('.mh-us-site-table .ant-table-tbody > tr.ant-table-row').length ?? -1,
        empty: page?.querySelector('.mh-us-site-table .ant-empty')?.innerText.includes('没有匹配的站点') ?? false,
        activeLabel: page?.querySelector('.mh-us-site-chip.is-active span')?.innerText.trim() ?? '',
        activePressed: activeChip?.getAttribute('aria-pressed') ?? null,
        showCount: page?.querySelector('.mh-us-site-showcount')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
        clear: Boolean(page?.querySelector('.mh-us-site-clear')),
        pager: Boolean(page?.querySelector('.mh-us-site-pager')),
      };
    })()`);
    return view.rows === 0 && view.empty && view.activeLabel === '停用' && view.activePressed === 'true'
      && view.showCount === `显示 0 / ${siteTotal} 个站点` && view.clear && !view.pager ? view : false;
  });
  upstreamChecks.push('sites-status-chip-filters-and-writes-url');

  await clickSiteChip('全部');
  await poll('sites 全部 chip clears state and restores page 1', async () => {
    const state = await locationState();
    return state.pathname === '/upstream/sites' && !('state' in state.params)
      && (await siteRowCount()) === firstSiteRows;
  });

  const typedSiteSearch = await evaluate(`(() => {
    const input = document.querySelector('.mh-us-site-page input[aria-label="搜索站点"]');
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Demo');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!typedSiteSearch) throw new Error('the sites search input was not found');
  await poll('sites search debounces into siteSearch and narrows the list', async () => {
    const state = await locationState();
    if (state.pathname !== '/upstream/sites' || state.params.siteSearch !== 'Demo') return false;
    const view = await evaluate(`(() => {
      const page = document.querySelector('.mh-us-site-page');
      return {
        rows: [...(page?.querySelectorAll('.mh-us-site-table .ant-table-tbody > tr.ant-table-row') ?? [])]
          .map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
        summary: page?.querySelector('.mh-us-site-pager-summary')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
        showCount: page?.querySelector('.mh-us-site-showcount')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
        clear: Boolean(page?.querySelector('.mh-us-site-clear')),
        activeChip: page?.querySelector('.mh-us-site-chip.is-active span')?.innerText.trim() ?? '',
      };
    })()`);
    return view.rows.length === 1 && view.rows[0].includes('Demo Site')
      && view.summary === '第 1–1 个 / 共 1 个'
      && view.showCount === `显示 1 / ${siteTotal} 个站点`
      && view.activeChip === '全部' && view.clear ? view : false;
  });
  upstreamChecks.push('sites-search-debounce-filters-and-writes-url');

  const clearedSiteFilters = await evaluate(`(() => {
    const button = document.querySelector('.mh-us-site-page .mh-us-site-clear');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clearedSiteFilters) throw new Error('the sites clear-filters link was not found');
  await poll('sites clear link restores the unfiltered page and URL', async () => {
    const state = await locationState();
    if (state.pathname !== '/upstream/sites' || 'siteSearch' in state.params || 'state' in state.params) return false;
    const view = await evaluate(`(() => {
      const page = document.querySelector('.mh-us-site-page');
      return {
        rows: page?.querySelectorAll('.mh-us-site-table .ant-table-tbody > tr.ant-table-row').length ?? -1,
        value: page?.querySelector('input[aria-label="搜索站点"]')?.value ?? null,
        summary: page?.querySelector('.mh-us-site-pager-summary')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
        showCount: page?.querySelector('.mh-us-site-showcount')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
        clear: Boolean(page?.querySelector('.mh-us-site-clear')),
        activeChip: page?.querySelector('.mh-us-site-chip.is-active span')?.innerText.trim() ?? '',
      };
    })()`);
    return view.rows === firstSiteRows && view.value === '' && !view.clear && view.activeChip === '全部'
      && view.summary === `第 1–${firstSiteRows} 个 / 共 ${siteTotal} 个`
      && view.showCount === `显示 ${siteTotal} / ${siteTotal} 个站点` ? view : false;
  });
  upstreamChecks.push('sites-search-clear-restores-list');

  // The sidebar exposes independent 站点 / 账号 entries and keeps only the active one lit.
  const sidebarState = await evaluate(`(() => {
    const menu = document.querySelector('.mh-app-menu');
    return {
      items: [...(menu?.querySelectorAll('.ant-menu-item') ?? [])].map((item) => item.innerText.trim()),
      selected: menu?.querySelector('.ant-menu-item-selected')?.innerText.trim() ?? '',
    };
  })()`);
  for (const label of ['站点', '账号']) {
    if (!sidebarState.items.includes(label)) throw new Error(`sidebar lacks the ${label} entry: ${JSON.stringify(sidebarState.items)}`);
  }
  if (sidebarState.selected !== '站点') throw new Error(`sites page highlights the wrong sidebar entry: ${sidebarState.selected}`);
  const clickSidebar = async (label) => {
    const clicked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('.mh-app-menu .ant-menu-item')]
        .find((node) => node.innerText.trim() === ${JSON.stringify(label)});
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`sidebar entry not found: ${label}`);
  };
  await clickSidebar('账号');
  await expectLocation('sidebar 账号 opens /upstream/accounts', { pathname: '/upstream/accounts' });
  await poll('accounts page renders from the sidebar', () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    return Boolean(page?.querySelector('.mh-sk-layout .mh-sk-account') && page.querySelector('.mh-sk-stage h2'));
  })()`));
  // The accounts page normalizes the URL to view=workbench&account=<id> once its token
  // queries settle. Let that replace-navigation finish before leaving, otherwise the
  // pending normalization can race the next sidebar click and pull the URL back to the
  // accounts path.
  await poll('sidebar accounts URL normalizes to view=workbench', async () => {
    const state = await locationState();
    return state.pathname === '/upstream/accounts'
      && state.params.view === 'workbench'
      && typeof state.params.account === 'string' && state.params.account.length > 0;
  });
  const accountsSidebarSelected = await evaluate(
    `document.querySelector('.mh-app-menu .ant-menu-item-selected')?.innerText.trim() ?? ''`,
  );
  if (accountsSidebarSelected !== '账号') {
    throw new Error(`accounts page highlights the wrong sidebar entry: ${accountsSidebarSelected}`);
  }
  upstreamChecks.push('sidebar-sites-accounts-entries');
  await clickSidebar('站点');
  await expectLocation('sidebar 站点 opens /upstream/sites', { pathname: '/upstream/sites' });
  await poll('sites page returns from the sidebar', async () => (await siteRowCount()) > 0);

  // Two-column workbench: rail + focused account stage, bottom key pager, no old drawer.
  await navigate(`/upstream/accounts?view=workbench&site=${demoSiteId}`);
  const workbenchReady = () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    return Boolean(
      page?.querySelector('.mh-sk-layout .mh-sk-account')
        && page.querySelector('.mh-sk-stage h2')?.innerText.trim() === 'Main Account'
        && page.querySelectorAll('.mh-sk-table-wrap tbody tr.ant-table-row').length > 0,
    );
  })()`);
  await poll('Demo Site workbench renders Main Account', workbenchReady);
  await expectLocation('workbench keeps view/site and writes account into the URL', {
    pathname: '/upstream/accounts',
    params: { view: 'workbench', account: String(mainAccount.id), site: String(demoSiteId) },
  });
  const keyRowCount = () => evaluate(
    `document.querySelectorAll('.mh-ac-page .mh-sk-table-wrap .ant-table-tbody > tr.ant-table-row').length`,
  );
  const keyRowTexts = () => evaluate(
    `[...document.querySelectorAll('.mh-ac-page .mh-sk-table-wrap .ant-table-tbody > tr.ant-table-row')].map((row) => row.innerText)`,
  );
  const keyPagerState = () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    const pager = page?.querySelector('.mh-sk-table-wrap + .mh-us-pager');
    const table = page?.querySelector('.mh-sk-table-wrap');
    return {
      summary: page?.querySelector('.mh-sk-listheading p')?.innerText.trim() ?? '',
      range: pager?.querySelector('span')?.innerText.trim() ?? '',
      indicator: pager?.querySelector('.ant-pagination-item-active')?.innerText.trim() ?? '',
      pages: pager?.querySelectorAll('.ant-pagination-item').length ?? 0,
      pagerTop: pager?.getBoundingClientRect().top ?? null,
      tableBottom: table?.getBoundingClientRect().bottom ?? null,
      overflow: page?.querySelectorAll('.mh-sk-overflow').length ?? 0,
    };
  })()`);
  const clickKeyPager = async (pageNumber) => {
    const clicked = await evaluate(`(() => {
      const item = document.querySelector('.mh-ac-page .mh-us-pager .ant-pagination-item-${pageNumber}');
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`key pager page ${pageNumber} was not rendered`);
  };
  await poll(`Main Account key pager shows ${firstKeyRows} rows at 1440x1000`, async () => (await keyRowCount()) === firstKeyRows);
  const mainPagerOne = await keyPagerState();
  if (mainPagerOne.summary !== `共 ${mainKeyTotal} 个 Key · 第 1 / ${keyPagesAt1000} 页`) {
    throw new Error(`Main Account key page summary is wrong: ${JSON.stringify(mainPagerOne)}`);
  }
  if (mainPagerOne.range !== `第 1–${firstKeyRows} 个 / 共 ${mainKeyTotal} 个`) {
    throw new Error(`Main Account key range is wrong: ${JSON.stringify(mainPagerOne)}`);
  }
  if (mainPagerOne.pages !== keyPagesAt1000 || mainPagerOne.indicator !== '1') {
    throw new Error(`Main Account key pager is wrong: ${JSON.stringify(mainPagerOne)}`);
  }
  if (mainPagerOne.pagerTop === null || mainPagerOne.tableBottom === null || mainPagerOne.pagerTop < mainPagerOne.tableBottom - 1) {
    throw new Error(`the key pager is not at the bottom of the table: ${JSON.stringify(mainPagerOne)}`);
  }
  if (mainPagerOne.overflow !== 0) throw new Error('the retired overflow-drawer trigger still exists in the workbench');
  upstreamChecks.push('workbench-two-column-and-bottom-pager');

  await clickKeyPager(2);
  const secondKeyRows = mainKeyTotal - 7 * (keyPagesAt1000 - 1);
  await poll('key pager reaches the last page', async () => (await keyRowCount()) === secondKeyRows);
  const mainPagerTwo = await keyPagerState();
  if (mainPagerTwo.summary !== `共 ${mainKeyTotal} 个 Key · 第 ${keyPagesAt1000} / ${keyPagesAt1000} 页`) {
    throw new Error(`Main Account key page 2 summary is wrong: ${JSON.stringify(mainPagerTwo)}`);
  }
  if (mainPagerTwo.range !== `第 ${firstKeyRows + 1}–${mainKeyTotal} 个 / 共 ${mainKeyTotal} 个`) {
    throw new Error(`Main Account key page 2 range is wrong: ${JSON.stringify(mainPagerTwo)}`);
  }
  const lastKeyTexts = await keyRowTexts();
  if (!lastKeyTexts.some((text) => text.includes('Page Key 08')) || !lastKeyTexts.some((text) => text.includes('Page Key 09'))) {
    throw new Error(`the last key page does not expose the tail keys: ${JSON.stringify(lastKeyTexts)}`);
  }
  if (lastKeyTexts.some((text) => text.includes('Page Key 02'))) {
    throw new Error('key page 2 still lists a page-1 key');
  }
  await sleep(250);
  await screenshot('zh-accounts-keys-page2.png');
  upstreamChecks.push('workbench-key-pagination-reaches-tail');
  await clickKeyPager(1);
  await poll('key pager returns to page 1', async () => (await keyRowCount()) === firstKeyRows);

  // Switching accounts in the rail updates the stage and the ?account= URL state.
  const switchedToBatch = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.mh-ac-page .mh-sk-account')]
      .find((item) => item.innerText.includes('Batch Account'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!switchedToBatch) throw new Error('the Batch Account rail entry is missing');
  await poll('account switch selects Batch Account in the workbench', () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    const active = page?.querySelector('.mh-sk-account.is-active');
    return Boolean(
      page?.querySelectorAll('.mh-sk-account.is-active').length === 1
        && active?.innerText.includes('Batch Account')
        && page.querySelector('.mh-sk-stage h2')?.innerText.trim() === 'Batch Account',
    );
  })()`));
  await expectLocation('account switch writes the account id into the URL', {
    pathname: '/upstream/accounts',
    params: { view: 'workbench', account: String(batchAccount.id), site: String(demoSiteId) },
  });
  await poll('Batch Account key list renders', async () => (await keyRowCount()) === Math.min(7, batchKeyTotal));
  const batchPager = await keyPagerState();
  if (batchPager.summary !== `共 ${batchKeyTotal} 个 Key · 第 1 / 1 页` || batchPager.pages !== 1) {
    throw new Error(`Batch Account key pagination is wrong: ${JSON.stringify(batchPager)}`);
  }
  await screenshot('zh-accounts-batch-account.png');
  upstreamChecks.push('workbench-account-switch');
  const switchedBack = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.mh-ac-page .mh-sk-account')]
      .find((item) => item.innerText.includes('Main Account'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!switchedBack) throw new Error('the Main Account rail entry is missing');
  await poll('account switch returns to Main Account', () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    return Boolean(
      page?.querySelector('.mh-sk-account.is-active')?.innerText.includes('Main Account')
        && page.querySelector('.mh-sk-stage h2')?.innerText.trim() === 'Main Account',
    );
  })()`));
  await poll('Main Account key pager resets to page 1', async () => (await keyRowCount()) === firstKeyRows);

  // Key page size follows window height (7 / 6 / 3 at 1000 / 900 / 768); both upstream
  // pages and the sidebar stay inside common desktop viewports.
  const keyResponsiveChecks = [];
  for (const [width, height, expectedSize] of [[1440, 1000, 7], [1440, 900, 6], [1366, 768, 3]]) {
    await setViewport(width, height);
    const expectedRows = Math.min(expectedSize, mainKeyTotal);
    const expectedPages = Math.max(1, Math.ceil(mainKeyTotal / expectedSize));
    await poll(`key rows adapt to ${width}x${height}`, async () => (await keyRowCount()) === expectedRows);
    const pager = await keyPagerState();
    if (pager.summary !== `共 ${mainKeyTotal} 个 Key · 第 1 / ${expectedPages} 页`) {
      throw new Error(`key pager summary at ${width}x${height}: ${JSON.stringify(pager)}`);
    }
    if (pager.pages !== expectedPages || pager.indicator !== '1') {
      throw new Error(`key pager pages at ${width}x${height}: ${JSON.stringify(pager)}`);
    }
    assertUpstreamNoScroll(await upstreamScrollState(), `accounts workbench at ${width}x${height}`);
    keyResponsiveChecks.push(`${width}x${height}:${expectedRows}rows/${expectedPages}pages`);
    if (height !== 1000) await screenshot(`zh-accounts-workbench-${width}x${height}.png`);
  }
  upstreamChecks.push(`key-adaptive-pagination:${keyResponsiveChecks.join(',')}`);
  await clickKeyPager(compactPages);
  await poll('key pager reaches the final compact page at 1366x768', async () => (await keyRowCount()) === compactLastRows);
  const compactPager = await keyPagerState();
  if (compactPager.summary !== `共 ${mainKeyTotal} 个 Key · 第 ${compactPages} / ${compactPages} 页`
      || compactPager.range !== `第 ${compactLastStart}–${mainKeyTotal} 个 / 共 ${mainKeyTotal} 个`) {
    throw new Error(`1366x768 final key page state is wrong: ${JSON.stringify(compactPager)}`);
  }
  upstreamChecks.push('key-adaptive-pagination-tail');
  await clickKeyPager(1);
  await poll('key pager returns to page 1 at 1366x768', async () => (await keyRowCount()) === Math.min(3, mainKeyTotal));
  await setViewport(1440, 1000);
  await poll('key pager restores seven rows at 1440x1000', async () => (await keyRowCount()) === firstKeyRows);

  // Explicit view switch: URL view=ledger|workbench, account and site follow the switch.
  const switchAccountView = async (label) => {
    const clicked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('.mh-ac-page .mh-us-view-switch .ant-segmented-item')]
        .find((node) => node.innerText.trim() === ${JSON.stringify(label)});
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`account view switch not found: ${label}`);
  };
  const ledgerRowCount = () => evaluate(
    `document.querySelectorAll('.mh-ac-page .mh-us-ledger-panel tbody tr.ant-table-row').length`,
  );
  await switchAccountView('账号台账');
  await expectLocation('账号台账 switch writes view=ledger and drops account', {
    pathname: '/upstream/accounts',
    params: { view: 'ledger', account: null, site: String(demoSiteId) },
  });
  await poll('ledger shows the two Demo Site accounts', async () => (await ledgerRowCount()) === 2);
  const demoLedger = await evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    const table = page?.querySelector('.mh-us-ledger-panel .ant-table');
    return {
      text: table?.innerText ?? '',
      workbench: Boolean(page?.querySelector('.mh-sk-layout')),
      keyTable: Boolean(page?.querySelector('.mh-sk-table-wrap')),
    };
  })()`);
  if (!demoLedger.text.includes('Main Account') || !demoLedger.text.includes('Batch Account') || demoLedger.text.includes('Managed Account')) {
    throw new Error(`Demo Site ledger rows are wrong: ${JSON.stringify(demoLedger)}`);
  }
  if (demoLedger.workbench || demoLedger.keyTable) throw new Error('the ledger still renders the workbench key table');
  // AntD Segmented moves the selected class at the end of its switch transition; wait for it
  // instead of reading the class right after the URL and rows have already changed.
  await poll('ledger view switch marks 账号台账 selected', () => evaluate(
    `document.querySelector('.mh-ac-page .mh-us-view-switch .ant-segmented-item-selected')?.innerText.trim() === '账号台账'`,
  ));
  upstreamChecks.push('ledger-view-switch-url');
  await switchAccountView('双栏工作台');
  await expectLocation('双栏工作台 switch restores view=workbench and the account', {
    pathname: '/upstream/accounts',
    params: { view: 'workbench', account: String(mainAccount.id), site: String(demoSiteId) },
  });
  await poll('workbench returns with Main Account selected', workbenchReady);
  await poll('workbench view switch marks 双栏工作台 selected', () => evaluate(
    `document.querySelector('.mh-ac-page .mh-us-view-switch .ant-segmented-item-selected')?.innerText.trim() === '双栏工作台'`,
  ));

  const ledgerState = () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    const panel = page?.querySelector('.mh-us-ledger-panel');
    const pager = panel?.querySelector('.mh-us-pager');
    const table = panel?.querySelector('.ant-table');
    return {
      count: page?.querySelector('.mh-us-ledger-count')?.innerText.trim() ?? '',
      range: pager?.querySelector('span')?.innerText.trim() ?? '',
      indicator: pager?.querySelector('.ant-pagination-item-active')?.innerText.trim() ?? '',
      pages: pager?.querySelectorAll('.ant-pagination-item').length ?? 0,
      pagerTop: pager?.getBoundingClientRect().top ?? null,
      tableBottom: table?.getBoundingClientRect().bottom ?? null,
      stateSelected: page?.querySelector('.mh-us-ledger-toolbar .ant-segmented-item-selected')?.innerText.trim() ?? '',
      selectedView: page?.querySelector('.mh-us-view-switch .ant-segmented-item-selected')?.innerText.trim() ?? '',
      rows: [...(panel?.querySelectorAll('tbody tr.ant-table-row') ?? [])].map((row) => row.innerText),
    };
  })()`);
  const ledgerPageClick = async (pageNumber) => {
    const clicked = await evaluate(`(() => {
      const item = document.querySelector('.mh-ac-page .mh-us-ledger-panel .mh-us-pager .ant-pagination-item-${pageNumber}');
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`ledger pager page ${pageNumber} was not rendered`);
  };
  const clickLedgerState = async (label) => {
    const clicked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('.mh-ac-page .mh-us-ledger-toolbar .ant-segmented-item')]
        .find((node) => node.innerText.trim() === ${JSON.stringify(label)});
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`ledger state filter not found: ${label}`);
  };

  // The ledger pages accounts five at a time at the bottom of its table.
  await navigate('/upstream/accounts?view=ledger');
  const ledgerReady = () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    return Boolean(page?.querySelector('.mh-us-ledger-panel .ant-table-tbody tr.ant-table-row'));
  })()`);
  await poll('all-accounts ledger renders', ledgerReady);
  await poll(`ledger page 1 shows ${firstLedgerRows} accounts`, async () => (await ledgerRowCount()) === firstLedgerRows);
  await expectLocation('ledger deep link keeps view=ledger', { pathname: '/upstream/accounts', params: { view: 'ledger' } });
  const ledgerOne = await ledgerState();
  if (ledgerOne.count !== `显示 ${accountTotal} / ${accountTotal} 个账号`) {
    throw new Error(`ledger account count is wrong: ${JSON.stringify(ledgerOne)}`);
  }
  if (ledgerOne.range !== `第 1–${firstLedgerRows} 个 / 共 ${accountTotal} 个`) {
    throw new Error(`ledger page 1 range is wrong: ${JSON.stringify(ledgerOne)}`);
  }
  if (ledgerOne.pages !== ledgerPages || ledgerOne.indicator !== '1') {
    throw new Error(`ledger pager is wrong: ${JSON.stringify(ledgerOne)}`);
  }
  if (ledgerOne.pagerTop === null || ledgerOne.tableBottom === null || ledgerOne.pagerTop < ledgerOne.tableBottom - 1) {
    throw new Error(`the ledger pager is not at the bottom of its table: ${JSON.stringify(ledgerOne)}`);
  }
  if (ledgerOne.stateSelected !== '全部账号' || ledgerOne.selectedView !== '账号台账') {
    throw new Error(`ledger filter state is wrong: ${JSON.stringify(ledgerOne)}`);
  }
  assertUpstreamNoScroll(await upstreamScrollState(), 'accounts ledger at 1440x1000');
  await screenshot('zh-accounts-ledger.png');
  upstreamChecks.push('ledger-five-per-page-bottom-pager');
  await ledgerPageClick(2);
  await poll('ledger pager reaches its final page', async () => (await ledgerRowCount()) === lastLedgerRows);
  const ledgerTwo = await ledgerState();
  if (ledgerTwo.range !== `第 ${lastLedgerStart}–${accountTotal} 个 / 共 ${accountTotal} 个` || ledgerTwo.indicator !== String(ledgerPages)) {
    throw new Error(`ledger final page state is wrong: ${JSON.stringify(ledgerTwo)}`);
  }
  await screenshot('zh-accounts-ledger-page2.png');
  await ledgerPageClick(1);
  await poll('ledger pager returns to page 1', async () => (await ledgerRowCount()) === firstLedgerRows);
  upstreamChecks.push('ledger-pagination-reaches-tail');

  // The enabled-state filter narrows the ledger and resets after leaving the ledger view.
  await clickLedgerState('已启用');
  await poll('ledger enabled filter narrows the list', async () => {
    const state = await ledgerState();
    return state.count === `显示 ${enabledAccountTotal} / ${accountTotal} 个账号`
      && state.stateSelected === '已启用'
      && state.rows.length === Math.min(5, enabledAccountTotal)
      && !state.rows.join('\n').includes('Ledger Account 05') ? state : false;
  });
  if (enabledAccountTotal > 5) {
    await ledgerPageClick(2);
    await poll('enabled ledger page 2 excludes the disabled account', async () => {
      const state = await ledgerState();
      return state.rows.length === enabledAccountTotal - 5
        && state.rows.every((text) => !text.includes('Ledger Account 05')) ? state : false;
    });
  }
  await switchAccountView('双栏工作台');
  await expectLocation('view switch from the filtered ledger lands on the default account', {
    pathname: '/upstream/accounts',
    params: { view: 'workbench', account: String(mainAccount.id), site: null },
  });
  await poll('unfiltered workbench opens after the filtered ledger', workbenchReady);
  await switchAccountView('账号台账');
  await expectLocation('returning to the ledger drops the account param again', {
    pathname: '/upstream/accounts',
    params: { view: 'ledger', account: null },
  });
  await poll('ledger state filter resets to all when the view is re-entered', async () => {
    const state = await ledgerState();
    return state.stateSelected === '全部账号'
      && state.rows.length === firstLedgerRows
      && state.count === `显示 ${accountTotal} / ${accountTotal} 个账号` ? state : false;
  });
  upstreamChecks.push('ledger-enabled-filter-resets-on-view-switch');

  // 查看 Key in the ledger returns to the workbench, selects that account and keeps the
  // account search + site filter that were active in the ledger.
  await navigate(`/upstream/accounts?view=ledger&site=${demoSiteId}`);
  await poll('site-filtered ledger lists the Demo Site accounts', async () => {
    const state = await ledgerState();
    return state.rows.length === 2
      && state.rows.join('\n').includes('Main Account')
      && state.rows.join('\n').includes('Batch Account') ? state : false;
  });
  const typedLedgerSearch = await evaluate(`(() => {
    const input = document.querySelector('.mh-ac-page .mh-us-ledger-toolbar input[aria-label="搜索账号或站点"]')
      || document.querySelector('.mh-ac-page .mh-us-ledger-toolbar .ant-input-affix-wrapper input');
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Main');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!typedLedgerSearch) throw new Error('the ledger account search input was not found');
  await poll('ledger search keeps only Main Account', async () => {
    const state = await ledgerState();
    return state.rows.length === 1 && state.rows[0].includes('Main Account')
      && state.count === `显示 1 / ${accountTotal} 个账号` ? state : false;
  });
  const openedFromLedger = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.mh-ac-page .mh-us-ledger-panel tbody tr.ant-table-row')]
      .find((item) => item.innerText.includes('Main Account'));
    const button = [...(row?.querySelectorAll('button') ?? [])]
      .find((item) => item.innerText.trim() === '查看 Key');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!openedFromLedger) throw new Error('the ledger 查看 Key action was not found');
  await expectLocation('查看 Key returns to the workbench with the account and filters kept', {
    pathname: '/upstream/accounts',
    params: { view: 'workbench', account: String(mainAccount.id), site: String(demoSiteId) },
  });
  await poll('ledger drill-down preserves search and selects the account', () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    const active = page?.querySelector('.mh-sk-account.is-active');
    const railSearch = page?.querySelector('.mh-us-rail-tools .ant-input-affix-wrapper input');
    return Boolean(
      page
        && page.querySelectorAll('.mh-sk-account').length === 1
        && active?.innerText.includes('Main Account')
        && page.querySelector('.mh-sk-stage h2')?.innerText.trim() === 'Main Account'
        && railSearch?.value === 'Main'
        && page.querySelectorAll('.mh-sk-table-wrap tbody tr.ant-table-row').length === ${firstKeyRows},
    );
  })()`));
  await sleep(250);
  await screenshot('zh-accounts-ledger-to-workbench.png');
  assertUpstreamNoScroll(await upstreamScrollState(), 'filtered accounts workbench at 1440x1000');
  upstreamChecks.push('ledger-view-keys-selects-account-and-keeps-filters');

  // Bookmarked upstream addresses keep working: ?site= and the old site detail both
  // land on /upstream/accounts?site=<id> with the workbench filtered to that site.
  await navigate(`/upstream?site=${demoSiteId}`);
  await expectLocation('/upstream?site= redirects to accounts with the site filter', {
    pathname: '/upstream/accounts',
    params: { site: String(demoSiteId), view: 'workbench' },
  });
  await poll('legacy ?site= opens the workbench for that site', () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    return Boolean(page?.querySelector('.mh-sk-layout .mh-sk-account')
      && page.querySelector('.mh-sk-stage h2')?.innerText.trim() === 'Main Account'
      && page.querySelectorAll('.mh-sk-account').length === 2);
  })()`));
  upstreamChecks.push('legacy-upstream-site-query-redirect');
  await navigate(`/upstream/sites/${demoSiteId}`);
  await expectLocation('old /upstream/sites/:siteId redirects to accounts with the site filter', {
    pathname: '/upstream/accounts',
    params: { site: String(demoSiteId), view: 'workbench' },
  });
  await poll('old site detail address opens the workbench for that site', () => evaluate(`(() => {
    const page = document.querySelector('.mh-ac-page');
    return Boolean(page?.querySelector('.mh-sk-layout .mh-sk-account')
      && page.querySelector('.mh-sk-stage h2')?.innerText.trim() === 'Main Account'
      && page.querySelectorAll('.mh-sk-account').length === 2);
  })()`));
  upstreamChecks.push('legacy-site-detail-redirect');
  } // end of non-pricing walkthrough sections (profit / requests / runtime / upstream)

  if (!pricingOnly) {
  // /cost: methodology drawer, reconciliation tab (billing-sync) and ledger detail tab
  // (consumption/records). Empty data is fine; no amount is required.
  await openPage('zh-cost-interactions', '/cost', {
    waitApi: ['/api/v1/admin/consumption', '/api/v1/admin/key-sources', '/api/v1/admin/downstream-keys'],
  });
  const notesOpened = await evaluate(`(() => {
    const sourceTab = [...document.querySelectorAll('.mh-cost-views [role="tab"]')]
      .find((element) => element.innerText.trim() === '上游来源');
    const notes = document.querySelector('.mh-cost-scope button[aria-label="数据口径"]');
    if (sourceTab?.getAttribute('aria-selected') !== 'true' || !notes) return false;
    notes.click();
    return true;
  })()`);
  if (!notesOpened) throw new Error('/cost methodology notes not found');
  await poll('cost methodology notes', async () =>
    evaluate("Boolean(document.querySelector('.ant-drawer-open [role=dialog]'))"));
  await sleep(300);
  await screenshot('zh-cost-notes.png');
  await closeDrawer();
  billingChecks.push('cost-default-sources-and-notes');

  const scheduleMark = apiResponses.length;
  const scheduleOpened = await evaluate(`(() => {
    const button = document.querySelector('.mh-cost-scope button[aria-label="账单采集设置"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!scheduleOpened) throw new Error('/cost collection settings button not found');
  await waitForApiPaths('billing collection settings', ['/api/v1/admin/billing/schedule'], scheduleMark);
  await poll('all six billing schedule fields', async () =>
    evaluate('document.querySelectorAll("#billing-schedule input[role=spinbutton]").length === 6'));
  await evaluate('document.querySelector(".ant-modal-close")?.click()');
  await poll('billing schedule close', async () => !await evaluate('Boolean(document.querySelector(".ant-modal"))'));
  billingChecks.push('cost-billing-schedule');

  // Drill through the full source drawer rather than assuming that the fixture has billed amounts.
  for (const [name, param] of [['Demo Site', 'costSiteId'], ['Main Account', 'costAccountId'], ['Primary Key', 'costTokenId']]) {
    const opened = await evaluate(`(() => {
      const button = document.querySelector('.mh-cost-rankings .ant-card-extra button');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!opened) throw new Error(`source drawer unavailable before picking ${name}`);
    await poll(`source drawer lists ${name}`, async () => evaluate(`(() => {
      const drawer = document.querySelector('.ant-drawer-open');
      const row = [...(drawer?.querySelectorAll('tbody button') ?? [])]
        .find((button) => button.innerText.trim() === ${JSON.stringify(name)});
      if (!row) return false;
      row.click();
      return true;
    })()`));
    await poll(`source filter ${param}`, async () => evaluate(`new URLSearchParams(location.search).has(${JSON.stringify(param)})`));
  }
  await poll('upstream key selects ledger detail', async () =>
    evaluate('new URLSearchParams(location.search).get("costTab") === "records"'));
  await evaluate('document.querySelector("[aria-label=统计范围] button")?.click()');
  await poll('return to all upstreams', async () => evaluate(`(() => {
    const params = new URLSearchParams(location.search);
    return ['costSiteId', 'costAccountId', 'costTokenId', 'costTab'].every((key) => !params.has(key));
  })()`));
  billingChecks.push('cost-source-drawer-drilldown');

  await clickTabAndWait('费用构成', []);
  billingChecks.push('cost-mix-tab');

  await clickTabAndWait('维度拆分', []);
  billingChecks.push('cost-dims-tab');

  await clickTabAndWait('补账与采集', ['/api/v1/admin/billing-sync']);
  await screenshot('zh-cost-fresh.png');
  billingChecks.push('cost-fresh-tab');

  await clickTabAndWait('账单明细', ['/api/v1/admin/consumption/records']);
  await screenshot('zh-cost-records.png');
  billingChecks.push('cost-records-tab');
  } // end of non-pricing walkthrough sections (/cost)

// /pricing (FR-UI-033 option B · 上游报价台账): the default view is the upstream quote
  // ledger. The window-wide standard-price and downstream-key checks load with the report;
  // the records query is gated by the 逐行明细 tab, and the trend series is requested ONLY
  // after a ledger row is expanded and its 趋势 button is clicked. No request to
  // /pricing/series may fire before that explicit click.
  const pricingWait = [
    '/api/v1/admin/pricing',
    '/api/v1/admin/pricing/standard-check',
    '/api/v1/admin/pricing/downstream-check',
    '/api/v1/admin/key-sources',
  ];
  const pricingEvidence = {};
  const pricingMark = apiResponses.length;
  const pricingCounts = () => {
    const slice = apiResponses.slice(pricingMark);
    const count = (apiPath) => slice.filter((item) => item.path === apiPath).length;
    return {
      report: count('/api/v1/admin/pricing'),
      standard: count('/api/v1/admin/pricing/standard-check'),
      downstream: count('/api/v1/admin/pricing/downstream-check'),
      records: count('/api/v1/admin/pricing/records'),
      series: count('/api/v1/admin/pricing/series'),
    };
  };
  const expectWindowRequestsUnchanged = (after, when) => {
    for (const key of ['report', 'standard', 'downstream']) {
      if (after[key] !== pricingBaseline[key]) {
        throw new Error(`/pricing refetched window-wide ${key} data ${when}: before=${pricingBaseline[key]} after=${after[key]}`);
      }
    }
  };
  await openPage('zh-pricing-interactions', '/pricing', {
    waitApi: pricingWait,
    forbidApi: ['/api/v1/admin/pricing/series'],
  });
  await expectPricingTab('上游报价台账', ['', 'upstreams']);
  if (apiResponses.slice(pricingMark).some((item) => item.path === '/api/v1/admin/pricing/series')) {
    throw new Error('/pricing requested /pricing/series on load, before the trend button was clicked');
  }
  const pricingBaseline = pricingCounts();
  pricingEvidence.initialRequests = { ...pricingBaseline };
  for (const key of ['report', 'standard', 'downstream']) {
    if (pricingBaseline[key] < 1) throw new Error(`/pricing did not request ${key} data on load`);
  }
  if (pricingBaseline.records !== 0) {
    // Informational: option B loads the records query only when 逐行明细 becomes active.
    pricingEvidence.recordsRequestedBeforeRecordsTab = pricingBaseline.records;
  }

  const pricingLedger = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    const rows = [...content.querySelectorAll('tr[aria-expanded]')];
    return {
      text: content.innerText,
      rows: rows.length,
      expanded: rows.filter((row) => row.getAttribute('aria-expanded') === 'true').length,
    };
  })()`);
  if (pricingLedger.expanded !== 0) {
    throw new Error(`/pricing ledger rows must start collapsed; found ${pricingLedger.expanded} expanded row(s)`);
  }
  if (pricingLedger.text.includes('台账读法')) {
    throw new Error('/pricing default view stacked the 模型区间与口径 content instead of showing the ledger');
  }
  for (const expected of ['已对账', '下游倒挂', '下游未核验']) {
    if (!pricingLedger.text.includes(expected)) throw new Error(`/pricing ledger summary is missing ${expected}`);
  }
  pricingEvidence.ledgerRows = pricingLedger.rows;
  await screenshot('zh-pricing-ledger.png');
  billingChecks.push('pricing-ledger-default');

  if (pricingLedger.rows > 0) {
    // Expand the first ledger row: four price classes / five readings, models.dev standard
    // anchor and the downstream strip only appear after an explicit row click.
    const opened = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.ant-layout-content tr[aria-expanded="false"]')][0];
      if (!row) return false;
      row.click();
      return true;
    })()`);
    if (!opened) throw new Error('/pricing ledger lists rows but none exposes aria-expanded=false');
    await poll('pricing ledger row expanded', async () => evaluate(`(() => {
      const content = document.querySelector('.ant-layout-content') || document.body;
      return document.querySelectorAll('.ant-layout-content tr[aria-expanded="true"]').length === 1 &&
        content.innerText.includes('可用下游 Key');
    })()`));
    const expanded = await evaluate(`(() => {
      const content = document.querySelector('.ant-layout-content') || document.body;
      return { text: content.innerText };
    })()`);
    for (const expected of ['可用下游 Key', 'demo-key']) {
      if (!expanded.text.includes(expected)) throw new Error(`/pricing expanded ledger row is missing ${expected}`);
    }
    if (!/标准价锚点|models\.dev 标准价/.test(expanded.text)) {
      throw new Error('/pricing expanded ledger row is missing the models.dev standard-price anchor');
    }
    const statusWords = ['本链路无已对账报价', '未核验', '未倒挂', '倒挂', '本链路不可比'];
    pricingEvidence.expanded = { statusWords: statusWords.filter((word) => expanded.text.includes(word)) };
    if (pricingEvidence.expanded.statusWords.length === 0) {
      throw new Error('/pricing expanded downstream strip has no verdict text (未核验/未倒挂/倒挂/本链路不可比)');
    }
    await screenshot('zh-pricing-ledger-expanded.png');
    if (pricingCounts().series !== 0) {
      throw new Error('/pricing requested /pricing/series while expanding a row, before the trend button was clicked');
    }
    const trendClicked = await evaluate(`(() => {
      const content = document.querySelector('.ant-layout-content') || document.body;
      const button = [...content.querySelectorAll('button')].find((element) => {
        if (element.disabled) return false;
        const text = (element.innerText || '').trim();
        const aria = (element.getAttribute('aria-label') || '').trim();
        return text === '趋势' || aria === '趋势' || aria.includes('趋势');
      });
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!trendClicked) throw new Error('/pricing expanded ledger row offers no 趋势 button');
    await poll('pricing series request', async () =>
      apiResponses.slice(pricingMark).some((item) => item.path === '/api/v1/admin/pricing/series'));
    await sleep(700);
    await screenshot('zh-pricing-trend.png');
    await closeDrawer();
    billingChecks.push('pricing-trend-drawer');
    // Clicking the same row again collapses it.
    const collapsed = await evaluate(`(() => {
      const row = document.querySelector('.ant-layout-content tr[aria-expanded="true"]');
      if (!row) return false;
      row.click();
      return true;
    })()`);
    if (!collapsed) throw new Error('/pricing expanded ledger row could not be collapsed');
    await poll('pricing ledger row collapsed', async () =>
      evaluate(`document.querySelectorAll('.ant-layout-content tr[aria-expanded="true"]').length === 0`));
    billingChecks.push('pricing-ledger-expand-collapse');
  } else {
    billingChecks.push('pricing-trend-drawer-skipped-no-rows');
    pricingEvidence.expanded = { skipped: 'no ledger rows in the smoke window' };
  }

  // Downstream Key 倒挂 tab: a pure view switch (window-wide data is already loaded), with
  // KPI + downstream key cards and their own pager. The mapping table, status filters, search
  // and the per-row drawer live in the independent mappings tab below.
  await clickTabAndWait('下游 Key 倒挂', []);
  await poll('pricing downstream tab', async () =>
    (await evaluate('new URLSearchParams(location.search).get("priceTab")')) === 'downstream');
  await expectPricingTab('下游 Key 倒挂', ['downstream']);
  expectWindowRequestsUnchanged(pricingCounts(), 'when switching to the downstream tab');
  const downstreamKeys = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    return {
      text: content.innerText,
      keyCards: content.querySelectorAll('.mh-px-keycard').length,
      pagers: content.querySelectorAll('.mh-px-pager .ant-pagination').length,
    };
  })()`);
  pricingEvidence.downstreamKeys = { keyCards: downstreamKeys.keyCards, pagers: downstreamKeys.pagers };
  for (const expected of ['demo-key', '倍率上限 / 默认计费倍率', '模型范围', '来源范围', '可用映射', '已核验', '确认倒挂', '无对账样本']) {
    if (!downstreamKeys.text.includes(expected)) throw new Error(`/pricing downstream tab is missing ${expected}`);
  }
  if (!downstreamKeys.text.includes('个下游 Key')) {
    throw new Error('/pricing downstream tab is missing the downstream key pager summary');
  }
  await screenshot('zh-pricing-downstream.png');
  billingChecks.push('pricing-downstream-keys-tab');

  // The mapping table is now an independent top-level tab; switching is still a pure view
  // switch, with status filters, search and the per-row drawer.
  await clickTabAndWait('上游 Key → 可用下游 Key', []);
  await poll('pricing mappings tab', async () =>
    (await evaluate('new URLSearchParams(location.search).get("priceTab")')) === 'mappings');
  await expectPricingTab('上游 Key → 可用下游 Key', ['mappings']);
  expectWindowRequestsUnchanged(pricingCounts(), 'when switching to the mappings tab');

  const downstreamRows = () => evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    const tables = [...content.querySelectorAll('table')];
    const mapping = tables[tables.length - 1] || null;
    if (!mapping) return { count: 0, text: '' };
    const rows = [...mapping.querySelectorAll('tbody tr.ant-table-row')];
    return { count: rows.length, text: rows.map((row) => row.innerText).join('\\n') };
  })()`);
  const downstream = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    // antd Selects in the shared filter toolbar also render <input type="search">, so the
    // downstream mapping search is identified by its own aria-label / placeholder.
    const search = [...content.querySelectorAll('input[type="search"]')].find((el) => {
      const aria = el.getAttribute('aria-label') || '';
      const placeholder = el.getAttribute('placeholder') || '';
      return aria === '搜索下游倒挂映射' || placeholder === '搜索上游 Key / 下游 Key / 模型';
    }) || null;
    const chips = [...content.querySelectorAll('button[aria-pressed]')].map((el) => (el.getAttribute('aria-label') || el.innerText || '').trim());
    return {
      text: content.innerText,
      search: search ? { placeholder: search.getAttribute('placeholder') || '', aria: search.getAttribute('aria-label') || '' } : null,
      chips,
    };
  })()`);
  pricingEvidence.downstream = { search: downstream.search, chips: downstream.chips };
  for (const expected of ['demo-key', '模型范围', '来源范围', '上游 Key → 可用下游 Key', '已核验', '无对账样本']) {
    if (!downstream.text.includes(expected)) throw new Error(`/pricing downstream tab is missing ${expected}`);
  }
  if (!downstream.search) throw new Error('/pricing downstream tab has no search input');
  if (downstream.search.placeholder !== '搜索上游 Key / 下游 Key / 模型' || downstream.search.aria !== '搜索下游倒挂映射') {
    throw new Error(`/pricing downstream search input has unexpected labels: ${JSON.stringify(downstream.search)}`);
  }
  for (const chip of ['全部映射', '倒挂', '已核验未倒挂', '无对账样本']) {
    if (!downstream.chips.some((label) => label.startsWith(chip))) {
      throw new Error(`/pricing downstream tab is missing status filter ${chip}: ${JSON.stringify(downstream.chips)}`);
    }
  }
  await screenshot('zh-pricing-downstream-mappings.png');
  billingChecks.push('pricing-downstream-tab');

  const downstreamInitialRows = await downstreamRows();
  pricingEvidence.downstream.mappingRows = downstreamInitialRows.count;
  if (downstreamInitialRows.count > 0) {
    // Search matches upstream key / downstream key / model text and clears back to the full list.
    const downstreamSearchSelector = '.ant-layout-content input[aria-label="搜索下游倒挂映射"]';
    if (!(await setReactInput(downstreamSearchSelector, 'zzz-no-such-downstream-zzz'))) {
      throw new Error('/pricing downstream search input could not be driven');
    }
    await poll('pricing downstream search empties the table', async () => (await downstreamRows()).count === 0);
    await setReactInput(downstreamSearchSelector, 'demo-key');
    await poll('pricing downstream search matches demo-key', async () => (await downstreamRows()).count === downstreamInitialRows.count);
    await setReactInput(downstreamSearchSelector, '');
    await poll('pricing downstream search cleared', async () => (await downstreamRows()).count === downstreamInitialRows.count);
    billingChecks.push('pricing-downstream-search');

    // Status filters: pressing a chip must mark it pressed, never add rows, and 全部映射 restores.
    const clickDownstreamChip = async (label) => {
      const clicked = await evaluate(`(() => {
        const content = document.querySelector('.ant-layout-content') || document.body;
        const chip = [...content.querySelectorAll('button[aria-pressed]')].find((el) =>
          ((el.getAttribute('aria-label') || el.innerText || '').trim()).startsWith(${JSON.stringify(label)}));
        if (!chip) return false;
        chip.click();
        return true;
      })()`);
      if (!clicked) throw new Error(`/pricing downstream status filter not found: ${label}`);
      await sleep(350);
    };
    const pressedDownstreamChips = () => evaluate(`[...document.querySelectorAll('.ant-layout-content button[aria-pressed="true"]')].map((el) => (el.getAttribute('aria-label') || el.innerText || '').trim())`);
    await clickDownstreamChip('倒挂');
    const pressedInverted = await pressedDownstreamChips();
    if (!pressedInverted.some((label) => label.startsWith('倒挂'))) {
      throw new Error(`/pricing downstream 倒挂 filter did not become pressed: ${JSON.stringify(pressedInverted)}`);
    }
    if ((await downstreamRows()).count > downstreamInitialRows.count) {
      throw new Error('/pricing downstream 倒挂 filter showed more rows than the full mapping');
    }
    await clickDownstreamChip('无对账样本');
    const pressedUnverified = await pressedDownstreamChips();
    if (!pressedUnverified.some((label) => label.startsWith('无对账样本'))) {
      throw new Error(`/pricing downstream 无对账样本 filter did not become pressed: ${JSON.stringify(pressedUnverified)}`);
    }
    await clickDownstreamChip('全部映射');
    await poll('pricing downstream 全部映射 restores rows', async () => (await downstreamRows()).count === downstreamInitialRows.count);
    billingChecks.push('pricing-downstream-status-filter');

    // Row drawer: the unverified pair only explains the mapping / zero headroom and never
    // invents quotes or margin; Esc closes the antd Drawer.
    const rowClicked = await evaluate(`(() => {
      const content = document.querySelector('.ant-layout-content') || document.body;
      const tables = [...content.querySelectorAll('table')];
      const mapping = tables[tables.length - 1];
      const row = mapping?.querySelector('tbody tr.ant-table-row');
      if (!row) return false;
      row.click();
      return true;
    })()`);
    if (!rowClicked) throw new Error('/pricing downstream mapping row could not be clicked');
    await poll('pricing downstream row drawer', async () => evaluate(`Boolean(document.querySelector('.ant-drawer-open'))`));
    await sleep(350);
    const drawerText = await evaluate(`document.querySelector('.ant-drawer-open')?.innerText || ''`);
    if (!drawerText.includes('demo-key')) throw new Error('/pricing downstream drawer does not name the downstream key');
    if (!/安全垫|尚未核验|零安全垫|未核验/.test(drawerText)) {
      throw new Error('/pricing downstream drawer is missing the headroom / unverified explanation');
    }
    pricingEvidence.downstream.drawer = { mentionsDemoKey: true };
    await screenshot('zh-pricing-downstream-drawer.png');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    try {
      await poll('pricing downstream drawer closed by Esc', async () => !(await evaluate(`Boolean(document.querySelector('.ant-drawer-open'))`)), 5000);
    } catch (error) {
      // Fall back to the close button so the failure names the real problem (Esc) without
      // leaving a drawer open for the following tabs.
      await closeDrawer();
      throw new Error(`/pricing downstream drawer did not close on Esc: ${error.message}`);
    }
    await sleep(300);
    billingChecks.push('pricing-downstream-drawer');
  } else {
    pricingEvidence.downstream.mappingRows = 0;
    billingChecks.push('pricing-downstream-row-drawer-skipped-no-mappings');
  }

  // 模型区间与口径 tab: range table + 台账读法 (4th item: 下游倒挂看安全垫). When the window
  // has models, clicking one jumps back to the ledger filtered by that model.
  await clickTabAndWait('模型区间与口径', []);
  await poll('pricing models tab', async () =>
    (await evaluate('new URLSearchParams(location.search).get("priceTab")')) === 'models');
  await expectPricingTab('模型区间与口径', ['models']);
  expectWindowRequestsUnchanged(pricingCounts(), 'when switching to the models/readings tab');
  const readings = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    const tables = [...content.querySelectorAll('table')];
    const rangeTable = tables[tables.length - 1] || null;
    return {
      text: content.innerText,
      modelRows: rangeTable ? rangeTable.querySelectorAll('tbody tr.ant-table-row').length : 0,
    };
  })()`);
  for (const expected of ['模型价格区间', '台账读法', '下游倒挂看安全垫', '下游 Key']) {
    if (!readings.text.includes(expected)) throw new Error(`/pricing 模型区间与口径 tab is missing ${expected}`);
  }
  pricingEvidence.readings = { modelRows: readings.modelRows };
  await screenshot('zh-pricing-models.png');
  billingChecks.push('pricing-models-readings-tab');
  if (readings.modelRows > 0) {
    // Clicking a model in the range table returns to the ledger with priceModel set.
    const modelClicked = await evaluate(`(() => {
      const content = document.querySelector('.ant-layout-content') || document.body;
      const tables = [...content.querySelectorAll('table')];
      const rangeTable = tables[tables.length - 1];
      const row = rangeTable?.querySelector('tbody tr.ant-table-row');
      if (!row) return false;
      const target = row.querySelector('button, a') || row;
      target.click();
      return true;
    })()`);
    if (!modelClicked) throw new Error('/pricing model range row could not be clicked');
    await poll('pricing model drilldown returns to ledger', async () => evaluate(`(() => {
      const params = new URLSearchParams(location.search);
      return params.get('priceTab') === 'upstreams' && Boolean(params.get('priceModel'));
    })()`));
    await expectPricingTab('上游报价台账', ['upstreams']);
    expectWindowRequestsUnchanged(pricingCounts(), 'when drilling from a model into the ledger');
    billingChecks.push('pricing-models-model-drilldown');
  }

  // 逐行明细 tab: server-paged records, including the new 下游 Key column; the records query
  // is requested only once this tab becomes active.
  const recordsMark = apiResponses.length;
  await clickTabAndWait('逐行明细', []);
  await poll('pricing records request', async () =>
    apiResponses.slice(recordsMark).some((item) => item.path === '/api/v1/admin/pricing/records'));
  await poll('pricing records tab', async () =>
    (await evaluate('new URLSearchParams(location.search).get("priceTab")')) === 'records');
  await expectPricingTab('逐行明细', ['records']);
  expectWindowRequestsUnchanged(pricingCounts(), 'when switching to the records tab');
  const recordsView = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    return { text: content.innerText };
  })()`);
  for (const expected of ['下游 Key', '请求 ID']) {
    if (!recordsView.text.includes(expected)) throw new Error(`/pricing 逐行明细 tab is missing the ${expected} column`);
  }
  await screenshot('zh-pricing-records.png');
  billingChecks.push('pricing-records-tab');
  const pricingRecordRows = await evaluate(`(() => {
    const content = document.querySelector('.ant-layout-content') || document.body;
    return [...content.querySelectorAll('table tbody tr.ant-table-row')].length;
  })()`);
  if (pricingRecordRows > 0) {
    // The request ID / row keeps the existing deep link to the request log (q + request).
    const opened = await evaluate(`(() => {
      const content = document.querySelector('.ant-layout-content') || document.body;
      const rows = [...content.querySelectorAll('table tbody tr.ant-table-row')];
      const link = rows[0]?.querySelector('a[href^="/requests?"]');
      if (link) { link.click(); return 'link'; }
      if (rows[0]) { rows[0].click(); return 'row'; }
      return '';
    })()`);
    if (!opened) throw new Error('/pricing records rows could not be opened');
    await poll('pricing records request deep link', async () => evaluate(`(() => {
      if (location.pathname !== '/requests') return false;
      const params = new URLSearchParams(location.search);
      return Boolean(params.get('q')) && Boolean(params.get('request'));
    })()`));
    billingChecks.push('pricing-records-request-deeplink');
  }

  // Deep link: priceTab=downstream opens the downstream key cards directly (and still never
  // asks for the trend series on load).
  await openPage('zh-pricing-deeplink-downstream', '/pricing?priceTab=downstream', {
    waitApi: pricingWait,
    forbidApi: ['/api/v1/admin/pricing/series'],
  });
  await expectPricingTab('下游 Key 倒挂', ['downstream']);
  const downstreamDeepLink = await contentText();
  if (!downstreamDeepLink.includes('demo-key') || !downstreamDeepLink.includes('个下游 Key')) {
    throw new Error('/pricing?priceTab=downstream did not render the downstream key-card view');
  }
  billingChecks.push('pricing-tab-deeplink');

  // Deep link: priceTab=mappings opens the independent upstream → downstream mapping tab.
  await openPage('zh-pricing-deeplink-mappings', '/pricing?priceTab=mappings', {
    waitApi: pricingWait,
    forbidApi: ['/api/v1/admin/pricing/series'],
  });
  await expectPricingTab('上游 Key → 可用下游 Key', ['mappings']);
  if (!(await contentText()).includes('上游 Key · 站点 / 账号')) {
    throw new Error('/pricing?priceTab=mappings did not render the independent mappings view');
  }
  billingChecks.push('pricing-tab-deeplink-mappings');

  if (!pricingOnly) {
  // /cache: the "compare with cost" link keeps the window (FR-BILL-034).
  await openPage('zh-cache-interactions', '/cache', {
    waitApi: [
      '/api/v1/admin/cache',
      '/api/v1/admin/key-sources',
      '/api/v1/admin/downstream-keys',
    ],
  });
  const compareHref = await evaluate(
    `document.querySelector('.ant-layout-content a[href^="/cost?"]')?.getAttribute('href') || ''`,
  );
  if (!compareHref.includes('costStart=') || !compareHref.includes('costEnd=')) {
    throw new Error(`/cache compare-with-cost link does not carry the window: ${compareHref}`);
  }
  billingChecks.push('cache-compare-link');
  await clickTabAndWait('下游视角', []);
  if (!await evaluate(`document.querySelector('.cache-explore .ce-current')?.innerText.trim() === '分发 Key'`)) {
    throw new Error('/cache downstream view must start at the distribution key');
  }
  await clickTabAndWait('自由组合', []);
  if (!await evaluate(`document.querySelectorAll('.cache-explore .ce-choice').length === 2 && document.querySelectorAll('.mh-cache-page > .mh-cache-charts > article').length === 4`)) {
    throw new Error('/cache missing default model × site grouping or trend panels');
  }
  billingChecks.push('cache-dimensions');
  await openPage('zh-cache-ledger', '/cache?cacheView=dims', { waitApi: ['/api/v1/admin/cache'] });
  await clickTabAndWait('分发 Key', []);
  await poll('cache key dimension', async () => (await evaluate('location.search')).includes('cacheDim=keys'));
  billingChecks.push('cache-dim-tab');
  await clickTabAndWait('每日趋势', []);
  await poll('cache trend view', async () => (await evaluate('location.search')).includes('cacheView=trend'));
  await clickTabAndWait('方向与费用', []);
  await poll('cache composition view', async () => (await evaluate('location.search')).includes('cacheView=compose'));
  billingChecks.push('cache-analysis-views');

  // Tailwind preflight must not erase antd component styling (DEC-003 risk).
  await navigate('/upstream/sites');
  const antdPrimary = await evaluate(`(() => {
    const button = document.querySelector('button.ant-btn-primary');
    if (!button) return null;
    const style = getComputedStyle(button);
    return { background: style.backgroundColor, color: style.color };
  })()`);
  if (!antdPrimary || antdPrimary.background === 'rgba(0, 0, 0, 0)' || antdPrimary.background === 'transparent') {
    throw new Error(`antd primary button lost its theme background: ${JSON.stringify(antdPrimary)}`);
  }

  // Old addresses keep the whole query string (FR-UI-008).
  const legacyRedirects = [
    ['/sites?filter=x', '/upstream/sites', '?filter=x'],
    ['/logs?page=2', '/requests', '?page=2'],
    ['/consumption?start=2026-01-01', '/cost', '?start=2026-01-01'],
    ['/probe-flow?tab=obs-events&trace=x', '/runtime/probe', '?tab=obs-events&trace=x'],
    ['/runtime?view=matrix', '/runtime/probe', '?view=matrix'],
    ['/traffic?tab=cost&x=1', '/cost', '?tab=cost&x=1'],
    ['/traffic?tab=logs', '/requests', '?tab=logs'],
  ];
  for (const [from, expectedPath, expectedSearch] of legacyRedirects) {
    await navigate(from);
    await poll(`legacy redirect ${from}`, async () => {
      const location = await evaluate('location.pathname + location.search');
      return location === `${expectedPath}${expectedSearch}`;
    });
  }

  await navigate('/nope');
  await poll('not-found page', async () => (await pageText()).includes('页面不存在'));
  await navigate('/', { expectedPath: '/' });

  await navigate('/', { expectedPath: '/' });
  const lightBrand = await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--mh-brand').trim()");
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.getAttribute('aria-label') === '深色');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  await poll('dark theme toggle', async () => (await evaluate('document.documentElement.dataset.theme')) === 'dark');
  darkTheme = await evaluate('document.documentElement.dataset.theme');
  if (darkTheme !== 'dark') throw new Error(`dark theme not applied: ${darkTheme}`);
  const darkBrand = await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--mh-brand').trim()");
  if (!lightBrand || !darkBrand || lightBrand === darkBrand) {
    throw new Error(`theme tokens did not change on dark mode: ${lightBrand} -> ${darkBrand}`);
  }
  // Give antd's CSS-in-JS a frame to re-inject component styles before the capture;
  // the document tokens switch synchronously, the component styles may trail by a tick.
  await sleep(400);
  await screenshot('zh-overview-dark.png');
  await evaluate("localStorage.setItem('mh.theme.mode', 'light')");
  } // end of non-pricing walkthrough sections (/cache, antd/theme/legacy-redirect checks)

  // English must have no CJK UI residue and no externally loaded scripts.
  await navigate('/?lang=en-US', { expectedPath: '/' });
  await sleep(400);
  await evaluate("localStorage.setItem('mh.language', 'en-US')");
  const enPages = [
    ['/', 'overview', true, [], { waitApi: ['/api/v1/admin/consumption'] }],
    ['/upstream/sites', 'sites', true, ['Demo Site', 'Total sites'], {}],
    [
      '/upstream/accounts',
      'accounts',
      true,
      ['Workbench', 'Account ledger', 'Upstream keys', 'Key list'],
      {
        ready: async () => evaluate(`(() => {
          const page = document.querySelector('.mh-ac-page');
          return Boolean(
            page?.querySelector('.mh-sk-layout .mh-sk-account')
              && page.querySelector('.mh-sk-stage h2')?.innerText.trim()
              && page.querySelector('.mh-sk-table-wrap tbody tr.ant-table-row'),
          );
        })()`),
      },
    ],
    ['/routing', 'routing', true, ['deepseek-v4-pro'], {}],
    ['/keys', 'keys', true, ['demo-key'], {}],
    ['/requests', 'requests', true, ['deepseek-v4-pro'], {}],
    [
      '/runtime/probe',
      'model-probe',
      true,
      ['Model probing · Causal ledger', 'All targets'],
      {
        waitApi: ['/api/v1/admin/probe-flow/ledger', '/api/v1/admin/key-sources'],
        forbidApi: [
          '/api/v1/admin/probe-flow/overview',
          '/api/v1/admin/probe-flow/matrix',
          '/api/v1/admin/probe-flow/timeline',
        ],
      },
    ],
    [
      '/runtime/log-probe',
      'runtime-log-probe',
      true,
      ['Collection scopes', 'Pending writebacks'],
      {
        waitApi: ['/api/v1/admin/billing/overview'],
        forbidApi: [
          '/api/v1/admin/probe-flow/overview',
          '/api/v1/admin/probe-flow/matrix',
          '/api/v1/admin/probe-flow/timeline',
        ],
      },
    ],
    ['/settings', 'settings', true, [], {}],
    [
      '/settings?tab=probe',
      'settings-probe',
      true,
      ['First-probe queue', 'Active probing'],
      { waitApi: ['/api/v1/admin/settings/probe'] },
    ],
    [
      '/cost',
      'cost',
      true,
      ['Confirmed spend', 'Business spend', 'Reconciliation'],
      {
        waitApi: [
          '/api/v1/admin/consumption',
          '/api/v1/admin/key-sources',
          '/api/v1/admin/downstream-keys',
        ],
      },
    ],
    [
      '/pricing',
      'pricing',
      true,
// FR-UI-033 option B: English tabs and the ledger summary; the trend series must not be
      // requested on load. Deep links further down walk the other tabs for CJK residue.
      [
        'Upstream price ledger',
        'Downstream key inversion',
        'Upstream key → eligible downstream key',
        'Model ranges & basis',
        'Line-by-line records',
        'Downstream inverted',
        'Downstream unverified',
      ],
      {
        waitApi: [
          '/api/v1/admin/pricing',
          '/api/v1/admin/pricing/standard-check',
          '/api/v1/admin/pricing/downstream-check',
          '/api/v1/admin/key-sources',
        ],
        forbidApi: ['/api/v1/admin/pricing/series'],
      },
    ],
    [
      '/pricing?priceTab=downstream',
      'pricing-downstream',
      true,
      ['Downstream key inversion', 'demo-key', 'Available mappings', 'Rate cap / default billing rate', 'downstream keys'],
      {
        waitApi: [
          '/api/v1/admin/pricing',
          '/api/v1/admin/pricing/standard-check',
          '/api/v1/admin/pricing/downstream-check',
        ],
        forbidApi: ['/api/v1/admin/pricing/series'],
      },
    ],
    [
      '/pricing?priceTab=mappings',
      'pricing-downstream-mappings',
      true,
      ['Upstream key → eligible downstream key', 'Upstream key · site / account', 'Eligible downstream key · billing', 'Highest upstream equivalent · discounted ÷ standard'],
      {
        waitApi: [
          '/api/v1/admin/pricing',
          '/api/v1/admin/pricing/standard-check',
          '/api/v1/admin/pricing/downstream-check',
        ],
        forbidApi: ['/api/v1/admin/pricing/series'],
      },
    ],
    [
      '/pricing?priceTab=models',
      'pricing-models',
      true,
      ['Model ranges & basis', 'Model price ranges', 'How to read the ledger', 'Downstream inversion is about headroom'],
      {
        waitApi: [
          '/api/v1/admin/pricing',
          '/api/v1/admin/pricing/standard-check',
          '/api/v1/admin/pricing/downstream-check',
        ],
        forbidApi: ['/api/v1/admin/pricing/series'],
      },
    ],
    [
      '/pricing?priceTab=records',
      'pricing-records',
      true,
      ['Line-by-line records', 'Downstream key', 'Request ID'],
      {
        waitApi: [
          '/api/v1/admin/pricing',
          '/api/v1/admin/pricing/standard-check',
          '/api/v1/admin/pricing/downstream-check',
          '/api/v1/admin/pricing/records',
        ],
        forbidApi: ['/api/v1/admin/pricing/series'],
      },
    ],
    [
      '/cache',
      'cache',
      true,
      ['Cache hit rate', 'Trends', 'Source analysis'],
      {
        waitApi: [
          '/api/v1/admin/cache',
          '/api/v1/admin/key-sources',
          '/api/v1/admin/downstream-keys',
        ],
      },
    ],
  ];
  const enWalk = pricingOnly ? enPages.filter(([path]) => path.startsWith('/pricing')) : enPages;
  for (const [path, name, shot, mustContain, options] of enWalk) {
    const { body } = await openPage(`en-${name}`, path, {
      lang: 'en-US',
      screenshot: shot ? `en-${name}.png` : undefined,
      mustContain,
      ...options,
    });
    const cjk = body.match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g);
    if (cjk) {
      throw new Error(`English page ${path} contains CJK text: ${cjk.slice(0, 5).join(', ')}`);
    }
  }
  if (!pricingOnly) {
  const enProfitSettings = await openPage('en-settings-profit', '/settings?tab=profit', {
    lang: 'en-US',
    mustContain: [
      'Revenue source and scope', 'Host', 'Port', 'Database', 'Username', 'Password', 'SSL mode',
      'Connection timeout (seconds)',
    ],
    waitApi: ['/api/v1/admin/profit/settings'],
    screenshot: 'en-settings-profit.png',
  });
  if (enProfitSettings.body.includes('PostgreSQL connection string')) {
    throw new Error('profit settings still ask for a complete PostgreSQL connection string');
  }
  }
  const htmlLang = await evaluate('document.documentElement.lang');
  if (htmlLang !== 'en-US') throw new Error(`html lang is ${htmlLang}, expected en-US`);

  if (externalRequests.length > 0) {
    throw new Error(`browser issued external requests: ${[...new Set(externalRequests)].join(', ')}`);
  }
  if (apiFailures.length > 0) {
    throw new Error(`API requests failed: ${[...new Set(apiFailures)].join(', ')}`);
  }
  if (consoleErrors.length > 0) {
    throw new Error(`browser console errors: ${consoleErrors.slice(0, 5).join(' | ')}`);
  }

  const report = {
    base,
    scope: pricingOnly ? 'pricing' : 'full',
    loginHeading,
    shellRail,
    pages: pageReports,
    billingChecks,
    pricingEvidence,
    requestsTimeChecks,
    upstreamChecks,
    ...(runtimeChecks.length ? { runtimeChecks } : {}),
    darkTheme,
    htmlLang,
    externalRequests: [...new Set(externalRequests)],
    apiFailures: [...new Set(apiFailures)],
    consoleErrors,
    screenshots: screenshotCount,
  };
  writeFileSync(join(shotDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log('browser-smoke: OK');
} catch (error) {
  console.error('browser-smoke: FAILED');
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(detail);
  console.error(`apiFailures=${JSON.stringify([...new Set(apiFailures)])}`);
  console.error(`externalRequests=${JSON.stringify([...new Set(externalRequests)])}`);
  console.error(`consoleErrors=${JSON.stringify(consoleErrors.slice(0, 8))}`);
  // The PowerShell runner surfaces only the first stderr line on some hosts, so
  // persist the full failure next to the screenshots for reproducible diagnosis.
  writeFileSync(join(shotDir, 'failure.txt'), [
    detail,
    `apiFailures=${JSON.stringify([...new Set(apiFailures)])}`,
    `externalRequests=${JSON.stringify([...new Set(externalRequests)])}`,
    `consoleErrors=${JSON.stringify(consoleErrors.slice(0, 8))}`,
  ].join('\n'));
  process.exitCode = 1;
} finally {
  try {
    socket?.close();
  } catch {
    // Ignore socket close errors.
  }
  try {
    browser.kill();
  } catch {
    // Ignore process close errors.
  }
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // The browser may still hold a file for a moment; the temp profile can remain.
  }
}

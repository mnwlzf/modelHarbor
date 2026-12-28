import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'web', 'dist');
const outDir = path.join(rootDir, 'docs', 'evidence', 'pricing-downstream-tone');
fs.mkdirSync(outDir, { recursive: true });

const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
const browserCandidates = [
  process.env.BROWSER_EXE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].filter(Boolean);
const browserExe = browserCandidates.find((candidate) => fs.existsSync(candidate));
if (!browserExe) throw new Error('No Edge/Chrome executable found');
if (!fs.existsSync(path.join(distDir, 'index.html'))) throw new Error('web/dist/index.html missing; run npm run build first');

const now = new Date();
const windowObj = { start: '2026-12-21', end: '2026-12-27', days: 7, timeZone: 'Asia/Shanghai' };
const cls = (overrides = {}) => ({
  rows: 10, tokens: 1000, weighted: '8', min: '8', max: '8', baseline: '8', current: '8',
  currentEffective: '0.48', levels: 1, direction: 'flat', ...overrides,
});
const lanes = [
  { tone: 'danger', model: 'gpt-6.3-astra', tokenId: 101, keyId: 11, keyName: 'ds-red-0.14', site: 'star', account: 'acct-red' },
  { tone: 'warn', model: 'gpt-6.2-sol', tokenId: 102, keyId: 12, keyName: 'ds-warn-0.14', site: 'sail', account: 'acct-warn' },
  { tone: 'ok', model: 'deepseek-v4.1-flash', tokenId: 103, keyId: 13, keyName: 'ds-ok-0.14', site: 'luna', account: 'acct-ok' },
];
const upstreams = lanes.map((lane) => ({
  model: lane.model, siteId: lane.tokenId, siteName: lane.site,
  accountId: lane.tokenId, accountName: lane.account,
  tokenId: lane.tokenId, tokenName: `token-${lane.tokenId}`,
  rows: 10, priced: 10, unpriced: 0, actualCostUsd: '1.25', listedCostUsd: '20',
  rate: { min: '0.06', max: '0.06', current: '0.06', changed: false },
  input: cls(), output: cls(), cacheRead: cls(), cacheCreation: cls(),
  peerInput: null, peerOutput: null, configured: null, flags: [],
}));
const makePair = (lane) => {
  const inverted = lane.tone === 'danger';
  const unverified = lane.tone === 'warn';
  const classes = [{
    model: lane.model, class: 'input',
    standardPrice: '8', upstreamCurrent: '8', upstreamWeighted: '8',
    discountedCurrent: inverted ? '1.6' : '0.48', discountedWeighted: inverted ? '1.6' : '0.48',
    equivalentMultiplier: unverified ? null : (inverted ? '0.2' : '0.06'),
    weightedEquivalentMultiplier: unverified ? null : (inverted ? '0.2' : '0.06'),
    downstreamBillingRate: '0.14',
    downstreamRevenuePerMillion: unverified ? null : (inverted ? '1.12' : '1.12'),
    downstreamWeightedRevenuePerMillion: unverified ? null : (inverted ? '1.12' : '1.12'),
    marginPerMillion: unverified ? null : (inverted ? '-0.48' : '0.64'),
    weightedMarginPerMillion: unverified ? null : (inverted ? '-0.48' : '0.64'),
    marginMultiplier: unverified ? null : (inverted ? '-0.4286' : '0.5714'),
    weightedMarginMultiplier: unverified ? null : (inverted ? '-0.4286' : '0.5714'),
    status: inverted ? 'inverted' : (unverified ? 'unavailable' : 'below'),
    weightedStatus: inverted ? 'inverted' : (unverified ? 'unavailable' : 'below'),
  }];
  return {
    id: `${lane.tokenId}|${lane.keyId}`,
    upstreamTokenId: lane.tokenId, downstreamKeyId: lane.keyId,
    upstream: { tokenId: lane.tokenId, tokenName: `token-${lane.tokenId}`, siteId: lane.tokenId, siteName: lane.site, accountId: lane.tokenId, accountName: lane.account, rate: '0.06', rateSource: 'snapshot' },
    downstream: { keyId: lane.keyId, name: lane.keyName, prefix: 'sk-evidence', maxRate: '0.14', billingRate: '0.14' },
    eligibleModels: [lane.model], pricedModels: unverified ? [] : [lane.model], unpricedModels: unverified ? [lane.model] : [],
    evidence: unverified ? 'none' : 'priced',
    status: inverted ? 'inverted' : (unverified ? 'unverified' : 'clear'),
    currentStatus: inverted ? 'inverted' : (unverified ? 'unverified' : 'clear'),
    inverted, weightedInverted: inverted, currentInverted: inverted,
    currentInvertedClasses: inverted ? 1 : 0, currentWeightedInvertedClasses: inverted ? 1 : 0,
    comparableClasses: unverified ? 0 : 1, weightedComparableClasses: unverified ? 0 : 1,
    invertedClasses: inverted ? 1 : 0, weightedInvertedClasses: inverted ? 1 : 0, unavailableClasses: unverified ? 1 : 0,
    maxEquivalent: unverified ? null : (inverted ? '0.2' : '0.06'), maxEquivalentModel: lane.model, maxEquivalentClass: 'input',
    maxWeightedEquivalent: unverified ? null : (inverted ? '0.2' : '0.06'), maxWeightedEquivalentModel: lane.model, maxWeightedEquivalentClass: 'input',
    worstEquivalent: unverified ? null : (inverted ? '0.2' : '0.06'),
    minHeadroom: unverified ? null : (inverted ? '-0.06' : '0.08'), nominalHeadroom: unverified ? '0.08' : '0.08',
    zeroHeadroom: false, trafficRows: unverified ? 0 : 10,
    actualCostUsd: unverified ? null : '1.25', downstreamRevenueUsd: unverified ? null : '2.5',
    modeledMarginUsd: unverified ? null : (inverted ? '-0.25' : '1.25'), modeledMarginPct: unverified ? null : (inverted ? '-20' : '50'),
    classes,
  };
};
const pairs = lanes.map(makePair);
const downstreamKeys = lanes.map((lane) => ({
  id: lane.keyId, name: lane.keyName, prefix: 'sk-evidence', enabled: true,
  maxRate: '0.14', minRate: null, billingRate: '0.14', billingSource: 'configured', billingLabel: '×0.14',
  scope: 'all', scopeLabel: '全部', sourcesSummary: { sites: 1, accounts: 1, tokens: 1 },
  visibleModelCount: 1, visibleModels: [lane.model], eligibleTokenIds: [lane.tokenId], eligibleTokenModels: { [String(lane.tokenId)]: [lane.model] },
  pairs: 1, verifiedPairs: lane.tone === 'warn' ? 0 : 1, unverifiedPairs: lane.tone === 'warn' ? 1 : 0,
  invertedPairs: lane.tone === 'danger' ? 1 : 0, weightedInvertedPairs: lane.tone === 'danger' ? 1 : 0,
  currentInvertedPairs: lane.tone === 'danger' ? 1 : 0, currentReleasedPairs: 0,
  currentInvertedClasses: lane.tone === 'danger' ? 1 : 0, currentWeightedInvertedClasses: lane.tone === 'danger' ? 1 : 0,
  zeroHeadroomPairs: 0, comparableClasses: lane.tone === 'warn' ? 0 : 1,
  invertedClasses: lane.tone === 'danger' ? 1 : 0, weightedInvertedClasses: lane.tone === 'danger' ? 1 : 0,
  actualCostUsd: '1.25', downstreamRevenueUsd: '2.5', modeledMarginUsd: '1.25', modeledMarginPct: '50',
}));

const mocks = {
  '/api/v1/admin/status': { name: 'modelharbor', version: 'visual-evidence', database: 'ok', capabilities: { gateway: true, workers: true }, timeZone: 'Asia/Shanghai' },
  '/api/v1/admin/pricing': {
    window: windowObj, generatedAt: now.toISOString(), upstreams, changes: [], models: [],
    totals: { rows: 30, matched: 30, priced: 30, unpriced: 0, pending: 0, unknown: 0, notApplicable: 0, models: 3, upstreams: 3, raises: 0, lowers: 0, multiLevel: 0, abovePeers: 0, aboveConfigured: 0, rateChanges: 0 },
  },
  '/api/v1/admin/pricing/standard-check': {
    generatedAt: now.toISOString(), window: windowObj,
    basis: { provider: 'models.dev', standardScope: 'first-party', currency: 'USD', unit: '1M tokens', discounted: 'current*rate', equivalentMultiplier: 'discounted/standard', weighted: 'weighted*rate', weightedDerived: 'weighted/standard', inversion: '> billingRate' },
    source: { url: 'https://models.dev/api.json', lastSuccessAt: now.toISOString(), lastHttpStatus: 200, synced: true },
    summary: { rows: 3, matchedRows: 3, comparableRows: 2, invertedRows: 1, weightedInvertedRows: 1, unmatchedRows: 0, ambiguousRows: 0, comparableClasses: 2, invertedClasses: 1, weightedInvertedClasses: 1, unavailableClasses: 1 },
    rows: [],
  },
  '/api/v1/admin/pricing/downstream-check': {
    generatedAt: now.toISOString(), window: windowObj,
    billing: { mode: 'max_rate', rateSource: 'configured', title: '下游计费倍率', formula: 'upstream / billingRate', inversion: 'equivalent > billingRate', note: '' },
    summary: {
      upstreamKeysTotal: 3, downstreamKeysTotal: 3, eligibleUpstreamKeys: 3, pairs: 3,
      verifiedPairs: 2, unverifiedPairs: 1, invertedPairs: 1, weightedInvertedPairs: 1,
      invertedClasses: 1, weightedInvertedClasses: 1, currentInvertedPairs: 1, currentReleasedPairs: 0,
      currentInvertedClasses: 1, currentWeightedInvertedClasses: 1, comparableClasses: 2, unavailableClasses: 1,
      zeroHeadroomPairs: 0, zeroHeadroomVerifiedPairs: 0, auditRows: 0, mappedAuditRows: 0, unattributedAuditRows: 0,
      trafficRows: 20, actualCostUsd: '2.5', downstreamRevenueUsd: '5', modeledMarginUsd: '2.5', modeledMarginPct: '50', excludedUpstreamKeys: 0,
    },
    keys: downstreamKeys, pairs, excluded: [],
  },
  '/api/v1/admin/pricing/standards': {
    state: { sourceUrl: 'https://models.dev/api.json', lastAttemptAt: now.toISOString(), lastSuccessAt: now.toISOString(), lastHttpStatus: 200, canonicalCount: 100, standardCount: 100, aliasCount: 100, offerCount: 100 },
    items: [],
  },
  '/api/v1/admin/key-sources': {
    sites: lanes.map((lane) => ({
      id: lane.tokenId, name: lane.site, platform: 'sub2api', enabled: true,
      accounts: [{ id: lane.tokenId, name: lane.account, enabled: true, tokens: [{ id: lane.tokenId, name: `token-${lane.tokenId}`, enabled: true, hasKey: true, modelCount: 1, windowRate: 0.06, windowRateSource: 'snapshot' }] }],
    })),
  },
};

const unhandledApi = [];
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) {
    const body = mocks[url.pathname];
    if (body) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    } else {
      if (req.method === 'GET') unhandledApi.push(url.pathname);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end('{}');
    }
    return;
  }
  let filePath = path.resolve(distDir, `.${decodeURIComponent(url.pathname)}`);
  if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html');
  }
  res.writeHead(200, { 'content-type': mime[path.extname(filePath)] ?? 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const profileDir = path.join(rootDir, '.tmp', `pricing-visual-profile-${process.pid}`);
fs.mkdirSync(profileDir, { recursive: true });
const debugPort = 9222 + Math.floor(Math.random() * 500);
const browserProc = spawn(browserExe, [
  '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profileDir}`,
  '--window-size=1600,1200', '--no-first-run', '--no-default-browser-check', '--no-sandbox',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let pageWsUrl = null;
for (let i = 0; i < 100; i++) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const page = targets.find((item) => item.type === 'page');
    if (page?.webSocketDebuggerUrl) { pageWsUrl = page.webSocketDebuggerUrl; break; }
  } catch {}
  await sleep(100);
}
if (!pageWsUrl) throw new Error('CDP target not available');

const ws = new WebSocket(pageWsUrl);
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
let seq = 0;
const pending = new Map();
const consoleErrors = [];
const pageErrors = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.id) {
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    if (msg.error) item.reject(new Error(JSON.stringify(msg.error)));
    else item.resolve(msg.result);
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
  } else if (msg.method === 'Runtime.exceptionThrown') {
    pageErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const waitFor = async (expression, timeout = 20000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await evaluate(`Boolean(${expression})`)) return;
    } catch {}
    await sleep(120);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
};
const screenshot = async (fileName, clip) => {
  const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
  fs.writeFileSync(path.join(outDir, fileName), Buffer.from(result.data, 'base64'));
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1200, deviceScaleFactor: 1, mobile: false });
const browserVersion = (await send('Browser.getVersion')).product;
const targetUrl = `${baseUrl}/pricing?priceTab=upstreams`;
const expected = {
  light: { danger: 'rgb(179, 38, 30)', warn: 'rgb(178, 106, 0)', ok: 'rgb(46, 125, 50)' },
  dark: { danger: 'rgb(224, 115, 107)', warn: 'rgb(215, 154, 58)', ok: 'rgb(99, 179, 104)' },
};
const result = {
  commitSha,
  date: '2026-12-27',
  entry: '/pricing?priceTab=upstreams',
  targetUrl,
  browser: { executable: browserExe, product: browserVersion, userAgent: null },
  themes: {},
  consoleErrors,
  pageErrors,
  unhandledApi,
  assertions: [],
};
result.browser.userAgent = await (async () => { await send('Page.navigate', { url: baseUrl }); await sleep(500); return evaluate('navigator.userAgent'); })();

const measureExpr = `(tone) => {
  const summary = document.querySelector('.mh-px-downsummary.is-' + tone);
  const strip = document.querySelector('.mh-px-downstrip.is-' + tone);
  const bdsKey = strip?.querySelector('.mh-px-bds-key');
  if (!summary || !strip || !bdsKey) return null;
  const cs = getComputedStyle(summary);
  const st = getComputedStyle(strip);
  return {
    text: summary.innerText.replace(/\\s+/g, ' ').trim(),
    class: summary.className,
    color: cs.color,
    borderTopColor: cs.borderTopColor,
    backgroundColor: cs.backgroundColor,
    height: cs.height,
    strip: {
      text: bdsKey.textContent?.trim(),
      class: strip.className,
      color: getComputedStyle(bdsKey).color,
      borderTopColor: st.borderTopColor,
      backgroundColor: st.backgroundColor,
    },
  };
}`;

try {
  for (const theme of ['light', 'dark']) {
    await send('Page.navigate', { url: `${baseUrl}/` });
    await waitFor(`document.readyState === 'complete'`);
    await evaluate(`sessionStorage.setItem('mh.admin.token', 'synthetic-visual-evidence-token'); localStorage.setItem('mh.theme.mode', '${theme}'); localStorage.setItem('mh.language', 'zh-CN'); true;`);
    await send('Page.navigate', { url: targetUrl });
    await waitFor(`document.documentElement?.dataset.theme === '${theme}' && document.querySelectorAll('.mh-px-downsummary').length === 3 && document.querySelector('.mh-px-downsummary.is-danger') && document.querySelector('.mh-px-downsummary.is-warn') && document.querySelector('.mh-px-downsummary.is-ok')`);
    await sleep(800);
    await evaluate(`document.activeElement?.blur(); document.querySelector('.mh-px-downsummary.is-danger')?.scrollIntoView({ block: 'center' }); true;`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await sleep(300);
    await screenshot(`${theme}-ledger.png`);
    const visibility = await evaluate(`(() => {
      const panel = document.querySelector('.mh-px-panel');
      return Array.from(document.querySelectorAll('.mh-px-downsummary')).map((el) => {
        const r = el.getBoundingClientRect();
        return { text: el.innerText.trim(), top: r.top, bottom: r.bottom, panelClientHeight: panel?.clientHeight, inViewport: r.top >= 0 && r.bottom <= innerHeight };
      });
    })()`);

    const states = {};
    for (const tone of ['danger', 'warn', 'ok']) {
      await evaluate(`(() => {
        const summary = document.querySelector('.mh-px-downsummary.is-${tone}');
        const row = summary?.closest('tr');
        const btn = row?.querySelector('.mh-px-expand-btn');
        if (!btn) throw new Error('expand button missing for ${tone}');
        if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
        return true;
      })()`);
      await waitFor(`document.querySelector('.mh-px-downstrip.is-${tone} .mh-px-bds-key')`);
      await evaluate(`document.activeElement?.blur(); true;`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
      await sleep(350);
      const measured = await evaluate(`(${measureExpr})('${tone}')`);
      states[tone] = measured;
      const rects = await evaluate(`(() => {
        const summary = document.querySelector('.mh-px-downsummary.is-${tone}')?.getBoundingClientRect();
        const strip = document.querySelector('.mh-px-downstrip.is-${tone}')?.getBoundingClientRect();
        if (!summary || !strip) return null;
        const x = Math.max(0, Math.min(summary.left, strip.left) - 8);
        const y = Math.max(0, Math.min(summary.top, strip.top) - 8);
        const right = Math.max(summary.right, strip.right) + 8;
        const bottom = Math.max(summary.bottom, strip.bottom) + 8;
        return { x, y, width: right - x, height: bottom - y };
      })()`);
      if (rects) await screenshot(`${theme}-strip-${tone}.png`, rects);
      const expColor = expected[theme][tone];
      const textOk = tone === 'danger'
        ? measured.text.includes('倒挂') && !measured.text.includes('未核验') && !measured.text.includes('未倒挂')
        : tone === 'warn'
          ? measured.text.includes('未核验')
          : measured.text.includes('未倒挂') && !measured.text.includes('未核验');
      const checks = [
        [measured.color === expColor, `${theme}/${tone} summary color ${measured.color} == ${expColor}`],
        [measured.strip.color === expColor, `${theme}/${tone} bds-key color ${measured.strip.color} == ${expColor}`],
        [textOk, `${theme}/${tone} tone text matches expectation: ${measured.text}`],
        [measured.height === '19px', `${theme}/${tone} height ${measured.height} == 19px`],
      ];
      for (const [ok, label] of checks) result.assertions.push({ ok, label });
    }
    const colors = ['danger', 'warn', 'ok'].map((tone) => states[tone].color);
    result.assertions.push({ ok: new Set(colors).size === 3, label: `${theme} three summary colors pairwise distinct` });
    result.themes[theme] = { summaryVisibility: visibility, states };
  }

  await send('Page.navigate', { url: `${baseUrl}/` });
  await waitFor(`document.readyState === 'complete'`);
  await evaluate(`sessionStorage.setItem('mh.admin.token', 'synthetic-visual-evidence-token'); localStorage.setItem('mh.theme.mode', 'light'); localStorage.setItem('mh.language', 'zh-CN'); true;`);
  await send('Page.navigate', { url: targetUrl });
  await waitFor(`document.documentElement?.dataset.theme === 'light' && document.querySelector('.mh-px-downsummary.is-danger') && document.querySelectorAll('.mh-px-downsummary').length === 3`);
  await sleep(600);
  await evaluate(`document.querySelector('.mh-px-downsummary.is-danger').click(); true`);
  await sleep(1000);
  const drawerInfo = await evaluate(`(() => {
    const drawer = document.querySelector('.ant-drawer');
    if (!drawer) return null;
    const drawerBg = getComputedStyle(drawer.querySelector('.ant-drawer-content') ?? drawer).backgroundColor;
    const tags = Array.from(drawer.querySelectorAll('.ant-tag')).map((el) => {
      const cs = getComputedStyle(el);
      return { text: el.textContent?.trim(), color: cs.color, borderTopColor: cs.borderTopColor, backgroundColor: cs.backgroundColor, class: el.className };
    });
    return { theme: document.documentElement.dataset.theme, drawerBackgroundColor: drawerBg, tags, hasInverted: tags.some((t) => t.text === '倒挂'), hasWeighted: tags.some((t) => t.text === '加权倒挂') };
  })()`);
  result.drawer = drawerInfo;
  result.assertions.push({ ok: drawerInfo?.theme === 'light', label: `drawer theme == light (actual ${drawerInfo?.theme})` });
  if (drawerInfo) await screenshot('light-drawer.png');

  for (const tone of ['danger', 'warn', 'ok']) {
    const lightColor = result.themes.light.states[tone].color;
    const darkColor = result.themes.dark.states[tone].color;
    result.assertions.push({ ok: lightColor !== darkColor, label: `${tone} light color ${lightColor} != dark color ${darkColor}` });
  }
  result.consoleErrorCount = consoleErrors.length;
  result.pageErrorCount = pageErrors.length;
  result.assertions.push({ ok: consoleErrors.length === 0, label: `consoleErrors == 0 (actual ${consoleErrors.length})` });
  result.assertions.push({ ok: pageErrors.length === 0, label: `pageErrors == 0 (actual ${pageErrors.length})` });
  result.failedAssertions = result.assertions.filter((item) => !item.ok);
} finally {
  if (!result.failedAssertions) result.failedAssertions = result.assertions.filter((item) => !item.ok);
  fs.writeFileSync(path.join(outDir, 'computed-styles.json'), `${JSON.stringify(result, null, 2)}\n`);
  try { ws.close(); } catch {}
  browserProc.kill('SIGKILL');
  server.close();
  setTimeout(() => { try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {} }, 1000).unref();
}

const failed = result.assertions.filter((item) => !item.ok);
console.log(JSON.stringify({ browser: result.browser, summary: Object.fromEntries(Object.entries(result.themes).map(([theme, data]) => [theme, Object.fromEntries(Object.entries(data.states).map(([tone, s]) => [tone, { text: s.text, class: s.class, color: s.color, borderTopColor: s.borderTopColor, backgroundColor: s.backgroundColor, height: s.height, bdsKeyColor: s.strip.color }]))])), consoleErrorCount: result.consoleErrorCount, pageErrorCount: result.pageErrorCount, failedAssertions: failed }, null, 2));
if (failed.length > 0) process.exitCode = 1;

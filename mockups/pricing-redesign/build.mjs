// Build the three restrained v2 prototypes from shared shell + per-option source + real snapshot.
// Usage: node mockups/pricing-redesign/build.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const snapshotPath = join(here, 'assets/snapshot.json');
const snapshotRaw = readFileSync(snapshotPath, 'utf8');
const snapshotMeta = JSON.parse(snapshotRaw).meta;
const snapshot = snapshotRaw.replace(/</g, '\\u003c');
const snapshotTime = String(snapshotMeta.snapshotAt || '').slice(11, 19);
const read = (name) => readFileSync(join(here, 'src', name), 'utf8');

const icons = {
  overview: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  site: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/>',
  pool: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h4a3 3 0 0 0 3-3V8"/>',
  key: '<circle cx="8" cy="15" r="3.2"/><path d="m10.6 12.4 8.1-8.1 2 2-2 2 2 2-3 3-2-2-2.2 2.2"/>',
  logs: '<rect x="5" y="4" width="14" height="16" rx="1.5"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4"/>',
  cost: '<circle cx="12" cy="12" r="9"/><path d="M15 8.4c-.6-.9-1.7-1.4-3-1.4-1.8 0-3 1-3 2.3 0 3.3 6 1.6 6 5 0 1.3-1.3 2.3-3.2 2.3-1.4 0-2.6-.6-3.2-1.6M12 5v14"/>',
  profit: '<path d="M4 19 10 13l4 4 6-9M15 8h5v5"/>',
  price: '<path d="M20 13 13 20l-9-9V4h7z"/><circle cx="8.2" cy="8.2" r="1"/>',
  cache: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  probe: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1z"/>',
};
const ico = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const link = (label, icon, extra = '', other = label) => `<a class="nav-link ${extra}" href="#" data-other="${other}">${ico(icon)}${label}</a>`;
const activeLink = `<a class="nav-link active" href="#top" aria-current="page">${ico('price')}价格核查</a>`;

const shell = (body) => `<div class="app">
  <aside class="sidebar" aria-label="ModelHarbor 导航">
    <a class="brand" href="#" aria-label="ModelHarbor">
      <span class="brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17.5 12 4l9 13.5-9 3z"/><path d="M12 4v16.5M7.5 11h9"/></svg></span>
      <span><span class="brand-name">ModelHarbor</span><span class="brand-sub">多上游模型网关</span></span>
    </a>
    <nav class="nav">
      <div class="nav-label">总览</div>
      ${link('运行概览', 'overview')}
      <div class="nav-label">上游</div>
      ${link('站点与账号', 'site')}
      <div class="nav-label">分发</div>
      ${link('模型池与路由', 'pool')}
      ${link('分发 Key', 'key')}
      <div class="nav-label">用量与费用</div>
      ${link('请求日志', 'logs')}
      ${link('报表', 'cost', 'sub', '报表概览')}
      ${link('金额与消费', 'cost')}
      ${link('盈亏分析', 'profit')}
      ${activeLink}
      ${link('缓存与复用', 'cache')}
      <div class="nav-label">运行</div>
      ${link('探测与观测', 'probe')}
      <div class="nav-label">设置</div>
      ${link('全局设置', 'settings')}
    </nav>
    <div class="side-foot"><b>价格核查 · 设计方向稿</b>离线交互原型 · 不写入系统</div>
  </aside>
  <main class="main" id="top">
    <header class="topbar">
      <div class="top-left">
        <button class="collapse-btn" id="sidebarToggle" type="button" title="收起 / 展开侧栏" aria-label="收起或展开侧栏"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M4 12h10M4 18h16"/></svg></button>
        <div class="crumbs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13 13 20l-9-9V4h7z"/><circle cx="8.2" cy="8.2" r="1"/></svg><span class="slash">/</span><strong>价格核查</strong></div>
      </div>
      <div class="top-right">
        <span class="top-pill"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></svg>业务时区：Asia/Shanghai</span>
        <span class="top-status warn" id="topStatus">覆盖 32.7% · 待补账</span>
        <span class="top-snap">更新于 ${snapshotTime}</span>
        <button class="icon-btn" id="refreshBtn" type="button" title="手动刷新快照" aria-label="手动刷新快照"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.6-4M4 4v4h4M4 13a8 8 0 0 0 14.6 4M20 20v-4h-4"/></svg></button>
      </div>
    </header>
    ${body}
  </main>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>`;

const options = [
  ['option-a', '价格核查 · 核查总览'],
  ['option-b', '价格核查 · 上游报价台账'],
  ['option-c', '价格核查 · 分屏核对'],
];
for (const [name, title] of options) {
  if (!existsSync(join(here, 'src', `${name}.js`))) continue;
  const css = read('shell.css') + '\n' + read('downstream.css') + '\n' + read(`${name}.css`);
  const js = read('common.js') + '\n' + read('downstream.js') + '\n' + read(`${name}.js`);
  if (!js.includes('"__SNAPSHOT_JSON__"')) throw new Error('snapshot placeholder missing');
  const output = ['<!doctype html>', '<html lang="zh-CN">', '<head>', '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">', `<title>${title} · ModelHarbor</title>`, '<style>', css, '</style>', '</head>', '<body>', shell(read(`${name}.html`)), '<script>', js.replace('"__SNAPSHOT_JSON__"', snapshot), '</script>', '</body>', '</html>'].join('\n');
  writeFileSync(join(here, `${name}.html`), output, 'utf8');
  console.log(`${name}.html`, `${(Buffer.byteLength(output) / 1024).toFixed(1)} KB`, title);
}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, 'src');
const snapshot = JSON.parse(fs.readFileSync(path.join(root, 'data', 'live-snapshot.json'), 'utf8'));
const shellCss = fs.readFileSync(path.join(src, 'shell.css'), 'utf8');
const baseJs = fs.readFileSync(path.join(src, 'base.js'), 'utf8');

const ICONS = {
  logo: '<path d="M4 18V7l8 11L20 7v11"/><path d="M4 18c2.6 2.3 5.3 2.3 8 0 2.7 2.3 5.4 2.3 8 0"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  home: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>',
  cloud: '<path d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A7 7 0 0 0 5.2 11 4 4 0 0 0 6 19z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  route: '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 17V8a3 3 0 0 1 3-3h5M18 7v9a3 3 0 0 1-3 3h-5"/><path d="m13 5 3 3 3-3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 5l3 3M14 7l2 2"/>',
  map: '<path d="M4 6h10M4 12h7M4 18h5"/><circle cx="17" cy="6" r="2"/><circle cx="14" cy="18" r="2"/><path d="M17 8v4a4 4 0 0 1-4 4h-1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  dollar: '<circle cx="12" cy="12" r="9"/><path d="M16 8.5c-.6-1.2-1.9-2-3.8-2-2.2 0-3.7 1.1-3.7 2.8 0 4 7.2 1.8 7.2 5.5 0 1.8-1.7 3-4 3-1.9 0-3.4-.8-4-2M12 4.5v15"/>',
  trend: '<path d="m3 17 6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  tag: '<path d="M20.6 13.4 12 22 2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.5"/>',
  bolt: '<path d="M13 2 3 14h8l-1 8 11-13h-8z"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h.1a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 8.2A7 7 0 0 1 19 12M18 16a7 7 0 0 1-13 .8"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  alert: '<path d="M12 3 2.5 20h19z"/><path d="M12 9v5M12 17h.01"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  moon: '<path d="M21 12.8A8.5 8.5 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  layers: '<path d="m12 2 10 6-10 6L2 8z"/><path d="m2 13 10 6 10-6M2 17l10 6 10-6"/>',
  zap: '<path d="M13 2 3 14h8l-1 8 11-13h-8z"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m16 8-2.4 5.6L8 16l2.4-5.6z"/>',
  wave: '<path d="M2 12c2.5 0 2.5-4 5-4s2.5 4 5 4 2.5-4 5-4 2.5 4 5 4"/><path d="M2 18c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3"/>',
};
const ico = (name, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`;

const nav = [
  ['总览', [['运行概览', 'home', '/', true], ['公告', 'bell', '/announcements']]],
  ['上游', [['站点', 'cloud', '/upstream/sites'], ['账号', 'users', '/upstream/accounts'], ['上游 Key', 'shield', '/upstream/keys']]],
  ['分发', [['模型池与路由', 'route', '/routing'], ['分发 Key', 'key', '/keys'], ['Key 模型映射', 'map', '/key-model-mappings']]],
  ['用量与费用', [['请求日志', 'list', '/requests'], ['金额与消费', 'dollar', '/cost'], ['盈亏分析', 'trend', '/profit'], ['价格核查', 'tag', '/pricing'], ['缓存与复用', 'bolt', '/cache']]],
  ['运行', [['模型探测', 'target', '/runtime/probe'], ['日志探测', 'file', '/runtime/log-probe']]],
  ['设置', [['全局设置', 'settings', '/settings']]],
];
const sidebar = nav.map(([group, items]) => `<div class="sh-nav-group"><div class="sh-nav-title">${group}</div>${items.map(([label, icon, route, active]) => `<button type="button" class="sh-nav-link${active ? ' is-active' : ''}" data-route="${route}"${active ? ' aria-current="page"' : ''}>${ico(icon)}<span>${label}</span>${active ? '<i class="sh-nav-pip"></i>' : ''}</button>`).join('')}</div>`).join('');

function shell(body, meta) {
  return `<div class="sh-app">
  <aside class="sh-sidebar" aria-label="ModelHarbor 主导航">
    <div class="sh-brand"><span class="sh-brand-mark">${ico('logo')}</span><div class="sh-brand-text"><strong>ModelHarbor</strong><span>多上游模型网关</span></div></div>
    <nav class="sh-nav" aria-label="系统页面">${sidebar}</nav>
    <div class="sh-side-foot"><span class="sh-live-dot"></span><span class="sh-side-live">本地实例在线</span><code>v${snapshot.app.version}</code></div>
  </aside>
  <div class="sh-main">
    <header class="sh-topbar">
      <div class="sh-top-left"><button type="button" class="sh-iconbtn sh-menu" data-global="侧栏折叠" aria-label="折叠侧栏">${ico('menu')}</button><div class="sh-crumb"><span class="sh-crumb-root">总览</span><span class="sh-crumb-sep">/</span><strong>运行概览</strong></div><span class="sh-snapshot-top">${ico('clock')}<span>真实快照 · ${meta.topTime || '2026-12-28 10:17'}</span></span></div>
      <div class="sh-top-right"><span class="sh-tz">${ico('globe')}<span>业务时区 · ${snapshot.app.timeZone}</span></span><button type="button" class="sh-iconbtn" data-global="全局搜索" aria-label="全局搜索" title="全局搜索">${ico('search')}</button><button type="button" class="sh-iconbtn" data-global="界面语言" aria-label="界面语言" title="简体中文">${ico('sun')}</button><button type="button" class="sh-iconbtn" data-prov aria-label="数据口径与快照来源" title="数据口径与快照来源">${ico('info')}</button><span class="sh-avatar" title="管理员">MH</span></div>
    </header>
    <main class="sh-content" id="main-content">${body}</main>
  </div>
</div>
<div class="sh-toast" id="sh-toast" role="status" aria-live="polite"></div>
<div class="sh-modal" id="sh-modal" hidden><div class="sh-modal-backdrop" data-close-modal></div><section class="sh-modal-card" role="dialog" aria-modal="true" aria-labelledby="sh-modal-title"><header><div><span class="sh-modal-kicker">DATA PROVENANCE</span><h2 id="sh-modal-title">数据口径与快照来源</h2></div><button type="button" class="sh-modal-close" data-close-modal aria-label="关闭">${ico('close')}</button></header><div class="sh-modal-body" id="sh-modal-body"></div></section></div>
<div class="sh-drawer" id="sh-drawer" hidden><div class="sh-drawer-backdrop" data-close-drawer></div><aside class="sh-drawer-panel" role="dialog" aria-modal="true" aria-labelledby="sh-drawer-title"><header><h2 id="sh-drawer-title"></h2><button type="button" class="sh-drawer-close" data-close-drawer aria-label="关闭">${ico('close')}</button></header><div class="sh-drawer-body" id="sh-drawer-body"></div></aside></div>
<div class="sh-tip" id="sh-tip" role="tooltip"></div>`;
}

function provenanceHtml() {
  const d = snapshot;
  const row = (label, value) => `<div class="sh-prov-row"><span>${label}</span><strong>${value}</strong></div>`;
  return `<p class="sh-prov-lead">六个方案均由同一批真实快照渲染；页面本身只读，不连接生产服务、不触发探测或账单同步。数值保留原始口径，取不到的值显示 <b>—</b>，不补 0。</p>
  <div class="sh-prov-grid">
    <section><h3>采集时点</h3>${row('采集完成（北京时间）', d.capturedAtLocal)}${row('采集完成（UTC）', d.capturedAtUtc)}${row('路由快照', '2026-12-28 10:17:05 +08:00')}${row('账单对账快照', '2026-12-28 10:17:11 +08:00')}${row('主机采样', d.host.sampleLocal)}</section>
    <section><h3>数据来源</h3>${row('应用', 'ModelHarbor v' + d.app.version + ' · 容器健康')}${row('运行状态', 'GET /api/v1/admin/status、/key-sources')}${row('请求与费用', 'GET /requests/summary、/consumption、/profit/margin')}${row('路由与探测', 'GET /model-pool-routing/snapshot?window=7d、/probe-flow/overview')}${row('账单与主机', 'GET /billing/overview；SSH 只读 /proc、free、df、docker stats')}</section>
  </div>
  <div class="sh-prov-notes"><h3>读表边界</h3><ul><li><b>今日</b>为业务日 2026-12-28 截至采集时点的数据，尚未结束；<b>近 7 天</b>为 12-22 至 12-28。请求日志与路由快照的时间窗不同，因此请求量不会强行配平。</li><li><b>今日实付</b>使用消费报表的 <code>combinedActualUsd</code>，含请求实付与探测实付；<b>已确认毛利</b>来自盈亏分析，是已确认收入减已确认成本，<u>不是最终利润</u>，待补账与无法匹配的成本仍可能改变结果。</li><li>请求成功率只按请求日志状态计数；路由快照的「异常」还包含取消、结果未知与运行中请求，两者不是同一个指标。</li><li>账单回写中的上游失败待补 39 笔、最久约 6.7 天，是当前真实存在的待办；账本冲突 0、过期 0，暂停标记为 false。</li><li>调度器接口当前只返回静态任务清单（<code>available=false</code>），本页不把 <code>runs=0</code> 画成任务失败或成功。主机 CPU 为 2 秒 /proc/stat 采样，容器指标为同一时段 <code>docker stats</code> 只读快照。</li><li>本页不包含管理员令牌、上游凭证、分发 Key 前缀或请求正文；所有 HTML 不加载外部字体、脚本或图片。</li></ul></div>`;
}

const build = async () => {
  const pagesDir = path.join(src, 'pages');
  const pages = fs.readdirSync(pagesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const provHtml = provenanceHtml();
  const baseJsWithProv = baseJs.replace("'__PROVENANCE_HTML__'", JSON.stringify(provHtml).replace(/</g, '\\u003c'));
  for (const id of pages) {
    const dir = path.join(pagesDir, id);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    const body = fs.readFileSync(path.join(dir, 'body.html'), 'utf8');
    const css = fs.readFileSync(path.join(dir, 'style.css'), 'utf8');
    const js = fs.readFileSync(path.join(dir, 'script.js'), 'utf8');
    const dataJson = JSON.stringify(snapshot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${meta.scheme || 'light'}">
<title>${meta.title} · ModelHarbor 运行概览设计稿 ${meta.num}</title>
<style>
${shellCss}
${css}
</style>
</head>
<body class="page-${meta.num}">
${shell(body, meta)}
<script>window.__MH_OVERVIEW__=${dataJson};</script>
<script>
${baseJsWithProv}
${js}
</script>
</body>
</html>
`;
    fs.writeFileSync(path.join(root, meta.file), html);
    console.log(meta.file, (Buffer.byteLength(html) / 1024).toFixed(1) + ' KB');
  }
  // The provenance modal is shared by all pages; index cards read this manifest.
  const manifest = pages.map((id) => JSON.parse(fs.readFileSync(path.join(pagesDir, id, 'meta.json'), 'utf8')));
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { pages, manifest, provenanceHtml: provHtml };
};
const result = await build();
fs.writeFileSync(path.join(src, 'provenance.html'), result.provenanceHtml);
export default result;

import { writeFile } from 'node:fs/promises';

// 设计提案用的演示数据；不是生产数据，也不写入任何业务存储。
const accounts = [
  {
    id: 'a',
    name: '星河主账号',
    initial: '星',
    enabled: true,
    balance: '328.64',
    today: '4.82',
    syncedAt: '12/20 17:22:08',
    credential: true,
    keys: [
      { id: 4821, name: '主线路 · 生产', group: '核心模型', rate: '1.00', quota: '120.00', used: '42.18', expiry: '2027/01/31', enabled: true, primary: true },
      { id: 4822, name: '推理 · 批量', group: '核心模型', rate: '1.00', quota: '100.00', used: '18.42', expiry: '2027/03/15', enabled: true },
      { id: 4823, name: '图像 · 灰度', group: '图像模型', rate: '1.20', quota: '60.00', used: '12.80', expiry: '2026/12/31', enabled: true },
      { id: 4824, name: '工具调用', group: '核心模型', rate: '1.00', quota: '80.00', used: '31.06', expiry: null, enabled: true },
      { id: 4825, name: '长上下文评估', group: '长上下文', rate: '1.50', quota: null, used: '7.24', expiry: '2027/06/30', enabled: true },
      { id: 4826, name: '海外代理', group: '海外专线', rate: '1.30', quota: '40.00', used: '5.17', expiry: '2027/02/28', enabled: true },
      { id: 4827, name: '缓存实验', group: '核心模型', rate: '1.00', quota: '50.00', used: '3.92', expiry: null, enabled: true },
      { id: 4828, name: '旧版兼容', group: '旧版模型', rate: '0.90', quota: '30.00', used: '29.78', expiry: '2026/12/27', enabled: true },
      { id: 4829, name: '夜间批处理', group: '核心模型', rate: '1.00', quota: '70.00', used: '6.44', expiry: null, enabled: false },
      { id: 4830, name: '推理压测', group: '推理模型', rate: '1.40', quota: '20.00', used: '20.00', expiry: '2027/01/10', enabled: true },
      { id: 4831, name: '协作试用', group: '核心模型', rate: '1.00', quota: '15.00', used: '0.00', expiry: '2027/04/30', enabled: true },
      { id: null, name: '历史导入', group: null, rate: null, quota: null, used: null, expiry: null, enabled: false },
    ],
  },
  {
    id: 'b',
    name: '研发测试',
    initial: '研',
    enabled: true,
    balance: '96.20',
    today: '1.36',
    syncedAt: '12/20 17:20:41',
    credential: true,
    keys: [
      { id: 5101, name: '单测 · 主密钥', group: '核心模型', rate: '1.00', quota: '50.00', used: '8.24', expiry: '2027/04/01', enabled: true, primary: true },
      { id: 5102, name: '回归 · 小流量', group: '核心模型', rate: '1.00', quota: '25.00', used: '4.18', expiry: null, enabled: true },
      { id: 5103, name: '嵌入 · 评测', group: '嵌入模型', rate: '0.80', quota: '20.00', used: '1.02', expiry: '2027/02/15', enabled: true },
      { id: 5104, name: 'Agent · 沙箱', group: '工具模型', rate: '1.10', quota: '30.00', used: '6.71', expiry: null, enabled: true },
      { id: 5105, name: '长文本 · 对比', group: '长上下文', rate: '1.50', quota: '40.00', used: '12.46', expiry: '2026/12/29', enabled: true },
      { id: 5106, name: '合成数据', group: '核心模型', rate: '1.00', quota: '15.00', used: '5.03', expiry: null, enabled: false },
      { id: 5107, name: '性能基线', group: '推理模型', rate: '1.40', quota: '25.00', used: '2.39', expiry: null, enabled: false },
      { id: 5108, name: '旧客户端', group: '旧版模型', rate: '0.90', quota: null, used: '0.00', expiry: null, enabled: false },
      { id: null, name: '临时压测', group: null, rate: null, quota: null, used: null, expiry: null, enabled: false },
    ],
  },
  {
    id: 'c',
    name: '备用线路',
    initial: '备',
    enabled: true,
    balance: null,
    today: null,
    syncedAt: null,
    credential: false,
    keys: [
      { id: 6001, name: '应急 · 华东', group: '备用线路', rate: '1.25', quota: '20.00', used: '0.00', expiry: '2027/05/01', enabled: true, primary: true },
      { id: 6002, name: '应急 · 华南', group: '备用线路', rate: '1.25', quota: '20.00', used: '0.00', expiry: '2027/05/01', enabled: false },
      { id: null, name: '仅目录', group: null, rate: null, quota: null, used: null, expiry: null, enabled: false },
    ],
  },
];

const totalKeys = accounts.reduce((sum, account) => sum + account.keys.length, 0);
const totalEnabled = accounts.reduce((sum, account) => sum + account.keys.filter((key) => key.enabled).length, 0);

const sortKeys = (keys) =>
  [...keys].sort((left, right) => Number(Boolean(right.primary)) - Number(Boolean(left.primary)) || Number(right.enabled) - Number(left.enabled));

const preview = (account) => sortKeys(account.keys).slice(0, 7);
const remainder = (account) => sortKeys(account.keys).slice(7);
const countEnabled = (keys) => keys.filter((key) => key.enabled).length;
const usd = (value) => (value === null ? '—' : `$${value}`);
const quotaLine = (key) => `${usd(key.quota)} / ${usd(key.used)}`;
const expiryLine = (key) => key.expiry ?? '—';

const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  server: '<rect x="4" y="3" width="16" height="7" rx="2"/><rect x="4" y="14" width="16" height="7" rx="2"/><path d="M8 6.5h.01M8 17.5h.01M16 6.5h1M16 17.5h1"/>',
  route: '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 17V8a3 3 0 0 1 3-3h5M18 7v9a3 3 0 0 1-3 3h-5"/><path d="m13 5 3 3 3-3"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 5l3 3M14 7l2 2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H19v14H6.5A2.5 2.5 0 0 1 4 16.5z"/><path d="M4 7.5V16a3 3 0 0 0 3 3h13v-5h-4a2.5 2.5 0 0 1 0-5h4V7.5"/><circle cx="16" cy="12" r=".7" fill="currentColor" stroke="none"/>',
  tag: '<path d="M20 13 13 20l-9-9V4h7z"/><circle cx="8" cy="8" r="1.2"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7"/>',
  pulse: '<path d="M3 12h4l2.5-7 4.5 14 2.5-7h4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.1A1.7 1.7 0 0 0 8.9 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.1A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.1A1.7 1.7 0 0 0 15.1 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.1.38.3.72.6 1 .3.28.7.42 1.1.4h.1v4h-.1a1.7 1.7 0 0 0-1.7.6z"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  arrowLeft: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
  arrowUpRight: '<path d="M7 17 17 7M7 7h10v10"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 9a7 7 0 0 1 11.5-2L20 12M4 12l2.4 5a7 7 0 0 0 11.5-2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  more: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  spark: '<path d="m12 2 1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  shield: '<path d="M12 3 20 6v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="m8.5 12 2.2 2.2 4.8-4.8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  sort: '<path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4"/>',
};

function icon(name, size = 18, className = '') {
  return `<svg class="ico ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
}

function statusPill(enabled, label = true) {
  return `<span class="pill ${enabled ? 'pill-on' : 'pill-off'}">${label ? `<i></i>${enabled ? '已启用' : '已停用'}` : ''}</span>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// A · APERTURE / 聚光工作台
// ─────────────────────────────────────────────────────────────────────────────

function aRail() {
  const items = [
    ['overview', '首页'],
    ['server', '站点'],
    ['route', '路由'],
    ['key', '分发 Key'],
    ['list', '请求'],
    ['wallet', '账单'],
    ['pulse', '探测'],
  ];
  return `
    <aside class="a-rail">
      <div class="a-logo" aria-label="ModelHarbor">M</div>
      <nav class="a-rail-nav" aria-label="主导航">
        ${items.map(([name, label], index) => `<button class="a-rail-item ${index === 1 ? 'is-active' : ''}" type="button" title="${label}">${icon(name, 20)}<span>${label}</span></button>`).join('')}
      </nav>
      <div class="a-rail-bottom">
        <button class="a-rail-item" type="button" title="设置">${icon('settings', 20)}<span>设置</span></button>
        <div class="a-user-mark">MH</div>
      </div>
    </aside>`;
}

function aAccountCard(account, active) {
  return `
    <button class="a-account ${active ? 'is-active' : ''}" type="button" data-account-select="${account.id}" aria-pressed="${active}">
      <span class="a-account-top">
        <span class="a-avatar ${active ? 'is-inverse' : ''}">${account.initial}</span>
        <span class="a-account-name">${account.name}</span>
        <i class="a-presence ${account.enabled ? 'is-on' : ''}" aria-label="${account.enabled ? '已启用' : '已停用'}"></i>
      </span>
      <span class="a-account-stats">
        <span><b>${account.keys.length}</b><small>Keys</small></span>
        <span><b>${countEnabled(account.keys)}</b><small>启用</small></span>
        <span><b>${account.balance === null ? '—' : `$${account.balance}`}</b><small>余额</small></span>
      </span>
      <span class="a-account-foot"><span>${account.syncedAt ? `同步于 ${account.syncedAt}` : '尚未同步上游'}</span>${icon('chevronRight', 15)}</span>
    </button>`;
}

function aRow(key, account) {
  return `
    <div class="a-row ${key.enabled ? '' : 'is-off'}">
      <div class="a-key">
        <span class="a-key-mark ${key.enabled ? 'is-on' : ''}">${icon('key', 16)}</span>
        <span class="a-key-name">
          <span class="a-key-title">${key.name}${key.primary ? '<em>默认</em>' : ''}</span>
          <span class="a-key-sub">${key.id ? `#${key.id}` : '未绑定上游'}</span>
        </span>
      </div>
      <div class="a-cell a-group">${key.group ? `<span>${key.group}</span><small>×${key.rate}</small>` : '<span class="a-dash">—</span>'}</div>
      <div class="a-cell a-quota">
        <span class="a-quota-line"><b>${usd(key.quota)}</b><span>/</span>${usd(key.used)}</span>
        <span class="a-quota-track"><i style="width:${key.quota && Number(key.quota) > 0 ? Math.min(100, (Number(key.used) / Number(key.quota)) * 100).toFixed(1) : 0}%"></i></span>
      </div>
      <div class="a-cell a-date">${expiryLine(key)}</div>
      <div class="a-cell a-state">${statusPill(key.enabled)}<span class="a-switch ${key.enabled ? 'is-on' : ''}" role="switch" aria-checked="${key.enabled}" aria-label="切换 ${key.name}"></span></div>
      <div class="a-actions">
        <button class="a-link" type="button">模型目录</button>
        <button class="a-link" type="button">计费</button>
        <button class="a-icon-button" type="button" aria-label="更多操作">${icon('more', 18)}</button>
      </div>
    </div>`;
}

function aAccountView(account, index) {
  const rows = preview(account);
  const rest = remainder(account);
  const restEnabled = countEnabled(rest);
  const restDisabled = rest.length - restEnabled;
  return `
    <section class="a-view" data-account-view="${account.id}" ${index === 0 ? '' : 'hidden'}>
      <div class="a-view-head">
        <div class="a-view-ident">
          <span class="a-avatar a-avatar-soft">${account.initial}</span>
          <div>
            <div class="a-view-title"><h2>${account.name}</h2>${statusPill(account.enabled)}</div>
            <p>${account.credential ? '管理凭证已配置' : '管理凭证未配置'} <span>·</span> ${account.syncedAt ? `数据同步于 ${account.syncedAt}` : '尚未同步上游'}</p>
          </div>
        </div>
        <div class="a-view-actions">
          <button class="a-btn a-btn-quiet" type="button">同步与设置</button>
          <button class="a-btn a-btn-outline" type="button">${icon('plus', 15)} 添加 Key</button>
        </div>
      </div>
      <div class="a-list-bar">
        <div class="a-list-title"><h3>Key 清单</h3><span class="a-count-badge">${account.keys.length}</span></div>
        <div class="a-segment" role="tablist" aria-label="按状态筛选">
          <button class="is-active" type="button">全部 <b>${account.keys.length}</b></button>
          <button type="button">已启用 <b>${countEnabled(account.keys)}</b></button>
          <button type="button">已停用 <b>${account.keys.length - countEnabled(account.keys)}</b></button>
        </div>
        <div class="a-list-tools">
          <label class="a-mini-search">${icon('search', 15)}<input type="text" placeholder="搜索 Key 名称"><kbd>/</kbd></label>
          <button class="a-square-btn" type="button" aria-label="筛选与排序">${icon('filter', 17)}</button>
        </div>
      </div>
      <div class="a-colhead">
        <span>Key</span><span>分组</span><span>配额 / 已用 (USD)</span><span>到期</span><span>状态</span><span></span>
      </div>
      <div class="a-rows">${rows.map((key) => aRow(key, account)).join('')}</div>
      ${rest.length > 0 ? `
      <button class="a-overflow" type="button" data-open-drawer="all-${account.id}">
        <span class="a-overflow-icon">+${rest.length}</span>
        <span class="a-overflow-copy"><b>还有 ${rest.length} 个 Key</b><small>${restEnabled} 个启用 · ${restDisabled} 个停用</small></span>
        <span class="a-overflow-cta">查看全部 ${account.keys.length} 个 ${icon('arrowUpRight', 16)}</span>
      </button>` : `
      <div class="a-all-shown">${icon('check', 15)} 已显示该账号的全部 ${account.keys.length} 个 Key</div>`}
    </section>`;
}

function aDrawer(account) {
  const rows = sortKeys(account.keys).map((key) => `
    <div class="a-drawer-row ${key.enabled ? '' : 'is-off'}">
      <span class="a-key-mark ${key.enabled ? 'is-on' : ''}">${icon('key', 16)}</span>
      <span class="a-drawer-name"><b>${key.name}${key.primary ? '<em>默认</em>' : ''}</b><small>${key.id ? `#${key.id}` : '未绑定上游'} · ${key.group ? `${key.group} ×${key.rate}` : '未绑定分组'}</small></span>
      <span class="a-drawer-quota">${quotaLine(key)}<small>配额 / 已用</small></span>
      <span class="a-drawer-status">${statusPill(key.enabled)}</span>
      <button class="a-icon-button" type="button" aria-label="更多操作">${icon('more', 18)}</button>
    </div>`).join('');
  return `
    <div class="a-drawer-layer" id="all-${account.id}" aria-hidden="true">
      <button class="a-scrim" type="button" data-close-layer aria-label="关闭完整 Key 清单"></button>
      <aside class="a-drawer" aria-label="完整 Key 清单">
        <header class="a-drawer-head">
          <div><span class="a-eyebrow">ACCOUNT KEYS</span><h2>完整 Key 清单</h2><p>${account.name} · 共 ${account.keys.length} 个，${countEnabled(account.keys)} 个启用</p></div>
          <button class="a-close" type="button" data-close-layer aria-label="关闭">${icon('x', 22)}</button>
        </header>
        <div class="a-drawer-tools">
          <label class="a-drawer-search">${icon('search', 18)}<input type="text" placeholder="搜索名称、分组或上游 ID"></label>
          <button class="a-filter-btn" type="button">${icon('filter', 16)} 筛选</button>
          <button class="a-sort-btn" type="button">${icon('sort', 16)} 默认优先</button>
        </div>
        <div class="a-drawer-legend"><span>${account.keys.length} 个 Key</span><span><i class="is-on"></i>${countEnabled(account.keys)} 启用</span><span><i></i>${account.keys.length - countEnabled(account.keys)} 停用</span></div>
        <div class="a-drawer-list">${rows}</div>
        <footer class="a-drawer-foot"><span>演示数据 · 不包含真实密钥</span><button class="a-btn a-btn-primary" type="button">${icon('plus', 15)} 添加 Key</button></footer>
      </aside>
    </div>`;
}

function buildA() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=1600, initial-scale=1">
  <title>A · Aperture — 上游 Key 设计提案</title>
  <link rel="stylesheet" href="assets/a.css">
</head>
<body class="a-body">
  <div class="a-app">
    ${aRail()}
    <div class="a-main">
      <header class="a-top">
        <div class="a-breadcrumb"><span>站点与账号</span>${icon('chevronRight', 14)}<b>极光 API · 主站</b></div>
        <label class="a-top-search">${icon('search', 18)}<input type="text" placeholder="搜索账号、Key 或分组…" aria-label="搜索"><kbd>/</kbd></label>
        <div class="a-top-right">
          <span class="a-zone">${icon('clock', 15)} UTC+08:00</span>
          <button class="a-top-icon" type="button" aria-label="外观">${icon('sun', 18)}</button>
          <button class="a-top-icon has-dot" type="button" aria-label="通知">${icon('bell', 18)}</button>
          <span class="a-top-avatar">MH</span>
        </div>
      </header>
      <main class="a-canvas">
        <div class="a-title-row">
          <div class="a-title">
            <span class="a-eyebrow">UPSTREAM · KEYS</span>
            <div class="a-h1-row"><h1>上游 Key</h1><span class="a-site-state"><i></i>站点已启用</span></div>
            <p>极光 API · 主站 <span>Sub2API</span> <span class="a-sep">/</span> 3 个账号，${totalKeys} 个 Key，${totalEnabled} 个启用</p>
          </div>
          <div class="a-title-actions">
            <button class="a-btn a-btn-quiet" type="button">${icon('refresh', 16)} 同步全部账号</button>
            <button class="a-btn a-btn-primary" type="button">${icon('plus', 17)} 新增 Key</button>
          </div>
        </div>
        <div class="a-subnav">
          <div class="a-tabs">
            <button class="is-active" type="button">上游 Key <b>${totalKeys}</b></button>
            <button type="button">账号 <b>3</b></button>
            <button type="button">同步与设置</button>
          </div>
          <div class="a-site-url">${icon('globe', 15)} <span>https://api.aurora.dev</span><button type="button" aria-label="复制根地址">${icon('copy', 14)}</button></div>
        </div>
        <div class="a-layout">
          <aside class="a-accounts" aria-label="账号导航">
            <div class="a-accounts-head"><span>账号</span><span class="a-accounts-count">3</span><button type="button" aria-label="新增账号">${icon('plus', 17)}</button></div>
            ${accounts.map((account, index) => aAccountCard(account, index === 0)).join('')}
            <div class="a-accounts-note">${icon('spark', 16)}<p><b>7 个之后呢？</b>默认保持轻量，余下的 Key 不会被藏起来。</p></div>
          </aside>
          <section class="a-stage">
            ${accounts.map((account, index) => aAccountView(account, index)).join('')}
          </section>
        </div>
      </main>
    </div>
  </div>
  <div class="a-design-tag"><span>DESIGN 01</span> Aperture · 演示数据</div>
  ${accounts.map(aDrawer).join('')}
  <script>
    (() => {
      const closeLayers = () => {
        document.querySelectorAll('.a-drawer-layer.is-open').forEach((layer) => {
          layer.classList.remove('is-open');
          layer.setAttribute('aria-hidden', 'true');
        });
      };
      const openLayer = (id) => {
        const layer = document.getElementById(id);
        if (!layer) return;
        layer.classList.add('is-open');
        layer.setAttribute('aria-hidden', 'false');
      };
      document.addEventListener('click', (event) => {
        const opener = event.target.closest('[data-open-drawer]');
        if (opener) { openLayer(opener.getAttribute('data-open-drawer')); return; }
        if (event.target.closest('[data-close-layer]')) { closeLayers(); return; }
        const accountButton = event.target.closest('[data-account-select]');
        if (accountButton) {
          const id = accountButton.getAttribute('data-account-select');
          document.querySelectorAll('[data-account-select]').forEach((button) => {
            const isActive = button.getAttribute('data-account-select') === id;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
            const avatar = button.querySelector('.a-avatar');
            if (avatar) avatar.classList.toggle('is-inverse', isActive && button.classList.contains('a-account'));
          });
          document.querySelectorAll('[data-account-view]').forEach((view) => {
            view.hidden = view.getAttribute('data-account-view') !== id;
          });
        }
      });
      document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLayers(); });
      const requested = new URLSearchParams(location.search).get('drawer');
      if (requested) openLayer(requested);
    })();
  </script>
</body>
</html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// B · NIGHTSHIFT / 七格阵列
// ─────────────────────────────────────────────────────────────────────────────

function bTop() {
  const nav = ['概览', '上游', '路由', '分发 Key', '请求', '账单'];
  return `
    <header class="b-top">
      <div class="b-brand"><span class="b-logo">${icon('layers', 20)}</span><span>MODEL<b>HARBOR</b></span></div>
      <nav class="b-nav" aria-label="主导航">
        ${nav.map((label, index) => `<button class="${index === 1 ? 'is-active' : ''}" type="button">${label}</button>`).join('')}
      </nav>
      <label class="b-search">${icon('search', 17)}<input type="text" placeholder="搜索 Key、账号或分组…" aria-label="搜索"><kbd>⌘ K</kbd></label>
      <div class="b-top-right">
        <span class="b-live"><i></i>LIVE</span>
        <button class="b-top-icon" type="button" aria-label="通知">${icon('bell', 18)}</button>
        <span class="b-avatar">MH</span>
      </div>
    </header>`;
}

function bAccountTab(account, active) {
  return `
    <button class="b-account-tab ${active ? 'is-active' : ''}" type="button" data-account-select="${account.id}" aria-pressed="${active}">
      <span class="b-account-tile b-tile-${account.id}">${account.initial}</span>
      <span class="b-account-copy"><b>${account.name}</b><small>${account.enabled ? '账号已启用' : '账号已停用'} · ${countEnabled(account.keys)} 个启用</small></span>
      <span class="b-account-number">${String(account.keys.length).padStart(2, '0')}<small>KEY</small></span>
    </button>`;
}

function bUsage(key) {
  if (key.quota === null && key.used === null) {
    return '<span class="b-usage-value"><b>—</b> / —</span><span class="b-usage-note">配额未知</span>';
  }
  const percentage = key.quota && Number(key.quota) > 0
    ? Math.min(100, (Number(key.used) / Number(key.quota)) * 100)
    : 0;
  return `<span class="b-usage-value"><b>${usd(key.used)}</b> <i>/</i> ${usd(key.quota)}</span>
    <span class="b-bar"><i style="width:${percentage.toFixed(1)}%"></i></span>
    <span class="b-usage-note">${key.quota ? `${percentage.toFixed(0)}% 已用` : '配额未知'}${key.quota === null ? ' · 已用金额已知' : ''}</span>`;
}

function bKeyCard(key) {
  return `
    <article class="b-key-card ${key.enabled ? '' : 'is-off'} ${key.primary ? 'is-primary' : ''}">
      <div class="b-card-top">
        <span class="b-key-id">${key.id ? `#${key.id}` : 'UNBOUND'}</span>
        ${key.primary ? '<span class="b-default">DEFAULT</span>' : ''}
        <span class="b-key-state"><i></i>${key.enabled ? '已启用' : '已停用'}</span>
        <button class="b-card-more" type="button" aria-label="更多操作">${icon('more', 17)}</button>
      </div>
      <div class="b-card-name">
        <span class="b-key-glyph">${icon('key', 18)}</span>
        <div><h3>${key.name}</h3><p>${key.group ? `${key.group} <span>×${key.rate}</span>` : '未绑定上游分组'}</p></div>
      </div>
      <div class="b-usage">${bUsage(key)}</div>
      <div class="b-card-foot">
        <span class="b-expiry">${icon('clock', 13)} ${key.expiry ? `到期 ${key.expiry}` : '不限期'}</span>
        <span class="b-card-actions"><button type="button">模型</button><button type="button">计费</button><span class="b-switch ${key.enabled ? 'is-on' : ''}" role="switch" aria-checked="${key.enabled}" aria-label="切换 ${key.name}"></span></span>
      </div>
    </article>`;
}

function bMoreTile(account) {
  const rest = remainder(account);
  if (rest.length === 0) {
    return `
      <div class="b-more-tile b-more-done">
        <span class="b-more-plus">${icon('check', 24)}</span>
        <span class="b-more-kicker">ALL KEYS SHOWN</span>
        <h3>全部 ${account.keys.length} 个 Key 已展示</h3>
        <p>当前账号没有更多 Key。</p>
      </div>`;
  }
  const restEnabled = countEnabled(rest);
  return `
    <button class="b-more-tile" type="button" data-open-drawer="all-${account.id}">
      <span class="b-more-plus">+${rest.length}</span>
      <span class="b-more-kicker">MORE KEYS</span>
      <h3>其余 ${rest.length} 个 Key</h3>
      <p>${restEnabled} 个启用 · ${rest.length - restEnabled} 个停用</p>
      <span class="b-more-link">查看全部 ${account.keys.length} 个 ${icon('arrowUpRight', 16)}</span>
    </button>`;
}

function bView(account, index) {
  return `
    <section class="b-view" data-account-view="${account.id}" ${index === 0 ? '' : 'hidden'}>
      <div class="b-context">
        <div class="b-context-metrics">
          <div><span>账户余额</span><strong>${account.balance === null ? '—' : `$${account.balance}`}</strong></div>
          <div><span>今日消耗</span><strong>${account.today === null ? '—' : `$${account.today}`}</strong></div>
          <div><span>最近同步</span><strong class="is-time">${account.syncedAt ?? '—'}</strong></div>
          <div><span>管理凭证</span><strong class="is-credential">${account.credential ? `${icon('shield', 14)} 已配置` : `${icon('shield', 14)} 未配置`}</strong></div>
        </div>
        <div class="b-context-actions">
          <button class="b-btn b-btn-ghost" type="button">同步与设置</button>
          <button class="b-btn b-btn-lime" type="button">${icon('plus', 16)} 添加 Key</button>
        </div>
      </div>
      <div class="b-toolbar">
        <div class="b-segments">
          <button class="is-active" type="button">全部 <b>${account.keys.length}</b></button>
          <button type="button">已启用 <b>${countEnabled(account.keys)}</b></button>
          <button type="button">已停用 <b>${account.keys.length - countEnabled(account.keys)}</b></button>
        </div>
        <label class="b-filter-search">${icon('search', 15)}<input type="text" placeholder="在这个账号中搜索"></label>
        <span class="b-visible-count"><i></i>已展示 <b>${preview(account).length}</b> / ${account.keys.length}</span>
        <button class="b-sort" type="button">${icon('sort', 15)} 默认优先 ${icon('chevronDown', 13)}</button>
      </div>
      <div class="b-grid">
        ${preview(account).map(bKeyCard).join('')}
        ${bMoreTile(account)}
      </div>
      <div class="b-view-foot">
        <span>${icon('spark', 14)} 每张卡是一把上游 Key；默认展示前 7 个，完整清单保留全部 ${account.keys.length} 个。</span>
        <span>数据来自上游管理快照 · 未知显示 —</span>
      </div>
    </section>`;
}

function bDrawer(account) {
  const rows = sortKeys(account.keys).map((key, index) => {
    const percentage = key.quota && Number(key.quota) > 0 ? Math.min(100, (Number(key.used) / Number(key.quota)) * 100) : 0;
    return `
      <div class="b-drawer-row ${key.enabled ? '' : 'is-off'}">
        <span class="b-row-index">${String(index + 1).padStart(2, '0')}</span>
        <span class="b-row-main"><b>${key.name}${key.primary ? '<em>默认</em>' : ''}</b><small>${key.id ? `#${key.id}` : '未绑定上游'} · ${key.group ? `${key.group} ×${key.rate}` : '无分组'}</small></span>
        <span class="b-row-usage"><span class="b-row-amount"><b>${usd(key.used)}</b> / ${usd(key.quota)}</span><span class="b-bar"><i style="width:${percentage.toFixed(1)}%"></i></span></span>
        <span class="b-row-state"><i></i>${key.enabled ? '已启用' : '已停用'}</span>
        <button class="b-card-more" type="button" aria-label="更多操作">${icon('more', 17)}</button>
      </div>`;
  }).join('');
  return `
    <div class="b-drawer-layer" id="all-${account.id}" aria-hidden="true">
      <button class="b-scrim" type="button" data-close-layer aria-label="关闭完整清单"></button>
      <aside class="b-drawer" aria-label="完整 Key 清单">
        <header class="b-drawer-head">
          <div><span class="b-more-kicker">KEY ARCHIVE · ${account.name}</span><h2>完整 Key 清单</h2><p>全部 ${account.keys.length} 个 Key，${countEnabled(account.keys)} 个启用 · 不是只有 7 个</p></div>
          <button class="b-close" type="button" data-close-layer aria-label="关闭">${icon('x', 21)}</button>
        </header>
        <div class="b-drawer-toolbar">
          <label class="b-drawer-search">${icon('search', 17)}<input type="text" placeholder="搜索名称、分组或上游 ID"></label>
          <button class="b-sort" type="button">${icon('sort', 15)} 默认优先 ${icon('chevronDown', 13)}</button>
        </div>
        <div class="b-drawer-cols"><span>#</span><span>Key / 分组</span><span>已用 / 配额 (USD)</span><span>状态</span><span></span></div>
        <div class="b-drawer-list">${rows}</div>
        <footer class="b-drawer-foot"><span>演示数据 · 不包含真实密钥</span><button class="b-btn b-btn-lime" type="button">${icon('plus', 16)} 添加 Key</button></footer>
      </aside>
    </div>`;
}

function buildB() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=1600, initial-scale=1">
  <title>B · Nightshift — 上游 Key 设计提案</title>
  <link rel="stylesheet" href="assets/b.css">
</head>
<body class="b-body">
  ${bTop()}
  <main class="b-main">
    <div class="b-heading">
      <div>
        <div class="b-kicker"><span class="b-kicker-dot"></span> 极光 API · 主站 <i>SUB2API</i></div>
        <div class="b-h1-row"><h1>上游 Key</h1><span class="b-beta">${icon('spark', 14)} 7-SLOT BOARD</span></div>
      </div>
      <div class="b-heading-right">
        <div class="b-section-tabs"><button class="is-active" type="button">上游 Key <b>${totalKeys}</b></button><button type="button">账号 <b>3</b></button><button type="button">同步与设置</button></div>
        <button class="b-btn b-btn-outline" type="button">${icon('refresh', 16)} 同步全部账号</button>
        <button class="b-btn b-btn-lime" type="button">${icon('plus', 16)} 新增 Key</button>
      </div>
    </div>
    <div class="b-account-switch">
      ${accounts.map((account, index) => bAccountTab(account, index === 0)).join('')}
      <button class="b-add-account" type="button">${icon('plus', 18)}<span>添加账号</span></button>
    </div>
    ${accounts.map((account, index) => bView(account, index)).join('')}
  </main>
  <div class="b-design-tag"><span>DESIGN 02</span> Nightshift · 演示数据</div>
  ${accounts.map(bDrawer).join('')}
  <script>
    (() => {
      const closeLayers = () => document.querySelectorAll('.b-drawer-layer.is-open').forEach((layer) => {
        layer.classList.remove('is-open');
        layer.setAttribute('aria-hidden', 'true');
      });
      const openLayer = (id) => {
        const layer = document.getElementById(id);
        if (!layer) return;
        layer.classList.add('is-open');
        layer.setAttribute('aria-hidden', 'false');
      };
      document.addEventListener('click', (event) => {
        const opener = event.target.closest('[data-open-drawer]');
        if (opener) { openLayer(opener.getAttribute('data-open-drawer')); return; }
        if (event.target.closest('[data-close-layer]')) { closeLayers(); return; }
        const accountButton = event.target.closest('[data-account-select]');
        if (accountButton) {
          const id = accountButton.getAttribute('data-account-select');
          document.querySelectorAll('[data-account-select]').forEach((button) => {
            const isActive = button.getAttribute('data-account-select') === id;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
          });
          document.querySelectorAll('[data-account-view]').forEach((view) => {
            view.hidden = view.getAttribute('data-account-view') !== id;
          });
        }
      });
      document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLayers(); });
      const requested = new URLSearchParams(location.search).get('drawer');
      if (requested) openLayer(requested);
    })();
  </script>
</body>
</html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// C · LEDGER / Key 总账
// ─────────────────────────────────────────────────────────────────────────────

function cTop() {
  const nav = ['总览', '站点', 'Key 总账', '模型路由', '请求', '账单', '设置'];
  return `
    <header class="c-top">
      <div class="c-brand"><span class="c-brand-mark">MH</span><span>MODEL<b>HARBOR</b></span></div>
      <nav class="c-nav" aria-label="主导航">
        ${nav.map((label, index) => `<button class="${index === 2 ? 'is-active' : ''}" type="button">${label}</button>`).join('')}
      </nav>
      <div class="c-top-right">
        <span class="c-date">2026.12.20 <i>/</i> 17:26</span>
        <button class="c-top-link" type="button">使用说明</button>
        <span class="c-avatar">管</span>
      </div>
    </header>`;
}

function cTab(account, active) {
  return `
    <button class="c-account-tab ${active ? 'is-active' : ''}" type="button" data-account-select="${account.id}" aria-pressed="${active}">
      <span class="c-tab-index">${account.id.toUpperCase()}.</span>
      <span class="c-tab-main"><b>${account.name}</b><small>${account.keys.length} 个 Key <i>·</i> ${countEnabled(account.keys)} 个启用</small></span>
      <span class="c-tab-arrow">${icon('arrowUpRight', 19)}</span>
    </button>`;
}

function cRow(key, globalIndex) {
  const percentage = key.quota && Number(key.quota) > 0 ? Math.min(100, (Number(key.used) / Number(key.quota)) * 100) : 0;
  return `
    <div class="c-row ${key.enabled ? '' : 'is-off'}">
      <button class="c-checkbox" type="button" role="checkbox" aria-checked="false" aria-label="选择 ${key.name}"></button>
      <span class="c-index">${String(globalIndex + 1).padStart(2, '0')}</span>
      <div class="c-key">
        <span class="c-key-name">${key.name}${key.primary ? '<em>默认</em>' : ''}</span>
        <span class="c-key-sub">${key.id ? `#${key.id} <i>/</i> 已绑定上游` : '未绑定上游'}</span>
      </div>
      <div class="c-group">${key.group ?? '—'}<small>${key.rate ? `×${key.rate}` : '—'}</small></div>
      <div class="c-usage">
        <span class="c-usage-value"><b>${usd(key.used)}</b><i>/</i>${usd(key.quota)}</span>
        <span class="c-usage-track"><i style="width:${percentage.toFixed(1)}%"></i></span>
      </div>
      <div class="c-expiry">${key.expiry ?? '—'}</div>
      <div class="c-status">${statusPill(key.enabled)}<span class="c-switch ${key.enabled ? 'is-on' : ''}" role="switch" aria-checked="${key.enabled}" aria-label="切换 ${key.name}"></span></div>
      <div class="c-actions"><button type="button">模型目录</button><button type="button">计费</button><button class="c-kebab" type="button" aria-label="更多操作">${icon('more', 18)}</button></div>
    </div>`;
}

function cPager(account, page, pageCount) {
  const rows = sortKeys(account.keys);
  const start = (page - 1) * 7 + 1;
  const end = Math.min(page * 7, rows.length);
  const pageButtons = Array.from({ length: pageCount }, (_, index) => index + 1)
    .map((number) => `<button class="c-page-num ${number === page ? 'is-active' : ''}" type="button" data-page-target="${number}" aria-label="第 ${number} 页" ${number === page ? 'aria-current="page"' : ''}>${String(number).padStart(2, '0')}</button>`)
    .join('');
  return `
    <footer class="c-pager">
      <div class="c-batch"><button class="c-checkbox" type="button" role="checkbox" aria-checked="false" aria-label="全选当前页"></button><span>全选本页</span><i></i><button type="button" disabled>批量启用</button><button type="button" disabled>批量停用</button></div>
      <span class="c-pager-count"><b>${start}–${end}</b> / 共 ${rows.length} 个</span>
      <span class="c-page-size">每页 <b>7</b> 条 ${icon('chevronDown', 13)}</span>
      <div class="c-page-buttons">
        <button type="button" data-page-target="${Math.max(1, page - 1)}" ${page === 1 ? 'disabled' : ''} aria-label="上一页">${icon('chevronLeft', 15)}</button>
        ${pageButtons}
        <button type="button" data-page-target="${Math.min(pageCount, page + 1)}" ${page === pageCount ? 'disabled' : ''} aria-label="下一页">${icon('chevronRight', 15)}</button>
      </div>
    </footer>`;
}

function cPage(account, page, pageCount) {
  const rows = sortKeys(account.keys);
  const slice = rows.slice((page - 1) * 7, page * 7);
  return `
    <section class="c-page" data-c-page="${page}" ${page === 1 ? '' : 'hidden'}>
      <div class="c-rows">${slice.map((key, index) => cRow(key, (page - 1) * 7 + index)).join('')}</div>
      ${cPager(account, page, pageCount)}
    </section>`;
}

function cView(account, index) {
  const pageCount = Math.max(1, Math.ceil(account.keys.length / 7));
  return `
    <section class="c-view" data-account-view="${account.id}" ${index === 0 ? '' : 'hidden'}>
      <div class="c-context">
        <div class="c-context-left">
          <span class="c-context-live"><i></i>账号已启用</span>
          <span class="c-context-fact"><small>账户余额</small><b>${account.balance === null ? '—' : `$${account.balance}`}</b></span>
          <span class="c-context-fact"><small>今日消耗</small><b>${account.today === null ? '—' : `$${account.today}`}</b></span>
          <span class="c-context-fact is-time"><small>数据同步</small><b>${account.syncedAt ?? '尚未同步'}</b></span>
          <span class="c-context-cred">${icon('shield', 15)} ${account.credential ? '管理凭证已配置' : '管理凭证未配置'}</span>
        </div>
        <div class="c-context-actions"><button type="button">同步与设置</button><button type="button">${icon('plus', 15)} 添加 Key</button></div>
      </div>
      <div class="c-ledger">
        <div class="c-toolbar">
          <div class="c-ledger-title"><span class="c-ledger-eyebrow">ACCOUNT LEDGER</span><h2>全部 Key <b>${account.keys.length}</b></h2></div>
          <div class="c-filter-tabs">
            <button class="is-active" type="button">全部 <b>${account.keys.length}</b></button>
            <button type="button">已启用 <b>${countEnabled(account.keys)}</b></button>
            <button type="button">已停用 <b>${account.keys.length - countEnabled(account.keys)}</b></button>
          </div>
          <div class="c-toolbar-tools">
            <label class="c-search">${icon('search', 16)}<input type="text" placeholder="搜索名称、分组或上游 ID"></label>
            <button class="c-tool" type="button">${icon('filter', 16)} 筛选</button>
            <button class="c-tool" type="button">默认优先 ${icon('chevronDown', 13)}</button>
          </div>
        </div>
        <div class="c-thead">
          <span></span><span>#</span><span>Key / 上游 ID</span><span>分组</span><span>已用 / 配额 (USD)</span><span>到期</span><span>状态</span><span>操作</span>
        </div>
        ${Array.from({ length: pageCount }, (_, pageIndex) => cPage(account, pageIndex + 1, pageCount)).join('')}
      </div>
      <div class="c-footnote"><span>${icon('spark', 14)} 每页 7 条不是上限：翻页、搜索或筛选都能到达该账号的全部 ${account.keys.length} 个 Key。</span><span>未知金额显示 —，不按 0 计。</span></div>
    </section>`;
}

function buildC() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=1600, initial-scale=1">
  <title>C · Ledger — 上游 Key 设计提案</title>
  <link rel="stylesheet" href="assets/c.css">
</head>
<body class="c-body">
  ${cTop()}
  <main class="c-main">
    <div class="c-heading">
      <div>
        <div class="c-crumb"><b>站点与账号</b><span>/</span>极光 API · 主站 <i>SUB2API</i></div>
        <div class="c-h1-row"><h1>上游 Key</h1><span class="c-title-serif">总账</span></div>
        <p>所有账号，一本账。共 ${totalKeys} 个 Key，${totalEnabled} 个启用；按账号翻账，不丢第 8 个。</p>
      </div>
      <div class="c-heading-right">
        <div class="c-marginal"><span>TOTAL KEYS</span><b>${totalKeys}</b><small>${totalEnabled} enabled</small></div>
        <div class="c-heading-actions"><button class="c-btn c-btn-outline" type="button">${icon('refresh', 16)} 同步全部账号</button><button class="c-btn c-btn-primary" type="button">${icon('plus', 16)} 新增上游 Key</button></div>
      </div>
    </div>
    <div class="c-account-tabs">
      ${accounts.map((account, index) => cTab(account, index === 0)).join('')}
      <button class="c-add-account" type="button">${icon('plus', 16)} 添加账号</button>
    </div>
    ${accounts.map((account, index) => cView(account, index)).join('')}
  </main>
  <div class="c-design-tag"><span>DESIGN 03</span> Ledger · 演示数据</div>
  <script>
    (() => {
      const showPage = (view, page) => {
        view.querySelectorAll('[data-c-page]').forEach((node) => { node.hidden = node.getAttribute('data-c-page') !== String(page); });
      };
      document.addEventListener('click', (event) => {
        const accountButton = event.target.closest('[data-account-select]');
        if (accountButton) {
          const id = accountButton.getAttribute('data-account-select');
          document.querySelectorAll('[data-account-select]').forEach((button) => {
            const isActive = button.getAttribute('data-account-select') === id;
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
          });
          document.querySelectorAll('[data-account-view]').forEach((view) => {
            const isActive = view.getAttribute('data-account-view') === id;
            view.hidden = !isActive;
            if (isActive) showPage(view, 1);
          });
          return;
        }
        const pageButton = event.target.closest('[data-page-target]');
        if (pageButton && !pageButton.disabled) {
          const view = pageButton.closest('[data-account-view]');
          showPage(view, pageButton.getAttribute('data-page-target'));
        }
      });
      const requested = new URLSearchParams(location.search).get('page');
      if (requested) {
        const target = [...document.querySelectorAll('[data-page-target]')].find((button) => button.getAttribute('data-page-target') === requested && !button.disabled);
        if (target) target.click();
      }
    })();
  </script>
</body>
</html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// D · LANES / 并排账号泳道
// ─────────────────────────────────────────────────────────────────────────────

function dSide() {
  const primary = [
    ['overview', '总览'],
    ['server', '上游 Key'],
    ['route', '模型与路由'],
    ['key', '分发 Key'],
  ];
  const secondary = [
    ['list', '请求'],
    ['wallet', '金额与账单'],
    ['pulse', '探测与观测'],
  ];
  return `
    <aside class="d-side">
      <div class="d-brand"><span class="d-brand-mark">${icon('layers', 20)}</span><span>Model<b>Harbor</b></span></div>
      <div class="d-workspace">
        <span class="d-workspace-mark">极</span>
        <span><small>WORKSPACE</small><b>极光 API</b></span>
        ${icon('chevronDown', 15)}
      </div>
      <div class="d-side-label">工作台</div>
      <nav class="d-nav" aria-label="主导航">
        ${primary.map(([name, label], index) => `<button class="${index === 1 ? 'is-active' : ''}" type="button">${icon(name, 18)}<span>${label}</span>${index === 1 ? '<i class="d-nav-dot"></i>' : ''}</button>`).join('')}
      </nav>
      <div class="d-side-label d-side-label-2">观测与费用</div>
      <nav class="d-nav" aria-label="观测与费用">
        ${secondary.map(([name, label], index) => `<button type="button">${icon(name, 18)}<span>${label}</span>${index === 2 ? '<small>3</small>' : ''}</button>`).join('')}
      </nav>
      <div class="d-side-bottom">
        <div class="d-tip">
          <span class="d-tip-icon">${icon('spark', 18)}</span>
          <b>7 个只是首屏</b>
          <p>每个账号的 Key 都可以完整打开，不会丢失第 8 个。</p>
        </div>
        <button class="d-help" type="button">${icon('settings', 18)}<span>设置与偏好</span></button>
        <div class="d-user"><span class="d-user-avatar">管</span><span><b>管理员</b><small>本地工作区</small></span>${icon('more', 17)}</div>
      </div>
    </aside>`;
}

function dTop() {
  return `
    <header class="d-top">
      <div class="d-crumb"><span>站点与账号</span>${icon('chevronRight', 13)}<b>极光 API · 主站</b></div>
      <label class="d-top-search">${icon('search', 17)}<input type="text" placeholder="搜索账号、Key 或分组…" aria-label="搜索"><kbd>⌘ K</kbd></label>
      <div class="d-top-right">
        <span class="d-top-zone">${icon('clock', 14)} 12/20 · 17:26</span>
        <button class="d-top-icon" type="button" aria-label="外观">${icon('sun', 18)}</button>
        <button class="d-top-icon" type="button" aria-label="通知">${icon('bell', 18)}</button>
        <span class="d-top-avatar">管</span>
      </div>
    </header>`;
}

function dKey(key) {
  return `
    <article class="d-key ${key.enabled ? '' : 'is-off'}">
      <div class="d-key-top">
        <span class="d-key-glyph">${icon('key', 14)}</span>
        <span class="d-key-name">${key.name}</span>
        ${key.primary ? '<em>默认</em>' : ''}
        <span class="d-key-id">${key.id ? `#${key.id}` : '未绑定'}</span>
        <button class="d-key-more" type="button" aria-label="更多操作">${icon('more', 16)}</button>
      </div>
      <div class="d-key-bottom">
        <span class="d-key-group">${key.group ?? '—'} <small>${key.rate ? `×${key.rate}` : ''}</small></span>
        <span class="d-key-expiry">${key.expiry ? `到期 ${key.expiry}` : '不限期'}</span>
        <span class="d-key-value">${key.quota === null && key.used === null ? '—' : `${usd(key.used)} <i>/ ${usd(key.quota)}</i>`}</span>
        <span class="d-switch ${key.enabled ? 'is-on' : ''}" role="switch" aria-checked="${key.enabled}" aria-label="切换 ${key.name}"></span>
      </div>
    </article>`;
}

function dLaneFoot(account) {
  const rest = remainder(account);
  if (rest.length === 0) {
    return `<div class="d-lane-all">${icon('check', 15)} 已显示全部 ${account.keys.length} 个 Key</div>`;
  }
  const restEnabled = countEnabled(rest);
  return `
    <button class="d-lane-more" type="button" data-open-drawer="all-${account.id}">
      <span class="d-more-count">+${rest.length}</span>
      <span class="d-more-copy"><b>其余 ${rest.length} 个 Key</b><small>${restEnabled} 个启用 · ${rest.length - restEnabled} 个停用</small></span>
      <span class="d-more-link">查看全部 <span>${account.keys.length}</span> ${icon('arrowUpRight', 16)}</span>
    </button>`;
}

function dLane(account) {
  return `
    <section class="d-lane d-lane-${account.id}">
      <div class="d-lane-head">
        <span class="d-lane-avatar">${account.initial}</span>
        <div class="d-lane-ident"><h2>${account.name}</h2><p><i></i>已启用 <span>·</span> ${account.credential ? '管理凭证已配置' : '管理凭证未配置'}</p></div>
        <button class="d-lane-add" type="button" aria-label="向 ${account.name} 添加 Key">${icon('plus', 18)}</button>
      </div>
      <div class="d-lane-metrics">
        <div><b>${account.keys.length}</b><small>Keys</small></div>
        <div><b>${countEnabled(account.keys)}</b><small>启用</small></div>
        <div><b>${account.balance === null ? '—' : `$${account.balance}`}</b><small>余额</small></div>
        <div><b>${account.today === null ? '—' : `$${account.today}`}</b><small>今日</small></div>
      </div>
      <div class="d-lane-sub"><span>显示前 7 个</span><span>${account.syncedAt ? `同步 ${account.syncedAt}` : '尚未同步上游'}</span></div>
      <div class="d-key-list">${preview(account).map(dKey).join('')}</div>
      ${dLaneFoot(account)}
      <div class="d-lane-links"><button type="button">同步与设置</button><button type="button">${icon('plus', 13)} 添加 Key</button></div>
    </section>`;
}

function dDrawer(account) {
  const rows = sortKeys(account.keys).map((key, index) => {
    const percentage = key.quota && Number(key.quota) > 0 ? Math.min(100, (Number(key.used) / Number(key.quota)) * 100) : 0;
    return `
      <div class="d-drawer-row ${key.enabled ? '' : 'is-off'}">
        <span class="d-drawer-number">${String(index + 1).padStart(2, '0')}</span>
        <span class="d-drawer-name"><b>${key.name}${key.primary ? '<em>默认</em>' : ''}</b><small>${key.id ? `#${key.id}` : '未绑定上游'} · ${key.group ? `${key.group} ×${key.rate}` : '无分组'} · ${key.expiry ? `到期 ${key.expiry}` : '不限期'}</small></span>
        <span class="d-drawer-usage"><span><b>${usd(key.used)}</b> / ${usd(key.quota)}</span><i><u style="width:${percentage.toFixed(1)}%"></u></i></span>
        <span class="d-drawer-state"><i></i>${key.enabled ? '已启用' : '已停用'}</span>
        <button class="d-key-more" type="button" aria-label="更多操作">${icon('more', 17)}</button>
      </div>`;
  }).join('');
  return `
    <div class="d-drawer-layer d-layer-${account.id}" id="all-${account.id}" aria-hidden="true">
      <button class="d-scrim" type="button" data-close-layer aria-label="关闭完整清单"></button>
      <aside class="d-drawer" aria-label="完整 Key 清单">
        <header class="d-drawer-head">
          <div><span class="d-drawer-kicker">${account.name} / ALL KEYS</span><h2>完整 Key 清单</h2><p>共 ${account.keys.length} 个 Key · ${countEnabled(account.keys)} 个启用 · 完整而不拥挤</p></div>
          <button class="d-close" type="button" data-close-layer aria-label="关闭">${icon('x', 21)}</button>
        </header>
        <div class="d-drawer-toolbar"><label>${icon('search', 17)}<input type="text" placeholder="搜索名称、分组或上游 ID"></label><button type="button">${icon('sort', 15)} 默认优先 ${icon('chevronDown', 13)}</button></div>
        <div class="d-drawer-cols"><span>#</span><span>Key / 基本信息</span><span>已用 / 配额 (USD)</span><span>状态</span><span></span></div>
        <div class="d-drawer-list">${rows}</div>
        <footer class="d-drawer-footer"><span>演示数据 · 不包含真实密钥</span><button class="d-btn d-btn-primary" type="button">${icon('plus', 16)} 添加 Key</button></footer>
      </aside>
    </div>`;
}

function buildD() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=1600, initial-scale=1">
  <title>D · Lanes — 上游 Key 设计提案</title>
  <link rel="stylesheet" href="assets/d.css">
</head>
<body class="d-body">
  <div class="d-app">
    ${dSide()}
    <div class="d-main">
      ${dTop()}
      <main class="d-content">
        <div class="d-heading">
          <div><span class="d-eyebrow"><i></i>UPSTREAM KEYS</span><div class="d-h1-row"><h1>上游 Key</h1><span class="d-total-bubble">${totalKeys}</span></div><p>极光 API · 主站 <span>Sub2API</span><i>·</i>3 个账号，${totalEnabled} 个启用</p></div>
          <div class="d-heading-actions"><button class="d-btn d-btn-quiet" type="button">${icon('refresh', 16)} 同步全部账号</button><button class="d-btn d-btn-primary" type="button">${icon('plus', 17)} 新增 Key</button></div>
        </div>
        <div class="d-summarybar">
          <label class="d-all-search">${icon('search', 16)}<input type="text" placeholder="在全部账号中搜索 Key、分组或上游 ID"></label>
          <div class="d-filter-pills"><button class="is-active" type="button">全部 <b>${totalKeys}</b></button><button type="button">已启用 <b>${totalEnabled}</b></button><button type="button">已停用 <b>${totalKeys - totalEnabled}</b></button></div>
          <div class="d-summary-note"><i></i>3 个账号并排 · 每栏先显示 7 个</div>
        </div>
        <div class="d-lanes">${accounts.map(dLane).join('')}</div>
        <div class="d-content-foot"><span>${icon('spark', 13)} 用「查看全部」打开该账号的完整清单；每个账号互相独立，不争抢同一份 7 个名额。</span><span>未知金额显示 —</span></div>
      </main>
    </div>
  </div>
  <div class="d-design-tag"><span>DESIGN 04</span> Lanes · 演示数据</div>
  ${accounts.map(dDrawer).join('')}
  <script>
    (() => {
      const closeLayers = () => document.querySelectorAll('.d-drawer-layer.is-open').forEach((layer) => {
        layer.classList.remove('is-open');
        layer.setAttribute('aria-hidden', 'true');
      });
      const openLayer = (id) => {
        const layer = document.getElementById(id);
        if (!layer) return;
        layer.classList.add('is-open');
        layer.setAttribute('aria-hidden', 'false');
      };
      document.addEventListener('click', (event) => {
        const opener = event.target.closest('[data-open-drawer]');
        if (opener) { openLayer(opener.getAttribute('data-open-drawer')); return; }
        if (event.target.closest('[data-close-layer]')) closeLayers();
      });
      document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLayers(); });
      const requested = new URLSearchParams(location.search).get('drawer');
      if (requested) openLayer(requested);
    })();
  </script>
</body>
</html>`;
}

const outputs = {
  'option-a.html': buildA,
  'option-b.html': buildB,
  'option-c.html': buildC,
  'option-d.html': buildD,
};

for (const [name, build] of Object.entries(outputs)) {
  const target = new URL(name, import.meta.url);
  await writeFile(target, build(), 'utf8');
  console.log(`built ${name}`);
}

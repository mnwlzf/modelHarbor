import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(path.join(DIR, 'data.json'), 'utf8'));
const css = readFileSync(path.join(DIR, 'styles.css'), 'utf8');
const runtimeSource = readFileSync(path.join(DIR, 'client-runtime.js'), 'utf8');

const OPTIONS = [
  { id: 1, slug: 'option-01', name: '双栏工作台', en: 'Split workbench' },
  { id: 2, slug: 'option-02', name: '账号台账', en: 'Account ledger' },
  { id: 3, slug: 'option-03', name: '站点分组', en: 'Site groups' },
];
const COMBINED_OPTION = {
  id: 4,
  slug: 'combined',
  name: '01 + 02 组合',
  en: 'Combined view',
  bodyClass: 'v1 combined',
};
const ALL_OPTIONS = [...OPTIONS, COMBINED_OPTION];

const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="9" rx="1"></rect><rect x="14" y="3" width="7" height="5" rx="1"></rect><rect x="14" y="12" width="7" height="9" rx="1"></rect><rect x="3" y="16" width="7" height="5" rx="1"></rect>',
  sites: '<rect x="3" y="4" width="18" height="6" rx="2"></rect><rect x="3" y="14" width="18" height="6" rx="2"></rect><path d="M7 7h.01M7 17h.01"></path>',
  accounts: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M22 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path>',
  route: '<circle cx="6" cy="19" r="3"></circle><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"></path><circle cx="18" cy="5" r="3"></circle>',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"></path><path d="m21 2-9.6 9.6"></path><circle cx="7.5" cy="15.5" r="5.5"></circle>',
  requests: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1"></rect><path d="M8 11h8M8 15h6"></path>',
  reports: '<path d="M3 3v18h18"></path><path d="M7 16v-5M12 16V8M17 16v-3"></path>',
  cost: '<circle cx="12" cy="12" r="9"></circle><path d="M15 8.5c-.6-.6-1.5-1-2.5-1h-1a3 3 0 0 0 0 6h1a3 3 0 0 1 0 6h-1c-1 0-1.9-.4-2.5-1M12 6v12"></path>',
  profit: '<path d="m3 17 6-6 4 4 8-8"></path><path d="M14 7h7v7"></path>',
  pricing: '<path d="M20.6 13.4 12 22l-9-9V3h10l7.7 7.7a1.9 1.9 0 0 1-.1 2.7Z"></path><circle cx="7.5" cy="7.5" r="1"></circle>',
  cache: '<ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5"></path><path d="M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7"></path>',
  runtime: '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="3"></circle><path d="M12 3v3M21 12h-3M12 21v-3M3 12h3"></path>',
  settings: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"></path>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"></path>',
  clock: '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>',
  moon: '<path d="M20.8 13.2A8.6 8.6 0 0 1 10.8 3.2 8.7 8.7 0 1 0 20.8 13.2Z"></path>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.7-4L3 9"></path><path d="M3 4v5h5"></path><path d="M4 13a8 8 0 0 0 14.7 4L21 15"></path><path d="M21 20v-5h-5"></path>',
};

const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

const NAV = [
  { label: '总览', items: [{ label: '运行概览', icon: 'overview' }] },
  {
    label: '上游',
    items: [
      { label: '站点', icon: 'sites', page: 'sites' },
      { label: '账号', icon: 'accounts', page: 'accounts' },
    ],
  },
  {
    label: '分发',
    items: [
      { label: '模型池与路由', icon: 'route' },
      { label: '分发 Key', icon: 'key' },
    ],
  },
  {
    label: '用量与费用',
    items: [
      { label: '请求日志', icon: 'requests' },
      { label: '报表', icon: 'reports' },
      { label: '金额与消费', icon: 'cost' },
      { label: '盈亏分析', icon: 'profit' },
      { label: '价格核查', icon: 'pricing' },
      { label: '缓存与复用', icon: 'cache' },
    ],
  },
  { label: '运行', items: [{ label: '探测与观测', icon: 'runtime' }] },
  { label: '设置', items: [{ label: '全局设置', icon: 'settings' }] },
];

function sidebar(activePage) {
  return `<aside class="app-sidebar" aria-label="主导航">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">M</span>
      <span class="brand-copy"><strong>ModelHarbor</strong><small>多上游模型网关</small></span>
    </div>
    <nav aria-label="侧栏导航">
      ${NAV.map((group) => `<div class="side-group"><div class="side-group-label">${group.label}</div>${group.items.map((item) => {
        if (item.page) {
          const active = item.page === activePage;
          return `<a class="nav-item${active ? ' is-active' : ''}" href="${item.page}.html"${active ? ' aria-current="page"' : ''}>${icon(item.icon)}<span>${item.label}</span></a>`;
        }
        return `<span class="nav-item is-static" aria-disabled="true" title="本次原型只覆盖站点与账号">${icon(item.icon)}<span>${item.label}</span></span>`;
      }).join('')}</div>`).join('')}
    </nav>
    <div class="side-foot"><strong>设计原型 · 非最终实现</strong>本次只评审「站点」与「账号」<br>使用真实数据快照</div>
  </aside>`;
}

function shell(page, option) {
  const pageLabel = page === 'sites' ? '站点页' : '账号页';
  const title = page === 'sites' ? '站点' : '账号';
  const displayLabel = option.id === 4
    ? '组合稿 · 01 + 02'
    : `方案 ${String(option.id).padStart(2, '0')} · ${option.name}`;
  const currentNav = page === 'sites'
    ? `<a class="is-current" href="sites.html" aria-current="page">站点页</a><a href="accounts.html">账号页</a>`
    : `<a href="sites.html">站点页</a><a class="is-current" href="accounts.html" aria-current="page">账号页</a>`;
  const keyExampleLink = option.id === 4
    ? ''
    : '<a class="review-all" href="accounts.html?account=6&amp;open=keys">查看 Key 示例</a>';
  const embeddedData = JSON.stringify(data).replace(/</g, '\\u003c');
  const runtime = runtimeSource
    .replace('__DATA__', embeddedData)
    .replace('__PAGE__', JSON.stringify(page))
    .replace('__OPTION__', JSON.stringify(option.id));
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="description" content="ModelHarbor 上游站点与账号拆分设计原型 · ${displayLabel}">
  <title>${title} · ${displayLabel} · ModelHarbor</title>
  <style>${css}</style>
</head>
<body class="${option.bodyClass || `v${option.id}`} page-${page}">
  <a class="skip-link" href="#main">跳到主要内容</a>
  <div class="review-strip">
    <div class="review-meta">
      <strong>MODELHARBOR / DESIGN REVIEW 002</strong>
      <span class="review-sep" aria-hidden="true"></span>
      <span class="review-current">${displayLabel} · ${pageLabel}</span>
    </div>
    <nav class="review-nav" aria-label="原型评审导航">
      <a href="../index.html">方案总览</a>
      ${currentNav}
      ${keyExampleLink}
    </nav>
  </div>
  ${sidebar(page)}
  <div class="workspace">
    <header class="topbar">
      <span class="menu-btn" aria-hidden="true">${icon('menu')}</span>
      <nav class="crumbs" aria-label="面包屑"><span>上游</span><span aria-hidden="true">/</span><strong>${title}</strong></nav>
      <span class="topbar-spacer"></span>
      <span class="tz-pill">${icon('clock')}业务时区：Asia/Shanghai</span>
      <span class="health-pill">可用</span>
      <span class="lang-pill">简体中文</span>
      <span class="top-icon" aria-hidden="true">${icon('moon')}</span>
      <span class="top-icon" aria-hidden="true">${icon('refresh')}</span>
    </header>
    <main class="page" id="main" tabindex="-1"></main>
  </div>
  <div class="overlay-root" id="overlayRoot"></div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <noscript><div style="padding:20px;font-family:sans-serif">这些交互稿需要启用 JavaScript 才能展示真实数据与切换账号。</div></noscript>
  <script>${runtime}</script>
</body>
</html>
`;
}

const REVIEW_COPY = [
  {
    direction: '延续现工作台',
    title: '双栏工作台',
    en: 'Split workbench',
    desc: '把「查看 Key」后的双栏工作台直接升为一级账号页：左边是 6 个账号，右边是所选账号的 Key 清单。站点页只保留站点列表与余额快照，不再放「查看 Key」。',
    points: ['零学习成本', '选账号 → 看 Key', '7 条 + 抽屉'],
    tradeoff: '最适合每天高频管理 Key。账号继续变多时，左侧账号栏要滚动，横向同时比较的账号较少。',
  },
  {
    direction: '账号优先',
    title: '账号台账',
    en: 'Account ledger',
    desc: '账号先以一张表出现：站点、凭证、余额、Key 数和数据时间可以横向比较；每行「查看 Key」打开右侧账号工作台，工作台仍用现在的 7 条首屏 + 余量入口。',
    points: ['表格横向比较', '先找账号再看 Key', '右侧工作台'],
    tradeoff: '最适合账号更多、经常按站点和状态巡检的场景。看 Key 多一步点击，浮层会遮住一部分背景。',
  },
  {
    direction: '站点上下文',
    title: '站点分组',
    en: 'Site groups',
    desc: '站点页换成 3 列站点卡片；账号页按站点分 2 列卡片，每张卡直接露出 Key 数、启用数、余额、今日消耗和启用占比，再进入查看 Key 工作台。站点到账号的关系一眼可见。',
    points: ['站点 → 账号分组', '卡面直接看指标', '轻量、好扫视'],
    tradeoff: '最适合现在这种 6 个站点的小规模，也能强化站点上下文。卡片占空间，规模翻倍后不如前两套耐看。',
  },
];

function reviewIndex() {
  const cards = OPTIONS.map((option, index) => {
    const copy = REVIEW_COPY[index];
    const prefix = option.slug;
    return `<article class="review-option">
      <div class="review-option-copy">
        <div class="review-option-kicker"><span class="review-option-num">${String(option.id).padStart(2, '0')}</span> ${copy.direction}</div>
        <h2>${copy.title}<span class="review-en">${copy.en}</span></h2>
        <p class="review-option-desc">${copy.desc}</p>
        <div class="review-points">${copy.points.map((point) => `<span>${point}</span>`).join('')}</div>
        <p class="review-tradeoff"><b>取舍：</b>${copy.tradeoff}</p>
        <div class="review-links">
          <a class="review-open" href="${prefix}/sites.html" target="_blank" rel="noopener">打开站点页 ↗</a>
          <a class="review-open" href="${prefix}/accounts.html" target="_blank" rel="noopener">打开账号页 ↗</a>
          <a href="${prefix}/accounts.html?account=6&amp;open=keys" target="_blank" rel="noopener">打开查看 Key 后的工作台</a>
        </div>
      </div>
      <div class="review-shots">
        <a class="review-shot" href="${prefix}/sites.html" target="_blank" rel="noopener" aria-label="打开方案 ${option.id} 的站点页">
          <img src="shots/option-0${option.id}-sites.png" alt="方案 ${option.id} ${copy.title} · 站点页首屏">
          <span><b>站点页</b><em>只展示站点与快照</em></span>
        </a>
        <a class="review-shot" href="${prefix}/accounts.html" target="_blank" rel="noopener" aria-label="打开方案 ${option.id} 的账号页">
          <img src="shots/option-0${option.id}-accounts.png" alt="方案 ${option.id} ${copy.title} · 账号页首屏">
          <span><b>账号页</b><em>${index === 0 ? '左选账号 · 右看 Key' : index === 1 ? '账号总表 → Key 工作台' : '按站点分组 · 卡面看指标'}</em></span>
        </a>
      </div>
    </article>`;
  }).join('\n');

  const combinedCard = `<article class="review-option is-first review-combined-card">
      <div class="review-option-copy">
        <div class="review-option-kicker"><span class="review-option-num review-option-num-wide">01+02</span> 组合稿 · 手动切换</div>
        <h2>双栏工作台 <span class="review-comb-plus">↔</span> 账号台账<span class="review-en">Combined view</span><span class="review-pick">当前选择</span></h2>
        <p class="review-option-desc">同一个组合稿里把外围也统一收紧：侧边栏、站点页和账号页共用紧凑密度；账号页右上角仍可切换「双栏工作台 / 账号台账」，在台账里点「查看 Key」会切回并选中这个账号。</p>
        <div class="review-points"><span>侧栏完整显示</span><span>两页页头 67px</span><span>站点台账每页 5 个</span><span>Key 每页 3–7 个</span><span>常用视口不滚动</span></div>
        <p class="review-tradeoff"><b>结合方式：</b>站点页采用紧凑概况 + 列表，每页 5 个站点；账号页顶部压成一行，Key 随窗口高度每页 3–7 个，账号台账每页 5 个；两页底部都用真实分页。1600×1000、1440×900、1536×864、1366×768 实测均无页面滚动，可见侧栏也不滚动。</p>
        <div class="review-links">
          <a class="review-open" href="combined/accounts.html" target="_blank" rel="noopener">打开账号页 ↗</a>
          <a class="review-open" href="combined/sites.html" target="_blank" rel="noopener">打开站点页 ↗</a>
          <a href="combined/accounts.html?view=ledger" target="_blank" rel="noopener">直接看待账号台账</a>
        </div>
      </div>
      <div class="review-shots is-three">
        <a class="review-shot" href="combined/sites.html" target="_blank" rel="noopener" aria-label="打开组合稿的站点页">
          <img src="shots/combined-sites.png" alt="组合稿站点页 · 紧凑页头与每页 5 个站点">
          <span><b>站点页</b><em>每页 5 个站点 · 只展示站点与快照</em></span>
        </a>
        <a class="review-shot" href="combined/accounts.html" target="_blank" rel="noopener" aria-label="打开组合稿的账号页 · 双栏工作台">
          <img src="shots/combined-accounts.png" alt="组合稿账号页 · 双栏工作台视图">
          <span><b>账号页 · 双栏工作台</b><em>页头 67px · Key 每页 7 个</em></span>
        </a>
        <a class="review-shot" href="combined/accounts.html?view=ledger" target="_blank" rel="noopener" aria-label="打开组合稿的账号页 · 账号台账视图">
          <img src="shots/combined-accounts-ledger.png" alt="组合稿账号页 · 账号台账视图">
          <span><b>账号页 · 账号台账</b><em>每页 5 个 · 查看 Key → 回工作台并选中</em></span>
        </a>
      </div>
    </article>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="description" content="ModelHarbor 站点与账号拆分 · 01 + 02 组合稿与原始三套设计提案">
  <title>站点归站点，账号归账号 · ModelHarbor 设计评审 002</title>
  <style>${css}</style>
</head>
<body class="review-page">
  <div class="review-wrap">
    <header class="review-topbar">
      <span>MODELHARBOR / DESIGN REVIEW 002</span>
      <span class="review-rule"></span>
      <span>SITE / ACCOUNT SPLIT</span>
      <span class="review-date">2026.12.20 · COMBINED + 3 DIRECTIONS</span>
    </header>
    <section class="review-head">
      <div>
        <h1>站点归站点，<br><em>账号归账号。</em></h1>
        <p class="review-sub">按你的选择补上了 01 + 02 组合稿，并把侧边栏和两个页面一起收紧：站点页只回答站点接入与余量；账号页手动切换「双栏工作台」和「账号台账」，两页底部都用真实分页。原始三稿仍保留在下面供对照。</p>
        <div class="review-stats">
          <span><b>${data.totals.siteCount}</b> 个站点</span>
          <span><b>${data.totals.accountCount}</b> 个账号</span>
          <span><b>${data.totals.tokenCount}</b> 个 Key</span>
          <span><b>${data.totals.enabledTokenCount}</b> 个启用</span>
          <span>余额合计 <b>$${data.totals.totalBalance}</b></span>
          <span>今日消耗 <b>$${data.totals.totalTodayCost}</b></span>
        </div>
      </div>
      <aside class="review-brief">
        <strong>当前组合稿</strong>
        不是两个独立页面：右上角一个开关，在「双栏工作台 / 账号台账」间手动切换；台账里的「查看 Key」会切回工作台并选中该账号。
        <strong style="margin-top:7px">怎么看</strong>
        打开账号页 → 右上角切换 → 在台账里点「查看 Key」→ 确认是否就定这套。
      </aside>
    </section>
    <main>
      ${combinedCard}
      <div class="review-section-label"><span>原始三稿</span><em>保留对照 · 组合稿基于 01 的骨架与 02 的账号台账</em></div>
      ${cards}
    </main>
    <div class="review-common"><b>全部原型共有</b>真实快照 <i>·</i> 未知显示 — <i>·</i> 金额按十进制原文 <i>·</i> 底部真实分页 <i>·</i> 无密钥和令牌 <i>·</i> 页内独立可跑</div>
    <div class="review-footer">顶部深色细条、页面内的「方案总览」等是原型评审导航，不是产品 UI。直接双击任一 HTML 即可打开；数据与交互在本地，不发网络请求。组合稿已按确认方案落地到正式管理台；实现截图见 <code>shots/implemented-*.png</code>，规格与测试见仓库根目录的 docs / web。</div>
  </div>
</body>
</html>
`;
}

for (const option of ALL_OPTIONS) {
  const dir = path.join(DIR, option.slug);
  mkdirSync(dir, { recursive: true });
  for (const page of ['sites', 'accounts']) {
    writeFileSync(path.join(dir, `${page}.html`), shell(page, option), 'utf8');
  }
  console.log(`built ${option.slug}: sites.html, accounts.html`);
}

writeFileSync(path.join(DIR, 'index.html'), reviewIndex(), 'utf8');
console.log('built index.html');
console.log(`source: ${data.sites.length} sites, ${data.accounts.length} accounts, ${data.tokens.length} keys`);

export const OPTIONS = [
  { n: '01', slug: 'option-01-command.html', name: '值班指挥台', en: 'COMMAND' },
  { n: '02', slug: 'option-02-ledger.html', name: '双队列台账', en: 'LEDGER' },
  { n: '03', slug: 'option-03-lifecycle.html', name: '探测生命周期', en: 'LIFECYCLE' },
  { n: '04', slug: 'option-04-hybrid.html', name: '因果台账', en: 'HYBRID' },
];

export const ICONS = {
  logo: '<path d="M4 14c4-7 8 3 12-4M3 19c5-5 8 2 14-4M6 8l3-3 3 2 4-3"/><circle cx="17.5" cy="7" r="1.2" fill="currentColor" stroke="none"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .5-8 6 6 0 0 0-11-1.5A4.8 4.8 0 0 0 7 18Z"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.8M17 15a5 5 0 0 1 4 5"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M6 14c3.5 0 6-1 9-4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8 2 2-2 2 2 2-3 3-2-2-2 2"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  bars: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M15 8.5c-.7-.8-1.7-1.2-3-1.2-1.7 0-3 .9-3 2.3 0 3.7 6 1.8 6 5 0 1.4-1.3 2.4-3.2 2.4-1.3 0-2.5-.5-3.3-1.4M12 5.5v13"/>',
  trend: '<path d="m3 17 6-6 4 3 7-8M15 6h5v5"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8L3 12Z"/><circle cx="8" cy="8" r="1.5"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-13h-6z"/>',
  radar: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><path d="M12 12 18 6M12 3v2M21 12h-2M12 21v-2M3 12h2"/>',
  settings: '<path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"/><path d="m19 13.5 1.5 1.1-1.8 3-1.8-.7a7 7 0 0 1-1.8 1l-.3 2h-3.6l-.3-2a7 7 0 0 1-1.8-1l-1.8.7-1.8-3L5 13.5a7 7 0 0 1 0-3L3.5 9.4l1.8-3 1.8.7a7 7 0 0 1 1.8-1l.3-2h3.6l.3 2a7 7 0 0 1 1.8 1l1.8-.7 1.8 3L19 10.5a7 7 0 0 1 0 3Z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  moon: '<path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.5 7.5A7 7 0 0 1 19 10M17.5 16.5A7 7 0 0 1 5 14"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  arrow: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5"/>',
  route: '<circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 6h4a3 3 0 0 1 3 3v3a3 3 0 0 0 3 3h.5M11 6v0"/>',
  wave: '<path d="M2 14c3-5 6 5 9 0s6 3 11-2"/>',
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
  alert: '<path d="M12 3 2.7 19h18.6L12 3Z"/><path d="M12 9v5M12 17h.01"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ico ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

export function sprite() {
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${Object.entries(ICONS).map(([name, content]) => `<symbol id="i-${name}" viewBox="0 0 24 24">${content}</symbol>`).join('')}</defs></svg>`;
}

const NAV = [
  { group: '总览', items: [{ label: '运行概览', icon: 'grid' }] },
  { group: '上游', items: [{ label: '站点', icon: 'cloud' }, { label: '账号', icon: 'users' }] },
  { group: '分发', items: [{ label: '模型池与路由', icon: 'branch' }, { label: '分发 Key', icon: 'key' }] },
  { group: '用量与费用', items: [{ label: '请求日志', icon: 'file' }, { label: '报表', icon: 'bars' }, { label: '金额与消费', icon: 'coin' }, { label: '盈亏分析', icon: 'trend' }, { label: '价格核查', icon: 'tag' }, { label: '缓存与复用', icon: 'bolt' }] },
  { group: '运行', items: [{ label: '探测与观测', icon: 'radar', active: true }] },
  { group: '设置', items: [{ label: '全局设置', icon: 'settings' }] },
];

function sidebar() {
  const groups = NAV.map((g, gi) => {
    const items = g.items.map((it) => {
      if (it.active) {
        return `<button type="button" class="nav-link nav-active" aria-current="page">${icon(it.icon)}<span>${it.label}</span></button>
          <div class="nav-sub" aria-label="探测与观测子页面">
            <a class="nav-sub-link nav-sub-active" href="#" aria-current="page"><i></i><span>探测运行</span><em>新</em></a>
            <button type="button" class="nav-sub-link" data-toast="日志探针页面在本次原型范围之外"><i></i><span>日志探针</span></button>
          </div>`;
      }
      return `<button type="button" class="nav-link" data-toast="${it.label}不在本次子页面原型范围内">${icon(it.icon)}<span>${it.label}</span></button>`;
    }).join('');
    return `<div class="nav-group"><div class="nav-group-title">${g.group}</div>${items}</div>`;
  }).join('');
  return `<aside class="sidebar" aria-label="ModelHarbor 主导航">
    <div class="brand">
      <div class="brand-mark">${icon('logo')}</div>
      <div class="brand-text"><strong>ModelHarbor</strong><span>多上游模型网关</span></div>
    </div>
    <nav class="nav-scroll">${groups}</nav>
    <div class="nav-foot"><span class="status-dot"></span><span>本地实例</span><span class="nav-version">v0.1.0-m0</span></div>
  </aside>`;
}

function topbar(context) {
  return `<header class="topbar">
    <div class="topbar-left">
      <button type="button" class="icon-btn top-menu" aria-label="侧栏折叠提示" data-toast="原型导航保持展开，内容区可独立滚动">${icon('menu')}</button>
      <div class="crumbs" aria-label="面包屑">
        <span>运行</span><span class="crumb-sep">/</span><span>探测与观测</span><span class="crumb-sep">/</span><b>${context.crumb || '探测运行'}</b>
      </div>
    </div>
    <div class="topbar-right">
      <span class="chip timezone">${icon('clock')}<span>业务时区：Asia/Shanghai</span></span>
      <span class="chip readonly"><span class="status-dot"></span>只读</span>
      <button type="button" class="icon-btn" aria-label="搜索提示" data-toast="页面内搜索请使用内容区的搜索框">${icon('search')}</button>
      <span class="lang">简体中文 <span aria-hidden="true">⌄</span></span>
      <button type="button" class="theme-toggle" id="theme-toggle" aria-label="切换到深色主题" aria-pressed="false">${icon('moon')}<span>深色</span></button>
    </div>
  </header>`;
}

export function appShell({ context = {}, body = '', cls = '' }) {
  return `${sprite()}
  <div class="review-ribbon" aria-label="原型评审导航">
    <div class="rr-left"><span class="rr-mark">原型评审</span><span class="rr-divider"></span><span>探测运行 · 方案 ${context.num || '01'} / ${String(OPTIONS.length).padStart(2, '0')}</span><span class="rr-tag">${context.name || ''}</span></div>
    <nav class="rr-links" aria-label="方案切换">
      <a href="index.html">总览</a>
      ${OPTIONS.map((o) => `<a href="${o.slug}" class="${o.n === (context.num || '01') ? 'rr-active' : ''}" ${o.n === (context.num || '01') ? 'aria-current="page"' : ''}>${o.n} ${o.name}</a>`).join('')}
    </nav>
  </div>
  <div class="app-shell ${cls}">
    ${sidebar()}
    <div class="main-col">
      ${topbar(context)}
      <main class="content" id="content">${body}</main>
    </div>
  </div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>`;
}

export const BASE_CSS = `
:root{
  --primary:#655BFF; --primary-strong:#5147e2; --primary-soft:#eeebff; --primary-softer:#f6f4ff;
  --page:#f3effc; --sidebar:#f5f2ff; --surface:#ffffff; --surface-2:#faf9ff; --surface-3:#f5f1fc;
  --text:#28233c; --text-2:#4f4964; --muted:#766f88; --faint:#9d97ac;
  --line:#e8e1f3; --line-2:#d9cfea; --line-3:#c9bce0;
  --success:#2f956f; --success-bg:#eaf7f0; --success-line:#bee5d3;
  --warning:#ad7423; --warning-bg:#fff5e5; --warning-line:#f0d9ae;
  --danger:#bd4e62; --danger-bg:#fcedeF; --danger-line:#efc2ca;
  --info:#3e75b6; --info-bg:#edf5ff; --info-line:#c5dbf3;
  --violet:#695cf6; --teal:#168a86; --amber:#b07725; --red:#c15464; --green:#2c956f;
  --shadow:0 22px 50px -38px rgba(41,27,96,.44); --shadow-soft:0 10px 26px -23px rgba(41,27,96,.38);
  --r:10px; --r-lg:14px; --r-sm:7px;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei","PingFang SC","Noto Sans CJK SC",Arial,sans-serif;
  --mono:"Cascadia Code","SFMono-Regular",Consolas,"Liberation Mono",monospace;
  color-scheme:light;
}
:root[data-theme="dark"]{
  --primary:#74ace8; --primary-strong:#9ac8f5; --primary-soft:#172d44; --primary-softer:#122234;
  --page:#0b121c; --sidebar:#0d1520; --surface:#111b28; --surface-2:#0e1722; --surface-3:#152131;
  --text:#e9eef6; --text-2:#c0cbd9; --muted:#95a4b7; --faint:#6f7f94;
  --line:#223145; --line-2:#30435b; --line-3:#405671;
  --success:#62c89e; --success-bg:#123129; --success-line:#225344;
  --warning:#e0ae5f; --warning-bg:#2c2518; --warning-line:#5d4b28;
  --danger:#ef8997; --danger-bg:#321d25; --danger-line:#65333f;
  --info:#86baf1; --info-bg:#14283e; --info-line:#2e5070;
  --violet:#a49df9; --teal:#61c8bd; --amber:#e0ae5f; --red:#ef8997; --green:#62c89e;
  --shadow:0 24px 56px -38px rgba(0,0,0,.72); --shadow-soft:0 12px 30px -22px rgba(0,0,0,.66);
  color-scheme:dark;
}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--page);color:var(--text);font-family:var(--sans);font-size:12.5px;line-height:1.5;-webkit-font-smoothing:antialiased;overflow:hidden}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer;border:0;background:none;padding:0}
button:disabled{cursor:default;opacity:.55}
a{color:inherit}
h1,h2,h3,h4,p{margin:0}
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.ico{width:15px;height:15px;flex:none;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round;vertical-align:middle}
.ico.sm{width:12px;height:12px}.ico.lg{width:18px;height:18px}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums;letter-spacing:-.025em}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-thumb{background:var(--line-2);border-radius:8px;border:2px solid transparent;background-clip:padding-box}
::-webkit-scrollbar-track{background:transparent}
.review-ribbon{height:30px;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 16px;background:#151426;color:#a9a4bd;border-bottom:1px solid #302d49;font-size:10px;font-family:var(--mono);letter-spacing:.01em;white-space:nowrap;overflow:hidden}
.rr-left{display:flex;align-items:center;gap:10px;min-width:0}.rr-mark{color:#fff;font-weight:600;letter-spacing:.08em}.rr-tag{background:#302d49;color:#d6d0ee;border-radius:4px;padding:2px 5px;font-family:var(--sans);font-size:9px}.rr-divider{width:1px;height:12px;background:#3a3657}
.rr-links{display:flex;gap:4px;min-width:0}.rr-links a{text-decoration:none;padding:4px 8px;border-radius:5px;color:#aaa5bd}.rr-links a:hover{background:#292640;color:#fff}.rr-links a.rr-active{background:#f1edff;color:#292143;font-weight:600}.rr-links a:focus-visible{outline-color:#bcb1ff}
.app-shell{display:flex;height:calc(100vh - 30px);min-height:0;background:var(--page)}
.sidebar{width:186px;flex:0 0 186px;display:flex;flex-direction:column;min-height:0;background:var(--sidebar);border-right:1px solid var(--line);padding:15px 10px 9px}
.brand{display:flex;align-items:center;gap:9px;padding:0 7px 13px 8px}
.brand-mark{width:29px;height:29px;display:flex;align-items:center;justify-content:center;border-radius:9px;background:linear-gradient(140deg,#7064ff,#5549e2);color:#fff;box-shadow:0 8px 16px -9px #5549e2}
.brand-mark .ico{width:21px;height:21px;stroke-width:1.85}.brand-text{display:flex;flex-direction:column;line-height:1.15;gap:3px}.brand-text strong{font-size:13px;font-weight:700;letter-spacing:-.01em}.brand-text span{font-size:8px;color:var(--faint);letter-spacing:.02em}
.nav-scroll{flex:1;overflow:auto;padding:0 0 6px}.nav-group{margin:0 0 9px}.nav-group-title{font-size:9px;letter-spacing:.08em;color:var(--faint);padding:0 10px 5px;font-weight:600}
.nav-link{width:100%;display:flex;align-items:center;gap:9px;height:29px;padding:0 10px;border-radius:7px;color:var(--muted);font-size:11.5px;text-align:left;transition:background .14s ease,color .14s ease}
.nav-link:hover{background:var(--primary-softer);color:var(--text)}
.nav-link.nav-active{background:var(--primary-soft);color:var(--primary-strong);font-weight:650}.nav-link .ico{width:14px;height:14px}
.nav-sub{margin:3px 0 0 18px;padding-left:9px;border-left:1px solid var(--line-2);display:flex;flex-direction:column;gap:1px}
.nav-sub-link{display:flex;align-items:center;gap:7px;height:24px;padding:0 6px;border-radius:5px;text-align:left;color:var(--muted);font-size:10.5px;position:relative}
.nav-sub-link:hover{color:var(--text);background:var(--primary-softer)}.nav-sub-link i{width:4px;height:4px;border-radius:50%;background:var(--line-3);flex:none}.nav-sub-link.nav-sub-active{background:var(--primary-soft);color:var(--primary-strong);font-weight:650}.nav-sub-link.nav-sub-active i{background:var(--primary)}.nav-sub-link em{font-style:normal;font-size:8px;line-height:1;background:var(--primary);color:#fff;padding:2px 4px;border-radius:4px;margin-left:auto}
:root[data-theme="dark"] .nav-sub-link em{color:#0b1a2c}
.nav-foot{border-top:1px solid var(--line);display:flex;align-items:center;gap:6px;padding:9px 7px 0;font-size:9px;color:var(--faint)}.nav-version{margin-left:auto;font-family:var(--mono);font-size:8.5px}
.status-dot{width:5px;height:5px;border-radius:50%;background:var(--green);display:inline-block;flex:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--green) 15%,transparent)}
.main-col{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.topbar{height:46px;flex:0 0 46px;display:flex;align-items:center;justify-content:space-between;gap:14px;background:var(--surface);border-bottom:1px solid var(--line);padding:0 17px}
.topbar-left,.topbar-right{display:flex;align-items:center;gap:8px;min-width:0}.topbar-left{gap:10px}.topbar-right{gap:7px}
.icon-btn{width:27px;height:27px;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;color:var(--muted)}.icon-btn:hover{background:var(--primary-softer);color:var(--text)}.icon-btn .ico{width:14px;height:14px}
.crumbs{font-size:10.5px;color:var(--muted);display:flex;align-items:center;gap:7px;white-space:nowrap}.crumbs b{font-weight:600;color:var(--text)}.crumb-sep{color:var(--line-3)}
.chip{display:inline-flex;align-items:center;gap:5px;height:25px;padding:0 8px;border:1px solid var(--line);background:var(--surface-2);border-radius:7px;font-size:9.5px;color:var(--muted);white-space:nowrap}.chip .ico{width:11px;height:11px}.chip.readonly{color:var(--muted)}
.lang{font-size:10px;color:var(--muted);padding:0 6px}.theme-toggle{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border:1px solid var(--line);border-radius:7px;font-size:10px;color:var(--muted);background:var(--surface)}.theme-toggle:hover{border-color:var(--line-3);color:var(--text)}.theme-toggle .ico{width:13px;height:13px}
.content{flex:1;min-height:0;min-width:0;overflow:auto;padding:16px 18px 22px}
.toast{position:fixed;left:50%;bottom:22px;transform:translate(-50%,16px);background:#1f1b32;color:#fff;padding:9px 15px;border-radius:9px;font-size:11.5px;box-shadow:0 12px 35px -15px #16122c;opacity:0;pointer-events:none;transition:opacity .18s ease,transform .18s ease;z-index:100;max-width:min(480px,calc(100vw - 30px));text-align:center}
.toast.show{opacity:1;transform:translate(-50%,0)}
:root[data-theme="dark"] .toast{background:#e9eef6;color:#152132}
.page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;margin-bottom:14px}
.eyebrow{font-family:var(--mono);font-size:9px;letter-spacing:.11em;text-transform:uppercase;color:var(--primary);font-weight:600;margin-bottom:5px}
.page-title{font-size:23px;line-height:1.2;letter-spacing:-.035em;font-weight:680}.page-sub{font-size:11px;color:var(--muted);margin-top:5px;line-height:1.7}
.head-actions{display:flex;align-items:center;gap:7px;flex-shrink:0}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:0 11px;border:1px solid var(--line-2);border-radius:8px;background:var(--surface);font-size:10.5px;color:var(--text-2);white-space:nowrap;text-decoration:none;transition:background .14s,border-color .14s,color .14s}
.btn:hover{border-color:var(--line-3);background:var(--primary-softer);color:var(--text)}.btn.primary{background:var(--primary);color:#fff;border-color:var(--primary)}.btn.primary:hover{background:var(--primary-strong);border-color:var(--primary-strong)}
:root[data-theme="dark"] .btn.primary{color:#0d1c2d}
.btn.quiet{border-color:transparent;background:transparent}.btn.quiet:hover{background:var(--primary-softer)}
.btn .ico{width:13px;height:13px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--shadow-soft)}
.section-kicker{font-family:var(--mono);font-size:9px;letter-spacing:.09em;text-transform:uppercase;color:var(--faint)}
.tag{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:5px;font-size:9.5px;line-height:1;border:1px solid var(--line);background:var(--surface-2);color:var(--muted);white-space:nowrap}
.tag.green{color:var(--success);border-color:var(--success-line);background:var(--success-bg)}.tag.amber{color:var(--warning);border-color:var(--warning-line);background:var(--warning-bg)}.tag.red{color:var(--danger);border-color:var(--danger-line);background:var(--danger-bg)}.tag.blue{color:var(--info);border-color:var(--info-line);background:var(--info-bg)}.tag.violet{color:var(--primary-strong);border-color:var(--line-2);background:var(--primary-soft)}
.dot{width:5px;height:5px;border-radius:50%;background:currentColor;display:inline-block;flex:none}
.muted{color:var(--muted)}.faint{color:var(--faint)}.strong{font-weight:650}.nowrap{white-space:nowrap}
.empty{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:170px;gap:8px;color:var(--muted);text-align:center;padding:24px}.empty .ico{width:24px;height:24px;color:var(--faint)}.empty strong{font-size:12px;color:var(--text);font-weight:600}.empty p{font-size:10.5px;max-width:300px;line-height:1.7;margin:0}
.search-box{display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:7px;background:var(--surface);padding:0 8px;height:29px;min-width:170px}.search-box:focus-within{border-color:var(--primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--primary) 13%,transparent)}.search-box .ico{width:12px;height:12px;color:var(--faint)}.search-box input{border:0;outline:0;background:transparent;font-size:10.5px;width:100%;min-width:0}.search-box input::placeholder{color:var(--faint)}
.seg{display:inline-flex;align-items:center;gap:1px;padding:2px;background:var(--surface-3);border:1px solid var(--line);border-radius:8px}.seg button{height:24px;padding:0 10px;border-radius:6px;font-size:10px;color:var(--muted);white-space:nowrap}.seg button:hover{color:var(--text)}.seg button.active{background:var(--surface);color:var(--text);box-shadow:0 1px 5px -2px rgba(32,21,74,.25);font-weight:600}
:root[data-theme="dark"] .seg button.active{background:var(--surface-2);box-shadow:none}
.divider{height:1px;background:var(--line);margin:0}
.sr-scroll{overflow:auto}
.subtle{color:var(--muted);font-size:10px}
.link-btn{border:0;background:none;color:var(--primary-strong);font-size:10.5px;padding:0;text-decoration:none}.link-btn:hover{text-decoration:underline}
.pill-dot{display:inline-flex;align-items:center;gap:5px}.pill-dot .dot{background:var(--success)}.pill-dot.warn .dot{background:var(--warning)}.pill-dot.danger .dot{background:var(--danger)}.pill-dot.muted .dot{background:var(--faint)}
@media (max-width:1180px){
  .sidebar{width:57px;flex-basis:57px;padding-left:6px;padding-right:6px}.brand{padding-left:4px;padding-right:4px}.brand-text,.nav-link span,.nav-group-title,.nav-sub-link span,.nav-sub-link em,.nav-foot span:not(.status-dot),.nav-version{display:none}.nav-link{justify-content:center;padding:0}.nav-sub{margin-left:19px;padding-left:4px}.nav-sub-link{justify-content:center;padding:0}.nav-sub-link i{width:5px;height:5px}.brand-mark{width:28px;height:28px}.nav-foot{justify-content:center;padding-left:0;padding-right:0}
  .rr-links a{padding:4px 6px}.rr-links a:nth-child(3),.rr-links a:nth-child(4),.rr-links a:nth-child(5){display:none}
  .topbar{padding:0 12px}.content{padding:13px 14px 18px}.timezone span,.lang{display:none}.timezone{padding:0 6px}
}
@media (max-width:780px){
  .review-ribbon{padding:0 9px}.rr-left>span:not(.rr-mark){display:none}.rr-links a:nth-child(2){display:none}.rr-links{overflow:auto}.sidebar{display:none}.topbar{height:42px;flex-basis:42px}.theme-toggle span{display:none}.content{padding:12px}.page-head{flex-wrap:wrap}.page-head .head-actions{width:100%}.chip{display:none}.crumb-sep:first-of-type,.crumbs span:first-child{display:none}
}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
`;

export const CORE_JS = `
const SNAPSHOT = JSON.parse(document.getElementById('snapshot').textContent);
const SNAP_AT = new Date(SNAPSHOT.meta.generatedAt);
const BOOT_AT = Date.now();
function nowDate(){ return new Date(SNAP_AT.getTime() + (Date.now() - BOOT_AT)); }
function nowMs(){ return nowDate().getTime(); }
const MONTHS = {};
const TOKENS = new Map();
const SITES = new Map();
for (const site of SNAPSHOT.topology) {
  SITES.set(site.id, site);
  for (const account of site.accounts) {
    for (const token of account.tokens) TOKENS.set(token.id, { ...token, siteId: site.id, siteName: site.name, accountId: account.id, accountName: account.name, siteEnabled: site.enabled, accountEnabled: account.enabled });
  }
}
const TOKEN_LIST = [...TOKENS.values()];
const PROBE_MAP = new Map(SNAPSHOT.probes.map((p) => [p.tokenId + '\\u0000' + p.model + '\\u0000' + p.protocol, p]));
const QUEUE_MAP = new Map(SNAPSHOT.firstQueue.map((q) => [q.tokenId + '\\u0000' + q.model + '\\u0000' + q.protocol, q]));
function targetKey(tokenId, model, protocol){ return tokenId + '|' + model + '|' + protocol; }
function parseKey(key){ const i = key.indexOf('|'), j = key.indexOf('|', i + 1); return { tokenId: Number(key.slice(0, i)), model: key.slice(i + 1, j), protocol: key.slice(j + 1) }; }
const cfgByToken = new Map(SNAPSHOT.probeConfigs.map((c) => [c.tokenId, c.config || {}]));
function validityHoursFor(tokenId){ return cfgByToken.get(tokenId)?.probeValidityHours || 24; }
function targetList(){
  return SNAPSHOT.probes.map((probe) => {
    const queue = QUEUE_MAP.get(probe.tokenId + '\\u0000' + probe.model + '\\u0000' + probe.protocol) || null;
    return { ...probe, queue, key: targetKey(probe.tokenId, probe.model, probe.protocol), token: TOKENS.get(probe.tokenId) || null, phase: probe.owner === 'first' ? 'first' : 'active' };
  });
}
const TARGETS = targetList();
const TARGET_MAP = new Map(TARGETS.map((t) => [t.key, t]));
function firstMaxAttempts(){ return SNAPSHOT.settings.firstMaxAttempts; }
function accountBackoffFor(accountId, at){
  const b = SNAPSHOT.backoffs.find((x) => x.accountId === accountId);
  return b && Date.parse(b.nextAt) > at ? b : null;
}
function gateFor(siteId, at){
  const g = SNAPSHOT.gates.find((x) => x.origin === 'site:' + siteId);
  return g && Date.parse(g.nextAt) > at ? g : null;
}
function trafficFor(tokenId, model, protocol, at){
  const delay = Number(SNAPSHOT.settings.trafficDelayMinutes || 0);
  if (!delay) return null;
  const row = SNAPSHOT.traffic.find((x) => x.tokenId === tokenId && x.model === model);
  if (!row) return null;
  const until = Date.parse(row.lastSuccessAt) + delay * 60000;
  if (until <= at) return null;
  return { ...row, until, displayUntil: new Date(until).toISOString(), protocolMatches: row.protocol === protocol };
}
function firstSiteRate(siteId, at){
  const u = SNAPSHOT.siteUsage[String(siteId)] || { minuteUsed: 0, hourUsed: 0 };
  const s = SNAPSHOT.settings;
  const minute = u.minuteUsed >= s.firstSiteRatePerMinute;
  const hour = u.hourUsed >= s.firstSiteRatePerHour;
  return { ...u, minuteFull: minute, hourFull: hour, anyFull: minute || hour, minuteLimit: s.firstSiteRatePerMinute, hourLimit: s.firstSiteRatePerHour };
}
function activePassedDue(t, at){
  if (t.status !== 'passed') return false;
  if (!t.dueAt || Date.parse(t.dueAt) <= at) return true;
  if (t.validUntil) {
    const vh = validityHoursFor(t.tokenId) * 3600000;
    if (Date.parse(t.validUntil) - at < vh / 6) return true;
  }
  return false;
}
function isWorkDue(t, at){
  if (t.phase === 'first') return false;
  if (t.status === 'failed' || t.status === 'retry') return !t.nextAt || Date.parse(t.nextAt) <= at;
  if (t.status === 'passed') return activePassedDue(t, at);
  return false;
}
function trafficDelaysWork(t, at){
  if (t.phase !== 'active' || !isWorkDue(t, at)) return null;
  const traffic = trafficFor(t.tokenId, t.model, t.protocol, at);
  return traffic;
}
function trafficUpcoming(t, at){
  if (t.phase !== 'active' || isWorkDue(t, at)) return null;
  const traffic = trafficFor(t.tokenId, t.model, t.protocol, at);
  if (!traffic) return null;
  const rawDue = t.status === 'passed' ? (t.dueAt || t.nextAt) : t.nextAt;
  if (!rawDue) return null;
  const dueMs = Date.parse(rawDue);
  if (!(dueMs > at && dueMs < traffic.until)) return null;
  return { ...traffic, dueAt: new Date(dueMs).toISOString(), delayMs: traffic.until - dueMs };
}
function tokenOperational(t){
  const cfg = cfgByToken.get(t.tokenId) || {};
  return !!(t.token && t.token.enabled && t.token.siteEnabled && t.token.accountEnabled && cfg.enabled !== false && cfg.autoProbe !== false);
}
function stageOf(t, at){
  if (!tokenOperational(t)) return { code: 'disabled', phase: t.phase, label: '停用', short: '本地启停关闭 · 不参与调度', tone: 'muted' };
  if (t.phase === 'first') {
    if (t.queue?.status === 'pending') return { code: 'first-pending', phase: 'first', label: '待首探', short: '等待首次验证', tone: 'blue' };
    if (t.queue?.status === 'failed') return { code: 'first-retry', phase: 'first', label: '首探重试', short: '独立重试 · ' + (t.queue.attempts || 0) + '/' + firstMaxAttempts(), tone: 'amber' };
    return { code: 'first-ended', phase: 'first', label: '首探已结束', short: '等待移交后续探测', tone: 'muted' };
  }
  if (t.status === 'passed') return { code: 'active-passed', phase: 'active', label: activePassedDue(t, at) ? '复审到期' : '通过 · 待复审', short: '健康证据有效', tone: 'green' };
  if (t.status === 'retry') return { code: 'active-retry', phase: 'active', label: '传输退避', short: '结果不可用 · 保留候选', tone: 'amber' };
  if (t.status === 'failed' && t.failureClass === 'account') return { code: 'active-account', phase: 'active', label: '账号级受阻', short: '账号范围退避', tone: 'red' };
  if (t.status === 'failed' && t.failureClass === 'model') return { code: 'active-model', phase: 'active', label: '模型级失败', short: '仅这一个目标不可用', tone: 'red' };
  if (t.status === 'failed') return { code: 'active-failed', phase: 'active', label: '后续失败', short: '等待退避后重试', tone: 'red' };
  return { code: 'active-pending', phase: 'active', label: '待后续探测', short: '待下一轮调度', tone: 'muted' };
}
function whyOf(t, at){
  if (t.phase === 'first') {
    const q = t.queue;
    if (!tokenOperational(t)) return { code: 'disabled', label: '已停用', detail: '本地启停关闭，不参与任何探测；重启用后恢复本地参与', tone: 'muted', until: null };
    if (!q) return { code: 'first-queued', label: '等待进入首探队列', detail: '尚无首探队列行，等待目录/维护入队', tone: 'muted', until: null };
    if (q.expiresAt && Date.parse(q.expiresAt) <= at) return { code: 'first-expired', label: '首探队列行已过期', detail: '队列行超过 TTL；需等待维护重新入队', tone: 'danger', until: null };
    if (q.status === 'pending') {
      const rate = firstSiteRate(t.token.siteId, at);
      if (rate.anyFull) return { code: 'first-rate', label: '首探站点速率已满', detail: rate.hourFull ? '首探小时预算已满 ' + rate.hourUsed + '/' + rate.hourLimit + '；待窗口回落' : '首探分钟预算已满 ' + rate.minuteUsed + '/' + rate.minuteLimit + '；待窗口回落', tone: 'amber', until: null };
      return { code: 'first-next', label: '等待下一轮首探', detail: '首探每 ' + SNAPSHOT.settings.firstIntervalSeconds + ' 秒扫描；每 Key 每轮最多 1 件', tone: 'blue', until: null };
    }
    if (q.status === 'failed') {
      if ((q.attempts || 0) >= firstMaxAttempts()) return { code: 'first-exhausted', label: '尝试次数已用尽', detail: '已交回后续探测（owner=first 可能是下一次扫描前瞬间）', tone: 'muted', until: null };
      const until = q.nextAt ? Date.parse(q.nextAt) : null;
      if (until && until > at) return { code: 'first-backoff', label: '首探独立重试退避', detail: '失败后固定 ' + SNAPSHOT.settings.firstRetryDelayMinutes + ' 分钟再试；不写主动探测的账号退避/站点门', tone: 'amber', until: q.nextAt };
      const rate = firstSiteRate(t.token.siteId, at);
      if (rate.anyFull) return { code: 'first-rate', label: '首探站点速率已满', detail: '重试已到点，但首探自己的站点预算尚未回落', tone: 'amber', until: null };
      return { code: 'first-retry-ready', label: '已到重试时间', detail: '等待下一轮首探检查；每轮每 Key 最多 1 件', tone: 'blue', until: null };
    }
    return { code: 'first-ended', label: '首探已结束', detail: '队列已给出结论，等待或已经移交后续探测', tone: 'muted', until: null };
  }
  const ab = t.token ? accountBackoffFor(t.token.accountId, at) : null;
  const gate = t.token ? gateFor(t.token.siteId, at) : null;
  const traffic = trafficDelaysWork(t, at);
  const upcoming = trafficUpcoming(t, at);
  if (t.phase === 'active' && !tokenOperational(t)) return { code: 'disabled', label: '已停用', detail: '本地启停关闭，不参与任何探测；既有证据保留，重启用后下一轮恢复', tone: 'muted', until: null };
  if (t.status === 'passed') {
    if (traffic) return { code: 'traffic', label: '真实流量延后复审', detail: '该 (Key, 模型) 最近成功流量在 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟窗口内；manual 档不受此限制', tone: 'violet', until: traffic.displayUntil };
    if (activePassedDue(t, at)) return { code: 'review-due', label: '复审已到期', detail: '等待后续 worker 检查站点预算、闸门、租约；首探预算不影响', tone: 'blue', until: null };
    if (upcoming) return { code: 'traffic-upcoming', label: '即将被真实流量顺延', detail: '将于 ' + formatTime(upcoming.dueAt, false) + ' 到点，但仍在 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟流量窗口内；到点后预计顺延至 ' + formatTime(upcoming.displayUntil, false) + '（+' + Math.max(1, Math.round(upcoming.delayMs / 1000)) + '秒）', tone: 'violet', until: upcoming.displayUntil };
    return { code: 'review-wait', label: '证据有效 · 等待复审', detail: '下次复审时间到后再进入后续调度检查', tone: 'green', until: t.nextAt };
  }
  if (traffic) return { code: 'traffic', label: '真实流量延后探测', detail: '该 (Key, 模型) 最近成功流量在 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟窗口内；只跳过这一个模型，同一 Key 其它模型仍然排期', tone: 'violet', until: traffic.displayUntil };
  if (ab) return { code: 'backoff', label: '账号退避中', detail: '同账号所有主动探测暂停；不写站点门、不影响首探；原因 ' + ab.reason, tone: 'red', until: ab.nextAt };
  if (gate) return { code: 'gate', label: '站点闸门冷却中', detail: '传输类失败后的站点短退避；同站点后续探测一起等待', tone: 'amber', until: gate.nextAt };
  if (upcoming) return { code: 'traffic-upcoming', label: '即将被真实流量顺延', detail: '将于 ' + formatTime(upcoming.dueAt, false) + ' 到点，但仍在 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟流量窗口内；到点后预计顺延至 ' + formatTime(upcoming.displayUntil, false) + '（+' + Math.max(1, Math.round(upcoming.delayMs / 1000)) + '秒）', tone: 'violet', until: upcoming.displayUntil };
  if (t.nextAt && Date.parse(t.nextAt) > at) {
    const label = t.failureClass === 'transport' ? '传输退避中' : t.failureClass === 'account' ? '账号失败 · 等重试' : t.failureClass === 'model' ? '模型失败 · 等重试' : '退避等待';
    const detail = t.failureClass === 'transport' ? '阶梯 10 → 20 → 40 → 60 分钟（+≤10% 抖动），封顶 60 分钟' : t.failureClass === 'account' ? '账号级失败只在当前行退避；另有账号 backoff 时以账号窗口为准' : '仅这个 (Key, 模型, 协议) 的明确失败；不影响同 Key 其它模型';
    return { code: 'backoff-row', label, detail, tone: 'amber', until: t.nextAt };
  }
  return { code: 'queued-check', label: '已到下次时间 · 等调度检查', detail: '先看账号退避、站点闸门、同源速率与租约；到点不等于立即联网', tone: 'blue', until: null };
}
function effectiveWhy(t, at){ return whyOf(t, at); }
function phaseLabel(p){ return p === 'first' ? '首次探测' : '后续探测'; }
function decisionReasonLabel(reason){
  const map = { queue_empty: '队列无到期项', not_due: '未到下次时间', budget_rate: '主动同源速率已满', gate_cooldown: '站点闸门冷却中', backoff: '账号退避中', traffic_fresh: '真实流量窗口内', billing: '计费未确认', credential: '凭证不可用', first_rate_limited: '首探站点速率已满', first_daily_limit: '首探每日额度用尽', first_lease_held: '首探租约占用中', first_expired: '首探队列已过期', first_pending: '等待首次探测', passed: '探测通过', failed: '探测失败', retry: '待重试', disabled: '已停用' };
  return map[reason] || reason || '—';
}
function failureLabel(c){ return { account: '账号级', model: '模型级', transport: '传输级', none: '无失败', '': '—', null: '—', undefined: '—' }[c] || c; }
function tierLabel(t){ return { manual: '人工', recovery: '恢复', revalidation: '复审', discovery: '发现', bootstrap: '预热', first: '首探' }[t] || t || '—'; }
function protocolLabel(p){ return { chat: 'Chat', messages: 'Messages', responses: 'Responses', gemini: 'Gemini' }[p] || p; }
const TZ_FMT = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const TZ_ONLY = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function formatTime(value, withDate=true, withSec=true){
  if (!value) return '—';
  const d = new Date(value); if (Number.isNaN(d.getTime())) return '—';
  const parts = Object.fromEntries(TZ_FMT.formatToParts(d).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
  let out = withDate ? parts.month + '/' + parts.day + ' ' + parts.hour + ':' + parts.minute : parts.hour + ':' + parts.minute;
  if (withSec) out += ':' + parts.second;
  return out;
}
function formatDateTime(value){ return formatTime(value, true, true); }
function formatShort(value){ return formatTime(value, true, true); }
function countdown(value, at=nowMs()){
  if (!value) return '—';
  let ms = Date.parse(value) - at;
  const past = ms < 0; ms = Math.abs(ms);
  const s = Math.floor(ms/1000), d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60), sec = s%60;
  let out = d ? d+'天 '+h+'小时' : h ? h+'小时 '+m+'分' : m ? m+'分 '+String(sec).padStart(2,'0')+'秒' : sec+'秒';
  return past ? out+'前' : '还剩 '+out;
}
function countdownSpan(value){ if (!value) return '—'; return '<span class="js-countdown" data-until="' + escAttr(value) + '">' + countdown(value) + '</span>'; }
function escHtml(v){ return String(v ?? '').replace(/[&<>"']/g, (c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function escAttr(v){ return escHtml(v); }
function copyText(text){
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area=document.createElement('textarea'); area.value=text; area.style.position='fixed'; area.style.opacity='0'; document.body.appendChild(area); area.select();
  try { document.execCommand('copy'); } finally { area.remove(); }
  return Promise.resolve();
}
let toastTimer;
function toast(msg){ const el=document.getElementById('toast'); if(!el) return; el.textContent=msg; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),2600); }
function bindCommon(){
  document.querySelectorAll('[data-toast]').forEach((el)=>el.addEventListener('click',(ev)=>{ ev.preventDefault(); toast(el.getAttribute('data-toast')); }));
  const btn=document.getElementById('theme-toggle'); const root=document.documentElement;
  let saved='light'; try { saved=localStorage.getItem('mh.probe.mock.theme')||'light'; } catch(e) {}
  function apply(theme){
    root.dataset.theme = theme; btn.setAttribute('aria-pressed', theme==='dark'?'true':'false'); btn.setAttribute('aria-label', theme==='dark'?'切换到浅色主题':'切换到深色主题');
    btn.innerHTML='<svg class="ico" aria-hidden="true"><use href="#i-'+(theme==='dark'?'sun':'moon')+'"></use></svg><span>'+(theme==='dark'?'浅色':'深色')+'</span>';
    try { localStorage.setItem('mh.probe.mock.theme', theme); } catch(e) {}
  }
  if(saved==='dark') apply('dark');
  btn.addEventListener('click',()=>{ const next=root.dataset.theme==='dark'?'light':'dark'; apply(next); document.dispatchEvent(new CustomEvent('themechange',{detail:next})); });
  if(window.matchMedia){ const mq=window.matchMedia('(max-width:1180px)'); }
  setInterval(()=>{ document.querySelectorAll('.js-countdown').forEach((el)=>{ el.textContent=countdown(el.dataset.until); }); }, 1000);
  document.querySelectorAll('.copy-btn').forEach((el)=>el.addEventListener('click',(ev)=>{ ev.stopPropagation(); copyText(el.dataset.copy||'').then(()=>toast('已复制目标标识')); }));
}
`;

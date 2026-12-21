/*
 * ModelHarbor · 日志回填明细（设计评审原型）
 *
 * 三套方案共用同一份只读快照、同一个原生站点壳与明暗主题。
 * 所有交互只在浏览器内完成：不连接管理 API，不写任何业务状态。
 */
(() => {
  'use strict';

  const S = window.__SNAPSHOT__;
  const NOW = Date.parse(S.meta.capturedAt);
  const TZ = S.meta.timeZone || 'Asia/Shanghai';
  const OPTION = document.body.dataset.option || 'a';
  const PAGE_SIZE = 10;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const E = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const A = E;

  const ICONS = {
    deployment: '<rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><path d="M17 14v6M14 17h6"/><path d="M10 7h4M7 10v4"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M12 7.5h5M12 16.5h5"/>',
    users: '<circle cx="9" cy="8" r="3"/><path d="M3.5 20a5.5 5.5 0 0 1 11 0"/><path d="M16 5.5a3 3 0 0 1 0 5.8M17 14.2a5 5 0 0 1 3.5 4.8"/>',
    branch: '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10M8 17c5 0 8-1 8-7"/>',
    key: '<circle cx="7.5" cy="15.5" r="4"/><path d="m10.5 12.5 8-8M15 8l2 2M12.5 10.5l2 2"/>',
    file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8.5 13h7M8.5 17h5"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    dollar: '<circle cx="12" cy="12" r="9"/><path d="M16 8.5c-.8-.9-2-1.5-3.6-1.5-2 0-3.4 1.1-3.4 2.7 0 4 7 2.1 7 5.5 0 1.5-1.5 2.6-3.6 2.6-1.7 0-3.1-.6-4-1.8M12 5v14"/>',
    trend: '<path d="m3 17 6-6 4 4 8-9"/><path d="M15 6h6v6"/>',
    tags: '<path d="M20.5 13.5 12 22l-9-9V3h10z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
    bolt: '<path d="m13 2-9 13h7l-1 7 9-13h-7z"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1z"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    refresh: '<path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 8.2A7.5 7.5 0 0 1 19.5 12M4.5 12a7.5 7.5 0 0 0 13.4 3.8"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5 8.5 8.5 0 1 0 20.5 14.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    logout: '<path d="M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5M15 8l4 4-4 4M19 12H9"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 6 6 6-6 6"/>',
    chevronLeft: '<path d="m15 6-6 6 6 6"/>',
    alert: '<path d="M10.3 3.6 2.2 18a1.5 1.5 0 0 0 1.3 2.2h17a1.5 1.5 0 0 0 1.3-2.2L13.7 3.6a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
    check: '<path d="m5 12.5 4.2 4.2L19 7"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    arrowRight: '<path d="M4 12h16M14 6l6 6-6 6"/>',
    arrowLeft: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
    panelLeft: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
    spinner: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  };

  function icon(name, cls = '') {
    return `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;
  }

  const nf = new Intl.NumberFormat('zh-CN');
  const num = (value) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : nf.format(Number(value)));
  const dtfParts = (value, withDate = true, withSeconds = true) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: withSeconds ? '2-digit' : undefined, hourCycle: 'h23',
    }).formatToParts(d).reduce((out, p) => { out[p.type] = p.value; return out; }, {});
    if (withDate) return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}${withSeconds ? `:${parts.second}` : ''}`;
    return `${parts.hour}:${parts.minute}${withSeconds ? `:${parts.second}` : ''}`;
  };
  const fmtTime = (value) => dtfParts(value, false, true) || '—';
  const fmtTimeMs = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${fmtTime(value)}.${ms}`;
  };
  const fmtDateTime = (value) => dtfParts(value, true, true) || '—';
  const fmtStamp = (value) => {
    const full = dtfParts(value, true, true);
    return full ? full.replace(/^\d{4}-/, '') : '—';
  };
  const fmtDuration = (ms) => {
    if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
    const n = Number(ms);
    if (n < 1000) return `${Math.round(n)} ms`;
    if (n < 10_000) return `${(n / 1000).toFixed(2)} s`;
    return `${(n / 1000).toFixed(1)} s`;
  };
  const fmtGap = (ms) => {
    if (!Number.isFinite(ms)) return '—';
    const total = Math.max(0, Math.abs(ms));
    const seconds = Math.floor(total / 1000);
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} 小时 ${minutes % 60} 分钟`;
    const days = Math.floor(hours / 24);
    return `${days} 天 ${hours % 24} 小时`;
  };
  const agoText = (value) => {
    if (!value) return '从未读取';
    const ms = NOW - Date.parse(value);
    if (!Number.isFinite(ms)) return '—';
    return ms >= 0 ? `快照前 ${fmtGap(ms)}` : `快照后 ${fmtGap(ms)}`;
  };
  const overdueText = (value) => {
    if (!value) return '未排期';
    const ms = NOW - Date.parse(value);
    if (!Number.isFinite(ms)) return '—';
    return ms >= 0 ? `已逾期 ${fmtGap(ms)}` : `还有 ${fmtGap(ms)}`;
  };
  const shortId = (id, n = 8) => id ? `${String(id).slice(0, n)}` : '—';
  const scopeKey = (s) => `${s.accountId}|${s.model}|${s.day}`;
  const isSameScope = (event, scope) => event.accountId === scope.accountId && event.model === scope.model && event.day === scope.day;
  const eventScope = (event) => S.scopes.find((s) => isSameScope(event, s));
  const scopesByKey = new Map(S.scopes.map((s) => [scopeKey(s), s]));
  const eventsByScope = new Map();
  for (const e of S.events) {
    const k = scopeKey(e);
    if (!eventsByScope.has(k)) eventsByScope.set(k, []);
    eventsByScope.get(k).push(e);
  }
  const readsByScope = new Map();
  for (const r of S.reads) {
    const k = scopeKey(r);
    if (!readsByScope.has(k)) readsByScope.set(k, []);
    readsByScope.get(k).push(r);
  }
  const eventsFor = (scope) => eventsByScope.get(scopeKey(scope)) || [];
  const readsFor = (scope) => readsByScope.get(scopeKey(scope)) || [];
  const hitEventFor = (scope) => eventsFor(scope).find((e) => e.checkpointHit) || null;

  const RANK = { replay: 0, overdue: 1, never: 2, waiting: 3 };
  const sortedScopes = [...S.scopes].sort((a, b) => (RANK[a.status] - RANK[b.status]) || (b.readsInWindow - a.readsInWindow) || a.accountName.localeCompare(b.accountName, 'zh-CN') || a.model.localeCompare(b.model));
  const STATUS = {
    replay: { label: 'P2 反复回读', tone: 'danger' },
    overdue: { label: '到期未跑', tone: 'warn' },
    never: { label: '从未首读', tone: 'info' },
    waiting: { label: '等待排期', tone: 'neutral' },
  };
  const statusOf = (scope) => STATUS[scope.status] || { label: scope.lastError || '未知', tone: 'neutral' };
  const pill = (label, tone = 'neutral', dot = false, extra = '') => `<span class="bf-pill bf-${tone} ${extra}">${dot ? '<i class="bf-dot"></i>' : ''}${E(label)}</span>`;

  const defaultScope = S.scopes.find((s) => s.accountName === '折云-zf' && s.model === 'gpt-5.6-luna') || sortedScopes[0];
  const defaultEvent = S.events[0]?.readId || null;

  const state = {
    theme: readTheme(),
    siderCollapsed: false,
    a: { category: 'all', query: '', selected: scopeKey(defaultScope), listScroll: 0, comboOpen: false, comboActive: 0 },
    b: { category: 'all', query: '', page: 1, drawer: null, lastTrigger: null, tableScroll: 0 },
    c: { eventFilter: 'all', scope: 'all', query: '', selectedReadId: defaultEvent, listScroll: 0 },
  };

  function readTheme() {
    try { return window.localStorage.getItem('mh.backfill.mock.theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  }
  function setTheme(theme) {
    state.theme = theme;
    document.documentElement.dataset.theme = theme;
    try { window.localStorage.setItem('mh.backfill.mock.theme', theme); } catch { /* opaque file origin */ }
    syncThemeButton();
  }
  function syncThemeButton() {
    const btn = $('[data-action="theme"]');
    if (!btn) return;
    const dark = state.theme === 'dark';
    btn.innerHTML = icon(dark ? 'sun' : 'moon');
    btn.title = dark ? '切换到浅色' : '切换到深色';
    btn.setAttribute('aria-label', btn.title);
  }

  // ---------------------------------------------------------------- shell

  const NAV = [
    { title: '总览', items: [['运行概览', 'grid', '运行概览']] },
    { title: '上游', items: [['站点', 'server', '站点'], ['账号', 'users', '账号']] },
    { title: '分发', items: [['模型池与路由', 'branch', '模型池与路由'], ['分发 Key', 'key', '分发 Key']] },
    { title: '用量与费用', items: [['请求日志', 'file', '请求日志'], ['报表', 'chart', '报表'], ['金额与消费', 'dollar', '金额与消费'], ['盈亏分析', 'trend', '盈亏分析'], ['价格核查', 'tags', '价格核查'], ['缓存与复用', 'bolt', '缓存与复用']] },
    { title: '运行', items: [['探测与观测', 'target', '探测与观测', true]] },
    { title: '设置', items: [['全局设置', 'settings', '全局设置']] },
  ];

  function shellHtml() {
    const nav = NAV.map((group) => `
      <div class="nav-group">
        <div class="nav-group-title">${E(group.title)}</div>
        ${group.items.map(([label, ic, navName, active]) => `<button type="button" class="nav-item${active ? ' is-active' : ''}" data-nav="${E(navName)}" ${active ? 'aria-current="page"' : ''}>${icon(ic, 'nav-ic')}<span class="nav-label">${E(label)}</span></button>`).join('')}
      </div>`).join('');
    return `
    <a class="bf-skip" href="#page-root">跳到主要内容</a>
    <div class="app-shell">
      <aside class="app-sidebar" aria-label="主导航">
        <div class="brand">
          <span class="brand-mark">${icon('deployment', 'brand-ic')}</span>
          <div class="brand-copy">
            <div class="brand-name">ModelHarbor</div>
            <div class="brand-tagline">多上游模型网关</div>
          </div>
        </div>
        <div class="nav-scroll">${nav}</div>
      </aside>
      <div class="app-main">
        <header class="app-topbar">
          <div class="topbar-left">
            <button type="button" class="icon-btn" data-action="sider-toggle" title="收起侧栏" aria-label="收起侧栏">${icon('panelLeft')}</button>
            <span class="topbar-divider"></span>
            <nav class="breadcrumb" aria-label="面包屑">
              <button type="button" class="crumb-home" data-nav="运行概览" title="运行概览" aria-label="运行概览">${icon('grid')}</button>
              <span class="crumb-sep">/</span>
              <button type="button" class="crumb-link" data-nav="探测与观测">探测与观测</button>
              <span class="crumb-sep">/</span>
              <button type="button" class="crumb-link" data-nav="日志探针">日志探针</button>
              <span class="crumb-sep">/</span>
              <span class="crumb-current" aria-current="page">回填明细</span>
            </nav>
          </div>
          <div class="topbar-right">
            <span class="tz-tag">${icon('clock', 'sm')} Asia/Shanghai</span>
            <button type="button" class="top-utility top-search" data-action="global-search" title="全局搜索（原型占位）">${icon('search', 'sm')}<span>搜索</span></button>
            <button type="button" class="top-utility top-lang" data-action="language">简体中文 ${icon('chevronDown', 'xs')}</button>
            <button type="button" class="icon-btn" data-action="theme" title="切换到深色" aria-label="切换到深色">${icon('moon')}</button>
            <button type="button" class="icon-btn" data-action="logout" title="退出（原型占位）" aria-label="退出">${icon('logout')}</button>
          </div>
        </header>
        <main class="workspace" id="page-root" tabindex="-1"></main>
      </div>
    </div>
    <div id="bf-toast" class="bf-toast" role="status" aria-live="polite"></div>`;
  }

  // ------------------------------------------------------------ shared copy

  function globalSummaryText() {
    const f = S.overview.freshness;
    const t = S.overview.readTelemetry;
    return [
      '【ModelHarbor · 日志回填明细摘要】',
      `快照：${fmtDateTime(S.meta.capturedAt)}（${TZ}），只读`,
      `作用域：${num(S.stats.scopes)} 个；P2 反复回读 ${num(S.stats.replay)} 个；到期未跑 ${num(S.stats.overdue)} 个；从未首读 ${num(S.stats.never)} 个`,
      `待回写：${num(f.pendingRows)} 条；最久等待 ${num(f.oldestPendingMinutes)} 分钟；目标延迟 ${Math.round(f.targetDelaySeconds / 60)} 分钟；最近回写：—`,
      `近段读取事件：${num(S.stats.events)} 条已提交（P2 ${num(S.stats.p2Events)} 条，P1 命中检查点 ${num(S.stats.p1HitEvents)} 条），nextPage 全部仍为 2`,
      `读取遥测（24h）：${num(t.samples)} 次；失败 ${num(t.failures)} 次；P50 ${t.p50Ms} ms；P95 ${t.p95Ms} ms`,
      `账本缓存：${num(S.overview.ledger.rows)} 行；冲突 ${num(S.overview.ledger.conflicts)}；过期 ${num(S.overview.ledger.expired)}；与 pending 严格键可关联 ${num(S.overview.ledger.pendingKeyMatch)} 条`,
    ].join('\n');
  }

  function diagnosis(scope) {
    if (scope.paused) {
      return { kicker: '采集已暂停', title: '这个作用域当前不会自行回填', body: `paused=true${scope.pausedReason ? `，原因：${scope.pausedReason}` : ''}。需先恢复采集，游标才会继续变化。` };
    }
    if (scope.lastError) {
      return { kicker: '回填返回了明确错误', title: `最近一次提交记录了 ${scope.lastError}`, body: `这不是“读取失败 0”的绿色信号能覆盖的情况；先核对 lastError 与下一次重排时间。` };
    }
    if (scope.status === 'replay') {
      const offset = (scope.page - 1) * scope.pageSize;
      if (scope.emptyPage) {
        return {
          kicker: `卡在 P${scope.page} · 游标未前进`,
          title: `P${scope.page} 已越过末页，游标仍停在 P${scope.page}`,
          body: `总数 ${num(scope.total)} 小于 P${scope.page} 的起点（偏移 ${num(offset)}）。当前页读回 ${num(scope.latestRecords ?? 0)} 条；lookback=1 且本轮没有越过 tail（progressed=false），游标既不前进，也不结束本轮。`,
        };
      }
      return {
        kicker: `卡在 P${scope.page} · 游标未前进`,
        title: `P${scope.page} 读回 ${num(scope.latestRecords ?? scope.pageSize)} 条，仍没有越过 tail`,
        body: `上游总数是 ${num(scope.total)}；最近一次提交的 nextPage 仍是 P${scope.page}，checkpointHit=false。读回的行没有越过 tail（progressed=false），为避免 OFFSET 漂移，游标留在原页继续重读。`,
      };
    }
    if (scope.status === 'never') {
      return {
        kicker: '未首读 · 排队超时',
        title: scope.nextAt && Date.parse(scope.nextAt) <= NOW ? '从未首读，已经错过了计划时间' : '已排期，等待首次读取',
        body: `lastAt 为空、scanCount=0；nextAt 为 ${fmtDateTime(scope.nextAt)}（${overdueText(scope.nextAt)}）。它没有读取失败事件，只是还没有被执行到。`,
      };
    }
    if (scope.status === 'overdue') {
      return {
        kicker: '已读历史 · 再次排期未执行',
        title: '上次读取留下了游标，但下一轮没有跑起来',
        body: `lastAt=${fmtDateTime(scope.lastAt)}，nextAt=${fmtDateTime(scope.nextAt)}（${overdueText(scope.nextAt)}）。页读取失败为 0；更像是活动窗口被反复回读的 P2 任务占住，而不是读取报错。`,
      };
    }
    return {
      kicker: '等待下一轮',
      title: '当前游标在等待计划时间',
      body: `nextAt=${fmtDateTime(scope.nextAt)}；lastAt=${scope.lastAt ? fmtDateTime(scope.lastAt) : '—'}。当前没有需要解释的异常。`,
    };
  }

  function statusReason(scope) {
    if (scope.status === 'replay') return scope.emptyPage ? `空页 P${scope.page} · ${num(scope.commitsInWindow)} 次提交未推进` : `有 ${num(scope.latestRecords ?? scope.pageSize)} 行但未越过 tail`;
    if (scope.status === 'overdue') return `上次读取 ${fmtTime(scope.lastAt)} · ${overdueText(scope.nextAt)}`;
    if (scope.status === 'never') return `尚未读取 · ${overdueText(scope.nextAt)}`;
    return `下次读取 ${fmtDateTime(scope.nextAt)}`;
  }

  function cursorLane(scope, plain = false) {
    const defs = [
      { letter: 'H', label: plain ? '本轮最新' : '本轮 head', sub: '更晚 / 更新', cls: 'head', time: scope.headTime, id: scope.headId },
      { letter: 'C', label: plain ? '上轮确认点' : '旧检查点', sub: '本轮回看的命中目标', cls: 'checkpoint', time: scope.checkpointTime, id: scope.checkpointId },
      { letter: 'T', label: plain ? '已读到最旧' : '本轮 tail', sub: '推动页码前进的基准', cls: 'tail', time: scope.tailTime, id: scope.tailId },
    ].filter((d) => d.time && d.id);
    if (!defs.length) {
      return `<div class="bf-lane-empty">${icon('info', 'sm')} 尚未形成游标：这个作用域还没有首读。</div>`;
    }
    const grouped = new Map();
    for (const d of defs) {
      const key = `${d.time}|${d.id}`;
      if (!grouped.has(key)) grouped.set(key, { time: d.time, id: d.id, letters: [], cls: d.cls });
      grouped.get(key).letters.push(d.letter);
    }
    const stamps = [...grouped.values()].map((g) => Date.parse(g.time)).filter(Number.isFinite);
    const newest = Math.max(...stamps);
    const oldest = Math.min(...stamps);
    const posOf = (time) => {
      if (newest === oldest) return 50;
      return 6 + ((newest - Date.parse(time)) / (newest - oldest)) * 88;
    };
    const markers = [...grouped.values()].map((g) => {
      const long = g.letters.length > 1;
      return `<span class="bf-lane-marker ${g.cls}${long ? ' is-stacked' : ''}" style="left:${posOf(g.time)}%" title="${E(g.letters.map((x) => defs.find((d) => d.letter === x).label).join(' / '))} · ${E(fmtDateTime(g.time))} · #${E(g.id)}">${g.letters.join(' ')}</span>`;
    }).join('');
    const legend = defs.map((d) => `<div class="bf-lane-point ${d.cls}"><i>${d.letter}</i><div><span>${E(d.label)}</span><b class="bf-mono">${E(fmtStamp(d.time))} <small>#${E(d.id)}</small></b></div></div>`).join('');
    return `
      <div class="bf-lane-top"><span>较新</span><span class="bf-lane-rule"></span><span>较旧 · 上游倒序</span></div>
      <div class="bf-lane-track">
        <div class="bf-lane-line"></div>
        ${markers}
      </div>
      <div class="bf-lane-legend">${legend}</div>`;
  }

  function evidenceTiles(scope) {
    const t = S.overview.readTelemetry;
    const hits = hitEventFor(scope);
    return `
      <div class="bf-evidence-tile">
        <span>当前游标</span>
        <b>P${E(scope.page)}<em> / ${num(scope.pageSize)} 条每页</em></b>
        <small>total ${scope.total >= 0 ? num(scope.total) : '—'} · scanCount ${num(scope.scanCount)}</small>
      </div>
      <div class="bf-evidence-tile">
        <span>最近读回</span>
        <b>${scope.latestRecords === null || scope.latestRecords === undefined ? '—' : `${num(scope.latestRecords)} / ${num(scope.latestTotal ?? scope.total)} 条`}</b>
        <small>${scope.latestElapsedMs === null || scope.latestElapsedMs === undefined ? '没有落在这段事件窗的读取' : `${fmtDuration(scope.latestElapsedMs)} · ${E(shortId(scope.latestReadId, 8))}`}</small>
      </div>
      <div class="bf-evidence-tile ${scope.status === 'replay' ? 'is-danger' : ''}">
        <span>游标判定</span>
        <b class="bf-mono">nextPage ${num(scope.page)}${scope.status === 'replay' ? ' · 未推进' : ''}</b>
        <small>lookback=${scope.lookback ? '1' : '0'} · hit=${scope.checkpointHit ? 'true' : 'false'} · approx=${scope.approximate ? 'true' : 'false'}</small>
      </div>
      <div class="bf-evidence-tile">
        <span>最近读取</span>
        <b class="bf-mono">${fmtTime(scope.latestReadAt || scope.lastAt)}</b>
        <small>${scope.latestReadAt || scope.lastAt ? agoText(scope.latestReadAt || scope.lastAt) : '尚未读取'}${hits ? ' · 近段有 P1 命中' : ''}</small>
      </div>`;
  }

  function hitContext(scope) {
    const hit = hitEventFor(scope);
    if (!hit) return '';
    return `<div class="bf-hitnote">${icon('info', 'sm')}<div><b>怎么进入 lookback 的：</b>${E(fmtTimeMs(hit.time))} 在 P${hit.page} 读回 ${num(hit.records)} 条，命中旧检查点 <code>#${E(hit.checkpointId)}</code>，提交后 nextPage=P${hit.nextPage}、scanCount 仍为 ${num(hit.scanCount)}、approximate=false。之后进入 P2，最近提交的 checkpointHit 已变为 false。</div></div>`;
  }

  function readsBlock(scope, compact = false) {
    const items = eventsFor(scope);
    const aria = `最近页读取，${scope.model}，${scope.accountName}`;
    if (!items.length) {
      return `<div class="bf-empty bf-empty-small">${icon('file', 'sm')} 这段事件窗（${fmtTime(S.stats.eventWindowFrom)}–${fmtTime(S.stats.eventWindowTo)}）没有捕获到该作用域的页提交事件；只能看到上面的游标状态。</div>`;
    }
    const rows = items.map((r) => {
      const hit = r.checkpointHit;
      const verdict = `${hit ? (compact ? '命中检查点' : '命中旧检查点') : (r.nextPage === r.page ? (compact ? '未推进' : '未推进，留在原页') : `前进到 P${r.nextPage}`)}`;
      return `
        <details class="bf-read-item${hit ? ' is-hit' : ''}" data-read-id="${E(r.readId)}">
          <summary>
            <span class="bf-read-time bf-mono">${fmtTimeMs(r.time)}</span>
            <span class="bf-read-page">P${E(r.page)}</span>
            <span class="bf-read-count"><b>${num(r.records)}</b> / ${num(r.total)} 条</span>
            <span class="bf-read-ms bf-mono">${fmtDuration(r.elapsedMs)}</span>
            <span class="bf-read-verdict">${E(verdict)}</span>
            ${compact ? `<span class="bf-read-id bf-mono" title="readId ${E(r.readId)}">${E(shortId(r.readId, 8))}</span><span class="bf-read-next bf-mono" title="nextAt ${E(fmtDateTime(r.nextAt))}">${E(fmtTime(r.nextAt))}</span>` : ''}
            ${icon('chevronDown', 'bf-read-chevron')}
          </summary>
          <div class="bf-read-detail">
            <div><span>readId</span><code>${E(r.readId)}</code></div>
            <div><span>提交时间</span><code>${E(fmtDateTime(r.time))}</code></div>
            <div><span>页 / 每页 / 总数</span><code>P${E(r.page)} / ${num(r.pageSize)} / ${num(r.total)}</code></div>
            <div><span>nextPage / scanCount</span><code>P${E(r.nextPage)} / ${num(r.scanCount)}</code></div>
            <div><span>checkpointHit</span><code>${r.checkpointHit ? 'true' : 'false'}</code></div>
            <div><span>checkpoint</span><code>${E(fmtTime(r.checkpointTime || ''))} · #${E(r.checkpointId || '—')}</code></div>
            <div><span>approximate / lastError</span><code>${r.approximate ? 'true' : 'false'} / ${E(r.lastError || '—')}</code></div>
            <div><span>nextAt</span><code>${E(fmtDateTime(r.nextAt))}</code></div>
          </div>
        </details>`;
    }).join('');
    return `
      ${compact ? '' : `<div class="bf-read-caption"><span>${icon('file', 'sm')} 事件窗 ${fmtTime(S.stats.eventWindowFrom)}–${fmtTime(S.stats.eventWindowTo)} · 已捕获 ${num(items.length)} 条页提交</span><span class="bf-muted">点开任意一行看原始字段</span></div>`}
      ${compact ? `<div class="bf-a-read-cols" aria-hidden="true"><span>时间</span><span>页</span><span>读回 / 总数</span><span>耗时</span><span>结果</span><span>readId</span><span>nextAt</span><span></span></div>` : ''}
      <div class="bf-read-list" data-scroll-key="reads-${E(scopeKey(scope))}" aria-label="${E(aria)}">${rows}</div>`;
  }

  function scopeDetailHtml(scope, { header = true } = {}) {
    const d = diagnosis(scope);
    const meta = statusOf(scope);
    return `
      ${header ? `<div class="bf-detail-head">
        <div class="bf-detail-title">
          <div class="bf-eyebrow">作用域 · ${E(scope.day)}</div>
          <h2>${E(scope.model)}</h2>
          <p>${E(scope.accountName)} <span>·</span> ${E(scope.siteName)} <span>·</span> account #${E(scope.accountId)}</p>
        </div>
        ${pill(meta.label, meta.tone, true)}
      </div>` : ''}
      <div class="bf-diagnosis ${meta.tone}">
        <span class="bf-diagnosis-icon">${icon('alert')}</span>
        <div><div class="bf-kicker">${E(d.kicker)}</div><h3>${E(d.title)}</h3><p>${E(d.body)}</p></div>
      </div>
      ${hitContext(scope)}
      <div class="bf-block">
        <div class="bf-block-head"><h4>游标证据</h4><span>${scope.lookback ? 'lookback=1 · 正在回看' : '本轮游标位置'}</span></div>
        ${cursorLane(scope)}
      </div>
      <div class="bf-evidence-grid">${evidenceTiles(scope)}</div>
      <div class="bf-block bf-block-reads">
        <div class="bf-block-head"><h4>最近页读取</h4><span>nextPage 是否变化，比“读取成功”更能说明问题</span></div>
        ${readsBlock(scope)}
      </div>`;
  }

  // -------------------------------------------------------------- option A

  function scopeRowA(s) {
    const meta = statusOf(s);
    const selected = state.a.selected === scopeKey(s);
    return `<button type="button" class="bf-scope-row${selected ? ' is-selected' : ''}" data-select-scope="${E(scopeKey(s))}" role="option" aria-selected="${selected}">
      <span class="bf-scope-row-top"><b>${E(s.model)}</b>${pill(meta.label, meta.tone, true)}</span>
      <span class="bf-scope-row-sub">${E(s.accountName)} · ${E(s.siteName)}</span>
      <span class="bf-scope-row-meta"><span class="bf-mono">P${E(s.page)} · ${num(s.latestRecords ?? 0)}/${s.total >= 0 ? num(s.total) : '—'}</span><i>·</i><span>${s.readsInWindow ? `${num(s.readsInWindow)} 次读` : (s.lastAt ? `上次 ${fmtTime(s.lastAt)}` : '未首读')}</span><time class="bf-mono">${fmtTime(s.latestReadAt || s.nextAt)}</time></span>
    </button>`;
  }

  function filteredScopesA() {
    const q = state.a.query.trim().toLowerCase();
    return sortedScopes.filter((s) => (state.a.category === 'all' || s.status === state.a.category) && (!q || `${s.model} ${s.accountName} ${s.siteName} ${s.day} ${s.accountName} · ${s.model}`.toLowerCase().includes(q)));
  }

  function keepSelectedVisibleA() {
    const visible = filteredScopesA();
    if (visible.length && !visible.some((s) => scopeKey(s) === state.a.selected)) state.a.selected = scopeKey(visible[0]);
  }

  function aOptionLabel(scope) {
    return `${scope.accountName} · ${scope.model}`;
  }

  function aOptionsHtml(list) {
    const active = Math.min(Math.max(0, state.a.comboActive), Math.max(0, list.length - 1));
    state.a.comboActive = active;
    if (!list.length) {
      return `<div class="bf-a-options" id="bf-a-options">
        <div class="bf-combo-head"><span>直接选择作用域</span><span>没有匹配项</span></div>
        <div class="bf-combo-list" id="bf-a-options-list" role="listbox" aria-label="直接选择作用域">
          <div class="bf-combo-empty"><b>没有匹配的作用域</b><span>保留当前输入，可按关键词手动筛选；清空后即可重新选择。</span></div>
        </div>
        <div class="bf-combo-foot">${icon('info', 'xs')} 输入框仍可手动输入，不必从列表里选</div>
      </div>`;
    }
    const options = list.map((s, index) => {
      const meta = statusOf(s);
      const selected = state.a.selected === scopeKey(s);
      return `<button type="button" class="bf-combo-option${index === active ? ' is-active' : ''}" id="bf-a-opt-${index}" data-pick-scope="${E(scopeKey(s))}" role="option" aria-selected="${selected}" tabindex="-1">
        <span class="bf-option-main"><b>${E(s.model)}</b><small>${E(s.accountName)} · ${E(s.siteName)}</small></span>
        <span class="bf-option-side">${pill(meta.label, meta.tone, true)}<small>${s.readsInWindow ? `${num(s.readsInWindow)} 次读` : (s.lastAt ? `上次 ${fmtTime(s.lastAt)}` : '未首读')}</small></span>
      </button>`;
    }).join('');
    return `<div class="bf-a-options" id="bf-a-options">
      <div class="bf-combo-head"><span>直接选择作用域</span><span>${num(list.length)} 个结果</span></div>
      <div class="bf-combo-list" id="bf-a-options-list" role="listbox" aria-label="直接选择作用域">${options}</div>
      <div class="bf-combo-foot">${icon('info', 'xs')} 输入模型、账号也能手动筛选；↑ ↓ 选择，Enter 确认</div>
    </div>`;
  }

  function syncAComboDom() {
    if (OPTION !== 'a') return;
    const combo = $('#bf-a-combo');
    if (!combo) return;
    combo.classList.toggle('is-open', state.a.comboOpen);
    const input = $('#bf-a-search');
    const toggle = $('[data-action="a-toggle-options"]');
    const options = $$('#bf-a-options-list [role="option"]');
    const active = options[Math.min(Math.max(0, state.a.comboActive), Math.max(0, options.length - 1))];
    if (input) {
      input.setAttribute('aria-expanded', String(state.a.comboOpen));
      if (state.a.comboOpen && active) input.setAttribute('aria-activedescendant', active.id);
      else input.removeAttribute('aria-activedescendant');
    }
    if (toggle) toggle.setAttribute('aria-expanded', String(state.a.comboOpen));
    options.forEach((opt, index) => opt.classList.toggle('is-active', index === state.a.comboActive));
  }

  function setAComboActive(index) {
    const options = $$('#bf-a-options-list [role="option"]');
    if (!options.length) return;
    const next = Math.max(0, Math.min(index, options.length - 1));
    state.a.comboActive = next;
    options.forEach((opt, i) => opt.classList.toggle('is-active', i === next));
    const input = $('#bf-a-search');
    if (input) input.setAttribute('aria-activedescendant', options[next].id);
    options[next].scrollIntoView({ block: 'nearest' });
  }

  function pickAScope(key) {
    const scope = scopesByKey.get(key);
    if (!scope) return;
    state.a.selected = key;
    state.a.query = aOptionLabel(scope);
    state.a.comboOpen = false;
    state.a.comboActive = 0;
    state.a.listScroll = 0;
    renderPage();
    const input = $('#bf-a-search');
    if (input) {
      input.focus({ preventScroll: true });
      try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* type=search */ }
    }
  }

  function readEnoughForA(scope) {
    const hit = hitEventFor(scope);
    return hit ? `它是 ${fmtTimeMs(hit.time)} 在 P${hit.page} 命中旧检查点 #${hit.checkpointId} 后进入回看的：当时读回 ${num(hit.records)} 条，下一页被设为 P2。之后每次读 P2 都是 checkpointHit=false，回看没有结束。` : '';
  }

  function causeForA(scope) {
    const tone = statusOf(scope).tone;
    if (scope.paused) {
      return {
        tone: 'warn', kicker: '直接原因 · 采集已暂停',
        title: '采集先被暂停了，这个作用域不会自己继续。',
        body: `快照里 paused=true${scope.pausedReason ? `，原因是 ${scope.pausedReason}` : ''}。在恢复采集前，它不会再去读取用量日志。`,
        steps: [], conclusion: '这不是接口报错；是采集被暂停，恢复后才会继续。', history: '',
      };
    }
    if (scope.lastError) {
      return {
        tone: 'danger', kicker: '直接原因 · 读取返回了错误',
        title: '上一轮读日志时明确报错了，本轮被暂时退避。',
        body: `系统记录了 lastError=${scope.lastError}，会把下一次读取往后推。它和“读取成功但游标不前进”的 P2 空转不是同一种问题。`,
        steps: [], conclusion: `要先解决 ${scope.lastError} 对应的读取问题，再谈回填。`, history: '',
      };
    }
    if (scope.status === 'replay') {
      const offset = (scope.page - 1) * scope.pageSize;
      const page = `P${scope.page}`;
      if (scope.emptyPage) {
        return {
          tone: 'danger', kicker: `直接原因 · 卡在 ${page}`,
          title: `${page} 是空页，回看却一直等不到更旧的数据。`,
          body: `当天总数只有 ${num(scope.total)} 条，每页 ${num(scope.pageSize)} 条——${page} 从第 ${num(offset + 1)} 条开始，本来就没有数据。命中旧检查点后，系统还要再读一页更旧数据来“回看”；${page} 读回 ${num(scope.latestRecords ?? 0)} 条，等不到，页码就被留在 ${page}。`,
          steps: [
            { title: `${page} 没有数据`, detail: `total ${num(scope.total)} < ${page} 起点（偏移 ${num(offset)}）` },
            { title: '回看要越过最旧位置', detail: `lookback=1，tail 在 ${fmtTime(scope.tailTime)} · #${scope.tailId}` },
            { title: `等不到，就留在 ${page}`, detail: `nextPage=${scope.page}，checkpointHit=false，下轮重读` },
          ],
          conclusion: '不是读取失败，也不是日志没拉到；是回看永远等不到更旧数据，游标走不出去。',
          history: readEnoughForA(scope),
        };
      }
      return {
        tone: 'danger', kicker: `直接原因 · 卡在 ${page}`,
        title: `${page} 每次能读回 ${num(scope.latestRecords ?? scope.pageSize)} 条，回看还是过不去。`,
        body: `当天总数 ${num(scope.total)} 条，${page} 能读到 ${num(scope.latestRecords ?? scope.pageSize)} 条。但回看要的是比 tail（本轮已扫到的最旧位置）更旧的行；这些行都比 tail 新，不算前进，页码就留在 ${page}。`,
        steps: [
          { title: `${page} 有数据，但都不够旧`, detail: `total ${num(scope.total)}；读回 ${num(scope.latestRecords ?? scope.pageSize)} 条，都晚于 tail` },
          { title: '回看要越过最旧位置', detail: `lookback=1，tail 在 ${fmtTime(scope.tailTime)} · #${scope.tailId}` },
          { title: `过不去，就留在 ${page}`, detail: `nextPage=${scope.page}，checkpointHit=false，下轮重读` },
        ],
        conclusion: '不是读取失败，也不是日志没拉到；是回看永远等不到更旧数据，游标走不出去。',
        history: readEnoughForA(scope),
      };
    }
    if (scope.status === 'never') {
      const late = scope.nextAt && Date.parse(scope.nextAt) <= NOW;
      return {
        tone: 'info', kicker: '直接原因 · 还没轮到它',
        title: late ? '还没首读：不是失败，是还没轮到它。' : '已排期，等待首次读取。',
        body: late
          ? `它在快照里从未读取（lastAt 为空），nextAt ${fmtDateTime(scope.nextAt)} 已经逾期 ${fmtGap(NOW - Date.parse(scope.nextAt))}。P2 回读任务长期排在调度前面，普通任务还没轮到。`
          : `nextAt 是 ${fmtDateTime(scope.nextAt)}，还没到；lastAt 为空，只是首次读取尚未发生。`,
        steps: [
          { title: '从未读取', detail: 'lastAt 为空，scanCount=0' },
          { title: late ? '排期早就过了' : '下一轮还没到', detail: `nextAt ${fmtDateTime(scope.nextAt)} · ${overdueText(scope.nextAt)}` },
          { title: '没有失败记录', detail: '8 个 P2 回读任务占着高优先级，普通任务在等' },
        ],
        conclusion: '所以它没有新账可回写，不是请求失败，而是读取任务没被调度到。',
        history: '',
      };
    }
    if (scope.status === 'overdue') {
      return {
        tone: 'warn', kicker: '直接原因 · 没被继续调度',
        title: '上次读过，但后面再也没轮到。',
        body: `上次读取停在 ${fmtDateTime(scope.lastAt)}，此后快照里没有新的页读取；nextAt ${fmtDateTime(scope.nextAt)} 已经逾期 ${fmtGap(NOW - Date.parse(scope.nextAt))}，lastError 却是空。不是报错，是调度没有给它新的执行窗口。`,
        steps: [
          { title: '上次读取停在', detail: `${fmtDateTime(scope.lastAt)} · scanCount ${num(scope.scanCount)}` },
          { title: '下一次排期早过了', detail: `nextAt ${fmtDateTime(scope.nextAt)} · ${overdueText(scope.nextAt)}` },
          { title: '没有失败记录', detail: '这次快照没有新的 page_committed 事件' },
        ],
        conclusion: '所以问题不是接口报错，是它没被继续调度；8 个 P2 回读任务长期占着优先级和账号门。',
        history: '',
      };
    }
    return {
      tone: tone === 'neutral' ? 'info' : tone, kicker: '当前状态',
      title: '等待下一轮排期，目前没有异常。',
      body: `nextAt ${fmtDateTime(scope.nextAt)}；上次读取 ${scope.lastAt ? fmtDateTime(scope.lastAt) : '—'}。`,
      steps: [], conclusion: '这次快照里没有需要解释的阻塞。', history: '',
    };
  }

  function aCauseHtml(scope) {
    const c = causeForA(scope);
    const steps = c.steps.length
      ? `<div class="bf-cause-chain">${c.steps.map((step, index) => `${index ? `<span class="bf-cause-arrow">${icon('arrowRight', 'xs')}</span>` : ''}<div class="bf-cause-step"><i>${index + 1}</i><div><b>${E(step.title)}</b><small>${E(step.detail)}</small></div></div>`).join('')}</div>`
      : '';
    return `<section class="bf-cause-card ${E(c.tone)}" aria-label="原因说明">
      <div class="bf-cause-head"><div><div class="bf-kicker">${E(c.kicker)}</div><h3>${E(c.title)}</h3></div></div>
      <p class="bf-cause-body">${E(c.body)}</p>
      ${steps}
      <div class="bf-cause-conclusion">${icon('info', 'sm')}<span>${E(c.conclusion)}</span></div>
      ${c.history ? `<div class="bf-cause-history">${icon('clock', 'xs')}<span>${E(c.history)}</span></div>` : ''}
    </section>`;
  }

  function aReadSummary(scope) {
    const le = eventsFor(scope)[0] || null;
    if (!le) {
      return `<aside class="bf-a-now is-quiet" aria-label="最近读取结果">
        <div class="bf-now-head"><span>最近一次读取</span><span class="bf-mono">${fmtTime(scope.lastAt)}</span></div>
        <p class="bf-now-none">${scope.lastAt ? '这段事件窗没有捕获到它的页读取明细。' : '这个作用域还没有读取过。'}</p>
        <div class="bf-now-raw">nextAt ${fmtDateTime(scope.nextAt)} · scanCount ${num(scope.scanCount)}</div>
      </aside>`;
    }
    const advanced = le.nextPage > le.page;
    return `<aside class="bf-a-now" aria-label="最近一次读取的结果">
      <div class="bf-now-head"><span>最近一次读取</span><span class="bf-mono">${fmtTimeMs(le.time)}</span></div>
      <div class="bf-now-top">
        <div><b>${num(le.records)}<small>条读回</small></b><span>total ${num(le.total)}</span></div>
        <div><b>${fmtDuration(le.elapsedMs)}</b><span>耗时 · committed</span></div>
      </div>
      <div class="bf-now-answer">
        <div><span>读完去了哪一页</span><b class="${advanced ? '' : 'is-bad'}">${advanced ? `前进到 P${le.nextPage}` : `仍停在 P${le.page}`}</b></div>
        <div><span>检查点</span><b>${le.checkpointHit ? '命中' : '没命中'}</b></div>
      </div>
      <div class="bf-now-raw">nextPage ${le.nextPage} · lookback ${scope.lookback ? 1 : 0} · checkpointHit ${le.checkpointHit ? 'true' : 'false'}</div>
    </aside>`;
  }

  function aDetailHtml(scope) {
    const meta = statusOf(scope);
    const eventCount = eventsFor(scope).length;
    const laneStatus = scope.lookback
      ? `回看还没结束：还在等比 tail 更旧的一行，所以 nextPage 一直是 P${scope.page}。`
      : scope.status === 'never'
        ? '还没首读，所以还没有形成游标。'
        : scope.status === 'overdue'
          ? '上次读取之后没有新读取，游标停在原处。'
          : '当前没有阻塞，等待下一轮排期。';
    return `<div class="bf-detail-head bf-a-detail-head">
        <div class="bf-detail-title"><div class="bf-eyebrow">${E(scope.accountName)} · ${E(scope.siteName)} · ${E(scope.day)}</div><h2>${E(scope.model)}</h2></div>
        <div class="bf-a-head-right">${pill(meta.label, meta.tone, true)}<span class="bf-snapshot">${icon('clock', 'xs')} 最近读取 ${fmtTime(scope.latestReadAt || scope.lastAt)}</span></div>
      </div>
      <div class="bf-a-detail-body">
        ${aCauseHtml(scope)}
        <div class="bf-a-evidence">
          <div class="bf-a-cursor"><div class="bf-block-head"><h4>游标走到哪了</h4><span>从新到旧 · 回看要越过 tail</span></div>${cursorLane(scope, true)}<div class="bf-lane-status">${icon('info', 'sm')}<span>${E(laneStatus)}</span></div></div>
          ${aReadSummary(scope)}
        </div>
        <div class="bf-a-reads">
          <div class="bf-block-head"><h4>最近页读取</h4><span>${eventCount ? `${num(eventCount)} 条提交 · 点开任意一行看原始字段` : '点开任意一行看原始字段'}</span></div>
          ${readsBlock(scope, true)}
        </div>
      </div>`;
  }

  function pageA() {
    const f = S.overview.freshness;
    const t = S.overview.readTelemetry;
    const list = filteredScopesA();
    const selected = scopesByKey.get(state.a.selected) || sortedScopes[0];
    const chips = [
      ['all', '全部', S.stats.scopes], ['replay', 'P2 复读', S.stats.replay], ['overdue', '到期未跑', S.stats.overdue], ['never', '从未首读', S.stats.never],
    ].map(([key, label, count]) => `<button type="button" class="bf-chip${state.a.category === key ? ' is-active' : ''}" data-a-category="${key}" aria-pressed="${state.a.category === key}">${E(label)}<b>${num(count)}</b></button>`).join('');
    const activeCombo = Math.min(Math.max(0, state.a.comboActive), Math.max(0, list.length - 1));
    state.a.comboActive = activeCombo;
    const optionsHtml = aOptionsHtml(list);
    return `
      <div class="bf-page bf-a">
        <header class="bf-head">
          <div><div class="bf-title-row"><h1>回填明细</h1><span class="bf-review-tag">评审稿 · 方案 01 / 分段调查台</span></div><p class="bf-subtitle">为什么回填没动？左边选作用域，右边直接给出原因；参数只作为证据。</p></div>
          <div class="bf-head-actions">
            <button type="button" class="bf-btn" data-action="refresh">${icon('refresh', 'sm')}刷新快照</button>
            <button type="button" class="bf-btn bf-btn-primary" data-action="copy-scope">${icon('copy', 'sm')}复制当前摘要</button>
          </div>
        </header>

        <section class="bf-alert bf-alert-danger bf-a-alert" aria-label="回填总体判定">
          <span class="bf-alert-icon">${icon('alert')}</span>
          <div class="bf-alert-main"><div class="bf-kicker">直接原因 · 快照判定</div><h2>P2 空转占住读取窗口，待回写被一起拖住。</h2><p><b>${num(S.stats.replay)}</b> 个作用域卡在 P2：6 个去回看空页，另 2 个也越不过 tail，却一直被算作“进行中”并优先占用读取。结果 <b>${num(S.stats.overdue + S.stats.never)}</b> 个普通作用域逾期，<b>${num(f.pendingRows)}</b> 条待回写拿不到新读取；读取失败仍是 <b>${num(t.failures)}</b>。</p></div>
          <div class="bf-alert-side">${pill('需排查', 'danger', true)}<span class="bf-snapshot">${icon('clock', 'xs')} API ${fmtTime(S.meta.capturedAt)}</span></div>
        </section>

        <section class="bf-kpis" aria-label="总体指标">
          <div class="bf-kpi warn"><div class="bf-kpi-label">待回写</div><div class="bf-kpi-value">${num(f.pendingRows)}<small>条</small></div><div class="bf-kpi-sub">最久 ${num(f.oldestPendingMinutes)} 分钟 · 目标 ${Math.round(f.targetDelaySeconds / 60)} 分钟</div></div>
          <div class="bf-kpi danger"><div class="bf-kpi-label">P2 反复回读</div><div class="bf-kpi-value">${num(S.stats.replay)}<small>/ ${num(S.stats.scopes)} 作用域</small></div><div class="bf-kpi-sub">近段 ${num(S.stats.events)} 条提交的 nextPage 都是 2</div></div>
          <div class="bf-kpi ok"><div class="bf-kpi-label">读取失败</div><div class="bf-kpi-value">${num(t.failures)}<small>/ ${num(t.samples)} 次</small></div><div class="bf-kpi-sub">P95 ${num(t.p95Ms)} ms · 均值 ${num(t.avgMs)} ms</div></div>
          <div class="bf-kpi neutral"><div class="bf-kpi-label">回写事件 · 24h</div><div class="bf-kpi-value">${num(S.stats.matched24h)}<small>条</small></div><div class="bf-kpi-sub">最近回写 — · 严格键可关联 ${num(S.overview.ledger.pendingKeyMatch)} / ${num(S.overview.ledger.rows)}</div></div>
        </section>

        <div class="bf-a-workbench">
          <aside class="bf-card bf-scope-pane" aria-label="作用域列表">
            <div class="bf-pane-head"><div><h3>作用域队列</h3><p>可输入筛选，也可从下拉直接选</p></div><span class="bf-count">${num(S.stats.scopes)}</span></div>
            <div class="bf-chips" role="group" aria-label="按状态筛选">${chips}</div>
            <div class="bf-a-combo${state.a.comboOpen ? ' is-open' : ''}" id="bf-a-combo">
              <div class="bf-combo-field">
                <span class="bf-combo-icon">${icon('search', 'sm')}</span>
                <input id="bf-a-search" data-bind="a.query" type="text" role="combobox" aria-label="搜索或直接选择作用域" aria-expanded="${state.a.comboOpen}" aria-controls="bf-a-options-list" aria-autocomplete="list" ${state.a.comboOpen && list.length ? `aria-activedescendant="bf-a-opt-${activeCombo}"` : ''} value="${A(state.a.query)}" autocomplete="off" placeholder="输入筛选，或点右侧选择">
                ${state.a.query ? `<button type="button" class="bf-combo-clear" data-action="a-clear-query" aria-label="清空筛选" title="清空筛选">${icon('x', 'xs')}</button>` : ''}
                <button type="button" class="bf-combo-toggle" data-action="a-toggle-options" aria-label="展开可选作用域" aria-expanded="${state.a.comboOpen}" title="直接选择作用域">${icon('chevronDown', 'sm')}</button>
              </div>
              ${optionsHtml}
            </div>
            <div class="bf-list-caption"><span>显示 ${num(list.length)} / ${num(S.stats.scopes)}</span><span>状态 · 游标 · 最近读</span></div>
            <div class="bf-scope-list" id="bf-a-list" role="listbox" aria-label="筛选后的作用域" data-scroll-key="a-list">
              ${list.length ? list.map(scopeRowA).join('') : `<div class="bf-empty">${icon('search')}<b>没有匹配的作用域</b><span>换一个状态或搜索词试试。</span></div>`}
            </div>
          </aside>
          <section class="bf-card bf-detail-pane bf-a-detail" aria-label="选中作用域的原因与证据" aria-live="polite">
            ${selected ? aDetailHtml(selected) : `<div class="bf-empty">${icon('info')}<b>请选择一个作用域</b></div>`}
          </section>
        </div>
        <div class="bf-page-foot"><span>${icon('database', 'xs')} 只读快照：API ${fmtDateTime(S.meta.capturedAt)} · DB ${fmtDateTime(S.meta.databaseSnapshotAt)}</span><span>读取成功 ≠ 游标前进 · 逐页证据来自 billing.page_committed</span></div>
      </div>`;
  }

  // -------------------------------------------------------------- option B

  const EVENT_SCOPES = [...new Set(S.events.map(scopeKey))]
    .map((key) => ({ key, scope: scopesByKey.get(key), count: eventsByScope.get(key)?.length || 0 }))
    .filter((x) => x.scope)
    .sort((a, b) => b.count - a.count || a.scope.model.localeCompare(b.scope.model));

  function filteredScopesB() {
    const q = state.b.query.trim().toLowerCase();
    return sortedScopes.filter((s) => (state.b.category === 'all' || s.status === state.b.category) && (!q || `${s.model} ${s.accountName} ${s.siteName} ${s.day}`.toLowerCase().includes(q)));
  }

  function pageB() {
    const f = S.overview.freshness;
    const t = S.overview.readTelemetry;
    const all = filteredScopesB();
    const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    const page = Math.min(Math.max(1, state.b.page), pages);
    const paged = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const chips = [
      ['all', '全部', S.stats.scopes], ['replay', 'P2 复读', S.stats.replay], ['overdue', '到期未跑', S.stats.overdue], ['never', '从未首读', S.stats.never],
    ].map(([key, label, count]) => `<button type="button" class="bf-chip${state.b.category === key ? ' is-active' : ''}" data-b-category="${key}" aria-pressed="${state.b.category === key}">${E(label)}<b>${num(count)}</b></button>`).join('');
    const rows = paged.map((s) => {
      const meta = statusOf(s);
      const isReplay = s.status === 'replay';
      const evidence = isReplay
        ? `<b>${num(s.latestRecords ?? 0)} / ${num(s.total)} 条</b><span> · P${E(s.page)} → P${E(s.page)}</span><small>${num(s.commitsInWindow)} 次提交 · checkpointHit=${s.checkpointHit ? 'true' : 'false'}</small>`
        : s.status === 'never'
          ? `<b>尚未读取</b><small>nextAt ${fmtTime(s.nextAt)} · ${overdueText(s.nextAt)}</small>`
          : `<b>${overdueText(s.nextAt)}</b><small>上次读取 ${fmtTime(s.lastAt)} · nextAt ${fmtTime(s.nextAt)}</small>`;
      return `<tr data-open-scope="${E(scopeKey(s))}" tabindex="0" role="button" aria-label="查看 ${E(s.model)} 的作用域证据">
        <td><div class="bf-cell-scope"><b>${E(s.model)}</b><span>${E(s.accountName)} · ${E(s.siteName)}</span></div></td>
        <td><span class="bf-mono bf-cursor-chip${isReplay ? ' is-warn' : ''}">P${E(s.page)} / ${num(s.pageSize)}</span><small class="bf-cell-note">total ${s.total >= 0 ? num(s.total) : '—'}</small></td>
        <td>${pill(meta.label, meta.tone, true)}<small class="bf-cell-note">${s.scanCount ? `scanCount ${num(s.scanCount)}` : 'scanCount 0'}</small></td>
        <td><span class="bf-mono">${fmtTime(s.latestReadAt || s.lastAt)}</span><small class="bf-cell-note">${s.latestReadAt || s.lastAt ? agoText(s.latestReadAt || s.lastAt) : '从未读取'}</small></td>
        <td><div class="bf-cell-evidence">${evidence}</div></td>
        <td><span class="bf-row-arrow">${icon('chevronRight', 'sm')}</span></td>
      </tr>`;
    }).join('');
    const drawerScope = state.b.drawer ? scopesByKey.get(state.b.drawer) : null;
    const hint = selectedHint(all.length, page, paged.length);
    return `
      <div class="bf-page bf-b">
        <header class="bf-head">
          <div><div class="bf-title-row"><h1>回填明细</h1><span class="bf-review-tag">评审稿 · 方案 02 / 链路诊断板</span></div><p class="bf-subtitle">先看哪一段停了，再点开某个作用域查游标。读取正常，不代表回填在前进。</p></div>
          <div class="bf-head-actions">
            <button type="button" class="bf-btn" data-action="refresh">${icon('refresh', 'sm')}刷新快照</button>
            <button type="button" class="bf-btn bf-btn-primary" data-action="copy-summary">${icon('copy', 'sm')}复制快照摘要</button>
          </div>
        </header>

        <section class="bf-verdict-bar">
          <span class="bf-verdict-icon">${icon('alert')}</span>
          <p><b>读取层正常，游标层卡死，回写层为 0。</b> ${num(S.stats.scopes)} 个作用域里，${num(S.stats.replay)} 个在 P2 反复回读，${num(S.stats.overdue + S.stats.never)} 个已逾期；待回写 ${num(f.pendingRows)} 条，最久 ${num(f.oldestPendingMinutes)} 分钟。</p>
          <span class="bf-snapshot">${icon('clock', 'xs')} API ${fmtTime(S.meta.capturedAt)}</span>
        </section>

        <section class="bf-chain" aria-label="回填链路诊断">
          <article class="bf-stage ok">
            <div class="bf-stage-head"><span class="bf-stage-no">01</span><span class="bf-stage-name">读取</span>${pill('正常', 'success', true)}</div>
            <div class="bf-stage-main"><b>${num(t.samples)}</b><span>页读取样本 · 24h</span></div>
            <div class="bf-stage-facts"><span><b class="ok">${num(t.failures)}</b> 失败</span><span>P95 <b>${num(t.p95Ms)}</b> ms</span><span>均值 ${num(t.avgMs)} ms</span></div>
            <p>每次读取都成功返回，0 个失败样本；不是网络或鉴权在报错。</p>
          </article>
          <div class="bf-chain-arrow" aria-hidden="true">${icon('arrowRight')}</div>
          <article class="bf-stage danger">
            <div class="bf-stage-head"><span class="bf-stage-no">02</span><span class="bf-stage-name">游标</span>${pill('停滞', 'danger', true)}</div>
            <div class="bf-stage-main"><b>${num(S.stats.replay)}</b><span>/ ${num(S.stats.scopes)} 个作用域停在 P2</span></div>
            <div class="bf-stage-facts"><span>近段提交 <b>${num(S.stats.events)}</b></span><span>nextPage 全为 <b>2</b></span><span>P1 命中仅 <b>${num(S.stats.p1HitEvents)}</b></span></div>
            <p>${num(S.stats.p2Events)} 条提交是 P2 重读；另外 ${num(S.stats.p1HitEvents)} 条刚在 P1 命中检查点，下一步也是 P2，然后再也不动。</p>
          </article>
          <div class="bf-chain-arrow" aria-hidden="true">${icon('arrowRight')}</div>
          <article class="bf-stage danger">
            <div class="bf-stage-head"><span class="bf-stage-no">03</span><span class="bf-stage-name">回写</span>${pill('阻塞', 'danger', true)}</div>
            <div class="bf-stage-main"><b>${num(S.stats.matched24h)}</b><span>条回写事件 · 24h</span></div>
            <div class="bf-stage-facts"><span>待回写 <b>${num(f.pendingRows)}</b></span><span>最久 <b>${num(f.oldestPendingMinutes)}</b> 分钟</span><span>严格键可关联 <b>${num(S.overview.ledger.pendingKeyMatch)}</b> / ${num(S.overview.ledger.rows)}</span></div>
            <p>队列在涨，但没有新的回写成功事件；账本缓存不是空，却与 pending 没有严格键重合。</p>
          </article>
        </section>
        <div class="bf-chain-note">${icon('info', 'xs')} 三个阶段是并排的诊断信号，不是同一批记录的转化漏斗；计数口径分别来自读取遥测、游标快照与账本缓存。</div>

        <section class="bf-card bf-table-card" aria-label="作用域表">
          <div class="bf-table-head">
            <div><div class="bf-block-title"><h3>作用域</h3><span class="bf-count">${num(all.length)}${all.length !== S.stats.scopes ? ` / ${num(S.stats.scopes)}` : ''}</span></div><p>风险优先 · 点一行打开证据抽屉</p></div>
            <div class="bf-table-tools"><div class="bf-chips" role="group" aria-label="按状态筛选">${chips}</div><label class="bf-search bf-search-table">${icon('search', 'sm')}<span class="bf-sr">搜索作用域</span><input id="bf-b-search" data-bind="b.query" type="search" value="${A(state.b.query)}" autocomplete="off" placeholder="搜索模型、账号…"></label></div>
          </div>
          <div class="bf-table-wrap" id="bf-b-table" data-scroll-key="b-table">
            <table class="bf-scope-table">
              <thead><tr><th>作用域</th><th>游标</th><th>状态</th><th>最近读取</th><th>关键证据</th><th><span class="bf-sr">打开</span></th></tr></thead>
              <tbody>${rows || `<tr><td colspan="6"><div class="bf-empty">${icon('search')}<b>没有匹配的作用域</b><span>换一个状态或搜索词试试。</span></div></td></tr>`}</tbody>
            </table>
          </div>
          <div class="bf-table-foot"><span>${hint}</span><div class="bf-pager"><button type="button" class="bf-page-btn" data-b-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="上一页">${icon('chevronLeft', 'sm')}</button><span class="bf-page-num"><b>${page}</b> / ${pages}</span><button type="button" class="bf-page-btn" data-b-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="下一页">${icon('chevronRight', 'sm')}</button></div></div>
        </section>

        ${drawerScope ? `<div class="bf-drawer-layer" data-drawer-layer>
          <div class="bf-drawer-backdrop" data-action="close-drawer"></div>
          <aside class="bf-drawer" role="dialog" aria-modal="true" aria-labelledby="bf-drawer-title">
            <header class="bf-drawer-head"><div><div class="bf-kicker">作用域详情 · 只读证据</div><h2 id="bf-drawer-title">${E(drawerScope.model)}</h2><p>${E(drawerScope.accountName)} · ${E(drawerScope.siteName)} · ${E(drawerScope.day)}</p></div><button type="button" class="icon-btn bf-drawer-close" data-action="close-drawer" aria-label="关闭作用域详情">${icon('x')}</button></header>
            <div class="bf-drawer-scroll">${scopeDetailHtml(drawerScope, { header: false })}</div>
            <footer class="bf-drawer-foot"><span>${icon('info', 'xs')} 原型不会执行修复或修改游标</span><div><button type="button" class="bf-btn" data-action="copy-drawer-scope">${icon('copy', 'sm')}复制诊断摘要</button><button type="button" class="bf-btn bf-btn-primary" data-action="close-drawer">关闭</button></div></footer>
          </aside>
        </div>` : ''}
        <div class="bf-page-foot"><span>${icon('database', 'xs')} 只读快照：API ${fmtDateTime(S.meta.capturedAt)} · DB ${fmtDateTime(S.meta.databaseSnapshotAt)}</span><span>读取成功 ≠ 游标前进 · 进度只看 nextPage</span></div>
      </div>`;
  }

  function selectedHint(total, page, count) {
    if (!total) return '共 0 个作用域';
    const from = (page - 1) * PAGE_SIZE + 1;
    const to = Math.min(page * PAGE_SIZE, total);
    return `显示 ${from}–${to} / ${total} 个作用域 · 当前页 ${count} 行`;
  }

  // -------------------------------------------------------------- option C

  function eventScopesHtml() {
    const opts = EVENT_SCOPES.map(({ key, scope, count }) => `<option value="${A(key)}"${state.c.scope === key ? ' selected' : ''}>${E(scope.accountName)} · ${E(scope.model)}（${count}）</option>`).join('');
    return `<option value="all"${state.c.scope === 'all' ? ' selected' : ''}>全部有事件的作用域（${EVENT_SCOPES.length}）</option>${opts}`;
  }

  function filteredEventsC() {
    const q = state.c.query.trim().toLowerCase();
    return S.events.filter((e) => {
      if (state.c.eventFilter === 'p2' && e.page !== 2) return false;
      if (state.c.eventFilter === 'hit' && !e.checkpointHit) return false;
      if (state.c.scope !== 'all' && scopeKey(e) !== state.c.scope) return false;
      if (q && !`${e.model} ${e.accountName} ${e.siteName} ${e.readId} P${e.page}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function selectedEventC(list = filteredEventsC()) {
    return list.find((e) => e.readId === state.c.selectedReadId) || list[0] || null;
  }

  function eventVerdict(e, scope) {
    if (e.checkpointHit) {
      return {
        tone: 'warn',
        kicker: `P${e.page} 命中旧检查点 · 进入 lookback`,
        title: `读回 ${num(e.records)} 条，命中 #${E(e.checkpointId)}；nextPage 跳到 P${e.nextPage}`,
        body: `checkpointHit=true、approximate=false、scanCount 仍为 ${num(e.scanCount)}。这是“进入回看”的成功提交，不是卡住本身；下一次读 P${e.nextPage} 后 checkpointHit 变为 false，游标就停在 P${e.nextPage}。`,
      };
    }
    if (e.page > 1 && (scope ? scope.emptyPage : e.records === 0)) {
      return {
        tone: 'danger',
        kicker: `P${e.page} 空页 · 留在原页`,
        title: `读回 0 条，total=${num(e.total)}，nextPage 没有从 P${e.page} 前进`,
        body: `P${e.page} 的起点偏移是 ${num((e.page - 1) * e.pageSize)}，总数只有 ${num(e.total)}。本轮 lookback=1 且没有越过 tail（progressed=false），所以既没有结束，也没有落进 checkpoint_missing。`,
      };
    }
    if (e.page > 1) {
      return {
        tone: 'danger',
        kicker: `P${e.page} 有数据 · 仍未越过 tail`,
        title: `读回 ${num(e.records)} 条，nextPage 仍然是 P${e.nextPage}`,
        body: `checkpointHit=false、approximate=true，total=${num(e.total)}。读回的行没有比 tail 更旧（progressed=false）；为防 OFFSET 漂移，游标保留在当前页重读。`,
      };
    }
    return {
      tone: 'info',
      kicker: `P${e.page} 已提交`,
      title: `nextPage=P${e.nextPage} · scanCount=${num(e.scanCount)}`,
      body: '这次读取已成功提交；是否推进取决于 nextPage、checkpointHit 与 tail 的相对位置。',
    };
  }

  function eventRowC(e, selectedId) {
    const hit = e.checkpointHit;
    return `<button type="button" class="bf-event-row${e.readId === selectedId ? ' is-selected' : ''}" data-select-event="${E(e.readId)}" aria-pressed="${e.readId === selectedId}">
      <span class="bf-event-time bf-mono">${fmtTimeMs(e.time)}</span>
      <span class="bf-event-scope"><b>${E(e.model)}</b><small>${E(e.accountName)} · ${E(e.siteName)}</small></span>
      <span class="bf-event-page"><span class="bf-page-chip${e.page > 1 ? ' is-warn' : ''}">P${E(e.page)}</span></span>
      <span class="bf-event-records"><b>${num(e.records)}</b><small>/ ${num(e.total)} 条</small></span>
      <span class="bf-event-ms bf-mono">${fmtDuration(e.elapsedMs)}</span>
      <span class="bf-event-result">${hit ? pill('命中 → P2', 'warn') : `<span class="bf-next-chip">nextPage ${num(e.nextPage)}</span>`}</span>
    </button>`;
  }

  function eventInspectorC(e) {
    if (!e) {
      return `<div class="bf-empty bf-insp-empty">${icon('search')}<b>没有匹配的读取事件</b><span>清除筛选或换一个关键词。</span><button type="button" class="bf-btn" data-action="c-clear">清除筛选</button></div>`;
    }
    const scope = eventScope(e);
    const verdict = eventVerdict(e, scope);
    const sameScope = eventsFor(scope).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    const hitFirst = sameScope.find((x) => x.checkpointHit);
    const sequence = sameScope.slice(0, 7).map((x) => `<button type="button" class="bf-seq-item${x.readId === e.readId ? ' is-current' : ''}" data-select-event="${E(x.readId)}" aria-pressed="${x.readId === e.readId}"><span class="bf-seq-dot${x.checkpointHit ? ' is-hit' : ''}"></span><span class="bf-seq-time bf-mono">${fmtTimeMs(x.time)}</span><span class="bf-seq-label">${x.checkpointHit ? `P${x.page} 命中检查点 → P${x.nextPage}` : `P${x.page} · ${x.records} 条 → P${x.nextPage}`}</span><span class="bf-seq-ms bf-mono">${fmtDuration(x.elapsedMs)}</span></button>`).join('');
    return `
      <div class="bf-insp-head"><div><div class="bf-kicker">事件检查器 · 只读</div><h2 class="bf-insp-title">${E(e.model)}</h2><p>${E(e.accountName)} · ${E(e.siteName)} · ${E(e.day)}</p></div><button type="button" class="icon-btn" data-action="copy-event" title="复制事件字段" aria-label="复制事件字段">${icon('copy')}</button></div>
      <div class="bf-event-id"><span>readId</span><code>${E(e.readId)}</code><button type="button" class="bf-id-copy" data-action="copy-event-id" aria-label="复制 readId">${icon('copy', 'xs')}</button></div>
      <div class="bf-event-verdict ${verdict.tone}"><span class="bf-diagnosis-icon">${icon(verdict.tone === 'warn' ? 'info' : 'alert')}</span><div><div class="bf-kicker">${E(verdict.kicker)}</div><h3>${E(verdict.title)}</h3><p>${E(verdict.body)}</p></div></div>
      <div class="bf-field-grid">
        <div><span>读取时间</span><b class="bf-mono">${fmtDateTime(e.time)}</b></div>
        <div><span>耗时 / 结果</span><b><span class="bf-mono">${fmtDuration(e.elapsedMs)}</span> · committed</b></div>
        <div><span>读回 / 总数</span><b><span class="bf-mono">${num(e.records)} / ${num(e.total)}</span> 条</b></div>
        <div><span>页 / 每页</span><b class="bf-mono">P${E(e.page)} / ${num(e.pageSize)}</b></div>
        <div><span>nextPage</span><b class="bf-mono">P${E(e.nextPage)}</b></div>
        <div><span>scanCount</span><b class="bf-mono">${num(e.scanCount)}</b></div>
        <div><span>checkpointHit</span><b class="bf-mono">${e.checkpointHit ? 'true' : 'false'}</b></div>
        <div><span>approximate</span><b class="bf-mono">${e.approximate ? 'true' : 'false'}</b></div>
        <div><span>checkpoint</span><b class="bf-mono">${E(fmtTime(e.checkpointTime || ''))} · #${E(e.checkpointId || '—')}</b></div>
        <div><span>nextAt</span><b class="bf-mono">${E(fmtDateTime(e.nextAt))}</b></div>
      </div>
      ${scope ? `<div class="bf-block bf-insp-lane"><div class="bf-block-head"><h4>所属作用域的游标证据</h4><span>${E(scope.accountName)} · ${E(scope.model)}</span></div>${cursorLane(scope)}</div>` : ''}
      <div class="bf-insp-seq"><div class="bf-block-head"><h4>同作用域最近事件</h4><span>${num(sameScope.length)} 条已捕获 · 点一条切换</span></div>${sequence}</div>
      ${hitFirst ? `<div class="bf-hitnote">${icon('info', 'sm')}<div><b>进入回看的节点：</b>${E(fmtTimeMs(hitFirst.time))} 在 P${hitFirst.page} 命中 #${E(hitFirst.checkpointId)}，nextPage=P${hitFirst.nextPage}；随后 P2 的提交一直是 checkpointHit=false、nextPage=2。</div></div>` : ''}
    `;
  }

  function pageC() {
    const f = S.overview.freshness;
    const t = S.overview.readTelemetry;
    const list = filteredEventsC();
    const selected = selectedEventC(list);
    if (list.length && state.c.selectedReadId !== selected.readId) state.c.selectedReadId = selected.readId;
    const chips = [
      ['all', '全部事件', S.stats.events], ['p2', 'P2 重读', S.stats.p2Events], ['hit', 'P1 命中', S.stats.p1HitEvents],
    ].map(([key, label, count]) => `<button type="button" class="bf-chip${state.c.eventFilter === key ? ' is-active' : ''}" data-c-event-filter="${key}" aria-pressed="${state.c.eventFilter === key}">${E(label)}<b>${num(count)}</b></button>`).join('');
    return `
      <div class="bf-page bf-c">
        <header class="bf-head">
          <div><div class="bf-title-row"><h1>回填明细</h1><span class="bf-review-tag">评审稿 · 方案 03 / 读取事件流</span></div><p class="bf-subtitle">把每次页读取当成一条独立事件：看返回、看游标下一跳，再看它为什么会回到同一页。</p></div>
          <div class="bf-head-actions">
            <button type="button" class="bf-btn" data-action="refresh">${icon('refresh', 'sm')}刷新快照</button>
            <button type="button" class="bf-btn bf-btn-primary" data-action="copy-summary">${icon('copy', 'sm')}复制快照摘要</button>
          </div>
        </header>

        <section class="bf-c-banner">
          <span class="bf-verdict-icon">${icon('alert')}</span>
          <div class="bf-c-banner-main"><div class="bf-kicker">事件窗 ${fmtTime(S.stats.eventWindowFrom)}–${fmtTime(S.stats.eventWindowTo)} · 已提交读取</div><p><b>${num(S.stats.events)} 条提交全部成功，nextPage 却全都是 2。</b>其中 ${num(S.stats.p2Events)} 条是在 P2 重读，${num(S.stats.p1HitEvents)} 条刚在 P1 命中检查点；读取失败 ${num(t.failures)} 次，但待回写 ${num(f.pendingRows)} 条、最久 ${num(f.oldestPendingMinutes)} 分钟。</p></div>
          <div class="bf-c-banner-metrics"><div><span>失败</span><b>${num(t.failures)}</b></div><div><span>P95</span><b>${num(t.p95Ms)}<small>ms</small></b></div><div><span>24h 回写</span><b>${num(S.stats.matched24h)}<small>条</small></b></div></div>
        </section>

        <div class="bf-c-grid">
          <section class="bf-card bf-c-events" aria-label="读取事件流">
            <div class="bf-eventlist-head"><div><div class="bf-block-title"><h3>读取事件</h3><span class="bf-count">${num(list.length)}${list.length !== S.stats.events ? ` / ${num(S.stats.events)}` : ''}</span></div><p>最新在上 · 点一行打开右侧检查器</p></div><div class="bf-chips" role="group" aria-label="按事件类型筛选">${chips}</div></div>
            <div class="bf-eventlist-tools">
              <label class="bf-select"><span class="bf-sr">作用域筛选</span><select id="bf-c-scope" data-bind="c.scope">${eventScopesHtml()}</select>${icon('chevronDown', 'sm')}</label>
              <label class="bf-search bf-search-event">${icon('search', 'sm')}<span class="bf-sr">搜索事件</span><input id="bf-c-search" data-bind="c.query" type="search" value="${A(state.c.query)}" autocomplete="off" placeholder="搜索模型、账号、readId…"></label>
            </div>
            <div class="bf-event-cols" aria-hidden="true"><span>时间</span><span>作用域</span><span>页</span><span>读回</span><span>耗时</span><span>游标结果</span></div>
            <div class="bf-event-list" id="bf-c-list" data-scroll-key="c-list" aria-label="筛选后的读取事件">
              ${list.length ? list.map((e) => eventRowC(e, selected?.readId)).join('') : `<div class="bf-empty">${icon('search')}<b>没有匹配的读取事件</b><span>换一个作用域、事件类型或关键词。</span><button type="button" class="bf-btn" data-action="c-clear">清除筛选</button></div>`}
            </div>
            <div class="bf-eventlist-foot"><span>${icon('info', 'xs')} 事件来自 billing.page_committed；${num(t.samples)} 次读取样本 · 失败 ${num(t.failures)}</span><span>${num(list.length)} 条</span></div>
          </section>
          <aside class="bf-card bf-c-insp" aria-label="选中事件检查器" aria-live="polite">
            ${eventInspectorC(selected)}
          </aside>
        </div>
        <div class="bf-page-foot"><span>${icon('database', 'xs')} 只读快照：API ${fmtDateTime(S.meta.capturedAt)} · DB ${fmtDateTime(S.meta.databaseSnapshotAt)}</span><span>读取成功 ≠ 游标前进 · nextPage 未变才是阻塞证据</span></div>
      </div>`;
  }

  // ------------------------------------------------------------- rendering

  function renderPage() {
    const root = $('#page-root');
    if (!root) return;
    if (OPTION === 'b') root.innerHTML = pageB();
    else if (OPTION === 'c') root.innerHTML = pageC();
    else root.innerHTML = pageA();
    root.dataset.option = OPTION;
    const scroller = root.querySelector('.bf-scope-list, .bf-event-list, .bf-table-wrap');
    if (scroller) {
      const key = scroller.dataset.scrollKey;
      if (key === 'a-list') scroller.scrollTop = state.a.listScroll || 0;
      if (key === 'c-list') scroller.scrollTop = state.c.listScroll || 0;
      if (key === 'b-table') scroller.scrollTop = state.b.tableScroll || 0;
    }
  }

  function restoreFocus(id) {
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.focus({ preventScroll: true });
    if (typeof el.setSelectionRange === 'function' && typeof el.value === 'string') {
      try { const pos = el.value.length; el.setSelectionRange(pos, pos); } catch { /* number input */ }
    }
  }

  function rerenderForInput(el) {
    const bind = el.dataset.bind;
    if (!bind) return;
    const [which, key] = bind.split('.');
    const caret = typeof el.selectionStart === 'number' ? el.selectionStart : null;
    state[which][key] = el.value;
    if (which === 'a') {
      state.a.listScroll = 0;
      state.a.comboOpen = true;
      state.a.comboActive = 0;
    }
    if (which === 'b') { state.b.page = 1; state.b.tableScroll = 0; }
    if (which === 'c') {
      state.c.listScroll = 0;
      state.c.selectedReadId = null;
      const next = which === 'c' ? filteredEventsC() : [];
      if (next.length) state.c.selectedReadId = next[0].readId;
    }
    if (which === 'a') keepSelectedVisibleA();
    renderPage();
    const same = document.getElementById(el.id);
    if (same) {
      same.focus({ preventScroll: true });
      if (caret !== null && typeof same.setSelectionRange === 'function') {
        try { same.setSelectionRange(caret, caret); } catch { /* select */ }
      }
    }
  }

  function openDrawer(key) {
    state.b.drawer = key;
    state.b.lastTrigger = key;
    renderPage();
    const close = $('.bf-drawer-close');
    if (close) close.focus({ preventScroll: true });
  }

  function closeDrawer(focusTrigger = true) {
    const trigger = state.b.lastTrigger;
    state.b.drawer = null;
    renderPage();
    if (focusTrigger && trigger) {
      const row = $$('[data-open-scope]').find((el) => el.dataset.openScope === trigger);
      if (row) row.focus({ preventScroll: true });
    }
  }

  function showToast(message, tone = 'info') {
    const el = $('#bf-toast');
    if (!el) return;
    el.textContent = message;
    el.dataset.tone = tone;
    el.classList.add('is-visible');
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => el.classList.remove('is-visible'), 2600);
  }

  async function copyText(text, okMessage) {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch { /* fall through to execCommand for file:// */ }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (ok) showToast(okMessage || '已复制到剪贴板', 'success');
    else showToast('复制失败：浏览器不允许访问剪贴板', 'error');
  }

  function copyScopeText(scope) {
    const c = causeForA(scope);
    const lines = [
      '【ModelHarbor · 回填作用域诊断】',
      `作用域：${scope.accountName}（${scope.siteName}） / ${scope.model} / ${scope.day}`,
      `状态：${statusOf(scope).label}；P${scope.page}，每页 ${scope.pageSize}，total ${scope.total}，scanCount ${scope.scanCount}`,
      `原因：${c.title}`,
      c.body,
      ...(c.steps.length ? c.steps.map((step, index) => `${index + 1}. ${step.title}：${step.detail}`) : []),
      `一句话：${c.conclusion}`,
      `游标：head=${fmtDateTime(scope.headTime)} #${scope.headId || '—'}；checkpoint=${fmtDateTime(scope.checkpointTime)} #${scope.checkpointId || '—'}；tail=${fmtDateTime(scope.tailTime)} #${scope.tailId || '—'}`,
      `标记：lookback=${scope.lookback ? 1 : 0}，checkpointHit=${scope.checkpointHit}，approximate=${scope.approximate}，lastError=${scope.lastError || '—'}`,
      `最近读取：${fmtDateTime(scope.latestReadAt || scope.lastAt)}，${scope.latestRecords ?? '—'} 条，${fmtDuration(scope.latestElapsedMs)}，readId ${scope.latestReadId || '—'}`,
    ];
    return lines.join('\n');
  }

  function copyEventText(e) {
    return JSON.stringify({
      readId: e.readId, time: e.time, account: e.accountName, site: e.siteName, model: e.model, day: e.day,
      page: e.page, pageSize: e.pageSize, records: e.records, total: e.total, elapsedMs: e.elapsedMs,
      nextPage: e.nextPage, scanCount: e.scanCount, checkpointHit: e.checkpointHit, approximate: e.approximate,
      checkpointTime: e.checkpointTime, checkpointId: e.checkpointId, nextAt: e.nextAt, lastError: e.lastError,
    }, null, 2);
  }

  function selectEventEl(id) {
    const list = $('#bf-c-list');
    const scroll = list ? list.scrollTop : 0;
    state.c.selectedReadId = id;
    state.c.listScroll = scroll;
    renderPage();
    const row = $$('#bf-c-list [data-select-event]').find((el) => el.dataset.selectEvent === id);
    if (row) row.focus({ preventScroll: true });
  }

  // --------------------------------------------------------------- events

  document.addEventListener('click', (event) => {
    if (OPTION === 'a' && event.target.id === 'bf-a-search' && !state.a.comboOpen) {
      state.a.comboOpen = true;
      const current = filteredScopesA();
      state.a.comboActive = Math.max(0, current.findIndex((s) => scopeKey(s) === state.a.selected));
      syncAComboDom();
      return;
    }
    if (OPTION === 'a' && state.a.comboOpen && !event.target.closest('#bf-a-combo')) {
      state.a.comboOpen = false;
      syncAComboDom();
    }
    const el = event.target.closest('[data-nav], [data-action], [data-a-category], [data-b-category], [data-c-event-filter], [data-select-scope], [data-select-event], [data-open-scope], [data-b-page], [data-pick-scope]');
    if (!el) return;

    if (el.dataset.nav) {
      showToast(`原型只包含「回填明细」这一个子页面；正式页面将导航到「${el.dataset.nav}」。`);
      return;
    }
    if (el.dataset.aCategory) {
      state.a.category = el.dataset.aCategory; state.a.listScroll = 0; keepSelectedVisibleA(); renderPage();
      const target = $$('[data-a-category]').find((x) => x.dataset.aCategory === el.dataset.aCategory); target?.focus({ preventScroll: true });
      return;
    }
    if (el.dataset.bCategory) {
      state.b.category = el.dataset.bCategory; state.b.page = 1; state.b.tableScroll = 0; renderPage();
      const target = $$('[data-b-category]').find((x) => x.dataset.bCategory === el.dataset.bCategory); target?.focus({ preventScroll: true });
      return;
    }
    if (el.dataset.cEventFilter) {
      state.c.eventFilter = el.dataset.cEventFilter; state.c.selectedReadId = null; state.c.listScroll = 0;
      const next = filteredEventsC(); if (next.length) state.c.selectedReadId = next[0].readId;
      renderPage();
      const target = $$('[data-c-event-filter]').find((x) => x.dataset.cEventFilter === el.dataset.cEventFilter); target?.focus({ preventScroll: true });
      return;
    }
    if (el.dataset.pickScope) {
      pickAScope(el.dataset.pickScope);
      return;
    }
    if (el.dataset.selectScope) {
      state.a.selected = el.dataset.selectScope; state.a.listScroll = $('#bf-a-list')?.scrollTop || state.a.listScroll;
      renderPage();
      const row = $$('[data-select-scope]').find((x) => x.dataset.selectScope === el.dataset.selectScope); row?.focus({ preventScroll: true });
      return;
    }
    if (el.dataset.selectEvent) {
      selectEventEl(el.dataset.selectEvent);
      return;
    }
    if (el.dataset.openScope) {
      if (!state.b.drawer) openDrawer(el.dataset.openScope);
      return;
    }
    if (el.dataset.bPage) {
      const next = Number(el.dataset.bPage);
      state.b.page = next; state.b.tableScroll = 0; renderPage();
      const row = $('[data-b-page]:not([disabled])'); row?.focus({ preventScroll: true });
      return;
    }

    const action = el.dataset.action;
    if (action === 'theme') { setTheme(state.theme === 'dark' ? 'light' : 'dark'); return; }
    if (action === 'a-toggle-options') {
      state.a.comboOpen = !state.a.comboOpen;
      if (state.a.comboOpen) {
        const current = filteredScopesA();
        state.a.comboActive = Math.max(0, current.findIndex((s) => scopeKey(s) === state.a.selected));
        syncAComboDom();
        const input = $('#bf-a-search');
        if (input) {
          input.focus({ preventScroll: true });
          try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* text input */ }
        }
      } else {
        syncAComboDom();
      }
      return;
    }
    if (action === 'a-clear-query') {
      state.a.query = '';
      state.a.comboOpen = true;
      state.a.comboActive = Math.max(0, filteredScopesA().findIndex((s) => scopeKey(s) === state.a.selected));
      renderPage();
      const input = $('#bf-a-search');
      if (input) input.focus({ preventScroll: true });
      return;
    }
    if (action === 'sider-toggle') {
      state.siderCollapsed = !state.siderCollapsed;
      document.body.classList.toggle('sider-collapsed', state.siderCollapsed);
      el.title = state.siderCollapsed ? '展开侧栏' : '收起侧栏';
      el.setAttribute('aria-label', el.title);
      return;
    }
    if (action === 'refresh') {
      const ic = el.querySelector('.ic');
      if (ic) ic.classList.add('is-spinning');
      showToast('原型使用固定只读快照；正式接入后会重新请求回填明细接口。');
      window.setTimeout(() => ic?.classList.remove('is-spinning'), 600);
      return;
    }
    if (action === 'copy-summary') { void copyText(globalSummaryText(), '已复制快照摘要'); return; }
    if (action === 'copy-scope') {
      const scope = scopesByKey.get(state.a.selected) || sortedScopes[0];
      void copyText(copyScopeText(scope), `已复制 ${scope.model} 的诊断摘要`);
      return;
    }
    if (action === 'copy-drawer-scope') {
      const scope = state.b.drawer ? scopesByKey.get(state.b.drawer) : null;
      if (scope) void copyText(copyScopeText(scope), `已复制 ${scope.model} 的诊断摘要`);
      return;
    }
    if (action === 'copy-event' || action === 'copy-event-id') {
      const e = selectedEventC();
      if (!e) return;
      if (action === 'copy-event-id') void copyText(e.readId, `已复制 readId ${e.readId}`);
      else void copyText(copyEventText(e), '已复制事件字段');
      return;
    }
    if (action === 'close-drawer') { closeDrawer(); return; }
    if (action === 'c-clear') {
      state.c.eventFilter = 'all'; state.c.scope = 'all'; state.c.query = ''; state.c.listScroll = 0; state.c.selectedReadId = S.events[0]?.readId || null; renderPage(); return;
    }
    if (action === 'global-search') { showToast('原型：全局搜索是站点壳的占位入口。'); return; }
    if (action === 'language') { showToast('原型只提供简体中文文案。'); return; }
    if (action === 'logout') { showToast('原型不连接登录态。'); return; }
  });

  document.addEventListener('input', (event) => {
    const el = event.target.closest('[data-bind]');
    if (el && el.tagName === 'INPUT') rerenderForInput(el);
  });
  document.addEventListener('change', (event) => {
    const el = event.target.closest('select[data-bind]');
    if (!el) return;
    const [which, key] = el.dataset.bind.split('.');
    state[which][key] = el.value;
    if (which === 'c') { state.c.listScroll = 0; state.c.selectedReadId = null; const next = filteredEventsC(); if (next.length) state.c.selectedReadId = next[0].readId; }
    renderPage();
    const same = document.getElementById(el.id); same?.focus({ preventScroll: true });
  });

  document.addEventListener('keydown', (event) => {
    if (OPTION === 'a' && event.target.id === 'bf-a-search') {
      const options = $$('#bf-a-options-list [role="option"]');
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!state.a.comboOpen) {
          state.a.comboOpen = true;
          const current = filteredScopesA();
          state.a.comboActive = Math.max(0, current.findIndex((s) => scopeKey(s) === state.a.selected));
          syncAComboDom();
        } else {
          setAComboActive(state.a.comboActive + (event.key === 'ArrowDown' ? 1 : -1));
        }
        return;
      }
      if (event.key === 'Enter' && state.a.comboOpen && options.length) {
        event.preventDefault();
        const target = options[Math.min(state.a.comboActive, options.length - 1)];
        if (target) pickAScope(target.dataset.pickScope);
        return;
      }
      if (event.key === 'Escape' && state.a.comboOpen) {
        event.preventDefault();
        state.a.comboOpen = false;
        syncAComboDom();
        return;
      }
      if (event.key === 'Tab' && state.a.comboOpen) {
        state.a.comboOpen = false;
        syncAComboDom();
      }
    }
    if (event.key === 'Escape' && state.b.drawer) { event.preventDefault(); closeDrawer(); return; }
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-open-scope]')) { event.preventDefault(); if (!state.b.drawer) openDrawer(event.target.dataset.openScope); return; }
    if (event.key === 'Tab' && state.b.drawer) {
      const drawer = $('.bf-drawer');
      if (!drawer) return;
      const focusable = $$('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])', drawer).filter((node) => node.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });

  // Capture scroll for the three internal lists so a re-render (filter, selection) doesn't jump to top.
  document.addEventListener('scroll', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (el.id === 'bf-a-list') state.a.listScroll = el.scrollTop;
    else if (el.id === 'bf-c-list') state.c.listScroll = el.scrollTop;
    else if (el.id === 'bf-b-table') state.b.tableScroll = el.scrollTop;
  }, true);

  function boot() {
    document.documentElement.dataset.theme = state.theme;
    document.body.innerHTML = shellHtml();
    syncThemeButton();
    renderPage();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

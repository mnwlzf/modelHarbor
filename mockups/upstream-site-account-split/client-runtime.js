'use strict';

/* ModelHarbor design review 002. This runtime is bundled into each standalone HTML. */
const DATA = __DATA__;
const PAGE = __PAGE__;
const OPTION = __OPTION__;

const TZ = 'Asia/Shanghai';
const TIME_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const SITE_COLORS = ['#655bff', '#2c9c89', '#bd862f', '#cf7488', '#4f8dcc', '#8a6bd6'];

const IC = {
  search: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.3-3.3"></path></svg>',
  copy: '<svg class="icon sm" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path></svg>',
};

const $ = (selector, root = document) => root.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[char]));

const params = new URLSearchParams(window.location.search);
const tokenList = DATA.tokens;
const tokensByAccount = new Map();
for (const token of tokenList) {
  if (!tokensByAccount.has(token.accountId)) tokensByAccount.set(token.accountId, []);
  tokensByAccount.get(token.accountId).push(token);
}
const accountsByKeyCount = [...DATA.accounts].sort((left, right) =>
  (tokensByAccount.get(right.id) || []).length - (tokensByAccount.get(left.id) || []).length,
);
const siteById = new Map(DATA.sites.map((site) => [site.id, site]));
const accountById = new Map(DATA.accounts.map((account) => [account.id, account]));
const paramAccountId = Number(params.get('account'));
const initialAccountId = accountsByKeyCount.some((account) => account.id === paramAccountId)
  ? paramAccountId
  : (accountsByKeyCount[0] && accountsByKeyCount[0].id) || null;

const state = {
  selectedId: initialAccountId,
  siteQuery: '',
  siteState: 'all',
  sitePage: 1,
  accountQuery: '',
  accountSite: 'all',
  accountState: 'all',
  accountView: OPTION === 4 && params.get('view') === 'ledger' ? 'ledger' : 'workbench',
  tokenQuery: '',
  tokenFilter: 'all',
  keyPage: 1,
  ledgerPage: 1,
  overlay: null,
};

if (params.get('open') === 'keys' && initialAccountId && OPTION !== 4) {
  state.overlay = OPTION === 1
    ? { accountId: initialAccountId, query: '', filter: 'all', expanded: true, mode: 'all' }
    : { accountId: initialAccountId, query: '', filter: 'all', expanded: false, mode: 'account' };
}

const fmtParts = new Map();
function partsFor(iso) {
  if (!iso) return null;
  if (fmtParts.has(iso)) return fmtParts.get(iso);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    fmtParts.set(iso, null);
    return null;
  }
  const parts = Object.fromEntries(TIME_FORMAT.formatToParts(date).map((part) => [part.type, part.value]));
  fmtParts.set(iso, parts);
  return parts;
}
function fmtDateTime(iso) {
  const parts = partsFor(iso);
  return parts ? `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}` : '—';
}
function fmtShort(iso) {
  const parts = partsFor(iso);
  return parts ? `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}` : '—';
}
function dateTag(iso) {
  return `<time class="num" datetime="${esc(iso || '')}">${fmtDateTime(iso)}</time>`;
}

function groupInteger(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
/* Money is decimal text on purpose. It is split for emphasis, never parsed or rounded. */
function moneyHtml(value, options = {}) {
  const cost = Boolean(options.cost);
  const extra = options.className ? ` ${options.className}` : '';
  if (value === null || value === undefined || value === '') {
    return `<span class="money unknown${extra}" aria-label="未知">—</span>`;
  }
  const raw = String(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return `<span class="money${extra}">${esc(raw)}</span>`;
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const dot = unsigned.indexOf('.');
  const integer = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const fraction = dot === -1 ? '' : unsigned.slice(dot);
  const zero = /^0+(?:\.0+)?$/.test(unsigned);
  return `<span class="money${cost ? ' cost' : ''}${zero ? ' is-zero' : ''}${extra}"><span class="int">${negative ? '-' : ''}$${groupInteger(integer)}</span><span class="frac">${esc(fraction)}</span></span>`;
}

function decimalsText(value) {
  if (value === null || value === undefined) return null;
  let text = String(value);
  if (!text.includes('.')) text += '.00';
  else if (text.split('.')[1].length === 1) text += '0';
  return text;
}
function integerText(value) {
  if (value === null || value === undefined) return '—';
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function rateText(value) {
  if (value === null || value === undefined) return '';
  return `${String(value)}×`;
}
function initialOf(name) {
  return String(name || '').trim().slice(0, 1).toUpperCase() || '#';
}
function siteColor(siteId) {
  const index = DATA.sites.findIndex((site) => site.id === siteId);
  return SITE_COLORS[(index < 0 ? 0 : index) % SITE_COLORS.length];
}
function statusOf(enabled) {
  return enabled ? '<span class="status">可用</span>' : '<span class="status off">停用</span>';
}
function accountStateWord(enabled) {
  return enabled ? '可用' : '停用';
}
function tokenCounts(accountId) {
  const rows = tokensByAccount.get(accountId) || [];
  return { total: rows.length, enabled: rows.filter((token) => token.enabled).length };
}
function totalEnabledTokens() {
  return tokenList.filter((token) => token.enabled).length;
}
function siteStatusCounts() {
  return {
    total: DATA.sites.length,
    enabled: DATA.sites.filter((site) => site.enabled).length,
  };
}
function accountStatusCounts() {
  return {
    total: DATA.accounts.length,
    enabled: DATA.accounts.filter((account) => account.enabled).length,
  };
}
function siteSnapshotCount() {
  return DATA.sites.filter((site) => site.snapshotSyncedAt).length;
}

function getFilteredSites() {
  const needle = state.siteQuery.trim().toLowerCase();
  return DATA.sites.filter((site) => {
    if (state.siteState === 'enabled' && !site.enabled) return false;
    if (state.siteState === 'disabled' && site.enabled) return false;
    if (!needle) return true;
    return [String(site.id), site.name, site.platform, site.baseUrl]
      .some((value) => String(value).toLowerCase().includes(needle));
  });
}
function getFilteredAccounts() {
  const needle = state.accountQuery.trim().toLowerCase();
  return accountsByKeyCount.filter((account) => {
    if (state.accountSite !== 'all' && account.siteId !== Number(state.accountSite)) return false;
    if (state.accountState === 'enabled' && !account.enabled) return false;
    if (state.accountState === 'disabled' && account.enabled) return false;
    if (!needle) return true;
    return [String(account.id), account.name, account.siteName, account.siteId, account.siteName]
      .some((value) => String(value).toLowerCase().includes(needle));
  });
}
function tokensMatching(tokens, query, filter) {
  const needle = query.trim().toLowerCase();
  return tokens.filter((token) => {
    if (filter === 'enabled' && !token.enabled) return false;
    if (filter === 'disabled' && token.enabled) return false;
    if (!needle) return true;
    return [token.name, token.groupName || '', token.upstreamId == null ? '' : String(token.upstreamId)]
      .some((value) => String(value).toLowerCase().includes(needle));
  });
}
function ensureV1Selection() {
  if (PAGE !== 'accounts' || (OPTION !== 1 && OPTION !== 4)) return;
  const visible = getFilteredAccounts();
  if (!visible.some((account) => account.id === state.selectedId)) {
    state.selectedId = visible[0] ? visible[0].id : null;
  }
}

function searchBox(id, placeholder, value) {
  return `<div class="search-box">${IC.search}<input id="${id}" type="search" value="${esc(value)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off" spellcheck="false"></div>`;
}
function siteFilters(extraClass = '') {
  const counts = siteStatusCounts();
  const chip = (value, label, count) => `<button type="button" class="chip${state.siteState === value ? ' is-active' : ''}" data-action="site-state" data-state="${value}" aria-pressed="${state.siteState === value}">${label} <b>${count}</b></button>`;
  return `<div class="toolbar ${extraClass}">
    ${searchBox('siteSearch', '按名称、平台或根地址搜索站点', state.siteQuery)}
    <div class="chip-group" role="group" aria-label="按启停状态筛选站点">
      ${chip('all', '全部', counts.total)}${chip('enabled', '启用', counts.enabled)}${chip('disabled', '停用', counts.total - counts.enabled)}
    </div>
    ${state.siteQuery || state.siteState !== 'all' ? '<button type="button" class="linklike" data-action="clear-site-filters">清除筛选</button>' : ''}
    <div class="toolbar-spacer"></div>
    <span class="toolbar-count">显示 <b>${getFilteredSites().length}</b> / ${counts.total} 个站点</span>
  </div>`;
}
function accountFilters() {
  const counts = accountStatusCounts();
  const sites = DATA.sites.map((site) => `<option value="${site.id}"${String(site.id) === state.accountSite ? ' selected' : ''}>${esc(site.name)}</option>`).join('');
  const chip = (value, label, count) => `<button type="button" class="chip${state.accountState === value ? ' is-active' : ''}" data-action="account-state" data-state="${value}" aria-pressed="${state.accountState === value}">${label} <b>${count}</b></button>`;
  return `<div class="toolbar">
    ${searchBox('accountSearch', '搜索账号或站点', state.accountQuery)}
    <select id="accountSite" class="select" aria-label="按站点筛选账号">
      <option value="all"${state.accountSite === 'all' ? ' selected' : ''}>全部站点</option>${sites}
    </select>
    <div class="chip-group" role="group" aria-label="按账号状态筛选">
      ${chip('all', '全部账号', counts.total)}${chip('enabled', '启用', counts.enabled)}${chip('disabled', '停用', counts.total - counts.enabled)}
    </div>
    ${state.accountQuery || state.accountSite !== 'all' || state.accountState !== 'all' ? '<button type="button" class="linklike" data-action="clear-account-filters">清除筛选</button>' : ''}
    <div class="toolbar-spacer"></div>
    <span class="toolbar-count">显示 <b>${getFilteredAccounts().length}</b> / ${counts.total} 个账号</span>
  </div>`;
}

/* --- Site table shared by 01 and 02 --------------------------------------- */
function siteTableHead() {
  return `<thead><tr>
    <th style="width:180px">站点</th>
    <th style="width:86px">平台</th>
    <th>根地址</th>
    <th class="right" style="width:60px">账号</th>
    <th class="right" style="width:130px">余额 (USD)</th>
    <th class="right" style="width:138px">今日消耗 (USD)</th>
    <th style="width:150px">数据时间</th>
    <th style="width:110px">状态</th>
    <th class="right" style="width:104px">操作</th>
  </tr></thead>`;
}
function siteTableRows(sites) {
  return sites.map((site) => `<tr>
    <td><div class="site-cell"><span class="site-mark" aria-hidden="true">${esc(initialOf(site.name))}</span><strong title="${esc(site.name)}">${esc(site.name)}</strong></div></td>
    <td><span class="platform-tag">${esc(site.platform)}</span></td>
    <td><div class="url-cell"><span title="${esc(site.baseUrl)}">${esc(site.baseUrl)}</span><button type="button" class="copy-btn" data-action="copy" data-text="${esc(site.baseUrl)}" aria-label="复制 ${esc(site.name)} 的根地址" title="复制根地址">${IC.copy}</button></div></td>
    <td class="right num">${site.accounts === null || site.accounts === undefined ? '—' : site.accounts}</td>
    <td class="right">${moneyHtml(site.balance)}</td>
    <td class="right">${moneyHtml(site.todayCost, { cost: true })}</td>
    <td>${dateTag(site.snapshotSyncedAt)}</td>
    <td><div class="status-line">${statusOf(site.enabled)}<button type="button" class="switch" role="switch" aria-checked="${site.enabled}" aria-label="切换 ${esc(site.name)} 的启用状态" data-action="toggle-site" data-id="${site.id}"></button></div></td>
    <td><div class="inline-actions" style="justify-content:flex-end"><button type="button" class="link-btn" data-action="sync-site" data-site-id="${site.id}">同步</button><button type="button" class="icon-btn" data-action="site-more" data-site-id="${site.id}" aria-label="${esc(site.name)} 的更多站点操作" title="更多站点操作">⋯</button></div></td>
  </tr>`).join('');
}
function siteTableSection() {
  const filtered = getFilteredSites();
  if (!filtered.length) {
    return `<div class="empty-box"><strong>没有匹配的站点</strong><p>换一个关键字，或清除当前筛选后再看。</p><button type="button" class="btn small" data-action="clear-site-filters">清除筛选</button></div>`;
  }
  const combinedPaged = OPTION === 4;
  const pageSize = 5;
  const pageCount = combinedPaged ? Math.max(1, Math.ceil(filtered.length / pageSize)) : 1;
  const safePage = combinedPaged ? Math.min(Math.max(1, state.sitePage), pageCount) : 1;
  if (combinedPaged) state.sitePage = safePage;
  const sites = combinedPaged ? filtered.slice((safePage - 1) * pageSize, safePage * pageSize) : filtered;
  const footer = combinedPaged
    ? pagerHtml(filtered.length, safePage, pageSize, 'site-page', '个')
    : `<div class="table-foot"><span>共 ${filtered.length} 个站点 · 当前第 1–${filtered.length} 个</span><span class="page-btns"><span class="page-btn is-current">1</span></span></div>`;
  return `<div class="table-wrap"><table class="data-table sites-table" aria-label="站点列表">${siteTableHead()}<tbody>${siteTableRows(sites)}</tbody></table></div>${footer}`;
}

/* --- Account key workbench pieces ---------------------------------------- */
function quotaHtml(token) {
  const quota = decimalsText(token.quota);
  const used = decimalsText(token.quotaUsed);
  if (quota === null && used === null) return '<span class="muted">—</span>';
  if (quota === null) return `<span class="quota"><span class="muted">已用</span> ${moneyHtml(used)}</span>`;
  return `<span class="quota">${moneyHtml(quota)} <span class="muted">/</span> ${used === null ? '<span class="muted">—</span>' : moneyHtml(used)}</span>`;
}
function tokenStatus(token) {
  return `<div class="status-line">${statusOf(token.enabled)}<button type="button" class="switch" role="switch" aria-checked="${token.enabled}" aria-label="切换上游 Key ${esc(token.name)} 的启用状态" data-action="toggle-token" data-id="${token.id}"></button></div>`;
}
function tokenRowsHtml(tokens) {
  return tokens.map((token) => {
    const upstream = token.upstreamId === null || token.upstreamId === undefined
      ? '<span class="sub-unbound">未绑定</span>'
      : `<span class="num">#${integerText(token.upstreamId)}</span><span> · </span><span class="sub-ok">${token.upstreamStatus === 'active' ? '上游正常' : esc(token.upstreamStatus || '状态未知')}</span>`;
    const groupName = token.groupName || (token.groupId == null ? '—' : `#${token.groupId}`);
    const rate = token.groupRate === null || token.groupRate === undefined ? '' : `<span class="group-rate">${esc(rateText(token.groupRate))}</span>`;
    return `<tr>
      <td class="token-name-cell"><span class="token-name" title="${esc(token.name)}">${esc(token.name)}${token.isDefault ? '<span class="token-default">默认</span>' : ''}</span><span class="token-cell-sub">${upstream}</span></td>
      <td><span class="group-name" title="${esc(groupName)}">${esc(groupName)}</span>${rate}</td>
      <td class="right">${quotaHtml(token)}</td>
      <td><span class="muted">—</span></td>
      <td>${tokenStatus(token)}</td>
      <td><div class="token-actions"><button type="button" class="link-btn" data-action="demo" data-label="模型目录">模型目录</button><button type="button" class="link-btn" data-action="demo" data-label="计费与并发">计费与并发</button><button type="button" class="icon-btn" data-action="demo" data-label="更多 Key 操作" aria-label="${esc(token.name)} 的更多 Key 操作">⋯</button></div></td>
    </tr>`;
  }).join('');
}
function tokenTableHtml(tokens, label) {
  return `<div class="table-wrap token-table-wrap"><table class="data-table token-table" aria-label="${esc(label || '上游 Key')}">
    <thead><tr>
      <th>Key</th>
      <th style="width:166px">分组</th>
      <th class="right" style="width:144px">配额 / 已用 (USD)</th>
      <th style="width:90px">上游到期</th>
      <th style="width:108px">状态</th>
      <th class="right" style="width:184px">操作</th>
    </tr></thead>
    <tbody>${tokenRowsHtml(tokens)}</tbody>
  </table></div>`;
}

/* --- 01 · Sites ----------------------------------------------------------- */
function renderSites01() {
  const totals = DATA.totals;
  const counts = siteStatusCounts();
  return `<section class="page-head hero">
      <div>
        <span class="eyebrow">UPSTREAM · SITES</span>
        <div class="page-heading-title"><h1>站点</h1><span class="head-count">${counts.total} 个站点</span></div>
        <p class="lead">站点接入与余额快照只在这里；账号和上游 Key 已归到独立的「账号」页。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn quiet" data-action="demo" data-label="刷新站点列表">刷新</button>
        <button type="button" class="btn" data-action="sync-all-sites">同步全部</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增站点">＋ 新增站点</button>
      </div>
    </section>
    <section class="metric-grid" aria-label="站点概况">
      <article class="metric"><div class="metric-label">站点总数</div><div class="metric-value">${counts.total}</div><div class="metric-note">已登记的接入站点</div></article>
      <article class="metric"><div class="metric-label">已启用站点</div><div class="metric-value">${counts.enabled}</div><div class="metric-note">停用 ${counts.total - counts.enabled} 个 · 启用 ≠ 可用</div></article>
      <article class="metric"><div class="metric-label">上游余额合计</div><div class="metric-value">${moneyHtml(totals.totalBalance)}</div><div class="metric-note">${siteSnapshotCount()} 个站点快照齐全</div></article>
      <article class="metric"><div class="metric-label">今日消耗合计</div><div class="metric-value">${moneyHtml(totals.totalTodayCost, { cost: true })}</div><div class="metric-note">业务时区今日 · 上游管理快照</div></article>
    </section>
    <section class="panel sites-panel">${siteFilters()}${siteTableSection()}</section>`;
}

/* --- 01 · Accounts -------------------------------------------------------- */
function accountCardHtml(account) {
  const active = account.id === state.selectedId;
  const counts = tokenCounts(account.id);
  const site = siteById.get(account.siteId);
  return `<button type="button" class="account-card${active ? ' is-active' : ''}" data-action="select-account" data-id="${account.id}" aria-pressed="${active}" title="${esc(account.name)} · ${esc(account.siteName)}">
    <span class="acc-top"><span class="avatar">${esc(initialOf(account.name))}</span><span class="acc-name" title="${esc(account.name)}">${esc(account.name)}</span><span class="acc-state${account.enabled ? '' : ' off'}">${accountStateWord(account.enabled)}</span></span>
    <span class="acc-stats">
      <span><b>${counts.total}</b><small>Key</small></span>
      <span><b>${counts.enabled}</b><small>启用</small></span>
      <span><b>${moneyHtml(account.balance)}</b><small>余额 (USD)</small></span>
    </span>
    <span class="acc-foot"><span>${esc(account.siteName)}${site ? ` · ${esc(site.platform)}` : ''} · ${fmtShort(account.costSyncedAt)}</span><span aria-hidden="true">›</span></span>
  </button>`;
}
function accountRailHtml() {
  const visible = getFilteredAccounts();
  if (!visible.length) {
    return `<div class="empty-box" style="min-height:160px"><strong>没有匹配的账号</strong><p>换个关键字或清除筛选。</p><button type="button" class="btn small" data-action="clear-account-filters">清除筛选</button></div>`;
  }
  return visible.map(accountCardHtml).join('');
}
function tokenFilterBar(searchId, filter, counts, query, scope) {
  const seg = (value, label, count) => `<button type="button" class="${filter === value ? 'is-active' : ''}" data-action="token-filter" data-filter="${value}" aria-pressed="${filter === value}">${label}<b>${count}</b></button>`;
  return `<div class="segmented" role="group" aria-label="按 Key 状态筛选">${seg('all', '全部', counts.total)}${seg('enabled', '已启用', counts.enabled)}${seg('disabled', '已停用', counts.total - counts.enabled)}</div>
    <div class="stage-search">${searchBox(searchId, '按名称搜索上游 Key', query)}</div>`;
}
const COMBINED_LEDGER_PAGE_SIZE = 5;
function combinedKeyPageSize() {
  const height = window.innerHeight;
  if (height >= 920) return 7;
  if (height >= 860) return 6;
  if (height >= 820) return 5;
  if (height >= 770) return 4;
  return 3;
}
function pagerHtml(total, page, pageSize, action, unit = '项') {
  if (!total) return '';
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const from = (safePage - 1) * pageSize + 1;
  const to = Math.min(safePage * pageSize, total);
  const numbers = Array.from({ length: pageCount }, (_, index) => index + 1).map((number) =>
    `<button type="button" class="pager-btn${number === safePage ? ' is-active' : ''}" data-action="${action}" data-page="${number}"${number === safePage ? ' aria-current="page"' : ''} aria-label="第 ${number} 页">${number}</button>`).join('');
  return `<nav class="list-pager" aria-label="分页">
    <span class="pager-summary">第 ${from}–${to} ${unit} / 共 ${total} ${unit}</span>
    <div class="pager-controls">
      <button type="button" class="pager-btn pager-arrow" data-action="${action}" data-page="${safePage - 1}"${safePage <= 1 ? ' disabled' : ''}>‹ 上一页</button>
      ${numbers}
      <button type="button" class="pager-btn pager-arrow" data-action="${action}" data-page="${safePage + 1}"${safePage >= pageCount ? ' disabled' : ''}>下一页 ›</button>
    </div>
  </nav>`;
}
function renderAccountStage01() {
  const account = state.selectedId == null ? null : accountById.get(state.selectedId);
  if (!account) {
    return `<div class="empty-box"><strong>没有匹配的账号</strong><p>左侧调整搜索或站点筛选，再选择一个账号。</p><button type="button" class="btn small" data-action="clear-account-filters">清除账号筛选</button></div>`;
  }
  const all = tokensByAccount.get(account.id) || [];
  const counts = tokenCounts(account.id);
  const filtered = tokensMatching(all, state.tokenQuery, state.tokenFilter);
  const combinedPaged = OPTION === 4;
  const pageSize = combinedPaged ? combinedKeyPageSize() : 7;
  let preview;
  let remaining = [];
  let safePage = 1;
  let pageCount = 1;
  if (combinedPaged) {
    pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    safePage = Math.min(Math.max(1, state.keyPage), pageCount);
    state.keyPage = safePage;
    preview = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  } else {
    preview = filtered.slice(0, 7);
    remaining = filtered.slice(7);
  }
  const site = siteById.get(account.siteId);
  const activeFilter = state.tokenQuery.trim() !== '' || state.tokenFilter !== 'all';
  const listSummary = combinedPaged
    ? `共 ${filtered.length} 个 Key${pageCount > 1 ? `，分 ${pageCount} 页` : ''}`
    : `当前显示 ${preview.length} / ${filtered.length} 个；完整清单随时可查`;
  const list = !all.length
    ? '<div class="empty-box"><strong>这个账号还没有上游 Key</strong><p>新增第一个 Key 后，这里会显示它的分组、配额与状态。</p><button type="button" class="btn small" data-action="demo" data-label="新增上游 Key">＋ 新增上游 Key</button></div>'
    : !filtered.length
      ? '<div class="empty-box"><strong>没有匹配的 Key</strong><p>换一个名称，或清除当前筛选。</p><button type="button" class="btn small" data-action="clear-token-filters">清除 Key 筛选</button></div>'
      : combinedPaged
        ? `${tokenTableHtml(preview, `${account.name} 的上游 Key`)}${pagerHtml(filtered.length, safePage, pageSize, 'key-page', '个')}`
        : `${tokenTableHtml(preview, `${account.name} 的上游 Key`)}
         ${remaining.length ? `<button type="button" class="overflow" data-action="view-all-keys" data-account-id="${account.id}">
             <span class="overflow-count">+${remaining.length}</span>
             <span class="overflow-copy"><b>还有 ${remaining.length} 个 Key 未显示</b><small>${remaining.filter((token) => token.enabled).length} 个启用 · ${remaining.filter((token) => !token.enabled).length} 个停用</small></span>
             <span class="overflow-action">查看全部 ${filtered.length} 个 →</span>
           </button>` : `<div class="allshown">已显示${activeFilter ? '筛选出的' : '该账号的全部'} ${filtered.length} 个 Key</div>`}`;
  return `<header class="stage-head">
      <div class="stage-ident">
        <span class="avatar avatar-lg" aria-hidden="true">${esc(initialOf(account.name))}</span>
        <div>
          <div class="stage-title"><h2>${esc(account.name)}</h2><span class="stage-site" title="所属站点">${esc(account.siteName)}</span>${statusOf(account.enabled)}</div>
          <p class="stage-meta"><span>${account.hasManagementCredential ? '管理凭证已配置' : '管理凭证未配置'}</span><i></i><span>余额 ${moneyHtml(account.balance)}</span><i></i><span>今日消耗 ${moneyHtml(account.todayCost, { cost: true })}</span><i></i><span>同步于 ${fmtDateTime(account.costSyncedAt)}</span></p>
        </div>
      </div>
      <div class="stage-actions"><button type="button" class="btn quiet small" data-action="demo" data-label="同步与设置">同步与设置</button><button type="button" class="btn small" data-action="demo" data-label="新增上游 Key">＋ 新增 Key</button></div>
    </header>
    <div class="stage-list-head">
      <div class="listheading"><h3>Key 清单 <span class="count-badge">${filtered.length}</span></h3><p>${listSummary}</p></div>
      <div class="stage-filters">${tokenFilterBar('tokenSearch', state.tokenFilter, counts, state.tokenQuery, 'main')}</div>
    </div>
    ${list}`;
}
function workbench01Html() {
  const visibleAccounts = getFilteredAccounts();
  const siteOptions = DATA.sites.map((site) => `<option value="${site.id}"${String(site.id) === state.accountSite ? ' selected' : ''}>${esc(site.name)}</option>`).join('');
  return `<div class="workbench">
      <aside class="account-rail" aria-label="账号列表与筛选">
        <div class="rail-head"><h2>账号</h2><span class="count-badge">${visibleAccounts.length}</span><span class="rail-sub">按 Key 数排序</span></div>
        <div class="rail-tools">
          ${searchBox('accountSearch', '搜索账号或站点', state.accountQuery)}
          <select id="accountSite" aria-label="按站点筛选账号"><option value="all"${state.accountSite === 'all' ? ' selected' : ''}>全部站点</option>${siteOptions}</select>
        </div>
        ${state.accountQuery.trim() !== '' || state.accountSite !== 'all' ? '<button type="button" class="linklike rail-clear" data-action="clear-account-filters">清除账号筛选</button>' : ''}
        <div class="account-list">${accountRailHtml()}</div>
      </aside>
      <section class="account-stage" id="accountStage" aria-live="polite">${renderAccountStage01()}</section>
    </div>`;
}
function renderAccounts01() {
  ensureV1Selection();
  const counts = accountStatusCounts();
  return `<section class="page-head hero accounts-hero">
      <div>
        <span class="eyebrow">UPSTREAM · ACCOUNTS</span>
        <div class="page-heading-title"><h1>账号</h1><span class="head-count">${counts.total} 个账号</span><span class="head-count quiet">${DATA.totals.tokenCount} 个 Key</span></div>
        <p class="lead">集中查看 ${counts.total} 个站点下的账号与上游 Key；在左侧切换账号，右侧直接管理它的 Key。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn quiet" data-action="sync-all-accounts">同步全部账号</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增账号">＋ 新增账号</button>
      </div>
    </section>
    ${workbench01Html()}`;
}

/* --- 02 · Sites + Account ledger ----------------------------------------- */
function siteRibbonHtml() {
  const counts = siteStatusCounts();
  const totals = DATA.totals;
  return `<section class="ribbon" aria-label="站点概况">
      <div class="ribbon-item"><div class="ribbon-label">站点总数</div><div class="ribbon-value">${counts.total}</div><div class="ribbon-note">已登记的接入站点</div></div>
      <div class="ribbon-item"><div class="ribbon-label">已启用站点</div><div class="ribbon-value">${counts.enabled}</div><div class="ribbon-note">停用 ${counts.total - counts.enabled} 个 · 启用 ≠ 可用</div></div>
      <div class="ribbon-item"><div class="ribbon-label">上游余额合计 (USD)</div><div class="ribbon-value">${moneyHtml(totals.totalBalance)}</div><div class="ribbon-note">${siteSnapshotCount()} 个站点快照齐全</div></div>
      <div class="ribbon-item"><div class="ribbon-label">今日消耗合计 (USD)</div><div class="ribbon-value">${moneyHtml(totals.totalTodayCost, { cost: true })}</div><div class="ribbon-note">业务时区今日 · 上游管理快照</div></div>
    </section>`;
}
function renderSites02() {
  const counts = siteStatusCounts();
  return `<section class="page-head">
      <div>
        <span class="eyebrow">UPSTREAM · SITE REGISTRY</span>
        <div class="page-heading-title"><h1>站点</h1><span class="head-count">${counts.total} 个站点</span></div>
        <p class="lead">先把站点看明白：接入、启停、上游余额与快照时间。账号和 Key 的明细不挤在这一页。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn" data-action="sync-all-sites">同步全部站点</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增站点">＋ 新增站点</button>
      </div>
    </section>
    ${siteRibbonHtml()}
    <section class="panel list-panel">${siteFilters().replace('class="toolbar ', 'class="toolbar ')}${siteTableSection().replace('sites-table', 'site-table')}</section>`;
}
function renderSitesCombined() {
  const counts = siteStatusCounts();
  return `<section class="page-head hero combined-hero">
      <div class="combined-hero-copy">
        <div class="combined-hero-titlerow">
          <span class="eyebrow">UPSTREAM · SITES</span>
          <div class="page-heading-title"><h1>站点</h1><span class="head-count">${counts.total} 个站点</span><span class="head-count quiet">${counts.enabled} 个启用</span></div>
        </div>
        <p class="lead">站点接入与余额快照只在这里；账号和上游 Key 已归到独立的「账号」页，不在站点列表里下钻。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn quiet" data-action="sync-all-sites">同步全部站点</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增站点">＋ 新增站点</button>
      </div>
    </section>
    <div class="v2 combined-ribbon">${siteRibbonHtml()}</div>
    <section class="panel sites-panel">${siteFilters()}${siteTableSection()}</section>`;
}
function accountTableHtml(accounts) {
  if (!accounts.length) {
    return `<div class="empty-box"><strong>没有匹配的账号</strong><p>换个关键字，或清除站点、状态筛选。</p><button type="button" class="btn small" data-action="clear-account-filters">清除筛选</button></div>`;
  }
  const combinedPaged = OPTION === 4;
  const pageSize = combinedPaged ? COMBINED_LEDGER_PAGE_SIZE : accounts.length;
  const pageCount = combinedPaged ? Math.max(1, Math.ceil(accounts.length / pageSize)) : 1;
  const safePage = combinedPaged ? Math.min(Math.max(1, state.ledgerPage), pageCount) : 1;
  if (combinedPaged) state.ledgerPage = safePage;
  const visibleAccounts = combinedPaged
    ? accounts.slice((safePage - 1) * pageSize, safePage * pageSize)
    : accounts;
  const rows = visibleAccounts.map((account) => {
    const counts = tokenCounts(account.id);
    return `<tr>
      <td><div class="account-cell"><span class="account-avatar" aria-hidden="true">${esc(initialOf(account.name))}</span><div><strong title="${esc(account.name)}">${esc(account.name)}</strong><small>${esc(account.siteName)} · ${esc((siteById.get(account.siteId) || {}).platform || '')}</small></div></div></td>
      <td><span class="credential${account.hasManagementCredential ? '' : ' missing'}">${account.hasManagementCredential ? '已配置' : '未配置'}</span></td>
      <td class="right"><div class="balance-stack">${moneyHtml(account.balance)}<small>今日 ${moneyHtml(account.todayCost, { cost: true })}</small></div></td>
      <td class="right"><div class="key-count"><strong>${counts.total}<small>个</small></strong><small>${counts.enabled} 启用 · ${counts.total - counts.enabled} 停用</small></div></td>
      <td><div class="sync-cell"><span>${fmtDateTime(account.costSyncedAt)}</span><small>数据时间</small></div></td>
      <td>${statusOf(account.enabled)}</td>
      <td><div class="row-actions" style="justify-content:flex-end"><button type="button" class="link-btn" data-action="open-account-keys" data-account-id="${account.id}">查看 Key</button><button type="button" class="link-btn" data-action="demo" data-label="同步与设置">同步与设置</button><button type="button" class="icon-btn" data-action="demo" data-label="更多账号操作" aria-label="${esc(account.name)} 的更多账号操作">⋯</button></div></td>
    </tr>`;
  }).join('');
  const footer = combinedPaged
    ? pagerHtml(accounts.length, safePage, pageSize, 'ledger-page', '个')
    : `<div class="table-foot"><span>共 ${accounts.length} 个账号 · 点「查看 Key」打开账号工作台</span><span class="page-btns"><span class="page-btn is-current">1</span></span></div>`;
  return `<div class="table-wrap"><table class="data-table account-table" aria-label="账号列表">
    <thead><tr>
      <th>账号</th>
      <th style="width:115px">管理凭证</th>
      <th class="right" style="width:210px">余额 / 今日消耗 (USD)</th>
      <th class="right" style="width:112px">Key 数</th>
      <th style="width:165px">数据时间</th>
      <th style="width:84px">状态</th>
      <th class="right" style="width:210px">操作</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  ${footer}`;
}
function accountsRibbonHtml() {
  const counts = accountStatusCounts();
  return `<section class="ribbon" aria-label="账号概况">
      <div class="ribbon-item"><div class="ribbon-label">账号总数</div><div class="ribbon-value">${counts.total}</div><div class="ribbon-note">跨 ${DATA.sites.length} 个站点</div></div>
      <div class="ribbon-item"><div class="ribbon-label">上游 Key</div><div class="ribbon-value">${DATA.totals.tokenCount}</div><div class="ribbon-note">${totalEnabledTokens()} 个启用 · ${DATA.totals.tokenCount - totalEnabledTokens()} 个停用</div></div>
      <div class="ribbon-item"><div class="ribbon-label">管理凭证</div><div class="ribbon-value">${DATA.totals.credentialConfiguredCount} / ${counts.total}</div><div class="ribbon-note">已配置管理凭证的账号</div></div>
      <div class="ribbon-item"><div class="ribbon-label">今日消耗 (USD)</div><div class="ribbon-value">${moneyHtml(DATA.totals.totalTodayCost, { cost: true })}</div><div class="ribbon-note">业务时区今日 · 上游管理快照</div></div>
    </section>`;
}
function ledger02Html(combined = false) {
  const accounts = getFilteredAccounts();
  return `<div class="v2 ledger-view">
    <section class="panel list-panel accounts-panel">
      ${accountFilters()}
      ${accountTableHtml(accounts)}
    </section>
    <div class="inline-note"><b>Key 明细不塞进这张表。</b> ${combined ? '每行「查看 Key」会切回「双栏工作台」并选中这个账号；Key 清单底部用分页，每页按窗口高度显示 3–7 个。' : '每行「查看 Key」打开右侧的账号工作台；首屏只列 7 个 Key，其余数量与完整清单都会明确显示。'}</div>
  </div>`;
}
function renderAccounts02() {
  const counts = accountStatusCounts();
  return `<section class="page-head">
      <div>
        <span class="eyebrow">UPSTREAM · ACCOUNT LEDGER</span>
        <div class="page-heading-title"><h1>账号</h1><span class="head-count">${counts.total} 个账号</span><span class="head-count quiet">${DATA.totals.tokenCount} 个 Key</span></div>
        <p class="lead">先按账号找：站点、余额、Key 数和数据时间都在这一张表里；点「查看 Key」后，用现布局的账号工作台看明细。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn" data-action="sync-all-accounts">同步全部账号</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增账号">＋ 新增账号</button>
      </div>
    </section>
    ${accountsRibbonHtml()}
    ${ledger02Html()}`;
}

/* --- 04 · 01 + 02 combined view ----------------------------------------- */
function viewSwitchHtml() {
  const item = (view, label) => `<button type="button" class="${state.accountView === view ? 'is-active' : ''}" data-action="switch-account-view" data-view="${view}" aria-pressed="${state.accountView === view}">${label}</button>`;
  return `<div class="view-switch" role="group" aria-label="账号页视图切换">${item('workbench', '双栏工作台')}${item('ledger', '账号台账')}</div>`;
}
function renderAccountsCombined() {
  ensureV1Selection();
  const counts = accountStatusCounts();
  return `<section class="page-head hero accounts-hero combined-hero">
      <div class="combined-hero-copy">
        <div class="combined-hero-titlerow">
          <span class="eyebrow">UPSTREAM · ACCOUNTS · 01 + 02</span>
          <div class="page-heading-title"><h1>账号</h1><span class="head-count">${counts.total} 个账号</span><span class="head-count quiet">${DATA.totals.tokenCount} 个 Key</span></div>
        </div>
        <p class="lead">同一页手动切换：「双栏工作台」日常看 Key；「账号台账」横向找账号，点「查看 Key」会切回并选中这个账号。</p>
      </div>
      <div class="head-actions">
        ${viewSwitchHtml()}
        <button type="button" class="btn quiet" data-action="sync-all-accounts">同步全部账号</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增账号">＋ 新增账号</button>
      </div>
    </section>
    <div class="v2 combined-ribbon">${accountsRibbonHtml()}</div>
    ${state.accountView === 'ledger' ? ledger02Html(true) : workbench01Html()}`;
}

/* --- 03 · Sites ---------------------------------------------------------- */
function renderSiteCards(sites) {
  return sites.map((site) => `<article class="site-card" style="--site-color:${siteColor(site.id)}">
    <div class="site-card-top">
      <div class="site-card-title"><h2 title="${esc(site.name)}">${esc(site.name)}</h2><span class="platform-tag">${esc(site.platform)}</span></div>
      <div class="status-line">${statusOf(site.enabled)}<button type="button" class="switch" role="switch" aria-checked="${site.enabled}" aria-label="切换 ${esc(site.name)} 的启用状态" data-action="toggle-site" data-id="${site.id}"></button></div>
    </div>
    <div class="site-url"><span title="${esc(site.baseUrl)}">${esc(site.baseUrl)}</span><button type="button" class="copy-btn" data-action="copy" data-text="${esc(site.baseUrl)}" aria-label="复制 ${esc(site.name)} 的根地址" title="复制根地址">${IC.copy}</button></div>
    <div class="site-card-metrics">
      <div><small>账号</small><b>${site.accounts === null || site.accounts === undefined ? '—' : site.accounts}</b></div>
      <div><small>余额 (USD)</small><b>${moneyHtml(site.balance)}</b></div>
      <div><small>今日消耗 (USD)</small><b>${moneyHtml(site.todayCost, { cost: true })}</b></div>
    </div>
    <div class="site-card-foot"><span class="foot-time">数据时间 ${fmtShort(site.snapshotSyncedAt)}</span><div class="foot-actions"><button type="button" class="link-btn" data-action="sync-site" data-site-id="${site.id}">同步</button><button type="button" class="icon-btn" data-action="site-more" data-site-id="${site.id}" aria-label="${esc(site.name)} 的更多站点操作" title="更多站点操作">⋯</button></div></div>
  </article>`).join('');
}
function renderSites03() {
  const sites = getFilteredSites();
  const counts = siteStatusCounts();
  return `<section class="page-head">
      <div>
        <span class="eyebrow">UPSTREAM · SITE DIRECTORY</span>
        <div class="page-heading-title"><h1>站点</h1><span class="head-count">${counts.total} 个站点</span></div>
        <p class="lead">只展示站点本身的接入信息和快照；想管账号或 Key，从左侧「账号」进入，不在站点卡片里层层下钻。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn" data-action="sync-all-sites">同步全部站点</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增站点">＋ 新增站点</button>
      </div>
    </section>
    <div class="intro-strip" aria-label="站点概况"><span><b>${counts.total}</b> 个站点</span><i class="intro-sep"></i><span><b>${counts.enabled}</b> 个启用</span><i class="intro-sep"></i><span>余额合计 ${moneyHtml(DATA.totals.totalBalance)}</span><i class="intro-sep"></i><span>今日消耗 ${moneyHtml(DATA.totals.totalTodayCost, { cost: true })}</span></div>
    <div class="card-toolbar">
      ${searchBox('siteSearch', '按名称、平台或根地址搜索站点', state.siteQuery)}
      <div class="chip-group" role="group" aria-label="按启停状态筛选站点">${['all', 'enabled', 'disabled'].map((value) => {
        const label = value === 'all' ? '全部' : value === 'enabled' ? '启用' : '停用';
        const count = value === 'all' ? counts.total : value === 'enabled' ? counts.enabled : counts.total - counts.enabled;
        return `<button type="button" class="chip${state.siteState === value ? ' is-active' : ''}" data-action="site-state" data-state="${value}" aria-pressed="${state.siteState === value}">${label} <b>${count}</b></button>`;
      }).join('')}</div>
      ${state.siteQuery || state.siteState !== 'all' ? '<button type="button" class="linklike" data-action="clear-site-filters">清除筛选</button>' : ''}
      <div class="toolbar-spacer"></div>
      <span class="toolbar-count">显示 <b>${sites.length}</b> / ${counts.total} 个站点</span>
    </div>
    ${sites.length ? `<div class="site-grid">${renderSiteCards(sites)}</div>` : `<div class="panel"><div class="empty-box"><strong>没有匹配的站点</strong><p>换一个关键字，或清除当前筛选后再看。</p><button type="button" class="btn small" data-action="clear-site-filters">清除筛选</button></div></div>`}`;
}

/* --- 03 · Site-grouped accounts ----------------------------------------- */
function accountTileHtml(account) {
  const site = siteById.get(account.siteId);
  const counts = tokenCounts(account.id);
  const percentage = counts.total ? Math.round((counts.enabled / counts.total) * 100) : 0;
  return `<div class="account-tile">
    <div class="tile-head">
      <span class="account-avatar" aria-hidden="true">${esc(initialOf(account.name))}</span>
      <div class="tile-copy"><h3 title="${esc(account.name)}">${esc(account.name)}</h3><p>${account.hasManagementCredential ? '管理凭证已配置' : '管理凭证未配置'} · 同步于 ${fmtShort(account.costSyncedAt)}</p></div>
      ${statusOf(account.enabled)}
    </div>
    <div class="tile-metrics">
      <div><span>Key</span><strong>${counts.total}</strong></div>
      <div><span>启用</span><strong>${counts.enabled}</strong></div>
      <div><span>余额 (USD)</span><strong>${moneyHtml(account.balance)}</strong></div>
      <div><span>今日消耗 (USD)</span><strong>${moneyHtml(account.todayCost, { cost: true })}</strong></div>
    </div>
    <div class="tile-usage"><div class="usage-track" aria-hidden="true"><i style="width:${percentage}%"></i></div><span class="usage-text">${counts.enabled} / ${counts.total} 启用</span></div>
    <div class="tile-foot"><span class="tile-time">数据时间 ${fmtShort(account.costSyncedAt)}</span><div class="tile-actions"><button type="button" class="link-btn" data-action="demo" data-label="同步与设置">同步与设置</button><button type="button" class="btn small key-link" data-action="open-account-keys" data-account-id="${account.id}">查看 Key <span aria-hidden="true">→</span></button></div></div>
  </div>`;
}
function renderAccounts03() {
  const accounts = getFilteredAccounts();
  const counts = accountStatusCounts();
  const groups = DATA.sites.map((site) => ({ site, accounts: accounts.filter((account) => account.siteId === site.id) }))
    .filter((group) => group.accounts.length);
  const groupHtml = groups.map(({ site, accounts: groupAccounts }) => `<article class="group-card" style="--site-color:${siteColor(site.id)}">
      <header class="group-head"><div class="group-title"><span class="site-swatch" aria-hidden="true">${esc(initialOf(site.name))}</span><h2>${esc(site.name)}</h2><span class="platform-tag">${esc(site.platform)}</span></div><span class="group-count">${groupAccounts.length} 个账号</span></header>
      ${groupAccounts.map(accountTileHtml).join('')}
    </article>`).join('');
  return `<section class="page-head">
      <div>
        <span class="eyebrow">UPSTREAM · ACCOUNTS BY SITE</span>
        <div class="page-heading-title"><h1>账号</h1><span class="head-count">${counts.total} 个账号</span><span class="head-count quiet">${DATA.totals.tokenCount} 个 Key</span></div>
        <p class="lead">按站点分组看账号：每张卡先把 Key 数、启用数、余额和今日消耗放在表面；需要操作时再打开「查看 Key」工作台。</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn" data-action="sync-all-accounts">同步全部账号</button>
        <button type="button" class="btn primary" data-action="demo" data-label="新增账号">＋ 新增账号</button>
      </div>
    </section>
    <div class="card-toolbar">
      ${searchBox('accountSearch', '搜索账号或站点', state.accountQuery)}
      <select id="accountSite" class="select" aria-label="按站点筛选账号"><option value="all"${state.accountSite === 'all' ? ' selected' : ''}>全部站点</option>${DATA.sites.map((site) => `<option value="${site.id}"${String(site.id) === state.accountSite ? ' selected' : ''}>${esc(site.name)}</option>`).join('')}</select>
      <div class="chip-group" role="group" aria-label="按账号状态筛选">${['all', 'enabled', 'disabled'].map((value) => {
        const label = value === 'all' ? '全部账号' : value === 'enabled' ? '启用' : '停用';
        const count = value === 'all' ? counts.total : value === 'enabled' ? counts.enabled : counts.total - counts.enabled;
        return `<button type="button" class="chip${state.accountState === value ? ' is-active' : ''}" data-action="account-state" data-state="${value}" aria-pressed="${state.accountState === value}">${label} <b>${count}</b></button>`;
      }).join('')}</div>
      ${state.accountQuery || state.accountSite !== 'all' || state.accountState !== 'all' ? '<button type="button" class="linklike" data-action="clear-account-filters">清除筛选</button>' : ''}
      <div class="toolbar-spacer"></div>
      <span class="toolbar-count">显示 <b>${accounts.length}</b> / ${counts.total} 个账号</span>
    </div>
    ${groupHtml ? `<div class="group-grid">${groupHtml}</div>` : `<div class="panel"><div class="empty-box"><strong>没有匹配的账号</strong><p>换个关键字，或清除站点、状态筛选。</p><button type="button" class="btn small" data-action="clear-account-filters">清除筛选</button></div></div>`}`;
}

/* --- Shared overlay workbench -------------------------------------------- */
function overlayAccount() {
  if (!state.overlay) return null;
  return accountById.get(state.overlay.accountId) || null;
}
function renderOverlay() {
  if (!state.overlay) return '';
  const account = overlayAccount();
  if (!account) return '';
  const all = tokensByAccount.get(account.id) || [];
  const counts = tokenCounts(account.id);
  const filtered = tokensMatching(all, state.overlay.query, state.overlay.filter);
  const remaining = filtered.slice(7);
  const expanded = state.overlay.expanded;
  const preview = expanded ? filtered : filtered.slice(0, 7);
  const activeFilter = state.overlay.query.trim() !== '' || state.overlay.filter !== 'all';
  const title = state.overlay.mode === 'all' ? '完整 Key 清单' : '账号工作台';
  const meta = state.overlay.mode === 'all'
    ? `${esc(account.name)} 的全部上游 Key`
    : `${esc(account.siteName)} · ${counts.total} 个 Key · ${counts.enabled} 个启用`;
  const keyList = !all.length
    ? '<div class="empty-box"><strong>这个账号还没有上游 Key</strong><p>新增第一个 Key 后，这里会显示它的分组、配额与状态。</p></div>'
    : !filtered.length
      ? '<div class="empty-box"><strong>没有匹配的 Key</strong><p>换一个名称，或清除当前筛选。</p><button type="button" class="btn small" data-action="overlay-clear-filters">清除 Key 筛选</button></div>'
      : `${tokenTableHtml(preview, `${account.name} 的上游 Key`)}
         ${!expanded && remaining.length ? `<button type="button" class="drawer-overflow" data-action="expand-overlay"><span><b>还有 ${remaining.length} 个 Key 未显示</b><small>${remaining.filter((token) => token.enabled).length} 个启用 · ${remaining.filter((token) => !token.enabled).length} 个停用</small></span><span>查看全部 ${filtered.length} 个 →</span></button>` : ''}
         ${expanded && filtered.length ? `<div class="drawer-allshown">已显示${activeFilter ? '筛选出的' : '全部'} ${filtered.length} 个 Key</div>` : ''}`;
  return `<div class="overlay-backdrop" data-action="close-overlay" aria-hidden="true"></div>
    <aside class="key-drawer" role="dialog" aria-modal="true" aria-labelledby="drawerTitle" tabindex="-1">
      <header class="drawer-head">
        <div><span class="eyebrow">UPSTREAM · KEY WORKBENCH</span><h2 id="drawerTitle">${title}</h2><p><span class="drawer-site">${esc(account.siteName)}</span>${meta}</p></div>
        <button type="button" class="drawer-close" data-action="close-overlay" aria-label="关闭账号工作台">×</button>
      </header>
      <div class="drawer-accountbar">
        <div class="account-line"><strong>${esc(account.name)}</strong><i></i>${statusOf(account.enabled)}<i></i><span>${account.hasManagementCredential ? '管理凭证已配置' : '管理凭证未配置'}</span><i></i><span>余额 ${moneyHtml(account.balance)}</span><i></i><span>今日消耗 ${moneyHtml(account.todayCost, { cost: true })}</span><i></i><span>同步于 ${fmtDateTime(account.costSyncedAt)}</span></div>
        <div class="drawer-actions"><button type="button" class="btn quiet small" data-action="demo" data-label="同步与设置">同步与设置</button><button type="button" class="btn small" data-action="demo" data-label="新增上游 Key">＋ 新增 Key</button></div>
      </div>
      <div class="drawer-listhead">
        <div><h3>Key 清单 <span class="count-badge">${filtered.length}</span></h3><p>当前显示 ${preview.length} / ${filtered.length} 个；完整清单随时可查</p></div>
        <div class="drawer-tools">${tokenFilterBar('overlaySearch', state.overlay.filter, counts, state.overlay.query, 'overlay')}</div>
      </div>
      <div class="drawer-table-wrap">${keyList}</div>
      <div class="drawer-footnote">这是本地设计原型：数据来自真实快照，金额与时间按原值展示，不含任何密钥或管理令牌。</div>
    </aside>`;
}

/* --- Render + events ------------------------------------------------------ */
function renderMain() {
  if (PAGE === 'sites') {
    if (OPTION === 1) return renderSites01();
    if (OPTION === 2) return renderSites02();
    if (OPTION === 4) return renderSitesCombined();
    return renderSites03();
  }
  if (OPTION === 1) return renderAccounts01();
  if (OPTION === 2) return renderAccounts02();
  if (OPTION === 4) return renderAccountsCombined();
  return renderAccounts03();
}
function renderAll() {
  const main = document.getElementById('main');
  main.innerHTML = renderMain();
  const overlayRoot = document.getElementById('overlayRoot');
  overlayRoot.innerHTML = renderOverlay();
  document.body.classList.toggle('has-overlay', Boolean(state.overlay));
}
function rerenderKeepingFocus() {
  const active = document.activeElement;
  const activeId = active && active.id ? active.id : null;
  let selectionStart = null;
  let selectionEnd = null;
  try {
    if (active && typeof active.selectionStart === 'number') {
      selectionStart = active.selectionStart;
      selectionEnd = active.selectionEnd;
    }
  } catch (_) {
    /* selection is not available on every input type */
  }
  const scrollY = window.scrollY;
  renderAll();
  if (activeId) {
    const next = document.getElementById(activeId);
    if (next) {
      next.focus({ preventScroll: true });
      if (selectionStart !== null) {
        try { next.setSelectionRange(selectionStart, selectionEnd); } catch (_) { /* noop */ }
      }
    }
  }
  window.scrollTo({ top: scrollY, behavior: 'instant' });
}
function openOverlay(accountId, mode) {
  state.overlay = mode === 'all'
    ? { accountId, query: '', filter: 'all', expanded: true, mode: 'all' }
    : { accountId, query: '', filter: 'all', expanded: false, mode: 'account' };
  renderAll();
  const drawer = document.querySelector('.key-drawer');
  if (drawer) drawer.focus({ preventScroll: true });
}
function closeOverlay() {
  state.overlay = null;
  renderAll();
}
function syncViewUrl() {
  if (OPTION !== 4 || PAGE !== 'accounts') return;
  const next = new URL(window.location.href);
  next.searchParams.delete('open');
  if (state.accountView === 'ledger') {
    next.searchParams.set('view', 'ledger');
    next.searchParams.delete('account');
  } else {
    next.searchParams.set('view', 'workbench');
    if (state.selectedId != null) next.searchParams.set('account', String(state.selectedId));
  }
  window.history.replaceState(null, '', next.href);
}
function notify(message) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('is-visible');
  window.clearTimeout(notify.timer);
  notify.timer = window.setTimeout(() => toast.classList.remove('is-visible'), 2300);
}
function copyText(text) {
  const fallback = () => {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (_) { /* noop */ }
    area.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => notify('已复制根地址')).catch(() => {
      fallback();
      notify('已复制根地址');
    });
  } else {
    fallback();
    notify('已复制根地址');
  }
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-action]');
  if (!trigger) return;
  const action = trigger.dataset.action;
  if (action === 'site-state') {
    state.siteState = trigger.dataset.state;
    state.sitePage = 1;
    rerenderKeepingFocus();
  } else if (action === 'account-state') {
    state.accountState = trigger.dataset.state;
    state.ledgerPage = 1;
    rerenderKeepingFocus();
  } else if (action === 'switch-account-view') {
    const nextView = trigger.dataset.view === 'ledger' ? 'ledger' : 'workbench';
    if (nextView === state.accountView) return;
    state.accountView = nextView;
    state.overlay = null;
    if (nextView === 'workbench') {
      state.accountState = 'all';
      ensureV1Selection();
    }
    renderAll();
    syncViewUrl();
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (action === 'key-page') {
    state.keyPage = Number(trigger.dataset.page);
    renderAll();
  } else if (action === 'ledger-page') {
    state.ledgerPage = Number(trigger.dataset.page);
    renderAll();
  } else if (action === 'site-page') {
    state.sitePage = Number(trigger.dataset.page);
    renderAll();
  } else if (action === 'clear-site-filters') {
    state.siteQuery = '';
    state.siteState = 'all';
    state.sitePage = 1;
    renderAll();
  } else if (action === 'clear-account-filters') {
    state.accountQuery = '';
    state.accountSite = 'all';
    state.accountState = 'all';
    state.ledgerPage = 1;
    rerenderKeepingFocus();
  } else if (action === 'token-filter') {
    if (state.overlay && trigger.closest('.key-drawer')) {
      state.overlay.filter = trigger.dataset.filter;
    } else {
      state.tokenFilter = trigger.dataset.filter;
      state.keyPage = 1;
    }
    rerenderKeepingFocus();
  } else if (action === 'clear-token-filters') {
    state.tokenQuery = '';
    state.tokenFilter = 'all';
    state.keyPage = 1;
    rerenderKeepingFocus();
  } else if (action === 'overlay-clear-filters') {
    if (state.overlay) {
      state.overlay.query = '';
      state.overlay.filter = 'all';
      rerenderKeepingFocus();
    }
  } else if (action === 'select-account') {
    state.selectedId = Number(trigger.dataset.id);
    state.tokenQuery = '';
    state.tokenFilter = 'all';
    state.keyPage = 1;
    renderAll();
    syncViewUrl();
  } else if (action === 'toggle-site') {
    const site = DATA.sites.find((item) => item.id === Number(trigger.dataset.id));
    if (!site) return;
    site.enabled = !site.enabled;
    renderAll();
    notify(`已${site.enabled ? '启用' : '停用'}站点「${site.name}」（原型进行本地状态切换）`);
  } else if (action === 'toggle-token') {
    const token = tokenList.find((item) => item.id === Number(trigger.dataset.id));
    if (!token) return;
    token.enabled = !token.enabled;
    renderAll();
    notify(`已${token.enabled ? '启用' : '停用'}上游 Key「${token.name}」（原型仅改本地状态）`);
  } else if (action === 'view-all-keys') {
    openOverlay(Number(trigger.dataset.accountId), 'all');
  } else if (action === 'open-account-keys') {
    if (OPTION === 4) {
      const accountId = Number(trigger.dataset.accountId);
      if (!accountById.has(accountId)) return;
      state.selectedId = accountId;
      state.accountView = 'workbench';
      state.accountState = 'all';
      state.tokenQuery = '';
      state.tokenFilter = 'all';
      state.keyPage = 1;
      state.overlay = null;
      renderAll();
      syncViewUrl();
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else {
      openOverlay(Number(trigger.dataset.accountId), 'account');
    }
  } else if (action === 'expand-overlay' && state.overlay) {
    state.overlay.expanded = true;
    renderAll();
  } else if (action === 'close-overlay') {
    closeOverlay();
  } else if (action === 'copy') {
    copyText(trigger.dataset.text || '');
  } else if (action === 'sync-all-sites') {
    notify('已触发「同步全部站点」（设计原型，无真实网络请求）');
  } else if (action === 'sync-all-accounts') {
    notify('已触发「同步全部账号」（设计原型，无真实网络请求）');
  } else if (action === 'sync-site') {
    const site = siteById.get(Number(trigger.dataset.siteId));
    notify(`已触发「同步站点${site ? ` · ${site.name}` : ''}」（设计原型，无真实网络请求）`);
  } else if (action === 'site-more') {
    const site = siteById.get(Number(trigger.dataset.siteId));
    notify(`「${site ? site.name : '站点'}」的更多菜单保留编辑、删除；原型不展开`);
  } else if (action === 'demo') {
    notify(`原型演示 · ${trigger.dataset.label || '该操作'}`);
  }
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (!target || !target.id) return;
  if (target.id === 'siteSearch') {
    state.siteQuery = target.value;
    state.sitePage = 1;
    rerenderKeepingFocus();
  } else if (target.id === 'accountSearch') {
    state.accountQuery = target.value;
    state.ledgerPage = 1;
    rerenderKeepingFocus();
  } else if (target.id === 'accountSite') {
    state.accountSite = target.value;
    state.ledgerPage = 1;
    rerenderKeepingFocus();
  } else if (target.id === 'tokenSearch') {
    state.tokenQuery = target.value;
    state.keyPage = 1;
    rerenderKeepingFocus();
  } else if (target.id === 'overlaySearch' && state.overlay) {
    state.overlay.query = target.value;
    rerenderKeepingFocus();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.overlay) {
    event.preventDefault();
    closeOverlay();
  }
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  if (OPTION !== 4 || PAGE !== 'accounts') return;
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => renderAll(), 120);
});

renderAll();
syncViewUrl();

/* Shared data helpers and restrained shell behavior for the three subpage proposals. */
const SNAP = "__SNAPSHOT_JSON__";
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const int = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (n, d, digits = 1) => (d ? ((n / d) * 100).toFixed(digits) : (0).toFixed(digits));
const rateOf = (u) => u.rate.current ?? u.rate.min ?? null;
const CLASSES = ['input', 'output', 'cacheRead', 'cacheCreation'];
const CLASS_LABEL = { input: '输入', output: '输出', cacheRead: '缓存读', cacheCreation: '缓存写' };
const DIR_LABEL = { flat: '持平', tiered: '并行档位', mixed: '多价并存', up: '涨价', down: '降价' };
const FLAG_LABEL = { raised: '涨价', lowered: '降价', tiered: '并行档位', mixed: '多价并存', above_peers: '高于同侪', above_configured: '高于配置价', rate_changed: '倍率变动' };
const ALERT_DIRS = new Set(['tiered', 'mixed', 'up', 'down']);
const PAGE_SIZE = 10;
const RECORD_FILTERS = [['all', '全部'], ['mismatch', '校验偏差'], ['long', '长上下文'], ['priority', 'Priority']];

function money(value, digits) {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return '—';
  const n = Number(value);
  if (n === 0) return '$0.00';
  const abs = Math.abs(n);
  const max = digits ?? (abs >= 1 ? 4 : abs >= 0.01 ? 4 : abs >= 0.001 ? 5 : 6);
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: max });
}
function costMoney(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  const max = Math.abs(n) >= 1 ? 2 : Math.abs(n) >= 0.01 ? 4 : 6;
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: max });
}
function detailMoney(value, max = 8) {
  if (value === null || value === undefined) return '—';
  return '$' + Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: max });
}
function shareText(share) {
  if (share > 0 && share < 100 && (share < 0.1 || share > 99.9)) return share.toFixed(3);
  return share < 10 ? share.toFixed(2) : share.toFixed(1);
}
function shortTime(iso) { return iso ? String(iso).replace('T', ' ').slice(0, 19) : '—'; }
function flaggedClasses(u) { return CLASSES.filter((cls) => ALERT_DIRS.has(u[cls].direction)); }
function rawVal(u, cls) { const c = u[cls]; return c.current === null || c.current === undefined ? null : Number(c.current); }
function currentEff(u, cls) {
  const c = u[cls];
  if (c.current === null || c.current === undefined || rateOf(u) === null) return null;
  return c.currentEffective !== null && c.currentEffective !== undefined ? Number(c.currentEffective) : Number(c.current) * Number(rateOf(u));
}
function weightedRaw(u, cls) { const w = u[cls].weighted; return w === null || w === undefined ? null : Number(w); }
function weightedEff(u, cls) {
  const w = weightedRaw(u, cls);
  return w === null || rateOf(u) === null ? null : w * Number(rateOf(u));
}
function tiersOf(win, u, cls) { return SNAP.derived.windows[win].keys[`${u.model}|${u.tokenId}`]?.classes?.[cls]?.tiers || []; }
function laneKeyOf(u) { return `${u.model}|${u.tokenId}`; }
function windowRecords(win) {
  const w = SNAP.windows[win];
  return SNAP.records.filter((r) => r.day >= w.start && r.day <= w.end);
}
function recordPassesFilter(r, filter) {
  if (filter === 'mismatch') return r.check !== 'ok';
  if (filter === 'long') return r.long === true;
  if (filter === 'priority') return r.tier === 'priority';
  return true;
}
function recordPassesQuery(r, q) {
  if (!q) return true;
  const hay = `${r.req} ${r.model} ${r.site} ${r.account} ${r.token} ${r.day} ${r.check} ${r.tier} ${downstreamKeyName(r.keyId)} ${r.keyId}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((part) => hay.includes(part));
}
function recordRowsHtml(items, baseLength) {
  if (!items.length) return `<tr><td colspan="11" class="empty-row">${baseLength ? '没有符合当前搜索或筛选条件的已对账记录。' : '所选窗口内还没有已对账的逐行记录。'}</td></tr>`;
  return items.map((r) => `<tr class="clickable" data-req="${r.req}" tabindex="0">
    <td class="mono nowrap" style="color:#6d6685">${shortTime(r.at)}</td>
    <td class="nowrap"><span class="mono" style="color:#554bd3;font-weight:600">#${r.req}</span>${r.long ? '<span class="tag info" style="height:18px;margin-left:5px;padding:0 4px;font-size:9px">长</span>' : ''}</td>
    <td><span class="mono strong" style="font-size:10.5px">${esc(r.model)}</span><span class="sub">${esc(r.site)} · ${esc(r.account)} · ${esc(r.token)}</span></td>
    <td><span class="tag primary" style="font-family:var(--mono);padding:0 6px">${esc(downstreamKeyName(r.keyId))}</span></td>
    <td class="num nowrap">${money(r.pIn)}</td><td class="num nowrap">${money(r.pOut)}</td>
    <td><span class="tag" style="font-family:var(--mono);padding:0 6px">× ${esc(r.rate)}</span></td>
    <td class="num nowrap strong">${detailMoney(r.actual, 8)}</td><td class="num nowrap muted">${detailMoney(r.listed, 6)}</td>
    <td><span class="tag ${r.check === 'ok' ? 'ok' : 'warn'}">${r.check === 'ok' ? '一致' : '倍率偏差'}</span></td>
    <td class="faint nowrap">${r.tier === 'priority' ? 'Priority' : (r.tier || '标准')}</td>
  </tr>`).join('');
}
function recordDrawerHtml(req) {
  const r = SNAP.records.find((x) => x.req === Number(req));
  if (!r) return '';
  const eq = [];
  const add = (label, tokens, price, cost) => { if (price !== null && price !== undefined) eq.push(`${label}：${int(tokens)} tok × ${money(price)} / 1M = ${cost === null || cost === undefined ? '—' : '$' + cost}`); };
  add('输入', r.in, r.pIn, r.cIn); add('输出', r.out, r.pOut, r.cOut); add('缓存读', r.cr, r.pCr, r.cCr); add('缓存写', r.cw, r.pCw, r.cCw);
  return `<div class="drawer-head"><div><h3>请求 #${r.req} · 单次计价</h3><p>${esc(r.model)} · ${esc(r.site)} / ${esc(r.account)} / ${esc(r.token)} · ${shortTime(r.at)}</p></div><button class="drawer-close" type="button" data-close aria-label="关闭">×</button></div><div class="drawer-body">
    ${r.check !== 'ok' ? '<div class="notice-box warn"><b>倍率校验存在极小分位差。</b> 页面保留上游实报金额，不按牌价重算抹平。</div>' : ''}
    <div class="metric-grid" style="margin-bottom:12px"><div class="metric-row"><span>上游直接实报 USD</span><b style="color:var(--primary);font-size:14px">${detailMoney(r.actual, 8)}</b></div><div class="metric-row"><span>倍率前标牌费用 USD</span><b>${detailMoney(r.listed, 8)}</b></div></div>
    <div class="drawer-section"><h4 class="drawer-section-title">本行单价算式</h4><div class="notice-box mono" style="line-height:1.95;color:#534b6b;font-size:10px">${esc(eq.join('\n')).replaceAll('\n', '<br>')}<br><span style="color:#a39bb4">注：上表为按牌价展开的标牌费用，实际费用取上游实报。</span></div></div>
    <div class="drawer-section"><h4 class="drawer-section-title">逐项字段</h4><div class="metric-grid">
      <div class="metric-row"><span>输入 Token</span><b>${int(r.in)}</b></div><div class="metric-row"><span>输出 Token</span><b>${int(r.out)}</b></div>
      <div class="metric-row"><span>缓存读 Token</span><b>${int(r.cr)}</b></div><div class="metric-row"><span>缓存写 Token</span><b>${int(r.cw)}</b></div>
      <div class="metric-row"><span>输入牌价 · 倍率前</span><b>${money(r.pIn)}</b></div><div class="metric-row"><span>输出牌价 · 倍率前</span><b>${money(r.pOut)}</b></div>
      <div class="metric-row"><span>缓存读牌价 · 倍率前</span><b>${money(r.pCr)}</b></div><div class="metric-row"><span>缓存写牌价 · 倍率前</span><b>${money(r.pCw)}</b></div>
      <div class="metric-row"><span>末档实付输入</span><b>${money(r.eIn)}</b></div><div class="metric-row"><span>末档实付输出</span><b>${money(r.eOut)}</b></div>
      <div class="metric-row"><span>倍率</span><b>${esc(r.rate ?? '—')}</b></div><div class="metric-row"><span>校验</span><b>${r.check === 'ok' ? '一致' : '倍率校验偏差'}</b></div>
      <div class="metric-row"><span>上游 Key</span><b>${esc(r.token)} · #${r.tokenId}</b></div><div class="metric-row"><span>下游 Key · 默认标准计费</span><b>${esc(downstreamKeyName(r.keyId))}${dKey(r.keyId)?.maxRate ? ` · 上限 ×${esc(dKey(r.keyId).maxRate)}` : ''}</b></div>
      <div class="metric-row"><span>服务档 / 长上下文</span><b>${r.tier === 'priority' ? 'Priority' : '标准'} / ${r.long ? '是' : '否'}</b></div>
    </div></div></div>`;
}
function openDrawer(rootId, html) {
  const root = $('#' + rootId);
  root.querySelector('.drawer').innerHTML = html;
  root.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeDrawer(rootId) {
  const root = $('#' + rootId);
  if (!root || root.hidden) return;
  root.hidden = true;
  if (!$$('.overlay-root').some((x) => !x.hidden)) document.body.style.overflow = '';
}

/* Shared shell interactions. These prototypes are deliberately offline. */
let toastTimer = null;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-show'), 3200);
}
function bindShell() {
  const toggle = $('#sidebarToggle');
  if (toggle) toggle.addEventListener('click', () => $('.app').classList.toggle('is-collapsed'));
  const refresh = $('#refreshBtn');
  if (refresh) refresh.addEventListener('click', () => {
    refresh.classList.remove('is-spinning'); void refresh.offsetWidth; refresh.classList.add('is-spinning');
    setTimeout(() => refresh.classList.remove('is-spinning'), 680);
    toast('当前为离线设计稿：已重新读取内置的真实快照，没有请求生产接口或写入数据。');
  });
  document.addEventListener('click', (event) => {
    const other = event.target.closest('[data-other]');
    if (other) { event.preventDefault(); toast(`「${other.dataset.other}」属于系统其他页面，此稿只演示价格核查。`); return; }
    if (event.target.closest('.brand')) event.preventDefault();
  });
}

/* ───────────── models.dev 官方标准价锚点（真实同步快照 + 精确折算结果） ───────────── */
function auditFor(win) { return SNAP.modelsDev.audit[win]; }
function auditOf(win, u) { return auditFor(win).rows.find((r) => r.key === laneKeyOf(u)) || null; }
function auditClass(row, cls) { return row?.classes.find((c) => c.class === cls) || null; }
function mult(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (n === 0) return '0.00';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
function auditStatusLabel(status) { return { below: '未倒挂', equal: '等于标准', inverted: '倒挂', unavailable: '不可比' }[status] || status; }
function auditStatusClass(status) { return { below: 'ok', equal: 'warn', inverted: 'danger', unavailable: '' }[status] || ''; }
const AUDIT_REASON = {
  standard_not_found: '同步目录未匹配到标准价',
  standard_ambiguous: '标准价条目存在歧义',
  standard_price_missing: '标准价缺少该价类',
  standard_price_zero: '标准价为 0，无法计算等效倍率',
  group_multiplier_missing: '缺分组倍率或倍率为 0',
  upstream_price_missing: '上游未报该价类或无用量',
  upstream_weighted_missing: '上游无该类加权价',
};
function auditReason(code) { return AUDIT_REASON[code] || code || '不可比'; }
function auditStamp() {
  const s = SNAP.modelsDev.state;
  return { label: `models.dev 官方首方基础档 · 同步于 ${s.lastSuccessAt.slice(0, 10)} ${s.lastSuccessAt.slice(11, 16)} UTC`, count: `已同步 ${int(s.standardCount)} 个标准价模型 / ${int(s.aliasCount)} 条别名`, note: '仅取与 canonical_model_id 同 lab 的官方 Provider；第三方低价不冒充标准价；多官方报价冲突则不猜。' };
}

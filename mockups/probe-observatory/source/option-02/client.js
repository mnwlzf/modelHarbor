(function(){
  'use strict';
  bindCommon();
  const $ = (id) => document.getElementById(id);
  const PAGE_SIZE = 10;
  const ISSUES = [
    ['all', '全部状态'],
    ['attention', '需关注'],
    ['first-pending', '待首探'],
    ['first-retry', '首探重试'],
    ['first-rate', '首探限速'],
    ['active-blocked', '后续受阻'],
    ['traffic', '流量窗口'],
    ['backoff', '账号退避'],
    ['disabled', '停用'],
  ];
  const NORMAL_CODES = new Set(['first-next', 'first-ended', 'review-wait', 'review-due']);
  const state = { phase: 'all', issue: 'all', query: '', sort: 'urgency', page: 1, selectedKey: null };
  const tbody = $('ledgerBody');
  const tableWrap = document.querySelector('.ledger-table-wrap');
  const empty = $('ledgerEmpty');
  const inspector = $('ledgerInspector');
  const EVENTS_BY_TARGET = new Map();
  for (const ev of SNAPSHOT.events) {
    const k = targetKey(ev.tokenId, ev.model, ev.protocol);
    if (!EVENTS_BY_TARGET.has(k)) EVENTS_BY_TARGET.set(k, []);
    EVENTS_BY_TARGET.get(k).push(ev);
  }
  function number(n){ return Number(n || 0).toLocaleString('en-US'); }
  function statusText(s){ return { passed: '通过', failed: '失败', retry: '待重试', pending: '待验证' }[s] || s || '—'; }
  function statusTone(s){ return s === 'passed' ? 'green' : s === 'failed' ? 'red' : s === 'retry' ? 'amber' : 'blue'; }
  function toneClass(t){ return t && t !== 'muted' ? t : ''; }
  function eventsFor(t){ return EVENTS_BY_TARGET.get(t.key) || []; }
  function sourceText(t){ return (t.token?.siteName || '') + ' ' + (t.token?.accountName || ''); }
  function haystack(t){ return [t.model, t.protocol, protocolLabel(t.protocol), t.token?.name, t.token?.siteName, t.token?.accountName].filter(Boolean).join(' ').toLowerCase(); }
  function passesIssue(t, why, issue){
    if (issue === 'all') return true;
    if (issue === 'attention') return !NORMAL_CODES.has(why.code) && why.code !== 'disabled';
    if (issue === 'first-pending') return t.phase === 'first' && t.queue?.status === 'pending';
    if (issue === 'first-retry') return t.phase === 'first' && t.queue?.status === 'failed';
    if (issue === 'first-rate') return why.code === 'first-rate';
    if (issue === 'active-blocked') return t.phase === 'active' && tokenOperational(t) && (t.status === 'failed' || t.status === 'retry');
    if (issue === 'traffic') return t.phase === 'active' && !!trafficFor(t.tokenId, t.model, t.protocol, nowMs());
    if (issue === 'backoff') return why.code === 'backoff';
    if (issue === 'disabled') return why.code === 'disabled';
    return true;
  }
  function urgency(t, why){
    const order = { traffic: 0, 'traffic-upcoming': 1, backoff: 2, gate: 3, 'first-rate': 4, 'backoff-row': 5, 'first-backoff': 6, 'first-retry-ready': 7, 'review-due': 8, 'queued-check': 9, 'first-next': 10, 'review-wait': 11, 'first-ended': 12, disabled: 13 };
    return order[why.code] === undefined ? 20 : order[why.code];
  }
  function nextMs(t, why){ const v = why.until || t.queue?.nextAt || t.nextAt; const n = v ? Date.parse(v) : 0; return Number.isNaN(n) ? 0 : n; }
  function baseRows(){
    const q = state.query.trim().toLowerCase();
    const at = nowMs();
    const rows = TARGETS
      .filter((t) => state.phase === 'all' || t.phase === state.phase)
      .filter((t) => !q || haystack(t).includes(q))
      .map((t) => ({ t, why: whyOf(t, at), ev: eventsFor(t)[0] || null }));
    rows.sort((a, b) => {
      if (state.sort === 'next') {
        const ta = nextMs(a.t, a.why) || Number.MAX_SAFE_INTEGER, tb = nextMs(b.t, b.why) || Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
      } else if (state.sort === 'source') {
        const sa = (a.t.token?.siteName || '') + (a.t.token?.name || '') + a.t.model;
        const sb = (b.t.token?.siteName || '') + (b.t.token?.name || '') + b.t.model;
        const c = sa.localeCompare(sb, 'zh-CN'); if (c) return c;
      } else {
        const u = urgency(a.t, a.why) - urgency(b.t, b.why); if (u) return u;
      }
      const ta = nextMs(a.t, a.why) || Number.MAX_SAFE_INTEGER, tb = nextMs(b.t, b.why) || Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.t.model.localeCompare(b.t.model) || a.t.protocol.localeCompare(b.t.protocol);
    });
    return rows;
  }
  function filteredRows(){ return baseRows().filter(({ t, why }) => passesIssue(t, why, state.issue)); }
  function countText(t){
    if (t.phase === 'first') return t.queue ? (t.queue.attempts || 0) + '/' + firstMaxAttempts() : '—';
    return t.failCount === undefined || t.failCount === null ? '—' : String(t.failCount);
  }
  function rowNextHtml(t, why){
    if (why.until) return '<span class="js-countdown" data-until="' + escAttr(why.until) + '">' + countdown(why.until) + '</span><small>' + formatDateTime(why.until) + '</small>';
    if (why.code === 'first-rate' || why.code === 'first-expired') return '窗口回落中<small>不承诺具体时刻</small>';
    if (why.code === 'first-next' || why.code === 'first-retry-ready') return '下一轮扫描<small>每 ' + SNAPSHOT.settings.firstIntervalSeconds + ' 秒</small>';
    if (why.code === 'review-due' || why.code === 'queued-check') return '等 worker 检查<small>到点不等于已联网</small>';
    if (why.code === 'first-ended') return '已交回 active<small>后续探测接手</small>';
    if (why.code === 'disabled') return '不参与调度<small>本地启停关闭</small>';
    return '—';
  }
  function renderStrip(){
    const at = nowMs();
    const codes = {}; for (const t of TARGETS) { const c = whyOf(t, at).code; codes[c] = (codes[c] || 0) + 1; }
    const fp = TARGETS.filter((t) => t.phase === 'first' && t.queue?.status === 'pending').length;
    const fpDisabled = TARGETS.filter((t) => t.phase === 'first' && t.queue?.status === 'pending' && whyOf(t, at).code === 'disabled').length;
    const fr = TARGETS.filter((t) => t.phase === 'first' && t.queue?.status === 'failed').length;
    const ab = TARGETS.filter((t) => t.phase === 'active' && tokenOperational(t) && (t.status === 'failed' || t.status === 'retry'));
    const acct = ab.filter((t) => t.failureClass === 'account').length;
    const mdl = ab.filter((t) => t.failureClass === 'model').length;
    const tr = ab.filter((t) => t.failureClass === 'transport' || t.status === 'retry').length;
    const hit = TARGETS.filter((t) => t.phase === 'active' && !!trafficFor(t.tokenId, t.model, t.protocol, at)).length;
    const decisions = decisionGroups();
    const totalDecisions = decisions.reduce((n, d) => n + d.count, 0);
    const top = decisions[0];
    const strip = [
      { id: 'all', tone: 'blue', label: '全部探测目标', value: number(TARGETS.length), sub: '首探 ' + TARGETS.filter((t) => t.phase === 'first').length + ' · 后续 ' + TARGETS.filter((t) => t.phase === 'active').length, active: state.phase === 'all' && state.issue === 'all' },
      { id: 'first-pending', tone: 'blue', label: '首探待执行', value: number(fp), sub: '首次验证，尚未有结论 · 含 ' + fpDisabled + ' 停用', active: state.phase === 'first' && state.issue === 'first-pending' },
      { id: 'first-retry', tone: 'amber', label: '首探独立重试', value: number(fr), sub: '固定 10 分钟 · 最多 ' + firstMaxAttempts() + ' 次', active: state.phase === 'first' && state.issue === 'first-retry' },
      { id: 'active-blocked', tone: 'red', label: '后续受阻 · 待恢复', value: number(ab.length), sub: '账号 ' + acct + ' · 模型 ' + mdl + ' · 传输 ' + tr, active: state.phase === 'active' && state.issue === 'active-blocked' },
      { id: 'traffic', tone: 'violet', label: '流量窗口命中', value: number(SNAPSHOT.traffic.length), sub: '1 条记录 · ' + hit + ' 个目标在窗口内', active: state.phase === 'active' && state.issue === 'traffic' },
    ];
    $('ledgerStrip').innerHTML = strip.map((s) => '<button type="button" class="strip-cell tone-' + s.tone + (s.active ? ' is-active' : '') + '" data-strip="' + s.id + '" aria-pressed="' + s.active + '"><span class="s-label"><i class="dot"></i>' + s.label + '</span><b>' + s.value + '</b><small>' + escHtml(s.sub) + '</small></button>').join('') + '<div class="strip-cell decision-cell"><span class="s-label"><i class="dot" style="background:var(--primary)"></i>近 24h 调度决策</span><b>' + number(totalDecisions) + '</b><small>最高：' + escHtml(decisionReasonLabel(top?.key || '—')) + ' ' + (top ? (100 * top.count / totalDecisions).toFixed(1) : '0') + '%</small></div>';
  }
  function decisionGroups(){
    const map = new Map();
    for (const row of SNAPSHOT.decisionSummary24h) {
      const key = row.reason || row.decision;
      const cur = map.get(key) || { key, count: 0, tiers: {} };
      cur.count += row.count; cur.tiers[row.tier || '—'] = (cur.tiers[row.tier || '—'] || 0) + row.count;
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }
  function renderScope(){
    const counts = TARGETS.reduce((m, t) => { m[t.phase] = (m[t.phase] || 0) + 1; return m; }, {});
    const tabs = [['all', '全部', TARGETS.length], ['first', '首次探测', counts.first], ['active', '后续探测', counts.active]];
    $('scopeSeg').innerHTML = tabs.map(([key, label, n]) => '<button type="button" role="tab" aria-selected="' + (state.phase === key) + '" data-scope="' + key + '" class="' + (state.phase === key ? 'active' : '') + '">' + label + ' <span class="seg-count">' + n + '</span></button>').join('');
  }
  function renderChips(){
    const base = baseRows();
    const counts = {}; for (const x of base) if (passesIssue(x.t, x.why, 'all')) { /* base count only */ }
    const chips = ISSUES.map(([key, label]) => {
      let n = 0; for (const x of base) if (passesIssue(x.t, x.why, key)) n++;
      const tone = key === 'first-rate' || key === 'traffic' ? 'violet' : key === 'backoff' || key === 'active-blocked' ? 'red' : key === 'first-retry' ? 'amber' : key === 'disabled' ? 'muted' : 'blue';
      return '<button type="button" class="issue-chip tone-' + tone + (state.issue === key ? ' active' : '') + '" data-issue="' + key + '" aria-pressed="' + (state.issue === key) + '"><i class="dot"></i>' + label + ' <em>' + number(n) + '</em></button>';
    });
    $('issueChips').innerHTML = chips.join('');
  }
  function renderTable(rows){
    const total = rows.length; const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    if (!rows.some((x) => x.t.key === state.selectedKey)) {
      const first = rows[(state.page - 1) * PAGE_SIZE]; if (first) state.selectedKey = first.t.key; else state.selectedKey = null;
    }
    const pageRows = rows.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);
    empty.hidden = rows.length > 0;
    if (!rows.length) {
      empty.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-search"></use></svg><strong>没有匹配的目标</strong><p>当前范围里没有符合这条搜索或状态条件的目标。清空筛选可回到全部台账。</p><button type="button" class="btn" data-clear-all>清空筛选</button>';
    }
    tbody.innerHTML = pageRows.map(({ t, why, ev }) => {
      const token = t.token || { name: '未知 Key', siteName: '未知站点', accountName: '未知账号' };
      return '<tr tabindex="0" data-target-key="' + escAttr(t.key) + '" class="' + (t.key === state.selectedKey ? 'selected' : '') + '" aria-selected="' + (t.key === state.selectedKey) + '">' +
        '<td><div class="tgt-cell tone-' + why.tone + '"><i class="tgt-tone"></i><div class="tgt-text"><span class="tgt-name"><b title="' + escAttr(t.model) + '">' + escHtml(t.model) + '</b><span class="proto">' + protocolLabel(t.protocol) + '</span></span><small>' + escHtml(token.name) + ' · #' + t.tokenId + '</small></div></div></td>' +
        '<td><div class="source-cell"><b>' + escHtml(token.siteName) + '</b><small>' + escHtml(token.accountName) + '</small></div></td>' +
        '<td><span class="phase-text">' + phaseLabel(t.phase) + '</span></td>' +
        '<td><span class="tag ' + toneClass(why.tone) + '">' + stageOf(t, nowMs()).label + '</span></td>' +
        '<td class="count-cell" title="' + (t.phase === 'first' ? '尝试次数 / 上限' : 'failCount') + '">' + countText(t) + '</td>' +
        '<td><div class="next-cell">' + rowNextHtml(t, why) + '</div></td>' +
        '<td><span class="reason-cell tone-' + (why.tone || 'muted') + '" title="' + escAttr(why.detail) + '">' + escHtml(why.label) + '</span></td></tr>';
    }).join('');
    const from = total ? (state.page - 1) * PAGE_SIZE + 1 : 0, to = Math.min(total, state.page * PAGE_SIZE);
    $('pageSummary').textContent = total ? '第 ' + from + '–' + to + ' 条 / 共 ' + number(total) + ' 条 · 第 ' + state.page + ' / ' + totalPages + ' 页' : '0 条结果';
    $('pager').innerHTML = pagerHtml(totalPages);
    $('filterSummary').textContent = '当前 ' + number(total) + ' 条' + (state.issue !== 'all' ? ' · 已按「' + ISSUES.find((x) => x[0] === state.issue)?.[1] + '」筛选' : '');
  }
  function pagerHtml(totalPages){
    const p = state.page;
    let parts = [];
    if (totalPages <= 7) { for (let i = 1; i <= totalPages; i++) parts.push(i); }
    else {
      parts.push(1);
      if (p > 4) parts.push('…');
      for (let i = Math.max(2, p - 1); i <= Math.min(totalPages - 1, p + 1); i++) parts.push(i);
      if (p < totalPages - 3) parts.push('…');
      parts.push(totalPages);
    }
    return '<button type="button" data-page="' + Math.max(1, p - 1) + '" aria-label="上一页" ' + (p <= 1 ? 'disabled' : '') + '>←</button>' +
      parts.map((v) => v === '…' ? '<span class="ellipsis">…</span>' : '<button type="button" data-page="' + v + '" class="' + (v === p ? 'current' : '') + '" ' + (v === p ? 'aria-current="page"' : '') + '>' + v + '</button>').join('') +
      '<button type="button" data-page="' + Math.min(totalPages, p + 1) + '" aria-label="下一页" ' + (p >= totalPages ? 'disabled' : '') + '>→</button>';
  }
  function infoCells(t, why){
    const tok = t.token || { name: '—', siteName: '—', accountName: '—' };
    const ev = eventsFor(t)[0] || null;
    const attempts = t.phase === 'first' ? (t.queue ? (t.queue.attempts || 0) + ' / ' + firstMaxAttempts() : '—') : String(t.failCount ?? '—');
    const nextTxt = why.until ? formatDateTime(why.until) + ' · ' + countdown(why.until) : (why.code === 'first-rate' ? '窗口回落才可继续' : why.code === 'first-next' || why.code === 'first-retry-ready' ? '下一轮扫描' : why.code === 'review-due' || why.code === 'queued-check' ? '等 worker 检查' : '—');
    return '<dl class="li-grid">' +
      '<div class="cell"><dt>调度归属 owner</dt><dd class="mono">' + (t.phase === 'first' ? 'first · 首次探测' : 'active · 后续探测') + '</dd></div>' +
      '<div class="cell"><dt>健康 / 失败分类</dt><dd class="' + (t.status === 'passed' ? 'good' : t.status === 'failed' ? 'bad' : '') + '">' + statusText(t.status) + ' · ' + failureLabel(t.failureClass) + '</dd></div>' +
      '<div class="cell"><dt>最近测试 testedAt</dt><dd class="mono">' + formatDateTime(t.testedAt) + '</dd></div>' +
      '<div class="cell"><dt>下次动作</dt><dd class="mono">' + escHtml(nextTxt) + '</dd></div>' +
      '<div class="cell"><dt>' + (t.phase === 'first' ? '尝试次数 attempts / 上限' : '失败计数 failCount') + '</dt><dd class="mono">' + escHtml(attempts) + '</dd></div>' +
      '<div class="cell"><dt>证据有效期 validUntil</dt><dd class="mono">' + formatDateTime(t.validUntil) + '</dd></div>' +
      '<div class="cell"><dt>最近 HTTP / 耗时</dt><dd class="mono">' + (ev ? (ev.httpStatus === 0 ? '未拿到响应（0）' : 'HTTP ' + ev.httpStatus) + ' · ' + ev.durationMs + ' ms' : '—') + '</dd></div>' +
      '<div class="cell"><dt>最近错误码 errorCode</dt><dd class="mono">' + escHtml(ev?.errorCode || t.errorCode || '—') + '</dd></div></dl>';
  }
  function renderInspector(rows){
    const t = state.selectedKey ? TARGET_MAP.get(state.selectedKey) : null;
    if (!t) { inspector.innerHTML = '<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-info"></use></svg><strong>没有选中目标</strong><p>清空筛选后选一行，检验器会显示调度、事件与下一步。</p></div>'; return; }
    const at = nowMs(); const why = whyOf(t, at); const tok = t.token || { name: '—', siteName: '—', accountName: '—' }; const events = eventsFor(t); const idx = rows.findIndex((r) => r.t.key === t.key);
    const relEvents = events.slice(0, 4).map((ev) => '<div class="li-event"><time>' + formatTime(ev.at, false) + '</time><span class="e-main" title="' + escAttr(ev.errorCode || ev.status) + '">' + tierLabel(ev.tier) + ' · ' + escHtml(ev.errorCode || ev.status) + '</span><span class="e-meta">' + (ev.httpStatus === 0 ? '无响应' : 'HTTP ' + ev.httpStatus) + ' · ' + ev.durationMs + 'ms</span></div>').join('');
    const note = t.phase === 'first'
      ? '<b>首探独立队列：</b> 自有扫描、并发、超时、站点速率、每 Key 日额度与租约；不共享后续探测的账号退避/站点门。通过、模型明确失败或次数用尽后交回 <b>active</b>。'
      : '<b>后续探测：</b> 只调度 owner=active。失败先分账号/模型/传输，再走各自退避；真实流量按 <b>(Key, 模型)</b> 延后 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟，协议不参与延迟键；manual 不受流量延迟。';
    inspector.innerHTML = '<div class="li-top"><span class="section-kicker">INSPECTOR / 检验器</span><span class="li-pos">' + (idx >= 0 ? number(idx + 1) + ' / ' + number(rows.length) : '—') + '</span></div>' +
      '<div class="li-title"><h2>' + escHtml(t.model) + '</h2><span class="proto">' + protocolLabel(t.protocol) + '</span></div>' +
      '<div class="li-path"><b>' + escHtml(tok.siteName) + '</b> › ' + escHtml(tok.accountName) + ' / <b>' + escHtml(tok.name) + '</b> · Key #' + t.tokenId + '</div>' +
      '<div class="why-box tone-' + (why.tone || 'muted') + '"><div class="why-label">' + (t.phase === 'first' ? 'WHY NOT FIRST-PROBED YET' : 'WHY NOT ACTIVE-PROBED YET') + '</div><h3>' + escHtml(why.label) + '</h3><p>' + escHtml(why.detail) + '</p>' + (why.until ? '<div class="wait"><svg class="ico" aria-hidden="true"><use href="#i-clock"></use></svg>' + countdownSpan(why.until) + '</div>' : '') + '</div>' +
      infoCells(t, why) +
      '<div class="li-section"><div class="li-section-head"><h4>相关探测事件</h4><span>' + number(events.length) + ' 条</span></div>' + (relEvents || '<p class="li-note">暂无与这个目标精确匹配的事件。</p>') + '</div>' +
      '<div class="li-section"><div class="li-section-head"><h4>调度边界</h4><span>' + (t.phase === 'first' ? 'first' : 'active') + '</span></div><p class="li-note">' + note + '</p></div>' +
      '<div class="li-actions"><div class="nav-pair"><button type="button" class="btn" data-step="-1" ' + (idx <= 0 ? 'disabled' : '') + '>← 上一条</button><button type="button" class="btn" data-step="1" ' + (idx < 0 || idx >= rows.length - 1 ? 'disabled' : '') + '>下一条 →</button></div><button type="button" class="btn copy" data-copy="' + escAttr(t.key) + '"><svg class="ico sm" aria-hidden="true"><use href="#i-copy"></use></svg>复制</button></div>';
  }
  function renderBottom(){
    const at = nowMs();
    const sites = SNAPSHOT.topology.map((s) => ({ s, r: firstSiteRate(s.id, at) })).filter((x) => x.r.hourUsed > 0).sort((a, b) => (b.r.hourUsed / b.r.hourLimit) - (a.r.hourUsed / a.r.hourLimit)).slice(0, 4);
    const firstRate = TARGETS.filter((t) => whyOf(t, at).code === 'first-rate').length;
    $('rateNote').textContent = firstRate + ' 条被首探限速';
    $('rateMeters').innerHTML = sites.length ? sites.map(({ s, r }) => '<div class="mini-meter ' + (r.anyFull ? 'warn' : '') + '"><b>' + escHtml(s.name) + '</b><span>' + r.hourUsed + ' / ' + r.hourLimit + ' 次/小时</span><div class="m-track"><span class="m-fill" style="width:' + Math.min(100, Math.round(r.hourUsed / r.hourLimit * 100)) + '%"></span></div></div>').join('') : '<p class="li-note">当前没有首探站点读取记录。</p>';
    const backs = SNAPSHOT.backoffs.filter((b) => Date.parse(b.nextAt) > at);
    const traffic = SNAPSHOT.traffic.filter((tr) => trafficFor(tr.tokenId, tr.model, tr.protocol, at));
    const activeGates = SNAPSHOT.gates.filter((g) => Date.parse(g.nextAt) > at).length;
    const hits = TARGETS.filter((t) => t.phase === 'active' && !!trafficFor(t.tokenId, t.model, t.protocol, at)).length;
    $('windowNote').textContent = backs.length + ' 账号退避 · ' + traffic.length + ' 流量窗口';
    let w = '';
    for (const b of backs) { const tk = TOKEN_LIST.find((t) => t.accountId === b.accountId); const name = tk ? (tk.siteName + ' / ' + tk.accountName) : '账号 #' + b.accountId; w += '<div class="window-item"><div class="w-main"><b>' + escHtml(name) + ' · 账号退避</b><small>' + escHtml(b.reason) + ' · 首探不受影响</small></div><div class="w-time">' + countdownSpan(b.nextAt) + '<span>至 ' + formatTime(b.nextAt, false) + '</span></div></div>'; }
    for (const tr of traffic) { const until = new Date(Date.parse(tr.lastSuccessAt) + Number(SNAPSHOT.settings.trafficDelayMinutes) * 60000).toISOString(); const tk = TOKENS.get(tr.tokenId); w += '<div class="window-item"><div class="w-main"><b>' + escHtml(tr.model) + ' · 真实流量窗口</b><small>' + escHtml(tk?.name || '') + ' · (Key, 模型) 精确匹配 · 命中 ' + hits + ' 个后续目标</small></div><div class="w-time">' + countdownSpan(until) + '<span>至 ' + formatTime(until, false) + '</span></div></div>'; }
    w += '<div class="window-item"><div class="w-main"><b>站点闸门 · 当前生效 ' + activeGates + ' 个</b><small>' + SNAPSHOT.gates.length + ' 条历史 gate 记录都已到期；到期 ≠ 冷却中</small></div><div class="w-time">—</div></div>';
    $('windowList').innerHTML = w;
    const dec = decisionGroups(); const total = dec.reduce((n, d) => n + d.count, 0); const max = dec[0]?.count || 1;
    $('decisionNote').textContent = number(total) + ' 条 · 全量落库';
    $('miniDecisions').innerHTML = dec.slice(0, 4).map((d) => '<div class="decision-line"><span class="dname">' + escHtml(decisionReasonLabel(d.key)) + '</span><span class="dnum">' + number(d.count) + ' · ' + (100 * d.count / total).toFixed(1) + '%</span><span class="dbar"><i style="width:' + Math.max(2, Math.round(d.count / max * 100)) + '%"></i></span></div>').join('');
  }
  function writeUrl(){
    const p = new URLSearchParams();
    p.set('phase', state.phase); if (state.query.trim()) p.set('q', state.query.trim()); if (state.issue !== 'all') p.set('issue', state.issue); if (state.sort !== 'urgency') p.set('sort', state.sort); if (state.page > 1) p.set('page', String(state.page)); if (state.selectedKey) p.set('target', state.selectedKey);
    try { history.replaceState(null, '', location.pathname + '?' + p.toString()); } catch (e) {}
  }
  function readUrl(){
    const p = new URLSearchParams(location.search);
    const ph = p.get('phase'); if (['all', 'first', 'active'].includes(ph)) state.phase = ph;
    const is = p.get('issue'); if (ISSUES.some((x) => x[0] === is)) state.issue = is;
    const so = p.get('sort'); if (['urgency', 'next', 'source'].includes(so)) state.sort = so;
    const pg = Number(p.get('page') || 1); state.page = Number.isFinite(pg) && pg >= 1 ? Math.floor(pg) : 1;
    state.query = p.get('q') || '';
    const target = TARGET_MAP.get(p.get('target') || '');
    if (target) state.selectedKey = target.key;
    else {
      const preferred = TARGETS.find((t) => t.tokenId === 1 && t.model === 'DeepSeek-V4.1-Flash' && t.protocol === 'responses' && t.phase === 'active') || TARGETS.find((t) => whyOf(t, nowMs()).code === 'traffic-upcoming') || TARGETS[0];
      if (preferred) state.selectedKey = preferred.key;
    }
    $('ledgerSearch').value = state.query; $('sortSelect').value = state.sort;
  }
  function render(){
    const all = baseRows();
    const rows = filteredRows();
    if (state.page > Math.max(1, Math.ceil(rows.length / PAGE_SIZE))) state.page = 1;
    if (!rows.some((r) => r.t.key === state.selectedKey)) {
      const candidate = rows[(state.page - 1) * PAGE_SIZE]; state.selectedKey = candidate ? candidate.t.key : null;
    }
    const selectedIdx = rows.findIndex((r) => r.t.key === state.selectedKey);
    if (selectedIdx >= 0) state.page = Math.floor(selectedIdx / PAGE_SIZE) + 1;
    renderStrip(); renderScope(); renderChips(); renderTable(rows); renderInspector(rows); renderBottom(); writeUrl();
    $('snapText').textContent = '快照 ' + formatDateTime(SNAPSHOT.meta.generatedAt) + ' +08:00';
    $('footSource').textContent = 'generatedAt ' + SNAPSHOT.meta.generatedAt + ' · ' + SNAPSHOT.meta.timeZone;
  }
  function resetFilterUi(){ state.page = 1; state.selectedKey = null; }
  $('scopeSeg').addEventListener('click', (ev) => { const b = ev.target.closest('[data-scope]'); if (!b) return; state.phase = b.dataset.scope; state.issue = 'all'; resetFilterUi(); render(); });
  $('issueChips').addEventListener('click', (ev) => { const b = ev.target.closest('[data-issue]'); if (!b) return; state.issue = b.dataset.issue; resetFilterUi(); render(); });
  $('ledgerSearch').addEventListener('input', (ev) => { state.query = ev.target.value; resetFilterUi(); render(); });
  $('sortSelect').addEventListener('change', (ev) => { state.sort = ev.target.value; resetFilterUi(); render(); });
  $('clearBtn').addEventListener('click', () => { state.phase = 'all'; state.issue = 'all'; state.query = ''; state.sort = 'urgency'; $('ledgerSearch').value = ''; $('sortSelect').value = 'urgency'; resetFilterUi(); render(); });
  $('ledgerStrip').addEventListener('click', (ev) => { const b = ev.target.closest('[data-strip]'); if (!b) return; const s = b.dataset.strip; if (s === 'all') { state.phase = 'all'; state.issue = 'all'; } else if (s === 'first-pending' || s === 'first-retry') { state.phase = 'first'; state.issue = s; } else if (s === 'active-blocked') { state.phase = 'active'; state.issue = 'active-blocked'; } else if (s === 'traffic') { state.phase = 'active'; state.issue = 'traffic'; } resetFilterUi(); render(); });
  tbody.addEventListener('click', (ev) => { const tr = ev.target.closest('[data-target-key]'); if (!tr) return; state.selectedKey = tr.dataset.targetKey; render(); const n = tbody.querySelector('tr.selected'); if (n) n.focus({ preventScroll: true }); });
  tbody.addEventListener('keydown', (ev) => { if (ev.key !== 'Enter' && ev.key !== ' ') return; const tr = ev.target.closest('[data-target-key]'); if (!tr) return; ev.preventDefault(); state.selectedKey = tr.dataset.targetKey; render(); const n = tbody.querySelector('tr.selected'); if (n) n.focus({ preventScroll: true }); });
  $('pager').addEventListener('click', (ev) => { const b = ev.target.closest('[data-page]'); if (!b || b.disabled) return; goPage(Number(b.dataset.page)); });
  function goPage(p){ const rows = filteredRows(); const max = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)); p = Math.min(max, Math.max(1, p)); state.page = p; state.selectedKey = rows[(p - 1) * PAGE_SIZE]?.t.key || null; render(); }
  inspector.addEventListener('click', (ev) => {
    const copy = ev.target.closest('[data-copy]'); if (copy) { copyText(copy.dataset.copy).then(() => toast('已复制目标标识：' + copy.dataset.copy)); return; }
    const step = ev.target.closest('[data-step]'); if (!step || step.disabled) return;
    const rows = filteredRows(); const idx = rows.findIndex((r) => r.t.key === state.selectedKey); const ni = idx + Number(step.dataset.step); if (ni < 0 || ni >= rows.length) return;
    state.selectedKey = rows[ni].t.key; state.page = Math.floor(ni / PAGE_SIZE) + 1; render(); const n = tbody.querySelector('tr.selected'); if (n) n.scrollIntoView({ block: 'nearest' }); 
  });
  empty.addEventListener('click', (ev) => { if (ev.target.closest('[data-clear-all]')) $('clearBtn').click(); });
  $('recalcBtn').addEventListener('click', () => { render(); toast('已重算视图；数据仍为只读快照'); });
  window.addEventListener('popstate', () => { readUrl(); render(); });
  readUrl();
  render();
})();

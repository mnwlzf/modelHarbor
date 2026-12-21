(function(){
  'use strict';
  bindCommon();
  const $ = (id) => document.getElementById(id);
  const SCOPES = ['all', 'first', 'active', 'traffic', 'backoff', 'disabled'];
  const state = { scope: 'all', query: '', selectedKey: null, decisionReason: null, simulating: false };
  const railList = $('railList');
  const lifeCard = $('lifeCard');
  const windowCard = $('windowCard');
  const manualCard = $('manualCard');
  const decisionBars = $('lifeDecisionBars');
  const decisionList = $('decisionList');
  const EVENTS_BY_TARGET = new Map();
  for (const ev of SNAPSHOT.events) {
    const k = targetKey(ev.tokenId, ev.model, ev.protocol);
    if (!EVENTS_BY_TARGET.has(k)) EVENTS_BY_TARGET.set(k, []);
    EVENTS_BY_TARGET.get(k).push(ev);
  }
  function number(n){ return Number(n || 0).toLocaleString('en-US'); }
  function eventsFor(t){ return EVENTS_BY_TARGET.get(t.key) || []; }
  function statusText(s){ return { passed: '通过', failed: '失败', retry: '待重试', pending: '待验证' }[s] || s || '—'; }
  function toneClass(t){ return t && t !== 'muted' ? t : ''; }
  function haystack(t){ return [t.model, t.protocol, protocolLabel(t.protocol), t.token?.name, t.token?.siteName, t.token?.accountName].filter(Boolean).join(' ').toLowerCase(); }
  function urgency(t, why){
    const order = { traffic: 0, 'traffic-upcoming': 1, backoff: 2, gate: 3, 'first-rate': 4, 'backoff-row': 5, 'first-backoff': 6, 'first-retry-ready': 7, 'review-due': 8, 'queued-check': 9, 'first-next': 10, 'review-wait': 11, 'first-ended': 12, disabled: 13 };
    return order[why.code] === undefined ? 20 : order[why.code];
  }
  function inScope(t, scope, at){
    if (scope === 'all') return true;
    if (scope === 'first' || scope === 'active') return t.phase === scope;
    if (scope === 'traffic') return t.phase === 'active' && !!trafficFor(t.tokenId, t.model, t.protocol, at);
    if (scope === 'backoff') return t.phase === 'active' && !!t.token && !!accountBackoffFor(t.token.accountId, at);
    if (scope === 'disabled') return whyOf(t, at).code === 'disabled';
    return true;
  }
  function visibleRows(){
    const at = nowMs(); const q = state.query.trim().toLowerCase();
    const rows = TARGETS.filter((t) => inScope(t, state.scope, at)).filter((t) => !q || haystack(t).includes(q)).map((t) => ({ t, why: whyOf(t, at) }));
    rows.sort((a, b) => {
      const u = urgency(a.t, a.why) - urgency(b.t, b.why); if (u) return u;
      const ta = Date.parse(a.why.until || a.t.queue?.nextAt || a.t.nextAt || 0) || Number.MAX_SAFE_INTEGER;
      const tb = Date.parse(b.why.until || b.t.queue?.nextAt || b.t.nextAt || 0) || Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.t.model.localeCompare(b.t.model) || a.t.protocol.localeCompare(b.t.protocol);
    });
    return rows;
  }
  function shortestCount(t, why){
    if (why.until) return countdownSpan(why.until);
    if (why.code === 'first-rate') return '等站点窗口';
    if (why.code === 'first-next' || why.code === 'first-retry-ready') return '下一轮扫描';
    if (why.code === 'review-due' || why.code === 'queued-check') return '等 worker';
    if (why.code === 'disabled') return '不参与';
    return t.status === 'passed' ? '可用' : '—';
  }
  function writeUrl(){
    const p = new URLSearchParams();
    if (state.selectedKey) p.set('target', state.selectedKey);
    if (state.scope !== 'all') p.set('scope', state.scope);
    if (state.query.trim()) p.set('q', state.query.trim());
    if (state.decisionReason) p.set('reason', state.decisionReason);
    try { history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p.toString() : '')); } catch (e) {}
  }
  function readUrl(){
    const p = new URLSearchParams(location.search);
    const sc = p.get('scope'); if (SCOPES.includes(sc)) state.scope = sc;
    state.query = p.get('q') || ''; $('lifeSearch').value = state.query; $('lifeScope').value = state.scope;
    const rs = p.get('reason'); if (rs) state.decisionReason = rs;
    const target = TARGET_MAP.get(p.get('target') || '');
    if (target) state.selectedKey = target.key;
    else state.selectedKey = defaultTarget()?.key || null;
    if (state.selectedKey) {
      const t = TARGET_MAP.get(state.selectedKey);
      if (!inScope(t, state.scope, nowMs())) { state.scope = 'all'; $('lifeScope').value = 'all'; }
    }
  }
  function defaultTarget(){
    return TARGETS.find((t) => t.tokenId === 1 && t.model === 'DeepSeek-V4.1-Flash' && t.protocol === 'responses' && t.phase === 'active')
      || TARGETS.find((t) => whyOf(t, nowMs()).code === 'traffic-upcoming')
      || TARGETS.find((t) => t.phase === 'active')
      || TARGETS[0];
  }
  function renderRail(rows){
    $('railCount').textContent = number(rows.length) + (rows.length === TARGETS.length ? ' 条' : ' / ' + number(TARGETS.length) + ' 条');
    $('railFoot').textContent = '显示 ' + number(rows.length) + ' 条 · 按拦截与时间优先 · 选择后写入地址';
    if (!rows.length) {
      railList.innerHTML = '<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-search"></use></svg><strong>这个范围没有目标</strong><p>换一个筛选或清空搜索再看。</p><button type="button" class="btn" data-life-clear>清空范围与搜索</button></div>';
      return;
    }
    railList.innerHTML = rows.map(({ t, why }) => {
      const token = t.token || { name: '未知 Key', siteName: '未知站点', accountName: '未知账号' };
      return '<button type="button" class="rail-row tone-' + (why.tone || 'muted') + (t.key === state.selectedKey ? ' selected' : '') + '" data-rail-key="' + escAttr(t.key) + '" aria-pressed="' + (t.key === state.selectedKey) + '" title="' + escAttr(t.model + ' · ' + protocolLabel(t.protocol) + ' · ' + token.siteName + ' / ' + token.name) + '">' +
        '<span class="rail-dot"><i></i></span>' +
        '<span class="rail-main"><span class="rail-title"><b>' + escHtml(t.model) + '</b><span class="rail-proto">' + protocolLabel(t.protocol) + '</span></span>' +
        '<span class="rail-sub">' + escHtml(token.siteName) + ' · ' + escHtml(token.name) + '</span><span class="rail-why">' + escHtml(why.label) + '</span></span>' +
        '<span class="rail-side"><b>' + (t.phase === 'first' ? '首探' : '后续') + '</b>' + shortestCount(t, why) + '</span></button>';
    }).join('');
  }
  function journeyHtml(t, why, at, traffic){
    const token = t.token || {}; const q = t.queue;
    const disabled = !tokenOperational(t);
    const trafficBlocking = why.code === 'traffic' || why.code === 'traffic-upcoming';
    const last = eventsFor(t)[0] || null;
    const dueText = why.until ? formatTime(why.until, false) : '';
    const node1 = '<div class="j-node done"><span class="j-kicker">01 / CANDIDATE</span><strong>已进入候选</strong><small>' + protocolLabel(t.protocol) + ' · Key #' + t.tokenId + '<br>目录原始名</small></div>';
    const node2 = '<div class="j-node ' + (disabled ? 'muted' : 'done') + '"><span class="j-kicker">02 / OWNER</span><strong>' + (t.phase === 'first' ? '首次探测' : '后续探测') + '</strong><small>owner = ' + t.phase + '<br>' + (t.phase === 'first' ? '独立首探队列' : '只处理 active 行') + '</small></div>';
    const node3 = '<div class="j-node ' + (disabled ? 'muted' : (t.status === 'passed' ? 'done' : 'current')) + '"><span class="j-kicker">03 / CHECK</span><strong>' + escHtml(why.label) + '</strong><small>' + escHtml(why.code === 'first-rate' ? '首探自己的站点预算' : trafficBlocking ? '真实流量窗口命中' : why.code === 'backoff' || why.code === 'backoff-row' ? '后续探测退避' : why.code === 'review-wait' ? '尚未到下次时间' : '当前快照的调度状态') + '</small></div>';
    const naturalDue = t.status === 'passed' ? (t.dueAt || t.nextAt) : t.nextAt;
    const naturalDueTime = naturalDue ? formatTime(naturalDue, false) : '—';
    const node4 = trafficBlocking
      ? '<div class="j-node wait"><span class="j-kicker">04 / TIME</span><strong>流量窗口内</strong><small>下次到期 ' + naturalDueTime + '<br>窗口结束才可继续</small></div>'
      : '<div class="j-node ' + (why.until ? 'wait' : 'wait') + '"><span class="j-kicker">04 / TIME</span><strong>' + escHtml(why.until ? formatTime(why.until, false) : why.code === 'first-rate' ? '等站点窗口回落' : why.code === 'first-next' || why.code === 'first-retry-ready' ? '下一轮扫描' : '等待 worker') + '</strong><small>' + escHtml(why.until ? (dueText ? dueText + ' 到点' : '下次动作时间') : '到期 ≠ 联网，还没到执行前提') + '</small></div>';
    const node5 = '<div class="j-node ' + (t.status === 'passed' ? 'done' : disabled ? 'muted' : 'wait') + '"><span class="j-kicker">05 / EVIDENCE</span><strong>' + statusText(t.status) + '</strong><small>' + (t.status === 'passed' ? '有效期至 ' + formatTime(t.validUntil, false) : t.status === 'pending' ? '从未验证 · 无证据' : '未写健康证据<br>' + escHtml(t.failureClass || '—') + ' 级') + '</small></div>';
    return node1 + node2 + node3 + node4 + node5;
  }
  function renderLife(t, rows, at){
    if (!t) { lifeCard.innerHTML = '<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-info"></use></svg><strong>左侧没有可追踪的目标</strong><p>清空搜索或切换范围后再选一条。</p></div>'; return; }
    const why = whyOf(t, at); const stage = stageOf(t, at); const token = t.token || { name: '—', siteName: '—', accountName: '—' }; const events = eventsFor(t); const q = t.queue; const ev = events[0] || null;
    const idx = rows.findIndex((r) => r.t.key === t.key);
    const traffic = trafficFor(t.tokenId, t.model, t.protocol, at);
    const trafficHit = !!traffic;
    const attempts = t.phase === 'first' ? (q ? (q.attempts || 0) + ' / ' + firstMaxAttempts() : '—') : String(t.failCount ?? '—');
    const factText = (t.phase === 'first' ? '首探尝试 ' + attempts + ' 次' : 'failCount ' + attempts) + ' · ' + (t.phase === 'first' && q ? 'nextAt ' + formatDateTime(q.nextAt) : 'nextAt ' + formatDateTime(t.nextAt)) + (ev ? ' · 最近 ' + formatTime(ev.at, false) + ' ' + statusText(ev.status) + ' / HTTP ' + (ev.httpStatus === 0 ? '无响应' : ev.httpStatus) + ' / ' + ev.durationMs + 'ms' : ' · 暂无执行事件');
    const relEvents = events.slice(0, 4).map((e) => '<div class="lc-event"><time>' + formatTime(e.at, false) + '</time><span class="e-main" title="' + escAttr(e.errorCode || e.status) + '"><b>' + tierLabel(e.tier) + '</b> · ' + statusText(e.status) + ' ' + escHtml(e.errorCode || '') + '</span><span class="e-meta">' + (e.httpStatus === 0 ? '无响应' : 'HTTP ' + e.httpStatus) + ' · ' + e.durationMs + 'ms</span></div>').join('');
    const scopeNote = t.phase === 'first'
      ? '<b>首探是独立队列。</b> 自己的表、循环、并发、速率、租约和固定重试；不共享后续探测的账号退避、站点门与预算。它也不吃流量延迟——即便同 Key、同模型有成功流量。首探给出结论或次数用尽后，证据行交回 active。'
      : '<b>后续探测只处理 active。</b> 先检查账号退避与站点门，再看同源速率、租约。真实流量按 <b>(Key, 模型)</b> 精确匹配，协议不参与，窗口 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟；manual 不受延迟。';
    lifeCard.innerHTML = '<div class="lc-top"><span class="section-kicker">LIFELINE / 当前目标</span><span class="lc-pos">' + (idx >= 0 ? number(idx + 1) + ' / ' + number(rows.length) : '—') + '</span></div>' +
      '<div class="lc-title-row"><h2 class="lc-title">' + escHtml(t.model) + '</h2><span class="proto">' + protocolLabel(t.protocol) + '</span><span class="tag ' + toneClass(why.tone) + '">' + stage.label + '</span></div>' +
      '<div class="lc-path"><b>' + escHtml(token.siteName) + '</b><span class="sep">›</span>' + escHtml(token.accountName) + '<span class="sep">/</span><b>' + escHtml(token.name) + '</b><span class="sep">·</span>Key #' + t.tokenId + '</div>' +
      '<div class="lc-pills"><span class="tag blue">' + phaseLabel(t.phase) + '</span><span class="tag">owner=' + t.phase + '</span><span class="tag">' + statusText(t.status) + ' · ' + failureLabel(t.failureClass) + '</span><span class="tag">' + (t.phase === 'first' ? '尝试 ' + attempts + ' / ' + firstMaxAttempts() : 'failCount ' + attempts) + '</span></div>' +
      '<div class="journey" aria-label="探测生命周期阶段">' + journeyHtml(t, why, at, traffic) + '</div>' +
      '<div class="why-big tone-' + (why.tone || 'muted') + '"><div class="wb-copy"><div class="wb-kicker"><svg class="ico" aria-hidden="true"><use href="#i-' + (why.tone === 'violet' ? 'wave' : why.tone === 'red' ? 'alert' : 'info') + '"></use></svg>WHY THIS / 为什么' + (t.phase === 'first' ? '还在首探' : '还没轮到后续') + '</div><h3>' + escHtml(why.label) + '</h3><p>' + escHtml(why.detail) + '</p></div>' + (why.until ? '<div class="wb-time">' + countdownSpan(why.until) + '<small>截至 ' + formatDateTime(why.until) + '</small></div>' : '') + '</div>' +
      '<dl class="truth-grid"><div class="truth-cell"><dt>最近测试 testedAt</dt><dd>' + formatDateTime(t.testedAt) + '</dd></div><div class="truth-cell"><dt>证据有效期 validUntil</dt><dd>' + formatDateTime(t.validUntil) + '</dd></div><div class="truth-cell"><dt>最近 HTTP / 耗时</dt><dd>' + (ev ? (ev.httpStatus === 0 ? '无响应（0）' : 'HTTP ' + ev.httpStatus) + ' · ' + ev.durationMs + ' ms' : '—') + '</dd></div></dl>' +
      '<div class="lc-section"><div class="lc-section-head"><h4>这条目标此刻的事实</h4><span>' + (t.phase === 'first' ? 'first-queue' : 'probe-row') + '</span></div><p class="lc-note">' + escHtml(factText) + ' · 错误码 ' + escHtml(ev?.errorCode || t.errorCode || '—') + '。<br>' + scopeNote + '</p></div>' +
      '<div class="lc-section"><div class="lc-section-head"><h4>相关探测事件</h4><span>' + number(events.length) + ' 条 · 最近在前</span></div>' + (relEvents || '<p class="lc-note">没有与这个目标精确匹配的探测事件。</p>') + '</div>' +
      '<div class="lc-actions"><button type="button" class="btn copy" data-life-copy="' + escAttr(t.key) + '"><svg class="ico sm" aria-hidden="true"><use href="#i-copy"></use></svg>复制目标标识</button><span class="faint" style="font-size:8.5px">查看因果 → 右侧「假设人工触发」可本地推演</span></div>';
  }
  function renderWindow(t, at){
    const tr = t ? trafficFor(t.tokenId, t.model, t.protocol, at) : null;
    const team = t ? t.token : null;
    if (!tr) {
      const global = SNAPSHOT.traffic.find((x) => trafficFor(x.tokenId, x.model, x.protocol, at));
      const handler = global ? TOKENS.get(global.tokenId) : null;
      windowCard.innerHTML = '<div class="mini-eyebrow"><span>REAL TRAFFIC WINDOW</span><span>不命中</span></div><h3>这条目标没有生效中的流量窗口</h3>' +
        '<div class="window-empty">' + (t && t.phase === 'first' ? '<b>首探天然不受流量延迟。</b> ' : '') + '只有同一 <b>(Key, 模型)</b> 在最近 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟内有真实成功流量，才会延迟后续探测；协议不参与匹配。' + (handler ? '<br>全站另有 1 条真实成功流量：' + escHtml(global.model) + '（' + escHtml(handler.name) + '）。' : '') + '</div>' +
        '<button type="button" class="window-cta" data-jump-scope="traffic">查看命中流量窗口的目标 →</button>';
      return;
    }
    const start = Date.parse(tr.lastSuccessAt), end = tr.until, total = Math.max(1, end - start);
    const nowPct = Math.max(0, Math.min(100, (at - start) / total * 100));
    const dueMs = t.status === 'passed' ? Date.parse(t.dueAt || t.nextAt || 0) : Date.parse(t.nextAt || 0);
    const dueInside = dueMs > start && dueMs < end;
    const duePct = dueInside ? (dueMs - start) / total * 100 : null;
    const why = whyOf(t, at);
    const current = why.code === 'traffic' || why.code === 'traffic-upcoming';
    windowCard.innerHTML = '<div class="mini-eyebrow"><span>REAL TRAFFIC WINDOW</span><span>按 Key × 模型</span></div><h3>' + (current ? '真实流量会把这次探测延后' : '真实流量窗口正在生效') + '</h3>' +
      '<p>' + escHtml(tr.model) + ' · ' + escHtml(team?.name || 'Key #' + tr.tokenId) + ' 在 ' + formatTime(tr.lastSuccessAt, false) + ' 有成功真实流量。窗口 <b>' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟</b>，截至 <b>' + formatTime(tr.until, false) + '</b>（' + countdownSpan(tr.until) + '）。</p>' +
      '<div class="window-track" role="img" aria-label="流量窗口时间刻度"><span class="window-fill" style="width:' + nowPct.toFixed(1) + '%"></span>' + (duePct !== null ? '<span class="window-marker" style="left:' + duePct.toFixed(1) + '%" title="下一次到期时间"></span>' : '') + '</div>' +
      '<div class="window-labels"><b>' + formatTime(tr.lastSuccessAt, false) + '</b><span>现在</span><b>' + formatTime(tr.until, false) + '</b></div>' +
      '<div class="window-legend"><span><i></i>真实成功</span>' + (dueInside ? '<span class="due"><i></i>下次到期 ' + formatTime(new Date(dueMs).toISOString(), false) + '（窗口内）</span>' : '') + '</div>' +
      '<p style="margin-top:8px">' + (t.phase === 'first' ? '<b>首探不适用：</b>这条流量窗口不会延迟首探队列。' : current ? (why.code === 'traffic-upcoming' ? '<b>将来会顺延：</b>当前 nextAt 为 ' + formatTime(t.nextAt, false) + '，落在窗口内；到点后要等窗口结束，约 +' + Math.round((tr.until - dueMs) / 1000) + ' 秒。' : '<b>已到点且被延后：</b>只有 window 结束后才回到后续调度检查。') : '<b>此刻没有挡住这一条：</b>它的 nextAt 是 ' + formatTime(t.nextAt, false) + '，晚于窗口结束。') + '<br>' + (tr.protocolMatches ? '' : '真实记录协议是 ' + protocolLabel(tr.protocol) + '，但延迟键不含协议；当前 ' + protocolLabel(t.protocol) + ' 同样命中。') + '</p>' +
      (t.phase === 'active' ? '<button type="button" class="window-cta" data-jump-scope="traffic">查看全部流量窗口目标 →</button>' : '');
  }
  function simulationFor(t, at){
    if (!t) return null;
    const why = whyOf(t, at); const token = t.token || {};
    if (!tokenOperational(t)) return { state: 'blocked', title: '仍不会成为候选：已停用', detail: '先启用站点、账号和上游 Key，并确认自动探测仍开启。manual 也不会绕过本地停用。' };
    if (t.phase === 'first') return { state: 'blocked', title: '首探不能切 manual 档', detail: 'manual 只适用于 owner=active 的后续探测。首探由自己的独立队列负责；必须等它给出结论或尝试次数用尽交回 active。' };
    const ab = accountBackoffFor(token.accountId, at); const gate = gateFor(token.siteId, at);
    if (ab) return { state: 'blocked', title: '仍会被账号退避挡住', detail: '账号退避会先于 manual 档检查；manual 无法绕过。' + countdown(ab.nextAt) + '结束（' + formatTime(ab.nextAt, false) + '）。' };
    if (gate) return { state: 'blocked', title: '仍会被站点闸门挡住', detail: '站点闸门冷却在 manual 分支选择工作后仍会检查；manual 无法绕过。' + countdown(gate.nextAt) + '结束。' };
    const traffic = trafficFor(t.tokenId, t.model, t.protocol, at);
    const bypass = traffic ? (why.code === 'traffic' ? '会绕过此刻生效的流量延迟，立即比自然排期更早。' : why.code === 'traffic-upcoming' ? '会绕过 nextAt 等待，并跳过原本落在窗口内的流量顺延。' : '会绕过 nextAt 等待；当前虽在流量窗口内，但未到自然排期，实际收益是提前。') : '会绕过 nextAt 等待（本目标没有流量延迟可绕过）。';
    const dueLabel = t.status === 'passed' ? '复审' : '恢复/复审';
    return { state: 'ok', title: '会被提为人工候选（假设）', detail: 'manual 的 ' + dueLabel + '不受 nextAt 与流量延迟限制：' + bypass + ' 但仍要经过计费/租约等 worker 门槛；manual 不受同源速率限制。最终结果仍取决于真实上游，不会在这里伪造成功。' };
  }
  function renderManual(t, at){
    if (!t) { manualCard.innerHTML = '<div class="mini-eyebrow"><span>WHAT IF / 假设推演</span><span>local only</span></div><h3>选一条目标再推演</h3><p>这里会显示“假设现在人工触发”的只读结果。</p>'; return; }
    const sim = simulationFor(t, at);
    manualCard.innerHTML = '<div class="mini-eyebrow"><span>WHAT IF / 假设推演</span><span>local only</span></div><h3>假设现在人工触发</h3><p>不改写快照、不发出请求。只推演 manual 档会绕过什么、仍会被什么挡住。</p>' +
      '<button type="button" class="btn sim-btn" id="manualToggle" aria-pressed="' + state.simulating + '">' + (state.simulating ? '收起假设推演' : '推演：现在人工触发') + '</button>' +
      (state.simulating ? '<div class="sim-result ' + sim.state + '"><span class="sim-flag">假设 · 只读</span><strong>' + escHtml(sim.title) + '</strong><br>' + escHtml(sim.detail) + '</div>' : '');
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
  function recentDistinct(){
    const seen = new Set(); const out = [];
    for (const d of SNAPSHOT.decisions) { const k = d.reason || d.decision; if (!seen.has(k)) { seen.add(k); out.push(d); } if (out.length >= 8) break; }
    return out;
  }
  function decisionRecord(d){
    const token = TOKENS.get(d.tokenId);
    const reason = d.reason || d.decision;
    return '<div class="d-record"><time>' + formatTime(d.at, false) + '</time><span class="dr-main"><b>' + escHtml(token?.name || 'Key #' + d.tokenId) + '</b> · ' + escHtml(reason === 'passed' || reason === 'failed' || reason === 'retry' ? (reason === 'passed' ? '探测通过' : reason === 'failed' ? '探测失败' : '待重试') : decisionReasonLabel(reason)) + '</span><span class="dr-meta">' + (d.tier ? tierLabel(d.tier) + ' · ' : '') + escHtml(d.decision === 'probed' ? '已探' : '跳过') + '</span></div>';
  }
  function renderDecisions(){
    const groups = decisionGroups(); const total = groups.reduce((n, d) => n + d.count, 0); const max = groups[0]?.count || 1;
    $('decisionSub').textContent = '近 24 小时共 ' + number(total) + ' 条 · 最高「' + decisionReasonLabel(groups[0]?.key || '—') + '」' + (groups[0] ? (100 * groups[0].count / total).toFixed(1) : '0') + '% · 点击原因筛选最近明细';
    decisionBars.innerHTML = groups.map((d) => '<button type="button" class="d-row' + (state.decisionReason === d.key ? ' active' : '') + '" data-reason="' + escAttr(d.key) + '" aria-pressed="' + (state.decisionReason === d.key) + '" title="' + escAttr(decisionReasonLabel(d.key) + ' · ' + number(d.count) + ' 次') + '"><span class="d-name">' + escHtml(decisionReasonLabel(d.key)) + '</span><span class="d-count">' + number(d.count) + ' <span class="faint">' + (100 * d.count / total).toFixed(1) + '%</span></span><span class="d-track"><span class="d-fill" style="width:' + Math.max(2, Math.round(d.count / max * 100)) + '%"></span></span></button>').join('');
    $('decisionClear').hidden = !state.decisionReason;
    if (state.decisionReason) {
      const selected = groups.find((g) => g.key === state.decisionReason);
      const filtered = SNAPSHOT.decisions.filter((d) => (d.reason || d.decision) === state.decisionReason);
      $('decisionListTitle').textContent = decisionReasonLabel(state.decisionReason) + ' · 最近 500 条明细中 ' + filtered.length + ' 条';
      if (!filtered.length) {
        decisionList.innerHTML = '<div class="d-empty">最近 500 条明细里没有「' + escHtml(decisionReasonLabel(state.decisionReason)) + '」的逐条记录。24 小时汇总中它出现了 <b>' + number(selected?.count || 0) + ' 次</b>；这里不补造时间线。</div>';
      } else {
        decisionList.innerHTML = filtered.slice(0, 7).map(decisionRecord).join('');
      }
    } else {
      $('decisionListTitle').textContent = '最近调度决策 · 最近 500 条明细';
      const rows = recentDistinct();
      decisionList.innerHTML = rows.length ? rows.map(decisionRecord).join('') : '<div class="d-empty">暂无最近决策明细。</div>';
    }
  }
  function renderRules(){
    const s = SNAPSHOT.settings;
    const stats = document.querySelector('.rule-stats');
    if (stats) stats.innerHTML = '<div><b>' + s.firstSiteRatePerMinute + '/min</b><span>首探同源速率</span></div><div><b>' + s.firstSiteRatePerHour + '/h</b><span>首探小时上限</span></div><div><b>' + s.trafficDelayMinutes + 'm</b><span>流量延迟窗口</span></div>';
  }
  function renderAll(){
    const at = nowMs(); const rows = visibleRows();
    if (!rows.some((r) => r.t.key === state.selectedKey)) {
      const next = rows[0]?.t.key || null;
      if (next !== state.selectedKey) state.simulating = false;
      state.selectedKey = next;
    }
    renderRail(rows);
    const t = state.selectedKey ? TARGET_MAP.get(state.selectedKey) : null;
    renderLife(t, rows, at);
    renderWindow(t, at);
    renderManual(t, at);
    renderDecisions();
    renderRules();
    $('lifeSnapshot').textContent = '快照 ' + formatDateTime(SNAPSHOT.meta.generatedAt) + ' +08:00';
    $('lifeFoot').textContent = 'generatedAt ' + SNAPSHOT.meta.generatedAt + ' · ' + SNAPSHOT.meta.timeZone;
    writeUrl();
  }
  function clearFilters(){ state.scope = 'all'; state.query = ''; state.decisionReason = null; state.simulating = false; state.selectedKey = defaultTarget()?.key || null; $('lifeSearch').value = ''; $('lifeScope').value = 'all'; renderAll(); }
  railList.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-life-clear]')) { clearFilters(); return; }
    const b = ev.target.closest('[data-rail-key]'); if (!b) return;
    state.selectedKey = b.dataset.railKey; state.simulating = false; renderAll();
    const sel = railList.querySelector('.rail-row.selected'); if (sel) sel.focus({ preventScroll: true });
  });
  $('lifeSearch').addEventListener('input', (ev) => { state.query = ev.target.value; state.simulating = false; state.selectedKey = null; renderAll(); });
  $('lifeScope').addEventListener('change', (ev) => { state.scope = ev.target.value; state.simulating = false; state.selectedKey = null; renderAll(); });
  lifeCard.addEventListener('click', (ev) => { const copy = ev.target.closest('[data-life-copy]'); if (copy) copyText(copy.dataset.lifeCopy).then(() => toast('已复制目标标识：' + copy.dataset.lifeCopy)); });
  windowCard.addEventListener('click', (ev) => { const b = ev.target.closest('[data-jump-scope]'); if (!b) return; state.scope = b.dataset.jumpScope; state.query = ''; $('lifeSearch').value = ''; $('lifeScope').value = state.scope; state.selectedKey = null; state.simulating = false; renderAll(); });
  manualCard.addEventListener('click', (ev) => { if (!ev.target.closest('#manualToggle')) return; state.simulating = !state.simulating; renderManual(state.selectedKey ? TARGET_MAP.get(state.selectedKey) : null, nowMs()); });
  decisionBars.addEventListener('click', (ev) => { const b = ev.target.closest('[data-reason]'); if (!b) return; state.decisionReason = state.decisionReason === b.dataset.reason ? null : b.dataset.reason; writeUrl(); renderDecisions(); });
  $('decisionClear').addEventListener('click', () => { state.decisionReason = null; writeUrl(); renderDecisions(); });
  $('lifeRecalc').addEventListener('click', () => { renderAll(); toast('已重算视图；仍是 14:33:43 的只读快照'); });
  window.addEventListener('popstate', () => { readUrl(); renderAll(); });
  readUrl();
  renderAll();
})();

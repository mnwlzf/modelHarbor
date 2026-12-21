(function(){
  'use strict';
  bindCommon();
  const $ = (id) => document.getElementById(id);
  let PAGE_SIZE = window.innerHeight >= 950 ? 10 : window.innerHeight >= 830 ? 8 : 6;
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
  const state = { phase: 'all', issue: 'all', query: '', sort: 'urgency', page: 1, selectedKey: null, simulating: false };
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
    $('ledgerStrip').innerHTML = strip.map((s) => '<button type="button" class="strip-cell tone-' + s.tone + (s.active ? ' is-active' : '') + '" data-strip="' + s.id + '" aria-pressed="' + s.active + '" title="' + escAttr(s.label + '：' + s.value + ' · ' + s.sub) + '"><span class="s-label"><i class="dot"></i>' + s.label + '</span><b>' + s.value + '</b><small>' + escHtml(s.sub) + '</small></button>').join('') + '<div class="strip-cell decision-cell" title="近 24 小时调度决策 ' + number(totalDecisions) + ' 条 · 最高：' + escAttr(decisionReasonLabel(top?.key || '—')) + '"><span class="s-label"><i class="dot" style="background:var(--primary)"></i>近 24h 调度决策</span><b>' + number(totalDecisions) + '</b><small>最高：' + escHtml(decisionReasonLabel(top?.key || '—')) + ' ' + (top ? (100 * top.count / totalDecisions).toFixed(1) : '0') + '%</small></div>';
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
  function causalRow(no, kicker, cls, title, detail){
    return '<div class="c-row ' + cls + '"><span class="r-no">' + no + '</span><i class="r-dot"></i><div class="r-main"><small>' + kicker + '</small><b>' + escHtml(title) + '</b><em>' + detail + '</em></div></div>';
  }
  function causalRail(t, why, at, traffic){
    const q = t.queue; const disabled = !tokenOperational(t);
    const trafficBlocking = why.code === 'traffic' || why.code === 'traffic-upcoming';
    const naturalDue = t.phase === 'first' ? (q?.status === 'failed' ? q.nextAt : t.nextAt) : (t.status === 'passed' ? (t.dueAt || t.nextAt) : t.nextAt);
    let title4, desc4;
    if (disabled) { title4 = '不参与调度'; desc4 = '本地启停关闭'; }
    else if (trafficBlocking) { title4 = '流量窗口内'; desc4 = '下次到期 ' + formatTime(naturalDue, false) + '；窗口至 ' + formatTime(why.until, false) + ' 才结束'; }
    else if (why.until) { title4 = formatTime(why.until, false); desc4 = '截至 ' + formatDateTime(why.until) + '；到期后再等 worker 检查'; }
    else if (why.code === 'first-rate') { title4 = '等站点窗口回落'; desc4 = '首探自己的小时 / 分钟预算已满'; }
    else if (why.code === 'first-next' || why.code === 'first-retry-ready') { title4 = '下一轮扫描'; desc4 = '每 ' + SNAPSHOT.settings.firstIntervalSeconds + ' 秒；每 Key 每轮最多 1 件'; }
    else if (why.code === 'review-due' || why.code === 'queued-check') { title4 = '等 worker 检查'; desc4 = '到点不等于已联网；还要过闸门 / 速率 / 租约'; }
    else if (why.code === 'first-ended') { title4 = '已交回 active'; desc4 = '后续探测接手复审'; }
    else { title4 = '—'; desc4 = '当前快照暂无更近的时间条件'; }
    const stage5 = t.status === 'passed' ? 'r-done' : disabled ? 'r-muted' : 'r-wait';
    const desc5 = t.status === 'passed' ? '有效期至 ' + formatDateTime(t.validUntil) : t.status === 'pending' ? '从未验证 · 没有证据' : '未写健康证据 · ' + failureLabel(t.failureClass) + ' 级';
    const checkDesc = why.code === 'first-rate' ? '首探自己的站点预算' : trafficBlocking ? '真实流量窗口命中' : ['backoff', 'backoff-row', 'gate'].includes(why.code) ? '后续探测退避 / 闸门' : why.code === 'review-wait' ? '尚未到下次时间' : '当前快照的调度状态';
    return '<div class="causal-block"><div class="ci-head"><span>CAUSAL RAIL / 因果链</span><span>5 个检查点</span></div><div class="causal-rail">' +
      causalRow('01', 'CANDIDATE / 候选', 'r-done', '已进入候选', escHtml(protocolLabel(t.protocol)) + ' · Key #' + t.tokenId + '<br>目录原始名') +
      causalRow('02', 'OWNER / 归属', disabled ? 'r-muted' : 'r-done', t.phase === 'first' ? '首次探测' : '后续探测', 'owner = ' + t.phase + '<br>' + (t.phase === 'first' ? '独立首探队列' : '只处理 active 行')) +
      causalRow('03', 'CHECK / 当前检查', disabled ? 'r-muted' : t.status === 'passed' ? 'r-done' : 'r-current', why.label, escHtml(checkDesc)) +
      causalRow('04', 'TIME / 时间条件', disabled ? 'r-muted' : 'r-wait', title4, escHtml(desc4)) +
      causalRow('05', 'EVIDENCE / 证据', stage5, statusText(t.status) + ' · ' + failureLabel(t.failureClass), escHtml(desc5)) +
      '</div></div>';
  }
  function windowBlock(t, why, at, traffic){
    const tok = t.token || {};
    if (!traffic) {
      const first = t.phase === 'first';
      return '<div class="ci-window off"><div class="ci-window-head"><span>REAL TRAFFIC WINDOW / 流量窗口</span><span>不命中</span></div><h4>这条目标没有生效中的流量窗口</h4><p>' + (first ? '<b>首探天然不受流量延迟。</b> ' : '') + '只有同一 <b>(Key, 模型)</b> 在最近 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟内有真实成功流量，才会延迟后续探测；协议不参与匹配。</p></div>';
    }
    const start = Date.parse(traffic.lastSuccessAt), end = traffic.until, total = Math.max(1, end - start);
    const nowPct = Math.max(0, Math.min(100, (at - start) / total * 100));
    const naturalDue = t.status === 'passed' ? (t.dueAt || t.nextAt) : t.nextAt;
    const dueMs = naturalDue ? Date.parse(naturalDue) : 0;
    const dueInside = dueMs > start && dueMs < end;
    const duePct = dueInside ? (dueMs - start) / total * 100 : null;
    const blocking = why.code === 'traffic' || why.code === 'traffic-upcoming';
    const first = t.phase === 'first';
    const title = first ? '首探不受流量延迟' : why.code === 'traffic' ? '真实流量正在延后这次探测' : why.code === 'traffic-upcoming' ? '真实流量会把下次探测顺延' : '真实流量窗口正在生效';
    let detail = '';
    if (first) detail = '即使同 Key、同模型有成功真实流量，首探仍由独立队列按自己的预算和重试推进。';
    else if (why.code === 'traffic-upcoming') detail = '它将在 <b>' + formatTime(naturalDue, false) + '</b> 到点；落入窗口后会等窗口结束，预计顺延 <b>' + Math.max(1, Math.round((traffic.until - dueMs) / 1000)) + ' 秒</b>。';
    else if (why.code === 'traffic') detail = '它的下次时间已经在窗口内，调度器会跳过这条；窗口结束才回到后续检查。';
    else detail = '它此刻没有到点。下次时间 <b>' + formatTime(t.nextAt, false) + '</b> 晚于窗口结束，窗口不会挡住这条。';
    const protMismatch = traffic.protocol !== t.protocol ? '记录协议是 ' + protocolLabel(traffic.protocol) + '，当前是 ' + protocolLabel(t.protocol) + '；延迟键不含协议，所以同样命中。' : '匹配键不含协议；这里同协议只是巧合。';
    return '<div class="ci-window"><div class="ci-window-head"><span>REAL TRAFFIC WINDOW / 流量窗口</span><span>按 Key × 模型</span></div><h4>' + title + '</h4><p>' + escHtml(traffic.model) + ' · ' + escHtml(tok.name || 'Key #' + t.tokenId) + ' 最近真实成功 ' + formatTime(traffic.lastSuccessAt, false) + '，窗口 <b>' + countdownSpan(traffic.displayUntil) + '</b>。</p>' +
      '<div class="window-track" role="img" aria-label="真实流量窗口时间刻度"><span class="window-fill" style="width:' + nowPct.toFixed(1) + '%"></span>' + (duePct !== null ? '<span class="window-marker" style="left:' + duePct.toFixed(1) + '%" title="下一次到期时间"></span>' : '') + '</div>' +
      '<div class="window-labels"><b>' + formatTime(traffic.lastSuccessAt, false) + '</b><span>现在</span><b>' + formatTime(traffic.until, false) + '</b></div>' +
      '<div class="window-legend"><span><i></i>真实成功</span>' + (dueInside ? '<span class="due"><i></i>下次到期 ' + formatTime(naturalDue, false) + '（窗口内）</span>' : '') + '</div>' +
      (first ? '' : '<p style="margin-top:6px">' + detail + '<br>' + escHtml(protMismatch) + '</p>') + '</div>';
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
  function simBlock(t, at){
    const sim = simulationFor(t, at);
    if (!sim) return '';
    return '<div class="ci-window"><div class="ci-window-head"><span>WHAT IF / 假设推演</span><span>LOCAL ONLY</span></div><h4>假设现在人工触发</h4><p>不改写快照、不发出请求。看看 manual 档会绕过什么、仍会被什么挡住。</p><button type="button" class="btn sim-btn" data-sim-toggle aria-pressed="' + state.simulating + '">' + (state.simulating ? '收起假设推演' : '推演：现在人工触发') + '</button>' +
      (state.simulating ? '<div class="sim-result ' + sim.state + '"><span class="sim-flag">假设 · 只读</span><strong>' + escHtml(sim.title) + '</strong><br>' + escHtml(sim.detail) + '</div>' : '') + '</div>';
  }
  function renderInspector(rows){
    const t = state.selectedKey ? TARGET_MAP.get(state.selectedKey) : null;
    if (!t) { inspector.innerHTML = '<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-info"></use></svg><strong>没有选中目标</strong><p>清空筛选后选一行，因果检验器会显示调度、流量窗口与下一步。</p></div>'; return; }
    const at = nowMs(); const why = whyOf(t, at); const tok = t.token || { name: '—', siteName: '—', accountName: '—' }; const events = eventsFor(t); const idx = rows.findIndex((r) => r.t.key === t.key); const traffic = trafficFor(t.tokenId, t.model, t.protocol, at);
    const relEvents = events.slice(0, 3).map((ev) => '<div class="li-event"><time>' + formatTime(ev.at, false) + '</time><span class="e-main" title="' + escAttr(ev.errorCode || ev.status) + '">' + tierLabel(ev.tier) + ' · ' + escHtml(ev.errorCode || ev.status) + '</span><span class="e-meta">' + (ev.httpStatus === 0 ? '无响应' : 'HTTP ' + ev.httpStatus) + ' · ' + ev.durationMs + 'ms</span></div>').join('');
    const note = t.phase === 'first'
      ? '<b>首探独立队列：</b> 自有扫描、并发、超时、站点速率、每 Key 日额度与租约；不共享后续探测的账号退避/站点门。通过、模型明确失败或次数用尽后交回 <b>active</b>。'
      : '<b>后续探测：</b> 只调度 owner=active。失败先分账号/模型/传输，再走各自退避；真实流量按 <b>(Key, 模型)</b> 延后 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟，协议不参与延迟键；manual 不受流量延迟。';
    const nav = '<span class="li-nav"><span class="li-pos">' + (idx >= 0 ? number(idx + 1) + ' / ' + number(rows.length) : '—') + '</span><button type="button" class="li-arrow" data-step="-1" aria-label="上一条" title="上一条" ' + (idx <= 0 ? 'disabled' : '') + '>←</button><button type="button" class="li-arrow" data-step="1" aria-label="下一条" title="下一条" ' + (idx < 0 || idx >= rows.length - 1 ? 'disabled' : '') + '>→</button><button type="button" class="li-arrow" data-copy="' + escAttr(t.key) + '" aria-label="复制目标标识" title="复制目标标识"><svg class="ico sm" aria-hidden="true"><use href="#i-copy"></use></svg></button></span>';
    inspector.innerHTML = '<div class="li-top"><span class="section-kicker">LIFELINE INSPECTOR / 因果检验器</span>' + nav + '</div>' +
      '<div class="li-title"><h2>' + escHtml(t.model) + '</h2><span class="proto">' + protocolLabel(t.protocol) + '</span></div>' +
      '<div class="li-path"><b>' + escHtml(tok.siteName) + '</b> › ' + escHtml(tok.accountName) + ' / <b>' + escHtml(tok.name) + '</b> · Key #' + t.tokenId + ' · ' + phaseLabel(t.phase) + ' · ' + statusText(t.status) + '</div>' +
      '<div class="why-box tone-' + (why.tone || 'muted') + '"><div class="why-label">' + (t.phase === 'first' ? 'WHY NOT FIRST-PROBED YET' : 'WHY NOT ACTIVE-PROBED YET') + '</div><h3>' + escHtml(why.label) + '</h3><p>' + escHtml(why.detail) + '</p>' + (why.until ? '<div class="wait"><svg class="ico" aria-hidden="true"><use href="#i-clock"></use></svg>' + countdownSpan(why.until) + '</div>' : '') + '</div>' +
      causalRail(t, why, at, traffic) +
      windowBlock(t, why, at, traffic) +
      simBlock(t, at) +
      '<details class="li-more"><summary><span>完整字段、相关事件与调度边界</span><span class="li-more-count">' + number(events.length) + ' 条事件</span></summary><div class="li-more-body">' +
        '<div class="li-section"><div class="li-section-head"><h4>完整字段</h4><span>probe / first-queue</span></div>' + infoCells(t, why) + '</div>' +
        '<div class="li-section"><div class="li-section-head"><h4>相关探测事件</h4><span>' + number(events.length) + ' 条 · 最近在前</span></div>' + (relEvents || '<p class="li-note">暂无与这个目标精确匹配的事件。</p>') + '</div>' +
        '<div class="li-section"><div class="li-section-head"><h4>调度边界</h4><span>' + (t.phase === 'first' ? 'first' : 'active') + '</span></div><p class="li-note">' + note + '</p></div>' +
      '</div></details>';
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
    const beforeSelection = state.selectedKey;
    if (!rows.some((r) => r.t.key === state.selectedKey)) {
      const candidate = rows[(state.page - 1) * PAGE_SIZE]; state.selectedKey = candidate ? candidate.t.key : null;
    }
    if (state.selectedKey !== beforeSelection) state.simulating = false;
    const selectedIdx = rows.findIndex((r) => r.t.key === state.selectedKey);
    if (selectedIdx >= 0) state.page = Math.floor(selectedIdx / PAGE_SIZE) + 1;
    renderStrip(); renderScope(); renderChips(); renderTable(rows); renderInspector(rows); writeUrl();
    $('snapText').textContent = '快照 ' + formatDateTime(SNAPSHOT.meta.generatedAt) + ' +08:00';
    $('footSource').textContent = 'generatedAt ' + SNAPSHOT.meta.generatedAt + ' · ' + SNAPSHOT.meta.timeZone;
    const pageSizeLabel = document.querySelector('.pager-size'); if (pageSizeLabel) pageSizeLabel.textContent = PAGE_SIZE + ' 条 / 页';
  }
  function resetFilterUi(){ state.page = 1; state.selectedKey = null; state.simulating = false; }
  $('scopeSeg').addEventListener('click', (ev) => { const b = ev.target.closest('[data-scope]'); if (!b) return; state.phase = b.dataset.scope; state.issue = 'all'; resetFilterUi(); render(); });
  $('issueChips').addEventListener('click', (ev) => { const b = ev.target.closest('[data-issue]'); if (!b) return; state.issue = b.dataset.issue; resetFilterUi(); render(); });
  $('ledgerSearch').addEventListener('input', (ev) => { state.query = ev.target.value; resetFilterUi(); render(); });
  $('sortSelect').addEventListener('change', (ev) => { state.sort = ev.target.value; resetFilterUi(); render(); });
  $('clearBtn').addEventListener('click', () => { state.phase = 'all'; state.issue = 'all'; state.query = ''; state.sort = 'urgency'; $('ledgerSearch').value = ''; $('sortSelect').value = 'urgency'; resetFilterUi(); render(); });
  $('ledgerStrip').addEventListener('click', (ev) => { const b = ev.target.closest('[data-strip]'); if (!b) return; const s = b.dataset.strip; if (s === 'all') { state.phase = 'all'; state.issue = 'all'; } else if (s === 'first-pending' || s === 'first-retry') { state.phase = 'first'; state.issue = s; } else if (s === 'active-blocked') { state.phase = 'active'; state.issue = 'active-blocked'; } else if (s === 'traffic') { state.phase = 'active'; state.issue = 'traffic'; } resetFilterUi(); render(); });
  tbody.addEventListener('click', (ev) => { const tr = ev.target.closest('[data-target-key]'); if (!tr) return; state.selectedKey = tr.dataset.targetKey; state.simulating = false; render(); const n = tbody.querySelector('tr.selected'); if (n) n.focus({ preventScroll: true }); });
  tbody.addEventListener('keydown', (ev) => { if (ev.key !== 'Enter' && ev.key !== ' ') return; const tr = ev.target.closest('[data-target-key]'); if (!tr) return; ev.preventDefault(); state.selectedKey = tr.dataset.targetKey; state.simulating = false; render(); const n = tbody.querySelector('tr.selected'); if (n) n.focus({ preventScroll: true }); });
  $('pager').addEventListener('click', (ev) => { const b = ev.target.closest('[data-page]'); if (!b || b.disabled) return; goPage(Number(b.dataset.page)); });
  function goPage(p){ const rows = filteredRows(); const max = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)); p = Math.min(max, Math.max(1, p)); state.page = p; state.selectedKey = rows[(p - 1) * PAGE_SIZE]?.t.key || null; state.simulating = false; render(); }
  inspector.addEventListener('click', (ev) => {
    const copy = ev.target.closest('[data-copy]'); if (copy) { copyText(copy.dataset.copy).then(() => toast('已复制目标标识：' + copy.dataset.copy)); return; }
    const sim = ev.target.closest('[data-sim-toggle]'); if (sim) { state.simulating = !state.simulating; renderInspector(filteredRows()); return; }
    const step = ev.target.closest('[data-step]'); if (!step || step.disabled) return;
    const rows = filteredRows(); const idx = rows.findIndex((r) => r.t.key === state.selectedKey); const ni = idx + Number(step.dataset.step); if (ni < 0 || ni >= rows.length) return;
    state.selectedKey = rows[ni].t.key; state.page = Math.floor(ni / PAGE_SIZE) + 1; state.simulating = false; render(); const n = tbody.querySelector('tr.selected'); if (n) n.scrollIntoView({ block: 'nearest' });
  });
  empty.addEventListener('click', (ev) => { if (ev.target.closest('[data-clear-all]')) $('clearBtn').click(); });
  $('recalcBtn').addEventListener('click', () => { render(); toast('已重算视图；数据仍为只读快照'); });
  window.addEventListener('popstate', () => { readUrl(); render(); });
  readUrl();
  render();
})();

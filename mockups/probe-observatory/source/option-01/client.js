(function(){
  'use strict';
  bindCommon();
  const $ = (id) => document.getElementById(id);
  const ISSUES = [
    ['all', '全部状态'],
    ['attention', '需关注 / 受阻'],
    ['first-rate', '首探站点限速'],
    ['active-blocked', '后续受阻 / 退避'],
    ['traffic', '真实流量窗口'],
    ['backoff', '账号退避中'],
    ['disabled', '已停用'],
  ];
  const NORMAL_CODES = new Set(['first-next', 'first-ended', 'review-wait', 'review-due']);
  const state = { phase: 'active', issue: 'all', query: '', limit: 14, selectedKey: null };
  const searchInput = $('searchInput');
  const issueSelect = $('issueSelect');
  const targetList = $('targetList');
  const inspector = $('inspector');
  const blockers = $('blockers');
  const content = $('content');
  const EVENTS_BY_TARGET = new Map();
  for (const ev of SNAPSHOT.events) {
    const k = targetKey(ev.tokenId, ev.model, ev.protocol);
    if (!EVENTS_BY_TARGET.has(k)) EVENTS_BY_TARGET.set(k, []);
    EVENTS_BY_TARGET.get(k).push(ev);
  }
  function eventsFor(t){ return EVENTS_BY_TARGET.get(t.key) || []; }
  function number(n){ return Number(n || 0).toLocaleString('en-US'); }
  function toneClass(tone){ return tone && tone !== 'muted' ? tone : ''; }
  function statusTone(status){ return status === 'passed' ? 'green' : status === 'failed' ? 'red' : status === 'retry' ? 'amber' : 'blue'; }
  function statusText(status){ return { passed: '通过', failed: '失败', retry: '待重试', pending: '待验证' }[status] || status || '—'; }
  function targetHaystack(t){ return [t.model, t.protocol, protocolLabel(t.protocol), t.token?.name, t.token?.siteName, t.token?.accountName].filter(Boolean).join(' ').toLowerCase(); }
  function passesIssue(t, why, issue){
    if (issue === 'all') return true;
    if (issue === 'attention') return !NORMAL_CODES.has(why.code) && why.code !== 'disabled';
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
  function sortedFiltered(){
    const at = nowMs();
    const q = state.query.trim().toLowerCase();
    const rows = TARGETS
      .filter((t) => t.phase === state.phase)
      .filter((t) => !q || targetHaystack(t).includes(q))
      .map((t) => ({ t, why: whyOf(t, at) }))
      .filter((x) => passesIssue(x.t, x.why, state.issue));
    rows.sort((a, b) => {
      const da = urgency(a.t, a.why) - urgency(b.t, b.why);
      if (da) return da;
      const ta = Date.parse(a.why.until || a.t.queue?.nextAt || a.t.nextAt || 0) || Number.MAX_SAFE_INTEGER;
      const tb = Date.parse(b.why.until || b.t.queue?.nextAt || b.t.nextAt || 0) || Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return (a.t.token?.name || '').localeCompare(b.t.token?.name || '', 'zh-CN') || a.t.model.localeCompare(b.t.model) || a.t.protocol.localeCompare(b.t.protocol);
    });
    return rows;
  }
  function countsByCode(at){
    const counts = {};
    for (const t of TARGETS) {
      const code = whyOf(t, at).code;
      counts[code] = (counts[code] || 0) + 1;
    }
    return counts;
  }
  function writeUrl(){
    const params = new URLSearchParams();
    params.set('phase', state.phase);
    if (state.query.trim()) params.set('q', state.query.trim());
    if (state.issue !== 'all') params.set('issue', state.issue);
    if (state.selectedKey) params.set('target', state.selectedKey);
    try { history.replaceState(null, '', location.pathname + '?' + params.toString()); } catch (e) {}
  }
  function applyUrlState(){
    const params = new URLSearchParams(location.search);
    const phase = params.get('phase');
    if (phase === 'first' || phase === 'active') state.phase = phase;
    const issue = params.get('issue');
    if (ISSUES.some(([key]) => key === issue)) state.issue = issue;
    state.query = params.get('q') || '';
    searchInput.value = state.query;
    const target = TARGET_MAP.get(params.get('target') || '');
    if (target) { state.phase = target.phase; state.selectedKey = target.key; }
    if (!state.selectedKey) {
      const preferred = TARGETS.find((t) => t.tokenId === 1 && t.model === 'DeepSeek-V4.1-Flash' && t.protocol === 'responses' && t.phase === 'active')
        || TARGETS.find((t) => whyOf(t, nowMs()).code === 'traffic-upcoming')
        || TARGETS.find((t) => t.phase === state.phase);
      if (preferred) { state.phase = preferred.phase; state.selectedKey = preferred.key; }
    }
    state.limit = 14;
  }
  function rebuildIssueOptions(){
    issueSelect.innerHTML = ISSUES.map(([value, label]) => '<option value="' + value + '">' + label + '</option>').join('');
    issueSelect.value = state.issue;
  }
  function resetForFilter(){ state.limit = 14; }
  function renderKpis(){
    const at = nowMs();
    const first = TARGETS.filter((t) => t.phase === 'first');
    const pending = first.filter((t) => t.queue?.status === 'pending').length;
    const retry = first.filter((t) => t.queue?.status === 'failed' && t.probe?.owner !== 'active').length;
    const retryCount = first.filter((t) => t.queue?.status === 'failed').length;
    const whyAll = TARGETS.map((t) => ({ t, why: whyOf(t, at) }));
    const codes = {}; for (const x of whyAll) codes[x.why.code] = (codes[x.why.code] || 0) + 1;
    const firstDisabled = whyAll.filter((x) => x.t.phase === 'first' && x.why.code === 'disabled').length;
    const activeBlocked = TARGETS.filter((t) => t.phase === 'active' && tokenOperational(t) && (t.status === 'failed' || t.status === 'retry'));
    const ab = activeBlocked.filter((t) => t.failureClass === 'account').length;
    const md = activeBlocked.filter((t) => t.failureClass === 'model').length;
    const tr = activeBlocked.filter((t) => t.failureClass === 'transport' || t.status === 'retry').length;
    const satSites = SNAPSHOT.topology.filter((s) => { const r = firstSiteRate(s.id, at); return r.anyFull; });
    const hitActive = TARGETS.filter((t) => t.phase === 'active' && !!trafficFor(t.tokenId, t.model, t.protocol, at)).length;
    const upcoming = codes['traffic-upcoming'] || 0;
    const data = [
      { id: 'first', tone: 'blue', icon: 'layers', label: '首探队列未交回', value: number(first.length), sub: pending + ' 待执行 · ' + retryCount + ' 等待重试 · 含 ' + firstDisabled + ' 停用', subbtn: state.phase === 'first' && state.issue === 'all' },
      { id: 'first-rate', tone: 'amber', icon: 'wave', label: '卡在首探站点速率', value: number(codes['first-rate'] || 0), sub: satSites.length ? satSites.map((s) => s.name).join(' / ') + ' 小时窗口已满' : '暂无站点被限速', subbtn: state.phase === 'first' && state.issue === 'first-rate' },
      { id: 'active-blocked', tone: 'red', icon: 'alert', label: '后续受阻 · 待恢复', value: number(activeBlocked.length), sub: '账号 ' + ab + ' · 模型 ' + md + ' · 传输 ' + tr, subbtn: state.phase === 'active' && state.issue === 'active-blocked' },
      { id: 'traffic', tone: 'violet', icon: 'bolt', label: '真实流量窗口命中', value: number(SNAPSHOT.traffic.length), sub: '1 条记录 · ' + hitActive + ' 个目标在窗口内' + (upcoming ? ' · ' + upcoming + ' 条即将顺延' : ''), subbtn: state.phase === 'active' && state.issue === 'traffic' },
    ];
    $('kpiGrid').innerHTML = data.map((d) => '<button type="button" class="kpi tone-' + d.tone + (d.subbtn ? ' is-active' : '') + '" data-kpi="' + d.id + '" aria-pressed="' + d.subbtn + '"><span class="k-label"><i class="dot"></i>' + d.label + '</span><span class="k-icon"><svg class="ico" aria-hidden="true"><use href="#i-' + d.icon + '"></use></svg></span><b class="k-value">' + d.value + '</b><span class="k-sub">' + escHtml(d.sub) + '</span></button>').join('');
  }
  function renderPulse(){
    const at = nowMs();
    const sites = SNAPSHOT.topology.map((s) => ({ s, r: firstSiteRate(s.id, at) }));
    const sat = sites.filter((x) => x.r.anyFull);
    const pending = TARGETS.filter((t) => t.phase === 'first' && t.queue?.status === 'pending').length;
    const retry = TARGETS.filter((t) => t.phase === 'first' && t.queue?.status === 'failed').length;
    let rateBlocked = 0, disabled = 0, firstDisabled = 0, upcoming = 0, dueTraffic = 0, accountHits = 0;
    for (const t of TARGETS) {
      const why = whyOf(t, at);
      if (why.code === 'first-rate') rateBlocked++;
      if (why.code === 'disabled') { disabled++; if (t.phase === 'first') firstDisabled++; }
      if (why.code === 'traffic-upcoming') upcoming++;
      if (why.code === 'traffic') dueTraffic++;
      if (t.phase === 'active' && t.token && accountBackoffFor(t.token.accountId, at)) accountHits++;
    }
    $('snapStamp').innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-clock"></use></svg>快照 ' + formatDateTime(SNAPSHOT.meta.generatedAt) + ' +08:00';
    $('pulseTime').textContent = 'SNAPSHOT ' + formatDateTime(SNAPSHOT.meta.generatedAt);
    let headline, sub;
    if (sat.length) {
      headline = '<span class="accent">首探在等站点窗口</span>' + (upcoming ? '，<span class="soft">后续有 ' + upcoming + ' 条即将被真实流量顺延</span>。' : (dueTraffic ? '，<span class="soft">后续有 ' + dueTraffic + ' 条正被真实流量延后</span>。' : '，<span class="soft">后续探测还要留意流量窗口</span>。'));
      sub = '首探队列还有 ' + pending + ' 条待执行、' + retry + ' 条等重试（含 ' + firstDisabled + ' 条停用）；其中 ' + rateBlocked + ' 条被首探自己的站点预算拦住（' + sat.map((x) => escHtml(x.s.name) + ' ' + x.r.hourUsed + '/' + x.r.hourLimit).join('、') + '）。后续探测有 ' + accountHits + ' 条受账号退避影响，真实流量延迟只作用于同一 Key × 模型。';
    } else {
      headline = '<span class="accent">两套队列分开跑</span>，<span class="soft">正在等待下一批可执行目标</span>。';
      sub = '首探待执行 ' + pending + ' 条、等待重试 ' + retry + ' 条；后续探测继续按账号退避、站点门、速率与流量窗口分别判断。';
    }
    $('headline').innerHTML = headline;
    $('headlineSub').innerHTML = sub;
    const tags = [
      '<span class="pulse-tag"><i class="dot"></i>首探预算独立</span>',
      '<span class="pulse-tag"><i class="dot"></i>后续 active ' + TARGETS.filter((t) => t.phase === 'active').length + '</span>',
      upcoming + dueTraffic ? '<span class="pulse-tag violet"><i class="dot"></i>流量窗口 ' + (dueTraffic ? dueTraffic + ' 条到点受阻' : upcoming + ' 条即将顺延') + '</span>' : '<span class="pulse-tag"><i class="dot"></i>无流量窗口阻塞</span>',
      '<span class="pulse-tag ' + (disabled ? 'warn' : '') + '"><i class="dot"></i>' + disabled + ' 条停用不调度</span>',
    ];
    $('headlineTags').innerHTML = tags.join('');
    $('refreshBtn').innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-refresh"></use></svg>重算视图';
    $('footSnapshot').textContent = 'generatedAt ' + SNAPSHOT.meta.generatedAt + ' · ' + SNAPSHOT.meta.timeZone;
  }
  function renderQueueHead(){
    const counts = TARGETS.reduce((m, t) => { m[t.phase] = (m[t.phase] || 0) + 1; return m; }, {});
    $('phaseSeg').innerHTML = '<button type="button" role="tab" aria-selected="' + (state.phase === 'first') + '" data-phase="first" class="' + (state.phase === 'first' ? 'active' : '') + '">首次探测 <span class="seg-count">' + counts.first + '</span></button><button type="button" role="tab" aria-selected="' + (state.phase === 'active') + '" data-phase="active" class="' + (state.phase === 'active' ? 'active' : '') + '">后续探测 <span class="seg-count">' + counts.active + '</span></button>';
    rebuildIssueOptions();
    if (searchInput.value !== state.query) searchInput.value = state.query;
    $('queueLegend').innerHTML = '<span>' + (state.phase === 'first' ? '首探独立队列 · 自有速率、租约、重试' : '后续探测 owner=active · 首探结论交回后才进入') + '</span><span>按拦截严重度、再按时间排序</span>';
  }
  function rowTime(t, why){
    if (why.until) return countdownSpan(why.until);
    if (why.code === 'first-rate' || why.code === 'first-expired') return '等窗口回落';
    if (why.code === 'first-next' || why.code === 'first-retry-ready') return '下一轮扫描';
    if (why.code === 'review-due' || why.code === 'queued-check') return '等 worker 检查';
    if (why.code === 'first-ended') return '已交回 active';
    if (why.code === 'disabled') return '不参与';
    return '—';
  }
  function renderList(rows){
    const shown = rows.slice(0, state.limit);
    if (!rows.length) {
      targetList.innerHTML = '<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-search"></use></svg><strong>没有符合条件的目标</strong><p>当前队列里没有匹配这条搜索或筛选的目标。试试另一个队列，或清空条件。</p><button type="button" class="btn" data-clear-filters>清空筛选</button></div>';
    } else {
      targetList.innerHTML = shown.map(({ t, why }) => {
        const stage = stageOf(t, nowMs());
        const token = t.token || { name: '未知 Key', siteName: '未知站点', accountName: '未知账号' };
        return '<button type="button" class="target-row tone-' + why.tone + (t.key === state.selectedKey ? ' selected' : '') + '" data-target-key="' + escAttr(t.key) + '" aria-pressed="' + (t.key === state.selectedKey) + '" title="' + escAttr(t.model + ' · ' + protocolLabel(t.protocol) + ' · ' + token.siteName + ' / ' + token.accountName + ' / ' + token.name) + '">' +
          '<span class="row-mark"><i class="dot"></i></span>' +
          '<span class="row-main"><span class="row-title"><b>' + escHtml(t.model) + '</b><span class="proto">' + protocolLabel(t.protocol) + '</span></span>' +
          '<span class="row-meta">' + escHtml(token.siteName) + '<i>›</i>' + escHtml(token.name) + '</span>' +
          '<span class="row-why"><i class="dot"></i><span>' + escHtml(why.label) + '</span></span></span>' +
          '<span class="row-side"><span class="tag ' + toneClass(why.tone) + '">' + stage.label + '</span><span class="row-time">' + rowTime(t, why) + '</span></span></button>';
      }).join('');
    }
    $('resultCount').textContent = number(rows.length) + ' 条';
    $('listStatus').textContent = rows.length ? '显示 ' + Math.min(shown.length, rows.length) + ' / ' + number(rows.length) + ' 条' : '0 条结果';
    const foot = $('listStatus').parentElement;
    const more = rows.length > shown.length;
    foot.classList.toggle('has-more', more);
    $('loadMoreBtn').textContent = more ? '再显示 ' + Math.min(14, rows.length - shown.length) + ' 条' : '';
  }
  function renderInspector(t){
    if (!t) {
      inspector.innerHTML = '<div class="insp-empty"><svg class="ico" aria-hidden="true"><use href="#i-info"></use></svg><strong>从左侧选一条目标</strong><p>这里会展开调度归属、失败分类、下次时间与相关事件。</p></div>';
      return;
    }
    const at = nowMs();
    const why = whyOf(t, at);
    const stage = stageOf(t, at);
    const token = t.token || { name: '—', siteName: '—', accountName: '—' };
    const events = eventsFor(t);
    const last = events[0] || null;
    const q = t.queue;
    const nextValue = t.phase === 'first'
      ? (q?.status === 'failed' ? formatDateTime(q.nextAt) : (q?.status === 'pending' ? '—（等首探调度）' : formatDateTime(t.nextAt)))
      : formatDateTime(t.nextAt);
    const attempts = t.phase === 'first' ? (q ? (q.attempts || 0) + ' / ' + firstMaxAttempts() : '—') : String(t.failCount ?? '—');
    const httpValue = last ? (last.httpStatus === 0 ? '未拿到响应（0）' : 'HTTP ' + last.httpStatus + ' · ' + last.durationMs + ' ms') : '—';
    const whyTone = why.tone || 'muted';
    const related = events.slice(0, 3).map((ev) => '<div class="insp-event"><time>' + formatTime(ev.at, false) + '</time><span class="ev-main" title="' + escAttr(ev.errorCode || ev.status) + '">' + tierLabel(ev.tier) + ' · ' + (ev.errorCode || ev.status) + '</span><span class="ev-meta">' + (ev.httpStatus === 0 ? '无响应' : 'HTTP ' + ev.httpStatus) + ' · ' + ev.durationMs + 'ms</span></div>').join('');
    const scopeNote = t.phase === 'first'
      ? '<b>首探是独立队列。</b> 自己的站点速率、并发、租约、重试与参数；不共享后续探测的账号退避和站点门。首探通过、模型明确失败或次数用尽后，证据行交回 <b>active</b>。'
      : '<b>后续探测只处理 owner=active。</b> 先看账号退避、站点门、同源速率和租约。真实流量按 <b>(Key, 模型)</b> 延后 ' + SNAPSHOT.settings.trafficDelayMinutes + ' 分钟；协议不参与延迟键，manual 档与首探队列不受影响。';
    inspector.innerHTML =
      '<div class="insp-topline"><span class="section-kicker">INSPECTOR / 当前调查</span><span class="tag ' + toneClass(why.tone) + '">' + stage.label + '</span></div>' +
      '<div class="insp-select"><div class="insp-model">' + escHtml(t.model) + '</div><span class="proto">' + protocolLabel(t.protocol) + '</span></div>' +
      '<div class="insp-path"><b>' + escHtml(token.siteName) + '</b><span class="sep">›</span><span>' + escHtml(token.accountName) + '</span><span class="sep">/</span><span>' + escHtml(token.name) + '</span></div>' +
      '<div class="why-box tone-' + whyTone + '"><div class="why-top"><svg class="ico" aria-hidden="true"><use href="#i-' + (why.tone === 'violet' ? 'wave' : why.tone === 'red' ? 'alert' : 'info') + '"></use></svg>' + (t.phase === 'first' ? '首探 / 为什么还没探' : '后续 / 为什么还没轮到') + '</div><h3>' + escHtml(why.label) + '</h3><p>' + escHtml(why.detail) + '</p>' + (why.until ? '<div class="why-wait"><svg class="ico sm" aria-hidden="true"><use href="#i-clock"></use></svg>' + countdownSpan(why.until) + '</div>' : '') + '</div>' +
      '<dl class="insp-grid">' +
        '<div class="insp-cell"><dt>调度归属</dt><dd>' + (t.phase === 'first' ? '首次探测 · first' : '后续探测 · active') + '</dd></div>' +
        '<div class="insp-cell"><dt>健康 / 失败分类</dt><dd class="' + (t.status === 'passed' ? 'good' : t.status === 'failed' ? 'bad' : '') + '">' + statusText(t.status) + ' · ' + failureLabel(t.failureClass) + '</dd></div>' +
        '<div class="insp-cell"><dt>最近测试</dt><dd class="mono">' + formatDateTime(t.testedAt) + '</dd></div>' +
        '<div class="insp-cell"><dt>下次动作时间</dt><dd class="mono">' + escHtml(nextValue) + '</dd></div>' +
        '<div class="insp-cell"><dt>' + (t.phase === 'first' ? '尝试次数 / 上限' : '失败计数 failCount') + '</dt><dd class="mono">' + escHtml(attempts) + '</dd></div>' +
        '<div class="insp-cell"><dt>证据有效期</dt><dd class="mono">' + formatDateTime(t.validUntil) + '</dd></div>' +
        '<div class="insp-cell"><dt>最近 HTTP / 耗时</dt><dd class="mono">' + httpValue + '</dd></div>' +
        '<div class="insp-cell"><dt>最近错误码</dt><dd class="mono">' + escHtml(last?.errorCode || t.errorCode || '—') + '</dd></div>' +
      '</dl>' +
      '<div class="insp-section"><div class="insp-section-head"><h4>相关探测事件</h4><span>' + number(events.length) + ' 条</span></div>' + (related || '<div class="scope-note">暂无与这个目标精确匹配的事件。</div>') + '</div>' +
      '<div class="insp-section"><div class="insp-section-head"><h4>调度边界</h4><span>' + (t.phase === 'first' ? 'first' : 'active') + '</span></div><div class="scope-note">' + scopeNote + '</div></div>' +
      '<div class="insp-actions"><button type="button" class="btn copy-target" data-copy="' + escAttr(t.key) + '"><svg class="ico sm" aria-hidden="true"><use href="#i-copy"></use></svg>复制目标标识</button><button type="button" class="btn quiet" data-insp-toast="策略在「全局设置 › 探测策略」；本原型不跳转、不写设置">查看策略入口</button></div>';
  }
  function renderBlockers(){
    const at = nowMs();
    const sites = SNAPSHOT.topology.map((s) => ({ s, r: firstSiteRate(s.id, at) })).filter((x) => x.r.anyFull).sort((a, b) => (b.r.hourUsed - b.r.hourLimit) - (a.r.hourUsed - a.r.hourLimit));
    const firstRateCount = TARGETS.filter((t) => whyOf(t, at).code === 'first-rate').length;
    const backoffs = SNAPSHOT.backoffs.filter((b) => Date.parse(b.nextAt) > at);
    const backoffHit = TARGETS.filter((t) => t.phase === 'active' && t.token && accountBackoffFor(t.token.accountId, at)).length;
    const trafficRows = SNAPSHOT.traffic.filter((tr) => trafficFor(tr.tokenId, tr.model, tr.protocol, at));
    const trafficHit = TARGETS.filter((t) => t.phase === 'active' && trafficFor(t.tokenId, t.model, t.protocol, at)).length;
    const trafficUpcoming = TARGETS.filter((t) => whyOf(t, at).code === 'traffic-upcoming').length;
    const trafficDue = TARGETS.filter((t) => whyOf(t, at).code === 'traffic').length;
    const activeGates = SNAPSHOT.gates.filter((g) => Date.parse(g.nextAt) > at);
    const rateHtml = sites.length ? '<div class="meter-list">' + sites.slice(0, 2).map(({ s, r }) => {
      const val = r.hourFull ? r.hourUsed + ' / ' + r.hourLimit + ' 次 / 小时' : r.minuteUsed + ' / ' + r.minuteLimit + ' 次 / 分钟';
      const pct = Math.min(100, Math.round((r.hourFull ? r.hourUsed / r.hourLimit : r.minuteUsed / r.minuteLimit) * 100));
      return '<div class="meter-row"><div class="meter-head"><b><i class="dot"></i>' + escHtml(s.name) + '</b><span>' + val + '</span></div><div class="meter-track"><div class="meter-fill" style="width:' + pct + '%"></div></div></div>';
    }).join('') + '</div>' : '<div class="blocker-muted"><span class="status-dot"></span>当前首探站点预算均未满。</div>';
    const backoffHtml = backoffs.length ? backoffs.map((b) => {
      const tok = TOKEN_LIST.find((x) => x.accountId === b.accountId);
      const acc = tok ? tok.accountName : '账号 #' + b.accountId;
      const site = tok ? tok.siteName : '';
      return '<div class="metric-line"><span class="ml-name" title="' + escAttr(site + ' / ' + acc) + '">' + escHtml(site + ' / ' + acc) + '</span><span class="ml-count">' + escHtml(b.reason) + '</span></div><p>账号范围内的后续探测暂停；首探队列不共享此退避。' + countdownSpan(b.nextAt) + '结束。</p>';
    }).join('') : '<div class="blocker-muted"><span class="status-dot"></span>没有正在生效的账号退避。</div>';
    const trafficHtml = trafficRows.length ? (() => {
      const tr = trafficRows[0]; const tok = TOKENS.get(tr.tokenId); const until = new Date(Date.parse(tr.lastSuccessAt) + Number(SNAPSHOT.settings.trafficDelayMinutes) * 60000).toISOString();
      return '<div class="metric-line"><span class="ml-name" title="' + escAttr(tr.model + ' · ' + protocolLabel(tr.protocol)) + '">' + escHtml(tr.model) + ' <span class="faint">· ' + protocolLabel(tr.protocol) + '</span></span><span class="ml-count">' + escHtml(tok?.name || 'Key #' + tr.tokenId) + '</span></div><p>最近成功 ' + formatTime(tr.lastSuccessAt, false) + '，窗口 <b>' + countdownSpan(until) + '</b>。按 <b>(Key, 模型)</b> 精确匹配，协议不参与。<br>命中 ' + trafficHit + ' 个 active 行' + (trafficDue ? ' · ' + trafficDue + ' 条已到点受阻' : ' · ' + trafficUpcoming + ' 条将在窗口内到点顺延') + '。</p>';
    })() : '<div class="blocker-muted"><span class="status-dot"></span>没有生效中的真实流量窗口。</div>';
    blockers.innerHTML =
      '<div class="blockers-head"><div><span class="section-kicker">BLOCKERS / 拦截</span><h2 id="blockersTitle">正在拦住它们</h2></div><span class="b-total">' + number(firstRateCount + backoffHit + trafficHit) + ' 条受影响</span></div>' +
      '<section class="blocker"><div class="blocker-top"><h3>首探 · 站点小时预算</h3><span class="tag ' + (sites.length ? 'amber' : 'green') + '">' + (sites.length ? sites.length + ' 个站点满' : '未满') + '</span></div><p>首探自己的同源预算，与后续探测分开计数；扫描节拍 ' + SNAPSHOT.settings.firstIntervalSeconds + ' 秒不等于能立刻联网。</p>' + rateHtml + '<button type="button" class="btn blocker-btn" data-blocker-filter="first-rate">查看被拦下的 ' + number(firstRateCount) + ' 条 <span aria-hidden="true">→</span></button></section>' +
      '<section class="blocker"><div class="blocker-top"><h3>后续 · 真实流量窗口</h3><span class="tag violet">' + (trafficRows.length ? '10 分钟窗口' : '无记录') + '</span></div><p>成功真实流量让同一个 <b>(Key, 模型)</b> 的合成探测延后；同 Key 其它模型照常排期。</p>' + trafficHtml + '<button type="button" class="btn blocker-btn" data-blocker-filter="traffic">查看窗口内的 ' + trafficHit + ' 个目标 <span aria-hidden="true">→</span></button></section>' +
      '<section class="blocker"><div class="blocker-top"><h3>后续 · 账号退避</h3><span class="tag ' + (backoffs.length ? 'red' : 'green') + '">' + (backoffs.length ? backoffs.length + ' 个账号' : '无') + '</span></div><p>账号级失败退避只退该账号的后续探测；不写站点门，不牵连首探。</p>' + backoffHtml + '<button type="button" class="btn blocker-btn" data-blocker-filter="backoff">查看受影响的后续目标 <span aria-hidden="true">→</span></button></section>' +
      '<p class="blocker-note">站点闸门：当前生效 ' + activeGates.length + ' 个。快照里的 ' + SNAPSHOT.gates.length + ' 条 gate 记录均已到期；到期不等于正在冷却。</p>';
  }
  function renderEventFeed(){
    const rows = SNAPSHOT.events.slice(0, 6);
    $('eventFeed').innerHTML = rows.map((ev) => {
      const tok = TOKENS.get(ev.tokenId);
      return '<button type="button" class="event-row" data-event-key="' + escAttr(targetKey(ev.tokenId, ev.model, ev.protocol)) + '" title="' + escAttr(ev.model + ' · ' + protocolLabel(ev.protocol) + ' · ' + (tok?.name || '') + ' · ' + (ev.errorCode || ev.status)) + '"><time>' + formatTime(ev.at, false) + '</time><span class="event-main"><b>' + escHtml(ev.model) + '</b> <em>' + protocolLabel(ev.protocol) + '</em> <span>· ' + escHtml(tok?.name || 'Key #' + ev.tokenId) + '</span></span><span class="event-side"><span class="tag ' + statusTone(ev.status) + '">' + statusText(ev.status) + '</span><span class="event-duration">' + ev.durationMs + 'ms</span></span></button>';
    }).join('');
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
  function renderDecisionBars(){
    const rows = decisionGroups(); const total = rows.reduce((n, x) => n + x.count, 0); const max = rows[0]?.count || 1;
    $('decisionTotal').textContent = number(total) + ' 次 · 全量落库';
    $('decisionBars').innerHTML = rows.slice(0, 6).map((d) => '<div class="decision-row" title="' + escAttr(decisionReasonLabel(d.key) + ' · ' + number(d.count) + ' 次') + '"><span class="d-label">' + escHtml(decisionReasonLabel(d.key)) + '</span><span class="d-value">' + number(d.count) + ' <span class="faint">' + (100 * d.count / total).toFixed(1) + '%</span></span><span class="d-track"><span class="d-fill" style="width:' + Math.max(2, Math.round(100 * d.count / max)) + '%"></span></span></div>').join('');
  }
  function render(){
    const at = nowMs();
    renderPulse();
    renderKpis();
    renderQueueHead();
    renderBlockers();
    renderEventFeed();
    renderDecisionBars();
    let rows = sortedFiltered();
    if (!rows.some((x) => x.t.key === state.selectedKey)) state.selectedKey = rows[0]?.t.key || null;
    const selected = state.selectedKey ? TARGET_MAP.get(state.selectedKey) : null;
    renderList(rows);
    renderInspector(selected);
    writeUrl();
  }
  function setKpi(id){
    if (id === 'first') { state.phase = 'first'; state.issue = 'all'; }
    else if (id === 'first-rate') { state.phase = 'first'; state.issue = 'first-rate'; }
    else if (id === 'active-blocked') { state.phase = 'active'; state.issue = 'active-blocked'; }
    else if (id === 'traffic') { state.phase = 'active'; state.issue = 'traffic'; }
    state.query = ''; searchInput.value = ''; resetForFilter(); render();
  }
  function clearFilters(){ state.issue = 'all'; state.query = ''; searchInput.value = ''; resetForFilter(); render(); }
  function jumpToTarget(key){
    const t = TARGET_MAP.get(key);
    if (!t) { toast('这条记录在快照中没有对应的当前证据行'); return; }
    state.phase = t.phase; state.issue = 'all'; state.query = ''; searchInput.value = ''; state.selectedKey = t.key; resetForFilter(); render();
    const selected = targetList.querySelector('.target-row.selected'); if (selected) selected.focus({ preventScroll: true });
  }
  $('kpiGrid').addEventListener('click', (ev) => { const b = ev.target.closest('[data-kpi]'); if (b) setKpi(b.dataset.kpi); });
  $('phaseSeg').addEventListener('click', (ev) => { const b = ev.target.closest('[data-phase]'); if (!b) return; state.phase = b.dataset.phase; state.issue = 'all'; state.selectedKey = null; resetForFilter(); render(); });
  issueSelect.addEventListener('change', () => { state.issue = issueSelect.value; state.limit = 14; render(); });
  searchInput.addEventListener('input', () => { state.query = searchInput.value; state.limit = 14; render(); });
  targetList.addEventListener('click', (ev) => {
    const clear = ev.target.closest('[data-clear-filters]'); if (clear) { clearFilters(); return; }
    const row = ev.target.closest('[data-target-key]'); if (!row) return;
    state.selectedKey = row.dataset.targetKey; render(); const selected = targetList.querySelector('.target-row.selected'); if (selected) selected.focus({ preventScroll: true });
  });
  $('loadMoreBtn').addEventListener('click', () => { state.limit += 14; render(); });
  inspector.addEventListener('click', (ev) => {
    const copy = ev.target.closest('[data-copy]'); if (copy) { copyText(copy.dataset.copy).then(() => toast('已复制目标标识：' + copy.dataset.copy)); return; }
    const t = ev.target.closest('[data-insp-toast]'); if (t) { toast(t.dataset.inspToast); }
  });
  $('eventFeed').addEventListener('click', (ev) => { const b = ev.target.closest('[data-event-key]'); if (b) jumpToTarget(b.dataset.eventKey); });
  blockers.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-blocker-filter]'); if (!b) return;
    const f = b.dataset.blockerFilter;
    state.phase = f === 'first-rate' ? 'first' : 'active'; state.issue = f; state.query = ''; searchInput.value = ''; resetForFilter(); render();
  });
  $('refreshBtn').addEventListener('click', () => { render(); toast('已重算视图；数据仍是 14:33:43 的只读快照'); });
  window.addEventListener('popstate', () => { applyUrlState(); rebuildIssueOptions(); render(); });
  applyUrlState();
  rebuildIssueOptions();
  render();
})();

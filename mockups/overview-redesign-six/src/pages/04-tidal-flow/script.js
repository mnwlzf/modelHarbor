(function () {
  const M = window.MH, D = M.data, $ = M.$, $$ = M.$$, esc = M.esc, O = D.routing.overview;
  const S = { range: 'today', stage: 0 };
  const stages = [
    { no: '01', title: '下游请求', en: 'INGRESS', val: '25,375', note: '滚动 7 日请求 · 今日 1,244', color: '#0d9b95', pct: 100, detail: '下游带着分发 Key 和模型名进入网关。本周 25,375 次调用里，前三名路由承载了 23,270 次，集中度 91.7%；今日截至 10:17 已记录 1,244 次。', facts: [['请求量', '25,375', '7 日滚动'], ['成功', '24,959', '98.36%'], ['异常与在途', '416', '1.64%'], ['今日请求', '1,244', '99.04% 成功']] },
    { no: '02', title: '路由决策', en: 'ROUTE', val: '187,127', note: '候选评估 · eligible 65,450', color: '#2b9ed1', pct: 86, detail: '每次选路都会逐个评估候选。最常见的拦截原因是有效倍率高于 Key 上限（59,973 次）与证据不足（47,199 次）；这是系统在按规则剔除不可用候选，不是请求失败。', facts: [['候选评估', '187,127', 'reasonEvaluations'], ['命中可用', '65,450', 'eligible'], ['倍率超上限', '59,973', '有效倍率 > maxRate'], ['证据失败', '47,199', 'evidence_failed']] },
    { no: '03', title: '上游尝试', en: 'ATTEMPT', val: '25,365', note: '上游尝试 · 成功 24,959', color: '#5d8edb', pct: 95, detail: '请求真正发往上游后形成尝试。7 日内 25,365 次尝试、24,959 次成功；108 次请求失败、247 次结果未知、42 次取消，另有 19 次仍在运行。不可知结果不重放。', facts: [['上游尝试', '25,365', '比请求少 10'], ['尝试成功', '24,959', 'attemptsSucceeded'], ['失败请求', '108', 'failed'], ['结果未知', '247', 'outcome unknown']] },
    { no: '04', title: '账单回写', en: 'SETTLE', val: '93', note: '笔待回写 · 54 正常 / 39 上游失败', color: '#d39442', pct: 58, detail: '调用结束不等于账已补齐。当前 93 笔待回写：54 笔正常待匹配，最久 9 分钟；39 笔因上游失败待补，最久已等待约 6.7 天。账本本身无冲突、无过期，回写进程未暂停。', facts: [['待回写', '93', 'pendingRows'], ['正常待匹配', '54', '最久 9 分钟'], ['上游失败待补', '39', '最久约 6.7 天'], ['账本冲突 / 过期', '0 / 0', '3,342 行缓存']] },
    { no: '05', title: '经营结果', en: 'MARGIN', val: '$10.8190', note: '今日已确认毛利 · 非最终利润', color: '#155b65', pct: 88, detail: '已确认的归因实收减去已确认成本，得到今天暂时留下的毛利。还有 58 笔请求待补账、3 笔无法匹配，最终利润仍可能变化，所以这里只称「已确认毛利」。', facts: [['归因实收', '$12.2645', '今日'], ['已确认成本', '$1.4455', '请求 + 探测'], ['已确认毛利', '$10.8190', '毛利率 88.21%'], ['近 7 天毛利', '$144.3280', '毛利率 65.91%']] },
  ];
  function paintRange() {
    const isT = S.range === 'today', c = isT ? D.today : D.week, t = c.summary, b = t.byStatus, s = c.consumption.totals, p = c.profit.totals, v = c.derived;
    $('#tf-requests').textContent = M.fmtInt(t.total); $('#tf-requests-note').textContent = '其中成功 ' + M.fmtInt(b.succeeded) + ' 次'; $('#tf-requests-unit').textContent = isT ? '次调用 · 截至 10:17' : '次调用 · 近 7 天';
    $('#tf-rate').textContent = v.successPct + '%'; $('#tf-rate-sub').textContent = M.fmtInt(b.succeeded) + ' / ' + M.fmtInt(t.total); $('#tf-rate-bar').style.width = v.successPct + '%';
    $('#tf-spend').textContent = M.fmtUsd(s.combinedActualUsd, 4); $('#tf-spend-sub').textContent = isT ? '今日含探测' : '近 7 天含探测'; $('#tf-spend-note').textContent = '请求 ' + M.fmtUsd(s.actualUsd, 4) + ' · 探测 ' + M.fmtUsd(s.probe.actualUsd, 4);
    const rest = (b.failed || 0) + (b.outcome_unknown || 0) + (b.cancelled || 0) + (b.running || 0);
    $('#tf-anomalies').textContent = M.fmtInt(rest); $('#tf-anomalies-note').textContent = '失败 ' + (b.failed || 0) + ' · 未知 ' + (b.outcome_unknown || 0) + ' · 取消 ' + (b.cancelled || 0) + ' · 运行 ' + (b.running || 0); $('#tf-anomalies-unit').textContent = isT ? '次未计入成功' : '次未计入成功';
    $('#tf-margin').textContent = M.fmtUsd(p.confirmedMarginUsd, 4); $('#tf-margin-pct').textContent = v.marginPct + '%';
    $('#tf-asof').textContent = isT ? '2026-12-28 · 截至 10:17 · Asia/Shanghai' : '2026-12-22 至 12-28 · 含今日 · Asia/Shanghai';
    $$('.tf-seg-btn').forEach((el) => el.classList.toggle('is-active', el.dataset.range === S.range)); drawChart();
  }
  function paintStages() {
    $('#tf-stages').innerHTML = stages.map((s, i) => '<button type="button" class="tf-stage' + (i === S.stage ? ' is-active' : '') + '" data-stage="' + i + '" style="--sc:' + s.color + '"><span class="tf-stage-node">' + s.no + '</span><span class="tf-stage-title">' + s.title + '<em>' + s.en + '</em></span><span class="tf-stage-val">' + s.val + '</span><span class="tf-stage-note">' + s.note + '</span><span class="tf-stage-line"><i style="width:' + s.pct + '%"></i></span></button>').join('');
    const s = stages[S.stage];
    $('#tf-detail').innerHTML = '<span class="tf-detail-mark" style="background:' + s.color + '">' + s.no + '</span><div class="tf-detail-copy"><strong>' + s.title + ' · 这一步在发生什么</strong><p>' + s.detail + '</p></div><div class="tf-detail-facts">' + s.facts.map((f) => '<div><span>' + f[0] + '</span><b>' + f[1] + '</b><em>' + f[2] + '</em></div>').join('') + '</div>';
  }
  function drawChart() {
    const box = $('#tf-chart'); if (!box) return; const isT = S.range === 'today';
    const rows = D.routing.hourly.filter((r) => isT ? r.hour.startsWith('12-28') : true);
    const ok = rows.reduce((n, r) => n + r.succeeded, 0), total = rows.reduce((n, r) => n + r.total, 0);
    $('#tf-chart-title').textContent = isT ? '今天，请求的潮起潮落' : '过去 7 天，请求的潮起潮落'; $('#tf-chart-total').textContent = M.fmtInt(total); $('#tf-chart-rate').textContent = total ? (ok / total * 100).toFixed(2) + '%' : M.DASH; $('#tf-chart-label').textContent = isT ? '次请求 · 今日 00:00 起' : '次请求 · 滚动 7 日'; $('#tf-chart-window').textContent = isT ? '12-28 00:00 — 10:17' : '12-21 10:17 — 12-28 10:17';
    const W = Math.max(580, box.clientWidth || 780), H = 230, L = 36, R = 10, T = 16, B = 27, pw = W - L - R, ph = H - T - B;
    const max = Math.max(10, ...rows.map((r) => r.total)); const step = isT ? 50 : 100, ymax = Math.ceil(max / step) * step;
    const x = (i) => L + (rows.length === 1 ? pw / 2 : i / (rows.length - 1) * pw), y = (v) => T + ph - v / ymax * ph;
    let grid = '';
    for (let i = 0; i <= 4; i++) { const val = ymax * i / 4, yy = y(val); grid += '<line x1="' + L + '" y1="' + yy + '" x2="' + (W - R) + '" y2="' + yy + '" stroke="#e1f0ee" stroke-width="1" ' + (i ? 'stroke-dasharray="3 5"' : '') + '/><text x="' + (L - 7) + '" y="' + (yy + 3) + '" text-anchor="end" font-size="8.5" fill="#8ca9ab" font-family="var(--sh-num)">' + M.fmtInt(Math.round(val)) + '</text>'; }
    const line = (key) => rows.map((r, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(r[key]).toFixed(1)).join(' ');
    const area = line('total') + ' L' + x(rows.length - 1).toFixed(1) + ' ' + (T + ph) + ' L' + x(0).toFixed(1) + ' ' + (T + ph) + ' Z';
    let marks = '';
    rows.forEach((r, i) => { const bad = r.total - r.succeeded; if (bad > 0) marks += '<circle cx="' + x(i) + '" cy="' + y(r.total) + '" r="' + Math.min(4.2, 1.7 + Math.sqrt(bad) * .38) + '" fill="#ef9b73" stroke="#fff" stroke-width="1.2"/>'; });
    let hits = '';
    rows.forEach((r, i) => { const left = i === 0 ? L : (x(i - 1) + x(i)) / 2, right = i === rows.length - 1 ? W - R : (x(i) + x(i + 1)) / 2; hits += '<rect x="' + left + '" y="' + T + '" width="' + Math.max(1, right - left) + '" height="' + ph + '" fill="transparent" tabindex="0" data-tip="' + esc(r.hour + ' · 共 ' + M.fmtInt(r.total) + ' 次\\n成功 ' + M.fmtInt(r.succeeded) + ' · 其余 ' + M.fmtInt(r.total - r.succeeded)) + '"/>'; });
    let labels = '';
    if (isT) rows.forEach((r, i) => { if (i % 2 === 0 || i === rows.length - 1) labels += '<text x="' + x(i) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="8.5" fill="#8ca9ab" font-family="var(--sh-num)">' + r.hour.slice(-5, -3) + ':00</text>'; });
    else { const days = {}; rows.forEach((r, i) => { const d = r.hour.slice(0, 5); if (!days[d]) days[d] = [i, i]; days[d][1] = i; }); Object.entries(days).forEach(([d, ab]) => { labels += '<text x="' + ((x(ab[0]) + x(ab[1])) / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="8.5" fill="#8ca9ab" font-family="var(--sh-num)">' + d.replace('-', '/') + '</text>'; }); }
    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="group" aria-label="请求潮汐面积图"><defs><linearGradient id="tfArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#21b8ad" stop-opacity=".38"/><stop offset=".7" stop-color="#61d4d0" stop-opacity=".1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><linearGradient id="tfLine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#16aaa1"/><stop offset="1" stop-color="#2d9bd2"/></linearGradient></defs>' + grid + '<path d="' + area + '" fill="url(#tfArea)"/><path d="' + line('total') + '" fill="none" stroke="url(#tfLine)" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"/><path d="' + line('succeeded') + '" fill="none" stroke="#12a69b" stroke-width="1.1" opacity=".65"/>' + marks + hits + labels + '</svg>';
  }
  function paintSites() {
    const rows = D.week.consumption.sites.filter((s) => s.combinedActualUsd !== null).sort((a, b) => Number(b.combinedActualUsd) - Number(a.combinedActualUsd)); const max = Number(rows[0].combinedActualUsd);
    $('#tf-sites').innerHTML = rows.map((s) => '<div class="tf-site-row" data-tip="' + esc(s.name + ' · 近 7 天\\n请求实付 ' + M.fmtUsd(s.actualUsd, 4) + ' · 探测 ' + M.fmtUsd(s.probeUsd, 4) + '\\n合计 ' + M.fmtUsd(s.combinedActualUsd, 4) + ' · ' + M.fmtInt(s.requests) + ' 次计费请求') + '"><strong>' + esc(s.name) + '</strong><span class="tf-site-track"><i style="width:' + Math.max(3, Number(s.combinedActualUsd) / max * 100) + '%"></i></span><b>' + M.fmtUsd(s.combinedActualUsd, 2) + '</b></div>').join('');
  }
  document.addEventListener('click', (e) => { const r = e.target.closest('.tf-seg-btn'); if (r) { S.range = r.dataset.range; paintRange(); return; } const s = e.target.closest('[data-stage]'); if (s) { S.stage = Number(s.dataset.stage); paintStages(); } });
  let timer; window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(drawChart, 120); });
  paintRange(); paintStages(); paintSites();
})();

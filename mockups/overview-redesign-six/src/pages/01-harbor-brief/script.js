(function () {
  const M = window.MH, D = M.data, $ = M.$, $$ = M.$$, esc = M.esc;
  const S = { range: 'today' };
  const ctx = () => S.range === 'today' ? D.today : D.week;
  function paintKpis() {
    const c = ctx(), t = c.summary, p = c.profit.totals, s = c.consumption.totals, v = c.derived, isT = S.range === 'today';
    $('#hb-spend').textContent = M.fmtUsd(s.combinedActualUsd, 4);
    $('#hb-spend-split').innerHTML = '<span>请求 <b>' + M.fmtUsd(s.actualUsd, 4) + '</b></span><span>探测 <b>' + M.fmtUsd(s.probe.actualUsd, 4) + '</b></span>';
    $('#hb-spend-ratio').textContent = '实付 / 标价 ' + v.actualToListedPct + '%';
    $('#hb-spend-chip').textContent = isT ? '今日 · 截至 10:17' : '近 7 天 · 含今日';
    $('#hb-requests').textContent = M.fmtInt(t.total);
    $('#hb-requests-note').textContent = isT ? '截至 10:17' : '12-22 至 12-28';
    $('#hb-success-count').textContent = M.fmtInt(t.byStatus.succeeded);
    $('#hb-success-rate').textContent = v.successPct + '%';
    $('#hb-success-bar').style.width = v.successPct + '%';
    $('#hb-margin').textContent = M.fmtUsd(p.confirmedMarginUsd, 4);
    $('#hb-margin-pct').textContent = v.marginPct + '%';
    $('#hb-revenue').textContent = M.fmtUsd(p.attributedRevenueUsd, 4);
    $('#hb-cost').textContent = M.fmtUsd(p.confirmedCostUsd, 4);
    const b = t.byStatus; const rest = (b.failed || 0) + (b.outcome_unknown || 0) + (b.cancelled || 0) + (b.running || 0);
    $('#hb-anomalies').textContent = M.fmtInt(rest);
    $('#hb-anomaly-window').textContent = isT ? '今日' : '近 7 天';
    $('#hb-anomaly-list').innerHTML = [['failed', '失败', ''], ['outcome_unknown', '结果未知', 'is-warn'], ['cancelled', '已取消', ''], ['running', '运行中', 'is-warn']].map(([k, label, cls]) => '<div class="' + cls + '"><span>' + label + '</span><b>' + M.fmtInt(b[k] || 0) + '</b></div>').join('');
    $('#hb-range-label').textContent = isT ? '2026-12-28 · 业务日进行中' : '2026-12-22 至 12-28 · 含今日';
    $$('.hb-seg-btn').forEach((el) => el.classList.toggle('is-active', el.dataset.range === S.range));
    drawChart();
  }
  function drawChart() {
    const box = $('#hb-chart'); if (!box) return;
    const isT = S.range === 'today';
    let rows = D.routing.hourly.filter((r) => isT ? r.hour.startsWith('12-28') : true);
    const totals = rows.reduce((a, r) => { a.ok += r.succeeded; a.bad += r.total - r.succeeded; a.total += r.total; return a; }, { ok: 0, bad: 0, total: 0 });
    $('#hb-chart-title').textContent = isT ? '今天从零点到现在的请求节律' : '过去 7 天的请求节律';
    $('#hb-chart-total').textContent = M.fmtInt(totals.total);
    $('#hb-chart-rate').textContent = totals.total ? (totals.ok / totals.total * 100).toFixed(2) + '%' : M.DASH;
    $('#hb-chart-window').textContent = isT ? '2026-12-28 00:00 — 10:17 · 业务时区' : '2026-12-21 10:17 — 12-28 10:17 · 滚动窗口';
    const W = Math.max(560, box.clientWidth || 720), H = 205, left = 36, right = 8, top = 15, bottom = 25;
    const plotW = W - left - right, plotH = H - top - bottom;
    const maxTotal = Math.max(100, ...rows.map((r) => r.total));
    const step = 50; const yMax = Math.ceil(maxTotal / step) * step;
    const bw = plotW / rows.length;
    const barW = Math.max(2, Math.min(isT ? 26 : 9, bw * (isT ? 0.46 : 0.62)));
    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const val = yMax * i / 4, y = top + plotH - plotH * i / 4;
      grid += '<line x1="' + left + '" y1="' + y + '" x2="' + (W - right) + '" y2="' + y + '" stroke="#e9e2f2" stroke-width="1" ' + (i ? 'stroke-dasharray="3 5"' : '') + '/><text x="' + (left - 7) + '" y="' + (y + 3) + '" text-anchor="end" font-size="8.5" fill="#9a91ab" font-family="var(--sh-num)">' + M.fmtInt(Math.round(val)) + '</text>';
    }
    let bars = '';
    rows.forEach((r, i) => {
      const x = left + i * bw + (bw - barW) / 2;
      const okH = r.succeeded / yMax * plotH, badH = (r.total - r.succeeded) / yMax * plotH;
      const yBase = top + plotH;
      if (r.total > 0) {
        bars += '<rect x="' + x + '" y="' + (yBase - okH) + '" width="' + barW + '" height="' + Math.max(1, okH) + '" rx="' + Math.min(2.4, barW / 3) + '" fill="url(#hbBar)"/>';
        if (badH > 0.3) bars += '<rect x="' + x + '" y="' + (yBase - okH - badH) + '" width="' + barW + '" height="' + Math.max(1.1, badH) + '" rx="1.2" fill="#efa44f"/>';
      }
      bars += '<rect x="' + (left + i * bw) + '" y="' + top + '" width="' + bw + '" height="' + plotH + '" fill="transparent" tabindex="0" role="img" data-tip="' + esc(r.hour + ' · 共 ' + M.fmtInt(r.total) + ' 次\\n成功 ' + M.fmtInt(r.succeeded) + ' · 其余 ' + M.fmtInt(r.total - r.succeeded)) + '" aria-label="' + esc(r.hour + ' 共 ' + r.total + ' 次请求') + '"/>';
    });
    let labels = '';
    if (isT) {
      rows.forEach((r, i) => { if (i % 2 === 0 || i === rows.length - 1) { const h = r.hour.slice(-5, -3); labels += '<text x="' + (left + i * bw + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="8.5" fill="#9a91ab" font-family="var(--sh-num)">' + h + ':00</text>'; } });
    } else {
      const groups = {}; rows.forEach((r, i) => { const d = r.hour.slice(0, 5); if (!groups[d]) groups[d] = [i, i]; groups[d][1] = i; });
      Object.entries(groups).forEach(([d, [a, b]], idx) => { if (idx % 1 === 0) labels += '<text x="' + (left + ((a + b) / 2 + .5) * bw) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="8.5" fill="#9a91ab" font-family="var(--sh-num)">' + d.replace('-', '/') + '</text>'; });
    }
    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="group" aria-label="小时请求趋势"><defs><linearGradient id="hbBar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7465ff"/><stop offset="1" stop-color="#a99dff"/></linearGradient></defs>' + grid + bars + labels + '</svg>';
  }
  function siteState(s) {
    if (!s.accounts) return ['off', '尚未接入账号'];
    if (s.passed > 0) return ['ok', s.passed + ' 条通过证据'];
    return ['warn', '暂无通过证据'];
  }
  function paintSites() {
    const list = D.routing.sites; const maxPassed = Math.max(...list.map((s) => s.passed));
    $('#hb-site-list').innerHTML = list.map((s) => {
      const [tone, label] = siteState(s); const w = s.passed > 0 ? Math.max(7, s.passed / maxPassed * 100) : s.accounts ? 4 : 0;
      const meta = s.accounts ? '<b>' + M.fmtInt(s.attempts) + '</b> 次尝试' : '暂无供给';
      const note = s.accounts ? s.tokensEnabled + '/' + s.tokens + ' Key 启用 · ' + label : label;
      return '<button type="button" class="hb-site-row hb-site-' + tone + '" data-site="' + s.id + '" data-tip="' + esc(s.name + ' · ' + note + '\\n' + (s.accounts ? s.lanes + ' 条航道 · ' + s.probes + ' 条探测记录 · 站点已启用' : '站点已启用，但还没有账号和上游 Key')) + '"><span class="hb-site-name"><i></i>' + esc(s.name) + '</span><span class="hb-site-bar"><span class="hb-site-bar-track"><i style="width:' + w + '%"></i></span><span>' + esc(s.accounts ? s.tokensEnabled + '/' + s.tokens + ' Key 启用' : '暂无账号') + '</span></span><span class="hb-site-meta">' + meta + '</span></button>';
    }).join('');
  }
  function siteDrawer(id) {
    const s = D.routing.sites.find((x) => x.id === id); if (!s) return;
    const routes = D.routing.routes.map((r) => ({ ...r, mine: r.lanes.filter((l) => l.site === s.name) })).filter((r) => r.mine.length);
    const ev = D.routing.recentProbeEvents.filter((e) => e.site === s.name).slice(0, 5);
    const [tone, label] = siteState(s);
    let h = '<div class="hb-drawer-hero"><span class="hb-drawer-orb">' + esc(s.name.slice(0, 1).toUpperCase()) + '</span><div><strong>' + esc(s.name) + '</strong><span>站点 #' + s.id + ' · ' + esc(s.platform) + ' · ' + (s.enabled ? '已启用' : '已停用') + ' · ' + esc(label) + '</span></div></div>';
    h += '<div class="hb-drawer-stats"><div><span>账号 / 上游 Key</span><b>' + s.accounts + ' / ' + s.tokens + '</b><em>' + s.tokensEnabled + ' 个 Key 启用</em></div><div><span>航道 / 承载路由</span><b>' + s.lanes + ' / ' + routes.length + '</b><em>' + (s.attempts ? M.fmtInt(s.attempts) + ' 次上游尝试' : '本期暂无尝试') + '</em></div><div><span>探测记录</span><b>' + M.fmtInt(s.probes) + '</b><em>' + s.passed + ' 条通过记录</em></div></div>';
    h += '<div class="hb-drawer-note"><b>站点水位：</b>' + (s.balance !== null ? '余额 ' + M.fmtUsd(s.balance, 2) + ' · 今日站点消耗 ' + M.fmtUsd(s.todayActualCost, 2) + ' · 并发 ' + s.concurrency : '多账号站点，余额、今日消耗与并发不在站点级汇总；请到账号页查看各账号水位。') + (s.syncedAt ? '<br>最近同步：' + M.fmtTime(s.syncedAt) + '（' + M.ago(s.syncedAt) + '）' : '') + '<br>倍率窗口：' + (s.rates.length ? s.rates.map((r) => '×' + r).join(' / ') : M.DASH) + '</div>';
    h += '<h3 class="hb-drawer-h3">承载路由 · ' + routes.length + ' 条</h3>';
    h += routes.length ? '<table class="hb-drawer-table"><thead><tr><th>路由</th><th class="num">本站航道</th><th class="num">7 日尝试</th><th class="num">成功率</th></tr></thead><tbody>' + routes.sort((a, b) => b.mine.reduce((n, l) => n + l.attempts, 0) - a.mine.reduce((n, l) => n + l.attempts, 0)).map((r) => { const at = r.mine.reduce((n, l) => n + l.attempts, 0), ok = r.mine.reduce((n, l) => n + l.succeeded, 0); return '<tr><td><b>' + esc(r.name) + '</b></td><td class="num">' + r.mine.length + '</td><td class="num">' + M.fmtInt(at) + '</td><td class="num">' + (at ? (ok / at * 100).toFixed(1) + '%' : M.DASH) + '</td></tr>'; }).join('') + '</tbody></table>' : '<div class="hb-drawer-note">该站点当前没有承载任何路由航道，因此不会接收真实流量。</div>';
    h += '<h3 class="hb-drawer-h3">最近探测事件 · 本快照保留的 24 条中匹配 ' + ev.length + ' 条</h3>';
    h += ev.length ? '<table class="hb-drawer-table"><tbody>' + ev.map((e) => '<tr><td>' + M.ago(e.at) + '</td><td>' + esc(e.model) + '</td><td>' + esc(e.protocol) + '</td><td class="num">' + esc(M.stateLabel[e.status] || e.status) + ' · ' + e.httpStatus + '</td></tr>').join('') + '</tbody></table>' : '<div class="hb-drawer-note">最近 24 条探测事件中没有该站点的记录，这不代表该站点没有历史探测。</div>';
    M.openDrawer('站点 · ' + s.name, h);
  }
  function paintProbe() {
    const p = D.routing.overview; const items = [['通过', p.probesPassed, '#6e60ef'], ['待验证', p.probesPending, '#d6cde9'], ['重试', p.probesRetry, '#e5c16d'], ['失败', p.probesFailed, '#eea952']];
    $('#hb-probe-list').innerHTML = items.map(([l, v, c]) => '<div class="hb-probe-item"><i style="background:' + c + '"></i><span>' + l + '</span><b>' + M.fmtInt(v) + '</b><em>占 ' + M.fmtInt(p.probes) + ' 条的 ' + (v / p.probes * 100).toFixed(1) + '%</em></div>').join('');
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.hb-seg-btn'); if (b) { S.range = b.dataset.range; paintKpis(); return; }
    const s = e.target.closest('[data-site]'); if (s) siteDrawer(Number(s.dataset.site));
  });
  let resizeTimer; window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawChart, 120); });
  paintKpis(); paintSites(); paintProbe();
})();

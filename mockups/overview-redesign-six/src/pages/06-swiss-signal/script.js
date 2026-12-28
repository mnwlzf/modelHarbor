(function () {
  const M = window.MH, D = M.data, $ = M.$, $$ = M.$$, esc = M.esc, O = D.routing.overview;
  const S = { range: 'today', tab: 'routes' };
  const ctx = () => S.range === 'today' ? D.today : D.week;
  function paintNumbers() {
    const c = ctx(), t = c.summary, b = t.byStatus, s = c.consumption.totals, p = c.profit.totals, v = c.derived, isT = S.range === 'today';
    $('#sw-requests').textContent = M.fmtInt(t.total);
    $('#sw-requests-note').textContent = '成功 ' + M.fmtInt(b.succeeded) + ' · 失败 ' + (b.failed || 0) + ' · 未知 ' + (b.outcome_unknown || 0) + ' · 取消 ' + (b.cancelled || 0) + ' · 运行 ' + (b.running || 0);
    $('#sw-rate').innerHTML = v.successPct + '<small>%</small>';
    $('#sw-rate-note').textContent = isT ? '按请求日志最终状态计数 · 截至 10:17' : '按请求日志最终状态计数 · 12-22 至 12-28';
    $('#sw-spend').textContent = M.fmtUsd(s.combinedActualUsd, 4);
    $('#sw-spend-note').textContent = '请求 ' + M.fmtUsd(s.actualUsd, 4) + ' + 探测 ' + M.fmtUsd(s.probe.actualUsd, 4);
    $('#sw-margin').textContent = M.fmtUsd(p.confirmedMarginUsd, 4);
    $('#sw-margin-note').textContent = '毛利率 ' + v.marginPct + '% · 不是最终利润';
    $('#sw-asof').textContent = isT ? '业务日进行中 · 截至 10:17' : '近 7 天 · 含今日';
    $$('.sw-seg-btn').forEach((el) => el.classList.toggle('is-active', el.dataset.range === S.range));
    if (S.tab === 'models') paintTable();
  }
  function paintTable() {
    const table = $('#sw-table');
    if (S.tab === 'routes') {
      $('#sw-table-title').textContent = '谁在承载真实流量？';
      const rows = D.routing.routes.filter((r) => r.demand.total > 0).sort((a, b) => b.demand.total - a.demand.total);
      const max = rows[0].demand.total;
      table.innerHTML = '<thead><tr><th># / 路由</th><th class="num">请求量</th><th>承载强度</th><th class="num">成功</th><th class="num">完成率</th><th class="num">P50 耗时</th></tr></thead><tbody>' + rows.map((r, i) => '<tr data-route="' + r.id + '" tabindex="0"><td class="name"><span class="sw-idx">' + String(i + 1).padStart(2, '0') + '</span>' + esc(r.name) + '</td><td class="num">' + M.fmtInt(r.demand.total) + '</td><td><div class="sw-mini"><i style="width:' + Math.max(2, r.demand.total / max * 104) + 'px"></i><b>' + (r.demand.total / O.requests * 100).toFixed(1) + '%</b></div></td><td class="num">' + M.fmtInt(r.demand.succeeded) + '</td><td class="num"><span class="sw-badge' + (r.demand.completionPct !== null && r.demand.completionPct < 90 ? ' is-warn' : '') + '">' + (r.demand.completionPct === null ? M.DASH : r.demand.completionPct.toFixed(1) + '%') + '</span></td><td class="num">' + (r.demand.p50DurationMs === null ? M.DASH : M.fmtMs(r.demand.p50DurationMs)) + '</td></tr>').join('') + '</tbody>';
      $('#sw-table-foot').textContent = '来源 · 路由快照滚动 7 日 · 点击路由行查看上游航道明细';
      $('#sw-table-meta').textContent = M.fmtInt(O.requests) + ' 次请求 · ' + O.routes + ' 条路由 · Top 3 占 ' + O.top3SharePct + '%';
    } else {
      const c = ctx(), isT = S.range === 'today';
      $('#sw-table-title').textContent = isT ? '今天的钱，花在哪些模型？' : '近 7 天，钱花在哪些模型？';
      const rows = c.consumption.models.filter((m) => m.requests > 0 && m.actualUsd !== null).sort((a, b) => Number(b.actualUsd) - Number(a.actualUsd));
      const max = Number(rows[0].actualUsd), total = rows.reduce((n, m) => n + Number(m.actualUsd), 0);
      table.innerHTML = '<thead><tr><th># / 模型</th><th class="num">请求实付</th><th>贡献占比</th><th class="num">计费请求</th><th class="num">待补账</th><th class="num">未知</th></tr></thead><tbody>' + rows.slice(0, 8).map((m, i) => '<tr><td class="name"><span class="sw-idx">' + String(i + 1).padStart(2, '0') + '</span>' + esc(m.name) + '</td><td class="num">' + M.fmtUsd(m.actualUsd, 4) + '</td><td><div class="sw-mini"><i style="width:' + Math.max(2, Number(m.actualUsd) / max * 104) + 'px"></i><b>' + (Number(m.actualUsd) / total * 100).toFixed(1) + '%</b></div></td><td class="num">' + M.fmtInt(m.requests) + '</td><td class="num">' + m.pending + '</td><td class="num">' + m.unknown + '</td></tr>').join('') + '</tbody>';
      $('#sw-table-foot').textContent = '来源 · 消费报表 · 请求实付不含探测成本 · 未知与待补账不估算';
      $('#sw-table-meta').textContent = rows.length + ' 个模型有请求实付 · 合计 ' + M.fmtUsd(total, 4);
    }
  }
  function paintProbes() {
    const pc = [['通过', O.probesPassed, 'is-pass'], ['重试', O.probesRetry, ''], ['待验证', O.probesPending, ''], ['失败', O.probesFailed, '']];
    $('#sw-probes').innerHTML = pc.map(([l, n, cls]) => '<div class="sw-probe-row ' + cls + '"><span>' + l + '</span><i><b style="width:' + (n / O.probes * 100) + '%"></b></i><strong>' + M.fmtInt(n) + '</strong><em>' + (n / O.probes * 100).toFixed(1) + '%</em></div>').join('');
  }
  function routeDrawer(id) {
    const r = D.routing.routes.find((x) => x.id === id);
    if (!r) return;
    const active = r.lanes.filter((l) => l.attempts > 0).sort((a, b) => b.attempts - a.attempts);
    let h = '<div class="sw-drawer-head"><h3>' + esc(r.name) + '</h3><span>路由 #' + r.id + ' · ' + esc(r.strategy) + ' · ' + (r.enabled ? '已启用' : '已停用') + '</span></div>';
    h += '<div class="sw-dstats"><div><span>7 日请求</span><b>' + M.fmtInt(r.demand.total) + '</b></div><div><span>成功</span><b>' + M.fmtInt(r.demand.succeeded) + '</b></div><div><span>完成率</span><b>' + (r.demand.completionPct === null ? M.DASH : r.demand.completionPct + '%') + '</b></div><div><span>P50 / P95</span><b>' + M.fmtMs(r.demand.p50DurationMs) + ' / ' + M.fmtMs(r.demand.p95DurationMs) + '</b></div></div>';
    h += '<div class="sw-dnote"><b>异常构成：</b>失败 ' + r.demand.failed + ' · 结果未知 ' + r.demand.outcomeUnknown + ' · 取消 ' + r.demand.cancelled + ' · 运行中 ' + r.demand.running + '。共 ' + r.lanes.length + ' 条航道，' + r.demand.eligibleLanes + ' 条可用候选，' + r.demand.chosenLanes + ' 条被实际选中。<br><b>协议：</b>' + (r.demand.protocols.length ? r.demand.protocols.join(' / ') : M.DASH) + ' · <b>Token：</b>首 token P50 ' + M.fmtMs(r.demand.p50TtftMs) + '，合计输入 ' + M.fmtCompact(r.demand.promptTokens) + '、输出 ' + M.fmtCompact(r.demand.completionTokens) + '。</div>';
    if (active.length) h += '<table class="sw-dtable"><thead><tr><th>实际承载的上游航道</th><th>站点</th><th>尝试</th><th>成功</th><th>完成率</th></tr></thead><tbody>' + active.slice(0, 12).map((l) => '<tr><td>' + esc(l.account) + '</td><td>' + esc(l.site) + '</td><td>' + M.fmtInt(l.attempts) + '</td><td>' + M.fmtInt(l.succeeded) + '</td><td>' + (l.completionPct === null ? M.DASH : l.completionPct + '%') + '</td></tr>').join('') + '</tbody></table>';
    h += '<div class="sw-dnote">仅列出滚动 7 日实际有尝试的航道（按尝试数降序）。' + (active.length > 12 ? '共 ' + active.length + ' 条，这里显示前 12 条。' : '') + '上游尝试与请求数量口径不同，可能因请求失败或未发出而不相等。</div>';
    M.openDrawer('路由档案 · ' + r.name, h);
  }
  document.addEventListener('click', (e) => {
    const r = e.target.closest('.sw-seg-btn');
    if (r) { S.range = r.dataset.range; paintNumbers(); return; }
    const t = e.target.closest('.sw-tab');
    if (t) { S.tab = t.dataset.tab; $$('.sw-tab').forEach((x) => x.classList.toggle('is-active', x === t)); paintTable(); return; }
    const row = e.target.closest('[data-route]');
    if (row) routeDrawer(Number(row.dataset.route));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const row = e.target.closest && e.target.closest('[data-route]'); if (row) routeDrawer(Number(row.dataset.route)); }
  });
  paintNumbers(); paintTable(); paintProbes();
})();

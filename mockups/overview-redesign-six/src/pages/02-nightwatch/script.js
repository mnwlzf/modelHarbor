(function () {
  const M = window.MH, D = M.data, $ = M.$, esc = M.esc, O = D.routing.overview, S = D.routing.sites;
  const maxPassed = Math.max(...S.map((s) => s.passed));
  $('#nw-sites').innerHTML = S.map((s) => {
    const tone = !s.accounts ? 'is-off' : s.passed > 0 ? '' : 'is-warn';
    const w = s.passed > 0 ? Math.max(8, s.passed / maxPassed * 100) : s.accounts ? 4 : 0;
    return '<button type="button" class="nw-site ' + tone + '" data-site="' + s.id + '" data-tip="' + esc(s.name + '\\n' + (s.accounts ? s.tokensEnabled + '/' + s.tokens + ' 个 Key 启用 · ' + s.lanes + ' 条航道 · ' + s.passed + ' 条通过证据 · ' + M.fmtInt(s.attempts) + ' 次上游尝试' : '站点已启用，但尚未接入账号与上游 Key')) + '"><i class="nw-site-dot"></i><span class="nw-site-name">' + esc(s.name) + '</span><span class="nw-site-mini"><i style="width:' + w + '%"></i></span><em>' + (s.accounts ? s.tokensEnabled + '/' + s.tokens + ' KEY' : 'NO SUPPLY') + '</em></button>';
  }).join('');
  const pc = [['passed', O.probesPassed, '#5cf2b5', '通过'], ['retry', O.probesRetry, '#ffbd66', '重试'], ['pending', O.probesPending, '#547b9b', '待验证'], ['failed', O.probesFailed, '#ff7a85', '失败']];
  $('#nw-probe-stack').innerHTML = pc.map(([, v, c]) => '<i style="width:' + (v / O.probes * 100) + '%;background:' + c + '"></i>').join('');
  $('#nw-probe-grid').innerHTML = pc.map(([, v, c, l]) => '<div><span><i style="display:inline-block;width:5px;height:5px;border-radius:1px;background:' + c + ';margin-right:4px"></i>' + l + '</span><b>' + M.fmtInt(v) + '</b><em>' + (v / O.probes * 100).toFixed(1) + '%</em></div>').join('');
  $('#nw-events').innerHTML = D.routing.recentProbeEvents.slice(0, 5).map((e) => '<div class="nw-event" data-tip="' + esc(e.site + ' · ' + e.tokenName + '\\n' + e.model + ' · ' + e.protocol + ' · ' + e.tier + '\\nHTTP ' + e.httpStatus + (e.errorCode ? ' · ' + e.errorCode : '') + ' · ' + M.fmtMs(e.durationMs) + ' · ' + e.failureClass) + '"><time>' + M.fmtTime(e.at).slice(0, 5) + '</time><span class="nw-event-site">' + esc(e.site) + '</span><span class="nw-event-model">' + esc(e.model) + '</span><span class="nw-event-state ' + M.stateClass(e.status) + '">' + esc(M.stateLabel[e.status] || e.status) + '</span></div>').join('');
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-site]'); if (!b) return;
    const s = S.find((x) => x.id === Number(b.dataset.site)); if (!s) return;
    const routes = D.routing.routes.map((r) => ({ name: r.name, lanes: r.lanes.filter((l) => l.site === s.name) })).filter((r) => r.lanes.length);
    let h = '<h3 class="nw-drawer-title">' + esc(s.name) + '</h3><p class="nw-drawer-sub">站点 #' + s.id + ' · ' + esc(s.platform) + ' · ' + (s.enabled ? '已启用' : '已停用') + (s.accounts ? '' : ' · 尚未接入账号') + '</p>';
    h += '<div class="nw-drawer-grid"><div><span>账号 / 上游 Key</span><b>' + s.accounts + ' / ' + s.tokens + '</b><em>' + s.tokensEnabled + ' 个 Key 启用</em></div><div><span>航道 / 承载路由</span><b>' + s.lanes + ' / ' + routes.length + '</b><em>' + M.fmtInt(s.attempts) + ' 次尝试</em></div><div><span>探测记录</span><b>' + M.fmtInt(s.probes) + '</b><em>' + s.passed + ' 条通过证据</em></div></div>';
    h += '<div class="nw-dnote"><b>水位口径：</b>' + (s.balance !== null ? '单账号站点，余额 ' + M.fmtUsd(s.balance, 2) + '，今日站点消耗 ' + M.fmtUsd(s.todayActualCost, 2) + '，并发 ' + s.concurrency + '。' : '多账号或未接入站点，站点级余额、今日消耗、并发与同步时间均为未知，不补 0；请到账号页查看各账号水位。') + '<br><b>倍率窗口：</b>' + (s.rates.length ? s.rates.map((r) => '×' + r).join(' / ') : M.DASH) + (s.syncedAt ? '　<b>最近同步：</b>' + M.fmtTime(s.syncedAt) : '') + '</div>';
    if (routes.length) h += '<table class="nw-dtable"><thead><tr><th>承载路由</th><th>本站航道</th><th>7 日尝试</th><th>成功率</th></tr></thead><tbody>' + routes.sort((a, b) => b.lanes.reduce((n, l) => n + l.attempts, 0) - a.lanes.reduce((n, l) => n + l.attempts, 0)).map((r) => { const at = r.lanes.reduce((n, l) => n + l.attempts, 0), ok = r.lanes.reduce((n, l) => n + l.succeeded, 0); return '<tr><td>' + esc(r.name) + '</td><td>' + r.lanes.length + '</td><td>' + M.fmtInt(at) + '</td><td>' + (at ? (ok / at * 100).toFixed(1) + '%' : M.DASH) + '</td></tr>'; }).join('') + '</tbody></table>';
    else h += '<div class="nw-dnote">当前没有路由使用该站点的航道，因此不会接收真实流量。</div>';
    M.openDrawer('供给节点 · ' + s.name, h);
  });
})();

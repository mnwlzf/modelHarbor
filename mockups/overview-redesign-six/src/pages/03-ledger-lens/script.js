(function () {
  const M = window.MH, D = M.data, $ = M.$, $$ = M.$$, esc = M.esc;
  const S = { range: 'today' };
  const ctx = () => S.range === 'today' ? D.today : D.week;
  const usd4 = (v) => M.fmtUsd(v, 4);
  function paint() {
    const c = ctx(), p = c.profit, t = p.totals, ev = p.evidence, s = c.consumption, v = c.derived, isT = S.range === 'today';
    $('#ld-title').innerHTML = (isT ? '今天' : '近 7 天') + '，已确认留下 <em>' + usd4(t.confirmedMarginUsd) + '</em>。';
    $('#ld-sub').textContent = '每 100 美元归因收入，' + (isT ? '今天' : '近 7 天') + '扣除已确认成本后暂时留下 ' + (isT ? '88.21' : '65.91') + ' 美元。这里只报已确认的毛利，不是最终利润。';
    $('#ld-asof').textContent = isT ? '2026-12-28 · 业务日进行中 · 截至 10:17' : '2026-12-22 至 12-28 · 含今日 · 近 7 天';
    $('#ld-margin-kicker').textContent = isT ? '今天已确认的毛利' : '近 7 天已确认的毛利';
    $('#ld-margin').textContent = usd4(t.confirmedMarginUsd).replace('$', '');
    $('#ld-rate').textContent = v.marginPct + '%';
    document.querySelector('.ld-margin-rate em').textContent = '每 $100 收入留下 $' + v.marginPct;
    $('#ld-revenue').textContent = usd4(t.attributedRevenueUsd);
    $('#ld-cost').textContent = usd4(t.confirmedCostUsd);
    $('#ld-eq-margin').textContent = usd4(t.confirmedMarginUsd);
    document.querySelector('#ld-cost').nextElementSibling.textContent = '请求 ' + usd4(t.requestConfirmedCostUsd) + ' + 探测 ' + usd4(t.probeConfirmedCostUsd);
    $('#ld-split-cost').style.width = v.costRatePct + '%'; $('#ld-split-margin').style.width = v.marginPct + '%';
    $('#ld-cost-pct').textContent = v.costRatePct + '%'; $('#ld-margin-pct').textContent = v.marginPct + '%';
    $('#ld-excluded').textContent = '另有已排除收入 ' + usd4(t.excludedUsd) + '，不计入本站归因实收。';
    const confPct = (ev.confirmedRows / ev.requestRows * 100).toFixed(2);
    $('#ld-ring').style.background = 'conic-gradient(#e9c476 0 ' + confPct + '%,#315649 ' + confPct + '% 100%)';
    $('#ld-ring-pct').textContent = confPct + '%';
    $('#ld-ev-lead').innerHTML = M.fmtInt(ev.requestRows) + ' 条请求证据行，<br>' + M.fmtInt(ev.confirmedRows) + ' 条已核到成本。';
    $('#ld-ev-note').textContent = '其余 ' + ev.pendingRows + ' 条待补账、' + ev.unmatchableRows + ' 条无法匹配、' + ev.unseededRows + ' 条未播种。它们仍可能改变最终利润。';
    $('#ld-ev-confirmed').textContent = M.fmtInt(ev.confirmedRows); $('#ld-ev-pending').textContent = ev.pendingRows; $('#ld-ev-unmatch').textContent = ev.unmatchableRows; $('#ld-ev-unseeded').textContent = ev.unseededRows;
    $('#ld-probe-cost').textContent = usd4(p.probes.confirmedUsd); $('#ld-probe-confirmed').textContent = M.fmtInt(p.probes.confirmedCount); $('#ld-probe-unpriced').textContent = M.fmtInt(p.probes.unpricedCount);
    $('#ld-archive').textContent = isT ? '实时 · 未封存业务日' : '混合口径 · 6 天已封存 + 今日实时';
    $('#ld-models-title').textContent = isT ? '今天的钱，主要花在哪个模型上？' : '近 7 天，钱主要花在哪些模型上？';
    const rows = s.models.filter((m) => m.requests > 0 && m.actualUsd !== null).sort((a, b) => Number(b.actualUsd) - Number(a.actualUsd));
    const shown = rows.slice(0, isT ? 4 : 5), totalReq = rows.reduce((n, m) => n + Number(m.actualUsd), 0), max = Math.max(...shown.map((m) => Number(m.actualUsd)));
    $('#ld-models').innerHTML = shown.map((m) => '<button type="button" class="ld-model-row" data-model="' + esc(m.name) + '" data-tip="' + esc(m.name + '\\n请求实付 ' + usd4(m.actualUsd) + ' · ' + M.fmtInt(m.requests) + ' 次请求\\n含探测合计 ' + usd4(m.combinedActualUsd) + ' · 探测 ' + usd4(m.probeUsd) + '\\n点击查看口径') + '"><span class="ld-model-name"><strong>' + esc(m.name) + '</strong><span>' + M.fmtInt(m.requests) + ' 次请求 · ' + (m.pending || 0) + ' 待补账</span></span><span class="ld-model-bar"><i style="width:' + Math.max(3, Number(m.actualUsd) / max * 100) + '%"></i></span><span class="ld-model-amt">' + usd4(m.actualUsd) + '</span><span class="ld-model-share">' + (Number(m.actualUsd) / totalReq * 100).toFixed(1) + '%</span></button>').join('');
    const days = D.week.consumption.days, maxDay = Math.max(...days.map((d) => Number(d.combinedActualUsd)));
    $('#ld-daily').innerHTML = days.map((d) => '<div class="ld-day' + (d.day === '2026-12-28' ? ' is-today' : '') + '" data-tip="' + esc(d.day + ' · ' + d.state + '\\n实付合计 ' + usd4(d.combinedActualUsd) + '\\n请求 ' + M.fmtInt(d.requests) + ' 笔已匹配 · ' + d.pending + ' 待补账 · ' + d.unknown + ' 未知') + '"><span class="ld-day-val">$' + Number(d.combinedActualUsd).toFixed(1) + '</span><span class="ld-day-bar" style="height:' + Math.max(3, Number(d.combinedActualUsd) / maxDay * 112) + 'px"></span></div>').join('');
    const labels = document.createElement('div'); labels.className = 'ld-daily-labels'; labels.innerHTML = days.map((d) => '<span class="' + (d.day === '2026-12-28' ? 'is-today' : '') + '">' + d.day.slice(5).replace('-', '/') + '</span>').join(''); const old = $('.ld-daily-labels'); if (old) old.remove(); $('#ld-daily').after(labels);
    const ct = s.totals;
    $('#ld-cache-ring').style.setProperty('--cache-p', v.cacheSharePct + '%'); $('#ld-cache-pct').textContent = v.cacheSharePct + '%';
    $('#ld-cache-read').textContent = M.fmtCompact(ct.cacheRead); $('#ld-input').textContent = M.fmtCompact(ct.input) + ' tokens';
    $('#ld-list-ratio').textContent = v.actualToListedPct + '%'; $('#ld-listed').textContent = usd4(ct.combinedListedUsd);
    $$('.ld-seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.range === S.range));
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.ld-seg-btn'); if (b) { S.range = b.dataset.range; paint(); return; }
    const row = e.target.closest('[data-model]'); if (!row) return;
    const c = ctx(), m = c.consumption.models.find((x) => x.name === row.dataset.model); if (!m) return;
    const total = c.consumption.models.filter((x) => x.requests > 0 && x.actualUsd !== null).reduce((n, x) => n + Number(x.actualUsd), 0);
    const h = '<div class="ld-drawer-head"><h3>' + esc(m.name) + '</h3><span>' + (S.range === 'today' ? '今日' : '近 7 天') + ' · 模型贡献</span></div><div class="ld-dstats"><div><span>请求实付</span><b>' + usd4(m.actualUsd) + '</b><em>占请求实付 ' + (Number(m.actualUsd) / total * 100).toFixed(1) + '%</em></div><div><span>请求次数</span><b>' + M.fmtInt(m.requests) + '</b><em>' + m.pending + ' 笔待补账 · ' + m.unknown + ' 笔未知</em></div><div><span>含探测合计</span><b>' + usd4(m.combinedActualUsd) + '</b><em>其中探测 ' + usd4(m.probeUsd) + '</em></div></div><div class="ld-dnote"><b>怎么读：</b>请求实付是上游账单已确认的实际消耗，不含探测；含探测合计还包含该模型的探测实际费用。待补账与未知部分没有估算、没有补 0，因此它们可能让最终成本继续上升。<br><b>模型用量：</b>输入 ' + M.fmtInt(m.input) + ' tokens，输出 ' + M.fmtInt(m.output) + ' tokens，缓存读取 ' + M.fmtInt(m.cacheRead) + ' tokens。<br><b>数据时点：</b>' + c.consumption.generatedAt + '。</div>';
    M.openDrawer('模型口径 · ' + m.name, h);
  });
  paint();
})();

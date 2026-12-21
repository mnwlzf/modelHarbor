/* B · 上游报价台账 */
const bState = { win: 'd7', site: 'all', account: 'all', model: 'all', search: '', onlySignal: false, expanded: null };
const bReport = () => SNAP.windows[bState.win];
const bDerived = () => SNAP.derived.windows[bState.win];

function bSetStatus() {
  const t = bReport().totals; const el = $('#topStatus');
  if (!t.rows) { el.className = 'top-status'; el.textContent = '窗口内暂无账单'; }
  else if (t.pending > 0) { el.className = 'top-status warn'; el.textContent = `覆盖 ${pct(t.matched, t.rows)}% · 待补账`; }
  else { el.className = 'top-status ok'; el.textContent = `已对账 ${pct(t.matched, t.rows)}%`; }
  $$('#bPeriod button').forEach((b) => { const on = b.dataset.win === bState.win; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
}
function bFillSelect(el, allLabel, values, selected) {
  el.innerHTML = `<option value="all">${allLabel}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  el.value = values.includes(selected) ? selected : 'all';
}
function bPopulateFilters() {
  const w = bReport();
  const sites = [...new Set(w.upstreams.map((u) => u.siteName))];
  const siteRows = bState.site === 'all' ? w.upstreams : w.upstreams.filter((u) => u.siteName === bState.site);
  const accounts = [...new Set(siteRows.map((u) => u.accountName))];
  const models = [...new Set(w.upstreams.map((u) => u.model))];
  bFillSelect($('#bSite'), '全部站点', sites, bState.site); bState.site = $('#bSite').value;
  bFillSelect($('#bAccount'), '全部账号', accounts, bState.account); bState.account = $('#bAccount').value;
  bFillSelect($('#bModel'), '全部模型', models, bState.model); bState.model = $('#bModel').value;
  $('#bOnlySignal').checked = bState.onlySignal;
}
function bFiltered() {
  const w = bReport(); const q = bState.search.toLowerCase();
  return w.upstreams.filter((u) => {
    if (bState.site !== 'all' && u.siteName !== bState.site) return false;
    if (bState.account !== 'all' && u.accountName !== bState.account) return false;
    if (bState.model !== 'all' && u.model !== bState.model) return false;
    if (bState.onlySignal && !flaggedClasses(u).length) return false;
    const pair = dPairForLane(bState.win, u);
    if (q && !`${u.model} ${u.siteName} ${u.accountName} ${u.tokenName} ${u.tokenId} ${pair ? pair.downstream.name : ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
}
function bRenderSummary() {
  const t = bReport().totals;
  const audit = auditFor(bState.win), stamp = auditStamp();
  const ds = dWin(bState.win).summary;
  $('#bSummary').innerHTML = `<span class="sum-item">已对账 <b>${int(t.matched)}</b></span><span class="sum-item">待补账 <b class="warn">${int(t.pending)}</b></span><span class="sum-item">无法对账 <b>${int(t.unknown)}</b></span><span class="sum-item sum-cov">覆盖率 <b>${pct(t.matched, t.rows)}%</b><span class="progress warn"><i style="width:${t.rows ? (t.matched / t.rows * 100).toFixed(1) : 0}%"></i></span></span><span class="sum-item">确认调价 <b class="${t.raises + t.lowers ? 'warn' : 'ok'}">${int(t.raises + t.lowers)}</b></span><span class="sum-item">多档价类 <b class="${t.multiLevel ? 'warn' : ''}">${int(t.multiLevel)}</b></span><span class="sum-item">高于同侪 <b class="${t.abovePeers ? 'warn' : ''}">${int(t.abovePeers)}</b></span><span class="sum-item">标准价倒挂 <b class="${audit.summary.invertedRows ? 'warn' : 'ok'}">${int(audit.summary.invertedRows)}</b></span><button class="sum-item sum-link" type="button" data-goto-tab="downstream" title="查看上游 Key → 下游 Key 的倒挂核对">下游倒挂 <b class="${ds.invertedPairs ? 'danger' : ds.verifiedPairs ? 'ok' : ''}">${int(ds.invertedPairs)} 对</b></button><span class="sum-item">下游未核验 <b class="${ds.unverifiedPairs ? 'warn' : 'ok'}">${int(ds.unverifiedPairs)} 组</b></span><span class="sum-tail">窗口合计 · 不随筛选变化</span>`;
  $('#bAuditStamp').textContent = `点击任意行展开口径 / 档位 / 标准价 / 下游 Key · ${stamp.count} · ${stamp.label}`;
}
/* 本行链路（模型 × 上游 Key）相对可用下游 Key 的倒挂摘要。 */
function bDownLane(u) {
  const pair = dPairForLane(bState.win, u);
  if (!pair) return null;
  const cs = pair.classes.filter((c) => c.model === u.model);
  const comp = cs.filter((c) => c.equivalentMultiplier !== null && c.equivalentMultiplier !== undefined);
  const wcomp = cs.filter((c) => c.weightedEquivalentMultiplier !== null && c.weightedEquivalentMultiplier !== undefined);
  const curMax = comp.length ? comp.reduce((a, b) => Decimalish(b.equivalentMultiplier) > Decimalish(a.equivalentMultiplier) ? b : a) : null;
  const wMax = wcomp.length ? wcomp.reduce((a, b) => Decimalish(b.weightedEquivalentMultiplier) > Decimalish(a.weightedEquivalentMultiplier) ? b : a) : null;
  const worst = Math.max(curMax ? Number(curMax.equivalentMultiplier) : -Infinity, wMax ? Number(wMax.weightedEquivalentMultiplier) : -Infinity);
  const inverted = cs.some((c) => c.status === 'inverted' || c.weightedStatus === 'inverted');
  const weightedInverted = cs.some((c) => c.weightedStatus === 'inverted');
  return { pair, cs, comp, curMax, wMax, worst: Number.isFinite(worst) ? worst : null, inverted, weightedInverted, verified: comp.length > 0 };
}
function Decimalish(v) { return Number(v); }
function bPriceHtml(u, cls) {
  const c = u[cls];
  if (c.current === null || c.current === undefined) return `<div class="b-price missing"><span class="now">—</span><span class="base">本窗口无用量</span></div>`;
  const extra = c.levels > 1 ? ` · ${c.levels} 档` : '';
  return `<div class="b-price"><span class="now">${money(c.current)}</span><span class="base">基线 ${money(c.baseline)}${extra}</span><span class="eff">实付 <b>${money(currentEff(u, cls))}</b></span></div>`;
}
function bExpandHtml(u) {
  const dd = bDerived(), key = laneKeyOf(u), cost = dd.keys[key] || { actualUsd: '0', listedUsd: '0', rows: u.rows };
  const flagged = flaggedClasses(u).length > 0;
  const audit = auditOf(bState.win, u);
  const dl = bDownLane(u);
  let downStrip = '';
  if (dl) {
    const q = dl.pair.downstream;
    let statusTag = '<span class="tag">本链路不可比</span>';
    let eqText = '';
    if (dl.verified) {
      const headroom = q.maxRate !== null ? Number(q.billingRate) - dl.worst : null;
      eqText = `<span>本链路最高等效 <b>${mult(dl.worst)}×</b>${dl.curMax ? `（${CLASS_LABEL[dl.curMax.class] || esc(dl.curMax.class)}）` : ''}</span><span>安全垫 <b class="${headroom <= 0 ? 'warn' : ''}">${headroom === null ? '—' : dSigned(headroom)}</b></span>`;
      statusTag = dl.inverted ? `<span class="tag danger"><i></i>倒挂${dl.weightedInverted && !dl.cs.some((c) => c.status === 'inverted') ? ' · 加权口径' : ''}</span>` : `<span class="tag ok"><i></i>未倒挂</span>`;
    } else {
      eqText = `<span>本链路无已对账报价，不能判定</span>`;
    }
    downStrip = `<div class="b-down-strip ${dl.inverted ? 'is-danger' : ''}"><div class="bds-left"><span class="bds-label">可用下游 Key</span><span class="bds-key">→ ${esc(q.name)}</span><span class="bds-billing">倍率上限 ×${esc(q.maxRate)} · 默认按标准价 × ${esc(q.billingRate)} 计费</span></div><div class="bds-right">${eqText}${statusTag}</div></div>`;
  } else {
    downStrip = `<div class="b-down-strip is-muted"><div class="bds-left"><span class="bds-label">可用下游 Key</span><span class="bds-billing">当前没有下游 Key 能同时满足来源、模型范围与倍率上限，本链路不进入下游倒挂比较。</span></div></div>`;
  }
  const cards = CLASSES.map((cls) => {
    const c = u[cls];
    const ac = auditClass(audit, cls);
    let anchor = '';
    if (ac && ac.equivalentMultiplier !== null && ac.equivalentMultiplier !== undefined) {
      const inverted = ac.status === 'inverted';
      const weighted = ac.weightedEquivalentMultiplier !== null && ac.weightedEquivalentMultiplier !== undefined
        ? `<div class="weighted ${ac.weightedStatus === 'inverted' ? 'danger' : ''}">加权等效 <b>${mult(ac.weightedEquivalentMultiplier)}×</b>${ac.weightedStatus === 'inverted' ? ' · 倒挂' : ' · ' + auditStatusLabel(ac.weightedStatus)}</div>` : '';
      anchor = `<div class="xf-standard ${inverted ? 'inverted' : ''}"><div class="top"><span class="std">models.dev 标准价 <b>${money(ac.standardPrice)}</b></span><span class="tag ${auditStatusClass(ac.status)}">${auditStatusLabel(ac.status)}</span></div><div class="eq"><b>${mult(ac.equivalentMultiplier)}×</b><span>等效倍率 = 折后 ${money(ac.discountedCurrent)} ÷ 标准 ${money(ac.standardPrice)}</span></div>${weighted}</div>`;
    } else {
      const knownStandard = ac && ac.standardPrice !== null && ac.standardPrice !== undefined ? ` · models.dev 标准价 ${money(ac.standardPrice)}` : '';
      anchor = `<div class="xf-standard missing"><b>—</b>标准价锚点不可比：${esc(auditReason(ac?.reason || 'standard_not_found'))}${knownStandard}</div>`;
    }
    const dir = c.direction || 'flat';
    const isFlag = ALERT_DIRS.has(dir);
    const tagCls = dir === 'mixed' || dir === 'up' ? 'warn' : dir === 'tiered' || dir === 'down' ? 'info' : '';
    if (c.current === null || c.current === undefined) {
      return `<div class="xf-card" data-class="${cls}"><div class="xf-head"><strong>${CLASS_LABEL[cls]}</strong><span class="tag">无用量</span></div><div class="xf-empty"><b>—</b>本窗口没有该类计费用量，不补 0。</div>${anchor}</div>`;
    }
    const tiers = tiersOf(bState.win, u, cls);
    const bar = tiers.map((t, i) => `<i class="t${isFlag ? i : 0}" style="width:${t.tokenShare.toFixed(2)}%"></i>`).join('');
    const legend = tiers.map((t) => `<span><b>${money(t.price)}</b> ${shareText(t.tokenShare)}% · ${int(t.rows)}行</span>`).join('');
    return `<div class="xf-card ${isFlag ? 'flagged' : ''}" data-class="${cls}"><div class="xf-head"><strong>${CLASS_LABEL[cls]}</strong><span class="tag ${tagCls}">${DIR_LABEL[dir] ?? esc(dir)}</span></div><div class="xf-main"><b>${money(c.current)}</b><span>末档牌价 · 实付 <b>${money(currentEff(u, cls))}</b></span></div><div class="xf-values"><span>基线 <b>${money(c.baseline)}</b></span><span>加权标牌 <b>${money(weightedRaw(u, cls))}</b></span><span style="grid-column:1/-1">加权实付（派生）<b class="primary">${money(weightedEff(u, cls))}</b></span></div>${tiers.length ? `<div class="xf-tier"><div class="bar-stack ${isFlag ? '' : 'cool'}">${bar}</div><div class="tier-legend">${legend}</div></div>` : ''}${anchor}</div>`;
  }).join('');
  const peer = u.flags.includes('above_peers') ? ` 同模型最低现价（倍率前）：输入 ${money(u.peerInput)} / 输出 ${money(u.peerOutput)}。` : '';
  return `<div class="expand-panel ${flagged ? '' : 'neutral'}"><div class="expand-top"><strong>${esc(u.model)} / ${esc(u.siteName)} · ${esc(u.tokenName)} · 口径与档位明细</strong><span class="meta">倍率 <b>× ${esc(rateOf(u))}</b> · 已对账 <b>${int(u.rows)}</b> 行 · 上游实报 <b>${costMoney(cost.actualUsd)}</b> · 倍率前标牌 <b>${costMoney(cost.listedUsd)}</b></span></div>${downStrip}<div class="xf-grid">${cards}</div><p class="expand-note"><b>读法：</b>末档实付 = 末档牌价 × 倍率；加权标牌是按窗口实际 Token 结构加权的倍率前价格；加权实付 = 加权标牌 × 倍率（派生指标，不替代逐行实报）。${peer}</p></div>`;
}
function bRenderRows() {
  const w = bReport(), rows = bFiltered();
  $('#bRows').innerHTML = rows.length ? rows.map((u) => {
    const key = laneKeyOf(u), flagged = flaggedClasses(u).length > 0, open = bState.expanded === key;
    const audit = auditOf(bState.win, u);
    let auditCell = `<td class="b-audit"><span class="missing">${esc(auditReason(audit?.classes?.find((c) => c.status === 'unavailable')?.reason || 'standard_not_found'))}</span></td>`;
    if (audit && audit.maxEquivalentMultiplier !== null && audit.maxEquivalentMultiplier !== undefined) {
      const inverted = audit.inverted;
      auditCell = `<td class="b-audit"><div class="eq"><b class="${inverted ? 'danger' : ''}">${mult(audit.maxEquivalentMultiplier)}×</b><span class="tag ${auditStatusClass(inverted ? 'inverted' : 'below')}">${inverted ? '倒挂' : '未倒挂'}</span></div><span class="sub">最高 · ${CLASS_LABEL[audit.maxEquivalentClass] || esc(audit.maxEquivalentClass || '')}</span>${audit.weightedInverted ? '<span class="sub danger">加权口径出现倒挂</span>' : ''}</td>`;
    }
    const flags = (u.flags || []).map((f) => `<span class="tag ${f === 'tiered' ? 'info' : 'warn'}">${FLAG_LABEL[f] ?? esc(f)}</span>`).join('');
    const allFlat = CLASSES.every((cls) => u[cls].direction === 'flat' || !u[cls].direction);
    const status = flags || `<span class="tag">${allFlat ? '持平' : '无异常标记'}</span>`;
    const dl = bDownLane(u), pair = dl ? dl.pair : null;
    const downLine = pair ? `<span class="b-down-link ${dl.inverted ? 'danger' : ''}" title="下游 Key 倍率上限 ×${esc(pair.downstream.maxRate)}，默认按标准价计费">→ ${esc(pair.downstream.name)} <em>×${esc(pair.downstream.maxRate)}</em>${dl.inverted ? ' · 倒挂' : dl.verified ? ' · 未倒挂' : ' · 未核验'}</span>` : `<span class="b-down-link muted">无可用下游 Key</span>`;
    return `<tr class="ledger-row ${flagged ? 'flagged' : ''} ${open ? 'expanded' : ''}" data-key="${esc(key)}" tabindex="0" aria-expanded="${open}">
      <td><div class="b-model"><strong>${esc(u.model)}</strong><span>${w.upstreams.filter((x) => x.model === u.model).length > 1 ? '双源可比' : '单源'}</span></div></td>
      <td><div class="b-upstream"><strong>${esc(u.siteName)}</strong><small>${esc(u.accountName)} · ${esc(u.tokenName)} · Key #${u.tokenId}</small>${downLine}</div></td>
      <td><span class="b-rate">× ${esc(rateOf(u))}</span></td>
      <td>${bPriceHtml(u, 'input')}</td><td>${bPriceHtml(u, 'output')}</td><td>${bPriceHtml(u, 'cacheRead')}</td><td>${bPriceHtml(u, 'cacheCreation')}</td>
      <td><span class="b-rows">${int(u.rows)}<small>已计价 ${int(u.priced)}</small></span></td>${auditCell}
      <td><div class="b-status">${status}</div></td>
      <td><button class="expand-btn" type="button" tabindex="-1" aria-label="${open ? '收起' : '展开'} ${esc(u.model)} ${esc(u.siteName)} 明细"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg></button></td>
    </tr>${open ? `<tr class="expand-tr"><td colspan="11">${bExpandHtml(u)}</td></tr>` : ''}`;
  }).join('') : `<tr><td colspan="11" class="empty-row">${w.upstreams.length ? '当前筛选条件下没有匹配的报价链路，请调整站点、账号、模型或关键字。' : '这个窗口还没有已对账的报价。'}</td></tr>`;
  $('#bLedgerSummary').textContent = `显示 ${int(rows.length)} / ${int(w.upstreams.length)} 条报价链路${bState.expanded && rows.some((u) => laneKeyOf(u) === bState.expanded) ? ' · 当前已展开 1 条' : ''}`;
}
function bRenderModels() {
  const w = bReport();
  const rows = w.models;
  $('#bModelRows').innerHTML = rows.length ? rows.map((m) => {
    const multi = m.upstreams > 1;
    const r = m.inputMin !== null ? `$${m.inputMin}${m.inputMax !== m.inputMin ? ` – $${m.inputMax}` : ''}` : '—';
    const o = m.outputMin !== null ? `$${m.outputMin}${m.outputMax !== m.outputMin ? ` – $${m.outputMax}` : ''}` : '—';
    const unitNote = m.inputMax !== m.inputMin || m.outputMax !== m.outputMin ? '区间为各上游当前档最低至最高' : '各上游当前档一致或仅单源';
    return `<tr data-bmodel="${esc(m.model)}"><td><span class="mono strong" style="font-size:11px">${esc(m.model)}</span></td><td><span class="tag ${multi ? 'primary' : ''}">${multi ? `${m.upstreams} 条 · 可对照` : '1 条 · 单源'}</span></td><td class="num">${int(m.rows)}</td><td><span class="range-cell">${r}</span></td><td><span class="range-cell">${o}</span></td><td><span class="tag ${m.raises ? 'warn' : 'ok'}">${int(m.raises)}</span></td><td class="muted" style="font-size:10.5px">${multi ? '有同侪，可比较最低价' : '无同侪最低价'}<span class="sub">${unitNote}</span></td></tr>`;
  }).join('') : '<tr><td colspan="7" class="empty-row">这个窗口还没有已对账的模型报价。</td></tr>';
}
function bRenderAll() { bSetStatus(); bPopulateFilters(); bRenderSummary(); bRenderRows(); bRenderModels(); auxRender(bState.win); }
function bToggle(key) {
  if (!bReport().upstreams.some((u) => laneKeyOf(u) === key)) return;
  bState.expanded = bState.expanded === key ? null : key;
  bRenderRows();
}

$('#bPeriod').addEventListener('click', (e) => {
  const b = e.target.closest('[data-win]'); if (!b || b.dataset.win === bState.win) return;
  bState.win = b.dataset.win; bState.site = 'all'; bState.account = 'all'; bState.model = 'all'; bState.search = ''; bState.onlySignal = false; bState.expanded = null;
  $('#bSearch').value = '';
  bRenderAll();
});
$('#bSite').addEventListener('change', (e) => { bState.site = e.target.value; bState.account = 'all'; bPopulateFilters(); bRenderRows(); });
$('#bAccount').addEventListener('change', (e) => { bState.account = e.target.value; bRenderRows(); });
$('#bModel').addEventListener('change', (e) => { bState.model = e.target.value; bRenderRows(); });
$('#bOnlySignal').addEventListener('change', (e) => { bState.onlySignal = e.target.checked; bRenderRows(); });
$('#bSearch').addEventListener('input', (e) => { bState.search = e.target.value.trim(); bRenderRows(); });
$('#bRows').addEventListener('click', (e) => { const row = e.target.closest('tr.ledger-row'); if (row) bToggle(row.dataset.key); });
$('#bRows').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('tr.ledger-row')) bToggle(e.target.dataset.key); });
$('#bModelRows').addEventListener('click', (e) => {
  const row = e.target.closest('[data-bmodel]'); if (!row) return;
  bState.model = row.dataset.bmodel; bState.onlySignal = false; bState.site = 'all'; bState.account = 'all'; bState.search = ''; $('#bSearch').value = ''; bPopulateFilters(); bRenderRows();
  auxShowTab('primary');
  $('.ledger').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { if (e.target.closest('#bDrawer')) closeDrawer('bDrawer'); return; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer('bDrawer');
});
bindShell();
bState.expanded = null;
bRenderAll();

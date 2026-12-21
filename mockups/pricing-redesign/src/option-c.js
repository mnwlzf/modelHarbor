/* C · 分屏核对 */
const cState = { win: 'd7', selected: null, cls: 'input', laneFilter: 'all', laneQuery: '' };
const cReport = () => SNAP.windows[cState.win];
const cDerived = () => SNAP.derived.windows[cState.win];
const cSelected = () => cReport().upstreams.find((u) => laneKeyOf(u) === cState.selected) || null;

function cRenderTop() {
  const w = cReport(), t = w.totals;
  const audit = auditFor(cState.win);
  $$('#cPeriod button').forEach((b) => { const on = b.dataset.win === cState.win; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
  const status = $('#topStatus');
  if (!t.rows) { status.className = 'top-status'; status.textContent = '窗口内暂无账单'; }
  else if (t.pending > 0) { status.className = 'top-status warn'; status.textContent = `覆盖 ${pct(t.matched, t.rows)}% · 待补账`; }
  else { status.className = 'top-status ok'; status.textContent = `已对账 ${pct(t.matched, t.rows)}%`; }
  const notice = $('#cNotice');
  notice.classList.toggle('ok', !t.pending && t.rows > 0);
  let text = '';
  if (!t.rows) text = '当前窗口暂无上游账单记录，无法还原单价或进行同侪比较。';
  else if (t.pending > 0) text = `当前窗口 <b>${int(t.matched)}</b> 行已对账，另有 <b>${int(t.pending)}</b> 行待补账、<b>${int(t.unknown)}</b> 行无法对账；价格核对只覆盖已入账部分（<b>${pct(t.matched, t.rows)}%</b>）。`;
  else text = `当前窗口 <b>${int(t.matched)}</b> 行已全部对账，价格核对覆盖全量，确认调价 ${int(t.raises + t.lowers)} 项。`;
  if (t.rows) {
    const a = audit.summary;
    text += a.invertedRows > 0
      ? ` <span class="std-danger">标准价倒挂：${int(a.invertedRows)} 条链路 / ${int(a.invertedClasses)} 个价类。</span>`
      : ` <span class="std-ok">标准价折算：可比 ${int(a.comparableClasses)} 个价类，倒挂 ${int(a.invertedRows)} 条。</span>`;
    const ds = dWin(cState.win).summary;
    text += ds.invertedPairs > 0
      ? ` <span class="std-danger">下游 Key 倒挂：${int(ds.invertedPairs)} 组 / ${int(ds.invertedClasses)} 个价类。</span>`
      : ds.verifiedPairs > 0
        ? ` <span class="std-ok">下游映射：已核验 ${int(ds.verifiedPairs)} 组，倒挂 ${int(ds.invertedPairs)} 组${ds.unverifiedPairs ? `；${int(ds.unverifiedPairs)} 组无对账样本未核验` : ''}。</span>`
        : ` <span class="std-ok">下游映射：${int(ds.unverifiedPairs)} 组均无对账样本，未核验。</span>`;
  }
  $('#cNoticeText').innerHTML = text;
}
function cEnsureSelected() {
  const rows = cReport().upstreams;
  if (cState.selected && rows.some((u) => laneKeyOf(u) === cState.selected)) return;
  const first = rows.find((u) => flaggedClasses(u).length > 0) || rows[0];
  cState.selected = first ? laneKeyOf(first) : null;
}
/* 当前链路（模型 × 上游 Key）相对其可用下游 Key 的倒挂摘要。 */
function cLaneAudit(u) {
  const pair = dPairForLane(cState.win, u);
  if (!pair) return null;
  const cs = pair.classes.filter((c) => c.model === u.model);
  const comp = cs.filter((c) => c.equivalentMultiplier !== null && c.equivalentMultiplier !== undefined);
  const wcomp = cs.filter((c) => c.weightedEquivalentMultiplier !== null && c.weightedEquivalentMultiplier !== undefined);
  let curMax = null, wMax = null;
  for (const c of comp) if (!curMax || Number(c.equivalentMultiplier) > Number(curMax.equivalentMultiplier)) curMax = c;
  for (const c of wcomp) if (!wMax || Number(c.weightedEquivalentMultiplier) > Number(wMax.weightedEquivalentMultiplier)) wMax = c;
  const worst = Math.max(curMax ? Number(curMax.equivalentMultiplier) : -Infinity, wMax ? Number(wMax.weightedEquivalentMultiplier) : -Infinity);
  return { pair, cs, comp, wcomp, curMax, wMax, worst: Number.isFinite(worst) ? worst : null, inverted: cs.some((c) => c.status === 'inverted' || c.weightedStatus === 'inverted'), weightedInverted: cs.some((c) => c.weightedStatus === 'inverted'), verified: comp.length > 0 };
}
function cFilteredLanes() {
  const w = cReport(), q = cState.laneQuery.toLowerCase();
  return w.upstreams.filter((u) => {
    const multi = w.upstreams.filter((x) => x.model === u.model).length > 1;
    if (cState.laneFilter === 'flagged' && !flaggedClasses(u).length) return false;
    if (cState.laneFilter === 'single' && multi) return false;
    const pair = dPairForLane(cState.win, u);
    if (q && !`${u.model} ${u.siteName} ${u.accountName} ${u.tokenName} ${u.tokenId} ${pair ? pair.downstream.name : ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
}
function cRenderLanes() {
  const w = cReport();
  const all = w.upstreams;
  const flagged = all.filter((u) => flaggedClasses(u).length > 0);
  const single = all.filter((u) => all.filter((x) => x.model === u.model).length === 1);
  const counts = { all: all.length, flagged: flagged.length, single: single.length };
  $('#cLaneFilters').innerHTML = [['all', '全部'], ['flagged', '有信号'], ['single', '单源']].map(([key, label]) => `<button class="chip ${cState.laneFilter === key ? 'is-active' : ''}" type="button" data-clfilter="${key}">${label} ${int(counts[key])}</button>`).join('');
  $('#cLaneCount').textContent = `${int(all.length)} 条`;
  const rows = cFilteredLanes();
  if (cState.selected && !rows.some((u) => laneKeyOf(u) === cState.selected)) cState.selected = rows.length ? laneKeyOf(rows[0]) : null;
  if (!cState.selected && rows.length) cState.selected = laneKeyOf(rows[0]);
  const list = $('#cLaneList');
  list.innerHTML = rows.length ? rows.map((u) => {
    const multi = all.filter((x) => x.model === u.model).length > 1;
    const n = flaggedClasses(u).length;
    const audit = auditOf(cState.win, u);
    let tag = n > 0 ? `<span class="tag warn"><i></i>${n} 个多档信号</span>` : (multi ? '<span class="tag">持平 · 有同侪</span>' : '<span class="tag">单源</span>');
    if (audit?.inverted) tag = `<span class="tag danger"><i></i>倒挂 ${mult(audit.maxEquivalentMultiplier)}×</span>`;
    else if (audit?.weightedInverted) tag = `<span class="tag danger"><i></i>加权口径倒挂</span>`;
    const dl = cLaneAudit(u);
    if (dl?.inverted) tag = `<span class="tag danger"><i></i>下游倒挂 ${dl.worst !== null ? mult(dl.worst) + '×' : ''}</span>`;
    const downTag = dl ? ` <span class="lane-down ${dl.inverted ? 'danger' : ''}">→ ${esc(dl.pair.downstream.name)}</span>` : '';
    return `<button class="lane-item ${laneKeyOf(u) === cState.selected ? 'is-selected' : ''}" type="button" data-lane="${esc(laneKeyOf(u))}" aria-pressed="${laneKeyOf(u) === cState.selected}"><div class="lane-top"><strong>${esc(u.model)}</strong>${tag}</div><div class="lane-sub">${esc(u.siteName)} · ${esc(u.tokenName)} · <b>×${esc(rateOf(u))}</b>${downTag}</div></button>`;
  }).join('') : `<div class="lanes-empty">${all.length ? '没有符合当前搜索或筛选条件的链路。' : '当前窗口还没有已对账的链路。'}</div>`;
  const dualModels = [...new Set(all.map((u) => u.model))].filter((m) => all.filter((x) => x.model === m).length > 1).length;
  $('#cLanesFoot').innerHTML = rows.length === all.length
    ? `共 <b>${int(all.length)}</b> 条链路 · <b>${int(flagged.length)}</b> 条有信号 · <b>${int(single.length)}</b> 条单源${dualModels ? ` · <b>${dualModels}</b> 个双源模型` : ''}`
    : `当前显示 <b>${int(rows.length)}</b> / ${int(all.length)} 条链路${flagged.length ? ` · 有信号 <b>${int(flagged.length)}</b> 条` : ''}`;
}
function cDirectionTag(dir, hasValue = true) {
  if (!hasValue) return '<span class="tag">无用量</span>';
  const cls = dir === 'mixed' || dir === 'up' ? 'warn' : dir === 'tiered' || dir === 'down' ? 'info' : '';
  return `<span class="tag ${cls}">${DIR_LABEL[dir] ?? esc(dir)}</span>`;
}
function cWinnerIndex(values) {
  const known = values.map((v, i) => ({ v, i })).filter((x) => x.v !== null && x.v !== undefined);
  if (known.length < 2) return -1;
  const sorted = [...known].sort((a, b) => a.v - b.v);
  return Math.abs(sorted[0].v - sorted[1].v) < 1e-12 ? -1 : sorted[0].i;
}
function cRenderDetail() {
  const w = cReport(), dd = cDerived(), detail = $('#cDetail'), u = cSelected();
  if (!u) {
    detail.innerHTML = `<div class="detail-empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13 13 20l-9-9V4h7z"/><circle cx="8.2" cy="8.2" r="1"/></svg><strong>${w.upstreams.length ? '请选择一条上游链路' : '当前窗口还没有已对账的报价'}</strong><span>${w.upstreams.length ? '从左侧点选模型 × 上游，查看它的口径、档位与同侪对照。' : '换一个统计窗口，或等待账单入账后再核对。'}</span></div>`;
    return;
  }
  const cls = cState.cls, clsLabel = CLASS_LABEL[cls], c = u[cls], rate = rateOf(u), ddKey = dd.keys[laneKeyOf(u)] || { actualUsd: '0', listedUsd: '0', rows: u.rows };
  const modelRows = w.upstreams.filter((x) => x.model === u.model).sort((a, b) => (a.tokenId === 18 ? -1 : b.tokenId === 18 ? 1 : 0));
  const multi = modelRows.length > 1;
  const hasValue = c.current !== null && c.current !== undefined;
  const flags = (u.flags || []).map((f) => `<span class="tag ${f === 'tiered' ? 'info' : 'warn'}">${FLAG_LABEL[f] ?? esc(f)}</span>`).join('');
  const raw = hasValue ? Number(c.current) : null;
  const curEff = currentEff(u, cls);
  const wRaw = weightedRaw(u, cls);
  const wEff = weightedEff(u, cls);
  const show = (v) => v === null || v === undefined ? '—' : money(v);
  const audit = auditOf(cState.win, u), ac = auditClass(audit, cls);
  const dl = cLaneAudit(u), dc = dl ? dl.pair.classes.find((c) => c.model === u.model && c.class === cls) : null;
  const downPath = dl ? `<span class="dot">·</span><span class="key down-path">下游 ${esc(dl.pair.downstream.name)} · 上限 ×${esc(dl.pair.downstream.maxRate)}</span>` : '';
  let html = `<div class="detail-head"><div class="detail-head-left"><div class="detail-title-line"><h2>${esc(u.model)}</h2>${flags || `<span class="tag">${multi ? '有同侪基准' : '单源'}</span>`}</div><div class="detail-path"><b>${esc(u.siteName)}</b><span class="dot">·</span><span>${esc(u.accountName)} / ${esc(u.tokenName)}</span><span class="dot">·</span><span class="key">上游 Key #${u.tokenId}</span><span class="dot">·</span><span>${int(u.rows)} 行已对账</span>${downPath}</div></div><div class="rate-box"><span>倍率</span><b>× ${esc(rate)}</b></div></div>`;
  html += `<div class="detail-tabs-bar"><div class="class-tabs" id="cClassTabs" role="tablist" aria-label="选择价类">${CLASSES.map((k) => `<button class="class-tab ${k === cls ? 'is-active' : ''}" type="button" data-cls="${k}" role="tab" aria-selected="${k === cls}">${CLASS_LABEL[k]}${u[k].current === null || u[k].current === undefined ? '<span class="missing-dot" title="本窗口无用量"></span>' : ''}</button>`).join('')}</div><span class="tabs-hint">USD / 百万 Token · 倍率前牌价与实付分列</span></div>`;
  html += `<div class="detail-body"><div class="detail-grid"><div class="detail-left"><section class="d-panel"><div class="d-panel-head"><h3>口径核对 <span>· ${clsLabel}</span></h3><span class="side-note">同一价类的五种读数</span></div><div class="lens-list">`;
  if (!hasValue) {
    html += `<div class="no-usage" style="padding:16px 12px 17px"><b>—</b>本窗口该上游没有${clsLabel}计费用量，单价保持未知；不补 0，也不参与同侪或加权比较。</div>`;
  } else {
    const rows = [
      ['current', '末档牌价', '倍率前', `窗口末档 · 当前档`, curEff],
      ['baseline', '基线牌价', '倍率前', `窗口最早多数档`, null],
      ['derived', '加权标牌', '倍率前 · 整段结构', `${int(c.tokens)} Token 加权 · 派生口径`, null],
      ['derived', '加权实付', '派生指标', `${show(wRaw)} × 倍率 ${rate}`, null],
    ];
    html += `<div class="lens-row is-current"><div><div class="lens-name">末档牌价</div><div class="lens-desc">倍率前 · 窗口末档${c.levels > 1 ? `（窗口内 ${c.levels} 档）` : ''}</div></div><div class="lens-value">${money(raw)}</div></div>`;
    html += `<div class="lens-row"><div><div class="lens-name">基线牌价</div><div class="lens-desc">倍率前 · 窗口最早多数档</div></div><div class="lens-value">${money(c.baseline)}</div></div>`;
    html += `<div class="lens-row"><div><div class="lens-name">末档实付（现价 × 倍率）</div><div class="lens-desc">${money(raw)} × 倍率 ${esc(rate)} = ${money(curEff)}</div></div><div class="lens-value">${money(curEff)}</div></div>`;
    html += `<div class="lens-row"><div><div class="lens-name">加权标牌</div><div class="lens-desc">倍率前 · 按窗口内 ${int(c.tokens)} Token 用量结构加权</div></div><div class="lens-value">${money(wRaw)}</div></div>`;
    html += `<div class="lens-row is-derived"><div><div class="lens-name">加权实付 <span class="badge">派生</span></div><div class="lens-desc">${money(wRaw)} × 倍率 ${esc(rate)}；反映整段用量结构，不替代逐行实报</div></div><div class="lens-value">${money(wEff)}</div></div>`;
  }
  let stdHtml = '';
  if (ac && ac.equivalentMultiplier !== null && ac.equivalentMultiplier !== undefined) {
    const inverted = ac.status === 'inverted';
    const weighted = ac.weightedEquivalentMultiplier !== null && ac.weightedEquivalentMultiplier !== undefined
      ? `<div class="std-weighted ${ac.weightedStatus === 'inverted' ? 'danger' : ''}"><span>加权口径：折后 ${money(ac.discountedWeighted)} ÷ 标准 ${money(ac.standardPrice)} = <b>等效 ${mult(ac.weightedEquivalentMultiplier)}×</b></span><span class="tag ${auditStatusClass(ac.weightedStatus)}">${auditStatusLabel(ac.weightedStatus)}</span></div>`
      : '<div class="std-weighted"><span>加权口径缺少可比数值，不计入倒挂或通过。</span></div>';
    stdHtml = `<div class="std-anchor ${inverted ? 'inverted' : ''}"><div class="std-head"><span class="std-title">models.dev 标准价锚点 <small>官方首方基础档</small></span><span class="tag ${auditStatusClass(ac.status)}">${inverted ? '倒挂：折后高于标准' : auditStatusLabel(ac.status)}</span></div><div class="std-main"><div class="std-eq"><span>等效分组倍率</span><b>${mult(ac.equivalentMultiplier)}×</b></div><div class="std-formula"><b>折后实付 ${money(ac.discountedCurrent)}</b> ÷ 标准价 <b>${money(ac.standardPrice)}</b> = ${auditStatusLabel(ac.status)}<br>折后 = 上游末档 <span class="up">${money(ac.upstreamCurrent)}</span> × 分组倍率 <span class="up">${esc(rate)}</span></div></div>${weighted}</div>`;
  } else {
    const reason = auditReason(ac?.reason || 'standard_not_found');
    const known = ac && ac.standardPrice !== null && ac.standardPrice !== undefined ? `models.dev 标准价 ${money(ac.standardPrice)}；` : '';
    stdHtml = `<div class="std-anchor"><div class="std-head"><span class="std-title">models.dev 标准价锚点 <small>官方首方基础档</small></span><span class="tag">不可比</span></div><div class="std-missing"><b>—</b><div>${known}${esc(reason)}。<br><span class="std-reason">缺失不当成 0，不计入倒挂，也不当成通过。</span></div></div></div>`;
  }
  let downHtml = '';
  if (dl) {
    const q = dl.pair.downstream, rd = Number(q.billingRate);
    if (dc && dc.status !== 'unavailable') {
      const inverted = dc.status === 'inverted';
      const weighted = dc.weightedMarginMultiplier !== null && dc.weightedMarginMultiplier !== undefined
        ? `<div class="down-weighted ${dc.weightedStatus === 'inverted' ? 'danger' : ''}"><span>加权口径：等效 <b>${mult(dc.weightedEquivalentMultiplier)}×</b> vs 下游 ×${esc(q.billingRate)} → 安全垫 <b>${dSigned(dc.weightedMarginMultiplier)}</b></span><span class="tag ${dc.weightedStatus === 'inverted' ? 'danger' : 'ok'}">${dc.weightedStatus === 'inverted' ? '倒挂' : '未倒挂'}</span></div>` : '';
      downHtml = `<div class="down-anchor ${inverted ? 'inverted' : ''}"><div class="down-head"><span class="down-title">下游 Key 对照 <small>默认标准计费 · 倍率上限 ×${esc(q.billingRate)}</small></span><span class="tag ${inverted ? 'danger' : 'ok'}">${inverted ? '倒挂' : '未倒挂'}</span></div><div class="down-main"><div class="down-eq"><span>安全垫</span><b class="${inverted ? 'danger' : ''}">${dSigned(dc.marginMultiplier)}</b></div><div class="down-formula">下游 <b>${esc(q.name)}</b>：标准价 <b>${money(dc.standardPrice)}</b> × 上限 <b>${esc(q.billingRate)}</b> = <b>${money(dc.downstreamRevenuePerMillion)}</b>/M<br>上游折后 <b>${money(dc.discountedCurrent)}</b> ÷ 标准 = 等效 <b>${mult(dc.equivalentMultiplier)}×</b>；${inverted ? `高于下游计费 ×${esc(q.billingRate)}` : `低于下游计费 ×${esc(q.billingRate)}`}，每 M ${dSignedMoney(dc.marginPerMillion)}</div></div>${weighted}<div class="down-foot"><span>本链路 ${dl.comp.length}/${dl.cs.length} 个价类可比 · 最高等效 <b>${dl.worst !== null ? mult(dl.worst) + '×' : '—'}</b> · 安全垫 <b>${dl.worst !== null ? dSigned(rd - dl.worst) : '—'}</b></span><button class="link-btn" type="button" data-goto-tab="downstream">全部下游映射 →</button></div></div>`;
    } else {
      const reason = dc ? dPairReason(dc.reason) : (dl.verified ? '本价类无上游用量或缺少标准价' : '窗口内无已对账报价');
      downHtml = `<div class="down-anchor muted"><div class="down-head"><span class="down-title">下游 Key 对照 <small>默认标准计费 · 倍率上限 ×${esc(q.billingRate)}</small></span><span class="tag">不可比</span></div><div class="down-missing"><b>—</b><div>下游 <b>${esc(q.name)}</b> 按标准价 × ${esc(q.billingRate)} 计费，但本价类：${esc(reason)}。<br><span class="down-reason">缺失不当成 0，不计入倒挂，也不当成通过。</span></div></div><div class="down-foot"><span>本链路 ${dl.comp.length}/${dl.cs.length} 个价类可比${dl.worst !== null ? ` · 安全垫 ${dSigned(rd - dl.worst)}` : ''}</span><button class="link-btn" type="button" data-goto-tab="downstream">全部下游映射 →</button></div></div>`;
    }
  } else {
    downHtml = `<div class="down-anchor muted"><div class="down-head"><span class="down-title">下游 Key 对照</span><span class="tag">无可用下游 Key</span></div><div class="down-missing"><b>—</b><div>当前没有下游 Key 能同时满足来源、模型范围与倍率上限，本链路不进入下游倒挂比较。</div></div></div>`;
  }
  html += `${stdHtml}${downHtml}</div></section></div><div class="detail-right"><section class="d-panel"><div class="d-panel-head"><h3>档位用量结构 <span>· ${clsLabel}</span></h3><span class="side-note">按 Token 占比</span></div><div class="d-panel-body">`;
  const tiers = tiersOf(cState.win, u, cls);
  if (!tiers.length) {
    html += `<div class="no-usage" style="padding:8px 2px 7px"><b>—</b>本窗口没有${clsLabel}用量，没有档位结构可拆；不推测档位，不补 0。</div>`;
  } else {
    const isFlag = ALERT_DIRS.has(c.direction);
    html += `<div class="direction-line"><span>窗口方向判断</span>${cDirectionTag(hasValue ? c.direction : 'flat', hasValue)}</div><div class="bar-stack tier-big-bar ${isFlag ? '' : 'cool'}">${tiers.map((t, i) => `<i class="t${isFlag ? i : 0}" style="width:${t.tokenShare.toFixed(2)}%" title="${money(t.price)} · ${shareText(t.tokenShare)}% Token"></i>`).join('')}</div><div class="tier-list">${tiers.map((t, i) => `<div class="tier-item"><i class="c${i}"></i><div class="main"><b>${money(t.price)}</b> <span>· ${shareText(t.tokenShare)}% Token · ${int(t.rows)} 行</span></div><div class="eff">实付 <b>${money(t.effective)}</b></div></div>`).join('')}</div>`;
  }
  html += `</div></section><section class="d-panel peer-panel"><div class="d-panel-head"><h3>同侪对照 <span>· ${clsLabel}</span></h3><span class="side-note">${multi ? `${modelRows.length} 条上游` : '单源'}</span></div>`;
  if (!multi) {
    html += `<div class="single-peer"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6v.2"/></svg></span><div><strong>单源报价，没有同侪基准</strong><p>当前窗口 ${esc(u.model)} 只有 ${esc(u.siteName)} 一条上游入账。不计算同侪最低价，也不判断“高于同侪”。这不等于价差为 0。</p></div></div>`;
  } else {
    const rawVals = modelRows.map((x) => rawVal(x, cls));
    const curVals = modelRows.map((x) => currentEff(x, cls));
    const wVals = modelRows.map((x) => weightedEff(x, cls));
    const rawIdx = cWinnerIndex(rawVals), curIdx = cWinnerIndex(curVals), wIdx = cWinnerIndex(wVals);
    const cell = (vals, action, idx, rowIndex) => {
      const v = vals[rowIndex];
      if (v === null || v === undefined) return `<td class="${laneKeyOf(modelRows[rowIndex]) === cState.selected ? 'selected' : ''}"><span class="dash">—</span></td>`;
      return `<td class="${laneKeyOf(modelRows[rowIndex]) === cState.selected ? 'selected' : ''} ${idx === rowIndex ? 'is-low' : ''}">${money(v)}</td>`;
    };
    html += `<table class="peer-table"><thead><tr><th>口径</th>${modelRows.map((x) => `<th class="${laneKeyOf(x) === cState.selected ? 'selected' : ''}">${esc(x.siteName)}</th>`).join('')}</tr></thead><tbody><tr><td>末档牌价</td>${modelRows.map((x, i) => cell(rawVals, 'raw', rawIdx, i)).join('')}</tr><tr><td>末档实付</td>${modelRows.map((x, i) => cell(curVals, 'current', curIdx, i)).join('')}</tr><tr><td>加权实付</td>${modelRows.map((x, i) => cell(wVals, 'weighted', wIdx, i)).join('')}</tr></tbody></table>`;
    const parts = [];
    const namesWith = (vals) => modelRows.filter((_, i) => vals[i] === null || vals[i] === undefined).map((x) => x.siteName);
    const winnerName = (idx) => idx >= 0 ? modelRows[idx].siteName : null;
    const missing = namesWith(rawVals);
    if (missing.length && rawIdx < 0 && curIdx < 0) {
      parts.push(`${missing.map(esc).join('、')} 本窗口没有${clsLabel}用量，无法做同侪对照；缺失不是 $0.00，也不是两家打平`);
    } else {
      if (rawIdx >= 0 && curIdx >= 0) parts.push(rawIdx === curIdx ? `末档牌价与末档实付均为 ${winnerName(rawIdx)} 更低` : `末档牌价 ${winnerName(rawIdx)} 更低，乘倍率后 ${winnerName(curIdx)} 的末档实付更低`);
      else if (curIdx >= 0) parts.push(`末档牌价持平，末档实付 ${winnerName(curIdx)} 更低`);
      else if (rawIdx >= 0) parts.push(`末档牌价 ${winnerName(rawIdx)} 更低，末档实付持平`);
      else parts.push('末档牌价与末档实付持平');
      if (wIdx >= 0) {
        const flip = curIdx >= 0 && curIdx !== wIdx;
        parts.push(`${flip ? '按窗口实际用量加权后，' : '加权实付仍为 '}${winnerName(wIdx)} 更低${flip ? '（排名翻转）' : ''}`);
      } else if (namesWith(wVals).length) parts.push(`${namesWith(wVals).map(esc).join('、')} 缺少加权比较所需数据`);
      else parts.push('加权实付持平');
    }
    html += `<p class="peer-summary">${parts.join('；')}。<b>当前档</b>取窗口末档；<b>加权实付</b>按整段实际 Token 结构计算，两者回答的问题不同。</p>`;
  }
  html += `</section></div></div></div>`;
  html += `<div class="detail-foot"><div class="facts"><span>已对账 <b>${int(ddKey.rows)}</b> 行</span><span>上游实报 <b>${costMoney(ddKey.actualUsd)}</b></span><span>倍率前标牌 <b>${costMoney(ddKey.listedUsd)}</b></span>${c.rows ? `<span>${clsLabel}计价 <b>${int(c.rows)}</b> 行</span>` : ''}</div><span>末档实付与加权实付为按牌价推算的口径值，实际支付见逐行实报</span></div>`;
  detail.innerHTML = html;
}
function cRenderAll() { cRenderTop(); cEnsureSelected(); cRenderLanes(); cRenderDetail(); auxRender(cState.win); }
function cOpenHelp() {
  const w = cReport(), t = w.totals, dd = cDerived();
  const audit = auditFor(cState.win), stamp = auditStamp();
  const html = `<div class="drawer-head"><div><h3>价格核查口径说明</h3><p>${esc(w.label)}窗口 · 数据快照 ${esc(SNAP.meta.snapshotAt.replace('T', ' ').slice(0, 19))}</p></div><button class="drawer-close" type="button" data-close aria-label="关闭">×</button></div><div class="drawer-body"><div class="help-list">
    <div class="help-item"><strong>1 · 覆盖范围</strong><p>窗口共 <b>${int(t.rows)}</b> 条记录：已对账且有金额 <b>${int(t.matched)}</b> 行（${pct(t.matched, t.rows)}%），待补账 <b>${int(t.pending)}</b> 行，无法对账 <b>${int(t.unknown)}</b> 行。只统计已对账行；未入账部分不进入价格计算，也不代表价格正常。</p></div>
    <div class="help-item"><strong>2 · 末档牌价、基线牌价与档位</strong><p>同一上游、同一价类下按单行单价聚类。<b>现价</b>取时间排序最后 5 行的多数档，<b>基线</b>取最前 5 行的多数档。只有旧价基本停用并被更高新价接管才判涨价；并行档位与多价并存只列出。本窗口确认涨价 <b>${int(t.raises)}</b> 项、降价 <b>${int(t.lowers)}</b> 项、多档价类 <b>${int(t.multiLevel)}</b> 个。</p></div>
    <div class="help-item"><strong>3 · 三种实付读数</strong><p><b>末档实付</b> = 窗口末档牌价 × 当前倍率，是“最新一档”的实付单价；<b>加权标牌</b> = 窗口内该类费用按实际 Token 结构加权的倍率前价格；<b>加权实付</b> = 加权标牌 × 当前倍率，是本稿的派生展示指标，用于解释整段用量结构。逐行实际支付以上游 usage 直接实报为准，可能因尾数舍入略有差异。</p></div>
    <div class="help-item"><strong>4 · 同侪与配置价边界</strong><p>同一模型至少两个上游同时有现价才计算同侪最低价。当前窗口 ${int(t.models)} 个模型、${int(t.upstreams)} 条链路，其中仅 gpt-6.3-astra 双源；单源模型不做同侪判断。当前窗口本地配置价${w.upstreams.some((u) => u.configured) ? `已配置 ${w.upstreams.filter((u) => u.configured).length} 条` : '全部未填写'}，未填写不代表“高于配置价 0 项通过”。</p></div>
    <div class="help-item"><strong>5 · 金额与校验</strong><p>倍率前标牌费用 <b>${costMoney(dd.listedUsd)}</b>，上游实报实付 <b>${costMoney(dd.actualUsd)}</b>，两者分栏不互相替代。窗口内 ${int(dd.costCheck.ok || 0)} 行倍率校验一致${dd.costCheck.rate_mismatch ? `、<b>${int(dd.costCheck.rate_mismatch)}</b> 行存在极小分位差，保留上游实报不抹平` : ''}。无用量或未知值显示「—」，不补 0。</p></div>
    <div class="help-item"><strong>6 · models.dev 标准价锚点与倒挂</strong><p>标准价取 models.dev 目录的<b>官方首方基础档</b>（input / output / cache_read / cache_write，USD / 百万 Token）。<b>折后实付 = 上游倍率前价格 × 当前分组倍率</b>；<b>等效分组倍率 = 折后实付 ÷ 官方标准价</b>。等效倍率 &gt; 1 为<b>倒挂</b>（折后实付高于标准价）；= 1 为等于标准；&lt; 1 为未倒挂。加权口径同理：加权折后实付 ÷ 标准价。当前窗口可比 <b>${int(audit.summary.comparableClasses)}</b> 个价类，倒挂 <b>${int(audit.summary.invertedRows)}</b> 条链路 / <b>${int(audit.summary.invertedClasses)}</b> 个价类，不可比 <b>${int(audit.summary.unavailableClasses)}</b> 项。缺标准价、缺倍率、缺上游价或标准价为 0 都保持不可比，不补 0、不算通过。</p></div>
    <div class="help-item"><strong>7 · 标准价同步与覆盖</strong><p>${esc(stamp.label)}。后台定时拉取 models.dev，当前目录 <b>${int(SNAP.modelsDev.state.standardCount)}</b> 个有官方标准价的规范模型、<b>${int(SNAP.modelsDev.state.aliasCount)}</b> 条模型别名、<b>${int(SNAP.modelsDev.state.offerCount)}</b> 条 Provider 报价；仅同步与规范条目同 lab 的官方 Provider，第三方低价不冒充标准价。当前窗口 ${int(audit.summary.matchedRows)} / ${int(audit.summary.rows)} 条链路匹配到唯一标准价${audit.summary.ambiguousRows ? `、${int(audit.summary.ambiguousRows)} 条存在歧义` : ''}${audit.summary.unmatchedRows ? `、${int(audit.summary.unmatchedRows)} 条未匹配` : ''}；正式实现按通用别名匹配，不维护固定模型清单。</p></div>
    <div class="help-item"><strong>8 · 下游 Key 倒挂与默认标准计费</strong><p>下游 Key 没有独立售价时，默认按<b>官方标准价 × 该下游 Key 的倍率上限</b>计费；倍率上限是可收的最高倍率，实际售价更低时安全垫更薄。上游成本 = 上游牌价 × 上游有效倍率；<b>上游等效倍率 E_u = 折后实付 ÷ 标准价</b>，<b>E_u &gt; 下游计费倍率</b> 即倒挂，等于为持平，低于为未倒挂；加权口径同理。当前窗口 ${int(dWin(cState.win).summary.eligibleUpstreamKeys)} 个上游 Key 可被 ${int(dWin(cState.win).summary.downstreamKeysTotal)} 个下游 Key 使用，共 <b>${int(dWin(cState.win).summary.pairs)}</b> 组映射；已核验 <b>${int(dWin(cState.win).summary.verifiedPairs)}</b> 组、倒挂 <b>${int(dWin(cState.win).summary.invertedPairs)}</b> 组、无对账样本 <b>${int(dWin(cState.win).summary.unverifiedPairs)}</b> 组。没有已对账报价的组只给名义安全垫，不计为通过或倒挂；窗口毛利为按默认标准计费的模型测算，不是下游真实账单。</p></div>
  </div></div>`;
  openDrawer('cDrawer', html);
}

$('#cPeriod').addEventListener('click', (e) => {
  const b = e.target.closest('[data-win]'); if (!b || b.dataset.win === cState.win) return;
  cState.win = b.dataset.win; cState.selected = null; cState.laneFilter = 'all'; cState.laneQuery = '';
  $('#cLaneSearch').value = '';
  cRenderAll();
});
$('#cLaneFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-clfilter]'); if (b) { cState.laneFilter = b.dataset.clfilter; cRenderLanes(); cRenderDetail(); } });
$('#cLaneSearch').addEventListener('input', (e) => { cState.laneQuery = e.target.value.trim(); cRenderLanes(); cRenderDetail(); });
$('#cLaneList').addEventListener('click', (e) => { const b = e.target.closest('[data-lane]'); if (b && b.dataset.lane !== cState.selected) { cState.selected = b.dataset.lane; cRenderLanes(); cRenderDetail(); } });
$('#cDetail').addEventListener('click', (e) => { const b = e.target.closest('[data-cls]'); if (b && b.dataset.cls !== cState.cls) { cState.cls = b.dataset.cls; cRenderDetail(); } });
$('#cHelpBtn').addEventListener('click', cOpenHelp);
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { if (e.target.closest('#cDrawer')) closeDrawer('cDrawer'); return; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer('cDrawer');
});
bindShell();
cRenderAll();

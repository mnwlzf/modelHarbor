/* Shared v2.2 layer: top-level tabs, downstream-key inversion tab, and the standalone records tab.
 * Real data only: everything is rendered from SNAP.downstream / SNAP.records frozen from read-only APIs.
 */
const AUX = { win: 'd7', tab: 'primary', downFilter: 'all', downQuery: '', recFilter: 'all', recQuery: '', recPage: 1, recWin: null };
const DOWN_FILTERS = [['all', '全部映射'], ['inverted', '倒挂'], ['clear', '已核验未倒挂'], ['unverified', '无对账样本']];
const DOWN_REASON = {
  disabled: '上游 Key 已停用',
  rate_unknown: '上游有效倍率未知',
  rate_above_caps: '倍率高于可用下游 Key 上限',
  no_visible_model: '没有下游 Key 可见的模型',
  upstream_cost_above_downstream_rate: '上游折后实付高于下游计费',
  upstream_weighted_cost_above_downstream_rate: '加权折后实付高于下游计费',
  standard_not_found: '同步目录未匹配到标准价',
  standard_ambiguous: '标准价条目存在歧义',
  standard_price_missing: '标准价缺少该价类',
  standard_price_zero: '标准价为 0，无法计算等效倍率',
  group_multiplier_missing: '缺上游有效倍率或倍率为 0',
  upstream_price_missing: '上游未报该价类或无用量',
  upstream_weighted_missing: '上游无该类加权价',
};
const DOWN_REASON_SHORT = {
  disabled: '已停用',
  rate_unknown: '倍率未知',
  rate_above_caps: '倍率高于上限',
  no_visible_model: '无可见模型',
};

function dWin(win) { return SNAP.downstream.windows[win || AUX.win]; }
function dKey(keyId) { return SNAP.downstream.keys.find((k) => k.id === keyId) || null; }
function dKeyName(keyId) { return dKey(keyId)?.name || `Key #${keyId}`; }
function downstreamKeyName(keyId) { return dKeyName(keyId); }
function dPairById(win, id) { return dWin(win).pairs.find((p) => p.id === id) || null; }
function dPairsForToken(win, tokenId) { return dWin(win).pairs.filter((p) => p.upstreamTokenId === tokenId); }
function dPairForLane(win, u) {
  return dWin(win).pairs.find((p) => p.upstreamTokenId === u.tokenId && p.eligibleModels.includes(u.model)) || null;
}
function dClassOf(pair, model, cls) { return pair ? pair.classes.find((c) => c.model === model && c.class === cls) || null : null; }
function dPairReason(code) { return DOWN_REASON[code] || code || '不可比'; }
function dStatusLabel(status) { return { inverted: '倒挂', clear: '未倒挂', unverified: '未核验' }[status] || status; }
function dClassLabel(status) { return { below: '未倒挂', equal: '持平', inverted: '倒挂', unavailable: '不可比' }[status] || status; }
function dClassTag(status) { return { below: 'ok', equal: 'warn', inverted: 'danger', unavailable: '' }[status] || ''; }
function dSigned(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return (n > 0 ? '+' : '') + mult(value) + '×';
}
function dSignedMoney(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return (n > 0 ? '+' : '') + costMoney(value);
}
function dHeadroomText(pair) {
  if (pair.evidence === 'priced' && pair.minHeadroom !== null && pair.minHeadroom !== undefined) return dSigned(pair.minHeadroom);
  return dSigned(pair.nominalHeadroom);
}
function dMarginText(pair) {
  if (pair.modeledMarginUsd === null || pair.modeledMarginUsd === undefined) return '—';
  return dSignedMoney(pair.modeledMarginUsd);
}
function dPairHeadline(win) {
  const wd = dWin(win), s = wd.summary;
  if (s.invertedPairs > 0) return `发现 ${int(s.invertedPairs)} 组下游倒挂`;
  if (s.verifiedPairs > 0) return '已核验映射未发现倒挂';
  return '当前窗口没有可核验的下游映射';
}
function dPairVerdictHtml(pair, compact = false) {
  if (pair.inverted) {
    const n = pair.invertedClasses + pair.weightedInvertedClasses;
    return `<span class="tag danger"><i></i>倒挂</span>${compact ? '' : `<span class="sub">${int(pair.invertedClasses)} 个当前档 / ${int(pair.weightedInvertedClasses)} 个加权价类高于下游计费</span>`}`;
  }
  if (pair.evidence === 'priced') {
    const zero = pair.zeroHeadroom ? '<span class="tag warn" style="margin-left:4px">零安全垫</span>' : '';
    return `<span class="tag ok"><i></i>未倒挂</span>${zero}${compact ? '' : `<span class="sub">已核验 ${int(pair.comparableClasses)} 个价类</span>`}`;
  }
  return `<span class="tag">未核验</span>${pair.zeroHeadroom ? '<span class="tag warn" style="margin-left:4px">零安全垫</span>' : ''}${compact ? '' : '<span class="sub">窗口内无已对账报价证据</span>'}`;
}
function dUnverifiedNote(pair) {
  if (pair.evidence === 'priced') return '';
  const nom = dSigned(pair.nominalHeadroom);
  if (pair.zeroHeadroom) {
    return `<div class="notice-box warn"><b>零安全垫：</b>上游有效倍率 ×${esc(pair.upstream.rate)} 已等于下游 Key 计费倍率上限 ×${esc(pair.downstream.maxRate)}。只要上游牌价高于官方标准价，就会出现倒挂；本窗口没有已对账报价，不能判定为未倒挂。</div>`;
  }
  return `<div class="notice-box warn"><b>尚未核验：</b>本窗口没有该上游 Key 的已对账报价，无法判断是否倒挂。名义安全垫 ${nom} 只按上游有效倍率 ×${esc(pair.upstream.rate)} 与下游上限 ×${esc(pair.downstream.maxRate)} 计算，未考虑上游牌价相对标准价的溢价。</div>`;
}

/* ───────────── 下游 Key 倒挂 tab ───────────── */
function auxKeyCardHtml(win, k) {
  const caps = k.pairs ? k : k;
  const zero = k.zeroHeadroomPairs ? `<span class="tag warn">零安全垫 ${int(k.zeroHeadroomPairs)} 组</span>` : '';
  const src = k.sourcesSummary || {};
  return `<div class="aux-key-card ${k.enabled ? '' : 'is-off'}">
    <div class="ak-head"><div class="ak-name"><strong>${esc(k.name)}</strong><span class="tag ${k.enabled ? 'ok' : ''}">${k.enabled ? '启用' : '停用'}</span><span class="ak-prefix">${esc(k.prefix)}…</span></div><div class="ak-kpis"><span>可用上游 Key <b>${int(k.eligibleTokenIds.length)}</b></span><span class="sep">·</span><span>可见模型 <b>${int(k.visibleModelCount)}</b></span></div></div>
    <div class="ak-body">
      <div class="ak-rate"><span class="label">倍率上限 / 默认计费倍率</span><b>× ${esc(k.maxRate)}</b><span class="ak-billing">标准价 × ${esc(k.maxRate)}</span></div>
      <div class="ak-facts"><span><i>模型范围</i>${esc(k.scopeLabel)}</span><span><i>来源范围</i>${int(src.sites || 0)} 站点 / ${int(src.accounts || 0)} 账号 / ${int(src.tokens || 0)} 上游 Key</span></div>
      <div class="ak-result"><span class="tag ${k.invertedPairs ? 'danger' : k.verifiedPairs ? 'ok' : ''}">${k.invertedPairs ? `倒挂 ${int(k.invertedPairs)} 组` : k.verifiedPairs ? '未发现倒挂' : '本窗口未核验'}</span>${zero}<span class="ak-counts">已核验 <b>${int(k.verifiedPairs)}</b> 组${k.unverifiedPairs ? ` · 无对账样本 <b>${int(k.unverifiedPairs)}</b> 组` : ''}${k.verifiedPairs ? ` · 窗口测算毛利 <b class="${Number(k.modeledMarginUsd) < 0 ? 'danger' : 'ok'}">${dSignedMoney(k.modeledMarginUsd)}</b>` : ''}</span></div>
    </div>
  </div>`;
}

function auxPaintDownRows() {
  const root = $('#downstreamPanel');
  if (!root) return;
  const wd = dWin(AUX.win), all = wd.pairs, q = AUX.downQuery.toLowerCase();
  const counts = {
    all: all.length,
    inverted: all.filter((p) => p.inverted).length,
    clear: all.filter((p) => p.evidence === 'priced' && !p.inverted).length,
    unverified: all.filter((p) => p.evidence === 'none').length,
  };
  const chips = $('#downFilters');
  if (chips) chips.innerHTML = DOWN_FILTERS.map(([key, label]) => `<button class="chip ${AUX.downFilter === key ? 'is-active' : ''}" type="button" data-dfilter="${key}">${label} ${int(counts[key])}</button>`).join('');
  const rows = all.filter((p) => {
    if (AUX.downFilter === 'inverted' && !p.inverted) return false;
    if (AUX.downFilter === 'clear' && !(p.evidence === 'priced' && !p.inverted)) return false;
    if (AUX.downFilter === 'unverified' && p.evidence !== 'none') return false;
    if (!q) return true;
    const hay = `${p.upstream.siteName} ${p.upstream.accountName} ${p.upstream.tokenName} ${p.upstream.tokenId} ${p.downstream.name} ${p.eligibleModels.join(' ')} ${p.inverted ? '倒挂' : ''}`.toLowerCase();
    return q.split(/\s+/).filter(Boolean).every((part) => hay.includes(part));
  });
  const tbody = $('#downRows');
  if (!tbody) return;
  tbody.innerHTML = rows.length ? rows.map((p) => {
    const verified = p.evidence === 'priced';
    const headroomCls = p.zeroHeadroom ? 'danger' : verified ? 'ok' : 'muted';
    let maxCell = '<span class="dash">—</span><span class="sub">无已对账报价</span>';
    if (verified) {
      const wmax = p.maxWeightedEquivalent !== null && p.maxWeightedEquivalent !== undefined ? ` · 加权最高 <b>${mult(p.maxWeightedEquivalent)}×</b>` : '';
      maxCell = `<div class="d-eq"><b>${mult(p.maxEquivalent)}×</b><span class="d-eq-sub">${esc(p.maxEquivalentModel)} · ${CLASS_LABEL[p.maxEquivalentClass] || esc(p.maxEquivalentClass || '')}</span></div><span class="sub">当前档最高${wmax}</span>`;
    }
    const headroomCell = `<div class="d-headroom ${headroomCls}">${dHeadroomText(p)}</div><span class="sub">${p.zeroHeadroom ? (verified ? '等效已触及下游上限' : '名义倍率已等于上限，无缓冲') : verified ? '最低安全垫 · 相对标准价' : '名义安全垫 · 未计牌价溢价'}</span>`;
    let marginCell = '<span class="dash">—</span><span class="sub">无对账样本</span>';
    if (verified && p.modeledMarginUsd !== null) {
      const mp = p.modeledMarginPct !== null ? ` · ${Number(p.modeledMarginPct).toFixed(1)}%` : '';
      marginCell = `<div class="d-margin ${Number(p.modeledMarginUsd) < 0 ? 'danger' : 'ok'}">${dSignedMoney(p.modeledMarginUsd)}</div><span class="sub">收 ${costMoney(p.downstreamRevenueUsd)} / 成本 ${costMoney(p.actualCostUsd)}${mp}</span>`;
    }
    return `<tr class="clickable ${p.inverted ? 'is-inverted' : ''}" data-pair="${esc(p.id)}" tabindex="0">
      <td><div class="d-up"><strong>${esc(p.upstream.siteName)} · ${esc(p.upstream.tokenName)}</strong><small>${esc(p.upstream.accountName)} · 上游 Key #${p.upstream.tokenId}</small></div></td>
      <td><span class="d-rate">× ${esc(p.upstream.rate)}</span><span class="sub">有效倍率 · ${esc(p.upstream.rateSource)}</span></td>
      <td><div class="d-down"><span class="d-key-chip">→ ${esc(p.downstream.name)}</span></div><span class="sub">上限 ×${esc(p.downstream.maxRate)} · 标准价计费</span></td>
      <td><span class="d-verified ${verified ? '' : 'missing'}">${verified ? `${int(p.pricedModels.length)} / ${int(p.eligibleModels.length)}` : `0 / ${int(p.eligibleModels.length)}`}</span><span class="sub">${p.trafficRows ? `已对账 ${int(p.trafficRows)} 行` : '窗口无已对账行'}</span></td>
      <td class="d-eq-cell">${maxCell}</td>
      <td>${headroomCell}</td>
      <td>${marginCell}</td>
      <td class="d-verdict">${dPairVerdictHtml(p)}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="8" class="empty-row">${all.length ? '没有符合当前筛选或搜索条件的主键映射。' : '当前窗口没有可判定的下游映射。'}</td></tr>`;
  const count = $('#downCount');
  if (count) count.textContent = `显示 ${int(rows.length)} / ${int(all.length)} 组映射`;
}

function auxRenderDownstream(win) {
  const root = $('#downstreamPanel');
  if (!root) return;
  const wd = dWin(win), s = wd.summary, w = SNAP.windows[win];
  const inverted = s.invertedPairs > 0;
  const zeroUnverified = wd.pairs.filter((p) => p.zeroHeadroom && p.evidence !== 'priced').length;
  const ex = s.excludedByReason || {};
  const excludedText = Object.entries(ex).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${DOWN_REASON_SHORT[k] || k} ${int(v)}`).join(' · ');
  const verdictSub = inverted
    ? `当前档倒挂 <b>${int(s.invertedPairs)}</b> 组 / <b>${int(s.invertedClasses)}</b> 个价类；加权口径另有 <b>${int(s.weightedInvertedClasses)}</b> 个价类高于下游计费。`
    : s.verifiedPairs > 0
      ? `已核验 <b>${int(s.verifiedPairs)}</b> 组映射、<b>${int(s.comparableClasses)}</b> 个可比价类，当前档与加权口径均未出现倒挂。另有 <b>${int(s.unverifiedPairs)}</b> 组没有已对账报价，未计为通过。`
      : `当前窗口没有已对账报价，<b>${int(s.unverifiedPairs)}</b> 组可用映射全部未核验；未核验不等于通过，也不等于倒挂。`;
  root.innerHTML = `<div class="aux-hero card">
    <div class="aux-hero-main">
      <div class="eyebrow">下游 Key 倒挂 · ${esc(w.label)} · ${esc(w.start)} 至 ${esc(w.end)}</div>
      <h2>${dPairHeadline(win)}</h2>
      <p>${verdictSub}</p>
      <div class="aux-formula"><span>下游计费：<b>官方标准价 S × 下游 Key 倍率上限 r_d</b></span><span>上游成本：<b>上游牌价 P × 上游有效倍率 r_u</b></span><span>判据：<b>E_u = (P × r_u) ÷ S &gt; r_d 即倒挂</b></span></div>
    </div>
    <div class="aux-kpis">
      <div class="aux-kpi"><span>可用映射</span><b>${int(s.pairs)}<small>组</small></b><em>${int(s.eligibleUpstreamKeys)} 个上游 Key → ${int(s.downstreamKeysTotal)} 个下游 Key</em></div>
      <div class="aux-kpi"><span>已核验</span><b>${int(s.verifiedPairs)}<small>组</small></b><em>${int(s.comparableClasses)} 个可比价类 · ${int(s.trafficRows)} 行已对账</em></div>
      <div class="aux-kpi ${inverted ? 'is-danger' : ''}"><span>确认倒挂</span><b class="${inverted ? 'danger' : 'ok'}">${int(s.invertedPairs)}<small>组</small></b><em>当前档 ${int(s.invertedClasses)} 价类 · 加权 ${int(s.weightedInvertedClasses)} 价类</em></div>
      <div class="aux-kpi"><span>无对账样本</span><b class="${s.unverifiedPairs ? 'warn' : ''}">${int(s.unverifiedPairs)}<small>组</small></b><em>${zeroUnverified ? `其中 ${int(zeroUnverified)} 组零安全垫` : '不计为通过，也不计为倒挂'}</em></div>
    </div>
  </div>
  <div class="aux-keys">${wd.keys.map((k) => auxKeyCardHtml(win, k)).join('')}</div>
  <section class="card aux-table-card" aria-label="上游 Key 到下游 Key 的倒挂核对">
    <div class="aux-table-head">
      <div><h3>上游 Key → 可用下游 Key <span class="count" id="downCount">${int(wd.pairs.length)} 组映射</span></h3><p>可用性由下游 Key 的来源范围、模型范围、倍率上限与已启用路由共同决定；一行是一组「上游 Key × 下游 Key」。</p></div>
      <div class="aux-tools"><div class="chips" id="downFilters" role="group" aria-label="映射状态筛选"></div><label class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input class="input" id="downSearch" type="search" value="${esc(AUX.downQuery)}" placeholder="搜索上游 Key / 下游 Key / 模型" aria-label="搜索下游倒挂映射"></label></div>
    </div>
    <div class="table-wrap"><table class="data-table down-table">
      <thead><tr><th>上游 Key · 站点 / 账号</th><th>有效倍率</th><th>可用下游 Key · 计费</th><th>已核验模型 / 已对账</th><th>最高上游等效 · 折后 ÷ 标准</th><th>安全垫 · 下游上限 − 最高等效</th><th>窗口测算毛利 · 收 − 成本</th><th>结论</th></tr></thead>
      <tbody id="downRows"></tbody>
    </table></div>
    <div class="aux-foot"><span><b>其余 ${int(s.excludedUpstreamKeys)} 个上游 Key</b> 不满足任一可用下游 Key：${esc(excludedText)}（按主因各计一次）。</span><span>下游计费默认按官方标准价 × 倍率上限；实际售价低于上限时安全垫更薄。窗口毛利为模型测算，不是下游真实账单。</span></div>
  </section>`;
  root.onclick = (e) => {
    const f = e.target.closest('[data-dfilter]');
    if (f) { AUX.downFilter = f.dataset.dfilter; auxPaintDownRows(); return; }
    const row = e.target.closest('#downRows tr[data-pair]');
    if (row) auxOpenPair(row.dataset.pair);
  };
  root.oninput = (e) => {
    if (e.target.id === 'downSearch') { AUX.downQuery = e.target.value.trim(); auxPaintDownRows(); }
  };
  root.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('#downRows tr[data-pair]')) auxOpenPair(e.target.dataset.pair);
  };
  auxPaintDownRows();
}

function auxOpenPair(pairId) {
  const win = AUX.win, wd = dWin(win), pair = dPairById(win, pairId);
  if (!pair) return;
  const w = SNAP.windows[win], k = dKey(pair.downstreamKeyId);
  const verified = pair.evidence === 'priced';
  const clsOrder = { input: 0, output: 1, cacheRead: 2, cacheCreation: 3 };
  const classes = [...pair.classes].sort((a, b) => a.model.localeCompare(b.model) || clsOrder[a.class] - clsOrder[b.class]);
  let html = `<div class="drawer-head"><div><h3>${esc(pair.upstream.siteName)} · ${esc(pair.upstream.tokenName)} → ${esc(pair.downstream.name)}</h3><p>上游 Key #${pair.upstreamTokenId} × 下游 Key #${pair.downstreamKeyId} · ${esc(w.label)}窗口 · 下游 Key 倒挂核对</p></div><button class="drawer-close" type="button" data-close aria-label="关闭">×</button></div><div class="drawer-body">`;
  html += `<div class="dp-top"><div class="dp-side"><span>上游 Key</span><strong>${esc(pair.upstream.siteName)} / ${esc(pair.upstream.accountName)} / ${esc(pair.upstream.tokenName)}</strong><small>有效倍率 ×${esc(pair.upstream.rate)} · ${esc(pair.upstream.rateSource)} · ${pair.eligibleModels.length} 个可用模型</small></div><div class="dp-arrow">→</div><div class="dp-side"><span>下游 Key · 默认标准计费</span><strong>${esc(pair.downstream.name)} <em>× ${esc(pair.downstream.maxRate)}</em></strong><small>${esc(pair.downstream.billingLabel)} · ${esc(k?.scopeLabel || '')} · ${int(k?.visibleModelCount || 0)} 个可见模型</small></div><div class="dp-verdict">${dPairVerdictHtml(pair)}</div></div>`;
  if (!verified) {
    html += `${dUnverifiedNote(pair)}<div class="drawer-section"><h4 class="drawer-section-title">这组映射为什么可用</h4><div class="metric-grid"><div class="metric-row"><span>来源范围</span><b>${esc(pair.upstream.siteName)} / ${esc(pair.upstream.accountName)} 在 ${esc(pair.downstream.name)} 授权内</b></div><div class="metric-row"><span>模型范围</span><b>${esc(k?.scopeLabel || '—')}</b></div><div class="metric-row"><span>倍率窗口</span><b>×${esc(pair.upstream.rate)} ≤ 上限 ×${esc(pair.downstream.maxRate)}</b></div><div class="metric-row"><span>已启用渠道</span><b>${pair.eligibleModels.length} 个可见模型有启用来源</b></div></div></div>`;
  } else {
    const rowsHtml = classes.map((c) => {
      const curInverted = c.status === 'inverted';
      const wInverted = c.weightedStatus === 'inverted';
      const eqHtml = c.equivalentMultiplier !== null && c.equivalentMultiplier !== undefined
        ? `<div class="dp-eq"><b>${mult(c.equivalentMultiplier)}×</b><span>${money(c.discountedCurrent)} ÷ ${money(c.standardPrice)}</span></div><span class="sub">加权等效 <b>${c.weightedEquivalentMultiplier !== null && c.weightedEquivalentMultiplier !== undefined ? mult(c.weightedEquivalentMultiplier) + '×' : '—'}</b></span>`
        : `<div class="dp-eq"><b class="dash">—</b></div><span class="sub">${esc(dPairReason(c.reason))}</span>`;
      let rateHtml = '<span class="dash">—</span>';
      let marginHtml = '<span class="dash">—</span>';
      if (c.status !== 'unavailable') {
        rateHtml = `<div class="dp-rate">×${esc(c.downstreamBillingRate)}</div><span class="sub">${money(c.standardPrice)} × ${esc(c.downstreamBillingRate)} = <b>${money(c.downstreamRevenuePerMillion)}</b>/M</span>`;
        marginHtml = `<div class="dp-margin ${curInverted ? 'danger' : 'ok'}">${dSigned(c.marginMultiplier)}</div><span class="sub">${dSignedMoney(c.marginPerMillion)}/M${c.weightedMarginMultiplier !== null && c.weightedMarginMultiplier !== undefined ? ` · 加权 ${dSigned(c.weightedMarginMultiplier)}` : ''}</span>`;
      } else if (c.standardPrice !== null) {
        rateHtml = `<div class="dp-rate">×${esc(c.downstreamBillingRate)}</div><span class="sub">${money(c.standardPrice)} × ${esc(c.downstreamBillingRate)} = <b>${money(c.downstreamRevenuePerMillion)}</b>/M</span>`;
      }
      return `<tr class="${curInverted || wInverted ? 'is-inverted' : ''}"><td><div class="dp-model"><strong>${esc(c.model)}</strong><span class="tag">${CLASS_LABEL[c.class] || esc(c.class)}</span></div></td><td>${eqHtml}</td><td>${rateHtml}</td><td>${marginHtml}</td><td><span class="tag ${dClassTag(c.status)}">${curInverted ? '倒挂' : c.status === 'unavailable' ? '不可比' : dClassLabel(c.status)}</span>${wInverted ? '<span class="tag danger" style="margin-left:3px">加权倒挂</span>' : c.weightedStatus !== 'unavailable' && c.weightedStatus !== 'below' ? `<span class="sub">加权 ${dClassLabel(c.weightedStatus)}</span>` : ''}</td></tr>`;
    }).join('');
    html += `<div class="drawer-section"><h4 class="drawer-section-title">模型 × 价类逐项核对 <small>当前档与加权口径分别比较下游计费倍率 ×${esc(pair.downstream.maxRate)}</small></h4><div class="table-wrap"><table class="data-table dp-table"><thead><tr><th>模型 · 价类</th><th>上游折后 ÷ 标准 = 等效</th><th>下游计费 · 标准 × 上限</th><th>价差 / 安全垫</th><th>状态</th></tr></thead><tbody>${rowsHtml}</tbody></table></div><p class="expand-note">等效倍率 = 上游折后实付 ÷ 官方标准价；倒挂 = 等效倍率 &gt; 下游计费倍率 ×${esc(pair.downstream.maxRate)}。安全垫按每百万 Token 计；加权口径使用窗口实际 Token 结构，逐行实际上游支出仍以实报为准。</p></div>`;
    html += `<div class="drawer-section"><h4 class="drawer-section-title">窗口测算：下游按标准价计费能收多少</h4><div class="dp-pnl"><div><span>已对账行</span><b>${int(pair.trafficRows)}</b></div><div><span>上游实报成本</span><b>${costMoney(pair.actualCostUsd)}</b></div><div><span>下游模型收入</span><b>${costMoney(pair.downstreamRevenueUsd)}</b></div><div><span>模型毛利</span><b class="${Number(pair.modeledMarginUsd) < 0 ? 'danger' : 'ok'}">${dSignedMoney(pair.modeledMarginUsd)}${pair.modeledMarginPct !== null ? ` <small>${Number(pair.modeledMarginPct).toFixed(1)}%</small>` : ''}</b></div></div><p class="expand-note">模型收入 = 实际各类 Token × 官方标准价 × 下游 Key 倍率上限 ×${esc(pair.downstream.maxRate)}；上游成本取已对账实报。这是按默认标准计费口径测算的毛利，不是下游真实收款账单。</p></div>`;
  }
  const unpriced = pair.unpricedModels || [];
  if (unpriced.length) html += `<div class="drawer-section"><h4 class="drawer-section-title">无对账样本的可用模型 <small>不计为通过，也不计为倒挂</small></h4><div class="dp-unpriced">${unpriced.map((m) => `<span class="tag">${esc(m)}</span>`).join('')}</div></div>`;
  html += `<div class="drawer-section"><h4 class="drawer-section-title">口径与边界</h4><div class="notice-box">下游 Key 没有单独的售价字段时，默认按<b>官方标准价 × 倍率上限</b>计费；倍率上限是可收的最高倍率，实际售价更低时安全垫更薄。映射只表示“配置上可用”，不代表窗口内每条流量都走该上游 Key；未配置独立下游售价，未核验组不补 0。</div></div></div>`;
  openDrawer('dDrawer', html);
}

/* ───────────── 逐行明细 tab ───────────── */
function auxPaintRecords() {
  const root = $('#recordsPanel');
  if (!root) return;
  const base = windowRecords(AUX.win);
  const counts = Object.fromEntries(RECORD_FILTERS.map(([key]) => [key, base.filter((r) => recordPassesFilter(r, key)).length]));
  const chips = $('#auxRecFilters');
  if (chips) chips.innerHTML = RECORD_FILTERS.map(([key, label]) => `<button class="chip ${AUX.recFilter === key ? 'is-active' : ''}" type="button" data-arf="${key}">${label} ${int(counts[key])}</button>`).join('');
  const filtered = base.filter((r) => recordPassesFilter(r, AUX.recFilter) && recordPassesQuery(r, AUX.recQuery));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  AUX.recPage = Math.min(Math.max(1, AUX.recPage), pages);
  const start = (AUX.recPage - 1) * PAGE_SIZE;
  const items = filtered.slice(start, start + PAGE_SIZE);
  const tbody = $('#auxRecRows');
  if (tbody) tbody.innerHTML = recordRowsHtml(items, base.length);
  const summary = $('#auxRecSummary');
  if (summary) summary.textContent = filtered.length ? `显示第 ${int(start + 1)}–${int(Math.min(start + PAGE_SIZE, filtered.length))} 条 / 共 ${int(filtered.length)} 条${filtered.length !== base.length ? `（窗口内共 ${int(base.length)} 条）` : ''}` : `共 0 条 · 当前窗口已对账 ${int(base.length)} 条`;
  const info = $('#auxRecPageInfo');
  if (info) info.textContent = `第 ${AUX.recPage} / ${pages} 页`;
  const prev = $('#auxRecPrev'), next = $('#auxRecNext');
  if (prev) prev.disabled = AUX.recPage <= 1;
  if (next) next.disabled = AUX.recPage >= pages;
}

function auxRenderRecords(win) {
  const root = $('#recordsPanel');
  if (!root) return;
  const base = windowRecords(win), w = SNAP.windows[win];
  root.innerHTML = `<section class="card aux-rec-card" aria-label="逐行明细">
    <div class="aux-rec-head">
      <div class="title-wrap"><h2 class="card-title">逐行明细</h2><span>已对账 <b id="auxRecCount">${int(base.length)}</b> 条 · 点行查看单次计价、上游实付与下游 Key</span></div>
      <div class="tools">
        <label class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input class="input" id="auxRecSearch" type="search" value="${esc(AUX.recQuery)}" placeholder="搜索请求 ID / 模型 / 上游 / 下游 Key" aria-label="搜索逐行明细"></label>
        <div class="chips" id="auxRecFilters" role="group" aria-label="明细筛选"></div>
      </div>
    </div>
    <div class="table-wrap"><table class="data-table aux-rec-table">
      <thead><tr><th>上游时间</th><th>请求</th><th>模型 / 上游 Key</th><th>下游 Key</th><th>输入牌价</th><th>输出牌价</th><th>倍率</th><th>上游实报 USD</th><th>标牌费用 USD</th><th>校验</th><th>服务档</th></tr></thead>
      <tbody id="auxRecRows"></tbody>
    </table></div>
    <div class="table-foot"><span id="auxRecSummary"></span><div class="pager"><button class="btn" id="auxRecPrev" type="button">上一页</button><span class="page-info" id="auxRecPageInfo"></span><button class="btn" id="auxRecNext" type="button">下一页</button></div></div>
    <div class="aux-rec-foot"><span>数据快照 ${esc(SNAP.meta.snapshotAt.replace('T', ' ').slice(0, 19))}（${esc(SNAP.meta.timeZone)}）· ${esc(w.label)}窗口 · 仅列出已对账行</span><span>上游实报取自上游 usage，不由牌价反推；加权实付为派生指标</span></div>
  </section>`;
  root.onclick = (e) => {
    const f = e.target.closest('[data-arf]');
    if (f) { AUX.recFilter = f.dataset.arf; AUX.recPage = 1; auxPaintRecords(); return; }
    if (e.target.closest('#auxRecPrev')) { AUX.recPage = Math.max(1, AUX.recPage - 1); auxPaintRecords(); return; }
    if (e.target.closest('#auxRecNext')) { AUX.recPage += 1; auxPaintRecords(); return; }
    const row = e.target.closest('#auxRecRows tr[data-req]');
    if (row) openDrawer('dDrawer', recordDrawerHtml(row.dataset.req));
  };
  root.oninput = (e) => {
    if (e.target.id === 'auxRecSearch') { AUX.recQuery = e.target.value.trim(); AUX.recPage = 1; auxPaintRecords(); }
  };
  root.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('#auxRecRows tr[data-req]')) openDrawer('dDrawer', recordDrawerHtml(e.target.dataset.req));
  };
  auxPaintRecords();
}

/* ───────────── top-level tabs / window sync ───────────── */
function auxShowTab(name) {
  if (!['primary', 'downstream', 'records', 'anchor', 'quotes', 'secondary'].includes(name)) return;
  const buttons = $$('.page-tabs [data-ptab]');
  if (!buttons.some((b) => b.dataset.ptab === name)) return;
  buttons.forEach((b) => { const on = b.dataset.ptab === name; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
  $$('.tab-scope > .tab-panel').forEach((p) => { p.hidden = p.dataset.ppanel !== name; });
  AUX.tab = name;
  if (name === 'downstream') auxRenderDownstream(AUX.win);
  if (name === 'records') auxRenderRecords(AUX.win);
  window.scrollTo(0, 0);
}

function auxRender(win) {
  const changed = AUX.win !== win;
  AUX.win = win;
  if (changed || AUX.recWin !== win) {
    AUX.recWin = win; AUX.downFilter = 'all'; AUX.downQuery = ''; AUX.recFilter = 'all'; AUX.recQuery = ''; AUX.recPage = 1;
  }
  const wd = dWin(win), s = wd.summary;
  $$('[data-down-badge]').forEach((el) => {
    el.textContent = s.invertedPairs > 0 ? `倒挂 ${int(s.invertedPairs)} 对` : s.verifiedPairs > 0 ? '0 倒挂' : '未核验';
    el.classList.toggle('danger', s.invertedPairs > 0);
    el.classList.toggle('muted-badge', s.invertedPairs === 0 && s.verifiedPairs === 0);
  });
  $$('[data-rec-badge]').forEach((el) => { el.textContent = int(windowRecords(win).length); });
  auxRenderDownstream(win);
  auxRenderRecords(win);
}

function auxBoot() {
  if (!$('#dDrawer')) {
    document.body.insertAdjacentHTML('beforeend', '<div class="overlay-root" id="dDrawer" hidden><div class="overlay-mask" data-close></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="下游 Key 倒挂与逐行明细"></aside></div>');
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { if (e.target.closest('#dDrawer')) { closeDrawer('dDrawer'); return; } }
    const tab = e.target.closest('.page-tabs [data-ptab]');
    if (tab) { auxShowTab(tab.dataset.ptab); return; }
    const goto = e.target.closest('[data-goto-tab]');
    if (goto) { auxShowTab(goto.dataset.gotoTab); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer('dDrawer');
  });
  window.addEventListener('hashchange', () => {
    const hash = location.hash.replace('#', '');
    if (['downstream', 'records'].includes(hash)) auxShowTab(hash);
  });
  const initialHash = location.hash.replace('#', '');
  if (['downstream', 'records'].includes(initialHash)) auxShowTab(initialHash);
}

auxBoot();

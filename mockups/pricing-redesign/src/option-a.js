/* A · 核查总览 */
const aState = { win: 'd7', quoteFilter: 'all', quoteQuery: '' };
const aReport = () => SNAP.windows[aState.win];
const aDerived = () => SNAP.derived.windows[aState.win];

function aRenderHead() {
  const w = aReport(), t = w.totals;
  $$('#aPeriod button').forEach((b) => { const on = b.dataset.win === aState.win; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
  const status = $('#topStatus');
  if (!t.rows) { status.className = 'top-status'; status.textContent = '窗口内暂无账单'; }
  else if (t.pending > 0) { status.className = 'top-status warn'; status.textContent = `覆盖 ${pct(t.matched, t.rows)}% · 待补账`; }
  else { status.className = 'top-status ok'; status.textContent = `已对账 ${pct(t.matched, t.rows)}%`; }
}
function aRenderOverview() {
  const w = aReport(), t = w.totals;
  const moves = t.raises + t.lowers;
  const side = $('#aVerdictSide');
  side.classList.toggle('has-alert', moves > 0 || t.raises > 0);
  $('#aVerdictScope').textContent = `${w.label} · 核查结论`;
  let title = '未发现确认调价';
  if (!t.rows) title = '窗口内暂无账单记录';
  else if (!t.matched) title = '暂无已对账行，无法判断';
  else if (moves > 0) title = `发现 ${int(moves)} 项确认调价`;
  $('#aVerdictTitle').textContent = title;
  let sub = '';
  if (!t.rows) sub = '请切换统计窗口，或等待上游账单入账后再查看。';
  else if (!t.matched) sub = `窗口内有 ${int(t.rows)} 条记录，但都还没有完成对账；待补账补齐前不对价格下结论。`;
  else if (moves > 0) sub = `已对账 ${int(t.matched)} 行中，涨价 ${int(t.raises)} 项、降价 ${int(t.lowers)} 项；多档与倍率变动不计入调价。`;
  else if (t.pending > 0) sub = `已对账 <b>${int(t.matched)} 行</b>中没有单价被更高或更低的新价接管；但覆盖率仅 <b>${pct(t.matched, t.rows)}%</b>，结论只代表已入账部分。`;
  else sub = `已对账 <b>${int(t.matched)} 行</b>中没有单价被新价接管，当前窗口账单已全部覆盖。`;
  $('#aVerdictSub').innerHTML = sub;
  const flaggedRows = w.upstreams.filter((u) => flaggedClasses(u).length > 0).length;
  const dualModels = new Set(w.upstreams.filter((u) => w.upstreams.filter((x) => x.model === u.model).length > 1).map((u) => u.model)).size;
  const dw = dWin(aState.win).summary;
  const zeroUnverified = dWin(aState.win).pairs.filter((p) => p.zeroHeadroom && p.evidence !== 'priced').length;
  const metrics = [
    ['已对账', int(t.matched), t.rows ? `占 ${int(t.rows)} 行 · ${pct(t.matched, t.rows)}%` : '暂无记录', false],
    ['待补账', int(t.pending), t.rows ? `占全部记录 ${pct(t.pending, t.rows)}%` : '暂无记录', t.pending > 0],
    ['下游倒挂', `${int(dw.invertedPairs)} 对`, dw.verifiedPairs ? `${int(dw.verifiedPairs)} 组已核验 · ${int(dw.unverifiedPairs)} 组无样本${zeroUnverified ? ` · ${zeroUnverified} 组零安全垫` : ''}` : `${int(dw.unverifiedPairs)} 组映射未核验`, dw.invertedPairs > 0],
    ['多档价类', int(t.multiLevel), t.multiLevel ? `来自 ${flaggedRows} 条上游的报价` : '没有多档或并行档位', t.multiLevel > 0],
    ['高于同侪', int(t.abovePeers), dualModels ? `${dualModels} 个模型有同侪基准` : '暂无同价模型可比', t.abovePeers > 0],
  ];
  $('#aMetrics').innerHTML = metrics.map(([label, value, note, hot]) => `<div class="ov-metric"><div class="ov-label">${label}</div><div class="ov-value ${hot ? 'hot' : ''}">${value}</div><div class="ov-sub">${note}</div></div>`).join('');
}

/* 下游 Key 倒挂摘要：下游默认按标准价 × 倍率上限计费；不把无对账样本算作通过。 */
function aRenderDownstreamBrief() {
  const box = $('#aDownstreamBrief');
  if (!box) return;
  const w = aReport(), wd = dWin(aState.win), s = wd.summary;
  const verified = wd.pairs.filter((p) => p.evidence === 'priced');
  const cards = wd.keys.map((k) => {
    const kp = verified.filter((p) => p.downstreamKeyId === k.id);
    const worst = kp.filter((p) => p.worstEquivalent !== null).sort((a, b) => Number(b.worstEquivalent) - Number(a.worstEquivalent))[0] || null;
    const zero = kp.filter((p) => p.zeroHeadroom).length;
    const zeroUnv = wd.pairs.filter((p) => p.downstreamKeyId === k.id && p.zeroHeadroom && p.evidence !== 'priced').length;
    let verdict = `<span class="tag">本窗口未核验</span>`;
    if (k.invertedPairs > 0) verdict = `<span class="tag danger"><i></i>倒挂 ${int(k.invertedPairs)} 组</span>`;
    else if (k.verifiedPairs > 0) verdict = `<span class="tag ok"><i></i>未发现倒挂</span>`;
    const zeroTag = (zero + zeroUnv) ? `<span class="tag warn">零安全垫 ${int(zero + zeroUnv)} 组</span>` : '';
    const maxEq = worst ? `<span>已核验最高等效 <b>${mult(worst.worstEquivalent)}×</b></span><span>最低安全垫 <b>${dSigned(worst.minHeadroom)}</b></span>` : '<span>窗口内无已对账报价，只列名义安全垫</span>';
    return `<div class="db-key ${k.invertedPairs ? 'has-danger' : ''}">
      <div class="db-key-head"><div class="db-key-name"><strong>${esc(k.name)}</strong><span class="tag">倍率上限 ×${esc(k.maxRate)}</span><span class="db-billing">默认标准计费 · 标准价 × ${esc(k.maxRate)}</span></div><div class="db-key-verdict">${verdict}${zeroTag}</div></div>
      <div class="db-key-facts"><span>可用上游 Key <b>${int(k.eligibleTokenIds.length)}</b></span><span>已核验 <b>${int(k.verifiedPairs)}</b> 组</span><span>无对账样本 <b>${int(k.unverifiedPairs)}</b> 组</span><span>窗口测算毛利 <b class="${k.modeledMarginUsd !== null && Number(k.modeledMarginUsd) < 0 ? 'danger' : 'ok'}">${k.modeledMarginUsd !== null ? dSignedMoney(k.modeledMarginUsd) : '—'}</b></span></div>
      <div class="db-key-eq">${maxEq}${worst ? `<span>窗口合计：上游成本 ${costMoney(k.actualCostUsd)} · 下游模型收入 ${costMoney(k.downstreamRevenueUsd)}</span>` : ''}</div>
    </div>`;
  }).join('');
  box.innerHTML = `<div class="card-head"><div><h2 class="card-title section-title">下游 Key 倒挂 <span class="count ${s.invertedPairs ? 'danger' : ''}" style="${s.invertedPairs ? 'color:var(--danger);background:var(--danger-bg)' : ''}">${s.invertedPairs ? `倒挂 ${int(s.invertedPairs)} 组` : s.verifiedPairs ? '未发现倒挂' : '未核验'}</span></h2><p class="card-sub">下游计费默认按 <b>官方标准价 × 下游 Key 倍率上限</b>；上游折后等效倍率高于下游计费倍率即为倒挂。可用映射 <b>${int(s.pairs)}</b> 组：已核验 <b>${int(s.verifiedPairs)}</b> 组，无对账样本 <b>${int(s.unverifiedPairs)}</b> 组。</p></div><button class="link-btn" type="button" data-goto-tab="downstream">查看 ${int(s.pairs)} 组上游 → 下游映射 →</button></div><div class="db-grid">${cards}</div>
    <div class="db-foot"><span>当前窗口 ${int(s.trafficRows)} 行已对账全部归属到可用映射；${s.verifiedPairs ? `按默认标准计费测算：下游模型收入 ${costMoney(s.downstreamRevenueUsd)} − 上游实报 ${costMoney(s.actualCostUsd)} = 毛利 <b class="ok">${dSignedMoney(s.modeledMarginUsd)}</b>（${s.modeledMarginPct !== null ? Number(s.modeledMarginPct).toFixed(1) + '%' : '—'}）。` : '窗口内没有已对账报价，不能给毛利或倒挂结论。'}</span><span>${s.unverifiedPairs ? `${int(s.unverifiedPairs)} 组无对账样本不计为通过；零安全垫组需等报价入账后重点复核。` : '全部可用映射均已核验。'}</span></div>`;
}
function aDirectionTag(dir) {
  const cls = dir === 'mixed' || dir === 'up' ? 'warn' : (dir === 'tiered' || dir === 'down') ? 'info' : '';
  return `<span class="tag ${cls}">${DIR_LABEL[dir] ?? esc(dir)}</span>`;
}
function aRenderAttention() {
  const w = aReport(), dd = aDerived();
  const flaggedRows = w.upstreams.filter((u) => flaggedClasses(u).length > 0);
  const flaggedClassesCount = w.upstreams.reduce((n, u) => n + flaggedClasses(u).length, 0);
  $('#aAttentionCount').textContent = flaggedClassesCount ? `${flaggedRows.length} 条上游 · ${flaggedClassesCount} 个价类` : '0 项';
  const box = $('#aAttention');
  if (!flaggedRows.length) {
    box.innerHTML = `<div class="attention-empty"><span class="quiet-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.2 4.2L19 6.6"/></svg></span><div><strong>本窗口没有需要关注的报价</strong><span>${w.upstreams.length ? '没有高于同侪、多价并存或并行档位信号。' : '当前窗口尚无已对账链路。'}</span></div></div>`;
    return;
  }
  box.innerHTML = flaggedRows.map((u, index) => {
    const cost = dd.keys[laneKeyOf(u)] || { actualUsd: '0', listedUsd: '0' };
    const flags = (u.flags || []).map((f) => `<span class="tag ${(f === 'tiered') ? 'info' : 'warn'}">${FLAG_LABEL[f] ?? esc(f)}</span>`).join('');
    const issues = CLASSES.filter((cls) => ALERT_DIRS.has(u[cls].direction)).map((cls) => {
      const c = u[cls];
      const tiers = tiersOf(aState.win, u, cls);
      const bar = tiers.map((t, i) => `<i class="t${i}" style="width:${t.tokenShare.toFixed(2)}%"></i>`).join('');
      const legend = tiers.map((t) => `<span><b>${money(t.price)}</b> ${shareText(t.tokenShare)}% · ${int(t.rows)}行</span>`).join('');
      return `<button class="issue-card" type="button" data-open-model="${esc(u.model)}"><div class="issue-head"><strong>${CLASS_LABEL[cls]}</strong>${aDirectionTag(u[cls].direction)}</div><div class="issue-price"><span class="now">当前 ${money(c.current)}</span><span class="base">基线 <b>${money(c.baseline)}</b></span></div><div class="issue-tier"><div class="bar-stack">${bar}</div><div class="tier-legend">${legend}</div></div></button>`;
    }).join('');
    return `<div class="attention-target" data-open-model="${esc(u.model)}" tabindex="0" role="button" aria-label="查看 ${esc(u.model)} 价格档案"><span class="warn-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.8 19h18.4z"/><path d="M12 9v4.5M12 16.5v.2"/></svg></span><div class="attention-main"><div class="attention-line"><strong class="model">${esc(u.model)}</strong><span class="muted">/</span><strong>${esc(u.siteName)} · ${esc(u.tokenName)}</strong>${flags}</div><div class="attention-sub">倍率 <b>× ${esc(rateOf(u))}</b> · <b>${int(u.rows)}</b> 行已对账 · 上游实报 <b>${costMoney(cost.actualUsd)}</b> / 倍率前标牌 <b>${costMoney(cost.listedUsd)}</b></div></div><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8f87a6" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg></div><div class="issue-grid">${issues}</div>`;
  }).join('') + `<div class="attention-foot"><span>多价并存与并行档位只列出，不计入涨价；点击任一价类查看完整档位与同侪对照。</span><button class="link-btn" type="button" data-open-model="${esc(flaggedRows[0].model)}">查看完整档案 →</button></div>`;
}
function aRenderLimits() {
  const w = aReport(), t = w.totals;
  const dualModels = [...new Set(w.upstreams.map((u) => u.model))].filter((m) => w.upstreams.filter((x) => x.model === m).length > 1);
  const singleModels = [...new Set(w.upstreams.map((u) => u.model))].filter((m) => w.upstreams.filter((x) => x.model === m).length === 1);
  const configured = w.upstreams.filter((u) => u.configured).length;
  const rows = [
    ['warn', 'alert', `对账覆盖 ${pct(t.matched, t.rows)}%`, t.pending > 0 ? '待补账' : '已全部对账', t.pending > 0 ? `已对账 <b>${int(t.matched)}</b> 行、<b>${int(t.pending)}</b> 行待补账、<b>${int(t.unknown)}</b> 行无法对账；后两类不进入单价统计。` : `已对账 <b>${int(t.matched)}</b> 行，已对账部分全部可算单价。`],
    ['', 'users', dualModels.length ? `同侪基准覆盖 ${dualModels.length} 个模型` : '暂无同侪基准', dualModels.length ? `${singleModels.length} 个模型为单源` : '单源不比较', dualModels.length ? `仅 <b>${dualModels.map(esc).join('、')}</b> 有至少两条上游现价；其余 ${singleModels.length} 个模型没有同侪最低价。` : '当前窗口每个模型都只有一条上游入账，同侪最低价不适用，不是差价为 0。'],
    ['', 'sliders', configured ? `本地配置价已配置 ${configured} 条` : '本地配置价全部未填写', configured ? '' : '无结论', configured ? '已配置链路才参与“高于本地配置价”判断。' : '页面上的“高于配置价 0”不是通过，而是没有填写基准价可比较。'],
  ];
  const icons = {
    alert: '<path d="M12 3 2.8 19h18.4z"/><path d="M12 9v4.5M12 16.5v.2"/>',
    users: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.4-3.1 2.5-5 5.5-5s5.1 1.9 5.5 5M16 5.8a3 3 0 0 1 0 5.8M17.5 14.3c1.8.6 2.8 2.1 3 4.2"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M8 14v6"/>',
  };
  $('#aLimits').innerHTML = rows.map(([icoCls, icon, title, tag, text]) => `<div class="limit-row"><span class="limit-ico ${icoCls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[icon]}</svg></span><div class="limit-text"><div class="limit-top"><strong>${title}</strong>${tag ? `<span class="tag ${icoCls === 'warn' ? 'warn' : ''}">${tag}</span>` : ''}</div><p>${text}</p></div></div>`).join('');
  const gpt = w.upstreams.find((u) => u.model === 'gpt-6.3-astra');
  const open = $('#aOpenPeer');
  open.hidden = !gpt;
  open.dataset.model = gpt ? gpt.model : '';
}
function aRenderQuotes() {
  const w = aReport(), dd = aDerived();
  const counts = {};
  counts.all = w.upstreams.length;
  counts.flagged = w.upstreams.filter((u) => flaggedClasses(u).length > 0).length;
  counts.single = w.upstreams.filter((u) => w.upstreams.filter((x) => x.model === u.model).length === 1).length;
  const filters = [['all', '全部'], ['flagged', '有信号'], ['single', '单源']];
  $('#aQuoteFilters').innerHTML = filters.map(([key, label]) => `<button class="chip ${aState.quoteFilter === key ? 'is-active' : ''}" type="button" data-qfilter="${key}">${label} ${int(counts[key])}</button>`).join('');
  const q = aState.quoteQuery.toLowerCase();
  const rows = w.upstreams.filter((u) => {
    if (aState.quoteFilter === 'flagged' && !flaggedClasses(u).length) return false;
    if (aState.quoteFilter === 'single' && w.upstreams.filter((x) => x.model === u.model).length !== 1) return false;
    if (!q) return true;
    return `${u.model} ${u.siteName} ${u.accountName} ${u.tokenName} ${u.tokenId}`.toLowerCase().includes(q);
  });
  const priceCell = (u, cls) => {
    const c = u[cls];
    if (c.current === null || c.current === undefined) return '<span class="dash">—</span><span class="price-sub">本窗口无用量</span>';
    const eff = currentEff(u, cls);
    const extra = c.levels > 1 ? ` · ${c.levels} 档` : '';
    return `<span class="price-now">${money(c.current)}</span><span class="price-sub">基线 ${money(c.baseline)}${extra} · 实付 <b>${money(eff)}</b></span>`;
  };
  $('#aQuoteRows').innerHTML = rows.length ? rows.map((u) => {
    const multi = w.upstreams.filter((x) => x.model === u.model).length > 1;
    const flags = (u.flags || []).map((f) => `<span class="tag ${f === 'tiered' ? 'info' : 'warn'}">${FLAG_LABEL[f] ?? esc(f)}</span>`).join('');
    const pair = dPairForLane(aState.win, u);
    const down = pair ? `<span class="tag primary" style="font-family:var(--mono);padding:0 6px">→ ${esc(pair.downstream.name)}</span><span class="sub">上限 ×${esc(pair.downstream.maxRate)} · ${pair.inverted ? '倒挂' : pair.evidence === 'priced' ? '未倒挂' : '未核验'}</span>` : '<span class="dash">—</span><span class="sub">无可用下游 Key</span>';
    return `<tr class="clickable" data-model="${esc(u.model)}" tabindex="0"><td><div class="model-cell"><span class="name">${esc(u.model)}</span><span class="tag ${multi ? 'primary' : ''}">${multi ? '双源' : '单源'}</span></div></td><td><div class="upstream-cell"><span class="site">${esc(u.siteName)}</span><span class="sub">${esc(u.accountName)} · ${esc(u.tokenName)} · Key #${u.tokenId}</span></div></td><td><span class="rate-text">× ${esc(rateOf(u))}</span></td><td>${down}</td><td>${priceCell(u, 'input')}</td><td>${priceCell(u, 'output')}</td><td>${priceCell(u, 'cacheRead')}</td><td>${priceCell(u, 'cacheCreation')}</td><td><span class="rows-cell">${int(u.rows)}<small>已计价 ${int(u.priced)}</small></span></td><td><div class="flag-cell">${flags || '<span class="dash">—</span>'}</div></td></tr>`;
  }).join('') : `<tr><td colspan="10" class="empty-row">${w.upstreams.length ? '没有符合当前搜索或筛选条件的报价。' : '这个窗口还没有已对账的报价。'}</td></tr>`;
  $('#aQuoteSummary').textContent = `共 ${int(rows.length)} 条报价链路${rows.length !== w.upstreams.length ? `（窗口内共 ${int(w.upstreams.length)} 条）` : ''}`;
  const qc = $('#aQuoteCount'); if (qc) qc.textContent = `${int(rows.length)} 条链路`;
}
function aRenderAudit() {
  const w = aReport(), audit = auditFor(aState.win), stamp = auditStamp(), s = audit.summary;
  const count = $('#aAuditCount');
  count.textContent = s.invertedRows ? `倒挂 ${int(s.invertedRows)} 条` : '未发现倒挂';
  count.classList.toggle('danger', s.invertedRows > 0);
  $('#aAuditSource').innerHTML = `${stamp.label}<br>${stamp.count}`;
  $('#aAuditSummary').innerHTML = `<span>标准价匹配 <b>${int(s.matchedRows)} / ${int(s.rows)}</b> 条链路</span><span>可比 <b>${int(s.comparableClasses)}</b> 个价类</span><span class="${s.invertedClasses ? 'danger' : 'ok'}">确认倒挂 <b>${int(s.invertedRows)}</b> 条链路 / <b>${int(s.invertedClasses)}</b> 个价类</span><span class="${s.weightedInvertedClasses ? 'danger' : ''}">加权口径倒挂 <b>${int(s.weightedInvertedClasses)}</b> 个价类</span><span>不可比 <b>${int(s.unavailableClasses)}</b> 项</span><span class="hint">未匹配 / 缺倍率 / 缺标准价 / 标准价为 0 均留空，不计入倒挂或通过</span>`;
  const cell = (c) => {
    if (c.equivalentMultiplier === null || c.equivalentMultiplier === undefined) return `<div class="eq-line"><b class="dash">—</b><span class="tag">不可比</span></div><div class="eq-missing">${esc(auditReason(c.reason))}</div>`;
    const inverted = c.status === 'inverted';
    const weighted = c.weightedEquivalentMultiplier !== null && c.weightedEquivalentMultiplier !== undefined
      ? `<div class="eq-weighted ${c.weightedStatus === 'inverted' ? 'danger' : ''}">加权等效 <b>${mult(c.weightedEquivalentMultiplier)}×</b>${c.weightedStatus === 'inverted' ? ' · 倒挂' : ''}</div>` : '';
    return `<div class="eq-line"><b class="${inverted ? 'danger' : ''}">${mult(c.equivalentMultiplier)}×</b><span class="tag ${auditStatusClass(c.status)}">${auditStatusLabel(c.status)}</span></div><div class="eq-sub">折后 ${money(c.discountedCurrent)} ÷ 标准 ${money(c.standardPrice)}</div>${weighted}`;
  };
  $('#aAuditRows').innerHTML = audit.rows.length ? audit.rows.map((row) => {
    const u = w.upstreams.find((x) => laneKeyOf(x) === row.key);
    const std = row.standard ? `<span class="std">标准：${esc(row.standard.canonicalId)}</span>` : '';
    let verdict = '<span class="tag">不可比</span>';
    if (row.inverted) verdict = '<span class="tag danger"><i></i>倒挂：折后高于标准</span>';
    else if (row.comparable) verdict = '<span class="tag ok"><i></i>未倒挂</span>';
    let detail = '';
    if (row.maxEquivalentMultiplier) detail = `<span class="sub">最高等效 <b style="color:#554acb;font-family:var(--num);font-weight:600">${mult(row.maxEquivalentMultiplier)}×</b> · ${CLASS_LABEL[row.maxEquivalentClass] || esc(row.maxEquivalentClass || '')}</span>`;
    else detail = '<span class="sub">缺少可比数值</span>';
    if (row.weightedInverted) detail += '<span class="sub" style="color:var(--danger)">加权口径出现倒挂</span>';
    return `<tr data-audit-model="${esc(row.model)}"><td><div class="audit-link"><span class="name">${esc(row.model)}</span><span class="path">${esc(row.siteName)} · ${esc(row.tokenName)}</span>${std}</div></td><td><span class="audit-rate">× ${esc(row.groupMultiplier ?? '—')}</span></td>${row.classes.map((c) => `<td>${cell(c)}</td>`).join('')}<td class="audit-verdict">${verdict}${detail}</td></tr>`;
  }).join('') : `<tr><td colspan="7" class="empty-row">当前窗口没有可折算的上游报价。</td></tr>`;
}
function aRenderAll() { aRenderHead(); aRenderOverview(); aRenderDownstreamBrief(); aRenderAudit(); aRenderAttention(); aRenderLimits(); aRenderQuotes(); auxRender(aState.win); }

function aOpenModel(model) {
  const w = aReport(), dd = aDerived();
  const rows = w.upstreams.filter((u) => u.model === model);
  if (!rows.length) return;
  const multi = rows.length > 1;
  const totals = rows.reduce((o, u) => { const c = dd.keys[laneKeyOf(u)] || { actualUsd: '0', listedUsd: '0', rows: 0 }; o.actual += Number(c.actualUsd); o.listed += Number(c.listedUsd); o.rows += Number(c.rows); return o; }, { actual: 0, listed: 0, rows: 0 });
  const allFlags = [...new Set(rows.flatMap((u) => u.flags || []))];
  let html = `<div class="drawer-head"><div><h3>${esc(model)} · 价格核对</h3><p>${esc(w.label)}窗口 · ${multi ? `${rows.length} 条上游可比` : '仅 1 条上游'} · 单价单位为 USD / 百万 Token</p></div><button class="drawer-close" type="button" data-close aria-label="关闭">×</button></div><div class="drawer-body">`;
  html += `<div class="profile-tags"><span class="tag ${multi ? 'primary' : ''}">${multi ? '双源可比' : '单源，无同侪基准'}</span>${allFlags.map((f) => `<span class="tag ${f === 'tiered' ? 'info' : 'warn'}">${FLAG_LABEL[f] ?? esc(f)}</span>`).join('')}</div>`;
  html += `<div class="profile-stats"><div class="p-stat"><span>已对账行</span><b>${int(totals.rows)}</b></div><div class="p-stat"><span>上游实报实付</span><b class="primary">${costMoney(totals.actual)}</b></div><div class="p-stat"><span>倍率前标牌费用</span><b>${costMoney(totals.listed)}</b></div></div>`;
  for (const u of rows) {
    const rate = rateOf(u);
    html += `<section class="profile-block"><div class="profile-head"><strong>${esc(u.siteName)} · ${esc(u.tokenName)}<small>${esc(u.accountName)} / Key #${u.tokenId} / ${int(u.rows)} 行</small></strong><span class="rate">倍率 × ${esc(rate)}</span></div>`;
    html += `<table class="lens-table"><thead><tr><th>价类 / 方向</th><th>倍率前末档</th><th>末档实付</th><th>加权标牌</th><th>加权实付</th></tr></thead><tbody>`;
    for (const cls of CLASSES) {
      const c = u[cls];
      if (c.current === null || c.current === undefined) {
        html += `<tr><td><span class="cls">${CLASS_LABEL[cls]}<span class="tag">无用量</span></span></td><td class="dash">—</td><td class="dash">—</td><td class="dash">—</td><td class="dash">—</td></tr>`;
        continue;
      }
      const tagCls = c.direction === 'mixed' || c.direction === 'up' ? 'warn' : c.direction === 'tiered' || c.direction === 'down' ? 'info' : '';
      html += `<tr><td><span class="cls">${CLASS_LABEL[cls]}<span class="tag ${tagCls}">${DIR_LABEL[c.direction] ?? esc(c.direction)}</span></span><span class="sub">基线 ${money(c.baseline)}</span></td><td>${money(c.current)}</td><td>${money(currentEff(u, cls))}</td><td>${money(weightedRaw(u, cls))}</td><td class="derived">${money(weightedEff(u, cls))}</td></tr>`;
    }
    html += '</tbody></table>';
    const tierRows = CLASSES.filter((cls) => tiersOf(aState.win, u, cls).length).map((cls) => {
      const c = u[cls];
      const tiers = tiersOf(aState.win, u, cls);
      const flagged = ALERT_DIRS.has(c.direction);
      const bar = tiers.map((t, i) => `<i class="t${flagged ? i : 0}" style="width:${t.tokenShare.toFixed(2)}%"></i>`).join('');
      return `<div class="pt-row"><span class="pt-label">${CLASS_LABEL[cls]}档位</span><div class="pt-content"><div class="bar-stack ${flagged ? '' : 'cool'}">${bar}</div><div class="tier-legend">${tiers.map((t) => `<span><b>${money(t.price)}</b> ${shareText(t.tokenShare)}% · ${int(t.rows)}行 · 实付 ${money(t.effective)}</span>`).join('')}</div></div></div>`;
    }).join('');
    html += `<div class="profile-tiers">${tierRows || '<span class="muted small">本窗口没有可拆分的档位用量。</span>'}</div>`;
    if (u.flags.includes('above_peers')) {
      const peerIn = u.peerInput ? `输入 ${money(u.peerInput)}` : '';
      const peerOut = u.peerOutput ? `输出 ${money(u.peerOutput)}` : '';
      html += `<div class="profile-note">同模型最低现价（倍率前）：${peerIn}${peerOut ? '，' + peerOut : ''}。当前档高于该基准；加权后的整体实付请对照上表最后两列。</div>`;
    }
    html += '</section>';
  }
  html += `<p class="profile-note">口径：末档实付 = 窗口末档牌价 × 当前倍率；加权实付为派生指标 = 窗口加权标牌 × 当前倍率，用于解释整段用量结构，不替代逐行上游实报。</p></div>`;
  openDrawer('aDrawer', html);
}

$('#aPeriod').addEventListener('click', (e) => {
  const b = e.target.closest('[data-win]'); if (!b || b.dataset.win === aState.win) return;
  aState.win = b.dataset.win; aState.quoteFilter = 'all'; aState.quoteQuery = '';
  $('#aQuoteSearch').value = '';
  aRenderAll();
});
$('#aQuoteFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-qfilter]'); if (b) { aState.quoteFilter = b.dataset.qfilter; aRenderQuotes(); } });
$('#aQuoteSearch').addEventListener('input', (e) => { aState.quoteQuery = e.target.value.trim(); aRenderQuotes(); });
$('#aOpenPeer').addEventListener('click', () => { if ($('#aOpenPeer').dataset.model) aOpenModel($('#aOpenPeer').dataset.model); });
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { if (e.target.closest('#aDrawer')) closeDrawer('aDrawer'); return; }
  const model = e.target.closest('[data-open-model]');
  if (model) { aOpenModel(model.dataset.openModel); return; }
  const quoteRow = e.target.closest('#aQuoteRows tr[data-model]'); if (quoteRow) { aOpenModel(quoteRow.dataset.model); return; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer('aDrawer');
  if (e.key === 'Enter' && e.target.matches('#aQuoteRows tr[data-model]')) aOpenModel(e.target.dataset.model);
});
bindShell();
aRenderAll();

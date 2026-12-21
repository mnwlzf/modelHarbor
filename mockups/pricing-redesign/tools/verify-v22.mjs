// v2.2 checks: downstream-key mapping / caps / default-standard billing / pair inversion + standalone records tab.
import { launch, sleep } from './cdp.mjs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const root = resolve('mockups/pricing-redesign');
const shots = resolve('.tmp/pricing-redesign/shots');
const snap = JSON.parse(readFileSync(resolve(root, 'assets/snapshot.json'), 'utf8'));
const results = [];
function ok(condition, name, detail = '') {
  results.push({ name, pass: Boolean(condition), detail: String(detail).slice(0, 700) });
  if (!condition) console.error('FAIL', name, String(detail).slice(0, 700));
}
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const squash = (s) => String(s ?? '').replace(/\s+/g, '');
const sleepMore = (ms = 260) => sleep(ms);
const click = async (b, sel) => { await b.click(sel); await sleepMore(); };
const setInput = async (b, sel, value) => {
  await b.evaluate(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error('missing input '+${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleepMore(180);
};
const setSelect = async (b, sel, value) => {
  await b.evaluate(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error('missing select '+${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleepMore(180);
};
async function withPage(file, fn, { width = 1600, height = 1000 } = {}) {
  const b = await launch({ width, height });
  const errors = [];
  b.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
  b.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(p.args?.map((a) => a.value ?? a.description).join(' ')); });
  await b.goto(pathToFileURL(resolve(root, file)).href, { waitMs: 1000 });
  try { await fn(b, errors); } finally { await b.close(); }
}
const txt = (b, sel) => b.evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText.replace(/\\s+/g,' ').trim() ?? ''`);
const dims = (b) => b.evaluate(`({w:document.documentElement.scrollWidth,iw:innerWidth,h:document.documentElement.scrollHeight,ih:innerHeight})`);
const activeTab = (b) => b.evaluate(`document.querySelector('.page-tab.is-active')?.dataset.ptab`);

/* Browser-memory only synthetic inversion for red-state rendering. Never touches the snapshot file. */
const mutateInverted = (b, option) => b.evaluate(`(() => {
  const wd=SNAP.downstream.windows.d7, p=wd.pairs.find(x=>x.id==='10|2');
  p.inverted=true; p.status='inverted'; p.invertedClasses=1; p.weightedInverted=true; p.weightedInvertedClasses=1;
  const c=p.classes.find(x=>x.model==='gpt-6.2-sol' && x.class==='input');
  c.status='inverted'; c.equivalentMultiplier='0.16'; c.discountedCurrent='0.32'; c.marginMultiplier='-0.02'; c.marginPerMillion='-0.04';
  c.weightedStatus='inverted'; c.weightedEquivalentMultiplier='0.16'; c.weightedMarginMultiplier='-0.02'; c.weightedMarginPerMillion='-0.04';
  p.maxEquivalent='0.16'; p.maxWeightedEquivalent='0.16'; p.worstEquivalent='0.16'; p.minHeadroom='-0.02';
  wd.summary.invertedPairs=1; wd.summary.invertedClasses=1; wd.summary.weightedInvertedPairs=1; wd.summary.weightedInvertedClasses=1;
  const k=wd.keys.find(x=>x.id===2); k.invertedPairs=1; k.invertedClasses=1; k.weightedInvertedPairs=1; k.weightedInvertedClasses=1;
  if (${JSON.stringify(option)}==='a') aRenderAll(); else if (${JSON.stringify(option)}==='b') bRenderAll(); else cRenderAll();
  auxRender('d7');
  return true;
})()`);
const reload = async (b, file) => { await b.goto(pathToFileURL(resolve(root, file)).href, { waitMs: 850 }); };

/* ───────────── shared: 下游 Key 倒挂 tab ───────────── */
async function checkDownstreamTab(b, name, { detailed = false } = {}) {
  await click(b, '.page-tabs [data-ptab="downstream"]');
  let s = await b.evaluate(`({active:document.querySelector('.page-tab.is-active')?.dataset.ptab, rows:[...document.querySelectorAll('#downRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), hero:document.querySelector('.aux-hero-main')?.innerText.replace(/\\s+/g,' ').trim(), kpis:[...document.querySelectorAll('.aux-kpi')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), keys:[...document.querySelectorAll('.aux-key-card')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), tabs:[...document.querySelectorAll('.page-tab')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), filters:[...document.querySelectorAll('#downFilters .chip')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), footer:document.querySelector('.aux-foot')?.innerText.replace(/\\s+/g,' ').trim()})`);
  ok(s.active === 'downstream', `${name} 下游 Key 倒挂是独立顶层页签`, s.active);
  ok(s.rows.length === 9, `${name} 真实数据渲染 9 组「上游 Key → 可用下游 Key」映射`, s.rows.length);
  ok(s.hero.includes('已核验映射未发现倒挂') && s.hero.includes('已核验 4 组映射') && s.hero.includes('24 个可比价类') && s.hero.includes('5 组没有已对账报价') && s.hero.includes('未计为通过'), `${name} 结论：4 组已核验、24 可比价类未倒挂；5 组无样本不计通过`, s.hero);
  ok(s.kpis.some((x) => squash(x).includes('可用映射9组') && x.includes('9 个上游 Key → 2 个下游 Key')) && s.kpis.some((x) => squash(x).includes('已核验4组') && x.includes('24 个可比价类') && x.includes('2,790 行')) && s.kpis.some((x) => squash(x).includes('确认倒挂0组') && x.includes('当前档 0 价类') && x.includes('加权 0 价类')) && s.kpis.some((x) => squash(x).includes('无对账样本5组') && x.includes('其中 1 组零安全垫')), `${name} KPI 展示可用/已核验/倒挂/无样本与零安全垫`, s.kpis.join(' | '));
  ok(s.keys.length === 2 && s.keys[0].includes('ds-0.1') && s.keys[0].includes('倍率上限') && s.keys[0].includes('× 0.1') && s.keys[0].includes('标准价 × 0.1') && s.keys[0].includes('全部模型') && s.keys[0].includes('已核验 1 组') && s.keys[0].includes('+$0.0373'), `${name} 下游 Key ds-0.1 卡片：上限 ×0.1、默认标准计费、可用 1 组、毛利 +$0.0373`, s.keys[0]);
  ok(s.keys[1].includes('open-0.14') && s.keys[1].includes('× 0.14') && s.keys[1].includes('标准价 × 0.14') && s.keys[1].includes('允许 gpt-*') && s.keys[1].includes('排除 gpt-image-*') && s.keys[1].includes('可用上游 Key 8') && s.keys[1].includes('零安全垫 1 组') && s.keys[1].includes('+$23.83'), `${name} 下游 Key open-0.14 卡片：上限 ×0.14、默认标准计费、8 个上游、零安全垫 1 组、毛利 +$23.83`, s.keys[1]);
  ok(s.rows[0].includes('spec · workbuddy-deepseek') && s.rows[0].includes('× 0.05') && s.rows[0].includes('→ ds-0.1') && s.rows[0].includes('1 / 2') && s.rows[0].includes('0.05×') && s.rows[0].includes('+0.05×') && s.rows[0].includes('+$0.0373') && s.rows[0].includes('未倒挂'), `${name} spec→ds-0.1：1/2 模型有报价、等效 0.05×、安全垫 +0.05×、未倒挂`, s.rows[0]);
  ok(s.rows[1].includes('star · 福利组') && s.rows[1].includes('→ open-0.14') && s.rows[1].includes('4 / 6') && s.rows[1].includes('0.12×') && s.rows[1].includes('gpt-6.2-sol · 输入') && s.rows[1].includes('加权最高 0.12×') && s.rows[1].includes('+0.02×') && s.rows[1].includes('+$15.44') && s.rows[1].includes('51.8%') && s.rows[1].includes('未倒挂'), `${name} star 福利组→open-0.14：最高等效 0.12×、安全垫 +0.02×、毛利 +$15.44 / 51.8%`, s.rows[1]);
  ok(s.rows[3].includes('magic · 限时特价') && s.rows[3].includes('→ open-0.14') && s.rows[3].includes('2 / 7') && s.rows[3].includes('0.10×') && s.rows[3].includes('加权最高 0.0595×') && s.rows[3].includes('+0.04×') && s.rows[3].includes('+$8.38') && s.rows[3].includes('未倒挂'), `${name} magic 限时特价→open-0.14：最高等效 0.10×、加权 0.0595×、毛利 +$8.38`, s.rows[3]);
  ok(s.rows[5].includes('magic · Pro/Team') && s.rows[5].includes('× 0.14') && s.rows[5].includes('0 / 9') && s.rows[5].includes('0.00×') && s.rows[5].includes('零安全垫') && s.rows[5].includes('未核验') && s.rows[5].includes('无对账样本'), `${name} magic Pro/Team：名义倍率=上限=0.14，零安全垫；无对账样本标未核验`, s.rows[5]);
  ok(s.rows[8].includes('sail · 不降智焚决') && s.rows[8].includes('1 / 9') && s.rows[8].includes('0.10×') && s.rows[8].includes('+$0.009708') && s.rows[8].includes('28.6%') && s.rows[8].includes('未倒挂'), `${name} sail 不降智焚决→open-0.14：1/9 模型有报价、毛利 +$0.009708 / 28.6%`, s.rows[8]);
  ok(s.filters.join(' | ') === '全部映射 9 | 倒挂 0 | 已核验未倒挂 4 | 无对账样本 5', `${name} 状态筛选计数：全部 9 / 倒挂 0 / 已核验未倒挂 4 / 无对账样本 5`, s.filters.join(' | '));
  ok(s.footer.includes('其余 28 个上游 Key') && s.footer.includes('倍率高于上限 18') && s.footer.includes('已停用 5') && s.footer.includes('倍率未知 4') && s.footer.includes('无可见模型 1') && s.footer.includes('不是下游真实账单'), `${name} 明示其余 28 个上游 Key 的不可用主因与模型测算边界`, s.footer);
  if (!detailed) return;

  // filters + search
  await click(b, '#downFilters [data-dfilter="unverified"]');
  s = await b.evaluate(`({rows:[...document.querySelectorAll('#downRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ')), count:document.querySelector('#downCount').innerText})`);
  ok(s.rows.length === 5 && s.count === '显示 5 / 9 组映射' && s.rows.every((r) => r.includes('未核验')), `${name} 筛「无对账样本」只剩 5 组，全部标未核验`, `${s.rows.length} / ${s.count}`);
  await setInput(b, '#downSearch', 'Pro/Team');
  s = await b.evaluate(`({rows:[...document.querySelectorAll('#downRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ')), count:document.querySelector('#downCount').innerText})`);
  ok(s.rows.length === 1 && s.count === '显示 1 / 9 组映射' && s.rows[0].includes('零安全垫') && s.rows[0].includes('未核验'), `${name} 搜索 Pro/Team 定位唯一的零安全垫未核验组`, s.rows[0]);
  await setInput(b, '#downSearch', '');
  await click(b, '#downFilters [data-dfilter="all"]');

  // pair drawer: tok10 -> open-0.14 (4 models, one unavailable class each for some)
  await click(b, '#downRows tr[data-pair="10|2"]');
  s = await b.evaluate(`({open:!document.querySelector('#dDrawer').hidden, text:document.querySelector('#dDrawer .drawer').innerText.replace(/\\s+/g,' ').trim(), invertedRows:document.querySelectorAll('#dDrawer .dp-table tr.is-inverted').length, danger:document.querySelectorAll('#dDrawer .dp-margin.danger').length})`);
  ok(s.open && s.text.includes('star · 福利组 → open-0.14') && s.text.includes('上游 Key #10 × 下游 Key #2') && s.text.includes('已核验 12 个价类') && s.text.includes('未倒挂'), `${name} 点 tok10 行打开下游倒挂抽屉`, s.text.slice(0, 260));
  ok(s.text.includes('gpt-6.2-sol') && s.text.includes('0.12×') && s.text.includes('$0.24 ÷ $2.00') && s.text.includes('$2.00 × 0.14 = $0.28/M') && s.text.includes('+0.02×') && s.text.includes('+$0.04/M') && s.text.includes('加权等效 0.12×'), `${name} tok10 明细：gpt-6.2-sol 输入折后 $0.24÷标准 $2.00=0.12×，下游收 $0.28/M，安全垫 +$0.04/M`, s.text.includes('gpt-6.2-sol 输入 0.12× $0.24 ÷ $2.00 ×0.14 $2.00 × 0.14 = $0.28/M +0.02× +$0.04/M'));
  ok(s.invertedRows === 0 && s.danger === 0, `${name} 真实数据抽屉无红色倒挂行`, `${s.invertedRows}/${s.danger}`);
  ok(s.text.includes('已对账行 1,849') && s.text.includes('上游实报成本 $14.35') && s.text.includes('下游模型收入 $29.79') && s.text.includes('模型毛利 +$15.44') && s.text.includes('51.8%'), `${name} tok10 窗口测算：1,849 行、成本 $14.35、收入 $29.79、毛利 +$15.44 (51.8%)`, s.text.slice(-420));
  ok(s.text.includes('gpt-6-astra') && s.text.includes('gpt-reserve') && s.text.includes('无对账样本的可用模型') && s.text.includes('不计为通过，也不计为倒挂'), `${name} tok10 把 2 个无报价可用模型单列，不补 0`, s.text.slice(-320));
  await b.key('Escape'); await sleepMore(220);
  ok(await b.evaluate(`document.querySelector('#dDrawer').hidden`), `${name} Esc 关闭下游抽屉`);

  // zero-headroom unverified drawer
  await click(b, '#downRows tr[data-pair="22|2"]');
  s = await b.evaluate(`({text:document.querySelector('#dDrawer .drawer').innerText.replace(/\\s+/g,' ').trim(), table:document.querySelectorAll('#dDrawer .dp-table').length, pnl:document.querySelectorAll('#dDrawer .dp-pnl').length})`);
  ok(s.text.includes('魔法') === false && s.text.includes('magic · Pro/Team → open-0.14') && s.text.includes('零安全垫') && s.text.includes('已等于下游 Key 计费倍率上限 ×0.14') && s.text.includes('只要上游牌价高于官方标准价，就会出现倒挂') && s.text.includes('不能判定为未倒挂'), `${name} tok22 抽屉解释零安全垫与“不能判定为未倒挂”`, s.text.slice(0, 500));
  ok(s.table === 0 && s.pnl === 0 && s.text.includes('模型范围') && s.text.includes('倍率窗口') && s.text.includes('已启用渠道'), `${name} 未核验组不伪造报价表或毛利，只解释映射为何可用`, `${s.table}/${s.pnl}`);
  await b.key('Escape'); await sleepMore(220);
}

/* ───────────── shared: 逐行明细 tab ───────────── */
async function checkRecordsTab(b, name, { detailed = false, firstRowReq } = {}) {
  await click(b, '.page-tabs [data-ptab="records"]');
  let s = await b.evaluate(`({active:document.querySelector('.page-tab.is-active')?.dataset.ptab, rows:[...document.querySelectorAll('#auxRecRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), count:document.querySelector('#auxRecCount').innerText, summary:document.querySelector('#auxRecSummary').innerText.replace(/\\s+/g,' '), page:document.querySelector('#auxRecPageInfo').innerText, visiblePrimary:!document.querySelector('[data-ppanel="primary"]').hidden, oldRecords:document.querySelectorAll('#aRecordsPane,#bRecords,#cRecords,#aRecordRows,#bRecordRows,#cRecordRows').length})`);
  ok(s.active === 'records' && s.visiblePrimary === false && s.oldRecords === 0, `${name} 逐行明细在独立顶层页签，主视图隐藏且旧底部明细已移除`, `${s.active}/${s.visiblePrimary}/${s.oldRecords}`);
  ok(s.rows.length === 10 && s.count === '2,790' && s.summary === '显示第 1–10 条 / 共 2,790 条' && s.page === '第 1 / 279 页', `${name} 明细页签一屏 10 行、2,790 条、279 页`, `${s.rows.length}/${s.count}/${s.summary}/${s.page}`);
  ok(s.rows[0].includes('ds-0.1') && s.rows.filter((r) => r.includes('open-0.14')).length >= 5 && s.rows.every((r) => r.includes('open-0.14') || r.includes('ds-0.1')), `${name} 每行明细新增下游 Key 归属列`, s.rows[0]);
  if (!detailed) return;
  await setInput(b, '#auxRecSearch', 'open-0.14');
  s = await b.evaluate(`({n:document.querySelectorAll('#auxRecRows tr').length, summary:document.querySelector('#auxRecSummary').innerText.replace(/\\s+/g,' '), rows:[...document.querySelectorAll('#auxRecRows tr')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.n === 10 && s.summary === '显示第 1–10 条 / 共 2,474 条（窗口内共 2,790 条）' && s.rows.every((r) => r.includes('open-0.14')), `${name} 搜索下游 Key open-0.14 命中 2,474 条`, `${s.n}/${s.summary}`);
  await setInput(b, '#auxRecSearch', 'ds-0.1');
  s = await b.evaluate(`({n:document.querySelectorAll('#auxRecRows tr').length, summary:document.querySelector('#auxRecSummary').innerText.replace(/\\s+/g,' '), rows:[...document.querySelectorAll('#auxRecRows tr')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.summary === '显示第 1–10 条 / 共 316 条（窗口内共 2,790 条）' && s.rows.every((r) => r.includes('ds-0.1')) && s.rows[0].includes('deepseek-v4.1-flash'), `${name} 搜索下游 Key ds-0.1 命中 316 条，全部为 DeepSeek 链路`, `${s.summary}`);
  await setInput(b, '#auxRecSearch', '');
  await click(b, '#auxRecFilters [data-arf="mismatch"]');
  s = await b.evaluate(`({n:document.querySelectorAll('#auxRecRows tr').length, summary:document.querySelector('#auxRecSummary').innerText.replace(/\\s+/g,' '), page:document.querySelector('#auxRecPageInfo').innerText})`);
  ok(s.n === 7 && s.summary === '显示第 1–7 条 / 共 7 条（窗口内共 2,790 条）' && s.page === '第 1 / 1 页', `${name} 校验偏差筛选为 7 条、单页`, `${s.n}/${s.summary}/${s.page}`);
  await click(b, '#auxRecFilters [data-arf="all"]');
  const firstBefore = norm(s.rows?.[0] || '');
  const reqBefore = await b.evaluate(`document.querySelector('#auxRecRows tr[data-req]')?.dataset.req`);
  await click(b, '#auxRecNext');
  s = await b.evaluate(`({req:document.querySelector('#auxRecRows tr[data-req]')?.dataset.req, page:document.querySelector('#auxRecPageInfo').innerText, summary:document.querySelector('#auxRecSummary').innerText.replace(/\\s+/g,' '), prevDisabled:document.querySelector('#auxRecPrev').disabled})`);
  ok(s.req !== reqBefore && s.page === '第 2 / 279 页' && s.summary.startsWith('显示第 11–20 条') && s.prevDisabled === false, `${name} 下一页切到第 11–20 条`, `${reqBefore}->${s.req} / ${s.page}`);
  await click(b, '#auxRecRows tr[data-req]');
  s = await b.evaluate(`({open:!document.querySelector('#dDrawer').hidden, text:document.querySelector('#dDrawer .drawer').innerText.replace(/\\s+/g,' ').trim(), old:document.querySelectorAll('#aDrawer .drawer, #bDrawer .drawer, #cDrawer .drawer').length})`);
  ok(s.open && s.text.includes('单次计价') && s.text.includes('下游 Key · 默认标准计费') && /open-0\.14|ds-0\.1/.test(s.text) && s.text.includes('上游直接实报 USD') && (await b.evaluate(`document.querySelector('#aDrawer').hidden && document.querySelector('#bDrawer') === null && document.querySelector('#cDrawer') === null`)), `${name} 点明细行在共享抽屉展示单次计价与下游 Key，不再打开旧抽屉`, s.text.slice(0, 260));
  await b.key('Escape'); await sleepMore(220);
  await click(b, '#auxRecPrev');
  ok((await b.evaluate(`document.querySelector('#auxRecRows tr[data-req]')?.dataset.req`)) === reqBefore, `${name} 上一页回到首行`);
}

/* ───────────── A · 核查总览 ───────────── */
await withPage('option-a.html', async (b, errors) => {
  let s = await b.evaluate(`({d:${JSON.stringify(await dims(b))}, active:document.querySelector('.page-tab.is-active')?.dataset.ptab, tabs:[...document.querySelectorAll('.page-tab')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), metrics:[...document.querySelectorAll('#aMetrics .ov-metric')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), brief:document.querySelector('#aDownstreamBrief').innerText.replace(/\\s+/g,' ').trim(), briefLink:!!document.querySelector('#aDownstreamBrief [data-goto-tab="downstream"]'), quotes:[...document.querySelectorAll('#aQuoteRows tr')].length, auditRows:[...document.querySelectorAll('#aAuditRows tr')].length})`);
  ok(s.active === 'primary' && s.d.w === s.d.iw && s.d.h === 1000, `A 首屏 1600×1000 无横向/纵向滚动`, JSON.stringify(s.d));
  ok(s.tabs.join(' | ').startsWith('核查总览 | 下游 Key 倒挂 0 倒挂 | 标准价锚点 | 上游报价 | 逐行明细 2,790'), `A 顶层页签：总览 / 下游倒挂 / 标准价锚点 / 上游报价 / 逐行明细`, s.tabs.join(' | '));
  ok(s.metrics.some((x) => x.includes('下游倒挂 0 对') && x.includes('4 组已核验') && x.includes('5 组无样本') && x.includes('1 组零安全垫')), `A 总览新增「下游倒挂 0 对」及已核验/无样本/零安全垫口径`, s.metrics.join(' | '));
  ok(s.brief.includes('下游计费默认按 官方标准价 × 下游 Key 倍率上限') && s.brief.includes('ds-0.1') && s.brief.includes('open-0.14') && s.brief.includes('倍率上限 ×0.1') && s.brief.includes('倍率上限 ×0.14') && s.brief.includes('默认标准计费 · 标准价 × 0.1') && s.brief.includes('默认标准计费 · 标准价 × 0.14'), `A 首屏摘要展示两个下游 Key 的倍率上限与默认标准计费`, s.brief.slice(0, 560));
  ok(s.brief.includes('零安全垫 1 组') && s.brief.includes('+$23.87') && s.brief.includes('53.9%') && s.brief.includes('$44.25') && s.brief.includes('$20.38'), `A 首屏摘要给出窗口测算毛利 +$23.87 / 53.9% 与零安全垫提醒`, s.brief.slice(-360));
  ok(s.briefLink && s.quotes === 8 && s.auditRows === 8, `A 首屏保留 8 条上游报价、8 条标准价锚点数据，摘要可跳转下游页签`, `${s.briefLink}/${s.quotes}/${s.auditRows}`);
  await click(b, '#aDownstreamBrief [data-goto-tab="downstream"]');
  ok((await activeTab(b)) === 'downstream', `A 摘要「查看 9 组上游 → 下游映射」跳到下游页签`);
  await checkDownstreamTab(b, 'A', { detailed: true });
  await b.screenshot(resolve(shots, 'v22-a-downstream.png'));
  ok((await dims(b)).h === 1000, `A 下游页签 1600×1000 一屏`, JSON.stringify(await dims(b)));

  // synthetic inversion
  await mutateInverted(b, 'a');
  s = await b.evaluate(`({badge:document.querySelector('[data-down-badge]').innerText, badgeDanger:document.querySelector('[data-down-badge]').classList.contains('danger'), hero:document.querySelector('.aux-hero-main').innerText.replace(/\\s+/g,' '), row:document.querySelector('#downRows tr[data-pair="10|2"]')?.innerText.replace(/\\s+/g,' '), rowClass:document.querySelector('#downRows tr[data-pair="10|2"]')?.classList.contains('is-inverted'), keys:[...document.querySelectorAll('.aux-key-card')].map(x=>x.innerText.replace(/\\s+/g,' ')), filters:[...document.querySelectorAll('#downFilters .chip')].map(x=>x.innerText.replace(/\\s+/g,' ')), kpi:[...document.querySelectorAll('.aux-kpi')].map(x=>x.innerText.replace(/\\s+/g,' ')), brief:document.querySelector('#aDownstreamBrief').innerText.replace(/\\s+/g,' '), metrics:[...document.querySelectorAll('#aMetrics .ov-metric')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.badge === '倒挂 1 对' && s.badgeDanger && s.hero.includes('发现 1 组下游倒挂') && s.hero.includes('当前档倒挂 1 组') && s.hero.includes('加权口径另有 1 个价类'), `A 合成倒挂：页签徽标、首屏结论与 KPI 同时变红`, `${s.badge} / ${s.hero}`);
  ok(s.rowClass && s.row.includes('倒挂') && s.row.includes('0.16×') && s.row.includes('+0.02×') === false && s.keys[1].includes('倒挂 1 组') && s.filters.includes('倒挂 1'), `A 合成倒挂：行、下游 Key 卡片、筛选计数同步`, `${s.row} / ${s.filters}`);
  ok(s.brief.includes('倒挂 1 组') && s.metrics.some((x) => squash(x).includes('下游倒挂1对')), `A 合成倒挂：总览摘要与指标同步告警`, s.metrics.join(' | '));
  await click(b, '#downRows tr[data-pair="10|2"]');
  s = await b.evaluate(`({text:document.querySelector('#dDrawer .drawer').innerText.replace(/\\s+/g,' '), inv:document.querySelectorAll('#dDrawer .dp-table tr.is-inverted').length, danger:document.querySelectorAll('#dDrawer .dp-margin.danger').length, red:document.querySelectorAll('#dDrawer .tag.danger').length})`);
  ok(s.inv >= 1 && s.danger >= 1 && s.red >= 1 && s.text.includes('倒挂') && s.text.includes('0.16×') && s.text.includes('-0.02×') && s.text.includes('$2.00 × 0.14 = $0.28/M'), `A 合成倒挂抽屉：价类行、差额、状态均为红色`, `${s.inv}/${s.danger}/${s.red}`);
  await b.key('Escape'); await sleepMore(220);
  await b.screenshot(resolve(shots, 'v22-a-downstream-inverted-synthetic.png'));
  await reload(b, 'option-a.html');

  // window switching while on downstream tab
  await click(b, '.page-tabs [data-ptab="downstream"]');
  await click(b, '#aPeriod [data-win="yesterday"]');
  s = await b.evaluate(`({hero:document.querySelector('.aux-hero-main').innerText.replace(/\\s+/g,' '), rows:[...document.querySelectorAll('#downRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ')), kpis:[...document.querySelectorAll('.aux-kpi')].map(x=>x.innerText.replace(/\\s+/g,' ')), badge:document.querySelector('[data-down-badge]').innerText})`);
  ok(s.hero.includes('已核验 2 组映射') && s.hero.includes('7 个可比价类') && s.hero.includes('7 组没有已对账报价') && s.kpis.some((x) => squash(x).includes('已核验2组') && x.includes('7 个可比价类') && x.includes('340 行')) && s.kpis.some((x) => squash(x).includes('无对账样本7组')) && s.badge === '0 倒挂', `A 切昨日：下游页签同步为 2 组已核验/7 组无样本、340 行`, `${s.hero} || ${s.kpis.join(' | ')} || ${s.badge}`);
  await click(b, '#aPeriod [data-win="today"]');
  s = await b.evaluate(`({hero:document.querySelector('.aux-hero-main').innerText.replace(/\\s+/g,' '), rows:[...document.querySelectorAll('#downRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ')), kpis:[...document.querySelectorAll('.aux-kpi')].map(x=>x.innerText.replace(/\\s+/g,' ')), badge:document.querySelector('[data-down-badge]').innerText})`);
  ok(s.hero.includes('当前窗口没有可核验的下游映射') && s.hero.includes('9 组可用映射全部未核验') && s.kpis.some((x) => squash(x).includes('已核验0组') && x.includes('0 个可比价类') && x.includes('0 行已对账')) && s.kpis.some((x) => squash(x).includes('无对账样本9组')) && s.badge === '未核验' && s.rows.every((r) => r.includes('未核验')), `A 切今日：9 组全部未核验，不补 0、不谎报通过`, `${s.hero} || ${s.kpis.join(' | ')} || ${s.badge}`);
  await click(b, '.page-tabs [data-ptab="records"]');
  s = await b.evaluate(`({rows:document.querySelectorAll('#auxRecRows tr').length, empty:document.querySelector('#auxRecRows').innerText.replace(/\\s+/g,' ').trim(), summary:document.querySelector('#auxRecSummary').innerText.replace(/\\s+/g,' '), count:document.querySelector('#auxRecCount').innerText})`);
  ok(s.rows === 1 && s.empty.includes('所选窗口内还没有已对账的逐行记录') && s.count === '0' && s.summary === '共 0 条 · 当前窗口已对账 0 条', `A 今日明细页签：0 条空态，无假数据`, `${s.empty} / ${s.summary}`);
  await click(b, '.page-tabs [data-ptab="primary"]');
  s = await b.evaluate(`({title:document.querySelector('#aVerdictTitle').innerText, metrics:[...document.querySelectorAll('#aMetrics .ov-metric')].map(x=>x.innerText.replace(/\\s+/g,' ')), brief:document.querySelector('#aDownstreamBrief').innerText.replace(/\\s+/g,' ')})`);
  ok(s.title === '暂无已对账行，无法判断' && s.metrics.some((x) => x.includes('下游倒挂 0 对') && x.includes('9 组映射未核验')) && s.brief.includes('窗口内没有已对账报价，不能给毛利或倒挂结论'), `A 今日首屏：暂无已对账行，下游无样本不计通过`, `${s.title} / ${s.metrics}`);
  await click(b, '#aPeriod [data-win="d7"]');

  // records + anchor + quotes + primary model drawer
  await checkRecordsTab(b, 'A', { detailed: true });
  await b.screenshot(resolve(shots, 'v22-a-records.png'));
  ok((await dims(b)).h === 1000, `A 明细页签 1600×1000 一屏`, JSON.stringify(await dims(b)));
  await click(b, '.page-tabs [data-ptab="anchor"]');
  s = await b.evaluate(`({rows:document.querySelectorAll('#aAuditRows tr').length, text:document.querySelector('#aAuditSummary').innerText.replace(/\\s+/g,' '), first:document.querySelector('#aAuditRows tr').innerText.replace(/\\s+/g,' '), count:document.querySelector('#aAuditCount').innerText, dims:{h:document.documentElement.scrollHeight,ih:innerHeight,w:document.documentElement.scrollWidth,iw:innerWidth}})`);
  ok(s.rows === 8 && s.text.includes('标准价匹配 8 / 8 条链路') && s.text.includes('可比 24 个价类') && s.text.includes('确认倒挂 0 条链路 / 0 个价类') && s.text.includes('不可比 8 项') && s.count === '未发现倒挂', `A 标准价锚点页签保留 8 条链路的对标准检查`, s.text);
  ok(s.first.includes('magic · 限时特价') && s.first.includes('0.10×') && s.first.includes('折后 $0.80 ÷ 标准 $8.00') && s.first.includes('0.075×') && s.first.includes('0.05×') && s.first.includes('未倒挂') && s.dims.h <= s.dims.ih && s.dims.w === s.dims.iw, `A 标准价锚点公式与未倒挂结论保留，1440 宽度无溢出`, s.first.slice(0, 200));
  await click(b, '.page-tabs [data-ptab="quotes"]');
  s = await b.evaluate(`({rows:[...document.querySelectorAll('#aQuoteRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ')), count:document.querySelector('#aQuoteCount').innerText, dims:{h:document.documentElement.scrollHeight,ih:innerHeight}})`);
  ok(s.rows.length === 8 && s.rows[0].includes('gpt-6.3-astra') && s.rows[0].includes('→ open-0.14') && s.rows[0].includes('未倒挂') && s.rows[3].includes('→ ds-0.1') && s.rows[3].includes('未倒挂'), `A 上游报价页签：8 条链路新增「可用下游」列`, `${s.rows.length} / ${s.rows[0].slice(0, 220)}`);
  await setInput(b, '#aQuoteSearch', 'deepseek');
  ok((await b.evaluate(`document.querySelectorAll('#aQuoteRows tr').length`)) === 1, `A 上游报价搜索 deepseek 命中 1 条`);
  await setInput(b, '#aQuoteSearch', '');
  await click(b, '#aQuoteFilters [data-qfilter="single"]');
  ok((await b.evaluate(`document.querySelectorAll('#aQuoteRows tr').length`)) === 6, `A 上游报价筛「单源」为 6 条`);
  await click(b, '#aQuoteFilters [data-qfilter="all"]');
  await click(b, '#aQuoteRows tr[data-model="gpt-6.3-astra"]');
  s = await b.evaluate(`({open:!document.querySelector('#aDrawer').hidden, text:document.querySelector('#aDrawer .drawer').innerText.replace(/\\s+/g,' ')})`);
  ok(s.open && s.text.includes('gpt-6.3-astra · 价格核对') && s.text.includes('双源可比') && s.text.includes('magic · 限时特价') && s.text.includes('倍率 × 0.05') && s.text.includes('$16.00') && s.text.includes('$0.80'), `A 点报价行打开模型价格档案，原抽屉行为保留`, s.text.slice(0, 220));
  await b.key('Escape'); await sleepMore(220);
  await click(b, '.page-tabs [data-ptab="primary"]');
  await click(b, '#aAttention .attention-target');
  s = await b.evaluate(`({open:!document.querySelector('#aDrawer').hidden, text:document.querySelector('#aDrawer .drawer').innerText.replace(/\\s+/g,' ')})`);
  ok(s.open && s.text.includes('gpt-6.3-astra · 价格核对'), `A 需要关注的报价仍可打开模型档案`);
  await b.key('Escape'); await sleepMore(220);
  ok(errors.length === 0, `A 无 JS / console 错误`, errors.join(' | '));
});

/* ───────────── B · 上游报价台账 ───────────── */
await withPage('option-b.html', async (b, errors) => {
  let s = await b.evaluate(`({d:${JSON.stringify(await dims(b))}, rows:[...document.querySelectorAll('#bRows tr.ledger-row')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), expanded:document.querySelectorAll('#bRows tr.expand-tr').length, summary:document.querySelector('#bSummary').innerText.replace(/\\s+/g,' '), stamp:document.querySelector('#bAuditStamp').innerText.replace(/\\s+/g,' '), tabs:[...document.querySelectorAll('.page-tab')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.d.w === s.d.iw && s.d.h === 1000, `B 首屏 1600×1000 无横向/纵向滚动`, JSON.stringify(s.d));
  ok(s.rows.length === 8 && s.expanded === 0, `B 台账默认 8 行全部收起，首屏无需纵向滚动`, `${s.rows.length}/${s.expanded}`);
  ok(s.summary.includes('已对账 2,790') && s.summary.includes('待补账 8,050') && s.summary.includes('标准价倒挂 0') && s.summary.includes('下游倒挂 0 对') && s.summary.includes('下游未核验 5 组'), `B 窗口汇总新增下游倒挂 0 对 / 下游未核验 5 组，原汇总保留`, s.summary);
  ok(s.rows[0].includes('magic') && s.rows[0].includes('→ open-0.14 ×0.14 · 未倒挂') && s.rows[3].includes('spec') && s.rows[3].includes('→ ds-0.1 ×0.1 · 未倒挂') && s.rows[5].includes('gpt-6.2-sol') && s.rows[5].includes('→ open-0.14 ×0.14 · 未倒挂'), `B 每行上游 Key 下方标出可用下游 Key、倍率上限与倒挂结论`, `${s.rows[0].slice(0, 220)} || ${s.rows[3].slice(0, 180)}`);
  await click(b, '#bRows tr.ledger-row[data-key="gpt-6.3-astra|18"]');
  s = await b.evaluate(`({strip:document.querySelector('#bRows .b-down-strip')?.innerText.replace(/\\s+/g,' '), cards:[...document.querySelectorAll('#bRows .xf-card')].map(x=>x.innerText.replace(/\\s+/g,' ')), expanded:document.querySelectorAll('#bRows tr.expand-tr').length})`);
  ok(s.expanded === 1 && s.strip.includes('→ open-0.14') && s.strip.includes('倍率上限 ×0.14') && s.strip.includes('默认按标准价 × 0.14 计费') && s.strip.includes('本链路最高等效 0.10×') && s.strip.includes('安全垫 +0.04×') && s.strip.includes('未倒挂'), `B 展开 magic 输入行：下游 strip 显示上限、最高等效 0.10×、安全垫 +0.04×、未倒挂`, s.strip);
  ok(s.cards.length === 4 && s.cards[0].includes('0.10×') && s.cards[0].includes('折后 $0.80 ÷ 标准 $8.00') && s.cards[0].includes('加权等效 0.0595×') && s.cards[3].includes('0.05×') && s.cards[3].includes('$0.50'), `B 展开后四类口径与标准价锚点保持完整`, s.cards[0].slice(0, 260));
  await click(b, '#bRows tr.ledger-row[data-key="gpt-6.2-sol|10"]');
  s = await b.evaluate(`({strip:document.querySelector('#bRows .b-down-strip')?.innerText.replace(/\\s+/g,' '), cards:[...document.querySelectorAll('#bRows .xf-card')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.strip.includes('本链路最高等效 0.12×') && s.strip.includes('安全垫 +0.02×') && s.strip.includes('未倒挂') && s.cards[0].includes('0.12×') && s.cards[0].includes('折后 $0.24 ÷ 标准 $2.00') && s.cards[0].includes('加权等效 0.12×'), `B 展开 star gpt-6.2-sol：最高等效 0.12×、安全垫仅 +0.02×、仍未倒挂`, s.strip);
  await click(b, '#bRows tr.ledger-row[data-key="gpt-6.2-sol|10"]');
  ok((await b.evaluate(`document.querySelectorAll('#bRows tr.expand-tr').length`)) === 0, `B 点击已展开行可再次收起`);

  // filters
  await setSelect(b, '#bSite', 'star');
  s = await b.evaluate(`({rows:document.querySelectorAll('#bRows tr.ledger-row').length, accounts:[...document.querySelectorAll('#bAccount option')].map(x=>x.value), text:document.querySelector('#bRows').innerText.replace(/\\s+/g,' ')})`);
  ok(s.rows === 4 && s.accounts.join(',') === 'all,lc' && s.text.includes('→ open-0.14'), `B 站点→账号联动保留：star 4 条链路、账号仅 lc、下游 Key 可搜索`, `${s.rows}/${s.accounts}`);
  await setSelect(b, '#bModel', 'gpt-6.2-sol');
  ok((await b.evaluate(`document.querySelectorAll('#bRows tr.ledger-row').length`)) === 1, `B 模型筛选 gpt-6.2-sol 在 star 下命中 1 条`);
  await setSelect(b, '#bSite', 'all'); await setSelect(b, '#bAccount', 'all'); await setSelect(b, '#bModel', 'all');
  await click(b, '#bOnlySignal');
  s = await b.evaluate(`({rows:[...document.querySelectorAll('#bRows tr.ledger-row')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.rows.length === 1 && s.rows[0].includes('gpt-6.3-astra') && s.rows[0].includes('magic'), `B 只看有信号只剩 magic gpt-6.3-astra 1 条`, s.rows.join(' | ').slice(0, 220));
  await click(b, '#bOnlySignal');
  await setInput(b, '#bSearch', 'open-0.14');
  s = await b.evaluate(`({rows:document.querySelectorAll('#bRows tr.ledger-row').length, allDown:[...document.querySelectorAll('#bRows .b-down-link')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.rows === 7 && s.allDown.every((x) => x.includes('open-0.14')), `B 搜索下游 Key open-0.14 命中 7 条链路`, `${s.rows}/${s.allDown.length}`);
  await setInput(b, '#bSearch', 'ds-0.1');
  s = await b.evaluate(`({rows:[...document.querySelectorAll('#bRows tr.ledger-row')].map(x=>x.innerText.replace(/\\s+/g,' '))})`);
  ok(s.rows.length === 1 && s.rows[0].includes('deepseek-v4.1-flash') && s.rows[0].includes('→ ds-0.1'), `B 搜索下游 Key ds-0.1 命中 DeepSeek 1 条`, s.rows.join(' | ').slice(0, 220));
  await setInput(b, '#bSearch', '');

  // summary jumps to downstream tab
  await click(b, '#bSummary [data-goto-tab="downstream"]');
  ok((await activeTab(b)) === 'downstream', `B 汇总「下游倒挂 0 对」可点击跳到下游页签`);
  await checkDownstreamTab(b, 'B', { detailed: false });
  await b.screenshot(resolve(shots, 'v22-b-downstream.png'));
  await click(b, '#downRows tr[data-pair="10|2"]');
  s = await txt(b, '#dDrawer .drawer');
  ok(s.includes('gpt-6.2-sol') && s.includes('0.12×') && s.includes('$0.28/M') && s.includes('+$0.04/M') && s.includes('+$15.44'), `B 下游抽屉与 A 共用同一份真实核对数据`, s.slice(0, 200));
  await b.key('Escape'); await sleepMore(220);
  await reload(b, 'option-b.html');
  await click(b, '.page-tabs [data-ptab="secondary"]');
  s = await b.evaluate(`({active:document.querySelector('.page-tab.is-active')?.dataset.ptab, rows:[...document.querySelectorAll('#bModelRows tr')].map(x=>x.innerText.replace(/\\s+/g,' ')), reading:document.querySelector('.reading-body').innerText.replace(/\\s+/g,' '), dims:{h:document.documentElement.scrollHeight,ih:innerHeight}})`);
  ok(s.active === 'secondary' && s.rows.length === 7 && s.reading.includes('下游倒挂看安全垫') && s.dims.h <= s.dims.ih, `B「模型区间与口径」独立成页签并保留 7 行模型区间与读法`, `${s.rows.length}/${s.dims.h}`);
  await b.evaluate(`document.querySelector('#bModelRows [data-bmodel="gpt-6.3-astra"]').click()`);
  await sleepMore(350);
  s = await b.evaluate(`({active:document.querySelector('.page-tab.is-active')?.dataset.ptab, rows:document.querySelectorAll('#bRows tr.ledger-row').length, model:document.querySelector('#bModel').value})`);
  ok(s.active === 'primary' && s.rows === 2 && s.model === 'gpt-6.3-astra', `B 模型区间点击后切回台账并筛到该模型 2 条`, JSON.stringify(s));
  await setSelect(b, '#bModel', 'all');
  await checkRecordsTab(b, 'B', { detailed: false });
  await b.screenshot(resolve(shots, 'v22-b-records.png'));
  ok(errors.length === 0, `B 无 JS / console 错误`, errors.join(' | '));
});

/* ───────────── C · 分屏核对 ───────────── */
await withPage('option-c.html', async (b, errors) => {
  let s = await b.evaluate(`({d:${JSON.stringify(await dims(b))}, active:document.querySelector('.page-tab.is-active')?.dataset.ptab, notice:document.querySelector('#cNoticeText').innerText.replace(/\\s+/g,' '), lanes:[...document.querySelectorAll('#cLaneList .lane-item')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()), path:document.querySelector('.detail-path').innerText.replace(/\\s+/g,' '), down:document.querySelector('.down-anchor')?.innerText.replace(/\\s+/g,' ').trim(), std:document.querySelector('.std-anchor')?.innerText.replace(/\\s+/g,' ')})`);
  ok(s.active === 'primary' && s.d.w === s.d.iw && s.d.h === 1000, `C 首屏 1600×1000 无横向/纵向滚动`, JSON.stringify(s.d));
  ok(s.notice.includes('已核验 4 组，倒挂 0 组') && s.notice.includes('5 组无对账样本未核验'), `C 顶部提示追加下游映射：已核验 4 组、倒挂 0 组、5 组未核验`, s.notice);
  ok(s.lanes.length === 8 && s.lanes[0].includes('magic · 限时特价 · ×0.05 → open-0.14') && s.lanes[3].includes('deepseek-v4.1-flash') && s.lanes[3].includes('spec · workbuddy-deepseek · ×0.05 → ds-0.1'), `C 左侧 8 条链路逐条标出可用下游 Key`, `${s.lanes[0]} || ${s.lanes[3]}`);
  ok(s.path.includes('下游 open-0.14 · 上限 ×0.14') && s.std.includes('0.10×') && s.down.includes('下游 Key 对照') && s.down.includes('默认标准计费 · 倍率上限 ×0.14') && s.down.includes('下游 open-0.14：标准价 $8.00 × 上限 0.14 = $1.12/M') && s.down.includes('上游折后 $0.80 ÷ 标准 = 等效 0.10×') && s.down.includes('低于下游计费 ×0.14') && s.down.includes('每 M +$0.32') && s.down.includes('安全垫 +0.04×') && s.down.includes('加权口径') && s.down.includes('0.0595×') && s.down.includes('+0.0805×') && s.down.includes('未倒挂'), `C 右侧新增下游 Key 对照：标准价×上限、等效 0.10×<0.14、安全垫 +$0.32/M、加权 +0.0805×`, s.down);
  await click(b, '.class-tab[data-cls="output"]');
  s = await txt(b, '.down-anchor');
  ok(s.includes('等效 0.075×') && s.includes('标准价 $40.00 × 上限 0.14 = $5.60/M') && s.includes('安全垫 +0.065×') && s.includes('每 M +$2.60') && s.includes('加权口径') && s.includes('0.0513×') && s.includes('未倒挂'), `C 切输出：等效 0.075×，下游收 $5.60/M，安全垫 +$2.60/M`, s);
  await click(b, '.class-tab[data-cls="cacheCreation"]');
  s = await txt(b, '.down-anchor');
  ok(s.includes('等效 0.05×') && s.includes('标准价 $10.00 × 上限 0.14 = $1.40/M') && s.includes('安全垫 +0.09×') && s.includes('每 M +$0.90'), `C 切缓存写：等效 0.05×，下游收 $1.40/M，安全垫 +$0.90/M`, s);
  await click(b, '#cLaneList [data-lane="gpt-6.2-sol|10"]');
  await click(b, '.class-tab[data-cls="input"]');
  s = await b.evaluate(`({down:document.querySelector('.down-anchor').innerText.replace(/\\s+/g,' '), lane:document.querySelector('#cLaneList .is-selected').innerText.replace(/\\s+/g,' '), std:document.querySelector('.std-anchor').innerText.replace(/\\s+/g,' ')})`);
  ok(s.down.includes('等效 0.12×') && s.down.includes('标准价 $2.00 × 上限 0.14 = $0.28/M') && s.down.includes('安全垫 +0.02×') && s.down.includes('每 M +$0.04') && s.down.includes('加权口径') && s.down.includes('0.12×') && s.down.includes('+0.02×') && s.down.includes('未倒挂') && s.lane.includes('→ open-0.14'), `C star gpt-6.2-sol 输入：等效 0.12× 对比下游 ×0.14，仅 +0.02× 安全垫且未倒挂`, s.down);
  await click(b, '#cLaneList [data-lane="gpt-6.3-astra|10"]');
  await click(b, '.class-tab[data-cls="cacheCreation"]');
  s = await b.evaluate(`({down:document.querySelector('.down-anchor').innerText.replace(/\\s+/g,' '), muted:document.querySelector('.down-anchor')?.classList.contains('muted')})`);
  ok(s.muted && s.down.includes('不可比') && s.down.includes('上游未报该价类或无用量') && s.down.includes('缺失不当成 0') && !s.down.includes('每 M'), `C star 缓存写无上游价：下游对照不可比并保留原因，不显示为通过或 0`, s.down);
  await click(b, '#cLaneList [data-lane="gpt-5.6-sol|18"]');
  await click(b, '.class-tab[data-cls="cacheRead"]');
  s = await b.evaluate(`({down:document.querySelector('.down-anchor').innerText.replace(/\\s+/g,' '), muted:document.querySelector('.down-anchor')?.classList.contains('muted'), path:document.querySelector('.detail-path').innerText.replace(/\\s+/g,' ')})`);
  ok(s.muted && s.down.includes('上游未报该价类或无用量') && s.down.includes('(0/4)') === false && s.down.includes('不可比') && s.path.includes('下游 open-0.14'), `C gpt-5.6-sol 缓存读无上游价：下游对照不可比，保留 gpt-6.3-astra 仅用于其他价类`, s.down);
  await click(b, '#cLaneList [data-lane="deepseek-v4.1-flash|1"]');
  await click(b, '.class-tab[data-cls="input"]');
  s = await b.evaluate(`({down:document.querySelector('.down-anchor').innerText.replace(/\\s+/g,' '), path:document.querySelector('.detail-path').innerText.replace(/\\s+/g,' '), lane:document.querySelector('#cLaneList .is-selected').innerText.replace(/\\s+/g,' ')})`);
  ok(s.path.includes('下游 ds-0.1 · 上限 ×0.1') && s.down.includes('下游 ds-0.1：标准价 $0.15 × 上限 0.1 = $0.015/M') && s.down.includes('等效 0.05×') && s.down.includes('低于下游计费 ×0.1') && s.down.includes('安全垫 +0.05×') && s.down.includes('每 M +$0.0075') && s.down.includes('未倒挂') && s.lane.includes('→ ds-0.1'), `C DeepSeek 链路对 ds-0.1：标准 $0.15×0.1=$0.015/M，等效 0.05×，安全垫 +$0.0075/M`, s.down);
  await click(b, '.class-tab[data-cls="cacheCreation"]');
  s = await b.evaluate(`({down:document.querySelector('.down-anchor').innerText.replace(/\\s+/g,' '), muted:document.querySelector('.down-anchor')?.classList.contains('muted')})`);
  ok(s.muted && s.down.includes('不可比') && s.down.includes('标准价缺少该价类') && s.down.includes('缺失不当成 0'), `C DeepSeek 缓存写缺官方标准价：下游对照不可比并保留原因`, s.down);
  await click(b, '#cHelpBtn');
  s = await b.evaluate(`({open:!document.querySelector('#cDrawer').hidden, items:document.querySelectorAll('#cDrawer .help-item').length, text:document.querySelector('#cDrawer .drawer').innerText.replace(/\\s+/g,' ')})`);
  ok(s.open && s.items === 8 && s.text.includes('下游 Key 倒挂与默认标准计费') && s.text.includes('官方标准价 × 该下游 Key 的倍率上限') && s.text.includes('加权口径同理') && s.text.includes('已核验 4 组') && s.text.includes('倒挂 0 组') && s.text.includes('无对账样本 5 组'), `C 口径说明新增第 8 条并给真实窗口计数`, `items=${s.items}`);
  await b.key('Escape'); await sleepMore(220);
  await b.screenshot(resolve(shots, 'v22-c-primary.png'));

  // synthetic inversion in split view
  await mutateInverted(b, 'c');
  await click(b, '#cLaneList [data-lane="gpt-6.2-sol|10"]');
  await click(b, '.class-tab[data-cls="input"]');
  s = await b.evaluate(`({notice:document.querySelector('#cNoticeText').innerText.replace(/\\s+/g,' '), lane:document.querySelector('#cLaneList .is-selected').innerText.replace(/\\s+/g,' '), down:document.querySelector('.down-anchor')?.innerText.replace(/\\s+/g,' '), inv:document.querySelector('.down-anchor')?.classList.contains('inverted'), badge:document.querySelector('[data-down-badge]').innerText, badgeDanger:document.querySelector('[data-down-badge]').classList.contains('danger')})`);
  ok(s.notice.includes('下游 Key 倒挂：1 组 / 1 个价类') && s.badge === '倒挂 1 对' && s.badgeDanger, `C 合成倒挂：顶部提示与页签徽标同时告警`, `${s.notice} / ${s.badge}`);
  ok(s.lane.includes('下游倒挂 0.16×') && s.inv && s.down.includes('等效 0.16×') && s.down.includes('高于下游计费 ×0.14') && s.down.includes('安全垫 -0.02×') && s.down.includes('倒挂'), `C 合成倒挂：左栏链路标签、右侧下游对照变红并给出 -0.02× 安全垫`, `${s.lane} || ${s.down}`);
  await b.screenshot(resolve(shots, 'v22-c-inverted-synthetic.png'));
  await reload(b, 'option-c.html');
  await click(b, '.page-tabs [data-ptab="downstream"]');
  await checkDownstreamTab(b, 'C', { detailed: false });
  await b.screenshot(resolve(shots, 'v22-c-downstream.png'));
  await click(b, '.page-tabs [data-ptab="records"]');
  await checkRecordsTab(b, 'C', { detailed: false });
  await b.screenshot(resolve(shots, 'v22-c-records.png'));
  ok(errors.length === 0, `C 无 JS / console 错误`, errors.join(' | '));
});

/* ───────────── responsive layout sweep: 1440×900 + 1600×1000 ───────────── */
for (const [w, h] of [[1440, 900], [1600, 1000]]) {
  for (const name of ['a', 'b', 'c']) {
    await withPage(`option-${name}.html`, async (b, errors) => {
      const tabs = await b.evaluate(`[...document.querySelectorAll('.page-tabs [data-ptab]')].map(x=>x.dataset.ptab)`);
      for (const tab of tabs) {
        await click(b, `.page-tabs [data-ptab="${tab}"]`);
        const d = await dims(b);
        ok(d.w === d.iw && d.h <= d.ih, `${name.toUpperCase()} · ${tab} · ${w}×${h} 无横向溢出且一屏内`, JSON.stringify(d));
      }
      ok(errors.length === 0, `${name.toUpperCase()} · ${w}×${h} 布局巡检无 JS 错误`, errors.join(' | '));
    }, { width: w, height: h });
  }
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} v2.2 checks passed`);
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`);
writeFileSync(resolve(shots, 'verify-v22-report.json'), JSON.stringify({ at: new Date().toISOString(), snapshotAt: snap.meta.snapshotAt, passed: results.length - failed.length, total: results.length, failed, results }, null, 2));
if (failed.length) process.exitCode = 1;

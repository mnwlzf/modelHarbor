// Deliverable screenshots for v2.2 (real data at 1600×1000, plus explicitly named synthetic inversion states).
import { launch, sleep } from './cdp.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve('mockups/pricing-redesign');
const out = resolve(root, 'shots');
const browser = await launch({ width: 1600, height: 1000 });
const errors = [];
browser.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
browser.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' ')); });
const open = async (name) => { await browser.goto(pathToFileURL(resolve(root, `option-${name}.html`)).href, { waitMs: 900 }); };
const shot = async (name) => { await sleep(260); await browser.screenshot(resolve(out, name)); console.log('shot', name); };
const click = async (sel) => { await browser.click(sel); await sleep(300); };
const mutate = async (option) => browser.evaluate(`(() => {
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

// A
await open('a');
await shot('option-a.png');
await click('.page-tabs [data-ptab="anchor"]'); await shot('option-a-anchor.png');
await click('.page-tabs [data-ptab="quotes"]'); await shot('option-a-quotes.png');
await click('.page-tabs [data-ptab="downstream"]'); await shot('option-a-downstream.png');
await click('#downRows tr[data-pair="10|2"]'); await shot('option-a-downstream-drawer.png');
await browser.key('Escape'); await sleep(250);
await click('#downRows tr[data-pair="22|2"]'); await shot('option-a-zero-headroom-drawer.png');
await browser.key('Escape'); await sleep(250);
await click('.page-tabs [data-ptab="records"]'); await shot('option-a-records.png');
await open('a'); await click('.page-tabs [data-ptab="downstream"]'); await mutate('a'); await sleep(300); await shot('option-a-inverted-synthetic.png');

// B
await open('b');
await shot('option-b.png');
await click('#bRows tr.ledger-row[data-key="gpt-6.3-astra|18"]'); await shot('option-b-expanded.png');
await click('#bRows tr.ledger-row[data-key="gpt-6.2-sol|10"]'); await shot('option-b-expanded-gpt-6.2-sol.png');
await click('.page-tabs [data-ptab="secondary"]'); await shot('option-b-secondary.png');
await click('.page-tabs [data-ptab="downstream"]'); await shot('option-b-downstream.png');
await click('.page-tabs [data-ptab="records"]'); await shot('option-b-records.png');
await open('b'); await mutate('b'); await browser.evaluate(`(() => { bState.expanded='gpt-6.2-sol|10'; bRenderAll(); auxRender('d7'); })()`); await sleep(300); await shot('option-b-inverted-synthetic.png');

// C
await open('c');
await shot('option-c.png');
await click('#cLaneList [data-lane="gpt-6.2-sol|10"]'); await shot('option-c-gpt-6.2-sol.png');
await click('#cLaneList [data-lane="gpt-6.3-astra|10"]'); await click('.class-tab[data-cls="cacheCreation"]'); await shot('option-c-missing-usage.png');
await click('.page-tabs [data-ptab="downstream"]'); await shot('option-c-downstream.png');
await click('.page-tabs [data-ptab="records"]'); await shot('option-c-records.png');
await open('c'); await mutate('c'); await click('#cLaneList [data-lane="gpt-6.2-sol|10"]'); await click('.class-tab[data-cls="input"]'); await shot('option-c-inverted-synthetic.png');

console.log('errors', errors);
await browser.close();

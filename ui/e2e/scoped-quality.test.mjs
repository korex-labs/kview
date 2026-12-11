import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { populated, exampleAssignments } from './scoped-quality.mjs';

function passes(html, view) {
  const {window} = new JSDOM(`<main>${html}</main>`, {runScripts:'outside-only'});
  try {
    window.Element.prototype.getBoundingClientRect = function () {
      const top = this.closest('[data-offscreen]') ? 9999 : 0;
      return {width:20,height:20,left:0,right:20,top,bottom:top+20};
    };
    return window.eval(`(${populated})`)(window.document.querySelector('main'),view);
  } finally {window.close();}
}
test('dashboard requires visible positive resource totals, rejects shell and warmup',()=>{
  const card='<div class="MuiPaper-root">Known Resources <h6 class="MuiTypography-h6">11</h6></div>';
  const scope = ratio => `<div class="MuiPaper-root"><span class="MuiTypography-caption">Known namespace scope</span><h5 class="MuiTypography-h5">${ratio}</h5></div>`;
  assert.ok(passes(card+scope('320 / 612'),'dataplane'));
  for (const bad of ['',scope('1 / 612'),scope('—'),scope('0 / 0'),scope('613 / 612'),`<aside data-offscreen>${scope('612 / 612')}</aside>`]) assert.equal(passes(card+bad,'dataplane'),false);
  for(const bad of [card.replace('11','—'),card.replace('11','0'),`<aside data-offscreen>${card}</aside>`,card+'<div aria-label="Dataplane loading status"></div>']) assert.equal(passes(bad+scope('2 / 2'),'dataplane'),false);
});
test('signals need a populated resource row, not empty-table headings or sidebar',()=>{
  const row='<tr><td>High</td><td>Pod</td><td>pod-002</td><td>Attention</td></tr>';
  assert.ok(passes(`<table><tbody>${row}</tbody></table>`,'signals'));
  assert.equal(passes(`<table><thead>${row}</thead></table>`,'signals'),false);
});
test('history requires selected controls and visible series and bars in every card',()=>{
  const cards=['Severity','Signal types','Nodes','Namespaces'].map((title,i)=>`<article><header aria-label="${title} chart header"><span role="combobox">Stacked Delta</span>${i?'<span role="combobox">Top 10</span>':''}</header><div data-legend-series="a"></div><svg><rect class="MuiBarChart-element"/></svg></article>`).join('');
  assert.ok(passes(cards,'history'));
  for(const bad of [cards.replace('MuiBarChart-element','axis'),cards.replace('Top 10','Custom'),cards.replace('data-legend-series','data-placeholder')]) assert.equal(passes(bad,'history'),false);
});
test('assign examples only to distinct issued namespace aliases',()=>{
  const {rows,settings}=exampleAssignments(['private','namespace-998','namespace-002','namespace-002','namespace-005'],'context-001',n=>['namespace-002','namespace-005'].includes(n));
  assert.deepEqual(rows,['namespace-002','namespace-005']);
  assert.deepEqual(settings.assignments,{'context-001/namespaces//namespace-002':['example-a'],'context-001/namespaces//namespace-005':['example-b']});
  assert.throws(()=>exampleAssignments(['namespace-001'],'context-001',()=>false));
});

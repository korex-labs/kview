// Only invented transport replies. main's fixturePixels path performs the normal
// populated-view checks, Chromium screenshot and Tesseract gate in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import {main} from './scoped-capture.mjs';
import {denseSignals} from './dense-signals.fixture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';

const context='invented-quartz', namespace='invented-meadow';
function fixture(url) {
  switch(url.pathname) {
    case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    case '/api/status': return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context}};
    case '/api/namespaces': return {active:context,items:[namespace,'failure','nearing'].map(name=>({name}))};
    case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true}};
    case '/api/dataplane/revision': return {active:context,kind:'pods',namespace,known:true,revision:'7'};
    case '/api/dashboard/dataplane': {const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item; return {active:context,item:{plane,visibility,coverage,resources,dataplane}};}
    case '/api/dashboard/signals': return denseSignals(context,namespace,'invented-fern');
    default: return {active:context,items:[]};
  }
}
const snapshot=p=>p.evaluate(root=>({
  cards:[...root.querySelectorAll(':scope > div:first-child > .MuiPaper-outlined')].map(card=>[
    card.querySelector('.MuiTypography-caption').textContent,card.querySelector('h5').textContent,
    card.querySelector('button').parentElement.getAttribute('aria-label')]),
  result:root.querySelector('[aria-label="Signal filters"] + div > .MuiTypography-caption').textContent,
}));
for(const negative of [false,true]) test(`filled Signals summary: ${negative?'dynamic hold':'simultaneous caption and wrapper collisions'}`,async t=>{
  let before, injected=false, inspected=false;
  const messages=[]; const log=console.log; t.mock.method(console,'log',msg=>{messages.push(msg);log(msg);});
  const done=await main(fixture,async(name,p)=>{
    if(name!=='dashboard-signals') return;
    const after=await snapshot(p);
    const expected=structuredClone(before);
    expected.cards[1][0]='Pod problems';
    expected.cards[3][2]='Namespace quota consumption close to its hard limit.';
    assert.deepEqual(after,expected);
    inspected=true;
  },false,undefined,undefined,async(name,p)=>{
    if(name!=='dashboard-signals') return;
    before=await snapshot(p);
    assert.deepEqual(before.cards.map(c=>c[0]),['Signals','Pod failure signals','Workload warnings','Quota pressure','Container near limit','Node resource pressure']);
    assert.deepEqual(before.cards.slice(0,2).map(c=>c[1]),['50','50']);
    assert.match(before.cards[1][2],/restart threshold is \d+\.$/);
    assert.match(before.cards[3][2],/nearing hard limits/);
    assert.match(before.result,/^Showing \d+ of 50 .+ signals\.$/);
    if(negative) {
      // Reinsert an original only in the selection portion of the actual mixed caption.
      await p.getByText(before.result,{exact:true}).evaluate(el=>{
        el.firstChild.data=el.firstChild.data.replace(/^(Showing \d+ of \d+ )(.+)( signals\.)$/,'$1failure$3');
      });
      assert.match((await snapshot(p)).result,/ failure signals\.$/);
      // A producer-owned wrapper is not enough: mixed hints and counts must
      // still hold independently of the result caption.
      const restartCard=p.getByText('Pod failure signals',{exact:true}).locator('../..');
      await restartCard.locator('button').locator('..').evaluate(el=>el.setAttribute('aria-label',el.getAttribute('aria-label')+' nearing'));
      await restartCard.locator('h5').evaluate(el=>el.firstChild.data='failure');
      injected=true;
    }
  },true);
  if(negative) for(const diagnostic of ['rendered:signals:heading','attribute:signals:panel_other'])
    assert.ok(messages.includes(diagnostic+':namespace_list:actual_identity'));
  assert.equal(injected,negative); assert.equal(inspected,!negative);
  assert.equal(done.has('dashboard-signals'),!negative);
  assert.ok(messages.includes(negative?'rendered:signals:caption:namespace_list:actual_identity':'candidate:dashboard-signals:accepted:pixels'));
});

// Offline real shell, single shared identity registry, no promoted files.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rolldown} from 'rolldown';
import {main} from './scoped-capture.mjs';
import {denseSignals} from './dense-signals.fixture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';
const bundle=await rolldown({input:new URL('../src/components/resources/dashboard/signalTrends.testFixtures.ts',import.meta.url).pathname});
const built=await bundle.generate({format:'esm'}); await bundle.close();
const {trendFixture,queryFromTrendURL}=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'));
const context='invented-quartz', namespace='invented-meadow';
const compact=['validating','mutating','webhook'];
const limits=['command','scoped','activity','dashboard'];
function fixture(url,collisions) {
  switch(url.pathname) {
    case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    case '/api/status': return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context}};
    case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true}};
    case '/api/dataplane/revision': return {active:context,kind:'pods',namespace,known:true,revision:'7'};
    case '/api/namespaces': return {active:context,items:[namespace,...collisions].map(name=>({name}))};
    case '/api/dashboard/dataplane': {const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item; return {active:context,item:{plane,visibility,coverage,resources,dataplane}};}
    case '/api/dashboard/signals': return denseSignals(context,namespace,'invented-fern');
    case '/api/history/settings': return {context,policy:{enabled:true,retentionDays:30},signalHistoryCapability:{available:true},errorCode:''};
    case '/api/history/inventory': return {context,rules:[],nodes:[],namespaces:[],truncated:false};
    case '/api/history/signal-trends': {
      const dto=trendFixture(queryFromTrendURL(url.href,context));
      for(const group of ['severity','rules','nodes','namespaces']) for(const row of dto[group]) Object.assign(row.points[0],{severityDelta:{high:1,medium:2,low:1},confirmedChanges:4});
      return dto;
    }
    default: return {active:context,items:[]};
  }
}
const views=['cluster-dashboard','dashboard-signals','dashboard-history'];
for(const scenario of ['compact','limits','reinjected']) test(`operator dashboard rail: ${scenario}`,async t=>{
  const messages=[], visited=[];
  const log=console.log; t.mock.method(console,'log',message=>{messages.push(message); log(message);});
  const done=await main(url=>fixture(url,scenario==='limits'?[...compact,...limits]:compact),undefined,true,undefined,undefined,async(name,p,san)=>{
    const page=p.page();
    assert.ok(await page.getByTestId('nav-dashboard').last().isVisible());
    assert.ok(await page.getByRole('button',{name:/^Expand /}).count()>1);
    assert.equal(await page.getByTestId('nav-horizontalpodautoscalers').count(),0);
    assert.equal(await page.getByTestId('activity-panel-toggle').getAttribute('aria-label'),'Expand activity panel');
    const search=page.locator('header input[role="combobox"]');
    assert.equal(await search.getAttribute('placeholder'),'Search or command');
    for(const word of compact) assert.ok(san.originalMetadata(word));
    if(scenario==='compact' && name===views[0]) {
      // Positive control: expanded built navigation really contains all three
      // originals, not just machine ids that were never screenshot text.
      await page.getByRole('button',{name:'Expand Extensions',exact:true}).press('Enter');
      const nav=await page.getByTestId('nav-validatingwebhookconfigurations').innerText()+' '+await page.getByTestId('nav-mutatingwebhookconfigurations').innerText();
      assert.ok(compact.every(word=>nav.toLowerCase().includes(word)));
      await page.getByRole('button',{name:'Collapse Extensions',exact:true}).press('Enter');
      await page.locator('#dashboard-tab-dataplane').focus();
    }
    if(scenario==='limits') {
      // Real MUI portal outside the panel. Do not remove it or whitelist it.
      await page.getByTestId('activity-panel-toggle').hover();
      await page.getByRole('tooltip',{name:'Expand activity panel',exact:true}).waitFor();
    } else if(scenario==='reinjected') {
      const live=p.locator(name===views[0]?'tbody td:nth-child(2)':name===views[1]?'tbody td:nth-child(3)':'[data-legend-series]').first();
      await live.evaluate((el,v)=>el.textContent=v,compact[0]);
      await search.evaluate((el,v)=>el.value=v,compact[1]);
      await live.evaluate((el,v)=>el.setAttribute('title',v),compact[2]);
    }
    visited.push(name);
  },true);
  assert.deepEqual(visited,views);
  assert.deepEqual([...done],scenario==='compact'?views:[]);
  for(const view of ['dataplane','signals','history']) {
    if(scenario==='limits') for(const site of ['attribute:VIEW:header_search','rendered:VIEW:sidebar_nav','rendered:VIEW:sidebar_other','rendered:VIEW:page_other','attribute:VIEW:status_control'])
      assert.ok(messages.includes(site.replace('VIEW',view)+':namespace_list:actual_identity'),site);
    if(scenario==='reinjected') {
      const site={dataplane:'stat_value',signals:'row_resource',history:'history_legend'}[view];
      for(const [channel,owner] of [['rendered',site],['attribute',site],['attribute','header_search']])
        assert.ok(messages.includes(`${channel}:${view}:${owner}:namespace_list:actual_identity`));
    }
  }
});

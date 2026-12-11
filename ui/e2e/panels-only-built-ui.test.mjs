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
function fixture(url) {
  switch(url.pathname) {
    case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    case '/api/status': return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context}};
    case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true}};
    case '/api/dataplane/revision': return {active:context,kind:'pods',namespace,known:true,revision:'7'};
    case '/api/namespaces': return {active:context,items:[namespace].map(name=>({name}))};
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
test('standalone startup: real three-view page PNG/OCR and independent privacy holds', async t=>{
  const messages=[];
  const log=console.log; t.mock.method(console,'log',message=>{messages.push(message); log(message);});
  for(const tainted of [null,...views]) {
    messages.length=0;
    const visited=[];
    const done=await main(fixture,undefined,true,undefined,undefined,async(name,p,san)=>{
      const page=p.page();
      assert.equal(new URL(page.url()).pathname,'/__capture_panels__/');
      assert.equal(await page.locator('header.MuiAppBar-root,header input[role="combobox"],.MuiDrawer-paper,[data-testid="settings-toggle"],[data-testid="nav-dashboard"],[data-testid="activity-panel"],[data-testid="activity-panel-toggle"]').count(),0);
      assert.ok(san.originalMetadata(namespace));
      if(name===tainted) {
        const target=p.locator(name===views[0]?'tbody td:nth-child(2)':name===views[1]?'[aria-label="Signal filters"] input[type="text"]':'[data-legend-series]').first();
        await target.evaluate((el,v)=>{if(el instanceof HTMLInputElement) el.value=v; else el.textContent=v;},namespace);
      }
      visited.push(name);
    },true,true);
    assert.deepEqual(visited,views);
    assert.deepEqual([...done],views.filter(v=>v!==tainted));
    if(tainted===views[1]) assert.ok(messages.includes('candidate:dashboard-signals:held:filter_query_rejected'));
    const site=['rendered:dataplane:stat_value',null,'rendered:history:history_legend'][views.indexOf(tainted)];
    if(site) assert.ok(messages.some(m=>m.startsWith(site+':')),site);
    for(const view of done) assert.ok(messages.includes(`candidate:${view}:accepted:pixels`));
  }
});

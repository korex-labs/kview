import test from 'node:test';
import assert from 'node:assert/strict';
import {rolldown} from 'rolldown';
import {renderedFindings} from './warm-shell.mjs';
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
    case '/api/namespaces': return {active:context,items:[namespace,'invented-slate'].map(name=>({name}))};
    case '/api/dashboard/dataplane': {const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item; return {active:context,item:{plane,visibility,coverage,resources,dataplane}};}
    case '/api/dashboard/signals': {
      const dto=denseSignals(context,namespace,'invented-fern');
      ['inferred','opt-in'].forEach((name,i)=>Object.assign(dto.item.signals.items[i],{name,resourceName:name}));
      return dto;
    }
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
const snapshot='Dataplane snapshot view. Resource totals and signals use cached namespace list snapshots only; unknown namespaces are not inferred.', history='Stored cached history for the active context. Collection is opt-in via Settings → Dataplane → History; opening History does not collect samples or refresh caches.';
// Populated fallback inventory, independent of any real identity. Heading help,
// saved-view actions, panel headings and the four standard gauge hints are literals.
// Metric hints include node freshness / configured restart threshold. Source gauges,
// select values, chart descriptors and timestamp/storage chip titles are data-bearing
// or composed; none of those families is a copy exemption. Capture HTML #root and
// its main have no scanned attributes on their own in the unmodified entry.
const inventories=[
  ['panel_other:aria-label:gauge_hint','panel_other:aria-label:metric_hint','panel_other:aria-label:section_hint'],
  ['page_other:aria-label:saved_view_button','page_other:aria-label:saved_view_wrapper','panel_other:aria-label:metric_hint','panel_other:aria-label:section_hint','panel_other:value:select_input'],
  ['panel_other:aria-label:history_chart','panel_other:aria-label:history_diagnostics','panel_other:aria-label:history_hint','panel_other:aria-label:history_legend_table','panel_other:title:history_diagnostic_chip','panel_other:value:select_input'],
];
const owner=['dataplane','signals','history'];
test('standalone attribute inventory, exact branch copy and strict producer negatives',async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m));
  for(const taint of [false,true]) {
    messages.length=0; const visited=[];
    const done=await main(fixture,async(name,p)=>{
      const i=views.indexOf(name);
      const expectedHeading=i===2?(taint?snapshot:'Recording requires explicit settings consent. Opening this view reads retained observations only.'):'Resource and signal totals use observed namespace snapshots only.';
      assert.equal(await p.page().locator('[data-testid="cluster-dashboard"] > div:first-child > h6 + span').getAttribute('aria-label'),expectedHeading);
    },true,undefined,undefined,async(name,p,san)=>{
      const i=views.indexOf(name), page=p.page(), heading=page.locator('#root > main > [data-testid="cluster-dashboard"] > div:first-child > h6 + span');
      // The dashboard header persists across Dataplane → Signals. Remove only
      // our previous fault, and restore the literal to exercise Signals independently.
      if(i===1) {
        assert.equal(await heading.getAttribute('aria-label'),taint?snapshot+' altered':'Resource and signal totals use observed namespace snapshots only.');
        if(taint) await page.locator('#root').evaluate(e=>e.removeAttribute('title'));
        await heading.evaluate((e,v)=>e.setAttribute('aria-label',v),snapshot);
      }
      assert.equal(await heading.getAttribute('aria-label'),i===2?history:snapshot);
      const codes=[];
      await renderedFindings(page,owner[i],null,{originalMetadata:()=>({source:'fixture',role:'fixture'})},[],m=>codes.push(m));
      const inventory=codes.filter(m=>m.startsWith('attribute_site:')).map(m=>m.split(':').slice(2,-2).join(':')).sort();
      assert.deepEqual(inventory,[...inventories[i],'page_other:aria-label:heading_hint','page_other:aria-label:heading_hint_button'].sort());
      assert.equal(san.originalMetadata(i===2?'opt-in':'inferred').source,'signals');
      if(taint) {
        if(i===0) { // Exact copy on the capture root and on an unclassified panel element.
          await p.evaluate((e,v)=>{e.setAttribute('alt',v);e.setAttribute('aria-label',v);},snapshot);
          await page.locator('#root').evaluate((e,v)=>e.title=v,snapshot);
          await heading.evaluate((e,v)=>e.setAttribute('aria-label',v+' altered'),snapshot);
        } else if(i===1) { // An exact static string on the data-dependent restart metric.
          await p.locator('.MuiPaper-outlined').filter({hasText:'Pod failure signals'}).first().locator('span[aria-label]').first().evaluate((e,v)=>e.setAttribute('aria-label',v),snapshot);
        } else { // Both known identities occur only in closed tooltip metadata.
          await heading.evaluate((e,v)=>e.setAttribute('aria-label',v),snapshot);
          await p.locator('[aria-label="History diagnostics"] .MuiChip-root[title]').first().evaluate((e,v)=>e.title=v,history);
        }
      }
      visited.push(name);
    },true,true);
    assert.deepEqual(visited,views); assert.deepEqual([...done],taint?views.slice(1):views,messages.join('\n'));
    assert.deepEqual(messages.filter(m=>m.startsWith('candidate:')),views.map((v,i)=>`candidate:${v}:${taint && i===0?'held:attribute_rejected':'accepted:pixels'}`));
    if(taint) for(const key of ['dataplane:page_other:title:capture_root','dataplane:panel_other:alt:unknown','dataplane:panel_other:aria-label:unknown'])
      assert.ok(messages.includes(`attribute_site:${key}:signals:actual_identity`),key);
  }
});

test('eligible producers remain strict for credentials, focus and a real open portalled tooltip',async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m));
  const visited=[];
  const done=await main(fixture,undefined,true,undefined,undefined,async(name,p)=>{
    const i=views.indexOf(name);
    if(i===2) {
      const heading=p.page().locator('[data-testid="cluster-dashboard"] > div:first-child > h6 + span');
      await heading.hover();
      const popup=p.page().getByRole('tooltip');
      await popup.waitFor({state:'visible'});
      assert.equal(await popup.innerText(),history);
      assert.equal(await p.getByRole('tooltip').count(),0);
    } else {
      const wrapper=p.locator('.MuiPaper-outlined > div:first-child > .MuiTypography-caption + span:has(> button[aria-label="More information"])').first();
      await wrapper.evaluate((el,v)=>el.setAttribute('aria-label',v),i===0?'a'.repeat(48):snapshot);
      if(i===1) await wrapper.locator('button').focus();
    }
    visited.push(name);
  },true,true);
  assert.deepEqual(visited,views,messages.join('\n')); assert.deepEqual([...done],[]);
  assert.ok(messages.includes('attribute_site:dataplane:panel_other:aria-label:metric_hint:credential:unknown'));
  assert.ok(messages.includes('attribute_site:signals:panel_other:aria-label:metric_hint:signals:actual_identity'));
  assert.ok(messages.some(m=>/^candidate:dashboard-history:held:text(?:_and_attribute)?_rejected$/.test(m)),messages.join('\n'));
});

test('DOM-only inspection still holds closed tooltip metadata',async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m));
  const done=await main(fixture,undefined,true,undefined,undefined,async(name,p)=>{
    if(name===views[1]) await p.getByText('Pod failure signals',{exact:true}).locator('../..').locator('button').locator('..').evaluate((e,v)=>e.setAttribute('aria-label',v),snapshot);
    if(name===views[2]) await p.locator('[aria-label="History diagnostics"] > .MuiChip-root[title]').first().evaluate((e,v)=>e.title=v,history);
  },false,true);
  assert.deepEqual([...done],[views[0]]);
  for(const key of ['signals:panel_other:aria-label:metric_hint','history:panel_other:title:history_diagnostic_chip'])
    assert.ok(messages.includes(`attribute_site:${key}:signals:actual_identity`),key);
});

// Opt-in troubleshooting only: use the real bundle, never a backend or screenshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rolldown} from 'rolldown';
import {denseSignals} from './dense-signals.fixture.mjs';
import {main,privacyCategory} from './scoped-capture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';
const context='invented-quartz', namespace='invented-meadow';
for(const [enabled,optIn,scenario='clean'] of [[true,true],[false,true],[true,false],[true,true,'leak'],[true,true,'chrome'],[true,true,'label'],[true,true,'bootstrap'],[true,true,'pod-metrics'],[true,true,'bootstrap-leak'],[true,true,'catalog-leak']]) test(`built scoped shell: cold off, warm recording ${enabled}, policy opt-in ${optIn}, ${scenario}`,async()=>{
  const shellCase=['pod-metrics','bootstrap','bootstrap-leak','catalog-leak'].includes(scenario);
  const identity=scenario==='pod-metrics'?'containers':shellCase?'revision':scenario==='chrome'?'signals':scenario==='clean' && enabled && optIn?'deployed':'resourcename';
  const messages=[]; const log=console.log; console.log=s=>{messages.push(s);log(s);};
  try {
  const seen=new Set(), unexpected=new Set();
  let state, trends=0, warmSettings=0, coldSettings=0, signalReads=0;
  const bundle=await rolldown({input:new URL('../src/components/resources/dashboard/signalTrends.testFixtures.ts',import.meta.url).pathname});
  const built=await bundle.generate({format:'esm'}); await bundle.close();
  const {trendFixture,queryFromTrendURL}=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'));
  const views=await main((url,source)=>{
    const path=url.pathname; seen.add(path); if(path==='/api/dashboard/signals') signalReads++;
    if(path==='/api/contexts') return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    if(path==='/api/status') return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context},checkedAt:new Date().toISOString()};
    if(path==='/api/namespaces') return {active:context,items:Array.from({length:612},(_,i)=>({name:i===0?namespace:i===1&&!shellCase?identity:i===2?'restartsign':`fixture-scope-${i}`,uid:`fixture-scope-uid-${i}`,phase:'Active'}))};
    const meta={revision:'7',freshness:'fresh',coverage:'complete',degradation:'none',completeness:'complete',state:'ready'};
    if(path.endsWith('/podmetrics')) return {active:context,observed:1700000030,meta,items:[{uid:'invented-uid',namespace,name:'invented-seed',windowSec:15,capturedAt:1700000030,containers:[{name:'invented-sidecar',cpuMilli:987,memoryBytes:3456}]}]};
    if(path.endsWith('/pods')) return {active:context,observed:1700000030,meta,items:[{uid:'invented-uid',createdAt:1700000000,namespace,name:'invented-seed',phase:'Running',ready:'1/1',restarts:1,ageSec:30,lastEvent:{type:'Normal',reason:'Started',lastSeen:1700000001}}]};
    if(path==='/api/dataplane/revision') {assert.equal(source,'cold');return {active:context,kind:'pods',namespace,known:true,revision:'7'};}
    if(path==='/api/dataplane/metrics/status') {assert.equal(source,'cold'); return {active:context,enabled:true,capability:{installed:true,allowed:true,lastProbedAt:new Date().toISOString()}};}
    if(path==='/api/dataplane/signals/catalog') {assert.equal(source,'cold');return {active:context,items:[{type:'pod_restarts',label:'Pod restarts',defaultEnabled:true,effectivePriority:1}]};}
    if(path==='/api/history/settings') {
      if(source==='warm') warmSettings++; else coldSettings++;
      return {context,policy:{enabled:source==='warm'?enabled:false,retentionDays:30},signalHistoryCapability:{available:true},errorCode:''};
    }
    if(path==='/api/history/inventory') return {context,rules:[{key:'synthetic_rule',label:'invented-rule'}],nodes:[{key:JSON.stringify(['synthetic-worker','synthetic-uid']),label:'synthetic-worker'}],namespaces:[{key:namespace,label:namespace}],truncated:false};
    if(path==='/api/history/signal-trends') {
      assert.equal(source,'warm'); trends++;
      const trend=trendFixture(queryFromTrendURL(url.href,context));
      for(const group of ['severity','rules','nodes','namespaces']) for(const row of trend[group]) Object.assign(row.points[0],{severityDelta:{high:1,medium:2,low:1},confirmedChanges:4});
      return trend;
    }
    const {plane,visibility,coverage,resources,dataplane,signals,derived}=readyDashboardResponse().item;
    if(path==='/api/dashboard/dataplane') return {active:context,item:{plane,visibility,coverage,resources,dataplane,...(scenario==='pod-metrics'?{usage:{podCpuMilli:321,podMemoryBytes:1048576,podsWithMetrics:7,namespaces:2,nodeCpuMilli:456,nodeMemoryBytes:2097152,nodesSampled:3}}:{})}};
    if(path==='/api/dashboard/signals') {
      const dto=denseSignals(context,namespace,identity);
      if(scenario==='label') dto.item.signals.filters.find(f=>f.category==='tag').label='Newest';
      return dto;
    }
    unexpected.add(path); throw Error('Unmodelled fixture read');
  },async(name,panel,san)=>{
    if(name==='cluster-dashboard' && scenario==='bootstrap') assert.equal(await panel.getByText('Cluster usage',{exact:true}).count(),0);
    if(name==='cluster-dashboard' && scenario==='pod-metrics') {
      await panel.getByText('321m',{exact:true}).waitFor();
      await panel.getByText('456m',{exact:true}).waitFor();
      const denied=await panel.page().evaluate(async()=>{
        const {contexts}=await (await fetch('/api/contexts')).json();
        const base='/api/namespaces/'+encodeURIComponent(contexts[0].namespace);
        const paths=['/podmetrics','/podmetrics','/pods','/pods?refresh=auto','/pods?refresh=manual','/pods?refresh=revision','/podmetrics/extra','/unknown-metrics'];
        return Promise.all(paths.map(async path=>{const r=await fetch(base+path);return [r.status,await r.json()];}));
      });
      assert.deepEqual(denied,Array(8).fill([403,{error:'Unavailable in capture'}]));
    }
    if(name!=='dashboard-signals') return;
    const row=await panel.locator('tbody tr').first().innerText();
    const alias=row.match(/\b[a-z][a-z-]*-\d{3,}\b/g)?.find(a=>san.restoreForRequest(a)===identity);
    assert.ok(alias && san.isAlias(alias) && san.restoreForRequest(alias)===identity);
    if(scenario==='label') {
      const page=panel.page();
      await page.getByRole('group',{name:'Signal filters'}).getByRole('button',{name:/Top priority/i}).click();
      const menu=page.getByRole('dialog');
      const option=menu.getByRole('button',{name:/\[redacted\], 10$/i});
      await option.waitFor();
      const marker=option.getByText('[redacted]',{exact:true});
      await marker.evaluate(el=>{el.textContent='Newest';}); // synthetic original
      assert.equal(privacyCategory(await page.locator('body').innerText(),san),'known_original');
      await option.getByText('Newest',{exact:true}).evaluate(el=>{el.textContent='[redacted]';});
      assert.equal(privacyCategory(await page.locator('body').innerText(),san),null);
      await page.keyboard.press('Escape');
    }
    assert.equal(privacyCategory(row,san),null);
    assert.equal(privacyCategory(row.replace(alias,identity),san),'known_original');
  },optIn,async p=>{
    if(scenario==='leak') {
      const before=signalReads;
      const retries=await p.page().evaluate(async()=>Promise.all([1,2].map(async()=>{
        const r=await fetch('/api/dashboard/signals'); return [r.status,await r.json()];
      })));
      assert.deepEqual(retries,Array(2).fill([403,{error:'Unavailable in capture'}]));
      assert.equal(signalReads,before);
    }
    const visible = !optIn ? /^Could not verify local History settings/ : !enabled ? /^Signal history is off for this context/ : null;
    if(visible) await p.getByText(visible).waitFor({state:'visible'});
    state = visible ? 'held' : 'render';
  },shellCase?(pathname,json)=>{
    if(scenario==='bootstrap-leak' && pathname==='/api/dataplane/metrics/status') json.revision=true;
    if(scenario==='catalog-leak' && pathname==='/api/dataplane/signals/catalog') json.items[0].label=identity;
  }:scenario==='leak'?(pathname,json)=>{
    if(pathname==='/api/dashboard/signals') json.item.signals.items[0].resourceName=identity;
  }:undefined);
  assert.deepEqual([...unexpected],[]);
  if(scenario==='pod-metrics') {
    assert.deepEqual([...views],['cluster-dashboard','dashboard-signals','dashboard-history']);
    assert.ok(![...seen].some(p=>p.endsWith('/pods') || p.endsWith('/podmetrics')));
  }
  if(shellCase) {
    assert.ok(messages.includes('metadata_passed'));
    assert.ok(seen.has('/api/dataplane/metrics/status')); assert.ok(seen.has('/api/dataplane/signals/catalog'));
    if(scenario==='bootstrap-leak') {assert.deepEqual([...views],[]);assert.ok(messages.includes('route:metrics_status:site:dynamic_key:*:actual_identity'));return;}
    if(scenario==='catalog-leak') {assert.deepEqual([...views],['cluster-dashboard','dashboard-signals']);assert.ok(messages.includes('route:signal_catalog:payload:known_original:signals'));return;}
  }
  if(scenario==='chrome') {assert.equal(views.size,0);assert.ok(messages.some(m=>/^(navigation|header|panel|page|table):known_original:namespace_list$/.test(m)));return;}
  if(scenario==='leak') {
    assert.deepEqual([...views],['cluster-dashboard','dashboard-history']);
    assert.equal(messages.filter(m=>m==='route:signals:payload:known_original:namespace_list').length,1);
    assert.ok(!messages.some(m=>['panel_loading','panel_evidence_missing','page_error'].includes(m)||m.endsWith('_alert')));return;
  }
  assert.equal(state,enabled&&optIn?'render':'held');
  assert.equal(warmSettings>0,optIn); assert.equal(coldSettings,0);
  assert.equal(views.size,enabled&&optIn?3:2);
  assert.equal(views.has('dashboard-history'),enabled&&optIn);
  assert.equal(trends>0,enabled&&optIn);
  } finally {console.log=log;}
});

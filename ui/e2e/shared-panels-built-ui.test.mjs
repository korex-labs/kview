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
    case '/api/namespaces': return {active:context,items:[namespace,'dashboard'].map(name=>({name}))};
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
test('shared standalone dashboard copy: exact heading and tablist label; originals still hold', async t=>{
  const messages=[];
  const log=console.log; t.mock.method(console,'log',message=>{messages.push(message); log(message);});
  for(const taint of [false,true]) {
    messages.length=0;
    const inspected=[], visited=[];
    const done=await main(fixture,async(name,p)=>{
      const root=p.page().getByTestId('cluster-dashboard');
      assert.equal(await root.getByRole('heading',{name:'Cluster overview',exact:true}).count(),1);
      assert.equal(await root.getByRole('tablist').getAttribute('aria-label'),'Overview sections');
      if(name===views[1]) {
        const button=root.getByRole('button',{name:'Save current view',exact:true});
        assert.equal(await button.getAttribute('aria-label'),'Save current view');
        assert.equal(await button.locator('..').getAttribute('aria-label'),'Save current view');
      }
      inspected.push(name);
    },true,undefined,undefined,async(name,p,san)=>{
      const page=p.page(), root=page.getByTestId('cluster-dashboard');
      assert.equal(new URL(page.url()).pathname,'/__capture_panels__/');
      assert.equal(san.originalMetadata('dashboard').role,'actual_identity');
      const heading=root.locator(':scope > div:first-child > h6'), tabs=root.getByRole('tablist');
      if(name===views[0]) {
        assert.equal(await heading.textContent(),'Cluster dashboard');
        assert.equal(await tabs.getAttribute('aria-label'),'Dashboard sections');
      }
      if(taint) {
        // Exact producer strings at a real data site are not static copy.
        const cell=p.locator(name===views[0]?'tbody td:nth-child(2)':name===views[1]?'tbody td:nth-child(3)':'[data-legend-series]').first();
        if(name!==views[1]) await cell.evaluate(el=>el.textContent='Cluster dashboard');
        if(name!==views[0]) await cell.evaluate(el=>el.setAttribute('title','Dashboard sections'));
        // A non-exact value at the right site must not be overwritten either.
        if(name===views[2]) {
          await heading.evaluate(el=>el.textContent='Other dashboard');
          await tabs.evaluate(el=>el.setAttribute('aria-label','Other dashboard sections'));
        }
      }
      visited.push(name);
    },true,true);
    assert.deepEqual(visited,views);
    assert.deepEqual([...done],taint?[]:views);
    assert.deepEqual(inspected,taint?[]:views);
    const rejections=['held:text_rejected','held:attribute_rejected','held:text_and_attribute_rejected'];
    views.forEach((name,i)=>assert.ok(messages.includes(`candidate:${name}:${taint?rejections[i]:'accepted:pixels'}`)));
    if(taint) for(const diagnostic of ['rendered:dataplane:stat_value','attribute:signals:row_resource','rendered:history:history_legend','attribute:history:history_legend','rendered:history:dashboard_heading','attribute:history:dashboard_tablist'])
      assert.ok(messages.includes(diagnostic+':namespace_list:actual_identity'),diagnostic);
  }
});


// Exercise the shared runner with every producer branch populated, not just the
// label-side information hints that are present when all measurements are zero.
test('Dataplane positive gauge segments keep their data and reject reinjected text and titles', async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m));
  function positive(url, templateCollision) {
    const dto=fixture(url);
    if(url.pathname==='/api/dashboard/signals') for(const [i,name] of (templateCollision ? ['fresh hit','remaining duration'] : ['fresh hit']).entries()) Object.assign(dto.item.signals.items[i],{name,resourceName:name});
    if(url.pathname==='/api/dashboard/dataplane') {
      const d=dto.item.dataplane;
      Object.assign(d.requests,{total:10,freshHits:7,misses:3,hitRatio:70});
      Object.assign(d.traffic,{hydratedBytes:512,liveBytes:256});
      Object.assign(d.cache,{currentBytes:128,snapshotsStored:4,avgBytesPerSnapshot:32});
      Object.assign(d.execution,{runs:5,avgRunMs:15,maxRunMs:23,preemptions:1});
      d.sources=[{source:'manual',requests:5,freshHits:3,misses:2,fetches:2,errors:1}];
    }
    return dto;
  }
  const expected=['Served from cache: 7','Fetch required: 3','Restored payload: 512','Fetched payload: 256',
    'Stored payload: 128','Payload fetched this session: 256','Mean duration: 15','Gap to slowest run: 8',
    'manual served from cache: 3','manual retrieved: 2','manual failed: 1'];
  for(const mode of ['ordinary','template','text','title','actual']) {
    messages.length=0; let inspected=false;
    const done=await main(url=>positive(url,mode==='template'||mode==='title'),undefined,true,undefined,undefined,async(name,p,san)=>{
      if(name!==views[0]) return;
      const segment=p.getByLabel(expected[0],{exact:true});
      const section=segment.locator('../../../..');
      assert.deepEqual(await section.locator(':scope > div > div:nth-child(2) > div > div').evaluateAll(els=>els.map(el=>el.getAttribute('aria-label'))),expected);
      const summaries=section.locator(':scope > div > div:last-child');
      assert.deepEqual(await summaries.allTextContents(),['70.0% hit · 7/10 req','256 B live · 512 B restored','4 snapshots · 32 B avg','15ms avg · 23ms max · 1 preempt','60.0% hit · 3/5 req']);
      assert.equal(san.originalMetadata('Fresh Hit: 7')?.role,'actual_identity');
      if(mode==='text') await summaries.first().evaluate(el=>el.textContent='Fresh Hit: 7');
      if(mode==='template'||mode==='title') assert.equal(san.originalMetadata('Remaining duration to peak: 8')?.role,'actual_identity');
      if(mode==='title') await p.getByLabel(expected[7],{exact:true}).evaluate(el=>el.title='Remaining duration to peak: 8');
      // Isolate a late registry collision with a real, visible source. Do not
      // paraphrase that source even if it happens to be a dictionary word.
      if(mode==='actual') san.sanitizeResponse({resourceName:'manual'},'/api/dashboard/signals');
      inspected=true;
    },true,true);
    assert.equal(inspected,true,messages.join('\n'));
    const reason={ordinary:'accepted:pixels',template:'accepted:pixels',text:'held:text_rejected',title:'held:attribute_rejected',actual:'held:text_and_attribute_rejected'}[mode];
    assert.ok(messages.includes(`candidate:cluster-dashboard:${reason}`),messages.join('\n'));
    assert.equal(done.has(views[0]),mode==='ordinary'||mode==='template');
    if(mode==='actual') for(const code of ['plane_origin:rendered:panel_other:gauge_label:actual_source','plane_origin:attribute:panel_other:gauge_segment:actual_source']) assert.ok(messages.includes(code),messages.join('\n'));
    if(mode==='title') assert.ok(messages.includes('plane_origin:attribute:panel_other:gauge_segment:unknown'));
    if(mode==='title'||mode==='actual') assert.ok(messages.includes(`attribute_site:dataplane:panel_other:${mode==='title'?'title':'aria-label'}:gauge_segment:signals:actual_identity`));
  }
});

test('Dataplane simultaneous Signals identities: tile, chip and hint; chip count stays strict', async t=>{
  const originals=['configmaps','sampled','uptime'];
  function populated(url) {
    const dto=fixture(url);
    if(url.pathname==='/api/dashboard/signals') originals.forEach((name,i)=>Object.assign(dto.item.signals.items[i],{name,resourceName:name}));
    if(url.pathname==='/api/dashboard/dataplane') {
      dto.item.resources.configMaps=19;
      dto.item.dataplane.uptimeSec=120;
      dto.item.usage={podCpuMilli:321,podMemoryBytes:1048576,podsWithMetrics:7,namespaces:1,nodeCpuMilli:456,nodeMemoryBytes:2097152,nodesSampled:3};
    }
    return dto;
  }
  const messages=[], log=console.log;
  t.mock.method(console,'log',message=>{messages.push(message); log(message);});
  const count=(panel,label)=>panel.locator('.MuiChip-root').filter({has:panel.page().getByText(label,{exact:true})}).locator('.MuiChip-label > span > span:last-child > span:only-child');
  const tile=(panel,label)=>panel.getByText(label,{exact:true}).locator('+ h6');
  const hint='Cluster-wide CPU and memory rolled up from cached metrics.k8s.io snapshots. Pod totals sum across known namespaces; node totals sum across sampled nodes.';
  for(const taint of [false,true]) {
    messages.length=0;
    const done=await main(populated,async(name,p)=>{
      if(name!==views[0]) return;
      assert.equal(await tile(p,'ConfigMap count').textContent(),'19');
      assert.equal(await count(p,'Observed pod count').textContent(),'7');
      assert.equal(await count(p,'Observed node count').textContent(),'3');
      assert.equal(await count(p,'Session duration').textContent(),'2m');
      assert.equal(await p.getByLabel('CPU and memory totals from cached pod and node metrics.',{exact:true}).count(),1);
    },true,undefined,undefined,async(name,p,san)=>{
      if(name!==views[0]) return;
      for(const identity of originals) assert.equal(san.originalMetadata(identity).role,'actual_identity');
      assert.equal(await tile(p,'ConfigMaps').textContent(),'19');
      assert.equal(await p.getByLabel(hint,{exact:true}).count(),1);
      assert.equal(await count(p,'Uptime').textContent(),'2m');
      assert.equal(await count(p,'Nodes sampled').textContent(),'3');
      const target=count(p,'Pods sampled');
      assert.equal(await target.textContent(),'7');
      if(taint) await target.evaluate((el,text)=>el.textContent=text,originals[1]);
    },true,true);
    assert.deepEqual([...done],taint?views.slice(1):views);
    if(taint) assert.ok(messages.includes('rendered:dataplane:chip_value:signals:actual_identity'));
    assert.deepEqual(messages.filter(m=>m.startsWith('candidate:')),views.map((v,i)=>`candidate:${v}:${taint && !i?'held:text_rejected':'accepted:pixels'}`));
  }
});

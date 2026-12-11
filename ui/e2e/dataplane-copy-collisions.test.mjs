import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {rolldown} from 'rolldown';
import {JSDOM} from 'jsdom';
import {populated} from './scoped-quality.mjs';
import {ApiSanitizer} from './sanitizer.ts';
import {main,privacyCategory} from './scoped-capture.mjs';
import {sites} from './warm-shell.mjs';
import {planeSelectors} from './dataplane-provenance.mjs';
import {prepareWarmCopy} from './warm-rendered-copy.mjs';
import {denseSignals} from './dense-signals.fixture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';

// Derive the bounded inventory independently of the capture catalog. Only
// literal props on the populated producer, not interpolated values, count.
test('product literal matrix: every exact caption, heading, stat, chip and hint has a clean plan or is the OCR anchor', async()=>{
  const source=readFileSync(new URL('../src/components/resources/dashboard/DashboardDataplaneTab.tsx',import.meta.url),'utf8')
    .split('export default function DashboardDataplaneTab')[1];
  const labels=new Set([
    ...Array.from(source.matchAll(/(?:label|title|hint)="([^"]+)"/g),m=>m[1]),
    ...Array.from(source.matchAll(/\["([^"]+)", resources\./g),m=>m[1]),
    ...Array.from(source.matchAll(/<Typography[^>]*>([^<{]+)<\/Typography>/g),m=>m[1]),
    'Explain',
  ]);
  assert.ok(labels.size>=70 && labels.has('LimitRanges') && labels.has('Known Resources'));
  for(const label of labels) {
    const san=new ApiSanitizer(); san.sanitizeResponse({name:label},'/api/dashboard/signals');
    const classify=value=>privacyCategory(value,san);
    assert.ok(classify(label));
    const copies=[];
    await prepareWarmCopy({evaluate:async(_fn,plan)=>{
      copies.push(...(plan.replacements??[]),...(plan.plans??[]).flatMap(section=>section.labels));
    }},'cluster-dashboard',classify);
    const replacement=copies.find(([from,to])=>from===label && to)?.[1];
    if(label==='Known Resources') assert.equal(replacement,undefined);
    else {assert.ok(replacement,label); assert.equal(classify(replacement),null,label);}
  }
});

test('alternate captions do not supply coverage, totals or resource-heading evidence',()=>{
  const dom=new JSDOM(`<main><div class="MuiPaper-root MuiPaper-outlined"><div><span class="MuiTypography-caption"></span></div><h5 class="MuiTypography-h5"></h5></div><div class="MuiPaper-root">Known Resources<h6 class="MuiTypography-h6">11</h6></div></main>`,{runScripts:'outside-only'});
  try {
    const w=dom.window, root=w.document.querySelector('main');
    w.Element.prototype.getBoundingClientRect=()=>({left:0,top:0,right:10,bottom:10,width:10,height:10});
    const check=()=>w.eval(`(${populated})`)(root,'dataplane');
    for(const caption of ['Namespace inclusion','Included scopes']) {
      root.querySelector('span').textContent=caption;
      for(const [ratio,ok] of [['1 / 2',true],['1 / 3',false],['3 / 2',false],['0 / 0',false],['—',false]]) {
        root.querySelector('h5').textContent=ratio; assert.equal(check(),ok);
      }
    }
    root.querySelector('h5').textContent='1 / 1'; root.querySelector('h6').textContent='0'; assert.equal(check(),false);
    root.querySelector('h6').textContent='11'; root.lastChild.firstChild.data='Other totals'; assert.equal(check(),false);
  } finally {dom.window.close();}
});

const bundle=await rolldown({input:new URL('../src/components/resources/dashboard/signalTrends.testFixtures.ts',import.meta.url).pathname});
const built=await bundle.generate({format:'esm'}); await bundle.close();
const {trendFixture,queryFromTrendURL}=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'));
const views=['cluster-dashboard','dashboard-signals','dashboard-history'];
const context='invented-quartz', namespace='invented-meadow';
const conflicts=['scope','coverage','unhealthy','explain'];
function fixture(url) {
  switch(url.pathname) {
    case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    case '/api/status': return {active:context,ok:true,backend:{ok:true},cluster:{ok:true,context}};
    case '/api/namespaces': return {active:context,items:[{name:namespace}]};
    case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true}};
    case '/api/dataplane/revision': return {active:context,kind:'pods',namespace,known:true,revision:'7'};
    case '/api/dashboard/dataplane': {
      const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item;
      return {active:context,item:{plane,visibility,coverage,resources,dataplane}};
    }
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

test('three built panels: clean pixels, shared-registry mixed hints, and wrong-site holds',async t=>{
  const messages=[],log=console.log;
  t.mock.method(console,'log',message=>{messages.push(message); log(message);});
  for(const mode of ['baseline','collisions','negative']) {
    const taint=mode==='negative';
    messages.length=0;
    let ratio, values, inspected=false;
    const visited=[];
    const cells=p=>p.locator('tbody td:nth-child(2)').allTextContents();
    const done=await main(fixture,async(name,p)=>{
      if(name!=='cluster-dashboard') return;
      if(mode==='baseline') return;
      assert.deepEqual(await cells(p),values);
      assert.equal(await p.getByText('Namespace inclusion',{exact:true}).locator('../..').locator('h5').textContent(),ratio);
      for(const copy of ['Inventory status','Extent of observation','Namespace count / not healthy','Show details'])
        assert.equal(await p.getByText(copy,{exact:true}).count(),1,copy);
      inspected=true;
    },true,undefined,undefined,async(name,p,san)=>{
      visited.push(name);
      if(name==='dashboard-signals') {
        // Both tooltip producers are mixed: a configured threshold, and an API
        // note with a literal fallback. DOM equality cannot establish origin.
        const hint=await p.getByText('Pod failure signals',{exact:true}).locator('../..').locator('button').locator('..').getAttribute('aria-label');
        assert.match(hint,/cached data\. Restart threshold: \d+\.$/);
        if(taint) await p.locator('tbody td:nth-child(3)').first().evaluate(el=>el.title='Scope And Freshness');
      }
      if(name==='dashboard-history' && taint) await p.locator('[data-legend-series]').first().evaluate(el=>el.title='Scope And Freshness');
      if(name!=='cluster-dashboard') return;
      // Isolate rendered copy from unrelated DTO/schema conflicts, using the
      // actual capture registry and page gate after normal offline preflight.
      for(const name of mode==='baseline'?[]:conflicts) {
        san.sanitizeResponse({resourceName:name},'/api/dashboard/signals');
        assert.equal(san.originalMetadata(name)?.role,'actual_identity');
      }
      values=await cells(p);
      ratio=await p.getByText('Known namespace scope',{exact:true}).locator('../..').locator('h5').textContent();
      if(taint) await p.locator('tbody td:nth-child(2)').first().evaluate(el=>el.textContent='Scope And Freshness');

    },true,true);
    assert.deepEqual(visited,views);
    if(mode==='baseline') {
      assert.deepEqual([...done],views);
      assert.deepEqual(messages.filter(m=>m.startsWith('candidate:')),views.map(v=>`candidate:${v}:accepted:pixels`));
      continue;
    }
    assert.equal(inspected,!taint);
    assert.deepEqual([...done],taint?[]:views);
    const expected=taint?['held:text_rejected','held:attribute_rejected','held:attribute_rejected']:views.map(()=>'accepted:pixels');
    assert.deepEqual(messages.filter(m=>m.startsWith('candidate:')),views.map((v,i)=>`candidate:${v}:${expected[i]}`));

    if(taint) for(const key of ['signals:row_resource','history:history_legend']) assert.ok(messages.includes(`attribute:${key}:signals:actual_identity`),key);
    if(taint) assert.ok(messages.includes('rendered:dataplane:stat_value:signals:actual_identity'));
  }
});

// Supply originals in a preflight response, never through a post-launch registry
// or DOM mutation. The immutable heading doubles as the required pixel anchor.
test('production-order Dataplane selection and finite-template holds',async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m));
  const clean=['cluster usage','aggregate utilization','configmaps','configmap count','rolled up','totals from cached'];
  for(const [ids,reason] of [[clean,'accepted:pixels'],[['Known Resources'],'held:text_rejected'],[[...clean,'CM total','Cluster consumption','Processor and RAM consumption'],'held:text_and_attribute_rejected']]) {
    messages.length=0; let observed=false;
    function transport(url) {
      const dto=fixture(url);
      if(url.pathname==='/api/dashboard/signals') ids.forEach((v,i)=>{const row=dto.item.signals.items[i];row.name=row.resourceName=v;});
      if(url.pathname==='/api/dashboard/dataplane') dto.item.usage={podCpuMilli:321,podMemoryBytes:1048576,podsWithMetrics:7,namespaces:1,nodesSampled:3};
      return dto;
    }
    // main shortens fixture settling. For the positive Dataplane path, allow
    // the live dwell before copy without touching the browser or the registry.
    const settle=reason==='accepted:pixels' ? async name=>{
      if(name===views[0]) await new Promise(resolve=>setTimeout(resolve,30000));
    } : undefined;
    const done=await main(transport,async(name,p,san)=>{
      if(name!==views[0]) return;
      assert.ok(ids.every(v=>san.originalMetadata(v)?.role==='actual_identity'));
      assert.equal(await p.page().locator('[role=tooltip],.MuiTooltip-popper').count(),0);
      assert.equal(await p.getByText('CM total',{exact:true}).count(),1);
      const hint=p.locator('[data-capture-section="usage"] h6 + span');
      assert.equal(await hint.getAttribute('aria-label'),'Processor and RAM consumption across observed pods and nodes.');
      assert.equal(await hint.evaluate(el=>el.matches(':hover,:focus-within,[aria-describedby]')),false);
      observed=true;
    },true,undefined,undefined,settle,true,true);
    assert.ok(messages.includes('metadata_passed'));
    assert.ok(messages.includes('candidate:cluster-dashboard:'+reason),messages.join('\n'));
    assert.equal(observed,reason==='accepted:pixels'); assert.equal(done.has(views[0]),observed);
    if(reason==='held:text_rejected') assert.ok(messages.includes('plane_origin:rendered:heading:section_heading:producer_template'));
    if(reason==='held:text_and_attribute_rejected') for(const code of ['chrome:suspect_pattern:unknown','plane_origin:rendered:heading:section_heading:producer_template','plane_origin:rendered:caption:tile_caption:producer_template','plane_origin:attribute:panel_other:section_hint:producer_template']) assert.ok(messages.includes(code),code);
  }
});

// Inventory direct visible text nodes, not aggregate textContent on wrappers.
// A new fallback owner must be reviewed, not silently treated as a gauge label.
test('concentrated Dataplane producer collisions and unowned readings',async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m));
  const ids=['cluster usage','aggregate utilization','configmaps','configmap count','nodes total','node count',
    'rolled up','totals from cached','traffic mix','byte distribution','served from cache','fresh hits','10 req','hit/miss'];
  function data(url){
    const dto=fixture(url);
    if(url.pathname==='/api/dashboard/dataplane'){
      const it=dto.item,d=it.dataplane;
      it.usage={podCpuMilli:321,podMemoryBytes:1048576,podsWithMetrics:7,namespaces:1,nodesSampled:3,note:'4869s'};
      it.resources.configMaps=5193; it.coverage.enrichmentTargets=2;
      Object.assign(d.requests,{total:10,freshHits:7,misses:3,hitRatio:70});
      d.sources=[{source:'manual',requests:5,fetches:2,errors:1}];
    }
    return dto;
  }
  for(const negative of [false,true]){
    messages.length=0; let tested=false, setupError;
    const done=await main(data,async(name,p)=>{
      if(name!==views[0]) return;
      try {
        for(const s of ['Cluster consumption','CM total','Observed node total','Transfer breakdown','Manual cache outcomes','70.0% cache hits · requests: 7/10'])
          assert.equal(await p.getByText(s,{exact:true}).count(),1,s);
        assert.equal(await p.getByLabel('Reads without fetching: 7',{exact:true}).count(),1);
        assert.equal(await p.getByLabel('Processor and RAM consumption across observed pods and nodes.',{exact:true}).count(),1);
        tested=true;
      } catch(e){ setupError=e; throw e; }
    },true,undefined,undefined,async(name,p,san)=>{
      if(name!==views[0]) return;
      try {
        const owners=await p.evaluate((root,{sites,planeSelectors})=>{
          const counts={}; const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
          while(walker.nextNode()){
            const n=walker.currentNode,el=n.parentElement;
            if(!n.data.trim() || !el.checkVisibility({visibilityProperty:true}) || !el.getClientRects().length) continue;
            if(sites.find(([,s])=>el.closest(s))?.[0]!=='panel_other') continue;
            const key=planeSelectors.find(([,s])=>el.matches(s))?.[0]??'unknown';counts[key]=(counts[key]??0)+1;
          } return counts;
        },{sites,planeSelectors});
        assert.deepEqual(owners,{usage_heading:2,gauge_label:5,gauge_summary:5});
        for(const id of [...ids,...(negative?['manual','5193','unowned fixture','4869s']:[])]) san.captureIdentity(id,'name');
        if(negative){
          await p.locator('[data-capture-section="stats"] > div:nth-child(3)').evaluate(el=>el.append(document.createTextNode('unowned fixture')));
        }
      } catch(e){ setupError=e; throw e; }
    },true,true);
    if(setupError) throw setupError;
    assert.equal(tested,!negative,messages.join('\n'));
    assert.equal(done.has(views[0]),!negative,messages.join('\n'));
    assert.ok(messages.includes(`candidate:cluster-dashboard:${negative?'held:text_and_attribute_rejected':'accepted:pixels'}`),messages.join('\n'));
    if(negative) for(const end of ['rendered:panel_other:unknown:unknown','rendered:panel_other:gauge_label:actual_source','rendered:heading:tile_value:numeric','rendered:panel_chip:usage_note:api_note','attribute:panel_other:gauge_segment:actual_source']) assert.ok(messages.includes('plane_origin:'+end),messages.join('\n'));
  }
});

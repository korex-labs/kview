// Runner-only collision tests. No transport, tokens or identity registry in the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiSanitizer} from './sanitizer.ts';
import {checkedPayload, checkedRoutePayload, main, privacyCategory, project, verifyOCRText} from './scoped-capture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';
const url=p=>new URL(p,'http://fixture.invalid');

test('schema collision only admits the exact route, key and array position, never the value',()=>{
  const s=new ApiSanitizer(), u=url('/api/dashboard/signals');
  for(const name of ['resourceName','count','signals','status']) s.sanitizeResponse({name},'/api/namespaces');
  const dto=project({item:{signals:{filters:[{category:'priority',id:'top',label:'Top priority',count:5}],items:[{resourceName:'resourceName'}]}}},u,s);
  assert.equal(s.restoreForRequest(dto.item.signals.items[0].resourceName),'resourceName');
  // Reproduce the old blanket rejection without relying on private traffic.
  assert.equal(s.originalSource(JSON.stringify(dto)),'namespace_list');
  const check=x=>checkedRoutePayload(u.pathname,x,s);
  check(dto);
  const denied={message:'payload:known_original:namespace_list'};
  for(const bad of [
    {item:{signals:{items:[{resourceName:'preRESOURCEname-post'}]}}},
    {item:{signals:{items:[{status:1}]}}},
    {item:{signals:{filters:{0:{count:5}}}}},
    {'item.signals.filters':[{count:5}]},
    {item:{signals:{filters:[{count:{count:5}}]}}},
  ]) assert.throws(()=>check(bad),denied);
  assert.throws(()=>checkedRoutePayload('/api/dashboard/dataplane',dto,s),denied);
  for(const text of ['Signals','Filter count','ResourceName','Status'])
    assert.throws(()=>verifyOCRText(text,/./,s),{message:'ocr:known_original:namespace_list'});
});

test('late registry: exempt only a validated facet token, never its label, suffix, or another field',()=>{
  const s=new ApiSanitizer(), u=url('/api/dashboard/signals');
  const facet={category:'tag',id:'tag:invented-key',label:'invented-label',count:3};
  const dto=project({item:{signals:{filters:[facet]}}},u,s);
  const projected=dto.item.signals.filters[0];
  const register=name=>s.captureIdentity(name,'resource');
  const check=()=>checkedRoutePayload(u.pathname,dto,s);
  register('tag:'); check();
  projected.extra='tag:'; assert.throws(check,/known_original/); delete projected.extra;
  register('ag:'+projected.id.slice(4,7)); assert.throws(check,/known_original/); // crosses the public prefix
  projected.id='tag:'+projected.label; // another issued alias still requires a current scan
  register(projected.label); assert.throws(check,/known_original/);
});

test('re-injected original public spelling gives the precise Signals label hold',()=>{
  const s=new ApiSanitizer(), u=url('/api/dashboard/signals');
  const raw={item:{signals:{filters:[{category:'signal_type',id:'signal:pod_restarts',label:'Pod restarts',count:1}],items:[{name:'Pod restarts'}]}}};
  const dto=project(raw,u,s),{filters,items}=dto.item.signals;
  assert.equal(filters[0].label,'[redacted]');
  assert.equal(s.restoreForRequest(items[0].name),'Pod restarts');
  assert.notEqual(items[0].name,filters[0].label);
  checkedRoutePayload(u.pathname,dto,s);
  filters[0].label='Pod restarts';
  assert.throws(()=>checkedRoutePayload(u.pathname,dto,s),{
    message:'payload:known_original:signals',detail:'site:arbitrary_value:item.signals.filters[].label:actual_identity',
  });
});

test('late identity wins on replay: redact only the validated display field',()=>{
  const s=new ApiSanitizer(), u=url('/api/dashboard/signals');
  const filters=[{category:'signal_type',id:'signal:pod_restarts',label:'Pod restarts',count:0},
    {category:'priority',id:'top',label:'Top priority',count:3}];
  const raw={item:{signals:{total:3,items:[],filters}}};
  const check=d=>checkedRoutePayload(u.pathname,d,s);
  s.beginAliasDiscovery();
  const provisional=project(raw,u,s);
  assert.deepEqual(provisional,raw);
  // A later History read introduces only a substring of the Go catalog label.
  project({namespaces:[{key:'RestArt',label:'RestArt'}]},url('/api/history/inventory'),s);
  s.replayAliases();
  assert.throws(()=>check(provisional),/known_original/);
  const dto=project(raw,u,s),expected=structuredClone(raw);
  expected.item.signals.filters[0].label='[redacted]';
  assert.deepEqual(check(dto),expected); // includes zero count and no rows
  for(const label of ['arbitrary','[redacted]','RestArt']) {
    const bad=structuredClone(raw); bad.item.signals.filters[0].label=label;
    assert.throws(()=>project(bad,u,s),/Invalid Signals facet/);
  }
  for(const label of ['arbitrary','Pod restarts','RestArt']) {
    const bad=structuredClone(dto); bad.item.signals.filters[0].label=label;
    assert.throws(()=>check(bad));
  }
  s.captureIdentity('redact','resource');
  assert.throws(()=>check(project(raw,u,s)),/known_original/);
  assert.throws(()=>verifyOCRText('Pod restarts',/./,s),/known_original/);
});

test('Signals-registered count survives into History as schema, never as data',()=>{
  const s=new ApiSanitizer(), signals=url('/api/dashboard/signals'), trends=url('/api/history/signal-trends');
  const row=project({item:{signals:{items:[{resourceName:'count'}]}}},signals,s);
  checkedRoutePayload(signals.pathname,row,s);
  const dto=project({severity:[{key:'all',points:[{counts:{high:1}}]}],rules:[],nodes:[],namespaces:[],diagnostics:{snapshotCount:1}},trends,s);
  assert.equal(s.originalSource(JSON.stringify(dto)),'signals');
  checkedRoutePayload(trends.pathname,dto,s);
  for(const leak of [{count:1},{label:'Count'}]) {
    const injected=structuredClone(dto); injected.diagnostics.reasons=leak;
    assert.throws(()=>checkedRoutePayload(trends.pathname,injected,s),{message:'payload:known_original:signals'});
  }
});

test('self and late alias collisions; no masking inside larger originals or derived text',()=>{
  const s=new ApiSanitizer();
  const issue=name=>s.sanitizeResponse({name},'/api/namespaces').name;
  const a=issue('namespace-001'); assert.notEqual(a,'namespace-001');
  assert.equal(privacyCategory(a,s),null);
  const b=issue(a); assert.notEqual(a,b); assert.equal(s.restoreForRequest(b),a);
  for(const candidate of [a,a.toUpperCase(),`left-${a}-right`,`before${a}after`]) {
    assert.equal(privacyCategory(candidate,s),'known_original');
    assert.throws(()=>checkedPayload({[candidate]:true},s),{message:'payload:known_original:namespace_list'});
    assert.throws(()=>verifyOCRText(candidate,/./,s),{message:'ocr:known_original:namespace_list'});
  }
  issue('ab'); assert.equal(privacyCategory('prefixABsuffix',s),'known_original');
  assert.equal(privacyCategory(b,s),null);
});

test('612 namespaces: bounded alias attempts, late short-name and encoded text collisions',()=>{
  const s=new ApiSanitizer(), issue=n=>s.sanitizeResponse({name:n},'/api/namespaces').name;
  const names=Array.from({length:612},(_,i)=>'invented-ns-'+i);
  const aliases=names.map(issue); assert.equal(new Set(aliases).size,612);
  assert.deepEqual(aliases.map(a=>s.restoreForRequest(a)),names);
  issue('ab'); assert.equal(privacyCategory('prefixABsuffix',s),'known_original');
  const escaped=issue('invented/value'); assert.equal(s.sanitizeText('x invented%2Fvalue y'),`x ${escaped} y`);
  // Both preferred prefixes are tainted. Try bounded alternate tokens.
  issue('name'); assert.equal(privacyCategory(issue('ex'),s),null);
});

test('derived namespace and chart identities that look like public values are still private',()=>{
  const s=new ApiSanitizer(), u=url('/api/dashboard/signals');
  const row={chartName:'ready',namespaces:['default'],versions:[{namespaces:['default']}]};
  const dto=project({item:{derived:{helmCharts:{charts:[row]}}}},u,s);
  const safe=dto.item.derived.helmCharts.charts[0];
  assert.deepEqual(safe,{});
  for(const name of ['ready','default']) assert.equal(privacyCategory(name,s),'known_original');
  checkedPayload(dto,s); assert.throws(()=>checkedPayload(row,s),{message:'payload:known_original:signals'});
});

test('compares distinct row evidence before tied aliases change order',()=>{
  const s=new ApiSanitizer(), u=url('/api/history/signal-trends');
  const issue=n=>s.sanitizeResponse({name:n},'/api/namespaces').name;
  const second=issue('invented-z'), first=issue('invented-a');
  const names=['invented-a','invented-z'];
  const data={severity:[],rules:[],nodes:[],namespaces:names.map((key,i)=>({key,label:key,totalScore:0,changesScore:i,points:[{confirmedChanges:i}]})),diagnostics:{supportedRules:null}};
  const out=project(data,u,s);
  assert.deepEqual(out.namespaces.map(r=>[r.key,r.changesScore]),[[second,1],[first,0]]);
  assert.equal(out.diagnostics.supportedRules,null);
});

test('warm rules reuse original identities, not already sanitized diagnostics',()=>{
  const s=new ApiSanitizer(), u=url('/api/history/signal-trends');
  const data={rules:[{key:'invented-rule',label:'invented-rule'}],nodes:[],namespaces:[],diagnostics:{supportedRules:['invented-rule']}};
  const first=project(data,u,s), second=project(data,u,s);
  assert.deepEqual(second,first); assert.equal(second.diagnostics.supportedRules[0],second.rules[0].key);
  assert.equal(s.restoreForRequest(second.rules[0].key),'invented-rule'); checkedPayload(second,s);
});

test('built shell: populated cold status and namespace list followed by warm derived rows',async()=>{
  const context='fixture-quartz', namespace='fixture-meadow';
  const seen=new Set();
  const views=await main((u,source)=>{
    const path=u.pathname; seen.add(source+path);
    if(path==='/api/contexts') return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    if(path==='/api/status') return {ok:true,activeContext:context,backend:{ok:true,version:'v1'},cluster:{ok:true,context,cluster:'fixture-cluster',authInfo:'fixture-owner',namespace,serverVersion:'v1'},checkedAt:new Date().toISOString()};
    if(path==='/api/namespaces') return {active:context,limited:false,items:[namespace,'kube-system','default','namespace-004'].map((name,i)=>({name,uid:`fixture-uid-${i}`,phase:'Active',ageSec:650,hasUnhealthyConditions:false})),rowProjection:{totalRows:4,enrichedRows:0,cap:0,loading:false,stage:'list'},meta:{freshness:'fresh',state:'ready'}};
    if(path==='/api/dataplane/metrics/status') return {active:context,enabled:true,capability:{installed:true,allowed:true}};
    if(path==='/api/dataplane/revision') return {active:context,kind:'pods',namespace,known:true,revision:'7'};
    const {plane,visibility,coverage,resources,dataplane,signals,derived}=readyDashboardResponse().item;
    if(path==='/api/dashboard/dataplane') return {active:context,item:{plane,visibility,coverage,resources,dataplane}};
    if(path==='/api/dashboard/signals') return {active:context,item:{visibility,coverage,derived:{...derived,nodes:{...derived.nodes,total:1,nodes:[{name:'fixture-worker',namespaces:[namespace],namespaceCount:1,pods:1,severity:'low'}]}},signals:{...signals,total:1,high:1,itemsTotal:1,items:[{kind:'Pod',resourceKind:'Pod',name:'fixture-pod',resourceName:'fixture-pod',namespace,scopeLocation:namespace,severity:'high',score:9}]}}};
    return {active:context,items:[]};
  },async(name,panel,san)=>{
    // Read text toward the runner only. Distinguish a real static-label
    // collision from an injected row without exempting either in the scanner.
    if(name==='cluster-dashboard') {
      const independent=new ApiSanitizer(); independent.sanitizeResponse({authInfo:'Known Resources'},'/api/status');
      assert.equal(independent.originalSource(await panel.innerText()),'status');
    } else if(name==='dashboard-signals') {
      const row=await panel.locator('tbody tr').first().innerText();
      assert.equal(privacyCategory(row,san),null);
      assert.equal(privacyCategory(`${row} left-fixture-pod-right`,san),'known_original');
      const independent=new ApiSanitizer(); independent.sanitizeResponse({name:'Dashboard'},'/api/namespaces');
      assert.equal(independent.originalSource(await panel.page().locator('body').innerText()),'namespace_list');
    }
  });
  assert.deepEqual([...views],['cluster-dashboard','dashboard-signals']);
  for(const route of ['cold/api/status','cold/api/namespaces','warm/api/dashboard/dataplane','warm/api/dashboard/signals']) assert.ok(seen.has(route));
});

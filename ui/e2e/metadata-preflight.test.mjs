import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from '@playwright/test';
import {rolldown} from 'rolldown';
import {ApiSanitizer} from './sanitizer.ts';
import {main,metadataPreflight,project,checkedRoutePayload} from './scoped-capture.mjs';

const bundle=await rolldown({input:new URL('../src/components/resources/dashboard/signalTrends.testFixtures.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'}); await bundle.close();
const {trendFixture,queryFromTrendURL}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const base='http://fixture.invalid', context='invented-quartz-ctx', name='invented-pod';
// First resource alias contains a later original. Both static prefixes are
// tainted. Three other names collide with fixed keys on three different routes.
const names=[name,'source','example','serverVersion','podCount','fetchRatio','restarts','ready'];
const inventory={context,rules:[{key:'pod_restarts',label:'pod_restarts'}],nodes:[{key:'["invented-node","invented-uid"]',label:'invented-node'}],namespaces:[{key:'invented-ns',label:'invented-ns'}],truncated:false};
function fixture(u,mode) {
  switch(u.pathname) {
    case '/api/status': return {cluster:{context,serverVersion:'v1',...(mode==='status'?{fetchRatio:1}:{})}};
    case '/api/namespaces': return {active:context,items:[{name:'invented-ns',podCount:8,...(mode==='namespace_list'?{serverVersion:1}:{})}]};
    case '/api/dashboard/dataplane': return {active:context,item:{dataplane:{requests:{fetchRatio:0.5,...(mode==='dataplane'?{podCount:1}:{})}}}};
    case '/api/dashboard/signals': return {item:{signals:{items:names.map(name=>({name}))}}};
    case '/api/history/settings': return {context,policy:{enabled:true,retentionDays:30},signalHistoryCapability:{available:true}};
    case '/api/history/inventory': return structuredClone(inventory);
    case '/api/history/signal-trends': {
      if(mode==='read') throw Error('invented-private-upstream-message');
      const q=queryFromTrendURL(u.href,context);
      if(Date.parse(q.from)%3600000 || Date.parse(q.to)%3600000) throw Error('unaligned');
      const t=trendFixture(q);
      if(mode==='transform') t.nodes[0].key='invented-malformed-node-key';
      if(mode==='validation') t.schemaVersion=2;
      return t;
    }
    default: throw Error('unexpected route');
  }
}
test('before replay, a later Signals identity invalidates a genuine issued alias',()=>{
  const san=new ApiSanitizer(), u=new URL('/api/dashboard/signals',base);
  const dto=project(fixture(u),u,san), alias=dto.item.signals.items[0].name;
  assert.ok(san.isAlias(alias) && san.containsOriginal(alias));
  assert.throws(()=>checkedRoutePayload(u.pathname,dto,san),e=>e.detail==='site:issued_alias:item.signals.items[].name:actual_identity');
});
test('no safe alias prefix holds metadata rather than publishing provisional aliases',async t=>{
  const logs=[]; t.mock.method(console,'log',message=>logs.push(message));
  const ok=await metadataPreflight(base,u=>u.pathname==='/api/dashboard/signals'
    ? {item:{signals:{items:[...'abcdefghijklmnopqrstuvwxyz'].map(name=>({name}))}}}
    : fixture(u),false,new ApiSanitizer());
  assert.equal(ok,false); assert.deepEqual(logs,['alias_allocation_rejected','metadata_held']);
});
for(const mode of ['pass','status','namespace_list','dataplane','history_inventory','read','transform','validation']) test(`shared metadata preflight: ${mode}`,async t=>{
  const logs=[],calls=[]; t.mock.method(console,'log',message=>logs.push(message));
  class Injected extends ApiSanitizer {
    // Fault AFTER identity handling: simulate re-emitting a registered word
    // in the browser-facing catalog where only a safe alias should occur.
    sanitizeResponse(raw,path) {
      const dto=super.sanitizeResponse(raw,path);
      if(mode==='history_inventory' && path==='/api/history/inventory') dto.nodes[0].label='ready';
      return dto;
    }
  }
  const san=new Injected();
  const ok=await metadataPreflight(base,u=>{calls.push(u.pathname);return fixture(u,mode);},true,san);
  assert.equal(calls.length,7);assert.equal(new Set(calls).size,7);
  assert.equal(ok,mode==='pass',logs.join(' '));
  if(ok) {
    assert.deepEqual(logs,['metadata_passed']);
    const u=new URL('/api/dashboard/signals',base), rows=project(fixture(u),u,san).item.signals.items;
    assert.deepEqual(rows.map(r=>san.restoreForRequest(r.name)),names);
    assert.ok(rows.every(r=>san.isAlias(r.name) && !san.containsOriginal(r.name)));
    const inv=project(inventory,new URL('/api/history/inventory',base),san);
    assert.equal(san.restoreForRequest(inv.rules[0].key),'pod_restarts');
    assert.deepEqual(JSON.parse(inv.nodes[0].key).map(x=>san.restoreForRequest(x)),['invented-node','invented-uid']);
    rows[0].name='source'; assert.throws(()=>checkedRoutePayload(u.pathname,{item:{signals:{items:rows}}},san),/known_original/);
  } else {
    const expected=['read','transform','validation'].includes(mode)?`route:history_trends:${mode}_rejected`:
      `route:${mode}:payload:known_original:signals:site:`+(mode==='history_inventory'?'arbitrary_value:nodes[].label':'dynamic_key:*')+':actual_identity';
    assert.deepEqual(logs,[expected,'metadata_held']);
  }
});

// Real preparation, dispatch and readWarm; only replace the two listeners and Chromium.
for(const fault of ['exact','context','auth','method','off','policy401','403','422','503','oversize','echo','json','type','network','duplicate','range']) test(`prepared History dispatch: ${fault}`,async t=>{
  const logs=[],calls=[]; t.mock.method(console,'log',m=>logs.push(m));
  const stop=Error('fixture finished'); let exact,alias;
  const source=(url,side,init)=>{
    const path=url.pathname;
    if(path==='/api/contexts') return {active:context,contexts:[{name:context}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    if(path==='/api/dashboard/signals' || path==='/api/dashboard/dataplane') return {active:context,item:{}};
    if(path==='/api/history/settings') {
      assert.equal(side,'warm'); const again=!!exact;
      if(again && fault==='policy401') return new Response('private failure',{status:401});
      return {context,errorCode:'',policy:{enabled:!(again && fault==='off'),retentionDays:30},signalHistoryCapability:{available:true}};
    }
    if(path==='/api/history/signal-trends') {
      assert.equal(side,'warm'); assert.equal(init.headers['X-Kview-Context'],context); assert.equal(init.headers.Authorization,'Bearer '+'b'.repeat(48));
      const again=!!exact; calls.push(url.search);
      if(!again) exact=url.pathname+url.search;
      else {
        if(['403','422','503'].includes(fault)) return new Response('private failure',{status:Number(fault)});
        if(fault==='oversize') return Response.json({context,data:'x'.repeat(4*1024*1024)});
        if(fault==='network') throw Error('private failure');
        if(fault==='echo') return Response.json({context:'wrong'});
        if(fault==='json') return new Response('private',{headers:{'content-type':'application/json'}});
        if(fault==='type') return new Response('private');
      }
      return trendFixture(queryFromTrendURL(url.href,context));
    }
    assert.equal(side,'cold'); return fixture(url);
  };
  let handler;
  t.mock.method(chromium,'launch',async()=>({close:async()=>{},newContext:async()=>({routeWebSocket:async()=>{},route:async(_,h)=>{handler=h;},newPage:async()=>{
    const request=async(path,headers={},method='GET')=>{
      let out; await handler({request:()=>({url:()=>'http://127.0.0.1'+path,method:()=>method,headers:()=>({authorization:'Bearer preview','x-kview-context':alias,...headers})}),fulfill:async r=>{out=r;}});return out;
    };
    alias=(await request('/api/contexts')).json.active;
    const policy=await request('/api/history/settings');
    if(fault==='policy401') assert.equal(policy.status,401);
    if(fault==='exact') {
      const a=await request(exact);assert.equal(a.json.context,alias);assert.equal(a.json.from,new URL(exact,'http://fixture.invalid').searchParams.get('from'));
      assert.equal(calls.length,1); const next=await request(exact);assert.deepEqual(a.json,next.json);assert.equal(calls.length,2);
    } else {
      const codes={context:'local_permission_denied',auth:'local_permission_denied',method:'local_permission_denied',off:'policy_unverified',policy401:'policy_unverified',403:'upstream_403',422:'upstream_422',503:'upstream_503',oversize:'reply_oversize',echo:'context_mismatch',json:'invalid_json',type:'not_json',network:'transport_failed',duplicate:'request_rejected',range:'request_rejected'};
      const local=['auth','context','method','off','policy401','duplicate','range'].includes(fault);
      const path=fault==='duplicate'?exact+'&rulesMode=topChanges10':fault==='range'?exact.replace(/to=[^&]+/,'to=2040-01-01T00:00:00Z'):local?exact:exact.replace('topChanges10','topSignals10');
      const reply=await request(path,fault==='context'?{'x-kview-context':'wrong'}:fault==='auth'?{authorization:''}:{},fault==='method'?'POST':'GET');
      assert.deepEqual(reply.json,{error:'Unavailable in capture'});assert.equal(reply.status,({duplicate:400,range:400,oversize:413,422:422,503:503})[fault]??(local || fault==='403'?403:502));
      assert.ok(logs.includes(`route:history_trends:${codes[fault]}`)); assert.equal(calls.length,local?1:2);
      if(['403','off','policy401'].includes(fault)) {assert.equal((await request(exact)).status,403);assert.equal(calls.length,local?1:2);}
    }
    throw stop;
  }})}));
  await assert.rejects(main(source,undefined,true),e=>e===stop);
});

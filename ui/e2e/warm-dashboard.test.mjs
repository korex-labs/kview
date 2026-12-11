import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rolldown } from 'rolldown';
import { readWarm } from './warm-dashboard.mjs';
import { project } from './scoped-capture.mjs';
import { ApiSanitizer } from './sanitizer.ts';

const addr='127.0.0.1:12345', token='fixture-only-token', context='fixture-quartz';
const paths=['/api/dashboard/dataplane','/api/dashboard/signals','/api/history/signal-trends'];
test('bounds streamed warm replies even with an understated Content-Length',async()=>{
  let cancelled=false;
  const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}});
  const response=new Response(body,{headers:{'content-type':'application/json','content-length':'1'}});
  await assert.rejects(readWarm(addr,token,context,paths[0],new URLSearchParams(),async()=>response),/reply_oversize/);
  assert.ok(cancelled);
});
test('pins the three reads; refuses wider routes, query injection and wrong-context replies',async()=>{
  const san=new ApiSanitizer();
  for(const path of paths){
    const body=path===paths[2]?{context}:{active:context,item:{name:'invented-river',count:3,message:'fixture-private'}};
    const params=new URLSearchParams(path===paths[1]?'signalsFilter=top&signalsSort=priority&signalsQ=&signalsOffset=0&signalsLimit=10':path===paths[2]?'from=2025-01-01T00:00:00.000Z&to=2025-01-02T00:00:00.000Z&rulesMode=topChanges10&nodesMode=topChanges10&namespacesMode=topChanges10':'');
    const data=await readWarm(addr,token,context,path,params,async(url,init)=>{
      assert.equal(url.origin,'http://'+addr);assert.equal(url.pathname,path);assert.equal(url.searchParams.toString(),params.toString());
      assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.deepEqual(init.headers,{Authorization:`Bearer ${token}`,'X-Kview-Context':context});
      return Response.json(body);
    });
    if(path===paths[1]) assert.deepEqual(project(data,new URL(path,'http://test.invalid'),san).item,{});
    if(path===paths[0]){const safe=project(data,new URL(path,'http://test.invalid'),san);assert.equal(safe.item.count,3);assert.ok(san.isAlias(safe.item.name));assert.doesNotMatch(JSON.stringify(safe),/fixture-|invented-/);}
    for(const res of [Response.json({context:'other',active:'other'}),new Response('private error'),Response.json(body,{status:403})]) await assert.rejects(readWarm(addr,token,context,path,params,async()=>res));
  }
  let calls=0;
  for(const [a,path,q] of [[addr,'/api/contexts',''],['example.invalid:80',paths[0],''],[addr,paths[2],'context=other'],[addr,paths[1],'signalsQ=fixture-private'],[addr,paths[1],'signalsOffset=0&signalsOffset=0']]) await assert.rejects(readWarm(a,token,context,path,new URLSearchParams(q),()=>{calls++;}));
  assert.equal(calls,0);
});
test('warm policy requires separate opt-in and returns only the exact-context gate',async()=>{
  const path='/api/history/settings', policy={enabled:true,retentionDays:90}, signalHistoryCapability={available:true};
  const valid={context,policy,signalHistoryCapability,errorCode:''};
  let calls=0;
  const read=(body,optIn=true,q='')=>readWarm(addr,token,context,path,new URLSearchParams(q),async(url,init)=>{
    calls++; assert.equal(url.pathname,path); assert.equal(url.search,''); assert.equal(init.method,'GET');
    assert.equal(init.headers['X-Kview-Context'],context); return Response.json(body);
  },optIn);
  await assert.rejects(read(valid,false)); await assert.rejects(read(valid,true,'x=1')); assert.equal(calls,0);
  assert.deepEqual(await read({...valid,global:{private:1},collector:{private:2},policy:{...policy,epoch:'private'},signalHistoryCapability:{available:true,private:3}}),{context,policy,signalHistoryCapability});
  for(const override of [{context:'other'},{errorCode:'history_settings_unavailable'},{policy:{...policy,enabled:'true'}},{policy:{...policy,retentionDays:60}},{policy:{...policy,signalHistory:true}},{signalHistoryCapability:{}}]) await assert.rejects(read({...valid,...override}));
});
test('browser-facing sanitized retained wire fixtures pass the product History parser',async()=>{
  const base=new URL('../src/components/resources/dashboard/',import.meta.url);
  const bundle=await rolldown({input:new URL('signalTrends.ts',base).pathname});
  const built=await bundle.generate({format:'esm'}); await bundle.close();
  const {parseSignalTrends}=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'));
  for(const {query,response} of JSON.parse(readFileSync(new URL('testdata/signalTrends.wire.json',base)))){
    const san=new ApiSanitizer(); const alias=san.sanitizeResponse({active:query.context},'/api/contexts').active;
    const u=new URL(paths[2],'http://fixture.invalid'); for(const group of ['rules','nodes','namespaces']) u.searchParams.set(group+'Mode',query[group+'Mode']);
    const dto=project(response,u,san);assert.ok(!JSON.stringify(dto).includes(query.context));parseSignalTrends(dto,{...query,context:alias});
  }
});

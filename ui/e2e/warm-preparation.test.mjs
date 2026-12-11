import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from '@playwright/test';
import {signalFacets} from './dense-signals.fixture.mjs';
import {main} from './scoped-capture.mjs';

// Exercise main, including its actual browser route handler. Stop at the first
// deliveries rather than launching a renderer, writing images or making HTTP calls.
for (const mode of ['pass','alias exhaustion','visible label','wrong pair','injected original','injected map','malformed status']) test(`normal warm startup: ${mode}`,async t=>{
  const held=['alias exhaustion','wrong pair','malformed status'].includes(mode);
  const ns='invented-meadow', filters=signalFacets(ns);
  filters.push({category:'kind',id:'kind:PersistentVolumeClaim',label:'PVC',count:1,severity:'low'});
  if(mode==='wrong pair') filters[0].category='severity';
  const real='synthetic-quartz', reads=[];
  const helmCharts={status:{deployed:2},total:1,charts:[{needsAttention:1,statuses:['deployed'],versions:[{statuses:['deployed'],deployments:[{name:'deployed',status:mode==='malformed status'?'invented-private':'deployed'}]}]}]};
  const fixture=(u,source)=>{
    reads.push([u.pathname,source]);
    switch(u.pathname){
      case '/api/contexts': return {active:real,contexts:[{name:real}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
      case '/api/status': return {activeContext:real};
      case '/api/namespaces': return {active:real,items:[]};
      case '/api/dashboard/dataplane': return {active:real,item:{}};
      // Taint the first context alias, but not the fixed "contexts" key.
      case '/api/dashboard/signals': return {active:real,item:{derived:{helmCharts},signals:{filters,items:(mode==='alias exhaustion'?[...'abcdefghijklmnopqrstuvwxyz']:['context-001','kind','signal:','favour','nameSPAce:','tag','pod_restarts','VolumeCl','deployed',...(mode==='visible label'?['Newest']:[])]).map(name=>({name,resourceName:name,kind:'Pod'}))}}};
      default: throw Error('unexpected fixture read');
    }
  };
  const expected=[['/api/contexts','cold'],['/api/status','cold'],['/api/namespaces','cold'],['/api/dashboard/dataplane','warm'],['/api/dashboard/signals','warm']];
  const stop=Error('fixture complete'); let handler;
  const launch=t.mock.method(chromium,'launch',async()=>{
    assert.deepEqual(reads,expected);
    async function request(path,method='GET',alias){
      let reply;
      await handler({request:()=>({url:()=>'http://127.0.0.1'+path,method:()=>method,headers:()=>({'x-kview-context':alias}),postDataJSON:()=>({name:alias})}),fulfill:async r=>{reply=r;}});
      return reply;
    }
    return {close:async()=>{},newContext:async()=>({routeWebSocket:async()=>{},route:async(_,h)=>{handler=h;},newPage:async()=>{
      const {json}=await request('/api/contexts'); const alias=json.active;
      assert.match(alias,/^[a-z-]+-\d{3,}$/); assert.notEqual(alias,'context-001');
      assert.equal(json.contexts[0].name,alias);
      assert.deepEqual(await request('/api/context/select','POST',alias),{json:{active:alias}});
      assert.deepEqual(await request('/api/status','GET',alias),{json:{activeContext:alias}});
      const reply=await request('/api/dashboard/signals?signalsFilter=top&signalsSort=priority&signalsLimit=10&signalsOffset=0','GET',alias);
      if(['injected original','injected map'].includes(mode)) assert.deepEqual(reply,{status:403,json:{error:'Unavailable in capture'}});
      else {
        assert.deepEqual(reply.json.item.derived.helmCharts,{total:1,charts:[{needsAttention:1}]});
        const delivered=reply.json.item.signals.filters;
        const member=delivered.find(f=>f.category==='namespace').label;
        assert.match(member,/^[a-z-]+-\d{3,}$/); assert.notEqual(member,ns);
        assert.deepEqual(delivered.map(({category,id,label,count,severity})=>[category,id,label,count,severity]),
          filters.map(f=>[f.category,f.category==='tag'?delivered.find(d=>d.category==='tag').id:f.label===ns?'namespace:'+member:f.id,
            f.category==='tag'?delivered.find(d=>d.category==='tag').label:f.label===ns?member:mode==='visible label' && f.id==='newest'?'[redacted]':f.label,f.count,f.severity]));
        const tag=delivered.find(d=>d.category==='tag');
        assert.equal(tag.color,'#87abcd');
        assert.match(tag.id,/^tag:[a-z-]+-\d+$/); assert.match(tag.label,/^[a-z-]+-\d+$/); assert.notEqual(tag.id.slice(4),tag.label);
      }
      const before=reads.length;
      assert.equal((await request('/api/status','GET','context-001')).status,403);
      for(const path of ['/api/history/settings','/api/history/inventory','/api/history/signal-trends']) assert.equal((await request(path,'GET',alias)).status,403);
      assert.equal(reads.length,before);
      throw stop;
    }})};
  });
  await assert.rejects(main(fixture,undefined,false,undefined,(path,dto)=>{
    if(mode==='injected map' && path==='/api/dashboard/signals') dto.item.derived.helmCharts.charts[0].statuses=['deployed'];
    if(mode==='injected original' && path==='/api/dashboard/signals') dto.item.signals.filters.find(f=>f.category==='tag').id='tag:'+ns;
  }),held?/Preflight held/:e=>e===stop);
  assert.equal(launch.mock.callCount(),held?0:1);
  if(held) assert.deepEqual(reads,expected);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {ApiSanitizer} from './sanitizer.ts';
import {project,checkedRoutePayload,privacyCategory} from './scoped-capture.mjs';
import {signalsSchema,filterSchema} from './signal-projection.mjs';
import {signalFacets} from './dense-signals.fixture.mjs';

const u=new URL('http://fixture.invalid/api/dashboard/signals');
const counts=Object.fromEntries('unknown deployed uninstalled superseded failed uninstalling pending-install pending-upgrade pending-rollback'.split(' ').map((s,i)=>[s,i+1]));
const wrap=status=>({item:{derived:{helmCharts:{status}}}});

test('all producer status shapes stay runner-only, including when a release has the very same name',()=>{
  const s=new ApiSanitizer(), check=raw=>checkedRoutePayload(u.pathname,raw,s);
  const raw={item:{derived:{helmCharts:{total:1,status:counts,meta:{source:'cache'},charts:[{
    chartName:'invented-chart',needsAttention:3,statuses:Object.keys(counts),namespaces:['invented-ns'],
    versions:[{namespaces:['invented-version-ns'],statuses:Object.keys(counts),deployments:Object.keys(counts).map(status=>({name:status,namespace:'invented-release-ns',status}))}]
  }]}}}};
  const expected={item:{derived:{helmCharts:{meta:{},total:1,charts:[{needsAttention:3}]}}}};
  assert.deepEqual(check(project(raw,u,s)),expected);
  for(const id of [...Object.keys(counts),'invented-chart','invented-ns','invented-version-ns','invented-release-ns'])
    assert.equal(privacyCategory(id,s),'known_original');
  for(const status of [null,[],[counts],'deployed',17,...[0,-1,1.25,2**53,true,null,'deployed',{failed:1},[1]].map(deployed=>({deployed})),
    {...counts,'not-a-status':1},{Deployed:1},JSON.parse('{"__proto__":1}')]) assert.throws(()=>project(wrap(status),u,s));
  for(const value of ['invented-ns','DEPLOYED',{},42,null,['deployed']]) {
    for(const mutate of [c=>{c.statuses=[value];},c=>{c.versions[0].statuses=[value];},c=>{c.versions[0].deployments[0].status=value;}]) {
      const bad=structuredClone(raw); mutate(bad.item.derived.helmCharts.charts[0]);
      assert.throws(()=>project(bad,u,s),/Invalid Signals Helm DTO/);
    }
  }
  for(const key of ['meta','total','charts']) assert.ok(Object.hasOwn(expected.item.derived.helmCharts,key));
  // Even a well-formed status with no collision cannot be reintroduced.
  for(const chart of [{statuses:['deployed']},{versions:[{statuses:['deployed']}]},{versions:[{deployments:[{status:'deployed'}]}]}, {statuses:['other']}])
    assert.throws(()=>check({item:{derived:{helmCharts:{charts:[chart]}}}}));
  assert.throws(()=>check(wrap(counts)));
  assert.throws(()=>check({item:{signals:{items:[{resourceName:'deployed'}]}}}),/known_original/);
});

test('every typed output key is exercised and classified, including manually built/relabelled options',()=>{
  function input(spec) {
    if(Array.isArray(spec)) return spec[0]===filterSchema ? signalFacets('invented-ns') : [input(spec[0])];
    if(spec instanceof Set) return [...spec][0];
    if(typeof spec==='object') return Object.fromEntries(Object.entries(spec).map(([k,v])=>[k,input(v)]));
    if(spec==='number') return 7;
    if(spec==='boolean') return false;
    if(spec==='rule') return 'pod_restarts';
    assert.ok(['node','chart','identity'].includes(spec)); return 'invented-resource';
  }
  const s=new ApiSanitizer(),raw=input(signalsSchema);
  raw.item.signals.items[0].resourceName='Top priority';
  const out=project(raw,u,s),check=()=>checkedRoutePayload(u.pathname,out,s);
  assert.equal(out.item.signals.filters[0].label,'[redacted]');
  check();
  // Compare the union at EACH array position (optional facet fields can be on
  // different rows). Then fault every object position, not just the map.
  function verify(spec,values) {
    if(Array.isArray(spec)) return verify(spec[0],values.flat());
    if(spec instanceof Set || typeof spec!=='object') return;
    const keys=Object.keys(spec);
    assert.deepEqual(new Set(values.flatMap(Object.keys)),new Set(keys));
    values[0]['invented-extra-field']=1;
    try {assert.throws(check);} finally {delete values[0]['invented-extra-field'];}
    for(const key of keys) verify(spec[key],values.filter(v=>Object.hasOwn(v,key)).map(v=>v[key]));
  }
  verify(signalsSchema,[out]);
});

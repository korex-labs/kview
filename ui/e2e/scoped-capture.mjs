// Invoked by capture-scoped, not by normal Playwright global setup.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, renameSync, unlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { compactDashboardRail, prepareShellCopy, renderedFindings } from './warm-shell.mjs';
import { prepareWarmCopy } from './warm-rendered-copy.mjs';
import { warmPath, readWarm, boundedJSON, CaptureReadError } from './warm-dashboard.mjs';
import { populated, frameHistory, exampleAssignments, verifyHistoryDeltaProjection } from './scoped-quality.mjs';
import { statusSchema, namespaceSchema, dataplaneSchema, inventorySchema, trendsSchema, revisionSchema, podListSchema } from './capture-wire.mjs';
import { signalsSchema, projectSignals, filterSchema, facetContract } from './signal-projection.mjs';
import { ApiSanitizer } from './sanitizer.ts';
import { openSection, openFirstResourceDrawer, selectSidebarNamespace } from './resource-selectors.ts';

const output = path.resolve(import.meta.dirname, '../../docs/screenshots');
const dist = path.resolve(import.meta.dirname, '../dist');
const manifest = new Set(('cluster-dashboard namespace-list namespace-detail-signals namespace-detail-inventory namespace-detail-capacity pods-list pod-detail-containers settings-dataplane settings-dataplane-enrichment settings-dataplane-signals dashboard-signals deployment-resource-map dashboard-history').split(' '));
const origin = 'http://127.0.0.1'; // virtual origin: every browser request is fulfilled or denied
const suspect = /(?:https?:\/\/|\b(?:bearer\s+\S+|eyJ[\w-]+\.|[\da-f]{24,}|\d{1,3}(?:\.\d{1,3}){3})\b|\/(?:home|etc|var)\/|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[\w-]+\.(?:internal|local|com|net|org|io)\b|-----BEGIN|[?&]token=)/i;
const aliases = /^(?:[a-z][a-z-]*-\d{3,})$/;
// Never render arbitrary messages, env, commands, YAML or upstream string values.
// Keep aliases, timestamps, quantities and known public UI vocabulary only.
const vocabulary = new Set(('true false ok ready healthy unhealthy running pending failed succeeded warning normal high medium low info unknown degraded active idle done none available partial disabled enabled auto manual default Pod Deployment Namespace Node ReplicaSet Service Container Running Pending True False Ready ContainersReady Always IfNotPresent TCP UDP Burstable Guaranteed BestEffort namespaced cluster core v1 apps/v1 pods deployments namespaces nodes services signals dataplane history cached live fresh stale complete light dark critical success error restricted').split(' '));
// Wire field names must be public as well: enrichment and trend payloads can
// carry private identities as object keys. Derive public keys from Go DTO tags.
const tags=execFileSync('git',['grep','-h','-o','-E','json:"[A-Za-z][A-Za-z0-9_]*','--','internal/**/*.go'],{cwd:path.resolve(dist,'../..'),encoding:'utf8',maxBuffer:16<<20});
const fields=new Set(tags.trim().split('\n').map(s=>s.slice(6)));
const catalog = readFileSync(path.resolve(dist,'../../internal/dataplane/dashboard_signals.go'),'utf8').split('var dashboardSignalDefinitions = map[string]dashboardSignalDefinition{')[1].split('\n}')[0];
const publicRules=new Map([...catalog.matchAll(/^\s*"([a-z0-9_]+)": \{([^}]+)\},/gm)].map(([,id,entry])=>{
  const label=(entry.match(/\bFilterLabel:\s*"([^"]+)"/) ?? entry.match(/\bLabel:\s*"([^"]+)"/))?.[1];
  assert.ok(label); return [id,label];
}));
assert.ok(publicRules.has('pod_restarts'));
function presentation(v, san) {
  if (Array.isArray(v)) return v.map(x=>presentation(x,san));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => (fields.has(k) || san.isAlias(k)) && !/^(?:env|envFrom|command|args|yaml|manifest|annotations|labels|message|description|evidenceText|raw|logs)$/i.test(k)).map(([k,x])=>[k,presentation(x,san)]));
  if (typeof v !== 'string' || !v || (aliases.test(v) && san.isAlias(v)) || vocabulary.has(v) || /^\d{4}-\d\d-\d\dT[\d:.+-]+Z?$/.test(v) || /^\d+(?:\.\d+)?(?:m|Mi|Gi|Ki|Ti|%|s|h)?$/.test(v)) return v;
  return '—';
}
// Keep parser-required trend identities without passing arbitrary strings through.
export function project(data,u,san) {
  if (u.pathname === '/api/history/settings') {
    const {context,policy,signalHistoryCapability,errorCode}=data;
    // Unknown/failing policies must not project into an apparently valid opt-in.
    assert.ok(!errorCode && policy && !('signalHistory' in policy));
    assert.equal(typeof policy.enabled,'boolean'); assert.ok([30,90].includes(policy.retentionDays));
    data={context,policy:{enabled:policy.enabled,retentionDays:policy.retentionDays},
      ...(signalHistoryCapability ? {signalHistoryCapability:{available:signalHistoryCapability.available===true}} : {})};
  }
  if (u.pathname === '/api/dashboard/signals') return projectSignals(data,san,publicRules);
  const v=san.sanitizeResponse(data,u.pathname);
  const out=presentation(v,san);
  const inventory=u.pathname==='/api/history/inventory';
  if(!inventory && u.pathname!=='/api/history/signal-trends') return out;
  const rule = name => publicRules.has(name) && !san.containsOriginal(name)?name:san.captureRule(name);
  for(const [src,dst] of [[v,out],...(v.catalog?[[v.catalog,out.catalog]]:[])]) {
    for(const group of ['severity','rules','nodes','namespaces']) for(const [i,row] of (src[group]??[]).entries()) {
      const target=dst[group][i];
      if(group==='severity') {assert.equal(row.key,'all');target.key=target.label='all';}
      if(group==='rules') target.label=target.key=rule((src===v?data:data.catalog)[group][i].key);
      if(group==='nodes') {
        const pair=JSON.parse(row.key);assert.ok(Array.isArray(pair)&&pair.length===2&&pair.every(s=>san.isAlias(s)));
        target.key=JSON.stringify(pair);
      }
    }
  }
  if(inventory) return out;
  verifyHistoryDeltaProjection(data,out);
  for(const group of ['nodes','rules','namespaces']) {
    const score=u.searchParams.get(group+'Mode')==='topChanges10'?'changesScore':'totalScore';
    if(Array.isArray(out[group])) out[group].sort((a,b)=>b[score]-a[score] || (a.key<b.key?-1:a.key>b.key?1:0));
  }
  for(const k of ['supportedRules','unsupportedRules']) if(Array.isArray(v.diagnostics?.[k])) out.diagnostics[k]=data.diagnostics[k].map(rule);
  return out;
}
function verifyScope(body, file) {
  assert.deepEqual(body.kubeconfig?.files,[file]); assert.equal(body.kubeconfig.explicitlySet,true);
  assert.equal(body.contexts?.length,1); assert.equal(body.contexts[0].name,body.active);
  assert.equal(typeof body.active,'string'); assert.ok(body.active.toLowerCase().includes(path.basename(file,'.config').toLowerCase()));
}
export function privacyCategory(text,san,...tokens) {
  if(tokens.some(t=>t && text.includes(t))) return 'credential';
  if(suspect.test(text)) return 'suspect_pattern';
  if(san.containsOriginal(text)) return 'known_original';
  return null;
}
function diagnostic(region,text,san,...tokens) {
  const reason=privacyCategory(text,san,...tokens);
  return reason && [region,reason,reason==='known_original'?san.originalSource(text):'unknown'].join(':');
}
// Only keys at these wire positions have proven structural provenance. Arrays
// descend through their element schema; an object with a numeric or dotted
// key cannot impersonate an array. Unlisted positions receive the strict scan.
const schemas = new Map([
  ['/api/contexts',{active:null,contexts:[{name:null,namespace:null}]}],
  ['/api/context/select',{active:null}],
  ['/api/history/settings',{context:null,policy:{enabled:null,retentionDays:null},signalHistoryCapability:{available:null}}],
  ['/api/dataplane/revision',revisionSchema],
  ['/api/dataplane/metrics/status',{active:null,enabled:null,capability:{installed:null,allowed:null}}],
  ['/api/dataplane/signals/catalog',{active:null,items:[{type:null,label:null}]}],
  ['/api/status',statusSchema], ['/api/namespaces',namespaceSchema],
  ['/api/dashboard/dataplane',dataplaneSchema], ['/api/history/inventory',inventorySchema],
  ['/api/dashboard/signals',signalsSchema],
  ['/api/history/signal-trends',trendsSchema],
]);
// Only this locally constructed error may publish site metadata. A thrown
// projection/parser error can contain a literal, including in its property names.
class PayloadRejection extends Error {
  constructor(message,site,path,role) { super(message); this.detail=`site:${site}:${path || '*'}:${role}`; }
}
export function checkedRoutePayload(pathname,json,san,...tokens) {
  const checked = new Set();
  function scan(text,site,path,fixed=false,publicPrefixLength=0) {
    if(!fixed && !publicPrefixLength && checked.has(text)) return;
    const reason=privacyCategory(text,san,...tokens);
    const origin=reason==='known_original'?san.originalMetadata(text,publicPrefixLength):null;
    if(reason && !(reason==='known_original' && (fixed || !origin))) {
      throw new PayloadRejection(`payload:${reason}:${origin?.source ?? 'unknown'}`,site,path,origin?.role ?? 'unknown');
    }
    if(!fixed && !publicPrefixLength) checked.add(text);
  }
  const signals=pathname==='/api/dashboard/signals';
  let invalidShape=false;
  function walk(value,schema,path) {
    if(signals && value!=null) {
      // Reject undeclared output even when it doesn't match a known original.
      // Finish the privacy scan first to retain useful, sanitized leak diagnostics.
      if(Array.isArray(schema)) invalidShape ||= !Array.isArray(value);
      else if(schema instanceof Set) invalidShape ||= !schema.has(value) && value!=='—';
      else if(schema && typeof schema==='object') invalidShape ||= Object.getPrototypeOf(value)!==Object.prototype;
      else if(schema==='number' || schema==='boolean') invalidShape ||= typeof value!==schema;
      else if(schema==='rule') invalidShape ||= value!=='—' && !publicRules.has(value);
      else if(schema==='tag-color') invalidShape ||= typeof value!=='string' || !/^#[0-9a-f]{6}$/i.test(value);
      else if(schema==='facet') invalidShape ||= typeof value!=='string'; // pair validated below
      else if(schema==='identity') invalidShape ||= typeof value!=='string' ||
        !(san.isAlias(value) || ['', '-'].includes(value.trim()));
      else invalidShape=true;
    }
    if(Array.isArray(value)) { for(const child of value) walk(child,Array.isArray(schema)?schema[0]:null,Array.isArray(schema)?path+'[]':'*'); }
    else if(value && typeof value==='object') {
      const facet=schema===filterSchema ? facetContract(value,publicRules,san) : null;
      for(const [key,child] of Object.entries(value)) {
        const fixed=schema && typeof schema==='object' && !Array.isArray(schema) && !(schema instanceof Set) && Object.hasOwn(schema,key);
        // Only descend into names obtained from our audited schema, never data paths.
        const next=fixed?(path?path+'.':'')+key:'*';
        if(signals && !fixed) invalidShape=true;
        scan(key,fixed?'schema_key':san.isAlias(key)?'issued_alias':'dynamic_key',next,!!fixed);
        if(facet && (key==='id' || key==='category' || key==='severity' && filterSchema.severity.has(child))) {
          scan(child,'typed_enum',next,false,key==='id'?facet.prefix.length:child.length);
        } else walk(child,fixed?schema[key]:null,next);
      }
      if(schema===filterSchema && (!facet || Object.hasOwn(value,'color') && value.category!=='tag' || facet.kind && (!san.isAlias(facet.suffix) || !san.isAlias(value.label)))) throw Error('Invalid projected Signals facet');
    } else {
      const text=String(value);
      const typed=schema instanceof Set && schema.has(value) || schema==='rule' && publicRules.has(value);
      scan(text,san.isAlias(text)?'issued_alias':text==='—'?'placeholder':typed?'typed_enum':'arbitrary_value',path);
    }
  }
  walk(json,deliveryClass(pathname)==='pod_list'?podListSchema:schemas.get(pathname),'');
  if(invalidShape) throw Error('Invalid projected Signals shape');
  return json;
}
export function checkedPayload(json,san,...tokens) { return checkedRoutePayload('',json,san,...tokens); }
const routes = new Map(Object.entries({
  '/api/dashboard/dataplane':'dataplane','/api/dashboard/signals':'signals',
  '/api/history/settings':'history_settings','/api/history/signal-trends':'history_trends',
  '/api/history/inventory':'history_inventory','/api/status':'status','/api/contexts':'contexts',
  '/api/context/select':'context_select','/api/namespaces':'namespace_list',
  '/api/namespaces/enrichment':'namespace_enrichment','/api/dataplane/revision':'list_revision',
  '/api/dataplane/resource-map':'resource_map','/api/dataplane/config':'dataplane_config',
  '/api/dataplane/metrics/status':'metrics_status','/api/dataplane/signals/catalog':'signal_catalog',
}));
// Only these constant labels leave the runner. Never interpolate a path component.
const namespacedRoutes = [
  [/^\/api\/namespaces\/[\w.-]+$/, 'namespace_detail'],
  ...['insights','podmetrics','pods','deployments'].map((suffix,i)=>[
    new RegExp('^/api/namespaces/[\\w.-]+/'+suffix+'$'),
    ['namespace_insights','pod_metrics','pod_list','deployment_list'][i]]),
  [/^\/api\/namespaces\/[\w.-]+\/pods\/[\w.-]+$/, 'pod_detail'],
  [/^\/api\/namespaces\/[\w.-]+\/deployments\/[\w.-]+$/, 'deployment_detail'],
];
export const deliveryClass = pathname => routes.get(pathname) ?? namespacedRoutes.find(([re])=>re.test(pathname))?.[1];
const allowedGet = pathname => pathname!=='/api/context/select' && !!deliveryClass(pathname);
// Load the same parser used by the built UI, without Chromium or a disk bundle.
let trendParser;
async function loadTrendParser() {
  const {rolldown}=await import('rolldown');
  const bundle=await rolldown({input:new URL('../src/components/resources/dashboard/signalTrends.ts',import.meta.url).pathname});
  try {
    const {output}=await bundle.generate({format:'esm'});
    return (await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))).parseSignalTrends;
  } finally { await bundle.close(); }
}
// One authorized read per route. Provisional outputs are never delivered. Replay
// the same inputs in memory, then scan ALL outputs after the last registration.
export async function metadataPreflight(base,read,policyOptIn,san,...tokens) {
  return !!await prepareWarm(base,read,policyOptIn,san,null,tokens);
}
async function prepareWarm(base,read,policyOptIn,san,scope,tokens) {
  const inputs=[], outputs=[];
  san.beginAliasDiscovery();
  let ok=true,enabled=false,expectedContext,contexts,trend;
  const end=(Math.floor(Date.now()/3600000)+1)*3600000;
  const q=new URLSearchParams({from:new Date(end-86400000).toISOString(),to:new Date(end).toISOString(),rulesMode:'topChanges10',nodesMode:'topChanges10',namespacesMode:'topChanges10'});
  function hold(route,code) {ok=false; console.log(`route:${route}:${code}`);}
  for(const path of [...(scope?['/api/contexts']:[]),'/api/status','/api/namespaces','/api/dashboard/dataplane','/api/dashboard/signals?signalsFilter=top&signalsSort=priority&signalsLimit=10&signalsOffset=0',...(policyOptIn?['/api/history/settings','/api/history/inventory','/api/history/signal-trends?'+q]:[])]) {
    const u=new URL(path,base), route=routes.get(u.pathname);
    if(route.startsWith('history_') && route!=='history_settings' && !enabled) continue;
    let data;
    try { data=route==='contexts'?scope:await read(u); } catch(e) {hold(route,e instanceof CaptureReadError?e.message:'read_rejected'); continue;}
    inputs.push([u,data,route]);
    try {
      const out=project(data,u,san);
      if(route==='history_settings') enabled=out.policy.enabled && out.signalHistoryCapability?.available===true;
    } catch { /* Replay reports transform failures with no upstream message. */ }
  }
  try {san.replayAliases();} catch {console.log('alias_allocation_rejected'); console.log('metadata_held'); return false;}
  for(const [u,data,route] of inputs) {
    let out;
    try {out=project(data,u,san);} catch {hold(route,'transform_rejected'); continue;}
    outputs.push([u.pathname,out]);
    if(route==='contexts') contexts=out;
    if(route==='history_settings') expectedContext=out.context;
    if(route==='history_trends') try {
      const parse=await (trendParser??=loadTrendParser());
      parse(structuredClone(out),{...Object.fromEntries(q), context:expectedContext, rules:[],nodes:[],namespaces:[]});
      trend={query:q.toString(),dto:out};
    } catch {hold(route,'validation_rejected');}
  }
  for(const [path,out] of outputs) try {checkedRoutePayload(path,out,san,...tokens);}
  catch(e) {hold(routes.get(path),e instanceof PayloadRejection?e.message+':'+e.detail:'validation_rejected');}
  console.log(ok?'metadata_passed':'metadata_held'); return ok?{contexts,historyEnabled:enabled,trend}:null;
}
const owners={signal_catalog:'dashboard-history',dataplane:'cluster-dashboard',signals:'dashboard-signals',history_settings:'dashboard-history',history_trends:'dashboard-history',history_inventory:'dashboard-history'};
function cleanText(text,san,token) { return !privacyCategory(text,san,token); }
export function gatePNG(png, san, token, expected, warmToken, stage=()=>{}, recognize=ocr) {
  stage('png_structure');
  assert.ok(png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')));
  assert.equal(png.readUInt32BE(16),1920); assert.equal(png.readUInt32BE(20),1200);
  let end = false;
  for(let i=8;i<png.length;) {
    const kind=png.toString('ascii',i+4,i+8); assert.ok(['IHDR','IDAT','IEND','sRGB'].includes(kind));
    i+=12+png.readUInt32BE(i); assert.ok(i<=png.length);
    if(kind==='IEND') {assert.equal(i,png.length);end=true;}
  }
  assert.ok(end);
  stage('ocr_tool');
  const text=recognize(png);
  stage('ocr_content');
  verifyOCRText(text,expected,san,token,warmToken);
}
function ocr(png) {
  return execFileSync('tesseract',['stdin','stdout','--psm','11'],{input:png,encoding:'utf8',timeout:45000,stdio:['pipe','pipe','ignore']});
}
export function verifyOCRText(text,expected,san,token,warmToken) {
  const failure=diagnostic('ocr',text,san,token,warmToken);
  if(failure) {console.log(failure);throw Error(failure);}
  for(const [id,ok] of [['length',text.trim().length>80],['anchor',expected.test(text)]]) if(!ok){console.log('OCR rejected: '+id);throw Error();}
}
export async function main(fixture, inspectFixturePanel, fixturePolicyOptIn=false, inspectFixtureHistory, mutateFixtureProjection, mutateFixtureDOM, fixturePixels=false, panelsOnly=process.argv.slice(6).includes('--panels-only')) {
  const [, ,addr,file] = fixture ? ['', '', '127.0.0.1:1','/fixture/quartz.config'] : process.argv; assert.match(addr,/^127\.0\.0\.1:\d+$/);
  const warm = !!fixture || process.argv[4] === '--warm-dashboard';
  const policyOptIn = fixture ? fixturePolicyOptIn : process.argv.slice(6).includes('--warm-history-policy');
  assert.ok(!panelsOnly || warm);
  const prefix='/__capture_panels__/';
  const panelsDist=path.resolve(import.meta.dirname,'../.capture-panels-dist');
  const [token,warmToken]=fixture ? ['a'.repeat(48),'b'.repeat(48)] : readFileSync(0,'utf8').split('\n');
  if(warm) assert.match(warmToken,/^[a-f0-9]{48}$/);
  assert.match(token,/^[a-f0-9]{48}$/);
  const san=new ApiSanitizer(); const backend='http://'+addr;
  async function get(url,context) {
    assert.equal(url.origin,backend); assert.ok(allowedGet(url.pathname));
    if (fixture) return fixture(url,'cold');
    const res=await fetch(url,{headers:{Authorization:`Bearer ${token}`,...(context?{'X-Kview-Context':context}:{})},redirect:'error',signal:AbortSignal.timeout(60000)});
    assert.ok(res.ok && /^application\/json\b/i.test(res.headers.get('content-type')||''));
    return await boundedJSON(res);
  }
  const scope=await get(new URL('/api/contexts',backend)); verifyScope(scope,file);
  const real=scope.active;
  const selected={active:real,contexts:[{name:real,namespace:scope.contexts[0].namespace||''}]};
  const readRoute=(u,upstream=u)=>warm && warmPath(u.pathname,policyOptIn)
    ? readWarm(fixture?addr:process.argv[5],warmToken,real,u.pathname,u.searchParams,fixture && (async (url,init)=>{const value=await fixture(url,'warm',init); return value instanceof Response?value:Response.json(value);}),policyOptIn)
    : get(upstream,real);
  const prepared=warm && await prepareWarm(backend,readRoute,policyOptIn,san,selected,[token,warmToken]);
  if(warm && !prepared) throw Error('Preflight held');
  if(!fixture && warm && process.argv.at(-1)==='--metadata-only') return;
  const contexts=warm?prepared.contexts:san.sanitizeResponse(selected,'/api/contexts');
  const alias=contexts.active;
  const browser=await chromium.launch({executablePath:fixture && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || '/usr/bin/google-chrome',args:['--disable-breakpad','--disable-crash-reporter']});
  try {
    const prefs={v:2,history:{days:1,hours:1,contexts:{[alias]:{severityType:'stackedDelta',rulesType:'stackedDelta',nodesType:'stackedDelta',namespacesType:'stackedDelta'}}}};
    const storageState=prepared?.trend?{cookies:[],origins:[{origin,localStorage:[{name:'kview:userSettings:v1',value:JSON.stringify(prefs)}]}]}:undefined;
    let snapshot=prepared?.trend, policyVerified=false;
    const ctx=await browser.newContext({storageState,viewport:{width:1920,height:1200},colorScheme:'light',serviceWorkers:'block',acceptDownloads:false});
    await ctx.routeWebSocket('**/*',ws=>ws.close());
    const deny={status:403,json:{error:'Unavailable in capture'}};
    let historyFailure, planeEvidence;
    const held=new Set(), emitted=new Set();
    const reportOnce=message=>{if(!emitted.has(message)){emitted.add(message); console.log(message);}};
    function hold(pathname,reason) {
      const route=deliveryClass(pathname); held.add(pathname);
      reportOnce(`route:${route}:${reason}`);
    }
    function assertAvailable(name) {
      for(const path of held) {
        const owner=owners[deliveryClass(path)];
        if(!owner || owner===name) { stage('route_availability'); throw Error('route held'); }
      }
    }
    function reply(path,json) {
      if(held.has(path)) return deny;
      try { return {json:checkedRoutePayload(path,json,san,token,warmToken)}; }
      catch(e) {
        const reason=/^payload:(credential|suspect_pattern|known_original):(unknown|context|status|namespace_list|dataplane|signals|history|other)$/.test(e.message)?e.message:'payload:invalid:unknown';
        hold(path,reason); if(e instanceof PayloadRejection) reportOnce(`route:${deliveryClass(path)}:${e.detail}`); return deny;
      }
    }
    await ctx.route('**/*',async r=>{
      try {
        const u=new URL(r.request().url()); assert.equal(u.origin,origin);
        if(!u.pathname.startsWith('/api/')) {
          assert.equal(r.request().method(),'GET');
          const base=panelsOnly?prefix:'/'; assert.ok(u.pathname.startsWith(base));
          const name=u.pathname===base?'index.html':u.pathname.slice(base.length);
          assert.match(name,/^(?:index\.html|(?:assets\/)?[\w.-]+\.(?:css|js|svg|png|woff2?|ico))$/);
          const root=panelsOnly?panelsDist:dist;
          const local=realpathSync(path.join(root,name));assert.ok(local.startsWith(root+'/'));
          return await r.fulfill({path:local});
        }
        if(held.has(u.pathname)) return await r.fulfill(deny);
        const headers=r.request().headers(), hdr=headers['x-kview-context'];
        const trends=u.pathname==='/api/history/signal-trends', policy=u.pathname==='/api/history/settings';
        if(warm && (trends || policy)) {
          if(policy) {policyVerified=false; if(u.search) throw new CaptureReadError('request_rejected',400);}
          if(hdr!==alias || headers.authorization!=='Bearer preview' || r.request().method()!=='GET' || r.request().postData?.()!=null) throw new CaptureReadError('local_permission_denied',403);
        }
        assert.ok(!hdr || hdr===alias);
        // Sole context is already selected. Never forward a browser POST.
        if(u.pathname==='/api/context/select' && r.request().method()==='POST' && r.request().postDataJSON()?.name===alias) return await r.fulfill(reply(u.pathname,{active:alias}));
        assert.equal(r.request().method(),'GET'); assert.ok(allowedGet(u.pathname));
        if(u.pathname==='/api/contexts') return await r.fulfill(reply(u.pathname,contexts));
        // Startup can mount PodsTable before navigation. Neither its resource list
        // nor its per-container samples supply any of the three warm panels.
        // Never represent an unobserved collection as a successful empty list.
        if(warm && ['pod_metrics','pod_list'].includes(deliveryClass(u.pathname))) return await r.fulfill(deny);
        const upstream=new URL(backend); upstream.pathname=u.pathname.split('/').map(x=>encodeURIComponent(san.restoreForRequest(decodeURIComponent(x)))).join('/');
        for(const [k,v] of u.searchParams) {assert.ok(!/context|token|cluster/i.test(k));upstream.searchParams.append(k,san.restoreForRequest(v));}
        if(warm && policy && !policyOptIn) {reportOnce('route:history_settings:policy_not_authorized');return await r.fulfill(deny);}
        if(warm && (trends || u.pathname==='/api/history/inventory') && (!prepared.historyEnabled || !policyVerified)) {
          reportOnce(`route:${deliveryClass(u.pathname)}:policy_unverified`); snapshot=undefined; return await r.fulfill(deny);
        }
        if(warm && trends) {
          const captured=snapshot; snapshot=undefined; // one shot, never fallback after another read
          if(captured && u.searchParams.toString()===captured.query) return await r.fulfill(reply(u.pathname,captured.dto));
        }
        const data=await readRoute(u,upstream);
        if(warm && policy && !(data.policy.enabled && data.signalHistoryCapability.available)) snapshot=undefined;

        let json;
        try {
          if(warm && u.pathname==='/api/dataplane/signals/catalog') {
            // SignalHistoryPanel only uses the rule ID/label pair and context echo.
            json=project({active:data.active,items:data.items.map(({type,label})=>({type,label}))},u,san);
          } else if(warm && u.pathname==='/api/dataplane/metrics/status') {
            // capability is a Go map envelope key, not necessarily a DTO tag.
            const {installed,allowed}=data.capability;
            assert.ok([data.enabled,installed,allowed].every(v=>typeof v==='boolean'));
            json={...project({active:data.active,enabled:data.enabled},u,san),capability:{installed,allowed}};
          } else json=project(data,u,san);
        }
        catch(e) {
          if(u.pathname==='/api/history/signal-trends' && /^history_(severity|rules|nodes|namespaces)_projection_loss$/.test(e?.message)) {
            if(!historyFailure) console.log(e.message);
            historyFailure ??= e.message; held.add(u.pathname);
          }
          if(!held.has(u.pathname)) hold(u.pathname,'projection_rejected');
          throw e;
        }
        if(fixture) mutateFixtureProjection?.(u.pathname,json);
        const delivery=reply(u.pathname,json);
        if(warm && policy) policyVerified=!delivery.status && data.policy.enabled && data.signalHistoryCapability.available;
        if (panelsOnly && u.pathname==='/api/dashboard/dataplane') planeEvidence=delivery.json?.item;
        await r.fulfill(delivery);
      } catch(e) {
        const pathname=new URL(r.request().url()).pathname;
        if(warm && (warmPath(pathname,policyOptIn) || pathname==='/api/history/settings')) {
          snapshot=undefined;
          const code=e instanceof CaptureReadError?e.message:'local_rejected';
          reportOnce(`route:${deliveryClass(pathname)}:${code}`);
          if(e instanceof CaptureReadError && [401,403].includes(e.status) && code.startsWith('upstream_')) policyVerified=false;
          return await r.fulfill({...deny,status:e instanceof CaptureReadError?e.status:502}).catch(()=>{});
        }
        await r.fulfill(deny).catch(()=>{});
      }
    });
    const page=await ctx.newPage();page.setDefaultTimeout(20000);
    // getToken() reads searchParams. The UI sees a noncredential sentinel, never the session token.
    await page.goto(origin+(panelsOnly?prefix:'/')+'?token=preview');
    const decline=page.getByRole('dialog').getByRole('button',{name:'No thanks',exact:true});
    if(!panelsOnly) {
      await expect(page.getByTestId('nav-dashboard').last()).toBeVisible({timeout:60000});
      await decline.click();
      await expect(page.locator('.MuiDialog-root')).toHaveCount(0,{timeout:10000});
      const panel=page.getByTestId('activity-panel');
      if(await panel.isVisible() && (await panel.boundingBox())?.height>80) await page.getByTestId('activity-panel-toggle').click();
    }
    const done=new Set();
    // Candidates run serially. Only local literals set this cursor; never use
    // exception messages, Playwright call logs, or the contents of OCR stderr.
    let at;
    const stage = value => { at=value; };
    async function take(name,anchor,words,quality) {
      stage('route_availability'); assertAvailable(name); console.log('Checking '+name);
      stage('manifest'); assert.ok(manifest.has(name)); stage('viewport'); await expect(anchor.first()).toBeInViewport({timeout:45000});
      await page.waitForTimeout(650);
      if(fixture) await mutateFixtureDOM?.(name,anchor,san);
      const view={'dashboard-history':'history','cluster-dashboard':'dataplane','dashboard-signals':'signals'}[name];
      if(warm && view) {
        const classify=text=>privacyCategory(text,san,token,warmToken);
        stage('shell_copy'); await prepareShellCopy(page,classify,panelsOnly);
        stage('panel_copy'); await prepareWarmCopy(anchor.first(),name,classify,stage,planeEvidence);
      }
      stage('rendered_scan');
      const text=await page.locator('body').innerText();
      const panelText=await anchor.first().innerText();
      const rejection=privacyCategory(text,san,token,warmToken);
      if(rejection) {
        const inPanel=privacyCategory(panelText,san,token,warmToken);
        let region=inPanel?'panel':'page', evidence=inPanel?panelText:text;
        for(const [label,locator] of [['table',anchor.first().locator('tbody')],['navigation',page.locator('nav, [role="navigation"]')],['header',page.locator('header')]]) {
          const found=(await locator.allInnerTexts()).find(t=>privacyCategory(t,san,token,warmToken));
          if(found){region=label;evidence=found;break;}
        }
        reportOnce(diagnostic(region,evidence,san,token,warmToken));
      }
      // Attribute checks are independent of body text and run on History too.
      // Report every independently localized class before holding this candidate.
      const pngClassifier=panelsOnly && (!fixture || fixturePixels) ? value=>privacyCategory(value,san,token,warmToken) : null;
      const attrHeld=warm && view && await renderedFindings(page,view,rejection?text:null,san,[token,warmToken],reportOnce,pngClassifier,planeEvidence,view==='dataplane' ? value=>privacyCategory(value,san,token,warmToken) : null);
      if(rejection || attrHeld) { stage(rejection && attrHeld?'text_and_attribute_rejected':rejection?'text_rejected':'attribute_rejected'); throw Error(); }
      stage('route_availability');
      assertAvailable(name);
      stage('page_error');
      if(/request failed|startup did not complete|failed to load|Unavailable in capture/i.test(text)){console.log('page_error');throw Error();}
      stage('quality_before_pixels'); if (quality) await quality();
      stage('history_projection'); if(name==='dashboard-history' && historyFailure) throw Error();
      stage('fixture_inspection'); if(fixture) { await inspectFixturePanel?.(name,anchor,san); if(!fixturePixels){done.add(name);return;} }
      stage('screenshot'); const png=await page.screenshot({animations:'disabled'});
      stage('quality_after_pixels'); if (quality) await quality();
      gatePNG(png,san,token,words,warmToken,stage); stage('route_availability'); assertAvailable(name);
      if(fixture){done.add(name);return;} // Pixels are verified in memory, never promoted.
      stage('promotion'); assert.equal(realpathSync(output),output);
      const tmp=path.join(output,'.capture-'+randomUUID());try{writeFileSync(tmp,png,{flag:'wx',mode:0o644});renameSync(tmp,path.join(output,name+'.png'));}finally{try{unlinkSync(tmp);}catch{}} done.add(name);console.log('Promoted '+name+'.png');
    }
    const tab=(label,root=page)=>root.getByRole('tab',{name:label,exact:true});
    const rows=s=>page.getByTestId('resource-list-'+s).locator('.MuiDataGrid-row[data-id]');
    async function drawer(s){await expect(rows(s).first()).toBeVisible({timeout:60000});assert.ok(await openFirstResourceDrawer(page,s));return page.getByTestId('drawer-'+s);}
    async function close(d){await d.getByRole('button',{name:'Close drawer'}).click();await expect(d).toHaveCount(0);}
    async function candidate(name, run) {
      stage('tab_navigation');
      try { await run(); if(warm) console.log(`candidate:${name}:accepted:${fixture&&!fixturePixels?'dom_only':'pixels'}`); }
      catch { if(warm) console.log(`candidate:${name}:held:${at}`); console.log('Held: '+name+'.png'); }
    }
    const check = (root,view) => async () => assert.ok(await root.evaluate(populated,view));
    async function select(p,label,value) {
      const header = p.getByLabel(label.replace(/ (?:Type|Filter)$/, ' chart header'),{exact:true});
      const box = header.getByRole('combobox',{name:label,exact:true});
      if(await box.count() !== 1) { console.log('history_control_missing'); throw Error(); }
      if((await box.innerText()).trim()===value) return;
      await box.click({timeout:5000});
      await page.getByRole('option',{name:value,exact:true}).click();
      await expect(box).toHaveText(value);
    }
    // Exercise the real read-only list/detail before requesting cache-derived dashboards.
    if (!warm) {
      await openSection(page,'namespaces');
      const seed=await drawer('namespaces'); await tab('Inventory',seed).click();
      await expect.poll(()=>seed.evaluate(populated,'inventory'),{timeout:10000}).toBe(true).catch(()=>{});
      await close(seed);
    }
    if(!panelsOnly) {
      await page.getByTestId('nav-dashboard').last().click();
      if(warm) await compactDashboardRail(page);
    }
    if(process.argv[4]!=='--namespace-only') for(const [id,name] of [['dataplane','cluster-dashboard'],['signals','dashboard-signals'],['history','dashboard-history']]) {
      await candidate(name, async () => {
        await page.locator('#dashboard-tab-'+id).click(); const p=page.locator('#dashboard-panel-'+id);
        await expect(p).toBeVisible(); if(!fixture) await page.waitForTimeout(30000);
        if(fixture && id==='history') await inspectFixtureHistory?.(p);
        stage('initial_evidence');
        if(id==='history') {
          const period=p.getByRole('combobox',{name:'Period',exact:true});
          const titles=['Severity','Signal types','Nodes','Namespaces'];
          const ids=['severity','rules','nodes','namespaces'];
          const report=reasons=>reasons.forEach((reason,i)=>console.log(`history_${ids[i]}_${reason}`));
          if(historyFailure) throw Error();
          const reasons=()=>p.evaluate(populated,'history-reasons');
          const waitEvidence=async()=>{
            try { await expect.poll(async()=>{ await frameHistory(p); return p.evaluate(populated,'history'); },{timeout:fixture?3000:30000}).toBe(true); }
            catch { assertAvailable(name); if(historyFailure) throw Error(); const failed=await reasons(); report(failed); return failed; }
            return null;
          };
          await p.locator('[aria-label="Severity chart header"]').or(p.getByText(/^Signal history is off for this context|^Could not verify local History settings/)).first().waitFor({timeout:20000}).catch(()=>{});
          assertAvailable(name);
          if(await p.getByText(/^Signal history is off for this context/).isVisible()) { console.log('history_policy_off'); throw Error(); }
          if(await p.getByText(/^Could not verify local History settings/).isVisible()) { console.log('history_policy_unavailable'); throw Error(); }
          stage('history_controls');
          for(const [i,title] of titles.entries()) {
            try {
              await p.getByRole('combobox',{name:title+' Type',exact:true}).waitFor();
              await select(p,title+' Type','Stacked Delta');
              if(i) await select(p,title+' Filter','Top 10');
            } catch {assertAvailable(name);console.log(`history_${ids[i]}_control_failed`); throw Error();}
          }
          stage('history_evidence'); const failed=await waitEvidence();
          if(failed) {
            // Only widen an accepted, genuinely empty short window, once. Never
            // use a period change to hide a parse, geometry or control failure.
            if(!failed.every(r=>['ready','no_observations','no_ranked_changes','no_severity_delta'].includes(r))) throw Error();
            const alternate={'24 hours':'7 days','7 days':'30 days'}[(await period.innerText()).trim()];
            if(!alternate) throw Error();
            stage('history_period_control'); await period.click(); await page.getByRole('option',{name:alternate,exact:true}).click();
            await expect(period).toHaveText(alternate); console.log('history_alternate_period');
            stage('history_alternate_evidence'); if(await waitEvidence()) throw Error();
          }
        } else {
          try { await expect.poll(()=>p.evaluate(populated,id),{timeout:fixture?2000:30000}).toBe(true); }
          catch { assertAvailable(name); const busy=await p.locator('[aria-label$="loading status"]:visible').count(); console.log(busy?'panel_loading':'panel_evidence_missing'); throw Error(); }
        }
        await take(name,p,{dataplane:/Known Resources/i,signals:/\b(?:First\s+seen|Last\s+verified|Initially\s+detected|Last\s+checked)\b/i,history:/Stacked Delta/i}[id],check(p,id));
      });
    }
    if(fixture) return done;
    if(warm) { if(done.size !== 3) process.exitCode=1; return; }
    await openSection(page,'namespaces');
    await expect(rows('namespaces').first()).toBeVisible();
    const nsNames=(await rows('namespaces').allTextContents()).map(t=>t.match(/namespace-\d+/)?.[0]).filter(Boolean);
    await candidate('namespace-list', async () => {
      await expect(rows('namespaces').first()).toBeVisible();
      const {rows: targets,settings} = exampleAssignments(await rows('namespaces').locator('[data-field="name"]').allInnerTexts().then(xs=>xs.map(x=>x.match(/\bnamespace-\d{3,}\b/)?.[0]).filter(Boolean)),alias,n=>san.isAlias(n));
      await page.evaluate(tags=>{
        const key='kview:userSettings:v1'; const current=JSON.parse(localStorage.getItem(key)||'{"v":2}');
        localStorage.setItem(key,JSON.stringify({...current,resourceTags:tags}));
      },settings);
      await page.reload(); await expect(page.getByTestId('nav-dashboard').last()).toBeVisible();
      if(await decline.waitFor({timeout:3000}).then(()=>true,()=>false)) await decline.click();
      await expect(page.locator('.MuiDialog-root')).toHaveCount(0);
      await openSection(page,'namespaces');
      const verify = async () => {
        for(const [i,n] of targets.entries()) {
          const row=rows('namespaces').filter({has:page.locator('[data-field="name"]').getByText(n,{exact:true})});
          const chip=row.locator('[data-field="resourceTags"] .MuiChip-root:visible').filter({hasText:settings.definitions[i].name});
          await expect(chip).toHaveText(settings.definitions[i].name); await expect(chip).toBeInViewport();
        }
      };
      await take('namespace-list',rows('namespaces'),/namespace-?\s*\d{3}/i,verify);
    });
    let d=await drawer('namespaces');
    for(const label of ['Signals','Inventory','Capacity']) {
      const id=label.toLowerCase(), name='namespace-detail-'+id, view=id==='signals'?'namespace-signals':id;
      await candidate(name,async()=>{await tab(label,d).click(); await expect(tab(label,d)).toHaveAttribute('aria-selected','true');
        await expect.poll(()=>d.evaluate(populated,view),{timeout:8000}).toBe(true);
        await take(name,d,{signals:/Signal|Attention/i,inventory:/Workloads/i,capacity:/Pods sampled|ResourceQuotas|LimitRanges/i}[id],check(d,view));});
    }
    await close(d);
    if (process.argv[4]) return;
    await openSection(page,'pods');
    for(const ns of nsNames){if(await rows('pods').count())break;await selectSidebarNamespace(page,ns);await rows('pods').first().waitFor({timeout:3500}).catch(()=>{});}
    await take('pods-list',rows('pods'),/pods/i);d=await drawer('pods');await tab('Containers',d).click();
    await take('pod-detail-containers',d.locator('.MuiAccordionSummary-root'),/environment|volume mounts|image pull policy/i).catch(()=>console.log('Container candidate rejected'));await close(d);
    await openSection(page,'deployments');if(await rows('deployments').first().waitFor({timeout:10000}).then(()=>true,()=>false)) {
      d=await drawer('deployments'); const map=tab('Resource Map',d);if(await map.isVisible()){await map.click();const graph=d.getByRole('region',{name:'Resource relationship map'});if(await graph.locator('.react-flow__edge').first().waitFor({timeout:12000}).then(()=>true,()=>false))await take('deployment-resource-map',graph,/map/i).catch(()=>console.log('Map candidate rejected'));}await close(d);
    }
    await page.getByTestId('settings-toggle').click();await page.getByTestId('settings-nav-dataplane').click();
    for(const id of ['overview','enrichment','signals']){const t=page.getByTestId('settings-dataplane-tab-'+id);await t.click();await expect(t).toHaveAttribute('aria-selected','true');const words={overview:/Profile and Scheduler/i,enrichment:/namespace enrichment/i,signals:/Signal Catalog/i}[id];await take('settings-dataplane'+(id==='overview'?'':'-'+id),page.getByText(words),words);}
    assert.equal(realpathSync(output),output);
    for(const name of manifest)if(!done.has(name))console.log('Unavailable: '+name+'.png');
  } finally {await browser.close();}
}
if(process.argv[2]==='--offline-test') {
  const s=new ApiSanitizer();s.sanitizeResponse({name:'private-canary'},'/api/pods');assert.ok(!cleanText('private-canary',s,'dummy-token'));assert.ok(!cleanText('10.2.3.4',s,'dummy-token'));assert.ok(cleanText('pod-001 ready',s,'dummy-token'));assert.equal(presentation({name:'free text',count:3},s).name,'—');assert.deepEqual(presentation({items:[{'private-canary':1,count:3,name:'private-123'}]},s),{items:[{count:3,name:'—'}]});assert.ok(!allowedGet('/api/namespaces/example/secrets'));assert.throws(()=>verifyScope({contexts:[]},'/fixture'));assert.throws(()=>gatePNG(Buffer.alloc(40),s,'dummy',/test/));console.log('Offline gates passed');
} else if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main().catch(()=>{console.log('capture_stopped');process.exitCode=1;});

import { statusSchema, namespaceSchema, dataplaneSchema, inventorySchema, trendsSchema, revisionSchema, podListSchema } from './capture-wire.mjs';
import { signalsSchema, filterSchema, facetContract } from './signal-projection.mjs';

const suspect = /(?:https?:\/\/|\b(?:bearer\s+\S+|eyJ[\w-]+\.|[\da-f]{24,}|\d{1,3}(?:\.\d{1,3}){3})\b|\/(?:home|etc|var)\/|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[\w-]+\.(?:internal|local|com|net|org|io)\b|-----BEGIN|[?&]token=)/i;
export function privacyCategory(text,san,...tokens) {
  if(tokens.some(t=>t && text.includes(t))) return 'credential';
  if(suspect.test(text)) return 'suspect_pattern';
  if(san.containsOriginal(text)) return 'known_original';
  return null;
}
export function diagnostic(region,text,san,...tokens) {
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
export class PayloadRejection extends Error {
  constructor(message,site,path,role) { super(message); this.detail=`site:${site}:${path || '*'}:${role}`; }
}
export function validateRoutePayload(publicRules,pathname,json,san,...tokens) {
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
export const allowedGet = pathname => pathname!=='/api/context/select' && !!deliveryClass(pathname);

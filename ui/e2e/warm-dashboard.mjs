// This transport never sees a browser URL origin, headers, body or credentials.
const paths = new Map([
  ['/api/dashboard/dataplane', {}],
  ['/api/dashboard/signals', {signalsQ:/^$/,signalsFilter:/^(top|all)?$/,signalsSort:/^priority$/,signalsLimit:/^(10|25|50|100)$/,signalsOffset:/^0$/,signalsCombined:/^true$/}],
  ['/api/history/signal-trends', {from:instant(),to:instant(),resolutionMinutes:/^(15|60)$/, ...Object.fromEntries(['rulesMode','nodesMode','namespacesMode'].map(k=>[k,/^top(Signals|Changes)10$/]))}],
]);
function instant() { return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/; }
const policyPath = '/api/history/settings';
export const warmPath = (path, policyOptIn=false) => paths.has(path) || (policyOptIn === true && path === policyPath);
export class CaptureReadError extends Error {
  constructor(code,status=502) { super(code); this.status=status; }
}
const reject=(code,status)=>{ throw new CaptureReadError(code,status); };
// Count decoded body bytes, not Content-Length (possibly compressed or absent).
export async function boundedJSON(response) {
  const chunks=[]; let bytes=0;
  for await (const chunk of response.body) {
    bytes+=chunk.byteLength;
    if(bytes>4*1024*1024) reject('reply_oversize',413);
    chunks.push(chunk);
  }
  try {return JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));} catch {reject('invalid_json');}
}
export async function readWarm(addr, token, context, path, params, send=fetch, policyOptIn=false) {
  const invalid = () => reject('request_rejected',400);
  if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(addr) || Number(addr.split(':')[1])>65535 || !warmPath(path,policyOptIn)) invalid();
  const url = new URL(path,'http://'+addr);
  for (const [k,v] of params) {
    const rules=paths.get(path) ?? {};
    if (!Object.hasOwn(rules,k) || !rules[k].test(v) || url.searchParams.has(k)) invalid();
    url.searchParams.set(k,v);
  }
  if(path==='/api/history/signal-trends') {
    const q=url.searchParams, step=Number(q.get('resolutionMinutes') ?? 60)*60000;
    const from=Date.parse(q.get('from')), to=Date.parse(q.get('to')), buckets=(to-from)/step;
    // JS initial windows carry milliseconds; Go echoes whole-second bounds,
    // which the UI preserves for edits against its last accepted snapshot.
    for(const k of ['from','to']) {
      const value=q.get(k), t=Date.parse(value);
      if(!Number.isFinite(t) || ![new Date(t).toISOString(),new Date(t).toISOString().replace('.000Z','Z')].includes(value)) invalid();
    }
    if(!['rulesMode','nodesMode','namespacesMode'].every(k=>q.has(k)) || from<0 || !Number.isInteger(buckets) ||
      buckets<=0 || buckets>(step===900000?96:2160) || from%step || to%step) invalid();
  }
  let res;
  try {res=await send(url,{method:'GET',headers:{Authorization:`Bearer ${token}`,'X-Kview-Context':context},redirect:'error',signal:AbortSignal.timeout(60000)});
  } catch {reject('transport_failed');}
  if(!res.ok) {
    await res.body?.cancel().catch(()=>{});
    const known=[400,401,403,404,408,409,413,422,503].includes(res.status);
    reject(known?'upstream_'+res.status:'upstream_http_error',known?res.status:502);
  }
  if(res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
    await res.body?.cancel().catch(()=>{}); reject('not_json');
  }
  let data;
  try {data=await boundedJSON(res);} catch(e) {if(e instanceof CaptureReadError) throw e; reject('body_read_failed');}
  if (data?.[path.startsWith('/api/history/')?'context':'active']!==context) reject('context_mismatch');
  if (path === policyPath) {
    const {policy,signalHistoryCapability,errorCode} = data;
    if (errorCode !== '' || typeof policy?.enabled !== 'boolean' || 'signalHistory' in policy ||
        ![30,90].includes(policy.retentionDays) || typeof signalHistoryCapability?.available !== 'boolean') reject('policy_invalid');
    return {context,policy:{enabled:policy.enabled,retentionDays:policy.retentionDays},
      signalHistoryCapability:{available:signalHistoryCapability.available}};
  }
  return data;
}

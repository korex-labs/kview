// Capture-only wire contract. Unknown fields never reach identity registration.
// Keys are from ClusterDashboardSignalsSummary, dashboardSignalFilters and
// ClusterDashboardDerivedPanel. Never infer identity from a leaf key alone.
const split = s => s.split(' ');
const columns = (s, type) => Object.fromEntries(split(s).map(k=>[k,type]));
const numbers = s => columns(s,'number');
const choices = s => new Set(split(s));
const severity = choices('high medium low');
const kinds = choices('Namespace Node Pod Deployment DaemonSet StatefulSet ReplicaSet Job CronJob HorizontalPodAutoscaler Service Ingress ConfigMap Secret ServiceAccount Role RoleBinding PersistentVolume PersistentVolumeClaim HelmRelease ResourceQuota Container');
const helm = choices('unknown deployed uninstalled superseded failed uninstalling pending-install pending-upgrade pending-rollback');
// These fields exist on the server, but no captured dashboard displays them.
// Validate the producer shapes before dropping them; collect drawer-only names
// in the same runner registry, even though no drawer is opened in capture.
function inspectHelm(panel, san) {
  const invalid=()=>{throw Error('Invalid Signals Helm DTO');};
  const object=v=>{if(!v || Object.getPrototypeOf(v)!==Object.prototype) invalid();};
  function each(o,k,fn) {
    if(!Object.hasOwn(o,k)) return;
    if(!Array.isArray(o[k])) invalid();
    o[k].forEach(fn);
  }
  const identity=(v,kind)=>{if(typeof v!=='string') invalid(); san.captureIdentity(v,kind);};
  const status=v=>{if(!helm.has(v)) invalid();};
  function common(o) {
    object(o);
    each(o,'statuses',status);
    each(o,'namespaces',v=>identity(v,'namespace'));
  }
  object(panel);
  if(Object.hasOwn(panel,'status')) {
    object(panel.status);
    for(const [key,count] of Object.entries(panel.status)) {
      status(key);
      if(!Number.isSafeInteger(count) || count<=0) invalid();
    }
  }
  each(panel,'charts',chart=>{
    common(chart);
    if(Object.hasOwn(chart,'chartName') && chart.chartName!=='(unknown chart)') identity(chart.chartName,'helmchart');
    each(chart,'versions',version=>{
      common(version);

      each(version,'deployments',release=>{
        object(release);
        if(Object.hasOwn(release,'status')) status(release.status);
        for(const [k,kind] of [['name','helmrelease'],['namespace','namespace']]) {
          if(Object.hasOwn(release,k)) identity(release[k],kind);
        }
      });
    });
  });
}
const states = choices('unknown fresh stale partial complete none ok ready empty denied unavailable not_loaded starting degraded sparse inexact cache cached');
const observation = {...numbers('total unhealthy'),...columns('freshness coverage degradation completeness state observerState',states)};
const row = {kind:kinds,resourceKind:kinds,name:'identity',resourceName:'identity',namespace:'identity',scopeLocation:'identity',scope:choices('namespace cluster'),severity,...numbers('score firstSeenAt lastSeenAt'),signalType:'rule'};
const category = choices('priority acknowledgement severity kind signal_type namespace namespace_favourite namespace_recent tag');
export const filterSchema = {category,severity,count:'number',id:'facet',label:'facet',color:'tag-color'};
const fixedLabels = new Map(Object.entries({
  'priority/top':'Top priority','priority/newest':'Newest',
  'acknowledgement/open':'Open','acknowledgement/acknowledged':'Acknowledged',
  'severity/high':'High severity','severity/medium':'Medium severity','severity/low':'Low severity',
  'namespace_recent/namespace_recent:all':'All','namespace_favourite/namespace_favourite:all':'All',
}));
const compactKinds = new Map(Object.entries({HorizontalPodAutoscaler:'HPA',PersistentVolumeClaim:'PVC',PersistentVolume:'PV',ServiceAccount:'SA'}));
// buildDashboardSignalFilters: the toolbar groups by category but selects and
// deduplicates by ID. Recent/favourite members intentionally share namespace IDs.
// Only canonical display text has a redacted form. Never use a private
// identity's reversible alias to infer (or restore) a public option name.
function displayLabel(canonical,san) {
  return san?.containsOriginal(canonical) ? '[redacted]' : canonical;
}
export function facetContract({category:c,id,label},rules,projectedRegistry) {
  if(!category.has(c) || typeof id!=='string' || typeof label!=='string' || !label) return null;
  const fixed=fixedLabels.get(c+'/'+id);
  if(fixed) return displayLabel(fixed,projectedRegistry)===label ? {prefix:id} : null;
  const colon=id.indexOf(':');
  if(colon<1 || colon===id.length-1) return null;
  const prefix=id.slice(0,colon+1), suffix=id.slice(colon+1);
  if(c==='kind' && prefix==='kind:' && kinds.has(suffix) && label===displayLabel(compactKinds.get(suffix)??suffix,projectedRegistry) ||
     c==='signal_type' && prefix==='signal:' && rules.has(suffix) && label===displayLabel(rules.get(suffix),projectedRegistry)) return {prefix:id};
  if(prefix==='namespace:' && ['namespace','namespace_favourite','namespace_recent'].includes(c) && label===suffix) return {prefix,suffix,kind:'namespace'};
  if(c==='tag' && prefix==='tag:') return {prefix,suffix,kind:'tag'};
  return null;
}
// Top/all only: derived row lengths and positive problem counts feed quick
// filters even when the derived table is closed. meta is eagerly dereferenced
// when constructing a chart click target. No chart drawer is captured.
const chart = {needsAttention:'number'};
const node = {problematicPods:'number'};
export const signalsSchema = {active:'identity',item:{visibility:{nodes:observation,namespaces:observation},coverage:{...numbers('visibleNamespaces listOnlyNamespaces detailEnrichedNamespaces relatedEnrichedNamespaces awaitingRelatedRowProjection enrichmentTargets rowProjectionCachedNamespaces namespacesInResourceTotals'),resourceTotalsCompleteness:states,hasActiveEnrichmentSession:'boolean',persistenceHydrating:'boolean'},signals:{...numbers('total high medium low emptyNamespaces stuckHelmReleases abnormalJobs abnormalCronJobs emptyConfigMaps emptySecrets potentiallyUnusedPVCs potentiallyUnusedServiceAccounts quotaWarnings podRestartSignals workloadWarnings serviceWarnings ingressWarnings pvcWarnings roleWarnings roleBindingWarnings hpaWarnings containerNearLimit nodeResourcePressure itemsTotal itemsOffset itemsLimit'),suppressed:numbers('total snoozed untilChanged'),itemsHasMore:'boolean',aggregateFreshness:states,aggregateDegradation:states,itemsFilter:choices('top all newest'),itemsSort:choices('priority newest'),items:[row],top:[row],suppressedItems:[row],filters:[filterSchema]},derived:{nodes:{nodes:[node],total:'number'},helmCharts:{meta:{},total:'number',charts:[chart]}}}};
export function projectSignals(data, san, rules) {
  const derived=data?.item?.derived;
  if(derived && Object.hasOwn(derived,'helmCharts')) inspectHelm(derived.helmCharts,san);
  for(const node of derived?.nodes?.nodes ?? []) {
    if(node.name && node.name!=='(unscheduled)') san.captureIdentity(node.name,'node');
    for(const ns of node.namespaces ?? []) san.captureIdentity(ns,'namespace');
  }
  const publicOptions=[];
  function visit(value, spec, parent, key) {
    if(spec===filterSchema) {
      const facet=value && facetContract(value,rules);
      if(!facet) throw Error('Invalid Signals facet');
      const {category,count,severity,color}=value;
      const id=facet.kind ? facet.prefix+san.captureIdentity(facet.suffix,facet.kind) : value.id;
      const label=facet.kind ? san.captureIdentity(value.label,facet.kind) : value.label;
      const option={category,id,label,count:visit(count,'number'),
        ...(category==='tag' && typeof color==='string' && /^#[0-9a-f]{6}$/i.test(color)?{color}:{}),
        ...(severity===undefined?{}:{severity:visit(severity,filterSchema.severity)})};
      if(!facet.kind) publicOptions.push(option);
      return option;
    }
    if(value == null) return value;
    if(Array.isArray(spec)) { if(Array.isArray(value)) return value.map(v=>visit(v,spec[0])); }
    else if(spec instanceof Set) { if(typeof value==='string') return spec.has(value)?value:'—'; }
    else if(typeof spec==='object') {
      if(typeof value==='object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(spec).filter(([k])=>Object.hasOwn(value,k)).map(([k,s])=>[k,visit(value[k],s,value,k)]));
    } else if(spec==='number' || spec==='boolean') { if(typeof value===spec) return value; }
    else if(typeof value==='string') {
      if(spec==='rule') return rules.has(value)?value:'—';
      return san.captureIdentity(value,key==='active'?'context':key==='namespace'||key==='namespaces'?'namespace':'resource');
    }
    throw Error('Invalid Signals DTO');
  }
  const out=visit(data,signalsSchema);
  // Rows and derived panels in this reply can register later than its filters.
  // Complete registration before choosing display text. Batch replay also sees
  // identities from subsequent routes. The final scan checks the marker itself.
  for(const f of publicOptions) f.label=displayLabel(f.label,san);
  return out;
}

import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';
// GET /dashboard/signals has no standalone breakdown map: facet counts are
// ClusterDashboardSignalFilter rows; suppression and derived Helm status are separate.
// Go emits labels separately from selection IDs; see buildDashboardSignalFilters,
// appendRequestedNamespaceFilters, dashboardSignalTagFilters and dashboardSignalKindLabel.
export function signalFacets(ns) {
  const row=(category,id,label,count,severity)=>({category,id,label,count,...(severity?{severity}:{})});
  return [row('priority','top','Top priority',5),row('priority','newest','Newest',10),
    row('acknowledgement','open','Open',50),row('acknowledgement','acknowledged','Acknowledged',0),
    ...['High','Medium','Low'].map((s,i)=>row('severity',s.toLowerCase(),s+' severity',[17,17,16][i],s.toLowerCase())),
    {...row('tag','tag:invented-id','Invented tag',3),color:'#87abcd'},
    row('kind','kind:Pod','Pod',50,'high'),row('signal_type','signal:pod_restarts','Pod restarts',50,'high'),
    row('namespace','namespace:'+ns,ns,50,'high'),
    ...['namespace_favourite','namespace_recent'].flatMap(c=>[row(c,c+':all','All',50,'high'),row(c,'namespace:'+ns,ns,50,'high')])];
}
export function denseSignals(context,namespace,identity) {
  const {visibility,coverage,derived,signals}=readyDashboardResponse().item;
  const items=Array.from({length:50},(_,i)=>({kind:'Pod',resourceKind:'Pod',name:i?'invented-pod-'+i:identity,resourceName:i?'invented-pod-'+i:identity,namespace,scopeLocation:namespace,scope:'namespace',severity:['high','medium','low'][i%3],score:90-i,signalType:'pod_restarts',reason:'invented-private',labels:{Signals:'invented-only'},focus:{resource:'pods',namespace,filter:identity,label:identity}}));
  const filters=signalFacets(namespace);
  const statuses=['deployed','failed'];
  const charts=['(unknown chart)','invented-chart'].map(chartName=>({chartName,namespaces:[namespace],namespaceCount:1,statuses,releases:2,versions:[{chartVersion:'invented-version',releases:2,statuses,namespaces:[namespace],deployments:statuses.map((status,i)=>({name:'invented-release-'+i,namespace,status,revision:1}))}]}));
  return {active:context,item:{visibility,coverage,derived:{nodes:{...derived.nodes,total:2,nodes:['(unscheduled)','invented-worker'].map(name=>({name,namespaces:[namespace],namespaceCount:1,pods:1,severity:'low'}))},helmCharts:{...derived.helmCharts,total:2,status:{deployed:2,failed:2},charts}},signals:{...signals,total:50,high:17,medium:17,low:16,podRestartSignals:50,itemsTotal:50,itemsLimit:50,items,top:items.slice(0,5),suppressed:{total:1,snoozed:1,untilChanged:0},suppressedItems:[{...items[0],name:'invented-snoozed',resourceName:'invented-snoozed'}],filters}}};
}

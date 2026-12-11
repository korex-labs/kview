// Runner-only provenance. A verified slot explains a hold; it never admits it.
import {planeSlotCopy} from './warm-rendered-copy.mjs';
const {panels,tiles,sections,usage,furtherCopy,slotVariants}=planeSlotCopy();
const sectionNames=['resources','usage','scope','coverage','stats'];
const paper='[data-capture-section]';
const grid=paper+' > div:nth-child(3) > div';
const row='[data-capture-section="stats"] > div:nth-child(3) > div';
export const planeSelectors=[
  ['section_heading',paper+' > div:first-child > h6.MuiTypography-subtitle2'],
  ['section_hint',paper+' > div:first-child > h6 + span:has(> button.MuiIconButton-root:only-child)'],
  ['tile_caption',grid+' > .MuiTypography-caption:first-child:has(+ h6:last-child)'],
  ['tile_value',grid+' > .MuiTypography-caption:first-child + h6:last-child'],
  ['stat_label',paper+' tbody > tr > td:first-child'],
  ['usage_heading',grid+' > .MuiTypography-overline:first-child'],
  ['usage_note',paper+' > div:nth-child(2) > .MuiChip-root > .MuiChip-label:not(:has(*))'],
  ['gauge_label',row+' > div:first-child > div:only-child > span:first-child'],
  ['gauge_summary',row+' > div:nth-child(3):last-child'],
  ['gauge_segment',row+' > div:nth-child(2) > div:only-child > div[aria-label]'],
];
const resourceKeys=['pods','deployments','daemonSets','statefulSets','replicaSets','jobs','cronJobs','horizontalPodAutoscalers','services','ingresses','persistentVolumeClaims','configMaps','secrets','serviceAccounts','roles','roleBindings','helmReleases','customResources','resourceQuotas','limitRanges'];
const fixed=t=>['producer_template',t], num=n=>['numeric',String(n)], source=s=>['actual_source',s];
function segments(d) {
  if(!d) return [];
  const {requests:r,traffic:t,cache:c,execution:e}=d;
  const rows=[['Served from cache',r.freshHits],['Fetch required',r.misses],['Restored payload',t.hydratedBytes],['Fetched payload',t.liveBytes],
    ['Stored payload',c.currentBytes],['Payload fetched this session',t.liveBytes],['Mean duration',e.avgRunMs],['Gap to slowest run',Math.max(0,e.maxRunMs-e.avgRunMs)]];
  return [...rows.map(([label,n])=>[n,[fixed(label+': '),num(n)]]),...(d.sources??[]).flatMap(s=>
    [[' served from cache',Math.max(0,s.requests-s.fetches)],[' retrieved',s.fetches],[' failed',s.errors]].map(([label,n])=>[n,[source(s.source),fixed(label+': '),num(n)]]))].filter(([n])=>n>0).map(([,parts])=>parts);
}
export function planeProvenance(slot,kind,value,hit,item) {
  if(!slot) return ['unknown','unknown'];
  const [section,id,i]=slot, panel=panels[sectionNames.indexOf(section)];
  if(!panel || !Number.isInteger(i) || i<0) return ['unknown','unknown'];
  let parts, pair;
  if(id==='section_heading' && i===0 && !kind) pair=panel.slice(0,2);
  else if(id==='section_hint' && i===0 && kind==='aria-label') pair=panel.slice(2);
  else if(id==='tile_caption' && section==='resources' && !kind) pair=tiles[i];
  else if(id==='tile_value' && section==='resources' && !kind && Number.isFinite(item?.resources?.[resourceKeys[i]])) parts=[num(item.resources[resourceKeys[i]])];
  else if(id==='usage_heading' && section==='usage' && !kind && i<2) pair=usage[i];
  else if(id==='stat_label' && !kind) pair=section==='usage' && i<4 ? usage[2+i%2] : sections[panel[0]]?.[i];
  else if(id==='usage_note' && section==='usage' && !kind && i===0 && item?.usage?.note) parts=[['api_note',item.usage.note]];
  else if(id==='gauge_segment' && kind==='aria-label') parts=segments(item?.dataplane)[i];
  else if(id==='gauge_label' && !kind) {
    if(i<4) pair=sections[panels[4][0]][i];
    else { const s=item?.dataplane?.sources?.[i-4]?.source; if(s) parts=[source(s.charAt(0).toUpperCase()+s.slice(1)),fixed(' Hit/Miss')]; }
  }
  if(pair && [...pair,furtherCopy.get(pair[0]),slotVariants.get(pair[1])].includes(value)) parts=[fixed(value)];
  if(hit && parts?.map(([,s])=>s).join('')===value) {
    let start=0;
    for(const [role,s] of parts) {
      const end=start+s.toLowerCase().length;
      if(hit.start>=start && hit.end<=end) return [id,role];
      start=end;
    }
  }
  return [id,'unknown'];
}

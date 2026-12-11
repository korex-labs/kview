// Complete readings from the projected DTO, in GaugeTableRow producer order.
// A variant changes literal text only. Source, measurement, units and order are invariant.
import {fmtBytes, fmtPercent} from '../src/utils/format.ts';

export function gaugeRows(d) {
  if (!d) return [];
  const {requests:r, traffic:t, cache:c, execution:e}=d;
  const segment=(n,labels,source='')=>({values:[source,String(n)], copies:labels.map(s=>`${source ? source+' ' : ''}${s}: ${n}`), n});
  const reading=(values,...templates)=>({values,copies:templates.map(parts=>parts.map((s,i)=>s+(values[i]??'')).join(''))});
  const ratio=(pct,hits,total)=>reading([fmtPercent(pct),String(hits),String(total)],
    ['', ' hit · ', '/', ' req'], ['', ' cache hits · requests: ', '/', '']);
  return [
    {segments:[segment(r.freshHits,['Served from cache','Fresh hits','Reads without fetching']),segment(r.misses,['Fetch required','Cache misses','Reads needing retrieval'])],summary:ratio(r.hitRatio,r.freshHits,r.total)},
    {segments:[segment(t.hydratedBytes,['Restored payload','Hydrated bytes','Bytes recovered from disk']),segment(t.liveBytes,['Fetched payload','Live bytes','Bytes retrieved online'])],summary:reading([fmtBytes(t.liveBytes),fmtBytes(t.hydratedBytes)],['',' live · ',' restored'],['Fetched ', ' · recovered ', ''])},
    {segments:[segment(c.currentBytes,['Stored payload','Cached bytes','Bytes retained']),segment(t.liveBytes,['Payload fetched this session','Session live bytes','Bytes retrieved since startup'])],summary:reading([String(c.snapshotsStored),fmtBytes(c.avgBytesPerSnapshot)],['',' snapshots · ',' avg'],['Cached snapshots: ',' · mean size: ',''])},
    {segments:[segment(e.avgRunMs,['Mean duration','Average run','Mean runtime']),segment(Math.max(0,e.maxRunMs-e.avgRunMs),['Gap to slowest run','Maximum minus average','Peak less mean duration'])],summary:reading([String(e.avgRunMs),String(e.maxRunMs),String(e.preemptions)],['','ms avg · ','ms max · ',' preempt'],['Mean ','ms · peak ','ms · preemptions: ',''])},
    ...(d.sources??[]).map(s=>({segments:[segment(Math.max(0,s.requests-s.fetches),['served from cache','hits','reads without fetching'],s.source),segment(s.fetches,['retrieved','fetches','new reads'],s.source),segment(s.errors,['failed','errors','unsuccessful requests'],s.source)],
      label:reading([s.source.charAt(0).toUpperCase()+s.source.slice(1)],['',' Hit/Miss'],['',' cache outcomes']),
      summary:ratio(s.requests>0?(s.requests-s.fetches)*100/s.requests:0,Math.max(0,s.requests-s.fetches),s.requests)})),
  ];
}

export function gaugePlan(d,classify) {
  const choose=slot=>{
    if (!slot || classify(slot.copies[0])!=='known_original' || slot.values.some(s=>s && classify(s))) return null;
    const safe=slot.copies.slice(1).find(text=>!classify(text));
    return safe ? [slot.copies[0],safe] : null;
  };
  return gaugeRows(d).map(({segments,label,summary})=>({segments:segments.filter(s=>s.n>0).map(choose),label:choose(label),summary:choose(summary)}));
}

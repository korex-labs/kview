// Executed inside the scoped panel in Chromium; keep this function self-contained.
export function populated(root, view) {
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && getComputedStyle(el).visibility === 'visible';
  };
  const all = (selector, parent = root) => Array.from(parent.querySelectorAll(selector)).filter(visible);
  const text = el => el.textContent.trim();
  if (view === 'history' || view === 'history-reasons') {
    // Test the evidence in the capture frame, not the entire card. A card may
    // extend below the fold; bars and at least one legend row must still show.
    const inFrame = el => {
      if (!visible(el)) return false;
      let {left,right,top,bottom} = el.getBoundingClientRect();
      left=Math.max(left,0); top=Math.max(top,0); right=Math.min(right,innerWidth); bottom=Math.min(bottom,innerHeight);
      for(let node=el; node; node=node.parentElement) {
        const style=getComputedStyle(node);
        if(style.opacity==='0' || style.display==='none') return false;
        if(node===el) continue;
        const rect=node.getBoundingClientRect();
        if (/auto|scroll|hidden|clip/.test(style.overflowX)) {left=Math.max(left,rect.left); right=Math.min(right,rect.right);}
        if (/auto|scroll|hidden|clip/.test(style.overflowY)) {top=Math.max(top,rect.top); bottom=Math.min(bottom,rect.bottom);}
      }
      return left<right && top<bottom;
    };
    const alerts=[...root.querySelectorAll('[role="alert"]')];
    const reasons=['Severity','Signal types','Nodes','Namespaces'].map(title=>{
      const header=root.querySelector(`[aria-label="${title} chart header"]`), card=header?.parentElement;
      const alert=alerts.find(el=>!el.closest('.MuiPaper-outlined')?.querySelector('header[aria-label$=" chart header"]') || card?.contains(el));
      if(alert) {
        // Report the UI outcome, not the upstream cause: the capture transport
        // can synthesize a 403. Never return message text or an arbitrary suffix.
        const message=text(alert.querySelector('.MuiAlert-message') ?? alert);
        if (/^History error: Invalid or mismatched signal trends response:/.test(message)) return 'parse_error';
        if (message==='History access denied. Check application authentication and permissions.') return 'access_denied';
        if (message.startsWith('Cached history choices unavailable:')) return 'choices_unavailable';
        if (message.startsWith('History choices reached the bounded catalog limit')) return 'choices_limit';
        if ([...alert.querySelectorAll('button')].some(b=>text(b)==='Retry signals')) return 'trend_error';
        return 'unclassified_alert';
      }
      if(!card) return 'card_missing';
      if(card.querySelector('[aria-label$=" loading"]') || root.querySelector('[aria-label$="loading status"], .MuiSkeleton-root, [role="progressbar"]:not([aria-valuenow])') || [...root.querySelectorAll('[role="status"]')].some(el=>text(el)==='Loading signal trends…')) return 'loading';
      const boxes=[...header.querySelectorAll('[role="combobox"]')];
      if(boxes.map(text).join('|')!==(title==='Severity'?'Stacked Delta':'Stacked Delta|Top 10')) return 'control_mismatch';
      if(!boxes.every(inFrame)) return 'control_clipped';
      if(/No observations available for this period\./.test(text(card))) return 'no_observations';
      if(/No changes or first-seen signals recorded/.test(text(card))) return 'no_ranked_changes';
      const rows=[...card.querySelectorAll('[data-legend-series]')];
      if(!rows.length) return 'legend_missing';
      if(!rows.some(inFrame)) return 'legend_clipped';
      const bars=[...card.querySelectorAll('svg rect.MuiBarChart-element')];
      if(!bars.length && title==='Severity' && rows.every(row=>['—','0'].includes(row.cells?.[3]?.textContent.trim()))) return 'no_severity_delta';
      if(!bars.length) return 'bar_missing';
      return bars.some(inFrame)?'ready':'bar_geometry';
    });
    return view==='history-reasons'?reasons:reasons.every(reason=>reason==='ready');
  }
  if (!visible(root) || all('[role="alert"], [aria-label$="loading status"], [aria-label$=" loading"], .MuiSkeleton-root, [role="progressbar"]:not([aria-valuenow])').length) return false;
  if (view === 'dataplane') {
    const scope = all('.MuiPaper-root').find(card => all('.MuiTypography-caption', card).some(el => text(el) === 'Known namespace scope' || (
      ['Namespace inclusion','Included scopes'].includes(text(el)) && card.matches('.MuiPaper-outlined') &&
      el === card.querySelector(':scope > div:first-child > span.MuiTypography-caption:first-child') &&
      card.lastElementChild?.matches('h5.MuiTypography-h5')
    )));
    const ratio = scope && /^(\d+)\s*\/\s*(\d+)$/.exec(text(all('.MuiTypography-h5', scope)[0] ?? {textContent:''}));
    // Editorial gate, not application readiness: require at least half the visible scope.
    if (!ratio || !+ratio[2] || +ratio[1] > +ratio[2] || +ratio[1] * 2 < +ratio[2]) return false;
    return all('.MuiPaper-root').some(card => /Known Resources/.test(text(card)) && all('.MuiTypography-h6', card).some(el => /^[1-9]\d*$/.test(text(el))));
  }
  if (view === 'signals' || view === 'namespace-signals') return all('tbody tr').some(row => /(?:high|medium|low|attention)/i.test(text(row)) && /[a-z]+-\d{3,}/.test(text(row)) && row.cells.length >= 4);
  if (view === 'inventory' || view === 'capacity') {
    const label = view === 'inventory' ? /^(Pods|Deployments|Jobs|Services|ConfigMaps)\s*[1-9]\d*$/ : /^(Pods sampled|ResourceQuotas|LimitRanges)\s*[1-9]\d*$/;
    return all('.MuiChip-root').some(el => label.test(text(el)));
  }
  return false;
}

// Selection clicks can scroll the upper controls outside the frame. Only
// reposition for clipping, even if a different card has an alert; acceptance
// must recheck the complete frame after the scroll (and after screenshot).
export async function frameHistory(panel) {
  const reasons=await panel.evaluate(populated,'history-reasons');
  if(reasons.includes('control_clipped')) {
    await panel.locator('[aria-label="Severity chart header"]').evaluate(header=>header.scrollIntoView({block:'start',behavior:'instant'}));
  }
}

// Call before alias-dependent re-ranking, while rows still correspond by index.
// Compare only chart evidence; neither identity nor free text leaves the boundary.
export function verifyHistoryDeltaProjection(raw, projected) {
  for(const group of ['severity','rules','nodes','namespaces']) {
    const source=raw[group], target=projected[group];
    const fail=()=>{throw Error(`history_${group}_projection_loss`);};
    // The UI parser owns malformed source shapes. Only attribute loss when
    // comparable evidence existed upstream.
    if(!Array.isArray(source)) continue;
    if(!Array.isArray(target) || source.length!==target.length) fail();
    for(const [i,row] of source.entries()) {
      if(!Array.isArray(row?.points)) continue;
      const points=target[i]?.points;
      if(!Array.isArray(points) || row.points.length!==points.length || row.changesScore!==target[i].changesScore) fail();
      for(const [j,p] of row.points.entries()) {
        if(!p || typeof p!=='object' || Array.isArray(p)) continue;
        const q=points[j];
        if(!q || p.at!==q.at || p.confirmedChanges!==q.confirmedChanges || p.firstSeen!==q.firstSeen ||
            p.counts?.changes!==q.counts?.changes || p.counts?.firstSeen!==q.counts?.firstSeen ||
            ['high','medium','low'].some(k=>p.severityDelta?.[k]!==q.severityDelta?.[k])) fail();
      }
    }
  }
}

export function exampleAssignments(names, context, issued) {
  const definitions = [{ id:'example-a', name:'Example A', color:'#1e88e5' }, { id:'example-b', name:'Example B', color:'#00897b' }];
  const rows = [...new Set(names)].filter(n => /^namespace-\d{3,}$/.test(n) && issued(n)).slice(0, definitions.length);
  if (!rows.length) throw Error('No issued namespace rows');
  return { rows, settings: { enabled:true, inheritNamespaceTags:false, cleanupMissingAssignments:false, definitions, assignments:Object.fromEntries(rows.map((n,i) => [`${encodeURIComponent(context)}/namespaces//${n}`, [definitions[i].id]])) } };
}

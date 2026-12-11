import { planeProvenance, planeSelectors } from './dataplane-provenance.mjs';

// Capture-only copy at producer-owned leaves. Site classifiers below never grant permission.
const dashboard = '[data-testid="cluster-dashboard"].kview-dashboard-root';
// Identify the producer independently of its display label, which can change
// during capture. Leave unrelated tablists, even identically labelled ones, alone.
const tabs = `${dashboard} > .MuiTabs-root [role="tablist"]` + ['signals','dataplane','history'].map(id=>
  `:has(> button#dashboard-tab-${id}[role="tab"][aria-controls="dashboard-panel-${id}"])`).join('');
const activity = '[data-testid="activity-panel"]';
const activityTabs = `${activity} [role="tablist"][aria-label="Activity sections"]`;
// Sidebar.tsx renders a permanent Drawer: group disclosure, not hiding the
// rail, is the supported compact presentation. Keep the active destination
// and its group(s). Choose this layout unconditionally, before inspecting any
// candidate, never in response to a privacy finding. Escape on global search
// clears its draft; a fresh capture starts closed, so don't touch that input.
export async function compactDashboardRail(page) {
  const groups=page.locator('.MuiDrawer-paper .kview-native-scrollbar > div:has(> ul)');
  const buttons=groups.filter({hasNot:page.getByTestId('nav-dashboard')}).getByRole('button',{name:/^Collapse /});
  const count=await buttons.count();
  for(let i=0;i<count;i++) await buttons.first().press('Enter');
  if(await buttons.count()) throw Error('Dashboard rail did not settle');
  await page.mouse.move(0,0);
}

const dashboardCopy = [
  [`${dashboard} > div:first-child > h6.MuiTypography-h6:nth-child(2)`, 'Cluster dashboard', 'Cluster overview'],
  ...[['signals','Signals','Findings'],['dataplane','Dataplane','Cache overview'],['history','History','Trends']].map(([id,label,copy]) =>
    [`${tabs} > button[role="tab"]#dashboard-tab-${id}[aria-controls="dashboard-panel-${id}"]`,label,copy]),
];
const shellCopy = [
  ...[['Activities','Activity feed'],['Work','Jobs'],['Terminals','Sessions'],['Port forwards','Forwarding']].map(([label,copy],i) =>
    [`${activityTabs} > button[role="tab"]:nth-child(${i+1}) > div:first-child > span:first-child:has(+ span:last-child)`,label,copy]),
  [`${activityTabs} > button[role="tab"]:nth-child(5):last-child`, 'Logs', 'Log output'],
];

const save = `${dashboard} > .MuiTabs-root + div:has(> .MuiFormControl-root [role="combobox"]) > span:nth-last-child(2):has(> button.MuiIconButton-root):has(+ span:last-child > button[aria-label="Delete selected saved view"])`;
const headingHintSlot = ` > div:first-child:has(+ .MuiTabs-root) > h6.MuiTypography-h6:nth-child(2) + span:last-child:has(> button.MuiIconButton-root:only-child)`;
const headingHint = dashboard+headingHintSlot;
const selected = id => `${dashboard}:has(> .MuiTabs-root #dashboard-tab-${id}[aria-selected="true"])`;

export async function prepareShellCopy(page,classify,panelsOnly=false) {
  // DashboardView's Signals toolbar uses AppIconButton: MUI labels both
  // the tooltip wrapper and the button. Never rewrite a selected view name.
  for(const [selector,label,alternate] of [
    ...['signals','dataplane','history'].map(id=>[selected(id)+headingHintSlot+':has(> button[aria-label="More information"])',
      id==='history'?'Stored cached history for the active context. Collection is opt-in via Settings → Dataplane → History; opening History does not collect samples or refresh caches.':'Dataplane snapshot view. Resource totals and signals use cached namespace list snapshots only; unknown namespaces are not inferred.',
      id==='history'?'Recording requires explicit settings consent. Opening this view reads retained observations only.':'Resource and signal totals use observed namespace snapshots only.']),
    [tabs,'Dashboard sections','Overview sections'],
    [save,'Save current dashboard view','Save current view'],
    [`${save} > button`,'Save current dashboard view','Save current view'],
  ]) {
    if(classify(label)!=='known_original' || classify(alternate)) continue;
    await page.locator(selector).evaluateAll((els,{label,alternate})=>{
      if(els.length===1 && els[0].getAttribute('aria-label')===label) els[0].setAttribute('aria-label',alternate);
    },{label,alternate});
  }
  for(const [selector,label,alternate] of (panelsOnly?dashboardCopy:[...dashboardCopy,...shellCopy])) {
    if(classify(label)!=='known_original') continue;
    const copy=[alternate,'[Label redacted]'].find(value=>!classify(value));
    if(!copy) continue; // Leave the original for the full-body gate and attribution.
    await page.locator(selector).evaluateAll((els,{label,copy})=>{
      if(els.length!==1) return;
      const el=els[0], text=el.firstChild;
      if(text?.nodeType!==Node.TEXT_NODE || text.data!==label || el.childNodes.length!==1) return;
      text.data=copy;
    },{label,copy});
  }
}

const filters='[role="group"][aria-label="Signal filters"]';
export const sites=[
  ['settings_control','header [data-testid="settings-toggle"]'],['header_title','header .MuiToolbar-root > .MuiTypography-h6'],
  ['header_search','header .MuiAutocomplete-root'],['header_control','header button'],['header_other','header'],
  ['dashboard_tab',`${tabs} [role="tab"]`],['dashboard_tablist',tabs],['dashboard_heading',`${dashboard} > div:first-child > h6`],
  ['activity_tab',`${activityTabs} [role="tab"]`],['status_identity',`${activity} .MuiTypography-caption`],['status_control',activity],
  ['sidebar_nav','.MuiDrawer-paper [data-testid^="nav-"]'],['sidebar_group','.MuiDrawer-paper .MuiTypography-overline'],
  ['sidebar_label','.MuiDrawer-paper label'],['sidebar_value','.MuiDrawer-paper [role="combobox"]'],['sidebar_other','.MuiDrawer-paper'],
  ['filter_choice',`${filters} button[aria-haspopup="dialog"]`],['filter_severity',`${filters} button[aria-pressed]`],
  ['filter_search',`${filters} .MuiTextField-root`],['filter_controls',filters],
  ['stat_value','#dashboard-panel-dataplane tbody td:nth-child(2)'],['stat_label','#dashboard-panel-dataplane tbody td:first-child'],
  ['chip_label','#dashboard-panel-dataplane .MuiChip-label > span > span:first-child:not(:last-child)'],
  ['chip_value','#dashboard-panel-dataplane .MuiChip-label > span > span:nth-child(2)'],
  ['metric_label','#dashboard-panel-dataplane .MuiPaper-outlined > div:first-child > .MuiTypography-caption'],
  ['metric_value','#dashboard-panel-dataplane .MuiTypography-h5'],['panel_chip','#dashboard-panel-dataplane .MuiChip-root'],
  ...['status','kind','resource','detail','first_seen','last_verified'].map((id,i)=>['row_'+id,`#dashboard-panel-signals tbody td:nth-child(${i+1})`]),
  ['column_header','#dashboard-panel-signals thead th'],['suppression_control','[aria-controls="dashboard-suppressed-signals"]'],
  ['history_legend','#dashboard-panel-history [data-legend-series]'],['history_control','#dashboard-panel-history [role="combobox"]'],
  ['caption','[role="tabpanel"] .MuiTypography-caption'],['heading','[role="tabpanel"] :is(h1,h2,h3,h4,h5,h6)'],
  ['control','[role="tabpanel"] :is(button,[role="combobox"])'],['panel_other','[role="tabpanel"]'],
];

// Diagnostic selectors match the attribute-bearing element itself, not a child
// or the matched string. These families never authorize rewriting. In particular
// metric/gauge hints, source age/storage chip titles and native values can be dynamic.
const panel='[role="tabpanel"]';
const history='#dashboard-panel-history';
const infoWrapper='span:has(> button.MuiIconButton-root:only-child)';
const attributeSites=[
  ['capture_root','#root:has(> main > '+dashboard+')'], ['capture_main','#root > main:has(> '+dashboard+')'],
  ['dashboard_root',dashboard], ['heading_hint',headingHint], ['heading_hint_button',headingHint+' > button'],
  ['saved_view_wrapper',`${dashboard} > .MuiTabs-root + div:has([role="combobox"]) > ${infoWrapper}`],
  ['saved_view_button',`${dashboard} > .MuiTabs-root + div:has([role="combobox"]) > ${infoWrapper} > button`],
  ['metric_hint',`${panel} .MuiPaper-outlined > div:first-child > .MuiTypography-caption + ${infoWrapper}`],
  ['section_hint',`${panel} .MuiPaper-outlined > div:first-child > h6 + ${infoWrapper}`],
  ['gauge_hint',`#dashboard-panel-dataplane .MuiPaper-outlined > div:nth-child(3) > div > div:first-child > div:only-child > span + ${infoWrapper}`],
  ['gauge_segment','#dashboard-panel-dataplane .MuiPaper-outlined > div:nth-child(3) > div > div:nth-child(2) > div:only-child > div[aria-label]'],
  ['history_hint',`${history} .MuiTextField-root + ${infoWrapper}`],
  ['select_input',`${panel} input.MuiSelect-nativeInput`],
  ['history_chart',`${history} .MuiChartsSurface-root`], ['history_legend_table',`${history} table:has([data-legend-series])`],
  ['history_diagnostics',`${history} div:has(> .MuiChip-root[title])`],
  ['history_diagnostic_chip',`${history} div:has(> .MuiChip-root[title]) > .MuiChip-root`],
];

// One fixed class per element, one diagnostic per (view, site, source, role).
// Never label a parent with a child's hit: whole-body text is still authoritative
// for split-node matches, which need not have an attributable leaf.
export async function renderedFindings(page,view,body,san,tokens,report,pngClassifier=null,planeEvidence=null,strictClassifier=null) {
  const observations=await page.locator('body').evaluate((root,{sites,body,attributeSites,png,view,planeSelectors})=>{
    const out=[];
    // Include portals and transitioning poppers. Never close or blur anything to pass.
    const closed=png && !root.querySelector('[role="tooltip"],.MuiTooltip-popper');
    const activePanel=root.querySelector(`#root > main > [data-testid="cluster-dashboard"] #dashboard-panel-${view}[role="tabpanel"]`);
    const owner=el=>sites.find(([,selector])=>el.closest(selector))?.[0]??'page_other';
    for(const el of root.querySelectorAll('*')) {
      if(!el.checkVisibility({visibilityProperty:true}) || !el.getClientRects().length) continue;
      const attrs=['aria-label','title','alt','placeholder'].map(kind=>[kind,el.getAttribute(kind)]).filter(([,value])=>value);
      // Current editable text is not necessarily reflected in innerText or in
      // the value attribute. Never collect hidden inputs or select option lists.
      if(el.matches('input:not([type]),input[type="text"],input[type="search"],textarea') && el.value) attrs.push(['value',el.value]);
      const texts=body?[...el.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE && n.data.trim()).map(n=>n.data):[];
      if(!attrs.length && !texts.length) continue;
      const site=owner(el), fallback=site==='page_other' || site==='panel_other';
      const producer=attrs.length && fallback ? attributeSites.find(([,s])=>el.matches(s))?.[0] ?? 'unknown' : null;
      let tipKind=null;
      if(closed && activePanel && el.closest('#root > main > [data-testid="cluster-dashboard"]') &&
        !el.matches(':hover,:focus-within,[aria-describedby]') && !el.querySelector('[aria-describedby]')) {
        const info=el.matches('span:has(> button.MuiIconButton-root[aria-label="More information"]:only-child > svg.MuiSvgIcon-root)');
        if(info && (producer==='heading_hint' || (activePanel?.contains(el) && ['section_hint','metric_hint','gauge_hint'].includes(producer)))) tipKind='aria-label';
        if(view==='history' && activePanel?.contains(el) && producer==='history_diagnostic_chip' &&
          el.matches('div[aria-label="History diagnostics"] > div.MuiChip-root:has(> span.MuiChip-label:only-child)') &&
          /^(Last observation |Areas checked \d+\/\d+$|Cap losses \d+$|Persisted \d+h · )/.test(el.textContent)) tipKind='title';
      }
      const section=view==='dataplane' && activePanel?.contains(el) && el.closest('[data-capture-section]');
      let slot=null;
      if(section) for(const [id,selector] of planeSelectors) {
        if(!el.matches(selector)) continue;
        const peers=section.querySelectorAll(selector);
        slot=[section.dataset.captureSection,id,Array.prototype.indexOf.call(peers,el)]; break;
      }
      out.push([site,texts,attrs,producer,tipKind,slot]);
    }
    return out;
  },{sites,attributeSites,planeSelectors,body:!!body,png:!!pngClassifier,view});
  const findings=new Set(); let attrHeld=false;
  for(const [site,texts,attrs,producer,tipKind,slot] of observations) {
    for(const [channel,values] of [['rendered',texts],['attribute',attrs]]) for(const observation of values) {
      const [kind,value]=channel==='attribute'?observation:[null,observation];
      if(channel==='rendered' && !body.toLowerCase().includes(value.toLowerCase())) continue;
      const hit=san.originalMetadata(value), credential=tokens.some(t=>t && value.includes(t));
      if(channel==='attribute' && strictClassifier?.(value)==='suspect_pattern') { attrHeld=true; findings.add('chrome:suspect_pattern:unknown'); }
      if(!hit && !credential) continue;
      if(channel==='attribute') {
        if(view!=='dataplane' && kind===tipKind && !credential && hit?.role==='actual_identity' && pngClassifier(value)==='known_original') continue;
        attrHeld=true;
        if(producer) findings.add(`attribute_site:${view}:${site}:${kind}:${producer}:${credential?'credential:unknown':hit.source+':'+hit.role}`);
        findings.add(credential?'chrome:credential:unknown':'chrome:known_original:'+hit.source);
      }
      if(view==='dataplane' && (slot || ['heading','caption','stat_label','panel_other'].includes(site))) {
        const [owner,part]=planeProvenance(slot,kind,value,credential?null:san.originalSpan?.(value),planeEvidence);
        findings.add(`plane_origin:${channel}:${site}:${owner}:${part}`);
      }
      findings.add(`${channel}:${view}:${site}:${credential?'credential:unknown':hit.source+':'+hit.role}`);
    }
  }
  for(const code of findings) report(code);
  return attrHeld;
}

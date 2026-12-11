// Capture-only static copy from DashboardDataplaneTab, DashboardSignalsPanel and SignalFilterToolbar.
// Ownership audit (populated desktop capture):
// * Dataplane action / retained-observation notice; MetricCard labels, values
//   and hints; Known Resources' 20 ordered caption/value tiles and quality
//   chips; optional Cluster usage chip counts, note and pod/node CPU/memory;
//   scope/coverage chip labels + values; stats rate chips, gauge legends,
//   summaries and dynamic per-source rows. None are generic public vocabulary.
// * SignalFilterToolbar: search caption/legend, placeholder and native query;
//   priority/source and responsive group choosers with optional selection/+N;
//   severity labels, pressed state and counts; popover search, group headings,
//   options, section names, badges and counts (including saved-ID fallbacks).
// Only the ordered literal slots below receive alternatives. Everything else
// stays under the unchanged page/attribute/pixel gates, even when it matches.
// Fixed producer slots of the populated DashboardDataplaneTab only. Never pass
// matched identities to the browser. Known Resources is also the immutable
// OCR anchor. The scope metric has a DOM-only evidence contract (same card,
// visible ratio, and half-coverage threshold); its caption can be paraphrased.
// A gauge segment tooltip is `${label}: ${value}`, not a plain literal. The
// node metric hint, gauge summaries/source rows, chip counts and usage.note
// likewise remain data, including any public-looking text they contain.
import {gaugePlan} from './dataplane-templates.mjs';
const action = ['Explain','Show details'];
const retained = ['Showing last observed values where the latest snapshot has no data.',
  'Previous readings are shown when the current snapshot has no measurement.'];
const tiles = [
  ['Pods','Pod count'], ['Deployments','Deployment count'], ['DaemonSets','DaemonSet count'],
  ['StatefulSets','StatefulSet count'], ['ReplicaSets','ReplicaSet count'], ['Jobs','Job count'],
  ['CronJobs','Scheduled job count'], ['HPAs','Horizontal autoscalers'], ['Services','Service count'],
  ['Ingresses','Ingress count'], ['PVCs','Volume claims'], ['ConfigMaps','ConfigMap count'],
  ['Secrets','Secret count'], ['ServiceAccounts','Service account count'], ['Roles','Role count'],
  ['RoleBindings','Role binding count'], ['HelmReleases','Helm release count'],
  ['CustomResources','Custom resource count'], ['ResourceQuotas','Resource quota count'], ['LimitRanges','Limit range count'],
];
const panels = [
  ['Known Resources',null,'Resource counts are not inferred cluster totals; they are summed from cached namespace list snapshots.','Counts sum the observed objects in cached namespace lists.'],
  ['Cluster usage','Aggregate utilization','Cluster-wide CPU and memory rolled up from cached metrics.k8s.io snapshots. Pod totals sum across known namespaces; node totals sum across sampled nodes.','CPU and memory totals from cached pod and node metrics.'],
  ['Scope And Freshness','Observation scope and age','Observation metadata moved here so the attention panel stays focused.','Current inventory and watcher states.'],
  ['Coverage','Observation coverage','Row projection coverage comes from cached pod/deployment snapshots and active enrichment sessions.','Cached pod and deployment lists and active enrichment sessions establish the observed scope.'],
  ['Dataplane Stats','Cache statistics','Session-lifetime dataplane metrics since app startup. This tracks dataplane snapshot traffic and cache state only, not direct kube reads outside dataplane.','Snapshot traffic and cache state in this session, excluding other Kubernetes reads.'],
];
const chips = [
  [['Freshness','Data age'],['Degradation','Data quality']],
  [['Freshness','Data age'],['Pods sampled','Observed pod count'],['Namespaces','Namespace count'],['Nodes sampled','Observed node count']],
  [['Profile','Configuration'],['Discovery','Discovery mode'],['Activation','Startup mode'],['Refresh','Update interval'],['Totals','Count completeness']],
  [['Known lists','Observed lists'],['Row projections','Cached summaries'],['Enrichment','Background work']],
  [['Uptime','Session duration'],['Requests','Request rate'],['Traffic','Transfer rate'],['Avg fetch','Mean read size']],
];
const metrics = [['Known namespace scope','Namespace inclusion','Namespaces included in resource totals and signals.','Namespace counts for the resource and signal summaries.'],['Nodes','Node inventory']];
const usage = [['Pods','Pod usage'],['Nodes','Node usage'],['CPU','Processor'],['Memory','RAM']];
const gaugeHints = [
  ['All dataplane snapshot requests since app startup. Green is served from fresh cache; yellow needed a fetch.','Snapshot reads this session: green used cache; yellow required a fetch.'],
  ['Payload bytes handled by dataplane. Green is restored from hydrated cache; yellow is newly fetched live payload.','Green shows restored bytes; yellow shows newly fetched bytes.'],
  ['Current cached snapshot bytes compared with session live payload volume. Green is retained cache bytes; yellow is live bytes fetched this session.','Green shows retained bytes; yellow shows traffic fetched in this session.'],
  ['Scheduler run-time spread. Green is average run duration; yellow is the remaining distance up to the slowest observed run.','Green shows mean duration; yellow shows the difference to the longest run.'],
];
// Candidates are finite, slot-specific paraphrases, not a vocabulary exemption.
// Test each entire candidate against the same registry, token and pattern gates.
const furtherCopy = new Map([
  ['Discovery','Lookup method'], ['Coverage','Extent of observation'],
  [panels[3][2],'Cached pod and deployment lists and background activity determine which rows are included.'], ['Known namespace scope','Included scopes'],
  ['Scope And Freshness','Inventory status'], ['Namespace observer','Watcher for this scope'],
  ['Node observer','Machine watcher'], ['Without row projection','No cached summary'],
  ['Awaiting row projection','Pending cached summaries'], ['Enrichment targets','Background work targets'],
  ['Visible namespaces','Scopes in view'], ['Namespace snapshot','Scope inventory state'],
  ['Namespaces total / unhealthy','Namespace tally / impaired'], ['Explain','Inspect'],
]);
// Diagnostic catalog only: check exact strings at their producer slot.
export function planeSlotCopy() { return {panels, tiles, usage, sections, gaugeHints, retained, furtherCopy,slotVariants}; }
// Key the next choice by the slot's first paraphrase, not the original word:
// e.g. Nodes can mean an inventory metric, a tile, or a usage subsection.
// Resource abbreviations here denote the same Kubernetes resource, not a
// different workload or a broader category. No abbreviation is an exemption.
const slotVariants=new Map([
  ['Pod count','PO total'],['Deployment count','Deploy total'],['DaemonSet count','DS total'],
  ['StatefulSet count','STS total'],['ReplicaSet count','RS total'],['Scheduled job count','CJ total'],
  ['Horizontal autoscalers','HorizontalPodAutoscaler total'],['Service count','SVC total'],
  ['Ingress count','ING total'],['Volume claims','PersistentVolumeClaim total'],['ConfigMap count','CM total'],
  ['Service account count','SA total'],['Helm release count','Releases managed by Helm'],
  ['Custom resource count','Objects of custom kinds'],['Resource quota count','Quota total'],['Limit range count','Limits (LimitRange objects)'],
  ['Aggregate utilization','Cluster consumption'],['Cache statistics','Snapshot service metrics'],
  ['Current inventory and watcher states.','Observation status for namespaces and nodes.'],
  ['Counts sum the observed objects in cached namespace lists.','Totals reflect only objects in previously read namespace lists.'],
  ['CPU and memory totals from cached pod and node metrics.','Processor and RAM consumption across observed pods and nodes.'],
  ['Snapshot traffic and cache state in this session, excluding other Kubernetes reads.','Session figures cover only the snapshot service, not independent API reads.'],
  ['Request volume','Snapshot reads'],['Byte distribution','Transfer breakdown'],['Cache size','Retained data size'],['Run duration','Scheduler timing'],
  ['Node usage','Machine resource consumption'],['Node count','Observed node total'],['Completed detail reads','Finished detail lookups'],['Rows with cached summaries','Stored row summaries'],
]);
function planeAlternate(label, copy, classify) {
  return [copy, furtherCopy.get(label), slotVariants.get(copy)].find(candidate => candidate && !classify(candidate));
}
async function prepareDataplaneCopy(panel,classify,evidence) {
  const gauges=gaugePlan(evidence?.dataplane,classify);
  const replacements = [];
  for(const [text,copy,help,tip] of [...panels,...tiles,...chips.flat(),...metrics,...usage,...gaugeHints,action,retained]) {
    for(const [s,t] of [[text,copy],[help,tip]]) {
      if(!t) continue;
      const safe=planeAlternate(s,t,classify);
      if(!safe) continue;
      const hit=classify(s);
      // The exact static usage hint includes metrics.k8s.io, so its hostname
      // triggers the pattern check before any registered identity is considered.
      if(hit==='known_original' || (s===panels[1][2] && hit==='suspect_pattern')) replacements.push([s,safe,t]);
    }
  }
  if(!replacements.length && !gauges.some(r=>r.summary || r.label || r.segments.some(Boolean))) return;
  await panel.evaluate((root,{panels,tiles,chips,metrics,usage,gaugeHints,action,retained,replacements,gauges})=>{
    if(!root.matches('#dashboard-panel-dataplane[role="tabpanel"][aria-labelledby="dashboard-tab-dataplane"]')) return;
    const copies=new Map(replacements);
    const plain=(el,s)=>el?.childNodes.length===1 && el.firstChild.nodeType===Node.TEXT_NODE && el.firstChild.data===s;
    const edit=(el,s,slotCopy)=>{
      const copy=slotCopy ? replacements.find(([label,,slot])=>label===s && slot===slotCopy)?.[1] : copies.get(s);
      if(copy && plain(el,s)) el.firstChild.data=copy;
    };
    const hint=(wrap,s)=>{
      if(copies.has(s) && wrap?.matches('span[aria-label]') && wrap.getAttribute('aria-label')===s &&
        wrap.querySelector(':scope > button.MuiIconButton-root[aria-label="More information"]:only-child')) wrap.setAttribute('aria-label',copies.get(s));
    };
    const cards=panels.map(([title],i)=>{
      const selector=i===2||i===3?`:scope > div > .MuiPaper-outlined:nth-child(${i-1})`:':scope > .MuiPaper-outlined';
      const match=[...root.querySelectorAll(selector)].filter(c=>plain(c.querySelector(':scope > div:first-child > h6.MuiTypography-subtitle2:first-child'),title));
      return match.length===1?match[0]:null;
    });
    if(!cards[0] || !cards[2] || !cards[3] || !cards[4] || cards[2].parentElement!==cards[3].parentElement) return;
    const group=cards[0].previousElementSibling;
    const caps=metrics.map((m,i)=>group?.children[i]?.matches('.MuiPaper-outlined:has(> h5.MuiTypography-h5:last-child)') && group.children[i].querySelector(':scope > div:first-child > span.MuiTypography-caption:first-child'));
    const metricGroup=group?.children.length===2 && caps.every((el,i)=>plain(el,metrics[i][0]));
    if(metricGroup) caps.forEach((el,i)=>{edit(el,...metrics[i]); hint(el.nextElementSibling,metrics[i][2]);});
    const toolbar=group?.previousElementSibling;
    if(metricGroup && toolbar?.matches('div.MuiBox-root')) {
      edit(toolbar.querySelector(':scope > button.MuiButton-outlined:only-child'),action[0]);
      const note=toolbar.previousElementSibling;
      if(note?.matches('span.MuiTypography-caption:first-child, [role="status"][aria-label="Dataplane loading status"]:first-child + span.MuiTypography-caption')) edit(note,retained[0]);
    }
    const grid=cards[0].children[2];
    const captions=tiles.map((_,i)=>grid?.children[i]?.querySelector(':scope > span.MuiTypography-caption:first-child:has(+ h6.MuiTypography-h6:last-child)'));
    if(grid?.children.length===tiles.length && captions.every((el,i)=>plain(el,tiles[i][0]))) captions.forEach((el,i)=>edit(el,...tiles[i]));
    cards.forEach((card,i)=>{
      if(!card) return;
      const header=card.querySelector(':scope > div:first-child > h6.MuiTypography-subtitle2:first-child');
      hint(header.nextElementSibling,panels[i][2]); edit(header,panels[i][0]);
      // ScopedCountContent: the count and its overflow tooltip are siblings,
      // never the label. An optional usage.note is a plain Chip, not scoped.
      let prev=-1; const edits=[];
      for(const chip of card.querySelectorAll(':scope > div:nth-child(2) > .MuiChip-root')) {
        const body=chip.querySelector(':scope > .MuiChip-label > span:only-child');
        if(!body) continue;
        const leaf=body.querySelector(':scope > span:first-child > span:only-child');
        const k=chips[i].findIndex(([label])=>plain(leaf,label));
        if(body.children.length!==2 || k<=prev) return;
        prev=k; edits.push([leaf,...chips[i][k]]);
      }
      for(const [el,s,t] of edits) {
        edit(el,s,t);
        const copy=replacements.find(([label,,slot])=>label===s && slot===t)?.[1];
        if(copy && el.getAttribute('aria-label')===s) el.setAttribute('aria-label',copy);
      }
    });
    // Cluster usage has two ordered subsections, each with CPU and Memory
    // StatCells. An exact label in the value cell is not evidence of copy.
    const blocks=cards[1]?.children[2]?.children;
    if(blocks?.length===2) for(const [i,block] of [...blocks].entries()) {
      const label=block.querySelector(':scope > span.MuiTypography-overline:first-child');
      const rows=block.querySelectorAll(':scope > table:nth-child(2) > tbody > tr');
      if(!plain(label,usage[i][0]) || rows.length!==2 || ![...rows].every((row,j)=>row.cells.length===2 && plain(row.cells[0],usage[2+j][0]))) continue;
      edit(label,...usage[i]); rows.forEach((row,j)=>edit(row.cells[0],...usage[2+j]));
    }
    const rows=cards[4].querySelectorAll(':scope > div:nth-child(3) > div');
    if(cards[4].matches('[data-capture-section="stats"]') && rows.length===gauges.length) gauges.forEach((g,i)=>{
      const row=rows[i];
      if(row.children.length!==3) return;
      const replace=(el,pair)=>{ if(pair && plain(el,pair[0])) el.firstChild.data=pair[1]; };
      replace(row.lastElementChild,g.summary);
      replace(row.querySelector(':scope > div:first-child > div:only-child > span:first-child'),g.label);
      const bars=row.querySelectorAll(':scope > div:nth-child(2) > div:only-child > div[aria-label]');
      if(bars.length===g.segments.length) g.segments.forEach((pair,j)=>{
        if(pair && !bars[j].childNodes.length && bars[j].getAttribute('aria-label')===pair[0]) bars[j].setAttribute('aria-label',pair[1]);
      });
    });
    gaugeHints.forEach(([text],i)=>hint(rows[i]?.querySelector(':scope > div:first-child > div:only-child > span:nth-child(2):last-child'),text));
  },{panels,tiles,chips,metrics,usage,gaugeHints,action,retained,replacements,gauges});
}

const sections = {
  'Scope And Freshness': [
    ['Namespaces total / unhealthy', 'Namespace count / not healthy'], ['Nodes total', 'Node count'],
    ['Namespace snapshot', 'Namespace inventory state'], ['Node list', 'Node inventory state'],
    ['Namespace observer', 'Namespace watcher'], ['Node observer', 'Node watcher'],
  ],
  Coverage: [
    ['Visible namespaces', 'Namespaces in view'], ['Without row projection', 'List only'],
    ['Detail fetches completed', 'Completed detail reads'], ['Cached row projections', 'Rows with cached summaries'],
    ['Awaiting row projection', 'Rows pending summaries'], ['Enrichment targets', 'Targets for enrichment'],
  ],
  'Dataplane Stats': [
    ['Requests', 'Request volume'], ['Traffic Mix', 'Byte distribution'],
    ['Cache Footprint', 'Cache size'], ['Execution', 'Run duration'],
  ],
  'Signal filters': [['Search signals', 'Find signals'], ['Priority / source', 'Ranking / origin']],
  Signals: [
    ['Status', 'Condition'], ['Kind', 'Object type'], ['Resource', 'Affected object'], ['Details', 'Description'],
    ['First seen', 'Initially detected'], ['Last verified', 'Last checked'],
  ],
};

// DashboardSignalsTab -> MetricCard -> InfoHint -> AppIconButton. The restart
// threshold hint is interpolated; the adjacent panel's Showing … caption is a
// single composed string containing counts and the selected filter label.
// Neither is static copy. The final two cards exist only with usable metrics.
const signalMetrics = [
  ['Signals', 'Findings', 'Heuristic signals from cached namespace snapshots.', 'Findings inferred from cached namespace data.'],
  ['Pod failure signals', 'Pod problems'],
  ['Workload warnings', 'Workload alerts', 'Workload-level rollout or availability signals, such as deployments with no available replicas.', 'Rollout and availability findings for workloads.'],
  ['Quota pressure', 'Quota usage alerts', 'Namespace ResourceQuota usage nearing hard limits; available even when node capacity is not visible.', 'Namespace quota consumption close to its hard limit.'],
  // Its literal hint contains metrics.k8s.io (suspect_pattern); don't special-case the scanner.
  ['Container near limit', 'Container limit alerts'],
  ['Node resource pressure', 'Node capacity alerts', 'Nodes whose CPU or memory usage exceeds the configured pressure threshold against allocatable.', 'Node usage above the configured share of allocatable CPU or memory.'],
];

// Only the public catalog and runner-checked copy cross into Chromium. No
// original registry, matched substring, credentials or derived selectors.
export async function prepareWarmCopy(panel, name, classify, stage=()=>{}, evidence=null) {
  const signals = name === 'dashboard-signals';
  if (!signals && name !== 'cluster-dashboard') return;
  if (signals) {
    // Native input values are not in innerText. Never project a query.
    stage('filter_query_read');
    const queries = await panel.locator('[role="group"][aria-label="Signal filters"] input').evaluateAll(inputs => inputs.map(input => input.value));
    if (queries.some(value => value && classify(value))) { stage('filter_query_rejected'); throw Error('warm_query_unsafe'); }
    stage('panel_copy');
  }
  const plans = Object.entries(sections).filter(([title]) => ['Signals', 'Signal filters'].includes(title) === signals)
    .map(([title, pairs]) => ({title, labels: pairs.map(([label, alternate]) => {
      const hit = classify(label);
      if (hit !== 'known_original') return [label, null];
      const safe = signals ? !classify(alternate) && alternate : planeAlternate(label,alternate,classify);
      // Leave an unrepresentable literal untouched for full-page rejection
      // and exact site attribution; absent optional slots cannot hold a page.

      return [label, safe];
    })})).filter(plan => plan.labels.some(([, copy]) => copy));
  const alternate = (text, copy) => text && classify(text) === 'known_original' && !classify(copy) ? copy : null;
  const metrics = signals ? signalMetrics.map(([label, copy, hint, tip]) =>
    [label, alternate(label, copy), hint, alternate(hint, tip)]) : [];
  // Do this after the section walk: it identifies cards by their original headings.
  const planeCopy = () => !signals && prepareDataplaneCopy(panel, classify,evidence);
  if (!plans.length && !metrics.some(([,copy,,tip]) => copy || tip)) { await planeCopy(); return; }
  await panel.evaluate((root, {plans, metrics}) => {
    const plain = (el, text) => el?.childNodes.length === 1 && el.firstChild.nodeType === Node.TEXT_NODE && el.firstChild.data === text;
    if (metrics.length && root.matches('#dashboard-panel-signals[role="tabpanel"][aria-labelledby="dashboard-tab-signals"]')) {
      const group = root.querySelector(':scope > div:first-child:has(+ .MuiPaper-outlined [role="group"][aria-label="Signal filters"])');
      const cards = [...(group?.children ?? [])];
      const slots = cards.map((card, i) => {
        if (!metrics[i] || !card.matches('.MuiPaper-outlined') || card.children.length !== 2 ||
            !card.lastElementChild.matches('h5.MuiTypography-h5')) return null;
        const caption = card.querySelector(':scope > div:first-child > span.MuiTypography-caption:first-child');
        const wrapper = caption?.nextElementSibling;
        if (!plain(caption, metrics[i][0]) || !wrapper?.matches('span[aria-label]:last-child') ||
            !wrapper.querySelector(':scope > button.MuiIconButton-root[aria-label="More information"]:only-child')) return null;
        return [caption, wrapper];
      });
      if ([4,6].includes(slots.length) && slots.every(Boolean)) slots.forEach(([caption,wrapper], i) => {
        const [,copy,hint,tip] = metrics[i];
        if (copy) caption.firstChild.data = copy;
        if (tip && wrapper.getAttribute('aria-label') === hint) wrapper.setAttribute('aria-label', tip);
      });
    }
    for (const {title, labels} of plans) {
      const signals = title === 'Signals' || title === 'Signal filters';
      if (root.id !== `dashboard-panel-${signals ? 'signals' : 'dataplane'}` || root.getAttribute('role') !== 'tabpanel') continue;
      if (title === 'Signal filters') {
        const groups = [...root.querySelectorAll('.MuiPaper-outlined')]
          .filter(card => plain(card.querySelector(':scope > div:first-child > h6.MuiTypography-subtitle2:first-child'), 'Signals'))
          .flatMap(card => [...card.querySelectorAll(':scope > div:nth-child(2) > [role="group"][aria-label="Signal filters"]:first-child')]);
        if (groups.length !== 1) continue;
        const field = groups[0].querySelector(':scope > .MuiTextField-root:first-child');
        const input = field?.querySelector(':scope > div > input.MuiOutlinedInput-input');
        const caption = field?.querySelector(':scope > label.MuiInputLabel-root');
        const legend = field?.querySelector(':scope > div > fieldset.MuiOutlinedInput-notchedOutline > legend:only-child > span:only-child');
        const [search, replacement] = labels[0];
        if (!input?.id || caption?.htmlFor !== input.id || !plain(caption, search) || !plain(legend, search)) continue;
        if (replacement) caption.firstChild.data = legend.firstChild.data = replacement;
        // First chooser only; the selected label and +N suffix are separate
        // React nodes. Do not compare or replace the button's composed text.
        const button = groups[0].querySelector(':scope > .MuiTextField-root:first-child + button[aria-haspopup="dialog"]');
        const span = button?.querySelector(':scope > span.MuiBox-root:first-child');
        const [label, copy] = labels[1];
        if (span?.firstChild?.nodeType === Node.TEXT_NODE && span.firstChild.data === label && copy) span.firstChild.data = copy;
        continue;
      }
      const cards = [...root.querySelectorAll('.MuiPaper-outlined')].filter(card =>
        plain(card.querySelector(':scope > div:first-child > h6.MuiTypography-subtitle2:first-child'), title));
      if (cards.length !== 1) continue;
      if (title === 'Dataplane Stats') {
        // Four fixed gauge rows precede zero or more dynamic source rows.
        const rows = cards[0].querySelectorAll(':scope > div:nth-child(3) > div');
        const leaves = labels.map((_, i) => rows[i]?.children.length === 3 &&
          rows[i].querySelector(':scope > div:first-child > div:only-child > span:first-child'));
        if (leaves.every((leaf, i) => plain(leaf, labels[i][0]))) {
          leaves.forEach((leaf, i) => { if (labels[i][1]) leaf.firstChild.data = labels[i][1]; });
        }
        continue;
      }
      const tables = cards[0].querySelectorAll(signals ? ':scope > div:nth-child(2) > .MuiTableContainer-root > table' : ':scope > table:nth-child(3)');
      if (tables.length !== 1) continue;
      const table = tables[0];
      if (table.tBodies.length !== 1 || !table.tBodies[0].rows.length) continue;
      const edits = [];
      if (signals) {
        if (table.children.length !== 2 || table.tHead?.rows.length !== 1 || table.tHead.rows[0].cells.length !== labels.length) continue;
        for (const [i, [label, copy]] of labels.entries()) {
          const cell = table.tHead.rows[0].cells[i];
          if (!cell.matches('th.MuiTableCell-head[scope="col"]')) break;
          let leaf = cell;
          if (!plain(cell, label)) {
            // Sortable columns contain one text node and the MUI sort arrow.
            const button = cell.firstChild, icon = button?.lastChild;
            if (i < 4 || cell.childNodes.length !== 1 || !button.matches?.('span.MuiTableSortLabel-root[role="button"]') ||
                button.childNodes.length !== 2 || button.firstChild.nodeType !== Node.TEXT_NODE || button.firstChild.data !== label ||
                !icon.matches?.('svg.MuiTableSortLabel-icon[aria-hidden="true"]') || icon.childNodes.length !== 1 ||
                !icon.firstChild.matches?.('path[d="M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z"]:empty')) break;
            leaf = button;
          }
          edits.push([leaf.firstChild, copy]);
        }
        if (edits.length !== labels.length) continue;
      } else {
        const rows = table.tBodies[0].rows;
        if (table.children.length !== 1 || (rows.length !== labels.length && !(title === 'Coverage' && rows.length === labels.length - 1))) continue;
        for (const [i, row] of [...rows].entries()) {
          if (row.children.length !== 2 || ![...row.children].every(el => el.matches('td.MuiTableCell-body')) || !plain(row.cells[0], labels[i][0])) break;
          edits.push([row.cells[0].firstChild, labels[i][1]]);
        }
        if (edits.length !== rows.length) continue;
      }
      for (const [text, copy] of edits) if (copy) text.data = copy;
    }
  }, {plans, metrics});
  await planeCopy();
}

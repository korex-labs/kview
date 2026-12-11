// Real dist and browser, invented DTOs through the normal projection. No backend or image.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rolldown} from 'rolldown';
import {chromium,expect} from '@playwright/test';
import {main,privacyCategory} from './scoped-capture.mjs';
import {denseSignals} from './dense-signals.fixture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';
import {frameHistory,populated,verifyHistoryDeltaProjection} from './scoped-quality.mjs';
const bundle=await rolldown({input:new URL('../src/components/resources/dashboard/signalTrends.testFixtures.ts',import.meta.url).pathname});
const built=await bundle.generate({format:'esm'}); await bundle.close();
const {trendFixture,queryFromTrendURL}=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'));
const context='invented-quartz', namespace='invented-meadow';
test('delta projection loss is distinguishable from an accepted zero or unknown',()=>{
  const raw={severity:[{points:[{at:'hour',severityDelta:{high:3}}]}],rules:[],nodes:[],namespaces:[]};
  const projected=structuredClone(raw); verifyHistoryDeltaProjection(raw,projected);
  delete projected.severity[0].points[0].severityDelta;
  assert.throws(()=>verifyHistoryDeltaProjection(raw,projected),{message:'history_severity_projection_loss'});
});
for(const scenario of ['long','widen','empty','parse','loss','dense','denied','oversize','local','seconds','shell','shell-reinject','shell-hold']) test(`History built UI: ${scenario}`,async t=>{
  // Recreate the old UI selection waterfall for faults and the seconds-only wire path.
  if(['denied','local','oversize','seconds','loss','parse'].includes(scenario)) {
    const launch=chromium.launch.bind(chromium);
    t.mock.method(chromium,'launch',async opts=>{
      const browser=await launch(opts), create=browser.newContext.bind(browser);
      t.mock.method(browser,'newContext',options=>create({...options,storageState:undefined}));
      if(['local','denied'].includes(scenario)) {
        const close=browser.close.bind(browser);
        t.mock.method(browser,'close',async()=>{
          try {
            const p=browser.contexts()[0].pages()[0].locator('#dashboard-panel-history');
            await p.locator('[aria-label="Namespaces chart header"]').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
            const alerts=Array(3).fill('access_denied');
            assert.deepEqual(await p.evaluate(populated,'history-reasons'),['control_clipped',...alerts]);
            await frameHistory(p);
            assert.deepEqual(await p.evaluate(populated,'history-reasons'),['ready',...alerts]);
            assert.equal(await p.evaluate(populated,'history'),false);
          } finally {await close();}
        });
      }
      return browser;
    });
  }
  const shell=scenario.startsWith('shell'), visited=[], proven=[], pod=scenario==='shell-hold'?'scoped':'terminals';
  let originalAlias;
  const periods=new Set(), messages=[]; let inspected=false, reads=0; const modes=[];
  const log=console.log; console.log=(s,...rest)=>{ if(typeof s==='string' && (s.startsWith('history_') || s.startsWith('route:history_') || shell)) messages.push(s); log(s,...rest); };
  try {
    const done=await main(async(url,source,init)=>{
      switch(url.pathname){
        case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
        case '/api/status': return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context},checkedAt:new Date().toISOString()};
        case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true}};
        case '/api/namespaces': return {active:context,items:[{name:namespace}]};
        case '/api/dashboard/dataplane': {
          if(!shell) return {active:context,items:[]};
          const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item;
          return {active:context,item:{plane,visibility,coverage,resources,dataplane}};
        }
        case '/api/dashboard/signals': return shell?denseSignals(context,namespace,pod):{active:context,items:[]};
        case '/api/history/settings': return {context,policy:{enabled:true,retentionDays:30},signalHistoryCapability:{available:true},errorCode:''};
        case '/api/history/inventory': return {context,rules:[],nodes:[],namespaces:[],truncated:false};
        case '/api/history/signal-trends': {
          assert.equal(source,'warm'); assert.equal(init.headers['X-Kview-Context'],context); assert.equal(init.headers.Authorization,'Bearer '+'b'.repeat(48)); const q=queryFromTrendURL(url.href,context), dto=trendFixture(q);
          const runtime=++reads>1;
          const ranks=[q.rulesMode,q.nodesMode,q.namespacesMode];
          modes.push(ranks.join('/'));
          if(runtime && ranks.includes('topChanges10') && !shell && !['long','widen','empty'].includes(scenario)) {
            // Edits reuse the accepted Go DTO bounds, not freshly formatted JS instants.
            assert.match(q.from,/:00Z$/);
            if(scenario==='denied') return new Response('invented private detail',{status:403});
            if(scenario==='oversize') return Response.json({context,padding:'x'.repeat(4*1024*1024)});
          }
          dto.from=dto.from.replace('.000Z','Z'); dto.to=dto.to.replace('.000Z','Z');
          const days=(Date.parse(q.to)-Date.parse(q.from))/86400000; periods.add(days);
          const now=Date.now(); assert.ok(Date.parse(q.to)>now && Date.parse(q.to)-now<=3600000);
          dto.asOf=new Date(now).toISOString();
          for(const group of ['severity','rules','nodes','namespaces']) {
            if(['dense','denied'].includes(scenario) && group!=='severity') {
              dto[group]=Array.from({length:10},(_,i)=>{
                const row=structuredClone(dto[group][0]);
                row.label=`invented-${group}-${i}`;
                row.key=group==='nodes'?JSON.stringify([row.label,`invented-uid-${i}`]):row.label;
                return row;
              });
            }
            for(const row of dto[group]) {
              const blank=scenario==='empty' || ((scenario==='widen' || (shell && group==='nodes')) && days===1);
              const src=row.points[0], dest=row.points.at(-2);
              if(!blank) Object.assign(dest,{counts:src.counts,severityDelta:{high:1,medium:2,low:1},confirmedChanges:4,sampleAt:dest.at,sourceAt:dest.at,reason:undefined});
              Object.assign(src,{counts:null,sampleAt:'0001-01-01T00:00:00Z',sourceAt:'0001-01-01T00:00:00Z',reason:'no-sample'});
              if(blank) { row.totalScore=0; row.changesScore=0; }
              if(runtime && scenario==='parse' && ranks.every(mode=>mode==='topChanges10')) row.changesScore++;
            }
            if((scenario==='empty'||((scenario==='widen'||(shell && group==='nodes'))&&days===1)) && group!=='severity') dto[group]=[];
          }
          await new Promise(resolve=>setTimeout(resolve,150)); return runtime && scenario==='loss' ? {name:dto.severity[0].points[0].at,...dto} : dto;
        }
        default: return {active:context,items:[]};
      }
    },async(name,p)=>{
      if(shell) {
        const tab=p.page().getByRole('tablist',{name:'Activity sections'}).getByRole('tab').nth(2);
        assert.equal(await tab.locator('div > span:first-child').innerText(),'Sessions');
        assert.ok(/^\d+$/.test(await tab.locator('div > span:nth-child(2)').innerText()));
        proven.push(name);
      }
      if(name!=='dashboard-history') return;
      if(scenario==='dense') {
        // Force the lower-control scroll position rather than relying on MUI
        // focus/response timing to leave it there on every run.
        await p.locator('[aria-label="Namespaces chart header"]').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
        assert.ok((await p.evaluate(populated,'history-reasons')).includes('control_clipped'));
        await frameHistory(p);
        assert.deepEqual(await p.evaluate(populated,'history-reasons'),Array(4).fill('ready'));
        for(const title of ['Signal types','Nodes','Namespaces']) assert.equal(await p.locator(`[aria-label="${title} legend"] [data-legend-series]`).count(),10);
      }
      if(scenario==='long') {
        const page=p.page(), row=p.locator('[aria-label="Nodes legend"] [data-legend-series]').first();
        const rect=await row.boundingBox(); assert.ok(rect);
        // Lower card/row crosses the fold, but some real legend and bar remain.
        const footer=await row.evaluate(el=>{
          let bottom=innerHeight;
          for(let n=el.parentElement;n;n=n.parentElement) {
            const r=n.getBoundingClientRect();
            if(r.height>innerHeight/2 && /auto|scroll|hidden|clip/.test(getComputedStyle(n).overflowY)) bottom=Math.min(bottom,r.bottom);
          }
          return innerHeight-bottom;
        });
        await page.setViewportSize({width:1920,height:Math.floor(footer+rect.y+rect.height/2)});
        assert.equal(await p.evaluate(populated,'history'),true);
        await page.setViewportSize({width:1920,height:Math.floor(footer+rect.y-3)});
        assert.ok((await p.evaluate(populated,'history-reasons')).includes('legend_clipped'));
        await page.setViewportSize({width:1920,height:1200});
      }
      inspected=true;
    },true,async p=>{
      if(['denied','local','oversize'].includes(scenario)) await p.page().setViewportSize({width:1920,height:720});
      if(scenario==='local') await p.page().route('**/api/history/signal-trends?**',async r=>{
        const ranked=r.request().url().includes('topChanges10');
        await r.fallback(ranked?{headers:{...r.request().headers(),'x-kview-context':'invented-wrong'}}:{});
      });
      if(scenario==='long') {
        const box=p.getByRole('combobox',{name:'Period',exact:true}); await box.click();
        await p.page().getByRole('option',{name:'30 days',exact:true}).click(); await expect(box).toHaveText('30 days');
      }
    },undefined,async(name,p,san)=>{
      if(!shell) return;
      const page=p.page(), header=page.locator('header .MuiToolbar-root > .MuiTypography-h6');
      const selector=page.locator('.MuiDrawer-paper [role="combobox"][aria-labelledby*="ctx-label"]');
      const tab=page.getByRole('tablist',{name:'Activity sections'}).getByRole('tab').nth(2);
      if(scenario==='shell-reinject' && visited.length) {
        await header.evaluate((el,text)=>el.textContent='kview — '+text,originalAlias);
        await selector.evaluate((el,text)=>el.firstChild.data=text,originalAlias);
      }
      if(scenario!=='shell-hold') {
        // The shared mounted button can still have the previous frame's alternate.
        await tab.locator('div > span:first-child').evaluate(el=>el.firstChild.data='Terminals');
      }
      if(name==='dashboard-history' || scenario!=='shell-hold') {
        assert.equal(privacyCategory(await p.innerText(),san),null);
        assert.equal(san.originalSource(await page.locator('body').innerText()),'signals');
      }
      if(name==='dashboard-history') {
        assert.equal(await p.getByRole('combobox',{name:'Period',exact:true}).innerText(),'7 days');
        assert.deepEqual(await p.evaluate(populated,'history-reasons'),Array(4).fill('ready'));
      }
      if(scenario==='shell-reinject') {
        // Both actual producers display the active context. Reintroduce its
        // registered original only in those text nodes, not in an attribute.
        originalAlias=(await header.innerText()).replace('kview — ','');
        assert.equal(san.restoreForRequest(originalAlias),context);
        assert.equal(await selector.innerText(),originalAlias);
        await header.evaluate((el,text)=>el.textContent='kview — '+text,context);
        await selector.evaluate((el,text)=>el.firstChild.data=text,context);
      }
      visited.push(name);
    },scenario==='shell');
    if(shell) {
      const views=['cluster-dashboard','dashboard-signals','dashboard-history'];
      assert.deepEqual(visited,views);
      assert.deepEqual([...done],scenario==='shell'?views:[]);
      assert.deepEqual(proven,scenario==='shell'?views:[]);
      assert.deepEqual([...periods],[1,7]);
      assert.equal(messages.filter(x=>x==='history_alternate_period').length,1);
      assert.ok(messages.includes('history_nodes_no_ranked_changes') || messages.includes('history_nodes_no_observations'));
      if(scenario==='shell-reinject') for(const view of ['dataplane','signals','history']) {
        for(const site of ['header_title','sidebar_value']) assert.ok(messages.includes(`rendered:${view}:${site}:context:actual_identity`));
        assert.ok(!messages.some(m=>m.startsWith(`attribute:${view}:`)));
      }
      if(scenario==='shell-hold') {
        assert.ok(messages.includes('page:known_original:signals'));
        assert.ok(messages.includes('rendered:history:sidebar_other:signals:actual_identity'));
        assert.ok(!messages.some(m=>m.startsWith('attribute:history:')));
      }
      assert.ok(!messages.some(m=>m.toLowerCase().includes(pod)||m.includes(context)||m.includes(namespace)));
      return;
    }
    const ready=['long','widen','dense','seconds'].includes(scenario);
    assert.equal(done.has('dashboard-history'),ready); assert.equal(inspected,ready);
    if(scenario==='dense') assert.equal(reads,1);
    if(['seconds','oversize'].includes(scenario)) {
      const a='topSignals10', b='topChanges10';
      assert.deepEqual([...new Set(modes.slice(1))],[`${a}/${a}/${a}`,`${b}/${a}/${a}`,`${b}/${b}/${a}`,`${b}/${b}/${b}`]);
    }
    if(scenario==='oversize') {assert.ok(messages.includes('route:history_trends:reply_oversize')); for(const group of ['rules','nodes','namespaces']) assert.ok(messages.includes(`history_${group}_trend_error`));}
    if(['local','denied'].includes(scenario)) {
      assert.ok(messages.includes(`route:history_trends:${scenario==='local'?'local_permission_denied':'upstream_403'}`));
      if(scenario==='local') assert.equal(reads,2); // preflight and baseline only
      // Browser focus can leave Severity in-frame or clipped; neither explains the ranked errors.
      assert.ok(messages.includes('history_severity_ready'));
      for(const group of ['rules','nodes','namespaces']) assert.ok(messages.includes(`history_${group}_access_denied`));
    }
    if(scenario==='long') assert.ok(periods.has(30));
    if(scenario==='parse') assert.ok(messages.includes('history_namespaces_parse_error'));
    if(scenario==='loss') { assert.ok(messages.includes('history_severity_projection_loss')); assert.ok(!messages.includes('history_severity_parse_error')); }
    if(scenario==='widen'||scenario==='empty') {
      assert.deepEqual([...periods],[1,7]); assert.equal(messages.filter(x=>x==='history_alternate_period').length,1);
      assert.ok(messages.includes('history_nodes_no_ranked_changes') || messages.includes('history_nodes_no_observations'));
    } else assert.ok(!messages.includes('history_alternate_period'));
  } finally {console.log=log;}
});

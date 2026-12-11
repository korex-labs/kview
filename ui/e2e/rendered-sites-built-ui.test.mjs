// Offline only. Exercise the normal preflight, browser routes, real tab evidence
// and in-memory PNG/OCR gates. No output files, API server or real inputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {main,privacyCategory} from './scoped-capture.mjs';
import {denseSignals} from './dense-signals.fixture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';

for(const mode of ['facets','facets-wrong','facets-value','facets-query','facets-selected','facet-hint','safe','dynamic-hint','wrong-position','nested','row']) test(`built warm capture: ${mode}`,async()=>{
  const context='invented-quartz', namespace='invented-meadow';
  const facets=mode.startsWith('facet');
  const pod=facets?'footprint':mode==='dynamic-hint'?'observer':mode==='row'?'invented-fern':'unhealthy', chart=mode==='facet-hint'?'priority':facets?'invented-birch':mode==='row'?'invented-wren':'verified';
  const evidence=new Map(), exercised=new Set();
  // Independently inventory the populated view. Include conditional usage,
  // every resource tile, metadata chip counts, gauge summaries and chooser
  // state; rewriting any of those along with a caption must fail the test.
  const observed=async(p,plane)=>plane?{
    tiles:await p.locator('h6.MuiTypography-h6').allTextContents(),
    chips:await p.locator('.MuiChip-label').allTextContents(),
    gauges:await p.getByText('Dataplane Stats',{exact:true}).locator('../..').locator(':scope > div:nth-child(3) > div > div:nth-child(3)').allTextContents(),
  }:{controls:await p.getByRole('group',{name:'Signal filters'}).getByRole('button').allTextContents()};
  const values=(p,plane)=>p.locator(plane?'tbody tr > td:nth-child(2)':'tbody tr').allTextContents();
  const logs=[],visited=[];
  const log=console.log; console.log=s=>{logs.push(s);log(s);};
  try {
    const done=await main(url=>{
      switch(url.pathname) {
        case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
        case '/api/status': return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context}};
        case '/api/namespaces': return {active:context,items:[{name:namespace,phase:'Active'},...(facets?[{name:pod,phase:'Active'}]:[])]};
        case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true}};
        case '/api/dataplane/revision': return {active:context,kind:'pods',namespace,known:true,revision:'7'};
        case '/api/dashboard/dataplane': {
          const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item;
          return {active:context,item:{plane,visibility,coverage,resources,dataplane,...(facets?{usage:{podCpuMilli:321,podMemoryBytes:1048576,podsWithMetrics:7,namespaces:2,nodeCpuMilli:456,nodeMemoryBytes:2097152,nodesSampled:3}}:{})}};
        }
        case '/api/dashboard/signals': {
          const dto=denseSignals(context,namespace,pod);
          if(facets) dto.item.signals.filters.find(f=>f.category==='tag').label='Search signals';
          dto.item.derived.helmCharts.charts[1].chartName=chart;
          return dto;
        }
        default: return {active:context,items:[]};
      }
    },async(name,p)=>{
      const plane=name==='cluster-dashboard';
      assert.deepEqual(await values(p,plane),evidence.get(name));
      if(facets) {
        assert.deepEqual(await observed(p,plane),evidence.get(name+'-controls'));
        if(plane) assert.equal(await p.getByText('Cache size',{exact:true}).count(),1);
        else assert.equal(await p.getByRole('textbox',{name:'Find signals',exact:true}).count(),1);
      } else if(plane) assert.equal(await p.getByText('Namespace count / not healthy',{exact:true}).count(),1);
      else assert.equal(await p.getByRole('columnheader',{name:'Last checked',exact:true}).count(),1);
    },false,undefined,undefined,async(name,p,san)=>{
      visited.push(name);
      const plane=name==='cluster-dashboard';
      evidence.set(name,await values(p,plane));
      if(facets) {
        const state=await observed(p,plane); evidence.set(name+'-controls',state);
        if(plane) {
          assert.ok(state.tiles.length>=20 && state.gauges.length>=4 && state.chips.length>=10);
          assert.equal(await p.getByText('321m',{exact:true}).count(),1);
        } else {
          assert.ok(state.controls.length>=8);
          if(mode==='facets') {
            const group=p.getByRole('group',{name:'Signal filters'});
            for(const title of ['Priority / source','Kind','Signal','Namespace','More filters']) {
              const button=group.locator('button[aria-haspopup="dialog"]').filter({hasText:new RegExp('^'+title+'(:|$)')});
              await button.click();
              const menu=p.page().getByRole('dialog',{name:title,exact:true});
              await menu.getByRole('button').first().waitFor();
              assert.ok((await menu.getByRole('button').allTextContents()).some(row=>/\d+$/.test(row)));
              assert.equal(privacyCategory(await menu.innerText(),san),null);
              await p.page().keyboard.press('Escape'); await menu.waitFor({state:'hidden'});
            }
          }
        }
        if(mode==='facets-value' && plane) await p.getByText('Cache Footprint',{exact:true}).locator('../../..').locator(':scope > div:nth-child(3)').evaluate(el=>el.textContent='footprint');
        if(mode==='facets-wrong' && plane) await p.getByText('Execution',{exact:true}).evaluate(el=>el.textContent='Cache Footprint');
        if(mode==='facets-query' && !plane) await p.getByRole('textbox',{name:'Search signals',exact:true}).evaluate(el=>el.value='Search signals');
        if((mode==='facets-selected'||mode==='facets-wrong') && !plane) {
          const chooser=p.getByRole('button',{name:/^Priority \/ source/}).locator('span.MuiBox-root').first();
          await chooser.evaluate(el=>el.append(document.createTextNode(': Search signals')));
        }
        exercised.add(name);
        return;
      }
      if(mode==='safe'||mode==='dynamic-hint') return;
      if(mode==='wrong-position'||mode==='nested') {
        const label=p.getByText(plane?'Namespaces total / unhealthy':'Last verified',{exact:true}).first();
        if(mode==='nested') await label.evaluate(el=>{const span=document.createElement('span');span.textContent=el.firstChild.data;el.firstChild.replaceWith(span);});
        else await label.evaluate(el=>{const cell=el.closest('td,th'); const neighbor=cell.previousElementSibling??cell.parentElement.nextElementSibling.cells[0]; neighbor.textContent=el.textContent;});
        return;
      }
      assert.equal(privacyCategory(await p.page().locator('body').innerText(),san),null);
      const cell=p.locator(`tbody tr > td:nth-child(${plane?2:3})`).first();
      if(!plane) assert.ok((await cell.innerText()).split(/\s+/).some(word=>san.restoreForRequest(word)===pod));
      await cell.evaluate((el,text)=>el.textContent=text,pod);
    },true);
    assert.deepEqual(visited,['cluster-dashboard','dashboard-signals']);
    if(facets) assert.deepEqual([...exercised],visited);
    assert.ok(logs.includes('metadata_passed'));
    if(mode==='facets'||mode==='safe') assert.deepEqual([...done],visited);
    else if(facets) {
      assert.deepEqual([...done],mode==='facets-wrong'?[]:mode==='facets-value'?['dashboard-signals']:['cluster-dashboard']);
      if(mode==='facets-selected'||mode==='facets-wrong') assert.ok(logs.includes('rendered:signals:filter_choice:signals:actual_identity'));
      if(mode==='facets-wrong'||mode==='facets-value') assert.ok(logs.includes('rendered:dataplane:panel_other:namespace_list:actual_identity'));
      if(mode==='facet-hint') assert.ok(logs.includes('chrome:known_original:signals'));
    } else if(mode==='dynamic-hint') {
      assert.deepEqual([...done],['dashboard-signals']);
      assert.ok(logs.includes('chrome:known_original:signals'));
    } else {
      assert.equal(done.size,0);
      for(const [tab,site] of [['dataplane',mode==='row'?'stat_value':'stat_label'],['signals',mode==='row'?'row_resource':'column_header']])
        assert.ok(logs.includes(`rendered:${tab}:${site}:signals:actual_identity`));
    }
    assert.ok(!logs.some(m=>m.includes(pod)||m.includes(chart)));
  } finally {console.log=log;}
});

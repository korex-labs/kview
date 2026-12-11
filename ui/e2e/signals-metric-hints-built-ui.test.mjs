import test from 'node:test';
import assert from 'node:assert/strict';
import {main,privacyCategory} from './scoped-capture.mjs';
import {denseSignals} from './dense-signals.fixture.mjs';
import {readyDashboardResponse} from '../src/components/resources/dashboard/dashboardResponse.testFixtures.ts';

const context='invented-quartz', namespace='invented-meadow';
const literal='Containers using a high percentage of CPU or memory limit, sourced from metrics.k8s.io.';
const alternate='Containers using a high percentage of their CPU or memory limit, based on resource measurements.';
const labels=['Signals','Pod failure signals','Workload warnings','Quota pressure','Container near limit','Node resource pressure'];
function fixture(url) {
  switch(url.pathname) {
    case '/api/contexts': return {active:context,contexts:[{name:context,namespace}],kubeconfig:{files:['/fixture/quartz.config'],explicitlySet:true}};
    case '/api/status': return {ok:true,activeContext:context,backend:{ok:true},cluster:{ok:true,context}};
    case '/api/namespaces': return {active:context,items:[{name:namespace}]};
    case '/api/dataplane/metrics/status': return {active:context,enabled:true,capability:{installed:true,allowed:true,lastProbedAt:new Date().toISOString()}};
    case '/api/dataplane/revision': return {active:context,kind:'pods',namespace,known:true,revision:'7'};
    case '/api/dashboard/dataplane': {const {plane,visibility,coverage,resources,dataplane}=readyDashboardResponse().item; return {active:context,item:{plane,visibility,coverage,resources,dataplane}};}
    case '/api/dashboard/signals': {
      const dto=denseSignals(context,namespace,'percentage');
      // Summary is computed over the whole population, independently of the visible top rows.
      Object.assign(dto.item.signals,{total:60,low:26,workloadWarnings:1,quotaWarnings:2,containerNearLimit:3,nodeResourcePressure:4});
      return dto;
    }
    default: return {active:context,items:[]};
  }
}
for(const state of ['closed','literal','mixed','hover','focus','pixels']) test(`Signals metrics: ${state}`,async t=>{
  const messages=[]; t.mock.method(console,'log',m=>messages.push(m)); let observed=false;
  const done=await main(fixture,async(name,p)=>{
    if(name==='dashboard-signals' && state==='pixels') await p.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=800;canvas.height=240;
      canvas.style.cssText='position:fixed;left:15%;top:30%;z-index:9999';document.body.append(canvas);
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,800,240);ctx.fillStyle='black';ctx.font='32px sans-serif';ctx.fillText('The measured percentage is high.',60,120);
    });
  },false,undefined,undefined,async(name,p,san)=>{
    if(name!=='dashboard-signals') return;
    const cards=p.locator(':scope > div:first-child > .MuiPaper-outlined');
    assert.deepEqual(await cards.locator('.MuiTypography-caption').allTextContents(),labels);
    assert.deepEqual(await cards.locator('h5').allTextContents(),['60','50','1','2','3','4']);
    const wrappers=cards.locator('.MuiTypography-caption + span');
    const hints=await wrappers.evaluateAll(els=>els.map(e=>e.getAttribute('aria-label')));
    assert.deepEqual(hints.slice(0,4).map(h=>privacyCategory(h,san)),[null,null,null,null]);
    assert.match(hints[1],/Restart threshold: \d+\.$/);assert.equal(privacyCategory(hints[5],san),null);
    assert.equal(san.originalMetadata(literal).role,'actual_identity');
    assert.equal(privacyCategory(literal,san),'suspect_pattern');
    const wrapper=wrappers.nth(4),page=p.page();
    assert.deepEqual(await wrapper.evaluate(el=>[el.matches(':hover'),el.matches(':focus-within'),!!document.querySelector('[role="tooltip"],.MuiTooltip-popper')]),[false,false,false]);
    if(state==='literal') await wrapper.evaluate((el,v)=>el.setAttribute('aria-label',v),literal);
    else if(state==='mixed') await wrappers.nth(1).evaluate(el=>el.setAttribute('aria-label',el.getAttribute('aria-label')+' percentage fixture.internal'));
    else {
      assert.equal(hints[4],alternate);assert.equal(privacyCategory(hints[4],san),'known_original');
      if(state==='hover' || state==='focus') {
        if(state==='hover') await wrapper.hover();
        else {await wrappers.nth(3).locator('button').focus();await page.keyboard.press('Tab');}
        assert.ok(await wrapper.evaluate((el,s)=>el.matches(s),state==='hover'?':hover':':focus-within'));
        const popup=page.getByRole('tooltip'); await popup.waitFor({state:'visible',timeout:3000});
        assert.equal(await popup.innerText(),alternate);assert.equal(await p.getByRole('tooltip').count(),0);
      }
    }
    observed=true;
  },true,true);
  assert.ok(observed,messages.join('\n'));
  assert.equal(done.has('dashboard-signals'),state==='closed',messages.join('\n'));
  const result=messages.find(m=>m.startsWith('candidate:dashboard-signals:'));
  if(state==='closed') assert.equal(result,'candidate:dashboard-signals:accepted:pixels');
  else if(state==='pixels') {assert.equal(result,'candidate:dashboard-signals:held:ocr_content');assert.ok(messages.includes('ocr:known_original:signals'));}
  else if(state==='literal' || state==='mixed') {
    assert.equal(result,'candidate:dashboard-signals:held:attribute_rejected');
    assert.deepEqual(messages.filter(m=>m.startsWith('attribute_site:signals:')),['attribute_site:signals:panel_other:aria-label:metric_hint:signals:actual_identity']);
  } else assert.match(result,/held:text(?:_and_attribute)?_rejected$/);
});

// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DashboardToolbar, DashboardLoadingStatus } from "./DashboardToolbar";
import DashboardDataplaneTab from "./DashboardDataplaneTab";
import { readyDashboardResponse } from "./dashboardResponse.testFixtures";
import { dataplaneObservations } from "./dataplaneObservations";
// @ts-expect-error Runner-only module has no TS declaration.
import { prepareWarmCopy } from "../../../../e2e/warm-rendered-copy.mjs";
// @ts-expect-error Runner-only module has no TS declaration.
import { renderedFindings } from "../../../../e2e/warm-shell.mjs";

afterEach(cleanup);
it.each([false,true])("preserves producer-specific copy with optional metrics %s and a retained observation", async metricsUsable => {
  const item = readyDashboardResponse().item!;
  const observations = dataplaneObservations(item);
  observations.usage = { namespaces: 1, podsWithMetrics: 2, podCpuMilli: 20, podMemoryBytes: 40, nodesSampled: 0, note: 'Pods' };
  item.coverage.enrichmentTargets = 2;
  item.coverage.hasActiveEnrichmentSession = true;
  item.resources.aggregateDegradation = 'partial';
  render(<div id="dashboard-panel-dataplane" role="tabpanel" aria-labelledby="dashboard-tab-dataplane">
    <DashboardToolbar tab="Dataplane"><DashboardLoadingStatus tab="Dataplane">Requesting dataplane statistics…</DashboardLoadingStatus></DashboardToolbar>
    <DashboardDataplaneTab observations={observations} item={item} metricsUsable={metricsUsable} refreshSec={30} />
  </div>);
  const root = screen.getByRole('tabpanel');
  const held = new Set(['Known Resources','Pods','CPU','Coverage','Enrichment targets','Enrichment','Degradation','Nodes sampled','Showing last observed values where the latest snapshot has no data.']);
  await prepareWarmCopy({ evaluate: (fn: (el: Element, plan: unknown) => unknown, plan: unknown) => fn(root,plan) }, 'cluster-dashboard', (s: string) => held.has(s) ? 'known_original' : null);
  expect(screen.getByText('Known Resources')).toBeTruthy();
  expect(screen.getByText('Pod count')).toBeTruthy();
  expect(screen.getByText('Observation coverage')).toBeTruthy();
  expect(screen.getByText('Targets for enrichment')).toBeTruthy();
  expect(screen.getByText('Background work')).toBeTruthy();
  expect(screen.getByText('Data quality')).toBeTruthy();
  expect(screen.queryAllByText('Observed node count')).toHaveLength(metricsUsable ? 1 : 0);
  expect(screen.getByText('Previous readings are shown when the current snapshot has no measurement.')).toBeTruthy();
  expect(screen.queryAllByText('Processor')).toHaveLength(metricsUsable ? 2 : 0);
  expect(screen.queryAllByText('Pod usage')).toHaveLength(metricsUsable ? 1 : 0);
  expect(screen.queryAllByText('Pods')).toHaveLength(metricsUsable ? 1 : 0); // Untouched API note.
});

it('attributes a positive gauge segment on the element that carries the tooltip, not its sibling InfoHint', async () => {
  const item = readyDashboardResponse().item!;
  Object.assign(item.dataplane.requests, { total: 3, freshHits: 3 });
  render(<div id="dashboard-panel-dataplane" role="tabpanel" aria-labelledby="dashboard-tab-dataplane">
    <DashboardDataplaneTab observations={dataplaneObservations(item)} item={item} metricsUsable={false} refreshSec={30} />
  </div>);
  const row = screen.getByText('Traffic Mix').parentElement!.parentElement!.parentElement!.previousElementSibling!;
  const segment = row.querySelector(':scope > div:nth-child(2) > div:only-child > div[aria-label]:only-child')!;
  expect(segment.getAttribute('aria-label')).toBe('Fresh Hit: 3');
  // jsdom has no layout. Make only the actual segment measurable in this isolated diagnosis.
  for (const el of document.body.querySelectorAll('*')) Object.assign(el,{checkVisibility:()=>el===segment});
  Object.assign(segment,{getClientRects:()=>[{}]});
  const page = {locator:()=>({evaluate:(fn: (el: Element, plan: unknown) => unknown, plan: unknown)=>fn(document.body,plan)})};
  const codes: string[] = [];
  const held = await renderedFindings(page,'dataplane',null,{originalMetadata:(s: string)=>s==='Fresh Hit: 3'?{source:'fixture',role:'actual_identity'}:null},[],(code: string)=>codes.push(code));
  expect(held).toBe(true);
  expect(codes).toContain('attribute:dataplane:panel_other:fixture:actual_identity');
  expect(codes).toContain('attribute_site:dataplane:panel_other:aria-label:gauge_segment:fixture:actual_identity');
  expect(codes.every(code=>!code.includes('Fresh Hit'))).toBe(true);
});

// Fixed KEY positions only; leaves (including every value) still get scanned.
// Mirrors handlers_status.go, handlers_namespaces.go + dto/namespace.go,
// handlers_history_inventory.go + TrendCatalog, and dashboard.go, respectively.
const keys = names => Object.fromEntries(names.split(' ').map(k => [k, null]));
const option = keys('key label');
export const inventorySchema = {context:null, rules:[option], nodes:[option], namespaces:[option], truncated:null};
export const statusSchema = {
  ...keys('ok activeContext checkedAt'),
  backend: keys('ok version'),
  cluster: keys('ok context cluster authInfo namespace serverVersion message'),
};
export const namespaceSchema = {
  ...keys('active limited observed'), meta:keys('revision freshness coverage degradation completeness state'),
  items:[keys('name uid phase ageSec hasUnhealthyConditions rowEnriched summaryState podCount deploymentCount listSignalSeverity listSignalCount resourceQuotaCount limitRangeCount quotaWarning quotaCritical quotaMaxRatio')], rowProjection:keys('enrichedRows totalRows cap note revision loading stage detailRows relatedRows'),
};
// list_revision.go, writeDataplaneListResponse, PodListItemDTO and EventBriefDTO.
export const revisionSchema = keys('active kind namespace revision projectionRevision known observed freshness state');
export const podListSchema = {active:null, observed:null, meta:namespaceSchema.meta, items:[{
  ...keys('uid createdAt name namespace node phase ready restarts ageSec eventsObservedAt containerWaitingReasons healthReason restartSeverity listHealthHint listStatus listSignalSeverity listSignalCount cpuRequestMilli cpuLimitMilli memoryRequestBytes memoryLimitBytes cpuMilli memoryBytes cpuPctRequest cpuPctLimit memoryPctRequest memoryPctLimit usageAvailable'),
  lastEvent:keys('type reason lastSeen'),
}]};
export const dataplaneSchema = {active:null, item:{
  plane: {
    ...keys('profile discoveryMode activationMode profilesImplemented discoveryImplemented'),
    scope: keys('namespaces resourceKinds'),
  },
  visibility: {
    ...keys('namespacesObservedAt nodesObservedAt trustNote'),
    namespaces: keys('total unhealthy freshness coverage degradation completeness state observerState'),
    nodes: keys('total freshness coverage degradation completeness state observerState'),
  },
  coverage: keys('visibleNamespaces listOnlyNamespaces detailEnrichedNamespaces relatedEnrichedNamespaces awaitingRelatedRowProjection enrichmentTargets hasActiveEnrichmentSession persistenceHydrating rowProjectionCachedNamespaces resourceTotalsCompleteness namespacesInResourceTotals resourceTotalsNote note'),
  resources: keys('pods deployments daemonSets statefulSets replicaSets jobs cronJobs horizontalPodAutoscalers services ingresses persistentVolumeClaims configMaps secrets serviceAccounts roles roleBindings helmReleases customResources resourceQuotas limitRanges totalNamespaces note aggregateFreshness aggregateDegradation'),
  dataplane: {
    ...keys('startedAt uptimeSec'),
    requests: keys('total freshHits misses fetches errors hitRatio fetchRatio'),
    cache: keys('snapshotsStored currentBytes avgBytesPerSnapshot'),
    traffic: keys('liveBytes hydratedBytes avgBytesPerFetch requestsPerMin liveBytesPerMin'),
    execution: keys('runs avgRunMs maxRunMs preemptions'),
    sources: [keys('source requests freshHits misses fetches errors')],
    kinds: [keys('kind fetches currentBytes snapshots liveBytes')],
  },
  usage: keys('podCpuMilli podMemoryBytes podsWithMetrics namespaces nodeCpuMilli nodeMemoryBytes nodesSampled freshness note'),
}};

// TrendDiagnostics.reasons is a dynamic map: only its field name is fixed.
const series = [{
  ...keys('key label totalScore changesScore'),
  points: [{
    ...keys('carriedForward freshness sourceAgeSeconds firstSeen confirmedChanges at sampleAt sourceAt reason coverage changesCoverage'),
    severityDelta: keys('high medium low'),
    counts: keys('high medium low changes firstSeen'),
  }],
}];
export const trendsSchema = {
  ...keys('asOf schemaVersion context from to'),
  severity:series, rules:series, nodes:series, namespaces:series,
  catalog:{rules:[option], nodes:[option], namespaces:[option], truncated:null},
  diagnostics:keys('coalesced overflow eligibleScopes evaluatedScopes snapshotCount supportedRules unsupportedRules lastSample sourceAt sourceAgeSeconds coverageGaps capLosses retainedBytes databaseBytes retainedHours reasons'),
};

package dataplane

import "github.com/korex-labs/kview/v5/internal/kube/dto"

type resourceMapRecord struct {
	record              *dto.ResourceRelationshipRecord
	store               string
	validEnvelopeFamily map[dto.ResourceRelationshipFamily]bool
}

type resourceMapCollector struct {
	records      []resourceMapRecord
	meta         ResourceMapCacheMetadata
	reasons      map[string]struct{}
	families     map[dto.ResourceRelationshipFamily]*resourceMapFamilyState
	replicaSets  map[resourceIdentityKey]ResourceMapReplicaSetPresentation
	truncated    bool
	freshnessSet bool
	scanLimit    int
}

func (c *resourceMapCollector) maxScannedRecords() int {
	if c.scanLimit > 0 {
		return c.scanLimit
	}
	return ResourceMapMaxScannedRecords
}

func (c *resourceMapCollector) snapshot(store string, visibleItems, relationshipSourceItems int, relationships []dto.ResourceRelationshipRecord, relationshipMetadata *dto.ResourceRelationshipSnapshotMetadata, meta SnapshotMetadata, ok bool) {
	c.snapshotFiltered(store, visibleItems, relationshipSourceItems, relationships, relationshipMetadata, meta, ok, "", false)
}

func (c *resourceMapCollector) snapshotFiltered(store string, visibleItems, relationshipSourceItems int, relationships []dto.ResourceRelationshipRecord, relationshipMetadata *dto.ResourceRelationshipSnapshotMetadata, meta SnapshotMetadata, ok bool, namespace string, filter bool) {
	if !ok {
		c.missing("missing snapshot: " + store)
		return
	}
	c.meta.SnapshotsPresent++
	c.addFreshness(meta.Freshness)
	if meta.ObservedAt.After(c.meta.ObservedAt) {
		c.meta.ObservedAt = meta.ObservedAt
	}
	if c.meta.OldestObservedAt.IsZero() || meta.ObservedAt.Before(c.meta.OldestObservedAt) {
		c.meta.OldestObservedAt = meta.ObservedAt
	}
	if meta.Coverage != CoverageClassFull || meta.Completeness != CompletenessClassComplete {
		c.reasons["inexact snapshot: "+store] = struct{}{}
	}
	if relationshipSourceItems > 0 && len(relationships) == 0 {
		c.reasons["legacy snapshot without relationship sidecar: "+store] = struct{}{}
	}
	validEnvelopeFamily := make(map[dto.ResourceRelationshipFamily]bool)
	metadataValid := false
	countsValid := false
	if relationshipMetadata == nil {
		c.reasons["missing relationship metadata: "+store] = struct{}{}
		c.degradeFamily(dto.ResourceRelationshipFamilyOwner, "missing relationship metadata: "+store)
	} else if relationshipMetadata.Version != dto.ResourceRelationshipSnapshotMetadataVersion {
		c.reasons["unsupported relationship metadata version: "+store] = struct{}{}
		c.degradeFamily(dto.ResourceRelationshipFamilyOwner, "unsupported relationship metadata version: "+store)
	} else {
		metadataValid = true
		countsValid = visibleItems >= 0 && relationshipSourceItems >= 0 && relationshipMetadata.SourceItems >= 0 && relationshipMetadata.EvidenceRecords >= 0 && relationshipMetadata.SourceItems == relationshipSourceItems && relationshipMetadata.EvidenceRecords == len(relationships) && (relationshipSourceItems > 0 || len(relationships) == 0)
		ownerCoverage := relationshipMetadata.FamilyCoverage[dto.ResourceRelationshipFamilyOwner]
		if ownerCoverage.Coverage != dto.ResourceRelationshipCoverageFull || ownerCoverage.Completeness != dto.ResourceRelationshipCompletenessComplete {
			c.reasons["inexact owner relationship metadata: "+store] = struct{}{}
		}
		for _, family := range indexedResourceMapFamilies() {
			coverage, declared := relationshipMetadata.FamilyCoverage[family]
			if !declared {
				continue
			}
			c.observeFamily(family, coverage, "inexact "+string(family)+" relationship metadata: "+store)
			validEnvelopeFamily[family] = countsValid && exactResourceMapSnapshot(meta) && fullCompleteRelationshipCoverage(coverage)
			if !exactResourceMapSnapshot(meta) {
				c.degradeFamily(family, "inexact snapshot: "+store)
			}
		}
		c.observeFamily(dto.ResourceRelationshipFamilyOwner, ownerCoverage, "inexact owner relationship metadata: "+store)
		if !countsValid {
			c.reasons["inconsistent relationship metadata: "+store] = struct{}{}
			for family := range validEnvelopeFamily {
				validEnvelopeFamily[family] = false
				c.degradeFamily(family, "inconsistent relationship metadata: "+store)
			}
		}
	}
	for i := range relationships {
		// ScannedRecords is a hard work bound: every examined sidecar record
		// counts, including records rejected by an all-namespaces filter.
		if c.meta.ScannedRecords >= c.maxScannedRecords() {
			c.truncated = true
			c.reasons["relationship scan limit"] = struct{}{}
			if metadataValid {
				for family := range relationshipMetadata.FamilyCoverage {
					if family == dto.ResourceRelationshipFamilyOwner || isIndexedResourceMapFamily(family) {
						c.degradeFamily(family, "relationship scan limit: "+store)
					}
				}
			}
			return
		}
		c.meta.ScannedRecords++
		if filter && relationships[i].Resource.Namespace != namespace {
			continue
		}
		c.records = append(c.records, resourceMapRecord{record: &relationships[i], store: store, validEnvelopeFamily: validEnvelopeFamily})
	}
}

func (c *resourceMapCollector) missing(reason string) {
	c.meta.SnapshotsMissing++
	c.addFreshness(FreshnessClassUnknown)
	c.reasons[reason] = struct{}{}
}

func (c *resourceMapCollector) addFreshness(value FreshnessClass) {
	switch value {
	case FreshnessClassHot, FreshnessClassWarm, FreshnessClassCold, FreshnessClassStale, FreshnessClassUnknown:
	default:
		value = FreshnessClassUnknown
	}
	if !c.freshnessSet {
		c.meta.Freshness = value
		c.freshnessSet = true
		return
	}
	c.meta.Freshness = WorstFreshness(c.meta.Freshness, value)
}

func exactResourceMapSnapshot(meta SnapshotMetadata) bool {
	return meta.Coverage == CoverageClassFull && meta.Completeness == CompletenessClassComplete
}

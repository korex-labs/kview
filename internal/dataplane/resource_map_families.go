package dataplane

import "github.com/korex-labs/kview/v5/internal/kube/dto"

type resourceMapFamilyState struct {
	declared     bool
	coverage     dto.ResourceRelationshipCoverage
	completeness dto.ResourceRelationshipCompleteness
	reasons      map[string]struct{}
}

func indexedResourceMapFamilies() []dto.ResourceRelationshipFamily {
	return []dto.ResourceRelationshipFamily{
		dto.ResourceRelationshipFamilyObjectReference,
		dto.ResourceRelationshipFamilyKindDefinition,
		dto.ResourceRelationshipFamilySelector,
		dto.ResourceRelationshipFamilyLabels,
	}
}

func isExplicitResourceMapFamily(family dto.ResourceRelationshipFamily) bool {
	return family == dto.ResourceRelationshipFamilyObjectReference || family == dto.ResourceRelationshipFamilyKindDefinition
}

func isIndexedResourceMapFamily(family dto.ResourceRelationshipFamily) bool {
	return isExplicitResourceMapFamily(family) || family == dto.ResourceRelationshipFamilySelector || family == dto.ResourceRelationshipFamilyLabels
}

func fullCompleteRelationshipCoverage(coverage dto.ResourceRelationshipCoverageDTO) bool {
	return coverage.Coverage == dto.ResourceRelationshipCoverageFull && coverage.Completeness == dto.ResourceRelationshipCompletenessComplete
}

func (c *resourceMapCollector) family(family dto.ResourceRelationshipFamily) *resourceMapFamilyState {
	if c.families == nil {
		c.families = make(map[dto.ResourceRelationshipFamily]*resourceMapFamilyState)
	}
	state := c.families[family]
	if state == nil {
		state = &resourceMapFamilyState{coverage: dto.ResourceRelationshipCoverageUnknown, completeness: dto.ResourceRelationshipCompletenessUnknown, reasons: make(map[string]struct{})}
		c.families[family] = state
	}
	return state
}

func (c *resourceMapCollector) observeFamily(family dto.ResourceRelationshipFamily, coverage dto.ResourceRelationshipCoverageDTO, reason string) {
	state := c.family(family)
	if !state.declared {
		state.declared = true
		state.coverage = coverage.Coverage
		state.completeness = coverage.Completeness
	} else {
		state.coverage = worstRelationshipCoverage(state.coverage, coverage.Coverage)
		state.completeness = worstRelationshipCompleteness(state.completeness, coverage.Completeness)
	}
	if !fullCompleteRelationshipCoverage(coverage) && reason != "" {
		state.reasons[reason] = struct{}{}
	}
}

func (c *resourceMapCollector) degradeFamily(family dto.ResourceRelationshipFamily, reason string) {
	state := c.family(family)
	if !state.declared {
		state.declared = true
		state.coverage = dto.ResourceRelationshipCoveragePartial
		state.completeness = dto.ResourceRelationshipCompletenessPartial
	} else {
		state.coverage = worstRelationshipCoverage(state.coverage, dto.ResourceRelationshipCoveragePartial)
		state.completeness = worstRelationshipCompleteness(state.completeness, dto.ResourceRelationshipCompletenessPartial)
	}
	state.reasons[reason] = struct{}{}
}

func worstRelationshipCoverage(a, b dto.ResourceRelationshipCoverage) dto.ResourceRelationshipCoverage {
	if a == dto.ResourceRelationshipCoverageUnknown || b == dto.ResourceRelationshipCoverageUnknown {
		return dto.ResourceRelationshipCoverageUnknown
	}
	if a == dto.ResourceRelationshipCoveragePartial || b == dto.ResourceRelationshipCoveragePartial {
		return dto.ResourceRelationshipCoveragePartial
	}
	return dto.ResourceRelationshipCoverageFull
}

func worstRelationshipCompleteness(a, b dto.ResourceRelationshipCompleteness) dto.ResourceRelationshipCompleteness {
	if a == dto.ResourceRelationshipCompletenessUnknown || b == dto.ResourceRelationshipCompletenessUnknown {
		return dto.ResourceRelationshipCompletenessUnknown
	}
	if a == dto.ResourceRelationshipCompletenessPartial || b == dto.ResourceRelationshipCompletenessPartial {
		return dto.ResourceRelationshipCompletenessPartial
	}
	return dto.ResourceRelationshipCompletenessComplete
}

func (c *resourceMapCollector) degradeDeclaredExplicitFamilies(record *resourceMapRecord, reason string) {
	for family := range record.validEnvelopeFamily {
		c.degradeFamily(family, reason)
	}
}

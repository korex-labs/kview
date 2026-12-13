package dataplane

import (
	"reflect"
	"time"
)

func (m *manager) Policy() DataplanePolicy {
	return m.PolicyBundle().Global
}

func (m *manager) PolicyBundle() DataplanePolicyBundle {
	m.policyMu.RLock()
	bundle := CloneDataplanePolicyBundle(m.bundle)
	m.policyMu.RUnlock()
	return ValidateDataplanePolicyBundle(bundle)
}

func (m *manager) EffectivePolicy(contextName string) DataplanePolicy {
	m.policyMu.RLock()
	bundle := CloneDataplanePolicyBundle(m.bundle)
	m.policyMu.RUnlock()
	return bundle.EffectivePolicy(contextName)
}

func (m *manager) SetPolicy(policy DataplanePolicy) DataplanePolicy {
	m.policyApplyMu.Lock()
	defer m.policyApplyMu.Unlock()
	bundle := m.PolicyBundle()
	bundle.Global = policy
	return m.setPolicyBundle(bundle).Global
}

func (m *manager) SetPolicyBundle(bundle DataplanePolicyBundle) DataplanePolicyBundle {
	m.policyApplyMu.Lock()
	defer m.policyApplyMu.Unlock()
	return m.setPolicyBundle(bundle)
}

// setPolicyBundle requires policyApplyMu, including for the legacy global-only update.
func (m *manager) setPolicyBundle(bundle DataplanePolicyBundle) DataplanePolicyBundle {
	nextBundle := ValidateDataplanePolicyBundle(bundle)
	previous := m.PolicyBundle()
	if reflect.DeepEqual(previous, nextBundle) {
		return previous
	}
	next := nextBundle.Global
	// Serialize policy epochs with disk publication, including disable/re-enable
	// of one context while the underlying persistence instance stays open.
	m.snapshotHydration.mu.Lock()
	if !persistencePoliciesEqual(previous, nextBundle) {
		m.snapshotHydration.epoch++
	}
	m.policyMu.Lock()
	m.bundle = nextBundle
	m.policy = next
	m.policyMu.Unlock()
	m.snapshotHydration.mu.Unlock()
	if m.scheduler != nil {
		// Scheduler lane limits/retry policy are process-global by design:
		// slots are shared across all clusters in one manager instance, so
		// per-context background budget overrides cannot safely mutate
		// scheduler-wide settings without cross-cluster contention effects.
		m.scheduler.setMaxPerCluster(next.BackgroundBudget.MaxConcurrentPerCluster)
		m.scheduler.configureRetries(next.BackgroundBudget.TransientRetries, 100*time.Millisecond, 1500*time.Millisecond)
		m.scheduler.configureLongRun(time.Duration(next.BackgroundBudget.LongRunNoticeSec)*time.Second, newDataplaneLongRunRecorder(m.activityReg()))
	}
	if !persistencePoliciesEqual(previous, nextBundle) {
		if err := m.configurePersistence(next); err != nil {
			next.Persistence.Enabled = false
			nextBundle.Global = next
			m.policyMu.Lock()
			m.bundle = nextBundle
			m.policy = next
			m.policyMu.Unlock()
		}
	}
	m.invalidateCanonicalHistory("")
	return CloneDataplanePolicyBundle(nextBundle)
}

// Compare effective persistence only: UI/scheduler changes must not rehydrate disk caches.
func persistencePoliciesEqual(a, b DataplanePolicyBundle) bool {
	if a.Global.Persistence != b.Global.Persistence {
		return false
	}
	for name := range a.ContextOverrides {
		if a.EffectivePolicy(name).Persistence != b.EffectivePolicy(name).Persistence {
			return false
		}
	}
	for name := range b.ContextOverrides {
		if a.EffectivePolicy(name).Persistence != b.EffectivePolicy(name).Persistence {
			return false
		}
	}
	return true
}

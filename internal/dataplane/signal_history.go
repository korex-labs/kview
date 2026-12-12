package dataplane

import (
	"maps"
	"sort"
	"strings"
	"sync"
	"time"
)

type SignalHistoryRecord struct {
	FirstSeenAt  int64   `json:"firstSeenAt"`
	LastSeenAt   int64   `json:"lastSeenAt"`
	SeenCount    uint64  `json:"seenCount,omitempty"`
	ObservedDays []int64 `json:"observedDays,omitempty"`
}

type SignalAcknowledgementRecord struct {
	AcknowledgedAt int64  `json:"acknowledgedAt"`
	AcknowledgedBy string `json:"acknowledgedBy,omitempty"`
	Comment        string `json:"comment,omitempty"`
	UpdatedAt      int64  `json:"updatedAt"`
}

type SignalAcknowledgementRequest struct {
	HistoryKey string `json:"historyKey"`
	Comment    string `json:"comment,omitempty"`
}

type SignalAcknowledgementImportResult struct {
	Imported int `json:"imported"`
	Skipped  int `json:"skipped"`
	Replaced int `json:"replaced"`
}

type SignalHistoryImportResult struct {
	Imported int `json:"imported"`
	Skipped  int `json:"skipped"`
	Replaced int `json:"replaced"`
}

func (m *manager) lockSignalHistory(cluster string) func() {
	m.signalHistoryPruneMu.RLock()
	m.signalHistoryOpsMu.Lock()
	if m.signalHistoryOps == nil {
		m.signalHistoryOps = make(map[string]*sync.Mutex)
	}
	lock := m.signalHistoryOps[cluster]
	if lock == nil {
		lock = &sync.Mutex{}
		m.signalHistoryOps[cluster] = lock
	}
	m.signalHistoryOpsMu.Unlock()
	lock.Lock()
	return func() {
		lock.Unlock()
		m.signalHistoryPruneMu.RUnlock()
	}
}

// The caller holds lockSignalHistory. Stage lazy loads and expiry too: a
// failed mutation must not install an empty map or prune a loaded mirror.
func liveSignalRecords[T any](records map[string]T, maxAge time.Duration, expired func(T, time.Time, time.Duration) bool) map[string]T {
	if records == nil {
		return make(map[string]T)
	}
	if maxAge > 0 {
		now := time.Now().UTC()
		for _, rec := range records {
			if expired(rec, now, maxAge) {
				records = maps.Clone(records)
				maps.DeleteFunc(records, func(_ string, r T) bool { return expired(r, now, maxAge) })
				break
			}
		}
	}
	return records
}

func (m *manager) loadSignalHistoryLocked(cluster string, sp snapshotPersistence) (map[string]SignalHistoryRecord, error) {
	m.signalHistoryMu.RLock()
	records := m.signalHistory[cluster]
	m.signalHistoryMu.RUnlock()
	var maxAge time.Duration
	if sp != nil {
		maxAge = m.EffectivePolicy(cluster).PersistenceMaxAge()
		if records == nil {
			var err error
			records, err = sp.LoadSignalHistory(cluster)
			if err != nil {
				return nil, err
			}
		}
	}
	return liveSignalRecords(records, maxAge, signalHistoryExpired), nil
}

func (m *manager) publishSignalHistoryLocked(cluster string, records map[string]SignalHistoryRecord) {
	m.signalHistoryMu.Lock()
	defer m.signalHistoryMu.Unlock()
	if m.signalHistory == nil {
		m.signalHistory = make(map[string]map[string]SignalHistoryRecord)
	}
	m.signalHistory[cluster] = records
}

func (m *manager) ensureSignalHistory(cluster string) {
	if cluster == "" {
		return
	}
	defer m.lockSignalHistory(cluster)()
	if records, err := m.loadSignalHistoryLocked(cluster, m.currentPersistence()); err == nil {
		m.publishSignalHistoryLocked(cluster, records)
	}
}

func (m *manager) loadSignalAcknowledgementsLocked(cluster string, sp snapshotPersistence) (map[string]SignalAcknowledgementRecord, error) {
	m.signalAckMu.RLock()
	records := m.signalAck[cluster]
	m.signalAckMu.RUnlock()
	var maxAge time.Duration
	if sp != nil {
		maxAge = m.EffectivePolicy(cluster).PersistenceMaxAge()
		if records == nil {
			var err error
			records, err = sp.LoadSignalAcknowledgements(cluster)
			if err != nil {
				return nil, err
			}
		}
	}
	return liveSignalRecords(records, maxAge, signalAcknowledgementExpired), nil
}

func (m *manager) publishSignalAcknowledgementsLocked(cluster string, records map[string]SignalAcknowledgementRecord) {
	m.signalAckMu.Lock()
	defer m.signalAckMu.Unlock()
	if m.signalAck == nil {
		m.signalAck = make(map[string]map[string]SignalAcknowledgementRecord)
	}
	m.signalAck[cluster] = records
}

func (m *manager) ensureSignalAcknowledgements(cluster string) {
	if cluster == "" {
		return
	}
	defer m.lockSignalHistory(cluster)()
	if records, err := m.loadSignalAcknowledgementsLocked(cluster, m.currentPersistence()); err == nil {
		m.publishSignalAcknowledgementsLocked(cluster, records)
	}
}

func (m *manager) attachSignalHistory(clusterName string, observedAt time.Time, items ...ClusterDashboardSignal) []ClusterDashboardSignal {
	if len(items) == 0 || clusterName == "" {
		return items
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	clusterHistory, historyErr := m.loadSignalHistoryLocked(clusterName, sp)
	clusterAck, ackErr := m.loadSignalAcknowledgementsLocked(clusterName, sp)
	if ackErr == nil {
		m.publishSignalAcknowledgementsLocked(clusterName, clusterAck)
	}
	observedUnix := observedAt.UTC().Unix()
	changed := map[string]SignalHistoryRecord{}
	for i := range items {
		key := signalHistoryIdentity(items[i])
		if key == "" {
			continue
		}
		items[i].HistoryKey = key
		if historyErr != nil {
			continue
		}
		rec, ok := changed[key]
		if !ok {
			rec = clusterHistory[key]
		}
		if rec.FirstSeenAt <= 0 {
			rec.FirstSeenAt = observedUnix
		}
		rec.ObservedDays = updateSignalObservedDays(rec, observedUnix)
		if observedUnix > rec.LastSeenAt {
			rec.LastSeenAt = observedUnix
		}
		rec.SeenCount++
		observedDays7d := countSignalObservedDays(rec.ObservedDays, rec.LastSeenAt, 7)
		observedDays30d := countSignalObservedDays(rec.ObservedDays, rec.LastSeenAt, 30)
		changed[key] = rec
		items[i].FirstSeenAt = rec.FirstSeenAt
		items[i].LastSeenAt = rec.LastSeenAt
		items[i].ObservedDays7d = observedDays7d
		items[i].ObservedDays30d = observedDays30d
		items[i].Recurring = observedDays7d >= 2
	}
	for i := range items {
		if ack, ok := clusterAck[items[i].HistoryKey]; ok && ack.AcknowledgedAt > 0 {
			items[i].Acknowledged = true
			items[i].AcknowledgedAt = ack.AcknowledgedAt
			items[i].AckComment = ack.Comment
		}
	}
	if historyErr == nil && (sp == nil || len(changed) == 0 || sp.UpsertSignalHistory(clusterName, changed) == nil) {
		maps.Copy(clusterHistory, changed)
		m.publishSignalHistoryLocked(clusterName, clusterHistory)
	}
	return items
}

const signalObservedDayRetention = 30

func signalObservedDay(unix int64) int64 {
	if unix <= 0 {
		return 0
	}
	return time.Unix(unix, 0).UTC().Truncate(24 * time.Hour).Unix()
}

func updateSignalObservedDays(rec SignalHistoryRecord, observedUnix int64) []int64 {
	latestUnix := observedUnix
	if rec.LastSeenAt > latestUnix {
		latestUnix = rec.LastSeenAt
	}
	latestDay := signalObservedDay(latestUnix)
	observedDay := signalObservedDay(observedUnix)
	if latestDay <= 0 || observedDay <= 0 {
		return nil
	}
	cutoff := latestDay - int64(signalObservedDayRetention-1)*int64(24*time.Hour/time.Second)
	candidates := make([]int64, 0, len(rec.ObservedDays)+3)
	candidates = append(candidates, rec.ObservedDays...)
	candidates = append(candidates, signalObservedDay(rec.FirstSeenAt), signalObservedDay(rec.LastSeenAt), observedDay)
	sort.Slice(candidates, func(i, j int) bool { return candidates[i] < candidates[j] })
	out := make([]int64, 0, len(candidates))
	for _, day := range candidates {
		if day < cutoff || day > latestDay {
			continue
		}
		if len(out) > 0 && out[len(out)-1] == day {
			continue
		}
		out = append(out, day)
	}
	return out
}

func countSignalObservedDays(days []int64, observedUnix int64, windowDays int) int {
	if windowDays <= 0 {
		return 0
	}
	observedDay := signalObservedDay(observedUnix)
	if observedDay <= 0 {
		return 0
	}
	cutoff := observedDay - int64(windowDays-1)*int64(24*time.Hour/time.Second)
	count := 0
	for _, day := range days {
		if day >= cutoff && day <= observedDay {
			count++
		}
	}
	return count
}

func (m *manager) AcknowledgeSignal(clusterName string, req SignalAcknowledgementRequest) (SignalAcknowledgementRecord, error) {
	key := strings.TrimSpace(req.HistoryKey)
	if clusterName == "" || key == "" {
		return SignalAcknowledgementRecord{}, nil
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalAcknowledgementsLocked(clusterName, sp)
	if err != nil {
		return SignalAcknowledgementRecord{}, err
	}
	now := time.Now().UTC().Unix()
	comment := strings.TrimSpace(req.Comment)
	rec := SignalAcknowledgementRecord{
		AcknowledgedAt: now,
		Comment:        comment,
		UpdatedAt:      now,
	}
	if existing := current[key]; existing.AcknowledgedAt > 0 {
		rec.AcknowledgedAt = existing.AcknowledgedAt
	}
	if sp != nil {
		if err := sp.UpsertSignalAcknowledgement(clusterName, key, rec); err != nil {
			return SignalAcknowledgementRecord{}, err
		}
	}
	current[key] = rec
	m.publishSignalAcknowledgementsLocked(clusterName, current)
	return rec, nil
}

func (m *manager) UnacknowledgeSignal(clusterName, historyKey string) error {
	key := strings.TrimSpace(historyKey)
	if clusterName == "" || key == "" {
		return nil
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalAcknowledgementsLocked(clusterName, sp)
	if err != nil {
		return err
	}
	if sp != nil {
		if err := sp.DeleteSignalAcknowledgement(clusterName, key); err != nil {
			return err
		}
	}
	delete(current, key)
	m.publishSignalAcknowledgementsLocked(clusterName, current)
	return nil
}

func mergeSignalRecords[T any](current, cleaned map[string]T, strategy string) (next map[string]T, imported, skipped, replaced int) {
	if strategy == "replaceSections" {
		return cleaned, len(cleaned), 0, len(current)
	}
	next = maps.Clone(current)
	for key, rec := range cleaned {
		if _, exists := current[key]; exists {
			if strategy == "keepMine" {
				skipped++
				continue
			}
			replaced++
		}
		next[key] = rec
		imported++
	}
	return next, imported, skipped, replaced
}

func (m *manager) ExportSignalAcknowledgements(clusterName string) map[string]SignalAcknowledgementRecord {
	if clusterName == "" {
		return map[string]SignalAcknowledgementRecord{}
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalAcknowledgementsLocked(clusterName, sp)
	if err != nil {
		return map[string]SignalAcknowledgementRecord{}
	}
	m.publishSignalAcknowledgementsLocked(clusterName, current)
	out := map[string]SignalAcknowledgementRecord{}
	for key, rec := range current {
		if strings.TrimSpace(key) == "" || rec.AcknowledgedAt <= 0 {
			continue
		}
		out[key] = rec
	}
	return out
}

func (m *manager) ImportSignalAcknowledgements(clusterName string, incoming map[string]SignalAcknowledgementRecord, strategy string) (SignalAcknowledgementImportResult, error) {
	var result SignalAcknowledgementImportResult
	if clusterName == "" {
		return result, nil
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalAcknowledgementsLocked(clusterName, sp)
	if err != nil {
		return result, err
	}
	cleaned := map[string]SignalAcknowledgementRecord{}
	for key, rec := range incoming {
		key = strings.TrimSpace(key)
		if key == "" || rec.AcknowledgedAt <= 0 {
			continue
		}
		rec.Comment = strings.TrimSpace(rec.Comment)
		rec.AcknowledgedBy = strings.TrimSpace(rec.AcknowledgedBy)
		if rec.UpdatedAt <= 0 {
			rec.UpdatedAt = rec.AcknowledgedAt
		}
		cleaned[key] = rec
	}
	var next map[string]SignalAcknowledgementRecord
	next, result.Imported, result.Skipped, result.Replaced = mergeSignalRecords(current, cleaned, strategy)
	if sp != nil {
		if err := sp.ReplaceSignalAcknowledgements(clusterName, next); err != nil {
			return SignalAcknowledgementImportResult{}, err
		}
	}
	m.publishSignalAcknowledgementsLocked(clusterName, next)
	return result, nil
}

func (m *manager) ExportSignalHistory(clusterName string) map[string]SignalHistoryRecord {
	if clusterName == "" {
		return map[string]SignalHistoryRecord{}
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalHistoryLocked(clusterName, sp)
	if err != nil {
		return map[string]SignalHistoryRecord{}
	}
	m.publishSignalHistoryLocked(clusterName, current)
	out := map[string]SignalHistoryRecord{}
	for key, rec := range current {
		if strings.TrimSpace(key) == "" || rec.LastSeenAt <= 0 {
			continue
		}
		rec.ObservedDays = append([]int64(nil), rec.ObservedDays...)
		out[key] = rec
	}
	return out
}

func normalizeImportedSignalHistory(rec SignalHistoryRecord) (SignalHistoryRecord, bool) {
	if rec.FirstSeenAt <= 0 || rec.LastSeenAt <= 0 || rec.LastSeenAt < rec.FirstSeenAt {
		return SignalHistoryRecord{}, false
	}
	latestDay := signalObservedDay(rec.LastSeenAt)
	filteredDays := make([]int64, 0, len(rec.ObservedDays))
	for _, day := range rec.ObservedDays {
		day = signalObservedDay(day)
		if day > 0 && day <= latestDay {
			filteredDays = append(filteredDays, day)
		}
	}
	rec.ObservedDays = filteredDays
	rec.ObservedDays = updateSignalObservedDays(rec, rec.LastSeenAt)
	if len(rec.ObservedDays) == 0 {
		return SignalHistoryRecord{}, false
	}
	if rec.SeenCount == 0 {
		rec.SeenCount = uint64(len(rec.ObservedDays))
	}
	return rec, true
}

func (m *manager) ImportSignalHistory(clusterName string, incoming map[string]SignalHistoryRecord, strategy string) (SignalHistoryImportResult, error) {
	var result SignalHistoryImportResult
	if clusterName == "" {
		return result, nil
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalHistoryLocked(clusterName, sp)
	if err != nil {
		return result, err
	}
	cleaned := map[string]SignalHistoryRecord{}
	for key, rec := range incoming {
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		if normalized, ok := normalizeImportedSignalHistory(rec); ok {
			cleaned[key] = normalized
		}
	}
	var next map[string]SignalHistoryRecord
	next, result.Imported, result.Skipped, result.Replaced = mergeSignalRecords(current, cleaned, strategy)
	if sp != nil {
		if err := sp.ReplaceSignalHistory(clusterName, next); err != nil {
			return SignalHistoryImportResult{}, err
		}
	}
	m.publishSignalHistoryLocked(clusterName, next)
	return result, nil
}

func (m *manager) ResetSignalHistory(clusterName, historyKey string) (int, error) {
	if clusterName == "" {
		return 0, nil
	}
	defer m.lockSignalHistory(clusterName)()
	sp := m.currentPersistence()
	current, err := m.loadSignalHistoryLocked(clusterName, sp)
	if err != nil {
		return 0, err
	}
	key := strings.TrimSpace(historyKey)
	if key != "" {
		if sp != nil {
			if err := sp.DeleteSignalHistory(clusterName, key); err != nil {
				return 0, err
			}
		}
		before := len(current)
		delete(current, key)
		m.publishSignalHistoryLocked(clusterName, current)
		return before - len(current), nil
	}
	if sp != nil {
		if err := sp.ReplaceSignalHistory(clusterName, nil); err != nil {
			return 0, err
		}
	}
	m.publishSignalHistoryLocked(clusterName, map[string]SignalHistoryRecord{})
	return len(current), nil
}

func signalHistoryIdentity(item ClusterDashboardSignal) string {
	if trimmed := strings.TrimSpace(item.HistoryKey); trimmed != "" {
		return trimmed
	}
	parts := []string{
		strings.TrimSpace(item.SignalType),
		strings.TrimSpace(item.Scope),
		strings.TrimSpace(item.ScopeLocation),
		strings.TrimSpace(signalIdentityKind(item)),
		strings.TrimSpace(signalIdentityName(item)),
	}
	filtered := parts[:0]
	for _, part := range parts {
		if part != "" {
			filtered = append(filtered, part)
		}
	}
	return strings.Join(filtered, "|")
}

func signalIdentityKind(item ClusterDashboardSignal) string {
	if item.ResourceKind != "" {
		return item.ResourceKind
	}
	return item.Kind
}

func signalIdentityName(item ClusterDashboardSignal) string {
	if item.ResourceName != "" {
		return item.ResourceName
	}
	if item.Name != "" {
		return item.Name
	}
	return item.Namespace
}

func sortDashboardSignalsForItems(items []ClusterDashboardSignal, sortBy string) {
	sortBy = strings.TrimSpace(sortBy)
	if sortBy == "" || sortBy == "priority" || len(items) <= 1 {
		return
	}
	sort.Slice(items, func(i, j int) bool {
		switch sortBy {
		case "discovered_desc":
			if items[i].FirstSeenAt != items[j].FirstSeenAt {
				return items[i].FirstSeenAt > items[j].FirstSeenAt
			}
		case "discovered_asc":
			if items[i].FirstSeenAt != items[j].FirstSeenAt {
				return items[i].FirstSeenAt < items[j].FirstSeenAt
			}
		case "last_seen_desc":
			if items[i].LastSeenAt != items[j].LastSeenAt {
				return items[i].LastSeenAt > items[j].LastSeenAt
			}
		case "last_seen_asc":
			if items[i].LastSeenAt != items[j].LastSeenAt {
				return items[i].LastSeenAt < items[j].LastSeenAt
			}
		default:
			return dashboardSignalLess(items[i], items[j])
		}
		return dashboardSignalLess(items[i], items[j])
	})
}

func dashboardSignalLess(a, b ClusterDashboardSignal) bool {
	if sa, sb := dashboardSignalSeverityPriority(a.Severity), dashboardSignalSeverityPriority(b.Severity); sa != sb {
		return sa < sb
	}
	if pa, pb := dashboardSignalPriority(a), dashboardSignalPriority(b); pa != pb {
		return pa < pb
	}
	if ka, kb := dashboardSignalKindPriority(a.Kind), dashboardSignalKindPriority(b.Kind); ka != kb {
		return ka < kb
	}
	if a.Score != b.Score {
		return a.Score > b.Score
	}
	if a.Namespace != b.Namespace {
		return a.Namespace < b.Namespace
	}
	if a.Kind != b.Kind {
		return a.Kind < b.Kind
	}
	return a.Name < b.Name
}

package dataplane

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

func TestCanonicalEndpointEvidenceAndGroupedImpact(t *testing.T) {
	const ns = "space-000"
	m, p, at := canonicalFixture(t, 0, 0, 0, 1)
	meta := p.snapshotMetaHot(at)
	svcs := []dto.ServiceListItemDTO{}
	for _, name := range []string{"empty", "unready", "mixed", "unknown", "denied", "external"} {
		svc := dto.ServiceListItemDTO{Name: name, Namespace: ns, Type: "ClusterIP", EndpointCoverage: "complete", PortsObserved: true, Ports: []dto.ServicePortDTO{{Name: "http", Port: 80}}, Selector: map[string]string{"app": name}}
		switch name {
		case "unready":
			svc.EndpointsNotReady = 2
		case "mixed":
			svc.EndpointsReady, svc.EndpointsNotReady = 1, 2
		case "unknown", "denied":
			svc.EndpointCoverage = name
		case "external":
			svc.Type = "ExternalName"
		}
		svcs = append(svcs, svc)
	}
	setNamespacedSnapshot(&p.svcsStore, ns, ServicesSnapshot{Meta: meta, Items: svcs})
	setNamespacedSnapshot(&p.podsStore, ns, PodsSnapshot{Meta: meta})
	mixed := EnrichServiceListItemsForAPI(svcs)[2]
	if !mixed.NeedsAttention || mixed.EndpointsReady != 1 || mixed.EndpointsNotReady != 2 {
		t.Fatal("mixed list evidence lost", mixed)
	}
	var ings []dto.IngressListItemDTO
	for i := 7; i >= 0; i-- {
		ing := dto.IngressListItemDTO{Name: fmt.Sprintf("edge-%d", i), Namespace: ns, Addresses: []string{"192.0.2.1"}, Hosts: []string{"example.test"}, BackendsObserved: true}
		for _, name := range []string{"unready", "mixed", "unknown", "denied", "external"} {
			ing.Backends = append(ing.Backends, dto.IngressBackendReferenceDTO{ServiceName: name, ServicePort: "http", Host: "example.test", Path: "/" + name})
		}
		if i == 0 {
			ing.Backends = append(ing.Backends, dto.IngressBackendReferenceDTO{ServiceName: "unready", ServicePort: "80", Default: true}, dto.IngressBackendReferenceDTO{ServiceName: "unready", ServicePort: "invalid", Path: "/bad-port"}, dto.IngressBackendReferenceDTO{ServiceName: "absent", ServicePort: "80", Path: "/missing"})
		}
		ings = append(ings, ing)
	}
	capture := func() []ClusterDashboardSignal {
		setNamespacedSnapshot(&p.ingStore, ns, IngressesSnapshot{Meta: meta, Items: ings})
		return m.canonicalDashboardSignals(p, NamespaceSnapshot{}, nil, NodesSnapshot{}, at).items
	}
	var evidence, historyKey string
	for i := 0; i < 2; i++ {
		items := capture()
		if len(items) != 4 {
			t.Fatalf("expected two Service causes and independent missing port/Service, got %+v", items)
		}
		counts := map[string]int{}
		for _, s := range items {
			counts[s.SignalType]++
			switch s.SignalType {
			case "service_no_matching_cached_pods":
				if s.Name != "empty" || !strings.Contains(s.Reason, "no observed endpoint addresses") || !strings.Contains(s.Reason, "no observed Pods") {
					t.Fatal(s)
				}
			case "service_no_ready_endpoints":
				if s.Name != "unready" || !strings.Contains(s.Reason, "none are ready") || !strings.Contains(s.ActualData, "9 affected routes (showing 5)") || !strings.Contains(s.ActualData, "edge-0 default backend (port 80)") || !strings.Contains(s.ActualData, "edge-0 example.test/unready (port http)") || strings.Contains(s.ActualData, "edge-7") {
					t.Fatal(s)
				}
				if i == 1 && (s.ActualData != evidence || s.HistoryKey != historyKey) {
					t.Fatalf("unstable sample or identity: %+v", s)
				}
				evidence, historyKey = s.ActualData, s.HistoryKey
			}
		}
		for _, typ := range []string{"service_no_matching_cached_pods", "service_no_ready_endpoints", "ingress_backend_port_missing", "ingress_backend_service_missing"} {
			if counts[typ] != 1 {
				t.Fatal(counts)
			}
		}
		slices.Reverse(ings)
	}
	drill := func(kind, name string) ResourceSignalsResult {
		r, err := m.ResourceSignals(context.Background(), "contextA", "namespace", ns, kind, name)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	if s := drill("Ingress", "edge-7").Signals; len(s) != 1 || s[0].HistoryKey != historyKey {
		t.Fatalf("off-sample drilldown: %+v", s)
	}
	if s := drill("Service", "mixed").Signals; len(s) != 0 {
		t.Fatalf("mixed endpoints resurrected via fallback: %+v", s)
	}
	bundle := m.PolicyBundle()
	if bundle.Global.Signals.Overrides == nil {
		bundle.Global.Signals.Overrides = map[string]SignalOverride{}
	}
	off := false
	bundle.Global.Signals.Overrides["service_no_ready_endpoints"] = SignalOverride{Enabled: &off}
	m.SetPolicyBundle(bundle)
	fallback := dashboardSignalsOfType(capture(), "ingress_backend_no_ready_endpoints")
	if len(fallback) != 1 || fallback[0].ResourceKind != "Service" || fallback[0].ResourceName != "unready" || !strings.Contains(fallback[0].ActualData, "9 affected routes") {
		t.Fatalf("independent Ingress policy lost: %+v", fallback)
	}
	bundle.Global.Signals.Overrides["ingress_backend_no_ready_endpoints"] = SignalOverride{Enabled: &off}
	m.SetPolicyBundle(bundle)
	if s := drill("Ingress", "edge-7").Signals; len(s) != 0 {
		t.Fatalf("disabled impact resurrected: %+v", s)
	}
}

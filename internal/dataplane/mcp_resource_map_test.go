package dataplane

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"testing"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

func TestMCPResourceMapResidentIdentity(t *testing.T) {
	ctx := context.Background()
	p := &clusterPlane{name: "east", persistence: func() snapshotPersistence { panic("unexpected persistence") }}
	m := &manager{planes: map[string]*clusterPlane{"east": p}}
	pod := resourceMapIdentity("", "v1", "pods", "Pod", "team", "app", "private-uid")
	rs := resourceMapIdentity("apps", "v1", "replicasets", "ReplicaSet", "team", "rollout", "private-rs")
	secret := resourceMapIdentity("", "v1", "secrets", "Secret", "team", "private-secret", "private-key")
	setNamespacedSnapshot(&p.rsStore, "team", ReplicaSetsSnapshot{
		Meta: resourceMapMeta(), Relationships: []dto.ResourceRelationshipRecord{testResourceMapRecord(rs)},
	})
	setNamespacedSnapshot(&p.secsStore, "team", SecretsSnapshot{
		Meta: resourceMapMeta(), Relationships: []dto.ResourceRelationshipRecord{testResourceMapRecord(secret)},
	})
	seed := func(roots ...dto.ResourceIdentityDTO) {
		snap := PodsSnapshot{Meta: resourceMapMeta(), Items: []dto.PodListItemDTO{{
			Namespace: pod.Namespace, Name: pod.Name, UID: pod.UID, Restarts: 1000, Phase: "private text",
		}}}
		for _, root := range roots {
			snap.Relationships = append(snap.Relationships, testResourceMapRecord(root,
				dto.ResourceOwnerReferenceDTO{APIVersion: "apps/v1", Kind: rs.Kind, Name: rs.Name, UID: rs.UID},
				dto.ResourceOwnerReferenceDTO{APIVersion: "v1", Kind: secret.Kind, Name: secret.Name, UID: secret.UID}))
		}
		setNamespacedSnapshot(&p.podsStore, "team", snap)
	}
	seed(pod)
	rows, _, err := m.MCPSignals(ctx, "east", "team")
	if err != nil || len(rows) != 1 {
		t.Fatal("expected one synthetic signal")
	}
	id := rows[0].ID
	got, err := m.MCPResourceMap(ctx, "east", "team", id)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := json.Marshal(got)
	const want = `{"kind":"Pod","name":"app","freshness":"stale","partial":true,"relations":[{"kind":"ReplicaSet","name":"rollout","type":"owner","direction":"parent","confidence":"exact"}]}`
	if err != nil || string(wire) != want {
		t.Fatal("unexpected projection or private fields on the wire")
	}
	deny := func(name, ns, key string) {
		t.Helper()
		if result, err := m.MCPResourceMap(ctx, name, ns, key); err == nil || !reflect.DeepEqual(result, MCPMap{}) {
			t.Fatal("released map without an exact signal root")
		}
	}
	deny("missing", "team", id)
	deny("east", "other", id)
	deny("east", "team", "wrong")
	if len(m.planes) != 1 {
		t.Fatal("created a plane")
	}
	// Keep the signal row unchanged; only the authoritative graph identity moves.
	replacement := pod
	replacement.UID = "replacement"
	seed(replacement)
	deny("east", "team", id)
	seed(pod, replacement)
	deny("east", "team", id)
	alias := pod
	alias.Group = "custom.example"
	seed(alias)
	deny("east", "team", id)
	seed()
	deny("east", "team", id)
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := m.MCPResourceMap(canceled, "east", "team", id); !errors.Is(err, context.Canceled) {
		t.Fatal("ignored cancellation")
	}
}

func TestMCPResourceMapProjectionBounds(t *testing.T) {
	root := resourceMapIdentity("", "v1", "pods", "Pod", "team", "app", "uid")
	graph := ResourceMapResponse{
		Target:   ResourceMapTarget{ID: "root", Identity: root},
		Coverage: ResourceMapCoverage{Coverage: dto.ResourceRelationshipCoverageFull, Completeness: dto.ResourceRelationshipCompletenessComplete},
	}
	add := func(id dto.ResourceIdentityDTO, depth int, from string, confidence ResourceMapEdgeConfidence, resolved bool) {
		key := fmt.Sprint(len(graph.Nodes))
		graph.Nodes = append(graph.Nodes, ResourceMapNode{ID: key, Depth: depth, Identity: id, Availability: ResourceMapAvailabilityPresent})
		graph.Edges = append(graph.Edges, ResourceMapEdge{From: from, To: key, Type: ResourceMapEdgeOwner, Confidence: confidence, Resolved: resolved})
	}
	const exact = ResourceMapEdgeConfidenceExact
	child := resourceMapIdentity("batch", "v1", "jobs", "Job", "team", "worker", "private")
	for _, hidden := range []dto.ResourceIdentityDTO{
		resourceMapIdentity("batch", "v1", "jobs", "Job", "other", "foreign", "a"),
		resourceMapIdentity("batch", "v1", "jobs", "Job", "", "cluster", "b"),
		resourceMapIdentity("custom.example", "v1", "jobs", "Job", "team", "alias", "c"),
		resourceMapIdentity("batch", "v1", "jobs", "Job", "team", "raw text", "d"),
		resourceMapIdentity("batch", "v1", "jobs", "Job", "team", "unknown", ""),
		resourceMapIdentity("", "v1", "secrets", "Secret", "team", "hidden", "e"),
	} {
		add(hidden, 1, "root", exact, true)
	}
	add(child, 2, "root", exact, true)
	add(child, 1, "unrelated", exact, true)
	add(child, 1, "root", ResourceMapEdgeConfidenceHigh, true)
	add(child, 1, "root", exact, false)
	if result := projectMCPMap(graph, "unknown"); len(result.Relations) != 0 {
		t.Fatal("exposed unconfirmed or out-of-scope relation")
	}
	graph.Edges = nil
	for i := 0; i <= mcpMapRelationLimit; i++ {
		child.Name = fmt.Sprintf("worker-%d", i)
		child.UID = fmt.Sprintf("uid-%d", i)
		add(child, 1, "root", exact, true)
		graph.Edges = append(graph.Edges, graph.Edges[len(graph.Edges)-1])
		if i == mcpMapRelationLimit-1 {
			if result := projectMCPMap(graph, "hot"); result.Partial || len(result.Relations) != mcpMapRelationLimit {
				t.Fatal("duplicate evidence consumed the output budget")
			}
		}
	}
	result := projectMCPMap(graph, "hot")
	if !result.Partial || len(result.Relations) != mcpMapRelationLimit || result.Relations[0].Direction != ResourceMapDirectionChild {
		t.Fatal("incorrect cap, partial state or direction")
	}
}

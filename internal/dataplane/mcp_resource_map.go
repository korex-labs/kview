package dataplane

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"k8s.io/apimachinery/pkg/util/validation"
)

const mcpMapRelationLimit = 16

var errMCPMapUnavailable = errors.New("signal resource map unavailable")

// MCPMap describes one signal resource. Freshness describes its signal snapshot,
// not the aggregate of unrelated caches consulted by Resource Map.
type MCPMap struct {
	Kind      string           `json:"kind"`
	Name      string           `json:"name"`
	Freshness string           `json:"freshness"`
	Partial   bool             `json:"partial"`
	Relations []MCPMapRelation `json:"relations"`
}

type MCPMapRelation struct {
	Kind       string                    `json:"kind"`
	Name       string                    `json:"name"`
	Type       ResourceMapEdgeType       `json:"type"`
	Direction  ResourceMapDirection      `json:"direction"`
	Confidence ResourceMapEdgeConfidence `json:"confidence"`
}

// Match canonical built-ins, not just Kind: graph navigation can fall back to
// a compatible identity from a different API group.
func mcpMapTarget(kind, ns, name string) (dto.ResourceIdentityDTO, bool) {
	target := dto.ResourceIdentityDTO{Version: "v1", Kind: kind, Scope: dto.ResourceScopeNamespaced, Namespace: ns, Name: name}
	switch kind {
	case "Pod", "Service":
	case "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet":
		target.Group = "apps"
	case "Job", "CronJob":
		target.Group = "batch"
	default:
		return dto.ResourceIdentityDTO{}, false
	}
	target.Resource = strings.ToLower(kind) + "s"
	return target, true
}

func (m *manager) MCPResourceMap(ctx context.Context, name, ns, signalID string) (MCPMap, error) {
	signals, _, err := m.MCPSignals(ctx, name, ns)
	if err != nil {
		return MCPMap{}, err
	}
	for _, signal := range signals {
		if signal.ID != signalID {
			continue
		}
		target, ok := mcpMapTarget(signal.Kind, ns, signal.Name)
		if !ok {
			return MCPMap{}, errMCPMapUnavailable
		}
		graph, err := m.ResourceMap(name, ResourceMapRequest{Target: target, Depth: 1})
		if err := ctx.Err(); err != nil {
			return MCPMap{}, err
		}
		root := graph.Target.Identity
		if err != nil || graph.Active != name || !graph.Target.Resolved || graph.Coverage.AmbiguousTarget ||
			graph.Target.Availability != ResourceMapAvailabilityPresent || root.UID == "" || len(root.UID) > 256 ||
			canonicalNoUIDKey(root) != identityKey(target) {
			return MCPMap{}, errMCPMapUnavailable
		}
		// The two peeks are independent. Rebuild the MCPSignals key with the
		// authoritative map UID before releasing even the root or cache status.
		sum := sha256.Sum256([]byte(strings.Join([]string{name, root.Namespace, root.Kind, root.Name, root.UID, signal.Rule}, "\x00")))
		if hex.EncodeToString(sum[:]) != signalID {
			return MCPMap{}, errMCPMapUnavailable
		}
		return projectMCPMap(graph, signal.Freshness), nil
	}
	return MCPMap{}, errMCPMapUnavailable
}

func projectMCPMap(graph ResourceMapResponse, freshness string) MCPMap {
	root := graph.Target.Identity
	out := MCPMap{
		Kind: root.Kind, Name: root.Name, Freshness: freshness,
		Partial: graph.Truncated || graph.Coverage.Coverage != dto.ResourceRelationshipCoverageFull ||
			graph.Coverage.Completeness != dto.ResourceRelationshipCompletenessComplete,
		Relations: []MCPMapRelation{},
	}
	neighbors := make(map[string]dto.ResourceIdentityDTO)
	for _, node := range graph.Nodes {
		id := node.Identity
		if node.Current || node.Depth != 1 || node.Availability != ResourceMapAvailabilityPresent ||
			id.Namespace != root.Namespace || id.UID == "" || len(id.UID) > 256 || len(id.Name) > 253 || len(validation.IsDNS1123Subdomain(id.Name)) != 0 {
			continue
		}
		want, ok := mcpMapTarget(id.Kind, root.Namespace, id.Name)
		if ok && canonicalNoUIDKey(id) == identityKey(want) {
			neighbors[node.ID] = id
		}
	}
	// Resource Map orders edges deterministically. Collapse distinct evidence
	// for the same public relation before applying the smaller output cap.
	seen := make(map[MCPMapRelation]bool)
	for _, edge := range graph.Edges {
		switch edge.Type {
		case ResourceMapEdgeOwner, ResourceMapEdgeSelector, ResourceMapEdgeObjectReference:
		default:
			continue
		}
		other, direction := edge.From, ResourceMapDirectionParent
		if edge.From == graph.Target.ID {
			other, direction = edge.To, ResourceMapDirectionChild
		} else if edge.To != graph.Target.ID {
			continue
		}
		id, ok := neighbors[other]
		if !ok {
			continue
		}
		if !edge.Resolved || edge.Confidence != ResourceMapEdgeConfidenceExact {
			out.Partial = true
			continue
		}
		relation := MCPMapRelation{Kind: id.Kind, Name: id.Name, Type: edge.Type, Direction: direction, Confidence: edge.Confidence}
		if seen[relation] {
			continue
		}
		if len(out.Relations) == mcpMapRelationLimit {
			out.Partial = true
			break
		}
		seen[relation] = true
		out.Relations = append(out.Relations, relation)
	}
	return out
}

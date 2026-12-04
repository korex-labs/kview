package roles

import (
	"context"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/kube/resource/relationships"
)

func ListRoles(ctx context.Context, c *cluster.Clients, namespace string) ([]dto.RoleListItemDTO, error) {
	items, err := c.Clientset.RbacV1().Roles(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	now := time.Now()
	out := make([]dto.RoleListItemDTO, 0, len(items.Items))
	for _, role := range items.Items {
		age := int64(0)
		if !role.CreationTimestamp.IsZero() {
			age = int64(now.Sub(role.CreationTimestamp.Time).Seconds())
		}

		out = append(out, dto.RoleListItemDTO{
			ResourceRelationshipCarrier: relationships.Capture(&role, relationships.RoleDescriptor),
			Name:                        role.Name,
			UID:                         string(role.UID),
			Namespace:                   role.Namespace,
			Labels:                      role.Labels,
			Annotations:                 role.Annotations,
			RulesCount:                  len(role.Rules),
			AgeSec:                      age,
		})
	}

	return out, nil
}

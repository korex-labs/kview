package resource_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path"
	"testing"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/resource/clusterrolebindings"
	"github.com/korex-labs/kview/v5/internal/kube/resource/clusterroles"
	"github.com/korex-labs/kview/v5/internal/kube/resource/configmaps"
	"github.com/korex-labs/kview/v5/internal/kube/resource/customresourcedefinitions"
	"github.com/korex-labs/kview/v5/internal/kube/resource/ingresses"
	"github.com/korex-labs/kview/v5/internal/kube/resource/limitranges"
	"github.com/korex-labs/kview/v5/internal/kube/resource/namespaces"
	"github.com/korex-labs/kview/v5/internal/kube/resource/networkpolicies"
	"github.com/korex-labs/kview/v5/internal/kube/resource/persistentvolumeclaims"
	"github.com/korex-labs/kview/v5/internal/kube/resource/persistentvolumes"
	"github.com/korex-labs/kview/v5/internal/kube/resource/resourcequotas"
	"github.com/korex-labs/kview/v5/internal/kube/resource/rolebindings"
	"github.com/korex-labs/kview/v5/internal/kube/resource/roles"
	"github.com/korex-labs/kview/v5/internal/kube/resource/secrets"
	"github.com/korex-labs/kview/v5/internal/kube/resource/serviceaccounts"
	"github.com/korex-labs/kview/v5/internal/kube/resource/services"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

type listRows func(context.Context, *cluster.Clients, string) (any, error)

func namespacedList[T any](list func(context.Context, *cluster.Clients, string) ([]T, error)) listRows {
	return func(ctx context.Context, clients *cluster.Clients, ns string) (any, error) {
		return list(ctx, clients, ns)
	}
}

func clusterList[T any](list func(context.Context, *cluster.Clients) ([]T, error)) listRows {
	return func(ctx context.Context, clients *cluster.Clients, _ string) (any, error) { return list(ctx, clients) }
}

func TestNativeBulkListIdentity(t *testing.T) {
	for _, tc := range []struct {
		resource, namespace string
		list                listRows
	}{
		{"services", "sample", namespacedList(services.ListServices)},
		{"ingresses", "sample", namespacedList(ingresses.ListIngresses)},
		{"networkpolicies", "sample", namespacedList(networkpolicies.ListNetworkPolicies)},
		{"resourcequotas", "sample", namespacedList(resourcequotas.ListResourceQuotaItems)},
		{"limitranges", "sample", namespacedList(limitranges.ListLimitRanges)},
		{"configmaps", "sample", namespacedList(configmaps.ListConfigMaps)},
		{"secrets", "sample", namespacedList(secrets.ListSecrets)},
		{"serviceaccounts", "sample", namespacedList(serviceaccounts.ListServiceAccounts)},
		{"roles", "sample", namespacedList(roles.ListRoles)},
		{"rolebindings", "sample", namespacedList(rolebindings.ListRoleBindings)},
		{"persistentvolumeclaims", "sample", namespacedList(persistentvolumeclaims.ListPersistentVolumeClaims)},
		{"persistentvolumes", "", clusterList(persistentvolumes.ListPersistentVolumes)},
		{"namespaces", "", clusterList(namespaces.ListNamespaces)},
		{"customresourcedefinitions", "", clusterList(customresourcedefinitions.ListCustomResourceDefinitions)},
		{"clusterroles", "", clusterList(clusterroles.ListClusterRoles)},
		{"clusterrolebindings", "", clusterList(clusterrolebindings.ListClusterRoleBindings)},
	} {
		t.Run(tc.resource, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch path.Base(r.URL.Path) {
				case tc.resource:
					meta := map[string]string{"name": "example", "uid": "source-uid", "resourceVersion": "17"}
					if tc.namespace != "" {
						meta["namespace"] = tc.namespace
					}
					item := map[string]any{"metadata": meta}
					if tc.resource == "secrets" {
						item["data"] = map[string]string{"private": "dmFsdWU="}
					}
					list := map[string]any{"items": []any{item}}
					if tc.resource == "customresourcedefinitions" {
						list["apiVersion"], list["kind"] = "apiextensions.k8s.io/v1", "CustomResourceDefinitionList"
						item["apiVersion"], item["kind"] = list["apiVersion"], "CustomResourceDefinition"
					}
					if err := json.NewEncoder(w).Encode(list); err != nil {
						t.Error(err)
					}
				case "endpointslices", "ingressclasses", "pods": // Existing auxiliary LISTs.
					_, _ = w.Write([]byte(`{"items":[]}`))
				default:
					t.Errorf("unexpected Kubernetes request: %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			config := &rest.Config{Host: server.URL}
			cs, err := kubernetes.NewForConfig(config)
			if err != nil {
				t.Fatal(err)
			}
			rows, err := tc.list(t.Context(), &cluster.Clients{Clientset: cs, RestConfig: config}, tc.namespace)
			if err != nil {
				t.Fatal(err)
			}
			payload, err := json.Marshal(rows)
			if err != nil {
				t.Fatal(err)
			}
			var got []map[string]any
			if err := json.Unmarshal(payload, &got); err != nil {
				t.Fatal(err)
			}
			if len(got) != 1 {
				t.Fatalf("got %d list rows; want one", len(got))
			}
			row := got[0]
			if row["uid"] != "source-uid" || row["name"] != "example" {
				t.Fatalf("unexpected list identity: name=%v uid=%v", row["name"], row["uid"])
			}
			ns, hasNamespace := row["namespace"]
			if hasNamespace != (tc.namespace != "") || (hasNamespace && ns != tc.namespace) {
				t.Fatalf("unexpected namespace: %v", ns)
			}
			if _, ok := row["data"]; ok {
				t.Fatal("unexpected data in list row")
			}
		})
	}
}

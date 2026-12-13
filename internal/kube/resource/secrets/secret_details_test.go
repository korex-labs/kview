package secrets

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"testing"

	"github.com/korex-labs/kview/v5/internal/cluster"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

func TestGetSecretDetailsProjection(t *testing.T) {
	immutable := true
	secret := corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:          "sample",
			Namespace:     "apps",
			Labels:        map[string]string{"app": "demo"},
			Annotations:   map[string]string{"note": "fixture"},
			ManagedFields: []metav1.ManagedFieldsEntry{{Manager: "fixture"}},
		},
		Type:      corev1.SecretTypeOpaque,
		Immutable: &immutable,
		Data: map[string][]byte{
			"z-text":   []byte("é"),
			"a-binary": {0, 0xff, 1},
			"m-empty":  {},
		},
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/namespaces/apps/secrets/sample" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(secret)
	}))
	defer server.Close()
	clientset, err := kubernetes.NewForConfig(&rest.Config{Host: server.URL})
	if err != nil {
		t.Fatal("could not create fixture client")
	}
	got, err := GetSecretDetails(context.Background(), &cluster.Clients{Clientset: clientset}, "apps", "sample")
	if err != nil || got == nil {
		t.Fatal("expected secret details from fixture")
	}
	s := got.Summary
	if s.Name != secret.Name || s.Namespace != secret.Namespace || s.Type != string(secret.Type) ||
		s.Immutable == nil || !*s.Immutable || s.KeysCount != len(secret.Data) || s.CreatedAt != 0 || s.AgeSec != 0 {
		t.Error("incorrect secret summary for fixture without creation timestamp")
	}
	if !maps.Equal(got.Metadata.Labels, secret.Labels) || !maps.Equal(got.Metadata.Annotations, secret.Annotations) {
		t.Error("secret metadata was not preserved")
	}
	wantNames := []string{"a-binary", "m-empty", "z-text"}
	if !slices.Equal(got.KeyNames, wantNames) || len(got.Keys) != len(wantNames) {
		t.Fatal("expected sorted key names and one entry per key")
	}
	for i, name := range wantNames {
		key, raw := got.Keys[i], secret.Data[name]
		if key.Name != name || key.Value != string(raw) || key.SizeBytes != len(raw) {
			t.Errorf("incorrect key order, raw value or byte count at index %d", i)
		}
	}
	var manifest corev1.Secret
	if err := yaml.Unmarshal([]byte(got.YAML), &manifest); err != nil {
		t.Fatal("invalid secret YAML")
	}
	if manifest.APIVersion != "v1" || manifest.Kind != "Secret" || len(manifest.ManagedFields) != 0 ||
		!reflect.DeepEqual(manifest.Data, secret.Data) {
		t.Error("expected v1 Secret YAML preserving data without managed fields")
	}
}

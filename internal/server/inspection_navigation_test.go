package server

import (
	"encoding/json"
	"github.com/korex-labs/kview/v5/internal/viewmeta"
	"io"
	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestInspectionNavigationFromServerGroups(t *testing.T) {
	reviews := make(chan authorizationv1.ResourceAttributes, 3)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" {
			t.Errorf("unexpected review %s %s", r.Method, r.URL)
			w.WriteHeader(500)
			return
		}
		var review authorizationv1.SelfSubjectAccessReview
		data, err := io.ReadAll(r.Body)
		if err == nil {
			_, _, err = scheme.Codecs.UniversalDeserializer().Decode(data, nil, &review)
		}
		if err != nil || review.Spec.ResourceAttributes == nil {
			t.Errorf("invalid access review: %v", err)
			w.WriteHeader(400)
			return
		}
		attrs := *review.Spec.ResourceAttributes
		reviews <- attrs
		review.Status.Allowed = attrs.Resource != "volumeattachments"
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(review)
	}))
	defer upstream.Close()
	h := inspectionTestRouter(t, upstream.URL)
	headers := map[string]string{"Authorization": "Bearer " + testToken, "X-Kview-Context": "test-context"}
	rec := doReqWithHeader(t, h, "GET", "/api/view/resources", headers, nil)
	var bundle viewmeta.DescriptorBundle
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &bundle) != nil {
		t.Fatalf("view resources: %d %s", rec.Code, rec.Body.String())
	}
	for _, tc := range []struct {
		key, sidebar, group, ns string
		allowed                 bool
	}{{"storageclasses", "storage", "storage.k8s.io", "", true}, {"volumeattachments", "storage", "storage.k8s.io", "", false}, {"poddisruptionbudgets", "policy", "policy", "apps", true}, {"apiservices", "extensions", "apiregistration.k8s.io", "", true}, {"mutatingwebhookconfigurations", "extensions", "admissionregistration.k8s.io", "", true}, {"validatingwebhookconfigurations", "extensions", "admissionregistration.k8s.io", "", true}} {
		t.Run(tc.key, func(t *testing.T) {
			visible := slices.ContainsFunc(bundle.SidebarGroups, func(g viewmeta.SidebarGroup) bool { return g.ID == tc.sidebar && slices.Contains(g.Items, tc.key) })
			i := slices.IndexFunc(bundle.Resources, func(d viewmeta.ResourceDescriptor) bool { return d.Key == tc.key })
			if !visible || i < 0 {
				t.Fatal("missing server-provided navigation item or descriptor")
			}
			d := bundle.Resources[i]
			if d.ClusterScoped != (tc.ns == "") || d.Icon != tc.sidebar {
				t.Fatalf("wrong presentation or scope: %+v", d)
			}
			payload := map[string]string{"verb": "list", "group": d.Access.Group, "resource": d.Access.Resource}
			if !d.ClusterScoped {
				payload["namespace"] = tc.ns
			}
			rec := doReqWithHeader(t, h, "POST", "/api/auth/can-i", headers, toJSON(t, payload))
			var result struct {
				Allowed *bool `json:"allowed"`
			}
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &result) != nil || result.Allowed == nil || *result.Allowed != tc.allowed {
				t.Fatalf("can-i: %d %s", rec.Code, rec.Body.String())
			}
			select {
			case attrs := <-reviews:
				if attrs.Group != tc.group || attrs.Resource != tc.key || attrs.Namespace != tc.ns || attrs.Verb != "list" {
					t.Fatalf("wrong review: %+v", attrs)
				}
			default:
				t.Fatal("no review")
			}
		})
	}
}

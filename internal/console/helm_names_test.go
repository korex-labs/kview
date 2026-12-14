package console

import (
	"fmt"
	"k8s.io/client-go/rest"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHelmNames(t *testing.T) {
	for _, code := range []int{200, 403, 406} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			q := r.URL.Query()
			if r.Method != "GET" || r.URL.Path != "/selected/api/v1/namespaces/demo/secrets" || q.Get("labelSelector") != "owner=helm" || q.Get("limit") != "100" || q.Has("continue") || r.Header.Get("Accept") != "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1" {
				t.Error(r.URL)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(code)
			_, _ = fmt.Fprint(w, `{"kind":"PartialObjectMetadataList","apiVersion":"meta.k8s.io/v1","metadata":{"continue":"stop"},"items":[
 {"metadata":{"namespace":"demo","name":"sh.helm.release.v1.shop.v1","labels":{"name":"shop","owner":"helm"}}},
 {"metadata":{"namespace":"demo","name":"sh.helm.release.v1.shop.v2","labels":{"name":"shop","owner":"helm"}}},
 {"metadata":{"namespace":"other","name":"sh.helm.release.v1.private.v1","labels":{"name":"private","owner":"helm"}}},
 {"metadata":{"namespace":"demo","name":"unrelated","labels":{"name":"foreign","owner":"helm"}}}]}`)
		}))
		names, err := Names(t.Context(), &rest.Config{Host: srv.URL + "/selected"}, "demo", "helm:release")
		srv.Close()
		if code == 200 && (err != nil || len(names) != 1 || names[0] != "shop") || code != 200 && (err == nil || len(names) != 0) {
			t.Fatalf("%d %v %v", code, names, err)
		}
	}
}

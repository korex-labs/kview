package server

import (
	"encoding/json"
	"fmt"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestServiceEndpointInspection(t *testing.T) {
	for _, tc := range []struct {
		name            string
		status          int
		items, coverage string
	}{
		{"backends", 200, `[{"metadata":{"namespace":"apps","name":"b"},"addressType":"IPv4","ports":[{"name":"web","port":8080,"protocol":"TCP"}],"endpoints":[{"addresses":["192.0.2.3"],"nodeName":"worker","conditions":{"ready":false,"serving":true,"terminating":false},"targetRef":{"kind":"Node","name":"worker","uid":"n1"}},{"addresses":["192.0.2.2"],"targetRef":{"kind":"Pod","namespace":"apps","name":"api-1","uid":"p1"}}]},{"metadata":{"namespace":"apps","name":"a"},"addressType":"IPv6","endpoints":[{"addresses":["2001:db8::1"]}]}]`, "complete"}, {"empty", 200, "[]", "complete"}, {"denied", 403, "", "unknown"}, {"unsupported", 404, "", "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				if r.Method != "GET" {
					t.Errorf("unexpected method: %s", r.Method)
				}
				switch r.URL.Path {
				case "/api/v1/namespaces/apps/services/api":
					if _, err := fmt.Fprint(w, `{"apiVersion":"v1","kind":"Service","metadata":{"namespace":"apps","name":"api"},"spec":{"ports":[{"port":80}]}}`); err != nil {
						t.Error(err)
					}
				case "/apis/discovery.k8s.io/v1/namespaces/apps/endpointslices":
					if r.URL.Query().Get("labelSelector") != "kubernetes.io/service-name=api" {
						t.Error("wrong service selector")
					}
					w.WriteHeader(tc.status)
					if tc.status == 200 {
						if _, err := fmt.Fprintf(w, `{"apiVersion":"discovery.k8s.io/v1","kind":"EndpointSliceList","items":%s}`, tc.items); err != nil {
							t.Error(err)
						}
					} else {
						if _, err := fmt.Fprintf(w, `{"apiVersion":"v1","kind":"Status","code":%d}`, tc.status); err != nil {
							t.Error(err)
						}
					}
				default:
					t.Errorf("unexpected upstream read: %s", r.URL)
					w.WriteHeader(500)
				}
			}))
			defer upstream.Close()
			h := inspectionTestRouter(t, upstream.URL)
			rec := doReqWithHeader(t, h, "GET", "/api/namespaces/apps/services/api", map[string]string{"Authorization": "Bearer " + testToken, "X-Kview-Context": "test-context"}, nil)
			var body struct {
				Item dto.ServiceDetailsDTO `json:"item"`
			}
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body.Item.Summary.Name != "api" || calls.Load() != 2 {
				t.Fatalf("reads %d response %d %s", calls.Load(), rec.Code, rec.Body.String())
			}
			ep := body.Item.Endpoints
			if ep.Coverage != tc.coverage || ep.Rows == nil {
				t.Fatalf("endpoints: %+v", ep)
			}
			if tc.status != 200 {
				if ep.Ready != nil || ep.NotReady != nil || len(ep.Rows) != 0 {
					t.Errorf("invented counts or rows: %+v", ep)
				}
				return
			}
			if ep.Ready == nil || ep.NotReady == nil {
				t.Fatal("missing observed counts")
			}
			if tc.name == "empty" {
				if *ep.Ready != 0 || *ep.NotReady != 0 || len(ep.Rows) != 0 {
					t.Fatalf("expected observed empty: %+v", ep)
				}
				return
			}
			if *ep.Ready != 2 || *ep.NotReady != 1 || len(ep.Rows) != 3 || len(ep.Pods) != 1 || ep.Pods[0].Name != "api-1" {
				t.Fatalf("unexpected aggregate: %+v", ep)
			}
			a, b, c := ep.Rows[0], ep.Rows[1], ep.Rows[2]
			if len(a.Addresses) != 1 || a.Addresses[0] != "2001:db8::1" || a.TargetRef != nil || a.Ready != nil || a.Serving != nil || a.Terminating != nil || b.TargetRef == nil || b.TargetRef.UID != "p1" || b.TargetRef.Namespace != "apps" || c.TargetRef == nil || c.TargetRef.Kind != "Node" || c.TargetRef.Name != "worker" || c.TargetRef.UID != "n1" || c.NodeName == nil || *c.NodeName != "worker" || c.Ready == nil || *c.Ready || c.Serving == nil || !*c.Serving || c.Terminating == nil || *c.Terminating || len(c.Ports) != 1 || c.Ports[0].Port == nil || *c.Ports[0].Port != 8080 || c.Ports[0].Protocol != "TCP" || c.Ports[0].Name == nil || *c.Ports[0].Name != "web" {
				t.Fatalf("backend rows: %s", rec.Body.String())
			}
		})
	}
}

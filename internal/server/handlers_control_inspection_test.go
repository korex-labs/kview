package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func TestControlInspectionWire(t *testing.T) {
	const meta = `"metadata":{"name":"sample","uid":"id","annotations":{"private":"private-value","ingressclass.kubernetes.io/is-default-class":"true"}}`
	const ident = `"name":"sample","uid":"id"`
	const svc = `{"name":"svc","namespace":"system","port":9443}`
	const rule = `{"apiGroups":["apps"],"apiVersions":["v1"],"resources":["deployments"],"operations":["UPDATE"],"scope":"Namespaced"}`
	const hook = `"webhooks":[{"name":"by-url","clientConfig":{"url":"https://user:private-value@example.invalid:8443/private-value?private-value#private-value","caBundle":"cHJpdmF0ZS12YWx1ZQ=="},"rules":[` + rule + `]}, {"name":"by-service","failurePolicy":"Ignore","clientConfig":{"service":` + svc + `}}]`
	const hooks = `"webhooks":[{"name":"by-url","failurePolicy":null,"destination":{"type":"url","url":"https://example.invalid:8443"},"rules":[` + rule + `]}, {"name":"by-service","failurePolicy":"Ignore","destination":{"type":"service","serviceRef":` + svc + `},"rules":[]}]`
	const cond = `{"type":"Available","status":"False","reason":"MissingEndpoints","message":"no endpoints reported"}`
	for _, tc := range []struct {
		group, resource, fields, want string
		list                          bool
	}{
		{"networking.k8s.io", "ingressclasses", `"spec":{"controller":"example/controller","parameters":{"kind":"Config","name":"test","namespace":"system","scope":"Namespace","apiGroup":"example.io"}}`, `"controller":"example/controller","isDefault":true,"parametersRef":{"kind":"Config","name":"test","namespace":"system","scope":"Namespace","apiGroup":"example.io"}`, false},
		{"scheduling.k8s.io", "priorityclasses", `"value":-5,"globalDefault":false,"description":"test"`, `"value":-5,"preemptionPolicy":null,"globalDefault":false,"description":"test"`, false},
		{"apiregistration.k8s.io", "apiservices", `"spec":{"group":"example.io","version":"v1","service":` + svc + `},"status":{"conditions":[` + cond + `]}`, `"group":"example.io","version":"v1","available":"False","local":false,"serviceRef":` + svc + `,"conditions":[` + cond + `]`, true},
		{"apiregistration.k8s.io", "apiservices", `"spec":{"version":"v1"}`, `"group":"","version":"v1","available":null,"local":true,"serviceRef":null,"conditions":[]`, false},
		{"admissionregistration.k8s.io", "validatingwebhookconfigurations", hook, `"webhookCount":2,` + hooks, true},
		{"admissionregistration.k8s.io", "mutatingwebhookconfigurations", hook, `"webhookCount":2,` + hooks, true},
	} {
		t.Run(tc.resource, func(t *testing.T) {
			var reads atomic.Int32
			obj := "{" + meta + "," + tc.fields + "}"
			path := "/apis/" + tc.group + "/v1/" + tc.resource
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				reads.Add(1)
				w.Header().Set("Content-Type", "application/json")
				if r.Method != "GET" {
					t.Errorf("unexpected verb %s", r.Method)
				}
				switch r.URL.Path {
				case path + "/sample":
					if _, err := fmt.Fprint(w, obj); err != nil {
						t.Error(err)
					}
				case path:
					if r.URL.Query().Get("limit") != "500" {
						t.Error("unbounded list")
					}
					if r.URL.Query().Get("continue") == "more" {
						if _, err := fmt.Fprintf(w, `{"items":[%s]}`, obj); err != nil {
							t.Error(err)
						}
					} else {
						if _, err := fmt.Fprint(w, `{"metadata":{"continue":"more"},"items":[]}`); err != nil {
							t.Error(err)
						}
					}
				default:
					t.Errorf("unexpected path: %s", r.URL)
					w.WriteHeader(500)
				}
			}))
			defer upstream.Close()
			h := inspectionTestRouter(t, upstream.URL)
			check := func(suffix, key, expected string) {
				t.Helper()
				rec := doReqWithHeader(t, h, "GET", "/api/"+tc.resource+suffix, map[string]string{"Authorization": "Bearer " + testToken, "X-Kview-Context": "test-context"}, nil)
				var got, want any
				if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil || json.Unmarshal([]byte(`{"active":"test-context","`+key+`":`+expected+`}`), &want) != nil || !reflect.DeepEqual(got, want) {
					t.Fatalf("unexpected wire: %d %s; want %+v", rec.Code, rec.Body.String(), want)
				}
			}
			row := "{" + ident + "," + tc.want + "}"
			check("/sample", "item", row)
			if tc.list {
				if strings.Contains(tc.resource, "webhook") {
					row = "{" + ident + `,"webhookCount":2}`
				}
				check("", "items", "["+row+"]")
				if reads.Load() != 3 {
					t.Fatalf("reads %d", reads.Load())
				}
			} else if reads.Load() != 1 {
				t.Fatalf("reads %d", reads.Load())
			}
		})
	}
}

func TestControlInspectionIngressRef(t *testing.T) {
	for _, tc := range []struct{ spec, want string }{{`{}`, ""}, {`{"ingressClassName":"exact"}`, "exact"}} {
		t.Run("ref="+tc.want, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/apis/networking.k8s.io/v1/namespaces/demo/ingresses/sample" {
					t.Errorf("unexpected class lookup: %s", r.URL)
					w.WriteHeader(500)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				if _, err := fmt.Fprintf(w, `{"apiVersion":"networking.k8s.io/v1","kind":"Ingress","metadata":{"name":"sample","namespace":"demo","annotations":{"kubernetes.io/ingress.class":"legacy"}},"spec":%s}`, tc.spec); err != nil {
					t.Error(err)
				}
			}))
			defer upstream.Close()
			rec := doReqWithHeader(t, inspectionTestRouter(t, upstream.URL), "GET", "/api/namespaces/demo/ingresses/sample", map[string]string{"X-Kview-Context": "test-context", "Authorization": "Bearer " + testToken}, nil)
			var body struct {
				Item struct {
					Summary struct{ IngressClassRef *string }
				}
			}
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body.Item.Summary.IngressClassRef == nil || *body.Item.Summary.IngressClassRef != tc.want {
				t.Fatalf("wire: %d %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestControlInspectionFailures(t *testing.T) {
	var reads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/v1."):
			if _, err := fmt.Fprint(w, `{"metadata":{"name":"v1."},"spec":{"version":"v1"}}`); err != nil {
				t.Error(err)
			}
		case strings.HasSuffix(r.URL.Path, "/gone"):
			w.WriteHeader(404)
		case r.URL.Query().Get("continue") == "":
			if _, err := fmt.Fprint(w, `{"metadata":{"continue":"deny"},"items":[{"metadata":{"name":"partial"}}]}`); err != nil {
				t.Error(err)
			}
		default:
			w.WriteHeader(403)
			if _, err := fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","code":403,"message":"private-value"}`); err != nil {
				t.Error(err)
			}
		}
	}))
	defer upstream.Close()
	h := inspectionTestRouter(t, upstream.URL)
	for _, tc := range []struct {
		path, ctx, token string
		status           int
		reads            int32
	}{
		{"apiservices", "test-context", testToken, 403, 2}, {"apiservices/gone", "test-context", testToken, 404, 1}, {"apiservices/v1.", "test-context", testToken, 200, 1},
		{"apiservices", "", testToken, 400, 0}, {"apiservices", "unknown", testToken, 400, 0}, {"apiservices", "test-context", "", 401, 0}, {"apiservices?namespace=x", "test-context", testToken, 400, 0}, {"ingressclasses/INVALID", "test-context", testToken, 400, 0},
	} {
		t.Run(tc.path, func(t *testing.T) {
			before := reads.Load()
			rec := doReqWithHeader(t, h, "GET", "/api/"+tc.path, map[string]string{"Authorization": "Bearer " + tc.token, "X-Kview-Context": tc.ctx}, nil)
			if rec.Code != tc.status || reads.Load()-before != tc.reads || strings.Contains(rec.Body.String(), "partial") || strings.Contains(rec.Body.String(), "private-value") {
				t.Fatalf("status %d reads %d: %s", rec.Code, reads.Load()-before, rec.Body.String())
			}
		})
	}
}

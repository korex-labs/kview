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

func TestPDBRoutes(t *testing.T) {
	const budget = `{"kind":"PodDisruptionBudget","apiVersion":"policy/v1","metadata":{"name":"budget","namespace":"demo","uid":"b1","generation":3},"spec":{"minAvailable":"75%","selector":{"matchExpressions":[{"key":"tier","operator":"In","values":["api"]}]}},"status":{"observedGeneration":2,"currentHealthy":2,"desiredHealthy":3,"expectedPods":4,"disruptionsAllowed":0}}`
	const want = `{"name":"budget","namespace":"demo","uid":"b1","generation":3,"observedGeneration":2,"minAvailable":"75%","maxUnavailable":null,"selector":{"matchExpressions":[{"key":"tier","operator":"In","values":["api"]}]},"currentHealthy":2,"desiredHealthy":3,"expectedPods":4,"disruptionsAllowed":0}`
	const base = "/apis/policy/v1/namespaces/demo/poddisruptionbudgets"
	var calls atomic.Int32
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if r.Method != "GET" {
			t.Errorf("unexpected method %s", r.Method)
		}
		switch r.URL.Path {
		case base + "/budget":
			if _, err := fmt.Fprint(w, budget); err != nil {
				t.Error(err)
			}
		case base:
			if r.URL.Query().Get("limit") != "500" {
				t.Error("unbounded list")
			}
			if r.URL.Query().Get("continue") == "more" {
				if _, err := fmt.Fprintf(w, `{"apiVersion":"policy/v1","kind":"PodDisruptionBudgetList","items":[%s]}`, budget); err != nil {
					t.Error(err)
				}
			} else {
				if _, err := fmt.Fprint(w, `{"apiVersion":"policy/v1","kind":"PodDisruptionBudgetList","metadata":{"continue":"more"},"items":[{"metadata":{"name":"nil"}},{"metadata":{"name":"empty"},"spec":{"selector":{},"maxUnavailable":1}}]}`); err != nil {
					t.Error(err)
				}
			}
		case "/api/v1/namespaces/demo/pods/api", "/api/v1/namespaces/demo/pods/web":
			if _, err := fmt.Fprintf(w, `{"kind":"Pod","apiVersion":"v1","metadata":{"uid":"p1","labels":{"tier":%q}}}`, strings.TrimPrefix(r.URL.Path, "/api/v1/namespaces/demo/pods/")); err != nil {
				t.Error(err)
			}
		case "/api/v1/namespaces/demo/pods/denied", "/apis/policy/v1/namespaces/private/poddisruptionbudgets":
			w.WriteHeader(403)
			if _, err := fmt.Fprint(w, `{"apiVersion":"v1","kind":"Status","reason":"Forbidden","code":403,"message":"private-diagnostic"}`); err != nil {
				t.Error(err)
			}
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	defer fake.Close()
	h := inspectionTestRouter(t, fake.URL)
	for _, tc := range []struct {
		suffix, ctx, token string
		status             int
		reads              int32
		names              []string
	}{
		{"/budget?namespace=demo", "test-context", testToken, 200, 1, nil},
		{"?namespace=demo", "test-context", testToken, 200, 2, []string{"nil", "empty", "budget"}},
		{"?namespace=demo&pod=api&uid=p1", "test-context", testToken, 200, 3, []string{"empty", "budget"}},
		{"?namespace=demo&pod=web", "test-context", testToken, 200, 3, []string{"empty"}},
		{"?namespace=demo&pod=api&uid=other", "test-context", testToken, 409, 1, nil},
		{"?namespace=demo&pod=denied", "test-context", testToken, 403, 1, nil}, {"?namespace=private", "test-context", testToken, 403, 1, nil},
		{"", "test-context", testToken, 400, 0, nil}, {"?namespace=demo&namespace=all", "test-context", testToken, 400, 0, nil}, {"/budget?namespace=demo&pod=api", "test-context", testToken, 400, 0, nil}, {"?namespace=demo", "", testToken, 400, 0, nil}, {"?namespace=demo", "unknown", testToken, 400, 0, nil}, {"?namespace=demo", "test-context", "", 401, 0, nil},
	} {
		t.Run(tc.suffix+tc.ctx, func(t *testing.T) {
			before := calls.Load()
			res := doReqWithHeader(t, h, "GET", "/api/poddisruptionbudgets"+tc.suffix, map[string]string{"Authorization": "Bearer " + tc.token, "X-Kview-Context": tc.ctx}, nil)
			if res.Code != tc.status || calls.Load()-before != tc.reads || strings.Contains(res.Body.String(), "private-diagnostic") {
				t.Fatalf("status %d reads %d body %s", res.Code, calls.Load()-before, res.Body.String())
			}
			if tc.status != 200 {
				return
			}
			var got struct {
				Active string
				Item   map[string]any
				Items  []map[string]any
			}
			if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil || got.Active != tc.ctx {
				t.Fatalf("invalid envelope %s", res.Body.String())
			}
			if tc.names == nil {
				var expected map[string]any
				if err := json.Unmarshal([]byte(want), &expected); err != nil || !reflect.DeepEqual(expected, got.Item) {
					t.Fatalf("detail: %s", res.Body.String())
				}
				return
			}
			var names []string
			for _, item := range got.Items {
				names = append(names, item["name"].(string))
				if item["name"] == "empty" && item["maxUnavailable"] != "1" {
					t.Fatal(item)
				}
			}
			if !reflect.DeepEqual(names, tc.names) {
				t.Fatal(names)
			}
		})
	}
}

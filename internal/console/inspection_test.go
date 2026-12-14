package console

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/client-go/rest"
)

const podSchema = `{"components":{"schemas":{"Pod":{"x-kubernetes-group-version-kind":[{"group":"","version":"v1","kind":"Pod"}],"properties":{"spec":{"$ref":"#/components/schemas/Spec"}}},"Spec":{"type":"object","properties":{"containers":{"type":"array","items":{"properties":{"image":{"description":"Container image reference.","type":"string","example":"MUST_NOT_PRINT"}}}}}}}},"paths":{"MUST_NOT_PRINT":{}}}`

func TestInspectionDispatch(t *testing.T) {
	responses := map[string]string{
		"api": `{"kind":"APIVersions","versions":["v1"]}`, "apis": `{"kind":"APIGroupList","groups":[]}`, "api/v1": `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"pods","singularName":"pod","kind":"Pod","namespaced":true,"verbs":["list","get"]}]}`,
		"openapi/v3/api/v1": podSchema,
		"apis/metrics.k8s.io/v1beta1/namespaces/ns/pods/p": `{"kind":"PodMetrics","apiVersion":"metrics.k8s.io/v1beta1","metadata":{"name":"p","namespace":"ns"},"containers":[{"name":"main","usage":{"cpu":"12m","memory":"5Mi"}}]}`,
		"apis/metrics.k8s.io/v1beta1/nodes/n":              `{"kind":"NodeMetrics","apiVersion":"metrics.k8s.io/v1beta1","metadata":{"name":"n"},"usage":{"cpu":"250m","memory":"4Mi"}}`, "api/v1/nodes/n": `{"kind":"Node","apiVersion":"v1","metadata":{"name":"n"},"status":{"allocatable":{"cpu":"1","memory":"8Mi"}}}`,
		"api/v1/namespaces/ns/services": `{"kind":"ServiceList","apiVersion":"v1","items":[{"metadata":{"name":"dns"},"status":{"loadBalancer":{"ingress":[{"hostname":"MUST_NOT_PRINT"}]}}}]}`,
	}
	for _, tc := range []struct {
		line string
		want []string
	}{{"k explain pod.spec.containers.image", []string{"Container image reference.", "string"}}, {"k top po p --containers", []string{"main", "12m", "5Mi"}}, {"k top node n", []string{"250m", "25%", "50%"}}, {"k cluster-info", []string{"Kubernetes control plane:", "ns/dns"}}} {
		t.Run(tc.line, func(t *testing.T) {
			var out bytes.Buffer
			transport := roundTrip(func(r *http.Request) (*http.Response, error) {
				p := strings.TrimPrefix(r.URL.Path, "/selected/")
				v, ok := responses[p]
				if !ok || r.Method != "GET" || r.URL.Host != "test.invalid" {
					return nil, fmt.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				if strings.HasSuffix(p, "/services") && r.URL.Query().Get("labelSelector") != serviceSelector {
					t.Error("missing cluster-service selector")
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(v))}, nil
			})
			err := Run(context.Background(), &rest.Config{Host: "https://test.invalid/selected", Transport: transport}, "ns", tc.line, genericiooptions.IOStreams{Out: &out, ErrOut: io.Discard})
			if err != nil {
				t.Fatal(err)
			}
			for _, w := range tc.want {
				if !strings.Contains(out.String(), w) {
					t.Errorf("missing %q: %s", w, out.String())
				}
			}
			if strings.Contains(out.String(), "MUST_NOT_PRINT") {
				t.Fatal(out.String())
			}
		})
	}
}

func TestInspectionTransport(t *testing.T) {
	const base = "https://test.invalid/sel/"
	for _, tc := range []struct{ command, path string }{{"cluster-info", "api/v1/namespaces/ns/services/s/proxy"}, {"cluster-info", "api/v1/namespaces/ns/services"}, {"cluster-info", "api/v1/namespaces/other/services?labelSelector=kubernetes.io%2Fcluster-service%3Dtrue"}, {"pod", "apis/metrics.k8s.io/v1beta1/namespaces/other/pods"}, {"pod", "api/v1/namespaces/ns/pods/p"}, {"node", "api/v1/nodes/n/proxy"}, {"node", "apis/custom.metrics.k8s.io/v1beta1/nodes"}, {"node", "api/v1/nodes?watch=true"}, {"explain", "openapi/v2"}, {"explain", "openapi/v3/apis/apps/v1"}, {"explain", "api/v1/pods"}, {"get", "openapi/v3/api/v1"}} {
		s := requestScope{command: tc.command, namespace: "ns"}
		cfg, err := s.pin(context.Background(), &rest.Config{Host: base, Transport: roundTrip(func(*http.Request) (*http.Response, error) { t.Fatalf("forwarded %v", tc); return nil, nil })})
		if err != nil {
			t.Fatal(err)
		}
		client, err := rest.HTTPClientFor(cfg)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = client.Get(base + tc.path); err == nil {
			t.Errorf("allowed %v", tc)
		}
	}
}

func TestInspectionBodyLimit(t *testing.T) {
	const path = "openapi/v3/api/v1"
	const base = "https://test.invalid/prefix/"
	s := requestScope{command: "explain"}
	cfg, err := s.pin(context.Background(), &rest.Config{Host: base, Transport: roundTrip(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(strings.Repeat("x", (4<<20)+1))), Header: http.Header{}}, nil
	})})
	if err != nil {
		t.Fatal(err)
	}
	client, err := rest.HTTPClientFor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	r, _ := http.NewRequestWithContext(context.WithValue(context.Background(), schemaRouteKey{}, path), http.MethodGet, base+path, nil)
	res, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	n, err := io.Copy(io.Discard, res.Body)
	if n != 4<<20 || err == nil {
		t.Fatalf("read %d, err=%v", n, err)
	}
}

func TestInspectionRejectsInputsBeforeIO(t *testing.T) {
	for _, line := range []string{"k cluster-info dump", "k explain https://test.invalid/schema", "k explain pods --recursive", "k top pod ../bad", "k top pod p -A"} {
		cfg := &rest.Config{Host: "https://test.invalid", Transport: roundTrip(func(*http.Request) (*http.Response, error) {
			t.Fatalf("unexpected upstream request for %s", line)
			return nil, nil
		})}
		if err := Run(context.Background(), cfg, "ns", line, genericiooptions.IOStreams{Out: io.Discard, ErrOut: io.Discard}); err == nil {
			t.Errorf("accepted %s", line)
		}
	}
}

func TestInspectionSchemaLimits(t *testing.T) {
	gvk := schema.GroupVersionKind{Version: "v1", Kind: "Pod"}
	for _, ref := range []string{"https://test.invalid/schema", "#/components/schemas/Cycle"} {
		var out bytes.Buffer
		err := printSchema([]byte(strings.Replace(strings.Replace(podSchema, `"schemas":{`, `"schemas":{"Cycle":{"$ref":"#/components/schemas/Cycle"},`, 1), "#/components/schemas/Spec", ref, 1)), gvk, []string{"spec"}, genericiooptions.IOStreams{Out: &out})
		if err == nil || out.Len() != 0 {
			t.Errorf("expanded %s: %v", ref, err)
		}
	}
}

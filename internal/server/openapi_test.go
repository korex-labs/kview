package server

import (
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

const (
	detailsPath = "/api/cluster/details"
	consolePath = "/api/console/run"
	jsonMedia   = "application/json"
	streamMedia = "application/x-ndjson"
)

type pilotMedia struct {
	Schema  map[string]string
	Frame   map[string]string `json:"x-frameSchema"`
	Example json.RawMessage
}

type pilotContent struct {
	Required bool
	Content  map[string]pilotMedia
}

type pilotOperation struct {
	Security   json.RawMessage
	Parameters []struct {
		Name, In, Example string
		Required          bool
		Schema            map[string]string
	}
	RequestBody pilotContent
	Responses   map[string]pilotContent
}

type pilotDocument struct {
	OpenAPI    string
	Security   []map[string][]string
	Paths      map[string]map[string]pilotOperation
	Inventory  map[string][]string `json:"x-route-inventory"`
	Components struct {
		SecuritySchemes map[string]map[string]string
		Schemas         map[string]struct {
			Type                 string
			AdditionalProperties *bool
			Required             []string
			Properties           map[string]struct {
				Type, Format, Const string
				Enum                []any
				MaxBytes            int `json:"x-maxBytes"`
			}
			OneOf []map[string]string
		}
	}
}

func readPilot(t *testing.T) pilotDocument {
	t.Helper()
	data, err := os.ReadFile("../../docs/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc pilotDocument
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

func TestOpenAPIRouteInventory(t *testing.T) {
	doc := readPilot(t)
	s, _ := newTestServer(t)
	routes := map[string]string{}
	for class, keys := range doc.Inventory {
		if class != "supported" && class != "stream" && class != "internal" {
			t.Fatalf("unknown route class %q", class)
		}
		for _, key := range keys {
			if routes[key] != "" {
				t.Fatalf("duplicate route %s", key)
			}
			routes[key] = class
		}
	}
	for path, operations := range doc.Paths {
		for method := range operations {
			key := strings.ToUpper(method) + " " + path
			if routes[key] != "supported" && routes[key] != "stream" {
				t.Errorf("unexpected public operation %s", key)
			}
		}
	}
	err := chi.Walk(s.Router().(chi.Routes), func(method, path string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if !strings.HasPrefix(path, "/api/") {
			return nil // SPA catch-all
		}
		key := method + " " + path
		class := routes[key]
		_, published := doc.Paths[path][strings.ToLower(method)]
		switch {
		case class == "":
			t.Errorf("classify %s in x-route-inventory", key)
		case path == consolePath || strings.HasSuffix(path, "/ws") || strings.HasSuffix(path, "/logs/download") || (strings.HasPrefix(path, "/api/namespaces/") && strings.HasSuffix(path, "/live")):
			if class != "stream" || published != (path == consolePath) {
				t.Errorf("incorrect stream classification or publication: %s", key)
			}
		case class == "stream" || published != (class == "supported"):
			t.Errorf("incorrect JSON classification or publication: %s", key)
		}
		delete(routes, key)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range routes {
		t.Errorf("stale inventory entry %s", key)
	}
}

func pilotRef(name string) map[string]string {
	return map[string]string{"$ref": "#/components/schemas/" + name}
}

func TestOpenAPISchemaDrift(t *testing.T) {
	doc := readPilot(t)
	auth := doc.Components.SecuritySchemes["localBearer"]
	if doc.OpenAPI != "3.1.1" || auth["type"] != "http" || auth["scheme"] != "bearer" || !reflect.DeepEqual(doc.Security, []map[string][]string{{"localBearer": {}}}) {
		t.Fatal("expected OpenAPI 3.1.1 with global HTTP bearer security")
	}
	for path, method := range map[string]string{detailsPath: "get", consolePath: "post"} {
		op := doc.Paths[path][method]
		if op.Security != nil || len(op.Parameters) != 1 {
			t.Fatalf("%s: expected inherited security and one parameter", path)
		}
		p := op.Parameters[0]
		if p.Name != "X-Kview-Context" || p.In != "header" || !p.Required || p.Schema["type"] != "string" || p.Schema["pattern"] != `\S` {
			t.Errorf("%s: required context header drift", path)
		}
		codes := []string{"400", "401", "404"}
		if method == "post" {
			codes = append(codes, "413", "503")
			if !op.RequestBody.Required || !reflect.DeepEqual(op.RequestBody.Content[jsonMedia].Schema, pilotRef("ConsoleRequest")) {
				t.Error("expected required ConsoleRequest")
			}
			stream := op.Responses["200"].Content[streamMedia]
			if stream.Schema["type"] != "string" || !reflect.DeepEqual(stream.Frame, pilotRef("ConsoleFrame")) {
				t.Error("expected NDJSON with ConsoleFrame records")
			}
		} else if !reflect.DeepEqual(op.Responses["200"].Content[jsonMedia].Schema, pilotRef("ClusterDetails")) {
			t.Error("expected ClusterDetails response")
		}
		for _, code := range codes {
			if !reflect.DeepEqual(op.Responses[code].Content[jsonMedia].Schema, pilotRef("Error")) {
				t.Errorf("%s %s: expected JSON Error", path, code)
			}
		}
	}
	schemas := doc.Components.Schemas
	if !reflect.DeepEqual(schemas["ConsoleFrame"].OneOf, []map[string]string{pilotRef("ConsoleOutput"), pilotRef("ConsoleExit")}) ||
		!reflect.DeepEqual(schemas["ConsoleOutput"].Properties["type"].Enum, []any{"stdout", "stderr"}) ||
		schemas["ConsoleExit"].Properties["type"].Const != "exit" ||
		!reflect.DeepEqual(schemas["ConsoleExit"].Properties["code"].Enum, []any{float64(0), float64(1)}) ||
		schemas["ConsoleRequest"].Properties["line"].MaxBytes != consoleLineBytes {
		t.Error("console frame union, exit codes or byte limit drifted")
	}
	details := schemas["ClusterDetails"].Properties
	if details["checkedAt"].Format != "date-time" || !reflect.DeepEqual(details["status"].Enum, []any{"reachable", "forbidden", "unavailable", "unknown"}) ||
		!reflect.DeepEqual(details["authType"].Enum, []any{"anonymous", "exec", "auth-provider", "client-certificate", "token", "basic"}) {
		t.Error("cluster details format or enum drifted")
	}
}

// The pilot uses closed, flat objects with all fields required. Compare both
// directions so removing a required field or adding a wire field fails CI.
func (doc pilotDocument) checkObject(t *testing.T, name, raw string) map[string]any {
	t.Helper()
	s := doc.Components.Schemas[name]
	var fields map[string]any
	if err := json.Unmarshal([]byte(raw), &fields); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if s.Type != "object" || s.AdditionalProperties == nil || *s.AdditionalProperties || len(fields) != len(s.Properties) || len(fields) != len(s.Required) {
		t.Fatalf("%s: expected closed schema matching wire fields", name)
	}
	for k, value := range fields {
		p := s.Properties[k]
		want := "string"
		if name == "ConsoleExit" && k == "code" {
			want = "integer"
		} else if _, ok := value.(string); !ok {
			t.Fatalf("%s.%s: expected string", name, k)
		}
		if p.Type != want || !slices.Contains(s.Required, k) || (p.Enum != nil && !slices.Contains(p.Enum, value)) || (p.Const != "" && p.Const != value) {
			t.Fatalf("%s.%s does not match schema", name, k)
		}
	}
	return fields
}

func TestOpenAPIRouterContract(t *testing.T) {
	doc := readPilot(t)
	h, _, origin := detailsRouter(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/private/version" {
			t.Errorf("unexpected upstream path %s", r.URL.Path)
		}
		_, _ = fmt.Fprint(w, `{"gitVersion":"v1.32.0"}`)
	})
	get := doc.Paths[detailsPath]["get"]
	post := doc.Paths[consolePath]["post"]
	if len(get.Parameters) != 1 || len(post.Parameters) != 1 {
		t.Fatal("missing context parameter")
	}
	check := func(t *testing.T, w *httptest.ResponseRecorder, op pilotOperation, status int, media string) {
		t.Helper()
		got, _, err := mime.ParseMediaType(w.Header().Get("Content-Type"))
		_, documented := op.Responses[strconv.Itoa(status)].Content[media]
		if !documented || err != nil || w.Code != status || got != media {
			t.Fatalf("got %d %q, want documented %d %q", w.Code, got, status, media)
		}
		if status != 200 {
			if doc.checkObject(t, "Error", w.Body.String())["message"] == "" {
				t.Error("empty error message")
			}
		}
	}
	w := requestDetails(t.Context(), h, get.Parameters[0].Example)
	check(t, w, get, 200, jsonMedia)
	checkDetails(t, w, map[string]string{"context": "first", "cluster": "shared", "namespace": "one", "user": "reader", "endpoint": origin, "authType": "token", "status": "reachable", "version": "v1.32.0"})
	doc.checkObject(t, "ClusterDetails", w.Body.String())
	doc.checkObject(t, "ClusterDetails", string(get.Responses["200"].Content[jsonMedia].Example))
	check(t, requestDetails(t.Context(), h), get, 400, jsonMedia)
	check(t, requestDetails(t.Context(), h, "missing"), get, 404, jsonMedia)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", detailsPath, nil))
	check(t, w, get, 401, jsonMedia)

	body := string(post.RequestBody.Content[jsonMedia].Example)
	doc.checkObject(t, "ConsoleRequest", body)
	ctx := post.Parameters[0].Example
	for _, tc := range []struct {
		name, context, query, body string
		status, exit               int
	}{
		{"help", ctx, "", body, 200, 0},
		{"unsupported", ctx, "", `{"namespace":"","line":"unsupported"}`, 200, 1},
		{"unauthorized", ctx, "", body, 401, 0},
		{"missingContext", "", "", body, 400, 0},
		{"unknownContext", "missing", "", body, 404, 0},
		{"query", ctx, "?extra=1", body, 400, 0},
		{"missingNamespace", ctx, "", `{"line":"help"}`, 400, 0},
		{"missingLine", ctx, "", `{"namespace":"one"}`, 400, 0},
		{"extraField", ctx, "", `{"namespace":"one","line":"help","extra":1}`, 400, 0},
		{"lineLimit", ctx, "", `{"namespace":"one","line":"` + strings.Repeat("a", consoleLineBytes+1) + `"}`, 413, 0},
		{"unavailable", ctx, "", body, 503, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("POST", consolePath+tc.query, strings.NewReader(tc.body))
			r.Header.Set("Content-Type", jsonMedia)
			if tc.status != 401 {
				r.Header.Set("Authorization", "Bearer "+testToken)
			}
			if tc.context != "" {
				r.Header.Set(post.Parameters[0].Name, tc.context)
			}
			router := h
			if tc.status == 503 {
				s, _ := newTestServer(t)
				s.mgr = nil
				router = s.Router()
			}
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			if tc.status != 200 {
				check(t, w, post, tc.status, jsonMedia)
				return
			}
			check(t, w, post, 200, streamMedia)
			if !w.Flushed || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("expected flushed, non-cacheable stream")
			}
			lines := strings.Split(w.Body.String(), "\n")
			if len(lines) < 3 || lines[len(lines)-1] != "" {
				t.Fatal("expected output and a newline-terminated exit")
			}
			want := []string{"stdout", "stderr"}[tc.exit]
			seen := false
			for _, line := range lines[:len(lines)-2] {
				frame := doc.checkObject(t, "ConsoleOutput", line)
				seen = seen || (frame["type"] == want && frame["text"] != "")
			}
			exit := doc.checkObject(t, "ConsoleExit", lines[len(lines)-2])
			if !seen || exit["code"] != float64(tc.exit) {
				t.Fatalf("expected %s then exit %d", want, tc.exit)
			}
		})
	}
}

package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPodDetailReadErrors(t *testing.T) {
	for _, code := range []int{401, 403, 404, 429, 503, 504} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/v1/namespaces/prod/pods/api" {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(code)
				_, _ = fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"private upstream details","code":%d}`, code)
			}))
			r := httptest.NewRequest("GET", "/api/namespaces/prod/pods/api", nil)
			r.Header.Set("X-Kview-Context", "selected")
			r.Header.Set("Authorization", "Bearer "+testToken)
			w := httptest.NewRecorder()
			s.Router().ServeHTTP(w, r)
			if w.Code != code || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "request failed") {
				t.Fatalf("expected safe HTTP %d, got %d: %s", code, w.Code, w.Body.String())
			}
		})
	}
}

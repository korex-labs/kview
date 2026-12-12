package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/console"
	"io"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/client-go/rest"
	"net/http"
	"strings"
)

type consoleOutput struct {
	kind string
	emit func(any) error
}

func (s consoleOutput) Write(p []byte) (int, error) {
	if err := s.emit(struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}{s.kind, string(p)}); err != nil {
		return 0, err
	}
	return len(p), nil
}
func (s *Server) consoleConfig(w http.ResponseWriter, r *http.Request) (*rest.Config, bool) {
	if s.token == "" || r.Header.Get("Authorization") != "Bearer "+s.token {
		writeErrorResponse(w, 401, "bearer header required")
		return nil, false
	}
	name := r.Header.Get("X-Kview-Context")
	if r.URL.RawQuery != "" || len(r.Header.Values("X-Kview-Context")) != 1 || strings.TrimSpace(name) == "" {
		writeErrorResponse(w, 400, "one explicit context and no query required")
		return nil, false
	}
	if s.mgr == nil {
		writeErrorResponse(w, 503, "context registry unavailable")
		return nil, false
	}
	cfg, err := s.mgr.RESTConfigForContext(name)
	if errors.Is(err, cluster.ErrUnknownContext) {
		writeErrorResponse(w, 404, "unknown context")
		return nil, false
	}
	if err != nil {
		writeErrorResponse(w, 503, "context unavailable")
		return nil, false
	}
	return cfg, true
}

func (s *Server) consoleResources(w http.ResponseWriter, r *http.Request) {
	cfg, ok := s.consoleConfig(w, r)
	if !ok {
		return
	}
	if r.Body != http.NoBody {
		writeErrorResponse(w, 400, "no body permitted")
		return
	}
	names, err := console.Resources(r.Context(), cfg)
	if err != nil {
		writeErrorResponse(w, 502, "cluster discovery unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(struct {
		Resources []string `json:"resources"`
	}{names})
}

func (s *Server) runConsole(w http.ResponseWriter, r *http.Request) {
	cfg, ok := s.consoleConfig(w, r)
	if !ok {
		return
	}
	var body struct {
		Namespace *string `json:"namespace"`
		Line      *string `json:"line"`
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	d.DisallowUnknownFields()
	if d.Decode(&body) != nil || body.Namespace == nil || body.Line == nil || d.Decode(new(any)) != io.EOF {
		writeErrorResponse(w, 400, "invalid console request")
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	ctl := http.NewResponseController(w)
	if ctl.Flush() != nil {
		return
	}
	enc := json.NewEncoder(w)
	emit := func(event any) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := enc.Encode(event)
		if err == nil {
			err = ctl.Flush()
		}
		if err != nil {
			cancel()
		}
		return err
	}
	out := consoleOutput{"stdout", emit}
	stderr := consoleOutput{"stderr", emit}
	ns := *body.Namespace
	if ns == "" {
		ns = "default"
	}
	code := 0
	if err := console.Run(ctx, cfg, ns, *body.Line, genericiooptions.IOStreams{Out: out, ErrOut: stderr}); err != nil {
		code = 1
		fmt.Fprintln(stderr, err)
	}
	_ = emit(struct {
		Type string `json:"type"`
		Code int    `json:"code"`
	}{"exit", code})
}

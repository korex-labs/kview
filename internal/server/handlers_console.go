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
	"sync"
	"unicode/utf8"
)

type consoleOutput struct {
	kind string
	emit func(any) error
	mu   sync.Mutex // serialize writes to this stream, including its UTF-8 tail
	tail []byte     // incomplete UTF-8 rune, at most three bytes
}

// Even at encoding/json's worst expansion (six bytes per input byte), the
// envelope plus escaped text stays below the UI's 1 MiB per-line limit.
const consoleChunk = 64 << 10

func (s *consoleOutput) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	written := 0
	for len(p) > 0 {
		n := min(len(p), consoleChunk-len(s.tail))
		chunk := p[:n]
		if len(s.tail) > 0 {
			chunk = append(s.tail, chunk...)
		}
		end := len(chunk)
		// Inspect only the last possible partial rune. Malformed bytes retain
		// encoding/json's normal replacement behavior; they cannot stall writes.
		for i := end - 1; i >= max(0, end-utf8.UTFMax+1); i-- {
			if utf8.RuneStart(chunk[i]) {
				if !utf8.FullRune(chunk[i:]) {
					end = i
				}
				break
			}
		}
		if end > 0 {
			if err := s.send(chunk[:end]); err != nil {
				return written, err
			}
		}
		s.tail = append(s.tail[:0], chunk[end:]...)
		written += n
		p = p[n:]
	}
	return written, nil
}

func (s *consoleOutput) finish() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.tail) == 0 {
		return nil
	}
	return s.send(s.tail)
}

func (s *consoleOutput) send(p []byte) error {
	return s.emit(struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}{s.kind, string(p)})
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

func (s *Server) consoleNames(w http.ResponseWriter, r *http.Request) {
	cfg, ok := s.consoleConfig(w, r)
	if !ok {
		return
	}
	var body struct{ Namespace, Resource string }
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	d.DisallowUnknownFields()
	if d.Decode(&body) != nil || body.Namespace == "" || body.Resource == "" || d.Decode(new(any)) != io.EOF {
		writeErrorResponse(w, 400, "expected namespace and resource")
		return
	}
	names, err := console.Names(r.Context(), cfg, body.Namespace, body.Resource)
	if err != nil {
		writeErrorResponse(w, 502, "name lookup unavailable")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string][]string{"names": names})
}

// JSON can expand a single byte to six (\uXXXX). Reserve room for the
// namespace and framing independently of the decoded UTF-8 command limit.
const consoleLineBytes = 8192
const consoleRequestBytes = 6*consoleLineBytes + 1024

func (s *Server) runConsole(w http.ResponseWriter, r *http.Request) {
	cfg, ok := s.consoleConfig(w, r)
	if !ok {
		return
	}
	var body struct {
		Namespace *string `json:"namespace"`
		Line      *string `json:"line"`
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, consoleRequestBytes))
	d.DisallowUnknownFields()
	if d.Decode(&body) != nil || body.Namespace == nil || body.Line == nil || d.Decode(new(any)) != io.EOF {
		writeErrorResponse(w, 400, "invalid console request")
		return
	}
	if len(*body.Line) > consoleLineBytes {
		writeErrorResponse(w, http.StatusRequestEntityTooLarge, "command exceeds 8192 UTF-8 bytes")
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
	var mu sync.Mutex // stdout and stderr share one encoder and response writer
	emit := func(event any) error {
		mu.Lock()
		defer mu.Unlock()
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
	out := &consoleOutput{kind: "stdout", emit: emit}
	stderr := &consoleOutput{kind: "stderr", emit: emit}
	ns := *body.Namespace
	if ns == "" {
		ns = "default"
	}
	code := 0
	if err := console.Run(ctx, cfg, ns, *body.Line, genericiooptions.IOStreams{Out: out, ErrOut: stderr}); err != nil {
		code = 1
		if _, writeErr := fmt.Fprintln(stderr, err); writeErr != nil {
			return
		}
	}
	if out.finish() != nil || stderr.finish() != nil {
		return
	}
	_ = emit(struct {
		Type string `json:"type"`
		Code int    `json:"code"`
	}{"exit", code})
}

package server

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
)

const (
	exportSourceBytes   = 8 << 20
	exportTotalBytes    = 32 << 20
	exportMaxContainers = 32
)

var (
	errExportSourceSize = errors.New("per-source log export byte limit exceeded")
	errExportTotalSize  = errors.New("total log export byte limit exceeded")
)

// Compare the selected slots across the two Pod reads. Status can lag the
// log endpoint; matching observations do not constitute a snapshot.
type exportIdentity struct {
	present                    bool
	restarts                   int32
	current, terminated, prior string
	started, priorFinished     time.Time
}

func logExportIdentity(pod *v1.Pod, name string) exportIdentity {
	for _, statuses := range [][]v1.ContainerStatus{pod.Status.ContainerStatuses, pod.Status.InitContainerStatuses, pod.Status.EphemeralContainerStatuses} {
		for i := range statuses {
			c := &statuses[i]
			if c.Name != name {
				continue
			}
			id := exportIdentity{present: true, restarts: c.RestartCount, current: c.ContainerID}
			if running := c.State.Running; running != nil {
				id.started = running.StartedAt.UTC()
			}
			if term := c.State.Terminated; term != nil {
				id.terminated = term.ContainerID
				id.started = term.StartedAt.UTC()
			}
			if prior := c.LastTerminationState.Terminated; prior != nil {
				id.prior = prior.ContainerID
				id.priorFinished = prior.FinishedAt.UTC()
			}
			return id
		}
	}
	return exportIdentity{}
}

type logExport struct {
	uid        string
	containers []string
	instances  []string
	lines      int64
	from, to   time.Time
}

func parseLogExport(raw string) (logExport, error) {
	var e logExport
	invalid := errors.New("invalid log download options")
	q, err := url.ParseQuery(raw)
	if err != nil {
		return e, invalid
	}
	for k, v := range q {
		switch k {
		case "container":
		case "uid", "instance", "range", "lines", "from", "to":
			if len(v) != 1 {
				return e, invalid
			}
		default:
			return e, invalid
		}
	}
	e.uid = q.Get("uid")
	e.containers = q["container"]
	if strings.TrimSpace(e.uid) == "" || len(e.containers) == 0 || len(e.containers) > exportMaxContainers {
		return e, invalid
	}
	seen := map[string]bool{}
	for _, c := range e.containers {
		if len(validation.IsDNS1123Label(c)) != 0 || seen[c] {
			return e, invalid
		}
		seen[c] = true
	}
	switch q.Get("instance") {
	case "current", "previous":
		e.instances = []string{q.Get("instance")}
	case "both":
		e.instances = []string{"current", "previous"}
	default:
		return e, invalid
	}
	switch q.Get("range") {
	case "lines":
		e.lines, err = strconv.ParseInt(q.Get("lines"), 10, 64)
		if err != nil || e.lines < 1 || e.lines > 100000 || q.Has("from") || q.Has("to") {
			return e, invalid
		}
	case "time":
		parse := func(s string) (time.Time, error) {
			t, err := time.Parse(time.RFC3339Nano, s)
			_, off := t.Zone()
			if off != 0 {
				return time.Time{}, invalid
			}
			return t, err
		}
		e.from, err = parse(q.Get("from"))
		if err != nil || e.from.IsZero() {
			return e, invalid
		}
		e.to, err = parse(q.Get("to"))
		if err != nil || e.to.Before(e.from) || q.Has("lines") {
			return e, invalid
		}
	case "all":
		if q.Has("lines") || q.Has("from") || q.Has("to") {
			return e, invalid
		}
	default:
		return e, invalid
	}
	return e, nil
}

// Filter in place. Never trim application whitespace or invent a final newline.
func (e logExport) selectTime(ctx context.Context, data []byte) ([]byte, error) {
	out := data[:0]
	for len(data) > 0 {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		n := bytes.IndexByte(data, '\n') + 1
		if n == 0 {
			n = len(data)
		}
		line := data[:n]
		data = data[n:]
		prefix, payload, ok := bytes.Cut(line, []byte(" "))
		if !ok {
			return nil, errors.New("missing Kubernetes timestamp")
		}
		stamp, err := time.Parse(time.RFC3339Nano, string(prefix))
		if err != nil {
			return nil, errors.New("invalid Kubernetes timestamp")
		}
		if !stamp.Before(e.from) && !stamp.After(e.to) {
			out = append(out, payload...)
		}
	}
	return out, nil
}

func (s *Server) downloadPodLogs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	contextName := r.Header.Get("X-Kview-Context")
	ns, name := chi.URLParam(r, "ns"), chi.URLParam(r, "name")
	e, err := parseLogExport(r.URL.RawQuery)
	if err != nil || len(r.Header.Values("X-Kview-Context")) != 1 || contextName == "" || contextName != strings.TrimSpace(contextName) || len(validation.IsDNS1123Label(ns)) != 0 || len(validation.IsDNS1123Subdomain(name)) != 0 {
		writeErrorResponse(w, 400, "invalid log download request")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	clients, _, err := s.mgr.GetClientsForContext(ctx, contextName)
	if err != nil {
		writeErrorResponse(w, 400, "context unavailable")
		return
	}
	pods := clients.Clientset.CoreV1().Pods(ns)
	verify := func() *v1.Pod {
		pod, err := pods.Get(ctx, name, metav1.GetOptions{})
		if ctx.Err() != nil {
			writeErrorResponse(w, 504, "log download cancelled or timed out")
			return nil
		}
		if err != nil {
			status, _ := mapKubeError(err)
			writeErrorResponse(w, status, "Pod unavailable")
			return nil
		}
		if string(pod.UID) != e.uid {
			writeErrorResponse(w, 409, "Pod identity changed")
			return nil
		}
		return pod
	}
	pod := verify()
	if pod == nil {
		return
	}
	members := map[string]bool{}
	for _, c := range pod.Spec.Containers {
		members[c.Name] = true
	}
	for _, c := range pod.Spec.InitContainers {
		members[c.Name] = true
	}
	for _, c := range pod.Spec.EphemeralContainers {
		members[c.Name] = true
	}
	for _, c := range e.containers {
		if !members[c] {
			writeErrorResponse(w, 400, "unknown Pod container")
			return
		}
	}
	multi := len(e.instances)*len(e.containers) > 1
	var buf bytes.Buffer
	var archive *zip.Writer
	if multi {
		archive = zip.NewWriter(&buf)
	}
	add := func(filename string, data []byte) error {
		if !multi {
			_, err := buf.Write(data)
			return err
		}
		entry, err := archive.CreateHeader(&zip.FileHeader{Name: filename, Method: zip.Store})
		if err == nil {
			_, err = entry.Write(data)
		}
		return err
	}
	remaining := int64(exportTotalBytes)
	var failed strings.Builder
	success := 0
	status := http.StatusBadGateway
	filename := ""
	for _, c := range e.containers {
		for _, instance := range e.instances {
			limit := min(int64(exportSourceBytes), remaining)
			probe := limit + 1
			opts := &v1.PodLogOptions{Container: c, Previous: instance == "previous", LimitBytes: &probe}
			if e.lines > 0 {
				opts.TailLines = &e.lines
			}
			if !e.from.IsZero() {
				since := metav1.NewTime(e.from.Truncate(time.Second))
				opts.SinceTime = &since
				opts.Timestamps = true
			}
			reader, err := pods.GetLogs(name, opts).Stream(ctx)
			var data []byte
			reason := "source unavailable"
			if err == nil {
				data, err = io.ReadAll(io.LimitReader(reader, probe))
				_ = reader.Close()
				// Charge raw bytes, including timestamps and out-of-range lines.
				// Even an early interval cannot be certified from a truncated read.
				n := int64(len(data))
				switch {
				case n > remaining:
					err = errExportTotalSize
				case n > exportSourceBytes:
					err = errExportSourceSize
				}
				remaining -= min(remaining, n)
				if err == nil && opts.Timestamps {
					data, err = e.selectTime(ctx, data)
					if err != nil {
						reason = "invalid timestamped source"
					}
				}
			}
			if ctx.Err() != nil {
				writeErrorResponse(w, 504, "log download cancelled or timed out")
				return
			}
			filename = c + "-" + instance + ".log"
			if err != nil {
				if errors.Is(err, errExportSourceSize) || errors.Is(err, errExportTotalSize) {
					status = 413
					reason = err.Error()
				} else if status != 413 {
					status, _ = mapKubeError(err)
				}
				fmt.Fprintf(&failed, "%s: %s\n", filename, reason)
				continue
			}
			if err := add(filename, data); err != nil {
				writeErrorResponse(w, 500, "cannot assemble download")
				return
			}
			success++
		}
	}
	if success == 0 {
		writeErrorResponse(w, status, "no complete log sources: "+failed.String())
		return
	}
	after := verify()
	if after == nil {
		return
	}
	for _, c := range e.containers {
		if logExportIdentity(pod, c) != logExportIdentity(after, c) {
			writeErrorResponse(w, 409, "container instance changed during log download; retry")
			return
		}
	}
	contentType := "text/plain"
	if multi {
		filename = name + "-logs.zip"
		contentType = "application/zip"
		if failed.Len() > 0 {
			if err := add("errors.txt", []byte(failed.String())); err != nil {
				writeErrorResponse(w, 500, "cannot assemble report")
				return
			}
		}
		if err := archive.Close(); err != nil {
			writeErrorResponse(w, 500, "cannot finalize download")
			return
		}
	}
	if ctx.Err() != nil {
		writeErrorResponse(w, 504, "log download cancelled or timed out")
		return
	}
	if failed.Len() > 0 {
		w.Header().Set("X-Kview-Export-Partial", "true")
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	_, _ = w.Write(buf.Bytes())
}

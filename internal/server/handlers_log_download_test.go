package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const downloadPath = "/api/namespaces/prod/pods/api/logs/download?"
const downloadOne = "uid=u&container=app&instance=current&range=all"

func exportPod(w http.ResponseWriter, uid string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = fmt.Fprintf(w, `{"kind":"Pod","apiVersion":"v1","metadata":{"uid":%q},"spec":{"containers":[{"name":"app"},{"name":"extra"},{"name":"other"}],"initContainers":[{"name":"init"}],"ephemeralContainers":[{"name":"debug"}]}}`, uid)
}
func exportRequest(ctx context.Context, query, cluster, token string) *http.Request {
	r := httptest.NewRequestWithContext(ctx, "GET", downloadPath+query, nil)
	r.Header.Set("X-Kview-Context", cluster)
	r.Header.Set("Authorization", "Bearer "+token)
	return r
}
func TestLogDownloadDetailSources(t *testing.T) {
	s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/namespaces/prod/pods/api" {
			exportPod(w, "u")
			return
		}
		http.NotFound(w, r)
	}))
	policy := s.dp.EffectivePolicy("selected")
	policy.Metrics.Enabled = false
	s.dp.(*stubDataplane).SetPolicy(policy)
	r := httptest.NewRequest("GET", "/api/namespaces/prod/pods/api", nil)
	r.Header = exportRequest(t.Context(), "", "selected", testToken).Header
	w := httptest.NewRecorder()
	s.Router().ServeHTTP(w, r)
	var response struct {
		Item struct {
			Init []string `json:"initContainerNames"`
		} `json:"item"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || !reflect.DeepEqual(response.Item.Init, []string{"init"}) {
		t.Fatalf("detail did not expose init source: status %d", w.Code)
	}
}

func TestLogDownloadSources(t *testing.T) {
	for _, mode := range []string{"lines", "time", "all"} {
		t.Run(mode, func(t *testing.T) {
			calls := map[string]int{}
			s, _, wrong := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" {
					t.Errorf("unexpected %s", r.Method)
				}
				switch r.URL.Path {
				case "/api/v1/namespaces/prod/pods/api":
					exportPod(w, "u")
				case "/api/v1/namespaces/prod/pods/api/log":
					q := r.URL.Query()
					if q.Has("follow") || q.Get("limitBytes") == "" {
						t.Errorf("unbounded query %v", q)
					}
					key := q.Get("container") + "-current"
					if q.Get("previous") == "true" {
						key = q.Get("container") + "-previous"
					}
					calls[key]++
					if (mode == "lines") != (q.Get("tailLines") == "3") || (mode == "time") != (q.Get("timestamps") == "true") || (mode == "time") != q.Has("sinceTime") {
						t.Errorf("wrong range: %v", q)
					}
					if key == "debug-previous" {
						http.Error(w, "private upstream body", 400)
						return
					}
					if mode == "time" {
						_, _ = fmt.Fprintf(w, "2020-01-01T00:00:00Z before\n2020-01-01T00:00:00.1Z  %s\n2020-01-01T00:00:01Z end\r\n2020-01-01T00:00:02Z after", key)
					} else {
						_, _ = fmt.Fprint(w, key)
					}
				default:
					t.Errorf("unexpected %s", r.URL.Path)
				}
			}))
			q := "uid=u&container=init&container=debug&instance=both&range=" + mode
			if mode == "lines" {
				q += "&lines=3"
			}
			if mode == "time" {
				q += "&from=2020-01-01T00:00:00.1Z&to=2020-01-01T00:00:01Z"
			}
			w := httptest.NewRecorder()
			s.Router().ServeHTTP(w, exportRequest(t.Context(), q, "selected", testToken))
			if w.Code != 200 || w.Header().Get("X-Kview-Export-Partial") != "true" || wrong.Load() != 0 || s.mgr.ActiveContext() != "other" || w.Header().Get("Content-Type") != "application/zip" {
				t.Fatalf("status %d headers %v", w.Code, w.Header())
			}
			z, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
			if err != nil {
				t.Fatal(err)
			}
			got := map[string]string{}
			for _, f := range z.File {
				r, err := f.Open()
				if err != nil {
					t.Fatal(err)
				}
				data, err := io.ReadAll(r)
				_ = r.Close()
				if err != nil {
					t.Fatal(err)
				}
				got[f.Name] = string(data)
			}
			want := map[string]string{"errors.txt": "debug-previous.log: source unavailable\n"}
			for _, key := range []string{"init-current", "init-previous", "debug-current", "debug-previous"} {
				if calls[key] != 1 {
					t.Errorf("calls %v", calls)
				}
				if key != "debug-previous" {
					v := key
					if mode == "time" {
						v = " " + key + "\nend\r\n"
					}
					want[key+".log"] = v
				}
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("entries %v", got)
			}
		})
	}
}
func TestLogDownloadIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, cluster, token, query string
		status, logs                int
	}{
		{"unauthorized", "selected", "bad", downloadOne, 401, 0}, {"no context", "", testToken, downloadOne, 400, 0}, {"unknown context", "missing", testToken, downloadOne, 400, 0}, {"no uid", "selected", testToken, strings.Replace(downloadOne, "uid=u", "uid=", 1), 400, 0}, {"old uid", "selected", testToken, strings.Replace(downloadOne, "uid=u", "uid=old", 1), 409, 0}, {"unknown container", "selected", testToken, strings.Replace(downloadOne, "app", "bogus", 1), 400, 0}, {"replacement during export", "selected", testToken, downloadOne, 409, 1}, {"all unavailable", "selected", testToken, downloadOne, 403, 1}} {
		t.Run(tc.name, func(t *testing.T) {
			var logs atomic.Int32
			s, _, wrong := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/log") {
					logs.Add(1)
					if tc.status == 403 {
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(403)
						_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`)
					} else {
						_, _ = fmt.Fprint(w, "sensitive-content")
					}
					return
				}
				uid := "u"
				if logs.Load() > 0 {
					uid = "new"
				}
				exportPod(w, uid)
			}))
			w := httptest.NewRecorder()
			s.Router().ServeHTTP(w, exportRequest(t.Context(), tc.query, tc.cluster, tc.token))
			if w.Code != tc.status || int(logs.Load()) != tc.logs || wrong.Load() != 0 || w.Header().Get("Content-Disposition") != "" || strings.Contains(w.Body.String(), "sensitive-content") {
				t.Fatalf("status=%d logs=%d body=%s", w.Code, logs.Load(), w.Body.String())
			}
		})
	}
}
func TestLogDownloadSameUIDRestart(t *testing.T) {
	for _, tc := range []struct {
		container, instance, group, before, after string
		status                                    int
	}{
		{"app", "both", "containerStatuses", `"restartCount":1`, `"restartCount":2`, 409},
		{"init", "current", "initContainerStatuses", `"containerID":"old"`, `"containerID":"new"`, 409},
		{"debug", "previous", "ephemeralContainerStatuses", `"lastState":{"terminated":{"containerID":"old"}}`, `"lastState":{"terminated":{"containerID":"new"}}`, 409},
		{"app", "current", "containerStatuses", `"ready":false`, `"ready":true`, 200},
	} {
		t.Run(tc.container+"-"+tc.instance, func(t *testing.T) {
			var logs atomic.Int32
			s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/log") {
					logs.Add(1)
					_, _ = fmt.Fprint(w, "private-log")
					return
				}
				fields := tc.before
				if logs.Load() > 0 {
					fields = tc.after
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, `{"kind":"Pod","apiVersion":"v1","metadata":{"uid":"u"},"spec":{"containers":[{"name":"app"}],"initContainers":[{"name":"init"}],"ephemeralContainers":[{"name":"debug"}]},"status":{%q:[{"name":%q,%s}]}}`, tc.group, tc.container, fields)
			}))
			w := httptest.NewRecorder()
			q := "uid=u&container=" + tc.container + "&instance=" + tc.instance + "&range=all"
			s.Router().ServeHTTP(w, exportRequest(t.Context(), q, "selected", testToken))
			if w.Code != tc.status || logs.Load() == 0 {
				t.Fatalf("status %d logs %d", w.Code, logs.Load())
			}
			if tc.status == 409 && (w.Header().Get("Content-Disposition") != "" || strings.Contains(w.Body.String(), "private-log") || !strings.Contains(w.Body.String(), "instance changed")) {
				t.Fatal("expected explicit conflict without attachment or log data")
			}
		})
	}
}

func TestLogDownloadEarlyRangeLimit(t *testing.T) {
	const prefix = "2020-01-01T00:00:00Z early\n2020-01-01T00:00:02Z "
	data := append([]byte(prefix), bytes.Repeat([]byte("x"), exportSourceBytes+1-len(prefix))...)
	s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/log") {
			exportPod(w, "u")
			return
		}
		_, _ = w.Write(data)
	}))
	w := httptest.NewRecorder()
	q := "uid=u&container=app&instance=current&range=time&from=2020-01-01T00:00:00Z&to=2020-01-01T00:00:01Z"
	s.Router().ServeHTTP(w, exportRequest(t.Context(), q, "selected", testToken))
	if w.Code != 413 || !strings.Contains(w.Body.String(), "per-source") || strings.Contains(w.Body.String(), "early") || w.Header().Get("Content-Disposition") != "" {
		t.Fatalf("expected source limit before filtering, status %d", w.Code)
	}
}

func TestLogDownloadLimits(t *testing.T) {
	for _, tc := range []struct {
		name   string
		n      int
		status int
	}{{"exact", exportSourceBytes, 200}, {"extra byte", exportSourceBytes + 1, 413}} {
		t.Run(tc.name, func(t *testing.T) {
			data := bytes.Repeat([]byte("x"), tc.n)
			s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/log") {
					_, _ = w.Write(data)
				} else {
					exportPod(w, "u")
				}
			}))
			w := httptest.NewRecorder()
			s.Router().ServeHTTP(w, exportRequest(t.Context(), downloadOne, "selected", testToken))
			if w.Code != tc.status {
				t.Fatalf("status %d", w.Code)
			}
			if tc.status == 200 && (!bytes.Equal(w.Body.Bytes(), data) || w.Header().Get("Content-Type") != "text/plain" || w.Header().Get("Content-Disposition") != `attachment; filename="app-current.log"` || w.Header().Get("Cache-Control") != "no-store") {
				t.Fatal("wrong attachment")
			}
		})
	}
}
func TestLogDownloadAggregateLimit(t *testing.T) {
	const prefix = "2020-01-01T00:00:02Z "
	data := append([]byte(prefix), bytes.Repeat([]byte("x"), exportSourceBytes-len(prefix))...)
	s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/log") {
			exportPod(w, "u")
			return
		}
		if r.URL.Query().Get("container") == "debug" {
			if r.URL.Query().Get("limitBytes") != "1" {
				t.Error("aggregate budget not exhausted")
			}
			_, _ = fmt.Fprint(w, "x")
			return
		}
		_, _ = w.Write(data)
	}))
	w := httptest.NewRecorder()
	q := "uid=u&container=app&container=extra&container=other&container=init&container=debug&instance=current&range=time&from=2020-01-01T00:00:00Z&to=2020-01-01T00:00:01Z"
	s.Router().ServeHTTP(w, exportRequest(t.Context(), q, "selected", testToken))
	if w.Code != 200 || w.Header().Get("X-Kview-Export-Partial") != "true" {
		t.Fatalf("status %d", w.Code)
	}
	z, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var total uint64
	var report string
	for _, f := range z.File {
		if f.Name == "debug-current.log" {
			t.Fatal("silently truncated entry")
		}
		if f.Name == "errors.txt" {
			r, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			b, err := io.ReadAll(r)
			_ = r.Close()
			if err != nil {
				t.Fatal(err)
			}
			report = string(b)
		} else {
			total += f.UncompressedSize64
		}
	}
	if len(z.File) != 5 || total != 0 || report != "debug-current.log: total log export byte limit exceeded\n" {
		t.Fatalf("total %d report %q", total, report)
	}
}

func TestLogDownloadInvalidRange(t *testing.T) {
	for _, suffix := range []string{"lines&lines=0", "lines&lines=100001", "lines&lines=1&lines=2", "all&lines=1", "all&follow=true", "time&from=2020-01-02T00:00:00Z&to=2020-01-01T00:00:00Z", "time&from=2020-01-01T00:00:00-03:00&to=2020-01-02T00:00:00Z"} {
		if _, err := parseLogExport("uid=u&container=app&instance=current&range=" + suffix); err == nil {
			t.Errorf("accepted %s", suffix)
		}
	}
}

func TestLogDownloadCancel(t *testing.T) {
	started, stopped := make(chan struct{}), make(chan struct{})
	var logs atomic.Int32
	s, _, _ := newLogsTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/log") {
			exportPod(w, "u")
			return
		}
		switch logs.Add(1) {
		case 1:
			_, _ = fmt.Fprint(w, "private-log")
			return
		case 2:
		default:
			t.Error("continued after cancellation")
			return
		}
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		close(started)
		select {
		case <-r.Context().Done():
			close(stopped)
		case <-time.After(5 * time.Second):
		}
	}))
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	w := httptest.NewRecorder()
	go func() {
		defer close(done)
		s.Router().ServeHTTP(w, exportRequest(ctx, downloadOne+"&container=extra&container=other", "selected", testToken))
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("no upstream read")
	}
	cancel()
	for _, c := range []chan struct{}{done, stopped} {
		select {
		case <-c:
		case <-time.After(3 * time.Second):
			t.Fatal("cancel failed")
		}
	}
	if w.Code != 504 || logs.Load() != 2 || w.Header().Get("Content-Disposition") != "" || w.Header().Get("X-Kview-Export-Partial") != "" || strings.Contains(w.Body.String(), "private-log") {
		t.Fatalf("cancelled download returned status %d headers %v", w.Code, w.Header())
	}
}

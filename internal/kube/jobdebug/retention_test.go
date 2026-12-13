package jobdebug

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

func TestDebugLineBound(t *testing.T) {
	s := &Session{}
	exact := strings.Repeat("a", maxLineBytes)
	wide := strings.Repeat("界", maxLineBytes)
	s.readLogs(context.Background(), strings.NewReader(exact+"\r\n"+wide+"\n\nend"), "p", "c", false)
	s.readLogs(context.Background(), strings.NewReader(exact+"x"), "p", "c", true)
	if len(s.records) != 4 || s.records[0].Line != exact || s.records[2].Line != "end" || !strings.HasPrefix(s.records[3].Line, "[previous] ") {
		t.Fatalf("incorrect line boundaries or prefix: %d records", len(s.records))
	}
	for _, i := range []int{1, 3} {
		line := s.records[i].Line
		if !utf8.ValidString(line) || len(line) > maxLineBytes || !strings.HasSuffix(line, truncated) {
			t.Fatalf("invalid truncation at index %d (%d bytes)", i, len(line))
		}
	}
}

func TestDebugSyntheticBurstBytes(t *testing.T) {
	s := &Session{}
	// Each synthetic record has exactly 64 KiB of string data, including type.
	line := strings.Repeat("x", maxLineBytes-len("log"))
	const n = 8 * maxSessionBytes / maxLineBytes
	peak := 0
	for i := 1; i <= n; i++ {
		s.append(Record{Type: "log", Line: line})
		actual := 0
		for _, rec := range s.records { // include stale slots, not just the live range
			actual += len(rec.Type) + len(rec.Line)
		}
		peak = max(peak, actual)
		if actual != min(i*maxLineBytes, maxSessionBytes) || s.retainedBytes != actual {
			t.Fatalf("append %d: stored=%d charged=%d", i, actual, s.retainedBytes)
		}
	}
	t.Logf("input_bytes=%d peak_retained_bytes=%d retained_bytes=%d evicted=%d", n*maxLineBytes, peak, s.retainedBytes, s.first)
	s.append(Record{Type: "event", Message: line + "long message", Reason: line, InvolvedName: line})
	if s.first != n-maxSessionBytes/maxLineBytes+3 || s.retainedBytes > maxSessionBytes || !strings.HasSuffix(s.records[len(s.records)-1].Message, truncated) {
		t.Fatal("large event did not evict multiple records or truncate message")
	}
}

func TestDebugSlowReaderAndReconnect(t *testing.T) {
	s := &Session{}
	s.append(Record{Type: "log", Line: "first"})
	blocked, release := make(chan struct{}), make(chan struct{})
	done := make(chan []Record, 1)
	go func() {
		var got []Record
		s.stream(context.Background(), func(rec Record) error {
			if len(got) == 0 {
				close(blocked)
				<-release
			}
			got = append(got, rec)
			return nil
		})
		done <- got
	}()
	<-blocked
	produced := make(chan struct{})
	go func() {
		s.append(Record{Type: "status", Phase: "failed"})
		s.append(Record{Type: "status", Phase: "capturing"})
		for i := range 2 * maxRecords {
			s.append(Record{Type: "log", Line: fmt.Sprint(i)})
		}
		s.close()
		s.append(Record{Type: "status", Phase: "running"})
		close(produced)
	}()
	select {
	case <-produced:
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("reader blocked producer")
	}
	close(release)
	check := func(got []Record, omitted int) {
		t.Helper()
		if len(got) != maxRecords+1 || got[0].Reason != "OutputOmitted" || got[0].Message != fmt.Sprintf("%d earlier debug records omitted", omitted) || got[maxRecords].Phase != "failed" {
			t.Fatalf("bad gap or terminal status (%d records)", len(got))
		}
		for i := 1; i < maxRecords; i++ {
			if got[i].Line != fmt.Sprint(maxRecords+i) {
				t.Fatalf("out of order at %d: %q", i, got[i].Line)
			}
		}
	}
	got := <-done
	if len(got) == 0 || got[0].Line != "first" {
		t.Fatal("lost in-flight record")
	}
	check(got[1:], maxRecords+2)
	srv, url := wsTestServer(t, func(conn *websocket.Conn) { s.Stream(context.Background(), conn) })
	defer srv.Close()
	for range 2 {
		check(wsCollect(t, url), maxRecords+3)
	}
}

func TestDebugCancelDuringReplay(t *testing.T) {
	for _, phase := range []string{"failed", "stopped", "succeeded"} {
		s := &Session{}
		s.append(Record{Type: "status", Phase: phase})
		s.append(Record{Type: "status", Phase: "capturing"})
		s.close()
		ctx, cancel := context.WithCancel(context.Background())
		writes := 0
		s.stream(ctx, func(Record) error {
			writes++
			cancel()
			return nil
		})
		cancel()
		if writes != 1 || len(s.records) != 2 || s.records[1].Phase != phase {
			t.Fatalf("%s: writes=%d records=%v", phase, writes, s.records)
		}
	}
}

package server

import (
	"context"
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"
)

func TestHistorySettingsCurrentMutationOnly(t *testing.T) {
	s, h := newTestServer(t)
	if err := s.initializeHistorySettings(context.Background(), filepath.Join(t.TempDir(), "history")); err != nil {
		t.Fatal(err)
	}
	defer s.CloseLocalHistory()
	base := map[string]any{"scope": "context", "revision": 0, "globalRevision": 0}
	before := s.historySettings.Clone()
	for _, field := range []string{"scope", "revision", "globalRevision"} {
		for _, null := range []bool{false, true} {
			obj := map[string]any{}
			for k, v := range base {
				obj[k] = v
			}
			if null {
				obj[field] = nil
			} else {
				delete(obj, field)
			}
			raw, _ := json.Marshal(obj)
			if w := historySettingsRequest(h, "POST", "test-context", string(raw)); w.Code != 400 {
				t.Fatal(field, w.Code, w.Body.String())
			}
		}
	}
	for _, field := range []string{"cluster", "nodes", "signalEpoch", "namespaceMode", "namespaces", "context", "policy"} {
		obj := map[string]any{}
		for k, v := range base {
			obj[k] = v
		}
		obj[field] = nil
		raw, _ := json.Marshal(obj)
		if w := historySettingsRequest(h, "POST", "test-context", string(raw)); w.Code != 400 {
			t.Fatal(field, w.Code, w.Body.String())
		}
	}
	if !reflect.DeepEqual(before, s.historySettings) {
		t.Fatal("rejected mutation persisted")
	}
	// Released clients cannot opt in via a sparse or mixed-format POST, even
	// with current revisions. Rejections at both scopes leave settings unchanged.
	for _, scope := range []string{"context", "global"} {
		for _, fields := range []string{`"enabled":true`, `"signalHistory":true`, `"enabled":true,"signalHistory":true`, `"enabled":false,"recordHistory":true`} {
			w := historySettingsRequest(h, "POST", "test-context", `{"scope":"`+scope+`","globalRevision":0,"revision":0,`+fields+`}`)
			if w.Code != 400 || !reflect.DeepEqual(before, s.historySettings) || len(s.historyCollectors) != 0 {
				t.Fatal(scope, fields, w.Code)
			}
		}
	}
}

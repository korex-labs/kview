package localhistory

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestHistoryMigrationConsentMatrix(t *testing.T) {
	for _, g := range []bool{false, true} {
		for _, i := range []bool{false, true} {
			for _, c := range []*bool{nil, new(false), new(true)} {
				for _, v := range []*bool{nil, new(false), new(true)} {
					override := map[string]any{"retentionDays": 90, "maxRetainedMiB": 128}
					wantC, wantI := g, i
					if c != nil {
						override["enabled"] = *c
						wantC = *c
					}
					if v != nil {
						override["signalHistory"] = *v
						wantI = *v
					}
					fields, err := json.Marshal(override)
					if err != nil {
						t.Fatal(err)
					}
					raw := fmt.Sprintf(`{"revision":13,"global":{"enabled":%t,"signalHistory":%t,"retentionDays":30,"maxRetainedMiB":512},"contexts":{"a":{"signalEpoch":"prior","binding":15,"revision":11}},"contextOverrides":{"a":%s}}`, g, i, fields)
					dir := filepath.Join(t.TempDir(), "history")
					if err := os.Mkdir(dir, 0700); err != nil {
						t.Fatal(err)
					}
					path := filepath.Join(dir, "settings.json")
					if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
						t.Fatal(err)
					}
					s, err := LoadSettings(dir)
					if err != nil {
						t.Fatal(err)
					}
					p := s.Effective("a")
					if p.Enabled != (wantC && wantI) || s.Global.Enabled != (g && i) || s.Effective("new").Enabled != (g && i) || p.RetentionDays != 90 || p.MaxRetainedMiB != 128 || s.Global.MaxRetainedMiB != 512 || s.Revision != 13 || s.Contexts["a"] != (ContextIdentity{SignalEpoch: "prior", Revision: 11, Binding: 15}) {
						t.Fatal(raw, s)
					}
					before, err := os.Stat(path)
					if err != nil {
						t.Fatal(err)
					}
					again, err := LoadSettings(dir)
					if err != nil || !reflect.DeepEqual(s, again) {
						t.Fatal(again, err)
					}
					after, err := os.Stat(path)
					if err != nil || !os.SameFile(before, after) {
						t.Fatal("migration repeated", err)
					}
					s.Global.Enabled = true
					if ((c != nil && !*c) || (v != nil && !*v)) && s.Effective("a").Enabled {
						t.Fatal("lost explicit veto", raw)
					}
				}
			}
		}
	}
}

// Only an interrupted attempt on the same legacy inode is safe to resume.
func TestHistoryMigrationExistingBackup(t *testing.T) {
	const legacy = `{"global":{"enabled":false,"signalHistory":false,"retentionDays":30},"revision":0,"contexts":{},"contextOverrides":{}}`
	for _, same := range []bool{false, true} {
		t.Run(fmt.Sprintf("same_inode=%t", same), func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "history")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "settings.json")
			backup := path + ".pre-unified"
			if err := os.WriteFile(path, []byte(legacy), 0600); err != nil {
				t.Fatal(err)
			}
			var err error
			if same {
				err = os.Link(path, backup)
			} else {
				err = os.WriteFile(backup, []byte(legacy), 0600)
			}
			if err != nil {
				t.Fatal(err)
			}
			s, err := LoadSettings(dir)
			if same != (err == nil) || same != (s != nil) {
				t.Fatalf("unexpected migration result: %v %v", s, err)
			}
			original, err := os.ReadFile(backup)
			if err != nil || string(original) != legacy {
				t.Fatal("backup changed", err)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if same {
				var header struct{ Version int }
				if err := json.Unmarshal(raw, &header); err != nil || header.Version != 2 {
					t.Fatal("did not resume migration", err)
				}
			} else if string(raw) != legacy {
				t.Fatal("conflict replaced settings")
			}
		})
	}
}

func TestHistoryMigrationRejectsAmbiguousConfig(t *testing.T) {
	const valid = `{"revision":0,"global":{"enabled":false,"signalHistory":true,"retentionDays":30},"contexts":{"a":{"signalEpoch":"prior","revision":1}},"contextOverrides":{"a":{"enabled":false}}}`
	for _, pair := range [][2]string{{`"signalHistory":true,`, ``}, {`"enabled":false}`, `"enabled":null}`}, {`"enabled":false}`, `"enabled":false,"enabled":true}`}, {`"enabled":false}`, `"Enabled":true}`}, {`"signalEpoch":"prior",`, ``}, {`"revision":1`, `"revision":1,"path":"x"`}, {`"revision":0`, `"version":3,"revision":0`}, {`"revision":0`, `"revision":null`}} {
		dir := filepath.Join(t.TempDir(), "history")
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "settings.json")
		raw := strings.Replace(valid, pair[0], pair[1], 1)
		if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if s, err := LoadSettings(dir); err == nil || s != nil {
			t.Fatal("accepted", raw)
		}
		after, err := os.ReadFile(path)
		if err != nil || string(after) != raw {
			t.Fatal("mutated invalid config", err)
		}
		if _, err := os.Stat(path + ".pre-unified"); !os.IsNotExist(err) {
			t.Fatal("unexpected backup", err)
		}
	}
}

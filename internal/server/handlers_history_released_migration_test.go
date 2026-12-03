package server

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// These synthetic fixtures were written and queried with v5.19.0, not the
// migrating reader. SaveSettings emitted the policy. OpenReal(30) and one
// AppendTrends(trendFixture(at, high a, medium b)) emitted history-real-v1.db
// for test-context/released-epoch at 1999-12-31 23:05 UTC. The release query
// returned high=1, medium=1. The next hour is synctest's starting clock.
const releasedSettings = `{"global":{"enabled":true,"signalHistory":false,"retentionDays":30},"revision":9,"contextOverrides":{"test-context":{"signalHistory":true}},"contexts":{"test-context":{"binding":8,"signalEpoch":"released-epoch","revision":7}}}`
const releasedHistoryDB = `
H4sIAAAAAAAC/+3czW7bNgDAcS9p2nUYup4HbBh8LCzAblFgCdChaVBswAbsIzmtCwpGYmyhMqmJlFOj8EPssnfYK2
2HPUGv23Uk9WE7jZ2kAdai/f9gw6ZMSSRFix+y3OlUrtWvL//8+OWGf3O7Ct/oLPuwfr15ar30t8O//3j88FYHAAAA
AAC8dT44Z/y/cSr+Zv16/VT4k19+/+fOv9tfUaIAAAAAALx9NtrXjXY+4As/nnfPH+twXk8HHLjnKDVWF9NoLK2IJo
PVm51PHPjN3ezMpxo+racPfLiQViqbavW5iUdyLAYmHSqRRbaQKjGX2MFWZ/7bhM8WdnA0tdI0Eet9cNQBAAAAAO+b
5vr97Xo83fwOYIuiAQAAAADgndGM9zfay/PVtX5/Lf2vj6rwl+P7+YuuLYQyqb9W/3iSJlLFsrvzoitsd6c72N7ejg
Z3o3uDg7v3dvp99/i52+vKXMcj93EhMymMTKJqQc8tEEYr49dXOsoLOUl1aaIjFylLldvu3VmvOyx0mbs4T1wkMZYm
F36PXZG7hW4TZeZDuU6exoUwo6eZ1vnTE+ESqIYX3UUmjN09IwP36wwkeixS9Uge6yJkdpQOXX76ve5YJmk5Dm8zfR
Je45FQQ+l22J81K+4eW1nM1xvM1xucud7s0JXZczHOM1nlW6xJ22uXiYtxZom4pAiVpImw9SalcEc8ltF8scuYjFOT
1huxUazVcVq4XLmPdJaEChHbdHK50jK6LGIZDkS/3x9E4XEQqlFTkyYiK10KknWRqs3sW2FLt+E6GJXqmdInyn3uK6
1N7fTbEN45FpmRva4rCOOW12GXGiVPzsrHuUdvKR8rDtpyPlZEOpUPMRFpJo4y+WoWbFG6HBg5kYVb6OKGpC7kyUdw
Cct1lsbTvZDWpM35UCpZCP+FXv5k1qPmUfMuWfPqFF657rlToFtRxT6pe83hNyHHzanx+3FqrV/D53xlG1PtN1TK8K
a3tqlaaGyepSrxlayp5b5+P5PTeWV3RSKzefDYZXikpPElFt63Bbk7lPvSVdSkSn9bZffaQ7c+UbEulTWXqwihiM4/
xutitF/WUpkyz3XhCjvy33AT0uQOuRiGb7sobCqybpuEvflnTd3355K6QJstVGW58lTRlO7KCO9ceS8Uaaz95sL57k
Jl2n4B2yqaZYs1NISooOsK83DGIADAe2mrHf8v/57e/+/fnc3qN/S7m1U8Py8Ql0Xhune+lxrL3J149+WvZTUZMAgt
iJXP/anbddpCJz0Er9xNWx6QV/00Wc9CrOuYN0OMpV5rs/CHV3atj4wsJuv7yK8x+rlIF6Bu95uOdbgLospn6ht6cd
HBn+8chDWOLt5pd22g63YnqRgqbWwahxbdFdEwdX3//VjnvvEeLIwhFpYZJXIz0nbPdwVCc982yT+V1TzGqoJx+1xo
wNvYibRu2BFplU19FD9Hsx86DVfpMrza31Flls17C1+LvO4Difw7bUzd+Sl8WpRMHk2bQYgbjghfgeZLmjjfuF00S5
q5p9lsNvKLr3GiAQAAAPDGXW/H/9WdAH6836/H+vVfAHYedpbvr3/Qmd9f/2R5pH94+r6Bhfvvb21x/z0AAAAAAG/E
jXb8f/7///nn//3/f9c5RAAAAAAAXFlzTb/5/79m2L5J0QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAA3iP/ASs2RjcAAAEA
`

func TestHistoryReleasedMigrationReopensRetainedCounts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const name = "test-context"
		dir := filepath.Join(t.TempDir(), "history")
		dbDir := filepath.Join(dir, fmt.Sprintf("%x", sha256.Sum256([]byte(name))))
		if err := os.MkdirAll(dbDir, 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "settings.json")
		if err := os.WriteFile(path, []byte(releasedSettings), 0600); err != nil {
			t.Fatal(err)
		}
		gz, err := gzip.NewReader(base64.NewDecoder(base64.StdEncoding, strings.NewReader(releasedHistoryDB)))
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(gz)
		if err != nil {
			t.Fatal(err)
		}
		if err = gz.Close(); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dbDir, "history-real-v1.db"), data, 0600); err != nil {
			t.Fatal(err)
		}
		openAndQuery := func() os.FileInfo {
			t.Helper()
			s, _ := newTestServer(t)
			s.dp = &settingsDataplane{stubDataplane: newStubDataplane()}
			if err := s.initializeHistorySettings(context.Background(), dir); err != nil {
				t.Fatal(err)
			}
			defer s.CloseLocalHistory()
			policy := s.historyPolicy(name)
			if !policy.Enabled || policy.SignalEpoch != "released-epoch" || policy.Revision != 7 || s.historySettings.Contexts[name].Binding != 8 || s.historySettings.Revision != 9 {
				t.Fatal(policy, s.historySettings)
			}
			c := s.historyForContext(name)
			if c == nil {
				t.Fatal(s.historyFailure(name))
			}
			synctest.Wait()
			// The new worker publishes in a *different* hour with different counts.
			from := time.Date(1999, 12, 31, 23, 0, 0, 0, time.UTC)
			r, err := querySettingsTrends(c, name, from)
			if err != nil || len(r.Severity) != 1 || len(r.Severity[0].Points) != 1 {
				t.Fatal(r, err)
			}
			counts := r.Severity[0].Points[0].Counts
			if counts == nil || counts.High != 1 || counts.Medium != 1 || counts.Low != 0 || counts.Changes != 0 {
				t.Fatal("released counts changed", counts)
			}
			info, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			return info
		}
		migrated := openAndQuery()
		if reopened := openAndQuery(); !os.SameFile(migrated, reopened) {
			t.Fatal("reopen replaced migrated settings")
		}
		backup := path + ".pre-unified"
		if err := os.Rename(backup, path); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(path)
		if err != nil || string(raw) != releasedSettings {
			t.Fatal("restore did not recover released settings", err)
		}
	})
}

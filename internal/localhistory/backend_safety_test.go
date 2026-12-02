package localhistory

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestHistoryRejectExistingEmptyFileWithoutMutation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "unrelated.db")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if s, err := OpenReal(path, 30); err == nil {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
		t.Fatal("accepted unrelated empty file")
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(after, []byte{}) {
		t.Fatal("rejected existing file was modified")
	}
}

func TestHistoryDiskGuard(t *testing.T) {
	const limit = DefaultMaxRetainedMiB << 20
	threshold := MaxDatabaseBytes - (16 << 20)
	if historyDiskGuard(threshold, 0, limit) != nil || historyDiskGuard(threshold+1, 0, limit) == nil {
		t.Fatal("disk guard boundary")
	}
	if historyDiskGuard(threshold+1, 1, limit) != nil {
		t.Fatal("lower budget prevented page reuse")
	}
	if historyDiskGuard((int64(MaxMaxRetainedMiB)<<21), limit, limit) == nil {
		t.Fatal("absolute disk guard ignored")
	}
}

func TestHistoryConfigValidation(t *testing.T) {
	good := Config{Enabled: true, SignalHistory: true, SignalEpoch: "epoch", QueryContext: "synthetic:/alpha", Directory: filepath.Join(t.TempDir(), "history"), RetentionDays: 30}
	for _, mutate := range []func(*Config){
		func(c *Config) { c.Directory = "relative" }, func(c *Config) { c.RetentionDays = 31 },
		func(c *Config) { c.QueryContext = "" }, func(c *Config) { c.MaxRetainedMiB = MinMaxRetainedMiB - 1 }, func(c *Config) { c.MaxRetainedMiB = MaxMaxRetainedMiB + 1 },
	} {
		c := good
		mutate(&c)
		if c.Validate() == nil {
			t.Fatalf("accepted %+v", c)
		}
	}
	good.Directory = t.TempDir()
	if e := os.Chmod(good.Directory, 0755); e != nil {
		t.Fatal(e)
	}
	if c, e := Start(context.Background(), good, &publicationCollectorSource{}); e == nil {
		c.Close()
		t.Fatal("accepted public directory")
	}
}

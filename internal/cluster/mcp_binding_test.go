package cluster

import (
	"k8s.io/client-go/tools/clientcmd/api"
	"testing"
)

func TestMCPBinding(t *testing.T) {
	cfg := api.NewConfig()
	cfg.Contexts["one"] = &api.Context{Cluster: "target", AuthInfo: "operator"}
	cfg.AuthInfos["operator"] = &api.AuthInfo{}
	cfg.Clusters["target"] = &api.Cluster{Server: "https://first.invalid/prefix"}
	m := &Manager{rawConfig: *cfg}
	before, ok := m.MCPBinding("one")
	if !ok || before == "" {
		t.Fatal("missing binding")
	}
	if _, ok = m.MCPBinding("unknown"); ok {
		t.Fatal("unknown context accepted")
	}
	cfg.Clusters["target"].Server = "https://first.invalid/other"
	after, ok := m.MCPBinding("one")
	if !ok || after == before {
		t.Fatal("changed endpoint path did not invalidate grant")
	}
}

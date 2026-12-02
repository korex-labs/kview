package actions

import (
	"fmt"
	pathvalidation "k8s.io/apimachinery/pkg/api/validation/path"
	"k8s.io/apimachinery/pkg/util/validation"
	"strings"
)

type BulkTarget struct {
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
}

type BulkRequest struct {
	Group      string         `json:"group"`
	Resource   string         `json:"resource"`
	APIVersion string         `json:"apiVersion"`
	Action     string         `json:"action"`
	Params     map[string]any `json:"params,omitempty"`
	Targets    []BulkTarget   `json:"targets"`
}

type nativeBulkAction struct {
	id, group, resource, operation string
	clusterScoped                  bool
	handler                        ActionHandler
}

// RegisterNativeBulkActions registers the same typed handlers for both routes. No
// custom resource, Helm or generic patch handler is eligible for bulk dispatch.
func (r *ActionRegistry) RegisterNativeBulkActions() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.bulk = make(map[string]nativeBulkAction)
	for _, a := range []nativeBulkAction{
		{"scale", "apps", "deployments", "scale", false, HandleDeploymentScale},
		{"restart", "apps", "deployments", "restart", false, HandleDeploymentRestart},
		{"delete", "apps", "deployments", "delete", false, HandleDeploymentDelete},
		{"pod.delete", "", "pods", "delete", false, HandlePodDelete},
		{"daemonset.restart", "apps", "daemonsets", "restart", false, HandleDaemonSetRestart},
		{"daemonset.delete", "apps", "daemonsets", "delete", false, HandleDaemonSetDelete},
		{"statefulset.scale", "apps", "statefulsets", "scale", false, HandleStatefulSetScale},
		{"statefulset.restart", "apps", "statefulsets", "restart", false, HandleStatefulSetRestart},
		{"statefulset.delete", "apps", "statefulsets", "delete", false, HandleStatefulSetDelete},
		{"replicaset.scale", "apps", "replicasets", "scale", false, HandleReplicaSetScale},
		{"replicaset.delete", "apps", "replicasets", "delete", false, HandleReplicaSetDelete},
		{"job.delete", "batch", "jobs", "delete", false, HandleJobDelete},
		{"cronjob.delete", "batch", "cronjobs", "delete", false, HandleCronJobDelete},
		{"cronjob.suspend", "batch", "cronjobs", "suspend", false, HandleCronJobSuspend},
		{"service.delete", "", "services", "delete", false, HandleServiceDelete},
		{"ingress.delete", "networking.k8s.io", "ingresses", "delete", false, HandleIngressDelete},
		{"networkpolicy.delete", "networking.k8s.io", "networkpolicies", "delete", false, HandleNetworkPolicyDelete},
		{"resourcequota.delete", "", "resourcequotas", "delete", false, HandleResourceQuotaDelete},
		{"limitrange.delete", "", "limitranges", "delete", false, HandleLimitRangeDelete},
		{"configmap.delete", "", "configmaps", "delete", false, HandleConfigMapDelete},
		{"secret.delete", "", "secrets", "delete", false, HandleSecretDelete},
		{"serviceaccount.delete", "", "serviceaccounts", "delete", false, HandleServiceAccountDelete},
		{"role.delete", "rbac.authorization.k8s.io", "roles", "delete", false, HandleRoleDelete},
		{"rolebinding.delete", "rbac.authorization.k8s.io", "rolebindings", "delete", false, HandleRoleBindingDelete},
		{"clusterrole.delete", "rbac.authorization.k8s.io", "clusterroles", "delete", true, HandleClusterRoleDelete},
		{"clusterrolebinding.delete", "rbac.authorization.k8s.io", "clusterrolebindings", "delete", true, HandleClusterRoleBindingDelete},
		{"persistentvolumeclaims.delete", "", "persistentvolumeclaims", "delete", false, HandlePVCDelete},
		{"persistentvolumes.delete", "", "persistentvolumes", "delete", true, HandlePVDelete},
		{"nodes.delete", "", "nodes", "delete", true, HandleNodeDelete},
		{"namespaces.delete", "", "namespaces", "delete", true, HandleNamespaceDelete},
		{"customresourcedefinitions.delete", "apiextensions.k8s.io", "customresourcedefinitions", "delete", true, HandleCRDDelete},
	} {
		r.handlers[a.id] = a.handler
		r.bulk[a.id] = a
	}
}

// PrepareBulk validates the entire envelope and pins the registered handler before
// dispatch. Each generated request carries the selection UID independently of params.
func (r *ActionRegistry) PrepareBulk(b BulkRequest) (ActionHandler, []ActionRequest, error) {
	r.mu.RLock()
	a, ok := r.bulk[b.Action]
	r.mu.RUnlock()
	if !ok {
		return nil, nil, fmt.Errorf("unsupported bulk action %q", b.Action)
	}
	version := "v1"
	if a.group != "" {
		version = a.group + "/v1"
	}
	if b.Group != a.group || b.Resource != a.resource || b.APIVersion != version {
		return nil, nil, fmt.Errorf("target group, resource or apiVersion does not match action")
	}
	if len(b.Targets) < 1 || len(b.Targets) > 50 {
		return nil, nil, fmt.Errorf("targets must contain 1 to 50 entries")
	}
	base := ActionRequest{Action: b.Action, Group: b.Group, Resource: b.Resource, APIVersion: b.APIVersion, Params: b.Params}
	for k := range b.Params {
		if !(a.operation == "delete" && (k == "force" || k == "propagationPolicy") || a.operation == "scale" && k == "replicas" || a.operation == "suspend" && k == "suspend") {
			return nil, nil, fmt.Errorf("unsupported parameter %q", k)
		}
	}
	var invalid *ActionResult
	switch a.operation {
	case "delete":
		_, invalid = buildDeleteOptions(base)
	case "scale":
		_, invalid = parseReplicas(base)
	case "suspend":
		if _, ok := b.Params["suspend"].(bool); !ok {
			return nil, nil, fmt.Errorf("params.suspend must be a boolean")
		}
	}
	if invalid != nil {
		return nil, nil, fmt.Errorf("%s", invalid.Message)
	}
	seen := make(map[[2]string]bool)
	reqs := make([]ActionRequest, 0, len(b.Targets))
	for i, t := range b.Targets {
		if strings.TrimSpace(t.UID) == "" || strings.TrimSpace(t.UID) != t.UID || t.Name == "" || t.Name != strings.TrimSpace(t.Name) || len(pathvalidation.IsValidPathSegmentName(t.Name)) != 0 {
			return nil, nil, fmt.Errorf("targets[%d]: invalid name or uid", i)
		}
		if (a.clusterScoped && t.Namespace != "") || (!a.clusterScoped && len(validation.IsDNS1123Label(t.Namespace)) != 0) {
			return nil, nil, fmt.Errorf("targets[%d]: invalid namespace for scope", i)
		}
		key := [2]string{t.Namespace, t.Name}
		if seen[key] {
			return nil, nil, fmt.Errorf("targets[%d]: duplicate target", i)
		}
		seen[key] = true
		req := base
		req.Name = t.Name
		req.Namespace = t.Namespace
		req.expectedUID = t.UID
		reqs = append(reqs, req)
	}
	return a.handler, reqs, nil
}

package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/korex-labs/kview/v5/internal/cluster"
	admission "k8s.io/api/admissionregistration/v1"
	networking "k8s.io/api/networking/v1"
	scheduling "k8s.io/api/scheduling/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"
)

// Use fixed Kubernetes paths and project JSON locally. In particular, APIService
// does not require discovery or a dependency on the aggregation server.
func (s *Server) registerControlInspectionRoutes(api chi.Router) {
	for _, spec := range []struct {
		resource, group string
		list            bool
	}{
		{"ingressclasses", "networking.k8s.io", false}, {"priorityclasses", "scheduling.k8s.io", false},
		{"apiservices", "apiregistration.k8s.io", true}, {"validatingwebhookconfigurations", "admissionregistration.k8s.io", true}, {"mutatingwebhookconfigurations", "admissionregistration.k8s.io", true},
	} {
		handler := func(w http.ResponseWriter, r *http.Request) {
			active, ok := inspectionContext(w, r)
			if !ok {
				return
			}
			name := chi.URLParam(r, "name")
			// The built-in core APIService is named v1. (empty group).
			coreAPIService := spec.resource == "apiservices" && name == "v1."
			if r.URL.RawQuery != "" || name != "" && !coreAPIService && len(validation.IsDNS1123Subdomain(name)) != 0 {
				writeErrorResponse(w, 400, "invalid inspection request")
				return
			}
			timeout := ctxTimeoutList
			if name != "" {
				timeout = ctxTimeoutDetail
			}
			ctx, cancel := context.WithTimeout(r.Context(), timeout)
			defer cancel()
			c, _, err := s.mgr.GetClientsForContext(ctx, active)
			if errors.Is(err, cluster.ErrUnknownContext) {
				writeErrorResponse(w, 400, "unknown context")
				return
			}
			if err != nil {
				writeErrorResponse(w, 503, "context unavailable")
				return
			}
			value, err := readControlInspection(ctx, c.Discovery.RESTClient(), spec.group, spec.resource, name)
			if err != nil {
				writeInspectionReadError(w, err)
				return
			}
			key := "items"
			if name != "" {
				key = "item"
			}
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, 200, map[string]any{"active": active, key: value})
		}
		api.Get("/"+spec.resource+"/{name}", handler)
		if spec.list {
			api.Get("/"+spec.resource, handler)
		}
	}
}

func readControlInspection(ctx context.Context, client rest.Interface, group, resource, name string) (any, error) {
	path := "/apis/" + group + "/v1/" + resource
	// Bound total input (including discarded annotations and CA data), not just rows.
	remaining := int64(8 << 20)
	fetch := func(req *rest.Request) ([]byte, error) {
		stream, err := req.SetHeader("Accept", "application/json").Stream(ctx)
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(io.LimitReader(stream, remaining+1))
		closeErr := stream.Close()
		remaining -= int64(len(data))
		if remaining < 0 {
			return nil, errStorageLimit
		}
		return data, errors.Join(err, closeErr)
	}
	project := func(raw json.RawMessage) (any, error) { return projectControl(resource, raw, name != "") }
	if name != "" {
		raw, err := fetch(client.Get().AbsPath(path, name))
		if err != nil {
			return nil, err
		}
		return project(raw)
	}
	return inspectionList(func(o metav1.ListOptions) ([]json.RawMessage, string, error) {
		req := client.Get().AbsPath(path).Param("limit", strconv.FormatInt(o.Limit, 10))
		if o.Continue != "" {
			req.Param("continue", o.Continue)
		}
		raw, err := fetch(req)
		if err != nil {
			return nil, "", err
		}
		var page struct {
			Metadata metav1.ListMeta
			Items    []json.RawMessage
		}
		if err = json.Unmarshal(raw, &page); err != nil {
			return nil, "", err
		}
		if page.Items == nil {
			return nil, "", errors.New("invalid inspection list")
		}
		return page.Items, page.Metadata.Continue, nil
	}, func(raw *json.RawMessage) (any, bool, error) { v, e := project(*raw); return v, true, e })
}

type apiInspectionCondition struct {
	Type    string `json:"type"`
	Status  string `json:"status"`
	Reason  string `json:"reason"`
	Message string `json:"message"`
}
type apiInspectionService struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Port      *int32 `json:"port,omitempty"`
}
type reportedHook struct {
	Name          string
	FailurePolicy *admission.FailurePolicyType
	Rules         []admission.RuleWithOperations
	ClientConfig  admission.WebhookClientConfig
}

func projectControl(resource string, raw json.RawMessage, detail bool) (any, error) {
	var identity struct{ Metadata struct{ Name, UID string } }
	if err := json.Unmarshal(raw, &identity); err != nil {
		return nil, err
	}
	if identity.Metadata.Name == "" {
		return nil, errors.New("missing inspection identity")
	}
	row := map[string]any{"name": identity.Metadata.Name, "uid": identity.Metadata.UID}
	switch resource {
	case "ingressclasses":
		var v networking.IngressClass
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		row["controller"] = v.Spec.Controller
		row["isDefault"] = v.Annotations["ingressclass.kubernetes.io/is-default-class"] == "true"
		row["parametersRef"] = v.Spec.Parameters
	case "priorityclasses":
		var v scheduling.PriorityClass
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		row["value"] = v.Value
		row["globalDefault"] = v.GlobalDefault
		row["description"] = v.Description
		row["preemptionPolicy"] = v.PreemptionPolicy
	case "apiservices":
		var v struct {
			Spec struct {
				Group, Version string
				Service        *apiInspectionService
			}
			Status struct{ Conditions []apiInspectionCondition }
		}
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		row["group"] = v.Spec.Group
		row["version"] = v.Spec.Version
		row["serviceRef"] = v.Spec.Service
		row["local"] = v.Spec.Service == nil
		row["available"] = nil
		if v.Status.Conditions == nil {
			v.Status.Conditions = []apiInspectionCondition{}
		}
		for _, condition := range v.Status.Conditions {
			if condition.Type == "Available" {
				row["available"] = condition.Status
				break
			}
		}
		row["conditions"] = v.Status.Conditions
	default:
		var v struct{ Webhooks []reportedHook }
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		row["webhookCount"] = len(v.Webhooks)
		if detail {
			hooks := make([]map[string]any, 0, len(v.Webhooks))
			for _, h := range v.Webhooks {
				if h.Rules == nil {
					h.Rules = []admission.RuleWithOperations{}
				}
				hooks = append(hooks, map[string]any{"name": h.Name, "failurePolicy": h.FailurePolicy, "rules": h.Rules, "destination": inspectionDestination(h.ClientConfig)})
			}
			row["webhooks"] = hooks
		}
	}
	return row, nil
}

func inspectionDestination(c admission.WebhookClientConfig) map[string]any {
	if c.Service != nil && c.URL == nil {
		return map[string]any{"type": "service", "serviceRef": c.Service}
	}
	if c.URL != nil && c.Service == nil {
		u, err := url.Parse(*c.URL)
		if err == nil && u.Scheme == "https" && u.Hostname() != "" {
			return map[string]any{"type": "url", "url": (&url.URL{Scheme: u.Scheme, Host: u.Host}).String()}
		}
	}
	return map[string]any{"type": "unknown"}
}

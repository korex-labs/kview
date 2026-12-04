package services

import (
	"context"
	"slices"
	"sort"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func GetServiceDetails(ctx context.Context, c *cluster.Clients, namespace, name string) (*dto.ServiceDetailsDTO, error) {
	svc, err := c.Clientset.CoreV1().Services(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}

	// YAML
	svcCopy := svc.DeepCopy()
	svcCopy.ManagedFields = nil
	y, err := kube.MarshalObjectYAML(svcCopy, "v1", "Service")
	if err != nil {
		return nil, err
	}

	now := time.Now()
	age := int64(0)
	if !svc.CreationTimestamp.IsZero() {
		age = int64(now.Sub(svc.CreationTimestamp.Time).Seconds())
	}

	selector := map[string]string{}
	for k, v := range svc.Spec.Selector {
		selector[k] = v
	}
	if len(selector) == 0 {
		selector = nil
	}

	ports := mapServicePorts(svc.Spec.Ports)

	traffic := dto.ServiceTrafficDTO{
		ExternalTrafficPolicy: string(svc.Spec.ExternalTrafficPolicy),
		LoadBalancerIngress:   mapLoadBalancerIngress(svc.Status.LoadBalancer.Ingress),
	}

	endpointSlices, err := ListServiceEndpointSlices(ctx, c, namespace, name)
	endpoints := dto.ServiceEndpointsDTO{Coverage: "unknown", Rows: []dto.ServiceEndpointRowDTO{}}
	if err == nil {
		endpoints = serviceEndpoints(endpointSlices)
	} else if ctx.Err() == context.Canceled {
		return nil, ctx.Err()
	}

	summary := dto.ServiceSummaryDTO{
		Name:            svc.Name,
		Namespace:       svc.Namespace,
		Type:            ServiceType(svc.Spec.Type),
		ClusterIPs:      serviceClusterIPs(svc.Spec),
		ExternalName:    svc.Spec.ExternalName,
		Selector:        selector,
		SessionAffinity: string(svc.Spec.SessionAffinity),
		AgeSec:          age,
		Labels:          svc.Labels,
		Annotations:     svc.Annotations,
	}

	return &dto.ServiceDetailsDTO{
		Summary:   summary,
		Ports:     ports,
		Traffic:   traffic,
		Endpoints: endpoints,
		YAML:      string(y),
	}, nil
}

func mapLoadBalancerIngress(items []corev1.LoadBalancerIngress) []string {
	if len(items) == 0 {
		return nil
	}
	out := make([]string, 0, len(items))
	for _, i := range items {
		if i.IP != "" {
			out = append(out, i.IP)
		} else if i.Hostname != "" {
			out = append(out, i.Hostname)
		}
	}
	return out
}

const maxServiceEndpointRows = 250

func serviceEndpoints(items []discoveryv1.EndpointSlice) dto.ServiceEndpointsDTO {
	ready, notReady := EndpointSlicesCounts(items)
	out := dto.ServiceEndpointsDTO{Coverage: "complete", Ready: new(int32(ready)), NotReady: new(int32(notReady)), Rows: []dto.ServiceEndpointRowDTO{}}
	// LIST ordering is not guaranteed. Limit display rows, not aggregate counts.
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	pods := map[[2]string]dto.ServiceEndpointPodDTO{}
	for _, slice := range items {
		ports := make([]dto.ServiceEndpointPortDTO, 0, len(slice.Ports))
		for _, p := range slice.Ports {
			port := dto.ServiceEndpointPortDTO{Name: p.Name, Port: p.Port}
			if p.Protocol != nil {
				port.Protocol = string(*p.Protocol)
			}
			ports = append(ports, port)
		}
		for _, ep := range slice.Endpoints {
			slices.Sort(ep.Addresses)
		}
		sort.SliceStable(slice.Endpoints, func(i, j int) bool {
			return slices.Compare(slice.Endpoints[i].Addresses, slice.Endpoints[j].Addresses) < 0
		})
		for _, ep := range slice.Endpoints {
			row := dto.ServiceEndpointRowDTO{Addresses: ep.Addresses, Ports: ports, Ready: ep.Conditions.Ready, Serving: ep.Conditions.Serving, Terminating: ep.Conditions.Terminating, NodeName: ep.NodeName}
			if ref := ep.TargetRef; ref != nil {
				row.TargetRef = &dto.ServiceEndpointTargetDTO{Kind: ref.Kind, Name: ref.Name, Namespace: ref.Namespace, UID: string(ref.UID)}
				if ref.Kind == "Pod" && ref.Name != "" {
					ns := ref.Namespace
					if ns == "" {
						ns = slice.Namespace
					}
					key := [2]string{ns, ref.Name}
					pod := pods[key]
					pod.Namespace = ns
					pod.Name = ref.Name
					if ep.NodeName != nil {
						pod.Node = *ep.NodeName
					}
					pod.Ready = pod.Ready || ep.Conditions.Ready == nil || *ep.Conditions.Ready
					pods[key] = pod
				}
			}
			if len(out.Rows) < maxServiceEndpointRows {
				out.Rows = append(out.Rows, row)
			} else {
				out.Truncated = true
				out.Coverage = "partial"
			}
		}
	}
	for _, pod := range pods {
		out.Pods = append(out.Pods, pod)
	}
	sort.Slice(out.Pods, func(i, j int) bool {
		a, b := out.Pods[i], out.Pods[j]
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		return a.Name < b.Name
	})
	return out
}

func IsPodReady(pod *corev1.Pod) bool {
	for _, cond := range pod.Status.Conditions {
		if cond.Type == corev1.PodReady {
			return cond.Status == corev1.ConditionTrue
		}
	}
	return false
}

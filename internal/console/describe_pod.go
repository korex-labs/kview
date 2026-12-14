package console

import (
	"fmt"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
)

// Derive the overview from the object already fetched. In particular, never
// follow owner references, resolve environment variables or fetch Nodes.
func podDiagnostics(obj map[string]any) (map[string]any, error) {
	var p corev1.Pod
	if err := runtime.DefaultUnstructuredConverter.FromUnstructured(obj, &p); err != nil {
		return nil, fmt.Errorf("decode Pod diagnostics: %w", err)
	}
	d := map[string]any{"phase": p.Status.Phase, "node": p.Spec.NodeName, "podIP": p.Status.PodIP, "qos": p.Status.QOSClass}
	if owner := metav1.GetControllerOf(&p); owner != nil {
		d["controlledBy"] = owner.Kind + "/" + owner.Name
	}
	if p.DeletionTimestamp != nil {
		d["terminating"] = true
	}
	if p.Status.Reason != "" {
		d["reason"] = p.Status.Reason
	}
	var conditions []string
	for _, c := range p.Status.Conditions {
		line := string(c.Type) + "=" + string(c.Status)
		if c.Reason != "" {
			line += " (" + c.Reason + ")"
		}
		conditions = append(conditions, line)
	}
	if len(conditions) > 0 {
		d["conditions"] = conditions
	}
	// Status arrays need not be in spec order or populated yet.
	add := func(key string, containers []corev1.Container, statuses []corev1.ContainerStatus) int {
		byName := make(map[string]*corev1.ContainerStatus, len(statuses))
		for i := range statuses {
			byName[statuses[i].Name] = &statuses[i]
		}
		ready := 0
		var rows []map[string]any
		for _, c := range containers {
			row := map[string]any{"name": c.Name, "image": c.Image, "state": "Unknown"}
			if s := byName[c.Name]; s != nil {
				if s.Ready {
					ready++
				}
				row["ready"], row["restarts"] = s.Ready, s.RestartCount
				row["state"] = podContainerState(s.State)
				if last := podContainerState(s.LastTerminationState); last != "Unknown" {
					row["lastState"] = last
				}
			}
			rows = append(rows, row)
		}
		if len(rows) > 0 {
			d[key] = rows
		}
		return ready
	}
	ready := add("containers", p.Spec.Containers, p.Status.ContainerStatuses)
	d["ready"] = fmt.Sprintf("%d/%d", ready, len(p.Spec.Containers))
	add("initContainers", p.Spec.InitContainers, p.Status.InitContainerStatuses)
	var ephemeral []corev1.Container
	for _, c := range p.Spec.EphemeralContainers {
		ephemeral = append(ephemeral, corev1.Container{Name: c.Name, Image: c.Image})
	}
	add("ephemeralContainers", ephemeral, p.Status.EphemeralContainerStatuses)
	return d, nil
}

func podContainerState(s corev1.ContainerState) string {
	switch {
	case s.Waiting != nil:
		if s.Waiting.Reason != "" {
			return "Waiting: " + s.Waiting.Reason
		}
		return "Waiting"
	case s.Terminated != nil:
		return fmt.Sprintf("Terminated: %s (exit %d)", s.Terminated.Reason, s.Terminated.ExitCode)
	case s.Running != nil:
		return "Running"
	default:
		return "Unknown"
	}
}

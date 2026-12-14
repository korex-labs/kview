package console

import (
	"context"
	"fmt"
	"io"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/wait"
	"k8s.io/client-go/dynamic"
	"strings"
	"time"
)

// Only single-result dotted fields: no filters, recursion or templates.
func waitPath(condition string) ([]string, string, bool) {
	expr, expected, compare := strings.Cut(strings.TrimPrefix(condition, "jsonpath="), "=")
	if strings.HasPrefix(expr, "{") && strings.HasSuffix(expr, "}") {
		expr = expr[1 : len(expr)-1]
	}
	expr = strings.TrimPrefix(expr, ".")
	if compare && expected == "" || len(expr) > 256 || strings.Count(expr, ".") > 24 || !fieldRequest.MatchString(expr) {
		return nil, "", false
	}
	return strings.Split(expr, "."), expected, true
}

// Match kubectl wait's case folding and observedGeneration precedence without
// installing a process-wide interrupt handler or opening a collection watch.
func observeWait(ctx context.Context, r dynamic.ResourceInterface, resource, name, condition string, once bool, out io.Writer) error {
	var uid types.UID
	var path []string
	var expected string
	if strings.HasPrefix(condition, "jsonpath=") {
		path, expected, _ = waitPath(condition)
	}
	check := func(ctx context.Context) (bool, error) {
		obj, err := r.Get(ctx, name, metav1.GetOptions{})
		if apierrors.IsNotFound(err) {
			switch condition {
			case "delete":
				return true, nil
			case "create":
				return false, nil
			}
		}
		if err != nil {
			return false, err
		}
		switch condition {
		case "create":
			return true, nil
		case "delete":
			if uid != "" && obj.GetUID() != uid {
				return true, nil
			}
			uid = obj.GetUID()
			return false, nil
		}
		if path != nil {
			value, found, err := unstructured.NestedFieldNoCopy(obj.Object, path...)
			if err != nil || !found || value == nil {
				return false, err
			}
			if expected == "" {
				return true, nil
			}
			switch value.(type) {
			case map[string]any, []any:
				return false, fmt.Errorf("jsonpath comparison requires a scalar field")
			}
			return strings.TrimSpace(fmt.Sprint(value)) == expected, nil
		}
		k, v, has := strings.Cut(strings.TrimPrefix(condition, "condition="), "=")
		if !has {
			v = "True"
		}
		conditions, _, err := unstructured.NestedSlice(obj.Object, "status", "conditions")
		if err != nil {
			return false, err
		}
		for _, item := range conditions {
			c, ok := item.(map[string]any)
			if !ok {
				continue
			}
			kind, _, _ := unstructured.NestedString(c, "type")
			if !strings.EqualFold(k, kind) {
				continue
			}
			generation, found, _ := unstructured.NestedInt64(c, "observedGeneration")
			if !found {
				generation, found, _ = unstructured.NestedInt64(obj.Object, "status", "observedGeneration")
			}
			status, _, _ := unstructured.NestedString(c, "status")
			return (!found || generation >= obj.GetGeneration()) && strings.EqualFold(v, status), nil
		}
		return false, nil
	}
	var err error
	if once {
		var ok bool
		ok, err = check(ctx)
		if err == nil && !ok {
			err = fmt.Errorf("condition not met for %s/%s", resource, name)
		}
	} else {
		err = wait.PollUntilContextCancel(ctx, 500*time.Millisecond, true, check)
	}
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(out, "%s/%s condition met (%s)\n", resource, name, condition)
	return err
}

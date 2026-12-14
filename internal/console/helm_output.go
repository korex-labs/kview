package console

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"sort"
	"strings"
	"unicode"

	"helm.sh/helm/v4/pkg/release/common"
	release "helm.sh/helm/v4/pkg/release/v1"
	"helm.sh/helm/v4/pkg/storage/driver"
)

type helmRow struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Revision  int    `json:"revision"`
	Status    string `json:"status"`
}

func validHelmStatus(status common.Status) bool {
	switch status {
	case common.StatusUnknown, common.StatusDeployed, common.StatusUninstalled, common.StatusSuperseded, common.StatusFailed, common.StatusUninstalling:
		return true
	}
	return status.IsPending()
}

func helmMetadata(r *release.Release) helmRow {
	return helmRow{r.Name, r.Namespace, r.Version, r.Info.Status.String()}
}

func (o helmOptions) list(ctx context.Context, latest map[string]*release.Release) (any, error) {
	rows := make([]helmRow, 0, len(latest))
	for _, r := range latest {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		state := r.Info.Status.String()
		if r.Info.Status.IsPending() {
			state = "pending"
		}
		if len(o.states) > 0 && !o.states[state] || o.filter != nil && !o.filter.MatchString(r.Name) {
			continue
		}
		rows = append(rows, helmMetadata(r))
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
	if o.reverse {
		slices.Reverse(rows)
	}
	rows = rows[min(o.offset, len(rows)):]
	if o.limit > 0 && len(rows) > o.limit {
		rows = rows[:o.limit]
	}
	if o.short {
		names := make([]string, len(rows))
		for i, row := range rows {
			names[i] = row.Name
		}
		return names, nil
	}
	return rows, nil
}

func (o helmOptions) result(ctx context.Context, latest map[string]*release.Release, versions map[int]*release.Release) (any, error) {
	if o.op == "list" {
		return o.list(ctx, latest)
	}
	r := latest[o.name]
	if r == nil {
		return nil, driver.ErrReleaseNotFound
	}
	missing := errors.New("Helm revision not found")
	if o.revision != 0 {
		r = versions[o.revision]
		if r == nil {
			return nil, missing
		}
	}
	switch o.op {
	case "history":
		rows := make([]helmRow, 0, len(versions))
		for _, v := range versions {
			rows = append(rows, helmMetadata(v))
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].Revision < rows[j].Revision })
		if o.limit > 0 && len(rows) > o.limit {
			rows = rows[len(rows)-o.limit:]
		}
		return rows, nil
	case "status":
		return helmMetadata(r), nil
	case "compare values":
		a, b := versions[o.from], versions[o.to]
		if a == nil || b == nil {
			return nil, missing
		}
		return compareHelmValues(ctx, a, b)
	case "get values":
		if r.Config == nil {
			return map[string]any{}, nil
		}
		return r.Config, nil
	case "get notes":
		return helmText(r.Info.Notes)
	case "get manifest":
		return helmText(r.Manifest)
	case "get hooks":
		var text strings.Builder
		for _, hook := range r.Hooks {
			if hook == nil || strings.ContainsAny(hook.Path, "\r\n") {
				return nil, errHelmIncomplete
			}
			text.WriteString("---\n# Source: ")
			text.WriteString(hook.Path)
			text.WriteByte('\n')
			text.WriteString(hook.Manifest)
			text.WriteByte('\n')
		}
		return helmText(text.String())
	}
	return nil, errors.New("unsupported Helm command")
}

// Stored text is untrusted terminal input. Reject control sequences before
// writing any of it, including earlier hooks in the same response.
func helmText(text string) (string, error) {
	for _, r := range text {
		if unicode.IsControl(r) && r != '\n' && r != '\t' && r != '\r' {
			return "", errors.New("unsafe control character in Helm output")
		}
	}
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	return text, nil
}

type helmComparison struct {
	From    int `json:"from"`
	To      int `json:"to"`
	Added   int `json:"added"`
	Removed int `json:"removed"`
	Changed int `json:"changed"`
}

// Count top-level changes only. Even keys (and paths) can contain secrets.
func compareHelmValues(ctx context.Context, a, b *release.Release) (helmComparison, error) {
	remaining := 10000
	for _, config := range []map[string]any{a.Config, b.Config} {
		if !helmComparable(config, 0, &remaining) {
			return helmComparison{}, errors.New("Helm values exceed comparison limits")
		}
	}
	result := helmComparison{From: a.Version, To: b.Version}
	for key, value := range a.Config {
		if err := ctx.Err(); err != nil {
			return helmComparison{}, err
		}
		other, exists := b.Config[key]
		if !exists {
			result.Removed++
		} else if !reflect.DeepEqual(value, other) {
			result.Changed++
		}
	}
	for key := range b.Config {
		if _, exists := a.Config[key]; !exists {
			result.Added++
		}
	}
	return result, nil
}

func helmComparable(value any, depth int, remaining *int) bool {
	if depth > 64 || *remaining == 0 {
		return false
	}
	*remaining--
	switch v := value.(type) {
	case map[string]any:
		for _, child := range v {
			if !helmComparable(child, depth+1, remaining) {
				return false
			}
		}
	case []any:
		for _, child := range v {
			if !helmComparable(child, depth+1, remaining) {
				return false
			}
		}
	case float64:
		// SDK JSON decoding cannot reliably distinguish larger integers.
		return v > -(1<<53) && v < 1<<53
	}
	return true
}

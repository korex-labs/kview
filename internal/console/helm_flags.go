package console

import (
	"errors"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/spf13/pflag"
	"k8s.io/apimachinery/pkg/util/validation"
)

// The completion catalog uses the same canonical flag allowlists as dispatch.
type helmForm struct {
	Path    []string `json:"path"`
	Release bool     `json:"release"`
	Flags   []string `json:"flags"`
}

var helmStates = []string{"deployed", "failed", "pending", "uninstalling", "uninstalled"}
var helmForms = []helmForm{
	{[]string{"list"}, false, slices.Concat([]string{"namespace", "output", "filter", "reverse", "short", "offset", "max"}, helmStates)},
	{[]string{"status"}, true, []string{"namespace", "output", "revision"}},
	{[]string{"history"}, true, []string{"namespace", "output", "max"}},
	{[]string{"get", "values"}, true, []string{"namespace", "output", "revision"}},
	{[]string{"get", "manifest"}, true, []string{"namespace", "revision"}},
	{[]string{"get", "notes"}, true, []string{"namespace", "revision"}},
	{[]string{"get", "hooks"}, true, []string{"namespace", "revision"}},
	{[]string{"compare", "values"}, true, []string{"namespace", "output", "from", "to"}},
}

var helmFormats = []string{"json", "yaml"}

func helmFlags(namespace string) (*pflag.FlagSet, *string, *string) {
	flags := pflag.NewFlagSet("helm", pflag.ContinueOnError)
	flags.SetOutput(io.Discard)
	ns := flags.StringP("namespace", "n", namespace, "Selected namespace")
	format := flags.StringP("output", "o", helmFormats[0], strings.Join(helmFormats, " or "))
	flags.StringP("filter", "f", "", "Release name expression")
	flags.BoolP("short", "q", false, "Names only")
	flags.BoolP("reverse", "r", false, "Reverse name order")
	for _, state := range helmStates {
		flags.Bool(state, false, "Filter by release state")
	}
	flags.IntP("max", "m", 0, "Maximum rows")
	for _, key := range []string{"revision", "offset", "from", "to"} {
		flags.Int(key, 0, key)
	}
	return flags, ns, format
}

type helmOptions struct {
	op, name, format   string
	revision, from, to int
	limit, offset      int
	reverse, short     bool
	filter             *regexp.Regexp
	states             map[string]bool
}

func parseHelm(namespace string, args []string) (helmOptions, error) {
	var o helmOptions
	flags, ns, format := helmFlags(namespace)
	bad := errors.New("unsupported, duplicate or invalid helm flag")
	// pflag silently ignores Go test switches, even after short booleans.
	for _, arg := range args {
		if strings.HasPrefix(arg, "-") && strings.HasPrefix(strings.TrimLeft(arg[1:], "qr"), "test.") {
			return o, bad
		}
	}
	err := flags.ParseAll(args, func(f *pflag.Flag, value string) error {
		if f.Changed {
			return bad
		}
		if f.Value.Type() == "int" {
			// pflag uses base 0. Never reinterpret an explicit revision as octal.
			n, err := strconv.ParseUint(value, 10, 31)
			if err != nil || (n == 0 && f.Name != "offset") {
				return bad
			}
			value = strconv.FormatUint(n, 10)
		}
		return flags.Set(f.Name, value)
	})
	if err != nil {
		return o, bad
	}
	if len(validation.IsDNS1123Label(namespace)) != 0 || *ns != namespace {
		return o, errors.New("helm requires the selected namespace")
	}
	if !slices.Contains(helmFormats, *format) {
		return o, errors.New("expected json or yaml")
	}
	o.format = *format
	words := flags.Args()
	for _, form := range helmForms {
		n := len(form.Path)
		if len(words) < n || !slices.Equal(words[:n], form.Path) {
			continue
		}
		if form.Release {
			if len(words) != n+1 || !validPart(words[n]) || len(words[n]) > 53 {
				return o, errors.New("expected one valid release name")
			}
			o.name = words[n]
		} else if len(words) != n {
			return o, errors.New("helm list takes no arguments")
		}
		o.op = strings.Join(form.Path, " ")
		flags.Visit(func(f *pflag.Flag) {
			if !slices.Contains(form.Flags, f.Name) {
				err = bad
			}
		})
		if err != nil {
			return o, bad
		}
		break
	}
	if o.op == "" {
		return o, errors.New("expected helm list, status, history, get values|manifest|notes|hooks or compare values")
	}
	if o.op == "history" {
		for _, arg := range args {
			if strings.HasPrefix(arg, "-m") {
				return o, bad
			}
		}
	}
	o.revision, _ = flags.GetInt("revision")
	o.from, _ = flags.GetInt("from")
	o.to, _ = flags.GetInt("to")
	if o.op == "compare values" && (o.from == 0 || o.to == 0 || o.from == o.to) {
		return o, errors.New("expected distinct positive --from and --to revisions")
	}
	o.limit, _ = flags.GetInt("max")
	o.offset, _ = flags.GetInt("offset")
	o.short, _ = flags.GetBool("short")
	o.reverse, _ = flags.GetBool("reverse")
	for _, state := range helmStates {
		if enabled, _ := flags.GetBool(state); enabled {
			if o.states == nil {
				o.states = make(map[string]bool)
			}
			o.states[state] = true
		}
	}
	if flags.Changed("filter") {
		pattern, _ := flags.GetString("filter")
		o.filter, err = regexp.Compile(pattern)
		if err != nil || pattern == "" {
			return o, errors.New("invalid Helm name filter")
		}
	}
	return o, nil
}

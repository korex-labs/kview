package console

import (
	"bytes"
	"errors"
	"fmt"
	"github.com/spf13/cobra"
	"io"
	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	cmdutil "k8s.io/kubectl/pkg/cmd/util"
	"strings"
	"time"
)

func podName(arg string) string {
	p, name, ok := strings.Cut(arg, "/")
	if ok && (p == "pod" || p == "pods" || p == "po") {
		return name
	}
	return arg
}

func logCommand(f *cmdutil.Factory, streams genericiooptions.IOStreams, scope *requestScope) *cobra.Command {
	var o v1.PodLogOptions
	var tail, limit int64
	var since time.Duration
	var sinceTime string
	var prefix bool
	c := &cobra.Command{Use: "logs POD|deployment/NAME [CONTAINER]", Short: "Read or follow one pod log stream", Aliases: []string{"log"}, Args: cobra.RangeArgs(1, 2), RunE: func(c *cobra.Command, args []string) error {
		pod := podName(args[0])
		deployment, isDeployment := strings.CutPrefix(args[0], "deployment/")
		if (!isDeployment && !validPart(pod)) || (isDeployment && !validPart(deployment)) {
			return errors.New("expected pod name, pod/name or deployment/name")
		}
		if len(args) == 2 {
			if o.Container != "" {
				return errors.New("container specified twice")
			}
			o.Container = args[1]
		}
		if o.Container != "" && !validPart(o.Container) {
			return errors.New("invalid container")
		}
		if prefix && o.Container == "" {
			return errors.New("--prefix requires an explicit container (-c NAME or positional)")
		}
		if tail < -1 || limit < 0 || since < 0 || since > 0 && sinceTime != "" {
			return errors.New("invalid log bounds")
		}
		if tail >= 0 {
			o.TailLines = &tail
		}
		if limit > 0 {
			o.LimitBytes = &limit
		}
		if since > 0 {
			n := int64(since.Round(time.Second) / time.Second)
			if n == 0 {
				n = 1
			}
			o.SinceSeconds = &n
		}
		if sinceTime != "" {
			t, err := time.Parse(time.RFC3339, sinceTime)
			if err != nil {
				return err
			}
			mt := metav1.NewTime(t)
			o.SinceTime = &mt
		}
		ns, _, err := (*f).ToRawKubeConfigLoader().Namespace()
		if err != nil {
			return err
		}
		client, err := (*f).KubernetesClientSet()
		if err != nil {
			return err
		}
		if isDeployment {
			scope.logDeployment = deployment
			pod, err = deploymentLogPod(c.Context(), client, ns, deployment)
			scope.logDeployment = ""
			if err != nil {
				return err
			}
			scope.logPod = pod
			if _, err = fmt.Fprintf(streams.ErrOut, "Using pod/%s for deployment/%s\n", pod, deployment); err != nil {
				return err
			}
		}
		r, err := client.CoreV1().Pods(ns).GetLogs(pod, &o).Stream(c.Context())
		if err != nil {
			return err
		}
		defer func() { _ = r.Close() }()
		if prefix {
			return copyPrefixedLogs(streams.Out, r, fmt.Sprintf("[pod/%s/%s] ", pod, o.Container))
		}
		_, err = io.Copy(streams.Out, r)
		return err
	}}
	flags := c.Flags()
	flags.BoolVar(&prefix, "prefix", false, "Prefix lines with pod and container (requires explicit container)")
	flags.StringVarP(&o.Container, "container", "c", "", "Container name")
	flags.BoolVarP(&o.Follow, "follow", "f", false, "Follow until canceled")
	flags.BoolVarP(&o.Previous, "previous", "p", false, "Previous container instance")
	flags.Int64Var(&tail, "tail", -1, "Lines from the end")
	flags.BoolVar(&o.Timestamps, "timestamps", false, "Include timestamps")
	flags.DurationVar(&since, "since", 0, "Relative time window")
	flags.StringVar(&sinceTime, "since-time", "", "RFC3339 start time")
	flags.Int64Var(&limit, "limit-bytes", 0, "Maximum bytes")
	return c
}

// Forward partial lines immediately, including when following a quiet stream.
func copyPrefixedLogs(out io.Writer, src io.Reader, prefix string) error {
	buf := make([]byte, 32*1024)
	start := true
	for {
		n, err := src.Read(buf)
		for chunk := buf[:n]; len(chunk) > 0; {
			if start {
				if _, e := io.WriteString(out, prefix); e != nil {
					return e
				}
			}
			end := bytes.IndexByte(chunk, '\n') + 1
			start = end != 0
			if end == 0 {
				end = len(chunk)
			}
			if _, e := out.Write(chunk[:end]); e != nil {
				return e
			}
			chunk = chunk[end:]
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

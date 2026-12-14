package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/korex-labs/kview/v5/internal/buildinfo"
	"github.com/korex-labs/kview/v5/internal/cluster"
	kubeactions "github.com/korex-labs/kview/v5/internal/kube/actions"
	kubehelm "github.com/korex-labs/kview/v5/internal/kube/resource/helm"
	"github.com/korex-labs/kview/v5/internal/launcher"
	"github.com/korex-labs/kview/v5/internal/runtime"
	"github.com/korex-labs/kview/v5/internal/server"
)

// runtimeLogger mirrors kubeconfig discovery messages into both stderr and runtime logs.
type runtimeLogger struct{ rt runtime.RuntimeManager }

func (l runtimeLogger) Printf(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	log.Printf("%s", msg)
	l.rt.Log(runtime.LogLevelInfo, "kubeconfig", msg)
}

func main() {
	addr := flag.String("listen", "127.0.0.1:10443", "listen address")
	open := flag.Bool("open", true, "open browser (deprecated, use --mode)")
	modeFlag := flag.String("mode", "", "launch mode: browser|webview|server")
	configPath := flag.String("config", "", "path to kubeconfig file or directory (overrides KUBECONFIG)")
	readOnly := flag.Bool("read-only", false, "block backend endpoints that can mutate cluster state")
	mcpContext := flag.String("mcp-context", "", "enable local read-only MCP for one context (requires --mcp-namespace and a private key pipe on stdin)")
	mcpNamespace := flag.String("mcp-namespace", "", "single namespace exposed through local MCP")
	version := flag.Bool("version", false, "print version and exit")
	flag.Parse()
	if *version {
		fmt.Println(buildinfo.ResolvedVersion())
		return
	}

	// Initialize runtime manager first so we can capture startup logs including kubeconfig discovery.
	rt := runtime.NewManager()

	mgr, err := cluster.NewManagerWithLoggerAndConfig(runtimeLogger{rt: rt}, *configPath)
	if err != nil {
		log.Fatalf("init cluster manager: %v", err)
	}

	token := randomToken(24)
	srv := server.New(mgr, rt, token)
	defer srv.CloseStreams()
	srv.SetReadOnly(*readOnly)
	if err := srv.InitializeLocalHistory(context.Background()); err != nil {
		log.Printf("local history: %v", err)
		rt.Log(runtime.LogLevelWarn, "local-history", err.Error())
	}
	defer srv.CloseLocalHistory()

	srv.Actions().RegisterNativeBulkActions()

	srv.Actions().Register("helm.install", kubehelm.HandleHelmInstall)
	srv.Actions().Register("helm.uninstall", kubehelm.HandleHelmUninstall)
	srv.Actions().Register("helm.upgrade", kubehelm.HandleHelmUpgrade)
	srv.Actions().Register("helm.reinstall", kubehelm.HandleHelmReinstall)
	srv.Actions().Register("helm.rollback", kubehelm.HandleHelmRollback)

	srv.Actions().Register("job.rerun", kubeactions.HandleJobRerun)

	srv.Actions().Register("cronjob.run", kubeactions.HandleCronJobRun)

	srv.Actions().Register("customresource.delete", kubeactions.HandleCustomResourceDelete)
	srv.Actions().Register("custom.workload", kubeactions.HandleCustomWorkloadAction)
	srv.Actions().Register("resource.yaml.validate", kubeactions.HandleResourceYAMLValidate)
	srv.Actions().Register("resource.yaml.apply", kubeactions.HandleResourceYAMLApply)
	srv.Actions().Register("resource.patch.validate", kubeactions.HandleResourcePatchValidate)
	srv.Actions().Register("resource.patch.apply", kubeactions.HandleResourcePatchApply)

	url := fmt.Sprintf("http://%s/?token=%s", *addr, token)
	log.Printf("kview listening on http://%s", *addr)
	log.Printf("open: %s", url)
	rt.Log(runtime.LogLevelInfo, "startup", fmt.Sprintf("listening on http://%s", *addr))
	rt.Log(runtime.LogLevelInfo, "startup", fmt.Sprintf("application URL: %s", url))
	if *readOnly {
		log.Printf("read-only mode enabled: backend mutations are blocked")
		rt.Log(runtime.LogLevelInfo, "startup", "read-only mode enabled: backend mutations are blocked")
	}

	mode, err := launcher.ResolveMode(*modeFlag, *open, defaultMode)
	if err != nil {
		log.Fatalf("invalid mode: %v", err)
	}
	rt.Log(runtime.LogLevelInfo, "startup", fmt.Sprintf("launch mode: %s", mode))

	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("listen: %v", err)
	}

	handler := srv.Router()
	if *mcpContext != "" || *mcpNamespace != "" {
		info, statErr := os.Stdin.Stat()
		if statErr != nil || info.Mode()&os.ModeNamedPipe == 0 {
			log.Fatal("MCP requires a private stdin pipe")
		}
		handler, err = srv.WithMCP(handler, listener.Addr().String(), *mcpContext, *mcpNamespace, os.Stdin)
		if err != nil {
			log.Fatal(err)
		}
		log.Print("Read-only MCP enabled for one hour. Signal names and metadata may be sent to the agent provider.")
	} else if listener.Addr().(*net.TCPAddr).IP.IsLoopback() {
		handler, err = srv.WithMCP(handler, listener.Addr().String(), "", "", nil)
		if err != nil {
			log.Fatal(err)
		}
	}
	if closeStore, storeErr := server.OpenMCPStorage(handler); storeErr != nil {
		log.Print("Persistent MCP grants unavailable; session grants only.")
	} else if closeStore != nil {
		defer func() {
			if err := closeStore(); err != nil {
				log.Print("Failed to close MCP grant store.")
			}
		}()
	}
	httpServer := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	shutdownCtx, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	go func() {
		<-shutdownCtx.Done()
		srv.CloseLocalHistory()
		srv.CloseStreams()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
	}()
	serve := func() error {
		err := httpServer.Serve(listener)
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
	launch := func() error {
		if err := launcher.Launch(mode, url); err != nil {
			log.Printf("launcher error: %v", err)
			rt.Log(runtime.LogLevelError, "launcher", err.Error())
			return err
		}
		rt.Log(runtime.LogLevelInfo, "launcher", "launcher started")
		return nil
	}

	if err := runApplication(mode, serve, launch); err != nil {
		log.Fatalf("run: %v", err)
	}
}

// runApplication keeps native webview creation on the calling goroutine. The
// webview package locks main.main to the process main OS thread during init, and
// Cocoa requires window creation and its event loop to stay on that thread.
func runApplication(mode launcher.Mode, serve, launch func() error) error {
	if mode == launcher.ModeWebview {
		serverStarted := make(chan struct{})
		serverErr := make(chan error, 1)
		go func() {
			close(serverStarted)
			serverErr <- serve()
		}()
		<-serverStarted

		if err := launch(); err != nil {
			return err
		}
		select {
		case err := <-serverErr:
			return err
		default:
			return nil
		}
	}

	if mode == launcher.ModeBrowser {
		go func() {
			_ = launch()
		}()
	}
	return serve()
}

func randomToken(nbytes int) string {
	b := make([]byte, nbytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

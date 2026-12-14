# Documentation capture entry

Run `ui/e2e/build-capture-panels` from the repository root. The offline build expects the local `kview-build:go1.26.12-node22.23.1` Docker image and `ui/node_modules` populated for Linux from `ui/package-lock.json`. It does not install dependencies, pull an image, or change `ui/dist`. Only the ignored `ui/.capture-panels-dist/` output is mounted writable. Build before starting the capture, not during it.

Serve `/__capture_panels__/` from `ui/.capture-panels-dist/index.html` and its `assets/` subtree under the same prefix; keep `/api/` on the launcher's existing sanitized, allowlisted interception path. Do not serve the product index as fallback. No backend restart or capture-specific production route is needed.

The entry reads the sole selected alias from `/api/contexts` using the browser-only `preview` marker, sets the same explicit context for subsequent product reads, and mounts `DashboardView` directly. It does not render App or supply example panels. Use the existing tab IDs (`dashboard-tab-signals`, `dashboard-tab-dataplane`, `dashboard-tab-history`) and product settings/storage for selection, including History period and chart modes. Missing or ambiguous context blocks dashboard mount. The build contains no captured data.

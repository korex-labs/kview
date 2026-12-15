UI_DIR=ui
EMBED_DIR=internal/server/ui_dist
BINARY_NAME=kview
OUTPUT=$(BINARY_NAME)
DIST_DIR=dist
GOOS?=linux
GOARCH?=amd64
DOCKER_IMAGE=kview-build:go1.27.5-node26.15.0
DOCKER_BUILD?=1
DOCKER_CPUS?=2
DOCKER_MEMORY?=4g
GO_PARALLELISM?=2
export GOMAXPROCS?=2
export GOFLAGS?=-p=$(GO_PARALLELISM)
UI_TEST_SCRIPT?=test
GO_TEST_FLAGS?=-short
GO_CHECK_PACKAGES?=./internal/buildinfo ./internal/cluster ./internal/investigation ./internal/runtime ./internal/session ./internal/viewmeta ./internal/kube/dto ./internal/kube/resource/relationships
GOVULNCHECK_VERSION=v1.6.0
ACTIONLINT_VERSION=v1.7.12
RSRC_VERSION=v0.10.2
COVERAGE_DIR=.artifacts/coverage
CODEX?=codex
KVIEW_E2E_HOST_KUBECONFIG?=
KVIEW_E2E_KUBECONFIG_BUNDLE?=.artifacts/e2e-kubeconfig
KVIEW_E2E_CONTAINER_KUBECONFIG?=/tmp/.kube
KVIEW_E2E_DOCKER_EXTRA_ARGS?=
KVIEW_E2E_KUBECONFIG_ENV=$(if $(KVIEW_E2E_HOST_KUBECONFIG),-e KVIEW_E2E_KUBECONFIG=$(KVIEW_E2E_CONTAINER_KUBECONFIG),-e KVIEW_E2E_KUBECONFIG)
KVIEW_E2E_KUBECONFIG_VOLUME=$(if $(KVIEW_E2E_HOST_KUBECONFIG),-v "$(CURDIR)/$(KVIEW_E2E_KUBECONFIG_BUNDLE):$(KVIEW_E2E_CONTAINER_KUBECONFIG):ro",)
VERSION?=$(shell sh -c 'tag=""; \
	if [ "$$GITHUB_REF_TYPE" = "tag" ] && [ -n "$$GITHUB_REF_NAME" ]; then \
		tag="$$GITHUB_REF_NAME"; \
	else \
		tag=$$(git tag --points-at HEAD --sort=-version:refname 2>/dev/null | head -n 1); \
	fi; \
	if [ -n "$$tag" ]; then \
		printf "%s" "$$tag"; \
	elif git rev-parse --short=12 HEAD >/dev/null 2>&1; then \
		git rev-parse --short=12 HEAD; \
	else \
		printf "dev"; \
	fi')
GO_LDFLAGS=-X github.com/korex-labs/kview/v5/internal/buildinfo.Version=$(VERSION)
DOCKER_RUN_BASE=docker run --rm --cpus=$(DOCKER_CPUS) --memory=$(DOCKER_MEMORY) \
	-e GOMAXPROCS=$(GOMAXPROCS) -e GOFLAGS="$(GOFLAGS)" \
	-u $(shell id -u):$(shell id -g) \
	-e HOME=/tmp \
	-e GOCACHE=/workspace/.cache/go-build \
	-e GOMODCACHE=/workspace/.cache/go-mod \
	-e npm_config_cache=/workspace/.cache/npm \
	-v "$(CURDIR):/workspace" -w /workspace
DOCKER_RUN=$(DOCKER_RUN_BASE) $(DOCKER_IMAGE)

E2E_IMAGE?=$(DOCKER_IMAGE)-e2e
E2E_RUN=$(DOCKER_RUN_BASE) \
	-e PLAYWRIGHT_BROWSERS_PATH=/workspace/.cache/ms-playwright \
	-e PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium \
	$(KVIEW_E2E_KUBECONFIG_ENV) \
	-e KVIEW_E2E_BACKEND_PORT \
	-e KVIEW_E2E_UI_PORT \
	$(KVIEW_E2E_KUBECONFIG_VOLUME) \
	$(KVIEW_E2E_DOCKER_EXTRA_ARGS) \
	$(E2E_IMAGE)

.DEFAULT_GOAL := all
# Never multiply capped containers through make -j.
.NOTPARALLEL:
.PHONY: check-full local-check-go

.PHONY: all check audit security workflow-lint lint-go coverage test-visibility ui generate-app-icons e2e e2e-screenshots build build-webview build-release build-webview-release docker-image clean prepare-cache prepare-e2e-kubeconfig install-git-hooks release-notes release-tag local-check local-audit local-security local-workflow-lint local-lint-go local-coverage local-test-visibility local-ui local-e2e local-e2e-screenshots local-build local-build-webview local-build-release local-build-webview-release

all: install-git-hooks check build

prepare-cache: install-git-hooks
	mkdir -p .cache/go-build .cache/go-mod .cache/npm

prepare-e2e-kubeconfig: prepare-cache
	mkdir -p .cache/ms-playwright
	@if [ -n "$(KVIEW_E2E_HOST_KUBECONFIG)" ]; then \
		rm -rf "$(KVIEW_E2E_KUBECONFIG_BUNDLE)"; \
		mkdir -p "$(KVIEW_E2E_KUBECONFIG_BUNDLE)"; \
		if [ -d "$(KVIEW_E2E_HOST_KUBECONFIG)" ]; then \
			count=$$(find "$(KVIEW_E2E_HOST_KUBECONFIG)" -maxdepth 1 \( -type f -o -type l \) -print | wc -l); \
			if [ "$$count" -eq 0 ]; then \
				echo "No kubeconfig files found in $(KVIEW_E2E_HOST_KUBECONFIG)"; \
				exit 2; \
			fi; \
			find "$(KVIEW_E2E_HOST_KUBECONFIG)" -maxdepth 1 \( -type f -o -type l \) -print -exec cp -L -t "$(KVIEW_E2E_KUBECONFIG_BUNDLE)" {} + >/dev/null; \
		else \
			cp -L "$(KVIEW_E2E_HOST_KUBECONFIG)" "$(KVIEW_E2E_KUBECONFIG_BUNDLE)/config"; \
		fi; \
	fi

install-git-hooks:
	@if [ "$${CI:-}" = "true" ]; then \
		exit 0; \
	fi; \
	if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then \
		exit 0; \
	fi; \
	if [ "$$(git config --get core.hooksPath)" != ".githooks" ]; then \
		git config core.hooksPath .githooks; \
		echo "Git hooks installed from .githooks"; \
	fi

release-notes: install-git-hooks
	@if [ -z "$(TAG)" ]; then \
		echo "usage: make release-notes TAG=v5.5.0"; \
		exit 2; \
	fi
	sh scripts/validate-go-module-tag.sh --strict "$(TAG)"
	CODEX="$(CODEX)" sh scripts/prepare-release-notes.sh "$(TAG)"

release-tag: install-git-hooks
	@if [ -z "$(TAG)" ]; then \
		echo "usage: make release-tag TAG=v5.5.0"; \
		exit 2; \
	fi
	sh scripts/validate-go-module-tag.sh --strict "$(TAG)"
	CODEX="$(CODEX)" sh scripts/prepare-release-notes.sh "$(TAG)"
	sh scripts/validate-go-module-tag.sh --strict "$(TAG)"
	git tag -a "$(TAG)" -m "$(TAG)"
	@echo "Created release tag $(TAG). Push with: git push origin $(TAG)"

check: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-check GO_PARALLELISM=$(GO_PARALLELISM)

# No E2E environment or kubeconfig mounts. Only Go checks need module downloads.
OFFLINE_NODE=$(TEST_CONTAINER) --network none
TEST_CONTAINER=docker run --rm --pull=never --cpus=$(DOCKER_CPUS) --memory=$(DOCKER_MEMORY) \
	-u $(shell id -u):$(shell id -g) -e HOME=/tmp -v "$(CURDIR):/workspace" -w /workspace

.PHONY: demo-mcp
demo-mcp:
	$(TEST_CONTAINER) --network none -e GOPROXY=off -e GOMAXPROCS=$(GOMAXPROCS) \
		-e GOCACHE=/workspace/.cache/go-build -e GOMODCACHE=/workspace/.cache/go-mod \
		$(DOCKER_IMAGE) go test -p 2 -count=1 -v -run '^TestMCPDemo$$' ./internal/server

.PHONY: test-api-contract
test-api-contract: docker-image
	$(TEST_CONTAINER) -e GOMAXPROCS=$(GOMAXPROCS) -e GOCACHE=/workspace/.cache/go-build -e GOMODCACHE=/workspace/.cache/go-mod $(DOCKER_IMAGE) go test -p 2 -count=1 -run '^Test(OpenAPI|MCP|ClusterDetails)' ./internal/server ./internal/dataplane

.PHONY: test-node
test-node: docker-image
	$(OFFLINE_NODE) $(DOCKER_IMAGE) node scripts/test-node.mjs

export AFFECTED_BASE AFFECTED_HEAD GO_CHECK_PACKAGES
.PHONY: check-affected
check-affected: docker-image
	$(TEST_CONTAINER) -e AFFECTED_BASE -e GO_CHECK_PACKAGES -e GOMAXPROCS=$(GOMAXPROCS) \
		-e GOCACHE=/workspace/.cache/go-build -e GOMODCACHE=/workspace/.cache/go-mod \
		$(DOCKER_IMAGE) sh -c 'node scripts/affected-tests.mjs "$${AFFECTED_BASE:-unknown-base}" HEAD --ci'

.PHONY: affected-plan test-selector
test-selector: docker-image
	$(OFFLINE_NODE) $(DOCKER_IMAGE) node --test scripts/affected-tests.test.mjs

affected-plan: docker-image
	$(OFFLINE_NODE) -e AFFECTED_BASE -e AFFECTED_HEAD $(DOCKER_IMAGE) \
		sh -c 'node scripts/affected-tests.mjs "$${AFFECTED_BASE:?set AFFECTED_BASE}" "$${AFFECTED_HEAD:-HEAD}"'

# Explicit extended suite; no coverage or browser E2E.
check-full: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-check UI_TEST_SCRIPT=test:full GO_TEST_FLAGS= GO_CHECK_PACKAGES=./... GO_PARALLELISM=$(GO_PARALLELISM)

audit: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-audit GOVULNCHECK_VERSION=$(GOVULNCHECK_VERSION) ACTIONLINT_VERSION=$(ACTIONLINT_VERSION)

security: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-security GOVULNCHECK_VERSION=$(GOVULNCHECK_VERSION)

workflow-lint: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-workflow-lint ACTIONLINT_VERSION=$(ACTIONLINT_VERSION)

lint-go: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-lint-go

coverage: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-coverage COVERAGE_DIR=$(COVERAGE_DIR)

test-visibility: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-test-visibility

ui: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-ui

generate-app-icons: install-git-hooks docker-image prepare-cache
	sh scripts/generate-app-icons.sh
	$(DOCKER_RUN) /usr/local/go/bin/go run github.com/akavel/rsrc@$(RSRC_VERSION) \
		-arch amd64 \
		-ico packaging/windows/kview.ico \
		-manifest packaging/windows/kview.exe.manifest \
		-o cmd/kview/rsrc_windows_amd64.syso

.PHONY: e2e-image
e2e-image: docker-image
ifeq ($(DOCKER_BUILD),0)
	docker image inspect "$(E2E_IMAGE)" >/dev/null
else
	@set -e; recipe=$$(mktemp); trap 'rm -f "$$recipe"' EXIT; \
	cat Dockerfile Dockerfile.e2e > "$$recipe"; \
	docker build -t "$(E2E_IMAGE)" - < "$$recipe"
endif

e2e: e2e-image prepare-e2e-kubeconfig
	$(E2E_RUN) make local-e2e

e2e-screenshots: e2e-image prepare-e2e-kubeconfig
	$(E2E_RUN) make local-e2e-screenshots SCREENSHOT_GREP="$(SCREENSHOT_GREP)"

build: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-build OUTPUT=$(OUTPUT) VERSION=$(VERSION)

build-webview: install-git-hooks docker-image prepare-cache
	$(DOCKER_RUN) make local-build-webview OUTPUT=$(OUTPUT) VERSION=$(VERSION)

build-release: install-git-hooks docker-image prepare-cache
	mkdir -p $(DIST_DIR)
	$(DOCKER_RUN) make local-build-release GOOS=$(GOOS) GOARCH=$(GOARCH) OUTPUT=$(OUTPUT) VERSION=$(VERSION)

build-webview-release: install-git-hooks docker-image prepare-cache
	mkdir -p $(DIST_DIR)
	$(DOCKER_RUN) make local-build-webview-release GOOS=$(GOOS) GOARCH=$(GOARCH) OUTPUT=$(OUTPUT) VERSION=$(VERSION)

local-check: install-git-hooks
	cd $(UI_DIR) && npm ci --prefer-offline --no-audit --no-fund && npm run typecheck && npm run lint && npm run $(UI_TEST_SCRIPT)
	$(MAKE) local-check-go
	scripts/test-visibility.sh

local-check-go: install-git-hooks
	set -e; GO_PACKAGES=$$(go list $(GO_CHECK_PACKAGES) | grep -v '/$(UI_DIR)/node_modules/'); \
		go vet $$GO_PACKAGES; \
		test_output=$$(mktemp); \
		if go test $(GO_TEST_FLAGS) -parallel $(GO_PARALLELISM) $$GO_PACKAGES > "$$test_output" 2>&1; then \
			sed '/^[?][[:space:]].*\[no test files\]$$/d' "$$test_output"; \
			rm -f "$$test_output"; \
		else \
			cat "$$test_output"; \
			rm -f "$$test_output"; \
			exit 1; \
		fi

local-audit: local-security local-workflow-lint

local-security: install-git-hooks
	go mod verify
	node --test scripts/test-npm-audit-wrapper.mjs
	node scripts/check-npm-vulnerabilities.mjs
	sh scripts/test-govulncheck-wrapper.sh
	GOVULNCHECK_VERSION=$(GOVULNCHECK_VERSION) sh scripts/check-go-vulnerabilities.sh

local-workflow-lint: install-git-hooks
	go run github.com/rhysd/actionlint/cmd/actionlint@$(ACTIONLINT_VERSION) .github/workflows/*.yml

# npm dependencies can contain nested Go packages (for example flatted/golang).
# Resolve project package directories explicitly so golangci-lint never scans node_modules.
local-lint-go: install-git-hooks
	ROOT=$$(pwd); \
		GO_PACKAGES=""; \
		for dir in $$(go list -f '{{.Dir}}' ./... | grep -v '/$(UI_DIR)/node_modules/'); do \
			GO_PACKAGES="$$GO_PACKAGES .$${dir#$$ROOT}"; \
		done; \
		go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.16.0 run $$GO_PACKAGES

local-coverage: install-git-hooks
	mkdir -p $(COVERAGE_DIR)
	GO_PACKAGES=$$(go list ./... | grep -v '/$(UI_DIR)/node_modules/'); \
		test_output=$$(mktemp); \
		if go test -covermode=atomic -coverprofile=$(COVERAGE_DIR)/go-coverage.out $$GO_PACKAGES > "$$test_output" 2>&1; then \
			sed '/^[?][[:space:]].*\[no test files\]$$/d' "$$test_output"; \
			rm -f "$$test_output"; \
		else \
			cat "$$test_output"; \
			rm -f "$$test_output"; \
			exit 1; \
		fi
	go tool cover -func=$(COVERAGE_DIR)/go-coverage.out | tee $(COVERAGE_DIR)/go-coverage-summary.txt
	cd $(UI_DIR) && npm ci --prefer-offline --no-audit --no-fund && npm run test:coverage -- --coverage.reportsDirectory=../$(COVERAGE_DIR)/frontend
	cp $(COVERAGE_DIR)/frontend/coverage-summary.json $(COVERAGE_DIR)/frontend-coverage-summary.json
	scripts/test-visibility.sh | tee $(COVERAGE_DIR)/test-visibility.txt

local-test-visibility: install-git-hooks
	scripts/test-visibility.sh

# Catalog parity is a native test, even when the binary is cross-compiled.
.PHONY: local-check-catalog
local-check-catalog:
	env -u GOOS -u GOARCH -u KVIEW_UPDATE_COMPLETION go test -count=1 -run '^TestCompletionCatalog$$' ./internal/console

local-build local-build-webview local-build-release local-build-webview-release local-ui: local-check-catalog

local-ui: install-git-hooks
	cd $(UI_DIR) && npm ci --prefer-offline --no-audit --no-fund && npm run build
	sh scripts/check-ui-bundle.sh "$(UI_DIR)/dist"
	mkdir -p $(EMBED_DIR)
	find $(EMBED_DIR) -mindepth 1 ! -name placeholder.txt -exec rm -rf {} +
	cp -r $(UI_DIR)/dist/* $(EMBED_DIR)/
	@echo "UI built and copied into $(EMBED_DIR)"

local-e2e: install-git-hooks
	cd $(UI_DIR) && npm ci --prefer-offline --no-audit --no-fund && npm run e2e

local-e2e-screenshots: install-git-hooks
	cd $(UI_DIR) && npm ci --prefer-offline --no-audit --no-fund && if [ -n "$(SCREENSHOT_GREP)" ]; then npm run e2e:screenshots -- -g "$(SCREENSHOT_GREP)"; else npm run e2e:screenshots; fi

local-build: install-git-hooks
	sh scripts/build-with-ui-dist.sh go build -ldflags "$(GO_LDFLAGS)" -o $(OUTPUT) ./cmd/kview
	@echo "Built $(OUTPUT) (browser/server modes; default: browser)"

local-build-webview: install-git-hooks
	sh scripts/build-with-ui-dist.sh go build -tags webview -ldflags "$(GO_LDFLAGS)" -o $(OUTPUT) ./cmd/kview
	@echo "Built $(OUTPUT) with webview support (default: webview)"

local-build-release: install-git-hooks
	mkdir -p $(dir $(OUTPUT))
	CGO_ENABLED=0 GOOS=$(GOOS) GOARCH=$(GOARCH) sh scripts/build-with-ui-dist.sh go build -trimpath -ldflags "$(GO_LDFLAGS) -s -w" -o $(OUTPUT) ./cmd/kview
	@echo "Built $(OUTPUT) ($(GOOS)/$(GOARCH); browser/server modes; default: browser)"

local-build-webview-release: install-git-hooks
	mkdir -p $(dir $(OUTPUT))
	CGO_ENABLED=1 GOOS=$(GOOS) GOARCH=$(GOARCH) sh scripts/build-with-ui-dist.sh go build -tags webview -trimpath -ldflags "$(GO_LDFLAGS) -s -w" -o $(OUTPUT) ./cmd/kview
	@echo "Built $(OUTPUT) ($(GOOS)/$(GOARCH); browser/server/webview modes; default: webview)"

docker-image: install-git-hooks
ifeq ($(DOCKER_BUILD),0)
	@if docker image inspect "$(DOCKER_IMAGE)" >/dev/null 2>&1; then \
		echo "Using Docker image $(DOCKER_IMAGE)"; \
	else \
		echo "Pulling Docker image $(DOCKER_IMAGE)"; \
		docker pull "$(DOCKER_IMAGE)"; \
	fi
else
	docker build -t $(DOCKER_IMAGE) .
endif

clean: install-git-hooks
	rm -rf $(UI_DIR)/dist
	rm -rf $(UI_DIR)/node_modules
	if [ -d $(EMBED_DIR) ]; then find $(EMBED_DIR) -mindepth 1 ! -name placeholder.txt -exec rm -rf {} +; fi
	rm -rf $(DIST_DIR)
	@echo "Cleaned UI dist/node_modules and embedded ui_dist contents"

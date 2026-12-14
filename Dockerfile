ARG NODE_IMAGE=node:26.15.0-bookworm@sha256:b355f0cc26c413eda7a4e04be3d14a992b5aa37ee2a5d772f626f01f77c47255
ARG GO_IMAGE=golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f

FROM ${NODE_IMAGE} AS node

FROM ${GO_IMAGE}

COPY --from=node /usr/local /usr/local

RUN apt-get update \
	&& apt-get install -y --no-install-recommends \
		ca-certificates \
		chromium \
		g++ \
		pkg-config \
		libgtk-3-dev \
		libwebkit2gtk-4.1-dev \
	&& dpkg --compare-versions "$(dpkg-query -W -f='${Version}' ca-certificates)" ge '20250419~deb12u2' \
	&& webkit_pc_dir="$(pkg-config --variable=pcfiledir webkit2gtk-4.1)" \
	&& ln -s "${webkit_pc_dir}/webkit2gtk-4.1.pc" "${webkit_pc_dir}/webkit2gtk-4.0.pc" \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

ENV GOCACHE=/workspace/.cache/go-build \
	GOMODCACHE=/workspace/.cache/go-mod \
	npm_config_cache=/workspace/.cache/npm

RUN go version && node --version && npm --version

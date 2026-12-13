#!/bin/sh
# Smoke-check the fresh output, never the tracked embed snapshot.
set -eu
dist=${1:?expected a Vite output directory}
test -s "$dist/index.html" || { echo 'Missing UI entry point' >&2; exit 1; }
for marker in '/api/console/run' 'Describe in console'; do
    if ! LC_ALL=C grep -Fq -- "$marker" "$dist"/assets/*.js; then
        echo "Missing UI bundle marker: $marker" >&2
        exit 1
    fi
done

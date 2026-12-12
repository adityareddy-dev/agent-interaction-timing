#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build/tmp
export TMPDIR="$PWD/.build/tmp"
npm --cache "$PWD/.build/npm-cache" --registry https://registry.npmjs.org ci --ignore-scripts --no-audit --no-fund >&2
node build.mjs
node run.mjs "$@"

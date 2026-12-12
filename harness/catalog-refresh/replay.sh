#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
revision=7994922a61f20903d70cbe9a0df0211d52afefd3
out=${1:?Supply a new scratch directory}
mkdir -- "$out"
cd "$out"
git init -q source
git -C source fetch --depth=1 --no-tags --quiet https://github.com/webmcpx/webmcpx.git "$revision"
git -C source restore --source="$revision" --staged --worktree -- \
  packages/webmcpx/agent packages/webmcpx/test/{agent,mcp}.test.js
git -C source apply --check "$here/refresh.patch"
git -C source apply "$here/refresh.patch"
npm install --prefix "$PWD" --ignore-scripts --no-audit --no-fund webmcpx@0.2.8
pkg=node_modules/webmcpx
for file in source/packages/webmcpx/agent/*.js; do
  cmp "$file" "$pkg/agent/${file##*/}"
done
mkdir -p "$pkg/test"
cp source/packages/webmcpx/test/{agent,mcp}.test.js "$pkg/test/"
mkdir runner-tmp
export TMPDIR="$PWD/runner-tmp"
cd "$pkg"
node --test --experimental-test-module-mocks test/mcp.test.js
CI=1 node --test --test-name-pattern='an MCP client gets|a route change replaces|every tool stays reachable|a refresh never hands|a tool keeps its name' test/agent.test.js

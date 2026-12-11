#!/usr/bin/env bash
set -euo pipefail
out=${1:?Usage: bash harness/build-flight-demo.sh NEW_DIRECTORY}
mkdir "$out"
cd "$out"
git init -q source
git -C source remote add origin https://github.com/GoogleChromeLabs/webmcp-tools.git
for build in before after; do
  case $build in
    before) rev=d4ae8c418ac787dd38bdcd55d5ed6a0e12c7daf5 ;;
    after)  rev=21d7437a93e736f1ccbde0825724bafcde8385aa ;;
  esac
  git -C source fetch -q --depth 1 --filter=blob:none origin "$rev"
  mkdir "$build"
  git -C source archive "$rev" demos/react-flightsearch | tar -x -C "$build" --strip-components=2
  (cd "$build" && npm ci --no-audit --no-fund && npm run build)
  printf '%s\n' "$rev" > "$build/dist/revision.txt"
done

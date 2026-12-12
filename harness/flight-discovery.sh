#!/usr/bin/env bash
set -euo pipefail
out=${1:?Usage: bash harness/flight-discovery.sh NEW_DIRECTORY}
bash harness/build-flight-demo.sh "$out"
status=0
node harness/run-flight-discovery.mjs "$out/before/dist" "$out/after/dist" 20 > "$out/native.json" || status=$?
npm install --prefix "$out/consumer" --ignore-scripts --no-audit --no-fund webmcpx@0.2.8
node harness/run-flight-consumer.mjs "$out" "$out/consumer/node_modules/webmcpx/agent/mcp.js" 5 > "$out/consumer.json"
node harness/flight-report.mjs "$out/native.json" "$out/consumer.json" | tee "$out/report.json"
exit "$status"

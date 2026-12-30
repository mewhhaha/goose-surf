#!/usr/bin/env bash
# Fetch the packages that libs.mjs bundles, into out/data-libs (not in the repository).
set -euo pipefail
dir="$(cd "$(dirname "$0")/../../../.." && pwd)/out/data-libs"
mkdir -p "$dir"; cd "$dir"
[[ -f package.json ]] || echo '{"private":true}' > package.json
npm install --no-audit --no-fund --ignore-scripts comlink@4 minisearch@7 lunr@2 papaparse@5 sql.js@1 yjs@13 y-websocket@2 \
  ws@8 socket.io@4 socket.io-client@4 tus-js-client@4 pako@2 fflate@0.8 jose@6 esbuild@0

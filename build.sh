#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ $(uname -sm) != 'Linux x86_64' ]]; then
  echo 'Pure-Goose wtime-aot build currently targets Linux x86_64' >&2
  exit 1
fi

source tools/toolchain.sh
mkdir -p out out/assets/fonts
install_goosew toolchain
install_wtime toolchain
goosew="toolchain/$goose/bin/goosew"
wtime="toolchain/wtime-$wtime_version"

build_phase() {
  local label="$1" start end rc=0
  shift
  if [[ "${KS_BUILD_TIMINGS:-0}" != 1 ]]; then "$@"; return; fi
  start="$(date +%s%3N)"
  "$@" || rc=$?
  end="$(date +%s%3N)"
  printf 'build phase %s: %s ms (exit %s)\n' "$label" "$((end - start))" "$rc" >&2
  return "$rc"
}

echo "Browser engine backend: pure-goose (wtime-aot, zero C)"

# Remove legacy C modules if left behind from an older build.
rm -rf out/ks-modules out/ks-intl.node out/engine.so

# Build the pure-Goose Linux x86-64 syscall host module shared by ks-engine and ks-serve.
build_phase "goose-to-wasm/ks-linux-host" "$goosew" src/ks_linux_host.goose \
  --library --target wasm-direct --wasm-memory64 --wasm-fixed-regions \
  --wasm-max-pages 32 --wasm-outline -O2 -o out/ks-linux-host.wasm

if [[ "${1:-}" != --browser ]]; then
  "$goosew" src/utf8_chunks.goose --target wasm-direct --wasm-bundled-host --wasm-max-pages 4096 -O2 -o out/utf8_chunks.wasm
  "$wtime/wtime-aot" out/utf8_chunks.wasm --backend x64 -o out/utf8_chunks
  "$goosew" src/browser.goose --target wasm-direct --wasm-bundled-host --wasm-max-pages 4096 -O2 -o out/kitesurf.wasm
  "$wtime/wtime-aot" out/kitesurf.wasm --backend x64 -o out/kitesurf
fi

# Standalone CDP scene player (pure Goose Wasm).
build_phase "goose-to-wasm/scene" "$goosew" src/scene_host.goose \
  --target wasm-direct --wasm-fixed-regions --wasm-max-pages 2048 -O2 -o out/scene.wasm
python3 tools/scene-wasm.py out/scene.wasm out/assets/scene_host.wasm

rm -f out/assets/fonts/*.ttf out/assets/fonts/*.ttf.lz4 out/assets/fonts/*.ttf.zst
python3 -B tools/pack-assets.py --fonts fonts out/assets/fonts
cp host/encoding-indexes.bin host/ENCODING-LICENSE host/UNICODE-LICENSE out/assets/
python3 -B tools/minify-js.py src/editing/commands.js out/assets/editing.js

# Combine web platform prelude (strip comments and redundant whitespace).
{ sed 's/^export //' host/cache-store.mjs; cat src/web/*.js; } | python3 -B tools/minify-js.py > out/assets/web.js
if command -v node >/dev/null; then
  cp out/assets/web.js out/web.cjs
  node --check out/web.cjs
  rm out/web.cjs
  cp out/assets/editing.js out/editing.cjs
  node --check out/editing.cjs
  rm out/editing.cjs
fi

# Build pure-Goose ks-engine (Wasm64 sparse stacks + pure-Goose Linux syscall host).
build_phase "goose-to-wasm/ks-engine" "$goosew" src/ks_engine.goose \
  --target wasm-direct --wasm-memory64 --wasm-sparse-stacks --wasm-stack-reserve 2G \
  --wasm-bundled-host -O2 -o out/ks-engine.wasm
# Compiling the module as one unit makes scripts, style and layout faster, for
# about three seconds of build time. ks-serve gets slower that way, because its
# most used runtime helper is then called instead of inlined.
build_phase "wtime-aot/ks-engine" "$wtime/wtime-aot" out/ks-engine.wasm \
  --backend x64 --target-cpu x86-64-v3 --whole-program --host out/ks-linux-host.wasm -o out/ks-engine.new
mv out/ks-engine.new out/ks-engine
rm -f out/ks-engine.wasm

if [[ "${1:-}" != --browser ]]; then
  build_phase "goose-to-wasm/es" "$goosew" src/es_main.goose \
    --target wasm-direct --wasm-memory64 --wasm-sparse-stacks --wasm-stack-reserve 256M \
    --wasm-bundled-host -O2 -o out/es.wasm
  build_phase "wtime-aot/es" "$wtime/wtime-aot" out/es.wasm \
    --backend x64 --target-cpu x86-64-v3 --whole-program -o out/es.new
  mv out/es.new out/es
  rm -f out/es.wasm
fi

# Optional startup allocation hint.
if out/ks-engine --record-startup out/assets > out/assets/web.slots.new && [[ -s out/assets/web.slots.new ]]; then
  mv out/assets/web.slots.new out/assets/web.slots
else
  rm -f out/assets/web.slots.new out/assets/web.slots
  echo 'Skipping the optional startup allocation profile' >&2
fi

# Each program starts from a snapshot of its JavaScript. Without one it compiles the text at each
# start, which works, but only slower: no test would notice. So a build that can't record one fails.
record_snapshot() {
  local binary=$1 asset=$2 record=$3 pack=$4 raw=out/ks-prelude.raw
  rm -f "out/assets/$asset.seal" "out/assets/$asset.snapshot" "$raw"
  if ! "out/$binary" "$record" out/assets > "$raw" || [[ ! -s "$raw" ]] ||
     ! python3 tools/pack-assets.py "$pack" out/assets "out/assets/$asset.snapshot" < "$raw"; then
    rm -f "$raw"
    echo "Cannot record the startup snapshot of out/assets/$asset.js with out/$binary" >&2
    return 1
  fi
  rm -f "$raw"
}

record_snapshot ks-engine web --record-prelude --embed

# Build pure-Goose ks-serve native CDP host.
if [[ "${KS_NATIVE_HOST:-auto}" != 0 ]]; then
  python3 -B tools/bundle-host.py > out/assets/host.js
  if command -v node >/dev/null; then
    cp out/assets/host.js out/host.cjs
    node --check out/host.cjs
    rm out/host.cjs
  fi
  # The limits in src/ks_host_io.goose and src/ks_host.goose count on 4G.
  build_phase "goose-to-wasm/ks-serve" "$goosew" src/ks_host.goose \
    --target wasm-direct --wasm-memory64 --wasm-sparse-stacks --wasm-stack-reserve 4G \
    --wasm-bundled-host --wasm-outline -O2 -o out/ks-serve.wasm
  build_phase "wtime-aot/ks-serve" "$wtime/wtime-aot" out/ks-serve.wasm \
    --backend x64 --target-cpu x86-64-v3 --host out/ks-linux-host.wasm -o out/ks-serve.new
  mv out/ks-serve.new out/ks-serve
  rm -f out/ks-serve.wasm
  record_snapshot ks-serve host --record-host --embed-host
fi

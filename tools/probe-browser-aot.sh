#!/usr/bin/env bash
# Compile-only comparison. Never load a candidate into the browser host:
# the existing engine binary retains all sandbox and native host contracts.
set -euo pipefail
cd "$(dirname "$0")/.."
probe="$(mktemp -d)"
trap 'rm -rf "$probe"' EXIT
outdir="${1:-out/pr-wpt}"
mkdir -p "$outdir"
log="$outdir/browser-aot-probe.tsv"
printf 'phase\tstatus\twall_ms\toutput_bytes\n' > "$log"
source tools/toolchain.sh
phase() {
  local name="$1" artifact="$2" start finish rc=0 bytes=0
  shift 2
  start="$(date +%s%3N)"
  timeout --kill-after=5s 240s "$@" || rc=$?
  finish="$(date +%s%3N)"
  if [[ -f "$artifact" ]]; then bytes="$(stat -c '%s' "$artifact")"; fi
  printf '%s\t%s\t%s\t%s\n' "$name" "$rc" "$((finish - start))" "$bytes" | tee -a "$log"
  return "$rc"
}
install_goosew "$probe"
install_wtime "$probe"
wasm="$probe/browser-engine.wasm"
elf="$probe/ks-engine"
compiler="$probe/$goose/bin/goosew"
aot="$probe/wtime-$wtime_version/wtime-aot"
phase goose-linux-host "$probe/host.wasm" "$compiler" src/ks_linux_host.goose \
  --library --target wasm-direct --wasm-memory64 --wasm-fixed-regions \
  --wasm-max-pages 32 --wasm-outline -O2 -o "$probe/host.wasm"
phase goose-latest-to-wasm "$wasm" "$compiler" src/ks_engine.goose --target wasm-direct \
  --wasm-memory64 --wasm-sparse-stacks --wasm-stack-reserve 2G --wasm-bundled-host -O2 -o "$wasm"
test -s "$wasm"
phase wtime-aot-elf "$elf" "$aot" "$wasm" --backend x64 --target-cpu x86-64-v3 \
  --whole-program --host "$probe/host.wasm" -o "$elf"
test -x "$elf"
file "$elf"
PYTHONPATH=tools python3 -B -c 'from engine_layout import check_static; import sys; from pathlib import Path; check_static(Path(sys.argv[1]))' "$elf"
echo 'Compile probe succeeded. The candidate was not run and is not approved to replace the sandboxed engine.'

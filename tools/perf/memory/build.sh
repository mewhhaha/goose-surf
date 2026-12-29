#!/usr/bin/env bash
# Build a browser with memory probes in out/memprof/. The checkout and out/ks-serve stay as they are.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
copy="$root/out/memprof"
mkdir -p "$copy" "$root/toolchain"
touch "$copy/.memprof-copy"
rm -rf "$copy/src" "$copy/tools" "$copy/host"
cp -a "$root"/{src,tools,host,build.sh} "$copy/"
for name in toolchain fonts licenses; do ln -sfn "$root/$name" "$copy/$name"; done
for name in "$root"/{FONT-LICENSE,LICENSE,NOTICE}; do cp "$name" "$copy/"; done
python3 "$here/instrument.py" "$copy"
cd "$copy"
log="$copy/build.log"
if ! KS_SPLIT_BROWSER="${KS_SPLIT_BROWSER:-1}" KS_NATIVE_HOST=1 bash build.sh --browser > "$log" 2>&1 || [[ ! -x out/ks-serve ]]; then
  grep -E 'error|needs' -A4 "$log" | head -60 >&2
  echo "Build failed. The whole log is $log" >&2
  exit 1
fi
echo "$copy/out/ks-serve"

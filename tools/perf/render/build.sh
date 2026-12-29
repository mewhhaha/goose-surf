#!/usr/bin/env bash
# Build an instrumented browser in out/perf-render/out. The checkout's
# sources and its own out/ks-* files stay as they are.
# PLANT="FILE:FUNCTION=MICROSECONDS ..." makes functions slow on purpose, in a
# build of its own: out/perf-render-planted/out. It checks the profiler.
set -euo pipefail
cd "$(dirname "$0")/../../.."
here=tools/perf/render
dir=out/perf-render${PLANT:+-planted}
mkdir -p "$dir" toolchain
rm -rf "${dir:?}"/{src,host,fonts,tools,build.sh}
cp -r src host fonts tools build.sh "$dir/"
ln -sfn "$PWD/toolchain" "$dir/toolchain"
python3 -B "$here/instrument.py" "$here/stages.json" "$dir/src" ${PLANT:-}
cat "$here/stages.c" >> "$dir/src/native/es_jit.c"
KS_SPLIT_BROWSER="${KS_SPLIT_BROWSER:-1}" bash "$dir/build.sh" --browser > "$dir/build.log" 2>&1 || {
  grep -nE 'error|Error' "$dir/build.log" | head -20 >&2
  echo "Build failed. See $dir/build.log" >&2
  exit 1
}
echo "Built $dir/out/ks-serve"

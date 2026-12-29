#!/usr/bin/env bash
# Build ks-engine and ks-serve for profiling in out/perf-native. The normal
# build in out/ stays as it is. Skips the work if no input changed.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
dir="$root/out/perf-native"
cd "$root"
inputs=(build.sh src host fonts tools/*.sh tools/*.py tools/perf/native/{build.sh,cc,names.mjs,patch-jit.py})
stamp="$(find "${inputs[@]}" -type f -not -path '*/__pycache__/*' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)"
if [[ -f "$dir/stamp" && "$(cat "$dir/stamp")" == "$stamp" ]]; then exit 0; fi
echo 'Building the profiling variant in out/perf-native (one to two minutes)' >&2
mkdir -p toolchain "$dir/tree" "$dir/names"
rm -f "$dir/stamp"
rm -rf "$dir/tree/src" "$dir/tree/host" "$dir/tree/fonts" "$dir/tree/tools"
mkdir -p "$dir/tree/tools"
cp -r build.sh src host fonts "$dir/tree/"
cp tools/*.sh tools/*.py "$dir/tree/tools/"
ln -sfn "$root/toolchain" "$dir/tree/toolchain"
source tools/toolchain.sh
install_goosew toolchain > /dev/null
export GOOSE_STDLIB="$dir/stdlib"
node "$here/names.mjs" "toolchain/$goose/bin/goosew" "$root" "$dir/work" "$dir/names"
if ! KS_PERF_TOOL="$here" KS_PERF_NAMES="$dir/names" KS_PERF_CC="${CC:-clang}" CC="$here/cc" \
    KS_SPLIT_BROWSER=1 bash "$dir/tree/build.sh" --browser > "$dir/build.log" 2>&1; then
  tail -40 "$dir/build.log" >&2
  echo "The build failed. Full log: $dir/build.log" >&2
  exit 1
fi
echo "$stamp" > "$dir/stamp"

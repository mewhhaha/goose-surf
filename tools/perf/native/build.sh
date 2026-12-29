#!/usr/bin/env bash
# Build ks-engine and ks-serve in out/perf-native together with a table that
# says which function is at which address. The programs are byte for byte those of
# the ordinary build. Skips the work if no input changed.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
dir="$root/out/perf-native"
cd "$root"
inputs=(build.sh src host fonts tools/*.sh tools/*.py tools/perf/native/{build.sh,names.mjs})
stamp="$(find "${inputs[@]}" -type f -not -path '*/__pycache__/*' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)"
if [[ -f "$dir/stamp" && "$(cat "$dir/stamp")" == "$stamp" ]]; then exit 0; fi
echo 'Building with function names in out/perf-native (about half a minute)' >&2
mkdir -p toolchain "$dir/tree/tools" "$dir/names"
rm -f "$dir/stamp"
rm -rf "$dir/tree/src" "$dir/tree/host" "$dir/tree/fonts"
cp -r build.sh src host fonts "$dir/tree/"
cp tools/*.sh tools/*.py "$dir/tree/tools/"
ln -sfn "$root/toolchain" "$dir/tree/toolchain"
# Keep the wasm, which has the names, and ask for the address of each function.
sed -i -E -e 's/^(rm -f out\/ks-engine\.wasm|  rm -f out\/ks-serve\.wasm)$/:/' \
  -e 's/-O2 -o out\/ks-(engine|serve)\.wasm/--wasm-names &/' \
  -e 's/-o out\/ks-(engine|serve)\.new$/--function-map &/' "$dir/tree/build.sh"
if [[ $(grep -c -- '--wasm-names' "$dir/tree/build.sh") != 2 || $(grep -c -- '--function-map' "$dir/tree/build.sh") != 2 ]]; then
  echo 'build.sh changed. Adjust the edits in tools/perf/native/build.sh.' >&2; exit 1
fi
if ! bash "$dir/tree/build.sh" --browser > "$dir/build.log" 2>&1; then
  tail -40 "$dir/build.log" >&2
  echo "The build failed. Full log: $dir/build.log" >&2
  exit 1
fi
for name in ks-engine ks-serve; do
  node "$here/names.mjs" "$dir/tree/out/$name" "$dir/names/$name.json" "$dir/tree/src" toolchain/goose-to-wasm-*/bin/stdlib
done
echo "$stamp" > "$dir/stamp"

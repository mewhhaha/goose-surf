#!/usr/bin/env bash
# Builds a browser with the JavaScript profiler into out/js-profile/out. The
# ordinary build in out/ stays as it is. Takes about as long as one.
set -euo pipefail
cd "$(dirname "$0")/../../.."
root="$PWD" tree="$PWD/out/js-profile"
mkdir -p toolchain "$tree/out"
find "$tree" -mindepth 1 -maxdepth 1 ! -name out -exec rm -rf {} +
for item in *; do
  case "$item" in out|src|build.sh) ;; *) ln -s "$root/$item" "$tree/$item" ;; esac
done
cp -r src build.sh "$tree/"
# Lines stay where they are in src/web.
[[ $(grep -c '| python3 -B tools/minify-js.py' "$tree/build.sh") == 1 ]]
sed -i 's/| python3 -B tools\/minify-js.py//' "$tree/build.sh"
cp tools/perf/js/es_prof.goose "$tree/src/es_prof.goose"
(cd "$tree" && patch -s -p1 < "$root/tools/perf/js/hooks.patch")
cc="${CC:-cc}"
"$cc" tools/perf/js/offsets.c -o "$tree/offsets"
"$tree/offsets" > "$tree/offsets.goose"
python3 -B tools/perf/js/instrument.py "$tree/src" "$tree/offsets.goose"
bash "$tree/build.sh" --browser > "$tree/out/build.log" 2>&1 || { grep -E -A3 'error|Error' "$tree/out/build.log" | head -40 >&2; exit 1; }
# Recording fails when it finds the positions it is asked for, after printing them.
(cd "$tree"; export KS_JS_PROFILE_MAP=1
 out/ks-engine --record-prelude out/assets 2> out/web.places > /dev/null || true
 out/ks-serve --record-host out/assets 2> out/host.places > /dev/null || true)
grep -q '^T ' "$tree/out/web.places" && grep -q '^T ' "$tree/out/host.places"
"$cc" -O2 -Wall -Itools/perf/js tools/perf/js/sampler.c -o "$tree/out/js-sampler"
# web.js is these files one after another. Lines in it are found again with this.
python3 - "$tree/out/web.map" <<'PY'
import glob, sys
line, rows = 1, []
for f in ['host/cache-store.mjs', *sorted(glob.glob('src/web/*.js'))]:
    rows.append(f'{line} {f}')
    line += open(f, 'rb').read().count(b'\n')
open(sys.argv[1], 'w').write('\n'.join(rows) + '\n')
PY
echo "JavaScript profiler: $tree/out"

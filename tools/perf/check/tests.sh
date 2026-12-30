#!/usr/bin/env bash
# tests.sh DIR OUT [REF]: the project's own tests as they are at REF (default origin/main), run in the
# build DIR on both hosts, JOBS at once (default 4). What fails runs once more alone, as some tests
# measure time. Writes "exit code, test, host" to OUT.txt, in order, and the output to OUT/.
dir=$(realpath "$1") out=$(realpath -m "$2") ref=${3:-origin/main}
mkdir -p "$out"; cd "$dir" || exit 1
export KITESURF_TEST_DEPS="$PWD/examples" out
rm -f "$out.txt" "$out"/*.code
one() { # test, host
  n=$(basename "$1" .mjs)
  KS_HOST=${2#node} timeout 150 node "$1" > "$out/$n.${2##*/}" 2>&1 < /dev/null
  echo "$? $n $2" > "$out/$n.${2##*/}.code"
}
py() { timeout 900 python3 "$1" > "$out/$1" 2>&1 < /dev/null; echo "$? $1" > "$out/$1.code"; }
export -f one py
{
  for t in test-js-engine.py test-engine-gc.py; do echo "py $t"; done
  for t in $(git ls-tree --name-only "$ref" test/ | grep '\.mjs$' | grep -vE 'playwright-features|wpt-suite|launchers|manifest') \
           $(git ls-tree --name-only "$ref" | grep '^test-engine.*\.mjs$'); do
    echo "one $t out/ks-serve"; echo "one $t node"
  done
} > "$out/list"
xargs -P "${JOBS:-4}" -d '\n' -I{} bash -c '{}' < "$out/list"
while read -r line; do # alone, unless files are missing that no second run brings
  set -- $line; n=$(basename "$2" .mjs); f="$out/$n${3:+.${3##*/}}"
  if ! grep -q '^0 ' "$f.code" && ! grep -qE 'ENOENT|ERR_MODULE_NOT_FOUND|No such file' "$f"; then bash -c "$line"; fi
done < "$out/list"
cat "$out"/*.code | sort -k2 > "$out.txt"
echo END >> "$out.txt"

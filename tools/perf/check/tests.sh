#!/usr/bin/env bash
# tests.sh DIR OUT [REF]: the project's own tests as they are at REF (default origin/main), run in the
# build DIR on both hosts. Writes "exit code, test, host" to OUT.txt and the output to OUT/.
dir=$(realpath "$1") out=$(realpath -m "$2") ref=${3:-origin/main}
mkdir -p "$out"; cd "$dir" || exit 1
export KITESURF_TEST_DEPS="$PWD/examples"
: > "$out.txt"
for t in $(git ls-tree --name-only "$ref" test/ | grep '\.mjs$' | grep -vE 'playwright-features|wpt-suite|launchers|manifest') \
         $(git ls-tree --name-only "$ref" | grep '^test-engine.*\.mjs$'); do
  n=$(basename "$t" .mjs)
  for h in out/ks-serve ""; do
    KS_HOST=$h timeout 150 node "$t" > "$out/$n.${h:+native}" 2>&1 < /dev/null
    echo "$? $n ${h:-node}" >> "$out.txt"
  done
done
for t in test-js-engine.py test-engine-gc.py; do
  timeout 900 python3 "$t" > "$out/$t" 2>&1 < /dev/null
  echo "$? $t" >> "$out.txt"
done
echo END >> "$out.txt"

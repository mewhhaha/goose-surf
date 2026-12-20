#!/usr/bin/env bash
set -euo pipefail
[[ "$MODE" == stock || "$MODE" == counter ]]
mkdir raw
{
  printf '%s\n' "$GITHUB_SHA" "$BASE" "$FIX" "$GITHUB_RUN_ID" "$MODE"
  uname -smr
  node --version
  lscpu | grep -E '^(Model name|CPU\(s\)):'
  clang --version
  sha256sum tools/churn169*
} | tee raw/provenance.txt
for ARM in base fix; do
  export ARM
  sha="$BASE"
  if [[ "$ARM" == fix ]]; then sha="$FIX"; fi
  mkdir "$ARM"
  git archive "$sha" | tar -x -C "$ARM"
  cp tools/churn169{.py,-check.mjs} "$ARM/tools/"
  (
    cd "$ARM"
    python3 -B tools/churn169.py
    node --check tools/churn169-run.mjs
    node --check src/web/5-window.js
    timeout 360s bash build.sh --browser
    if [[ "$ARM" == base ]]; then cp ../test/inline-image-lifetime.mjs test/; fi
    sha256sum src/web/5-window.js test/inline-image-lifetime.mjs src/native/sandbox.c tools/bench-browser.mjs tools/churn169-run.mjs build.sh out/ks-engine out/ks-serve | tee "../raw/$ARM-digests.txt"
  )
  if [[ "$MODE" == stock ]]; then
    test "$(git hash-object "$ARM/src/web/5-window.js")" = "$(git rev-parse "$sha:src/web/5-window.js")"
  fi
done
unset ARM
failed=0
run_probe() {
  local arm="$1" series="$2" sample="$3" host="$4" name="$1-$2-$3"
  echo "$name" | tee -a raw/order.txt
  if (cd "$arm" && SERIES="$series" KS_HOST="$host" STAGE=image BATCHES=120 timeout -k 5s 360s node tools/churn169-run.mjs goose resources) >"raw/$name.json"; then
    if [[ "$MODE" == counter ]]; then
      node -e 'const d=require(process.argv[1]);console.log(d.events.at(-1));require("node:assert/strict").equal(d.events.length,25)' "./raw/$name.json" || failed=1
    fi
  else
    echo "Failed $name"
    failed=1
  fi
}
rounds=(1)
if [[ "$MODE" == stock ]]; then rounds+=(2); fi
for round in "${rounds[@]}"; do
  if [[ "$round" == 1 ]]; then
    arms=(base fix)
    cases=(three six four pairs blocks)
    if [[ "$MODE" == counter ]]; then cases+=(touch); fi
  else
    arms=(fix base)
    cases=(blocks pairs four six three)
  fi
  for series in "${cases[@]}"; do
    for arm in "${arms[@]}"; do run_probe "$arm" "$series" "$round" out/ks-serve; done
  done
done
if [[ "$MODE" == stock ]]; then
  for arm in base fix; do
    run_probe "$arm" proof native out/ks-serve
    run_probe "$arm" proof node ''
  done
  for f in raw/*-proof-*.json; do
    test -s "$f" && cmp raw/base-proof-native.json "$f" || failed=1
  done
fi
exit "$failed"

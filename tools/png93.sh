#!/usr/bin/env bash
set -euo pipefail
[[ "$MODE" == stock || "$MODE" == observe ]]
node --version
lscpu | grep -E '^(CPU\(s\)|Model name):'
clang --version
sha256sum tools/png93.patch
for ARM in base copy; do
  export ARM
  mkdir trial
  git archive "$BASE" | tar -xf - -C trial
  cp tools/png93-*.{mjs,py} trial/tools/
  if [[ "$ARM" == copy ]]; then git apply --directory=trial tools/png93.patch; fi
  (
    cd trial
    python3 -B tools/png93-prepare.py
    for f in tools/png93-*.mjs src/web/5-window.js; do node --check "$f"; done
    sha256sum src/{ks_web,ks_image}.goose src/web/5-window.js src/native/sandbox.c build.sh
    timeout 360s bash build.sh --browser
    sha256sum out/ks-engine out/ks-serve
  )
  mv trial "$ARM"
done
cmp base/src/native/sandbox.c copy/src/native/sandbox.c
cmp base/build.sh copy/build.sh
cmp base/tools/png93-run.mjs copy/tools/png93-run.mjs
mkdir reports
failed=0
probe() {
  local name="$1-$2-$3-$4" host=out/ks-serve
  if [[ "$4" == node ]]; then host=''; fi
  echo "RUN93 $name"
  if ! (cd "$1" && ARM="$1" SERIES="$2" ROUND="$3" KS_HOST="$host" timeout -k 5s 65s node tools/png93-run.mjs goose resources) >"reports/$name.out" 2>"reports/$name.err"; then
    echo "FAIL93 $name"
    grep -E '^AssertionError|^Error:|^TypeError|^    at .*png93-|^\+ +[0-9]+$|^- +[0-9]+$' "reports/$name.err" | head -12 | cut -c1-160 || true
    grep -E '^([0-9]+ !== [0-9]+|  (actual|expected): [0-9]+|[+-] +[a-zA-Z]+: [0-9]+)' "reports/$name.err" | head -10 | cut -c1-100 || true
    failed=1
  fi
  if [[ "$2" != proof ]]; then grep '^TREE93 ' "reports/$name.out" || failed=1; fi
  grep -E '^(TIME93 |COUNTS93 |PROOF93 |\{"image":)' "reports/$name.out" || failed=1
}
if [[ "$MODE" == stock ]]; then
  for series in three four six distinct unique disabled; do
    for arm in base copy; do probe "$arm" "$series" 1 native; done
  done
  for series in disabled unique distinct six four three; do
    for arm in copy base; do probe "$arm" "$series" 2 native; done
  done
else
  for series in three four six distinct unique disabled blocks pairs touch; do
    for arm in base copy; do probe "$arm" "$series" 1 native; done
  done
fi
for arm in base copy; do
  for host in native node; do
    probe "$arm" proof 1 "$host"
    cmp reports/base-proof-1-native.out "reports/$arm-proof-1-$host.out" || failed=1
  done
done
if [[ "$MODE" == stock ]]; then
  checks=(inlineImageLifetime imageCredentials imageSourceReplacement imageSetCandidates svgImageLifecycle svgImageSize svgImageSubresources externalFilterDocuments cacheControls cssImageLifetime imageTextLifetime pngOrientationProfiles)
  for arm in base copy; do
    echo "GC93 $arm"
    (cd "$arm" && timeout 120s python3 test-engine-gc.py) >"reports/$arm.gc" 2>&1 || failed=1
    tail -3 "reports/$arm.gc" | cut -c1-150
    for host in native node; do
      binary=out/ks-serve
      if [[ "$host" == node ]]; then binary=''; fi
      log="reports/$arm-$host.check"
      if ! (cd "$arm" && KS_HOST="$binary" timeout -k 5s 120s node test/playwright-features.mjs "${checks[@]}") >"$log" 2>&1; then
        echo "FAIL93 $arm $host contracts"
        grep -E '^AssertionError|^Error:|^TypeError|^    at .*test/' "$log" |head -10|cut -c1-138 || true
        failed=1
      fi
      for check in "${checks[@]}"; do
        if grep -Eq "^ok +$check " "$log"; then echo "PASS93 $arm $host $check"
        else echo "MISSING93 $arm $host $check";failed=1;fi
      done
    done
  done
fi
exit "$failed"

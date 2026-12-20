#!/usr/bin/env bash
set -euo pipefail
rev="$1"
case "$rev" in
  base) sha="$BASE";;
  fix) sha="$FIX";;
  *) exit 1;;
esac
mkdir "build-$rev"
git archive "$sha" | tar -x -C "build-$rev"
cp tools/image-93-{prepare.py,sample.mjs,run.py} "build-$rev/tools/"
cd "build-$rev"
mkdir raw
trap 'mv raw "../results/$rev"' EXIT
timeout 360s bash build.sh --browser
if [[ "$rev" = base ]]; then
  cp ../test/{inline-image-lifetime,playwright-features}.mjs test/
fi
python3 -B tools/image-93-prepare.py
node --check tools/image-93-run.mjs
{
  printf '%s\n' "$GITHUB_SHA" "$sha" "$GITHUB_RUN_ID" "$rev" "$ORDER"
  uname -smr
  node --version
  lscpu | grep -E '^(Model name|CPU\(s\)):'
  clang --version
  sha256sum src/web/5-window.js test/{inline-image-lifetime,playwright-features}.mjs tools/bench-browser.mjs tools/image-93-* build.sh src/native/sandbox.c out/ks-engine out/ks-serve
} | tee raw/provenance.txt
failed=0
python3 -Bu tools/image-93-run.py || failed=1
if [[ "$rev" = base ]]; then
  if KS_HOST=out/ks-serve timeout 100s node test/playwright-features.mjs inlineImageLifetime | tee raw/regression.log; then
    echo "Base unexpectedly passed"
    failed=1
  else
    grep -F 'the first inline bitmap should have been evicted' raw/regression.log || failed=1
  fi
else
  checks=(inlineImageLifetime imageCredentials imageSourceReplacement cacheControls svgImageSize)
  for host in native node; do
    export KS_HOST=
    if [[ "$host" = native ]]; then export KS_HOST=out/ks-serve; fi
    timeout 100s node test/playwright-features.mjs "${checks[@]}" | tee "raw/$host.log" || failed=1
    for check in "${checks[@]}"; do grep -Eq "^ok +$check " "raw/$host.log" || failed=1; done
  done
  # Existing CSS guards explicitly collect. Keep these fresh-host checks out of the ordinary series.
  KS_HOST=out/ks-serve timeout 100s node test/playwright-features.mjs imageTextLifetime cssImageLifetime | tee raw/css-separate.log || failed=1
  for check in imageTextLifetime cssImageLifetime; do grep -Eq "^ok +$check " raw/css-separate.log || failed=1; done
fi
exit "$failed"

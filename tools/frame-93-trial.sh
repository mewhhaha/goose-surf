#!/usr/bin/env bash
set -euo pipefail
export REV="$1"
case "$REV" in
  base) sha="$BASE";;
  fix) sha="$FIX";;
  *) exit 1;;
esac
mkdir sample
git archive "$sha" | tar -x -C sample
cp tools/frame-93-{counters.h,owners.py,prepare.py,sample.mjs,report.py} sample/tools/
cd sample
mkdir raw
trap 'mv raw "../results/$REV"' EXIT
python3 -B tools/frame-93-owners.py
python3 -B tools/frame-93-prepare.py
node --check tools/frame-93-run.mjs
node --check tools/frame-93-sample.mjs
timeout 360s bash frame-owner-build.sh --browser
{
  printf '%s\n' "$GITHUB_SHA" "$sha" "$REV" "$GITHUB_REF_NAME" "$GITHUB_RUN_ID" "$FRAME_HEAP_MODE"
  uname -smr
  node --version
  clang --version
  lscpu | grep -E '^(Model name|CPU\(s\)):'
  sha256sum build.sh frame-owner-build.sh tools/frame-93-counters.h tools/frame-93-owners.py src/ks_engine.goose src/es_gc.goose src/es_core.goose src/es_script_gc.goose tools/bench-browser.mjs tools/frame-93-run.mjs test-engine-gc.py src/native/sandbox.c out/ks-engine out/ks-serve
} | tee raw/provenance.txt
timeout 120s python3 -Bu test-engine-gc.py | tee raw/weak.txt
timeout 90s node test/native-limits.mjs | tee raw/limits.txt
timeout 90s node test/native-origins.mjs | tee raw/origins.txt
for kind in fixed unique; do
  KS_FIXTURE_ORIGINS=http://127.0.0.1:37693 KS_HOST=out/ks-serve INPUT_KIND="$kind" timeout -k 5s 480s node tools/frame-93-run.mjs goose frames
done
python3 -Bu tools/frame-93-report.py
mv raw "../results/$REV"
trap - EXIT
cd ..
mv sample "checked-$REV"

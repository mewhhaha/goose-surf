#!/usr/bin/env bash
# One AB and one BA pair, two cycles per fresh host. Run checks and
# phase probes separately from the uninstrumented latency and PSS runs.
set -euo pipefail
export ROUNDS=80 KS_MAX_ENGINES=6
export CLOCK_TICKS="$(getconf CLK_TCK)"
mkdir -p reports
{ uname -sm; grep -m1 'model name' /proc/cpuinfo; getconf CLK_TCK; node --version; } | tee reports/runner.txt
run93() (
  cd "$1"
  mkdir -p "../reports/$1"
  if [[ ! -e raw ]]; then ln -s "../reports/$1" raw; fi
  export KITESURF_TEST_DEPS="${FIXTURE_DEPS:-$PWD/examples}"
  sha256sum -c binaries.sha256
  KS_HOST="out/$2" timeout 180s node out/run93.mjs "$3" workers "$4"
)
for rev in base patch; do
  run93 "$rev" ks-observed observed check
  cp "$rev/out/reclaim93" "reports/$rev/collections.jsonl"
done
for rev in patch base; do
  run93 "$rev" ks-timed timed phase
  cp "$rev/out/phases.csv" "reports/$rev/phases.csv"
done
for pair in 1 2; do
  order="base patch"
  if [[ "$pair" == 2 ]]; then order="patch base"; fi
  for rev in $order; do run93 "$rev" ks-serve stock "$pair"; done
done

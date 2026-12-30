#!/usr/bin/env bash
# features.sh DIR LOG [node]: all browser checks in the build DIR, on the native host or on Node.
# Some fail on main too, so run main as well and compare the lines that start with ok and FAIL.
cd "$1" || exit 1
export KITESURF_TEST_DEPS="$PWD/examples"
[ "${3:-}" = node ] || export KS_HOST=out/ks-serve
timeout 1500 node test/playwright-features.mjs > "$2" 2>&1
echo "exit $?, $(grep -c '^ok' "$2") ok, $(grep -c '^FAIL' "$2") failed"

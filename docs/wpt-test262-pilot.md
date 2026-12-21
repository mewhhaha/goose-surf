# Six Test262 sources in WPT

The phase checks are independent Node-only controls. The source comparison reports
**zero Surf or browser results** and runs no WPT wrappers.

This local comparison keeps the WPT manifest identity of six ordinary scripts.
It uses the existing WPT Python environment with PyYAML, Git and Node.
The Scriptw scorecard has a different pin and selection. Its guard and results
are independent of this comparison.

```sh
node --experimental-vm-modules tools/wpt-test262-pilot.mjs --self-test
node tools/wpt-test262-pilot.mjs --map "$WPT" "$MANIFEST" > map.json
node --experimental-vm-modules tools/wpt-test262-pilot.mjs --compare-node "$WPT" "$MANIFEST" > comparison.json
```

`WPT` points to a Git checkout at the scorecard's WPT revision.
`MANIFEST` points to the pinned v9 inventory used for the coverage ledger.
The tool checks its SHA-256 and resolves each source blob at that commit before
using it. The pilot reads only the six named test sources and two harness
scripts. Their metadata requires no additional includes, imports or host APIs.
Each script runs in a fresh Node VM context. Keep this list limited to reviewed,
trusted inputs. VM contexts do not sandbox arbitrary scripts.

The first two NumberFormat tests finish normally, including the one which
catches RangeError inside `assert.throws`. A parse negative must fail during
compilation. Its body must never execute. A runtime negative must compile and
throw during evaluation. Only an observed phase and constructor name together
can match the expected pair. Module linking, setup errors and unavailable
module support have distinct observations.

## Joining the coverage ledger

Join the mapping on `(wpt, type, url)`, keeping the entire generated URL.
Carry `vendor`, `manifestSha256`, `defaultIncludes` and each row's path, blob,
mode, flags, features, includes and negative metadata as provenance.
The optional `comparison` belongs only to `comparisonEngine` (standalone V8).
Both commands emit zero wrapper executions. Leave Surf host, attempt, result
and pass counts untouched.

## Protected wrapper plan

Use a fresh, isolated Browser job with its usual protected build, pinned
`WPT_SRC` and `KITESURF_SRC` checkouts, installed runner dependencies and
unused WPT ports. Set `MANIFEST` to the verified v9 file. To regenerate it
from the clean checkout use an absolute destination outside the WPT tree
and run `(cd "$WPT_SRC" && python3 wpt manifest --no-download -p "$MANIFEST" --tests-root "$WPT_SRC")`.
The digest check must succeed before any navigation. The expected SHA-256
of the generated six-URL selection including its trailing newline is
`dad0c29941c8a8a30bf14502925f8bad795488281c75235922048d936003daa0`.

The explicit `TESTS` selection carries six official URLs. The stock suite
starts WPT Serve and creates a fresh context for each URL. Use the existing
single-worker fresh-context settings. Run this Bash block once per host in
separate steps with `host=node` or `host=native`. Here `node` means the Surf
Node host with ks-engine. The standalone V8 comparison is never an input.

```bash
set -euo pipefail
case "$host" in
  node)   export KS_HOST= WPT_LOOPBACK_SITES=0 ;;
  native) export KS_HOST=out/ks-serve WPT_LOOPBACK_SITES=1 ;;
  *) exit 2 ;;
esac
unset WPT_HOST SAMPLE
export VERIFY_MANIFEST=1 ONCE=1 WORKERS=1 TIMEOUT=31000
adapter=tools/wpt-test262-wrappers.mjs
dir="$PWD/out/test262-$host"
mkdir "$dir"
export TESTS="$dir/tests.json" RESULTS="$dir/results.json" SUMMARY="$dir/summary.json"
TMPDIR="$(mktemp -d)"
export TMPDIR
node "$adapter" --tests "$MANIFEST" > "$TESTS"
code=0
node test/wpt-suite.mjs --list --fresh-context || code=$?
printf '%s\n' "$code" > "$dir/exit-code"
test "$code" -le 1 || exit "$code"
cp "$TMPDIR"/ks-wpt-*/http-report.json "$dir/raw.json"
node "$adapter" --receipt "$MANIFEST" "$host" "$dir/raw.json" > "$dir/receipt.json"
exit "$code"
```

Archive each host's output directory even on failure. Preserve the suite's
exit code and all raw results. A missing report or failed preflight is an
incomplete run. Avoid retrying or substituting source comparisons.

The receipt checks exact URL coverage, the first attempt, host/build identity
and raw subtest agreement. Each wrapper normally exposes one outer subtest
named `Test`. A missing or unexpected subtest stays flagged even when the
suite reports success. The outer harness cannot distinguish every inner setup
failure from a semantic failure. Its reporter can also accept an exception by
name or signal success on a script load error for a parse negative. Keep
negative phases unknown and exception types unobserved until the same engine
supplies direct evidence. Preserve the official WPT status separately.

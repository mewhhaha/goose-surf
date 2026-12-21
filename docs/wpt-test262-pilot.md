# Six Test262 sources in WPT

The phase checks are independent Node-only controls. This pilot reports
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

A future protected browser adapter must navigate each official wrapper URL,
retain the host, Surf tree and attempt, and capture the outer testharness result
and inner reporter outcome separately. Keep setup or script-load errors
distinct from case execution. Negative cases also require direct evidence of
the phase and exception type from that same engine. Without it, retain the raw
WPT outcome and mark phase verification unavailable. The pinned reporter can
accept an error with the right name without observing when it arose.

# Pinned WPT Test262 mapping and execution

Issue #210 covers **53,858 WPT wrapper URLs**. The map accounts for every
variant. The measured pilot attempted **24 URLs per host**. The stock
Scriptw Intl selection, its 1,353-case guard and the four-type WPT runner
are separate from this adapter.

## Reproduce the full inventory and pilot

Use a clean Surf checkout, Node 24.2 or newer, Git, the pinned WPT and
Kitesurf checkouts, and the WPT Python environment with PyYAML. Generate
the original v9 manifest as in [the shard guide](wpt-shards.md). These
commands assume the existing checkouts and manifest under `out/`.
Set `KITESURF_TEST_DEPS` to the package directory containing Playwright
Core. Keep generated files under ignored `out/`.

```sh
export WPT_SRC="$PWD/out/wpt" KITESURF_SRC="$PWD/out/kitesurf"
export MANIFEST="$PWD/out/MANIFEST.json" PATH="$PWD/out/wpt/_venv3/bin:$PATH"
bash build.sh --browser
node --test tools/test-wpt-test262.mjs
node tools/wpt-test262.mjs --full "$MANIFEST" >out/test262-full.json
node tools/wpt-test262.mjs --verify "$MANIFEST" out/test262-full.json
KS_HOST= node tools/wpt-test262.mjs --run "$MANIFEST" out/test262-full.json 0 1 >out/262-node.json
KS_HOST=out/ks-serve node tools/wpt-test262.mjs --run "$MANIFEST" out/test262-full.json 0 1 >out/262-native.json
```

Run each host even if the other exits nonzero. The measured shard includes
intentional failures. Both commands exited 1 with complete receipts.
Each run prints its receipt SHA-256 and counts to stderr. Keep those
digests separately. Supply the actual printed values for your build.

```sh
node tools/wpt-test262.mjs --audit "$MANIFEST" out/test262-full.json \
  out/262-node.json "$NODE_SHA256" \
  out/262-native.json "$NATIVE_SHA256" >out/test262-ledger.json
sha256sum out/test262-full.json out/262-{node,native}.json out/test262-ledger.json
```

Verification reconstructs the plan from the pinned inputs, including
shard order and membership. Execution and audit also require this check.
For another selection, replace `0 1` with distinct zero-based shard
numbers. Audit accepts one or more receipt/digest pairs. Use the same
clean source tree and binaries that produced the receipts. A new commit,
including a docs-only commit, changes their identity.

## What was mapped

The original v9 manifest SHA-256 is
`eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`.
WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817` vendors Test262
`2e58f87d8350ad51224617a041c6e041d52f8444`. Its source paths include
53,795 vendored tests, 43 harness files and 20 WPT infrastructure cases.
The mapper checks source bytes against the manifest blob and Git tree.
It preserves the exact URL, WPT metadata, flags, features, ordered includes,
negative phase and constructor. The plan indexes harness and wrapper
implementation blobs by path. Its harness list follows the real server
handlers, including async completion support.

| Wrapper | URLs | Adapter supported | Unsupported |
| --- | ---: | ---: | ---: |
| Script, including noStrict | 52,331 | 52,079 | 252 |
| Strict script | 680 | 680 | 0 |
| Module | 847 | 834 | 13 |
| **Total** | **53,858** | **53,593** | **265** |

The 265 exclusions retain their shard positions. The first applicable
reason wins. There are 43 harness sources, 32 raw tests incompatible with
wrapper injection, nine blocking-mode requirements, 15 forced-GC cases,
42 IsHTMLDDA cases, 12 AbstractModuleSource host hooks and 112 agent
cases. The adapter uses declared features, flags, includes and direct
`$262` references. Support means eligible to attempt. It says nothing
about engine conformance. The 4,761 negative records comprise 4,682
parse, one early, 35 resolution and 43 runtime cases. The other 49,097
expect normal completion, including tests that assert throws internally.

There are 423 disjoint shards. Shard 0 preserves the original six in
order. Shard 1 contains 20 mode, harness and error controls. The remaining
53,832 URLs sort by full URL into 420 shards of 128 and a final 72.
Each shard hash covers its ordered URL list, one per line with a final LF.
The plan checks the exact union, uniqueness and each shard digest.

## How verdicts are established

The adapter uses the pinned Python WPT server's actual outer, iframe,
module and strict-source handlers on an ephemeral HTTP loopback port.
It boots a normal Surf CDP host, opens a fresh browser page per supported
URL and observes the outer `Test` and iframe reporter. It forwards setup
and completion calls and records the constructor of uncaught errors.
There is no concatenation of the harness and test, and no Node evaluation
of the test. The browser's normal loading policy remains active.

The reporter alone accepts some wrong-phase exceptions. CDP supplies
target parse success or failure. Parse and early expectations share
the pre-evaluation failure signal. For dynamic imports, a debugger-only
`Kitesurf.modulePhase` event identifies fetch failure, graph failure or
the boundary before evaluation. A parse failure in the target takes
precedence over a graph failure. An invalid imported dependency instead
fails resolution. A syntax error raised by eval after the target compiled
is a runtime exception.

A negative pass needs the expected phase and constructor, plus agreement
between the inner reporter and outer harness. An uncaught `Test262Error`
fails a positive assertion case but can satisfy a runtime negative.
Missing scripts, failed loads and incomplete reporters are
`harness_setup`. Timeouts and unsupported inputs have separate statuses.
An audit replays classification from recorded events, checks the trusted
receipt digest, selection, commit/tree, host and engine hashes, and
rejects overlapping host/URL receipts. It does not rerun JavaScript.

## Measured two-host pilot

Surf commit `0ae208676c7f873c2ac437e8687960fcdc8be511`, tree
`78c7669f07678438152ea3018fe39a01cf0a7bdf`. Each host's independent
repeat produced byte-identical JSON. The joined audit contains all
53,858 keys `(wpt, type, url)` with separate host receipts and no
changes to the #201 historical baseline.

| Selection per host | Selected | Attempted | Pass | Fail | Unsupported |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original six | 6 | 6 | 6 | 0 | 0 |
| Multi-mode controls | 20 | 18 | 11 | 7 | 2 |
| **Total** | **26** | **24** | **17** | **7** | **2** |

There were zero timeouts and zero setup errors. The semantic denominator
is pass plus fail, **17/24** per host. Completeness is **24/53,858**
attempted per host. **53,834 remain unrun** including the two selected
exclusions, the blocking-mode Atomics case and the harness source.
The two hosts cover the same URLs. Neither repeat attempts nor
historical receipts add to this snapshot.

Five failures are deliberate infrastructure controls. The basic, strict
and module assertion failures threw `Test262Error`. The wrong-type
control threw `RangeError` instead of `TypeError`, and the missing-throw
control completed normally. Two other failures remain visible.

- `infrastructure/test262/negative-early.js` compiled and reached
  `$DONOTEVALUATE()`, throwing a string at runtime instead of a
  pre-evaluation `SyntaxError`.
- `third_party/test262/test/annexB/built-ins/Date/prototype/getYear/length.js`
  loaded `propertyHelper.js` and threw an unexpected runtime `TypeError`.

The module parse, invalid dependency, missing named export, module
runtime, runtime eval syntax error, async completion and Array.isArray
descriptor controls all passed.

| Evidence | SHA-256 |
| --- | --- |
| Full map and plan | `37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6` |
| Shard 0 URL lines | `0b48e80eaeed10c2932a50f47d37603b9d7fd6961384c053a2e42149cc70f43b` |
| Shard 1 URL lines | `0cd25d80f3cb59b5c9b85635adefba9d289f4b4cee01125b286d6f98d80f9679` |
| [Node receipt](wpt-test262/node.json) | `6d58c971c8b725a86aa227375d5487648403f1c6013463c04486299a582e9595` |
| [Native receipt](wpt-test262/native.json) | `b52877d65c0b1bd4822ca3fc681f548ea8191e9b1c2df78f13753ee66645a1a4` |
| Joined ledger | `c7dfeba6b6cd4fa244aa5f1970e1eb90673ad1fe0a939a6877cf41b8fa8cedc6` |

## Original offline six-URL pilot


The original offline workflow maps six reviewed URLs out of the 53,858 Test262 URLs in the pinned
WPT manifest. It reads metadata and existing Surf reports. It runs no browser
or test source and leaves the separate Scriptw Intl scorecard untouched.

### Reproduce the selection

Run the synthetic checks with `node --test tools/test-wpt-test262.mjs`.
For the real mapping, use Node 24.2 or later, Git and the WPT Python environment
with PyYAML. Set `WPT_SRC` and `KITESURF_SRC` to clean checkouts at the
scorecard revisions. Set `MANIFEST` to the full v9 inventory generated as
in [the shard guide](wpt-shards.md), outside the Surf source tree.

```sh
mkdir -p out
node tools/wpt-test262.mjs --map "$MANIFEST" > out/map.json
node tools/wpt-test262.mjs --tests "$MANIFEST" > out/tests.json
```

Both commands verify the WPT revision and exact manifest SHA-256 against
`tools/wpt-shards-baseline.json`, check the upstream suite inputs and read
Test262 revision `2e58f87d8350ad51224617a041c6e041d52f8444` from WPT.
The six-URL array including its final newline has SHA-256
`dad0c29941c8a8a30bf14502925f8bad795488281c75235922048d936003daa0`.
Join on `(wpt, type, url)` with the entire generated URL. Keep the source
blob, flags, mode, features, includes and negative metadata. Selection alone
adds zero executions. The other 53,852 URLs remain outside this pilot.

### Check an existing run

Use the clean Surf checkout and the exact built files from the measured run.
The directory must contain the original `tests.json` and a subdirectory per
host containing `results.json`, `summary.json`, `raw.json` (the unmodified
HTTP report) and `exit-code` from `test/wpt-suite.mjs --list --fresh-context`.
Keep outputs under ignored `out/` or outside the checkout.

```sh
node tools/wpt-test262.mjs --receipt "$MANIFEST" node "$EVIDENCE" > out/node-receipt.json
node tools/wpt-test262.mjs --receipt "$MANIFEST" native "$EVIDENCE" > out/native-receipt.json
```

Each receipt binds the requested host, current commit and tree, engine, optional
engine library and host hashes, plus hashes of the five input files. Preserve
the job ID and build provenance alongside the receipt. The CLI requires the
matching source and build even for old reports. It checks the single-worker,
31-second first attempt, fresh contexts, host routing, exact coverage and
agreement between raw subtests, results, totals and exit status. A valid
receipt may contain failures. Keep the original exit code. Missing, truncated
or inconsistent reports cannot produce a receipt.

`counts` records official outer outcomes for the six URLs per host.
`evidenceCounts` separates the expected single outer `Test` from missing or
incomplete harnesses and unexpected subtests. An outer failure alone cannot
distinguish setup from language behavior. Even an outer pass leaves the
inner exception phase unknown and type unobserved. The invalid NumberFormat
option case checks its exception internally. Its expected outcome is normal
completion.

### Historical evidence

| Focused run | Surf source | Node host | Native host |
| --- | --- | ---: | ---: |
| [50860726850](https://github.com/mewhhaha/goose-surf/actions/runs/50860726850) | `00e8c274` | 5/6 | 5/6 |
| [50863692365](https://github.com/mewhhaha/goose-surf/actions/runs/50863692365) | `3656f3e7` | 6/6 | 6/6 |

Only the strict `with` wrapper changed outcome. On both hosts the second run's
separate `strictWith` control observed a compile-time `SyntaxError`, no script
created and zero strict or module body effects. Its sloppy control reached 8.
Those measurements apply to that control only. Neither wrapper receipt proves
the expected parse or runtime phase, and historical runs give no current
build credit.

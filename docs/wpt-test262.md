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

## Resumable batched execution, parallel workers and merging

Issue #482 extends `tools/wpt-test262.mjs` and `tools/wpt-test262-adapter.mjs`
for complete, resumable execution across all 423 shards (53,593 eligible URLs
per host) while preserving the exact plan SHA-256
`37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6`, all
strict/module/negative/trace semantics, normal browser loading policy,
fresh pages per URL and first-attempt accounting.

### Shard ranges and bounded parallel workers

`--run` accepts explicit shard numbers, inclusive `START..END` ranges,
`--start N --count K` slices (the last shard must be at most 422), or `--all` for all 423
shards. Pass `--workers W` (`1..16`, default `1`) to execute supported URLs
across bounded parallel worker processes. Each worker spawns its own ephemeral
loopback WPT server (`tools/wpt-test262-server.py`), its own normal Surf CDP
host (`host/ks-serve.mjs` or `out/ks-serve`) in an isolated `TMPDIR`, and a
fresh browser page per URL. Results retain the requested shard order and the plan's
URL order. Identical observations yield byte-identical receipts regardless
of worker count. Contention can still affect real deadlines.
Unsupported URLs stay `null` without booting extra workers, and a host crash or
stuck page close recycles the worker host only before subsequent URLs (zero
retries on the failed attempt). A 31-second deadline covers each attempt,
including CDP calls. SIGINT, SIGTERM and startup failures stop the pool,
reap child processes and remove worker directories. An interrupted batch
has no complete receipt.

```sh
# Execute two disjoint batches per host with 6 isolated workers
KS_HOST= node tools/wpt-test262.mjs --run "$MANIFEST" out/test262-full.json \
  --workers 6 0..9 >out/262-node-b1.json || true
KS_HOST= node tools/wpt-test262.mjs --run "$MANIFEST" out/test262-full.json \
  --workers 6 --start 10 --count 10 >out/262-node-b2.json || true

KS_HOST=out/ks-serve node tools/wpt-test262.mjs --run "$MANIFEST" out/test262-full.json \
  --workers 6 0..9 >out/262-native-b1.json || true
KS_HOST=out/ks-serve node tools/wpt-test262.mjs --run "$MANIFEST" out/test262-full.json \
  --workers 6 --start 10 --count 10 >out/262-native-b2.json || true
```

### Deterministic batch merging and unified ledger ingestion

`--merge` combines one or more disjoint single-host batch receipts and their
expected SHA-256 digests into one canonical receipt sorted by ascending shard
index. It verifies every input digest, replays classification against the
pinned plan and clean build identity, rejects mixed hosts or builds,
overlapping shards or URLs, missing rows, retry spoofing, tampered traces and
duplicate JSON keys, and exits `0` on valid merges. Merging batches in any
argument order yields byte-identical JSON.

```sh
# Merge disjoint batches per host (order-independent)
node tools/wpt-test262.mjs --merge "$MANIFEST" out/test262-full.json \
  out/262-node-b1.json "$NODE_B1_SHA256" \
  out/262-node-b2.json "$NODE_B2_SHA256" >out/262-node.json
node tools/wpt-test262.mjs --merge "$MANIFEST" out/test262-full.json \
  out/262-native-b1.json "$NATIVE_B1_SHA256" \
  out/262-native-b2.json "$NATIVE_B2_SHA256" >out/262-native.json

# Cross-host audit
node tools/wpt-test262.mjs --audit "$MANIFEST" out/test262-full.json \
  out/262-node.json "$NODE_MERGED_SHA256" \
  out/262-native.json "$NATIVE_MERGED_SHA256" >out/test262-ledger.json

# Publish into the unified #475 current-tree ledger and verify conformance rollup
python3 -B tools/wpt-ledger.py "$MANIFEST" out/wpt-ledger \
  --snapshot out/snapshot.json \
  --test262-plan out/test262-full.json \
  --test262 out/262-node.json --test262 out/262-native.json
python3 -B tools/wpt-conformance.py --manifest "$MANIFEST" \
  --current-tree --ledger out/wpt-ledger >out/wpt-conformance-current.json
python3 -B tools/wpt-conformance.py --manifest "$MANIFEST" \
  --current-tree --ledger out/wpt-ledger --verify out/wpt-conformance-current.json
```

Passing the unmerged batch files (`--test262 out/262-node-b1.json --test262
out/262-node-b2.json ...`) with `--test262-plan out/test262-full.json` produces
byte-identical `coverage.jsonl` and `summary.json` outputs in `wpt-ledger.py`.

### Scheduled CI sweep

[`.github/workflows/wpt-test262-scheduled.yml`](../.github/workflows/wpt-test262-scheduled.yml)
runs on a weekly `schedule` and manual `workflow_dispatch` (never on
`pull_request` or `push`). The `prepare` job builds Surf once, verifies the
pinned v9 manifest and full Test262 plan, and emits a matrix of disjoint shard
batches (defaulting to 12 batches of 36 shards covering `0..422` on both `node`
and `native` with `--workers 4`). Each `run-batches` job reuses the exact
digest-checked build artifact, audits its receipt, and uploads the raw receipt
and `.sha256` digest. `publish-ledger` merges all batch receipts per host via
`--merge`, runs `--audit`, imports the merged receipts into `tools/wpt-ledger.py`
and `tools/wpt-conformance.py --current-tree --verify --ledger`, writes a
progress table to the step summary, and uploads the merged ledger artifacts.
Dispatch rejects out-of-range selections and matrices above 256 jobs.
The workflow checks each receipt against its scheduled host, range and
exit status. An exit of 1 with matching audited failures or exclusions
still produces evidence. A missing batch prevents a successful publication.

Each Actions receipt carries `runAttempt` from `GITHUB_RUN_ATTEMPT`.
The URL attempt remains 1 even on a workflow rerun. Rerun observations
count as retries in the unified ledger and cannot replace attempt 1.
Artifact names include the workflow attempt, so rerun **all jobs** for
a fresh build and matching batches. Local receipts without workflow
metadata remain readable. Merge and audit reject mixed attempts.

### Measured throughput and 20-shard two-batch verification

Measured on Linux x64 at Surf commit `b369fd70f7a0655f56c6d5d548a5ad183b219685`
(tree `10d8396fe6b15c8ef52cd19b17bcb9e1c210120d`, pure-Goose engine SHA-256
`845b3a2e2b9ea8a7c5eaef2a40d90fa477a6d738d282b6f657eaf275b11b967f`) against the
pinned WPT commit `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Each invocation
includes ~8.4 s for full manifest and plan reconstruction.

On shard 3 (128 URLs, 121 attempted, 7 unsupported), `--workers 1`, `4` and `8`
produced byte-identical receipts on each host (`8258ae66...` on Node,
`aafcfefc...` on native):

| Host | Shard 3 (`w=1`) | Shard 3 (`w=4`) | Shard 3 (`w=8`) | Steady-state exec (`w=8`) |
| --- | ---: | ---: | ---: | ---: |
| Node (`KS_HOST=`) | 26.1 s | 15.6 s | 13.6 s | ~5.2 s (~23 URLs/s) |
| Native (`KS_HOST=out/ks-serve`) | 36.7 s | 17.2 s | 16.3 s | ~7.9 s (~15 URLs/s) |

Two disjoint batches (`0..9` and `--start 10 --count 10`, 20 shards = 2,330
URLs / 2,240 attempted per host, including shards 0 and 1 controls plus 18
previously unrun shards) ran with `--workers 6`, merged byte-identically in
both batch orders, audited cleanly, and ingested byte-identically into
`tools/wpt-ledger.py` and `tools/wpt-conformance.py --current-tree --verify`:

| Host | Selected | Attempted | Pass | Fail | Timeout | Setup error | Unsupported | Wall time (2 batches) | Merged receipt SHA-256 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Node | 2,330 | 2,240 | 1,998 | 240 | 1 | 1 | 90 | 78.0 s | `6747b7c54b96243aa72cd97fd343b7c7d8534a804ceba606c499dd4b6d79c4ab` |
| Native | 2,330 | 2,240 | 1,996 | 240 | 1 | 3 | 90 | 149.2 s | `5be0d75d480e840d2f26bdd4f2f896d49396e0dd6738627d4ad58e6ad79fcca8` |

Both hosts recorded genuine timeouts on `Array/fromAsync/asyncitems-arraylike-too-long`
and WPT's deliberate `infrastructure/test262/timeout.js` control (`incomplete-reporter`).
Under 6-worker contention, native also hit WPT's 10-second outer harness timeout on
two 65,536-iteration RegExp BMP loop tests (`RegExp-leading-escape-BMP.js` and
`RegExp-trailing-escape-BMP.js`), preserved truthfully as `harness_setup`. The
historical pilot receipts (`docs/wpt-test262/{node,native}.json`) and
`docs/wpt-conformance/summary.json` remain unchanged.

### Full 423-shard dual-host sweep (#482)

Executed all 423 shards (`0..422`, 12 parallel batches of 36 shards per host,
`--workers 4`, `runAttempt=1`, zero retries) on GitHub Actions workflow
`.github/workflows/wpt-test262-scheduled.yml`
([run `52971413726`](https://github.com/mewhhaha/goose-surf/actions/runs/52971413726))
at Surf commit `2fec51cce33edfbe4f9fd314b23d8febd00e988d`
(tree `a6eec601612fce2e42e393097f931faf16e57dc2`, pure-Goose engine SHA-256
`f44a47194cd34b8f138cdb92370e8376a3d515d7108199cab9366953c55d0ca9`,
Node host SHA-256 `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`,
native host SHA-256 `6772db90aeb91bec8bc5a6c5d5468dfdb24655ae1644d631e7e24e7a968c369e`,
`web.js` SHA-256 `137498f8c635250be7e2c0fbccd5ca8aa8024aa41419976172f95091d283c89b`,
`frame.js` SHA-256 `66d495886b00ec662446b1de2f34605921f66dbb5a13a01f828e25131b4c5e46`)
against the pinned WPT revision `ed5a113c628a2fe255aad1861b2b6e6c230b1817`,
manifest SHA-256 `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`,
and full v1 plan SHA-256 `37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6`.
All 53,593 eligible URLs per host were exercised (`0` unrun in `test262`,
`0` retries, `0` unattributed), merged, audited, and verified by
`tools/wpt-conformance.py --current-tree --verify --ledger`:

| Host | Shards | Selected | Attempted | Pass | Fail | Setup error | Timeout | Unsupported | Semantic pass | Merged receipt SHA-256 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Node | 423/423 | 53,858 | 53,593 | 47,773 | 5,743 | 74 | 3 | 265 | 89.27% (47,773 / 53,516) | `32009ea47939e55bbc38119c5ef92281aa0e183b900f025c0f091181679faf1b` |
| Native | 423/423 | 53,858 | 53,593 | 47,736 | 5,775 | 80 | 2 | 265 | 89.21% (47,736 / 53,511) | `16abbf2e4fba0e995d2fc26779f76c4eac5691cfbbb9e4cada9b0666cfdcc572` |

The verified current-tree conformance summary is committed in
[wpt-test262-482-conformance.json](wpt-test262-482-conformance.json)
(SHA-256 `4bf89badb35fa18fba5c7bf9f088e97c0cd1f4b1788e4f021181a1be90676bde`).
The complete per-URL merged receipts and unified ledger are archived in
Actions artifact `test262-merged-ledger-52971413726-1` (ID `18332809814`):
`test262-ledger.json` (`7fbf61eee4d1d4a925c0fe3ff396b99b5edb66da90cb48aa03603182e0f28257`),
`wpt-ledger/coverage.jsonl` (`9575c68dc40cfcf071bf76c31b748a954d4b8e2ca23e6d045a95bf88f73aaec7`),
`wpt-ledger/receipts.json` (`20051bb23f1a0207c5171aa7bee2d1a48e83e94d6a76d569f298f1ded1025c8c`),
and `wpt-ledger/summary.json` (`de62baf91c8d43a51b9a72c927d9b4325194acf6cbb6466e89fe121938acd3d5`).
The 265 v1 exclusions are tracked under [#483](https://github.com/mewhhaha/goose-surf/issues/483)
(110 resolved by v2, 112 by v3 and 43 formally classified as helper sources).

## Test262 v2 plan, exclusion resolution and formal dispositions (#483)

Issue #483 adds a versioned Test262 v2 plan (`--full --v2` / `--plan-version 2`,
SHA-256 `61abff7dfc417262ecc768ed00897f287b572dc51c946dfa7426939d48f51f59`)
while leaving the v1 default (`37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6`),
shard membership (423 shards), historical receipts and `#95` loading isolation
unchanged. Five of the seven exclusion buckets (110 URLs) are resolved with
authentic engine and runner semantics:

- **`IsHTMLDDA` (42 → 0)**: engine `[[IsHTMLDDA]]` support on `document.all`
  (`typeof === 'undefined'`, falsy in boolean conversions, loosely equal to
  `null`/`undefined`, callable non-constructor), wired to `$262.IsHTMLDDA`
  including cross-realm `$262.createRealm()` and `TypedArray.from` / `sort`.
- **`raw-with-wrapper-harness` (32 → 0)**: raw classic (30) and module (2)
  tests run inside an isolated iframe with zero Test262 harness, provider or
  reporter scripts injected; classification and `tools/wpt-ledger.py` reject
  traces containing any injected harness script as `unexpected-raw-harness`.
  Also fixes an engine OOB crash on malformed `#\041`/`#\x21` and invalid
  `\u0023\u0021` Unicode escape identifier starts.
- **`host-gc` (15 → 0)**: CDP-only `Kitesurf.setGcBinding` wires `$262.gc()`
  directly to Goose's synchronous collector (`gc_force_sync`), scoped to the
  authorized CDP session. By default the binding applies to the current
  main document. The adapter requests one exact iframe URL for tests that
  need GC. Navigation, removal or session detach revokes the grant.
- **`AbstractModuleSource` (12 → 0)**: `$262.AbstractModuleSource` wired to
  `Object.getPrototypeOf(WebAssembly.Module)` with spec-compliant
  `get [Symbol.toStringTag]` descriptor.
- **`blocking-mode` (9 → 0)**: `CanBlockIsFalse` (2) runs on `Window` where
  `Atomics.wait` throws `TypeError`; `CanBlockIsTrue` (7) runs in a real
  Dedicated Web Worker (`importScripts` bootstrap `.test262-worker.js`)
  observed over standard non-flattened CDP (`Target.setAutoAttach` +
  `Target.sendMessageToTarget`).

| Exclusion bucket | v1 excluded | v2 excluded | Disposition |
| --- | ---: | ---: | --- |
| `IsHTMLDDA` | 42 | 0 | Resolved (`document.all` `[[IsHTMLDDA]]` + `$262.IsHTMLDDA`) |
| `raw-with-wrapper-harness` | 32 | 0 | Resolved (zero-harness raw classic/module execution) |
| `host-gc` | 15 | 0 | Resolved (CDP-gated `Kitesurf.setGcBinding` → `gc_force_sync`) |
| `AbstractModuleSource` | 12 | 0 | Resolved (`Object.getPrototypeOf(WebAssembly.Module)`) |
| `blocking-mode` | 9 | 0 | Resolved (Window `CanBlockIsFalse` + Dedicated Worker `CanBlockIsTrue`) |
| `harness-source` | 43 | 43 | Formal non-test disposition (`third_party/test262/harness/*.js` shared helpers, never executable tests) |
| `agents` | 112 | 112 | Remaining unsupported (109 require cross-process `SharedArrayBuffer` shared memory across separate `ks-engine` OS processes; 3 call `atomicsHelper.js`'s unbound `$262.agent.setTimeout = setTimeout`, which throws WebIDL `Illegal invocation` on `$262.agent`) |
| **Total unsupported** | **265** | **155** | **53,703 / 53,858 eligible (+110 newly executable URLs)** |

### Measured v2 dual-host verification (23 shards covering all 110 newly executable URLs)

Measured on Linux x64 at Surf commit `5c4a049d8a9c545e59e7a7cef4c8c2a4289ed440`
(tree `6cc75f29701200a525065e32456b919e5643bbc6`, engine SHA-256
`a8cf85e90bfbd76d7e9e7b35d4fc66233959162126439cb4002b66ee41ac49ad`) across
shards `0 1 2 3 4 7 8 10 40 41 228 229 230 330 331 333 413 414 415 419 420 421 422`
(2,658 URLs per host, `--workers 6`, zero retries). Verified first-attempt
unified ledger receipts are stored in [wpt-ledger-483.json](wpt-ledger-483.json)
(SHA-256 `dc1956bcd8858ce8b3513633f9d7a10a458ca0c76045d4b451ca29899b66b956`).

| Newly executable bucket (both hosts identical) | URLs | Pass | Fail | Setup | Timeout |
| --- | ---: | ---: | ---: | ---: | ---: |
| `IsHTMLDDA` | 42 | 38 | 4 | 0 | 0 |
| `raw-with-wrapper-harness` | 32 | 32 | 0 | 0 | 0 |
| `host-gc` | 15 | 14 | 1 | 0 | 0 |
| `AbstractModuleSource` | 12 | 8 | 4 | 0 | 0 |
| `blocking-mode` | 9 | 9 | 0 | 0 | 0 |
| **Newly executable total (Node & Native)** | **110** | **101** | **9** | **0** | **0** |

| Host (all 23 shards) | Selected | Attempted | Pass | Fail | Setup error | Timeout | Unsupported | Wall time | Receipt SHA-256 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Node (`KS_HOST=`) | 2,658 | 2,511 | 2,133 | 375 | 3 | 0 | 147 | 54 s | `51b7d567ef292aa734f3a994f16dbf53931a8064ae48ed8cc5ae31e91d0e385a` |
| Native (`KS_HOST=out/ks-serve`) | 2,658 | 2,511 | 2,132 | 375 | 4 | 0 | 147 | 146 s | `912abbd72c3e4f797a8a6461fb6f3c7cbf97ef174ca433e22b08f35bdefd58be` |

The 9 failures among the 110 newly executable URLs are preserved truthfully:
4 pre-existing `yield*` `.throw()`/`.return()` delegation gaps (`3 IsHTMLDDA` +
`1 host-gc` `iteration.js`), 1 pre-existing parser rule (`nullish-coalescing.js`),
and 4 upstream `source-phase-import` fixtures containing unresolved
`"<module source>"` specifiers. All 8 `built-ins/AbstractModuleSource/*`,
all 32 `raw`, and all 9 `blocking-mode` tests pass on both hosts.

### Focused review of the 110 newly executable URLs

A separate run selected the exact URLs excluded by v1 and supported by v2.
Node and Native produced identical traces for all 110 on engine
`ee36128e4e7058e6f5c9610259091b6c6c89ad194f185a5beb5fedb8db33dc66`.
Each host passed 106 with four failures and no setup errors or timeouts.
Synchronous `yield*` now forwards `throw` and `return` to the delegate, and the
parser rejects unparenthesized mixtures of `??` and `&&` or `||`. These fixes
account for the five additional passes. The four unresolved module-source
fixtures still fail. The earlier 23-shard receipts above retain their original
build identity and outcomes.

## Test262 v3 and the final 112 agent URLs (#483)

`--full --v3` and `--full --plan-version 3` produce SHA-256
`0fca9acd8d6b6b87bf22ff0818ad6cb6a5f42ac645b2a63715ee74ad3482c3fe`.
The original 423 shards retain their exact membership and order. The
scheduled sweep still defaults to v1. The v1 and v2 hashes above are unchanged.

| Plan | Eligible / 53,858 | Capability exclusions | Non-test harness sources |
| --- | ---: | ---: | ---: |
| v1 (default) | 53,593 | 222 | 43 |
| v2 | 53,703 | 112 | 43 |
| v3 | **53,815** | **0** | **43** |

All 43 `third_party/test262/harness/*.js` sources supply shared helpers.
They retain `unsupported: "harness-source"` in the inventory and get no
execution or pass credit. The other 222 original exclusions have executable
wrappers, including 110 introduced by v2.

### Agent execution

The loopback server isolates the outer page and iframe with
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. The WPT iframe starts a
same-origin dedicated worker as coordinator. This lets the unmodified
`atomicsHelper.js` validate a waitable view with a real `Atomics.wait`
before broadcasting. The coordinator imports the harness and test as
separate scripts. Async completion goes through the pinned
`doneprintHandle.js` and iframe reporter. Audit and ledger replay require
worker debugger evidence for the bootstrap, agent support, includes and target.

Each `start` launches a nested dedicated worker. Broadcasts carry the
brokered buffer and a signed 32-bit ID. The coordinator waits for delivery
acknowledgments. A shared FIFO holds up to 4,096 UTF-16 code units including
lengths. Writers publish whole reports under a lock, and overflow raises
an error. A polling coordinator can read reports synchronously even when
its event loop cannot dispatch messages. Leaving closes the agent. Iframe
completion terminates the coordinator and its descendants, with page
closure and the runner deadline as backstops.

Three async tests start no workers of their own. They are
`Atomics/waitAsync/true-for-timeout.js`, its `bigint/` variant and
`returns-result-object-value-is-promise-resolves-to-timed-out.js`.
The helper copies `setTimeout` to `$262.agent`, so a method call supplies
the agent object as receiver. The adapter binds that assignment to the
coordinator global. Window still rejects an unrelated receiver with
`TypeError`. No browser loading, isolation or sandbox rule changed.

### First attempts on both hosts

Use the pinned inputs above, set `KITESURF_SRC` to a separate checkout
such as `out/upstream` when using the full build, and run in a clean tree.

```sh
./build.sh
node tools/wpt-test262.mjs --full --v3 "$MANIFEST" >out/v3.json
node tools/wpt-test262.mjs --verify "$MANIFEST" out/v3.json
export GITHUB_RUN_ATTEMPT=1
KS_HOST= node tools/wpt-test262.mjs --run "$MANIFEST" out/v3.json --workers 3 39..41 >out/node.json
KS_HOST=out/ks-serve node tools/wpt-test262.mjs --run "$MANIFEST" out/v3.json --workers 3 39..41 >out/native.json
```

Both commands exited 1 with complete receipts. Audit the pair using the
printed digests as in the pilot. Filter the audited URLs by v2 reason
`agents` or v3 execution mode `agent`. These sets match exactly.

Measured at commit `c81f86b63a95c13ba9b98bb3cd0496d93a11c650`, tree
`456dd45af84a708239883069557f04b856ef8b24`, on Linux x64 with three
runner processes per host, 31-second deadlines and zero retries.
The [normalized receipts](wpt-ledger-483-agents.json) contain all 384
URLs per host. The 112 agent traces matched between hosts.

| Host and selection | Attempted | Pass | Fail | Setup | Timeout | Unsupported |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node agents | 112 | 112 | 0 | 0 | 0 | 0 |
| Native agents | 112 | 112 | 0 | 0 | 0 | 0 |
| Node shards 39–41 (43 s) | 384 | 375 | 9 | 0 | 0 | 0 |
| Native shards 39–41 (64 s) | 384 | 375 | 9 | 0 | 0 | 0 |

All 109 agent-starting tests and three timer-only tests passed on each
host. The nine Window failures per host cover eight immutable-buffer
cases and `Atomics.notify.length` (2 instead of 3). The other 53,474
Test262 URLs remain unrun per host in this snapshot.

| Evidence | SHA-256 |
| --- | --- |
| Engine | `210b7f792672f2f0d3aa2ef22e64e6d327db0efc219172caf083f5fd30dcb7eb` |
| Node receipt | `83db8b884742862c6eb81fcfe51e1861ef317d4daaf7fcb1ddc368f59a121419` |
| Native receipt | `b11f1f6fc08a80eff30278663e08b5f99154f4f163ed132953c9382eb40eb96c` |
| Joined audit | `494b78f0dd7c69b783c4b9eee1942323fb60726a1147e47698dc204185588738` |
| Unified receipts | `44a9ca8b9844ec62fb68efb141aa5293631d89b8f85a963a4195202fdeae6153` |

The earlier build `a1c2d01cae7ac07de0bafc9ab011315cd4b5255f` passed
110/112 on Node and 112/112 on Native. Node reported async failures in
`waitAsync/no-spurious-wakeup-on-or.js` and `no-spurious-wakeup-on-sub.js`.
Both assert a minimum elapsed time. The reporter records failure without
identifying the assertion. A separate Node broker probe measured 46/100
early completions at 200 ms (minimum 198.41 ms). Rechecking the deadline
before expiring a waiter reduced that to 0/100 (minimum 200.01 ms).
Each build was audited separately. No result from the earlier build
contributes to the fixed build's ledger.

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

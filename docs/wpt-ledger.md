# Pinned WPT coverage ledger

[Issue #201](https://github.com/mewhhaha/goose-surf/issues/201) asks which tests have evidence. This offline inventory gives **133,634 exact URLs** one first-attempt state per Surf host. It runs no tests. The [shard planner](wpt-shards.md) and selection scorecard keep their existing scopes.

The [checked-in receipts](wpt-ledger-50996058917.json) reproduce a historical sample from [run 50996058917](https://github.com/mewhhaha/goose-surf/actions/runs/50996058917), attempt 1, for PR #245. This was the proposal build at `2833a1f9`, with the same Git tree as `5dee43df`. It says nothing about a later build. Of 365 feature groups, 49 had a Node receipt.

| Manifest type | URLs | Node with evidence | Native with evidence |
|---|---:|---:|---:|
| test262 | 53,858 | 0 | 0 |
| testharness | 40,732 | 783 | 757 |
| reftest | 29,669 | 455 | 455 |
| manual | 3,047 | 0 | 0 |
| visual | 2,714 | 0 | 0 |
| crashtest | 2,159 | 0 | 0 |
| wdspec | 698 | 0 | 0 |
| print-reftest | 456 | 0 | 0 |
| aamtest | 301 | 0 | 0 |
| **Total** | **133,634** | **1,238** | **1,212** |

| Host | Pass | Fail | Timeout | Harness error | Unrun |
|---|---:|---:|---:|---:|---:|
| Node | 1,058 | 175 | 2 | 3 | 132,396 |
| Native | 1,032 | 170 | 6 | 4 | 132,422 |

These are URL outcomes. The aggregate included the core 824 Node and 800 native cases plus overlapping selections. From 1,326 Node and 1,299 native raw rows, deduplication left 1,245 and 1,219 distinct receipts. Seven URLs per host had no exact manifest entry. They remain in `summary.json` under `unmatched` and receive zero coverage credit. There were no retries, conflicts or incomplete rows in this sample.

## Issue #515 · Test262 first attempts

[Local receipts for PR #522](wpt-ledger-522.json) cover Surf `c80dd91021bfd4cccd7f974768c3f3b56a400d61`
at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Keep this run separate from the historical sample.
The [Test262 adapter](wpt-test262.md) ran the original pilot and controls plus the six other
`getYear` wrappers. The pinned WPT manifest code supplied the selected URLs from a sparse checkout.
Each host used a fresh page per supported URL, a 31-second deadline and no retries.

| Host | Selected | Attempted | Pass | Fail | Unsupported | Timeout or setup error |
|---|---:|---:|---:|---:|---:|---:|
| Node | 32 | 30 | 25 | 5 | 2 | 0 |
| Native | 32 | 30 | 25 | 5 | 2 | 0 |

Both hosts reported a parse-time `SyntaxError` for `negative-early` and passed all seven
`getYear` tests. The basic, strict and module failure controls failed their assertions,
`negative-error` threw the wrong type and `negative-failure` did not throw.
Of 53,858 Test262 URLs, 53,828 were unattempted on each host, including the blocking-mode
and harness-source exclusions. The engine SHA-256 was
`841d29fa096d9a3ce647c8b1aed5e38394ac147d51684fade90d13d0e7eac2b0`.

## Reproduce the inventory and historical join

Use a clean, full checkout of the WPT revision in `test/scorecard-manifest.json`. A sparse checkout omits inventory. Start in the Surf root with fresh output paths. Only the WPT generation step needs the upstream WPT environment.

```sh
export WPT_SRC="$PWD/out/wpt"
here=$PWD
test "$(git -C "$WPT_SRC" rev-parse HEAD)" = ed5a113c628a2fe255aad1861b2b6e6c230b1817
test -z "$(git -C "$WPT_SRC" status --porcelain)"
(cd "$WPT_SRC" && python3 wpt manifest --no-download -p "$here/out/MANIFEST.json" \
    --tests-root "$PWD" --cache-root "$here/out/manifest-cache")
sha256sum out/MANIFEST.json
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-inventory
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-joined \
    --receipts docs/wpt-ledger-50996058917.json
python3 -B tools/test-wpt-ledger.py -v
```

The root-relative v9 manifest must have SHA-256 `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`, including whitespace. The ledger cross-checks both repository pins, then reuses the shard planner's checks for 169,235 source files, the type and feature histogram, and the 73,016 runner URLs. Support files supply no test rows. The runner subset never limits the denominator.

### Verified SHA-256

| Export | File | SHA-256 |
|---|---|---|
| Inventory | coverage.jsonl | `cfafc9238a2c9a451a03c96b3e0db91e3824873bd7320c752c5aa75ddc301745` |
| Inventory | summary.json | `7001b7e1f34a3868a59baa373d92e72611073c654490dc666bd9da1f82a634c8` |
| Historical join | coverage.jsonl | `86d14e99019885f5da20e2c1d432acf852d11d604ead572e37cd3502eab57b1e` |
| Historical join | summary.json | `a1c428f0071c84625f2440746c7c39576965c36a1fa2626940cd120a7c61ef83` |
| Historical join | receipts.json | `596d0d2f5aad52a49ba7b28be38c5cadc55d12729ceb245419968df4b6b181b3` |

## Schema and accounting

- `coverage.jsonl` contains one UTF-8 object per exact URL in sorted order. Each has `url`, `source`, `type`, `feature`, `global`, `protocol` and `hosts`. Features use the top-level directory, or the first two components for CSS. Global labels follow the shard planner's wrapper names. The manifest type distinguishes non-browser tests. Protocol labels follow WPT filename and query flags, including service workers, HTTP/2 and WebSocket HTTP/3.
- `hosts.node` and `hosts.native` each contain `first` and an ordered `attempts` array. Each attempt gives `runAttempt`, `attempt`, `status` and the sorted distinct states in `observed`.
- `summary.json` binds the export to its pin, manifest digest and optional tree/run snapshot. `totals`, `types` and `features` use the same structure. For each host the counts in `first` sum to the group's `denominator`. Absent counts are zero. `retries` counts later attempts and `unattributed` counts final results without a known attempt. Neither changes the first-attempt counts.
- `receipts.json` appears when evidence is supplied. Pass it back with `--receipts` for byte-identical replay. Input order and repeated copies have no effect. Every JSON input rejects duplicate keys, including nested fields and repeated result URLs.

The historical normalized envelope contains `version` 1, the WPT `pin`, a 40-character Git `tree`, a string `run` ID and an array of `rows`. Each row has this form.

```json
{"url":"/dom/idlharness.window.html?include=Node","host":"node","runAttempt":1,"attempt":1,"status":"pass"}
```

Use independently verified receipts. A normalized file is an assertion by the producer. Pin, tree and run must agree across inputs. Use separate output directories for different runs or trees. The join uses the **exact root-relative URL, host, tree, pin, run, workflow attempt and test attempt**. A query, fragment, escape, parameter order or different wrapper always retains its own key. No URL decoding or host rewriting occurs in the join.

Workflow and test attempts are positive integers starting at 1. Only the pair `(1, 1)` can establish a first result. A workflow rerun with test attempt 1 is still a retry. A null test attempt means the producer cannot attribute a final result. For instance, a retry-only pass leaves `first` incomplete. A first failure followed by a pass stays a first failure.

| State | Meaning |
|---|---|
| `pass`, `fail`, `timeout` | Reported URL outcome (including Surf `CRASH` mapped to `fail`, and human-reviewed `PASS`/`FAIL` for `manual`/`visual`) |
| `harness_error` | Surf `ERROR`, explicit `HARNESS_ERROR`, or print capture `ERROR` |
| `setup_error` | Explicit `SETUP_ERROR`, Test262 `harness_setup`, print `MALFORMED`, or blocked `manual`/`visual` capture |
| `skipped`, `unsupported` | Explicit skip or unavailable capability (including unsupported print, Test262, or `wdspec` cases) |
| `manual-required` | Executed `manual`/`visual` capture awaiting human review (`verdict: null`); never credited as a pass |
| `unavailable-platform-api` | `aamtest` lacking an applicable OS accessibility provider (`atspi`, `axapi`, `uia`, `ia2`); never credited from CDP or Classic strings |
| `unrun` | No receipt. A selection list or policy restriction alone gives no result |
| `incomplete` | Explicit missing result, `NOTRUN`, incomplete comparison, or no attributable `(1, 1)` first attempt despite evidence |
| `conflicting` | Distinct reported states for the same attempt. Both remain visible in `observed` |

The ledger derives `unrun` and `conflicting`. Supply the underlying states for a conflict. An entire absent report contributes no evidence. A supplied summary with no corresponding result file, mismatched totals, duplicate targets or unexpected targets is rejected.

## Import Surf results

Surf's compact summaries identify the commit and host but omit the Git tree, pin and workflow identity. Verify these separately before supplying `--snapshot`. For the historical example, the GitHub run metadata identifies attempt 1. The tested commit comes from the Surf summaries. Its tree matches the merged tree, whose scorecard holds the same WPT pin. The archive digest below comes from [artifact 17520204394](https://github.com/mewhhaha/goose-surf/actions/runs/50996058917/artifacts/17520204394). The checked-in replay remains usable after artifact expiry.

```sh
gh api repos/mewhhaha/goose-surf/actions/runs/50996058917 --jq '[.id,.run_attempt]'
gh api repos/mewhhaha/goose-surf/commits/2833a1f9cfeed27168c81d7c87093ac49bf95454 --jq .commit.tree.sha
git rev-parse '5dee43df^{tree}'
git show 5dee43df:test/scorecard-manifest.json | jq -r .revisions.wpt
gh api repos/mewhhaha/goose-surf/actions/artifacts/17520204394 --jq '[.workflow_run.id,.digest]'
gh api repos/mewhhaha/goose-surf/actions/artifacts/17520204394/zip >out/issue-245.zip
cat >out/245-snapshot.json <<'EOF_SNAPSHOT'
{
  "pin":"ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "commit":"2833a1f9cfeed27168c81d7c87093ac49bf95454",
  "tree":"3c74b28098e9ad6ffa729c4fc1dda4eee779efe7",
  "run":"50996058917",
  "runAttempt":1
}
EOF_SNAPSHOT
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-ci \
  --snapshot out/245-snapshot.json --archive out/issue-245.zip \
  98d3bfa6ca7122b4cd2b1a4a8b9505d780bba90c00e912feb30c3fef5a18e1d9
# Raw imports now add build provenance to summary.json and receipts.json.
cmp out/wpt-ci/coverage.jsonl out/wpt-joined/coverage.jsonl
```

For local runs, use a unique local run ID, the tested clean commit and its tree, the independently checked WPT pin and the real attempt number. Supply the original files from `test/wpt-suite.mjs`.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-local \
  --snapshot out/local-snapshot.json --pair out/results.json out/summary.json
```

Repeat `--pair`, `--archive`, `--shards`, `--print`, `--test262`, `--manual`, `--manual-evidence`, `--wdspec`, `--aamtest`, or `--receipts` to combine validated reports for a single Git tree and build. Each ZIP requires its expected SHA-256 and is read without extraction. Within any directory, `summary.json` pairs with `results.json` and `NAME-summary.json` pairs with `NAME.json`. Other suites and Chromium references are excluded. The adapter checks the tested commit, suite manifest verification, coverage and actual outcome counts. Both host and engine artifact hashes are required. Only once-mode reports with zero retries supply known test attempt 1. When Surf only has aggregate retry metadata, all final results in that report remain unattributed. Use normalized rows for individually verified attempts.

## Unified current-tree ledger across all nine manifest types

[Issue #475](https://github.com/mewhhaha/goose-surf/issues/475) extends `tools/wpt-ledger.py` to ingest validated receipts from every runner family into one single-tree ledger covering all **133,634 exact URLs** across all nine manifest types (`testharness`, `reftest`, `crashtest`, `print-reftest`, `wdspec`, `visual`, `manual`, `aamtest`, `test262`). Historical snapshots remain separate and are never mixed with current-tree builds.

| Flag | Manifest types | Accepted input and verification |
|---|---|---|
| `--pair RESULTS SUMMARY` / `--archive ZIP SHA256` | Primary (`testharness`, `reftest`, `crashtest`) | Surf `test/wpt-suite.mjs` reports and CI ZIP archives. Verifies `pin`, `commit`, `manifest.ok`, `coverage`, `actual`, and first-attempt provenance. |
| `--shards REPORT` (optional `--shards-plan DIR`) | Primary (`testharness`, `reftest`, `crashtest`) | Rebuilds the full size-five plan by default. Supply `--shards-plan` for other sizes or selections. Checks the plan digest, every shard file when supplied, membership, deferred URLs and mode, runner and host totals. |
| `--print RECEIPT` | `print-reftest` | `tools/print-ledger.py` v2/v3 host `results.json` or audited `--local` report JSON. Replays page selection, counts, geometry, RGB hash comparisons, fuzzy bounds, capability exclusions and verdicts. For independent PDF and pixel verification run `print-ledger.py --local` against the original PDFs first. |
| `--test262 RECEIPT` | `test262` | `tools/wpt-test262.mjs` host adapter receipt JSON. Checks source blobs, selection, negative controls, exclusions, harness scripts, totals and first-attempt trace classification. Supply `--test262-plan out/test262-full.json` for shards beyond 0 and 1. |
| `--manual AUDIT` / `--manual-evidence AUDIT DIR` | `manual`, `visual` | `tools/manual_wpt.py` card audit JSON or `--summary` JSON for pending, blocked or absent results. Reviewed verdicts require `--manual-evidence` with the card audit, `attempt.json`, original PNGs and a human `review.json` bound to the attempt. Pending captures stay `manual-required`. |
| `--wdspec RECEIPT` | `wdspec` | Version-1 `wdspec` receipt JSON (`runner`: `"wptrunner-pytest"` or `"unsupported"`). Rejects local Classic smoke and CDP; `pass`/`fail` requires `wptrunner-pytest` and matching `subtests` counts. |
| `--aamtest RECEIPT` | `aamtest` | Version-1 `aamtest` receipt JSON (`provider`: `"none"`, `"atspi"`, `"axapi"`, `"uia"`, or `"ia2"`). Rejects CDP/Classic browser fields; `pass`/`fail` requires an applicable OS `provider` in the URL's pinned fixture set and matching `subtests` counts. |

Current imports write version 2 of `receipts.json`. It retains the manifest, commit, workflow attempt, builds and original input digests. The content digest detects changes to the normalized payload. Treat the producer as the source of the assertion and verify the published summary against the raw inputs for an independent audit. Version 1 receipts lack this provenance and remain separate. Use the historical join above to replay them.

The [receipt pins](../tools/wpt-receipt-pins.json) contain only input metadata. The fixture table comes from [the AAM inventory](wpt-accessibility-mappings.md) and lists every exception to the single `atspi` fixture. The two pilot shards come from [the full Test262 plan](wpt-test262.md) in shard URL order. Each entry contains the URL, negative expectation, exclusion reason and harness scripts following `assert.js` and `sta.js`. The same plan digest applies to every shard.

Every raw or suite receipt requires `--snapshot` (`pin`, `tree`, `commit`, `run`, `runAttempt`). All combined receipts must agree on `pin`, `manifestSha256`, Git `tree`, `commit`, shared `ksEngineSha256`, and per-host `hostSha256`. Duplicate JSON keys at any depth, duplicate URL variants, retry flags (`attempt != 1`, `retried`, `rerun`), and mixed trees or builds are rejected. A rerun with `runAttempt > 1` records attempts under `retries` and leaves `first` as `incomplete`.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-current \
  --snapshot out/current-snapshot.json \
  --archive out/issue-wpt-results.zip "$ARCHIVE_SHA256" \
  --shards out/shards/report.json --shards-plan out/shards-plan \
  --print out/print-node/results.json --print out/print-native/results.json \
  --test262 out/262-node.json --test262 out/262-native.json \
  --manual-evidence out/manual-audit.json out/manual-evidence \
  --wdspec out/wdspec-node.json --wdspec out/wdspec-native.json \
  --aamtest out/aam-node.json --aamtest out/aam-native.json

# Byte-identical replay from normalized receipts:
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-current-replay \
  --receipts out/wpt-current/receipts.json
diff -qr out/wpt-current out/wpt-current-replay
```

Minimal version-1 envelopes for `--wdspec` and `--aamtest` receipts:

```json
{
  "version": 1, "type": "wdspec", "wpt": "ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "manifestSha256": "eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4",
  "tree": "<40-hex>", "commit": "<40-hex>", "host": "node",
  "build": {"gitCommit": "<40-hex>", "hostMode": "node", "ksEngineSha256": "<64-hex>", "hostSha256": "<64-hex>"},
  "runner": "wptrunner-pytest", "attempt": 1,
  "rows": [
    {"url": "/webdriver/tests/classic/get_title/get.py", "family": "classic", "status": "pass", "subtests": {"pass": 3}},
    {"url": "/webdriver/tests/bidi/session/status/status.py", "family": "bidi", "status": "unsupported", "reason": "BiDi unsupported"}
  ]
}
```

```json
{
  "version": 1, "type": "aamtest", "wpt": "ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "manifestSha256": "eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4",
  "tree": "<40-hex>", "commit": "<40-hex>", "host": "node",
  "build": {"gitCommit": "<40-hex>", "hostMode": "node", "ksEngineSha256": "<64-hex>", "hostSha256": "<64-hex>"},
  "provider": "none", "attempt": 1,
  "rows": [
    {"url": "/core-aam/aamtests/role/button.py", "fixtures": ["atspi", "axapi", "uia"], "status": "unavailable-platform-api", "reason": "headless host"}
  ]
}
```

## Shadow-event retargeting, activation and scrollbar fixture follow-up

For [#496](https://github.com/mewhhaha/goose-surf/issues/496), [build `2bb562d6`](https://github.com/mewhhaha/goose-surf/commit/2bb562d642460e73b12fe79724b000e5664240f3) ran 20 exact URLs (the three `#206` IDs 35, 36 and 169 plus 17 adjacent shadow `relatedTarget`, click activation, `scrollend` and wheel transaction controls) on Node and native (`out/ks-serve`) at the pinned WPT revision above. Both Surf hosts returned identical first-attempt results (`ONCE=1`, 31-second deadline, zero retries): 17 PASS, two FAIL and one TIMEOUT. The [40 version 2 receipts](wpt-ledger-496.json) include both builds and source digests. Replay them with `--receipts docs/wpt-ledger-496.json` in a fresh output directory, separate from the historical sample.

| Pinned WPT URL | Node and native, each | Chromium 160.0.8195.19 |
|---|---:|---:|
| `/dom/events/relatedTarget.window.html` (#206 ID 35) | FAIL 4/6 | FAIL 3/6 |
| `/dom/events/scrolling/scrollend-event-fires-to-iframe-window.html` (36) | TIMEOUT 1/6 (1 TIMEOUT, 4 NOTRUN) | TIMEOUT 1/6 (1 TIMEOUT, 4 NOTRUN) |
| `/shadow-dom/wheel-event-related-target.html` (169) | FAIL 0/1 | FAIL 0/1 |
| Adjacent shadow `relatedTarget` & drag controls (5 URLs) | 5/5 PASS (35/35) | 3/5 PASS (33/35) |
| Adjacent click activation controls (3 URLs) | 3/3 PASS (171/171) | 1/3 PASS (162/171) |
| Adjacent `scrollend` & wheel transaction controls (9 URLs) | 9/9 PASS (11/11) | 5/9 PASS (7/11) |

IDs 35, 36 and 169 retain their truthful outcomes (3 FAIL, 1 TIMEOUT, 4 NOTRUN per host) with zero expectation-only edits:

- **ID 35 (`/dom/events/relatedTarget.window.html`)**: Subtest 2 (`Retarget a shadow-tree relatedTarget`) tests `(target=host, relatedTarget=shadow)` expecting `target === host` and `relatedTarget === host`, directly contradicting Subtest 5 (`Reset targets on early return`, which Surf passes and Chromium fails) on the identical pair expecting `null`/`null` and no listener invocation. Subtest 6 (`Reset targets before activation behavior`) expects cleared targets for a light-DOM checkbox with `relatedTarget: shadow`, even though retargeting against the checkbox yields light-DOM `host` (`clearTargets` is `false` per WHATWG DOM `#concept-event-dispatch` step 6.11). Independent control `shadowBoundaryRetargetAndActivation` verifies boundary-crossing retargeting, target clearing before activation when `clearTargets` is `true`, and the fixed shadow-crossing/slotted/`relatedTarget`-bounded `K.click` activation path.
- **ID 36 (`/dom/events/scrolling/scrollend-event-fires-to-iframe-window.html`)**: Both Surf hosts and Chromium pass touch drag and time out clicking the 1 px right border because `scrollend-user-scroll-common.js` treats `offsetWidth - clientWidth` (`202 - 200 = 2 px` from `border: solid 1px red`) as a classic scrollbar gutter on overlay-scrollbar hosts. Independent control `iframeChildScrollAndGutter` verifies overlay and `scrollbar-gutter: stable` geometry plus all four non-scrollbar-track iframe child-scroll paths (touch drag, center wheel, `focus()` + `ArrowDown`, and iframe viewport wheel) on Node, native and Chromium.
- **ID 169 (`/shadow-dom/wheel-event-related-target.html`)**: The fixture uses `id=` instead of `style=` on the spacer and passes WebDriver center-relative `(10, 10)` coordinates that already hit `#host` before scrolling. Independent control `shadowWheelBoundaryAndRemoval` verifies top-edge wheel crossing into open and closed shadow roots, slotted shadow scrolling, and the fixed `flatHas` shadow-host removal cleanup for latched wheel transactions.

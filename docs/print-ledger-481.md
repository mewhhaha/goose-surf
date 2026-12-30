# Print reftests for #481 (R9)

[Issue #481](https://github.com/mewhhaha/goose-surf/issues/481) completes scripted
`testdriver.js` execution for the pinned 456-URL `print-reftest` cohort and
records two-host PDF evidence on the reviewed branch based on `8c888052` (unblocking
[#517](https://github.com/mewhhaha/goose-surf/issues/517)–[#521](https://github.com/mewhhaha/goose-surf/issues/521)).

The earlier #204 artifacts ([`docs/print-ledger.md`](print-ledger.md) and
[`docs/print-reftest-differences.tsv`](print-reftest-differences.tsv)) remain
untouched because [`docs/wpt-conformance/summary.json`](wpt-conformance/summary.json)
pins their SHA-256 digests for historical audit replay.

## Scripted testdriver execution and version 4 receipts

[`test/print-testdriver.mjs`](../test/print-testdriver.mjs) provides a CDP-backed
`testdriver.js` bridge (`click`, `send_keys`, `action_sequence`, and
`set_test_context`) using ordinary `Page.addScriptToEvaluateOnNewDocument`,
`Runtime.addBinding`, and `Input.dispatch*` commands with zero loading-policy or
engine bypasses. When a pinned print-reftest declares `meta.testdriver: true`,
[`test/print-wpt.mjs`](../test/print-wpt.mjs) attaches the bridge before navigation
and drains queued actions across parse, `TestRendered`, and `reftest-wait` before
streaming `Page.printToPDF`. Same-origin frames share the top-level queue.
The bridge rejects inaccessible contexts and reports action failures before printing.
Only the scripted test requires input. Its reference runs without the bridge.

[`tools/print-ledger.py`](../tools/print-ledger.py) version **4** classifies all
**456/456** pinned print-reftest URLs as `supported` (validating
`testdriver: true` and rejecting non-boolean `testdriver` values as `malformed`)
while preserving version 1 archive audits and version 2/3 local replay compatibility.
[`tools/wpt-ledger.py`](../tools/wpt-ledger.py) `--print` accepts version 2, 3,
and 4 receipts and replays page selection, page counts, geometry, RGB hashes,
fuzzy tolerances, capability checks, and verdicts. Version 4 host and joined
reports include `contentSha256` over the remaining JSON fields to detect edits.
A producer can recompute that checksum. Use the recorded file digest and
`--local` with the original PDFs for independent verification. The normalized
ledger retains first attempts and source hashes. It cannot regenerate PDFs.

## Current-tree 456-URL results

Both hosts ran against Surf commit `dc13c36294f936c9709c165cb0133f2109da2af2`
(Git tree `9d9699cf3cb4bc66bef9ea797e67e4f551de7380`) at pinned WPT commit
`ed5a113c628a2fe255aad1861b2b6e6c230b1817` (v9 manifest SHA-256
`eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`), using Node
26.7.0, Playwright Core 1.65.1, qpdf 12.4.3, and Poppler 26.12.0.

Node (`KS_HOST=`) and native (`KS_HOST=out/ks-serve`) returned **456/456 identical
verdicts and 456/456 byte-identical PDFs, 96 dpi page rasters, and page-relation
comparisons**. Each host printed **913** PDF documents with **2,173** physical
pages (**151** blank) and recorded **1,137** ordered page pairs. There were zero
`UNSUPPORTED`, `MALFORMED`, `ERROR`, or `TIMEOUT` outcomes.

| Per host | Before (#204, `bfb698ef`, v3) | After (#481, `dc13c362`, v4) |
| --- | ---: | ---: |
| Ordinary (`448` URLs) | 389 PASS / 59 FAIL / 0 UNSUPPORTED | 389 PASS / 59 FAIL / 0 UNSUPPORTED |
| Infrastructure (`8` URLs) | 5 PASS / 2 FAIL / 1 UNSUPPORTED | 6 PASS / 2 FAIL / 0 UNSUPPORTED |
| **Total (`456` URLs)** | **394 PASS / 61 FAIL / 1 UNSUPPORTED** | **395 PASS / 61 FAIL / 0 UNSUPPORTED** |

### Key verified outcomes

- **`/infrastructure/reftest/testdriver-print.html`**: `UNSUPPORTED` → **`PASS`**
  on both Node and native hosts (`2` test pages vs `2` ref pages, `1:1 equal, 2:2 equal`,
  both test and reference PDF SHA-256
  `1ca6328858b51b39b981d1cba2ae15285666cfac1e06c7f6a4ca4544e9ab6fe3`).
- **`/infrastructure/reftest/reftest_match_fail-print.html`** (deliberate negative
  control): preserved as **`FAIL`** on both hosts (`==`, `2` vs `2` pages,
  `1:1 equal, 2:2 pixels`, test PDF
  `9a306d2be440577f3072be75fe819d0bff96fd9071ca0a4bb31c519038c9bc84` vs ref PDF
  `1ca6328858b51b39b981d1cba2ae15285666cfac1e06c7f6a4ca4544e9ab6fe3`).
- **`/infrastructure/reftest/reftest_mismatch_fail-print.html`** (deliberate negative
  control): preserved as **`FAIL`** on both hosts (`!=`, `2` vs `2` pages,
  `1:1 equal, 2:2 equal`, both PDF
  `1ca6328858b51b39b981d1cba2ae15285666cfac1e06c7f6a4ca4544e9ab6fe3`).
- **Skipped-click control**. Suppressing only the CDP mouse events on the
  unmodified pinned fixture left the button and `reftest-wait` in place on both
  hosts. The runner timed out at its normal deadline. A separate diagnostic
  print before expiry scored `FAIL` against the reference (one vs two pages,
  `1:1 pixels, -:2 count`). The fixture calls only `click`. The offline checks
  cover trusted keyboard input, queued actions, frames and teardown.
- **Remaining 59 ordinary failures** (feeding `#517`–`#521`): listed with exact
  physical page counts and ordered page-pair diffs in
  [`docs/print-reftest-differences-481.tsv`](print-reftest-differences-481.tsv).
  Full per-URL PDF SHA-256 digests, page counts, relations, and pair verdicts for
  all 456 URLs are retained in [`docs/print-evidence-481.tsv`](print-evidence-481.tsv),
  and the verified `#475` version-2 normalized receipts are checked in at
  [`docs/wpt-ledger-481.json`](wpt-ledger-481.json).

## Build and receipt digests

| Artifact | SHA-256 |
| --- | --- |
| `out/ks-engine` | `845b3a2e2b9ea8a7c5eaef2a40d90fa477a6d738d282b6f657eaf275b11b967f` |
| `host/ks-serve.mjs` (Node) | `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081` |
| `out/ks-serve` (native) | `6f421c1fe2641713cb2043258a2703f57318e9b8983d5bdd7cdcad1d04ce9c65` |
| Node local receipt (`results.json`) | `a01fa057793574e120af5c329a248410ea28a0c8492dafcaaa4114d8bbd8d802` |
| Native local receipt (`results.json`) | `e850f53b13d329dfc786f73765480d863ad6561e52a12b46e59ac8c76db70a05` |
| Joined offline replay (`print-replay.json`) | `6d449248e6f1aeaaa86ef3786a041400adf98fe074b87152d244f3e3c99c8093` |
| Checked-in [`docs/wpt-ledger-481.json`](wpt-ledger-481.json) | `c2ddef7b672b4f931286f9d10663e6079d7a828a896703868127e32d410e46da` |
| Checked-in [`docs/print-reftest-differences-481.tsv`](print-reftest-differences-481.tsv) | `1c7c1a504bf01051039e3fafd6fa000646ae31727247b5dc1126c22bfa826127` |
| Checked-in [`docs/print-evidence-481.tsv`](print-evidence-481.tsv) | `bb26690edd088f1b96ec8f370c9500fbd62df49d7dbf33785340eb5b1d9bb34a` |

Offline replay via `tools/print-ledger.py --local` verified all 1,826 PDFs across
both hosts (`913 × 2`), and a negative check substituting `0-test.pdf` with
`100-test.pdf` was rejected (`changed PDF, raster or verdict`).

## Reproduce and verify

```sh
# Generate the pinned manifest from a clean checkout as in docs/wpt-ledger.md.
export WPT_SRC="$PWD/out/wpt" WPT_MANIFEST="$PWD/out/MANIFEST.json"
./build.sh --browser
(cd examples && npm ci)

# 1. Scripted print testdriver browser regression tests (offline, both hosts)
KS_HOST= node test/print-testdriver-check.mjs
KS_HOST=out/ks-serve node test/print-testdriver-check.mjs

# 2. Full 456-URL pinned print-reftest cohort (both hosts; nonzero exit expected due to FAILs)
KS_HOST= node test/print-wpt.mjs --all
KS_HOST=out/ks-serve node test/print-wpt.mjs --all

# 3. Offline PDF replay audit (using the printed --local paths and SHA-256 digests)
python3 -B tools/print-ledger.py "$WPT_MANIFEST" \
  --local "$NODE_RESULTS" "$NODE_SHA256" \
  --local "$NATIVE_RESULTS" "$NATIVE_SHA256" > out/print-replay.json

# 4. Unified #475 ledger replay and current-tree conformance verification
python3 -B tools/wpt-ledger.py "$WPT_MANIFEST" out/wpt-481-replay \
  --receipts docs/wpt-ledger-481.json
cmp docs/wpt-ledger-481.json out/wpt-481-replay/receipts.json
python3 -B tools/wpt-conformance.py --current-tree \
  --manifest "$WPT_MANIFEST" --receipts docs/wpt-ledger-481.json \
  > out/conformance-481.json
python3 -B tools/wpt-conformance.py --current-tree \
  --manifest "$WPT_MANIFEST" --ledger out/wpt-481-replay \
  --verify out/conformance-481.json
python3 -B tools/wpt-conformance.py --manifest "$WPT_MANIFEST" \
  --verify docs/wpt-conformance/summary.json
```

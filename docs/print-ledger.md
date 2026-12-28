# Pinned print references for #204

Use the version 2 runner to compare the test and reference **within each
Surf host**. Use the original [version 1 audit](#offline-print-evidence-for-204)
for archived prototype runs. Neither mode changes screen rendering scores.

## Reproduce the local run

Start at a clean Surf commit with the pinned WPT checkout and the
[original manifest](wpt-shards.md). Install Playwright Core as for the other
browser tests and provide its package directory in `KITESURF_TEST_DEPS`.
The recorder uses Node, Python 3, Git, qpdf and Poppler's pdftoppm.

```sh
export WPT_SRC="$PWD/out/wpt" WPT_MANIFEST="$PWD/out/MANIFEST.json"
bash build.sh --browser
python3 -B tools/print-ledger.py "$WPT_MANIFEST" --inventory >out/print-inventory.json
KS_HOST= node test/print-wpt.mjs --all
KS_HOST=out/ks-serve node test/print-wpt.mjs --all
```

Each invocation creates a fresh directory, writes each PDF and the final
`results.json` once, and prints a `--local PATH SHA256` argument. Retain the
receipt directory and the printed digest separately. **Exit 1 is expected
for the full selection**. Any failure, unsupported comparison, malformed
input, error or timeout makes the run nonzero. A crash before the final
digest leaves an incomplete directory with no usable receipt. To select a
smaller run, replace `--all` with exact manifest URLs starting with `/`.
Duplicates, unknown URLs and empty selections are rejected.

```sh
python3 -B tools/print-ledger.py "$WPT_MANIFEST" \
  --local "$NODE_RESULTS" "$NODE_SHA256" \
  --local "$NATIVE_RESULTS" "$NATIVE_SHA256" >out/print-audit.json
```

Use one argument pair to audit one host. The audit checks each trusted
digest, common commit, tree, engine, paper, selection, host identity and
manifest metadata. It rechecks PDFs with qpdf, rasterizes them again at
96 dpi and recomputes page counts, dimensions, blank flags, RGB hashes,
pairings and verdicts. Use the same rasterizer version. No original PPM
files are needed. An audit can succeed with failing comparisons. Only
selected URLs have receipts. A receipt records the build used locally,
without authenticating how that build was produced.

## Inventory and comparison rules

The immutable manifest contains **456** URLs. `gates` records 40
`print-checks` comparisons and 250 `page-rules` comparisons with 13 in both,
including the three new margin cases. Four of the page-rules inputs have
fuzzy metadata. The old exact comparison there cannot evaluate a fuzzy
tolerance. Of the 446 ordinary comparisons, 273 overlap these gates and
173 have no equivalent in them. List membership conveys no verdict.

- The ten unsupported entries retain their URLs and reasons. Eight need
  fuzzy matching, one needs testdriver and one mixes match and mismatch
  references. There are zero malformed manifest comparisons. Invalid
  relations or page ranges have their own malformed classification.
- Both hosts use normal CDP navigation in fresh pages. A loopback server
  reads Git blobs at the pin, with WPT host, port and path substitutions
  for the two loopback origins. The blank reference uses `about:blank`.
  Navigation, resource and reftest-wait errors stay distinct from visual
  mismatches. No fixtures, loading permissions or browser flags are changed.
- The default sheet is 5 by 3 inches with half-inch margins, backgrounds
  enabled and CSS paper sizes preferred. The ledger applies the manifest's
  ranges separately after printing, retaining physical order and counting
  a repeated selection once. A missing requested sheet fails even for
  inequality. Otherwise any unmatched sheet, geometry change or pixel
  difference breaks equality and satisfies inequality.
- The independent print and fragment checks retain page-size, margin,
  clipping, forced-break, gutter, ink, repeat-print and screen controls.
  A pair of identical white rasters alone cannot prove correct rendering.

## Local two-host measurement

This snapshot used Surf `fb1c97f1fe148678f30e59374c04d506036e636c`
(tree `0bd1bfea14d3800a651a74db3d441335c0da3d33`), WPT
`ed5a113c628a2fe255aad1861b2b6e6c230b1817`, qpdf 12.4.3 and
Poppler 26.12.0. Both hosts produced the same per-URL results. Each
printed 892 PDFs (2,126 sheets, 151 blank) across 446 comparisons. The
inventory includes ten additional unsupported URLs. There were no
timeouts, malformed
comparisons or runner errors in this snapshot.

| Per host | Pass | Fail | Unsupported |
| --- | ---: | ---: | ---: |
| Feature tests | 380 | 59 | 9 |
| Infrastructure controls | 5 | 2 | 1 |
| Total | 385 | 61 | 10 |

The [mismatch list](print-mismatches.tsv) records each failing URL under
its WPT feature with physical page counts and affected pairs. A dash in
a pair indicates a missing sheet. The two infrastructure failures,
`reftest_match_fail` and `reftest_mismatch_fail`, deliberately invert
the expected result. The unequal-page-count and margin controls pass.
All 12 feature tests with page ranges pass. The other two range selections
are infrastructure controls with opposite expected outcomes.
`ink-overflow-001` matches a single blank page. The second page in
`zero-height-page-break-001` is blank and remains in the comparison.

The three targeted margin-box pairs (`dimensions-001`, `002`, `010`)
match on both hosts. A separate native comparison of the 38 margin-box
cases against base `e9398214` found 11 unchanged passes, three new passes
and 24 continuing mismatches. Solid edges now occupy space and inset the
text. Page color and visibility inherit into margin boxes. An explicitly
visible box can paint on a hidden page. Empty generated boxes share a
zero-content edge equally. This work leaves other layout features such
as margin-local typography, wrapping and stacking for separate fixes.

The independent page-rules reports for 180 CSS Page and 70 CSS Break
pairs have identical hashes on both hosts and the native base build.
CSS Break passed 70/70. CSS Page passed 177/180. The same three failures
remain in `fixedpos-with-iframe`, `page-box-005` and
`page-name-abspos-002`. The latter also fails in the 80-case subset.
The 11 content and eight fragmentation probes passed on both hosts,
as did all three sheets of the #254 column-gutter control.

| Local evidence | SHA-256 |
| --- | --- |
| Node results | `5d23e8acf80da90a9392087c492c866c618004dafa577f194a9189f5e1fb02fb` |
| Native results | `bac358556607b7cc399a652a2c9689e6ea19bfbf74c8e69a3b2c554ca6f175e0` |
| Joined audit | `fbf31229e1bfc5025554d5865f949041ab585a6a079eae437dee875b784511b8` |

These hashes identify one local run. Fresh directories have distinct
run IDs and receipt hashes. PDFs stay in the local receipt directories.

## Offline print evidence for #204

Run `python3 -B tools/test-print-ledger.py -v` for the synthetic tests.
They use temporary lists and in-memory page data. No browser, WPT checkout
or archived report is required.

For the real inventory use the [pinned WPT v9 manifest](wpt-shards.md)
at `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. The scorecard pin and
[shared baseline](../tools/wpt-shards-baseline.json) must agree. The
original manifest SHA-256 is
`eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`.
From the repository root, the first command emits zero verdicts. Run
the second only with an original reviewed Actions ZIP for one snapshot.

```sh
python3 tools/print-ledger.py MANIFEST.json > inventory.json
python3 tools/print-ledger.py MANIFEST.json --archive "$ZIP" > run.json
sha256sum inventory.json run.json
```

### What the 456 URLs represent

The lists were checked against Surf `61076e1967bfb62da7be20c2d02d9b2507d4786e`.
They describe historical selections. Only a verified per-URL receipt
supplies a verdict, scoped to its own earlier tree, host and run attempt.
The three membership flags overlap. The `evidence` field counts each
URL once in the order shown.

| Evidence | URLs | Meaning |
| --- | ---: | --- |
| receipt or sample-list | 22 | All 14 page-range cases and eight controls from the [prototype](https://github.com/mewhhaha/goose-surf/blob/187ddb197359d95a48687b858f81f2079cc92d33/test/print-wpt.mjs). Without an archive these have no reported status. |
| required-list | 15 | Remaining URLs listed in the [required PDF check](../test/print-checks.mjs). Of the 17 required URLs, root-margin-001 and position-fixed-overflow are also sampled. |
| historical-list | 227 | Remaining [CSS Page](print-page-checks.tsv) and [Break](fragmentation-print.tsv) records. Their lists have 250 URLs altogether. |
| no-record | 192 | No evidence in these print sources. Other screen runs and URL selections cannot establish a print result. |

Each reviewed snapshot leaves 434 URLs unrun **in that sample**. The 192
without print records include four fuzzy cases, one testdriver case and
one mixed-reference case. The other 186 still need review. List membership
and old basename or page-hash summaries alone cannot establish a result
bound to a full URL, host, run attempt and source tree. These sources
cannot prove a URL has never run elsewhere.

### Snapshot contract

Version 1 records the manifest pin and digest, exact URLs, references,
metadata and membership flags. A supplied ZIP must match a reviewed
artifact digest. The tool checks the recorded run, attempt, host, common
tree, paper settings and host coverage. It verifies the original PDF and
each ordered 96 dpi RGB raster against their recorded hashes. It checks
that the recorded pairs cover the selected test and reference pages in
physical order, including an unmatched page when counts differ. A row's
`receipts` holds the original status, physical page counts in test/reference
order and selected page pairs for each host. This is a receipt audit.
It does not rescore screenshots or transfer results to the current tree.

All three snapshots cover the same URLs. Keep them separate. The
[baseline](https://github.com/mewhhaha/goose-surf/actions/runs/50855992946)
preceded the fixed-fill correction. The [intermediate run](https://github.com/mewhhaha/goose-surf/actions/runs/50857734057)
completed its print sample but failed a separate Chromium control.
The [final sample](https://github.com/mewhhaha/goose-surf/actions/runs/50858992006)
at `9303b6aa` has 16 ordinary passes per Surf host and 15 on Chromium.
The six infrastructure controls include two deliberate failures. Preserve
their raw statuses. There are no full-manifest pass rates here.

For portable review retain one JSON report per run and its SHA-256 with
the run receipt before the artifact expires. To reverify pixels retain the
original ZIP privately. Without either, regenerate just the inventory and
leave statuses absent. The following digests cover the exact CLI output,
including the trailing newline.

| Input | Output SHA-256 |
| --- | --- |
| Manifest only | `22090643b6f8d0592df5af7d5c4de17aa0d14d6292bb7ac9f89c42e83d765d49` |
| Run 50855992946 | `718d7f9f9760f4db10ab53155943272cb1d171a700f0f7726f8c4da522105264` |
| Run 50857734057 | `c9f218dc3ae49c6ef245d63f6c4aa91c1c95d6c1c34f5abcf95c7fa970afab9a` |
| Run 50858992006 | `7528b33c18b390d9257a36475dbfdc45493d5ec4d0ec47dbd52a650f2dff9901` |


### Later historical samples

For the same pinned 456-URL inventory, five reviewed first-attempt
archives cover 47 distinct URLs: 41 ordinary cases and six
infrastructure controls. The other 409 have no receipt in these
archives. This is a union of historical inputs, not a pass rate or a
run on current main. Keep each run's original status.

| Run | URLs | Surf Node / native ordinary passes (each) | Chromium ordinary passes |
| --- | ---: | ---: | ---: |
| [50858992006](https://github.com/mewhhaha/goose-surf/actions/runs/50858992006) | 22 | 16/16 | 15/16 |
| [50880679877](https://github.com/mewhhaha/goose-surf/actions/runs/50880679877) | 7 | 7/7 | 7/7 |
| [50929637706](https://github.com/mewhhaha/goose-surf/actions/runs/50929637706) | 6 | 6/6 | 6/6 |
| [50938866272](https://github.com/mewhhaha/goose-surf/actions/runs/50938866272) | 6 | 4/6 | 6/6 |
| [50958103590](https://github.com/mewhhaha/goose-surf/actions/runs/50958103590) | 6 | 5/6 | 6/6 |

The 22-URL run's six infrastructure controls produced four passes and
two deliberate failures per engine; they are outside the ordinary
denominators.

Keep the later acceptance checks separate from the historical failures:

- **#236:** blocks 12 and 13 failed on both Surf hosts in
  50938866272. They passed the
  [required print checks on the merged #237 tree](https://github.com/mewhhaha/goose-surf/actions/runs/50940652820/job/157256887084).
- **#239:** `float-page-break-inside-avoid-2-print.html` failed on both
  Surf hosts in 50958103590. It passed the
  [required print checks on the merged #240 tree](https://github.com/mewhhaha/goose-surf/actions/runs/50960255367/job/157321771671).

These later checks do not add reviewed URLs or replace the original
receipts. The version 1 tool still audits one snapshot at a time; it
does not ingest this table.

The [margin-counter run](https://github.com/mewhhaha/goose-surf/actions/runs/50974625287)
added `content-010` through `content-013`. They failed originally and passed
[after #244](https://github.com/mewhhaha/goose-surf/actions/runs/50976649123).
That brings the historical union to 51 distinct inputs, including the
six infrastructure controls. These archive counts are separate from
the local version 2 measurement above.

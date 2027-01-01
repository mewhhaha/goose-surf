# Print reftests for #204

## Pinned inventory and execution

The [pinned WPT manifest](wpt-shards.md) contains **456** print URLs.
The version 3 inventory distinguishes a fixture's existing coverage
(`gates`) from runner support (`support`, `reason`) and observed
`receipts`. Each row includes the exact URL, feature directory, links
and metadata. The inventory alone supplies no verdicts.

| Coverage at this change | Distinct URLs |
| --- | ---: |
| `page-rules.mjs` only | 237 |
| `print-checks.mjs` only | 27 |
| Both | 13 |
| Additional runnable URLs | 178 |
| Requires testdriver support | 1 |

The two older tools now exercise 277 distinct inputs, including three
new dimension checks. Their existing comparison policies differ. For
example, `page-rules` checks exact hashes even for four fuzzy cases.
The general runner supports **455** URLs, including all 14 page-range
tests, eight fuzzy tests, two long timeouts and the mixed match/mismatch
case. The remaining `/infrastructure/reftest/testdriver-print.html`
needs an automation channel to perform its scripted action. It stays
in the report as UNSUPPORTED.

### Reproduce

Use a clean Surf commit, the pinned WPT checkout in `WPT_SRC`,
Playwright Core in `KITESURF_TEST_DEPS` (defaults to `examples`),
Python 3.11+, qpdf and Poppler. Keep generated inputs under `out/`
or outside the checkout. Generate the original manifest as described
in [the shard guide](wpt-shards.md), with `-p "$WPT_MANIFEST"`.
The harness checks the manifest digest and reads resources from Git
at the pinned revision, including the two loopback origins for frame tests.

```sh
bash build.sh --browser
export WPT_MANIFEST="$PWD/out/MANIFEST.json"
(cd "$WPT_SRC" && python3 wpt manifest --no-download -p "$WPT_MANIFEST" \
  --tests-root "$PWD" --cache-root "$(dirname "$WPT_MANIFEST")/cache")
python3 -B tools/print-ledger.py "$WPT_MANIFEST" --inventory >out/print-inventory.json

# Run each independently. Any non-PASS makes that invocation exit nonzero.
KS_HOST= node test/print-wpt.mjs --all
KS_HOST=out/ks-serve node test/print-wpt.mjs --all
```

For a smaller selection replace `--all` with one or more exact URLs,
for example `/css/css-page/margin-boxes/dimensions-001-print.html`.
The last line of each completed run supplies a `--local` argument pair.
Keep each new directory with its PDFs, exclusive-write JSON and the
separately recorded digest. To verify both runs offline, use the same
manifest and the two printed paths and hashes.

```sh
python3 -B tools/print-ledger.py "$WPT_MANIFEST" \
  --local "$NODE_RESULTS" "$NODE_SHA256" \
  --local "$NATIVE_RESULTS" "$NATIVE_SHA256" >out/print-replay.json
```

Replay checks the host identities, shared engine, commit, tree, paper
settings and identical URL selection. It regenerates every scored page
from the PDFs, verifies page and PDF hashes and recomputes each verdict.
Unselected rows retain empty receipts. Error and timeout rows carry
their original reasons and never count as comparisons.

New local receipts use version 3, with one numbered reference PDF per
link and a list of comparisons. The same audit command accepts version 2
receipts from #394. It uses their original single-reference filenames,
comparison format and capability classifications. Audit different versions
separately. The version 1 historical archive format remains unchanged.

### Comparison contract

The runner uses fresh pages over ordinary protected CDP, waits for fonts
and pending paints, and dispatches `TestRendered` for `reftest-wait`.
Playwright streams `Page.printToPDF` with backgrounds, a 5 × 3 inch
default sheet, half-inch margins and preferred CSS paper size. The
pinned manifest supplies the parsed link relations, `reftest-pages`
and `fuzzy` declarations.

qpdf validates the document and physical page count. Poppler renders
ordered RGB sheets at 96 dpi including the margins. The report retains
physical counts, dimensions, blank flags, hashes and selected page
pairs. Selections on either side filter physical order. Missing requested
pages fail even for mismatch references. A count difference keeps the
unpaired sheets. Geometry and pixel differences are distinct. Fuzzy
limits apply independently per page to maximum channel difference and
changed pixel count. At least one match must succeed when present and
every mismatch must differ. Invalid links, ranges or tolerances are
MALFORMED. Unsupported metadata, capture errors, timeouts and completed
comparison failures have separate statuses.

### Local pinned run

Both hosts on `bfb698ef4a8a1a48c4b1f928ff40f4a199640079` returned
identical per-URL results, including the PDF and raster hashes. Each
printed 911 documents with 2,169 physical pages and recorded 1,135
ordered pairs including unmatched pages. These are local results using
the official pinned inputs, separate from hosted WPT receipts.

| Per host | PASS | FAIL | UNSUPPORTED |
| --- | ---: | ---: | ---: |
| Ordinary | 389 | 59 | 0 |
| Infrastructure | 5 | 2 | 1 |
| Total | 394 | 61 | 1 |

There were no malformed fixtures, timeouts or harness errors.
[All non-passes by feature and URL](print-reftest-differences.tsv)
include both deliberate infrastructure failures. The comparison column
lists the physical page pairs in order. The table records observations
only and never supplies expectations to the runner.

Offline replay verified both sets of PDFs and rejected a substituted
PDF in a separate negative check. The SHA-256 values identify the run
(Node 26.7.0, Playwright Core 1.66.0-alpha-2026-12-07, qpdf 12.4.3,
Poppler 26.12.0). Run directories are unique, so new JSON digests
will differ. Raw PDFs and JSON are temporary build outputs.

| Receipt | SHA-256 |
| --- | --- |
| Node | `f25cca79bd8076c2a7bfc2878d61c4b42b9cfa4fdbdb84576bf12859081e83c1` |
| Native | `53acf41d7bb60c2f8dff52cf9e3dbb10db8828c946c3f2ca1908df2ef52b0287` |

### Independent controls

```sh
python3 -B tools/test-print-ledger.py -v
bash tools/test-print-margins.sh
node test/print-checks.mjs --node --check-pdf
KS_HOST=out/ks-serve node test/print-checks.mjs --check-pdf
```

These include local checks for forced breaks around a blank sheet,
page order, fixed fills clipped at the margin, label counters, solid
borders, and visible margin boxes on hidden pages. They check ink
independently, compare inline and streamed delivery and verify screen
restoration. For the extended gates run `node test/page-rules.mjs --all`
and `node test/page-rules.mjs --breaks`, adding `--node` for the Node
host. Pass each output directory to `node test/print-content.mjs`
and append `--breaks` for the fragmentation set.

The native baseline at `f278c0e5` differed by 7,013 and 11,896 pixels
on `dimensions-001` and `002` here. Solid edges now participate in
sizing and text placement. The separate zero-content sharing control
`dimensions-010` differed by 12,500 pixels. All three now match exactly
on both hosts. The 180-case CSS Page comparison report was byte-identical
to baseline (177 passes). Fixed iframe, dotted page border and named
absolute-position cases still differ. A separate local overflow probe
also reproduced a baseline limitation. A 96 × 24 fill offset 16px left
inside an 80px wide overflow-hidden block painted 384 extra pixels on
the first sheet. Fixed-position clipping is covered separately.

### Earlier single-reference run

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

### The same tests on Chromium

`--chromium` prints with the browser that `CHROMIUM` names, with the same fixtures, paper and
comparison. Such a run proves nothing of Surf, and `print-ledger.py` does not take its
receipt. The [full sweep](wpt-shards.md#full-sweep) uses it to compare both browsers.

```sh
CHROMIUM=/path/to/chrome-headless-shell KS_HOST= node test/print-wpt.mjs --chromium --all
```

## Historical evidence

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

### What the historical lists represent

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

The [later margin-counter sample](https://github.com/mewhhaha/goose-surf/actions/runs/50974625287)
added `content-010` through `013`, bringing the reviewed historical
union to **51** URLs (45 ordinary and six infrastructure). The other
405 had no receipt in these batches. Both hosts originally failed
those four. [PR #244](https://github.com/mewhhaha/goose-surf/pull/244)
fixed them and the [later gate](https://github.com/mewhhaha/goose-surf/actions/runs/50976649123)
rechecked the same URLs. The offline solid-border checkpoint added no
hosted receipts.

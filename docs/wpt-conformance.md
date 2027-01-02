# Pinned WPT coverage and conformance

The pinned manifest has **133,634 exact URLs**. On 1 January 2027 a [full sweep](wpt-shards.md#full-sweep)
ran 72,935 of the 73,016 URLs of the four primary types on one build of Surf, on both hosts, and the same URLs
on Chromium 159.0.8154.6. Each has one first attempt with a deadline of 31 seconds.

| Browser | URLs | Pass | Share | Fail | Timeout | Crash | Error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 159 | 72,935 | 61,060 | 83.72% | 10,391 | 728 | 2 | 754 |
| Surf, native | 72,935 | 58,843 | 80.68% | 11,145 | 1,388 | 8 | 1,551 |
| Surf on Node | 72,935 | 60,380 | 82.79% | 10,212 | 837 | 10 | 1,496 |

Surf passes 58,803 URLs on both hosts. Of the others, Chromium passes 6,894.
4,637 pass in Surf and not in Chromium. The [worklist](wpt-worklist.md) has the causes of what does not pass,
the ones that hold back the most URLs first, and where each of the 133,634 URLs stands.

| Suite | Surf | URLs | Node passes | Native passes |
| --- | --- | ---: | ---: | ---: |
| testharness, reftest, crashtest and print-reftest | `d8b2e61a` | 72,935 | 60,380 | 58,843 |
| The same, for a JavaScript shell | `8024a44f` | 80 | 80 | 80 |
| [Test262](wpt-test262.md) | `d8b2e61a` | 53,858 | 47,810 | 47,767 |
| [WebDriver Classic](webdriver-classic.md#results) | `d7b76da2` | 254 | 231 | 231 |
| [WebDriver BiDi](webdriver-bidi.md#results) | `c8828206` | 438 | 380 | 380 |
| [Both in one session](webdriver-bidi.md#both-protocols-in-one-session) | `97aa6d6a` | 6 | 4 | 4 |
| [Accessibility mappings, AT-SPI](wpt-accessibility-mappings.md#results) | `83b6eb50` | 301 | 295 | 295 |
| [Manual and visual](manual-wpt.md) | | 5,761 | | |

Surf is commit `d8b2e61a`, which has the browser of main at `6f411d0e` and adds only the sweep. The engine has the
SHA-256 `1fe3b47c`, the Node host `d856882f` and the native host `dff575c8`. Test262 ran on the same binaries. Main has
taken [#589](https://github.com/mewhhaha/goose-surf/pull/589), [#590](https://github.com/mewhhaha/goose-surf/pull/590) and a newer compiler since, which these numbers do not have.
No row replaces a first attempt with a later result, and the sweep does not change what the
[historical cohorts](#historical-coverage) below counted.

## Setup of the sweep

- The runs are [53177971685](https://github.com/mewhhaha/goose-surf/actions/runs/53177971685) for the first attempts,
  [53208467628](https://github.com/mewhhaha/goose-surf/actions/runs/53208467628) for the native host with WPT's names, [53208493538](https://github.com/mewhhaha/goose-surf/actions/runs/53208493538) for the
  repeats and [53186016097](https://github.com/mewhhaha/goose-surf/actions/runs/53186016097) for Test262. The last job of the first one failed, because
  it took a line separator in a message for the end of a row. Its batches are whole, and the repaired tool merged them.
- Every batch ran on GitHub's image `ubuntu24` 20261129.29.1 with Node 24 and the same fonts: DejaVu, Liberation, Noto with CJK
  and color emoji, and Ahem. Five pages ran at a time, with no retries.
- The build has no [graphics module](native.md#software-webgl), so there is no WebGL 2.
- The Node host had WPT's names. Most shards of the native host ran from `localhost`, as the plan had it then.
  [Plan version 8](wpt-shards.md#plan-and-reproduce-the-sample) gives the names to all of them.
- [Chromium's setup](wpt-shards.md#chromium-in-the-sweep) is that of wptrunner without experimental features.
  [summary.json](wpt-sweep/summary.json) has every switch.
- Chromium's results for 408 URLs with peer connections come from run [53211325517](https://github.com/mewhhaha/goose-surf/actions/runs/53211325517). A switch of the
  first run kept them from connecting. 107 more pass without it.
- The runner stopped on addresses such as `ws://a%20b/` in Chromium. After a fix, those three shards had their
  first results on another Linux machine: 10 of 15 URLs pass.
- The check of the receipts refused four shards of each browser, so their 19 URLs count as `unverified`. All of them pass
  everywhere. Five have a space in their address, which the check did not expect and now does. Six are
  `selection-range-painting-after-splitText.html`, which puts its query into the link to its reference itself.

## Historical coverage

[Issue #200](https://github.com/mewhhaha/goose-surf/issues/200) made the inventory of **133,634 exact URLs** across 169,235 source files. The runs that were published before the sweep exercised **1,743 URLs on Node (1.3043%)** and **1,715 on native (1.2834%)**. These are historical coverage figures across multiple builds. Pass rates below belong to individual cohorts. None of these runs covered the full applicable suite.

[Machine-readable summary](wpt-conformance/summary.json) · [Offline audit](../tools/wpt-conformance.py) · [Accounting tests](../tools/test-wpt-conformance.py)

## Coverage of the full manifest

The ledger and shard planner agree on every type and URL variant. The four primary types and five other types are disjoint, with **zero gaps and zero overlaps**. Support files supply no URLs. The 12,862 curated tests do not limit this denominator. Each host counts a URL at most once across runs, preserving its query, fragment and wrapper.

| Type | Pinned | Node exercised | Native exercised | Node unrun | Native unrun |
|---|---:|---:|---:|---:|---:|
| testharness | 40,732 | 790 | 763 | 39,942 | 39,969 |
| reftest | 29,669 | 470 | 470 | 29,199 | 29,199 |
| crashtest | 2,159 | 4 | 3 | 2,155 | 2,156 |
| print-reftest | 456 | 455 | 455 | 1 | 1 |
| **Primary** | **73,016** | **1,719** | **1,691** | **71,297** | **71,325** |
| wdspec | 698 | 0 | 0 | 698 | 698 |
| visual | 2,714 | 0 | 0 | 2,714 | 2,714 |
| manual | 3,047 | 0 | 0 | 3,047 | 3,047 |
| aamtest | 301 | 0 | 0 | 301 | 301 |
| test262 | 53,858 | 24 | 24 | 53,834 | 53,834 |
| **Other** | **60,618** | **24** | **24** | **60,594** | **60,594** |
| **Full manifest** | **133,634** | **1,743** | **1,715** | **131,891** | **131,919** |

**Exercised** follows the [shard definition](wpt-shards.md) for completed first attempts, including failures and timeouts. It includes the 455 reported PDF comparisons and 24 Test262 adapter executions. **Unrun** is the complement in this evidence set. It includes setup-only errors, unsupported capabilities, pending human reviews and absent results. Including error-only rows gives 1,746 distinct results on Node and 1,719 on native. The three Node and four native error-only URLs are all testharness. A screenshot capture without human review earns no visual or manual credit.

The six screenshot reruns and all 175 triage URLs already occur in the ledger. The shard sample adds 29 Node and 28 native URLs. Print and Test262 add separate types. The rollup never adds hosts together, replaces a failure with a later pass, or derives a pass from an expectation, exclusion or omitted receipt.

## Cohort scorecard

The denominator in each row is the named selection, including its failures and timeouts. A dash means no comparison published for that selection. Chromium provides an independent observation. The pinned assertions and reference relations determine the verdicts.

| Selection | Node | Native | Chromium |
|---|---:|---:|---:|
| [#201 historical ledger](wpt-ledger.md), run 50996058917, reported PASS / matched results | 1,058/1,238 | 1,032/1,212 | — |
| [#202 mandatory screenshots](https://github.com/mewhhaha/goose-surf/pull/207), run 50854145814 | 6/6 | 6/6 | 4/6 |
| [#203 executed shards](wpt-shards.md), `887fdccd` | 27/29 (93.10%) | 26/28 (92.86%) | — |
| [#204 ordinary print cases](print-ledger.md), `bfb698ef` | 389/448 | 389/448 | — |
| #204 infrastructure comparisons | 5/7 | 5/7 | — |
| #204 all completed comparisons | 394/455 (86.59%) | 394/455 (86.59%) | — |
| [#205 / #210 Test262 adapter](wpt-test262.md), `0ae20867` | 17/24 (70.83%) | 17/24 (70.83%) | — |
| [#206 triage](wpt-206.md), `fbc7dd47` → `af00b5ea` | 43 → 46/175 | 43 → 46/175 | 42 → 42/175 |
| [#491 Grid follow-up](grid-acceptance.md#intrinsic-track-sizing-content-baselines-and-orthogonal-subgrids), #206 IDs 1–9, `f14a86ee` | 0/9 | 0/9 | 0/9 |
| #491 adjacent controls, same build | 5/5 | 5/5 | 4/5 |
| #206 HTML worker IDL after [#400](https://github.com/mewhhaha/goose-surf/issues/400), assertions | 808/808 | 808/808 | 800/808 |

- **#201 and #202.** Seven unmatched receipts per host get no credit. The matched rows include 175 failures, two timeouts and three errors on Node, and 170 failures, six timeouts and four errors on native. The [historical ledger](wpt-ledger-50996058917.json) preserves the producer's labels, including one reported pass with an unverified nested reference on each host. The earlier six incomplete comparisons in run 50845524923 supply no proof of a pass. The [relation table](wpt-conformance/references.tsv) transcribes [PR #207's focused results](https://github.com/mewhhaha/goose-surf/pull/207) in manifest order. Zero means identical or zero differing pixels. Both hosts checked all 12 relations. Chromium 159 stopped early twice. This audit checks the published numbers against the links, without re-rendering images. Nested chains and per-reference fuzzy ranges remain outside that runner.
- **#203.** The [shard report](wpt-shards-results.json) covers 7 of 15,034 Node shards and 6 of 13,336 native shards. **15,027 and 13,330 shards remain unrun** in that plan. Both hosts passed all 15 HTML, CSS and SVG references, three CSS crash tests and five worker tests. Navigation scored 4/5 on Node and 3/5 on native. Both failed `007.html`, and native timed out on `004.html`. Node timed out on the HTTPS widget crash test. Native deferred it. The audit regenerates the size-five plan, checks shard membership and recomputes mode and host totals.
- **#204.** The full selection returned 394 passes, 61 failures and one unsupported testdriver URL per host. The share of all 456 selected URLs reported passing was 394/456 (86.40%). Two failures are deliberate infrastructure controls. The audit checks the [non-pass list](print-reftest-differences.tsv), metadata, supported set and published totals. The original PDF bundles are temporary. Their reported digests are recorded separately. No individual passing receipt is reconstructed from absence in the TSV.
- **#206.** Each Surf host gained 67 named passes, reaching 67,247 PASS, 1,182 FAIL, two TIMEOUT and four NOTRUN assertions. The [URL table](wpt-206.tsv) ends at 46 PASS, 124 FAIL, three ERROR and two TIMEOUT. The [assertion table](wpt-206-assertions.tsv) retains all 1,368 historical Surf non-pass names, including the 19 recovered Origin checks. Chromium 160 recorded 62,864 passing assertions. The four vertical-rl Grid reference discrepancies remain strict failures. The missing comma and two rejected position components remain fixture errors. The frame timeouts and CR/LF header rejections remain visible.

## Evidence outside the primary runners

The [#205 audit](wpt-non-automatic.md) separates browser observations from the evidence each family requires. The following counts are per host.

| Pilot | Observation | Remaining requirement |
|---|---|---|
| [#208 Classic](webdriver-classic.md) | 149 successful local HTTP response checks, zero stock wdspec passes | 438 BiDi and six interoperability URLs unrun. The stock [Classic](webdriver-classic.md#results) runs of #487, [BiDi](webdriver-bidi.md#results) runs of #488 and [interoperability](webdriver-bidi.md#both-protocols-in-one-session) runs of #490 came later and are not in these counts. |
| [#209 manual and visual](manual-wpt.md) | One capture per type awaits human review. 5,759 have no result. Zero verdicts. Since then, [batch 1](manual-wpt.md#review-a-batch) has 24 more captures to review. | A reviewer must record each criterion against the bound evidence. |
| [#210 Test262](wpt-test262.md) | Original six passed. The multi-mode pilot passed 11/18. Five of seven failures were deliberate controls. | 26 selected, two unsupported, 24 executed. The 53,834 unrun include all 265 exclusions. 421 of 423 shards remain unrun. |
| [#211 accessibility](wpt-accessibility-mappings.md) | Browser fields matched Chromium 160 on 21/21 roles, 20/21 names and 21/21 descriptions. Zero platform executions or passes. | All 301 mappings lacked an available AT-SPI, AXAPI, UIA or IA2 provider. CDP fields cannot establish OS mapping results. The [AT-SPI runs](wpt-accessibility-mappings.md#results) of #489 came later and are not in these counts. |

[#95](https://github.com/mewhhaha/goose-surf/issues/95) still requires independent isolation review before expanding the loading policy. Native HTTPS, subdomain routing and blocked cross-site frame access remain separate from rendering failures. The rollup runs no browser and changes no loading, header or isolation rules.

## Reproduce

Use Python 3.10+ and the original root-relative WPT v9 manifest at `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Follow the [shard guide](wpt-shards.md#prepare-the-pinned-suite) to generate it from a full checkout. The top-level audit needs only the manifest and repository files.

```sh
mkdir -p out/200
python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json >out/200/run1.json
PYTHONHASHSEED=123 python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json >out/200/run2.json
cmp out/200/run1.json out/200/run2.json
cmp out/200/run1.json docs/wpt-conformance/summary.json
python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json --verify docs/wpt-conformance/summary.json
python3 -B tools/test-wpt-conformance.py -v
sha256sum out/MANIFEST.json docs/wpt-conformance/*
```

| File | SHA-256 |
|---|---|
| v9 manifest | `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4` |
| [Reference observations](wpt-conformance/references.tsv) | `f3147d9d20f15a6464cc9a90228b6af9287b7b2eafbd35cee81aaf4070434791` |
| [Conformance summary](wpt-conformance/summary.json) | `a975f09240bbcb301e16376cf92775f125d08fcebd2a6a189aa3ca6ef63d8cfd` |

`--verify` checks exact bytes after fresh reconstruction. Duplicate JSON keys, changed evidence digests, unknown variants and conflicting totals fail the audit. The summary records the input SHA-256 values under `evidenceSha256`. Review a new producer's evidence before updating those pins. A re-run on another build is a separate snapshot.

For the additional [#205 producer replay](wpt-non-automatic.md#reproduce-the-audit), use its full checkout and dependency prerequisites. This also rebuilds the adapter map and checks all 60,618 non-automatic rows. The offline rollup checks the published summary and pilot receipts without rebuilding those sources.

```sh
export WPT_SRC="$PWD/out/wpt" KITESURF_SRC="$PWD/out/kitesurf"
export PATH="$WPT_SRC/_venv3/bin:$PATH"
node tools/wpt-test262.mjs --full out/MANIFEST.json >out/200/plan.json
python3 -B tools/wpt-non-automatic.py --manifest out/MANIFEST.json --wpt out/wpt \
  --plan out/200/plan.json --verify docs/wpt-non-automatic/summary.json
```

## Unified current-tree ledger (`--current-tree`)

To publish or verify a single-tree conformance summary across all nine manifest types without mixing historical builds ([Issue #475](https://github.com/mewhhaha/goose-surf/issues/475)), use `tools/wpt-conformance.py --current-tree`. The historical cross-build union in [docs/wpt-conformance/summary.json](wpt-conformance/summary.json) (`version: 1`) remains frozen and verified separately by the default command above.

```sh
# Build a version-2 single-tree conformance summary and export per-URL ledger files:
python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json \
  --snapshot out/current-snapshot.json \
  --archive out/issue-wpt-results.zip "$ARCHIVE_SHA256" \
  --shards out/shards/report.json --shards-plan out/shards-plan \
  --print out/print-node/results.json --print out/print-native/results.json \
  --test262 out/262-node.json --test262 out/262-native.json \
  --manual-evidence out/manual-audit.json out/manual-evidence \
  --wdspec out/wdspec-node.json --wdspec out/wdspec-native.json \
  --aamtest out/aam-node.json --aamtest out/aam-native.json \
  --out out/current-tree-ledger \
  > out/current-tree-conformance.json

# Verify exact bytes directly against the raw receipts:
python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json \
  --snapshot out/current-snapshot.json \
  --archive out/issue-wpt-results.zip "$ARCHIVE_SHA256" \
  --shards out/shards/report.json --shards-plan out/shards-plan \
  --print out/print-node/results.json --print out/print-native/results.json \
  --test262 out/262-node.json --test262 out/262-native.json \
  --manual-evidence out/manual-audit.json out/manual-evidence \
  --wdspec out/wdspec-node.json --wdspec out/wdspec-native.json \
  --aamtest out/aam-node.json --aamtest out/aam-native.json \
  --verify out/current-tree-conformance.json

# Both replay paths verify the same published summary.
python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json --ledger out/current-tree-ledger \
  --verify out/current-tree-conformance.json
python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json --receipts out/current-tree-ledger/receipts.json \
  --verify out/current-tree-conformance.json
```

The current-tree summary (`version: 2`) enforces exact zero-gap, zero-overlap accounting across the pinned 133,634-URL manifest (`73,016` primary + `60,618` non-automatic = `133,634`), records `snapshot` (`tree`, `run`, `commit`, `runAttempt`, `builds`), pins input SHA-256 digests in `evidenceSha256` and ledger file digests in `ledgerSha256`, and references the preserved historical summary separately under `historical`. For each host and each of the nine manifest types, `first` sums to `urls`, `exercised` counts only validated first-attempt `pass`, `fail`, and `timeout` outcomes, `notExercised` is `urls - exercised`, `withReceipt` is `urls - unrun`, and `retries` / `unattributed` stay separate without ever altering first-attempt counts. Pending `manual-required`, `unavailable-platform-api`, `unsupported`, `harness_error`, `setup_error`, `skipped`, `incomplete`, `conflicting`, and `unrun` states receive zero exercised credit. See [docs/wpt-ledger.md](wpt-ledger.md) for the exact per-receipt validation contracts.

### Single-build replay example

[Run 52826281966](https://github.com/mewhhaha/goose-surf/actions/runs/52826281966), attempt 1, tested commit `dccb777e72de16cbc6054934b0935d4ed3b3b81f` and tree `0b07015b5e70b6db6d6f7295bcb2b231b9e6338d`. Its `issue-wpt-results` archive has SHA-256 `3a9ad3e6826a325d560d0d7b1f268f7f1feda991456660ccb365ce1573cb819f`. This example imports that archive alone. Seven unmatched variants per host receive no credit.

| Host | Exercised / all URLs | Pass | Fail | Timeout | Harness error | Unrun |
|---|---:|---:|---:|---:|---:|---:|
| Node | 1,235 / 133,634 | 1,103 | 130 | 2 | 3 | 132,396 |
| Native | 1,208 / 133,634 | 1,076 | 126 | 6 | 4 | 132,422 |

The exported `coverage.jsonl` SHA-256 is `8eaa58266987dd4dc040d752dfd325ec968c9252b8e66b3da3f23a68d2f890b8`. The other suite examples use separate builds and contribute no results here.

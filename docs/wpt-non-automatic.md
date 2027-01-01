# WPT coverage outside the four primary runners

At WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`, **60,618** URLs need other
runners or human review. The [summary](wpt-non-automatic/summary.json)
accounts for all 133,634 exact URLs with zero gaps or overlap. The other
73,016 are 40,732 testharness, 29,669 reftest, 2,159 crashtest and 456
print-reftest URLs. Counts describe inventory, independent of execution.

## Evidence required for each family

Both hosts produced the same counts below. Each column of outcomes applies
to **one host**. Node and native run the same URLs, so adding their results
would double count coverage. These observations remain separate from the
[primary CI receipt](https://github.com/mewhhaha/goose-surf/actions/runs/50845524923).

| Manifest type | URLs | Observed per host | Required evidence |
| --- | ---: | --- | --- |
| [wdspec](webdriver-classic.md) | 698 | 698 unrun, 0 passes | Stock wptrunner pytest results on the relevant standard endpoint with its fixtures |
| [visual](manual-wpt.md) | 2,714 | 2,713 no-result, 1 manual-required | Verified responses and viewport capture plus a human review of each criterion |
| [manual](manual-wpt.md) | 3,047 | 3,046 no-result, 1 manual-required | Recorded interaction, before and after evidence and a human review |
| [aamtest](wpt-accessibility-mappings.md) | 301 | 301 unavailable-platform-api, 0 executions, 0 passes | Python mapping assertions through the applicable OS accessibility provider |
| [test262](wpt-test262.md) | 53,858 | 17 adapter passes, 7 failures, 53,834 unrun | First-attempt wrapper and harness traces, including reporter events and expected exception phase and type |

### Local browser pilots

The [recorded outputs and build hashes](wpt-non-automatic/pilots.json)
come from Surf `16ba9049`. The [Classic test](../test/webdriver-classic.mjs)
checked 149 HTTP responses per host through its loopback WebDriver bridge,
including session creation and deletion, ordinary navigation, redirects,
current URL, timeout recovery and cleanup. The 698 URLs comprise **253
Classic, 438 BiDi, 6 interoperability and 1 infrastructure**. The bridge
uses CDP internally. Neither this smoke nor direct CDP navigation runs
the stock wdspec suite.

This audit predates the stock runs of the
[Classic and infrastructure URLs](webdriver-classic.md#results)
([#487](https://github.com/mewhhaha/goose-surf/issues/487)) and of the
[BiDi URLs](webdriver-bidi.md#results)
([#488](https://github.com/mewhhaha/goose-surf/issues/488)), and of the 6
[interoperability URLs](webdriver-bidi.md#both-protocols-in-one-session)
([#490](https://github.com/mewhhaha/goose-surf/issues/490)). It also predates the
[accessibility mappings](wpt-accessibility-mappings.md#results) that ran over
AT-SPI ([#489](https://github.com/mewhhaha/goose-surf/issues/489)).

The [browser field pilot](../test/a11y-mapping-pilot.mjs) matched Chromium
160.0.8195.19 on 21/21 roles, 20/21 names and 21/21 descriptions. For
`adjacent-inline`, Surf returned `From host Label 1` and Chromium returned
`From hostLabel 1`. The 301 platform tests cover 182 core-aam, 113 html-aam,
4 mathml-aam and 2 aria URLs. Fixture counts overlap because a URL can
target several APIs. AT-SPI (300), AXAPI (10), UIA (93) and IA2 (2) are
all unavailable on both headless hosts by themselves. Since then AT-SPI has come from an
[opt-in provider](wpt-accessibility-mappings.md#the-at-spi-provider) in the WebDriver tool.

### Published receipts

* [Visual and manual](manual-wpt-evidence/) at `3a6fc343` have four pending
  attempts across both hosts. The color page and the scrolling background
  each have `verdict: null`. Per host, 5,759 URLs have no result, 2 need
  review, 0 are blocked and 0 have a human verdict. There are **zero
  automated passes**. A blocked attempt carries a reason. Only a separate
  human review bound to the attempt digest can supply PASS or FAIL.
  [Batch 1](manual-wpt.md#review-a-batch) adds 24 more pending cards per host, 12 of each
  kind. The counts on this page don't include them.
* [Test262](wpt-test262/) at `0ae20867` mapped 52,331 script, 680 strict and
  847 module URLs across 423 shards. Of 53,593 eligible URLs, 24 ran and
  53,569 remain unrun per host. The 265 exclusions cover agents (112),
  harness sources (43), IsHTMLDDA (42), raw wrappers (32), forced GC (15),
  AbstractModuleSource (12) and blocking mode (9). The pilot selected 26
  URLs including 2 unsupported. Those 2 plus the 53,832 unselected URLs
  make up the 53,834 unrun. There were no timeouts or setup errors. The
  [failure analysis](wpt-test262.md) separates deliberate controls from
  other failures. These adapter results apply only to that producer.

## Reproduce the audit

Use Python 3.10+, Node 24.2+, Git, the [original v9 manifest](wpt-shards.md),
the pinned WPT checkout and the [Test262 mapper prerequisites](wpt-test262.md)
including PyYAML and Kitesurf `7c050cb21480ae52cc9a811806bcdf9bc76f69be`.
The audit starts no browsers. Choose a fresh JSONL path for each export.

```sh
export WPT_SRC="$PWD/out/wpt" KITESURF_SRC="$PWD/out/upstream"
export PATH="$WPT_SRC/_venv3/bin:$PATH"
node tools/wpt-test262.mjs --full out/MANIFEST.json >out/205-plan.json
python3 -B tools/wpt-non-automatic.py --wpt out/wpt --manifest out/MANIFEST.json \
  --plan out/205-plan.json --rows out/205-repeat.jsonl >out/205-repeat.json
python3 -B tools/wpt-non-automatic.py --wpt out/wpt --manifest out/MANIFEST.json \
  --verify docs/wpt-non-automatic/summary.json --rows out/205-repeat.jsonl
cmp docs/wpt-non-automatic/summary.json out/205-repeat.json
sha256sum out/MANIFEST.json out/205-plan.json out/205-repeat.json out/205-repeat.jsonl
```

| File | SHA-256 including original line endings |
| --- | --- |
| Manifest | `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4` |
| Full Test262 plan | `37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6` |
| Summary | `2bf545ae5884cb0884d84c6b4cd6f0f7c7ccd7bce30d2e056b8473082d98c87d` |
| 60,618 JSONL rows | `d4487a04d1751a53f3ef66fcb836a5dc76c266dc86d609266c328beeb5cc3b3c` |

The [audit](../tools/wpt-non-automatic.py) uses the [ledger](../tools/wpt-ledger.py)
to check the scorecard pin, baseline digest and exact URL set. It rejects
duplicate JSON keys. Rows sort by full URL including variants and carry
`type`, then family-specific evidence. WebDriver and AAM share a state
across hosts. Manual and visual rows carry per-host states and human
verdicts. Test262 carries mode, exclusion reason and per-host adapter state.
The summary binds the row bytes and records the evidence requirements.

Omitting `--plan` regenerates the map. Both paths verify its digest and
replay the adapter classifier against the pinned receipt bytes and recorded
build identities. The audit checks the [archived manual audit](wpt-non-automatic/manual-audit.json)
and every attempt and PNG digest. To repeat full producer validation, add
`--manual-surf out/manual-producer` with the matching clean source and build
described in [manual WPT](manual-wpt.md). Add `--manual-receipts DIR` with
that option to audit a separate local set including reviews. Archive replay
checks historical evidence and makes no claim about current binaries.
`--verify` compares the entire parsed summary and optionally the exact row
bytes against a fresh reconstruction.

To repeat the local pilots, set `KITESURF_TEST_DEPS` to the Playwright
package directory and `CHROMIUM` to a local headless shell. Keep all
fixtures and endpoints on loopback under the existing loading policy.

```sh
bash build.sh --browser
KS_HOST= node test/webdriver-classic.mjs
KS_HOST=out/ks-serve node test/webdriver-classic.mjs
KS_HOST= node test/a11y-mapping-pilot.mjs
KS_HOST=out/ks-serve node test/a11y-mapping-pilot.mjs
```

## Remaining work

- [x] Run stock Classic session and navigation pytest fixtures with local WPT HTTPS and verify cleanup on Node (#487).
- [x] Run the 199 Classic files that need HTTPS on the native host (#480, #488).
- [x] Cover frame and window switching, closed-frame errors and prompt handling through standard commands (#487).
- [x] Validate BiDi sessions and events separately before attempting interoperability fixtures (#488).
- [x] Run the 6 interoperability files (#490).
- [ ] Require independent review before enabling platform providers or new host capabilities. Keep unsupported cases visible pending that work.

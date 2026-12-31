# Text emphasis (#123)

The [original matrix](text-decoration.tsv) contains 144 emphasis URLs among
387 decoration files. Select by basename, including the parsing directory.
[The fresh baseline](https://github.com/mewhhaha/goose-surf/actions/runs/50666531087)
used `88779665117738fe8d9dda504fc64e15f88e436c`. All three runs covered all
387 URLs with the manifest enabled, no retries and no lost contexts.
Chromium 159.0.8154.6 passed 33 emphasis files and 249 overall. Both Goose
hosts passed 129 and 368 respectively. Chromium missed every one of the
same 15 emphasis references. The job failed in supplemental ink checks
after the WPT reports were written.

| Original gap | Independent check |
| --- | --- |
| Horizontal marks, custom strings and color | `emphasisMarks` compares each filled and open shape with its literal code point, requires visible ink above a blue base and distinguishes the two fills. It checks the first character of a custom string and inherited red marks across a green child. |
| Position, line height and ruby | `test/emphasis.mjs` compares 72 Ahem line boxes, 18 solid masks and 12 Japanese annotation stacks with Chromium. The original Japanese strings require a font with both kanji and kana. Generic serif left the annotation row blank in CI. The fixture now loads WPT M+ before reading the ink. |
| Host coverage and retention | The layout job runs `emphasisMarks` in Node, native and Chromium. The decoration job runs the unchanged 387 files on each Goose host and requires each recovered emphasis URL by name. Both are shared by serial and parallel CI. |

The [isolated comparison](https://github.com/mewhhaha/goose-surf/actions/runs/50669370965)
at `208e09587bc0ef12c3c017786cf303edd9c733b4` recovered the textarea
reference and kept all 368 prior passes. Both Goose hosts passed 130
emphasis files and 369 overall. Chromium missed the same 14 remaining
emphasis references. They remain failures against their original references.

The [decoration change](https://github.com/mewhhaha/goose-surf/actions/runs/50669108036)
independently recovered `text-decoration-dotted-002.html`. After integration
with `7f86a96ea5d308d96bddf8bf4536d0f82e4df715`, the two per-URL checks
together require 370 distinct passes, including both recovered files.

| Remaining reference differences | Evidence and limits |
| --- | --- |
| Style 002, 007, 008, 010, 012, 016 and 021 | These compare a plain text run with per-character `<ruby>` markup. Each `<ruby>` base IFC ceils to a 1/64 px LayoutUnit (matching Chromium: `70.203` vs `70.219` px for `"sample"`), shifting the single letter `p` across a quarter-pixel rasterization bin (`86` px diff, `worstDelta=64`; `102` px on `010` without CJK fonts). Chromium 1259 fails all seven by `236`–`358` px. |
| Ruby 001, 002, 003, 003a, 004 and 004a | **Recovered in [#493](https://github.com/mewhhaha/goose-surf/issues/493) (0 px diff on both Node and native hosts, with and without CJK fonts; Chromium 1259 fails all six by `50`–`249` px).** Recording baseline-relative nested annotation reach (`ruby_over` / `ruby_below`) independent of `line-height` leading fixed both `over` collision (when `line-height: 5` kept `ruby_rise == 0`) and `under` half-leading displacement (where `base.h - bx_b1` displaced outer `<rt>` by ~32 px and expanded the container). Paint uses the reach of the positioned rows, including annotation edges and fractional vertical baselines. Only the outer line reserves space for the emphasis mark, so it cannot push an intermediate annotation into the mark. |
| Punctuation 3 | All 23 CSS Text Decoration 3 §3.1 punctuation exceptions (including compatibility forms) and their emphasis dots match; only `&` differs by `89` px (`worstDelta=64`) because per-`<ruby>` 1/64 px ceiling places `&` at `68.875` vs `68.870` across a quarter-pixel bin boundary. Chromium 1259 fails by `960` px. |

## Follow-up for [#493](https://github.com/mewhhaha/goose-surf/issues/493) (`#206` IDs 13–27)

Audited all 15 pinned `#206` F3 URLs (`ed5a113c628a2fe255aad1861b2b6e6c230b1817`) on Goose Node (`KS_HOST=`), Goose native (`KS_HOST=out/ks-serve`) and Chromium headless shell 1259 (`160.0.8195.19`) with `ONCE=1 VERIFY_MANIFEST=1`:

* **6/15 recovered to strict 0 px PASS on both hosts**: `text-emphasis-ruby-001.html`, `002.html`, `003.html`, `003a.html`, `004.html`, `004a.html` (down from 60, 60, 68, 68, 1,895 and 1,895 differing pixels).
* **9/15 preserved truthfully as Chromium-shared fixture discrepancies**: `text-decoration-thickness-length-rounding-002.html` (ID 13; both Goose and Chromium 1259 round `2.7px` to `3px` on the exact same pixel rows against the `.tentative.html` `2px` reference), `text-emphasis-punctuation-3.html` (ID 14; 89 px `worstDelta=64` single-character `&` quarter-pixel bin boundary), and `text-emphasis-style-{002,007,008,010,012,016,021}.html` (IDs 21–27; 86 px `worstDelta=64` single-character `p` quarter-pixel bin boundary, 102 px on `010` without CJK fonts).
* Independent offline regression coverage on both hosts lives in [text-decoration-ruby-emphasis.mjs](../test/text-decoration-ruby-emphasis.mjs) and covers nested ruby stacking (five writing modes, four emphasis positions, opposite and alternating sides, three levels, empty and padded annotations, and relayout), `text-decoration-thickness` rounding (`0.3px`, `2.3px`, `2.7px`, `4px`), all 23 punctuation exceptions and 10 excluded punctuation characters, and all filled/open/string emphasis shapes.

### Merge check against `c08a5ff5`

On both Node and native, the same six ruby references changed from fail to
pass. No URL lost a pass. With DejaVu as the only system font family, the
decoration selection went from 372 to 378 passes out of 387. The workflow
requires 376 specific passes, including 136 of the 144 emphasis tests.

With local Noto CJK fonts available, the count went from 370 to 376.
Both builds missed `text-emphasis-style-property-003.html` and `004.html`
in that environment, so the per-URL gate still fails there. All 59 inset
tests passed in both environments. The separate [ruby selection](ruby-comparison.tsv)
kept the same 152 passes and 12 failures on both hosts with local fonts.

## What the reference pairs missed

* A missing sesame glyph could make both sides blank. The fallback now
  paints U+FE45 and U+FE46 in ordinary text, ruby and emphasis when no
  glyph is available. A supplied font still wins. The generic-serif
  fallback check belongs to Goose. Chromium can show two identical
  missing-glyph boxes or no marks in the system font. The pinned M+
  comparison exercises both real shapes in all three renderers.
* Textareas bypass ordinary inline layout. Their painter omitted marks
  and rows ignored the required leading in paint, scroll height and hit
  testing. The `line-height-001z` reference uses a normal block with ruby.
  The independent test uses the editor itself, checks the two ink layers
  and clicks the second row. With 20px text and line height 1, two marked
  lines need 60px of scroll height. At line height 1.5, over marks can
  share leading for 65px total while under marks need 70px.
* With automatic ruby overhang, a neighboring mark can occupy the
  space needed by the annotation. The annotation can use that space
  when the mark is on the opposite side. The [CSS Ruby rule](https://drafts.csswg.org/css-ruby-1/#ruby-overhang)
  leaves the amount to the browser. Both placement and measurement
  now account for that choice. In the M+ probe, the vertical box is
  92px for the same side and 90px for opposite sides in both modes.

The effective pitch of M+ in vertical writing differs from its
horizontal 16px advance. The ruby probe divides the measured inline
extent across four ideographs after comparing the entire box with
Chromium. A separate square-font test checks exact mark and annotation
masks in the three modes on both sides. Both Goose hosts must place
three 10px square marks and the complete 20 by 10px annotation. The
pinned shell omits the middle Ahem mark on the right in both vertical
modes, even with the annotation made transparent or the text changed
to ideographs. The test records the exact two remaining squares for
that shell only. The loaded Japanese comparison requires all four
marks on all sides.

## Reproduction

Use the pinned checkouts and the sandboxed Chromium shell from the
browser workflow. The two mandatory workflow steps are named
`Check layout fixes against pinned Chromium and fresh rendering` and
`Compare the full decoration selection with the recorded baseline`.
For the independent probes, set `WPT_SRC`, `KITESURF_SRC`, `KITESURF_TEST_DEPS`
and `CHROMIUM` as in that workflow and run the following commands.

```sh
KS_HOST= node test/playwright-features.mjs emphasisMarks pinnedEmphasisRuby combinedUprightEmphasisPixels
KS_HOST=out/ks-serve node test/playwright-features.mjs emphasisMarks pinnedEmphasisRuby combinedUprightEmphasisPixels
node test/playwright-features.mjs --chromium emphasisMarks pinnedEmphasisRuby
node test/emphasis.mjs examples/node_modules/playwright-core "$CHROMIUM"
```

For a three-browser WPT refresh, generate the same list and run the
unchanged runner with fresh output paths.

```sh
export ONCE=1 WORKERS=5 TIMEOUT=31000 VERIFY_MANIFEST=1
export TESTS="$PWD/out/emphasis-tests.json"
cut -f1 docs/text-decoration.tsv | tail -n+2 | jq -Rs 'split("\n")[:-1] | sort' >"$TESTS"
for host in node native chromium; do
  export KS_HOST= WPT_LOOPBACK_SITES=0
  args=()
  if [ "$host" = native ]; then export KS_HOST=out/ks-serve WPT_LOOPBACK_SITES=1; fi
  if [ "$host" = chromium ]; then args+=(--chromium); fi
  export RESULTS="$PWD/out/emphasis-$host.json" SUMMARY="$PWD/out/emphasis-$host-summary.json"
  rc=0
  node test/wpt-suite.mjs --list "${args[@]}" || rc=$?
  test "$rc" -le 1 || exit "$rc"
  jq -e '.coverage.ok and .manifest.ok and .total == 387 and .lostContext == 0 and .retries == 0' "$SUMMARY" || exit 1
  jq -r 'to_entries[] | select(.key | split("/")[-1] | startswith("text-emphasis-")) | select(.value.actual != "PASS") | [.key,.value.reason] | @tsv' "$RESULTS"
done
```

# Two offline WPT review cards

For #209, use the [pinned WPT manifest](wpt-shards.md) and an empty evidence
directory. This creates no results in the automated scorecard. The card targets
Surf `00ce33717742cb4fe12cd9cc8f0e3f27d1f5c375` on Node and native separately.

```sh
python3 -B -S tools/manual_wpt.py "$WPT_SRC" MANIFEST.json receipts
python3 -B -S tools/test-manual-wpt.py -v
```

The tool verifies the WPT checkout, manifest digest, Git blobs and fixture bytes.
The manifest assigns the test types even though neither filename has a type suffix.
The cards extract the exact instructions from each pinned paragraph.

| Case | What the reviewer must check | Local resources |
| --- | --- | --- |
| [color](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/css/CSS2/colors/color-applies-to-010.xht#L20) · visual | “Filler Text” is green **and** a green bullet is on its left. | Serve unchanged as `application/xhtml+xml`. Inline CSS only. |
| [local](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/css/css-backgrounds/background-attachment-local.html#L27) · manual | Start with the cat visible. Scroll the blue-bordered element and observe whether the cat scrolls out of view. | Serve as `text/html` with the relative [support/cat.png](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/css/css-backgrounds/support/cat.png) (98 × 99, `image/png`). |

Author, reviewer, help and doctype identifiers need no fetch. There is no
reference page, testharness script or external stylesheet. Use the existing
trusted-local route. If the required MIME type, image, display or interaction
is unavailable, record the blocker and leave the verdict empty.

## One directory per host and case

Use `node-color`, `node-local`, `native-color` and `native-local` under a fresh
root for each attempt. Retain the originals. Before execution, all four cards
start at **no-result** with a null verdict. The synthetic tests use only files
already in this repository and contribute no execution records.

1. Save `attempt.json` with the exact emitted `card`. For **blocked**, add only
   `"execution":"blocked"` and a nonempty `reason`. Otherwise record
   `"execution":"executed"`, actual `engineSha256`, `hostSha256`, observed
   `responses` keyed by final resource path (status, MIME, body SHA-256 and
   matching source blob as in `expectedResponses`), and `captures`.
2. Each capture is keyed by `view` for color or by `before` and `after` for local.
   Keep the corresponding full-viewport PNGs (`view.png`, etc.) and record
   `sha256`, `viewport` as [width, height] in CSS pixels at device scale 1,
   and `windowScroll` as [0, 0]. Keep the element in view. For local also
   record `target` as `#test-container` and measured `scrollTop` from zero
   to at least 99 CSS pixels at the same viewport. This provides room for the
   image to leave the box. The distance alone establishes no verdict.
3. Execution stays **manual-required** until a human checks each named condition.
   Save a separate `review.json` with `"kind":"human"`, a named `reviewer`,
   `attemptSha256` over the original JSON bytes, `observations` keyed by every
   card check (each has boolean `met` and a descriptive `note`), and an explicit
   `verdict` of `PASS` or `FAIL`. A missing initial cat blocks the trial.
   Preserve the emitted review digest with the receipt.

The `reviewer` field records an assertion of identity, even when its value
looks like a hash. No field authenticates the human reviewer. The attempt
and review digests bind the recorded bytes. They cannot establish who wrote
the review, which build ran or what the images show. Retain the original
build record and observations for independent review.

Screenshots, scroll events and similarity to Chromium cannot award a verdict.
Only an explicit, consistent human review of the visual or manual criteria
can supply one.

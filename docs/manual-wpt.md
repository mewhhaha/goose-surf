# Manual and visual WPT evidence

The [#209](https://github.com/mewhhaha/goose-surf/issues/209) inventory covers
**2,714 visual and 3,047 manual URLs**. Each URL has separate Node and native
records. The runner captures two pinned fixtures per host, and
[batches](#review-a-batch) of more. Only a human review can supply a verdict.
Neither the runner nor the inventory writes to the automated scorecard.

| Host | URLs | No result | Blocked | Manual required | Human reviews |
|---|---:|---:|---:|---:|---:|
| Node | 5,761 | 5,735 | 0 | 26 | 0 |
| Native | 5,761 | 5,735 | 0 | 26 | 0 |

Of the 26, 2 are the pilot and 24 are batch 1. Every attempt has
`"status": "manual-required"` and `"verdict": null`. There are no human
verdicts and no automated passes. The PNGs are full 800 × 600 viewports
at device scale 1.

In the [pilot attempts](manual-wpt-evidence/), the window stayed at [0, 0]. The blue-bordered box
moved from scrollTop 0 to 120 CSS pixels on both hosts.

| Host | XHTML color | Local background before | Local background after |
|---|---|---|---|
| Node | [View](manual-wpt-evidence/node-color/view.png) | [Before](manual-wpt-evidence/node-local/before.png) | [After](manual-wpt-evidence/node-local/after.png) |
| Native | [View](manual-wpt-evidence/native-color/view.png) | [Before](manual-wpt-evidence/native-local/before.png) | [After](manual-wpt-evidence/native-local/after.png) |

Screenshots and instructions derive from the pinned WPT fixtures. See the [WPT license](manual-wpt-LICENSE.md).

## Review a batch

A batch is a set of captured cards to decide in one sitting. Each card shows what the
test asks, the pictures, and one sentence to confirm for each thing to check. The
decision is yours: nothing in this repository can make it for you, and a card that
nobody decided stays pending.

| Batch | Visual | Manual | Cards | Attempts | Decided |
|---|---:|---:|---:|---|---:|
| `batch-1` | 12 | 12 | [24 cards](manual-wpt-batch-1.md) | [Node and native](manual-wpt-batch-1/) | 0 |

To review, you need a checkout and Python, and no build:

```sh
python3 -B -S tools/review-manual-wpt.py docs/manual-wpt-batch-1
```

1. Open the address that it prints, and type your name at the top. It is published with
   each decision.
2. For each card, compare the pictures with each sentence and answer **Yes** or **No**.
   For a No, say what you see instead.
3. Press **Record PASS** or **Record FAIL**. PASS needs Yes for every sentence. The card
   then closes and the next one shows.
4. Leave a card that you can't judge from its pictures. It stays pending.
5. Press Ctrl+C in the terminal when you are done, and commit the new `review.json` files.

The decision is saved as `review.json` next to the attempt, with the SHA-256 of
`attempt.json`, which has the SHA-256 of each picture. When Node and native gave exactly
the same pictures, one decision is saved for both hosts. If they differ, each host has its
own card. The note for a Yes only says that you confirmed the sentence. To change a
decision, delete its `review.json` files and review the card again. The page is served to
this computer only.

Then check the decisions. This needs `$WPT_SRC` and the manifest as
[below](#reproduce-the-pilot), but not the build that made the pictures:

```sh
python3 -B -S tools/manual_wpt.py "$WPT_SRC" out/MANIFEST.json docs/manual-wpt-batch-1 \
  --batch batch-1 --archived --summary >out/batch-1-summary.json
jq .totals out/batch-1-summary.json
```

`--archived` takes the source and build from the attempts. Without it, the attempts must
be from the selected checkout and its build.

### Capture or add a batch

[`manual-wpt-batches.json`](../tools/manual-wpt-batches.json) has the cards of each batch:
the URL, the local resources that it loads, and the `checks`. A manual card also has its
`target` and, for each picture, the input before it: `hover`, `press`, `release`, `wheel` or
`key`. The runner sends that input through the browser's own input route and never with a
script in the page. Each picture is recorded with the state of the target (hovered,
active, focused, scroll position), and an attempt where the input changed nothing is
refused. Choose tests whose first paragraph says what a picture can show. Tests that need
sound, motion, a printer, or another device can't be decided from these cards.

Batch 1 was captured with these commands, after the same preparation as the pilot. The
checkout has to stay clean until both hosts are done, so the pictures go to `out/` first:

```sh
KS_HOST= node tools/run-manual-wpt.mjs out/MANIFEST.json out/batch-1 batch-1
KS_HOST=out/ks-serve node tools/run-manual-wpt.mjs out/MANIFEST.json out/batch-1 batch-1
cp -r out/batch-1 docs/manual-wpt-batch-1
python3 -B -S tools/review-manual-wpt.py docs/manual-wpt-batch-1 --sheet docs/manual-wpt-batch-1.md
```

They ran once per host at
[`8517a4a1`](https://github.com/mewhhaha/goose-surf/commit/8517a4a13e01f9316743c00163364f40a34728fc)
(tree `8a0c3c0c62342408240fd87302ae19ac503c9097`), and every input reached its target. All
74 pictures take 0.8 MB, and each is the same file on both hosts. The engine was
`1fe3b47c9f1dbb217a3a93f8312350a1c43163ba9dbb9130a12a5c81f191d7e2`, the Node entry
`d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081` and the native host
`dda74e3d7cc3882d26a67f43b7b9d9d9ba381735840f32889128cc254043f695`.
[`test-review-manual-wpt.py`](../tools/test-review-manual-wpt.py) checks the review page with
made-up cards and answers.

## Reproduce the pilot

Use a clean Surf checkout, the test dependencies described in the
[roadmap](../ROADMAP.md#animation-checks) and a full WPT checkout at
`ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Keep the manifest and new
receipt root under ignored `out/` or outside the source tree. Set
`KITESURF_TEST_DEPS` to the directory containing the Playwright
`node_modules`. Run from the Surf root.

```sh
export WPT_SRC="$PWD/out/wpt"
export KITESURF_TEST_DEPS="${KITESURF_TEST_DEPS:-$PWD/examples}"
here=$PWD
# Generate once if the pinned manifest is absent.
(cd "$WPT_SRC" && python3 wpt manifest --no-download -p "$here/out/MANIFEST.json" \
  --tests-root "$PWD" --cache-root "$here/out/manifest-cache")
sha256sum out/MANIFEST.json
bash build.sh --browser
node --check tools/run-manual-wpt.mjs
python3 -B -S tools/test-manual-wpt.py -v

# Use a fresh root for each run. Planning needs no browser or build.
python3 -B -S tools/manual_wpt.py "$WPT_SRC" out/MANIFEST.json out/manual-pilot
KS_HOST= node tools/run-manual-wpt.mjs out/MANIFEST.json out/manual-pilot
KS_HOST=out/ks-serve node tools/run-manual-wpt.mjs out/MANIFEST.json out/manual-pilot
python3 -B -S tools/manual_wpt.py "$WPT_SRC" out/MANIFEST.json out/manual-pilot >out/manual-pilot-audit.json
python3 -B -S tools/manual_wpt.py "$WPT_SRC" out/MANIFEST.json out/manual-pilot --summary >out/manual-pilot-summary.json
jq '{total,denominators,totals,kinds}' out/manual-pilot-summary.json
```

The runner validates cards before starting the host. It binds an ephemeral
HTTP server to 127.0.0.1, sets `KS_FIXTURE_ORIGINS` to that exact origin and
allows only the card's resource URLs in Playwright. The server serves only
the three pinned GET paths. Responses must match the browser-observed
status, MIME, SHA-256 and Git blob ID. The runner checks document MIME,
scale, dimensions, scroll and box visibility. A failed capture records
a blocker and exits unsuccessfully. A preflight failure stops before
execution. Existing attempts are never overwritten.

The default command emits four cards with any audited results. With
`--summary` it emits `wpt`, `manifestSha256`, `surf`, `total`, `denominators`,
`totals`, `kinds` and sorted `rows`. Each row includes the exact `url`,
`source`, manifest `kind` and `hosts.node` and `hosts.native` records.
Each host has a state of `no-result`, `blocked`, `manual-required` or
`reviewed`. Only reviewed records contribute to `humanVerdicts.PASS` or
`humanVerdicts.FAIL`. Without `--batch`, the two defined cards per host are the only
auditable cases. Every other URL remains `no-result`. Unknown
directories, inconsistent producer records and ambiguous JSON keys stop
the audit.

## Review criteria

Each card binds its intended Surf source to the selected checkout’s current
HEAD commit and tree in `surf.gitCommit` and `surf.gitTree`. These fields
identify the plan before any browser runs. Use that same clean revision
to audit the attempt. A new commit requires fresh cards even if its tree
is unchanged. Staged, modified and non-ignored untracked files block planning.

The tool separately verifies the WPT checkout, manifest digest, Git blobs and fixture bytes.
The manifest assigns the test types even though neither filename has a type suffix.
The cards extract the exact instructions from each pinned paragraph, normalizing whitespace.

| Case | What the reviewer must check | Local resources |
| --- | --- | --- |
| [color](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/css/CSS2/colors/color-applies-to-010.xht#L20) · visual | Test passes if the "Filler Text" below is green and if there is a green marker bullet on its left-hand side. | Serve unchanged as `application/xhtml+xml`. Inline CSS only. |
| [local](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/css/css-backgrounds/background-attachment-local.html#L27) · manual | Test passes if the image of the cat scrolls out of view when the blue-bordered containing block is scrolled. | Serve as `text/html` with the relative [support/cat.png](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/css/css-backgrounds/support/cat.png) (98 × 99, `image/png`). |

Author, reviewer, help and doctype identifiers need no fetch. There is no
reference page, testharness script or external stylesheet. Use the existing
trusted-local route. If the required MIME type, image, display or interaction
is unavailable, record the blocker and leave the verdict empty.

## One directory per host and case

Use `node-color`, `node-local`, `native-color` and `native-local` under a fresh
root for each attempt. For a batch, the tools do all of this. Retain the originals. Before execution, all four cards
start at **no-result** with a null verdict. The synthetic tests use only files
already in this repository and contribute no execution records.

1. Save `attempt.json` with the exact emitted `card`. For **blocked**, add only
   `"execution":"blocked"` and a nonempty `reason`. Otherwise record
   `"execution":"executed"`, `"status":"manual-required"`, `"verdict":null`,
   the `producer` build record, observed `responses`
   keyed by final resource path (status, MIME, body SHA-256 and matching
   source blob as in `expectedResponses`), and `captures`.

   Older execution records may omit both status and verdict. The original
   attempt stays unchanged after review. The audit derives the current state.

   Retain the build artifacts with the source checkout. For an executed
   attempt the validator compares `producer.gitCommit`, `gitTree` and
   `hostMode` against the selected source and host. It recomputes
   `ksEngineSha256` from `out/ks-engine` and `hostSha256` from
   `host/ks-serve.mjs` for Node or `out/ks-serve` for native. Include
   `ksEngineLibrarySha256` when `out/engine.so` exists. Planning and blocked
   records require no build artifacts.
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

A matching producer record shows that the supplied files match the recorded
digests. Git ignores build outputs, so the check cannot prove that those
files came from HEAD or executed in a browser. Retain the build log and
original observations for independent review.

The `reviewer` field records an assertion of identity, even when its value
looks like a hash. No field authenticates the human reviewer. The attempt
and review digests bind the recorded bytes. They cannot establish who wrote
the review or what the images show.

Screenshots, scroll events and similarity to Chromium cannot award a verdict.
Only an explicit, consistent human review of the visual or manual criteria
can supply one.

## Audit the published evidence

The evidence commit follows the producer commit because each card embeds
the commit it ran on. For the archived attempts, point `--surf` at a clean
checkout of `3a6fc343dcdcb39cc084de1e0094431545646ce7`, tree
`d66abf30c86e58dbd9e6f7babdea089322329a79`, with the matching build files.
For example, create a separate producer checkout and build it with the
original toolchain, or restore the matching artifacts to its `out/`
directory. The validator rejects different binary hashes.

```sh
git worktree add --detach out/manual-producer 3a6fc343dcdcb39cc084de1e0094431545646ce7
(cd out/manual-producer && bash build.sh --browser)
```

Keep the published receipts intact. For a human review, copy the receipt
directory to a new location and add the review there. The
[review page](#review-a-batch) works on such a copy too.

```sh
python3 -B -S tools/manual_wpt.py "$WPT_SRC" out/MANIFEST.json docs/manual-wpt-evidence \
  --surf out/manual-producer --summary >out/archived-summary.json
sha256sum out/archived-summary.json docs/manual-wpt-evidence/*/*
```

Rebuilding on another platform or changing the producer may change the
hashes. Capture fresh attempts in that case. These SHA-256 values describe
the recorded Linux build. The two hosts emitted identical PNG bytes for
each corresponding view.

| Input or output | SHA-256 |
|---|---|
| WPT v9 manifest | `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4` |
| Engine | `6e3dca3e3cb0256e3483b1e07f4432b05ee285434ddf2fbed591f4fd0ff2af31` |
| Node entry | `60045f27ee214e6509921345db255109efd65cde2e88c15d6eefbea9a24804e9` |
| Native host | `5c0197147d54fa79e0e00d86c8d3b86f15a45de47949adedba2184b1d1a23fdd` |
| [Node color attempt](manual-wpt-evidence/node-color/attempt.json) | `78cd6162d0a65cc06368803a9c666c5fdd785ad5a4c1f6e8df39b0ce68c8e5e6` |
| [Node local attempt](manual-wpt-evidence/node-local/attempt.json) | `8abe787b75e90e89451e7cbb1f3bb438cfc70713955dad5fd9177a2fb716150a` |
| [Native color attempt](manual-wpt-evidence/native-color/attempt.json) | `955d18399e695f8eee2ea5771b06976dd402c23dca343461eb51f74226008693` |
| [Native local attempt](manual-wpt-evidence/native-local/attempt.json) | `426b164104e3ba0ca6e83df94a003cedbf8f9e9f622f6c3f2fb09e541c22ed4c` |
| view.png | `4f4c5a2cdf1bd3c69b242b3e733d3bcf3332aa657e7518e34d0c211e0d0bbaa7` |
| before.png | `b71b41d1cf44e3935c2bec62a4b0346602a18fba4dc868db69e7ab0667df92be` |
| after.png | `df9226a118b9862e264566b4d838b1dc1811dafa66dc45475a688948d7d0a0f1` |
| Full summary | `5779850d9d6192e97400c2888c115db8d6088b2ceb9feaec7092857bd35ee51f` |

# Scene replay measurements for #92

[Run 50674340956](https://github.com/mewhhaha/goose-surf/actions/runs/50674340956)
built the unchanged browser and player from
`46a4482526174afeaf45aa19ba489dcb5365e8e0`. The [measurement workflow](https://github.com/mewhhaha/goose-surf/blob/2ac2f3195cd6bda7ff8416eb9b0b8954d5dd65a5/.github/workflows/measure-scene-92.yml)
checked the source diff and ran both hosts in sequence. The [Node](node.json)
and [native](native.json) records include individual frame counts, byte sizes,
pixel digests, process measurements and five timed replay rounds. This branch
proposes no wire or production change.

## What the fixture shows

The current recorder sent full images on all ten scrolls. The existing
Goose player can shift a retained surface vertically and blit a strip
with operation 17. In a separate pass the harness requested just the
exposed strip with the existing clip option, then supplied the shift
and destination locally to that player. This reduced the two base64
fields by **94.3%** on this fixture. All ten retained overlaps matched
exactly on both hosts. The recorder already sent partial images on
all 59 text updates after the first edit, saving **96.2%** against
forcing full images.

The [harness](../../tools/measure-scene-92.mjs) uses the existing 500-row,
1280 × 720 scene fixture and 60 edits from `tools/bench-browser.mjs`.
The ten changes in scroll position cover 1, 8, 24, 48 and 96 pixels
in both directions. Initial frames are excluded from the update table.
Both hosts reported identical byte counts and pixel digests.

| Updates | Resource batch bytes | Scene bytes | Base64 bytes | Goose replay ms, Node / native inputs | Reference replay ms, Node / native inputs |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10 scrolls, current full images | 738,923 | 1,120 | 986,772 | 5.44 / 5.40 | 4.51 / 4.59 |
| 10 scrolls, offline strip replay | 41,087 | 1,120 | 56,312 | 1.61 / 2.03 | Outside shared operations |
| 59 text updates, current bands | 185,935 | 6,608 | 256,884 | 0.49 / 0.47 | 1.01 / 1.00 |
| 59 text updates, forced full | 5,037,163 | 6,608 | 6,725,264 | 4.83 / 4.83 | 4.62 / 4.57 |

The initial scroll image added 96,536 base64 bytes and the first edited
image added 97,272. Sizes count only the scene and resource fields.
The player receives 28 local argument bytes for operation 17 versus 8
for operation 15. No proposed stream header, transport framing or
acknowledgment cost is included. The strip figure assumes known, valid
overlap. A production sender would still have to prove eligibility and
account for that cost.

A fresh screenshot after every step in a separate serial pass preserves
the recorder's base ticket during capture. Each replay was compared
byte-for-byte with the screenshot RGB expanded to opaque RGBA, including
dimensions. The fixture has an opaque background. Each host passed 852
Goose and 786 Kitesurf replay comparisons across one warmup and five
timed passes, including the initial frames. The original `sceneStream`
control also passed on both hosts. Only operations 1, 15 and 16 were
used with the reference player. Its ABI 4, wire 18 assets came from the
image pinned in [the original measurements](../scene-capture.json),
`ghcr.io/cloudflare/kitesurf@sha256:a2933d7a4f7491203095d300c3dc4b7dff59fda7976df443aed0afc54381e503`.

Replay time is the median of the five round medians per update in a Node
client. It includes resource insertion, Wasm execution and copying the
raw result. It excludes recording, transport, base64 decoding, screenshot
capture and comparison. Median recorder round trips for Node / native
were 1.96 / 4.48 ms for current scrolls, 1.17 / 1.10 ms for the clip
requests, 1.06 / 1.15 ms for text bands and 1.32 / 4.76 ms for forced
full text. These are single-run measurements on an Ubuntu Actions host.

## Memory and installed size

The installed Goose Wasm file was 67,349 bytes and Kitesurf's was
2,374,497 bytes. Goose linear memory started and ended at 128 MiB.
Kitesurf grew from 1.31 MiB to 76.06 MiB for scrolls, 40.44 MiB for
text bands and 86.75 MiB for forced full text. These are linear memory
capacities. Resident player memory was not measured separately.

| Highest sampled browser process tree PSS during updates, KiB | Node | Native |
| --- | ---: | ---: |
| Scroll full | 68,629 | 28,175 |
| Scroll strip capture | 69,352 | 27,283 |
| Text bands | 75,433 | 27,551 |
| Text forced full | 76,501 | 29,903 |

PSS samples cover the browser tree only. A single serial run does not
establish a memory improvement.

## Proposed review boundary

1. Keep image replay as the default for ABI 4 and wire version 18.
   Require explicit client opt-in and a separately versioned agreement
   for vertical strips. The current player manifest's `scrollDeltas`
   flag alone cannot establish receiver support. Negotiate glyph,
   vector and terminal-specific formats independently. Use image replay
   when a required format or resource is unavailable.
2. Initially restrict eligibility to an acknowledged retained base in
   the same session and document generation, unchanged dimensions,
   horizontal position, clip, scale and background, and an integral
   vertical displacement of 1–96 pixels smaller than the viewport.
   Require exact agreement for the retained rows. Reject changed
   overlap, including fixed content or edits, and fall back when the
   complete encoded delta would not be smaller than a full frame.
3. For positive displacement expose the bottom rows. For negative
   displacement expose the top rows. Require the matching sequence
   and strip resource before applying the update. Test a cache hit,
   an evicted strip and re-fetch, a missing base and a negative
   acknowledgment followed by a complete frame.
4. Preserve one outstanding frame. Verify that stale or duplicate
   acknowledgments cannot release credit. For a lost acknowledgment,
   require explicit resynchronization with a fresh generation and full
   frame before continuing. Exercise navigation with work in flight,
   detach, reconnect and late acknowledgments. Discard old resources
   and retained bases at the generation boundary.

These are proposed extension tests. The existing control exercises
resource lookup, stale and negative acknowledgments, base loss,
navigation and detach with current image frames. The offline strip
measurement does not demonstrate streaming recovery or richer output.

# Leads

Measured on a 4-core cloud machine at `78bbfb1`. Sizes are bytes a repeat that remain after a forced
collection, over 20,000 repeats unless noted. "Both builds" means the unmodified `out/ks-serve` shows it too.
Reproduce with `node tools/perf/memory/mem.mjs case:NAME --iters 2000 --samples 10`. The code is one line each in `cases.html`.
Chromium levelled off in each leak that says so (12,000 repeats).

## Never freed

1. **Replaced attribute values** (`attribute`). `m.setAttribute('data-x', <1000 characters>)`: +2035 B, 41 MiB of strings after
   20,000 repeats. Both builds, Chromium level. Also `shortAttribute` +52 B and `className` +42 B. Likely cause:
   `text_escape` (`src/es_core.goose:2510`, called from `src/ks_web.goose:1465`) clears `managed` for good, and `gc_text` only visits managed strings.
2. **`input.value`** (`inputValue`). +2042 B for 1000 characters. Both builds, Chromium level. Probably the same cause.
3. **The HTML given to `innerHTML`** (`innerHTML`, `innerHTMLrows`). +2820 B for 1 KB of text and +4338 B for 30 rows (89 MiB of strings after 20,000).
   Both builds, Chromium level. The newest strings without an owner are the HTML itself. This corrects the known lead: it is not
   freed when the script ends either.
4. **Elements with a shadow root** (`customElement`). Adding and removing one leaves 3 detached nodes: +476 B of nodes, about 600 B of
   process memory. Both builds, Chromium level. `gc_dom` skips every node with a shadow root, even an unreachable one
   (`nd_shadow(es, i) >= 0` in the `continue` at `src/es_gc.goose:2088`).
5. **One node for each `innerHTML` and each `replaceChildren`** (`innerHTML`, `app.html`). +80 B, one detached node. Both builds for `innerHTML`.
   It is the document fragment (seen with `--why`, made by `innerHTML` and `replaceChildren`): `gc_dom` only frees elements, text, documents and doctypes, so fragments and comments stay.
6. **Regular expressions** (`regexp`). `new RegExp('a' + i)`: +413 B of `re_code` and `re_progs`, 10 MiB of code in all after 20,000.
   +450 B of process memory in both builds. Chromium level. I found nothing that removes a compiled program.
7. **String places** (`app.html`, `canvas`, `shortText`). Freed strings leave places that are not reused: `app.html` +117 places a click (3.5 KB),
   still rising after 1200 clicks. It varies: a 240-click run gave +633 B. Chromium level after 320. Reproduce with `mem.mjs tools/perf/memory/app.html --click '#next' --iters 100 --seconds 80`. Likely cause: only `manage_result`
   takes a free place, native strings always append, and `gc_cut_strs` needs a free tail of 4096.
   `canvas` is a bit different: +174 B, 5 *collectable* strings a repeat that aren't collected. Cause unknown.
8. **Smaller.** Not compared at this length with Chromium, which was level at 2400 repeats:
   - `churnNodes`: +24 B, one attribute record for each removed element with a class. Cause unknown. `attr_new` does look at the free list.
   - `history`: `replaceState` +195 B, the old URLs stay. `image`: about 800 B (2400 repeats) for each new SVG data URL.
   - `animation`: +97 B, two strings. `propertyNames` +56 B, `symbol` +52 B: names and symbols are permanent.
   - `inlineStyle`: +57 B, `iframe`: +93 B for each frame added and removed (2400 repeats).

## Pauses

9. **Garbage collection takes 60% of the time when a page makes many small objects** (`churnObjects`, 2400 repeats of 2000 short-lived objects). 127 collections in 0.50 s,
   300 ms paused, median 2.3 ms. The whole batch takes about 520 ms, against 140 ms in Chromium. Every one starts at the slot limit
   (`gc_next`) and frees just 1.9 of 9.6 MiB. An empty page already has 9.6 MiB with its built-ins, and tracing plus sweeping that costs about
   2 ms each time. Candidates: a larger allowance (`gc_budget`), or not tracing the built-ins each time.
10. **Buffers** (`buffer`, one 100 KB `Uint8Array` a repeat). 48 collections in 0.30 s, 42% paused. The limit is 4 MiB (`gc_byte_next`). A quarter of the
    pause is returning memory to the system (`trim`), which the next buffers ask for again.
11. **Frames** (`iframe`). 800 collections for 2400 small frames, 26% of the time, each freeing 196 KiB of 5.9 MiB (`gc_frames_due`).
    Goose Surf is still faster than Chromium here: 2.7 against 6.7 ms a frame.
12. **`innerHTMLrows`**: median pause 22 ms, longest 41 ms, 29% of the time over 20,000 repeats. At 2400 repeats the median is 11 ms. It rises with the text of lead 3.

## Until the script ends

13. **`title`** in one script of 20,000 repeats peaks at +62 MiB, against 28 MiB when split up. All of it is freed later, and only two collections
    run inside the script. The least allowance is 32 MiB (`TASK_SLACK`). Chromium peaked at 425 MiB (12,000 repeats), so this is a low priority.
14. **`animation`** peaks at +158 MiB in one task against 17 MiB when split up. `storage` peaks at 60 MiB against 11 MiB.
    Not compared with Chromium at this length.

## Noticed, unconfirmed

- The collector counts an object as 85 bytes (`gc_slot_bytes`, `heap_slots`), but the record has 90. Budgets and `getMemoryStats` are about 6% low for objects.
- The host process went from 1.5 to 39 MiB during 1200 clicks. In 240 clicks on another page it held a steady 3.9 MiB after a forced collection while its process
  went to 43 MiB, so that is its collection allowance (19 MiB) and capacity that it didn't give back (27 MiB), not a leak.
- Removed frames of another site (`otherSite`): 5 of 5 windows stayed after closing, 4 objects and under 1 KB each, held by a map in the browser's own code.
- The first forced collection makes the page process larger (3.6 to 7.4 MiB on an empty page). Probably the collector writes to pages that
  were shared with the process it was forked from.

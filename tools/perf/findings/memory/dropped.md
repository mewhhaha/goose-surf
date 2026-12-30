# Dropped

Ordinary build at `25bc5f1`, next to `/opt/pw-browsers/chromium`. Lead numbers are those of `tools/perf/memory/leads.md`.

- **Lead 1, attribute values.** `data-*` is fixed in `bfw/upstream-attributes`. The short values of other names are small (42 to 52 B each in round 1). Pictures set as a data URL grow by 20 KB each, less than in Chromium (116 KB).
- **Lead 8, `churnNodes`.** Levels off after 15,000 repeats.
- **Lead 8, `history`, `inlineStyle`, `image`.** Real, but 210, 75 and 850 B a repeat. A page needs more than 100,000 of them before anyone notices.
- **Lead 8, `propertyNames`, `symbol`, `animation`.** Not measured again. About 50 to 100 B a repeat.
- **Lead 7, `canvas`.** Real but small (5 strings, 176 B). 300 canvases of 400x300 went from 28 to 30 MiB.
- **Lead 9, collection takes 60% of the time with many small objects.** Not in the ordinary build. When 600 batches of 2,000 objects are split by timers it collects 135 times in 476 ms. A larger allowance halved the collections and saved 14%. Split by messages it collects 10 times and takes as long. Chromium needs about a tenth of the time, but that is the speed of the script, not the collector.
- **Lead 10, buffers.** An allowance of 16 instead of 4 MiB saved 15% (544 to 459 ms for 3,000 buffers of 200 KB). A small one-line change, below the ten.
- **Lead 11, collections for frames.** A frame costs 7 ms here and 16 to 18 ms in Chromium. What stays of it is `parsed-text-kept`.
- **Lead 12, `innerHTMLrows`.** Part of `collection-walks-all-text`.
- **Leads 13 and 14, peaks in one task.** `title`, `storage` and `animation` not measured again. Realistic long tasks (`life.mjs task`) peak at 85 to 248 MiB: lower than Chromium for a table of 20,000 rows and for pixels, higher for 300,000 lines of text (191 against 140) and copied arrays (85 against 53).
- **Removed frames of other sites.** The frame's process ends. What stays is 649 B a frame, and 200 of them don't show.
- **Style sheets of removed frames.** They add 2 KB a frame, but `discard_author_sheets` empties them at a limit.
- **Collector counts an object as 85 instead of 90 bytes.** True, but it only shifts limits by 6%.
- **Crawling hundreds of pages.** In one tab, in new tabs or in new contexts: no growth in the old version after 1,600 pages in one tab and 1,600 tabs. The new version does grow, see `host-allowance`. Contexts were only run 150 times.
- **Protocol use for hours.** 10,000 evaluate calls and 60,000 console messages: the host does not grow. The page grows by about 0.25 KB a console message, not followed.
- **Memory after closing.** 40 tabs give back all but 15 MiB in the host. A page with 10,000 rows gives back 73 of 85 MiB when it goes to `about:blank`.

# On the new version (`6a32e8e`)

No finding is gone. Dropped with the JIT:

- **Joined strings in compiled code** (part of `string-places`). It asked for free places only for one string at a time. The rest of `string-places` is still there.

The leads above were not measured again on the new version, except crawling.

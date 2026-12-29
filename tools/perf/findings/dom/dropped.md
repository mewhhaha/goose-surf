# Leads that did not hold up, or are too small for the list

Goose first, Chromium second.

## No problem

- page.content() with 200 rows: 3.6 / 2.3 ms.
- evaluate that returns a 1 MB string: 15 / 16 ms. Text of all cells through $$eval: 10.5 / 5.7 ms.
- Observers piling up records ("append and remove, observed"): dominated by the records, in both browsers.
- Reading getters twice as slow in an isolated world: seen in one run, not in the next.
- Styling with :first-child and :nth-child below 1000 parents: at par or faster.

## True, but DOM methods are not the cause

- `aria` and `trace-snapshots` (leads of other areas): the native members take ariaSnapshot from 560 to 480 ms and three traced clicks from 573 to 497 ms. The rest is Playwright's own script being interpreted (run_loop 24% and jit_exec 9% self), the Proxy behind each NodeList (14%) and garbage collection (7%).
- axe.run over 200 rows: 6.0 s / 0.35 s. Native members save 5%. Its colour contrast rule (4.8 s) and target size rule (2.3 s) are mostly axe's own loops, and garbage collection is about 16%.
- evaluate that returns 5,000 objects: 307 / 116 ms. Playwright's serializer is interpreted; no DOM is involved.
- Testing Library getByRole over 200 rows: 138 / 3.1 ms, unchanged by the native members. It builds a list of selectors and asks for computed styles for each element. DOMPurify 133 / 7.3 and rrweb-snapshot 158 / 8.6 did not gain either.
- React and Vue, 300 rows on a clean page: 66 / 2.8 and 54 / 2.2 ms, 53 and 51 in the throwaway build. Nearly all of it is the framework being interpreted.

## True and confirmed, but rare or small

Sizes n = 100, 200, 400 unless said otherwise, see `repro.mjs lists`.

- Adding and removing n listeners on one target is quadratic: 5.1, 17.8, 64 ms / 0.1, 0.3, 0.7. addListener and removeEventListener (src/web/1-core.js) search the list with an interpreted function for each element. A plain loop, or a Map from the callback to its entry, would do.
- Range.deleteContents over n children is quadratic: 5.0, 16.9, 60 ms / 0.1. `contained` (src/web/3-html.js:959) works out the index of each child by counting. Going from the first to the last child in the range needs no index.
- n MutationObservers on elements of their own are quadratic to register: 8, 30, 115 ms / 0.2, 0.2, 0.4. syncMoSummary goes through all of them for each observe(). It can add only the new one, and go through all only when one leaves.
- Alpine stays slow in the throwaway build, 60 us for each element built against 1.0. Not explained: every single operation was below 1 us there. A remove() with an observer in the same task is a likely part.

## Not looked at

- Puppeteer on its own (it calls the same methods), user-event beyond click and type, TreeWalker (766 ns a step against 23) and template cloning beyond one number each.
- Workers, XML documents and SVG trees. The design only says that they must take the way of today.

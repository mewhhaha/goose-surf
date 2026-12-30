# Looked at and left out

Leads that did not hold up:

- native 8, `b ~ p` walks all earlier siblings: true, but restyling 2,000 rows after a change takes 26 ms and Chromium 17 (`later-siblings`). Only `querySelectorAll` without a match is far apart.
- native 11, layout after each change: not a problem of its own. It is `small-change-full-layout`.
- render 2, "a longhand is missing from `is_paint_only_prop`": the symptom is real (`paint-only-shorthands`), this cause is not. The kept text of the shorthand is what differs.

Real, but smaller than the twelve in `findings.json`:

- `hyphens: auto` matches the hyphenation patterns again for every word in every layout (`hyphen_weights`, `src/ks_hyphen.goose:53`). It has half of the layout time of a justified article, but 200 paragraphs take 9.9 ms against 2.6 to 3.9 without hyphens, and Chromium takes 7.9.
- One class change on a page with 1,200 rows and a dozen `:has()`, `:nth-child()`, `:is()` and `~` rules takes about 43 ms, most of it selector matching. The two selector findings remove about 10. The rest was not traced to single rules.

Checked and fine, close to Chromium or faster:

- Parsing plain sheets, up to 8,000 rules. The full Tailwind 2 build (2.9 MB) loads in 259 ms against 95; self time is spread out over scanning, names and selectors.
- One style element per rule, and one text node per rule (`style-elements`, `style-text-nodes`).
- Container queries that flip on 400 boxes (`container-flip`), a 1,000-row table, multi-column text, 16 levels of nested flex and grid, resizing pages without transitions.

On the new version (6a32e8e, no C and no JIT):

- Nothing in `findings.json` is gone and none of it was a JIT problem. The files are the same; line numbers are those of the new version. The experiments ran on the old version only.
- Everything is slower there: layout and selectors about 1.3 to 1.8 times, script 2 to 6 times. That is why `theme-transitions` moved up.
- Parsing plain sheets is unchanged: 8,000 rules take 17 to 21 ms.
- `b ~ p` takes 38 ms with 2,000 rows (Chromium 17), one text node per rule 137 to 153 ms with 800 (Chromium 313), `hyphens: auto` 21 ms (7.3 without), container queries 18 ms. Still left out.

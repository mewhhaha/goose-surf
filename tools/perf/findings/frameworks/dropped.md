# Leads that did not hold up

- A click on a checkbox is 147 times slower than in Chromium: no. In the apps a click takes 7 to 40 ms against 4 to 9 with Radix, Solid, Preact, Svelte, htmx and the form library. It is slow where the library makes the page restyle (Ant Design 1267 / 59 ms, AG Grid 139 / 12, Vue 225 / 15), and the checkbox has no part in that. Alone (`checkbox-click`) it is 0.34 against 0.01 ms, the same with 250 and 1000 boxes.
- Toggling a radio group grows faster than its size: no. 1.1, 1.8 and 3.0 ms per click for 250, 500 and 1000 buttons in one group (`radio-click`), 1.2, 1.9 and 3.5 with `required` and an `:invalid` rule (`radio-required`). That is less than the size, and groups are small.
- Framework functions stay interpreted because of the 255 variables that compiled code can address (src/es_jit.goose:478): true, and it is the reason for 62 to 69% of the functions that the compiler refuses in MUI, Vue and AG Grid, since a bundle puts thousands of variables into one scope. But lifting the limit gains nothing: MUI 5289 to 5395 ms, AG Grid 7995 to 8286, Vue 11042 to 11642 (one run each). A small loop with calls is no faster compiled than interpreted either.
- `font-family: var(--x)` keeps a change from only being painted, because string ids are compared (src/ks_css.goose:6464): not shown in a small case. In Ant Design it adds a little on top of frameworks-first-letter-layout, 5241 to 5078 ms over three steps, near the noise.
- More than 128 changed elements make the paint-only way give up (src/ks_css.goose:7233, seen in Vue and Svelte): seen in the counts, its cost was not measured.
- A rule with `:invalid` or `:valid` makes a new `type` on a field restyle the page (src/ks_dom.goose:728, eight times while typing in AG Grid's filter): real, but 0.37 ms with 2000 rows, and at most a tenth of that step in AG Grid.
- The three style findings of Ant Design help other libraries: no. Vue, AG Grid and Shoelace take as long with those changes as without (one run each).
- The Angular app needs 600 ms for a checkbox: my own page had no doctype. With one it is 104 ms. Quirks mode is that much slower there.

# Findings of the first run (tools/perf/findings/apps), run again

- Fixed and no longer felt: `adopted` (534 to 51 ms at 400), `flip` (630 to 75), `computedTwoTransitions`, `offsetTopDeep` (8 ms), `shadowAdd` (133 to 29). Shoelace pages no longer run out of memory at 60 items.
- Better: `insertRule` (339 to 112).
- Still open and felt: `cancelAnimations` (697 ms at 400, see frameworks-animation-cancel) and `textInFlex` (99 ms at 1000). Whole-page layouts are 5 to 10 ms each in these apps, 3 to 15 of them in a step.
- Still open, not a large share of any step here: `styleWrites` (112 ms at 1000), `observed` (66 ms at 4000, 20 without the observer).

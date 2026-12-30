# Leads that did not hold up

First layout of large pages, ordinary build against Chromium, in ms at the largest size tried (three runs):

- Long article (2,000 paragraphs): 60 against 90.
- Tables: 3,000 rows of 8 cells 120 against 220, with `table-layout: fixed` 110 against 225.
- Deep nesting: flexboxes 46 against 53, grids 7.7 against 17, subgrid 7.2 against 12. The memory of tried sizes (`lay_memos`) does its work.
- Multi-column text: 7.1 against 17. Right-to-left text: 49 against 50. Code in `pre`: 24 against 41. One paragraph of 8,000 words: 4.9 against 7.6. Floats: 11 against 8, with text around them 33 against 29. 4,000 absolute boxes: 45 against 32.
- Container queries, 400 containers: 37 against 20; nested: 1.8 against 2.5.
- Style sheets with 200 variables used everywhere: 64 against 45; a new value for one of them that changes sizes: 64 against 38. No single place to blame.
- Resizing the window: an article of 2,000 paragraphs 45 against 57, a chat 32 against 22, a table 71 against 95. All of it has to be laid out again there.
- Virtual list (`@tanstack/virtual-core`, 10,000 rows) and scrolling it: 16 against 16, most of it waiting for the frame.
- Editor (CodeMirror 6, 2,000 lines, one letter typed): 30 against 3.2. Script time; layout is 3% of it. Belongs to the interpreter.
- Setting a theme class that changes colours only: 63 against 30. Style pass, spread out.

Slower than Chromium, but not one small thing:

- 1,000 Bootstrap 5 cards in rows: 218 against 60. Half is style (`style_apply` 31%, `var()` 12%), half is measuring flexboxes. None of the experiments helped the first layout.
- Moving a side bar's text in a chat (20 against 10): the width of the list changes with it, so all lines are broken again. Right to do so.
- Sorting a table by moving all rows: 109 against 123.

Wrong results met on the way, not traced to a line:

- Now and then a layout after a change differs from one from scratch. In 160 random pages with 12 changes each it happened on 3: the scroll height of a list item stays too large after its text got shorter (394 instead of 230), the scroll offset of a box with `-webkit-line-clamp` is clamped to another place, and the rectangle of a line that ends in a space has the width of the space or not (339.27 or 335.38), in text that did not change itself. `node tools/perf/findings/layout/random.mjs --only 7011` shows the first; 7077 and 7084 show the others. Simple pages with the same texts did not show it.

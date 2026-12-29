# Keeping layout between changes

How to make a change cost what it changes. For the findings `keep-unchanged-layout`,
`restyle-forgets-layout` and `table-cells-measured-again`. Steps 1 and 2 were built
as a throwaway version; what is said of them was measured and tested.

## How it is now

`layout_pass` (src/ks_layout.goose:420) empties all box arrays, builds the box tree of the
document, lays it out from the root and places it. `flow_prepare` avoids that for a page of
plain blocks when one text or the size of one block changed. Extending that list of allowed
pages box by box is not the way: each kind of box would need its own proof that it is safe.

Instead: a full pass, in which every box may take the result it had in the pass before. If
in doubt it lays out as now, so a missing case costs time and is not wrong.

## What can be kept

| What | Key |
| --- | --- |
| Result of `lay()` for a subtree: sizes, baselines, margins, line fragments, their text, all of it below | the subtree is the same; `bw`, `bh`, `cbh`, `es.ih`, `known`, own edges, whether it is a formatting context, kind of the parent |
| Least and greatest width (`imin`, `imax`) | the subtree is the same; no percentage in margins and padding anywhere in it; `es.ih` |
| Sizes a flex or grid item was tried at (`lay_memos`) | as for `lay()`; the contents are owed, as within one pass |
| Broken lines of one paragraph in a changed block | comes with the first: the paragraph is a subtree |

"The same subtree" for a new box and an old one: same node, style, kind, `out`, `ctl`, `inl`,
`ifc`, `anon`, text, marker text and marker style, column and row span, and all children pair
up in order. Boxes without a node go by their first child, or by their place below a pair.

## What makes it invalid without showing

These were found by the random test, each as a wrong page:

- percentages in margins and padding, in widths measured for the contents;
- the kind of the parent, `es.ih`, `known`;
- `garea` of a positioned child of a grid, and the style number of a marker: take them from the new box;
- what placing leaves in a box (`sw`, `sh`, `sdx`, `tf`, `stx`, ...): start afresh;
- a parent that changes the result later: a row moves and stretches its cells, collapsed columns
  move lines, flexboxes change margins. So take the snapshot at the end of `lay()`, not in the next pass;
- floats that reach in or out, `es.clamp`, `top_clears`, columns, `es.subs`, `pad_shim_box`,
  `axis_box`: take nothing while one of them is active, unless the box is a formatting context
  of its own and only floats are concerned;
- fonts that arrive or change: forget everything;
- new style numbers after a full style pass: forget everything (until step 2);
- text of old markers, and values of old styles, that the garbage collector has freed: mark them.

Not kept at all in step 1. For the whole page: quirks mode, printing, math, ruby, emphasis marks,
`::first-letter`, view transitions, canvas drawables, the top layer, `content-visibility` and
remembered sizes, `foreignObject`, `text-fit`, `text-box-trim`. For the box and all around it:
tables and their parts, images and controls (their natural size and value would have to be in the
key), fieldset, details, editors, columns, `::first-line`, line clamp, gap decorations, image
markers. A grid keeps its measured widths but is not taken as a whole.

## Steps

1. **Keep results and measured widths.** At the start of a full pass move the box arrays, `frags`,
   `ltext`, `overflow_cuts` and `lay_memos` to a second set, and note the old box of each node.
   Build all boxes as now. Pair from the bottom up. At the top of `lay()`, after the check for the
   same size, take the old result if the key fits: copy the boxes below, with new numbers, and
   their fragments. A new file of about 230 lines, and hooks in `layout_pass`, `lay`,
   `intrinsic` and `gc`. To make it smaller still: blocks and flexboxes first, without `lay_memos`.
2. **Compare styles by content after a full style pass.** Keep the old `styles`, `cvals` and
   `cvars`; two styles are the same if all values and variables are. Remember the pairs.
3. **More kinds of boxes**, one small change each, in the order of what pages have: images and
   controls (key: natural size, value, state), grids as a whole, table cells and columns (see the
   finding), line clamp, details and fieldset, the top layer.
4. **Leave clean subtrees where they are.** Steps 1 to 3 still build, pair and copy everything. Mark
   the ancestors of each changed node when it changes (`touch_node`, `style_mark` and the places
   that insert and remove), keep the numbers of boxes, and build only under marked nodes.
   Fragments of changed lines are appended and the store is compacted now and then, as
   `flow_prepare` does already. Then a change costs its ancestors and their children.
5. **Place only what moves.** A subtree that only moved gets its distance added (`move_boxes`), with
   its clips and transforms, as `move_fixed` does. Shares its work with `scroll-places-all`.

Step 4 is the large one and should not come first: it needs the keys of step 1 to know when a
subtree is unchanged, and the random test to be trusted.

## What it brought

Milliseconds per change, largest size of each case in `run.mjs`:

| Case | now | steps 1 and 2 | Chromium |
| --- | --- | --- | --- |
| text next to a list of 1,000 messages | 21 | 9.2 | 0.04 |
| a message added to 1,000 | 21 | 9.3 | 0.7 |
| one of 1,000 items opened | 21 | 7.4 | 0.9 |
| one text in a grid of 1,000 cards | 39 | 17 | 1.4 |
| a style sheet added, 2,000 paragraphs | 38 | 13 | 1.0 |
| window made narrower, 2,000 paragraphs | 45 | 51 | 57 |

Of what is left in the first cases about 19% is building, 20% pairing, 20% copying arrays to the
second set, the rest style, copying results and placing. Two ways to take the 20% for the arrays off:
exchange the buffers instead of copying them (the language had no plain way to do that for arrays in
`es`; a flag that says which of two sets is the new one also works), and leave out pairing if the
root got another width.

## How to test it

`random.mjs` makes pages of random boxes (flexboxes, grids, tables, lists, floats, positioned boxes,
columns, line clamp, vertical text, controls) with random rules, does random changes (text, classes,
inline styles, nodes added, moved and removed, widths, values, scrolling, style sheets) and compares
after each one with a layout from scratch: rectangles of all elements, lines and parts of texts,
scroll sizes and offsets, offsets, hit tests, and with `--shots` the picture.

- The layout from scratch must not keep anything itself. The throwaway version took the attribute
  `nokeep` on `<html>` for that; a proper one needs a hook in the test build, or a counter in
  `ks_debug` that also tells how many results were taken. Without that number a test that keeps
  nothing passes too.
- The first version failed on 125 of 160 pages, the last on 1 of 160 that the ordinary build gets
  right (`scrollHeight` of an empty box of 0 x 0, seed 7060). 3 more fail in both, see dropped.md.
- 160 pages with 12 changes and pictures take 80 s in four processes. Good for CI; more seeds before a merge.
- The layout tests of the Web Platform Tests hardly change a page after it has loaded, so they
  do not cover this.

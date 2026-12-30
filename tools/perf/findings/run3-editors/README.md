# Editors, third run

Where the time goes when typing in five editors, pasting and deleting rich text, and starting CKEditor. Nothing in `src/` is changed here. The findings with files and risks are in `findings.json`, leads that did not hold in `dropped.md`.

All times are medians of at least five runs in the ordinary build, alone on the machine. The same build drifted by up to 30% within minutes, so builds were compared by turns with `turns.mjs`. Less than 7% counts as noise.

## Against Chromium

| ms | Goose | Chromium |
|---|---|---|
| CodeMirror, 30 keys | 1,226 | 150 |
| Slate, 30 keys | 575 | 136 |
| CKEditor, 30 keys | 497 | 118 |
| Lexical, 30 keys | 301 | 98 |
| Quill, 30 keys | 286 | 67 |
| CKEditor until ready | 1,059 | 230 |
| 200 paragraphs: Backspace on all | 37.8 | 4.0 |
| 200 paragraphs: type over all | 26.7 | 3.9 |
| 200 paragraphs: Ctrl+V | 103 | 26.9 |

The editors hold 300 paragraphs or lines. The Ctrl+V row is the case from the earlier run; `paste.mjs` pastes into a document that is already full and takes longer (138 ms).

## Where a key goes

Processor time of the page while typing, in percent (native profile). "Script" is the editor's own script and ours together.

| | script | garbage collection | positions, hit tests | style | layout | rest |
|---|---|---|---|---|---|---|
| CodeMirror | 90 | 3 | 2 | 1 | 1 | 2 |
| Slate | 75 | 3 | 10 | 0 | 2 | 7 |
| CKEditor | 71 | 4 | 11 | 4 | 4 | 6 |
| Lexical | 48 | **32** | 12 | 1 | 1 | 5 |
| Quill | 62 | 7 | 16 | 5 | 2 | 6 |

The same by owner (script profile, with the click before typing):

| | editor | `src/web` | built-ins | engine |
|---|---|---|---|---|
| CodeMirror | 79 | 11 | 6 | 4 |
| Slate | 58 | 17 | 19 | 6 |
| CKEditor | 47 | 16 | 31 | 7 |
| Lexical | 29 | 16 | 25 | 30 |
| Quill | 36 | 23 | 30 | 11 |

Painting does not show up. Waiting is 1 to 2 ms a key, mostly round trips of the test driver.

## What is done again although nothing changed

- **Lexical:** a full collection after each key, because shared text is counted many times.
- **Paste:** the caret's paragraph is split again for each pasted paragraph.
- **CodeMirror:** the parser starts from the beginning at each key, as it never finishes within its own 20 ms.
- **Slate:** `clientHeight` and the like on each scrolling ancestor walk all boxes to find how far it scrolls (`src/ks_reach.goose`), 5 to 6% of its time. Read from the profile, not tried; below what can be measured here.
- **CKEditor:** about three layouts a key. The rest is its own script.

## Findings, largest gain for the smallest change first

| | measured gain | change |
|---|---|---|
| 1. Count shared text once | Lexical x0.77 to 0.84 | 3 lines, `src/es_core.goose` |
| 2. Split once when pasting | 200 paragraphs 138 to 86 ms, 400: 272 to 159 | about 8 lines, `src/editing/commands.js` |
| 3. First edit loads the commands | at most 7 to 11 ms once a page, no trial build | `src/web/6-input.js`, `src/ks_host_io.goose` |
| 4. CodeMirror's parser is cut at each key | none proven | script speed, `src/es_jit.goose` |
| 5. Property cache stays empty | not settled | `src/es_jit.goose` |
| 6. CKEditor's start is its own script | none found | |

Only 1 and 2 were built and measured as fixes. The project's test suites were not run on those trial builds.

## Not settled

- Whether filling the property cache helps. The lookups are repeated for certain, but typing did not get faster.
- What finding 1 costs in memory over a long session.
- Backspace on all: about a fifth is loading the commands, the rest is spread over style (11 ms under the profiler, 2,007 calls), layout and script, with no single cause.

## Running it

Build the editor pages first with `tools/perf/findings/editors/pages.mjs` (into `out/perf-editors`).

- `type.mjs`: click and 30 keys, or only the load. `ED`, `N`, `WAIT`, `IN=1`, `ONLY=load`.
- `turns.mjs`: compares builds by turns.
- `paste.mjs`, `first-edit.mjs`, `rich-drive.mjs`: rich text.
- `reparse.mjs`, `parse.mjs`: CodeMirror's parser, for each key and alone.
- `drive.mjs`: typing for the script profiler.
- `class-new.mjs`: a dropped lead.

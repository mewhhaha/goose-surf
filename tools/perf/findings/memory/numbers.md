# Memory next to Chromium

MiB of proportional memory (PSS), from `life.mjs`, old version (`25bc5f1`). Numbers for the new version are `goose_now` and `note_now` in `findings.json`. *Page* is the largest page process, *all* the whole browser.

| What | Goose Surf page | host | all | Chromium page | all |
| --- | ---: | ---: | ---: | ---: | ---: |
| One article page, just loaded | 10 to 19 | 3 to 5 | 20 to 34 | 18 to 32 | 211 to 346 |
| 40 article tabs open | 3.2 each | 20 | 147 | 17.5 each | 1,004 |
| The same after closing them | 0 | 20 | 35 | 0 | 528 |
| Table of 10,000 rows | 85 | 11 | 105 | 401 | 736 |
| The same table loaded five times | 85 | 9 | 104 | 1,086 | 1,504 |
| 150 pages crawled in one tab | 20 | 41 | 71 | 153 | 476 |
| Single-page app, 3,000 views | 66 | 3 | 79 | 333 | 638 |
| The same, 12,000 views | 161 | 3 | 174 | 530 | not read |

The first row varies because memory is shared with the process that pages are forked from: the fewer
processes share it, the more each counts. A page process of its own has about 3 MiB.

# The tools here

`life.mjs` repeats one use in the ordinary build or, with `--chromium`, in Chromium, and prints time and memory in steps.
Without a name it lists the scenarios of `scenarios.mjs`. `--engine PATH` takes another build, `--n` and `--steps` the length.

The surveys ran several scenarios at once, so only their memory is used. Times next to Chromium in `findings.json` come from runs alone on the machine.
Pauses inside `spa` and `form` were read with the memory build beside other runs, so take them as a trend.

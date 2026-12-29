# Findings

One folder per area, each with `findings.json` and small repro pages or scripts.
`findings.json` is a list of objects, worst first:

| Field | Meaning |
| --- | --- |
| `id` | short name, unique in the area |
| `title` | the problem in plain words, for a reader who doesn't know the code |
| `kind` | `time`, `memory` or `hang` |
| `repro` | command that shows it in the ordinary build, in under a minute |
| `case` | what the numbers measure, with sizes |
| `goose`, `chromium`, `unit` | median of at least five runs; `chromium` may be null |
| `growth` | `linear`, `quadratic` or a short note, from at least three sizes |
| `cause` | file:line and why it is slow |
| `proof` | `profile and source`, `experiment` (a throwaway change removed the cost) or `guess` |
| `best` | what the case would cost without the problem, measured or estimated |
| `common` | `every page`, `many pages`, `some pages` or `rare`, and where it happens |
| `fix` | the smallest fix you see, its rough size and what it could break |
| `files` | files that the fix would touch |
| `lead` | the round 1 lead it confirms, if any |

`dropped.md` in each folder lists leads that did not hold up, one line each with the reason.

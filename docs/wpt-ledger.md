# Pinned WPT coverage ledger

[Issue #201](https://github.com/mewhhaha/goose-surf/issues/201) asks which tests have evidence. This offline inventory gives **133,634 exact URLs** one first-attempt state per Surf host. It runs no tests. The [shard planner](wpt-shards.md) and selection scorecard keep their existing scopes.

The [checked-in receipts](wpt-ledger-50996058917.json) reproduce a historical sample from [run 50996058917](https://github.com/mewhhaha/goose-surf/actions/runs/50996058917), attempt 1, for PR #245. This was the proposal build at `2833a1f9`, with the same Git tree as `5dee43df`. It says nothing about a later build. Of 365 feature groups, 49 had a Node receipt.

| Manifest type | URLs | Node with evidence | Native with evidence |
|---|---:|---:|---:|
| test262 | 53,858 | 0 | 0 |
| testharness | 40,732 | 783 | 757 |
| reftest | 29,669 | 455 | 455 |
| manual | 3,047 | 0 | 0 |
| visual | 2,714 | 0 | 0 |
| crashtest | 2,159 | 0 | 0 |
| wdspec | 698 | 0 | 0 |
| print-reftest | 456 | 0 | 0 |
| aamtest | 301 | 0 | 0 |
| **Total** | **133,634** | **1,238** | **1,212** |

| Host | Pass | Fail | Timeout | Harness error | Unrun |
|---|---:|---:|---:|---:|---:|
| Node | 1,058 | 175 | 2 | 3 | 132,396 |
| Native | 1,032 | 170 | 6 | 4 | 132,422 |

These are URL outcomes. The aggregate included the core 824 Node and 800 native cases plus overlapping selections. From 1,326 Node and 1,299 native raw rows, deduplication left 1,245 and 1,219 distinct receipts. Seven URLs per host had no exact manifest entry. They remain in `summary.json` under `unmatched` and receive zero coverage credit. There were no retries, conflicts or incomplete rows in this sample.

## Issue #515 · Test262 first attempts

[Local receipts for PR #522](wpt-ledger-522.json) cover Surf `c80dd91021bfd4cccd7f974768c3f3b56a400d61`
at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Keep this run separate from the historical sample.
The [Test262 adapter](wpt-test262.md) ran the original pilot and controls plus the six other
`getYear` wrappers. The pinned WPT manifest code supplied the selected URLs from a sparse checkout.
Each host used a fresh page per supported URL, a 31-second deadline and no retries.

| Host | Selected | Attempted | Pass | Fail | Unsupported | Timeout or setup error |
|---|---:|---:|---:|---:|---:|---:|
| Node | 32 | 30 | 25 | 5 | 2 | 0 |
| Native | 32 | 30 | 25 | 5 | 2 | 0 |

Both hosts reported a parse-time `SyntaxError` for `negative-early` and passed all seven
`getYear` tests. The basic, strict and module failure controls failed their assertions,
`negative-error` threw the wrong type and `negative-failure` did not throw.
Of 53,858 Test262 URLs, 53,828 were unattempted on each host, including the blocking-mode
and harness-source exclusions. The engine SHA-256 was
`841d29fa096d9a3ce647c8b1aed5e38394ac147d51684fade90d13d0e7eac2b0`.

## Reproduce the inventory and historical join

Use a clean, full checkout of the WPT revision in `test/scorecard-manifest.json`. A sparse checkout omits inventory. Start in the Surf root with fresh output paths. Only the WPT generation step needs the upstream WPT environment.

```sh
export WPT_SRC="$PWD/out/wpt"
here=$PWD
test "$(git -C "$WPT_SRC" rev-parse HEAD)" = ed5a113c628a2fe255aad1861b2b6e6c230b1817
test -z "$(git -C "$WPT_SRC" status --porcelain)"
(cd "$WPT_SRC" && python3 wpt manifest --no-download -p "$here/out/MANIFEST.json" \
    --tests-root "$PWD" --cache-root "$here/out/manifest-cache")
sha256sum out/MANIFEST.json
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-inventory
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-joined \
    --receipts docs/wpt-ledger-50996058917.json
python3 -B tools/test-wpt-ledger.py -v
```

The root-relative v9 manifest must have SHA-256 `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`, including whitespace. The ledger cross-checks both repository pins, then reuses the shard planner's checks for 169,235 source files, the type and feature histogram, and the 73,016 runner URLs. Support files supply no test rows. The runner subset never limits the denominator.

### Verified SHA-256

| Export | File | SHA-256 |
|---|---|---|
| Inventory | coverage.jsonl | `cfafc9238a2c9a451a03c96b3e0db91e3824873bd7320c752c5aa75ddc301745` |
| Inventory | summary.json | `7001b7e1f34a3868a59baa373d92e72611073c654490dc666bd9da1f82a634c8` |
| Historical join | coverage.jsonl | `86d14e99019885f5da20e2c1d432acf852d11d604ead572e37cd3502eab57b1e` |
| Historical join | summary.json | `a1c428f0071c84625f2440746c7c39576965c36a1fa2626940cd120a7c61ef83` |
| Historical join | receipts.json | `596d0d2f5aad52a49ba7b28be38c5cadc55d12729ceb245419968df4b6b181b3` |

## Schema and accounting

- `coverage.jsonl` contains one UTF-8 object per exact URL in sorted order. Each has `url`, `source`, `type`, `feature`, `global`, `protocol` and `hosts`. Features use the top-level directory, or the first two components for CSS. Global labels follow the shard planner's wrapper names. The manifest type distinguishes non-browser tests. Protocol labels follow WPT filename and query flags, including service workers, HTTP/2 and WebSocket HTTP/3.
- `hosts.node` and `hosts.native` each contain `first` and an ordered `attempts` array. Each attempt gives `runAttempt`, `attempt`, `status` and the sorted distinct states in `observed`.
- `summary.json` binds the export to its pin, manifest digest and optional tree/run snapshot. `totals`, `types` and `features` use the same structure. For each host the counts in `first` sum to the group's `denominator`. Absent counts are zero. `retries` counts later attempts and `unattributed` counts final results without a known attempt. Neither changes the first-attempt counts.
- `receipts.json` appears when evidence is supplied. Pass it back with `--receipts` for byte-identical replay. Input order and repeated copies have no effect. Every JSON input rejects duplicate keys, including nested fields and repeated result URLs.

A normalized envelope contains `version` 1, the WPT `pin`, a 40-character Git `tree`, a string `run` ID and an array of `rows`. Each row has this form.

```json
{"url":"/dom/idlharness.window.html?include=Node","host":"node","runAttempt":1,"attempt":1,"status":"pass"}
```

Use independently verified receipts. A normalized file is an assertion by the producer. Pin, tree and run must agree across inputs. Use separate output directories for different runs or trees. The join uses the **exact root-relative URL, host, tree, pin, run, workflow attempt and test attempt**. A query, fragment, escape, parameter order or different wrapper always retains its own key. No URL decoding or host rewriting occurs in the join.

Workflow and test attempts are positive integers starting at 1. Only the pair `(1, 1)` can establish a first result. A workflow rerun with test attempt 1 is still a retry. A null test attempt means the producer cannot attribute a final result. For instance, a retry-only pass leaves `first` incomplete. A first failure followed by a pass stays a first failure.

| State | Meaning |
|---|---|
| `pass`, `fail`, `timeout` | Reported URL outcome |
| `harness_error` | Surf ERROR or explicit HARNESS_ERROR |
| `setup_error` | Explicit setup failure. No guessing from messages |
| `skipped`, `unsupported` | Explicit skip or unavailable capability |
| `unrun` | No receipt. A selection list or policy restriction alone gives no result |
| `incomplete` | Explicit missing result, NOTRUN, incomplete comparison, or no attributable first attempt despite evidence |
| `conflicting` | Distinct reported states for the same attempt. Both remain visible |

The ledger derives `unrun` and `conflicting`. Supply the underlying states for a conflict. An entire absent report contributes no evidence. A supplied summary with no corresponding result file, mismatched totals, duplicate targets or unexpected targets is rejected.

## Import Surf results

Surf's compact summaries identify the commit and host but omit the Git tree, pin and workflow identity. Verify these separately before supplying `--snapshot`. For the historical example, the GitHub run metadata identifies attempt 1. The tested commit comes from the Surf summaries. Its tree matches the merged tree, whose scorecard holds the same WPT pin. The archive digest below comes from [artifact 17520204394](https://github.com/mewhhaha/goose-surf/actions/runs/50996058917/artifacts/17520204394). The checked-in replay remains usable after artifact expiry.

```sh
gh api repos/mewhhaha/goose-surf/actions/runs/50996058917 --jq '[.id,.run_attempt]'
gh api repos/mewhhaha/goose-surf/commits/2833a1f9cfeed27168c81d7c87093ac49bf95454 --jq .commit.tree.sha
git rev-parse '5dee43df^{tree}'
git show 5dee43df:test/scorecard-manifest.json | jq -r .revisions.wpt
gh api repos/mewhhaha/goose-surf/actions/artifacts/17520204394 --jq '[.workflow_run.id,.digest]'
gh api repos/mewhhaha/goose-surf/actions/artifacts/17520204394/zip >out/issue-245.zip
cat >out/245-snapshot.json <<'EOF_SNAPSHOT'
{
  "pin":"ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "commit":"2833a1f9cfeed27168c81d7c87093ac49bf95454",
  "tree":"3c74b28098e9ad6ffa729c4fc1dda4eee779efe7",
  "run":"50996058917",
  "runAttempt":1
}
EOF_SNAPSHOT
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-ci \
  --snapshot out/245-snapshot.json --archive out/issue-245.zip \
  98d3bfa6ca7122b4cd2b1a4a8b9505d780bba90c00e912feb30c3fef5a18e1d9
diff -qr out/wpt-ci out/wpt-joined
```

For local runs, use a unique local run ID, the tested clean commit and its tree, the independently checked WPT pin and the real attempt number. Supply the original files from `test/wpt-suite.mjs`.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-local \
  --snapshot out/local-snapshot.json --pair out/results.json out/summary.json
```

Repeat `--pair`, `--archive` or `--receipts` to combine reports. Each ZIP requires its expected SHA-256 and is read without extraction. Within any directory, `summary.json` pairs with `results.json` and `NAME-summary.json` pairs with `NAME.json`. Other suites and Chromium references are excluded. The adapter checks the tested commit, suite manifest verification, coverage and actual outcome counts. Only once-mode reports with zero retries supply known test attempt 1. When Surf only has aggregate retry metadata, all final results in that report remain unattributed. Use normalized rows for individually verified attempts.

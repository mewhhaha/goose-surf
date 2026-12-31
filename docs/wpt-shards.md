# Reproducible pinned WPT shards

[Issue #203](https://github.com/mewhhaha/goose-surf/issues/203) adds an on-demand WPT run.
The required Browser regressions workflow, curated selection, expectations and
scorecard stay unchanged. A successful shard command means the evidence
reconciles. Read the actual outcomes before judging browser behavior.

## First attempts on both hosts

The [per-URL report](wpt-shards-results.json) records the Surf commit, engine
and host hashes, plan digest, shard names, mode totals and results. These are
local Linux x64 measurements at `887fdccd`. Both hosts used the same
pure-Goose engine. The file is the generated `report.json`. Its status
for every URL agreed with two earlier runs. Two native CSS tests shared
a reference, and the one reporting a cache hit varied by run.

| Cohort | Node | Native |
|---|---:|---:|
| HTML rendering references | 5 pass | 5 pass |
| CSS display references | 5 pass | 5 pass |
| SVG shapes references | 5 pass | 5 pass |
| CSS display crash tests | 3 pass | 3 pass |
| HTML dedicated worker harness | 5 pass | 5 pass |
| HTML cross-document navigation | 4 pass, 1 fail | 3 pass, 1 fail, 1 timeout |
| HTML widget crash test over HTTPS | 1 timeout | 1 unsupported |

Both hosts returned `click` where navigation test `007.html` expected `href`.
Native timed out on `004.html`. Its frame constructs a `www.` subdomain,
outside native loopback routing, so cross-origin behavior remains unverified.
The Node HTTPS fixture never cleared `test-wait`. These timeouts record
attempts without establishing a browser defect.

| Scope and host | URLs | Tested | Unrun | Of which unsupported |
|---|---:|---:|---:|---:|
| Full manifest, Node | 133,634 | 29 | 133,605 | 62,412 |
| Full manifest, native | 133,634 | 28 | 133,606 | 69,667 |
| Four runner types, Node | 73,016 | 29 | 72,987 | 1,794 |
| Four runner types, native | 73,016 | 28 | 72,988 | 9,049 |

- **Tested** counts validated first attempts with PASS, FAIL, TIMEOUT or CRASH.
  Only PASS indicates a successful comparison. The first-attempt histogram
  also preserves ERROR, SKIP and NOTRUN when present.
- **Unrun** is the remaining denominator, including setup and harness errors,
  skipped cases, missing or rejected receipts, unsupported cases and shards
  outside this run. An invalid shard receives zero credit.
- **Unsupported** is a subset of unrun. Each host's `deferred` map records
  the reason per URL. Planning cannot detect every runtime dependency.
  A planned case can still fail to load or use an unavailable feature.
- The four-type subset contains testharness, reftest, crashtest and
  print-reftest. Other types contribute 60,618 unverified URLs to the full
  denominator. Support files supply fixtures and have no test URLs.
  The [PDF runner](print-ledger.md) measures print cases separately.
  No historical [ledger](wpt-ledger.md) results carry over.

## Prepare the pinned suite

From the Surf root on Linux x64, use Node 24 or later, Git, Python 3 and
fresh output paths. The offline unit tests need only Python. Use full,
clean checkouts so that helpers and server dependencies are present.

```sh
python3 tools/test-wpt-shards.py
bash build.sh --browser
python3 test-engine-offline.py

export WPT_SRC="$PWD/out/wpt" KITESURF_SRC="$PWD/out/kitesurf"
git init -q "$WPT_SRC"
git -C "$WPT_SRC" -c http.version=HTTP/1.1 fetch --depth=1 https://github.com/web-platform-tests/wpt.git ed5a113c628a2fe255aad1861b2b6e6c230b1817
git -C "$WPT_SRC" checkout -q --detach FETCH_HEAD
git init -q "$KITESURF_SRC"
git -C "$KITESURF_SRC" fetch --depth=1 https://github.com/cloudflare/kitesurf.git 7c050cb21480ae52cc9a811806bcdf9bc76f69be
git -C "$KITESURF_SRC" checkout -q --detach FETCH_HEAD
(cd "$KITESURF_SRC" && CI=1 npm exec --yes --package pnpm@9.15.4 -- pnpm install --frozen-lockfile --ignore-scripts --prod=false)

here="$PWD/out"
(cd "$WPT_SRC" && python3 wpt manifest --no-download -p "$here/MANIFEST.json" --tests-root "$PWD" --cache-root "$here/cache")
sha256sum out/MANIFEST.json
```

The root-relative v9 manifest must have SHA-256
`eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`.
Keep the original bytes. Every command checks the scorecard pin, full
manifest digest, 169,235 source files, area and type counts and exact runner
URL fingerprint against [the reviewed baseline](../tools/wpt-shards-baseline.json).

## Plan and reproduce the sample

```sh
python3 tools/wpt-shards.py plan out/MANIFEST.json all out/shards --size 5
python3 tools/wpt-shards.py verify out/MANIFEST.json all out/shards --size 5
python3 tools/wpt-shards.py run out/MANIFEST.json all out/shards --size 5 --receipts out/results --shards \
  node-10616.json native-10616.json node-3337.json native-3337.json \
  node-13680.json native-13680.json node-3336.json native-3336.json \
  node-11469.json native-11469.json node-9320.json native-9320.json \
  node-10615.json native-10615.json
python3 tools/wpt-shards.py report out/MANIFEST.json all out/shards --size 5 --receipts out/results
```

The current version-4 size-five plan has SHA-256
`543d6b3dbc35d4efcaa4ed1d13d1aab7331306d787a5fd50952a1c3696f3ef9c`.
The digest includes the runner and scorecard hashes. Each host has 15,110
shards covering the same 71,565 candidates, with zero gaps and zero duplicate
variants across its shards and deferrals.

Version 4 schedules `.https.` files on native ([#480](https://github.com/mewhhaha/goose-surf/issues/480)).
Version 3 (`d6755f82…`) had 13,412 native shards covering 64,307 candidates and
deferred 7,258 URLs as `native HTTPS unavailable`. These are the 7,255 URLs
counted in #480 (6,925 testharness, 287 reftest and 43 crashtest) and three
testharness files that the version-2 plan had deferred for their crash-like
names. Shards of other files keep their membership. Native shards after the
first HTTPS shard have new numbers and now match the Node numbers. Only
historical #203 replay uses the frozen deferrals and version-2 plan
(`767d3a0d…`). The 6 service-worker HTTPS variants stay deferred under protocol
routing for `#485`.

Use `runner` instead of `all` for the four-type denominator, or give a JSON
array file of exact root-relative URLs for a smaller experiment. Keep the
same scope and size throughout. Consult `plan.json` for the corresponding
shard names. Each `tests` file is a sorted runner `TESTS` array for one
feature, type, named global and protocol. Shards group by the first two
source directories, with up to four under `html/browsers` to separate
navigation features. The coverage list retains the source path, manifest
metadata and references, exact query order, escapes, fragments and wrappers.
Verification regenerates every file and counts each URL exactly once per host.
For a subset, `referenceDependencies` preserves the outgoing links and fuzzy
rules of referenced tests outside the selection without scheduling them.

For a broader manual job use `--all-shards` instead of `--shards ...` on
the desired plan. The full plan starts thousands of runner processes.
Archive the plan and the entire receipts directory separately from PR
artifacts. Always use a new receipts directory for another run.

## Execution and replay

The tool runs `node test/wpt-suite.mjs --list` with `WPT_TEST_TYPE` set to
each shard's authoritative v9 manifest type alongside
`ONCE=1 VERIFY_MANIFEST=1 SAMPLE=1 WORKERS=5 TIMEOUT=31000`. It keeps
the runner's server lock, patches and [loading policy](loading-policy.md).
The Node host uses `host/ks-serve.mjs` and `web-platform.test`. Native uses
`KS_HOST=out/ks-serve WPT_LOOPBACK_SITES=1` with `localhost` and
`127.0.0.1`. For `.https.` files it adds `WPT_NATIVE_HTTPS=1`, described
[below](#https-on-the-native-host). Routes the runner cannot select remain
deferred, as do proxy and subdomain setups, JS shell tests and `print-reftest` PDF
comparisons (handled separately by `test/print-wpt.mjs`). Nested reference
chains are traversed directly and rejected as `ERROR` when cyclic or
incomplete, retaining per-link comparison evidence. A harness with no
assertions reports `ERROR`. Crashtests wait for document and font readiness,
two animation frames and removal of `test-wait` and `reftest-wait`.
A `-print` crashtest must also enter print media, render two frames,
produce a PDF, return to screen media and render two more frames.
The runner distinguishes deadlines, navigation errors and renderer crashes.

`run.json` binds the requested shards and builds to the plan. Each shard
directory holds the runner log, exit code, raw protocol report, per-URL
results and suite summary when produced. Keep any setup errors alongside
them. `report` rechecks these inputs offline and rewrites only
`report.json`. It rejects missing, duplicate or unrelated URLs, retries,
wrong host or setup, inconsistent totals, subtests and exit codes.
For a scored reftest, replay follows the manifest links in order, checks
pixel counts against the declaring page’s fuzzy ranges, and requires one
successful match branch when present and every mismatch branch for a pass.
A reference can recur on separate branches. Revisiting an ancestor on the
current branch is a cycle.
A suite exit of 1 can be a recorded test failure. A setup or evidence
failure produces a nonzero tool exit and leaves affected URLs unrun.

## HTTPS on the native host

The native host verifies certificates and has no bypass. With
`WPT_NATIVE_HTTPS=1`, `test/wpt-suite.mjs` creates a certificate authority
for the run, keeps its key in memory and gives the WPT server a certificate for
`localhost` and `127.0.0.1`. It starts the native host for the `.https.` batch
with that authority and this exact [origin list](loading-policy.md#https-fixtures).

| Scheme | Ports on `localhost` and `127.0.0.1` |
| --- | --- |
| HTTP | 8000, 8001 |
| WS | 8002 |
| HTTPS | 8443, 8444 |
| WSS | 8445 |

The summary records the list as `fixtureOrigins`, and `report` rejects a native
HTTPS receipt whose list differs. Without the setting native runs omit `.https.`
files as before, so the required checks and scorecards are unchanged. It needs
`WPT_LOOPBACK_SITES=1` and its own WPT server. The run stops if that server
does not present the new certificate.

Some fixtures cannot get the environment they expect, and their first results
stay as recorded.

- Names such as `www1.localhost` are not listed, so requests to a subdomain
  are refused. Many generated mixed content, CSP and upgrade
  tests use one.
- `localhost` and `127.0.0.1` count as trustworthy over plain HTTP. A test that
  expects `http:` content to be blocked as mixed content can see it load.
- HTTP/2, HTTP/3 and WebTransport servers do not run.

Node keeps using `web-platform.test` and its existing certificate settings.

## Resumable bounded batches and scheduled CI

[Issue #476](https://github.com/mewhhaha/goose-surf/issues/476) schedules
resumable, bounded execution of all supported size-five primary shards
(15,110 on each host) in the non-blocking
[Scheduled WPT shards](../.github/workflows/wpt-shards-scheduled.yml)
workflow without triggering on `pull_request` or enlarging the PR gate.

The issue tracks 1,570 outstanding ordinary `/svg/` cases. The full
`--feature svg` filter includes every planned screen test, regardless of
past coverage. Of 2,098 pinned SVG URLs, Node can run 1,575 in 338 shards
and native can run 1,562 in 335 shards (including the nested SVG
reference `text-shadow-03.html` enabled by `#477` and the two `.svg`
crashtests enabled by `#478`). The 13 HTTPS cases are Node-only. The
other 523 URLs stay in the inventory, including 515 manual or visual cases
and eight `print-reftest` PDF tests. Progress shows tested versus planned
URLs alongside the count outside the plan.

### Bounded slicing, resumption and checkpoint merging

Inspect any deterministic host, feature or cursor slice offline before
launching browsers:

```sh
# Inspect all supported /svg/ shards across both hosts
python3 -B tools/wpt-shards.py slice out/MANIFEST.json all out/shards --size 5 \
  --host both --feature svg

# Run batch 1 (bounded by shard count and optional wall-clock time budget)
python3 -B tools/wpt-shards.py run out/MANIFEST.json all out/shards --size 5 \
  --host both --feature svg/shapes --start 0 --count 1 --time-budget 1800 \
  --receipts out/batch-1

# Resume batch 2 after batch 1 on the exact same commit, Git tree and build
python3 -B tools/wpt-shards.py run out/MANIFEST.json all out/shards --size 5 \
  --host both --feature svg/shapes --resume out/batch-1 --count 1 \
  --receipts out/batch-2

# Merge disjoint first-attempt batches into one canonical report and checkpoint
python3 -B tools/wpt-shards.py merge out/MANIFEST.json all out/shards --size 5 \
  --out out/merged --inputs out/batch-1 out/batch-2
```

- `--host {node,native,both}` selects one host or interleaves both hosts
  round-robin. On resume, the host with fewer completed eligible shards
  starts first so even one-shard budgets advance both hosts.
- `--feature PREFIX` (repeatable) filters shards by planner feature prefix
  (for example `--feature svg` matches all `/svg/` subfeatures;
  `--feature svg/shapes` matches only `svg/shapes`).
- `--start N`, `--batch N` (`start = N * count`), and `--count N` slice
  deterministically per host. `--resume PATH` skips all already-completed
  shards in one or more verified prior batches or checkpoints and exits
  cleanly with `batch.json` `"status": "complete"` once all eligible shards
  have run. Pass the cumulative checkpoint or repeat `--resume` for each
  disjoint prior batch. A new batch contains only its own results.
- `--time-budget SECONDS` checks elapsed wall time before starting each
  subsequent shard so every started shard completes under the unchanged
  `TIMEOUT=31000` deadline and unstarted shards remain deferred to the next
  batch without silent drops.
- `run` writes `batch.json` alongside `run.json`, `report.json` and every
  raw per-shard directory (`runner.log`, `exit-code`, protocol report,
  `results.json`, `summary.json`). `merge` re-verifies every raw shard or
  checkpoint offline, strictly rejects mixed Git commits, mixed Git trees,
  mixed engine or host hashes, overlapping or duplicate shards, setup
  errors, duplicate JSON keys, and workflow reruns (`runAttempt != 1`) or
  retries masquerading as first attempts.
- Merging disjoint batches is order-independent and produces byte-identical
  `report.json` compatible with `tools/wpt-ledger.py --shards` and
  `tools/wpt-conformance.py --current-tree`. When all inputs are raw
  receipt directories (without `--no-copy-raw`), `merge` also preserves the
  raw per-shard subdirectories and `run.json` so `report` can replay the
  merged directory offline.
- Keep `batch.json` with its raw files or `checkpoint.json` with its
  `report.json`. A standalone report lacks the provenance needed for
  `merge` and `--resume`. Compact checkpoints include a checksum over
  their metadata and receipt hashes. This detects corruption. To verify
  the raw evidence independently, retain the original batch artifacts.

### Publish into the unified current-tree ledger

```sh
cat >out/snapshot.json <<EOF_SNAP
{
  "pin": "ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "commit": "$(git rev-parse HEAD)",
  "tree": "$(git rev-parse 'HEAD^{tree}')",
  "run": "local-shards-1",
  "runAttempt": 1
}
EOF_SNAP

python3 -B tools/wpt-ledger.py out/MANIFEST.json out/unified-ledger \
  --snapshot out/snapshot.json \
  --shards out/merged/report.json \
  --shards-plan out/shards

python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json \
  --ledger out/unified-ledger \
  > out/current-tree-conformance.json

python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json \
  --ledger out/unified-ledger \
  --verify out/current-tree-conformance.json

python3 -B tools/wpt-shards.py progress out/MANIFEST.json all out/shards --size 5 \
  --receipts out/merged \
  --ledger-summary out/unified-ledger/summary.json \
  --out out/progress.json \
  --markdown out/summary.md
```

### Scheduled workflow (`.github/workflows/wpt-shards-scheduled.yml`)

The workflow runs on `schedule` (every 6 hours) and `workflow_dispatch`
with configurable `host`, `start_shard`, `shard_count`, `batch_index`,
`feature_filter`, `time_budget`, and `resume_from_cache` inputs. It builds
Goose Surf once so Node and native share one exact `ksEngineSha256`,
verifies `MANIFEST.json` (`eafdc124...`) and the version-4 size-five plan
(`543d6b3d...`), advances same-build checkpoints via `actions/cache` only
on `runAttempt=1`, retains raw per-shard reports, logs, exit codes and
build hashes in per-host `wpt-shards-raw-*` artifacts even on partial or
errored runs, and publishes the merged unified current-tree ledger,
verified conformance summary and per-feature Markdown summary (including
`/svg/`) in `wpt-shards-ledger-*` artifacts and `$GITHUB_STEP_SUMMARY`.

Cache save and restore both use `out/host-state`. The key covers the Git
ref, full commit and tree, plan, engine, host name and binary or script
hash, and workflow attempt. A new commit or cache eviction starts fresh.
Filtered runs can advance the same checkpoint because resumption skips
exact shard names. Explicit offsets and batches bypass the cache.

A suite exit of 1 with matching first-attempt failures still advances the
checkpoint and publishes the ledger. Setup failures and inconsistent
receipts fail the affected job, preserve raw artifacts and allow publication
of any verified host. Workflow reruns use separate artifacts, skip the
checkpoint cache and contribute only to the ledger's `retries`.

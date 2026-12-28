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
  node-3305.json native-2942.json node-10555.json native-9851.json \
  node-13605.json native-12379.json node-3304.json native-2941.json \
  node-11405.json native-10690.json node-9259.json native-8671.json node-10554.json
python3 tools/wpt-shards.py report out/MANIFEST.json all out/shards --size 5 --receipts out/results
```

The size-five plan has SHA-256 `767d3a0d0c043b0840ff136accb34e9fe8f1dbf9c68ef20eb16990e4a9361072`.
Two generations matched byte for byte. Each host had zero gaps and zero
duplicate variants across its shards and deferrals. Node had 15,034 shards
covering 71,222 candidates and native had 13,336 covering 63,967.

Use `runner` instead of `all` for the four-type denominator, or give a JSON
array file of exact root-relative URLs for a smaller experiment. Keep the
same scope and size throughout. Consult `plan.json` for the corresponding
shard names. Each `tests` file is a sorted runner `TESTS` array for one
feature, type, named global and protocol. Shards group by the first two
source directories, with up to four under `html/browsers` to separate
navigation features. The coverage list retains the source path, manifest
metadata and references, exact query order, escapes, fragments and wrappers.
Verification regenerates every file and counts each URL exactly once per host.

For a broader manual job use `--all-shards` instead of `--shards ...` on
the desired plan. The full plan starts thousands of runner processes.
Archive the plan and the entire receipts directory separately from PR
artifacts. Always use a new receipts directory for another run.

## Execution and replay

The tool runs the unchanged `node test/wpt-suite.mjs --list` with
`ONCE=1 VERIFY_MANIFEST=1 SAMPLE=1 WORKERS=5 TIMEOUT=31000`. It keeps
the runner's server lock, patches and [loading policy](loading-policy.md).
The Node host uses `host/ks-serve.mjs` and `web-platform.test`. Native uses
`KS_HOST=out/ks-serve WPT_LOOPBACK_SITES=1` with `localhost` and
`127.0.0.1`. Native HTTPS remains deferred. So do routes the runner cannot
select, proxy and subdomain setups, JS shell tests, print comparisons,
nested reference chains and crash cases the executor would misclassify.

`run.json` binds the requested shards and builds to the plan. Each shard
directory holds the runner log, exit code, raw protocol report, per-URL
results and suite summary when produced. Keep any setup errors alongside
them. `report` rechecks these inputs offline and rewrites only
`report.json`. It rejects missing, duplicate or unrelated URLs, retries,
wrong host or setup, inconsistent totals, subtests and exit codes.
A suite exit of 1 can be a recorded test failure. A setup or evidence
failure produces a nonzero tool exit and leaves affected URLs unrun.

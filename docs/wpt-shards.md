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
outside native loopback routing, so this run left cross-origin behavior unverified.
It [has that name](#tests-that-need-names) since version 7.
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
  node-10644.json native-10644.json node-3338.json native-3338.json \
  node-13712.json native-13712.json node-3337.json native-3337.json \
  node-11497.json native-11497.json node-9348.json native-9348.json \
  node-10643.json native-10643.json
python3 tools/wpt-shards.py report out/MANIFEST.json all out/shards --size 5 --receipts out/results
```

The current version-7 size-five plan has SHA-256
`d54ed842b6502975e75572933a10c8f595996b8347effcaa92bae9c7e80f7dac`.
The digest includes the runner, scorecard and [site list](../test/wpt-sites.json)
hashes. Node has 15,350 shards and native 15,356. They cover the same 72,479
candidates, with zero gaps and zero duplicate variants across the shards and deferrals
of each host.

Version 7 gives ten [listed tests](#tests-that-need-names) WPT's own names on native
([#495](https://github.com/mewhhaha/goose-surf/issues/495),
[#510](https://github.com/mewhhaha/goose-surf/issues/510),
[#511](https://github.com/mewhhaha/goose-surf/issues/511) and
[#513](https://github.com/mewhhaha/goose-surf/issues/513)). They are in the shards
`native-15350` to `native-15355`, marked `names`. Nine other native shards lost the
tests that moved. Every other test kept its shard and number on both hosts, and
the Node shards are those of version 6.

Version 6 (`3bc22b2b…`) takes the protocol of a test from its [manifest flags](#protocols) and
schedules 822 of the 823 URLs that version 5 had deferred as `other protocol or
routing` ([#485](https://github.com/mewhhaha/goose-surf/issues/485)). They are 538
for HTTPS, mostly service workers, and 284 for HTTP/2. The WebSocket test for
HTTP/3 stays deferred as `HTTP/3 unavailable`. Receipts also have to show the
protocol, the worker and the sockets that each page really had.

Version 5 (`52aa82d7…`) had 15,144 shards covering 71,657 candidates. It was the
first to schedule the 92 URLs that need a subdomain or a proxy
([#486](https://github.com/mewhhaha/goose-surf/issues/486)). They are 89 with a
`pac` file and three with the `www` flag, and have 34 shards of their own on each
host. A shard has one site and one proxy file, given as `subdomain` and `pac`.

Version 4 (`543d6b3d…`) had 15,110 shards covering 71,565 candidates and
deferred those 92 as `subdomain or proxy setup unavailable`. It was the first to
schedule `.https.` files on native ([#480](https://github.com/mewhhaha/goose-surf/issues/480)).
Version 3 (`d6755f82…`) had 13,412 native shards covering 64,307 candidates and
deferred 7,258 URLs as `native HTTPS unavailable`. These are the 7,255 URLs
counted in #480 (6,925 testharness, 287 reftest and 43 crashtest) and three
testharness files that the version-2 plan had deferred for their crash-like
names. Versions 4 to 6 had the same shards with the same numbers on both hosts. Only
historical #203 replay uses the frozen deferrals and version-2 plan
(`767d3a0d…`).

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
`127.0.0.1`. For HTTPS it adds `WPT_NATIVE_HTTPS=1`, described
[below](#https-on-the-native-host). Shards with a subdomain, a proxy, HTTP/2, a
service worker or a listed test have [their own settings](#subdomains-and-proxies). HTTP/3 remains
deferred, as do JS shell tests and `print-reftest` PDF
comparisons (handled separately by `test/print-wpt.mjs`). Nested reference
chains are traversed directly and rejected as `ERROR` when cyclic or
incomplete, retaining per-link comparison evidence. A harness with no
assertions reports `ERROR`. Reftests and their references wait for web fonts
before the screenshot, as in wptrunner. Crashtests wait for document and font readiness,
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

## Protocols

WPT's manifest gives each URL its flags. They are the parts between dots in the
file name and the `wpt_flags` of the query. The runner and the planner pick the server by
them with wptrunner's own rule, and nothing else in a URL counts.

| Flag | Server | Port |
| --- | --- | ---: |
| `websocket-h3` | HTTP/3, which neither host has | none |
| `h2` | HTTP/2 | 8446 |
| `https`, `serviceworker` or `serviceworker-module` | HTTPS | 8443 |
| none of these | HTTP | 8000 |

Both versions of the rule, in [`test/wpt-sites.mjs`](../test/wpt-sites.mjs) and the
planner, give the same answer as the pin's `server_protocol` for all 133,634 URLs.

The HTTP/2 server runs only for a selection that needs it. The hosts may use HTTP/2
on port 8446 of the names in the table [below](#subdomains-and-proxies) and nowhere
else, through [`KS_FIXTURE_H2`](loading-policy.md#http2-for-fixtures). The summary
records those origins as `http2Origins`.

A URL says what should happen. [`test/wpt-transport.mjs`](../test/wpt-transport.mjs)
records what did, from the browser's own CDP events, as `transport` in each result.

| Field | Content |
| --- | --- |
| `document` | The origin and protocol that the test's document came by, or `null` |
| `workers` | The type and script of each worker that started |
| `sockets` | The origin and status of each WebSocket handshake, 200 on HTTP/2 and 101 otherwise |

`report` and the ledger reject a passed or failed row without this record, and any row whose
origin or protocol differs from the manifest. A test for a worker global must have
started a worker of that type with its wrapper's script.

Native runs without a certificate, such as the curated selection, leave out HTTP/2
and service worker files along with the other HTTPS ones.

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
  tests use one. Only the shards [below](#subdomains-and-proxies) list names.
- `localhost` and `127.0.0.1` count as trustworthy over plain HTTP. A test that
  expects `http:` content to be blocked as mixed content can see it load, and one
  that expects a page without a secure context gets one.
- HTTP/3 and WebTransport servers do not run.
- The pin's HTTP/2 server never sends `WINDOW_UPDATE`, so it takes 65,535 bytes per
  connection. WebSocket tests that send more stall. Chromium passes some of them
  alone because it compresses what it sends, which neither host does.

Node keeps using `web-platform.test` and its existing certificate settings.

## Subdomains and proxies

Three files have the `www` flag in their name, and wptrunner loads those from
`www.web-platform.test`. Another 89 name a proxy script (PAC) in their `pac`
metadata. [`test/wpt-sites.json`](../test/wpt-sites.json) has the names and
proxies for both.

For these shards, and those for HTTP/2, service workers and [listed tests](#tests-that-need-names), the native host runs with `WPT_NATIVE_NAMES=1` in place of
`WPT_LOOPBACK_SITES` and `WPT_NATIVE_HTTPS`. It then loads tests from
`web-platform.test`, as Node does. The runner lists the six ports of the [table
above](#https-on-the-native-host) for each of 12 names and signs a
certificate for exactly those. They are `web-platform.test`,
`not-web-platform.test` and the subdomains `www`, `www1`, `www2`, `天気の良い日` and
`élève` of both. WPT's names with two levels, such as `www1.www2`, are not listed.
No name is looked up. The [loading policy](loading-policy.md#names-and-proxies-for-fixtures)
describes what the host refuses.

No host runs a proxy script. All four in the pin were read and written down as rules
together with their SHA-256. The runner stops if a script differs, and the
planner defers a test that names any other as `proxy script without reviewed rules`.

| Script | Tests | Proxy | Hosts in the rules |
| --- | ---: | --- | --- |
| `/fedcm/support/proxy.sub.pac` | 82 | `http://127.0.0.1:8000` | `*.test` |
| `/common/proxy-all.sub.pac` | 4 | `http://web-platform.test:8000` | `*.test`, `*.wpt` |
| `/websockets/resources/https-proxy.sub.pac` | 2 | `https://web-platform.test:8443` | `*.wpt` |
| `/infrastructure/server/resources/proxy.sub.pac` | 1 | `http://127.0.0.1:8000` | `*.wpt.test`, `web-platform.test:99` |

The first two scripts send every request to the proxy. The rules do that for
the names that fixtures use and leave the rest refused. The last one also proxies any
URL that contains `:99`, and the rules do so only for `web-platform.test:99`, which
its test uses.

The native host gets the rules as `KS_FIXTURE_PROXY`. A
[preload for tests](../test/wpt-proxy.mjs) applies the same ones to the Node host.
`WPT_PAC` names the script for a manual run, and all tests of that run must
declare it. Each batch starts new hosts and stops them, so no proxy outlives it.

The summary records the names as `fixtureOrigins` on native and the script, its
hash and the rules as `proxy` on both hosts. `report` rejects a receipt where
either differs from the plan.

### Tests that need names

Nothing in the name or metadata of these tests says that they need more than one
origin or a page that is not a secure context. Their content does. `tests` in
[`test/wpt-sites.json`](../test/wpt-sites.json) lists them with the reason, and native
runs them under WPT's names.

| Issue | Tests | What `localhost` and `127.0.0.1` lack |
| --- | --- | --- |
| #495 | `/dom/events/EventListener-incumbent-global-1.sub.html`, `broadcastchannel-current.sub.html` and `broadcastchannel-incumbent.sub.html` in `/webmessaging/multi-globals/` | Subdomains |
| #510 | `/WebCryptoAPI/historical.any.worker.html` | A page that is not a secure context |
| #511 | `Transferred_objects_unusable.sub.htm`, `event.ports.sub.htm` and `without-ports/020.html` in `/webmessaging/` | Subdomains |
| #511 | `/webmessaging/postMessage_CryptoKey_insecure.sub.html` | A page that is not a secure context, and its secure popup |
| #511 | `/webmessaging/postMessage_cross_domain_image_transfer_2d.sub.htm` | Three origins, as its test names have to differ |
| #513 | `/html/browsers/browsing-the-web/navigating-across-documents/004.html` | A subdomain |

Add a test here only after reading it, and for what it needs to run rather than for a
better result. Three of the ten fail on both hosts [for another reason](wpt-495.md).
The [required checks](../.github/workflows/browser-regressions.yml) don't use this list.
They load from `127.0.0.1` and keep recording what these tests do there.

## Resumable bounded batches and scheduled CI

[Issue #476](https://github.com/mewhhaha/goose-surf/issues/476) schedules
resumable, bounded execution of all supported size-five primary shards
(15,144 on each host) in the non-blocking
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
verifies `MANIFEST.json` (`eafdc124...`) and the version-7 size-five plan
(`ceb972da...`), advances same-build checkpoints via `actions/cache` only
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

## Full sweep

The workflow [`WPT full sweep`](../.github/workflows/wpt-sweep.yml) runs every shard
of both hosts, the print tests and the same URLs on the pinned Chromium. It only
runs when someone starts it. Its results are in the [worklist](wpt-worklist.md).

```sh
# All three, 24 batches each, 10 jobs at a time.
gh workflow run wpt-sweep.yml --ref "$BRANCH"
# A trial: every 50th shard.
gh workflow run wpt-sweep.yml --ref "$BRANCH" -f every=50 -f jobs=2
# Go on with the shards that run 123 did not get to, with the build of run 123.
gh workflow run wpt-sweep.yml --ref "$BRANCH" -f after=123
# Repeat what did not pass somewhere, and one of twenty of the rest, with the same build.
gh workflow run wpt-sweep.yml --ref "$BRANCH" -f repeat_of=123
# Only the URLs of one cause in the worklist, to see what a fix gives.
gh workflow run wpt-sweep.yml --ref "$BRANCH" -f jobs=1 \
  -f only="$(python3 tools/wpt-worklist.py urls updatefound --json)"
```

One job builds Surf and deals the shards out like cards, so that each batch has a
mix of them. A batch runs its shards one after another as `wpt-shards.py run` does:
five URLs at a time, 31 seconds each, no retries, and the same checks of every
receipt. A shard that hangs is stopped after seven minutes, and the batch goes on.
When a batch runs out of time, its index lists what is left for `after`. The first
result of a URL is its first attempt whatever came of it. Repeats are kept apart.

| Artifact | Contents |
| --- | --- |
| `sweep-build` | The binaries, their digests, the commit and the batches |
| `sweep-rows-*` | One row per URL: outcome, time and the first messages |
| `sweep-raw-*` | All reports, logs and exit codes of a batch, for 90 days |
| `sweep-merged` | The rows of all batches, and the totals |

A receipt that fails a check is not dropped. Its rows are marked `unverified`, and
the totals name the shard with the reason.

### Chromium in the sweep

Chromium gets the setup that wptrunner gives Chrome at the pin. That is more than
`wpt-suite.mjs --chromium` has in the required checks, which keep theirs. Only the
sweep passes `--wpt-fixtures`, and [wpt-chromium.mjs](../test/wpt-chromium.mjs) has the
whole list of switches, which every receipt repeats.

- All names of WPT resolve to this machine, and no other name does. The `.local` names
  that WebRTC makes up are left alone.
- The certificate of WPT's server is let through by its key, in HTTPS, WSS and HTTP/2.
- Files with the `pac` flag get their proxy script. Surf has [its rules](#subdomains-and-proxies).
- Devices, permissions, FedCM and the address spaces are the fakes that the tests expect.
- Experimental web platform features are off, as in the released browser. wptrunner turns
  them on for Chrome's dev channel, so wpt.fyi can show a pass that the sweep does not have.

Both browsers have the same runner, which lacks most commands of `testdriver.js`. Tests
that need those fail on both. Two more gaps count against Chromium alone. Its headless
shell starts no drags from the runner's mouse input (125 URLs in the sweep of 1 January
2027), and nobody grants it the permission for the clipboard (34).

Chromium does not tell the runner of shared and service workers, so for those only the
results are checked and not that the worker was there. Print tests go through the
[PDF runner](print-ledger.md). With `--chromium` it prints with the browser that `CHROMIUM`
names, with the same fixtures, paper and comparison. Such a receipt proves nothing of Surf,
and `print-ledger.py` does not take it.

### From a sweep to the worklist

```sh
gh run download 123 -n sweep-merged -D out/sweep
python3 tools/wpt-worklist.py features out/MANIFEST.json out/sweep out/wpt >out/features.json
KS_HOST= node tools/wpt-probe.mjs out/wpt out/features.json >out/surf.json
CHROMIUM=... node tools/wpt-probe.mjs out/wpt out/features.json --chromium >out/chromium.json
(cd out/wpt && python3 wpt web-features-manifest -p ../web-features.json)
python3 tools/wpt-worklist.py write out/MANIFEST.json out/sweep out/wpt \
  --probe out/surf.json --reference out/chromium.json --features out/web-features.json \
  --repeats out/repeats --test262 out/262-node.json out/262-native.json \
  --receipts docs/wpt-ledger-{479,487-differences,488-differences,490,489}.json \
  --reasons docs/wpt-487.tsv docs/wpt-488.tsv
```

`wpt-probe.mjs` opens one page and asks the browser which interfaces, properties,
values, selectors and at-rules it knows, out of those that the failing tests use. That
tells a missing feature from a wrong one. [wpt-causes.json](../tools/wpt-causes.json)
has the causes that a person wrote down, with what to do about them. Add to it when a
group in the worklist turns out to have one. `wpt-worklist.py explore` prints the
groups with examples.

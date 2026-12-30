# Pinned WPT JavaScript-shell (`.any.js`) variants

[Issue #479](https://github.com/mewhhaha/goose-surf/issues/479) adds a standalone
JavaScript-shell execution environment, runner (`tools/wpt-jsshell.mjs`), and
unified ledger importer (`tools/wpt-ledger.py --jsshell`) for the **80 pinned
`.any.js` JS-shell URLs** deferred by `tools/wpt-shards.py` (`global == "jsshell"`).

The historical size-five shard plan (`767d3a0d...`) and historical conformance
archive (`docs/wpt-conformance/summary.json`) remain byte-identical.

## Shell execution identity (no Window or Worker wrapper)

Each `.any.js` JS-shell URL runs inside a fresh, document-less `out/ks-engine`
process committed in JS-shell mode (`K.enterJsShell` / `K.jsShellRun` via CDP
`Kitesurf.runJsShell` in `host/jsshell.mjs`), hosted identically on both Node
(`host/ks-serve.mjs`) and native (`out/ks-serve` with `KS_FIXTURE_ORIGINS`):

- `Object.getPrototypeOf(globalThis) === Object.prototype`
- `window`, `document`, `Window`, `Document`, `WorkerGlobalScope`,
  `DedicatedWorkerGlobalScope`, `SharedWorkerGlobalScope`,
  `ServiceWorkerGlobalScope`, `navigator`, `location`, `fetch`,
  `EventTarget`, and `addEventListener` are all absent from `globalThis`
- `self === globalThis` and `self.GLOBAL` exposes
  `isWindow() === false`, `isWorker() === false`,
  `isShadowRealm() === false`, and `isJsshell() === true`
- Unmodified WPT `resources/testharness.js` selects `ShellTestEnvironment`
- All script loads and dynamic `import()` / `import.source()` requests (used by
  the 15 `wasm/jsapi/esm-integration` tests) pass through the host's loopback
  `PageNetwork` stack, preserving the `#95` loading policy and rejecting `file:`
  URLs and unauthorized origins

Both `tools/wpt-jsshell.mjs --audit` and `tools/wpt-ledger.py --jsshell`
independently verify all 20 shell-identity invariants, exact pinned source
blobs, executed `// META: script=...` lists, named assertion rows, subtest
histograms, uncaught error handling, and first-attempt (`attempt: 1`) provenance.
Substituting a `Window`, `Worker`, or `ShadowRealm` wrapper or a non-`jsshell`
URL (such as `.any.html`) is strictly rejected.

## First-attempt results across all 80 pinned URLs

Tested on clean commit `4a4837170c66f6d62b639c2b8ceac34a25c41328`
(Git tree `71edd22f6e26d8aad3cb92757f6ec21db67ba14c`) against pinned WPT
`ed5a113c628a2fe255aad1861b2b6e6c230b1817` (v9 manifest SHA-256
`eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`), once per URL,
31-second deadline, zero retries:

| Host | Artifact SHA-256 | Engine SHA-256 | Pass | Fail | Timeout | Harness error | Setup error | Named assertions |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Node (`host/ks-serve.mjs`) | `d856882f...` | `2538372f...` | 80 | 0 | 0 | 0 | 0 | 1,116 / 1,116 |
| Native (`out/ks-serve`) | `6f421c1f...` | `2538372f...` | 80 | 0 | 0 | 0 | 0 | 1,116 / 1,116 |

| Subgroup | URLs | Node pass | Native pass | Named assertions |
|---|---:|---:|---:|---:|
| `wasm/jsapi` (`interface`, `prototypes`) | 2 | 2 | 2 | 77 |
| `wasm/jsapi/constructor` | 6 | 6 | 6 | 347 |
| `wasm/jsapi/esm-integration` | 15 | 15 | 15 | 34 |
| `wasm/jsapi/exception` | 6 | 6 | 6 | 22 |
| `wasm/jsapi/function` | 4 | 4 | 4 | 16 |
| `wasm/jsapi/gc` | 3 | 3 | 3 | 36 |
| `wasm/jsapi/global` | 5 | 5 | 5 | 145 |
| `wasm/jsapi/instance` | 5 | 5 | 5 | 142 |
| `wasm/jsapi/js-string` | 3 | 3 | 3 | 46 |
| `wasm/jsapi/jspi` | 3 | 3 | 3 | 21 |
| `wasm/jsapi/memory` | 11 | 11 | 11 | 72 |
| `wasm/jsapi/module` | 6 | 6 | 6 | 49 |
| `wasm/jsapi/table` | 7 | 7 | 7 | 95 |
| `wasm/jsapi/tag` | 4 | 4 | 4 | 14 |
| **Total** | **80** | **80** | **80** | **1,116** |

## Verified v2 receipts and reproduction

Normalized version-2 receipts are checked in at [wpt-ledger-479.json](wpt-ledger-479.json)
(SHA-256 `d7fc3eb5233affa504a420dd2a71542dda4ffdd20d88d66c5d60a9e35852f7d8`,
content SHA-256 `e26a80d64d318387359c652ba6f0e18755e3b4af6074933088e0bbc6c41715d4`).

```sh
# 1. Offline unit + live Node/native shell identity, ESM-Wasm, negative controls and #95 checks
node tools/test-wpt-jsshell.mjs
python3 -B tools/test-wpt-ledger.py JsShellLedger -v

# 2. Run all 80 exact pinned JS-shell URLs on Node and native hosts
WPT_SRC="$PWD/out/wpt" node tools/wpt-jsshell.mjs --run out/MANIFEST.json --host node --out out/jsshell-node.json
WPT_SRC="$PWD/out/wpt" node tools/wpt-jsshell.mjs --run out/MANIFEST.json --host native --out out/jsshell-native.json

# 3. Ingest into the unified current-tree ledger and verify byte-identical replay
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/ledger-479 \
  --snapshot out/snapshot-479.json \
  --jsshell out/jsshell-node.json \
  --jsshell out/jsshell-native.json

python3 -B tools/wpt-ledger.py out/MANIFEST.json out/ledger-479-replay \
  --receipts docs/wpt-ledger-479.json

python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json \
  --ledger out/ledger-479-replay > out/conformance-479.json

python3 -B tools/wpt-conformance.py --current-tree \
  --manifest out/MANIFEST.json \
  --ledger out/ledger-479-replay \
  --verify out/conformance-479.json
```

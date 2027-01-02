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

## Full sweep of one build

The [full sweep](wpt-shards.md#full-sweep) has its own files, because three browsers and
72,935 URLs each would make a receipt of some 60 MB. [outcomes.json](wpt-sweep/outcomes.json) has the
first attempt of every URL on Node, native and Chromium, [repeats.json](wpt-sweep/repeats.json)
what a second run changed, and the [worklist](wpt-worklist.md) what they amount to. The
sections below are first attempts at earlier builds, and stay as they were.

```sh
python3 tools/wpt-worklist.py outcomes out/MANIFEST.json /css/css-grid/
```

## Issue #480 · Native HTTPS first attempts

[Build `b0945386`](https://github.com/mewhhaha/goose-surf/commit/b094538618e1c1ac26943cf6c447d4c08c6ac5d2)
ran every `.https.` URL that native had deferred, on both hosts, at WPT
`ed5a113c628a2fe255aad1861b2b6e6c230b1817`. The [14,516 receipts](wpt-ledger-480.json)
hold one first attempt per URL and host, with a 31-second deadline and no
retries. They cover the 7,255 URLs counted in
[#480](https://github.com/mewhhaha/goose-surf/issues/480) and three more
testharness files that [plan version 4](wpt-shards.md#plan-and-reproduce-the-sample)
adds.

| Host | URLs | Pass | Fail | Timeout | Harness error | Unrun |
|---|---:|---:|---:|---:|---:|---:|
| Node | 7,258 | 1,775 | 3,969 | 402 | 1,112 | 0 |
| Native | 7,258 | 1,412 | 4,164 | 567 | 1,115 | 0 |

| Type | URLs | Node pass | Native pass |
|---|---:|---:|---:|
| testharness | 6,928 | 1,720 | 1,357 |
| reftest | 287 | 18 | 18 |
| crashtest | 43 | 37 | 37 |

The native host [verified the fixture certificate](wpt-shards.md#names-on-the-native-host)
for each connection. No result on either host reports a network error. Most failures are
on both hosts and come from features neither has, such as CSS Layout and Paint
worklets, WebNN and WebUSB. Six URLs pass only on native and 369 only on Node.

| Passes only on Node | URLs |
|---|---:|
| Web Crypto algorithms that native lacks or computes more slowly | 171 |
| Plain HTTP on `localhost`, which counts as trustworthy, is not blocked as mixed content | 100 |
| Fixtures that contact a subdomain, which native refuses | about 97 |
| `secure-connection-start-non-zero.https.html`, fixed below | 1 |

These results stay as failures. The subdomain count includes files classified
by their source, and some of those also depend on trustworthy `localhost`.

Six shards per host went through `wpt-shards.py run` and `report`. The other
7,228 URLs ran as batches of up to 200 with `test/wpt-suite.mjs`, four workers
per host and both hosts at once. The machine was busy with other work, with a
load average between 12 and 60 on 16 threads, which can turn slow tests into
timeouts. Each host ran in its own network namespace with only a loopback
interface, so names outside the fixtures did not resolve. Thirty-one of these
URLs had been tried earlier on an uncommitted build to test the runner.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/ledger-480 \
  --receipts docs/wpt-ledger-480.json
python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json --current-tree \
  --ledger out/ledger-480 >out/conformance-480.json
```

Replay reproduced the coverage, receipts and summary byte for byte. The receipt
SHA-256 is `d0876c906875bacff5e886353b7b39f120000cf7e1d9fc7c9cbcf3d25ba6b34a`.
The other 126,376 URLs per host are unrun in this snapshot.

The run found one defect in the native host. Its clock counts whole
milliseconds, so `secureConnectionStart` was 0 for a connection that began
with the navigation, as if it were not secure.
[Build `40841ca8`](https://github.com/mewhhaha/goose-surf/commit/40841ca88ecb51f83072f6351b11e575f64e4014)
fixes it. The 45 HTTPS files that concern navigation or resource timing ran
once more per host on that build, and [their receipts](wpt-ledger-480-timing.json)
are separate. Only the native result of that file changed, from fail to pass.
Both hosts pass 15 of 45. The engine and host hashes are the same for both
builds because the page scripts are in `out/assets`. Tell them apart by commit.

## Issue #486 · Subdomain and proxy first attempts

[Build `2b5168fa`](https://github.com/mewhhaha/goose-surf/commit/2b5168fa8a3174d4bd64e457574e20f027776062)
ran the 92 URLs of [#486](https://github.com/mewhhaha/goose-surf/issues/486) on both
hosts at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Before [plan version
5](wpt-shards.md#plan-and-reproduce-the-sample) the planner deferred them. The
[184 receipts](wpt-ledger-486.json) hold one first attempt per URL and host, with
a 31-second deadline and no retries.

| Fixtures | URLs | Pass | Fail | Harness error |
|---|---:|---:|---:|---:|
| `www` flag | 3 | 2 | 0 | 1 |
| PAC, outside of FedCM | 7 | 7 | 0 | 0 |
| PAC, FedCM | 82 | 1 | 79 | 2 |
| **Total** | **92** | **10** | **79** | **3** |

The counts hold for Node and for native. All 92 URLs also have the same
assertion results on both.

No host runs a proxy script. Its [reviewed rules](wpt-shards.md#subdomains-and-proxies)
stand in for it, and for the two that proxy every request they cover only the
names that fixtures use. The routing works for the rules of all four scripts and
for the subdomain. What fails comes later, and these results stay as they are.

- Neither host has the Federated Credential Management API. In 75 files at least
  one assertion says `FedCM is not supported`. `fedcm-resolve-side-effects.https.html`
  passes without it.
- Two FedCM files and `/cookies/size/attributes.www.sub.html` end with a harness
  error, because the runner's test driver lacks `get_fedcm_dialog_type()` and
  `delete_all_cookies()`.

The 34 shards per host went through `wpt-shards.py run` and `report` in a network
namespace that had only a loopback interface. The machine was busy with other
work, with a load average of about 45 on 16 threads.

All 92 URLs had run on two builds before, with the same outcome for every URL and
host: [`93154aeb`](https://github.com/mewhhaha/goose-surf/commit/93154aeb54f7659a722120902735473cea5c5b8d)
and [`e0b2ef9c`](https://github.com/mewhhaha/goose-surf/commit/e0b2ef9cff9ef36f34915c464a11fe9e1cdd4099).
They ran again because review made both hosts refuse unsafe ports for every load.
Six had also been tried on uncommitted builds to test the runner.

One of the six, `request-bad-port.any.html`, had failed on both hosts and showed
a defect. An empty cross-origin response in `no-cors` mode was a network error if
its type was HTML, XML, JSON or plain text. The check for opaque responses now
lets it through, as Chromium does. All three complete runs have that fix.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/ledger-486 \
  --receipts docs/wpt-ledger-486.json
python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json --current-tree \
  --ledger out/ledger-486 >out/conformance-486.json
```

Replay reproduced the coverage, receipts and summary byte for byte. The receipt
SHA-256 is `2109846605c556c3887af3c488f2f9e45d5433510a06dcb9b5422cc486016e25`.
The other 133,542 URLs per host are unrun in this snapshot.

## Issue #485 · Protocols from the manifest

[Build `eb067e72`](https://github.com/mewhhaha/goose-surf/commit/eb067e7211f5cf6d74af092366200d58f4c228d6)
ran the URLs of [#485](https://github.com/mewhhaha/goose-surf/issues/485) on both hosts
at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Before [plan version 6](wpt-shards.md#protocols)
the planner deferred all 823 for their protocol. The [1,682 receipts](wpt-ledger-485.json)
hold one first attempt per URL and host, with a 31-second deadline and no retries.

| Server | URLs | Node pass | Native pass |
|---|---:|---:|---:|
| HTTPS | 538 | 502 | 501 |
| HTTP/2 | 284 | 213 | 214 |
| HTTP/3 | 1 | unavailable | unavailable |
| **Total** | **823** | **715** | **715** |

| Host | Run | Pass | Fail | Timeout | Harness error |
|---|---:|---:|---:|---:|---:|
| Node | 822 | 715 | 94 | 12 | 1 |
| Native | 822 | 715 | 94 | 12 | 1 |

The manifest's flags give six more HTTPS URLs than the 532 that the issue counts.
`/websockets/binary/001.html?wpt_flags=websocket-h3` stays deferred as `HTTP/3
unavailable`, because neither host has HTTP/3. The receipts also have the 19 other
URLs that share a shard with these. Both hosts pass 12 of them.

Each row was checked against what the browser reported, and `report` accepted all
1,682. The [transport record](wpt-transport-485.jsonl) has the protocol, the workers
and the socket handshakes of every row.

| What the browser reported, the same on both hosts | URLs |
|---|---:|
| The document came by HTTP/2 from port 8446 | 284 |
| The document came by HTTP/1.1 from port 8443 | 538 |
| The test's script ran in a service worker | 543 |
| The test's script ran in a dedicated worker, over HTTP/2 | 74 |
| The test's script ran in a shared worker, over HTTP/2 | 14 |

The four service worker files that had run before, over plain HTTP, now run over HTTPS
and pass on both hosts again: `microtasks/serviceworker.any.serviceworker.html` and the
`object`, `resolve` and `url` files of `import-meta` with `.any.serviceworker-module.html`.

What fails stays as it is. 103 URLs fail on both hosts. The pinned Chromium ran the
111 that failed somewhere, once and with the same deadline.

| Cause | Node | Native | Chromium 159 |
|---|---:|---:|---:|
| No `WebSocketStream` or `WebSocketError` | 45 | 45 | 20 of 45 |
| No preloads or timing from Early Hints | 27 | 26 | 24 of 27 |
| Sockets that send more than the [HTTP/2 server takes](wpt-shards.md#names-on-the-native-host) | 6 | 6 | 4 of 6 |
| Five other HTTP/2 files | 5 | 5 | 4 of 5 |
| `/websockets/cookies/007.html?wss&wpt_flags=https` | 1 | 1 | 1 of 1 |
| Tests in a service worker | 23 | 24 | 21 of 27 |
| **Total** | **107** | **107** | **74 of 111** |

- Most tests that fail in a service worker check features that the hosts lack anywhere,
  such as `owning` streams and `URLPattern.generate()`.
- Only native fails four of them, which send or read unusual header bytes or use a name
  with a trailing dot. Only Node fails three: `delivery-type.tentative` and the `default`
  and `wss` variants of `third-param-ignored`. Those two pass only sometimes on Node, and
  the Node host of `main` does the same.
- Node's HTTP/2 library lets invalid Early Hints through, so only Node fails
  `invalid-headers-in-early-hints.h2.window.html`.

The runs found four defects in the hosts' sockets. Each is fixed, with a check in
[`test/http2.mjs`](../test/http2.mjs).

- Native closed with code 1000 when a page gave none. The code is now absent, and both
  ends see 1005.
- Native kept the cookies of a handshake only when the header was written in lower
  case, and Node kept only the first of several.
- Native sent no `error` event before an unclean close.
- Neither host sent the credentials in a socket's URL.

The review found another defect, which these 822 URLs do not show. Native waited until
the deadline when an HTTP/2 answer ended just as the host paused its reading. The
`bursts` check in the same file covers it.

The 217 shards per host went through `wpt-shards.py run` and `merge` in network
namespaces that had only a loopback interface, in three batches per host. An earlier
start of this run was stopped and discarded, because a new WPT checkout took more than a
minute to start its server and broke the first shard of each batch. All shards then ran
again from the beginning, and nothing of the stopped run is in the receipts.

The receipts replace those of build `db35a268`, where each host passed 714. Since then the
outcome changed for one URL on native and five on Node.

- Four timeouts became passes: `interleaved-cursors-small` and
  `nested-cloning-large-multiple` on Node, and `encodeInto-tail-unmodified` on both hosts.
- The two variants of `third-param-ignored` above went from pass to fail on Node.

These runs used Node 26.7. CI uses Node 24.22, where every WebSocket over HTTP/2 failed
until a fix after `db35a268`. A repeat with that fix on Node 24.22.3, before the review and
outside of these receipts, passed 717 of the 822.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/ledger-485 \
  --receipts docs/wpt-ledger-485.json
python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json --current-tree \
  --ledger out/ledger-485 >out/conformance-485.json
```

Replay reproduced the coverage, receipts and summary byte for byte. The receipt
SHA-256 is `36c2e2b2fdcdee65ee52ec3ba2fae1ca62d87e1384eb549600a33578a57840c3`. The transport record comes from the merged `report.json`.

```sh
jq -c '[.hosts | to_entries[] | .key as $host | .value.results | to_entries[]
  | {url: .key, host: $host} + .value.transport] | sort_by(.url, .host)[]' \
  report.json >docs/wpt-transport-485.jsonl
```

The other 132,793 URLs per host are unrun in this snapshot.

## Issues #495, #510, #511 and #513 · Tests that need more than one origin

[Build `e04949ce`](https://github.com/mewhhaha/goose-surf/commit/e04949ce75fb88551f6376ca7251bcaf56fab0b3)
ran the eleven files of these issues on both hosts at WPT
`ed5a113c628a2fe255aad1861b2b6e6c230b1817`. [Plan version
7](wpt-shards.md#prepare-the-pinned-suite) gave native the names that ten of them need. Node
had them before. The [140 receipts](wpt-ledger-510.json) hold one first attempt per URL
and host for 70 URLs, with a 31-second deadline and no retries.

| Issue | File | Node | Native | Chromium 159 |
|---|---|---|---|---|
| [#510](https://github.com/mewhhaha/goose-surf/issues/510) | `/WebCryptoAPI/historical.any.worker.html` | PASS 3/3 | PASS 3/3 | PASS 3/3 |
| [#511](https://github.com/mewhhaha/goose-surf/issues/511) | `/webmessaging/Transferred_objects_unusable.sub.htm` | PASS 2/2 | PASS 2/2 | PASS 2/2 |
| #511 | `/webmessaging/event.ports.sub.htm` | PASS 2/2 | PASS 2/2 | PASS 2/2 |
| #511 | `/webmessaging/postMessage_CryptoKey_insecure.sub.html` | PASS 1/1 | PASS 1/1 | PASS 1/1 |
| #511 | `/webmessaging/postMessage_cross_domain_image_transfer_2d.sub.htm` | PASS 3/3 | PASS 3/3 | PASS 3/3 |
| #511 | `/webmessaging/without-ports/020.html` | PASS 1/1 | PASS 1/1 | PASS 1/1 |
| [#513](https://github.com/mewhhaha/goose-surf/issues/513) | `/html/browsers/browsing-the-web/navigating-across-documents/004.html` | PASS 1/1 | PASS 1/1 | PASS 1/1 |
| [#495](https://github.com/mewhhaha/goose-surf/issues/495) | `/dom/events/EventListener-incumbent-global-1.sub.html` | TIMEOUT 0/1 | TIMEOUT 0/1 | PASS 1/1 |
| #495 | `/domparsing/innerhtml-05.xhtml` | FAIL 0/1 | FAIL 0/1 | FAIL 0/1 |
| #495 | `/webmessaging/multi-globals/broadcastchannel-current.sub.html` | FAIL 0/1 | FAIL 0/1 | PASS 1/1 |
| #495 | `/webmessaging/multi-globals/broadcastchannel-incumbent.sub.html` | FAIL 0/1 | FAIL 0/1 | PASS 1/1 |

The Chromium column comes from a separate run with the same server and names, outside of
the receipts. The four files of #495 stay as they were. [Their analysis](wpt-495.md) has
the reasons.

Seven files pass. While reading them, two defects turned up that both hosts had and
that these files don't show. Both are fixed, with checks in [`test/fixture-origins.mjs`](../test/fixture-origins.mjs)
and [`test/leaving-requests.mjs`](../test/leaving-requests.mjs) that fail on the build before.

- A page counted as a secure context for its own address alone. An `https:` or
  `localhost` frame in an `http:` page had `crypto.subtle`, and so did its workers. Every
  page above it counts now. Pages on `localhost` keep what they had.
- `unload` never fired in a document that another process replaced, so `004.html`
  passed without running its handler. It fires now. In a traversal within one origin, a
  navigation from that handler used to win over the traversal. From when a page hears
  that it goes away until the next one is there, it can't navigate, stop the navigation,
  write over it, add to the history or open a window, also not from a timer or a message.
  A page hears it before the documents in its frames.

The other 59 URLs share a shard with these files or with the eight that do show the
defects: five in `/secure-contexts/`, `/service-workers/service-worker/data-iframe.html`,
and `ignore-opens-during-unload.window.html` and
`bailout-side-effects-ignore-opens-during-unload.window.html` in
`/html/webappapis/dynamic-markup-insertion/opening-the-input-stream/`. A comparison
outside of the receipts gave both hosts WPT's names. There the build before the fixes
failed all eight on both, and the fixed one passed them. Three of eight runs of
`ignore-opens-during-unload.window.html` met the 12-second deadline of that comparison
after nine of its twelve assertions had passed.

| 70 URLs | Pass | Fail | Timeout | Harness error |
|---|---:|---:|---:|---:|
| Node | 61 | 4 | 5 | 0 |
| Native | 45 | 7 | 17 | 1 |

- The sixteen that pass only on Node ran from `localhost` on native. That is a secure
  context even over HTTP, and has no subdomains. They stay in their shards, and
  their results stay as they are.
- Three more fail on both hosts because a page reaches into one of another origin
  after both set the same `document.domain`, as in #495.
- The two `nested-data-url-iframe` files time out on both hosts. They wait for a popup
  from a `data:` frame that never answers, as before.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/ledger-510 \
  --receipts docs/wpt-ledger-510.json
python3 -B tools/wpt-conformance.py --manifest out/MANIFEST.json --current-tree \
  --ledger out/ledger-510 >out/conformance-510.json
```

Replay reproduced the coverage, receipts and summary byte for byte. The receipt
SHA-256 is `69544699be333eb209a4f08ab30cceea0733f203e55af47fe1828679b245283b`.
The other 133,564 URLs per host are unrun in this snapshot.

## Issue #495 · Frame globals and opaque XML

[First attempts](wpt-ledger-495.json) on [`b1cf4d59`](https://github.com/mewhhaha/goose-surf/commit/b1cf4d59c75102e666b53f92251a39a3dfc25304) retain one TIMEOUT (#206 ID 34) and three FAIL (40, 174–175) on each Surf host. Chromium 1259 passed 34 and 174–175. All three denied the opaque XML document read in 40. The [four-URL analysis](wpt-495.md) separates the #95/#486 gates from the two fixed same-origin channel defects. A [later run](#issues-495-510-511-and-513--tests-that-need-more-than-one-origin) with WPT's names on native has the same four outcomes. The 31-second runs had no retries. The other 133,630 URLs per host are unrun in this snapshot.

## Issue #508 · HTML/DOM IDL first attempts

The [initial run](wpt-ledger-508.json) on [`23b2a25c`](https://github.com/mewhhaha/goose-surf/commit/23b2a25cc9c8bc1772547e010cd002616ac8a02b)
and the [review run](wpt-ledger-527.json) on [`76846917`](https://github.com/mewhhaha/goose-surf/commit/76846917879732789025479a200c5b3eed0c932a)
produced the same counts at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`.
The review run used a 31-second deadline and zero retries. The HTTPS rows below
are the exact query strings for `/html/dom/idlharness.https.html`.

| URL or query | Node | Native | Chromium 1259 |
|---|---:|---:|---:|
| `?include=(Document\|Window)` | 296/298 | Unrun | 296/298 |
| `?include=HTML.+` | 3,908/3,979 | Unrun | 3,815/3,979 |
| `?exclude=(Document\|Window\|HTML.+)` | 1,784/1,878 | Unrun | 1,777/1,878 |
| `/html/dom/idlharness.any.worker.html` | 808/808 | 808/808 | 800/808 |

All three HTTPS URLs remain **fail**. Of 508 original failures, 167 remain.
All 167 also failed in Chromium, leaving zero of the original 333 Surf-only
failures. Native HTTPS remains unrun under [#480](https://github.com/mewhhaha/goose-surf/issues/480).
Replay each run separately with `--receipts` and a fresh output directory.
The review receipt records the tested tree, builds and input digests.

## Competing frame navigation follow-up

For [#512](https://github.com/mewhhaha/goose-surf/issues/512), [build `7bde7777`](https://github.com/mewhhaha/goose-surf/commit/7bde7777392c78bf3ed0fc82f5749376af4acd6c) passed `005.html` through `008.html` in `/html/browsers/browsing-the-web/navigating-across-documents/` on Node, native and Chromium 161. Each URL passed its one assertion on the first attempt. In `007.html`, the target frame delivered `href` without the competing `click` message.

The [eight Surf receipts](wpt-ledger-512.json) belong to a separate local run at the pinned revision below. Run the ledger with `--receipts docs/wpt-ledger-512.json` in a fresh output directory. The [original shard results](wpt-shards.md) and historical counts above remain unchanged.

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

## Issue #493 · Text-decoration, ruby and emphasis first attempts

[Local receipts for #493](wpt-ledger-493.json) cover Surf `fa2ae86cd21ac8021c47eaedd662cd46ca819baf`
(tree `31489ed4212295599499ddecff12173b3ea7e6b4`) at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`
for all 15 `#206` F3 reference URLs (IDs 13–27). Each host ran with `ONCE=1 VERIFY_MANIFEST=1`,
a 31-second deadline, zero retries and zero lost contexts; Chromium headless shell 1259
(`160.0.8195.19`) scored 0/15 on the same selection.

| Host | Selected | Attempted | Pass | Fail | Unsupported | Timeout or setup error |
|---|---:|---:|---:|---:|---:|---:|
| Node | 15 | 15 | 6 | 9 | 0 | 0 |
| Native | 15 | 15 | 6 | 9 | 0 | 0 |

All six ruby placement references (`text-emphasis-ruby-{001,002,003,003a,004,004a}.html`)
flipped from `FAIL` to byte-equal `PASS` on both Surf hosts (with and without CJK fonts).
The remaining nine failures are verified Chromium-shared fixture discrepancies kept visible
without expectation edits (see [text-emphasis.md](text-emphasis.md)). The engine SHA-256 was
`8531f80c5fb72c5bc6edda124e2cbf84d7a1ebd6d0700ce28a790fb618c8abe6` and native host SHA-256 was
`17e67e35a736508ffc2ce3cd12bd9b736a26f7e0376b8a34e2cb5cd3f4b46960`.

[Review receipts for #493](wpt-ledger-493-review.json) record the same 15 URLs after
the nested emphasis, empty annotation and sideways fixes in `bce8e011981097e2389d03f11288404f990b9d9c`.
Both hosts again passed the six ruby references byte for byte and failed the other nine
on their first attempts, with no retries or lost contexts. The new receipts include
the build hashes and replay to the same coverage as the original run.

## Issue #481 · Print-reftest first attempts

[Local receipts for #481](wpt-ledger-481.json) (version 2 normalized envelope) cover Surf
`d276e609edc17f11853c78b3d5e419a5efbb8335` (tree `ef066ebb7fae544f12f0073d35c82d6372f0b749`)
at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. Keep this run separate from the
historical #204 sample (`docs/print-ledger.md`). With scripted `testdriver.js` support in
[`test/print-testdriver.mjs`](../test/print-testdriver.mjs) and version 4 receipts in
[`tools/print-ledger.py`](../tools/print-ledger.py), all 456 pinned `print-reftest` URLs
executed on both hosts with 456/456 identical PDFs, 96 dpi rasters, and verdicts.

| Host | Selected | Exercised | Pass | Fail | Unsupported | Timeout or error |
|---|---:|---:|---:|---:|---:|---:|
| Node | 456 | 456 | 395 | 61 | 0 | 0 |
| Native | 456 | 456 | 395 | 61 | 0 | 0 |

`/infrastructure/reftest/testdriver-print.html` passed on both hosts (`2` vs `2` pages,
identical PDF SHA-256 `1ca6328858b51b39b981d1cba2ae15285666cfac1e06c7f6a4ca4544e9ab6fe3`).
Both deliberate infrastructure negative controls (`reftest_match_fail-print.html` and
`reftest_mismatch_fail-print.html`) remained `FAIL`. See [the #481 print report](print-ledger-481.md),
[current-tree non-pass differences](print-reftest-differences-481.tsv), and
[per-URL PDF digests](print-evidence-481.tsv). The engine SHA-256 was
`2538372ff8f08e52ba192ccd0350fd0b336d0d249b8da86cbb0591ddd35dfd02`.

## Ordered and unordered list editing follow-up

For [#500](https://github.com/mewhhaha/goose-surf/issues/500), [build `3fc072c8`](https://github.com/mewhhaha/goose-surf/commit/3fc072c806319dea2fe06fe210e0e217278ba12f) ran 14 exact URLs on Node and native at the WPT pin above. The two hosts returned identical results on attempt 1 with a 31-second deadline and no retries. Each passed 10 URLs and failed four. The [28 version 2 receipts](wpt-ledger-500.json) include both builds and source digests. Replay them with `--receipts docs/wpt-ledger-500.json` in a fresh output directory, separate from the historical sample.

| Pinned editing test | Node and native, each | Chromium 160.0.8195.19 |
|---|---:|---:|
| `insertorderedlist.html?1-1000` | 844/1000 | 767/1000 |
| `insertorderedlist.html?1001-last` (#206 ID 66) | 644/761 | 600/761 |
| `insertunorderedlist.html?1-1000` (72) | 828/1000 | 766/1000 |
| `insertunorderedlist.html?1001-2000` (73) | 873/1000 | 800/1000 |
| `insertunorderedlist.html?2001-last` | 65/65 | 55/65 |
| `insert-list-items-in-table-cell.html` | 112/112 | 110/112 |
| Selection preservation, four variants | 92/92 | 92/92 |
| List crashtests, URLs | 4/4 | 4/4 |

IDs 66, 72 and 73 retain all 416 failures on each Surf host.

- **410 value queries** expect an empty string (114, 170 and 126 respectively). Surf and Chromium return boolean strings, as required by other rows in the same data files and the table-cell tests. The sibling ordered-list URL has another 156 empty-string misses outside the issue scope.
- **Four list state queries** expect false after converting a selection from the outer item into a nested list. The pinned `editing/include/implementation.js` returns true for all four resulting trees, as does Surf. Eight pre-command checks expect true for the same selected content. For the two cases with trailing text the whole trees match. In the other two, the unselected `baz` item is in a separate list after conversion. Chromium passes the four post-command checks and fails all eight pre-command checks.
- **Two initial CSS state queries** expect false after the runner has explicitly enabled `styleWithCSS`. Chromium also fails both. See [#501](https://github.com/mewhhaha/goose-surf/issues/501).

## Issue #491 · Grid first attempts

On Surf `f14a86ee2091708e9825189fc43e870f71919d52`, the [Grid audit](grid-acceptance.md#intrinsic-track-sizing-content-baselines-and-orthogonal-subgrids)
recorded the same results on Node and native. All five adjacent controls passed.
All nine #206 URLs failed, including eight reference mismatches and one
track-sizing test with 37/42 passing assertions. The [28 receipts](wpt-ledger-491.json)
cover only this selection. Replay with `--receipts docs/wpt-ledger-491.json`
in a fresh output directory to keep the 133,620 unrun URLs per host separate
from the historical sample.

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

## Issue #516 · Accessible names

On Surf `def2eb31758446a8d9ea3917464728627876e415` at WPT
`ed5a113c628a2fe255aad1861b2b6e6c230b1817`, the first local
[browser pilot](wpt-accessibility-mappings.md#local-browser-pilot) on each
host matched Chromium 1259 on 21/21 roles, 21/21 names and 21/21 descriptions.
Both CDP and Classic returned `From hostLabel 1` for `adjacent-inline`.

Neither host ran any of the 301 `aamtest` URLs. All 301 remain
`unavailable-platform-api` per host, with zero passes and no change to
the historical totals.

## Issue #503 · Form control defaults first attempts

[Local receipts for Issue #503](wpt-ledger-503.json) cover Surf `2526af1c1d6621c913ef605ca6ebf60d72f645c4`
(tree `37653cf66060ddbac943c2229b95f705f687bb81`) at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`.
Keep this run separate from the historical sample. Both Surf hosts ran all three `#206` IDs 106–108 URLs
plus eleven sibling textarea, listbox and select rendering URLs on attempt 1 (`ONCE=1`, `VERIFY_MANIFEST=1`,
31-second deadline, zero retries, zero lost contexts).

| Host | Selected | Pass | Fail | Timeout or error |
|---|---:|---:|---:|---:|
| Node | 14 | 11 | 3 | 0 |
| Native | 14 | 11 | 3 | 0 |
| Chromium 1259 (`160.0.8195.19`) | 14 | 8 | 6 | 0 |

Both Surf hosts agreed by name on all 14 URLs: all eleven sibling textarea/listbox/select cases passed,
while `#206` IDs 106–108 preserved their truthful outcomes matching stock Chromium 1259:
`resets.html` (`410/411`, shared `<textarea> - overflow` `auto` vs `visible`),
`select-as-listbox-default-styles.tentative.html` (`151/184` vs Chromium `150/184`, all 33 Surf misses matching Chromium's UA listbox widget defaults),
and `customizable-combobox-option-attributes.html` (`0/1` on Surf and stock Chromium 1259; `1/1` only under Chromium's experimental `AppearanceBase`/`CustomizableCombobox` flags).
The engine SHA-256 was `30deba6344dfb95383501d288c966833c65fa3a6deb98e5cd22ffd9cc44b9a24`,
Node host SHA-256 `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`, and
native host SHA-256 `6f421c1fe2641713cb2043258a2703f57318e9b8983d5bdd7cdcad1d04ce9c65`.

### Review of PR #531

[Review receipts](wpt-ledger-503-review.json) record the same 14 URLs at Surf
`1eb3b381036e956670f2309be68a18555876946d` (tree `a9a8f12ce91b0f006dcc5ed4339026dd61d1f60b`).
The runner used the same pin and deadline on a private loopback network with
`VERIFY_MANIFEST=1` and `ONCE=1`. Both hosts passed 11/14 on the first attempt,
with zero retries and zero lost contexts. All 35 failing assertions matched
stock Chromium 1259 by name and message. The select size, option padding and
accessibility fixes are covered separately in `test/form-control-defaults.mjs`.

The ledger imported both result and summary pairs. Replaying the review
receipts reproduced all three exports byte for byte. The original and review
runs have identical `coverage.jsonl` (SHA-256
`6fc22cfe8005b4529acf3f053e7043dae045e498a364a424613098e4938106c6`).

## Issue #507 · Formatting across editing commands

For [#507](https://github.com/mewhhaha/goose-surf/issues/507), the [20 version 2 receipts](wpt-ledger-507.json)
record review build [`701d4d01`](https://github.com/mewhhaha/goose-surf/commit/701d4d01e5b7e0cdf53d2f009a0936423a9a2a88)
against the same WPT pin as baseline `2fec51cc`. Both hosts ran each exact
`/editing/run/multitest.html` variant once with a 31-second deadline, two workers,
no retries and no lost contexts. All ten URLs still fail on each host.
Node and native returned identical results, with 13 newly passing assertions
and no lost passes. Chromium 159.0.8154.6 was unchanged.

The review build includes main through `ee7d9f63`. Both result files match
the [original run](https://github.com/mewhhaha/goose-surf/blob/c8efd231ac9ee8eb2d606ad876d1a0f2b697d930/docs/wpt-ledger-507.json)
on `637b5137` byte for byte. The loaded editing asset has SHA-256
`27ac1ab552eb16ff7ff8cbb7cc1a4b17da12b28688345e5b5b3f2d5a2e5d1f1c`.

| #206 | Query | Assertions | Node and native passes each, before → after | Chromium passes | List values | Paragraphs | Other CSS markup |
|---:|---|---:|---:|---:|---:|---:|---:|
| 83 | `?1-1000` | 1,000 | 961 → 961 | 811 | 11 | 2 | 26 |
| 84 | `?1001-2000` | 1,000 | 960 → 960 | 814 | 13 | 4 | 23 |
| 85 | `?2001-3000` | 1,000 | 977 → 977 | 808 | 16 | 4 | 3 |
| 86 | `?3001-4000` | 1,000 | 974 → 974 | 834 | 8 | 2 | 16 |
| 87 | `?4001-5000` | 1,000 | 978 → 978 | 936 | 16 | 4 | 2 |
| 88 | `?5001-6000` | 1,000 | 967 → 967 | 923 | 8 | 2 | 23 |
| 89 | `?6001-7000` | 1,000 | 956 → 956 | 913 | 16 | 4 | 24 |
| 90 | `?7001-8000` | 1,000 | 985 → 985 | 883 | 8 | 2 | 5 |
| 91 | `?8001-9000` | 1,000 | 977 → 980 | 959 | 0 | 0 | 20 |
| 92 | `?9001-last` | 1,092 | 1,078 → 1,088 | 1,044 | 0 | 0 | 4 |
| **Total** | | **10,092** | **9,813 → 9,826** | **8,925** | **96** | **24** | **146** |

The last three columns partition all 266 remaining Surf misses. Chromium fails
the same assertions by name. Only 114 failure messages match exactly.
The 96 list value checks expect empty strings
where Surf and Chromium return boolean strings, as in [#500](https://github.com/mewhhaha/goose-surf/issues/500).
The 24 paragraph checks expect `p` without changing the default separator from
`div`. The other 146 expect legacy wrappers even though the runner enables
`styleWithCSS`.

Separate diagnostic runs replayed all 628 sequences and queried formatting
after each of the 1,690 commands. The pinned `editing/include/implementation.js` running in
Chromium produced Surf's normalized markup for 163 of the 170 markup misses.
The seven exceptions followed `insertHTML`, where the reference script inserted
the next character before the fragment. Surf inserted it after the fragment
as requested. With legacy mode and a `p` separator, 145 of 170 matched the
fixtures, including six of those seven. The other 25 expected `s` instead of
`strike` (19, including the seventh) or placed the font size outside a
subscript (6). In particular, `<font size="3"><sub>a</sub></font>` queries
as size 2 on both hosts and Chromium, while the two size-3 command sequences
require size 3. The controls contribute no pass credit.

## Schema and accounting

- `coverage.jsonl` contains one UTF-8 object per exact URL in sorted order. Each has `url`, `source`, `type`, `feature`, `global`, `protocol` and `hosts`. Features use the top-level directory, or the first two components for CSS. Global labels follow the shard planner's wrapper names. The manifest type distinguishes non-browser tests. Protocol labels follow WPT filename and query flags, including service workers, HTTP/2 and WebSocket HTTP/3.
- `hosts.node` and `hosts.native` each contain `first` and an ordered `attempts` array. Each attempt gives `runAttempt`, `attempt`, `status` and the sorted distinct states in `observed`.
- `summary.json` binds the export to its pin, manifest digest and optional tree/run snapshot. `totals`, `types` and `features` use the same structure. For each host the counts in `first` sum to the group's `denominator`. Absent counts are zero. `retries` counts later attempts and `unattributed` counts final results without a known attempt. Neither changes the first-attempt counts.
- `receipts.json` appears when evidence is supplied. Pass it back with `--receipts` for byte-identical replay. Input order and repeated copies have no effect. Every JSON input rejects duplicate keys, including nested fields and repeated result URLs.

The historical normalized envelope contains `version` 1, the WPT `pin`, a 40-character Git `tree`, a string `run` ID and an array of `rows`. Each row has this form.

```json
{"url":"/dom/idlharness.window.html?include=Node","host":"node","runAttempt":1,"attempt":1,"status":"pass"}
```

Use independently verified receipts. A normalized file is an assertion by the producer. Pin, tree and run must agree across inputs. Use separate output directories for different runs or trees. The join uses the **exact root-relative URL, host, tree, pin, run, workflow attempt and test attempt**. A query, fragment, escape, parameter order or different wrapper always retains its own key. No URL decoding or host rewriting occurs in the join.

Workflow and test attempts are positive integers starting at 1. Only the pair `(1, 1)` can establish a first result. A workflow rerun with test attempt 1 is still a retry. A null test attempt means the producer cannot attribute a final result. For instance, a retry-only pass leaves `first` incomplete. A first failure followed by a pass stays a first failure.

| State | Meaning |
|---|---|
| `pass`, `fail`, `timeout` | Reported URL outcome (including Surf `CRASH` mapped to `fail`, and human-reviewed `PASS`/`FAIL` for `manual`/`visual`) |
| `harness_error` | Surf `ERROR`, explicit `HARNESS_ERROR`, or print capture `ERROR` |
| `setup_error` | Explicit `SETUP_ERROR`, Test262 `harness_setup`, print `MALFORMED`, or blocked `manual`/`visual` capture |
| `skipped`, `unsupported` | Explicit skip or unavailable capability (including unsupported print, Test262, or `wdspec` cases) |
| `manual-required` | Executed `manual`/`visual` capture awaiting human review (`verdict: null`); never credited as a pass |
| `unavailable-platform-api` | `aamtest` lacking an applicable OS accessibility provider (`atspi`, `axapi`, `uia`, `ia2`); never credited from CDP or Classic strings |
| `unrun` | No receipt. A selection list or policy restriction alone gives no result |
| `incomplete` | Explicit missing result, `NOTRUN`, incomplete comparison, or no attributable `(1, 1)` first attempt despite evidence |
| `conflicting` | Distinct reported states for the same attempt. Both remain visible in `observed` |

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
# Raw imports now add build provenance to summary.json and receipts.json.
cmp out/wpt-ci/coverage.jsonl out/wpt-joined/coverage.jsonl
```

For local runs, use a unique local run ID, the tested clean commit and its tree, the independently checked WPT pin and the real attempt number. Supply the original files from `test/wpt-suite.mjs`.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-local \
  --snapshot out/local-snapshot.json --pair out/results.json out/summary.json
```

Repeat `--pair`, `--archive`, `--shards`, `--print`, `--test262`, `--manual`, `--manual-evidence`, `--wdspec`, `--aamtest`, or `--receipts` to combine validated reports for a single Git tree and build. Each ZIP requires its expected SHA-256 and is read without extraction. Within any directory, `summary.json` pairs with `results.json` and `NAME-summary.json` pairs with `NAME.json`. Other suites and Chromium references are excluded. The adapter checks the tested commit, suite manifest verification, coverage and actual outcome counts. Both host and engine artifact hashes are required. Only once-mode reports with zero retries supply known test attempt 1. When Surf only has aggregate retry metadata, all final results in that report remain unattributed. Use normalized rows for individually verified attempts.

## Unified current-tree ledger across all nine manifest types

[Issue #475](https://github.com/mewhhaha/goose-surf/issues/475) extends `tools/wpt-ledger.py` to ingest validated receipts from every runner family into one single-tree ledger covering all **133,634 exact URLs** across all nine manifest types (`testharness`, `reftest`, `crashtest`, `print-reftest`, `wdspec`, `visual`, `manual`, `aamtest`, `test262`). Historical snapshots remain separate and are never mixed with current-tree builds.

| Flag | Manifest types | Accepted input and verification |
|---|---|---|
| `--pair RESULTS SUMMARY` / `--archive ZIP SHA256` | Primary (`testharness`, `reftest`, `crashtest`) | Surf `test/wpt-suite.mjs` reports and CI ZIP archives. Verifies `pin`, `commit`, `manifest.ok`, `coverage`, `actual`, and first-attempt provenance. |
| `--shards REPORT` (optional `--shards-plan DIR`) | Primary (`testharness`, `reftest`, `crashtest`) | Rebuilds the full size-five plan by default. Supply `--shards-plan` for other sizes or selections. Checks the plan digest, every shard file when supplied, membership, deferred URLs and mode, runner and host totals. |
| `--print RECEIPT` | `print-reftest` | `tools/print-ledger.py` v2/v3/v4 host `results.json` or audited `--local` report JSON. Checks the v4 content digest and replays page selection, counts, geometry, RGB hash comparisons, fuzzy bounds, capability exclusions and verdicts. For independent PDF and pixel verification run `print-ledger.py --local` against the original PDFs first. |
| `--test262 RECEIPT` | `test262` | `tools/wpt-test262.mjs` host adapter receipt JSON. Checks source blobs, selection, negative controls, exclusions, harness scripts, totals and first-attempt trace classification. Supply `--test262-plan out/test262-full.json` for shards beyond 0 and 1. |
| `--manual AUDIT` / `--manual-evidence AUDIT DIR` | `manual`, `visual` | `tools/manual_wpt.py` card audit JSON or `--summary` JSON for pending, blocked or absent results. Reviewed verdicts require `--manual-evidence` with the card audit, `attempt.json`, original PNGs and a human `review.json` bound to the attempt. Pending captures stay `manual-required`. |
| `--wdspec RECEIPT` | `wdspec` | Version-1 `wdspec` receipt JSON (`runner`: `"wptrunner-pytest"` or `"unsupported"`). Rejects local Classic smoke and CDP; `pass`/`fail` requires `wptrunner-pytest` and matching `subtests` counts. |
| `--aamtest RECEIPT` | `aamtest` | Version-1 `aamtest` receipt JSON (`provider`: `"none"`, `"atspi"`, `"axapi"`, `"uia"`, or `"ia2"`). Rejects CDP/Classic browser fields; `pass`/`fail` requires an applicable OS `provider` in the URL's pinned fixture set and matching `subtests` counts. |

Current imports write version 2 of `receipts.json`. It retains the manifest, commit, workflow attempt, builds and original input digests. The content digest detects changes to the normalized payload. Treat the producer as the source of the assertion and verify the published summary against the raw inputs for an independent audit. Version 1 receipts lack this provenance and remain separate. Use the historical join above to replay them.

The [receipt pins](../tools/wpt-receipt-pins.json) contain only input metadata. The fixture table comes from [the AAM inventory](wpt-accessibility-mappings.md) and lists every exception to the single `atspi` fixture. The two pilot shards come from [the full Test262 plan](wpt-test262.md) in shard URL order. Each entry contains the URL, negative expectation, exclusion reason and harness scripts following `assert.js` and `sta.js`. The same plan digest applies to every shard.

Every raw or suite receipt requires `--snapshot` (`pin`, `tree`, `commit`, `run`, `runAttempt`). All combined receipts must agree on `pin`, `manifestSha256`, Git `tree`, `commit`, shared `ksEngineSha256`, and per-host `hostSha256`. Duplicate JSON keys at any depth, duplicate URL variants, retry flags (`attempt != 1`, `retried`, `rerun`), and mixed trees or builds are rejected. A rerun with `runAttempt > 1` records attempts under `retries` and leaves `first` as `incomplete`.

```sh
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-current \
  --snapshot out/current-snapshot.json \
  --archive out/issue-wpt-results.zip "$ARCHIVE_SHA256" \
  --shards out/shards/report.json --shards-plan out/shards-plan \
  --print out/print-node/results.json --print out/print-native/results.json \
  --test262 out/262-node.json --test262 out/262-native.json \
  --manual-evidence out/manual-audit.json out/manual-evidence \
  --wdspec out/wdspec-node.json --wdspec out/wdspec-native.json \
  --aamtest out/aam-node.json --aamtest out/aam-native.json

# Byte-identical replay from normalized receipts:
python3 -B tools/wpt-ledger.py out/MANIFEST.json out/wpt-current-replay \
  --receipts out/wpt-current/receipts.json
diff -qr out/wpt-current out/wpt-current-replay
```

Minimal version-1 envelopes for `--wdspec` and `--aamtest` receipts:

```json
{
  "version": 1, "type": "wdspec", "wpt": "ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "manifestSha256": "eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4",
  "tree": "<40-hex>", "commit": "<40-hex>", "host": "node",
  "build": {"gitCommit": "<40-hex>", "hostMode": "node", "ksEngineSha256": "<64-hex>", "hostSha256": "<64-hex>"},
  "runner": "wptrunner-pytest", "attempt": 1,
  "rows": [
    {"url": "/webdriver/tests/classic/get_title/get.py", "family": "classic", "status": "pass", "subtests": {"pass": 3}},
    {"url": "/webdriver/tests/bidi/session/status/status.py", "family": "bidi", "status": "unsupported", "reason": "BiDi unsupported"}
  ]
}
```

```json
{
  "version": 1, "type": "aamtest", "wpt": "ed5a113c628a2fe255aad1861b2b6e6c230b1817",
  "manifestSha256": "eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4",
  "tree": "<40-hex>", "commit": "<40-hex>", "host": "node",
  "build": {"gitCommit": "<40-hex>", "hostMode": "node", "ksEngineSha256": "<64-hex>", "hostSha256": "<64-hex>"},
  "provider": "none", "attempt": 1,
  "rows": [
    {"url": "/core-aam/aamtests/role/button.py", "fixtures": ["atspi", "axapi", "uia"], "status": "unavailable-platform-api", "reason": "headless host"}
  ]
}
```

## Shadow-event retargeting, activation and scrollbar fixture follow-up

[Build `b0c46756`](https://github.com/mewhhaha/goose-surf/commit/b0c46756acb49dddb85312d433db323faacf5858) ran the three [#496](https://github.com/mewhhaha/goose-surf/issues/496) URLs and 17 adjacent controls at the pinned WPT revision. Node and native returned identical first attempts with `ONCE=1`, a 31-second deadline and zero retries. Each passed all 17 controls (216/216 subtests). Chromium passed nine controls (201/216 subtests). Two initial Chromium runs lost the fixture server to port conflicts and produced no usable comparison. The table uses isolated loopback networks with the original ports for all three hosts.

Replay the [40 version 2 receipts](wpt-ledger-496.json) with `--receipts docs/wpt-ledger-496.json` in a fresh output directory, separate from the historical sample.

| Pinned WPT URL | Node and native, each | Chromium 160.0.8195.19 |
|---|---:|---:|
| `/dom/events/relatedTarget.window.html` (#206 ID 35) | FAIL 4/6 | FAIL 3/6 |
| `/dom/events/scrolling/scrollend-event-fires-to-iframe-window.html` (36) | TIMEOUT 1/6 (1 TIMEOUT, 4 NOTRUN) | TIMEOUT 1/6 (1 TIMEOUT, 4 NOTRUN) |
| `/shadow-dom/wheel-event-related-target.html` (169) | FAIL 0/1 | FAIL 0/1 |
| Adjacent shadow `relatedTarget` & drag controls (5 URLs) | 5/5 PASS (35/35) | 3/5 PASS (33/35) |
| Adjacent click activation controls (3 URLs) | 3/3 PASS (171/171) | 1/3 PASS (162/171) |
| Adjacent `scrollend` & wheel transaction controls (9 URLs) | 9/9 PASS (10/10) | 5/9 PASS (6/10) |

Across IDs 35, 36 and 169, each Surf host recorded three failed assertions, one timeout and four unrun subtests. The independent controls below leave these results unchanged.

- **ID 35** tests the same host and shadow root twice. Subtest 2 expects both targets to be the host. Subtest 5 expects both to be null, which Surf passes. Subtest 6 expects both targets to clear before checkbox activation even though the light-DOM checkbox and the retargeted host are outside the shadow tree. See [DOM dispatch steps 6.9–6.12](https://dom.spec.whatwg.org/#concept-event-dispatch). `shadowBoundaryRetargetAndActivation` checks clearing and activation across shadow roots and slots, including label forwarding when a listener moves the target.
- **ID 36** passes touch drag and times out waiting for a scrollbar click. The fixture counts both 1 px borders as a scrollbar (`offsetWidth - clientWidth = 202 - 200`). It sends child coordinates (201, 182) to the top viewport. With the iframe’s 2 px border, that lands at (199, 180) on the child’s inner spacer. `iframeChildScrollAndGutter` checks the hit, overlay and stable gutter geometry, touch drag, child wheel and keyboard scrolling, and iframe viewport scrolling.
- **ID 169** puts the spacer’s CSS in `id` and uses a center-relative wheel offset of (10, 10). Surf already hits the host on the first event. Chromium reports a null `relatedTarget`. `shadowWheelBoundaryAndRemoval` starts above the host, crosses open and closed roots, and checks when removal ends a wheel transaction.

## Cross-worker Atomics.waitAsync (#509)

[Build `0cae8846`](https://github.com/mewhhaha/goose-surf/commit/0cae88469a40f31310a5783f24d79b15027ac07b)
ran the [two exact URLs](wpt-ledger-509.json) at WPT
`ed5a113c628a2fe255aad1861b2b6e6c230b1817` with `ONCE=1`, two workers
and the default 12-second deadline. Node passed both on attempt 1 with
zero retries and zero lost contexts. Before the fix each notification
failed with `DataCloneError` while both timeouts passed.

| Variant | Node timeout | Node notification | Native HTTPS |
|---|---|---|---|
| `atomics-wait-async.https.any.html` | Pass | Pass | Unrun (#480) |
| `atomics-wait-async.https.any.worker.html` | Pass | Pass | Unrun (#480) |

The isolated same-origin HTTP equivalents passed all four assertions on
each host. Only the Node HTTPS results count toward the pinned ledger.
Native ran both later, as [recorded below](#native-https-for-509-and-514).
Replay them with `--receipts docs/wpt-ledger-509.json` in a fresh directory.

## Native HTTPS for #509 and #514

With [#480](https://github.com/mewhhaha/goose-surf/issues/480) native can load
the three HTTPS files of [#509](https://github.com/mewhhaha/goose-surf/issues/509)
and [#514](https://github.com/mewhhaha/goose-surf/issues/514). The fixes for both
were already in the tree. [Build `51c15535`](https://github.com/mewhhaha/goose-surf/commit/51c15535095cba92264568cc0c16d9e2f0edcecd)
ran them once per host at WPT `ed5a113c628a2fe255aad1861b2b6e6c230b1817`, with a
31-second deadline and no retries.

| File | Node | Native |
|---|---|---|
| `atomics-wait-async.https.any.html` | Pass, 2/2 | Pass, 2/2 |
| `atomics-wait-async.https.any.worker.html` | Pass, 2/2 | Pass, 2/2 |
| `file-type-label-update-crash.https.html` | Pass | Pass |

The first two check a timeout and a notification from a worker, in a window and
in a dedicated worker. The third is a crash test that ended by itself, by taking
`test-wait` off the page. It had timed out on Node in the
[#203 sample](wpt-shards.md#first-attempts-on-both-hosts).

The [14 receipts](wpt-ledger-509-514.json) include the four neighbours in the same
shards. Three pass on both hosts, and `promise-rejection-events.serviceworker.https.html`
times out on both, as in the [#480 run](#issue-480--native-https-first-attempts).
Replay with `--receipts docs/wpt-ledger-509-514.json` reproduced the coverage,
receipts and summary byte for byte. All seven had the same results on both hosts
in review, on a build with `main` at `c8d7645d`. The other 133,627 URLs per host
are unrun in this snapshot.

## Test262 agent first attempts (#483)

[Build `c81f86b6`](https://github.com/mewhhaha/goose-surf/commit/c81f86b63a95c13ba9b98bb3cd0496d93a11c650)
ran [v3](wpt-test262.md#test262-v3-and-the-final-112-agent-urls-483) shards
39–41 at the pinned WPT revision. Plan SHA-256
`0fca9acd8d6b6b87bf22ff0818ad6cb6a5f42ac645b2a63715ee74ad3482c3fe`
leaves 43 non-test helper sources and zero capability exclusions.
The [768 normalized first attempts](wpt-ledger-483-agents.json) include
every URL previously excluded as `agents` and all neighboring shard rows.

| Host | Agents passed | All attempted | Pass | Fail | Setup | Timeout | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 112/112 | 384 | 375 | 9 | 0 | 0 | 0 |
| Native | 112/112 | 384 | 375 | 9 | 0 | 0 | 0 |

The nine failures per host are Window tests for immutable buffers and
`Atomics.notify.length`. This snapshot leaves 133,250 of 133,634 WPT
URLs unrun per host. Keep it separate from the earlier v2 build.

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-483-agents \
  --receipts docs/wpt-ledger-483-agents.json
python3 -B tools/wpt-conformance.py --manifest "$MANIFEST" --current-tree \
  --ledger out/ledger-483-agents >out/conformance-483-agents.json
python3 -B tools/wpt-conformance.py --manifest "$MANIFEST" --current-tree \
  --ledger out/ledger-483-agents --verify out/conformance-483-agents.json
```

Replay reproduced the original coverage, receipts and summary byte for
byte. The normalized receipt SHA-256 is
`44a9ca8b9844ec62fb68efb141aa5293631d89b8f85a963a4195202fdeae6153`.

## WebDriver Classic first attempts (#487)

[Build `da0137e7`](https://github.com/mewhhaha/goose-surf/commit/da0137e79c830b0f3367312282e5a2f7a6597079)
(tree `e80f4598b7ef09e80d882a6abe52062913f774e0`) ran the 253 Classic URLs and
`/infrastructure/webdriver/tests/test_load_file.py` through
[stock wptrunner](webdriver-classic.md#stock-wpt) at the pinned WPT revision,
with WPT's own deadlines. The [508 normalized receipts](wpt-ledger-487.json)
are the only attempts at this build. Earlier builds of the branch ran the same
files while the defects they showed were being fixed. `55c030a2` had the same
outcomes but for `element_click/single_tick.py`, which failed on Node until a
click's press and release went to the page together. `8e649c8b`, the first
build with that fix, had the same outcomes as this one.

| Host | URLs | Pass | Fail | Setup error | Unsupported | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 254 | 228 | 20 | 6 | 0 | 0 |
| Native | 254 | 36 | 13 | 6 | 199 | 0 |

The 199 native URLs have at least one test that loads a document from
`https://web-platform.test`. This build had no native HTTPS, and with
[#480](https://github.com/mewhhaha/goose-surf/issues/480) the native host still
only takes loopback names. They were not attempted. The [WebDriver page](webdriver-classic.md#results) gives the reason
for each failure. Both hosts used engine
`14cf269daf231f73ce915a344eddf355f7608c0c7ae77307c31c6f8230fd7d48`. The host
digests are `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`
(Node) and `5a4f552b39b1a861b9328cc41d0a6f014f3d6c9a103ac16ffde56fcfe3ebc3c1`
(native). They don't cover the page scripts in `out/assets` or the host's
modules, which the tree identifies.

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-487 \
  --receipts docs/wpt-ledger-487.json
```

Replay reproduced the original coverage, receipts and summary byte for byte.
The normalized receipt SHA-256 is
`22487c3388bf30b5b0ebdbccd8527b3da4be992b60f679fbfa94b74d627e3338`.

### WebDriver Classic after its differences were fixed (#487)

[Build `d7b76da2`](https://github.com/mewhhaha/goose-surf/commit/d7b76da2ad928073c454e6582f4461c371631b10)
(tree `d67528a053c4efeadfdcfe219dde6412592e0213`) ran the 254 URLs again, with the same
names for WPT's servers on both hosts and with Global Privacy Control. The
[508 normalized receipts](wpt-ledger-487-differences.json) are the only full run at this
build. [`d289a784`](https://github.com/mewhhaha/goose-surf/commit/d289a7841cc2b8e06f0a5676ce98e40cc65e26b3),
before main's HTTP/2 was merged, had run them all too, and each of the 3,891 tests had the
same result on both hosts. A still earlier build ran 95 of the native URLs to try the names.

| Host | URLs | Pass | Fail | Setup error | Unsupported | Timeout | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 254 | 231 | 17 | 6 | 0 | 0 | 0 |
| Native | 254 | 231 | 17 | 6 | 0 | 0 | 0 |

Each of the 199 URLs that native left out at first has an outcome here: 192 pass and 7
fail. Compared with [the run for #488](#webdriver-classic-on-both-hosts-488), two URLs on
Node and six on native went from fail to pass, and no other outcome changed. The
[URL table](wpt-487.tsv) gives the reason for each of the 23 that did not pass.
The same build also ran the 438 BiDi, 6 interoperability and 301 accessibility mapping URLs
once per host. Each had the outcome recorded for it here. The load average was between 15 and
53 on 16 threads.

Both hosts used engine
`1fe3b47c9f1dbb217a3a93f8312350a1c43163ba9dbb9130a12a5c81f191d7e2`. The host
digests are `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`
(Node) and `dff575c870ba6d1fbbb4b6e44650513af87bffbb7dded15bda103cd2b8ee1b4a`
(native).

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-487-differences \
  --receipts docs/wpt-ledger-487-differences.json
```

This replay is byte for byte the same too. The SHA-256 is
`835182739e78caf1b9f5ba3c70bfa8829e7c5e21268b6ac8591064d99dfca7e9`.

## WebDriver BiDi first attempts (#488)

[Build `c13095db`](https://github.com/mewhhaha/goose-surf/commit/c13095db9e83f6a36b5ebedf94322fa03ad9b376)
(tree `dfdca5f7f824a5c940b393af9532bf0ae5df0f33`) ran the 438 BiDi URLs through
[stock wptrunner](webdriver-bidi.md#stock-wpt) at the pinned WPT revision, with
WPT's own deadlines. The [876 normalized receipts](wpt-ledger-488.json) are the
only attempts at this build. Earlier builds of the branch ran the same files
while the defects they showed were being fixed. `b68c707b`, the last before
review, had the same outcome for every URL and every test, and so for Classic
below. `f0ef1b88` had the same outcomes but for `input/perform_actions/pointer_mouse.py`, which
failed on Node because the driver sometimes reported an error when a click
closed its own window.

| Host | URLs | Pass | Fail | Setup error | Unsupported | Timeout | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 438 | 367 | 59 | 12 | 0 | 0 | 0 |
| Native | 438 | 366 | 60 | 12 | 0 | 0 | 0 |

Every URL was attempted, so a command that Surf refuses counts as a failure or a
setup error, not as unsupported. 72 URLs did not pass. 14 of them, one on native
only, were differences between Surf and the standard, and
[pass now](#webdriver-bidi-after-its-differences-were-fixed-488).

Both hosts used engine
`f0f50042718968e3168e3d4443fee942db35f5d3990cea7c5e8827a58ae486ec`. The host
digests are `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`
(Node) and `2c50fb4f33758c78e3b3ce5ed1b5dd0910ed5ecc0d5bbda9fc418adfa6acab73`
(native). As for #487, the tree identifies the page scripts and host modules.

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-488 \
  --receipts docs/wpt-ledger-488.json
```

Replay reproduced the original coverage, receipts and summary byte for byte.
The normalized receipt SHA-256 is
`0fa74fa72d546f73a02e981c826ef46b0dc427d7221e88c070b6ba698e8614a2`.

### WebDriver Classic on both hosts (#488)

The same build ran the 254 URLs of [#487](#webdriver-classic-first-attempts-487)
again, now with [native HTTPS](#issue-480--native-https-first-attempts). The
[508 normalized receipts](wpt-ledger-488-classic.json) are a ledger of their own
and are not in the BiDi counts.

| Host | URLs | Pass | Fail | Setup error | Unsupported | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 254 | 229 | 19 | 6 | 0 | 0 |
| Native | 254 | 225 | 23 | 6 | 0 | 0 |

Of the 199 URLs that native had left out, 188 pass and 11 fail. Seven of those
fail on Node too. The [WebDriver page](webdriver-classic.md#results) gives the
reasons. At `f0ef1b88`, `element_clear/clear.py` also failed on native. A page
did not load within the test's three seconds while other work slowed the
machine. It did not recur in 1,500 HTTPS page loads per host.

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-488-classic \
  --receipts docs/wpt-ledger-488-classic.json
```

This replay is byte for byte the same too. The SHA-256 is
`9236cfc075498f2ff6067827250d2401a7f5face86861e41887e08e22f67f9b0`.

### WebDriver BiDi after its differences were fixed (#488)

[Build `c8828206`](https://github.com/mewhhaha/goose-surf/commit/c88282066d9d5587d183a82b8ab235d9f300a245)
(tree `c6c83ba9fb3fcc65d0ca828b9cec76d845f7e843`) ran the 438 BiDi URLs again
after the 14 differences had been fixed. The
[876 normalized receipts](wpt-ledger-488-differences.json) are the only full run
at this build. `643175c5`, the last full run before review, had the same outcome
for every URL.

| Host | URLs | Pass | Fail | Setup error | Unsupported | Timeout | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 438 | 380 | 46 | 12 | 0 | 0 | 0 |
| Native | 438 | 380 | 46 | 12 | 0 | 0 | 0 |

The 14 URLs went from fail to pass, and no other outcome changed. The
[URL table](wpt-488.tsv) gives the reason for each of the 58 that did not pass.
The same build also ran the 254 Classic URLs and the 6
[interoperability URLs](#webdriver-classic-with-bidi-first-attempts-490) once per
host. Each had the outcome recorded for it here.

Both hosts used engine
`6ba78894699b9ce6f0ad1744264cb27ad0665420628db9471505dc4b3f8aff30`. The host
digests are `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`
(Node) and `04e037ef29e0c0fc23ba2cda3b4dceb1253132224de6d583be650bc9c03ae5ff`
(native).

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-488-differences \
  --receipts docs/wpt-ledger-488-differences.json
```

This replay is byte for byte the same as well. The SHA-256 is
`6b083dce7a7c89a706771c273a0c40b3f19126e9c37082b659196a8f96c6dbcd`.

## WebDriver Classic with BiDi first attempts (#490)

[Build `97aa6d6a`](https://github.com/mewhhaha/goose-surf/commit/97aa6d6a5058e69a922f0a9d75ff1e454c602778)
(tree `68c59c9d5ff27caf886d697b804986ffd259a325`) ran the 6 interoperability
URLs through [stock wptrunner](webdriver-bidi.md#stock-wpt) at the pinned WPT
revision, with WPT's own deadlines. The
[12 normalized receipts](wpt-ledger-490.json) are the only attempts at this
build. The same files ran on earlier builds while the driver was being changed.
Before it, two of the six passed.

| Host | URLs | Pass | Fail | Setup error | Unsupported | Timeout | Retries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 6 | 4 | 1 | 1 | 0 | 0 | 0 |
| Native | 6 | 4 | 1 | 1 | 0 | 0 | 0 |

The [BiDi page](webdriver-bidi.md#both-protocols-in-one-session) gives the
reasons. Both hosts used engine
`f0f50042718968e3168e3d4443fee942db35f5d3990cea7c5e8827a58ae486ec`. The host
digests are `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`
(Node) and `2c50fb4f33758c78e3b3ce5ed1b5dd0910ed5ecc0d5bbda9fc418adfa6acab73`
(native).

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-490 \
  --receipts docs/wpt-ledger-490.json
```

Replay reproduced the original coverage, receipts and summary byte for byte.
The normalized receipt SHA-256 is
`e910db7a3d980a90e9cfc0de7d8b4e771e2bab5a7e2d2ed44039cd46db86c476`.

## Accessibility mappings over AT-SPI (#489)

[Build `83b6eb50`](https://github.com/mewhhaha/goose-surf/commit/83b6eb50793e62d9bba9582a1fbf3ce11397c9b2)
(tree `618f87a774fa92ad0f5279d07b71cc63c4832ade`) ran the 301 `aamtest` URLs
through [stock wptrunner](wpt-accessibility-mappings.md#run-the-pinned-tests)
at the pinned WPT revision, with WPT's own deadlines. The assertions read a
real AT-SPI bus through libatspi 2.62. The [602 normalized receipts](wpt-ledger-489.json)
are the only attempts at this build. The same files ran on earlier builds while
the provider was being written. Before it, none could run.

Three full runs came first and are not in the receipts. [`652453ba`](https://github.com/mewhhaha/goose-surf/commit/652453ba558ba83721ae5d6c77529de28628d8f2)
had no startup snapshot, because the accessibility script did something at load
that a snapshot can't hold, and child frames then outlived their pages.
[`12b846fe`](https://github.com/mewhhaha/goose-surf/commit/12b846fe18046da530fcf166ff201536d989aa4b)
fixed that but still read the tree slowly. Each of the 388 subtests had the same
result and message in these two runs and in the third, on both hosts. The third
was at [`42e038aa`](https://github.com/mewhhaha/goose-surf/commit/42e038aac1f6795a4359d327fdf9cf6d0656489f),
which these receipts replace. Since then the provider's D-Bus client handles malformed
messages and answers that don't fit their type, and `main` brought HTTP/2 for
fixtures. Every URL has the same outcome as before.

| Host | URLs | Pass | Fail | Unavailable platform API | Retries |
| --- | ---: | ---: | ---: | ---: | ---: |
| Node | 301 | 295 | 5 | 1 | 0 |
| Native | 301 | 295 | 5 | 1 | 0 |

The one without a provider is `/mathml-aam/aamtests/attribute/mmultiscripts.py`,
which only asserts macOS. A pass here is for AT-SPI alone. The 97 passing
or failing URLs that also assert other platforms have no result for those.
The [mappings page](wpt-accessibility-mappings.md#results) gives the reasons
for the failures. The two hosts ran at the same time, with a load average of up to 72 on 16 threads.

Both hosts used engine
`1fe3b47c9f1dbb217a3a93f8312350a1c43163ba9dbb9130a12a5c81f191d7e2`. The host
digests are `d856882fe73c475bbf9fa304eab74799622f2e67b8a49d76ed5c457bb446d081`
(Node) and `c7dc682e74bac78fb1dd2441f492150fc86af0783abf0b66db2f8ac8ccbcbac3`
(native).

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-489 \
  --receipts docs/wpt-ledger-489.json
```

Replay reproduced the original coverage, receipts and summary byte for byte.
The normalized receipt SHA-256 is
`25495a18d91513eed8e96272715175655b6dcac50e89141e10dc9f8761815584`.

## Manual and visual batch 1 (#484)

[Build `8517a4a1`](https://github.com/mewhhaha/goose-surf/commit/8517a4a13e01f9316743c00163364f40a34728fc)
(tree `8a0c3c0c62342408240fd87302ae19ac503c9097`) captured the 24 cards of
[batch 1](manual-wpt.md#review-a-batch) once per host. The
[48 normalized receipts](wpt-ledger-484.json) are its only attempts. A capture is no
outcome: each URL waits for a person, and none counts as a pass.

| Host | Type | URLs | Pass | Fail | Setup error | Manual required | Unrun |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | visual | 2,714 | 0 | 0 | 0 | 12 | 2,702 |
| Node | manual | 3,047 | 0 | 0 | 0 | 12 | 3,035 |
| Native | visual | 2,714 | 0 | 0 | 0 | 12 | 2,702 |
| Native | manual | 3,047 | 0 | 0 | 0 | 12 | 3,035 |

The two pilot URLs are from an older build and aren't in these receipts. The engine and
host digests are on the [manual WPT page](manual-wpt.md#capture-or-add-a-batch).

```sh
python3 -B tools/wpt-ledger.py "$MANIFEST" out/ledger-484 \
  --receipts docs/wpt-ledger-484.json
```

Replay reproduced the original coverage, receipts and summary byte for byte.
The normalized receipt SHA-256 is
`4ad8e2757f8b3fd6d53bbe288b281bd3ccf8239b012c8b7af732291b37d6e116`. Once cards are
decided, make new receipts with `--manual-evidence AUDIT docs/manual-wpt-batch-1`, where
`AUDIT` is the output of the audit without `--summary`.

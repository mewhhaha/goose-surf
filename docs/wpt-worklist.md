# What keeps WPT from passing

`tools/wpt-worklist.py write` makes this page from a [full sweep](wpt-shards.md#full-sweep). Do not edit it.

Surf is commit `d8b2e61a42a5485c6a51a3aa268c7d7b7b8738a4` (tree `d2bb22ccf45d3382c788845af8752f7b2e60c408`) and Chromium is 159.0.8154.6.
Both ran the same URLs of WPT `ed5a113c`, with the same fixtures, fonts and runner image and a deadline of
31 seconds. Each number counts exact URLs by their first attempt. A test file with one failed
assertion fails.

## Totals

| Browser | URLs | Pass | Share | Fail | Timeout | Crash | Error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Surf on Node | 72,935 | 60,380 | 82.79% | 10,212 | 837 | 10 | 1,496 |
| Surf, native | 72,935 | 58,843 | 80.68% | 11,145 | 1,388 | 8 | 1,551 |
| Chromium | 72,935 | 61,060 | 83.72% | 10,391 | 728 | 2 | 754 |

| Type | URLs | Surf on Node | Surf, native | Chromium |
| --- | ---: | ---: | ---: | ---: |
| crashtest | 2,159 | 2,137 (98.98%) | 2,137 (98.98%) | 2,130 (98.66%) |
| print-reftest | 456 | 453 (99.34%) | 453 (99.34%) | 366 (80.26%) |
| reftest | 29,669 | 26,910 (90.70%) | 26,892 (90.64%) | 25,501 (85.95%) |
| testharness | 40,651 | 30,880 (75.96%) | 29,361 (72.23%) | 33,063 (81.33%) |

Without a change to the browser, 1,356 of the 1,577 URLs that only the native host fails pass when its shards
get WPT's names, too. Native would then pass 60,199 (82.54%).
That second run does not count in the totals. Its URLs have the cause `native-names`.

A switch of the first run kept Chromium's peer connections from finding each other. Its results for
408 URLs are from a second run without that fault. [summary.json](wpt-sweep/summary.json) has both.

The other suites ran apart from the sweep, and not on Chromium. Those with the commit of the sweep had its binaries.

| Suite | Surf | URLs | Node passes | Native passes |
| --- | --- | ---: | ---: | ---: |
| test262 | `d8b2e61a` | 53,858 | 47,810 (88.77%) | 47,767 (88.69%) |
| jsshell | `8024a44f` | 80 | 80 (100.00%) | 80 (100.00%) |
| wdspec | `d7b76da2` | 254 | 231 (90.94%) | 231 (90.94%) |
| wdspec | `c8828206` | 438 | 380 (86.76%) | 380 (86.76%) |
| wdspec | `97aa6d6a` | 6 | 4 (66.67%) | 4 (66.67%) |
| aamtest | `83b6eb50` | 301 | 295 (98.01%) | 295 (98.01%) |

## Where every URL stands

A URL counts as passed when it passes on both hosts. Crashes and timeouts are in (e) whatever Chromium does.

|  | sweep | Test262 | WebDriver | Accessibility | Manual and visual | All | Share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Passes, on Chromium too where that ran | 54,246 | 47,702 | 615 | 295 | 0 | 102,858 | 76.97% |
| (a) Chromium passes and Surf fails | 6,133 | 0 | 0 | 0 | 0 | 6,133 | 4.59% |
| (b) Both fail | 6,551 | 0 | 0 | 0 | 0 | 6,551 | 4.90% |
| (c) Surf passes and Chromium fails | 4,637 | 0 | 0 | 0 | 0 | 4,637 | 3.47% |
| (d) Cannot pass automatically | 32 | 277 | 0 | 1 | 5,761 | 6,071 | 4.54% |
| (e) Surf crashes or times out | 1,417 | 3 | 0 | 0 | 0 | 1,420 | 1.06% |
| Surf fails, and Chromium did not run | 0 | 5,876 | 83 | 5 | 0 | 5,964 | 4.46% |
| All | 73,016 | 53,858 | 698 | 301 | 5,761 | 133,634 | 100.00% |

## Worklist

1,299 causes hold back 20,068 URLs. Crashes come first, and then the causes with the most URLs.
These 100 hold back 14,140. Each URL has one cause, which is what to fix first. There may be
another one behind it, so a count is the most that a fix can unlock.

The place of a cause is the browser, the shard `plan`, the test `runner`, the loading `policy`, or the `test`
itself, or the `build`, which left a module out. In brackets is how many of (e) pass on Chromium. One host counts the
URLs that only Node or only native fails. An entry with a dash did not run on Chromium.

|  | Cause | Place | URLs | (a) Chromium passes | (b) Both fail | (e) Crash or timeout | One host | First step |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | Storage has no quota, so a page that fills it up is stopped<br>`crash:storage-quota` | browser | 4 | 0 | 0 | 4 (4) | – | Throw QuotaExceededError from localStorage and sessionStorage at about 5 MB each. |
| 2 | The page crashes<br>`crash` | browser | 2 | 0 | 0 | 2 (1) | – | Several causes: look through its URLs |
| 3 | background-clip: border-area reads past the end of an array<br>`crash:border-area` | browser | 2 | 0 | 0 | 2 (2) | – | Find the index (array index out of bounds, line 402) and check it. |
| 4 | A call takes a million arguments, which keeps the page busy for too long<br>`crash:argument-lists` | browser | 1 | 0 | 0 | 1 | – | Throw a RangeError beyond some length, as the stack of other engines makes them do, and copy long lists faster. |
| 5 | An array of 2 GB ends the page<br>`crash:huge-array` | browser | 1 | 0 | 0 | 1 (1) | – | Throw a RangeError when the memory for a buffer is not there. |
| 6 | Temporal has only the ISO and Gregorian calendars<br>`test262:calendars` | browser | 1,511 | – | – | 0 | 35 | Put the other calendars into the engine, with their eras and leap months. Native refuses them, and the Node host has what its version of Node has. |
| 7 | Native shards run as localhost, without WPT's other names<br>`native-names` | plan | 1,354 | 990 | 33 | 331 (301) | 1,354 | Give every native shard WPT's names, as the plan does for the files in test/wpt-sites.json. |
| 8 | No Web Neural Network API<br>`api:webnn` | browser | 608 | 539 | 63 | 6 (6) | – | Add `createContext`, `navigator.ml`, `MLGraphBuilder`, `dataType` |
| 9 | A rest element may have an initializer or be followed by others<br>`test262:early-rest` | browser | 599 | – | – | 0 | – | Refuse both, and the comma after it, in patterns and parameters. |
| 10 | No speculation rules: prefetch and prerender<br>`speculation-rules` | browser | 552 | 350 | 197 | 4 (1) | – | Take &lt;script type=speculationrules> and the Speculation-Rules header. |
| 11 | The test driver has only click, send_keys and actions, in the top page<br>`driver` | runner | 542 | 0 | 364 | 178 | – | Send testdriver.js commands to Surf's own WebDriver server, or add them to the runner's bridge. Most wanted: `set_permission()`, `add_virtual_authenticator()`, `create_virtual_pressure_source()`, `delete_all_cookies()`. |
| 12 | Regular expression literals are only checked when they run<br>`test262:early-regexp` | browser | 363 | – | – | 0 | – | Check each literal while parsing, with its flags: property names, groups, modifiers and the u and v grammars. |
| 13 | No WebRTC: Real-Time Communication in Browsers<br>`api:webrtc` | browser | 334 | 209 | 123 | 2 (1) | – | Add `RTCPeerConnection`, `setRemoteDescription`, `setLocalDescription`, `addTransceiver` |
| 14 | WebVTT cues are placed or styled otherwise<br>`webvtt` | browser | 242 | 121 | 120 | 1 (1) | – | Compare the layout of cues and ::cue with the standard. |
| 15 | In a frame, methods of typed arrays throw the TypeError of the top page<br>`test262:frame-typedarray` | browser | 230 | – | – | 0 | – | Throw in the realm of the method: entries(), every(), find(), join() and 13 others. |
| 16 | Gap decorations differ, mostly in grid lanes<br>`gap-decorations` | browser | 215 | 30 | 185 | 0 | – | Draw rules in the gaps as css-gaps-1 says. Most of its tests use display: grid-lanes, where Chromium fails them too. |
| 17 | No canvas layers<br>`canvas-layers` | browser | 213 | 0 | 207 | 6 | – | Add beginLayer() and endLayer() with filters. |
| 18 | Promise functions ignore the constructor that they are called on<br>`test262:promise-capability` | browser | 213 | – | – | 0 | – | Call its executor and its resolve() as NewPromiseCapability and GetPromiseResolve say. |
| 19 | Wrong import() and import.meta syntax is accepted<br>`test262:early-import` | browser | 198 | – | – | 0 | – | Refuse new import(), spread and missing arguments, and assignment to import(). |
| 20 | No Web Bluetooth<br>`api:bluetooth` | browser | 193 | 0 | 172 | 0 | – | Add `navigator.bluetooth`, `requestDevice`, `getDevices`, `getCharacteristic` |
| 21 | The script of a shared worker is requested with the worker itself as referrer<br>`referrer-sharedworker` | browser | 192 | 192 | 0 | 0 | – | Use the document that makes the worker. |
| 22 | The runner rejects references that lead back to the test<br>`reference-loops` | runner | 189 | 0 | 189 | 0 | – | Skip a pair that was compared before, as wptrunner does. |
| 23 | No CSS Layout API<br>`worklet-layout` | browser | 185 | 0 | 185 | 0 | – | Add CSS.layoutWorklet, registerLayout() and display: layout(). |
| 24 | Tests of SpiderMonkey, each with its own cause<br>`test262:staging/sm` | browser | 169 | – | – | 0 | – | Go through them after the larger causes, which take some of them along. |
| 25 | WebCodecs encodes and decodes few codecs<br>`webcodecs-encoders` | browser | 169 | 140 | 29 | 0 | – | Add encoders for VP8, VP9, AV1 and H.264 and the missing profiles. |
| 26 | No CSS Painting API<br>`worklet-paint` | browser | 169 | 141 | 17 | 11 (11) | – | Add CSS.paintWorklet, registerPaint() and paint(). |
| 27 | The referrer policy is not applied to scripts, frames and workers<br>`referrer-policy` | browser | 168 | 111 | 0 | 57 (57) | – | Apply the policy of the document or the element to these requests, as to fetch(). |
| 28 | await, yield and reserved words are accepted as names<br>`test262:early-names` | browser | 166 | – | – | 0 | – | Refuse them by context, when escaped too. |
| 29 | Web Crypto operations that only the Node host has<br>`native-webcrypto` | browser | 165 | 36 | 129 | 0 | 165 | Add the operations to ks_asym_crypto.goose and its neighbours. |
| 30 | No WebXR Device API<br>`api:webxr` | browser | 159 | 1 | 158 | 0 | – | Add `XRFrame`, `XRLayer`, `XRSession`, `XRSessionEvent` |
| 31 | No import defer<br>`test262:import-defer` | browser | 158 | – | – | 0 | – | Add import defer and import.defer(). |
| 32 | No WebTransport<br>`api:webtransport` | browser | 151 | 11 | 139 | 0 | – | Add `WebTransport`, `incomingUnidirectionalStreams`, `createBidirectionalStream`, `WebTransportError` |
| 33 | A popup keeps its opener across Cross-Origin-Opener-Policy<br>`coop` | browser | 147 | 85 | 46 | 16 (16) | 1 | Switch the browsing context group when the policies differ. |
| 34 | super is accepted outside of methods and constructors<br>`test262:early-super` | browser | 138 | – | – | 0 | – | Track whether super() and super.x are allowed while parsing. |
| 35 | eval in a class field accepts super() and arguments<br>`test262:class-eval` | browser | 120 | – | – | 0 | – | Apply the extra early errors of PerformEval in field initializers. |
| 36 | Mixed content is upgraded where it must be blocked, and the reverse<br>`mixed-content` | browser | 114 | 109 | 4 | 1 (1) | – | Upgrade images, audio and video only. Block the rest, in data: frames and workers too. |
| 37 | No Prompt API<br>`api:prompt-api` | browser | 113 | 70 | 43 | 0 | – | Add `LanguageModel`, `promptStreaming`, `measureContextUsage`, `contextUsage` |
| 38 | MathML elements are no links<br>`mathml-links` | browser | 106 | 1 | 22 | 83 | – | Give MathML elements href, and the interface of the &lt;a> element. |
| 39 | Other early errors are not reported<br>`test262:early-errors` | browser | 105 | – | – | 0 | – | Refuse the program before any of it runs, as the static semantics say. |
| 40 | yield* in async generators handles sync iterators and rejections otherwise<br>`test262:yield-star` | browser | 105 | – | – | 0 | – | Go through %AsyncFromSyncIteratorPrototype%, with its ticks. |
| 41 | import and export are accepted in the wrong places<br>`test262:early-modules` | browser | 104 | – | – | 0 | – | Refuse them below the top level of a module, and duplicate and unresolvable exports. |
| 42 | Wrong numeric separators, octal digits and escapes are accepted<br>`test262:early-literals` | browser | 100 | – | – | 0 | – | Refuse them in the scanner, by mode. |
| 43 | upgrade-insecure-requests does not reach workers, WebSocket and XMLHttpRequest<br>`upgrade-insecure-requests` | browser | 98 | 66 | 20 | 12 (4) | – | Apply it to all requests of the page and its workers. |
| 44 | A referrer of more than 4,096 characters is sent whole<br>`referrer-length` | browser | 96 | 88 | 0 | 8 (8) | – | Cut it to its origin. |
| 45 | No MediaStream Recording<br>`api:mediastream-recording` | browser | 94 | 86 | 8 | 0 | – | Add `MediaRecorder`, `requestData`, `mimeType`, `BlobEvent` |
| 46 | Names in a with statement are looked up at the wrong time<br>`test262:with-references` | browser | 94 | – | – | 0 | – | Keep the reference from before the right side is evaluated. |
| 47 | No AudioWorklet<br>`worklet-audio` | browser | 94 | 85 | 9 | 0 | – | Add BaseAudioContext.audioWorklet, AudioWorkletNode and its global scope. |
| 48 | No soft navigations and interaction paints<br>`soft-navigations` | browser | 90 | 75 | 3 | 12 (12) | – | Report InteractionContentfulPaint and soft-navigation entries. |
| 49 | No Animation Worklet<br>`worklet-animation` | browser | 90 | 0 | 74 | 16 | – | Add CSS.animationWorklet and WorkletAnimation. |
| 50 | Editing makes other markup than the tests want<br>`editing/other: behaves otherwise` | browser | 88 | 22 | 66 | 0 | – | Chromium fails most of them too. Compare joining and splitting of blocks with the tests. |
| 51 | No Promise.allKeyed() and allSettledKeyed()<br>`test262:await-dictionary` | browser | 87 | – | – | 0 | – | Add them (proposal). |
| 52 | Functions in blocks of eval and global code are not hoisted as in Annex B<br>`test262:annexb-eval` | browser | 84 | – | – | 0 | – | Follow B.3.2 in EvalDeclarationInstantiation and GlobalDeclarationInstantiation. |
| 53 | No WebSocketStream<br>`websocketstream` | browser | 84 | 60 | 24 | 0 | – | Add it. |
| 54 | No Connection-Allowlist<br>`connection-allowlist` | browser | 82 | 40 | 28 | 14 (8) | 5 | Read the header and refuse what it does not name: fetches, frames, links, workers and sockets (tentative). |
| 55 | service-workers behaves otherwise<br>`service-workers: behaves otherwise` | browser | 82 | 52 | 28 | 2 | – | Several causes: look through its URLs |
| 56 | No String.prototype.anchor() and the other HTML methods<br>`test262:html-methods` | browser | 82 | – | – | 0 | – | Add the 13 methods of Annex B. |
| 57 | Cross-Origin-Embedder-Policy is not enforced everywhere<br>`coep` | browser | 79 | 33 | 30 | 16 (3) | – | Check frames, workers and redirects against require-corp and credentialless, and report. |
| 58 | No Iterator.zip() and zipKeyed()<br>`test262:joint-iteration` | browser | 77 | – | – | 0 | – | Add them. |
| 59 | No Iterator.prototype.chunks() and windows()<br>`test262:iterator-chunking` | browser | 73 | – | – | 0 | – | Add them (proposal). |
| 60 | fetch behaves otherwise<br>`fetch: behaves otherwise` | browser | 71 | 22 | 49 | 0 | 20 | Several causes: look through its URLs |
| 61 | No back/forward cache<br>`bfcache` | browser | 70 | 0 | 44 | 26 | – | Keep a page that is left and bring it back, with persisted pagehide and pageshow. |
| 62 | No display: run-in<br>`run-in` | browser | 70 | 0 | 70 | 0 | – | Add run-in boxes. |
| 63 | updatefound never reaches the page that registers the service worker<br>`updatefound` | browser | 68 | 0 | 0 | 68 (51) | – | Fire it a task after register() or update() resolves. wait_for_update() and service_worker_test() wait for it. |
| 64 | No Web Audio API 1.1<br>`api:webaudio` | browser | 65 | 54 | 10 | 1 | – | Add `audioWorklet`, `AudioWorkletNode`, `AnalyserNode`, `AudioWorklet` |
| 65 | No media-playback-while-not-visible policy<br>`media-while-hidden` | browser | 64 | 64 | 0 | 0 | – | Pause media in a hidden frame that the policy names (tentative). |
| 66 | No ShadowRealm<br>`test262:ShadowRealm` | browser | 64 | – | – | 0 | – | Add it (proposal). |
| 67 | User activation is not consumed by what uses it, and outlives navigations<br>`user-activation` | browser | 64 | 6 | 54 | 4 (1) | – | Consume it in all frames when window.open() and the like use it, and start a new document without it. |
| 68 | corner-shape looks otherwise<br>`corner-shape: looks otherwise` | browser | 62 | 44 | 18 | 0 | – | Several causes: look through its URLs |
| 69 | No JPEG XL images<br>`jpegxl` | browser | 62 | 57 | 2 | 3 (3) | – | Add a decoder. |
| 70 | No Clear Key for MP4 and encrypted playback<br>`clearkey` | browser | 60 | 29 | 30 | 1 (1) | – | Accept org.w3.clearkey for cenc and cbcs in MP4, and decrypt with its keys. |
| 71 | No Permissions Policy<br>`api:permissions-policy` | browser | 59 | 1 | 50 | 8 | – | Add `permissionsPolicy`, `document.permissionsPolicy`, `allowsFeature`, `allowedFeatures` |
| 72 | Client hints ignore delegation, permissions policy and Clear-Site-Data<br>`client-hints` | browser | 55 | 43 | 11 | 1 (1) | – | Apply Accept-CH per origin with the policy of the frame, and forget it when told to. |
| 73 | No signed exchanges<br>`signed-exchange` | browser | 55 | 1 | 29 | 25 (20) | 1 | Load application/signed-exchange. |
| 74 | No Credential Management Level 1<br>`api:credential-management` | browser | 54 | 5 | 49 | 0 | – | Add `Credential`, `PasswordCredential`, `FederatedCredential`, `isConditionalMediationAvailable` |
| 75 | Canvas text has no glyph runs or clusters<br>`canvas-glyph-runs` | browser | 54 | 0 | 54 | 0 | – | Add fillGlyphRun(), strokeGlyphRun() and the clusters of TextMetrics (tentative). |
| 76 | Test262: intl402/Temporal<br>`test262:intl402/Temporal` | browser | 54 | 0 | 0 | 2 | 26 | Several causes: look through its URLs |
| 77 | No Payment Request API<br>`api:payment-request` | browser | 52 | 22 | 28 | 2 | – | Add `PaymentRequest`, `canMakePayment`, `PaymentRequestUpdateEvent`, `PaymentMethodChangeEvent` |
| 78 | No Writing Assistance APIs<br>`api:writing-assistance-apis` | browser | 52 | 19 | 30 | 3 (1) | – | Add `Summarizer`, `Rewriter`, `Writer`, `measureInputUsage` |
| 79 | No Container Timing API<br>`api:container-timing` | browser | 51 | 0 | 51 | 0 | – | Add `PerformanceContainerTiming`, `firstRenderTime`, `lastPaintedElement` |
| 80 | Origin-Agent-Cluster is not followed<br>`origin-keyed` | browser | 51 | 3 | 12 | 36 (6) | – | Key the agent of a document by the first answer that its origin gave. |
| 81 | No immutable ArrayBuffer<br>`test262:immutable-arraybuffer` | browser | 51 | – | – | 0 | – | Add transferToImmutable(), sliceToImmutable() and the checks (proposal). |
| 82 | No change events of the Cookie Store<br>`cookie-events` | browser | 49 | 20 | 7 | 22 (22) | – | Send change and cookiechange when a cookie changes. |
| 83 | No ::interest-button<br>`interest-for` | browser | 48 | 23 | 25 | 0 | – | Add the pseudo-element of interestfor. |
| 84 | document.execCommand() makes other markup than the tests want<br>`editing/run: behaves otherwise` | browser | 46 | 0 | 46 | 0 | – | Chromium fails them too. Compare with the editing tests command by command. |
| 85 | No WebUSB API<br>`api:usb` | browser | 45 | 14 | 24 | 7 (7) | – | Add `navigator.usb`, `USBConnectionEvent`, `configurationValue`, `getDevices` |
| 86 | No Storage Buckets API<br>`api:storage-buckets` | browser | 44 | 35 | 9 | 0 | – | Add `navigator.storageBuckets`, `storageBuckets`, `StorageBucket`, `setExpires` |
| 87 | draganddrop behaves otherwise<br>`draganddrop: behaves otherwise` | browser | 44 | 2 | 42 | 0 | – | Several causes: look through its URLs |
| 88 | No animation triggers<br>`animation-trigger` | browser | 42 | 42 | 0 | 0 | – | Add animation-trigger and timeline-trigger. |
| 89 | Sec-Fetch headers differ<br>`fetch-metadata` | browser | 42 | 8 | 16 | 18 (7) | 4 | Compare the headers of each kind of request. |
| 90 | No Document-Isolation-Policy<br>`document-isolation` | browser | 41 | 16 | 11 | 14 (9) | – | Read the header, and isolate such a document. |
| 91 | Scrollbars take no room and are not drawn<br>`scrollbars` | browser | 41 | 39 | 2 | 0 | – | Add classic scrollbars with scrollbar-color, scrollbar-width and scrollbar-gutter, next to the overlay ones. |
| 92 | CSS is not parsed: stretch()<br>`css:stretch()` | browser | 40 | 0 | 40 | 0 | – | Parse it, and give it its effect |
| 93 | offscreen-canvas behaves otherwise<br>`offscreen-canvas: behaves otherwise` | browser | 40 | 4 | 36 | 0 | – | Several causes: look through its URLs |
| 94 | No Iterator.prototype.includes()<br>`test262:iterator-includes` | browser | 40 | – | – | 0 | – | Add it (proposal). |
| 95 | No CanvasFilter objects<br>`canvas-filter` | browser | 39 | 0 | 39 | 0 | – | Add CanvasFilter and take lists of filters. |
| 96 | No CSS mixins<br>`mixins` | browser | 39 | 0 | 39 | 0 | – | Add @mixin, @apply, @contents and @private. |
| 97 | alignment-baseline looks otherwise<br>`alignment-baseline: looks otherwise` | browser | 38 | 0 | 38 | 0 | – | Several causes: look through its URLs |
| 98 | Resource timing has no initiatorUrl<br>`initiator-url` | browser | 37 | 0 | 37 | 0 | – | Keep the URL of the script or document that asked for each resource (tentative). |
| 99 | __defineGetter__ and its kin differ<br>`test262:accessor-helpers` | browser | 37 | – | – | 0 | – | Check receiver, callback and failures as Annex B says. |
| 100 | Iterators are not closed when destructuring stops<br>`test262:iterator-close` | browser | 37 | – | – | 0 | – | Call return() and check what it gives. |

## Surf passes and Chromium fails

4,637 URLs, most of them here. Some want what this Chromium does not turn on.

| Directory | URLs |
| --- | ---: |
| `/css/css-grid/` | 917 |
| `/css/css-overflow/` | 295 |
| `/css/css-text/` | 227 |
| `/css/css-break/` | 156 |
| `/html/semantics/` | 137 |
| `/html/canvas/` | 129 |
| `/html/editing/` | 106 |
| `/css/css-backgrounds/` | 98 |
| `/css/css-images/` | 93 |
| `/css/css-lists/` | 88 |
| `/css/css-text-decor/` | 75 |
| `/css/css-page/` | 68 |
| `/editing/run/` | 60 |
| `/css/css-inline/` | 59 |
| `/html-ruby-extensions/` | 58 |

## Cannot pass automatically

| Reason | URLs |
| --- | ---: |
| A person has to look at the result | 5,761 |
| Test262 files that the adapter left out at that build | 265 |
| WPT's own runner tests, which fail on purpose | 43 |
| The platform under test is not Linux | 1 |
| The fixtures have no HTTP/3 | 1 |

## How steady the results are

A second run with the same binaries repeated what had failed on any of the three, and one of twenty of the
others. It changes no first attempt. What failed once and then passed on each host has the cause `flaky`.

| Browser | Passed first | Then not | Share | Failed first | Then passed | Share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Surf on Node | 8,931 | 3 | 0.03% | 12,555 | 8 | 0.06% |
| Surf, native | 7,394 | 3 | 0.04% | 14,092 | 5 | 0.04% |
| Chromium | 9,367 | 15 | 0.16% | 11,694 | 24 | 0.21% |

## The files

| File | Contents |
| --- | --- |
| [causes.json](wpt-sweep/causes.json) | All causes with their URLs, and what came of each on Node, native and Chromium: pass, fail, timeout, crash, error |
| [outcomes.json](wpt-sweep/outcomes.json) | The same letters for every URL, per directory in the order of the sorted URLs of the manifest |
| [repeats.json](wpt-sweep/repeats.json) | The URLs for which a repeat gave something else |
| [summary.json](wpt-sweep/summary.json) | Totals, builds, runs, fonts, images and the flags of Chromium |

```sh
python3 tools/wpt-worklist.py urls driver
python3 tools/wpt-worklist.py outcomes out/MANIFEST.json /css/css-grid/
```

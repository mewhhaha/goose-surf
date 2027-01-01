# WebDriver Classic

Two test tools speak WebDriver Classic. [`tools/webdriver.mjs`](../tools/webdriver.mjs)
is a server for stock clients and the pinned WPT `wdspec` tests. It speaks
[WebDriver BiDi](webdriver-bidi.md) as well. The smaller
[bridge](#local-navigation-and-accessibility-smoke) checks navigation and
accessible names over Playwright. No released binary has or starts either.

## Server

```sh
bash build.sh --browser
node tools/webdriver.mjs --host node --port 9000 --fixture-origin http://127.0.0.1:9100
node tools/webdriver.mjs --host native --port 9000 --fixture-origin http://127.0.0.1:9100
```

The server starts a browser host of its own, drives it over DevTools and
listens on `127.0.0.1` only. A request with an `Origin` or `Sec-Fetch-Site`
header or another `Host` is refused, so a web page cannot use it. Loopback does not isolate
other local users. There is one session at a time. Each has its own browser
context, cookies and storage, and ending it closes its windows.

### What pages can reach

Name each fixture server with `--fixture-origin`, always with its port. The
server does not start without one. It takes only `http`, `https`, `ws` and
`wss` origins on loopback addresses or names of the reserved `test` domain,
which may begin with `*.`.

| Host | How it is confined |
| --- | --- |
| Node | [`loopback.mjs`](../tools/webdriver/loopback.mjs) is preloaded. Designated names resolve to `127.0.0.1`, no other name resolves, and no socket connects to another host or port. |
| Native | The origins become `KS_FIXTURE_ORIGINS`, and the host enforces its own [loading policy](loading-policy.md). Names of the `test` domain have to be exact, so an origin with `*.` stops the tool. HTTPS needs `--certificates`. |

This confines the driver's own browser. The preload guards test fixtures and is
no sandbox. The tool adds no permission to the released
hosts and does not stand in for the independent review in
[#95](https://github.com/mewhhaha/goose-surf/issues/95). TLS certificates are
always checked. `--certificates FILE` names an authority: Node trusts it next to
its own, and the native host trusts
[no other](loading-policy.md#https-fixtures). An authority that the environment
names is not passed on.
`acceptInsecureCerts: true` gives `session not created`. `file:` URLs keep
failing to load.

### Accessibility bus

`--accessibility-bus ADDRESS` shows the browser's pages to assistive technology
on that AT-SPI bus. It is off by default and takes only the address of a Unix
socket. The pinned [`aamtest` files](wpt-accessibility-mappings.md#the-at-spi-provider)
need it, and the page says what it can and can't tell.

### Commands

The server has every endpoint of the
[WebDriver standard](https://w3c.github.io/webdriver/#endpoints): sessions,
timeouts, navigation, windows, frames, elements, shadow roots, scripts, cookies,
actions, prompts, screenshots and print, plus
[Set Permission](https://w3c.github.io/permissions/#automation) and
[Global Privacy Control](https://w3c.github.io/gpc/#automation), which is off
until a client [sets it](../CDP.md#navigation-print-and-input-details). Commands
of other standards give `unknown command`.

A window handle is the DevTools target ID. `webSocketUrl: true` gives the
address of the session's [BiDi WebSocket](webdriver-bidi.md#connect). Windows are
headless: positions, sizes and minimized, maximized and fullscreen states are
what the page sees on a screen of 1920 by 1080.

[`test/webdriver-server.mjs`](../test/webdriver-server.mjs) checks the commands
and the refusals over the wire. [`test/automation-contracts.mjs`](../test/automation-contracts.mjs)
covers the engine and host defects that the WPT files found.

## Stock WPT

[`tools/wpt-product`](../tools/wpt-product) registers the product `goose_surf`
through wptrunner's `wptrunner.products` entry point, without a change to WPT.
[`tools/wpt-wdspec.py`](../tools/wpt-wdspec.py) runs the 253 Classic URLs and
`/infrastructure/webdriver/tests/test_load_file.py` with it, on one host.

```sh
export WPT_SRC="$PWD/out/wpt"   # a clean checkout at the pin
python3 -m venv out/venv
out/venv/bin/pip install -r out/wpt/tools/wptrunner/requirements.txt
python3 tools/wpt-wdspec.py out/MANIFEST.json out/wd-node --wpt out/wpt \
    --python out/venv/bin/python --host node --port 9000
python3 tools/wpt-wdspec.py out/MANIFEST.json out/wd-native --wpt out/wpt \
    --python out/venv/bin/python --host native --port 9000
```

It uses the 50 loopback ports from `--port`. The manifest is the one in the
[ledger](wpt-ledger.md). The runner checks the pin, the manifest and that both
checkouts are clean, keeps WPT's own 25 and 180 second deadlines, retries
nothing and reads no expectations. `receipt.json` has one row per URL for
`tools/wpt-ledger.py --wdspec`, next to the wptrunner report and logs.
`--include URL-PREFIX` runs fewer URLs and writes no receipt.

On both hosts the test documents come from `https://web-platform.test`, checked
against the pinned WPT certificates. The native host gets each of the 62 names
of WPT's servers as an exact
[fixture name](loading-policy.md#names-and-proxies-for-fixtures). No URL is left
out on either host.

### Results

[Build `d7b76da2`](https://github.com/mewhhaha/goose-surf/commit/d7b76da2ad928073c454e6582f4461c371631b10)
ran all 254 URLs once per host. Each URL has an outcome of its own on both hosts, and each of
the 3,891 tests in them gave the same result on both. The
[ledger](wpt-ledger.md#webdriver-classic-after-its-differences-were-fixed-487) has the
receipts, and the [URL table](wpt-487.tsv) has the reason for each of the 23 that did not
pass.

| Host | Pass | Fail | Setup error | Unsupported |
| --- | ---: | ---: | ---: | ---: |
| Node | 231 | 17 | 6 | 0 |
| Native | 231 | 17 | 6 | 0 |

The first run, for [#487](wpt-ledger.md#webdriver-classic-first-attempts-487), had no native
HTTPS and left 199 URLs out on that host. Now 192 of them pass, and the other 7 fail on Node
too. Six files that failed in the [run after that](wpt-ledger.md#webdriver-classic-on-both-hosts-488)
pass now:

* `get_all_cookies/get.py`, `get_all_cookies/user_prompts.py`,
  `switch_to_frame/cross_origin.py` and `switch_to_parent_frame/iframe.py` failed on native,
  which had other names for WPT's servers than Node.
* `external/global_privacy_control/get.py` and `set.py` needed Global Privacy Control.

The 23 files that did not pass:

| Files | Reason |
| --- | --- |
| `external/webauthn/` (10 fail, 6 setup error) | No virtual authenticators, so the commands are unknown. |
| `navigate_to/file.py`, `get_current_url/file.py` | They load `file:` URLs, which the loading policy refuses. |
| `element_send_keys/interactability.py` | The keys arrive, but the test expects `<html>` to be the active element. [HTML](https://html.spec.whatwg.org/multipage/interaction.html#get-the-focusable-area) focuses the viewport for it, which leaves `<body>` active. |
| `element_click/interactability.py` | The test expects an input clipped by `overflow: hidden` to be out of reach. Scrolling it into view scrolls that box. |
| `get_active_element/get.py` | The test expects no active element once the body is gone. [HTML](https://html.spec.whatwg.org/multipage/interaction.html#dom-documentorshadowroot-activeelement) returns the root element. |
| `perform_actions/pointer_mouse_drag.py` | The test expects `dragover` right after `dragstart`. Surf fires `dragenter` first, as [HTML](https://html.spec.whatwg.org/multipage/dnd.html#drag-and-drop-processing-model) does. The drop point is also on the outer edge of the target, so there is no `drop`. |
| `perform_actions/pointer_pen.py` | The test expects a second `pointerover` and `pointerenter` with no `pointerout` between. Surf sends one pair. |

The last five rows are differences between a test and Surf. Chromium 161 agrees
with Surf over plain DevTools input on four of them: focusing `<html>`, the
clipped input, the drag to that point and the pen events. It returns null
without a body, where Surf follows HTML. These files stay recorded as failures.

## Local navigation and accessibility smoke

Run from the repository root with Node 24 or later on Linux.

```sh
bash build.sh --browser
npm ci --prefix examples
export KITESURF_TEST_DEPS="$PWD/examples"
CHROMIUM=/path/to/chrome-headless-shell node test/webdriver-classic.mjs --chromium
KS_HOST= node test/webdriver-classic.mjs
KS_HOST=out/ks-serve node test/webdriver-classic.mjs
```

The [test](../test/webdriver-classic.mjs) starts its own Node or native
host, fixture and [Classic bridge](../test/webdriver-classic/bridge.mjs)
on ephemeral ports bound to `127.0.0.1`. The bridge only runs when the
test starts it. Each session gets a new browser context and tab over
Playwright CDP. Delete Session closes the context. The test stops the
listeners and host and checks that its process group has exited.

Use trusted local fixtures and clients only. The bridge rejects requests
with an Origin header or a different Host and limits JSON bodies to 64 KiB.
Navigation accepts `about:blank` and URLs on the designated loopback
HTTP(S) origin. CDP Fetch checks redirects as well. The test sets
`KS_FIXTURE_ORIGINS` to the single HTTP fixture origin. The native
[loading policy](loading-policy.md) still applies. The Node host lacks
the native origin filter. Loopback does not isolate other local users.
Neither host gains a production endpoint or any new loading permissions.

The optional Chromium control runs the same bridge over a local Chromium
browser. It checks the bridge against a second CDP implementation and
keeps the same test capabilities. It does not invoke ChromeDriver.

### Bridge commands

| HTTP request | Result in `value` |
| --- | --- |
| `GET /status` | Readiness and message |
| `POST /session` | Session ID and negotiated capabilities |
| `DELETE /session/{id}` | `null` |
| `GET`, `POST /session/{id}/timeouts` | Timeout object on read, `null` on update |
| `GET`, `POST /session/{id}/url` | Current top-level URL string on read, `null` after navigation |
| `GET /session/{id}/title` | Document title string |
| `POST /session/{id}/back`, `forward`, `refresh` | `null` |
| `POST /session/{id}/element`, `elements` | First matching element reference or array of references |
| `GET /session/{id}/element/{eid}/computedrole` | CDP role string |
| `GET /session/{id}/element/{eid}/computedlabel` | Accessible name string |

Use `{"using":"css selector","value":"#save"}` with zero implicit timeout
for immediate lookup in the top document. References use the W3C element
key and stay bound to the same node. A detached element returns
`stale element reference`. A new document or session forgets old IDs.
Only exposed ordinary nodes are supported. Ignored nodes and nonzero
implicit waits return `unsupported operation`. CDP role strings can differ
from WebDriver semantics outside the [measured cases](wpt-accessibility-mappings.md).

Send JSON objects for POST, including `{}` for commands without arguments.
Use `{"capabilities":{"alwaysMatch":{}}}` to start a session. The bridge
accepts one active session, matches `alwaysMatch` and `firstMatch` for
`goose-surf`, the local platform, normal page loading, no insecure
certificate exceptions, no window resizing and optional timeouts.

Timeouts follow the [pinned Set Timeouts cases](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/webdriver/tests/classic/set_timeouts/set.py).
Each setting accepts `null` or integer milliseconds from 0 through
2⁵³ − 1. Only `pageLoad` runs a timer in this subset. Navigation
waits for load, with `null` disabling the deadline and zero expiring
immediately. The bridge preserves large values on read and caps the
underlying Node timer at 2³¹ − 1 ms. The smoke client allows 15 seconds
per request. A stalled fixture exercises HTTP 500 `timeout` and recovery.

### Evidence and limits

The smoke adapts the [pinned Get Current URL case](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/webdriver/tests/classic/get_current_url/get.py#L26)
to a local HTTP copy of the encoded `<p>frame` fixture. It checks the
exact string from the current root frame, including query and fragment,
initial and explicit `about:blank`, and the final URL after a redirect.
Closing the tab out of band returns `no such window`. Unknown and ended
sessions return `invalid session id`. Both errors use HTTP 404.

These are local wire checks, separate from the [offline checks](webdriver-classic-offline.md).
They produce no official WPT results. For those use the [stock files](#stock-wpt).

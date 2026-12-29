# Local WebDriver Classic navigation and accessibility smoke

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

## Classic commands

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

## Evidence and limits

The smoke adapts the [pinned Get Current URL case](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/webdriver/tests/classic/get_current_url/get.py#L26)
to a local HTTP copy of the encoded `<p>frame` fixture. It checks the
exact string from the current root frame, including query and fragment,
initial and explicit `about:blank`, and the final URL after a redirect.
Closing the tab out of band returns `no such window`. Unknown and ended
sessions return `invalid session id`. Both errors use HTTP 404.

These are local wire checks, separate from the [offline checks](webdriver-classic-offline.md).
They produce no official WPT results. Stock pytest fixtures, WPT HTTPS,
frame switching and the closed-frame case, prompts, other Classic
commands, full WebDriver conformance and BiDi are outside this smoke.

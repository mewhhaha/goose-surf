# WebDriver BiDi

[`tools/webdriver.mjs`](../tools/webdriver.mjs) also speaks
[WebDriver BiDi](https://w3c.github.io/webdriver-bidi/). It is the same test
tool as the [WebDriver Classic server](webdriver-classic.md#server), with the
same start, the same fixture origins and one session at a time. No released
binary has or starts it.

## Connect

| WebSocket | Session |
| --- | --- |
| `ws://127.0.0.1:PORT/session` | None yet. The client sends `session.new`, or only `session.status`. |
| `ws://127.0.0.1:PORT/session/ID` | One that exists. Classic's New Session gives this address as `webSocketUrl` when a client asks for `webSocketUrl: true`. |

Several connections can share a session, and Classic commands work next to
them. Both protocols have the same names for things: a Classic window handle or
frame is the ID of its context, and an element or shadow root is a `sharedId`.
`unhandledPromptBehavior` as a single word, as Classic has it, does not cover
`beforeunload`, which is then accepted. A map with `default` covers it.

The server refuses a WebSocket whose request has an `Origin` or
`Sec-Fetch-Site` header or another `Host`, as it does for Classic, so a web page
cannot open one. Loopback does not isolate other local users. A session ends
with `session.end`, `browser.close` or Classic's Delete Session. That closes its
connections and windows, and removes its cookies, storage and downloads. A
connection that closes does not end the session.

BiDi changes nothing about [what pages can reach](webdriver-classic.md#what-pages-can-reach).
Certificates are always checked and no proxy is used, so `acceptInsecureCerts`
and a proxy other than `direct` are refused. A client can name local files
for an upload and a folder for downloads, as the standard has it.

## Commands and events

Every command of the BiDi standard and of the modules that other standards add
is known. `unsupported operation` marks what this browser has nothing for:

| Command | Unsupported |
| --- | --- |
| `bluetooth.*` | All 12. There is no Bluetooth. |
| `webExtension.install`, `uninstall` | There are no extensions. |
| `browsingContext.startScreencast` | Pages are not recorded. |
| `emulation.setForcedColorsModeThemeOverride` | `light` and `dark`. |
| `emulation.setScrollbarTypeOverride` | `classic`. Scrollbars take no place in a page. |
| `emulation.setTextLayoutModeOverride` | `mobile` |
| `emulation.setViewportMetaOverride` | `true` |
| `userAgentClientHints.setClientHintsOverride` | Any hints. The browser sends none. |
| `browser.createUserContext` | `acceptInsecureCerts: true` and proxies |

Taking such an override back with `null` succeeds.

The events are those of `browsingContext`, `input`, `log`, `network` and
`script`. A new subscription also hears of the contexts, realms and log entries
that are there already. `speculation` has no events here, because nothing is
prefetched.

- **Sandboxes** are isolated worlds. What a sandbox declares or puts on its
  window stays in it, and it sees nothing that the page's scripts put on theirs.
- **Policies.** A client's code may use `eval` where the page's policy forbids
  it to the page.
- **Preload scripts** run in a frame or window before its opener can see it.
- **Prompts.** A page asks to be left only if its user has touched it.
  `browser.createUserContext` can set other handlers than the session's.
- **Focus.** One window of a user context has the focus, the one last activated.
- **Network.** Requests, preflights and `data:` and `blob:` loads have events.
  A client can set any header of a request, `Host` and `Connection` included.
  The request goes to the address in its URL all the same.
- **Downloads.** If a link opens a window for a file, the events name the page
  with the link. The window stays open and empty.
- **Cookies.** The partition of a frame from another site has the cookies with
  `SameSite=None` and those kept for the page's site. That of a `sourceOrigin`
  has the origin's own and those kept for its site.
- **Pictures** in PNG, JPEG or WebP have at most 32,767 pixels a side and 268 million
  in all.

## Tests

| Test | Covers |
| --- | --- |
| [`test/webdriver-bidi.mjs`](../test/webdriver-bidi.mjs) | Who may connect, sessions, subscriptions, each module's main commands and events, a session shared with Classic, and refusals, over the wire |
| [`test/bidi-contracts.mjs`](../test/bidi-contracts.mjs) | The engine and host defects that the WPT files found, over DevTools |
| [`test/deep-values.mjs`](../test/deep-values.mjs) | Serialized page values that a page cannot forge |

```sh
KS_HOST= node test/webdriver-bidi.mjs
KS_HOST=out/ks-serve node test/webdriver-bidi.mjs
```

## Stock WPT

[`tools/wpt-wdspec.py`](../tools/wpt-wdspec.py) runs the 438 BiDi URLs with
stock wptrunner, set up as for [Classic](webdriver-classic.md#stock-wpt).
`--family interop` runs the 6 that use both protocols in one session.

```sh
python3 tools/wpt-wdspec.py out/MANIFEST.json out/bidi-node --wpt out/wpt \
    --python out/venv/bin/python --family bidi --host node --port 9000
python3 tools/wpt-wdspec.py out/MANIFEST.json out/bidi-native --wpt out/wpt \
    --python out/venv/bin/python --family bidi --host native --port 9000
```

### Results

[Build `c13095db`](https://github.com/mewhhaha/goose-surf/commit/c13095db9e83f6a36b5ebedf94322fa03ad9b376)
ran all 438 URLs once per host, and none was left out or timed out. Two stock
wptrunner processes per host had half of them each. The
[ledger](wpt-ledger.md#webdriver-bidi-first-attempts-488) has the receipts.

| Host | Pass | Fail | Setup error | Tests passed |
| --- | ---: | ---: | ---: | ---: |
| Node | 367 | 59 | 12 | 6,176 of 6,632 |
| Native | 366 | 60 | 12 | 6,170 of 6,632 |

A URL passes only if all its tests do. The
[72 URLs that did not pass](wpt-488.tsv) have a reason each:

| Reason | URLs |
| --- | ---: |
| The [command is unsupported](#commands-and-events): Bluetooth (21), screencasts (5), extensions, client hints, classic scrollbars, mobile text layout and viewport `<meta>` (4 each) | 46 |
| The [loading policy](webdriver-classic.md#what-pages-can-reach) refuses it: `file:` URLs (2), `acceptInsecureCerts`, a proxy | 4 |
| Pages lack the feature: speculation, WebTransport, `window.gc`, `showOpenFilePicker` | 4 |
| Surf differs from the standard | 14 |
| The test counts on something its page does not do, or on a password dialog | 4 |

The 14 differences are open work:

| Files | What happens |
| --- | --- |
| `script/*/sandbox.py` (3) | A sandbox sees what the page's scripts put on the window. |
| `script/*/csp_tentative.py` (2) | The page's policy refuses `eval` in a client's code once that code has waited. |
| `script/*/user_activation.py` (2) | `execCommand("copy")` works without a user activation. |
| `script/add_preload_script/execution_order_tentative.py` | The opener of a window or frame sees its empty document before the preload script ran there. |
| `browsing_context/download_*/` (2) | The download of a `target=_blank` link is reported in the window that opens for it. The test expects it in the page with the link. |
| `browsing_context/print/shrink_to_fit.py` | The end of the last block takes a second page. |
| `external/permissions/set_permission/set_permission.py` | A cross-origin frame has `storage-access` without asking. |
| `integration/cookies_with_network_events.py` | Cookies are not kept apart by top-level site. |
| `network/set_extra_headers/headers_name_standard_tentative.py` | Native only. The host sends its own `Host` and `Connection` headers. |

In the last group, the three `network/*/*_cached.py` files count one event for a
stylesheet that their page names three times, and two of them also count a
request for a module in a `<script>` that is never closed.
`network/continue_with_auth/action.py` expects a password dialog to stay open.

### Both protocols in one session

[Build `97aa6d6a`](https://github.com/mewhhaha/goose-surf/commit/97aa6d6a5058e69a922f0a9d75ff1e454c602778)
ran the 6 interoperability URLs once per host, with the same outcome on both.
The [ledger](wpt-ledger.md#webdriver-classic-with-bidi-first-attempts-490) has
the receipts.

| File | Tests passed | What didn't |
| --- | ---: | --- |
| `beforeunload_prompt.py` | 5 of 5 | |
| `bidi_upgrade.py` | 3 of 4 | One asks for `acceptInsecureCerts`. Certificates are always checked, so it gets no session. |
| `frames.py` | 1 of 1 | |
| `set_scrollbar_type_override.py` | 0 of 1 | It needs `classic` scrollbars, which this browser doesn't have. |
| `shared_id_node.py` | 7 of 7 | |
| `shared_id_window.py` | 5 of 5 | |

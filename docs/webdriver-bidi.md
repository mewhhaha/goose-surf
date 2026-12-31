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
them. A Classic window handle is the ID of its top-level context. Node
references are not shared yet: those of one protocol are unknown to the other
([#490](https://github.com/mewhhaha/goose-surf/issues/490)).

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
  window stays in it. It does see what the page's own scripts put on theirs,
  which the standard rules out.
- **Prompts.** A page asks to be left only if its user has touched it.
  `browser.createUserContext` can set other handlers than the session's.
- **Focus.** One window of a user context has the focus, the one last activated.
- **Network.** Requests, preflights and `data:` and `blob:` loads have events.
  The native host sends its own `Host` and `Connection` headers, whatever a
  client sets.
- **Pictures** in PNG, JPEG or WebP have at most 32,767 pixels a side and 268 million
  in all.

## Tests

| Test | Covers |
| --- | --- |
| [`test/webdriver-bidi.mjs`](../test/webdriver-bidi.mjs) | Who may connect, sessions, subscriptions, each module's main commands and events, and refusals, over the wire |
| [`test/bidi-contracts.mjs`](../test/bidi-contracts.mjs) | The engine and host defects that the WPT files found, over DevTools |
| [`test/deep-values.mjs`](../test/deep-values.mjs) | Serialized page values that a page cannot forge |

```sh
KS_HOST= node test/webdriver-bidi.mjs
KS_HOST=out/ks-serve node test/webdriver-bidi.mjs
```

## Stock WPT

[`tools/wpt-wdspec.py`](../tools/wpt-wdspec.py) runs the 438 BiDi URLs with
stock wptrunner, set up as for [Classic](webdriver-classic.md#stock-wpt).

```sh
python3 tools/wpt-wdspec.py out/MANIFEST.json out/bidi-node --wpt out/wpt \
    --python out/venv/bin/python --family bidi --host node --port 9000
python3 tools/wpt-wdspec.py out/MANIFEST.json out/bidi-native --wpt out/wpt \
    --python out/venv/bin/python --family bidi --host native --port 9000
```

# Drive a local Surf browser from the shell

Use Node 24 on Linux x86-64 and a trusted HTTP fixture you control. The CLI
uses Playwright Core as a client for [Surf's CDP subset](../CDP.md). It
doesn't install or launch Chromium.

```sh
bash build.sh --browser
npm ci --prefix examples --ignore-scripts
node tools/surf.mjs --help
```

## Run a form workflow

For a repeatable example without your own server, run
`node tools/test-surf-cli.mjs`. Its in-memory fixture accepts a name,
displays the submitted text and removes the form. The test compares the
resulting PNG byte for byte with a separately rendered reference page.

For your own fixture, replace the port, path and IDs below. Keep one
process open for the entire session. Omit `--json` for plain output.

```sh
node tools/surf.mjs --json --viewport 640x360 http://127.0.0.1:8123 <<'END'
open /
wait #result Ready
snapshot
fill #name Ada Lovelace
click #save
wait #result Saved Ada Lovelace
snapshot
screenshot saved.png
pdf saved.pdf
stop
END
```

## Start, connect and stop

- The default launch starts the pure-Goose `out/ks-serve` on an ephemeral
  loopback port. Pass `--node` to launch `host/ks-serve.mjs` instead. Both
  use the locally built `out/ks-engine`.
- To use a trusted Surf host you already run, supply its exact endpoint,
  for example `node tools/surf.mjs --connect ws://127.0.0.1:9222/devtools/browser http://127.0.0.1:8123`.
  Each Surf connection gets a fresh browser. You cannot resume another
  client's tabs, storage or references.
- The initial `start` reply reports `browserVersion`, `endpoint`, initial
  `viewport`, `owned` and the PID for an owned host. Treat the endpoint as
  private. `status` reports ownership, version, endpoint, contexts, pages
  and the selected page, if any. `stop`, `quit` or EOF disconnects the
  client. Only the process that launched a host terminates it.

## Command reference

Send one command per line with single spaces between arguments. Text
occupies the rest of the line, trimmed at the end. There is no shell
quoting or script evaluation. Paths start with a single slash and
resolve against the fixture origin.

| Command | Behavior |
| --- | --- |
| `contexts`, `context create`, `context close c2` | List, create or dispose isolated browser contexts. Disposal closes their tabs. The initial context is `c1`. |
| `open /path`, `open /path c2` | Create and select a tab in `c1` or the specified context. After closing `c1`, specify another context. |
| `pages`, `focus p2`, `use p2`, `close` | List CLI-created tabs, bring one to the front, or close the selection. Closing the selected tab clears selection. Page and context IDs are never reused in a session. |
| `goto /path`, `reload`, `back`, `forward`, `history` | Navigate the selected tab or read its entries and zero-based `currentIndex`. Traversal past the fixture history returns `history`. |
| `wait #id`, `wait selector #id`, `wait #id Ready` | Wait for a visible element, optionally followed by exact text content. |
| `wait text Saved Ada`, `wait url /done` | Wait for a unique visible exact text match (whitespace normalized) or an exact fixture URL including query and fragment. |
| `wait load`, `wait networkidle` | Wait for load or Playwright's network quiet period. For late application updates prefer a content condition. |
| `wait expr #ok.checked == true` | Compare `value`, `checked`, `disabled` or `textContent` with literal text using `==` or `!=`. Booleans use `true` and `false`. |
| `snapshot` | Read a compact accessibility tree and control list with element references. |
| `fill @1 Ada`, `type #name 123` | Replace text or type at the current insertion point in a text input or textarea. |
| `click @2`, `press #name Enter`, `scroll @3` | Click, send a key, or scroll a control into view. Keys are Enter, Tab, Escape, Space, Backspace and the four arrow keys. |
| `select #color blue`, `check @4` | Choose one unique option by value, or ensure a checkbox or radio is checked. |
| `events`, `console`, `errors` | Read the last 200 events for this tab, just console messages, or page exceptions and console errors. Reads retain the log across navigations. |
| `viewport 800x480` | Resize this tab. The startup default is 720×360 and the maximum is 1920×1080. |
| `media print dark reduce`, `media reset` | Apply one or more of screen/print, light/dark and reduce/no-preference. Omitted settings persist until reset. |
| `screenshot name.png`, `pdf name.pdf` | Save the current viewport as PNG or print the document through `Page.printToPDF`. Use a new basename in the working directory. No directories or overwrites. |

Events include load, console, page exceptions and same-origin request,
response and request failure notifications exposed by Surf. Network
records include paths and methods or status codes, omitting query strings,
headers and bodies. Paths and messages are limited to 1024 UTF-16 units.
Worker-internal requests and a complete network trace are unavailable.

## Agent protocol

Read one JSON object per line, starting with `start`. Version 1 includes
`command`, `ok` and result fields or an `error` with `code` and `message`.
Host diagnostics go to stderr. PNG and PDF bytes go only to files.
Exit codes are 0 for success, 1 for operational errors, 2 for usage and
3 for timeouts. The command deadline defaults to 5000 ms.
`--timeout` accepts 1–30000 ms. By default any error ends the session.

Actions accept a unique simple ID like `#save` or a snapshot reference
like `@2`. References track the actual node on one page. A replacement
gets a new reference even if it has the same ID. Navigation invalidates
references. A missing ID returns `missing`, duplicates return `ambiguous`
and an unknown, detached or wrong-page reference returns `stale`.
No action is automatically retried on another node.

With `--interactive`, wait for each reply. A retained node that explicitly
reports detachment before dispatch permits this one recovery path.

```json
{"version":1,"command":"click","ok":false,"page":"p1","target":"@2","recoverable":true,"dispatched":false,"error":{"code":"stale","message":"Node detached before action. Take a new snapshot or quit."}}
```

Only continue on this combination of `stale`, `recoverable:true` and
`dispatched:false`. Send `snapshot` and explicitly choose a current
target, or end the session. Other commands terminate recovery. Check
every reply even on a clean exit. Errors after dispatch remain terminal.

## Loading and isolation limits

Follow the [loading policy](loading-policy.md). Use only literal
`http://127.0.0.1:PORT` with an explicit non-default port. The CLI rejects
conflicting `KS_FIXTURE_ORIGINS`, passes the exact origin to owned hosts
and checks page origins around actions. It identifies Surf on a single
loopback WebSocket without following redirects and installs a per-connection
filter for the fixture's HTTP and WebSocket traffic. The native broker
enforces its own origin list. For externally launched native hosts, set
that list when starting the host. The Node adapter is for trusted tests
and lacks the native broker's enforcement.

There is no remote listener, host discovery, profile or credential
import, arbitrary file navigation, policy override, raw CDP command,
general JavaScript evaluation or unrestricted selector language.
Snapshot actions cover text fields, buttons, selects, checkboxes and
radios. Use disposable fixture data since snapshots, URLs and console
messages may expose page content.

## Verification

```sh
node --test tools/test-surf-cli.mjs         # offline contracts
node tools/test-surf-cli.mjs --lifecycle   # startup, empty tabs, quit
node tools/test-surf-cli.mjs               # full native suite
node tools/test-surf-cli.mjs --node        # full Node adapter suite
```

The [CLI workflow](../.github/workflows/surf-cli.yml) builds once and
runs the full suite on both hosts. The test runner also accepts
`KS_HOST=out/ks-serve` for native and `KS_HOST=` for Node. The original
`--live` invocation still works.

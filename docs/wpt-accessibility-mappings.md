# WPT accessibility mappings and browser checks

At [WPT ed5a113](https://github.com/web-platform-tests/wpt/tree/ed5a113c628a2fe255aad1861b2b6e6c230b1817),
300 of the 301 `aamtest` URLs assert what Linux's accessibility API, AT-SPI,
says. Run by stock wptrunner, **295 of the 300 pass and 5 fail on each Surf
host**. The last URL only asserts macOS.

The released hosts still publish no accessibility tree to the operating
system. An [opt-in part of the WebDriver tool](#the-at-spi-provider) does it
for the browser that it drives. The 93 URLs that also assert Windows UI
Automation, 10 that assert macOS and 2 that assert IAccessible2 have no result
for those platforms.

## Which runner can supply evidence?

| Evidence | Runner and dependencies | Surf coverage |
| --- | --- | --- |
| ARIA reflection | DOM assertions in JS `testharness` pages, such as reading `ariaLabelledByElements` | Can check which element the property returns. This alone says nothing about the computed name. |
| Computed role or accessible name | `test_driver.get_computed_role(element)` or `get_computed_label(element)`, used by `wai-aria/scripts/aria-utils.js` and AccName pages | The [patched Surf runner](../test/wpt-testdriver.patch) reads `role` or `name` by object ID via CDP. The local Classic bridge also exposes these strings for ordinary elements. |
| Accessible description | CDP `Accessibility.getPartialAXTree` → `description` | Local browser comparison only. Classic computed label returns the name. There is no corresponding description command in this pair. |
| Platform role, property, relation, state or event | Python `aamtest` under wptrunner with Classic **and** the applicable OS wrapper | AT-SPI on Linux through the [provider](#the-at-spi-provider). `unavailable-platform-api` for the other platforms. A CDP string cannot prove a platform enum, string or event. |

The pinned [WebDriver executor](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/tools/wptrunner/wptrunner/executors/executorwebdriver.py#L604-L626)
resolves a single selector with `POST /session/{id}/elements`, then calls
`GET /session/{id}/element/{eid}/computedrole` or `…/computedlabel`.
The [test-only bridge](webdriver-classic.md) supports these paths with
immediate CSS lookup in the top document. The patched runner bypasses
Classic. Neither path runs the Python platform assertions.

## Count each mapping URL once

The pinned files are **182 core-aam, 113 html-aam, 4 mathml-aam and 2 aria**.
There are no `aamtest` entries under `wai-aria`, `accname`, `svg-aam`,
`graphics-aam`, `dpub-aam` or `css-aam`. Directory names alone cannot
identify a runner. The [fixture selectors and wrappers](https://github.com/web-platform-tests/wpt/tree/ed5a113c628a2fe255aad1861b2b6e6c230b1817/core-aam/aamtests/support)
require the following providers and bindings.

| Platform fixture | URLs, overlapping | How the wrapper finds the target |
| --- | ---: | --- |
| Linux AT-SPI 2 (`atspi`) | 300 | PyGObject `gi`, Atspi 2.0 and GLib, registered application on the accessibility bus, web document with matching DocURL or URI, accessible ID |
| macOS AX API (`axapi`) | 10 | NSAccessibility provider, Python ApplicationServices and Cocoa, AXWebArea and AXDOMIdentifier. This wrapper does not check the URL. |
| Windows UI Automation (`uia`) | 93 | COM via `comtypes` and UIAutomationCore.dll, Document Value matching the URL and AutomationId |
| Windows IAccessible2 (`ia2`) | 2 | MSAA/IA2 provider, `comtypes` and `ia2`, document accValue matching the URL and IA2 id attribute |

The disjoint groups are 203 AT-SPI only, 88 AT-SPI + UIA, 4 AT-SPI + AX,
3 AT-SPI + AX + UIA, 2 with all four and 1 AX only
(`/mathml-aam/aamtests/attribute/mmultiscripts.py`). On Linux 300 apply and
one does not. The [pytest recorder](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/tools/wptrunner/wptrunner/executors/pytestrunner/runner.py#L147-L152)
omits platform-inapplicable subtests. A harness status of OK alone supplies no mapping evidence.

All 301 files set and read `session.url`. Five also run a script, for dynamic
error-message relations or for checked, disabled and invalid state changes.
None calls computed role or label. The pinned PID helper has no case for Surf
and falls back to the product name, so a bus with a second `goose-surf` on it
could answer for the wrong browser. The runner below has a bus of its own.

### Reproduce the offline inventory

Use Python 3.11+, a local checkout at the pin and the original full
[v9 manifest](wpt-shards.md). The [inventory](../tools/aam_wpt.py) reads
Git metadata and Python syntax without importing WPT. It reports URL,
blob, source digest, fixtures and script dependency per file. Parameters,
methods and repeated fixture uses never add URLs.

```sh
mkdir -p out
python3 -B tools/test-aam-wpt.py -v
python3 -B tools/aam_wpt.py --wpt "$WPT_SRC" --manifest "$WPT_MANIFEST" > out/aam.json
```

The pin is `ed5a113c628a2fe255aad1861b2b6e6c230b1817`. The full manifest
SHA-256 is `eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4`.
The independent digest of the 301 source checksums is
`5ff405a4a321a391b42b72e6da3f5197b13f45371c8663317dfcbbbb476048a9`
(lowercase SHA-256, two spaces, root-relative URL and LF, in URL order).

## The AT-SPI provider

```sh
node tools/webdriver.mjs --host node --port 9000 \
  --fixture-origin http://127.0.0.1:9100 \
  --accessibility-bus "$AT_SPI_BUS_ADDRESS"
```

With `--accessibility-bus`, the [WebDriver server](webdriver-classic.md#server)
puts an application named `goose-surf` on that bus, with a window per tab and
the objects of its page. Assistive technology reads it with libatspi like any
other application. Nothing is on a bus without the option, and only the
address of a Unix socket is accepted. The browser hosts take no part: the code in
[`tools/atspi`](../tools/atspi) is JavaScript that talks D-Bus by itself and
reads and acts over the driver's own DevTools connection. The hosts' sandbox
and loading rules stay as they are. No released binary has any of it.

What it says comes from two places.

* Roles, names, descriptions, values, states and references are those of the
  engine's [accessibility tree](../CDP.md#accessibility-snapshots), the same on
  both hosts. That tree gained the HTML-AAM and MathML-AAM roles and the
  properties for states and relations with this work.
* The tables from these to AT-SPI are those of
  [Core-AAM](https://w3c.github.io/core-aam/),
  [HTML-AAM](https://w3c.github.io/html-aam/) and
  [MathML-AAM](https://w3c.github.io/mathml-aam/) of 16 December 2026, and not
  what the tests expect. The five failures below come from that.

Objects have the interfaces Accessible, Component, Action, Text, EditableText,
Hypertext, Hyperlink, Value, Table, TableCell, Selection, Image and Document
where they apply. An action calls `click()` on its element. Text is typed
through DevTools input, so the page gets trusted events. While a client
listens, the provider reads the pages about every 50 milliseconds and sends
events for what is different: states, names, values, text, selections,
children, windows and finished loads.

What the browser can't tell is an error on the bus and not a guess. That holds
for the places of characters, where lines break and selections outside text
fields. Generated content is missing from the text, and white space that only
CSS preserves is collapsed. A change that is undone between two readings
sends no event. While a page waits for a prompt, its objects stay as they
were, and prompts have no objects.

[`test/atspi-provider.py`](../test/atspi-provider.py) checks it with libatspi
on a private bus, and that it is off by default.

### Run the pinned tests

Use Linux with `dbus-daemon`, `at-spi2-core` and PyGObject with Atspi 2.0. The
virtual environment of the [wdspec runner](webdriver-classic.md#stock-wpt)
serves here too if it was made with `--system-site-packages`. The WPT checkout
needs `core-aam`, `html-aam`, `mathml-aam` and `aria` as well.

```sh
python3 tools/wpt-aamtest.py out/MANIFEST.json out/aam-node --wpt out/wpt \
  --python out/venv/bin/python --host node --port 9000
python3 tools/wpt-aamtest.py out/MANIFEST.json out/aam-native --wpt out/wpt \
  --python out/venv/bin/python --host native --port 9000
```

[`tools/wpt-aamtest.py`](../tools/wpt-aamtest.py) starts a bus and a registry
for the run, apart from the desktop's own. It keeps WPT's deadlines, retries
nothing, reads no expectations and writes `receipt.json` for
`tools/wpt-ledger.py --aamtest`.

### Results

[Build `83b6eb50`](https://github.com/mewhhaha/goose-surf/commit/83b6eb50793e62d9bba9582a1fbf3ce11397c9b2)
ran all 301 URLs once per host. The [ledger](wpt-ledger.md#accessibility-mappings-over-at-spi-489)
has the receipts.

| Host | Provider | Pass | Fail | Not for Linux | Subtests |
| --- | --- | ---: | ---: | ---: | ---: |
| Node | AT-SPI | 295 | 5 | 1 | 383 of 388 |
| Native | AT-SPI | 295 | 5 | 1 | 383 of 388 |

The same five fail on both hosts and stay recorded as failures.

| Files | Expected | Surf says | Why |
| --- | --- | --- | --- |
| `html-aam/…/input_date.py`, `input_datetime_local.py`, `input_week.py` | `CALENDAR` | `DATE_EDITOR` | HTML-AAM has `ATK_ROLE_DATE_EDITOR` for these fields. |
| `html-aam/…/datalist.py` | `LIST_BOX` | no object | A `datalist` is `display: none`, and Surf shows its options in no other way. HTML-AAM maps it. |
| `mathml-aam/role/link.py`, `mathml-link-with-onclick` | `LINK` | `SECTION` | The test calls it a browser heuristic: an `a` with no `href` and a click handler. |

As a control, Chromium 160.0.8195.19 opened the 385 documents of these tests
with its own AT-SPI support, on the same kind of bus. It gives Surf's answer
in all five cases. Both browsers have an object for 377 of the documents'
targets, and its role is the same for 367. For seven of the other ten Surf has
the role of the specification, such as `MARK` where Chromium says `STATIC`.
Three are links in MathML, which Chromium gives the role `SECTION`. The tests
have not run on Chromium. That needs its own WebDriver server.

Without the option, every AT-SPI assertion ends in a setup error:
`Couldn't find browser goose-surf in accessibility API ATSPI`.

### What remains

* UI Automation, IAccessible2 and the macOS API need a Surf that runs on
  Windows or macOS. There is none, so their assertions stay unverified.
* The provider belongs to a test tool. A Surf that people use with a screen
  reader would need one in the product, which would give a host access to a bus.
  That is a change to the released capabilities and to what the review in
  [#95](https://github.com/mewhhaha/goose-surf/issues/95) covers.
* Nobody has tried it with a screen reader. These tests cover mappings and not
  whether pages can be used.

## Local browser pilot

Use Linux x86-64, Node 24+, Playwright Core and the Chromium headless
shell. Set `KITESURF_TEST_DEPS` to the directory containing Playwright
Core and `CHROMIUM` to the executable. No WPT checkout is needed for
the [pilot](../test/a11y-mapping-pilot.mjs). It serves fixed HTML on an
ephemeral loopback port and starts a fresh local session. The comparison
uses direct Chromium CDP, independent of the Surf bridge.

```sh
bash build.sh --browser
KS_HOST= node test/a11y-mapping-pilot.mjs > out/a11y-node.json
KS_HOST=out/ks-serve node test/a11y-mapping-pilot.mjs > out/a11y-native.json
node test/webdriver-classic.mjs --chromium
KS_HOST= node test/webdriver-classic.mjs
KS_HOST=out/ks-serve node test/webdriver-classic.mjs
```

Each of 21 documents contributes one role, name and description. Role and
name must agree through **both** CDP and Classic to count once. Missing
descriptions compare as empty strings. The JSON arrays retain the values
for each `verified` or `mismatch` field. A changed Chromium control,
missing target or unexpected mismatch fails the run.

| Linux host vs Chromium 1259 (160.0.8195.19) | Role | Name | Description | Verified | Mismatch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Node | 21/21 | 21/21 | 21/21 | 63 | 0 |
| Pure-Goose ks-serve | 21/21 | 21/21 | 21/21 | 63 | 0 |

The first three documents use the exact inline fragments from
`/core-aam/aamtests/` with the WPT HTML boilerplate. The Linux subtests make
these independent observations on node `test`.

| Source and subtest | Browser field | Required AT-SPI assertion |
| --- | --- | --- |
| `role/button.py` / `test_atspi[no-attributes]` (one of four variants) | role `button` | `Accessible.get_role(node) == atspi.Role.PUSH_BUTTON` |
| `attribute/aria_label.py` / `test_atspi` | name `hello world` | `Accessible.get_name(node) == "hello world"` |
| `attribute/aria_description.py` / `test_atspi` | description `hello world` | `Accessible.get_description(node) == "hello world"` |

The button also requires AXRole `AXButton` with no AXSubrole on macOS and
UIA CurrentControlType Button on Windows. The remaining pilot documents cover the eight
ordinary pinned Classic role/label examples, hidden and ordered references,
SVG title and description, slots and shadow reference targets.

Five differences on each host (four names and one description) disappeared
when accessibility reads began following the designated shadow target.
The reflected property still returns the host. Both hosts now compute
`From hostLabel 1` for `<span>From host</span><label>Label 1</label>`.
The pilot requires all 63 fields to match.

The separate [whitespace regression suite](../test/playwright-features.mjs)
checks Chromium 1259 before and after layout changes. Adjacent inline text
joins unless the author supplies whitespace. A block, a line break or a
control can separate words. A hidden label can contribute its descendants,
while a visible label skips hidden text. A subtree under `display: none`
has no inline boxes, so its referenced children are space-separated.

These local checks contribute no platform receipts to the [WPT ledger](wpt-ledger.md).

# WPT accessibility mappings and browser checks

At [WPT ed5a113](https://github.com/web-platform-tests/wpt/tree/ed5a113c628a2fe255aad1861b2b6e6c230b1817),
**0 of 301 `aamtest` URLs are runnable on either headless Surf host**.
All 301 require an operating system accessibility provider. Neither host
publishes one. The local browser pilot below verifies 63 of 63 fields per
host and awards **zero WPT passes**.

## Which runner can supply evidence?

| Evidence | Runner and dependencies | Surf coverage |
| --- | --- | --- |
| ARIA reflection | DOM assertions in JS `testharness` pages, such as reading `ariaLabelledByElements` | Can check which element the property returns. This alone says nothing about the computed name. |
| Computed role or accessible name | `test_driver.get_computed_role(element)` or `get_computed_label(element)`, used by `wai-aria/scripts/aria-utils.js` and AccName pages | The [patched Surf runner](../test/wpt-testdriver.patch) reads `role` or `name` by object ID via CDP. The local Classic bridge also exposes these strings for ordinary elements. |
| Accessible description | CDP `Accessibility.getPartialAXTree` → `description` | Local browser comparison only. Classic computed label returns the name. There is no corresponding description command in this pair. |
| Platform role, property, relation, state or event | Python `aamtest` under wptrunner with Classic **and** the applicable OS wrapper | `unavailable-platform-api` on Node and native. A CDP string cannot prove a platform enum, string or event. |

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
(`/mathml-aam/aamtests/attribute/mmultiscripts.py`). On Linux that leaves
300 blocked and one inapplicable. The [pytest recorder](https://github.com/web-platform-tests/wpt/blob/ed5a113c628a2fe255aad1861b2b6e6c230b1817/tools/wptrunner/wptrunner/executors/pytestrunner/runner.py#L147-L152)
omits platform-inapplicable subtests. A harness status of OK alone supplies no mapping evidence.

A live run needs a Surf wptrunner product with an `aamtest` pytest executor,
`WDSPEC_CONFIG_FILE`, the stock Classic session and timeout fixtures, and
trusted wptserve HTTPS for `/webdriver/tests/support/inline.py`. All 301
files set and read `session.url` (POST and GET). Five also need
`POST /session/{id}/execute/sync` for dynamic error-message relations or
checked, disabled and invalid state changes. None calls computed role or
label. The local bridge lacks script execution and stock window, prompt
and frame cleanup. Keep timeout restoration, session deletion and teardown
checks. Verify exclusive process and document ownership before querying a
desktop. The pinned PID helper has no Surf mapping and can fall back to
a product name.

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

| Linux host vs Chromium 1259 (160.0.8195.19) | Role | Name | Description | Verified | Mismatch | Platform URLs executed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 21/21 | 21/21 | 21/21 | 63 | 0 | 0/301 |
| Pure-Goose ks-serve | 21/21 | 21/21 | 21/21 | 63 | 0 | 0/301 |

The first three documents use the exact inline fragments from
`/core-aam/aamtests/` with the WPT HTML boilerplate. The Linux subtests
would still need the following independent observations on node `test`.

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
All 301 OS platform URLs remain `unavailable-platform-api` on both hosts.

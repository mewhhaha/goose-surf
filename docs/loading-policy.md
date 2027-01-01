# Loading policy for native releases

Use Goose Surf only with trusted fixtures. A test author controls the
document, its resources and the automation client. The host listens on
loopback. Treat a connected CDP client as a local program with access to
the host's files and browser context.

## Allowed destinations

Start the native host with an exact list of the fixture origins needed
by the test. For example, from the project directory run

```sh
KS_FIXTURE_ORIGINS=http://127.0.0.1:8080 tools/limited-browser --port 0
```

With this setting the [native host](../src/ks_host_io.goose) restricts the
[Goose transport](../src/ks_http1.goose) to listed loopback HTTP origins and
corresponding WS endpoints. HTTPS entries do not authorize plain HTTP or WS,
and they authorize nothing until you also name a
[fixture authority](#https-fixtures). Redirect targets and
worker loads must also qualify. Omitting the list permits
other loopback ports. A list can also give fixtures
[names of their own](#names-and-proxies-for-fixtures).
Do not rely on the Node adapter for enforcement.
Keep other local services separate from the fixtures. As in Chromium, both hosts
refuse every load from a port on the Fetch standard's list of bad ports, such as
6667, whatever the list allows.

## HTTPS fixtures

HTTPS is off by default. To load a local HTTPS fixture, list its exact origin
and name a PEM file with the one certificate authority that signed it.

```sh
KS_FIXTURE_ORIGINS=https://localhost:8443 KS_FIXTURE_CA=./ca.pem \
  tools/limited-browser --port 0
```

| Setting | Effect |
| --- | --- |
| Neither | Plain loopback HTTP only. HTTPS and WSS are refused. |
| `KS_FIXTURE_ORIGINS` alone | The listed HTTP origins. HTTPS entries stay refused. |
| Both | The listed origins. WSS follows the matching HTTPS entry. |
| `KS_FIXTURE_CA` alone, or a file without exactly one authority | The host does not start. |

The same limits apply as for HTTP. Only `localhost`, `127.0.0.1`, `[::1]` and
[listed fixture names](#names-and-proxies-for-fixtures) qualify, and redirects, frames, workers, subresources and sockets are each
checked against the list. An HTTPS origin and an HTTP origin on the same port
are different entries.

The host checks every certificate against that authority alone. It ignores
the system's authorities. The certificate must be signed directly by the
authority with SHA-256, be valid now, allow server authentication and carry
the exact name or address in its subject alternative names. Wildcards and
common names do not count. A failed check ends the connection before any
request is sent. `ignoreHTTPSErrors` and `Security.setIgnoreCertificateErrors`
do not change this, and there is no setting that does.

The [TLS client](../src/ks_tls.goose) speaks TLS 1.3 with X25519 and
AES-128-GCM and accepts RSA (2048 to 4096 bits) and P-256 certificates. A
server that offers anything else is refused. It does not check revocation. Make a
new authority for each run and keep its key out of the browser's reach, as
[the test helper](../test/fixture-ca.mjs) does. The Node adapter
uses Node's TLS and does not read `KS_FIXTURE_CA`.

[The regression test](../test/native-https.mjs) covers the loads and each denial.

```sh
KS_HOST=out/ks-serve node test/native-https.mjs
```

This is a facility for local fixtures. Independent review of the isolation
boundary is [still pending](isolation-review-packet.md) and has not covered it.

## Names and proxies for fixtures

Some tests need several sites, such as `www.web-platform.test` next to
`web-platform.test`, or a proxy. Both are off by default.

```sh
KS_FIXTURE_ORIGINS=http://example.test:8000,http://www.example.test:8000 \
KS_FIXTURE_PROXY='*.away.test=http://example.test:8000' \
  tools/limited-browser --port 0
```

An entry of `KS_FIXTURE_ORIGINS` can have a name under `.test` or `.localhost`,
which [RFC 6761](https://www.rfc-editor.org/rfc/rfc6761) reserves so that they
belong to nobody. The host does not look names up. It connects to `127.0.0.1`
for every listed one and refuses all others, including subdomains of a listed
name. A name outside of those two domains stops the host from starting. An HTTPS
certificate must carry the exact name.

`KS_FIXTURE_PROXY` holds rules separated by commas. The first rule that fits a
request applies, even if the list has its origin.

| Rule | Requests that go through the proxy |
| --- | --- |
| `away.test=ORIGIN` | Those to `away.test` on any port |
| `*.away.test=ORIGIN` | Those to any name below `away.test`, but not to itself |
| `away.test:99=ORIGIN` | Those to port 99 of `away.test` |

`ORIGIN` must be in `KS_FIXTURE_ORIGINS`, so a proxy never adds a place that the
host connects to. What the proxy connects to is up to the proxy, so use one that
answers from fixtures. The proxied host must be `127.0.0.1` or a name under
`.test`, `.localhost` or `.wpt`. Those names need no entry in the list. A rule
that breaks these limits stops the host from starting.

HTTP requests go to the proxy itself. For HTTPS and sockets the host asks it for
a tunnel with `CONNECT`. The proxied server still needs a certificate for its
own name from the authority in `KS_FIXTURE_CA`, and the proxy cannot vouch for it.
A failed tunnel is `net::ERR_TUNNEL_CONNECTION_FAILED`. HTTPS through a
proxy that is itself reached over HTTPS is refused.

The settings hold for the whole life of the host, and no page or CDP command can
change them. Connections, tunnels and rules end with the process. There is no
support for proxy scripts (PAC), proxy credentials or the usual `http_proxy`
variables. The Node adapter reads neither setting.

[The regression test](../test/native-sites.mjs) covers the loads, each denial and
what is left after the host stops.

```sh
KS_HOST=out/ks-serve node test/native-sites.mjs
```

The review that is [still pending](isolation-review-packet.md) has not covered
this either.

## HTTP/2 for fixtures

Both hosts speak HTTP/1.1. A fixture that needs HTTP/2 can be listed for it.

```sh
KS_FIXTURE_ORIGINS=https://localhost:8446 KS_FIXTURE_CA=./ca.pem \
KS_FIXTURE_H2=https://localhost:8446 \
  tools/limited-browser --port 0
```

`KS_FIXTURE_H2` holds exact HTTPS origins separated by commas. For those the host
offers `h2` and `http/1.1` in the TLS handshake (ALPN) and uses the one that the server
picks. It makes no offer to any other origin and never uses HTTP/2 without TLS or
through a proxy. The setting opens no new destination.

| Host | What each entry must be | Otherwise |
| --- | --- | --- |
| Native | In `KS_FIXTURE_ORIGINS`, with `KS_FIXTURE_CA` set | The host does not start |
| Node | On loopback or under `.test` or `.localhost` | The host does not start |

The Node host also refuses the connection if such a name leads to another machine.
On native, the certificate checks are the same as for any HTTPS fixture. WebSockets use
HTTP/2 when the server allows it ([RFC 8441](https://www.rfc-editor.org/rfc/rfc8441)).
On the Node host they need a release that can do so. Node 24.22 and 26 can. With 24.12
such a socket fails.
There is no server push, and interim responses such as 103 are skipped.
A `Host` or `Connection` header that a DevTools client sets has no effect there.

The [native client](../src/ks_http2.goose) closes the connection on any frame or
header that breaks [RFC 9113](https://www.rfc-editor.org/rfc/rfc9113) or
[RFC 7541](https://www.rfc-editor.org/rfc/rfc7541) in a way that it checks for. Node's library is more
lenient in three of the [tested cases](../test/http2.mjs). It ignores a pushed stream
and header fields with a line break.

```sh
KS_HOST=out/ks-serve node test/http2.mjs
node test/http2.mjs
```

The pending [review](isolation-review-packet.md) has not covered this either.

## Local HTML files

Serve the fixture directory over loopback HTTP. For example, run
`python3 -m http.server 8080 --bind 127.0.0.1 --directory ./fixtures`
and navigate to an HTML file under `http://127.0.0.1:8080/`. Relative
iframe URLs resolve against the HTTP document. Include every fixture
origin in `KS_FIXTURE_ORIGINS` if you use that setting.

A top-level `file:` navigation rejects with `net::ERR_UNKNOWN_URL_SCHEME`.
Playwright receives a failed request and no response. The current document
and history length stay unchanged. A child targeting a file URL gets an
error document and the embedding page can finish loading.

The four [upstream Playwright cases](https://github.com/mewhhaha/goose-surf/issues/13)
remain recorded as failures. The separate `localDocumentNavigation` check
covers the supported path.

| Original operation | Upstream file URL | Loopback HTTP |
| --- | --- | --- |
| Open an HTML page | Rejected | One frame at the requested URL |
| Load two child documents | Rejected | Three frames with resolved URLs |
| Follow a link and go back | Initial load rejected | Original document runs again and accepts evaluation |
| Read the navigation response | Rejected | HTTP 200 and the expected body |

After building the browser and installing the [test dependencies](../ROADMAP.md#animation-checks),
run from the project root

```sh
KS_HOST=out/ks-serve node test/playwright-features.mjs localDocumentNavigation
```

## Public loading

Public network destinations are outside the supported release boundary.
Goose Surf has no public browsing mode. A future release that admits
external content needs a separately reviewed design covering origin
isolation, all network entry points, local resource access, storage and
service lifetime. Decide which destinations the deployment authorizes
before exposing an option to enable it. Apply the same rules to main
documents, redirects, frames, workers, subresources and sockets.

For release evidence, record the reviewed commit, platform and dependency
versions, test results, reviewer and outstanding findings. An independent
reviewer must confirm the isolation boundary before this policy can
change. The local compatibility results and resource checks alone cannot
establish that boundary.

## Local evidence for independent review

The [isolation review packet](isolation-review-packet.md) records the current
pure-Goose checks and how to repeat them on a local archive. The independent
decision for [#95](https://github.com/mewhhaha/goose-surf/issues/95) is pending.

The [v0.1.0-alpha.1 scorecard](releases/v0.1.0-alpha.1/README.md)
records local checks on both Linux packages at `803a908`. The
[review of release evidence](alpha-1-review.md) links those results to
the published archives. Independent review of isolation is still open.

Earlier checks used the engine and host from
[`715000b`](https://github.com/mewhhaha/goose-surf/commit/715000b94fe83804ddb0e8c89dd8be15bc0a05b0).
The platform was x86-64 Linux 7.3.8-1-cachyos with GooseW 2026.6-1,
Clang 23.1.5, libsoup 3.8.1, json-c 0.19, libcrypto 4.1.1, ICU 78.3
and Fontconfig 2.18.4.

The [process checks](../test/process-budgets.py) exercised per-page RSS,
elapsed time, CPU time, combined RSS, replacement of a stopped page and
refusal to start without Landlock. All passed. The [compatibility
results](../ROADMAP.md#image-replacement-css-and-animation-at-715000b)
cover trusted local fixtures. No independent reviewer has signed off.
External destinations and untrusted pages remain outside the release.

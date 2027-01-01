# Isolation review packet

[Issue #95](https://github.com/mewhhaha/goose-surf/issues/95) stays open.
The proposed scope matches the [current policy](loading-policy.md). Use
trusted local fixtures and trusted automation clients only. Public destinations
and untrusted pages remain out of scope.

- [ ] `independent_review_owner: PENDING` — name an independent human reviewer.
- [ ] `review_decision: PENDING_INDEPENDENT_REVIEW` — record their dated decision
  against the exact revision and archive hashes, including unresolved conditions.
- [ ] Review each intended release package and platform. Resolve blocking findings
  and review any policy change separately before expanding access.

Keep sensitive findings and raw diagnostics private. Share only the decision,
conditions and sanitized evidence. Automated passes cannot grant approval.

## Local evidence

The [machine record](isolation-review.json) identifies the local Linux x64
archive, both static executables, manifest, toolchain and test dependencies
at [`54ceb6a4`](https://github.com/mewhhaha/goose-surf/commit/54ceb6a4b8deb863912476620eb22548e310b845).
This is a review build on CachyOS. Published archives and Ubuntu were not tested.

| Check on the extracted archive | Observation |
| --- | --- |
| [Native origins](../test/native-origins.mjs) | The allowed loopback fixture loaded. Zero requests reached the second fixture across direct fetch, redirects, worker fetch, WebSocket and navigation. |
| [Limits and recovery](../test/native-limits.mjs) | With a two-engine cap, the host refused a third page. Oversized messages in both directions exceeded the 32 KiB cap and crashed only the affected page. The peer survived and a replacement worked. |
| Connection and idle limits | Queued and active cancellations freed HTTP capacity at 24 exchanges per origin. A 1 MiB idle browser budget forced exit 70. |
| [Process budgets](../test/process-budgets.py) | At 1 MiB RSS, 1 s wall and 1 s CPU, pages exited after 152, 1,051 and 1,074 ms elapsed respectively. Each factory survived. At 64 MiB combined RSS one of three pages stopped and a replacement stayed up. |
| Sandbox startup | The page had NoNewPrivs, seccomp mode 2, one filter beyond the factory and soft/hard CPU limits of 1 s. Denying Landlock creation, Landlock restriction or seccomp installation separately produced exit 70 with no stdout in all three runs. |

The separate [package suite](../tools/test-browser-package.py) repacked the same
binaries and passed **68/68** cases on each host with Playwright Core 1.65.1,
plus screenshot, target startup, native limits and worker lifetime checks.
The Node adapter does **not** enforce `KS_FIXTURE_ORIGINS`. Running the origin
suite against it failed the native assertion for redirect, direct and worker
fetches. Use the native broker for origin restrictions.

## Reproduce

Use a clean checkout at the recorded revision on Linux x86-64-v3 with Landlock,
seccomp, procfs, Python 3.12+, Node, npm, GNU binutils, liblz4 and the
[build tools](../build.sh). Start without `KS_*` overrides.

```sh
npm ci --prefix examples --ignore-scripts --no-audit --no-fund
python3 -B tools/test-isolation-review-packet.py
python3 -B tools/isolation-review-packet.py
cat out/isolation-review.json
```

The [generator](../tools/isolation-review-packet.py) builds with
`bash build.sh --browser`, packs the runtime, checks the archive sidecar
and internal manifest, matches the executables to the build and runs the
native suites from the extracted directory. Compare the revision and
SHA-256 values before using a result. Timings and page counts can vary.

A repeat with the default client locked by `examples/package-lock.json`
passed with identical archive, manifest and executable hashes. To match the
recorded client exactly, set `KITESURF_TEST_DEPS` to an absolute directory
containing `playwright-core@1.66.0-alpha-2026-12-07` before generation.
For the separate package suite on the same distribution, run
`KS_ENGINE_BACKEND=pure-goose python3 -Bu tools/test-browser-package.py linux-x64`.
It also checks system versions with pkg-config (libsoup 3.8.2, ICU 78.3 and
OpenSSL 4.1.1 here). The static binaries do not link those libraries.

## Independent review scope

Trace the [host and factory](../src/ks_host_io.goose), [loopback transport](../src/ks_http1.goose)
and [page sandbox](../src/ks_sandbox.goose). Include redirects, frames,
workers, subresources, sockets, local files, storage and service lifetimes.
The probes check filter installation and refusal paths. They cannot establish
the completeness of the syscall rules, filesystem restrictions or origin isolation.

The recorded revision predates the opt-in [TLS client](../src/ks_tls.goose)
for [#480](https://github.com/mewhhaha/goose-surf/issues/480). Its owner chose
to add it for local fixtures while this review is pending, so no independent
reviewer has seen it. Include the certificate checks, record handling,
[denial tests](../test/native-https.mjs) and the
[policy text](loading-policy.md#https-fixtures) in the review.

It also predates the [names and proxies](loading-policy.md#names-and-proxies-for-fixtures)
added for [#486](https://github.com/mewhhaha/goose-surf/issues/486) in the same
way. No independent reviewer has seen those either. Include how the transport
decides on a name, a rule and a tunnel, and the
[denial and teardown tests](../test/native-sites.mjs).

The [HTTP/2 client](../src/ks_http2.goose) for
[#485](https://github.com/mewhhaha/goose-surf/issues/485) is later still and
equally unreviewed. It is off unless an origin is
[listed for it](loading-policy.md#http2-for-fixtures). Include its parsing of frames
and compressed headers, flow control, reuse of connections and
[malformed input tests](../test/http2.mjs). New packets run the tests of all three.

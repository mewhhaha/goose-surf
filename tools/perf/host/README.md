# hostprof: where the time goes outside the page engine

`hostprof.mjs` drives `ks-serve` through a scenario (startup, tabs, navigation,
CDP calls, fetches, downloads, WebSockets, workers, frames, HTTPS, service
workers) and says for each
part of the wall time which process was working, or what everybody waited for.

**On the pure Goose build.** `LD_PRELOAD` can't reach a static program, so the recorder is now Goose code
(`recorder.goose`) in a browser of its own, built by `build.sh`. The ordinary `out/ks-serve` still gives the plain
times in `--table`. Gone: `--copies`, `--sample` (use `tools/perf/native` for functions) and the HTTPS
scenarios (the browser can't be given the test server's certificate), so ignore what the text below says about TLS.
All four planted delays are found (95 to 107%).

```sh
# Setup
npm ci --prefix examples && bash build.sh --browser
bash tools/perf/host/build.sh                           # the browser with the recorder, about 25 s

node tools/perf/host/hostprof.mjs                       # list the scenarios
node tools/perf/host/hostprof.mjs navigate              # breakdown of one (1-3 s)
node tools/perf/host/hostprof.mjs navigate --timeline   # and one operation, event by event
node tools/perf/host/hostprof.mjs --table               # the core scenarios next to Chromium (about 60 s)
node tools/perf/host/hostprof.mjs --table sw            # service workers (about 10 s)
node tools/perf/host/hostprof.mjs --table navigate tab  # some of them
node tools/perf/host/hostprof.mjs navigate --pipe       # any of these over --remote-debugging-pipe
node tools/perf/host/hostprof.mjs --transports          # WebSocket next to pipe, both browsers (about 45 s)
node tools/perf/host/hostprof.mjs --prove               # do planted delays show in the right part? (about 20 s)

```

`--n N` sets the number of timed operations, `--lines N` the length of the
timeline, `--json FILE` saves the numbers. `KS_HOST` and `CHROMIUM` pick other
browsers (default `/opt/pw-browsers/chromium`, run with `--headless`).
Run it from the root of the repository, and don't run anything else on the
machine at the same time. HTTPS needs the `openssl` command, a `net.so` (the
build leaves it out when libsoup's development files are missing) and
glib-networking with GnuTLS. An operation that takes over 20 s ends its
scenario with `HUNG`; lead 18 is a known cause.

## What it prints

**Wall time.** Every instant of an operation counts once:

| Part | Meaning |
| --- | --- |
| host, engine, factory | only that process worked (engine: any page or dedicated worker process; factory: `ks-engine --from`, which forks pages; it counts only when host and engine did nothing) |
| TLS | the host was inside the TLS library, in its main thread or in the helper thread that does handshakes, whatever else worked at the same time. Includes the socket calls the library makes and checking the certificate |
| service worker | the service worker's own process worked, whatever else did, except TLS |
| host and engine | both worked at once |
| handshake wait | nobody worked, and a handshake waited for the server's answer |
| host timer | nobody worked, and a timer in `ks-serve` ended the wait |
| wakeup | a message was sent and its reader had not run yet |
| server, network | nobody worked and the next thing to happen was HTTP input: while the test server had a request in hand, or not |
| client | nobody in the browser worked: the client was reading the answer or preparing the next call |

**Parts of the operation** (where a scenario names some), **Per process**
(busy, CPU, kinds of waiting, messages, bytes), **work after each kind of
wakeup** (which message costs how much: `client: Page.navigate`, `page: idle`,
`net: data`), **calls inside that work**, **write until the reader runs**, and
**host sleeps** with the timeout that was asked for. `timer` with a poll
timeout of 0 is work that JavaScript deferred with `setImmediate`, not a wait.

In `--table`, Goose and Chromium run without the recorder; the percentages come
from a third run with it. `recorder` is the difference between the two Goose runs.

## HTTPS, service workers and the pipe

- The server makes a certificate authority and a certificate for 127.0.0.1 in a
  temporary directory, reads the keys and deletes them; the rest goes when the
  tool ends. `trust.c`, also loaded with `LD_PRELOAD` and also in the runs
  without the recorder, adds the authority to those of the system. Chromium
  gets the hash of the key instead (`--ignore-certificate-errors-spki-list`),
  so it may do less checking.
- `https-many`, `https-serial`, `https-large` and `https-navigate` match
  `fetch-many`, `fetch-serial`, `fetch-large` and `navigate`, so the difference
  is the price of HTTPS, which includes `net.so` in place of the host's own
  HTTP code. `https-new` and `https-reused` differ only in the connections.
  `https-first` loads a page with no connection open; `https-cold` does it in
  a new browser. "Calls to the TLS library" gives CPU time, waiting and how
  many handshakes resumed an earlier session.
- A process is a service worker if it sent a `service` message to the host. It
  has its own rows under "Per process" and "work after each kind of wakeup".
- `ks-serve` supports `--remote-debugging-pipe`. All scenarios run over it but
  `playwright`, which connects to a WebSocket. Node connects descriptors 3 and
  4 as socket pairs, not pipes, as it does for Playwright and Puppeteer.
  `process to listening` in `startup` is then only the `spawn`; `connect` has
  the wait. `--transports` alternates between the two (WebSocket, pipe, pipe,
  WebSocket).

## How it works

`build.sh` copies the source to `out/host-trace/` and sends the system calls of
`ks_linux_host.goose` through the recorder, which writes a 128-byte record for each one where the
processes wait or talk, with the first 72 bytes of the message, to a file they all map. What a page
writes goes through the runtime and is recorded in `out_flush`. The client and the test server note
their own times on the same clock (`CLOCK_MONOTONIC`).

## Does it add up?

Each run ends with checks. The parts add up to the total by construction, so
the useful ones compare with other sources: the recorder's CPU time for the
host against the kernel's (`/proc/PID/schedstat`), and "busy" against that CPU
time. In one full table, over the 26 scenarios that keep one browser, the recorder's
CPU time was within 0.4% of the kernel's in all of them. "Busy" was 83-101% of the kernel's
CPU time, except 115% in `workers`, where processes queued for a CPU. It is low
where the host does many short polls, whose own cost is CPU time but not
"busy". `unexplained` was 0% in all of them. `fetch-slow` has a known answer:
the server holds each request for 20 ms, and 16 of the 30 ms are shown as
server; the host still works on the requests during the rest of the 20 ms.

`--prove` compares runs with and without a delay of known size:

| Planted | Part | ms planted | Found there | In the total |
| --- | --- | ---: | ---: | ---: |
| loop in the worker's fetch event | service worker | 100 | 95 | 84 |
| server holds each request the worker passes on | server | 250 | 268 | 306 |
| sleep after each read in the host | host | 500 | 524 | 543 |
| the same over the pipe | host | 500 | 523 | 542 |

Sleeps last a little longer than asked. The rest of the total is the other
parts, which work more slowly after a longer pause. It fails when a part is off by
15% or more. Each HTTPS run also compares the handshakes recorded with the
server's count (120 and 120 in `https-new`), and each service worker run
compares that part with the busy time of its processes (equal, without TLS).

## Overhead

About 140 ns for each record, measured with a loop of `write`, `poll` and
`read`: 200 ns a call without it, 345 ns with it. That is about 2 us for one
CDP round trip to a page. In six pairs of runs in turn, medians went from 7.7
to 12.1 ms (`ping-page`), 85 to 91 ms (`fetch-many`) and 63 to 65 ms
(`worker-echo`). The `ping-page` difference is far more than the records cost;
plain runs alone varied from 6.6 to 10.5 ms, so take small differences between
short scenarios as noise. For the new scenarios, three pairs each gave -2 to +8%
(`https-serial`) and -2 to +7% (`https-new`), and five of `sw-message` gave -25
to +69%, with plain runs from 34 to 55 ms. These numbers are from the first run's recorder.

## What it can't show

- What the page engine or the host's JavaScript does inside a busy stretch.
  Use `tools/perf/native` and `tools/perf/js`.
- Threads other than the main one (slow crypto), except for their TLS calls, and
  the graphics and media helper processes (left out of the breakdown).
- TLS libraries other than GnuTLS (it warns), and which part of a handshake is
  key exchange, checking the certificate or the rest: `--sample` skips threads.
- Real networks: the server is on loopback, so a handshake wait is only the
  server's work. Certificate errors, client certificates, WebSockets over TLS and
  service workers on HTTPS pages have no scenario.
- Waking a service worker that was stopped, navigations that a worker answers,
  streamed answers, updates, and shared workers. Dedicated workers count as engine.
- What the wait of a hung or failed scenario was: it prints only the error.
- More than 2 million records in a run (it warns).
- Chromium's insides. The table only times it from the client.

# Leads: slow things outside the page engine

Seen with `hostprof.mjs` on December 28, 2026 at `78bbfb1`, Clang build, on a
shared 4-CPU virtual machine. Chromium is `/opt/pw-browsers/chromium` (full,
`--headless`). Medians from `--table`; the machine is noisy, so differences
under about 20% mean nothing. **Confirmed** means that the tool shows the cause.
**Unconfirmed** is a guess from the code or from samples. Nothing was fixed.

Each repro is `node tools/perf/host/hostprof.mjs SCENARIO`; the scenario bodies
in `scenarios.mjs` are one to three CDP calls each.

## Slower than Chromium

1. **Downloads: 287 ms for 16 MB, Chromium 46 ms.** `download --copies`
   Confirmed: `ks-serve` is busy for over 99% of it, and copies 117 MB with
   `memcpy` for a 16 MB file. The file write itself takes 5 ms. Samples
   (`--sample --n 12`): `native_global` 17% and `g_append_fixed_slow` 17%
   (`btoa`, by the look of the code), `b64_decode_alloc` 14%, `j_string` 11%.
   The body goes through base64 inside JSON, from `writeFile` in
   `host/native-platform.js` to `handle_download` in `host.c`, all in one
   process. The host serves nobody else during this time: one stretch of work
   lasted 298 ms, which stalls every other tab and client.
2. **Large fetches: 235 ms for 16 MB, Chromium 25 ms.** `fetch-large --copies`
   Confirmed: host busy 96-122 ms, page busy 183-260 ms, partly at once. The
   host copies the body 7 times (112 MB) and the page 4.7 times (76 MB), again
   as JSON text. The page does not start until the host has the whole body: one
   78 ms stretch in the host comes first.
3. **Binary bodies cost about 2.5 times more per byte.** `fetch-binary`
   135-144 ms for 4 MB, Chromium 9-11 ms. Confirmed: 4,097 KB from the server becomes 8,420 KB of JSON to the
   page, because each byte is a Latin-1 character that has to be escaped or
   takes two bytes in UTF-8.
4. **Messages to workers: 0.26-0.67 ms each way and back, Chromium 0.03-0.06 ms.**
   `worker-echo` Confirmed: each message goes page, host, worker, and its answer
   goes back the same way. 200 `post` lines cost the host 54-78 us each and the
   engines 120-207 us each; wakeups are 15-17% of the time. Varies a lot from
   run to run (26-67 ms for 100), reason unknown.
5. **Large WebSocket messages: 161 ms for a 4 MB echo, Chromium 46 ms.** `ws-large --copies`
   Confirmed: 60 MB copied in the host for 8 MB of messages. Samples:
   `native_global` 31%, `g_append_fixed_slow` 15%, libsoup 7%. Unconfirmed
   cause: `send` in `host/socket.mjs:58` calls `Buffer.byteLength(text)`, which
   `native-platform.js` implements as `unescape(encodeURIComponent(text)).length`,
   so the whole message is encoded twice only to count its bytes. The host also
   prepares a `Network.webSocketFrame...` event with the message, both ways.
6. **Small WebSocket echoes: 0.19-0.32 ms, Chromium 0.11-0.20 ms.** `ws-echo`
   Host work is about half of it.
7. **Timers in a page fire about 2.5 ms late.** `timers`: ten nested
   `setTimeout(5)` take 75 ms, Chromium 54 ms. Confirmed: the host sleeps in
   `poll` for 7 ms where 5 would do. Two causes that add 1 ms each: the page's
   `host_timer_base` (`ks_engine.goose:27`) and the host's
   (`ks_host.goose:33`) both add one, since the page asks the host to wake it
   with a `tick`. The rest is wakeups and work.
8. **500 evaluate calls at once: 20 ms, Chromium 17 ms.** `evaluate-many`
   Confirmed: the host needs 33-41 us for each call and is busy all the time;
   the page needs 15-18 us. The host's work decides the throughput.

## Not slower than Chromium, but much of the time is host work

9. **A small fetch costs the host 0.7-0.8 ms.** `fetch-serial` 1.4 ms each (Chromium
   1.5), `fetch-many` 79 ms for 200 (Chromium 85). For each fetch the host
   handles `post` (320 us), the response head (290 us) and two deferred steps
   (80 us each), and writes three lines to the page. `fetch-many` is host-bound
   (87% of the time), so other work in the page doesn't hide it.
10. **The host's JavaScript is only interpreted.** Unconfirmed as a cause:
    `jit_allowed` in `es_jit.goose:827` returns false when `gc_host` is set,
    and no sample of the host was in compiled code. `run_loop` has 42% of the
    host samples in `evaluate-many` and 28% in `fetch-many`. This would touch
    leads 4, 6, 8 and 9 at once. There may be good reasons for it (memory,
    startup, W^X); ask before changing it.
11. **Startup: 62 ms to the first PNG, Chromium 283 ms.** `startup --sample`
    Confirmed: `ks-serve` listens after about 8 ms, but the factory needs about
    46 ms to get ready to fork a page, and the first navigation waits about
    38 ms for it (62% of the total). Samples are spread out: `prelude_load`,
    `jit_ensure_func` and the code emitter, `ks_prelude_expand`. It also reads
    5 MB (3.3 MB `web.js`, fonts), but that takes only 3 ms.
12. **Opening a tab: 0.5 ms in `Target.createTarget`, 0.9 ms in `fork`.** `tab`
    The page then needs 2 ms for its first (blank) document. With 16 tabs at
    once (`tabs16`) the machine's 4 CPUs are the limit.
13. **Ten frames: 10 ms of deferred host work.** `frames`: 22 `setImmediate`
    steps take 454 us each on average, 5.8 ms at most. What runs in them is
    unknown.

## Small or uncertain

14. **The page reads its input 8 KB at a time.** Confirmed: 2,046 reads for the
    16 MB of `fetch-large`. `stdin` is a `fopencookie` stream with the default
    buffer (`sandbox.c`, `listen_at`). The reads take at most 7 ms of 235.
15. **`{"idle":-1}` lines wake the host.** 91 extra wakeups for 50 fetches, 23 us
    each, 2 ms in total.
16. **A streamed document can wait 8 ms** before its next part goes to the page
    (`setTimeout(..., 8)` in `host/frame.mjs:1080`). Unconfirmed; no scenario
    has a slow document.
17. **Sleeping processes take 20-130 us to run after a message.** Mostly the
    kernel and this virtual machine. It matters where round trips add up:
    16-30% of `ping-host` and `ping-page`.

18. **HTTPS fetches sometimes hang for good (a bug, not a slow spot).** `https-many`
    3 of 18 runs over the WebSocket and 1 of 25 over the pipe with other runs
    beside them, and none in the few runs on a quiet machine. Happens without the
    recorder. Confirmed: a connection had 574 unread bytes while `ks-serve` slept
    in `poll` with no descriptor of `net.so` and no timeout. Unconfirmed cause:
    `ks_net_poll_prepare` (`net.c`) returns nothing to poll when it can't
    acquire GLib's main context, and nothing makes the host try again.
19. **The first HTTPS request reads the system's certificates twice**, 5.3 ms each
    of the 34 ms in `https-cold` (Chromium 28 ms).
20. **`https-large`: 279 ms for 16 MB, Chromium 36 ms.** TLS is only 5% of it;
    the rest is probably lead 2.

No sleep-and-check loop showed up in these scenarios, apart from the factory's
memory check every 100 ms (about 70 us each). Not covered: printing, which
polls every 5 ms for images (`host/frame.mjs:245`).

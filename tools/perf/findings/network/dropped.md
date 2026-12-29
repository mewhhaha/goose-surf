# Leads that did not hold up, or are too small

- **Host 6, small WebSocket echoes**: 0.22 ms against 0.12 ms each. Real, but no single cost stands out: the host's interpreted JavaScript, spread over many functions.
- **Host 9, a small fetch costs the host 0.7 ms**: `fetch-serial` is level with Chromium (46 against 42 ms for the table's run, 202 against 174 ms for 200). The large cost with many fetches is the queue (`network-request-queue`).
- **Host 14, the page reads 8 KB at a time**: true, but reading all commands takes 14 of about 500 ms (objects) and 21 of 153 ms (4 MB buffer), parsing included. It goes away with `network-bodies-as-json`. Not tried on its own.
- **Host 17, sleeping processes wake late**: 0 to 3% of the time in all scenarios measured. That is the kernel, not our code.
- **Host 20, `https-large`**: confirmed at 275 against 33 ms, but TLS is only 5% of it. Same cause as plain HTTP, so it is in `network-bodies-as-json`.

## Gone in the rewritten host (6a32e8e)

- **network-https-hang** (host 18): the code is gone, and HTTPS with it (`network-https-gone`). For the old version: `ks_net_poll_dispatch` in `src/native/net.c` released GLib's main context on every turn, and the host slept without its sockets while the TLS thread held it. Keeping the context fixed it: 0 of 160 runs hung, 6 of 80 before. `https-hang.mjs` still shows it on the old version. Look for the same race if TLS returns with a library.
- **network-request-queue**: linear now. Waiting requests have their own list (`schedule` in `src/ks_http1.goose`). 250/500/1000/2000 modules: 254/478/1022/2057 ms, before 111/233/1128/8964. 3200 fetches: 3268 ms.

## Checked for loss in the rewritten host

Work as before: gzip, deflate, br and zstd bodies, cookies (HttpOnly too), redirects, ws, server-sent events, downloads, a name and password in the URL. Response heads over 64 KB and hosts other than 127.0.0.1, [::1] and localhost fail in both versions. Proxies and client certificates were never supported: neither version sent anything to a proxy named in the environment. The service worker check timed out on both versions, so it says nothing.

## Looked at on the old version

Looked at and fine (Goose level or faster): pages with 50 to 400 scripts, styles or images, except for the queue; chains of modules; IndexedDB get, getAll and cursors; `cache.addAll`; starting workers; `structuredClone` of buffers.

Slower, but not in the top:

- `localStorage.key(i)` copies all keys on each call (`src/web/5-window.js`): 1600 keys 56 against 5 ms, quadratic; 100 keys cost 1.7 ms.
- `JSON.parse` and `JSON.stringify` of large data: 3 to 6 times slower. `DecompressionStream`: 3 to 5 times slower.
- `localStorage` with a large value: `_save` writes the full value on each change, 2 to 4 times slower.

Not slow but wrong, seen on the way: `cache.put` of 16 MB fails with QuotaExceededError. The quota is 32 MiB (`host/cache-store.mjs`), and the body counts as base64 and twice. Chromium stores it.

Not covered: service workers answering fetches, SharedWorker beyond a burst of messages, HTTP/2 beyond the existing scenarios, memory use of large bodies, server-sent events.

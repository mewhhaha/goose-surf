# Leads that did not hold up

Goose first, Chromium second, in ms.

- Lead 8, 500 evaluate calls: at par through Playwright, 208 / 228. Fifty one after another: 52 / 91.
- Lead 10, the host's JavaScript is only interpreted: true, but not shown to be a cause. In a Vitest React suite the host is about 4.4 of 30 CPU seconds, mostly copying text, JSON and garbage collection (21 collections of about 50 ms). Turning compiling on was not tried.
- Lead 11, startup: launch and close 87 / 238; launch, page, goto, close 109 / 462.
- Lead 12, opening a tab: context, page and close 7.4 / 111.
- Lead 13, frames: the host's part was not looked at on its own. The cost found for frames is in the engine, see `frame-dom-slow`.
- Reload and reset between tests: reload 26.5 / 65.3, context with goto and close 30.7 / 185. setContent is slower, 10.8 / 6.2, but small.
- Request interception: fulfilled 57.7 / 64.8, continued 80.5 / 99.1, goto with a route 27.4 / 66.9.
- Screenshots: 11.6 / 76, full page 47 / 684, ten elements 631 / 867. Comparing with a baseline was not timed.
- Four contexts at once: 545 / 989.
- exposeFunction 65.6 / 107, 100 console.log 16.6 / 18.2, storageState 6.5 / 7.3, 20 toHaveText 89 / 92.
- Many very small Vitest files: 40 files 4.21 s / 4.13 s.
- Vitest stops for about a minute and finds no tests when Vite must prepare new dependencies during the run: Chromium hung in the same state, so it is not ours.
- Ten dialogs, 2132 / 1448: `first-frame-waits` gives back about 150, no other cause found.

# Not reached

- Comparing screenshots with a baseline (toHaveScreenshot, toMatchScreenshot).
- Coverage.
- Puppeteer: `steps.mjs --puppeteer` is written but was never run.
- Playwright's own test runner with four workers.
- Why React in the page itself (no frame) is still 2 to 3 times slower than in Chromium.
- Tracing's screenshots: timed, not profiled.

# Gone on the new version (bfw/perf-base2, 6a32e8e)

Proven on the old version, removed with the JIT or fixed since.

- DOM reads 10 to 40 times slower in a frame than in the page: the JIT could not read the frame's prototypes. Page, isolated world and frame now cost about the same (nodeName 815, 815, 670 ns). What is left is `frame-append-slow-path`.
- Playwright's isolated world could not call DOM methods from compiled code (role clicks -22% in an experiment): only in the JIT. What is left is `dom-methods-interpreted`.
- Globals never cached in the isolated world (ariaSnapshot -12%): only in the JIT.
- JIT off for about 4 s after a frame is removed (a loop 1.7 → 42 ms): no JIT now. The loop takes 49-81 ms at all times (Chromium 0.7).
- First animation frame waits 16.7 ms: fixed upstream in scheduleFrame. 20 hovers 1083 → 936 (Chromium 1000).

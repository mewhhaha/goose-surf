# Whole apps

Fourteen small apps from npm packages, driven with real clicks and keys. `timings.md` has the time of every step next to Chromium, `findings.json` what explains the slow ones, `dropped.md` what did not hold up.

- `repro.mjs CASE...` shows each finding in a small page at three sizes.
- `apps/bench.mjs APP...` times the apps. Install and build them first: see the head of that file. Pictures, bundles and packages are not kept here.

Where the time goes, by JavaScript profile of all steps (unminified builds):

| app | functions of the page | src/web | built-ins and calls into the engine | garbage collection |
|---|---|---|---|---|
| Ant Design | 22% | 3% | 71%, half of it the native `motion` | 4% |
| MUI | 62% | 10% | 20% | 8% |
| Vue with Element Plus | 47% | 20% | 26% | 7% |
| AG Grid | 41% | 18% | 36% | 6% |
| Svelte | 6% | 55% | 33% | 6% |
| htmx and Alpine | 21% | 59% | 11% | 10% with compiling |
| Shoelace | 6% | 15% | 75% | 4% with compiling |

So Ant Design and Shoelace wait for styles, Svelte and htmx for the web prelude, and MUI, Vue and AG Grid mostly for plain JavaScript spread over hundreds of functions, where no single cause stood out.

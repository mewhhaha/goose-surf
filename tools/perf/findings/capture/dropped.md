# Leads that did not hold up

Measured on e530743, medians, 1280x800 unless noted. "Real pages" are built from npm packages: Material UI, Ant Design, Bootstrap, AG Grid, ECharts with Chart.js, GSAP, and a page of 13 READMEs, 44,000 px high.

The numbers of short cases move: a second round an hour later gave 10 to 25 % less for `mask`, `style`, `same` and `transparent` (mask 44 to 48 ms, style 19, same 3.5, transparent 10.3). Compare two builds in turns, not with the numbers in `findings.json`.

- **Live capture reaches only 38 pictures a second:** no longer. JPEG and PNG screencasts of GSAP, spinner and scrolling pages run at 59 to 60, with 35 to 68 % of a CPU (Chromium 58 to 100 %). Smaller pictures, as for Playwright's videos, also 60.
- **The JPEG encoder (motion-jpeg-encoder):** fixed. 11.4 ms a picture, it was 141.
- **Pictures in general:** faster than Chromium in nearly all combinations of PNG, JPEG, WebP, scale factor 1 to 3 and full page. The exceptions are JPEG and the first load of pages with much script.
- **Where the time goes in one viewport picture (Material UI, 9 ms):** painting 4.2, PNG 1.1, base64 0.1, host 1.7, the rest is the client. Style and layout only after a change.
- **Sending a long PNG in pieces while it is painted:** tried, with one IDAT chunk a strip. 235 against 212 to 225 ms, as most of what is left is the client. Peak memory 83 instead of 102 MB. Not worth its risk now.
- **Element pictures take 35 to 45 ms:** 33 of them are two animation frames that Playwright waits for. Chromium 67 to 80.
- **requestAnimationFrame, waitForFunction, waitForSelector, waitForTimeout, click, networkidle:** within 1 ms of Chromium. 100 times setTimeout(0): 1 ms, Chromium 392. requestIdleCallback comes after 3 to 4 ms.
- **Many pages at once:** 1, 2, 4, 8 pages use 0.9, 1.7, 2.7, 3.0 of 4 CPUs for viewport pictures (Chromium 0.8 to 1.7), with script-heavy pages 3.9. Only long pictures stay at 1.7, see `capture-host-base64`. One page uses one CPU.
- **20 pages with spinners and nobody looking:** 7 % of a CPU, Chromium 190.
- **Several widths, as Percy does:** three widths with a picture each take 47 to 83 ms, Chromium 165 to 284.
- **A suite of 60 tests with toHaveScreenshot, one worker:** 11.7 s, Chromium 14.9. What is slower than Chromium there is React starting up.
- **PNG files are 40 to 70 % larger than Chromium's:** true, a trade for speed.
- **WebP at quality 80 for long pages:** 330 ms for 10,000 px against 73 as PNG. Chromium refuses some of those. Rare.

## Seen, but for others

- A click that renders a Material UI page of 550 elements again takes 176 ms, Chromium 2. This is script.
- Ant Design: 1.2 s to load, Chromium 0.23. 0.11 s of it is the cascade, the rest script.
- Adding an empty element to `<body>` lays out the whole documentation page: 14 ms. Known as `apps-whole-page-layout`.

## Not looked into

- Storybook itself and Playwright's recordVideo (only the screencast behind it), pages with many photos, pictures while a view transition runs.
- Memory of long JPEG, WebP and transparent pictures beyond the numbers in `capture-long-2x`.

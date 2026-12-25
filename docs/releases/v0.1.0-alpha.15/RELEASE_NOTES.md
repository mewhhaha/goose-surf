Run trusted local apps through Playwright or Puppeteer on Linux x64. Alpha 15 sets text the way Chromium does in many more languages and places, and carousels snap where Chromium's do.

### Get started

Download the archive for your system and its matching `.sha256` file. Choose **ubuntu-24.04-x64** for Ubuntu 24.04 with ICU 74 and OpenSSL 3, or **linux-x64** for systems with ICU 78 and OpenSSL 4. Both builds need AVX2, BMI2, Landlock and seccomp. Follow the [quick start](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.15/docs/releases/v0.1.0-alpha.15/PACKAGE.md) to verify checksums, run the dependency check and take a screenshot.

### New

- **Scroll snapping:** 203 of the 222 Web Platform Tests for it pass, up from 90. It covers scripts, the wheel, keys, layout changes, `scroll-snap-stop`, nested areas and right-to-left and vertical text. Pages get `scrollsnapchange` and `scrollsnapchanging`, and `scroll-initial-target` says where a scroller begins (#324).
- **Line breaks and letter case:** lines break where Chromium breaks them in far more scripts, also over the edges of elements. `text-transform` follows the language and whole words. Of 4,000 random texts next to Chromium 3,822 come out the same, up from 2,807 (#326).
- **Spacing and fitting:** `text-autospace`, `text-spacing-trim`, `text-justify` and `text-fit` (#326).
- **Outlined text:** `-webkit-text-stroke`, `-webkit-text-fill-color` and `paint-order`, with shadows that follow the letters (#326).

### Fixed

- Arabic letters join across elements, and Hebrew and Arabic marks are put in order (#326).
- Upright Chinese and Japanese letters in vertical text are no longer drawn too high (#326).
- A script can scroll a box that has a `display: block` `::before` or `::after` (#324).
- `focus()` and `scrollIntoView()` stop where Chromium stops, also in nested scrollers (#324).
- `scrollWidth` includes the right margin of what stands in a line (#324).
- A scroller with 8,000 snapping items no longer crashes its page (#324).

Article, table and script pages load as fast as in alpha 14.

### Known limits

- Devanagari and Bengali text is not shaped yet, ligatures do not cross elements, and `word-break: auto-phrase` is not supported.
- Arabic text split into thousands of elements in one paragraph is slow.
- Loops that keep a lot of data while they make garbage are 2 to 4 times slower than in alpha 13.
- Garbage made by the callbacks of one built-in call is only freed after that call. Sorting hundreds of thousands of numbers with a compare function that creates objects can crash the tab.
- Array methods and `Object.assign` can change sealed objects or fail on frozen ones without an error.
- Transitions between two anchors and `position-anchor: match-parent` are not supported.
- Starting thousands of `width` or `transform` animations on elements that stay in the page is slow when a style is read after each one.
- Constructors, generators and async functions run their first long loop without compiled code.
- A `<select>` with thousands of `<selectedcontent>` elements can crash its page.
- Trusted Types are not enforced.
- `:visited` colors and COLR version 1 fonts are not supported.

The times were measured when each change was made, on builds from source. The full Web Platform Tests were not run again for this release.

Use this prerelease only with trusted local pages and clients. See the [alpha 2 scorecard](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.15/docs/releases/v0.1.0-alpha.2/README.md) for the latest full compatibility matrix.

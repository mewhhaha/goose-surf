Alpha 19 closes a second way a page could read other websites, and brings a large batch of new work: requests and workers, Content Security Policy and Trusted Types, IndexedDB, page-timing entries, canvas filters and wide colours, tables, columns, dialogs and much more. Pages also run markedly faster.

### Get started

Download the archive for your system and its matching `.sha256` file. Choose **ubuntu-24.04-x64** for Ubuntu 24.04 with ICU 74 and OpenSSL 3, or **linux-x64** for systems with ICU 78 and OpenSSL 4. Both builds need AVX2, BMI2, Landlock and seccomp. Follow the [quick start](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.19/docs/releases/v0.1.0-alpha.19/PACKAGE.md) to verify checksums, run the dependency check and take a screenshot.

### Security

- **A page could read other websites' pictures and styles.** After the hole closed in alpha 18, a page could still reach the browser's own internal helpers by replacing a built-in method — for example a method used while decoding an image or reading a document — and through it load and read pictures, fonts and stylesheets belonging to other sites, across origins. This is fixed: the browser's own scripts now hold their own private copy of every built-in a page can touch, so replacing a built-in no longer changes what the browser itself uses, and the parts that draw SVG pictures and follow `<use>` references were tightened to stay on same-origin or properly shared data. Earlier versions are affected (#367, #368, #369). This prerelease is still meant for trusted local pages only, so keep it away from untrusted content.

### New

- **Requests, workers and written documents** follow Chromium more closely: web workers, fetch and other requests, sign-in flows, documents written into with `document.open`, and navigation timing (#364).
- **Content Security Policy and Trusted Types** are enforced for pages, frames and workers — nonces, hashes, `strict-dynamic`, violation events and reports, and the script, script-URL and HTML sinks with default policies. Named windows are reused (#359).
- **IndexedDB** handles transactions running in parallel on different stores, the behaviour of deleted stores and indexes, and event order (#359).
- **Page-timing entries** arrive through `PerformanceObserver`: paint, Largest Contentful Paint, element, layout-shift, long-task and event-timing, plus `EventSource` event streams and resource-timing sizes (#361).
- **Canvas** gains filters, wide colours (`display-p3`, `float16`, `srgb-linear`), sharp SVG drawing, canvases drawn inside workers, and drawing a page's own elements into a canvas (#362, #363).
- **SVG, fonts and colour** improve: colour glyphs, SVG text, vertical writing, SVG pictures that show `:target` rules and follow the element's colour scheme, ICC colour profiles, fullscreen, stricter WOFF2 checks, and `document.fonts.ready` waiting for parsing (#351, #356, #357).
- **Tables, counters and columns**: tables and counter styles, content split into columns with inner column sets and positioned boxes, `<dialog>`, and `::file-selector-button` (#348, #349, #354, #355).
- **Selectors**: `:has()` invalidation across shadow hosts, with a quadratic case fixed (#345).
- **Scrolling**: scroll extents and filter effects on scroll (#347).
- **Forms**: filled-in field values are restored when you go back, per history entry and same-origin only, leaving out passwords, hidden fields and `autocomplete=off` (#346).
- **Loading ahead of the parser**: speculative preload scanning, checked against the page's Content Security Policy (#344).
- **Transitions** can turn back part-way, and `elementsFromPoint` reports the stack of elements under a point (#353).

### Faster

- The JavaScript JIT, the built-in objects and the DOM and style hot paths were optimized: `axe.run` runs about 2.3 to 2.7 times faster, and CSSOM, computed styles, DOM lookups and MutationObserver filtering are faster as well.
- A garbage-collector fault that let per-task work pin a page's memory was fixed, so pages that make and drop a lot of short-lived work no longer keep growing (#361).

### Fixed

- Several regressions found during testing were corrected before this release: a `<slot>` showing its own fallback text was missed when finding the element under a point (#358), `script.text = null` set the text to the word "null" (#360), a text-module import was wrongly blocked by its content type (#365), and window and worker methods accepted the wrong receiver and derailed an interface test (#366).

### Known limits

- These archives have no video decoder, so a `<video>` reports an error for its file. To play videos, [build from source](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.19/docs/native.md#local-video) with OpenH264, and libvpx for WebM.
- Player controls do not react to the mouse, and captions are not drawn on the video.
- MP4 files with frames stored out of order, fragmented MP4, some VP9 files and MediaSource are not supported.
- AES-KW, `getPublicKey` and the newer Web Crypto algorithms are not supported. Generated RSA keys have the public exponent 3 or 65537.
- Devanagari and Bengali text is not shaped yet, ligatures do not cross elements, and `word-break: auto-phrase` is not supported.
- Arabic text split into thousands of elements in one paragraph is slow.
- Loops that keep a lot of data can take 1.5 times as long as in alpha 13.
- Garbage made by the functions given to `String.replace`, `JSON.parse` and `JSON.stringify` is only freed after the call.
- Array methods and `Object.assign` can change sealed objects or fail on frozen ones without an error.
- `position-anchor: match-parent` is not supported.
- Starting thousands of `width` or `transform` animations on elements that stay in the page is slow when a style is read after each one.
- Constructors, generators and async functions run their first long loop without compiled code.
- A `<select>` with thousands of `<selectedcontent>` elements can crash its page.
- `:visited` colours are not supported.

The full Web Platform Tests were not run again for this release, which was built from source. Isolation still needs an independent review.

Use this prerelease only with trusted local pages and clients. See the [alpha 2 scorecard](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.19/docs/releases/v0.1.0-alpha.2/README.md) for the latest full compatibility matrix.

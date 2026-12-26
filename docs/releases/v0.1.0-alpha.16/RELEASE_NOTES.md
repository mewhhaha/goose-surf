Run trusted local apps through Playwright or Puppeteer on Linux x64. Alpha 16 lets pages sign, encrypt and exchange keys with RSA and elliptic curves, draws highlights, list markers and first letters like Chromium, and keeps large scripts alive.

### Get started

Download the archive for your system and its matching `.sha256` file. Choose **ubuntu-24.04-x64** for Ubuntu 24.04 with ICU 74 and OpenSSL 3, or **linux-x64** for systems with ICU 78 and OpenSSL 4. Both builds need AVX2, BMI2, Landlock and seccomp. Follow the [quick start](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.16/docs/releases/v0.1.0-alpha.16/PACKAGE.md) to verify checksums, run the dependency check and take a screenshot.

### New

- **Web Crypto keys:** RSA signatures and encryption, ECDSA, ECDH, Ed25519, X25519, PBKDF2 and key wrapping on the native host, by @johnpangalos (#325). Slow work runs beside the event loop and ends with its page (#331).
- **Highlights and selections:** `::selection`, `::highlight()` and `::target-text` are painted in layers, also in SVG text (#330).
- **List markers and first letters:** pictures as markers, markers in vertical text, and first letters with their punctuation and marks (#330). Of 400 random pages with these, 279 lay out and answer like Chromium, up from 82.
- **Events for pseudo-elements:** `pseudoTarget` says which one an event is for, and scroll markers and scroll buttons send events. 287 of the 340 Web Platform Tests for pseudo-elements pass, up from 213 (#330).

### Fixed

- Sorting or mapping a large array with a function that makes many objects no longer crashes the tab (#329).
- Deleting very many properties of a large object takes a second instead of crashing the tab (#329).
- Loops that keep a lot of data take 9 to 58% less time than in alpha 15. They can use more memory at their peak (#328).

Article, table and script pages load as fast as in alpha 15. Built-in functions with small callbacks, such as `reduce` and `sort`, take up to 17% longer.

### Known limits

- AES-KW, `getPublicKey` and the newer Web Crypto algorithms are not supported. Generated RSA keys have the public exponent 3 or 65537.
- Devanagari and Bengali text is not shaped yet, ligatures do not cross elements, and `word-break: auto-phrase` is not supported.
- Arabic text split into thousands of elements in one paragraph is slow.
- Loops that keep a lot of data can take 1.5 times as long as in alpha 13.
- Garbage made by the functions given to `String.replace`, `JSON.parse` and `JSON.stringify` is only freed after the call.
- Array methods and `Object.assign` can change sealed objects or fail on frozen ones without an error.
- Transitions between two anchors and `position-anchor: match-parent` are not supported.
- Starting thousands of `width` or `transform` animations on elements that stay in the page is slow when a style is read after each one.
- Constructors, generators and async functions run their first long loop without compiled code.
- A `<select>` with thousands of `<selectedcontent>` elements can crash its page.
- Trusted Types are not enforced.
- `:visited` colors and COLR version 1 fonts are not supported.

Speed was compared on profile-guided builds from source. The full Web Platform Tests were not run again for this release.

Use this prerelease only with trusted local pages and clients. See the [alpha 2 scorecard](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.16/docs/releases/v0.1.0-alpha.2/README.md) for the latest full compatibility matrix.

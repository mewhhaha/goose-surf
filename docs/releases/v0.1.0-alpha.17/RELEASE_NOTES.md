Run trusted local apps through Playwright or Puppeteer on Linux x64. Alpha 17 gives sounds the clock, events, controls and caption data that Chromium has, and sets large first letters and mixed lines like Chromium.

### Get started

Download the archive for your system and its matching `.sha256` file. Choose **ubuntu-24.04-x64** for Ubuntu 24.04 with ICU 74 and OpenSSL 3, or **linux-x64** for systems with ICU 78 and OpenSSL 4. Both builds need AVX2, BMI2, Landlock and seccomp. Follow the [quick start](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.17/docs/releases/v0.1.0-alpha.17/PACKAGE.md) to verify checksums, run the dependency check and take a screenshot.

### New

- **Video and audio elements:** WAV, MP3, Ogg, FLAC, WebM and MP4 sounds have a length, a clock and all events, and stay silent. Sources, posters, `loading=lazy`, `#t=` in addresses, errors and the promises of `play()` follow the specification. 404 of the 582 Web Platform Tests for media pass in a build with video decoders, up from 193 (#336).
- **Player controls** are drawn like Chromium's, and `:playing`, `:paused`, `:seeking`, `:muted` and `:picture-in-picture` match (#336).
- **Captions for scripts:** a new WebVTT parser with regions and cue settings, and cue events in the right order. Adding thousands of cues from a script is fast now (#336).
- **Large first letters:** `initial-letter` in all writing modes, and `baseline-source` (#333).
- **Lines:** lines without text, and `<br>` in pages without a doctype, are as high as in Chromium. 252 of the 274 Web Platform Tests for inline layout pass, up from 167, and Chromium fails the other 22 too (#333). Of 500 random pages, 319 are laid out like Chromium, up from 249.

### Fixed

- Builds made with wtime-aot no longer crash a tab when one script fills a single kind of data, such as a Map with millions of entries (#335).
- A request that is redirected to another origin and back no longer sends cookies, unless credentials are included (#336).
- Scripts that keep a lot of data can use up to 8% less memory at their peak. Some take up to 15% longer (#334).

Article and table pages load up to 2% slower than in alpha 16, script pages as fast.

### Known limits

- These archives have no video decoder, so a `<video>` reports an error for its file. To play videos, [build from source](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.17/docs/native.md#local-video) with OpenH264, and libvpx for WebM.
- Player controls do not react to the mouse, and captions are not drawn on the video.
- MP4 files with frames stored out of order, fragmented MP4, some VP9 files and MediaSource are not supported.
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

Speed was compared on builds from source, for #333 profile-guided and for #334 and #336 made with wtime-aot. The full Web Platform Tests were not run again for this release.

Use this prerelease only with trusted local pages and clients. See the [alpha 2 scorecard](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.17/docs/releases/v0.1.0-alpha.2/README.md) for the latest full compatibility matrix.

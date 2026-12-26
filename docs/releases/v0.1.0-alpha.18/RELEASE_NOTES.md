Alpha 18 closes a security hole, makes moving between pages work much more like Chromium, and opens sound and video files in a page of their own.

### Get started

Download the archive for your system and its matching `.sha256` file. Choose **ubuntu-24.04-x64** for Ubuntu 24.04 with ICU 74 and OpenSSL 3, or **linux-x64** for systems with ICU 78 and OpenSSL 4. Both builds need AVX2, BMI2, Landlock and seccomp. Follow the [quick start](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.18/docs/releases/v0.1.0-alpha.18/PACKAGE.md) to verify checksums, run the dependency check and take a screenshot.

### Security

- **A page could read other websites with your logins.** A page's own scripts could reach the browser's internal objects and use them to load any address as the browser itself, with your cookies, and read the answer across origins. This is fixed: the browser's internals are now hidden from page scripts even when a page replaces built-in methods, and the host refuses a cross-origin page, worker, image or fetch made this way. Earlier versions are affected. The author confirmed the hole on the previous build; it is closed now (#340). This prerelease is meant for trusted local pages only, so update before pointing it at anything untrusted.

### New

- **Moving between pages** follows Chromium far more closely. Back and forward restore a page's frames where they were, and several steps in a row are each their own step. The document that asks for a navigation decides the referrer, its policy and what relative addresses mean, also when one window moves another. Links and forms find windows by name around and beside them, and `scrollIntoView` and `#` addresses scroll the pages around a frame and follow the writing direction. Reading the address of another site's window throws, and `ancestorOrigins` hides what a frame's element asks to hide. 255 of 336 navigation Web Platform Tests pass, up from 167 (#340).
- **Opened windows** keep the window of their first empty document, so what a script put there stays, and an opened window without a size of its own is as big as the page that opened it. `window.name` lives as long as the window and is not shown to another site (#340).
- **Sound and video files** open in a page of their own, in standards mode, with a player. Text directives (`#:~:text=`) work in windows that a click opened (#340).

### Fixed

- A page that replaced one that was still loading could skip its own scripts, because it was given the cancelled network replies of the old page. This affected released versions and showed up as pages that sometimes loaded without their scripts (#339).
- Windows opened from a frame that is then removed now close, and memory no longer grows when a page opens and drops many of them (#340).

Article, table and script pages load as fast as in alpha 17.

### Known limits

- These archives have no video decoder, so a `<video>` reports an error for its file. To play videos, [build from source](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.18/docs/native.md#local-video) with OpenH264, and libvpx for WebM.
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

The full Web Platform Tests were not run again for this release, which was built from source. Isolation still needs an independent review.

Use this prerelease only with trusted local pages and clients. See the [alpha 2 scorecard](https://github.com/mewhhaha/goose-surf/tree/v0.1.0-alpha.18/docs/releases/v0.1.0-alpha.2/README.md) for the latest full compatibility matrix.

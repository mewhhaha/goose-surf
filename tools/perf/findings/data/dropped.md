# Leads that did not hold up, or are too small

- **Big JSON**: parse and stringify take 8.5/29/116 ms, Chromium 4/11/43.
- **TextEncoder and TextDecoder**: 11/37 ms for 1/4 MB against 7/26; level for small texts.
- **Blob and FileReader**: 21/64 ms against 16/53.
- **CompressionStream**: 8/31/152 ms against 5/19/58.
- **FormData**: faster than Chromium.
- **localStorage**: 3.7 ms against 1.6 to 10. Only small values tried.
- **PBKDF2**: 148 ms for 100,000 rounds against 16. Real, but it takes turns with other work and few pages do it more than once.
- **fflate, pako, lunr, minisearch without a worker, papaparse without a worker**: 3 to 60 times slower, all in the library's own code: the interpreter (area `engine`).
- **sql.js**: starts in 207 ms against 158 (one run); rows 785 ms against 44 for 8,000: the wasm glue and the copies, not looked into further.
- **tus uploads, many fetches at once**: 574 ms for 4 MB against 55, and 1565 ms for 1,600 fetches. Bytes of requests are being fixed elsewhere. Chromium itself fails at 1,600 at once.
- **Service worker answers**: 656 ms against 384 for 200.
- **Streams**: 871 ms against 119 for 8,000 chunks. Interpreted promise steps in `src/web`, no single cost stands out.
- **Deep objects**: a clone 900 deep works; the RangeError came from the check's own printing.
- **16 MB to a worker kills the browser**: no longer.
- **Wrong, not slow**: `arguments` can be cloned (Chromium throws DataCloneError), and a Blob has a visible own property `_type`. Small fixes in `src/web/4-clone.js` and the Blob class.

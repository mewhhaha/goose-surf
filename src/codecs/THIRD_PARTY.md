# Third-party source

Adapted from goose-codecs e1e6653 for the pure-Goose browser.

## SorinS/goose-compress

[Revision a7038c0](https://github.com/SorinS/goose-compress/tree/a7038c0280e9d3e05b24f535811ea02312fae7d6)
is distributed under [Apache-2.0](licenses/goose-compress-APACHE-2.0).
The upstream tree at this revision has no NOTICE file. Retain the license
and change notices when redistributing the adapted source.

Only the bit-reversal helpers from `support.goose` are included here.

## Pen

[Revision 0769b24](https://github.com/mewhhaha/pen/tree/0769b2421d0edd7bcc9ddb605de59efc80295119/pen-goose/src)
is distributed under [MIT](licenses/pen-MIT). Retain that notice.

`src/codecs/br_block.goose` combines the LZ77 match finder and bit helpers
from `deflate.goose` with the prefix trees and run encoder from
`brotli.goose`. The adaptation uses a local namespace and non-final 64 KiB
or smaller blocks. It adds a bounded history ring with relative hash links
and supports all RFC 7932 copy length codes. `src/codecs/brotli.goose` supplies stream framing, stored
blocks, buffering, sync points and finalization.

## kaitk/goose-compress

[Revision 2721776](https://github.com/kaitk/goose-compress/tree/2721776a3d717b4901a7a671889af63e96ec7479)
is available under MIT or Apache-2.0. This adaptation uses the
[MIT license](licenses/kaitk-goose-compress-MIT). Retain that notice.

The Zstandard reader uses only the length tables and XXH64 helpers in `zs/support.goose`.

## RFC 7932 decoder data

The decoder uses Google's [Brotli v1.2.0](https://github.com/google/brotli/tree/028fb5a23661f123017c060daa546b55cf4bde29)
static dictionary, context, transform and prefix tables under the
[MIT license](licenses/google-brotli-MIT). The Goose reader implements the
RFC and uses the standard format constants.

## Zstandard decoder

The RFC 8878 decoder uses the existing encoder's standard code tables and
XXH64 implementation. The entropy decoding algorithms were developed with
reference to [Go internal/zstd](https://github.com/golang/go/tree/6e676ab2b809d46623acb5988248d95d1eb7939c/src/internal/zstd),
especially fse.go and huff.go. See [Go's BSD license](licenses/go-zstd-BSD).
The Goose implementation uses bounded independent block buffers, explicit
bit positions and resumable frame state. No Go compiler or runtime is used.

## VP9 decoder

`src/ks_vp9.goose` and `src/ks_vp9_tables.goose` follow
[libvpx v1.12.0](https://github.com/webmproject/libvpx/tree/v1.12.0/vp9).
The probabilities, scan orders, filters and quantizer steps are its tables.
The transforms were generated from its C functions. See the
[BSD license and patent grant](licenses/libvpx-BSD). No libvpx code is
compiled into the browser.

## H.264 decoder

`src/ks_h264.goose` is written from ITU-T H.264. The context values, code
tables and filter limits in `src/ks_h264_tables.goose` were taken from
[OpenH264 v2.4.1](https://github.com/cisco/openh264/tree/v2.4.1) and
goose-h264. See [OpenH264's BSD license](licenses/openh264-BSD). No OpenH264
code is compiled into the browser. FFmpeg and Chromium only serve as
references in the tests.

## AV1 decoder

`src/ks_av1.goose`, `src/ks_av1_pixels.goose` and `src/ks_av1_tables.goose`
follow the AV1 specification and
[libgav1 v0.20.0](https://chromium.googlesource.com/codecs/libgav1/+/refs/tags/v0.20.0).
The probabilities, scan orders, filters and quantizer steps are its tables. The
transforms were generated from the C functions of
[dav1d 1.5.5](https://code.videolan.org/videolan/dav1d/-/tree/1.5.5). See
[libgav1's Apache license](licenses/libgav1-APACHE-2.0) and
[dav1d's BSD license](licenses/dav1d-BSD). No code of either is compiled into
the browser.

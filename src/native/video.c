/* Colours of the video module. Sessions are in video-codec.c. */
#include <stdint.h>

typedef struct { uint8_t *data; int64_t len; } Bytes;

static uint8_t clip(int value) {
    return value < 0 ? 0 : value > 255 ? 255 : (uint8_t)value;
}

void video_rgba420(Bytes output, int width, int height, uint8_t **plane, int *stride, int bt709) {
    /* Limited range. BT.601 unless the stream says that it is in BT.709. */
    const int rv = bt709 ? 459 : 409, gu = bt709 ? 55 : 100, gv = bt709 ? 136 : 208, bu = bt709 ? 541 : 516;
    uint8_t *p = output.data;
    for (int64_t y = 0; y < height; ++y) {
        const uint8_t *luma = plane[0] + y * stride[0];
        const uint8_t *u = plane[1] + y / 2 * stride[1];
        const uint8_t *v = plane[2] + y / 2 * stride[2];
        for (int x = 0; x < width; ++x) {
            int c = 298 * (luma[x] - 16) + 128;
            int d = u[x/2] - 128, e = v[x/2] - 128;
            *p++ = clip((c + rv*e) >> 8);
            *p++ = clip((c - gu*d - gv*e) >> 8);
            *p++ = clip((c + bu*d) >> 8);
            *p++ = 255;
        }
    }
}

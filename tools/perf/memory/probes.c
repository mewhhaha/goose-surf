
/* tools/perf/memory: what the probes can't keep in the engine's own arrays,
   because those must not move while something is being made. */
#include <malloc.h>
#include <stdlib.h>
#include <string.h>
/* The addresses of each growing array, and what malloc has. */
int64_t ks_mp_memory(int64_t i, int64_t what) {
    if (i < 0) {
        struct mallinfo2 m = mallinfo2();
        if (what == 0) return (int64_t)(m.arena + m.hblkhd);
        if (what == 1) return (int64_t)(m.uordblks + m.hblkhd);
        if (what == 2) return (int64_t)m.fordblks;
        if (what == 4) return getpid();
        return ks_rt_region_count ? ks_rt_region_count() : 0;
    }
    void *base = NULL;
    size_t used = 0;
    if (!ks_rt_region_span || !ks_rt_region_span((long)i, &base, &used)) return 0;
    return what == 0 ? (int64_t)(uintptr_t)base : (int64_t)used;
}

/* Where each thing was made: kind 0 objects, 1 strings, 2 nodes, 3 the last growth of an older object. */
static int32_t *mp_born[4];
static int64_t mp_room[4];
void ks_mp_set(int64_t kind, int64_t id, int64_t v) {
    if (id >= mp_room[kind]) {
        int64_t room = id * 2 + 4096;
        mp_born[kind] = realloc(mp_born[kind], (size_t)room * 4);
        if (!mp_born[kind]) abort();
        memset(mp_born[kind] + mp_room[kind], 0, (size_t)(room - mp_room[kind]) * 4);
        mp_room[kind] = room;
    }
    mp_born[kind][id] = (int32_t)v;
}
int64_t ks_mp_get(int64_t kind, int64_t id) { return id < mp_room[kind] ? mp_born[kind][id] : 0; }

/* Sites by the hash of the running code's numbers, and by the hash of their text. */
typedef struct { uint64_t key; int64_t site; } MpSlot;
static MpSlot *mp_slots;
static size_t mp_cap, mp_used;
static char **mp_texts;
static int64_t mp_sites;
static MpSlot *mp_slot(uint64_t key) {
    size_t i = (size_t)(key * 0x9E3779B97F4A7C15u >> 20) & (mp_cap - 1);
    while (mp_slots[i].key && mp_slots[i].key != key) i = (i + 1) & (mp_cap - 1);
    return &mp_slots[i];
}
static void mp_keep(uint64_t key, int64_t site) {
    if (mp_used * 2 >= mp_cap) {
        MpSlot *old = mp_slots;
        size_t n = mp_cap;
        mp_cap = n ? n * 2 : 1024;
        mp_slots = calloc(mp_cap, sizeof *mp_slots);
        if (!mp_slots) abort();
        for (size_t i = 0; i < n; i++) if (old[i].key) *mp_slot(old[i].key) = old[i];
        free(old);
    }
    *mp_slot(key) = (MpSlot){ key, site };
    mp_used++;
}
int64_t ks_mp_site(int64_t key) { return mp_cap ? mp_slot((uint64_t)key | 1)->site : 0; }
typedef struct { const uint8_t *data; int64_t len; } MpText;
int64_t ks_mp_new_site(int64_t key, MpText t) {
    const uint8_t *text = t.data;
    int64_t len = t.len;
    uint64_t h = 14695981039346656037u;
    for (int64_t i = 0; i < len; i++) h = (h ^ text[i]) * 1099511628211u;
    h &= ~(uint64_t)1; /* the other keys are odd */
    int64_t site = mp_cap ? mp_slot(h)->site : 0;
    if (!site) {
        mp_texts = realloc(mp_texts, (size_t)(mp_sites + 1) * sizeof *mp_texts);
        if (!mp_texts) abort();
        mp_texts[mp_sites++] = strndup((const char *)text, (size_t)len);
        mp_keep(h, site = mp_sites);
    }
    mp_keep((uint64_t)key | 1, site);
    return site;
}
/* One character of a site's text, 0 after the last, -1 after the last site. */
int64_t ks_mp_site_char(int64_t site, int64_t at) { return site > mp_sites ? -1 : (uint8_t)mp_texts[site - 1][at]; }
void ks_mp_moved(void) { /* code has moved: the numbers mean something else now */
    size_t n = mp_cap;
    MpSlot *old = mp_slots;
    if (!n) return;
    mp_slots = calloc(n, sizeof *mp_slots);
    if (!mp_slots) abort();
    mp_used = 0;
    for (size_t i = 0; i < n; i++) if (old[i].key && !(old[i].key & 1)) { *mp_slot(old[i].key) = old[i]; mp_used++; }
    free(old);
}

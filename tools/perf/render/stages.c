
/* Stage clock for the instrumented engine. build.sh in tools/perf/render
   appends this file to a copy of es_jit.c, which both programs link.

   A page process may not open files for writing, so the factory maps
   $TMPDIR/ks-stages.bin before it forks pages. render.mjs makes that file.
   Without it every call returns at once. Each fork takes its own slot. */
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#if defined(__x86_64__)
#include <x86intrin.h>
#endif

#define ST_SLOTS 512
#define ST_IDS 128
#define ST_COUNTERS 32
#define ST_DEPTH 65536
#define ST_REALMS 64
/* 8-byte fields only. render.mjs reads this layout. */
struct st_slot {
  uint64_t pid, state, turns;       /* state: 0 no command yet, 1 idle, 2 busy */
  uint64_t base, lost;              /* ticks outside every span; spans dropped */
  uint64_t tick0, ns0, tick1, ns1;  /* two readings of both clocks */
  uint64_t realms;                  /* how many st_realm records are in use */
  uint64_t pad[6];
  uint64_t self[ST_IDS], total[ST_IDS], calls[ST_IDS], units[ST_IDS];
  uint64_t counters[ST_COUNTERS];
};
/* The part of a process's work that was for one document. The last record
   takes every realm that has no record of its own. */
struct st_realm { uint64_t context, pad[7], self[ST_IDS], counters[ST_COUNTERS]; };
struct st_map {
  uint64_t next, glyphs, pad[6];    /* glyphs: render.mjs asks for --shaping */
  struct st_slot slot[ST_SLOTS];
  struct st_realm realm[ST_SLOTS][ST_REALMS];
};
static struct st_map *st_map;
static struct st_slot *st_at;
static struct st_realm *st_of;
static uint64_t st_last;
static int st_depth;
static struct { uint64_t start; int id, realm; } st_stack[ST_DEPTH];
static uint32_t st_open[ST_IDS];

static inline uint64_t st_ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}
static inline uint64_t st_tick(void) {
#if defined(__x86_64__)
  return __rdtsc();
#else
  return st_ns();
#endif
}
static void st_take_slot(void) {
  if (!st_map) return;
  uint64_t n = __atomic_fetch_add(&st_map->next, 1, __ATOMIC_RELAXED) % ST_SLOTS;
  st_at = &st_map->slot[n];
  st_of = st_map->realm[n];
  memset(st_at, 0, sizeof *st_at);
  st_at->pid = (uint64_t)getpid();
  st_depth = 0;
  memset(st_open, 0, sizeof st_open);
  st_at->ns0 = st_ns();
  st_last = st_at->tick0 = st_tick();
}
static inline void st_charge(uint64_t now) {
  uint64_t d = now - st_last;
  st_last = now;
  if (!st_depth) { st_at->base += d; return; }
  int id = st_stack[st_depth - 1].id, realm = st_stack[st_depth - 1].realm;
  st_at->self[id] += d;
  if (realm >= 0) st_of[realm].self[id] += d;
}
static inline int st_realm(int64_t realm) {
  if (realm >= ST_REALMS) realm = ST_REALMS - 1;
  if (realm >= (int64_t)st_at->realms) st_at->realms = (uint64_t)realm + 1;
  return (int)realm;
}
/* realm: -1 for work of no single document, -2 for that of the span around. */
void ks_st_in(int64_t id, int64_t realm) {
  if (!st_at) return;
  uint64_t now = st_tick();
  st_charge(now);
  st_at->calls[id]++;
  if (st_depth == ST_DEPTH) { st_at->lost++; return; }
  st_open[id]++;
  st_stack[st_depth].start = now;
  st_stack[st_depth].realm = realm >= 0 ? st_realm(realm)
    : realm == -2 && st_depth ? st_stack[st_depth - 1].realm : -1;
  st_stack[st_depth++].id = (int)id;
  if (id == 0) {
    st_at->turns++;
    st_at->tick1 = now;
    st_at->ns1 = st_ns();
    __atomic_store_n(&st_at->state, 1, __ATOMIC_RELEASE);
  }
}
void ks_st_out(int64_t id) {
  if (!st_at) return;
  uint64_t now = st_tick();
  st_charge(now);
  if (id == 0) __atomic_store_n(&st_at->state, 2, __ATOMIC_RELEASE);
  /* An abandoned script stack can leave spans open above this one. */
  while (st_depth) {
    int top = st_stack[--st_depth].id;
    if (--st_open[top] == 0) st_at->total[top] += now - st_stack[st_depth].start;
    if (top == id) break;
    st_at->lost++;
  }
}
void ks_st_units(int64_t id, int64_t n) { if (st_at) st_at->units[id] += (uint64_t)n; }
void ks_st_count(int64_t id, int64_t n) {
  if (!st_at) return;
  st_at->counters[id] += (uint64_t)n;
  int realm = st_depth ? st_stack[st_depth - 1].realm : -1;
  if (realm >= 0) st_of[realm].counters[id] += (uint64_t)n;
}
int64_t ks_st_glyphs(void) { return st_at ? (int64_t)st_map->glyphs : 0; }
void ks_st_document(int64_t realm, int64_t context) {
  if (st_at && realm >= 0) st_of[st_realm(realm)].context = (uint64_t)context;
}
/* Only in builds that were asked to be slow. */
void ks_st_burn(int64_t us) {
  uint64_t end = st_ns() + (uint64_t)us * 1000u;
  while (st_at && st_ns() < end) {}
}

__attribute__((constructor)) static void st_begin(int argc, char **argv) {
  if (argc != 4 || strcmp(argv[1], "--from")) return;
  /* argv[2] is $TMPDIR/ks-engine-XXXXXX/engine */
  char path[4096];
  if (strlen(argv[2]) + 16 >= sizeof path) return;
  strcpy(path, argv[2]);
  for (int i = 0; i < 2; i++) {
    char *end = strrchr(path, '/');
    if (!end) return;
    *end = 0;
  }
  strcat(path, "/ks-stages.bin");
  int fd = open(path, O_RDWR | O_CLOEXEC);
  if (fd < 0) return;
  void *p = mmap(NULL, sizeof(struct st_map), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (p == MAP_FAILED) return;
  st_map = p;
  pthread_atfork(NULL, NULL, st_take_slot);
}

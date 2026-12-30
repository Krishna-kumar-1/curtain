// The small C runtime that every native Curtain program carries. It needs nothing beyond libc.
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#else
#include <pthread.h>
#include <unistd.h>
#endif
#define INL static inline __attribute__((unused))
#define NOINL static __attribute__((noinline, unused))
#define COLD static __attribute__((noinline, cold, unused))
#define LIKELY(x) __builtin_expect(!!(x), 1)
typedef struct {
  uint8_t *p;
  int32_t len, cap;
} A_u8;
typedef A_u8 str;
typedef struct {
  float x, y;
} vec2;
typedef struct {
  float x, y, z;
} vec3;
typedef struct {
  float x, y, z, w;
} vec4;
// Data that sits in a file next to this one and becomes part of the program.
#if defined(__APPLE__)
#define BLOB(name, file)                                                                        \
  __asm__(".const_data\n.globl _" #name "\n.balign 16\n_" #name ":\n.incbin \"" file          \
          "\"\n.text\n");                                                                       \
  extern const uint32_t name[];
#elif defined(_WIN32)
#define BLOB(name, file)                                                                        \
  __asm__(".section .rdata,\"dr\"\n.globl " #name "\n.balign 16\n" #name ":\n.incbin \"" file \
          "\"\n.text\n");                                                                       \
  extern const uint32_t name[];
#else
#define BLOB(name, file)                                                                        \
  __asm__(".section .rodata\n.globl " #name "\n.balign 16\n" #name ":\n.incbin \"" file       \
          "\"\n.text\n");                                                                       \
  extern const uint32_t name[];
#endif
#define S(lit, n) ((str){(uint8_t *)(lit), (n), 0})

#if CHECKED
static _Thread_local const char *tr_name[256];
static _Thread_local int tr_n = 0;
INL void tr_pop(int *x) {
  (void)x;
  tr_n--;
}
#define FRAME(name)                       \
  if (tr_n < 256) tr_name[tr_n] = (name); \
  tr_n++;                                 \
  __attribute__((cleanup(tr_pop), unused)) int tr_guard = 0
#else
#define FRAME(name)
#endif
COLD __attribute__((noreturn)) void die(const char *at) {
  fprintf(stderr, "\n  at %s\n", at);
#if CHECKED
  for (int i = tr_n - 1, k = 0; i >= 0 && k < 12; i--)
    if (i < 256) {
      fprintf(stderr, "  in %s\n", tr_name[i]);
      k++;
    }
#endif
  fflush(stderr);
  _Exit(101);
}
COLD __attribute__((noreturn)) void panic_str(str s, const char *at) {
  fflush(stdout);
  fprintf(stderr, "panic: %.*s", (int)s.len, (char *)s.p);
  die(at);
}
COLD __attribute__((noreturn)) void panic_c(const char *m, const char *at) {
  fflush(stdout);
  fprintf(stderr, "panic: %s", m);
  die(at);
}
COLD __attribute__((noreturn)) void panic_idx(int32_t i, int32_t n, const char *at) {
  fflush(stdout);
  fprintf(stderr, "panic: index %d is out of range for length %d", i, n);
  die(at);
}
INL void *mem_alloc(size_t n) {
  void *p = malloc(n ? n : 1);
  if (!p) panic_c("out of memory", "?");
  return p;
}

#define INT_OPS(T, NAME, MIN)                                                              \
  INL T add_##NAME(T a, T b, const char *at) {                                             \
    T r;                                                                                   \
    if (__builtin_add_overflow(a, b, &r)) panic_c("number too large (overflow in +)", at); \
    return r;                                                                              \
  }                                                                                        \
  INL T sub_##NAME(T a, T b, const char *at) {                                             \
    T r;                                                                                   \
    if (__builtin_sub_overflow(a, b, &r)) panic_c("number too large (overflow in -)", at); \
    return r;                                                                              \
  }                                                                                        \
  INL T mul_##NAME(T a, T b, const char *at) {                                             \
    T r;                                                                                   \
    if (__builtin_mul_overflow(a, b, &r)) panic_c("number too large (overflow in *)", at); \
    return r;                                                                              \
  }                                                                                        \
  INL T div_##NAME(T a, T b, const char *at) {                                             \
    if (!LIKELY(b)) panic_c("division by zero", at);                                       \
    if (b == -1) return (T)(0 - (uint64_t)a);                                              \
    return a / b;                                                                          \
  }                                                                                        \
  INL T rem_##NAME(T a, T b, const char *at) {                                             \
    if (!LIKELY(b)) panic_c("division by zero", at);                                       \
    if (b == -1) return 0;                                                                 \
    return a % b;                                                                          \
  }
INT_OPS(int32_t, i32, INT32_MIN)
INT_OPS(int64_t, i64, INT64_MIN)
#define UINT_OPS(T, NAME)                            \
  INL T div_##NAME(T a, T b, const char *at) {       \
    if (!LIKELY(b)) panic_c("division by zero", at); \
    return a / b;                                    \
  }                                                  \
  INL T rem_##NAME(T a, T b, const char *at) {       \
    if (!LIKELY(b)) panic_c("division by zero", at); \
    return a % b;                                    \
  }
    UINT_OPS(uint8_t, u8) UINT_OPS(uint32_t, u32) UINT_OPS(uint64_t, u64)
#define F2I(T, NAME, LO, HI)          \
  INL T f2##NAME(double x) {          \
    if (!(x == x)) return 0;          \
    if (x <= (double)(LO)) return LO; \
    if (x >= (double)(HI)) return HI; \
    return (T)x;                      \
  }
        F2I(int32_t, i32, INT32_MIN, INT32_MAX) F2I(int64_t, i64, INT64_MIN, INT64_MAX)
            F2I(uint8_t, u8, 0, 255) F2I(uint32_t, u32, 0, UINT32_MAX) F2I(uint64_t, u64, 0, UINT64_MAX) INL
    float min_f32(float a, float b) {
  return a < b ? a : b;
}
INL float max_f32(float a, float b) { return a > b ? a : b; }
INL double min_f64(double a, double b) { return a < b ? a : b; }
INL double max_f64(double a, double b) { return a > b ? a : b; }
#define MINMAX(T, N)                                \
  INL T min_##N(T a, T b) { return a < b ? a : b; } \
  INL T max_##N(T a, T b) { return a > b ? a : b; }
MINMAX(int32_t, i32)
MINMAX(int64_t, i64) MINMAX(uint8_t, u8) MINMAX(uint32_t, u32) MINMAX(uint64_t, u64) INL uint32_t
    f_bits(float x) {
  uint32_t r;
  memcpy(&r, &x, 4);
  return r;
}
INL float f_from(uint32_t x) {
  float r;
  memcpy(&r, &x, 4);
  return r;
}
#define VOP(N, O, NAME, ...) \
  INL vec##N v##N##_##NAME(vec##N a, vec##N b) { return (vec##N)__VA_ARGS__; }
#define VEC_OPS(NAME, O)                             \
  VOP(2, O, NAME, {a.x O b.x, a.y O b.y})            \
  VOP(3, O, NAME, {a.x O b.x, a.y O b.y, a.z O b.z}) \
      VOP(4, O, NAME, {a.x O b.x, a.y O b.y, a.z O b.z, a.w O b.w})
VEC_OPS(add, +)
VEC_OPS(sub, -) VEC_OPS(mul, *) VEC_OPS(div, /)
#define V1(NAME, F)                                                     \
  INL vec2 v2_##NAME(vec2 a) { return (vec2){F(a.x), F(a.y)}; }         \
  INL vec3 v3_##NAME(vec3 a) { return (vec3){F(a.x), F(a.y), F(a.z)}; } \
  INL vec4 v4_##NAME(vec4 a) { return (vec4){F(a.x), F(a.y), F(a.z), F(a.w)}; }
    V1(sqrt, sqrtf) V1(floor, floorf) V1(ceil, ceilf) V1(trunc, truncf) V1(abs, fabsf) V1(neg, -)
#define V2(NAME, F)                                                                            \
  INL vec2 v2_##NAME(vec2 a, vec2 b) { return (vec2){F(a.x, b.x), F(a.y, b.y)}; }              \
  INL vec3 v3_##NAME(vec3 a, vec3 b) { return (vec3){F(a.x, b.x), F(a.y, b.y), F(a.z, b.z)}; } \
  INL vec4 v4_##NAME(vec4 a, vec4 b) { return (vec4){F(a.x, b.x), F(a.y, b.y), F(a.z, b.z), F(a.w, b.w)}; }
        V2(min, min_f32) V2(max, max_f32) INL vec2 v2_splat(float a) {
  return (vec2){a, a};
}
INL vec3 v3_splat(float a) { return (vec3){a, a, a}; }
INL vec4 v4_splat(float a) { return (vec4){a, a, a, a}; }

// Growable lists. cap == 0 with len > 0 means the memory is a constant and must not be freed.
#define ARR(A, T)                                                                          \
  NOINL void A##_grow(A *a, int32_t need) {                                                \
    int32_t c = a->cap < 4 ? 4 : a->cap;                                                   \
    while (c < need) c = c > 0x3fffffff ? need : c * 2;                                    \
    T *p;                                                                                  \
    if (a->cap) {                                                                          \
      p = (T *)realloc(a->p, (size_t)c * sizeof(T));                                       \
      if (!p) panic_c("out of memory", "?");                                               \
    } else {                                                                               \
      p = (T *)mem_alloc((size_t)c * sizeof(T));                                           \
      if (a->len) memcpy(p, a->p, (size_t)a->len * sizeof(T));                             \
    }                                                                                      \
    a->p = p;                                                                              \
    a->cap = c;                                                                            \
  }                                                                                        \
  INL void A##_reserve(A *a, int32_t n) {                                                  \
    if (n > a->cap) A##_grow(a, n);                                                        \
  }                                                                                        \
  INL void A##_push(A *a, T v) {                                                           \
    if (!LIKELY(a->len < a->cap)) A##_grow(a, a->len + 1);                                 \
    a->p[a->len++] = v;                                                                    \
  }                                                                                        \
  INL T *A##_at(A a, int32_t i, const char *at) {                                          \
    if (!LIKELY((uint32_t)i < (uint32_t)a.len)) panic_idx(i, a.len, at);                   \
    return a.p + i;                                                                        \
  }                                                                                        \
  INL T A##_pop(A *a, const char *at) {                                                    \
    if (!a->len) panic_c("the list is empty", at);                                         \
    if (!a->cap) A##_grow(a, a->len);                                                      \
    return a->p[--a->len];                                                                 \
  }                                                                                        \
  INL void A##_swap(A *a, int32_t i, int32_t j, const char *at) {                          \
    if (!a->cap) A##_grow(a, a->len);                                                      \
    T *x = A##_at(*a, i, at);                                                              \
    T *y = A##_at(*a, j, at);                                                              \
    T t = *x;                                                                              \
    *x = *y;                                                                               \
    *y = t;                                                                                \
  }                                                                                        \
  INL A A##_from(const T *v, int32_t n) {                                                  \
    A r = {0};                                                                             \
    if (n) {                                                                               \
      A##_grow(&r, n);                                                                     \
      memcpy(r.p, v, (size_t)n * sizeof(T));                                               \
      r.len = n;                                                                           \
    }                                                                                      \
    return r;                                                                              \
  }                                                                                        \
  INL void A##_free(A *a) {                                                                \
    if (a->cap) free(a->p);                                                                \
    a->p = 0;                                                                              \
    a->len = 0;                                                                            \
    a->cap = 0;                                                                            \
  }                                                                                        \
  INL A A##_dup(A a) { return A##_from(a.p, a.len); }                                      \
  INL A A##_fill(int32_t n, T v, const char *at) {                                         \
    A r = {0};                                                                             \
    if (n < 0) panic_c("a list can't have a negative size", at);                           \
    if (n) {                                                                               \
      A##_grow(&r, n);                                                                     \
      for (int32_t i = 0; i < n; i++) r.p[i] = v;                                          \
      r.len = n;                                                                           \
    }                                                                                      \
    return r;                                                                              \
  }                                                                                        \
  INL A A##_slice(A a, int32_t lo, int32_t hi, const char *at) {                           \
    if (lo < 0 || hi > a.len || lo > hi) {                                                 \
      fflush(stdout);                                                                      \
      fprintf(stderr, "panic: slice %d..%d is out of range for length %d", lo, hi, a.len); \
      die(at);                                                                             \
    }                                                                                      \
    return A##_from(a.p + lo, hi - lo);                                                    \
  }
ARR(A_u8, uint8_t)
INL void str_add(str *a, str b) {
  if (!b.len) return;
  if (a->len + b.len > a->cap) A_u8_grow(a, a->len + b.len);
  memcpy(a->p + a->len, b.p, (size_t)b.len);
  a->len += b.len;
}
INL bool str_eq(str a, str b) { return a.len == b.len && (a.len == 0 || !memcmp(a.p, b.p, (size_t)a.len)); }
INL int32_t str_cmp(str a, str b) {
  int32_t n = a.len < b.len ? a.len : b.len;
  int c = n ? memcmp(a.p, b.p, (size_t)n) : 0;
  return c ? c : a.len - b.len;
}
INL void add_c(str *a, const char *s, int n) { str_add(a, (str){(uint8_t *)s, n, 0}); }
NOINL void fmt_uint(str *a, uint64_t v) {
  char b[24];
  int i = 24;
  do b[--i] = (char)('0' + v % 10);
  while (v /= 10);
  add_c(a, b + i, 24 - i);
}
NOINL void fmt_int(str *a, int64_t v) {
  if (v < 0) {
    add_c(a, "-", 1);
    fmt_uint(a, 0 - (uint64_t)v);
  } else
    fmt_uint(a, (uint64_t)v);
}
NOINL void fmt_flt(str *a, double v, int single) {
  if (v != v) {
    add_c(a, "nan", 3);
    return;
  }
  if (v < 0 || (v == 0 && signbit(v))) {
    add_c(a, "-", 1);
    v = -v;
  }
  if (v > 1.7976931348623157e308) {
    add_c(a, "inf", 3);
    return;
  }
  if (v < 1e7 && v == floor(v)) {
    fmt_uint(a, (uint64_t)v);
    add_c(a, ".0", 2);
    return;
  }
  char b[40];
  int max = single ? 9 : 17;
  int p = 1;
  for (; p < max; p++) {
    snprintf(b, sizeof b, "%.*e", p - 1, v);
    if (single ? strtof(b, 0) == (float)v : strtod(b, 0) == v) break;
  }
  snprintf(b, sizeof b, "%.*e", p - 1, v);
  char d[24];
  int n = 0;
  char *q = b;
  for (; *q && *q != 'e'; q++)
    if (*q != '.') d[n++] = *q;
  int e = atoi(q + 1);
  if (e >= -5 && e < 16) {
    if (e < 0) {
      add_c(a, "0.", 2);
      for (int i = -1; i > e; i--) add_c(a, "0", 1);
      add_c(a, d, n);
    } else {
      for (int i = 0; i <= e; i++) add_c(a, i < n ? d + i : "0", 1);
      add_c(a, ".", 1);
      if (n > e + 1)
        add_c(a, d + e + 1, n - e - 1);
      else
        add_c(a, "0", 1);
    }
  } else {
    add_c(a, d, 1);
    if (n > 1) {
      add_c(a, ".", 1);
      add_c(a, d + 1, n - 1);
    }
    int k = snprintf(b, sizeof b, "e%d", e);
    add_c(a, b, k);
  }
}
NOINL void fmt_fix(str *a, double v, int32_t n) {
  char b[400];
  if (n > 60) n = 60;
  int k = snprintf(b, sizeof b, "%.*f", n, v);
  if (v != v) {
    add_c(a, "nan", 3);
    return;
  }
  add_c(a, b, k);
}
INL void io_print(str s, FILE *f) { fwrite(s.p, 1, (size_t)s.len, f); }
NOINL double str2f(str s) {
  char b[64];
  if (!s.len || s.len > 60) return NAN;
  for (int i = 0; i < s.len; i++)
    if (!strchr("0123456789+-.eE", s.p[i])) return NAN;
  memcpy(b, s.p, (size_t)s.len);
  b[s.len] = 0;
  char *e;
  double v = strtod(b, &e);
  return *e ? NAN : v;
}
#ifdef _WIN32
NOINL double io_now(void) {
  LARGE_INTEGER f, c;
  QueryPerformanceFrequency(&f);
  QueryPerformanceCounter(&c);
  return (double)c.QuadPart / (double)f.QuadPart;
}
NOINL double io_unix(void) {
  FILETIME t;
  GetSystemTimeAsFileTime(&t);
  return (double)(((uint64_t)t.dwHighDateTime << 32) | t.dwLowDateTime) / 1e7 - 11644473600.0;
}
NOINL int32_t io_zone(void) {
  TIME_ZONE_INFORMATION z;
  DWORD k = GetTimeZoneInformation(&z);
  return -(int32_t)(z.Bias + (k == TIME_ZONE_ID_DAYLIGHT ? z.DaylightBias : z.StandardBias));
}
#else
NOINL double io_now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (double)t.tv_sec + (double)t.tv_nsec * 1e-9;
}
NOINL double io_unix(void) {
  struct timespec t;
  clock_gettime(CLOCK_REALTIME, &t);
  return (double)t.tv_sec + (double)t.tv_nsec * 1e-9;
}
NOINL int32_t io_zone(void) {
  time_t t = time(NULL);
  struct tm l;
  localtime_r(&t, &l);
  return (int32_t)(l.tm_gmtoff / 60);
}
#endif
NOINL char *c_path(str s) {
  char *p = (char *)mem_alloc((size_t)s.len + 1);
  if (s.len) memcpy(p, s.p, (size_t)s.len);
  p[s.len] = 0;
  return p;
}
NOINL bool read_file(str path, str *out) {
  char *p = c_path(path);
  FILE *f = fopen(p, "rb");
  free(p);
  if (!f) return false;
  uint8_t b[65536];
  size_t n;
  while ((n = fread(b, 1, sizeof b, f)) > 0) str_add(out, (str){b, (int32_t)n, 0});
  fclose(f);
  return true;
}
NOINL bool write_file(str path, str d) {
  char *p = c_path(path);
  FILE *f = fopen(p, "wb");
  free(p);
  if (!f) return false;
  bool ok = fwrite(d.p, 1, (size_t)d.len, f) == (size_t)d.len;
  return fclose(f) == 0 && ok;
}
NOINL bool read_line(str *out) {
  fflush(stdout);
  int c;
  bool any = false;
  while ((c = getchar()) != EOF) {
    any = true;
    if (c == '\n') break;
    if (c != '\r') A_u8_push(out, (uint8_t)c);
  }
  return any;
}
static int g_argc;
static char **g_argv;
INL int32_t arg_count(void) { return g_argc > 1 ? g_argc - 1 : 0; }
INL void arg_get(int32_t i, str *out) {
  if (i >= 0 && i + 1 < g_argc) add_c(out, g_argv[i + 1], (int)strlen(g_argv[i + 1]));
}

// Parallel loops: workers take chunks from a shared counter, so uneven work balances itself.
typedef void (*par_fn)(void *env, int32_t lo, int32_t hi);
typedef struct {
  par_fn f;
  void *env;
  int32_t n, chunk;
  int32_t next;
} par_job;
static void par_work(par_job *j) {
  for (;;) {
    int32_t lo = __atomic_fetch_add(&j->next, j->chunk, __ATOMIC_RELAXED);
    if (lo >= j->n) return;
    int32_t hi = lo + j->chunk;
    j->f(j->env, lo, hi > j->n ? j->n : hi);
  }
}
#ifdef _WIN32
static DWORD WINAPI par_main(LPVOID a) {
  par_work((par_job *)a);
  return 0;
}
NOINL int cpu_count(void) {
  SYSTEM_INFO s;
  GetSystemInfo(&s);
  return (int)s.dwNumberOfProcessors;
}
#else
static void *par_main(void *a) {
  par_work((par_job *)a);
  return 0;
}
NOINL int cpu_count(void) {
  long n = sysconf(_SC_NPROCESSORS_ONLN);
  return n < 1 ? 1 : (int)n;
}
#endif
static int par_busy = 0;
NOINL void par_run(par_fn f, void *env, int32_t n) {
  int k = cpu_count();
  const char *e = getenv("CURTAIN_THREADS");
  if (e) k = atoi(e);
  if (k > 64) k = 64;
  if (k < 2 || n < 32 || __atomic_exchange_n(&par_busy, 1, __ATOMIC_ACQUIRE)) {
    f(env, 0, n);
    return;
  }
  int32_t c = n / (k * 16);
  c = (c + 15) & ~15;
  if (c < 16) c = 16;
  par_job j = {f, env, n, c, 0};
#ifdef _WIN32
  HANDLE t[64];
  int m = 0;
  for (; m < k - 1; m++) {
    t[m] = CreateThread(0, 8 << 20, par_main, &j, 0, 0);
    if (!t[m]) break;
  }
  par_work(&j);
  for (int i = 0; i < m; i++) {
    WaitForSingleObject(t[i], INFINITE);
    CloseHandle(t[i]);
  }
#else
  pthread_t t[64];
  pthread_attr_t at;
  pthread_attr_init(&at);
  pthread_attr_setstacksize(&at, 8 << 20);
  int m = 0;
  for (; m < k - 1; m++)
    if (pthread_create(&t[m], &at, par_main, &j)) break;
  par_work(&j);
  for (int i = 0; i < m; i++) pthread_join(t[i], 0);
  pthread_attr_destroy(&at);
#endif
  __atomic_store_n(&par_busy, 0, __ATOMIC_RELEASE);
}

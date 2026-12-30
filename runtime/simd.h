// Vector helpers for code that handles 8 or 16 items at once. Included only when `par_map` can use them.
#if defined(__AVX512F__)
#include <immintrin.h>
#define LANES 16
#else
#define LANES 8
#if defined(__SSE2__)
#include <immintrin.h>
#elif defined(__aarch64__)
#include <arm_neon.h>
#endif
#endif
typedef float vf __attribute__((vector_size(4 * LANES)));
typedef int32_t vi __attribute__((vector_size(4 * LANES)));
typedef uint32_t vu __attribute__((vector_size(4 * LANES)));
#define EACH for (int l = 0; l < LANES; l++)
INL vf vf_set(float x) {
  vf r;
  EACH r[l] = x;
  return r;
}
INL vi vi_set(int32_t x) {
  vi r;
  EACH r[l] = x;
  return r;
}
INL vu vu_set(uint32_t x) {
  vu r;
  EACH r[l] = x;
  return r;
}
INL vf vf_pick(vi m, vf a, vf b) { return (vf)(((vi)a & m) | ((vi)b & ~m)); }
INL vi vi_pick(vi m, vi a, vi b) { return (a & m) | (b & ~m); }
INL vu vu_pick(vi m, vu a, vu b) { return (vu)(((vi)a & m) | ((vi)b & ~m)); }
#if defined(__AVX512F__)
INL bool any(vi m) { return _mm512_test_epi32_mask((__m512i)m, (__m512i)m) != 0; }
INL vf vf_floor(vf a) { return (vf)_mm512_roundscale_ps((__m512)a, 9); }
INL vf vf_ceil(vf a) { return (vf)_mm512_roundscale_ps((__m512)a, 10); }
INL vf vf_trunc(vf a) { return (vf)_mm512_roundscale_ps((__m512)a, 11); }
INL vf vf_sqrt(vf a) { return (vf)_mm512_sqrt_ps((__m512)a); }
#elif defined(__AVX__)
INL bool any(vi m) { return !_mm256_testz_si256((__m256i)m, (__m256i)m); }
INL vf vf_floor(vf a) { return (vf)_mm256_floor_ps((__m256)a); }
INL vf vf_ceil(vf a) { return (vf)_mm256_ceil_ps((__m256)a); }
INL vf vf_trunc(vf a) { return (vf)_mm256_round_ps((__m256)a, 11); }
INL vf vf_sqrt(vf a) { return (vf)_mm256_sqrt_ps((__m256)a); }
#else
INL bool any(vi m) {
#if defined(__SSE2__)
  __m128i p[2];
  memcpy(p, &m, 32);
  return _mm_movemask_epi8(_mm_or_si128(p[0], p[1])) != 0;
#elif defined(__aarch64__)
  int32x4_t p[2];
  memcpy(p, &m, 32);
  return vmaxvq_u32(vreinterpretq_u32_s32(vorrq_s32(p[0], p[1]))) != 0;
#else
  int32_t r = 0;
  EACH r |= m[l];
  return r != 0;
#endif
}
INL vf vf_trunc(vf a) {
  vf t = __builtin_convertvector(__builtin_convertvector(a, vi), vf);
  vi big = (vi)a & vi_set(0x7fffffff);
  return vf_pick(big < vi_set(0x4b000000), t, a);
}
INL vf vf_floor(vf a) {
  vf t = vf_trunc(a);
  return t - (vf)((vi)vf_set(1.0f) & (vi)(t > a));
}
INL vf vf_ceil(vf a) {
  vf t = vf_trunc(a);
  return t + (vf)((vi)vf_set(1.0f) & (vi)(t < a));
}
INL vf vf_sqrt(vf a) {
  vf r;
  EACH r[l] = sqrtf(a[l]);
  return r;
}
#endif
INL vf vf_abs(vf a) { return (vf)((vi)a & vi_set(0x7fffffff)); }
INL vi vi_abs(vi a) { return vi_pick(a < 0, 0 - a, a); }
INL vu vu_abs(vu a) { return a; }
#define VMM(V)                                                    \
  INL V V##_min(V a, V b) { return V##_pick((vi)(a < b), a, b); } \
  INL V V##_max(V a, V b) { return V##_pick((vi)(a > b), a, b); }
VMM(vf) VMM(vi) VMM(vu) INL vi vf_to_i32(vf a) {
  a = vf_pick((vi)(a == a), a, vf_set(0));
  vi hi = (vi)(a >= vf_set(2147483648.0f));
  vf c = vf_max(vf_min(a, vf_set(2147483520.0f)), vf_set(-2147483648.0f));
  return vi_pick(hi, vi_set(INT32_MAX), __builtin_convertvector(c, vi));
}
INL vu vf_to_u32(vf a) {
  vu r;
  EACH r[l] = f2u32(a[l]);
  return r;
}
#define VDIV(V, N)                                 \
  INL V V##_div(vi m, V a, V b, const char *at) {  \
    V r = a;                                       \
    EACH if (m[l]) r[l] = div_##N(a[l], b[l], at); \
    return r;                                      \
  }                                                \
  INL V V##_rem(vi m, V a, V b, const char *at) {  \
    V r = a;                                       \
    EACH if (m[l]) r[l] = rem_##N(a[l], b[l], at); \
    return r;                                      \
  }
VDIV(vi, i32) VDIV(vu, u32) INL void lane_check(vi m, vi i, int32_t n, const char *at) {
  vi bad = m & ~((vi)((vu)i < vu_set((uint32_t)n)));
  if (__builtin_expect(any(bad), 0)) EACH if (bad[l]) panic_idx(i[l], n, at);
}

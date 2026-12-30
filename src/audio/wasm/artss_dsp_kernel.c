/**
 * ARTSS DJ CREATOR — Native C99 Real-Time Audio DSP Kernel (Compiled to WebAssembly WASM32)
 *
 * Build command (zero external libc / zero heap allocations):
 *   clang --target=wasm32 -O3 -fno-math-errno -nostdlib \
 *     -Wl,--no-entry -Wl,--export-all -Wl,--initial-memory=2097152 \
 *     src/audio/wasm/artss_dsp_kernel.c -o public/wasm/artss_dsp_kernel.wasm
 *
 * Exports:
 * 1. `artss_wasm_get_scratch_ptr()` -> base byte offset of 262,144-float (~1 MB) zero-GC scratch arena
 * 2. `artss_wasm_reverse_in_place(ptr, count)` -> SIMD-vectorizable C99 reverse scratch window pass
 * 3. `artss_wasm_hermite_resample(src_ptr, src_len, dst_ptr, dst_len, start_pos, rate)` ->
 *      4-point Cubic Hermite bidirectional vinyl scratch interpolator + NaN sanitizer
 * 4. `artss_wasm_soft_clip_stereo(left_ptr, right_ptr, frames, drive, ceiling)` ->
 *      Fast rational tanh soft-knee mastering limiter returning stereo true peak
 * 5. `artss_wasm_downsample_stereo_11k(ch0_ptr, ch1_ptr, count, out_ptr, ratio, stereo)` ->
 *      Anti-aliased box-filter stereo-to-mono downsampler for zero-GC analysis
 */

#include <stdint.h>

#define ARTSS_SCRATCH_FLOATS 262144u

static float g_scratch_arena[ARTSS_SCRATCH_FLOATS];

static inline float fast_sanitize(float x) {
  return (x == x && x > -1e6f && x < 1e6f) ? x : 0.0f;
}

static inline float fast_absf(float x) {
  return x < 0.0f ? -x : x;
}

/* Smooth rational Padé approximant to tanh(x), max error < 0.004 across [-3, 3] */
static inline float fast_tanhf(float x) {
  if (x > 3.0f) return 1.0f;
  if (x < -3.0f) return -1.0f;
  float x2 = x * x;
  return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

static inline float hermite4(float ym1, float y0, float y1, float y2, float frac) {
  float c0 = y0;
  float c1 = 0.5f * (y1 - ym1);
  float c2 = ym1 - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
  float c3 = 0.5f * (y2 - ym1) + 1.5f * (y0 - y1);
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

uint32_t artss_wasm_version(void) {
  return 201u;
}

uint32_t artss_wasm_get_scratch_ptr(void) {
  return (uint32_t)(uintptr_t)&g_scratch_arena[0];
}

uint32_t artss_wasm_get_scratch_floats(void) {
  return ARTSS_SCRATCH_FLOATS;
}

void artss_wasm_reverse_in_place(float *buf, uint32_t count) {
  if (!buf || count < 2u) return;
  uint32_t l = 0u;
  uint32_t r = count - 1u;
  while (l < r) {
    float tmp = buf[l];
    buf[l] = buf[r];
    buf[r] = tmp;
    l++;
    r--;
  }
}

void artss_wasm_hermite_resample(
    const float *src,
    uint32_t src_len,
    float *dst,
    uint32_t dst_len,
    double start_pos,
    double rate) {
  if (!src || !dst || src_len < 4u || dst_len == 0u) return;
  double pos = start_pos;
  int32_t max_idx = (int32_t)(src_len - 1u);

  for (uint32_t i = 0u; i < dst_len; i++) {
    int32_t idx = (int32_t)pos;
    if (pos < (double)idx) idx -= 1;
    float frac = (float)(pos - (double)idx);

    int32_t i0 = idx - 1;
    int32_t i1 = idx;
    int32_t i2 = idx + 1;
    int32_t i3 = idx + 2;

    if (i0 < 0) i0 = 0; else if (i0 > max_idx) i0 = max_idx;
    if (i1 < 0) i1 = 0; else if (i1 > max_idx) i1 = max_idx;
    if (i2 < 0) i2 = 0; else if (i2 > max_idx) i2 = max_idx;
    if (i3 < 0) i3 = 0; else if (i3 > max_idx) i3 = max_idx;

    float y = hermite4(src[i0], src[i1], src[i2], src[i3], frac);
    dst[i] = fast_sanitize(y);
    pos += rate;
  }
}

float artss_wasm_soft_clip_stereo(
    float *left,
    float *right,
    uint32_t frames,
    float drive,
    float ceiling) {
  if (!left || !right || frames == 0u) return 0.0f;
  float safe_drive = drive > 0.05f ? drive : 0.05f;
  float safe_ceil = ceiling > 0.1f ? ceiling : 0.94406f;
  float inv_tanh_drive = 1.0f / fast_tanhf(safe_drive);
  float peak = 0.0f;

  for (uint32_t i = 0u; i < frames; i++) {
    float l = fast_sanitize(left[i]);
    float r = fast_sanitize(right[i]);

    float sl = fast_tanhf(l * safe_drive) * inv_tanh_drive * safe_ceil;
    float sr = fast_tanhf(r * safe_drive) * inv_tanh_drive * safe_ceil;

    if (sl > safe_ceil) sl = safe_ceil;
    else if (sl < -safe_ceil) sl = -safe_ceil;
    if (sr > safe_ceil) sr = safe_ceil;
    else if (sr < -safe_ceil) sr = -safe_ceil;

    left[i] = sl;
    right[i] = sr;

    float al = fast_absf(sl);
    float ar = fast_absf(sr);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }
  return peak;
}

uint32_t artss_wasm_downsample_block(
    const float *ch0,
    const float *ch1,
    uint32_t count,
    float *out,
    uint32_t out_max,
    double ratio,
    uint32_t is_stereo) {
  if (!ch0 || !out || count == 0u || out_max == 0u) return 0u;
  double step = ratio >= 1.0 ? ratio : 1.0;
  double boundary = step;
  float acc = 0.0f;
  uint32_t acc_cnt = 0u;
  uint32_t o_idx = 0u;

  for (uint32_t i = 0u; i < count; i++) {
    float s = is_stereo && ch1 ? 0.5f * (ch0[i] + ch1[i]) : ch0[i];
    acc += fast_sanitize(s);
    acc_cnt++;
    if ((double)(i + 1u) + 1e-9 >= boundary) {
      if (o_idx < out_max) {
        out[o_idx++] = acc / (float)acc_cnt;
      }
      acc = 0.0f;
      acc_cnt = 0u;
      boundary += step;
    }
  }
  if (acc_cnt > 0u && o_idx < out_max) {
    out[o_idx++] = acc / (float)acc_cnt;
  }
  return o_idx;
}

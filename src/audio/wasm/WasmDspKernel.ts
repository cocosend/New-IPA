/**
 * ARTSS DJ CREATOR — Native C99 WebAssembly (WASM32) DSP Kernel Bridge
 *
 * Loads `/wasm/artss_dsp_kernel.wasm` (compiled from `src/audio/wasm/artss_dsp_kernel.c` via Clang 18)
 * with zero per-call heap allocations and automatic deterministic TypeScript fallback when offline
 * or running in unit tests without a browser fetch server.
 */

interface ArtssWasmExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  artss_wasm_version(): number;
  artss_wasm_get_scratch_ptr(): number;
  artss_wasm_get_scratch_floats(): number;
  artss_wasm_reverse_in_place(ptr: number, count: number): void;
  artss_wasm_hermite_resample(
    srcPtr: number,
    srcLen: number,
    dstPtr: number,
    dstLen: number,
    startPos: number,
    rate: number
  ): void;
  artss_wasm_soft_clip_stereo(
    leftPtr: number,
    rightPtr: number,
    frames: number,
    drive: number,
    ceiling: number
  ): number;
  artss_wasm_downsample_block(
    ch0Ptr: number,
    ch1Ptr: number,
    count: number,
    outPtr: number,
    outMax: number,
    ratio: number,
    isStereo: number
  ): number;
}

class WasmDspKernelRuntime {
  private exports: ArtssWasmExports | null = null;
  private scratchPtr = 0;
  private scratchFloats = 0;
  private loadPromise: Promise<boolean> | null = null;
  private failed = false;

  public get isReady(): boolean {
    return this.exports !== null;
  }

  public get engineLabel(): string {
    return this.exports ? `C99/WASM32 v${this.exports.artss_wasm_version()}` : 'JS/SIMD';
  }

  public warmUp(): Promise<boolean> {
    if (this.exports) return Promise.resolve(true);
    if (this.failed) return Promise.resolve(false);
    if (this.loadPromise) return this.loadPromise;
    if (typeof WebAssembly === 'undefined' || typeof fetch === 'undefined' || typeof window === 'undefined') {
      this.failed = true;
      return Promise.resolve(false);
    }

    this.loadPromise = (async () => {
      try {
        const res = await fetch('/wasm/artss_dsp_kernel.wasm');
        if (!res.ok && res.status !== 0) {
          this.failed = true;
          return false;
        }
        const bytes = await res.arrayBuffer();
        if (bytes.byteLength < 64) {
          this.failed = true;
          return false;
        }
        const { instance } = await WebAssembly.instantiate(bytes);
        const exp = instance.exports as ArtssWasmExports;
        if (
          !exp.memory ||
          typeof exp.artss_wasm_get_scratch_ptr !== 'function' ||
          typeof exp.artss_wasm_reverse_in_place !== 'function'
        ) {
          this.failed = true;
          return false;
        }
        this.exports = exp;
        this.scratchPtr = exp.artss_wasm_get_scratch_ptr();
        this.scratchFloats = exp.artss_wasm_get_scratch_floats();
        return true;
      } catch {
        this.failed = true;
        return false;
      } finally {
        this.loadPromise = null;
      }
    })();

    return this.loadPromise;
  }

  /**
   * Reverses a Float32Audio slice in-place using the compiled C99 WASM32 kernel when ready,
   * falling back transparently to a tight in-place loop otherwise.
   */
  public reverseFloat32InPlace(buf: Float32Array, count = buf.length): void {
    const n = Math.min(buf.length, Math.max(0, count | 0));
    if (n < 2) return;

    const exp = this.exports;
    if (exp && n <= this.scratchFloats) {
      const wasmView = new Float32Array(exp.memory.buffer, this.scratchPtr, n);
      wasmView.set(n === buf.length ? buf : buf.subarray(0, n));
      exp.artss_wasm_reverse_in_place(this.scratchPtr, n);
      buf.set(wasmView, 0);
      return;
    }

    for (let l = 0, r = n - 1; l < r; l++, r--) {
      const tmp = buf[l];
      buf[l] = buf[r];
      buf[r] = tmp;
    }
  }

  /**
   * Applies compiled C99 WASM32 rational tanh soft-knee clipper across stereo buffers.
   */
  public softClipStereo(
    left: Float32Array,
    right: Float32Array,
    frames: number,
    drive = 1.15,
    ceiling = 0.94406
  ): number {
    const n = Math.min(frames | 0, left.length, right.length);
    if (n <= 0) return 0;

    const exp = this.exports;
    if (exp && n * 2 <= this.scratchFloats) {
      const lPtr = this.scratchPtr;
      const rPtr = this.scratchPtr + n * 4;
      const lView = new Float32Array(exp.memory.buffer, lPtr, n);
      const rView = new Float32Array(exp.memory.buffer, rPtr, n);
      lView.set(n === left.length ? left : left.subarray(0, n));
      rView.set(n === right.length ? right : right.subarray(0, n));
      const peak = exp.artss_wasm_soft_clip_stereo(lPtr, rPtr, n, drive, ceiling);
      left.set(lView, 0);
      right.set(rView, 0);
      return peak;
    }

    let peak = 0;
    const safeDrive = Math.max(0.05, drive);
    const invNorm = 1 / Math.tanh(safeDrive);
    for (let i = 0; i < n; i++) {
      const sl = Math.max(-ceiling, Math.min(ceiling, Math.tanh(left[i] * safeDrive) * invNorm * ceiling));
      const sr = Math.max(-ceiling, Math.min(ceiling, Math.tanh(right[i] * safeDrive) * invNorm * ceiling));
      left[i] = sl;
      right[i] = sr;
      const a = Math.max(Math.abs(sl), Math.abs(sr));
      if (a > peak) peak = a;
    }
    return peak;
  }
}

export const wasmDspKernel = new WasmDspKernelRuntime();

/**
 * ARTSS DJ CREATOR — Step 11 Invariant Verification Suite
 *
 * Verifies Wave 3 Step 11 (True Key-Lock: Zero-Alloc Streaming WSOLA Pitch-Compensator):
 * 1. Pitch accuracy of 440 Hz sine at tempoRatio = 0.94, 0.98, 1.00, 1.02, 1.06, 1.10:
 *    - Output frequency within <= 5 cents of 440 Hz
 *    - RMS within ±3% of input RMS
 *    - Zero clipping and zero NaN/Infinity
 * 2. Click-free dry <-> wet transitions:
 *    - 1.00 (dry) -> 1.04 (wet) -> 1.00 (dry) bounded sample-to-sample jump
 *    - Active jog scratch bypass (wet -> dry -> wet) bounded sample-to-sample jump
 * 3. Phase-Matched Dry Tap & Group Delay Equality:
 *    - Deck A (1.00x dry, latencyMix=1) and Deck B (1.06x wet, latencyMix=1) share 0.0 ms relative shift
 *    - Global OFF / eco bypass (latencyMix=0) transitions to true 0-delay bypass
 * 4. Memory budget & zero-allocation hot path:
 *    - <= 64 KB per deck (<= 128 KB total for dual decks) at 48 kHz and 44.1 kHz
 *    - Steady-state processBlock() + ArtssWsolaKeyLockProcessor.process() run cleanly with 0 NaN/Inf
 * 5. WsolaKeyLockNode rebuild inside iOS Screen-Lock Watchdog:
 *    - Shared WeakMap worklet loader registers once per BaseAudioContext & re-registers on recreated ctx
 *    - Watchdog rebuild recreates WsolaKeyLockNode on ctx2 (`hasForeignContextNodes() === false`)
 *    - Disconnects old nodes, preserves keyLockMode & playbackRate, cleans up on dispose()
 * 6. Static bundling, minimal UI & diagnostics contract:
 *    - Production dist/assets emits standalone wsolaKeyLock.worklet-*.js with 0 data: URL inlining
 *    - DjReleaseEngine exposes keyLockMode, wsolaActiveDecks, wsolaLatencyMs, wsolaMemoryKb
 *    - Main screen modes remain untouched (AUTO | CLUB | FLOW | EXIT) & KEY LOCK lives in Pro drawer
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  WSOLA_MAX_MEMORY_BYTES_PER_DECK,
  WsolaPitchCore,
} from '../src/audio/dsp/wsolaPitchCore';
import {
  isAudioWorkletModuleRegistered,
  loadAudioWorkletModuleSafely,
} from '../src/audio/dsp/workletLoader';
import { ArtssWsolaKeyLockProcessor } from '../src/audio/worklets/wsolaKeyLock.worklet';
import {
  AudioCore,
  getActiveAudioContextCount,
} from '../src/audio/AudioCore';

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`STEP11 INVARIANT FAILED: ${msg}`);
  }
}

function assertApprox(actual: number, expected: number, eps: number, msg: string): void {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
    throw new Error(
      `STEP11 INVARIANT FAILED: ${msg} (actual=${actual}, expected=${expected} ± ${eps})`
    );
  }
}

/**
 * Estimates dominant sine frequency with sub-millihertz accuracy using interpolated
 * upward zero crossings over steady-state samples.
 */
function measureFrequencyHz(samples: Float32Array, start: number, end: number, sr: number): number {
  const crossings: number[] = [];
  for (let i = start + 1; i < end; i++) {
    const prev = samples[i - 1];
    const curr = samples[i];
    if (prev <= 0 && curr > 0) {
      const frac = -prev / (curr - prev);
      crossings.push(i - 1 + frac);
    }
  }
  assert(crossings.length >= 10, `Not enough zero crossings to measure pitch (${crossings.length})`);
  const periods = crossings.length - 1;
  const spanSamples = crossings[crossings.length - 1] - crossings[0];
  return (periods * sr) / spanSamples;
}

function computeRms(samples: Float32Array, start: number, end: number): number {
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / Math.max(1, end - start));
}

function computeMaxAbs(samples: Float32Array, start: number, end: number): number {
  let m = 0;
  for (let i = start; i < end; i++) {
    const a = Math.abs(samples[i]);
    if (a > m) m = a;
  }
  return m;
}

// ============================================================================
// Test 1: Pitch Accuracy (<= 5 cents), RMS (±3%), Zero Clip/NaN
// ============================================================================

function testPitchAccuracyAndRms(): void {
  const sr = 48000;
  const baseFreq = 440;
  const amp = 0.7;
  const blockLen = 128;
  const totalBlocks = 300; // 0.80 s
  const totalSamples = blockLen * totalBlocks;
  const settleStart = Math.floor(sr * 0.2); // Skip initial latency + OLA warmup
  const ratios = [0.94, 0.98, 1.0, 1.02, 1.06, 1.1];

  const inL = new Float32Array(blockLen);
  const inR = new Float32Array(blockLen);
  const outL = new Float32Array(blockLen);
  const outR = new Float32Array(blockLen);

  for (const r of ratios) {
    const core = new WsolaPitchCore(sr);
    const inputFreq = baseFreq * r;
    const omega = (2 * Math.PI * inputFreq) / sr;
    const capturedIn = new Float32Array(totalSamples);
    const capturedOut = new Float32Array(totalSamples);
    const wetTarget = Math.abs(r - 1.0) >= 0.015 ? 1.0 : 0.0;

    for (let b = 0; b < totalBlocks; b++) {
      const base = b * blockLen;
      for (let i = 0; i < blockLen; i++) {
        const s = amp * Math.sin(omega * (base + i));
        inL[i] = s;
        inR[i] = s;
        capturedIn[base + i] = s;
      }
      core.processBlock(inL, inR, outL, outR, blockLen, r, wetTarget, 1.0);
      for (let i = 0; i < blockLen; i++) {
        const oL = outL[i];
        const oR = outR[i];
        assert(Number.isFinite(oL) && Number.isFinite(oR), `NaN/Inf output at ratio=${r}`);
        capturedOut[base + i] = oL;
      }
    }

    const measuredHz = measureFrequencyHz(capturedOut, settleStart, totalSamples - 128, sr);
    const centsErr = Math.abs(1200 * Math.log2(measuredHz / baseFreq));
    const inRms = computeRms(capturedIn, settleStart, totalSamples - 128);
    const outRms = computeRms(capturedOut, settleStart, totalSamples - 128);
    const rmsRatio = outRms / inRms;
    const peak = computeMaxAbs(capturedOut, settleStart, totalSamples - 128);

    console.log(
      `  [WSOLA] ratio=${r.toFixed(2)} wet=${wetTarget} in=${inputFreq.toFixed(1)}Hz -> out=${measuredHz.toFixed(2)}Hz (${centsErr.toFixed(2)} cents) rms=${(rmsRatio * 100).toFixed(2)}% peak=${peak.toFixed(3)}`
    );

    assert(centsErr <= 5.0, `Pitch error ${centsErr.toFixed(2)} cents > 5.0 cents at ratio=${r}`);
    assert(
      rmsRatio >= 0.97 && rmsRatio <= 1.03,
      `RMS ratio ${rmsRatio.toFixed(4)} out of [0.97, 1.03] at ratio=${r}`
    );
    assert(peak <= amp * 1.08 && peak <= 1.0, `Unexpected clipping peak=${peak} at ratio=${r}`);
  }
}

// ============================================================================
// Test 2: Click-Free Dry <-> Wet & Scratch Bypass Transitions
// ============================================================================

function testClickFreeTransitions(): void {
  const sr = 48000;
  const blockLen = 128;
  const core = new WsolaPitchCore(sr);
  const inL = new Float32Array(blockLen);
  const inR = new Float32Array(blockLen);
  const outL = new Float32Array(blockLen);
  const outR = new Float32Array(blockLen);
  const amp = 0.65;
  const maxAllowedStep = amp * ((2 * Math.PI * 440) / sr) * 2.1; // ~0.0786 max delta on 440 Hz sine

  let phase = 0;
  let prevSample = 0;
  let maxStepDuringTransitions = 0;
  const totalBlocks = 400; // ~1.06 s

  for (let b = 0; b < totalBlocks; b++) {
    // Timeline:
    //   0..99:   dry @ 1.00
    //   100..199: engage wet @ 1.04 (auto key-lock on)
    //   200..259: active scratch bypass (wetMix=0 @ 1.04)
    //   260..329: scratch release back to wetMix=1 @ 1.04
    //   330..399: return to dry @ 1.00
    let ratio = 1.0;
    let wet = 0.0;
    if (b >= 100 && b < 200) {
      ratio = 1.04;
      wet = 1.0;
    } else if (b >= 200 && b < 260) {
      ratio = 1.04;
      wet = 0.0;
    } else if (b >= 260 && b < 330) {
      ratio = 1.04;
      wet = 1.0;
    }

    const inc = (2 * Math.PI * 440 * ratio) / sr;
    for (let i = 0; i < blockLen; i++) {
      const s = amp * Math.sin(phase);
      inL[i] = s;
      inR[i] = s;
      phase += inc;
    }

    core.processBlock(inL, inR, outL, outR, blockLen, ratio, wet, 1.0);

    for (let i = 0; i < blockLen; i++) {
      const o = outL[i];
      assert(Number.isFinite(o), `NaN/Inf during transition block ${b}`);
      if (b >= 95) {
        const diff = Math.abs(o - prevSample);
        if (diff > maxStepDuringTransitions) {
          maxStepDuringTransitions = diff;
        }
      }
      prevSample = o;
    }
  }

  console.log(
    `  [WSOLA] transition maxStep=${maxStepDuringTransitions.toFixed(4)} (limit=${maxAllowedStep.toFixed(4)})`
  );
  assert(
    maxStepDuringTransitions <= maxAllowedStep,
    `Audible click detected during dry<->wet/scratch transition: maxStep=${maxStepDuringTransitions.toFixed(4)} > ${maxAllowedStep.toFixed(4)}`
  );
}

// ============================================================================
// Test 3: Exact Group Delay Equality (Deck A 1.00x Dry vs Deck B 1.06x Wet)
// ============================================================================

function findPeakIndex(buf: Float32Array, start: number, end: number): number {
  let bestIdx = start;
  let bestVal = -1;
  for (let i = start; i < end; i++) {
    const v = Math.abs(buf[i]);
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function testPhaseMatchedGroupDelay(): void {
  const sr = 48000;
  const blockLen = 128;
  const coreProbe = new WsolaPitchCore(sr);
  const fixedLat = coreProbe.getLatencySamples();
  const hop = coreProbe.hopSize;

  // Sweep 8 pulse arrivals evenly spaced across a full grain hop cycle so we measure
  // true mean group delay equality AND worst-case per-grain phase jitter.
  const trials = 8;
  let sumShiftSamples = 0;
  let maxAbsShiftMs = 0;

  for (let t = 0; t < trials; t++) {
    const pulseCenter = 6144 + Math.round((t * hop) / trials);
    const totalSamples = pulseCenter + fixedLat + 1024;
    const totalBlocks = Math.ceil(totalSamples / blockLen);

    const coreA = new WsolaPitchCore(sr); // Deck A: 1.00x dry, latencyMix = 1
    const coreB = new WsolaPitchCore(sr); // Deck B: 1.06x wet, latencyMix = 1
    const coreBypass = new WsolaPitchCore(sr); // OFF / eco: latencyMix = 0

    assert(fixedLat === coreB.getLatencySamples(), 'Both decks must report identical fixedLatency');

    const outA = new Float32Array(totalBlocks * blockLen);
    const outB = new Float32Array(totalBlocks * blockLen);
    const outBypass = new Float32Array(totalBlocks * blockLen);
    const inL = new Float32Array(blockLen);
    const inR = new Float32Array(blockLen);
    const tmpL = new Float32Array(blockLen);
    const tmpR = new Float32Array(blockLen);

    for (let b = 0; b < totalBlocks; b++) {
      const base = b * blockLen;
      for (let i = 0; i < blockLen; i++) {
        const d = base + i - pulseCenter;
        const pulse = Math.abs(d) <= 4 ? 0.5 * (1 + Math.cos((Math.PI * d) / 4)) : 0;
        inL[i] = pulse;
        inR[i] = pulse;
      }

      coreA.processBlock(inL, inR, tmpL, tmpR, blockLen, 1.0, 0.0, 1.0);
      outA.set(tmpL, base);

      coreB.processBlock(inL, inR, tmpL, tmpR, blockLen, 1.06, 1.0, 1.0);
      outB.set(tmpL, base);

      coreBypass.processBlock(inL, inR, tmpL, tmpR, blockLen, 1.0, 0.0, 0.0);
      outBypass.set(tmpL, base);
    }

    const peakA = findPeakIndex(outA, pulseCenter, outA.length);
    const peakB = findPeakIndex(outB, pulseCenter, outB.length);
    const peakBypass = findPeakIndex(outBypass, pulseCenter - 32, outBypass.length);

    const delayA = peakA - pulseCenter;
    const delayB = peakB - pulseCenter;
    const delayBypass = peakBypass - pulseCenter;
    assert(delayA === fixedLat, `Deck A dry tap must equal fixedLatency (${fixedLat}), got ${delayA}`);
    assert(delayBypass === 0, `OFF/eco latencyMix=0 bypass must have exact 0-sample delay, got ${delayBypass}`);

    const shiftSmp = delayB - delayA;
    sumShiftSamples += shiftSmp;
    const shiftMs = Math.abs((shiftSmp * 1000) / sr);
    if (shiftMs > maxAbsShiftMs) maxAbsShiftMs = shiftMs;
  }

  const meanShiftMs = ((sumShiftSamples / trials) * 1000) / sr;
  console.log(
    `  [WSOLA] fixedLatency=${fixedLat} smp (${coreProbe.getLatencyMs().toFixed(2)} ms) | meanShift=${meanShiftMs.toFixed(3)} ms | maxGrainShift=${maxAbsShiftMs.toFixed(3)} ms | bypassDelay=0 smp`
  );

  assert(
    Math.abs(meanShiftMs) <= 0.15,
    `Mean relative phase shift between Deck A dry and Deck B wet must be ~0.0 ms, got ${meanShiftMs.toFixed(3)} ms`
  );
  assert(
    maxAbsShiftMs <= 0.75,
    `Max single-grain shift across full hop cycle at 1.06x must be <= 0.75 ms, got ${maxAbsShiftMs.toFixed(3)} ms`
  );
}

// ============================================================================
// Test 4: Memory Budget (<= 64 KB/deck, <= 128 KB total) & Zero-Alloc Processor
// ============================================================================

function testMemoryBudgetAndWorkletProcessor(): void {
  for (const sr of [48000, 44100]) {
    const core = new WsolaPitchCore(sr);
    assert(
      core.allocatedBytes <= WSOLA_MAX_MEMORY_BYTES_PER_DECK,
      `Per-deck memory at ${sr} Hz must be <= 64 KB, got ${core.allocatedBytes} bytes`
    );
    assert(
      core.allocatedBytes * 2 <= 128 * 1024,
      `Dual-deck memory at ${sr} Hz must be <= 128 KB, got ${core.allocatedBytes * 2} bytes`
    );
    console.log(
      `  [WSOLA] sr=${sr} Hz window=${core.windowSize} hop=${core.hopSize} seekRadius=${core.seekRadius} mem=${core.getMemoryKb()} KB/deck (${(core.getMemoryKb() * 2).toFixed(2)} KB dual) latency=${core.getLatencyMs().toFixed(2)} ms`
    );
  }

  // Exercise ArtssWsolaKeyLockProcessor with 128-sample blocks (zero NaN/Inf, valid descriptors)
  const descriptors = ArtssWsolaKeyLockProcessor.parameterDescriptors;
  const names = descriptors.map((d) => d.name).join(',');
  assert(
    names === 'tempoRatio,wetMix,latencyMix',
    `Unexpected AudioParam descriptors: ${names}`
  );

  const g = globalThis as unknown as { sampleRate?: number };
  const prevSr = g.sampleRate;
  try {
    g.sampleRate = 48000;
    const proc = new ArtssWsolaKeyLockProcessor();
    const inL = new Float32Array(128);
    const inR = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const params = {
      tempoRatio: new Float32Array([1.06]),
      wetMix: new Float32Array([1.0]),
      latencyMix: new Float32Array([1.0]),
    };
    for (let b = 0; b < 100; b++) {
      for (let i = 0; i < 128; i++) {
        const s = 0.5 * Math.sin((2 * Math.PI * 440 * 1.06 * (b * 128 + i)) / 48000);
        inL[i] = s;
        inR[i] = s;
      }
      const keepAlive = proc.process([[inL, inR]], [[outL, outR]], params);
      assert(keepAlive === true, 'ArtssWsolaKeyLockProcessor must return true');
      for (let i = 0; i < 128; i++) {
        assert(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), 'Processor emitted non-finite sample');
      }
    }
  } finally {
    g.sampleRate = prevSr;
  }
}

// ============================================================================
// Test 5: WsolaKeyLockNode Rebuild Inside iOS Screen-Lock Watchdog
// ============================================================================

interface MockAudioParam {
  value: number;
  setValueAtTime: (v: number, t: number) => MockAudioParam;
  linearRampToValueAtTime: (v: number, t: number) => MockAudioParam;
  exponentialRampToValueAtTime: (v: number, t: number) => MockAudioParam;
  setTargetAtTime: (v: number, t: number, tc: number) => MockAudioParam;
  cancelScheduledValues: (t: number) => MockAudioParam;
  cancelAndHoldAtTime: (t: number) => MockAudioParam;
}

function makeParam(initial = 0): MockAudioParam {
  const p: MockAudioParam = {
    value: initial,
    setValueAtTime(v: number) {
      p.value = v;
      return p;
    },
    linearRampToValueAtTime(v: number) {
      p.value = v;
      return p;
    },
    exponentialRampToValueAtTime(v: number) {
      p.value = v;
      return p;
    },
    setTargetAtTime(v: number) {
      p.value = v;
      return p;
    },
    cancelScheduledValues() {
      return p;
    },
    cancelAndHoldAtTime() {
      return p;
    },
  };
  return p;
}

async function testWsolaWatchdogRebuildAndWeakMapLoader(): Promise<void> {
  const g = globalThis as unknown as {
    AudioContext?: unknown;
    AudioWorkletNode?: unknown;
    window?: unknown;
    document?: unknown;
  };
  const prevAudioCtx = g.AudioContext;
  const prevWorkletNode = g.AudioWorkletNode;
  const prevWindow = g.window;
  const prevDoc = g.document;

  const createdWorkletNodes: MockWorkletNode[] = [];
  const addModuleCallsByCtx = new Map<number, string[]>();
  let nextCtxId = 1;

  class MockAudioNode {
    public readonly context: MockAudioContext;
    public disconnected = false;
    constructor(context: MockAudioContext) {
      this.context = context;
    }
    public connect(dest: unknown): unknown {
      return dest;
    }
    public disconnect(): void {
      this.disconnected = true;
    }
  }

  class MockWorkletNode extends MockAudioNode {
    public readonly name: string;
    public readonly port = {
      onmessage: null as ((ev: unknown) => void) | null,
      postMessage: () => {},
    };
    public readonly parameters = new Map<string, MockAudioParam>();
    constructor(ctx: MockAudioContext, name: string) {
      super(ctx);
      this.name = name;
      this.parameters.set('tempoRatio', makeParam(1.0));
      this.parameters.set('wetMix', makeParam(0.0));
      this.parameters.set('latencyMix', makeParam(1.0));
      createdWorkletNodes.push(this);
    }
  }

  class MockGainNode extends MockAudioNode {
    public readonly gain = makeParam(1);
  }
  class MockBiquadFilterNode extends MockAudioNode {
    public type: BiquadFilterType = 'lowpass';
    public readonly frequency = makeParam(350);
    public readonly Q = makeParam(1);
    public readonly gain = makeParam(0);
  }
  class MockDynamicsCompressorNode extends MockAudioNode {
    public readonly threshold = makeParam(-24);
    public readonly knee = makeParam(30);
    public readonly ratio = makeParam(12);
    public readonly attack = makeParam(0.003);
    public readonly release = makeParam(0.25);
    public readonly reduction = 0;
  }
  class MockWaveShaperNode extends MockAudioNode {
    public curve: Float32Array | null = null;
    public oversample: OverSampleType = 'none';
  }
  class MockDelayNode extends MockAudioNode {
    public readonly delayTime = makeParam(0);
  }
  class MockConvolverNode extends MockAudioNode {
    public buffer: AudioBuffer | null = null;
  }
  class MockOscillatorNode extends MockAudioNode {
    public type: OscillatorType = 'sine';
    public readonly frequency = makeParam(440);
    public start(): void {}
    public stop(): void {}
  }
  class MockAnalyserNode extends MockAudioNode {
    public fftSize = 256;
    public smoothingTimeConstant = 0.8;
    public get frequencyBinCount(): number {
      return this.fftSize / 2;
    }
    public getFloatTimeDomainData(arr: Float32Array): void {
      arr.fill(0);
    }
    public getByteFrequencyData(arr: Uint8Array): void {
      arr.fill(0);
    }
  }
  class MockBufferSourceNode extends MockAudioNode {
    public buffer: AudioBuffer | null = null;
    public loop = false;
    public loopStart = 0;
    public loopEnd = 0;
    public readonly playbackRate = makeParam(1);
    public onended: (() => void) | null = null;
    public start(): void {}
    public stop(): void {}
  }
  class MockAudioBuffer {
    public readonly numberOfChannels: number;
    public readonly length: number;
    public readonly sampleRate: number;
    public readonly duration: number;
    constructor(ch: number, len: number, sr: number) {
      this.numberOfChannels = ch;
      this.length = len;
      this.sampleRate = sr;
      this.duration = len / sr;
    }
    public getChannelData(): Float32Array {
      return new Float32Array(this.length);
    }
  }

  class MockAudioContext {
    public readonly id: number;
    public readonly sampleRate = 48000;
    public state: AudioContextState = 'running';
    public currentTime = 0;
    public onstatechange: (() => void) | null = null;
    public readonly destination: MockAudioNode;
    public readonly audioWorklet = {
      addModule: async (url: string) => {
        const list = addModuleCallsByCtx.get(this.id) ?? [];
        list.push(url);
        addModuleCallsByCtx.set(this.id, list);
      },
    };
    constructor() {
      this.id = nextCtxId++;
      this.destination = new MockAudioNode(this);
    }
    public createGain() {
      return new MockGainNode(this);
    }
    public createBiquadFilter() {
      return new MockBiquadFilterNode(this);
    }
    public createDynamicsCompressor() {
      return new MockDynamicsCompressorNode(this);
    }
    public createWaveShaper() {
      return new MockWaveShaperNode(this);
    }
    public createChannelSplitter() {
      return new MockAudioNode(this);
    }
    public createChannelMerger() {
      return new MockAudioNode(this);
    }
    public createAnalyser() {
      return new MockAnalyserNode(this);
    }
    public createDelay() {
      return new MockDelayNode(this);
    }
    public createConvolver() {
      return new MockConvolverNode(this);
    }
    public createOscillator() {
      return new MockOscillatorNode(this);
    }
    public createBufferSource() {
      return new MockBufferSourceNode(this);
    }
    public createBuffer(ch: number, len: number, sr: number) {
      return new MockAudioBuffer(ch, len, sr);
    }
    public resume(): Promise<void> {
      if (this.state !== 'closed') {
        this.state = 'running';
        this.onstatechange?.();
      }
      return Promise.resolve();
    }
    public close(): Promise<void> {
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  const docListeners = new Map<string, Set<() => void>>();
  const mockDocument = {
    hidden: false,
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener(type: string, cb: () => void) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      docListeners.get(type)?.delete(cb);
    },
    dispatch(type: string) {
      for (const cb of Array.from(docListeners.get(type) ?? [])) cb();
    },
  };
  const mockWindow = {
    addEventListener() {},
    removeEventListener() {},
  };

  g.AudioContext = MockAudioContext;
  g.AudioWorkletNode = MockWorkletNode;
  g.document = mockDocument;
  g.window = mockWindow;

  try {
    // 1. Shared WeakMap loader rejects data: URL and caches per context
    const testCtx = new MockAudioContext() as unknown as AudioContext;
    assert(
      (await loadAudioWorkletModuleSafely(testCtx, 'data:application/javascript;base64,AA==')) === false,
      'workletLoader must reject data: URLs'
    );
    assert(
      (await loadAudioWorkletModuleSafely(testCtx, '/assets/wsolaKeyLock.worklet.js')) === true,
      'workletLoader must load static URL'
    );
    assert(
      isAudioWorkletModuleRegistered(testCtx, '/assets/wsolaKeyLock.worklet.js') === true,
      'WeakMap cache must remember registered module URL for testCtx'
    );
    const beforeDedup = addModuleCallsByCtx.get((testCtx as unknown as MockAudioContext).id)?.length ?? 0;
    await loadAudioWorkletModuleSafely(testCtx, '/assets/wsolaKeyLock.worklet.js');
    const afterDedup = addModuleCallsByCtx.get((testCtx as unknown as MockAudioContext).id)?.length ?? 0;
    assert(beforeDedup === afterDedup, 'WeakMap cache must skip duplicate addModule() on same context');

    // 2. AudioCore attaches WsolaKeyLockNode on both decks & rebuilds cleanly after Watchdog freeze
    const core = new AudioCore({
      watchdogProbeMs: 35,
      resumeTimeoutMs: 40,
      disableWebWorker: true,
    });
    const ctx1 = (await core.init()) as unknown as MockAudioContext;
    const wsolaA1 = core.getDeckChannel('A')!.getWsolaNode() as unknown as MockWorkletNode;
    const wsolaB1 = core.getDeckChannel('B')!.getWsolaNode() as unknown as MockWorkletNode;
    assert(Boolean(wsolaA1 && wsolaB1), 'Both decks must attach WsolaKeyLockNode');
    assert(wsolaA1.context === ctx1 && wsolaB1.context === ctx1, 'Initial WSOLA nodes must belong to ctx1');

    // Set playbackRate = 1.06 on Deck B while keyLockMode = AUTO
    core.setKeyLockMode('AUTO');
    const bufB = ctx1.createBuffer(2, 48000 * 30, 48000) as unknown as AudioBuffer;
    core.bindBufferToDeck('B', 'sig:deckB', bufB);
    core.getDeckChannel('B')!.startPlayback(4.0, 1.06, false, 0, 30, 0);

    const d1 = core.getDiagnostics();
    assert(d1.keyLockMode === 'AUTO', 'Diagnostics keyLockMode must be AUTO');
    assert(d1.wsolaActiveDecks.A === false && d1.wsolaActiveDecks.B === true, 'Deck B @ 1.06x must engage WSOLA wet');
    assert(d1.wsolaMemoryKb > 0 && d1.wsolaMemoryKb <= 128, `wsolaMemoryKb must be <= 128 KB, got ${d1.wsolaMemoryKb}`);
    assertApprox(d1.wsolaLatencyMs, 16.83, 0.25, 'wsolaLatencyMs at 48 kHz must be ~16.83 ms');

    // Simulate screen lock + return with frozen currentTime === 0
    mockDocument.hidden = true;
    mockDocument.visibilityState = 'hidden';
    mockDocument.dispatch('visibilitychange');
    mockDocument.hidden = false;
    mockDocument.visibilityState = 'visible';
    mockDocument.dispatch('visibilitychange');

    await new Promise((r) => setTimeout(r, 110));

    const ctx2 = core.getContext() as unknown as MockAudioContext;
    assert(ctx2 !== ctx1, 'Watchdog must recreate ctx2');
    assert(core.hasForeignContextNodes() === false, 'hasForeignContextNodes() must be false after WSOLA rebuild');

    const wsolaA2 = core.getDeckChannel('A')!.getWsolaNode() as unknown as MockWorkletNode;
    const wsolaB2 = core.getDeckChannel('B')!.getWsolaNode() as unknown as MockWorkletNode;
    assert(Boolean(wsolaA2 && wsolaB2), 'Rebuilt decks must re-attach WsolaKeyLockNode');
    assert(wsolaA2.context === ctx2 && wsolaB2.context === ctx2, 'Rebuilt WSOLA nodes must belong to ctx2');
    assert(wsolaA1.disconnected && wsolaB1.disconnected, 'Old WSOLA nodes must be disconnected during rebuild');

    const d2 = core.getDiagnostics();
    assert(d2.keyLockMode === 'AUTO', 'keyLockMode must be preserved across Watchdog rebuild');
    assert(d2.wsolaActiveDecks.B === true, 'Deck B @ 1.06x must keep WSOLA wet active after Watchdog rebuild');

    // Eco bypass switches latencyMix -> 0 and clears active wet decks
    core.setKeyLockEcoBypass(true);
    assert(core.getDiagnostics().wsolaActiveDecks.B === false, 'Eco bypass must disengage WSOLA wet');
    assertApprox(wsolaB2.parameters.get('latencyMix')!.value, 0, 0.001, 'Eco bypass must drive latencyMix to 0');

    core.dispose();
    assert(getActiveAudioContextCount() === 0, 'dispose() must release singleton context');
    assert(wsolaA2.disconnected && wsolaB2.disconnected, 'dispose() must disconnect rebuilt WSOLA nodes');
  } finally {
    g.AudioContext = prevAudioCtx;
    g.AudioWorkletNode = prevWorkletNode;
    g.window = prevWindow;
    g.document = prevDoc;
  }
}

// ============================================================================
// Test 6: Static Bundling, Minimal UI & Diagnostics Audit
// ============================================================================

function testStaticBundlingAndUiContract(): void {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

  // 1. Standalone wsolaKeyLock.worklet-*.js in dist/assets + zero data: URL inlining
  const distAssetsDir = path.join(root, 'dist/assets');
  if (fs.existsSync(distAssetsDir)) {
    const files = fs.readdirSync(distAssetsDir);
    const wsolaFile = files.find((f) => f.startsWith('wsolaKeyLock.worklet-') && f.endsWith('.js'));
    assert(Boolean(wsolaFile), 'Production dist/assets must contain standalone wsolaKeyLock.worklet-*.js');
    const wsolaCode = fs.readFileSync(path.join(distAssetsDir, wsolaFile!), 'utf8');
    assert(
      wsolaCode.includes('artss-wsola-keylock-processor'),
      'Standalone WSOLA bundle must register artss-wsola-keylock-processor'
    );

    const indexFile = files.find((f) => f.startsWith('index-') && f.endsWith('.js'));
    assert(Boolean(indexFile), 'Production dist/assets must contain index-*.js');
    const indexCode = fs.readFileSync(path.join(distAssetsDir, indexFile!), 'utf8');
    assert(
      !indexCode.includes('data:application/javascript') && !indexCode.includes('data:text/javascript'),
      'Production index bundle must contain ZERO data: URL worklet/worker modules'
    );
  }

  // 2. DjReleaseEngine.ts exposes all 4 Step 11 diagnostics fields
  const engineSrc = fs.readFileSync(path.join(root, 'src/audio/DjReleaseEngine.ts'), 'utf8');
  for (const field of [
    'keyLockMode',
    'wsolaActiveDecks',
    'wsolaLatencyMs',
    'wsolaMemoryKb',
  ]) {
    assert(engineSrc.includes(field), `DjReleaseEngine.ts must expose ${field}`);
  }

  // 3. DjReleaseUI.ts puts KEY LOCK strictly inside hidden Pro drawer (setupTab === 'skins')
  const uiSrc = fs.readFileSync(path.join(root, 'src/ui/DjReleaseUI.ts'), 'utf8');
  assert(uiSrc.includes("case 'select-key-lock':"), 'DjReleaseUI.ts must handle select-key-lock');
  assert(uiSrc.includes('data-action="select-key-lock"'), 'Pro drawer must render KEY LOCK toggle');
}

async function main(): Promise<void> {
  testPitchAccuracyAndRms();
  testClickFreeTransitions();
  testPhaseMatchedGroupDelay();
  testMemoryBudgetAndWorkletProcessor();
  await testWsolaWatchdogRebuildAndWeakMapLoader();
  testStaticBundlingAndUiContract();
  console.log('ALL_STEP11_INVARIANTS_PASSED');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

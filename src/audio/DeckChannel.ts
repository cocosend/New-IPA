/**
 * ARTSS DJ CREATOR — Stems-Free, Echo-Free 17-Node DeckChannel (Step 5 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `/ui/`, `/platform/`, `@capacitor/*`,
 * strictly 0 direct `.value =` mutations on live `AudioParam` instances,
 * strictly 0 `new AudioContext` and 0 wall-clock calls (`AudioContext.currentTime` only).
 *
 * Exact Persistent Signal Chain per Deck (17 AudioNodes — 0 Stems, 0 Delay, 0 Compressor, 0 Vinyl Brake):
 *   [AudioBufferSourceNode (1 active when playing)]
 *     -> trimGain (1: RMS Auto-Trim to -14 dBFS, clamped [-9 dB, +6 dB])
 *     -> Lr4IsolatorNode (13: True 3-band cascading LR4 crossover + All-Pass phase alignment)
 *     -> duckGain (1: reserved for Step 9 vocal/phrase auto-ducking)
 *     -> channelFaderGain (1: deck volume fader)
 *     -> crossfadeGain (1: equal-power / scratch-cut crossfader gain)
 *     -> Master Bus Input
 */

import type {
  DeckCapabilities,
  DeckId,
  DeckTransportState,
  EqBand,
  QuantizeDivision,
} from '../contracts';
import type { AudioBufferLike, AudioMemoryManager } from './AudioMemoryManager';
import {
  DeckTransportClock,
  MAX_CLOCK_PLAYBACK_RATE,
  MIN_CLOCK_PLAYBACK_RATE,
} from './DeckClock';
import {
  cancelParamSafely,
  scheduleCosineRamp,
  scheduleSmoothKnob,
  type AudioParamLike,
} from './dsp/ClickFreeParam';
import {
  Lr4IsolatorNode,
  type AudioNodeLike,
  type GainNodeLike,
  type Lr4AudioContextLike,
  type Lr4IsolatorOptions,
} from './dsp/Lr4IsolatorNode';

export interface DeckBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  readonly playbackRate: AudioParamLike;
  onended: (() => void) | null;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface DeckAudioContextLike extends Lr4AudioContextLike {
  readonly audioWorklet?: unknown;
  createBufferSource(): DeckBufferSourceNodeLike;
}

/**
 * Optional reverse-scratch source provider (e.g. a windowed reverse slice generator).
 * Never requires duplicating the full track AudioBuffer in RAM.
 */
export interface ReverseScratchProvider {
  createReverseSource(
    ctx: DeckAudioContextLike,
    sourceBuffer: AudioBufferLike,
    trackTimeSec: number,
    velocity: number
  ): DeckBufferSourceNodeLike | null;
}

export interface DeckChannelOptions {
  readonly isolatorOptions?: Lr4IsolatorOptions;
  readonly optionalPitchProcessor?: AudioNodeLike;
  readonly reverseScratchProvider?: ReverseScratchProvider;
}

export interface LoadDeckTrackParams {
  readonly trackId: string;
  readonly decodeNext: () => Promise<AudioBufferLike>;
  readonly bpm?: number;
  readonly beatOffsetSec?: number;
  readonly signal?: AbortSignal;
}

export interface DeckNodeCountAudit {
  readonly persistent: number;
  readonly activeSources: number;
  readonly ephemeralSources: number;
  readonly ephemeralGains: number;
  readonly total: number;
}

interface ActiveVoiceRecord {
  readonly source: DeckBufferSourceNodeLike;
  fadeGain: GainNodeLike | null;
  promotedToSteadyState: boolean;
}

interface FadingVoiceRecord {
  readonly source: DeckBufferSourceNodeLike;
  readonly fadeGain: GainNodeLike | null;
}

export const PERSISTENT_NODES_PER_DECK = 17;
export const HOT_CUE_SLOT_COUNT = 8;
export const MIN_TEMPO_RATIO = 0.5;
export const MAX_TEMPO_RATIO = 1.5;

const AUTO_TRIM_WINDOWS = 48;
const AUTO_TRIM_WINDOW_SAMPLES = 4096;
const AUTO_TRIM_TARGET_DBFS = -14.0;
const AUTO_TRIM_MIN_DB = -9.0;
const AUTO_TRIM_MAX_DB = 6.0;
const AUTO_TRIM_SILENCE_RMS = 1e-6;

const PLAY_FADE_IN_SEC = 0.005;
const PAUSE_FADE_OUT_SEC = 0.006;
const CROSSFADE_JUMP_SEC = 0.006;
const STOP_MARGIN_SEC = 0.002;
const CROSSFADER_TAU_SEC = 0.003;
const FADER_TAU_SEC = 0.004;
const TEMPO_TAU_SEC = 0.004;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function initParamAtTime(param: AudioParamLike, value: number, now: number): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeTime = Number.isFinite(now) ? Math.max(0, now) : 0;
  param.setValueAtTime(safeVal, safeTime);
}

function linearToDbClamped(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 1e-5) return -100;
  return 20 * Math.log10(linear);
}

/**
 * Computes RMS Auto-Trim linear gain to normalize a decoded track toward -14 dBFS,
 * clamped strictly to [-9 dB, +6 dB] ([0.3548, 1.9953]).
 *
 * Memory & iOS safety invariant:
 * - Uses ONLY `buffer.copyFromChannel()` into ONE reused `Float32Array(4096)` scratch buffer.
 * - Strictly 0 calls to `getChannelData()` (prevents WebKit full-buffer shadow allocations).
 * - Returns `1.0` (0 dB) for silence or invalid buffers.
 */
export function computeAutoTrimGainFromBuffer(buffer: AudioBufferLike): number {
  const channels = Math.floor(buffer.numberOfChannels);
  const totalFrames = Math.floor(buffer.length);
  if (channels <= 0 || totalFrames <= 0) {
    return 1.0;
  }

  const windowFrames = Math.min(AUTO_TRIM_WINDOW_SAMPLES, totalFrames);
  const scratch = new Float32Array(windowFrames);
  const windowCount = totalFrames <= windowFrames ? 1 : AUTO_TRIM_WINDOWS;
  const maxOffset = Math.max(0, totalFrames - windowFrames);

  let sumSq = 0;
  let sampleCount = 0;

  for (let w = 0; w < windowCount; w++) {
    const offset =
      windowCount === 1
        ? 0
        : Math.min(maxOffset, Math.floor((w * maxOffset) / (windowCount - 1)));

    for (let ch = 0; ch < channels; ch++) {
      buffer.copyFromChannel(scratch, ch, offset);
      for (let i = 0; i < windowFrames; i++) {
        const s = scratch[i] ?? 0;
        sumSq += s * s;
      }
      sampleCount += windowFrames;
    }
  }

  if (sampleCount <= 0) {
    return 1.0;
  }

  const rms = Math.sqrt(sumSq / sampleCount);
  if (!Number.isFinite(rms) || rms <= AUTO_TRIM_SILENCE_RMS) {
    return 1.0;
  }

  const rmsDb = 20 * Math.log10(rms);
  const gainDb = clamp(AUTO_TRIM_TARGET_DBFS - rmsDb, AUTO_TRIM_MIN_DB, AUTO_TRIM_MAX_DB);
  return Math.pow(10, gainDb / 20);
}

export class DeckChannel {
  public readonly deckId: DeckId;
  public readonly capabilities: DeckCapabilities;

  private readonly ctx: DeckAudioContextLike;
  private readonly memoryManager: AudioMemoryManager;
  private readonly clock: DeckTransportClock;
  private readonly reverseScratchProvider: ReverseScratchProvider | null;
  private readonly optionalPitchProcessor: AudioNodeLike | null;

  // Strictly 17 persistent AudioNodes:
  // trimGain (1) + Lr4IsolatorNode (13) + duckGain (1) + channelFaderGain (1) + crossfadeGain (1)
  private readonly trimGain: GainNodeLike;
  private readonly isolator: Lr4IsolatorNode;
  private readonly duckGain: GainNodeLike;
  private readonly channelFaderGain: GainNodeLike;
  private readonly crossfadeGain: GainNodeLike;

  private buffer: AudioBufferLike | null = null;
  private trackId: string | null = null;
  private trimGainLinear = 1.0;
  private channelFaderLinear = 1.0;
  private crossfadeLinear = 1.0;
  private duckGainLinear = 1.0;

  private tempoRatio = 1.0;
  private pitchBendFactor = 1.0;
  private effectivePlaybackRate = 1.0;
  private quantize: QuantizeDivision = 1;
  private readonly hotCues: Array<number | null> = new Array<number | null>(HOT_CUE_SLOT_COUNT).fill(
    null
  );

  private activeVoice: ActiveVoiceRecord | null = null;
  private readonly fadingOutVoices = new Set<FadingVoiceRecord>();
  private disposed = false;

  constructor(
    deckId: DeckId,
    ctx: DeckAudioContextLike,
    memoryManager: AudioMemoryManager,
    options?: DeckChannelOptions
  ) {
    this.deckId = deckId;
    this.ctx = ctx;
    this.memoryManager = memoryManager;
    this.clock = new DeckTransportClock();
    this.reverseScratchProvider = options?.reverseScratchProvider ?? null;
    this.optionalPitchProcessor = options?.optionalPitchProcessor ?? null;

    const now = this.resolveTime();

    this.trimGain = ctx.createGain();
    initParamAtTime(this.trimGain.gain, 1.0, now);

    this.isolator = new Lr4IsolatorNode(ctx, options?.isolatorOptions);
    if (this.optionalPitchProcessor) {
      this.trimGain.connect(this.optionalPitchProcessor);
      this.isolator.connectInputFrom(this.optionalPitchProcessor);
    } else {
      this.isolator.connectInputFrom(this.trimGain);
    }

    this.duckGain = ctx.createGain();
    initParamAtTime(this.duckGain.gain, 1.0, now);
    this.isolator.getOutputNode().connect(this.duckGain);

    this.channelFaderGain = ctx.createGain();
    initParamAtTime(this.channelFaderGain.gain, 1.0, now);
    this.duckGain.connect(this.channelFaderGain);

    this.crossfadeGain = ctx.createGain();
    initParamAtTime(this.crossfadeGain.gain, 1.0, now);
    this.channelFaderGain.connect(this.crossfadeGain);

    // Strictly honest capabilities: preservesPitch is true ONLY when a real pitch processor is attached
    this.capabilities = Object.freeze({
      preservesPitch: this.optionalPitchProcessor !== null,
      supportsAudioWorklet: typeof ctx.audioWorklet !== 'undefined',
      supportsCancelAndHold: typeof this.trimGain.gain.cancelAndHoldAtTime === 'function',
      maxSampleRate: Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48_000,
    });
  }

  private resolveTime(now?: number): number {
    if (typeof now === 'number' && Number.isFinite(now)) {
      return Math.max(0, now);
    }
    return Number.isFinite(this.ctx.currentTime) ? Math.max(0, this.ctx.currentTime) : 0;
  }

  public getOutputNode(): GainNodeLike {
    return this.crossfadeGain;
  }

  public getIsolator(): Lr4IsolatorNode {
    return this.isolator;
  }

  public getClock(): DeckTransportClock {
    return this.clock;
  }

  public getTrackId(): string | null {
    return this.trackId;
  }

  public getTrimGainLinear(): number {
    return this.trimGainLinear;
  }

  public isLoaded(): boolean {
    return this.buffer !== null;
  }

  private createSourceForPosition(offsetSec: number, now: number): DeckBufferSourceNodeLike {
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    const loopOn = this.clock.isLoopEnabled();
    src.loop = loopOn;
    if (loopOn) {
      src.loopStart = this.clock.getLoopStartSec();
      src.loopEnd = this.clock.getLoopEndSec();
    }
    initParamAtTime(src.playbackRate, this.effectivePlaybackRate, now);
    // Reference offsetSec cleanly via caller's src.start(now, offsetSec)
    void offsetSec;
    return src;
  }

  private cleanupFadingVoice(record: FadingVoiceRecord): void {
    this.fadingOutVoices.delete(record);
    record.source.onended = null;
    try {
      record.source.disconnect();
    } catch {
      // ignore disconnect errors on already-stopped nodes
    }
    record.source.buffer = null;

    if (record.fadeGain) {
      try {
        record.fadeGain.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }

    this.promoteActiveVoiceIfReady();
  }

  /**
   * Once all fading-out crossfade tails have completed (`fadingOutVoices.size === 0`),
   * promotes the surviving active voice directly onto `this.trimGain` and releases its
   * ephemeral fade-in GainNode so steady-state graph stays at strictly 18 nodes/deck.
   */
  private promoteActiveVoiceIfReady(): void {
    if (this.disposed || this.fadingOutVoices.size > 0) return;
    const voice = this.activeVoice;
    if (!voice || voice.promotedToSteadyState || !voice.fadeGain) return;

    const fadeGain = voice.fadeGain;
    try {
      voice.source.disconnect();
      voice.source.connect(this.trimGain);
      fadeGain.disconnect();
      voice.fadeGain = null;
      voice.promotedToSteadyState = true;
    } catch {
      // Keep current routing intact if node state prevents rewiring
    }
  }

  private handleActiveVoiceNaturalEnd(record: ActiveVoiceRecord): void {
    if (this.activeVoice !== record) return;
    this.activeVoice = null;
    record.source.onended = null;
    try {
      record.source.disconnect();
    } catch {
      // ignore disconnect errors
    }
    record.source.buffer = null;
    if (record.fadeGain) {
      try {
        record.fadeGain.disconnect();
      } catch {
        // ignore disconnect errors
      }
      record.fadeGain = null;
    }
    this.clock.pause(this.resolveTime());
  }

  private releasePlaybackResources(): void {
    const now = this.resolveTime();

    if (this.activeVoice) {
      const voice = this.activeVoice;
      this.activeVoice = null;
      voice.source.onended = null;
      try {
        voice.source.stop(now);
      } catch {
        // ignore already-stopped sources
      }
      try {
        voice.source.disconnect();
      } catch {
        // ignore disconnect errors
      }
      voice.source.buffer = null;
      if (voice.fadeGain) {
        try {
          voice.fadeGain.disconnect();
        } catch {
          // ignore disconnect errors
        }
        voice.fadeGain = null;
      }
    }

    for (const fading of this.fadingOutVoices) {
      fading.source.onended = null;
      try {
        fading.source.stop(now);
      } catch {
        // ignore already-stopped sources
      }
      try {
        fading.source.disconnect();
      } catch {
        // ignore disconnect errors
      }
      fading.source.buffer = null;
      if (fading.fadeGain) {
        try {
          fading.fadeGain.disconnect();
        } catch {
          // ignore disconnect errors
        }
      }
    }
    this.fadingOutVoices.clear();

    this.buffer = null;
    this.trackId = null;
    this.trimGainLinear = 1.0;
    this.tempoRatio = 1.0;
    this.pitchBendFactor = 1.0;
    this.effectivePlaybackRate = 1.0;
    this.hotCues.fill(null);
    this.clock.reset(0, now);
  }

  /**
   * Loads a track strictly via `AudioMemoryManager.replaceDeckBufferSafely(...)`
   * guaranteeing atomic Release-Before-Decode so outgoing PCM is released before
   * the incoming WAV buffer is allocated.
   */
  public async loadTrack(params: LoadDeckTrackParams): Promise<boolean> {
    if (this.disposed) return false;

    const nextBuffer = await this.memoryManager.replaceDeckBufferSafely({
      deckId: this.deckId,
      releaseCurrent: () => {
        this.releasePlaybackResources();
      },
      decodeNext: params.decodeNext,
      signal: params.signal,
    });

    if (!nextBuffer || this.disposed) {
      return false;
    }

    const now = this.resolveTime();
    this.buffer = nextBuffer;
    this.trackId = params.trackId;
    this.trimGainLinear = computeAutoTrimGainFromBuffer(nextBuffer);
    scheduleSmoothKnob(this.trimGain.gain, this.trimGainLinear, now, FADER_TAU_SEC);

    this.clock.setMetadata({
      durationSec: nextBuffer.duration,
      bpm: params.bpm ?? 120,
      beatOffsetSec: params.beatOffsetSec ?? 0,
    });
    this.clock.reset(0, now);
    this.tempoRatio = 1.0;
    this.pitchBendFactor = 1.0;
    this.effectivePlaybackRate = 1.0;
    this.hotCues.fill(null);
    return true;
  }

  public unloadTrack(): void {
    this.releasePlaybackResources();
    this.memoryManager.releaseDeck(this.deckId);
  }

  public play(now?: number): boolean {
    if (this.disposed || !this.buffer) return false;
    if (this.clock.isPlaying() && this.activeVoice) return true;

    const t = this.resolveTime(now);
    const offsetSec = this.clock.getTrackTime(t);
    const src = this.createSourceForPosition(offsetSec, t);

    // Steady-state play connects AudioBufferSourceNode directly to persistent trimGain (18 nodes total)
    src.connect(this.trimGain);
    cancelParamSafely(this.trimGain.gain, t, 0);
    initParamAtTime(this.trimGain.gain, 0, t);
    scheduleCosineRamp(this.trimGain.gain, this.trimGainLinear, t, PLAY_FADE_IN_SEC, 0);

    const record: ActiveVoiceRecord = {
      source: src,
      fadeGain: null,
      promotedToSteadyState: true,
    };
    src.onended = () => {
      this.handleActiveVoiceNaturalEnd(record);
    };

    this.activeVoice = record;
    this.clock.start(t, offsetSec);
    src.start(t, offsetSec);
    return true;
  }

  public pause(now?: number): number {
    const t = this.resolveTime(now);
    const frozenSec = this.clock.pause(t);

    if (this.activeVoice) {
      const voice = this.activeVoice;
      this.activeVoice = null;

      if (voice.fadeGain) {
        scheduleCosineRamp(voice.fadeGain.gain, 0, t, PAUSE_FADE_OUT_SEC);
      } else {
        scheduleCosineRamp(this.trimGain.gain, 0, t, PAUSE_FADE_OUT_SEC, this.trimGainLinear);
      }

      const fadingRecord: FadingVoiceRecord = {
        source: voice.source,
        fadeGain: voice.fadeGain,
      };
      this.fadingOutVoices.add(fadingRecord);
      voice.source.onended = () => {
        this.cleanupFadingVoice(fadingRecord);
      };
      try {
        voice.source.stop(t + PAUSE_FADE_OUT_SEC + STOP_MARGIN_SEC);
      } catch {
        this.cleanupFadingVoice(fadingRecord);
      }
    }

    return frozenSec;
  }

  private crossfadeJumpTo(targetSec: number, now?: number): number {
    const t = this.resolveTime(now);
    const clampedTarget = this.clock.seek(targetSec, t);
    if (!this.clock.isPlaying() || !this.buffer) {
      return clampedTarget;
    }

    const prevVoice = this.activeVoice;
    const newSrc = this.createSourceForPosition(clampedTarget, t);

    if (!prevVoice) {
      newSrc.connect(this.trimGain);
      cancelParamSafely(this.trimGain.gain, t, 0);
      initParamAtTime(this.trimGain.gain, 0, t);
      scheduleCosineRamp(this.trimGain.gain, this.trimGainLinear, t, CROSSFADE_JUMP_SEC, 0);

      const directRecord: ActiveVoiceRecord = {
        source: newSrc,
        fadeGain: null,
        promotedToSteadyState: true,
      };
      newSrc.onended = () => {
        this.handleActiveVoiceNaturalEnd(directRecord);
      };
      this.activeVoice = directRecord;
      newSrc.start(t, clampedTarget);
      return clampedTarget;
    }

    // Incoming voice fades in 0 -> 1 over 6 ms Hann cosine curve
    const inFadeGain = this.ctx.createGain();
    initParamAtTime(inFadeGain.gain, 0.0, t);
    newSrc.connect(inFadeGain);
    inFadeGain.connect(this.trimGain);
    scheduleCosineRamp(inFadeGain.gain, 1.0, t, CROSSFADE_JUMP_SEC, 0.0);

    const newRecord: ActiveVoiceRecord = {
      source: newSrc,
      fadeGain: inFadeGain,
      promotedToSteadyState: false,
    };
    newSrc.onended = () => {
      this.handleActiveVoiceNaturalEnd(newRecord);
    };
    this.activeVoice = newRecord;

    // Outgoing voice fades out 1 -> 0 over 6 ms Hann cosine curve and cleans up onended
    let outFadeGain = prevVoice.fadeGain;
    if (!outFadeGain) {
      outFadeGain = this.ctx.createGain();
      initParamAtTime(outFadeGain.gain, 1.0, t);
      try {
        prevVoice.source.disconnect();
      } catch {
        // ignore disconnect errors
      }
      prevVoice.source.connect(outFadeGain);
      outFadeGain.connect(this.trimGain);
    }
    scheduleCosineRamp(outFadeGain.gain, 0.0, t, CROSSFADE_JUMP_SEC);

    const fadingRecord: FadingVoiceRecord = {
      source: prevVoice.source,
      fadeGain: outFadeGain,
    };
    this.fadingOutVoices.add(fadingRecord);
    prevVoice.source.onended = () => {
      this.cleanupFadingVoice(fadingRecord);
    };

    try {
      prevVoice.source.stop(t + CROSSFADE_JUMP_SEC + STOP_MARGIN_SEC);
    } catch {
      this.cleanupFadingVoice(fadingRecord);
    }

    newSrc.start(t, clampedTarget);
    return clampedTarget;
  }

  public seek(targetSec: number, now?: number): number {
    if (this.disposed || !this.buffer) return 0;
    return this.crossfadeJumpTo(targetSec, now);
  }

  public jumpBeats(deltaBeats: number, now?: number): number {
    if (this.disposed || !this.buffer || !Number.isFinite(deltaBeats)) return 0;
    const t = this.resolveTime(now);
    const beatSec = 60 / this.clock.getBpm();
    const targetSec = this.clock.getTrackTime(t) + deltaBeats * beatSec;
    return this.crossfadeJumpTo(targetSec, t);
  }

  public setHotCue(slot: number, timeSec?: number): number | null {
    if (this.disposed || !this.buffer || slot < 0 || slot >= HOT_CUE_SLOT_COUNT) {
      return null;
    }
    const rawSec =
      typeof timeSec === 'number' && Number.isFinite(timeSec)
        ? timeSec
        : this.clock.getTrackTime(this.resolveTime());
    const clamped = clamp(rawSec, 0, this.clock.getDurationSec());
    this.hotCues[slot] = clamped;
    return clamped;
  }

  public triggerHotCue(slot: number, now?: number): number | null {
    if (this.disposed || !this.buffer || slot < 0 || slot >= HOT_CUE_SLOT_COUNT) {
      return null;
    }
    const cueSec = this.hotCues[slot];
    if (cueSec === null || cueSec === undefined) {
      return this.setHotCue(slot);
    }
    const t = this.resolveTime(now);
    if (this.clock.isPlaying()) {
      return this.crossfadeJumpTo(cueSec, t);
    }
    this.clock.seek(cueSec, t);
    this.play(t);
    return cueSec;
  }

  public clearHotCue(slot: number): void {
    if (slot < 0 || slot >= HOT_CUE_SLOT_COUNT) return;
    this.hotCues[slot] = null;
  }

  public setLoop(startSec: number, endSec: number, now?: number): boolean {
    if (this.disposed || !this.buffer) return false;
    const t = this.resolveTime(now);
    const enabled = this.clock.setLoop(true, startSec, endSec, t);
    if (!enabled) return false;

    const loopStart = this.clock.getLoopStartSec();
    const loopEnd = this.clock.getLoopEndSec();
    if (this.activeVoice) {
      this.activeVoice.source.loop = true;
      this.activeVoice.source.loopStart = loopStart;
      this.activeVoice.source.loopEnd = loopEnd;
    }

    const current = this.clock.getTrackTime(t);
    if (this.clock.isPlaying() && (current < loopStart || current >= loopEnd)) {
      this.crossfadeJumpTo(loopStart, t);
    }
    return true;
  }

  public setAutoLoopBeats(beats: number, now?: number): boolean {
    if (this.disposed || !this.buffer || !Number.isFinite(beats) || beats <= 0) {
      return false;
    }
    const t = this.resolveTime(now);
    const startSec = this.clock.getTrackTime(t);
    const beatSec = 60 / this.clock.getBpm();
    const loopLen = beats * beatSec;
    const endSec = Math.min(this.clock.getDurationSec(), startSec + loopLen);
    return this.setLoop(startSec, endSec, t);
  }

  public exitLoop(now?: number): void {
    if (this.disposed) return;
    const t = this.resolveTime(now);
    this.clock.setLoop(false, 0, 0, t);
    if (this.activeVoice) {
      this.activeVoice.source.loop = false;
    }
    if (this.clock.isSlipActive()) {
      const slipTarget = this.clock.releaseSlip(t);
      if (this.clock.isPlaying()) {
        this.crossfadeJumpTo(slipTarget, t);
      } else {
        this.clock.seek(slipTarget, t);
      }
    }
  }

  private applyEffectivePlaybackRate(now: number): number {
    const rawRate = this.tempoRatio * this.pitchBendFactor;
    const clampedRate = this.clock.setPlaybackRate(rawRate, now);
    this.effectivePlaybackRate = clampedRate;
    if (this.activeVoice) {
      scheduleSmoothKnob(this.activeVoice.source.playbackRate, clampedRate, now, TEMPO_TAU_SEC);
    }
    return clampedRate;
  }

  public setTempoRatio(ratio: number, now?: number): number {
    if (this.disposed) return this.tempoRatio;
    const t = this.resolveTime(now);
    this.tempoRatio = clamp(ratio, MIN_TEMPO_RATIO, MAX_TEMPO_RATIO);
    if (this.clock.isSlipActive()) {
      this.clock.setSlipRate(this.tempoRatio, t);
    }
    return this.applyEffectivePlaybackRate(t);
  }

  public applyPitchBend(bendFactor: number, now?: number): number {
    if (this.disposed) return this.effectivePlaybackRate;
    const t = this.resolveTime(now);
    this.pitchBendFactor = clamp(bendFactor, 0.5, 1.5);
    return this.applyEffectivePlaybackRate(t);
  }

  /**
   * Handles forward or reverse platter scratch velocity safely:
   * - Positive velocity updates `playbackRate` smoothly via `scheduleSmoothKnob`.
   * - Negative velocity delegates to optional `ReverseScratchProvider` when present,
   *   or safely clamps to minimum non-negative rate without throwing `RangeError` or
   *   duplicating the track AudioBuffer in RAM.
   */
  public setScratchVelocity(velocity: number, now?: number): void {
    if (this.disposed || !this.buffer) return;
    const t = this.resolveTime(now);
    const safeVel = Number.isFinite(velocity) ? velocity : 0;

    if (safeVel < -MIN_CLOCK_PLAYBACK_RATE) {
      if (this.reverseScratchProvider) {
        const currentSec = this.clock.getTrackTime(t);
        const revSrc = this.reverseScratchProvider.createReverseSource(
          this.ctx,
          this.buffer,
          currentSec,
          safeVel
        );
        if (revSrc) {
          revSrc.connect(this.trimGain);
          revSrc.start(t, 0);
          return;
        }
      }
      // Graceful non-throwing clamp when no reverse scratch provider is attached
      const clampedMin = this.clock.setPlaybackRate(MIN_CLOCK_PLAYBACK_RATE, t);
      this.effectivePlaybackRate = clampedMin;
      if (this.activeVoice) {
        scheduleSmoothKnob(this.activeVoice.source.playbackRate, clampedMin, t, TEMPO_TAU_SEC);
      }
      return;
    }

    const clampedPos = clamp(
      Math.max(MIN_CLOCK_PLAYBACK_RATE, safeVel),
      MIN_CLOCK_PLAYBACK_RATE,
      MAX_CLOCK_PLAYBACK_RATE
    );
    const applied = this.clock.setPlaybackRate(clampedPos, t);
    this.effectivePlaybackRate = applied;
    if (this.activeVoice) {
      scheduleSmoothKnob(this.activeVoice.source.playbackRate, applied, t, TEMPO_TAU_SEC);
    }
  }

  public setSlipMode(enabled: boolean, now?: number): void {
    if (this.disposed) return;
    const t = this.resolveTime(now);
    if (enabled) {
      this.clock.engageSlip(t, this.tempoRatio);
      return;
    }
    if (this.clock.isSlipActive()) {
      const target = this.clock.releaseSlip(t);
      if (this.clock.isPlaying()) {
        this.crossfadeJumpTo(target, t);
      } else {
        this.clock.seek(target, t);
      }
    }
  }

  public setChannelFader(gain01: number, now?: number): void {
    if (this.disposed) return;
    const t = this.resolveTime(now);
    this.channelFaderLinear = clamp(gain01, 0, 1);
    scheduleSmoothKnob(this.channelFaderGain.gain, this.channelFaderLinear, t, FADER_TAU_SEC);
  }

  public setCrossfadeGain(gain01: number, now?: number, tauSec = CROSSFADER_TAU_SEC): void {
    if (this.disposed) return;
    const t = this.resolveTime(now);
    this.crossfadeLinear = clamp(gain01, 0, 1);
    scheduleSmoothKnob(this.crossfadeGain.gain, this.crossfadeLinear, t, tauSec);
  }

  public setDuckGain(gain01: number, now?: number, tauSec = FADER_TAU_SEC): void {
    if (this.disposed) return;
    const t = this.resolveTime(now);
    this.duckGainLinear = clamp(gain01, 0, 1);
    scheduleSmoothKnob(this.duckGain.gain, this.duckGainLinear, t, tauSec);
  }

  public setQuantize(division: QuantizeDivision): void {
    this.quantize = division;
  }

  public getActiveNodeCount(): DeckNodeCountAudit {
    const persistent = this.disposed ? 0 : this.isolator.getNodeCount() + 4;
    const activeSources = this.activeVoice ? 1 : 0;
    const ephemeralSources = this.fadingOutVoices.size;
    let ephemeralGains = this.activeVoice && this.activeVoice.fadeGain ? 1 : 0;
    for (const fading of this.fadingOutVoices) {
      if (fading.fadeGain) ephemeralGains += 1;
    }
    return {
      persistent,
      activeSources,
      ephemeralSources,
      ephemeralGains,
      total: persistent + activeSources + ephemeralSources + ephemeralGains,
    };
  }

  public getTransportState(now?: number): DeckTransportState {
    const t = this.resolveTime(now);
    const isoState = this.isolator.getState();
    const eqGainsDb: Record<EqBand, number> = {
      low: linearToDbClamped(isoState.linearGains.low),
      mid: linearToDbClamped(isoState.linearGains.mid),
      high: linearToDbClamped(isoState.linearGains.high),
    };
    return {
      deckId: this.deckId,
      trackId: this.trackId,
      isLoaded: this.buffer !== null,
      isPlaying: this.clock.isPlaying(),
      currentTimeSec: this.clock.getTrackTime(t),
      durationSec: this.clock.getDurationSec(),
      bpm: this.clock.getBpm(),
      effectiveBpm: this.clock.getEffectiveBpm(),
      beatPhase: this.clock.getBeatPhase(t),
      playbackRate: this.effectivePlaybackRate,
      pitchPercent: (this.tempoRatio - 1) * 100,
      eqMode: isoState.mode,
      eqGainsDb,
      eqKills: { ...isoState.kills },
      channelGain: this.channelFaderLinear,
      trimGainLinear: this.trimGainLinear,
      quantize: this.quantize,
      loopActive: this.clock.isLoopEnabled(),
      loopStartSec: this.clock.getLoopStartSec(),
      loopEndSec: this.clock.getLoopEndSec(),
      slipActive: this.clock.isSlipActive(),
      hotCues: [...this.hotCues],
      capabilities: this.capabilities,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releasePlaybackResources();
    this.memoryManager.releaseDeck(this.deckId);
    this.isolator.dispose();

    const persistentGains: GainNodeLike[] = [
      this.trimGain,
      this.duckGain,
      this.channelFaderGain,
      this.crossfadeGain,
    ];
    for (let i = 0; i < persistentGains.length; i++) {
      const node = persistentGains[i];
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
  }
}

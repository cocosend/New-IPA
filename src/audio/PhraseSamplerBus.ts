/**
 * ARTSS DJ CREATOR — Protected 110 Hz HPF Phrase Sampler Bus & Auto-Ducking (Step 7 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `/ui/`, `/platform/`, `@capacitor/*`,
 * strictly 0 direct `.value =` mutations on live `AudioParam` instances,
 * strictly 3 persistent AudioNodes across the entire application.
 *
 * Exact Persistent Signal Chain (3 AudioNodes):
 *   [Ephemeral Voices: AudioBufferSourceNode -> voiceGain (up to 4 voices)]
 *     -> (when subProtectEnabled === true): hpfStage1 (2nd-order 110 Hz Butterworth HPF)
 *        -> hpfStage2 (2nd-order 110 Hz Butterworth HPF, total 24 dB/oct cascade)
 *        -> phraseBusGain (GainNode)
 *     -> (when subProtectEnabled === false): directly into phraseBusGain
 *     -> MasterSoftClipper.getInputNode()
 *
 * Features:
 * - Zero-Copy playback directly over an active Deck `AudioBuffer` (0 extra RAM bytes).
 * - Pinned playback over bounded `AudioMemoryManager` pinned slices (survives deck unload).
 * - Tempo matching (`[0.75, 1.35]` clamp), mono choke groups, oldest-voice stealing (`MAX_PHRASE_VOICES = 4`),
 *   5 ms fade-in / 8 ms Hann cosine fade-out, and ref-counted rhythmic Auto-Ducking.
 */

import { ARCHITECTURE_LIMITS, type DeckId } from '../contracts';
import type { AudioBufferLike, AudioMemoryManager } from './AudioMemoryManager';
import type { DeckAudioContextLike, DeckBufferSourceNodeLike } from './DeckChannel';
import {
  DEFAULT_SMOOTH_KNOB_TAU_SEC,
  scheduleCosineRamp,
  scheduleSmoothKnob,
  type AudioParamLike,
} from './dsp/ClickFreeParam';
import {
  BUTTERWORTH_Q_DB,
  assertBiboStable,
  computeButterworth2HP,
  quantizeBiquadToFloat32,
  type BiquadCoefficients,
} from './dsp/Lr4Coefficients';
import type {
  AudioNodeLike,
  BiquadFilterNodeLike,
  GainNodeLike,
  Lr4FilterBackend,
} from './dsp/Lr4IsolatorNode';

export const MAX_PHRASE_VOICES = 4;
export const PERSISTENT_PHRASE_BUS_NODES = 3;
export const MIN_PHRASE_TEMPO_RATE = 0.75;
export const MAX_PHRASE_TEMPO_RATE = 1.35;
export const DEFAULT_DUCKING_DEPTH_DB = -4.5;
export const MIN_DUCKING_DEPTH_DB = -12.0;
export const MAX_DUCKING_DEPTH_DB = 0.0;

const VOICE_FADE_IN_SEC = 0.005;
const VOICE_FADE_OUT_SEC = 0.008;
const VOICE_STOP_TAIL_MARGIN_SEC = 0.002;
const MIN_SLICE_DURATION_SEC = 0.02;
const DUCK_ATTACK_TAU_SEC = 0.01;
const DUCK_RELEASE_TAU_SEC = 0.026; // ~80 ms smooth 3*tau recovery

/**
 * Minimal duckable deck interface — directly satisfied by `DeckChannel` without circular imports.
 */
export interface DuckTarget {
  readonly deckId: DeckId;
  setDuckGain(gain: number, atCtxTime?: number, rampDurationOrTauSec?: number): void;
}

export type PhraseAudioSource =
  | {
      readonly kind: 'zero_copy';
      readonly buffer: AudioBufferLike;
      readonly sliceStartSec: number;
      readonly sliceEndSec: number;
    }
  | {
      readonly kind: 'pinned';
      readonly pinnedId: string;
    };

export interface TriggerPhraseRequest {
  readonly source: PhraseAudioSource;
  readonly scheduledCtxTime: number;
  readonly slipOffsetSec?: number;
  readonly originalBpm?: number;
  readonly targetMasterBpm?: number;
  readonly chokeGroup?: string;
  readonly loop?: boolean;
  readonly gain?: number;
  readonly duckTargets?: readonly DuckTarget[];
  readonly onEnded?: () => void;
}

export interface PhraseVoiceHandle {
  readonly voiceId: number;
  readonly chokeGroup: string;
  readonly scheduledCtxTime: number;
  readonly playbackRate: number;
  readonly startOffsetSec: number;
  readonly durationSec: number;
  readonly loop: boolean;
  stop(atCtxTime?: number): void;
}

export interface PhraseSamplerBusOptions {
  readonly hpfHz?: number;
  readonly initialSubProtectEnabled?: boolean;
  readonly initialDuckingDepthDb?: number;
  readonly initialBusGain?: number;
  readonly preferBiquadFallback?: boolean;
}

export interface PhraseBusNodeCountAudit {
  readonly persistent: number;
  readonly activeVoices: number;
  readonly ephemeral: number;
  readonly total: number;
}

interface PhraseVoiceRecord {
  readonly voiceId: number;
  readonly createdOrder: number;
  readonly chokeGroup: string;
  readonly scheduledCtxTime: number;
  readonly source: DeckBufferSourceNodeLike;
  readonly voiceGain: GainNodeLike;
  readonly duckDeckIds: readonly DeckId[];
  readonly onEnded?: () => void;
  cleanedUp: boolean;
}

interface DuckLedgerEntry {
  target: DuckTarget;
  activeCount: number;
}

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

export class PhraseSamplerBus {
  private readonly ctx: DeckAudioContextLike;
  private readonly memoryManager: AudioMemoryManager;
  private readonly hpfHz: number;
  private readonly backend: Lr4FilterBackend;

  // Strictly 3 persistent AudioNodes
  private readonly hpfStage1: AudioNodeLike;
  private readonly hpfStage2: AudioNodeLike;
  private readonly phraseBusGain: GainNodeLike;

  private subProtectEnabled: boolean;
  private duckingDepthDb: number;
  private busGainLinear: number;

  private nextVoiceId = 1;
  private voiceOrderSeq = 1;
  private readonly activeVoices = new Map<number, PhraseVoiceRecord>();
  private readonly stoppingVoices = new Set<PhraseVoiceRecord>();
  private readonly duckLedger = new Map<DeckId, DuckLedgerEntry>();
  private disposed = false;

  constructor(
    ctx: DeckAudioContextLike,
    memoryManager: AudioMemoryManager,
    options?: PhraseSamplerBusOptions
  ) {
    this.ctx = ctx;
    this.memoryManager = memoryManager;
    this.hpfHz = options?.hpfHz ?? ARCHITECTURE_LIMITS.PHRASE_HPF_HZ;
    if (!Number.isFinite(this.hpfHz) || this.hpfHz <= 0 || this.hpfHz >= ctx.sampleRate * 0.5) {
      throw new RangeError(
        `Invalid phrase HPF cutoff (${this.hpfHz} Hz) for sampleRate ${ctx.sampleRate} Hz`
      );
    }

    this.subProtectEnabled = options?.initialSubProtectEnabled ?? true;
    this.duckingDepthDb = clamp(
      options?.initialDuckingDepthDb ?? DEFAULT_DUCKING_DEPTH_DB,
      MIN_DUCKING_DEPTH_DB,
      MAX_DUCKING_DEPTH_DB
    );
    this.busGainLinear = clamp(options?.initialBusGain ?? 1.0, 0, 2.0);

    const canUseIir =
      !options?.preferBiquadFallback && typeof ctx.createIIRFilter === 'function';
    this.backend = canUseIir ? 'iir' : 'biquad_fallback';

    const now = this.resolveTime();

    const makeIirHpf = (sec: BiquadCoefficients): AudioNodeLike => {
      assertBiboStable(sec.a);
      assertBiboStable(quantizeBiquadToFloat32(sec).a);
      if (typeof ctx.createIIRFilter !== 'function') {
        throw new Error('createIIRFilter is unavailable');
      }
      return ctx.createIIRFilter(sec.b, sec.a);
    };

    const makeBiquadHpf = (): BiquadFilterNodeLike => {
      const f = ctx.createBiquadFilter();
      f.type = 'highpass';
      initParamAtTime(f.frequency, this.hpfHz, now);
      // Calibrated Butterworth -3 dB Q in dB (-3.010299956639812 dB)
      initParamAtTime(f.Q, BUTTERWORTH_Q_DB, now);
      return f;
    };

    if (this.backend === 'iir') {
      const hp2 = computeButterworth2HP(this.hpfHz, ctx.sampleRate);
      this.hpfStage1 = makeIirHpf(hp2);
      this.hpfStage2 = makeIirHpf(hp2);
    } else {
      this.hpfStage1 = makeBiquadHpf();
      this.hpfStage2 = makeBiquadHpf();
    }

    this.phraseBusGain = ctx.createGain();
    initParamAtTime(this.phraseBusGain.gain, this.busGainLinear, now);

    // Wire exact 3-node persistent chain: hpfStage1 -> hpfStage2 -> phraseBusGain
    this.hpfStage1.connect(this.hpfStage2);
    this.hpfStage2.connect(this.phraseBusGain);
  }

  private resolveTime(atCtxTime?: number): number {
    if (typeof atCtxTime === 'number' && Number.isFinite(atCtxTime)) {
      return Math.max(0, atCtxTime);
    }
    return Number.isFinite(this.ctx.currentTime) ? Math.max(0, this.ctx.currentTime) : 0;
  }

  private getDuckGainLinear(): number {
    if (this.duckingDepthDb >= 0) return 1.0;
    return Math.pow(10, this.duckingDepthDb / 20);
  }

  public connectToMaster(masterInputNode: AudioNodeLike): void {
    if (this.disposed) return;
    this.phraseBusGain.connect(masterInputNode);
  }

  public getOutputNode(): GainNodeLike {
    return this.phraseBusGain;
  }

  public setBusGain(gain: number, atCtxTime?: number): void {
    if (this.disposed) return;
    this.busGainLinear = clamp(gain, 0, 2.0);
    const t = this.resolveTime(atCtxTime);
    scheduleSmoothKnob(this.phraseBusGain.gain, this.busGainLinear, t, DEFAULT_SMOOTH_KNOB_TAU_SEC);
  }

  public setSubProtectEnabled(enabled: boolean): void {
    this.subProtectEnabled = Boolean(enabled);
  }

  public getSubProtectEnabled(): boolean {
    return this.subProtectEnabled;
  }

  public setDuckingDepthDb(depthDb: number, atCtxTime?: number): void {
    if (this.disposed) return;
    const clamped = clamp(depthDb, MIN_DUCKING_DEPTH_DB, MAX_DUCKING_DEPTH_DB);
    this.duckingDepthDb = clamped;
    const targetLinear = this.getDuckGainLinear();
    const t = this.resolveTime(atCtxTime);
    for (const entry of this.duckLedger.values()) {
      if (entry.activeCount > 0) {
        entry.target.setDuckGain(targetLinear, t, DUCK_ATTACK_TAU_SEC);
      }
    }
  }

  public getDuckingDepthDb(): number {
    return this.duckingDepthDb;
  }

  public getFilterBackend(): Lr4FilterBackend {
    return this.backend;
  }

  public getActiveVoiceCount(): number {
    return this.activeVoices.size;
  }

  public getNodeCount(): PhraseBusNodeCountAudit {
    const persistent = this.disposed ? 0 : PERSISTENT_PHRASE_BUS_NODES;
    const activeVoices = this.activeVoices.size;
    // Each live or stopping voice holds 2 ephemeral nodes: AudioBufferSourceNode + voiceGain
    const ephemeral = (activeVoices + this.stoppingVoices.size) * 2;
    return {
      persistent,
      activeVoices,
      ephemeral,
      total: persistent + ephemeral,
    };
  }

  private acquireDucking(
    targets: readonly DuckTarget[] | undefined,
    atCtxTime: number
  ): readonly DeckId[] {
    if (!targets || targets.length === 0) return [];
    const acquiredIds: DeckId[] = [];
    const seen = new Set<DeckId>();
    const duckLinear = this.getDuckGainLinear();

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      if (!target || seen.has(target.deckId)) continue;
      seen.add(target.deckId);
      acquiredIds.push(target.deckId);

      const existing = this.duckLedger.get(target.deckId);
      if (existing) {
        const prev = existing.activeCount;
        existing.target = target;
        existing.activeCount += 1;
        if (prev === 0 && this.duckingDepthDb < 0) {
          target.setDuckGain(duckLinear, atCtxTime, DUCK_ATTACK_TAU_SEC);
        }
      } else {
        this.duckLedger.set(target.deckId, { target, activeCount: 1 });
        if (this.duckingDepthDb < 0) {
          target.setDuckGain(duckLinear, atCtxTime, DUCK_ATTACK_TAU_SEC);
        }
      }
    }
    return acquiredIds;
  }

  private releaseDucking(deckIds: readonly DeckId[], atCtxTime: number): void {
    for (let i = 0; i < deckIds.length; i++) {
      const deckId = deckIds[i];
      if (!deckId) continue;
      const entry = this.duckLedger.get(deckId);
      if (!entry) continue;
      entry.activeCount = Math.max(0, entry.activeCount - 1);
      if (entry.activeCount === 0) {
        entry.target.setDuckGain(1.0, atCtxTime, DUCK_RELEASE_TAU_SEC);
        this.duckLedger.delete(deckId);
      }
    }
  }

  private cleanupVoice(record: PhraseVoiceRecord, atCtxTime?: number): void {
    if (record.cleanedUp) return;
    record.cleanedUp = true;

    this.activeVoices.delete(record.voiceId);
    this.stoppingVoices.delete(record);

    record.source.onended = null;
    try {
      record.source.disconnect();
    } catch {
      // ignore disconnect errors
    }
    record.source.buffer = null;

    try {
      record.voiceGain.disconnect();
    } catch {
      // ignore disconnect errors
    }

    const releaseTime = this.resolveTime(atCtxTime);
    this.releaseDucking(record.duckDeckIds, releaseTime);
    record.onEnded?.();
  }

  private stealOldestVoiceIfFull(atCtxTime: number): void {
    while (this.activeVoices.size >= MAX_PHRASE_VOICES) {
      let oldest: PhraseVoiceRecord | null = null;
      for (const candidate of this.activeVoices.values()) {
        if (!oldest || candidate.createdOrder < oldest.createdOrder) {
          oldest = candidate;
        }
      }
      if (!oldest) break;
      this.stopVoice(oldest.voiceId, atCtxTime);
    }
  }

  public triggerPhrase(request: TriggerPhraseRequest): PhraseVoiceHandle | null {
    if (this.disposed) return null;

    const scheduledCtxTime = this.resolveTime(request.scheduledCtxTime);
    const slipOffsetSec =
      typeof request.slipOffsetSec === 'number' && Number.isFinite(request.slipOffsetSec)
        ? Math.max(0, request.slipOffsetSec)
        : 0;
    const loop = Boolean(request.loop);
    const targetVoiceGain = clamp(request.gain ?? 1.0, 0, 2.0);
    const chokeGroup = request.chokeGroup ?? '';

    let buffer: AudioBufferLike | null = null;
    let sliceStartSec = 0;
    let sliceEndSec = 0;

    if (request.source.kind === 'zero_copy') {
      buffer = request.source.buffer;
      const dur = Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : 0;
      if (dur <= 0) return null;
      sliceStartSec = clamp(request.source.sliceStartSec, 0, dur);
      sliceEndSec = clamp(request.source.sliceEndSec, sliceStartSec, dur);
    } else {
      buffer = this.memoryManager.getPinnedBuffer(request.source.pinnedId);
      if (!buffer) return null;
      const dur = Number.isFinite(buffer.duration) && buffer.duration > 0 ? buffer.duration : 0;
      if (dur <= 0) return null;
      sliceStartSec = 0;
      sliceEndSec = dur;
    }

    const bufDuration = buffer.duration;
    const startOffsetSec = clamp(
      sliceStartSec + slipOffsetSec,
      0,
      Math.max(0, bufDuration - 0.001)
    );
    const durationSec = Math.max(MIN_SLICE_DURATION_SEC, sliceEndSec - startOffsetSec);

    const origBpm = request.originalBpm;
    const targetBpm = request.targetMasterBpm;
    const playbackRate =
      typeof origBpm === 'number' &&
      Number.isFinite(origBpm) &&
      origBpm > 0 &&
      typeof targetBpm === 'number' &&
      Number.isFinite(targetBpm) &&
      targetBpm > 0
        ? clamp(targetBpm / origBpm, MIN_PHRASE_TEMPO_RATE, MAX_PHRASE_TEMPO_RATE)
        : 1.0;

    // 1. Enforce mono choke group before checking global polyphony limit
    if (chokeGroup.length > 0) {
      this.stopChokeGroup(chokeGroup, scheduledCtxTime);
    }

    // 2. Enforce global MAX_PHRASE_VOICES = 4 via oldest-voice stealing
    this.stealOldestVoiceIfFull(scheduledCtxTime);

    // 3. Build ephemeral voice chain: AudioBufferSourceNode -> voiceGain -> (hpfStage1 | phraseBusGain)
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    initParamAtTime(source.playbackRate, playbackRate, scheduledCtxTime);

    if (loop) {
      source.loop = true;
      source.loopStart = sliceStartSec;
      source.loopEnd = Math.max(sliceStartSec + MIN_SLICE_DURATION_SEC, sliceEndSec);
    } else {
      source.loop = false;
    }

    const voiceGain = this.ctx.createGain();
    initParamAtTime(voiceGain.gain, 0, Math.max(0, scheduledCtxTime - 0.001));
    scheduleCosineRamp(voiceGain.gain, targetVoiceGain, scheduledCtxTime, VOICE_FADE_IN_SEC, 0);

    const destinationNode: AudioNodeLike = this.subProtectEnabled
      ? this.hpfStage1
      : this.phraseBusGain;
    source.connect(voiceGain);
    voiceGain.connect(destinationNode);

    const duckDeckIds = this.acquireDucking(request.duckTargets, scheduledCtxTime);

    const voiceId = this.nextVoiceId++;
    const record: PhraseVoiceRecord = {
      voiceId,
      createdOrder: this.voiceOrderSeq++,
      chokeGroup,
      scheduledCtxTime,
      source,
      voiceGain,
      duckDeckIds,
      onEnded: request.onEnded,
      cleanedUp: false,
    };

    source.onended = () => {
      this.cleanupVoice(record);
    };

    this.activeVoices.set(voiceId, record);

    if (loop) {
      source.start(scheduledCtxTime, startOffsetSec);
    } else {
      const playRealSec = durationSec / playbackRate;
      const naturalEndCtxTime = scheduledCtxTime + playRealSec;
      const fadeOutSec = Math.min(VOICE_FADE_OUT_SEC, Math.max(0.002, playRealSec * 0.4));
      const fadeOutStart = Math.max(
        scheduledCtxTime + VOICE_FADE_IN_SEC,
        naturalEndCtxTime - fadeOutSec
      );
      scheduleCosineRamp(voiceGain.gain, 0, fadeOutStart, fadeOutSec, targetVoiceGain);
      source.start(scheduledCtxTime, startOffsetSec);
      source.stop(naturalEndCtxTime + VOICE_STOP_TAIL_MARGIN_SEC);
    }

    return {
      voiceId,
      chokeGroup,
      scheduledCtxTime,
      playbackRate,
      startOffsetSec,
      durationSec,
      loop,
      stop: (atCtxTime?: number): void => {
        this.stopVoice(voiceId, atCtxTime);
      },
    };
  }

  public stopVoice(voiceId: number, atCtxTime?: number): boolean {
    const record = this.activeVoices.get(voiceId);
    if (!record || record.cleanedUp) return false;

    const stopAt = this.resolveTime(atCtxTime);
    this.activeVoices.delete(voiceId);

    // Future-scheduled voice cancelled before sounding -> clean up immediately (0 audio bleed)
    if (record.scheduledCtxTime > stopAt) {
      record.source.onended = null;
      try {
        record.source.stop(stopAt);
      } catch {
        // ignore stop errors on unstarted future source
      }
      this.cleanupVoice(record, stopAt);
      return true;
    }

    // Active sounding voice -> 8 ms Hann half-cosine fade-out + deferred cleanup onended
    this.stoppingVoices.add(record);
    scheduleCosineRamp(record.voiceGain.gain, 0, stopAt, VOICE_FADE_OUT_SEC);
    try {
      record.source.stop(stopAt + VOICE_FADE_OUT_SEC + VOICE_STOP_TAIL_MARGIN_SEC);
    } catch {
      this.cleanupVoice(record, stopAt);
    }
    return true;
  }

  public stopChokeGroup(chokeGroup: string, atCtxTime?: number): number {
    if (!chokeGroup) return 0;
    const stopAt = this.resolveTime(atCtxTime);
    const matchingIds: number[] = [];
    for (const record of this.activeVoices.values()) {
      if (record.chokeGroup === chokeGroup) {
        matchingIds.push(record.voiceId);
      }
    }
    for (let i = 0; i < matchingIds.length; i++) {
      const id = matchingIds[i];
      if (id !== undefined) {
        this.stopVoice(id, stopAt);
      }
    }
    return matchingIds.length;
  }

  public stopAll(atCtxTime?: number): void {
    const stopAt = this.resolveTime(atCtxTime);
    const allIds = Array.from(this.activeVoices.keys());
    for (let i = 0; i < allIds.length; i++) {
      const id = allIds[i];
      if (id !== undefined) {
        this.stopVoice(id, stopAt);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const now = this.resolveTime();

    const liveRecords = [
      ...Array.from(this.activeVoices.values()),
      ...Array.from(this.stoppingVoices.values()),
    ];
    for (let i = 0; i < liveRecords.length; i++) {
      const rec = liveRecords[i];
      if (!rec) continue;
      rec.source.onended = null;
      try {
        rec.source.stop(now);
      } catch {
        // ignore already-stopped sources
      }
      this.cleanupVoice(rec, now);
    }
    this.activeVoices.clear();
    this.stoppingVoices.clear();
    this.duckLedger.clear();

    const persistent: AudioNodeLike[] = [this.hpfStage1, this.hpfStage2, this.phraseBusGain];
    for (let i = 0; i < persistent.length; i++) {
      const node = persistent[i];
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        // ignore disconnect error
      }
    }
  }
}

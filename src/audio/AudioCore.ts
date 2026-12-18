/**
 * ARTSS DJ CREATOR — Layer 1 AudioCore (Strictly Zero DOM / Zero UI References)
 *
 * Owns:
 * - AudioContext lifecycle (lazy init, resume/unlock, interruption recovery)
 * - LookaheadScheduler (22ms Worker heartbeat, 115ms AudioContext.currentTime horizon)
 * - MasterBusChain (28Hz DC HPF -> Soft Bus Compressor -> -0.5 dBFS Lookahead Limiter -> Analyser)
 * - FxSendRack (Tempo-Synced Dub Delay, Reverb Wash, lazy performance FX, lookahead Gate)
 * - DeckAudioChannel A & B (Isolator EQ, Bipolar Color Filter, Fader, Equal-Power Crossfader)
 * - WavBufferPool (LRU memory manager: max 3 WAV AudioBuffers in RAM)
 * - TelemetryBuffer (zero-alloc Float32Array updated on scheduler clock)
 */

import type { ActiveFxName, CrossfaderCurve, DeckId, MasterSoundProfile, DeckStemsState } from '../types';
import { TelemetryBuffer, TelemetrySlot, type ReadonlyTelemetryView } from '../core/telemetry';
import { crossfaderGains } from './audioQualityDsp';
import { DeckAudioChannel, type DeckMeterSnapshot } from './DeckAudioChannel';
import { FxSendRack } from './FxSendRack';
import {
  LookaheadScheduler,
  type LookaheadListener,
  type LookaheadWindow,
  type SchedulerStats,
} from './LookaheadScheduler';
import {
  MasterBusChain,
  encodeInterleavedInt16ToWavBlob,
  type MasterMeteringTelemetry,
} from './MasterBusChain';
import { WavBufferPool, type WavPoolStats } from './WavBufferPool';

type WebkitAudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): WebkitAudioContextCtor {
  const g = globalThis as unknown as {
    AudioContext?: WebkitAudioContextCtor;
    webkitAudioContext?: WebkitAudioContextCtor;
  };
  const ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!ctor) {
    throw new Error('Web Audio API is unavailable in this environment');
  }
  return ctor;
}

function detectMobileMemoryConstrained(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
  const isMobile = isIos || /Android|Mobile/i.test(ua);
  const devMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return isMobile || (typeof devMem === 'number' && devMem <= 4);
}

export interface CoreMeteringSnapshot {
  deckA: DeckMeterSnapshot | null;
  deckB: DeckMeterSnapshot | null;
  master: MasterMeteringTelemetry | null;
  masterVuL: number;
  masterVuR: number;
  masterPeakHoldL: number;
  masterPeakHoldR: number;
  masterCompGrDb: number;
  masterClip: boolean;
}

export interface AudioCoreDiagnostics {
  readonly audioContextState: string;
  readonly sampleRate: number;
  readonly scheduler: SchedulerStats;
  readonly wavPool: WavPoolStats;
}

export class AudioCore {
  public readonly telemetry = new TelemetryBuffer();
  public readonly wavPool: WavBufferPool;
  public readonly scheduler: LookaheadScheduler;

  private ctx: AudioContext | null = null;
  private initPromise: Promise<AudioContext> | null = null;
  private masterBus: MasterBusChain | null = null;
  private fxRack: FxSendRack | null = null;
  private readonly decks: Record<DeckId, DeckAudioChannel | null> = { A: null, B: null };
  private readonly contextRecoveryListeners = new Set<(fromState: string) => void>();
  private lastKnownCtxState = 'uninitialized';

  private crossfaderPos = 0.5;
  private crossfaderCurve: CrossfaderCurve = 'blend';
  private crossfaderAutomationEpoch = 0;
  private crossfaderUserOwned = false;
  private masterProfile: MasterSoundProfile = 'punch';

  private masterVuL = 0;
  private masterVuR = 0;
  private masterPeakHoldL = 0;
  private masterPeakHoldR = 0;
  private masterCompGrSmooth = 0;
  private masterLimGrSmooth = 0;
  private clipHoldSec = 0;

  private iosSilentBuffer: AudioBuffer | null = null;
  private iosAudioUnlocked = false;

  // Reusable zero-allocation metering result struct mutated in place every 22ms tick
  private readonly meteringScratch: CoreMeteringSnapshot = {
    deckA: null,
    deckB: null,
    master: null,
    masterVuL: 0,
    masterVuR: 0,
    masterPeakHoldL: 0,
    masterPeakHoldR: 0,
    masterCompGrDb: 0,
    masterClip: false,
  };

  constructor() {
    // On mobile WebKit / iOS Safari, cap strictly to 2 buffers (Deck A + Deck B, 0 unpinned reserve)
    // so an extra 80 MB decoded WAV never pushes the tab into Jetsam OOM reload.
    const isConstrained = detectMobileMemoryConstrained();
    this.wavPool = new WavBufferPool(
      isConstrained ? 2 : 3,
      (isConstrained ? 175 : 280) * 1024 * 1024
    );
    this.scheduler = new LookaheadScheduler(() => this.ctx);
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public getCurrentAudioTime(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  public getSampleRate(): number {
    return this.ctx ? this.ctx.sampleRate : 44100;
  }

  public getTelemetryView(): ReadonlyTelemetryView {
    return this.telemetry.getReadOnlyView();
  }

  public getDeckChannel(id: DeckId): DeckAudioChannel | null {
    return this.decks[id];
  }

  public getFxRack(): FxSendRack | null {
    return this.fxRack;
  }

  public getMasterBus(): MasterBusChain | null {
    return this.masterBus;
  }

  public onLookahead(listener: LookaheadListener): () => void {
    return this.scheduler.addListener(listener);
  }

  public onContextRecovery(listener: (fromState: string) => void): () => void {
    this.contextRecoveryListeners.add(listener);
    return () => {
      this.contextRecoveryListeners.delete(listener);
    };
  }

  public getAudioContextState(): string {
    return this.ctx ? (this.ctx.state as string) : 'uninitialized';
  }

  public cancelAllDeckScheduledAutomation(atTime?: number): void {
    this.decks.A?.cancelScheduledAutomation(atTime);
    this.decks.B?.cancelScheduledAutomation(atTime);
  }

  public getDiagnostics(): AudioCoreDiagnostics {
    return {
      audioContextState: this.getAudioContextState(),
      sampleRate: this.getSampleRate(),
      scheduler: this.scheduler.getStats(),
      wavPool: this.wavPool.getStats(),
    };
  }

  /**
   * Initializes the isolated Web Audio graph and starts the LookaheadScheduler.
   * Safe to call multiple times concurrently.
   */
  public async init(): Promise<AudioContext> {
    if (this.ctx) {
      await this.resumeIfSuspended();
      return this.ctx;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      const Ctor = getAudioContextCtor();
      const ctx = new Ctor({ latencyHint: 'interactive' });
      this.ctx = ctx;
      this.lastKnownCtxState = ctx.state as string;

      // Recover cleanly from iOS Safari 'interrupted' / 'suspended' states (calls, Siri, Control Center, lock)
      ctx.onstatechange = () => {
        const st = ctx.state as string;
        const prev = this.lastKnownCtxState;
        this.lastKnownCtxState = st;
        this.telemetry.set(TelemetrySlot.AudioContextRunning, st === 'running' ? 1 : 0);

        if (st === 'interrupted' || st === 'suspended') {
          this.iosAudioUnlocked = false;
        } else if (st === 'running' && (prev === 'interrupted' || prev === 'suspended')) {
          this.scheduler.resetClockAnchor();
          this.cancelAllDeckScheduledAutomation(ctx.currentTime);
          this.fireSilentIosUnlockKick(ctx);
          for (const listener of this.contextRecoveryListeners) {
            try {
              listener(prev);
            } catch {
              // Never allow listener errors to disrupt audio recovery
            }
          }
        }
      };

      const masterBus = new MasterBusChain(ctx);
      this.masterBus = masterBus;

      const fxRack = new FxSendRack(ctx, masterBus.input);
      this.fxRack = fxRack;

      this.decks.A = new DeckAudioChannel(
        ctx,
        'A',
        fxRack.masterInput,
        fxRack.dubDelayInput,
        fxRack.reverbWashInput
      );
      this.decks.B = new DeckAudioChannel(
        ctx,
        'B',
        fxRack.masterInput,
        fxRack.dubDelayInput,
        fxRack.reverbWashInput
      );

      this.applyCrossfaderGains();
      masterBus.setProfile(this.masterProfile);

      // Attach static ESM AudioWorklet asynchronously without blocking playback
      await masterBus.attachWorklet();
      masterBus.setProfile(this.masterProfile);

      await this.resumeIfSuspended();
      this.fireSilentIosUnlockKick(ctx);
      this.scheduler.start();
      return ctx;
    })();

    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  /**
   * Plays a 1-sample zero-amplitude buffer directly inside a user gesture stack.
   * Required on iOS Safari / WKWebView to unlock hardware audio output reliably on first tap.
   */
  private fireSilentIosUnlockKick(ctx: AudioContext): void {
    if (this.iosAudioUnlocked && ctx.state === 'running') return;
    try {
      if (!this.iosSilentBuffer) {
        this.iosSilentBuffer = ctx.createBuffer(1, 1, Math.max(22050, ctx.sampleRate || 44100));
      }
      const src = ctx.createBufferSource();
      src.buffer = this.iosSilentBuffer;
      src.connect(ctx.destination);
      src.onended = () => {
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      };
      src.start(0);
      if (ctx.state === 'running') {
        this.iosAudioUnlocked = true;
      }
    } catch {
      // Safe no-op if called outside gesture or context closed
    }
  }

  /**
   * Called from top-level user gesture events (pointerdown/touchstart/touchend/click/keydown)
   * to guarantee instant, glitch-free Web Audio unlock on iOS Safari and mobile Chrome.
   */
  public unlockForMobileGesture(): void {
    if (!this.ctx) {
      // Lazily bootstrap AudioContext synchronously inside the very first gesture
      void this.init().catch(() => {});
      return;
    }
    const st = this.ctx.state as string;
    if (st === 'suspended' || st === 'interrupted') {
      try {
        const p = this.ctx.resume();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (this.ctx) this.fireSilentIosUnlockKick(this.ctx);
          }).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    this.fireSilentIosUnlockKick(this.ctx);
  }

  /**
   * Resumes a suspended/interrupted AudioContext (called from UI user-gesture bootstrap on iOS).
   */
  public async resumeIfSuspended(): Promise<void> {
    if (!this.ctx) return;
    const st = this.ctx.state as string;
    if (st === 'suspended' || st === 'interrupted') {
      try {
        await this.ctx.resume();
        if (this.ctx.state === 'running') {
          this.fireSilentIosUnlockKick(this.ctx);
        }
      } catch {
        // Requires user gesture; next gesture will retry cleanly
      }
    }
  }

  /**
   * Proactively evicts unpinned reserve buffers (and detaches idle target deck buffer)
   * right BEFORE decoding a heavy 30–60 MB WAV so peak RAM stays safely below mobile Jetsam limits.
   */
  public prepareMemoryForIncomingWav(targetDeckId: DeckId, targetIsIdle: boolean): WavPoolStats {
    if (targetIsIdle) {
      this.decks[targetDeckId]?.setBuffer(null);
    }
    this.wavPool.prepareForLoad(targetDeckId, targetIsIdle);
    const stats = this.wavPool.getStats();
    this.telemetry.set(TelemetrySlot.WavPoolBufferCount, stats.count);
    this.telemetry.set(TelemetrySlot.WavPoolMegabytes, stats.totalMegabytes);
    return stats;
  }

  /**
   * Creates an AudioBuffer from decoded planar Float32Array channels returned by AnalysisWorker.
   */
  public createAudioBufferFromChannels(
    channels: readonly Float32Array[],
    sampleRate: number
  ): AudioBuffer {
    if (!this.ctx) {
      throw new Error('AudioCore must be initialized before creating AudioBuffer');
    }
    const chCount = Math.max(1, Math.min(2, channels.length));
    const frameCount = channels[0]?.length ?? 0;
    const audioBuf = this.ctx.createBuffer(chCount, Math.max(1, frameCount), sampleRate);
    for (let c = 0; c < chCount; c++) {
      audioBuf.copyToChannel(
        new Float32Array(channels[c].buffer as ArrayBuffer, channels[c].byteOffset, channels[c].length),
        c
      );
    }
    return audioBuf;
  }

  /**
   * Assigns an AudioBuffer to Deck A or B via the LRU WavBufferPool.
   */
  public bindBufferToDeck(deckId: DeckId, signature: string, buffer: AudioBuffer): WavPoolStats {
    this.wavPool.assignToDeck(deckId, signature, buffer);
    this.decks[deckId]?.setBuffer(buffer);
    const stats = this.wavPool.getStats();
    this.telemetry.set(TelemetrySlot.WavPoolBufferCount, stats.count);
    this.telemetry.set(TelemetrySlot.WavPoolMegabytes, stats.totalMegabytes);
    return stats;
  }

  /**
   * Centralized AudioBuffer & AudioNode lifecycle cleanup for a single deck:
   * de-click stops active voices/scratch, clears channel references, unpins & evicts LRU RAM.
   */
  public unloadDeck(deckId: DeckId): WavPoolStats {
    this.decks[deckId]?.unloadBuffer();
    this.wavPool.clearDeck(deckId);
    this.wavPool.evictAllUnpinned();
    const stats = this.wavPool.getStats();
    this.telemetry.set(TelemetrySlot.WavPoolBufferCount, stats.count);
    this.telemetry.set(TelemetrySlot.WavPoolMegabytes, stats.totalMegabytes);
    return stats;
  }

  public beginTransitionAutomation(epoch: number): void {
    this.crossfaderAutomationEpoch = epoch;
    this.crossfaderUserOwned = false;
    this.decks.A?.beginAutomationEpoch(epoch);
    this.decks.B?.beginAutomationEpoch(epoch);
  }

  public clearTransitionAutomation(): void {
    this.crossfaderAutomationEpoch = 0;
    this.crossfaderUserOwned = false;
    this.decks.A?.clearAutomationTakeover();
    this.decks.B?.clearAutomationTakeover();
  }

  public claimCrossfaderUserTakeover(): boolean {
    if (this.crossfaderAutomationEpoch <= 0) return false;
    this.crossfaderUserOwned = true;
    return true;
  }

  public hasCrossfaderUserTakeover(): boolean {
    return this.crossfaderUserOwned;
  }

  public setCrossfader(value01: number, atTime?: number, fromUser = false): void {
    if (fromUser) {
      this.claimCrossfaderUserTakeover();
    }
    this.crossfaderPos = Math.max(0, Math.min(1, value01));
    this.telemetry.set(TelemetrySlot.Crossfader, this.crossfaderPos);
    this.applyCrossfaderGains(atTime);
  }

  public scheduleCrossfaderAutomated(
    value01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean {
    if (epoch !== this.crossfaderAutomationEpoch || this.crossfaderUserOwned) {
      return false;
    }
    this.crossfaderPos = Math.max(0, Math.min(1, value01));
    this.telemetry.set(TelemetrySlot.Crossfader, this.crossfaderPos);
    const { deckAGain, deckBGain } = crossfaderGains(this.crossfaderPos, this.crossfaderCurve);
    this.decks.A?.scheduleCrossfaderGainRamp(deckAGain, startTime, endTime);
    this.decks.B?.scheduleCrossfaderGainRamp(deckBGain, startTime, endTime);
    return true;
  }

  public setCrossfaderCurve(curve: CrossfaderCurve): void {
    this.crossfaderCurve = curve;
    this.applyCrossfaderGains();
  }

  private applyCrossfaderGains(atTime?: number): void {
    const { deckAGain, deckBGain } = crossfaderGains(this.crossfaderPos, this.crossfaderCurve);
    this.decks.A?.setCrossfaderGain(deckAGain, atTime);
    this.decks.B?.setCrossfaderGain(deckBGain, atTime);
  }

  public setMasterSoundProfile(profile: MasterSoundProfile): void {
    this.masterProfile = profile;
    this.masterBus?.setProfile(profile);
  }

  public setPerformanceFx(
    active: ActiveFxName,
    intensity: number,
    modY: number,
    masterBpm: number
  ): void {
    this.fxRack?.applyPerformanceFx(active, intensity, modY, masterBpm);
  }

  public startMasterRecording(): boolean {
    return this.masterBus?.startRecording() ?? false;
  }

  public async stopMasterRecording(): Promise<Blob | null> {
    if (!this.masterBus) return null;
    const { interleaved, frames } = await this.masterBus.stopRecording();
    if (frames <= 0) return null;
    return encodeInterleavedInt16ToWavBlob(interleaved, frames, this.getSampleRate());
  }

  /**
   * Samples per-deck & master bus meters and publishes them to the zero-alloc TelemetryBuffer.
   * Returns a single reused CoreMeteringSnapshot struct (ZERO heap allocations per tick).
   * Called strictly on the LookaheadScheduler clock (zero rAF dependency).
   */
  public updateMeteringTelemetry(
    win: LookaheadWindow,
    stemsA: DeckStemsState,
    stemsB: DeckStemsState,
    anyDeckPlaying: boolean
  ): CoreMeteringSnapshot {
    const dt = win.audioDt > 0 ? win.audioDt : 0.022;
    this.telemetry.set(TelemetrySlot.AudioContextTime, win.audioNow);
    this.telemetry.set(TelemetrySlot.AudioContextRunning, win.isRunning ? 1 : 0);
    this.telemetry.set(TelemetrySlot.SchedulerDriftMs, win.driftMs);

    const deckA = this.decks.A ? this.decks.A.sampleMetering(stemsA) : null;
    const deckB = this.decks.B ? this.decks.B.sampleMetering(stemsB) : null;
    const anyAudioActive =
      anyDeckPlaying ||
      Boolean(this.decks.A?.isScratchAudible()) ||
      Boolean(this.decks.B?.isScratchAudible());

    let master: MasterMeteringTelemetry | null = null;
    if (this.masterBus) {
      master = this.masterBus.readMetering(anyAudioActive);
      if (anyAudioActive) {
        if (master.clip || master.peakL > 0.94 || master.peakR > 0.94) {
          this.clipHoldSec = 1.2;
        }
        const vuL = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(master.peakL, 0.001)) + 42) / 42));
        const vuR = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(master.peakR, 0.001)) + 42) / 42));
        this.masterVuL = vuL > this.masterVuL ? vuL : this.masterVuL * 0.78 + vuL * 0.22;
        this.masterVuR = vuR > this.masterVuR ? vuR : this.masterVuR * 0.78 + vuR * 0.22;
        this.masterPeakHoldL = Math.max(this.masterVuL, this.masterPeakHoldL - dt * 0.35);
        this.masterPeakHoldR = Math.max(this.masterVuR, this.masterPeakHoldR - dt * 0.35);
        this.masterCompGrSmooth = this.masterCompGrSmooth * 0.72 + master.compGrDb * 0.28;
        this.masterLimGrSmooth = this.masterLimGrSmooth * 0.72 + master.limGrDb * 0.28;
      } else {
        this.masterVuL = this.masterVuL > 0.005 ? this.masterVuL * 0.84 : 0;
        this.masterVuR = this.masterVuR > 0.005 ? this.masterVuR * 0.84 : 0;
        this.masterPeakHoldL = Math.max(0, this.masterPeakHoldL - dt * 0.65);
        this.masterPeakHoldR = Math.max(0, this.masterPeakHoldR - dt * 0.65);
        this.masterCompGrSmooth = Math.abs(this.masterCompGrSmooth) > 0.04 ? this.masterCompGrSmooth * 0.8 : 0;
        this.masterLimGrSmooth = Math.abs(this.masterLimGrSmooth) > 0.04 ? this.masterLimGrSmooth * 0.8 : 0;
      }
    }

    if (this.clipHoldSec > 0) {
      this.clipHoldSec = Math.max(0, this.clipHoldSec - dt);
    }
    const masterClip = this.clipHoldSec > 0;

    this.telemetry.set(TelemetrySlot.MasterVuLeft, this.masterVuL);
    this.telemetry.set(TelemetrySlot.MasterVuRight, this.masterVuR);
    this.telemetry.set(TelemetrySlot.MasterPeakHoldLeft, this.masterPeakHoldL);
    this.telemetry.set(TelemetrySlot.MasterPeakHoldRight, this.masterPeakHoldR);
    this.telemetry.set(TelemetrySlot.MasterCompGrDb, this.masterCompGrSmooth);
    this.telemetry.set(TelemetrySlot.MasterLimiterGrDb, this.masterLimGrSmooth);
    this.telemetry.set(TelemetrySlot.MasterClipFlag, masterClip ? 1 : 0);
    this.telemetry.set(TelemetrySlot.MasterTruePeakDbfs, master?.truePeakDbfs ?? -60);

    const out = this.meteringScratch;
    out.deckA = deckA;
    out.deckB = deckB;
    out.master = master;
    out.masterVuL = this.masterVuL;
    out.masterVuR = this.masterVuR;
    out.masterPeakHoldL = this.masterPeakHoldL;
    out.masterPeakHoldR = this.masterPeakHoldR;
    out.masterCompGrDb = this.masterCompGrSmooth;
    out.masterClip = masterClip;
    return out;
  }

  public dispose(): void {
    this.scheduler.dispose();
    this.decks.A?.dispose();
    this.decks.B?.dispose();
    this.decks.A = null;
    this.decks.B = null;
    this.fxRack?.dispose();
    this.fxRack = null;
    this.masterBus?.dispose();
    this.masterBus = null;
    this.contextRecoveryListeners.clear();
    this.wavPool.dispose();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.lastKnownCtxState = 'closed';
  }
}

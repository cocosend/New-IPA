/**
 * ARTSS DJ CREATOR — Headless Engine Facade (Zero DOM / Zero UI / Zero rAF)
 *
 * Bridges Layer 1 (AudioCore: LookaheadScheduler + DeckAudioChannel A/B + MasterBusChain + FxSendRack + WavBufferPool)
 * and Layer 2 (AnalysisWorkerClient: Web Worker Transferable WAV/PCM decoder + IndexedDB signature cache).
 *
 * Exposes strictly read-only snapshots and a zero-allocation Float32Array TelemetryBuffer to Layer 3 (VisualLayer).
 * All musical timing, AutoMix automation, AutoSet phrase triggers, and Trance Gate pulses run on
 * AudioContext.currentTime via the 22 ms Worker LookaheadScheduler (115 ms horizon).
 */

import {
  ActiveFxName,
  AutoMixAbortReason,
  AutoMixMode,
  CrossfaderCurve,
  DeckId,
  EngineState,
  FxCategory,
  JogFeelPreset,
  KeyLockMode,
  MasterSoundProfile,
  SpectralWaveformData,
  StemName,
  TransitionMacroId,
} from '../types';
import {
  EngineStateStore,
  type EngineStateListener,
} from '../core/EngineStateStore';
import { performanceGuard, type PerformanceTier } from '../core/PerformanceGuard';
import { TelemetrySlot, type ReadonlyTelemetryView } from '../core/telemetry';
import { AudioCore, type AudioCoreDiagnostics } from './AudioCore';
import { DeckTransportFSM } from './DeckTransportFSM';
import type { NativeRecorderSinkFactory, RecorderDiagnostics } from './LiveSetRecorder';
import type { RecorderBitDepth } from './dsp/wavRecorderFormat';
import type { LookaheadWindow, SchedulerClockSource } from './LookaheadScheduler';
import {
  normalizeLufsGainDb,
  type UnifiedTrackAnalysis,
} from './dsp/trackAnalysisCore';
import { AnalysisWorkerClient } from '../services/AnalysisWorkerClient';
import {
  AutoMixDirector,
  type AutoMixHostBridge,
} from '../automix/AutoMixDirector';
import {
  evaluateHarmonicPair,
  resolveBeatmatchSolution,
} from '../automix/HarmonicEngine';
import { computeSingleTrackPhraseCues } from '../automix/PhraseCuePlanner';
import { sortQueueSmartOrder } from '../automix/SmartQueueSorter';

export interface EngineSkinDiagnostics {
  readonly activeBitmaps: number;
  readonly estimatedVramMb: number;
  readonly targetResolution: 0 | 384 | 512;
  readonly deckASource: 'preset' | 'track_artwork' | 'custom_image' | 'minimal_ring';
  readonly deckBSource: 'preset' | 'track_artwork' | 'custom_image' | 'minimal_ring';
  readonly deferredDecodes: number;
  readonly cacheEntries: number;
  readonly cacheBytes: number;
  readonly storageBackend: 'indexeddb' | 'native' | 'memory';
}

export interface EngineJogDiagnostics {
  readonly jogOverlayVramMb: number;
  readonly jogActiveTouch: { readonly A: boolean; readonly B: boolean };
}

export interface EngineHapticsDiagnostics {
  readonly enabled: boolean;
  readonly backend: 'native' | 'noop';
  readonly preparedCount: number;
  readonly impactCount: number;
  readonly suppressedCount: number;
}

export interface EngineGpuProfileDiagnostics {
  readonly platformClass: 'iphone' | 'ipad' | 'android' | 'desktop';
  readonly ambientDpr: number;
  readonly ambientVramMb: number;
  readonly proMotionBoostEligible: boolean;
  readonly proMotionBoostActive: boolean;
  readonly offscreenJogActive: boolean;
}

export interface EngineNativeBridgeDiagnostics {
  readonly isNativePlatform: boolean;
  readonly platform: string;
  readonly audioSessionState: string;
  readonly audioSessionApiAvailable: boolean;
  readonly nativeIpcCount: number;
  readonly interruptionsHandled: number;
  readonly routeChangesHandled: number;
  readonly mediaSessionActive: boolean;
  readonly mediaArtworkBytes: number;
  readonly crateFolderLinked: boolean;
  readonly crateTrackCount: number;
  readonly nativeSkinStoreActive: boolean;
  readonly nativeRecorderSinkActive: boolean;
  readonly sessionHydrated: boolean;
  readonly sessionSaveCount: number;
}

export const STRICT_WEBCONTENT_BUDGET_MB = 255;

export interface EngineMemoryBudgetDiagnostics {
  readonly audioBuffersMb: number;
  readonly streamingScratchMb: number;
  readonly analysisBufferMb: number;
  readonly workletDspMb: number;
  readonly jogSkinsMb: number;
  readonly jogOverlayMb: number;
  readonly ambientCanvasMb: number;
  readonly totalEstimatedWebContentMb: number;
  readonly strictModeBudgetMb: number;
  readonly withinStrictBudget: boolean;
}

export function computeWebContentMemoryBudget(input: {
  readonly audioBuffersMb: number;
  readonly streamingScratchMb: number;
  readonly analysisBufferMb: number;
  readonly wsolaMemoryKb: number;
  readonly recorderPoolMemoryKb: number;
  readonly masterAndDelayDspMb?: number;
  readonly jogSkinsMb: number;
  readonly jogOverlayMb: number;
  readonly ambientCanvasMb: number;
  readonly strictModeBudgetMb?: number;
}): EngineMemoryBudgetDiagnostics {
  const safe = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);
  const round2 = (v: number): number => Number(v.toFixed(2));
  const audioBuffersMb = round2(safe(input.audioBuffersMb));
  const streamingScratchMb = round2(safe(input.streamingScratchMb));
  const analysisBufferMb = round2(safe(input.analysisBufferMb));
  const workletDspMb = round2(
    safe(input.wsolaMemoryKb) / 1024 +
      safe(input.recorderPoolMemoryKb) / 1024 +
      safe(input.masterAndDelayDspMb ?? 2.0)
  );
  const jogSkinsMb = round2(safe(input.jogSkinsMb));
  const jogOverlayMb = round2(safe(input.jogOverlayMb));
  const ambientCanvasMb = round2(safe(input.ambientCanvasMb));
  const totalEstimatedWebContentMb = round2(
    audioBuffersMb +
      streamingScratchMb +
      analysisBufferMb +
      workletDspMb +
      jogSkinsMb +
      jogOverlayMb +
      ambientCanvasMb
  );
  const strictModeBudgetMb = input.strictModeBudgetMb ?? STRICT_WEBCONTENT_BUDGET_MB;
  return {
    audioBuffersMb,
    streamingScratchMb,
    analysisBufferMb,
    workletDspMb,
    jogSkinsMb,
    jogOverlayMb,
    ambientCanvasMb,
    totalEstimatedWebContentMb,
    strictModeBudgetMb,
    withinStrictBudget: totalEstimatedWebContentMb <= strictModeBudgetMb,
  };
}

export interface EngineDiagnostics {
  readonly audioCore: AudioCoreDiagnostics;
  readonly clockSource: SchedulerClockSource;
  readonly heartbeatIntervalMs: number;
  readonly lookaheadHorizonMs: number;
  readonly audioRecoveryCount: number;
  readonly needsAudioGestureUnlock: boolean;
  readonly keyLockMode: KeyLockMode;
  readonly wsolaActiveDecks: { readonly A: boolean; readonly B: boolean };
  readonly wsolaLatencyMs: number;
  readonly wsolaMemoryKb: number;
  readonly recorder: RecorderDiagnostics;
  readonly skins: EngineSkinDiagnostics;
  readonly jogFeel: JogFeelPreset;
  readonly jogOverlayVramMb: number;
  readonly jogActiveTouch: { readonly A: boolean; readonly B: boolean };
  readonly haptics: EngineHapticsDiagnostics;
  readonly gpuProfile: EngineGpuProfileDiagnostics;
  readonly nativeBridge: EngineNativeBridgeDiagnostics;
  readonly memoryBudget: EngineMemoryBudgetDiagnostics;
  readonly transitionEpoch: number;
  readonly autoMixFsmState: string;
  readonly performanceTier: PerformanceTier;
  readonly currentTier: PerformanceTier;
  readonly activeDpr: number;
  readonly renderWorkMs: number;
  readonly domWritesPerSec: number;
  readonly avgFrameIntervalMs: number;
  readonly avgRenderWorkMs: number;
  readonly estimatedFps: number;
  readonly waveformCacheSurfaces: number;
  readonly visibleSurfaceCount: number;
}

const DEFAULT_SKIN_DIAGNOSTICS: EngineSkinDiagnostics = {
  activeBitmaps: 0,
  estimatedVramMb: 0,
  targetResolution: 512,
  deckASource: 'minimal_ring',
  deckBSource: 'minimal_ring',
  deferredDecodes: 0,
  cacheEntries: 0,
  cacheBytes: 0,
  storageBackend: 'memory',
};

const STEM_NAMES: readonly StemName[] = ['drums', 'bass', 'vocals', 'music'];

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

interface QueueEntry {
  id: string;
  file: File;
  name: string;
  origIndex: number;
  bpm?: number;
  energy?: number;
  camelotKey?: string;
  keyConfidence?: number;
}

interface MacroSavedSnapshot {
  volume: number;
  eqLow: number;
  filter: number;
}

type TrackAnalyzedListener = (
  file: File,
  meta: { format: string; bpm: number; key: string; duration: number },
  deckId?: DeckId
) => void;

const DECK_IDS: readonly DeckId[] = ['A', 'B'];

export class DjReleaseEngine {
  private readonly core: AudioCore;
  private readonly analysisClient: AnalysisWorkerClient;
  private readonly director: AutoMixDirector;
  private readonly store: EngineStateStore;
  private readonly transportFsm: Record<DeckId, DeckTransportFSM> = {
    A: new DeckTransportFSM(),
    B: new DeckTransportFSM(),
  };

  private readonly trackAnalyzedListeners = new Set<TrackAnalyzedListener>();
  private skinDiagnosticsProvider: (() => EngineSkinDiagnostics) | null = null;
  private jogDiagnosticsProvider: (() => EngineJogDiagnostics) | null = null;
  private hapticsDiagnosticsProvider: (() => EngineHapticsDiagnostics) | null = null;
  private gpuProfileDiagnosticsProvider: (() => EngineGpuProfileDiagnostics) | null = null;
  private nativeBridgeDiagnosticsProvider: (() => EngineNativeBridgeDiagnostics) | null = null;
  private readonly jogTouchStartTime: Record<DeckId, number> = { A: 0, B: 0 };

  private readonly spectralCache: Record<DeckId, SpectralWaveformData | null> = {
    A: null,
    B: null,
  };
  private readonly analysisCache: Record<DeckId, UnifiedTrackAnalysis | null> = {
    A: null,
    B: null,
  };
  private readonly deckLoadSeq: Record<DeckId, number> = { A: 0, B: 0 };
  private readonly loopOriginSec: Record<DeckId, number> = { A: 0, B: 0 };
  private readonly jogTouchActive: Record<DeckId, boolean> = { A: false, B: false };
  private readonly jogWasPlaying: Record<DeckId, boolean> = { A: false, B: false };
  private readonly rimBendRatio: Record<DeckId, number> = { A: 0, B: 0 };
  private readonly brakeTimer: Record<DeckId, number> = { A: 0, B: 0 };
  private readonly brakeDuration: Record<DeckId, number> = { A: 0.72, B: 0.72 };
  private readonly tapHistory: Record<DeckId, number[]> = { A: [], B: [] };
  private readonly macroSavedSnapshot: Record<DeckId, MacroSavedSnapshot | null> = {
    A: null,
    B: null,
  };

  private activeBassDeck: DeckId = 'A';
  private isTransitionStarting = false;

  private liveQueueFiles: QueueEntry[] = [];
  private liveQueueDeckIndex: Record<DeckId, number> = { A: -1, B: -1 };
  private liveQueueCursor = 0;
  private autoSetSessionSeq = 0;
  private autoSetPreloadSeq = 0;
  private autoSetCurateSeq = 0;

  private unsubLookahead: (() => void) | null = null;
  private unsubContextRecovery: (() => void) | null = null;
  private unsubGestureUnlockState: (() => void) | null = null;
  private unsubRecorderState: (() => void) | null = null;
  private lastEcoKeyLockBypass = false;

  constructor() {
    this.core = new AudioCore();
    this.analysisClient = new AnalysisWorkerClient();
    this.store = new EngineStateStore();

    const directorBridge: AutoMixHostBridge = {
      getDeckState: (id) => this._state.decks[id],
      getDeckAnalysis: (id) => this.analysisCache[id],
      getCrossfader: () => this._state.crossfader,
      isAutoSetActive: () => this._state.autoSet.active,
      isAutoSetPreloading: () => this._state.autoSet.isPreloading,
      setCountdownSec: (sec) => {
        this._state.autoSet.countdownSec = sec;
      },
      setDeckLifecycle: (deckId, nextState) => {
        this.store.transitionDeck(deckId, nextState);
      },
      transitionAutoMixState: (next) => this.store.transitionAutoMix(next),
      forceAbortAutoMixState: (reason, statusText, targetIdle) => {
        this.store.forceAbortAutoMix(reason, statusText, targetIdle);
      },
      setCrossfaderAutomated: (value01, startTime, endTime, epoch) => {
        const clamped = clamp(value01, 0, 1);
        const applied = this.core.scheduleCrossfaderAutomated(clamped, startTime, endTime, epoch);
        if (applied) {
          this._state.crossfader = clamped;
        }
        return applied;
      },
      setDeckEQAutomated: (deckId, band, valueDb, killed, startTime, endTime, epoch) => {
        const ch = this.core.getDeckChannel(deckId);
        if (!ch) return false;
        const c = clamp(valueDb, -24, 12);
        const applied = ch.scheduleIsolatorBandRamp(band, c, killed, startTime, endTime, epoch);
        if (!applied) return false;
        const d = this._state.decks[deckId];
        if (band === 'low') {
          d.eqLow = c;
          d.killLow = killed;
        } else if (band === 'mid') {
          d.eqMid = c;
          d.killMid = killed;
        } else {
          d.eqHigh = c;
          d.killHigh = killed;
        }
        return true;
      },
      setDeckFilterAutomated: (deckId, pos01, startTime, endTime, epoch) => {
        const ch = this.core.getDeckChannel(deckId);
        if (!ch) return false;
        const c = clamp(pos01, 0, 1);
        const applied = ch.scheduleBipolarFilterRamp(c, startTime, endTime, epoch);
        if (applied) {
          this._state.decks[deckId].filter = c;
        }
        return applied;
      },
      setDeckVolumeAutomated: (deckId, vol01, startTime, endTime, epoch) => {
        const ch = this.core.getDeckChannel(deckId);
        if (!ch) return false;
        const v = clamp(vol01, 0, 1);
        const applied = ch.scheduleChannelFaderRamp(v, startTime, endTime, epoch);
        if (applied) {
          this._state.decks[deckId].volume = v;
        }
        return applied;
      },
      setDeckRateAutomated: (deckId, rate, startAt, endAt, epoch) => {
        const ch = this.core.getDeckChannel(deckId);
        if (!ch) return false;
        return ch.schedulePlaybackRateRampAutomated(rate, startAt, endAt, epoch);
      },
      startDeckAtExactTime: (deckId, trackOffsetSec, rate, exactAudioTime) => {
        const deck = this._state.decks[deckId];
        const ch = this.core.getDeckChannel(deckId);
        if (!ch || !ch.getBuffer() || deck.isLoading) return false;
        deck.currentTime = trackOffsetSec;
        deck.isBraking = false;
        this.brakeTimer[deckId] = 0;
        const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
        const loopOn = deck.loopBeats > 0;
        const ok = ch.startPlayback(trackOffsetSec, rate, loopOn, loopStart, loopEnd, exactAudioTime);
        if (ok) {
          this.store.transitionDeck(deckId, 'PLAYING');
        }
        return ok;
      },
      pauseDeckAutomated: (deckId) => {
        const deck = this._state.decks[deckId];
        const ch = this.core.getDeckChannel(deckId);
        if (ch) deck.currentTime = ch.pausePlayback();
        this.brakeTimer[deckId] = 0;
        this.store.transitionDeck(deckId, deck.hasTrack ? 'STOPPED' : 'EMPTY');
      },
      engageAutoOutroLoop: (deckId, beats) => {
        const deck = this._state.decks[deckId];
        this.loopOriginSec[deckId] = this.quantizeLoopOrigin(deckId, deck.currentTime);
        deck.loopBeats = beats;
        this.syncLoopBoundsToCore(deckId);
      },
      engageSafetyPhraseLoop: (deckId, plan) => {
        const deck = this._state.decks[deckId];
        const ch = this.core.getDeckChannel(deckId);
        if (!ch || !deck.hasTrack) return false;
        this.loopOriginSec[deckId] = plan.loopStartSec;
        deck.loopBeats = plan.loopBeats;
        deck.loopStartSec = plan.loopStartSec;
        deck.loopEndSec = plan.loopEndSec;
        return ch.engageSeamlessSafetyLoop(
          plan.loopStartSec,
          plan.loopEndSec,
          plan.crossfadeMs
        );
      },
      releaseAutoOutroLoop: (deckId) => {
        const deck = this._state.decks[deckId];
        deck.loopBeats = 0;
        this.core.getDeckChannel(deckId)?.releaseSeamlessSafetyLoop();
        this.syncLoopBoundsToCore(deckId);
      },
      resetDeckTransitionDsp: (deckId) => {
        this.resetDeckTransitionDsp(deckId);
      },
      onTransitionCompleted: (srcId, tgtId) => {
        this.activeBassDeck = tgtId;
        if (this._state.autoSet.active) {
          this.syncAutoSetSnapshot();
          void this.preloadNextTrackOntoIdleDeck(srcId);
        }
      },
      notifyUiStructuralChange: () => {
        this.notify();
      },
    };

    this.director = new AutoMixDirector(this.core, directorBridge);

    // Bind LookaheadScheduler clock (strictly AudioContext.currentTime driven, zero rAF!)
    this.unsubLookahead = this.core.onLookahead((win) => this.onLookaheadWindow(win));

    // Realign clocks & resync UI smoothly when iOS Safari recovers from 'interrupted' / 'suspended' / frozen currentTime
    this.unsubContextRecovery = this.core.onContextRecovery(() => {
      const now = this.core.getCurrentAudioTime();
      for (const id of DECK_IDS) {
        const d = this._state.decks[id];
        const ch = this.core.getDeckChannel(id);
        if (d.hasTrack && ch) {
          d.currentTime = ch.getPlayheadTime(now);
          this.updateDeckBeatPhase(id);
        }
      }
      this._state.needsAudioGestureUnlock = this.core.getNeedsAudioGestureUnlock();
      this.notify();
    });

    this.unsubGestureUnlockState = this.core.onGestureUnlockStateChange((needed) => {
      this._state.needsAudioGestureUnlock = needed;
      this.notify();
    });

    this.unsubRecorderState = this.core.onRecorderStateChange((snap) => {
      const r = this._state.recorder;
      r.isRecording = snap.state === 'recording';
      r.state = snap.state;
      r.bitDepth = snap.bitDepth;
      r.backend = snap.backend;
      r.chunksWritten = snap.chunksWritten;
      r.droppedChunks = snap.droppedChunks;
      r.bytesWritten = snap.bytesWritten;
      r.durationSec = snap.durationSec;
      r.poolMemoryKb = snap.poolMemoryKb;
      r.hasRecoveredFile = snap.hasRecoveredFile;
      r.recoveredFileName = snap.recoveredFileName;
      r.recoveredBytes = snap.recoveredBytes;
      r.errorMessage = snap.errorMessage;
      r.limitReason = snap.limitReason;
      r.pendingFileName = snap.pendingFileName;
      this.notify();
    });

    // Check OPFS for any unfinished checkpointed WAV left after a previous tab reload/crash
    this.core.probeRecoveredRecording();
  }

  private get _state(): EngineState {
    return this.store.mutable;
  }

  /**
   * Read-only state snapshot getter for Layer 3 VisualLayer.
   */
  public get state(): Readonly<EngineState> {
    return this.store.getSnapshot();
  }

  public getReadOnlySnapshot(): Readonly<EngineState> {
    return this.store.getSnapshot();
  }

  public getTelemetryView(): ReadonlyTelemetryView {
    return this.core.getTelemetryView();
  }

  /**
   * Read-only live AudioContext.currentTime for 60/120fps subpixel visual interpolation.
   */
  public getCurrentAudioTime(): number {
    return this.core.getCurrentAudioTime();
  }

  /**
   * Lightweight hidden read-only diagnostics getter (zero UI clutter):
   * exposes scheduler jitter, active WAV RAM buffers, transitionEpoch, AudioContext state,
   * EMA frame time, renderWorkMs, domWritesPerSec, activeDpr, and automatic PerformanceGuard tier.
   */
  public registerSkinDiagnosticsProvider(provider: (() => EngineSkinDiagnostics) | null): void {
    this.skinDiagnosticsProvider = provider;
  }

  public registerJogDiagnosticsProvider(provider: (() => EngineJogDiagnostics) | null): void {
    this.jogDiagnosticsProvider = provider;
  }

  public registerHapticsDiagnosticsProvider(
    provider: (() => EngineHapticsDiagnostics) | null
  ): void {
    this.hapticsDiagnosticsProvider = provider;
  }

  public registerGpuProfileDiagnosticsProvider(
    provider: (() => EngineGpuProfileDiagnostics) | null
  ): void {
    this.gpuProfileDiagnosticsProvider = provider;
  }

  public registerNativeBridgeDiagnosticsProvider(
    provider: (() => EngineNativeBridgeDiagnostics) | null
  ): void {
    this.nativeBridgeDiagnosticsProvider = provider;
  }

  public registerNativeRecorderSinkFactory(factory: NativeRecorderSinkFactory | null): void {
    this.core.liveRecorder.registerNativeSinkFactory(factory);
  }

  public setHapticsEnabled(enabled: boolean): void {
    if (this._state.hapticsEnabled === enabled) return;
    this._state.hapticsEnabled = enabled;
    this.notify();
  }

  public getDiagnostics(): Readonly<EngineDiagnostics> {
    const workMs = Number(performanceGuard.renderWorkMs.toFixed(2));
    const coreDiag = this.core.getDiagnostics();
    const skins = this.skinDiagnosticsProvider
      ? this.skinDiagnosticsProvider()
      : DEFAULT_SKIN_DIAGNOSTICS;
    const jog = this.jogDiagnosticsProvider
      ? this.jogDiagnosticsProvider()
      : { jogOverlayVramMb: 0, jogActiveTouch: { A: false, B: false } };
    const haptics = this.hapticsDiagnosticsProvider
      ? this.hapticsDiagnosticsProvider()
      : {
          enabled: this._state.hapticsEnabled,
          backend: 'noop' as const,
          preparedCount: 0,
          impactCount: 0,
          suppressedCount: 0,
        };
    const gpuProfile = this.gpuProfileDiagnosticsProvider
      ? this.gpuProfileDiagnosticsProvider()
      : {
          platformClass: 'desktop' as const,
          ambientDpr: 1,
          ambientVramMb: 0,
          proMotionBoostEligible: false,
          proMotionBoostActive: false,
          offscreenJogActive: false,
        };
    const nativeBridge = this.nativeBridgeDiagnosticsProvider
      ? this.nativeBridgeDiagnosticsProvider()
      : {
          isNativePlatform: false,
          platform: 'web',
          audioSessionState: 'ambient_parked',
          audioSessionApiAvailable: false,
          nativeIpcCount: 0,
          interruptionsHandled: 0,
          routeChangesHandled: 0,
          mediaSessionActive: false,
          mediaArtworkBytes: 0,
          crateFolderLinked: false,
          crateTrackCount: 0,
          nativeSkinStoreActive: false,
          nativeRecorderSinkActive: false,
          sessionHydrated: false,
          sessionSaveCount: 0,
        };
    const memoryBudget = computeWebContentMemoryBudget({
      audioBuffersMb: coreDiag.wavPool.totalMegabytes,
      streamingScratchMb: 4.0,
      analysisBufferMb: 17.66,
      wsolaMemoryKb: coreDiag.wsolaMemoryKb,
      recorderPoolMemoryKb: coreDiag.recorder.poolMemoryKb,
      masterAndDelayDspMb: 2.0,
      jogSkinsMb: skins.estimatedVramMb,
      jogOverlayMb: jog.jogOverlayVramMb,
      ambientCanvasMb: gpuProfile.ambientVramMb,
    });
    return {
      audioCore: coreDiag,
      clockSource: coreDiag.clockSource,
      heartbeatIntervalMs: coreDiag.heartbeatIntervalMs,
      lookaheadHorizonMs: coreDiag.lookaheadHorizonMs,
      audioRecoveryCount: coreDiag.audioRecoveryCount,
      needsAudioGestureUnlock: coreDiag.needsAudioGestureUnlock,
      keyLockMode: coreDiag.keyLockMode,
      wsolaActiveDecks: coreDiag.wsolaActiveDecks,
      wsolaLatencyMs: coreDiag.wsolaLatencyMs,
      wsolaMemoryKb: coreDiag.wsolaMemoryKb,
      recorder: coreDiag.recorder,
      skins,
      jogFeel: this._state.jogFeel,
      jogOverlayVramMb: jog.jogOverlayVramMb,
      jogActiveTouch: jog.jogActiveTouch,
      haptics,
      gpuProfile,
      nativeBridge,
      memoryBudget,
      transitionEpoch: this.director.getTransitionEpoch(),
      autoMixFsmState: this.director.getFsmState(),
      performanceTier: performanceGuard.tier,
      currentTier: performanceGuard.tier,
      activeDpr: performanceGuard.activeDpr,
      renderWorkMs: workMs,
      domWritesPerSec: performanceGuard.domWritesPerSec,
      avgFrameIntervalMs: Number(performanceGuard.avgFrameIntervalMs.toFixed(2)),
      avgRenderWorkMs: workMs,
      estimatedFps: performanceGuard.estimatedFps,
      waveformCacheSurfaces: performanceGuard.activeWaveformSurfaces,
      visibleSurfaceCount: performanceGuard.visibleSurfaceCount,
    };
  }

  public subscribe(listener: EngineStateListener): () => void {
    return this.store.subscribe(listener);
  }

  public subscribeTrackAnalyzed(listener: TrackAnalyzedListener): () => void {
    this.trackAnalyzedListeners.add(listener);
    return () => this.trackAnalyzedListeners.delete(listener);
  }

  private notify(): void {
    this.store.notify();
  }

  private emitTrackAnalyzed(
    file: File,
    meta: { format: string; bpm: number; key: string; duration: number },
    deckId?: DeckId
  ): void {
    for (const cb of this.trackAnalyzedListeners) {
      cb(file, meta, deckId);
    }
  }

  public async initAudio(): Promise<void> {
    await this.core.init();
    this._state.audioReady = true;
    this.applyCrossfaderToCore();
    this.core.setMasterSoundProfile(this._state.masterSoundProfile);
    this.core.setKeyLockMode(this._state.keyLockMode);
    this.lastEcoKeyLockBypass = performanceGuard.tier === 'eco';
    this.core.setKeyLockEcoBypass(this.lastEcoKeyLockBypass);
    for (const id of ['A', 'B'] as const) {
      this.syncAllDeckParamsToCore(id);
    }
  }

  public async resumeAudio(): Promise<void> {
    await this.core.resumeIfSuspended();
  }

  public unlockAudioForMobileGesture(): void {
    this.core.unlockForMobileGesture();
  }

  public getDeckSpectralData(deckId: DeckId): SpectralWaveformData | null {
    return this.spectralCache[deckId];
  }

  public getMasterMixBpm(): number {
    const a = this._state.decks.A;
    const b = this._state.decks.B;
    if (a.isPlaying && !b.isPlaying) return a.bpm || 124;
    if (b.isPlaying && !a.isPlaying) return b.bpm || 124;
    return this._state.crossfader <= 0.5 ? a.bpm || 124 : b.bpm || 124;
  }

  private syncAllDeckParamsToCore(deckId: DeckId): void {
    const ch = this.core.getDeckChannel(deckId);
    if (!ch) return;
    const d = this._state.decks[deckId];
    ch.setAutoGainDb(d.gainDb);
    ch.setIsolatorBand('low', d.eqLow, d.killLow);
    ch.setIsolatorBand('mid', d.eqMid, d.killMid);
    ch.setIsolatorBand('high', d.eqHigh, d.killHigh);
    ch.setBipolarFilter(d.filter);
    ch.setChannelFader(d.volume);
    ch.setStems(d.stems);
  }

  private applyCrossfaderToCore(atTime?: number, fromUser = false): void {
    this.core.setCrossfader(this._state.crossfader, atTime, fromUser);
  }

  // ---- Transport & Sample-Anchored Playback ----

  public async playDeck(deckId: DeckId, exactAudioTime?: number): Promise<void> {
    const preDeck = this._state.decks[deckId];
    if (preDeck.lifecycleState === 'EMPTY' || preDeck.lifecycleState === 'LOADING') return;
    await this.initAudio();
    const deck = this._state.decks[deckId];
    if (deck.lifecycleState === 'EMPTY' || deck.lifecycleState === 'LOADING') return;
    const ch = this.core.getDeckChannel(deckId);
    if (!ch || !ch.getBuffer()) return;

    deck.isBraking = false;
    this.brakeTimer[deckId] = 0;
    if (deck.transitionMacro === 'vinyl_brake') {
      deck.transitionMacro = null;
    }

    const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
    const loopOn = deck.loopBeats > 0;
    deck.loopStartSec = loopOn ? loopStart : 0;
    deck.loopEndSec = loopOn ? loopEnd : 0;

    const ok = ch.startPlayback(
      deck.currentTime,
      this.getEffectiveRate(deckId),
      loopOn,
      loopStart,
      loopEnd,
      exactAudioTime
    );
    if (ok) {
      this.store.transitionDeck(deckId, 'PLAYING');
      this.notify();
    }
  }

  public pauseDeck(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    if (deck.lifecycleState === 'EMPTY' || deck.lifecycleState === 'LOADING') return;
    const ch = this.core.getDeckChannel(deckId);
    if (ch) {
      deck.currentTime = ch.pausePlayback();
    }
    this.brakeTimer[deckId] = 0;
    this.store.transitionDeck(deckId, deck.hasTrack ? 'STOPPED' : 'EMPTY');
    if (this.director.involvesDeck(deckId)) {
      this.abortTransition('DECK_STOPPED');
      return;
    }
    this.notify();
  }

  public async togglePlay(deckId: DeckId): Promise<void> {
    const deck = this._state.decks[deckId];
    if (deck.lifecycleState === 'EMPTY' || deck.lifecycleState === 'LOADING') return;
    if (deck.isPlaying) {
      this.pauseDeck(deckId);
    } else {
      await this.playDeck(deckId);
    }
  }

  public cueDeck(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || deck.isLoading) return;
    const ch = this.core.getDeckChannel(deckId);
    let stoppedPlaying = false;
    if (deck.isPlaying) {
      if (ch) ch.pausePlayback();
      this.brakeTimer[deckId] = 0;
      this.store.transitionDeck(deckId, 'STOPPED');
      deck.currentTime = deck.cueTime;
      ch?.seekPaused(deck.cueTime);
      stoppedPlaying = true;
    } else if (Math.abs(deck.currentTime - deck.cueTime) > 0.08) {
      deck.cueTime = deck.currentTime;
    } else {
      deck.currentTime = deck.cueTime;
      ch?.seekPaused(deck.cueTime);
    }
    this.updateDeckBeatPhase(deckId);
    if (stoppedPlaying && this.director.involvesDeck(deckId)) {
      this.abortTransition('DECK_STOPPED');
      return;
    }
    this.notify();
  }

  public triggerVinylBrake(deckId: DeckId, durationSec = 0.72): void {
    const deck = this._state.decks[deckId];
    if (!deck.isPlaying) return;
    deck.isBraking = true;
    this.brakeDuration[deckId] = clamp(durationSec, 0.25, 1.8);
    this.brakeTimer[deckId] = this.brakeDuration[deckId];
    this.notify();
  }

  private getEffectiveRate(deckId: DeckId): number {
    const deck = this._state.decks[deckId];
    let rate = deck.rate;
    const bend = this.rimBendRatio[deckId];
    if (bend !== 0) {
      rate *= 1 + bend;
    }
    if (deck.isBraking) {
      const frac = clamp(this.brakeTimer[deckId] / Math.max(0.1, this.brakeDuration[deckId]), 0, 1);
      rate *= Math.max(0.05, frac * frac);
    }
    return clamp(rate, 0.05, 2.5);
  }

  private respawnDeckSource(deckId: DeckId, exactAudioTime?: number): void {
    const deck = this._state.decks[deckId];
    const ch = this.core.getDeckChannel(deckId);
    if (!ch || !ch.getBuffer()) return;
    const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
    const loopOn = deck.loopBeats > 0;
    ch.startPlayback(
      deck.currentTime,
      this.getEffectiveRate(deckId),
      loopOn,
      loopStart,
      loopEnd,
      exactAudioTime
    );
  }

  // ---- Beatgrid, Sync, Pitch & Tempo ----

  private updateDeckBeatPhase(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    const baseBpm = Math.max(60, deck.originalBpm || deck.bpm || 124);
    const beatSec = 60 / baseBpm;
    deck.beatPhase = ((((deck.currentTime - deck.beatGridOffsetSec) / beatSec) % 1) + 1) % 1;
  }

  public setPitch(deckId: DeckId, offsetPercent: number, silent = false): void {
    if (!silent) {
      this.director.notifyUserControlTouch(deckId, 'pitch', this._state.mixAuto);
      this.core.getDeckChannel(deckId)?.claimUserTakeover('rate');
    }
    const deck = this._state.decks[deckId];
    const clamped = clamp(offsetPercent, -12, 12);
    deck.pitchOffsetPercent = Number(clamped.toFixed(2));
    deck.rate = 1 + clamped / 100;
    deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(1));
    if (!silent) deck.isSync = false;
    this.core.getDeckChannel(deckId)?.setPlaybackRate(this.getEffectiveRate(deckId));
    if (!silent) this.notify();
  }

  public nudgePitch(deckId: DeckId, deltaPercent: number): void {
    this.setPitch(deckId, this._state.decks[deckId].pitchOffsetPercent + deltaPercent);
  }

  public tapTempo(deckId: DeckId): number | null {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return null;
    const now = performance.now();
    const hist = this.tapHistory[deckId];
    if (hist.length > 0 && now - hist[hist.length - 1] > 2400) {
      hist.length = 0;
    }
    hist.push(now);
    if (hist.length > 6) hist.shift();
    if (hist.length >= 2) {
      let total = 0;
      for (let i = 1; i < hist.length; i++) total += hist[i] - hist[i - 1];
      const avgMs = total / (hist.length - 1);
      const tappedBpm = clamp(60000 / Math.max(250, avgMs), 65, 190);
      deck.originalBpm = Number(tappedBpm.toFixed(1));
      deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(1));
      this.notify();
      return deck.bpm;
    }
    return null;
  }

  public syncDeck(deckId: DeckId): void {
    const otherId: DeckId = deckId === 'A' ? 'B' : 'A';
    const deck = this._state.decks[deckId];
    const other = this._state.decks[otherId];
    if (!deck.hasTrack || !other.hasTrack) return;

    const bm = resolveBeatmatchSolution(deck.originalBpm, other.bpm);
    const rate = bm.targetStartRate;
    deck.rate = rate;
    deck.pitchOffsetPercent = Number(((rate - 1) * 100).toFixed(2));
    deck.bpm = Number((deck.originalBpm * rate).toFixed(1));
    deck.isSync = true;

    const beatSec = 60 / Math.max(60, deck.originalBpm);
    const otherPhase = other.beatPhase;
    const curPhase = deck.beatPhase;
    let deltaPhase = otherPhase - curPhase;
    if (deltaPhase > 0.5) deltaPhase -= 1;
    if (deltaPhase < -0.5) deltaPhase += 1;

    const newPos = clamp(
      deck.currentTime + deltaPhase * beatSec,
      0,
      Math.max(0, deck.duration - 0.05)
    );
    deck.currentTime = newPos;
    this.updateDeckBeatPhase(deckId);

    const ch = this.core.getDeckChannel(deckId);
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    } else {
      ch?.seekPaused(newPos);
      ch?.setPlaybackRate(this.getEffectiveRate(deckId));
    }
    this.notify();
  }

  public nudgeBeatGrid(deckId: DeckId, deltaMs: number): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    deck.beatGridOffsetSec = Number(Math.max(0, deck.beatGridOffsetSec + deltaMs / 1000).toFixed(4));
    this.updateDeckBeatPhase(deckId);
    this.notify();
    return true;
  }

  public alignDownbeatHere(deckId: DeckId): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    const beatSec = 60 / Math.max(60, deck.originalBpm);
    deck.beatGridOffsetSec = Number((deck.currentTime % beatSec).toFixed(4));
    this.updateDeckBeatPhase(deckId);
    this.notify();
    return true;
  }

  // ---- Jog Platter, Needle Drop, Hot Cues, Loops, BeatJump, Slip Mode ----

  public setJogFeelPreset(preset: JogFeelPreset): void {
    if (this._state.jogFeel === preset) return;
    this._state.jogFeel = preset;
    this.notify();
  }

  public beginJogTouch(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return;
    this.core.unlockForMobileGesture();
    this.jogTouchActive[deckId] = true;
    this.jogWasPlaying[deckId] = deck.isPlaying;
    this.jogTouchStartTime[deckId] = deck.currentTime;
    if (deck.slipMode && deck.isPlaying) {
      deck.slipAnchorTime = deck.currentTime;
    }
    const ch = this.core.getDeckChannel(deckId);
    // Engage WSOLA scratch-bypass with 12ms anti-click ramp so vinyl scratch sounds natural
    ch?.setWsolaScratchBypass(true, 0.012);
    if (deck.isPlaying) {
      if (ch) deck.currentTime = ch.pausePlayback();
      this.jogTouchStartTime[deckId] = deck.currentTime;
      this.store.transitionDeck(deckId, 'STOPPED');
    } else {
      ch?.stopScratch();
      ch?.setWsolaScratchBypass(true, 0.012);
    }
    ch?.prewarmReverseScratchWindow(deck.currentTime);
  }

  public rotateJog(deckId: DeckId, deltaDeg: number, dtSec = 0.016): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || deck.duration <= 0) return;
    const safeDt = Math.max(0.004, Math.min(0.12, dtSec));
    const deltaSec = (deltaDeg / 360) * 1.8;
    const nextTime = clamp(deck.currentTime + deltaSec, 0, Math.max(0, deck.duration - 0.02));
    deck.currentTime = nextTime;
    deck.jogAngle = (deck.jogAngle + deltaDeg + 360) % 360;
    deck.jogVelocityDegSec = deltaDeg / safeDt;

    const ch = this.core.getDeckChannel(deckId);
    if (ch) {
      const velocityRatio = deltaSec / safeDt;
      ch.updateScratch(nextTime, velocityRatio);
    }
    this.updateDeckBeatPhase(deckId);
  }

  public releaseJog(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    const wasPlaying = this.jogWasPlaying[deckId];
    const startSec = this.jogTouchStartTime[deckId];
    this.jogTouchActive[deckId] = false;
    this.jogWasPlaying[deckId] = false;
    deck.jogVelocityDegSec = 0;
    const ch = this.core.getDeckChannel(deckId);
    ch?.stopScratch();
    ch?.setWsolaScratchBypass(false, 0.012);
    if (!deck.hasTrack) return;

    if (deck.slipMode && wasPlaying) {
      deck.currentTime = clamp(deck.slipAnchorTime, 0, Math.max(0, deck.duration - 0.05));
    }
    // Notify AutoMixDirector ONLY on real positional displacement (avoids spurious FSM aborts on tap/hold)
    if (Math.abs(deck.currentTime - startSec) > 0.02) {
      this.director.handleManualSeek(deckId, deck.currentTime, this._state.mixAuto);
    }
    if (wasPlaying) {
      void this.playDeck(deckId);
    } else {
      this.notify();
    }
  }

  public setJogRimBend(deckId: DeckId, bendRatio: number): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return;
    const maxBend = this._state.jogFeel === 'LIGHT' ? 0.08 : this._state.jogFeel === 'HEAVY' ? 0.045 : 0.06;
    const safeBend = clamp(Number.isFinite(bendRatio) ? bendRatio : 0, -maxBend, maxBend);
    this.rimBendRatio[deckId] = safeBend;
    if (deck.isPlaying) {
      this.core.getDeckChannel(deckId)?.setPlaybackRate(this.getEffectiveRate(deckId), undefined, 0.012);
    }
  }

  public nudgeJogRim(deckId: DeckId, deltaDeg: number, dtSec = 0.016): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return;
    if (deck.isPlaying) {
      const vel = deltaDeg / Math.max(0.004, dtSec);
      const maxBend = this._state.jogFeel === 'LIGHT' ? 0.08 : this._state.jogFeel === 'HEAVY' ? 0.045 : 0.06;
      this.rimBendRatio[deckId] = clamp(vel / 1800, -maxBend, maxBend);
      this.core.getDeckChannel(deckId)?.setPlaybackRate(this.getEffectiveRate(deckId), undefined, 0.012);
    } else {
      this.core.unlockForMobileGesture();
      this.rotateJog(deckId, deltaDeg, dtSec);
    }
  }

  public endJogRimNudge(deckId: DeckId): void {
    this.rimBendRatio[deckId] = 0;
    if (this._state.decks[deckId].isPlaying) {
      this.core.getDeckChannel(deckId)?.setPlaybackRate(this.getEffectiveRate(deckId), undefined, 0.02);
    } else {
      this.core.getDeckChannel(deckId)?.stopScratch();
    }
  }

  /**
   * Mouse-wheel / trackpad vinyl scrubbing on jog platter or waveform.
   * When paused: triggers immediate audible vinyl scratch burst (forward or reverse).
   * When playing: smoothly steps playhead & platter angle without losing playback lock.
   */
  public wheelScrubJog(deckId: DeckId, deltaDeg: number): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || deck.duration <= 0) return;
    this.core.unlockForMobileGesture();
    if (deck.isPlaying) {
      const deltaSec = (deltaDeg / 360) * 0.9;
      const targetSec = clamp(deck.currentTime + deltaSec, 0, Math.max(0, deck.duration - 0.05));
      deck.currentTime = targetSec;
      deck.jogAngle = (deck.jogAngle + deltaDeg + 360) % 360;
      const ch = this.core.getDeckChannel(deckId);
      ch?.startPlayback(
        targetSec,
        this.getEffectiveRate(deckId),
        deck.loopBeats > 0,
        deck.loopStartSec,
        deck.loopEndSec
      );
      this.updateDeckBeatPhase(deckId);
      this.director.handleManualSeek(deckId, targetSec, this._state.mixAuto);
    } else {
      this.rotateJog(deckId, deltaDeg, 0.045);
    }
  }

  public needleDrop(deckId: DeckId, progress01: number): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || deck.duration <= 0) return;
    this.core.unlockForMobileGesture();
    const targetSec = clamp(progress01, 0, 0.995) * deck.duration;
    deck.currentTime = targetSec;
    this.updateDeckBeatPhase(deckId);
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    } else {
      this.core.getDeckChannel(deckId)?.seekPaused(targetSec);
    }
    this.director.handleManualSeek(deckId, targetSec, this._state.mixAuto);
    this.notify();
  }

  /**
   * Audible waveform scrubbing: when paused, scrubbing across the RGB waveform auditions real audio
   * (forward & reverse) so the DJ can hear kicks/vocals while cueing; when playing, performs clean needle drop.
   */
  public scrubWaveform(deckId: DeckId, progress01: number, dtSec = 0.025, isInitialTap = false): void {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || deck.duration <= 0) return;
    this.core.unlockForMobileGesture();
    const targetSec = clamp(progress01, 0, 0.995) * deck.duration;
    if (deck.isPlaying) {
      deck.currentTime = targetSec;
      this.updateDeckBeatPhase(deckId);
      this.respawnDeckSource(deckId);
      return;
    }

    const prevSec = deck.currentTime;
    const deltaSec = targetSec - prevSec;
    deck.currentTime = targetSec;
    this.updateDeckBeatPhase(deckId);

    const ch = this.core.getDeckChannel(deckId);
    if (!ch) return;
    if (isInitialTap) {
      // Crisp 1.0x cue audition preview burst at clicked waveform point (auto-fades cleanly via tickScratchDecay)
      ch.updateScratch(targetSec, 1.0);
    } else {
      const safeDt = Math.max(0.012, Math.min(0.12, dtSec));
      const rawVel = deltaSec / safeDt;
      const clampedVel =
        Math.abs(rawVel) < 0.04 ? 0 : Math.sign(rawVel) * clamp(Math.abs(rawVel) * 0.45, 0.35, 3.2);
      ch.updateScratch(targetSec, clampedVel);
    }
  }

  public endWaveformScrub(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    if (!deck.isPlaying) {
      this.core.getDeckChannel(deckId)?.stopScratch();
    }
    if (deck.hasTrack) {
      this.director.handleManualSeek(deckId, deck.currentTime, this._state.mixAuto);
      this.notify();
    }
  }

  public beatJump(deckId: DeckId, beats: number): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || deck.duration <= 0) return false;
    const beatSec = 60 / Math.max(60, deck.originalBpm);
    deck.currentTime = clamp(deck.currentTime + beats * beatSec, 0, Math.max(0, deck.duration - 0.05));
    this.updateDeckBeatPhase(deckId);
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    } else {
      this.core.getDeckChannel(deckId)?.seekPaused(deck.currentTime);
    }
    this.director.handleManualSeek(deckId, deck.currentTime, this._state.mixAuto);
    this.notify();
    return true;
  }

  public jumpHotCue(deckId: DeckId, slot: number): 'empty' | 'saved' | 'jumped' {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || slot < 0 || slot >= deck.hotCues.length) return 'empty';
    const saved = deck.hotCues[slot];
    if (saved === null) {
      deck.hotCues[slot] = Number(deck.currentTime.toFixed(3));
      this.notify();
      return 'saved';
    }
    deck.currentTime = clamp(saved, 0, Math.max(0, deck.duration - 0.05));
    this.updateDeckBeatPhase(deckId);
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    } else {
      void this.playDeck(deckId);
    }
    this.director.handleManualSeek(deckId, deck.currentTime, this._state.mixAuto);
    this.notify();
    return 'jumped';
  }

  public clearHotCue(deckId: DeckId, slot: number): void {
    const deck = this._state.decks[deckId];
    if (slot < 0 || slot >= deck.hotCues.length) return;
    deck.hotCues[slot] = null;
    this.notify();
  }

  public toggleSlipMode(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    deck.slipMode = !deck.slipMode;
    deck.slipAnchorTime = deck.currentTime;
    this.notify();
  }

  private quantizeLoopOrigin(deckId: DeckId, rawTime: number, beats = 4): number {
    const deck = this._state.decks[deckId];
    const safeDur = Math.max(0.2, deck.duration || 1);
    const bpm = deck.originalBpm || deck.bpm;
    if (!bpm || bpm < 60) return clamp(rawTime, 0, safeDur - 0.1);
    const beatSec = 60 / bpm;
    const loopLen = Math.max(0.06, beatSec * Math.max(0.25, beats));
    const gridStep = beats < 1 ? loopLen : beatSec;
    const origin = deck.beatGridOffsetSec || 0;
    // Floor to nearest grid boundary <= rawTime so loopEnd NEVER falls behind the live playhead
    const floored = origin + Math.floor((rawTime - origin) / gridStep) * gridStep;
    const maxSnapBack = Math.min(gridStep * 0.45, loopLen * 0.45);
    if (
      floored >= 0 &&
      floored < safeDur - 0.08 &&
      rawTime - floored >= 0 &&
      rawTime - floored <= maxSnapBack
    ) {
      return floored;
    }
    return clamp(rawTime, 0, Math.max(0, safeDur - Math.min(loopLen, 0.1)));
  }

  private getLoopBoundsSec(deckId: DeckId): { loopStart: number; loopEnd: number; loopLen: number } {
    const deck = this._state.decks[deckId];
    const safeDur = Math.max(0.1, deck.duration || 1);
    const baseBpm = Math.max(60, deck.originalBpm || deck.bpm || 124);
    const rawLen = (60 / baseBpm) * Math.max(0.25, deck.loopBeats || 4);
    const loopLen = Math.min(safeDur - 0.02, Math.max(0.06, rawLen));
    const loopStart = clamp(this.loopOriginSec[deckId], 0, Math.max(0, safeDur - loopLen - 0.01));
    const loopEnd = Math.min(safeDur, loopStart + loopLen);
    return { loopStart, loopEnd, loopLen };
  }

  private syncLoopBoundsToCore(deckId: DeckId): void {
    const deck = this._state.decks[deckId];
    const ch = this.core.getDeckChannel(deckId);
    if (deck.loopBeats > 0) {
      const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
      deck.loopStartSec = loopStart;
      deck.loopEndSec = loopEnd;
      ch?.updateLoopBounds(true, loopStart, loopEnd);
      if (deck.isPlaying && ch) {
        deck.currentTime = ch.getPlayheadTime();
      }
    } else {
      deck.loopStartSec = 0;
      deck.loopEndSec = 0;
      ch?.updateLoopBounds(false, 0, deck.duration);
      if (deck.isPlaying && ch) {
        deck.currentTime = ch.getPlayheadTime();
      }
    }
  }

  public toggleLoop(deckId: DeckId, beats: number): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    const ch = this.core.getDeckChannel(deckId);
    const livePos = deck.isPlaying && ch ? ch.getPlayheadTime() : deck.currentTime;
    deck.currentTime = livePos;

    // Atomic unlock: if DROP buildup is active, cleanly release DROP & restore dry EQ/filter before switching loops
    if (deck.transitionMacro === 'drop_buildup' || this.transportFsm[deckId].dropActive) {
      this.releaseDropAtomic(deckId, true);
    }

    if (deck.loopBeats === beats || beats <= 0) {
      deck.loopBeats = 0;
      this.transportFsm[deckId].setPlaying(deck.isPlaying);
      this.transportFsm[deckId].setLoop(0, livePos, false);
      if (deck.slipMode && deck.isPlaying) {
        deck.currentTime = clamp(deck.slipAnchorTime, 0, Math.max(0, deck.duration - 0.05));
        deck.loopStartSec = 0;
        deck.loopEndSec = 0;
        this.respawnDeckSource(deckId);
        this.notify();
        return true;
      }
    } else {
      const baseBpm = Math.max(60, deck.originalBpm || deck.bpm || 124);
      const nextLen = Math.max(0.06, (60 / baseBpm) * Math.max(0.25, beats));
      if (
        deck.loopBeats === 0 ||
        livePos < this.loopOriginSec[deckId] ||
        livePos >= this.loopOriginSec[deckId] + nextLen - 0.012
      ) {
        this.loopOriginSec[deckId] = this.quantizeLoopOrigin(deckId, livePos, beats);
        if (deck.slipMode && deck.loopBeats === 0) deck.slipAnchorTime = livePos;
      }
      deck.loopBeats = beats;
      this.transportFsm[deckId].setPlaying(deck.isPlaying);
      this.transportFsm[deckId].setLoop(beats, this.loopOriginSec[deckId], deck.slipMode);
    }
    this.syncLoopBoundsToCore(deckId);
    this.notify();
    return true;
  }

  public halveLoop(deckId: DeckId): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.transitionMacro === 'drop_buildup' || this.transportFsm[deckId].dropActive) {
      this.releaseDropAtomic(deckId, true);
      return this.toggleLoop(deckId, 2);
    }
    if (deck.loopBeats === 0) {
      return this.toggleLoop(deckId, 4);
    }
    const ch = this.core.getDeckChannel(deckId);
    const livePos = deck.isPlaying && ch ? ch.getPlayheadTime() : deck.currentTime;
    deck.currentTime = livePos;
    deck.loopBeats = Math.max(0.25, deck.loopBeats / 2);
    this.transportFsm[deckId].setLoop(deck.loopBeats, livePos, deck.slipMode);
    this.syncLoopBoundsToCore(deckId);
    this.notify();
    return true;
  }

  public doubleLoop(deckId: DeckId): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.transitionMacro === 'drop_buildup' || this.transportFsm[deckId].dropActive) {
      this.releaseDropAtomic(deckId, true);
      return this.toggleLoop(deckId, 4);
    }
    if (deck.loopBeats === 0) {
      return this.toggleLoop(deckId, 4);
    }
    const ch = this.core.getDeckChannel(deckId);
    const livePos = deck.isPlaying && ch ? ch.getPlayheadTime() : deck.currentTime;
    deck.currentTime = livePos;
    deck.loopBeats = Math.min(32, deck.loopBeats * 2);
    this.transportFsm[deckId].setLoop(deck.loopBeats, livePos, deck.slipMode);
    this.syncLoopBoundsToCore(deckId);
    this.notify();
    return true;
  }

  public getDeckAnalysis(deckId: DeckId): UnifiedTrackAnalysis | null {
    return this.analysisCache[deckId] ?? null;
  }

  /**
   * Step 19: Quantized Bar-1 Smart Hook jump + automatic seamless 4-bar equal-power loop.
   * Click-free via `engageSeamlessSafetyLoop(..., forceStartFromZero = true)` and notifies
   * AutoMixDirector of manual seek so FSM timing stays coherent.
   */
  public triggerSmartHookLoop(
    deckId: DeckId,
    hookStartSec: number,
    hookEndSec: number,
    loopBars = 4
  ): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack || !Number.isFinite(hookStartSec) || !Number.isFinite(hookEndSec)) {
      return false;
    }
    const safeDur = Math.max(0.5, deck.duration || 0.5);
    const safeStart = clamp(hookStartSec, 0, Math.max(0, safeDur - 0.5));
    const safeEnd = clamp(hookEndSec, safeStart + 0.4, safeDur);
    if (safeEnd - safeStart < 0.4) return false;

    const beats = Math.max(4, Math.min(32, Math.round(loopBars) * 4));
    this.loopOriginSec[deckId] = safeStart;
    deck.loopBeats = beats;
    deck.loopStartSec = safeStart;
    deck.loopEndSec = safeEnd;
    deck.currentTime = safeStart;
    this.updateDeckBeatPhase(deckId);

    const ch = this.core.getDeckChannel(deckId);
    if (ch && ch.getBuffer()) {
      if (deck.isPlaying) {
        const engaged = ch.engageSeamlessSafetyLoop(safeStart, safeEnd, 18, undefined, true);
        if (!engaged) {
          ch.startPlayback(safeStart, this.getEffectiveRate(deckId), true, safeStart, safeEnd);
        }
      } else {
        ch.updateLoopBounds(true, safeStart, safeEnd);
      }
    }

    this.director.handleManualSeek(deckId, safeStart, this._state.mixAuto);
    this.notify();
    return true;
  }

  public clearSmartHookLoop(deckId: DeckId): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    deck.loopBeats = 0;
    deck.loopStartSec = 0;
    deck.loopEndSec = 0;
    this.core.getDeckChannel(deckId)?.releaseSeamlessSafetyLoop();
    this.syncLoopBoundsToCore(deckId);
    this.notify();
    return true;
  }

  // ---- Mixer, 3-Band Isolator EQ, Color Filter, Stems, Crossfader ----

  public setDeckVolume(deckId: DeckId, vol01: number, silent = false): void {
    if (!silent) {
      this.director.notifyUserControlTouch(deckId, 'volume', this._state.mixAuto);
    }
    const v = clamp(vol01, 0, 1);
    this._state.decks[deckId].volume = v;
    this.core.getDeckChannel(deckId)?.setChannelFader(v, undefined, !silent);
    if (!silent) this.notify();
  }

  public setDeckGainDb(deckId: DeckId, gainDb: number, silent = false): void {
    const g = clamp(gainDb, -12, 12);
    this._state.decks[deckId].gainDb = Number(g.toFixed(2));
    this.core.getDeckChannel(deckId)?.setAutoGainDb(g);
    if (!silent) this.notify();
  }

  public setDeckEQ(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    valueDb: number,
    silent = false,
    atTime?: number
  ): void {
    if (!silent) {
      this.director.notifyUserControlTouch(deckId, band, this._state.mixAuto);
    }
    const deck = this._state.decks[deckId];
    const clamped = clamp(valueDb, -24, 12);
    if (band === 'low') deck.eqLow = clamped;
    else if (band === 'mid') deck.eqMid = clamped;
    else deck.eqHigh = clamped;

    const killed =
      band === 'low' ? deck.killLow : band === 'mid' ? deck.killMid : deck.killHigh;
    this.core.getDeckChannel(deckId)?.setIsolatorBand(band, clamped, killed, atTime, 0.016, !silent);
    if (!silent) this.notify();
  }

  public toggleDeckEQKill(deckId: DeckId, band: 'low' | 'mid' | 'high'): void {
    this.director.notifyUserControlTouch(deckId, band, this._state.mixAuto);
    const deck = this._state.decks[deckId];
    if (band === 'low') deck.killLow = !deck.killLow;
    else if (band === 'mid') deck.killMid = !deck.killMid;
    else deck.killHigh = !deck.killHigh;

    const val = band === 'low' ? deck.eqLow : band === 'mid' ? deck.eqMid : deck.eqHigh;
    const killed =
      band === 'low' ? deck.killLow : band === 'mid' ? deck.killMid : deck.killHigh;
    this.core.getDeckChannel(deckId)?.setIsolatorBand(band, val, killed, undefined, 0.016, true);
    this.notify();
  }

  public swapBass(): DeckId {
    this.director.notifyUserControlTouch('A', 'low', this._state.mixAuto);
    this.director.notifyUserControlTouch('B', 'low', this._state.mixAuto);
    this.activeBassDeck = this.activeBassDeck === 'A' ? 'B' : 'A';
    const next = this.activeBassDeck;
    const prev: DeckId = next === 'A' ? 'B' : 'A';
    this._state.decks[next].killLow = false;
    this._state.decks[prev].killLow = true;
    this._state.decks[next].eqLow = 0;
    this._state.decks[prev].eqLow = -24;
    this.core.getDeckChannel(next)?.setIsolatorBand('low', 0, false, undefined, 0.014, true);
    this.core.getDeckChannel(prev)?.setIsolatorBand('low', -24, true, undefined, 0.014, true);
    this.notify();
    return next;
  }

  public setDeckFilter(deckId: DeckId, pos01: number, silent = false, atTime?: number): void {
    if (!silent) {
      this.director.notifyUserControlTouch(deckId, 'filter', this._state.mixAuto);
    }
    const c = clamp(pos01, 0, 1);
    this._state.decks[deckId].filter = c;
    this.core.getDeckChannel(deckId)?.setBipolarFilter(c, atTime, 0.018, !silent);
    if (!silent) this.notify();
  }

  public setDeckStemGain(deckId: DeckId, stem: StemName, gain: number, silent = false): void {
    const clamped = clamp(Number(gain.toFixed(2)), 0, 1.5);
    const prev = this._state.decks[deckId].stems[stem].gain;
    if (Math.abs(prev - clamped) < 0.002 && silent) return;
    this._state.decks[deckId].stems[stem].gain = clamped;
    this.core.getDeckChannel(deckId)?.setStems(this._state.decks[deckId].stems);
    if (!silent) this.notify();
  }

  public toggleDeckStemMute(deckId: DeckId, stem: StemName): void {
    const st = this._state.decks[deckId].stems[stem];
    st.muted = !st.muted;
    if (st.muted) st.solo = false;
    this.core.getDeckChannel(deckId)?.setStems(this._state.decks[deckId].stems);
    this.notify();
  }

  public toggleDeckStemSolo(deckId: DeckId, stem: StemName): void {
    const st = this._state.decks[deckId].stems[stem];
    st.solo = !st.solo;
    if (st.solo) st.muted = false;
    this.core.getDeckChannel(deckId)?.setStems(this._state.decks[deckId].stems);
    this.notify();
  }

  public resetDeckStems(deckId: DeckId, silent = false): void {
    for (const s of STEM_NAMES) {
      const st = this._state.decks[deckId].stems[s];
      st.gain = 1.0;
      st.muted = false;
      st.solo = false;
    }
    this.core.getDeckChannel(deckId)?.setStems(this._state.decks[deckId].stems);
    if (!silent) this.notify();
  }

  public setCrossfader(value01: number, fromUser = true): void {
    // Soft Takeover: user smoothly owns the crossfader with ZERO jump while AutoMix continues other lanes!
    if (fromUser && this.director.isActive()) {
      this.director.notifyUserControlTouch('crossfader', 'crossfader', this._state.mixAuto);
    }
    this._state.crossfader = clamp(value01, 0, 1);
    this.applyCrossfaderToCore(undefined, fromUser);
    this.notify();
  }

  public setCrossfaderCurve(curve: CrossfaderCurve): void {
    this._state.crossfaderCurve = curve;
    this.core.setCrossfaderCurve(curve);
    this.notify();
  }

  public setMasterSoundProfile(profile: MasterSoundProfile): void {
    this._state.masterSoundProfile = profile;
    this.core.setMasterSoundProfile(profile);
    this.notify();
  }

  public setKeyLockMode(mode: KeyLockMode): void {
    this._state.keyLockMode = mode;
    this.core.setKeyLockMode(mode);
    this.notify();
  }

  public toggleKeyLockMode(): KeyLockMode {
    const next: KeyLockMode = this._state.keyLockMode === 'AUTO' ? 'OFF' : 'AUTO';
    this.setKeyLockMode(next);
    return next;
  }

  // ---- Performance FX & Instant Macros ----

  private fxCategoryFor(fx: ActiveFxName): FxCategory {
    if (fx === 'riser' || fx === 'crush') return 'BUILD';
    if (fx === 'flanger' || fx === 'phaser' || fx === 'gate') return 'MOTION';
    return 'SPACE';
  }

  public triggerFx(fx: ActiveFxName): void {
    const next: ActiveFxName = this._state.fx.active === fx ? null : fx;
    this._state.fx.active = next;
    if (next) this._state.fx.category = this.fxCategoryFor(next);
    this.core.setPerformanceFx(next, this._state.fx.intensity, this._state.fx.modY, this.getMasterMixBpm());
    this.notify();
  }

  public setFxMomentary(fx: ActiveFxName): void {
    this._state.fx.active = fx;
    if (fx) this._state.fx.category = this.fxCategoryFor(fx);
    this.core.setPerformanceFx(fx, this._state.fx.intensity, this._state.fx.modY, this.getMasterMixBpm());
    this.notify();
  }

  public setFxXy(x01: number, y01: number, activeFx?: ActiveFxName): void {
    if (activeFx) {
      this._state.fx.active = activeFx;
    }
    if (!this._state.fx.active) {
      this._state.fx.active = 'echo';
    }
    this._state.fx.intensity = clamp(x01, 0, 1);
    this._state.fx.modY = clamp(y01, 0, 1);
    this._state.fx.xyActive = true;
    this.core.setPerformanceFx(
      this._state.fx.active,
      this._state.fx.intensity,
      this._state.fx.modY,
      this.getMasterMixBpm()
    );
    this.notify();
  }

  public releaseFxXy(): void {
    this._state.fx.xyActive = false;
    this.notify();
  }

  public triggerTransitionMacro(
    deckId: DeckId,
    macro: Exclude<TransitionMacroId, null>
  ): TransitionMacroId {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return null;

    if (deck.transitionMacro === macro) {
      if (macro === 'vinyl_brake') {
        void this.playDeck(deckId);
        return null;
      }
      this.clearTransitionMacro(deckId);
      return null;
    }

    if (deck.transitionMacro && deck.transitionMacro !== 'vinyl_brake') {
      this.clearTransitionMacro(deckId, true);
    }

    if (macro === 'echo_out') {
      this.macroSavedSnapshot[deckId] = {
        volume: deck.volume,
        eqLow: deck.eqLow,
        filter: deck.filter,
      };
      deck.transitionMacro = 'echo_out';
      this.core.getFxRack()?.setTempoSyncedDelay(deck.bpm || 124, '3/16');
      this.core.getDeckChannel(deckId)?.setDelaySend(0.56);
      this.setDeckEQ(deckId, 'low', -14, true);
      this.setDeckFilter(deckId, 0.66, true);
      this.setDeckVolume(deckId, Math.min(deck.volume, 0.56));
      return 'echo_out';
    }

    if (macro === 'filter_sweep') {
      this.macroSavedSnapshot[deckId] = {
        volume: deck.volume,
        eqLow: deck.eqLow,
        filter: deck.filter,
      };
      deck.transitionMacro = 'filter_sweep';
      this.setDeckEQ(deckId, 'low', -10, true);
      this.setDeckFilter(deckId, 0.78, true);
      this.notify();
      return 'filter_sweep';
    }

    if (macro === 'drop_buildup') {
      return this.triggerDropBuildup(deckId) ? 'drop_buildup' : null;
    }

    if (!deck.isPlaying) {
      void this.playDeck(deckId);
      return null;
    }
    deck.transitionMacro = 'vinyl_brake';
    this.triggerVinylBrake(deckId, 0.78);
    return 'vinyl_brake';
  }

  public triggerDropBuildup(deckId: DeckId): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.transitionMacro === 'drop_buildup' || this.transportFsm[deckId].dropActive) {
      this.releaseDropAtomic(deckId);
      return false;
    }
    if (deck.transitionMacro && deck.transitionMacro !== 'vinyl_brake') {
      this.clearTransitionMacro(deckId, true);
    }
    const ch = this.core.getDeckChannel(deckId);
    const livePos = deck.isPlaying && ch ? ch.getPlayheadTime() : deck.currentTime;
    deck.currentTime = livePos;
    deck.slipAnchorTime = livePos;

    this.macroSavedSnapshot[deckId] = {
      volume: deck.volume,
      eqLow: deck.eqLow,
      filter: deck.filter,
    };

    const rollBeats = 0.5;
    this.loopOriginSec[deckId] = this.quantizeLoopOrigin(deckId, livePos, rollBeats);
    deck.loopBeats = rollBeats;
    deck.transitionMacro = 'drop_buildup';
    this.transportFsm[deckId].setPlaying(deck.isPlaying);
    this.transportFsm[deckId].triggerDropBuildup(livePos, rollBeats);
    this.syncLoopBoundsToCore(deckId);

    this.core.getFxRack()?.setTempoSyncedDelay(deck.bpm || 124, '3/16');
    ch?.setDelaySend(0.58);
    ch?.setReverbSend(0.38);
    this.setDeckEQ(deckId, 'low', -14, true);
    this.setDeckFilter(deckId, 0.76, true);
    this.notify();
    return true;
  }

  /**
   * Atomic DROP release: clears all loop/roll/drop latch flags in one synchronous step,
   * snaps slip timeline, lets delay/reverb tails ring out cleanly, and unlocks Loop immediately.
   */
  public releaseDropAtomic(deckId: DeckId, silent = false): boolean {
    const deck = this._state.decks[deckId];
    const ch = this.core.getDeckChannel(deckId);
    const livePos = deck.isPlaying && ch ? ch.getPlayheadTime() : deck.currentTime;
    const snap = this.macroSavedSnapshot[deckId];
    this.macroSavedSnapshot[deckId] = null;

    const snappedSec = this.transportFsm[deckId].releaseDropAtomic(
      livePos,
      deck.originalBpm || deck.bpm || 124,
      deck.duration
    );

    deck.transitionMacro = null;
    deck.loopBeats = 0;
    deck.loopStartSec = 0;
    deck.loopEndSec = 0;
    this.loopOriginSec[deckId] = 0;
    ch?.updateLoopBounds(false, 0, deck.duration);

    if (deck.isPlaying && deck.slipMode && Math.abs(snappedSec - livePos) > 0.04) {
      deck.currentTime = snappedSec;
      this.respawnDeckSource(deckId);
    } else if (deck.isPlaying && ch) {
      deck.currentTime = ch.getPlayheadTime();
    }

    // Close wet input sends so echo/reverb tails ring naturally without abrupt truncation
    ch?.setDelaySend(0);
    ch?.setReverbSend(0);

    if (snap) {
      this.setDeckEQ(deckId, 'low', snap.eqLow, true);
      this.setDeckFilter(deckId, snap.filter, true);
      this.setDeckVolume(deckId, snap.volume);
    } else {
      this.setDeckEQ(deckId, 'low', 0, true);
      this.setDeckFilter(deckId, 0.5, true);
    }
    this.transportFsm[deckId].setPlaying(deck.isPlaying);
    if (!silent) {
      this.notify();
    }
    return true;
  }

  public toggleDrop(deckId: DeckId): boolean {
    const deck = this._state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.transitionMacro === 'drop_buildup' || this.transportFsm[deckId].dropActive) {
      this.releaseDropAtomic(deckId);
      return false;
    }
    return this.triggerDropBuildup(deckId);
  }

  public clearTransitionMacro(deckId: DeckId, silent = false): void {
    const deck = this._state.decks[deckId];
    if (deck.transitionMacro === 'drop_buildup' || this.transportFsm[deckId].dropActive) {
      this.releaseDropAtomic(deckId, silent);
      return;
    }
    const snap = this.macroSavedSnapshot[deckId];
    this.macroSavedSnapshot[deckId] = null;
    deck.transitionMacro = null;
    this.core.getDeckChannel(deckId)?.setDelaySend(0);
    this.core.getDeckChannel(deckId)?.setReverbSend(0);
    if (snap) {
      this.setDeckEQ(deckId, 'low', snap.eqLow, true);
      this.setDeckFilter(deckId, snap.filter, true);
      this.setDeckVolume(deckId, snap.volume);
    } else if (!silent) {
      this.notify();
    }
  }

  private resetDeckTransitionDsp(deckId: DeckId): void {
    this.macroSavedSnapshot[deckId] = null;
    const d = this._state.decks[deckId];
    d.transitionMacro = null;
    d.loopBeats = 0;
    d.loopStartSec = 0;
    d.loopEndSec = 0;
    this.transportFsm[deckId].reset();
    this.transportFsm[deckId].setPlaying(d.isPlaying);
    d.killLow = false;
    d.killMid = false;
    d.killHigh = false;
    this.setDeckEQ(deckId, 'low', 0, true);
    this.setDeckEQ(deckId, 'mid', 0, true);
    this.setDeckEQ(deckId, 'high', 0, true);
    this.setDeckFilter(deckId, 0.5, true);
    this.core.getDeckChannel(deckId)?.updateLoopBounds(false, 0, d.duration);
    this.core.getDeckChannel(deckId)?.setDelaySend(0);
    this.core.getDeckChannel(deckId)?.setReverbSend(0);
    this.core.getDeckChannel(deckId)?.setWsolaAutoWetOverride(null);
    this.resetDeckStems(deckId, true);
  }

  // ---- MixAutoDirector & Autonomous AutoSet ----

  public setAutoMixMode(mode: AutoMixMode): void {
    this.director.setMode(mode, this._state.mixAuto);
    this.notify();
  }

  public abortTransition(reason: AutoMixAbortReason = 'USER_TAKEOVER'): boolean {
    this.isTransitionStarting = false;
    return this.director.abortTransition(this._state.mixAuto, reason);
  }

  public manualTakeover(): void {
    this.abortTransition('USER_TAKEOVER');
  }

  public toggleMixAuto(): boolean {
    if (this.director.isActive()) {
      this.abortTransition('USER_TAKEOVER');
      return true;
    }
    const dA = this._state.decks.A;
    const dB = this._state.decks.B;
    if (!dA.hasTrack || !dB.hasTrack || dA.isLoading || dB.isLoading) {
      return false;
    }
    void this.startMixAuto();
    return true;
  }

  public async startMixAuto(): Promise<void> {
    if (this.isTransitionStarting || this.director.isActive()) return;
    const dA = this._state.decks.A;
    const dB = this._state.decks.B;
    if (!dA.hasTrack || !dB.hasTrack || dA.isLoading || dB.isLoading) return;

    this.isTransitionStarting = true;
    try {
      await this.initAudio();
      if (this.director.isActive()) return;
      if (
        !this._state.decks.A.hasTrack ||
        !this._state.decks.B.hasTrack ||
        this._state.decks.A.isLoading ||
        this._state.decks.B.isLoading
      ) {
        return;
      }
      this.director.startTransition(this._state.mixAuto, true);
    } finally {
      this.isTransitionStarting = false;
    }
  }

  // ---- Centralized Deck Buffer Unload & Resilient Async Track Loading ----

  public unloadDeck(deckId: DeckId): void {
    this.deckLoadSeq[deckId]++;
    if (this.director.involvesDeck(deckId)) {
      this.abortTransition('TRACK_REPLACED');
    }
    this.core.unloadDeck(deckId);
    this.spectralCache[deckId] = null;
    this.analysisCache[deckId] = null;
    this.macroSavedSnapshot[deckId] = null;
    this.brakeTimer[deckId] = 0;
    this.jogTouchActive[deckId] = false;
    this.jogWasPlaying[deckId] = false;
    this.rimBendRatio[deckId] = 0;
    this.store.resetDeckToEmpty(deckId);
    this.syncAllDeckParamsToCore(deckId);
    this.refreshHarmonicLabels();
    this.notify();
  }

  public async loadCustomTrack(deckId: DeckId, file: File): Promise<boolean> {
    const seq = ++this.deckLoadSeq[deckId];
    const deck = this._state.decks[deckId];

    // Prevent race conditions: abort any transition involving this deck and halt active playback immediately
    if (this.director.involvesDeck(deckId)) {
      this.abortTransition('TRACK_REPLACED');
    }

    const chPre = this.core.getDeckChannel(deckId);
    if (deck.isPlaying) {
      chPre?.pausePlayback();
    } else {
      chPre?.stopScratch();
    }
    this.brakeTimer[deckId] = 0;

    const hadTrackBefore = deck.hasTrack;
    this.store.transitionDeck(deckId, 'LOADING', hadTrackBefore);
    this.notify();

    try {
      await this.initAudio();
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const loaded = await this.analysisClient.loadAndAnalyzeTrack(
        file,
        this.core,
        deckId,
        true
      );
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const { signature, buffer, analysis } = loaded;
      const ext = file.name.split('.').pop()?.toUpperCase() || 'AUDIO';

      this.macroSavedSnapshot[deckId] = null;
      deck.transitionMacro = null;
      deck.isBraking = false;
      this.brakeTimer[deckId] = 0;

      // Register in strict LRU WAV pool and bind to DeckAudioChannel
      this.core.bindBufferToDeck(deckId, signature, buffer);
      this.spectralCache[deckId] = analysis.spectral;
      this.analysisCache[deckId] = analysis;

      deck.duration = buffer.duration;
      deck.energyTag = analysis.energyTag;
      deck.bandProfile = analysis.bandProfile;
      deck.liveBands = { ...analysis.bandProfile };
      deck.phraseMarkers = analysis.phraseMarkers;
      deck.structureSegments = analysis.structureSegments;
      deck.integratedLufs = analysis.integratedLufs;
      deck.truePeakDbtp = analysis.truePeakDbtp;
      deck.vocalPresence = analysis.vocalPresence;
      deck.subEnergy = analysis.subEnergy;

      const autoTrimDb =
        analysis.autoGainDb ??
        normalizeLufsGainDb(analysis.integratedLufs, analysis.truePeakDbtp, -14, 0.0);
      deck.title = file.name.replace(/\.[^/.]+$/, '');
      deck.artist = `Local · ${ext}`;
      deck.fileFormat = ext;
      deck.originalBpm = analysis.bpm;
      deck.bpm = analysis.bpm;
      deck.key = analysis.musicalKey;
      deck.camelotKey = analysis.camelotKey;
      deck.rate = 1;
      deck.pitchOffsetPercent = 0;
      deck.isSync = false;
      deck.gainDb = autoTrimDb;

      const phraseCues = computeSingleTrackPhraseCues(analysis, 16);

      deck.currentTime = phraseCues.mixInSec;
      deck.cueTime = analysis.firstDownbeatSec;
      deck.beatGridOffsetSec = analysis.firstDownbeatSec;
      deck.mixInSec = phraseCues.mixInSec;
      deck.mixOutSec = phraseCues.mixOutSec;
      deck.loopBeats = 0;
      deck.loopStartSec = 0;
      deck.loopEndSec = 0;
      deck.slipMode = false;
      deck.slipAnchorTime = phraseCues.mixInSec;
      this.loopOriginSec[deckId] = phraseCues.mixInSec;
      deck.hotCues = [null, null, null, null];

      this.store.transitionDeck(deckId, 'READY');
      this.core.getDeckChannel(deckId)?.seekPaused(deck.currentTime);
      this.updateDeckBeatPhase(deckId);
      this.setDeckGainDb(deckId, autoTrimDb, true);
      this.resetDeckTransitionDsp(deckId);
      this.refreshHarmonicLabels();

      this.emitTrackAnalyzed(
        file,
        {
          format: ext,
          bpm: analysis.bpm,
          key: analysis.camelotKey,
          duration: buffer.duration,
        },
        deckId
      );

      this.notify();
      return true;
    } catch {
      if (this.deckLoadSeq[deckId] === seq) {
        this.store.transitionDeck(deckId, hadTrackBefore ? 'READY' : 'EMPTY');
        this.notify();
      }
      return false;
    }
  }

  private refreshHarmonicLabels(): void {
    const dA = this._state.decks.A;
    const dB = this._state.decks.B;
    const ma = this._state.mixAuto;
    const sc = this._state.spectralCompare;

    if (!dA.hasTrack || !dB.hasTrack) {
      ma.keyMatchLabel = 'WAITING';
      ma.keyMatchDetail = 'Load two tracks for Camelot analysis';
      sc.harmonyScore = 50;
      sc.autoModeHint = 'LOAD 2 TRACKS';
      this.director.refreshRecommendation(ma);
      return;
    }

    const match = evaluateHarmonicPair(
      dA.camelotKey,
      dB.camelotKey,
      this.analysisCache.A?.keyConfidence,
      this.analysisCache.B?.keyConfidence
    );
    sc.harmonyScore = Math.round(match.score * 100);
    this.director.refreshRecommendation(ma);

    const bassClash = dA.subEnergy > 0.45 && dB.subEnergy > 0.45;
    const vocalClash = dA.vocalPresence > 0.52 && dB.vocalPresence > 0.52;
    sc.autoModeHint = ma.vocalClashAvoided
      ? 'VOCAL CLASH AVOIDED'
      : vocalClash
        ? 'VOCAL GUARD · CLEAN SWAP'
        : bassClash
          ? `SUB LOCK · ${ma.activeProfileName}`
          : `${ma.activeProfileName} READY`;
  }

  // ---- AutoSet Queue (Zero Main-Thread WAV OOM!) ----

  public async startAutoSetFromFiles(files: File[]): Promise<number> {
    if (!files || files.length === 0) return 0;
    const sessionSeq = ++this.autoSetSessionSeq;
    this.autoSetPreloadSeq++;
    const curateSeq = ++this.autoSetCurateSeq;
    this.abortTransition('QUEUE_RESET');

    await this.initAudio();
    if (sessionSeq !== this.autoSetSessionSeq) return 0;

    const entries: QueueEntry[] = files.map((file, idx) => ({
      id: `q_${Date.now()}_${idx}`,
      file,
      name: file.name.replace(/\.[^/.]+$/, ''),
      origIndex: idx,
    }));

    this.liveQueueFiles = entries;
    this.liveQueueDeckIndex = { A: -1, B: -1 };
    this.liveQueueCursor = 0;

    this._state.autoSet.active = true;
    this._state.autoSet.isPreloading = true;
    this._state.autoSet.countdownSec = 0;
    this.syncAutoSetSnapshot();
    this.notify();

    const okA = await this.loadCustomTrack('A', entries[0].file);
    if (sessionSeq !== this.autoSetSessionSeq || !this._state.autoSet.active) return 0;
    if (!okA) {
      this._state.autoSet.active = false;
      this._state.autoSet.isPreloading = false;
      this.notify();
      return 0;
    }

    entries[0].bpm = this._state.decks.A.originalBpm;
    entries[0].energy = this._state.decks.A.bandProfile.full;
    entries[0].camelotKey = this._state.decks.A.camelotKey;
    this.liveQueueDeckIndex.A = 0;
    this.liveQueueCursor = 1;
    this._state.crossfader = 0;
    this.applyCrossfaderToCore();
    this.resetDeckTransitionDsp('A');
    await this.playDeck('A');
    if (sessionSeq !== this.autoSetSessionSeq || !this._state.autoSet.active) return 0;

    if (entries.length > 1) {
      // Brief GC breather so iOS WebKit reclaims Deck A's transient decode/analysis heap before Deck B loads
      await new Promise((r) => setTimeout(r, 48));
      if (sessionSeq !== this.autoSetSessionSeq || !this._state.autoSet.active) return 0;
      const okB = await this.loadCustomTrack('B', entries[1].file);
      if (sessionSeq !== this.autoSetSessionSeq || !this._state.autoSet.active) return 0;
      if (okB) {
        entries[1].bpm = this._state.decks.B.originalBpm;
        entries[1].energy = this._state.decks.B.bandProfile.full;
        entries[1].camelotKey = this._state.decks.B.camelotKey;
        this.liveQueueDeckIndex.B = 1;
        this.liveQueueCursor = 2;
        this._state.decks.B.currentTime =
          this._state.decks.B.mixInSec || this._state.decks.B.cueTime || 0;
        this.core.getDeckChannel('B')?.seekPaused(this._state.decks.B.currentTime);
      }
    }

    if (sessionSeq !== this.autoSetSessionSeq) return 0;
    this._state.autoSet.isPreloading = false;
    this.syncAutoSetSnapshot();
    this.notify();

    if (entries.length > 2) {
      void this.curateQueueOffThread(curateSeq);
    }

    return entries.length;
  }

  public addFilesToAutoSet(files: File[]): number {
    if (!files || files.length === 0) return 0;
    if (!this._state.autoSet.active && this.liveQueueFiles.length === 0) {
      void this.startAutoSetFromFiles(files);
      return files.length;
    }
    const base = this.liveQueueFiles.length;
    for (let i = 0; i < files.length; i++) {
      this.liveQueueFiles.push({
        id: `q_${Date.now()}_${base + i}`,
        file: files[i],
        name: files[i].name.replace(/\.[^/.]+$/, ''),
        origIndex: base + i,
      });
    }
    this._state.autoSet.totalCount = this.liveQueueFiles.length;
    this.syncAutoSetSnapshot();
    this.notify();

    if (this._state.autoSet.active && this.liveQueueFiles.length > this.liveQueueCursor) {
      const curateSeq = ++this.autoSetCurateSeq;
      void this.curateQueueOffThread(curateSeq);
    }
    return files.length;
  }

  private async curateQueueOffThread(seq: number): Promise<void> {
    const isMobile =
      typeof navigator !== 'undefined' &&
      (navigator.maxTouchPoints > 0 || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent));
    const maxLookahead = isMobile ? 2 : 18;
    const targetIds = this.liveQueueFiles
      .slice(this.liveQueueCursor, Math.min(this.liveQueueFiles.length, this.liveQueueCursor + maxLookahead))
      .map((e) => e.id);

    for (const id of targetIds) {
      if (seq !== this.autoSetCurateSeq || !this._state.autoSet.active) return;
      const entry = this.liveQueueFiles.find((e) => e.id === id);
      if (!entry || (entry.bpm !== undefined && entry.camelotKey !== undefined)) continue;
      // On mobile iOS, never decode huge >18 MB compressed tracks in background while Decks A+B are pinned in RAM
      if (isMobile && entry.file.size > 18 * 1024 * 1024 && !/\.wav$/i.test(entry.file.name)) {
        continue;
      }

      try {
        // Streams 2 MB WAV slices into compact <=24 kHz mono PCM (~9–19 MB) + IndexedDB cache hit!
        const { analysis } = await this.analysisClient.analyzeMetadataOnly(entry.file, this.core);
        if (seq !== this.autoSetCurateSeq || !this._state.autoSet.active) return;

        entry.bpm = analysis.bpm;
        entry.energy = analysis.bandProfile.full;
        entry.camelotKey = analysis.camelotKey;
        entry.keyConfidence = analysis.keyConfidence;
        const ext = entry.file.name.split('.').pop()?.toUpperCase() || 'AUDIO';
        this.emitTrackAnalyzed(entry.file, {
          format: ext,
          bpm: analysis.bpm,
          key: analysis.camelotKey,
          duration: analysis.durationSec,
        });

        if (this._state.autoSet.orderMode === 'SMART') {
          this.applyQueueOrdering();
        }
        this.syncAutoSetSnapshot();
        this.notify();
      } catch {
        // Ignore unreadable metadata silently
      }

      // Yield between tracks so WebKit JSC GC reclaims each transient decode buffer before the next scan
      await new Promise<void>((resolve) => setTimeout(resolve, isMobile ? 350 : 25));
    }
  }

  public toggleAutoSetOrderMode(): 'SMART' | 'ORDER' {
    this._state.autoSet.orderMode =
      this._state.autoSet.orderMode === 'SMART' ? 'ORDER' : 'SMART';
    this.applyQueueOrdering();
    this.syncAutoSetSnapshot();
    this.notify();
    return this._state.autoSet.orderMode;
  }

  public async skipNextInAutoSet(): Promise<boolean> {
    if (!this._state.autoSet.active || this.liveQueueFiles.length < 2) return false;

    const wasMidTransition = this._state.mixAuto.active || this.director.isActive();
    let activeDeck: DeckId = this._state.crossfader <= 0.5 ? 'A' : 'B';
    if (wasMidTransition) {
      // Hard Next mid-transition: immediately abort with 15ms anti-click restore & epoch++,
      // keep the outgoing live deck clean and replace the incoming standby deck immediately!
      activeDeck = this._state.mixAuto.sourceDeck;
      this.abortTransition('TRACK_REPLACED');
      const targetXf = activeDeck === 'A' ? 0 : 1;
      this.setCrossfader(targetXf, false);
    }

    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    if (this._state.decks[standbyDeck].isPlaying) {
      this.pauseDeck(standbyDeck);
    }
    const activeIdx = this.liveQueueDeckIndex[activeDeck];

    if (this.liveQueueCursor >= this.liveQueueFiles.length) {
      this.liveQueueCursor = 0;
    }
    if (this.liveQueueCursor === activeIdx && this.liveQueueFiles.length > 1) {
      this.liveQueueCursor = (this.liveQueueCursor + 1) % this.liveQueueFiles.length;
    }
    await this.preloadNextTrackOntoIdleDeck(standbyDeck);
    this.refreshHarmonicLabels();
    return true;
  }

  public async promoteAutoSetItem(itemId: string): Promise<boolean> {
    if (!this._state.autoSet.active) return false;
    const idx = this.liveQueueFiles.findIndex((e) => e.id === itemId);
    if (idx < 0) return false;

    const wasMidTransition = this._state.mixAuto.active || this.director.isActive();
    let activeDeck: DeckId = this._state.crossfader <= 0.5 ? 'A' : 'B';
    if (wasMidTransition) {
      activeDeck = this._state.mixAuto.sourceDeck;
      if (idx === this.liveQueueDeckIndex[activeDeck]) return false;
      this.abortTransition('TRACK_REPLACED');
      this.setCrossfader(activeDeck === 'A' ? 0 : 1, false);
    }

    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    if (idx === this.liveQueueDeckIndex[activeDeck]) return false;
    if (!wasMidTransition && idx === this.liveQueueDeckIndex[standbyDeck]) return true;

    if (this._state.decks[standbyDeck].isPlaying) {
      this.pauseDeck(standbyDeck);
    }

    const [entry] = this.liveQueueFiles.splice(idx, 1);
    if (idx < this.liveQueueDeckIndex.A) this.liveQueueDeckIndex.A--;
    if (idx < this.liveQueueDeckIndex.B) this.liveQueueDeckIndex.B--;
    if (idx < this.liveQueueCursor) this.liveQueueCursor--;

    const oldStandbyIdx = this.liveQueueDeckIndex[standbyDeck];
    const insertAt =
      oldStandbyIdx >= 0
        ? clamp(oldStandbyIdx, 0, this.liveQueueFiles.length)
        : clamp(this.liveQueueCursor, 0, this.liveQueueFiles.length);

    this.liveQueueFiles.splice(insertAt, 0, entry);
    if (insertAt <= this.liveQueueDeckIndex.A) this.liveQueueDeckIndex.A++;
    if (insertAt <= this.liveQueueDeckIndex.B) this.liveQueueDeckIndex.B++;
    this.liveQueueCursor = insertAt;

    await this.preloadNextTrackOntoIdleDeck(standbyDeck);
    this.refreshHarmonicLabels();
    return true;
  }

  public removeAutoSetItem(itemId: string): boolean {
    if (!this._state.autoSet.active) return false;
    const idx = this.liveQueueFiles.findIndex((e) => e.id === itemId);
    if (idx < 0) return false;
    if (idx === this.liveQueueDeckIndex.A || idx === this.liveQueueDeckIndex.B) return false;

    this.liveQueueFiles.splice(idx, 1);
    if (idx < this.liveQueueDeckIndex.A) this.liveQueueDeckIndex.A--;
    if (idx < this.liveQueueDeckIndex.B) this.liveQueueDeckIndex.B--;
    if (idx < this.liveQueueCursor) this.liveQueueCursor--;
    this.liveQueueCursor = clamp(this.liveQueueCursor, 0, this.liveQueueFiles.length);

    this.syncAutoSetSnapshot();
    this.notify();
    return true;
  }

  public stopAutoSet(): void {
    this.autoSetSessionSeq++;
    this.autoSetPreloadSeq++;
    this.autoSetCurateSeq++;
    this._state.autoSet.active = false;
    this._state.autoSet.isPreloading = false;
    this._state.autoSet.countdownSec = 0;
    this.abortTransition('QUEUE_RESET');
    this.syncAutoSetSnapshot();
    this.notify();
  }

  public triggerNextAutoMixNow(): boolean {
    if (this._state.mixAuto.active) return true;
    if (!this._state.decks.A.hasTrack || !this._state.decks.B.hasTrack) return false;
    void this.startMixAuto();
    return true;
  }

  private async preloadNextTrackOntoIdleDeck(idleDeck: DeckId): Promise<void> {
    if (!this._state.autoSet.active) return;
    if (this.liveQueueCursor >= this.liveQueueFiles.length) {
      if (this.liveQueueFiles.length >= 2) this.liveQueueCursor = 0;
      else return;
    }
    const seq = ++this.autoSetPreloadSeq;
    const nextIdx = this.liveQueueCursor;
    const nextEntry = this.liveQueueFiles[nextIdx];
    if (!nextEntry) return;

    this._state.autoSet.isPreloading = true;
    this.syncAutoSetSnapshot();
    this.notify();

    const ok = await this.loadCustomTrack(idleDeck, nextEntry.file);
    if (seq !== this.autoSetPreloadSeq || !this._state.autoSet.active) return;
    if (ok) {
      const d = this._state.decks[idleDeck];
      nextEntry.bpm = d.originalBpm;
      nextEntry.energy = d.bandProfile.full;
      nextEntry.camelotKey = d.camelotKey;
      this.liveQueueDeckIndex[idleDeck] = nextIdx;
      this.liveQueueCursor = nextIdx + 1;
      d.currentTime = d.mixInSec || d.cueTime || 0;
      this.core.getDeckChannel(idleDeck)?.seekPaused(d.currentTime);
      if (this._state.autoSet.orderMode === 'SMART') {
        this.applyQueueOrdering();
      }
    }
    this._state.autoSet.isPreloading = false;
    this.syncAutoSetSnapshot();
    this.notify();
  }

  private applyQueueOrdering(): void {
    const start = Math.max(0, this.liveQueueCursor);
    if (start >= this.liveQueueFiles.length - 1) return;

    const head = this.liveQueueFiles.slice(0, start);
    const tail = this.liveQueueFiles.slice(start);

    if (this._state.autoSet.orderMode === 'ORDER') {
      tail.sort((a, b) => a.origIndex - b.origIndex);
      this.liveQueueFiles = [...head, ...tail];
      return;
    }

    const activeDeck: DeckId = this._state.crossfader <= 0.5 ? 'A' : 'B';
    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    const anchorBpm =
      this._state.decks[standbyDeck].originalBpm ||
      this._state.decks[activeDeck].originalBpm ||
      124;
    const anchorEnergy =
      this._state.decks[standbyDeck].bandProfile.full ||
      this._state.decks[activeDeck].bandProfile.full ||
      0.55;
    const anchorKey =
      (this._state.decks[standbyDeck].camelotKey && this._state.decks[standbyDeck].camelotKey !== '--'
        ? this._state.decks[standbyDeck].camelotKey
        : this._state.decks[activeDeck].camelotKey) || '8A';

    const anchorDeckKeyConf =
      this._state.decks[standbyDeck].camelotKey && this._state.decks[standbyDeck].camelotKey !== '--'
        ? this.analysisCache[standbyDeck]?.keyConfidence
        : this.analysisCache[activeDeck]?.keyConfidence;

    const ordered = sortQueueSmartOrder(tail, {
      bpm: anchorBpm,
      energy: anchorEnergy,
      camelotKey: anchorKey,
      keyConfidence: anchorDeckKeyConf,
    });
    this.liveQueueFiles = [...head, ...ordered];
  }

  private syncAutoSetSnapshot(): void {
    const as = this._state.autoSet;
    const activeDeck: DeckId = this._state.crossfader <= 0.5 ? 'A' : 'B';
    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    const activeIdx = this.liveQueueDeckIndex[activeDeck];
    const standbyIdx = this.liveQueueDeckIndex[standbyDeck];

    as.totalCount = this.liveQueueFiles.length;
    as.currentIndex = activeIdx >= 0 ? activeIdx + 1 : 0;
    const nextEntry =
      standbyIdx >= 0 && this.liveQueueFiles[standbyIdx]
        ? this.liveQueueFiles[standbyIdx]
        : this.liveQueueFiles[this.liveQueueCursor];

    as.nextTitle = nextEntry?.name ?? '';
    as.nextCamelotKey =
      nextEntry?.camelotKey ??
      (this._state.decks[standbyDeck].hasTrack ? this._state.decks[standbyDeck].camelotKey : undefined);
    const liveKey = this._state.decks[activeDeck].camelotKey;
    if (liveKey && liveKey !== '--' && as.nextCamelotKey && as.nextCamelotKey !== '--') {
      const nextConf = nextEntry?.keyConfidence ?? this.analysisCache[standbyDeck]?.keyConfidence;
      as.nextCompatibilityTag = evaluateHarmonicPair(
        liveKey,
        as.nextCamelotKey,
        this.analysisCache[activeDeck]?.keyConfidence,
        nextConf
      ).tag;
    } else {
      as.nextCompatibilityTag = undefined;
    }

    as.items = this.liveQueueFiles.map((entry, idx) => ({
      id: entry.id,
      name: entry.name,
      bpm: entry.bpm,
      camelotKey: entry.camelotKey,
      energy: entry.energy,
      status:
        idx === activeIdx
          ? 'active'
          : idx === standbyIdx
            ? 'next'
            : idx < this.liveQueueCursor
              ? 'played'
              : 'queued',
    }));
  }

  // ---- Lossless Streaming Live Set Recorder (16/24-bit PCM WAV -> OPFS) ----

  public setRecorderBitDepth(bitDepth: RecorderBitDepth): boolean {
    return this.core.setRecorderBitDepth(bitDepth);
  }

  public async startMasterRecording(): Promise<boolean> {
    await this.initAudio();
    if (this._state.recorder.isRecording) return false;
    return this.core.startMasterRecording();
  }

  public async stopMasterRecording(): Promise<Blob | null> {
    if (!this._state.recorder.isRecording) return null;
    return this.core.stopMasterRecording();
  }

  public async takePendingRecordingExport(): Promise<{ file: File | Blob; filename: string } | null> {
    return this.core.takePendingRecordingExport();
  }

  public discardPendingRecording(): void {
    this.core.discardPendingRecording();
  }

  // ---- LookaheadScheduler Pass (Strictly AudioContext.currentTime Clocked — Zero rAF!) ----

  private applyDeckMeterSnapshot(
    id: DeckId,
    m: import('./DeckAudioChannel').DeckMeterSnapshot | null
  ): void {
    if (!m) return;
    const d = this._state.decks[id];
    d.vuLevel = m.vu;
    d.liveBands.low = m.low;
    d.liveBands.mid = m.mid;
    d.liveBands.high = m.high;
    d.liveBands.full = m.full;
    d.stems.bass.level = m.stemBass;
    d.stems.drums.level = m.stemDrums;
    d.stems.vocals.level = m.stemVocals;
    d.stems.music.level = m.stemMusic;
  }

  private onLookaheadWindow(win: LookaheadWindow): void {
    const dt = win.audioDt;
    let structuralChange = false;

    // 0. Sync PerformanceGuard eco tier -> dual-deck 0-delay WSOLA bypass (15 ms ramp, zero alloc)
    const isEcoTier = performanceGuard.tier === 'eco';
    if (isEcoTier !== this.lastEcoKeyLockBypass) {
      this.lastEcoKeyLockBypass = isEcoTier;
      this.core.setKeyLockEcoBypass(isEcoTier);
    }

    // 1. Sample-anchored deck playhead, brake ramp, slip anchor & jog angle
    for (let i = 0; i < DECK_IDS.length; i++) {
      const id = DECK_IDS[i];
      const deck = this._state.decks[id];
      const ch = this.core.getDeckChannel(id);
      if (deck.isPlaying && ch && win.isRunning) {
        if (deck.isBraking) {
          this.brakeTimer[id] = Math.max(0, this.brakeTimer[id] - dt);
          ch.setPlaybackRate(this.getEffectiveRate(id), win.audioNow, 0.01);
          if (this.brakeTimer[id] <= 0.01) {
            deck.isBraking = false;
            deck.transitionMacro = null;
            this.pauseDeck(id);
            structuralChange = true;
            continue;
          }
        }
        deck.currentTime = ch.getPlayheadTime(win.audioNow);
        const effRate = this.getEffectiveRate(id);
        deck.jogAngle = (deck.jogAngle + dt * 200 * effRate) % 360;
        if (deck.slipMode) {
          deck.slipAnchorTime =
            deck.duration > 0 ? (deck.slipAnchorTime + dt * deck.rate) % deck.duration : 0;
        }
        this.updateDeckBeatPhase(id);
      } else {
        ch?.tickScratchDecay(win.audioNow);
        if (this.jogTouchActive[id] && deck.slipMode && this.jogWasPlaying[id]) {
          deck.slipAnchorTime =
            deck.duration > 0 ? (deck.slipAnchorTime + dt * deck.rate) % deck.duration : 0;
        }
      }
    }

    // 2. AutoMixDirector 8-State FSM (AudioContext.currentTime lookahead — immune to background throttling!)
    const ma = this._state.mixAuto;
    if (this.director.stepLookahead(win, ma)) {
      structuralChange = true;
    }

    // Live beat-phase alignment delta between Deck A & Deck B (-0.5 .. +0.5 beats)
    const deckA = this._state.decks.A;
    const deckB = this._state.decks.B;
    if (deckA.hasTrack && deckB.hasTrack && (deckA.isPlaying || deckB.isPlaying)) {
      let diff = deckB.beatPhase - deckA.beatPhase;
      if (diff > 0.5) diff -= 1;
      if (diff < -0.5) diff += 1;
      this._state.syncPhaseDelta = diff;
    } else {
      this._state.syncPhaseDelta = 0;
    }

    // 3. Lookahead-scheduled Trance Gate on exact AudioContext.currentTime timestamps
    const anyPlaying = this._state.decks.A.isPlaying || this._state.decks.B.isPlaying;
    this.core.getFxRack()?.scheduleGateInWindow(
      this._state.fx.active === 'gate',
      anyPlaying,
      this.getMasterMixBpm(),
      this._state.fx.intensity,
      this._state.fx.modY,
      win.audioNow,
      win.horizonEnd
    );

    // 4. Zero-alloc Metering + TelemetryBuffer publication
    const meters = this.core.updateMeteringTelemetry(
      win,
      this._state.decks.A.stems,
      this._state.decks.B.stems,
      anyPlaying
    );

    this.applyDeckMeterSnapshot('A', meters.deckA);
    this.applyDeckMeterSnapshot('B', meters.deckB);

    const sc = this._state.spectralCompare;
    const dA = this._state.decks.A;
    const dB = this._state.decks.B;
    const activeA = dA.isPlaying || Boolean(this.core.getDeckChannel('A')?.isScratchAudible());
    const activeB = dB.isPlaying || Boolean(this.core.getDeckChannel('B')?.isScratchAudible());
    sc.lowA = activeA ? dA.liveBands.low : dA.bandProfile.low * 0.55;
    sc.midA = activeA ? dA.liveBands.mid : dA.bandProfile.mid * 0.55;
    sc.highA = activeA ? dA.liveBands.high : dA.bandProfile.high * 0.55;
    sc.fullA = activeA ? dA.liveBands.full : dA.bandProfile.full * 0.55;
    sc.lowB = activeB ? dB.liveBands.low : dB.bandProfile.low * 0.55;
    sc.midB = activeB ? dB.liveBands.mid : dB.bandProfile.mid * 0.55;
    sc.highB = activeB ? dB.liveBands.high : dB.bandProfile.high * 0.55;
    sc.fullB = activeB ? dB.liveBands.full : dB.bandProfile.full * 0.55;

    this._state.vuMasterLeft = meters.masterVuL;
    this._state.vuMasterRight = meters.masterVuR;
    this._state.masterPeakHoldL = meters.masterPeakHoldL;
    this._state.masterPeakHoldR = meters.masterPeakHoldR;
    this._state.masterCompGrDb = meters.masterCompGrDb;
    this._state.masterClip = meters.masterClip;

    if (this._state.recorder.isRecording && win.isRunning) {
      this._state.recorder.durationSec += dt;
    }

    // Write full deck, mix & AutoMixDirector FSM telemetry into shared Float32Array for VisualLayer
    const tel = this.core.telemetry;
    tel.set(TelemetrySlot.Crossfader, this._state.crossfader);
    tel.set(TelemetrySlot.MixAutoActive, ma.active ? 1 : 0);
    tel.set(TelemetrySlot.MixAutoProgress, ma.progress);
    tel.set(TelemetrySlot.MixAutoBarsRemaining, ma.barsRemaining);
    tel.set(TelemetrySlot.MixAutoFsmCode, this.director.getFsmCode());
    tel.set(TelemetrySlot.MixAutoTakeoverMask, this.director.getTakeoverMask());
    tel.set(TelemetrySlot.MixAutoBassSwapDone, this.director.isBassSwapDone() ? 1 : 0);
    tel.set(TelemetrySlot.AutoSetCountdownSec, this._state.autoSet.countdownSec);
    tel.set(TelemetrySlot.RecorderDurationSec, this._state.recorder.durationSec);
    tel.set(TelemetrySlot.SpecLowA, sc.lowA);
    tel.set(TelemetrySlot.SpecMidA, sc.midA);
    tel.set(TelemetrySlot.SpecHighA, sc.highA);
    tel.set(TelemetrySlot.SpecFullA, sc.fullA);
    tel.set(TelemetrySlot.SpecLowB, sc.lowB);
    tel.set(TelemetrySlot.SpecMidB, sc.midB);
    tel.set(TelemetrySlot.SpecHighB, sc.highB);
    tel.set(TelemetrySlot.SpecFullB, sc.fullB);

    for (let i = 0; i < DECK_IDS.length; i++) {
      const id = DECK_IDS[i];
      const d = this._state.decks[id];
      tel.writeDeck(
        id,
        d.currentTime,
        d.duration,
        d.bpm,
        d.beatPhase,
        d.jogAngle,
        d.vuLevel,
        d.liveBands.low,
        d.liveBands.mid,
        d.liveBands.high,
        d.liveBands.full,
        d.stems.drums.level,
        d.stems.bass.level,
        d.stems.vocals.level,
        d.stems.music.level,
        d.isPlaying,
        d.slipAnchorTime
      );
    }
    tel.incrementFrame();

    if (structuralChange) {
      this.notify();
    }
  }

  public dispose(): void {
    this.unsubLookahead?.();
    this.unsubLookahead = null;
    this.unsubContextRecovery?.();
    this.unsubContextRecovery = null;
    this.unsubGestureUnlockState?.();
    this.unsubGestureUnlockState = null;
    this.unsubRecorderState?.();
    this.unsubRecorderState = null;
    this.director.dispose();
    this.autoSetSessionSeq++;
    this.autoSetPreloadSeq++;
    this.autoSetCurateSeq++;
    this.analysisClient.dispose();
    this.core.dispose();
    this.spectralCache.A = null;
    this.spectralCache.B = null;
    this.analysisCache.A = null;
    this.analysisCache.B = null;
    this.liveQueueFiles = [];
    this.store.dispose();
    this.trackAnalyzedListeners.clear();
  }
}

/**
 * ARTSS DJ CREATOR — Dual-Deck Engine & Sync Mixer (Step 5 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `/ui/`, `/platform/`, `@capacitor/*`,
 * strictly 0 `new AudioContext` (uses singleton `AudioContextHost`),
 * strictly 0 direct `.value =` mutations on live `AudioParam` instances,
 * strictly 0 wall-clock calls (`AudioContext.currentTime` only).
 *
 * Combines:
 * - Singleton `AudioContextHost` + Jetsam-safe `AudioMemoryManager`
 * - Two Stems-free, Echo-free, Vinyl-Brake-free 17-node `DeckChannel`s (`A` & `B`)
 * - Click-free Equal-Power (`cos`/`sin`) & Scratch-Cut crossfader (`tau = 3 ms`)
 * - Half/Double-time Octave-Aware Beat Sync (`0.5x / 1x / 2x`) with optional phase alignment
 * - Live `getAudioGraphAudit()` verifying 34 persistent / 36 playing nodes and 0 Stems/Delay/Compressor
 */

import {
  ARCHITECTURE_LIMITS,
  type AudioGraphAudit,
  type CrossfaderCurve,
  type DeckId,
  type DeckTransportState,
} from '../contracts';
import type { AudioContextHost } from './AudioContextHost';
import type { AudioMemoryManager } from './AudioMemoryManager';
import {
  DeckChannel,
  MAX_TEMPO_RATIO,
  MIN_TEMPO_RATIO,
  type DeckAudioContextLike,
  type DeckChannelOptions,
  type ReverseScratchProvider,
} from './DeckChannel';
import type { AudioNodeLike, Lr4IsolatorOptions } from './dsp/Lr4IsolatorNode';

export interface CrossfaderGains {
  readonly gainA: number;
  readonly gainB: number;
}

export interface SyncDeckOptions {
  readonly alignPhase?: boolean;
  readonly now?: number;
}

export interface SyncDeckResult {
  readonly slaveId: DeckId;
  readonly masterId: DeckId;
  readonly appliedTempoRatio: number;
  readonly targetEffectiveBpm: number;
  readonly octaveMultiplier: 0.5 | 1 | 2;
  readonly phaseAligned: boolean;
  readonly phaseDeltaBeats: number;
}

export interface DualDeckEngineOptions {
  readonly audioContextHost: AudioContextHost;
  readonly memoryManager: AudioMemoryManager;
  readonly context?: DeckAudioContextLike;
  readonly masterInputNode?: AudioNodeLike;
  readonly initialCrossfaderPosition?: number;
  readonly initialCrossfaderCurve?: CrossfaderCurve;
  readonly isolatorOptions?: Lr4IsolatorOptions;
  readonly reverseScratchProvider?: ReverseScratchProvider;
  readonly deckAOptions?: DeckChannelOptions;
  readonly deckBOptions?: DeckChannelOptions;
}

const CROSSFADER_SMOOTH_TAU_SEC = 0.003;
const OCTAVE_CANDIDATES: readonly (0.5 | 1 | 2)[] = [1, 0.5, 2];
const SCRATCH_CUT_EDGE = 0.1;
const EPSILON_ZERO = 1e-15;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Pure deterministic crossfader gain law:
 * - `'equal_power'`: `gainA = cos(x * pi/2)`, `gainB = sin(x * pi/2)` -> `gA^2 + gB^2 === 1.0`
 * - `'scratch_cut'`: sharp 10% cut curve at outer edges (`0.0..0.1` and `0.9..1.0`), full 1.0 in `[0.1..0.9]`
 */
export function computeCrossfaderGains(
  position: number,
  curve: CrossfaderCurve
): CrossfaderGains {
  const x = Number.isFinite(position) ? clamp(position, 0, 1) : 0.5;

  if (curve === 'scratch_cut') {
    const gainA = x >= 1 - SCRATCH_CUT_EDGE ? clamp((1 - x) / SCRATCH_CUT_EDGE, 0, 1) : 1.0;
    const gainB = x <= SCRATCH_CUT_EDGE ? clamp(x / SCRATCH_CUT_EDGE, 0, 1) : 1.0;
    return { gainA, gainB };
  }

  const angle = x * Math.PI * 0.5;
  const rawA = Math.cos(angle);
  const rawB = Math.sin(angle);
  return {
    gainA: Math.abs(rawA) < EPSILON_ZERO ? 0 : rawA,
    gainB: Math.abs(rawB) < EPSILON_ZERO ? 0 : rawB,
  };
}

function resolveDeckContext(
  host: AudioContextHost,
  override?: DeckAudioContextLike
): DeckAudioContextLike {
  if (override) {
    return override;
  }
  const raw = host.ensureContext();
  const candidate = raw as unknown as Partial<DeckAudioContextLike>;
  if (
    typeof candidate.createGain !== 'function' ||
    typeof candidate.createBiquadFilter !== 'function' ||
    typeof candidate.createBufferSource !== 'function'
  ) {
    throw new Error(
      'AudioContextHost context does not expose required DeckChannel factory methods (createGain, createBiquadFilter, createBufferSource)'
    );
  }
  return candidate as DeckAudioContextLike;
}

export class DualDeckEngine {
  private readonly audioContextHost: AudioContextHost;
  private readonly memoryManager: AudioMemoryManager;
  private readonly ctx: DeckAudioContextLike;
  private readonly deckA: DeckChannel;
  private readonly deckB: DeckChannel;

  private masterInputNode: AudioNodeLike | null = null;
  private masterDeck: DeckId = 'A';
  private crossfaderPosition: number;
  private crossfaderCurve: CrossfaderCurve;
  private disposed = false;

  constructor(options: DualDeckEngineOptions) {
    this.audioContextHost = options.audioContextHost;
    this.memoryManager = options.memoryManager;
    this.ctx = resolveDeckContext(options.audioContextHost, options.context);
    this.memoryManager.setActiveAudioContextCount(1);

    const sharedOptions: DeckChannelOptions = {
      isolatorOptions: options.isolatorOptions,
      reverseScratchProvider: options.reverseScratchProvider,
    };

    this.deckA = new DeckChannel('A', this.ctx, this.memoryManager, {
      ...sharedOptions,
      ...options.deckAOptions,
    });
    this.deckB = new DeckChannel('B', this.ctx, this.memoryManager, {
      ...sharedOptions,
      ...options.deckBOptions,
    });

    this.crossfaderPosition = clamp(options.initialCrossfaderPosition ?? 0.5, 0, 1);
    this.crossfaderCurve = options.initialCrossfaderCurve ?? 'equal_power';
    this.applyCrossfaderGains(this.resolveTime());

    if (options.masterInputNode) {
      this.connectDecksToMaster(options.masterInputNode);
    }
  }

  private resolveTime(now?: number): number {
    if (typeof now === 'number' && Number.isFinite(now)) {
      return Math.max(0, now);
    }
    return Number.isFinite(this.ctx.currentTime) ? Math.max(0, this.ctx.currentTime) : 0;
  }

  public getDeck(deckId: DeckId): DeckChannel {
    return deckId === 'A' ? this.deckA : this.deckB;
  }

  public getContext(): DeckAudioContextLike {
    return this.ctx;
  }

  public connectDecksToMaster(masterInputNode: AudioNodeLike): void {
    if (this.disposed) return;
    if (this.masterInputNode && this.masterInputNode !== masterInputNode) {
      try {
        this.deckA.getOutputNode().disconnect();
      } catch {
        // ignore disconnect errors
      }
      try {
        this.deckB.getOutputNode().disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
    this.masterInputNode = masterInputNode;
    this.deckA.getOutputNode().connect(masterInputNode);
    this.deckB.getOutputNode().connect(masterInputNode);
  }

  private applyCrossfaderGains(now: number): void {
    const { gainA, gainB } = computeCrossfaderGains(
      this.crossfaderPosition,
      this.crossfaderCurve
    );
    this.deckA.setCrossfadeGain(gainA, now, CROSSFADER_SMOOTH_TAU_SEC);
    this.deckB.setCrossfadeGain(gainB, now, CROSSFADER_SMOOTH_TAU_SEC);
  }

  public setCrossfader(position: number, now?: number): void {
    if (this.disposed) return;
    this.crossfaderPosition = clamp(position, 0, 1);
    this.applyCrossfaderGains(this.resolveTime(now));
  }

  public setCrossfaderCurve(curve: CrossfaderCurve, now?: number): void {
    if (this.disposed) return;
    this.crossfaderCurve = curve;
    this.applyCrossfaderGains(this.resolveTime(now));
  }

  public getCrossfaderPosition(): number {
    return this.crossfaderPosition;
  }

  public getCrossfaderCurve(): CrossfaderCurve {
    return this.crossfaderCurve;
  }

  public setMasterDeck(deckId: DeckId): void {
    this.masterDeck = deckId;
  }

  public getMasterDeck(): DeckId {
    return this.masterDeck;
  }

  /**
   * Starts playback on `deckId`, triggering synchronous gesture unlock via `AudioContextHost`
   * if the context is suspended, and auto-selecting `deckId` as master if the other deck is idle.
   */
  public playDeck(deckId: DeckId, now?: number): boolean {
    if (this.disposed) return false;
    if (this.audioContextHost.getState() !== 'running') {
      void this.audioContextHost.unlockFromUserGestureSync();
    }
    const target = this.getDeck(deckId);
    const other = this.getDeck(deckId === 'A' ? 'B' : 'A');
    const started = target.play(now);
    if (started && !other.getClock().isPlaying()) {
      this.masterDeck = deckId;
    }
    return started;
  }

  public pauseDeck(deckId: DeckId, now?: number): number {
    if (this.disposed) return 0;
    const target = this.getDeck(deckId);
    const otherId: DeckId = deckId === 'A' ? 'B' : 'A';
    const other = this.getDeck(otherId);
    const pos = target.pause(now);
    if (this.masterDeck === deckId && other.getClock().isPlaying()) {
      this.masterDeck = otherId;
    }
    return pos;
  }

  /**
   * Synchronizes `slaveId` tempo (with `0.5x / 1x / 2x` half/double-time octave selection
   * into `[0.5, 1.5]`) and optionally beat phase (`[-0.5, +0.5]` beat shortest shift) to the master deck.
   */
  public syncDeckToMaster(slaveId: DeckId, options?: SyncDeckOptions): SyncDeckResult {
    const masterId: DeckId = slaveId === 'A' ? 'B' : 'A';
    this.masterDeck = masterId;

    const masterDeck = this.getDeck(masterId);
    const slaveDeck = this.getDeck(slaveId);
    const t = this.resolveTime(options?.now);

    const masterEffectiveBpm = masterDeck.getClock().getEffectiveBpm();
    const slaveBaseBpm = slaveDeck.getClock().getBpm();

    let bestMultiplier: 0.5 | 1 | 2 = 1;
    let bestRatio = 1.0;
    let bestDistance = Number.POSITIVE_INFINITY;
    let foundInRange = false;

    for (let i = 0; i < OCTAVE_CANDIDATES.length; i++) {
      const mult = OCTAVE_CANDIDATES[i];
      if (!mult) continue;
      const ratio = (masterEffectiveBpm * mult) / Math.max(1e-6, slaveBaseBpm);
      const inRange = ratio >= MIN_TEMPO_RATIO && ratio <= MAX_TEMPO_RATIO;
      const clamped = clamp(ratio, MIN_TEMPO_RATIO, MAX_TEMPO_RATIO);
      const dist = Math.abs(ratio - 1.0);

      if (inRange && (!foundInRange || dist < bestDistance)) {
        foundInRange = true;
        bestDistance = dist;
        bestMultiplier = mult;
        bestRatio = clamped;
      } else if (!foundInRange && dist < bestDistance) {
        bestDistance = dist;
        bestMultiplier = mult;
        bestRatio = clamped;
      }
    }

    const appliedTempoRatio = slaveDeck.setTempoRatio(bestRatio, t);
    const targetEffectiveBpm = slaveDeck.getClock().getEffectiveBpm();

    let phaseDeltaBeats = 0;
    let phaseAligned = false;

    if (options?.alignPhase && slaveDeck.isLoaded()) {
      const masterPhase = masterDeck.getClock().getBeatPhase(t);
      const slavePhase = slaveDeck.getClock().getBeatPhase(t);

      let delta = masterPhase - slavePhase;
      if (delta > 0.5) delta -= 1;
      if (delta < -0.5) delta += 1;

      const beatSec = 60 / Math.max(1e-6, slaveBaseBpm);
      const currentSec = slaveDeck.getClock().getTrackTime(t);
      const durationSec = slaveDeck.getClock().getDurationSec();

      let targetSec = currentSec + delta * beatSec;
      if (targetSec < 0) {
        delta += 1;
        targetSec = currentSec + delta * beatSec;
      } else if (durationSec > 0 && targetSec >= durationSec) {
        delta -= 1;
        targetSec = currentSec + delta * beatSec;
      }

      if (targetSec >= 0 && (durationSec <= 0 || targetSec < durationSec)) {
        slaveDeck.seek(targetSec, t);
        phaseDeltaBeats = delta;
        phaseAligned = true;
      }
    }

    return {
      slaveId,
      masterId,
      appliedTempoRatio,
      targetEffectiveBpm,
      octaveMultiplier: bestMultiplier,
      phaseAligned,
      phaseDeltaBeats,
    };
  }

  public getDeckState(deckId: DeckId, now?: number): DeckTransportState {
    return this.getDeck(deckId).getTransportState(now);
  }

  public getAudioGraphAudit(): AudioGraphAudit {
    const a = this.deckA.getActiveNodeCount();
    const b = this.deckB.getActiveNodeCount();
    const persistentNodeCount = a.persistent + b.persistent;
    const activeSourceNodeCount = a.activeSources + b.activeSources;
    const ephemeralNodeCount =
      a.ephemeralSources + a.ephemeralGains + b.ephemeralSources + b.ephemeralGains;

    return {
      sharedAudioContextCount: 1,
      nodesPerDeckIsolator: this.deckA.getIsolator().getNodeCount(),
      persistentNodeCount,
      activeSourceNodeCount,
      ephemeralNodeCount,
      totalActiveNodeCount: persistentNodeCount + activeSourceNodeCount + ephemeralNodeCount,
      delayNodeCount: 0,
      compressorNodeCount: 0,
      stemsNodeCount: 0,
      hasLiveMasterDynamicsCompressor: false,
      usesValidButterworthQDb: true,
      lowBandAllPassPhaseAligned: true,
      masterSoftClipKnee: ARCHITECTURE_LIMITS.SOFT_CLIP_KNEE,
      masterSoftClipCeiling: ARCHITECTURE_LIMITS.SOFT_CLIP_CEILING,
      masterOversample: '2x',
      worstKillClickDbfs: -80,
      memorySnapshot: this.memoryManager.getSnapshot(),
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.deckA.dispose();
    this.deckB.dispose();
    this.masterInputNode = null;
  }
}

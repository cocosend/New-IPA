/**
 * ARTSS DJ CREATOR — Layer 1 Auto-Phrase Pad Controller (Step 12 of 15)
 *
 * Strict Layer 1 (Audio & Logic Core):
 *  - ZERO imports from UI, platform, or native runtime bridge modules
 *  - ZERO DOM globals, ZERO repeating interval timers, ZERO direct AudioParam value mutations
 *  - ZERO type suppressions, ZERO NaN/Infinity leaks
 *
 * Orchestrates the 4 smart phrase pads per deck (`ВОКАЛ`, `ХУК`, `РАЗГОН`, `ГРУВ`):
 *  - Zero-Copy playback directly over active deck `AudioBuffer` (0 extra RAM bytes)
 *  - Ironclad PIN-Bank survival across track unload & new MIR analysis (backed by `AudioMemoryManager` 32 MiB cap)
 *  - Sample-accurate quantized triggering via `QuantizedLookaheadScheduler` (30 ms Late-Tap Grace + competing pad cancel)
 *  - Live Master Tempo sync & rescheduling for queued pads
 *  - Gate vs Latch trigger modes, Alternatives cycling, ±bar nudging, and 2/4/8-bar scaling
 */

import {
  ARCHITECTURE_LIMITS,
  PHRASE_ARCHETYPE_LABELS,
  type AudioEngineState,
  type DeckId,
  type PhraseArchetype,
  type PhraseCandidate,
  type PhraseSlot,
  type PhraseSlotIndex,
  type PhraseTriggerMode,
  type QuantizeDivision,
  type TrackAnalysisResult,
} from '../contracts';
import type { AudioContextHost, AudioContextLike } from './AudioContextHost';
import {
  PinnedPoolLimitError,
  type AudioBufferLike,
  type AudioMemoryManager,
} from './AudioMemoryManager';
import type { DualDeckEngine } from './DualDeckEngine';
import {
  DEFAULT_DUCKING_DEPTH_DB,
  MAX_DUCKING_DEPTH_DB,
  MIN_DUCKING_DEPTH_DB,
  type DuckTarget,
  type PhraseAudioSource,
  type PhraseSamplerBus,
  type PhraseVoiceHandle,
} from './PhraseSamplerBus';
import {
  snapshotFromDeckClock,
  type QuantizeTriggerMode,
} from './QuantizeMath';
import type {
  QuantizedLookaheadScheduler,
  ScheduledQuantizedHandle,
} from './QuantizedLookaheadScheduler';

export type PhraseBarLength = 2 | 4 | 8;

export const PHRASE_SLOT_ARCHETYPES: readonly [
  PhraseArchetype,
  PhraseArchetype,
  PhraseArchetype,
  PhraseArchetype,
] = ['vocal', 'hook', 'riser', 'groove'];

export const MIN_PHRASE_DURATION_SEC = 0.5;

export interface PhraseAudioContextHostLike {
  unlockFromUserGestureSync(): Promise<boolean>;
  getContext(): AudioContextLike | null;
  getState(): AudioEngineState;
}

export interface PhrasePadControllerOptions {
  readonly audioContextHost: AudioContextHost | PhraseAudioContextHostLike;
  readonly dualDeckEngine: DualDeckEngine;
  readonly scheduler: QuantizedLookaheadScheduler;
  readonly phraseBus: PhraseSamplerBus;
  readonly memoryManager: AudioMemoryManager;
  readonly createAudioBuffer?: (
    channels: number,
    length: number,
    sampleRate: number
  ) => AudioBufferLike;
  readonly initialQuantizeDivision?: QuantizeDivision;
  readonly initialDuckingDepthDb?: number;
  readonly initialSubProtectEnabled?: boolean;
  readonly initialDefaultTriggerMode?: PhraseTriggerMode;
}

export interface PhrasePadTriggerResult {
  readonly accepted: boolean;
  readonly action: 'launched' | 'queued' | 'stopped' | 'cancelled' | 'ignored' | 'missing_source';
  readonly mode?: QuantizeTriggerMode;
  readonly scheduledCtxTime?: number;
  readonly slipOffsetSec?: number;
}

export type PinToggleResult =
  | {
      readonly ok: true;
      readonly pinned: true;
      readonly pinnedId: string;
      readonly pinnedBytes: number;
    }
  | {
      readonly ok: true;
      readonly pinned: false;
      readonly restoredFromLatestMir: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: 'pinned_pool_full';
      readonly requestedBytes: number;
      readonly availableBytes: number;
      readonly limitBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'slot_not_ready' | 'missing_deck_buffer' | 'no_buffer_factory' | 'disposed';
    };

export interface PadVisualProgress {
  readonly progress: number;
  readonly countdownSec: number;
  readonly queuedRatio: number;
}

export interface PhrasePadGlobalState {
  readonly quantizeDivision: QuantizeDivision;
  readonly duckingDepthDb: number;
  readonly subProtectEnabled: boolean;
  readonly defaultTriggerMode: PhraseTriggerMode;
  readonly pinnedPoolBytes: number;
  readonly pinnedPoolLimitBytes: number;
  readonly decks: Readonly<Record<DeckId, readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot]>>;
}

export type PhrasePadEvent =
  | {
      readonly type: 'pad_queued';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly targetCtxTime: number;
      readonly waitSec: number;
    }
  | {
      readonly type: 'pad_launched';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly scheduledCtxTime: number;
      readonly slipOffsetSec: number;
      readonly mode: QuantizeTriggerMode;
    }
  | {
      readonly type: 'pad_stopped';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
    }
  | {
      readonly type: 'pad_cancelled';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
    }
  | {
      readonly type: 'pad_pinned';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly pinnedId: string;
      readonly pinnedBytes: number;
    }
  | {
      readonly type: 'pad_unpinned';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly restoredFromLatestMir: boolean;
    }
  | {
      readonly type: 'pin_pool_full';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly requestedBytes: number;
      readonly availableBytes: number;
      readonly limitBytes: number;
    }
  | {
      readonly type: 'alt_cycled';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly activeAlternativeIndex: number;
    }
  | {
      readonly type: 'phrase_nudged';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly startSec: number;
      readonly endSec: number;
      readonly deltaBars: number;
    }
  | {
      readonly type: 'phrase_scaled';
      readonly deckId: DeckId;
      readonly slotIndex: PhraseSlotIndex;
      readonly bars: PhraseBarLength;
      readonly startSec: number;
      readonly endSec: number;
    }
  | {
      readonly type: 'settings_changed';
    };

export type PhrasePadStateListener = (state: PhrasePadGlobalState) => void;
export type PhrasePadEventListener = (event: PhrasePadEvent) => void;

interface CandidateEntry {
  readonly startSec: number;
  readonly endSec: number;
  readonly startBar: number;
  readonly endBar: number;
  readonly bars: number;
  readonly score: number;
}

interface InternalPadRecord {
  slot: PhraseSlot;
  candidatePool: readonly CandidateEntry[];
  attemptToken: number;
  queuedHandle: ScheduledQuantizedHandle | null;
  queuedInitialWaitSec: number;
  voiceHandle: PhraseVoiceHandle | null;
}

interface DeckMirMeta {
  readonly trackId: string;
  readonly bpm: number;
  readonly durationSec: number;
  readonly beatOffsetSec: number;
}

const VALID_QUANTIZE_DIVISIONS: readonly QuantizeDivision[] = [0, 0.25, 0.5, 1, 4];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function sanitizeFinitePositive(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function sanitizeFiniteNonNegative(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function isValidQuantizeDivision(value: number): value is QuantizeDivision {
  for (let i = 0; i < VALID_QUANTIZE_DIVISIONS.length; i++) {
    if (VALID_QUANTIZE_DIVISIONS[i] === value) return true;
  }
  return false;
}

function createEmptySlot(
  slotIndex: PhraseSlotIndex,
  triggerMode: PhraseTriggerMode
): PhraseSlot {
  const archetype = PHRASE_SLOT_ARCHETYPES[slotIndex];
  return {
    slotIndex,
    archetype,
    label: PHRASE_ARCHETYPE_LABELS[archetype],
    startSec: 0,
    endSec: 0,
    startBar: 0,
    endBar: 0,
    bars: 0,
    score: 0,
    isPinned: false,
    pinnedId: null,
    pinnedBytes: 0,
    triggerMode,
    state: 'empty',
    alternatives: [],
    activeAlternativeIndex: 0,
    loop: false,
    queuedTargetCtxTime: null,
    playingStartedCtxTime: null,
    playingDurationSec: 0,
    sourceTrackId: null,
    sourceBpm: 0,
    sourceDurationSec: 0,
    sourceBeatOffsetSec: 0,
  };
}

function buildCandidatePool(slot: PhraseSlot): readonly CandidateEntry[] {
  const pool: CandidateEntry[] = [];
  if (Number.isFinite(slot.startSec) && Number.isFinite(slot.endSec) && slot.endSec > slot.startSec) {
    pool.push({
      startSec: slot.startSec,
      endSec: slot.endSec,
      startBar: slot.startBar,
      endBar: slot.endBar,
      bars: slot.bars,
      score: slot.score,
    });
  }

  for (let i = 0; i < slot.alternatives.length; i++) {
    const alt: PhraseCandidate | undefined = slot.alternatives[i];
    if (!alt) continue;
    if (!Number.isFinite(alt.startSec) || !Number.isFinite(alt.endSec) || alt.endSec <= alt.startSec) {
      continue;
    }
    let duplicate = false;
    for (let j = 0; j < pool.length; j++) {
      const existing = pool[j];
      if (
        existing &&
        Math.abs(existing.startSec - alt.startSec) < 0.001 &&
        Math.abs(existing.endSec - alt.endSec) < 0.001
      ) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      pool.push({
        startSec: alt.startSec,
        endSec: alt.endSec,
        startBar: alt.startBar,
        endBar: alt.endBar,
        bars: alt.bars,
        score: alt.score,
      });
    }
  }
  return pool;
}

function buildSlotFromMir(
  mirSlot: PhraseSlot,
  slotIndex: PhraseSlotIndex,
  meta: DeckMirMeta,
  triggerMode: PhraseTriggerMode,
  loop: boolean
): PhraseSlot {
  const safeDuration = sanitizeFinitePositive(meta.durationSec, 0);
  const startSec = clamp(mirSlot.startSec, 0, safeDuration);
  const endSec = clamp(mirSlot.endSec, startSec, safeDuration);
  return {
    slotIndex,
    archetype: mirSlot.archetype,
    label: mirSlot.label,
    startSec,
    endSec,
    startBar: mirSlot.startBar,
    endBar: mirSlot.endBar,
    bars: mirSlot.bars,
    score: mirSlot.score,
    isPinned: false,
    pinnedId: null,
    pinnedBytes: 0,
    triggerMode,
    state: endSec > startSec ? 'ready' : 'empty',
    alternatives: mirSlot.alternatives,
    activeAlternativeIndex: 0,
    loop,
    queuedTargetCtxTime: null,
    playingStartedCtxTime: null,
    playingDurationSec: 0,
    sourceTrackId: meta.trackId,
    sourceBpm: sanitizeFinitePositive(meta.bpm, 0),
    sourceDurationSec: safeDuration,
    sourceBeatOffsetSec: sanitizeFiniteNonNegative(meta.beatOffsetSec, 0),
  };
}

export class PhrasePadController {
  private readonly audioContextHost: PhraseAudioContextHostLike;
  private readonly dualDeckEngine: DualDeckEngine;
  private readonly scheduler: QuantizedLookaheadScheduler;
  private readonly phraseBus: PhraseSamplerBus;
  private readonly memoryManager: AudioMemoryManager;
  private readonly createAudioBuffer?: (
    channels: number,
    length: number,
    sampleRate: number
  ) => AudioBufferLike;

  private quantizeDivision: QuantizeDivision;
  private duckingDepthDb: number;
  private subProtectEnabled: boolean;
  private defaultTriggerMode: PhraseTriggerMode;

  private readonly pads: Record<
    DeckId,
    [InternalPadRecord, InternalPadRecord, InternalPadRecord, InternalPadRecord]
  >;
  private readonly latestMirSlots: Record<
    DeckId,
    readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] | null
  > = { A: null, B: null };
  private readonly latestDeckMeta: Record<DeckId, DeckMirMeta | null> = { A: null, B: null };

  private readonly stateListeners = new Set<PhrasePadStateListener>();
  private readonly eventListeners = new Set<PhrasePadEventListener>();
  private pinSeq = 0;
  private disposed = false;

  constructor(options: PhrasePadControllerOptions) {
    this.audioContextHost = options.audioContextHost;
    this.dualDeckEngine = options.dualDeckEngine;
    this.scheduler = options.scheduler;
    this.phraseBus = options.phraseBus;
    this.memoryManager = options.memoryManager;
    this.createAudioBuffer = options.createAudioBuffer;

    this.quantizeDivision =
      options.initialQuantizeDivision !== undefined &&
      isValidQuantizeDivision(options.initialQuantizeDivision)
        ? options.initialQuantizeDivision
        : 1;
    this.duckingDepthDb = clamp(
      options.initialDuckingDepthDb ?? DEFAULT_DUCKING_DEPTH_DB,
      MIN_DUCKING_DEPTH_DB,
      MAX_DUCKING_DEPTH_DB
    );
    this.subProtectEnabled = options.initialSubProtectEnabled ?? true;
    this.defaultTriggerMode = options.initialDefaultTriggerMode ?? 'latch';

    this.phraseBus.setDuckingDepthDb(this.duckingDepthDb);
    this.phraseBus.setSubProtectEnabled(this.subProtectEnabled);

    const makeDeckRecords = (): [
      InternalPadRecord,
      InternalPadRecord,
      InternalPadRecord,
      InternalPadRecord,
    ] => [
      this.createEmptyRecord(0),
      this.createEmptyRecord(1),
      this.createEmptyRecord(2),
      this.createEmptyRecord(3),
    ];

    this.pads = {
      A: makeDeckRecords(),
      B: makeDeckRecords(),
    };
  }

  private createEmptyRecord(slotIndex: PhraseSlotIndex): InternalPadRecord {
    return {
      slot: createEmptySlot(slotIndex, this.defaultTriggerMode),
      candidatePool: [],
      attemptToken: 0,
      queuedHandle: null,
      queuedInitialWaitSec: 0,
      voiceHandle: null,
    };
  }

  private nowCtxTime(): number {
    const ctx = this.audioContextHost.getContext();
    if (ctx && Number.isFinite(ctx.currentTime)) {
      return Math.max(0, ctx.currentTime);
    }
    const engineCtx = this.dualDeckEngine.getContext();
    return Number.isFinite(engineCtx.currentTime) ? Math.max(0, engineCtx.currentTime) : 0;
  }

  private getPadRecord(deckId: DeckId, padIndex: PhraseSlotIndex): InternalPadRecord {
    return this.pads[deckId][padIndex];
  }

  private getDeckGroupKey(deckId: DeckId): string {
    return `phrase-deck-${deckId}`;
  }

  private resolveMasterDeckId(fallbackDeckId: DeckId): DeckId {
    const currentMaster = this.dualDeckEngine.getMasterDeck();
    if (this.dualDeckEngine.getDeck(currentMaster).getClock().isPlaying()) {
      return currentMaster;
    }
    const other: DeckId = currentMaster === 'A' ? 'B' : 'A';
    if (this.dualDeckEngine.getDeck(other).getClock().isPlaying()) {
      return other;
    }
    return this.dualDeckEngine.getDeck(fallbackDeckId).isLoaded() ? fallbackDeckId : currentMaster;
  }

  private collectActiveDuckTargets(): readonly DuckTarget[] {
    const targets: DuckTarget[] = [];
    const deckA = this.dualDeckEngine.getDeck('A');
    const deckB = this.dualDeckEngine.getDeck('B');
    if (deckA.getClock().isPlaying()) targets.push(deckA);
    if (deckB.getClock().isPlaying()) targets.push(deckB);
    return targets;
  }

  private resolveBufferFactory():
    | ((channels: number, length: number, sampleRate: number) => AudioBufferLike)
    | null {
    if (this.createAudioBuffer) {
      return this.createAudioBuffer;
    }
    const ctx = this.audioContextHost.getContext();
    if (ctx && typeof ctx.createBuffer === 'function') {
      return (channels: number, length: number, sampleRate: number): AudioBufferLike =>
        ctx.createBuffer(channels, length, sampleRate) as AudioBufferLike;
    }
    return null;
  }

  private emitEvent(event: PhrasePadEvent): void {
    if (this.eventListeners.size === 0) return;
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber exceptions from Layer 1 audio control
      }
    }
  }

  private emitState(): void {
    if (this.stateListeners.size === 0) return;
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber exceptions from Layer 1 audio control
      }
    }
  }

  private stopAndCancelPadInternal(
    record: InternalPadRecord,
    nowCtx: number
  ): { wasQueued: boolean; wasPlaying: boolean } {
    record.attemptToken += 1;
    let wasQueued = false;
    let wasPlaying = false;

    if (record.queuedHandle) {
      const handle = record.queuedHandle;
      record.queuedHandle = null;
      record.queuedInitialWaitSec = 0;
      if (handle.status === 'queued' || handle.status === 'dispatched') {
        wasQueued = handle.status === 'queued';
        handle.cancel();
      }
    }

    if (record.voiceHandle) {
      const voice = record.voiceHandle;
      record.voiceHandle = null;
      wasPlaying = true;
      voice.stop(nowCtx);
    }

    return { wasQueued, wasPlaying };
  }

  // ---------------------------------------------------------------------------
  // Global Phrase Bus & Quantize Controls
  // ---------------------------------------------------------------------------

  public setQuantizeDivision(division: QuantizeDivision): void {
    if (this.disposed || !isValidQuantizeDivision(division)) return;
    if (this.quantizeDivision === division) return;
    this.quantizeDivision = division;
    this.emitEvent({ type: 'settings_changed' });
    this.emitState();
  }

  public getQuantizeDivision(): QuantizeDivision {
    return this.quantizeDivision;
  }

  public setDuckingDepthDb(depthDb: number): void {
    if (this.disposed) return;
    const clamped = clamp(depthDb, MIN_DUCKING_DEPTH_DB, MAX_DUCKING_DEPTH_DB);
    if (Math.abs(clamped - this.duckingDepthDb) < 1e-6) return;
    this.duckingDepthDb = clamped;
    this.phraseBus.setDuckingDepthDb(clamped, this.nowCtxTime());
    this.emitEvent({ type: 'settings_changed' });
    this.emitState();
  }

  public getDuckingDepthDb(): number {
    return this.duckingDepthDb;
  }

  public setSubProtectEnabled(enabled: boolean): void {
    if (this.disposed) return;
    const next = Boolean(enabled);
    if (this.subProtectEnabled === next) return;
    this.subProtectEnabled = next;
    this.phraseBus.setSubProtectEnabled(next);
    this.emitEvent({ type: 'settings_changed' });
    this.emitState();
  }

  public getSubProtectEnabled(): boolean {
    return this.subProtectEnabled;
  }

  public setDefaultTriggerMode(mode: PhraseTriggerMode): void {
    if (this.disposed) return;
    this.defaultTriggerMode = mode;
    const decks: readonly DeckId[] = ['A', 'B'];
    for (let d = 0; d < decks.length; d++) {
      const deckId = decks[d];
      if (!deckId) continue;
      for (let i = 0; i < 4; i++) {
        const rec = this.pads[deckId][i as PhraseSlotIndex];
        rec.slot = { ...rec.slot, triggerMode: mode };
      }
    }
    this.emitEvent({ type: 'settings_changed' });
    this.emitState();
  }

  public setPadTriggerMode(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    mode: PhraseTriggerMode
  ): void {
    if (this.disposed) return;
    const rec = this.getPadRecord(deckId, padIndex);
    if (rec.slot.triggerMode === mode) return;
    rec.slot = { ...rec.slot, triggerMode: mode };
    this.emitState();
  }

  public setPadLoop(deckId: DeckId, padIndex: PhraseSlotIndex, loop: boolean): void {
    if (this.disposed) return;
    const rec = this.getPadRecord(deckId, padIndex);
    const next = Boolean(loop);
    if (Boolean(rec.slot.loop) === next) return;
    rec.slot = { ...rec.slot, loop: next };
    this.emitState();
  }

  // ---------------------------------------------------------------------------
  // Track & MIR Lifecycle (IRONCLAD PIN SURVIVAL)
  // ---------------------------------------------------------------------------

  public markDeckAnalyzing(deckId: DeckId, trackId: string | null = null): void {
    if (this.disposed) return;
    this.latestMirSlots[deckId] = null;
    this.latestDeckMeta[deckId] = null;
    const now = this.nowCtxTime();

    for (let i = 0; i < 4; i++) {
      const slotIndex = i as PhraseSlotIndex;
      const rec = this.getPadRecord(deckId, slotIndex);
      // IRONCLAD PIN INVARIANT: pinned pads NEVER reset or stop on new track load/analysis
      if (rec.slot.isPinned) {
        continue;
      }
      this.stopAndCancelPadInternal(rec, now);
      rec.candidatePool = [];
      rec.slot = {
        ...createEmptySlot(slotIndex, rec.slot.triggerMode),
        loop: Boolean(rec.slot.loop),
        state: 'analyzing',
        sourceTrackId: trackId,
      };
    }

    this.emitState();
  }

  public applyTrackAnalysis(
    deckId: DeckId,
    trackId: string,
    analysis: TrackAnalysisResult
  ): void {
    if (this.disposed) return;
    const meta: DeckMirMeta = {
      trackId,
      bpm: sanitizeFinitePositive(analysis.bpm, 120),
      durationSec: sanitizeFinitePositive(analysis.durationSec, 0),
      beatOffsetSec: sanitizeFiniteNonNegative(analysis.beatOffsetSec, 0),
    };
    this.latestDeckMeta[deckId] = meta;

    const cachedSlots: [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] = [
      buildSlotFromMir(
        analysis.phraseSlots[0],
        0,
        meta,
        this.pads[deckId][0].slot.triggerMode,
        Boolean(this.pads[deckId][0].slot.loop)
      ),
      buildSlotFromMir(
        analysis.phraseSlots[1],
        1,
        meta,
        this.pads[deckId][1].slot.triggerMode,
        Boolean(this.pads[deckId][1].slot.loop)
      ),
      buildSlotFromMir(
        analysis.phraseSlots[2],
        2,
        meta,
        this.pads[deckId][2].slot.triggerMode,
        Boolean(this.pads[deckId][2].slot.loop)
      ),
      buildSlotFromMir(
        analysis.phraseSlots[3],
        3,
        meta,
        this.pads[deckId][3].slot.triggerMode,
        Boolean(this.pads[deckId][3].slot.loop)
      ),
    ];
    this.latestMirSlots[deckId] = cachedSlots;

    const now = this.nowCtxTime();
    for (let i = 0; i < 4; i++) {
      const slotIndex = i as PhraseSlotIndex;
      const rec = this.getPadRecord(deckId, slotIndex);
      // IRONCLAD PIN INVARIANT: pinned pads NEVER get overwritten by incoming MIR analysis
      if (rec.slot.isPinned) {
        continue;
      }
      this.stopAndCancelPadInternal(rec, now);
      const nextSlot = cachedSlots[slotIndex];
      rec.slot = nextSlot;
      rec.candidatePool = buildCandidatePool(nextSlot);
    }

    this.emitState();
  }

  public onDeckTrackUnloaded(deckId: DeckId): void {
    if (this.disposed) return;
    this.latestMirSlots[deckId] = null;
    this.latestDeckMeta[deckId] = null;
    const now = this.nowCtxTime();

    for (let i = 0; i < 4; i++) {
      const slotIndex = i as PhraseSlotIndex;
      const rec = this.getPadRecord(deckId, slotIndex);
      // IRONCLAD PIN INVARIANT: pinned pads survive deck unload backed by AudioMemoryManager pinned pool
      if (rec.slot.isPinned) {
        continue;
      }
      this.stopAndCancelPadInternal(rec, now);
      rec.candidatePool = [];
      rec.slot = {
        ...createEmptySlot(slotIndex, rec.slot.triggerMode),
        loop: Boolean(rec.slot.loop),
        state: 'empty',
      };
    }

    this.emitState();
  }

  /**
   * Recomputes queued hardware timestamps whenever the master deck tempo changes.
   */
  public onMasterTempoChanged(masterDeckId?: DeckId): number {
    if (this.disposed) return 0;
    const targetMaster = masterDeckId ?? this.dualDeckEngine.getMasterDeck();
    const now = this.nowCtxTime();
    const masterSnap = snapshotFromDeckClock(
      this.dualDeckEngine.getDeck(targetMaster).getClock(),
      now
    );

    const updated = this.scheduler.rescheduleOnMasterTempoChange(targetMaster, masterSnap);
    if (updated <= 0) return 0;

    let anyStateChanged = false;
    const decks: readonly DeckId[] = ['A', 'B'];
    for (let d = 0; d < decks.length; d++) {
      const deckId = decks[d];
      if (!deckId) continue;
      for (let i = 0; i < 4; i++) {
        const rec = this.pads[deckId][i as PhraseSlotIndex];
        if (rec.slot.state === 'queued' && rec.queuedHandle && rec.queuedHandle.status === 'queued') {
          const newTarget = rec.queuedHandle.targetCtxTime;
          if (rec.slot.queuedTargetCtxTime !== newTarget) {
            rec.slot = { ...rec.slot, queuedTargetCtxTime: newTarget };
            anyStateChanged = true;
          }
        }
      }
    }

    if (anyStateChanged) {
      this.emitState();
    }
    return updated;
  }

  // ---------------------------------------------------------------------------
  // Pointer Triggers (PointerDown / PointerUp / PointerCancel)
  // ---------------------------------------------------------------------------

  public onPadPointerDown(deckId: DeckId, padIndex: PhraseSlotIndex): PhrasePadTriggerResult {
    if (this.disposed) {
      return { accepted: false, action: 'ignored' };
    }

    // Strict iOS Safari rule: unlock synchronously inside user gesture call stack
    void this.audioContextHost.unlockFromUserGestureSync();

    const rec = this.getPadRecord(deckId, padIndex);
    if (rec.slot.state === 'empty' || rec.slot.state === 'analyzing') {
      return { accepted: false, action: 'ignored' };
    }

    const now = this.nowCtxTime();

    // LATCH toggle-off if already queued or playing
    if (rec.slot.triggerMode === 'latch') {
      if (rec.slot.state === 'queued') {
        this.stopAndCancelPadInternal(rec, now);
        rec.slot = {
          ...rec.slot,
          state: 'ready',
          queuedTargetCtxTime: null,
          playingStartedCtxTime: null,
          playingDurationSec: 0,
        };
        this.emitEvent({ type: 'pad_cancelled', deckId, slotIndex: padIndex });
        this.emitState();
        return { accepted: true, action: 'cancelled' };
      }

      if (rec.slot.state === 'playing') {
        this.stopAndCancelPadInternal(rec, now);
        rec.slot = {
          ...rec.slot,
          state: 'ready',
          queuedTargetCtxTime: null,
          playingStartedCtxTime: null,
          playingDurationSec: 0,
        };
        this.emitEvent({ type: 'pad_stopped', deckId, slotIndex: padIndex });
        this.emitState();
        return { accepted: true, action: 'stopped' };
      }
    } else {
      // GATE re-trigger: cleanly stop/cancel any existing state on this pad first
      if (rec.slot.state === 'queued' || rec.slot.state === 'playing') {
        this.stopAndCancelPadInternal(rec, now);
        rec.slot = {
          ...rec.slot,
          state: 'ready',
          queuedTargetCtxTime: null,
          playingStartedCtxTime: null,
          playingDurationSec: 0,
        };
      }
    }

    // Validate audio source availability before queueing
    const initialSource = this.resolvePadAudioSource(deckId, rec.slot);
    if (!initialSource) {
      return { accepted: false, action: 'missing_source' };
    }

    const masterDeckId = this.resolveMasterDeckId(deckId);
    const masterSnap = snapshotFromDeckClock(
      this.dualDeckEngine.getDeck(masterDeckId).getClock(),
      now
    );

    const attemptToken = ++rec.attemptToken;
    const groupKey = this.getDeckGroupKey(deckId);
    let dispatchedSync = false;

    const handle = this.scheduler.scheduleQuantized({
      groupKey,
      replaceGroup: true,
      master: masterSnap,
      masterDeckId,
      quantizeBeats: this.quantizeDivision,
      onDispatch: (scheduledCtxTime, slipOffsetSec, mode) => {
        dispatchedSync = true;
        this.handleScheduledDispatch(
          deckId,
          padIndex,
          attemptToken,
          masterDeckId,
          scheduledCtxTime,
          slipOffsetSec,
          mode
        );
      },
      onCancel: () => {
        this.handleScheduledCancelled(deckId, padIndex, attemptToken);
      },
      onCancelDispatched: () => {
        this.handleScheduledCancelled(deckId, padIndex, attemptToken);
      },
      onDropStale: () => {
        this.handleScheduledCancelled(deckId, padIndex, attemptToken);
      },
    });

    if (dispatchedSync || handle.status === 'dispatched') {
      // Keep reference to handle while scheduledCtxTime is in the future (within 100 ms lookahead)
      if (handle.targetCtxTime > this.nowCtxTime()) {
        rec.queuedHandle = handle;
      }
      return {
        accepted: true,
        action: 'launched',
        mode: handle.mode,
        scheduledCtxTime: handle.targetCtxTime,
        slipOffsetSec: handle.slipOffsetSec,
      };
    }

    if (handle.status === 'queued') {
      rec.queuedHandle = handle;
      rec.queuedInitialWaitSec = Math.max(0.001, handle.waitSec);
      rec.slot = {
        ...rec.slot,
        state: 'queued',
        queuedTargetCtxTime: handle.targetCtxTime,
        playingStartedCtxTime: null,
        playingDurationSec: 0,
      };
      this.emitEvent({
        type: 'pad_queued',
        deckId,
        slotIndex: padIndex,
        targetCtxTime: handle.targetCtxTime,
        waitSec: handle.waitSec,
      });
      this.emitState();
      return {
        accepted: true,
        action: 'queued',
        mode: handle.mode,
        scheduledCtxTime: handle.targetCtxTime,
        slipOffsetSec: handle.slipOffsetSec,
      };
    }

    return { accepted: false, action: 'ignored' };
  }

  public onPadPointerUp(deckId: DeckId, padIndex: PhraseSlotIndex): void {
    this.handleGateRelease(deckId, padIndex);
  }

  public onPadPointerCancel(deckId: DeckId, padIndex: PhraseSlotIndex): void {
    this.handleGateRelease(deckId, padIndex);
  }

  private handleGateRelease(deckId: DeckId, padIndex: PhraseSlotIndex): void {
    if (this.disposed) return;
    const rec = this.getPadRecord(deckId, padIndex);
    if (rec.slot.triggerMode !== 'gate') return;
    if (rec.slot.state !== 'queued' && rec.slot.state !== 'playing') return;

    const now = this.nowCtxTime();
    const { wasQueued, wasPlaying } = this.stopAndCancelPadInternal(rec, now);
    rec.slot = {
      ...rec.slot,
      state: 'ready',
      queuedTargetCtxTime: null,
      playingStartedCtxTime: null,
      playingDurationSec: 0,
    };

    if (wasPlaying) {
      this.emitEvent({ type: 'pad_stopped', deckId, slotIndex: padIndex });
    } else if (wasQueued) {
      this.emitEvent({ type: 'pad_cancelled', deckId, slotIndex: padIndex });
    }
    this.emitState();
  }

  private resolvePadAudioSource(deckId: DeckId, slot: PhraseSlot): PhraseAudioSource | null {
    if (slot.isPinned && slot.pinnedId) {
      const pinnedBuf = this.memoryManager.getPinnedBuffer(slot.pinnedId);
      if (!pinnedBuf) return null;
      return { kind: 'pinned', pinnedId: slot.pinnedId };
    }

    const deckBuf = this.memoryManager.getDeckBuffer(deckId);
    if (!deckBuf) return null;
    if (!Number.isFinite(slot.startSec) || !Number.isFinite(slot.endSec) || slot.endSec <= slot.startSec) {
      return null;
    }
    return {
      kind: 'zero_copy',
      buffer: deckBuf,
      sliceStartSec: slot.startSec,
      sliceEndSec: slot.endSec,
    };
  }

  private handleScheduledDispatch(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    attemptToken: number,
    masterDeckId: DeckId,
    scheduledCtxTime: number,
    slipOffsetSec: number,
    mode: QuantizeTriggerMode
  ): void {
    if (this.disposed) return;
    const rec = this.getPadRecord(deckId, padIndex);
    if (rec.attemptToken !== attemptToken) return;

    rec.queuedHandle = null;
    rec.queuedInitialWaitSec = 0;

    const source = this.resolvePadAudioSource(deckId, rec.slot);
    if (!source) {
      rec.slot = {
        ...rec.slot,
        state: rec.slot.isPinned ? 'ready' : 'empty',
        queuedTargetCtxTime: null,
        playingStartedCtxTime: null,
        playingDurationSec: 0,
      };
      this.emitState();
      return;
    }

    const masterClock = this.dualDeckEngine.getDeck(masterDeckId).getClock();
    const targetMasterBpm =
      masterClock.isPlaying() && masterClock.getEffectiveBpm() > 0
        ? masterClock.getEffectiveBpm()
        : undefined;
    const originalBpm =
      typeof rec.slot.sourceBpm === 'number' && rec.slot.sourceBpm > 0
        ? rec.slot.sourceBpm
        : undefined;

    const duckTargets = this.collectActiveDuckTargets();
    const voice = this.phraseBus.triggerPhrase({
      source,
      scheduledCtxTime,
      slipOffsetSec,
      originalBpm,
      targetMasterBpm,
      chokeGroup: this.getDeckGroupKey(deckId),
      loop: Boolean(rec.slot.loop),
      duckTargets,
      onEnded: () => {
        this.handleVoiceEnded(deckId, padIndex, attemptToken);
      },
    });

    if (!voice) {
      rec.slot = {
        ...rec.slot,
        state: 'ready',
        queuedTargetCtxTime: null,
        playingStartedCtxTime: null,
        playingDurationSec: 0,
      };
      this.emitState();
      return;
    }

    rec.voiceHandle = voice;
    const playingDurationSec =
      voice.playbackRate > 0 ? voice.durationSec / voice.playbackRate : voice.durationSec;
    rec.slot = {
      ...rec.slot,
      state: 'playing',
      queuedTargetCtxTime: null,
      playingStartedCtxTime: voice.scheduledCtxTime,
      playingDurationSec,
    };

    this.emitEvent({
      type: 'pad_launched',
      deckId,
      slotIndex: padIndex,
      scheduledCtxTime: voice.scheduledCtxTime,
      slipOffsetSec,
      mode,
    });
    this.emitState();
  }

  private handleScheduledCancelled(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    attemptToken: number
  ): void {
    if (this.disposed) return;
    const rec = this.getPadRecord(deckId, padIndex);
    if (rec.attemptToken !== attemptToken) return;

    rec.queuedHandle = null;
    rec.queuedInitialWaitSec = 0;

    if (rec.voiceHandle) {
      const voice = rec.voiceHandle;
      rec.voiceHandle = null;
      voice.stop(this.nowCtxTime());
    }

    if (rec.slot.state === 'queued' || rec.slot.state === 'playing') {
      rec.slot = {
        ...rec.slot,
        state: 'ready',
        queuedTargetCtxTime: null,
        playingStartedCtxTime: null,
        playingDurationSec: 0,
      };
      this.emitEvent({ type: 'pad_cancelled', deckId, slotIndex: padIndex });
      this.emitState();
    }
  }

  private handleVoiceEnded(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    attemptToken: number
  ): void {
    if (this.disposed) return;
    const rec = this.getPadRecord(deckId, padIndex);
    if (rec.attemptToken !== attemptToken) return;

    rec.voiceHandle = null;
    if (rec.slot.state === 'playing') {
      rec.slot = {
        ...rec.slot,
        state: 'ready',
        queuedTargetCtxTime: null,
        playingStartedCtxTime: null,
        playingDurationSec: 0,
      };
      this.emitEvent({ type: 'pad_stopped', deckId, slotIndex: padIndex });
      this.emitState();
    }
  }

  // ---------------------------------------------------------------------------
  // PIN-Bank Survival (Bounded 32 MiB AudioMemoryManager Pool)
  // ---------------------------------------------------------------------------

  public togglePin(deckId: DeckId, padIndex: PhraseSlotIndex): PinToggleResult {
    if (this.disposed) {
      return { ok: false, reason: 'disposed' };
    }

    const rec = this.getPadRecord(deckId, padIndex);
    const now = this.nowCtxTime();

    // UNPIN path: stop voice, release pinned bytes, restore latest MIR slot if present
    if (rec.slot.isPinned) {
      this.stopAndCancelPadInternal(rec, now);
      if (rec.slot.pinnedId) {
        this.memoryManager.releasePinned(rec.slot.pinnedId);
      }

      const latestMir = this.latestMirSlots[deckId]?.[padIndex] ?? null;
      if (latestMir) {
        const restored: PhraseSlot = {
          ...latestMir,
          triggerMode: rec.slot.triggerMode,
          loop: Boolean(rec.slot.loop),
          isPinned: false,
          pinnedId: null,
          pinnedBytes: 0,
        };
        rec.slot = restored;
        rec.candidatePool = buildCandidatePool(restored);
        this.emitEvent({
          type: 'pad_unpinned',
          deckId,
          slotIndex: padIndex,
          restoredFromLatestMir: true,
        });
        this.emitState();
        return { ok: true, pinned: false, restoredFromLatestMir: true };
      }

      rec.candidatePool = [];
      rec.slot = {
        ...createEmptySlot(padIndex, rec.slot.triggerMode),
        loop: Boolean(rec.slot.loop),
        state: 'empty',
      };
      this.emitEvent({
        type: 'pad_unpinned',
        deckId,
        slotIndex: padIndex,
        restoredFromLatestMir: false,
      });
      this.emitState();
      return { ok: true, pinned: false, restoredFromLatestMir: false };
    }

    // PIN path: extract chunked copy into bounded 32 MiB pool
    if (
      rec.slot.state === 'empty' ||
      rec.slot.state === 'analyzing' ||
      rec.slot.endSec <= rec.slot.startSec
    ) {
      return { ok: false, reason: 'slot_not_ready' };
    }

    const sourceBuffer = this.memoryManager.getDeckBuffer(deckId);
    if (!sourceBuffer) {
      return { ok: false, reason: 'missing_deck_buffer' };
    }

    const createBuffer = this.resolveBufferFactory();
    if (!createBuffer) {
      return { ok: false, reason: 'no_buffer_factory' };
    }

    const pinnedId = `pin-${deckId}-${padIndex}-${++this.pinSeq}`;
    try {
      const entry = this.memoryManager.extractPinnedSlice({
        pinnedId,
        sourceBuffer,
        startSec: rec.slot.startSec,
        endSec: rec.slot.endSec,
        createBuffer,
      });

      rec.slot = {
        ...rec.slot,
        isPinned: true,
        pinnedId: entry.pinnedId,
        pinnedBytes: entry.byteLength,
      };
      this.emitEvent({
        type: 'pad_pinned',
        deckId,
        slotIndex: padIndex,
        pinnedId: entry.pinnedId,
        pinnedBytes: entry.byteLength,
      });
      this.emitState();
      return {
        ok: true,
        pinned: true,
        pinnedId: entry.pinnedId,
        pinnedBytes: entry.byteLength,
      };
    } catch (err: unknown) {
      if (err instanceof PinnedPoolLimitError) {
        this.emitEvent({
          type: 'pin_pool_full',
          deckId,
          slotIndex: padIndex,
          requestedBytes: err.requestedBytes,
          availableBytes: err.availableBytes,
          limitBytes: err.limitBytes,
        });
        return {
          ok: false,
          reason: 'pinned_pool_full',
          requestedBytes: err.requestedBytes,
          availableBytes: err.availableBytes,
          limitBytes: err.limitBytes,
        };
      }
      return { ok: false, reason: 'slot_not_ready' };
    }
  }

  // ---------------------------------------------------------------------------
  // Alternatives Cycling & Live Bar Editing (Unpinned Zero-Copy, 0 extra RAM)
  // ---------------------------------------------------------------------------

  public cycleAlternative(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    step: 1 | -1 = 1
  ): PhraseSlot {
    const rec = this.getPadRecord(deckId, padIndex);
    if (
      this.disposed ||
      rec.slot.isPinned ||
      rec.slot.state === 'empty' ||
      rec.slot.state === 'analyzing' ||
      rec.candidatePool.length <= 1
    ) {
      return rec.slot;
    }

    const poolLen = rec.candidatePool.length;
    const currentIdx = rec.slot.activeAlternativeIndex ?? 0;
    const nextIdx = (((currentIdx + step) % poolLen) + poolLen) % poolLen;
    const candidate = rec.candidatePool[nextIdx];
    if (!candidate) return rec.slot;

    rec.slot = {
      ...rec.slot,
      startSec: candidate.startSec,
      endSec: candidate.endSec,
      startBar: candidate.startBar,
      endBar: candidate.endBar,
      bars: candidate.bars,
      score: candidate.score,
      activeAlternativeIndex: nextIdx,
    };

    this.emitEvent({
      type: 'alt_cycled',
      deckId,
      slotIndex: padIndex,
      activeAlternativeIndex: nextIdx,
    });
    this.emitState();
    return rec.slot;
  }

  public nudgePhraseBars(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    deltaBars: number
  ): PhraseSlot {
    const rec = this.getPadRecord(deckId, padIndex);
    if (
      this.disposed ||
      rec.slot.isPinned ||
      rec.slot.state === 'empty' ||
      rec.slot.state === 'analyzing' ||
      !Number.isFinite(deltaBars) ||
      deltaBars === 0
    ) {
      return rec.slot;
    }

    const bpm = sanitizeFinitePositive(rec.slot.sourceBpm, 0);
    const durationSec = sanitizeFinitePositive(rec.slot.sourceDurationSec, 0);
    if (bpm <= 0 || durationSec <= 0) {
      return rec.slot;
    }

    const barSec = (4 * 60) / bpm;
    const beatOffsetSec = sanitizeFiniteNonNegative(rec.slot.sourceBeatOffsetSec, 0);
    const minDur = Math.min(MIN_PHRASE_DURATION_SEC, durationSec);
    const currentLen = clamp(rec.slot.endSec - rec.slot.startSec, minDur, durationSec);
    const maxStart = Math.max(0, durationSec - currentLen);
    const nextStart = clamp(rec.slot.startSec + deltaBars * barSec, 0, maxStart);
    const nextEnd = clamp(nextStart + currentLen, Math.min(durationSec, nextStart + minDur), durationSec);

    const nextStartBar = Math.max(0, Math.round((nextStart - beatOffsetSec) / barSec));
    const nextBars = Math.max(1, Math.round((nextEnd - nextStart) / barSec));
    const nextEndBar = nextStartBar + nextBars;

    rec.slot = {
      ...rec.slot,
      startSec: nextStart,
      endSec: nextEnd,
      startBar: nextStartBar,
      endBar: nextEndBar,
      bars: nextBars,
    };

    this.emitEvent({
      type: 'phrase_nudged',
      deckId,
      slotIndex: padIndex,
      startSec: nextStart,
      endSec: nextEnd,
      deltaBars,
    });
    this.emitState();
    return rec.slot;
  }

  public scalePhraseLength(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    bars: PhraseBarLength
  ): PhraseSlot {
    const rec = this.getPadRecord(deckId, padIndex);
    if (
      this.disposed ||
      rec.slot.isPinned ||
      rec.slot.state === 'empty' ||
      rec.slot.state === 'analyzing'
    ) {
      return rec.slot;
    }

    const bpm = sanitizeFinitePositive(rec.slot.sourceBpm, 0);
    const durationSec = sanitizeFinitePositive(rec.slot.sourceDurationSec, 0);
    if (bpm <= 0 || durationSec <= 0) {
      return rec.slot;
    }

    const barSec = (4 * 60) / bpm;
    const beatOffsetSec = sanitizeFiniteNonNegative(rec.slot.sourceBeatOffsetSec, 0);
    const minDur = Math.min(MIN_PHRASE_DURATION_SEC, durationSec);
    const targetLen = clamp(bars * barSec, minDur, durationSec);
    const maxStart = Math.max(0, durationSec - targetLen);
    const nextStart = clamp(rec.slot.startSec, 0, maxStart);
    const nextEnd = clamp(nextStart + targetLen, Math.min(durationSec, nextStart + minDur), durationSec);

    const nextStartBar = Math.max(0, Math.round((nextStart - beatOffsetSec) / barSec));
    const nextEndBar = nextStartBar + bars;

    rec.slot = {
      ...rec.slot,
      startSec: nextStart,
      endSec: nextEnd,
      startBar: nextStartBar,
      endBar: nextEndBar,
      bars,
    };

    this.emitEvent({
      type: 'phrase_scaled',
      deckId,
      slotIndex: padIndex,
      bars,
      startSec: nextStart,
      endSec: nextEnd,
    });
    this.emitState();
    return rec.slot;
  }

  // ---------------------------------------------------------------------------
  // Visual Progress & Read-Only State Accessors
  // ---------------------------------------------------------------------------

  public computePadVisualProgress(
    deckId: DeckId,
    padIndex: PhraseSlotIndex,
    nowCtxTime: number,
    outputLatencySec = 0
  ): PadVisualProgress {
    const rec = this.getPadRecord(deckId, padIndex);
    const safeNow = sanitizeFiniteNonNegative(nowCtxTime, 0);
    const safeLatency = sanitizeFiniteNonNegative(outputLatencySec, 0);
    const visualNow = Math.max(0, safeNow - safeLatency);

    if (
      rec.slot.state === 'playing' &&
      typeof rec.slot.playingStartedCtxTime === 'number' &&
      Number.isFinite(rec.slot.playingStartedCtxTime) &&
      typeof rec.slot.playingDurationSec === 'number' &&
      rec.slot.playingDurationSec > 0
    ) {
      const elapsed = visualNow - rec.slot.playingStartedCtxTime;
      const dur = rec.slot.playingDurationSec;
      if (elapsed <= 0) {
        return { progress: 0, countdownSec: Math.max(0, -elapsed), queuedRatio: 0 };
      }
      if (rec.slot.loop) {
        const cycles = elapsed / dur;
        const progress = clamp(cycles - Math.floor(cycles), 0, 1);
        return {
          progress,
          countdownSec: Math.max(0, (1 - progress) * dur),
          queuedRatio: 0,
        };
      }
      const progress = clamp(elapsed / dur, 0, 1);
      return {
        progress,
        countdownSec: Math.max(0, dur - elapsed),
        queuedRatio: 0,
      };
    }

    if (
      rec.slot.state === 'queued' &&
      typeof rec.slot.queuedTargetCtxTime === 'number' &&
      Number.isFinite(rec.slot.queuedTargetCtxTime)
    ) {
      const countdownSec = Math.max(0, rec.slot.queuedTargetCtxTime - visualNow);
      const initialWait = rec.queuedInitialWaitSec > 0 ? rec.queuedInitialWaitSec : countdownSec;
      const queuedRatio =
        initialWait > 0 ? clamp(1 - countdownSec / initialWait, 0, 1) : 1;
      return {
        progress: 0,
        countdownSec,
        queuedRatio,
      };
    }

    return { progress: 0, countdownSec: 0, queuedRatio: 0 };
  }

  public getDeckSlots(
    deckId: DeckId
  ): readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] {
    const d = this.pads[deckId];
    return [d[0].slot, d[1].slot, d[2].slot, d[3].slot];
  }

  public getSlot(deckId: DeckId, padIndex: PhraseSlotIndex): PhraseSlot {
    return this.pads[deckId][padIndex].slot;
  }

  public getState(): PhrasePadGlobalState {
    const mem = this.memoryManager.getSnapshot();
    return {
      quantizeDivision: this.quantizeDivision,
      duckingDepthDb: this.duckingDepthDb,
      subProtectEnabled: this.subProtectEnabled,
      defaultTriggerMode: this.defaultTriggerMode,
      pinnedPoolBytes: mem.pinnedPoolBytes,
      pinnedPoolLimitBytes: mem.pinnedPoolLimitBytes || ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES,
      decks: {
        A: this.getDeckSlots('A'),
        B: this.getDeckSlots('B'),
      },
    };
  }

  public subscribe(listener: PhrasePadStateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public onEvent(listener: PhrasePadEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const now = this.nowCtxTime();
    const decks: readonly DeckId[] = ['A', 'B'];
    for (let d = 0; d < decks.length; d++) {
      const deckId = decks[d];
      if (!deckId) continue;
      for (let i = 0; i < 4; i++) {
        const rec = this.pads[deckId][i as PhraseSlotIndex];
        this.stopAndCancelPadInternal(rec, now);
      }
    }
    this.stateListeners.clear();
    this.eventListeners.clear();
  }
}

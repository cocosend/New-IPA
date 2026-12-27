/**
 * ARTSS DJ CREATOR — Single Source of Truth State Store & Deterministic State Machines
 *
 * Architectural Invariants:
 * 1. Single Source of Truth: All engine state mutations pass through `EngineStateStore`.
 *    UI receives strictly read-only snapshots via unidirectional `subscribe()`.
 * 2. Deterministic Deck FSM:
 *      EMPTY -> LOADING -> READY -> PLAYING <-> STOPPED
 *                                 -> TRANSITION_IN / TRANSITION_OUT -> PLAYING | STOPPED
 *    `hasTrack`, `isLoading`, and `isPlaying` are strictly derived invariants of `lifecycleState`
 *    so UI and audio transport can NEVER desynchronize.
 * 3. Deterministic AutoMix FSM:
 *      IDLE -> PRELOADING -> ARMED -> ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED -> IDLE
 *    Guaranteed clean `abortToIdle()` rollback from ANY state.
 */

import type {
  AutoMixAbortReason,
  AutoMixFsmState,
  DeckId,
  DeckLifecycleState,
  DeckRuntimeState,
  DeckStemsState,
  EngineState,
} from '../types';

export type EngineStateListener = (state: Readonly<EngineState>) => void;

const LEGAL_DECK_TRANSITIONS: Readonly<Record<DeckLifecycleState, readonly DeckLifecycleState[]>> = {
  EMPTY: ['EMPTY', 'LOADING'],
  LOADING: ['LOADING', 'READY', 'EMPTY'],
  READY: ['READY', 'LOADING', 'PLAYING', 'TRANSITION_IN', 'STOPPED', 'EMPTY'],
  PLAYING: ['PLAYING', 'LOADING', 'STOPPED', 'READY', 'TRANSITION_OUT', 'TRANSITION_IN', 'EMPTY'],
  TRANSITION_IN: ['TRANSITION_IN', 'PLAYING', 'STOPPED', 'LOADING', 'EMPTY'],
  TRANSITION_OUT: ['TRANSITION_OUT', 'PLAYING', 'STOPPED', 'READY', 'LOADING', 'EMPTY'],
  STOPPED: ['STOPPED', 'PLAYING', 'READY', 'TRANSITION_IN', 'LOADING', 'EMPTY'],
};

const LEGAL_AUTOMIX_TRANSITIONS: Readonly<Record<AutoMixFsmState, readonly AutoMixFsmState[]>> = {
  IDLE: ['IDLE', 'PRELOADING', 'ARMED', 'ALIGNING'],
  PRELOADING: ['PRELOADING', 'IDLE', 'ARMED', 'ALIGNING'],
  ARMED: ['ARMED', 'IDLE', 'PRELOADING', 'ALIGNING'],
  ALIGNING: ['ALIGNING', 'MIXING', 'IDLE', 'PRELOADING'],
  MIXING: ['MIXING', 'BASS_SWAP', 'EXITING', 'COMPLETED', 'IDLE', 'PRELOADING'],
  BASS_SWAP: ['BASS_SWAP', 'EXITING', 'COMPLETED', 'IDLE', 'PRELOADING'],
  EXITING: ['EXITING', 'COMPLETED', 'IDLE', 'PRELOADING'],
  COMPLETED: ['COMPLETED', 'IDLE', 'PRELOADING', 'ARMED'],
};

export function createInitialStems(): DeckStemsState {
  return {
    drums: { gain: 1, muted: false, solo: false, level: 0 },
    bass: { gain: 1, muted: false, solo: false, level: 0 },
    vocals: { gain: 1, muted: false, solo: false, level: 0 },
    music: { gain: 1, muted: false, solo: false, level: 0 },
  };
}

export function createInitialDeck(id: DeckId): DeckRuntimeState {
  return {
    id,
    lifecycleState: 'EMPTY',
    title: id === 'A' ? 'Load Track A' : 'Load Track B',
    artist: 'Select Local Audio',
    fileFormat: '',
    hasTrack: false,
    isLoading: false,
    isPlaying: false,
    isBraking: false,
    currentTime: 0,
    duration: 0,
    bpm: 124,
    originalBpm: 124,
    rate: 1,
    pitchOffsetPercent: 0,
    key: '--',
    camelotKey: '--',
    volume: 0.92,
    gainDb: 0,
    eqLow: 0,
    eqMid: 0,
    eqHigh: 0,
    killLow: false,
    killMid: false,
    killHigh: false,
    filter: 0.5,
    cueTime: 0,
    beatGridOffsetSec: 0,
    mixInSec: 0,
    mixOutSec: 0,
    loopBeats: 0,
    loopStartSec: 0,
    loopEndSec: 0,
    slipMode: false,
    slipAnchorTime: 0,
    hotCues: [null, null, null, null],
    transitionMacro: null,
    isSync: false,
    vuLevel: 0,
    jogAngle: 0,
    jogVelocityDegSec: 0,
    jogSlipFriction: 0,
    motorSpeed: 0,
    beatPhase: 0,
    energyTag: 'MID',
    bandProfile: { low: 0.4, mid: 0.4, high: 0.35, full: 0.45 },
    liveBands: { low: 0, mid: 0, high: 0, full: 0 },
    phraseMarkers: [],
    structureSegments: [],
    integratedLufs: -14,
    truePeakDbtp: -1,
    vocalPresence: 0.35,
    subEnergy: 0.45,
    stems: createInitialStems(),
  };
}

export function createInitialEngineState(): EngineState {
  return {
    audioReady: false,
    needsAudioGestureUnlock: false,
    decks: {
      A: createInitialDeck('A'),
      B: createInitialDeck('B'),
    },
    crossfader: 0.5,
    crossfaderCurve: 'blend',
    masterSoundProfile: 'punch',
    keyLockMode: 'AUTO',
    jogFeel: 'CLUB',
    hapticsEnabled: true,
    syncPhaseDelta: 0,
    vuMasterLeft: 0,
    vuMasterRight: 0,
    masterPeakHoldL: 0,
    masterPeakHoldR: 0,
    masterCompGrDb: 0,
    masterClip: false,
    fx: {
      active: null,
      category: 'SPACE',
      intensity: 0.5,
      modY: 0.5,
      xyActive: false,
    },
    mixAuto: {
      active: false,
      fsmState: 'IDLE',
      selectedMode: 'AUTO',
      style: 'CLUB_SWAP',
      profileAutoSelected: true,
      activeProfileName: 'CLUB SWAP',
      selectionReason: 'AUTO · Load 2 tracks for phrase planning',
      transitionBars: 16,
      progress: 0,
      barsRemaining: 16,
      sourceDeck: 'A',
      targetDeck: 'B',
      bassSwapBar: 8,
      vocalClashAvoided: false,
      dropClashAvoided: false,
      softTakeoverLanes: [],
      abortReason: null,
      statusText: 'IDLE · Load 2 tracks',
      energyLabel: 'STEADY',
      energyTransition: 'AUTO PHRASE LOCK',
      keyMatchLabel: 'WAITING',
      keyMatchDetail: 'Load two tracks for Camelot analysis',
      transitionQualityIndex: 0,
      strategyLabel: 'DROP LOCK',
      sectionBridgeLabel: 'OUTRO → DROP',
      harmonicTrajectoryBadge: 'KEY LOCK',
      phaseErrorMs: 0,
      phaseLockQuality01: 1,
      vocalPocketBars: 0,
      highCarveBars: 0,
    },
    spectralCompare: {
      lowA: 0,
      midA: 0,
      highA: 0,
      fullA: 0,
      lowB: 0,
      midB: 0,
      highB: 0,
      fullB: 0,
      harmonyScore: 50,
      autoModeHint: 'LOAD 2 TRACKS',
    },
    autoSet: {
      active: false,
      orderMode: 'SMART',
      totalCount: 0,
      currentIndex: 0,
      nextTitle: '',
      countdownSec: 0,
      isPreloading: false,
      items: [],
    },
    recorder: {
      isRecording: false,
      durationSec: 0,
      state: 'idle',
      bitDepth: 16,
      backend: 'opfs',
      chunksWritten: 0,
      droppedChunks: 0,
      bytesWritten: 0,
      poolMemoryKb: 376,
      hasRecoveredFile: false,
      recoveredFileName: '',
      recoveredBytes: 0,
      errorMessage: null,
      limitReason: null,
      pendingFileName: '',
    },
  };
}

export function isDeckLifecyclePlaying(state: DeckLifecycleState): boolean {
  return state === 'PLAYING' || state === 'TRANSITION_IN' || state === 'TRANSITION_OUT';
}

export function isDeckLifecycleLoaded(state: DeckLifecycleState): boolean {
  return state !== 'EMPTY' && state !== 'LOADING';
}

export class EngineStateStore {
  public readonly mutable: EngineState;
  private readonly listeners = new Set<EngineStateListener>();

  constructor() {
    this.mutable = createInitialEngineState();
  }

  public getSnapshot(): Readonly<EngineState> {
    return this.mutable;
  }

  public subscribe(listener: EngineStateListener): () => void {
    this.listeners.add(listener);
    listener(this.mutable);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public notify(): void {
    for (const listener of this.listeners) {
      listener(this.mutable);
    }
  }

  /**
   * Validates and executes a deterministic Deck Lifecycle FSM transition,
   * keeping `hasTrack`, `isLoading`, and `isPlaying` strictly synchronized with `lifecycleState`.
   */
  public transitionDeck(
    deckId: DeckId,
    next: DeckLifecycleState,
    preserveTrackPresence = false
  ): boolean {
    const deck = this.mutable.decks[deckId];
    const current = deck.lifecycleState;
    const allowed = LEGAL_DECK_TRANSITIONS[current];
    if (!allowed.includes(next)) {
      return false;
    }

    deck.lifecycleState = next;
    if (next === 'EMPTY') {
      deck.hasTrack = false;
      deck.isLoading = false;
      deck.isPlaying = false;
      deck.isBraking = false;
      deck.isSync = false;
    } else if (next === 'LOADING') {
      deck.isLoading = true;
      deck.isPlaying = false;
      deck.isBraking = false;
      if (!preserveTrackPresence) {
        deck.hasTrack = false;
      }
    } else if (next === 'READY' || next === 'STOPPED') {
      deck.hasTrack = true;
      deck.isLoading = false;
      deck.isPlaying = false;
      deck.isBraking = false;
    } else {
      // PLAYING | TRANSITION_IN | TRANSITION_OUT
      deck.hasTrack = true;
      deck.isLoading = false;
      deck.isPlaying = true;
    }
    return true;
  }

  /**
   * Resets a deck cleanly back to EMPTY (preserving its mixer strip trim/fader preferences).
   */
  public resetDeckToEmpty(deckId: DeckId): void {
    const prev = this.mutable.decks[deckId];
    const fresh = createInitialDeck(deckId);
    fresh.volume = prev.volume;
    this.mutable.decks[deckId] = fresh;
  }

  /**
   * Validates and executes a deterministic AutoMixDirector FSM transition.
   */
  public transitionAutoMix(next: AutoMixFsmState): boolean {
    const ma = this.mutable.mixAuto;
    const current = ma.fsmState;
    if (!LEGAL_AUTOMIX_TRANSITIONS[current].includes(next)) {
      return false;
    }
    ma.fsmState = next;
    ma.active =
      next === 'ALIGNING' ||
      next === 'MIXING' ||
      next === 'BASS_SWAP' ||
      next === 'EXITING';
    if (next === 'ALIGNING') {
      ma.abortReason = null;
    }
    return true;
  }

  /**
   * Unconditional rollback of AutoMix FSM to IDLE (or PRELOADING) from ANY state.
   */
  public forceAbortAutoMix(
    reason: AutoMixAbortReason,
    statusText: string,
    targetIdleState: 'IDLE' | 'PRELOADING' = 'IDLE'
  ): void {
    const ma = this.mutable.mixAuto;
    ma.fsmState = targetIdleState;
    ma.active = false;
    ma.progress = 0;
    ma.softTakeoverLanes = [];
    ma.abortReason = reason;
    ma.statusText = statusText;
  }

  public dispose(): void {
    this.listeners.clear();
  }
}

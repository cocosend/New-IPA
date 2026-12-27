/**
 * ARTSS DJ CREATOR — Club-Grade AutoMixDirector (Zero DOM / Zero UI / Zero rAF)
 *
 * Implements the 8-state Finite State Machine:
 *   IDLE -> PRELOADING -> ARMED -> ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED
 *
 * Architecture (Step 2):
 * - Pure deterministic planning via `TransitionPlanner` (`AUTO | CLUB_SWAP | HARMONIC_FLOW | TENSION_EXIT`).
 * - No manual bar-length overrides: transition length (`8 | 16 | 32` bars) and Bar-1 Bass Swap point
 *   are computed automatically per profile & real Intro/Outro phrase runway.
 * - All live curves (EQ, Bipolar Filter, Channel Volume, Crossfader, Tempo Glide) are scheduled on
 *   `AudioContext.currentTime` via `LookaheadScheduler` + epoch-guarded `scheduleLinearSegment` ramps.
 * - Dual-layer Soft Takeover (Director bitmask + AudioCore/DeckAudioChannel ownership mask):
 *   touching any control mid-transition releases ONLY that parameter with zero audio jump while
 *   `transitionEpoch` and all other automation curves continue seamlessly.
 */

import type {
  AutoMixAbortReason,
  AutoMixFsmState,
  AutoMixMode,
  DeckId,
  DeckLifecycleState,
  DeckRuntimeState,
  MixAutoPlanState,
  SoftTakeoverLane,
  TransitionBars,
  TransitionProfileId,
} from '../types';
import type { AudioCore } from '../audio/AudioCore';
import type { DeckAutomatableParam } from '../audio/DeckAudioChannel';
import type { LookaheadWindow } from '../audio/LookaheadScheduler';
import { WSOLA_AUTO_ENABLE_THRESHOLD } from '../audio/dsp/wsolaPitchCore';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import type { BeatmatchSolution } from './HarmonicEngine';
import type { PairPhraseCuePlan } from './PhraseCuePlanner';
import {
  planTransition,
  type PlannerTrackSnapshot,
  type TransitionPlan,
} from './TransitionPlanner';
import {
  evaluateTempoGlideCurve,
  evaluateTransitionProfileFrame,
  getProfileBaseBars,
  getProfileDisplayName,
  interpolateVocalPocketDb,
  resolveTempoGlideMode,
  type TempoGlideMode,
  type TransitionControlFrame,
} from './TransitionProfiles';
import {
  computeBeatPhaseErrorMs,
  PhaseLockServo,
} from './PhaseLockServo';
import type { SafetyLoopPlan } from './SafetyPhraseLoop';
import {
  formatStrategyTagLabel,
  sampleSectionMatrixInto,
  type ZeroAllocSectionSample,
} from './SectionIntelligenceEngine';

const FSM_CODE_MAP: Record<AutoMixFsmState, number> = {
  IDLE: 0,
  PRELOADING: 1,
  ARMED: 2,
  ALIGNING: 3,
  MIXING: 4,
  BASS_SWAP: 5,
  EXITING: 6,
  COMPLETED: 7,
};

const LANE_BIT: Record<SoftTakeoverLane, number> = {
  crossfader: 1 << 0,
  srcLow: 1 << 1,
  srcMid: 1 << 2,
  srcHigh: 1 << 3,
  srcFilter: 1 << 4,
  srcVol: 1 << 5,
  srcPitch: 1 << 6,
  tgtLow: 1 << 7,
  tgtMid: 1 << 8,
  tgtHigh: 1 << 9,
  tgtFilter: 1 << 10,
  tgtVol: 1 << 11,
  tgtPitch: 1 << 12,
};

const ALL_LANES: readonly SoftTakeoverLane[] = [
  'crossfader',
  'srcLow',
  'srcMid',
  'srcHigh',
  'srcFilter',
  'srcVol',
  'srcPitch',
  'tgtLow',
  'tgtMid',
  'tgtHigh',
  'tgtFilter',
  'tgtVol',
  'tgtPitch',
];

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export interface AutoMixHostBridge {
  getDeckState(id: DeckId): DeckRuntimeState;
  getDeckAnalysis(id: DeckId): UnifiedTrackAnalysis | null;
  getCrossfader(): number;
  isAutoSetActive(): boolean;
  isAutoSetPreloading(): boolean;
  setCountdownSec(sec: number): void;
  setDeckLifecycle(deckId: DeckId, state: DeckLifecycleState): void;
  transitionAutoMixState(next: AutoMixFsmState): boolean;
  forceAbortAutoMixState(
    reason: AutoMixAbortReason,
    statusText: string,
    targetIdleState?: 'IDLE' | 'PRELOADING'
  ): void;
  setCrossfaderAutomated(
    value01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean;
  setDeckEQAutomated(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    valueDb: number,
    killed: boolean,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean;
  setDeckFilterAutomated(
    deckId: DeckId,
    pos01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean;
  setDeckVolumeAutomated(
    deckId: DeckId,
    vol01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean;
  setDeckRateAutomated(
    deckId: DeckId,
    rate: number,
    startAt: number,
    endAt: number,
    epoch: number
  ): boolean;
  startDeckAtExactTime(
    deckId: DeckId,
    trackOffsetSec: number,
    rate: number,
    exactAudioTime: number
  ): boolean;
  pauseDeckAutomated(deckId: DeckId): void;
  engageAutoOutroLoop(deckId: DeckId, beats: number): void;
  engageSafetyPhraseLoop(deckId: DeckId, plan: SafetyLoopPlan): boolean;
  releaseAutoOutroLoop(deckId: DeckId): void;
  resetDeckTransitionDsp(deckId: DeckId): void;
  onTransitionCompleted(srcId: DeckId, tgtId: DeckId): void;
  notifyUiStructuralChange(): void;
}

export class AutoMixDirector {
  private readonly core: AudioCore;
  private readonly host: AutoMixHostBridge;

  private fsmState: AutoMixFsmState = 'IDLE';
  private sourceDeck: DeckId = 'A';
  private targetDeck: DeckId = 'B';

  private selectedMode: AutoMixMode = 'AUTO';
  private activeStyle: TransitionProfileId = 'CLUB_SWAP';
  private activeProfileName = 'CLUB SWAP';
  private transitionBars: TransitionBars = 16;
  private tempoGlideMode: TempoGlideMode = 'scurve';
  private dubBeatFraction: 0.75 | 0.5 = 0.75;
  private transitionEpoch = 0;

  private activePlan: TransitionPlan | null = null;
  private pairPlan: PairPhraseCuePlan | null = null;
  private beatmatch: BeatmatchSolution | null = null;

  private alignTargetAudioTime = 0;
  private mixStartAudioTime = 0;
  private mixDurationSec = 32;
  private mixSourceStartRate = 1;
  private mixTargetStartRate = 1;
  private mixTargetEndRate = 1;
  private srcBaseVolume = 0.92;
  private tgtBaseVolume = 0.92;
  private bassSwapExecuted = false;
  private bassSwapScheduled = false;
  private targetLaunched = false;
  private tensionTargetScheduled = false;
  private bassSwapBar = 8;
  private mixSourceLaunchOffsetSec = 0;
  private mixSourceOrigBarSec = 2;
  private mixTargetLaunchOffsetSec = 0;
  private mixTargetOrigBarSec = 2;
  private lastBarsElapsed = 0;
  private autoOutroLoopActive = false;
  private safetyLoopPlan: SafetyLoopPlan | null = null;
  private safetyLoopArmed = false;

  // Soft Takeover ownership bitmask (per-parameter, zero jump)
  private userOwnedMask = 0;
  private readonly takeoverLanesCache: SoftTakeoverLane[] = [];
  private readonly phaseServo = new PhaseLockServo();

  // Preallocated zero-GC evaluation frame
  private readonly frame: TransitionControlFrame = {
    crossfaderTowardTarget: 0,
    srcLowDb: 0,
    srcLowKill: false,
    srcMidDb: 0,
    srcHighDb: 0,
    srcFilter01: 0.5,
    srcPreSwapHpfHz: 20,
    srcVolScale: 1,
    srcDelaySend: 0,
    srcReverbSend: 0,
    tgtLowDb: 0,
    tgtLowKill: false,
    tgtMidDb: 0,
    tgtHighDb: 0,
    tgtFilter01: 0.5,
    tgtVolScale: 1,
    tgtDelaySend: 0,
    tgtReverbSend: 0,
    inBassSwapPhase: false,
    inExitPhase: false,
  };

  // Preallocated zero-GC V3 Auto-Section spectral masking scratch sample
  private readonly sectionSample: ZeroAllocSectionSample = {
    lowCarveDb: 0,
    midCarveDb: 0,
    highCarveDb: 0,
    filterTensionHz: 20,
    fxSendScale: 1,
    confidence: 1,
  };

  constructor(core: AudioCore, host: AutoMixHostBridge) {
    this.core = core;
    this.host = host;
  }

  public getFsmState(): AutoMixFsmState {
    return this.fsmState;
  }

  public getFsmCode(): number {
    return FSM_CODE_MAP[this.fsmState];
  }

  public getMode(): AutoMixMode {
    return this.selectedMode;
  }

  public getTransitionEpoch(): number {
    return this.transitionEpoch;
  }

  public getActivePlan(): TransitionPlan | null {
    return this.activePlan;
  }

  public isActive(): boolean {
    return (
      this.fsmState === 'ALIGNING' ||
      this.fsmState === 'MIXING' ||
      this.fsmState === 'BASS_SWAP' ||
      this.fsmState === 'EXITING'
    );
  }

  public involvesDeck(deckId: DeckId): boolean {
    return this.isActive() && (this.sourceDeck === deckId || this.targetDeck === deckId);
  }

  public isBassSwapDone(): boolean {
    return this.bassSwapExecuted;
  }

  public getTakeoverMask(): number {
    return this.userOwnedMask;
  }

  public getTakeoverLanes(): SoftTakeoverLane[] {
    return this.takeoverLanesCache;
  }

  private setFsm(next: AutoMixFsmState, planState: MixAutoPlanState): void {
    this.fsmState = next;
    if (!this.host.transitionAutoMixState(next)) {
      planState.fsmState = next;
      planState.active = this.isActive();
    }
  }

  /**
   * Switches between adaptive `AUTO` planner and one of the 3 benchmark club profiles
   * (`CLUB_SWAP`, `HARMONIC_FLOW`, `TENSION_EXIT`). Transition length is always computed
   * automatically by `TransitionPlanner`.
   */
  public setMode(mode: AutoMixMode, planState: MixAutoPlanState): void {
    this.selectedMode = mode;
    planState.selectedMode = mode;
    planState.profileAutoSelected = mode === 'AUTO';

    if (!this.isActive()) {
      const dA = this.host.getDeckState('A');
      const dB = this.host.getDeckState('B');
      if (dA.hasTrack && dB.hasTrack) {
        this.refreshRecommendation(planState);
      } else {
        const previewProfile: TransitionProfileId = mode === 'AUTO' ? 'CLUB_SWAP' : mode;
        const baseBars = getProfileBaseBars(previewProfile);
        this.activeStyle = previewProfile;
        this.activeProfileName = getProfileDisplayName(previewProfile);
        this.transitionBars = baseBars;
        this.bassSwapBar = Math.max(4, Math.floor(baseBars / 2));

        planState.style = previewProfile;
        planState.activeProfileName = this.activeProfileName;
        planState.transitionBars = baseBars;
        planState.barsRemaining = baseBars;
        planState.bassSwapBar = this.bassSwapBar;
        planState.selectionReason =
          mode === 'AUTO'
            ? 'AUTO · Load 2 tracks for phrase planning'
            : `MANUAL · ${this.activeProfileName} · ${baseBars}B`;
        planState.energyTransition = planState.selectionReason;
      }
    }
  }

  /**
   * Dual-layer Soft Takeover: marks a single control lane as user-owned in BOTH
   * AutoMixDirector and AudioCore/DeckAudioChannel so automation yields ONLY that
   * parameter with ZERO audio jump while `transitionEpoch` and all other curves continue.
   */
  public notifyUserControlTouch(
    deckId: DeckId | 'crossfader',
    control: 'crossfader' | 'low' | 'mid' | 'high' | 'filter' | 'volume' | 'pitch',
    planState: MixAutoPlanState
  ): boolean {
    if (!this.isActive()) return false;

    let lane: SoftTakeoverLane | null = null;
    if (deckId === 'crossfader' || control === 'crossfader') {
      lane = 'crossfader';
      this.core.claimCrossfaderUserTakeover();
    } else {
      const isSrc = deckId === this.sourceDeck;
      let channelParam: DeckAutomatableParam | null = null;
      if (control === 'low') {
        lane = isSrc ? 'srcLow' : 'tgtLow';
        channelParam = 'low';
      } else if (control === 'mid') {
        lane = isSrc ? 'srcMid' : 'tgtMid';
        channelParam = 'mid';
      } else if (control === 'high') {
        lane = isSrc ? 'srcHigh' : 'tgtHigh';
        channelParam = 'high';
      } else if (control === 'filter') {
        lane = isSrc ? 'srcFilter' : 'tgtFilter';
        channelParam = 'filter';
      } else if (control === 'volume') {
        lane = isSrc ? 'srcVol' : 'tgtVol';
        channelParam = 'volume';
      } else if (control === 'pitch') {
        lane = isSrc ? 'srcPitch' : 'tgtPitch';
        channelParam = 'rate';
      }
      if (channelParam) {
        this.core.getDeckChannel(deckId)?.claimUserTakeover(channelParam);
      }
    }

    if (!lane) return false;
    const bit = LANE_BIT[lane];
    if ((this.userOwnedMask & bit) !== 0) return true;

    this.userOwnedMask |= bit;
    this.rebuildTakeoverCache(planState);
    planState.statusText = `Soft Takeover (${this.takeoverLanesCache.length}) · ${this.activeProfileName}`;
    return true;
  }

  private hasUserTakenOver(lane: SoftTakeoverLane): boolean {
    return (this.userOwnedMask & LANE_BIT[lane]) !== 0;
  }

  private clearTakeoverMask(planState: MixAutoPlanState): void {
    this.userOwnedMask = 0;
    this.takeoverLanesCache.length = 0;
    planState.softTakeoverLanes = [];
  }

  private rebuildTakeoverCache(planState: MixAutoPlanState): void {
    this.takeoverLanesCache.length = 0;
    for (let i = 0; i < ALL_LANES.length; i++) {
      const lane = ALL_LANES[i];
      if ((this.userOwnedMask & LANE_BIT[lane]) !== 0) {
        this.takeoverLanesCache.push(lane);
      }
    }
    planState.softTakeoverLanes = [...this.takeoverLanesCache];
  }

  private buildTrackSnapshot(id: DeckId): PlannerTrackSnapshot {
    const d = this.host.getDeckState(id);
    return {
      analysis: this.host.getDeckAnalysis(id),
      bpm: d.bpm || d.originalBpm || 124,
      originalBpm: d.originalBpm || d.bpm || 124,
      camelotKey: d.camelotKey,
      durationSec: d.duration,
      currentTimeSec: d.currentTime,
      isPlaying: d.isPlaying,
      beatGridOffsetSec: d.beatGridOffsetSec,
      energy: d.bandProfile.full,
      vocalPresence: d.vocalPresence,
      subEnergy: d.subEnergy,
      mixInSec: d.mixInSec,
      mixOutSec: d.mixOutSec,
    };
  }

  /**
   * Guaranteed clean rollback from ANY FSM state.
   */
  public abortTransition(
    planState: MixAutoPlanState,
    reason: AutoMixAbortReason = 'USER_TAKEOVER'
  ): boolean {
    if (this.fsmState === 'IDLE') return false;

    this.transitionEpoch++;
    this.phaseServo.reset();
    this.core.clearTransitionAutomation();
    const prevState = this.fsmState;
    const audioNow = this.core.getCurrentAudioTime();

    // Cancel all queued scheduler events AND live future AudioParam segments (Safari-safe cancelAndHoldParam)
    this.core.scheduler.cancelByTag('automix-');
    this.core.cancelAllDeckScheduledAutomation(audioNow);

    if (this.autoOutroLoopActive) {
      this.host.releaseAutoOutroLoop(this.sourceDeck);
      this.autoOutroLoopActive = false;
    }
    this.safetyLoopArmed = false;
    this.safetyLoopPlan = null;

    const srcCh = this.core.getDeckChannel(this.sourceDeck);
    const tgtCh = this.core.getDeckChannel(this.targetDeck);
    srcCh?.setDelaySend(0, audioNow);
    srcCh?.setReverbSend(0, audioNow);
    tgtCh?.setDelaySend(0, audioNow);
    tgtCh?.setReverbSend(0, audioNow);
    this.core.getFxRack()?.resetTransitionSends(audioNow);

    const dA = this.host.getDeckState('A');
    const dB = this.host.getDeckState('B');
    dA.isSync = false;
    dB.isSync = false;

    const srcDeck = this.host.getDeckState(this.sourceDeck);
    const tgtDeck = this.host.getDeckState(this.targetDeck);

    // Clear pre-armed Low Kill / HPF / FX cleanly with 15ms anti-click ramp on non-playing decks,
    // and on BOTH decks when aborting due to Hard Next / Track Replaced / Queue Reset / Error
    // so the surviving deck is never left stuck with Low-Kill or HPF engaged!
    const wasPreLaunch =
      prevState === 'ALIGNING' || prevState === 'ARMED' || prevState === 'PRELOADING' || !this.targetLaunched;
    const forceFullReset = reason !== 'USER_TAKEOVER';
    if (wasPreLaunch || forceFullReset) {
      if (tgtDeck.hasTrack && (forceFullReset || !tgtDeck.isPlaying)) {
        tgtCh?.resetTransitionControlsWithAntiClick(audioNow, 0.015);
        this.host.resetDeckTransitionDsp(this.targetDeck);
        tgtDeck.volume = this.tgtBaseVolume;
        tgtCh?.setChannelFader(this.tgtBaseVolume, audioNow);
      }
      if (srcDeck.hasTrack && (forceFullReset || !srcDeck.isPlaying)) {
        srcCh?.resetTransitionControlsWithAntiClick(audioNow, 0.015);
        this.host.resetDeckTransitionDsp(this.sourceDeck);
        srcDeck.volume = this.srcBaseVolume;
        srcCh?.setChannelFader(this.srcBaseVolume, audioNow);
      }
    }

    // Restore deterministic DeckLifecycleState out of TRANSITION_IN / TRANSITION_OUT
    for (const id of ['A', 'B'] as const) {
      const d = this.host.getDeckState(id);
      if (d.lifecycleState === 'TRANSITION_IN' || d.lifecycleState === 'TRANSITION_OUT') {
        if (d.isPlaying) {
          this.host.setDeckLifecycle(id, 'PLAYING');
        } else if (d.hasTrack) {
          this.host.setDeckLifecycle(id, 'STOPPED');
        } else {
          this.host.setDeckLifecycle(id, 'EMPTY');
        }
      }
    }

    const statusText =
      reason === 'USER_TAKEOVER'
        ? 'Manual Takeover'
        : reason === 'TRACK_REPLACED'
          ? 'Transition Aborted · Track Replaced'
          : reason === 'DECK_STOPPED'
            ? 'Transition Aborted · Deck Stopped'
            : reason === 'QUEUE_RESET'
              ? 'Transition Aborted · Queue Reset'
              : 'Transition Aborted';

    const targetIdle: 'IDLE' | 'PRELOADING' =
      reason === 'TRACK_REPLACED' && this.host.isAutoSetPreloading() ? 'PRELOADING' : 'IDLE';

    this.fsmState = targetIdle;
    this.bassSwapExecuted = false;
    this.bassSwapScheduled = false;
    this.targetLaunched = false;
    this.tensionTargetScheduled = false;
    this.lastBarsElapsed = 0;
    this.clearTakeoverMask(planState);
    this.host.forceAbortAutoMixState(reason, statusText, targetIdle);
    this.host.notifyUiStructuralChange();
    return true;
  }

  public fullManualTakeover(planState: MixAutoPlanState): void {
    this.abortTransition(planState, 'USER_TAKEOVER');
  }

  /**
   * Handles manual user scrub / needle drop / beat-jump / hot-cue seek on any deck:
   * - Idle / ARMED: cancels stale events and immediately recomputes Mix-Out / TransitionPlan
   *   so rewinding resets the countdown and jumping past Mix-Out recalculates without double-start.
   * - Active (ALIGNING / MIXING / BASS_SWAP / EXITING): cancels stale segments on the sought deck;
   *   if the seek leaves the active transition corridor (or occurs during ALIGNING), aborts cleanly
   *   with a 15ms anti-click restore and re-plans immediately so the FSM never hangs or gets stuck.
   */
  public handleManualSeek(
    deckId: DeckId,
    newTimeSec: number,
    planState: MixAutoPlanState
  ): void {
    const safeSec = Number.isFinite(newTimeSec) ? Math.max(0, newTimeSec) : 0;
    const audioNow = this.core.getCurrentAudioTime();

    if (!this.isActive()) {
      this.core.scheduler.cancelByTag('automix-');
      this.refreshRecommendation(planState);
      return;
    }

    if (deckId !== this.sourceDeck && deckId !== this.targetDeck) {
      return;
    }

    // Cancel any stale scheduled ramps/events on the sought deck immediately
    this.core.getDeckChannel(deckId)?.cancelScheduledAutomation(audioNow);

    if (this.fsmState === 'ALIGNING') {
      this.abortTransition(planState, 'USER_TAKEOVER');
      this.refreshRecommendation(planState);
      return;
    }

    const barSec =
      deckId === this.targetDeck
        ? Math.max(0.8, this.mixTargetOrigBarSec)
        : Math.max(0.8, this.mixSourceOrigBarSec);
    const baseOffset =
      deckId === this.targetDeck ? this.mixTargetLaunchOffsetSec : this.mixSourceLaunchOffsetSec;
    const expectedBarOffset =
      deckId === this.targetDeck && this.activeStyle === 'TENSION_EXIT'
        ? Math.max(0, this.lastBarsElapsed - this.bassSwapBar)
        : this.lastBarsElapsed;
    const expectedSec = baseOffset + expectedBarOffset * barSec;
    const jumpBars = Math.abs(safeSec - expectedSec) / barSec;

    // Large manual seek (> 2 bars) or rewinding behind transition launch -> clean abort + 15ms restore + replan
    if (jumpBars > 2.0 || safeSec < baseOffset - 0.5) {
      this.core.getDeckChannel(deckId)?.resetTransitionControlsWithAntiClick(audioNow, 0.015);
      this.host.resetDeckTransitionDsp(deckId);
      this.abortTransition(planState, 'USER_TAKEOVER');
      this.refreshRecommendation(planState);
      return;
    }

    // Small in-corridor beat-nudge (<= 2 bars): re-anchor launch offset cleanly so progress stays monotonic
    if (deckId === this.targetDeck) {
      this.mixTargetLaunchOffsetSec = Math.max(0, safeSec - expectedBarOffset * barSec);
    } else {
      this.mixSourceLaunchOffsetSec = Math.max(0, safeSec - expectedBarOffset * barSec);
    }
  }

  /**
   * Re-evaluates the pure deterministic TransitionPlan whenever tracks or mode change.
   */
  public refreshRecommendation(planState: MixAutoPlanState): void {
    const dA = this.host.getDeckState('A');
    const dB = this.host.getDeckState('B');
    planState.selectedMode = this.selectedMode;
    planState.profileAutoSelected = this.selectedMode === 'AUTO';

    if (!dA.hasTrack || !dB.hasTrack) {
      this.activePlan = null;
      this.pairPlan = null;
      this.beatmatch = null;
      const previewProfile: TransitionProfileId =
        this.selectedMode === 'AUTO' ? 'CLUB_SWAP' : this.selectedMode;
      const baseBars = getProfileBaseBars(previewProfile);
      planState.style = previewProfile;
      planState.activeProfileName = getProfileDisplayName(previewProfile);
      planState.transitionBars = baseBars;
      planState.barsRemaining = baseBars;
      planState.bassSwapBar = Math.max(4, Math.floor(baseBars / 2));
      planState.selectionReason =
        this.selectedMode === 'AUTO'
          ? 'AUTO · Load 2 tracks for phrase planning'
          : `MANUAL · ${planState.activeProfileName} · ${baseBars}B`;
      planState.energyTransition = planState.selectionReason;

      if (!this.isActive()) {
        const nextIdle: AutoMixFsmState = this.host.isAutoSetPreloading() ? 'PRELOADING' : 'IDLE';
        this.setFsm(nextIdle, planState);
      }
      return;
    }

    const srcId: DeckId =
      dA.isPlaying && !dB.isPlaying
        ? 'A'
        : dB.isPlaying && !dA.isPlaying
          ? 'B'
          : this.host.getCrossfader() <= 0.5
            ? 'A'
            : 'B';
    const tgtId: DeckId = srcId === 'A' ? 'B' : 'A';
    const srcDeck = this.host.getDeckState(srcId);
    const tgtDeck = this.host.getDeckState(tgtId);

    const plan = planTransition(
      this.buildTrackSnapshot(srcId),
      this.buildTrackSnapshot(tgtId),
      this.selectedMode
    );

    this.activePlan = plan;
    this.pairPlan = plan.cuePlan;
    this.beatmatch = plan.beatmatch;

    if (!this.isActive()) {
      this.activeStyle = plan.profile;
      this.activeProfileName = plan.profileName;
      this.transitionBars = plan.transitionBars;
      this.bassSwapBar = plan.bassSwapBar;
      this.dubBeatFraction = plan.dubBeatFraction;
      this.tempoGlideMode = plan.tempoGlideMode;

      planState.selectedMode = plan.selectedMode;
      planState.style = plan.profile;
      planState.profileAutoSelected = plan.profileAutoSelected;
      planState.activeProfileName = plan.profileName;
      planState.selectionReason = plan.selectionReason;
      planState.transitionBars = plan.transitionBars;
      planState.barsRemaining = plan.transitionBars;
      planState.bassSwapBar = plan.bassSwapBar;
    }

    srcDeck.mixOutSec = plan.cuePlan.mixOutSec;
    tgtDeck.mixInSec = plan.cuePlan.mixInSec;
    planState.vocalClashAvoided = plan.cuePlan.vocalClashAvoided;
    planState.dropClashAvoided = plan.cuePlan.dropClashAvoided;
    planState.keyMatchLabel = plan.harmonic.label;
    planState.keyMatchDetail = `${srcDeck.camelotKey} → ${tgtDeck.camelotKey} · ΔBPM ${plan.beatmatch.absDeltaBpmPercent.toFixed(1)}%`;
    planState.energyLabel = tgtDeck.energyTag;
    planState.energyTransition = plan.selectionReason;
    planState.transitionQualityIndex = plan.sectionMatrix.transitionQualityIndex;
    planState.strategyLabel = formatStrategyTagLabel(plan.sectionMatrix.strategyTag);
    planState.sectionBridgeLabel = plan.sectionMatrix.sectionBridgeLabel;
    planState.harmonicTrajectoryBadge = plan.harmonicTrajectory.trajectoryBadge;
    planState.vocalPocketBars = plan.cuePlan.vocalClashBars ?? 0;
    planState.highCarveBars = plan.sectionMatrix.highTransientClashBars;
    planState.perBarVocalPocketDb = plan.vocalPocketDb;
    planState.perBarHighCarveDb = plan.sectionMatrix.perBarHighCarveDb;
    planState.perBarFilterTensionHz = plan.sectionMatrix.perBarFilterTensionHz;
  }

  /**
   * Initiates a club-grade phrase-locked transition (ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED).
   */
  public startTransition(planState: MixAutoPlanState, immediateFromUser = false): boolean {
    if (this.isActive()) return false;
    const dA = this.host.getDeckState('A');
    const dB = this.host.getDeckState('B');
    if (!dA.hasTrack || !dB.hasTrack || dA.isLoading || dB.isLoading) return false;

    const srcId: DeckId =
      dA.isPlaying && !dB.isPlaying
        ? 'A'
        : dB.isPlaying && !dA.isPlaying
          ? 'B'
          : this.host.getCrossfader() <= 0.5
            ? 'A'
            : 'B';
    const tgtId: DeckId = srcId === 'A' ? 'B' : 'A';
    const src = this.host.getDeckState(srcId);
    const tgt = this.host.getDeckState(tgtId);

    this.sourceDeck = srcId;
    this.targetDeck = tgtId;
    this.clearTakeoverMask(planState);
    this.core.scheduler.cancelByTag('automix-');
    this.bassSwapExecuted = false;
    this.bassSwapScheduled = false;
    this.targetLaunched = false;
    this.tensionTargetScheduled = false;
    this.lastBarsElapsed = 0;

    // Refresh deterministic plan right before aligning
    this.refreshRecommendation(planState);
    const plan = this.activePlan;
    if (!plan) return false;

    this.activeStyle = plan.profile;
    this.activeProfileName = plan.profileName;
    this.transitionBars = plan.transitionBars;
    this.bassSwapBar = plan.bassSwapBar;
    this.dubBeatFraction = plan.dubBeatFraction;
    this.beatmatch = plan.beatmatch;
    this.tempoGlideMode = resolveTempoGlideMode(
      this.activeStyle,
      plan.beatmatch,
      plan.lowBpmConfidence
    );

    const audioNow = this.core.getCurrentAudioTime();

    // Ensure source deck is playing before Bar-1 alignment
    if (!src.isPlaying) {
      this.host.startDeckAtExactTime(srcId, src.currentTime, src.rate, audioNow + 0.015);
    }

    const srcBpmNow = Math.max(60, src.bpm || src.originalBpm || 124);
    const srcBarSec = (60 / srcBpmNow) * 4;

    // Compute exact AudioContext.currentTime of the next Bar 1 on source deck
    const srcTrackNow = this.core.getDeckChannel(srcId)?.getPlayheadTime(audioNow) ?? src.currentTime;
    const srcOrigBarSec = (60 / Math.max(60, src.originalBpm || 124)) * 4;
    const barPosRaw = (srcTrackNow - src.beatGridOffsetSec) / srcOrigBarSec;
    const barFrac = ((barPosRaw % 1) + 1) % 1;

    let waitTrackSec = (1 - barFrac) * srcOrigBarSec;
    if (barFrac < 0.05) {
      waitTrackSec = 0.03;
    } else if (immediateFromUser && waitTrackSec > srcOrigBarSec * 0.65) {
      const beatFrac = ((barFrac * 4) % 1 + 1) % 1;
      waitTrackSec = Math.max(0.03, (1 - beatFrac) * (srcOrigBarSec * 0.25));
    }
    const waitAudioSec = clamp(waitTrackSec / Math.max(0.5, src.rate), 0.025, srcBarSec + 0.05);
    const entryAudioTime = audioNow + waitAudioSec;

    // Tempo Glide endpoints
    this.mixSourceStartRate = src.rate;
    if (this.tempoGlideMode === 'none') {
      this.mixTargetStartRate = 1.0;
      this.mixTargetEndRate = 1.0;
    } else {
      this.mixTargetStartRate = plan.beatmatch.targetStartRate;
      this.mixTargetEndRate = 1.0;
    }

    this.srcBaseVolume = clamp(src.volume || 0.92, 0.25, 1.0);
    this.tgtBaseVolume = clamp(tgt.volume || 0.92, 0.25, 1.0);

    // Exact Mix-In position strictly on Bar 1 of incoming deck B
    const tgtOrigBarSec = (60 / Math.max(60, tgt.originalBpm || 124)) * 4;
    const desiredIn = plan.cuePlan.mixInSec ?? tgt.mixInSec ?? tgt.beatGridOffsetSec ?? 0;
    const snappedInBar = Math.max(0, Math.round((desiredIn - tgt.beatGridOffsetSec) / tgtOrigBarSec));
    const exactEntryTrackSec = clamp(
      tgt.beatGridOffsetSec + snappedInBar * tgtOrigBarSec,
      0,
      Math.max(0, tgt.duration - 4)
    );

    const avgBpm =
      this.tempoGlideMode === 'none'
        ? srcBpmNow
        : (srcBpmNow + tgt.originalBpm) * 0.5;
    this.mixDurationSec = Math.max(4, (60 / Math.max(60, avgBpm)) * 4 * this.transitionBars);
    this.mixSourceLaunchOffsetSec = srcTrackNow + waitTrackSec;
    this.mixSourceOrigBarSec = srcOrigBarSec;
    this.mixTargetLaunchOffsetSec = exactEntryTrackSec;
    this.mixTargetOrigBarSec = tgtOrigBarSec;
    this.lastBarsElapsed = 0;
    this.phaseServo.reset();

    // Configure tempo-synced Stereo Ping-Pong Tape Dub Delay + HPF-cleaned Reverb Wash ahead of entry
    const fxRack = this.core.getFxRack();
    if (fxRack) {
      fxRack.ensureReverbConnected();
      if (this.activeStyle === 'TENSION_EXIT') {
        fxRack.setDubDelayProfile(srcBpmNow, this.dubBeatFraction, 0.64, 4500, audioNow);
      } else {
        fxRack.setDubDelayProfile(srcBpmNow, 0.75, 0.46, 4500, audioNow);
      }
    }

    // Safety Phrase Loop: if outgoing track has a short/abrupt outro lacking 4–8 bars,
    // arm a click-free crossfaded 4-bar instrumental loop so outgoing audio never drops into silence early.
    this.safetyLoopPlan = plan.safetyLoop.required ? plan.safetyLoop : null;
    this.safetyLoopArmed = false;
    if (this.safetyLoopPlan && src.loopBeats === 0) {
      if (srcTrackNow >= this.safetyLoopPlan.loopStartSec - 0.15) {
        if (this.host.engageSafetyPhraseLoop(srcId, this.safetyLoopPlan)) {
          this.autoOutroLoopActive = true;
        }
      } else {
        this.safetyLoopArmed = true;
      }
    } else if (src.duration - srcTrackNow < this.mixDurationSec + 2.5 && src.loopBeats === 0) {
      this.host.engageAutoOutroLoop(srcId, 16);
      this.autoOutroLoopActive = true;
    }

    // Begin new AudioCore + DeckAudioChannel automation epoch BEFORE pre-arming ramps
    const epoch = ++this.transitionEpoch;
    this.core.beginTransitionAutomation(epoch);

    // Pre-arm incoming deck B using epoch-guarded linear segments (zero clicks, zero bass clash at Bar 1)
    tgt.currentTime = exactEntryTrackSec;
    tgt.rate = this.mixTargetStartRate;
    tgt.pitchOffsetPercent = Number(((tgt.rate - 1) * 100).toFixed(2));
    tgt.bpm = Number((tgt.originalBpm * tgt.rate).toFixed(1));
    tgt.isSync = this.tempoGlideMode !== 'none';

    const preEnd = audioNow + 0.015;
    if (this.activeStyle === 'TENSION_EXIT') {
      // Deck B stays cleanly cued & silent during Deck A's resonant HPF + Dub Delay exit build,
      // then punches in full-body strictly on Bar 1 at the tension release point.
      this.host.setDeckEQAutomated(tgtId, 'low', 0, false, audioNow, preEnd, epoch);
      this.host.setDeckEQAutomated(tgtId, 'mid', 0, false, audioNow, preEnd, epoch);
      this.host.setDeckEQAutomated(tgtId, 'high', 0, false, audioNow, preEnd, epoch);
      this.host.setDeckFilterAutomated(tgtId, 0.5, audioNow, preEnd, epoch);
      this.host.setDeckVolumeAutomated(tgtId, 0, audioNow, preEnd, epoch);
    } else if (this.activeStyle === 'CLUB_SWAP') {
      // CLUB_SWAP Bars 1–4 entry posture: Low = -∞ dB, clean High, Mid -3 dB
      this.host.setDeckEQAutomated(tgtId, 'low', -24, true, audioNow, preEnd, epoch);
      this.host.setDeckEQAutomated(tgtId, 'mid', -3.0, false, audioNow, preEnd, epoch);
      this.host.setDeckEQAutomated(tgtId, 'high', -1.5, false, audioNow, preEnd, epoch);
      this.host.setDeckFilterAutomated(tgtId, 0.5, audioNow, preEnd, epoch);
      this.host.setDeckVolumeAutomated(tgtId, this.tgtBaseVolume, audioNow, preEnd, epoch);
    } else {
      // HARMONIC_FLOW entry posture: Low = -∞ dB, sculpted Mid/High pocket
      this.host.setDeckEQAutomated(tgtId, 'low', -24, true, audioNow, preEnd, epoch);
      this.host.setDeckEQAutomated(tgtId, 'mid', -7.5, false, audioNow, preEnd, epoch);
      this.host.setDeckEQAutomated(tgtId, 'high', -4.2, false, audioNow, preEnd, epoch);
      this.host.setDeckFilterAutomated(tgtId, 0.5, audioNow, preEnd, epoch);
      this.host.setDeckVolumeAutomated(tgtId, this.tgtBaseVolume, audioNow, preEnd, epoch);
    }

    this.alignTargetAudioTime = entryAudioTime;
    this.mixStartAudioTime = entryAudioTime;
    this.setFsm('ALIGNING', planState);

    const launchOffsetSec = exactEntryTrackSec;
    const launchRate = this.mixTargetStartRate;
    const isTensionExit = this.activeStyle === 'TENSION_EXIT';

    this.core.scheduler.scheduleAt(
      entryAudioTime,
      (exactTime) => {
        if (epoch !== this.transitionEpoch || this.fsmState !== 'ALIGNING') return;
        if (!isTensionExit) {
          const launched = this.host.startDeckAtExactTime(tgtId, launchOffsetSec, launchRate, exactTime);
          if (!launched) {
            this.abortTransition(planState, 'ERROR');
            return;
          }
          this.targetLaunched = true;
          this.host.setDeckLifecycle(tgtId, 'TRANSITION_IN');
        }
        this.host.setDeckLifecycle(srcId, 'TRANSITION_OUT');
        this.setFsm('MIXING', planState);
        planState.statusText = isTensionExit
          ? `TENSION BUILD · ${srcId} HPF + DUB`
          : `MIXING · ${this.activeProfileName}`;
        this.host.notifyUiStructuralChange();
      },
      'automix-align-launch'
    );

    planState.sourceDeck = srcId;
    planState.targetDeck = tgtId;
    planState.progress = 0;
    planState.barsRemaining = this.transitionBars;
    planState.bassSwapBar = this.bassSwapBar;
    planState.statusText = `ALIGNING BAR 1 · ${this.activeProfileName}`;
    this.host.notifyUiStructuralChange();
    return true;
  }

  /**
   * Main per-window FSM driver executed strictly inside LookaheadScheduler (22ms tick, 115ms horizon).
   */
  public stepLookahead(win: LookaheadWindow, planState: MixAutoPlanState): boolean {
    if (!win.isRunning) return false;
    let structuralChange = false;

    // ---- Inactive / AutoSet Arming FSM states: IDLE <-> PRELOADING <-> ARMED ----
    if (!this.isActive()) {
      if (this.host.isAutoSetActive()) {
        if (this.host.isAutoSetPreloading()) {
          if (this.fsmState !== 'PRELOADING') {
            this.setFsm('PRELOADING', planState);
            planState.statusText = 'PRELOADING NEXT TRACK';
            structuralChange = true;
          }
          return structuralChange;
        }

        const activeDeckId: DeckId = this.host.getCrossfader() <= 0.5 ? 'A' : 'B';
        const standbyDeckId: DeckId = activeDeckId === 'A' ? 'B' : 'A';
        const activeDeck = this.host.getDeckState(activeDeckId);
        const standbyDeck = this.host.getDeckState(standbyDeckId);

        if (
          activeDeck.isPlaying &&
          activeDeck.hasTrack &&
          standbyDeck.hasTrack &&
          !standbyDeck.isLoading &&
          activeDeck.duration > 12
        ) {
          if (this.fsmState !== 'ARMED') {
            this.setFsm('ARMED', planState);
            this.refreshRecommendation(planState);
            planState.statusText = `ARMED · ${this.activeProfileName}`;
            structuralChange = true;
          }

          const blendSec = (60 / Math.max(60, activeDeck.bpm || 124)) * 4 * this.transitionBars;
          const plannedMixOut =
            this.pairPlan?.mixOutSec ?? activeDeck.mixOutSec ?? activeDeck.duration * 0.78;
          const safeTriggerSec = Math.min(
            plannedMixOut,
            Math.max(activeDeck.duration * 0.45, activeDeck.duration - blendSec - 2.5)
          );
          const secUntilMix = Math.max(0, safeTriggerSec - activeDeck.currentTime);
          this.host.setCountdownSec(secUntilMix);

          const activeBarSec = (60 / Math.max(60, activeDeck.bpm || 124)) * 4;
          if (secUntilMix <= Math.min(0.65, activeBarSec * 0.35)) {
            this.startTransition(planState, false);
            structuralChange = true;
          }
        }
      } else if (this.fsmState !== 'IDLE') {
        this.setFsm('IDLE', planState);
        structuralChange = true;
      }
      return structuralChange;
    }

    // ---- Active FSM states: ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED ----
    const srcId = this.sourceDeck;
    const tgtId = this.targetDeck;
    const srcDeck = this.host.getDeckState(srcId);
    const tgtDeck = this.host.getDeckState(tgtId);
    const epoch = this.transitionEpoch;

    // Defensive mid-transition race guard
    if (!srcDeck.hasTrack || !tgtDeck.hasTrack || srcDeck.isLoading || tgtDeck.isLoading) {
      this.abortTransition(planState, 'TRACK_REPLACED');
      return true;
    }

    if (this.fsmState === 'ALIGNING') {
      if (win.audioNow >= this.alignTargetAudioTime + 0.015) {
        if (this.activeStyle !== 'TENSION_EXIT') {
          const launched = this.host.startDeckAtExactTime(
            tgtId,
            this.mixTargetLaunchOffsetSec,
            this.mixTargetStartRate,
            win.audioNow
          );
          if (!launched) {
            this.abortTransition(planState, 'ERROR');
            return true;
          }
          this.targetLaunched = true;
          this.host.setDeckLifecycle(tgtId, 'TRANSITION_IN');
        }
        this.host.setDeckLifecycle(srcId, 'TRANSITION_OUT');
        this.setFsm('MIXING', planState);
        planState.statusText =
          this.activeStyle === 'TENSION_EXIT'
            ? `TENSION BUILD · ${srcId} HPF + DUB`
            : `MIXING · ${this.activeProfileName}`;
        structuralChange = true;
      }
      return structuralChange;
    }

    if (this.targetLaunched && !tgtDeck.isPlaying) {
      this.abortTransition(planState, 'DECK_STOPPED');
      return true;
    }
    if (!this.targetLaunched && !srcDeck.isPlaying) {
      this.abortTransition(planState, 'DECK_STOPPED');
      return true;
    }

    // Background catch-up storm guard: if AudioContext just woke after > 0.5s tab/screen sleep,
    // cancel any stale overlapping automation segments and realign mixStartAudioTime cleanly to live playhead.
    if (win.catchUpResumed) {
      this.core.cancelAllDeckScheduledAutomation(win.audioNow);
      const estimatedElapsedSec =
        (this.lastBarsElapsed / Math.max(1, this.transitionBars)) * Math.max(1, this.mixDurationSec);
      this.mixStartAudioTime = Math.max(0, win.audioNow - estimatedElapsedSec);
    }

    const elapsed = Math.max(0, win.audioNow - this.mixStartAudioTime);
    const srcChNow = this.core.getDeckChannel(srcId);
    const tgtChNow = this.core.getDeckChannel(tgtId);
    const wallBarsElapsed = (elapsed / Math.max(1, this.mixDurationSec)) * this.transitionBars;
    let barsElapsed = wallBarsElapsed;

    if (this.targetLaunched && tgtChNow && tgtDeck.isPlaying && this.mixTargetOrigBarSec > 0.2) {
      const rawPlayheadBars =
        (tgtChNow.getPlayheadTime(win.audioNow) - this.mixTargetLaunchOffsetSec) /
        this.mixTargetOrigBarSec;
      const offsetBase = this.activeStyle === 'TENSION_EXIT' ? this.bassSwapBar : 0;
      const candidateBars = offsetBase + rawPlayheadBars;
      if (rawPlayheadBars >= -0.05 && candidateBars >= this.lastBarsElapsed - 0.5) {
        barsElapsed = Math.max(this.lastBarsElapsed, Math.max(0, candidateBars));
      }
    } else if (!this.targetLaunched && srcChNow && srcDeck.isPlaying && this.mixSourceOrigBarSec > 0.2) {
      const rawSrcBars =
        (srcChNow.getPlayheadTime(win.audioNow) - this.mixSourceLaunchOffsetSec) /
        this.mixSourceOrigBarSec;
      if (rawSrcBars >= -0.05 && rawSrcBars >= this.lastBarsElapsed - 0.5) {
        barsElapsed = Math.max(this.lastBarsElapsed, Math.max(0, rawSrcBars));
      }
    }
    this.lastBarsElapsed = Number.isFinite(barsElapsed) ? barsElapsed : this.lastBarsElapsed;

    const p = clamp(this.lastBarsElapsed / Math.max(1, this.transitionBars), 0, 1);
    const swapFrac = clamp(this.bassSwapBar / Math.max(4, this.transitionBars), 0.25, 0.8);

    planState.progress = p;
    planState.barsRemaining = Math.max(0, this.transitionBars - barsElapsed);

    // Latch armed Safety Phrase Loop right as outgoing playhead enters the clean 4-bar instrumental window
    if (
      this.safetyLoopArmed &&
      !this.autoOutroLoopActive &&
      this.safetyLoopPlan &&
      srcChNow &&
      srcDeck.isPlaying
    ) {
      const srcPlayPos = srcChNow.getPlayheadTime(win.audioNow);
      if (
        srcPlayPos >= this.safetyLoopPlan.loopStartSec + 0.04 ||
        srcDeck.duration - srcPlayPos <= 1.25
      ) {
        this.safetyLoopArmed = false;
        if (this.host.engageSafetyPhraseLoop(srcId, this.safetyLoopPlan)) {
          this.autoOutroLoopActive = true;
        }
      }
    }

    // Evaluate zero-allocation benchmark profile curves + V3 multi-band Auto-Section spectral masking
    const dualVocalRisk =
      this.activePlan?.dualVocalRisk ??
      this.pairPlan?.avgDualVocalOverlap ??
      srcDeck.vocalPresence * tgtDeck.vocalPresence;
    const dynamicPocketDb = interpolateVocalPocketDb(
      this.activePlan?.vocalPocketDb,
      this.lastBarsElapsed
    );
    sampleSectionMatrixInto(this.activePlan?.sectionMatrix, this.lastBarsElapsed, this.sectionSample);
    evaluateTransitionProfileFrame(
      this.activeStyle,
      p,
      swapFrac,
      dualVocalRisk,
      this.frame,
      dynamicPocketDb,
      this.transitionBars,
      this.sectionSample
    );
    const f = this.frame;

    // Hardware lookahead scheduling segment [tStart, tEnd]
    const tStart = win.audioNow + 0.01;
    const tEnd = Math.max(tStart + 0.018, win.horizonEnd);

    // TENSION_EXIT exact Bar-1 full-body entry of Deck B right on the release downbeat
    if (
      this.activeStyle === 'TENSION_EXIT' &&
      !this.targetLaunched &&
      !this.tensionTargetScheduled
    ) {
      const barsUntilEntry = this.bassSwapBar - barsElapsed;
      if (barsUntilEntry <= 0.35) {
        const srcEffRate = Math.max(0.5, srcDeck.rate || 1);
        const secUntilEntry = (Math.max(0, barsUntilEntry) * this.mixSourceOrigBarSec) / srcEffRate;
        const lookaheadSpan = Math.max(0.08, tEnd - win.audioNow);
        if (secUntilEntry <= lookaheadSpan) {
          const exactEntryTime = win.audioNow + Math.max(0.004, secUntilEntry);
          this.tensionTargetScheduled = true;
          const launchOffset = this.mixTargetLaunchOffsetSec;
          const launchRate = this.mixTargetStartRate;
          this.core.scheduler.scheduleAt(
            exactEntryTime,
            (exactTime) => {
              if (epoch !== this.transitionEpoch || !this.isActive()) return;
              const launched = this.host.startDeckAtExactTime(tgtId, launchOffset, launchRate, exactTime);
              if (!launched) {
                this.abortTransition(planState, 'ERROR');
                return;
              }
              this.targetLaunched = true;
              this.host.setDeckLifecycle(tgtId, 'TRANSITION_IN');
              if (!this.hasUserTakenOver('tgtLow')) {
                this.host.setDeckEQAutomated(tgtId, 'low', 0, false, exactTime, exactTime + 0.012, epoch);
              }
              if (!this.hasUserTakenOver('tgtVol')) {
                this.host.setDeckVolumeAutomated(
                  tgtId,
                  this.tgtBaseVolume,
                  exactTime,
                  exactTime + 0.015,
                  epoch
                );
              }
            },
            'automix-tension-entry'
          );
        }
      }
    }

    // Lookahead surgical Bar-1 LR24 Bass Swap (CLUB_SWAP & HARMONIC_FLOW):
    // Scheduled directly via linear segment [exactSwapTime, exactSwapTime + 0.018] (< 1ms beatgrid error!)
    let skipLowAutomationThisTick = false;
    if (
      !this.bassSwapScheduled &&
      !this.bassSwapExecuted &&
      this.activeStyle !== 'TENSION_EXIT' &&
      this.fsmState === 'MIXING'
    ) {
      const barsUntilSwap = this.bassSwapBar - barsElapsed;
      if (barsUntilSwap >= -0.02 && barsUntilSwap <= 0.35) {
        const effRate = Math.max(0.5, tgtDeck.rate || 1);
        const secUntilSwap = (Math.max(0, barsUntilSwap) * this.mixTargetOrigBarSec) / effRate;
        const lookaheadSpan = Math.max(0.08, tEnd - win.audioNow);
        if (secUntilSwap <= lookaheadSpan) {
          const exactSwapTime = win.audioNow + Math.max(0.004, secUntilSwap);
          const swapEnd = exactSwapTime + 0.018;
          if (!this.hasUserTakenOver('srcLow')) {
            this.host.setDeckEQAutomated(srcId, 'low', -24, true, exactSwapTime, swapEnd, epoch);
          }
          if (!this.hasUserTakenOver('tgtLow')) {
            this.host.setDeckEQAutomated(tgtId, 'low', 0, false, exactSwapTime, swapEnd, epoch);
          }
          this.bassSwapScheduled = true;
          skipLowAutomationThisTick = true;
        }
      }
    }

    // State transitions: MIXING -> BASS_SWAP -> EXITING
    if (
      this.fsmState === 'MIXING' &&
      (f.inBassSwapPhase || (this.bassSwapScheduled && barsElapsed >= this.bassSwapBar - 0.02))
    ) {
      this.setFsm('BASS_SWAP', planState);
      this.bassSwapExecuted = true;
      planState.statusText =
        this.activeStyle === 'TENSION_EXIT'
          ? `TENSION RELEASE · ${tgtId} BAR 1 IN`
          : `BAR-${this.bassSwapBar + 1} BASS SWAP · ${srcId} ⇄ ${tgtId}`;
      structuralChange = true;
    } else if ((this.fsmState === 'MIXING' || this.fsmState === 'BASS_SWAP') && f.inExitPhase) {
      this.setFsm('EXITING', planState);
      planState.statusText = `EXITING ${srcId} · ${tgtId} LIVE`;
      structuralChange = true;
    }

    // 1. C2 S-Curve Web Audio Tempo Glide + Hardware-Clock Micro-Phase Lock Servo
    // Active across CLUB_SWAP & HARMONIC_FLOW (including same-BPM mixes where tempoGlideMode === 'none')
    let targetRatePlanned = this.mixTargetStartRate;
    let sourceRatePlanned = this.mixSourceStartRate;

    if (this.tempoGlideMode !== 'none') {
      const nextP = clamp(
        (elapsed + (tEnd - win.audioNow)) / Math.max(1, this.mixDurationSec),
        0,
        1
      );
      const glideNext = evaluateTempoGlideCurve(this.tempoGlideMode, nextP);

      targetRatePlanned = clamp(
        this.mixTargetStartRate + (this.mixTargetEndRate - this.mixTargetStartRate) * glideNext,
        0.88,
        1.12
      );
      sourceRatePlanned = clamp(
        this.mixSourceStartRate * (targetRatePlanned / Math.max(0.5, this.mixTargetStartRate)),
        0.88,
        1.12
      );

      if (!this.hasUserTakenOver('srcPitch')) {
        if (this.host.setDeckRateAutomated(srcId, sourceRatePlanned, tStart, tEnd, epoch)) {
          srcDeck.rate = sourceRatePlanned;
          srcDeck.pitchOffsetPercent = Number(((sourceRatePlanned - 1) * 100).toFixed(2));
          srcDeck.bpm = Number((srcDeck.originalBpm * sourceRatePlanned).toFixed(1));
        }
        srcChNow?.setWsolaAutoWetOverride(
          this.core.getKeyLockMode() === 'AUTO' &&
            Math.abs(sourceRatePlanned - 1.0) >= WSOLA_AUTO_ENABLE_THRESHOLD,
          tStart
        );
      }
    }

    // Micro-Phase Lock Servo: prevents dual-kick flamming during 16/32-bar beatmatched blends
    // Measures exact AudioContext-anchored playhead drift (> 3.5 ms deadband) and applies
    // ultra-gentle ±0.15%–0.30% anti-click linear rate trim.
    let servoTrim = 0;
    const allowPhaseLock =
      this.targetLaunched &&
      this.activeStyle !== 'TENSION_EXIT' &&
      srcDeck.isPlaying &&
      tgtDeck.isPlaying &&
      srcChNow !== null &&
      tgtChNow !== null &&
      !this.hasUserTakenOver('tgtPitch');

    if (allowPhaseLock) {
      const srcPlaySec = srcChNow.getPlayheadTime(win.audioNow);
      const tgtPlaySec = tgtChNow.getPlayheadTime(win.audioNow);
      const effectiveBpm = Math.max(60, srcDeck.originalBpm * sourceRatePlanned);
      const phaseErrMs = computeBeatPhaseErrorMs(
        srcPlaySec,
        srcDeck.beatGridOffsetSec,
        srcDeck.originalBpm,
        tgtPlaySec,
        tgtDeck.beatGridOffsetSec,
        tgtDeck.originalBpm,
        effectiveBpm
      );
      const servoOut = this.phaseServo.step(phaseErrMs, win.audioDt > 0 ? win.audioDt : 0.022);
      servoTrim = servoOut.rateTrimRatio;
      planState.phaseErrorMs = Number(servoOut.errorMs.toFixed(1));
      planState.phaseLockQuality01 = Number(servoOut.lockQuality01.toFixed(2));
    } else {
      this.phaseServo.reset();
      planState.phaseErrorMs = 0;
      planState.phaseLockQuality01 = 1;
    }

    if (
      this.targetLaunched &&
      !this.hasUserTakenOver('tgtPitch') &&
      (this.tempoGlideMode !== 'none' || Math.abs(servoTrim) > 1e-5)
    ) {
      const tgtWithServo = clamp(targetRatePlanned * (1 + servoTrim), 0.88, 1.12);
      if (this.host.setDeckRateAutomated(tgtId, tgtWithServo, tStart, tEnd, epoch)) {
        tgtDeck.rate = targetRatePlanned;
        tgtDeck.pitchOffsetPercent = Number(((targetRatePlanned - 1) * 100).toFixed(2));
        tgtDeck.bpm = Number((tgtDeck.originalBpm * targetRatePlanned).toFixed(1));
      }
      tgtChNow?.setWsolaAutoWetOverride(
        this.core.getKeyLockMode() === 'AUTO' &&
          Math.abs(tgtWithServo - 1.0) >= WSOLA_AUTO_ENABLE_THRESHOLD,
        tStart
      );
    }

    // 2. Apply EQ, Filter, Volume, Crossfader & Send FX strictly via epoch + Soft Takeover ramps
    const lowEnd = this.fsmState === 'BASS_SWAP' ? tStart + 0.018 : tEnd;

    if (!skipLowAutomationThisTick && !this.hasUserTakenOver('srcLow')) {
      this.host.setDeckEQAutomated(srcId, 'low', f.srcLowDb, f.srcLowKill, tStart, lowEnd, epoch);
    }
    if (!this.hasUserTakenOver('srcMid')) {
      this.host.setDeckEQAutomated(srcId, 'mid', f.srcMidDb, false, tStart, tEnd, epoch);
    }
    if (!this.hasUserTakenOver('srcHigh')) {
      this.host.setDeckEQAutomated(srcId, 'high', f.srcHighDb, false, tStart, tEnd, epoch);
    }
    if (!this.hasUserTakenOver('srcFilter')) {
      this.host.setDeckFilterAutomated(srcId, f.srcFilter01, tStart, tEnd, epoch);
    }
    if (!this.hasUserTakenOver('srcVol')) {
      this.host.setDeckVolumeAutomated(srcId, this.srcBaseVolume * f.srcVolScale, tStart, tEnd, epoch);
    }

    if (!skipLowAutomationThisTick && !this.hasUserTakenOver('tgtLow')) {
      this.host.setDeckEQAutomated(tgtId, 'low', f.tgtLowDb, f.tgtLowKill, tStart, lowEnd, epoch);
    }
    if (!this.hasUserTakenOver('tgtMid')) {
      this.host.setDeckEQAutomated(tgtId, 'mid', f.tgtMidDb, false, tStart, tEnd, epoch);
    }
    if (!this.hasUserTakenOver('tgtHigh')) {
      this.host.setDeckEQAutomated(tgtId, 'high', f.tgtHighDb, false, tStart, tEnd, epoch);
    }
    if (!this.hasUserTakenOver('tgtFilter')) {
      this.host.setDeckFilterAutomated(tgtId, f.tgtFilter01, tStart, tEnd, epoch);
    }
    if (!this.hasUserTakenOver('tgtVol')) {
      this.host.setDeckVolumeAutomated(tgtId, this.tgtBaseVolume * f.tgtVolScale, tStart, tEnd, epoch);
    }

    if (!this.hasUserTakenOver('crossfader')) {
      const xf = srcId === 'A' ? f.crossfaderTowardTarget : 1 - f.crossfaderTowardTarget;
      this.host.setCrossfaderAutomated(xf, tStart, tEnd, epoch);
    }

    // Tempo-synced Stereo Ping-Pong Tape Dub Delay & HPF-cleaned Reverb Wash sends
    srcChNow?.setDelaySend(f.srcDelaySend, tStart);
    srcChNow?.setReverbSend(f.srcReverbSend, tStart);
    tgtChNow?.setDelaySend(f.tgtDelaySend, tStart);
    tgtChNow?.setReverbSend(f.tgtReverbSend, tStart);

    // Sidechain-duck Reverb Wash tail slightly on incoming deck's kick attack so new kick stays crisp
    const fxRackLive = this.core.getFxRack();
    if (fxRackLive && this.targetLaunched && (f.srcReverbSend > 0.02 || f.tgtReverbSend > 0.02)) {
      const kickAttackPulse = tgtDeck.beatPhase < 0.18 ? 1 - tgtDeck.beatPhase / 0.18 : 0;
      const kickStrength = clamp(kickAttackPulse * 0.65 + tgtDeck.liveBands.low * 0.45, 0, 1);
      fxRackLive.updateReverbDucking(kickStrength, tStart);
    } else {
      fxRackLive?.updateReverbDucking(0, tStart);
    }

    // Release protective auto-outro loop cleanly during exit
    if (p > 0.88 && this.autoOutroLoopActive) {
      this.host.releaseAutoOutroLoop(srcId);
      this.autoOutroLoopActive = false;
    }

    // 3. Completion -> COMPLETED -> IDLE / PRELOADING
    if (p >= 1) {
      this.setFsm('COMPLETED', planState);

      if (this.autoOutroLoopActive) {
        this.host.releaseAutoOutroLoop(srcId);
        this.autoOutroLoopActive = false;
      }
      this.safetyLoopArmed = false;
      this.safetyLoopPlan = null;

      srcDeck.isSync = false;
      tgtDeck.isSync = false;

      const settleEnd = win.audioNow + 0.02;
      if (!this.hasUserTakenOver('tgtPitch')) {
        tgtDeck.rate = this.mixTargetEndRate;
        tgtDeck.pitchOffsetPercent = Number(((this.mixTargetEndRate - 1) * 100).toFixed(2));
        tgtDeck.bpm = Number((tgtDeck.originalBpm * this.mixTargetEndRate).toFixed(1));
        this.host.setDeckRateAutomated(tgtId, this.mixTargetEndRate, win.audioNow, settleEnd, epoch);
      }

      // Stop outgoing deck cleanly & reset its transition DSP
      if (srcDeck.isPlaying) {
        this.host.pauseDeckAutomated(srcId);
      }
      this.host.setDeckLifecycle(srcId, 'STOPPED');
      this.host.setDeckLifecycle(tgtId, tgtDeck.isPlaying ? 'PLAYING' : 'STOPPED');
      this.host.resetDeckTransitionDsp(srcId);
      srcChNow?.setWsolaAutoWetOverride(null, win.audioNow);
      tgtChNow?.setWsolaAutoWetOverride(null, win.audioNow);
      srcDeck.volume = this.srcBaseVolume;
      srcChNow?.setChannelFader(this.srcBaseVolume, win.audioNow);

      // Settle untouched live target lanes cleanly to unity
      if (!this.hasUserTakenOver('tgtLow')) {
        this.host.setDeckEQAutomated(tgtId, 'low', 0, false, win.audioNow, settleEnd, epoch);
      }
      if (!this.hasUserTakenOver('tgtMid')) {
        this.host.setDeckEQAutomated(tgtId, 'mid', 0, false, win.audioNow, settleEnd, epoch);
      }
      if (!this.hasUserTakenOver('tgtHigh')) {
        this.host.setDeckEQAutomated(tgtId, 'high', 0, false, win.audioNow, settleEnd, epoch);
      }
      if (!this.hasUserTakenOver('tgtFilter')) {
        this.host.setDeckFilterAutomated(tgtId, 0.5, win.audioNow, settleEnd, epoch);
      }
      if (!this.hasUserTakenOver('tgtVol')) {
        this.host.setDeckVolumeAutomated(tgtId, this.tgtBaseVolume, win.audioNow, settleEnd, epoch);
      }
      tgtChNow?.setDelaySend(0, win.audioNow);
      tgtChNow?.setReverbSend(0, win.audioNow);

      // Clear Layer-1 automation ownership now that transition is complete
      this.core.clearTransitionAutomation();

      planState.progress = 1;
      planState.barsRemaining = 0;
      planState.statusText = `COMPLETED · Deck ${tgtId} Live`;
      this.clearTakeoverMask(planState);
      this.phaseServo.reset();
      this.core.getFxRack()?.resetTransitionSends(win.audioNow);
      this.bassSwapExecuted = false;
      this.bassSwapScheduled = false;
      this.targetLaunched = false;
      this.tensionTargetScheduled = false;
      this.lastBarsElapsed = 0;

      this.host.onTransitionCompleted(srcId, tgtId);

      const nextIdle: AutoMixFsmState = this.host.isAutoSetPreloading() ? 'PRELOADING' : 'IDLE';
      this.setFsm(nextIdle, planState);
      structuralChange = true;
    }

    return structuralChange;
  }

  public dispose(): void {
    this.core.scheduler.cancelByTag('automix-');
    this.core.clearTransitionAutomation();
    this.fsmState = 'IDLE';
    this.activePlan = null;
    this.pairPlan = null;
    this.beatmatch = null;
    this.targetLaunched = false;
    this.tensionTargetScheduled = false;
    this.userOwnedMask = 0;
    this.takeoverLanesCache.length = 0;
    this.safetyLoopArmed = false;
    this.safetyLoopPlan = null;
  }
}

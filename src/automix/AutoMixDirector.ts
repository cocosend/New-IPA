/**
 * ARTSS DJ CREATOR — Club-Grade AutoMixDirector (Zero DOM / Zero UI / Zero rAF)
 *
 * Implements the complete 8-state Finite State Machine:
 *   IDLE -> PRELOADING -> ARMED -> ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED
 *
 * Key Engineering Capabilities:
 * - Strictly clocked on AudioContext.currentTime via LookaheadScheduler (22ms tick, 115ms horizon).
 * - Sample-accurate Bar-1 entry alignment using LookaheadScheduler.scheduleAt(...) &
 *   exact Web Audio AudioParam linearRampToValueAtTime Tempo Glide + micro-phase PLL (< 3ms lock).
 * - Joint Phrase-Lock & Anti-Vocal/Anti-Drop Clash cueing via PhraseCuePlanner.
 * - 4 Adaptive Club Transition Profiles (Club Bass-Swap, Harmonic Long, Echo-Out Dub Freeze,
 *   Filter Tension Drop-Swap) with automatic selection by ΔBPM, ΔEnergy, Camelot + manual override.
 * - Soft Takeover: per-control ownership mask so manually touching crossfader/EQ/filter/volume/pitch
 *   smoothly yields ONLY that parameter with ZERO audio jump while the rest of the blend continues.
 */

import type {
  AutoMixFsmState,
  DeckId,
  DeckRuntimeState,
  MixAutoPlanState,
  MixAutoStyle,
  SoftTakeoverLane,
  TransitionBars,
} from '../types';
import type { AudioCore } from '../audio/AudioCore';
import type { LookaheadWindow } from '../audio/LookaheadScheduler';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import {
  evaluateHarmonicPair,
  resolveBeatmatchSolution,
  type BeatmatchSolution,
} from './HarmonicEngine';
import { planPairPhraseCues, type PairPhraseCuePlan } from './PhraseCuePlanner';
import {
  evaluateTempoGlideCurve,
  evaluateTransitionProfileFrame,
  getProfileDisplayName,
  resolveTempoGlideMode,
  selectAdaptiveTransitionProfile,
  type TempoGlideMode,
  type TransitionControlFrame,
} from './TransitionProfiles';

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
  setCrossfaderAutomated(value01: number, atTime: number): void;
  setDeckEQAutomated(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    valueDb: number,
    killed: boolean,
    atTime: number,
    tau?: number
  ): void;
  setDeckFilterAutomated(deckId: DeckId, pos01: number, atTime: number): void;
  setDeckVolumeAutomated(deckId: DeckId, vol01: number, atTime: number): void;
  setDeckRateAutomated(deckId: DeckId, rate: number, startAt: number, endAt: number): void;
  startDeckAtExactTime(deckId: DeckId, trackOffsetSec: number, rate: number, exactAudioTime: number): boolean;
  pauseDeckAutomated(deckId: DeckId): void;
  engageAutoOutroLoop(deckId: DeckId, beats: number): void;
  releaseAutoOutroLoop(deckId: DeckId): void;
  resetDeckTransitionDsp(deckId: DeckId): void;
  setDeckStemVocalBlend(srcId: DeckId, tgtId: DeckId, blend01: number): void;
  onTransitionCompleted(srcId: DeckId, tgtId: DeckId): void;
  notifyUiStructuralChange(): void;
}

export class AutoMixDirector {
  private readonly core: AudioCore;
  private readonly host: AutoMixHostBridge;

  private fsmState: AutoMixFsmState = 'IDLE';
  private sourceDeck: DeckId = 'A';
  private targetDeck: DeckId = 'B';

  private manualStyleOverride: MixAutoStyle | null = null;
  private manualBarsOverride: TransitionBars | null = null;
  private activeStyle: MixAutoStyle = 'BASS_SWAP';
  private activeProfileName = 'CLUB BASS-SWAP';
  private transitionBars: TransitionBars = 16;
  private tempoGlideMode: TempoGlideMode = 'scurve';
  private dubBeatFraction: 0.75 | 0.5 = 0.75;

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
  private bassSwapBar = 8;
  private mixTargetLaunchOffsetSec = 0;
  private mixTargetOrigBarSec = 2;
  private lastBarsElapsed = 0;
  private autoOutroLoopActive = false;

  // Soft Takeover ownership bitmask (per-parameter, zero jump)
  private userOwnedMask = 0;
  private readonly takeoverLanesCache: SoftTakeoverLane[] = [];

  // Preallocated zero-GC evaluation frame
  private readonly frame: TransitionControlFrame = {
    crossfaderTowardTarget: 0,
    srcLowDb: 0,
    srcLowKill: false,
    srcMidDb: 0,
    srcHighDb: 0,
    srcFilter01: 0.5,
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

  public isActive(): boolean {
    return (
      this.fsmState === 'ALIGNING' ||
      this.fsmState === 'MIXING' ||
      this.fsmState === 'BASS_SWAP' ||
      this.fsmState === 'EXITING'
    );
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

  public setManualStyle(style: MixAutoStyle, planState: MixAutoPlanState): void {
    this.manualStyleOverride = style;
    this.activeStyle = style;
    this.activeProfileName = getProfileDisplayName(style);
    planState.style = style;
    planState.profileAutoSelected = false;
    planState.activeProfileName = this.activeProfileName;
    if (!this.isActive() && this.manualBarsOverride === null) {
      const defBars: TransitionBars =
        style === 'SMOOTH' ? 32 : style === 'ECHO_OUT' ? 8 : 16;
      this.transitionBars = defBars;
      planState.transitionBars = defBars;
      planState.barsRemaining = defBars;
    }
  }

  public clearManualStyleOverride(planState: MixAutoPlanState): void {
    this.manualStyleOverride = null;
    planState.profileAutoSelected = true;
    this.refreshRecommendation(planState);
  }

  public setTransitionBars(bars: TransitionBars, planState: MixAutoPlanState): void {
    this.manualBarsOverride = bars;
    this.transitionBars = bars;
    planState.transitionBars = bars;
    planState.phraseAlignBars = bars === 32 ? 32 : 16;
    if (!this.isActive()) {
      planState.barsRemaining = bars;
    }
    this.refreshRecommendation(planState);
  }

  /**
   * Soft Takeover: marks a single control lane as user-owned so AutoMixDirector
   * smoothly yields that control with ZERO audio jump while keeping all other lanes live.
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
    } else {
      const isSrc = deckId === this.sourceDeck;
      if (control === 'low') lane = isSrc ? 'srcLow' : 'tgtLow';
      else if (control === 'mid') lane = isSrc ? 'srcMid' : 'tgtMid';
      else if (control === 'high') lane = isSrc ? 'srcHigh' : 'tgtHigh';
      else if (control === 'filter') lane = isSrc ? 'srcFilter' : 'tgtFilter';
      else if (control === 'volume') lane = isSrc ? 'srcVol' : 'tgtVol';
      else if (control === 'pitch') lane = isSrc ? 'srcPitch' : 'tgtPitch';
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

  /**
   * Full Manual Takeover (explicit user button): cleanly hands over everything with zero jumps.
   */
  public fullManualTakeover(planState: MixAutoPlanState): void {
    if (!this.isActive() && this.fsmState !== 'ARMED') return;
    this.core.scheduler.cancelByTag('automix-');
    if (this.autoOutroLoopActive) {
      this.host.releaseAutoOutroLoop(this.sourceDeck);
      this.autoOutroLoopActive = false;
    }
    const dA = this.host.getDeckState('A');
    const dB = this.host.getDeckState('B');
    dA.isSync = false;
    dB.isSync = false;

    this.fsmState = 'IDLE';
    this.bassSwapExecuted = false;
    this.bassSwapScheduled = false;
    this.lastBarsElapsed = 0;
    this.clearTakeoverMask(planState);
    planState.active = false;
    planState.fsmState = 'IDLE';
    planState.statusText = 'Manual Takeover';
    this.host.notifyUiStructuralChange();
  }

  /**
   * Re-evaluates pair Camelot compatibility, adaptive profile recommendation,
   * and phrase-locked Bar-1 cues whenever tracks change.
   */
  public refreshRecommendation(planState: MixAutoPlanState): void {
    const dA = this.host.getDeckState('A');
    const dB = this.host.getDeckState('B');
    if (!dA.hasTrack || !dB.hasTrack) {
      this.pairPlan = null;
      this.beatmatch = null;
      if (!this.isActive()) {
        this.fsmState = this.host.isAutoSetPreloading() ? 'PRELOADING' : 'IDLE';
        planState.fsmState = this.fsmState;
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

    const harmonic = evaluateHarmonicPair(srcDeck.camelotKey, tgtDeck.camelotKey);
    const bm = resolveBeatmatchSolution(tgtDeck.originalBpm, srcDeck.bpm || srcDeck.originalBpm);
    this.beatmatch = bm;

    const autoChoice = selectAdaptiveTransitionProfile(
      bm,
      harmonic,
      srcDeck.bandProfile.full,
      tgtDeck.bandProfile.full,
      srcDeck.bpm || srcDeck.originalBpm
    );

    if (!this.isActive()) {
      if (this.manualStyleOverride === null) {
        this.activeStyle = autoChoice.style;
        this.activeProfileName = autoChoice.profileName;
        planState.style = autoChoice.style;
        planState.profileAutoSelected = true;
        planState.activeProfileName = autoChoice.profileName;
      } else {
        this.activeStyle = this.manualStyleOverride;
        this.activeProfileName = getProfileDisplayName(this.manualStyleOverride);
        planState.style = this.activeStyle;
        planState.profileAutoSelected = false;
        planState.activeProfileName = this.activeProfileName;
      }

      if (this.manualBarsOverride === null) {
        this.transitionBars = autoChoice.recommendedBars;
        planState.transitionBars = this.transitionBars;
        planState.barsRemaining = this.transitionBars;
      }
      this.dubBeatFraction = autoChoice.dubBeatFraction;
      this.tempoGlideMode = resolveTempoGlideMode(this.activeStyle, bm);
    }

    const srcAnalysis = this.host.getDeckAnalysis(srcId);
    const tgtAnalysis = this.host.getDeckAnalysis(tgtId);
    if (srcAnalysis && tgtAnalysis) {
      const cuePlan = planPairPhraseCues(
        srcAnalysis,
        tgtAnalysis,
        this.transitionBars,
        srcDeck.isPlaying ? srcDeck.currentTime : undefined
      );
      this.pairPlan = cuePlan;
      this.bassSwapBar = cuePlan.bassSwapBar;
      srcDeck.mixOutSec = cuePlan.mixOutSec;
      tgtDeck.mixInSec = cuePlan.mixInSec;

      planState.bassSwapBar = cuePlan.bassSwapBar;
      planState.vocalClashAvoided = cuePlan.vocalClashAvoided;
      planState.dropClashAvoided = cuePlan.dropClashAvoided;
    }

    planState.keyMatchLabel = harmonic.label;
    planState.keyMatchDetail = `${srcDeck.camelotKey} → ${tgtDeck.camelotKey} · ΔBPM ${bm.absDeltaBpmPercent.toFixed(1)}%`;
    planState.energyLabel = tgtDeck.energyTag;
    planState.energyTransition = autoChoice.reason;
  }

  /**
   * Initiates a club-grade phrase-locked transition (enters ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED).
   */
  public startTransition(planState: MixAutoPlanState, immediateFromUser = false): boolean {
    const dA = this.host.getDeckState('A');
    const dB = this.host.getDeckState('B');
    if (!dA.hasTrack || !dB.hasTrack) return false;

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
    this.lastBarsElapsed = 0;

    // Refresh pair harmonic/phrase/profile calculation right before aligning
    this.refreshRecommendation(planState);

    const bm =
      this.beatmatch ?? resolveBeatmatchSolution(tgt.originalBpm, src.bpm || src.originalBpm);
    this.beatmatch = bm;
    this.tempoGlideMode = resolveTempoGlideMode(this.activeStyle, bm);

    const audioNow = this.core.getCurrentAudioTime();

    // Ensure source deck is playing before alignment
    if (!src.isPlaying) {
      this.host.startDeckAtExactTime(srcId, src.currentTime, src.rate, audioNow + 0.015);
    }

    const srcBpmNow = Math.max(60, src.bpm || src.originalBpm || 124);
    const srcBeatSec = 60 / srcBpmNow;
    const srcBarSec = srcBeatSec * 4;

    // Compute exact AudioContext.currentTime of the next Bar 1 on source deck!
    const srcTrackNow = this.core.getDeckChannel(srcId)?.getPlayheadTime(audioNow) ?? src.currentTime;
    const srcOrigBarSec = (60 / Math.max(60, src.originalBpm || 124)) * 4;
    const barPosRaw = (srcTrackNow - src.beatGridOffsetSec) / srcOrigBarSec;
    const barFrac = ((barPosRaw % 1) + 1) % 1;

    // If user clicked MixAuto right on/near a beat or we're already within 80ms of Bar 1, lock crisp Bar 1
    // Otherwise wait up to 1 bar max (or next beat if immediate & bar remaining > 1.8s)
    let waitTrackSec = (1 - barFrac) * srcOrigBarSec;
    if (barFrac < 0.05) {
      waitTrackSec = 0.03;
    } else if (immediateFromUser && waitTrackSec > srcOrigBarSec * 0.65) {
      // Snap to nearest upcoming downbeat/half-bar for responsive manual trigger without losing grid lock
      const beatFrac = ((barFrac * 4) % 1 + 1) % 1;
      waitTrackSec = Math.max(0.03, (1 - beatFrac) * (srcOrigBarSec * 0.25));
    }
    const waitAudioSec = clamp(waitTrackSec / Math.max(0.5, src.rate), 0.025, srcBarSec + 0.05);
    const entryAudioTime = audioNow + waitAudioSec;

    // Tempo Glide endpoints
    this.mixSourceStartRate = src.rate;
    if (this.tempoGlideMode === 'none') {
      // Echo-Out with >8% BPM gap: Target B enters at its natural 1.00 rate!
      this.mixTargetStartRate = 1.0;
      this.mixTargetEndRate = 1.0;
    } else {
      this.mixTargetStartRate = bm.targetStartRate;
      this.mixTargetEndRate = 1.0;
    }

    this.srcBaseVolume = clamp(src.volume || 0.92, 0.25, 1.0);
    this.tgtBaseVolume = clamp(tgt.volume || 0.92, 0.25, 1.0);

    // Exact Mix-In position strictly on Bar 1 of incoming deck B
    const tgtOrigBarSec = (60 / Math.max(60, tgt.originalBpm || 124)) * 4;
    const desiredIn = this.pairPlan?.mixInSec ?? tgt.mixInSec ?? tgt.beatGridOffsetSec ?? 0;
    const snappedInBar = Math.max(0, Math.round((desiredIn - tgt.beatGridOffsetSec) / tgtOrigBarSec));
    const exactEntryTrackSec = clamp(
      tgt.beatGridOffsetSec + snappedInBar * tgtOrigBarSec,
      0,
      Math.max(0, tgt.duration - 4)
    );

    // Total transition duration across exact transitionBars (using average BPM across tempo glide)
    const avgBpm =
      this.tempoGlideMode === 'none'
        ? srcBpmNow
        : (srcBpmNow + tgt.originalBpm) * 0.5;
    this.mixDurationSec = Math.max(4, (60 / Math.max(60, avgBpm)) * 4 * this.transitionBars);
    this.bassSwapBar = this.pairPlan?.bassSwapBar ?? Math.max(2, Math.floor(this.transitionBars / 2));
    this.mixTargetLaunchOffsetSec = exactEntryTrackSec;
    this.mixTargetOrigBarSec = tgtOrigBarSec;
    this.lastBarsElapsed = 0;

    // Configure tempo-synced FX rack ahead of entry
    const fxRack = this.core.getFxRack();
    if (fxRack) {
      fxRack.ensureReverbConnected();
      if (this.activeStyle === 'ECHO_OUT') {
        fxRack.setDubDelayProfile(srcBpmNow, this.dubBeatFraction, 0.66, 1750, audioNow);
      } else {
        fxRack.setDubDelayProfile(srcBpmNow, 0.75, 0.48, 1850, audioNow);
      }
    }

    // Protect outgoing track with quantized 8-beat outro loop if it would run out mid-transition
    if (src.duration - srcTrackNow < this.mixDurationSec + 2.5 && src.loopBeats === 0) {
      this.host.engageAutoOutroLoop(srcId, 8);
      this.autoOutroLoopActive = true;
    }

    // Prepare incoming deck B state (Low = -∞ dB kill for blend profiles so zero bass clash at Bar 1!)
    tgt.currentTime = exactEntryTrackSec;
    tgt.rate = this.mixTargetStartRate;
    tgt.pitchOffsetPercent = Number(((tgt.rate - 1) * 100).toFixed(2));
    tgt.bpm = Number((tgt.originalBpm * tgt.rate).toFixed(1));
    tgt.isSync = this.tempoGlideMode !== 'none';

    const preLowKill = this.activeStyle !== 'ECHO_OUT';
    this.host.setDeckEQAutomated(tgtId, 'low', preLowKill ? -24 : 0, preLowKill, audioNow, 0.01);
    this.host.setDeckEQAutomated(tgtId, 'mid', this.activeStyle === 'ECHO_OUT' ? -18 : -6, false, audioNow, 0.01);
    this.host.setDeckEQAutomated(tgtId, 'high', this.activeStyle === 'ECHO_OUT' ? -14 : -4, false, audioNow, 0.01);
    if (this.activeStyle === 'FILTER_SWEEP') {
      this.host.setDeckFilterAutomated(tgtId, 0.24, audioNow);
    } else {
      this.host.setDeckFilterAutomated(tgtId, 0.5, audioNow);
    }

    this.alignTargetAudioTime = entryAudioTime;
    this.mixStartAudioTime = entryAudioTime;
    this.fsmState = 'ALIGNING';

    // Schedule sample-accurate Bar-1 playback launch on AudioContext.currentTime!
    const launchOffsetSec = exactEntryTrackSec;
    const launchRate = this.mixTargetStartRate;
    this.core.scheduler.scheduleAt(
      entryAudioTime,
      (exactTime) => {
        if (this.fsmState !== 'ALIGNING') return;
        this.host.startDeckAtExactTime(tgtId, launchOffsetSec, launchRate, exactTime);
        this.fsmState = 'MIXING';
        planState.fsmState = 'MIXING';
        planState.statusText = `MIXING · ${this.activeProfileName}`;
        this.host.notifyUiStructuralChange();
      },
      'automix-align-launch'
    );

    planState.active = true;
    planState.fsmState = 'ALIGNING';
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
            this.fsmState = 'PRELOADING';
            planState.fsmState = 'PRELOADING';
            planState.statusText = 'PRELOADING NEXT TRACK';
            structuralChange = true;
          }
          return structuralChange;
        }

        const activeDeckId: DeckId = this.host.getCrossfader() <= 0.5 ? 'A' : 'B';
        const standbyDeckId: DeckId = activeDeckId === 'A' ? 'B' : 'A';
        const activeDeck = this.host.getDeckState(activeDeckId);
        const standbyDeck = this.host.getDeckState(standbyDeckId);

        if (activeDeck.isPlaying && activeDeck.hasTrack && standbyDeck.hasTrack && activeDeck.duration > 12) {
          if (this.fsmState !== 'ARMED') {
            this.fsmState = 'ARMED';
            planState.fsmState = 'ARMED';
            this.refreshRecommendation(planState);
            planState.statusText = `ARMED · ${this.activeProfileName}`;
            structuralChange = true;
          }

          const blendSec = (60 / Math.max(60, activeDeck.bpm || 124)) * 4 * this.transitionBars;
          const plannedMixOut = this.pairPlan?.mixOutSec ?? activeDeck.mixOutSec ?? activeDeck.duration * 0.78;
          const safeTriggerSec = Math.min(
            plannedMixOut,
            Math.max(activeDeck.duration * 0.45, activeDeck.duration - blendSec - 2.5)
          );
          const secUntilMix = Math.max(0, safeTriggerSec - activeDeck.currentTime);
          this.host.setCountdownSec(secUntilMix);

          // Trigger ALIGNING slightly before Bar 1 so ALIGNING locks exact Bar 1 with zero miss!
          const activeBarSec = (60 / Math.max(60, activeDeck.bpm || 124)) * 4;
          if (secUntilMix <= Math.min(0.65, activeBarSec * 0.35)) {
            this.startTransition(planState, false);
            structuralChange = true;
          }
        }
      } else if (this.fsmState !== 'IDLE') {
        this.fsmState = 'IDLE';
        planState.fsmState = 'IDLE';
        structuralChange = true;
      }
      return structuralChange;
    }

    // ---- Active FSM states: ALIGNING -> MIXING -> BASS_SWAP -> EXITING -> COMPLETED ----
    const srcId = this.sourceDeck;
    const tgtId = this.targetDeck;
    const srcDeck = this.host.getDeckState(srcId);
    const tgtDeck = this.host.getDeckState(tgtId);

    if (this.fsmState === 'ALIGNING') {
      // Fallback safety: if audioNow already passed alignTargetAudioTime, launch immediately
      if (win.audioNow >= this.alignTargetAudioTime + 0.015) {
        this.host.startDeckAtExactTime(tgtId, tgtDeck.currentTime, this.mixTargetStartRate, win.audioNow);
        this.fsmState = 'MIXING';
        planState.fsmState = 'MIXING';
        planState.statusText = `MIXING · ${this.activeProfileName}`;
        structuralChange = true;
      }
      return structuralChange;
    }

    const elapsed = Math.max(0, win.audioNow - this.mixStartAudioTime);
    const tgtChNow = this.core.getDeckChannel(tgtId);
    const wallBarsElapsed = (elapsed / Math.max(1, this.mixDurationSec)) * this.transitionBars;
    let barsElapsed = wallBarsElapsed;
    if (tgtChNow && tgtDeck.isPlaying && this.mixTargetOrigBarSec > 0.2) {
      const rawPlayheadBars =
        (tgtChNow.getPlayheadTime(win.audioNow) - this.mixTargetLaunchOffsetSec) /
        this.mixTargetOrigBarSec;
      // Guard against loop wraps or manual seek jumps while keeping bar-locked precision
      if (rawPlayheadBars >= -0.05 && rawPlayheadBars >= this.lastBarsElapsed - 0.5) {
        barsElapsed = Math.max(this.lastBarsElapsed, Math.max(0, rawPlayheadBars));
      }
    }
    this.lastBarsElapsed = barsElapsed;

    const p = clamp(barsElapsed / Math.max(1, this.transitionBars), 0, 1);
    const swapFrac = clamp(this.bassSwapBar / Math.max(4, this.transitionBars), 0.3, 0.7);

    planState.progress = p;
    planState.barsRemaining = Math.max(0, this.transitionBars - barsElapsed);

    // Evaluate zero-allocation profile curves
    const dualVocalRisk = this.pairPlan?.avgDualVocalOverlap ?? (srcDeck.vocalPresence * tgtDeck.vocalPresence);
    evaluateTransitionProfileFrame(this.activeStyle, p, swapFrac, dualVocalRisk, this.frame);
    const f = this.frame;

    // Hardware lookahead scheduling window [tStart, tEnd]
    const tStart = win.audioNow + 0.012;
    const tEnd = win.horizonEnd;

    // Lookahead surgical Bar-1 Bass Swap: schedule exact AudioContext timestamp when within 115ms horizon (< 1ms grid error!)
    let skipLowAutomationThisTick = false;
    if (
      !this.bassSwapScheduled &&
      !this.bassSwapExecuted &&
      this.activeStyle !== 'ECHO_OUT' &&
      this.fsmState === 'MIXING'
    ) {
      const barsUntilSwap = this.bassSwapBar - barsElapsed;
      if (barsUntilSwap >= -0.01 && barsUntilSwap <= 0.35) {
        const effRate = Math.max(0.5, tgtDeck.rate || 1);
        const secUntilSwap = (Math.max(0, barsUntilSwap) * this.mixTargetOrigBarSec) / effRate;
        const lookaheadSpan = Math.max(0.08, tEnd - win.audioNow);
        if (secUntilSwap <= lookaheadSpan) {
          const exactSwapTime = win.audioNow + Math.max(0.004, secUntilSwap);
          if (!this.hasUserTakenOver('srcLow')) {
            this.host.setDeckEQAutomated(srcId, 'low', -24, true, exactSwapTime, 0.006);
          }
          if (!this.hasUserTakenOver('tgtLow')) {
            this.host.setDeckEQAutomated(tgtId, 'low', 0, false, exactSwapTime, 0.006);
          }
          this.bassSwapScheduled = true;
          skipLowAutomationThisTick = true;
        }
      }
    }

    // State transitions: MIXING -> BASS_SWAP -> EXITING
    if (this.fsmState === 'MIXING' && (f.inBassSwapPhase || (this.bassSwapScheduled && barsElapsed >= this.bassSwapBar - 0.02))) {
      this.fsmState = 'BASS_SWAP';
      this.bassSwapExecuted = true;
      planState.fsmState = 'BASS_SWAP';
      planState.statusText =
        this.activeStyle === 'ECHO_OUT'
          ? `DUB FREEZE DROP · ${tgtId} IN`
          : this.activeStyle === 'FILTER_SWEEP'
            ? `DROP-SWAP · ${tgtId} BASS IN`
            : `BAR-1 BASS SWAP · ${srcId} ⇄ ${tgtId}`;
      structuralChange = true;
    } else if ((this.fsmState === 'MIXING' || this.fsmState === 'BASS_SWAP') && f.inExitPhase) {
      this.fsmState = 'EXITING';
      planState.fsmState = 'EXITING';
      planState.statusText = `EXITING ${srcId} · ${tgtId} LIVE`;
      structuralChange = true;
    }

    // 1. Web Audio AudioParam Tempo Glide + Micro-Phase PLL (respects Soft Takeover on srcPitch/tgtPitch)
    if (this.tempoGlideMode !== 'none') {
      const nextP = clamp((elapsed + (tEnd - win.audioNow)) / Math.max(1, this.mixDurationSec), 0, 1);
      const glideNext = evaluateTempoGlideCurve(this.tempoGlideMode, nextP);

      const targetRatePlanned = clamp(
        this.mixTargetStartRate + (this.mixTargetEndRate - this.mixTargetStartRate) * glideNext,
        0.88,
        1.12
      );
      const sourceRatePlanned = clamp(
        this.mixSourceStartRate * (targetRatePlanned / Math.max(0.5, this.mixTargetStartRate)),
        0.88,
        1.12
      );

      // Gentle Micro-Phase PLL lock (keeps beats sample-tight across 32-bar blends without pitch warble)
      let phaseErr = srcDeck.beatPhase - tgtDeck.beatPhase;
      if (phaseErr > 0.5) phaseErr -= 1;
      if (phaseErr < -0.5) phaseErr += 1;
      const pllTrim = clamp(phaseErr * 0.016, -0.006, 0.006);

      if (!this.hasUserTakenOver('srcPitch')) {
        srcDeck.rate = sourceRatePlanned;
        srcDeck.pitchOffsetPercent = Number(((sourceRatePlanned - 1) * 100).toFixed(2));
        srcDeck.bpm = Number((srcDeck.originalBpm * sourceRatePlanned).toFixed(1));
        this.host.setDeckRateAutomated(srcId, sourceRatePlanned, tStart, tEnd);
      }

      if (!this.hasUserTakenOver('tgtPitch')) {
        const tgtWithPll = clamp(targetRatePlanned * (1 + pllTrim), 0.88, 1.12);
        tgtDeck.rate = targetRatePlanned;
        tgtDeck.pitchOffsetPercent = Number(((targetRatePlanned - 1) * 100).toFixed(2));
        tgtDeck.bpm = Number((tgtDeck.originalBpm * targetRatePlanned).toFixed(1));
        this.host.setDeckRateAutomated(tgtId, tgtWithPll, tStart, tEnd);
      }
    }

    // 2. Apply EQ, Filter, Volume, Crossfader & Send FX (strictly respecting per-lane Soft Takeover!)
    const swapTau = this.fsmState === 'BASS_SWAP' ? 0.009 : 0.018;

    if (!skipLowAutomationThisTick && !this.hasUserTakenOver('srcLow')) {
      this.host.setDeckEQAutomated(srcId, 'low', f.srcLowDb, f.srcLowKill, tStart, swapTau);
    }
    if (!this.hasUserTakenOver('srcMid')) {
      this.host.setDeckEQAutomated(srcId, 'mid', f.srcMidDb, false, tStart, 0.02);
    }
    if (!this.hasUserTakenOver('srcHigh')) {
      this.host.setDeckEQAutomated(srcId, 'high', f.srcHighDb, false, tStart, 0.02);
    }
    if (!this.hasUserTakenOver('srcFilter')) {
      this.host.setDeckFilterAutomated(srcId, f.srcFilter01, tStart);
    }
    if (!this.hasUserTakenOver('srcVol')) {
      this.host.setDeckVolumeAutomated(srcId, this.srcBaseVolume * f.srcVolScale, tStart);
    }

    if (!skipLowAutomationThisTick && !this.hasUserTakenOver('tgtLow')) {
      this.host.setDeckEQAutomated(tgtId, 'low', f.tgtLowDb, f.tgtLowKill, tStart, swapTau);
    }
    if (!this.hasUserTakenOver('tgtMid')) {
      this.host.setDeckEQAutomated(tgtId, 'mid', f.tgtMidDb, false, tStart, 0.02);
    }
    if (!this.hasUserTakenOver('tgtHigh')) {
      this.host.setDeckEQAutomated(tgtId, 'high', f.tgtHighDb, false, tStart, 0.02);
    }
    if (!this.hasUserTakenOver('tgtFilter')) {
      this.host.setDeckFilterAutomated(tgtId, f.tgtFilter01, tStart);
    }
    if (!this.hasUserTakenOver('tgtVol')) {
      this.host.setDeckVolumeAutomated(tgtId, this.tgtBaseVolume * f.tgtVolScale, tStart);
    }

    if (!this.hasUserTakenOver('crossfader')) {
      const xf = srcId === 'A' ? f.crossfaderTowardTarget : 1 - f.crossfaderTowardTarget;
      this.host.setCrossfaderAutomated(xf, tStart);
    }

    // Tempo-synced Dub Delay & Reverb Wash sends
    const srcCh = this.core.getDeckChannel(srcId);
    const tgtCh = this.core.getDeckChannel(tgtId);
    srcCh?.setDelaySend(f.srcDelaySend, tStart);
    srcCh?.setReverbSend(f.srcReverbSend, tStart);
    tgtCh?.setDelaySend(f.tgtDelaySend, tStart);
    tgtCh?.setReverbSend(f.tgtReverbSend, tStart);

    // Optional STEM vocal handoff if legacy STEM style manually chosen
    if (this.activeStyle === 'STEM') {
      const stemBlend = clamp((p - 0.25) / 0.5, 0, 1);
      this.host.setDeckStemVocalBlend(srcId, tgtId, stemBlend);
    }

    // Release protective auto-outro loop cleanly during exit
    if (p > 0.88 && this.autoOutroLoopActive) {
      this.host.releaseAutoOutroLoop(srcId);
      this.autoOutroLoopActive = false;
    }

    // 3. Completion -> COMPLETED -> IDLE / PRELOADING
    if (p >= 1) {
      this.fsmState = 'COMPLETED';
      planState.fsmState = 'COMPLETED';

      if (this.autoOutroLoopActive) {
        this.host.releaseAutoOutroLoop(srcId);
        this.autoOutroLoopActive = false;
      }

      srcDeck.isSync = false;
      tgtDeck.isSync = false;

      if (!this.hasUserTakenOver('tgtPitch')) {
        tgtDeck.rate = this.mixTargetEndRate;
        tgtDeck.pitchOffsetPercent = Number(((this.mixTargetEndRate - 1) * 100).toFixed(2));
        tgtDeck.bpm = Number((tgtDeck.originalBpm * this.mixTargetEndRate).toFixed(1));
        this.core.getDeckChannel(tgtId)?.setPlaybackRate(this.mixTargetEndRate, win.audioNow, 0.02);
      }

      // Stop outgoing deck cleanly & reset transition DSP (preserve user-owned target controls!)
      if (srcDeck.isPlaying) {
        this.host.pauseDeckAutomated(srcId);
      }
      this.host.resetDeckTransitionDsp(srcId);
      this.host.setDeckVolumeAutomated(srcId, this.srcBaseVolume, win.audioNow);

      // Ensure live target deck settles cleanly on any untouched lane
      if (!this.hasUserTakenOver('tgtLow')) this.host.setDeckEQAutomated(tgtId, 'low', 0, false, win.audioNow, 0.015);
      if (!this.hasUserTakenOver('tgtMid')) this.host.setDeckEQAutomated(tgtId, 'mid', 0, false, win.audioNow, 0.015);
      if (!this.hasUserTakenOver('tgtHigh')) this.host.setDeckEQAutomated(tgtId, 'high', 0, false, win.audioNow, 0.015);
      if (!this.hasUserTakenOver('tgtFilter')) this.host.setDeckFilterAutomated(tgtId, 0.5, win.audioNow);
      if (!this.hasUserTakenOver('tgtVol')) this.host.setDeckVolumeAutomated(tgtId, this.tgtBaseVolume, win.audioNow);
      tgtCh?.setDelaySend(0, win.audioNow);
      tgtCh?.setReverbSend(0, win.audioNow);

      planState.active = false;
      planState.progress = 1;
      planState.barsRemaining = 0;
      planState.statusText = `COMPLETED · Deck ${tgtId} Live`;
      this.clearTakeoverMask(planState);
      this.bassSwapExecuted = false;
      this.bassSwapScheduled = false;
      this.lastBarsElapsed = 0;

      this.host.onTransitionCompleted(srcId, tgtId);

      // Immediately settle FSM to PRELOADING (if AutoSet loading next) or IDLE
      this.fsmState = this.host.isAutoSetPreloading() ? 'PRELOADING' : 'IDLE';
      planState.fsmState = this.fsmState;
      structuralChange = true;
    }

    return structuralChange;
  }

  public dispose(): void {
    this.core.scheduler.cancelByTag('automix-');
    this.fsmState = 'IDLE';
    this.pairPlan = null;
    this.beatmatch = null;
    this.userOwnedMask = 0;
    this.takeoverLanesCache.length = 0;
  }
}

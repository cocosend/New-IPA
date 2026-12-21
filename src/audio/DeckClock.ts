/**
 * ARTSS DJ CREATOR — Drift-Free AudioContext Transport & Slip Clock (Step 5 of 15)
 *
 * Layer 1 (Audio & Logic Core) — pure deterministic time math:
 * - Strictly 0 DOM, 0 Web Audio nodes, 0 wall-clock APIs, 0 external timers.
 * - All track positions derive exclusively from `AudioContext.currentTime` and
 *   sample-accurate anchor pairs `(anchorCtxTime, anchorTrackSec)`.
 * - Drift-free playbackRate transitions: commits current wrapped track time
 *   BEFORE mutating playbackRate, eliminating cumulative integration drift.
 * - Exact modulo loop wrapping + independent `SlipClock` background timeline.
 */

export const MIN_CLOCK_PLAYBACK_RATE = 0.01;
export const MAX_CLOCK_PLAYBACK_RATE = 4.0;
const DEFAULT_BPM = 120;
const BEATS_PER_BAR = 4;

export interface DeckClockMetadata {
  readonly durationSec: number;
  readonly bpm: number;
  readonly beatOffsetSec?: number;
}

export interface DeckBarBeatPosition {
  readonly bar: number;
  readonly beat: number;
  readonly beatInBar: number;
  readonly beatPhase: number;
  readonly totalBeats: number;
}

export interface DeckClockSnapshot {
  readonly isPlaying: boolean;
  readonly anchorCtxTime: number;
  readonly anchorTrackSec: number;
  readonly playbackRate: number;
  readonly durationSec: number;
  readonly bpm: number;
  readonly beatOffsetSec: number;
  readonly loopEnabled: boolean;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly slipActive: boolean;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function sanitizeTime(ctxTime: number): number {
  return Number.isFinite(ctxTime) ? Math.max(0, ctxTime) : 0;
}

function sanitizeRate(rate: number): number {
  return clampNumber(rate, MIN_CLOCK_PLAYBACK_RATE, MAX_CLOCK_PLAYBACK_RATE);
}

/**
 * Independent background Slip Mode timeline that continues advancing at the deck's
 * nominal tempo ratio while the audible playhead loops, scratches, or jumps cues.
 */
export class SlipClock {
  private active = false;
  private anchorCtxTime = 0;
  private anchorTrackSec = 0;
  private rate = 1.0;
  private durationSec = 0;

  public engage(ctxTime: number, trackSec: number, baseRate: number, durationSec: number): void {
    const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    this.durationSec = safeDuration;
    this.anchorCtxTime = sanitizeTime(ctxTime);
    this.anchorTrackSec =
      safeDuration > 0 ? clampNumber(trackSec, 0, safeDuration) : Math.max(0, trackSec);
    this.rate = sanitizeRate(baseRate);
    this.active = true;
  }

  public setRate(newRate: number, ctxTime: number): void {
    const clampedRate = sanitizeRate(newRate);
    if (this.active) {
      const safeCtx = sanitizeTime(ctxTime);
      this.anchorTrackSec = this.getPosition(safeCtx);
      this.anchorCtxTime = safeCtx;
    }
    this.rate = clampedRate;
  }

  public getPosition(ctxTime: number): number {
    if (!this.active) {
      return this.anchorTrackSec;
    }
    const safeCtx = sanitizeTime(ctxTime);
    const elapsed = Math.max(0, safeCtx - this.anchorCtxTime);
    const raw = this.anchorTrackSec + elapsed * this.rate;
    return this.durationSec > 0 ? clampNumber(raw, 0, this.durationSec) : Math.max(0, raw);
  }

  public release(ctxTime: number): number {
    const finalPos = this.getPosition(ctxTime);
    this.anchorTrackSec = finalPos;
    this.anchorCtxTime = sanitizeTime(ctxTime);
    this.active = false;
    return finalPos;
  }

  public isActive(): boolean {
    return this.active;
  }

  public reset(): void {
    this.active = false;
    this.anchorCtxTime = 0;
    this.anchorTrackSec = 0;
    this.rate = 1.0;
    this.durationSec = 0;
  }
}

/**
 * Drift-free deck transport clock driven exclusively by `AudioContext.currentTime`.
 */
export class DeckTransportClock {
  private playing = false;
  private anchorCtxTime = 0;
  private anchorTrackSec = 0;
  private playbackRate = 1.0;

  private durationSec = 0;
  private bpm = DEFAULT_BPM;
  private beatOffsetSec = 0;

  private loopEnabled = false;
  private loopStartSec = 0;
  private loopEndSec = 0;

  private readonly slipClock = new SlipClock();

  private clampTrackTime(trackSec: number): number {
    if (!Number.isFinite(trackSec)) return 0;
    if (this.durationSec <= 0) return Math.max(0, trackSec);
    return clampNumber(trackSec, 0, this.durationSec);
  }

  public setMetadata(meta: DeckClockMetadata): void {
    this.durationSec =
      Number.isFinite(meta.durationSec) && meta.durationSec > 0 ? meta.durationSec : 0;
    this.bpm = Number.isFinite(meta.bpm) && meta.bpm > 0 ? meta.bpm : DEFAULT_BPM;
    this.beatOffsetSec =
      typeof meta.beatOffsetSec === 'number' && Number.isFinite(meta.beatOffsetSec)
        ? Math.max(0, meta.beatOffsetSec)
        : 0;
    this.anchorTrackSec = this.clampTrackTime(this.anchorTrackSec);
    if (this.loopEnabled && (this.loopEndSec > this.durationSec || this.loopEndSec <= this.loopStartSec)) {
      this.loopEnabled = false;
      this.loopStartSec = 0;
      this.loopEndSec = 0;
    }
  }

  public reset(trackSec = 0, ctxTime = 0): void {
    this.playing = false;
    this.anchorCtxTime = sanitizeTime(ctxTime);
    this.anchorTrackSec = this.clampTrackTime(trackSec);
    this.playbackRate = 1.0;
    this.loopEnabled = false;
    this.loopStartSec = 0;
    this.loopEndSec = 0;
    this.slipClock.reset();
  }

  public start(ctxTime: number, startTrackSec?: number): void {
    const safeCtx = sanitizeTime(ctxTime);
    const baseTrack =
      typeof startTrackSec === 'number' && Number.isFinite(startTrackSec)
        ? this.clampTrackTime(startTrackSec)
        : this.anchorTrackSec;
    this.anchorCtxTime = safeCtx;
    this.anchorTrackSec = baseTrack;
    this.playing = true;
  }

  public pause(ctxTime: number): number {
    const safeCtx = sanitizeTime(ctxTime);
    const current = this.getTrackTime(safeCtx);
    this.anchorTrackSec = current;
    this.anchorCtxTime = safeCtx;
    this.playing = false;
    if (this.slipClock.isActive()) {
      this.slipClock.reset();
    }
    return current;
  }

  public seek(trackSec: number, ctxTime: number): number {
    const safeCtx = sanitizeTime(ctxTime);
    const clamped = this.clampTrackTime(trackSec);
    this.anchorTrackSec = clamped;
    this.anchorCtxTime = safeCtx;
    return clamped;
  }

  /**
   * Computes unwrapped continuous track time from `(anchorCtxTime, anchorTrackSec, playbackRate)`.
   */
  public getRawTrackTime(ctxTime: number): number {
    if (!this.playing) {
      return this.anchorTrackSec;
    }
    const safeCtx = sanitizeTime(ctxTime);
    const dt = Math.max(0, safeCtx - this.anchorCtxTime);
    return this.anchorTrackSec + dt * this.playbackRate;
  }

  /**
   * Wraps a raw continuous track position cleanly into the active loop window via exact modulo.
   */
  public wrapInLoop(rawSec: number): number {
    const safeRaw = Number.isFinite(rawSec) ? rawSec : 0;
    if (!this.loopEnabled || this.loopEndSec <= this.loopStartSec) {
      return this.clampTrackTime(safeRaw);
    }
    if (safeRaw < this.loopStartSec) {
      return this.clampTrackTime(safeRaw);
    }
    const loopLen = this.loopEndSec - this.loopStartSec;
    const offset = (((safeRaw - this.loopStartSec) % loopLen) + loopLen) % loopLen;
    return this.loopStartSec + offset;
  }

  /**
   * Computes exact audible track time at `ctxTime`, honoring loop bounds and duration clamping.
   */
  public getTrackTime(ctxTime: number): number {
    return this.wrapInLoop(this.getRawTrackTime(ctxTime));
  }

  /**
   * Drift-free rate update: commits the current wrapped track position into the anchor
   * BEFORE updating `playbackRate` so N arbitrary tempo changes accumulate zero clock drift.
   */
  public setPlaybackRate(newRate: number, ctxTime: number): number {
    const safeCtx = sanitizeTime(ctxTime);
    if (this.playing) {
      this.anchorTrackSec = this.getTrackTime(safeCtx);
      this.anchorCtxTime = safeCtx;
    }
    const clamped = sanitizeRate(newRate);
    this.playbackRate = clamped;
    return clamped;
  }

  public setLoop(enabled: boolean, startSec: number, endSec: number, ctxTime?: number): boolean {
    if (typeof ctxTime === 'number' && Number.isFinite(ctxTime) && this.playing) {
      const safeCtx = sanitizeTime(ctxTime);
      this.anchorTrackSec = this.getTrackTime(safeCtx);
      this.anchorCtxTime = safeCtx;
    }

    if (!enabled) {
      this.loopEnabled = false;
      this.loopStartSec = 0;
      this.loopEndSec = 0;
      return false;
    }

    const safeStart = this.clampTrackTime(startSec);
    const safeEnd = this.clampTrackTime(endSec);
    if (safeEnd <= safeStart) {
      this.loopEnabled = false;
      this.loopStartSec = 0;
      this.loopEndSec = 0;
      return false;
    }

    this.loopEnabled = true;
    this.loopStartSec = safeStart;
    this.loopEndSec = safeEnd;
    return true;
  }

  public getEffectiveBpm(): number {
    return this.bpm * this.playbackRate;
  }

  public getBeatPosition(ctxTime: number): number {
    const trackSec = this.getTrackTime(ctxTime);
    return ((trackSec - this.beatOffsetSec) * this.bpm) / 60;
  }

  public getBeatPhase(ctxTime: number): number {
    const beats = this.getBeatPosition(ctxTime);
    const phase = ((beats % 1) + 1) % 1;
    return phase === 1 ? 0 : phase;
  }

  public getBarAndBeat(ctxTime: number): DeckBarBeatPosition {
    const totalBeats = this.getBeatPosition(ctxTime);
    const floorBeats = Math.floor(totalBeats);
    const bar = Math.floor(floorBeats / BEATS_PER_BAR) + 1;
    const beatInBar = ((floorBeats % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR;
    const beat = beatInBar + 1;
    const beatPhase = this.getBeatPhase(ctxTime);
    return { bar, beat, beatInBar, beatPhase, totalBeats };
  }

  public engageSlip(ctxTime: number, baseTempoRatio?: number): void {
    const safeCtx = sanitizeTime(ctxTime);
    const currentTrackSec = this.getTrackTime(safeCtx);
    const slipRate =
      typeof baseTempoRatio === 'number' && Number.isFinite(baseTempoRatio)
        ? baseTempoRatio
        : this.playbackRate;
    this.slipClock.engage(safeCtx, currentTrackSec, slipRate, this.durationSec);
  }

  public setSlipRate(newRate: number, ctxTime: number): void {
    this.slipClock.setRate(newRate, ctxTime);
  }

  public getSlipTrackTime(ctxTime: number): number {
    if (!this.slipClock.isActive()) {
      return this.getTrackTime(ctxTime);
    }
    return this.slipClock.getPosition(ctxTime);
  }

  public releaseSlip(ctxTime: number): number {
    if (!this.slipClock.isActive()) {
      return this.getTrackTime(ctxTime);
    }
    return this.slipClock.release(ctxTime);
  }

  public isSlipActive(): boolean {
    return this.slipClock.isActive();
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public getPlaybackRate(): number {
    return this.playbackRate;
  }

  public getDurationSec(): number {
    return this.durationSec;
  }

  public getBpm(): number {
    return this.bpm;
  }

  public getBeatOffsetSec(): number {
    return this.beatOffsetSec;
  }

  public isLoopEnabled(): boolean {
    return this.loopEnabled;
  }

  public getLoopStartSec(): number {
    return this.loopStartSec;
  }

  public getLoopEndSec(): number {
    return this.loopEndSec;
  }

  public getSnapshot(): DeckClockSnapshot {
    return {
      isPlaying: this.playing,
      anchorCtxTime: this.anchorCtxTime,
      anchorTrackSec: this.anchorTrackSec,
      playbackRate: this.playbackRate,
      durationSec: this.durationSec,
      bpm: this.bpm,
      beatOffsetSec: this.beatOffsetSec,
      loopEnabled: this.loopEnabled,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      slipActive: this.slipClock.isActive(),
    };
  }
}

/**
 * ARTSS DJ CREATOR — Micro-Phase Lock Servo (Zero-Allocation Lookahead Beatgrid Synchronizer)
 *
 * Eliminates dual-kick "flamming" during long 16/32-bar transitions (`CLUB_SWAP` / `HARMONIC_FLOW`):
 * - Computes exact signed beat-grid phase drift (in milliseconds) from hardware AudioContext-anchored
 *   Deck A and Deck B playheads on every 22 ms `LookaheadScheduler` tick.
 * - Hysteresis deadband: stays silent (`trim = 0`) while `|errMs| <= 3.5 ms` to avoid pitch wobble;
 *   engages smoothly when `|errMs| > 3.5 ms` and releases cleanly once `|errMs| <= 1.4 ms`.
 * - Ultra-gentle bounded playbackRate micro-correction (`±0.15%` to `±0.30%`, strictly capped at
 *   `±0.003`) with slew limiting so pitch nudges are completely transparent to the human ear while
 *   pulling beatgrids back into tight < 2 ms phase lock.
 */

export const PHASE_SERVO_ENGAGE_MS = 3.5;
export const PHASE_SERVO_RELEASE_MS = 1.4;
export const PHASE_SERVO_MIN_ACTIVE_TRIM = 0.0015; // 0.15%
export const PHASE_SERVO_MAX_TRIM = 0.003; // 0.30% hard cap

export interface PhaseLockTickOutput {
  errorMs: number;
  rateTrimRatio: number; // additive ratio around 0, e.g. +0.0022 => rate * 1.0022
  engaged: boolean;
  jitterMs: number; // smoothed absolute beatgrid jitter (ms)
  lockQuality01: number; // 0..1 (1 = < 1ms studio phase lock)
}

/**
 * Computes exact signed beat-grid phase error (in real-time milliseconds):
 *   positive `errorMs` => target deck is BEHIND source deck (needs tiny positive rate nudge).
 *   negative `errorMs` => target deck is AHEAD of source deck (needs tiny negative rate nudge).
 */
export function computeBeatPhaseErrorMs(
  srcTrackSec: number,
  srcGridOffsetSec: number,
  srcOrigBpm: number,
  tgtTrackSec: number,
  tgtGridOffsetSec: number,
  tgtOrigBpm: number,
  effectiveMasterBpm: number
): number {
  const safeSrcBpm = Number.isFinite(srcOrigBpm) && srcOrigBpm >= 40 ? srcOrigBpm : 124;
  const safeTgtBpm = Number.isFinite(tgtOrigBpm) && tgtOrigBpm >= 40 ? tgtOrigBpm : 124;
  const safeMasterBpm =
    Number.isFinite(effectiveMasterBpm) && effectiveMasterBpm >= 40
      ? effectiveMasterBpm
      : safeSrcBpm;

  const srcBeatSec = 60 / safeSrcBpm;
  const tgtBeatSec = 60 / safeTgtBpm;
  const srcPhase = ((((srcTrackSec - srcGridOffsetSec) / srcBeatSec) % 1) + 1) % 1;
  const tgtPhase = ((((tgtTrackSec - tgtGridOffsetSec) / tgtBeatSec) % 1) + 1) % 1;

  let errBeats = srcPhase - tgtPhase;
  if (errBeats > 0.5) errBeats -= 1;
  if (errBeats < -0.5) errBeats += 1;

  const realBeatMs = 60000 / safeMasterBpm;
  return errBeats * realBeatMs;
}

export class PhaseLockServo {
  private engaged = false;
  private currentTrim = 0;
  private integralMsSec = 0;
  private lastErrorMs = 0;
  private smoothedJitterMs = 0;
  private lockQuality = 1;
  private tickCount = 0;

  // Preallocated zero-GC output struct mutated in-place
  private readonly out: PhaseLockTickOutput = {
    errorMs: 0,
    rateTrimRatio: 0,
    engaged: false,
    jitterMs: 0,
    lockQuality01: 1,
  };

  public reset(): void {
    this.engaged = false;
    this.currentTrim = 0;
    this.integralMsSec = 0;
    this.lastErrorMs = 0;
    this.smoothedJitterMs = 0;
    this.lockQuality = 1;
    this.tickCount = 0;
    this.out.errorMs = 0;
    this.out.rateTrimRatio = 0;
    this.out.engaged = false;
    this.out.jitterMs = 0;
    this.out.lockQuality01 = 1;
  }

  public isEngaged(): boolean {
    return this.engaged;
  }

  public getLastErrorMs(): number {
    return this.lastErrorMs;
  }

  public getJitterMs(): number {
    return this.smoothedJitterMs;
  }

  public getLockQuality01(): number {
    return this.lockQuality;
  }

  /**
   * Evaluates one LookaheadScheduler tick (dtSec ~ 0.022s) and returns the bounded micro-trim
   * ratio in [-0.003, +0.003] plus smoothed jitter & lockQuality01 (strictly zero heap allocations).
   */
  public step(errorMs: number, dtSec: number): Readonly<PhaseLockTickOutput> {
    const safeErr = Number.isFinite(errorMs) ? errorMs : 0;
    const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(0.1, dtSec) : 0.022;
    const absErr = safeErr < 0 ? -safeErr : safeErr;
    const errDelta = this.tickCount > 0 ? Math.abs(safeErr - this.lastErrorMs) : 0;
    this.lastErrorMs = safeErr;
    this.tickCount++;

    // Exponentially smoothed phase jitter (ms) & instantaneous lock quality (0..1)
    const jitterAlpha = 1 - Math.exp(-safeDt * 4.5);
    this.smoothedJitterMs += (errDelta - this.smoothedJitterMs) * jitterAlpha;
    const targetQuality = Math.max(0, Math.min(1, 1 - absErr / 14.0 - this.smoothedJitterMs / 24.0));
    this.lockQuality += (targetQuality - this.lockQuality) * jitterAlpha;

    // Hysteresis deadband: engage at > 3.5 ms, release once locked <= 1.4 ms
    if (!this.engaged) {
      if (absErr > PHASE_SERVO_ENGAGE_MS) {
        this.engaged = true;
      }
    } else if (absErr <= PHASE_SERVO_RELEASE_MS) {
      this.engaged = false;
      this.integralMsSec *= 0.4;
    }

    let desiredTrim = 0;
    if (this.engaged) {
      const sign = safeErr >= 0 ? 1 : -1;
      // Smoothly ramp from 0.15% near deadband up to 0.30% cap for >= 11 ms drift
      const normalized = Math.max(0, Math.min(1, (absErr - PHASE_SERVO_RELEASE_MS) / 9.5));
      const propMag =
        PHASE_SERVO_MIN_ACTIVE_TRIM +
        (PHASE_SERVO_MAX_TRIM - PHASE_SERVO_MIN_ACTIVE_TRIM) * normalized;

      // Tiny leaky integral prevents steady-state offset on fractional-BPM grid quantization
      this.integralMsSec = Math.max(
        -0.015,
        Math.min(0.015, this.integralMsSec * 0.96 + safeErr * 0.00008 * safeDt)
      );

      desiredTrim = sign * propMag + this.integralMsSec * 0.025;
      if (desiredTrim > PHASE_SERVO_MAX_TRIM) desiredTrim = PHASE_SERVO_MAX_TRIM;
      if (desiredTrim < -PHASE_SERVO_MAX_TRIM) desiredTrim = -PHASE_SERVO_MAX_TRIM;
    } else {
      // Smoothly relax trim back to 0 when inside lock window
      desiredTrim = 0;
    }

    // Slew-limit rate trim so pitch glides smoothly without zippering
    // Slightly faster initial pull-in during the first 1.5s after launch
    const slewBase = this.tickCount < 70 ? 0.00145 : 0.0012;
    const maxSlew = slewBase * (safeDt / 0.022);
    const delta = desiredTrim - this.currentTrim;
    if (delta > maxSlew) {
      this.currentTrim += maxSlew;
    } else if (delta < -maxSlew) {
      this.currentTrim -= maxSlew;
    } else {
      this.currentTrim = desiredTrim;
    }

    if (!this.engaged && Math.abs(this.currentTrim) < 1e-5) {
      this.currentTrim = 0;
    }

    this.out.errorMs = safeErr;
    this.out.rateTrimRatio = this.currentTrim;
    this.out.engaged = this.engaged;
    this.out.jitterMs = this.smoothedJitterMs;
    this.out.lockQuality01 = this.lockQuality;
    return this.out;
  }
}

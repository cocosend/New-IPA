/**
 * ARTSS DJ CREATOR — Pure Jog Wheel Kinematics & JOG FEEL Physics (Step 14)
 *
 * Strictly 0 DOM / 0 Web Audio / 0 Canvas / 0 per-step allocations.
 * - Reference 33 1/3 RPM vinyl period: 1.8000 s (OMEGA_NOMINAL = 2*PI / 1.8 ≈ 3.490659 rad/s).
 * - 3 hardware inertia presets: LIGHT, CLUB (default), HEAVY.
 * - Touch zone classification with spindle deadzone (< 10% radius) against atan2 center jumps.
 * - Angle unwrapping strictly inside [-PI, PI] with NaN/Infinity & velocity clamps.
 */

import type { JogFeelPreset } from '../../types';

/** Exact 33 1/3 RPM revolution duration in seconds (60 / 33.3333... = 1.8000 s). */
export const VINYL_REV_SEC = 1.8;

/** Exact nominal angular velocity in rad/s for 33 1/3 RPM vinyl. */
export const OMEGA_NOMINAL = (2 * Math.PI) / VINYL_REV_SEC;

/** Exact angular degrees per frame at 60 Hz (3.3333...°/frame). */
export const JOG_DEG_PER_FRAME_60 = 360 / (VINYL_REV_SEC * 60);

/** Exact angular degrees per frame at 120 Hz (1.6666...°/frame). */
export const JOG_DEG_PER_FRAME_120 = 360 / (VINYL_REV_SEC * 120);

/** Normalized touch zone thresholds relative to platter outer radius. */
export const SPINDLE_DEADZONE_RATIO = 0.1;
export const VINYL_CENTER_MAX_RATIO = 0.7;
export const PITCH_RIM_MAX_RATIO = 1.05;

/** Long-press quick skin selector thresholds (paused center only). */
export const JOG_LONG_PRESS_MS = 600;
export const JOG_LONG_PRESS_MOVE_LIMIT_PX = 8;

/** Hard clamp on scratch velocity ratio (track-seconds per real-second). */
export const MAX_SCRATCH_VELOCITY_RATIO = 6.0;

const TWO_PI = Math.PI * 2;

export type JogZone = 'SPINDLE_DEADZONE' | 'VINYL_CENTER' | 'PITCH_RIM' | 'OUTSIDE';

export interface JogFeelSpec {
  readonly id: JogFeelPreset;
  readonly label: string;
  readonly tauMotor: number; // Motor spin-up time constant (s)
  readonly viscousDrag: number; // Backspin / coast damping rate (1/s)
  readonly bendGain: number; // Rim angular speed -> pitch-bend gain
  readonly maxBend: number; // Max pitch-bend ratio (±0.08 / ±0.06 / ±0.045)
}

export const JOG_FEEL_PRESET_IDS: readonly JogFeelPreset[] = ['LIGHT', 'CLUB', 'HEAVY'];

export const JOG_FEEL_PRESETS: Readonly<Record<JogFeelPreset, JogFeelSpec>> = {
  LIGHT: {
    id: 'LIGHT',
    label: 'LIGHT',
    tauMotor: 0.14,
    viscousDrag: 2.2,
    bendGain: 0.08,
    maxBend: 0.08,
  },
  CLUB: {
    id: 'CLUB',
    label: 'CLUB',
    tauMotor: 0.09,
    viscousDrag: 4.0,
    bendGain: 0.06,
    maxBend: 0.06,
  },
  HEAVY: {
    id: 'HEAVY',
    label: 'HEAVY',
    tauMotor: 0.055,
    viscousDrag: 7.5,
    bendGain: 0.04,
    maxBend: 0.045,
  },
};

export interface JogPhysicsState {
  preset: JogFeelPreset;
  angleRad: number;
  velocityRatio: number; // 1.0 = nominal forward 33 1/3 RPM, < 0 = reverse/backspin
  bendRatio: number; // -maxBend..+maxBend temporary rim pitch-bend
  zone: JogZone;
  isVinylTouched: boolean;
  isRimTouched: boolean;
  wasPlayingOnTouch: boolean;
  inInertia: boolean;
  smoothReleaseVel: number;
}

const clampNum = (v: number, min: number, max: number): number =>
  !Number.isFinite(v) ? 0 : v < min ? min : v > max ? max : v;

export function normalizeAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  const m = rad % TWO_PI;
  return m < 0 ? m + TWO_PI : m;
}

/**
 * Converts track playback position (seconds) into exact 33 1/3 RPM vinyl angle (radians [0, 2*PI)).
 */
export function trackPosToVinylAngleRad(trackPosSec: number): number {
  if (!Number.isFinite(trackPosSec)) return 0;
  return normalizeAngleRad(trackPosSec * OMEGA_NOMINAL);
}

/**
 * Classifies a pointer offset from platter center into CDJ-3000X touch zones:
 * - r/R < 0.10: SPINDLE_DEADZONE (prevents division-by-zero / atan2 center flips)
 * - 0.10..0.70: VINYL_CENTER (hold & scratch)
 * - 0.70..1.05: PITCH_RIM (smooth pitch-bend without stopping playback)
 */
export function classifyJogZone(dx: number, dy: number, radius: number): JogZone {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(radius) || radius <= 0) {
    return 'SPINDLE_DEADZONE';
  }
  const dist = Math.hypot(dx, dy);
  const ratio = dist / radius;
  if (!Number.isFinite(ratio) || ratio < SPINDLE_DEADZONE_RATIO) {
    return 'SPINDLE_DEADZONE';
  }
  if (ratio <= VINYL_CENTER_MAX_RATIO) {
    return 'VINYL_CENTER';
  }
  if (ratio <= PITCH_RIM_MAX_RATIO) {
    return 'PITCH_RIM';
  }
  return 'OUTSIDE';
}

/**
 * Shortest signed angular difference strictly wrapped into [-Math.PI, Math.PI].
 * Returns 0 for NaN / Infinity inputs.
 */
export function wrapAngleDelta(prevRad: number, nextRad: number): number {
  if (!Number.isFinite(prevRad) || !Number.isFinite(nextRad)) return 0;
  let delta = nextRad - prevRad;
  while (delta > Math.PI) delta -= TWO_PI;
  while (delta < -Math.PI) delta += TWO_PI;
  return clampNum(delta, -Math.PI, Math.PI);
}

export function clampScratchVelocity(velRatio: number): number {
  return clampNum(velRatio, -MAX_SCRATCH_VELOCITY_RATIO, MAX_SCRATCH_VELOCITY_RATIO);
}

export function createJogPhysicsState(preset: JogFeelPreset = 'CLUB'): JogPhysicsState {
  return {
    preset,
    angleRad: 0,
    velocityRatio: 1.0,
    bendRatio: 0,
    zone: 'OUTSIDE',
    isVinylTouched: false,
    isRimTouched: false,
    wasPlayingOnTouch: false,
    inInertia: false,
    smoothReleaseVel: 0,
  };
}

export function setJogPhysicsPreset(state: JogPhysicsState, preset: JogFeelPreset): void {
  state.preset = preset;
  const maxBend = JOG_FEEL_PRESETS[preset].maxBend;
  state.bendRatio = clampNum(state.bendRatio, -maxBend, maxBend);
}

export function beginVinylTouch(
  state: JogPhysicsState,
  wasPlaying: boolean,
  currentAngleRad?: number
): void {
  state.isVinylTouched = true;
  state.isRimTouched = false;
  state.zone = 'VINYL_CENTER';
  state.wasPlayingOnTouch = wasPlaying;
  state.inInertia = false;
  state.velocityRatio = 0;
  state.smoothReleaseVel = 0;
  state.bendRatio = 0;
  if (typeof currentAngleRad === 'number' && Number.isFinite(currentAngleRad)) {
    state.angleRad = normalizeAngleRad(currentAngleRad);
  }
}

/**
 * Updates platter angle and tracks instantaneous finger velocity during VINYL_CENTER hold/scratch.
 * Returns clamped signed track-velocity ratio (1.0 = normal forward, -1.0 = normal reverse).
 */
export function updateVinylTouch(
  state: JogPhysicsState,
  deltaRad: number,
  dtSec: number
): number {
  if (!state.isVinylTouched) return state.velocityRatio;
  const safeDt = !Number.isFinite(dtSec) ? 0.016 : dtSec < 0.002 ? 0.002 : dtSec > 0.12 ? 0.12 : dtSec;
  const safeDelta = clampNum(deltaRad, -Math.PI, Math.PI);

  state.angleRad = normalizeAngleRad(state.angleRad + safeDelta);
  const rawVel = (safeDelta / safeDt) / OMEGA_NOMINAL;
  const clamped = clampScratchVelocity(rawVel);
  state.velocityRatio = clamped;

  // Smooth release velocity with instant sign flip for crisp baby-scratches & backspins
  const sameSign =
    (clamped >= 0 && state.smoothReleaseVel >= 0) ||
    (clamped < 0 && state.smoothReleaseVel < 0);
  state.smoothReleaseVel = sameSign
    ? state.smoothReleaseVel * 0.35 + clamped * 0.65
    : clamped;
  return clamped;
}

export function endVinylTouch(state: JogPhysicsState): void {
  if (!state.isVinylTouched) return;
  state.isVinylTouched = false;
  state.zone = 'OUTSIDE';
  state.velocityRatio = clampScratchVelocity(state.smoothReleaseVel);
  state.inInertia = true;
}

export function beginRimTouch(state: JogPhysicsState): void {
  state.isRimTouched = true;
  state.isVinylTouched = false;
  state.zone = 'PITCH_RIM';
}

/**
 * Computes proportional pitch-bend ratio strictly within [-maxBend, +maxBend].
 */
export function updateRimTouch(
  state: JogPhysicsState,
  deltaRad: number,
  dtSec: number
): number {
  const spec = JOG_FEEL_PRESETS[state.preset];
  const safeDt = !Number.isFinite(dtSec) ? 0.016 : dtSec < 0.002 ? 0.002 : dtSec > 0.12 ? 0.12 : dtSec;
  const safeDelta = clampNum(deltaRad, -Math.PI, Math.PI);
  const omega = safeDelta / safeDt;
  // Normalize angular speed relative to nominal 33 1/3 RPM for crisp hardware feel
  const normSpeed = omega / (OMEGA_NOMINAL * 2.5);
  const targetBend = clampNum(normSpeed * spec.bendGain * 2.5, -spec.maxBend, spec.maxBend);
  state.bendRatio = targetBend;
  return targetBend;
}

export function endRimTouch(state: JogPhysicsState): void {
  state.isRimTouched = false;
  state.zone = 'OUTSIDE';
}

/**
 * Deterministic zero-allocation per-frame physics integrator.
 * - Handles viscous backspin decay, motor exponential spin-up v(t) -> 1.0,
 *   seamless sync to AudioContext-derived vinyl angle at rest, and smooth rim bend release.
 */
export function stepJogPhysics(
  state: JogPhysicsState,
  dtSecRaw: number,
  isDeckPlaying: boolean,
  trackPosSec: number
): void {
  const dt = !Number.isFinite(dtSecRaw) ? 0.016 : dtSecRaw < 0 ? 0 : dtSecRaw > 0.1 ? 0.1 : dtSecRaw;
  const spec = JOG_FEEL_PRESETS[state.preset];

  // Smooth rim pitch-bend return to 0.0 when released
  if (!state.isRimTouched && state.bendRatio !== 0) {
    const decay = Math.exp(-dt * 18.0);
    state.bendRatio *= decay;
    if (Math.abs(state.bendRatio) < 0.0005) {
      state.bendRatio = 0;
    }
  }

  // Finger actively holding/scratching vinyl center
  if (state.isVinylTouched) {
    return;
  }

  // Post-release inertia: viscous backspin decay + exponential motor spin-up to 1.0
  if (state.inInertia) {
    if (state.velocityRatio < 0) {
      // Viscous backspin deceleration
      state.velocityRatio *= Math.exp(-spec.viscousDrag * dt);
      state.angleRad = normalizeAngleRad(state.angleRad + state.velocityRatio * OMEGA_NOMINAL * dt);
      if (state.velocityRatio > -0.02) {
        state.velocityRatio = 0;
        if (!state.wasPlayingOnTouch && !isDeckPlaying) {
          state.inInertia = false;
        }
      }
      return;
    }

    if (state.wasPlayingOnTouch || isDeckPlaying) {
      // Motor exponential spring-return: v(t) = 1 + (v0 - 1) * exp(-t / tauMotor)
      const prev = state.velocityRatio;
      state.velocityRatio = 1 + (prev - 1) * Math.exp(-dt / spec.tauMotor);
      state.angleRad = normalizeAngleRad(state.angleRad + state.velocityRatio * OMEGA_NOMINAL * dt);
      if (Math.abs(state.velocityRatio - 1.0) < 0.0015) {
        state.velocityRatio = 1.0;
        state.inInertia = false;
      }
      return;
    }

    // Paused coasting decay to 0.0
    state.velocityRatio *= Math.exp(-spec.viscousDrag * dt);
    state.angleRad = normalizeAngleRad(state.angleRad + state.velocityRatio * OMEGA_NOMINAL * dt);
    if (Math.abs(state.velocityRatio) < 0.005) {
      state.velocityRatio = 0;
      state.inInertia = false;
    }
    return;
  }

  // Steady-state playback: angle locked strictly to AudioContext.currentTime track position
  if (isDeckPlaying) {
    state.velocityRatio = 1.0 + state.bendRatio;
    state.angleRad = trackPosToVinylAngleRad(trackPosSec);
  } else {
    state.velocityRatio = 0;
    state.angleRad = trackPosToVinylAngleRad(trackPosSec);
  }
}

/**
 * Analytical helper returning theoretical time (seconds) for motor ramp from 0 -> targetFraction (e.g. 0.95).
 */
export function computeMotorRampTimeSec(preset: JogFeelPreset, targetFraction = 0.95): number {
  const f = clampNum(targetFraction, 0.01, 0.9999);
  return -JOG_FEEL_PRESETS[preset].tauMotor * Math.log(1 - f);
}

/**
 * Analytical helper returning theoretical time (seconds) for backspin decay from v0 -> threshold.
 */
export function computeBackspinDecayTimeSec(
  preset: JogFeelPreset,
  initialSpeedRatio = 4.0,
  thresholdRatio = 0.1
): number {
  const v0 = Math.max(0.05, Math.abs(initialSpeedRatio));
  const thr = Math.max(0.001, Math.min(v0 - 0.001, Math.abs(thresholdRatio)));
  return Math.log(v0 / thr) / JOG_FEEL_PRESETS[preset].viscousDrag;
}

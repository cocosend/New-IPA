/**
 * ARTSS DJ CREATOR — 3 Benchmark Club Transition Profiles V2 (Zero DOM / Zero Allocation)
 *
 * 1. CLUB_SWAP (Base 16 bars, Phrase-Lock + Pre-Swap Tension Lift)
 *    - Bars 1–4:   Incoming B enters strictly on Bar 1 with Low = -∞ dB, clean High, Mid -3 dB.
 *    - Bars 5–N:   High/Mid equalize; dynamic vocal Mid-pocket carves 3–6 dB strictly on vocal clash bars.
 *    - Pre-Swap (1–2 bars before adaptive Bass Swap Bar 1): subtle club HPF tension lift 30Hz -> 95Hz
 *      on outgoing Deck A, snapping cleanly back to flat (20Hz / 0) on the exact Bar-1 Bass Swap beat!
 *    - Bass Swap:  Surgical phase-coherent LR24 Bass Swap (Low A -∞ dB ⇄ Low B 0 dB).
 *    - Exit phase: Smooth exit of A via gentle HPF sweep + delicate space/FX tail.
 *
 * 2. HARMONIC_FLOW (Base 32 bars, S-Curve Tempo Glide)
 *    - Priority for compatible Camelot pairs & close BPM.
 *    - Smooth C2 S-curve Web Audio playbackRate glide (no audible pitch step).
 *    - Vocal-aware cross-sculpted Mid-band pocket + adaptive Bar-1 Bass Swap per energy/drop map.
 *
 * 3. TENSION_EXIT (Base 8 bars, Contrasting Exit)
 *    - Priority for ΔBPM > 6%, Camelot CLASH, or sharp energy contrast.
 *    - Synchronized resonant HPF tension sweep + tempo-synced Dub Delay / Echo-Out (3/4 or 1/2 beat)
 *      on outgoing Deck A; incoming Deck B punches in clean and full-bodied strictly on Bar 1.
 */

import type { TransitionBars, TransitionProfileId } from '../types';
import type { BeatmatchSolution } from './HarmonicEngine';

export type TempoGlideMode = 'scurve' | 'none';

export interface TransitionControlFrame {
  crossfaderTowardTarget: number; // 0 = full source, 1 = full target
  srcLowDb: number;
  srcLowKill: boolean;
  srcMidDb: number;
  srcHighDb: number;
  srcFilter01: number; // 0.5 = flat, >0.5 = HPF, <0.5 = LPF
  srcPreSwapHpfHz: number; // 20 = flat, 30..95 = CLUB_SWAP pre-bass-swap subtle tension lift
  srcVolScale: number; // 0..1 multiplier on nominal channel fader
  srcDelaySend: number; // 0..0.68
  srcReverbSend: number; // 0..0.68
  tgtLowDb: number;
  tgtLowKill: boolean;
  tgtMidDb: number;
  tgtHighDb: number;
  tgtFilter01: number;
  tgtVolScale: number;
  tgtDelaySend: number;
  tgtReverbSend: number;
  inBassSwapPhase: boolean;
  inExitPhase: boolean;
}

const HPF_MIN_HZ = 24;
const HPF_MAX_HZ = 13500;
const FILTER_DEADBAND = 0.025;
const HPF_LOG_RATIO = Math.log(HPF_MAX_HZ / HPF_MIN_HZ);

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Quintic S-curve (C2 continuous: zero velocity & zero acceleration at endpoints)
 * for glass-smooth pitch glide without audible rate knees.
 */
function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Exact inverse of `DeckAudioChannel.computeBipolarFilterTargets` on the HPF half (> 0.525).
 * Converts a target HPF cutoff in Hz (e.g. 30 Hz -> 95 Hz) to bipolar filter slider position [0.5, 1.0].
 */
export function hpfHzToBipolarFilterPos(hz: number): number {
  if (!Number.isFinite(hz) || hz <= HPF_MIN_HZ) return 0.5;
  const clampedHz = clamp(hz, HPF_MIN_HZ, HPF_MAX_HZ);
  const norm = Math.log(clampedHz / HPF_MIN_HZ) / HPF_LOG_RATIO;
  return clamp(0.5 + FILTER_DEADBAND + norm * (0.5 - FILTER_DEADBAND), 0.5, 1.0);
}

/**
 * Smoothly interpolates a per-bar vocal Mid-pocket curve (`0` or `-3..-6 dB`) at continuous `barsElapsed`
 * with a gentle 0.35-bar ramp at bar boundaries (zero heap allocation, zero abrupt EQ steps).
 */
export function interpolateVocalPocketDb(
  perBarPocketDb: readonly number[] | null | undefined,
  barsElapsed: number
): number {
  if (!perBarPocketDb || perBarPocketDb.length === 0 || !Number.isFinite(barsElapsed)) {
    return 0;
  }
  const n = perBarPocketDb.length;
  const clampedBar = clamp(barsElapsed, 0, Math.max(0, n - 0.0001));
  const idx = Math.floor(clampedBar);
  const frac = clampedBar - idx;
  const cur = perBarPocketDb[idx] ?? 0;

  // Smooth transition over the first 0.20 bars from previous bar and last 0.20 bars into next bar
  if (frac < 0.2 && idx > 0) {
    const prev = perBarPocketDb[idx - 1] ?? 0;
    const u = smoothstep(0, 0.2, frac);
    return prev + (cur - prev) * u;
  }
  if (frac > 0.8 && idx + 1 < n) {
    const next = perBarPocketDb[idx + 1] ?? 0;
    const u = smoothstep(0.8, 1.0, frac);
    return cur + (next - cur) * u;
  }
  return cur;
}

export function getProfileDisplayName(profile: TransitionProfileId): string {
  switch (profile) {
    case 'CLUB_SWAP':
      return 'CLUB SWAP';
    case 'HARMONIC_FLOW':
      return 'HARMONIC FLOW';
    case 'TENSION_EXIT':
      return 'TENSION EXIT';
  }
}

export function getProfileBaseBars(profile: TransitionProfileId): TransitionBars {
  switch (profile) {
    case 'CLUB_SWAP':
      return 16;
    case 'HARMONIC_FLOW':
      return 32;
    case 'TENSION_EXIT':
      return 8;
  }
}

/**
 * Resolves Tempo Glide trajectory mode for a profile + beatmatch pair.
 * TENSION_EXIT enters Deck B at its natural 1.00 BPM when ΔBPM > 6% so tempo jumps sound clean,
 * and low-confidence / beatless tracks disable tempo warping completely.
 */
export function resolveTempoGlideMode(
  profile: TransitionProfileId,
  beatmatch: BeatmatchSolution,
  lowBpmConfidence = false
): TempoGlideMode {
  if (lowBpmConfidence) {
    return 'none';
  }
  if (profile === 'TENSION_EXIT' && beatmatch.absDeltaBpmPercent > 6.0) {
    return 'none';
  }
  if (!beatmatch.canSeamlessBeatmatch) {
    return 'none';
  }
  return 'scurve';
}

/**
 * Evaluates C2-continuous S-curve Tempo Glide u in [0, 1] for transition progress p in [0, 1].
 */
export function evaluateTempoGlideCurve(mode: TempoGlideMode, progress01: number): number {
  const safeP = Number.isFinite(progress01) ? progress01 : 0;
  const p = clamp(safeP, 0, 1);
  if (mode === 'none') return 1;
  return smootherstep(0.08, 0.92, p);
}

/**
 * Zero-allocation deterministic curve evaluator for the 3 benchmark club profiles.
 * Writes directly into the preallocated `out` struct (0 heap allocations per lookahead tick).
 *
 * V2 additions:
 * - `dynamicVocalPocketDb` (`-6..0 dB`): bar-accurate outgoing Mid/High-Mid pocket strictly
 *   on bars where incoming vocal/lead (`vocalMidDensity`) overlaps outgoing vocals/mids.
 * - `CLUB_SWAP` pre-Bass-Swap tension micro-lift: subtle 30 Hz -> 95 Hz HPF lift on outgoing
 *   Deck A for 1–2 bars before `bassSwapBar`, cleanly snapping back to 0 (20 Hz flat) on Bar 1!
 */
export function evaluateTransitionProfileFrame(
  profile: TransitionProfileId,
  progress01: number,
  swapFrac: number,
  dualVocalRisk01: number,
  out: TransitionControlFrame,
  dynamicVocalPocketDb = 0,
  transitionBars: TransitionBars = 16,
  sectionSample?: {
    readonly lowCarveDb: number;
    readonly midCarveDb: number;
    readonly highCarveDb: number;
    readonly filterTensionHz: number;
    readonly fxSendScale: number;
  } | null
): void {
  const p = clamp(Number.isFinite(progress01) ? progress01 : 0, 0, 1);
  const swapPt = clamp(Number.isFinite(swapFrac) ? swapFrac : 0.5, 0.25, 0.8);
  const safeVocal = Number.isFinite(dualVocalRisk01) ? dualVocalRisk01 : 0;
  const secMid = sectionSample && Number.isFinite(sectionSample.midCarveDb) ? sectionSample.midCarveDb : 0;
  const rawPocket =
    Math.abs(dynamicVocalPocketDb) >= Math.abs(secMid) ? dynamicVocalPocketDb : secMid;
  const pocketDb = clamp(Number.isFinite(rawPocket) ? rawPocket : 0, -6.5, 0);
  const highCarveDb =
    sectionSample && Number.isFinite(sectionSample.highCarveDb)
      ? clamp(sectionSample.highCarveDb, -3.5, 0)
      : 0;
  const lowPreCarveDb =
    sectionSample && Number.isFinite(sectionSample.lowCarveDb)
      ? clamp(sectionSample.lowCarveDb, -4.0, 0)
      : 0;
  const fxScale =
    sectionSample && Number.isFinite(sectionSample.fxSendScale)
      ? clamp(sectionSample.fxSendScale, 0.6, 1.35)
      : 1.0;
  const secTensionHz =
    sectionSample && Number.isFinite(sectionSample.filterTensionHz)
      ? clamp(sectionSample.filterTensionHz, 20, 135)
      : 20;

  // When per-bar dynamic pocket is active, avoid double-carving with the static fallback curve
  const staticVocalCarve = pocketDb < -0.1 ? 0 : clamp(safeVocal * 4.2, 0, 4.2);

  // Clean unity defaults
  out.srcLowDb = 0;
  out.srcLowKill = false;
  out.srcMidDb = 0;
  out.srcHighDb = 0;
  out.srcFilter01 = 0.5;
  out.srcPreSwapHpfHz = 20;
  out.srcVolScale = 1;
  out.srcDelaySend = 0;
  out.srcReverbSend = 0;

  out.tgtLowDb = 0;
  out.tgtLowKill = false;
  out.tgtMidDb = 0;
  out.tgtHighDb = 0;
  out.tgtFilter01 = 0.5;
  out.tgtVolScale = 1;
  out.tgtDelaySend = 0;
  out.tgtReverbSend = 0;

  if (profile === 'CLUB_SWAP') {
    // ── CLUB_SWAP (Base 16 bars, Adaptive Bar-1 Phrase-Lock + V3 Multi-Band Sculpting) ──
    const swapped = p >= swapPt;
    const exitStart = clamp(Math.max(swapPt + 0.18, 0.72), 0.68, 0.88);
    out.inBassSwapPhase = swapped && p < exitStart;
    out.inExitPhase = p >= exitStart;

    // Low band: strict isolator kill before/after exact Bar-1 Bass Swap boundary + subtle pre-swap duck
    out.srcLowKill = swapped;
    out.srcLowDb = swapped
      ? -24
      : clamp(-1.5 * smoothstep(swapPt - 0.12, swapPt, p) + lowPreCarveDb * 0.55, -12, 0);
    out.tgtLowKill = !swapped;
    out.tgtLowDb = swapped ? 0 : -24;

    const introEnd = Math.min(0.25, swapPt * 0.55);
    const bars1to4 = smoothstep(0.0, Math.max(0.08, introEnd), p);
    const preSwapRise = smoothstep(introEnd, swapPt, p);
    const postSwapExit = smoothstep(swapPt, 0.96, p);

    out.tgtHighDb = -1.5 * (1 - bars1to4);
    out.tgtMidDb = -3.0 * (1 - preSwapRise) - staticVocalCarve * 0.3 * (1 - preSwapRise);

    // Dynamic vocal Mid-pocket (3–6 dB) + V3 hi-hat transient de-harshing carve on outgoing Deck A
    out.srcHighDb = clamp(
      -1.2 * preSwapRise - 5.2 * postSwapExit + pocketDb * 0.25 + highCarveDb * (0.45 + 0.55 * preSwapRise),
      -24,
      12
    );
    out.srcMidDb = clamp(
      -(3.0 + staticVocalCarve * 0.75) * preSwapRise -
        (5.6 + staticVocalCarve * 0.35) * postSwapExit +
        pocketDb,
      -24,
      12
    );

    // Pre-Bass-Swap subtle club tension micro-effect:
    // 1–2 bars before swapPt, gently lift outgoing HPF 30 Hz -> 95 Hz (or energy-calibrated V3 peak);
    // right at swapPt (Bar 1 new bass hit), cleanly snap back to 20 Hz (flat 0.5)
    // before the post-swap exit HPF sweep glides out!
    const preLiftBars = transitionBars >= 16 ? 2.0 : 1.0;
    const preLiftSpan = clamp(preLiftBars / Math.max(4, transitionBars), 0.06, 0.18);
    const liftStart = Math.max(0.04, swapPt - preLiftSpan);
    const postExitDelay = clamp(0.5 / Math.max(4, transitionBars), 0.03, 0.06);

    if (!swapped && p >= liftStart) {
      const liftU = smoothstep(liftStart, swapPt, p);
      const baseHz = 30 + (95 - 30) * liftU;
      const liftHz = secTensionHz > 30 ? Math.max(baseHz, secTensionHz * 0.92) : baseHz;
      out.srcPreSwapHpfHz = Number(liftHz.toFixed(2));
      out.srcFilter01 = hpfHzToBipolarFilterPos(liftHz);
    } else if (!swapped) {
      out.srcPreSwapHpfHz = 20;
      out.srcFilter01 = 0.5;
    } else if (p < swapPt + postExitDelay) {
      // Crisp Bar-1 reset to flat 0 (20 Hz) right as the new track's bass drops
      out.srcPreSwapHpfHz = 20;
      out.srcFilter01 = 0.5;
    } else {
      // Smooth post-swap exit HPF sweep on outgoing Deck A
      out.srcPreSwapHpfHz = 20;
      const exitFilterSweep = smoothstep(swapPt + postExitDelay, 0.96, p);
      out.srcFilter01 = 0.5 + 0.22 * exitFilterSweep;
    }

    const tailBell = smoothstep(swapPt + 0.04, 0.84, p) * (1 - smoothstep(0.86, 1.0, p));
    out.srcReverbSend = clamp(0.21 * tailBell * fxScale, 0, 0.42);
    out.srcDelaySend = clamp(
      0.14 * smoothstep(Math.max(swapPt + 0.1, 0.64), 0.88, p) * (1 - smoothstep(0.9, 1.0, p)) * fxScale,
      0,
      0.34
    );

    out.crossfaderTowardTarget =
      p < swapPt
        ? 0.18 + 0.32 * smoothstep(0.0, swapPt, p)
        : 0.5 + 0.5 * smoothstep(swapPt, 0.98, p);
    return;
  }

  if (profile === 'HARMONIC_FLOW') {
    // ── HARMONIC_FLOW (Base 32 bars, Seamless Melodic Blend + V3 Cross-Sculpted Air & Vocal Pocket) ──
    const swapped = p >= swapPt;
    const exitStart = clamp(Math.max(swapPt + 0.12, 0.82), 0.78, 0.92);
    out.inBassSwapPhase = swapped && p < exitStart;
    out.inExitPhase = p >= exitStart;

    out.srcLowKill = swapped;
    out.srcLowDb = swapped
      ? -24
      : clamp(-3.0 * smoothstep(swapPt - 0.14, swapPt, p) + lowPreCarveDb * 0.45, -12, 0);
    out.tgtLowKill = !swapped;
    out.tgtLowDb = swapped ? 0 : -24;

    const midTransfer = smootherstep(0.16, 0.84, p);
    const overlapBell = Math.sin(p * Math.PI);
    out.srcMidDb = clamp(
      -(8.2 * midTransfer + (1.4 + staticVocalCarve) * overlapBell) + pocketDb,
      -24,
      12
    );
    out.tgtMidDb = clamp(-(7.2 * (1 - midTransfer) + (1.2 + staticVocalCarve * 0.6) * overlapBell), -24, 12);

    out.srcHighDb = clamp(
      -5.0 * smoothstep(0.42, 0.98, p) + pocketDb * 0.25 + highCarveDb * overlapBell * 0.8,
      -24,
      12
    );
    out.tgtHighDb = -4.2 * (1 - smoothstep(0.02, 0.48, p));

    const tailExit = smoothstep(swapPt, 0.98, p);
    out.srcFilter01 = 0.5 + 0.16 * tailExit;
    out.srcReverbSend = clamp(0.17 * smoothstep(swapPt, 0.88, p) * (1 - smoothstep(0.9, 1.0, p)) * fxScale, 0, 0.36);
    out.crossfaderTowardTarget = smootherstep(0.0, 1.0, p);
    return;
  }

  // ── TENSION_EXIT (Base 8 bars, Contrasting Dub / HPF Exit) ──────────────
  const entryPt = clamp(swapPt, 0.42, 0.58);
  const buildPhase = smoothstep(0.02, entryPt, p);
  const exitDecay = 1 - smoothstep(entryPt, 0.88, p);

  out.inBassSwapPhase = p >= entryPt && p < 0.78;
  out.inExitPhase = p >= 0.78;

  out.srcFilter01 = 0.5 + 0.36 * smoothstep(0.04, entryPt + 0.18, p);
  out.srcLowKill = p >= entryPt * 0.78;
  out.srcLowDb = p >= entryPt * 0.78 ? -24 : -16 * smoothstep(0.0, entryPt * 0.78, p);
  out.srcMidDb = clamp(-8.5 * smoothstep(entryPt * 0.85, 0.9, p) + pocketDb * 0.5, -24, 12);
  out.srcHighDb = clamp(-6.0 * smoothstep(entryPt, 0.94, p) + highCarveDb * 0.4, -24, 12);
  out.srcDelaySend = clamp(
    (p < entryPt + 0.12
      ? 0.64 * buildPhase
      : 0.64 * (1 - smoothstep(entryPt + 0.12, 0.82, p))) * Math.min(1.12, fxScale),
    0,
    0.68
  );
  out.srcReverbSend = clamp(0.28 * buildPhase * (1 - smoothstep(0.76, 1.0, p)) * Math.min(1.15, fxScale), 0, 0.46);
  out.srcVolScale = p < entryPt ? 1.0 : Math.max(0.0, exitDecay);

  if (p < entryPt) {
    out.tgtLowKill = true;
    out.tgtLowDb = -24;
    out.tgtMidDb = -18;
    out.tgtHighDb = -16;
    out.tgtFilter01 = 0.5;
    out.tgtVolScale = 0.0;
    out.crossfaderTowardTarget = 0.08 * buildPhase;
  } else {
    const cleanPunch = smoothstep(entryPt, entryPt + 0.06, p);
    out.tgtLowKill = false;
    out.tgtLowDb = 0;
    out.tgtMidDb = -1.2 * (1 - cleanPunch);
    out.tgtHighDb = -1.0 * (1 - cleanPunch);
    out.tgtFilter01 = 0.5;
    out.tgtVolScale = 0.92 + 0.08 * cleanPunch;
    out.crossfaderTowardTarget = 0.64 + 0.36 * smoothstep(entryPt, 0.84, p);
  }
}

/**
 * ARTSS DJ CREATOR — 3 Benchmark Club Transition Profiles (Zero DOM / Zero Allocation)
 *
 * Replaces bloated legacy presets with 3 surgical, club-grade transition profiles:
 *
 * 1. CLUB_SWAP (Base 16 bars, Phrase-Lock)
 *    - Bars 1–4:  Incoming B enters strictly on Bar 1 with Low = -∞ dB, clean High, Mid -3 dB.
 *    - Bars 5–8:  High/Mid equalize while delicately carving competing Mid on A (zero vocal/synth mud).
 *    - Bar 9 (Bar-1 downbeat): Surgical phase-coherent LR24 Bass Swap (Low A ⇄ Low B).
 *    - Bars 9–16: Smooth exit of A via gentle HPF sweep + delicate space/FX tail.
 *
 * 2. HARMONIC_FLOW (Base 32 bars, S-Curve Tempo Glide)
 *    - Priority for compatible Camelot pairs (same key, ±1, relative major/minor) & close BPM.
 *    - Smooth S-curve Web Audio playbackRate glide (no audible pitch step).
 *    - Cross-sculpted Mid-band pocket carving + late Bar 17 / Bar 25 Bass Swap per energy map.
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
 */
export function evaluateTransitionProfileFrame(
  profile: TransitionProfileId,
  progress01: number,
  swapFrac: number,
  dualVocalRisk01: number,
  out: TransitionControlFrame
): void {
  const p = clamp(Number.isFinite(progress01) ? progress01 : 0, 0, 1);
  const swapPt = clamp(Number.isFinite(swapFrac) ? swapFrac : 0.5, 0.25, 0.8);
  const safeVocal = Number.isFinite(dualVocalRisk01) ? dualVocalRisk01 : 0;
  const vocalCarveExtra = clamp(safeVocal * 5.0, 0, 5.0);

  // Clean unity defaults
  out.srcLowDb = 0;
  out.srcLowKill = false;
  out.srcMidDb = 0;
  out.srcHighDb = 0;
  out.srcFilter01 = 0.5;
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
    // ── CLUB_SWAP (Base 16 bars, Phrase-Lock) ─────────────────────────────
    // Bars 1–4  (p: 0.00 -> 0.25): B enters on Bar 1 with Low = -∞ dB, clean High, Mid -3 dB.
    // Bars 5–8  (p: 0.25 -> 0.50): High/Mid align; competing Mid on A gently carved.
    // Bar 9     (p = swapPt=0.50): Surgical LR24 Bass Swap (Low A -∞ dB ⇄ Low B 0 dB).
    // Bars 9–16 (p: 0.50 -> 1.00): A exits smoothly via gentle HPF sweep + subtle space tail.
    const swapped = p >= swapPt;
    out.inBassSwapPhase = swapped && p < 0.75;
    out.inExitPhase = p >= 0.75;

    // Low band: strict isolator kill before/after exact Bar-9 boundary
    out.srcLowKill = swapped;
    out.srcLowDb = swapped ? -24 : -1.5 * smoothstep(swapPt - 0.12, swapPt, p);
    out.tgtLowKill = !swapped;
    out.tgtLowDb = swapped ? 0 : -24;

    // Bars 1–4: B Mid starts cleanly at -3 dB and rises to 0 dB across Bars 5–8;
    // A Mid stays clean in Bars 1–4, then carves competing mids in Bars 5–8 & fades out in Bars 9–16.
    const bars1to4 = smoothstep(0.0, 0.25, p);
    const bars5to8 = smoothstep(0.25, swapPt, p);
    const bars9to16 = smoothstep(swapPt, 0.96, p);

    out.tgtHighDb = -1.5 * (1 - bars1to4);
    out.tgtMidDb = -3.0 * (1 - bars5to8) - vocalCarveExtra * 0.35 * (1 - bars5to8);

    out.srcHighDb = -1.2 * bars5to8 - 5.2 * bars9to16;
    out.srcMidDb = -(3.2 + vocalCarveExtra * 0.75) * bars5to8 - (5.8 + vocalCarveExtra * 0.35) * bars9to16;

    // Bars 9–16: Smooth HPF air lift + delicate FX tail on outgoing Deck A
    out.srcFilter01 = 0.5 + 0.22 * bars9to16;
    const tailBell = smoothstep(swapPt + 0.04, 0.84, p) * (1 - smoothstep(0.86, 1.0, p));
    out.srcReverbSend = 0.21 * tailBell;
    out.srcDelaySend = 0.14 * smoothstep(0.64, 0.88, p) * (1 - smoothstep(0.9, 1.0, p));

    // Equal-power crossfader: clean entrance on Bars 1–4, balanced center on 5–8, smooth exit on 9–16
    out.crossfaderTowardTarget =
      p < swapPt
        ? 0.18 + 0.32 * smoothstep(0.0, swapPt, p)
        : 0.5 + 0.5 * smoothstep(swapPt, 0.98, p);
    return;
  }

  if (profile === 'HARMONIC_FLOW') {
    // ── HARMONIC_FLOW (Base 32 bars, Seamless Melodic Blend) ──────────────
    // Cross-sculpted Mid pocket (one deck holds vocal/lead, the other holds rhythmic texture)
    // + late Bar-17 (swapFrac=0.50) or Bar-25 (swapFrac=0.75) Bass Swap + silky High handoff.
    const swapped = p >= swapPt;
    const exitStart = clamp(Math.max(swapPt + 0.12, 0.82), 0.78, 0.92);
    out.inBassSwapPhase = swapped && p < exitStart;
    out.inExitPhase = p >= exitStart;

    out.srcLowKill = swapped;
    out.srcLowDb = swapped ? -24 : -3.0 * smoothstep(swapPt - 0.14, swapPt, p);
    out.tgtLowKill = !swapped;
    out.tgtLowDb = swapped ? 0 : -24;

    // Cross-sculpted Mid pocket: Deck A keeps lead early while Deck B builds rhythmic groove;
    // through mid-blend they trade vocal/melodic pocket seamlessly with zero sum buildup.
    const midTransfer = smootherstep(0.16, 0.84, p);
    const overlapBell = Math.sin(p * Math.PI);
    out.srcMidDb = -(8.5 * midTransfer + (1.6 + vocalCarveExtra) * overlapBell);
    out.tgtMidDb = -(7.5 * (1 - midTransfer) + (1.4 + vocalCarveExtra * 0.65) * overlapBell);

    // Silky High air crossover across 32 bars
    out.srcHighDb = -5.0 * smoothstep(0.42, 0.98, p);
    out.tgtHighDb = -4.2 * (1 - smoothstep(0.02, 0.48, p));

    // Gentle HPF feathering & airy wash only on outgoing tail
    const tailExit = smoothstep(swapPt, 0.98, p);
    out.srcFilter01 = 0.5 + 0.16 * tailExit;
    out.srcReverbSend = 0.17 * smoothstep(swapPt, 0.88, p) * (1 - smoothstep(0.9, 1.0, p));
    out.crossfaderTowardTarget = smootherstep(0.0, 1.0, p);
    return;
  }

  // ── TENSION_EXIT (Base 8 bars, Contrasting Dub / HPF Exit) ──────────────
  // Outgoing Deck A builds tempo-synced resonant HPF tension + Dub Delay (3/4 or 1/2 beat)
  // across the exit bars, then drops cleanly into echo tail as incoming Deck B punches in
  // strictly on Bar 1 with full body & bass (zero double-kick clash!).
  const entryPt = clamp(swapPt, 0.42, 0.58); // Default 0.50 (Bar 5 of 8-bar window)
  const buildPhase = smoothstep(0.02, entryPt, p);
  const exitDecay = 1 - smoothstep(entryPt, 0.88, p);

  out.inBassSwapPhase = p >= entryPt && p < 0.78;
  out.inExitPhase = p >= 0.78;

  // Deck A: resonant HPF sweep + tempo-synced Dub Delay feed -> dry fader cuts into dub freeze tail
  out.srcFilter01 = 0.5 + 0.36 * smoothstep(0.04, entryPt + 0.18, p);
  out.srcLowKill = p >= entryPt * 0.78;
  out.srcLowDb = p >= entryPt * 0.78 ? -24 : -16 * smoothstep(0.0, entryPt * 0.78, p);
  out.srcMidDb = -8.5 * smoothstep(entryPt * 0.85, 0.9, p);
  out.srcHighDb = -6.0 * smoothstep(entryPt, 0.94, p);
  out.srcDelaySend =
    p < entryPt + 0.12
      ? 0.64 * buildPhase
      : 0.64 * (1 - smoothstep(entryPt + 0.12, 0.82, p));
  out.srcReverbSend = 0.28 * buildPhase * (1 - smoothstep(0.76, 1.0, p));
  out.srcVolScale = p < entryPt ? 1.0 : Math.max(0.0, exitDecay);

  // Deck B: silent before Bar-1 entry point (no clashing rhythms), then full-body punch strictly on Bar 1!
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

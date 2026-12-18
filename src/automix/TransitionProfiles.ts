/**
 * ARTSS DJ CREATOR — Adaptive Club Transition Profiles (Zero DOM / Zero Allocation)
 *
 * Implements the 4 core club transition profiles + adaptive auto-selection by
 * ΔBPM, ΔEnergy, and Camelot compatibility:
 *
 * 1. BASS_SWAP    — Club Bass-Swap Blend (16/32 bars)
 *    Incoming B starts with Low = -∞ dB, smooth Mid/High blend, surgical Bass Swap
 *    strictly on Bar 1 at midpoint phrase, outgoing A exits via HPF + subtle FX tail.
 *
 * 2. SMOOTH       — Harmonic Long Blend (32 bars)
 *    For compatible Camelot keys & tight ΔBPM: cross-sculpted Mid-band pocket carving
 *    so melodic elements interlock seamlessly across 32 bars.
 *
 * 3. ECHO_OUT     — Echo-Out / Dub Freeze Exit (4/8 bars)
 *    For |ΔBPM| > 8% or Camelot CLASH: tempo-synced 3/4 or 1/2 beat Dub Delay +
 *    HPF sweep on outgoing A, clean Bar-1 entry of B at its natural BPM.
 *
 * 4. FILTER_SWEEP — Filter Tension Drop-Swap (8/16 bars)
 *    Synchronized resonant HPF tension sweep on A + Reverb build straight into
 *    clean full-bass Drop of incoming B on Bar 1.
 */

import type { MixAutoStyle, TransitionBars } from '../types';
import type { BeatmatchSolution, HarmonicEvaluation } from './HarmonicEngine';

export type TempoGlideMode = 'scurve' | 'linear' | 'none';

export interface ProfileSelectionResult {
  readonly style: MixAutoStyle;
  readonly profileName: string;
  readonly recommendedBars: TransitionBars;
  readonly tempoGlideMode: TempoGlideMode;
  readonly dubBeatFraction: 0.75 | 0.5;
  readonly reason: string;
}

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

export function getProfileDisplayName(style: MixAutoStyle): string {
  switch (style) {
    case 'BASS_SWAP':
      return 'CLUB BASS-SWAP';
    case 'SMOOTH':
      return 'HARMONIC LONG';
    case 'ECHO_OUT':
      return 'ECHO-OUT DUB';
    case 'FILTER_SWEEP':
      return 'DROP-SWAP FILTER';
    case 'STEM':
      return 'STEM VOCAL BLEND';
    case 'ENERGY':
      return 'ENERGY LIFT';
    case 'CUT':
      return 'BAR-1 DROP CUT';
  }
}

/**
 * Automatically chooses the optimal club transition profile from ΔBPM, ΔEnergy, and Camelot Key.
 */
export function selectAdaptiveTransitionProfile(
  beatmatch: BeatmatchSolution,
  harmonic: HarmonicEvaluation,
  srcEnergy: number,
  tgtEnergy: number,
  srcBpm: number
): ProfileSelectionResult {
  const deltaEnergy = tgtEnergy - srcEnergy;
  const dubFraction: 0.75 | 0.5 = srcBpm >= 134 ? 0.5 : 0.75;

  // 1. Large BPM gap (> 8%) or Camelot CLASH -> Echo-Out / Dub Freeze Exit (zero pitch strain!)
  if (!beatmatch.canSeamlessBeatmatch || harmonic.isClash) {
    const reason = !beatmatch.canSeamlessBeatmatch
      ? `ΔBPM ${beatmatch.absDeltaBpmPercent.toFixed(1)}% > 8% · Clean Dub Freeze`
      : `Camelot ${harmonic.tag} · Dub Freeze Exit`;
    return {
      style: 'ECHO_OUT',
      profileName: 'ECHO-OUT DUB',
      recommendedBars: 8,
      tempoGlideMode: beatmatch.canSeamlessBeatmatch ? 'linear' : 'none',
      dubBeatFraction: dubFraction,
      reason,
    };
  }

  // 2. Significant Energy Surge into Peak Drop -> Filter Tension Drop-Swap
  if (deltaEnergy >= 0.16 && tgtEnergy >= 0.58) {
    return {
      style: 'FILTER_SWEEP',
      profileName: 'DROP-SWAP FILTER',
      recommendedBars: 16,
      tempoGlideMode: 'linear',
      dubBeatFraction: dubFraction,
      reason: `Energy Surge (+${Math.round(deltaEnergy * 100)}%) · Tension Drop-Swap`,
    };
  }

  // 3. Compatible Camelot key (PERFECT / RELATIVE / NEIGHBOR) & tight ΔBPM (<= 4.5%) -> Harmonic Long Blend (32 bars)
  if (
    (harmonic.relation === 'PERFECT' ||
      harmonic.relation === 'RELATIVE' ||
      harmonic.relation === 'NEIGHBOR') &&
    beatmatch.absDeltaBpmPercent <= 4.5
  ) {
    return {
      style: 'SMOOTH',
      profileName: 'HARMONIC LONG',
      recommendedBars: 32,
      tempoGlideMode: 'scurve',
      dubBeatFraction: dubFraction,
      reason: `${harmonic.tag} + Tight Tempo · 32B Harmonic Blend`,
    };
  }

  // 4. Club standard default -> Club Bass-Swap Blend (16 bars)
  return {
    style: 'BASS_SWAP',
    profileName: 'CLUB BASS-SWAP',
    recommendedBars: 16,
    tempoGlideMode: 'scurve',
    dubBeatFraction: dubFraction,
    reason: 'Club Phrase Lock · Bar-1 Bass Swap',
  };
}

/**
 * Resolves Tempo Glide mode for a manual or auto-selected profile.
 */
export function resolveTempoGlideMode(
  style: MixAutoStyle,
  beatmatch: BeatmatchSolution
): TempoGlideMode {
  if (style === 'ECHO_OUT' && !beatmatch.canSeamlessBeatmatch) {
    return 'none';
  }
  if (style === 'FILTER_SWEEP' || style === 'CUT') {
    return beatmatch.canSeamlessBeatmatch ? 'linear' : 'none';
  }
  return 'scurve';
}

/**
 * Evaluates Tempo Glide normalized curve u in [0, 1] for progress p in [0, 1].
 */
export function evaluateTempoGlideCurve(mode: TempoGlideMode, progress01: number): number {
  const p = clamp(progress01, 0, 1);
  if (mode === 'none') return 1;
  if (mode === 'linear') {
    return clamp((p - 0.08) / 0.84, 0, 1);
  }
  // Smooth S-curve across main body of 16/32-bar blend
  return smoothstep(0.1, 0.9, p);
}

/**
 * Zero-allocation deterministic curve evaluator for all 4 club profiles.
 * Writes directly into the preallocated `out` frame to guarantee zero GC pressure.
 */
export function evaluateTransitionProfileFrame(
  style: MixAutoStyle,
  progress01: number,
  swapFrac: number,
  dualVocalRisk01: number,
  out: TransitionControlFrame
): void {
  const p = clamp(progress01, 0, 1);
  const swapPt = clamp(swapFrac, 0.25, 0.75);
  const vocalDipExtra = clamp(dualVocalRisk01 * 5.5, 0, 5.5);

  // Neutral defaults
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

  out.inBassSwapPhase = p >= swapPt && p < 0.78;
  out.inExitPhase = p >= 0.78;

  if (style === 'BASS_SWAP') {
    // Profile 1: Club Bass-Swap Blend (16/32 bars)
    // B enters with Low = -∞ dB kill, Mid/High balanced in -> surgical Bar-1 Bass Swap -> A exits via HPF + subtle tail
    const swapped = p >= swapPt;
    out.srcLowKill = swapped;
    out.srcLowDb = swapped ? -24 : -2.5 * smoothstep(swapPt - 0.14, swapPt, p);
    out.tgtLowKill = !swapped;
    out.tgtLowDb = swapped ? 0 : -24;

    // Cross-balanced Mid & High with vocal clash guard
    const midOut = smoothstep(0.42, 0.94, p);
    const midIn = smoothstep(0.04, 0.58, p);
    out.srcMidDb = -(7.5 + vocalDipExtra) * midOut;
    out.tgtMidDb = -(6.5 + vocalDipExtra * 0.7) * (1 - midIn);
    out.srcHighDb = -4.5 * smoothstep(0.55, 0.98, p);
    out.tgtHighDb = -4.0 * (1 - smoothstep(0.0, 0.44, p));

    // Subtle HPF air lift + delicate space tail on A during exit phrase
    const exitSweep = smoothstep(swapPt + 0.06, 0.96, p);
    out.srcFilter01 = 0.5 + 0.21 * exitSweep;
    out.srcReverbSend = 0.22 * smoothstep(swapPt + 0.08, 0.86, p) * (1 - smoothstep(0.88, 1.0, p));
    out.srcDelaySend = 0.14 * smoothstep(0.68, 0.9, p) * (1 - smoothstep(0.92, 1.0, p));

    // Smooth equal-power crossfader trajectory (stays centered during dual groove, exits cleanly)
    out.crossfaderTowardTarget = smoothstep(0.02, 0.98, p);
    return;
  }

  if (style === 'SMOOTH') {
    // Profile 2: Harmonic Long Blend (32 bars)
    // Cross-sculpted Mid-band pocket carving for compatible Camelot keys + Bar-1 midpoint bass handoff
    const swapped = p >= swapPt;
    out.srcLowKill = swapped;
    out.srcLowDb = swapped ? -24 : -4.0 * smoothstep(swapPt - 0.16, swapPt, p);
    out.tgtLowKill = !swapped;
    out.tgtLowDb = swapped ? 0 : -24;

    // Complementary Mid-band pocket sculpting: total mid energy remains glass-smooth
    const midHand = smoothstep(0.18, 0.84, p);
    const pocketBell = Math.sin(p * Math.PI);
    out.srcMidDb = -(9.0 * midHand + (1.8 + vocalDipExtra) * pocketBell);
    out.tgtMidDb = -(9.0 * (1 - midHand) + (1.5 + vocalDipExtra * 0.6) * pocketBell);

    // Silky High air crossfade
    out.srcHighDb = -5.5 * smoothstep(0.46, 0.98, p);
    out.tgtHighDb = -5.5 * (1 - smoothstep(0.02, 0.52, p));

    // Gentle HPF feathering on outgoing tail
    out.srcFilter01 = 0.5 + 0.14 * smoothstep(0.66, 0.98, p);
    out.srcReverbSend = 0.16 * smoothstep(0.64, 0.88, p) * (1 - smoothstep(0.9, 1.0, p));
    out.crossfaderTowardTarget = smoothstep(0.0, 1.0, p);
    return;
  }

  if (style === 'ECHO_OUT') {
    // Profile 3: Echo-Out / Dub Freeze Exit (4/8 bars)
    // Tempo-synced 3/4 or 1/2 beat Dub Delay + resonant HPF sweep on A -> clean Bar-1 entry of B
    const entryPt = 0.42;
    const dubBuild = smoothstep(0.06, entryPt + 0.06, p);
    const tailFade = 1 - smoothstep(entryPt + 0.02, 0.92, p);

    out.inBassSwapPhase = p >= entryPt && p < 0.72;
    out.inExitPhase = p >= 0.72;

    // Feed A strongly into tempo-synced Dub Delay before dropping dry A fader into echo freeze
    out.srcDelaySend = p < entryPt + 0.14 ? 0.62 * dubBuild : 0.62 * (1 - smoothstep(entryPt + 0.14, 0.78, p));
    out.srcReverbSend = 0.24 * dubBuild * (1 - smoothstep(0.75, 1.0, p));
    out.srcFilter01 = 0.5 + 0.34 * smoothstep(0.08, 0.78, p);
    out.srcLowKill = p >= entryPt * 0.72;
    out.srcLowDb = p >= entryPt * 0.72 ? -24 : -14 * smoothstep(0.0, entryPt * 0.72, p);
    out.srcMidDb = -9.0 * smoothstep(entryPt * 0.8, 0.86, p);
    out.srcVolScale = p < entryPt ? 1.0 : Math.max(0.0, tailFade);

    // Incoming B stays tucked until entryPt (Bar 1), then punches in clean at full natural weight!
    if (p < entryPt) {
      out.tgtLowKill = true;
      out.tgtLowDb = -24;
      out.tgtMidDb = -18;
      out.tgtHighDb = -14;
      out.tgtVolScale = 0.0;
      out.crossfaderTowardTarget = 0.12 * smoothstep(0, entryPt, p);
    } else {
      const bPunch = smoothstep(entryPt, entryPt + 0.14, p);
      out.tgtLowKill = false;
      out.tgtLowDb = 0;
      out.tgtMidDb = -2.5 * (1 - bPunch);
      out.tgtHighDb = -2.0 * (1 - bPunch);
      out.tgtVolScale = 0.85 + 0.15 * bPunch;
      out.crossfaderTowardTarget = 0.55 + 0.45 * smoothstep(entryPt, 0.86, p);
    }
    return;
  }

  if (style === 'FILTER_SWEEP' || style === 'ENERGY' || style === 'CUT') {
    // Profile 4: Filter Tension Drop-Swap (8/16 bars)
    // Resonant HPF tension sweep on A + Reverb wash build straight into full-bass Drop of B on Bar 1
    const dropPt = style === 'CUT' ? 0.5 : swapPt;
    const preDrop = smoothstep(0.05, dropPt, p);
    const postDrop = p >= dropPt;

    out.inBassSwapPhase = postDrop && p < 0.82;
    out.inExitPhase = p >= 0.82;

    if (!postDrop) {
      // Build tension on A with resonant HPF sweep & airy wash while teasing B through opening LPF
      out.srcFilter01 = 0.5 + 0.35 * preDrop;
      out.srcLowKill = preDrop > 0.75;
      out.srcLowDb = -18 * preDrop;
      out.srcReverbSend = 0.36 * preDrop;
      out.srcDelaySend = 0.18 * smoothstep(0.35, dropPt, p);

      out.tgtLowKill = true;
      out.tgtLowDb = -24;
      out.tgtFilter01 = 0.24 + 0.24 * preDrop; // LPF opens gracefully up to flat
      out.tgtMidDb = -6.0 * (1 - preDrop);
      out.tgtHighDb = -4.0 * (1 - preDrop);
      out.crossfaderTowardTarget = 0.46 * preDrop;
    } else {
      // Surgical Bar-1 Drop-Swap! B hits full bass & flat filter; A dissolves cleanly into reverb tail
      const exitP = smoothstep(dropPt, 0.94, p);
      out.srcLowKill = true;
      out.srcLowDb = -24;
      out.srcMidDb = -14 * exitP;
      out.srcHighDb = -10 * exitP;
      out.srcFilter01 = 0.85;
      out.srcVolScale = Math.max(0, 1 - smoothstep(dropPt, dropPt + 0.22, p));
      out.srcReverbSend = 0.32 * (1 - exitP);
      out.srcDelaySend = 0.2 * (1 - exitP);

      out.tgtLowKill = false;
      out.tgtLowDb = 0;
      out.tgtMidDb = 0;
      out.tgtHighDb = 0;
      out.tgtFilter01 = 0.5;
      out.tgtVolScale = 1.0;
      out.crossfaderTowardTarget = 0.62 + 0.38 * smoothstep(dropPt, dropPt + 0.24, p);
    }
    return;
  }

  // Fallback (STEM mode): clean Bass Swap + vocal pocket curve
  const swapped = p >= swapPt;
  out.srcLowKill = swapped;
  out.srcLowDb = swapped ? -24 : 0;
  out.tgtLowKill = !swapped;
  out.tgtLowDb = swapped ? 0 : -24;
  out.srcMidDb = -(5 + vocalDipExtra) * smoothstep(0.35, 0.9, p);
  out.tgtMidDb = -(5 + vocalDipExtra) * (1 - smoothstep(0.1, 0.65, p));
  out.crossfaderTowardTarget = smoothstep(0, 1, p);
}

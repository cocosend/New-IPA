/**
 * ARTSS DJ CREATOR — Auto-Section & Cross-Track Spectral Intelligence Engine V3 (Zero DOM / Zero Allocation Hot Path)
 *
 * Pure deterministic Layer 2/3 intelligence module that elevates AutoMix from single-metric
 * cue snapping to full multi-section structural reasoning:
 *
 * 1. Fine-Grained 4-Bar Section Cell Decomposition (`classifyTrackSectionCells`):
 *    Classifies every 4-bar phrase cell into 8 DJ-actionable musical roles:
 *      `INTRO_PERC` | `INTRO_MELODIC` | `GROOVE` | `VOCAL_VERSE` |
 *      `BUILD_UP` | `PEAK_DROP` | `BREAKDOWN` | `OUTRO_CLEAN`
 *    computing energy slope, sub-bass solidity (variance), vocal/lead occupancy,
 *    transient air density, drop impact sharpness, and layering mixability.
 *
 * 2. Cross-Track 2D Section Alignment & Per-Bar 3-Band Spectral Masking Matrix (`analyzeTransitionSectionMatrix`):
 *    Computes bar-accurate spectral collision & sculpting envelopes across the entire
 *    transition window (`0 .. transitionBars - 1`):
 *      - `perBarLowCarveDb`      : sub-bass pre-swap ducking curve (prevents kick phase mud)
 *      - `perBarMidCarveDb`      : surgical vocal/lead mid-pocket attenuation (-3..-6 dB)
 *      - `perBarHighCarveDb`     : hi-hat / snare transient de-harshing carve (0..-3.5 dB)
 *      - `perBarFilterTensionHz` : energy-slope-calibrated pre-swap HPF tension curve (20..135 Hz)
 *      - `perBarFxSendScale`     : breakdown/outro-aware Dub Delay & Reverb wash modulation (0.6..1.35)
 *      - `perBarConfidence`      : structural alignment confidence per bar (0..1)
 *
 * 3. Strategy Classification & Quality Scoring (`transitionQualityIndex` 0..100):
 *    Detects `PHRASE_DROP_LOCK`, `DOUBLE_DROP_SYNC`, `VOCAL_POCKET_CARVE`,
 *    `BREAKDOWN_BRIDGE`, `ENERGY_CASCADE`, `HARMONIC_GLIDE`, `TENSION_ECHO_CUT`,
 *    and `SAFETY_LOOP_RESCUE` with human-readable section bridge labels (e.g. `OUTRO → DROP`).
 */

import type { StructureSegment, TransitionBars, TransitionProfileId } from '../types';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import type { BeatmatchSolution, HarmonicEvaluation } from './HarmonicEngine';

export type DetailedSectionRole =
  | 'INTRO_PERC'
  | 'INTRO_MELODIC'
  | 'GROOVE'
  | 'VOCAL_VERSE'
  | 'BUILD_UP'
  | 'PEAK_DROP'
  | 'BREAKDOWN'
  | 'OUTRO_CLEAN';

export type TransitionStrategyTag =
  | 'PHRASE_DROP_LOCK'
  | 'DOUBLE_DROP_SYNC'
  | 'VOCAL_POCKET_CARVE'
  | 'BREAKDOWN_BRIDGE'
  | 'ENERGY_CASCADE'
  | 'HARMONIC_GLIDE'
  | 'TENSION_ECHO_CUT'
  | 'SAFETY_LOOP_RESCUE';

export interface PhraseSectionCell {
  readonly startBar: number;
  readonly endBar: number;
  readonly role: DetailedSectionRole;
  readonly energyAvg: number; // 0..1
  readonly energySlope: number; // -1..+1
  readonly bassAvg: number; // 0..1
  readonly subBassStability: number; // 0..1 (1 = rock-solid 4x4 kick)
  readonly vocalOccupancy: number; // 0..1
  readonly highTransientDensity: number; // 0..1
  readonly noveltyAvg: number; // 0..1
  readonly dropImpactScore: number; // 0..1
  readonly mixabilityScore: number; // 0..1 (higher = cleaner to layer under/over)
}

export interface TransitionSectionMatrix {
  readonly outgoingRoleAtOut: DetailedSectionRole;
  readonly incomingRoleAtIn: DetailedSectionRole;
  readonly incomingRoleAtSwap: DetailedSectionRole;
  readonly strategyTag: TransitionStrategyTag;
  readonly sectionBridgeLabel: string;
  readonly transitionQualityIndex: number; // 0..100
  readonly spectralClarityScore: number; // 0..100
  readonly energyCohesionScore: number; // 0..100
  readonly rhythmStabilityScore: number; // 0..100
  readonly doubleDropDetected: boolean;
  readonly breakdownBridgeDetected: boolean;
  readonly highTransientClashBars: number;
  readonly perBarLowCarveDb: readonly number[];
  readonly perBarMidCarveDb: readonly number[];
  readonly perBarHighCarveDb: readonly number[];
  readonly perBarFilterTensionHz: readonly number[];
  readonly perBarFxSendScale: readonly number[];
  readonly perBarConfidence: readonly number[];
  readonly outgoingCells: readonly PhraseSectionCell[];
  readonly incomingCells: readonly PhraseSectionCell[];
}

export interface ZeroAllocSectionSample {
  lowCarveDb: number;
  midCarveDb: number;
  highCarveDb: number;
  filterTensionHz: number;
  fxSendScale: number;
  confidence: number;
}

export interface SectionMatrixInput {
  readonly profile: TransitionProfileId;
  readonly transitionBars: TransitionBars;
  readonly bassSwapBar: number;
  readonly mixOutBar: number;
  readonly mixInBar: number;
  readonly outAnalysis: UnifiedTrackAnalysis | null;
  readonly inAnalysis: UnifiedTrackAnalysis | null;
  readonly outEnergy: number;
  readonly inEnergy: number;
  readonly outVocal: number;
  readonly inVocal: number;
  readonly outSub: number;
  readonly inSub: number;
  readonly harmonic: HarmonicEvaluation;
  readonly beatmatch: BeatmatchSolution;
  readonly safetyLoopRequired: boolean;
  readonly lowBpmConfidence: boolean;
}

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

const clamp01 = (v: number): number => (!Number.isFinite(v) ? 0 : v < 0 ? 0 : v > 1 ? 1 : v);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sampleCurveValue(arr: Float32Array | null | undefined, bar: number, fallback: number): number {
  if (!arr || arr.length === 0) return clamp01(fallback);
  const idx = clamp(Math.floor(bar), 0, arr.length - 1);
  const v = arr[idx];
  return Number.isFinite(v) ? clamp01(v) : clamp01(fallback);
}

function windowMean(arr: Float32Array | null | undefined, startBar: number, len: number, fallback: number): number {
  if (!arr || arr.length === 0 || len <= 0) return clamp01(fallback);
  const from = Math.max(0, Math.floor(startBar));
  const to = Math.min(arr.length, from + len);
  if (to <= from) return clamp01(fallback);
  let sum = 0;
  let n = 0;
  for (let i = from; i < to; i++) {
    const v = arr[i];
    if (Number.isFinite(v)) {
      sum += clamp01(v);
      n++;
    }
  }
  return n > 0 ? sum / n : clamp01(fallback);
}

function windowVariance(arr: Float32Array | null | undefined, startBar: number, len: number, mean: number): number {
  if (!arr || arr.length < 2 || len <= 1) return 0.04;
  const from = Math.max(0, Math.floor(startBar));
  const to = Math.min(arr.length, from + len);
  if (to - from <= 1) return 0.04;
  let sumSq = 0;
  let n = 0;
  for (let i = from; i < to; i++) {
    const v = arr[i];
    if (Number.isFinite(v)) {
      const d = clamp01(v) - mean;
      sumSq += d * d;
      n++;
    }
  }
  return n > 1 ? sumSq / n : 0.04;
}

function findSegmentTypeAtBar(
  segments: readonly StructureSegment[] | undefined,
  bar: number
): StructureSegment['type'] | null {
  if (!segments || segments.length === 0) return null;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (bar >= seg.startBar && bar < seg.endBar) {
      return seg.type;
    }
  }
  return null;
}

export function formatSectionRoleShort(role: DetailedSectionRole): string {
  switch (role) {
    case 'INTRO_PERC':
      return 'INTRO';
    case 'INTRO_MELODIC':
      return 'MELODIC IN';
    case 'GROOVE':
      return 'GROOVE';
    case 'VOCAL_VERSE':
      return 'VOCAL';
    case 'BUILD_UP':
      return 'BUILD';
    case 'PEAK_DROP':
      return 'DROP';
    case 'BREAKDOWN':
      return 'BREAK';
    case 'OUTRO_CLEAN':
      return 'OUTRO';
  }
}

export function formatStrategyTagLabel(tag: TransitionStrategyTag): string {
  switch (tag) {
    case 'PHRASE_DROP_LOCK':
      return 'DROP LOCK';
    case 'DOUBLE_DROP_SYNC':
      return 'DOUBLE DROP';
    case 'VOCAL_POCKET_CARVE':
      return 'VOCAL POCKET';
    case 'BREAKDOWN_BRIDGE':
      return 'BREAK BRIDGE';
    case 'ENERGY_CASCADE':
      return 'ENERGY LIFT';
    case 'HARMONIC_GLIDE':
      return 'HARMONIC GLIDE';
    case 'TENSION_ECHO_CUT':
      return 'ECHO CUT';
    case 'SAFETY_LOOP_RESCUE':
      return 'LOOP RESCUE';
  }
}

/**
 * Decomposes a track's UnifiedTrackAnalysis into deterministic 4-bar PhraseSectionCells.
 */
export function classifyTrackSectionCells(
  analysis: UnifiedTrackAnalysis | null,
  fallbackEnergy = 0.55,
  fallbackVocal = 0.3,
  fallbackSub = 0.5
): readonly PhraseSectionCell[] {
  if (!analysis || !analysis.barEnergy || analysis.barEnergy.length < 4) {
    return [];
  }

  const totalBars = analysis.barEnergy.length;
  const vocalArr =
    analysis.vocalMidDensity && analysis.vocalMidDensity.length > 0
      ? analysis.vocalMidDensity
      : analysis.barVocal;
  const bassArr = analysis.barBass;
  const noveltyArr = analysis.barNovelty;
  const segs = analysis.structureSegments;
  const cells: PhraseSectionCell[] = [];

  for (let startBar = 0; startBar < totalBars; startBar += 4) {
    const len = Math.min(4, totalBars - startBar);
    if (len < 2) break;

    const energyAvg = windowMean(analysis.barEnergy, startBar, len, fallbackEnergy);
    const prevEnergy =
      startBar >= 4
        ? windowMean(analysis.barEnergy, startBar - 4, 4, energyAvg)
        : energyAvg;
    const nextEnergy =
      startBar + len < totalBars
        ? windowMean(analysis.barEnergy, startBar + len, Math.min(4, totalBars - (startBar + len)), energyAvg)
        : energyAvg;

    const energySlope = clamp((nextEnergy - prevEnergy) * 0.5, -1, 1);
    const bassAvg = windowMean(bassArr, startBar, len, fallbackSub);
    const bassVar = windowVariance(bassArr, startBar, len, bassAvg);
    const subBassStability = clamp01(1 - Math.sqrt(bassVar) * 2.6);
    const vocalOccupancy = windowMean(vocalArr, startBar, len, fallbackVocal);
    const noveltyAvg = windowMean(noveltyArr, startBar, len, 0.25);
    const highTransientDensity = clamp01(noveltyAvg * 0.65 + Math.max(0, energyAvg - bassAvg * 0.65) * 0.55);

    const energyJumpIn = Math.max(0, energyAvg - prevEnergy);
    const bassJumpIn =
      startBar >= 4 ? Math.max(0, bassAvg - windowMean(bassArr, startBar - 4, 4, bassAvg)) : 0;
    const dropImpactScore = clamp01(energyJumpIn * 1.45 + bassJumpIn * 1.35 + noveltyAvg * 0.3);

    const pos01 = startBar / Math.max(1, totalBars);
    const segType = findSegmentTypeAtBar(segs, startBar);

    let role: DetailedSectionRole = 'GROOVE';
    if (segType === 'intro' || pos01 < 0.14) {
      role = vocalOccupancy >= 0.42 || energyAvg >= 0.46 ? 'INTRO_MELODIC' : 'INTRO_PERC';
    } else if (segType === 'outro' || pos01 >= 0.82) {
      role = 'OUTRO_CLEAN';
    } else if (segType === 'drop' || (energyAvg >= 0.66 && bassAvg >= 0.56)) {
      role = 'PEAK_DROP';
    } else if (segType === 'build' || (energySlope >= 0.12 && nextEnergy >= 0.62)) {
      role = 'BUILD_UP';
    } else if (segType === 'breakdown' || (bassAvg < 0.34 && energyAvg < 0.52)) {
      role = 'BREAKDOWN';
    } else if (vocalOccupancy >= 0.52) {
      role = 'VOCAL_VERSE';
    } else {
      role = 'GROOVE';
    }

    // Mixability rewards clean rhythmic beds (low vocal clash, stable kick or clean intro/outro)
    const roleBonus =
      role === 'OUTRO_CLEAN' || role === 'INTRO_PERC'
        ? 0.22
        : role === 'GROOVE' || role === 'INTRO_MELODIC'
          ? 0.14
          : role === 'BREAKDOWN'
            ? 0.06
            : role === 'PEAK_DROP'
              ? -0.14
              : -0.06;
    const mixabilityScore = clamp01(
      0.56 + (1 - vocalOccupancy) * 0.32 + subBassStability * 0.12 + roleBonus
    );

    cells.push({
      startBar,
      endBar: startBar + len,
      role,
      energyAvg: Number(energyAvg.toFixed(3)),
      energySlope: Number(energySlope.toFixed(3)),
      bassAvg: Number(bassAvg.toFixed(3)),
      subBassStability: Number(subBassStability.toFixed(3)),
      vocalOccupancy: Number(vocalOccupancy.toFixed(3)),
      highTransientDensity: Number(highTransientDensity.toFixed(3)),
      noveltyAvg: Number(noveltyAvg.toFixed(3)),
      dropImpactScore: Number(dropImpactScore.toFixed(3)),
      mixabilityScore: Number(mixabilityScore.toFixed(3)),
    });
  }

  return cells;
}

function findCellAtBar(
  cells: readonly PhraseSectionCell[],
  bar: number,
  fallbackRole: DetailedSectionRole
): DetailedSectionRole {
  if (cells.length === 0) return fallbackRole;
  for (let i = 0; i < cells.length; i++) {
    if (bar >= cells[i].startBar && bar < cells[i].endBar) {
      return cells[i].role;
    }
  }
  return bar <= 0 ? cells[0].role : cells[cells.length - 1].role;
}

/**
 * Computes the complete V3 Cross-Track Section & Spectral Masking Matrix for a planned transition.
 */
export function analyzeTransitionSectionMatrix(input: SectionMatrixInput): TransitionSectionMatrix {
  const n = input.transitionBars;
  const swapBar = clamp(input.bassSwapBar, 2, Math.max(2, n - 2));

  const outgoingCells = classifyTrackSectionCells(
    input.outAnalysis,
    input.outEnergy,
    input.outVocal,
    input.outSub
  );
  const incomingCells = classifyTrackSectionCells(
    input.inAnalysis,
    input.inEnergy,
    input.inVocal,
    input.inSub
  );

  const outgoingRoleAtOut = findCellAtBar(outgoingCells, input.mixOutBar, 'OUTRO_CLEAN');
  const incomingRoleAtIn = findCellAtBar(incomingCells, input.mixInBar, 'INTRO_PERC');
  const incomingRoleAtSwap = findCellAtBar(incomingCells, input.mixInBar + swapBar, 'PEAK_DROP');
  const outgoingRoleAtSwap = findCellAtBar(outgoingCells, input.mixOutBar + swapBar, 'OUTRO_CLEAN');

  const outVocalArr =
    input.outAnalysis?.vocalMidDensity && input.outAnalysis.vocalMidDensity.length > 0
      ? input.outAnalysis.vocalMidDensity
      : input.outAnalysis?.barVocal;
  const inVocalArr =
    input.inAnalysis?.vocalMidDensity && input.inAnalysis.vocalMidDensity.length > 0
      ? input.inAnalysis.vocalMidDensity
      : input.inAnalysis?.barVocal;

  const perBarLowCarveDb: number[] = new Array<number>(n).fill(0);
  const perBarMidCarveDb: number[] = new Array<number>(n).fill(0);
  const perBarHighCarveDb: number[] = new Array<number>(n).fill(0);
  const perBarFilterTensionHz: number[] = new Array<number>(n).fill(20);
  const perBarFxSendScale: number[] = new Array<number>(n).fill(1);
  const perBarConfidence: number[] = new Array<number>(n).fill(0.8);

  let highTransientClashBars = 0;
  let vocalClashBars = 0;
  let spectralOverlapAccum = 0;
  let energyDiffAccum = 0;
  let stabilityAccum = 0;

  for (let k = 0; k < n; k++) {
    const outBar = input.mixOutBar + k;
    const inBar = input.mixInBar + k;

    const outE = sampleCurveValue(input.outAnalysis?.barEnergy, outBar, input.outEnergy);
    const inE = sampleCurveValue(input.inAnalysis?.barEnergy, inBar, input.inEnergy);
    const outBass = sampleCurveValue(input.outAnalysis?.barBass, outBar, input.outSub);
    const inBass = sampleCurveValue(input.inAnalysis?.barBass, inBar, input.inSub);
    const outVoc = sampleCurveValue(outVocalArr, outBar, input.outVocal);
    const inVoc = sampleCurveValue(inVocalArr, inBar, input.inVocal);
    const outNov = sampleCurveValue(input.outAnalysis?.barNovelty, outBar, 0.28);
    const inNov = sampleCurveValue(input.inAnalysis?.barNovelty, inBar, 0.28);

    // 1. Sub-bass pre-swap ducking (prevents low-end doubling in final 2 bars before swap)
    if (k >= swapBar - 2 && k < swapBar && outBass > 0.5 && inBass > 0.42) {
      const ramp = (k - (swapBar - 2) + 1) / 2;
      perBarLowCarveDb[k] = Number((-(1.2 + ramp * 1.8) * Math.min(1, outBass + 0.15)).toFixed(2));
    }

    // 2. Vocal / Lead mid-band pocket (exact clash bars)
    if (inVoc >= 0.48 && outVoc >= 0.42) {
      const overlap = Math.min(outVoc, inVoc) * 0.6 + outVoc * inVoc * 0.4;
      const depth = clamp((overlap - 0.34) / 0.4, 0, 1);
      perBarMidCarveDb[k] = Number((-(2.8 + 3.2 * depth)).toFixed(2));
      vocalClashBars++;
    }

    // 3. High-band hi-hat / snare transient masking protection (0..-3.5 dB)
    const outHigh = clamp01(outNov * 0.65 + Math.max(0, outE - outBass * 0.6) * 0.55);
    const inHigh = clamp01(inNov * 0.65 + Math.max(0, inE - inBass * 0.6) * 0.55);
    if (outHigh >= 0.44 && inHigh >= 0.44) {
      const hiOverlap = clamp01((outHigh * inHigh - 0.18) / 0.45);
      perBarHighCarveDb[k] = Number((-(0.9 + 2.6 * hiOverlap)).toFixed(2));
      highTransientClashBars++;
    }

    // 4. Adaptive Pre-Swap HPF Tension Lift (calibrated to real incoming drop energy)
    const preLiftSpan = n >= 16 ? 2 : 1;
    if (k >= swapBar - preLiftSpan && k < swapBar && input.profile !== 'TENSION_EXIT') {
      const u = (k - (swapBar - preLiftSpan) + 1) / Math.max(1, preLiftSpan);
      const dropBoost = incomingRoleAtSwap === 'PEAK_DROP' ? 1.25 : 0.9;
      const peakHz = clamp(92 * dropBoost, 75, 130);
      perBarFilterTensionHz[k] = Number((30 + (peakHz - 30) * u).toFixed(1));
    }

    // 5. Dynamic FX Send Scale (boosts reverb/dub wash gently on breakdown/exit tails, tightens on busy drops)
    const inExitTail = k >= swapBar;
    const isBusyDouble = outE > 0.72 && inE > 0.72;
    const fxScale = isBusyDouble
      ? 0.72
      : inExitTail && outE < 0.45
        ? 1.24
        : inExitTail
          ? 1.05
          : 0.92;
    perBarFxSendScale[k] = Number(clamp(fxScale, 0.6, 1.35).toFixed(2));

    // 6. Per-bar structural confidence & running quality accumulators
    const barClash =
      (Math.abs(perBarMidCarveDb[k]) / 6) * 0.55 + (Math.abs(perBarHighCarveDb[k]) / 3.5) * 0.45;
    perBarConfidence[k] = Number(clamp(1 - barClash * 0.42, 0.38, 1.0).toFixed(3));
    spectralOverlapAccum += barClash;
    energyDiffAccum += Math.abs(inE - outE);
    stabilityAccum += 1 - Math.abs(outBass - inBass) * 0.45;
  }

  const doubleDropDetected =
    outgoingRoleAtSwap === 'PEAK_DROP' && incomingRoleAtSwap === 'PEAK_DROP';
  const breakdownBridgeDetected =
    outgoingRoleAtOut === 'BREAKDOWN' ||
    outgoingRoleAtSwap === 'BREAKDOWN' ||
    incomingRoleAtIn === 'BREAKDOWN';

  // Determine the single clearest primary Auto-Section Strategy Tag
  let strategyTag: TransitionStrategyTag = 'PHRASE_DROP_LOCK';
  if (input.safetyLoopRequired) {
    strategyTag = 'SAFETY_LOOP_RESCUE';
  } else if (input.profile === 'TENSION_EXIT') {
    strategyTag = 'TENSION_ECHO_CUT';
  } else if (doubleDropDetected) {
    strategyTag = 'DOUBLE_DROP_SYNC';
  } else if (vocalClashBars >= Math.max(2, Math.floor(n * 0.22))) {
    strategyTag = 'VOCAL_POCKET_CARVE';
  } else if (breakdownBridgeDetected) {
    strategyTag = 'BREAKDOWN_BRIDGE';
  } else if (input.profile === 'HARMONIC_FLOW') {
    strategyTag = 'HARMONIC_GLIDE';
  } else if (input.inEnergy - input.outEnergy >= 0.14) {
    strategyTag = 'ENERGY_CASCADE';
  } else if (incomingRoleAtSwap === 'PEAK_DROP') {
    strategyTag = 'PHRASE_DROP_LOCK';
  }

  const sectionBridgeLabel = `${formatSectionRoleShort(outgoingRoleAtOut)} → ${formatSectionRoleShort(incomingRoleAtSwap)}`;

  // Composite 0..100 quality metrics
  const avgOverlap = spectralOverlapAccum / Math.max(1, n);
  const avgEnergyDiff = energyDiffAccum / Math.max(1, n);
  const avgStability = stabilityAccum / Math.max(1, n);

  const spectralClarityScore = Math.round(clamp((1 - avgOverlap * 0.65) * 100, 28, 100));
  const energyCohesionScore = Math.round(clamp((1 - avgEnergyDiff * 0.72) * 100, 25, 100));
  const bpmPenalty = input.lowBpmConfidence
    ? 28
    : clamp(input.beatmatch.absDeltaBpmPercent * 3.8, 0, 42);
  const rhythmStabilityScore = Math.round(
    clamp(avgStability * 100 - bpmPenalty, 24, 100)
  );

  const harmonicPts = clamp01(input.harmonic.score) * 100;
  const rawQuality =
    harmonicPts * 0.32 +
    spectralClarityScore * 0.28 +
    rhythmStabilityScore * 0.24 +
    energyCohesionScore * 0.16 +
    (incomingRoleAtSwap === 'PEAK_DROP' ? 4 : 0) -
    (input.safetyLoopRequired ? 5 : 0);

  const transitionQualityIndex = Math.round(clamp(rawQuality, 22, 99));

  return {
    outgoingRoleAtOut,
    incomingRoleAtIn,
    incomingRoleAtSwap,
    strategyTag,
    sectionBridgeLabel,
    transitionQualityIndex,
    spectralClarityScore,
    energyCohesionScore,
    rhythmStabilityScore,
    doubleDropDetected,
    breakdownBridgeDetected,
    highTransientClashBars,
    perBarLowCarveDb,
    perBarMidCarveDb,
    perBarHighCarveDb,
    perBarFilterTensionHz,
    perBarFxSendScale,
    perBarConfidence,
    outgoingCells,
    incomingCells,
  };
}

function interpolateBarSeries(series: readonly number[], barsElapsed: number, fallback: number): number {
  if (series.length === 0 || !Number.isFinite(barsElapsed)) return fallback;
  const n = series.length;
  const clamped = clamp(barsElapsed, 0, Math.max(0, n - 0.0001));
  const idx = Math.floor(clamped);
  const frac = clamped - idx;
  const cur = series[idx] ?? fallback;

  if (frac < 0.22 && idx > 0) {
    const prev = series[idx - 1] ?? fallback;
    return prev + (cur - prev) * smoothstep(0, 0.22, frac);
  }
  if (frac > 0.78 && idx + 1 < n) {
    const next = series[idx + 1] ?? fallback;
    return cur + (next - cur) * smoothstep(0.78, 1.0, frac);
  }
  return cur;
}

/**
 * Strictly zero-allocation continuous bar-accurate sampler for the 22ms LookaheadScheduler hot path.
 */
export function sampleSectionMatrixInto(
  matrix: TransitionSectionMatrix | null | undefined,
  barsElapsed: number,
  out: ZeroAllocSectionSample
): void {
  if (!matrix) {
    out.lowCarveDb = 0;
    out.midCarveDb = 0;
    out.highCarveDb = 0;
    out.filterTensionHz = 20;
    out.fxSendScale = 1;
    out.confidence = 1;
    return;
  }
  out.lowCarveDb = interpolateBarSeries(matrix.perBarLowCarveDb, barsElapsed, 0);
  out.midCarveDb = interpolateBarSeries(matrix.perBarMidCarveDb, barsElapsed, 0);
  out.highCarveDb = interpolateBarSeries(matrix.perBarHighCarveDb, barsElapsed, 0);
  out.filterTensionHz = interpolateBarSeries(matrix.perBarFilterTensionHz, barsElapsed, 20);
  out.fxSendScale = interpolateBarSeries(matrix.perBarFxSendScale, barsElapsed, 1);
  out.confidence = interpolateBarSeries(matrix.perBarConfidence, barsElapsed, 0.9);
}

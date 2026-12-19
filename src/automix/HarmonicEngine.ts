/**
 * ARTSS DJ CREATOR — Layer 1/2 Harmonic & Tempo Compatibility Engine V2 (Zero DOM)
 *
 * Full Camelot Wheel (1A–12B) relationship classifier with confidence-aware
 * atonal/percussive neutral handling + Beatmatch ratio solver.
 */

export type HarmonicRelation =
  | 'PERFECT'
  | 'RELATIVE'
  | 'NEIGHBOR'
  | 'ENERGY_BOOST'
  | 'MODAL'
  | 'ATONAL_NEUTRAL'
  | 'CLASH'
  | 'UNKNOWN';

export interface ParsedCamelot {
  readonly number: number; // 1..12
  readonly mode: 'A' | 'B';
}

export interface HarmonicEvaluation {
  readonly relation: HarmonicRelation;
  readonly tag: 'PERFECT' | 'HARMONIC' | 'ENERGY BOOST' | 'NEUTRAL' | 'CLASH';
  readonly score: number; // 0..1
  readonly stepDistance: number; // 0..6
  readonly harmonicCost: number; // 0..24 (used by SmartQueueSorter)
  readonly compatible: boolean;
  readonly isClash: boolean;
  readonly label: string;
}

export interface BeatmatchSolution {
  readonly matchedSourceBpm: number;
  readonly targetStartRate: number;
  readonly deltaBpmPercent: number; // signed % diff: (sourceMatched - targetOrig) / targetOrig * 100
  readonly absDeltaBpmPercent: number;
  readonly canSeamlessBeatmatch: boolean; // <= 8.0%
  readonly octaveMultiplier: 0.5 | 1 | 2;
}

export const LOW_KEY_CONFIDENCE_THRESHOLD = 0.35;

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export function parseCamelotKey(code: string | undefined | null): ParsedCamelot | null {
  if (!code) return null;
  const m = /^(\d{1,2})([AB])$/i.exec(code.trim());
  if (!m) return null;
  const num = Number(m[1]);
  const mode = m[2].toUpperCase() as 'A' | 'B';
  if (num < 1 || num > 12) return null;
  return { number: num, mode };
}

/**
 * Evaluates harmonic compatibility between two Camelot keys.
 * V2: Accepts optional `keyConfidenceA` / `keyConfidenceB` (0..1). When either track
 * has low tonal confidence (< 0.35, e.g. atonal techno/percussion), classifies the pair
 * as harmonically NEUTRAL instead of a false KEY CLASH.
 */
export function evaluateHarmonicPair(
  camA: string | undefined | null,
  camB: string | undefined | null,
  keyConfidenceA?: number,
  keyConfidenceB?: number
): HarmonicEvaluation {
  const lowConfA =
    typeof keyConfidenceA === 'number' &&
    Number.isFinite(keyConfidenceA) &&
    keyConfidenceA < LOW_KEY_CONFIDENCE_THRESHOLD;
  const lowConfB =
    typeof keyConfidenceB === 'number' &&
    Number.isFinite(keyConfidenceB) &&
    keyConfidenceB < LOW_KEY_CONFIDENCE_THRESHOLD;

  if (lowConfA || lowConfB) {
    return {
      relation: 'ATONAL_NEUTRAL',
      tag: 'NEUTRAL',
      score: 0.76,
      stepDistance: 1,
      harmonicCost: 2.6,
      compatible: true,
      isClash: false,
      label: 'ATONAL / PERCUSSIVE · NEUTRAL',
    };
  }

  const a = parseCamelotKey(camA);
  const b = parseCamelotKey(camB);
  if (!a || !b) {
    return {
      relation: 'UNKNOWN',
      tag: 'NEUTRAL',
      score: 0.65,
      stepDistance: 3,
      harmonicCost: 4,
      compatible: true,
      isClash: false,
      label: 'ANALYZING KEY',
    };
  }

  const rawDiff = Math.abs(a.number - b.number);
  const wheelDiff = Math.min(rawDiff, 12 - rawDiff);
  const sameMode = a.mode === b.mode;
  const codeA = `${a.number}${a.mode}`;
  const codeB = `${b.number}${b.mode}`;

  if (wheelDiff === 0 && sameMode) {
    return {
      relation: 'PERFECT',
      tag: 'PERFECT',
      score: 1.0,
      stepDistance: 0,
      harmonicCost: 0,
      compatible: true,
      isClash: false,
      label: `PERFECT MATCH · ${codeA}`,
    };
  }

  if (wheelDiff === 0 && !sameMode) {
    return {
      relation: 'RELATIVE',
      tag: 'HARMONIC',
      score: 0.95,
      stepDistance: 1,
      harmonicCost: 1.4,
      compatible: true,
      isClash: false,
      label: `RELATIVE KEY · ${codeA} ↔ ${codeB}`,
    };
  }

  if (wheelDiff === 1 && sameMode) {
    return {
      relation: 'NEIGHBOR',
      tag: 'HARMONIC',
      score: 0.92,
      stepDistance: 1,
      harmonicCost: 1.8,
      compatible: true,
      isClash: false,
      label: `HARMONIC ±1 · ${codeA} → ${codeB}`,
    };
  }

  // +2 wheel steps = classic club energy lift (+1 whole tone)
  if (wheelDiff === 2 && sameMode) {
    return {
      relation: 'ENERGY_BOOST',
      tag: 'ENERGY BOOST',
      score: 0.78,
      stepDistance: 2,
      harmonicCost: 4.8,
      compatible: true,
      isClash: false,
      label: `ENERGY LIFT · ${codeA} → ${codeB}`,
    };
  }

  // Diagonal modal neighbor (e.g. 8A -> 9B or 7B)
  if (wheelDiff === 1 && !sameMode) {
    return {
      relation: 'MODAL',
      tag: 'NEUTRAL',
      score: 0.72,
      stepDistance: 2,
      harmonicCost: 5.5,
      compatible: true,
      isClash: false,
      label: `MODAL SHIFT · ${codeA} → ${codeB}`,
    };
  }

  const stepDist = sameMode ? wheelDiff : wheelDiff + 1;
  return {
    relation: 'CLASH',
    tag: 'CLASH',
    score: clamp(0.45 - wheelDiff * 0.04, 0.2, 0.42),
    stepDistance: stepDist,
    harmonicCost: 12 + stepDist * 2.4,
    compatible: false,
    isClash: true,
    label: `KEY CLASH · ${codeA} / ${codeB}`,
  };
}

function safeFiniteBpm(bpm: number, fallback = 124): number {
  if (!Number.isFinite(bpm) || bpm <= 0) return fallback;
  return clamp(bpm, 50, 240);
}

/**
 * Solves beatmatch playbackRate for incoming track against current outgoing BPM,
 * supporting half-time / double-time locking when appropriate.
 * Hardened against 0 / negative / NaN / Infinity inputs.
 */
export function resolveBeatmatchSolution(
  targetOriginalBpm: number,
  sourceCurrentBpm: number
): BeatmatchSolution {
  const safeSrc = safeFiniteBpm(sourceCurrentBpm, 124);
  const safeTgt = safeFiniteBpm(targetOriginalBpm, 124);

  const candidates: ReadonlyArray<{ bpm: number; mult: 0.5 | 1 | 2 }> = [
    { bpm: safeSrc, mult: 1 },
    { bpm: safeSrc * 0.5, mult: 0.5 },
    { bpm: safeSrc * 2, mult: 2 },
  ];

  let best = candidates[0];
  let bestRel = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const rel = Math.abs(c.bpm - safeTgt) / safeTgt;
    if (rel < bestRel) {
      bestRel = rel;
      best = c;
    }
  }

  const rawRate = best.bpm / safeTgt;
  const deltaBpmPercent = (rawRate - 1) * 100;
  const absDeltaBpmPercent = Math.abs(deltaBpmPercent);

  return {
    matchedSourceBpm: Number(best.bpm.toFixed(2)),
    targetStartRate: clamp(rawRate, 0.88, 1.12),
    deltaBpmPercent: Number(deltaBpmPercent.toFixed(2)),
    absDeltaBpmPercent: Number(absDeltaBpmPercent.toFixed(2)),
    canSeamlessBeatmatch: absDeltaBpmPercent <= 8.0,
    octaveMultiplier: best.mult,
  };
}

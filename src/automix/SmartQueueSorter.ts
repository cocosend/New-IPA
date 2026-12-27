/**
 * ARTSS DJ CREATOR — Smart Order V2 Global Set Arc Optimizer (Zero DOM)
 *
 * Optimizes an entire DJ set queue (up to 200+ tracks in milliseconds) across 3 unified objectives:
 * 1. Harmonic Smoothness on Camelot Wheel (using Step 5 `keyConfidence` so atonal/percussive
 *    tracks act as neutral bridges instead of false key clashes).
 * 2. Minimal BPM Jumps (with half/double-time octave locking via `resolveBeatmatchSolution`).
 * 3. Natural Set Energy Dramaturgy (smooth warmup build -> peak-time clusters -> breather ->
 *    closing climax -> finale resolution, plus local transition energy continuity).
 *
 * Algorithm (100% deterministic, zero Math.random()):
 * - Precomputed `Float64Array` pairwise transition & positional energy-arc cost tables.
 * - Stage 1: Beam Search (guided by pairwise + positional dramaturgy cost) + Nearest-Neighbor baseline.
 * - Stage 2: Fast deterministic 2-Opt segment reversal + Or-Opt-1 single-track relocation
 *   local search up to 200 tracks.
 */

import { evaluateHarmonicPair, resolveBeatmatchSolution } from './HarmonicEngine';

export interface SortableTrackItem {
  readonly id: string;
  readonly origIndex: number;
  readonly bpm?: number;
  readonly energy?: number;
  readonly camelotKey?: string;
  readonly keyConfidence?: number;
}

export interface SmartOrderAnchor {
  readonly bpm: number;
  readonly energy: number;
  readonly camelotKey: string;
  readonly keyConfidence?: number;
}

export interface SmartOrderRouteScore {
  readonly totalCost: number;
  readonly bpmCost: number;
  readonly harmonicCost: number;
  readonly localEnergyCost: number;
  readonly energyArcCost: number;
  /** Normalized 0..100 overall set quality score (higher is better) */
  readonly qualityScore: number;
}

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

/**
 * Ideal club set dramaturgy curve in [0, 1] for normalized set position `pos01` in [0, 1]:
 * - 0.00 -> 0.25: Warmup / smooth build (0.18 -> 0.72)
 * - 0.25 -> 0.65: Peak-time clusters (0.72 -> 1.00 -> 0.90)
 * - 0.65 -> 0.80: Mid-set breather / tension reset (0.90 -> 0.56)
 * - 0.80 -> 0.92: Final peak climax (0.56 -> 0.94)
 * - 0.92 -> 1.00: Closing finale resolution (0.94 -> 0.46)
 */
export function evaluateIdealEnergyArc01(pos01: number): number {
  const u = clamp(pos01, 0, 1);
  if (u <= 0.25) {
    return lerp(0.18, 0.72, u / 0.25);
  }
  if (u <= 0.52) {
    return lerp(0.72, 1.0, (u - 0.25) / 0.27);
  }
  if (u <= 0.65) {
    return lerp(1.0, 0.9, (u - 0.52) / 0.13);
  }
  if (u <= 0.8) {
    return lerp(0.9, 0.56, (u - 0.65) / 0.15);
  }
  if (u <= 0.92) {
    return lerp(0.56, 0.94, (u - 0.8) / 0.12);
  }
  return lerp(0.94, 0.46, (u - 0.92) / 0.08);
}

interface NormalizedTrack {
  readonly bpm: number;
  readonly energy: number;
  readonly camelotKey: string;
  readonly keyConfidence: number | undefined;
  readonly hasBpm: boolean;
  readonly hasKey: boolean;
  readonly hasEnergy: boolean;
  readonly origIndex: number;
  readonly id: string;
}

function normalizeAnchor(anchor: SmartOrderAnchor): {
  bpm: number;
  energy: number;
  camelotKey: string;
  keyConfidence: number | undefined;
} {
  return {
    bpm: Number.isFinite(anchor.bpm) && anchor.bpm > 0 ? clamp(anchor.bpm, 50, 240) : 124,
    energy: Number.isFinite(anchor.energy) ? clamp(anchor.energy, 0, 1) : 0.55,
    camelotKey: anchor.camelotKey && anchor.camelotKey !== '--' ? anchor.camelotKey : '8A',
    keyConfidence: anchor.keyConfidence,
  };
}

function normalizeItems<T extends SortableTrackItem>(
  items: readonly T[],
  anchor: { bpm: number; energy: number; camelotKey: string }
): NormalizedTrack[] {
  const out: NormalizedTrack[] = new Array<NormalizedTrack>(items.length);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const hasBpm = typeof it.bpm === 'number' && Number.isFinite(it.bpm) && it.bpm > 0;
    const hasEnergy = typeof it.energy === 'number' && Number.isFinite(it.energy);
    const hasKey = typeof it.camelotKey === 'string' && it.camelotKey.length >= 2 && it.camelotKey !== '--';
    out[i] = {
      bpm: hasBpm ? clamp(it.bpm as number, 50, 240) : anchor.bpm,
      energy: hasEnergy ? clamp(it.energy as number, 0, 1) : anchor.energy,
      camelotKey: hasKey ? (it.camelotKey as string) : anchor.camelotKey,
      keyConfidence: it.keyConfidence,
      hasBpm,
      hasKey,
      hasEnergy,
      origIndex: it.origIndex,
      id: it.id,
    };
  }
  return out;
}

function computePairwiseComponents(
  fromBpm: number,
  fromEnergy: number,
  fromKey: string,
  fromKeyConf: number | undefined,
  to: NormalizedTrack
): { bpmCost: number; harmonicCost: number; localEnergyCost: number; unanalyzedCost: number } {
  const bm = resolveBeatmatchSolution(to.bpm, fromBpm);
  const dBpm = bm.absDeltaBpmPercent;
  // Gentle under 4%, moderate 4..8%, steep non-linear penalty beyond 8%
  const bpmCost =
    dBpm <= 4.0
      ? dBpm * 1.15
      : dBpm <= 8.0
        ? 4.6 + (dBpm - 4.0) * 1.85
        : 12.0 + (dBpm - 8.0) * 3.6;

  const harmonic = evaluateHarmonicPair(fromKey, to.camelotKey, fromKeyConf, to.keyConfidence);
  const harmonicCost = to.hasKey ? harmonic.harmonicCost * 1.15 : 4.5;

  // Local energy continuity: slight gentle upward lift preferred; steep whiplash penalized
  const dEnergy = to.energy - fromEnergy;
  const localEnergyCost =
    dEnergy >= -0.04 && dEnergy <= 0.14
      ? Math.abs(dEnergy) * 4.2
      : Math.abs(dEnergy) * 14.2;

  const unanalyzedCost = to.hasBpm ? 0 : 7.0;
  return { bpmCost, harmonicCost, localEnergyCost, unanalyzedCost };
}

function buildArcTables(
  norm: readonly NormalizedTrack[]
): { arcCostTable: Float64Array; arcWeight: number } {
  const n = norm.length;
  const arcCostTable = new Float64Array(n * n);
  if (n < 4) {
    return { arcCostTable, arcWeight: 0 };
  }

  let minE = 1;
  let maxE = 0;
  for (let i = 0; i < n; i++) {
    const e = norm[i].energy;
    if (e < minE) minE = e;
    if (e > maxE) maxE = e;
  }

  const spread = maxE - minE;
  if (spread < 0.08) {
    return { arcCostTable, arcWeight: 0 };
  }

  // Smoothly scale dramaturgy arc influence for 4..200 track playlists
  const arcWeight = clamp((n - 3) / 5, 0.35, 1.0) * 10.5;
  const denom = Math.max(1, n - 1);
  for (let pos = 0; pos < n; pos++) {
    const targetE = minE + evaluateIdealEnergyArc01(pos / denom) * spread;
    const rowOff = pos * n;
    for (let i = 0; i < n; i++) {
      const dev = Math.abs(norm[i].energy - targetE);
      // Quadratic emphasis on severe dramaturgy mismatches (e.g. peak track dead-last or opener)
      arcCostTable[rowOff + i] = (dev + dev * dev * 0.75) * arcWeight;
    }
  }

  return { arcCostTable, arcWeight };
}

/**
 * Evaluates the exact multi-objective Smart Order V2 cost & 0..100 quality score
 * for any candidate ordering of tracks starting from `anchor`.
 */
export function scoreSmartOrderRoute<T extends SortableTrackItem>(
  seq: readonly T[],
  anchor: SmartOrderAnchor
): SmartOrderRouteScore {
  const n = seq.length;
  if (n === 0) {
    return {
      totalCost: 0,
      bpmCost: 0,
      harmonicCost: 0,
      localEnergyCost: 0,
      energyArcCost: 0,
      qualityScore: 100,
    };
  }

  const anc = normalizeAnchor(anchor);
  const norm = normalizeItems(seq, anc);
  const { arcCostTable } = buildArcTables(norm);

  let bpmCost = 0;
  let harmonicCost = 0;
  let localEnergyCost = 0;
  let energyArcCost = 0;
  let unanalyzedCost = 0;

  let curBpm = anc.bpm;
  let curEnergy = anc.energy;
  let curKey = anc.camelotKey;
  let curKeyConf = anc.keyConfidence;

  for (let pos = 0; pos < n; pos++) {
    const item = norm[pos];
    const comp = computePairwiseComponents(curBpm, curEnergy, curKey, curKeyConf, item);
    bpmCost += comp.bpmCost;
    harmonicCost += comp.harmonicCost;
    localEnergyCost += comp.localEnergyCost;
    unanalyzedCost += comp.unanalyzedCost;
    energyArcCost += arcCostTable[pos * n + pos];

    if (item.hasBpm) curBpm = item.bpm;
    if (item.hasEnergy) curEnergy = item.energy;
    if (item.hasKey) {
      curKey = item.camelotKey;
      curKeyConf = item.keyConfidence;
    }
  }

  const totalCost = bpmCost + harmonicCost + localEnergyCost + energyArcCost + unanalyzedCost;
  const avgPerTrack = totalCost / Math.max(1, n);
  // Smooth mapping: 0 avg cost -> 100, ~18 avg cost -> ~45, >= 40 avg cost -> ~8
  const qualityScore = Number(clamp(100 * Math.exp(-avgPerTrack / 24), 0, 100).toFixed(2));

  return {
    totalCost: Number(totalCost.toFixed(3)),
    bpmCost: Number(bpmCost.toFixed(3)),
    harmonicCost: Number(harmonicCost.toFixed(3)),
    localEnergyCost: Number(localEnergyCost.toFixed(3)),
    energyArcCost: Number(energyArcCost.toFixed(3)),
    qualityScore,
  };
}

interface BeamNode {
  readonly path: Int16Array;
  readonly visited: Uint8Array;
  readonly lastIdx: number;
  readonly cost: number;
  readonly tieBreak: number;
}

function evaluateRouteIndices(
  route: Int16Array,
  n: number,
  anchorCost: Float64Array,
  pairCost: Float64Array,
  arcCostTable: Float64Array
): number {
  if (n === 0) return 0;
  const first = route[0];
  let total = anchorCost[first] + arcCostTable[first];
  let prev = first;
  for (let pos = 1; pos < n; pos++) {
    const cur = route[pos];
    total += pairCost[prev * n + cur] + arcCostTable[pos * n + cur];
    prev = cur;
  }
  return total;
}

function buildNearestNeighborRoute(
  n: number,
  anchorCost: Float64Array,
  pairCost: Float64Array,
  arcCostTable: Float64Array,
  norm: readonly NormalizedTrack[]
): Int16Array {
  const route = new Int16Array(n);
  const used = new Uint8Array(n);

  let prev = -1;
  for (let pos = 0; pos < n; pos++) {
    const arcRow = pos * n;
    let bestIdx = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (used[i] !== 0) continue;
      const step = (prev < 0 ? anchorCost[i] : pairCost[prev * n + i]) + arcCostTable[arcRow + i];
      if (
        step < bestCost - 1e-9 ||
        (Math.abs(step - bestCost) <= 1e-9 &&
          (bestIdx < 0 || norm[i].origIndex < norm[bestIdx].origIndex))
      ) {
        bestCost = step;
        bestIdx = i;
      }
    }
    route[pos] = bestIdx;
    used[bestIdx] = 1;
    prev = bestIdx;
  }

  return route;
}

function buildBeamSearchRoute(
  n: number,
  anchorCost: Float64Array,
  pairCost: Float64Array,
  arcCostTable: Float64Array,
  norm: readonly NormalizedTrack[]
): Int16Array {
  const beamWidth = n <= 32 ? 12 : n <= 90 ? 7 : 4;
  const branchLimit = n <= 48 ? 10 : n <= 120 ? 6 : 4;

  // Step 0: Seed top `beamWidth` opening tracks from anchor + position 0 arc cost
  const openers: Array<{ idx: number; cost: number; tie: number }> = [];
  for (let i = 0; i < n; i++) {
    openers.push({
      idx: i,
      cost: anchorCost[i] + arcCostTable[i],
      tie: norm[i].origIndex,
    });
  }
  openers.sort((a, b) => (a.cost !== b.cost ? a.cost - b.cost : a.tie - b.tie));

  let beam: BeamNode[] = [];
  const initCount = Math.min(beamWidth, openers.length);
  for (let b = 0; b < initCount; b++) {
    const o = openers[b];
    const path = new Int16Array(n);
    path[0] = o.idx;
    const visited = new Uint8Array(n);
    visited[o.idx] = 1;
    beam.push({
      path,
      visited,
      lastIdx: o.idx,
      cost: o.cost,
      tieBreak: o.tie,
    });
  }

  // Reusable scratch buffers for selecting top-K outgoing edges per beam node
  const candIdx = new Int16Array(branchLimit);
  const candCost = new Float64Array(branchLimit);

  for (let pos = 1; pos < n; pos++) {
    const arcRow = pos * n;
    const nextCandidates: Array<{
      parent: BeamNode;
      nextIdx: number;
      totalCost: number;
      tieBreak: number;
    }> = [];

    for (let b = 0; b < beam.length; b++) {
      const node = beam[b];
      const pairRow = node.lastIdx * n;
      let count = 0;

      // Insertion-maintain top `branchLimit` unvisited children without sorting all N items
      for (let i = 0; i < n; i++) {
        if (node.visited[i] !== 0) continue;
        const stepCost = pairCost[pairRow + i] + arcCostTable[arcRow + i];

        if (count < branchLimit) {
          let insertAt = count;
          while (insertAt > 0 && stepCost < candCost[insertAt - 1] - 1e-9) {
            candCost[insertAt] = candCost[insertAt - 1];
            candIdx[insertAt] = candIdx[insertAt - 1];
            insertAt--;
          }
          candCost[insertAt] = stepCost;
          candIdx[insertAt] = i;
          count++;
        } else if (stepCost < candCost[branchLimit - 1] - 1e-9) {
          let insertAt = branchLimit - 1;
          while (insertAt > 0 && stepCost < candCost[insertAt - 1] - 1e-9) {
            candCost[insertAt] = candCost[insertAt - 1];
            candIdx[insertAt] = candIdx[insertAt - 1];
            insertAt--;
          }
          candCost[insertAt] = stepCost;
          candIdx[insertAt] = i;
        }
      }

      for (let k = 0; k < count; k++) {
        const ni = candIdx[k];
        nextCandidates.push({
          parent: node,
          nextIdx: ni,
          totalCost: node.cost + candCost[k],
          tieBreak: node.tieBreak * 31 + norm[ni].origIndex,
        });
      }
    }

    nextCandidates.sort((a, b) =>
      Math.abs(a.totalCost - b.totalCost) > 1e-9
        ? a.totalCost - b.totalCost
        : a.tieBreak - b.tieBreak
    );

    // Diversity filter: keep at most 2 beams ending at the exact same track to avoid beam collapse
    const nextBeam: BeamNode[] = [];
    const endCounts = new Uint8Array(n);
    for (let c = 0; c < nextCandidates.length && nextBeam.length < beamWidth; c++) {
      const cand = nextCandidates[c];
      if (endCounts[cand.nextIdx] >= 2 && nextCandidates.length - c > beamWidth - nextBeam.length) {
        continue;
      }
      endCounts[cand.nextIdx]++;
      const path = cand.parent.path.slice();
      path[pos] = cand.nextIdx;
      const visited = cand.parent.visited.slice();
      visited[cand.nextIdx] = 1;
      nextBeam.push({
        path,
        visited,
        lastIdx: cand.nextIdx,
        cost: cand.totalCost,
        tieBreak: cand.tieBreak,
      });
    }

    beam = nextBeam;
  }

  return beam[0].path;
}

/**
 * Deterministic 2-Opt (segment reversal) + Or-Opt-1 (single-track relocation) local refinement
 * operating directly on precomputed `Float64Array` cost tables (fast up to N = 200).
 */
function refineRouteLocalSearch(
  route: Int16Array,
  n: number,
  anchorCost: Float64Array,
  pairCost: Float64Array,
  arcCostTable: Float64Array
): void {
  if (n < 3) return;
  let bestCost = evaluateRouteIndices(route, n, anchorCost, pairCost, arcCostTable);
  const maxPasses = n <= 50 ? 12 : n <= 120 ? 7 : 4;
  // Cap reversal span slightly on huge 150-200 sets for sub-30ms responsiveness while still crossing clusters
  const maxSegSpan = n <= 100 ? n : 48;
  const work = new Int16Array(n);

  let improved = true;
  let pass = 0;
  while (improved && pass < maxPasses) {
    improved = false;
    pass++;

    // Pass A: 2-Opt segment reversal [i..k]
    for (let i = 0; i < n - 1; i++) {
      const kMax = Math.min(n - 1, i + maxSegSpan);
      for (let k = i + 1; k <= kMax; k++) {
        // Reverse [i..k] in place to evaluate with zero allocation
        let l = i;
        let r = k;
        while (l < r) {
          const tmp = route[l];
          route[l] = route[r];
          route[r] = tmp;
          l++;
          r--;
        }

        const candCost = evaluateRouteIndices(route, n, anchorCost, pairCost, arcCostTable);
        if (candCost + 0.02 < bestCost) {
          bestCost = candCost;
          improved = true;
        } else {
          // Restore [i..k] in place
          l = i;
          r = k;
          while (l < r) {
            const tmp = route[l];
            route[l] = route[r];
            route[r] = tmp;
            l++;
            r--;
          }
        }
      }
    }

    // Pass B: Or-Opt-1 single-track relocation (ideal for directed Camelot & Energy Arc flows)
    const maxRelocWindow = n <= 100 ? n : 36;
    for (let from = 0; from < n; from++) {
      const moved = route[from];
      const lo = Math.max(0, from - maxRelocWindow);
      const hi = Math.min(n - 1, from + maxRelocWindow);
      let bestTo = -1;
      let bestRelocCost = bestCost - 0.02;

      for (let to = lo; to <= hi; to++) {
        if (to === from) continue;
        // Build shifted candidate in preallocated `work`
        if (from < to) {
          for (let p = 0; p < from; p++) work[p] = route[p];
          for (let p = from; p < to; p++) work[p] = route[p + 1];
          work[to] = moved;
          for (let p = to + 1; p < n; p++) work[p] = route[p];
        } else {
          for (let p = 0; p < to; p++) work[p] = route[p];
          work[to] = moved;
          for (let p = to + 1; p <= from; p++) work[p] = route[p - 1];
          for (let p = from + 1; p < n; p++) work[p] = route[p];
        }

        const candCost = evaluateRouteIndices(work, n, anchorCost, pairCost, arcCostTable);
        if (candCost < bestRelocCost) {
          bestRelocCost = candCost;
          bestTo = to;
        }
      }

      if (bestTo >= 0) {
        if (from < bestTo) {
          for (let p = from; p < bestTo; p++) route[p] = route[p + 1];
          route[bestTo] = moved;
        } else {
          for (let p = from; p > bestTo; p--) route[p] = route[p - 1];
          route[bestTo] = moved;
        }
        bestCost = bestRelocCost;
        improved = true;
      }
    }

    // Pass C (V3): Or-Opt-2 adjacent harmonic-pair block relocation (preserves strong 2-track mini-sets)
    if (n >= 6 && n <= 96) {
      const pairWindow = Math.min(24, n - 2);
      for (let from = 0; from < n - 1; from++) {
        const m0 = route[from];
        const m1 = route[from + 1];
        const lo = Math.max(0, from - pairWindow);
        const hi = Math.min(n - 2, from + pairWindow);
        let bestTo = -1;
        let bestPairCost = bestCost - 0.03;

        for (let to = lo; to <= hi; to++) {
          if (to === from) continue;
          let wp = 0;
          for (let p = 0; p < n; p++) {
            if (p === from || p === from + 1) continue;
            if (wp === to) {
              work[wp++] = m0;
              work[wp++] = m1;
            }
            work[wp++] = route[p];
          }
          if (wp === to) {
            work[wp++] = m0;
            work[wp++] = m1;
          }
          const candCost = evaluateRouteIndices(work, n, anchorCost, pairCost, arcCostTable);
          if (candCost < bestPairCost) {
            bestPairCost = candCost;
            bestTo = to;
          }
        }

        if (bestTo >= 0) {
          let wp = 0;
          for (let p = 0; p < n; p++) {
            if (p === from || p === from + 1) continue;
            if (wp === bestTo) {
              work[wp++] = m0;
              work[wp++] = m1;
            }
            work[wp++] = route[p];
          }
          if (wp === bestTo) {
            work[wp++] = m0;
            work[wp++] = m1;
          }
          for (let p = 0; p < n; p++) route[p] = work[p];
          bestCost = bestPairCost;
          improved = true;
        }
      }
    }
  }
}

export interface QueueFlowStepDiagnostic {
  readonly id: string;
  readonly harmonicTag: string;
  readonly deltaBpmPercent: number;
  readonly energyDelta: number;
  readonly seamless: boolean;
}

export interface QueueFlowAnalysis {
  readonly routeScore: SmartOrderRouteScore;
  readonly harmonicCohesionPct: number;
  readonly bpmSmoothnessPct: number;
  readonly seamlessRatioPct: number;
  readonly steps: readonly QueueFlowStepDiagnostic[];
}

/**
 * Evaluates full V3 set-flow telemetry for a sorted or user-ordered queue starting from `anchor`.
 */
export function analyzeQueueFlow<T extends SortableTrackItem>(
  seq: readonly T[],
  anchor: SmartOrderAnchor
): QueueFlowAnalysis {
  const routeScore = scoreSmartOrderRoute(seq, anchor);
  if (seq.length === 0) {
    return {
      routeScore,
      harmonicCohesionPct: 100,
      bpmSmoothnessPct: 100,
      seamlessRatioPct: 100,
      steps: [],
    };
  }

  const anc = normalizeAnchor(anchor);
  const norm = normalizeItems(seq, anc);
  const steps: QueueFlowStepDiagnostic[] = [];
  let harmonicSum = 0;
  let bpmSmoothSum = 0;
  let seamlessCount = 0;

  let curBpm = anc.bpm;
  let curEnergy = anc.energy;
  let curKey = anc.camelotKey;
  let curKeyConf = anc.keyConfidence;

  for (let i = 0; i < norm.length; i++) {
    const it = norm[i];
    const bm = resolveBeatmatchSolution(it.bpm, curBpm);
    const harm = evaluateHarmonicPair(curKey, it.camelotKey, curKeyConf, it.keyConfidence);
    const dEnergy = Number((it.energy - curEnergy).toFixed(3));
    const seamless = bm.canSeamlessBeatmatch && !harm.isClash;

    harmonicSum += harm.score;
    bpmSmoothSum += clamp(1 - bm.absDeltaBpmPercent / 12, 0, 1);
    if (seamless) seamlessCount++;

    steps.push({
      id: it.id,
      harmonicTag: harm.tag,
      deltaBpmPercent: bm.deltaBpmPercent,
      energyDelta: dEnergy,
      seamless,
    });

    if (it.hasBpm) curBpm = it.bpm;
    if (it.hasEnergy) curEnergy = it.energy;
    if (it.hasKey) {
      curKey = it.camelotKey;
      curKeyConf = it.keyConfidence;
    }
  }

  return {
    routeScore,
    harmonicCohesionPct: Math.round((harmonicSum / norm.length) * 100),
    bpmSmoothnessPct: Math.round((bpmSmoothSum / norm.length) * 100),
    seamlessRatioPct: Math.round((seamlessCount / norm.length) * 100),
    steps,
  };
}

/**
 * Sorts `items` into globally optimized Smart Order V3 starting from `anchor`
 * (currently playing / standby deck). 100% deterministic, fast up to 200+ tracks.
 */
export function sortQueueSmartOrder<T extends SortableTrackItem>(
  items: readonly T[],
  anchor: SmartOrderAnchor
): T[] {
  const n = items.length;
  if (n <= 1) return [...items];

  const anc = normalizeAnchor(anchor);
  const norm = normalizeItems(items, anc);

  // Precompute pairwise cost matrix (N x N) and anchor costs (N) once in O(N^2)
  const anchorCost = new Float64Array(n);
  const pairCost = new Float64Array(n * n);

  for (let j = 0; j < n; j++) {
    const c = computePairwiseComponents(anc.bpm, anc.energy, anc.camelotKey, anc.keyConfidence, norm[j]);
    anchorCost[j] = c.bpmCost + c.harmonicCost + c.localEnergyCost + c.unanalyzedCost;
  }

  for (let i = 0; i < n; i++) {
    const a = norm[i];
    const rowOff = i * n;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const c = computePairwiseComponents(a.bpm, a.energy, a.camelotKey, a.keyConfidence, norm[j]);
      pairCost[rowOff + j] = c.bpmCost + c.harmonicCost + c.localEnergyCost + c.unanalyzedCost;
    }
  }

  const { arcCostTable } = buildArcTables(norm);

  // Stage 1: Global Beam Search + Nearest-Neighbor seed -> pick strictly better route
  const nnRoute = buildNearestNeighborRoute(n, anchorCost, pairCost, arcCostTable, norm);
  const nnCost = evaluateRouteIndices(nnRoute, n, anchorCost, pairCost, arcCostTable);

  let bestRoute = nnRoute;
  let bestCost = nnCost;

  if (n >= 3 && n <= 200) {
    const beamRoute = buildBeamSearchRoute(n, anchorCost, pairCost, arcCostTable, norm);
    const beamCost = evaluateRouteIndices(beamRoute, n, anchorCost, pairCost, arcCostTable);
    if (beamCost + 1e-6 < bestCost) {
      bestRoute = beamRoute;
      bestCost = beamCost;
    }

    // Stage 2: Fast deterministic 2-Opt + Or-Opt-1 + Or-Opt-2 local refinement
    refineRouteLocalSearch(bestRoute, n, anchorCost, pairCost, arcCostTable);
  }

  const ordered: T[] = new Array<T>(n);
  for (let pos = 0; pos < n; pos++) {
    ordered[pos] = items[bestRoute[pos]];
  }
  return ordered;
}

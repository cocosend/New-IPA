/**
 * ARTSS DJ CREATOR — Smart Order Queue Optimizer (Zero DOM)
 *
 * Optimizes upcoming track order to minimize:
 * 1. ΔBPM jumps (with half/double-time tolerance & steep penalty above 8%)
 * 2. Camelot Wheel harmonic distance (prefers Perfect / Relative / ±1 / Energy Lift)
 * 3. Energy arc whiplash (smooth progression across the set)
 *
 * Uses Greedy Nearest-Neighbor seeding followed by deterministic 2-Opt local search.
 */

import { evaluateHarmonicPair, resolveBeatmatchSolution } from './HarmonicEngine';

export interface SortableTrackItem {
  readonly id: string;
  readonly origIndex: number;
  readonly bpm?: number;
  readonly energy?: number;
  readonly camelotKey?: string;
}

export interface SmartOrderAnchor {
  readonly bpm: number;
  readonly energy: number;
  readonly camelotKey: string;
}

function transitionCost(
  fromBpm: number,
  fromEnergy: number,
  fromKey: string,
  to: SortableTrackItem
): number {
  const bpm = to.bpm ?? fromBpm;
  const energy = to.energy ?? fromEnergy;
  const key = to.camelotKey ?? fromKey;

  const bm = resolveBeatmatchSolution(bpm, fromBpm);
  // Steep non-linear penalty beyond 8% BPM gap so beatmatchable pairs stay contiguous
  const bpmCost =
    bm.absDeltaBpmPercent <= 8.0
      ? bm.absDeltaBpmPercent * 1.35
      : 10.8 + (bm.absDeltaBpmPercent - 8.0) * 3.2;

  const harmonic = evaluateHarmonicPair(fromKey, key);
  const harmonicCost = to.camelotKey ? harmonic.harmonicCost : 4.5;

  // Smooth energy flow: slightly prefer gentle upward lift (+0.03..+0.12) over sudden drops
  const dEnergy = energy - fromEnergy;
  const energyCost =
    dEnergy >= 0 && dEnergy <= 0.14
      ? dEnergy * 5.0
      : Math.abs(dEnergy) * 14.5;

  const unanalyzedPenalty = to.bpm === undefined ? 7.0 : 0;
  return bpmCost + harmonicCost + energyCost + unanalyzedPenalty;
}

function totalPathCost<T extends SortableTrackItem>(
  anchor: SmartOrderAnchor,
  seq: readonly T[]
): number {
  let cost = 0;
  let curBpm = anchor.bpm;
  let curEnergy = anchor.energy;
  let curKey = anchor.camelotKey;

  for (let i = 0; i < seq.length; i++) {
    const item = seq[i];
    cost += transitionCost(curBpm, curEnergy, curKey, item);
    if (item.bpm !== undefined) curBpm = item.bpm;
    if (item.energy !== undefined) curEnergy = item.energy;
    if (item.camelotKey) curKey = item.camelotKey;
  }
  return cost;
}

/**
 * Sorts `items` into optimal Smart Order starting from `anchor` (currently playing / standby deck).
 */
export function sortQueueSmartOrder<T extends SortableTrackItem>(
  items: readonly T[],
  anchor: SmartOrderAnchor
): T[] {
  if (items.length <= 1) return [...items];

  // Phase 1: Greedy Nearest-Neighbor construction
  const remaining: T[] = [...items];
  const ordered: T[] = [];
  let curBpm = anchor.bpm || 124;
  let curEnergy = anchor.energy ?? 0.55;
  let curKey = anchor.camelotKey && anchor.camelotKey !== '--' ? anchor.camelotKey : '8A';

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let i = 0; i < remaining.length; i++) {
      const c = transitionCost(curBpm, curEnergy, curKey, remaining[i]);
      if (c < bestCost) {
        bestCost = c;
        bestIdx = i;
      }
    }
    const chosen = remaining.splice(bestIdx, 1)[0];
    ordered.push(chosen);
    if (chosen.bpm !== undefined) curBpm = chosen.bpm;
    if (chosen.energy !== undefined) curEnergy = chosen.energy;
    if (chosen.camelotKey) curKey = chosen.camelotKey;
  }

  // Phase 2: Deterministic 2-Opt Local Search refinement (eliminates greedy dead-ends)
  const n = ordered.length;
  if (n >= 3 && n <= 80) {
    let bestCost = totalPathCost(anchor, ordered);
    let improved = true;
    let passes = 0;

    while (improved && passes < 6) {
      improved = false;
      passes++;
      for (let i = 0; i < n - 1; i++) {
        for (let k = i + 1; k < n; k++) {
          // Reverse segment [i..k]
          const candidate = ordered.slice();
          let l = i;
          let r = k;
          while (l < r) {
            const tmp = candidate[l];
            candidate[l] = candidate[r];
            candidate[r] = tmp;
            l++;
            r--;
          }
          const candCost = totalPathCost(anchor, candidate);
          if (candCost + 0.05 < bestCost) {
            bestCost = candCost;
            for (let m = 0; m < n; m++) ordered[m] = candidate[m];
            improved = true;
          }
        }
      }
    }
  }

  return ordered;
}

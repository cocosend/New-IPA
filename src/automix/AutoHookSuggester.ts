/**
 * ARTSS DJ CREATOR — Deterministic Smart Vocal & Phrase Hook Suggester (Step 19)
 *
 * Pure Layer 2/3 module: 0 DOM, 0 Web Audio, 0 ML/network, 0 `any`.
 * Consumes existing `UnifiedTrackAnalysis` (`vocalMidDensity`, `barVocal`,
 * `barEnergy`, `barNovelty`, `structureSegments`, `firstDownbeatSec`, `barDurationSec`)
 * to extract 3–4 strictly non-overlapping, Bar-1 phrase-aligned 4-bar hook points.
 */

import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import type { StructureSegment } from '../types';
import { TRANSLATIONS, type AppLocale } from '../ui/i18n/translations';

export type SmartHookKind = 'VOX' | 'HOOK' | 'DROP' | 'BREAK';

export interface SmartHookPoint {
  readonly id: string;
  readonly kind: SmartHookKind;
  readonly ordinal: number;
  readonly showOrdinal: boolean;
  readonly startBar: number;
  readonly endBar: number;
  readonly bars: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly vocalScore: number;
  readonly energyScore: number;
  readonly score: number;
}

export interface SmartHookHighlightState {
  readonly activeHookId: string | null;
  readonly recommendedHookId: string | null;
}

export const SMART_HOOK_LOOP_BARS = 4;
export const SMART_HOOK_MAX_COUNT = 4;
export const SMART_HOOK_MIN_COUNT = 3;

const clamp01 = (v: number): number => (!Number.isFinite(v) ? 0 : v < 0 ? 0 : v > 1 ? 1 : v);

function avgSlice(arr: Float32Array, start: number, count: number): number {
  if (arr.length === 0 || count <= 0) return 0;
  const s = Math.max(0, start);
  const e = Math.min(arr.length, s + count);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) {
    const v = arr[i];
    if (Number.isFinite(v)) sum += v;
  }
  return clamp01(sum / (e - s));
}

function findSegmentAtBar(
  segments: readonly StructureSegment[],
  bar: number
): StructureSegment | null {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (bar >= seg.startBar && bar < seg.endBar) {
      return seg;
    }
  }
  return null;
}

function computePercentile(arr: Float32Array, pct: number): number {
  if (arr.length === 0) return 0;
  const vals: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (Number.isFinite(v) && v >= 0) vals.push(v);
  }
  if (vals.length === 0) return 0;
  vals.sort((a, b) => a - b);
  const idx = Math.min(vals.length - 1, Math.max(0, Math.floor((vals.length - 1) * pct)));
  return clamp01(vals[idx]);
}

interface CandidateWindow {
  readonly startBar: number;
  readonly kind: SmartHookKind;
  readonly vocalScore: number;
  readonly energyScore: number;
  readonly score: number;
}

/**
 * Deterministically extracts 3–4 brightest vocal/phrase hook moments strictly on Bar-1
 * 4-bar phrase boundaries (`startBar % 4 === 0`) with guaranteed non-overlapping
 * 4-bar loop windows.
 */
export function extractSmartHooks(
  analysis: UnifiedTrackAnalysis | null | undefined
): readonly SmartHookPoint[] {
  if (!analysis) return [];
  const barDur = analysis.barDurationSec;
  const dur = analysis.durationSec;
  const downbeat = Number.isFinite(analysis.firstDownbeatSec)
    ? Math.max(0, analysis.firstDownbeatSec)
    : 0;

  if (!Number.isFinite(barDur) || barDur <= 0.1 || !Number.isFinite(dur) || dur < barDur * 8) {
    return [];
  }

  const vocalArr =
    analysis.vocalMidDensity && analysis.vocalMidDensity.length > 0
      ? analysis.vocalMidDensity
      : analysis.barVocal;
  const energyArr = analysis.barEnergy;
  const noveltyArr = analysis.barNovelty;
  const segments = analysis.structureSegments ?? [];

  const maxBarsFromDur = Math.floor((dur - downbeat) / barDur);
  const maxBarsFromArrays = Math.max(energyArr?.length ?? 0, vocalArr?.length ?? 0);
  const totalBars = maxBarsFromArrays > 0 ? Math.min(maxBarsFromDur, maxBarsFromArrays) : maxBarsFromDur;
  if (totalBars < SMART_HOOK_LOOP_BARS * 2) {
    return [];
  }

  const vocalP75 = computePercentile(vocalArr, 0.75);
  const energyP70 = computePercentile(energyArr, 0.7);
  const vocalThreshold = Math.max(0.38, Math.min(0.62, vocalP75 * 0.96));

  // Avoid extreme start (bar 0 intro silence) and trailing outro when track is long enough
  const startMinBar = totalBars >= 24 ? 4 : 0;
  const endMaxBar = totalBars >= 24 ? totalBars - 8 : totalBars - SMART_HOOK_LOOP_BARS;

  const candidates: CandidateWindow[] = [];

  for (let b = startMinBar; b <= endMaxBar; b += 4) {
    if (b + SMART_HOOK_LOOP_BARS > totalBars) break;

    const vocal4 = avgSlice(vocalArr, b, 4);
    const vocal8 = avgSlice(vocalArr, b, 8);
    const energy4 = avgSlice(energyArr, b, 4);
    const energy8 = avgSlice(energyArr, b, 8);
    const novelty4 = avgSlice(noveltyArr, b, 4);
    const prevEnergy4 = b >= 4 ? avgSlice(energyArr, b - 4, 4) : energy4;
    const energyJump = Math.max(0, energy4 - prevEnergy4);

    const seg = findSegmentAtBar(segments, b);
    const isSegStart = seg !== null && Math.abs(seg.startBar - b) <= 2;

    let kind: SmartHookKind = 'HOOK';
    let score = 0;

    if (vocal4 >= vocalThreshold && (vocal4 >= 0.34 || vocal8 >= 0.3)) {
      kind = 'VOX';
      // Strong weight for sustained vocal hooks (4-bar peak + 8-bar chorus continuity)
      score =
        vocal4 * 0.56 +
        vocal8 * 0.24 +
        energy4 * 0.14 +
        novelty4 * 0.06 +
        (isSegStart ? 0.07 : 0);
    } else if (
      (seg?.type === 'drop' && energy4 >= Math.max(0.45, energyP70 * 0.85)) ||
      (energyJump >= 0.18 && energy4 >= 0.58)
    ) {
      kind = 'DROP';
      score =
        energy4 * 0.48 +
        energy8 * 0.18 +
        energyJump * 0.2 +
        novelty4 * 0.1 +
        (isSegStart ? 0.09 : 0);
    } else if (seg?.type === 'breakdown' || seg?.type === 'build') {
      kind = 'BREAK';
      const contrast = Math.abs(prevEnergy4 - energy4);
      score =
        0.34 +
        vocal4 * 0.26 +
        contrast * 0.24 +
        novelty4 * 0.1 +
        (isSegStart ? 0.08 : 0);
    } else {
      kind = 'HOOK';
      score =
        energy4 * 0.4 +
        vocal4 * 0.34 +
        novelty4 * 0.16 +
        energy8 * 0.1 +
        (isSegStart ? 0.05 : 0);
    }

    // Slight phrase-downbeat bonus for 8-bar phrase starts (bars 8, 16, 24, 32...)
    if (b % 8 === 0) {
      score += 0.03;
    }

    // Penalize outro tail slightly so hooks favor playable mid-track sections
    if (seg?.type === 'outro') {
      score *= 0.62;
    }

    candidates.push({
      startBar: b,
      kind,
      vocalScore: Number(vocal4.toFixed(3)),
      energyScore: Number(energy4.toFixed(3)),
      score: Number(score.toFixed(4)),
    });
  }

  if (candidates.length === 0) return [];

  // Deterministic ranking: highest score first, earlier bar breaks ties
  const ranked = [...candidates].sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.startBar - b.startBar
  );

  // Enforce comfortable spread (>= 8 bars when track has >= 32 bars, else >= 4 bars so 4B windows NEVER overlap)
  const preferredGapBars = totalBars >= 36 ? 8 : SMART_HOOK_LOOP_BARS;
  const selected: CandidateWindow[] = [];

  const fitsGap = (bar: number, gap: number): boolean => {
    for (let i = 0; i < selected.length; i++) {
      if (Math.abs(selected[i].startBar - bar) < gap) return false;
    }
    return true;
  };

  // Pass 1: pick top 3 highest scoring non-overlapping hooks
  for (let i = 0; i < ranked.length && selected.length < SMART_HOOK_MAX_COUNT - 1; i++) {
    const cand = ranked[i];
    if (fitsGap(cand.startBar, preferredGapBars)) {
      selected.push(cand);
    }
  }

  // Pass 2: pick 4th hook — prefer structural variety (e.g. DROP or BREAK alongside VOX) when strong
  if (selected.length < SMART_HOOK_MAX_COUNT) {
    const existingKinds = new Set<SmartHookKind>(selected.map((s) => s.kind));
    const bestScore = ranked[0]?.score ?? 0;
    let pickedDiverse = false;
    for (let i = 0; i < ranked.length; i++) {
      const cand = ranked[i];
      if (
        !existingKinds.has(cand.kind) &&
        cand.score >= bestScore * 0.55 &&
        fitsGap(cand.startBar, preferredGapBars)
      ) {
        selected.push(cand);
        pickedDiverse = true;
        break;
      }
    }
    if (!pickedDiverse) {
      for (let i = 0; i < ranked.length; i++) {
        const cand = ranked[i];
        if (fitsGap(cand.startBar, preferredGapBars)) {
          selected.push(cand);
          break;
        }
      }
    }
  }

  // Pass 3: if preferredGapBars was too tight on a compact track, relax to exact non-overlapping 4-bar gap
  if (selected.length < SMART_HOOK_MIN_COUNT && preferredGapBars > SMART_HOOK_LOOP_BARS) {
    for (let i = 0; i < ranked.length && selected.length < SMART_HOOK_MIN_COUNT; i++) {
      const cand = ranked[i];
      if (fitsGap(cand.startBar, SMART_HOOK_LOOP_BARS)) {
        selected.push(cand);
      }
    }
  }

  // Sort final 3–4 hooks chronologically by startBar
  selected.sort((a, b) => a.startBar - b.startBar);

  // Assign deterministic per-kind ordinals (e.g., VOX 1, VOX 2)
  const kindTotals: Record<SmartHookKind, number> = {
    VOX: 0,
    HOOK: 0,
    DROP: 0,
    BREAK: 0,
  };
  for (let i = 0; i < selected.length; i++) {
    kindTotals[selected[i].kind]++;
  }

  const kindRunning: Record<SmartHookKind, number> = {
    VOX: 0,
    HOOK: 0,
    DROP: 0,
    BREAK: 0,
  };

  return selected.map((c, idx): SmartHookPoint => {
    kindRunning[c.kind]++;
    const ordinal = kindRunning[c.kind];
    const startSec = Math.max(0, Math.min(dur - barDur, downbeat + c.startBar * barDur));
    const endSec = Math.min(dur, startSec + SMART_HOOK_LOOP_BARS * barDur);
    return {
      id: `hook-${idx}-b${c.startBar}`,
      kind: c.kind,
      ordinal,
      showOrdinal: c.kind === 'VOX' || kindTotals[c.kind] > 1,
      startBar: c.startBar,
      endBar: c.startBar + SMART_HOOK_LOOP_BARS,
      bars: SMART_HOOK_LOOP_BARS,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      vocalScore: c.vocalScore,
      energyScore: c.energyScore,
      score: c.score,
    };
  });
}

/**
 * Deterministically selects the currently playing hook and the most relevant
 * upcoming/recommended vocal or phrase hook as playback progresses (including
 * across the 30–60 s listening window and segment transitions).
 */
export function selectActiveSmartHook(
  hooks: readonly SmartHookPoint[],
  currentTimeSec: number,
  durationSec: number
): SmartHookHighlightState {
  if (hooks.length === 0) {
    return { activeHookId: null, recommendedHookId: null };
  }
  const pos = Number.isFinite(currentTimeSec) && currentTimeSec >= 0 ? currentTimeSec : 0;

  // 1. Check if playhead is currently inside a hook window
  for (let i = 0; i < hooks.length; i++) {
    const h = hooks[i];
    if (pos >= h.startSec - 0.15 && pos < h.endSec - 0.04) {
      return { activeHookId: h.id, recommendedHookId: h.id };
    }
  }

  // 2. Find the next upcoming hook (preferring VOX / HOOK within next 48 s, especially in 30–60 s window)
  let nextUpcoming: SmartHookPoint | null = null;
  let nextVocalOrHook: SmartHookPoint | null = null;

  for (let i = 0; i < hooks.length; i++) {
    const h = hooks[i];
    if (h.startSec > pos) {
      if (!nextUpcoming) nextUpcoming = h;
      if (
        !nextVocalOrHook &&
        (h.kind === 'VOX' || h.kind === 'HOOK') &&
        h.startSec - pos <= 48
      ) {
        nextVocalOrHook = h;
      }
    }
  }

  if (nextVocalOrHook) {
    return { activeHookId: null, recommendedHookId: nextVocalOrHook.id };
  }
  if (nextUpcoming) {
    return { activeHookId: null, recommendedHookId: nextUpcoming.id };
  }

  // 3. Past the last hook (near outro) -> recommend the highest-scoring vocal/hook anchor for instant re-entry
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : pos + 1;
  if (pos <= safeDur) {
    let best = hooks[0];
    for (let i = 1; i < hooks.length; i++) {
      const h = hooks[i];
      const hBonus = h.kind === 'VOX' ? 0.08 : h.kind === 'HOOK' ? 0.04 : 0;
      const bBonus = best.kind === 'VOX' ? 0.08 : best.kind === 'HOOK' ? 0.04 : 0;
      if (h.score + hBonus > best.score + bBonus) {
        best = h;
      }
    }
    return { activeHookId: null, recommendedHookId: best.id };
  }

  return { activeHookId: null, recommendedHookId: hooks[0].id };
}

/**
 * Formats a compact hardware button label in the active RU/EN locale.
 */
export function formatSmartHookLabel(hook: SmartHookPoint, locale: AppLocale): string {
  const dict = TRANSLATIONS[locale];
  const base =
    hook.kind === 'VOX'
      ? dict.hookVox
      : hook.kind === 'DROP'
        ? dict.hookDrop
        : hook.kind === 'BREAK'
          ? dict.hookBreak
          : dict.hookHook;
  return hook.showOrdinal ? `${base} ${hook.ordinal}` : base;
}

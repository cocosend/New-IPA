import type { AiMixPlan } from '../audio/SpectralCockpitEngine';
import type { DeckRuntimeState } from '../types';

function localFallbackPlan(from: DeckRuntimeState, to: DeckRuntimeState): AiMixPlan {
  const bpmDiff = Math.abs(from.bpm - to.bpm);
  const style =
    bpmDiff > 9 ? 'ECHO_OUT' : bpmDiff > 4.5 ? 'FILTER_SWEEP' : 'BASS_SWAP';
  const transitionBars: 4 | 8 | 16 = bpmDiff > 9 ? 4 : 8;
  const maxGlide = Math.max(6, from.bpm * 0.06);
  const targetBpm = Number(
    Math.max(
      from.bpm - maxGlide,
      Math.min(from.bpm + maxGlide, to.originalBpm)
    ).toFixed(1)
  );
  return {
    style,
    transitionBars,
    bassSwapPoint: 0.5,
    filterArc: style === 'FILTER_SWEEP' ? 0.6 : 0.2,
    targetBpm,
    reasonRu: `Автосводка · ${style.replace('_', ' ')} (${transitionBars} тактов)`,
    reasonEn: `AutoMix · ${style.replace('_', ' ')} (${transitionBars} bars)`,
    source: 'dsp',
  };
}

export async function requestAiMixPlan(
  from: DeckRuntimeState,
  to: DeckRuntimeState
): Promise<AiMixPlan> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2600);

  try {
    const res = await fetch('/api/ai-mix', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        fromDeck: {
          id: from.id,
          title: from.title,
          bpm: from.bpm,
          camelotKey: from.camelotKey,
          currentTime: from.currentTime,
          duration: from.duration,
        },
        toDeck: {
          id: to.id,
          title: to.title,
          bpm: to.bpm,
          camelotKey: to.camelotKey,
          currentTime: to.currentTime,
          duration: to.duration,
        },
      }),
    });

    if (!res.ok) return localFallbackPlan(from, to);
    const data = (await res.json()) as Partial<AiMixPlan>;
    if (!data || typeof data.style !== 'string') {
      return localFallbackPlan(from, to);
    }
    return {
      style: data.style,
      transitionBars:
        data.transitionBars === 4 || data.transitionBars === 16 ? data.transitionBars : 8,
      bassSwapPoint:
        typeof data.bassSwapPoint === 'number' ? data.bassSwapPoint : 0.5,
      filterArc: typeof data.filterArc === 'number' ? data.filterArc : 0.25,
      targetBpm:
        typeof data.targetBpm === 'number' ? data.targetBpm : to.originalBpm,
      reasonRu: data.reasonRu || 'ИИ-Сводка активна',
      reasonEn: data.reasonEn || 'AI Mix active',
      source: data.source === 'gemini' ? 'gemini' : 'dsp',
    };
  } catch {
    return localFallbackPlan(from, to);
  } finally {
    window.clearTimeout(timeout);
  }
}

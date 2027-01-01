import { CrossfaderCurve } from '../types';

/**
 * ARTSS DJ CREATOR — Audio Quality & Headroom Protection Module
 * Ported & enhanced from Project 2's audio-quality.js:
 * - Equal-power crossfade with 0.82 headroom trim
 * - Bounded polyphonic voice gain calculation
 * - Logarithmic filter frequency mapping
 * - Musical sidechain ducker envelope parameters
 */

export const AUDIO_HEADROOM = {
  masterGain: 0.72,
  padBusGain: 0.68,
  musicDuckerIdle: 0.94,
  musicDuckerDucked: 0.78,
  musicDuckerAttackSec: 0.008,
  musicDuckerReleaseSec: 0.19,
  crossfaderHeadroom: 0.82,
  dcHighpassHz: 20,
} as const;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function lowpassHz(filterPercent: number): number {
  const ratio = clamp(filterPercent, 15, 100) / 100;
  return Math.round(260 * Math.pow(62, ratio));
}

export function crossfaderGains(
  value01: number,
  curve: CrossfaderCurve = 'blend'
): {
  deckAGain: number;
  deckBGain: number;
} {
  const x = clamp(value01, 0, 1);
  const head = AUDIO_HEADROOM.crossfaderHeadroom;

  if (curve === 'linear') {
    return {
      deckAGain: (1 - x) * head,
      deckBGain: x * head,
    };
  }

  if (curve === 'power') {
    const deckAGain = Math.pow(1 - x, 0.45) * head;
    const deckBGain = Math.pow(x, 0.45) * head;
    return { deckAGain, deckBGain };
  }

  if (curve === 'cut') {
    const cutZone = 0.08;
    const deckAGain = x >= 1 - cutZone ? Math.max(0, (1 - x) / cutZone) * head : head;
    const deckBGain = x <= cutZone ? Math.max(0, x / cutZone) * head : head;
    return { deckAGain, deckBGain };
  }

  return {
    deckAGain: Math.cos(x * Math.PI * 0.5) * head,
    deckBGain: Math.sin(x * Math.PI * 0.5) * head,
  };
}

export function boundedVoiceGain({
  velocity = 1,
  trackVolume = 1,
  accent = false,
  base = 0.62,
  activeVoices = 1,
}: {
  velocity?: number;
  trackVolume?: number;
  accent?: boolean;
  base?: number;
  activeVoices?: number;
} = {}): number {
  const accentBoost = accent ? 1.08 : 1;
  const polyphonyPad = 1 / Math.max(1, Math.sqrt(activeVoices * 0.65));
  return clamp(
    velocity * trackVolume * base * accentBoost * polyphonyPad,
    0.0001,
    0.76
  );
}

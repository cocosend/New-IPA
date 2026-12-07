/**
 * Groove Builder & Step Sequencer Styles
 * Ported from user's model.js, arranger.js, and touch.js
 * Drives the BUILDER tab (16 / 32 / 64 steps, 5 colored lanes: KICK, CLAP, HAT, PERC, BASS)
 */

export interface BuilderStylePreset {
  name: string;
  bpm: number;
  kick: number[];
  clap: number[];
  hat: number[];
  perc: number[];
  bass: number[];
}

export const BUILDER_LANES = [
  { key: 'kick', label: 'KICK', color: '#FF4D58' },
  { key: 'clap', label: 'CLAP', color: '#FF865C' },
  { key: 'hat', label: 'HAT', color: '#FFD447' },
  { key: 'perc', label: 'PERC', color: '#D85BF6' },
  { key: 'bass', label: 'BASS', color: '#4ED8EB' },
] as const;

export interface DrumPadSpec {
  index: number;
  label: string;
  subLabel: string;
  keyHint: string;
  laneIndex: number; // 0..4 sequencer lane mapped for overdub
  voice:
    | 'kick'
    | 'clap'
    | 'hat'
    | 'perc'
    | 'bass'
    | 'sub'
    | 'snare'
    | 'openhat'
    | 'rim'
    | 'tomLow'
    | 'tomHi'
    | 'shaker'
    | 'bassHi'
    | 'chordMin'
    | 'chordMaj'
    | 'riserStab';
  chokeGroup?: 'hat';
}

export const DRUM_PADS: readonly DrumPadSpec[] = [
  // Row 1 (Top: Melodic & FX Performance)
  { index: 0, label: 'CHORD I', subLabel: 'F#m7', keyHint: 'R', laneIndex: 4, voice: 'chordMin' },
  { index: 1, label: 'CHORD V', subLabel: 'C#m7', keyHint: 'T', laneIndex: 4, voice: 'chordMaj' },
  { index: 2, label: 'BASS HI', subLabel: '110Hz', keyHint: 'Y', laneIndex: 4, voice: 'bassHi' },
  { index: 3, label: 'FX STAB', subLabel: 'SWEEP', keyHint: 'U', laneIndex: 3, voice: 'riserStab' },
  // Row 2 (Toms & Percussion)
  { index: 4, label: 'TOM LO', subLabel: '115Hz', keyHint: 'F', laneIndex: 3, voice: 'tomLow' },
  { index: 5, label: 'TOM HI', subLabel: '185Hz', keyHint: 'G', laneIndex: 3, voice: 'tomHi' },
  { index: 6, label: 'SHAKER', subLabel: 'CRISP', keyHint: 'H', laneIndex: 2, voice: 'shaker' },
  { index: 7, label: 'RIMSHOT', subLabel: 'WOOD', keyHint: 'J', laneIndex: 3, voice: 'rim' },
  // Row 3 (Secondary Kit + Choke)
  { index: 8, label: 'SUB 808', subLabel: '44Hz', keyHint: 'V', laneIndex: 0, voice: 'sub' },
  { index: 9, label: 'SNARE', subLabel: 'TIGHT', keyHint: 'B', laneIndex: 1, voice: 'snare' },
  { index: 10, label: 'OPEN HAT', subLabel: 'CHK', keyHint: 'N', laneIndex: 2, voice: 'openhat', chokeGroup: 'hat' },
  { index: 11, label: 'PERC', subLabel: 'LANE 4', keyHint: 'M', laneIndex: 3, voice: 'perc' },
  // Row 4 (Bottom Thumb Row: Core Kit Lanes 1-5)
  { index: 12, label: 'KICK', subLabel: 'LANE 1', keyHint: 'Z', laneIndex: 0, voice: 'kick' },
  { index: 13, label: 'CLAP', subLabel: 'LANE 2', keyHint: 'X', laneIndex: 1, voice: 'clap' },
  { index: 14, label: 'CL HAT', subLabel: 'LANE 3', keyHint: 'C', laneIndex: 2, voice: 'hat', chokeGroup: 'hat' },
  { index: 15, label: 'BASS', subLabel: 'LANE 5', keyHint: 'A', laneIndex: 4, voice: 'bass' },
] as const;

export const BUILDER_STYLES: BuilderStylePreset[] = [
  {
    name: 'ORIGINAL TECHNO',
    bpm: 124,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [2, 6, 10, 14],
    perc: [3, 11, 15],
    bass: [0, 3, 6, 10, 14],
  },
  {
    name: 'WAREHOUSE',
    bpm: 136,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [2, 6, 10, 14],
    perc: [3, 11],
    bass: [0, 7, 8],
  },
  {
    name: 'HARD TECHNO',
    bpm: 150,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [2, 6, 10, 14],
    perc: [7, 15],
    bass: [0, 8],
  },
  {
    name: 'ACID 303',
    bpm: 140,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [2, 6, 10, 14],
    perc: [3, 6, 11, 14],
    bass: [0, 5, 8, 13],
  },
  {
    name: 'DARK MELODIC',
    bpm: 126,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [2, 6, 10, 14],
    perc: [5, 13],
    bass: [0, 8, 11],
  },
  {
    name: 'PIANO HOUSE',
    bpm: 124,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [1, 2, 5, 6, 9, 10, 13, 14],
    perc: [7, 15],
    bass: [0, 6, 8, 14],
  },
  {
    name: 'BREAKS',
    bpm: 138,
    kick: [0, 3, 8, 11, 14],
    clap: [4, 12],
    hat: [2, 5, 10, 13],
    perc: [2, 6, 13],
    bass: [0, 6, 10],
  },
  {
    name: 'MINIMAL',
    bpm: 124,
    kick: [0, 4, 8, 12],
    clap: [4, 12],
    hat: [6, 14],
    perc: [7, 15],
    bass: [0, 8],
  },
];

/** Generate a 5-lane x 64-step pattern with musical 4-bar fill variations */
export function buildPattern64(styleIndex: number, variation = 0): number[][] {
  const s = BUILDER_STYLES[styleIndex % BUILDER_STYLES.length] ?? BUILDER_STYLES[0];
  const pattern = Array.from({ length: 5 }, () => Array<number>(64).fill(0));

  for (let bar = 0; bar < 4; bar++) {
    const offset = bar * 16;
    for (const step of s.kick) pattern[0][offset + step] = 1;
    for (const step of s.clap) pattern[1][offset + step] = 0.88;
    for (const step of s.hat) pattern[2][offset + step] = 0.65;
    for (const step of s.perc) pattern[3][offset + step] = 0.7;
    for (const step of s.bass) pattern[4][offset + step] = 0.85;

    // Bar 4 fill variation for musical evolution
    if (bar === 3) {
      pattern[0][offset + 14] = 0.72;
      pattern[1][offset + 15] = 0.8;
      pattern[3][offset + 13] = 0.78;
    }

    if (variation > 0) {
      const shift = (variation * 3 + bar * 2) % 16;
      pattern[3][offset + shift] = 0.75;
      pattern[4][offset + ((shift + 4) % 16)] = 0.8;
      if (variation % 2 === 1) {
        pattern[2][offset + ((shift + 1) % 16)] = 0.55;
      }
    }
  }

  return pattern;
}

/** Ported from user's touch.js — smooth vertical rotary drag math */
export function knobDragValue(
  start: number,
  deltaY: number,
  min = -12,
  max = 12,
  pixelsPerStep = 6
): number {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(deltaY) ||
    !Number.isFinite(pixelsPerStep) ||
    pixelsPerStep <= 0
  ) {
    return Number.isFinite(start) ? Math.min(max, Math.max(min, start)) : 0;
  }
  const next = start - deltaY / pixelsPerStep;
  return Math.max(min, Math.min(max, next));
}

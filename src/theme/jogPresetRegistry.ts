/**
 * ARTSS DJ — Curated Pure White edjing Hardware Deck Skins,
 * Luxury Vinyl Turntable Platters, Accent Rings & Loop Presets.
 */

export type EdjSkinId =
  | 'pure-white'
  | 'gold-vinyl'
  | 'warm-milk'
  | 'diamond-mint'
  | 'chrome-v4'
  | 'midnight-violet'
  | 'cyber-milk';

export type JogThemeId =
  | 'auto'
  | 'arctic-white'
  | 'obsidian-vinyl'
  | 'cyber-cyan'
  | 'acid-lime'
  | 'liquid-gold'
  | 'midnight-violet'
  | 'crimson-carbon';

export type LoopPresetId =
  | 'build-up'
  | 'stutter'
  | 'vocal'
  | 'half-drop'
  | 'slip-roll'
  | 'poly';

export interface EdjSkinDef {
  id: EdjSkinId;
  labelRu: string;
  labelEn: string;
  fullNameRu: string;
  fullNameEn: string;
  isLight: boolean;
  themeColor: string;
  swatch: string;
  deckPlateA: string;
  deckPlateB: string;
  accentA: string;
  accentB: string;
}

export interface JogThemeDef {
  id: JogThemeId;
  labelRu: string;
  labelEn: string;
  swatch: string;
  platterBg: string;
  isLightDisc: boolean;
  grooveStroke: string;
  arcA: string;
  arcB: string;
  ringA: string;
  ringB: string;
  secondaryA: string;
  secondaryB: string;
  spindleBg: string;
  spindleInk: string;
}

export interface JogColorSwatch {
  id: string;
  hex: string | null;
  labelRu: string;
  labelEn: string;
  preview: string;
}

export interface LoopPresetDef {
  id: LoopPresetId;
  label: string;
  subRu: string;
  subEn: string;
  beats: number;
  slip?: boolean;
  echo?: boolean;
  escalate?: boolean;
}

/**
 * 7 Luxury Deck Skins — 6 Luminous Pure White edjing Finishes + 1 Dark Club Pro Finish.
 */
export const EDJ_SKIN_LIST: EdjSkinDef[] = [
  {
    id: 'pure-white',
    labelRu: 'Фарфор',
    labelEn: 'Porcelain',
    fullNameRu: 'Pure White Porcelain',
    fullNameEn: 'Pure White Porcelain',
    isLight: true,
    themeColor: '#ffffff',
    swatch: 'linear-gradient(145deg, #ffffff 0%, #f1f5f9 60%, #dbeafe 100%)',
    deckPlateA: 'linear-gradient(160deg, #ffffff 0%, #f8fbff 100%)',
    deckPlateB: 'linear-gradient(160deg, #ffffff 0%, #fff8fa 100%)',
    accentA: '#0066ff',
    accentB: '#ff2d55',
  },
  {
    id: 'gold-vinyl',
    labelRu: 'Шампань',
    labelEn: 'Champagne',
    fullNameRu: 'White Champagne Gold',
    fullNameEn: 'White Champagne Gold',
    isLight: true,
    themeColor: '#ffffff',
    swatch: 'linear-gradient(145deg, #fffdf7 0%, #f7e6b7 56%, #d4a017 100%)',
    deckPlateA: 'linear-gradient(160deg, #ffffff 0%, #fdfaf0 100%)',
    deckPlateB: 'linear-gradient(160deg, #ffffff 0%, #fcf7e8 100%)',
    accentA: '#c68a08',
    accentB: '#e0533c',
  },
  {
    id: 'warm-milk',
    labelRu: 'Жемчуг',
    labelEn: 'Rose Pearl',
    fullNameRu: 'White Rose Pearl',
    fullNameEn: 'White Rose Pearl',
    isLight: true,
    themeColor: '#ffffff',
    swatch: 'linear-gradient(145deg, #ffffff 0%, #ffe4ec 55%, #f472b6 100%)',
    deckPlateA: 'linear-gradient(160deg, #ffffff 0%, #fff6f9 100%)',
    deckPlateB: 'linear-gradient(160deg, #ffffff 0%, #fff4f1 100%)',
    accentA: '#ec4899',
    accentB: '#f97316',
  },
  {
    id: 'diamond-mint',
    labelRu: 'Мята',
    labelEn: 'Glacier Mint',
    fullNameRu: 'White Glacier Mint',
    fullNameEn: 'White Glacier Mint',
    isLight: true,
    themeColor: '#ffffff',
    swatch: 'linear-gradient(145deg, #ffffff 0%, #d1fae5 55%, #10b981 100%)',
    deckPlateA: 'linear-gradient(160deg, #ffffff 0%, #f2fdf9 100%)',
    deckPlateB: 'linear-gradient(160deg, #ffffff 0%, #f0faff 100%)',
    accentA: '#059669',
    accentB: '#0284c7',
  },
  {
    id: 'chrome-v4',
    labelRu: 'Титан',
    labelEn: 'Arctic Silver',
    fullNameRu: 'White Arctic Titanium',
    fullNameEn: 'White Arctic Titanium',
    isLight: true,
    themeColor: '#ffffff',
    swatch: 'linear-gradient(145deg, #ffffff 0%, #e2e8f0 52%, #64748b 100%)',
    deckPlateA: 'linear-gradient(160deg, #ffffff 0%, #f4f7fb 100%)',
    deckPlateB: 'linear-gradient(160deg, #ffffff 0%, #f4f7fb 100%)',
    accentA: '#2563eb',
    accentB: '#f97316',
  },
  {
    id: 'midnight-violet',
    labelRu: 'Лаванда',
    labelEn: 'Iris White',
    fullNameRu: 'White Iris Studio',
    fullNameEn: 'White Iris Studio',
    isLight: true,
    themeColor: '#ffffff',
    swatch: 'linear-gradient(145deg, #ffffff 0%, #e0e7ff 55%, #6366f1 100%)',
    deckPlateA: 'linear-gradient(160deg, #ffffff 0%, #f6f7ff 100%)',
    deckPlateB: 'linear-gradient(160deg, #ffffff 0%, #faf5ff 100%)',
    accentA: '#4f46e5',
    accentB: '#9333ea',
  },
  {
    id: 'cyber-milk',
    labelRu: 'Ночной',
    labelEn: 'Obsidian',
    fullNameRu: 'Obsidian Night Pro',
    fullNameEn: 'Obsidian Night Pro',
    isLight: false,
    themeColor: '#0c0f14',
    swatch: 'linear-gradient(145deg, #252b36 0%, #131720 60%, #090b10 100%)',
    deckPlateA: 'linear-gradient(160deg, #161a23 0%, #10131a 100%)',
    deckPlateB: 'linear-gradient(160deg, #161a23 0%, #10131a 100%)',
    accentA: '#3b82f6',
    accentB: '#f43f5e',
  },
];

/**
 * 8 Bespoke Spinning Turntable Vinyl Platter Skins
 */
export const JOG_THEME_LIST: JogThemeDef[] = [
  {
    id: 'auto',
    labelRu: 'Фарфор',
    labelEn: 'Pearl Auto',
    swatch: 'radial-gradient(circle at 32% 28%, #ffffff 0%, #eef2f7 62%, #cbd5e1 100%)',
    platterBg:
      'conic-gradient(from 20deg, #ffffff 0deg, #edf2f8 70deg, #ffffff 140deg, #e5ecf4 220deg, #ffffff 300deg, #eef3f9 360deg)',
    isLightDisc: true,
    grooveStroke: 'rgba(15,23,42,0.11)',
    arcA: '#0066ff',
    arcB: '#ff2d55',
    ringA: '#0066ff',
    ringB: '#ff2d55',
    secondaryA: '#60a5fa',
    secondaryB: '#fb7185',
    spindleBg: '#ffffff',
    spindleInk: '#0f172a',
  },
  {
    id: 'arctic-white',
    labelRu: 'Хром',
    labelEn: 'Chrome CNC',
    swatch: 'conic-gradient(from 40deg, #f8fafc, #cbd5e1, #ffffff, #94a3b8, #f8fafc)',
    platterBg:
      'conic-gradient(from 40deg, #f8fafc 0deg, #dce3ed 75deg, #ffffff 155deg, #cbd5e1 235deg, #ffffff 310deg, #f8fafc 360deg)',
    isLightDisc: true,
    grooveStroke: 'rgba(15,23,42,0.14)',
    arcA: '#2563eb',
    arcB: '#f97316',
    ringA: '#2563eb',
    ringB: '#f97316',
    secondaryA: '#60a5fa',
    secondaryB: '#fdba74',
    spindleBg: '#ffffff',
    spindleInk: '#0f172a',
  },
  {
    id: 'obsidian-vinyl',
    labelRu: 'Винил 12"',
    labelEn: 'Black Vinyl',
    swatch: 'radial-gradient(circle at 36% 32%, #334155 0%, #111827 58%, #020617 100%)',
    platterBg:
      'conic-gradient(from 25deg, #1b2029 0deg, #0b0e14 80deg, #272d3a 155deg, #0a0d12 245deg, #242a36 315deg, #1b2029 360deg)',
    isLightDisc: false,
    grooveStroke: 'rgba(255,255,255,0.14)',
    arcA: '#0066ff',
    arcB: '#ff2d55',
    ringA: '#0066ff',
    ringB: '#ff2d55',
    secondaryA: '#93c5fd',
    secondaryB: '#fda4af',
    spindleBg: '#0f172a',
    spindleInk: '#ffffff',
  },
  {
    id: 'liquid-gold',
    labelRu: 'Золото 24K',
    labelEn: '24K Gold',
    swatch: 'conic-gradient(from 15deg, #fde68a, #f59e0b, #fffbeb, #d97706, #fde68a)',
    platterBg:
      'conic-gradient(from 18deg, #fff8dc 0deg, #f3d27a 75deg, #fffdf2 150deg, #dfb147 235deg, #fef3c7 310deg, #fff8dc 360deg)',
    isLightDisc: true,
    grooveStroke: 'rgba(146,64,14,0.17)',
    arcA: '#d97706',
    arcB: '#e11d48',
    ringA: '#d97706',
    ringB: '#e11d48',
    secondaryA: '#fbbf24',
    secondaryB: '#fb7185',
    spindleBg: '#fffbeb',
    spindleInk: '#78350f',
  },
  {
    id: 'crimson-carbon',
    labelRu: 'Роза',
    labelEn: 'Rose Pearl',
    swatch: 'conic-gradient(from 10deg, #fff1f2, #fda4af, #ffffff, #f472b6, #fff1f2)',
    platterBg:
      'conic-gradient(from 12deg, #fff5f7 0deg, #fbcfe8 80deg, #ffffff 165deg, #fecdd3 245deg, #fff1f2 320deg, #fff5f7 360deg)',
    isLightDisc: true,
    grooveStroke: 'rgba(159,18,57,0.13)',
    arcA: '#ec4899',
    arcB: '#f43f5e',
    ringA: '#ec4899',
    ringB: '#f43f5e',
    secondaryA: '#f9a8d4',
    secondaryB: '#fda4af',
    spindleBg: '#ffffff',
    spindleInk: '#9f1239',
  },
  {
    id: 'cyber-cyan',
    labelRu: 'Сапфир',
    labelEn: 'Sapphire',
    swatch: 'conic-gradient(from 30deg, #0ea5e9, #1d4ed8, #38bdf8, #1e3a8a, #0ea5e9)',
    platterBg:
      'conic-gradient(from 30deg, #1d4ed8 0deg, #0f2966 80deg, #2563eb 160deg, #0b1e4d 245deg, #3b82f6 315deg, #1d4ed8 360deg)',
    isLightDisc: false,
    grooveStroke: 'rgba(191,219,254,0.2)',
    arcA: '#38bdf8',
    arcB: '#818cf8',
    ringA: '#0284c7',
    ringB: '#4f46e5',
    secondaryA: '#bae6fd',
    secondaryB: '#c7d2fe',
    spindleBg: '#0f172a',
    spindleInk: '#f0f9ff',
  },
  {
    id: 'acid-lime',
    labelRu: 'Изумруд',
    labelEn: 'Mint Glass',
    swatch: 'conic-gradient(from 40deg, #ecfdf5, #6ee7b7, #ffffff, #34d399, #ecfdf5)',
    platterBg:
      'conic-gradient(from 35deg, #f0fdf9 0deg, #a7f3d0 85deg, #ffffff 165deg, #99f6e4 245deg, #ecfdf5 320deg, #f0fdf9 360deg)',
    isLightDisc: true,
    grooveStroke: 'rgba(6,95,70,0.14)',
    arcA: '#059669',
    arcB: '#0ea5e9',
    ringA: '#059669',
    ringB: '#0ea5e9',
    secondaryA: '#34d399',
    secondaryB: '#38bdf8',
    spindleBg: '#ffffff',
    spindleInk: '#065f46',
  },
  {
    id: 'midnight-violet',
    labelRu: 'Индиго',
    labelEn: 'Iris Prism',
    swatch: 'conic-gradient(from 40deg, #eef2ff, #a5b4fc, #ffffff, #c084fc, #eef2ff)',
    platterBg:
      'conic-gradient(from 40deg, #f5f3ff 0deg, #c7d2fe 80deg, #ffffff 165deg, #e9d5ff 250deg, #eef2ff 320deg, #f5f3ff 360deg)',
    isLightDisc: true,
    grooveStroke: 'rgba(67,56,202,0.14)',
    arcA: '#4f46e5',
    arcB: '#9333ea',
    ringA: '#4f46e5',
    ringB: '#9333ea',
    secondaryA: '#818cf8',
    secondaryB: '#c084fc',
    spindleBg: '#ffffff',
    spindleInk: '#312e81',
  },
];

export const JOG_RING_COLOR_SWATCHES: JogColorSwatch[] = [
  {
    id: 'auto',
    hex: null,
    labelRu: 'Авто',
    labelEn: 'Auto',
    preview: 'conic-gradient(#0066ff, #ff2d55, #f59e0b, #10b981, #0066ff)',
  },
  {
    id: 'blue',
    hex: '#0066ff',
    labelRu: 'Синий',
    labelEn: 'Azure',
    preview: '#0066ff',
  },
  {
    id: 'red',
    hex: '#ff2d55',
    labelRu: 'Коралл',
    labelEn: 'Coral',
    preview: '#ff2d55',
  },
  {
    id: 'gold',
    hex: '#d97706',
    labelRu: 'Золото',
    labelEn: 'Gold',
    preview: '#d97706',
  },
  {
    id: 'emerald',
    hex: '#059669',
    labelRu: 'Мята',
    labelEn: 'Mint',
    preview: '#059669',
  },
  {
    id: 'violet',
    hex: '#6366f1',
    labelRu: 'Индиго',
    labelEn: 'Indigo',
    preview: '#6366f1',
  },
  {
    id: 'pink',
    hex: '#ec4899',
    labelRu: 'Роза',
    labelEn: 'Rose',
    preview: '#ec4899',
  },
  {
    id: 'slate',
    hex: '#0f172a',
    labelRu: 'Графит',
    labelEn: 'Ink',
    preview: '#0f172a',
  },
];

export const LOOP_PERFORMANCE_PRESETS: LoopPresetDef[] = [
  {
    id: 'build-up',
    label: 'BUILD UP',
    subRu: '1→⅛ разгон',
    subEn: '1→⅛ riser',
    beats: 1,
    escalate: true,
  },
  {
    id: 'stutter',
    label: 'STUTTER',
    subRu: '⅛ ролл',
    subEn: '⅛ roll',
    beats: 0.125,
  },
  {
    id: 'vocal',
    label: 'VOCAL 2B',
    subRu: '2B + эхо',
    subEn: '2B + echo',
    beats: 2,
    echo: true,
  },
  {
    id: 'half-drop',
    label: 'HALF DROP',
    subRu: '½ накат',
    subEn: '½ drop',
    beats: 0.5,
  },
];

export function isEdjSkinId(v: string | null | undefined): v is EdjSkinId {
  return EDJ_SKIN_LIST.some((s) => s.id === v);
}

export function isJogThemeId(v: string | null | undefined): v is JogThemeId {
  return JOG_THEME_LIST.some((j) => j.id === v);
}

export function getEdjSkinDef(id: EdjSkinId): EdjSkinDef {
  return EDJ_SKIN_LIST.find((s) => s.id === id) ?? EDJ_SKIN_LIST[0]!;
}

export function getJogThemeDef(id: JogThemeId): JogThemeDef {
  return JOG_THEME_LIST.find((j) => j.id === id) ?? JOG_THEME_LIST[0]!;
}

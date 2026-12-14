/**
 * ARTSS DJ — Curated Hardware Console Skins, Machined Jog Platter Finishes,
 * Jog Ring Accent Colors & Performance Loop Presets.
 */

export type EdjSkinId =
  | 'pure-white'
  | 'cyber-milk'
  | 'chrome-v4'
  | 'midnight-violet'
  | 'gold-vinyl'
  | 'warm-milk'
  | 'diamond-mint';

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
 * 5 Curated Flagship Hardware Finishes (Pure White Studio Default + 4 Dark/Metallic Finishes)
 */
export const EDJ_SKIN_LIST: EdjSkinDef[] = [
  {
    id: 'pure-white',
    labelRu: 'Белый',
    labelEn: 'White',
    fullNameRu: 'Pure White Studio',
    fullNameEn: 'Pure White Studio',
    isLight: true,
    themeColor: '#f5f7fa',
    swatch: 'linear-gradient(145deg, #ffffff 0%, #eef2f7 60%, #cbd5e1 100%)',
    accentA: '#0066ff',
    accentB: '#e11d48',
  },
  {
    id: 'cyber-milk',
    labelRu: 'Обсидиан',
    labelEn: 'Obsidian',
    fullNameRu: 'Matte Obsidian',
    fullNameEn: 'Matte Obsidian',
    isLight: false,
    themeColor: '#0a0b0e',
    swatch: 'linear-gradient(145deg, #1c2028 0%, #12151b 58%, #0a0b0e 100%)',
    accentA: '#4f8cff',
    accentB: '#22d3ee',
  },
  {
    id: 'chrome-v4',
    labelRu: 'Титан',
    labelEn: 'Titanium',
    fullNameRu: 'Brushed Titanium',
    fullNameEn: 'Brushed Titanium',
    isLight: false,
    themeColor: '#14171d',
    swatch: 'linear-gradient(145deg, #525c6b 0%, #262c36 52%, #15181e 100%)',
    accentA: '#f97316',
    accentB: '#e2e8f0',
  },
  {
    id: 'midnight-violet',
    labelRu: 'Индиго',
    labelEn: 'Indigo',
    fullNameRu: 'Midnight Indigo',
    fullNameEn: 'Midnight Indigo',
    isLight: false,
    themeColor: '#090b12',
    swatch: 'linear-gradient(145deg, #272252 0%, #121428 55%, #070910 100%)',
    accentA: '#7c93ff',
    accentB: '#c084fc',
  },
  {
    id: 'gold-vinyl',
    labelRu: 'Золото',
    labelEn: '24K Gold',
    fullNameRu: '24K Gold Edition',
    fullNameEn: '24K Gold Edition',
    isLight: false,
    themeColor: '#0b0906',
    swatch: 'linear-gradient(145deg, #f2c14e 0%, #8f6517 55%, #1c1509 100%)',
    accentA: '#f2c14e',
    accentB: '#fde68a',
  },
];

export const JOG_THEME_LIST: JogThemeDef[] = [
  {
    id: 'auto',
    labelRu: 'Авто',
    labelEn: 'Auto',
    swatch: 'conic-gradient(from 0deg, #0066ff, #e11d48, #f2c14e, #22d3ee, #0066ff)',
    platterBg: 'radial-gradient(circle at 38% 32%, #1d222c 0%, #0d1016 64%, #06080c 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(255,255,255,0.1)',
    arcA: '#22d3ee',
    arcB: '#10b981',
    ringA: '#22d3ee',
    ringB: '#10b981',
    secondaryA: '#67e8f9',
    secondaryB: '#34d399',
    spindleBg: '#0e1218',
    spindleInk: '#f8fafc',
  },
  {
    id: 'arctic-white',
    labelRu: 'Алюминий',
    labelEn: 'Aluminum',
    swatch: 'radial-gradient(circle at 35% 32%, #ffffff 0%, #e9eef5 62%, #94a3b8 100%)',
    platterBg: 'radial-gradient(circle at 36% 28%, #ffffff 0%, #f1f5f9 52%, #d8e0ec 100%)',
    isLightDisc: true,
    grooveStroke: 'rgba(15,23,42,0.13)',
    arcA: '#0066ff',
    arcB: '#e11d48',
    ringA: '#0066ff',
    ringB: '#e11d48',
    secondaryA: '#3b82f6',
    secondaryB: '#f43f5e',
    spindleBg: '#ffffff',
    spindleInk: '#0f172a',
  },
  {
    id: 'obsidian-vinyl',
    labelRu: 'Винил 12"',
    labelEn: 'Vinyl 12"',
    swatch: 'radial-gradient(circle at 38% 35%, #2b313d 0%, #0d1015 62%, #020305 100%)',
    platterBg: 'radial-gradient(circle at 42% 34%, #1b1f27 0%, #0a0c10 64%, #030406 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(255,255,255,0.12)',
    arcA: '#f8fafc',
    arcB: '#f8fafc',
    ringA: '#f8fafc',
    ringB: '#ef4444',
    secondaryA: '#cbd5e1',
    secondaryB: '#fca5a5',
    spindleBg: '#0a0c10',
    spindleInk: '#ffffff',
  },
  {
    id: 'cyber-cyan',
    labelRu: 'Кобальт',
    labelEn: 'Cobalt',
    swatch: 'conic-gradient(from 30deg, #071929, #22d3ee, #0284c7, #071929)',
    platterBg: 'radial-gradient(circle at 38% 30%, #0d2b40 0%, #071420 62%, #030910 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(56,189,248,0.17)',
    arcA: '#22d3ee',
    arcB: '#38bdf8',
    ringA: '#22d3ee',
    ringB: '#38bdf8',
    secondaryA: '#a5f3fc',
    secondaryB: '#7dd3fc',
    spindleBg: '#061522',
    spindleInk: '#ecfeff',
  },
  {
    id: 'acid-lime',
    labelRu: 'Изумруд',
    labelEn: 'Emerald',
    swatch: 'conic-gradient(from 40deg, #092014, #10b981, #84cc16, #092014)',
    platterBg: 'radial-gradient(circle at 40% 30%, #102e1d 0%, #07180f 64%, #030a06 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(52,211,153,0.17)',
    arcA: '#34d399',
    arcB: '#a3e635',
    ringA: '#34d399',
    ringB: '#a3e635',
    secondaryA: '#6ee7b7',
    secondaryB: '#d9f99d',
    spindleBg: '#071910',
    spindleInk: '#ecfdf5',
  },
  {
    id: 'liquid-gold',
    labelRu: 'Золото',
    labelEn: '24K Gold',
    swatch: 'conic-gradient(from 15deg, #69460e, #f2c14e, #fff2bf, #9a6c1b, #f2c14e)',
    platterBg: 'radial-gradient(circle at 38% 32%, #3a2b10 0%, #191207 62%, #0a0803 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(252,226,139,0.18)',
    arcA: '#f2c14e',
    arcB: '#fce28b',
    ringA: '#f2c14e',
    ringB: '#fce28b',
    secondaryA: '#fef08a',
    secondaryB: '#f59e0b',
    spindleBg: '#1b1407',
    spindleInk: '#fef3c7',
  },
  {
    id: 'midnight-violet',
    labelRu: 'Фиолет',
    labelEn: 'Violet',
    swatch: 'conic-gradient(from 40deg, #101326, #7c93ff, #c084fc, #101326)',
    platterBg: 'radial-gradient(circle at 38% 30%, #1d2042 0%, #0e1124 64%, #070812 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(192,132,252,0.18)',
    arcA: '#7c93ff',
    arcB: '#c084fc',
    ringA: '#7c93ff',
    ringB: '#c084fc',
    secondaryA: '#c7d2fe',
    secondaryB: '#e9d5ff',
    spindleBg: '#101326',
    spindleInk: '#eef2ff',
  },
  {
    id: 'crimson-carbon',
    labelRu: 'Карбон',
    labelEn: 'Carbon Red',
    swatch: 'conic-gradient(from 10deg, #17171c, #e11d48, #27272f, #f97316, #17171c)',
    platterBg: 'radial-gradient(circle at 42% 34%, #26141a 0%, #100b0e 65%, #070507 100%)',
    isLightDisc: false,
    grooveStroke: 'rgba(244,63,94,0.18)',
    arcA: '#f43f5e',
    arcB: '#f97316',
    ringA: '#f43f5e',
    ringB: '#f97316',
    secondaryA: '#fda4af',
    secondaryB: '#fdba74',
    spindleBg: '#140b0e',
    spindleInk: '#fff1f2',
  },
];

export const JOG_RING_COLOR_SWATCHES: JogColorSwatch[] = [
  {
    id: 'auto',
    hex: null,
    labelRu: 'Авто',
    labelEn: 'Auto',
    preview: 'conic-gradient(#0066ff, #e11d48, #f2c14e, #22d3ee, #0066ff)',
  },
  {
    id: 'blue',
    hex: '#0066ff',
    labelRu: 'Синий',
    labelEn: 'Blue',
    preview: '#0066ff',
  },
  {
    id: 'red',
    hex: '#e11d48',
    labelRu: 'Красный',
    labelEn: 'Red',
    preview: '#e11d48',
  },
  {
    id: 'cyan',
    hex: '#22d3ee',
    labelRu: 'Циан',
    labelEn: 'Cyan',
    preview: '#22d3ee',
  },
  {
    id: 'emerald',
    hex: '#10b981',
    labelRu: 'Изумруд',
    labelEn: 'Emerald',
    preview: '#10b981',
  },
  {
    id: 'gold',
    hex: '#f2c14e',
    labelRu: 'Золото',
    labelEn: 'Gold',
    preview: '#f2c14e',
  },
  {
    id: 'violet',
    hex: '#a855f7',
    labelRu: 'Фиолет',
    labelEn: 'Violet',
    preview: '#a855f7',
  },
  {
    id: 'white',
    hex: '#ffffff',
    labelRu: 'Белый',
    labelEn: 'White',
    preview: '#ffffff',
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
  {
    id: 'slip-roll',
    label: 'SLIP ¼',
    subRu: 'слип-луп',
    subEn: 'slip roll',
    beats: 0.25,
    slip: true,
  },
  {
    id: 'poly',
    label: 'POLY ¾',
    subRu: '¾ ритм',
    subEn: '¾ groove',
    beats: 0.75,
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

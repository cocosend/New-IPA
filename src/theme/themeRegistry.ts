import hwBrushedTitanium from '../assets/images/hw_brushed_titanium_1796607625742.jpg';
import hwVinylGrooves from '../assets/images/hw_vinyl_grooves_1796607626872.jpg';
import hwKnurledChrome from '../assets/images/hw_knurled_chrome_1796607627635.jpg';
import stageBgDecks from '../assets/images/stage_bg_decks_1796766300135.jpg';
import stageBgGroove from '../assets/images/stage_bg_groove_1796766298541.jpg';
import stageBgSynth from '../assets/images/stage_bg_synth_1796766299606.jpg';
import stageBgCrate from '../assets/images/stage_bg_crate_1796766299556.jpg';

export type ThemeId = 'obsidian' | 'daylight' | 'vinyl' | 'glacier';
export type PageBackdropId = 'CONTROL' | 'BUILDER' | 'SYNTH' | 'DRIVE';

export interface BackdropLightingProfile {
  /** Normalized shader mode weights: [Decks, Groove, Synth, Crate] */
  pageWeights: [number, number, number, number];
  /** Overall ambient stage illumination multiplier */
  ambientGain: number;
  /** Stereo deck/audio accent wash intensity */
  accentWash: number;
  /** Overhead / architectural linear light beam strength */
  beamStrength: number;
  /** Protective dark-mode scrim opacity over architectural backdrop */
  scrimOpacityDark: number;
  /** Protective light-mode scrim opacity over architectural backdrop */
  scrimOpacityLight: number;
}

export interface BackdropConfig {
  id: PageBackdropId;
  url: string;
  label: string;
  lighting: BackdropLightingProfile;
}

export const PAGE_BACKDROPS: Record<PageBackdropId, BackdropConfig> = {
  CONTROL: {
    id: 'CONTROL',
    url: stageBgDecks,
    label: 'Acoustic Console Stage',
    lighting: {
      pageWeights: [1, 0, 0, 0],
      ambientGain: 0.92,
      accentWash: 0.95,
      beamStrength: 0.85,
      scrimOpacityDark: 0.56,
      scrimOpacityLight: 0.84,
    },
  },
  BUILDER: {
    id: 'BUILDER',
    url: stageBgGroove,
    label: 'Matte Concrete Percussion',
    lighting: {
      pageWeights: [0, 1, 0, 0],
      ambientGain: 0.78,
      accentWash: 0.72,
      beamStrength: 0.55,
      scrimOpacityDark: 0.66,
      scrimOpacityLight: 0.86,
    },
  },
  SYNTH: {
    id: 'SYNTH',
    url: stageBgSynth,
    label: 'Smoked-Glass Monolith',
    lighting: {
      pageWeights: [0, 0, 1, 0],
      ambientGain: 0.86,
      accentWash: 0.78,
      beamStrength: 0.96,
      scrimOpacityDark: 0.58,
      scrimOpacityLight: 0.84,
    },
  },
  DRIVE: {
    id: 'DRIVE',
    url: stageBgCrate,
    label: 'Matte Slate Vinyl Room',
    lighting: {
      pageWeights: [0, 0, 0, 1],
      ambientGain: 0.64,
      accentWash: 0.42,
      beamStrength: 0.52,
      scrimOpacityDark: 0.64,
      scrimOpacityLight: 0.87,
    },
  },
};

export const PAGE_BACKDROP_LIST: BackdropConfig[] = [
  PAGE_BACKDROPS.CONTROL,
  PAGE_BACKDROPS.BUILDER,
  PAGE_BACKDROPS.SYNTH,
  PAGE_BACKDROPS.DRIVE,
];

export const HARDWARE_TEXTURES = {
  brushedTitanium: hwBrushedTitanium,
  vinylGrooves: hwVinylGrooves,
  knurledChrome: hwKnurledChrome,
} as const;

export interface ThemeCanvasPalette {
  surfaceBg: string;
  surfaceBorder: string;
  gridLine: string;
  gridBar: string;
  centerAxis: string;
  playhead: string;
  deckA: string;
  deckADim: string;
  deckB: string;
  deckBDim: string;
  neutralBar: string;
  scopeIdle: string;
  scopeActive: string;
  scopeGlow: string;
  xyGrid: string;
  xyTrail: string;
  xyDot: string;
  textPrimary: string;
  textMuted: string;
  phaseGood: string;
  phaseWarn: string;
}

export interface ThemeWebGLPalette {
  bgDeep: [number, number, number];
  bgMid: [number, number, number];
  accentA: [number, number, number];
  accentB: [number, number, number];
  intensity: number;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  subtitle: string;
  isLight: boolean;
  swatchBg: string;
  swatchSurface: string;
  swatchAccentA: string;
  swatchAccentB: string;
  canvas: ThemeCanvasPalette;
  webgl: ThemeWebGLPalette;
}

export const THEMES: Record<ThemeId, ThemeDefinition> = {
  obsidian: {
    id: 'obsidian',
    name: 'Obsidian',
    subtitle: 'Machined Graphite',
    isLight: false,
    swatchBg: '#090a0d',
    swatchSurface: '#14171f',
    swatchAccentA: '#e53945',
    swatchAccentB: '#f2b705',
    canvas: {
      surfaceBg: '#0b0d12',
      surfaceBorder: 'rgba(255, 255, 255, 0.08)',
      gridLine: 'rgba(255, 255, 255, 0.07)',
      gridBar: 'rgba(255, 255, 255, 0.16)',
      centerAxis: 'rgba(255, 255, 255, 0.12)',
      playhead: '#ffffff',
      deckA: '#ef4444',
      deckADim: 'rgba(239, 68, 68, 0.28)',
      deckB: '#f5b700',
      deckBDim: 'rgba(245, 183, 0, 0.28)',
      neutralBar: 'rgba(226, 232, 240, 0.24)',
      scopeIdle: 'rgba(255, 255, 255, 0.24)',
      scopeActive: '#f5b700',
      scopeGlow: 'rgba(245, 183, 0, 0.28)',
      xyGrid: 'rgba(255, 255, 255, 0.09)',
      xyTrail: 'rgba(239, 68, 68, 0.45)',
      xyDot: '#ef4444',
      textPrimary: '#f1f5f9',
      textMuted: '#8a93a6',
      phaseGood: '#34d399',
      phaseWarn: '#f5b700',
    },
    webgl: {
      bgDeep: [0.024, 0.027, 0.038],
      bgMid: [0.062, 0.072, 0.098],
      accentA: [0.92, 0.22, 0.27],
      accentB: [0.96, 0.72, 0.06],
      intensity: 0.78,
    },
  },
  daylight: {
    id: 'daylight',
    name: 'Daylight',
    subtitle: 'Matte Ceramic',
    isLight: true,
    swatchBg: '#f2f4f7',
    swatchSurface: '#ffffff',
    swatchAccentA: '#d92d3a',
    swatchAccentB: '#c98800',
    canvas: {
      surfaceBg: '#edf0f4',
      surfaceBorder: 'rgba(15, 23, 42, 0.1)',
      gridLine: 'rgba(15, 23, 42, 0.08)',
      gridBar: 'rgba(15, 23, 42, 0.18)',
      centerAxis: 'rgba(15, 23, 42, 0.14)',
      playhead: '#0f172a',
      deckA: '#d92d3a',
      deckADim: 'rgba(217, 45, 58, 0.26)',
      deckB: '#c98800',
      deckBDim: 'rgba(201, 136, 0, 0.26)',
      neutralBar: 'rgba(15, 23, 42, 0.2)',
      scopeIdle: 'rgba(15, 23, 42, 0.28)',
      scopeActive: '#d92d3a',
      scopeGlow: 'rgba(217, 45, 58, 0.22)',
      xyGrid: 'rgba(15, 23, 42, 0.1)',
      xyTrail: 'rgba(217, 45, 58, 0.45)',
      xyDot: '#d92d3a',
      textPrimary: '#111827',
      textMuted: '#5b6475',
      phaseGood: '#059669',
      phaseWarn: '#b45309',
    },
    webgl: {
      bgDeep: [0.91, 0.925, 0.945],
      bgMid: [0.97, 0.975, 0.985],
      accentA: [0.85, 0.18, 0.24],
      accentB: [0.82, 0.56, 0.05],
      intensity: 0.36,
    },
  },
  vinyl: {
    id: 'vinyl',
    name: 'Vinyl Amber',
    subtitle: 'Warm Analog',
    isLight: false,
    swatchBg: '#120d0a',
    swatchSurface: '#1f1712',
    swatchAccentA: '#f08c2e',
    swatchAccentB: '#f2c14e',
    canvas: {
      surfaceBg: '#17110d',
      surfaceBorder: 'rgba(246, 212, 166, 0.12)',
      gridLine: 'rgba(246, 212, 166, 0.08)',
      gridBar: 'rgba(246, 212, 166, 0.18)',
      centerAxis: 'rgba(246, 212, 166, 0.13)',
      playhead: '#fff4e0',
      deckA: '#f08c2e',
      deckADim: 'rgba(240, 140, 46, 0.3)',
      deckB: '#f2c14e',
      deckBDim: 'rgba(242, 193, 78, 0.3)',
      neutralBar: 'rgba(246, 212, 166, 0.24)',
      scopeIdle: 'rgba(246, 212, 166, 0.26)',
      scopeActive: '#f2c14e',
      scopeGlow: 'rgba(242, 193, 78, 0.3)',
      xyGrid: 'rgba(246, 212, 166, 0.1)',
      xyTrail: 'rgba(240, 140, 46, 0.48)',
      xyDot: '#f08c2e',
      textPrimary: '#faf0e4',
      textMuted: '#b59d84',
      phaseGood: '#6ee7b7',
      phaseWarn: '#f2c14e',
    },
    webgl: {
      bgDeep: [0.052, 0.035, 0.024],
      bgMid: [0.105, 0.068, 0.044],
      accentA: [0.94, 0.54, 0.18],
      accentB: [0.96, 0.76, 0.3],
      intensity: 0.76,
    },
  },
  glacier: {
    id: 'glacier',
    name: 'Glacier',
    subtitle: 'Arctic Slate',
    isLight: false,
    swatchBg: '#091017',
    swatchSurface: '#121d29',
    swatchAccentA: '#38bdf8',
    swatchAccentB: '#93c5fd',
    canvas: {
      surfaceBg: '#0d1620',
      surfaceBorder: 'rgba(186, 230, 253, 0.12)',
      gridLine: 'rgba(186, 230, 253, 0.08)',
      gridBar: 'rgba(186, 230, 253, 0.18)',
      centerAxis: 'rgba(186, 230, 253, 0.13)',
      playhead: '#f0f9ff',
      deckA: '#38bdf8',
      deckADim: 'rgba(56, 189, 248, 0.28)',
      deckB: '#a5b4fc',
      deckBDim: 'rgba(165, 180, 252, 0.28)',
      neutralBar: 'rgba(186, 230, 253, 0.24)',
      scopeIdle: 'rgba(186, 230, 253, 0.26)',
      scopeActive: '#38bdf8',
      scopeGlow: 'rgba(56, 189, 248, 0.3)',
      xyGrid: 'rgba(186, 230, 253, 0.1)',
      xyTrail: 'rgba(56, 189, 248, 0.48)',
      xyDot: '#38bdf8',
      textPrimary: '#f0f9ff',
      textMuted: '#8ca6be',
      phaseGood: '#34d399',
      phaseWarn: '#38bdf8',
    },
    webgl: {
      bgDeep: [0.026, 0.052, 0.084],
      bgMid: [0.062, 0.108, 0.162],
      accentA: [0.22, 0.74, 0.98],
      accentB: [0.62, 0.72, 0.99],
      intensity: 0.78,
    },
  },
};

export const THEME_LIST: ThemeDefinition[] = [
  THEMES.obsidian,
  THEMES.daylight,
  THEMES.vinyl,
  THEMES.glacier,
];

const THEME_STORAGE_KEY = 'artss_theme_v1';

export function loadSavedTheme(): ThemeId {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'obsidian' || raw === 'daylight' || raw === 'vinyl' || raw === 'glacier') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'obsidian';
}

export function saveTheme(themeId: ThemeId): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, themeId);
  } catch {
    // ignore storage errors
  }
}

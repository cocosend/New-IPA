import hwBrushedTitanium from '../assets/images/hw_brushed_titanium_1796607625742.jpg';
import hwVinylGrooves from '../assets/images/hw_vinyl_grooves_1796607626872.jpg';
import hwKnurledChrome from '../assets/images/hw_knurled_chrome_1796607627635.jpg';
import carbonStageDecks from '../assets/images/carbon_stage_decks_1796780426896.jpg';
import carbonStageGroove from '../assets/images/carbon_stage_groove_1796780426271.jpg';
import carbonStageSynth from '../assets/images/carbon_stage_synth_1796780426805.jpg';
import carbonStageCrate from '../assets/images/carbon_stage_crate_1796780426770.jpg';
import stageBgDecks from '../assets/images/stage_bg_decks_1796766300135.jpg';
import cinemaNeonPulse from '../assets/images/cinema_neon_pulse_1796768938513.jpg';
import cinemaVinylAmber from '../assets/images/cinema_vinyl_amber_1796768939461.jpg';
import cinemaGlassAurora from '../assets/images/cinema_glass_aurora_1796768939770.jpg';

export type ThemeId =
  | 'carbon'
  | 'aurelia'
  | 'obsidian'
  | 'daylight'
  | 'vinyl'
  | 'glacier';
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

export interface CinematicBackdropPreset {
  id: string;
  label: string;
  subtitle: string;
  url: string;
  recommendedTheme: ThemeId;
  accentHex: string;
}

export const PAGE_BACKDROPS: Record<PageBackdropId, BackdropConfig> = {
  CONTROL: {
    id: 'CONTROL',
    url: carbonStageDecks,
    label: 'Stealth Carbon Chamber',
    lighting: {
      pageWeights: [1, 0, 0, 0],
      ambientGain: 0.9,
      accentWash: 0.94,
      beamStrength: 0.82,
      scrimOpacityDark: 0.64,
      scrimOpacityLight: 0.85,
    },
  },
  BUILDER: {
    id: 'BUILDER',
    url: carbonStageGroove,
    label: 'Carbon Basalt Studio',
    lighting: {
      pageWeights: [0, 1, 0, 0],
      ambientGain: 0.82,
      accentWash: 0.74,
      beamStrength: 0.64,
      scrimOpacityDark: 0.68,
      scrimOpacityLight: 0.86,
    },
  },
  SYNTH: {
    id: 'SYNTH',
    url: carbonStageSynth,
    label: 'Monolith Refraction Hall',
    lighting: {
      pageWeights: [0, 0, 1, 0],
      ambientGain: 0.86,
      accentWash: 0.8,
      beamStrength: 0.92,
      scrimOpacityDark: 0.62,
      scrimOpacityLight: 0.84,
    },
  },
  DRIVE: {
    id: 'DRIVE',
    url: carbonStageCrate,
    label: 'Fluted Carbon Gallery',
    lighting: {
      pageWeights: [0, 0, 0, 1],
      ambientGain: 0.7,
      accentWash: 0.44,
      beamStrength: 0.54,
      scrimOpacityDark: 0.68,
      scrimOpacityLight: 0.88,
    },
  },
};

export const PAGE_BACKDROP_LIST: BackdropConfig[] = [
  PAGE_BACKDROPS.CONTROL,
  PAGE_BACKDROPS.BUILDER,
  PAGE_BACKDROPS.SYNTH,
  PAGE_BACKDROPS.DRIVE,
];

export const CINEMATIC_BACKDROPS: CinematicBackdropPreset[] = [
  {
    id: 'auto',
    label: 'Adaptive Carbon',
    subtitle: 'Architectural carbon room per page',
    url: carbonStageDecks,
    recommendedTheme: 'carbon',
    accentHex: '#c6ff00',
  },
  {
    id: 'carbon-decks',
    label: 'Carbon Chamber',
    subtitle: 'Pitch-black ribbed monolith · white slit',
    url: carbonStageDecks,
    recommendedTheme: 'carbon',
    accentHex: '#c6ff00',
  },
  {
    id: 'carbon-groove',
    label: 'Basalt Seam',
    subtitle: 'Architectural matte black · floor beam',
    url: carbonStageGroove,
    recommendedTheme: 'carbon',
    accentHex: '#f8fafc',
  },
  {
    id: 'carbon-synth',
    label: 'Lime Refraction',
    subtitle: 'Smoked monolith · hairline diagonal ray',
    url: carbonStageSynth,
    recommendedTheme: 'carbon',
    accentHex: '#c6ff00',
  },
  {
    id: 'carbon-crate',
    label: 'Fluted Gallery',
    subtitle: 'Honed black slate · vertical shadow flutes',
    url: carbonStageCrate,
    recommendedTheme: 'carbon',
    accentHex: '#f8fafc',
  },
  {
    id: 'cinema-neon-pulse',
    label: 'Neon Pulse',
    subtitle: 'Obsidian room · crimson/cyan slit',
    url: cinemaNeonPulse,
    recommendedTheme: 'obsidian',
    accentHex: '#38bdf8',
  },
  {
    id: 'cinema-vinyl-amber',
    label: 'Walnut Vinyl',
    subtitle: 'Smoked slats · warm golden wash',
    url: cinemaVinylAmber,
    recommendedTheme: 'vinyl',
    accentHex: '#f08c2e',
  },
  {
    id: 'cinema-glass-aurora',
    label: 'Glass Aurora',
    subtitle: 'Frosted monolith · ice caustics',
    url: cinemaGlassAurora,
    recommendedTheme: 'glacier',
    accentHex: '#60a5fa',
  },
  {
    id: 'stage-decks',
    label: 'Aurelia Stage',
    subtitle: 'Classic brushed acoustic chamber',
    url: stageBgDecks,
    recommendedTheme: 'aurelia',
    accentHex: '#e5b84b',
  },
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
  carbon: {
    id: 'carbon',
    name: 'Stealth Carbon',
    subtitle: 'OLED Black · Lime & Cyan',
    isLight: false,
    swatchBg: '#000000',
    swatchSurface: '#070809',
    swatchAccentA: '#c6ff00',
    swatchAccentB: '#00e5ff',
    canvas: {
      surfaceBg: '#020304',
      surfaceBorder: 'rgba(255, 255, 255, 0.14)',
      gridLine: 'rgba(255, 255, 255, 0.06)',
      gridBar: 'rgba(198, 255, 0, 0.24)',
      centerAxis: 'rgba(255, 255, 255, 0.14)',
      playhead: '#ffffff',
      deckA: '#c6ff00',
      deckADim: 'rgba(198, 255, 0, 0.28)',
      deckB: '#00e5ff',
      deckBDim: 'rgba(0, 229, 255, 0.28)',
      neutralBar: 'rgba(255, 255, 255, 0.2)',
      scopeIdle: 'rgba(255, 255, 255, 0.2)',
      scopeActive: '#c6ff00',
      scopeGlow: 'rgba(198, 255, 0, 0.36)',
      xyGrid: 'rgba(255, 255, 255, 0.1)',
      xyTrail: 'rgba(198, 255, 0, 0.5)',
      xyDot: '#c6ff00',
      textPrimary: '#f8fafc',
      textMuted: '#7c828c',
      phaseGood: '#c6ff00',
      phaseWarn: '#00e5ff',
    },
    webgl: {
      bgDeep: [0.0, 0.0, 0.0],
      bgMid: [0.024, 0.028, 0.036],
      accentA: [0.776, 1.0, 0.0],
      accentB: [0.0, 0.898, 1.0],
      intensity: 0.74,
    },
  },
  aurelia: {
    id: 'aurelia',
    name: 'Aurelia',
    subtitle: 'Obsidian & Gold',
    isLight: false,
    swatchBg: '#070709',
    swatchSurface: '#111216',
    swatchAccentA: '#e5b84b',
    swatchAccentB: '#93c5fd',
    canvas: {
      surfaceBg: '#08090c',
      surfaceBorder: 'rgba(229, 184, 75, 0.14)',
      gridLine: 'rgba(255, 255, 255, 0.06)',
      gridBar: 'rgba(229, 184, 75, 0.2)',
      centerAxis: 'rgba(255, 255, 255, 0.12)',
      playhead: '#fffdf7',
      deckA: '#e5b84b',
      deckADim: 'rgba(229, 184, 75, 0.28)',
      deckB: '#93c5fd',
      deckBDim: 'rgba(147, 197, 253, 0.28)',
      neutralBar: 'rgba(226, 232, 240, 0.22)',
      scopeIdle: 'rgba(229, 184, 75, 0.22)',
      scopeActive: '#e5b84b',
      scopeGlow: 'rgba(229, 184, 75, 0.34)',
      xyGrid: 'rgba(229, 184, 75, 0.1)',
      xyTrail: 'rgba(229, 184, 75, 0.45)',
      xyDot: '#e5b84b',
      textPrimary: '#f8fafc',
      textMuted: '#8b909e',
      phaseGood: '#34d399',
      phaseWarn: '#e5b84b',
    },
    webgl: {
      bgDeep: [0.018, 0.019, 0.026],
      bgMid: [0.052, 0.048, 0.058],
      accentA: [0.90, 0.72, 0.29],
      accentB: [0.58, 0.77, 0.99],
      intensity: 0.76,
    },
  },
  obsidian: {
    id: 'obsidian',
    name: 'Visual DNA Graphite',
    subtitle: 'Graphite #111214 · Cyan #4ED8EB & Orange #FF865C',
    isLight: false,
    swatchBg: '#111214',
    swatchSurface: '#181A1D',
    swatchAccentA: '#4ED8EB',
    swatchAccentB: '#FF865C',
    canvas: {
      surfaceBg: '#111214',
      surfaceBorder: 'rgba(255, 255, 255, 0.08)',
      gridLine: 'rgba(255, 255, 255, 0.06)',
      gridBar: 'rgba(255, 255, 255, 0.14)',
      centerAxis: 'rgba(255, 255, 255, 0.14)',
      playhead: '#ffffff',
      deckA: '#4ED8EB',
      deckADim: 'rgba(78, 216, 235, 0.28)',
      deckB: '#FF865C',
      deckBDim: 'rgba(255, 134, 92, 0.28)',
      neutralBar: 'rgba(226, 232, 240, 0.22)',
      scopeIdle: 'rgba(255, 255, 255, 0.22)',
      scopeActive: '#4ED8EB',
      scopeGlow: 'rgba(78, 216, 235, 0.32)',
      xyGrid: 'rgba(255, 255, 255, 0.09)',
      xyTrail: 'rgba(78, 216, 235, 0.48)',
      xyDot: '#4ED8EB',
      textPrimary: '#f4f6fa',
      textMuted: '#8a93a6',
      phaseGood: '#4ED8EB',
      phaseWarn: '#FF865C',
    },
    webgl: {
      bgDeep: [0.067, 0.071, 0.078],
      bgMid: [0.094, 0.102, 0.114],
      accentA: [0.306, 0.847, 0.922],
      accentB: [1.0, 0.525, 0.361],
      intensity: 0.72,
    },
  },
  daylight: {
    id: 'daylight',
    name: 'Daylight Minimal',
    subtitle: 'Ceramic Light · Cyan & Coral',
    isLight: true,
    swatchBg: '#f3f5f8',
    swatchSurface: '#ffffff',
    swatchAccentA: '#0891b2',
    swatchAccentB: '#ea580c',
    canvas: {
      surfaceBg: '#eef1f6',
      surfaceBorder: 'rgba(15, 23, 42, 0.12)',
      gridLine: 'rgba(15, 23, 42, 0.08)',
      gridBar: 'rgba(15, 23, 42, 0.18)',
      centerAxis: 'rgba(15, 23, 42, 0.14)',
      playhead: '#0f172a',
      deckA: '#0891b2',
      deckADim: 'rgba(8, 145, 178, 0.24)',
      deckB: '#ea580c',
      deckBDim: 'rgba(234, 88, 12, 0.24)',
      neutralBar: 'rgba(15, 23, 42, 0.18)',
      scopeIdle: 'rgba(15, 23, 42, 0.26)',
      scopeActive: '#0891b2',
      scopeGlow: 'rgba(8, 145, 178, 0.2)',
      xyGrid: 'rgba(15, 23, 42, 0.1)',
      xyTrail: 'rgba(8, 145, 178, 0.45)',
      xyDot: '#0891b2',
      textPrimary: '#121721',
      textMuted: '#566173',
      phaseGood: '#0891b2',
      phaseWarn: '#ea580c',
    },
    webgl: {
      bgDeep: [0.94, 0.95, 0.968],
      bgMid: [0.975, 0.98, 0.988],
      accentA: [0.031, 0.569, 0.698],
      accentB: [0.918, 0.345, 0.047],
      intensity: 0.28,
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
  THEMES.carbon,
  THEMES.aurelia,
  THEMES.vinyl,
  THEMES.glacier,
];

const THEME_STORAGE_KEY = 'spectral_cockpit_visual_dna_v4';

export function loadSavedTheme(): ThemeId {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (
      raw === 'carbon' ||
      raw === 'aurelia' ||
      raw === 'obsidian' ||
      raw === 'daylight' ||
      raw === 'vinyl' ||
      raw === 'glacier'
    ) {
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


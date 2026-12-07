import bgObsidian from '../assets/images/theme_bg_obsidian_1796605965456.jpg';
import bgDaylight from '../assets/images/theme_bg_daylight_1796605966213.jpg';
import bgVinyl from '../assets/images/theme_bg_vinyl_amber_1796605969718.jpg';
import bgGlacier from '../assets/images/theme_bg_glacier_1796605969256.jpg';
import artMidnight from '../assets/images/deck_art_midnight_1796605968791.jpg';
import artSolaris from '../assets/images/deck_art_solaris_1796605969043.jpg';
import hwBrushedTitanium from '../assets/images/hw_brushed_titanium_1796607625742.jpg';
import hwVinylGrooves from '../assets/images/hw_vinyl_grooves_1796607626872.jpg';
import hwKnurledChrome from '../assets/images/hw_knurled_chrome_1796607627635.jpg';
import pageBgDecks from '../assets/images/page_bg_decks_1796610279864.jpg';
import pageBgGroove from '../assets/images/page_bg_groove_1796610281479.jpg';
import pageBgSynth from '../assets/images/page_bg_synth_1796610281355.jpg';
import pageBgCrate from '../assets/images/page_bg_crate_1796610282311.jpg';

export type ThemeId = 'obsidian' | 'daylight' | 'vinyl' | 'glacier';
export type PageBackdropId = 'CONTROL' | 'BUILDER' | 'SYNTH' | 'DRIVE';

export const PAGE_BACKDROPS: Record<PageBackdropId, { url: string; label: string }> = {
  CONTROL: { url: pageBgDecks, label: 'Decks Studio' },
  BUILDER: { url: pageBgGroove, label: 'Groove Room' },
  SYNTH: { url: pageBgSynth, label: 'Synth Monolith' },
  DRIVE: { url: pageBgCrate, label: 'Crate Gallery' },
};

export const PAGE_BACKDROP_LIST: { id: PageBackdropId; url: string }[] = [
  { id: 'CONTROL', url: pageBgDecks },
  { id: 'BUILDER', url: pageBgGroove },
  { id: 'SYNTH', url: pageBgSynth },
  { id: 'DRIVE', url: pageBgCrate },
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
  backdropUrl: string;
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
    subtitle: 'Studio Dark',
    isLight: false,
    backdropUrl: bgObsidian,
    swatchBg: '#090a0d',
    swatchSurface: '#14171f',
    swatchAccentA: '#e53945',
    swatchAccentB: '#f2b705',
    canvas: {
      surfaceBg: '#0c0e13',
      surfaceBorder: 'rgba(255, 255, 255, 0.08)',
      gridLine: 'rgba(255, 255, 255, 0.07)',
      gridBar: 'rgba(255, 255, 255, 0.16)',
      centerAxis: 'rgba(255, 255, 255, 0.11)',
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
      bgDeep: [0.025, 0.028, 0.04],
      bgMid: [0.065, 0.075, 0.105],
      accentA: [0.92, 0.22, 0.27],
      accentB: [0.96, 0.72, 0.06],
      intensity: 0.92,
    },
  },
  daylight: {
    id: 'daylight',
    name: 'Daylight',
    subtitle: 'Clean Ceramic',
    isLight: true,
    backdropUrl: bgDaylight,
    swatchBg: '#f4f5f7',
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
      intensity: 0.42,
    },
  },
  vinyl: {
    id: 'vinyl',
    name: 'Vinyl Amber',
    subtitle: 'Warm Analog',
    isLight: false,
    backdropUrl: bgVinyl,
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
      bgDeep: [0.055, 0.036, 0.025],
      bgMid: [0.11, 0.072, 0.045],
      accentA: [0.94, 0.54, 0.18],
      accentB: [0.96, 0.76, 0.3],
      intensity: 0.9,
    },
  },
  glacier: {
    id: 'glacier',
    name: 'Glacier',
    subtitle: 'Arctic Glass',
    isLight: false,
    backdropUrl: bgGlacier,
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
      bgDeep: [0.028, 0.055, 0.088],
      bgMid: [0.065, 0.115, 0.17],
      accentA: [0.22, 0.74, 0.98],
      accentB: [0.62, 0.72, 0.99],
      intensity: 0.94,
    },
  },
};

export const THEME_LIST: ThemeDefinition[] = [
  THEMES.obsidian,
  THEMES.daylight,
  THEMES.vinyl,
  THEMES.glacier,
];

export const DECK_ARTWORKS = {
  A: {
    src: artMidnight,
    alt: 'Deck A Midnight vinyl cover art',
  },
  B: {
    src: artSolaris,
    alt: 'Deck B Solaris vinyl cover art',
  },
} as const;

export const PRESET_ARTWORKS: Record<string, { src: string; alt: string; pos?: string }> = {
  'analog-lead': { src: artSolaris, alt: 'Analog Lead artwork', pos: '50% 40%' },
  'reese-bass': { src: artMidnight, alt: 'Reese Bass artwork', pos: '50% 50%' },
  'acid-303': { src: bgVinyl, alt: 'Acid 303 artwork', pos: '45% 50%' },
  'deep-chord': { src: bgGlacier, alt: 'Deep Chord artwork', pos: '50% 50%' },
  'glass-pluck': { src: bgDaylight, alt: 'Glass Pluck artwork', pos: '55% 45%' },
  'sub-808': { src: bgObsidian, alt: 'Sub 808 artwork', pos: '50% 50%' },
};

const CRATE_THUMB_POOL = [artMidnight, artSolaris, bgVinyl, bgGlacier, bgObsidian, bgDaylight];

export function getTrackArtworkUrl(seed: string, fallbackIndex = 0): string {
  let hash = fallbackIndex;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return CRATE_THUMB_POOL[Math.abs(hash) % CRATE_THUMB_POOL.length];
}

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

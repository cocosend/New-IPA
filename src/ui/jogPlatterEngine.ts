import { performanceGuard } from '../core/PerformanceGuard';
import { DeckId, DeckRuntimeState, SpectralWaveformData } from '../types';
import {
  createOffscreenSurface,
  writeThreeBandRgb,
  type Offscreen2DContext,
  type OffscreenSurface,
} from './OffscreenWaveformCache';

export type HardwareSkinId =
  | 'carbon-dark'
  | 'spectral-dark'
  | 'slate-ash'
  | 'titanium-dark'
  | 'arctic-cobalt'
  | 'crimson-ruby'
  | 'acid-emerald'
  | 'pure-white'
  | 'snow-mono'
  | 'titanium-silver';

export type JogCoverStyle =
  | 'prism'
  | 'radar'
  | 'swiss'
  | 'chrono'
  | 'synthwave'
  | 'sunset'
  | 'vortex'
  | 'mandala'
  | 'nebula'
  | 'crystal';

export interface HardwareSkinSpec {
  id: HardwareSkinId;
  name: string;
  shortName: string;
  badge: string;
  coverStyle: JogCoverStyle;
  isDark: boolean;
  swatchBg: string;
  swatchAccentA: string;
  swatchAccentB: string;
  coverArtA: [string, string, string];
  coverArtB: [string, string, string];
  deckAColor: string;
  deckBColor: string;
  mixAutoColor: string;
  vinylOuter: string;
  vinylInner: string;
  grooveColor: string;
  bezelOuter: string;
  bezelInner: string;
  strobeDot: string;
  labelBg: string;
  labelRing: string;
  spindleColor: string;
  markerColor: string;
  ringTrackColor: string;
  ringTickColor: string;
}

/**
 * Curated 10-theme studio palette:
 * - 70% Dark / Graphite / Slate (7 distinct dark themes, zero repetitive shades)
 * - 30% Pure Snow-White #FFFFFF (3 crisp gallery-white themes)
 */
export const HARDWARE_SKINS: HardwareSkinSpec[] = [
  // ---- 70% DARK / GRAPHITE / SLATE (7 themes) ----
  {
    id: 'carbon-dark',
    name: 'Obsidian Pure',
    shortName: 'OBSIDIAN',
    badge: 'DARK',
    coverStyle: 'radar',
    isDark: true,
    swatchBg: '#0A0A0C',
    swatchAccentA: '#0A84FF',
    swatchAccentB: '#FF6B00',
    coverArtA: ['#081C33', '#0A84FF', '#60A5FA'],
    coverArtB: ['#2E1405', '#FF6B00', '#FB923C'],
    deckAColor: '#0A84FF',
    deckBColor: '#FF6B00',
    mixAutoColor: '#38BDF8',
    vinylOuter: '#151820',
    vinylInner: '#07090D',
    grooveColor: 'rgba(255,255,255,0.065)',
    bezelOuter: '#2A303C',
    bezelInner: '#12151C',
    strobeDot: 'rgba(255,255,255,0.26)',
    labelBg: '#0F1218',
    labelRing: '#2B3242',
    spindleColor: '#CBD5E1',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(255, 255, 255, 0.08)',
    ringTickColor: 'rgba(255, 255, 255, 0.2)',
  },
  {
    id: 'spectral-dark',
    name: 'Graphite Studio',
    shortName: 'GRAPHITE',
    badge: 'GREY',
    coverStyle: 'prism',
    isDark: true,
    swatchBg: '#14161A',
    swatchAccentA: '#48E5FA',
    swatchAccentB: '#FF7A2F',
    coverArtA: ['#0B2433', '#48E5FA', '#7C5CFF'],
    coverArtB: ['#33160A', '#FF7A2F', '#FFB84D'],
    deckAColor: '#48E5FA',
    deckBColor: '#FF7A2F',
    mixAutoColor: '#A78BFA',
    vinylOuter: '#1A1D24',
    vinylInner: '#0A0B0F',
    grooveColor: 'rgba(255,255,255,0.06)',
    bezelOuter: '#2D323C',
    bezelInner: '#13161B',
    strobeDot: 'rgba(255,255,255,0.22)',
    labelBg: '#101217',
    labelRing: '#2B313D',
    spindleColor: '#D6DCE6',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(255, 255, 255, 0.065)',
    ringTickColor: 'rgba(255, 255, 255, 0.16)',
  },
  {
    id: 'slate-ash',
    name: 'Slate Ash',
    shortName: 'SLATE',
    badge: 'GREY',
    coverStyle: 'crystal',
    isDark: true,
    swatchBg: '#1E2128',
    swatchAccentA: '#7CC4FA',
    swatchAccentB: '#F59E6C',
    coverArtA: ['#162436', '#7CC4FA', '#C4D7F2'],
    coverArtB: ['#2E1C14', '#F59E6C', '#FBD38D'],
    deckAColor: '#7CC4FA',
    deckBColor: '#F59E6C',
    mixAutoColor: '#93C5FD',
    vinylOuter: '#252932',
    vinylInner: '#13161B',
    grooveColor: 'rgba(255,255,255,0.075)',
    bezelOuter: '#3B414F',
    bezelInner: '#1C2027',
    strobeDot: 'rgba(255,255,255,0.28)',
    labelBg: '#191C22',
    labelRing: '#3A404D',
    spindleColor: '#E2E8F0',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(255, 255, 255, 0.09)',
    ringTickColor: 'rgba(255, 255, 255, 0.22)',
  },
  {
    id: 'titanium-dark',
    name: 'Basalt Stone',
    shortName: 'BASALT',
    badge: 'STONE',
    coverStyle: 'sunset',
    isDark: true,
    swatchBg: '#181715',
    swatchAccentA: '#E5B869',
    swatchAccentB: '#D97757',
    coverArtA: ['#2B2418', '#E5B869', '#F3D79B'],
    coverArtB: ['#2E1812', '#D97757', '#F2A388'],
    deckAColor: '#E5B869',
    deckBColor: '#D97757',
    mixAutoColor: '#F2C97D',
    vinylOuter: '#22201D',
    vinylInner: '#100F0D',
    grooveColor: 'rgba(243,215,155,0.07)',
    bezelOuter: '#3A3630',
    bezelInner: '#1B1917',
    strobeDot: 'rgba(243,215,155,0.26)',
    labelBg: '#171513',
    labelRing: '#3E3932',
    spindleColor: '#E7E2D8',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(229, 184, 105, 0.1)',
    ringTickColor: 'rgba(229, 184, 105, 0.22)',
  },
  {
    id: 'arctic-cobalt',
    name: 'Midnight Steel',
    shortName: 'STEEL',
    badge: 'DARK',
    coverStyle: 'crystal',
    isDark: true,
    swatchBg: '#0C121C',
    swatchAccentA: '#3B9BFF',
    swatchAccentB: '#2EEFD5',
    coverArtA: ['#0B2354', '#3B9BFF', '#BAE6FD'],
    coverArtB: ['#07333C', '#2EEFD5', '#818CF8'],
    deckAColor: '#3B9BFF',
    deckBColor: '#2EEFD5',
    mixAutoColor: '#818CF8',
    vinylOuter: '#121E32',
    vinylInner: '#070D18',
    grooveColor: 'rgba(186,230,253,0.08)',
    bezelOuter: '#223659',
    bezelInner: '#0C1526',
    strobeDot: 'rgba(186,230,253,0.3)',
    labelBg: '#0A1322',
    labelRing: '#294575',
    spindleColor: '#E0F2FE',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(59, 155, 255, 0.11)',
    ringTickColor: 'rgba(46, 239, 213, 0.24)',
  },
  {
    id: 'crimson-ruby',
    name: 'Noir Crimson',
    shortName: 'NOIR',
    badge: 'CLUB',
    coverStyle: 'mandala',
    isDark: true,
    swatchBg: '#120B0D',
    swatchAccentA: '#F43F5E',
    swatchAccentB: '#FB923C',
    coverArtA: ['#330A14', '#F43F5E', '#FDA4AF'],
    coverArtB: ['#2E1408', '#FB923C', '#FCD34D'],
    deckAColor: '#F43F5E',
    deckBColor: '#FB923C',
    mixAutoColor: '#FB7185',
    vinylOuter: '#1F1014',
    vinylInner: '#0C0608',
    grooveColor: 'rgba(253,164,175,0.075)',
    bezelOuter: '#3B1C24',
    bezelInner: '#170B0E',
    strobeDot: 'rgba(253,164,175,0.28)',
    labelBg: '#13090C',
    labelRing: '#542230',
    spindleColor: '#FECDD3',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(244, 63, 94, 0.11)',
    ringTickColor: 'rgba(251, 146, 60, 0.24)',
  },
  {
    id: 'acid-emerald',
    name: 'Forest Slate',
    shortName: 'FOREST',
    badge: 'DARK',
    coverStyle: 'vortex',
    isDark: true,
    swatchBg: '#0B120F',
    swatchAccentA: '#34D399',
    swatchAccentB: '#38BDF8',
    coverArtA: ['#0A291C', '#34D399', '#A7F3D0'],
    coverArtB: ['#0A2333', '#38BDF8', '#7DD3FC'],
    deckAColor: '#34D399',
    deckBColor: '#38BDF8',
    mixAutoColor: '#6EE7B7',
    vinylOuter: '#12211A',
    vinylInner: '#070E0B',
    grooveColor: 'rgba(167,243,208,0.075)',
    bezelOuter: '#1F3A2D',
    bezelInner: '#0C1813',
    strobeDot: 'rgba(167,243,208,0.28)',
    labelBg: '#0A130F',
    labelRing: '#224A38',
    spindleColor: '#D1FAE5',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(52, 211, 153, 0.1)',
    ringTickColor: 'rgba(56, 189, 248, 0.24)',
  },
  // ---- 30% PURE SNOW-WHITE #FFFFFF (3 themes) ----
  {
    id: 'pure-white',
    name: 'Snow Studio',
    shortName: 'SNOW',
    badge: 'WHITE',
    coverStyle: 'swiss',
    isDark: false,
    swatchBg: '#FFFFFF',
    swatchAccentA: '#007AFF',
    swatchAccentB: '#FF6B00',
    coverArtA: ['#E0F2FE', '#007AFF', '#38BDF8'],
    coverArtB: ['#FFEDD5', '#FF6B00', '#FB923C'],
    deckAColor: '#007AFF',
    deckBColor: '#FF6B00',
    mixAutoColor: '#007AFF',
    vinylOuter: '#181B22',
    vinylInner: '#0B0D12',
    grooveColor: 'rgba(255,255,255,0.085)',
    bezelOuter: '#EAEFF5',
    bezelInner: '#CFD7E3',
    strobeDot: 'rgba(15,23,42,0.22)',
    labelBg: '#FFFFFF',
    labelRing: '#DCE3EE',
    spindleColor: '#94A3B8',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(15, 23, 42, 0.08)',
    ringTickColor: 'rgba(15, 23, 42, 0.16)',
  },
  {
    id: 'snow-mono',
    name: 'Snow Mono',
    shortName: 'MONO',
    badge: 'WHITE',
    coverStyle: 'swiss',
    isDark: false,
    swatchBg: '#FFFFFF',
    swatchAccentA: '#111318',
    swatchAccentB: '#525866',
    coverArtA: ['#F4F5F7', '#111318', '#525866'],
    coverArtB: ['#EAECEF', '#2B303A', '#8B92A0'],
    deckAColor: '#111318',
    deckBColor: '#4B5563',
    mixAutoColor: '#111318',
    vinylOuter: '#16181D',
    vinylInner: '#090A0D',
    grooveColor: 'rgba(255,255,255,0.08)',
    bezelOuter: '#F2F4F7',
    bezelInner: '#D8DDE6',
    strobeDot: 'rgba(17,19,24,0.24)',
    labelBg: '#FFFFFF',
    labelRing: '#E2E6EC',
    spindleColor: '#6B7280',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(17, 19, 24, 0.08)',
    ringTickColor: 'rgba(17, 19, 24, 0.18)',
  },
  {
    id: 'titanium-silver',
    name: 'Snow Arctic',
    shortName: 'ARCTIC',
    badge: 'WHITE',
    coverStyle: 'chrono',
    isDark: false,
    swatchBg: '#FFFFFF',
    swatchAccentA: '#2563EB',
    swatchAccentB: '#7C3AED',
    coverArtA: ['#EFF6FF', '#2563EB', '#60A5FA'],
    coverArtB: ['#F5F3FF', '#7C3AED', '#A78BFA'],
    deckAColor: '#2563EB',
    deckBColor: '#7C3AED',
    mixAutoColor: '#4F46E5',
    vinylOuter: '#1D222B',
    vinylInner: '#0E1117',
    grooveColor: 'rgba(255,255,255,0.085)',
    bezelOuter: '#EDF2F7',
    bezelInner: '#CBD5E1',
    strobeDot: 'rgba(15,23,42,0.24)',
    labelBg: '#FFFFFF',
    labelRing: '#DCE4F0',
    spindleColor: '#64748B',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(37, 99, 235, 0.1)',
    ringTickColor: 'rgba(124, 58, 237, 0.2)',
  },
];

const SKIN_STORAGE_KEY = 'artss_studio_skin_v7';

export function loadSavedSkin(): HardwareSkinId {
  try {
    const raw = localStorage.getItem(SKIN_STORAGE_KEY) as HardwareSkinId | null;
    if (raw && HARDWARE_SKINS.some((s) => s.id === raw)) return raw;
  } catch {
    // ignore
  }
  return 'pure-white';
}

export function saveSkin(id: HardwareSkinId): void {
  try {
    localStorage.setItem(SKIN_STORAGE_KEY, id);
  } catch {
    // ignore
  }
}

export function getSkinSpec(id: HardwareSkinId): HardwareSkinSpec {
  return HARDWARE_SKINS.find((s) => s.id === id) ?? HARDWARE_SKINS[0];
}

/**
 * Generates bespoke high-craft procedural SVG picture-disc vinyl cover art
 * tailored to each skin and deck (Deck A = Side A colorway, Deck B = Side B colorway).
 * Rendered inside the spinning vinyl platter between radius 60 and 129.
 */
function buildPlatterCoverArtSvg(
  deckId: DeckId,
  skin: HardwareSkinSpec,
  uid: string
): { defs: string; layer: string } {
  const [cDeep, cPrimary, cSecondary] = deckId === 'A' ? skin.coverArtA : skin.coverArtB;
  const rotBias = deckId === 'A' ? 0 : 35;

  switch (skin.coverStyle) {
    case 'synthwave': {
      const stripes: string[] = [];
      for (let i = 0; i < 7; i++) {
        const y = 78 + i * 11;
        const h = Math.max(1.5, 6.2 - i * 0.65);
        stripes.push(
          `<rect x="44" y="${y}" width="212" height="${h.toFixed(1)}" fill="${cDeep}" opacity="${(0.65 - i * 0.05).toFixed(2)}"/>`
        );
      }
      const gridRays: string[] = [];
      for (let i = 0; i < 16; i++) {
        const a = ((i * 22.5 + rotBias) * Math.PI) / 180;
        const x2 = 150 + Math.cos(a) * 129;
        const y2 = 150 + Math.sin(a) * 129;
        gridRays.push(
          `<line x1="150" y1="150" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${
            i % 2 === 0 ? cPrimary : cSecondary
          }" stroke-opacity="${i % 4 === 0 ? 0.42 : 0.18}" stroke-width="${i % 4 === 0 ? 1.4 : 0.8}"/>`
        );
      }
      return {
        defs: `
          <linearGradient id="${uid}_art_grad" x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" stop-color="${cPrimary}" stop-opacity="0.72"/>
            <stop offset="48%" stop-color="${cSecondary}" stop-opacity="0.62"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0.96"/>
          </linearGradient>
          <radialGradient id="${uid}_art_sun" cx="50%" cy="38%" r="48%">
            <stop offset="0%" stop-color="${cSecondary}" stop-opacity="0.92"/>
            <stop offset="52%" stop-color="${cPrimary}" stop-opacity="0.58"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_grad)"/>
          <circle cx="150" cy="128" r="76" fill="url(#${uid}_art_sun)"/>
          ${stripes.join('')}
          ${gridRays.join('')}
          <circle cx="150" cy="150" r="102" fill="none" stroke="${cPrimary}" stroke-opacity="0.52" stroke-width="1.6" stroke-dasharray="28 10 8 10"/>
          <circle cx="150" cy="150" r="81" fill="none" stroke="${cSecondary}" stroke-opacity="0.68" stroke-width="2" stroke-dasharray="48 16"/>
          <polygon points="150,28 242,196 58,196" fill="none" stroke="${cPrimary}" stroke-opacity="0.45" stroke-width="1.6"/>
        `,
      };
    }

    case 'sunset': {
      const waves: string[] = [];
      for (let i = 0; i < 6; i++) {
        const y = 166 + i * 16;
        waves.push(
          `<path d="M18,${y} Q84,${y - 16} 150,${y} T282,${y}" fill="none" stroke="${
            i % 2 === 0 ? cSecondary : cPrimary
          }" stroke-opacity="${(0.72 - i * 0.08).toFixed(2)}" stroke-width="${(3.4 - i * 0.35).toFixed(1)}"/>`
        );
      }
      const sunCuts: string[] = [];
      for (let i = 0; i < 6; i++) {
        const y = 66 + i * 12;
        sunCuts.push(
          `<rect x="50" y="${y}" width="200" height="${(1.8 + i * 0.9).toFixed(1)}" fill="${cDeep}" opacity="0.58"/>`
        );
      }
      return {
        defs: `
          <linearGradient id="${uid}_art_sky" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${cSecondary}" stop-opacity="0.88"/>
            <stop offset="46%" stop-color="${cPrimary}" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0.96"/>
          </linearGradient>
          <radialGradient id="${uid}_art_orb" cx="50%" cy="34%" r="44%">
            <stop offset="0%" stop-color="#FFF5C0" stop-opacity="0.95"/>
            <stop offset="45%" stop-color="${cSecondary}" stop-opacity="0.85"/>
            <stop offset="100%" stop-color="${cPrimary}" stop-opacity="0"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_sky)"/>
          <circle cx="150" cy="112" r="78" fill="url(#${uid}_art_orb)"/>
          ${sunCuts.join('')}
          ${waves.join('')}
          <circle cx="150" cy="150" r="112" fill="none" stroke="${cSecondary}" stroke-opacity="0.55" stroke-width="2.2" stroke-dasharray="70 18 18 18"/>
          <circle cx="150" cy="150" r="86" fill="none" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="1.2"/>
        `,
      };
    }

    case 'vortex': {
      const blades: string[] = [];
      for (let i = 0; i < 12; i++) {
        const a1 = ((i * 30 + rotBias) * Math.PI) / 180;
        const a2 = a1 + 0.42;
        const a3 = a1 + 0.95;
        const x1 = 150 + Math.cos(a1) * 60;
        const y1 = 150 + Math.sin(a1) * 60;
        const cx = 150 + Math.cos(a2) * 102;
        const cy = 150 + Math.sin(a2) * 102;
        const x2 = 150 + Math.cos(a3) * 129;
        const y2 = 150 + Math.sin(a3) * 129;
        blades.push(
          `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(
            1
          )},${y2.toFixed(1)}" fill="none" stroke="${i % 2 === 0 ? cPrimary : cSecondary}" stroke-opacity="${
            i % 2 === 0 ? 0.72 : 0.44
          }" stroke-width="${i % 2 === 0 ? 4.4 : 2.2}" stroke-linecap="round"/>`
        );
      }
      return {
        defs: `
          <radialGradient id="${uid}_art_acid" cx="50%" cy="50%" r="54%">
            <stop offset="28%" stop-color="${cPrimary}" stop-opacity="0.48"/>
            <stop offset="68%" stop-color="${cDeep}" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="${cSecondary}" stop-opacity="0.34"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_acid)"/>
          ${blades.join('')}
          <circle cx="150" cy="150" r="108" fill="none" stroke="${cPrimary}" stroke-opacity="0.58" stroke-width="1.8" stroke-dasharray="14 8"/>
          <circle cx="150" cy="150" r="78" fill="none" stroke="${cSecondary}" stroke-opacity="0.65" stroke-width="2.2" stroke-dasharray="36 12"/>
        `,
      };
    }

    case 'mandala': {
      const petals: string[] = [];
      for (let i = 0; i < 12; i++) {
        const deg = i * 30 + rotBias;
        const isPrimary = i % 2 === 0;
        petals.push(
          `<g transform="rotate(${deg} 150 150)">
            <polygon points="150,24 166,86 150,104 134,86" fill="${
              isPrimary ? cPrimary : cSecondary
            }" fill-opacity="${isPrimary ? 0.56 : 0.34}" stroke="${
              isPrimary ? cSecondary : cPrimary
            }" stroke-opacity="0.68" stroke-width="1.1"/>
          </g>`
        );
      }
      return {
        defs: `
          <radialGradient id="${uid}_art_ruby" cx="50%" cy="50%" r="52%">
            <stop offset="25%" stop-color="${cPrimary}" stop-opacity="0.62"/>
            <stop offset="64%" stop-color="${cDeep}" stop-opacity="0.94"/>
            <stop offset="100%" stop-color="${cPrimary}" stop-opacity="0.36"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_ruby)"/>
          ${petals.join('')}
          <circle cx="150" cy="150" r="96" fill="none" stroke="${cSecondary}" stroke-opacity="0.6" stroke-width="1.6"/>
          <circle cx="150" cy="150" r="118" fill="none" stroke="${cPrimary}" stroke-opacity="0.5" stroke-width="1.4" stroke-dasharray="6 6"/>
        `,
      };
    }

    case 'nebula': {
      const stars: string[] = [];
      for (let i = 0; i < 24; i++) {
        const a = (i * 15 + (i % 3) * 7 + rotBias) * (Math.PI / 180);
        const rr = 68 + ((i * 23) % 56);
        const sx = 150 + Math.cos(a) * rr;
        const sy = 150 + Math.sin(a) * rr;
        stars.push(
          `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${i % 4 === 0 ? 1.9 : 1.05}" fill="#FFFFFF" fill-opacity="${
            i % 3 === 0 ? 0.85 : 0.45
          }"/>`
        );
      }
      return {
        defs: `
          <linearGradient id="${uid}_art_aur1" x1="0%" y1="15%" x2="100%" y2="85%">
            <stop offset="0%" stop-color="${cPrimary}" stop-opacity="0.72"/>
            <stop offset="50%" stop-color="${cSecondary}" stop-opacity="0.55"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0.95"/>
          </linearGradient>
          <radialGradient id="${uid}_art_aur2" cx="28%" cy="30%" r="65%">
            <stop offset="0%" stop-color="${cPrimary}" stop-opacity="0.65"/>
            <stop offset="55%" stop-color="${cSecondary}" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_aur1)"/>
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_aur2)"/>
          <ellipse cx="150" cy="150" rx="116" ry="64" transform="rotate(${-28 + rotBias} 150 150)" fill="none" stroke="${cPrimary}" stroke-opacity="0.68" stroke-width="3.2"/>
          <ellipse cx="150" cy="150" rx="112" ry="54" transform="rotate(${42 + rotBias} 150 150)" fill="none" stroke="${cSecondary}" stroke-opacity="0.62" stroke-width="2.4"/>
          <path d="M34,116 C92,52 208,248 266,184" fill="none" stroke="#FFFFFF" stroke-opacity="0.34" stroke-width="4.5" stroke-linecap="round"/>
          ${stars.join('')}
        `,
      };
    }

    case 'crystal': {
      const shards: string[] = [];
      for (let i = 0; i < 8; i++) {
        const deg = i * 45 + rotBias;
        shards.push(
          `<g transform="rotate(${deg} 150 150)">
            <polygon points="150,22 174,78 150,92" fill="${cPrimary}" fill-opacity="0.52"/>
            <polygon points="150,22 126,78 150,92" fill="${cSecondary}" fill-opacity="0.34"/>
            <line x1="150" y1="22" x2="150" y2="92" stroke="#FFFFFF" stroke-opacity="0.58" stroke-width="1"/>
          </g>`
        );
      }
      return {
        defs: `
          <radialGradient id="${uid}_art_ice" cx="42%" cy="32%" r="64%">
            <stop offset="0%" stop-color="${cSecondary}" stop-opacity="0.62"/>
            <stop offset="48%" stop-color="${cPrimary}" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0.96"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_ice)"/>
          ${shards.join('')}
          <polygon points="150,42 258,150 150,258 42,150" fill="none" stroke="#FFFFFF" stroke-opacity="0.32" stroke-width="1.5"/>
          <polygon points="150,58 242,150 150,242 58,150" fill="none" stroke="${cSecondary}" stroke-opacity="0.58" stroke-width="1.3" transform="rotate(45 150 150)"/>
        `,
      };
    }

    case 'swiss': {
      return {
        defs: `
          <linearGradient id="${uid}_art_swiss" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${cDeep}" stop-opacity="0.96"/>
            <stop offset="100%" stop-color="#0F172A" stop-opacity="0.92"/>
          </linearGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_swiss)"/>
          <path d="M150,26 A124,124 0 0,1 274,150 L216,150 A66,66 0 0,0 150,84 Z" fill="${cPrimary}" fill-opacity="0.82"/>
          <path d="M150,274 A124,124 0 0,1 26,150 L84,150 A66,66 0 0,0 150,216 Z" fill="${cSecondary}" fill-opacity="0.64"/>
          <circle cx="150" cy="150" r="106" fill="none" stroke="#FFFFFF" stroke-opacity="0.52" stroke-width="2.2" stroke-dasharray="56 20"/>
          <circle cx="150" cy="150" r="78" fill="none" stroke="${cPrimary}" stroke-opacity="0.72" stroke-width="2.8" stroke-dasharray="90 32"/>
          <line x1="22" y1="150" x2="90" y2="150" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="2"/>
          <line x1="210" y1="150" x2="278" y2="150" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="2"/>
        `,
      };
    }

    case 'chrono': {
      const ticks: string[] = [];
      for (let i = 0; i < 36; i++) {
        const a = (i * 10 * Math.PI) / 180;
        const isMajor = i % 3 === 0;
        const r1 = isMajor ? 86 : 96;
        const r2 = 114;
        ticks.push(
          `<line x1="${(150 + Math.cos(a) * r1).toFixed(1)}" y1="${(150 + Math.sin(a) * r1).toFixed(
            1
          )}" x2="${(150 + Math.cos(a) * r2).toFixed(1)}" y2="${(150 + Math.sin(a) * r2).toFixed(
            1
          )}" stroke="${isMajor ? cPrimary : cSecondary}" stroke-opacity="${isMajor ? 0.82 : 0.42}" stroke-width="${
            isMajor ? 2.4 : 1.1
          }" stroke-linecap="round"/>`
        );
      }
      return {
        defs: `
          <radialGradient id="${uid}_art_chrono" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stop-color="${cSecondary}" stop-opacity="0.34"/>
            <stop offset="52%" stop-color="${cDeep}" stop-opacity="0.9"/>
            <stop offset="100%" stop-color="#11151C" stop-opacity="0.96"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_chrono)"/>
          <path d="M150,30 A120,120 0 0,1 254,90" fill="none" stroke="${cPrimary}" stroke-opacity="0.72" stroke-width="8" stroke-linecap="round"/>
          <path d="M150,270 A120,120 0 0,1 46,210" fill="none" stroke="${cSecondary}" stroke-opacity="0.58" stroke-width="5" stroke-linecap="round"/>
          ${ticks.join('')}
          <circle cx="150" cy="150" r="80" fill="none" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="1.3"/>
        `,
      };
    }

    case 'radar': {
      return {
        defs: `
          <linearGradient id="${uid}_art_radar" x1="20%" y1="0%" x2="80%" y2="100%">
            <stop offset="0%" stop-color="${cPrimary}" stop-opacity="0.45"/>
            <stop offset="52%" stop-color="${cDeep}" stop-opacity="0.88"/>
            <stop offset="100%" stop-color="${cSecondary}" stop-opacity="0.28"/>
          </linearGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_radar)"/>
          <path d="M150,150 L150,22 A128,128 0 0,1 261,86 Z" fill="${cPrimary}" fill-opacity="0.22"/>
          <circle cx="150" cy="150" r="112" fill="none" stroke="${cPrimary}" stroke-opacity="0.5" stroke-width="1.6" stroke-dasharray="40 16 10 16"/>
          <circle cx="150" cy="150" r="88" fill="none" stroke="${cSecondary}" stroke-opacity="0.48" stroke-width="1.4" stroke-dasharray="22 14"/>
          <line x1="150" y1="24" x2="150" y2="88" stroke="${cPrimary}" stroke-opacity="0.55" stroke-width="1.3"/>
          <line x1="150" y1="212" x2="150" y2="276" stroke="${cPrimary}" stroke-opacity="0.35" stroke-width="1.1"/>
          <line x1="24" y1="150" x2="88" y2="150" stroke="${cPrimary}" stroke-opacity="0.35" stroke-width="1.1"/>
          <line x1="212" y1="150" x2="276" y2="150" stroke="${cPrimary}" stroke-opacity="0.35" stroke-width="1.1"/>
        `,
      };
    }

    case 'prism':
    default: {
      return {
        defs: `
          <radialGradient id="${uid}_art_prism" cx="36%" cy="28%" r="68%">
            <stop offset="0%" stop-color="${cPrimary}" stop-opacity="0.44"/>
            <stop offset="48%" stop-color="${cSecondary}" stop-opacity="0.26"/>
            <stop offset="100%" stop-color="${cDeep}" stop-opacity="0.94"/>
          </radialGradient>
        `,
        layer: `
          <circle cx="150" cy="150" r="129.5" fill="url(#${uid}_art_prism)"/>
          <path d="M68,68 A116,116 0 0,1 232,68" fill="none" stroke="${cPrimary}" stroke-opacity="0.72" stroke-width="4.2" stroke-linecap="round"/>
          <path d="M232,232 A116,116 0 0,1 68,232" fill="none" stroke="${cSecondary}" stroke-opacity="0.62" stroke-width="3.6" stroke-linecap="round"/>
          <circle cx="150" cy="150" r="96" fill="none" stroke="${cPrimary}" stroke-opacity="0.38" stroke-width="1.5" stroke-dasharray="52 18 12 18"/>
          <circle cx="150" cy="150" r="76" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="1.1"/>
        `,
      };
    }
  }
}

/**
 * Studio-lit photorealistic machined CNC aluminum + deep micro-groove picture-disc vinyl platter.
 * Rotates at 120fps on GPU via transform: rotate3d while static studio lighting stays fixed above.
 */
export function buildVinylPlatterSvg(
  deckId: DeckId,
  skin: HardwareSkinSpec,
  scope = 'main'
): string {
  const accent = deckId === 'A' ? skin.deckAColor : skin.deckBColor;
  const uid = `platter_${scope}_${deckId}_${skin.id}`;
  const coverArt = buildPlatterCoverArtSvg(deckId, skin, uid);

  const grooves: string[] = [];
  for (let r = 63; r <= 126.5; r += 3.1) {
    const isBandBreak =
      Math.abs(r - 78) < 1.8 || Math.abs(r - 97) < 1.8 || Math.abs(r - 114) < 1.8;
    const opacity = isBandBreak ? 0.22 : r % 6.2 < 3.1 ? 0.1 : 0.04;
    grooves.push(
      `<circle cx="150" cy="150" r="${r.toFixed(1)}" fill="none" stroke="${
        skin.isDark ? '#FFFFFF' : '#E2E8F0'
      }" stroke-opacity="${opacity}" stroke-width="${isBandBreak ? 1.1 : 0.65}"/>`
    );
  }

  const strobeMarks: string[] = [];
  for (let i = 0; i < 72; i++) {
    const rad = (i * 5 * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const isQuarter = i % 18 === 0;
    const isMajor = i % 6 === 0;

    const x1 = 150 + cos * 141.5;
    const y1 = 150 + sin * 141.5;
    const x2 = 150 + cos * 146.2;
    const y2 = 150 + sin * 146.2;
    strobeMarks.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(
        1
      )}" stroke="${isQuarter ? accent : skin.strobeDot}" stroke-opacity="${
        isQuarter ? 0.92 : isMajor ? 0.56 : 0.28
      }" stroke-width="${isQuarter ? 1.8 : isMajor ? 1.2 : 0.75}" stroke-linecap="round"/>`
    );

    if (i % 2 === 0) {
      const dx = 150 + cos * 136.8;
      const dy = 150 + sin * 136.8;
      strobeMarks.push(
        `<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="${isMajor ? 1.35 : 0.82}" fill="${
          isMajor ? accent : skin.strobeDot
        }" fill-opacity="${isMajor ? 0.82 : 0.44}"/>`
      );
    }
  }

  const collarTicks: string[] = [];
  for (let c = 0; c < 12; c++) {
    const cRad = (c * 30 * Math.PI) / 180;
    const cCos = Math.cos(cRad);
    const cSin = Math.sin(cRad);
    const isCard = c % 3 === 0;
    const cx1 = 150 + cCos * (isCard ? 55.6 : 56.4);
    const cy1 = 150 + cSin * (isCard ? 55.6 : 56.4);
    const cx2 = 150 + cCos * 58.6;
    const cy2 = 150 + cSin * 58.6;
    collarTicks.push(
      `<line x1="${cx1.toFixed(1)}" y1="${cy1.toFixed(1)}" x2="${cx2.toFixed(1)}" y2="${cy2.toFixed(
        1
      )}" stroke="${isCard ? accent : 'rgba(255,255,255,0.44)'}" stroke-opacity="${
        isCard ? 0.88 : 0.36
      }" stroke-width="${isCard ? 1.35 : 0.75}" stroke-linecap="round"/>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300" class="jog-vinyl-svg" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}_bezel" cx="34%" cy="28%" r="72%">
        <stop offset="0%" stop-color="${skin.bezelOuter}"/>
        <stop offset="56%" stop-color="${skin.bezelInner}"/>
        <stop offset="88%" stop-color="#090B0F"/>
        <stop offset="100%" stop-color="#040507"/>
      </radialGradient>
      <radialGradient id="${uid}_disc" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${skin.vinylOuter}"/>
        <stop offset="44%" stop-color="${skin.vinylInner}"/>
        <stop offset="78%" stop-color="${skin.vinylOuter}"/>
        <stop offset="94%" stop-color="#050609"/>
        <stop offset="100%" stop-color="${skin.bezelInner}"/>
      </radialGradient>
      <radialGradient id="${uid}_collar" cx="32%" cy="26%" r="74%">
        <stop offset="0%" stop-color="${skin.bezelOuter}"/>
        <stop offset="45%" stop-color="${skin.bezelInner}"/>
        <stop offset="100%" stop-color="#050609"/>
      </radialGradient>
      <radialGradient id="${uid}_oled" cx="42%" cy="34%" r="72%">
        <stop offset="0%" stop-color="${skin.isDark ? '#151923' : '#FFFFFF'}"/>
        <stop offset="58%" stop-color="${skin.labelBg}"/>
        <stop offset="100%" stop-color="${skin.isDark ? '#040508' : '#E2E8F0'}"/>
      </radialGradient>
      <clipPath id="${uid}_art_clip">
        <circle cx="150" cy="150" r="129.2"/>
      </clipPath>
      ${coverArt.defs}
    </defs>

    <!-- CNC Machined Chamfered Aluminum Skirt & Diamond-Knurled Rim -->
    <circle cx="150" cy="150" r="148.4" fill="none" stroke="rgba(0,0,0,0.68)" stroke-width="1.1"/>
    <circle cx="150" cy="150" r="147.5" fill="url(#${uid}_bezel)" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>
    <circle cx="150" cy="150" r="146.3" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="0.6"/>
    <circle cx="150" cy="150" r="140.5" fill="none" stroke="rgba(0,0,0,0.65)" stroke-width="1.2"/>
    ${strobeMarks.join('')}

    <!-- Pressed Picture-Disc Vinyl Base + Bespoke Skin Cover Artwork -->
    <circle cx="150" cy="150" r="131.5" fill="url(#${uid}_disc)" stroke="${accent}" stroke-opacity="0.88" stroke-width="1.8"/>
    <g clip-path="url(#${uid}_art_clip)">
      ${coverArt.layer}
    </g>
    <circle cx="150" cy="150" r="129.4" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="0.75"/>
    ${grooves.join('')}

    <!-- Razor-Sharp Illuminated Optical Cue Needle -->
    <rect x="146.2" y="18.2" width="7.6" height="31" rx="3.8" fill="${accent}" fill-opacity="0.34"/>
    <rect x="148.1" y="19.2" width="3.8" height="27" rx="1.9" fill="${accent}"/>
    <rect x="149.0" y="20.4" width="2.0" height="13.5" rx="1.0" fill="${skin.markerColor}"/>

    <!-- Machined Collar & Recessed Sapphire OLED Display Lens -->
    <circle cx="150" cy="150" r="59.0" fill="url(#${uid}_collar)" stroke="rgba(255,255,255,0.2)" stroke-width="1.2"/>
    ${collarTicks.join('')}
    <path d="M108,116 A53,53 0 0,1 188,112" fill="none" stroke="rgba(255,255,255,0.26)" stroke-width="0.95" stroke-linecap="round"/>
    <circle cx="150" cy="150" r="55.0" fill="none" stroke="${accent}" stroke-opacity="0.72" stroke-width="1.45"/>
    <circle cx="150" cy="150" r="53.1" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="0.6"/>
    <circle cx="150" cy="150" r="52.0" fill="url(#${uid}_oled)" stroke="rgba(0,0,0,0.78)" stroke-width="1.4"/>
  </svg>`;
}

/**
 * Lightweight miniature preview SVG for the Skin Selector cards so users see each skin's
 * actual illustrated Deck A & Deck B jog covers before switching.
 */
export function buildMiniPlatterPreviewSvg(
  deckId: DeckId,
  skin: HardwareSkinSpec
): string {
  const accent = deckId === 'A' ? skin.deckAColor : skin.deckBColor;
  const uid = `mini_${deckId}_${skin.id}`;
  const coverArt = buildPlatterCoverArtSvg(deckId, skin, uid);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300" class="sc-skin-platter-svg" aria-hidden="true">
    <defs>
      <clipPath id="${uid}_clip">
        <circle cx="150" cy="150" r="128"/>
      </clipPath>
      ${coverArt.defs}
    </defs>
    <circle cx="150" cy="150" r="144" fill="${skin.bezelInner}" stroke="${accent}" stroke-width="10"/>
    <g clip-path="url(#${uid}_clip)">
      ${coverArt.layer}
    </g>
    <rect x="144" y="20" width="12" height="44" rx="6" fill="#FFFFFF" opacity="0.92"/>
    <circle cx="150" cy="150" r="54" fill="${skin.labelBg}" stroke="${accent}" stroke-width="8"/>
    <circle cx="150" cy="150" r="14" fill="${accent}"/>
  </svg>`;
}

/**
 * Fixed overhead studio anisotropic "butterfly" reflection across the vinyl grooves +
 * subtle curved sapphire lens glint on the center OLED display (stays fixed while platter spins underneath).
 */
export function buildStaticPlatterSheenSvg(scope = 'main'): string {
  const uid = `sheen_${scope}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300" class="jog-sheen-svg" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}_key_light" x1="16%" y1="4%" x2="84%" y2="96%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.22"/>
        <stop offset="26%" stop-color="#FFFFFF" stop-opacity="0.035"/>
        <stop offset="72%" stop-color="#FFFFFF" stop-opacity="0"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.12"/>
      </linearGradient>
      <linearGradient id="${uid}_aniso_cone" x1="0%" y1="50%" x2="100%" y2="50%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0"/>
        <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0.17"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="${uid}_glass_glint" x1="20%" y1="0%" x2="65%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.26"/>
        <stop offset="48%" stop-color="#FFFFFF" stop-opacity="0.04"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
      </linearGradient>
      <clipPath id="${uid}_vinyl_clip">
        <path d="M150,18.5 A131.5,131.5 0 1,1 149.9,18.5 Z M150,90.5 A59.5,59.5 0 1,0 150.1,90.5 Z" clip-rule="evenodd"/>
      </clipPath>
      <clipPath id="${uid}_oled_clip">
        <circle cx="150" cy="150" r="52"/>
      </clipPath>
    </defs>

    <!-- Studio dual-lobe anisotropic vinyl reflections -->
    <g clip-path="url(#${uid}_vinyl_clip)">
      <polygon points="150,150 50,10 132,4" fill="url(#${uid}_aniso_cone)" opacity="0.92"/>
      <polygon points="150,150 168,296 250,290" fill="url(#${uid}_aniso_cone)" opacity="0.78"/>
      <circle cx="150" cy="150" r="131.5" fill="url(#${uid}_key_light)"/>
    </g>

    <!-- Recessed Center Sapphire Glass Specular Arc -->
    <g clip-path="url(#${uid}_oled_clip)">
      <ellipse cx="142" cy="112" rx="56" ry="30" fill="url(#${uid}_glass_glint)"/>
      <path d="M104,126 A50,50 0 0,1 186,116" fill="none" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="1" stroke-linecap="round"/>
    </g>

    <!-- Crisp 12-o'clock top-dead-center hardware index prism -->
    <polygon points="150,2 145.6,9.8 154.4,9.8" fill="currentColor" opacity="0.22"/>
    <polygon points="150,2.6 146.5,9.2 153.5,9.2" fill="currentColor" opacity="0.88"/>
  </svg>`;
}

const JOG_DNA_RGB_SCRATCH = new Uint8ClampedArray(3);
const CUE_RING_COLORS: readonly string[] = ['#48E5FA', '#22D97F', '#FFB424', '#D966FF'];

/**
 * Retina-crisp outer optical LED halo & beat-breathing ring around each jog wheel.
 * Stage 3: Pre-renders the 72-segment circular 3-band RGB spectral DNA halo onto an
 * OffscreenCanvas cache (rebuilt ONLY on track load / resize / tier change) and uses
 * zero-allocation numeric dirty tracking on every rAF tick.
 */
export class JogRingRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private deckId: DeckId;
  private cssSize = 0;
  private dpr = 1;
  private ro: ResizeObserver | null = null;

  // OffscreenCanvas cache for the static 72-segment circular 3-band RGB spectral DNA halo
  private dnaSurface: OffscreenSurface | null = null;
  private dnaCtx: Offscreen2DContext | null = null;
  private dnaBakedSpec: SpectralWaveformData | null = null;
  private dnaBakedSize = 0;
  private dnaBakedDpr = 0;

  // Zero-alloc primitive dirty signature fields
  private forceRedraw = true;
  private lastSkinId = '';
  private lastAngleQ = -9999;
  private lastProgQ = -1;
  private lastSlipQ = -2;
  private lastBeatQ = -1;
  private lastLowQ = -1;
  private lastHighQ = -1;
  private lastLoopHash = -1;
  private lastMarkersLen = -1;
  private lastMixHash = -1;
  private lastCueHash = -1;
  private lastMacro = '';
  private lastSpecRef: SpectralWaveformData | null = null;
  private lastFlagsMask = -1;
  private lastWarnHash = -1;

  constructor(canvas: HTMLCanvasElement, deckId: DeckId) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.deckId = deckId;

    this.syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.syncSize();
        this.forceRedraw = true;
      });
      this.ro.observe(canvas);
    }
  }

  public syncSize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) {
      if (this.cssSize !== 0 || this.canvas.width > 1 || this.canvas.height > 1) {
        this.cssSize = 0;
        this.canvas.width = 1;
        this.canvas.height = 1;
        this.dnaSurface = null;
        this.dnaCtx = null;
        this.dnaBakedSpec = null;
        this.dnaBakedSize = 0;
      }
      return;
    }
    const size = Math.max(80, Math.round(Math.min(rect.width, rect.height)));
    const dpr = Math.min(window.devicePixelRatio || 1, performanceGuard.maxDpr);
    if (size === this.cssSize && Math.abs(dpr - this.dpr) < 0.01) return;
    this.cssSize = size;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(size * dpr));
    this.canvas.height = Math.max(1, Math.round(size * dpr));
    this.dnaBakedSize = 0;
    this.forceRedraw = true;
  }

  public invalidate(): void {
    this.dnaBakedSize = 0;
    this.forceRedraw = true;
  }

  /**
   * Pre-renders the 72-segment circular 3-band RGB spectral DNA halo into an OffscreenCanvas
   * ONCE per track/size/DPR change (eliminates 72 stroke calls + 72 string allocs per frame).
   */
  private ensureDnaHaloCache(spectralData: SpectralWaveformData | null): void {
    if (!spectralData || spectralData.bins <= 0) {
      this.dnaBakedSpec = null;
      return;
    }
    if (
      this.dnaSurface &&
      this.dnaBakedSpec === spectralData &&
      this.dnaBakedSize === this.cssSize &&
      Math.abs(this.dnaBakedDpr - this.dpr) < 0.01
    ) {
      return;
    }

    this.dnaBakedSpec = spectralData;
    this.dnaBakedSize = this.cssSize;
    this.dnaBakedDpr = this.dpr;

    const pxSize = Math.max(1, Math.round(this.cssSize * this.dpr));
    if (!this.dnaSurface || this.dnaSurface.width !== pxSize || this.dnaSurface.height !== pxSize) {
      const created = createOffscreenSurface(pxSize, pxSize);
      this.dnaSurface = created.surface;
      this.dnaCtx = created.ctx;
    }

    const c = this.dnaCtx;
    if (!c) return;

    const w = this.cssSize;
    const cx = w * 0.5;
    const cy = w * 0.5;
    const r = w * 0.5 - 4.5;
    const innerBaseR = r - 4.8;
    const startRad = -Math.PI * 0.5;
    const segs = 72;
    const stepRad = (Math.PI * 2) / segs;

    c.save();
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, w, w);
    c.lineCap = 'round';
    c.lineWidth = 1.45;

    for (let i = 0; i < segs; i++) {
      const norm = (i + 0.5) / segs;
      const idx = Math.min(spectralData.bins - 1, Math.floor(norm * spectralData.bins));
      const p = spectralData.peak[idx];
      if (p < 0.04) continue;
      writeThreeBandRgb(
        spectralData.low[idx],
        spectralData.mid[idx],
        spectralData.high[idx],
        JOG_DNA_RGB_SCRATCH,
        0
      );
      const aRad = startRad + i * stepRad;
      const cos = Math.cos(aRad);
      const sin = Math.sin(aRad);
      const tickLen = 1.1 + p * 3.1;
      c.beginPath();
      c.moveTo(cx + cos * innerBaseR, cy + sin * innerBaseR);
      c.lineTo(cx + cos * (innerBaseR - tickLen), cy + sin * (innerBaseR - tickLen));
      c.strokeStyle = `rgb(${JOG_DNA_RGB_SCRATCH[0]},${JOG_DNA_RGB_SCRATCH[1]},${JOG_DNA_RGB_SCRATCH[2]})`;
      c.globalAlpha = 0.54;
      c.stroke();
    }
    c.restore();
  }

  public draw(
    deck: DeckRuntimeState,
    skin: HardwareSkinSpec,
    isTouched: boolean,
    isRimNudge: boolean,
    isNeedleMode = false,
    spectralData: SpectralWaveformData | null = null
  ): void {
    const ctx = this.ctx;
    if (!ctx || this.cssSize <= 0) return;

    const durSafe = deck.duration > 0 ? deck.duration : 0;
    const progress = durSafe > 0 ? deck.currentTime / durSafe : 0;
    const remainingSec = deck.hasTrack && durSafe > 0 ? Math.max(0, durSafe - deck.currentTime) : 999;
    const isUrgentWarn = deck.isPlaying && remainingSec < 10;
    const isSoonWarn = deck.isPlaying && remainingSec >= 10 && remainingSec < 22;
    const warnPhase =
      isUrgentWarn || isSoonWarn
        ? Math.floor((((performance.now() * (isUrgentWarn ? 4.2 : 2.1)) / 1000) % 2) * 5)
        : 0;
    const warnHash = (isUrgentWarn ? 20 : isSoonWarn ? 10 : 0) + warnPhase;

    const angleQ = Math.round(deck.jogAngle * 2);
    const progQ = Math.round(progress * 320);
    const beatQ = deck.isPlaying ? Math.round(deck.beatPhase * 16) : 0;
    const lowQ = deck.isPlaying ? Math.round(deck.liveBands.low * 8) : 0;
    const highQ = deck.isPlaying ? Math.round(deck.liveBands.high * 8) : 0;
    const loopHash =
      deck.loopBeats > 0 && durSafe > 0 && deck.loopEndSec > deck.loopStartSec
        ? (Math.round((deck.loopStartSec / durSafe) * 320) * 512 +
            Math.round((deck.loopEndSec / durSafe) * 320) +
            1) |
          0
        : 0;
    const slipProg = durSafe > 0 ? deck.slipAnchorTime / durSafe : 0;
    const slipQ = deck.slipMode && (deck.loopBeats > 0 || isTouched) ? Math.round(slipProg * 320) : -1;
    const markers = deck.phraseMarkers;
    const macroSig = deck.transitionMacro ?? '';

    const cues = deck.hotCues;
    const cueHash =
      durSafe > 0
        ? (((cues[0] === null ? -1 : Math.round((cues[0] / durSafe) * 320)) * 31 +
            (cues[1] === null ? -1 : Math.round((cues[1] / durSafe) * 320)) * 17 +
            (cues[2] === null ? -1 : Math.round((cues[2] / durSafe) * 320)) * 7 +
            (cues[3] === null ? -1 : Math.round((cues[3] / durSafe) * 320))) |
            0)
        : -1;
    const mixInQ = durSafe > 0 && deck.mixInSec > 0 ? Math.round((deck.mixInSec / durSafe) * 320) : -1;
    const mixOutQ = durSafe > 0 && deck.mixOutSec > 0 ? Math.round((deck.mixOutSec / durSafe) * 320) : -1;
    const mixHash = (mixInQ * 512 + mixOutQ) | 0;

    const flagsMask =
      (isTouched ? 1 : 0) |
      (isRimNudge ? 2 : 0) |
      (isNeedleMode ? 4 : 0) |
      (deck.isPlaying ? 8 : 0) |
      (deck.hasTrack ? 16 : 0) |
      (performanceGuard.enableBloom ? 32 : 0);

    if (
      !this.forceRedraw &&
      skin.id === this.lastSkinId &&
      angleQ === this.lastAngleQ &&
      progQ === this.lastProgQ &&
      slipQ === this.lastSlipQ &&
      beatQ === this.lastBeatQ &&
      lowQ === this.lastLowQ &&
      highQ === this.lastHighQ &&
      loopHash === this.lastLoopHash &&
      markers.length === this.lastMarkersLen &&
      mixHash === this.lastMixHash &&
      cueHash === this.lastCueHash &&
      macroSig === this.lastMacro &&
      spectralData === this.lastSpecRef &&
      flagsMask === this.lastFlagsMask &&
      warnHash === this.lastWarnHash
    ) {
      return;
    }

    this.forceRedraw = false;
    this.lastSkinId = skin.id;
    this.lastAngleQ = angleQ;
    this.lastProgQ = progQ;
    this.lastSlipQ = slipQ;
    this.lastBeatQ = beatQ;
    this.lastLowQ = lowQ;
    this.lastHighQ = highQ;
    this.lastLoopHash = loopHash;
    this.lastMarkersLen = markers.length;
    this.lastMixHash = mixHash;
    this.lastCueHash = cueHash;
    this.lastMacro = macroSig;
    this.lastSpecRef = spectralData;
    this.lastFlagsMask = flagsMask;
    this.lastWarnHash = warnHash;

    const w = this.cssSize;
    const cx = w * 0.5;
    const cy = w * 0.5;
    const r = w * 0.5 - 4.5;
    const bloom = performanceGuard.enableBloom;
    const accent = this.deckId === 'A' ? skin.deckAColor : skin.deckBColor;
    const warnFlash = warnPhase >= 2;
    const activeStroke =
      isNeedleMode
        ? '#FFFFFF'
        : isUrgentWarn && warnFlash
          ? '#FF3C4B'
          : isSoonWarn && warnFlash
            ? '#FFB424'
            : deck.transitionMacro === 'echo_out'
              ? '#B398FF'
              : deck.transitionMacro === 'filter_sweep'
                ? '#48E5FA'
                : deck.transitionMacro === 'vinyl_brake' || deck.loopBeats > 0
                  ? '#FFB020'
                  : accent;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, w);

    // Subtle recessed outer optical track groove
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = skin.ringTrackColor;
    ctx.lineWidth = 3.0;
    ctx.stroke();

    const startRad = -Math.PI * 0.5;

    // Single GPU blit of the OffscreenCanvas pre-rendered 72-segment 3-band RGB spectral DNA halo
    if (deck.hasTrack && spectralData && spectralData.bins > 0) {
      this.ensureDnaHaloCache(spectralData);
      if (this.dnaSurface) {
        ctx.drawImage(this.dnaSurface, 0, 0, w, w);
      }
    }

    // Track progress arc
    if (progress > 0.002) {
      const endRad = startRad + progress * Math.PI * 2;
      if (bloom) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, startRad, endRad);
        ctx.strokeStyle = activeStroke;
        ctx.globalAlpha = 0.24 + (deck.isPlaying ? deck.liveBands.low * 0.16 : 0);
        ctx.lineWidth = 8.5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(cx, cy, r, startRad, endRad);
      ctx.strokeStyle = activeStroke;
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = isTouched || isRimNudge || isNeedleMode ? 3.8 : 2.9;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Circular Amber Loop Bracket Arc
    if (deck.hasTrack && deck.loopBeats > 0 && durSafe > 0 && deck.loopEndSec > deck.loopStartSec) {
      const ls01 = Math.max(0, Math.min(1, deck.loopStartSec / durSafe));
      const le01 = Math.max(ls01 + 0.005, Math.min(1, deck.loopEndSec / durSafe));
      const lsRad = startRad + ls01 * Math.PI * 2;
      const leRad = startRad + le01 * Math.PI * 2;

      if (bloom) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, lsRad, leRad);
        ctx.strokeStyle = '#FFB424';
        ctx.globalAlpha = 0.34;
        ctx.lineWidth = 8.4;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(cx, cy, r, lsRad, leRad);
      ctx.strokeStyle = '#FFD166';
      ctx.globalAlpha = 0.98;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.strokeStyle = '#FFF3C4';
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = 1.9;
      ctx.lineCap = 'round';
      for (let b = 0; b < 2; b++) {
        const bRad = b === 0 ? lsRad : leRad;
        const bCos = Math.cos(bRad);
        const bSin = Math.sin(bRad);
        ctx.beginPath();
        ctx.moveTo(cx + bCos * (r - 4.1), cy + bSin * (r - 4.1));
        ctx.lineTo(cx + bCos * (r + 4.1), cy + bSin * (r + 4.1));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Slip Mode ghost anchor indicator
    if (deck.hasTrack && deck.slipMode && (deck.loopBeats > 0 || isTouched) && durSafe > 0) {
      const slipRad = startRad + slipProg * Math.PI * 2;
      const sx = cx + Math.cos(slipRad) * r;
      const sy = cy + Math.sin(slipRad) * r;
      if (bloom) {
        ctx.beginPath();
        ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = 0.28;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.globalAlpha = 0.95;
      ctx.fill();
    }

    // Structural Phrase & Drop Optical Landmarks
    if (deck.hasTrack && markers.length > 0) {
      const progRad = startRad + progress * Math.PI * 2;
      for (let i = 0; i < markers.length; i++) {
        const m = markers[i];
        const mRad = startRad + m.pos01 * Math.PI * 2;
        const cos = Math.cos(mRad);
        const sin = Math.sin(mRad);
        const delta = m.pos01 - progress;
        const isApproaching = delta > 0 && delta <= 0.055;
        const isPassed = progress >= m.pos01;

        if (isApproaching && (m.type === 'drop' || m.type === 'outro')) {
          const proximity = 1 - delta / 0.055;
          ctx.beginPath();
          ctx.arc(cx, cy, r, progRad, mRad);
          ctx.strokeStyle = m.type === 'drop' ? '#FFB424' : '#B398FF';
          ctx.globalAlpha = 0.28 + proximity * 0.45;
          ctx.lineWidth = 2.4;
          ctx.lineCap = 'round';
          ctx.stroke();
        }

        if (m.type === 'drop') {
          ctx.beginPath();
          ctx.moveTo(cx + cos * (r - 3.1), cy + sin * (r - 3.1));
          ctx.lineTo(cx + cos * (r + 3.1), cy + sin * (r + 3.1));
          ctx.strokeStyle = '#FFB424';
          ctx.globalAlpha = isApproaching ? 1 : isPassed ? 0.88 : 0.72;
          ctx.lineWidth = isApproaching ? 2.1 : 1.6;
          ctx.lineCap = 'round';
          ctx.stroke();

          const dotR = isApproaching ? 3.1 : 2.1;
          if (bloom) {
            ctx.beginPath();
            ctx.arc(cx + cos * r, cy + sin * r, dotR + 2.4, 0, Math.PI * 2);
            ctx.fillStyle = '#FFB424';
            ctx.globalAlpha = isApproaching ? 0.34 : 0.16;
            ctx.fill();
          }

          ctx.beginPath();
          ctx.arc(cx + cos * r, cy + sin * r, dotR, 0, Math.PI * 2);
          ctx.fillStyle = isApproaching ? '#FFF6D6' : '#FFB424';
          ctx.globalAlpha = isApproaching ? 1 : 0.9;
          ctx.fill();
        } else if (m.type === 'build') {
          ctx.beginPath();
          ctx.arc(cx + cos * r, cy + sin * r, 1.55, 0, Math.PI * 2);
          ctx.fillStyle = skin.mixAutoColor;
          ctx.globalAlpha = isPassed ? 0.72 : 0.48;
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(cx + cos * (r - 2.6), cy + sin * (r - 2.6));
          ctx.lineTo(cx + cos * (r + 2.6), cy + sin * (r + 2.6));
          ctx.strokeStyle = m.type === 'outro' ? skin.mixAutoColor : accent;
          ctx.globalAlpha = isApproaching ? 0.95 : isPassed ? 0.75 : 0.52;
          ctx.lineWidth = 1.5;
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }
    }

    // Hot Cue 1..4 Optical Ring Pips
    if (deck.hasTrack && durSafe > 0) {
      for (let i = 0; i < 4; i++) {
        const cueSec = cues[i];
        if (cueSec === null || cueSec === undefined) continue;
        const pos01 = Math.max(0, Math.min(1, cueSec / durSafe));
        const cRad = startRad + pos01 * Math.PI * 2;
        const hx = cx + Math.cos(cRad) * r;
        const hy = cy + Math.sin(cRad) * r;
        const approaching = Math.abs(pos01 - progress) < 0.025;
        const col = CUE_RING_COLORS[i];

        if (bloom) {
          ctx.beginPath();
          ctx.arc(hx, hy, approaching ? 5.2 : 3.8, 0, Math.PI * 2);
          ctx.fillStyle = col;
          ctx.globalAlpha = approaching ? 0.36 : 0.2;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(hx, hy, approaching ? 2.8 : 2.1, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.98;
        ctx.fill();
      }
    }

    // Mix-In / Mix-Out bracket ticks
    if (deck.hasTrack && durSafe > 0) {
      if (deck.mixInSec > 0.5) {
        const miRad = startRad + Math.max(0, Math.min(1, deck.mixInSec / durSafe)) * Math.PI * 2;
        const mCos = Math.cos(miRad);
        const mSin = Math.sin(miRad);
        ctx.beginPath();
        ctx.moveTo(cx + mCos * (r - 2.4), cy + mSin * (r - 2.4));
        ctx.lineTo(cx + mCos * (r + 2.4), cy + mSin * (r + 2.4));
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      if (deck.mixOutSec > 1 && deck.mixOutSec < durSafe - 1) {
        const moRad = startRad + Math.max(0, Math.min(1, deck.mixOutSec / durSafe)) * Math.PI * 2;
        const mCos = Math.cos(moRad);
        const mSin = Math.sin(moRad);
        ctx.beginPath();
        ctx.moveTo(cx + mCos * (r - 2.6), cy + mSin * (r - 2.6));
        ctx.lineTo(cx + mCos * (r + 2.6), cy + mSin * (r + 2.6));
        ctx.strokeStyle = skin.mixAutoColor;
        ctx.globalAlpha = 0.78;
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }

    // Rotating comet arc locked to platter rotation
    const headRad = startRad + (deck.jogAngle * Math.PI) / 180;
    const span = isTouched ? 0.42 : isRimNudge ? 0.36 : deck.isPlaying ? 0.26 + deck.liveBands.high * 0.09 : 0.15;
    const cometColor = isTouched ? '#FFB020' : activeStroke;

    if (isRimNudge) {
      ctx.beginPath();
      ctx.arc(cx, cy, r - 2.2, headRad - 0.58, headRad + 0.58);
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    if (bloom) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, headRad - span, headRad + span);
      ctx.strokeStyle = cometColor;
      ctx.globalAlpha = 0.30 + (deck.isPlaying ? deck.liveBands.low * 0.18 : 0);
      ctx.lineWidth = 10.5;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, r, headRad - span, headRad + span);
    ctx.strokeStyle = cometColor;
    ctx.globalAlpha = 1;
    ctx.lineWidth = isTouched ? 4.4 : 3.6;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Specular hot-tip at exact needle angle
    ctx.beginPath();
    ctx.arc(cx, cy, r, headRad - 0.048, headRad + 0.048);
    ctx.strokeStyle = '#FFFFFF';
    ctx.globalAlpha = Math.min(1, 0.90 + deck.liveBands.high * 0.1);
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Beat-locked pulse halo & downbeat strobe pip
    if (deck.isPlaying) {
      const pulse = Math.max(
        Math.pow(Math.max(0, 1 - deck.beatPhase * 2.8), 1.8),
        deck.liveBands.low * 0.7
      );
      if (pulse > 0.02 && bloom) {
        ctx.beginPath();
        ctx.arc(cx, cy, r - 3.6, 0, Math.PI * 2);
        ctx.strokeStyle = activeStroke;
        ctx.globalAlpha = pulse * 0.42;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      if (deck.beatPhase < 0.15) {
        const beatGlow = 1 - deck.beatPhase / 0.15;
        if (bloom) {
          ctx.beginPath();
          ctx.arc(cx, cy - r, 4.4 + beatGlow * 2.4, 0, Math.PI * 2);
          ctx.fillStyle = activeStroke;
          ctx.globalAlpha = 0.24 + beatGlow * 0.28;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(cx, cy - r, 2.0 + beatGlow * 1.35, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = 0.42 + beatGlow * 0.58;
        ctx.fill();
      }
    }

    ctx.globalAlpha = 1;
    ctx.restore();
  }

  public dispose(): void {
    this.ro?.disconnect();
    this.ro = null;
    if (this.dnaSurface) {
      this.dnaSurface.width = 1;
      this.dnaSurface.height = 1;
    }
    this.dnaSurface = null;
    this.dnaCtx = null;
    this.dnaBakedSpec = null;
  }
}

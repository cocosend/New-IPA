import { spectralRgbTuple } from '../audio/spectralAnalyzer';
import { DeckId, DeckRuntimeState, SpectralWaveformData } from '../types';

export type HardwareSkinId =
  | 'spectral-dark'
  | 'pure-white'
  | 'carbon-dark'
  | 'titanium-silver'
  | 'gold-vinyl';

export interface HardwareSkinSpec {
  id: HardwareSkinId;
  name: string;
  shortName: string;
  isDark: boolean;
  swatchBg: string;
  swatchAccentA: string;
  swatchAccentB: string;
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

export const HARDWARE_SKINS: HardwareSkinSpec[] = [
  {
    id: 'spectral-dark',
    name: 'Obsidian Studio',
    shortName: 'OBSIDIAN',
    isDark: true,
    swatchBg: '#0D0E11',
    swatchAccentA: '#48E5FA',
    swatchAccentB: '#FF6B1A',
    deckAColor: '#48E5FA',
    deckBColor: '#FF6B1A',
    mixAutoColor: '#B398FF',
    vinylOuter: '#171A20',
    vinylInner: '#08090C',
    grooveColor: 'rgba(255,255,255,0.055)',
    bezelOuter: '#2A2F38',
    bezelInner: '#111317',
    strobeDot: 'rgba(255,255,255,0.22)',
    labelBg: '#0C0E12',
    labelRing: '#292F39',
    spindleColor: '#D6DCE6',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(255, 255, 255, 0.065)',
    ringTickColor: 'rgba(255, 255, 255, 0.16)',
  },
  {
    id: 'pure-white',
    name: 'Pure Ceramic',
    shortName: 'CERAMIC',
    isDark: false,
    swatchBg: '#F4F6FA',
    swatchAccentA: '#0095D9',
    swatchAccentB: '#F25C05',
    deckAColor: '#0095D9',
    deckBColor: '#F25C05',
    mixAutoColor: '#7C5CFA',
    vinylOuter: '#1C2028',
    vinylInner: '#0D0F14',
    grooveColor: 'rgba(255,255,255,0.08)',
    bezelOuter: '#E7ECF3',
    bezelInner: '#C9D2DF',
    strobeDot: 'rgba(15,23,42,0.22)',
    labelBg: '#FFFFFF',
    labelRing: '#DCE3EE',
    spindleColor: '#94A3B8',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(15, 23, 42, 0.09)',
    ringTickColor: 'rgba(15, 23, 42, 0.18)',
  },
  {
    id: 'carbon-dark',
    name: 'Carbon CDJ',
    shortName: 'CARBON',
    isDark: true,
    swatchBg: '#090B0E',
    swatchAccentA: '#00D8FF',
    swatchAccentB: '#FF3B4E',
    deckAColor: '#00D8FF',
    deckBColor: '#FF3B4E',
    mixAutoColor: '#A78DFB',
    vinylOuter: '#151820',
    vinylInner: '#07090D',
    grooveColor: 'rgba(255,255,255,0.06)',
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
    id: 'titanium-silver',
    name: 'Brushed Titanium',
    shortName: 'TITAN',
    isDark: false,
    swatchBg: '#DCE2EB',
    swatchAccentA: '#2563EB',
    swatchAccentB: '#EA580C',
    deckAColor: '#2563EB',
    deckBColor: '#EA580C',
    mixAutoColor: '#7C3AED',
    vinylOuter: '#252A33',
    vinylInner: '#14171D',
    grooveColor: 'rgba(255,255,255,0.08)',
    bezelOuter: '#CFD6E0',
    bezelInner: '#AAB4C2',
    strobeDot: 'rgba(15,23,42,0.24)',
    labelBg: '#F1F5F9',
    labelRing: '#C6D0DE',
    spindleColor: '#64748B',
    markerColor: '#F8FAFC',
    ringTrackColor: 'rgba(15, 23, 42, 0.11)',
    ringTickColor: 'rgba(15, 23, 42, 0.22)',
  },
  {
    id: 'gold-vinyl',
    name: 'Champagne Gold',
    shortName: 'GOLD',
    isDark: true,
    swatchBg: '#100E0A',
    swatchAccentA: '#F6AE2D',
    swatchAccentB: '#FF5E3A',
    deckAColor: '#F6AE2D',
    deckBColor: '#FF5E3A',
    mixAutoColor: '#C084FC',
    vinylOuter: '#1A1610',
    vinylInner: '#0A0805',
    grooveColor: 'rgba(246, 198, 92, 0.11)',
    bezelOuter: '#785E2B',
    bezelInner: '#362A12',
    strobeDot: 'rgba(253, 230, 138, 0.34)',
    labelBg: '#18140D',
    labelRing: '#B48B3E',
    spindleColor: '#FCD34D',
    markerColor: '#FEF3C7',
    ringTrackColor: 'rgba(251, 191, 36, 0.12)',
    ringTickColor: 'rgba(251, 191, 36, 0.25)',
  },
];

const SKIN_STORAGE_KEY = 'spectral_cockpit_skin_v5';

export function loadSavedSkin(): HardwareSkinId {
  try {
    const raw = localStorage.getItem(SKIN_STORAGE_KEY) as HardwareSkinId | null;
    if (raw && HARDWARE_SKINS.some((s) => s.id === raw)) return raw;
  } catch {
    // ignore
  }
  return 'spectral-dark';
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
 * Studio-lit photorealistic machined CNC aluminum + deep micro-groove vinyl platter.
 * Rotates at 120fps on GPU via transform: rotate3d while static studio lighting stays fixed above.
 */
export function buildVinylPlatterSvg(
  deckId: DeckId,
  skin: HardwareSkinSpec,
  scope = 'main'
): string {
  const accent = deckId === 'A' ? skin.deckAColor : skin.deckBColor;
  const uid = `platter_${scope}_${deckId}_${skin.id}`;

  // Authentic multi-band concentric vinyl micro-grooves
  const grooves: string[] = [];
  for (let r = 63; r <= 126.5; r += 2.6) {
    const isBandBreak =
      Math.abs(r - 78) < 1.5 || Math.abs(r - 97) < 1.5 || Math.abs(r - 114) < 1.5;
    const opacity = isBandBreak ? 0.17 : r % 5.2 < 2.6 ? 0.072 : 0.028;
    grooves.push(
      `<circle cx="150" cy="150" r="${r.toFixed(1)}" fill="none" stroke="${
        skin.isDark ? '#FFFFFF' : '#E2E8F0'
      }" stroke-opacity="${opacity}" stroke-width="${isBandBreak ? 1.15 : 0.65}"/>`
    );
  }

  // CNC diamond-knurled outer grip ticks + precision strobe dots (72 radial divisions)
  const strobeMarks: string[] = [];
  for (let i = 0; i < 72; i++) {
    const rad = (i * 5 * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const isQuarter = i % 18 === 0;
    const isMajor = i % 6 === 0;

    // Fine CNC knurled rim ticks on chamfered aluminum skirt
    const x1 = 150 + cos * 141.5;
    const y1 = 150 + sin * 141.5;
    const x2 = 150 + cos * 146.2;
    const y2 = 150 + sin * 146.2;
    strobeMarks.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(
        1
      )}" stroke="${isQuarter ? accent : skin.strobeDot}" stroke-opacity="${
        isQuarter ? 0.9 : isMajor ? 0.55 : 0.28
      }" stroke-width="${isQuarter ? 1.8 : isMajor ? 1.2 : 0.75}" stroke-linecap="round"/>`
    );

    if (i % 2 === 0) {
      const dx = 150 + cos * 136.8;
      const dy = 150 + sin * 136.8;
      strobeMarks.push(
        `<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="${isMajor ? 1.35 : 0.82}" fill="${
          isMajor ? accent : skin.strobeDot
        }" fill-opacity="${isMajor ? 0.78 : 0.42}"/>`
      );
    }
  }

    const collarTicks: string[] = [];
    for (let c = 0; c < 12; c++) {
      const cRad = (c * 30 * Math.PI) / 180;
      const cCos = Math.cos(cRad);
      const cSin = Math.sin(cRad);
      const isCard = c % 3 === 0;
      const cx1 = 150 + cCos * (isCard ? 56.1 : 56.8);
      const cy1 = 150 + cSin * (isCard ? 56.1 : 56.8);
      const cx2 = 150 + cCos * 58.7;
      const cy2 = 150 + cSin * 58.7;
      collarTicks.push(
        `<line x1="${cx1.toFixed(1)}" y1="${cy1.toFixed(1)}" x2="${cx2.toFixed(1)}" y2="${cy2.toFixed(
          1
        )}" stroke="${isCard ? accent : 'rgba(255,255,255,0.42)'}" stroke-opacity="${
          isCard ? 0.85 : 0.36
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
    </defs>

    <!-- CNC Machined Chamfered Aluminum Skirt & Diamond-Knurled Rim -->
    <circle cx="150" cy="150" r="148.4" fill="none" stroke="rgba(0,0,0,0.68)" stroke-width="1.1"/>
    <circle cx="150" cy="150" r="147.5" fill="url(#${uid}_bezel)" stroke="rgba(255,255,255,0.18)" stroke-width="1"/>
    <circle cx="150" cy="150" r="146.3" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="0.6"/>
    <circle cx="150" cy="150" r="140.5" fill="none" stroke="rgba(0,0,0,0.65)" stroke-width="1.2"/>
    ${strobeMarks.join('')}

    <!-- Recessed Obsidian Micro-Groove Vinyl Platter -->
    <circle cx="150" cy="150" r="131.5" fill="url(#${uid}_disc)" stroke="${accent}" stroke-opacity="0.78" stroke-width="1.7"/>
    <circle cx="150" cy="150" r="129.4" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="0.65"/>
    ${grooves.join('')}

    <!-- Razor-Sharp Illuminated Optical Cue Needle -->
    <rect x="146.5" y="18.5" width="7" height="30" rx="3.5" fill="${accent}" fill-opacity="0.24"/>
    <rect x="148.3" y="19.5" width="3.4" height="26" rx="1.7" fill="${accent}"/>
    <rect x="149.1" y="20.5" width="1.8" height="12.5" rx="0.9" fill="${skin.markerColor}"/>

    <!-- Machined Titanium Collar & Recessed Sapphire OLED Display Lens -->
    <circle cx="150" cy="150" r="59.5" fill="url(#${uid}_collar)" stroke="rgba(255,255,255,0.18)" stroke-width="1.2"/>
    ${collarTicks.join('')}
    <path d="M108,116 A53,53 0 0,1 188,112" fill="none" stroke="rgba(255,255,255,0.24)" stroke-width="0.95" stroke-linecap="round"/>
    <circle cx="150" cy="150" r="55.5" fill="none" stroke="${accent}" stroke-opacity="0.64" stroke-width="1.35"/>
    <circle cx="150" cy="150" r="53.6" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="0.6"/>
    <circle cx="150" cy="150" r="52.5" fill="url(#${uid}_oled)" stroke="rgba(0,0,0,0.78)" stroke-width="1.4"/>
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

/**
 * Retina-crisp outer optical LED halo & beat-breathing ring around each jog wheel.
 */
export class JogRingRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private deckId: DeckId;
  private cssSize = 0;
  private dpr = 1;
  private lastSignature = '';
  private ro: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement, deckId: DeckId) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.deckId = deckId;

    this.syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.syncSize();
        this.lastSignature = '';
      });
      this.ro.observe(canvas);
    }
  }

  public syncSize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const size = Math.max(80, Math.round(Math.min(rect.width || 240, rect.height || 240)));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (size === this.cssSize && dpr === this.dpr) return;
    this.cssSize = size;
    this.dpr = dpr;
    this.canvas.width = Math.round(size * dpr);
    this.canvas.height = Math.round(size * dpr);
  }

  public invalidate(): void {
    this.lastSignature = '';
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

    const progress = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
    const remainingSec =
      deck.hasTrack && deck.duration > 0 ? Math.max(0, deck.duration - deck.currentTime) : 999;
    const isUrgentWarn = deck.isPlaying && remainingSec < 10;
    const isSoonWarn = deck.isPlaying && remainingSec >= 10 && remainingSec < 22;
    const warnPhase =
      isUrgentWarn || isSoonWarn
        ? Math.floor(((performance.now() * (isUrgentWarn ? 4.2 : 2.1)) / 1000) % 2 * 5)
        : 0;
    const warnTier = isUrgentWarn ? 2 : isSoonWarn ? 1 : 0;
    const angleQ = Math.round(deck.jogAngle * 2);
    const progQ = Math.round(progress * 320);
    const beatQ = deck.isPlaying ? Math.round(deck.beatPhase * 16) : 0;
    const lowQ = deck.isPlaying ? Math.round(deck.liveBands.low * 8) : 0;
    const highQ = deck.isPlaying ? Math.round(deck.liveBands.high * 8) : 0;
    const loopQ = deck.loopBeats > 0 ? 1 : 0;
    const durSafe = deck.duration > 0 ? deck.duration : 0;
    const loopBoundsSig =
      deck.loopBeats > 0 && durSafe > 0 && deck.loopEndSec > deck.loopStartSec
        ? `${Math.round((deck.loopStartSec / durSafe) * 320)}:${Math.round(
            (deck.loopEndSec / durSafe) * 320
          )}`
        : '0';
    const slipProg = deck.duration > 0 ? deck.slipAnchorTime / deck.duration : 0;
    const slipQ = deck.slipMode && (deck.loopBeats > 0 || isTouched) ? Math.round(slipProg * 320) : -1;
    const markers = deck.phraseMarkers;
    const macroSig = deck.transitionMacro ?? '';
    const specBins = spectralData ? spectralData.bins : 0;
    const hcSig =
      durSafe > 0
        ? deck.hotCues.map((c) => (c !== null ? Math.round((c / durSafe) * 320) : -1)).join(',')
        : '-1';
    const mixInQ = durSafe > 0 && deck.mixInSec > 0 ? Math.round((deck.mixInSec / durSafe) * 320) : -1;
    const mixOutQ = durSafe > 0 && deck.mixOutSec > 0 ? Math.round((deck.mixOutSec / durSafe) * 320) : -1;
    const sig = `${skin.id}|${angleQ}|${progQ}|${slipQ}|${beatQ}|${lowQ}|${highQ}|${loopQ}:${loopBoundsSig}|${markers.length}|${mixInQ}:${mixOutQ}|${hcSig}|${macroSig}|${specBins}|${
      isTouched ? 1 : 0
    }|${isRimNudge ? 1 : 0}|${isNeedleMode ? 1 : 0}|${warnTier}:${warnPhase}|${deck.isPlaying ? 1 : 0}|${this.cssSize}`;

    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const w = this.cssSize;
    const cx = w * 0.5;
    const cy = w * 0.5;
    const r = w * 0.5 - 4.5;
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

    // 72-segment circular 3-band spectral DNA halo tucked just inside the progress ring
    if (deck.hasTrack && spectralData && spectralData.bins > 0) {
      const segs = 72;
      const stepRad = (Math.PI * 2) / segs;
      const innerBaseR = r - 4.8;
      ctx.lineCap = 'round';
      for (let i = 0; i < segs; i++) {
        const norm = (i + 0.5) / segs;
        const idx = Math.min(spectralData.bins - 1, Math.floor(norm * spectralData.bins));
        const l = spectralData.low[idx];
        const m = spectralData.mid[idx];
        const h = spectralData.high[idx];
        const p = spectralData.peak[idx];
        if (p < 0.04) continue;
        const [sr, sg, sb] = spectralRgbTuple(l, m, h);
        const aRad = startRad + i * stepRad;
        const cos = Math.cos(aRad);
        const sin = Math.sin(aRad);
        const tickLen = 1.1 + p * 3.1;
        const isPassed = norm <= progress;
        ctx.beginPath();
        ctx.moveTo(cx + cos * innerBaseR, cy + sin * innerBaseR);
        ctx.lineTo(cx + cos * (innerBaseR - tickLen), cy + sin * (innerBaseR - tickLen));
        ctx.strokeStyle = `rgb(${sr},${sg},${sb})`;
        ctx.globalAlpha = isPassed ? 0.58 : 0.24;
        ctx.lineWidth = 1.45;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Track progress arc with multi-pass optical bloom (zero expensive shadowBlur!)
    if (progress > 0.002) {
      const endRad = startRad + progress * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, startRad, endRad);
      ctx.strokeStyle = activeStroke;
      ctx.globalAlpha = 0.24 + (deck.isPlaying ? deck.liveBands.low * 0.16 : 0);
      ctx.lineWidth = 8.5;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, r, startRad, endRad);
      ctx.strokeStyle = activeStroke;
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = isTouched || isRimNudge || isNeedleMode ? 3.8 : 2.9;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Circular Amber Loop Bracket Arc (CDJ-3000 spatial loop boundary visualization)
    if (deck.hasTrack && deck.loopBeats > 0 && durSafe > 0 && deck.loopEndSec > deck.loopStartSec) {
      const ls01 = Math.max(0, Math.min(1, deck.loopStartSec / durSafe));
      const le01 = Math.max(ls01 + 0.005, Math.min(1, deck.loopEndSec / durSafe));
      const lsRad = startRad + ls01 * Math.PI * 2;
      const leRad = startRad + le01 * Math.PI * 2;

      ctx.beginPath();
      ctx.arc(cx, cy, r, lsRad, leRad);
      ctx.strokeStyle = '#FFB424';
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = 8.4;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, r, lsRad, leRad);
      ctx.strokeStyle = '#FFD166';
      ctx.globalAlpha = 0.98;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.stroke();

      for (const bRad of [lsRad, leRad]) {
        const bCos = Math.cos(bRad);
        const bSin = Math.sin(bRad);
        ctx.beginPath();
        ctx.moveTo(cx + bCos * (r - 4.1), cy + bSin * (r - 4.1));
        ctx.lineTo(cx + bCos * (r + 4.1), cy + bSin * (r + 4.1));
        ctx.strokeStyle = '#FFF3C4';
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 1.9;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Slip Mode ghost anchor indicator: shows real-time timeline advancing behind loops or scratches
    if (deck.hasTrack && deck.slipMode && (deck.loopBeats > 0 || isTouched) && deck.duration > 0) {
      const slipRad = startRad + slipProg * Math.PI * 2;
      const sx = cx + Math.cos(slipRad) * r;
      const sy = cy + Math.sin(slipRad) * r;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.globalAlpha = 0.28;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.globalAlpha = 0.95;
      ctx.fill();
    }

    // Structural Phrase & Drop Optical Landmarks on the LED Ring (Zero Waveform Clutter)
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
          // Luminous amber-gold radial drop tick + optical node
          ctx.beginPath();
          ctx.moveTo(cx + cos * (r - 3.1), cy + sin * (r - 3.1));
          ctx.lineTo(cx + cos * (r + 3.1), cy + sin * (r + 3.1));
          ctx.strokeStyle = '#FFB424';
          ctx.globalAlpha = isApproaching ? 1 : isPassed ? 0.88 : 0.72;
          ctx.lineWidth = isApproaching ? 2.1 : 1.6;
          ctx.lineCap = 'round';
          ctx.stroke();

          const dotR = isApproaching ? 3.1 : 2.1;
          ctx.beginPath();
          ctx.arc(cx + cos * r, cy + sin * r, dotR + 2.4, 0, Math.PI * 2);
          ctx.fillStyle = '#FFB424';
          ctx.globalAlpha = isApproaching ? 0.34 : 0.16;
          ctx.fill();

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
          // intro / outro structural phrase boundary tick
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

    // Hot Cue 1..4 Optical Ring Pips (CDJ-3000 Jog Halo Markers)
    if (deck.hasTrack && durSafe > 0) {
      const cueColors = ['#48E5FA', '#22D97F', '#FFB424', '#D966FF'];
      for (let i = 0; i < 4; i++) {
        const cueSec = deck.hotCues[i];
        if (cueSec === null || cueSec === undefined) continue;
        const pos01 = Math.max(0, Math.min(1, cueSec / durSafe));
        const cRad = startRad + pos01 * Math.PI * 2;
        const hx = cx + Math.cos(cRad) * r;
        const hy = cy + Math.sin(cRad) * r;
        const approaching = Math.abs(pos01 - progress) < 0.025;
        const col = cueColors[i];

        ctx.beginPath();
        ctx.arc(hx, hy, approaching ? 5.2 : 3.8, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.globalAlpha = approaching ? 0.36 : 0.2;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(hx, hy, approaching ? 2.8 : 2.1, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.98;
        ctx.fill();
      }
    }

    // Mix-In / Mix-Out subtle optical bracket ticks on the outer track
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

    // Bright rotating comet arc locked to platter rotation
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

    ctx.beginPath();
    ctx.arc(cx, cy, r, headRad - span, headRad + span);
    ctx.strokeStyle = cometColor;
    ctx.globalAlpha = 0.30 + (deck.isPlaying ? deck.liveBands.low * 0.18 : 0);
    ctx.lineWidth = 10.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r, headRad - span, headRad + span);
    ctx.strokeStyle = cometColor;
    ctx.globalAlpha = 1;
    ctx.lineWidth = isTouched ? 4.4 : 3.6;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Crisp white specular hot-tip & high-frequency glint at exact needle angle
    ctx.beginPath();
    ctx.arc(cx, cy, r, headRad - 0.048, headRad + 0.048);
    ctx.strokeStyle = '#FFFFFF';
    ctx.globalAlpha = Math.min(1, 0.90 + deck.liveBands.high * 0.1);
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Beat- & sub-bass locked optical pulse halo + 12-o'clock downbeat strobe pip
    if (deck.isPlaying) {
      const pulse = Math.max(
        Math.pow(Math.max(0, 1 - deck.beatPhase * 2.8), 1.8),
        deck.liveBands.low * 0.7
      );
      if (pulse > 0.02) {
        ctx.beginPath();
        ctx.arc(cx, cy, r - 3.6, 0, Math.PI * 2);
        ctx.strokeStyle = activeStroke;
        ctx.globalAlpha = pulse * 0.42;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      if (deck.beatPhase < 0.15) {
        const beatGlow = 1 - deck.beatPhase / 0.15;
        ctx.beginPath();
        ctx.arc(cx, cy - r, 4.4 + beatGlow * 2.4, 0, Math.PI * 2);
        ctx.fillStyle = activeStroke;
        ctx.globalAlpha = 0.24 + beatGlow * 0.28;
        ctx.fill();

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
  }
}

import { DeckId, DeckRuntimeState } from '../types';

export type HardwareSkinId =
  | 'pure-white'
  | 'carbon-dark'
  | 'titanium-silver'
  | 'gold-vinyl'
  | 'cobalt-club';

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
    id: 'pure-white',
    name: 'Белый Pro',
    shortName: 'WHITE',
    isDark: false,
    swatchBg: '#FFFFFF',
    swatchAccentA: '#007AFF',
    swatchAccentB: '#FF3B30',
    deckAColor: '#007AFF',
    deckBColor: '#FF3B30',
    vinylOuter: '#1C1F26',
    vinylInner: '#101216',
    grooveColor: 'rgba(255,255,255,0.09)',
    bezelOuter: '#E5E9F0',
    bezelInner: '#CBD3DF',
    strobeDot: '#64748B',
    labelBg: '#FFFFFF',
    labelRing: '#E2E8F0',
    spindleColor: '#94A3B8',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(15, 23, 42, 0.10)',
    ringTickColor: 'rgba(15, 23, 42, 0.18)',
  },
  {
    id: 'carbon-dark',
    name: 'Карбон CDJ',
    shortName: 'CARBON',
    isDark: true,
    swatchBg: '#0E1015',
    swatchAccentA: '#00D4FF',
    swatchAccentB: '#FF3B47',
    deckAColor: '#00D4FF',
    deckBColor: '#FF3B47',
    vinylOuter: '#14171E',
    vinylInner: '#090B0F',
    grooveColor: 'rgba(255,255,255,0.08)',
    bezelOuter: '#272C36',
    bezelInner: '#151820',
    strobeDot: '#94A3B8',
    labelBg: '#11141B',
    labelRing: '#2A3140',
    spindleColor: '#CBD5E1',
    markerColor: '#FFFFFF',
    ringTrackColor: 'rgba(255, 255, 255, 0.10)',
    ringTickColor: 'rgba(255, 255, 255, 0.22)',
  },
  {
    id: 'titanium-silver',
    name: 'Титан MK7',
    shortName: 'TITAN',
    isDark: false,
    swatchBg: '#E4E8EE',
    swatchAccentA: '#2563EB',
    swatchAccentB: '#EA580C',
    deckAColor: '#2563EB',
    deckBColor: '#EA580C',
    vinylOuter: '#272B33',
    vinylInner: '#171A20',
    grooveColor: 'rgba(255,255,255,0.10)',
    bezelOuter: '#D1D7E0',
    bezelInner: '#AEB7C4',
    strobeDot: '#475569',
    labelBg: '#F1F5F9',
    labelRing: '#CBD5E1',
    spindleColor: '#64748B',
    markerColor: '#F8FAFC',
    ringTrackColor: 'rgba(15, 23, 42, 0.12)',
    ringTickColor: 'rgba(15, 23, 42, 0.24)',
  },
  {
    id: 'gold-vinyl',
    name: 'Золото LTD',
    shortName: 'GOLD',
    isDark: true,
    swatchBg: '#12100C',
    swatchAccentA: '#F59E0B',
    swatchAccentB: '#F43F5E',
    deckAColor: '#F59E0B',
    deckBColor: '#F43F5E',
    vinylOuter: '#1A1610',
    vinylInner: '#0C0A07',
    grooveColor: 'rgba(245, 196, 81, 0.13)',
    bezelOuter: '#785E2B',
    bezelInner: '#3F3116',
    strobeDot: '#FDE68A',
    labelBg: '#1D1810',
    labelRing: '#B48B3E',
    spindleColor: '#FCD34D',
    markerColor: '#FEF3C7',
    ringTrackColor: 'rgba(251, 191, 36, 0.14)',
    ringTickColor: 'rgba(251, 191, 36, 0.28)',
  },
  {
    id: 'cobalt-club',
    name: 'Кобальт Club',
    shortName: 'COBALT',
    isDark: true,
    swatchBg: '#0B1324',
    swatchAccentA: '#38BDF8',
    swatchAccentB: '#EC4899',
    deckAColor: '#38BDF8',
    deckBColor: '#EC4899',
    vinylOuter: '#121E36',
    vinylInner: '#080F1E',
    grooveColor: 'rgba(148, 210, 255, 0.10)',
    bezelOuter: '#1E3356',
    bezelInner: '#101C33',
    strobeDot: '#7DD3FC',
    labelBg: '#0E1A30',
    labelRing: '#284570',
    spindleColor: '#BAE6FD',
    markerColor: '#F0F9FF',
    ringTrackColor: 'rgba(125, 211, 252, 0.12)',
    ringTickColor: 'rgba(125, 211, 252, 0.24)',
  },
];

const SKIN_STORAGE_KEY = 'artss_dj_hardware_skin_v2';

export function loadSavedSkin(): HardwareSkinId {
  try {
    const raw = localStorage.getItem(SKIN_STORAGE_KEY) as HardwareSkinId | null;
    if (raw && HARDWARE_SKINS.some((s) => s.id === raw)) {
      return raw;
    }
  } catch {
    // ignore storage errors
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
 * Generates a pre-baked static SVG vinyl platter for a deck + hardware skin.
 * Rendered ONCE on mount or skin switch — rotated strictly on GPU via rotate3d() at 60-120 FPS.
 * Zero per-frame SVG DOM mutations, zero CPU load.
 */
export function buildVinylPlatterSvg(
  deckId: DeckId,
  skin: HardwareSkinSpec
): string {
  const accent = deckId === 'A' ? skin.deckAColor : skin.deckBColor;
  const uid = `platter_${deckId}_${skin.id}`;

  // Concentric vinyl micro-grooves
  const grooves: string[] = [];
  for (let r = 68; r <= 118; r += 5) {
    grooves.push(
      `<circle cx="150" cy="150" r="${r}" fill="none" stroke="${skin.grooveColor}" stroke-width="${
        r % 15 === 0 ? '1.1' : '0.65'
      }"/>`
    );
  }

  // Pioneer-style machined strobe dots on outer aluminum ring
  const strobeDots: string[] = [];
  for (let i = 0; i < 36; i++) {
    const rad = (i * 10 * Math.PI) / 180;
    const x = (150 + Math.cos(rad) * 133).toFixed(1);
    const y = (150 + Math.sin(rad) * 133).toFixed(1);
    const r = i % 3 === 0 ? '2.1' : '1.2';
    strobeDots.push(
      `<circle cx="${x}" cy="${y}" r="${r}" fill="${skin.strobeDot}" opacity="${
        i % 3 === 0 ? '0.88' : '0.45'
      }"/>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300" class="jog-vinyl-svg" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}_vinyl" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${skin.vinylInner}"/>
        <stop offset="68%" stop-color="${skin.vinylOuter}"/>
        <stop offset="94%" stop-color="${skin.vinylInner}"/>
        <stop offset="100%" stop-color="${skin.bezelInner}"/>
      </radialGradient>
      <linearGradient id="${uid}_bezel" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${skin.bezelOuter}"/>
        <stop offset="50%" stop-color="${skin.bezelInner}"/>
        <stop offset="100%" stop-color="${skin.bezelOuter}"/>
      </linearGradient>
    </defs>

    <!-- Machined outer jog rim -->
    <circle cx="150" cy="150" r="144" fill="url(#${uid}_bezel)"/>
    <circle cx="150" cy="150" r="143.5" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
    ${strobeDots.join('')}

    <!-- Recessed vinyl platter -->
    <circle cx="150" cy="150" r="124" fill="url(#${uid}_vinyl)"/>
    <circle cx="150" cy="150" r="123.5" fill="none" stroke="${accent}" stroke-opacity="0.38" stroke-width="1.5"/>
    ${grooves.join('')}

    <!-- Rotating needle/cue position marker (high contrast, tracks exact angular motion) -->
    <rect x="147.5" y="29" width="5" height="34" rx="2.5" fill="${accent}"/>
    <rect x="148.5" y="31" width="3" height="16" rx="1.5" fill="${skin.markerColor}"/>
    <!-- Opposite subtle counterweight dot -->
    <circle cx="150" cy="264" r="3" fill="${accent}" opacity="0.5"/>

    <!-- Center slipmat / display collar -->
    <circle cx="150" cy="150" r="57" fill="${skin.labelRing}"/>
    <circle cx="150" cy="150" r="53" fill="${skin.labelBg}"/>
    <circle cx="150" cy="150" r="52" fill="none" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.5"/>
    <!-- Subtle inner orientation tick on center collar -->
    <rect x="148.5" y="99" width="3" height="9" rx="1.5" fill="${accent}"/>
  </svg>`;
}

/**
 * Stationary glass sheen + tonearm hint overlay (does NOT rotate, gives real 3D optical sheen at 0 CPU cost).
 */
export function buildStaticPlatterSheenSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300" class="jog-sheen-svg" aria-hidden="true">
    <defs>
      <linearGradient id="jog_sheen_grad" x1="15%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.16"/>
        <stop offset="32%" stop-color="#FFFFFF" stop-opacity="0.02"/>
        <stop offset="50%" stop-color="#FFFFFF" stop-opacity="0"/>
        <stop offset="72%" stop-color="#FFFFFF" stop-opacity="0.03"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.11"/>
      </linearGradient>
    </defs>
    <circle cx="150" cy="150" r="123" fill="url(#jog_sheen_grad)"/>
    <!-- Top 12-o'clock reference notch -->
    <polygon points="150,7 145.5,14 154.5,14" fill="currentColor" opacity="0.55"/>
  </svg>`;
}

/**
 * Zero-reflow Canvas LED Ring renderer for a jog wheel.
 * Caches pixel dimensions via ResizeObserver and skips identical frames completely.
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
    const size = Math.max(80, Math.round(Math.min(rect.width || 220, rect.height || 220)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    isRimNudge: boolean
  ): void {
    const ctx = this.ctx;
    if (!ctx || this.cssSize <= 0) return;

    const progress = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
    const angleQ = Math.round(deck.jogAngle * 2);
    const progQ = Math.round(progress * 240);
    const beatQ = deck.isPlaying ? Math.round(deck.beatPhase * 12) : 0;
    const loopQ = deck.loopBeats > 0 ? 1 : 0;
    const sig = `${skin.id}|${angleQ}|${progQ}|${beatQ}|${loopQ}|${isTouched ? 1 : 0}|${
      isRimNudge ? 1 : 0
    }|${deck.isPlaying ? 1 : 0}|${this.cssSize}`;

    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const w = this.cssSize;
    const cx = w * 0.5;
    const cy = w * 0.5;
    const r = w * 0.5 - 4;
    const accent = this.deckId === 'A' ? skin.deckAColor : skin.deckBColor;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, w);

    // 1. Subtle outer base ring track
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = skin.ringTrackColor;
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // 2. Track playback progress arc (starts at 12 o'clock)
    const startRad = -Math.PI * 0.5;
    if (progress > 0.002) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, startRad, startRad + progress * Math.PI * 2);
      ctx.strokeStyle = deck.loopBeats > 0 ? '#F59E0B' : accent;
      ctx.lineWidth = isTouched || isRimNudge ? 4.5 : 3.5;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 3. Rotating CDJ cue/needle LED head synchronized to platter angle
    const headRad = startRad + (deck.jogAngle * Math.PI) / 180;
    const span = isTouched ? 0.34 : deck.isPlaying ? 0.22 : 0.14;
    ctx.beginPath();
    ctx.arc(cx, cy, r, headRad - span, headRad + span);
    ctx.strokeStyle = isTouched ? '#F59E0B' : accent;
    ctx.lineWidth = isTouched ? 5.2 : 4.2;
    ctx.lineCap = 'round';
    ctx.stroke();

    // 4. Beat-synchronized pulse ring flash on downbeat (pure alpha, zero shadowBlur CPU hit)
    if (deck.isPlaying) {
      const pulse = Math.max(0, 1 - deck.beatPhase * 3.5);
      if (pulse > 0.02) {
        ctx.beginPath();
        ctx.arc(cx, cy, r - 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = accent;
        ctx.globalAlpha = pulse * 0.32;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    ctx.restore();
  }

  public dispose(): void {
    this.ro?.disconnect();
    this.ro = null;
  }
}

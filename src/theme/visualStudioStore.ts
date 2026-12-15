import { CINEMATIC_BACKDROPS, ThemeId } from './themeRegistry';

export type SurfaceTextureId = 'matte' | 'neon' | 'metallic' | 'glass' | 'vinyl';
export type HeroSpectrumStyle = 'bars' | 'wave' | 'radial' | 'mirror';

export interface VisualColorOverrides {
  panelBg: string | null;
  sidebarBg: string | null;
  deckAccentA: string | null;
  deckAccentB: string | null;
  buttonAccent: string | null;
}

export interface VisualStudioConfig {
  cinematicBackdropId: string; // 'auto' | preset id | 'custom'
  customBackdropDataUrl: string | null;
  customCoverADataUrl: string | null;
  customCoverBDataUrl: string | null;
  surfaceTexture: SurfaceTextureId;
  spectrumStyle: HeroSpectrumStyle;
  glowIntensity: number; // 0..1.5
  panelOpacity: number; // 0.55..1.0
  stageDepth: number; // 0..1.4
  animationSpeed: number; // 0..2.0
  webglEnabled: boolean;
  colors: VisualColorOverrides;
}

export interface SurfaceTextureMeta {
  id: SurfaceTextureId;
  label: string;
  subtitle: string;
  previewGradient: string;
}

export const SURFACE_TEXTURES: SurfaceTextureMeta[] = [
  {
    id: 'matte',
    label: 'Matte Anodized',
    subtitle: 'Calm studio graphite',
    previewGradient: 'linear-gradient(145deg, #21252e 0%, #111419 100%)',
  },
  {
    id: 'neon',
    label: 'Neon Edge',
    subtitle: 'Luminous laser rim lines',
    previewGradient: 'linear-gradient(145deg, #1b1228 0%, #0d1d2e 55%, #ef4444 100%)',
  },
  {
    id: 'metallic',
    label: 'Brushed Titanium',
    subtitle: 'Machined satin metal',
    previewGradient: 'linear-gradient(135deg, #525b6b 0%, #242933 48%, #6d7688 100%)',
  },
  {
    id: 'glass',
    label: 'Smoked Glass',
    subtitle: 'Translucent optical panes',
    previewGradient: 'linear-gradient(145deg, rgba(168,200,255,0.28) 0%, rgba(14,20,30,0.86) 100%)',
  },
  {
    id: 'vinyl',
    label: 'Micro Vinyl',
    subtitle: 'Warm concentric grooves',
    previewGradient: 'repeating-radial-gradient(circle at 50% 50%, #1c1612 0 3px, #2b2119 3px 5px)',
  },
];

export const HERO_SPECTRUM_STYLES: {
  id: HeroSpectrumStyle;
  label: string;
  subtitle: string;
}[] = [
  { id: 'bars', label: 'Spectral Bars', subtitle: 'Precision 48-band analyzer' },
  { id: 'mirror', label: 'Mirror Pulse', subtitle: 'Symmetric stereo spectrum' },
  { id: 'wave', label: 'Ribbon Wave', subtitle: 'Smooth analog harmonic ribbon' },
  { id: 'radial', label: 'Orbital Halo', subtitle: 'Circular acoustic aura' },
];

export const DEFAULT_VISUAL_STUDIO_CONFIG: VisualStudioConfig = {
  cinematicBackdropId: 'auto',
  customBackdropDataUrl: null,
  customCoverADataUrl: null,
  customCoverBDataUrl: null,
  surfaceTexture: 'matte',
  spectrumStyle: 'mirror',
  glowIntensity: 0.46,
  panelOpacity: 0.94,
  stageDepth: 0.42,
  animationSpeed: 0.72,
  webglEnabled: false,
  colors: {
    panelBg: null,
    sidebarBg: null,
    deckAccentA: null,
    deckAccentB: null,
    buttonAccent: null,
  },
};

const STORAGE_KEY = 'artss_visual_studio_v1';

export function loadVisualStudioConfig(): VisualStudioConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaultConfig();
    const parsed = JSON.parse(raw) as Partial<VisualStudioConfig>;
    return {
      cinematicBackdropId:
        typeof parsed.cinematicBackdropId === 'string'
          ? parsed.cinematicBackdropId
          : 'auto',
      customBackdropDataUrl:
        typeof parsed.customBackdropDataUrl === 'string'
          ? parsed.customBackdropDataUrl
          : null,
      customCoverADataUrl:
        typeof parsed.customCoverADataUrl === 'string'
          ? parsed.customCoverADataUrl
          : null,
      customCoverBDataUrl:
        typeof parsed.customCoverBDataUrl === 'string'
          ? parsed.customCoverBDataUrl
          : null,
      surfaceTexture: isValidTexture(parsed.surfaceTexture)
        ? parsed.surfaceTexture
        : 'matte',
      spectrumStyle: isValidSpectrumStyle(parsed.spectrumStyle)
        ? parsed.spectrumStyle
        : 'mirror',
      glowIntensity: clampNum(parsed.glowIntensity, 0, 1.5, 0.46),
      panelOpacity: clampNum(parsed.panelOpacity, 0.55, 1.0, 0.94),
      stageDepth: clampNum(parsed.stageDepth, 0, 1.4, 0.42),
      animationSpeed: clampNum(parsed.animationSpeed, 0, 2.0, 0.72),
      webglEnabled:
        typeof parsed.webglEnabled === 'boolean' ? parsed.webglEnabled : false,
      colors: {
        panelBg: isHexColor(parsed.colors?.panelBg) ? parsed.colors!.panelBg! : null,
        sidebarBg: isHexColor(parsed.colors?.sidebarBg) ? parsed.colors!.sidebarBg! : null,
        deckAccentA: isHexColor(parsed.colors?.deckAccentA) ? parsed.colors!.deckAccentA! : null,
        deckAccentB: isHexColor(parsed.colors?.deckAccentB) ? parsed.colors!.deckAccentB! : null,
        buttonAccent: isHexColor(parsed.colors?.buttonAccent) ? parsed.colors!.buttonAccent! : null,
      },
    };
  } catch {
    return cloneDefaultConfig();
  }
}

export function saveVisualStudioConfig(config: VisualStudioConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Fallback: if custom image data URLs exceed localStorage quota, save settings without images
    try {
      const slim: VisualStudioConfig = {
        ...config,
        customBackdropDataUrl: null,
        customCoverADataUrl: null,
        customCoverBDataUrl: null,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
    } catch {
      // ignore storage quota errors
    }
  }
}

export function cloneDefaultConfig(): VisualStudioConfig {
  return {
    ...DEFAULT_VISUAL_STUDIO_CONFIG,
    colors: { ...DEFAULT_VISUAL_STUDIO_CONFIG.colors },
  };
}

function isValidTexture(v: unknown): v is SurfaceTextureId {
  return (
    v === 'matte' ||
    v === 'neon' ||
    v === 'metallic' ||
    v === 'glass' ||
    v === 'vinyl'
  );
}

function isValidSpectrumStyle(v: unknown): v is HeroSpectrumStyle {
  return v === 'bars' || v === 'wave' || v === 'radial' || v === 'mirror';
}

function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

export function hexToRgbTuple(hex: string): [number, number, number] | null {
  if (!isHexColor(hex)) return null;
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

export function resolveCinematicBackdropUrl(config: VisualStudioConfig): string | null {
  if (config.cinematicBackdropId === 'custom' && config.customBackdropDataUrl) {
    return config.customBackdropDataUrl;
  }
  if (config.cinematicBackdropId === 'auto') {
    return null;
  }
  const match = CINEMATIC_BACKDROPS.find((b) => b.id === config.cinematicBackdropId);
  return match ? match.url : null;
}

/**
 * Downscales an uploaded image file cleanly via offscreen canvas into a compact JPEG data URL
 * so custom covers & backdrops render fast at 120 FPS and fit safely inside localStorage.
 */
export function compressImageFileToDataUrl(
  file: File,
  maxDim: number,
  quality = 0.82
): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : null;
      if (!src) return resolve(null);
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(src);
        ctx.drawImage(img, 0, 0, w, h);
        try {
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch {
          resolve(src);
        }
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Applies all Visual Studio settings to the cockpit root in a single CSS variable pass
 * (zero synchronous layout reads, zero DOM rebuilds).
 */
export function applyVisualStudioToDom(
  container: HTMLElement,
  config: VisualStudioConfig,
  _themeId: ThemeId
): void {
  container.dataset.surfaceTexture = config.surfaceTexture;
  container.style.setProperty('--vs-glow', config.glowIntensity.toFixed(2));
  container.style.setProperty('--vs-panel-opacity', config.panelOpacity.toFixed(2));
  container.style.setProperty('--vs-depth', config.stageDepth.toFixed(2));
  container.style.setProperty('--vs-anim-speed', config.animationSpeed.toFixed(2));

  const { colors } = config;
  if (colors.panelBg) {
    container.style.setProperty('--vs-panel-custom', hexToRgba(colors.panelBg, config.panelOpacity));
    container.style.setProperty('--bg-surface', hexToRgba(colors.panelBg, config.panelOpacity));
  } else {
    container.style.removeProperty('--vs-panel-custom');
    container.style.removeProperty('--bg-surface');
  }

  if (colors.sidebarBg) {
    container.style.setProperty('--bg-sidebar', hexToRgba(colors.sidebarBg, Math.min(0.98, config.panelOpacity + 0.06)));
  } else {
    container.style.removeProperty('--bg-sidebar');
  }

  if (colors.deckAccentA) {
    container.style.setProperty('--deck-a', colors.deckAccentA);
    container.style.setProperty('--deck-a-dim', hexToRgba(colors.deckAccentA, 0.2));
  } else {
    container.style.removeProperty('--deck-a');
    container.style.removeProperty('--deck-a-dim');
  }

  if (colors.deckAccentB) {
    container.style.setProperty('--deck-b', colors.deckAccentB);
    container.style.setProperty('--deck-b-dim', hexToRgba(colors.deckAccentB, 0.2));
  } else {
    container.style.removeProperty('--deck-b');
    container.style.removeProperty('--deck-b-dim');
  }

  if (colors.buttonAccent) {
    container.style.setProperty('--vs-btn-accent', colors.buttonAccent);
    container.style.setProperty('--signal-green', colors.buttonAccent);
  } else {
    container.style.removeProperty('--vs-btn-accent');
    container.style.removeProperty('--signal-green');
  }

  // Update cinematic override backdrop layer if present
  const overrideLayer = container.querySelector<HTMLElement>('[data-bg-override="1"]');
  const resolvedUrl = resolveCinematicBackdropUrl(config);
  if (overrideLayer) {
    if (resolvedUrl) {
      overrideLayer.style.backgroundImage = `url("${resolvedUrl}")`;
      overrideLayer.classList.add('is-active');
    } else {
      overrideLayer.classList.remove('is-active');
    }
  }
}

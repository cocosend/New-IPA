/**
 * ARTSS DJ CREATOR — Native Metal 4/3 Jog Overlay Bridge (iOS Capacitor)
 *
 * Connects the PWA DJ console (`DjReleaseUI`) with the native `MetalJogHostView`
 * overlays hosted inside `MainViewController` (Option A Hybrid Architecture).
 * Gracefully no-ops on Web/PWA where `Capacitor.Plugins.ArtssNativeJog` is absent.
 */

import { getCapacitorRuntime } from './capacitorRuntime';

export type ShellThemeId = 'obsidian' | 'studio-light';

export type NativeMetalSkinFamily =
  | 'silverCarbon'
  | 'silkFlow'
  | 'miniDiscCollector'
  | 'miniDiscObsidian';

export interface NativeJogDeckRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
}

export interface NativeJogTelemetryEvent {
  readonly deck: 'A' | 'B';
  readonly isTouching: boolean;
  readonly isScratching: boolean;
  readonly zone: 'vinyl' | 'rim' | 'none';
  readonly angularVelocity: number;
  readonly pitchDelta: number;
  readonly deltaAngle: number;
  readonly dt: number;
}

interface ArtssNativeJogPluginLike {
  updateLayout(options: {
    readonly decks: {
      readonly A: NativeJogDeckRect;
      readonly B: NativeJogDeckRect;
    };
    readonly darkSurface: boolean;
  }): Promise<void>;
  syncPlayback(options: {
    readonly deck: 'A' | 'B';
    readonly isPlaying: boolean;
    readonly audioEnergy: number;
    readonly pitchDelta: number;
    readonly beatPhase: number;
  }): Promise<void>;
  setSkin(options: {
    readonly deck: 'A' | 'B' | 'BOTH';
    readonly family: NativeMetalSkinFamily;
    readonly variant: number;
  }): Promise<void>;
  setCustomAsset?(options: {
    readonly deck: 'A' | 'B' | 'BOTH';
    readonly assetPath: string;
  }): Promise<void>;
  setTheme(options: { readonly theme: ShellThemeId }): Promise<void>;
  setRotationLock?(options: { readonly locked: boolean }): Promise<{ readonly locked?: boolean }>;
  getStatus(): Promise<{
    readonly available?: boolean;
    readonly metal4?: boolean;
    readonly rotationLocked?: boolean;
    readonly buildInfo?: {
      readonly shortVersion?: string;
      readonly buildNumber?: string;
      readonly fingerprint?: string;
      readonly shortCommitSha?: string;
      readonly metalBackend?: string;
      readonly displayFps?: string;
      readonly bundleId?: string;
      readonly exactBadge?: string;
      readonly compactPill?: string;
      readonly passportSummary?: string;
    };
  }>;
}

export const NATIVE_METAL_SKIN_OPTIONS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly family: NativeMetalSkinFamily;
  readonly variant: number;
}> = [
  { id: 'sc-cyan', label: 'Silver Carbon A', family: 'silverCarbon', variant: 0 },
  { id: 'sc-crimson', label: 'Silver Carbon B', family: 'silverCarbon', variant: 1 },
  { id: 'silk-crimson', label: 'Silk Crimson', family: 'silkFlow', variant: 0 },
  { id: 'silk-uv', label: 'Silk Ultraviolet', family: 'silkFlow', variant: 1 },
  { id: 'md-obsidian', label: 'MD Obsidian Mono', family: 'miniDiscObsidian', variant: 0 },
  { id: 'md-frost', label: 'MD Crystal Frost', family: 'miniDiscCollector', variant: 0 },
  { id: 'md-gold', label: 'MD Gold Pro', family: 'miniDiscCollector', variant: 1 },
  { id: 'md-cobalt', label: 'MD Deep Cobalt', family: 'miniDiscCollector', variant: 2 },
  { id: 'md-uv74', label: 'MD Ultraviolet 74', family: 'miniDiscCollector', variant: 3 },
  { id: 'md-cyan', label: 'MD Cyber Cyan', family: 'miniDiscCollector', variant: 4 },
  { id: 'md-emerald', label: 'MD Acid Emerald', family: 'miniDiscCollector', variant: 5 },
  { id: 'md-tangerine', label: 'MD Solar Tangerine', family: 'miniDiscCollector', variant: 6 },
  { id: 'md-ruby', label: 'MD Ruby Crimson', family: 'miniDiscCollector', variant: 7 },
];

function getNativeJogPlugin(): ArtssNativeJogPluginLike | null {
  const cap = getCapacitorRuntime();
  if (!cap?.isNativePlatform?.() || !cap.Plugins) return null;
  const candidate = cap.Plugins.ArtssNativeJog as Partial<ArtssNativeJogPluginLike> | undefined;
  if (
    candidate &&
    typeof candidate.updateLayout === 'function' &&
    typeof candidate.syncPlayback === 'function' &&
    typeof candidate.setSkin === 'function' &&
    typeof candidate.setTheme === 'function'
  ) {
    return candidate as ArtssNativeJogPluginLike;
  }
  return null;
}

export class NativeJogBridge {
  private readonly plugin: ArtssNativeJogPluginLike | null;
  private lastLayoutSig = '';
  private lastSyncTime: Record<'A' | 'B', number> = { A: 0, B: 0 };
  private lastSyncSig: Record<'A' | 'B', string> = { A: '', B: '' };
  private listener: ((e: Event) => void) | null = null;

  constructor() {
    this.plugin = getNativeJogPlugin();
  }

  public get isAvailable(): boolean {
    return false;
  }

  public attachTelemetryListener(handler: (ev: NativeJogTelemetryEvent) => void): void {
    if (!this.isAvailable || !this.plugin || typeof window === 'undefined') return;
    if (this.listener) {
      window.removeEventListener('artssNativeJog', this.listener);
    }
    this.listener = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail ?? event;
      let parsed: unknown = detail;
      if (typeof detail === 'string') {
        try {
          parsed = JSON.parse(detail);
        } catch {
          return;
        }
      }
      if (!parsed || typeof parsed !== 'object') return;
      const obj = parsed as Partial<NativeJogTelemetryEvent>;
      if (obj.deck !== 'A' && obj.deck !== 'B') return;
      const rawDt = Number(obj.dt);
      handler({
        deck: obj.deck,
        isTouching: Boolean(obj.isTouching),
        isScratching: Boolean(obj.isScratching),
        zone: obj.zone === 'vinyl' || obj.zone === 'rim' ? obj.zone : 'none',
        angularVelocity: Number(obj.angularVelocity) || 0,
        pitchDelta: Number(obj.pitchDelta) || 0,
        deltaAngle: Number(obj.deltaAngle) || 0,
        dt: Number.isFinite(rawDt) && rawDt > 0 ? rawDt : 0.016,
      });
    };
    window.addEventListener('artssNativeJog', this.listener);
  }

  public detach(): void {
    if (this.listener && typeof window !== 'undefined') {
      window.removeEventListener('artssNativeJog', this.listener);
      this.listener = null;
    }
  }

  public updateLayout(
    deckA: NativeJogDeckRect,
    deckB: NativeJogDeckRect,
    darkSurface: boolean,
    force = false
  ): void {
    if (!this.isAvailable || !this.plugin) return;
    const sig = [
      Math.round(deckA.x),
      Math.round(deckA.y),
      Math.round(deckA.width),
      Math.round(deckA.height),
      deckA.visible ? 1 : 0,
      Math.round(deckB.x),
      Math.round(deckB.y),
      Math.round(deckB.width),
      Math.round(deckB.height),
      deckB.visible ? 1 : 0,
      darkSurface ? 1 : 0,
    ].join(',');
    if (!force && sig === this.lastLayoutSig) return;
    this.lastLayoutSig = sig;
    void this.plugin.updateLayout({
      decks: { A: deckA, B: deckB },
      darkSurface,
    });
  }

  public syncPlayback(
    deck: 'A' | 'B',
    isPlaying: boolean,
    audioEnergy: number,
    pitchDelta: number,
    beatPhase: number
  ): void {
    if (!this.isAvailable || !this.plugin) return;
    const eQ = Math.round(Math.max(0, Math.min(1, audioEnergy)) * 20);
    const pQ = Math.round(pitchDelta * 200);
    const bQ = isPlaying ? Math.round(beatPhase * 16) : 0;
    const sig = `${isPlaying ? 1 : 0}:${eQ}:${pQ}:${bQ}`;
    if (sig === this.lastSyncSig[deck]) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Always forward play/pause state transitions immediately; throttle continuous playing telemetry to ~8 Hz
    const prevPlaying = this.lastSyncSig[deck].startsWith('1:');
    if (isPlaying === prevPlaying && now - this.lastSyncTime[deck] < 125) return;
    this.lastSyncTime[deck] = now;
    this.lastSyncSig[deck] = sig;
    void this.plugin.syncPlayback({
      deck,
      isPlaying,
      audioEnergy,
      pitchDelta,
      beatPhase,
    });
  }

  public setSkin(
    deck: 'A' | 'B' | 'BOTH',
    family: NativeMetalSkinFamily,
    variant: number
  ): void {
    if (!this.isAvailable || !this.plugin) return;
    void this.plugin.setSkin({ deck, family, variant });
  }

  public setCustomAsset(deck: 'A' | 'B' | 'BOTH', assetPath: string): void {
    if (!this.isAvailable || !this.plugin || typeof this.plugin.setCustomAsset !== 'function') return;
    void this.plugin.setCustomAsset({ deck, assetPath });
  }

  public setTheme(theme: ShellThemeId): void {
    if (!this.plugin) return;
    void this.plugin.setTheme({ theme });
  }

  public async setRotationLock(locked: boolean): Promise<boolean> {
    if (!this.plugin || typeof this.plugin.setRotationLock !== 'function') return locked;
    try {
      const res = await this.plugin.setRotationLock({ locked });
      return Boolean(res?.locked ?? locked);
    } catch {
      return locked;
    }
  }

  public async getStatus(): Promise<{
    readonly available?: boolean;
    readonly metal4?: boolean;
    readonly rotationLocked?: boolean;
    readonly buildInfo?: {
      readonly shortVersion?: string;
      readonly buildNumber?: string;
      readonly fingerprint?: string;
      readonly shortCommitSha?: string;
      readonly metalBackend?: string;
      readonly displayFps?: string;
      readonly bundleId?: string;
      readonly exactBadge?: string;
      readonly compactPill?: string;
      readonly passportSummary?: string;
    };
  } | null> {
    if (!this.plugin || typeof this.plugin.getStatus !== 'function') return null;
    try {
      return await this.plugin.getStatus();
    } catch {
      return null;
    }
  }
}

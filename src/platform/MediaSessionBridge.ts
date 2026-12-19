/**
 * ARTSS DJ CREATOR — Lightweight Lock-Screen / Dynamic Island MediaSession Bridge (Step 16)
 *
 * Key invariants:
 * - Updates `navigator.mediaSession.metadata` & `playbackState` STRICTLY on track or play/pause changes
 *   (0 updates on rAF / 1.5s progress ticks).
 * - Artwork downscaled to square <= 192x192 px, strictly `image/jpeg` (0 `image/webp`),
 *   capped strictly at <= 48 KB (49,152 bytes). Temp canvas always flushed to 0x0.
 */

export const MEDIA_ARTWORK_MAX_PX = 192;
export const MEDIA_ARTWORK_MAX_BYTES = 48 * 1024; // 49,152 bytes

export interface MediaArtworkResult {
  readonly src: string;
  readonly mimeType: 'image/jpeg';
  readonly sizePx: number;
  readonly byteLength: number;
}

export interface MediaTrackMeta {
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  readonly album?: string;
  readonly artworkUrl?: string | null;
}

export interface MediaSessionCallbacks {
  readonly onPlay?: () => void;
  readonly onPause?: () => void;
  readonly onNext?: () => void;
  readonly onPrev?: () => void;
}

export interface MediaSessionLike {
  metadata: unknown;
  playbackState: 'none' | 'paused' | 'playing';
  setActionHandler(action: 'play' | 'pause' | 'nexttrack' | 'previoustrack', handler: (() => void) | null): void;
}

export interface ArtworkEncoderCanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): {
    drawImage(img: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
    clearRect(x: number, y: number, w: number, h: number): void;
  } | null;
  toDataURL(type: string, quality?: number): string;
}

export interface ArtworkEncoderDeps {
  readonly createCanvas?: (sizePx: number) => ArtworkEncoderCanvasLike;
  readonly createMetadata?: (init: {
    title: string;
    artist: string;
    album: string;
    artwork: ReadonlyArray<{ src: string; sizes: string; type: string }>;
  }) => unknown;
  readonly loadImage?: (url: string) => Promise<{ width: number; height: number } | null>;
}

export interface MediaSessionDiagnostics {
  readonly mediaSessionActive: boolean;
  readonly mediaArtworkBytes: number;
}

const JPEG_QUALITY_STEPS: readonly number[] = [0.82, 0.66, 0.5, 0.36];

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const b64 = dataUrl.slice(comma + 1);
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function defaultLoadImage(url: string): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function defaultCreateCanvas(sizePx: number): ArtworkEncoderCanvasLike {
  const c = document.createElement('canvas');
  c.width = sizePx;
  c.height = sizePx;
  return c as unknown as ArtworkEncoderCanvasLike;
}

function defaultCreateMetadata(init: {
  title: string;
  artist: string;
  album: string;
  artwork: ReadonlyArray<{ src: string; sizes: string; type: string }>;
}): unknown {
  if (typeof MediaMetadata === 'undefined') return init;
  return new MediaMetadata({
    title: init.title,
    artist: init.artist,
    album: init.album,
    artwork: [...init.artwork],
  });
}

/**
 * Prepares a SpringBoard-safe Lock-Screen JPEG artwork thumbnail:
 * - Square <= 192x192 px
 * - Strictly `image/jpeg` (never WebP)
 * - Byte budget <= 48 KB (iteratively reduces quality or skips cleanly)
 * - Always zeroes temp canvas backing store (`width = 0; height = 0`)
 */
export async function prepareMediaSessionArtwork(
  artworkUrl: string | null | undefined,
  deps: ArtworkEncoderDeps = {}
): Promise<MediaArtworkResult | null> {
  if (!artworkUrl) return null;
  const loadImage = deps.loadImage ?? defaultLoadImage;
  const createCanvas = deps.createCanvas ?? defaultCreateCanvas;

  let canvas: ArtworkEncoderCanvasLike | null = null;
  try {
    const img = await loadImage(artworkUrl);
    if (!img || img.width <= 0 || img.height <= 0) return null;

    const side = Math.min(img.width, img.height);
    const sx = Math.floor((img.width - side) * 0.5);
    const sy = Math.floor((img.height - side) * 0.5);
    const targetPx = Math.max(1, Math.min(MEDIA_ARTWORK_MAX_PX, Math.round(side)));

    canvas = createCanvas(targetPx);
    canvas.width = targetPx;
    canvas.height = targetPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, targetPx, targetPx);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, targetPx, targetPx);

    for (let i = 0; i < JPEG_QUALITY_STEPS.length; i++) {
      const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY_STEPS[i]);
      if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
        continue;
      }
      const bytes = estimateDataUrlBytes(dataUrl);
      if (bytes > 0 && bytes <= MEDIA_ARTWORK_MAX_BYTES) {
        return {
          src: dataUrl,
          mimeType: 'image/jpeg',
          sizePx: targetPx,
          byteLength: bytes,
        };
      }
    }
    return null;
  } catch {
    // Graceful skip on CORS / decode errors
    return null;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

export class MediaSessionBridge {
  private readonly mediaSession: MediaSessionLike | null;
  private readonly deps: ArtworkEncoderDeps;
  private readonly callbacks: MediaSessionCallbacks;

  private lastTrackKey = '';
  private lastPlaybackState: 'none' | 'paused' | 'playing' = 'none';
  private lastArtworkBytes = 0;
  private updateCountVal = 0;
  private metaToken = 0;
  private disposed = false;

  constructor(
    callbacks: MediaSessionCallbacks = {},
    options: { mediaSession?: MediaSessionLike | null; encoderDeps?: ArtworkEncoderDeps } = {}
  ) {
    this.callbacks = callbacks;
    this.deps = options.encoderDeps ?? {};
    const defaultMs =
      typeof navigator !== 'undefined' && 'mediaSession' in navigator
        ? ((navigator as unknown as { mediaSession?: MediaSessionLike }).mediaSession ?? null)
        : null;
    this.mediaSession = options.mediaSession !== undefined ? options.mediaSession : defaultMs;
    this.bindActionHandlers();
  }

  public get updateCount(): number {
    return this.updateCountVal;
  }

  public getDiagnostics(): MediaSessionDiagnostics {
    return {
      mediaSessionActive: this.mediaSession !== null && !this.disposed,
      mediaArtworkBytes: this.lastArtworkBytes,
    };
  }

  private bindActionHandlers(): void {
    if (!this.mediaSession) return;
    const safeBind = (
      action: 'play' | 'pause' | 'nexttrack' | 'previoustrack',
      handler: (() => void) | null
    ) => {
      try {
        this.mediaSession?.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported actions
      }
    };
    safeBind('play', this.callbacks.onPlay ? () => this.callbacks.onPlay?.() : null);
    safeBind('pause', this.callbacks.onPause ? () => this.callbacks.onPause?.() : null);
    safeBind('nexttrack', this.callbacks.onNext ? () => this.callbacks.onNext?.() : null);
    safeBind('previoustrack', this.callbacks.onPrev ? () => this.callbacks.onPrev?.() : null);
  }

  /**
   * Syncs lock-screen metadata & playback state STRICTLY on change (0 updates on progress ticks).
   */
  public syncState(track: MediaTrackMeta | null, playing: boolean): void {
    if (this.disposed || !this.mediaSession) return;

    const nextPlayState: 'none' | 'paused' | 'playing' = !track
      ? 'none'
      : playing
        ? 'playing'
        : 'paused';
    const nextTrackKey = track
      ? `${track.trackId}|${track.title}|${track.artist}|${track.artworkUrl ?? ''}`
      : '';

    const playChanged = nextPlayState !== this.lastPlaybackState;
    const trackChanged = nextTrackKey !== this.lastTrackKey;
    if (!playChanged && !trackChanged) {
      return;
    }

    if (playChanged) {
      this.lastPlaybackState = nextPlayState;
      this.mediaSession.playbackState = nextPlayState;
      this.updateCountVal++;
    }

    if (trackChanged) {
      this.lastTrackKey = nextTrackKey;
      const myToken = ++this.metaToken;
      if (!track) {
        this.lastArtworkBytes = 0;
        this.mediaSession.metadata = null;
        this.updateCountVal++;
        return;
      }

      const createMeta = this.deps.createMetadata ?? defaultCreateMetadata;
      const album = track.album ?? 'ARTSS DJ CREATOR';
      this.mediaSession.metadata = createMeta({
        title: track.title || 'ARTSS DJ',
        artist: track.artist || 'Live Mix',
        album,
        artwork: [],
      });
      this.lastArtworkBytes = 0;
      this.updateCountVal++;

      if (track.artworkUrl) {
        void prepareMediaSessionArtwork(track.artworkUrl, this.deps).then((art) => {
          if (this.disposed || myToken !== this.metaToken || !this.mediaSession || !art) {
            return;
          }
          this.lastArtworkBytes = art.byteLength;
          this.mediaSession.metadata = createMeta({
            title: track.title || 'ARTSS DJ',
            artist: track.artist || 'Live Mix',
            album,
            artwork: [
              {
                src: art.src,
                sizes: `${art.sizePx}x${art.sizePx}`,
                type: art.mimeType,
              },
            ],
          });
          this.updateCountVal++;
        });
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.metaToken++;
    if (!this.mediaSession) return;
    for (const action of ['play', 'pause', 'nexttrack', 'previoustrack'] as const) {
      try {
        this.mediaSession.setActionHandler(action, null);
      } catch {
        // Safe cleanup
      }
    }
    this.lastArtworkBytes = 0;
  }
}

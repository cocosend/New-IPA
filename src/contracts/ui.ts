/**
 * ARTSS DJ CREATOR — Strict Canvas 2D UI, Theme Accent & Input Contracts (Step 1 of 15)
 *
 * Pure zero-dependency TypeScript contracts.
 * 0 `any`, 0 DOM-element leakage, 0 circular dependencies.
 */

import type { DeckId, EqBand, QuantizeDivision } from './audio';
import type { PhraseSlot, WaveformMipmap3Band } from './mir';

/** Strictly 2 bottom tabs in the modernized ultra-minimalist UI: EQ & ФРАЗЫ. */
export type BottomTabId = 'eq' | 'phrases';

export type CanvasRenderMode = 'offscreen_worker' | 'main_thread_fallback';

export type CanvasSurfaceRole = 'waveform' | 'jog';

export type ArtworkSourceKind = 'creator_print' | 'user_photo' | 'skin_pack';

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface ExtractedThemeAccent {
  readonly hex: string;
  readonly rgb: RgbColor;
  readonly contrastRatio: number;
  readonly clampedForWCAG: boolean;
  readonly isNeutralFallback: boolean;
  readonly onAccentHex: '#0A0A0C' | '#FFFFFF';
  readonly dimRgba: string;
  readonly glowRgba: string;
  readonly sourceKind?: ArtworkSourceKind;
}

export const DEFAULT_NEUTRAL_ACCENT: ExtractedThemeAccent = {
  hex: '#E4E4E8',
  rgb: { r: 228, g: 228, b: 232 },
  contrastRatio: 15.6,
  clampedForWCAG: false,
  isNeutralFallback: true,
  onAccentHex: '#0A0A0C',
  dimRgba: 'rgba(228, 228, 232, 0.22)',
  glowRgba: 'rgba(228, 228, 232, 0.35)',
  sourceKind: 'creator_print',
};

/**
 * Structural interface matching native `ImageBitmap` and headless test mocks
 * so GPU bitmap lifetime (`close()`) can be enforced strictly without `any`.
 */
export interface CanvasArtworkLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface HotCueMarker {
  readonly index: number;
  readonly timeSec: number;
  readonly label?: string;
  readonly colorHex?: string;
}

export interface WaveformOverlayMarkers {
  readonly bpm: number;
  readonly beatOffsetSec: number;
  readonly firstDownbeatSec: number;
  readonly loopActive: boolean;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly cuePointSec: number | null;
  readonly hotCues: readonly HotCueMarker[];
  readonly phraseSlots: readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] | null;
  readonly activePhraseSlotIndex: 0 | 1 | 2 | 3 | null;
  readonly queuedPhraseSlotIndex: 0 | 1 | 2 | 3 | null;
}

/**
 * Anchor-only transport state synchronized across main thread <-> render worker.
 * Eliminates 60 Hz postMessage playhead spam: painter extrapolates exact track
 * time locally using `performance.timeOrigin + performance.now()` and output latency.
 */
export interface TransportRenderAnchor {
  readonly hasTrack: boolean;
  readonly isPlaying: boolean;
  readonly anchorTrackSec: number;
  /** Epoch-aligned monotonic timestamp in ms (`performance.timeOrigin + performance.now()`). */
  readonly anchorEpochMs: number;
  readonly playbackRate: number;
  readonly durationSec: number;
  readonly outputLatencySec: number;
  readonly loopActive: boolean;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly isInteracting: boolean;
  readonly isTouchingPlatter: boolean;
  readonly isRimBending: boolean;
  readonly jogVisualOffsetRad: number;
  readonly hasActiveAnimation: boolean;
}

export interface DeckRenderSnapshot {
  readonly deckId: DeckId;
  readonly hasTrack: boolean;
  readonly isPlaying: boolean;
  readonly playheadSec: number;
  readonly durationSec: number;
  readonly platterAngleRad: number;
  readonly platterAngularVelocity: number;
  readonly bpm: number;
  readonly peakLevel: number;
  readonly lowEnergy: number;
  readonly midEnergy: number;
  readonly highEnergy: number;
  readonly isScratching: boolean;
  readonly isRimBending: boolean;
  readonly accent: ExtractedThemeAccent;
  readonly phraseSlots: readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] | null;
}

export type RendererCommand =
  | {
      readonly type: 'PROBE_2D';
    }
  | {
      readonly type: 'INIT';
      readonly deckId: DeckId;
      readonly role: CanvasSurfaceRole;
      readonly canvas: OffscreenCanvas;
      readonly widthCss: number;
      readonly heightCss: number;
      readonly dpr: number;
      readonly accent?: ExtractedThemeAccent;
    }
  | {
      readonly type: 'RESIZE';
      readonly widthCss: number;
      readonly heightCss: number;
      readonly dpr: number;
    }
  | {
      readonly type: 'SET_WAVEFORM';
      readonly waveform: WaveformMipmap3Band | null;
    }
  | {
      readonly type: 'SET_OVERLAYS';
      readonly overlays: WaveformOverlayMarkers | null;
    }
  | {
      readonly type: 'SET_ARTWORK';
      readonly bitmap: CanvasArtworkLike | null;
    }
  | {
      readonly type: 'SET_TRANSPORT_ANCHOR';
      readonly anchor: TransportRenderAnchor;
    }
  | {
      readonly type: 'SET_ACCENT';
      readonly accent: ExtractedThemeAccent;
    }
  | {
      readonly type: 'SET_VISIBILITY';
      readonly hidden: boolean;
    }
  | {
      readonly type: 'DISPOSE';
    };

export interface CanvasWorkerProbeResultMessage {
  readonly type: 'PROBE_RESULT';
  readonly supported: boolean;
}

export interface CanvasWorkerStatsMessage {
  readonly type: 'STATS';
  readonly fps: number;
  readonly droppedFrames: number;
  readonly frameCount: number;
  readonly sleeping: boolean;
  readonly mode: CanvasRenderMode;
}

export interface CanvasWorkerErrorMessage {
  readonly type: 'ERROR';
  readonly message: string;
}

export type CanvasWorkerOutboundMessage =
  | CanvasWorkerProbeResultMessage
  | CanvasWorkerStatsMessage
  | CanvasWorkerErrorMessage;

export interface CanvasHostDiagnostics {
  readonly deckId: DeckId;
  readonly role: CanvasSurfaceRole;
  readonly mode: CanvasRenderMode;
  readonly mounted: boolean;
  readonly disposed: boolean;
  readonly hidden: boolean;
  readonly sleeping: boolean;
  readonly dpr: number;
  readonly widthCss: number;
  readonly heightCss: number;
  readonly fps: number;
  readonly droppedFrames: number;
  readonly frameCount: number;
  readonly anchorUpdatesSent: number;
  readonly hasArtwork: boolean;
}

export type PointerControlId =
  | `jog:${DeckId}`
  | `eq:${DeckId}:${EqBand}`
  | `eq-kill:${DeckId}:${EqBand}`
  | `eq-mode:${DeckId}`
  | `fader:${DeckId}`
  | `pitch:${DeckId}`
  | `phrase:${DeckId}:${0 | 1 | 2 | 3}`
  | `phrase-pad:${DeckId}:${0 | 1 | 2 | 3}`
  | `phrase-pin:${DeckId}:${0 | 1 | 2 | 3}`
  | `phrase-alt:${DeckId}:${0 | 1 | 2 | 3}`
  | `phrase-nudge:${DeckId}:${0 | 1 | 2 | 3}:${'prev' | 'next'}`
  | `phrase-len:${DeckId}:${0 | 1 | 2 | 3}:${2 | 4 | 8}`
  | `phrase-mode:${DeckId}:${0 | 1 | 2 | 3}`
  | `phrase-loop:${DeckId}:${0 | 1 | 2 | 3}`
  | `quantize:${QuantizeDivision}`
  | 'phrase-ducking'
  | 'phrase-sub-protect'
  | 'crossfader';

export type HapticEventType =
  | 'eq_center_detent'
  | 'eq_kill_toggle'
  | 'crossfader_center'
  | 'pitch_zero_detent'
  | 'phrase_trigger'
  | 'phrase_pin'
  | 'jog_touch'
  | 'quantize_snap'
  | 'bass_swap';

export interface UiQuantizeState {
  readonly enabled: boolean;
  readonly division: QuantizeDivision;
}

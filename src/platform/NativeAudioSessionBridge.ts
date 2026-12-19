/**
 * ARTSS DJ CREATOR — Dual-Circuit AVAudioSession + navigator.audioSession Bridge (Step 16)
 *
 * Coordinates native iOS `ArtssAudioSession` (when running in Capacitor iOS) with
 * Safari / WKWebView `navigator.audioSession` (iOS 16.4+):
 * - `beginIosAudioPlaybackPrep()` uses a 450 ms timeout and monotonic token so audio startup
 *   never hangs while switching host `.playback` and `navigator.audioSession.type = 'playback'`
 *   STRICTLY BEFORE Web Audio unpauses.
 * - `syncSessionState({ playing, inBackground })` fires native IPC ONLY when state changes
 *   (0 IPC calls on progress ticks).
 * - Delayed 4-second background release with automatic cancellation if playback resumes.
 * - Handles `interruption`, `routeChange` (`oldDeviceUnavailable` -> pause), and `mediaServicesReset`.
 */

import {
  getCapacitorPlugin,
  isNativeIosCapacitor,
  type CapacitorPluginListenerHandle,
  type NativeAudioSessionPluginLike,
} from './capacitorRuntime';

export type AudioSessionMode =
  | 'ambient_parked'
  | 'playback_active'
  | 'playback_warm'
  | 'background_release_pending'
  | 'interrupted';

export interface NavigatorAudioSessionLike {
  type: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';
}

export interface NativeAudioSessionCallbacks {
  onPauseRequired?: (reason: 'interruption' | 'route_unavailable') => void;
  onResumeSuggested?: () => void;
  onMediaServicesReset?: () => void;
}

export interface NativeAudioSessionOptions {
  readonly isNativeIos?: boolean;
  readonly plugin?: NativeAudioSessionPluginLike | null;
  readonly navigatorAudioSession?: NavigatorAudioSessionLike | null;
  readonly prepTimeoutMs?: number;
  readonly backgroundReleaseMs?: number;
  readonly callbacks?: NativeAudioSessionCallbacks;
}

export interface NativeAudioSessionDiagnostics {
  readonly audioSessionState: AudioSessionMode;
  readonly audioSessionApiAvailable: boolean;
  readonly nativeIpcCount: number;
  readonly interruptionsHandled: number;
  readonly routeChangesHandled: number;
}

export const AUDIO_SESSION_PREP_TIMEOUT_MS = 450;
export const BACKGROUND_RELEASE_DELAY_MS = 4000;

function readNavigatorAudioSession(): NavigatorAudioSessionLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as unknown as { audioSession?: NavigatorAudioSessionLike };
  return nav.audioSession ?? null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

export class NativeAudioSessionBridge {
  private readonly isNativeIos: boolean;
  private readonly plugin: NativeAudioSessionPluginLike | null;
  private readonly navSession: NavigatorAudioSessionLike | null;
  private readonly prepTimeoutMs: number;
  private readonly backgroundReleaseMs: number;
  private readonly callbacks: NativeAudioSessionCallbacks;

  private stateVal: AudioSessionMode = 'ambient_parked';
  private generationToken = 0;
  private lastSyncedPlaying: boolean | null = null;
  private lastSyncedInBackground: boolean | null = null;
  private bgReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeIpcCountVal = 0;
  private interruptionsHandledVal = 0;
  private routeChangesHandledVal = 0;
  private listenerHandles: CapacitorPluginListenerHandle[] = [];
  private disposed = false;

  constructor(options: NativeAudioSessionOptions = {}) {
    this.isNativeIos = options.isNativeIos ?? isNativeIosCapacitor();
    this.plugin =
      options.plugin !== undefined
        ? options.plugin
        : this.isNativeIos
          ? getCapacitorPlugin<NativeAudioSessionPluginLike>('ArtssAudioSession')
          : null;
    this.navSession =
      options.navigatorAudioSession !== undefined
        ? options.navigatorAudioSession
        : readNavigatorAudioSession();
    this.prepTimeoutMs = options.prepTimeoutMs ?? AUDIO_SESSION_PREP_TIMEOUT_MS;
    this.backgroundReleaseMs = options.backgroundReleaseMs ?? BACKGROUND_RELEASE_DELAY_MS;
    this.callbacks = options.callbacks ?? {};

    this.attachNativeListeners();
    if (this.navSession) {
      try {
        this.navSession.type = 'ambient';
      } catch {
        // Ignore read-only environments safely
      }
    }
  }

  public get state(): AudioSessionMode {
    return this.stateVal;
  }

  public getDiagnostics(): NativeAudioSessionDiagnostics {
    return {
      audioSessionState: this.stateVal,
      audioSessionApiAvailable: this.navSession !== null || this.plugin !== null,
      nativeIpcCount: this.nativeIpcCountVal,
      interruptionsHandled: this.interruptionsHandledVal,
      routeChangesHandled: this.routeChangesHandledVal,
    };
  }

  private cancelPendingBackgroundRelease(): void {
    if (this.bgReleaseTimer !== null) {
      clearTimeout(this.bgReleaseTimer);
      this.bgReleaseTimer = null;
    }
  }

  private setNavigatorSessionType(type: NavigatorAudioSessionLike['type']): void {
    if (!this.navSession) return;
    try {
      this.navSession.type = type;
    } catch {
      // Safe no-op on restricted web runtimes
    }
  }

  private attachNativeListeners(): void {
    if (!this.plugin || typeof this.plugin.addListener !== 'function') return;

    const recordHandle = (
      maybePromise: Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle
    ): void => {
      if (maybePromise && typeof (maybePromise as Promise<CapacitorPluginListenerHandle>).then === 'function') {
        void (maybePromise as Promise<CapacitorPluginListenerHandle>).then(
          (handle) => {
            if (this.disposed) {
              void handle.remove();
            } else {
              this.listenerHandles.push(handle);
            }
          },
          () => {
            // Safe ignore
          }
        );
      } else if (maybePromise && typeof (maybePromise as CapacitorPluginListenerHandle).remove === 'function') {
        this.listenerHandles.push(maybePromise as CapacitorPluginListenerHandle);
      }
    };

    try {
      recordHandle(
        this.plugin.addListener('interruption', (payload) => {
          if (this.disposed) return;
          this.interruptionsHandledVal++;
          if (payload.type === 'began') {
            this.cancelPendingBackgroundRelease();
            this.generationToken++;
            this.stateVal = 'interrupted';
            this.lastSyncedPlaying = false;
            this.callbacks.onPauseRequired?.('interruption');
          } else if (payload.type === 'ended') {
            this.stateVal = payload.shouldResume ? 'playback_warm' : 'ambient_parked';
            if (payload.shouldResume) {
              this.callbacks.onResumeSuggested?.();
            }
          }
        })
      );

      recordHandle(
        this.plugin.addListener('routeChange', (payload) => {
          if (this.disposed) return;
          this.routeChangesHandledVal++;
          if (payload.reason === 'oldDeviceUnavailable' || payload.shouldPause) {
            this.callbacks.onPauseRequired?.('route_unavailable');
          }
        })
      );

      recordHandle(
        this.plugin.addListener('mediaServicesReset', () => {
          if (this.disposed) return;
          this.cancelPendingBackgroundRelease();
          this.generationToken++;
          this.stateVal = 'ambient_parked';
          this.lastSyncedPlaying = null;
          this.lastSyncedInBackground = null;
          this.callbacks.onMediaServicesReset?.();
        })
      );
    } catch {
      // Zero-throw fallback if plugin doesn't support listeners
    }
  }

  /**
   * Prepares dual-circuit audio session STRICTLY BEFORE unpausing Web Audio:
   * 1. Switches native host AVAudioSession to exclusive `.playback` (450 ms bounded wait).
   * 2. Switches `navigator.audioSession.type = 'playback'`.
   * Zero-throw fallback in ordinary web browsers.
   */
  public async beginIosAudioPlaybackPrep(): Promise<boolean> {
    if (this.disposed) return false;
    this.cancelPendingBackgroundRelease();
    const token = ++this.generationToken;

    if (this.isNativeIos && this.plugin) {
      this.nativeIpcCountVal++;
      await withTimeout(this.plugin.beginPlayback(), this.prepTimeoutMs);
    }
    if (this.disposed || token !== this.generationToken) {
      return false;
    }

    this.setNavigatorSessionType('playback');
    this.stateVal = 'playback_active';
    this.lastSyncedPlaying = true;
    this.lastSyncedInBackground = false;
    return true;
  }

  /**
   * Syncs playing / background state strictly on transitions (0 IPC on progress ticks).
   */
  public syncSessionState(params: { readonly playing: boolean; readonly inBackground: boolean }): void {
    if (this.disposed) return;
    if (
      this.lastSyncedPlaying === params.playing &&
      this.lastSyncedInBackground === params.inBackground
    ) {
      return;
    }
    this.lastSyncedPlaying = params.playing;
    this.lastSyncedInBackground = params.inBackground;
    this.cancelPendingBackgroundRelease();
    const token = ++this.generationToken;

    if (params.playing) {
      this.setNavigatorSessionType('playback');
      this.stateVal = 'playback_active';
      if (this.isNativeIos && this.plugin) {
        this.nativeIpcCountVal++;
        void this.plugin.beginPlayback().catch(() => {
          // Non-fatal fallback
        });
      }
      return;
    }

    if (!params.inBackground) {
      // Keep session warm in foreground so next play avoids self-interruption
      this.stateVal = 'playback_warm';
      if (this.isNativeIos && this.plugin) {
        this.nativeIpcCountVal++;
        void this.plugin.pausePlayback({ inBackground: false }).catch(() => {
          // Non-fatal fallback
        });
      }
      return;
    }

    // Background pause: schedule 4-second delayed release (cancelled on rapid resume)
    this.stateVal = 'background_release_pending';
    if (this.isNativeIos && this.plugin) {
      this.nativeIpcCountVal++;
      void this.plugin.pausePlayback({ inBackground: true }).catch(() => {
        // Non-fatal fallback
      });
    }
    this.bgReleaseTimer = setTimeout(() => {
      this.bgReleaseTimer = null;
      if (this.disposed || token !== this.generationToken) return;
      this.setNavigatorSessionType('ambient');
      this.stateVal = 'ambient_parked';
    }, this.backgroundReleaseMs);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPendingBackgroundRelease();
    this.generationToken++;
    const handles = this.listenerHandles;
    this.listenerHandles = [];
    for (let i = 0; i < handles.length; i++) {
      try {
        void handles[i].remove();
      } catch {
        // Ignore cleanup failures
      }
    }
  }
}

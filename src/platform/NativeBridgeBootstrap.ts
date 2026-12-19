/**
 * ARTSS DJ CREATOR — Unified Native Bridge Bootstrap (Steps 16 & 17)
 *
 * Single startup point connecting:
 * - `ArtssHaptics` -> `registerNativeHapticsBridge()` (Step 15 hook) on native iOS only
 * - `NativeAudioSessionBridge` (dual-circuit AVAudioSession + navigator.audioSession)
 * - `MediaSessionBridge` (Lock-Screen / Dynamic Island metadata & <= 48 KB JPEG artwork)
 * - `NativeCrateBridge` (`ArtssLocalCrate` + zero-base64 `artss-crate://` streaming)
 * - `createNativeSkinStoreAdapter()` -> `JogSkinManager.registerNativeSkinStore()` (Step 13)
 * - `createNativeRecorderSinkFactory()` -> `LiveSetRecorder.registerNativeSinkFactory()` (Step 12)
 * - `SessionPersistenceBridge` (`Documents/Session/session.json` / `localStorage` fallback)
 *
 * Degrades cleanly to zero-error Web mode when `Capacitor.isNativePlatform()` is false.
 */

import type { NativeRecorderSinkFactory } from '../audio/LiveSetRecorder';
import {
  registerNativeHapticsBridge,
  type HapticStyle,
  type NativeHapticsBridge,
} from '../ui/platform/HapticsService';
import { registerNativeSkinStore } from '../ui/skins/JogSkinManager';
import {
  getCapacitorPlatform,
  getCapacitorPlugin,
  isCapacitorNativePlatform,
  isNativeIosCapacitor,
  type CapacitorRuntimeLike,
  type NativeAudioSessionPluginLike,
  type NativeCrateTrackItem,
  type NativeHapticsPluginLike,
  type NativeLocalCratePluginLike,
  type NativeStoragePluginLike,
} from './capacitorRuntime';
import {
  NativeAudioSessionBridge,
  type AudioSessionMode,
  type NativeAudioSessionCallbacks,
  type NavigatorAudioSessionLike,
} from './NativeAudioSessionBridge';
import {
  MediaSessionBridge,
  type MediaSessionCallbacks,
  type MediaSessionLike,
} from './MediaSessionBridge';
import { NativeCrateBridge } from './NativeCrateBridge';
import {
  createNativeRecorderSinkFactory,
  createNativeSkinStoreAdapter,
} from './NativeStorageAdapters';
import { SessionPersistenceBridge } from './SessionPersistenceBridge';

export interface NativeBridgeDiagnostics {
  readonly isNativePlatform: boolean;
  readonly platform: string;
  readonly audioSessionState: AudioSessionMode;
  readonly audioSessionApiAvailable: boolean;
  readonly nativeIpcCount: number;
  readonly interruptionsHandled: number;
  readonly routeChangesHandled: number;
  readonly mediaSessionActive: boolean;
  readonly mediaArtworkBytes: number;
  readonly crateFolderLinked: boolean;
  readonly crateTrackCount: number;
  readonly nativeSkinStoreActive: boolean;
  readonly nativeRecorderSinkActive: boolean;
  readonly sessionHydrated: boolean;
  readonly sessionSaveCount: number;
}

export interface NativeBridgeBootstrapOptions {
  readonly capacitor?: CapacitorRuntimeLike | null;
  readonly audioSessionCallbacks?: NativeAudioSessionCallbacks;
  readonly mediaSessionCallbacks?: MediaSessionCallbacks;
  readonly navigatorAudioSession?: NavigatorAudioSessionLike | null;
  readonly mediaSession?: MediaSessionLike | null;
  readonly registerNativeRecorderSinkFactory?: (factory: NativeRecorderSinkFactory | null) => void;
  readonly onCrateTracksUpdated?: (
    folderName: string,
    tracks: ReadonlyArray<NativeCrateTrackItem>
  ) => void;
  readonly bindSessionLifecycleEvents?: boolean;
  readonly webSessionStorage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

function createCapacitorHapticsAdapter(plugin: NativeHapticsPluginLike): NativeHapticsBridge {
  let supportedCache = true;
  void plugin.isSupported().then(
    (res) => {
      supportedCache = Boolean(res?.supported);
    },
    () => {
      supportedCache = false;
    }
  );
  return {
    isSupported: () => supportedCache,
    prepare: (style: HapticStyle) => {
      void plugin.prepare({ style }).catch(() => {
        // Non-fatal
      });
    },
    impact: (style: HapticStyle) => {
      void plugin.impact({ style }).catch(() => {
        // Non-fatal
      });
    },
  };
}

export class NativeBridgeBootstrap {
  public readonly isNativePlatform: boolean;
  public readonly platform: string;
  public readonly isNativeIos: boolean;
  public readonly audioSession: NativeAudioSessionBridge;
  public readonly mediaSession: MediaSessionBridge;
  public readonly crate: NativeCrateBridge;
  public readonly session: SessionPersistenceBridge;

  private readonly recorderHook?: (factory: NativeRecorderSinkFactory | null) => void;
  private registeredHaptics = false;
  private registeredSkinStore = false;
  private registeredRecorderSink = false;
  private disposed = false;

  constructor(options: NativeBridgeBootstrapOptions = {}) {
    const cap = options.capacitor;
    this.isNativePlatform = isCapacitorNativePlatform(cap);
    this.platform = getCapacitorPlatform(cap);
    this.isNativeIos = isNativeIosCapacitor(cap);
    this.recorderHook = options.registerNativeRecorderSinkFactory;

    // 1. Wire native ArtssHaptics plugin into Step 15 HapticsService strictly on native iOS
    if (this.isNativeIos) {
      const hapticsPlugin = getCapacitorPlugin<NativeHapticsPluginLike>('ArtssHaptics', cap);
      if (hapticsPlugin) {
        registerNativeHapticsBridge(createCapacitorHapticsAdapter(hapticsPlugin));
        this.registeredHaptics = true;
      }
    }

    // 2. Wire dual-circuit AVAudioSession + navigator.audioSession
    const audioPlugin = this.isNativeIos
      ? getCapacitorPlugin<NativeAudioSessionPluginLike>('ArtssAudioSession', cap)
      : null;

    this.audioSession = new NativeAudioSessionBridge({
      isNativeIos: this.isNativeIos,
      plugin: audioPlugin,
      navigatorAudioSession: options.navigatorAudioSession,
      callbacks: options.audioSessionCallbacks,
    });

    // 3. Wire lightweight MediaSession bridge
    this.mediaSession = new MediaSessionBridge(options.mediaSessionCallbacks, {
      mediaSession: options.mediaSession,
    });

    // 4. Wire zero-base64 LocalCratePlugin (`artss-crate://`)
    const cratePlugin = this.isNativeIos
      ? getCapacitorPlugin<NativeLocalCratePluginLike>('ArtssLocalCrate', cap)
      : null;

    this.crate = new NativeCrateBridge({
      isNativeIos: this.isNativeIos,
      plugin: cratePlugin,
      capacitor: cap,
      onTracksUpdated: options.onCrateTracksUpdated,
    });

    // 5. Wire durable native Documents/Skins & Documents/Recordings adapters strictly on native iOS
    const storagePlugin = this.isNativeIos
      ? getCapacitorPlugin<NativeStoragePluginLike>('ArtssNativeStorage', cap)
      : null;

    if (this.isNativeIos && storagePlugin) {
      registerNativeSkinStore(createNativeSkinStoreAdapter(storagePlugin));
      this.registeredSkinStore = true;

      if (this.recorderHook) {
        this.recorderHook(createNativeRecorderSinkFactory(storagePlugin));
        this.registeredRecorderSink = true;
      }
    }

    // 6. Wire atomic session persistence (`Documents/Session/session.json` / `localStorage`)
    this.session = new SessionPersistenceBridge({
      isNativeIos: this.isNativeIos,
      plugin: storagePlugin,
      bindLifecycleEvents: options.bindSessionLifecycleEvents,
      webStorage: options.webSessionStorage,
    });
  }

  public getDiagnostics(): NativeBridgeDiagnostics {
    const aDiag = this.audioSession.getDiagnostics();
    const mDiag = this.mediaSession.getDiagnostics();
    const cDiag = this.crate.getDiagnostics();
    const sDiag = this.session.getDiagnostics();
    return {
      isNativePlatform: this.isNativePlatform,
      platform: this.platform,
      audioSessionState: aDiag.audioSessionState,
      audioSessionApiAvailable: aDiag.audioSessionApiAvailable,
      nativeIpcCount: aDiag.nativeIpcCount,
      interruptionsHandled: aDiag.interruptionsHandled,
      routeChangesHandled: aDiag.routeChangesHandled,
      mediaSessionActive: mDiag.mediaSessionActive,
      mediaArtworkBytes: mDiag.mediaArtworkBytes,
      crateFolderLinked: cDiag.crateFolderLinked,
      crateTrackCount: cDiag.crateTrackCount,
      nativeSkinStoreActive: this.registeredSkinStore,
      nativeRecorderSinkActive: this.registeredRecorderSink,
      sessionHydrated: sDiag.sessionHydrated,
      sessionSaveCount: sDiag.sessionSaveCount,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.audioSession.dispose();
    this.mediaSession.dispose();
    this.crate.dispose();
    this.session.dispose();
    if (this.registeredHaptics) {
      registerNativeHapticsBridge(null);
      this.registeredHaptics = false;
    }
    if (this.registeredSkinStore) {
      registerNativeSkinStore(null);
      this.registeredSkinStore = false;
    }
    if (this.registeredRecorderSink) {
      this.recorderHook?.(null);
      this.registeredRecorderSink = false;
    }
  }
}

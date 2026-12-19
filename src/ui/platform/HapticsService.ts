/**
 * ARTSS DJ CREATOR — Native Taptic Engine Haptics Service (Step 15)
 *
 * Platform-bridge contract ready for Swift Capacitor plugin in Step 16
 * (`UIImpactFeedbackGenerator(style:view:)`, replacing deprecated `init(style:)` in iOS 27).
 * - Zero-throw no-op fallback on Web / Desktop / iPad without Taptic Engine.
 * - `prepare(style)` invoked proactively on `pointerdown` to eliminate cold-start latency.
 * - Per-style cooldown (>= 55 ms) prevents Taptic spam during rim bends & fader drags.
 * - `rigid` (BASS_SWAP) is STRICTLY suppressed when `document.hidden === true`.
 */

export type HapticStyle = 'light' | 'medium' | 'rigid' | 'soft';

export interface NativeHapticsBridge {
  /** Pre-warms `UIImpactFeedbackGenerator(style:view:).prepare()` ahead of impact. */
  prepare(style: HapticStyle): void;
  /** Fires tactile impact pulse. */
  impact(style: HapticStyle): void;
  /** Returns true when hardware Taptic Engine is available on device. */
  isSupported(): boolean;
}

export interface HapticsDiagnostics {
  readonly enabled: boolean;
  readonly backend: 'native' | 'noop';
  readonly preparedCount: number;
  readonly impactCount: number;
  readonly suppressedCount: number;
}

export interface HapticsServiceOptions {
  readonly initialEnabled?: boolean;
  readonly cooldownMs?: number;
  readonly supportsTaptic?: boolean;
  readonly now?: () => number;
  readonly isDocumentHidden?: () => boolean;
}

export const DEFAULT_HAPTIC_COOLDOWN_MS = 55;

let registeredNativeBridge: NativeHapticsBridge | null = null;

/**
 * Registers the native Swift haptics bridge (Step 16). Pass `null` to detach safely.
 */
export function registerNativeHapticsBridge(bridge: NativeHapticsBridge | null): void {
  registeredNativeBridge = bridge;
}

export function getRegisteredNativeHapticsBridge(): NativeHapticsBridge | null {
  return registeredNativeBridge;
}

const STYLES: readonly HapticStyle[] = ['light', 'medium', 'rigid', 'soft'];

export class HapticsService {
  private enabledVal: boolean;
  private readonly cooldownMs: number;
  private readonly supportsTaptic: boolean;
  private readonly nowFn: () => number;
  private readonly isHiddenFn: () => boolean;
  private readonly lastImpactMs: Record<HapticStyle, number> = {
    light: -1e9,
    medium: -1e9,
    rigid: -1e9,
    soft: -1e9,
  };
  private preparedCountVal = 0;
  private impactCountVal = 0;
  private suppressedCountVal = 0;
  private disposed = false;

  constructor(options: HapticsServiceOptions = {}) {
    this.enabledVal = options.initialEnabled ?? true;
    this.cooldownMs = Math.max(DEFAULT_HAPTIC_COOLDOWN_MS, options.cooldownMs ?? DEFAULT_HAPTIC_COOLDOWN_MS);
    this.supportsTaptic = options.supportsTaptic ?? true;
    this.nowFn =
      options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.isHiddenFn =
      options.isDocumentHidden ??
      (() => (typeof document !== 'undefined' ? document.hidden : false));
  }

  public get enabled(): boolean {
    return this.enabledVal;
  }

  public setEnabled(enabled: boolean): void {
    this.enabledVal = enabled;
  }

  private resolveActiveBridge(): NativeHapticsBridge | null {
    if (this.disposed || !this.supportsTaptic) return null;
    const bridge = registeredNativeBridge;
    if (!bridge) return null;
    try {
      return bridge.isSupported() ? bridge : null;
    } catch {
      return null;
    }
  }

  /**
   * Proactively wakes Taptic Engine (`UIImpactFeedbackGenerator.prepare()`) on `pointerdown`.
   */
  public prepare(style: HapticStyle): void {
    if (this.disposed || !this.enabledVal) return;
    const bridge = this.resolveActiveBridge();
    if (!bridge) return;
    try {
      bridge.prepare(style);
      this.preparedCountVal++;
    } catch {
      this.suppressedCountVal++;
    }
  }

  /**
   * Fires a rate-limited tactile impulse.
   * - Respects `enabled === false`
   * - Strictly suppresses `rigid` (BASS_SWAP) when `document.hidden === true`
   * - Enforces per-style cooldown (>= 55 ms) against fader/jog-rim spam
   */
  public impact(style: HapticStyle): boolean {
    if (this.disposed) return false;
    if (!this.enabledVal) {
      this.suppressedCountVal++;
      return false;
    }
    if (style === 'rigid' && this.isHiddenFn()) {
      this.suppressedCountVal++;
      return false;
    }
    const now = this.nowFn();
    if (now - this.lastImpactMs[style] < this.cooldownMs) {
      this.suppressedCountVal++;
      return false;
    }
    const bridge = this.resolveActiveBridge();
    if (!bridge) {
      this.lastImpactMs[style] = now;
      return false;
    }
    try {
      bridge.impact(style);
      this.lastImpactMs[style] = now;
      this.impactCountVal++;
      return true;
    } catch {
      this.suppressedCountVal++;
      return false;
    }
  }

  public getDiagnostics(): HapticsDiagnostics {
    const activeBridge = this.resolveActiveBridge();
    return {
      enabled: this.enabledVal,
      backend: activeBridge ? 'native' : 'noop',
      preparedCount: this.preparedCountVal,
      impactCount: this.impactCountVal,
      suppressedCount: this.suppressedCountVal,
    };
  }

  public resetCooldowns(): void {
    for (let i = 0; i < STYLES.length; i++) {
      this.lastImpactMs[STYLES[i]] = -1e9;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.resetCooldowns();
  }
}

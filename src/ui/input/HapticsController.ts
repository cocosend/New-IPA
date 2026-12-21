/**
 * ARTSS DJ CREATOR — Zero-Latency Multi-Touch Taptic Engine Controller (Step 11 of 15)
 *
 * Bridges DJ tactile interactions to native iOS Taptic Engine (`@capacitor/haptics`)
 * strictly through `src/platform/capacitorRuntime.ts` (zero static `@capacitor/*` imports,
 * safe no-op on Web/Node).
 *
 * Multi-touch ref-counted protocol:
 *  - `beginContinuousControl(id)` invokes `selectionStart()` STRICTLY on `0 -> 1` transition
 *    to warm up the Taptic Engine on the first finger without spamming during 2–4 finger touches.
 *  - `tickDetent(id)` enforces a per-control `>= 35 ms` cooldown before invoking `selectionChanged()`.
 *  - `endContinuousControl(id)` invokes `selectionEnd()` STRICTLY on `1 -> 0` transition so
 *    releasing a second finger never powers down the Taptic Engine while another fader/jog is held.
 *  - All native plugin calls are guarded against synchronous throws & async rejections.
 */

import {
  getNativeHapticsPlugin,
  type CapacitorHapticsImpactStyle,
  type CapacitorHapticsPluginLike,
} from '../../platform/capacitorRuntime';

export const DEFAULT_HAPTIC_DETENT_COOLDOWN_MS = 35;

export interface HapticsControllerOptions {
  readonly plugin?: CapacitorHapticsPluginLike | null;
  readonly nowMs?: () => number;
  readonly enabled?: boolean;
  readonly detentCooldownMs?: number;
}

function defaultNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function invokeSafely(fn: () => Promise<void> | void): void {
  try {
    const result = fn();
    if (result && typeof (result as Promise<void>).catch === 'function') {
      void (result as Promise<void>).catch(() => {
        // Never allow native haptic bridge errors to surface into audio/UI threads
      });
    }
  } catch {
    // Best-effort tactile feedback
  }
}

export class HapticsController {
  private readonly injectedPlugin: CapacitorHapticsPluginLike | null | undefined;
  private readonly nowMs: () => number;
  private readonly detentCooldownMs: number;
  private readonly activeContinuousControls = new Set<string>();
  private readonly lastDetentAtMs = new Map<string, number>();

  private enabled: boolean;
  private disposed = false;

  constructor(options: HapticsControllerOptions = {}) {
    this.injectedPlugin = options.plugin;
    this.nowMs = options.nowMs ?? defaultNowMs;
    this.enabled = options.enabled ?? true;
    this.detentCooldownMs =
      options.detentCooldownMs !== undefined &&
      Number.isFinite(options.detentCooldownMs) &&
      options.detentCooldownMs >= 0
        ? options.detentCooldownMs
        : DEFAULT_HAPTIC_DETENT_COOLDOWN_MS;
  }

  private resolvePlugin(): CapacitorHapticsPluginLike | null {
    if (this.injectedPlugin !== undefined) {
      return this.injectedPlugin;
    }
    return getNativeHapticsPlugin();
  }

  private fireImpact(style: CapacitorHapticsImpactStyle): void {
    if (this.disposed || !this.enabled) return;
    const plugin = this.resolvePlugin();
    if (!plugin) return;
    invokeSafely(() => plugin.impact({ style }));
  }

  /**
   * Registers an active continuous touch control (jog, fader, EQ knob).
   * Calls `selectionStart()` STRICTLY on the `0 -> 1` active-control transition.
   */
  public beginContinuousControl(controlId: string): void {
    if (this.disposed || controlId.length === 0) return;
    if (this.activeContinuousControls.has(controlId)) return;

    const prevSize = this.activeContinuousControls.size;
    this.activeContinuousControls.add(controlId);

    if (prevSize === 0 && this.enabled) {
      const plugin = this.resolvePlugin();
      if (plugin) {
        invokeSafely(() => plugin.selectionStart());
      }
    }
  }

  /**
   * Fires a crisp Taptic detent tick (`selectionChanged()`) when crossing a meaningful
   * hardware notch (EQ 0 dB, crossfader center 0.5, tempo 0%, jog Cue crossing).
   * Enforces per-control `detentCooldownMs` (default 35 ms) to suppress micro-jitter spam.
   */
  public tickDetent(controlId: string): boolean {
    if (this.disposed || !this.enabled || controlId.length === 0) return false;
    const now = this.nowMs();
    const prev = this.lastDetentAtMs.get(controlId);
    if (prev !== undefined && now - prev < this.detentCooldownMs) {
      return false;
    }

    this.lastDetentAtMs.set(controlId, now);
    const plugin = this.resolvePlugin();
    if (plugin) {
      invokeSafely(() => plugin.selectionChanged());
    }
    return true;
  }

  /**
   * Releases an active continuous touch control.
   * Calls `selectionEnd()` STRICTLY on the `1 -> 0` transition so releasing one finger
   * never shuts down the Taptic Engine while another continuous control is still held.
   */
  public endContinuousControl(controlId: string): void {
    if (!this.activeContinuousControls.has(controlId)) return;

    this.activeContinuousControls.delete(controlId);

    if (this.activeContinuousControls.size === 0 && !this.disposed && this.enabled) {
      const plugin = this.resolvePlugin();
      if (plugin) {
        invokeSafely(() => plugin.selectionEnd());
      }
    }
  }

  public pulsePadLaunch(): void {
    this.fireImpact('MEDIUM');
  }

  public pulseHardKillOrDrop(): void {
    this.fireImpact('HEAVY');
  }

  public pulseSoftUi(): void {
    this.fireImpact('LIGHT');
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    const next = Boolean(enabled);
    if (this.enabled === next) return;

    if (!next && this.activeContinuousControls.size > 0) {
      const plugin = this.resolvePlugin();
      if (plugin) {
        invokeSafely(() => plugin.selectionEnd());
      }
    } else if (next && this.activeContinuousControls.size > 0) {
      const plugin = this.resolvePlugin();
      if (plugin) {
        invokeSafely(() => plugin.selectionStart());
      }
    }
    this.enabled = next;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getActiveControlCount(): number {
    return this.activeContinuousControls.size;
  }

  public dispose(): void {
    if (this.disposed) return;
    const hadActive = this.activeContinuousControls.size > 0;
    this.activeContinuousControls.clear();
    this.lastDetentAtMs.clear();

    if (hadActive && this.enabled) {
      const plugin = this.resolvePlugin();
      if (plugin) {
        invokeSafely(() => plugin.selectionEnd());
      }
    }
    this.disposed = true;
  }
}

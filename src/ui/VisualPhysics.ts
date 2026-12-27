/**
 * ARTSS DJ CREATOR — Visual Physics Engine (Step 8: VisualLayer V2)
 *
 * Pure mathematical physical smoothing model (zero DOM, zero Web Audio, zero per-frame allocations):
 * - Separately tuned Asymmetric Fast-Attack + Analytical Critically Damped Spring Release
 *   for Sub-Bass, Mid, and High frequency bands (unconditionally stable at 30/60/120fps, zero overshoot/jitter).
 * - Restrained, crisp Bass Swap chromatic impulse on the exact transition crossfade boundary.
 * - Smooth dominant Deck A <-> Deck B palette handoff during live blends.
 */

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface SpringBandConfig {
  /** Fast exponential attack time constant in seconds (smaller = snappier transient hit). */
  readonly attackTauSec: number;
  /** Natural angular frequency (rad/s) for critically damped release (zeta = 1.0, zero ringing). */
  readonly releaseOmega: number;
}

/**
 * Single frequency band or visual envelope with fast attack and analytical critically damped spring release.
 * Because zeta === 1.0 is solved in closed form:
 *   x(dt) = (x0 + (v0 + w*x0)*dt) * exp(-w*dt)
 *   v(dt) = (v0 - w*(v0 + w*x0)*dt) * exp(-w*dt)
 * it is unconditionally stable across 120Hz ProMotion (8.33ms), 60Hz (16.67ms), 30Hz (33.33ms),
 * and frame drops without ringing or overshoot.
 */
export class AsymmetricSpringBand {
  private value = 0;
  private velocity = 0;
  private readonly attackTauSec: number;
  private readonly releaseOmega: number;

  constructor(config: SpringBandConfig) {
    this.attackTauSec = Math.max(0.002, config.attackTauSec);
    this.releaseOmega = Math.max(0.5, config.releaseOmega);
  }

  public get current(): number {
    return this.value;
  }

  public get currentVelocity(): number {
    return this.velocity;
  }

  public reset(initial = 0): void {
    this.value = clamp01(initial);
    this.velocity = 0;
  }

  public impulse(peak = 1): void {
    const p = clamp01(peak);
    if (p > this.value) {
      this.value = p;
      this.velocity = 0;
    }
  }

  public step(targetRaw: number, dtSecRaw: number): number {
    const target = clamp01(targetRaw);
    const dt = dtSecRaw < 0.0005 ? 0.0005 : dtSecRaw > 0.08 ? 0.08 : dtSecRaw;

    if (target > this.value) {
      // Fast exponential attack for crisp beat/transient response
      const prev = this.value;
      const alpha = 1 - Math.exp(-dt / this.attackTauSec);
      this.value = prev + (target - prev) * alpha;
      // Keep velocity non-negative & bounded so release starts smoothly with zero overshoot
      this.velocity = Math.min(2.5, Math.max(0, (this.value - prev) / dt) * 0.22);
    } else {
      // Analytical critically damped spring release toward target (zeta = 1.0)
      const w = this.releaseOmega;
      const x0 = this.value - target;
      const v0 = Math.min(0, this.velocity);
      const decay = Math.exp(-w * dt);
      const c2 = v0 + w * x0;
      const nextX = (x0 + c2 * dt) * decay;
      const nextV = (v0 - w * c2 * dt) * decay;
      // Clamp to prevent microscopic floating-point undershoot below target
      if (nextX <= 0.00025 && target === 0) {
        this.value = 0;
        this.velocity = 0;
      } else {
        this.value = clamp01(target + (nextX < 0 ? 0 : nextX));
        this.velocity = nextV;
      }
    }

    return this.value;
  }
}

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export interface VisualPhysicsInput {
  readonly lowA: number;
  readonly lowB: number;
  readonly midA: number;
  readonly midB: number;
  readonly highA: number;
  readonly highB: number;
  readonly crossfader: number; // 0 = A, 1 = B
  readonly anyActive: boolean;
  readonly mixAutoActive: boolean;
  readonly mixAutoProgress: number; // 0..1
  readonly isBassSwapPhase: boolean;
  readonly bassSwapDone: boolean;
  readonly targetDeckIsB: boolean;
  readonly tierGain: number; // 1.0 ultra, 0.65 balanced, 0 eco
}

export interface VisualPhysicsOutput {
  sub: number;
  mid: number;
  high: number;
  mixBlend: number;
  bassSwapImpulse: number;
  dominantDeckMix01: number; // 0 = Deck A dominant, 1 = Deck B dominant
  accentR: number;
  accentG: number;
  accentB: number;
  transientPeak: number; // fast punch transient envelope for micro-highlights
  tensionGlow: number; // rising harmonic/build-up aura during active transitions
}

function parseHexColorInto(hex: string, out: RgbTuple, fallbackR: number, fallbackG: number, fallbackB: number): void {
  const clean = hex.trim();
  if (clean.length === 7 && clean.charCodeAt(0) === 35) {
    const n = Number.parseInt(clean.slice(1), 16);
    if (!Number.isNaN(n)) {
      out.r = (n >> 16) & 255;
      out.g = (n >> 8) & 255;
      out.b = n & 255;
      return;
    }
  }
  out.r = fallbackR;
  out.g = fallbackG;
  out.b = fallbackB;
}

/**
 * Zero-allocation visual physics state machine.
 * Reuses a single output record on every frame.
 */
export class VisualPhysicsEngine {
  // Separately tuned critically damped physical models for each musical band
  private readonly subBand = new AsymmetricSpringBand({ attackTauSec: 0.022, releaseOmega: 10.5 });
  private readonly midBand = new AsymmetricSpringBand({ attackTauSec: 0.032, releaseOmega: 13.5 });
  private readonly highBand = new AsymmetricSpringBand({ attackTauSec: 0.015, releaseOmega: 19.0 });
  private readonly blendBand = new AsymmetricSpringBand({ attackTauSec: 0.09, releaseOmega: 7.2 });
  private readonly swapImpulseBand = new AsymmetricSpringBand({ attackTauSec: 0.026, releaseOmega: 8.8 });
  private readonly deckColorBand = new AsymmetricSpringBand({ attackTauSec: 0.14, releaseOmega: 6.5 });
  private readonly transientBand = new AsymmetricSpringBand({ attackTauSec: 0.011, releaseOmega: 22.0 });
  private readonly tensionBand = new AsymmetricSpringBand({ attackTauSec: 0.12, releaseOmega: 5.4 });

  private prevBassSwapEdge = false;
  private prevMixAutoActive = false;
  private swapHoldTimerSec = 0;

  private lastDeckAHex = '';
  private lastDeckBHex = '';
  private readonly colorA: RgbTuple = { r: 255, g: 59, b: 48 };
  private readonly colorB: RgbTuple = { r: 14, g: 224, b: 188 };

  private readonly output: VisualPhysicsOutput = {
    sub: 0,
    mid: 0,
    high: 0,
    mixBlend: 0,
    bassSwapImpulse: 0,
    dominantDeckMix01: 0,
    accentR: 255,
    accentG: 59,
    accentB: 48,
    transientPeak: 0,
    tensionGlow: 0,
  };

  public setPaletteColors(deckAHex: string, deckBHex: string): void {
    if (deckAHex !== this.lastDeckAHex) {
      this.lastDeckAHex = deckAHex;
      parseHexColorInto(deckAHex, this.colorA, 255, 59, 48);
    }
    if (deckBHex !== this.lastDeckBHex) {
      this.lastDeckBHex = deckBHex;
      parseHexColorInto(deckBHex, this.colorB, 14, 224, 188);
    }
  }

  public setPaletteRgb(deckId: 'A' | 'B', r: number, g: number, b: number): void {
    const cr = !Number.isFinite(r) ? 0 : r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
    const cg = !Number.isFinite(g) ? 0 : g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
    const cb = !Number.isFinite(b) ? 0 : b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
    if (deckId === 'A') {
      this.lastDeckAHex = '';
      this.colorA.r = cr;
      this.colorA.g = cg;
      this.colorA.b = cb;
    } else {
      this.lastDeckBHex = '';
      this.colorB.r = cr;
      this.colorB.g = cg;
      this.colorB.b = cb;
    }
  }

  public reset(): void {
    this.subBand.reset(0);
    this.midBand.reset(0);
    this.highBand.reset(0);
    this.blendBand.reset(0);
    this.swapImpulseBand.reset(0);
    this.deckColorBand.reset(0);
    this.transientBand.reset(0);
    this.tensionBand.reset(0);
    this.prevBassSwapEdge = false;
    this.prevMixAutoActive = false;
    this.swapHoldTimerSec = 0;
    this.output.sub = 0;
    this.output.mid = 0;
    this.output.high = 0;
    this.output.mixBlend = 0;
    this.output.bassSwapImpulse = 0;
    this.output.dominantDeckMix01 = 0;
    this.output.accentR = this.colorA.r;
    this.output.accentG = this.colorA.g;
    this.output.accentB = this.colorA.b;
    this.output.transientPeak = 0;
    this.output.tensionGlow = 0;
  }

  public get state(): Readonly<VisualPhysicsOutput> {
    return this.output;
  }

  public step(input: VisualPhysicsInput, dtSecRaw: number): Readonly<VisualPhysicsOutput> {
    const dt = dtSecRaw < 0.001 ? 0.001 : dtSecRaw > 0.066 ? 0.066 : dtSecRaw;
    const gain = clamp01(input.tierGain);
    const xf = clamp01(input.crossfader);

    const rawSub = input.anyActive
      ? clamp01((input.lowA * (1 - xf * 0.4) + input.lowB * (0.6 + xf * 0.4)) * gain)
      : 0;
    const rawMid = input.anyActive ? clamp01((input.midA + input.midB) * 0.78 * gain) : 0;
    const rawHigh = input.anyActive ? clamp01((input.highA + input.highB) * 0.85 * gain) : 0;
    const rawBlend = input.mixAutoActive ? Math.sin(clamp01(input.mixAutoProgress) * Math.PI) * gain : 0;
    const rawTransient = input.anyActive
      ? clamp01(Math.max(rawSub * 0.82, rawHigh * 0.96, (rawSub + rawHigh) * 0.56))
      : 0;
    const rawTension = input.mixAutoActive
      ? clamp01((rawBlend * 0.72 + (input.isBassSwapPhase ? 0.32 : 0)) * gain)
      : 0;

    // Detect clean rising edge of Bass Swap (either FSM entering BASS_SWAP or bassSwapDone latching)
    if (!input.mixAutoActive && this.prevMixAutoActive) {
      this.prevBassSwapEdge = false;
      this.swapHoldTimerSec = 0;
    }
    this.prevMixAutoActive = input.mixAutoActive;

    const swapSignalNow = input.mixAutoActive && (input.isBassSwapPhase || input.bassSwapDone);
    if (swapSignalNow && !this.prevBassSwapEdge) {
      // Short, refined chromatic club pulse (85ms crest -> smooth critically damped decay ~400ms)
      this.swapHoldTimerSec = 0.085;
      this.swapImpulseBand.impulse(0.92 * gain);
    }
    this.prevBassSwapEdge = swapSignalNow;

    let swapTarget = 0;
    if (this.swapHoldTimerSec > 0) {
      this.swapHoldTimerSec = Math.max(0, this.swapHoldTimerSec - dt);
      swapTarget = 1.0 * gain;
    } else if (input.mixAutoActive && input.isBassSwapPhase) {
      // Subtle sustained glow while inside BASS_SWAP window (restrained, non-strobing)
      swapTarget = 0.28 * gain;
    }

    // Smooth dominant deck handoff: follows crossfader smoothly, nudged toward target deck on Bass Swap
    let dominantTarget = xf;
    if (input.mixAutoActive) {
      const p = clamp01(input.mixAutoProgress);
      const smoothP = p * p * (3 - 2 * p);
      dominantTarget = input.targetDeckIsB ? smoothP : 1 - smoothP;
      if (swapSignalNow) {
        // Accelerate palette ownership cleanly past center right at the Bass Swap boundary
        dominantTarget = input.targetDeckIsB
          ? Math.max(dominantTarget, 0.72)
          : Math.min(dominantTarget, 0.28);
      }
    }

    const sub = this.subBand.step(rawSub, dt);
    const mid = this.midBand.step(rawMid, dt);
    const high = this.highBand.step(rawHigh, dt);
    const mixBlend = this.blendBand.step(rawBlend, dt);
    const bassSwapImpulse = this.swapImpulseBand.step(swapTarget, dt);
    const transientPeak = this.transientBand.step(rawTransient, dt);
    const tensionGlow = this.tensionBand.step(rawTension, dt);

    // Bidirectional smooth interpolation for Deck A <-> Deck B palette ownership
    // (use exact symmetric critically damped step regardless of direction A->B or B->A)
    const prevMix = this.output.dominantDeckMix01;
    const mixAlpha = 1 - Math.exp(-dt * 6.5);
    const dominantDeckMix01 = clamp01(prevMix + (dominantTarget - prevMix) * mixAlpha);
    // Keep deckColorBand synchronized for symmetry / diagnostics
    this.deckColorBand.reset(dominantDeckMix01);

    // Blend active accent RGB (with a delicate warm chromatic lift during Bass Swap impulse)
    const inv = 1 - dominantDeckMix01;
    const baseR = this.colorA.r * inv + this.colorB.r * dominantDeckMix01;
    const baseG = this.colorA.g * inv + this.colorB.g * dominantDeckMix01;
    const baseB = this.colorA.b * inv + this.colorB.b * dominantDeckMix01;

    // Restrained amber-white chromatic accent during Bass Swap peak (max 34% mix, zero neon washout)
    const chrom = bassSwapImpulse * 0.34;
    this.output.sub = sub;
    this.output.mid = mid;
    this.output.high = high;
    this.output.mixBlend = mixBlend;
    this.output.bassSwapImpulse = bassSwapImpulse;
    this.output.dominantDeckMix01 = dominantDeckMix01;
    this.output.accentR = Math.round(baseR + (255 - baseR) * chrom);
    this.output.accentG = Math.round(baseG + (206 - baseG) * chrom);
    this.output.accentB = Math.round(baseB + (96 - baseB) * chrom);
    this.output.transientPeak = transientPeak;
    this.output.tensionGlow = tensionGlow;

    return this.output;
  }
}

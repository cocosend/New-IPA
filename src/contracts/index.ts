/**
 * ARTSS DJ CREATOR — Canonical Contracts Barrel & Architecture Limits (Step 1 of 15)
 *
 * Single source of truth for strict cross-layer contracts and numerical DSP/UI invariants.
 * Zero external dependencies, 0 `any`, 0 circular imports.
 */

export * from './audio';
export * from './mir';
export * from './storage';
export * from './ui';

export const ARCHITECTURE_LIMITS = Object.freeze({
  /** Maximum live Web Audio contexts allowed per application (iOS Safari hard cap is 4). */
  MAX_AUDIO_CONTEXTS: 1,

  /** Maximum RAM budget for user-pinned phrases across decks (32 MiB). */
  MAX_PINNED_POOL_BYTES: 32 * 1024 * 1024,

  /** Unified 3-band True LR4 Isolator crossover frequencies (Hz). */
  LR4_CROSSOVER_HZ: Object.freeze({
    lowMid: 250,
    midHigh: 2800,
  }),

  /** Exact node count per deck for the cascading 3-band True LR4 + Low All-Pass isolator. */
  LR4_ISOLATOR_NODES_PER_DECK: 13,

  /**
   * Butterworth -3 dB Q value in decibels for Web Audio BiquadFilterNode lowpass/highpass:
   * 20 * log10(1 / sqrt(2)) = -3.010299956639812 dB (never linear 0.7071).
   */
  BUTTERWORTH_Q_DB: -3.010299956639812,

  /** Click-free EQ Kill half-cosine ramp duration range (ms). */
  EQ_KILL_RAMP_MIN_MS: 8,
  EQ_KILL_RAMP_MAX_MS: 12,

  /** Maximum allowed high-frequency (> 2 kHz) transient click on EQ Kill/Mute (dBFS). */
  EQ_KILL_MAX_HF_CLICK_DBFS: -75,

  /** Protective high-pass filter on Zero-Copy phrase overlay bus (Hz, 24 dB/oct). */
  PHRASE_HPF_HZ: 110,

  /** Zero-Latency Master Bus WaveShaper pre-gain, knee, and hard ceiling. */
  MASTER_PRE_GAIN: 0.5,
  SOFT_CLIP_KNEE: 0.80,
  SOFT_CLIP_CEILING: 0.98,

  /** Quantizer "A Tale of Two Clocks" tick / lookahead (ms) and Late-Tap Grace window (sec). */
  QUANTIZER_TICK_MS: 25,
  QUANTIZER_LOOKAHEAD_MS: 100,
  LATE_TAP_GRACE_SEC: 0.030,

  /** Client MIR DSP analysis downsample rate (Hz) and syllabic vocal modulation target (Hz). */
  MIR_SAMPLE_RATE_HZ: 11025,
  MIR_VOCAL_MOD_HZ: 4,

  /** Minimum WCAG 2.1 AA contrast ratio for extracted theme accents on BASE_BG_HEX. */
  WCAG_MIN_CONTRAST: 4.5,

  /** Canonical ultra-minimalist obsidian dark background color. */
  BASE_BG_HEX: '#0A0A0C',
} as const);

export type ArchitectureLimits = typeof ARCHITECTURE_LIMITS;

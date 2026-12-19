/**
 * ARTSS DJ CREATOR — Step 10 AudioWorklet Quantum Heartbeat Math
 *
 * Shared between `masterDsp.worklet.ts` (AudioWorklet realtime thread),
 * `LookaheadScheduler.ts`, and invariant tests.
 *
 * On iOS WebKit / Safari / Capacitor, background Web Worker & DOM timers are
 * throttled to ~1 Hz when the screen locks, whereas the real-time Web Audio
 * render thread (128-sample render quanta) is completely exempt from throttling.
 *
 * Quantum schedule:
 * - sampleRate >= 46000 Hz (48 kHz native iOS hardware): 8 quanta = 1024 samples = 21.33 ms
 * - sampleRate <  46000 Hz (44.1 kHz legacy hardware):   7 quanta =  896 samples = 20.32 ms
 */

export const AUDIO_RENDER_QUANTUM_FRAMES = 128;
export const WORKLET_HEARTBEAT_SR_THRESHOLD = 46000;

/**
 * Returns the exact number of 128-sample Web Audio render quanta between
 * AudioWorklet Heartbeat ticks for the active hardware sample rate.
 */
export function computeHeartbeatQuanta(sampleRate: number): 7 | 8 {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  return sr >= WORKLET_HEARTBEAT_SR_THRESHOLD ? 8 : 7;
}

/**
 * Computes the exact nominal interval in milliseconds between AudioWorklet
 * Heartbeat ticks at the given sample rate.
 *   - 48,000 Hz -> 8 * 128 / 48000 * 1000 = 21.3333... ms
 *   - 44,100 Hz -> 7 * 128 / 44100 * 1000 = 20.3174... ms
 */
export function computeHeartbeatIntervalMs(sampleRate: number): number {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const quanta = computeHeartbeatQuanta(sr);
  return (quanta * AUDIO_RENDER_QUANTUM_FRAMES * 1000) / sr;
}

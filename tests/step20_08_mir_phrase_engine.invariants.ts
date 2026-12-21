/**
 * ARTSS DJ CREATOR — Step 20.08 (Modernization Step 8 of 15) Invariant Suite
 *
 * Verifies the Client-Side MIR DSP Engine for 4 DJ Phrases:
 * 1. Synthetic 96-bar DJ track across 3 tempos (100, 128, 140 BPM):
 *    - PAD 1 [ВОКАЛ] in [16..32], PAD 2 [ХУК] in [40..56] or [72..88],
 *      PAD 3 [РАЗГОН] in [32..40], PAD 4 [ГРУВ] in [56..72]
 *    - Non-overlapping slots, alternatives.length >= 1, Mid+Side < 17 MiB, SSM <= 40 KiB, runtime < 800 ms.
 * 2. Bit-for-bit determinism + blind BPM estimation (128.0 ± 1.5 BPM without knownBpm).
 * 3. Edge cases (60 s silence, mono track side=null, ultra-short 8 s sample): 0 NaN, 0 exceptions.
 * 4. MirPhraseAnalyzerClient: NativeFileStore disk cache (0 IndexedDB), chunked copyFromChannel()
 *    only (0 getChannelData()), deck superseding + AbortSignal race protection, workerTransientBytes === 0.
 * 5. Static hygiene audit on MirPhraseCore.ts, mirPhrase.worker.ts, and MirPhraseAnalyzerClient.ts.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  AudioMemoryManager,
  type AudioBufferLike,
} from '../src/audio/AudioMemoryManager';
import type {
  MirWorkerRequest,
  MirWorkerResponse,
  TrackAnalysisResult,
} from '../src/contracts';
import {
  MirAnalysisAbortedError,
  MirPhraseAnalyzerClient,
  type MirWorkerLike,
} from '../src/services/MirPhraseAnalyzerClient';
import {
  NativeFileStore,
  createWebFallbackStorageAdapter,
} from '../src/storage/NativeFileStore';
import {
  TARGET_ANALYSIS_SR,
  analyzeMirPhrases,
  extractDownsampledMidSide,
} from '../src/workers/MirPhraseCore';

// ---------------------------------------------------------------------------
// Deterministic PRNG & 96-Bar Synthetic Club Track Generator
// ---------------------------------------------------------------------------

function makeXorShift32(seed: number): () => number {
  let state = seed >>> 0 || 0x12345678;
  return (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0x100000000) * 2 - 1;
  };
}

// Am - F - C - G chord frequencies (Hz) in 220..880 Hz range
const CHORD_FREQS_HZ: readonly (readonly number[])[] = [
  [220.0, 261.63, 329.63, 440.0], // Am
  [174.61, 220.0, 261.63, 349.23], // F
  [261.63, 329.63, 392.0, 523.25], // C
  [196.0, 246.94, 293.66, 392.0], // G
];

interface SyntheticMidSideTrack {
  readonly mid: Float32Array<ArrayBuffer>;
  readonly side: Float32Array<ArrayBuffer>;
  readonly sampleRate: number;
  readonly durationSec: number;
}

/**
 * Synthesizes a deterministic 96-bar club track directly in Mid/Side at 11,025 Hz:
 * - Bars 0..16:  Intro (kick + light hats 8..16)
 * - Bars 16..32: Vocal (centered Mid 320 Hz + harmonics + 4 Hz syllabic modulation)
 * - Bars 32..40: Riser (rising chirp 200->3500 Hz + rising broadband noise)
 * - Bars 40..56: Chorus 1 (heavy kick + wide stereo Am-F-C-G chords + hats)
 * - Bars 56..72: Clean Groove (heavy kick + wide percussive hats, zero vocal/chords)
 * - Bars 72..88: Chorus 2 (repeat of Chorus 1)
 * - Bars 88..96: Outro (fading kick)
 */
function synthesize96BarClubTrackMidSide(
  bpm: number,
  sampleRate = TARGET_ANALYSIS_SR
): SyntheticMidSideTrack {
  const beatSec = 60 / bpm;
  const barSec = 4 * beatSec;
  const totalBars = 96;
  const durationSec = totalBars * barSec;
  const totalSamples = Math.floor(durationSec * sampleRate);

  const mid = new Float32Array(totalSamples);
  const side = new Float32Array(totalSamples);
  const rand = makeXorShift32(Math.round(bpm * 1000) ^ 0x9e3779b9);

  // Simple 1-pole HPF state for crisp hi-hat noise (> 3.6 kHz)
  let prevNoiseL = 0;
  let prevNoiseR = 0;
  let prevHatL = 0;
  let prevHatR = 0;

  const twoPi = 2 * Math.PI;
  const riserStartSec = 32 * barSec;
  const riserDurSec = 8 * barSec;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const barPos = t / barSec;
    const barIdx = Math.floor(barPos);
    const beatPos = t / beatSec;
    const beatFrac = beatPos - Math.floor(beatPos);
    const beatTime = beatFrac * beatSec;

    // 16th-note transient position
    const sixteenthPos = beatPos * 4;
    const sixteenthFrac = sixteenthPos - Math.floor(sixteenthPos);
    const sixteenthIdx = Math.floor(sixteenthPos) % 16;

    // Raw deterministic stereo noise + 1st-order differenced HF noise for hats
    const nL = rand();
    const nR = rand();
    const hfL = 0.5 * (nL - prevNoiseL) - 0.35 * prevHatL;
    const hfR = 0.5 * (nR - prevNoiseR) - 0.35 * prevHatR;
    prevNoiseL = nL;
    prevNoiseR = nR;
    prevHatL = hfL;
    prevHatR = hfR;

    // Punchy 4-on-the-floor kick (140 Hz -> 52 Hz sweep)
    const kickEnv = Math.exp(-beatTime * 18);
    const kickPhase = twoPi * (52 * beatTime + (88 / 28) * (1 - Math.exp(-beatTime * 28)));
    const kick = Math.sin(kickPhase) * kickEnv;

    let sampleL = 0;
    let sampleR = 0;

    if (barIdx < 16) {
      // INTRO (0..16): kick + light hats on bars 8..16
      sampleL += 0.52 * kick;
      sampleR += 0.52 * kick;
      if (barIdx >= 8) {
        const offHat = (sixteenthIdx % 4 === 2 ? 1 : 0) * Math.exp(-sixteenthFrac * 14);
        sampleL += 0.14 * offHat * hfL;
        sampleR += 0.14 * offHat * hfR;
      }
    } else if (barIdx < 32) {
      // VOCAL (16..32): strictly centered Mid vocal (320 Hz + harmonics + 4 Hz syllabic envelope)
      const syllabicEnv = 0.5 + 0.5 * Math.sin(twoPi * 4.0 * t);
      const phraseEnv = 0.25 + 0.75 * syllabicEnv;
      // Gentle vibrato & melodic contour across vocal bars
      const pitchShift = 1 + 0.04 * Math.sin(twoPi * 0.25 * t);
      const f0 = 320 * pitchShift;
      const vox =
        phraseEnv *
        (0.32 * Math.sin(twoPi * f0 * t) +
          0.22 * Math.sin(twoPi * f0 * 2 * t) +
          0.16 * Math.sin(twoPi * f0 * 3 * t) +
          0.11 * Math.sin(twoPi * f0 * 4 * t) +
          0.07 * Math.sin(twoPi * f0 * 6 * t));
      // Centered mono image -> Mid = vox, Side = 0
      sampleL += vox;
      sampleR += vox;
    } else if (barIdx < 40) {
      // RISER (32..40): rising chirp 200 -> 3500 Hz + rising broadband noise
      const u = Math.max(0, Math.min(1, (t - riserStartSec) / riserDurSec));
      const gain = 0.08 + 0.52 * u * u;
      // Exponential chirp phase integral
      const fStart = 200;
      const fEnd = 3500;
      const k = Math.log(fEnd / fStart);
      const chirpPhase = (twoPi * fStart * riserDurSec * (Math.exp(k * u) - 1)) / k;
      const chirp = Math.sin(chirpPhase);
      sampleL += gain * (0.45 * chirp + 0.55 * nL);
      sampleR += gain * (0.45 * chirp + 0.55 * nR);
    } else if (barIdx < 56 || (barIdx >= 72 && barIdx < 88)) {
      // CHORUS 1 (40..56) & CHORUS 2 (72..88): heavy kick + wide stereo Am-F-C-G chords + hats
      sampleL += 0.65 * kick;
      sampleR += 0.65 * kick;

      const chordIdx = barIdx % 4;
      const freqs = CHORD_FREQS_HZ[chordIdx] ?? CHORD_FREQS_HZ[0];
      let chordL = 0;
      let chordR = 0;
      for (let nIdx = 0; nIdx < freqs.length; nIdx++) {
        const f = freqs[nIdx] ?? 220;
        // Wide stereo detuning + opposing stereo polarity for wide chorus image
        chordL += Math.sin(twoPi * (f * 0.998) * t + nIdx * 0.7);
        chordR += Math.sin(twoPi * (f * 1.002) * t + nIdx * 0.7 + 1.9);
      }
      chordL *= 0.14;
      chordR *= 0.14;
      sampleL += chordL;
      sampleR += chordR;

      const hatGate = sixteenthIdx % 2 === 0 ? 0.55 : 0.35;
      const hatEnv = hatGate * Math.exp(-sixteenthFrac * 12);
      sampleL += 0.24 * hatEnv * hfL;
      sampleR += 0.24 * hatEnv * hfR;
    } else if (barIdx < 72) {
      // CLEAN GROOVE (56..72): punchy kick + crisp wide percussive hi-hats, ZERO vocal & ZERO chords
      sampleL += 0.72 * kick;
      sampleR += 0.72 * kick;

      const accent = sixteenthIdx % 4 === 2 ? 1.0 : sixteenthIdx % 2 === 0 ? 0.7 : 0.45;
      const hatEnv = accent * Math.exp(-sixteenthFrac * 16);
      // Wide stereo percussive hat transients
      sampleL += 0.52 * hatEnv * hfL;
      sampleR += 0.52 * hatEnv * hfR;
    } else {
      // OUTRO (88..96): fading kick
      const fade = Math.max(0.05, 1 - (barPos - 88) / 8);
      sampleL += 0.42 * fade * kick;
      sampleR += 0.42 * fade * kick;
    }

    mid[i] = 0.5 * (sampleL + sampleR);
    side[i] = 0.5 * (sampleL - sampleR);
  }

  return { mid, side, sampleRate, durationSec };
}

class CountingAudioBuffer implements AudioBufferLike {
  public readonly length: number;
  public readonly numberOfChannels: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  public copyFromChannelCalls = 0;
  public getChannelDataCalls = 0;

  private readonly channels: readonly Float32Array<ArrayBuffer>[];

  constructor(channels: readonly Float32Array<ArrayBuffer>[], sampleRate: number) {
    this.channels = channels;
    this.numberOfChannels = channels.length;
    this.length = channels[0]?.length ?? 0;
    this.sampleRate = sampleRate;
    this.duration = sampleRate > 0 ? this.length / sampleRate : 0;
  }

  public copyFromChannel(
    destination: Float32Array<ArrayBuffer>,
    channelNumber: number,
    bufferOffset = 0
  ): void {
    this.copyFromChannelCalls++;
    const src = this.channels[channelNumber];
    if (!src) throw new RangeError(`Invalid channel ${channelNumber}`);
    const start = Math.max(0, Math.floor(bufferOffset));
    const count = Math.min(destination.length, Math.max(0, src.length - start));
    destination.set(src.subarray(start, start + count), 0);
    if (count < destination.length) {
      destination.fill(0, count);
    }
  }

  public copyToChannel(
    source: Float32Array<ArrayBuffer>,
    channelNumber: number,
    bufferOffset = 0
  ): void {
    const dst = this.channels[channelNumber];
    if (!dst) throw new RangeError(`Invalid channel ${channelNumber}`);
    dst.set(source, Math.max(0, Math.floor(bufferOffset)));
  }

  public getChannelData(): Float32Array {
    this.getChannelDataCalls++;
    throw new Error('Forbidden getChannelData() called on CountingAudioBuffer');
  }
}

function assertValidResultInvariants(res: TrackAnalysisResult, label: string): void {
  assert.equal(res.phraseSlots.length, 4, `${label}: must return exactly 4 phrase slots`);
  const expectedOrder = [
    ['vocal', 'ВОКАЛ'],
    ['hook', 'ХУК'],
    ['riser', 'РАЗГОН'],
    ['groove', 'ГРУВ'],
  ] as const;

  for (let i = 0; i < 4; i++) {
    const slot = res.phraseSlots[i];
    const [arch, ruLabel] = expectedOrder[i];
    assert.equal(slot.slotIndex, i, `${label}: slotIndex mismatch`);
    assert.equal(slot.archetype, arch, `${label}: archetype mismatch at slot ${i}`);
    assert.equal(slot.label, ruLabel, `${label}: Russian label mismatch at slot ${i}`);
    assert.ok(Number.isFinite(slot.startSec) && slot.startSec >= 0, `${label}: invalid startSec`);
    assert.ok(
      Number.isFinite(slot.endSec) && slot.endSec >= slot.startSec && slot.endSec <= res.durationSec + 1e-3,
      `${label}: endSec ${slot.endSec} out of [startSec=${slot.startSec}, dur=${res.durationSec}]`
    );
    assert.ok(Number.isFinite(slot.score), `${label}: NaN score on ${arch}`);
    assert.ok(slot.alternatives.length >= 1, `${label}: ${arch} must have >= 1 alternative`);
    for (const alt of slot.alternatives) {
      assert.ok(Number.isFinite(alt.startSec) && Number.isFinite(alt.endSec) && Number.isFinite(alt.score));
    }
  }

  assert.ok(Number.isFinite(res.bpm) && res.bpm > 0, `${label}: invalid bpm`);
  assert.ok(Number.isFinite(res.beatOffsetSec) && res.beatOffsetSec >= 0, `${label}: invalid beatOffsetSec`);
  assert.ok(Number.isFinite(res.integratedLufs), `${label}: NaN integratedLufs`);
  assert.ok(Number.isFinite(res.autoGainDb), `${label}: NaN autoGainDb`);
  assert.ok(Number.isFinite(res.truePeakDbfs), `${label}: NaN truePeakDbfs`);

  assert.equal(
    res.waveform.bands.length,
    res.waveform.columns * 3,
    `${label}: waveform bands length mismatch`
  );
  for (let i = 0; i < res.waveform.bands.length; i++) {
    const v = res.waveform.bands[i];
    assert.ok(v >= 0 && v <= 255, `${label}: waveform byte out of [0..255]`);
  }
}

// ---------------------------------------------------------------------------
// Test 1: Synthetic 96-Bar Club Track across 100 / 128 / 140 BPM
// ---------------------------------------------------------------------------

function testSyntheticMultiTempoArchetypes(): void {
  const tempos = [100, 128, 140] as const;

  for (const bpm of tempos) {
    const track = synthesize96BarClubTrackMidSide(bpm, TARGET_ANALYSIS_SR);
    const res = analyzeMirPhrases({
      trackId: `synth-${bpm}`,
      mid: track.mid,
      side: track.side,
      sampleRate: track.sampleRate,
      durationSec: track.durationSec,
      knownBpm: bpm,
      knownBeatOffsetSec: 0,
    });

    assertValidResultInvariants(res, `SYNTH-${bpm}`);

    const [vocal, hook, riser, groove] = res.phraseSlots;
    const midSideBytes = track.mid.byteLength + track.side.byteLength;
    const midSideMb = midSideBytes / (1024 * 1024);
    const ssmKb = res.ssmBytes / 1024;

    console.log(
      `  [MIR @ ${bpm} BPM] VOCAL=[${vocal.startBar}..${vocal.endBar}] HOOK=[${hook.startBar}..${hook.endBar}]` +
        ` RISER=[${riser.startBar}..${riser.endBar}] GROOVE=[${groove.startBar}..${groove.endBar}]` +
        ` | alts=[${vocal.alternatives.length},${hook.alternatives.length},${riser.alternatives.length},${groove.alternatives.length}]` +
        ` | ram=${midSideMb.toFixed(2)}MB ssm=${ssmKb.toFixed(1)}KB time=${res.analysisTimeMs.toFixed(1)}ms`
    );

    // Archetype region assertions
    assert.ok(
      vocal.startBar >= 16 && vocal.endBar <= 32,
      `[${bpm} BPM] VOCAL expected in [16..32], got [${vocal.startBar}..${vocal.endBar}]`
    );
    const hookInChorus1 = hook.startBar >= 40 && hook.endBar <= 56;
    const hookInChorus2 = hook.startBar >= 72 && hook.endBar <= 88;
    assert.ok(
      hookInChorus1 || hookInChorus2,
      `[${bpm} BPM] HOOK expected in [40..56] or [72..88], got [${hook.startBar}..${hook.endBar}]`
    );
    assert.ok(
      riser.startBar >= 32 && riser.endBar <= 40,
      `[${bpm} BPM] RISER expected in [32..40], got [${riser.startBar}..${riser.endBar}]`
    );
    assert.ok(
      groove.startBar >= 56 && groove.endBar <= 72,
      `[${bpm} BPM] GROOVE expected in [56..72], got [${groove.startBar}..${groove.endBar}]`
    );

    // Strictly non-overlapping intervals across all 4 slots
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        const a = res.phraseSlots[i];
        const b = res.phraseSlots[j];
        const disjoint = a.endBar <= b.startBar || b.endBar <= a.startBar;
        assert.ok(
          disjoint,
          `[${bpm} BPM] Overlapping slots ${a.archetype}[${a.startBar}..${a.endBar}] and ${b.archetype}[${b.startBar}..${b.endBar}]`
        );
      }
    }

    assert.ok(res.ssmBytes <= 40 * 1024, `[${bpm} BPM] SSM ${res.ssmBytes} B exceeded 40 KiB cap`);

    if (bpm === 128) {
      assert.ok(
        midSideBytes < 17 * 1024 * 1024,
        `128 BPM Mid+Side RAM ${midSideMb.toFixed(2)} MB exceeded 17 MB limit`
      );
      assert.ok(
        res.analysisTimeMs < 800,
        `128 BPM analysis time ${res.analysisTimeMs.toFixed(1)} ms exceeded 800 ms limit`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Test 2: Bit-for-Bit Determinism & Blind BPM Estimation (No knownBpm)
// ---------------------------------------------------------------------------

function testDeterminismAndBlindBpm(): void {
  const track = synthesize96BarClubTrackMidSide(128, TARGET_ANALYSIS_SR);

  const run1 = analyzeMirPhrases({
    trackId: 'det-128',
    mid: track.mid,
    side: track.side,
    sampleRate: track.sampleRate,
    durationSec: track.durationSec,
  });
  const run2 = analyzeMirPhrases({
    trackId: 'det-128',
    mid: track.mid,
    side: track.side,
    sampleRate: track.sampleRate,
    durationSec: track.durationSec,
  });

  // Bit-for-bit identical deterministic fields
  assert.equal(run1.bpm, run2.bpm, 'BPM estimation must be deterministic');
  assert.equal(run1.beatOffsetSec, run2.beatOffsetSec, 'beatOffsetSec must be deterministic');
  assert.equal(run1.camelotKey, run2.camelotKey, 'camelotKey must be deterministic');
  assert.deepEqual(run1.phraseSlots, run2.phraseSlots, 'phraseSlots must be bit-for-bit identical');
  assert.deepEqual(
    Array.from(run1.waveform.bands),
    Array.from(run2.waveform.bands),
    'waveform bands must be bit-for-bit identical'
  );

  // Blind BPM accuracy within 128.0 ± 1.5 BPM
  const bpmErr = Math.abs(run1.bpm - 128.0);
  console.log(
    `  [BLIND-BPM] true=128.00 est=${run1.bpm.toFixed(2)} err=${bpmErr.toFixed(2)} conf=${run1.bpmConfidence.toFixed(3)} offset=${run1.beatOffsetSec.toFixed(4)}s det=BIT_EXACT`
  );
  assert.ok(
    bpmErr <= 1.5,
    `Blind BPM estimation drifted beyond ±1.5 BPM: got ${run1.bpm} (err=${bpmErr.toFixed(2)})`
  );
}

// ---------------------------------------------------------------------------
// Test 3: Edge Cases (60 s Silence, Mono side=null, Ultra-Short 8 s Sample)
// ---------------------------------------------------------------------------

function testEdgeCases(): void {
  // 1. 60 seconds of pure silence
  const silenceLen = 60 * TARGET_ANALYSIS_SR;
  const silenceRes = analyzeMirPhrases({
    trackId: 'edge-silence',
    mid: new Float32Array(silenceLen),
    side: new Float32Array(silenceLen),
    sampleRate: TARGET_ANALYSIS_SR,
    durationSec: 60,
  });
  assertValidResultInvariants(silenceRes, 'SILENCE-60S');

  // 2. Mono track (side = null) at 128 BPM
  const stereo128 = synthesize96BarClubTrackMidSide(128, TARGET_ANALYSIS_SR);
  const monoRes = analyzeMirPhrases({
    trackId: 'edge-mono',
    mid: stereo128.mid,
    side: null,
    sampleRate: TARGET_ANALYSIS_SR,
    durationSec: stereo128.durationSec,
    knownBpm: 128,
    knownBeatOffsetSec: 0,
  });
  assertValidResultInvariants(monoRes, 'MONO-128');
  assert.ok(
    monoRes.phraseSlots[0].startBar >= 16 && monoRes.phraseSlots[0].endBar <= 32,
    `Mono track VOCAL should still resolve in [16..32], got [${monoRes.phraseSlots[0].startBar}..${monoRes.phraseSlots[0].endBar}]`
  );

  // 3. Ultra-short 8-second sample
  const shortLen = 8 * TARGET_ANALYSIS_SR;
  const shortMid = new Float32Array(shortLen);
  const shortSide = new Float32Array(shortLen);
  for (let i = 0; i < shortLen; i++) {
    const t = i / TARGET_ANALYSIS_SR;
    shortMid[i] = 0.4 * Math.sin(2 * Math.PI * 440 * t);
    shortSide[i] = 0.1 * Math.sin(2 * Math.PI * 880 * t);
  }
  const shortRes = analyzeMirPhrases({
    trackId: 'edge-short-8s',
    mid: shortMid,
    side: shortSide,
    sampleRate: TARGET_ANALYSIS_SR,
    durationSec: 8,
  });
  assertValidResultInvariants(shortRes, 'SHORT-8S');

  console.log(
    `  [EDGE] silence60s=OK(lufs=${silenceRes.integratedLufs}) mono128=OK(vocal=${monoRes.phraseSlots[0].startBar}..${monoRes.phraseSlots[0].endBar}) short8s=OK(slots=${shortRes.phraseSlots.length})`
  );
}

// ---------------------------------------------------------------------------
// Test 4: MirPhraseAnalyzerClient (NativeFileStore Cache, copyFromChannel,
//         Deck Superseding / AbortSignal Race, workerTransientBytes === 0)
// ---------------------------------------------------------------------------

async function testClientCacheRaceAndRamAccounting(): Promise<void> {
  // Build a 16-second 44.1 kHz stereo AudioBufferLike to test real 44.1 -> 11.025 kHz decimation
  // + verify exact 180 s stereo decimation stays < 17 MiB
  const sr44 = 44_100;
  const dur16 = 16;
  const frames16 = sr44 * dur16;
  const chL = new Float32Array(frames16);
  const chR = new Float32Array(frames16);
  for (let i = 0; i < frames16; i++) {
    const t = i / sr44;
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
    chL[i] = 0.35 * env * Math.sin(2 * Math.PI * 330 * t);
    chR[i] = 0.35 * env * Math.sin(2 * Math.PI * 330 * t) + 0.15 * Math.sin(2 * Math.PI * 520 * t);
  }
  const buffer = new CountingAudioBuffer([chL, chR], sr44);

  // Verify direct extractDownsampledMidSide uses ONLY copyFromChannel (0 getChannelData)
  const directCheck = extractDownsampledMidSide(buffer, TARGET_ANALYSIS_SR);
  assert.equal(directCheck.sampleRate, TARGET_ANALYSIS_SR);
  assert.ok(buffer.copyFromChannelCalls > 0, 'extractDownsampledMidSide must use copyFromChannel()');
  assert.equal(buffer.getChannelDataCalls, 0, 'extractDownsampledMidSide must NEVER call getChannelData()');
  // Verify exact 3-min stereo budget math at 11,025 Hz: 180 * 11025 * 4 * 2 = 15,876,000 B (15.14 MiB < 17 MB)
  const threeMinBytes = 180 * TARGET_ANALYSIS_SR * 4 * 2;
  assert.ok(threeMinBytes < 17 * 1024 * 1024, `3-min Mid+Side RAM ${threeMinBytes} >= 17 MB`);

  // Reset counter for client test
  buffer.copyFromChannelCalls = 0;

  const adapter = createWebFallbackStorageAdapter({ useOpfs: false });
  const fileStore = new NativeFileStore({ adapter });
  const memoryManager = new AudioMemoryManager({ profile: 'iphone_400mb' });

  let workerCalls = 0;
  let workerDelayMs = 15;

  const createMockWorker = (): MirWorkerLike => {
    const mockWorker: MirWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg: MirWorkerRequest): void {
        if (msg.type !== 'mir-analyze') return;
        workerCalls++;
        const captured = msg;
        setTimeout(() => {
          const result = analyzeMirPhrases({
            trackId: captured.trackId,
            mid: captured.mid,
            side: captured.side,
            sampleRate: captured.sampleRate,
            durationSec: captured.durationSec,
            knownBpm: captured.knownBpm,
            knownBeatOffsetSec: captured.knownBeatOffsetSec,
          });
          const res: MirWorkerResponse = {
            ok: true,
            type: 'mir-result',
            jobId: captured.jobId,
            result,
          };
          mockWorker.onmessage?.({ data: res } as MessageEvent<MirWorkerResponse>);
        }, workerDelayMs);
      },
      terminate(): void {
        mockWorker.onmessage = null;
      },
    };
    return mockWorker;
  };

  const client = new MirPhraseAnalyzerClient({
    fileStore,
    memoryManager,
    createWorker: createMockWorker,
  });

  let peakTransientObserved = 0;
  const unsub = memoryManager.subscribe((snap) => {
    if (snap.workerTransientBytes > peakTransientObserved) {
      peakTransientObserved = snap.workerTransientBytes;
    }
  });

  try {
    // 1. First call -> cache miss -> computes in Worker, saves to NativeFileStore, resets transient RAM
    const sig = 'sig_44k_16s_demo_001';
    const first = await client.analyzeDeckBuffer({
      deckId: 'A',
      trackId: 'track-a',
      signature: sig,
      buffer,
      knownBpm: 128,
      knownBeatOffsetSec: 0,
    });

    assert.equal(first.fromCache, false, 'First analysis must be a cache miss');
    assert.equal(workerCalls, 1, 'First analysis must invoke worker once');
    assert.ok(buffer.copyFromChannelCalls > 0, 'Client must read audio strictly via copyFromChannel');
    assert.equal(buffer.getChannelDataCalls, 0, 'Client must NEVER call getChannelData');
    assert.ok(peakTransientObserved > 0, 'workerTransientBytes must rise > 0 during active analysis');
    assert.equal(
      memoryManager.getSnapshot().workerTransientBytes,
      0,
      'workerTransientBytes must reset to 0 after completion'
    );
    assert.ok(
      first.cachePath !== null && first.cachePath.startsWith('analysis/'),
      `Expected analysis/*.json cache path, got ${String(first.cachePath)}`
    );
    const savedFiles = await adapter.listDirectory('analysis' as never);
    assert.equal(savedFiles.length, 1, 'NativeFileStore must contain 1 persisted analysis JSON');

    // 2. Second call with same signature -> instant disk cache hit (0 worker calls, 0 copyFromChannel, 0 transient RAM)
    const copiesBeforeHit = buffer.copyFromChannelCalls;
    peakTransientObserved = 0;
    const second = await client.analyzeDeckBuffer({
      deckId: 'A',
      trackId: 'track-a',
      signature: sig,
      buffer,
      knownBpm: 128,
      knownBeatOffsetSec: 0,
    });

    assert.equal(second.fromCache, true, 'Second analysis with same signature must hit disk cache');
    assert.equal(workerCalls, 1, 'Cache hit must NOT invoke worker');
    assert.equal(buffer.copyFromChannelCalls, copiesBeforeHit, 'Cache hit must NOT read AudioBuffer');
    assert.equal(second.workerTransientBytesPeak, 0, 'Cache hit must allocate 0 worker transient bytes');
    assert.equal(peakTransientObserved, 0, 'Cache hit must keep workerTransientBytes at 0');
    assert.deepEqual(second.result.phraseSlots, first.result.phraseSlots);
    assert.deepEqual(
      Array.from(second.result.waveform.bands),
      Array.from(first.result.waveform.bands)
    );

    // 3. Rapid superseding race on Deck A -> older job aborted cleanly, transient RAM returns to 0
    workerDelayMs = 35;
    const job1Promise = client.analyzeDeckBuffer({
      deckId: 'A',
      trackId: 'track-race-1',
      signature: 'sig_race_001',
      buffer,
      knownBpm: 128,
      knownBeatOffsetSec: 0,
    });

    // Immediately supersede on same deck A
    const job2Promise = client.analyzeDeckBuffer({
      deckId: 'A',
      trackId: 'track-race-2',
      signature: 'sig_race_002',
      buffer,
      knownBpm: 128,
      knownBeatOffsetSec: 0,
    });

    let job1Aborted = false;
    try {
      await job1Promise;
    } catch (err) {
      job1Aborted = err instanceof MirAnalysisAbortedError;
    }
    const job2Res = await job2Promise;

    assert.equal(job1Aborted, true, 'Superseded job on same deck must reject with MirAnalysisAbortedError');
    assert.equal(job2Res.result.trackId, 'track-race-2', 'Latest job on deck A must win cleanly');
    assert.equal(
      memoryManager.getSnapshot().workerTransientBytes,
      0,
      'workerTransientBytes must return to 0 after superseding race'
    );

    // 4. External AbortSignal cancellation -> guaranteed workerTransientBytes === 0
    const extAbort = new AbortController();
    const abortedJob = client.analyzeDeckBuffer({
      deckId: 'B',
      trackId: 'track-abort',
      signature: 'sig_abort_003',
      buffer,
      signal: extAbort.signal,
    });
    extAbort.abort();

    let extAbortedOk = false;
    try {
      await abortedJob;
    } catch (err) {
      extAbortedOk = err instanceof MirAnalysisAbortedError;
    }
    assert.equal(extAbortedOk, true, 'External AbortSignal must abort analysis cleanly');
    assert.equal(
      memoryManager.getSnapshot().workerTransientBytes,
      0,
      'workerTransientBytes must be 0 after external AbortSignal'
    );

    console.log(
      `  [CLIENT] cacheHit=OK workerCalls=${workerCalls} copyFromChannel=${buffer.copyFromChannelCalls} getChannelData=${buffer.getChannelDataCalls} raceAbort=OK transientFinal=0`
    );
  } finally {
    unsub();
    client.dispose();
  }
}

// ---------------------------------------------------------------------------
// Test 5: Static Hygiene Audit (Zero DOM/UI/Platform/IndexedDB/any/TODO)
// ---------------------------------------------------------------------------

function testStaticHygieneAudit(): void {
  const root = process.cwd();
  const stripComments = (src: string): string =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  const coreRaw = fs.readFileSync(path.join(root, 'src/workers/MirPhraseCore.ts'), 'utf8');
  const coreCode = stripComments(coreRaw);

  assert.ok(
    !/from\s+['"].*(\/ui\/|\/platform\/|@capacitor)/.test(coreCode),
    'MirPhraseCore.ts must have 0 imports from /ui/, /platform/, or @capacitor'
  );
  assert.ok(
    !/\b(document|window|indexedDB)\b/.test(coreCode),
    'MirPhraseCore.ts must have 0 references to document, window, or indexedDB'
  );
  assert.ok(
    !/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore/.test(coreRaw),
    'MirPhraseCore.ts must have 0 any or @ts-ignore'
  );
  assert.ok(!/\/\/\s*TODO\b/.test(coreRaw), 'MirPhraseCore.ts must have 0 TODO comments');
  assert.ok(!/\.getChannelData\s*\(/.test(coreCode), 'MirPhraseCore.ts must NEVER call getChannelData()');

  for (const rel of ['src/workers/mirPhrase.worker.ts', 'src/services/MirPhraseAnalyzerClient.ts']) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const code = stripComments(raw);
    assert.ok(!/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore/.test(raw), `${rel} must have 0 any/@ts-ignore`);
    assert.ok(!/\/\/\s*TODO\b/.test(raw), `${rel} must have 0 TODO comments`);
    assert.ok(!/\bindexedDB\b/.test(code), `${rel} must have 0 indexedDB usage`);
    assert.ok(!/\.getChannelData\s*\(/.test(code), `${rel} must NEVER call getChannelData()`);
  }

  console.log('  [STATIC] MirPhraseCore + Worker + Client CLEAN (0 DOM/UI/IndexedDB/getChannelData/any/TODO)');
}

async function main(): Promise<void> {
  testSyntheticMultiTempoArchetypes();
  testDeterminismAndBlindBpm();
  testEdgeCases();
  await testClientCacheRaceAndRamAccounting();
  testStaticHygieneAudit();
  console.log('ALL_STEP20_08_MIR_PHRASE_ENGINE_INVARIANTS_PASSED');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});

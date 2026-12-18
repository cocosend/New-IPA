/**
 * ARTSS DJ CREATOR — Layer 0 Zero-Allocation Shared Telemetry Buffer
 *
 * Pure numeric Float32Array layout shared between AudioCore (writer)
 * and VisualLayer (read-only reader). Zero DOM, zero Web Audio, zero GC allocations.
 */

export const enum TelemetrySlot {
  // Transport & timing (audio-clock anchored)
  AudioContextTime = 0,
  AudioContextRunning = 1,
  Crossfader = 2,
  MixAutoActive = 3,
  MixAutoProgress = 4,
  MixAutoBarsRemaining = 5,
  AutoSetCountdownSec = 6,
  RecorderDurationSec = 7,

  // Master Bus metering
  MasterVuLeft = 8,
  MasterVuRight = 9,
  MasterPeakHoldLeft = 10,
  MasterPeakHoldRight = 11,
  MasterCompGrDb = 12,
  MasterLimiterGrDb = 13,
  MasterClipFlag = 14,
  MasterTruePeakDbfs = 15,

  // Deck A (slots 16..31)
  DeckACurrentTime = 16,
  DeckADuration = 17,
  DeckABpm = 18,
  DeckABeatPhase = 19,
  DeckAJogAngle = 20,
  DeckAVuLevel = 21,
  DeckABandLow = 22,
  DeckABandMid = 23,
  DeckABandHigh = 24,
  DeckABandFull = 25,
  DeckAStemDrums = 26,
  DeckAStemBass = 27,
  DeckAStemVocals = 28,
  DeckAStemMusic = 29,
  DeckAIsPlaying = 30,
  DeckASlipTime = 31,

  // Deck B (slots 32..47)
  DeckBCurrentTime = 32,
  DeckBDuration = 33,
  DeckBBpm = 34,
  DeckBBeatPhase = 35,
  DeckBJogAngle = 36,
  DeckBVuLevel = 37,
  DeckBBandLow = 38,
  DeckBBandMid = 39,
  DeckBBandHigh = 40,
  DeckBBandFull = 41,
  DeckBStemDrums = 42,
  DeckBStemBass = 43,
  DeckBStemVocals = 44,
  DeckBStemMusic = 45,
  DeckBIsPlaying = 46,
  DeckBSlipTime = 47,

  // Spectral compare & memory telemetry (slots 48..59)
  SpecLowA = 48,
  SpecMidA = 49,
  SpecHighA = 50,
  SpecFullA = 51,
  SpecLowB = 52,
  SpecMidB = 53,
  SpecHighB = 54,
  SpecFullB = 55,
  WavPoolBufferCount = 56,
  WavPoolMegabytes = 57,
  SchedulerDriftMs = 58,
  TelemetryFrameSeq = 59,
  MixAutoFsmCode = 60,
  MixAutoTakeoverMask = 61,
  MixAutoBassSwapDone = 62,

  TotalSlots = 64,
}

export type ReadonlyTelemetryView = Readonly<Float32Array>;

export class TelemetryBuffer {
  private readonly buffer: Float32Array;

  constructor() {
    this.buffer = new Float32Array(TelemetrySlot.TotalSlots);
  }

  public getReadOnlyView(): ReadonlyTelemetryView {
    return this.buffer;
  }

  public set(slot: TelemetrySlot, value: number): void {
    this.buffer[slot] = value;
  }

  public get(slot: TelemetrySlot): number {
    return this.buffer[slot];
  }

  public incrementFrame(): void {
    this.buffer[TelemetrySlot.TelemetryFrameSeq] += 1;
  }

  public deckBase(deckId: 'A' | 'B'): number {
    return deckId === 'A' ? TelemetrySlot.DeckACurrentTime : TelemetrySlot.DeckBCurrentTime;
  }

  public writeDeck(
    deckId: 'A' | 'B',
    currentTime: number,
    duration: number,
    bpm: number,
    beatPhase: number,
    jogAngle: number,
    vuLevel: number,
    bandLow: number,
    bandMid: number,
    bandHigh: number,
    bandFull: number,
    stemDrums: number,
    stemBass: number,
    stemVocals: number,
    stemMusic: number,
    isPlaying: boolean,
    slipTime: number
  ): void {
    const b = this.deckBase(deckId);
    const buf = this.buffer;
    buf[b] = currentTime;
    buf[b + 1] = duration;
    buf[b + 2] = bpm;
    buf[b + 3] = beatPhase;
    buf[b + 4] = jogAngle;
    buf[b + 5] = vuLevel;
    buf[b + 6] = bandLow;
    buf[b + 7] = bandMid;
    buf[b + 8] = bandHigh;
    buf[b + 9] = bandFull;
    buf[b + 10] = stemDrums;
    buf[b + 11] = stemBass;
    buf[b + 12] = stemVocals;
    buf[b + 13] = stemMusic;
    buf[b + 14] = isPlaying ? 1 : 0;
    buf[b + 15] = slipTime;
  }
}

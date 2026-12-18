/**
 * ARTSS DJ CREATOR — Layer 3 VisualLayer Telemetry Bridge
 *
 * Strictly read-only bridge between AudioCore (Float32Array TelemetryBuffer + ReadOnly snapshot)
 * and VisualLayer (DOM + Canvas 2D renderers).
 *
 * VisualLayer NEVER drives audio clocks or mutates AudioCore state directly during rAF.
 * Every high-frequency visual metric (playhead, beatPhase, jogAngle, VU, spectral bands,
 * master peak hold, crossfader, AutoMix progress) is read zero-allocation from Float32Array.
 */

import type { DeckId, DjEngineState } from '../types';
import { TelemetrySlot, type ReadonlyTelemetryView } from '../core/telemetry';
import type { DjReleaseEngine } from '../audio/DjReleaseEngine';

export interface DeckVisualFrame {
  currentTime: number;
  duration: number;
  bpm: number;
  beatPhase: number;
  jogAngle: number;
  vuLevel: number;
  bandLow: number;
  bandMid: number;
  bandHigh: number;
  bandFull: number;
  stemDrums: number;
  stemBass: number;
  stemVocals: number;
  stemMusic: number;
  isPlaying: boolean;
  slipTime: number;
}

export class VisualBridge {
  private readonly engine: DjReleaseEngine;
  private readonly telemetry: ReadonlyTelemetryView;

  // Pre-allocated mutable scratch structs owned solely by VisualLayer (zero per-frame GC)
  private readonly deckFrameA: DeckVisualFrame = {
    currentTime: 0,
    duration: 0,
    bpm: 124,
    beatPhase: 0,
    jogAngle: 0,
    vuLevel: 0,
    bandLow: 0,
    bandMid: 0,
    bandHigh: 0,
    bandFull: 0,
    stemDrums: 0,
    stemBass: 0,
    stemVocals: 0,
    stemMusic: 0,
    isPlaying: false,
    slipTime: 0,
  };

  private readonly deckFrameB: DeckVisualFrame = {
    currentTime: 0,
    duration: 0,
    bpm: 124,
    beatPhase: 0,
    jogAngle: 0,
    vuLevel: 0,
    bandLow: 0,
    bandMid: 0,
    bandHigh: 0,
    bandFull: 0,
    stemDrums: 0,
    stemBass: 0,
    stemVocals: 0,
    stemMusic: 0,
    isPlaying: false,
    slipTime: 0,
  };

  constructor(engine: DjReleaseEngine) {
    this.engine = engine;
    this.telemetry = engine.getTelemetryView();
  }

  public getSnapshot(): Readonly<DjEngineState> {
    return this.engine.getReadOnlySnapshot();
  }

  public getTelemetryView(): ReadonlyTelemetryView {
    return this.telemetry;
  }

  public readDeckFrame(deckId: DeckId): Readonly<DeckVisualFrame> {
    const t = this.telemetry;
    const b = deckId === 'A' ? TelemetrySlot.DeckACurrentTime : TelemetrySlot.DeckBCurrentTime;
    const out = deckId === 'A' ? this.deckFrameA : this.deckFrameB;
    out.currentTime = t[b];
    out.duration = t[b + 1];
    out.bpm = t[b + 2];
    out.beatPhase = t[b + 3];
    out.jogAngle = t[b + 4];
    out.vuLevel = t[b + 5];
    out.bandLow = t[b + 6];
    out.bandMid = t[b + 7];
    out.bandHigh = t[b + 8];
    out.bandFull = t[b + 9];
    out.stemDrums = t[b + 10];
    out.stemBass = t[b + 11];
    out.stemVocals = t[b + 12];
    out.stemMusic = t[b + 13];
    out.isPlaying = t[b + 14] > 0.5;
    out.slipTime = t[b + 15];
    return out;
  }

  public get crossfader(): number {
    return this.telemetry[TelemetrySlot.Crossfader];
  }

  public get masterVuLeft(): number {
    return this.telemetry[TelemetrySlot.MasterVuLeft];
  }

  public get masterVuRight(): number {
    return this.telemetry[TelemetrySlot.MasterVuRight];
  }

  public get masterPeakHoldLeft(): number {
    return this.telemetry[TelemetrySlot.MasterPeakHoldLeft];
  }

  public get masterPeakHoldRight(): number {
    return this.telemetry[TelemetrySlot.MasterPeakHoldRight];
  }

  public get masterCompGrDb(): number {
    return this.telemetry[TelemetrySlot.MasterCompGrDb];
  }

  public get masterClip(): boolean {
    return this.telemetry[TelemetrySlot.MasterClipFlag] > 0.5;
  }

  public get mixAutoActive(): boolean {
    return this.telemetry[TelemetrySlot.MixAutoActive] > 0.5;
  }

  public get mixAutoProgress(): number {
    return this.telemetry[TelemetrySlot.MixAutoProgress];
  }

  public get wavPoolCount(): number {
    return this.telemetry[TelemetrySlot.WavPoolBufferCount];
  }

  public get wavPoolMegabytes(): number {
    return this.telemetry[TelemetrySlot.WavPoolMegabytes];
  }
}

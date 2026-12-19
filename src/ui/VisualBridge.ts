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

  public getAudioClockTime(): number {
    return this.engine.getCurrentAudioTime();
  }

  public get bassSwapDone(): boolean {
    return this.telemetry[TelemetrySlot.MixAutoBassSwapDone] > 0.5;
  }

  /**
   * Audio-Clock Interpolated Layer (60/120fps):
   * Reads zero-allocation Float32Array telemetry and linearly extrapolates playhead,
   * beatPhase, and jogAngle directly from `AudioContext.currentTime` between 22ms
   * LookaheadScheduler ticks for subpixel ProMotion smoothness without jitter.
   */
  public readDeckFrame(deckId: DeckId, liveAudioTimeOverride?: number): Readonly<DeckVisualFrame> {
    const t = this.telemetry;
    const b = deckId === 'A' ? TelemetrySlot.DeckACurrentTime : TelemetrySlot.DeckBCurrentTime;
    const out = deckId === 'A' ? this.deckFrameA : this.deckFrameB;

    let currentTime = t[b];
    const duration = t[b + 1];
    const bpm = t[b + 2];
    let beatPhase = t[b + 3];
    let jogAngle = t[b + 4];
    const isPlaying = t[b + 14] > 0.5;

    const audioRunning = t[TelemetrySlot.AudioContextRunning] > 0.5;
    if (isPlaying && audioRunning) {
      const snapAudioTime = t[TelemetrySlot.AudioContextTime];
      const liveAudioTime =
        liveAudioTimeOverride !== undefined
          ? liveAudioTimeOverride
          : this.engine.getCurrentAudioTime();
      const rawDt = liveAudioTime - snapAudioTime;
      // Clamp extrapolation window to 55ms (~2.5 scheduler ticks) so resume/pause never overshoots
      if (rawDt > 0.0001 && rawDt < 0.055) {
        const deckSnap = this.engine.getReadOnlySnapshot().decks[deckId];
        const effRate = Math.max(0, deckSnap.rate * deckSnap.motorSpeed);
        if (effRate > 0.001) {
          currentTime += rawDt * effRate;
          if (
            deckSnap.loopBeats > 0 &&
            deckSnap.loopEndSec > deckSnap.loopStartSec + 0.05 &&
            currentTime >= deckSnap.loopEndSec
          ) {
            const loopLen = deckSnap.loopEndSec - deckSnap.loopStartSec;
            currentTime = deckSnap.loopStartSec + ((currentTime - deckSnap.loopStartSec) % loopLen);
          } else if (duration > 0 && currentTime > duration) {
            currentTime = duration;
          }

          if (bpm > 20) {
            beatPhase = (beatPhase + rawDt * (bpm / 60)) % 1;
            if (beatPhase < 0) beatPhase += 1;
          }
          // Standard 33⅓ RPM vinyl angular speed = 200 deg/sec
          jogAngle = (jogAngle + rawDt * 200 * effRate) % 360;
          if (jogAngle < 0) jogAngle += 360;
        }
      }
    }

    out.currentTime = currentTime;
    out.duration = duration;
    out.bpm = bpm;
    out.beatPhase = beatPhase;
    out.jogAngle = jogAngle;
    out.vuLevel = t[b + 5];
    out.bandLow = t[b + 6];
    out.bandMid = t[b + 7];
    out.bandHigh = t[b + 8];
    out.bandFull = t[b + 9];
    out.stemDrums = t[b + 10];
    out.stemBass = t[b + 11];
    out.stemVocals = t[b + 12];
    out.stemMusic = t[b + 13];
    out.isPlaying = isPlaying;
    out.slipTime = t[b + 15];
    return out;
  }

  /**
   * Computes circular beat-phase offset (-0.5..+0.5) from audio-clock interpolated frames
   * so the Phase Meter glides smoothly at 60/120fps.
   */
  public computeInterpolatedSyncPhaseDelta(
    frameA: Readonly<DeckVisualFrame>,
    frameB: Readonly<DeckVisualFrame>
  ): number {
    if (!frameA.isPlaying || !frameB.isPlaying) return 0;
    let delta = frameB.beatPhase - frameA.beatPhase;
    if (delta > 0.5) delta -= 1;
    else if (delta < -0.5) delta += 1;
    return delta;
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

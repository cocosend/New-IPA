/**
 * ARTSS DJ CREATOR — Layer 1 Master Bus Chain (Zero DOM/UI)
 *
 * Signal Topology:
 *   Master Summing Input
 *     -> HPF DC Filter (28 Hz, 2nd-order Butterworth Q = 0.7071)
 *     -> Master Tone Shelf (CLUB / WARM / CLEAN profile)
 *     -> Soft Bus Compressor + Lookahead Brickwall Limiter (-0.5 dBFS ceiling via ESM AudioWorklet)
 *        + Step 10 Zero-Allocation AudioWorklet Quantum Heartbeat (21.33 ms @ 48 kHz / 20.32 ms @ 44.1 kHz)
 *        (with graceful native DynamicsCompressorNode fallback)
 *     -> Stereo Master Analyser (L/R split)
 *     -> AudioContext.destination
 */

import type { MasterSoundProfile } from '../types';
import {
  disconnectNodesSafe,
  initParamSafe,
  rampParamTarget,
} from './dsp/audioParamRamp';
import { WEBAUDIO_BUTTERWORTH_Q_DB } from './dsp/lr4IsolatorDsp';
import {
  MASTER_CEILING_MINUS_0_5_DBFS,
  buildSoftClipWaveShaperCurve,
} from './dsp/masterBusDsp';
import { loadAudioWorkletModuleSafely } from './dsp/workletLoader';
import masterWorkletUrl from './worklets/masterDsp.worklet.ts?worker&url';
import setRecorderWorkletUrl from './worklets/setRecorder.worklet.ts?worker&url';

export { loadAudioWorkletModuleSafely };

export interface MasterMeteringTelemetry {
  peakL: number;
  peakR: number;
  truePeakDbfs: number;
  compGrDb: number;
  limGrDb: number;
  clip: boolean;
}

export type WorkletHeartbeatListener = (
  tick: number,
  workletAudioTime: number,
  intervalMs: number
) => void;

interface WorkletMeterMsg {
  type: 'meter';
  peakL: number;
  peakR: number;
  truePeakDbfs: number;
  compGrDb: number;
  limGrDb: number;
  clip: boolean;
}

interface WorkletHeartbeatMsg {
  type: 'hb';
  tick: number;
  audioTime: number;
  intervalMs: number;
}

interface WorkletPcmMsg {
  type: 'pcm-chunk';
  interleaved: Int16Array;
  frames: number;
  isFinal: boolean;
}

type WorkletInboundMsg = WorkletMeterMsg | WorkletHeartbeatMsg | WorkletPcmMsg;

export const MASTER_CEILING_LINEAR = MASTER_CEILING_MINUS_0_5_DBFS; // Strictly -0.5 dBFS
const MASTER_NOMINAL_INPUT_GAIN = 0.86;

export class MasterBusChain {
  public readonly input: GainNode;
  public readonly analyserL: AnalyserNode;
  public readonly analyserR: AnalyserNode;

  private readonly ctx: AudioContext;
  private readonly ownedNodes: AudioNode[] = [];
  private readonly dcHighpass: BiquadFilterNode;
  private readonly toneLowShelf: BiquadFilterNode;
  private readonly toneHighShelf: BiquadFilterNode;
  private readonly fallbackBusComp: DynamicsCompressorNode;
  private readonly fallbackSaturator: WaveShaperNode;
  private readonly fallbackLimiter: DynamicsCompressorNode;
  private readonly fallbackCeilingTrim: GainNode;
  private readonly splitter: ChannelSplitterNode;

  private workletNode: AudioWorkletNode | null = null;
  private setRecorderNode: AudioWorkletNode | null = null;
  private heartbeatListener: WorkletHeartbeatListener | null = null;
  private readonly timeL: Float32Array<ArrayBuffer>;
  private readonly timeR: Float32Array<ArrayBuffer>;

  private readonly metering: MasterMeteringTelemetry = {
    peakL: 0,
    peakR: 0,
    truePeakDbfs: -60,
    compGrDb: 0,
    limGrDb: 0,
    clip: false,
  };

  private recChunks: Int16Array[] = [];
  private recTotalFrames = 0;
  private recStopResolve: ((pcm: { interleaved: Int16Array; frames: number }) => void) | null = null;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    const now = ctx.currentTime;
    const track = <T extends AudioNode>(n: T): T => {
      this.ownedNodes.push(n);
      return n;
    };

    this.input = track(ctx.createGain());
    initParamSafe(this.input.gain, MASTER_NOMINAL_INPUT_GAIN, now);

    // 1. HPF DC & Sub-Sonic Rumble Filter (28 Hz, exact Butterworth Q_dB = -3.0103 dB)
    this.dcHighpass = track(ctx.createBiquadFilter());
    this.dcHighpass.type = 'highpass';
    initParamSafe(this.dcHighpass.frequency, 28, now);
    initParamSafe(this.dcHighpass.Q, WEBAUDIO_BUTTERWORTH_Q_DB, now);

    // Subtle master bus character shelves
    this.toneLowShelf = track(ctx.createBiquadFilter());
    this.toneLowShelf.type = 'lowshelf';
    initParamSafe(this.toneLowShelf.frequency, 72, now);
    initParamSafe(this.toneLowShelf.gain, 0.7, now);

    this.toneHighShelf = track(ctx.createBiquadFilter());
    this.toneHighShelf.type = 'highshelf';
    initParamSafe(this.toneHighShelf.frequency, 11500, now);
    initParamSafe(this.toneHighShelf.gain, 0.4, now);

    // Native fallback chain: Bus Glue Comp -> Analog Soft-Knee WaveShaper -> Brickwall Limiter -> -0.5 dBFS Trim
    this.fallbackBusComp = track(ctx.createDynamicsCompressor());
    initParamSafe(this.fallbackBusComp.threshold, -12, now);
    initParamSafe(this.fallbackBusComp.knee, 8, now);
    initParamSafe(this.fallbackBusComp.ratio, 2.6, now);
    initParamSafe(this.fallbackBusComp.attack, 0.012, now);
    initParamSafe(this.fallbackBusComp.release, 0.145, now);

    this.fallbackSaturator = track(ctx.createWaveShaper());
    this.fallbackSaturator.curve = buildSoftClipWaveShaperCurve(2048, 1.15);
    this.fallbackSaturator.oversample = '2x';

    this.fallbackLimiter = track(ctx.createDynamicsCompressor());
    initParamSafe(this.fallbackLimiter.threshold, -1.0, now);
    initParamSafe(this.fallbackLimiter.knee, 0, now);
    initParamSafe(this.fallbackLimiter.ratio, 20, now);
    initParamSafe(this.fallbackLimiter.attack, 0.001, now);
    initParamSafe(this.fallbackLimiter.release, 0.065, now);

    this.fallbackCeilingTrim = track(ctx.createGain());
    initParamSafe(this.fallbackCeilingTrim.gain, MASTER_CEILING_LINEAR, now);

    // Stereo Master Analysers (L/R)
    this.splitter = track(ctx.createChannelSplitter(2));
    this.analyserL = track(ctx.createAnalyser());
    this.analyserL.fftSize = 256;
    this.analyserR = track(ctx.createAnalyser());
    this.analyserR.fftSize = 256;
    this.timeL = new Float32Array(new ArrayBuffer(this.analyserL.fftSize * 4));
    this.timeR = new Float32Array(new ArrayBuffer(this.analyserR.fftSize * 4));

    // Wire default native graph immediately so audio works synchronously before async Worklet load
    this.input
      .connect(this.dcHighpass)
      .connect(this.toneLowShelf)
      .connect(this.toneHighShelf)
      .connect(this.fallbackBusComp)
      .connect(this.fallbackSaturator)
      .connect(this.fallbackLimiter)
      .connect(this.fallbackCeilingTrim);

    this.fallbackCeilingTrim.connect(this.splitter);
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);
    this.fallbackCeilingTrim.connect(ctx.destination);
  }

  public getContext(): AudioContext {
    return this.ctx;
  }

  public setHeartbeatListener(listener: WorkletHeartbeatListener | null): void {
    this.heartbeatListener = listener;
  }

  public async attachWorklet(): Promise<boolean> {
    if (this.workletNode) return true;
    if (typeof AudioWorkletNode === 'undefined' || !this.ctx.audioWorklet) {
      return false;
    }

    try {
      const loaded = await loadAudioWorkletModuleSafely(this.ctx, masterWorkletUrl);
      if (!loaded) return false;

      const node = new AudioWorkletNode(this.ctx, 'artss-master-bus-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      node.port.onmessage = (event: MessageEvent<WorkletInboundMsg>) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'hb') {
          if (this.heartbeatListener) {
            this.heartbeatListener(msg.tick, msg.audioTime, msg.intervalMs);
          }
          return;
        }
        if (msg.type === 'meter') {
          this.metering.peakL = msg.peakL;
          this.metering.peakR = msg.peakR;
          this.metering.truePeakDbfs = msg.truePeakDbfs;
          this.metering.compGrDb = msg.compGrDb;
          this.metering.limGrDb = msg.limGrDb;
          this.metering.clip = msg.clip;
        } else if (msg.type === 'pcm-chunk') {
          if (msg.frames > 0 && msg.interleaved.length > 0) {
            this.recChunks.push(msg.interleaved);
            this.recTotalFrames += msg.frames;
          }
          if (msg.isFinal && this.recStopResolve) {
            const merged = new Int16Array(this.recTotalFrames * 2);
            let offset = 0;
            for (let i = 0; i < this.recChunks.length; i++) {
              merged.set(this.recChunks[i], offset);
              offset += this.recChunks[i].length;
            }
            const frames = this.recTotalFrames;
            this.recChunks = [];
            this.recTotalFrames = 0;
            const resolve = this.recStopResolve;
            this.recStopResolve = null;
            resolve({ interleaved: merged, frames });
          }
        }
      };

      // Anti-click hot-swap: briefly dip master input before swapping graph topology
      const now = this.ctx.currentTime;
      rampParamTarget(this.input.gain, 0.0001, now, now, 0.006);
      this.toneHighShelf.disconnect();
      this.fallbackBusComp.disconnect();
      this.fallbackSaturator.disconnect();
      this.fallbackLimiter.disconnect();
      this.fallbackCeilingTrim.disconnect();
      this.toneHighShelf.connect(node);
      node.connect(this.splitter);
      node.connect(this.ctx.destination);
      if (this.setRecorderNode) {
        node.connect(this.setRecorderNode);
      }
      this.workletNode = node;
      rampParamTarget(this.input.gain, MASTER_NOMINAL_INPUT_GAIN, now, now + 0.008, 0.01);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Attaches the Step 12 lossless `SetRecorderWorkletNode` as a strictly parallel
   * post-limiter tap AFTER the -0.5 dBFS True-Peak Limiter (zero impact on live output).
   */
  public async attachSetRecorderWorklet(): Promise<boolean> {
    if (this.setRecorderNode) return true;
    if (typeof AudioWorkletNode === 'undefined' || !this.ctx.audioWorklet) {
      return false;
    }

    try {
      const loaded = await loadAudioWorkletModuleSafely(this.ctx, setRecorderWorkletUrl);
      if (!loaded) return false;

      const recNode = new AudioWorkletNode(this.ctx, 'artss-set-recorder-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });

      const postLimiterTap: AudioNode = this.workletNode ?? this.fallbackCeilingTrim;
      postLimiterTap.connect(recNode);
      this.setRecorderNode = recNode;
      return true;
    } catch {
      return false;
    }
  }

  public getSetRecorderNode(): AudioWorkletNode | null {
    return this.setRecorderNode;
  }

  public get hasWorklet(): boolean {
    return this.workletNode !== null;
  }

  public setProfile(profile: MasterSoundProfile): void {
    const now = this.ctx.currentTime;
    const cfg =
      profile === 'warm'
        ? { lowDb: 1.4, highDb: -0.3, thresh: -12.0, ratio: 2.8, makeup: 0.9, satDrive: 1.4 }
        : profile === 'flat'
          ? { lowDb: 0.0, highDb: 0.0, thresh: -10.0, ratio: 1.9, makeup: 0.3, satDrive: 0.55 }
          : { lowDb: 0.9, highDb: 0.5, thresh: -11.5, ratio: 2.6, makeup: 0.8, satDrive: 1.15 };

    rampParamTarget(this.toneLowShelf.gain, cfg.lowDb, now, now, 0.025);
    rampParamTarget(this.toneHighShelf.gain, cfg.highDb, now, now, 0.025);

    if (this.workletNode) {
      const p = this.workletNode.parameters;
      const pThresh = p.get('compThresholdDb');
      const pRatio = p.get('compRatio');
      const pMakeup = p.get('compMakeupDb');
      const pSat = p.get('satDrive');
      const pCeil = p.get('ceiling');
      if (pThresh) rampParamTarget(pThresh, cfg.thresh, now, now, 0.025);
      if (pRatio) rampParamTarget(pRatio, cfg.ratio, now, now, 0.025);
      if (pMakeup) rampParamTarget(pMakeup, cfg.makeup, now, now, 0.025);
      if (pSat) rampParamTarget(pSat, cfg.satDrive, now, now, 0.025);
      if (pCeil) rampParamTarget(pCeil, MASTER_CEILING_LINEAR, now, now, 0.015);
    } else {
      rampParamTarget(this.fallbackBusComp.threshold, cfg.thresh, now, now, 0.025);
      rampParamTarget(this.fallbackBusComp.ratio, cfg.ratio, now, now, 0.025);
      this.fallbackSaturator.curve = buildSoftClipWaveShaperCurve(2048, cfg.satDrive);
    }
  }

  /**
   * Reads zero-allocation master bus metering (from Worklet if active, else AnalyserNode).
   */
  public readMetering(anyDeckPlaying: boolean): MasterMeteringTelemetry {
    if (!anyDeckPlaying) {
      this.metering.peakL *= 0.82;
      this.metering.peakR *= 0.82;
      this.metering.compGrDb *= 0.8;
      this.metering.limGrDb *= 0.8;
      this.metering.clip = false;
      return this.metering;
    }

    if (this.workletNode) {
      return this.metering;
    }

    // Native fallback peak sampling
    this.analyserL.getFloatTimeDomainData(this.timeL);
    this.analyserR.getFloatTimeDomainData(this.timeR);
    let pL = 0;
    let pR = 0;
    for (let i = 0; i < this.timeL.length; i += 2) {
      const aL = Math.abs(this.timeL[i]);
      const aR = Math.abs(this.timeR[i]);
      if (aL > pL) pL = aL;
      if (aR > pR) pR = aR;
    }
    const tp = Math.max(pL, pR);
    this.metering.peakL = pL;
    this.metering.peakR = pR;
    this.metering.truePeakDbfs = 20 * Math.log10(Math.max(1e-5, tp));
    this.metering.compGrDb = this.fallbackBusComp.reduction || 0;
    this.metering.limGrDb = this.fallbackLimiter.reduction || 0;
    this.metering.clip = tp > MASTER_CEILING_LINEAR;
    return this.metering;
  }

  public startRecording(): boolean {
    if (!this.workletNode) return false;
    this.recChunks = [];
    this.recTotalFrames = 0;
    this.recStopResolve = null;
    this.workletNode.port.postMessage({ type: 'rec-start' });
    return true;
  }

  public stopRecording(): Promise<{ interleaved: Int16Array; frames: number }> {
    if (!this.workletNode) {
      return Promise.resolve({ interleaved: new Int16Array(0), frames: 0 });
    }
    return new Promise((resolve) => {
      this.recStopResolve = resolve;
      this.workletNode!.port.postMessage({ type: 'rec-stop' });
    });
  }

  public dispose(): void {
    this.heartbeatListener = null;
    if (this.setRecorderNode) {
      try {
        this.setRecorderNode.port.onmessage = null;
        this.setRecorderNode.disconnect();
      } catch {
        // ignore
      }
      this.setRecorderNode = null;
    }
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    this.recChunks = [];
    this.recTotalFrames = 0;
    this.recStopResolve = null;
    disconnectNodesSafe(this.ownedNodes);
    this.ownedNodes.length = 0;
  }
}

/**
 * Encodes interleaved Int16 stereo PCM directly into a 16-bit RIFF WAV Blob (zero float conversion).
 */
export function encodeInterleavedInt16ToWavBlob(
  interleaved: Int16Array,
  frames: number,
  sampleRate: number
): Blob {
  const numChannels = 2;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataBytes = frames * blockAlign;
  const outBuf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(outBuf);

  const writeStr = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  new Int16Array(outBuf, 44, frames * 2).set(interleaved.subarray(0, frames * 2));
  return new Blob([outBuf], { type: 'audio/wav' });
}

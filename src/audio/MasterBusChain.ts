/**
 * ARTSS DJ CREATOR — Layer 1 Master Bus Chain (Zero DOM/UI)
 *
 * Signal Topology:
 *   Master Summing Input
 *     -> HPF DC Filter (28 Hz, 2nd-order Butterworth Q = 0.7071)
 *     -> Master Tone Shelf (CLUB / WARM / CLEAN profile)
 *     -> Soft Bus Compressor + Lookahead Brickwall Limiter (-0.5 dBFS ceiling via ESM AudioWorklet)
 *        (with graceful native DynamicsCompressorNode fallback)
 *     -> Stereo Master Analyser (L/R split)
 *     -> AudioContext.destination
 */

import type { MasterSoundProfile } from '../types';
import masterWorkletUrl from './worklets/masterDsp.worklet.ts?worker&url';

export interface MasterMeteringTelemetry {
  peakL: number;
  peakR: number;
  truePeakDbfs: number;
  compGrDb: number;
  limGrDb: number;
  clip: boolean;
}

interface WorkletMeterMsg {
  type: 'meter';
  peakL: number;
  peakR: number;
  truePeakDbfs: number;
  compGrDb: number;
  limGrDb: number;
  clip: boolean;
}

interface WorkletPcmMsg {
  type: 'pcm-chunk';
  interleaved: Int16Array;
  frames: number;
  isFinal: boolean;
}

type WorkletInboundMsg = WorkletMeterMsg | WorkletPcmMsg;

export const MASTER_CEILING_LINEAR = 0.9440608762859234; // Strictly -0.5 dBFS

const registeredContexts = new WeakSet<AudioContext>();

export class MasterBusChain {
  public readonly input: GainNode;
  public readonly analyserL: AnalyserNode;
  public readonly analyserR: AnalyserNode;

  private readonly ctx: AudioContext;
  private readonly dcHighpass: BiquadFilterNode;
  private readonly toneLowShelf: BiquadFilterNode;
  private readonly toneHighShelf: BiquadFilterNode;
  private readonly fallbackBusComp: DynamicsCompressorNode;
  private readonly fallbackLimiter: DynamicsCompressorNode;
  private readonly splitter: ChannelSplitterNode;

  private workletNode: AudioWorkletNode | null = null;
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

    this.input = ctx.createGain();
    this.input.gain.value = 0.86;

    // 1. HPF DC & Sub-Sonic Rumble Filter (28 Hz, Butterworth Q = 0.7071)
    this.dcHighpass = ctx.createBiquadFilter();
    this.dcHighpass.type = 'highpass';
    this.dcHighpass.frequency.value = 28;
    this.dcHighpass.Q.value = Math.SQRT1_2;

    // Subtle master bus character shelves
    this.toneLowShelf = ctx.createBiquadFilter();
    this.toneLowShelf.type = 'lowshelf';
    this.toneLowShelf.frequency.value = 72;
    this.toneLowShelf.gain.value = 0.7;

    this.toneHighShelf = ctx.createBiquadFilter();
    this.toneHighShelf.type = 'highshelf';
    this.toneHighShelf.frequency.value = 11500;
    this.toneHighShelf.gain.value = 0.4;

    // Native fallback bus compressor + brickwall limiter (bypassed when AudioWorklet attaches)
    this.fallbackBusComp = ctx.createDynamicsCompressor();
    this.fallbackBusComp.threshold.value = -12;
    this.fallbackBusComp.knee.value = 8;
    this.fallbackBusComp.ratio.value = 2.6;
    this.fallbackBusComp.attack.value = 0.012;
    this.fallbackBusComp.release.value = 0.14;

    this.fallbackLimiter = ctx.createDynamicsCompressor();
    this.fallbackLimiter.threshold.value = -1.0;
    this.fallbackLimiter.knee.value = 0;
    this.fallbackLimiter.ratio.value = 20;
    this.fallbackLimiter.attack.value = 0.001;
    this.fallbackLimiter.release.value = 0.06;

    // Stereo Master Analysers (L/R)
    this.splitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserL.fftSize = 256;
    this.analyserR = ctx.createAnalyser();
    this.analyserR.fftSize = 256;
    this.timeL = new Float32Array(new ArrayBuffer(this.analyserL.fftSize * 4));
    this.timeR = new Float32Array(new ArrayBuffer(this.analyserR.fftSize * 4));

    // Wire default native graph immediately so audio works synchronously before async Worklet load
    this.input
      .connect(this.dcHighpass)
      .connect(this.toneLowShelf)
      .connect(this.toneHighShelf)
      .connect(this.fallbackBusComp)
      .connect(this.fallbackLimiter);

    this.fallbackLimiter.connect(this.splitter);
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);
    this.fallbackLimiter.connect(ctx.destination);
  }

  public async attachWorklet(): Promise<boolean> {
    if (this.workletNode) return true;
    if (typeof AudioWorkletNode === 'undefined' || !this.ctx.audioWorklet) {
      return false;
    }

    try {
      if (!registeredContexts.has(this.ctx)) {
        await this.ctx.audioWorklet.addModule(masterWorkletUrl);
        registeredContexts.add(this.ctx);
      }

      const node = new AudioWorkletNode(this.ctx, 'artss-master-bus-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      node.port.onmessage = (event: MessageEvent<WorkletInboundMsg>) => {
        const msg = event.data;
        if (!msg) return;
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

      // Swap cleanly from fallback compressor/limiter to ESM AudioWorklet bus processor
      this.toneHighShelf.disconnect();
      this.fallbackLimiter.disconnect();
      this.toneHighShelf.connect(node);
      node.connect(this.splitter);
      node.connect(this.ctx.destination);
      this.workletNode = node;
      return true;
    } catch {
      return false;
    }
  }

  public get hasWorklet(): boolean {
    return this.workletNode !== null;
  }

  public setProfile(profile: MasterSoundProfile): void {
    const t = this.ctx.currentTime;
    const cfg =
      profile === 'warm'
        ? { lowDb: 1.4, highDb: -0.3, thresh: -12.0, ratio: 2.8, makeup: 0.9 }
        : profile === 'flat'
          ? { lowDb: 0.0, highDb: 0.0, thresh: -10.0, ratio: 1.9, makeup: 0.3 }
          : { lowDb: 0.9, highDb: 0.5, thresh: -11.5, ratio: 2.6, makeup: 0.8 };

    this.toneLowShelf.gain.setTargetAtTime(cfg.lowDb, t, 0.03);
    this.toneHighShelf.gain.setTargetAtTime(cfg.highDb, t, 0.03);

    if (this.workletNode) {
      const p = this.workletNode.parameters;
      p.get('compThresholdDb')?.setTargetAtTime(cfg.thresh, t, 0.03);
      p.get('compRatio')?.setTargetAtTime(cfg.ratio, t, 0.03);
      p.get('compMakeupDb')?.setTargetAtTime(cfg.makeup, t, 0.03);
      p.get('ceiling')?.setTargetAtTime(MASTER_CEILING_LINEAR, t, 0.015);
    } else {
      this.fallbackBusComp.threshold.setTargetAtTime(cfg.thresh, t, 0.03);
      this.fallbackBusComp.ratio.setTargetAtTime(cfg.ratio, t, 0.03);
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
    try {
      this.input.disconnect();
      this.dcHighpass.disconnect();
      this.toneLowShelf.disconnect();
      this.toneHighShelf.disconnect();
      this.fallbackBusComp.disconnect();
      this.fallbackLimiter.disconnect();
      this.splitter.disconnect();
      this.analyserL.disconnect();
      this.analyserR.disconnect();
    } catch {
      // ignore
    }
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

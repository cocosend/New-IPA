/**
 * ARTSS DJ CREATOR — ESM AudioWorkletProcessor: Studio Master Bus + iOS Background Heartbeat
 *
 * Strictly zero heap allocations inside `process()`:
 * 1. Delegates all DSP to preallocated `MasterBusDspCore`:
 *    - Soft Bus Glue Compressor (12ms attack / 145ms club release)
 *    - C1-smooth Soft-Knee Analog Club Saturator (tanh/cubic upper-peak glue)
 *    - 3.0 ms Monotonic Lookahead True-Peak Limiter (-0.5 dBFS ceiling, 4x Hermite ISP, pump-free dual release)
 * 2. Step 10 AudioWorklet Quantum Heartbeat (0 heap allocations):
 *    - Integer 128-sample quantum counter inside `process()`.
 *    - Emits reusable scalar `{ type: 'hb', tick, audioTime, intervalMs }` every
 *      8 quanta (21.33 ms @ 48 kHz) or 7 quanta (20.32 ms @ 44.1 kHz).
 *    - Immune to iOS WebKit 1 Hz background timer throttling.
 * 3. Reuses a single preallocated telemetry message object (`meterMsg`) + params scratch object
 *    so steady-state `process()` creates 0 GC objects on the realtime audio thread.
 * 4. Optional Int16 TPDF-dithered streaming capture for live WAV recording.
 */

import {
  MASTER_CEILING_MINUS_0_5_DBFS,
  MasterBusDspCore,
  type MasterBlockMetrics,
} from '../dsp/masterBusDsp';
import {
  computeHeartbeatIntervalMs,
  computeHeartbeatQuanta,
} from '../dsp/workletHeartbeat';

interface AudioParamDescriptor {
  readonly name: string;
  readonly defaultValue?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly automationRate?: 'a-rate' | 'k-rate';
}

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: unknown) => AudioWorkletProcessor
): void;

declare const sampleRate: number;
declare const currentTime: number;

interface WorkletControlMsg {
  type: 'rec-start' | 'rec-stop';
}

const REC_CHUNK_FRAMES = 4096;

const BaseAudioWorkletProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {
        readonly port = {
          onmessage: null,
          postMessage: () => {},
        } as unknown as MessagePort;
      } as unknown as typeof AudioWorkletProcessor);

export class ArtssMasterBusProcessor extends BaseAudioWorkletProcessor {
  private readonly dsp: MasterBusDspCore;

  // Step 10 Zero-Allocation Quantum Heartbeat state
  private readonly heartbeatQuanta: number;
  private readonly heartbeatIntervalMs: number;
  private quantumCounter = 0;
  private heartbeatTick = 0;
  private readonly heartbeatMsg = {
    type: 'hb' as const,
    tick: 0,
    audioTime: 0,
    intervalMs: 21.333333333333332,
  };

  // Preallocated scratch structs for strictly zero-allocation process()
  private readonly paramsScratch = {
    compThresholdDb: -11.5,
    compRatio: 2.6,
    compMakeupDb: 0.8,
    satDrive: 1.15,
    ceiling: MASTER_CEILING_MINUS_0_5_DBFS,
  };

  private readonly metricsScratch: MasterBlockMetrics = {
    peakL: 0,
    peakR: 0,
    truePeak: 0,
    compMinGain: 1.0,
    limMinGain: 1.0,
    clipped: false,
  };

  private readonly meterMsg = {
    type: 'meter' as const,
    peakL: 0,
    peakR: 0,
    truePeakDbfs: -60,
    compGrDb: 0,
    limGrDb: 0,
    clip: false,
  };

  private meterCounter = 0;

  // Int16 PCM streaming recorder (interleaved stereo L/R, half RAM vs Float32)
  private isRecording = false;
  private readonly recBuf = new Int16Array(REC_CHUNK_FRAMES * 2);
  private recFrames = 0;
  private ditherSeed = 0x9e3779b9;

  static get parameterDescriptors(): AudioParamDescriptor[] {
    return [
      { name: 'compThresholdDb', defaultValue: -11.5, minValue: -30, maxValue: 0, automationRate: 'k-rate' },
      { name: 'compRatio', defaultValue: 2.6, minValue: 1, maxValue: 12, automationRate: 'k-rate' },
      { name: 'compMakeupDb', defaultValue: 0.8, minValue: -6, maxValue: 12, automationRate: 'k-rate' },
      { name: 'satDrive', defaultValue: 1.15, minValue: 0, maxValue: 2.0, automationRate: 'k-rate' },
      { name: 'ceiling', defaultValue: MASTER_CEILING_MINUS_0_5_DBFS, minValue: 0.5, maxValue: MASTER_CEILING_MINUS_0_5_DBFS, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    const sr = Math.max(8000, typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000);
    this.dsp = new MasterBusDspCore(sr);
    this.heartbeatQuanta = computeHeartbeatQuanta(sr);
    this.heartbeatIntervalMs = computeHeartbeatIntervalMs(sr);
    this.heartbeatMsg.intervalMs = this.heartbeatIntervalMs;

    this.port.onmessage = (event: MessageEvent<WorkletControlMsg>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'rec-start') {
        this.isRecording = true;
        this.recFrames = 0;
      } else if (msg.type === 'rec-stop') {
        this.flushRecordingChunk(true);
        this.isRecording = false;
        this.recFrames = 0;
      }
    };
  }

  private tickQuantumHeartbeat(): void {
    this.quantumCounter = (this.quantumCounter + 1) | 0;
    if (this.quantumCounter >= this.heartbeatQuanta) {
      this.quantumCounter = 0;
      this.heartbeatTick = (this.heartbeatTick + 1) | 0;
      this.heartbeatMsg.tick = this.heartbeatTick;
      this.heartbeatMsg.audioTime = typeof currentTime === 'number' ? currentTime : 0;
      this.port.postMessage(this.heartbeatMsg);
    }
  }

  private nextDither(): number {
    // Fast xorshift32 TPDF dither in [-1, 1] LSB
    let x = this.ditherSeed | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const r1 = ((x >>> 0) & 0xffff) / 65536;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const r2 = ((x >>> 0) & 0xffff) / 65536;
    this.ditherSeed = x;
    return r1 - r2;
  }

  private flushRecordingChunk(isFinal: boolean): void {
    if (this.recFrames > 0) {
      const out = this.recBuf.slice(0, this.recFrames * 2);
      this.port.postMessage(
        { type: 'pcm-chunk', interleaved: out, frames: this.recFrames, isFinal },
        [out.buffer]
      );
      this.recFrames = 0;
    } else if (isFinal) {
      this.port.postMessage({ type: 'pcm-chunk', interleaved: new Int16Array(0), frames: 0, isFinal: true });
    }
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean {
    // Always advance the zero-allocation quantum Heartbeat so LookaheadScheduler
    // remains locked to the iOS audio thread even across silent transitions/pauses.
    this.tickQuantumHeartbeat();

    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : outL;
    const blockLen = outL.length;

    if (!input || input.length === 0 || !input[0]) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 && input[1] ? input[1] : inL;

    // Populate preallocated parameter scratch (0 allocations)
    const ps = this.paramsScratch;
    ps.compThresholdDb = parameters.compThresholdDb[0];
    ps.compRatio = parameters.compRatio[0];
    ps.compMakeupDb = parameters.compMakeupDb[0];
    ps.satDrive = parameters.satDrive ? parameters.satDrive[0] : 1.15;
    ps.ceiling = parameters.ceiling[0];

    this.dsp.processBlock(inL, inR, outL, outR, blockLen, ps, this.metricsScratch);

    // Optional Int16 TPDF-dithered capture when recording is enabled
    if (this.isRecording) {
      for (let i = 0; i < blockLen; i++) {
        const idx2 = this.recFrames * 2;
        const sL = Math.max(-32768, Math.min(32767, Math.round(outL[i] * 32767 + this.nextDither())));
        const sR = Math.max(-32768, Math.min(32767, Math.round(outR[i] * 32767 + this.nextDither())));
        this.recBuf[idx2] = sL;
        this.recBuf[idx2 + 1] = sR;
        this.recFrames++;
        if (this.recFrames >= REC_CHUNK_FRAMES) {
          this.flushRecordingChunk(false);
        }
      }
    }

    // Emit lock-free metering snapshot every 1536 samples (~35ms) using preallocated `meterMsg`
    this.meterCounter += blockLen;
    if (this.meterCounter >= 1536) {
      const m = this.metricsScratch;
      const msg = this.meterMsg;
      msg.peakL = m.peakL;
      msg.peakR = m.peakR;
      msg.truePeakDbfs = 20 * Math.log10(Math.max(1e-5, m.truePeak));
      msg.compGrDb = 20 * Math.log10(Math.max(0.05, m.compMinGain));
      msg.limGrDb = 20 * Math.log10(Math.max(0.05, m.limMinGain));
      msg.clip = m.clipped;
      this.port.postMessage(msg);

      this.meterCounter = 0;
      m.peakL = 0;
      m.peakR = 0;
      m.truePeak = 0;
      m.compMinGain = 1.0;
      m.limMinGain = 1.0;
      m.clipped = false;
    }

    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('artss-master-bus-processor', ArtssMasterBusProcessor);
}

export default '/assets/masterDsp.worklet.js';

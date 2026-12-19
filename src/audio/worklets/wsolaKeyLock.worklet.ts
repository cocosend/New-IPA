/**
 * ARTSS DJ CREATOR — ESM AudioWorkletProcessor: True Key-Lock WSOLA Pitch-Compensator
 *
 * Strictly zero heap allocations inside `process()`:
 * - Delegates all DSP to preallocated `WsolaPitchCore` (56 KB @ 48 kHz, <= 64 KB/deck).
 * - Controlled exclusively via k-rate AudioParams (`tempoRatio`, `wetMix`, `latencyMix`)
 *   driven by anti-click `scheduleLinearSegment` / `cancelAndRampTo` ramps on the main thread.
 */

import {
  WSOLA_MAX_TEMPO_RATIO,
  WSOLA_MIN_TEMPO_RATIO,
  WsolaPitchCore,
} from '../dsp/wsolaPitchCore';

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

const BaseAudioWorkletProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {
        readonly port = {
          onmessage: null,
          postMessage: () => {},
        } as unknown as MessagePort;
      } as unknown as typeof AudioWorkletProcessor);

export class ArtssWsolaKeyLockProcessor extends BaseAudioWorkletProcessor {
  private readonly core: WsolaPitchCore;

  static get parameterDescriptors(): AudioParamDescriptor[] {
    return [
      {
        name: 'tempoRatio',
        defaultValue: 1.0,
        minValue: WSOLA_MIN_TEMPO_RATIO,
        maxValue: WSOLA_MAX_TEMPO_RATIO,
        automationRate: 'k-rate',
      },
      {
        name: 'wetMix',
        defaultValue: 0.0,
        minValue: 0.0,
        maxValue: 1.0,
        automationRate: 'k-rate',
      },
      {
        name: 'latencyMix',
        defaultValue: 1.0,
        minValue: 0.0,
        maxValue: 1.0,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    const sr = Math.max(16000, typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000);
    this.core = new WsolaPitchCore(sr);
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean {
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

    const tempoRatio = parameters.tempoRatio ? parameters.tempoRatio[0] : 1.0;
    const wetMix = parameters.wetMix ? parameters.wetMix[0] : 0.0;
    const latencyMix = parameters.latencyMix ? parameters.latencyMix[0] : 1.0;

    this.core.processBlock(inL, inR, outL, outR, blockLen, tempoRatio, wetMix, latencyMix);
    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('artss-wsola-keylock-processor', ArtssWsolaKeyLockProcessor);
}

export default '/assets/wsolaKeyLock.worklet.js';

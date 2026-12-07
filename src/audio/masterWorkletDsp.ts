/**
 * Realtime-Safe Master Bus AudioWorklet DSP & Studio 16-bit PCM WAV Encoder
 *
 * AudioWorkletProcessor features:
 * - Zero heap allocations inside process() when idle
 * - Denormal protection (flush-to-zero threshold 1e-24)
 * - Smoothed analog soft-clip saturation (tanh-style rational curve)
 * - True-peak stereo ceiling guard (+/- 0.995)
 * - Lock-free transferable Float32 stereo block capture for lossless PCM WAV export
 */

const WORKLET_PROCESSOR_NAME = 'artss-master-dsp-processor';

const WORKLET_SOURCE = `
class ArtssMasterDspProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'drive',
        defaultValue: 0,
        minValue: 0,
        maxValue: 1,
        automationRate: 'k-rate',
      },
      {
        name: 'ceiling',
        defaultValue: 0.992,
        minValue: 0.5,
        maxValue: 1.0,
        automationRate: 'k-rate',
      },
      {
        name: 'stereoWidth',
        defaultValue: 1.04,
        minValue: 0.5,
        maxValue: 1.6,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    this._recording = false;
    this._smoothedDrive = 0;
    this._smoothedWidth = 1.04;
    this._dcPrevInL = 0;
    this._dcPrevOutL = 0;
    this._dcPrevInR = 0;
    this._dcPrevOutR = 0;
    this._chunkSize = 4096;
    this._capL = new Float32Array(this._chunkSize);
    this._capR = new Float32Array(this._chunkSize);
    this._capPos = 0;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'startCapture') {
        this._capPos = 0;
        this._recording = true;
      } else if (msg.type === 'stopCapture') {
        this._recording = false;
        if (this._capPos > 0) {
          const outL = this._capL.slice(0, this._capPos);
          const outR = this._capR.slice(0, this._capPos);
          this._capPos = 0;
          this.port.postMessage(
            { type: 'pcmChunk', left: outL, right: outR },
            [outL.buffer, outR.buffer]
          );
        }
        this.port.postMessage({ type: 'captureStopped' });
      }
    };
  }

  _softClip(x, preGain, invComp, ceiling, asymBias) {
    // Flush denormals
    if (x > -1e-24 && x < 1e-24) return 0;
    let y = x;
    if (preGain > 1.001) {
      // Subtle asymmetric 2nd-harmonic analog transformer warmth
      const warm = x + asymBias * x * x;
      const driven = warm * preGain;
      // Smooth rational tanh approximation: x * (27 + x^2) / (27 + 9 * x^2)
      const x2 = driven * driven;
      if (driven > 3.0) y = 1.0;
      else if (driven < -3.0) y = -1.0;
      else y = (driven * (27.0 + x2)) / (27.0 + 9.0 * x2);
      y *= invComp;
    }
    if (y > ceiling) return ceiling;
    if (y < -ceiling) return -ceiling;
    return y;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const inL = input && input.length > 0 ? input[0] : null;
    const inR = input && input.length > 1 ? input[1] : inL;

    const targetDrive = parameters.drive[0];
    const ceiling = parameters.ceiling[0];
    const targetWidth = parameters.stereoWidth[0];
    const len = outL.length;

    // One-pole smooth parameters per block
    this._smoothedDrive += (targetDrive - this._smoothedDrive) * 0.12;
    this._smoothedWidth += (targetWidth - this._smoothedWidth) * 0.12;
    const d = this._smoothedDrive;
    const w = this._smoothedWidth;
    const preGain = 1.0 + d * 4.2;
    const invComp = 1.0 / (1.0 + d * 0.42);
    const asymBias = d * 0.048;
    const dcR = 0.9965;

    let pInL = this._dcPrevInL;
    let pOutL = this._dcPrevOutL;
    let pInR = this._dcPrevInR;
    let pOutR = this._dcPrevOutR;

    for (let i = 0; i < len; i++) {
      const rawL = inL ? inL[i] : 0;
      const rawR = inR ? inR[i] : 0;

      // Mid/Side Stereo Field Processing
      const mid = 0.5 * (rawL + rawR);
      const side = 0.5 * (rawL - rawR) * w;
      const msL = mid + side;
      const msR = mid - side;

      // Analog transformer soft-clip
      const satL = this._softClip(msL, preGain, invComp, ceiling, asymBias);
      const satR = this._softClip(msR, preGain, invComp, ceiling, asymBias);

      // 20Hz DC-blocker to strip any asymmetric even-harmonic DC offset
      let sL = satL - pInL + dcR * pOutL;
      let sR = satR - pInR + dcR * pOutR;
      if (sL > -1e-24 && sL < 1e-24) sL = 0;
      if (sR > -1e-24 && sR < 1e-24) sR = 0;
      pInL = satL;
      pOutL = sL;
      pInR = satR;
      pOutR = sR;

      if (sL > ceiling) sL = ceiling;
      else if (sL < -ceiling) sL = -ceiling;
      if (sR > ceiling) sR = ceiling;
      else if (sR < -ceiling) sR = -ceiling;

      outL[i] = sL;
      if (outR) outR[i] = sR;

      if (this._recording) {
        this._capL[this._capPos] = sL;
        this._capR[this._capPos] = sR;
        this._capPos++;
        if (this._capPos >= this._chunkSize) {
          const flushL = this._capL;
          const flushR = this._capR;
          this._capL = new Float32Array(this._chunkSize);
          this._capR = new Float32Array(this._chunkSize);
          this._capPos = 0;
          this.port.postMessage(
            { type: 'pcmChunk', left: flushL, right: flushR },
            [flushL.buffer, flushR.buffer]
          );
        }
      }
    }

    this._dcPrevInL = pInL;
    this._dcPrevOutL = pOutL;
    this._dcPrevInR = pInR;
    this._dcPrevOutR = pOutR;

    return true;
  }
}

registerProcessor('${WORKLET_PROCESSOR_NAME}', ArtssMasterDspProcessor);
`;

export interface MasterWorkletHandle {
  node: AudioWorkletNode;
  setDrive: (amount: number, time?: number) => void;
  setCeilingLinear: (ceiling: number, time?: number) => void;
  setStereoWidth: (width: number, time?: number) => void;
  startPcmCapture: () => void;
  stopPcmCapture: () => Promise<{ left: Float32Array[]; right: Float32Array[] }>;
  dispose: () => void;
}

export async function createMasterWorkletDsp(
  ctx: AudioContext
): Promise<MasterWorkletHandle | null> {
  if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) {
    return null;
  }

  let blobUrl: string | null = null;
  try {
    const blob = new Blob([WORKLET_SOURCE], {
      type: 'application/javascript',
    });
    blobUrl = URL.createObjectURL(blob);
    await ctx.audioWorklet.addModule(blobUrl);
    URL.revokeObjectURL(blobUrl);
    blobUrl = null;

    const node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    let chunksL: Float32Array[] = [];
    let chunksR: Float32Array[] = [];
    let stopResolver:
      | ((val: { left: Float32Array[]; right: Float32Array[] }) => void)
      | null = null;

    node.port.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pcmChunk') {
        chunksL.push(msg.left as Float32Array);
        chunksR.push(msg.right as Float32Array);
      } else if (msg.type === 'captureStopped' && stopResolver) {
        const res = stopResolver;
        stopResolver = null;
        const result = { left: chunksL, right: chunksR };
        chunksL = [];
        chunksR = [];
        res(result);
      }
    };

    const driveParam = node.parameters.get('drive');
    const ceilingParam = node.parameters.get('ceiling');
    const widthParam = node.parameters.get('stereoWidth');

    return {
      node,
      setDrive(amount: number, time?: number) {
        if (!driveParam) return;
        const clamped = Math.max(0, Math.min(1, amount));
        const t = time ?? ctx.currentTime;
        driveParam.setTargetAtTime(clamped, t, 0.015);
      },
      setCeilingLinear(ceiling: number, time?: number) {
        if (!ceilingParam) return;
        const clamped = Math.max(0.5, Math.min(1, ceiling));
        const t = time ?? ctx.currentTime;
        ceilingParam.setTargetAtTime(clamped, t, 0.015);
      },
      setStereoWidth(width: number, time?: number) {
        if (!widthParam) return;
        const clamped = Math.max(0.5, Math.min(1.6, width));
        const t = time ?? ctx.currentTime;
        widthParam.setTargetAtTime(clamped, t, 0.02);
      },
      startPcmCapture() {
        chunksL = [];
        chunksR = [];
        node.port.postMessage({ type: 'startCapture' });
      },
      stopPcmCapture() {
        return new Promise((resolve) => {
          stopResolver = resolve;
          node.port.postMessage({ type: 'stopCapture' });
          window.setTimeout(() => {
            if (stopResolver) {
              const res = stopResolver;
              stopResolver = null;
              const result = { left: chunksL, right: chunksR };
              chunksL = [];
              chunksR = [];
              res(result);
            }
          }, 350);
        });
      },
      dispose() {
        try {
          node.port.onmessage = null;
          node.disconnect();
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    }
    console.warn('AudioWorklet DSP unavailable, using native Web Audio fallback:', err);
    return null;
  }
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Encodes stereo Float32Array chunks into a standard 16-bit PCM RIFF/WAVE Blob.
 */
export function encodeStereoPcmToWav(
  leftChunks: Float32Array[],
  rightChunks: Float32Array[],
  sampleRate: number
): Blob {
  let totalFrames = 0;
  for (let i = 0; i < leftChunks.length; i++) {
    totalFrames += leftChunks[i].length;
  }

  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = totalFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let byteOffset = 44;
  for (let c = 0; c < leftChunks.length; c++) {
    const chL = leftChunks[c];
    const chR = rightChunks[c] ?? chL;
    for (let i = 0; i < chL.length; i++) {
      const sL = Math.max(-1, Math.min(1, chL[i]));
      const sR = Math.max(-1, Math.min(1, chR[i]));
      view.setInt16(byteOffset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
      byteOffset += 2;
      view.setInt16(byteOffset, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
      byteOffset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Encodes a Web Audio AudioBuffer directly into a 16-bit PCM Stereo WAV Blob.
 */
export function encodeAudioBufferToWav(audioBuffer: AudioBuffer): Blob {
  const left = audioBuffer.getChannelData(0);
  const right =
    audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;
  return encodeStereoPcmToWav([left], [right], audioBuffer.sampleRate);
}

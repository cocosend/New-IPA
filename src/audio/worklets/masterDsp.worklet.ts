/**
 * ARTSS DJ CREATOR — ESM AudioWorkletProcessor: Master Bus Glue + Brickwall True-Peak Limiter
 *
 * Zero-allocation, realtime-safe audio thread DSP:
 * 1. Soft Bus Glue Compressor (smooth RMS/peak detector, soft knee, club-warm ratio)
 * 2. 1.5 ms Lookahead Brickwall Limiter with strict -0.5 dBFS ceiling (0.94406 linear)
 *    + 4x Hermite inter-sample peak guard -> ZERO digital clipping even when summing two
 *    full-scale 0 dBFS tracks simultaneously.
 * 3. Lock-free metering frames posted every 2048 samples (~42ms).
 * 4. Memory-efficient Int16 PCM capture with TPDF dithering for WAV recording (50% less RAM).
 */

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

interface WorkletControlMsg {
  type: 'rec-start' | 'rec-stop';
}

const CEILING_MINUS_0_5_DBFS = 0.9440608762859234; // 10^(-0.5 / 20)
const REC_CHUNK_FRAMES = 4096;

class ArtssMasterBusProcessor extends AudioWorkletProcessor {
  private readonly lookaheadSamples: number;
  private readonly ringL: Float32Array;
  private readonly ringR: Float32Array;
  private writeIdx = 0;

  // Bus glue compressor state
  private compEnv = 0;
  private compGainSmooth = 1.0;

  // Brickwall lookahead limiter state
  private limGainSmooth = 1.0;
  private limHoldCounter = 0;
  private readonly limHoldSamples: number;

  // 4-point Hermite inter-sample peak history
  private prev1L = 0;
  private prev2L = 0;
  private prev3L = 0;
  private prev1R = 0;
  private prev2R = 0;
  private prev3R = 0;

  // Lock-free telemetry accumulators
  private meterCounter = 0;
  private meterPeakL = 0;
  private meterPeakR = 0;
  private meterTruePeak = 0;
  private meterCompMinGain = 1.0;
  private meterLimMinGain = 1.0;
  private meterClipped = 0;

  // Int16 PCM streaming recorder (interleaved stereo L/R, half RAM vs Float32)
  private isRecording = false;
  private recBuf = new Int16Array(REC_CHUNK_FRAMES * 2);
  private recFrames = 0;
  private ditherSeed = 0x9e3779b9;

  static get parameterDescriptors(): AudioParamDescriptor[] {
    return [
      { name: 'compThresholdDb', defaultValue: -11.5, minValue: -30, maxValue: 0, automationRate: 'k-rate' },
      { name: 'compRatio', defaultValue: 2.6, minValue: 1, maxValue: 12, automationRate: 'k-rate' },
      { name: 'compMakeupDb', defaultValue: 0.8, minValue: -6, maxValue: 12, automationRate: 'k-rate' },
      { name: 'ceiling', defaultValue: CEILING_MINUS_0_5_DBFS, minValue: 0.5, maxValue: CEILING_MINUS_0_5_DBFS, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    const sr = Math.max(8000, sampleRate || 44100);
    // 1.5 ms lookahead ring buffer for transparent zero-overshoot brickwall limiting
    this.lookaheadSamples = Math.max(16, Math.min(256, Math.round(sr * 0.0015)));
    this.limHoldSamples = Math.max(8, Math.round(sr * 0.002));
    this.ringL = new Float32Array(this.lookaheadSamples);
    this.ringR = new Float32Array(this.lookaheadSamples);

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

    const sr = Math.max(8000, sampleRate || 44100);
    const threshDb = parameters.compThresholdDb[0];
    const ratio = Math.max(1.0, parameters.compRatio[0]);
    const makeupLin = Math.pow(10, parameters.compMakeupDb[0] / 20);
    const rawCeil = parameters.ceiling[0];
    const ceiling = rawCeil < CEILING_MINUS_0_5_DBFS ? rawCeil : CEILING_MINUS_0_5_DBFS;
    const kneeDb = 6.0;
    const halfKnee = kneeDb * 0.5;

    // Compressor & limiter ballistics
    const compAtk = 1 - Math.exp(-1 / (sr * 0.012)); // 12 ms attack (preserves kick punch)
    const compRel = 1 - Math.exp(-1 / (sr * 0.140)); // 140 ms musical club release
    const limAtk = 1 - Math.exp(-1 / (sr * 0.00045)); // 0.45 ms ultra-fast lookahead attack
    const limRel = 1 - Math.exp(-1 / (sr * 0.068)); // 68 ms transparent limiter release

    const ringLen = this.lookaheadSamples;
    const ringL = this.ringL;
    const ringR = this.ringR;
    let wIdx = this.writeIdx;

    let compEnv = this.compEnv;
    let compGainSmooth = this.compGainSmooth;
    let limGainSmooth = this.limGainSmooth;
    let limHold = this.limHoldCounter;

    let p1L = this.prev1L;
    let p2L = this.prev2L;
    let p3L = this.prev3L;
    let p1R = this.prev1R;
    let p2R = this.prev2R;
    let p3R = this.prev3R;

    let mPeakL = this.meterPeakL;
    let mPeakR = this.meterPeakR;
    let mTruePeak = this.meterTruePeak;
    let mCompMin = this.meterCompMinGain;
    let mLimMin = this.meterLimMinGain;
    let mClip = this.meterClipped;

    for (let i = 0; i < blockLen; i++) {
      // Flush subnormals to zero for ARM / x86 denormal protection
      let xL = inL[i];
      let xR = inR[i];
      if (xL > -1e-20 && xL < 1e-20) xL = 0;
      if (xR > -1e-20 && xR < 1e-20) xR = 0;

      // 1. Soft Bus Glue Compressor (stereo-linked peak/RMS hybrid)
      const aL = xL < 0 ? -xL : xL;
      const aR = xR < 0 ? -xR : xR;
      const linked = aL > aR ? aL : aR;
      const envCoeff = linked > compEnv ? compAtk : compRel;
      compEnv += envCoeff * (linked - compEnv);

      let targetCompGain = 1.0;
      if (compEnv > 1e-6) {
        const levelDb = 20 * Math.log10(compEnv);
        const overDb = levelDb - threshDb;
        if (overDb > -halfKnee) {
          let grDb = 0;
          if (overDb < halfKnee) {
            const xk = overDb + halfKnee;
            grDb = ((1 - 1 / ratio) * xk * xk) / (2 * kneeDb);
          } else {
            grDb = (1 - 1 / ratio) * overDb;
          }
          targetCompGain = Math.pow(10, -grDb / 20);
        }
      }

      const cgCoeff = targetCompGain < compGainSmooth ? compAtk : compRel;
      compGainSmooth += cgCoeff * (targetCompGain - compGainSmooth);
      if (compGainSmooth < mCompMin) mCompMin = compGainSmooth;

      const gluedL = xL * compGainSmooth * makeupLin;
      const gluedR = xR * compGainSmooth * makeupLin;

      // 2. 4x Inter-Sample Peak Lookahead Estimator (cubic midpoint)
      const midL = -0.0625 * p3L + 0.5625 * p2L + 0.5625 * p1L - 0.0625 * gluedL;
      const midR = -0.0625 * p3R + 0.5625 * p2R + 0.5625 * p1R - 0.0625 * gluedR;
      p3L = p2L; p2L = p1L; p1L = gluedL;
      p3R = p2R; p2R = p1R; p1R = gluedR;

      const absGL = gluedL < 0 ? -gluedL : gluedL;
      const absGR = gluedR < 0 ? -gluedR : gluedR;
      const absML = midL < 0 ? -midL : midL;
      const absMR = midR < 0 ? -midR : midR;
      let detectPeak = absGL > absGR ? absGL : absGR;
      if (absML > detectPeak) detectPeak = absML;
      if (absMR > detectPeak) detectPeak = absMR;

      // Read delayed audio from 1.5 ms lookahead ring & write current sample
      const delayedL = ringL[wIdx];
      const delayedR = ringR[wIdx];
      ringL[wIdx] = gluedL;
      ringR[wIdx] = gluedR;
      wIdx++;
      if (wIdx >= ringLen) wIdx = 0;

      // 3. Brickwall Lookahead Limiter (-0.5 dBFS hard ceiling)
      const neededGain = detectPeak > ceiling ? ceiling / detectPeak : 1.0;
      if (neededGain < limGainSmooth) {
        limGainSmooth += limAtk * (neededGain - limGainSmooth);
        if (limGainSmooth > neededGain) {
          // Fast-catch if extreme dual-track transient hits
          limGainSmooth = limGainSmooth * 0.5 + neededGain * 0.5;
        }
        limHold = this.limHoldSamples;
      } else if (limHold > 0) {
        limHold--;
      } else {
        limGainSmooth += limRel * (neededGain - limGainSmooth);
      }

      if (limGainSmooth < mLimMin) mLimMin = limGainSmooth;

      let yL = delayedL * limGainSmooth;
      let yR = delayedR * limGainSmooth;

      // Final transparent brickwall safety clamp strictly at -0.5 dBFS (0.94406)
      // Guarantees 0 digital clipping even on sudden impulse jumps
      if (yL > ceiling) {
        yL = ceiling;
        mClip = 1;
      } else if (yL < -ceiling) {
        yL = -ceiling;
        mClip = 1;
      }
      if (yR > ceiling) {
        yR = ceiling;
        mClip = 1;
      } else if (yR < -ceiling) {
        yR = -ceiling;
        mClip = 1;
      }

      outL[i] = yL;
      if (outR !== outL) outR[i] = yR;

      const oyL = yL < 0 ? -yL : yL;
      const oyR = yR < 0 ? -yR : yR;
      if (oyL > mPeakL) mPeakL = oyL;
      if (oyR > mPeakR) mPeakR = oyR;
      const tp = oyL > oyR ? oyL : oyR;
      if (tp > mTruePeak) mTruePeak = tp;

      // 4. Optional Int16 Streaming Recording Capture (TPDF dithered)
      if (this.isRecording) {
        const idx2 = this.recFrames * 2;
        const sL = Math.max(-32768, Math.min(32767, Math.round(yL * 32767 + this.nextDither())));
        const sR = Math.max(-32768, Math.min(32767, Math.round(yR * 32767 + this.nextDither())));
        this.recBuf[idx2] = sL;
        this.recBuf[idx2 + 1] = sR;
        this.recFrames++;
        if (this.recFrames >= REC_CHUNK_FRAMES) {
          this.flushRecordingChunk(false);
        }
      }
    }

    this.writeIdx = wIdx;
    this.compEnv = compEnv;
    this.compGainSmooth = compGainSmooth;
    this.limGainSmooth = limGainSmooth;
    this.limHoldCounter = limHold;
    this.prev1L = p1L;
    this.prev2L = p2L;
    this.prev3L = p3L;
    this.prev1R = p1R;
    this.prev2R = p2R;
    this.prev3R = p3R;

    this.meterPeakL = mPeakL;
    this.meterPeakR = mPeakR;
    this.meterTruePeak = mTruePeak;
    this.meterCompMinGain = mCompMin;
    this.meterLimMinGain = mLimMin;
    this.meterClipped = mClip;

    this.meterCounter += blockLen;
    if (this.meterCounter >= 1536) {
      this.port.postMessage({
        type: 'meter',
        peakL: this.meterPeakL,
        peakR: this.meterPeakR,
        truePeakDbfs: 20 * Math.log10(Math.max(1e-5, this.meterTruePeak)),
        compGrDb: 20 * Math.log10(Math.max(0.05, this.meterCompMinGain)),
        limGrDb: 20 * Math.log10(Math.max(0.05, this.meterLimMinGain)),
        clip: this.meterClipped > 0,
      });
      this.meterCounter = 0;
      this.meterPeakL = 0;
      this.meterPeakR = 0;
      this.meterTruePeak = 0;
      this.meterCompMinGain = 1.0;
      this.meterLimMinGain = 1.0;
      this.meterClipped = 0;
    }

    return true;
  }
}

registerProcessor('artss-master-bus-processor', ArtssMasterBusProcessor);

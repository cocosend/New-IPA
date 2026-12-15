/**
 * Realtime-Safe Master Bus AudioWorklet DSP & Studio 16-bit PCM WAV Encoder
 *
 * C++-inspired DSP guardrails:
 * - Strict zero heap allocation inside process() (recycled transferable PCM capture pool)
 * - Dynamic render-quantum handling (reads outputs[0][0].length; never hardcodes 128)
 * - Sample-rate adaptive per-sample 1-pole exponential parameter smoothing (zero zipper noise)
 * - 2nd-order Butterworth 24Hz sub-sonic high-pass biquad (Direct Form II Transposed)
 * - Stereo-linked soft-knee peak-envelope brickwall limiter with real gain-reduction metering
 * - Denormal protection (flush-to-zero threshold 1e-24)
 * - Rational tanh analog transformer saturation + Mid/Side stereo field width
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
      {
        name: 'outputGain',
        defaultValue: 1.0,
        minValue: 0.0,
        maxValue: 2.0,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    const sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;

    // Sample-accurate 1-pole exponential smoother coefficients
    this._paramSmooth = 1.0 - Math.exp(-1.0 / (0.010 * sr));
    this._smoothedDrive = 0;
    this._smoothedWidth = 1.04;
    this._smoothedCeiling = 0.992;
    this._smoothedOutGain = 1.0;

    // 110 Hz Mono-Bass crossover on Mid/Side side channel (keeps sub-bass rock-solid centered)
    this._sideLpAlpha = 1.0 - Math.exp((-2.0 * Math.PI * 110.0) / sr);
    this._sideLp = 0;

    // 135 Hz Sub-Clean Saturation crossover (keeps <135 Hz phase-pure, warms harmonics above)
    this._satSubAlpha = 1.0 - Math.exp((-2.0 * Math.PI * 135.0) / sr);
    this._satSubL = 0;
    this._satSubR = 0;

    // 5.5 kHz High-Frequency Analog Air Shelf split (adds silky upper sheen proportional to drive)
    this._airHpAlpha = 1.0 - Math.exp((-2.0 * Math.PI * 5500.0) / sr);
    this._airLpL = 0;
    this._airLpR = 0;

    // 2nd-order Butterworth 24Hz Sub-Sonic High-Pass Biquad (DF-II Transposed)
    const fc = 24.0;
    const w0 = (2.0 * Math.PI * fc) / sr;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const invA0 = 1.0 / (1.0 + alpha);
    this._hpB0 = ((1.0 + cosW0) * 0.5) * invA0;
    this._hpB1 = -(1.0 + cosW0) * invA0;
    this._hpB2 = this._hpB0;
    this._hpA1 = (-2.0 * cosW0) * invA0;
    this._hpA2 = (1.0 - alpha) * invA0;
    this._hpZ1L = 0;
    this._hpZ2L = 0;
    this._hpZ1R = 0;
    this._hpZ2R = 0;

    // 2.0 Club Glue Bus Compressor (stereo-linked RMS/peak hybrid, 2.4:1 soft knee, auto-makeup)
    this._compRmsAtk = 1.0 - Math.exp(-1.0 / (0.012 * sr));
    this._compRmsRel = 1.0 - Math.exp(-1.0 / (0.140 * sr));
    this._compEnvSq = 0;
    this._compGain = 1.0;
    this._compThreshLin = 0.2818; // -11 dBFS club glue threshold
    this._compKneeLowLin = this._compThreshLin * 0.7079; // -3 dB below threshold
    this._compKneeHighLin = this._compThreshLin * 1.4125; // +3 dB above threshold
    this._compMakeup = 1.12; // +1.0 dB musical glue lift

    // Stereo-linked 1.5 ms lookahead program-adaptive dual-stage true-peak limiter (-0.8 dBTP guard)
    this._limAtk = 1.0 - Math.exp(-1.0 / (0.00022 * sr));
    this._limRelFast = 1.0 - Math.exp(-1.0 / (0.028 * sr));
    this._limRelSlow = 1.0 - Math.exp(-1.0 / (0.145 * sr));
    this._limFastEnv = 0;
    this._limSlowEnv = 0;
    this._prevL = 0;
    this._prevR = 0;
    this._laLen = Math.max(16, Math.min(256, Math.round(sr * 0.0015)));
    this._laBufL = new Float32Array(this._laLen);
    this._laBufR = new Float32Array(this._laLen);
    this._laIdx = 0;

    // Throttled lock-free style metering accumulator (~30Hz, scalar only)
    this._meterIntervalSamples = Math.max(256, Math.round(sr / 30));
    this._meterSamples = 0;
    this._meterPeakL = 0;
    this._meterPeakR = 0;
    this._meterMinGain = 1.0;
    this._meterMinCompGain = 1.0;
    this._meterWasActive = false;

    // Pre-allocated transferable buffer pool (zero allocations inside process())
    this._recording = false;
    this._chunkSize = 4096;
    this._poolL = [];
    this._poolR = [];
    for (let p = 0; p < 14; p++) {
      this._poolL.push(new Float32Array(this._chunkSize));
      this._poolR.push(new Float32Array(this._chunkSize));
    }
    this._capL = this._poolL.pop();
    this._capR = this._poolR.pop();
    this._capPos = 0;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'recycleChunk') {
        if (msg.left && msg.right && msg.left.length === this._chunkSize) {
          if (!this._capL) {
            this._capL = msg.left;
            this._capR = msg.right;
            this._capPos = 0;
          } else {
            this._poolL.push(msg.left);
            this._poolR.push(msg.right);
          }
        }
      } else if (msg.type === 'startCapture') {
        this._capPos = 0;
        this._recording = true;
      } else if (msg.type === 'stopCapture') {
        this._recording = false;
        if (this._capPos > 0 && this._capL && this._capR) {
          const flushL = this._capL;
          const flushR = this._capR;
          const validLen = this._capPos;
          this._capL = this._poolL.length > 0 ? this._poolL.pop() : null;
          this._capR = this._poolR.length > 0 ? this._poolR.pop() : null;
          this._capPos = 0;
          this.port.postMessage(
            { type: 'pcmChunk', left: flushL, right: flushR, length: validLen },
            [flushL.buffer, flushR.buffer]
          );
        }
        this.port.postMessage({ type: 'captureStopped' });
      }
    };
  }

  _softClip(x, preGain, invComp, asymBias) {
    if (x > -1e-24 && x < 1e-24) return 0;
    if (preGain <= 1.001) return x;
    const warm = x + asymBias * x * x;
    const driven = warm * preGain;
    let y;
    if (driven > 3.0) y = 1.0;
    else if (driven < -3.0) y = -1.0;
    else {
      const x2 = driven * driven;
      y = (driven * (27.0 + x2)) / (27.0 + 9.0 * x2);
    }
    return y * invComp;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    if (!outL) return true;
    const outR = output.length > 1 ? output[1] : null;
    const inL = input && input.length > 0 ? input[0] : null;
    const inR = input && input.length > 1 ? input[1] : inL;

    // Dynamic render quantum length (never hardcode 128)
    const len = outL.length;
    const inLLen = inL ? inL.length : 0;
    const inRLen = inR ? inR.length : 0;

    const targetDrive = parameters.drive[0];
    const targetCeiling = parameters.ceiling[0];
    const targetWidth = parameters.stereoWidth[0];
    const targetOutGain = parameters.outputGain[0];

    const smoothC = this._paramSmooth;
    let d = this._smoothedDrive;
    let w = this._smoothedWidth;
    let ceil = this._smoothedCeiling;
    let outG = this._smoothedOutGain;

    const hpB0 = this._hpB0;
    const hpB1 = this._hpB1;
    const hpB2 = this._hpB2;
    const hpA1 = this._hpA1;
    const hpA2 = this._hpA2;
    let hpZ1L = this._hpZ1L;
    let hpZ2L = this._hpZ2L;
    let hpZ1R = this._hpZ1R;
    let hpZ2R = this._hpZ2R;

    const compAtk = this._compRmsAtk;
    const compRel = this._compRmsRel;
    let compEnvSq = this._compEnvSq;
    let compGain = this._compGain;
    const compKneeLow = this._compKneeLowLin;
    const compMakeup = this._compMakeup;

    const limAtk = this._limAtk;
    const limRelFast = this._limRelFast;
    const limRelSlow = this._limRelSlow;
    let limFastEnv = this._limFastEnv;
    let limSlowEnv = this._limSlowEnv;
    let prevL = this._prevL;
    let prevR = this._prevR;
    const laBufL = this._laBufL;
    const laBufR = this._laBufR;
    const laLen = this._laLen;
    let laIdx = this._laIdx;
    const sideLpAlpha = this._sideLpAlpha;
    let sideLp = this._sideLp;
    const satSubAlpha = this._satSubAlpha;
    let satSubL = this._satSubL;
    let satSubR = this._satSubR;
    const airHpAlpha = this._airHpAlpha;
    let airLpL = this._airLpL;
    let airLpR = this._airLpR;

    let meterPeakL = this._meterPeakL;
    let meterPeakR = this._meterPeakR;
    let meterMinGain = this._meterMinGain;
    let meterMinCompGain = this._meterMinCompGain;

    const isRec = this._recording;
    let capL = this._capL;
    let capR = this._capR;
    let capPos = this._capPos;
    const chunkSize = this._chunkSize;

    for (let i = 0; i < len; i++) {
      // Sample-accurate 1-pole parameter smoothing
      d += (targetDrive - d) * smoothC;
      w += (targetWidth - w) * smoothC;
      ceil += (targetCeiling - ceil) * smoothC;
      outG += (targetOutGain - outG) * smoothC;

      const preGain = 1.0 + d * 1.65;
      const invComp = 1.0 / (1.0 + d * 1.52);
      const asymBias = d * 0.065;
      const airLift = d * 0.11;

      const rawL = i < inLLen ? inL[i] : 0;
      const rawR = i < inRLen ? inR[i] : 0;

      // 1. Mid/Side Stereo Field Processing (mono-safe < 110 Hz bass, airy stereo > 110 Hz)
      const mid = 0.5 * (rawL + rawR);
      const sideRaw = 0.5 * (rawL - rawR);
      sideLp += sideLpAlpha * (sideRaw - sideLp);
      const side = (sideRaw - sideLp) * w + sideLp;
      const msL = mid + side;
      const msR = mid - side;

      // 2. Sub-Clean Band-Split Analog Transformer Saturation (< 135 Hz phase-pure) + 5.5 kHz HF Air Sheen
      satSubL += satSubAlpha * (msL - satSubL);
      satSubR += satSubAlpha * (msR - satSubR);
      let satL = preGain > 1.001 ? satSubL + this._softClip(msL - satSubL, preGain, invComp, asymBias) : msL;
      let satR = preGain > 1.001 ? satSubR + this._softClip(msR - satSubR, preGain, invComp, asymBias) : msR;
      airLpL += airHpAlpha * (satL - airLpL);
      airLpR += airHpAlpha * (satR - airLpR);
      if (airLift > 0.0005) {
        satL += (satL - airLpL) * airLift;
        satR += (satR - airLpR) * airLift;
      }

      // 3. 24Hz Butterworth Sub-Sonic High-Pass Biquad (DF-II Transposed)
      let sL = hpB0 * satL + hpZ1L;
      hpZ1L = hpB1 * satL - hpA1 * sL + hpZ2L;
      hpZ2L = hpB2 * satL - hpA2 * sL;

      let sR = hpB0 * satR + hpZ1R;
      hpZ1R = hpB1 * satR - hpA1 * sR + hpZ2R;
      hpZ2R = hpB2 * satR - hpA2 * sR;

      // 4. Club Glue Bus Compressor (2.4:1 soft-knee stereo-linked RMS/peak detector)
      const absPreL = sL < 0 ? -sL : sL;
      const absPreR = sR < 0 ? -sR : sR;
      const instPeak = absPreL > absPreR ? absPreL : absPreR;
      const pwr = 0.5 * (sL * sL + sR * sR);
      const detTarget = pwr > instPeak * instPeak * 0.55 ? pwr : instPeak * instPeak * 0.55;
      if (detTarget > compEnvSq) compEnvSq += (detTarget - compEnvSq) * compAtk;
      else compEnvSq += (detTarget - compEnvSq) * compRel;
      if (compEnvSq < 1e-24) compEnvSq = 0;

      const compLevel = Math.sqrt(compEnvSq);
      let targetCompG = 1.0;
      if (compLevel > compKneeLow) {
        // Compute gentle dB soft-knee reduction (2.4:1 -> slope = 1 - 1/2.4 = 0.5833)
        const envDb = 8.685889638 * Math.log(compLevel); // 20 / ln(10) * ln(x)
        const overDb = envDb - (-11.0); // threshold -11 dBFS
        const halfKnee = 3.0;
        let grDb = 0;
        if (overDb > halfKnee) {
          grDb = 0.583333 * overDb;
        } else if (overDb > -halfKnee) {
          const xk = overDb + halfKnee;
          grDb = (0.583333 * xk * xk) / (4.0 * halfKnee);
        }
        targetCompG = Math.exp(-0.1151292546 * grDb); // 10^(-grDb/20)
      }
      compGain += (targetCompG - compGain) * (targetCompG < compGain ? compAtk : compRel);
      if (compGain < meterMinCompGain) meterMinCompGain = compGain;

      const busScale = compGain * compMakeup * outG;
      sL *= busScale;
      sR *= busScale;

      // 5. Stereo-linked 1.5 ms lookahead program-adaptive dual-stage true-peak brickwall limiter (-0.8 dBTP)
      const safeCeil = ceil < 0.912 ? ceil : 0.912;
      const absL = sL < 0 ? -sL : sL;
      const absR = sR < 0 ? -sR : sR;
      // Midpoint overshoot estimator catches inter-sample peaks ahead of the delay line
      const midL = 0.5 * (sL + prevL);
      const midR = 0.5 * (sR + prevR);
      const absMidL = midL < 0 ? -midL : midL;
      const absMidR = midR < 0 ? -midR : midR;
      prevL = sL;
      prevR = sR;

      const maxPeakLR = absL > absR ? absL : absR;
      const maxMidLR = absMidL > absMidR ? absMidL : absMidR;
      const peak = maxPeakLR > maxMidLR ? maxPeakLR : maxMidLR;

      if (peak > limFastEnv) limFastEnv += (peak - limFastEnv) * limAtk;
      else limFastEnv += (peak - limFastEnv) * limRelFast;
      if (limFastEnv < 1e-24) limFastEnv = 0;

      if (peak > limSlowEnv) limSlowEnv += (peak - limSlowEnv) * limAtk;
      else limSlowEnv += (peak - limSlowEnv) * limRelSlow;
      if (limSlowEnv < 1e-24) limSlowEnv = 0;

      // Fast transient recovery when crests are brief; smooth slow hold floor on dense drops
      const limEnv = limFastEnv > limSlowEnv * 1.06 ? limFastEnv : 0.72 * limFastEnv + 0.28 * limSlowEnv;

      // Read 1.5ms-delayed audio, push current incoming sample into ring buffer
      const delayedL = laBufL[laIdx];
      const delayedR = laBufR[laIdx];
      laBufL[laIdx] = sL;
      laBufR[laIdx] = sR;
      laIdx++;
      if (laIdx >= laLen) laIdx = 0;

      let limGain = 1.0;
      const kneeStart = safeCeil * 0.88;
      if (limEnv > safeCeil) {
        limGain = safeCeil / limEnv;
      } else if (limEnv > kneeStart) {
        const kneeSpan = safeCeil - kneeStart;
        const over = (limEnv - kneeStart) / (kneeSpan > 1e-6 ? kneeSpan : 1e-6);
        const softCeiling = kneeStart + kneeSpan * (1.0 - 0.14 * over * over);
        if (limEnv > softCeiling) limGain = softCeiling / limEnv;
      }

      if (limGain < meterMinGain) meterMinGain = limGain;

      sL = delayedL * limGain;
      sR = delayedR * limGain;

      // 6. True-peak brickwall safety clamp + denormal flush
      if (sL > safeCeil) sL = safeCeil;
      else if (sL < -safeCeil) sL = -safeCeil;
      else if (sL > -1e-24 && sL < 1e-24) sL = 0;

      if (sR > safeCeil) sR = safeCeil;
      else if (sR < -safeCeil) sR = -safeCeil;
      else if (sR > -1e-24 && sR < 1e-24) sR = 0;

      const outAbsL = sL < 0 ? -sL : sL;
      const outAbsR = sR < 0 ? -sR : sR;
      if (outAbsL > meterPeakL) meterPeakL = outAbsL;
      if (outAbsR > meterPeakR) meterPeakR = outAbsR;

      outL[i] = sL;
      if (outR) outR[i] = sR;

      // 7. Zero-allocation PCM capture via pre-allocated transferable chunk pool
      if (isRec && capL && capR) {
        capL[capPos] = sL;
        capR[capPos] = sR;
        capPos++;
        if (capPos >= chunkSize) {
          const flushL = capL;
          const flushR = capR;
          capL = this._poolL.length > 0 ? this._poolL.pop() : null;
          capR = this._poolR.length > 0 ? this._poolR.pop() : null;
          capPos = 0;
          this.port.postMessage(
            { type: 'pcmChunk', left: flushL, right: flushR, length: chunkSize },
            [flushL.buffer, flushR.buffer]
          );
        }
      }
    }

    // Flush-to-zero on biquad state registers once per block
    this._hpZ1L = hpZ1L > -1e-24 && hpZ1L < 1e-24 ? 0 : hpZ1L;
    this._hpZ2L = hpZ2L > -1e-24 && hpZ2L < 1e-24 ? 0 : hpZ2L;
    this._hpZ1R = hpZ1R > -1e-24 && hpZ1R < 1e-24 ? 0 : hpZ1R;
    this._hpZ2R = hpZ2R > -1e-24 && hpZ2R < 1e-24 ? 0 : hpZ2R;

    this._smoothedDrive = d;
    this._smoothedWidth = w;
    this._smoothedCeiling = ceil;
    this._smoothedOutGain = outG;
    this._compEnvSq = compEnvSq;
    this._compGain = compGain;
    this._limFastEnv = limFastEnv;
    this._limSlowEnv = limSlowEnv;
    this._prevL = prevL;
    this._prevR = prevR;
    this._laIdx = laIdx;
    this._sideLp = sideLp > -1e-24 && sideLp < 1e-24 ? 0 : sideLp;
    this._satSubL = satSubL > -1e-24 && satSubL < 1e-24 ? 0 : satSubL;
    this._satSubR = satSubR > -1e-24 && satSubR < 1e-24 ? 0 : satSubR;
    this._airLpL = airLpL > -1e-24 && airLpL < 1e-24 ? 0 : airLpL;
    this._airLpR = airLpR > -1e-24 && airLpR < 1e-24 ? 0 : airLpR;
    this._capL = capL;
    this._capR = capR;
    this._capPos = capPos;

    // Throttled ~30Hz metering report (idle-quiet to avoid wasted port traffic)
    this._meterSamples += len;
    this._meterPeakL = meterPeakL;
    this._meterPeakR = meterPeakR;
    this._meterMinGain = meterMinGain;
    this._meterMinCompGain = meterMinCompGain;

    if (this._meterSamples >= this._meterIntervalSamples) {
      const isActive =
        meterPeakL > 0.0002 ||
        meterPeakR > 0.0002 ||
        meterMinGain < 0.999 ||
        meterMinCompGain < 0.999;
      if (isActive || this._meterWasActive) {
        const grDb = meterMinGain < 0.9999 ? 20.0 * Math.log10(Math.max(0.0625, meterMinGain)) : 0;
        const compGrDb =
          meterMinCompGain < 0.9995
            ? 20.0 * Math.log10(Math.max(0.125, meterMinCompGain))
            : 0;
        this.port.postMessage({
          type: 'meter',
          peakL: meterPeakL,
          peakR: meterPeakR,
          grDb,
          compGrDb,
        });
        this._meterWasActive = isActive;
      }
      this._meterSamples = 0;
      this._meterPeakL = 0;
      this._meterPeakR = 0;
      this._meterMinGain = 1.0;
      this._meterMinCompGain = 1.0;
    }

    return true;
  }
}

registerProcessor('${WORKLET_PROCESSOR_NAME}', ArtssMasterDspProcessor);
`;

export interface MasterWorkletMetering {
  peakL: number;
  peakR: number;
  grDb: number;
  compGrDb: number;
}

export interface MasterWorkletHandle {
  node: AudioWorkletNode;
  setDrive: (amount: number, time?: number) => void;
  setCeilingLinear: (ceiling: number, time?: number) => void;
  setStereoWidth: (width: number, time?: number) => void;
  setOutputGain: (gain: number, time?: number) => void;
  getMetering: () => MasterWorkletMetering;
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
    let stopTimeoutId: number | null = null;

    const clearStopTimeout = () => {
      if (stopTimeoutId !== null) {
        window.clearTimeout(stopTimeoutId);
        stopTimeoutId = null;
      }
    };

    const latestMeter: MasterWorkletMetering = {
      peakL: 0,
      peakR: 0,
      grDb: 0,
      compGrDb: 0,
    };

    node.port.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'meter') {
        latestMeter.peakL = typeof msg.peakL === 'number' ? msg.peakL : 0;
        latestMeter.peakR = typeof msg.peakR === 'number' ? msg.peakR : 0;
        latestMeter.grDb = typeof msg.grDb === 'number' ? msg.grDb : 0;
        latestMeter.compGrDb = typeof msg.compGrDb === 'number' ? msg.compGrDb : 0;
      } else if (msg.type === 'pcmChunk') {
        const left = msg.left as Float32Array;
        const right = msg.right as Float32Array;
        const validLen =
          typeof msg.length === 'number'
            ? Math.min(msg.length, left.length)
            : left.length;
        // Copy off the audio thread and immediately recycle original buffers back to worklet pool
        chunksL.push(left.slice(0, validLen));
        chunksR.push(right.slice(0, validLen));
        try {
          node.port.postMessage(
            { type: 'recycleChunk', left, right },
            [left.buffer, right.buffer]
          );
        } catch {
          // ignore if context closed
        }
      } else if (msg.type === 'captureStopped' && stopResolver) {
        clearStopTimeout();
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
    const outGainParam = node.parameters.get('outputGain');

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
      setOutputGain(gain: number, time?: number) {
        if (!outGainParam) return;
        const clamped = Math.max(0, Math.min(2, gain));
        const t = time ?? ctx.currentTime;
        outGainParam.setTargetAtTime(clamped, t, 0.015);
      },
      getMetering() {
        return latestMeter;
      },
      startPcmCapture() {
        clearStopTimeout();
        chunksL = [];
        chunksR = [];
        node.port.postMessage({ type: 'startCapture' });
      },
      stopPcmCapture() {
        clearStopTimeout();
        return new Promise((resolve) => {
          stopResolver = resolve;
          node.port.postMessage({ type: 'stopCapture' });
          stopTimeoutId = window.setTimeout(() => {
            stopTimeoutId = null;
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
        clearStopTimeout();
        if (stopResolver) {
          const res = stopResolver;
          stopResolver = null;
          res({ left: chunksL, right: chunksR });
        }
        chunksL = [];
        chunksR = [];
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
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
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
      // TPDF 1-LSB dithering prevents low-level quantization distortion on fade-outs & reverb tails
      const ditherL = (Math.random() - Math.random()) / 32768;
      const ditherR = (Math.random() - Math.random()) / 32768;
      const qL = Math.max(-32768, Math.min(32767, Math.round((chL[i] + ditherL) * 32767)));
      const qR = Math.max(-32768, Math.min(32767, Math.round((chR[i] + ditherR) * 32767)));
      view.setInt16(byteOffset, qL, true);
      byteOffset += 2;
      view.setInt16(byteOffset, qR, true);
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

import fs from 'node:fs';
import path from 'node:path';

const INPUT_DIR = path.resolve('public/assets/aistudio');
const OUTPUT_DIR = path.resolve('public/samples/pro66');
const MANIFEST_PATH = path.resolve('src/audio/proSampleLibrary.ts');

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

/**
 * Parse PCM 16-bit / 24-bit / 32-bit float WAV into stereo Float32Array [L, R] and sampleRate
 */
function readWav(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Invalid WAV header: ${filePath}`);
  }
  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0) throw new Error(`No data chunk in ${filePath}`);

  const bytesPerSample = bitsPerSample / 8;
  const frameCount = Math.floor(dataSize / (numChannels * bytesPerSample));
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    const framePos = dataOffset + i * numChannels * bytesPerSample;
    const readSample = (ch) => {
      const p = framePos + ch * bytesPerSample;
      if (audioFormat === 3 && bitsPerSample === 32) {
        return buf.readFloatLE(p);
      }
      if (bitsPerSample === 16) {
        return buf.readInt16LE(p) / 32768;
      }
      if (bitsPerSample === 24) {
        let v = buf.readUInt8(p) | (buf.readUInt8(p + 1) << 8) | (buf.readInt8(p + 2) << 16);
        return v / 8388608;
      }
      if (bitsPerSample === 32) {
        return buf.readInt32LE(p) / 2147483648;
      }
      return (buf.readUInt8(p) - 128) / 128;
    };
    const l = readSample(0);
    const r = numChannels > 1 ? readSample(1) : l;
    left[i] = Number.isFinite(l) ? l : 0;
    right[i] = Number.isFinite(r) ? r : 0;
  }

  return { left, right, sampleRate, frameCount };
}

/**
 * Write 16-bit Stereo PCM WAV
 */
function writeStereoWav(filePath, left, right, sampleRate) {
  const numChannels = 2;
  const bitsPerSample = 16;
  const bytesPerSample = 2;
  const frameCount = left.length;
  const dataSize = frameCount * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let pos = 44;
  for (let i = 0; i < frameCount; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), pos);
    buffer.writeInt16LE(Math.round(r * 32767), pos + 2);
    pos += 4;
  }

  fs.writeFileSync(filePath, buffer);
}

/**
 * Biquad filter implementation
 */
function applyBiquad(samples, sampleRate, type, freq, q = 0.707, gainDb = 0) {
  const out = new Float32Array(samples.length);
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * q);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (type === 'highpass') {
    b0 = (1 + cosw0) / 2;
    b1 = -(1 + cosw0);
    b2 = (1 + cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosw0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw0;
    a2 = 1 - alpha / A;
  } else if (type === 'highshelf') {
    const sqA = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) + (A - 1) * cosw0 + sqA);
    b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
    b2 = A * ((A + 1) + (A - 1) * cosw0 - sqA);
    a0 = (A + 1) - (A - 1) * cosw0 + sqA;
    a1 = 2 * ((A - 1) - (A + 1) * cosw0);
    a2 = (A + 1) - (A - 1) * cosw0 - sqA;
  } else if (type === 'lowshelf') {
    const sqA = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) - (A - 1) * cosw0 + sqA);
    b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
    b2 = A * ((A + 1) - (A - 1) * cosw0 - sqA);
    a0 = (A + 1) + (A - 1) * cosw0 + sqA;
    a1 = -2 * ((A - 1) + (A + 1) * cosw0);
    a2 = (A + 1) + (A - 1) * cosw0 - sqA;
  }

  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;

  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
    out[i] = y0;
  }
  return out;
}

/**
 * Studio DSP Mastering Chain tailored per category
 */
function masterAudio(rawL, rawR, sampleRate, opts) {
  const {
    category,
    isLoop = false,
    subBoostDb = 2.0,
    presenceFreq = 2600,
    presenceDb = 1.8,
    airDb = 2.2,
    drive = 1.18,
    transientPunch = 0.22,
    stereoWidth = 0.14,
    pitchRatio = 1.0,
    subHarmonic = 0.0,
    roomTail = 0.0
  } = opts;

  // 1. Optional pitch resample
  let L = rawL;
  let R = rawR;
  if (Math.abs(pitchRatio - 1.0) > 0.001) {
    const newLen = Math.max(64, Math.floor(rawL.length / pitchRatio));
    L = new Float32Array(newLen);
    R = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      const srcIdx = i * pitchRatio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(rawL.length - 1, i0 + 1);
      const frac = srcIdx - i0;
      L[i] = rawL[i0] * (1 - frac) + rawL[i1] * frac;
      R[i] = rawR[i0] * (1 - frac) + rawR[i1] * frac;
    }
  }

  // 2. Trim leading dead silence on one-shots for ultra-fast pad trigger (<0.5ms)
  if (!isLoop) {
    let startIdx = 0;
    const threshold = 0.004;
    while (startIdx < L.length - 128 && Math.abs(L[startIdx]) < threshold && Math.abs(R[startIdx]) < threshold) {
      startIdx++;
    }
    startIdx = Math.max(0, startIdx - 12);
    if (startIdx > 0) {
      L = L.subarray(startIdx);
      R = R.subarray(startIdx);
    }
  }

  // 3. 22 Hz Subsonic DC Highpass
  L = applyBiquad(L, sampleRate, 'highpass', 22, 0.707);
  R = applyBiquad(R, sampleRate, 'highpass', 22, 0.707);

  // 4. Category-specific EQ & Sub-harmonic synthesis
  const lowFreq = category === '303' ? 75 : 62;
  if (subBoostDb !== 0) {
    L = applyBiquad(L, sampleRate, 'peaking', lowFreq, 0.85, subBoostDb);
    R = applyBiquad(R, sampleRate, 'peaking', lowFreq, 0.85, subBoostDb);
  }
  if (presenceDb !== 0) {
    L = applyBiquad(L, sampleRate, 'peaking', presenceFreq, 1.1, presenceDb);
    R = applyBiquad(R, sampleRate, 'peaking', presenceFreq, 1.1, presenceDb);
  }
  if (airDb !== 0) {
    L = applyBiquad(L, sampleRate, 'highshelf', 8800, 0.707, airDb);
    R = applyBiquad(R, sampleRate, 'highshelf', 8800, 0.707, airDb);
  }

  // Optional sub-harmonic punch layer for PRO kicks/bass
  if (subHarmonic > 0) {
    let phase = 0;
    const subHz = 54;
    for (let i = 0; i < L.length; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 14);
      phase += (2 * Math.PI * subHz) / sampleRate;
      const subSample = Math.sin(phase) * env * subHarmonic;
      L[i] += subSample;
      R[i] += subSample;
    }
  }

  // 5. Transient Attack Shaper (enhances initial 25ms snap)
  if (transientPunch > 0) {
    const attackSamples = Math.min(L.length, Math.floor(sampleRate * 0.028));
    for (let i = 0; i < attackSamples; i++) {
      const boost = 1 + transientPunch * Math.cos((i / attackSamples) * (Math.PI / 2));
      L[i] *= boost;
      R[i] *= boost;
    }
  }

  // 6. Optional tight club room ambience / stereo Haas micro-width
  if (roomTail > 0) {
    const tap1 = Math.floor(sampleRate * 0.011);
    const tap2 = Math.floor(sampleRate * 0.019);
    const tap3 = Math.floor(sampleRate * 0.031);
    for (let i = tap3; i < L.length; i++) {
      L[i] += (R[i - tap1] * 0.45 - L[i - tap2] * 0.28) * roomTail;
      R[i] += (L[i - tap1] * 0.48 + R[i - tap3] * 0.26) * roomTail;
    }
  }

  if (stereoWidth > 0) {
    const haasDelay = Math.max(1, Math.floor(sampleRate * 0.00045)); // 0.45ms micro stereo polish on high-end
    const highL = applyBiquad(L, sampleRate, 'highpass', 320, 0.707);
    const highR = applyBiquad(R, sampleRate, 'highpass', 320, 0.707);
    for (let i = haasDelay; i < L.length; i++) {
      const side = (highL[i] - highR[i - haasDelay]) * stereoWidth;
      L[i] += side;
      R[i] -= side;
    }
  }

  // 7. Pre-normalization + Analog Soft-Clip Saturation + True-Peak Ceiling (-1.0 dBTP = 0.891)
  let maxPeak = 0.0001;
  for (let i = 0; i < L.length; i++) {
    const aL = Math.abs(L[i]);
    const aR = Math.abs(R[i]);
    if (aL > maxPeak) maxPeak = aL;
    if (aR > maxPeak) maxPeak = aR;
  }

  const preScale = 0.92 / maxPeak;
  const normDrive = Math.tanh(drive);
  const targetPeak = 0.891; // -1.0 dBTP

  let postPeak = 0.0001;
  for (let i = 0; i < L.length; i++) {
    L[i] = Math.tanh(L[i] * preScale * drive) / normDrive;
    R[i] = Math.tanh(R[i] * preScale * drive) / normDrive;
    const aL = Math.abs(L[i]);
    const aR = Math.abs(R[i]);
    if (aL > postPeak) postPeak = aL;
    if (aR > postPeak) postPeak = aR;
  }

  // Smooth de-click fade-out (last 4ms)
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.004), Math.floor(L.length * 0.1));
  const finalScale = targetPeak / postPeak;
  let sumSq = 0;
  for (let i = 0; i < L.length; i++) {
    let fade = 1.0;
    if (!isLoop && i >= L.length - fadeSamples) {
      fade = (L.length - 1 - i) / Math.max(1, fadeSamples);
    }
    L[i] *= finalScale * fade;
    R[i] *= finalScale * fade;
    sumSq += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  }

  const rms = Math.sqrt(sumSq / Math.max(1, L.length));
  const durationSec = Number((L.length / sampleRate).toFixed(3));

  return { left: L, right: R, sampleRate, rms: Number(rms.toFixed(4)), peak: Number(targetPeak.toFixed(3)), durationSec };
}

// Discover all 50 uploaded WAV files
const rawFiles = fs
  .readdirSync(INPUT_DIR)
  .filter((f) => f.endsWith('.wav'))
  .sort();

if (rawFiles.length !== 50) {
  console.warn(`Expected 50 raw WAV files, found ${rawFiles.length}`);
}

function cleanBaseName(filename) {
  // Strip trailing _<8-hex>.wav
  return filename.replace(/_[0-9a-f]{8}\.wav$/i, '');
}

const rawMap = new Map();
for (const file of rawFiles) {
  const base = cleanBaseName(file);
  rawMap.set(base, path.join(INPUT_DIR, file));
}

/**
 * Define metadata and mastering profile for each of the 50 originals
 */
function classifyOriginal(baseName, durationSec) {
  const isLoop = durationSec >= 1.15 || /foundation|warehouse|shuffle|break|classic|acid$|drive$|resonance$|subline$|hybrid_/i.test(baseName);

  if (baseName.startsWith('303_')) {
    return {
      bank: '303',
      bankLabelRu: '303 ACID',
      bankLabelEn: '303 ACID',
      color: '#D92D3A',
      isLoop,
      bpm: 128,
      masterOpts: { category: '303', isLoop, subBoostDb: 2.4, presenceFreq: 2400, presenceDb: 2.8, airDb: 1.8, drive: 1.32, transientPunch: 0.18, stereoWidth: 0.12 }
    };
  }
  if (baseName.startsWith('606_')) {
    return {
      bank: '606',
      bankLabelRu: 'TR-606',
      bankLabelEn: 'TR-606',
      color: '#C47F00',
      isLoop,
      bpm: 126,
      masterOpts: { category: '606', isLoop, subBoostDb: 2.2, presenceFreq: 3100, presenceDb: 2.1, airDb: 2.6, drive: 1.22, transientPunch: 0.26, stereoWidth: 0.16 }
    };
  }
  if (baseName.startsWith('909_')) {
    return {
      bank: '909',
      bankLabelRu: 'TR-909',
      bankLabelEn: 'TR-909',
      color: '#0F9D68',
      isLoop,
      bpm: 128,
      masterOpts: { category: '909', isLoop, subBoostDb: 2.8, presenceFreq: 2800, presenceDb: 2.2, airDb: 2.5, drive: 1.26, transientPunch: 0.28, stereoWidth: 0.15 }
    };
  }
  if (baseName.startsWith('hybrid_')) {
    return {
      bank: 'HYBRID',
      bankLabelRu: 'ГИБРИД',
      bankLabelEn: 'HYBRID',
      color: '#2563EB',
      isLoop: true,
      bpm: 128,
      masterOpts: { category: 'HYBRID', isLoop: true, subBoostDb: 2.5, presenceFreq: 2600, presenceDb: 2.0, airDb: 2.4, drive: 1.24, transientPunch: 0.22, stereoWidth: 0.18 }
    };
  }
  if (/^(kick|deep-01|punch-01|punch-03|low-tom|tom-01)$/i.test(baseName)) {
    return {
      bank: 'KICKS',
      bankLabelRu: 'КИКИ / БАС',
      bankLabelEn: 'KICKS / SUB',
      color: '#D92D3A',
      isLoop: false,
      bpm: 128,
      masterOpts: { category: 'KICKS', isLoop: false, subBoostDb: 3.2, presenceFreq: 2200, presenceDb: 1.8, airDb: 1.4, drive: 1.28, transientPunch: 0.32, stereoWidth: 0.06 }
    };
  }
  if (/^(clap|snare|rim|classic-01|classic-03|tight-02)$/i.test(baseName)) {
    return {
      bank: 'CLAPS',
      bankLabelRu: 'КЛЭП / СНЕЙР',
      bankLabelEn: 'CLAP / SNARE',
      color: '#C47F00',
      isLoop: false,
      bpm: 128,
      masterOpts: { category: 'CLAPS', isLoop: false, subBoostDb: 1.2, presenceFreq: 2900, presenceDb: 2.5, airDb: 2.8, drive: 1.22, transientPunch: 0.28, stereoWidth: 0.22, roomTail: 0.12 }
    };
  }
  return {
    bank: 'HATS',
    bankLabelRu: 'ХЭТЫ / ПЕРК',
    bankLabelEn: 'HATS / PERC',
    color: '#0F9D68',
    isLoop: false,
    bpm: 128,
    masterOpts: { category: 'HATS', isLoop: false, subBoostDb: 0.0, presenceFreq: 4200, presenceDb: 2.2, airDb: 3.2, drive: 1.16, transientPunch: 0.24, stereoWidth: 0.24 }
  };
}

function formatDisplayTitle(baseName) {
  return baseName
    .replace(/[_-]/g, ' ')
    .toUpperCase();
}

const catalog = [];

// 1. Process all 50 originals
let indexCounter = 1;
for (const [baseName, filePath] of rawMap.entries()) {
  const wav = readWav(filePath);
  const rawDuration = wav.frameCount / wav.sampleRate;
  const info = classifyOriginal(baseName, rawDuration);
  const mastered = masterAudio(wav.left, wav.right, wav.sampleRate, info.masterOpts);

  const outFileName = `${String(indexCounter).padStart(2, '0')}_${baseName}_master.wav`;
  const outPath = path.join(OUTPUT_DIR, outFileName);
  writeStereoWav(outPath, mastered.left, mastered.right, mastered.sampleRate);

  catalog.push({
    id: `pro66_${String(indexCounter).padStart(2, '0')}_${baseName}`,
    index: indexCounter,
    code: `P${String(indexCounter).padStart(2, '0')}`,
    name: formatDisplayTitle(baseName),
    nameRu: formatDisplayTitle(baseName),
    sourceBase: baseName,
    bank: info.bank,
    bankLabelRu: info.bankLabelRu,
    bankLabelEn: info.bankLabelEn,
    url: `/samples/pro66/${outFileName}`,
    isLoop: info.isLoop,
    isVariation: false,
    bpm: info.bpm,
    durationSec: mastered.durationSec,
    rms: mastered.rms,
    peak: mastered.peak,
    color: info.color
  });
  indexCounter++;
}

// 2. Define 16 studio-enhanced variations derived from the same uploaded audio files (reaching 66 total)
const variationsSpec = [
  {
    slug: '909_kick_sub_cannon',
    source: '909_kick',
    nameEn: '909 SUB CANNON',
    nameRu: '909 САБ-ПУШКА',
    isLoop: false,
    bpm: 128,
    color: '#D92D3A',
    opts: { category: 'KICKS', isLoop: false, subBoostDb: 4.5, presenceFreq: 2100, presenceDb: 2.4, airDb: 1.5, drive: 1.42, transientPunch: 0.38, subHarmonic: 0.34, pitchRatio: 0.94 }
  },
  {
    slug: '606_kick_analog_slam',
    source: '606_kick',
    nameEn: '606 ANALOG SLAM',
    nameRu: '606 АНАЛОГ УДАР',
    isLoop: false,
    bpm: 128,
    color: '#D92D3A',
    opts: { category: 'KICKS', isLoop: false, subBoostDb: 4.2, presenceFreq: 2300, presenceDb: 2.5, airDb: 1.8, drive: 1.38, transientPunch: 0.36, subHarmonic: 0.30, pitchRatio: 0.95 }
  },
  {
    slug: 'club_kick_infra_punch',
    source: 'kick',
    nameEn: 'INFRA CLUB KICK',
    nameRu: 'ИНФРА КЛУБ КИК',
    isLoop: false,
    bpm: 128,
    color: '#D92D3A',
    opts: { category: 'KICKS', isLoop: false, subBoostDb: 4.0, presenceFreq: 2500, presenceDb: 2.2, airDb: 1.6, drive: 1.36, transientPunch: 0.35, subHarmonic: 0.28, pitchRatio: 0.96 }
  },
  {
    slug: 'deep_01_sub_quake',
    source: 'deep-01',
    nameEn: 'DEEP SUB QUAKE',
    nameRu: 'ГЛУБОКИЙ САБ',
    isLoop: false,
    bpm: 128,
    color: '#D92D3A',
    opts: { category: 'KICKS', isLoop: false, subBoostDb: 4.6, presenceFreq: 1800, presenceDb: 2.0, airDb: 1.2, drive: 1.40, transientPunch: 0.32, subHarmonic: 0.36, pitchRatio: 0.92 }
  },
  {
    slug: '909_clap_stadium_wide',
    source: '909_clap',
    nameEn: '909 STADIUM CLAP',
    nameRu: '909 ШИРОКИЙ КЛЭП',
    isLoop: false,
    bpm: 128,
    color: '#C47F00',
    opts: { category: 'CLAPS', isLoop: false, subBoostDb: 1.6, presenceFreq: 3100, presenceDb: 3.0, airDb: 3.4, drive: 1.30, transientPunch: 0.34, stereoWidth: 0.36, roomTail: 0.28 }
  },
  {
    slug: 'clap_arena_snap',
    source: 'clap',
    nameEn: 'ARENA SNAP CLAP',
    nameRu: 'АРЕНА СНЭП КЛЭП',
    isLoop: false,
    bpm: 128,
    color: '#C47F00',
    opts: { category: 'CLAPS', isLoop: false, subBoostDb: 1.4, presenceFreq: 3300, presenceDb: 2.8, airDb: 3.2, drive: 1.28, transientPunch: 0.32, stereoWidth: 0.34, roomTail: 0.25 }
  },
  {
    slug: '909_snare_crisp_crack',
    source: '909_snare',
    nameEn: '909 CRISP CRACK',
    nameRu: '909 ПЛОТНЫЙ СНЕЙР',
    isLoop: false,
    bpm: 128,
    color: '#C47F00',
    opts: { category: 'CLAPS', isLoop: false, subBoostDb: 2.2, presenceFreq: 3000, presenceDb: 3.1, airDb: 3.0, drive: 1.34, transientPunch: 0.36, stereoWidth: 0.28, roomTail: 0.22, pitchRatio: 1.04 }
  },
  {
    slug: 'snare_dub_impact',
    source: 'snare',
    nameEn: 'DUB IMPACT SNARE',
    nameRu: 'ДАБ ИМПАКТ СНЕЙР',
    isLoop: false,
    bpm: 128,
    color: '#C47F00',
    opts: { category: 'CLAPS', isLoop: false, subBoostDb: 2.4, presenceFreq: 2700, presenceDb: 2.7, airDb: 2.8, drive: 1.32, transientPunch: 0.34, stereoWidth: 0.32, roomTail: 0.30, pitchRatio: 0.95 }
  },
  {
    slug: '303_acid_overdrive_pro',
    source: '303_acid',
    nameEn: '303 OVERDRIVE LOOP',
    nameRu: '303 ОВЕРДРАЙВ ЛУП',
    isLoop: true,
    bpm: 128,
    color: '#7C3AED',
    opts: { category: '303', isLoop: true, subBoostDb: 3.0, presenceFreq: 2650, presenceDb: 3.6, airDb: 2.6, drive: 1.52, transientPunch: 0.26, stereoWidth: 0.24 }
  },
  {
    slug: '303_resonance_screamer',
    source: '303_resonance',
    nameEn: '303 SCREAMER RES',
    nameRu: '303 РЕЗОНАНС ДРАЙВ',
    isLoop: true,
    bpm: 128,
    color: '#7C3AED',
    opts: { category: '303', isLoop: true, subBoostDb: 2.6, presenceFreq: 3100, presenceDb: 3.8, airDb: 2.8, drive: 1.48, transientPunch: 0.25, stereoWidth: 0.26 }
  },
  {
    slug: '303_drive_rave_cut',
    source: '303_drive',
    nameEn: '303 RAVE NITRO',
    nameRu: '303 РЕЙВ НИТРО',
    isLoop: true,
    bpm: 128,
    color: '#7C3AED',
    opts: { category: '303', isLoop: true, subBoostDb: 3.2, presenceFreq: 2450, presenceDb: 3.4, airDb: 2.4, drive: 1.50, transientPunch: 0.28, stereoWidth: 0.22 }
  },
  {
    slug: '303_sub_hit_laser',
    source: '303_acid_hit',
    nameEn: '303 LASER STAB',
    nameRu: '303 ЛАЗЕР СТАБ',
    isLoop: false,
    bpm: 128,
    color: '#7C3AED',
    opts: { category: '303', isLoop: false, subBoostDb: 2.8, presenceFreq: 2900, presenceDb: 3.5, airDb: 3.0, drive: 1.44, transientPunch: 0.34, stereoWidth: 0.30, roomTail: 0.24, pitchRatio: 1.06 }
  },
  {
    slug: '909_warehouse_rave_master',
    source: '909_warehouse',
    nameEn: '909 RAVE WAREHOUSE',
    nameRu: '909 РЕЙВ СКЛАД',
    isLoop: true,
    bpm: 128,
    color: '#0F9D68',
    opts: { category: '909', isLoop: true, subBoostDb: 3.4, presenceFreq: 2900, presenceDb: 2.8, airDb: 3.0, drive: 1.40, transientPunch: 0.30, stereoWidth: 0.25, roomTail: 0.16 }
  },
  {
    slug: 'hybrid_peak_festival',
    source: 'hybrid_peak',
    nameEn: 'HYBRID FESTIVAL PEAK',
    nameRu: 'ГИБРИД ПИК ФЕСТ',
    isLoop: true,
    bpm: 128,
    color: '#2563EB',
    opts: { category: 'HYBRID', isLoop: true, subBoostDb: 3.2, presenceFreq: 2750, presenceDb: 2.8, airDb: 3.2, drive: 1.38, transientPunch: 0.30, stereoWidth: 0.28 }
  },
  {
    slug: 'hybrid_rolling_turbo',
    source: 'hybrid_rolling',
    nameEn: 'HYBRID TURBO ROLL',
    nameRu: 'ГИБРИД ТУРБО РОЛЛ',
    isLoop: true,
    bpm: 128,
    color: '#2563EB',
    opts: { category: 'HYBRID', isLoop: true, subBoostDb: 3.0, presenceFreq: 2600, presenceDb: 2.6, airDb: 2.9, drive: 1.36, transientPunch: 0.28, stereoWidth: 0.26 }
  },
  {
    slug: '606_break_electro_master',
    source: '606_break',
    nameEn: '606 ELECTRO BREAK',
    nameRu: '606 ЭЛЕКТРО БРЕЙК',
    isLoop: true,
    bpm: 126,
    color: '#0F9D68',
    opts: { category: '606', isLoop: true, subBoostDb: 3.0, presenceFreq: 3200, presenceDb: 2.8, airDb: 3.1, drive: 1.38, transientPunch: 0.32, stereoWidth: 0.26, roomTail: 0.14 }
  }
];

for (const spec of variationsSpec) {
  const srcPath = rawMap.get(spec.source);
  if (!srcPath) {
    throw new Error(`Missing source WAV for variation: ${spec.source}`);
  }
  const wav = readWav(srcPath);
  const mastered = masterAudio(wav.left, wav.right, wav.sampleRate, spec.opts);

  const outFileName = `${String(indexCounter).padStart(2, '0')}_${spec.slug}_pro.wav`;
  const outPath = path.join(OUTPUT_DIR, outFileName);
  writeStereoWav(outPath, mastered.left, mastered.right, mastered.sampleRate);

  catalog.push({
    id: `pro66_${String(indexCounter).padStart(2, '0')}_${spec.slug}`,
    index: indexCounter,
    code: `P${String(indexCounter).padStart(2, '0')}`,
    name: spec.nameEn,
    nameRu: spec.nameRu,
    sourceBase: spec.source,
    bank: 'PRO16',
    bankLabelRu: 'PRO +16',
    bankLabelEn: 'PRO +16',
    url: `/samples/pro66/${outFileName}`,
    isLoop: spec.isLoop,
    isVariation: true,
    bpm: spec.bpm,
    durationSec: mastered.durationSec,
    rms: mastered.rms,
    peak: mastered.peak,
    color: spec.color
  });
  indexCounter++;
}

// Generate TypeScript manifest
const tsContent = `// AUTO-GENERATED BY scripts/master-66-samples.mjs — DO NOT EDIT MANUALLY
export type ProSampleBankId = '303' | '606' | '909' | 'HYBRID' | 'KICKS' | 'CLAPS' | 'HATS' | 'PRO16';

export interface ProSampleBankInfo {
  id: ProSampleBankId;
  labelRu: string;
  labelEn: string;
  shortLabel: string;
  count: number;
  accent: string;
}

export interface ProSampleItem {
  id: string;
  index: number;
  code: string;
  name: string;
  nameRu: string;
  sourceBase: string;
  bank: ProSampleBankId;
  bankLabelRu: string;
  bankLabelEn: string;
  url: string;
  isLoop: boolean;
  isVariation: boolean;
  bpm: number;
  durationSec: number;
  rms: number;
  peak: number;
  color: string;
}

export const PRO_SAMPLE_BANKS: ProSampleBankInfo[] = [
  { id: '303', labelRu: '303 ACID (6)', labelEn: '303 ACID (6)', shortLabel: '303', count: 6, accent: '#D92D3A' },
  { id: '606', labelRu: 'TR-606 (10)', labelEn: 'TR-606 (10)', shortLabel: '606', count: 10, accent: '#C47F00' },
  { id: '909', labelRu: 'TR-909 (12)', labelEn: 'TR-909 (12)', shortLabel: '909', count: 12, accent: '#0F9D68' },
  { id: 'HYBRID', labelRu: 'ГИБРИД (4)', labelEn: 'HYBRID (4)', shortLabel: 'HYB', count: 4, accent: '#2563EB' },
  { id: 'KICKS', labelRu: 'КИКИ / БАС (6)', labelEn: 'KICKS / SUB (6)', shortLabel: 'KICK', count: 6, accent: '#D92D3A' },
  { id: 'CLAPS', labelRu: 'КЛЭП / СНЕЙР (6)', labelEn: 'CLAP / SNARE (6)', shortLabel: 'CLAP', count: 6, accent: '#C47F00' },
  { id: 'HATS', labelRu: 'ХЭТЫ / ПЕРК (6)', labelEn: 'HATS / PERC (6)', shortLabel: 'HAT', count: 6, accent: '#0F9D68' },
  { id: 'PRO16', labelRu: 'PRO МАСТЕР +16', labelEn: 'PRO MASTER +16', shortLabel: 'PRO+16', count: 16, accent: '#7C3AED' },
];

export const PRO_SAMPLE_LIBRARY_66: ProSampleItem[] = ${JSON.stringify(catalog, null, 2)};
`;

fs.writeFileSync(MANIFEST_PATH, tsContent, 'utf8');
console.log(`Successfully mastered ${catalog.length} WAV files into public/samples/pro66/ and wrote src/audio/proSampleLibrary.ts`);

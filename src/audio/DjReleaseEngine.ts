import {
  ActiveFxName,
  CrossfaderCurve,
  DeckBandLevels,
  DeckId,
  DeckRuntimeState,
  DeckStemsState,
  DjEngineState,
  FxCategory,
  MasterSoundProfile,
  MixAutoStyle,
  SpectralWaveformData,
  StemName,
  TransitionMacroId,
} from '../types';
import { AUDIO_HEADROOM, crossfaderGains } from './audioQualityDsp';
import {
  analyzeBuffer as analyzeAutoMixBuffer,
  normalizeLufsGainDb,
} from './automixDsp';
import {
  analyzeAudioBufferBpm,
  calculateDJFilterState,
  calculateDelaySeconds,
  createSyntheticReverbImpulse,
} from './beatwaveSynth';
import {
  MasterWorkletHandle,
  createMasterWorkletDsp,
  encodeStereoPcmToWav,
} from './masterWorkletDsp';
import {
  analyzeLoudnessAndPresence,
  computeHarmonicMatch,
  detectAudioBufferKey,
  extractPhraseMarkers,
  extractSpectralWaveform,
  getCamelotStepDistance,
} from './spectralAnalyzer';

type StateListener = (state: DjEngineState) => void;
type TrackAnalyzedListener = (
  file: File,
  meta: { format: string; bpm: number; key: string; duration: number }
) => void;

interface DeckStemNodes {
  bypassGain: GainNode;
  stemSumGain: GainNode;
  gains: Record<StemName, GainNode>;
}

interface DeckAudioGraph {
  input: GainNode;
  stems: DeckStemNodes;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  djFilter: BiquadFilterNode;
  trimGain: GainNode;
  channelFader: GainNode;
  crossfadeGain: GainNode;
  deckEchoSend: GainNode;
  analyser: AnalyserNode;
  freqData: Uint8Array<ArrayBuffer>;
}

const STEM_NAMES: StemName[] = ['drums', 'bass', 'vocals', 'music'];

function createDefaultStems(): DeckStemsState {
  return {
    drums: { gain: 1.0, muted: false, solo: false, level: 0 },
    bass: { gain: 1.0, muted: false, solo: false, level: 0 },
    vocals: { gain: 1.0, muted: false, solo: false, level: 0 },
    music: { gain: 1.0, muted: false, solo: false, level: 0 },
  };
}

function createInitialDeck(id: DeckId): DeckRuntimeState {
  return {
    id,
    hasTrack: false,
    title: `Load Track ${id}`,
    artist: 'Tap to import audio',
    fileFormat: undefined,
    isLoading: false,
    bpm: 0,
    originalBpm: 0,
    key: '--',
    camelotKey: '--',
    energyTag: 'MID',
    duration: 0,
    currentTime: 0,
    isPlaying: false,
    rate: 1,
    pitchOffsetPercent: 0,
    isSync: false,
    cueTime: 0,
    hotCues: [null, null, null, null],
    volume: 1.0,
    gainDb: 0,
    eqLow: 0,
    eqMid: 0,
    eqHigh: 0,
    killLow: false,
    killMid: false,
    killHigh: false,
    filter: 0.5,
    stems: createDefaultStems(),
    jogAngle: 0,
    jogVelocityDegSec: 0,
    jogSlipFriction: 0,
    vuLevel: 0,
    loopBeats: 0,
    loopStartSec: 0,
    loopEndSec: 0,
    slipMode: false,
    slipAnchorTime: 0,
    beatPhase: 0,
    motorSpeed: 0,
    isBraking: false,
    bandProfile: { low: 0, mid: 0, high: 0, full: 0 },
    liveBands: { low: 0, mid: 0, high: 0, full: 0 },
    beatGridOffsetSec: 0,
    mixInSec: 0,
    mixOutSec: 0,
    phraseMarkers: [],
    transitionMacro: null,
    integratedLufs: -14,
    truePeakDbtp: -1,
    vocalPresence: 0.5,
    subEnergy: 0.5,
  };
}

const SOUND_PROFILE_STORAGE_KEY = 'artss_master_sound_profile';
const XFADER_CURVE_STORAGE_KEY = 'artss_crossfader_curve';

const MASTER_SOUND_PRESETS: Record<
  MasterSoundProfile,
  { drive: number; stereoWidth: number; outputGain: number }
> = {
  flat: { drive: 0.0, stereoWidth: 1.0, outputGain: 1.0 },
  warm: { drive: 0.28, stereoWidth: 1.04, outputGain: 1.0 },
  punch: { drive: 0.46, stereoWidth: 1.09, outputGain: 1.06 },
};

function readSavedSoundProfile(): MasterSoundProfile {
  try {
    const raw = window.localStorage.getItem(SOUND_PROFILE_STORAGE_KEY);
    if (raw === 'flat' || raw === 'warm' || raw === 'punch') return raw;
  } catch {
    // ignore storage restriction
  }
  return 'warm';
}

function readSavedCrossfaderCurve(): CrossfaderCurve {
  try {
    const raw = window.localStorage.getItem(XFADER_CURVE_STORAGE_KEY);
    if (raw === 'blend' || raw === 'linear' || raw === 'cut') return raw;
  } catch {
    // ignore storage restriction
  }
  return 'blend';
}

/**
 * Octave-aware DJ tempo matching: folds half-time / double-time tracks cleanly
 * (e.g., 64 BPM ↔ 128 BPM) and detects when two tracks are too far apart in tempo
 * for pitch-lock so AutoMix automatically uses a clean filter/echo bridge instead of chipmunk pitch!
 */
function resolveMatchedTempo(
  masterBpm: number,
  targetOrigBpm: number
): { rate: number; effectiveTargetBpm: number; canBeatMatch: boolean } {
  const safeMaster = Math.max(60, masterBpm || 124);
  const safeOrig = Math.max(60, targetOrigBpm || safeMaster);
  const candidates = [safeOrig, safeOrig * 2, safeOrig * 0.5];
  let bestEff = safeOrig;
  let bestRatioDiff = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const r = safeMaster / cand;
    const diff = Math.abs(r - 1);
    if (diff < bestRatioDiff) {
      bestRatioDiff = diff;
      bestEff = cand;
    }
  }
  const rawRate = safeMaster / bestEff;
  const canBeatMatch = rawRate >= 0.88 && rawRate <= 1.12;
  const rate = canBeatMatch ? Math.max(0.88, Math.min(1.12, rawRate)) : 1.0;
  return { rate, effectiveTargetBpm: bestEff, canBeatMatch };
}

function computePhraseAnchoredCuePoints(
  duration: number,
  bpm: number,
  firstDownbeat: number,
  fadeOutStart: number,
  phraseMarkers: { pos01: number; type: string }[]
): { mixInSec: number; mixOutSec: number } {
  const safeDur = Math.max(12, duration || 120);
  const beatSec = 60 / Math.max(60, bpm || 124);
  const barSec = beatSec * 4;
  const snapBar = (sec: number) =>
    firstDownbeat + Math.max(0, Math.round((sec - firstDownbeat) / barSec)) * barSec;

  let mixInSec = firstDownbeat;
  const introMarker = phraseMarkers.find(
    (m) => m.type === 'intro' && m.pos01 >= 0.02 && m.pos01 <= 0.18
  );
  if (introMarker && safeDur > 42) {
    mixInSec = Math.min(safeDur * 0.22, snapBar(introMarker.pos01 * safeDur));
  }

  let outCandidate = fadeOutStart || safeDur * 0.78;
  const outroMarker = phraseMarkers.find(
    (m) => m.type === 'outro' && m.pos01 >= 0.62 && m.pos01 <= 0.92
  );
  if (outroMarker) {
    outCandidate = outroMarker.pos01 * safeDur;
  } else {
    const drops = phraseMarkers.filter(
      (m) => m.type === 'drop' && m.pos01 >= 0.42 && m.pos01 <= 0.8
    );
    const lastDrop = drops[drops.length - 1];
    if (lastDrop) {
      outCandidate = Math.min(outCandidate, lastDrop.pos01 * safeDur + barSec * 8);
    }
  }

  const mixOutSec = Math.max(
    mixInSec + 14,
    Math.min(safeDur - 14, snapBar(outCandidate))
  );
  return {
    mixInSec: Number(mixInSec.toFixed(2)),
    mixOutSec: Number(mixOutSec.toFixed(2)),
  };
}

function computeBandProfile(spec: SpectralWaveformData): DeckBandLevels {
  const n = Math.max(1, spec.bins);
  let low = 0;
  let mid = 0;
  let high = 0;
  let full = 0;
  for (let i = 0; i < n; i++) {
    low += spec.low[i];
    mid += spec.mid[i];
    high += spec.high[i];
    full += spec.peak[i];
  }
  const clamp01 = (v: number) => Math.max(0, Math.min(1, Number(v.toFixed(3))));
  return {
    low: clamp01((low / n) * 1.45),
    mid: clamp01((mid / n) * 1.45),
    high: clamp01((high / n) * 1.6),
    full: clamp01((full / n) * 1.35),
  };
}

function createBitcrusherCurve(bits = 4): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const steps = Math.pow(2, bits);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

/**
 * SPECTRAL COCKPIT — DJ TrackBuilder MixAuto Pro Audio Engine
 * Realtime-safe dual-deck DJ DSP, 4-stem live separation, 3-band spectral peak analysis,
 * XY performance FX, 16/32/64-step TrackBuilder with offline deck bounce,
 * phrase-aligned MixAuto with Safe Manual Takeover, AudioWorklet limiter & WAV recording.
 */
export class DjReleaseEngine {
  private ctx: AudioContext | null = null;
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<StateListener>();
  private trackAnalyzedListeners = new Set<TrackAnalyzedListener>();
  private lifecycleAbort = new AbortController();

  private graphs: Record<DeckId, DeckAudioGraph | null> = { A: null, B: null };
  private buffers: Record<DeckId, AudioBuffer | null> = { A: null, B: null };
  private spectralCache: Record<DeckId, SpectralWaveformData | null> = { A: null, B: null };
  private sources: Record<DeckId, AudioBufferSourceNode | null> = { A: null, B: null };
  private sourceGains: Record<DeckId, GainNode | null> = { A: null, B: null };

  // Master & FX nodes
  private masterMixBus: GainNode | null = null;
  private gateGain: GainNode | null = null;
  private echoSend: GainNode | null = null;
  private echoDelay: DelayNode | null = null;
  private echoStereoDelay: DelayNode | null = null;
  private echoFeedback: GainNode | null = null;
  private flangerDelay: DelayNode | null = null;
  private flangerLfo: OscillatorNode | null = null;
  private flangerFeedback: GainNode | null = null;
  private flangerWet: GainNode | null = null;
  private phaserFilters: BiquadFilterNode[] = [];
  private phaserLfo: OscillatorNode | null = null;
  private phaserWet: GainNode | null = null;
  private crushTone: BiquadFilterNode | null = null;
  private crushWet: GainNode | null = null;
  private reverbWet: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterWorklet: MasterWorkletHandle | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private masterTimeL = new Float32Array(new ArrayBuffer(256 * 4));
  private masterTimeR = new Float32Array(new ArrayBuffer(256 * 4));

  // Real-time deck physics & timing state
  private jogTouchActive: Record<DeckId, boolean> = { A: false, B: false };
  private jogAngularVel: Record<DeckId, number> = { A: 0, B: 0 };
  private jogRimBendRatio: Record<DeckId, number> = { A: 0, B: 0 };
  private jogRimLastMs: Record<DeckId, number> = { A: 0, B: 0 };
  private brakeTimer: Record<DeckId, number> = { A: 0, B: 0 };
  private loopOriginSec: Record<DeckId, number> = { A: 0, B: 0 };
  private deckLoadSeq: Record<DeckId, number> = { A: 0, B: 0 };
  private lastCueGrainMs: Record<DeckId, number> = { A: 0, B: 0 };
  private lastEchoTail: Record<DeckId, number> = { A: -1, B: -1 };
  private mixPhaseTrimRatio = 0;

  // AutoMix, Tap Tempo & Live Multi-Track Set Queue state
  private lastTickMs = 0;
  private lastCtxTime = -1;
  private gatePhase = 0;
  private mixStartBpm = 124;
  private mixTargetBpm = 124;
  private activeBassDeck: DeckId = 'A';
  private clipHoldSec = 0;
  private tapTimestamps: Record<DeckId, number[]> = { A: [], B: [] };
  private autoOutroLoopDeck: DeckId | null = null;
  private mixCanBeatMatch = true;
  private trackAnalysisCache = new Map<
    string,
    {
      resolvedBpm: number;
      firstDownbeat: number;
      fadeOutStart: number;
      musicalKey: string;
      camelotKey: string;
      spectral: SpectralWaveformData;
      integratedLufs: number;
      truePeakDbtp: number;
      vocalPresence: number;
      subEnergy: number;
    }
  >();
  private mixSpectralPlan = {
    bassDepth: 11.2,
    midPocket: 3.4,
    highTaper: 2.6,
    bassCenter: 0.46,
    vocalHold: 0.38,
  };
  private liveMixMidDuck = 0;

  private macroSavedSnapshot: Record<
    DeckId,
    { volume: number; eqLow: number; filter: number } | null
  > = { A: null, B: null };

  private liveQueueFiles: {
    id: string;
    file: File;
    name: string;
    origIndex: number;
    bpm?: number;
    energy?: number;
    camelotKey?: string;
  }[] = [];
  private liveQueueCursor = 0; // next unread index in liveQueueFiles
  private liveQueueDeckIndex: Record<DeckId, number> = { A: -1, B: -1 };
  private autoSetPreloadSeq = 0;
  private autoSetCurateSeq = 0;

  public state: DjEngineState = {
    audioReady: false,
    crossfader: 0.5,
    crossfaderCurve: readSavedCrossfaderCurve(),
    activeFx: null,
    fx: {
      active: null,
      category: 'BUILD',
      intensity: 0.62,
      modY: 0.5,
      xyActive: false,
    },
    vuMasterLeft: 0,
    vuMasterRight: 0,
    masterPeakHoldL: 0,
    masterPeakHoldR: 0,
    masterClip: false,
    masterCompGrDb: 0,
    masterSoundProfile: readSavedSoundProfile(),
    syncPhaseDelta: 0,
    decks: {
      A: createInitialDeck('A'),
      B: createInitialDeck('B'),
    },
    mixAuto: {
      active: false,
      style: 'SMOOTH',
      transitionBars: 16,
      phraseAlignBars: 32,
      barsRemaining: 16,
      progress: 0,
      sourceDeck: 'A',
      targetDeck: 'B',
      keyMatchLabel: '-- → --',
      keyMatchDetail: 'Load tracks A & B',
      energyLabel: 'READY',
      energyTransition: '-- → --',
      statusText: 'Load tracks on Decks A & B to blend',
    },
    spectralCompare: {
      lowA: 0,
      lowB: 0,
      midA: 0,
      midB: 0,
      highA: 0,
      highB: 0,
      fullA: 0,
      fullB: 0,
      harmonyScore: 100,
      autoModeHint: 'BALANCED',
    },
    autoSet: {
      active: false,
      orderMode: 'SMART',
      totalCount: 0,
      currentIndex: 0,
      nextTitle: '',
      countdownSec: 0,
      isPreloading: false,
      items: [],
    },
    recorder: {
      isRecording: false,
      durationSec: 0,
    },
  };

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  public subscribeTrackAnalyzed(listener: TrackAnalyzedListener): () => void {
    this.trackAnalyzedListeners.add(listener);
    return () => this.trackAnalyzedListeners.delete(listener);
  }

  private emitTrackAnalyzed(
    file: File,
    meta: { format: string; bpm: number; key: string; duration: number }
  ): void {
    for (const cb of this.trackAnalyzedListeners) {
      cb(file, meta);
    }
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  public getDeckSpectralData(deckId: DeckId): SpectralWaveformData | null {
    return this.spectralCache[deckId];
  }

  private refreshHarmonicLabels(): void {
    const dA = this.state.decks.A;
    const dB = this.state.decks.B;
    if (!dA.hasTrack || !dB.hasTrack) {
      this.state.mixAuto.keyMatchLabel = `${dA.camelotKey} → ${dB.camelotKey}`;
      this.state.mixAuto.keyMatchDetail = 'Load tracks A & B';
      this.state.mixAuto.energyLabel = 'READY';
      this.state.mixAuto.energyTransition = `${dA.hasTrack ? dA.energyTag : '--'} → ${dB.hasTrack ? dB.energyTag : '--'}`;
      return;
    }
    const kA = dA.camelotKey && dA.camelotKey !== '--' ? dA.camelotKey : '8A';
    const kB = dB.camelotKey && dB.camelotKey !== '--' ? dB.camelotKey : '8A';
    const match = computeHarmonicMatch(kA, kB);
    this.state.mixAuto.keyMatchLabel = `${kA} → ${kB}`;
    this.state.mixAuto.keyMatchDetail = match.detail;
    this.state.mixAuto.energyLabel = `${match.score}% ${match.tag}`;
    this.state.mixAuto.energyTransition = `${dA.energyTag} → ${dB.energyTag}`;

    // Compare 4 acoustic bands (Low / Mid / High / Full) between Deck A & B
    const pA = dA.bandProfile;
    const pB = dB.bandProfile;
    const bassOverlap = Math.max(Math.min(pA.low, pB.low), Math.min(dA.subEnergy, dB.subEnergy));
    const midOverlap = Math.max(Math.min(pA.mid, pB.mid), Math.min(dA.vocalPresence, dB.vocalPresence));
    const highOverlap = Math.min(pA.high, pB.high);
    const diffAvg =
      (Math.abs(pA.low - pB.low) +
        Math.abs(pA.mid - pB.mid) +
        Math.abs(pA.high - pB.high) +
        Math.abs(pA.full - pB.full)) *
      0.25;
    const sc = this.state.spectralCompare;
    sc.lowA = pA.low;
    sc.lowB = pB.low;
    sc.midA = pA.mid;
    sc.midB = pB.mid;
    sc.highA = pA.high;
    sc.highB = pB.high;
    sc.fullA = pA.full;
    sc.fullB = pB.full;
    sc.harmonyScore = Math.max(70, Math.min(99, Math.round(99 - diffAvg * 28)));
    sc.autoModeHint =
      midOverlap > 0.52
        ? 'VOCAL POCKET'
        : bassOverlap > 0.50
          ? 'DEEP BASS SWAP'
          : highOverlap > 0.5
            ? 'AIR GLIDE'
            : 'FULL SPECTRUM';
  }

  public async initAudio(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }
      return;
    }
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = (async () => {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const tryAutoRecover = () => {
        if (!this.ctx || this.ctx.state === 'closed') return;
        const anyPlaying = this.state.decks.A.isPlaying || this.state.decks.B.isPlaying;
        if (anyPlaying && this.ctx.state !== 'running') {
          this.lastCtxTime = -1;
          void this.ctx.resume().catch(() => {});
        }
      };
      ctx.addEventListener(
        'statechange',
        () => {
          if (ctx.state !== 'running') {
            this.lastCtxTime = -1;
          }
          if (document.visibilityState === 'visible') {
            tryAutoRecover();
          }
        },
        { signal: this.lifecycleAbort.signal }
      );
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'visible') {
            tryAutoRecover();
          }
        },
        { signal: this.lifecycleAbort.signal }
      );

      await this.buildAudioGraph(ctx);
      this.state.audioReady = true;
      this.refreshHarmonicLabels();

      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      this.notify();
    })();

    await this.initPromise;
  }

  public setMasterSoundProfile(profile: MasterSoundProfile): void {
    this.state.masterSoundProfile = profile;
    try {
      window.localStorage.setItem(SOUND_PROFILE_STORAGE_KEY, profile);
    } catch {
      // ignore storage restriction
    }
    this.applyMasterSoundProfileToNodes();
    this.notify();
  }

  private applyMasterSoundProfileToNodes(): void {
    if (!this.masterWorklet || !this.ctx) return;
    const preset = MASTER_SOUND_PRESETS[this.state.masterSoundProfile] ?? MASTER_SOUND_PRESETS.warm;
    const t = this.ctx.currentTime;
    this.masterWorklet.setDrive(preset.drive, t);
    this.masterWorklet.setStereoWidth(preset.stereoWidth, t);
    this.masterWorklet.setOutputGain(preset.outputGain, t);
  }

  private async buildAudioGraph(ctx: AudioContext): Promise<void> {
    const masterMixBus = ctx.createGain();
    masterMixBus.gain.value = AUDIO_HEADROOM.masterGain;
    this.masterMixBus = masterMixBus;

    const gateGain = ctx.createGain();
    gateGain.gain.value = 1.0;
    this.gateGain = gateGain;
    masterMixBus.connect(gateGain);

    // Master Limiter (emergency safety guard when AudioWorklet runs; primary glue+limiter if fallback)
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.2;
    limiter.knee.value = 3.5;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;
    this.masterLimiter = limiter;
    gateGain.connect(limiter);

    // Tempo-Synced Stereo Ping-Pong Dub Echo Send with 180Hz feedback HPF (wide & zero sub mud)
    const echoSend = ctx.createGain();
    echoSend.gain.value = 0;
    const echoDelay = ctx.createDelay(2.0);
    echoDelay.delayTime.value = calculateDelaySeconds(124, '1/4');
    const echoStereoDelay = ctx.createDelay(0.12);
    echoStereoDelay.delayTime.value = 0.018;
    const echoMerger = ctx.createChannelMerger(2);
    const echoFeedback = ctx.createGain();
    echoFeedback.gain.value = 0.44;
    const echoTone = ctx.createBiquadFilter();
    echoTone.type = 'bandpass';
    echoTone.frequency.value = 1450;
    echoTone.Q.value = 0.7;
    const echoFeedbackHpf = ctx.createBiquadFilter();
    echoFeedbackHpf.type = 'highpass';
    echoFeedbackHpf.frequency.value = 180;
    echoFeedbackHpf.Q.value = Math.SQRT1_2;
    gateGain.connect(echoSend);
    echoSend.connect(echoDelay);
    echoDelay.connect(echoTone);
    echoTone.connect(echoFeedbackHpf);
    echoFeedbackHpf.connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    echoTone.connect(echoMerger, 0, 0);
    echoTone.connect(echoStereoDelay).connect(echoMerger, 0, 1);
    echoMerger.connect(limiter);
    this.echoSend = echoSend;
    this.echoDelay = echoDelay;
    this.echoStereoDelay = echoStereoDelay;
    this.echoFeedback = echoFeedback;

    // Flanger Send with feedback resonance
    const flangerDelay = ctx.createDelay(0.05);
    flangerDelay.delayTime.value = 0.004;
    const flangerLfo = ctx.createOscillator();
    flangerLfo.frequency.value = 0.45;
    const flangerDepth = ctx.createGain();
    flangerDepth.gain.value = 0.0028;
    flangerLfo.connect(flangerDepth).connect(flangerDelay.delayTime);
    flangerLfo.start();
    const flangerFeedback = ctx.createGain();
    flangerFeedback.gain.value = 0.36;
    const flangerWet = ctx.createGain();
    flangerWet.gain.value = 0;
    gateGain.connect(flangerDelay);
    flangerDelay.connect(flangerFeedback).connect(flangerDelay);
    flangerDelay.connect(flangerWet).connect(limiter);
    this.flangerDelay = flangerDelay;
    this.flangerLfo = flangerLfo;
    this.flangerFeedback = flangerFeedback;
    this.flangerWet = flangerWet;

    // 3-Stage Cascaded Club Allpass Phaser Send
    const phaserLfo = ctx.createOscillator();
    phaserLfo.frequency.value = 0.65;
    phaserLfo.start();
    const phaserCenterHz = [520, 1050, 2100];
    const phaserModHz = [360, 720, 1280];
    const phaserStages: BiquadFilterNode[] = phaserCenterHz.map((hz, idx) => {
      const f = ctx.createBiquadFilter();
      f.type = 'allpass';
      f.frequency.value = hz;
      f.Q.value = 4.2;
      const depth = ctx.createGain();
      depth.gain.value = phaserModHz[idx];
      phaserLfo.connect(depth).connect(f.frequency);
      return f;
    });
    const phaserFeedback = ctx.createGain();
    phaserFeedback.gain.value = 0.28;
    const phaserWet = ctx.createGain();
    phaserWet.gain.value = 0;
    gateGain.connect(phaserStages[0]);
    phaserStages[0].connect(phaserStages[1]);
    phaserStages[1].connect(phaserStages[2]);
    phaserStages[2].connect(phaserFeedback).connect(phaserStages[0]);
    phaserStages[2].connect(phaserWet).connect(limiter);
    this.phaserFilters = phaserStages;
    this.phaserLfo = phaserLfo;
    this.phaserWet = phaserWet;

    // Bitcrusher Send with warm XY-swept lowpass anti-alias tone filter
    const shaper = ctx.createWaveShaper();
    shaper.curve = createBitcrusherCurve(4);
    const crushTone = ctx.createBiquadFilter();
    crushTone.type = 'lowpass';
    crushTone.frequency.value = 6400;
    crushTone.Q.value = 1.1;
    const crushWet = ctx.createGain();
    crushWet.gain.value = 0;
    gateGain.connect(shaper).connect(crushTone).connect(crushWet).connect(limiter);
    this.crushTone = crushTone;
    this.crushWet = crushWet;

    // Space Reverb Send with warm air-damping filter
    const convolver = ctx.createConvolver();
    convolver.buffer = createSyntheticReverbImpulse(ctx, 1.8, 2.5);
    const reverbDamp = ctx.createBiquadFilter();
    reverbDamp.type = 'lowpass';
    reverbDamp.frequency.value = 7800;
    reverbDamp.Q.value = 0.65;
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0;
    gateGain.connect(convolver).connect(reverbDamp).connect(reverbWet).connect(limiter);
    this.reverbWet = reverbWet;

    // Attach Realtime-Safe AudioWorklet Master Bus DSP (Club Glue Compressor + True-Peak Limiter)
    this.masterWorklet = await createMasterWorkletDsp(ctx);
    const postStage: AudioNode = this.masterWorklet ? this.masterWorklet.node : limiter;
    if (this.masterWorklet) {
      // Keep native limiter clean at -0.5 dB ceiling so AudioWorklet performs primary club glue + true-peak limiting
      limiter.threshold.value = -0.5;
      limiter.ratio.value = 10;
      limiter.connect(this.masterWorklet.node);
      this.applyMasterSoundProfileToNodes();
    } else {
      // Native fallback glue tuning
      limiter.threshold.value = -6.0;
      limiter.knee.value = 8.0;
      limiter.ratio.value = 4.5;
    }

    // Stereo Split Analysers for L/R VU & Clipping detection
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = 256;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = 256;
    postStage.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);
    this.masterAnalyserL = analyserL;
    this.masterAnalyserR = analyserR;

    postStage.connect(ctx.destination);

    this.graphs.A = this.createDeckGraph(ctx, 'A');
    this.graphs.B = this.createDeckGraph(ctx, 'B');
    this.applyCrossfaderGains();
  }

  private createDeckGraph(ctx: AudioContext, id: DeckId): DeckAudioGraph {
    const deck = this.state.decks[id];
    const input = ctx.createGain();
    input.gain.value = 1;

    // Phase-pure bypass + 4-band real-time Stem Matrix
    const bypassGain = ctx.createGain();
    bypassGain.gain.value = 1;
    const stemSumGain = ctx.createGain();
    stemSumGain.gain.value = 0;

    // 1. BASS stem: 24 dB/oct Linkwitz-Riley cascaded LP <= 195 Hz (zero vocal/snare bleed)
    const bassLp1 = ctx.createBiquadFilter();
    bassLp1.type = 'lowpass';
    bassLp1.frequency.value = 195;
    bassLp1.Q.value = Math.SQRT1_2;
    const bassLp2 = ctx.createBiquadFilter();
    bassLp2.type = 'lowpass';
    bassLp2.frequency.value = 195;
    bassLp2.Q.value = Math.SQRT1_2;
    const bassGain = ctx.createGain();
    bassGain.gain.value = 1;

    // 2. DRUMS stem: 3-zone extraction (kick punch 95Hz + snare/clap snap 2.35kHz + hi-hat air >6.2kHz)
    const drumsLowBp = ctx.createBiquadFilter();
    drumsLowBp.type = 'bandpass';
    drumsLowBp.frequency.value = 95;
    drumsLowBp.Q.value = 1.15;
    const drumsKickTrim = ctx.createGain();
    drumsKickTrim.gain.value = 0.92;

    const drumsSnapBp = ctx.createBiquadFilter();
    drumsSnapBp.type = 'bandpass';
    drumsSnapBp.frequency.value = 2350;
    drumsSnapBp.Q.value = 1.35;
    const drumsSnapTrim = ctx.createGain();
    drumsSnapTrim.gain.value = 0.45;

    const drumsHiHp = ctx.createBiquadFilter();
    drumsHiHp.type = 'highpass';
    drumsHiHp.frequency.value = 6200;
    drumsHiHp.Q.value = Math.SQRT1_2;
    const drumsGain = ctx.createGain();
    drumsGain.gain.value = 1;

    // 3. VOCALS stem: tight 250Hz HPF + centered vocal bandpass + articulate 2.75kHz presence
    const vocalsHp = ctx.createBiquadFilter();
    vocalsHp.type = 'highpass';
    vocalsHp.frequency.value = 250;
    vocalsHp.Q.value = Math.SQRT1_2;
    const vocalsBp = ctx.createBiquadFilter();
    vocalsBp.type = 'bandpass';
    vocalsBp.frequency.value = 1520;
    vocalsBp.Q.value = 0.68;
    const vocalsFocus = ctx.createBiquadFilter();
    vocalsFocus.type = 'peaking';
    vocalsFocus.frequency.value = 2750;
    vocalsFocus.Q.value = 1.1;
    vocalsFocus.gain.value = 2.0;
    const vocalsGain = ctx.createGain();
    vocalsGain.gain.value = 1;

    // 4. MUSIC stem: harmonic body (210Hz–8.2kHz) with complementary vocal pocket carve
    const musicLowCut = ctx.createBiquadFilter();
    musicLowCut.type = 'highpass';
    musicLowCut.frequency.value = 210;
    musicLowCut.Q.value = Math.SQRT1_2;
    const musicVocDip = ctx.createBiquadFilter();
    musicVocDip.type = 'peaking';
    musicVocDip.frequency.value = 1420;
    musicVocDip.Q.value = 0.78;
    musicVocDip.gain.value = -5.0;
    const musicHighLp = ctx.createBiquadFilter();
    musicHighLp.type = 'lowpass';
    musicHighLp.frequency.value = 8200;
    musicHighLp.Q.value = Math.SQRT1_2;
    const musicGain = ctx.createGain();
    musicGain.gain.value = 1;

    input.connect(bassLp1).connect(bassLp2).connect(bassGain).connect(stemSumGain);
    input.connect(drumsLowBp).connect(drumsKickTrim).connect(drumsGain);
    input.connect(drumsSnapBp).connect(drumsSnapTrim).connect(drumsGain);
    input.connect(drumsHiHp).connect(drumsGain);
    drumsGain.connect(stemSumGain);
    input
      .connect(vocalsHp)
      .connect(vocalsBp)
      .connect(vocalsFocus)
      .connect(vocalsGain)
      .connect(stemSumGain);
    input
      .connect(musicLowCut)
      .connect(musicVocDip)
      .connect(musicHighLp)
      .connect(musicGain)
      .connect(stemSumGain);

    const postStemMerge = ctx.createGain();
    postStemMerge.gain.value = 1;
    input.connect(bypassGain).connect(postStemMerge);
    stemSumGain.connect(postStemMerge);

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 250;
    eqLow.gain.value = deck.eqLow;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 1000;
    eqMid.Q.value = 0.85;
    eqMid.gain.value = deck.eqMid;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 3600;
    eqHigh.gain.value = deck.eqHigh;

    const djFilter = ctx.createBiquadFilter();
    djFilter.type = 'lowpass';
    djFilter.frequency.value = 20000;
    djFilter.Q.value = 0.8;

    const trimGain = ctx.createGain();
    trimGain.gain.value = Math.pow(10, deck.gainDb / 20);

    const channelFader = ctx.createGain();
    channelFader.gain.value = deck.volume;

    const crossfadeGain = ctx.createGain();
    crossfadeGain.gain.value = AUDIO_HEADROOM.crossfaderHeadroom;

    // Dedicated per-deck dub-echo send (so outgoing deck can echo out cleanly while incoming stays dry!)
    const deckEchoSend = ctx.createGain();
    deckEchoSend.gain.value = 0;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.72;
    const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    postStemMerge
      .connect(eqLow)
      .connect(eqMid)
      .connect(eqHigh)
      .connect(djFilter)
      .connect(trimGain)
      .connect(channelFader)
      .connect(crossfadeGain)
      .connect(analyser)
      .connect(this.masterMixBus!);

    // Tap pre-crossfader channel output into per-deck dub echo tail
    if (this.echoDelay) {
      channelFader.connect(deckEchoSend).connect(this.echoDelay);
    }

    return {
      input,
      stems: {
        bypassGain,
        stemSumGain,
        gains: {
          drums: drumsGain,
          bass: bassGain,
          vocals: vocalsGain,
          music: musicGain,
        },
      },
      eqLow,
      eqMid,
      eqHigh,
      djFilter,
      trimGain,
      channelFader,
      crossfadeGain,
      deckEchoSend,
      analyser,
      freqData,
    };
  }

  private applyDeckStems(deckId: DeckId): void {
    const graph = this.graphs[deckId];
    if (!graph || !this.ctx) return;
    const stems = this.state.decks[deckId].stems;
    const t = this.ctx.currentTime;

    const anySolo = STEM_NAMES.some((s) => stems[s].solo);
    const isFlatDefault =
      !anySolo &&
      STEM_NAMES.every((s) => !stems[s].muted && Math.abs(stems[s].gain - 1.0) < 0.02);

    if (isFlatDefault) {
      graph.stems.bypassGain.gain.setTargetAtTime(1.0, t, 0.016);
      graph.stems.stemSumGain.gain.setTargetAtTime(0.0, t, 0.016);
      return;
    }

    graph.stems.bypassGain.gain.setTargetAtTime(0.0, t, 0.016);
    graph.stems.stemSumGain.gain.setTargetAtTime(0.98, t, 0.016);

    for (const s of STEM_NAMES) {
      const st = stems[s];
      const audible = anySolo ? st.solo : !st.muted;
      const targetGain = audible ? st.gain : 0;
      graph.stems.gains[s].gain.setTargetAtTime(targetGain, t, 0.016);
    }
  }

  public setDeckStemGain(deckId: DeckId, stem: StemName, gain: number, silent = false): void {
    const clamped = Math.max(0, Math.min(1.5, Number(gain.toFixed(2))));
    const prev = this.state.decks[deckId].stems[stem].gain;
    if (Math.abs(prev - clamped) < 0.002 && silent) return;
    this.state.decks[deckId].stems[stem].gain = clamped;
    this.applyDeckStems(deckId);
    if (!silent) this.notify();
  }

  public toggleDeckStemMute(deckId: DeckId, stem: StemName): void {
    const st = this.state.decks[deckId].stems[stem];
    st.muted = !st.muted;
    if (st.muted) st.solo = false;
    this.applyDeckStems(deckId);
    this.notify();
  }

  public toggleDeckStemSolo(deckId: DeckId, stem: StemName): void {
    const st = this.state.decks[deckId].stems[stem];
    st.solo = !st.solo;
    if (st.solo) st.muted = false;
    this.applyDeckStems(deckId);
    this.notify();
  }

  public resetDeckStems(deckId: DeckId, silent = false): void {
    for (const s of STEM_NAMES) {
      const st = this.state.decks[deckId].stems[s];
      st.gain = 1.0;
      st.muted = false;
      st.solo = false;
    }
    this.applyDeckStems(deckId);
    if (!silent) this.notify();
  }


  private stopActiveSourceWithDeclick(deckId: DeckId): void {
    const src = this.sources[deckId];
    const g = this.sourceGains[deckId];
    this.sources[deckId] = null;
    this.sourceGains[deckId] = null;
    if (!src) return;

    if (this.ctx && g) {
      const t = this.ctx.currentTime;
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0.0001, t + 0.009);
        src.stop(t + 0.012);
      } catch {
        try {
          src.stop();
        } catch {
          // ignore
        }
      }
      window.setTimeout(() => {
        try {
          src.disconnect();
          g.disconnect();
        } catch {
          // ignore
        }
      }, 30);
    } else {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
  }

  private quantizeLoopOriginToGrid(deckId: DeckId, rawTime: number): number {
    const deck = this.state.decks[deckId];
    const safeDur = Math.max(0.2, deck.duration || 1);
    const bpm = deck.originalBpm || deck.bpm;
    if (!bpm || bpm < 60) {
      return Math.max(0, Math.min(safeDur - 0.1, rawTime));
    }
    const beatSec = 60 / bpm;
    const origin = deck.beatGridOffsetSec || 0;
    const beatIndex = Math.round((rawTime - origin) / beatSec);
    const snapped = origin + beatIndex * beatSec;
    if (snapped >= 0 && snapped < safeDur - 0.1 && Math.abs(snapped - rawTime) <= beatSec * 0.35) {
      return snapped;
    }
    return Math.max(0, Math.min(safeDur - 0.1, rawTime));
  }

  private getLoopBoundsSec(deckId: DeckId): { loopStart: number; loopEnd: number; loopLen: number } {
    const deck = this.state.decks[deckId];
    const buf = this.buffers[deckId];
    const safeDur = Math.max(0.1, buf?.duration ?? deck.duration ?? 1);
    const baseBpm = Math.max(60, deck.originalBpm || deck.bpm || 124);
    const rawLen = (60 / baseBpm) * Math.max(0.25, deck.loopBeats || 4);
    const loopLen = Math.min(safeDur - 0.02, Math.max(0.06, rawLen));
    const loopStart = Math.max(0, Math.min(safeDur - loopLen - 0.01, this.loopOriginSec[deckId]));
    const loopEnd = Math.min(safeDur, loopStart + loopLen);
    return { loopStart, loopEnd, loopLen };
  }

  private syncSourceLoopBounds(deckId: DeckId): void {
    const src = this.sources[deckId];
    const buf = this.buffers[deckId];
    const deck = this.state.decks[deckId];
    if (deck.loopBeats > 0) {
      const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
      deck.loopStartSec = loopStart;
      deck.loopEndSec = loopEnd;
      if (src && buf) {
        src.loop = true;
        src.loopStart = loopStart;
        src.loopEnd = loopEnd;
      }
    } else {
      deck.loopStartSec = 0;
      deck.loopEndSec = 0;
      if (src && buf) {
        src.loop = true;
        src.loopStart = 0;
        src.loopEnd = buf.duration;
      }
    }
  }

  private respawnDeckSource(deckId: DeckId): void {
    const ctx = this.ctx;
    const buf = this.buffers[deckId];
    const graph = this.graphs[deckId];
    const deck = this.state.decks[deckId];
    if (!ctx || !buf || !graph) return;

    this.stopActiveSourceWithDeclick(deckId);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    if (deck.loopBeats > 0) {
      const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
      src.loopStart = loopStart;
      src.loopEnd = loopEnd;
    } else {
      src.loopStart = 0;
      src.loopEnd = buf.duration;
    }
    src.playbackRate.value = Math.max(0.25, Math.min(2.2, deck.rate));

    const env = ctx.createGain();
    const now = ctx.currentTime;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(1.0, now + 0.007);

    src.connect(env).connect(graph.input);
    const safeDur = Math.max(0.01, buf.duration);
    let offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    if (deck.loopBeats > 0) {
      const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(deckId);
      if (offset < loopStart || offset >= loopEnd) {
        offset = loopStart + (((offset - loopStart) % loopLen + loopLen) % loopLen);
        deck.currentTime = offset;
      }
    }
    src.start(now, offset);

    this.sources[deckId] = src;
    this.sourceGains[deckId] = env;
  }

  // MARK: - Transport, Cues, Loops, Pitch & Sync
  public async playDeck(deckId: DeckId): Promise<boolean> {
    await this.initAudio();
    if (!this.buffers[deckId]) return false;
    const deck = this.state.decks[deckId];
    deck.isBraking = false;
    if (deck.transitionMacro === 'vinyl_brake') {
      deck.transitionMacro = null;
    }
    deck.isPlaying = true;
    deck.motorSpeed = Math.max(deck.motorSpeed, 0.35);
    this.respawnDeckSource(deckId);
    this.notify();
    return true;
  }

  public pauseDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.isPlaying = false;
    deck.isBraking = false;
    this.jogRimBendRatio[deckId] = 0;
    this.jogRimLastMs[deckId] = 0;
    this.stopActiveSourceWithDeclick(deckId);
    this.notify();
  }

  public togglePlay(deckId: DeckId): boolean {
    if (!this.buffers[deckId]) return false;
    if (this.state.decks[deckId].isPlaying) {
      this.pauseDeck(deckId);
    } else {
      void this.playDeck(deckId);
    }
    return true;
  }

  public triggerVinylBrake(deckId: DeckId, durationSec = 0.72): void {
    const deck = this.state.decks[deckId];
    if (!deck.isPlaying) return;
    deck.isBraking = true;
    this.brakeTimer[deckId] = Math.max(0.2, durationSec);
    const src = this.sources[deckId];
    if (src && this.ctx) {
      const t = this.ctx.currentTime;
      src.playbackRate.cancelScheduledValues(t);
      src.playbackRate.setValueAtTime(src.playbackRate.value, t);
      src.playbackRate.exponentialRampToValueAtTime(0.04, t + durationSec);
    }
    this.notify();
  }

  public cueDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.isPlaying) {
      this.pauseDeck(deckId);
      deck.currentTime = deck.cueTime;
    } else {
      deck.cueTime = deck.currentTime;
    }
    deck.slipAnchorTime = deck.currentTime;
    this.notify();
  }

  public jumpHotCue(deckId: DeckId, slot: number): 'saved' | 'jumped' | 'empty' {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack || slot < 0 || slot > 3) return 'empty';
    const saved = deck.hotCues[slot];
    if (saved === null || saved === undefined) {
      deck.hotCues[slot] = Number(deck.currentTime.toFixed(4));
      this.notify();
      return 'saved';
    }
    deck.currentTime = Math.max(0, Math.min(deck.duration, saved));
    deck.slipAnchorTime = deck.currentTime;
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    } else {
      void this.playDeck(deckId);
    }
    this.notify();
    return 'jumped';
  }

  public clearHotCue(deckId: DeckId, slot: number): void {
    const deck = this.state.decks[deckId];
    if (slot < 0 || slot > 3) return;
    deck.hotCues[slot] = null;
    this.notify();
  }

  public toggleLoop(deckId: DeckId, beats = 4): boolean {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.loopBeats === beats) {
      deck.loopBeats = 0;
      if (deck.slipMode && deck.isPlaying && deck.duration > 0) {
        deck.currentTime = ((deck.slipAnchorTime % deck.duration) + deck.duration) % deck.duration;
        this.respawnDeckSource(deckId);
      } else {
        this.syncSourceLoopBounds(deckId);
      }
    } else {
      if (deck.loopBeats === 0) {
        this.loopOriginSec[deckId] = this.quantizeLoopOriginToGrid(deckId, deck.currentTime);
        deck.slipAnchorTime = deck.currentTime;
      }
      deck.loopBeats = beats;
      const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(deckId);
      deck.loopStartSec = loopStart;
      deck.loopEndSec = loopEnd;
      if (deck.currentTime < loopStart || deck.currentTime >= loopEnd) {
        deck.currentTime = loopStart + (((deck.currentTime - loopStart) % loopLen + loopLen) % loopLen);
        if (deck.isPlaying) this.respawnDeckSource(deckId);
      } else {
        this.syncSourceLoopBounds(deckId);
      }
    }
    this.notify();
    return true;
  }

  public halveLoop(deckId: DeckId): boolean {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.loopBeats <= 0) {
      this.loopOriginSec[deckId] = this.quantizeLoopOriginToGrid(deckId, deck.currentTime);
      deck.slipAnchorTime = deck.currentTime;
      deck.loopBeats = 2;
      const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(deckId);
      deck.loopStartSec = loopStart;
      deck.loopEndSec = loopEnd;
      if (deck.currentTime < loopStart || deck.currentTime >= loopEnd) {
        deck.currentTime = loopStart + (((deck.currentTime - loopStart) % loopLen + loopLen) % loopLen);
        if (deck.isPlaying) this.respawnDeckSource(deckId);
      } else {
        this.syncSourceLoopBounds(deckId);
      }
    } else {
      deck.loopBeats = Math.max(0.25, deck.loopBeats / 2);
      const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(deckId);
      deck.loopStartSec = loopStart;
      deck.loopEndSec = loopEnd;
      if (deck.currentTime < loopStart || deck.currentTime >= loopEnd) {
        deck.currentTime = loopStart + (((deck.currentTime - loopStart) % loopLen + loopLen) % loopLen);
        if (deck.isPlaying) this.respawnDeckSource(deckId);
      } else {
        this.syncSourceLoopBounds(deckId);
      }
    }
    this.notify();
    return true;
  }

  public doubleLoop(deckId: DeckId): boolean {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return false;
    if (deck.loopBeats <= 0) {
      this.loopOriginSec[deckId] = this.quantizeLoopOriginToGrid(deckId, deck.currentTime);
      deck.slipAnchorTime = deck.currentTime;
      deck.loopBeats = 4;
    } else {
      deck.loopBeats = Math.min(8, deck.loopBeats * 2);
    }
    const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(deckId);
    deck.loopStartSec = loopStart;
    deck.loopEndSec = loopEnd;
    if (deck.currentTime < loopStart || deck.currentTime >= loopEnd) {
      deck.currentTime = loopStart + (((deck.currentTime - loopStart) % loopLen + loopLen) % loopLen);
      if (deck.isPlaying) this.respawnDeckSource(deckId);
    } else {
      this.syncSourceLoopBounds(deckId);
    }
    this.notify();
    return true;
  }

  public toggleSlipMode(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.slipMode = !deck.slipMode;
    deck.slipAnchorTime = deck.currentTime;
    this.notify();
  }

  public beatJump(deckId: DeckId, beats: number): boolean {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack || deck.duration <= 1) return false;
    const safeDur = Math.max(1, deck.duration);
    const beatSec = 60 / Math.max(60, deck.originalBpm || deck.bpm || 124);
    const deltaSec = beats * beatSec;
    const nextTime = (((deck.currentTime + deltaSec) % safeDur) + safeDur) % safeDur;
    deck.currentTime = nextTime;
    deck.slipAnchorTime = nextTime;
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] =
        (((this.loopOriginSec[deckId] + deltaSec) % safeDur) + safeDur) % safeDur;
      const { loopStart, loopEnd } = this.getLoopBoundsSec(deckId);
      deck.loopStartSec = loopStart;
      deck.loopEndSec = loopEnd;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
    return true;
  }

  public needleDrop(deckId: DeckId, progress01: number): void {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return;
    const clamped = Math.max(0, Math.min(0.995, progress01));
    deck.currentTime = clamped * Math.max(1, deck.duration);
    deck.slipAnchorTime = deck.currentTime;
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public scrubDeckBySeconds(deckId: DeckId, deltaSec: number): void {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return;
    const safeDur = Math.max(1, deck.duration);
    deck.currentTime = ((deck.currentTime + deltaSec) % safeDur + safeDur) % safeDur;
    deck.slipAnchorTime = deck.currentTime;
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    } else {
      this.triggerCueGrain(deckId);
    }
  }

  private syncLockedFollowers(leaderId: DeckId): void {
    if (this.state.mixAuto.active) return;
    const leader = this.state.decks[leaderId];
    const followerId: DeckId = leaderId === 'A' ? 'B' : 'A';
    const follower = this.state.decks[followerId];
    if (!follower.isSync || !follower.hasTrack || follower.originalBpm <= 0 || leader.bpm <= 0) {
      return;
    }
    const match = resolveMatchedTempo(leader.bpm, follower.originalBpm);
    if (!match.canBeatMatch) {
      follower.isSync = false;
      return;
    }
    follower.rate = match.rate;
    follower.bpm = Number((follower.originalBpm * match.rate).toFixed(2));
    follower.pitchOffsetPercent = Number(((match.rate - 1) * 100).toFixed(1));
    const src = this.sources[followerId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(follower.rate, this.ctx.currentTime, 0.02);
    }
  }

  public setPitch(deckId: DeckId, offsetPercent: number): void {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack || !Number.isFinite(offsetPercent)) return;
    const clamped = Math.max(-16, Math.min(16, Number(offsetPercent.toFixed(1))));
    deck.pitchOffsetPercent = clamped;
    deck.rate = 1 + clamped / 100;
    deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(2));
    deck.isSync = false;
    const src = this.sources[deckId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.02);
    }
    this.syncLockedFollowers(deckId);
    if (this.state.activeFx === 'echo') {
      this.applyFxAudioParams(false);
    }
    this.notify();
  }

  public nudgePitch(deckId: DeckId, deltaPct: number): void {
    this.setPitch(deckId, this.state.decks[deckId].pitchOffsetPercent + deltaPct);
  }

  public syncDeck(targetId: DeckId): void {
    const masterId: DeckId = targetId === 'A' ? 'B' : 'A';
    const master = this.state.decks[masterId];
    const target = this.state.decks[targetId];
    if (!master.hasTrack || !target.hasTrack || master.bpm <= 0 || target.originalBpm <= 0) {
      return;
    }
    const match = resolveMatchedTempo(master.bpm, target.originalBpm);
    target.rate = match.rate;
    target.bpm = Number((target.originalBpm * match.rate).toFixed(2));
    target.pitchOffsetPercent = Number(((match.rate - 1) * 100).toFixed(1));
    target.isSync = match.canBeatMatch;

    if (match.canBeatMatch && master.isPlaying && target.duration > 0) {
      const masterBeatSec = 60 / Math.max(60, master.bpm);
      const targetBeatSec = 60 / Math.max(60, target.bpm);
      const masterGridTime = master.currentTime - (master.beatGridOffsetSec || 0);
      const masterBeatPhase = (((masterGridTime / masterBeatSec) % 1) + 1) % 1;
      const targetGridTime = target.currentTime - (target.beatGridOffsetSec || 0);
      const targetBeatPhase = (((targetGridTime / targetBeatSec) % 1) + 1) % 1;

      // Shortest circular beat-phase error in [-0.5, +0.5] so we snap to nearest beat without jarring jumps
      let phaseErr = masterBeatPhase - targetBeatPhase;
      if (phaseErr > 0.5) phaseErr -= 1;
      if (phaseErr < -0.5) phaseErr += 1;

      if (Math.abs(phaseErr) > 0.015) {
        let nextTime =
          (((target.currentTime + phaseErr * targetBeatSec) % target.duration) + target.duration) %
          target.duration;
        if (target.loopBeats > 0) {
          const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(targetId);
          if (nextTime < loopStart || nextTime >= loopEnd) {
            nextTime = loopStart + (((nextTime - loopStart) % loopLen + loopLen) % loopLen);
          }
        }
        target.currentTime = nextTime;
        if (target.isPlaying) {
          this.respawnDeckSource(targetId);
        }
      }
    }

    const src = this.sources[targetId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(target.rate, this.ctx.currentTime, 0.018);
    }
    if (this.state.activeFx === 'echo') {
      this.applyFxAudioParams(false);
    }
    this.notify();
  }

  public alignDownbeatHere(deckId: DeckId): boolean {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return false;
    deck.beatGridOffsetSec = Number(deck.currentTime.toFixed(4));
    deck.beatPhase = 0;
    this.notify();
    return true;
  }

  public nudgeBeatGrid(deckId: DeckId, deltaMs: number): boolean {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack || deck.bpm <= 0) return false;
    const next = (deck.beatGridOffsetSec || 0) + deltaMs / 1000;
    deck.beatGridOffsetSec = Math.max(0, Math.min(deck.duration, Number(next.toFixed(4))));
    const beatSec = 60 / Math.max(60, deck.bpm);
    const gridTime = deck.currentTime - deck.beatGridOffsetSec;
    deck.beatPhase = (((gridTime / beatSec) % 1) + 1) % 1;
    this.notify();
    return true;
  }

  /**
   * High-precision Tap Tempo ("Lupa Tep"): 2–4 taps lock BPM, playbackRate, active loop duration, and Echo delay.
   */
  public tapTempo(deckId: DeckId): number | null {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return null;
    const now = performance.now();
    const taps = this.tapTimestamps[deckId];
    if (taps.length > 0 && now - taps[taps.length - 1] > 1800) {
      taps.length = 0;
    }
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length < 2) return null;

    let sumMs = 0;
    for (let i = 1; i < taps.length; i++) {
      sumMs += taps[i] - taps[i - 1];
    }
    const avgMs = sumMs / (taps.length - 1);
    const tappedBpm = Math.max(68, Math.min(185, 60000 / avgMs));
    const baseBpm = deck.originalBpm || tappedBpm;
    const rate = Math.max(0.75, Math.min(1.28, tappedBpm / baseBpm));
    deck.rate = rate;
    deck.bpm = Number((baseBpm * rate).toFixed(1));
    deck.pitchOffsetPercent = Number(((rate - 1) * 100).toFixed(1));
    deck.isSync = false;

    const src = this.sources[deckId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(rate, this.ctx.currentTime, 0.022);
    }
    this.syncLockedFollowers(deckId);
    if (this.state.activeFx === 'echo') {
      this.applyFxAudioParams(false);
    }
    this.notify();
    return deck.bpm;
  }

  // MARK: - Pioneer CDJ Dual-Zone Direct-Drive Jog Physics
  private triggerCueGrain(deckId: DeckId): void {
    const nowMs = performance.now();
    if (nowMs - this.lastCueGrainMs[deckId] < 38) return;
    this.lastCueGrainMs[deckId] = nowMs;

    const ctx = this.ctx;
    const buf = this.buffers[deckId];
    const graph = this.graphs[deckId];
    const deck = this.state.decks[deckId];
    if (!ctx || !buf || !graph || ctx.state !== 'running') return;

    const grain = ctx.createBufferSource();
    grain.buffer = buf;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.4, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
    grain.connect(g).connect(graph.input);
    const safeDur = Math.max(0.01, buf.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    grain.onended = () => {
      try {
        grain.disconnect();
        g.disconnect();
      } catch {
        // ignore
      }
    };
    grain.start(t, offset, 0.038);
  }

  public beginJogTouch(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    this.jogRimBendRatio[deckId] = 0;
    this.jogRimLastMs[deckId] = 0;
    this.jogAngularVel[deckId] *= 0.22;
    deck.jogSlipFriction = 1.0;
    const src = this.sources[deckId];
    if (this.ctx && src && deck.isPlaying) {
      src.playbackRate.setTargetAtTime(0.08, this.ctx.currentTime, 0.024);
    }
  }

  public rotateJog(deckId: DeckId, deltaAngleDeg: number, dtSec = 0.016): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const instVel = Math.max(-1650, Math.min(1650, deltaAngleDeg / safeDt));
    const alpha = 1 - Math.exp(-safeDt * 30);
    this.jogAngularVel[deckId] += (instVel - this.jogAngularVel[deckId]) * alpha;
    const smoothDelta = deltaAngleDeg * 0.85 + this.jogAngularVel[deckId] * safeDt * 0.15;

    deck.jogAngle = (deck.jogAngle + smoothDelta + 36000) % 360;
    deck.jogVelocityDegSec = this.jogAngularVel[deckId];
    deck.jogSlipFriction = Math.min(1, 0.45 + Math.abs(this.jogAngularVel[deckId]) / 900);

    if (this.ctx && deck.isPlaying) {
      const src = this.sources[deckId];
      if (src) {
        const nominal = Math.max(120, (deck.bpm / 60) * 360 * 0.55);
        const ratio = this.jogAngularVel[deckId] / nominal;
        const targetRate = Math.max(0.06, Math.min(2.6, deck.rate * Math.abs(ratio) + 0.04));
        src.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.012);
      }
    } else {
      const scrubSec = (smoothDelta / 360) * 0.46;
      const safeDur = Math.max(0.01, deck.duration);
      deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
      this.triggerCueGrain(deckId);
    }
  }

  public releaseJog(deckId: DeckId): void {
    this.jogTouchActive[deckId] = false;
    const deck = this.state.decks[deckId];
    const src = this.sources[deckId];
    if (deck.slipMode && deck.isPlaying) {
      const safeDur = Math.max(1, deck.duration);
      deck.currentTime = ((deck.slipAnchorTime % safeDur) + safeDur) % safeDur;
      this.respawnDeckSource(deckId);
      this.notify();
      return;
    }
    if (this.ctx && src && deck.isPlaying) {
      const recoveryTau = Math.abs(this.jogAngularVel[deckId]) > 420 ? 0.14 : 0.065;
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, recoveryTau);
    }
  }

  public nudgeJogRim(deckId: DeckId, deltaAngleDeg: number, dtSec = 0.016): void {
    if (!Number.isFinite(deltaAngleDeg) || !Number.isFinite(dtSec)) return;
    const deck = this.state.decks[deckId];
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const angularVel = Math.max(-720, Math.min(720, deltaAngleDeg / safeDt));
    const bendRatio = Math.max(-0.085, Math.min(0.085, angularVel / 3400));

    deck.jogAngle = (deck.jogAngle + deltaAngleDeg * 0.45 + 36000) % 360;
    deck.jogVelocityDegSec = angularVel;

    if (this.ctx && deck.isPlaying) {
      this.jogRimBendRatio[deckId] = bendRatio;
      this.jogRimLastMs[deckId] = performance.now();
      const src = this.sources[deckId];
      if (src) {
        const targetRate = Math.max(0.5, Math.min(1.5, deck.rate * (1 + bendRatio)));
        src.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.018);
      }
    } else {
      this.jogRimBendRatio[deckId] = 0;
      this.jogRimLastMs[deckId] = 0;
      const scrubSec = (deltaAngleDeg / 360) * 0.28;
      const safeDur = Math.max(0.01, deck.duration);
      deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
    }
  }

  public endJogRimNudge(deckId: DeckId): void {
    this.jogRimBendRatio[deckId] = 0;
    this.jogRimLastMs[deckId] = 0;
    const deck = this.state.decks[deckId];
    const src = this.sources[deckId];
    if (this.ctx && src && deck.isPlaying) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.055);
    }
  }

  // MARK: - Mixer, 3-Band Isolator EQ, Color Filter & XY Performance FX
  public setCrossfader(value01: number, isUserManual = true): void {
    if (isUserManual && this.state.mixAuto.active) {
      this.manualTakeover();
    }
    this.state.crossfader = Math.max(0, Math.min(1, value01));
    this.applyCrossfaderGains();
    this.notify();
  }

  public setCrossfaderCurve(curve: CrossfaderCurve): void {
    this.state.crossfaderCurve = curve;
    try {
      window.localStorage.setItem(XFADER_CURVE_STORAGE_KEY, curve);
    } catch {
      // ignore storage restriction
    }
    this.applyCrossfaderGains();
    this.notify();
  }

  private applyCrossfaderGains(): void {
    if (!this.ctx || !this.graphs.A || !this.graphs.B) return;
    const t = this.ctx.currentTime;
    const { deckAGain, deckBGain } = crossfaderGains(
      this.state.crossfader,
      this.state.crossfaderCurve
    );
    this.graphs.A.crossfadeGain.gain.setTargetAtTime(deckAGain, t, 0.012);
    this.graphs.B.crossfadeGain.gain.setTargetAtTime(deckBGain, t, 0.012);
  }

  public setDeckVolume(deckId: DeckId, vol: number): void {
    const clamped = Math.max(0, Math.min(1.15, vol));
    this.state.decks[deckId].volume = clamped;
    const graph = this.graphs[deckId];
    if (graph && this.ctx) {
      graph.channelFader.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.014);
    }
    this.notify();
  }

  public setDeckGainDb(deckId: DeckId, db: number, silent = false): void {
    const clamped = Math.max(-12, Math.min(12, Number(db.toFixed(1))));
    this.state.decks[deckId].gainDb = clamped;
    const graph = this.graphs[deckId];
    if (graph && this.ctx) {
      graph.trimGain.gain.setTargetAtTime(
        Math.pow(10, clamped / 20),
        this.ctx.currentTime,
        0.015
      );
    }
    if (!silent) this.notify();
  }

  public setDeckEQ(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    gainDb: number,
    silent = false
  ): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-12, Math.min(12, Number(gainDb.toFixed(1))));
    const prev = band === 'low' ? deck.eqLow : band === 'mid' ? deck.eqMid : deck.eqHigh;
    if (prev === clamped && silent) return;
    if (band === 'low') deck.eqLow = clamped;
    else if (band === 'mid') deck.eqMid = clamped;
    else deck.eqHigh = clamped;
    this.applyDeckEQNode(deckId, band);
    if (!silent) this.notify();
  }

  public toggleDeckEQKill(deckId: DeckId, band: 'low' | 'mid' | 'high'): void {
    const deck = this.state.decks[deckId];
    if (band === 'low') deck.killLow = !deck.killLow;
    else if (band === 'mid') deck.killMid = !deck.killMid;
    else deck.killHigh = !deck.killHigh;
    this.applyDeckEQNode(deckId, band);
    this.notify();
  }

  private mapDjIsolatorDb(knobDb: number, killed: boolean): number {
    if (killed) return -42;
    // Pioneer DJM-style asymmetrical isolator curve:
    // Cutting below 0 dB plunges smoothly down to -30 dB for clean club bass/mid swaps,
    // while boosting caps at warm +9 dB to preserve master headroom.
    if (knobDb < 0) {
      const t = Math.min(1, Math.abs(knobDb) / 12);
      return -(t * 12 + t * t * 18);
    }
    return knobDb * 0.75;
  }

  private applyDeckEQNode(deckId: DeckId, band: 'low' | 'mid' | 'high'): void {
    const graph = this.graphs[deckId];
    if (!graph || !this.ctx) return;
    const deck = this.state.decks[deckId];
    const t = this.ctx.currentTime;
    if (band === 'low') {
      graph.eqLow.gain.setTargetAtTime(this.mapDjIsolatorDb(deck.eqLow, deck.killLow), t, 0.012);
    } else if (band === 'mid') {
      graph.eqMid.gain.setTargetAtTime(this.mapDjIsolatorDb(deck.eqMid, deck.killMid), t, 0.012);
    } else {
      graph.eqHigh.gain.setTargetAtTime(this.mapDjIsolatorDb(deck.eqHigh, deck.killHigh), t, 0.012);
    }
  }

  public setDeckFilter(deckId: DeckId, pos01: number, silent = false): void {
    const clamped = Math.max(0, Math.min(1, pos01));
    if (Math.abs(this.state.decks[deckId].filter - clamped) < 0.0005 && silent) return;
    this.state.decks[deckId].filter = clamped;
    const graph = this.graphs[deckId];
    if (graph && this.ctx) {
      const fState = calculateDJFilterState(clamped);
      graph.djFilter.type = fState.mode === 'highpass' ? 'highpass' : 'lowpass';
      graph.djFilter.frequency.setTargetAtTime(fState.frequency, this.ctx.currentTime, 0.018);
      graph.djFilter.Q.setTargetAtTime(fState.resonanceQ, this.ctx.currentTime, 0.018);
    }
    if (!silent) this.notify();
  }

  public swapBass(): DeckId {
    const next: DeckId = this.activeBassDeck === 'A' ? 'B' : 'A';
    const prev: DeckId = next === 'A' ? 'B' : 'A';
    this.activeBassDeck = next;
    this.state.decks[next].killLow = false;
    this.state.decks[prev].killLow = true;
    this.applyDeckEQNode(next, 'low');
    this.applyDeckEQNode(prev, 'low');
    this.notify();
    return next;
  }

  public setFxCategory(category: FxCategory): void {
    this.state.fx.category = category;
    this.notify();
  }

  public triggerFx(fx: ActiveFxName): void {
    const next: ActiveFxName = this.state.activeFx === fx ? null : fx;
    this.setFxMomentary(next);
  }

  public setFxMomentary(fx: ActiveFxName): void {
    this.state.activeFx = fx;
    this.state.fx.active = fx;
    this.applyFxAudioParams(fx === 'riser');
    this.notify();
  }

  public setFxXy(x01: number, y01: number): void {
    const x = Math.max(0, Math.min(1, x01));
    const y = Math.max(0, Math.min(1, y01));
    this.state.fx.intensity = x;
    this.state.fx.modY = y;
    this.state.fx.xyActive = true;
    if (!this.state.activeFx) {
      const defaultForCat: ActiveFxName =
        this.state.fx.category === 'BUILD'
          ? 'riser'
          : this.state.fx.category === 'MOTION'
            ? 'phaser'
            : 'echo';
      this.state.activeFx = defaultForCat;
      this.state.fx.active = defaultForCat;
    }
    this.applyFxAudioParams(false);
  }

  public releaseFxXy(): void {
    this.state.fx.xyActive = false;
    this.notify();
  }

  private getActiveLeadBpm(): number {
    const a = this.state.decks.A;
    const b = this.state.decks.B;
    let rawBpm = 124;
    if (a.isPlaying && b.isPlaying) {
      rawBpm = this.state.crossfader <= 0.5 ? a.bpm : b.bpm;
    } else if (a.isPlaying) {
      rawBpm = a.bpm;
    } else if (b.isPlaying) {
      rawBpm = b.bpm;
    } else if (a.hasTrack && b.hasTrack) {
      rawBpm = this.state.crossfader <= 0.5 ? a.bpm : b.bpm;
    } else if (a.hasTrack) {
      rawBpm = a.bpm;
    } else if (b.hasTrack) {
      rawBpm = b.bpm;
    }
    return Math.max(60, Number.isFinite(rawBpm) && rawBpm > 0 ? rawBpm : 124);
  }

  public getMasterMixBpm(): number {
    return this.getActiveLeadBpm();
  }

  private applyFxAudioParams(fireRiserPulse: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const fx = this.state.activeFx;
    const intensity = Math.max(0.15, this.state.fx.intensity);
    const modY = this.state.fx.modY;
    const bpm = this.getActiveLeadBpm();

    if (this.echoDelay && this.echoFeedback) {
      const div = modY > 0.66 ? '1/8' : modY > 0.33 ? '3/16' : '1/4';
      const delaySec = calculateDelaySeconds(bpm, div);
      this.echoDelay.delayTime.setTargetAtTime(delaySec, t, 0.025);
      this.echoStereoDelay?.delayTime.setTargetAtTime(
        Math.min(0.032, Math.max(0.01, delaySec * 0.06)),
        t,
        0.025
      );
      this.echoFeedback.gain.setTargetAtTime(0.28 + intensity * 0.48, t, 0.025);
    }
    if (this.flangerLfo) {
      this.flangerLfo.frequency.setTargetAtTime(0.18 + modY * 2.4, t, 0.03);
    }
    if (this.flangerFeedback) {
      this.flangerFeedback.gain.setTargetAtTime(0.24 + intensity * 0.44, t, 0.03);
    }
    if (this.crushTone) {
      const toneHz = Math.round(1600 * Math.pow(7.2, modY));
      this.crushTone.frequency.setTargetAtTime(toneHz, t, 0.025);
    }
    if (this.phaserLfo && this.phaserFilters.length > 0) {
      this.phaserLfo.frequency.setTargetAtTime(0.25 + modY * 2.8, t, 0.03);
      const qTarget = 2.2 + intensity * 6.0;
      for (let i = 0; i < this.phaserFilters.length; i++) {
        this.phaserFilters[i].Q.setTargetAtTime(qTarget, t, 0.03);
      }
    }

    this.echoSend?.gain.setTargetAtTime(fx === 'echo' ? 0.25 + intensity * 0.55 : 0, t, 0.025);
    this.flangerWet?.gain.setTargetAtTime(fx === 'flanger' ? 0.28 + intensity * 0.52 : 0, t, 0.025);
    this.phaserWet?.gain.setTargetAtTime(fx === 'phaser' ? 0.32 + intensity * 0.56 : 0, t, 0.025);
    this.crushWet?.gain.setTargetAtTime(fx === 'crush' ? 0.22 + intensity * 0.42 : 0, t, 0.025);
    this.reverbWet?.gain.setTargetAtTime(fx === 'riser' ? 0.2 + intensity * 0.45 : 0, t, 0.03);

    if (fx !== 'gate' && this.gateGain) {
      this.gateGain.gain.setTargetAtTime(1.0, t, 0.02);
    }
    if (fireRiserPulse && fx === 'riser') {
      this.playRiserSweep(intensity);
    }
  }

  private playRiserSweep(intensity = 0.65): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterMixBus) return;
    const now = ctx.currentTime;
    const dur = 1.45;
    const bufferSize = Math.floor(ctx.sampleRate * dur);
    const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.38;
    }
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.Q.value = 3.2;
    flt.frequency.setValueAtTime(280, now);
    flt.frequency.exponentialRampToValueAtTime(4800 + intensity * 3800, now + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.16 + intensity * 0.2, now + dur * 0.85);
    env.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(flt).connect(env).connect(this.masterMixBus);
    src.onended = () => {
      try {
        src.disconnect();
        flt.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  // MARK: - Phrase-Aligned MixAuto & Safe Manual Takeover
  public setMixAutoStyle(style: MixAutoStyle): void {
    this.state.mixAuto.style = style;
    this.notify();
  }

  public setMixAutoBars(bars: 4 | 8 | 16): void {
    this.state.mixAuto.transitionBars = bars;
    this.state.mixAuto.phraseAlignBars = bars === 16 ? 32 : 16;
    if (!this.state.mixAuto.active) {
      this.state.mixAuto.barsRemaining = bars;
    }
    this.notify();
  }

  public toggleMixAuto(): boolean {
    if (this.state.mixAuto.active) {
      this.manualTakeover();
      return true;
    }
    if (!this.buffers.A || !this.buffers.B) {
      return false;
    }
    void this.startMixAuto();
    return true;
  }

  public async startMixAuto(): Promise<boolean> {
    await this.initAudio();
    if (!this.buffers.A || !this.buffers.B) return false;
    const ma = this.state.mixAuto;
    // Choose whichever deck is currently playing/audible as sourceDeck
    const dA = this.state.decks.A;
    const dB = this.state.decks.B;
    if (dA.isPlaying && !dB.isPlaying) {
      ma.sourceDeck = 'A';
    } else if (dB.isPlaying && !dA.isPlaying) {
      ma.sourceDeck = 'B';
    } else {
      ma.sourceDeck = this.state.crossfader <= 0.5 ? 'A' : 'B';
    }
    ma.targetDeck = ma.sourceDeck === 'A' ? 'B' : 'A';
    ma.active = true;
    ma.progress = 0;
    ma.barsRemaining = ma.transitionBars;
    ma.statusText = `Blending ${ma.sourceDeck} → ${ma.targetDeck}`;
    this.autoOutroLoopDeck = null;
    this.liveMixMidDuck = 0;
    this.mixPhaseTrimRatio = 0;

    this.resetDeckTransitionDsp(ma.sourceDeck);
    this.resetDeckTransitionDsp(ma.targetDeck);

    // Anchor crossfader cleanly to outgoing deck BEFORE starting incoming deck (prevents abrupt volume slam!)
    this.state.crossfader = ma.sourceDeck === 'A' ? 0 : 1;
    this.applyCrossfaderGains();

    const srcDeck = this.state.decks[ma.sourceDeck];
    const tgtDeck = this.state.decks[ma.targetDeck];

    // Calculate 4-band + Vocal/Sub-aware blend weights (Vocal Pocket & Constant-Power Sub Swap)
    const pSrc = srcDeck.bandProfile;
    const pTgt = tgtDeck.bandProfile;
    const bassClash = Math.max(Math.min(pSrc.low, pTgt.low), Math.min(srcDeck.subEnergy, tgtDeck.subEnergy));
    const vocalClash = Math.max(Math.min(pSrc.mid, pTgt.mid), Math.min(srcDeck.vocalPresence, tgtDeck.vocalPresence));
    const highClash = Math.min(pSrc.high, pTgt.high);
    const harm = this.state.spectralCompare.harmonyScore;
    const harmMidExtra = harm < 60 ? 1.8 : harm >= 86 ? -0.5 : 0;
    const harmHighExtra = harm < 60 ? 1.1 : 0;
    const subBalanceShift = (tgtDeck.subEnergy - srcDeck.subEnergy) * 0.06;
    this.mixSpectralPlan = {
      bassDepth: Number((10.4 + bassClash * 1.6).toFixed(1)),
      midPocket: Number(Math.max(1.8, Math.min(5.6, 2.4 + vocalClash * 3.1 + harmMidExtra)).toFixed(1)),
      highTaper: Number(Math.max(1.2, 1.6 + highClash * 2.8 + harmHighExtra).toFixed(1)),
      bassCenter: Number(Math.max(0.39, Math.min(0.51, 0.44 + subBalanceShift)).toFixed(3)),
      vocalHold: Number(Math.max(0.30, Math.min(0.52, 0.34 + vocalClash * 0.16)).toFixed(3)),
    };

    if (!srcDeck.isPlaying) {
      await this.playDeck(ma.sourceDeck);
    }

    // Protect outgoing deck from running dry mid-blend by locking a clean 4-beat outro loop if needed
    const blendSec = (60 / Math.max(60, srcDeck.bpm || 124)) * 4 * (ma.transitionBars || 8);
    const remainingSrc = Math.max(0, srcDeck.duration - srcDeck.currentTime);
    if (srcDeck.loopBeats === 0 && srcDeck.duration > 18 && remainingSrc < blendSec + 2.5) {
      this.toggleLoop(ma.sourceDeck, 4);
      this.autoOutroLoopDeck = ma.sourceDeck;
    }

    // Octave-aware tempo matching (zero chipmunk distortion on incompatible genres!)
    this.mixStartBpm = srcDeck.bpm || 124;
    const match = resolveMatchedTempo(this.mixStartBpm, tgtDeck.originalBpm || this.mixStartBpm);
    this.mixCanBeatMatch = match.canBeatMatch;
    this.mixTargetBpm = match.canBeatMatch
      ? match.effectiveTargetBpm
      : tgtDeck.originalBpm || this.mixStartBpm;

    // Position incoming deck cleanly at Mix-In only if not manually cued elsewhere
    const tgtWasAutoPosition =
      !tgtDeck.isPlaying && (tgtDeck.currentTime < 0.5 || tgtDeck.currentTime > tgtDeck.duration - 16);
    if (tgtWasAutoPosition) {
      tgtDeck.currentTime = tgtDeck.mixInSec || tgtDeck.beatGridOffsetSec || tgtDeck.cueTime || 0;
    }

    // Pre-shape incoming deck BEFORE unmuting so it glides in with zero bass clash!
    if (ma.style === 'STEM') {
      this.setDeckStemGain(ma.targetDeck, 'bass', 0, true);
      this.setDeckStemGain(ma.targetDeck, 'drums', 0, true);
      this.setDeckStemGain(ma.targetDeck, 'vocals', 0, true);
      this.setDeckStemGain(ma.targetDeck, 'music', 0, true);
    } else if (ma.style === 'FILTER_SWEEP') {
      this.setDeckFilter(ma.targetDeck, 0.22, true);
      this.setDeckEQ(ma.targetDeck, 'low', -12, true);
    } else {
      this.setDeckEQ(ma.targetDeck, 'low', -12, true);
      this.setDeckEQ(ma.targetDeck, 'mid', -2.5, true);
      this.setDeckFilter(ma.targetDeck, 0.54, true);
    }

    // Sync tempo & lock incoming 4-beat bar phase around current cue/mix-in without wiping manual cues
    if (this.mixCanBeatMatch) {
      this.syncDeck(ma.targetDeck);
      const srcBeatSec = 60 / Math.max(60, srcDeck.bpm || 124);
      const tgtBeatSec = 60 / Math.max(60, tgtDeck.bpm || 124);
      const srcBarPhase =
        ((((srcDeck.currentTime - (srcDeck.beatGridOffsetSec || 0)) / srcBeatSec) % 4) + 4) % 4;
      const tgtAnchor = tgtWasAutoPosition
        ? tgtDeck.mixInSec || tgtDeck.beatGridOffsetSec || 0
        : tgtDeck.currentTime;
      const tgtBarPhase =
        ((((tgtAnchor - (tgtDeck.beatGridOffsetSec || 0)) / tgtBeatSec) % 4) + 4) % 4;
      let deltaBeats = srcBarPhase - tgtBarPhase;
      if (deltaBeats > 2) deltaBeats -= 4;
      if (deltaBeats < -2) deltaBeats += 4;
      const aligned = Math.max(0, Math.min(Math.max(0, tgtDeck.duration - 8), tgtAnchor + deltaBeats * tgtBeatSec));
      tgtDeck.currentTime = aligned;
      tgtDeck.slipAnchorTime = aligned;
    } else {
      tgtDeck.rate = 1.0;
      tgtDeck.bpm = tgtDeck.originalBpm || 124;
      tgtDeck.pitchOffsetPercent = 0;
      tgtDeck.isSync = false;
    }

    // Tune dub echo delay to exact tempo of outgoing deck for clean exit wash
    if (this.echoDelay && this.ctx) {
      this.echoDelay.delayTime.setTargetAtTime(
        calculateDelaySeconds(srcDeck.bpm || 124, '3/16'),
        this.ctx.currentTime,
        0.02
      );
    }

    if (!tgtDeck.isPlaying) {
      await this.playDeck(ma.targetDeck);
    }
    this.notify();
    return true;
  }

  public manualTakeover(): void {
    const ma = this.state.mixAuto;
    const wasActive = ma.active;
    ma.active = false;
    this.mixPhaseTrimRatio = 0;
    if (this.autoOutroLoopDeck) {
      this.state.decks[this.autoOutroLoopDeck].loopBeats = 0;
      this.syncSourceLoopBounds(this.autoOutroLoopDeck);
      this.autoOutroLoopDeck = null;
    }
    if (wasActive) {
      this.resetDeckTransitionDsp('A');
      this.resetDeckTransitionDsp('B');
      if (this.state.activeFx === 'echo') {
        this.setFxMomentary(null);
      }
    }
    ma.statusText = 'Manual control active';
    this.notify();
  }

  // MARK: - Autonomous Multi-Track Live Auto-Set Queue (10+ Tracks Endless Seamless Live Mixing)
  public async startAutoSetFromFiles(files: File[]): Promise<number> {
    if (!files || files.length === 0) return 0;
    await this.initAudio();
    this.autoSetPreloadSeq++;
    const curateSeq = ++this.autoSetCurateSeq;

    const entries = files.map((file, idx) => ({
      id: `q_${Date.now()}_${idx}`,
      file,
      name: file.name.replace(/\.[^/.]+$/, ''),
      origIndex: idx,
      bpm: undefined as number | undefined,
      energy: undefined as number | undefined,
      camelotKey: undefined as string | undefined,
    }));

    this.liveQueueFiles = entries;
    this.liveQueueCursor = 0;
    this.liveQueueDeckIndex = { A: -1, B: -1 };
    this.state.autoSet.active = true;
    this.state.autoSet.totalCount = entries.length;
    this.state.autoSet.currentIndex = 1;
    this.state.autoSet.countdownSec = 0;
    this.state.autoSet.isPreloading = true;
    this.syncAutoSetSnapshot();
    this.notify();

    // Load Track 1 onto Deck A and start playing immediately
    const okA = await this.loadCustomTrack('A', entries[0].file);
    if (!okA) {
      this.state.autoSet.active = false;
      this.state.autoSet.isPreloading = false;
      this.notify();
      return 0;
    }
    entries[0].bpm = this.state.decks.A.originalBpm;
    entries[0].energy = this.state.decks.A.bandProfile.full;
    entries[0].camelotKey = this.state.decks.A.camelotKey;
    this.liveQueueDeckIndex.A = 0;
    this.liveQueueCursor = 1;
    this.state.crossfader = 0;
    this.applyCrossfaderGains();
    this.resetDeckTransitionDsp('A');
    await this.playDeck('A');

    // Silently preload Track 2 onto Deck B in the background
    if (entries.length > 1) {
      const okB = await this.loadCustomTrack('B', entries[1].file);
      if (okB) {
        entries[1].bpm = this.state.decks.B.originalBpm;
        entries[1].energy = this.state.decks.B.bandProfile.full;
        entries[1].camelotKey = this.state.decks.B.camelotKey;
        this.liveQueueDeckIndex.B = 1;
        this.liveQueueCursor = 2;
        this.state.decks.B.currentTime = this.state.decks.B.mixInSec || this.state.decks.B.cueTime || 0;
      }
    }

    this.state.autoSet.isPreloading = false;
    this.syncAutoSetSnapshot();
    this.notify();

    // Gently curate remaining unplayed tracks (BPM, Camelot Key & energy progression) without blocking live audio/UI
    if (entries.length > 2) {
      void this.curateRemainingQueueInBackground(curateSeq);
    }

    return entries.length;
  }

  public addFilesToAutoSet(files: File[]): number {
    if (!files || files.length === 0) return 0;
    if (!this.state.autoSet.active && this.liveQueueFiles.length === 0) {
      void this.startAutoSetFromFiles(files);
      return files.length;
    }
    const base = this.liveQueueFiles.length;
    for (let i = 0; i < files.length; i++) {
      this.liveQueueFiles.push({
        id: `q_${Date.now()}_${base + i}`,
        file: files[i],
        name: files[i].name.replace(/\.[^/.]+$/, ''),
        origIndex: base + i,
      });
    }
    this.state.autoSet.totalCount = this.liveQueueFiles.length;
    this.syncAutoSetSnapshot();
    this.notify();

    if (this.state.autoSet.active && this.liveQueueFiles.length > this.liveQueueCursor) {
      const curateSeq = ++this.autoSetCurateSeq;
      void this.curateRemainingQueueInBackground(curateSeq);
    }
    return files.length;
  }

  public toggleAutoSetOrderMode(): 'SMART' | 'ORDER' {
    this.state.autoSet.orderMode =
      this.state.autoSet.orderMode === 'SMART' ? 'ORDER' : 'SMART';
    this.applyQueueOrdering();
    this.syncAutoSetSnapshot();
    this.notify();
    return this.state.autoSet.orderMode;
  }

  public async skipNextInAutoSet(): Promise<boolean> {
    if (!this.state.autoSet.active || this.liveQueueFiles.length < 2) return false;
    if (this.state.mixAuto.active) return false; // Never replace a deck mid-crossfade

    const activeDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    const activeIdx = this.liveQueueDeckIndex[activeDeck];

    if (this.liveQueueCursor >= this.liveQueueFiles.length) {
      this.liveQueueCursor = 0;
    }
    // Avoid picking the track already live on activeDeck
    if (this.liveQueueCursor === activeIdx && this.liveQueueFiles.length > 1) {
      this.liveQueueCursor = (this.liveQueueCursor + 1) % this.liveQueueFiles.length;
    }

    await this.preloadNextTrackOntoIdleDeck(standbyDeck);
    return true;
  }

  public async promoteAutoSetItem(itemId: string): Promise<boolean> {
    if (!this.state.autoSet.active || this.state.mixAuto.active) return false;
    const idx = this.liveQueueFiles.findIndex((e) => e.id === itemId);
    if (idx < 0) return false;

    const activeDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    if (idx === this.liveQueueDeckIndex[activeDeck]) return false;
    if (idx === this.liveQueueDeckIndex[standbyDeck]) return true;

    const [entry] = this.liveQueueFiles.splice(idx, 1);
    if (idx < this.liveQueueDeckIndex.A) this.liveQueueDeckIndex.A--;
    if (idx < this.liveQueueDeckIndex.B) this.liveQueueDeckIndex.B--;
    if (idx < this.liveQueueCursor) this.liveQueueCursor--;

    const oldStandbyIdx = this.liveQueueDeckIndex[standbyDeck];
    const insertAt =
      oldStandbyIdx >= 0
        ? Math.max(0, Math.min(this.liveQueueFiles.length, oldStandbyIdx))
        : Math.max(0, Math.min(this.liveQueueFiles.length, this.liveQueueCursor));

    this.liveQueueFiles.splice(insertAt, 0, entry);
    if (insertAt <= this.liveQueueDeckIndex.A) this.liveQueueDeckIndex.A++;
    if (insertAt <= this.liveQueueDeckIndex.B) this.liveQueueDeckIndex.B++;
    this.liveQueueCursor = insertAt;

    await this.preloadNextTrackOntoIdleDeck(standbyDeck);
    return true;
  }

  public removeAutoSetItem(itemId: string): boolean {
    if (!this.state.autoSet.active) return false;
    const idx = this.liveQueueFiles.findIndex((e) => e.id === itemId);
    if (idx < 0) return false;
    if (idx === this.liveQueueDeckIndex.A || idx === this.liveQueueDeckIndex.B) {
      return false;
    }

    this.liveQueueFiles.splice(idx, 1);
    if (idx < this.liveQueueDeckIndex.A) this.liveQueueDeckIndex.A--;
    if (idx < this.liveQueueDeckIndex.B) this.liveQueueDeckIndex.B--;
    if (idx < this.liveQueueCursor) this.liveQueueCursor--;
    this.liveQueueCursor = Math.max(0, Math.min(this.liveQueueFiles.length, this.liveQueueCursor));

    this.syncAutoSetSnapshot();
    this.notify();
    return true;
  }

  private applyQueueOrdering(): void {
    const start = Math.max(0, this.liveQueueCursor);
    if (start >= this.liveQueueFiles.length - 1) return;

    const head = this.liveQueueFiles.slice(0, start);
    const tail = this.liveQueueFiles.slice(start);

    if (this.state.autoSet.orderMode === 'ORDER') {
      tail.sort((a, b) => a.origIndex - b.origIndex);
      this.liveQueueFiles = [...head, ...tail];
      return;
    }

    // SMART mode: nearest-BPM (x0.5/x1/x2) + Camelot harmonic distance + gradual energy flow
    const activeDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    let anchorBpm =
      this.state.decks[standbyDeck].originalBpm ||
      this.state.decks[activeDeck].originalBpm ||
      124;
    let anchorEnergy =
      this.state.decks[standbyDeck].bandProfile.full ||
      this.state.decks[activeDeck].bandProfile.full ||
      0.55;
    let anchorKey =
      (this.state.decks[standbyDeck].camelotKey && this.state.decks[standbyDeck].camelotKey !== '--'
        ? this.state.decks[standbyDeck].camelotKey
        : this.state.decks[activeDeck].camelotKey) || '8A';

    const remaining = [...tail];
    const ordered: typeof tail = [];

    while (remaining.length > 0) {
      let bestIdx = 0;
      let bestCost = Number.POSITIVE_INFINITY;
      for (let i = 0; i < remaining.length; i++) {
        const item = remaining[i];
        const bpm = item.bpm ?? anchorBpm;
        const energy = item.energy ?? anchorEnergy;
        const bpmDiff = Math.abs(bpm - anchorBpm);
        const halfDoubleDiff = Math.min(
          bpmDiff,
          Math.abs(bpm * 2 - anchorBpm),
          Math.abs(bpm * 0.5 - anchorBpm)
        );
        const energyDiff = Math.abs(energy - anchorEnergy);

        let harmonicCost = 3;
        if (item.camelotKey && anchorKey && anchorKey !== '--') {
          const dist = getCamelotStepDistance(anchorKey, item.camelotKey);
          harmonicCost = dist === 0 ? 0 : dist === 1 ? 2.2 : dist === 2 ? 5.5 : 10 + dist * 2.2;
        }

        const cost =
          halfDoubleDiff * 1.4 +
          energyDiff * 12 +
          harmonicCost +
          (item.bpm === undefined ? 6 : 0);
        if (cost < bestCost) {
          bestCost = cost;
          bestIdx = i;
        }
      }
      const chosen = remaining.splice(bestIdx, 1)[0];
      ordered.push(chosen);
      if (chosen.bpm !== undefined) anchorBpm = chosen.bpm;
      if (chosen.energy !== undefined) anchorEnergy = chosen.energy;
      if (chosen.camelotKey) anchorKey = chosen.camelotKey;
    }

    this.liveQueueFiles = [...head, ...ordered];
  }

  private fileCacheKey(file: File): string {
    return `${file.name}:${file.size}:${file.lastModified}`;
  }

  private analyzeAndCacheTrack(file: File, decoded: AudioBuffer) {
    const key = this.fileCacheKey(file);
    const cached = this.trackAnalysisCache.get(key);
    if (cached) {
      // Refresh LRU position
      this.trackAnalysisCache.delete(key);
      this.trackAnalysisCache.set(key, cached);
      return cached;
    }

    const analysis = analyzeAudioBufferBpm(decoded);
    const autoMixAnalysis = analyzeAutoMixBuffer(decoded);
    const keyInfo = detectAudioBufferKey(decoded);
    const spectral = extractSpectralWaveform(decoded, 960);
    const loudness = analyzeLoudnessAndPresence(decoded);

    const resolvedBpm =
      analysis.confidence >= 0.3 || !autoMixAnalysis.bpm
        ? analysis.bpm || autoMixAnalysis.bpm || 124
        : autoMixAnalysis.bpm;
    const rawDownbeat =
      analysis.confidence >= 0.35 && analysis.firstBeat > 0
        ? analysis.firstBeat
        : autoMixAnalysis.firstBeat || 0;

    const result = {
      resolvedBpm,
      firstDownbeat: Number(rawDownbeat.toFixed(2)),
      fadeOutStart: autoMixAnalysis.fadeOutStart,
      musicalKey: keyInfo.musicalKey,
      camelotKey: keyInfo.camelotKey,
      spectral,
      integratedLufs: loudness.integratedLufs,
      truePeakDbtp: loudness.truePeakDbtp,
      vocalPresence: loudness.vocalPresence,
      subEnergy: loudness.subEnergy,
    };

    if (this.trackAnalysisCache.size >= 32) {
      const oldestKey = this.trackAnalysisCache.keys().next().value;
      if (oldestKey !== undefined) this.trackAnalysisCache.delete(oldestKey);
    }
    this.trackAnalysisCache.set(key, result);
    return result;
  }

  private async curateRemainingQueueInBackground(seq: number): Promise<void> {
    if (!this.ctx) return;
    // Snapshot IDs up-front so SMART re-sorting never skips or double-scans entries
    const targetIds = this.liveQueueFiles
      .slice(this.liveQueueCursor, Math.min(this.liveQueueFiles.length, this.liveQueueCursor + 18))
      .map((e) => e.id);

    for (const id of targetIds) {
      if (seq !== this.autoSetCurateSeq || !this.state.autoSet.active) return;
      const entry = this.liveQueueFiles.find((e) => e.id === id);
      if (!entry || (entry.bpm !== undefined && entry.camelotKey !== undefined)) continue;

      const cacheHit = this.trackAnalysisCache.get(this.fileCacheKey(entry.file));
      if (cacheHit) {
        entry.bpm = cacheHit.resolvedBpm;
        entry.energy = computeBandProfile(cacheHit.spectral).full;
        entry.camelotKey = cacheHit.camelotKey;
        if (this.state.autoSet.orderMode === 'SMART') {
          this.applyQueueOrdering();
        }
        this.syncAutoSetSnapshot();
        this.notify();
        continue;
      }

      // Yield cleanly between files so audio & 120 FPS rendering never hitch
      await new Promise<void>((r) => window.setTimeout(r, 48));
      if (seq !== this.autoSetCurateSeq || !this.state.autoSet.active || !this.ctx) return;

      try {
        const arr = await entry.file.arrayBuffer();
        if (seq !== this.autoSetCurateSeq || !this.state.autoSet.active || !this.ctx) return;
        const decoded = await this.decodeAudioResilient(this.ctx, arr, 'B');
        if (seq !== this.autoSetCurateSeq || !this.state.autoSet.active) return;

        const analyzed = this.analyzeAndCacheTrack(entry.file, decoded);
        const bands = computeBandProfile(analyzed.spectral);
        entry.bpm = analyzed.resolvedBpm;
        entry.energy = bands.full;
        entry.camelotKey = analyzed.camelotKey;
        const ext = entry.file.name.split('.').pop()?.toUpperCase() || 'AUDIO';
        this.emitTrackAnalyzed(entry.file, {
          format: ext,
          bpm: analyzed.resolvedBpm,
          key: analyzed.camelotKey,
          duration: decoded.duration,
        });

        if (this.state.autoSet.orderMode === 'SMART') {
          this.applyQueueOrdering();
        }
        this.syncAutoSetSnapshot();
        this.notify();
      } catch {
        // Skip unreadable metadata silently; playback loader handles fallback
      }
    }
  }

  public stopAutoSet(): void {
    this.autoSetPreloadSeq++;
    this.autoSetCurateSeq++;
    this.state.autoSet.active = false;
    this.state.autoSet.isPreloading = false;
    this.state.autoSet.countdownSec = 0;
    this.manualTakeover();
    this.syncAutoSetSnapshot();
    this.notify();
  }

  public triggerNextAutoMixNow(): boolean {
    if (this.state.mixAuto.active) return true;
    if (!this.buffers.A || !this.buffers.B) return false;
    void this.startMixAuto();
    return true;
  }

  private async preloadNextTrackOntoIdleDeck(idleDeck: DeckId): Promise<void> {
    if (!this.state.autoSet.active) return;
    if (this.liveQueueCursor >= this.liveQueueFiles.length) {
      // Loop back to start for endless live party set if >= 2 tracks
      if (this.liveQueueFiles.length >= 2) {
        this.liveQueueCursor = 0;
      } else {
        return;
      }
    }
    const seq = ++this.autoSetPreloadSeq;
    const nextIdx = this.liveQueueCursor;
    const nextEntry = this.liveQueueFiles[nextIdx];
    if (!nextEntry) return;

    this.state.autoSet.isPreloading = true;
    this.syncAutoSetSnapshot();
    this.notify();

    const ok = await this.loadCustomTrack(idleDeck, nextEntry.file);
    if (seq !== this.autoSetPreloadSeq) return;
    if (ok) {
      const d = this.state.decks[idleDeck];
      nextEntry.bpm = d.originalBpm;
      nextEntry.energy = d.bandProfile.full;
      nextEntry.camelotKey = d.camelotKey;
      this.liveQueueDeckIndex[idleDeck] = nextIdx;
      this.liveQueueCursor = nextIdx + 1;
      d.currentTime = d.mixInSec || d.cueTime || 0;
      if (this.state.autoSet.orderMode === 'SMART') {
        this.applyQueueOrdering();
      }
    }
    this.state.autoSet.isPreloading = false;
    this.syncAutoSetSnapshot();
    this.notify();
  }

  private syncAutoSetSnapshot(): void {
    const as = this.state.autoSet;
    const activeDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const standbyDeck: DeckId = activeDeck === 'A' ? 'B' : 'A';
    const activeIdx = this.liveQueueDeckIndex[activeDeck];
    const standbyIdx = this.liveQueueDeckIndex[standbyDeck];

    as.totalCount = this.liveQueueFiles.length;
    as.currentIndex = activeIdx >= 0 ? activeIdx + 1 : 0;
    const nextEntry =
      standbyIdx >= 0 && this.liveQueueFiles[standbyIdx]
        ? this.liveQueueFiles[standbyIdx]
        : this.liveQueueFiles[this.liveQueueCursor];

    as.nextTitle = nextEntry?.name ?? '';
    as.nextCamelotKey = nextEntry?.camelotKey ?? (this.state.decks[standbyDeck].hasTrack ? this.state.decks[standbyDeck].camelotKey : undefined);
    const liveKey = this.state.decks[activeDeck].camelotKey;
    if (liveKey && liveKey !== '--' && as.nextCamelotKey && as.nextCamelotKey !== '--') {
      as.nextCompatibilityTag = computeHarmonicMatch(liveKey, as.nextCamelotKey).tag;
    } else {
      as.nextCompatibilityTag = undefined;
    }

    as.items = this.liveQueueFiles.map((entry, idx) => ({
      id: entry.id,
      name: entry.name,
      bpm: entry.bpm,
      camelotKey: entry.camelotKey,
      status:
        idx === activeIdx
          ? 'active'
          : idx === standbyIdx
            ? 'next'
            : idx < this.liveQueueCursor
              ? 'played'
              : 'queued',
    }));
  }

  // MARK: - Instant Non-Destructive One-Tap Transition Macros (Echo Out, Filter Sweep, Vinyl Brake)
  public triggerTransitionMacro(
    deckId: DeckId,
    macro: Exclude<TransitionMacroId, null>
  ): TransitionMacroId {
    const deck = this.state.decks[deckId];
    if (!deck.hasTrack) return null;

    // Toggle off cleanly if already active
    if (deck.transitionMacro === macro) {
      if (macro === 'vinyl_brake') {
        void this.playDeck(deckId);
        return null;
      }
      this.clearTransitionMacro(deckId);
      return null;
    }

    // Clear any prior filter/echo macro snapshot before switching macro
    if (deck.transitionMacro && deck.transitionMacro !== 'vinyl_brake') {
      this.clearTransitionMacro(deckId, true);
    }

    if (macro === 'echo_out') {
      this.macroSavedSnapshot[deckId] = {
        volume: deck.volume,
        eqLow: deck.eqLow,
        filter: deck.filter,
      };
      deck.transitionMacro = 'echo_out';
      if (this.echoDelay && this.ctx) {
        this.echoDelay.delayTime.setTargetAtTime(
          calculateDelaySeconds(deck.bpm || 124, '3/16'),
          this.ctx.currentTime,
          0.02
        );
      }
      this.setDeckEchoTail(deckId, 0.56);
      this.setDeckEQ(deckId, 'low', -9.5, true);
      this.setDeckFilter(deckId, 0.66, true);
      this.setDeckVolume(deckId, Math.min(deck.volume, 0.54));
      return 'echo_out';
    }

    if (macro === 'filter_sweep') {
      this.macroSavedSnapshot[deckId] = {
        volume: deck.volume,
        eqLow: deck.eqLow,
        filter: deck.filter,
      };
      deck.transitionMacro = 'filter_sweep';
      this.setDeckEQ(deckId, 'low', -6.0, true);
      this.setDeckFilter(deckId, 0.78, true);
      this.notify();
      return 'filter_sweep';
    }

    // vinyl_brake
    if (!deck.isPlaying) {
      void this.playDeck(deckId);
      return null;
    }
    deck.transitionMacro = 'vinyl_brake';
    this.triggerVinylBrake(deckId, 0.78);
    return 'vinyl_brake';
  }

  public clearTransitionMacro(deckId: DeckId, silent = false): void {
    const deck = this.state.decks[deckId];
    const snap = this.macroSavedSnapshot[deckId];
    this.macroSavedSnapshot[deckId] = null;
    deck.transitionMacro = null;
    this.setDeckEchoTail(deckId, 0);
    if (snap) {
      this.setDeckEQ(deckId, 'low', snap.eqLow, true);
      this.setDeckFilter(deckId, snap.filter, true);
      this.setDeckVolume(deckId, snap.volume);
    } else if (!silent) {
      this.notify();
    }
  }

  private setDeckEchoTail(deckId: DeckId, amount01: number): void {
    const g = this.graphs[deckId];
    if (!g || !this.ctx) return;
    const clamped = Math.max(0, Math.min(0.62, amount01));
    if (Math.abs(this.lastEchoTail[deckId] - clamped) < 0.001) return;
    this.lastEchoTail[deckId] = clamped;
    g.deckEchoSend.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.025);
  }

  private resetDeckTransitionDsp(deckId: DeckId): void {
    this.macroSavedSnapshot[deckId] = null;
    this.state.decks[deckId].transitionMacro = null;
    this.state.decks[deckId].killLow = false;
    this.state.decks[deckId].killMid = false;
    this.state.decks[deckId].killHigh = false;
    this.setDeckEQ(deckId, 'low', 0, true);
    this.setDeckEQ(deckId, 'mid', 0, true);
    this.setDeckEQ(deckId, 'high', 0, true);
    this.setDeckFilter(deckId, 0.5, true);
    this.setDeckEchoTail(deckId, 0);
    this.resetDeckStems(deckId, true);
  }

  // MARK: - Resilient Local Audio File Loader (WAV 8/16/24/32-bit, MP3, FLAC, M4A, OGG, AAC)
  public async loadCustomTrack(deckId: DeckId, file: File): Promise<boolean> {
    const seq = ++this.deckLoadSeq[deckId];
    const deck = this.state.decks[deckId];
    deck.isLoading = true;
    this.notify();

    try {
      await this.initAudio();
      if (!this.ctx || this.deckLoadSeq[deckId] !== seq) return false;

      const arr = await file.arrayBuffer();
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const decoded = await this.decodeAudioResilient(this.ctx, arr, deckId);
      if (this.deckLoadSeq[deckId] !== seq) return false;

      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const analyzed = this.analyzeAndCacheTrack(file, decoded);
      const resolvedBpm = analyzed.resolvedBpm;
      const firstDownbeat = analyzed.firstDownbeat;
      const ext = file.name.split('.').pop()?.toUpperCase() || 'AUDIO';

      this.macroSavedSnapshot[deckId] = null;
      deck.transitionMacro = null;
      deck.isBraking = false;
      this.brakeTimer[deckId] = 0;
      this.buffers[deckId] = decoded;
      this.spectralCache[deckId] = analyzed.spectral;
      deck.hasTrack = true;
      deck.duration = decoded.duration;
      deck.energyTag = analyzed.spectral.energyTag;
      deck.bandProfile = computeBandProfile(analyzed.spectral);
      deck.liveBands = { ...deck.bandProfile };
      deck.phraseMarkers = extractPhraseMarkers(analyzed.spectral);
      deck.integratedLufs = analyzed.integratedLufs;
      deck.truePeakDbtp = analyzed.truePeakDbtp;
      deck.vocalPresence = analyzed.vocalPresence;
      deck.subEnergy = analyzed.subEnergy;

      const truePeakLin = Math.pow(10, deck.truePeakDbtp / 20);
      const autoTrimDb = normalizeLufsGainDb(deck.integratedLufs, truePeakLin, -14, -1.0);
      deck.title = file.name.replace(/\.[^/.]+$/, '');
      deck.artist = `Local · ${ext}`;
      deck.fileFormat = ext;
      deck.originalBpm = resolvedBpm;
      deck.bpm = resolvedBpm;
      deck.key = analyzed.musicalKey;
      deck.camelotKey = analyzed.camelotKey;
      deck.rate = 1;
      deck.pitchOffsetPercent = 0;
      deck.isSync = false;
      deck.gainDb = autoTrimDb;
      const phraseCues = computePhraseAnchoredCuePoints(
        decoded.duration,
        resolvedBpm,
        firstDownbeat,
        analyzed.fadeOutStart,
        deck.phraseMarkers
      );
      deck.currentTime = phraseCues.mixInSec;
      deck.cueTime = firstDownbeat;
      deck.beatGridOffsetSec = firstDownbeat;
      deck.mixInSec = phraseCues.mixInSec;
      deck.mixOutSec = phraseCues.mixOutSec;
      deck.loopBeats = 0;
      deck.loopStartSec = 0;
      deck.loopEndSec = 0;
      deck.slipMode = false;
      deck.slipAnchorTime = phraseCues.mixInSec;
      this.loopOriginSec[deckId] = phraseCues.mixInSec;
      deck.hotCues = [null, null, null, null];
      const initBeatSec = 60 / Math.max(60, resolvedBpm);
      deck.beatPhase = ((((deck.currentTime - firstDownbeat) / initBeatSec) % 1) + 1) % 1;
      this.setDeckGainDb(deckId, autoTrimDb, true);
      this.setDeckEchoTail(deckId, 0);
      this.resetDeckStems(deckId, true);
      this.refreshHarmonicLabels();
      this.emitTrackAnalyzed(file, {
        format: ext,
        bpm: resolvedBpm,
        key: analyzed.camelotKey,
        duration: decoded.duration,
      });

      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      }
      return true;
    } catch {
      return false;
    } finally {
      if (this.deckLoadSeq[deckId] === seq) {
        deck.isLoading = false;
        this.notify();
      }
    }
  }

  private async decodeAudioResilient(
    ctx: AudioContext,
    arr: ArrayBuffer,
    _deckId: DeckId
  ): Promise<AudioBuffer> {
    if (!arr || arr.byteLength < 16) {
      throw new Error('Empty audio file');
    }

    const wavDirect = this.tryParseRiffWav(ctx, arr);
    if (wavDirect) return wavDirect;

    const tryNative = (buf: ArrayBuffer): Promise<AudioBuffer> =>
      new Promise((resolve, reject) => {
        try {
          const p = ctx.decodeAudioData(
            buf.slice(0),
            (decoded) => resolve(decoded),
            (err) => reject(err ?? new Error('decodeAudioData failed'))
          );
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (err) {
          reject(err);
        }
      });

    try {
      return await tryNative(arr);
    } catch {
      // Fall through to ID3v2 strip
    }

    const stripped = this.stripId3Header(arr);
    if (stripped && stripped.byteLength > 64) {
      return await tryNative(stripped);
    }

    throw new Error('Unsupported audio format');
  }

  private tryParseRiffWav(ctx: AudioContext, arr: ArrayBuffer): AudioBuffer | null {
    try {
      if (arr.byteLength < 44) return null;
      const view = new DataView(arr);
      if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
        return null;
      }

      let audioFormat = 1;
      let numChannels = 2;
      let sampleRate = ctx.sampleRate;
      let bitsPerSample = 16;
      let dataOffset = -1;
      let dataLength = 0;

      let offset = 12;
      while (offset + 8 <= arr.byteLength) {
        const chunkId = view.getUint32(offset, false);
        const chunkSize = view.getUint32(offset + 4, true);
        if (chunkId === 0x666d7420) {
          audioFormat = view.getUint16(offset + 8, true);
          numChannels = Math.max(1, Math.min(2, view.getUint16(offset + 10, true)));
          sampleRate = Math.max(8000, Math.min(192000, view.getUint32(offset + 12, true)));
          bitsPerSample = view.getUint16(offset + 22, true);
          if (audioFormat === 0xfffe && chunkSize >= 40 && offset + 32 <= arr.byteLength) {
            audioFormat = view.getUint16(offset + 32, true);
          }
        } else if (chunkId === 0x64617461) {
          dataOffset = offset + 8;
          dataLength = Math.min(chunkSize, arr.byteLength - dataOffset);
          break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
      }

      if (dataOffset < 0 || dataLength <= 0 || (audioFormat !== 1 && audioFormat !== 3)) {
        return null;
      }

      const bytesPerSample = Math.max(1, bitsPerSample >> 3);
      const frameCount = Math.floor(dataLength / (bytesPerSample * numChannels));
      if (frameCount <= 0) return null;

      const audioBuf = ctx.createBuffer(numChannels, frameCount, sampleRate);
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = numChannels > 1 ? audioBuf.getChannelData(1) : ch0;

      // Fast-path aligned bulk Int16 / Float32 PCM decoding (5-10x faster on large WAV files)
      if (audioFormat === 1 && bitsPerSample === 16 && dataOffset % 2 === 0) {
        const pcm = new Int16Array(arr, dataOffset, frameCount * numChannels);
        const inv16 = 1 / 32768;
        if (numChannels === 1) {
          for (let i = 0; i < frameCount; i++) ch0[i] = pcm[i] * inv16;
        } else {
          for (let i = 0, p = 0; i < frameCount; i++, p += 2) {
            ch0[i] = pcm[p] * inv16;
            ch1[i] = pcm[p + 1] * inv16;
          }
        }
        return audioBuf;
      }

      if (audioFormat === 3 && bitsPerSample === 32 && dataOffset % 4 === 0) {
        const pcm = new Float32Array(arr, dataOffset, frameCount * numChannels);
        if (numChannels === 1) {
          ch0.set(pcm);
        } else {
          for (let i = 0, p = 0; i < frameCount; i++, p += 2) {
            ch0[i] = pcm[p];
            ch1[i] = pcm[p + 1];
          }
        }
        return audioBuf;
      }

      let ptr = dataOffset;
      for (let i = 0; i < frameCount; i++) {
        for (let c = 0; c < numChannels; c++) {
          let sample = 0;
          if (audioFormat === 3 && bitsPerSample === 32) {
            sample = view.getFloat32(ptr, true);
          } else if (bitsPerSample === 16) {
            sample = view.getInt16(ptr, true) / 32768;
          } else if (bitsPerSample === 24) {
            const val =
              view.getUint8(ptr) | (view.getUint8(ptr + 1) << 8) | (view.getUint8(ptr + 2) << 16);
            sample = (val & 0x800000 ? val | ~0xffffff : val) / 8388608;
          } else if (bitsPerSample === 8) {
            sample = (view.getUint8(ptr) - 128) / 128;
          } else if (bitsPerSample === 32) {
            sample = view.getInt32(ptr, true) / 2147483648;
          }
          ptr += bytesPerSample;
          if (c === 0) ch0[i] = sample;
          else ch1[i] = sample;
        }
      }
      return audioBuf;
    } catch {
      return null;
    }
  }

  private stripId3Header(arr: ArrayBuffer): ArrayBuffer | null {
    const bytes = new Uint8Array(arr);
    if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      const id3Size =
        ((bytes[6] & 0x7f) << 21) |
        ((bytes[7] & 0x7f) << 14) |
        ((bytes[8] & 0x7f) << 7) |
        (bytes[9] & 0x7f);
      const start = Math.min(bytes.length - 4, 10 + id3Size);
      return start > 0 ? arr.slice(start) : null;
    }
    return null;
  }

  // MARK: - Lock-Free AudioWorklet WAV Recorder
  public async startMasterRecording(): Promise<boolean> {
    await this.initAudio();
    if (!this.ctx || !this.masterWorklet || this.state.recorder.isRecording) {
      return false;
    }
    this.state.recorder.isRecording = true;
    this.state.recorder.durationSec = 0;
    this.masterWorklet.startPcmCapture();
    this.notify();
    return true;
  }

  public async stopMasterRecording(): Promise<Blob | null> {
    if (!this.state.recorder.isRecording) return null;
    this.state.recorder.isRecording = false;
    const sampleRate = this.ctx?.sampleRate ?? 44100;
    let wavBlob: Blob | null = null;
    if (this.masterWorklet) {
      const captured = await this.masterWorklet.stopPcmCapture();
      if (captured.left.length > 0) {
        wavBlob = encodeStereoPcmToWav(captured.left, captured.right, sampleRate);
      }
    }
    this.notify();
    return wavBlob;
  }

  // MARK: - 120Hz ProMotion Per-Frame Tick (Sample-Clock DAC Locked)
  public tick(): void {
    const now = performance.now();
    if (this.lastTickMs === 0) {
      this.lastTickMs = now;
      if (this.ctx && this.ctx.state === 'running') {
        this.lastCtxTime = this.ctx.currentTime;
      }
      return;
    }
    const elapsedMs = now - this.lastTickMs;
    if (elapsedMs < 3.5) return;
    this.lastTickMs = now;
    const perfDt = elapsedMs / 1000;
    let audioCtxDt = perfDt;
    if (this.ctx && this.ctx.state === 'running') {
      const ctxNow = this.ctx.currentTime;
      if (this.lastCtxTime >= 0 && ctxNow >= this.lastCtxTime) {
        audioCtxDt = ctxNow - this.lastCtxTime;
      }
      this.lastCtxTime = ctxNow;
    } else {
      this.lastCtxTime = -1;
    }
    this.update(perfDt, audioCtxDt);
  }

  private update(deltaSec: number, audioCtxDt = deltaSec): void {
    const dt = Math.min(Math.max(deltaSec, 0.001), 0.1);
    const audioDt = Math.min(Math.max(audioCtxDt, 0.0005), 30);
    const nowPerfMs = performance.now();
    const activeMa = this.state.mixAuto;
    let structuralChange = false;

    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = this.state.decks[id];
      const nominalDegSec = (deck.bpm / 60) * 360 * 0.55;

      if (Math.abs(this.jogRimBendRatio[id]) > 0.0005) {
        if (nowPerfMs - this.jogRimLastMs[id] > 95) {
          this.jogRimBendRatio[id] *= Math.exp(-dt * 14);
          if (Math.abs(this.jogRimBendRatio[id]) <= 0.0005) {
            this.jogRimBendRatio[id] = 0;
            this.jogRimLastMs[id] = 0;
          }
        }
      } else {
        this.jogRimBendRatio[id] = 0;
      }

      if (deck.isPlaying) {
        if (deck.isBraking) {
          this.jogRimBendRatio[id] = 0;
          this.brakeTimer[id] = Math.max(0, this.brakeTimer[id] - dt);
          deck.motorSpeed = Math.max(0, deck.motorSpeed * Math.exp(-dt * 4.1) - 0.24 * dt);
          if (this.brakeTimer[id] <= 0.015 || deck.motorSpeed <= 0.025) {
            deck.isBraking = false;
            if (deck.transitionMacro === 'vinyl_brake') {
              deck.transitionMacro = null;
            }
            deck.motorSpeed = 0;
            this.jogAngularVel[id] = 0;
            deck.jogVelocityDegSec = 0;
            this.stopActiveSourceWithDeclick(id);
            deck.isPlaying = false;
            structuralChange = true;
          }
        } else if (deck.motorSpeed < 1.0) {
          deck.motorSpeed += (1.0 - deck.motorSpeed) * (1 - Math.exp(-dt * 9.5));
          if (Math.abs(1.0 - deck.motorSpeed) < 0.002) deck.motorSpeed = 1.0;
        }

        if (deck.isPlaying) {
          const rimBendMult =
            !this.jogTouchActive[id] && !deck.isBraking ? 1 + this.jogRimBendRatio[id] : 1;
          const mixTrimMult =
            activeMa.active &&
            id === activeMa.targetDeck &&
            this.mixCanBeatMatch &&
            !this.jogTouchActive[id] &&
            !deck.isBraking
              ? 1 + this.mixPhaseTrimRatio
              : 1;
          const targetVel = nominalDegSec * deck.motorSpeed * rimBendMult * mixTrimMult;
          if (this.jogTouchActive[id]) {
            this.jogAngularVel[id] *= Math.exp(-dt * 18);
            deck.jogVelocityDegSec = this.jogAngularVel[id];
          } else {
            const err = targetVel - this.jogAngularVel[id];
            const torque = Math.abs(err) > 320 ? 5.6 : 11.2;
            this.jogAngularVel[id] += err * (1 - Math.exp(-dt * torque));
            deck.jogVelocityDegSec = this.jogAngularVel[id];
            deck.jogAngle = (deck.jogAngle + this.jogAngularVel[id] * dt + 36000) % 360;
          }

          const velRatio = this.jogAngularVel[id] / Math.max(100, nominalDegSec);
          const isAudioClockLocked = !this.jogTouchActive[id] && !deck.isBraking;
          const effectiveRate = isAudioClockLocked
            ? Math.max(0.25, Math.min(2.2, deck.rate * rimBendMult * mixTrimMult))
            : Math.max(0.04, Math.min(2.5, deck.rate * Math.abs(velRatio)));
          const dir = !isAudioClockLocked && this.jogAngularVel[id] < -18 ? -1 : 1;
          const safeDur = Math.max(1, deck.duration);
          const stepDt = isAudioClockLocked ? audioDt : dt;
          deck.currentTime =
            (((deck.currentTime + stepDt * effectiveRate * dir) % safeDur) + safeDur) % safeDur;
          deck.slipAnchorTime = deck.slipMode
            ? (deck.slipAnchorTime + audioDt * deck.rate) % safeDur
            : deck.currentTime;

          if (deck.loopBeats > 0) {
            const { loopStart, loopEnd, loopLen } = this.getLoopBoundsSec(id);
            if (deck.currentTime < loopStart || deck.currentTime >= loopEnd) {
              deck.currentTime =
                loopStart + (((deck.currentTime - loopStart) % loopLen + loopLen) % loopLen);
            }
          }
        }
      } else {
        this.jogRimBendRatio[id] = 0;
        if (this.jogTouchActive[id]) {
          this.jogAngularVel[id] *= Math.exp(-dt * 20);
        } else if (Math.abs(this.jogAngularVel[id]) > 0.8) {
          const vel = this.jogAngularVel[id];
          const nextMag = Math.max(0, Math.abs(vel) * Math.exp(-dt * 2.85) - 28 * dt);
          this.jogAngularVel[id] = (vel >= 0 ? 1 : -1) * nextMag;
          deck.jogAngle = (deck.jogAngle + this.jogAngularVel[id] * dt + 36000) % 360;
          if (nextMag > 35) {
            const scrubSec = ((this.jogAngularVel[id] * dt) / 360) * 0.44;
            const safeDur = Math.max(0.01, deck.duration);
            deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
            this.triggerCueGrain(id);
          }
        } else {
          this.jogAngularVel[id] = 0;
        }
        deck.jogVelocityDegSec = this.jogAngularVel[id];
        deck.motorSpeed = Math.max(0, deck.motorSpeed * Math.exp(-dt * 6.5));
      }

      const beatSec = 60 / Math.max(60, deck.bpm);
      const gridTime = deck.currentTime - (deck.beatGridOffsetSec || 0);
      deck.beatPhase = (((gridTime / beatSec) % 1) + 1) % 1;
    }

    // Live circular beat-phase error [-0.5..+0.5] between Deck A & Deck B for visual sync precision
    const deckA = this.state.decks.A;
    const deckB = this.state.decks.B;
    if (deckA.hasTrack && deckB.hasTrack && deckA.bpm > 0 && deckB.bpm > 0) {
      let delta = deckA.beatPhase - deckB.beatPhase;
      if (delta > 0.5) delta -= 1;
      if (delta < -0.5) delta += 1;
      this.state.syncPhaseDelta = delta;
    } else {
      this.state.syncPhaseDelta = 0;
    }

    // Club-Grade Constant-Power Phrase-Aligned MixAuto Engine
    const ma = this.state.mixAuto;
    if (ma.active) {
      const srcDeck = this.state.decks[ma.sourceDeck];
      const tgtDeckSync = this.state.decks[ma.targetDeck];
      const bars = ma.transitionBars || 8;
      const blendSec = (60 / Math.max(60, srcDeck.bpm || 124)) * 4 * bars;
      ma.progress = Math.min(1, ma.progress + audioDt / blendSec);
      ma.barsRemaining = Math.max(0, Math.ceil((1 - ma.progress) * bars));

      const p = ma.progress;
      // S-curve crossfade keeps outgoing full early and brings incoming in with club poise
      const smoothCurve = 0.5 - 0.5 * Math.cos(Math.PI * p);
      let curve = smoothCurve;

      // Gentle pitch-ride micro-phase lock during beat-matched MixAuto blends (glitch-free, zero source respawn)
      if (
        this.mixCanBeatMatch &&
        srcDeck.isPlaying &&
        tgtDeckSync.isPlaying &&
        !this.jogTouchActive[ma.targetDeck] &&
        Math.abs(this.jogRimBendRatio[ma.targetDeck]) < 0.001
      ) {
        let phaseErr = srcDeck.beatPhase - tgtDeckSync.beatPhase;
        if (phaseErr > 0.5) phaseErr -= 1;
        if (phaseErr < -0.5) phaseErr += 1;
        const desiredTrim =
          Math.abs(phaseErr) > 0.008 && Math.abs(phaseErr) < 0.22
            ? Math.max(-0.0045, Math.min(0.0045, phaseErr * 0.065))
            : 0;
        this.mixPhaseTrimRatio += (desiredTrim - this.mixPhaseTrimRatio) * (1 - Math.exp(-dt * 8));
      } else {
        this.mixPhaseTrimRatio *= Math.exp(-dt * 10);
      }

      // Smoothly glide both tracks together toward target tempo ONLY when beat-compatible
      if (this.mixCanBeatMatch && Math.abs(this.mixTargetBpm - this.mixStartBpm) > 0.08) {
        const curBpm = this.mixStartBpm + (this.mixTargetBpm - this.mixStartBpm) * smoothCurve;
        for (const dId of [ma.sourceDeck, ma.targetDeck]) {
          const d = this.state.decks[dId];
          const match = resolveMatchedTempo(curBpm, d.originalBpm || 124);
          d.rate = match.rate;
          d.bpm = Number(((d.originalBpm || 124) * match.rate).toFixed(2));
          d.pitchOffsetPercent = Number(((match.rate - 1) * 100).toFixed(1));
          const srcNode = this.sources[dId];
          if (srcNode && this.ctx) {
            const trim = dId === ma.targetDeck ? 1 + this.mixPhaseTrimRatio : 1;
            srcNode.playbackRate.setTargetAtTime(match.rate * trim, this.ctx.currentTime, 0.028);
          }
        }
        if (this.echoDelay && this.ctx) {
          this.echoDelay.delayTime.setTargetAtTime(
            calculateDelaySeconds(curBpm, '3/16'),
            this.ctx.currentTime,
            0.035
          );
        }
      } else if (this.mixCanBeatMatch && !this.jogTouchActive[ma.targetDeck]) {
        const tgtSrcNode = this.sources[ma.targetDeck];
        if (tgtSrcNode && this.ctx) {
          tgtSrcNode.playbackRate.setTargetAtTime(
            tgtDeckSync.rate * (1 + this.mixPhaseTrimRatio),
            this.ctx.currentTime,
            0.032
          );
        }
      }

      const { bassDepth, midPocket, highTaper, bassCenter, vocalHold } = this.mixSpectralPlan;
      const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

      const tgtDeck = this.state.decks[ma.targetDeck];
      const liveMidOverlap = Math.min(srcDeck.liveBands.mid, tgtDeck.liveBands.mid);
      const targetMidDuck = Math.max(0, liveMidOverlap - 0.16) * 2.8;
      this.liveMixMidDuck += (targetMidDuck - this.liveMixMidDuck) * (1 - Math.exp(-dt * 4.2));
      const dynamicMidDuck = Math.min(1.8, this.liveMixMidDuck);

      // If tracks are in incompatible BPM zones (e.g. 90 BPM → 130 BPM), automatically run a clean Air-Echo Bridge
      const effectiveStyle: MixAutoStyle =
        !this.mixCanBeatMatch && (ma.style === 'SMOOTH' || ma.style === 'BASS_SWAP')
          ? 'ECHO_OUT'
          : ma.style;

      if (effectiveStyle === 'STEM') {
        // Phase-clean Stem handover: incoming percussion/music enters first, bass swaps cleanly at center, vocals never collide
        const swapT = clamp01((p - bassCenter) / 0.14);
        const swapCos = 0.5 - 0.5 * Math.cos(Math.PI * swapT);
        this.setDeckStemGain(ma.sourceDeck, 'bass', 1 - swapCos, true);
        this.setDeckStemGain(ma.targetDeck, 'bass', swapCos, true);
        this.setDeckStemGain(ma.sourceDeck, 'drums', p < 0.62 ? 1 : clamp01(1 - (p - 0.62) / 0.3), true);
        this.setDeckStemGain(ma.targetDeck, 'drums', clamp01(p / 0.36), true);
        this.setDeckStemGain(ma.sourceDeck, 'vocals', clamp01(1 - p / (vocalHold + 0.24)), true);
        this.setDeckStemGain(ma.targetDeck, 'vocals', clamp01((p - vocalHold) / 0.44), true);
        this.setDeckStemGain(ma.sourceDeck, 'music', clamp01(1 - Math.max(0, p - 0.5) * 1.9), true);
        this.setDeckStemGain(ma.targetDeck, 'music', clamp01(p / 0.45), true);
        curve = smoothCurve;
      } else if (effectiveStyle === 'CUT') {
        curve = p < 0.48 ? 0.06 * (p / 0.48) : p < 0.53 ? 0.06 + ((p - 0.48) / 0.05) * 0.94 : 1;
      } else if (effectiveStyle === 'BASS_SWAP') {
        // Club Bass Swap: outgoing bass stays 100% solid until bassCenter, then swaps cleanly with incoming over 1 phrase (ZERO bass hole!)
        const swapT = clamp01((p - bassCenter) / 0.14);
        const swapS = 0.5 - 0.5 * Math.cos(Math.PI * swapT);

        // Complementary constant-power bass envelope: when outgoing drops, incoming rises identically
        const outLowDb = -bassDepth * Math.pow(swapS, 0.85);
        const inLowDb = -bassDepth * Math.pow(1 - swapS, 0.85);
        this.setDeckEQ(ma.sourceDeck, 'low', Number(outLowDb.toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number(inLowDb.toFixed(1)), true);

        // Vocal pocket: incoming mids stay tucked during outgoing lead, then outgoing mids step back cleanly
        const outMidExtra = p >= 0.35 ? dynamicMidDuck : 0;
        const inMidExtra = p < 0.35 ? dynamicMidDuck : 0;
        this.setDeckEQ(ma.sourceDeck, 'mid', Number((-midPocket * Math.pow(clamp01((p - 0.26) / 0.68), 0.9) - outMidExtra).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'mid', Number((-midPocket * 0.72 * clamp01(1 - p / vocalHold) - inMidExtra).toFixed(1)), true);

        // Gentle high-pass air dissolve on outgoing tail (p > 0.58)
        const outFilter = p > 0.58 ? 0.5 + ((p - 0.58) / 0.42) * 0.22 : 0.5;
        const inFilter = p < 0.32 ? 0.54 - (p / 0.32) * 0.04 : 0.5;
        this.setDeckFilter(ma.sourceDeck, outFilter, true);
        this.setDeckFilter(ma.targetDeck, inFilter, true);
        this.setDeckEQ(ma.sourceDeck, 'high', Number((-highTaper * Math.max(0, p - 0.62) * 1.4).toFixed(1)), true);
        this.setDeckEchoTail(ma.sourceDeck, p > 0.68 ? ((p - 0.68) / 0.32) * 0.22 : 0);
      } else if (effectiveStyle === 'SMOOTH') {
        // Signature Club Blend:
        // 0..bassCenter: Incoming percussion/air layers cleanly with bass killed & vocal tucked
        // bassCenter..+0.20: Constant-power sub handover (ZERO energy dip!) + smart vocal pocket swap
        // Remainder: Incoming owns 100% crystal clarity; outgoing floats out via warm HPF + soft dub tail
        const swapT = clamp01((p - Math.max(0.36, bassCenter - 0.03)) / 0.20);
        const swapS = 0.5 - 0.5 * Math.cos(Math.PI * swapT);

        const outLowDb = -bassDepth * Math.pow(swapS, 0.82);
        const inLowDb = -bassDepth * Math.pow(1 - swapS, 0.82);
        this.setDeckEQ(ma.sourceDeck, 'low', Number(outLowDb.toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number(inLowDb.toFixed(1)), true);

        // Vocal Pocket Balance: prevents colliding 350Hz–3.2kHz voices while preserving full body
        const outMidExtra = p >= vocalHold ? dynamicMidDuck : 0;
        const inMidExtra = p < vocalHold ? dynamicMidDuck : 0;
        const inMidDb = -midPocket * 0.68 * clamp01(1 - p / vocalHold) - inMidExtra;
        const outMidDb = -midPocket * clamp01((p - (vocalHold - 0.06)) / 0.54) - outMidExtra;
        this.setDeckEQ(ma.sourceDeck, 'mid', Number(outMidDb.toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'mid', Number(inMidDb.toFixed(1)), true);

        // Gentle high-air shimmer taper on outgoing tail
        this.setDeckEQ(ma.sourceDeck, 'high', Number((-highTaper * clamp01((p - 0.55) / 0.45)).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'high', 0, true);

        // Warm club HPF exit sweep on outgoing + soft per-deck dub echo tail (incoming stays 100% dry!)
        const outFilter = p > 0.56 ? 0.5 + ((p - 0.56) / 0.44) * 0.20 : 0.5;
        const inFilter = p < 0.28 ? 0.54 - (p / 0.28) * 0.04 : 0.5;
        this.setDeckFilter(ma.sourceDeck, outFilter, true);
        this.setDeckFilter(ma.targetDeck, inFilter, true);
        this.setDeckEchoTail(ma.sourceDeck, p > 0.64 && p < 0.96 ? Math.sin(((p - 0.64) / 0.32) * Math.PI) * 0.24 : 0);
      } else if (effectiveStyle === 'FILTER_SWEEP') {
        const swapT = clamp01((p - 0.42) / 0.18);
        const swapS = 0.5 - 0.5 * Math.cos(Math.PI * swapT);
        this.setDeckFilter(ma.sourceDeck, 0.5 + p * 0.30, true);
        this.setDeckFilter(ma.targetDeck, 0.22 + clamp01(p / 0.65) * 0.28, true);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-bassDepth * swapS).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number((-bassDepth * (1 - swapS)).toFixed(1)), true);
      } else if (effectiveStyle === 'ECHO_OUT') {
        // Clean Per-Deck Echo Wash: ONLY outgoing track washes into HPF + dub echo while incoming drops in crystal dry!
        const washT = clamp01((p - 0.15) / 0.55);
        curve = clamp01(0.5 - 0.5 * Math.cos(Math.PI * clamp01((p - 0.1) / 0.82)));
        this.setDeckFilter(ma.sourceDeck, 0.5 + washT * 0.28, true);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-bassDepth * clamp01(p / 0.55)).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number((-bassDepth * clamp01(1 - p / 0.48)).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'mid', Number((-2.0 * clamp01(1 - p / 0.35)).toFixed(1)), true);
        this.setDeckFilter(ma.targetDeck, 0.5, true);
        const echoEnv = p > 0.28 && p < 0.92 ? Math.sin(((p - 0.28) / 0.64) * Math.PI) * 0.52 : 0;
        this.setDeckEchoTail(ma.sourceDeck, echoEnv);
        this.setDeckEchoTail(ma.targetDeck, 0);
      } else if (effectiveStyle === 'ENERGY') {
        curve = Math.min(1, Math.pow(p, 1.25));
        this.setDeckFilter(ma.sourceDeck, p < 0.78 ? 0.5 + (p / 0.78) * 0.26 : 0.5, true);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-bassDepth * clamp01((p - 0.45) / 0.2)).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number((-bassDepth * clamp01(1 - (p - 0.35) / 0.25)).toFixed(1)), true);
      }

      // Release outgoing deck loop gracefully once new deck owns > 88% of crossfader
      if (p > 0.88 && this.autoOutroLoopDeck === ma.sourceDeck) {
        this.state.decks[ma.sourceDeck].loopBeats = 0;
        this.syncSourceLoopBounds(ma.sourceDeck);
        this.autoOutroLoopDeck = null;
      }

      this.state.crossfader = ma.sourceDeck === 'A' ? curve : 1 - curve;
      this.applyCrossfaderGains();

      if (ma.progress >= 1) {
        ma.active = false;
        this.mixPhaseTrimRatio = 0;
        const finishedSource = ma.sourceDeck;
        const liveTarget = ma.targetDeck;

        if (this.autoOutroLoopDeck) {
          this.state.decks[this.autoOutroLoopDeck].loopBeats = 0;
          this.syncSourceLoopBounds(this.autoOutroLoopDeck);
          this.autoOutroLoopDeck = null;
        }
        this.state.decks[finishedSource].loopBeats = 0;
        this.state.decks[finishedSource].loopStartSec = 0;
        this.state.decks[finishedSource].loopEndSec = 0;
        this.state.decks[finishedSource].isSync = false;
        this.state.decks[liveTarget].isSync = false;
        const liveTgtSrc = this.sources[liveTarget];
        if (liveTgtSrc && this.ctx) {
          liveTgtSrc.playbackRate.setTargetAtTime(
            this.state.decks[liveTarget].rate,
            this.ctx.currentTime,
            0.02
          );
        }
        this.activeBassDeck = liveTarget;

        if (this.state.decks[finishedSource].isPlaying) {
          this.pauseDeck(finishedSource);
        }
        this.resetDeckTransitionDsp(finishedSource);
        this.resetDeckTransitionDsp(liveTarget);
        if (this.state.activeFx === 'echo') {
          this.setFxMomentary(null);
        }
        ma.statusText = `Transition complete · Deck ${liveTarget} live`;
        structuralChange = true;

        // If Live Auto-Set Queue is active, silently cue the next track onto the now-idle deck!
        if (this.state.autoSet.active) {
          this.syncAutoSetSnapshot();
          void this.preloadNextTrackOntoIdleDeck(finishedSource);
        }
      }
    } else if (this.state.autoSet.active && !this.state.autoSet.isPreloading) {
      // Autonomous Live Auto-Set watcher: triggers next god-tier blend right at Mix-Out phrase
      const activeDeckId: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      const standbyDeckId: DeckId = activeDeckId === 'A' ? 'B' : 'A';
      const activeDeck = this.state.decks[activeDeckId];
      const standbyDeck = this.state.decks[standbyDeckId];

      if (activeDeck.isPlaying && activeDeck.hasTrack && standbyDeck.hasTrack && activeDeck.duration > 12) {
        const blendSec = (60 / Math.max(60, activeDeck.bpm || 124)) * 4 * (ma.transitionBars || 8);
        const targetTriggerSec = Math.min(
          activeDeck.mixOutSec || activeDeck.duration * 0.78,
          Math.max(activeDeck.duration * 0.45, activeDeck.duration - blendSec - 3.5)
        );
        const secUntilMix = Math.max(0, targetTriggerSec - activeDeck.currentTime);
        this.state.autoSet.countdownSec = secUntilMix;

        const activeBeatSec = 60 / Math.max(60, activeDeck.bpm || 124);
        const barPhase =
          ((((activeDeck.currentTime - (activeDeck.beatGridOffsetSec || 0)) / activeBeatSec) % 4) +
            4) %
          4;
        const onBarOne = barPhase < 0.1 || barPhase > 3.9;
        const onDownbeat = activeDeck.beatPhase < 0.08 || activeDeck.beatPhase > 0.92;
        if (
          secUntilMix <= 0.02 ||
          (secUntilMix <= 1.15 && onBarOne) ||
          (secUntilMix <= 0.35 && onDownbeat)
        ) {
          void this.startMixAuto();
        }
      }
    }

    // Rhythmic Trance Gate FX (auto-opens smoothly when both decks are paused)
    if (this.state.activeFx === 'gate' && this.gateGain && this.ctx) {
      const playingDeck = this.state.decks.A.isPlaying
        ? this.state.decks.A
        : this.state.decks.B.isPlaying
          ? this.state.decks.B
          : null;
      if (!playingDeck) {
        this.gateGain.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.02);
      } else {
        const bpm = Math.max(60, playingDeck.bpm || 124);
        const subdiv = this.state.fx.modY > 0.6 ? 8 : 4;
        const duty = 0.25 + (1 - this.state.fx.intensity) * 0.45;
        this.gatePhase = (this.gatePhase + dt * (bpm / 60) * subdiv) % 1;
        this.gateGain.gain.setTargetAtTime(this.gatePhase < duty ? 1.0 : 0.08, this.ctx.currentTime, 0.008);
      }
    }

    // Per-deck VU, 4-Band Live Acoustic Metering & Per-Stem Energy (single zero-alloc FFT pass)
    for (const id of ['A', 'B'] as DeckId[]) {
      const g = this.graphs[id];
      const deck = this.state.decks[id];
      if (!g) continue;
      if (deck.isPlaying) {
        g.analyser.getByteFrequencyData(g.freqData);
        const fd = g.freqData;
        let peak = 0;
        let bassSum = 0;
        let drumSum = 0;
        let vocSum = 0;
        let musSum = 0;

        for (let i = 0; i < fd.length; i++) {
          const v = fd[i];
          if (v > peak) peak = v;
          if (i < 5) bassSum += v;
          else if (i < 16) drumSum += v;
          else if (i < 36) vocSum += v;
          else musSum += v;
        }
        const vu = peak / 255;
        deck.vuLevel = vu;

        const rawLow = Math.min(1, (bassSum / (5 * 255)) * 1.15);
        const rawMid = Math.min(1, ((drumSum + vocSum) / (31 * 255)) * 1.25);
        const rawHigh = Math.min(1, (musSum / (Math.max(1, fd.length - 36) * 255)) * 1.65);
        const rawFull = Math.min(1, vu * 1.05);
        deck.liveBands.low = deck.liveBands.low * 0.65 + rawLow * 0.35;
        deck.liveBands.mid = deck.liveBands.mid * 0.65 + rawMid * 0.35;
        deck.liveBands.high = deck.liveBands.high * 0.65 + rawHigh * 0.35;
        deck.liveBands.full = deck.liveBands.full * 0.65 + rawFull * 0.35;

        const anySolo = STEM_NAMES.some((s) => deck.stems[s].solo);
        const eff = (s: StemName, raw: number): number => {
          const st = deck.stems[s];
          const audible = anySolo ? st.solo : !st.muted;
          return audible ? Math.min(1, raw * st.gain) : 0;
        };

        deck.stems.bass.level = eff('bass', bassSum / (5 * 255));
        deck.stems.drums.level = eff('drums', (bassSum * 0.45 + drumSum * 0.65) / (12 * 255));
        deck.stems.vocals.level = eff('vocals', vocSum / (20 * 255));
        deck.stems.music.level = eff('music', musSum / (Math.max(1, fd.length - 36) * 255));
      } else {
        deck.vuLevel = deck.vuLevel > 0.005 ? deck.vuLevel * 0.84 : 0;
        deck.liveBands.low = deck.liveBands.low > 0.005 ? deck.liveBands.low * 0.84 : 0;
        deck.liveBands.mid = deck.liveBands.mid > 0.005 ? deck.liveBands.mid * 0.84 : 0;
        deck.liveBands.high = deck.liveBands.high > 0.005 ? deck.liveBands.high * 0.84 : 0;
        deck.liveBands.full = deck.liveBands.full > 0.005 ? deck.liveBands.full * 0.84 : 0;
        for (const s of STEM_NAMES) {
          deck.stems[s].level = deck.stems[s].level > 0.005 ? deck.stems[s].level * 0.82 : 0;
        }
      }
    }

    // Update live 4-band comparison snapshot (used by MIX/AUTO micro-visuals)
    const sc = this.state.spectralCompare;
    const dA = this.state.decks.A;
    const dB = this.state.decks.B;
    sc.lowA = dA.isPlaying ? dA.liveBands.low : dA.bandProfile.low * 0.55;
    sc.midA = dA.isPlaying ? dA.liveBands.mid : dA.bandProfile.mid * 0.55;
    sc.highA = dA.isPlaying ? dA.liveBands.high : dA.bandProfile.high * 0.55;
    sc.fullA = dA.isPlaying ? dA.liveBands.full : dA.bandProfile.full * 0.55;
    sc.lowB = dB.isPlaying ? dB.liveBands.low : dB.bandProfile.low * 0.55;
    sc.midB = dB.isPlaying ? dB.liveBands.mid : dB.bandProfile.mid * 0.55;
    sc.highB = dB.isPlaying ? dB.liveBands.high : dB.bandProfile.high * 0.55;
    sc.fullB = dB.isPlaying ? dB.liveBands.full : dB.bandProfile.full * 0.55;

    // Master L/R VU, Peak Hold & Clip Warning
    const anyPlaying = this.state.decks.A.isPlaying || this.state.decks.B.isPlaying;
    if (this.masterAnalyserL && this.masterAnalyserR) {
      if (anyPlaying) {
        this.masterAnalyserL.getFloatTimeDomainData(this.masterTimeL);
        this.masterAnalyserR.getFloatTimeDomainData(this.masterTimeR);
        let pL = 0;
        let pR = 0;
        for (let i = 0; i < this.masterTimeL.length; i += 2) {
          const al = Math.abs(this.masterTimeL[i]);
          const ar = Math.abs(this.masterTimeR[i]);
          if (al > pL) pL = al;
          if (ar > pR) pR = ar;
        }
        if (pL > 0.94 || pR > 0.94) {
          this.clipHoldSec = 1.4;
        }
        const vuL = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(pL, 0.001)) + 42) / 42));
        const vuR = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(pR, 0.001)) + 42) / 42));
        this.state.vuMasterLeft =
          vuL > this.state.vuMasterLeft ? vuL : this.state.vuMasterLeft * 0.8 + vuL * 0.2;
        this.state.vuMasterRight =
          vuR > this.state.vuMasterRight ? vuR : this.state.vuMasterRight * 0.8 + vuR * 0.2;
        this.state.masterPeakHoldL = Math.max(
          this.state.vuMasterLeft,
          this.state.masterPeakHoldL - dt * 0.35
        );
        this.state.masterPeakHoldR = Math.max(
          this.state.vuMasterRight,
          this.state.masterPeakHoldR - dt * 0.35
        );
      } else {
        this.state.vuMasterLeft =
          this.state.vuMasterLeft > 0.005 ? this.state.vuMasterLeft * 0.84 : 0;
        this.state.vuMasterRight =
          this.state.vuMasterRight > 0.005 ? this.state.vuMasterRight * 0.84 : 0;
        this.state.masterPeakHoldL = Math.max(0, this.state.masterPeakHoldL - dt * 0.65);
        this.state.masterPeakHoldR = Math.max(0, this.state.masterPeakHoldR - dt * 0.65);
      }
    }

    if (this.clipHoldSec > 0) {
      this.clipHoldSec = Math.max(0, this.clipHoldSec - dt);
      this.state.masterClip = this.clipHoldSec > 0;
    } else {
      this.state.masterClip = false;
    }

    // Master Glue Compressor gain-reduction telemetry
    if (this.masterWorklet) {
      const m = this.masterWorklet.getMetering();
      const targetGr = anyPlaying ? m.compGrDb : 0;
      this.state.masterCompGrDb = this.state.masterCompGrDb * 0.72 + targetGr * 0.28;
    } else if (this.masterLimiter && anyPlaying) {
      const rawRed = this.masterLimiter.reduction || 0;
      this.state.masterCompGrDb = this.state.masterCompGrDb * 0.72 + rawRed * 0.28;
    } else {
      this.state.masterCompGrDb =
        Math.abs(this.state.masterCompGrDb) > 0.04 ? this.state.masterCompGrDb * 0.8 : 0;
    }

    if (this.state.recorder.isRecording) {
      const recDt = this.ctx && this.ctx.state === 'running' ? audioDt : dt;
      this.state.recorder.durationSec += recDt;
    }

    if (structuralChange) {
      this.notify();
    }
  }

  public dispose(): void {
    this.lifecycleAbort.abort();
    this.autoSetPreloadSeq++;
    this.autoSetCurateSeq++;
    this.stopActiveSourceWithDeclick('A');
    this.stopActiveSourceWithDeclick('B');
    try {
      this.flangerLfo?.stop();
      this.phaserLfo?.stop();
    } catch {
      // ignore
    }
    this.masterWorklet?.dispose();
    this.masterWorklet = null;
    this.phaserFilters = [];
    this.buffers.A = null;
    this.buffers.B = null;
    this.spectralCache.A = null;
    this.spectralCache.B = null;
    this.liveQueueFiles = [];
    this.lastCtxTime = -1;
    this.trackAnalysisCache.clear();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.listeners.clear();
    this.trackAnalyzedListeners.clear();
  }
}

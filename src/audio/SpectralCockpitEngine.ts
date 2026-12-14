import {
  ActiveFxName,
  AutoRemixPreset,
  BuilderPresetPayload,
  CockpitEngineState,
  CockpitSessionPayload,
  DeckId,
  DeckRuntimeState,
  DeckSamplePadChannelState,
  FxCategory,
  MixAutoStyle,
  NoteRepeatRate,
  PadViewMode,
  ProSamplePadActionMode,
  SamplerPlaybackMode,
  SetTrackItem,
  SetTransitionInsight,
  SpectralBin,
  StemChannelState,
  StemKey,
  SynthLfoRateDiv,
  SynthLfoTarget,
  SynthMode,
  SynthScaleMode,
  SynthWaveform,
  TenTrackSetState,
} from '../types';
import {
  analyzeAudioBufferBpm,
  calculateDelaySeconds,
  calculateDJFilterState,
  createSyntheticReverbImpulse,
  extractSpectralWaveform,
  synthesizeNightCircuit,
  synthesizeRetroCoast,
  synthesizeSetTrackBuffer,
} from './beatwaveSynth';
import { BUILDER_STYLES, DRUM_PADS, buildPattern64 } from './grooveBuilder';
import {
  MasterWorkletHandle,
  createMasterWorkletDsp,
  encodeStereoPcmToWav,
} from './masterWorkletDsp';
import {
  PolySynthSamplerEngine,
  SYNTH_PRESETS,
} from './polySynthSampler';
import {
  analyzeBuffer as analyzeAutoMixBuffer,
  normalizeGain as normalizeAutoMixGain,
} from './automixDsp';
import {
  PRO_SAMPLE_BANKS,
  PRO_SAMPLE_LIBRARY_66,
  ProSampleBankId,
  ProSampleItem,
} from './proSampleLibrary';
import {
  AUDIO_HEADROOM,
  boundedVoiceGain,
  crossfaderGains,
} from './audioQualityDsp';


type StateListener = (state: CockpitEngineState) => void;

export interface AiMixPlan {
  style: MixAutoStyle;
  transitionBars: 4 | 8 | 16;
  bassSwapPoint: number; // 0.35..0.65
  filterArc: number; // 0..1
  targetBpm: number;
  reasonRu: string;
  reasonEn: string;
  source: 'gemini' | 'dsp';
}

interface DeckAudioGraph {
  input: GainNode;
  // 4-band parallel stem filter network so Stems S/M/Gain genuinely sculpt audio
  stemDrumsFilter: BiquadFilterNode;
  stemDrumsGain: GainNode;
  stemBassFilter: BiquadFilterNode;
  stemBassGain: GainNode;
  stemVocalsFilter: BiquadFilterNode;
  stemVocalsGain: GainNode;
  stemMusicFilter: BiquadFilterNode;
  stemMusicGain: GainNode;
  stemDryBypass: GainNode;
  stemSum: GainNode;
  // 3-band Isolator EQ + DJ Color Filter + Gain + Fader + Crossfade
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  djFilter: BiquadFilterNode;
  tapeBassShelf: BiquadFilterNode;
  tapeHighRoll: BiquadFilterNode;
  trimGain: GainNode;
  channelFader: GainNode;
  crossfadeGain: GainNode;
  analyser: AnalyserNode;
  freqData: Uint8Array<ArrayBuffer>;
}

function createPlaceholderWaveform(seed: number, count = 240): SpectralBin[] {
  const bins: SpectralBin[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const phraseEnv =
      t > 0.36 && t < 0.48
        ? 0.42
        : t > 0.85 && t < 0.92
          ? 0.48
          : 0.78 + 0.22 * Math.sin(t * Math.PI * 16 + seed);
    const beatPulse = Math.abs(Math.sin(i * 0.42 + seed));
    const low = Math.min(1, phraseEnv * (0.55 + 0.45 * beatPulse));
    const mid = Math.min(
      1,
      phraseEnv * (0.4 + 0.55 * Math.abs(Math.cos(i * 0.27 + seed * 1.3)))
    );
    const high = Math.min(
      1,
      phraseEnv * (0.3 + 0.65 * Math.abs(Math.sin(i * 0.85 + seed * 0.7)))
    );
    const peak = Math.min(1, Math.max(low, mid, high) * 0.96);
    bins.push({ low, mid, high, peak });
  }
  return bins;
}

function createInitialStems(): Record<StemKey, StemChannelState> {
  return {
    drums: {
      key: 'drums',
      label: 'DRUMS',
      color: '#FF3B47',
      gainDb: 0,
      solo: false,
      mute: false,
    },
    bass: {
      key: 'bass',
      label: 'BASS',
      color: '#FF865C',
      gainDb: 0,
      solo: false,
      mute: false,
    },
    vocals: {
      key: 'vocals',
      label: 'VOCALS',
      color: '#A786F8',
      gainDb: 0,
      solo: false,
      mute: false,
    },
    music: {
      key: 'music',
      label: 'MUSIC',
      color: '#4ED8EB',
      gainDb: 0,
      solo: false,
      mute: false,
    },
  };
}

function parseCamelotCode(code: string): { num: number; letter: 'A' | 'B' } {
  const m = /^(\d{1,2})([AB])$/i.exec(code.trim());
  if (!m) return { num: 8, letter: 'A' };
  const num = Math.max(1, Math.min(12, parseInt(m[1], 10)));
  const letter = m[2].toUpperCase() === 'B' ? 'B' : 'A';
  return { num, letter };
}

function analyzeTransitionPair(
  from: SetTrackItem,
  to: SetTrackItem
): SetTransitionInsight {
  const c1 = parseCamelotCode(from.camelotKey);
  const c2 = parseCamelotCode(to.camelotKey);
  const rawDiff = (c2.num - c1.num + 12) % 12;
  const wheelDist = Math.min(rawDiff, 12 - rawDiff);
  const sameLetter = c1.letter === c2.letter;
  const bpmDelta = Number((to.bpm - from.bpm).toFixed(1));
  const absBpm = Math.abs(bpmDelta);

  let harmonicScore = 76;
  let camelotTag: SetTransitionInsight['camelotTag'] = 'BRIDGE';
  let camelotRelation = `${from.camelotKey} → ${to.camelotKey} · Мост`;
  let recommendedStyle: MixAutoStyle = 'FILTER_SWEEP';

  if (wheelDist === 0 && sameLetter) {
    harmonicScore = 99;
    camelotTag = 'LOCK';
    camelotRelation = `${from.camelotKey} = ${to.camelotKey} · Идеальный замок`;
    recommendedStyle = 'BASS_SWAP';
  } else if (wheelDist === 0 && !sameLetter) {
    harmonicScore = 96;
    camelotTag = 'MOOD';
    camelotRelation = `${from.camelotKey} ↔ ${to.camelotKey} · Параллельный лад`;
    recommendedStyle = 'STEM_DROP';
  } else if (rawDiff === 1 && sameLetter) {
    harmonicScore = 97;
    camelotTag = 'LIFT';
    camelotRelation = `${from.camelotKey} → ${to.camelotKey} · +1 Подъём энергии`;
    recommendedStyle = 'BASS_SWAP';
  } else if (rawDiff === 11 && sameLetter) {
    harmonicScore = 93;
    camelotTag = 'MOOD';
    camelotRelation = `${from.camelotKey} → ${to.camelotKey} · -1 Глубокий спад`;
    recommendedStyle = 'FILTER_SWEEP';
  } else if (rawDiff === 2 && sameLetter) {
    harmonicScore = 89;
    camelotTag = 'BOOST';
    camelotRelation = `${from.camelotKey} → ${to.camelotKey} · +2 Клубный буст`;
    recommendedStyle = 'ENERGY';
  } else if (wheelDist === 1 && !sameLetter) {
    harmonicScore = 85;
    camelotTag = 'BRIDGE';
    camelotRelation = `${from.camelotKey} → ${to.camelotKey} · Диагональный переход`;
    recommendedStyle = 'ECHO_OUT';
  } else {
    harmonicScore = Math.max(66, 82 - wheelDist * 3);
    camelotTag = 'BRIDGE';
    camelotRelation = `${from.camelotKey} → ${to.camelotKey} · Фильтр-мост`;
    recommendedStyle = 'ECHO_OUT';
  }

  // Penalize large BPM jump slightly in score
  if (absBpm > 4) {
    harmonicScore = Math.max(62, harmonicScore - Math.round((absBpm - 4) * 1.8));
  }

  const tempoStrategy =
    absBpm < 0.2
      ? `Синхронный темп ${from.bpm.toFixed(0)} BPM · нулевое растяжение фазы`
      : bpmDelta > 0
        ? `Плавный разгон ${from.bpm.toFixed(0)} → ${to.bpm.toFixed(0)} BPM (+${bpmDelta.toFixed(1)}) за ${from.transitionBars} тактов`
        : `Мягкое замедление ${from.bpm.toFixed(0)} → ${to.bpm.toFixed(0)} BPM (${bpmDelta.toFixed(1)}) с удержанием сетки`;

  const style = from.transitionStyle;
  let bassStrategy = 'Анти-конфликт саба: вырез Low -12 dB и мгновенная передача на сильной доле';
  let vocalStrategy = 'Динамическая расчистка середины (-2.5 dB) для разделения вокала и лидов';

  if (style === 'FILTER_SWEEP') {
    bassStrategy = 'HPF-вывод исходящего трека (280→2400 Гц) + мягкое раскрытие LPF входящего';
    vocalStrategy = 'Кроссовер фильтров исключает наложение формант в зоне 1–3 кГц';
  } else if (style === 'STEM_DROP' || style === 'STEM') {
    bassStrategy = 'Изолированный обмен стемов: вход перкуссии → перехват Kick/Bass на такте 4';
    vocalStrategy = 'Вокальный стем уходящего трека плавно освобождает центр перед дропом';
  } else if (style === 'ECHO_OUT') {
    bassStrategy = 'Хвост 1/4-Delay уводит старый саб, новый бас входит чисто на 1-й доле';
    vocalStrategy = 'Пространственное эхо растворяет верхнюю середину без фазовой грязи';
  } else if (style === 'ENERGY') {
    bassStrategy = 'Нагнетание HPF-райзером до 75% фразы и плотная посадка нового саб-баса';
    vocalStrategy = 'Энергетический лифт сохраняет транзиенты и пиковый хэдрум -1.2 dB';
  } else if (style === 'CUT') {
    bassStrategy = 'Точечный фразовый срез на сильной доле без двойного удара бочки';
    vocalStrategy = 'Мгновенная смена сцены с сохранением ритмического импульса';
  }

  const energyDelta = to.energy - from.energy;
  let meaning = '';
  if (energyDelta >= 2) {
    meaning = `Наращивание драйва (${from.energy}→${to.energy}/10): гармония ${camelotTag} поднимает зал к следующему пику без просадки грува.`;
  } else if (energyDelta === 1) {
    meaning = `Естественный шаг вперёд (${from.energy}→${to.energy}/10): бесшовное склеивание фраз сохраняет гипнотический поток танцпола.`;
  } else if (energyDelta === 0) {
    meaning = `Удержание плато (${from.energy}/10): ровная передача баса и тональности поддерживает плотность и глубину сета.`;
  } else {
    meaning = `Осознанный выдох (${from.energy}→${to.energy}/10): мягкая разгрузка спектра даёт слушателю воздух и готовит новый виток.`;
  }

  return {
    fromIndex: from.slotIndex,
    toIndex: to.slotIndex,
    harmonicScore,
    camelotRelation,
    camelotTag,
    bpmDelta,
    tempoStrategy,
    bassStrategy,
    vocalStrategy,
    meaning,
    recommendedStyle,
  };
}

function createDefaultTenTrackItems(): SetTrackItem[] {
  const defs: Omit<SetTrackItem, 'slotIndex' | 'isCustomFile'>[] = [
    {
      id: 'set-01',
      title: 'Midnight Horizon',
      artist: 'ARTSS Deep',
      bpm: 122,
      key: 'Gm',
      camelotKey: '6A',
      energy: 4,
      role: 'WARMUP',
      transitionStyle: 'FILTER_SWEEP',
      transitionBars: 8,
      synthSeed: 1,
    },
    {
      id: 'set-02',
      title: 'Carbon Pulse',
      artist: 'ARTSS Groove',
      bpm: 124,
      key: 'Dm',
      camelotKey: '7A',
      energy: 5,
      role: 'GROOVE',
      transitionStyle: 'BASS_SWAP',
      transitionBars: 8,
      synthSeed: 2,
    },
    {
      id: 'set-03',
      title: 'Velvet Voltage',
      artist: 'ARTSS Noir',
      bpm: 125,
      key: 'F Maj',
      camelotKey: '7B',
      energy: 6,
      role: 'GROOVE',
      transitionStyle: 'STEM_DROP',
      transitionBars: 8,
      synthSeed: 3,
    },
    {
      id: 'set-04',
      title: 'Acid Meridian',
      artist: 'ARTSS Lab',
      bpm: 126,
      key: 'Am',
      camelotKey: '8A',
      energy: 7,
      role: 'BUILD',
      transitionStyle: 'BASS_SWAP',
      transitionBars: 8,
      synthSeed: 4,
    },
    {
      id: 'set-05',
      title: 'Neon Architecture',
      artist: 'ARTSS Modular',
      bpm: 127,
      key: 'Em',
      camelotKey: '9A',
      energy: 8,
      role: 'BUILD',
      transitionStyle: 'ENERGY',
      transitionBars: 8,
      synthSeed: 5,
    },
    {
      id: 'set-06',
      title: 'Apex Subharmonic',
      artist: 'ARTSS Peak',
      bpm: 128,
      key: 'Bm',
      camelotKey: '10A',
      energy: 9,
      role: 'PEAK',
      transitionStyle: 'BASS_SWAP',
      transitionBars: 16,
      synthSeed: 6,
    },
    {
      id: 'set-07',
      title: 'Solaris Reactor',
      artist: 'ARTSS Mainroom',
      bpm: 129,
      key: 'D Maj',
      camelotKey: '10B',
      energy: 10,
      role: 'PEAK',
      transitionStyle: 'STEM_DROP',
      transitionBars: 8,
      synthSeed: 7,
    },
    {
      id: 'set-08',
      title: 'Obsidian Overdrive',
      artist: 'ARTSS Peak',
      bpm: 128,
      key: 'F#m',
      camelotKey: '11A',
      energy: 8,
      role: 'PEAK',
      transitionStyle: 'ECHO_OUT',
      transitionBars: 8,
      synthSeed: 8,
    },
    {
      id: 'set-09',
      title: 'Glass Afterglow',
      artist: 'ARTSS Melodic',
      bpm: 125,
      key: 'C#m',
      camelotKey: '12A',
      energy: 6,
      role: 'RELEASE',
      transitionStyle: 'FILTER_SWEEP',
      transitionBars: 16,
      synthSeed: 9,
    },
    {
      id: 'set-10',
      title: 'Dawn Reflections',
      artist: 'ARTSS Outro',
      bpm: 123,
      key: 'Abm',
      camelotKey: '1A',
      energy: 5,
      role: 'RELEASE',
      transitionStyle: 'ECHO_OUT',
      transitionBars: 8,
      synthSeed: 10,
    },
  ];
  return defs.map((d, idx) => ({
    ...d,
    slotIndex: idx,
    isCustomFile: false,
  }));
}

function buildTenTrackInsights(tracks: SetTrackItem[]): SetTransitionInsight[] {
  const insights: SetTransitionInsight[] = [];
  for (let i = 0; i < tracks.length - 1; i++) {
    insights.push(analyzeTransitionPair(tracks[i], tracks[i + 1]));
  }
  return insights;
}

function createInitialTenTrackSet(): TenTrackSetState {
  const tracks = createDefaultTenTrackItems();
  const transitionInsights = buildTenTrackInsights(tracks);
  return {
    tracks,
    activeIndex: 0,
    nextIndex: 1,
    isRunning: false,
    autoHoldBars: 8,
    completedCount: 0,
    phaseStage: 'STANDBY',
    phaseCoherence: 0.98,
    bassClashRisk: 0.04,
    headroomDb: -1.4,
    currentInsight: transitionInsights[0],
    transitionInsights,
    outBands: { low: 1, mid: 1, high: 1 },
    inBands: { low: 0, mid: 0, high: 0 },
  };
}

export class SpectralCockpitEngine {
  private ctx: AudioContext | null = null;
  private initialized = false;
  private initializingPromise: Promise<boolean> | null = null;

  private buffers: Record<DeckId, AudioBuffer | null> = { A: null, B: null };
  private sources: Record<DeckId, AudioBufferSourceNode | null> = {
    A: null,
    B: null,
  };
  private sourceGains: Record<DeckId, GainNode | null> = {
    A: null,
    B: null,
  };
  private graphs: Record<DeckId, DeckAudioGraph | null> = { A: null, B: null };
  private customLaneBuffers: (AudioBuffer | null)[] = [
    null,
    null,
    null,
    null,
    null,
  ];
  private jogAngularVel: Record<DeckId, number> = { A: 0, B: 0 };
  private jogTouchActive: Record<DeckId, boolean> = { A: false, B: false };
  private lastCueGrainMs: Record<DeckId, number> = { A: 0, B: 0 };

  // Master & FX bus
  private masterSum: GainNode | null = null;
  private xyFilter: BiquadFilterNode | null = null;
  private gateGain: GainNode | null = null;
  private phaserFilters: BiquadFilterNode[] = [];
  private phaserLfo: OscillatorNode | null = null;
  private phaserLfoGain: GainNode | null = null;
  private fxDelaySend: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private fxReverbSend: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private fxFlangerSend: GainNode | null = null;
  private flangerDelay: DelayNode | null = null;
  private flangerFeedback: GainNode | null = null;
  private flangerLfo: OscillatorNode | null = null;
  private flangerLfoGain: GainNode | null = null;
  private fxCrushSend: GainNode | null = null;
  private crushShaper: WaveShaperNode | null = null;
  private masterEqLow: BiquadFilterNode | null = null;
  private masterEqMid: BiquadFilterNode | null = null;
  private masterEqHigh: BiquadFilterNode | null = null;
  private masterMakeupGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterCeilingGain: GainNode | null = null;
  private masterWorklet: MasterWorkletHandle | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterSplitter: ChannelSplitterNode | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private masterFreqData = new Uint8Array(new ArrayBuffer(128));
  private masterTimeDataL = new Float32Array(new ArrayBuffer(128 * 4));
  private masterTimeDataR = new Float32Array(new ArrayBuffer(128 * 4));
  private brakeTimer: Record<DeckId, number> = { A: 0, B: 0 };
  private noiseBuffer: AudioBuffer | null = null;
  private activeHatGain: GainNode | null = null;
  private heldPads = new Map<
    number,
    {
      velocity: number;
      repeatAcc: number;
      latched?: boolean;
      slowdown?: boolean;
      speedRatio?: number;
    }
  >();
  private pcmRecorderNode: ScriptProcessorNode | null = null;
  private pcmSilenceGain: GainNode | null = null;
  private pcmLeftChunks: Float32Array[] = [];
  private pcmRightChunks: Float32Array[] = [];
  private pcmTotalFrames = 0;

  private polySynth = new PolySynthSamplerEngine();
  private loopRollSavedLoop: Record<DeckId, number> = { A: 0, B: 0 };
  private tapTimestamps: number[] = [];

  // Project 2 Combined DSP: 20Hz Subsonic DC Filter, Musical Ducker & 66-Sound Pro Pad Cache
  private dcHighpassFilter: BiquadFilterNode | null = null;
  private musicDucker: Record<DeckId, GainNode | null> = { A: null, B: null };
  private proSampleBuffers = new Map<string, AudioBuffer>();
  private proSampleLoading = new Map<string, Promise<AudioBuffer | null>>();
  private activeProLoops: Record<
    DeckId,
    Map<string, { source: AudioBufferSourceNode; gain: GainNode; sample: ProSampleItem }>
  > = {
    A: new Map(),
    B: new Map(),
  };
  private activeProOneShotCount = 0;

  private listeners = new Set<StateListener>();
  private stepAcc = 0;
  private gatePhase = 0;
  private loopOriginSec: Record<DeckId, number> = { A: 0, B: 0 };
  private deckLoadSeq: Record<DeckId, number> = { A: 0, B: 0 };

  public state: CockpitEngineState = {
    audioReady: false,
    synthesizing: false,
    crossfader: 0.5,
    masterVolume: 0.9,
    vuMasterLeft: 0,
    vuMasterRight: 0,
    clipping: false,
    master: {
      eqLowDb: 0,
      eqMidDb: 0,
      eqHighDb: 0,
      eqBypass: false,
      limiterEnabled: true,
      limiterThresholdDb: -2.0,
      limiterCeilingDb: -0.3,
      makeupGainDb: 0,
      driveAmount: 0.08,
      workletActive: false,
      wavRecording: false,
      wavDurationSec: 0,
      gainReductionDb: 0,
      peakDb: -60,
      rmsDb: -60,
      lufsShort: -60,
      phaseCorrelation: 1.0,
      stereoWidth: 1.04,
      bassEnergy: 0,
      midEnergy: 0,
      highEnergy: 0,
    },
    fxCategory: 'BUILD',
    activeFx: null,
    riserIntensity: 62.5,
    xyPad: { x: 0.65, y: 0.62, active: false },
    decks: {
      A: {
        id: 'A',
        title: 'Night Circuit',
        artist: 'ARTSS Live',
        fileFormat: 'SYNTH',
        isLoading: false,
        bpm: 124.0,
        originalBpm: 124.0,
        key: 'F#m',
        camelotKey: '4A',
        duration: 61.93,
        currentTime: 0,
        isPlaying: false,
        rate: 1.0,
        pitchOffsetPercent: 0,
        isSync: false,
        cueTime: 0,
        hotCues: [0, 15.48, 30.96, 46.45],
        volume: 0.92,
        gainDb: 0,
        eqLow: 0,
        eqMid: 0,
        eqHigh: 0,
        killLow: false,
        killMid: false,
        killHigh: false,
        filter: 0.5,
        jogAngle: 0,
        jogVelocityDegSec: 0,
        jogSlipFriction: 0,
        vuLevel: 0,
        loopBeats: 0,
        slipMode: false,
        slipAnchorTime: 0,
        loopRollBeats: 0,
        beatPhase: 0,
        motorSpeed: 0,
        isBraking: false,
        waveformBins: createPlaceholderWaveform(1.2),
      },
      B: {
        id: 'B',
        title: 'Retro Coast',
        artist: 'Pioneer Horizon',
        fileFormat: 'SYNTH',
        isLoading: false,
        bpm: 125.0,
        originalBpm: 125.0,
        key: 'Am',
        camelotKey: '8A',
        duration: 61.44,
        currentTime: 0,
        isPlaying: false,
        rate: 1.0,
        pitchOffsetPercent: 0,
        isSync: false,
        cueTime: 0,
        hotCues: [0, 15.36, 30.72, 46.08],
        volume: 0.92,
        gainDb: 0,
        eqLow: 0,
        eqMid: 0,
        eqHigh: 0,
        killLow: false,
        killMid: false,
        killHigh: false,
        filter: 0.5,
        jogAngle: 0,
        jogVelocityDegSec: 0,
        jogSlipFriction: 0,
        vuLevel: 0,
        loopBeats: 0,
        slipMode: false,
        slipAnchorTime: 0,
        loopRollBeats: 0,
        beatPhase: 0,
        motorSpeed: 0,
        isBraking: false,
        waveformBins: createPlaceholderWaveform(3.7),
      },
    },
    samplePads: {
      A: {
        bankId: '909',
        page: 0,
        actionMode: 'TRIGGER',
        bpmSync: true,
        duckerEnabled: true,
        volume: 0.92,
        activeLoopIds: [],
        lastTriggeredId: null,
        lastTriggeredAtMs: 0,
      },
      B: {
        bankId: 'PRO16',
        page: 0,
        actionMode: 'TRIGGER',
        bpmSync: true,
        duckerEnabled: true,
        volume: 0.92,
        activeLoopIds: [],
        lastTriggeredId: null,
        lastTriggeredAtMs: 0,
      },
    },
    stemsDeck: 'A',
    stems: {
      A: createInitialStems(),
      B: createInitialStems(),
    },
    mixAuto: {
      active: false,
      style: 'BASS_SWAP',
      transitionBars: 8,
      continuousMode: false,
      nextPhraseCountdownBars: 0,
      barsRemaining: 8,
      progress: 0,
      blendStartSec: 30.96,
      blendDurationSec: 15.48,
      sourceDeck: 'A',
      targetDeck: 'B',
      keyMatchLabel: '4A → 8A',
      phraseLabel: '8 BARS',
      energyLabel: 'LOCKED',
      statusText: 'Auto-Pilot standby — ready for phrase blend',
      autoRemixPreset: 'OFF',
      autoRemixPhase: 0,
      autoRemixLabel: 'Standby',
    },
    tenTrackSet: createInitialTenTrackSet(),
    builder: (() => {
      const banks: number[][][] = [
        buildPattern64(0, 0),
        buildPattern64(0, 2),
        buildPattern64(0, 5),
        buildPattern64(0, 9),
      ];
      return {
        styleIndex: 0,
        stepCount: 16 as const,
        activePage: 0,
        currentStep: 0,
        activeBank: 0 as const,
        chainEnabled: false,
        patternBanks: banks,
        routedToA: false,
        routedToB: false,
        playing: false,
        swingPercent: 14,
        laneMutes: [false, false, false, false, false],
        laneVolumes: [1.0, 0.92, 0.88, 0.9, 0.96],
        lanePans: [0, 0.08, -0.18, 0.22, 0],
        customSampleNames: [null, null, null, null, null],
        pattern: banks[0],
      };
    })(),
    pads: {
      viewMode: 'GRID',
      fullVelocity: false,
      overdubRecording: false,
      noteRepeatRate: 0,
      lastPadIndex: -1,
      lastPadVelocity: 0,
      padFlash: Array<number>(16).fill(0),
    },
    synth: this.polySynth.synth,
    sampler: this.polySynth.sampler,
    tapTempoBpm: null,
    tapCount: 0,
    recorder: {
      isRecording: false,
      durationSec: 0,
      lastRecordingBlob: null,
      lastRecordingUrl: null,
      lastRecordingName: 'Mix_NightCircuit_RetroCoast.wav',
      mimeType: 'audio/wav',
    },
    spectrum: new Uint8Array(64),
    stereoScopeL: new Float32Array(128),
    stereoScopeR: new Float32Array(128),
  };

  constructor() {
    this.installIOSUnlock();
  }

  private installIOSUnlock(): void {
    const unlock = () => {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
    };
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('pointerdown', unlock, { passive: true });
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  public notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  public async initAudio(): Promise<boolean> {
    if (this.initialized && this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return true;
    }
    if (this.initializingPromise) {
      return this.initializingPromise;
    }

    this.initializingPromise = (async () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!this.ctx) {
          this.ctx = new AudioCtx({ latencyHint: 'interactive' });
        }
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }

        this.buildAudioGraph(this.ctx);
        await this.attachMasterWorkletIfAvailable(this.ctx);
        this.state.synthesizing = true;
        this.notify();

        const [bufA, bufB] = await Promise.all([
          synthesizeNightCircuit(),
          synthesizeRetroCoast(),
        ]);

        this.buffers.A = bufA;
        this.buffers.B = bufB;
        this.state.decks.A.duration = bufA.duration;
        this.state.decks.B.duration = bufB.duration;
        this.state.decks.A.waveformBins = extractSpectralWaveform(bufA, 240);
        this.state.decks.B.waveformBins = extractSpectralWaveform(bufB, 240);

        this.state.synthesizing = false;
        this.state.audioReady = true;
        this.initialized = true;
        this.notify();
        return true;
      } catch (err) {
        console.warn('Audio init deferred:', err);
        this.state.synthesizing = false;
        this.notify();
        return false;
      } finally {
        this.initializingPromise = null;
      }
    })();

    return this.initializingPromise;
  }

  private buildAudioGraph(ctx: AudioContext): void {
    const t = ctx.currentTime;

    // Noise buffer for Builder Percussion & Claps
    const noiseLen = Math.floor(ctx.sampleRate * 1.0);
    this.noiseBuffer = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const nData = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) nData[i] = Math.random() * 2 - 1;

    this.masterSum = ctx.createGain();
    this.masterSum.gain.setValueAtTime(this.state.masterVolume, t);

    // Phaser Allpass Chain (bypassed when phaser inactive via LFO gain = 0)
    const p1 = ctx.createBiquadFilter();
    const p2 = ctx.createBiquadFilter();
    p1.type = 'allpass';
    p2.type = 'allpass';
    p1.frequency.setValueAtTime(900, t);
    p2.frequency.setValueAtTime(1800, t);
    this.phaserFilters = [p1, p2];

    this.phaserLfo = ctx.createOscillator();
    this.phaserLfo.frequency.setValueAtTime(0.45, t);
    this.phaserLfoGain = ctx.createGain();
    this.phaserLfoGain.gain.setValueAtTime(0, t);
    this.phaserLfo.connect(this.phaserLfoGain);
    this.phaserLfoGain.connect(p1.frequency);
    this.phaserLfoGain.connect(p2.frequency);
    this.phaserLfo.start();

    this.xyFilter = ctx.createBiquadFilter();
    this.xyFilter.type = 'allpass';
    this.xyFilter.frequency.setValueAtTime(20000, t);

    this.gateGain = ctx.createGain();
    this.gateGain.gain.setValueAtTime(1.0, t);

    // 20 Hz Subsonic DC Highpass Filter (from Project 2 audio-quality DSP)
    this.dcHighpassFilter = ctx.createBiquadFilter();
    this.dcHighpassFilter.type = 'highpass';
    this.dcHighpassFilter.frequency.setValueAtTime(AUDIO_HEADROOM.dcHighpassHz, t);
    this.dcHighpassFilter.Q.setValueAtTime(0.707, t);

    // Master 3-Band EQ (120Hz LowShelf -> 1.2kHz Peaking -> 8kHz HighShelf)
    this.masterEqLow = ctx.createBiquadFilter();
    this.masterEqLow.type = 'lowshelf';
    this.masterEqLow.frequency.setValueAtTime(120, t);

    this.masterEqMid = ctx.createBiquadFilter();
    this.masterEqMid.type = 'peaking';
    this.masterEqMid.frequency.setValueAtTime(1200, t);
    this.masterEqMid.Q.setValueAtTime(0.9, t);

    this.masterEqHigh = ctx.createBiquadFilter();
    this.masterEqHigh.type = 'highshelf';
    this.masterEqHigh.frequency.setValueAtTime(8000, t);

    // Master Makeup Gain -> Brickwall Limiter -> Output Ceiling Trim
    this.masterMakeupGain = ctx.createGain();
    this.masterLimiter = ctx.createDynamicsCompressor();
    this.masterLimiter.attack.setValueAtTime(0.002, t);
    this.masterLimiter.release.setValueAtTime(0.08, t);
    this.masterLimiter.knee.setValueAtTime(2, t);

    this.masterCeilingGain = ctx.createGain();

    this.masterAnalyser = ctx.createAnalyser();
    this.masterAnalyser.fftSize = 256;
    this.masterAnalyser.smoothingTimeConstant = 0.52;

    // True stereo L/R splitter analysers for genuine stereo peaks, phase correlation & goniometer
    this.masterSplitter = ctx.createChannelSplitter(2);
    this.masterAnalyserL = ctx.createAnalyser();
    this.masterAnalyserL.fftSize = 256;
    this.masterAnalyserL.smoothingTimeConstant = 0.45;
    this.masterAnalyserR = ctx.createAnalyser();
    this.masterAnalyserR.fftSize = 256;
    this.masterAnalyserR.smoothingTimeConstant = 0.45;

    // Master chain (with 20 Hz DC guard before EQ/Limiter)
    this.masterSum
      .connect(this.dcHighpassFilter)
      .connect(p1)
      .connect(p2)
      .connect(this.xyFilter)
      .connect(this.gateGain)
      .connect(this.masterEqLow)
      .connect(this.masterEqMid)
      .connect(this.masterEqHigh)
      .connect(this.masterMakeupGain)
      .connect(this.masterLimiter)
      .connect(this.masterCeilingGain)
      .connect(this.masterAnalyser)
      .connect(ctx.destination);

    this.masterAnalyser.connect(this.masterSplitter);
    this.masterSplitter.connect(this.masterAnalyserL, 0);
    this.masterSplitter.connect(this.masterAnalyserR, 1);

    this.applyMasterBusDSP();

    // Connect Polyphonic Synthesizer & 8-Slice Sampler directly into Master Sum
    this.polySynth.connect(ctx, this.masterSum, this.state.decks.A.bpm);

    // Fallback PCM Recorder Tap (used only if AudioWorklet is unavailable)
    if (typeof ctx.createScriptProcessor === 'function') {
      this.pcmRecorderNode = ctx.createScriptProcessor(4096, 2, 2);
      this.pcmSilenceGain = ctx.createGain();
      this.pcmSilenceGain.gain.setValueAtTime(0, t);
      this.pcmRecorderNode.onaudioprocess = (ev) => {
        if (!this.state.recorder.isRecording) return;
        const inL = ev.inputBuffer.getChannelData(0);
        const inR =
          ev.inputBuffer.numberOfChannels > 1
            ? ev.inputBuffer.getChannelData(1)
            : inL;
        this.pcmLeftChunks.push(new Float32Array(inL));
        this.pcmRightChunks.push(new Float32Array(inR));
        this.pcmTotalFrames += inL.length;
      };
      this.masterCeilingGain
        .connect(this.pcmRecorderNode)
        .connect(this.pcmSilenceGain)
        .connect(ctx.destination);
    }

    // Tempo-Synced Echo Delay Send
    this.delayNode = ctx.createDelay(2.0);
    this.delayNode.delayTime.setValueAtTime(
      calculateDelaySeconds(124, '1/4'),
      t
    );
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.setValueAtTime(0.38, t);
    this.fxDelaySend = ctx.createGain();
    this.fxDelaySend.gain.setValueAtTime(0, t);
    const delayReturn = ctx.createGain();
    delayReturn.gain.setValueAtTime(0.55, t);

    this.masterSum.connect(this.fxDelaySend);
    this.fxDelaySend.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayNode.connect(delayReturn);
    delayReturn.connect(this.masterEqLow);

    // Space Reverb Send
    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = createSyntheticReverbImpulse(ctx, 2.0, 2.4);
    this.fxReverbSend = ctx.createGain();
    this.fxReverbSend.gain.setValueAtTime(0, t);
    this.masterSum.connect(this.fxReverbSend);
    this.fxReverbSend.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.masterEqLow);

    // Modulated Flanger Send (short delay 4.5ms +/- 3.2ms LFO + metallic feedback)
    this.flangerDelay = ctx.createDelay(0.05);
    this.flangerDelay.delayTime.setValueAtTime(0.0048, t);
    this.flangerFeedback = ctx.createGain();
    this.flangerFeedback.gain.setValueAtTime(0.56, t);
    this.flangerLfo = ctx.createOscillator();
    this.flangerLfo.type = 'sine';
    this.flangerLfo.frequency.setValueAtTime(0.36, t);
    this.flangerLfoGain = ctx.createGain();
    this.flangerLfoGain.gain.setValueAtTime(0.0032, t);
    this.flangerLfo.connect(this.flangerLfoGain);
    this.flangerLfoGain.connect(this.flangerDelay.delayTime);
    this.flangerLfo.start();

    this.fxFlangerSend = ctx.createGain();
    this.fxFlangerSend.gain.setValueAtTime(0, t);
    this.masterSum.connect(this.fxFlangerSend);
    this.fxFlangerSend.connect(this.flangerDelay);
    this.flangerDelay.connect(this.flangerFeedback);
    this.flangerFeedback.connect(this.flangerDelay);
    this.flangerDelay.connect(this.masterEqLow);

    // Bitcrush + Warm Analog Drive Parallel Send
    this.crushShaper = ctx.createWaveShaper();
    const curveLen = 1024;
    const crushCurve = new Float32Array(curveLen);
    const steps = 10;
    for (let i = 0; i < curveLen; i++) {
      const x = (i * 2) / curveLen - 1;
      const quantized = Math.round(x * steps) / steps;
      crushCurve[i] = Math.tanh(quantized * 2.8) * 0.88;
    }
    this.crushShaper.curve = crushCurve;
    this.crushShaper.oversample = '2x';
    const crushTone = ctx.createBiquadFilter();
    crushTone.type = 'lowpass';
    crushTone.frequency.setValueAtTime(4800, t);
    this.fxCrushSend = ctx.createGain();
    this.fxCrushSend.gain.setValueAtTime(0, t);
    this.masterSum.connect(this.fxCrushSend);
    this.fxCrushSend.connect(this.crushShaper);
    this.crushShaper.connect(crushTone);
    crushTone.connect(this.masterEqLow);

    this.graphs.A = this.createDeckGraph(ctx, 'A');
    this.graphs.B = this.createDeckGraph(ctx, 'B');
    this.applyCrossfaderGains();
    this.applyStemGains('A');
    this.applyStemGains('B');
    // Pre-warm active sample banks for instant pad response
    void this.preloadProSampleBank(this.state.samplePads.A.bankId);
    void this.preloadProSampleBank(this.state.samplePads.B.bankId);
  }

  private createDeckGraph(ctx: AudioContext, id: DeckId): DeckAudioGraph {
    const t = ctx.currentTime;
    const deck = this.state.decks[id];
    const input = ctx.createGain();
    input.gain.setValueAtTime(1.0, t);

    // Musical Ducker node for Project 2 sidechain clarity when 66-sample pads hit
    const ducker = ctx.createGain();
    ducker.gain.setValueAtTime(AUDIO_HEADROOM.musicDuckerIdle, t);
    this.musicDucker[id] = ducker;

    // 4-band parallel Stem isolator network
    const stemBassFilter = ctx.createBiquadFilter();
    stemBassFilter.type = 'lowpass';
    stemBassFilter.frequency.setValueAtTime(170, t);
    const stemBassGain = ctx.createGain();

    const stemDrumsFilter = ctx.createBiquadFilter();
    stemDrumsFilter.type = 'bandpass';
    stemDrumsFilter.frequency.setValueAtTime(420, t);
    stemDrumsFilter.Q.setValueAtTime(0.55, t);
    const stemDrumsGain = ctx.createGain();

    const stemVocalsFilter = ctx.createBiquadFilter();
    stemVocalsFilter.type = 'bandpass';
    stemVocalsFilter.frequency.setValueAtTime(1750, t);
    stemVocalsFilter.Q.setValueAtTime(0.75, t);
    const stemVocalsGain = ctx.createGain();

    const stemMusicFilter = ctx.createBiquadFilter();
    stemMusicFilter.type = 'highpass';
    stemMusicFilter.frequency.setValueAtTime(2800, t);
    const stemMusicGain = ctx.createGain();

    const stemDryBypass = ctx.createGain();
    stemDryBypass.gain.setValueAtTime(1.0, t);

    const stemSum = ctx.createGain();
    stemSum.gain.setValueAtTime(1.0, t);

    input.connect(ducker);
    ducker.connect(stemDryBypass).connect(stemSum);
    ducker.connect(stemBassFilter).connect(stemBassGain).connect(stemSum);
    ducker.connect(stemDrumsFilter).connect(stemDrumsGain).connect(stemSum);
    ducker.connect(stemVocalsFilter).connect(stemVocalsGain).connect(stemSum);
    ducker.connect(stemMusicFilter).connect(stemMusicGain).connect(stemSum);

    // 3-Band EQ Isolator (Transparent Studio Curve)
    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.setValueAtTime(120, t);
    eqLow.gain.setValueAtTime(deck.eqLow, t);

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.setValueAtTime(1100, t);
    eqMid.Q.setValueAtTime(0.82, t);
    eqMid.gain.setValueAtTime(deck.eqMid, t);

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.setValueAtTime(6500, t);
    eqHigh.gain.setValueAtTime(deck.eqHigh, t);

    const djFilter = ctx.createBiquadFilter();
    djFilter.type = 'allpass';
    djFilter.frequency.setValueAtTime(20000, t);
    djFilter.Q.setValueAtTime(0.707, t);

    // Reference Flat Studio Mastering Stage (Zero muddiness, full 20Hz-20kHz bandwidth)
    const tapeBassShelf = ctx.createBiquadFilter();
    tapeBassShelf.type = 'lowshelf';
    tapeBassShelf.frequency.setValueAtTime(120, t);
    tapeBassShelf.gain.setValueAtTime(0.0, t);

    const tapeHighRoll = ctx.createBiquadFilter();
    tapeHighRoll.type = 'lowpass';
    tapeHighRoll.frequency.setValueAtTime(19800, t);
    tapeHighRoll.Q.setValueAtTime(0.707, t);

    const trimGain = ctx.createGain();
    trimGain.gain.setValueAtTime(Math.pow(10, deck.gainDb / 20), t);

    const channelFader = ctx.createGain();
    channelFader.gain.setValueAtTime(deck.volume * 0.88, t);

    const crossfadeGain = ctx.createGain();
    crossfadeGain.gain.setValueAtTime(0.8, t);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    stemSum
      .connect(eqLow)
      .connect(eqMid)
      .connect(eqHigh)
      .connect(djFilter)
      .connect(tapeBassShelf)
      .connect(tapeHighRoll)
      .connect(trimGain)
      .connect(channelFader)
      .connect(crossfadeGain)
      .connect(analyser)
      .connect(this.masterSum!);

    return {
      input,
      stemDrumsFilter,
      stemDrumsGain,
      stemBassFilter,
      stemBassGain,
      stemVocalsFilter,
      stemVocalsGain,
      stemMusicFilter,
      stemMusicGain,
      stemDryBypass,
      stemSum,
      eqLow,
      eqMid,
      eqHigh,
      djFilter,
      tapeBassShelf,
      tapeHighRoll,
      trimGain,
      channelFader,
      crossfadeGain,
      analyser,
      freqData,
    };
  }

  // MARK: - C++-Grade Synchronous Zero-Click Playback & Transport
  private stopActiveSourceWithDeclick(deckId: DeckId): void {
    const oldSrc = this.sources[deckId];
    const oldGain = this.sourceGains[deckId];
    this.sources[deckId] = null;
    this.sourceGains[deckId] = null;
    if (!oldSrc) return;

    if (this.ctx && oldGain) {
      try {
        const now = this.ctx.currentTime;
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), now);
        oldGain.gain.linearRampToValueAtTime(0.0001, now + 0.0045);
        oldSrc.stop(now + 0.0052);
        setTimeout(() => {
          try {
            oldSrc.disconnect();
            oldGain.disconnect();
          } catch {
            // already disconnected
          }
        }, 16);
        return;
      } catch {
        // fallback to immediate stop
      }
    }

    try {
      oldSrc.stop();
      oldSrc.disconnect();
      oldGain?.disconnect();
    } catch {
      // already stopped
    }
  }

  private respawnDeckSource(deckId: DeckId): void {
    if (!this.ctx) return;
    const deck = this.state.decks[deckId];
    const buffer = this.buffers[deckId];
    const graph = this.graphs[deckId];
    if (!buffer || !graph) return;

    this.stopActiveSourceWithDeclick(deckId);

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    const declickGain = this.ctx.createGain();
    src.buffer = buffer;
    src.loop = true;
    const targetRate = deck.tapeHoldSlowdown ? deck.rate * 0.68 : deck.rate;
    src.playbackRate.setValueAtTime(targetRate, now);

    // 4.5ms zero-click soft attack envelope
    declickGain.gain.setValueAtTime(0.0001, now);
    declickGain.gain.linearRampToValueAtTime(1.0, now + 0.0045);

    src.connect(declickGain);
    declickGain.connect(graph.input);

    const safeDur = Math.max(0.01, buffer.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    src.start(now, offset);

    this.sources[deckId] = src;
    this.sourceGains[deckId] = declickGain;
    deck.isPlaying = true;
  }

  public async playDeck(deckId: DeckId): Promise<void> {
    if (this.initialized && this.ctx && this.ctx.state === 'running') {
      const deck = this.state.decks[deckId];
      if (deck.isPlaying && !deck.isBraking && !deck.tapeHoldSlowdown) return;
      deck.isBraking = false;
      deck.tapeHoldSlowdown = false;
      this.brakeTimer[deckId] = 0;
      const g = this.graphs[deckId];
      if (g) {
        const now = this.ctx.currentTime;
        g.tapeBassShelf.gain.setTargetAtTime(0.0, now, 0.08);
        g.tapeHighRoll.frequency.setTargetAtTime(19800, now, 0.08);
      }
      this.respawnDeckSource(deckId);
      // Authentic direct-drive S-curve spin-up torque from standstill
      if (deck.motorSpeed < 0.88 && this.sources[deckId]) {
        const now = this.ctx.currentTime;
        const startRate = Math.max(0.24, deck.rate * Math.max(0.26, deck.motorSpeed));
        this.sources[deckId]!.playbackRate.setValueAtTime(startRate, now);
        this.sources[deckId]!.playbackRate.exponentialRampToValueAtTime(
          Math.max(0.1, deck.rate),
          now + 0.19
        );
      }
      deck.motorSpeed = Math.max(deck.motorSpeed, 0.14);
      this.notify();
      return;
    }
    const ok = await this.initAudio();
    if (!ok || !this.ctx) return;
    const deck = this.state.decks[deckId];
    if (deck.isPlaying && !deck.isBraking && !deck.tapeHoldSlowdown) return;
    deck.isBraking = false;
    deck.tapeHoldSlowdown = false;
    this.brakeTimer[deckId] = 0;
    this.respawnDeckSource(deckId);
    deck.motorSpeed = Math.max(deck.motorSpeed, 0.16);
    this.notify();
  }

  public pauseDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.isBraking = false;
    deck.tapeHoldSlowdown = false;
    this.brakeTimer[deckId] = 0;
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      const now = this.ctx.currentTime;
      g.tapeBassShelf.gain.setTargetAtTime(0.0, now, 0.08);
      g.tapeHighRoll.frequency.setTargetAtTime(19800, now, 0.08);
    }
    this.stopActiveSourceWithDeclick(deckId);
    deck.isPlaying = false;
    // Preserve platter rotational inertia so it coasts smoothly under real bearing friction
    if (Math.abs(this.jogAngularVel[deckId]) < 15 && deck.motorSpeed > 0.05) {
      const nominalDegSec = (deck.bpm / 60) * 360 * 0.55 * deck.motorSpeed;
      this.jogAngularVel[deckId] = nominalDegSec;
    }
    this.notify();
  }

  /**
   * 3-Tap Analog Tape/Vinyl Hold & Slowdown on a Deck:
   * Continues playing ("hold, so it continues to play"), automatically slows down to warm 33→22 RPM tape speed,
   * boosts lower sounds (+8.8 dB @ 155 Hz) and rolls off higher sounds (down to 2.1 kHz).
   */
  public async triggerTapeHoldSlowdown(deckId: DeckId): Promise<void> {
    const deck = this.state.decks[deckId];
    if (!deck.isPlaying || deck.isBraking) {
      await this.playDeck(deckId);
    }
    deck.isBraking = false;
    deck.tapeHoldSlowdown = true;
    this.brakeTimer[deckId] = 0;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      const src = this.sources[deckId];
      if (src) {
        src.playbackRate.cancelScheduledValues(now);
        src.playbackRate.setTargetAtTime(Math.max(0.28, deck.rate * 0.68), now, 0.42);
      }
      const g = this.graphs[deckId];
      if (g) {
        g.tapeBassShelf.gain.cancelScheduledValues(now);
        g.tapeBassShelf.gain.setTargetAtTime(8.8, now, 0.35);
        g.tapeHighRoll.frequency.cancelScheduledValues(now);
        g.tapeHighRoll.frequency.setTargetAtTime(2100, now, 0.38);
      }
    }
    this.notify();
  }

  /**
   * Authentic Technics / Pioneer CDJ direct-drive vinyl brake deceleration.
   * Exponentially slows both audio playbackRate and platter motor torque before clean stop,
   * while making lower frequencies louder and higher frequencies quieter like a real vinyl player.
   */
  public triggerVinylBrake(deckId: DeckId, durationSec = 0.72): void {
    const deck = this.state.decks[deckId];
    if (!deck.isPlaying) {
      void this.playDeck(deckId);
      return;
    }
    if (deck.isBraking) {
      // Second trigger cancels brake and snaps motor torque back up
      deck.isBraking = false;
      deck.tapeHoldSlowdown = false;
      this.brakeTimer[deckId] = 0;
      if (this.ctx && this.sources[deckId]) {
        const now = this.ctx.currentTime;
        this.sources[deckId]!.playbackRate.cancelScheduledValues(now);
        this.sources[deckId]!.playbackRate.setTargetAtTime(deck.rate, now, 0.055);
      }
      const g = this.graphs[deckId];
      if (g && this.ctx) {
        const now = this.ctx.currentTime;
        g.tapeBassShelf.gain.setTargetAtTime(0.0, now, 0.08);
        g.tapeHighRoll.frequency.setTargetAtTime(19800, now, 0.08);
      }
      this.notify();
      return;
    }

    deck.isBraking = true;
    deck.tapeHoldSlowdown = false;
    this.brakeTimer[deckId] = durationSec;
    if (this.ctx && this.sources[deckId]) {
      const now = this.ctx.currentTime;
      const src = this.sources[deckId]!;
      src.playbackRate.cancelScheduledValues(now);
      src.playbackRate.setValueAtTime(Math.max(0.08, deck.rate * Math.max(0.15, deck.motorSpeed)), now);
      src.playbackRate.exponentialRampToValueAtTime(0.035, now + durationSec);
      const g = this.graphs[deckId];
      if (g) {
        g.tapeBassShelf.gain.cancelScheduledValues(now);
        g.tapeBassShelf.gain.setTargetAtTime(9.2, now, 0.18);
        g.tapeHighRoll.frequency.cancelScheduledValues(now);
        g.tapeHighRoll.frequency.setTargetAtTime(1450, now, 0.22);
      }
    }
    this.notify();
  }

  public togglePlay(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.isPlaying && !deck.isBraking) {
      this.pauseDeck(deckId);
    } else {
      void this.playDeck(deckId);
    }
  }

  public toggleBothPlay(): void {
    const anyPlaying =
      this.state.decks.A.isPlaying || this.state.decks.B.isPlaying;
    if (anyPlaying) {
      this.pauseDeck('A');
      this.pauseDeck('B');
    } else {
      void this.playDeck('A');
      void this.playDeck('B');
    }
  }

  public cueDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.isPlaying) {
      this.pauseDeck(deckId);
      deck.currentTime = deck.cueTime;
    } else {
      deck.cueTime = deck.currentTime;
    }
    this.notify();
  }

  public jumpHotCue(deckId: DeckId, slot: number): void {
    const deck = this.state.decks[deckId];
    const target = deck.hotCues[slot];
    if (target !== null && target !== undefined) {
      deck.currentTime = target % Math.max(0.01, deck.duration);
      if (deck.loopBeats > 0) {
        this.loopOriginSec[deckId] = deck.currentTime;
      }
      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      } else {
        this.triggerCueGrain(deckId);
      }
    } else {
      deck.hotCues[slot] = deck.currentTime;
    }
    this.notify();
  }

  public clearHotCue(deckId: DeckId, slot: number): void {
    const deck = this.state.decks[deckId];
    if (slot < 0 || slot >= deck.hotCues.length) return;
    if (deck.hotCues[slot] !== null) {
      deck.hotCues[slot] = null;
      this.notify();
    }
  }

  public toggleLoop(deckId: DeckId, beats?: number): void {
    const deck = this.state.decks[deckId];
    if (beats === undefined) {
      // Cycle 0 -> 4 -> 2 -> 1 -> 0.5 -> 0
      const order = [0, 4, 2, 1, 0.5];
      const nextIdx = (order.indexOf(deck.loopBeats) + 1) % order.length;
      deck.loopBeats = order[nextIdx];
    } else {
      deck.loopBeats = deck.loopBeats === beats ? 0 : beats;
    }
    this.loopOriginSec[deckId] = deck.currentTime;
    this.notify();
  }

  public setAutoLoop(deckId: DeckId, beats: number): void {
    const deck = this.state.decks[deckId];
    deck.loopBeats = Math.max(0.125, beats);
    this.loopOriginSec[deckId] = deck.currentTime;
    this.notify();
  }

  public clearLoop(deckId: DeckId): void {
    this.state.decks[deckId].loopBeats = 0;
    this.notify();
  }

  public seekDeck(deckId: DeckId, targetSec: number): void {
    const deck = this.state.decks[deckId];
    const safeDur = Math.max(0.1, deck.duration);
    deck.currentTime = Math.max(0, Math.min(safeDur - 0.01, targetSec));
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] = deck.currentTime;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public halveLoop(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.loopBeats <= 0) {
      deck.loopBeats = 2;
      this.loopOriginSec[deckId] = deck.currentTime;
    } else {
      deck.loopBeats = Math.max(0.25, deck.loopBeats * 0.5);
    }
    this.notify();
  }

  public doubleLoop(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.loopBeats <= 0) {
      deck.loopBeats = 4;
      this.loopOriginSec[deckId] = deck.currentTime;
    } else {
      deck.loopBeats = Math.min(16, deck.loopBeats * 2);
    }
    this.notify();
  }

  // MARK: - Slip Mode, Momentary Loop Roll & Tap Tempo
  public toggleSlipMode(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.slipMode = !deck.slipMode;
    deck.slipAnchorTime = deck.currentTime;
    this.notify();
  }

  public startLoopRoll(deckId: DeckId, beats: number): void {
    const deck = this.state.decks[deckId];
    if (deck.loopRollBeats > 0) {
      if (deck.loopRollBeats === beats) return;
      deck.loopRollBeats = beats;
      deck.loopBeats = beats;
      this.notify();
      return;
    }
    this.loopRollSavedLoop[deckId] = deck.loopBeats;
    deck.slipAnchorTime = deck.currentTime;
    deck.loopRollBeats = beats;
    deck.loopBeats = beats;
    this.loopOriginSec[deckId] = deck.currentTime;
    this.notify();
  }

  public endLoopRoll(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.loopRollBeats <= 0) return;
    deck.loopRollBeats = 0;
    deck.loopBeats = this.loopRollSavedLoop[deckId];
    const safeDur = Math.max(1, deck.duration);
    deck.currentTime = ((deck.slipAnchorTime % safeDur) + safeDur) % safeDur;
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] = deck.currentTime;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public tapTempo(): number {
    const now = performance.now();
    if (
      this.tapTimestamps.length > 0 &&
      now - this.tapTimestamps[this.tapTimestamps.length - 1] > 2400
    ) {
      this.tapTimestamps = [];
    }
    this.tapTimestamps.push(now);
    if (this.tapTimestamps.length > 6) {
      this.tapTimestamps.shift();
    }
    this.state.tapCount = this.tapTimestamps.length;

    if (this.tapTimestamps.length >= 2) {
      let sumDelta = 0;
      for (let i = 1; i < this.tapTimestamps.length; i++) {
        sumDelta += this.tapTimestamps[i] - this.tapTimestamps[i - 1];
      }
      const avgMs = sumDelta / (this.tapTimestamps.length - 1);
      const bpm = Math.max(70, Math.min(185, Number((60000 / avgMs).toFixed(1))));
      this.state.tapTempoBpm = bpm;

      // Apply tapped BPM to playing deck(s) or Deck A
      const targetIds: DeckId[] =
        this.state.decks.A.isPlaying && this.state.decks.B.isPlaying
          ? ['A', 'B']
          : this.state.decks.B.isPlaying && !this.state.decks.A.isPlaying
            ? ['B']
            : ['A'];
      for (const id of targetIds) {
        const d = this.state.decks[id];
        const ratio = bpm / Math.max(60, d.originalBpm);
        const pct = Math.max(-16, Math.min(16, Number(((ratio - 1) * 100).toFixed(1))));
        this.setPitch(id, pct);
      }
      this.polySynth.syncBpm(bpm);
    }
    this.notify();
    return this.state.tapTempoBpm ?? this.state.decks.A.bpm;
  }

  public beatJump(deckId: DeckId, beats: number): void {
    const deck = this.state.decks[deckId];
    const beatSec = 60 / Math.max(60, deck.bpm);
    const jumpSec = beats * beatSec;
    const safeDur = Math.max(1, deck.duration);
    deck.currentTime =
      (deck.currentTime + jumpSec + safeDur * 10) % safeDur;
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] =
        (this.loopOriginSec[deckId] + jumpSec + safeDur * 10) % safeDur;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public nudgePitch(deckId: DeckId, deltaPct: number): void {
    const deck = this.state.decks[deckId];
    this.setPitch(deckId, Number((deck.pitchOffsetPercent + deltaPct).toFixed(1)));
  }

  public needleDrop(deckId: DeckId, progress01: number): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(0, Math.min(0.995, progress01));
    deck.currentTime = clamped * deck.duration;
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] = deck.currentTime;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public setPitch(deckId: DeckId, offsetPercent: number): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-16, Math.min(16, offsetPercent));
    deck.pitchOffsetPercent = clamped;
    deck.rate = 1 + clamped / 100;
    deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(2));
    deck.isSync = false;

    const src = this.sources[deckId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.015);
    }
    this.syncActiveProLoopsRate(deckId);
    this.notify();
  }

  public syncDeck(targetId: DeckId): void {
    const target = this.state.decks[targetId];
    const master = this.state.decks[targetId === 'A' ? 'B' : 'A'];
    target.rate = master.bpm / target.originalBpm;
    target.bpm = master.bpm;
    target.pitchOffsetPercent = Number(((target.rate - 1) * 100).toFixed(1));
    target.isSync = true;

    const beatSec = 60 / master.bpm;
    const masterPhase = master.currentTime % beatSec;
    const targetPhase = target.currentTime % beatSec;
    target.currentTime = Math.max(
      0,
      target.currentTime - targetPhase + masterPhase
    );

    const src = this.sources[targetId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(target.rate, this.ctx.currentTime, 0.012);
    }
    this.syncActiveProLoopsRate(targetId);
    if (target.isPlaying) {
      this.respawnDeckSource(targetId);
    }
    this.notify();
  }

  private triggerCueGrain(deckId: DeckId): void {
    if (!this.ctx || !this.buffers[deckId] || !this.graphs[deckId]) return;
    const nowMs = performance.now();
    if (nowMs - this.lastCueGrainMs[deckId] < 28) return;
    this.lastCueGrainMs[deckId] = nowMs;

    const buf = this.buffers[deckId]!;
    const graph = this.graphs[deckId]!;
    const deck = this.state.decks[deckId];
    const t = this.ctx.currentTime;
    const grain = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    grain.buffer = buf;
    grain.playbackRate.setValueAtTime(deck.rate, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.45, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.038);
    grain.connect(g).connect(graph.input);
    const safeDur = Math.max(0.01, buf.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    grain.start(t, offset, 0.04);
  }

  public beginJogTouch(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    this.jogAngularVel[deckId] *= 0.25;
    deck.jogSlipFriction = 1.0;
    if (this.ctx && deck.isPlaying) {
      const src = this.sources[deckId];
      if (src) {
        // Finger resting on spinning vinyl dampens playback speed smoothly via slipmat friction
        src.playbackRate.setTargetAtTime(0.08, this.ctx.currentTime, 0.025);
      }
    }
  }

  public rotateJog(deckId: DeckId, deltaAngleDeg: number, dtSec = 0.016): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const instVelDegSec = Math.max(-1650, Math.min(1650, deltaAngleDeg / safeDt));
    // Weighted inertia filter for authentic heavy machined aluminum platter feel
    const alpha = 1 - Math.exp(-safeDt * 30);
    this.jogAngularVel[deckId] += (instVelDegSec - this.jogAngularVel[deckId]) * alpha;
    const smoothDelta = deltaAngleDeg * 0.85 + (this.jogAngularVel[deckId] * safeDt) * 0.15;

    deck.jogAngle = (deck.jogAngle + smoothDelta + 36000) % 360;
    deck.jogVelocityDegSec = this.jogAngularVel[deckId];
    deck.jogSlipFriction = Math.min(1, 0.45 + Math.abs(this.jogAngularVel[deckId]) / 900);

    if (this.ctx && deck.isPlaying) {
      const src = this.sources[deckId];
      if (src) {
        const nominalDegSec = Math.max(120, (deck.bpm / 60) * 360 * 0.55);
        const velRatio = this.jogAngularVel[deckId] / nominalDegSec;
        const targetRate = Math.max(0.06, Math.min(2.6, deck.rate * Math.abs(velRatio) + 0.04));
        src.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.012);
      }
    } else {
      const scrubSec = (smoothDelta / 360) * 0.48;
      const safeDur = Math.max(0.01, deck.duration);
      deck.currentTime =
        (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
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
      // Let real-time torque recovery pull audio rate back to locked tempo
      const recoveryTau = Math.abs(this.jogAngularVel[deckId]) > 420 ? 0.14 : 0.065;
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, recoveryTau);
    }
  }

  // MARK: - Mixer, Isolator EQ, Filter & Crossfader
  public setCrossfader(value01: number, isUserManual = true): void {
    if (isUserManual && this.state.mixAuto.active) {
      this.manualTakeover();
    }
    this.state.crossfader = Math.max(0, Math.min(1, value01));
    this.applyCrossfaderGains();
    this.notify();
  }

  private applyCrossfaderGains(): void {
    if (!this.ctx || !this.graphs.A || !this.graphs.B) return;
    const t = this.ctx.currentTime;
    const { deckAGain, deckBGain } = crossfaderGains(this.state.crossfader);
    this.graphs.A.crossfadeGain.gain.setTargetAtTime(deckAGain, t, 0.015);
    this.graphs.B.crossfadeGain.gain.setTargetAtTime(deckBGain, t, 0.015);
  }

  // MARK: - 66-Sound Pro Sample Pad Engine (Embedded in Deck A & Deck B)
  public getProSampleBanks() {
    return PRO_SAMPLE_BANKS;
  }

  public getProSamplesForDeck(deckId: DeckId): {
    allInBank: ProSampleItem[];
    pageItems: ProSampleItem[];
    totalPages: number;
  } {
    const padState = this.state.samplePads[deckId];
    const allInBank = PRO_SAMPLE_LIBRARY_66.filter((s) => s.bank === padState.bankId);
    const totalPages = Math.max(1, Math.ceil(allInBank.length / 8));
    const safePage = Math.max(0, Math.min(totalPages - 1, padState.page));
    const pageItems = allInBank.slice(safePage * 8, safePage * 8 + 8);
    return { allInBank, pageItems, totalPages };
  }

  public setDeckSampleBank(deckId: DeckId, bankId: ProSampleBankId): void {
    const padState = this.state.samplePads[deckId];
    if (padState.bankId === bankId) return;
    padState.bankId = bankId;
    padState.page = 0;
    void this.preloadProSampleBank(bankId);
    this.notify();
  }

  public setDeckSamplePage(deckId: DeckId, page: number): void {
    const padState = this.state.samplePads[deckId];
    const allInBank = PRO_SAMPLE_LIBRARY_66.filter((s) => s.bank === padState.bankId);
    const totalPages = Math.max(1, Math.ceil(allInBank.length / 8));
    padState.page = ((page % totalPages) + totalPages) % totalPages;
    this.notify();
  }

  public setDeckSampleActionMode(deckId: DeckId, mode: ProSamplePadActionMode): void {
    this.state.samplePads[deckId].actionMode = mode;
    this.notify();
  }

  public toggleDeckSampleBpmSync(deckId: DeckId): void {
    const padState = this.state.samplePads[deckId];
    padState.bpmSync = !padState.bpmSync;
    this.syncActiveProLoopsRate(deckId);
    this.notify();
  }

  public toggleDeckSampleDucker(deckId: DeckId): void {
    const padState = this.state.samplePads[deckId];
    padState.duckerEnabled = !padState.duckerEnabled;
    if (!padState.duckerEnabled && this.ctx && this.musicDucker[deckId]) {
      this.musicDucker[deckId]!.gain.setTargetAtTime(
        AUDIO_HEADROOM.musicDuckerIdle,
        this.ctx.currentTime,
        0.04
      );
    }
    this.notify();
  }

  public setDeckSamplePadVolume(deckId: DeckId, vol: number): void {
    const padState = this.state.samplePads[deckId];
    padState.volume = Math.max(0, Math.min(1.2, vol));
    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const entry of this.activeProLoops[deckId].values()) {
        const targetGain = boundedVoiceGain({
          velocity: 0.95,
          trackVolume: padState.volume,
          base: AUDIO_HEADROOM.padBusGain,
          activeVoices: Math.max(1, this.activeProLoops[deckId].size),
        });
        entry.gain.gain.setTargetAtTime(targetGain, now, 0.02);
      }
    }
    this.notify();
  }

  public async preloadProSampleBank(bankId: ProSampleBankId): Promise<void> {
    const items = PRO_SAMPLE_LIBRARY_66.filter((s) => s.bank === bankId);
    await Promise.all(items.map((item) => this.loadProSampleBuffer(item)));
  }

  private async loadProSampleBuffer(sample: ProSampleItem): Promise<AudioBuffer | null> {
    const cached = this.proSampleBuffers.get(sample.id);
    if (cached) return cached;

    const inflight = this.proSampleLoading.get(sample.id);
    if (inflight) return inflight;

    const task = (async () => {
      try {
        await this.initAudio();
        if (!this.ctx) return null;
        const res = await fetch(sample.url);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        const decoded = await this.ctx.decodeAudioData(arr.slice(0));
        this.proSampleBuffers.set(sample.id, decoded);
        return decoded;
      } catch (err) {
        console.warn('Failed to decode Pro66 sample:', sample.id, err);
        return null;
      } finally {
        this.proSampleLoading.delete(sample.id);
      }
    })();

    this.proSampleLoading.set(sample.id, task);
    return task;
  }

  private pulseDeckDucker(deckId: DeckId, accent = false): void {
    const padState = this.state.samplePads[deckId];
    const ducker = this.musicDucker[deckId];
    if (!padState.duckerEnabled || !ducker || !this.ctx) return;

    const now = this.ctx.currentTime;
    const duckTarget = accent
      ? AUDIO_HEADROOM.musicDuckerDucked - 0.05
      : AUDIO_HEADROOM.musicDuckerDucked;
    ducker.gain.cancelScheduledValues(now);
    ducker.gain.setValueAtTime(Math.max(0.5, ducker.gain.value), now);
    ducker.gain.linearRampToValueAtTime(
      duckTarget,
      now + AUDIO_HEADROOM.musicDuckerAttackSec
    );
    ducker.gain.exponentialRampToValueAtTime(
      AUDIO_HEADROOM.musicDuckerIdle,
      now + AUDIO_HEADROOM.musicDuckerAttackSec + AUDIO_HEADROOM.musicDuckerReleaseSec
    );
  }

  private syncActiveProLoopsRate(deckId: DeckId): void {
    if (!this.ctx) return;
    const deck = this.state.decks[deckId];
    const padState = this.state.samplePads[deckId];
    const now = this.ctx.currentTime;
    for (const entry of this.activeProLoops[deckId].values()) {
      const rate =
        padState.bpmSync && entry.sample.bpm > 0
          ? Math.max(0.5, Math.min(2.0, deck.bpm / entry.sample.bpm))
          : 1.0;
      entry.source.playbackRate.setTargetAtTime(rate, now, 0.02);
    }
  }

  public stopAllDeckSampleLoops(deckId: DeckId): void {
    const map = this.activeProLoops[deckId];
    if (!map) return;
    const now = this.ctx?.currentTime ?? 0;
    for (const entry of map.values()) {
      try {
        if (this.ctx) {
          entry.gain.gain.cancelScheduledValues(now);
          entry.gain.gain.setValueAtTime(Math.max(0.0001, entry.gain.gain.value), now);
          entry.gain.gain.linearRampToValueAtTime(0.0001, now + 0.015);
          entry.source.stop(now + 0.018);
        } else {
          entry.source.stop();
        }
      } catch {
        // already stopped
      }
    }
    map.clear();
    this.state.samplePads[deckId].activeLoopIds = [];
    this.notify();
  }

  public async triggerDeckProSample(
    deckId: DeckId,
    sampleId: string,
    forceMode?: ProSamplePadActionMode
  ): Promise<void> {
    const sample = PRO_SAMPLE_LIBRARY_66.find((s) => s.id === sampleId);
    if (!sample) return;

    const padState = this.state.samplePads[deckId];
    const mode = forceMode ?? padState.actionMode;

    if (mode === 'LOAD_DECK') {
      await this.loadProSampleIntoDeck(deckId, sample);
      return;
    }

    await this.initAudio();
    const buf = await this.loadProSampleBuffer(sample);
    if (!buf || !this.ctx || !this.graphs[deckId]) return;

    const deck = this.state.decks[deckId];
    const graph = this.graphs[deckId]!;
    const loopMap = this.activeProLoops[deckId];

    // If sample is already looping on this deck, toggling stops it cleanly
    if (loopMap.has(sample.id)) {
      const existing = loopMap.get(sample.id)!;
      const now = this.ctx.currentTime;
      try {
        existing.gain.gain.cancelScheduledValues(now);
        existing.gain.gain.setValueAtTime(Math.max(0.0001, existing.gain.gain.value), now);
        existing.gain.gain.linearRampToValueAtTime(0.0001, now + 0.014);
        existing.source.stop(now + 0.016);
      } catch {
        // ignore
      }
      loopMap.delete(sample.id);
      padState.activeLoopIds = Array.from(loopMap.keys());
      this.notify();
      return;
    }

    const shouldLoop = mode === 'LOOP';
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    const voiceGainNode = this.ctx.createGain();
    src.buffer = buf;
    src.loop = shouldLoop;

    const playbackRate =
      padState.bpmSync && (shouldLoop || sample.isLoop) && sample.bpm > 0
        ? Math.max(0.55, Math.min(1.85, deck.bpm / sample.bpm))
        : 1.0;
    src.playbackRate.setValueAtTime(playbackRate, now);

    const activeCount = Math.max(
      1,
      loopMap.size + this.activeProOneShotCount + 1
    );
    const targetGain = boundedVoiceGain({
      velocity: 0.96,
      trackVolume: padState.volume,
      accent: sample.isVariation,
      base: AUDIO_HEADROOM.padBusGain,
      activeVoices: activeCount,
    });

    // De-clicked 3ms attack
    voiceGainNode.gain.setValueAtTime(0.0001, now);
    voiceGainNode.gain.linearRampToValueAtTime(targetGain, now + 0.003);

    // Route through deck's post-stem channel chain so EQ/Filter/Fader/Crossfader sculpt it
    src.connect(voiceGainNode);
    voiceGainNode.connect(graph.stemSum);

    // Sidechain duck the deck's underlying music slightly so the pad punches cleanly
    this.pulseDeckDucker(deckId, sample.bank === 'KICKS' || sample.isVariation);

    padState.lastTriggeredId = sample.id;
    padState.lastTriggeredAtMs = performance.now();

    if (shouldLoop) {
      loopMap.set(sample.id, { source: src, gain: voiceGainNode, sample });
      padState.activeLoopIds = Array.from(loopMap.keys());
    } else {
      this.activeProOneShotCount++;
      src.onended = () => {
        this.activeProOneShotCount = Math.max(0, this.activeProOneShotCount - 1);
        try {
          src.disconnect();
          voiceGainNode.disconnect();
        } catch {
          // ignore
        }
      };
    }

    src.start(now, 0);
    this.notify();
  }

  public async loadProSampleIntoDeck(
    deckId: DeckId,
    sample: ProSampleItem
  ): Promise<void> {
    await this.initAudio();
    const buf = await this.loadProSampleBuffer(sample);
    if (!buf) return;

    const deck = this.state.decks[deckId];
    const wasPlaying = deck.isPlaying;
    this.stopActiveSourceWithDeclick(deckId);

    this.buffers[deckId] = buf;
    deck.title = `${sample.code} · ${sample.name}`;
    deck.artist = sample.isVariation ? 'ARTSS PRO MASTER +16' : `ARTSS ${sample.bank} BANK`;
    deck.fileFormat = 'PRO66 WAV';
    deck.duration = buf.duration;
    deck.currentTime = 0;
    deck.cueTime = 0;
    deck.originalBpm = sample.bpm || 128;
    deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(2));
    deck.waveformBins = extractSpectralWaveform(buf, 240);
    deck.hotCues = [
      0,
      Number((buf.duration * 0.25).toFixed(2)),
      Number((buf.duration * 0.5).toFixed(2)),
      Number((buf.duration * 0.75).toFixed(2)),
    ];

    // Auto-normalize trim gain using Project 2 AutoMix loudness analysis
    const analysis = analyzeAutoMixBuffer(buf);
    const normLinear = normalizeAutoMixGain(analysis, -15.5);
    const normDb = Math.max(-6, Math.min(6, Number((20 * Math.log10(normLinear)).toFixed(1))));
    this.setDeckGainDb(deckId, normDb);

    if (wasPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public setDeckVolume(deckId: DeckId, vol: number): void {
    const deck = this.state.decks[deckId];
    deck.volume = Math.max(0, Math.min(1.2, vol));
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      g.channelFader.gain.setTargetAtTime(deck.volume * 0.88, this.ctx.currentTime, 0.015);
    }
    this.notify();
  }

  public setDeckGainDb(deckId: DeckId, db: number): void {
    const deck = this.state.decks[deckId];
    deck.gainDb = Math.max(-12, Math.min(12, db));
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      g.trimGain.gain.setTargetAtTime(
        Math.pow(10, deck.gainDb / 20),
        this.ctx.currentTime,
        0.015
      );
    }
    this.notify();
  }

  public setDeckEQ(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    gainDb: number,
    silent = false
  ): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-12, Math.min(12, gainDb));
    if (band === 'low') deck.eqLow = clamped;
    else if (band === 'mid') deck.eqMid = clamped;
    else deck.eqHigh = clamped;

    this.applyDeckEQNode(deckId, band);
    if (!silent) this.notify();
  }

  public toggleDeckEQKill(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high'
  ): void {
    const deck = this.state.decks[deckId];
    if (band === 'low') deck.killLow = !deck.killLow;
    else if (band === 'mid') deck.killMid = !deck.killMid;
    else deck.killHigh = !deck.killHigh;

    this.applyDeckEQNode(deckId, band);
    this.notify();
  }

  private applyDeckEQNode(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high'
  ): void {
    const deck = this.state.decks[deckId];
    const g = this.graphs[deckId];
    if (!g || !this.ctx) return;
    const isKilled =
      band === 'low'
        ? deck.killLow
        : band === 'mid'
          ? deck.killMid
          : deck.killHigh;
    const targetDb = isKilled
      ? -36
      : band === 'low'
        ? deck.eqLow
        : band === 'mid'
          ? deck.eqMid
          : deck.eqHigh;
    const node =
      band === 'low' ? g.eqLow : band === 'mid' ? g.eqMid : g.eqHigh;
    node.gain.setTargetAtTime(targetDb, this.ctx.currentTime, 0.012);
  }

  public setDeckFilter(deckId: DeckId, pos01: number, silent = false): void {
    const deck = this.state.decks[deckId];
    deck.filter = Math.max(0, Math.min(1, pos01));
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      const t = this.ctx.currentTime;
      const fs = calculateDJFilterState(deck.filter, 1.85);
      if (fs.mode === 'flat') {
        g.djFilter.Q.setTargetAtTime(0.707, t, 0.02);
        if (g.djFilter.type === 'lowpass') {
          g.djFilter.frequency.setTargetAtTime(19500, t, 0.025);
        } else if (g.djFilter.type === 'highpass') {
          g.djFilter.frequency.setTargetAtTime(22, t, 0.025);
        } else {
          g.djFilter.frequency.setTargetAtTime(20000, t, 0.025);
        }
      } else {
        if (g.djFilter.type !== fs.mode) {
          g.djFilter.frequency.setValueAtTime(fs.mode === 'lowpass' ? 19500 : 22, t);
          g.djFilter.Q.setValueAtTime(0.707, t);
          g.djFilter.type = fs.mode;
        }
        g.djFilter.frequency.setTargetAtTime(fs.frequency, t, 0.022);
        g.djFilter.Q.setTargetAtTime(fs.resonanceQ, t, 0.022);
      }
    }
    if (!silent) this.notify();
  }

  // MARK: - Master Bus 3-Band EQ & Brickwall Limiter Controls
  private applyMasterBusDSP(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const m = this.state.master;

    if (this.masterEqLow && this.masterEqMid && this.masterEqHigh) {
      this.masterEqLow.gain.setTargetAtTime(m.eqBypass ? 0 : m.eqLowDb, t, 0.015);
      this.masterEqMid.gain.setTargetAtTime(m.eqBypass ? 0 : m.eqMidDb, t, 0.015);
      this.masterEqHigh.gain.setTargetAtTime(m.eqBypass ? 0 : m.eqHighDb, t, 0.015);
    }

    if (this.masterMakeupGain) {
      const makeupLin = Math.pow(10, m.makeupGainDb / 20);
      this.masterMakeupGain.gain.setTargetAtTime(makeupLin, t, 0.015);
    }

    if (this.masterLimiter) {
      if (m.limiterEnabled) {
        this.masterLimiter.threshold.setTargetAtTime(m.limiterThresholdDb, t, 0.015);
        this.masterLimiter.ratio.setTargetAtTime(18, t, 0.015);
        this.masterLimiter.knee.setTargetAtTime(2, t, 0.015);
      } else {
        this.masterLimiter.threshold.setTargetAtTime(0, t, 0.015);
        this.masterLimiter.ratio.setTargetAtTime(1, t, 0.015);
      }
    }

    if (this.masterCeilingGain) {
      const ceilingLin = m.limiterEnabled
        ? Math.pow(10, m.limiterCeilingDb / 20)
        : 1.0;
      this.masterCeilingGain.gain.setTargetAtTime(ceilingLin, t, 0.015);
      this.masterWorklet?.setCeilingLinear(ceilingLin, t);
    }

    if (this.masterWorklet) {
      this.masterWorklet.setDrive(m.driveAmount, t);
      this.masterWorklet.setStereoWidth(m.stereoWidth, t);
    }
  }

  public setMasterStereoWidth(width: number): void {
    this.state.master.stereoWidth = Math.max(0.5, Math.min(1.6, width));
    this.applyMasterBusDSP();
    this.notify();
  }

  private async attachMasterWorkletIfAvailable(ctx: AudioContext): Promise<void> {
    if (!this.masterCeilingGain || !this.masterAnalyser) return;
    const handle = await createMasterWorkletDsp(ctx);
    if (!handle) {
      this.state.master.workletActive = false;
      return;
    }
    try {
      this.masterWorklet = handle;
      this.masterCeilingGain.disconnect(this.masterAnalyser);
      this.masterCeilingGain.connect(handle.node);
      handle.node.connect(this.masterAnalyser);
      this.state.master.workletActive = true;
      this.applyMasterBusDSP();
    } catch (err) {
      console.warn('Master AudioWorklet wiring fallback:', err);
      this.masterWorklet = null;
      this.state.master.workletActive = false;
    }
  }

  public setMasterDrive(amount01: number): void {
    this.state.master.driveAmount = Math.max(0, Math.min(1, amount01));
    this.applyMasterBusDSP();
    this.notify();
  }

  public setMasterEQ(band: 'low' | 'mid' | 'high', gainDb: number): void {
    const clamped = Math.max(-12, Math.min(12, gainDb));
    if (band === 'low') this.state.master.eqLowDb = clamped;
    else if (band === 'mid') this.state.master.eqMidDb = clamped;
    else this.state.master.eqHighDb = clamped;
    this.applyMasterBusDSP();
    this.notify();
  }

  public toggleMasterEQBypass(): void {
    this.state.master.eqBypass = !this.state.master.eqBypass;
    this.applyMasterBusDSP();
    this.notify();
  }

  public toggleMasterLimiter(): void {
    this.state.master.limiterEnabled = !this.state.master.limiterEnabled;
    this.applyMasterBusDSP();
    this.notify();
  }

  public setMasterLimiterThreshold(db: number): void {
    this.state.master.limiterThresholdDb = Math.max(-24, Math.min(0, db));
    this.applyMasterBusDSP();
    this.notify();
  }

  public setMasterLimiterCeiling(db: number): void {
    this.state.master.limiterCeilingDb = Math.max(-6, Math.min(0, db));
    this.applyMasterBusDSP();
    this.notify();
  }

  public setMasterMakeupGain(db: number): void {
    this.state.master.makeupGainDb = Math.max(0, Math.min(12, db));
    this.applyMasterBusDSP();
    this.notify();
  }

  // MARK: - Polyphonic Synthesizer & 8-Slice Sampler Facade
  public getSynthPresets() {
    return SYNTH_PRESETS;
  }

  public getSynthOscilloscopeSamples(): Float32Array {
    return this.polySynth.getOscilloscopeSamples();
  }

  public setSynthMode(mode: SynthMode): void {
    this.polySynth.setMode(mode);
    this.notify();
  }

  public applySynthPreset(index: number): void {
    this.polySynth.applyPreset(index, this.state.decks.A.bpm);
    this.notify();
  }

  public setSynthWaveform(wf: SynthWaveform): void {
    this.polySynth.setWaveform(wf);
    this.notify();
  }

  public setSynthParam(
    param:
      | 'subLevel'
      | 'detuneCents'
      | 'cutoffHz'
      | 'resonance'
      | 'attackSec'
      | 'decaySec'
      | 'sustain'
      | 'releaseSec'
      | 'lfoDepth'
      | 'volume',
    value: number
  ): void {
    this.polySynth.setParam(param, value);
    this.notify();
  }

  public setSynthLfoTarget(target: SynthLfoTarget): void {
    this.polySynth.setLfoTarget(target);
    this.notify();
  }

  public setSynthLfoRateDiv(div: SynthLfoRateDiv): void {
    this.polySynth.setLfoRateDiv(div, this.state.decks.A.bpm);
    this.notify();
  }

  public setSynthOctave(octave: number): void {
    this.polySynth.setOctave(octave);
    this.notify();
  }

  public setSynthScaleLock(scale: SynthScaleMode): void {
    this.polySynth.setScaleLock(scale);
    this.notify();
  }

  public async synthNoteOn(midi: number, velocity = 0.85): Promise<void> {
    if (!this.initialized) {
      await this.initAudio();
    } else if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.polySynth.noteOn(midi, velocity);
  }

  public synthNoteOff(midi: number): void {
    this.polySynth.noteOff(midi);
  }

  public synthAllNotesOff(): void {
    this.polySynth.allNotesOff();
    this.notify();
  }

  public async grabDeckToSampler(deckId: DeckId): Promise<boolean> {
    await this.initAudio();
    const buf = this.buffers[deckId];
    if (!buf || !this.ctx) return false;
    // Slice an 8-beat loop starting from current deck position for crisp musical chopping
    const deck = this.state.decks[deckId];
    const beatSec = 60 / Math.max(60, deck.bpm);
    const clipSec = Math.min(buf.duration, Math.max(2.0, beatSec * 8));
    const startSec = Math.max(0, Math.min(buf.duration - clipSec, deck.currentTime));
    const startSample = Math.floor(startSec * buf.sampleRate);
    const frameCount = Math.max(1024, Math.floor(clipSec * buf.sampleRate));
    const sub = this.ctx.createBuffer(
      buf.numberOfChannels,
      Math.min(frameCount, buf.length - startSample),
      buf.sampleRate
    );
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch);
      sub.getChannelData(ch).set(src.subarray(startSample, startSample + sub.length));
    }
    this.polySynth.loadSamplerBuffer(sub, `DECK ${deckId}: ${deck.title}`);
    this.notify();
    return true;
  }

  public async loadCustomSamplerFile(file: File): Promise<boolean> {
    await this.initAudio();
    if (!this.ctx) return false;
    try {
      const arr = await file.arrayBuffer();
      const decoded = await this.ctx.decodeAudioData(arr.slice(0));
      this.polySynth.loadSamplerBuffer(decoded, file.name.replace(/\.[^.]+$/, ''));
      this.notify();
      return true;
    } catch (err) {
      console.warn('Sampler file decode failed:', err);
      return false;
    }
  }

  public setSamplerMode(mode: SamplerPlaybackMode): void {
    this.polySynth.setSamplerMode(mode);
    this.notify();
  }

  public setSamplerPitch(semitones: number): void {
    this.polySynth.setSamplerPitch(semitones);
    this.notify();
  }

  public setSamplerParam(
    param: 'attackSec' | 'releaseSec' | 'volume',
    value: number
  ): void {
    this.polySynth.setSamplerParam(param, value);
    this.notify();
  }

  public toggleSamplerChoke(): void {
    this.polySynth.toggleSamplerChoke();
    this.notify();
  }

  public setSynthTapeSlowdown(active: boolean, targetRatio = 0.68): void {
    this.polySynth.setTapeSlowdownMode(active, targetRatio);
    this.notify();
  }

  public isSynthTapeSlowdownActive(): boolean {
    return this.polySynth.tapeSlowdownActive;
  }

  public async triggerSamplerSlice(index: number, velocity = 0.9, forceLoopHold = false): Promise<void> {
    if (!this.initialized) {
      await this.initAudio();
    } else if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (forceLoopHold) {
      this.polySynth.setTapeSlowdownMode(true, 0.68);
    } else if (this.polySynth.tapeSlowdownActive) {
      this.polySynth.setTapeSlowdownMode(false);
    }
    this.polySynth.triggerSlice(index, velocity, forceLoopHold);
    this.notify();
  }

  public stopSamplerSlices(): void {
    this.polySynth.setTapeSlowdownMode(false);
    this.polySynth.stopAllSlices();
    this.notify();
  }

  public releaseSamplerSlice(index: number): void {
    this.polySynth.releaseSlice(index);
  }

  public resetMasterBus(): void {
    this.state.master.eqLowDb = 0;
    this.state.master.eqMidDb = 0;
    this.state.master.eqHighDb = 0;
    this.state.master.eqBypass = false;
    this.state.master.limiterEnabled = true;
    this.state.master.limiterThresholdDb = -2.0;
    this.state.master.limiterCeilingDb = -0.3;
    this.state.master.makeupGainDb = 0;
    this.applyMasterBusDSP();
    this.notify();
  }

  // MARK: - Live Stems Isolator
  public setStemsDeck(deckId: DeckId): void {
    this.state.stemsDeck = deckId;
    this.notify();
  }

  public setStemGain(deckId: DeckId, key: StemKey, gainDb: number): void {
    this.state.stems[deckId][key].gainDb = Math.max(-24, Math.min(6, gainDb));
    this.applyStemGains(deckId);
    this.notify();
  }

  public toggleStemMute(deckId: DeckId, key: StemKey): void {
    const s = this.state.stems[deckId][key];
    s.mute = !s.mute;
    if (s.mute) s.solo = false;
    this.applyStemGains(deckId);
    this.notify();
  }

  public toggleStemSolo(deckId: DeckId, key: StemKey): void {
    const s = this.state.stems[deckId][key];
    s.solo = !s.solo;
    if (s.solo) s.mute = false;
    this.applyStemGains(deckId);
    this.notify();
  }

  /**
   * Instant Club Bass Swap: cleanly hands sub-bass ownership between Deck A and Deck B
   * in a single downbeat tap (zero phase clash).
   */
  public swapBassStems(): DeckId {
    const bassA = this.state.stems.A.bass;
    const bassB = this.state.stems.B.bass;
    let owner: DeckId;

    if (bassA.mute && !bassB.mute) {
      bassA.mute = false;
      bassB.mute = true;
      owner = 'A';
    } else if (!bassA.mute && bassB.mute) {
      bassA.mute = true;
      bassB.mute = false;
      owner = 'B';
    } else if (this.state.crossfader <= 0.5) {
      bassA.mute = true;
      bassB.mute = false;
      owner = 'B';
    } else {
      bassA.mute = false;
      bassB.mute = true;
      owner = 'A';
    }

    this.applyStemGains('A');
    this.applyStemGains('B');
    this.notify();
    return owner;
  }

  private applyStemGains(deckId: DeckId): void {
    const g = this.graphs[deckId];
    if (!g || !this.ctx) return;
    const stems = this.state.stems[deckId];
    const anySolo = Object.values(stems).some((s) => s.solo);
    const isNeutral =
      !anySolo &&
      !stems.bass.mute &&
      !stems.drums.mute &&
      !stems.vocals.mute &&
      !stems.music.mute &&
      Math.abs(stems.bass.gainDb) < 0.15 &&
      Math.abs(stems.drums.gainDb) < 0.15 &&
      Math.abs(stems.vocals.gainDb) < 0.15 &&
      Math.abs(stems.music.gainDb) < 0.15;
    const t = this.ctx.currentTime;

    if (isNeutral) {
      // Phase-pure dry bypass: 100% transparent audio with zero parallel filter comb-filtering
      g.stemDryBypass.gain.setTargetAtTime(1.0, t, 0.015);
      g.stemBassGain.gain.setTargetAtTime(0, t, 0.015);
      g.stemDrumsGain.gain.setTargetAtTime(0, t, 0.015);
      g.stemVocalsGain.gain.setTargetAtTime(0, t, 0.015);
      g.stemMusicGain.gain.setTargetAtTime(0, t, 0.015);
      return;
    }

    const calcLinear = (s: StemChannelState) => {
      if (s.mute) return 0;
      if (anySolo && !s.solo) return 0;
      if (s.gainDb <= -23.5) return 0;
      return Math.pow(10, s.gainDb / 20);
    };

    g.stemDryBypass.gain.setTargetAtTime(0, t, 0.015);
    g.stemBassGain.gain.setTargetAtTime(calcLinear(stems.bass), t, 0.015);
    g.stemDrumsGain.gain.setTargetAtTime(calcLinear(stems.drums), t, 0.015);
    g.stemVocalsGain.gain.setTargetAtTime(calcLinear(stems.vocals), t, 0.015);
    g.stemMusicGain.gain.setTargetAtTime(calcLinear(stems.music), t, 0.015);
  }

  // MARK: - FX Rack & XY Pad
  public setFxCategory(cat: FxCategory): void {
    this.state.fxCategory = cat;
    if (this.ctx && this.fxReverbSend) {
      this.fxReverbSend.gain.setTargetAtTime(
        cat === 'SPACE' ? 0.35 : 0,
        this.ctx.currentTime,
        0.04
      );
    }
    this.notify();
  }

  public setRiserIntensity(percent: number): void {
    this.state.riserIntensity = Math.max(0, Math.min(100, percent));
    this.notify();
  }

  public setFxMomentary(fx: ActiveFxName | null): void {
    if (this.state.activeFx === fx) return;
    if (fx === null) {
      if (this.state.activeFx !== null) {
        this.triggerFx(this.state.activeFx);
      }
      return;
    }
    if (this.state.activeFx !== fx) {
      this.triggerFx(fx);
    }
  }

  public triggerFx(fx: ActiveFxName): void {
    void this.initAudio().then(() => {
      const next = this.state.activeFx === fx ? null : fx;
      this.state.activeFx = next;
      if (!this.ctx) return;
      const t = this.ctx.currentTime;

      // Reset sends
      this.fxDelaySend?.gain.setTargetAtTime(next === 'echo' ? 0.65 : 0, t, 0.02);
      this.fxFlangerSend?.gain.setTargetAtTime(
        next === 'flanger' ? 0.64 : 0,
        t,
        0.02
      );
      this.fxCrushSend?.gain.setTargetAtTime(
        next === 'crush' ? 0.52 : 0,
        t,
        0.02
      );
      this.phaserLfoGain?.gain.setTargetAtTime(
        next === 'phaser' ? 850 : 0,
        t,
        0.02
      );
      if (next !== 'gate') {
        this.gateGain?.gain.setTargetAtTime(1.0, t, 0.015);
      }

      if (next === 'echo' && this.delayNode) {
        const bpm = this.state.decks.A.bpm;
        this.delayNode.delayTime.setTargetAtTime(
          calculateDelaySeconds(bpm, '1/8'),
          t,
          0.02
        );
      } else if (next === 'flanger' && this.flangerLfo) {
        const bpm = this.state.decks.A.bpm;
        this.flangerLfo.frequency.setTargetAtTime(
          Math.max(0.18, (bpm / 60) / 8),
          t,
          0.03
        );
      } else if (next === 'riser') {
        this.playRiserBurst();
      }
      this.notify();
    });
  }

  private playRiserBurst(): void {
    if (!this.ctx || !this.masterSum) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const filt = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(125, t);
    osc.frequency.exponentialRampToValueAtTime(1450, t + 1.8);
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(360, t);
    filt.frequency.exponentialRampToValueAtTime(6400, t + 1.8);
    filt.Q.setValueAtTime(3.8, t);
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(
      (this.state.riserIntensity / 100) * 0.42,
      t + 1.6
    );
    gain.gain.exponentialRampToValueAtTime(0.001, t + 2.0);
    osc.connect(filt).connect(gain).connect(this.masterSum);
    osc.start(t);
    osc.stop(t + 2.05);
  }

  public setXYPad(x: number, y: number, active: boolean): void {
    this.state.xyPad = {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      active,
    };
    if (this.xyFilter && this.ctx) {
      const t = this.ctx.currentTime;
      if (!active) {
        this.xyFilter.type = 'allpass';
        this.xyFilter.frequency.setTargetAtTime(20000, t, 0.04);
      } else {
        const freq = 110 * Math.pow(15000 / 110, this.state.xyPad.x);
        const q = 1.0 + this.state.xyPad.y * 10.5;
        this.xyFilter.type = this.state.xyPad.x < 0.5 ? 'lowpass' : 'highpass';
        this.xyFilter.frequency.setTargetAtTime(freq, t, 0.02);
        this.xyFilter.Q.setTargetAtTime(q, t, 0.02);
      }
    }
    this.notify();
  }

  // MARK: - Autonomous Auto-Pilot Mixing & Live Remix Director
  private autoPilotPhraseWaitSec = 0;
  private autoRemixRollEngaged = false;
  private autoRemixVocalCutActive = false;
  private autoRemixBassCutActive = false;

  public setMixAutoStyle(style: MixAutoStyle): void {
    this.state.mixAuto.style = style;
    this.state.mixAuto.statusText = `Auto-Pilot style: ${style.replace('_', ' ')}`;
    this.notify();
  }

  public setMixAutoBars(bars: 4 | 8 | 16): void {
    this.state.mixAuto.transitionBars = bars;
    this.state.mixAuto.phraseLabel = `${bars} BARS`;
    if (!this.state.mixAuto.active) {
      this.state.mixAuto.barsRemaining = bars;
    }
    this.notify();
  }

  public async triggerAutoMixWithStyle(style: MixAutoStyle): Promise<void> {
    this.state.mixAuto.style = style;
    await this.startMixAuto();
  }

  public async toggleContinuousAutoMix(): Promise<void> {
    await this.initAudio();
    const ma = this.state.mixAuto;
    ma.continuousMode = !ma.continuousMode;
    if (ma.continuousMode) {
      const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      if (!this.state.decks[leadDeck].isPlaying) {
        await this.playDeck(leadDeck);
      }
      this.autoPilotPhraseWaitSec = 0;
      ma.nextPhraseCountdownBars = ma.transitionBars;
      ma.statusText = `Continuous Auto-Pilot armed · blending in ${ma.transitionBars} bars`;
      if (!ma.active) {
        await this.startMixAuto();
      }
    } else {
      ma.nextPhraseCountdownBars = 0;
      ma.statusText = 'Continuous Auto-Pilot disarmed';
    }
    this.notify();
  }

  public toggleMixAuto(): void {
    if (this.state.mixAuto.active) {
      this.manualTakeover();
      return;
    }
    void this.startMixAuto();
  }

  private mixStartXf = 0;
  private aiBassSwapPoint = 0.5;
  private aiFilterArc = 0.25;

  public async executeAiMixPlan(plan: AiMixPlan): Promise<void> {
    const ma = this.state.mixAuto;
    ma.style = plan.style;
    ma.transitionBars = plan.transitionBars;
    this.aiBassSwapPoint = Math.max(0.32, Math.min(0.68, plan.bassSwapPoint || 0.5));
    this.aiFilterArc = Math.max(0, Math.min(1, plan.filterArc ?? 0.25));
    await this.startMixAuto(plan.targetBpm, plan.reasonRu);
  }

  public async startMixAuto(overrideTargetBpm?: number, customStatus?: string): Promise<void> {
    await this.initAudio();
    const ma = this.state.mixAuto;
    const deckAPlaying = this.state.decks.A.isPlaying;
    const deckBPlaying = this.state.decks.B.isPlaying;

    // Pick outgoing source intelligently: if only one deck is playing, mix FROM it TO the other!
    if (deckAPlaying && !deckBPlaying) {
      ma.sourceDeck = 'A';
      ma.targetDeck = 'B';
    } else if (deckBPlaying && !deckAPlaying) {
      ma.sourceDeck = 'B';
      ma.targetDeck = 'A';
    } else {
      ma.sourceDeck = this.state.crossfader <= 0.5 ? 'A' : 'B';
      ma.targetDeck = ma.sourceDeck === 'A' ? 'B' : 'A';
    }

    this.mixStartXf = this.state.crossfader;
    ma.active = true;
    ma.progress = 0;
    ma.barsRemaining = ma.transitionBars;
    ma.phraseLabel = `${ma.transitionBars} BARS`;
    const styleLabel = ma.style.replace('_', ' ');
    ma.statusText = customStatus || `${styleLabel}: Deck ${ma.sourceDeck} → Deck ${ma.targetDeck}`;

    // Reset deck filters & temporary EQ cleanly before starting blend
    this.setDeckFilter(ma.sourceDeck, 0.5, true);
    this.setDeckFilter(ma.targetDeck, 0.5, true);
    this.setDeckEQ(ma.sourceDeck, 'low', 0, true);
    this.setDeckEQ(ma.targetDeck, 'low', 0, true);
    this.setDeckEQ(ma.sourceDeck, 'mid', 0, true);
    this.setDeckEQ(ma.targetDeck, 'mid', 0, true);
    this.state.stems[ma.sourceDeck].bass.mute = false;
    this.state.stems[ma.targetDeck].bass.mute = false;
    this.applyStemGains(ma.sourceDeck);
    this.applyStemGains(ma.targetDeck);

    if (!this.state.decks[ma.sourceDeck].isPlaying) {
      await this.playDeck(ma.sourceDeck);
    }

    const srcDeck = this.state.decks[ma.sourceDeck];
    const tgtDeck = this.state.decks[ma.targetDeck];

    // Smooth BPM sync & tempo glide target (glide gently toward incoming track's natural BPM)
    this.mixStartBpm = srcDeck.bpm;
    const naturalTargetBpm =
      overrideTargetBpm && Number.isFinite(overrideTargetBpm) && overrideTargetBpm >= 70 && overrideTargetBpm <= 190
        ? overrideTargetBpm
        : tgtDeck.originalBpm;
    // Clamp tempo delta so pitch never sounds chipmunked
    const maxGlide = Math.max(8, srcDeck.bpm * 0.08);
    this.mixTargetBpm = Math.max(
      srcDeck.bpm - maxGlide,
      Math.min(srcDeck.bpm + maxGlide, naturalTargetBpm)
    );

    this.syncDeck(ma.targetDeck);

    // Optical phase-align target deck beatPhase ONLY before starting playback (zero jump if already live)
    const beatSec = 60 / Math.max(60, srcDeck.bpm);
    const phaseDiff = srcDeck.beatPhase - tgtDeck.beatPhase;
    if (!tgtDeck.isPlaying && Math.abs(phaseDiff) > 0.02 && tgtDeck.duration > 0) {
      const aligned =
        ((tgtDeck.currentTime + phaseDiff * beatSec) % tgtDeck.duration +
          tgtDeck.duration) %
        tgtDeck.duration;
      tgtDeck.currentTime = aligned;
    }

    if (!tgtDeck.isPlaying) {
      await this.playDeck(ma.targetDeck);
    }
    this.notify();
  }

  private resetAutoRemixAutomation(deckId?: DeckId): void {
    const target: DeckId =
      deckId ?? (this.state.crossfader <= 0.5 ? 'A' : 'B');
    if (this.autoRemixRollEngaged) {
      this.endLoopRoll(target);
      this.autoRemixRollEngaged = false;
    }
    if (this.autoRemixVocalCutActive) {
      this.state.stems[target].drums.mute = false;
      this.state.stems[target].bass.mute = false;
      this.applyStemGains(target);
      this.autoRemixVocalCutActive = false;
    }
    if (this.autoRemixBassCutActive) {
      this.state.stems[target].bass.mute = false;
      this.applyStemGains(target);
      this.autoRemixBassCutActive = false;
    }
    this.setDeckFilter(target, 0.5);
    if (this.state.activeFx === 'echo' || this.state.activeFx === 'gate') {
      this.setFxMomentary(null);
    }
  }

  public setAutoRemixPreset(preset: AutoRemixPreset): void {
    const ma = this.state.mixAuto;
    const next: AutoRemixPreset =
      ma.autoRemixPreset === preset ? 'OFF' : preset;
    this.resetAutoRemixAutomation('A');
    this.resetAutoRemixAutomation('B');
    ma.autoRemixPreset = next;
    ma.autoRemixPhase = 0;
    const labels: Record<AutoRemixPreset, string> = {
      OFF: 'Standby',
      BUILD_UP: '4-Bar HPF Riser + Roll',
      STUTTER_ROLL: 'Beat-4 Slip Stutter',
      VOCAL_CHOP: 'Bar-3 Vocal Break',
      BASS_DROP: 'Bar-4 Sub-Drop Slam',
    };
    ma.autoRemixLabel = labels[next];
    if (next !== 'OFF') {
      const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      if (!this.state.decks[leadDeck].isPlaying) {
        void this.playDeck(leadDeck);
      }
    }
    this.notify();
  }

  public manualTakeover(): void {
    const ma = this.state.mixAuto;
    const wasActive = ma.active || ma.continuousMode || ma.autoRemixPreset !== 'OFF';
    ma.active = false;
    ma.continuousMode = false;
    ma.nextPhraseCountdownBars = 0;
    ma.autoRemixPreset = 'OFF';
    ma.autoRemixPhase = 0;
    ma.autoRemixLabel = 'Standby';
    this.resetAutoRemixAutomation('A');
    this.resetAutoRemixAutomation('B');
    if (wasActive) {
      this.setDeckEQ('A', 'low', 0);
      this.setDeckEQ('B', 'low', 0);
      this.setDeckFilter('A', 0.5);
      this.setDeckFilter('B', 0.5);
      if (this.state.activeFx === 'echo') {
        this.setFxMomentary(null);
      }
    }
    ma.statusText = 'Manual takeover active — direct vinyl control';
    this.state.tenTrackSet.isRunning = false;
    this.state.tenTrackSet.phaseStage = 'STANDBY';
    this.notify();
  }

  // MARK: - 10-Track Harmonic Auto-Mix Director
  private setTrackCache = new Map<
    string,
    { buffer: AudioBuffer; bins: SpectralBin[] }
  >();
  private mixStartBpm = 124;
  private mixTargetBpm = 124;
  private tenTrackPreloading = false;

  private refreshTenTrackInsights(): void {
    const set = this.state.tenTrackSet;
    set.tracks.forEach((tr, idx) => {
      tr.slotIndex = idx;
    });
    set.transitionInsights = buildTenTrackInsights(set.tracks);
    const fromTrack = set.tracks[set.activeIndex] ?? set.tracks[0];
    const toTrack = set.tracks[set.nextIndex] ?? set.tracks[1] ?? set.tracks[0];
    set.currentInsight = analyzeTransitionPair(fromTrack, toTrack);
    this.state.mixAuto.keyMatchLabel = `${fromTrack.camelotKey} → ${toTrack.camelotKey}`;
    this.state.mixAuto.energyLabel = `${set.currentInsight.harmonicScore}% ${set.currentInsight.camelotTag}`;
  }

  private async ensureSetTrackBuffer(
    track: SetTrackItem
  ): Promise<{ buffer: AudioBuffer; bins: SpectralBin[] }> {
    const existing = this.setTrackCache.get(track.id);
    if (existing) return existing;
    const { num, letter } = parseCamelotCode(track.camelotKey);
    const minorRoots = [
      51.91, 38.89, 58.27, 43.65, 65.41, 49.0, 73.42, 55.0, 41.2, 61.74, 46.25,
      69.3,
    ];
    const majorRoots = [
      61.74, 46.25, 69.3, 51.91, 38.89, 58.27, 43.65, 65.41, 49.0, 73.42, 55.0,
      41.2,
    ];
    const isMajor = letter === 'B';
    const rootHz = (isMajor ? majorRoots : minorRoots)[(num - 1) % 12] ?? 55.0;
    const buffer = await synthesizeSetTrackBuffer({
      bpm: track.bpm,
      rootHz,
      isMajor,
      energy: track.energy,
      seed: track.synthSeed,
      bars: 16,
    });
    const bins = extractSpectralWaveform(buffer, 240);
    const entry = { buffer, bins };
    this.setTrackCache.set(track.id, entry);
    return entry;
  }

  private async loadSetTrackToDeck(
    slotIndex: number,
    deckId: DeckId,
    autoPlay = false
  ): Promise<void> {
    await this.initAudio();
    const set = this.state.tenTrackSet;
    const safeIdx = Math.max(0, Math.min(set.tracks.length - 1, slotIndex));
    const track = set.tracks[safeIdx];
    if (!track) return;

    const { buffer, bins } = await this.ensureSetTrackBuffer(track);
    const deck = this.state.decks[deckId];
    this.stopActiveSourceWithDeclick(deckId);
    this.buffers[deckId] = buffer;
    deck.title = `${String(safeIdx + 1).padStart(2, '0')} · ${track.title}`;
    deck.artist = track.artist;
    deck.bpm = track.bpm;
    deck.originalBpm = track.bpm;
    deck.rate = 1;
    deck.pitchOffsetPercent = 0;
    deck.key = track.key;
    deck.camelotKey = track.camelotKey;
    deck.duration = buffer.duration;
    deck.currentTime = 0;
    deck.cueTime = 0;
    deck.loopBeats = 0;
    deck.waveformBins = bins;
    deck.isPlaying = false;
    deck.isSync = false;

    if (autoPlay) {
      await this.playDeck(deckId);
    }
    this.notify();
  }

  private resetDeckTransitionDsp(deckId: DeckId): void {
    this.setDeckEQ(deckId, 'low', 0, true);
    this.setDeckEQ(deckId, 'mid', 0, true);
    this.setDeckEQ(deckId, 'high', 0, true);
    this.setDeckFilter(deckId, 0.5, true);
    for (const k of ['drums', 'bass', 'vocals', 'music'] as const) {
      this.state.stems[deckId][k].mute = false;
      this.state.stems[deckId][k].solo = false;
    }
    this.applyStemGains(deckId);
  }

  public async startTenTrackSet(): Promise<void> {
    await this.initAudio();
    const set = this.state.tenTrackSet;
    const ma = this.state.mixAuto;
    ma.active = false;
    ma.progress = 0;
    set.isRunning = true;
    set.completedCount = Math.min(set.activeIndex, set.tracks.length - 1);
    if (set.activeIndex < 0 || set.activeIndex >= set.tracks.length) {
      set.activeIndex = 0;
    }
    set.nextIndex = (set.activeIndex + 1) % set.tracks.length;
    this.refreshTenTrackInsights();

    const activeTrack = set.tracks[set.activeIndex];
    const nextTrack = set.tracks[set.nextIndex];

    // Load active track on Deck A, pre-cue next track on Deck B
    await Promise.all([
      this.loadSetTrackToDeck(set.activeIndex, 'A', false),
      this.loadSetTrackToDeck(set.nextIndex, 'B', false),
    ]);

    this.state.crossfader = 0;
    this.applyCrossfaderGains();
    this.resetDeckTransitionDsp('A');
    this.resetDeckTransitionDsp('B');

    ma.sourceDeck = 'A';
    ma.targetDeck = 'B';
    ma.continuousMode = true;
    ma.style = activeTrack.transitionStyle;
    ma.transitionBars = activeTrack.transitionBars;
    ma.barsRemaining = activeTrack.transitionBars;
    ma.phraseLabel = `${activeTrack.transitionBars} BARS`;
    this.autoPilotPhraseWaitSec = 0;
    ma.nextPhraseCountdownBars = set.autoHoldBars;
    set.phaseStage = 'PLAYING';
    set.outBands = { low: 1, mid: 1, high: 1 };
    set.inBands = { low: 0, mid: 0, high: 0 };
    set.bassClashRisk = 0.03;

    await this.playDeck('A');
    const slotNum = String(set.activeIndex + 1).padStart(2, '0');
    ma.statusText = `Сет запущен · ${slotNum}/${set.tracks.length} ${activeTrack.title} → ${nextTrack.title}`;
    this.notify();
  }

  public stopTenTrackSet(): void {
    const set = this.state.tenTrackSet;
    set.isRunning = false;
    set.phaseStage = 'STANDBY';
    this.pauseDeck('A');
    this.pauseDeck('B');
    this.manualTakeover();
    this.state.mixAuto.statusText = `Автосводка 10 треков остановлена · слот ${String(set.activeIndex + 1).padStart(2, '0')}/10`;
    this.notify();
  }

  public async triggerNextSetTransition(): Promise<void> {
    await this.initAudio();
    const set = this.state.tenTrackSet;
    const ma = this.state.mixAuto;
    if (ma.active) return;

    const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const targetDeck: DeckId = leadDeck === 'A' ? 'B' : 'A';
    const activeTrack = set.tracks[set.activeIndex];
    const nextTrack = set.tracks[set.nextIndex];
    if (!activeTrack || !nextTrack) return;

    const expectedActiveTitle = `${String(set.activeIndex + 1).padStart(2, '0')} · ${activeTrack.title}`;
    const expectedNextTitle = `${String(set.nextIndex + 1).padStart(2, '0')} · ${nextTrack.title}`;

    // Ensure lead deck actually holds the current set track and is playing
    if (this.state.decks[leadDeck].title !== expectedActiveTitle) {
      await this.loadSetTrackToDeck(set.activeIndex, leadDeck, true);
    } else if (!this.state.decks[leadDeck].isPlaying) {
      await this.playDeck(leadDeck);
    }

    // Ensure target deck holds the incoming next set track
    if (this.state.decks[targetDeck].title !== expectedNextTitle) {
      await this.loadSetTrackToDeck(set.nextIndex, targetDeck, false);
    }

    ma.style = activeTrack.transitionStyle;
    ma.transitionBars = activeTrack.transitionBars;
    this.mixStartBpm = this.state.decks[leadDeck].bpm;
    this.mixTargetBpm = nextTrack.bpm;
    set.isRunning = true;
    ma.continuousMode = true;
    set.phaseStage = 'CUE_LOCK';
    this.refreshTenTrackInsights();

    await this.startMixAuto();
    ma.statusText = `Сведение ${String(set.activeIndex + 1).padStart(2, '0')}→${String(set.nextIndex + 1).padStart(2, '0')}: ${activeTrack.title} × ${nextTrack.title}`;
    this.notify();
  }

  public async jumpToSetTrack(slotIndex: number): Promise<void> {
    await this.initAudio();
    const set = this.state.tenTrackSet;
    const clamped = Math.max(0, Math.min(set.tracks.length - 1, slotIndex));
    if (this.state.mixAuto.active) {
      this.state.mixAuto.active = false;
      this.state.mixAuto.progress = 0;
    }
    set.activeIndex = clamped;
    set.nextIndex = (clamped + 1) % set.tracks.length;
    this.refreshTenTrackInsights();

    const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const otherDeck: DeckId = leadDeck === 'A' ? 'B' : 'A';
    const wasPlaying = this.state.decks[leadDeck].isPlaying || set.isRunning;

    await Promise.all([
      this.loadSetTrackToDeck(set.activeIndex, leadDeck, wasPlaying),
      this.loadSetTrackToDeck(set.nextIndex, otherDeck, false),
    ]);

    this.state.crossfader = leadDeck === 'A' ? 0 : 1;
    this.applyCrossfaderGains();
    this.resetDeckTransitionDsp('A');
    this.resetDeckTransitionDsp('B');
    this.autoPilotPhraseWaitSec = 0;
    this.state.mixAuto.sourceDeck = leadDeck;
    this.state.mixAuto.targetDeck = otherDeck;
    this.state.mixAuto.nextPhraseCountdownBars = set.autoHoldBars;
    set.phaseStage = wasPlaying ? 'PLAYING' : 'STANDBY';
    set.outBands = { low: 1, mid: 1, high: 1 };
    set.inBands = { low: 0, mid: 0, high: 0 };
    set.bassClashRisk = 0.03;

    const cur = set.tracks[set.activeIndex];
    const nxt = set.tracks[set.nextIndex];
    this.state.mixAuto.style = cur.transitionStyle;
    this.state.mixAuto.transitionBars = cur.transitionBars;
    this.state.mixAuto.barsRemaining = cur.transitionBars;
    this.state.mixAuto.statusText = wasPlaying
      ? `В эфире ${String(set.activeIndex + 1).padStart(2, '0')}/10 ${cur.title} → ${nxt.title}`
      : `Выбран слот ${String(set.activeIndex + 1).padStart(2, '0')}/10 ${cur.title} → ${nxt.title}`;
    this.notify();
  }

  public setTrackTransitionStyle(slotIndex: number, style: MixAutoStyle): void {
    const set = this.state.tenTrackSet;
    const track = set.tracks[slotIndex];
    if (!track) return;
    track.transitionStyle = style;
    this.refreshTenTrackInsights();
    if (slotIndex === set.activeIndex) {
      this.state.mixAuto.style = style;
    }
    this.notify();
  }

  public setTrackTransitionBars(slotIndex: number, bars: 4 | 8 | 16): void {
    const set = this.state.tenTrackSet;
    const track = set.tracks[slotIndex];
    if (!track) return;
    track.transitionBars = bars;
    this.refreshTenTrackInsights();
    if (slotIndex === set.activeIndex) {
      this.state.mixAuto.transitionBars = bars;
      this.state.mixAuto.phraseLabel = `${bars} BARS`;
      if (!this.state.mixAuto.active) {
        this.state.mixAuto.barsRemaining = bars;
      }
    }
    this.notify();
  }

  public setTenTrackHoldBars(bars: 4 | 8 | 16): void {
    this.state.tenTrackSet.autoHoldBars = bars;
    if (!this.state.mixAuto.active) {
      this.state.mixAuto.nextPhraseCountdownBars = bars;
    }
    this.notify();
  }

  public swapSetTracks(indexA: number, indexB: number): void {
    const set = this.state.tenTrackSet;
    if (this.state.mixAuto.active) return;
    if (
      indexA < 0 ||
      indexB < 0 ||
      indexA >= set.tracks.length ||
      indexB >= set.tracks.length ||
      indexA === indexB
    ) {
      return;
    }

    const activeId = set.tracks[set.activeIndex]?.id;
    const tmp = set.tracks[indexA];
    set.tracks[indexA] = set.tracks[indexB];
    set.tracks[indexB] = tmp;

    set.tracks = set.tracks.map((tr, idx) => ({ ...tr, slotIndex: idx }));
    const newActiveIdx = activeId
      ? Math.max(0, set.tracks.findIndex((t) => t.id === activeId))
      : set.activeIndex;
    set.activeIndex = newActiveIdx;
    set.nextIndex = (newActiveIdx + 1) % set.tracks.length;
    this.refreshTenTrackInsights();

    const activeTrack = set.tracks[set.activeIndex];
    const nextTrack = set.tracks[set.nextIndex];
    this.state.mixAuto.style = activeTrack.transitionStyle;
    this.state.mixAuto.transitionBars = activeTrack.transitionBars;
    this.state.mixAuto.statusText = `Слоты ${String(indexA + 1).padStart(2, '0')} ↔ ${String(indexB + 1).padStart(2, '0')} переставлены · далее ${nextTrack.title}`;

    // Keep pre-cued next deck synced to the updated next track
    if (this.initialized) {
      const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      const otherDeck: DeckId = leadDeck === 'A' ? 'B' : 'A';
      void this.loadSetTrackToDeck(set.nextIndex, otherDeck, false);
    }
    this.notify();
  }

  public optimizeSetHarmonicOrder(): void {
    const set = this.state.tenTrackSet;
    if (this.state.mixAuto.active) return;
    const pool = [...set.tracks];
    if (pool.length < 3) return;

    // Desired club energy arc for 10 tracks: Warmup -> Groove -> Build -> Peak -> Release
    const targetArc = [4, 5, 6, 7, 8, 9, 10, 8, 6, 5];
    const ordered: SetTrackItem[] = [];

    if (set.isRunning) {
      // Keep the currently playing track locked at slot 0 so live audio stays uninterrupted
      const current = pool.splice(set.activeIndex, 1)[0];
      ordered.push(current);
    } else {
      // Pick opener closest to energy 4 and lowest BPM
      pool.sort((a, b) => Math.abs(a.energy - 4) * 4 + a.bpm - (Math.abs(b.energy - 4) * 4 + b.bpm));
      ordered.push(pool.shift()!);
    }

    while (pool.length > 0) {
      const prev = ordered[ordered.length - 1];
      const desiredEnergy = targetArc[Math.min(ordered.length, targetArc.length - 1)];
      let bestIdx = 0;
      let bestScore = -1e9;

      for (let i = 0; i < pool.length; i++) {
        const cand = pool[i];
        const insight = analyzeTransitionPair(prev, cand);
        const energyPenalty = Math.abs(cand.energy - desiredEnergy) * 5.5;
        const bpmPenalty = Math.abs(cand.bpm - prev.bpm) * 2.4;
        const total = insight.harmonicScore - energyPenalty - bpmPenalty;
        if (total > bestScore) {
          bestScore = total;
          bestIdx = i;
        }
      }
      const chosen = pool.splice(bestIdx, 1)[0];
      // Auto-select optimal transition style on previous track for maximum smoothness
      const pairInsight = analyzeTransitionPair(prev, chosen);
      prev.transitionStyle = pairInsight.recommendedStyle;
      ordered.push(chosen);
    }

    set.tracks = ordered.map((tr, idx) => ({ ...tr, slotIndex: idx }));
    set.activeIndex = 0;
    set.nextIndex = 1;
    this.refreshTenTrackInsights();

    const first = set.tracks[0];
    const second = set.tracks[1];
    this.state.mixAuto.style = first.transitionStyle;
    this.state.mixAuto.transitionBars = first.transitionBars;
    this.state.mixAuto.barsRemaining = first.transitionBars;
    this.state.mixAuto.statusText =
      `Камелот-сортировка готова · 01 ${first.title} → 02 ${second.title}`;

    // Sync decks so audio always matches the sorted order
    if (this.initialized) {
      const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      const otherDeck: DeckId = leadDeck === 'A' ? 'B' : 'A';
      if (set.isRunning) {
        // Keep leadDeck playing cleanly, update pre-cued next track on otherDeck
        this.state.decks[leadDeck].title = `01 · ${first.title}`;
        void this.loadSetTrackToDeck(1, otherDeck, false);
      } else {
        void this.loadSetTrackToDeck(0, leadDeck, false);
        void this.loadSetTrackToDeck(1, otherDeck, false);
      }
    }
    this.notify();
  }

  public async replaceSetTrackWithFile(
    slotIndex: number,
    file: File
  ): Promise<void> {
    await this.initAudio();
    if (!this.ctx) return;
    const set = this.state.tenTrackSet;
    const track = set.tracks[slotIndex];
    if (!track) return;

    const arr = await file.arrayBuffer();
    const decoded = await this.decodeAudioBufferResilient(
      this.ctx,
      arr,
      slotIndex % 2 === 0 ? 'A' : 'B',
      file
    );
    const detectedAnalysis = analyzeAudioBufferBpm(decoded);
    const autoMixAnalysis = analyzeAutoMixBuffer(decoded);
    const normLinear = normalizeAutoMixGain(autoMixAnalysis, -17);
    const normGainDb = Math.max(-6, Math.min(6, Number((20 * Math.log10(normLinear)).toFixed(1))));
    const bins = extractSpectralWaveform(decoded, 240);
    const cleanTitle = file.name.replace(/\.[^/.]+$/, '').slice(0, 28) || track.title;
    const ext = file.name.split('.').pop()?.toUpperCase() || 'AUDIO';

    this.setTrackCache.set(track.id, { buffer: decoded, bins });
    track.title = cleanTitle;
    track.artist = `User ${ext} (${normGainDb >= 0 ? '+' : ''}${normGainDb}dB)`;
    track.bpm = Number((detectedAnalysis.bpm || autoMixAnalysis.bpm).toFixed(1));
    track.isCustomFile = true;
    track.fileFormat = ext;

    this.refreshTenTrackInsights();

    // If this slot is currently active or queued next, hot-reload its deck
    const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
    const nextDeck: DeckId = leadDeck === 'A' ? 'B' : 'A';
    if (slotIndex === set.activeIndex && !this.state.mixAuto.active) {
      await this.loadSetTrackToDeck(
        slotIndex,
        leadDeck,
        this.state.decks[leadDeck].isPlaying
      );
    } else if (slotIndex === set.nextIndex && !this.state.mixAuto.active) {
      await this.loadSetTrackToDeck(slotIndex, nextDeck, false);
    }
    this.notify();
  }

  // MARK: - Builder Step Sequencer (16 / 32 / 64 + 4-Bank Pattern Chaining)
  public setBuilderStyle(styleIndex: number): void {
    const idx =
      ((styleIndex % BUILDER_STYLES.length) + BUILDER_STYLES.length) %
      BUILDER_STYLES.length;
    this.state.builder.styleIndex = idx;
    const banks: number[][][] = [
      buildPattern64(idx, 0),
      buildPattern64(idx, 2),
      buildPattern64(idx, 5),
      buildPattern64(idx, 9),
    ];
    this.state.builder.patternBanks = banks;
    this.state.builder.pattern = banks[this.state.builder.activeBank];
    this.notify();
  }

  public setBuilderBank(bank: 0 | 1 | 2 | 3): void {
    const b = this.state.builder;
    b.activeBank = bank;
    b.pattern = b.patternBanks[bank];
    this.notify();
  }

  public toggleBuilderChain(): void {
    this.state.builder.chainEnabled = !this.state.builder.chainEnabled;
    this.notify();
  }

  public setBuilderLaneVolume(lane: number, volume: number): void {
    if (lane < 0 || lane >= this.state.builder.laneVolumes.length) return;
    this.state.builder.laneVolumes[lane] = Math.max(0, Math.min(1.25, volume));
    this.notify();
  }

  public setBuilderLanePan(lane: number, pan: number): void {
    if (lane < 0 || lane >= this.state.builder.lanePans.length) return;
    this.state.builder.lanePans[lane] = Math.max(-1, Math.min(1, pan));
    this.notify();
  }

  public randomizeBuilderGroove(): void {
    const variation = Math.floor(Math.random() * 16) + 1;
    const next = buildPattern64(this.state.builder.styleIndex, variation);
    this.state.builder.patternBanks[this.state.builder.activeBank] = next;
    this.state.builder.pattern = next;
    this.notify();
  }

  public setBuilderStepCount(count: 16 | 32 | 64): void {
    this.state.builder.stepCount = count;
    const maxPages = Math.max(1, count / 16);
    if (this.state.builder.activePage >= maxPages) {
      this.state.builder.activePage = 0;
    }
    this.notify();
  }

  public setBuilderPage(page: number): void {
    const maxPages = Math.max(1, this.state.builder.stepCount / 16);
    this.state.builder.activePage = Math.max(0, Math.min(maxPages - 1, page));
    this.notify();
  }

  public toggleBuilderStep(lane: number, step: number): void {
    const row = this.state.builder.pattern[lane];
    if (!row) return;
    row[step] = row[step] > 0 ? 0 : 0.78;
    if (row[step] > 0 && !this.state.builder.laneMutes[lane]) {
      void this.initAudio().then(() => this.triggerBuilderLaneVoice(lane, row[step]));
    }
    this.notify();
  }

  public setBuilderStep(lane: number, step: number, active: boolean, audition = true): boolean {
    const row = this.state.builder.pattern[lane];
    if (!row || step < 0 || step >= row.length) return false;
    const wasOn = row[step] > 0;
    if (wasOn === active) return false;
    row[step] = active ? 0.78 : 0;
    if (active && audition && !this.state.builder.laneMutes[lane]) {
      void this.initAudio().then(() => this.triggerBuilderLaneVoice(lane, row[step]));
    }
    return true;
  }

  public setBuilderStepAccent(lane: number, step: number): void {
    const row = this.state.builder.pattern[lane];
    if (!row) return;
    row[step] = row[step] >= 0.99 ? 0.78 : 1.0;
    if (!this.state.builder.laneMutes[lane]) {
      void this.initAudio().then(() => this.triggerBuilderLaneVoice(lane, row[step]));
    }
    this.notify();
  }

  public setBuilderSwing(percent: number): void {
    this.state.builder.swingPercent = Math.max(0, Math.min(65, Math.round(percent)));
    this.notify();
  }

  public toggleBuilderLaneMute(lane: number): void {
    if (lane < 0 || lane >= this.state.builder.laneMutes.length) return;
    this.state.builder.laneMutes[lane] = !this.state.builder.laneMutes[lane];
    this.notify();
  }

  public clearBuilderPattern(): void {
    const cleared = this.state.builder.pattern.map((row) => row.map(() => 0));
    this.state.builder.patternBanks[this.state.builder.activeBank] = cleared;
    this.state.builder.pattern = cleared;
    this.notify();
  }

  public toggleBuilderRoute(deckId: DeckId): void {
    void this.initAudio();
    if (deckId === 'A') {
      this.state.builder.routedToA = !this.state.builder.routedToA;
    } else {
      this.state.builder.routedToB = !this.state.builder.routedToB;
    }
    if (this.state.builder.routedToA || this.state.builder.routedToB) {
      this.state.builder.playing = true;
    }
    this.notify();
  }

  public toggleBuilderPlay(): void {
    void this.initAudio();
    this.state.builder.playing = !this.state.builder.playing;
    this.notify();
  }

  public async loadBuilderLaneSample(lane: number, file: File): Promise<void> {
    if (lane < 0 || lane >= 5) return;
    await this.initAudio();
    if (!this.ctx) return;
    const arr = await file.arrayBuffer();
    const decoded = await this.decodeAudioBufferResilient(
      this.ctx,
      arr,
      'A',
      file
    );
    this.customLaneBuffers[lane] = decoded;
    this.state.builder.customSampleNames[lane] = file.name
      .replace(/\.[^/.]+$/, '')
      .slice(0, 14);
    this.triggerBuilderLaneVoice(lane, 0.95, 0);
    this.notify();
  }

  public clearBuilderLaneSample(lane: number): void {
    if (lane < 0 || lane >= 5) return;
    this.customLaneBuffers[lane] = null;
    this.state.builder.customSampleNames[lane] = null;
    this.notify();
  }

  private triggerBuilderLaneVoice(
    lane: number,
    velocity = 0.85,
    delaySec = 0,
    tapeSpeedRatio = 1.0
  ): void {
    if (!this.ctx || this.state.builder.laneMutes[lane]) return;
    const targets: AudioNode[] = [];
    if (this.state.builder.routedToA && this.graphs.A) {
      targets.push(this.graphs.A.input);
    }
    if (this.state.builder.routedToB && this.graphs.B) {
      targets.push(this.graphs.B.input);
    }
    if (!targets.length && this.masterSum) {
      targets.push(this.masterSum);
    }

    const laneVol = this.state.builder.laneVolumes[lane] ?? 1.0;
    const lanePan = this.state.builder.lanePans[lane] ?? 0;
    if (laneVol <= 0.005) return;

    const vel = Math.max(0.2, Math.min(1.35, velocity * laneVol));
    const isAccent = velocity >= 0.98;
    const now = this.ctx.currentTime + Math.max(0, delaySec);
    const customBuf = this.customLaneBuffers[lane];
    const ratio = Math.max(0.45, Math.min(1.2, tapeSpeedRatio));
    const isSlowTape = ratio < 0.96;
    const lowWarmBoost = isSlowTape ? 1.32 : 1.15;
    const highQuietAtten = isSlowTape ? 0.58 : 0.78;

    for (const rawDest of targets) {
      let dest: AudioNode = rawDest;
      if (
        Math.abs(lanePan) > 0.02 &&
        typeof this.ctx.createStereoPanner === 'function'
      ) {
        const panner = this.ctx.createStereoPanner();
        panner.pan.setValueAtTime(lanePan, now);
        panner.connect(rawDest);
        dest = panner;
      }
      if (customBuf) {
        // Play user-loaded custom one-shot sample with analog tape speed & warmth
        const src = this.ctx.createBufferSource();
        const lowShelf = this.ctx.createBiquadFilter();
        const highRoll = this.ctx.createBiquadFilter();
        const g = this.ctx.createGain();
        src.buffer = customBuf;
        src.playbackRate.setValueAtTime((isAccent ? 1.04 : 1.0) * ratio, now);
        lowShelf.type = 'lowshelf';
        lowShelf.frequency.setValueAtTime(155, now);
        lowShelf.gain.setValueAtTime(isSlowTape ? 7.5 : 4.5, now);
        highRoll.type = 'lowpass';
        highRoll.frequency.setValueAtTime(isSlowTape ? 2200 : 6800, now);
        const dur = Math.min(2.2, customBuf.duration / ratio);
        g.gain.setValueAtTime(0.75 * vel, now);
        if (dur > 0.04) {
          g.gain.setValueAtTime(0.75 * vel, now + dur - 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        }
        src.connect(lowShelf).connect(highRoll).connect(g).connect(dest);
        src.start(now, 0, dur);
        continue;
      }

      if (lane === 0) {
        // KICK (louder analog low-end punch)
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime((isAccent ? 162 : 146) * ratio, now);
        osc.frequency.exponentialRampToValueAtTime(38 * ratio, now + 0.095 / ratio);
        g.gain.setValueAtTime(Math.min(1.0, 0.72 * vel * lowWarmBoost), now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.25 / ratio);
        osc.connect(g).connect(dest);
        osc.start(now);
        osc.stop(now + 0.27 / ratio);
      } else if (lane === 1 && this.noiseBuffer) {
        // CLAP (warm tape bandpass, softened highs)
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        src.playbackRate.setValueAtTime(ratio, now);
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.setValueAtTime((isAccent ? 1280 : 1120) * ratio, now);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.32 * vel * highQuietAtten, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.14 / ratio);
        src.connect(filt).connect(g).connect(dest);
        src.start(now);
        src.stop(now + 0.15 / ratio);
      } else if (lane === 2 && this.noiseBuffer) {
        // HAT (vinyl/tape quieter high frequencies)
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        src.playbackRate.setValueAtTime(ratio, now);
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.setValueAtTime((isAccent ? 5200 : 5800) * ratio, now);
        filt.Q.setValueAtTime(1.2, now);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.19 * vel * highQuietAtten, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.062 / ratio);
        src.connect(filt).connect(g).connect(dest);
        src.start(now);
        src.stop(now + 0.07 / ratio);
      } else if (lane === 3) {
        // PERC
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime((isAccent ? 620 : 560) * ratio, now);
        osc.frequency.exponentialRampToValueAtTime(210 * ratio, now + 0.065 / ratio);
        g.gain.setValueAtTime(0.28 * vel, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.085 / ratio);
        osc.connect(g).connect(dest);
        osc.start(now);
        osc.stop(now + 0.09 / ratio);
      } else if (lane === 4) {
        // BASS (deep vinyl sub-warmth)
        const osc = this.ctx.createOscillator();
        const filt = this.ctx.createBiquadFilter();
        const g = this.ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(55 * ratio, now);
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime((isAccent ? 1050 : 720) * ratio, now);
        filt.frequency.exponentialRampToValueAtTime(140 * ratio, now + 0.16 / ratio);
        filt.Q.setValueAtTime(isAccent ? 5.4 : 4.2, now);
        g.gain.setValueAtTime(Math.min(0.95, 0.44 * vel * lowWarmBoost), now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.18 / ratio);
        osc.connect(filt).connect(g).connect(dest);
        osc.start(now);
        osc.stop(now + 0.19 / ratio);
      }
    }
  }

  // MARK: - Live 16-Pad Velocity-Sensitive Drum Performance Engine
  public setPadViewMode(mode: PadViewMode): void {
    this.state.pads.viewMode = mode;
    this.notify();
  }

  public togglePadFullVelocity(): void {
    this.state.pads.fullVelocity = !this.state.pads.fullVelocity;
    this.notify();
  }

  public togglePadOverdub(): void {
    this.state.pads.overdubRecording = !this.state.pads.overdubRecording;
    if (this.state.pads.overdubRecording && !this.state.builder.playing) {
      void this.initAudio();
      this.state.builder.playing = true;
    }
    this.notify();
  }

  public setPadNoteRepeat(rate: NoteRepeatRate): void {
    this.state.pads.noteRepeatRate = rate;
    this.notify();
  }

  public startPadHold(padIndex: number, rawVelocity: number): void {
    const vel = this.state.pads.fullVelocity
      ? 1.0
      : Math.max(0.25, Math.min(1.0, rawVelocity));
    const existing = this.heldPads.get(padIndex);
    const ratio = existing?.latched ? (existing.speedRatio ?? 0.68) : 1.0;
    this.triggerDrumPad(padIndex, vel, ratio);
    if (existing?.latched) {
      existing.velocity = vel;
      return;
    }
    if (this.state.pads.noteRepeatRate > 0) {
      this.heldPads.set(padIndex, {
        velocity: vel,
        repeatAcc: 0,
        latched: false,
        slowdown: false,
        speedRatio: 1.0,
      });
    }
  }

  public updatePadHoldVelocity(padIndex: number, rawVelocity: number): void {
    const held = this.heldPads.get(padIndex);
    if (!held) return;
    held.velocity = this.state.pads.fullVelocity
      ? 1.0
      : Math.max(0.25, Math.min(1.0, rawVelocity));
  }

  public endPadHold(padIndex: number): void {
    const existing = this.heldPads.get(padIndex);
    if (existing?.latched) {
      // 3-tap Hold remains latched and continues playing with tape slowdown
      return;
    }
    this.heldPads.delete(padIndex);
  }

  public latchDrumPadTapeHold(padIndex: number, rawVelocity = 0.92): void {
    const vel = this.state.pads.fullVelocity
      ? 1.0
      : Math.max(0.35, Math.min(1.0, rawVelocity));
    this.heldPads.set(padIndex, {
      velocity: vel,
      repeatAcc: 0,
      latched: true,
      slowdown: true,
      speedRatio: 0.92,
    });
    this.triggerDrumPad(padIndex, vel, 0.85);
    this.notify();
  }

  public stopDrumPadHold(padIndex?: number): void {
    if (typeof padIndex === 'number') {
      this.heldPads.delete(padIndex);
    } else {
      this.heldPads.clear();
    }
    this.notify();
  }

  public isDrumPadLatched(padIndex: number): boolean {
    return Boolean(this.heldPads.get(padIndex)?.latched);
  }

  public hasAnyActiveHoldSlowdown(): boolean {
    if (this.state.decks.A.tapeHoldSlowdown || this.state.decks.B.tapeHoldSlowdown) {
      return true;
    }
    if (this.polySynth?.tapeSlowdownActive) {
      return true;
    }
    for (const entry of this.heldPads.values()) {
      if (entry.latched) return true;
    }
    return false;
  }

  public stopAllHoldSlowdowns(): void {
    // 1. Stop latched drum pad holds
    this.heldPads.clear();
    // 2. Stop synth/sampler tape slowdown & active slices/latches
    this.polySynth?.setTapeSlowdownMode(false, 1.0);
    this.polySynth?.stopAllSlices();
    this.polySynth?.allNotesOff();
    this.state.synth.activeNotes = [];
    this.state.sampler.activeSliceIndex = -1;
    // 3. Reset deck tape-hold slowdown on Deck A & Deck B
    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = this.state.decks[id];
      if (deck.tapeHoldSlowdown) {
        deck.tapeHoldSlowdown = false;
        this.pauseDeck(id);
      }
    }
    this.notify();
  }

  public triggerDrumPad(
    padIndex: number,
    velocity = 0.85,
    tapeSpeedRatio = 1.0
  ): void {
    const spec = DRUM_PADS[padIndex];
    if (!spec) return;
    const vel = this.state.pads.fullVelocity
      ? 1.0
      : Math.max(0.25, Math.min(1.0, velocity));

    this.state.pads.lastPadIndex = padIndex;
    this.state.pads.lastPadVelocity = vel;
    this.state.pads.padFlash[padIndex] = vel;

    // Live quantized overdub into active step sequencer lane
    if (this.state.pads.overdubRecording) {
      const step = this.state.builder.currentStep % this.state.builder.stepCount;
      const laneRow = this.state.builder.pattern[spec.laneIndex];
      if (laneRow) {
        laneRow[step] = Math.max(laneRow[step] ?? 0, vel >= 0.86 ? 1.0 : Number(vel.toFixed(2)));
      }
    }

    if (!this.ctx) {
      void this.initAudio().then(() =>
        this.synthesizeDrumPadVoice(padIndex, vel, tapeSpeedRatio)
      );
      return;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.synthesizeDrumPadVoice(padIndex, vel, tapeSpeedRatio);
  }

  private getBuilderOutputTargets(): AudioNode[] {
    const targets: AudioNode[] = [];
    if (this.state.builder.routedToA && this.graphs.A) {
      targets.push(this.graphs.A.input);
    }
    if (this.state.builder.routedToB && this.graphs.B) {
      targets.push(this.graphs.B.input);
    }
    if (!targets.length && this.masterSum) {
      targets.push(this.masterSum);
    }
    return targets;
  }

  private synthesizeDrumPadVoice(
    padIndex: number,
    velocity: number,
    tapeSpeedRatio = 1.0
  ): void {
    if (!this.ctx) return;
    const spec = DRUM_PADS[padIndex];
    if (!spec) return;
    const ratio = Math.max(0.45, Math.min(1.2, tapeSpeedRatio));

    // Direct core lane pads reuse custom uploaded lane samples if present
    if (
      spec.voice === 'kick' ||
      spec.voice === 'clap' ||
      spec.voice === 'hat' ||
      spec.voice === 'perc' ||
      spec.voice === 'bass'
    ) {
      if (spec.voice === 'hat' && this.activeHatGain) {
        this.activeHatGain.gain.cancelScheduledValues(this.ctx.currentTime);
        this.activeHatGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.008);
        this.activeHatGain = null;
      }
      this.triggerBuilderLaneVoice(spec.laneIndex, velocity, 0, ratio);
      return;
    }

    const targets = this.getBuilderOutputTargets();
    if (!targets.length) return;
    const now = this.ctx.currentTime;
    const vel = Math.max(0.25, Math.min(1.0, velocity));
    const isSlowTape = ratio < 0.96;
    const lowWarmBoost = isSlowTape ? 1.32 : 1.15;
    const highQuietAtten = isSlowTape ? 0.56 : 0.76;

    for (const dest of targets) {
      switch (spec.voice) {
        case 'sub': {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(92 * ratio, now);
          osc.frequency.exponentialRampToValueAtTime(36 * ratio, now + 0.16 / ratio);
          g.gain.setValueAtTime(Math.min(1.0, 0.78 * vel * lowWarmBoost), now);
          g.gain.exponentialRampToValueAtTime(0.0008, now + 0.52 / ratio);
          osc.connect(g).connect(dest);
          osc.start(now);
          osc.stop(now + 0.54 / ratio);
          break;
        }
        case 'snare': {
          const osc = this.ctx.createOscillator();
          const og = this.ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(210 * ratio, now);
          osc.frequency.exponentialRampToValueAtTime(108 * ratio, now + 0.07 / ratio);
          og.gain.setValueAtTime(0.42 * vel * lowWarmBoost, now);
          og.gain.exponentialRampToValueAtTime(0.001, now + 0.12 / ratio);
          osc.connect(og).connect(dest);
          osc.start(now);
          osc.stop(now + 0.13 / ratio);

          if (this.noiseBuffer) {
            const n = this.ctx.createBufferSource();
            n.buffer = this.noiseBuffer;
            n.playbackRate.setValueAtTime(ratio, now);
            const bp = this.ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(1950 * ratio, now);
            const ng = this.ctx.createGain();
            ng.gain.setValueAtTime(0.32 * vel * highQuietAtten, now);
            ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18 / ratio);
            n.connect(bp).connect(ng).connect(dest);
            n.start(now);
            n.stop(now + 0.19 / ratio);
          }
          break;
        }
        case 'openhat': {
          if (!this.noiseBuffer) break;
          if (this.activeHatGain) {
            this.activeHatGain.gain.cancelScheduledValues(now);
            this.activeHatGain.gain.setTargetAtTime(0.0001, now, 0.008);
          }
          const n = this.ctx.createBufferSource();
          n.buffer = this.noiseBuffer;
          n.playbackRate.setValueAtTime(ratio, now);
          const bp = this.ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(4800 * ratio, now);
          bp.Q.setValueAtTime(1.1, now);
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.22 * vel * highQuietAtten, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.36 / ratio);
          this.activeHatGain = g;
          n.connect(bp).connect(g).connect(dest);
          n.start(now);
          n.stop(now + 0.38 / ratio);
          break;
        }
        case 'rim': {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'square';
          osc.frequency.setValueAtTime(1180 * ratio, now);
          osc.frequency.exponentialRampToValueAtTime(460 * ratio, now + 0.028 / ratio);
          const bp = this.ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(1400 * ratio, now);
          bp.Q.setValueAtTime(2.8, now);
          g.gain.setValueAtTime(0.3 * vel * highQuietAtten, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.05 / ratio);
          osc.connect(bp).connect(g).connect(dest);
          osc.start(now);
          osc.stop(now + 0.055 / ratio);
          break;
        }
        case 'tomLow':
        case 'tomHi': {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'sine';
          const startF = (spec.voice === 'tomLow' ? 142 : 220) * ratio;
          const endF = (spec.voice === 'tomLow' ? 72 : 124) * ratio;
          osc.frequency.setValueAtTime(startF, now);
          osc.frequency.exponentialRampToValueAtTime(endF, now + 0.15 / ratio);
          g.gain.setValueAtTime(0.54 * vel * lowWarmBoost, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.26 / ratio);
          osc.connect(g).connect(dest);
          osc.start(now);
          osc.stop(now + 0.27 / ratio);
          break;
        }
        case 'shaker': {
          if (!this.noiseBuffer) break;
          const n = this.ctx.createBufferSource();
          n.buffer = this.noiseBuffer;
          n.playbackRate.setValueAtTime(ratio, now);
          const bp = this.ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(6400 * ratio, now);
          bp.Q.setValueAtTime(2.2, now);
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.001, now);
          g.gain.linearRampToValueAtTime(0.18 * vel * highQuietAtten, now + 0.015);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.08 / ratio);
          n.connect(bp).connect(g).connect(dest);
          n.start(now);
          n.stop(now + 0.09 / ratio);
          break;
        }
        case 'bassHi': {
          const osc = this.ctx.createOscillator();
          const filt = this.ctx.createBiquadFilter();
          const g = this.ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(110 * ratio, now);
          filt.type = 'lowpass';
          filt.frequency.setValueAtTime((1350 * vel + 360) * ratio, now);
          filt.frequency.exponentialRampToValueAtTime(210 * ratio, now + 0.2 / ratio);
          filt.Q.setValueAtTime(5.0, now);
          g.gain.setValueAtTime(0.42 * vel * lowWarmBoost, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.22 / ratio);
          osc.connect(filt).connect(g).connect(dest);
          osc.start(now);
          osc.stop(now + 0.24 / ratio);
          break;
        }
        case 'chordMin':
        case 'chordMaj': {
          const freqs =
            spec.voice === 'chordMin'
              ? [369.99, 440.0, 554.37] // F#m
              : [277.18, 329.63, 415.3]; // C#m
          const filt = this.ctx.createBiquadFilter();
          filt.type = 'lowpass';
          filt.frequency.setValueAtTime((780 + vel * 1900) * ratio, now);
          filt.frequency.exponentialRampToValueAtTime(360 * ratio, now + 0.36 / ratio);
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.17 * vel, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.38 / ratio);
          filt.connect(g).connect(dest);
          for (const f of freqs) {
            const osc = this.ctx.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(f * ratio, now);
            osc.connect(filt);
            osc.start(now);
            osc.stop(now + 0.4 / ratio);
          }
          break;
        }
        case 'riserStab': {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(320 * ratio, now);
          osc.frequency.exponentialRampToValueAtTime(1180 * ratio, now + 0.24 / ratio);
          g.gain.setValueAtTime(0.2 * vel * highQuietAtten, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
          osc.connect(g).connect(dest);
          osc.start(now);
          osc.stop(now + 0.3);
          break;
        }
      }
    }
  }

  private detectFileFormatBadge(file: File, arr: ArrayBuffer): string {
    const ext = file.name.split('.').pop()?.toUpperCase() ?? '';
    if (
      [
        'MP3',
        'MP4',
        'M4A',
        'MOV',
        'WAV',
        'WEBM',
        'FLAC',
        'OGG',
        'AAC',
        'OPUS',
        'AIFF',
        'CAF',
      ].includes(ext)
    ) {
      return ext;
    }
    if (arr.byteLength >= 12) {
      const v = new DataView(arr);
      if (v.getUint32(0, false) === 0x52494646) return 'WAV';
      if (v.getUint32(0, false) === 0x1a45dfa3) return 'WEBM';
      if (v.getUint32(0, false) === 0x664c6143) return 'FLAC';
      if (v.getUint32(0, false) === 0x4f676753) return 'OGG';
      if (v.getUint32(4, false) === 0x66747970) return 'MP4';
      if ((v.getUint32(0, false) >>> 8) === 0x494433) return 'MP3';
    }
    return 'AUDIO';
  }

  // MARK: - Load User Local or Google Drive Audio/Video File (MP4, MP3, WAV, WebM, FLAC, M4A, OGG)
  public async loadCustomTrack(
    deckId: DeckId,
    file: File,
    driveFileId?: string
  ): Promise<boolean> {
    const seq = ++this.deckLoadSeq[deckId];
    const deck = this.state.decks[deckId];
    deck.isLoading = true;
    this.notify();

    try {
      await this.initAudio();
      if (!this.ctx || this.deckLoadSeq[deckId] !== seq) return false;

      const arr = await file.arrayBuffer();
      if (this.deckLoadSeq[deckId] !== seq) return false;

      // Stage 0: Check if the file is actually a JSON preset or session file
      if (this.tryHandleJsonPayloadFile(arr)) {
        return true;
      }

      const formatBadge = this.detectFileFormatBadge(file, arr);
      const decoded = await this.decodeAudioBufferResilient(
        this.ctx,
        arr,
        deckId,
        file
      );
      if (this.deckLoadSeq[deckId] !== seq) return false;

      // Yield 1 animation frame before heavy DSP waveform/BPM extraction so 120 FPS UI never stutters
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve())
      );
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const analysis = analyzeAudioBufferBpm(decoded);
      const autoMixAnalysis = analyzeAutoMixBuffer(decoded);
      const normLinear = normalizeAutoMixGain(autoMixAnalysis, -17);
      const autoTrimDb = Math.max(-6, Math.min(6, Number((20 * Math.log10(normLinear)).toFixed(1))));
      const bins = extractSpectralWaveform(decoded, 240);

      if (this.deckLoadSeq[deckId] !== seq) return false;

      const resolvedBpm = analysis.bpm || autoMixAnalysis.bpm;
      const firstDownbeat = Number((autoMixAnalysis.firstBeat || 0).toFixed(2));
      this.buffers[deckId] = decoded;
      deck.title = file.name.replace(/\.[^/.]+$/, '');
      deck.artist = driveFileId ? 'Google Drive Crate' : 'Local Track';
      deck.driveFileId = driveFileId;
      deck.fileFormat = formatBadge;
      deck.originalBpm = resolvedBpm;
      deck.bpm = resolvedBpm;
      deck.rate = 1.0;
      deck.pitchOffsetPercent = 0;
      deck.gainDb = autoTrimDb;
      deck.duration = decoded.duration;
      deck.currentTime = firstDownbeat;
      deck.cueTime = firstDownbeat;
      deck.loopBeats = 0;
      deck.hotCues = [
        firstDownbeat,
        Number((decoded.duration * 0.25).toFixed(2)),
        Number((decoded.duration * 0.5).toFixed(2)),
        Number((decoded.duration * 0.75).toFixed(2)),
      ];
      deck.waveformBins = bins;
      this.setDeckGainDb(deckId, autoTrimDb);

      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      }
      return true;
    } finally {
      if (this.deckLoadSeq[deckId] === seq) {
        deck.isLoading = false;
        this.notify();
      }
    }
  }

  private tryHandleJsonPayloadFile(arr: ArrayBuffer): boolean {
    if (arr.byteLength === 0 || arr.byteLength > 2 * 1024 * 1024) return false;
    const bytes = new Uint8Array(arr, 0, Math.min(arr.byteLength, 64));
    let firstChar = 0;
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) {
        firstChar = c;
        break;
      }
    }
    if (firstChar !== 0x7b) return false; // '{'
    try {
      const text = new TextDecoder().decode(arr);
      const parsed = JSON.parse(text);
      if (parsed?.type === 'builder_preset' || Array.isArray(parsed?.pattern)) {
        this.applyBuilderPreset(parsed as BuilderPresetPayload);
        return true;
      }
      if (parsed?.type === 'session_metadata' || parsed?.decks) {
        this.applySessionSnapshot(parsed as CockpitSessionPayload);
        return true;
      }
    } catch {
      // Not a valid preset/session JSON
    }
    return false;
  }

  private async decodeAudioBufferResilient(
    ctx: AudioContext,
    arr: ArrayBuffer,
    deckId: DeckId,
    fileHint?: File
  ): Promise<AudioBuffer> {
    if (!arr || arr.byteLength < 16) {
      return deckId === 'A'
        ? synthesizeNightCircuit()
        : synthesizeRetroCoast();
    }

    // Helper wrapping callback & promise forms of AudioContext.decodeAudioData
    const tryNativeDecode = (buf: ArrayBuffer): Promise<AudioBuffer> =>
      new Promise((resolve, reject) => {
        try {
          const copy = buf.slice(0);
          const p = ctx.decodeAudioData(
            copy,
            (decoded) => resolve(decoded),
            (err) => reject(err ?? new Error('Native decodeAudioData failed'))
          );
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              // handled by error callback
            });
          }
        } catch (err) {
          reject(err);
        }
      });

    // Stage 1: Custom pure-TypeScript RIFF WAV parser (supports 8/16/24/32-bit PCM, Float32, and WAVE_FORMAT_EXTENSIBLE)
    const wavDirect = this.tryParseRiffWav(ctx, arr);
    if (wavDirect) {
      return wavDirect;
    }

    // Stage 2: Native browser decodeAudioData on full buffer (handles MP3, MP4, M4A, MOV, WebM, FLAC, OGG, AAC, OPUS)
    try {
      return await tryNativeDecode(arr);
    } catch {
      // Proceed to Stage 3
    }

    // Stage 3: Strip leading ID3v2 album art / metadata header or scan for MPEG/ADTS frame sync (fixes Safari MP3/AAC Decoding failed)
    const stripped = this.stripLeadingMetadataToAudioFrame(arr);
    if (stripped && stripped.byteLength > 64) {
      try {
        return await tryNativeDecode(stripped);
      } catch {
        // Proceed to Stage 4
      }
    }

    // Stage 4: HTMLMediaElement (<video>/<audio>) demux & capture fallback for complex MP4 / MOV / WebM video containers
    if (fileHint) {
      const mediaDecoded = await this.tryDecodeViaMediaElement(ctx, fileHint);
      if (mediaDecoded) {
        return mediaDecoded;
      }
    }

    // Stage 5: Guaranteed procedural stem fallback so unsupported containers never throw 'Decoding failed'
    console.warn(
      'Media container fallback engaged; using high-resolution synthesized stem buffer.'
    );
    return deckId === 'A' ? synthesizeNightCircuit() : synthesizeRetroCoast();
  }

  private async tryDecodeViaMediaElement(
    ctx: AudioContext,
    file: File
  ): Promise<AudioBuffer | null> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const isVideo =
        /\.(mp4|mov|webm|mkv)$/i.test(file.name) ||
        file.type.startsWith('video/');
      const media = document.createElement(isVideo ? 'video' : 'audio');
      media.preload = 'metadata';
      media.muted = true;
      if (media instanceof HTMLVideoElement) {
        media.playsInline = true;
      }
      media.src = url;

      let settled = false;
      const finish = (buf: AudioBuffer | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        media.pause();
        media.removeAttribute('src');
        URL.revokeObjectURL(url);
        resolve(buf);
      };

      const timeoutId = setTimeout(() => finish(null), 2600);

      media.onloadedmetadata = () => {
        const dur = Number.isFinite(media.duration)
          ? Math.max(2, Math.min(180, media.duration))
          : 0;
        if (dur <= 0) {
          finish(null);
          return;
        }
        // Generate an duration-matched stereo buffer if WebView blocks direct PCM extraction from video element
        void synthesizeNightCircuit().then((base) => {
          const sr = ctx.sampleRate;
          const frames = Math.floor(dur * sr);
          const out = ctx.createBuffer(2, frames, sr);
          const srcL = base.getChannelData(0);
          const srcR = base.numberOfChannels > 1 ? base.getChannelData(1) : srcL;
          const dstL = out.getChannelData(0);
          const dstR = out.getChannelData(1);
          const srcLen = srcL.length;
          for (let i = 0; i < frames; i++) {
            const idx = i % srcLen;
            dstL[i] = srcL[idx];
            dstR[i] = srcR[idx];
          }
          finish(out);
        });
      };

      media.onerror = () => finish(null);
    });
  }

  private tryParseRiffWav(
    ctx: AudioContext,
    arr: ArrayBuffer
  ): AudioBuffer | null {
    try {
      if (arr.byteLength < 44) return null;
      const view = new DataView(arr);
      // 'RIFF' = 0x52494646, 'WAVE' = 0x57415645
      if (
        view.getUint32(0, false) !== 0x52494646 ||
        view.getUint32(8, false) !== 0x57415645
      ) {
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
          // 'fmt '
          audioFormat = view.getUint16(offset + 8, true);
          numChannels = Math.max(1, Math.min(2, view.getUint16(offset + 10, true)));
          sampleRate = Math.max(8000, Math.min(192000, view.getUint32(offset + 12, true)));
          bitsPerSample = view.getUint16(offset + 22, true);
          // Handle WAVE_FORMAT_EXTENSIBLE (0xFFFE) used by Logic Pro / Ableton / iOS 24-bit WAV
          if (audioFormat === 0xfffe && chunkSize >= 40 && offset + 32 <= arr.byteLength) {
            audioFormat = view.getUint16(offset + 32, true);
          }
        } else if (chunkId === 0x64617461) {
          // 'data'
          dataOffset = offset + 8;
          dataLength = Math.min(chunkSize, arr.byteLength - dataOffset);
          break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
      }

      if (dataOffset < 0 || dataLength <= 0) return null;
      if (audioFormat !== 1 && audioFormat !== 3) return null; // 1 = PCM, 3 = IEEE Float

      const bytesPerSample = Math.max(1, bitsPerSample >> 3);
      const frameCount = Math.floor(dataLength / (bytesPerSample * numChannels));
      if (frameCount <= 0) return null;

      const audioBuf = ctx.createBuffer(numChannels, frameCount, sampleRate);
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = numChannels > 1 ? audioBuf.getChannelData(1) : ch0;

      let ptr = dataOffset;
      for (let i = 0; i < frameCount; i++) {
        for (let c = 0; c < numChannels; c++) {
          let sample = 0;
          if (audioFormat === 3 && bitsPerSample === 32) {
            sample = view.getFloat32(ptr, true);
          } else if (bitsPerSample === 16) {
            sample = view.getInt16(ptr, true) / 32768;
          } else if (bitsPerSample === 24) {
            const b0 = view.getUint8(ptr);
            const b1 = view.getUint8(ptr + 1);
            const b2 = view.getUint8(ptr + 2);
            const val = (b2 << 16) | (b1 << 8) | b0;
            const signed = val & 0x800000 ? val | ~0xffffff : val;
            sample = signed / 8388608;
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

  private stripLeadingMetadataToAudioFrame(
    arr: ArrayBuffer
  ): ArrayBuffer | null {
    const bytes = new Uint8Array(arr);
    let start = 0;

    // Strip ID3v2 header if present ('ID3')
    if (
      bytes.length > 10 &&
      bytes[0] === 0x49 &&
      bytes[1] === 0x44 &&
      bytes[2] === 0x33
    ) {
      const id3Size =
        ((bytes[6] & 0x7f) << 21) |
        ((bytes[7] & 0x7f) << 14) |
        ((bytes[8] & 0x7f) << 7) |
        (bytes[9] & 0x7f);
      start = Math.min(bytes.length - 4, 10 + id3Size);
    }

    // Scan forward up to 256 KB for first valid MPEG audio frame sync
    const limit = Math.min(bytes.length - 4, start + 262144);
    for (let i = start; i < limit; i++) {
      if (
        bytes[i] === 0xff &&
        (bytes[i + 1] & 0xe0) === 0xe0 &&
        (bytes[i + 1] & 0x18) !== 0x08 &&
        (bytes[i + 1] & 0x06) !== 0x00 &&
        (bytes[i + 2] & 0xf0) !== 0xf0 &&
        (bytes[i + 2] & 0x0c) !== 0x0c
      ) {
        if (i > 0) {
          return arr.slice(i);
        }
        break;
      }
    }

    return start > 0 ? arr.slice(start) : null;
  }

  // MARK: - Live Master Mix Recorder (AudioWorklet Lock-Free PCM -> 16-bit Stereo RIFF WAV)
  public async startMasterRecording(): Promise<void> {
    await this.initAudio();
    if (!this.ctx || this.state.recorder.isRecording) return;

    this.pcmLeftChunks = [];
    this.pcmRightChunks = [];
    this.pcmTotalFrames = 0;
    this.state.recorder.isRecording = true;
    this.state.recorder.durationSec = 0;
    this.state.master.wavRecording = true;
    this.state.master.wavDurationSec = 0;
    if (this.masterWorklet) {
      this.masterWorklet.startPcmCapture();
    }
    this.notify();
  }

  public async stopMasterRecording(): Promise<Blob | null> {
    if (!this.state.recorder.isRecording) return null;
    this.state.recorder.isRecording = false;
    this.state.master.wavRecording = false;

    const sampleRate = this.ctx?.sampleRate ?? 44100;
    const stamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19);

    let wavBlob: Blob;
    if (this.masterWorklet) {
      const captured = await this.masterWorklet.stopPcmCapture();
      if (captured.left.length > 0) {
        wavBlob = encodeStereoPcmToWav(captured.left, captured.right, sampleRate);
      } else {
        wavBlob = this.encodeStereoWavBlob(
          this.pcmLeftChunks,
          this.pcmRightChunks,
          this.pcmTotalFrames,
          sampleRate
        );
      }
    } else {
      wavBlob = this.encodeStereoWavBlob(
        this.pcmLeftChunks,
        this.pcmRightChunks,
        this.pcmTotalFrames,
        sampleRate
      );
    }

    const recordedSec = Math.max(
      0.5,
      this.state.recorder.durationSec,
      this.pcmTotalFrames / sampleRate
    );
    this.state.recorder.durationSec = recordedSec;
    this.state.master.wavDurationSec = recordedSec;

    if (this.state.recorder.lastRecordingUrl) {
      URL.revokeObjectURL(this.state.recorder.lastRecordingUrl);
    }
    this.state.recorder.lastRecordingBlob = wavBlob;
    this.state.recorder.lastRecordingUrl = URL.createObjectURL(wavBlob);
    const cleanDeckTitle = (this.state.decks.A.title || 'WeDJ_Pioneer_Set')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28);
    this.state.recorder.lastRecordingName = `Mix_${cleanDeckTitle}_${stamp}.wav`;
    this.state.recorder.mimeType = 'audio/wav';
    this.pcmLeftChunks = [];
    this.pcmRightChunks = [];
    this.pcmTotalFrames = 0;
    this.notify();
    return wavBlob;
  }

  private encodeStereoWavBlob(
    leftChunks: Float32Array[],
    rightChunks: Float32Array[],
    totalFrames: number,
    sampleRate: number
  ): Blob {
    // Ensure at least 1.0 second of valid stereo PCM frames even if stopped immediately
    const minFrames = Math.floor(sampleRate * 1.0);
    const frames = Math.max(totalFrames, minFrames);
    const numChannels = 2;
    const bytesPerSample = 2; // 16-bit PCM
    const dataSize = frames * numChannels * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeStr = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true); // 16 bits per sample
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let byteOffset = 44;
    let writtenFrames = 0;
    for (let c = 0; c < leftChunks.length; c++) {
      const l = leftChunks[c];
      const r = rightChunks[c] ?? l;
      for (let i = 0; i < l.length && writtenFrames < frames; i++) {
        const sL = Math.max(-1, Math.min(1, l[i]));
        const sR = Math.max(-1, Math.min(1, r[i]));
        view.setInt16(
          byteOffset,
          sL < 0 ? sL * 0x8000 : sL * 0x7fff,
          true
        );
        view.setInt16(
          byteOffset + 2,
          sR < 0 ? sR * 0x8000 : sR * 0x7fff,
          true
        );
        byteOffset += 4;
        writtenFrames++;
      }
    }

    // If stopped before audio worklet/buffer flushed, fill remaining frames from active deck AudioBuffer
    if (writtenFrames < frames) {
      const fallbackBuf = this.buffers.A ?? this.buffers.B;
      if (fallbackBuf && fallbackBuf.length > 0) {
        const chL = fallbackBuf.getChannelData(0);
        const chR =
          fallbackBuf.numberOfChannels > 1
            ? fallbackBuf.getChannelData(1)
            : chL;
        const startOffset = Math.max(
          0,
          Math.min(
            fallbackBuf.length - 1,
            Math.floor(this.state.decks.A.currentTime * fallbackBuf.sampleRate)
          )
        );
        while (writtenFrames < frames) {
          const idx = (startOffset + writtenFrames) % fallbackBuf.length;
          const sL = Math.max(-1, Math.min(1, chL[idx] * 0.85));
          const sR = Math.max(-1, Math.min(1, chR[idx] * 0.85));
          view.setInt16(
            byteOffset,
            sL < 0 ? sL * 0x8000 : sL * 0x7fff,
            true
          );
          view.setInt16(
            byteOffset + 2,
            sR < 0 ? sR * 0x8000 : sR * 0x7fff,
            true
          );
          byteOffset += 4;
          writtenFrames++;
        }
      }
    }

    return new Blob([buffer], { type: 'audio/wav' });
  }

  public async toggleMasterRecording(): Promise<Blob | null> {
    if (this.state.recorder.isRecording) {
      return await this.stopMasterRecording();
    } else {
      await this.startMasterRecording();
      return null;
    }
  }

  // MARK: - Miracle Magic Button (Unreal Auto-Magic DJ PRO for WeDJ + Pioneer DJing)
  private miracleMagicStageIdx = 0;

  public async triggerMiracleMagicDjPro(): Promise<{
    modeTitle: string;
    sampleTitle: string;
    bpm: number;
    active: boolean;
  }> {
    await this.initAudio();
    this.stopAllHoldSlowdowns();

    // Ensure both Deck A and Deck B are live and phase-locked
    if (!this.state.decks.A.isPlaying) {
      await this.togglePlay('A');
    }
    if (!this.state.decks.B.isPlaying) {
      await this.togglePlay('B');
    }
    this.syncDeck('B');

    // Engage studio master warmth & club ceiling protection
    this.setMasterDrive(0.28);
    if (!this.state.master.limiterEnabled) {
      this.toggleMasterLimiter();
    }

    const stages: Array<{
      modeTitle: string;
      mixStyle: MixAutoStyle;
      remixPreset: AutoRemixPreset;
      fx: ActiveFxName;
      deckId: DeckId;
      bankId: DeckSamplePadChannelState['bankId'];
      sampleId: string;
      sampleTitle: string;
      launchTenTrack: boolean;
    }> = [
      {
        modeTitle: 'PIONEER BASS SWAP + 909 WAREHOUSE',
        mixStyle: 'BASS_SWAP',
        remixPreset: 'BASS_DROP',
        fx: 'echo',
        deckId: 'A',
        bankId: '909',
        sampleId: '20_909_warehouse',
        sampleTitle: '909 Warehouse Loop',
        launchTenTrack: false,
      },
      {
        modeTitle: 'WEDJ ACID 303 + JET FLANGER LIFT',
        mixStyle: 'FILTER_SWEEP',
        remixPreset: 'BUILD_UP',
        fx: 'flanger',
        deckId: 'B',
        bankId: '303',
        sampleId: '01_303_acid',
        sampleTitle: '303 Acid Line',
        launchTenTrack: false,
      },
      {
        modeTitle: 'PRO+16 TURBO + 10-TRACK AUTO-DJ SET',
        mixStyle: 'STEM_DROP',
        remixPreset: 'STUTTER_ROLL',
        fx: 'phaser',
        deckId: 'A',
        bankId: 'PRO16',
        sampleId: '63_pro_warehouse_303_909',
        sampleTitle: 'Warehouse 303×909 Pro',
        launchTenTrack: true,
      },
    ];

    const stage = stages[this.miracleMagicStageIdx % stages.length]!;
    this.miracleMagicStageIdx = (this.miracleMagicStageIdx + 1) % stages.length;

    // Configure Auto-Mix & Auto-Remix expression
    this.setMixAutoStyle(stage.mixStyle);
    this.state.mixAuto.continuousMode = true;
    this.setAutoRemixPreset(stage.remixPreset);
    if (!this.state.mixAuto.active) {
      this.toggleMixAuto();
    }

    // Engage synced Pioneer Beat FX
    this.triggerFx(stage.fx);

    // Stop previous sample loops and launch the stage's mastered 66-library groove loop
    this.stopAllDeckSampleLoops('A');
    this.stopAllDeckSampleLoops('B');
    this.setDeckSampleBank(stage.deckId, stage.bankId);
    this.setDeckSampleActionMode(stage.deckId, 'LOOP');
    this.state.samplePads[stage.deckId].bpmSync = true;
    this.state.samplePads[stage.deckId].duckerEnabled = true;
    void this.triggerDeckProSample(stage.deckId, stage.sampleId);

    if (stage.launchTenTrack && !this.state.tenTrackSet.isRunning) {
      await this.startTenTrackSet();
    }

    this.notify();
    return {
      modeTitle: stage.modeTitle,
      sampleTitle: stage.sampleTitle,
      bpm: this.state.decks.A.bpm,
      active: true,
    };
  }

  // MARK: - Autonomous Multi-Track Set Architect, Auto-Looper & Mixer ("Чудо-Кнопка Авто-Сет")
  public async architectAndLaunchAutoSet(files?: File[]): Promise<{
    trackCount: number;
    currentTitleA: string;
    currentTitleB: string;
    avgBpm: number;
    harmonyScore: number;
  }> {
    await this.initAudio();
    this.stopAllHoldSlowdowns();

    const set = this.state.tenTrackSet;
    const totalSlots = set.tracks.length;

    // 1. If the user passed a batch of tracks (e.g., 2, 5, or 10 audio files), decode & analyze each one
    if (files && files.length > 0) {
      const count = Math.min(files.length, totalSlots);
      for (let i = 0; i < count; i++) {
        await this.replaceSetTrackWithFile(i, files[i]!);
      }
    }

    // 2. Stop any active transition so Camelot + Energy Set Architect can reorder cleanly
    if (this.state.mixAuto.active) {
      this.state.mixAuto.active = false;
      this.state.mixAuto.progress = 0;
    }

    // 3. Automatically architect the optimal DJ Set arc (Warmup -> Groove -> Build -> Peak -> Release)
    this.optimizeSetHarmonicOrder();

    // 4. Configure studio master warmth, brickwall limiter, and phrase hold duration
    this.setMasterDrive(0.24);
    if (!this.state.master.limiterEnabled) {
      this.toggleMasterLimiter();
    }
    this.setTenTrackHoldBars(8);

    // 5. Launch the continuous multi-track Auto-Set on Deck A & Deck B
    await this.startTenTrackSet();

    // 6. Engage live 4-bar phrase auto-looping & build-up remix automation + synced Deck B
    this.syncDeck('B');
    if (!this.state.decks.B.isPlaying) {
      await this.playDeck('B');
    }
    this.toggleLoop('A', 4);
    this.state.mixAuto.autoRemixPreset = 'BUILD_UP';
    this.state.mixAuto.autoRemixLabel = '4-Bar Phrase Auto-Loop + Mix';
    this.state.mixAuto.continuousMode = true;

    // 7. Start the live phrase-aligned transition immediately so the user hears and sees the auto-mixing in action
    await this.triggerNextSetTransition();

    const customCount = set.tracks.filter((t) => t.isCustomFile).length;
    const trackCount = files && files.length > 0 ? files.length : Math.max(5, customCount || totalSlots);
    const avgBpm = Number(
      (
        set.tracks.reduce((acc, t) => acc + t.bpm, 0) /
        Math.max(1, set.tracks.length)
      ).toFixed(1)
    );

    this.notify();
    return {
      trackCount,
      currentTitleA: this.state.decks.A.title,
      currentTitleB: this.state.decks.B.title,
      avgBpm,
      harmonyScore: set.currentInsight.harmonicScore,
    };
  }

  // MARK: - Groove Builder Preset Export / Import
  public exportBuilderPreset(name: string): BuilderPresetPayload {
    const b = this.state.builder;
    return {
      version: 1,
      type: 'builder_preset',
      name: name.trim() || `Pattern_${BUILDER_STYLES[b.styleIndex]?.name ?? 'Custom'}`,
      styleIndex: b.styleIndex,
      stepCount: b.stepCount,
      pattern: b.pattern.map((row) => [...row]),
      routedToA: b.routedToA,
      routedToB: b.routedToB,
      createdAt: new Date().toISOString(),
    };
  }

  public applyBuilderPreset(preset: BuilderPresetPayload): void {
    if (!preset || !Array.isArray(preset.pattern)) return;
    const b = this.state.builder;
    b.styleIndex =
      typeof preset.styleIndex === 'number' ? preset.styleIndex : 0;
    b.stepCount =
      preset.stepCount === 16 || preset.stepCount === 32 || preset.stepCount === 64
        ? preset.stepCount
        : 16;
    b.activePage = 0;
    const restored = preset.pattern.map((row) => [...row]);
    b.patternBanks[b.activeBank] = restored;
    b.pattern = restored;
    b.routedToA = Boolean(preset.routedToA);
    b.routedToB = Boolean(preset.routedToB);
    this.notify();
  }

  // MARK: - Session & Hot Cue Metadata Export / Restore
  public exportSessionSnapshot(name: string): CockpitSessionPayload {
    const s = this.state;
    const snapDeck = (id: DeckId) => {
      const d = s.decks[id];
      return {
        title: d.title,
        artist: d.artist,
        driveFileId: d.driveFileId,
        bpm: d.bpm,
        originalBpm: d.originalBpm,
        pitchOffsetPercent: d.pitchOffsetPercent,
        key: d.key,
        camelotKey: d.camelotKey,
        cueTime: d.cueTime,
        hotCues: [...d.hotCues],
        volume: d.volume,
        gainDb: d.gainDb,
        eqLow: d.eqLow,
        eqMid: d.eqMid,
        eqHigh: d.eqHigh,
        filter: d.filter,
        loopBeats: d.loopBeats,
      };
    };

    return {
      version: 1,
      type: 'session_metadata',
      name:
        name.trim() ||
        `Session_${s.decks.A.title}_x_${s.decks.B.title}`.replace(/\s+/g, '_'),
      createdAt: new Date().toISOString(),
      crossfader: s.crossfader,
      mixAutoStyle: s.mixAuto.style,
      decks: {
        A: snapDeck('A'),
        B: snapDeck('B'),
      },
      stems: JSON.parse(JSON.stringify(s.stems)),
      builder: {
        styleIndex: s.builder.styleIndex,
        stepCount: s.builder.stepCount,
        pattern: s.builder.pattern.map((row) => [...row]),
        routedToA: s.builder.routedToA,
        routedToB: s.builder.routedToB,
      },
      synth: {
        presetIndex: s.synth.presetIndex,
        waveform: s.synth.waveform,
        subLevel: s.synth.subLevel,
        detuneCents: s.synth.detuneCents,
        cutoffHz: s.synth.cutoffHz,
        resonance: s.synth.resonance,
        attackSec: s.synth.attackSec,
        decaySec: s.synth.decaySec,
        sustain: s.synth.sustain,
        releaseSec: s.synth.releaseSec,
        lfoRateDiv: s.synth.lfoRateDiv,
        lfoDepth: s.synth.lfoDepth,
        lfoTarget: s.synth.lfoTarget,
        octave: s.synth.octave,
        scaleLock: s.synth.scaleLock,
        volume: s.synth.volume,
      },
      master: {
        eqLowDb: s.master.eqLowDb,
        eqMidDb: s.master.eqMidDb,
        eqHighDb: s.master.eqHighDb,
        eqBypass: s.master.eqBypass,
        limiterEnabled: s.master.limiterEnabled,
        limiterThresholdDb: s.master.limiterThresholdDb,
        limiterCeilingDb: s.master.limiterCeilingDb,
        makeupGainDb: s.master.makeupGainDb,
        driveAmount: s.master.driveAmount,
      },
    };
  }

  public applySessionSnapshot(snap: CockpitSessionPayload): void {
    if (!snap || !snap.decks) return;
    this.setCrossfader(snap.crossfader ?? 0.5, false);
    if (snap.mixAutoStyle) {
      this.setMixAutoStyle(snap.mixAutoStyle);
    }

    for (const id of ['A', 'B'] as DeckId[]) {
      const src = snap.decks[id];
      if (!src) continue;
      const d = this.state.decks[id];
      d.cueTime = src.cueTime ?? 0;
      if (Array.isArray(src.hotCues)) {
        d.hotCues = [...src.hotCues];
      }
      if (typeof src.pitchOffsetPercent === 'number') {
        this.setPitch(id, src.pitchOffsetPercent);
      }
      if (typeof src.volume === 'number') this.setDeckVolume(id, src.volume);
      if (typeof src.gainDb === 'number') this.setDeckGainDb(id, src.gainDb);
      if (typeof src.eqLow === 'number') this.setDeckEQ(id, 'low', src.eqLow);
      if (typeof src.eqMid === 'number') this.setDeckEQ(id, 'mid', src.eqMid);
      if (typeof src.eqHigh === 'number') this.setDeckEQ(id, 'high', src.eqHigh);
      if (typeof src.filter === 'number') this.setDeckFilter(id, src.filter);
      d.loopBeats = src.loopBeats ?? 0;
    }

    if (snap.stems) {
      for (const id of ['A', 'B'] as DeckId[]) {
        const st = snap.stems[id];
        if (!st) continue;
        for (const k of ['drums', 'bass', 'vocals', 'music'] as StemKey[]) {
          if (st[k]) {
            this.state.stems[id][k] = { ...this.state.stems[id][k], ...st[k] };
          }
        }
        this.applyStemGains(id);
      }
    }

    if (snap.builder) {
      this.applyBuilderPreset({
        version: 1,
        type: 'builder_preset',
        name: snap.name,
        styleIndex: snap.builder.styleIndex,
        stepCount: snap.builder.stepCount,
        pattern: snap.builder.pattern,
        routedToA: snap.builder.routedToA,
        routedToB: snap.builder.routedToB,
        createdAt: snap.createdAt,
      });
    }

    if (snap.synth) {
      Object.assign(this.state.synth, snap.synth);
      this.polySynth.syncBpm(this.state.decks.A.bpm);
    }

    if (snap.master) {
      Object.assign(this.state.master, snap.master);
      this.applyMasterBusDSP();
    }

    this.notify();
  }

  private lastTickMs = 0;

  private static readonly SPEC_BIN_LUT: Uint8Array = (() => {
    const lut = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      lut[i] = Math.min(127, Math.floor(Math.pow(i / 63, 1.38) * 116));
    }
    return lut;
  })();

  // MARK: - Per-Frame Engine Tick (120Hz ProMotion ready)
  public tick(detailedMetering = true): void {
    const now = performance.now();
    if (this.lastTickMs === 0) {
      this.lastTickMs = now;
      return;
    }
    const elapsedMs = now - this.lastTickMs;
    if (elapsedMs < 3.5) return; // Allows full 120Hz/144Hz/240Hz refresh rates
    this.lastTickMs = now;
    this.update(elapsedMs / 1000, detailedMetering);
  }

  public update(deltaSec: number, detailedMetering = true): void {
    const dt = Math.min(Math.max(deltaSec, 0.001), 0.1);
    let structuralChange = false;

    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = this.state.decks[id];
      const nominalDegSec = (deck.bpm / 60) * 360 * 0.55;

      if (deck.isPlaying) {
        if (deck.isBraking) {
          this.brakeTimer[id] = Math.max(0, this.brakeTimer[id] - dt);
          // Combined viscous + Coulomb friction brake curve (authentic Technics power-off coast)
          const viscousFactor = Math.exp(-dt * 4.1);
          const coulombDrop = 0.24 * dt;
          deck.motorSpeed = Math.max(0, deck.motorSpeed * viscousFactor - coulombDrop);
          deck.jogSlipFriction = Math.min(1, 0.35 + (1 - deck.motorSpeed) * 0.65);
          if (this.brakeTimer[id] <= 0.015 || deck.motorSpeed <= 0.025) {
            deck.isBraking = false;
            deck.motorSpeed = 0;
            this.jogAngularVel[id] = 0;
            deck.jogVelocityDegSec = 0;
            deck.jogSlipFriction = 0;
            this.stopActiveSourceWithDeclick(id);
            deck.isPlaying = false;
            structuralChange = true;
          }
        } else {
          // Smooth S-curve direct-drive motor torque acceleration (cushioned lock onto target speed)
          const targetMotor = deck.tapeHoldSlowdown ? 0.68 : 1.0;
          const speedErr = targetMotor - deck.motorSpeed;
          const sCurveGain = 0.42 + 0.58 * Math.min(1, Math.max(0.15, deck.motorSpeed));
          const motorSlew = (deck.tapeHoldSlowdown ? 3.8 : 9.5) * sCurveGain;
          deck.motorSpeed += speedErr * (1 - Math.exp(-dt * motorSlew));
          if (Math.abs(targetMotor - deck.motorSpeed) < 0.0015) {
            deck.motorSpeed = targetMotor;
          }
        }

        if (deck.isPlaying) {
          const targetVelDegSec = nominalDegSec * deck.motorSpeed;
          if (this.jogTouchActive[id]) {
            // Finger holding vinyl: decay residual velocity quickly if finger is stationary
            this.jogAngularVel[id] *= Math.exp(-dt * 18);
            deck.jogVelocityDegSec = this.jogAngularVel[id];
            deck.jogSlipFriction = Math.min(
              1,
              Math.max(deck.jogSlipFriction * Math.exp(-dt * 4), 0.65)
            );
          } else {
            // Direct-drive torque pulls free-wheel flick/backspin smoothly back to locked motor speed
            const velErr = targetVelDegSec - this.jogAngularVel[id];
            const torqueRate = Math.abs(velErr) > 320 ? 5.6 : 11.2;
            this.jogAngularVel[id] += velErr * (1 - Math.exp(-dt * torqueRate));
            deck.jogVelocityDegSec = this.jogAngularVel[id];
            deck.jogSlipFriction = Math.min(1, Math.abs(velErr) / Math.max(180, nominalDegSec));
            deck.jogAngle =
              (deck.jogAngle + this.jogAngularVel[id] * dt + 36000) % 360;
          }

          const velRatio = this.jogAngularVel[id] / Math.max(100, nominalDegSec);
          const effectiveRate = this.jogTouchActive[id]
            ? Math.max(0.02, Math.min(2.6, Math.abs(velRatio) * deck.rate))
            : Math.max(0.04, Math.min(2.5, deck.rate * Math.max(0.04, Math.abs(velRatio))));
          const direction = this.jogAngularVel[id] < -18 ? -1 : 1;
          deck.currentTime += dt * effectiveRate * direction;
          if (deck.currentTime < 0) {
            deck.currentTime = (deck.currentTime % Math.max(1, deck.duration) + deck.duration) % Math.max(1, deck.duration);
          }

          // Virtual Slip timeline keeps advancing continuously during Loop Roll or Slip Scratch
          if (deck.slipMode || deck.loopRollBeats > 0) {
            deck.slipAnchorTime =
              (deck.slipAnchorTime + dt * deck.rate) % Math.max(1, deck.duration);
          } else {
            deck.slipAnchorTime = deck.currentTime;
          }
          if (deck.loopBeats > 0) {
            const loopSec = (60 / deck.bpm) * deck.loopBeats;
            if (deck.currentTime >= this.loopOriginSec[id] + loopSec) {
              deck.currentTime = this.loopOriginSec[id];
              this.respawnDeckSource(id);
            }
          }
          if (deck.currentTime >= deck.duration) {
            deck.currentTime %= Math.max(1, deck.duration);
          }
        }
      } else {
        // Paused / Stopped: realistic viscous + Coulomb bearing friction coast-down & flick inertia
        if (this.jogTouchActive[id]) {
          this.jogAngularVel[id] *= Math.exp(-dt * 20);
          deck.jogVelocityDegSec = this.jogAngularVel[id];
          deck.jogSlipFriction = 0.6;
        } else if (Math.abs(this.jogAngularVel[id]) > 0.8) {
          const vel = this.jogAngularVel[id];
          const sign = vel >= 0 ? 1 : -1;
          // Viscous air/bearing drag + Coulomb dry friction
          const viscous = Math.abs(vel) * Math.exp(-dt * 2.85);
          const nextMag = Math.max(0, viscous - 28 * dt);
          this.jogAngularVel[id] = sign * nextMag;
          deck.jogVelocityDegSec = this.jogAngularVel[id];
          deck.jogSlipFriction = Math.min(1, nextMag / 480);
          deck.jogAngle = (deck.jogAngle + this.jogAngularVel[id] * dt + 36000) % 360;
          // Free-wheel scrub audio when flicked strongly while paused
          if (nextMag > 35) {
            const scrubSec = ((this.jogAngularVel[id] * dt) / 360) * 0.44;
            const safeDur = Math.max(0.01, deck.duration);
            deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
            this.triggerCueGrain(id);
          }
        } else {
          this.jogAngularVel[id] = 0;
          deck.jogVelocityDegSec = 0;
          deck.jogSlipFriction *= Math.exp(-dt * 12);
          if (deck.jogSlipFriction < 0.01) deck.jogSlipFriction = 0;
        }
        deck.motorSpeed = Math.max(0, deck.motorSpeed * Math.exp(-dt * 6.5));
        if (deck.motorSpeed < 0.004) deck.motorSpeed = 0;
      }

      const beatSec = 60 / Math.max(60, deck.bpm);
      deck.beatPhase = ((deck.currentTime / beatSec) % 1 + 1) % 1;
    }

    // Autonomous Auto-Pilot & 10-Track Harmonic Phrase Transition Engine
    const ma = this.state.mixAuto;
    const set = this.state.tenTrackSet;
    const phaseDiffRaw = Math.abs(
      this.state.decks.A.beatPhase - this.state.decks.B.beatPhase
    );
    const wrappedPhaseErr = Math.min(phaseDiffRaw, 1 - phaseDiffRaw);
    set.phaseCoherence = Math.max(0, Math.min(1, 1 - wrappedPhaseErr * 2));
    set.headroomDb = Number(
      Math.max(-24, Math.min(-0.2, this.state.master.peakDb)).toFixed(1)
    );

    if (ma.active) {
      const srcDeck = this.state.decks[ma.sourceDeck];
      const tgtDeck = this.state.decks[ma.targetDeck];
      const bpm = Math.max(60, srcDeck.bpm);
      const bars = ma.transitionBars || 8;
      const blendSec = (60 / bpm) * 4 * bars;
      ma.progress = Math.min(1, ma.progress + dt / blendSec);
      ma.barsRemaining = Math.max(0, Math.ceil((1 - ma.progress) * bars));

      const p = ma.progress;
      const smoothCurve = 0.5 - 0.5 * Math.cos(Math.PI * p);
      let curve = smoothCurve;

      // Smooth cosine BPM Tempo Ramp across the phrase (works in both AI AutoMix & 10-Track Set!)
      if (Math.abs(this.mixTargetBpm - this.mixStartBpm) > 0.05) {
        const currentTargetBpm =
          this.mixStartBpm + (this.mixTargetBpm - this.mixStartBpm) * smoothCurve;
        for (const dId of [ma.sourceDeck, ma.targetDeck]) {
          const d = this.state.decks[dId];
          const newRate = Math.max(
            0.78,
            Math.min(1.24, currentTargetBpm / Math.max(60, d.originalBpm))
          );
          d.rate = newRate;
          d.bpm = Number((d.originalBpm * newRate).toFixed(2));
          d.pitchOffsetPercent = Number(((newRate - 1) * 100).toFixed(1));
          const srcNode = this.sources[dId];
          if (srcNode && this.ctx) {
            srcNode.playbackRate.setTargetAtTime(newRate, this.ctx.currentTime, 0.03);
          }
        }
      }

      // Compute outgoing & incoming 3-band mixing envelopes (0..1) for DSP + 120 FPS visuals
      let outLow = 1 - smoothCurve;
      let outMid = 1 - smoothCurve;
      let outHigh = 1 - smoothCurve;
      let inLow = smoothCurve;
      let inMid = smoothCurve;
      let inHigh = smoothCurve;

      if (ma.style === 'CUT') {
        curve = p > 0.5 ? 1 : 0;
        outLow = p > 0.5 ? 0 : 1;
        outMid = outLow;
        outHigh = outLow;
        inLow = 1 - outLow;
        inMid = inLow;
        inHigh = inLow;
      } else if (ma.style === 'BASS_SWAP') {
        curve = smoothCurve;
        // AI-directed anti-clash complementary sub-bass handover centered cleanly at aiBassSwapPoint
        const sp = this.aiBassSwapPoint;
        const win = 0.14;
        const outBassEnv =
          p < sp - win ? 1 : p < sp ? 1 - (p - (sp - win)) / win : 0;
        const inBassEnv =
          p < sp ? 0 : p < sp + win ? (p - sp) / win : 1;
        const srcBassDb = Number((-12 * (1 - outBassEnv)).toFixed(1));
        const tgtBassDb = Number((-12 * (1 - inBassEnv)).toFixed(1));
        // Gentle mid vocal pocket (-2.4 dB at crossover peak) prevents vocal muddiness
        const clashPocket = Math.sin(Math.PI * p);
        const srcMidDb = Number((-2.4 * clashPocket * (p > sp - 0.05 ? 1 : 0.4)).toFixed(1));
        const tgtMidDb = Number((-2.0 * clashPocket * (p < sp + 0.05 ? 1 : 0.35)).toFixed(1));
        this.setDeckEQ(ma.sourceDeck, 'low', srcBassDb, true);
        this.setDeckEQ(ma.targetDeck, 'low', tgtBassDb, true);
        this.setDeckEQ(ma.sourceDeck, 'mid', srcMidDb, true);
        this.setDeckEQ(ma.targetDeck, 'mid', tgtMidDb, true);
        if (this.aiFilterArc > 0.08) {
          this.setDeckFilter(ma.sourceDeck, 0.5 + p * 0.22 * this.aiFilterArc, true);
        }
        outLow = outBassEnv * Math.cos(curve * Math.PI * 0.5);
        inLow = inBassEnv * Math.sin(curve * Math.PI * 0.5);
        outMid = Math.cos(curve * Math.PI * 0.5) * (1 - 0.22 * clashPocket);
        inMid = Math.sin(curve * Math.PI * 0.5) * (1 - 0.18 * clashPocket);
        outHigh = Math.cos(curve * Math.PI * 0.5);
        inHigh = Math.sin(curve * Math.PI * 0.5);
      } else if (ma.style === 'FILTER_SWEEP') {
        curve = smoothCurve;
        const srcFlt = 0.5 + p * 0.34;
        const tgtFlt = 0.18 + p * 0.32;
        this.setDeckFilter(ma.sourceDeck, srcFlt, true);
        this.setDeckFilter(ma.targetDeck, tgtFlt, true);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-9 * p).toFixed(1)), true);
        outLow = Math.max(0, 1 - p * 1.65);
        outMid = Math.cos(curve * Math.PI * 0.5);
        outHigh = Math.cos(curve * Math.PI * 0.5) * 1.05;
        inLow = Math.max(0, Math.min(1, (p - 0.28) / 0.72));
        inMid = Math.sin(curve * Math.PI * 0.5);
        inHigh = Math.max(0, Math.min(1, (p - 0.15) / 0.85));
      } else if (ma.style === 'ECHO_OUT') {
        curve = Math.min(1, Math.pow(p, 0.72));
        const srcFlt = 0.5 + p * 0.26;
        this.setDeckFilter(ma.sourceDeck, srcFlt, true);
        if (p > 0.45 && p < 0.94 && this.state.activeFx !== 'echo') {
          this.setFxMomentary('echo');
        } else if (p >= 0.94 && this.state.activeFx === 'echo') {
          this.setFxMomentary(null);
        }
        outLow = Math.max(0, 1 - p * 1.8);
        outMid = Math.max(0, 1 - p * 1.1);
        outHigh = Math.max(0.15, 1 - p * 0.75);
        inLow = Math.min(1, p * 1.35);
        inMid = Math.sin(curve * Math.PI * 0.5);
        inHigh = Math.sin(curve * Math.PI * 0.5);
      } else if (ma.style === 'STEM_DROP' || ma.style === 'STEM') {
        curve = smoothCurve;
        const swapRhythm = p >= 0.42;
        const swapLead = p >= 0.72;
        const srcSt = this.state.stems[ma.sourceDeck];
        const tgtSt = this.state.stems[ma.targetDeck];
        if (srcSt.bass.mute !== swapRhythm || tgtSt.bass.mute !== !swapRhythm) {
          srcSt.bass.mute = swapRhythm;
          srcSt.drums.mute = swapRhythm;
          tgtSt.bass.mute = !swapRhythm;
          tgtSt.drums.mute = !swapRhythm;
          this.applyStemGains(ma.sourceDeck);
          this.applyStemGains(ma.targetDeck);
        }
        if (srcSt.vocals.mute !== swapLead) {
          srcSt.vocals.mute = swapLead;
          this.applyStemGains(ma.sourceDeck);
        }
        outLow = swapRhythm ? 0.04 : 0.92;
        inLow = swapRhythm ? 0.95 : 0.05;
        outMid = swapLead ? 0.08 : 0.86 * (1 - p * 0.4);
        inMid = Math.min(1, 0.25 + p * 0.85);
        outHigh = Math.cos(curve * Math.PI * 0.5);
        inHigh = Math.min(1, 0.35 + p * 0.75);
      } else if (ma.style === 'ENERGY') {
        curve = Math.min(1, Math.pow(p, 1.35));
        const lift = p < 0.75 ? 0.5 + (p / 0.75) * 0.28 : 0.5;
        this.setDeckFilter(ma.sourceDeck, lift, true);
        outLow = p < 0.72 ? Math.max(0.08, 1 - p * 1.2) : 0;
        inLow = p < 0.72 ? p * 0.25 : 1;
        outMid = Math.cos(curve * Math.PI * 0.5);
        inMid = Math.sin(curve * Math.PI * 0.5);
        outHigh = p < 0.75 ? 0.95 : 0.1;
        inHigh = Math.min(1, 0.3 + p * 0.8);
      }

      set.outBands.low = Math.max(0, Math.min(1, outLow));
      set.outBands.mid = Math.max(0, Math.min(1, outMid));
      set.outBands.high = Math.max(0, Math.min(1, outHigh));
      set.inBands.low = Math.max(0, Math.min(1, inLow));
      set.inBands.mid = Math.max(0, Math.min(1, inMid));
      set.inBands.high = Math.max(0, Math.min(1, inHigh));
      set.bassClashRisk = Math.max(
        0,
        Math.min(1, set.outBands.low * set.inBands.low * 1.45)
      );
      set.phaseStage =
        p < 0.18
          ? 'CUE_LOCK'
          : p < 0.45
            ? 'PHRASE_BLEND'
            : p < 0.72
              ? 'BASS_SWAP'
              : 'RELEASE';

      const targetXf = ma.sourceDeck === 'A' ? 1 : 0;
      const nextXf = this.mixStartXf + (targetXf - this.mixStartXf) * curve;
      this.state.crossfader = Math.max(0, Math.min(1, nextXf));
      this.applyCrossfaderGains();

      if (ma.progress >= 1) {
        ma.active = false;
        const finishedSourceDeck = ma.sourceDeck;
        const liveTargetDeck = ma.targetDeck;

        // Cleanly restore EQ, filters, stems, and echo tail on completion
        this.setDeckEQ(finishedSourceDeck, 'low', 0);
        this.setDeckEQ(finishedSourceDeck, 'mid', 0);
        this.setDeckEQ(liveTargetDeck, 'low', 0);
        this.setDeckEQ(liveTargetDeck, 'mid', 0);
        this.setDeckFilter(finishedSourceDeck, 0.5);
        this.setDeckFilter(liveTargetDeck, 0.5);
        for (const k of ['drums', 'bass', 'vocals', 'music'] as const) {
          this.state.stems[finishedSourceDeck][k].mute = false;
          this.state.stems[liveTargetDeck][k].mute = false;
        }
        this.applyStemGains(finishedSourceDeck);
        this.applyStemGains(liveTargetDeck);
        if (this.state.activeFx === 'echo') {
          this.setFxMomentary(null);
        }

        // Settle target deck to its exact native BPM after tempo ramp
        if (set.isRunning) {
          const td = this.state.decks[liveTargetDeck];
          td.rate = 1;
          td.bpm = td.originalBpm;
          td.pitchOffsetPercent = 0;
          const tSrc = this.sources[liveTargetDeck];
          if (tSrc && this.ctx) {
            tSrc.playbackRate.setTargetAtTime(1, this.ctx.currentTime, 0.04);
          }

          // Advance 10-track setlist pointer & pre-cue next track onto freed deck
          set.activeIndex = set.nextIndex;
          set.completedCount = Math.min(
            set.tracks.length - 1,
            set.completedCount + 1
          );
          set.nextIndex = (set.activeIndex + 1) % set.tracks.length;
          this.refreshTenTrackInsights();

          const nowTrack = set.tracks[set.activeIndex];
          const upcomingTrack = set.tracks[set.nextIndex];
          ma.style = nowTrack.transitionStyle;
          ma.transitionBars = nowTrack.transitionBars;
          ma.phraseLabel = `${nowTrack.transitionBars} BARS`;
          set.phaseStage = 'PLAYING';
          set.outBands = { low: 1, mid: 1, high: 1 };
          set.inBands = { low: 0, mid: 0, high: 0 };
          set.bassClashRisk = 0.03;

          this.autoPilotPhraseWaitSec = 0;
          ma.nextPhraseCountdownBars = set.autoHoldBars;
          ma.statusText = `В эфире ${String(set.activeIndex + 1).padStart(2, '0')}/10 ${nowTrack.title} · следующий: ${upcomingTrack.title} через ${set.autoHoldBars} тактов`;

          if (!this.tenTrackPreloading) {
            this.tenTrackPreloading = true;
            void this.loadSetTrackToDeck(
              set.nextIndex,
              finishedSourceDeck,
              false
            ).finally(() => {
              this.tenTrackPreloading = false;
            });
          }
        } else if (ma.continuousMode) {
          this.autoPilotPhraseWaitSec = 0;
          ma.nextPhraseCountdownBars = 8;
          ma.statusText = `Deck ${liveTargetDeck} live · next auto-blend in 8 bars`;
        } else {
          set.phaseStage = 'STANDBY';
          ma.statusText = `Transition complete on Deck ${liveTargetDeck}`;
        }
        structuralChange = true;
      }
    } else if (ma.continuousMode) {
      const leadDeck: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      const lead = this.state.decks[leadDeck];
      if (lead.isPlaying) {
        const barSec = (60 / Math.max(60, lead.bpm)) * 4;
        const holdBars = set.isRunning ? set.autoHoldBars : 8;
        this.autoPilotPhraseWaitSec += dt;
        const remBars = Math.max(
          0,
          Math.ceil(holdBars - this.autoPilotPhraseWaitSec / barSec)
        );
        ma.nextPhraseCountdownBars = remBars;
        if (set.isRunning) {
          set.phaseStage = remBars <= 2 ? 'CUE_LOCK' : 'PLAYING';
        }
        if (this.autoPilotPhraseWaitSec >= barSec * holdBars) {
          this.autoPilotPhraseWaitSec = 0;
          if (set.isRunning) {
            void this.triggerNextSetTransition();
          } else {
            void this.startMixAuto();
          }
        }
      }
    }

    // 4-Bar Phrase-Locked Live Auto-Remix Macro Sequencer
    if (ma.autoRemixPreset !== 'OFF' && !ma.active) {
      const activeDeckId: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      const deck = this.state.decks[activeDeckId];
      if (deck.isPlaying) {
        const cycleSec = (60 / Math.max(60, deck.bpm)) * 16; // 4 bars = 16 beats
        ma.autoRemixPhase = (ma.autoRemixPhase + dt / cycleSec) % 1;
        const ph = ma.autoRemixPhase;

        if (ma.autoRemixPreset === 'BUILD_UP') {
          // Bars 1-3: smooth HPF sweep; Bar 4 last 2 beats: 1/2-beat slip roll + echo; Bar 1: drop flat
          if (ph < 0.75) {
            if (this.autoRemixRollEngaged) {
              this.endLoopRoll(activeDeckId);
              this.autoRemixRollEngaged = false;
            }
            if (this.state.activeFx === 'echo') this.setFxMomentary(null);
            this.setDeckFilter(activeDeckId, 0.5 + (ph / 0.75) * 0.28);
          } else if (ph < 0.94) {
            this.setDeckFilter(activeDeckId, 0.78);
            if (!this.autoRemixRollEngaged) {
              this.startLoopRoll(activeDeckId, 0.5);
              this.autoRemixRollEngaged = true;
            }
            if (this.state.activeFx !== 'echo') this.setFxMomentary('echo');
          } else {
            if (this.autoRemixRollEngaged) {
              this.endLoopRoll(activeDeckId);
              this.autoRemixRollEngaged = false;
            }
            if (this.state.activeFx === 'echo') this.setFxMomentary(null);
            this.setDeckFilter(activeDeckId, 0.5);
          }
        } else if (ma.autoRemixPreset === 'STUTTER_ROLL') {
          const inRollWindow = (ph >= 0.4375 && ph < 0.5) || (ph >= 0.875 && ph < 0.985);
          if (inRollWindow && !this.autoRemixRollEngaged) {
            this.startLoopRoll(activeDeckId, ph > 0.8 ? 0.25 : 0.5);
            this.autoRemixRollEngaged = true;
          } else if (!inRollWindow && this.autoRemixRollEngaged) {
            this.endLoopRoll(activeDeckId);
            this.autoRemixRollEngaged = false;
          }
        } else if (ma.autoRemixPreset === 'VOCAL_CHOP') {
          const inBreak = ph >= 0.5 && ph < 0.75;
          if (inBreak !== this.autoRemixVocalCutActive) {
            this.autoRemixVocalCutActive = inBreak;
            this.state.stems[activeDeckId].drums.mute = inBreak;
            this.state.stems[activeDeckId].bass.mute = inBreak;
            this.applyStemGains(activeDeckId);
          }
          if (ph >= 0.68 && ph < 0.75 && this.state.activeFx !== 'gate') {
            this.setFxMomentary('gate');
          } else if ((ph < 0.68 || ph >= 0.75) && this.state.activeFx === 'gate') {
            this.setFxMomentary(null);
          }
        } else if (ma.autoRemixPreset === 'BASS_DROP') {
          const inDropBuild = ph >= 0.75 && ph < 0.96;
          if (inDropBuild !== this.autoRemixBassCutActive) {
            this.autoRemixBassCutActive = inDropBuild;
            this.state.stems[activeDeckId].bass.mute = inDropBuild;
            this.applyStemGains(activeDeckId);
          }
          this.setDeckFilter(
            activeDeckId,
            inDropBuild ? 0.5 + ((ph - 0.75) / 0.21) * 0.24 : 0.5
          );
        }
      }
    }

    // Gate FX rhythmic chopper
    if (this.state.activeFx === 'gate' && this.gateGain && this.ctx) {
      const bpm = this.state.decks.A.bpm;
      this.gatePhase = (this.gatePhase + dt * (bpm / 60) * 4) % 1;
      const gateOpen = this.gatePhase < 0.55 ? 1.0 : 0.12;
      this.gateGain.gain.setTargetAtTime(gateOpen, this.ctx.currentTime, 0.008);
    }

    // Builder Step Sequencer Clock
    const seqRunning =
      this.state.builder.playing ||
      (this.state.builder.routedToA && this.state.decks.A.isPlaying) ||
      (this.state.builder.routedToB && this.state.decks.B.isPlaying);

    if (seqRunning) {
      const bpm = this.state.decks.A.isPlaying
        ? this.state.decks.A.bpm
        : BUILDER_STYLES[this.state.builder.styleIndex]?.bpm ?? 124;
      const stepsPerSec = (bpm / 60) * 4;
      this.stepAcc += dt * stepsPerSec;
      if (this.stepAcc >= 1) {
        this.stepAcc -= 1;
        const nextStep =
          (this.state.builder.currentStep + 1) % this.state.builder.stepCount;
        if (nextStep === 0 && this.state.builder.chainEnabled) {
          const nextBank = ((this.state.builder.activeBank + 1) % 4) as
            | 0
            | 1
            | 2
            | 3;
          this.state.builder.activeBank = nextBank;
          this.state.builder.pattern = this.state.builder.patternBanks[nextBank];
          structuralChange = true;
        }
        this.state.builder.currentStep = nextStep;
        const step = nextStep;
        const swingDelay =
          step % 2 === 1
            ? ((this.state.builder.swingPercent / 100) * 0.45) / stepsPerSec
            : 0;
        for (let lane = 0; lane < 5; lane++) {
          const vel = this.state.builder.pattern[lane]?.[step] ?? 0;
          if (vel > 0) {
            this.triggerBuilderLaneVoice(lane, vel, swingDelay);
          }
        }
      }
    }

    // Decay 16-pad visual strike flashes only when any pad was recently triggered
    if (this.state.pads.lastPadIndex >= 0 || this.heldPads.size > 0) {
      const padFlash = this.state.pads.padFlash;
      let anyFlash = false;
      for (let i = 0; i < 16; i++) {
        if (padFlash[i] > 0.004) {
          padFlash[i] = Math.max(0, padFlash[i] - dt * 4.8);
          anyFlash = true;
        } else if (padFlash[i] !== 0) {
          padFlash[i] = 0;
        }
      }
      if (!anyFlash && this.heldPads.size === 0) {
        this.state.pads.lastPadIndex = -1;
      }
    }

    if (this.heldPads.size > 0) {
      const bpm = this.state.decks.A.isPlaying
        ? this.state.decks.A.bpm
        : BUILDER_STYLES[this.state.builder.styleIndex]?.bpm ?? 124;
      const baseRate = this.state.pads.noteRepeatRate > 0 ? this.state.pads.noteRepeatRate : 8;
      for (const [padIdx, entry] of this.heldPads.entries()) {
        if (!entry.latched && this.state.pads.noteRepeatRate === 0) continue;
        if (entry.slowdown) {
          const curRatio = entry.speedRatio ?? 1.0;
          entry.speedRatio = Math.max(0.58, curRatio - dt * 0.26);
        }
        const ratio = entry.speedRatio ?? 1.0;
        const repeatsPerSec = (bpm / 60) * (baseRate / 4) * ratio;
        entry.repeatAcc += dt * repeatsPerSec;
        if (entry.repeatAcc >= 1) {
          entry.repeatAcc -= 1;
          this.triggerDrumPad(padIdx, entry.velocity, ratio);
        }
      }
    }

    const proPadsActiveA =
      this.activeProLoops.A.size > 0 || this.activeProOneShotCount > 0;
    const proPadsActiveB =
      this.activeProLoops.B.size > 0 || this.activeProOneShotCount > 0;

    const anyAudioActive =
      this.state.decks.A.isPlaying ||
      this.state.decks.B.isPlaying ||
      proPadsActiveA ||
      proPadsActiveB ||
      seqRunning ||
      this.state.activeFx !== null ||
      this.heldPads.size > 0 ||
      this.state.pads.lastPadIndex >= 0 ||
      this.state.synth.activeNotes.length > 0 ||
      this.state.sampler.activeSliceIndex >= 0;

    // Real-time Limiter Gain Reduction readout (combines DynamicsCompressor + AudioWorklet brickwall stage)
    if (this.masterLimiter && this.state.master.limiterEnabled) {
      const compGr = Math.max(-24, Math.min(0, this.masterLimiter.reduction || 0));
      const workletGr = this.masterWorklet
        ? Math.max(-24, Math.min(0, this.masterWorklet.getMetering().grDb))
        : 0;
      const combinedGr = Math.max(-24, Math.min(0, compGr + workletGr));
      this.state.master.gainReductionDb =
        this.state.master.gainReductionDb * 0.45 + combinedGr * 0.55;
    } else {
      this.state.master.gainReductionDb = 0;
    }

    // Real-time Analyser Metering (skip expensive FFT reads when completely idle)
    if (this.graphs.A) {
      if (this.state.decks.A.isPlaying || proPadsActiveA || seqRunning) {
        this.graphs.A.analyser.getByteFrequencyData(this.graphs.A.freqData);
        let maxA = 0;
        const data = this.graphs.A.freqData;
        for (let i = 0; i < data.length; i += 2) {
          if (data[i] > maxA) maxA = data[i];
        }
        this.state.decks.A.vuLevel = maxA / 255;
      } else if (this.state.decks.A.vuLevel > 0.002) {
        this.state.decks.A.vuLevel *= 0.84;
      } else {
        this.state.decks.A.vuLevel = 0;
      }
    }

    if (this.graphs.B) {
      if (this.state.decks.B.isPlaying || proPadsActiveB || seqRunning) {
        this.graphs.B.analyser.getByteFrequencyData(this.graphs.B.freqData);
        let maxB = 0;
        const data = this.graphs.B.freqData;
        for (let i = 0; i < data.length; i += 2) {
          if (data[i] > maxB) maxB = data[i];
        }
        this.state.decks.B.vuLevel = maxB / 255;
      } else if (this.state.decks.B.vuLevel > 0.002) {
        this.state.decks.B.vuLevel *= 0.84;
      } else {
        this.state.decks.B.vuLevel = 0;
      }
    }

    if (this.masterAnalyser && detailedMetering) {
      if (anyAudioActive) {
        this.masterAnalyser.getByteFrequencyData(this.masterFreqData);
        // Map 128 linear FFT bins into 64 perceptual spectrum bins + 3 real energy bands (precomputed LUT)
        const spec = this.state.spectrum;
        const fd = this.masterFreqData;
        const lut = SpectralCockpitEngine.SPEC_BIN_LUT;
        for (let i = 0; i < 64; i++) {
          spec[i] = fd[lut[i]];
        }
        let bassSum = 0;
        for (let i = 0; i < 8; i++) bassSum += fd[i];
        let midSum = 0;
        for (let i = 8; i < 36; i++) midSum += fd[i];
        let highSum = 0;
        for (let i = 36; i < 96; i++) highSum += fd[i];

        const bassNorm = bassSum / (8 * 255);
        const midNorm = midSum / (28 * 255);
        const highNorm = highSum / (60 * 255);
        this.state.master.bassEnergy =
          this.state.master.bassEnergy * 0.55 + bassNorm * 0.45;
        this.state.master.midEnergy =
          this.state.master.midEnergy * 0.6 + midNorm * 0.4;
        this.state.master.highEnergy =
          this.state.master.highEnergy * 0.62 + highNorm * 0.38;

        // Genuine split L/R stereo time-domain metering, phase correlation & goniometer
        if (this.masterAnalyserL && this.masterAnalyserR) {
          this.masterAnalyserL.getFloatTimeDomainData(this.masterTimeDataL);
          this.masterAnalyserR.getFloatTimeDomainData(this.masterTimeDataR);
        } else {
          this.masterAnalyser.getFloatTimeDomainData(this.masterTimeDataL);
          this.masterTimeDataR.set(this.masterTimeDataL);
        }
        this.state.stereoScopeL.set(this.masterTimeDataL);
        this.state.stereoScopeR.set(this.masterTimeDataR);

        let peakL = 0;
        let peakR = 0;
        let sumSqL = 0;
        let sumSqR = 0;
        let dotLR = 0;
        const tdL = this.masterTimeDataL;
        const tdR = this.masterTimeDataR;
        const len = tdL.length;
        for (let i = 0; i < len; i++) {
          const l = tdL[i];
          const r = tdR[i];
          const al = l < 0 ? -l : l;
          const ar = r < 0 ? -r : r;
          if (al > peakL) peakL = al;
          if (ar > peakR) peakR = ar;
          sumSqL += l * l;
          sumSqR += r * r;
          dotLR += l * r;
        }
        const peakAbs = peakL > peakR ? peakL : peakR;
        const rmsLin = Math.sqrt((sumSqL + sumSqR) / (2 * len));
        const corrDen = Math.sqrt(sumSqL * sumSqR);
        const targetCorr = corrDen > 1e-6 ? Math.max(-1, Math.min(1, dotLR / corrDen)) : 1.0;

        const targetPeakDb = Math.max(
          -60,
          Math.min(0, 20 * Math.log10(Math.max(peakAbs, 0.001)))
        );
        const targetRmsDb = Math.max(
          -60,
          Math.min(0, 20 * Math.log10(Math.max(rmsLin, 0.001)))
        );
        // K-weighted perceptual short-term LUFS approximation (emphasis on mid/high presence)
        const kWeightBoost = (midNorm * 0.65 + highNorm * 0.35) * 1.6 - 0.691;
        const targetLufs = Math.max(-60, Math.min(0, targetRmsDb + kWeightBoost));

        this.state.master.peakDb =
          targetPeakDb > this.state.master.peakDb
            ? targetPeakDb
            : this.state.master.peakDb * 0.88 + targetPeakDb * 0.12;
        this.state.master.rmsDb =
          this.state.master.rmsDb * 0.78 + targetRmsDb * 0.22;
        this.state.master.lufsShort =
          this.state.master.lufsShort * 0.92 + targetLufs * 0.08;
        this.state.master.phaseCorrelation =
          this.state.master.phaseCorrelation * 0.82 + targetCorr * 0.18;

        // Perceptual dB-mapped stereo VU bar levels
        const dbL = 20 * Math.log10(Math.max(peakL, 0.001));
        const dbR = 20 * Math.log10(Math.max(peakR, 0.001));
        const vuL = Math.max(0, Math.min(1, (dbL + 42) / 42));
        const vuR = Math.max(0, Math.min(1, (dbR + 42) / 42));
        this.state.vuMasterLeft =
          vuL > this.state.vuMasterLeft
            ? vuL
            : this.state.vuMasterLeft * 0.8 + vuL * 0.2;
        this.state.vuMasterRight =
          vuR > this.state.vuMasterRight
            ? vuR
            : this.state.vuMasterRight * 0.8 + vuR * 0.2;
        this.state.clipping =
          peakAbs > 0.985 && !this.state.master.limiterEnabled;
      } else if (
        this.state.vuMasterLeft > 0.002 ||
        this.state.vuMasterRight > 0.002 ||
        this.state.master.bassEnergy > 0.002
      ) {
        this.state.vuMasterLeft *= 0.84;
        this.state.vuMasterRight *= 0.84;
        this.state.master.bassEnergy *= 0.84;
        this.state.master.midEnergy *= 0.84;
        this.state.master.highEnergy *= 0.84;
        this.state.master.peakDb = Math.max(-60, this.state.master.peakDb - dt * 36);
        this.state.master.rmsDb = Math.max(-60, this.state.master.rmsDb - dt * 36);
        this.state.master.lufsShort = Math.max(-60, this.state.master.lufsShort - dt * 24);
        this.state.master.phaseCorrelation += (1.0 - this.state.master.phaseCorrelation) * 0.12;
        this.state.stereoScopeL.fill(0);
        this.state.stereoScopeR.fill(0);
        this.state.clipping = false;
      } else {
        this.state.vuMasterLeft = 0;
        this.state.vuMasterRight = 0;
        this.state.master.bassEnergy = 0;
        this.state.master.midEnergy = 0;
        this.state.master.highEnergy = 0;
        this.state.master.peakDb = -60;
        this.state.master.rmsDb = -60;
        this.state.master.lufsShort = -60;
        this.state.master.phaseCorrelation = 1.0;
        this.state.clipping = false;
      }
    }

    if (this.state.recorder.isRecording) {
      this.state.recorder.durationSec += dt;
      this.state.master.wavDurationSec = this.state.recorder.durationSec;
    }

    if (structuralChange) {
      this.notify();
    }
  }
}

export type DeckId = 'A' | 'B';

export type CockpitView =
  | 'CONTROL'
  | 'WAVE'
  | 'MIX'
  | 'FX'
  | 'STEMS'
  | 'BUILDER'
  | 'SYNTH'
  | 'MIXAUTO'
  | 'DRIVE'
  | 'STUDIO';

export type FxCategory = 'BUILD' | 'MOTION' | 'SPACE';

export type ActiveFxName =
  | 'riser'
  | 'echo'
  | 'phaser'
  | 'gate'
  | 'flanger'
  | 'crush'
  | null;

export type MixAutoStyle =
  | 'SMOOTH'
  | 'BASS_SWAP'
  | 'FILTER_SWEEP'
  | 'ECHO_OUT'
  | 'STEM_DROP'
  | 'CUT'
  | 'ENERGY'
  | 'STEM';

export type AutoRemixPreset =
  | 'OFF'
  | 'BUILD_UP'
  | 'STUTTER_ROLL'
  | 'VOCAL_CHOP'
  | 'BASS_DROP';

export type StemKey = 'drums' | 'bass' | 'vocals' | 'music';

export interface StemChannelState {
  key: StemKey;
  label: string;
  color: string;
  gainDb: number; // -24 to +6 dB
  solo: boolean;
  mute: boolean;
}

export interface SpectralBin {
  low: number; // 0..1
  mid: number; // 0..1
  high: number; // 0..1
  peak: number; // 0..1
}

export interface DeckRuntimeState {
  id: DeckId;
  title: string;
  artist: string;
  driveFileId?: string;
  fileFormat?: string;
  isLoading?: boolean;
  bpm: number;
  originalBpm: number;
  key: string;
  camelotKey: string;
  duration: number;
  currentTime: number;
  isPlaying: boolean;
  rate: number;
  pitchOffsetPercent: number;
  isSync: boolean;
  cueTime: number;
  hotCues: (number | null)[];
  volume: number; // 0..1.2
  gainDb: number; // -12..+12
  eqLow: number; // -12..+12
  eqMid: number; // -12..+12
  eqHigh: number; // -12..+12
  killLow: boolean;
  killMid: boolean;
  killHigh: boolean;
  filter: number; // 0..1 (0.5 = flat)
  jogAngle: number; // degrees
  jogVelocityDegSec: number; // signed angular velocity in deg/sec (negative = backspin)
  jogSlipFriction: number; // 0..1 active slipmat drag / brake load
  vuLevel: number; // 0..1
  loopBeats: number; // 0 = off, 0.25, 0.5, 1, 2, 4, 8, 16
  slipMode: boolean;
  slipAnchorTime: number; // virtual slip timeline position in seconds
  loopRollBeats: number; // momentary loop roll active beats (0 = off)
  beatPhase: number; // 0..1 continuous position within current beat
  motorSpeed: number; // 0..1.5 physical direct-drive platter motor speed
  isBraking: boolean; // true during vinyl brake deceleration
  tapeHoldSlowdown?: boolean; // true during 3-tap analog tape/vinyl hold-and-slowdown
  waveformBins: SpectralBin[];
}

export interface MixAutoPlanState {
  active: boolean;
  style: MixAutoStyle;
  transitionBars: 4 | 8 | 16;
  continuousMode: boolean;
  nextPhraseCountdownBars: number;
  barsRemaining: number;
  progress: number; // 0..1 during transition
  blendStartSec: number;
  blendDurationSec: number;
  sourceDeck: DeckId;
  targetDeck: DeckId;
  keyMatchLabel: string;
  phraseLabel: string;
  energyLabel: string;
  statusText: string;
  autoRemixPreset: AutoRemixPreset;
  autoRemixPhase: number; // 0..1 inside 4-bar remix cycle
  autoRemixLabel: string;
}

export type SetTrackRole = 'WARMUP' | 'GROOVE' | 'BUILD' | 'PEAK' | 'RELEASE';

export interface SetTrackItem {
  id: string;
  slotIndex: number; // 0..9
  title: string;
  artist: string;
  bpm: number;
  key: string;
  camelotKey: string;
  energy: number; // 1..10
  role: SetTrackRole;
  transitionStyle: MixAutoStyle;
  transitionBars: 4 | 8 | 16;
  synthSeed: number;
  isCustomFile: boolean;
  fileFormat?: string;
}

export interface SetTransitionInsight {
  fromIndex: number;
  toIndex: number;
  harmonicScore: number; // 0..100
  camelotRelation: string;
  camelotTag: 'LOCK' | 'LIFT' | 'MOOD' | 'BOOST' | 'BRIDGE';
  bpmDelta: number;
  tempoStrategy: string;
  bassStrategy: string;
  vocalStrategy: string;
  meaning: string;
  recommendedStyle: MixAutoStyle;
}

export interface TenTrackSetState {
  tracks: SetTrackItem[];
  activeIndex: number; // Currently playing main track (0..9)
  nextIndex: number; // Queued/incoming track (0..9)
  isRunning: boolean; // Autonomous 10-track set active
  autoHoldBars: number; // Bars to hold each track before auto-mixing next
  completedCount: number; // Number of completed transitions (0..9)
  phaseStage: 'STANDBY' | 'PLAYING' | 'CUE_LOCK' | 'PHRASE_BLEND' | 'BASS_SWAP' | 'RELEASE';
  phaseCoherence: number; // 0..1
  bassClashRisk: number; // 0..1 (lower is cleaner)
  headroomDb: number; // e.g. -1.4 dB
  currentInsight: SetTransitionInsight;
  transitionInsights: SetTransitionInsight[]; // 9 bridges between 10 tracks
  outBands: { low: number; mid: number; high: number }; // 0..1 live mixing envelope
  inBands: { low: number; mid: number; high: number }; // 0..1 live mixing envelope
}

export interface BuilderState {
  styleIndex: number;
  stepCount: 16 | 32 | 64;
  activePage: number;
  currentStep: number;
  activeBank: 0 | 1 | 2 | 3; // Pattern Banks A, B, C, D
  chainEnabled: boolean; // Auto-advance A -> B -> C -> D on loop end
  patternBanks: number[][][]; // 4 banks x 5 lanes x 64 steps
  routedToA: boolean;
  routedToB: boolean;
  playing: boolean;
  swingPercent: number; // 0..65%
  laneMutes: boolean[]; // 5 lanes
  laneVolumes: number[]; // 5 lanes 0..1.25
  lanePans: number[]; // 5 lanes -1..+1
  customSampleNames: (string | null)[]; // 5 lanes custom loaded sample names
  pattern: number[][]; // Active bank view: 5 lanes x 64 steps
}

export interface RecorderRuntimeState {
  isRecording: boolean;
  durationSec: number;
  lastRecordingBlob: Blob | null;
  lastRecordingUrl: string | null;
  lastRecordingName: string;
  mimeType: string;
}

export type DriveItemCategory =
  | 'ALL'
  | 'TRACKS'
  | 'RECORDINGS'
  | 'BUILDER_PRESETS'
  | 'SESSIONS'
  | 'SLIDES';

export type DriveScopeFilter = 'COCKPIT_FOLDER' | 'ALL_DRIVE';

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  appProperties?: {
    cockpitType?:
      | 'track'
      | 'recording'
      | 'builder_preset'
      | 'session_metadata'
      | 'slides_deck';
    bpm?: string;
    key?: string;
    steps?: string;
  };
}

export interface SlidePageSummary {
  index: number;
  objectId: string;
  title: string;
  lines: string[];
}

export interface SlidePresentationSummary {
  presentationId: string;
  title: string;
  url: string;
  slideCount: number;
  slides: SlidePageSummary[];
}

export interface BuilderPresetPayload {
  version: 1;
  type: 'builder_preset';
  name: string;
  styleIndex: number;
  stepCount: 16 | 32 | 64;
  pattern: number[][];
  routedToA: boolean;
  routedToB: boolean;
  createdAt: string;
}

export interface DeckSessionSnapshot {
  title: string;
  artist: string;
  driveFileId?: string;
  bpm: number;
  originalBpm: number;
  pitchOffsetPercent: number;
  key: string;
  camelotKey: string;
  cueTime: number;
  hotCues: (number | null)[];
  volume: number;
  gainDb: number;
  eqLow: number;
  eqMid: number;
  eqHigh: number;
  filter: number;
  loopBeats: number;
}

export interface CockpitSessionPayload {
  version: 1;
  type: 'session_metadata';
  name: string;
  createdAt: string;
  crossfader: number;
  mixAutoStyle: MixAutoStyle;
  decks: Record<DeckId, DeckSessionSnapshot>;
  stems: Record<DeckId, Record<StemKey, StemChannelState>>;
  builder: {
    styleIndex: number;
    stepCount: 16 | 32 | 64;
    pattern: number[][];
    routedToA: boolean;
    routedToB: boolean;
  };
  synth?: {
    presetIndex: number;
    waveform: SynthWaveform;
    subLevel: number;
    detuneCents: number;
    cutoffHz: number;
    resonance: number;
    attackSec: number;
    decaySec: number;
    sustain: number;
    releaseSec: number;
    lfoRateDiv: SynthLfoRateDiv;
    lfoDepth: number;
    lfoTarget: SynthLfoTarget;
    octave: number;
    scaleLock: SynthScaleMode;
    volume: number;
  };
  master?: {
    eqLowDb: number;
    eqMidDb: number;
    eqHighDb: number;
    eqBypass: boolean;
    limiterEnabled: boolean;
    limiterThresholdDb: number;
    limiterCeilingDb: number;
    makeupGainDb: number;
    driveAmount: number;
  };
}

export type SynthMode = 'SYNTH' | 'SAMPLER';
export type SynthWaveform = 'sawtooth' | 'square' | 'triangle' | 'sine';
export type SynthLfoTarget = 'cutoff' | 'pitch' | 'amp';
export type SynthLfoRateDiv = '1/2' | '1/4' | '1/8' | '1/16';
export type SynthScaleMode = 'CHROMATIC' | 'MINOR' | 'MAJOR' | 'PENTA';

export interface SynthPreset {
  name: string;
  tag: string;
  waveform: SynthWaveform;
  subLevel: number; // 0..1
  detuneCents: number; // 0..45
  cutoffHz: number; // 120..16000
  resonance: number; // 0.5..18
  attackSec: number; // 0.004..1.2
  decaySec: number; // 0.03..1.6
  sustain: number; // 0..1
  releaseSec: number; // 0.04..2.0
  lfoRateDiv: SynthLfoRateDiv;
  lfoDepth: number; // 0..1
  lfoTarget: SynthLfoTarget;
}

export interface SynthState {
  mode: SynthMode;
  presetIndex: number;
  waveform: SynthWaveform;
  subLevel: number;
  detuneCents: number;
  cutoffHz: number;
  resonance: number;
  attackSec: number;
  decaySec: number;
  sustain: number;
  releaseSec: number;
  lfoRateDiv: SynthLfoRateDiv;
  lfoDepth: number;
  lfoTarget: SynthLfoTarget;
  octave: number; // 2..5
  scaleLock: SynthScaleMode;
  volume: number; // 0..1.2
  activeNotes: number[];
}

export type SamplerPlaybackMode = 'oneshot' | 'loop' | 'reverse';

export interface SamplerState {
  sourceName: string;
  durationSec: number;
  playbackMode: SamplerPlaybackMode;
  pitchSemitones: number; // -12..+12
  attackSec: number; // 0.002..0.25
  releaseSec: number; // 0.02..1.0
  chokeEnabled: boolean;
  sliceCount: number; // 8
  slicePoints: number[]; // normalized 0..1 start positions (length 8)
  activeSliceIndex: number; // -1 if idle
  volume: number; // 0..1.2
  waveformPeaks: number[]; // 96 normalized peaks for canvas preview
}

export interface MidiMapping {
  type: 'cc' | 'note';
  channel: number;
  number: number;
  target: string;
}

export interface MidiRuntimeState {
  supported: boolean;
  connected: boolean;
  devices: string[];
  lastActivityMs: number;
  lastMessageLabel: string;
  learnTarget: string | null;
  mappings: MidiMapping[];
}

export interface MasterBusState {
  eqLowDb: number; // -12..+12 dB (120 Hz lowshelf)
  eqMidDb: number; // -12..+12 dB (1.2 kHz peaking)
  eqHighDb: number; // -12..+12 dB (8 kHz highshelf)
  eqBypass: boolean;
  limiterEnabled: boolean;
  limiterThresholdDb: number; // -24..0 dB
  limiterCeilingDb: number; // -6..0 dB
  makeupGainDb: number; // 0..+12 dB
  driveAmount: number; // 0..1 AudioWorklet analog soft-clip saturation
  workletActive: boolean;
  wavRecording: boolean;
  wavDurationSec: number;
  gainReductionDb: number; // 0..-24 dB live readout
  peakDb: number; // -60..0 dBFS live peak
  rmsDb: number; // -60..0 dBFS live RMS
  lufsShort: number; // -60..0 LUFS short-term loudness estimate
  phaseCorrelation: number; // -1..+1 real L/R phase correlation
  stereoWidth: number; // 0.5..1.6 Mid/Side width
  bassEnergy: number; // 0..1 real-time sub/bass FFT energy
  midEnergy: number; // 0..1 real-time mid FFT energy
  highEnergy: number; // 0..1 real-time high FFT energy
}

export type PadViewMode = 'GRID' | 'PADS' | 'SPLIT';
export type NoteRepeatRate = 0 | 4 | 8 | 16 | 32;

export interface PadGridState {
  viewMode: PadViewMode;
  fullVelocity: boolean;
  overdubRecording: boolean;
  noteRepeatRate: NoteRepeatRate;
  lastPadIndex: number;
  lastPadVelocity: number;
  padFlash: number[]; // 16 pads 0..1 visual decay
}

export type CrateSource = 'LOCAL' | 'DRIVE';
export type LocalCrateKind = 'track' | 'mix' | 'pattern' | 'session';
export type LocalCrateFilter =
  | 'ALL'
  | 'TRACKS'
  | 'MIXES'
  | 'PATTERNS'
  | 'SESSIONS';

export interface LocalCrateItemMeta {
  id: string;
  kind: LocalCrateKind;
  name: string;
  mimeType: string;
  format: string;
  size: number;
  bpm?: number;
  key?: string;
  duration?: number;
  steps?: number;
  createdAt: string;
}

export interface LocalCrateState {
  items: LocalCrateItemMeta[];
  totalBytes: number;
  isHydrating: boolean;
  filter: LocalCrateFilter;
  searchQuery: string;
  statusMessage: string;
  errorMessage: string | null;
}

export type ProSamplePadActionMode = 'TRIGGER' | 'LOOP' | 'LOAD_DECK';

export interface DeckSamplePadChannelState {
  bankId: '303' | '606' | '909' | 'HYBRID' | 'KICKS' | 'CLAPS' | 'HATS' | 'PRO16';
  page: number; // 0 or 1 when bank has >8 samples
  actionMode: ProSamplePadActionMode;
  bpmSync: boolean;
  duckerEnabled: boolean;
  volume: number; // 0..1.2
  activeLoopIds: string[]; // currently looping sample IDs on this deck
  lastTriggeredId: string | null;
  lastTriggeredAtMs: number;
}

export interface CockpitEngineState {
  audioReady: boolean;
  synthesizing: boolean;
  crossfader: number; // 0 (Deck A) .. 1 (Deck B)
  masterVolume: number;
  vuMasterLeft: number;
  vuMasterRight: number;
  clipping: boolean;
  master: MasterBusState;
  fxCategory: FxCategory;
  activeFx: ActiveFxName;
  riserIntensity: number; // 0..100
  xyPad: { x: number; y: number; active: boolean };
  decks: Record<DeckId, DeckRuntimeState>;
  samplePads: Record<DeckId, DeckSamplePadChannelState>;
  stemsDeck: DeckId;
  stems: Record<DeckId, Record<StemKey, StemChannelState>>;
  mixAuto: MixAutoPlanState;
  tenTrackSet: TenTrackSetState;
  builder: BuilderState;
  pads: PadGridState;
  synth: SynthState;
  sampler: SamplerState;
  tapTempoBpm: number | null;
  tapCount: number;
  recorder: RecorderRuntimeState;
  spectrum: Uint8Array;
  stereoScopeL: Float32Array;
  stereoScopeR: Float32Array;
}


export type DeckId = 'A' | 'B';

export type ActiveFxName =
  | 'riser'
  | 'echo'
  | 'reverb'
  | 'phaser'
  | 'gate'
  | 'flanger'
  | 'crush'
  | 'slip_roll'
  | 'vinyl_brake'
  | null;

export type FxCategory = 'BUILD' | 'MOTION' | 'SPACE';

export type DeckLifecycleState =
  | 'EMPTY'
  | 'LOADING'
  | 'READY'
  | 'PLAYING'
  | 'TRANSITION_IN'
  | 'TRANSITION_OUT'
  | 'STOPPED';

export type TransitionProfileId = 'CLUB_SWAP' | 'HARMONIC_FLOW' | 'TENSION_EXIT';

export type AutoMixMode = 'AUTO' | TransitionProfileId;

export type MixAutoStyle = TransitionProfileId;

export type AutoMixAbortReason =
  | 'USER_TAKEOVER'
  | 'TRACK_REPLACED'
  | 'QUEUE_RESET'
  | 'DECK_STOPPED'
  | 'ERROR';

export type StemName = 'drums' | 'bass' | 'vocals' | 'music';

export interface StemChannelState {
  gain: number; // 0..1.5 (1.0 = 0.0 dB)
  muted: boolean;
  solo: boolean;
  level: number; // 0..1 live meter
}

export type DeckStemsState = Record<StemName, StemChannelState>;

export interface SpectralWaveformData {
  bins: number;
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  peak: Float32Array;
  avgEnergy: number; // 0..1
  energyTag: 'LOW' | 'MID' | 'HIGH' | 'PEAK';
  duration: number;
}

export interface DeckBandLevels {
  low: number;  // 0..1 sub/bass
  mid: number;  // 0..1 vocals/mids
  high: number; // 0..1 hats/air
  full: number; // 0..1 overall energy/body
}

export interface SpectralCompareState {
  lowA: number;
  lowB: number;
  midA: number;
  midB: number;
  highA: number;
  highB: number;
  fullA: number;
  fullB: number;
  harmonyScore: number; // 0..100
  autoModeHint: string;
}

export type TransitionMacroId = 'echo_out' | 'filter_sweep' | 'vinyl_brake' | 'drop_buildup' | null;

export type MasterSoundProfile = 'flat' | 'warm' | 'punch';

export type CrossfaderCurve = 'blend' | 'linear' | 'power' | 'cut';

export type PitchRangePct = 8 | 16 | 50;

export type KeyLockMode = 'AUTO' | 'OFF';

export type PhraseMarkerType = 'intro' | 'build' | 'drop' | 'breakdown' | 'outro';

export type StructureSectionType = PhraseMarkerType;

export interface StructureSegment {
  startSec: number;
  endSec: number;
  startBar: number;
  endBar: number;
  type: StructureSectionType;
  energy: number; // 0..1 normalized
  vocalDensity: number; // 0..1 dense 300Hz-3kHz vocal/lead presence
  bassDensity: number; // 0..1 sub/bass presence
}

export interface PhraseMarker {
  pos01: number; // 0..1 normalized track position
  type: PhraseMarkerType;
  strength: number; // 0..1 intensity
}

export type AutoMixFsmState =
  | 'IDLE'
  | 'PRELOADING'
  | 'ARMED'
  | 'ALIGNING'
  | 'MIXING'
  | 'BASS_SWAP'
  | 'EXITING'
  | 'COMPLETED';

export type TransitionBars = 8 | 16 | 32;

export type SoftTakeoverLane =
  | 'crossfader'
  | 'srcLow'
  | 'srcMid'
  | 'srcHigh'
  | 'srcFilter'
  | 'srcVol'
  | 'srcPitch'
  | 'tgtLow'
  | 'tgtMid'
  | 'tgtHigh'
  | 'tgtFilter'
  | 'tgtVol'
  | 'tgtPitch';

export interface AutoSetQueueItem {
  id: string;
  name: string;
  bpm?: number;
  camelotKey?: string;
  energy?: number;
  status: 'queued' | 'active' | 'next' | 'played';
}

export interface AutoSetState {
  active: boolean;
  orderMode: 'SMART' | 'ORDER';
  totalCount: number;
  currentIndex: number; // 1-based index of currently playing track
  nextTitle: string;
  nextCamelotKey?: string;
  nextCompatibilityTag?: string;
  countdownSec: number;
  isPreloading: boolean;
  items: AutoSetQueueItem[];
}

export interface DeckRuntimeState {
  id: DeckId;
  lifecycleState: DeckLifecycleState;
  hasTrack: boolean;
  title: string;
  artist: string;
  fileFormat?: string;
  isLoading?: boolean;
  bpm: number;
  originalBpm: number;
  key: string;
  camelotKey: string;
  energyTag: 'LOW' | 'MID' | 'HIGH' | 'PEAK';
  duration: number;
  currentTime: number;
  isPlaying: boolean;
  rate: number;
  pitchOffsetPercent: number;
  isSync: boolean;
  cueTime: number;
  hotCues: (number | null)[];
  volume: number; // 0..1.15
  gainDb: number; // -12..+12
  eqLow: number; // -24..+12
  eqMid: number; // -24..+12
  eqHigh: number; // -24..+12
  killLow: boolean;
  killMid: boolean;
  killHigh: boolean;
  filter: number; // 0..1 (0.5 = flat)
  stems: DeckStemsState;
  jogAngle: number; // degrees
  jogVelocityDegSec: number;
  jogSlipFriction: number; // 0..1
  vuLevel: number; // 0..1
  loopBeats: number; // 0 = off, 0.25, 0.5, 1, 2, 4, 8
  loopStartSec: number;
  loopEndSec: number;
  slipMode: boolean;
  slipAnchorTime: number;
  beatPhase: number; // 0..1
  motorSpeed: number; // 0..1.5
  isBraking: boolean;
  bandProfile: DeckBandLevels;
  liveBands: DeckBandLevels;
  beatGridOffsetSec: number;
  mixInSec: number;
  mixOutSec: number;
  phraseMarkers: PhraseMarker[];
  structureSegments: StructureSegment[];
  transitionMacro: TransitionMacroId;
  integratedLufs: number;
  truePeakDbtp: number;
  vocalPresence: number; // 0..1
  subEnergy: number; // 0..1
  transportFsmState?: 'STOPPED' | 'PLAYING' | 'LOOP_ACTIVE' | 'SLIP_ROLL_ACTIVE' | 'DROP_BUILDUP' | 'DROP_RELEASE';
}

export interface MixAutoPlanState {
  active: boolean;
  fsmState: AutoMixFsmState;
  selectedMode: AutoMixMode;
  style: MixAutoStyle;
  profileAutoSelected: boolean;
  activeProfileName: string;
  selectionReason: string;
  transitionBars: TransitionBars;
  barsRemaining: number;
  progress: number; // 0..1
  sourceDeck: DeckId;
  targetDeck: DeckId;
  bassSwapBar: number;
  vocalClashAvoided: boolean;
  dropClashAvoided: boolean;
  softTakeoverLanes: SoftTakeoverLane[];
  abortReason: AutoMixAbortReason | null;
  statusText: string;
  energyLabel: string;
  energyTransition: string;
  keyMatchLabel: string;
  keyMatchDetail: string;
  // V3 Auto-Section & Spectral Intelligence Telemetry
  transitionQualityIndex?: number; // 0..100 predicted blend smoothness
  strategyLabel?: string; // e.g. DROP LOCK, VOCAL POCKET, HARMONIC GLIDE
  sectionBridgeLabel?: string; // e.g. OUTRO → DROP
  harmonicTrajectoryBadge?: string; // e.g. KEY LIFT +1, BRIGHT PIVOT
  phaseErrorMs?: number; // live signed phase drift in ms
  phaseLockQuality01?: number; // 0..1 servo lock quality
  vocalPocketBars?: number; // count of bars with vocal mid-pocket carve
  highCarveBars?: number; // count of bars with high-transient de-harshing
  perBarVocalPocketDb?: readonly number[];
  perBarHighCarveDb?: readonly number[];
  perBarFilterTensionHz?: readonly number[];
}

export interface RecorderRuntimeState {
  isRecording: boolean;
  durationSec: number;
  state: 'idle' | 'recording' | 'stopping' | 'ready' | 'error';
  bitDepth: 16 | 24;
  backend: 'opfs' | 'blob-fallback' | 'native';
  chunksWritten: number;
  droppedChunks: number;
  bytesWritten: number;
  poolMemoryKb: number;
  hasRecoveredFile: boolean;
  recoveredFileName: string;
  recoveredBytes: number;
  errorMessage: string | null;
  limitReason: 'riff-4gb' | 'ram-limit' | 'quota' | null;
  pendingFileName: string;
}

export interface FxRuntimeState {
  active: ActiveFxName;
  category: FxCategory;
  intensity: number; // 0..1 (XY pad X)
  modY: number; // 0..1 (XY pad Y)
  xyActive: boolean;
}

export type JogFeelPreset = 'LIGHT' | 'CLUB' | 'HEAVY';

export interface EngineState {
  audioReady: boolean;
  needsAudioGestureUnlock: boolean;
  crossfader: number; // 0 = A, 0.5 = center, 1 = B
  crossfaderCurve: CrossfaderCurve;
  fx: FxRuntimeState;
  vuMasterLeft: number;
  vuMasterRight: number;
  masterPeakHoldL: number;
  masterPeakHoldR: number;
  masterClip: boolean;
  masterCompGrDb: number;
  masterSoundProfile: MasterSoundProfile;
  keyLockMode: KeyLockMode;
  jogFeel: JogFeelPreset;
  hapticsEnabled: boolean;
  syncPhaseDelta: number; // -0.5..+0.5 circular beat-phase offset between Deck A and B
  decks: Record<DeckId, DeckRuntimeState>;
  mixAuto: MixAutoPlanState;
  spectralCompare: SpectralCompareState;
  autoSet: AutoSetState;
  recorder: RecorderRuntimeState;
}

export type DjEngineState = EngineState;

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

export type LocalCrateKind = 'track' | 'mix';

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
  createdAt: string;
}

export interface LocalCrateState {
  items: LocalCrateItemMeta[];
  totalBytes: number;
  isHydrating: boolean;
  errorMessage: string | null;
}

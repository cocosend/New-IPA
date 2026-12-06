export type DeckId = 'A' | 'B';

export type CockpitView =
  | 'CONTROL'
  | 'WAVE'
  | 'MIX'
  | 'FX'
  | 'STEMS'
  | 'BUILDER'
  | 'MIXAUTO'
  | 'DRIVE';

export type FxCategory = 'BUILD' | 'MOTION' | 'SPACE';

export type ActiveFxName = 'riser' | 'echo' | 'phaser' | 'gate' | null;

export type MixAutoStyle = 'SMOOTH' | 'ENERGY' | 'CUT' | 'STEM';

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
  vuLevel: number; // 0..1
  loopBeats: number; // 0 = off, 0.25, 0.5, 1, 2, 4, 8, 16
  waveformBins: SpectralBin[];
}

export interface MixAutoPlanState {
  active: boolean;
  style: MixAutoStyle;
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
}

export interface BuilderState {
  styleIndex: number;
  stepCount: 16 | 32 | 64;
  activePage: number;
  currentStep: number;
  routedToA: boolean;
  routedToB: boolean;
  playing: boolean;
  swingPercent: number; // 0..65%
  laneMutes: boolean[]; // 5 lanes
  customSampleNames: (string | null)[]; // 5 lanes custom loaded sample names
  pattern: number[][]; // 5 lanes (KICK, CLAP, HAT, PERC, BASS) x 64 steps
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
  | 'SESSIONS';

export type DriveScopeFilter = 'COCKPIT_FOLDER' | 'ALL_DRIVE';

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  appProperties?: {
    cockpitType?: 'track' | 'recording' | 'builder_preset' | 'session_metadata';
    bpm?: string;
    key?: string;
    steps?: string;
  };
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
}

export interface CockpitEngineState {
  audioReady: boolean;
  synthesizing: boolean;
  crossfader: number; // 0 (Deck A) .. 1 (Deck B)
  masterVolume: number;
  vuMasterLeft: number;
  vuMasterRight: number;
  clipping: boolean;
  fxCategory: FxCategory;
  activeFx: ActiveFxName;
  riserIntensity: number; // 0..100
  xyPad: { x: number; y: number; active: boolean };
  decks: Record<DeckId, DeckRuntimeState>;
  stemsDeck: DeckId;
  stems: Record<DeckId, Record<StemKey, StemChannelState>>;
  mixAuto: MixAutoPlanState;
  builder: BuilderState;
  recorder: RecorderRuntimeState;
  spectrum: Uint8Array;
}

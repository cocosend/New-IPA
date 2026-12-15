export type DeckId = 'A' | 'B';

export type ActiveFxName =
  | 'riser'
  | 'echo'
  | 'phaser'
  | 'gate'
  | 'flanger'
  | 'crush'
  | null;

export type MixAutoStyle =
  | 'BASS_SWAP'
  | 'SMOOTH'
  | 'FILTER_SWEEP'
  | 'ECHO_OUT'
  | 'ENERGY';

export interface SpectralBin {
  low: number;
  mid: number;
  high: number;
  peak: number;
}

export interface DeckRuntimeState {
  id: DeckId;
  title: string;
  artist: string;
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
  volume: number; // 0..1.15
  gainDb: number; // -12..+12
  eqLow: number; // -12..+12
  eqMid: number; // -12..+12
  eqHigh: number; // -12..+12
  killLow: boolean;
  killMid: boolean;
  killHigh: boolean;
  filter: number; // 0..1 (0.5 = flat)
  jogAngle: number; // degrees
  jogVelocityDegSec: number;
  jogSlipFriction: number; // 0..1
  vuLevel: number; // 0..1
  loopBeats: number; // 0 = off, 0.25, 0.5, 1, 2, 4, 8
  slipMode: boolean;
  slipAnchorTime: number;
  beatPhase: number; // 0..1
  motorSpeed: number; // 0..1.5
  isBraking: boolean;
}

export interface MixAutoPlanState {
  active: boolean;
  style: MixAutoStyle;
  transitionBars: 4 | 8 | 16;
  continuousMode: boolean;
  nextPhraseCountdownBars: number;
  barsRemaining: number;
  progress: number; // 0..1
  sourceDeck: DeckId;
  targetDeck: DeckId;
  keyMatchLabel: string;
  energyLabel: string;
  statusText: string;
}

export interface SetTrackItem {
  id: string;
  slotIndex: number;
  title: string;
  artist: string;
  bpm: number;
  key: string;
  camelotKey: string;
  energy: number;
  transitionStyle: MixAutoStyle;
  transitionBars: 4 | 8 | 16;
  synthSeed: number;
}

export interface TenTrackSetState {
  tracks: SetTrackItem[];
  activeIndex: number;
  nextIndex: number;
  isRunning: boolean;
  autoHoldBars: number;
}

export interface RecorderRuntimeState {
  isRecording: boolean;
  durationSec: number;
}

export interface DjEngineState {
  audioReady: boolean;
  crossfader: number; // 0 = A, 0.5 = center, 1 = B
  activeFx: ActiveFxName;
  vuMasterLeft: number;
  vuMasterRight: number;
  decks: Record<DeckId, DeckRuntimeState>;
  mixAuto: MixAutoPlanState;
  tenTrackSet: TenTrackSetState;
  recorder: RecorderRuntimeState;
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

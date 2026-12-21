/**
 * ARTSS DJ CREATOR — Strict Audio & DSP Contracts (Step 1 of 15)
 *
 * Pure zero-dependency TypeScript contracts.
 * 0 `any`, 0 DOM imports, 0 circular dependencies.
 */

export type DeckId = 'A' | 'B';

export type AudioEngineState =
  | 'idle'
  | 'suspended'
  | 'running'
  | 'interrupted'
  | 'closed'
  | 'error';

export type EqMode = 'isolator' | 'eq';

export type EqBand = 'low' | 'mid' | 'high';

export type CrossfaderCurve = 'equal_power' | 'scratch_cut';

/** Musical quantization grid in beats (0 = free / unquantized). */
export type QuantizeDivision = 0 | 0.25 | 0.5 | 1 | 4;

export interface DeckCapabilities {
  readonly preservesPitch: boolean;
  readonly supportsAudioWorklet: boolean;
  readonly supportsCancelAndHold: boolean;
  readonly maxSampleRate: number;
}

export interface DeckTransportState {
  readonly deckId: DeckId;
  readonly trackId: string | null;
  readonly isLoaded: boolean;
  readonly isPlaying: boolean;
  readonly currentTimeSec: number;
  readonly durationSec: number;
  readonly bpm: number;
  readonly effectiveBpm: number;
  readonly beatPhase: number;
  readonly playbackRate: number;
  readonly pitchPercent: number;
  readonly eqMode: EqMode;
  readonly eqGainsDb: Readonly<Record<EqBand, number>>;
  readonly eqKills: Readonly<Record<EqBand, boolean>>;
  readonly channelGain: number;
  readonly trimGainLinear: number;
  readonly quantize: QuantizeDivision;
  readonly loopActive: boolean;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly slipActive: boolean;
  readonly hotCues: readonly (number | null)[];
  readonly capabilities: DeckCapabilities;
}

export type AudioMemoryPressureLevel =
  | 'nominal'
  | 'conservative_50'
  | 'strict_65'
  | 'critical_85';

export interface AudioMemorySnapshot {
  readonly activeAudioContextCount: number;
  readonly deckABytes: number;
  readonly deckBBytes: number;
  readonly decodedDeckBufferBytes: number;
  readonly pinnedPoolBytes: number;
  readonly pinnedPoolLimitBytes: number;
  readonly workerTransientBytes: number;
  readonly totalBytes: number;
  readonly budgetBytes: number;
  readonly usageRatio: number;
  readonly decodeLockHeld: boolean;
  readonly pressureLevel: AudioMemoryPressureLevel;
}

export interface AudioGraphAudit {
  readonly sharedAudioContextCount: number;
  readonly nodesPerDeckIsolator: number;
  readonly persistentNodeCount: number;
  readonly activeSourceNodeCount: number;
  readonly ephemeralNodeCount: number;
  readonly totalActiveNodeCount: number;
  readonly delayNodeCount: number;
  readonly compressorNodeCount: number;
  readonly stemsNodeCount: number;
  readonly hasLiveMasterDynamicsCompressor: boolean;
  readonly usesValidButterworthQDb: boolean;
  readonly lowBandAllPassPhaseAligned: boolean;
  readonly masterSoftClipKnee: number;
  readonly masterSoftClipCeiling: number;
  readonly masterOversample: 'none' | '2x' | '4x';
  readonly worstKillClickDbfs: number;
  readonly memorySnapshot: AudioMemorySnapshot;
}

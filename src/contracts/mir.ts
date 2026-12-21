/**
 * ARTSS DJ CREATOR — Strict Client-Side MIR & Auto-Phrase Contracts (Step 1 of 15)
 *
 * Pure zero-dependency TypeScript contracts.
 * 0 `any`, 0 DOM imports, 0 circular dependencies.
 */

import type { DeckId } from './audio';

export type PhraseArchetype = 'vocal' | 'hook' | 'riser' | 'groove';

export type PhraseArchetypeLabel = 'ВОКАЛ' | 'ХУК' | 'РАЗГОН' | 'ГРУВ';

export const PHRASE_ARCHETYPE_LABELS: Readonly<Record<PhraseArchetype, PhraseArchetypeLabel>> = {
  vocal: 'ВОКАЛ',
  hook: 'ХУК',
  riser: 'РАЗГОН',
  groove: 'ГРУВ',
};

export type PhraseTriggerMode = 'gate' | 'latch';

export type PhraseSlotState = 'empty' | 'analyzing' | 'ready' | 'queued' | 'playing';

export interface PhraseCandidate {
  readonly id: string;
  readonly archetype: PhraseArchetype;
  readonly label: PhraseArchetypeLabel;
  readonly startSec: number;
  readonly endSec: number;
  readonly startBar: number;
  readonly endBar: number;
  readonly bars: number;
  readonly score: number;
  readonly vocalModulation4Hz: number;
  readonly noveltyPeak: number;
  readonly chromaRepeatScore: number;
}

export type PhraseSlotIndex = 0 | 1 | 2 | 3;

export interface PhraseSlot {
  readonly slotIndex: PhraseSlotIndex;
  readonly archetype: PhraseArchetype;
  readonly label: PhraseArchetypeLabel;
  readonly startSec: number;
  readonly endSec: number;
  readonly startBar: number;
  readonly endBar: number;
  readonly bars: number;
  readonly score: number;
  readonly isPinned: boolean;
  readonly pinnedId: string | null;
  readonly pinnedBytes: number;
  readonly triggerMode: PhraseTriggerMode;
  readonly state: PhraseSlotState;
  readonly alternatives: readonly PhraseCandidate[];
  readonly activeAlternativeIndex?: number;
  readonly loop?: boolean;
  readonly queuedTargetCtxTime?: number | null;
  readonly playingStartedCtxTime?: number | null;
  readonly playingDurationSec?: number;
  readonly sourceTrackId?: string | null;
  readonly sourceBpm?: number;
  readonly sourceDurationSec?: number;
  readonly sourceBeatOffsetSec?: number;
}

export const MIR_ANALYSIS_SCHEMA_VERSION = 1;

export interface WaveformMipmap3Band {
  readonly columns: number;
  readonly durationSec: number;
  /** Interleaved [low, mid, high] Uint8 amplitudes (0..255), length = columns * 3 (3.6–7.2 KiB). */
  readonly bands: Uint8Array<ArrayBuffer>;
}

export interface TrackAnalysisResult {
  readonly trackId: string;
  readonly signature?: string;
  readonly schemaVersion: number;
  readonly durationSec: number;
  readonly sampleRate: number;
  readonly bpm: number;
  readonly bpmConfidence: number;
  readonly beatOffsetSec: number;
  readonly firstDownbeatSec: number;
  readonly barDurationSec: number;
  readonly numBars: number;
  readonly camelotKey: string;
  readonly keyConfidence: number;
  readonly integratedLufs: number;
  readonly autoGainDb: number;
  readonly truePeakDbfs: number;
  readonly phraseSlots: readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot];
  readonly waveform: WaveformMipmap3Band;
  readonly analysisTimeMs: number;
  readonly ssmBytes: number;
}

export interface MirWorkerAnalyzeRequest {
  readonly type: 'mir-analyze';
  readonly jobId: number;
  readonly trackId: string;
  readonly deckId: DeckId | null;
  readonly sampleRate: number;
  readonly durationSec: number;
  /** Downsampled 11,025 Hz Mid channel PCM (Transferable). */
  readonly mid: Float32Array<ArrayBuffer>;
  /** Optional downsampled 11,025 Hz Side channel PCM (Transferable). */
  readonly side: Float32Array<ArrayBuffer> | null;
  readonly knownBpm?: number;
  readonly knownBeatOffsetSec?: number;
}

export interface MirWorkerCancelRequest {
  readonly type: 'mir-cancel';
  readonly jobId: number;
}

export type MirWorkerRequest = MirWorkerAnalyzeRequest | MirWorkerCancelRequest;

export interface MirWorkerSuccessResponse {
  readonly ok: true;
  readonly type: 'mir-result';
  readonly jobId: number;
  readonly result: TrackAnalysisResult;
}

export interface MirWorkerErrorResponse {
  readonly ok: false;
  readonly type: 'mir-error';
  readonly jobId: number;
  readonly error: string;
}

export type MirWorkerResponse = MirWorkerSuccessResponse | MirWorkerErrorResponse;

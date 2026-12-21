/**
 * ARTSS DJ CREATOR — Layer 2 Dedicated Client MIR Phrase Web Worker (Step 8 of 15)
 *
 * Off-main-thread Web Worker running `MirPhraseCore.analyzeMirPhrases()`:
 * - Receives downsampled 11,025 Hz Mid/Side Float32Array buffers as Transferables.
 * - Immediately releases local Mid/Side references after analysis completes or fails.
 * - Transfers compact 3-band Uint8Array waveform mipmap (`waveform.bands.buffer`) back zero-copy.
 * - Wraps any unexpected error in `{ ok: false, type: 'mir-error', jobId, error }` without crashing.
 */

import type { MirWorkerRequest, MirWorkerResponse } from '../contracts';
import { analyzeMirPhrases } from './MirPhraseCore';

interface MirWorkerPostScope {
  postMessage(message: MirWorkerResponse, transfer?: Transferable[]): void;
}

const cancelledJobs = new Set<number>();
const MAX_CANCELLED_HISTORY = 128;

function markCancelled(jobId: number): void {
  cancelledJobs.add(jobId);
  if (cancelledJobs.size > MAX_CANCELLED_HISTORY) {
    const oldest = cancelledJobs.values().next().value;
    if (oldest !== undefined) {
      cancelledJobs.delete(oldest);
    }
  }
}

const workerScope = self as unknown as MirWorkerPostScope;

self.onmessage = (event: MessageEvent<MirWorkerRequest>): void => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'mir-cancel') {
    markCancelled(msg.jobId);
    return;
  }

  if (msg.type !== 'mir-analyze') return;

  const jobId = msg.jobId;
  let mid: Float32Array<ArrayBuffer> | null = msg.mid;
  let side: Float32Array<ArrayBuffer> | null = msg.side;

  if (cancelledJobs.has(jobId)) {
    cancelledJobs.delete(jobId);
    mid = null;
    side = null;
    workerScope.postMessage({
      ok: false,
      type: 'mir-error',
      jobId,
      error: 'MIR analysis job cancelled',
    });
    return;
  }

  try {
    const result = analyzeMirPhrases({
      trackId: msg.trackId,
      mid,
      side,
      sampleRate: msg.sampleRate,
      durationSec: msg.durationSec,
      knownBpm: msg.knownBpm,
      knownBeatOffsetSec: msg.knownBeatOffsetSec,
    });

    // Release transferred PCM buffers immediately so Worker heap drops back to baseline
    mid = null;
    side = null;

    const response: MirWorkerResponse = {
      ok: true,
      type: 'mir-result',
      jobId,
      result,
    };
    workerScope.postMessage(response, [result.waveform.bands.buffer]);
  } catch (err) {
    mid = null;
    side = null;
    const message = err instanceof Error ? err.message : 'MIR phrase analysis failed';
    workerScope.postMessage({
      ok: false,
      type: 'mir-error',
      jobId,
      error: message,
    });
  }
};

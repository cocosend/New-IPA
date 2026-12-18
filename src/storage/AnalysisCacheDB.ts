/**
 * ARTSS DJ CREATOR — Persistent IndexedDB Track Analysis Cache (Schema v3)
 *
 * Keyed by fast deterministic content signature (size + lastModified +
 * FNV-1a 64-bit-equivalent hash of head/tail 16KB chunks).
 * Persists full Stage-2 Deep DSP Analysis (BPM, Beatgrid/Downbeat, Camelot Key,
 * LUFS/RMS Auto-Gain, Bar Energy/Bass/Vocal curves, Structure Map, Spectral Waveform).
 */

import type { DeckBandLevels, PhraseMarker, StructureSegment } from '../types';
import {
  ANALYSIS_SCHEMA_VERSION,
  type EnergyTag,
  type UnifiedTrackAnalysis,
} from '../audio/dsp/trackAnalysisCore';

const DB_NAME = 'artss_dj_analysis_cache_v1';
const DB_VERSION = 1;
const STORE_ANALYSIS = 'analysis';
const MAX_STORED_RECORDS = 400;

interface StoredAnalysisRecord {
  signature: string;
  version: number;
  updatedAt: number;
  bpm: number;
  bpmConfidence: number;
  barDurationSec: number;
  firstDownbeatSec: number;
  fadeOutStartSec: number;
  durationSec: number;
  musicalKey: string;
  camelotKey: string;
  keyConfidence: number;
  integratedLufs: number;
  rmsDbfs: number;
  truePeakDbtp: number;
  autoGainDb: number;
  vocalPresence: number;
  subEnergy: number;
  energyTag: EnergyTag;
  bandProfile: DeckBandLevels;
  phraseMarkers: PhraseMarker[];
  structureSegments: StructureSegment[];
  barEnergy: ArrayBuffer;
  barBass: ArrayBuffer;
  barVocal: ArrayBuffer;
  spectralBins: number;
  spectralAvgEnergy: number;
  spectralLow: ArrayBuffer;
  spectralMid: ArrayBuffer;
  spectralHigh: ArrayBuffer;
  spectralPeak: ArrayBuffer;
}

function fnv1a32(bytes: Uint8Array, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Computes a fast, collision-resistant file signature by hashing only the first
 * and last 16 KB slices of the File (reads <= 32 KB even for a 60 MB WAV).
 */
export async function computeFileSignature(file: File): Promise<string> {
  const sliceSize = 16384;
  const headSlice = file.slice(0, Math.min(sliceSize, file.size));
  const tailStart = Math.max(0, file.size - sliceSize);
  const tailSlice = file.slice(tailStart, file.size);

  const [headBuf, tailBuf] = await Promise.all([
    headSlice.arrayBuffer(),
    tailSlice.arrayBuffer(),
  ]);

  const h1 = fnv1a32(new Uint8Array(headBuf), 0x811c9dc5);
  const h2 = fnv1a32(new Uint8Array(tailBuf), h1 ^ (file.size >>> 0));
  return `${file.size}_${file.lastModified}_${h1.toString(16)}_${h2.toString(16)}`;
}

function copyToBuffer(arr: Float32Array): ArrayBuffer {
  const out = new ArrayBuffer(arr.byteLength);
  new Float32Array(out).set(arr);
  return out;
}

function serializeRecord(
  signature: string,
  analysis: UnifiedTrackAnalysis
): StoredAnalysisRecord {
  return {
    signature,
    version: analysis.version,
    updatedAt: Date.now(),
    bpm: analysis.bpm,
    bpmConfidence: analysis.bpmConfidence,
    barDurationSec: analysis.barDurationSec,
    firstDownbeatSec: analysis.firstDownbeatSec,
    fadeOutStartSec: analysis.fadeOutStartSec,
    durationSec: analysis.durationSec,
    musicalKey: analysis.musicalKey,
    camelotKey: analysis.camelotKey,
    keyConfidence: analysis.keyConfidence,
    integratedLufs: analysis.integratedLufs,
    rmsDbfs: analysis.rmsDbfs,
    truePeakDbtp: analysis.truePeakDbtp,
    autoGainDb: analysis.autoGainDb,
    vocalPresence: analysis.vocalPresence,
    subEnergy: analysis.subEnergy,
    energyTag: analysis.energyTag,
    bandProfile: analysis.bandProfile,
    phraseMarkers: analysis.phraseMarkers,
    structureSegments: analysis.structureSegments,
    barEnergy: copyToBuffer(analysis.barEnergy),
    barBass: copyToBuffer(analysis.barBass),
    barVocal: copyToBuffer(analysis.barVocal),
    spectralBins: analysis.spectral.bins,
    spectralAvgEnergy: analysis.spectral.avgEnergy,
    spectralLow: copyToBuffer(analysis.spectral.low),
    spectralMid: copyToBuffer(analysis.spectral.mid),
    spectralHigh: copyToBuffer(analysis.spectral.high),
    spectralPeak: copyToBuffer(analysis.spectral.peak),
  };
}

function deserializeRecord(rec: StoredAnalysisRecord): UnifiedTrackAnalysis | null {
  if (!rec || rec.version !== ANALYSIS_SCHEMA_VERSION) return null;
  if (
    !(rec.spectralLow instanceof ArrayBuffer) ||
    !(rec.barEnergy instanceof ArrayBuffer) ||
    !(rec.barBass instanceof ArrayBuffer) ||
    !(rec.barVocal instanceof ArrayBuffer)
  ) {
    return null;
  }
  return {
    version: rec.version,
    bpm: rec.bpm,
    bpmConfidence: rec.bpmConfidence,
    barDurationSec: rec.barDurationSec,
    firstDownbeatSec: rec.firstDownbeatSec,
    fadeOutStartSec: rec.fadeOutStartSec,
    durationSec: rec.durationSec,
    musicalKey: rec.musicalKey,
    camelotKey: rec.camelotKey,
    keyConfidence: rec.keyConfidence,
    integratedLufs: rec.integratedLufs,
    rmsDbfs: rec.rmsDbfs,
    truePeakDbtp: rec.truePeakDbtp,
    autoGainDb: rec.autoGainDb,
    vocalPresence: rec.vocalPresence,
    subEnergy: rec.subEnergy,
    energyTag: rec.energyTag,
    bandProfile: rec.bandProfile,
    phraseMarkers: rec.phraseMarkers,
    structureSegments: rec.structureSegments ?? [],
    barEnergy: new Float32Array(rec.barEnergy),
    barBass: new Float32Array(rec.barBass),
    barVocal: new Float32Array(rec.barVocal),
    spectral: {
      bins: rec.spectralBins,
      low: new Float32Array(rec.spectralLow),
      mid: new Float32Array(rec.spectralMid),
      high: new Float32Array(rec.spectralHigh),
      peak: new Float32Array(rec.spectralPeak),
      duration: rec.durationSec,
      avgEnergy: rec.spectralAvgEnergy,
      energyTag: rec.energyTag,
    },
  };
}

export class AnalysisCacheDB {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly memCache = new Map<string, UnifiedTrackAnalysis>();

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        this.dbPromise = null;
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_ANALYSIS)) {
          const store = db.createObjectStore(STORE_ANALYSIS, { keyPath: 'signature' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };
      req.onblocked = () => {
        this.dbPromise = null;
        reject(new Error('AnalysisCacheDB blocked'));
      };
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('AnalysisCacheDB open failed'));
      };
    });
    return this.dbPromise;
  }

  public async get(signature: string): Promise<UnifiedTrackAnalysis | null> {
    const hit = this.memCache.get(signature);
    if (hit) {
      this.memCache.delete(signature);
      this.memCache.set(signature, hit);
      return hit;
    }

    try {
      const db = await this.openDb();
      const raw = await new Promise<StoredAnalysisRecord | null>((resolve, reject) => {
        const tx = db.transaction(STORE_ANALYSIS, 'readonly');
        const req = tx.objectStore(STORE_ANALYSIS).get(signature);
        req.onsuccess = () => resolve((req.result as StoredAnalysisRecord | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      if (!raw) return null;
      const parsed = deserializeRecord(raw);
      if (parsed) {
        this.putMemory(signature, parsed);
      }
      return parsed;
    } catch {
      return null;
    }
  }

  public async set(signature: string, analysis: UnifiedTrackAnalysis): Promise<void> {
    this.putMemory(signature, analysis);
    try {
      const db = await this.openDb();
      const rec = serializeRecord(signature, analysis);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_ANALYSIS, 'readwrite');
        tx.objectStore(STORE_ANALYSIS).put(rec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      void this.pruneOldest(db);
    } catch {
      // Ignore quota or private-mode IDB failures gracefully
    }
  }

  private putMemory(signature: string, analysis: UnifiedTrackAnalysis): void {
    if (this.memCache.size >= 48) {
      const oldest = this.memCache.keys().next().value;
      if (oldest !== undefined) this.memCache.delete(oldest);
    }
    this.memCache.set(signature, analysis);
  }

  private async pruneOldest(db: IDBDatabase): Promise<void> {
    try {
      const tx = db.transaction(STORE_ANALYSIS, 'readwrite');
      const store = tx.objectStore(STORE_ANALYSIS);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_STORED_RECORDS;
        if (excess <= 0) return;
        const idx = store.index('updatedAt');
        let deleted = 0;
        const curReq = idx.openCursor();
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (!cursor || deleted >= excess) return;
          cursor.delete();
          deleted++;
          cursor.continue();
        };
      };
    } catch {
      // Ignore prune error
    }
  }

  public clearMemory(): void {
    this.memCache.clear();
  }
}

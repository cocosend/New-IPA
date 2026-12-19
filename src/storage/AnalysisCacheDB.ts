/**
 * ARTSS DJ CREATOR — Persistent IndexedDB Track Analysis Cache (Schema v6 / Wave 2)
 *
 * Keyed by fast deterministic content signature (size + lastModified +
 * FNV-1a 64-bit-equivalent hash of head/tail 16KB chunks).
 * Enforces explicit `analysisSchemaVersion` validation: outdated cached records
 * from older schemas are automatically invalidated and evicted without errors
 * so Wave-2 DSP features recalculate cleanly on next access.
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

export interface StoredAnalysisRecord {
  signature: string;
  version: number;
  analysisSchemaVersion: number;
  updatedAt: number;
  bpm: number;
  bpmConfidence: number;
  beatPhaseDriftMs: number;
  barDurationSec: number;
  firstDownbeatSec: number;
  fadeOutStartSec: number;
  durationSec: number;
  musicalKey: string;
  camelotKey: string;
  keyConfidence: number;
  chromaProfile: ArrayBuffer;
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
  barCentroid: ArrayBuffer;
  barNovelty: ArrayBuffer;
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

export function serializeAnalysisRecord(
  signature: string,
  analysis: UnifiedTrackAnalysis
): StoredAnalysisRecord {
  const schemaVer = analysis.analysisSchemaVersion ?? ANALYSIS_SCHEMA_VERSION;
  return {
    signature,
    version: schemaVer,
    analysisSchemaVersion: schemaVer,
    updatedAt: Date.now(),
    bpm: analysis.bpm,
    bpmConfidence: analysis.bpmConfidence,
    beatPhaseDriftMs: analysis.beatPhaseDriftMs,
    barDurationSec: analysis.barDurationSec,
    firstDownbeatSec: analysis.firstDownbeatSec,
    fadeOutStartSec: analysis.fadeOutStartSec,
    durationSec: analysis.durationSec,
    musicalKey: analysis.musicalKey,
    camelotKey: analysis.camelotKey,
    keyConfidence: analysis.keyConfidence,
    chromaProfile: copyToBuffer(analysis.chromaProfile),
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
    barCentroid: copyToBuffer(analysis.barCentroid),
    barNovelty: copyToBuffer(analysis.barNovelty),
    spectralBins: analysis.spectral.bins,
    spectralAvgEnergy: analysis.spectral.avgEnergy,
    spectralLow: copyToBuffer(analysis.spectral.low),
    spectralMid: copyToBuffer(analysis.spectral.mid),
    spectralHigh: copyToBuffer(analysis.spectral.high),
    spectralPeak: copyToBuffer(analysis.spectral.peak),
  };
}

export function deserializeAnalysisRecord(
  rec: Partial<StoredAnalysisRecord> | null | undefined
): UnifiedTrackAnalysis | null {
  if (
    !rec ||
    rec.analysisSchemaVersion !== ANALYSIS_SCHEMA_VERSION ||
    rec.version !== ANALYSIS_SCHEMA_VERSION
  ) {
    return null;
  }
  if (
    !(rec.spectralLow instanceof ArrayBuffer) ||
    !(rec.spectralMid instanceof ArrayBuffer) ||
    !(rec.spectralHigh instanceof ArrayBuffer) ||
    !(rec.spectralPeak instanceof ArrayBuffer) ||
    !(rec.barEnergy instanceof ArrayBuffer) ||
    !(rec.barBass instanceof ArrayBuffer) ||
    !(rec.barVocal instanceof ArrayBuffer) ||
    !(rec.barCentroid instanceof ArrayBuffer) ||
    !(rec.barNovelty instanceof ArrayBuffer) ||
    !(rec.chromaProfile instanceof ArrayBuffer)
  ) {
    return null;
  }
  const barVocal = new Float32Array(rec.barVocal);
  return {
    version: rec.version,
    analysisSchemaVersion: rec.analysisSchemaVersion,
    bpm: rec.bpm ?? 124,
    bpmConfidence: rec.bpmConfidence ?? 0,
    beatPhaseDriftMs: rec.beatPhaseDriftMs ?? 0,
    barDurationSec: rec.barDurationSec ?? (60 / 124) * 4,
    firstDownbeatSec: rec.firstDownbeatSec ?? 0,
    fadeOutStartSec: rec.fadeOutStartSec ?? 0,
    durationSec: rec.durationSec ?? 0,
    musicalKey: rec.musicalKey ?? 'Am',
    camelotKey: rec.camelotKey ?? '8A',
    keyConfidence: rec.keyConfidence ?? 0.15,
    chromaProfile: new Float32Array(rec.chromaProfile),
    integratedLufs: rec.integratedLufs ?? -14,
    rmsDbfs: rec.rmsDbfs ?? -14,
    truePeakDbtp: rec.truePeakDbtp ?? -1,
    autoGainDb: rec.autoGainDb ?? 0,
    vocalPresence: rec.vocalPresence ?? 0.3,
    subEnergy: rec.subEnergy ?? 0.4,
    energyTag: rec.energyTag ?? 'MID',
    bandProfile: rec.bandProfile ?? { low: 0.4, mid: 0.4, high: 0.35, full: 0.45 },
    phraseMarkers: rec.phraseMarkers ?? [],
    structureSegments: rec.structureSegments ?? [],
    barEnergy: new Float32Array(rec.barEnergy),
    barBass: new Float32Array(rec.barBass),
    barVocal,
    vocalMidDensity: barVocal,
    barCentroid: new Float32Array(rec.barCentroid),
    barNovelty: new Float32Array(rec.barNovelty),
    spectral: {
      bins: rec.spectralBins ?? 960,
      low: new Float32Array(rec.spectralLow),
      mid: new Float32Array(rec.spectralMid),
      high: new Float32Array(rec.spectralHigh),
      peak: new Float32Array(rec.spectralPeak),
      duration: rec.durationSec ?? 0,
      avgEnergy: rec.spectralAvgEnergy ?? 0.4,
      energyTag: rec.energyTag ?? 'MID',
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
      if (hit.analysisSchemaVersion !== ANALYSIS_SCHEMA_VERSION) {
        this.memCache.delete(signature);
      } else {
        this.memCache.delete(signature);
        this.memCache.set(signature, hit);
        return hit;
      }
    }

    try {
      const db = await this.openDb();
      const raw = await new Promise<Partial<StoredAnalysisRecord> | null>((resolve, reject) => {
        const tx = db.transaction(STORE_ANALYSIS, 'readonly');
        const req = tx.objectStore(STORE_ANALYSIS).get(signature);
        req.onsuccess = () =>
          resolve((req.result as Partial<StoredAnalysisRecord> | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      if (!raw) return null;
      const parsed = deserializeAnalysisRecord(raw);
      if (parsed) {
        this.putMemory(signature, parsed);
        return parsed;
      }
      // Outdated schema version or corrupt record -> evict cleanly so caller recalculates
      void this.deleteRecord(db, signature);
      return null;
    } catch {
      return null;
    }
  }

  public async set(signature: string, analysis: UnifiedTrackAnalysis): Promise<void> {
    this.putMemory(signature, analysis);
    try {
      const db = await this.openDb();
      const rec = serializeAnalysisRecord(signature, analysis);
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

  private async deleteRecord(db: IDBDatabase, signature: string): Promise<void> {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_ANALYSIS, 'readwrite');
        tx.objectStore(STORE_ANALYSIS).delete(signature);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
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

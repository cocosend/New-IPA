/**
 * ARTSS DJ CREATOR — LRU WAV AudioBuffer Memory Pool (iOS Safari / WKWebView Safe)
 *
 * Strictly bounds uncompressed Float32 PCM RAM usage:
 * - Active Deck (pinned)
 * - Standby / Preloaded Next Deck (pinned)
 * - Maximum 1 unpinned reserve buffer (total max 3 buffers in RAM)
 * - Explicit eviction & reference clearing to prevent iOS Jetsam OOM crashes
 *   when mixing heavy 30–60 MB WAV files.
 */

import type { DeckId } from '../types';

interface PoolEntry {
  key: string;
  buffer: AudioBuffer;
  byteSize: number;
  lastAccessMs: number;
  pinnedBy: Set<DeckId>;
}

export interface WavPoolStats {
  count: number;
  totalBytes: number;
  totalMegabytes: number;
  maxBuffers: number;
  maxBytes: number;
}

const DEFAULT_MAX_BUFFERS = 3; // Active + Standby + max 1 reserve
const DEFAULT_MAX_BYTES = 280 * 1024 * 1024; // 280 MB hard ceiling for mobile WebKit

export class WavBufferPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly deckAssignment: Record<DeckId, string | null> = { A: null, B: null };
  private maxBuffers: number;
  private maxBytes: number;
  private accessClock = 0;

  constructor(maxBuffers = DEFAULT_MAX_BUFFERS, maxBytes = DEFAULT_MAX_BYTES) {
    this.maxBuffers = Math.max(2, maxBuffers);
    this.maxBytes = Math.max(64 * 1024 * 1024, maxBytes);
  }

  public setBudget(maxBuffers: number, maxBytes: number): void {
    this.maxBuffers = Math.max(2, maxBuffers);
    this.maxBytes = Math.max(64 * 1024 * 1024, maxBytes);
    this.evictIfNeeded();
  }

  private estimateBufferBytes(buffer: AudioBuffer): number {
    return buffer.length * buffer.numberOfChannels * 4; // 32-bit Float PCM per channel
  }

  public get(key: string): AudioBuffer | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.lastAccessMs = ++this.accessClock;
    return entry.buffer;
  }

  public getDeckBuffer(deckId: DeckId): AudioBuffer | null {
    const key = this.deckAssignment[deckId];
    if (!key) return null;
    return this.get(key);
  }

  public getDeckKey(deckId: DeckId): string | null {
    return this.deckAssignment[deckId];
  }

  /**
   * Assigns an AudioBuffer to a deck, pinning it in RAM and unpinning any
   * previously assigned track on that deck. Enforces strict LRU eviction
   * immediately so RAM stays within budget.
   */
  public assignToDeck(deckId: DeckId, key: string, buffer: AudioBuffer): void {
    const prevKey = this.deckAssignment[deckId];
    if (prevKey && prevKey !== key) {
      const prevEntry = this.entries.get(prevKey);
      if (prevEntry) {
        prevEntry.pinnedBy.delete(deckId);
        prevEntry.lastAccessMs = ++this.accessClock;
      }
    }

    let entry = this.entries.get(key);
    if (entry) {
      entry.buffer = buffer;
      entry.byteSize = this.estimateBufferBytes(buffer);
      entry.lastAccessMs = ++this.accessClock;
      entry.pinnedBy.add(deckId);
    } else {
      entry = {
        key,
        buffer,
        byteSize: this.estimateBufferBytes(buffer),
        lastAccessMs: ++this.accessClock,
        pinnedBy: new Set<DeckId>([deckId]),
      };
      this.entries.set(key, entry);
    }

    this.deckAssignment[deckId] = key;
    this.evictIfNeeded();
  }

  /**
   * Unpins and optionally releases the deck's current AudioBuffer.
   */
  public clearDeck(deckId: DeckId): void {
    const prevKey = this.deckAssignment[deckId];
    this.deckAssignment[deckId] = null;
    if (!prevKey) return;
    const entry = this.entries.get(prevKey);
    if (entry) {
      entry.pinnedBy.delete(deckId);
    }
    this.evictIfNeeded();
  }

  /**
   * Proactively frees all unpinned reserve buffers (and optionally releases targetDeck's
   * outgoing buffer when the deck is idle/paused) BEFORE allocating a new 30–60 MB WAV.
   * Prevents transient RAM spikes from tripping iOS Safari WKWebView Jetsam limits.
   */
  public prepareForLoad(targetDeckId: DeckId, releaseTargetIfIdle: boolean): number {
    let evicted = this.evictAllUnpinned();
    if (releaseTargetIfIdle) {
      const prevKey = this.deckAssignment[targetDeckId];
      if (prevKey) {
        const entry = this.entries.get(prevKey);
        if (entry) {
          entry.pinnedBy.delete(targetDeckId);
          this.deckAssignment[targetDeckId] = null;
          if (entry.pinnedBy.size === 0) {
            this.entries.delete(prevKey);
            evicted++;
          }
        }
      }
    }
    return evicted;
  }

  /**
   * Releases every buffer not currently pinned by Deck A or Deck B.
   */
  public evictAllUnpinned(): number {
    let evicted = 0;
    for (const [k, entry] of this.entries) {
      if (entry.pinnedBy.size === 0) {
        this.entries.delete(k);
        evicted++;
      }
    }
    return evicted;
  }

  /**
   * Explicitly releases an unpinned buffer from RAM.
   */
  public release(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry || entry.pinnedBy.size > 0) return false;
    this.entries.delete(key);
    return true;
  }

  /**
   * Evicts least-recently-used unpinned buffers until both slot count (<= 3)
   * and byte ceiling are satisfied. Pinned active/standby decks are never evicted.
   */
  public evictIfNeeded(): number {
    let evicted = 0;

    while (this.entries.size > this.maxBuffers || this.computeTotalBytes() > this.maxBytes) {
      let victimKey: string | null = null;
      let oldestClock = Number.POSITIVE_INFINITY;

      for (const [k, entry] of this.entries) {
        if (entry.pinnedBy.size > 0) continue;
        if (entry.lastAccessMs < oldestClock) {
          oldestClock = entry.lastAccessMs;
          victimKey = k;
        }
      }

      if (!victimKey) break; // Only pinned deck buffers remain
      this.entries.delete(victimKey);
      evicted++;
    }

    return evicted;
  }

  public computeTotalBytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) {
      total += entry.byteSize;
    }
    return total;
  }

  public getStats(): WavPoolStats {
    const totalBytes = this.computeTotalBytes();
    return {
      count: this.entries.size,
      totalBytes,
      totalMegabytes: Number((totalBytes / (1024 * 1024)).toFixed(1)),
      maxBuffers: this.maxBuffers,
      maxBytes: this.maxBytes,
    };
  }

  public dispose(): void {
    this.deckAssignment.A = null;
    this.deckAssignment.B = null;
    this.entries.clear();
  }
}

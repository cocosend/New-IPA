/**
 * ARTSS DJ CREATOR — Atomic Session Persistence Bridge (Step 17)
 *
 * Immune to WKWebView `localStorage` eviction / ITP on native iOS by storing
 * a lightweight (< 32 KB) atomic JSON snapshot in `Documents/Session/session.json`.
 * - Debounced >= 500 ms on state changes (NEVER writes on rAF ticks or unchanged state).
 * - Immediate flush on `visibilitychange -> hidden` and `pagehide`.
 * - Clean `localStorage` fallback inside `try/catch` in ordinary web browsers.
 */

import type { AutoMixMode, DeckId, JogFeelPreset, KeyLockMode } from '../types';
import type { JogSkinPresetId, JogSkinSourceType } from '../ui/skins/jogSkinTypes';
import {
  detectDefaultLocale,
  normalizeLocale,
  type AppLocale,
} from '../ui/i18n/translations';
import type { NativeStoragePluginLike } from './capacitorRuntime';

export const SESSION_SCHEMA_VERSION = 1;
export const SESSION_DEBOUNCE_MS = 500;
export const SESSION_MAX_BYTES = 32 * 1024;
export const SESSION_LOCAL_STORAGE_KEY = 'artss.session.v1';

export interface PersistedDeckSkinRef {
  readonly sourceType: JogSkinSourceType;
  readonly presetId: JogSkinPresetId;
}

export interface PersistedSessionSnapshot {
  readonly version: number;
  readonly locale: AppLocale;
  readonly automixMode: AutoMixMode;
  readonly jogFeel: JogFeelPreset;
  readonly keyLockMode: KeyLockMode;
  readonly hapticsEnabled: boolean;
  readonly deckSkins: {
    readonly A: PersistedDeckSkinRef;
    readonly B: PersistedDeckSkinRef;
  };
  readonly crateFolderActive: boolean;
  readonly queueTrackIds: ReadonlyArray<string>;
  readonly activeDeck: DeckId;
  readonly activeTrackId: string | null;
  readonly activeTrackPosSec: number;
  readonly updatedAt: number;
}

export type SessionSaveInput = Omit<
  PersistedSessionSnapshot,
  'version' | 'updatedAt' | 'locale'
> & {
  readonly locale?: AppLocale;
};

export interface SessionPersistenceOptions {
  readonly isNativeIos?: boolean;
  readonly plugin?: NativeStoragePluginLike | null;
  readonly debounceMs?: number;
  readonly webStorage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly now?: () => number;
  readonly bindLifecycleEvents?: boolean;
}

export interface SessionPersistenceDiagnostics {
  readonly sessionHydrated: boolean;
  readonly sessionSaveCount: number;
}

const VALID_AUTOMIX: ReadonlySet<string> = new Set([
  'AUTO',
  'CLUB_SWAP',
  'HARMONIC_FLOW',
  'TENSION_EXIT',
]);
const VALID_JOG_FEEL: ReadonlySet<string> = new Set(['LIGHT', 'CLUB', 'HEAVY']);
const VALID_KEY_LOCK: ReadonlySet<string> = new Set(['AUTO', 'OFF']);
const VALID_SKIN_SOURCE: ReadonlySet<string> = new Set([
  'preset',
  'track_artwork',
  'custom_image',
  'minimal_ring',
]);
const VALID_SKIN_PRESET: ReadonlySet<string> = new Set([
  'CREATOR_PRINT',
  'BRUSHED_GUNMETAL',
  'OBSIDIAN_VINYL',
  'CARBON_MATTE',
]);

function normalizeSkinRef(raw: unknown): PersistedDeckSkinRef {
  if (!raw || typeof raw !== 'object') {
    return { sourceType: 'preset', presetId: 'CREATOR_PRINT' };
  }
  const r = raw as { sourceType?: unknown; presetId?: unknown };
  const sourceType =
    typeof r.sourceType === 'string' && VALID_SKIN_SOURCE.has(r.sourceType)
      ? (r.sourceType as JogSkinSourceType)
      : 'preset';
  const presetId =
    typeof r.presetId === 'string' && VALID_SKIN_PRESET.has(r.presetId)
      ? (r.presetId as JogSkinPresetId)
      : 'CREATOR_PRINT';
  return { sourceType, presetId };
}

function parseSnapshot(json: string | null | undefined): PersistedSessionSnapshot | null {
  if (!json || typeof json !== 'string') return null;
  if (json.length > SESSION_MAX_BYTES) return null;
  try {
    const raw = JSON.parse(json) as Partial<PersistedSessionSnapshot>;
    if (!raw || raw.version !== SESSION_SCHEMA_VERSION) return null;
    const locale = normalizeLocale(raw.locale, detectDefaultLocale());
    const automixMode =
      typeof raw.automixMode === 'string' && VALID_AUTOMIX.has(raw.automixMode)
        ? raw.automixMode
        : 'AUTO';
    const jogFeel: JogFeelPreset =
      typeof raw.jogFeel === 'string' && VALID_JOG_FEEL.has(raw.jogFeel)
        ? (raw.jogFeel as JogFeelPreset)
        : 'CLUB';
    const keyLockMode =
      typeof raw.keyLockMode === 'string' && VALID_KEY_LOCK.has(raw.keyLockMode)
        ? raw.keyLockMode
        : 'AUTO';
    const hapticsEnabled = typeof raw.hapticsEnabled === 'boolean' ? raw.hapticsEnabled : true;
    const deckSkins = {
      A: normalizeSkinRef(raw.deckSkins?.A),
      B: normalizeSkinRef(raw.deckSkins?.B),
    };
    const queueTrackIds = Array.isArray(raw.queueTrackIds)
      ? raw.queueTrackIds.filter((id): id is string => typeof id === 'string').slice(0, 256)
      : [];
    const activeDeck: DeckId = raw.activeDeck === 'B' ? 'B' : 'A';
    const activeTrackId = typeof raw.activeTrackId === 'string' ? raw.activeTrackId : null;
    const activeTrackPosSec =
      typeof raw.activeTrackPosSec === 'number' &&
      Number.isFinite(raw.activeTrackPosSec) &&
      raw.activeTrackPosSec >= 0
        ? Number(raw.activeTrackPosSec.toFixed(2))
        : 0;
    const updatedAt =
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;

    return {
      version: SESSION_SCHEMA_VERSION,
      locale,
      automixMode,
      jogFeel,
      keyLockMode,
      hapticsEnabled,
      deckSkins,
      crateFolderActive: Boolean(raw.crateFolderActive),
      queueTrackIds,
      activeDeck,
      activeTrackId,
      activeTrackPosSec,
      updatedAt,
    };
  } catch {
    return null;
  }
}

function stableSignature(snap: Omit<PersistedSessionSnapshot, 'updatedAt'>): string {
  return JSON.stringify({
    v: snap.version,
    loc: snap.locale,
    am: snap.automixMode,
    jf: snap.jogFeel,
    kl: snap.keyLockMode,
    hp: snap.hapticsEnabled,
    sa: snap.deckSkins.A,
    sb: snap.deckSkins.B,
    cf: snap.crateFolderActive,
    q: snap.queueTrackIds,
    ad: snap.activeDeck,
    at: snap.activeTrackId,
    pos: Math.floor(snap.activeTrackPosSec),
  });
}

export class SessionPersistenceBridge {
  private readonly isNativeIos: boolean;
  private readonly plugin: NativeStoragePluginLike | null;
  private readonly debounceMs: number;
  private readonly webStorage: Pick<Storage, 'getItem' | 'setItem'> | null;
  private readonly nowFn: () => number;

  private lastSignature = '';
  private pendingSnapshot: PersistedSessionSnapshot | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private hydratedVal = false;
  private saveCountVal = 0;
  private disposed = false;
  private abortController: AbortController | null = null;

  constructor(options: SessionPersistenceOptions = {}) {
    this.isNativeIos = Boolean(options.isNativeIos);
    this.plugin = options.plugin ?? null;
    this.debounceMs = Math.max(SESSION_DEBOUNCE_MS, options.debounceMs ?? SESSION_DEBOUNCE_MS);
    this.webStorage =
      options.webStorage !== undefined
        ? options.webStorage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null;
    this.nowFn = options.now ?? (() => Date.now());

    if (options.bindLifecycleEvents !== false && typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.abortController = new AbortController();
      const sig = this.abortController.signal;
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'hidden') {
            void this.flushNow();
          }
        },
        { signal: sig }
      );
      window.addEventListener(
        'pagehide',
        () => {
          void this.flushNow();
        },
        { signal: sig }
      );
    }
  }

  public getDiagnostics(): SessionPersistenceDiagnostics {
    return {
      sessionHydrated: this.hydratedVal,
      sessionSaveCount: this.saveCountVal,
    };
  }

  public async hydrate(): Promise<PersistedSessionSnapshot | null> {
    if (this.disposed) return null;
    let rawJson: string | null = null;
    if (this.isNativeIos && this.plugin) {
      try {
        const res = await this.plugin.loadSession();
        if (res?.found && typeof res.json === 'string') {
          rawJson = res.json;
        }
      } catch {
        rawJson = null;
      }
    } else if (this.webStorage) {
      try {
        rawJson = this.webStorage.getItem(SESSION_LOCAL_STORAGE_KEY);
      } catch {
        rawJson = null;
      }
    }
    const parsed = parseSnapshot(rawJson);
    this.hydratedVal = true;
    if (parsed) {
      this.lastSignature = stableSignature(parsed);
    }
    return parsed;
  }

  /**
   * Schedules a debounced save STRICTLY when meaningful session state changed.
   * Calling this every frame with unchanged data schedules 0 timers and 0 writes.
   */
  public scheduleSave(input: SessionSaveInput): void {
    if (this.disposed) return;
    const candidate: Omit<PersistedSessionSnapshot, 'updatedAt'> = {
      ...input,
      locale: normalizeLocale(input.locale, detectDefaultLocale()),
      version: SESSION_SCHEMA_VERSION,
      activeTrackPosSec: Math.max(0, Number((input.activeTrackPosSec || 0).toFixed(2))),
    };
    const sig = stableSignature(candidate);
    if (sig === this.lastSignature) {
      return;
    }
    this.pendingSnapshot = {
      ...candidate,
      updatedAt: this.nowFn(),
    };
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushNow();
    }, this.debounceMs);
  }

  public async flushNow(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const snap = this.pendingSnapshot;
    if (!snap) return false;
    this.pendingSnapshot = null;

    const json = JSON.stringify(snap);
    if (json.length > SESSION_MAX_BYTES) return false;

    const sig = stableSignature(snap);
    if (this.isNativeIos && this.plugin) {
      try {
        await this.plugin.saveSession({ json });
        this.lastSignature = sig;
        this.saveCountVal++;
        return true;
      } catch {
        return false;
      }
    }

    if (this.webStorage) {
      try {
        this.webStorage.setItem(SESSION_LOCAL_STORAGE_KEY, json);
        this.lastSignature = sig;
        this.saveCountVal++;
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingSnapshot = null;
    this.abortController?.abort();
    this.abortController = null;
  }
}

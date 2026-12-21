/**
 * ARTSS DJ CREATOR — Strict Native Storage & Persistence Contracts (Step 1 of 15)
 *
 * Enforces relative-only paths inside Capacitor `Directory.Data` (forbidding
 * absolute `file://` or `capacitor://` URIs that break across iOS container rotations).
 * 0 `any`, 0 DOM imports, 0 circular dependencies.
 */

import type { DeckId, EqMode, QuantizeDivision } from './audio';
import type { PhraseArchetype, PhraseTriggerMode } from './mir';
import type { ArtworkSourceKind, ExtractedThemeAccent } from './ui';

declare const RELATIVE_MEDIA_PATH_BRAND: unique symbol;

/**
 * Branded relative path inside Capacitor `Directory.Data` (e.g. `tracks/abc123.wav`).
 * Rejects leading slashes, parent traversal (`..`), and URI schemes (`file://`, `capacitor://`, `http://`, `data:`).
 */
export type RelativeMediaPath = string & {
  readonly [RELATIVE_MEDIA_PATH_BRAND]: 'RelativeMediaPath';
};

const FORBIDDEN_PATH_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export function isValidRelativeMediaPath(raw: string): raw is RelativeMediaPath {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed !== raw) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  if (FORBIDDEN_PATH_SCHEME_RE.test(trimmed)) return false;
  if (trimmed.includes('\\')) return false;
  const segments = trimmed.split('/');
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === undefined || seg.length === 0 || seg === '.' || seg === '..') {
      return false;
    }
  }
  return true;
}

export function asRelativeMediaPath(raw: string): RelativeMediaPath {
  if (!isValidRelativeMediaPath(raw)) {
    throw new Error(`Invalid RelativeMediaPath (must be relative inside Directory.Data): ${raw}`);
  }
  return raw;
}

export interface StoredTrackRecord {
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly durationSec: number;
  readonly relativePath: RelativeMediaPath;
  readonly artworkRelativePath: RelativeMediaPath | null;
  readonly contentSignature: string;
  readonly addedAtMs: number;
  readonly lastPlayedAtMs: number;
}

export interface StoredArtworkRecord {
  readonly artworkId: string;
  readonly deckId?: DeckId;
  readonly mode?: ArtworkSourceKind;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly relativePath: RelativeMediaPath;
  readonly accent?: ExtractedThemeAccent;
  readonly packId?: string;
  readonly skinId?: string;
  readonly updatedAtMs: number;
}

export type JogSkinPackTier = 'free' | 'creator' | 'subscriber';

export interface JogSkinPackSkin {
  readonly id: string;
  readonly label: string;
  readonly relativePath: RelativeMediaPath;
  readonly overrideAccentHex?: string;
}

export type JogSkinPackEntry = JogSkinPackSkin;

export interface JogSkinPackManifest {
  readonly schemaVersion: 1;
  readonly packId: string;
  readonly name: string;
  readonly author: string;
  readonly tier: JogSkinPackTier;
  readonly updatedAtMs?: number;
  readonly skins: readonly JogSkinPackSkin[];
}

export interface PinnedPhraseDescriptor {
  readonly pinnedId: string;
  readonly sourceTrackId: string;
  readonly archetype: PhraseArchetype;
  readonly startSec: number;
  readonly endSec: number;
  readonly bars: number;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly byteLength: number;
  readonly relativePath: RelativeMediaPath;
  readonly triggerMode: PhraseTriggerMode;
  readonly createdAtMs: number;
}

export interface DeckSessionCheckpoint {
  readonly trackId: string | null;
  readonly positionSec: number;
  readonly pitchPercent: number;
  readonly eqMode: EqMode;
  readonly quantize: QuantizeDivision;
  readonly skinId: string;
  readonly customSkinRelativePath: RelativeMediaPath | null;
}

export interface SessionCheckpoint {
  readonly schemaVersion: number;
  readonly savedAtMs: number;
  readonly locale: 'ru' | 'en';
  readonly crossfader: number;
  readonly decks: Readonly<Record<DeckId, DeckSessionCheckpoint>>;
  readonly pinnedPhrases: readonly PinnedPhraseDescriptor[];
}

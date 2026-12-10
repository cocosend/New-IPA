import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  BuilderPresetPayload,
  CockpitSessionPayload,
  DeckId,
  DeckRuntimeState,
  DriveFileItem,
  DriveItemCategory,
  DriveScopeFilter,
  SetTrackItem,
  SetTransitionInsight,
  SlidePageSummary,
  SlidePresentationSummary,
} from '../types';

export const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.activity',
  'https://www.googleapis.com/auth/drive.activity.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.apps.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/drive.meet.readonly',
  'https://www.googleapis.com/auth/drive.metadata',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/drive.photos.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.scripts',
  'https://www.googleapis.com/auth/presentations',
  'https://www.googleapis.com/auth/presentations.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
];

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'consent' });

// Flag to indicate if we are in the middle of a sign-in flow.
let isSigningIn = false;
// Cache the OAuth access token strictly in memory (never in localStorage or sessionStorage).
let cachedAccessToken: string | null = null;
let cachedFolderId: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        cachedFolderId = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      cachedFolderId = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

const getAuthErrorCode = (error: unknown): string => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return '';
};

export const googleSignIn = async (): Promise<{
  user: User;
  accessToken: string;
} | null> => {
  if (isSigningIn) return null;
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to obtain Google Drive OAuth access token.');
    }
    cachedAccessToken = credential.accessToken;
    cachedFolderId = null;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error) {
    const code = getAuthErrorCode(error);
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request'
    ) {
      return null;
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'Sign-in popup was blocked by your browser. Allow popups for this site and try again.'
      );
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error(
        'This domain is not authorized for Google Sign-In. Use Offline Crate or authorize this domain in Firebase Auth.'
      );
    }
    if (code === 'auth/network-request-failed') {
      throw new Error(
        'Network error during Google Sign-In. Check your connection and try again.'
      );
    }
    throw error instanceof Error
      ? error
      : new Error('Google Sign-In could not complete.');
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logout = async (): Promise<void> => {
  await auth.signOut();
  cachedAccessToken = null;
  cachedFolderId = null;
};

export interface DriveServiceState {
  user: User | null;
  needsAuth: boolean;
  isSigningIn: boolean;
  isLoadingFiles: boolean;
  isBusy: boolean;
  isLoadingSlideDeck: boolean;
  statusMessage: string;
  errorMessage: string | null;
  cockpitFolderId: string | null;
  scopeFilter: DriveScopeFilter;
  categoryFilter: DriveItemCategory;
  searchQuery: string;
  files: DriveFileItem[];
  activeSlideDeck: SlidePresentationSummary | null;
}

type DriveListener = (state: DriveServiceState) => void;

const COCKPIT_FOLDER_NAME = 'Spectral Cockpit';

interface SlidesApiTextElement {
  textRun?: { content?: string };
}

interface SlidesApiPageElement {
  objectId?: string;
  shape?: {
    text?: {
      textElements?: SlidesApiTextElement[];
    };
  };
}

interface SlidesApiSlide {
  objectId: string;
  pageElements?: SlidesApiPageElement[];
}

interface SlidesApiPresentation {
  presentationId: string;
  title?: string;
  slides?: SlidesApiSlide[];
}

export class GoogleDriveService {
  public state: DriveServiceState = {
    user: null,
    needsAuth: true,
    isSigningIn: false,
    isLoadingFiles: false,
    isBusy: false,
    isLoadingSlideDeck: false,
    statusMessage:
      'Connect Google Drive & Slides to browse cloud tracks, export DJ Set slide decks, and upload recorded mixes.',
    errorMessage: null,
    cockpitFolderId: null,
    scopeFilter: 'COCKPIT_FOLDER',
    categoryFilter: 'ALL',
    searchQuery: '',
    files: [],
    activeSlideDeck: null,
  };

  private listeners = new Set<DriveListener>();

  constructor() {
    initAuth(
      (user) => {
        this.state.user = user;
        this.state.needsAuth = false;
        this.notify();
      },
      () => {
        this.state.user = auth.currentUser;
        this.state.needsAuth = true;
        this.state.cockpitFolderId = null;
        this.state.activeSlideDeck = null;
        this.notify();
      }
    );
  }

  public subscribe(listener: DriveListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  public async signIn(): Promise<boolean> {
    if (this.state.isSigningIn) return false;
    this.state.isSigningIn = true;
    this.state.errorMessage = null;
    this.state.statusMessage = 'Authenticating with Google Drive & Slides…';
    this.notify();

    try {
      const res = await googleSignIn();
      if (!res) {
        this.state.needsAuth = true;
        this.state.errorMessage = null;
        this.state.statusMessage =
          'Google Sign-In was closed before completing. Click Sign in with Google when ready.';
        return false;
      }
      this.state.user = res.user;
      this.state.needsAuth = false;
      this.state.statusMessage = 'Connected to Google Drive & Slides. Ensuring Spectral Cockpit folder…';
      this.notify();

      await this.ensureCockpitFolder();
      await this.refreshFiles();
      return true;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google Sign-In could not complete.';
      this.state.errorMessage = msg;
      this.state.statusMessage = 'Google Drive sign-in did not complete.';
      this.state.needsAuth = true;
      return false;
    } finally {
      this.state.isSigningIn = false;
      this.notify();
    }
  }

  public async signOut(): Promise<void> {
    await logout();
    this.state.user = null;
    this.state.needsAuth = true;
    this.state.cockpitFolderId = null;
    this.state.files = [];
    this.state.activeSlideDeck = null;
    this.state.errorMessage = null;
    this.state.statusMessage = 'Signed out of Google Drive & Slides.';
    this.notify();
  }

  public setScopeFilter(scope: DriveScopeFilter): void {
    if (this.state.scopeFilter === scope) return;
    this.state.scopeFilter = scope;
    this.notify();
    void this.refreshFiles();
  }

  public setCategoryFilter(cat: DriveItemCategory): void {
    if (this.state.categoryFilter === cat) return;
    this.state.categoryFilter = cat;
    this.notify();
    void this.refreshFiles();
  }

  public setSearchQuery(q: string): void {
    this.state.searchQuery = q;
    this.notify();
  }

  public closeSlideDeckInspector(): void {
    if (!this.state.activeSlideDeck) return;
    this.state.activeSlideDeck = null;
    this.notify();
  }

  private async authorizedFetch(
    url: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const token = await getAccessToken();
    if (!token) {
      this.state.needsAuth = true;
      this.notify();
      throw new Error('Google Workspace access token unavailable. Please sign in.');
    }

    const headers = new Headers(init.headers ?? {});
    headers.set('Authorization', `Bearer ${token}`);

    const res = await fetch(url, { ...init, headers });
    if (res.status === 401 || res.status === 403) {
      if (res.status === 401) {
        cachedAccessToken = null;
        this.state.needsAuth = true;
        this.notify();
      }
      const errBody = await res.json().catch(() => ({}));
      const apiMsg =
        errBody?.error?.message || `Google API returned ${res.status}`;
      throw new Error(apiMsg);
    }
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const apiMsg =
        errBody?.error?.message || `Google API request failed (${res.status})`;
      throw new Error(apiMsg);
    }
    return res;
  }

  public async ensureCockpitFolder(): Promise<string> {
    if (cachedFolderId) {
      this.state.cockpitFolderId = cachedFolderId;
      return cachedFolderId;
    }

    const q = encodeURIComponent(
      `mimeType = 'application/vnd.google-apps.folder' and name = '${COCKPIT_FOLDER_NAME}' and trashed = false`
    );
    const listRes = await this.authorizedFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=5`
    );
    const listData = (await listRes.json()) as { files?: { id: string; name: string }[] };
    const existing = listData.files?.[0];
    if (existing?.id) {
      cachedFolderId = existing.id;
      this.state.cockpitFolderId = existing.id;
      return existing.id;
    }

    // Create dedicated Spectral Cockpit folder
    const createRes = await this.authorizedFetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: COCKPIT_FOLDER_NAME,
          mimeType: 'application/vnd.google-apps.folder',
          appProperties: {
            cockpitApp: 'spectral-cockpit',
          },
        }),
      }
    );
    const created = (await createRes.json()) as { id: string };
    cachedFolderId = created.id;
    this.state.cockpitFolderId = created.id;
    return created.id;
  }

  public async refreshFiles(): Promise<void> {
    const token = await getAccessToken();
    if (!token) {
      this.state.needsAuth = true;
      this.notify();
      return;
    }

    this.state.isLoadingFiles = true;
    this.state.errorMessage = null;
    this.notify();

    try {
      const folderId = await this.ensureCockpitFolder();
      const clauses: string[] = ['trashed = false'];
      const cat = this.state.categoryFilter;

      if (this.state.scopeFilter === 'COCKPIT_FOLDER' && cat !== 'SLIDES') {
        clauses.push(`'${folderId}' in parents`);
      } else if (cat !== 'SLIDES') {
        // When browsing all of Google Drive, show audio files + Google Slides + Spectral Cockpit items
        clauses.push(
          `(mimeType contains 'audio/' or mimeType = 'application/vnd.google-apps.presentation' or '${folderId}' in parents or name contains '.cockpit.json' or name contains '.mp3' or name contains '.wav' or name contains '.flac' or name contains '.m4a' or name contains '.ogg')`
        );
      }

      if (cat === 'TRACKS') {
        clauses.push(
          `(mimeType contains 'audio/' or name contains '.mp3' or name contains '.wav' or name contains '.flac' or name contains '.m4a' or name contains '.ogg')`
        );
      } else if (cat === 'RECORDINGS') {
        clauses.push(
          `(appProperties has { key='cockpitType' and value='recording' } or name contains 'Mix_')`
        );
      } else if (cat === 'BUILDER_PRESETS') {
        clauses.push(
          `(appProperties has { key='cockpitType' and value='builder_preset' } or name contains '.pattern.json')`
        );
      } else if (cat === 'SESSIONS') {
        clauses.push(
          `(appProperties has { key='cockpitType' and value='session_metadata' } or name contains '.session.json')`
        );
      } else if (cat === 'SLIDES') {
        clauses.push(
          `mimeType = 'application/vnd.google-apps.presentation'`
        );
      }

      const search = this.state.searchQuery.trim().replace(/'/g, "\\'");
      if (search) {
        clauses.push(`name contains '${search}'`);
      }

      const q = encodeURIComponent(clauses.join(' and '));
      const fields = encodeURIComponent(
        'files(id,name,mimeType,size,modifiedTime,webViewLink,appProperties)'
      );
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=50`;

      const res = await this.authorizedFetch(url);
      const data = (await res.json()) as { files?: DriveFileItem[] };
      this.state.files = (data.files ?? []).filter(
        (f) => f.mimeType !== 'application/vnd.google-apps.folder'
      );
      this.state.statusMessage =
        this.state.files.length > 0
          ? `Loaded ${this.state.files.length} item(s) from Google Drive & Slides.`
          : this.state.scopeFilter === 'COCKPIT_FOLDER'
            ? 'Your Spectral Cockpit folder is ready. Upload a track, export a Google Slides DJ Set deck, or switch to ALL DRIVE.'
            : 'No matching files found in Google Drive.';
    } catch (err) {
      this.state.errorMessage =
        err instanceof Error ? err.message : 'Failed to list Google Drive files.';
    } finally {
      this.state.isLoadingFiles = false;
      this.notify();
    }
  }

  public findExistingFileByName(name: string): DriveFileItem | undefined {
    const lower = name.trim().toLowerCase();
    return this.state.files.find((f) => f.name.trim().toLowerCase() === lower);
  }

  public async downloadFileAsFileObject(item: DriveFileItem): Promise<File> {
    this.state.isBusy = true;
    this.state.errorMessage = null;
    this.state.statusMessage = `Downloading "${item.name}" from Google Drive…`;
    this.notify();

    try {
      const res = await this.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.id)}?alt=media`
      );
      const blob = await res.blob();
      const file = new File([blob], item.name, {
        type: item.mimeType || blob.type || 'audio/mpeg',
      });
      this.state.statusMessage = `Loaded "${item.name}" from Google Drive.`;
      return file;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async downloadJsonFile<T>(item: DriveFileItem): Promise<T> {
    this.state.isBusy = true;
    this.state.errorMessage = null;
    this.state.statusMessage = `Loading "${item.name}" from Google Drive…`;
    this.notify();

    try {
      const res = await this.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(item.id)}?alt=media`
      );
      const data = (await res.json()) as T;
      this.state.statusMessage = `Restored "${item.name}" from Google Drive.`;
      return data;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async uploadMultipartFile(opts: {
    name: string;
    mimeType: string;
    blob: Blob;
    appProperties: Record<string, string>;
    existingFileId?: string;
  }): Promise<DriveFileItem> {
    this.state.isBusy = true;
    this.state.errorMessage = null;
    this.state.statusMessage = opts.existingFileId
      ? `Updating "${opts.name}" in Google Drive…`
      : `Uploading "${opts.name}" to Google Drive…`;
    this.notify();

    try {
      const folderId = await this.ensureCockpitFolder();
      const metadata: Record<string, unknown> = {
        name: opts.name,
        mimeType: opts.mimeType,
        appProperties: opts.appProperties,
      };
      if (!opts.existingFileId) {
        metadata.parents = [folderId];
      }

      const boundary = `-------SpectralCockpitBoundary${Date.now()}`;
      const metaHeader =
        `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n`;
      const mediaHeader =
        `--${boundary}\r\n` + `Content-Type: ${opts.mimeType}\r\n\r\n`;
      const footer = `\r\n--${boundary}--`;

      const multipartBody = new Blob(
        [metaHeader, mediaHeader, opts.blob, footer],
        { type: `multipart/related; boundary=${boundary}` }
      );

      const endpoint = opts.existingFileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(opts.existingFileId)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,appProperties`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,appProperties';

      const res = await this.authorizedFetch(endpoint, {
        method: opts.existingFileId ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      });

      const saved = (await res.json()) as DriveFileItem;
      this.state.statusMessage = `Saved "${saved.name}" to Google Drive (${COCKPIT_FOLDER_NAME}).`;
      await this.refreshFiles();
      return saved;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to upload file to Google Drive.';
      this.state.errorMessage = msg;
      throw err;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async saveBuilderPreset(
    payload: BuilderPresetPayload,
    existingFileId?: string
  ): Promise<DriveFileItem> {
    const safeName = payload.name.endsWith('.pattern.json')
      ? payload.name
      : `${payload.name}.pattern.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    return this.uploadMultipartFile({
      name: safeName,
      mimeType: 'application/json',
      blob,
      appProperties: {
        cockpitType: 'builder_preset',
        steps: String(payload.stepCount),
      },
      existingFileId,
    });
  }

  public async saveSessionSnapshot(
    payload: CockpitSessionPayload,
    existingFileId?: string
  ): Promise<DriveFileItem> {
    const safeName = payload.name.endsWith('.session.json')
      ? payload.name
      : `${payload.name}.session.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    return this.uploadMultipartFile({
      name: safeName,
      mimeType: 'application/json',
      blob,
      appProperties: {
        cockpitType: 'session_metadata',
        bpm: String(payload.decks.A.bpm),
        key: `${payload.decks.A.camelotKey}/${payload.decks.B.camelotKey}`,
      },
      existingFileId,
    });
  }

  public async deleteFile(fileId: string, fileName: string): Promise<void> {
    this.state.isBusy = true;
    this.state.errorMessage = null;
    this.state.statusMessage = `Deleting "${fileName}" from Google Drive…`;
    this.notify();

    try {
      await this.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
        { method: 'DELETE' }
      );
      if (this.state.activeSlideDeck?.presentationId === fileId) {
        this.state.activeSlideDeck = null;
      }
      this.state.statusMessage = `Deleted "${fileName}" from Google Drive.`;
      await this.refreshFiles();
    } catch (err) {
      this.state.errorMessage =
        err instanceof Error ? err.message : 'Failed to delete file from Google Drive.';
      throw err;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  // =========================================================================
  // GOOGLE SLIDES API v1 INTEGRATION (https://slides.googleapis.com/v1/presentations)
  // =========================================================================
  private buildSlideBatchRequests(
    opts: {
      title: string;
      tracks: SetTrackItem[];
      insights: SetTransitionInsight[];
      decks: Record<DeckId, DeckRuntimeState>;
    },
    existingSlideIdsToDelete: string[] = []
  ): Record<string, unknown>[] {
    const stamp = Date.now().toString(36);
    const slide1Id = `artss_slide_cover_${stamp}`;
    const slide1BoxId = `artss_box_cover_${stamp}`;
    const slide2Id = `artss_slide_tracks_${stamp}`;
    const slide2BoxId = `artss_box_tracks_${stamp}`;
    const slide3Id = `artss_slide_bridges_${stamp}`;
    const slide3BoxId = `artss_box_bridges_${stamp}`;

    const deckA = opts.decks.A;
    const deckB = opts.decks.B;
    const avgBpm =
      opts.tracks.length > 0
        ? (
            opts.tracks.reduce((sum, t) => sum + t.bpm, 0) / opts.tracks.length
          ).toFixed(1)
        : deckA.bpm.toFixed(1);

    const coverText = [
      `${opts.title.toUpperCase()}`,
      `ARTSS DJ CREATOR · CHROMATIC MINIMALISM · 10-TRACK AUTO-DJ SET`,
      ``,
      `LIVE DUAL-DECK COCKPIT SNAPSHOT:`,
      `• DECK A: ${deckA.artist} — ${deckA.title} | ${deckA.bpm.toFixed(1)} BPM | Camelot ${deckA.camelotKey} (${deckA.key}) | Gain ${deckA.gainDb >= 0 ? '+' : ''}${deckA.gainDb.toFixed(1)} dB`,
      `• DECK B: ${deckB.artist} — ${deckB.title} | ${deckB.bpm.toFixed(1)} BPM | Camelot ${deckB.camelotKey} (${deckB.key}) | Gain ${deckB.gainDb >= 0 ? '+' : ''}${deckB.gainDb.toFixed(1)} dB`,
      `• SET AVERAGE TEMPO: ${avgBpm} BPM · RMS TARGET: -17.0 dB · TRACK COUNT: ${opts.tracks.length}`,
      `• GENERATED AT: ${new Date().toLocaleString()}`,
    ].join('\n');

    const trackLines = opts.tracks.map((tr, i) => {
      const idxStr = String(i + 1).padStart(2, '0');
      return `${idxStr}. ${tr.artist} — ${tr.title}  |  ${tr.bpm.toFixed(1)} BPM  |  ${tr.camelotKey} (${tr.key})  |  E${tr.energy}/10  |  ${tr.role}  |  MIX: ${tr.transitionStyle} (${tr.transitionBars}B)`;
    });

    const tracksText = [
      `10-TRACK MULTI-PLAYER QUEUE & CAMELOT ROUTING`,
      ``,
      ...trackLines,
    ].join('\n');

    const bridgeLines = opts.insights.slice(0, 9).map((ins, i) => {
      const fromTr = opts.tracks[ins.fromIndex];
      const toTr = opts.tracks[ins.toIndex];
      const pairLabel = `${String(i + 1).padStart(2, '0')}→${String(i + 2).padStart(2, '0')}`;
      const camelotPair = `${fromTr?.camelotKey ?? '?'}→${toTr?.camelotKey ?? '?'}`;
      return `${pairLabel} [${camelotPair} · ${ins.camelotTag} ${ins.harmonicScore}%]: ${ins.recommendedStyle} | ΔBPM ${ins.bpmDelta >= 0 ? '+' : ''}${ins.bpmDelta.toFixed(1)} | ${ins.bassStrategy}`;
    });

    const bridgesText = [
      `HARMONIC TRANSITION BRIDGES & BASS SWAP PLAN`,
      ``,
      ...bridgeLines,
    ].join('\n');

    const makeSlideWithBox = (
      slideId: string,
      boxId: string,
      text: string,
      insertionIndex: number
    ): Record<string, unknown>[] => [
      {
        createSlide: {
          objectId: slideId,
          insertionIndex,
          slideLayoutReference: { predefinedLayout: 'BLANK' },
        },
      },
      {
        createShape: {
          objectId: boxId,
          shapeType: 'TEXT_BOX',
          elementProperties: {
            pageObjectId: slideId,
            size: {
              width: { magnitude: 660, unit: 'PT' },
              height: { magnitude: 360, unit: 'PT' },
            },
            transform: {
              scaleX: 1,
              scaleY: 1,
              translateX: 30,
              translateY: 24,
              unit: 'PT',
            },
          },
        },
      },
      {
        insertText: {
          objectId: boxId,
          insertionIndex: 0,
          text,
        },
      },
    ];

    const requests: Record<string, unknown>[] = [
      ...makeSlideWithBox(slide1Id, slide1BoxId, coverText, 0),
      ...makeSlideWithBox(slide2Id, slide2BoxId, tracksText, 1),
      ...makeSlideWithBox(slide3Id, slide3BoxId, bridgesText, 2),
    ];

    for (const oldId of existingSlideIdsToDelete) {
      requests.push({
        deleteObject: {
          objectId: oldId,
        },
      });
    }

    return requests;
  }

  private parsePresentationSummary(
    data: SlidesApiPresentation
  ): SlidePresentationSummary {
    const slides: SlidePageSummary[] = (data.slides ?? []).map((slide, idx) => {
      const lines: string[] = [];
      for (const el of slide.pageElements ?? []) {
        const textEls = el.shape?.text?.textElements ?? [];
        const raw = textEls
          .map((te) => te.textRun?.content ?? '')
          .join('')
          .trim();
        if (raw) {
          for (const line of raw.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed) lines.push(trimmed);
          }
        }
      }
      const title = lines[0] || `Slide ${idx + 1}`;
      return {
        index: idx + 1,
        objectId: slide.objectId,
        title,
        lines: lines.slice(1),
      };
    });

    return {
      presentationId: data.presentationId,
      title: data.title || 'ARTSS DJ Set Presentation',
      url: `https://docs.google.com/presentation/d/${data.presentationId}/edit`,
      slideCount: slides.length,
      slides,
    };
  }

  public async getPresentationSummary(
    presentationId: string
  ): Promise<SlidePresentationSummary> {
    this.state.isLoadingSlideDeck = true;
    this.state.errorMessage = null;
    this.notify();

    try {
      const res = await this.authorizedFetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}`
      );
      const data = (await res.json()) as SlidesApiPresentation;
      const summary = this.parsePresentationSummary(data);
      this.state.activeSlideDeck = summary;
      this.state.statusMessage = `Loaded Google Slides presentation "${summary.title}" (${summary.slideCount} slides).`;
      return summary;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to load Google Slides presentation.';
      this.state.errorMessage = msg;
      throw err;
    } finally {
      this.state.isLoadingSlideDeck = false;
      this.notify();
    }
  }

  public async createDjSetPresentation(opts: {
    title: string;
    tracks: SetTrackItem[];
    insights: SetTransitionInsight[];
    decks: Record<DeckId, DeckRuntimeState>;
  }): Promise<SlidePresentationSummary> {
    this.state.isBusy = true;
    this.state.errorMessage = null;
    this.state.statusMessage = `Creating Google Slides presentation "${opts.title}"…`;
    this.notify();

    try {
      const folderId = await this.ensureCockpitFolder();

      // 1. Create presentation via Google Slides API
      const createRes = await this.authorizedFetch(
        'https://slides.googleapis.com/v1/presentations',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: opts.title }),
        }
      );
      const created = (await createRes.json()) as SlidesApiPresentation;
      const presentationId = created.presentationId;
      const defaultSlideIds = (created.slides ?? [])
        .map((s) => s.objectId)
        .filter(Boolean);

      // 2. Tag presentation and link it inside the Spectral Cockpit folder on Google Drive
      await this.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(presentationId)}?addParents=${encodeURIComponent(folderId)}&fields=id`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appProperties: {
              cockpitType: 'slides_deck',
              bpm: String(Math.round(opts.decks.A.bpm)),
              key: `${opts.decks.A.camelotKey}/${opts.decks.B.camelotKey}`,
            },
          }),
        }
      ).catch(() => {
        // Non-fatal if addParents is skipped
      });

      // 3. Populate 3 structured DJ Set slides via presentations.batchUpdate
      const requests = this.buildSlideBatchRequests(opts, defaultSlideIds);
      await this.authorizedFetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}:batchUpdate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requests }),
        }
      );

      // 4. Fetch final presentation details and refresh Drive file list
      const summary = await this.getPresentationSummary(presentationId);
      await this.refreshFiles();
      this.state.statusMessage = `Exported DJ Set to Google Slides: "${summary.title}".`;
      return summary;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to create Google Slides presentation.';
      this.state.errorMessage = msg;
      throw err;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async updateDjSetPresentation(
    presentationId: string,
    opts: {
      title: string;
      tracks: SetTrackItem[];
      insights: SetTransitionInsight[];
      decks: Record<DeckId, DeckRuntimeState>;
    }
  ): Promise<SlidePresentationSummary> {
    this.state.isBusy = true;
    this.state.errorMessage = null;
    this.state.statusMessage = `Updating Google Slides presentation "${opts.title}"…`;
    this.notify();

    try {
      const getRes = await this.authorizedFetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}`
      );
      const current = (await getRes.json()) as SlidesApiPresentation;
      const existingSlideIds = (current.slides ?? [])
        .map((s) => s.objectId)
        .filter(Boolean);

      const requests = this.buildSlideBatchRequests(opts, existingSlideIds);
      await this.authorizedFetch(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}:batchUpdate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requests }),
        }
      );

      const summary = await this.getPresentationSummary(presentationId);
      await this.refreshFiles();
      this.state.statusMessage = `Updated Google Slides presentation "${summary.title}".`;
      return summary;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to update Google Slides presentation.';
      this.state.errorMessage = msg;
      throw err;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }
}

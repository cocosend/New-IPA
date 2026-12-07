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
  DriveFileItem,
  DriveItemCategory,
  DriveScopeFilter,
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
  statusMessage: string;
  errorMessage: string | null;
  cockpitFolderId: string | null;
  scopeFilter: DriveScopeFilter;
  categoryFilter: DriveItemCategory;
  searchQuery: string;
  files: DriveFileItem[];
}

type DriveListener = (state: DriveServiceState) => void;

const COCKPIT_FOLDER_NAME = 'Spectral Cockpit';

export class GoogleDriveService {
  public state: DriveServiceState = {
    user: null,
    needsAuth: true,
    isSigningIn: false,
    isLoadingFiles: false,
    isBusy: false,
    statusMessage: 'Connect Google Drive to browse cloud tracks, save patterns, and upload recorded mixes.',
    errorMessage: null,
    cockpitFolderId: null,
    scopeFilter: 'COCKPIT_FOLDER',
    categoryFilter: 'ALL',
    searchQuery: '',
    files: [],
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
    this.state.statusMessage = 'Authenticating with Google Drive…';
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
      this.state.statusMessage = 'Connected to Google Drive. Ensuring Spectral Cockpit folder…';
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
    this.state.errorMessage = null;
    this.state.statusMessage = 'Signed out of Google Drive.';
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

  private async authorizedFetch(
    url: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const token = await getAccessToken();
    if (!token) {
      this.state.needsAuth = true;
      this.notify();
      throw new Error('Google Drive access token unavailable. Please sign in.');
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
        errBody?.error?.message || `Google Drive API returned ${res.status}`;
      throw new Error(apiMsg);
    }
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const apiMsg =
        errBody?.error?.message || `Google Drive request failed (${res.status})`;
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

      if (this.state.scopeFilter === 'COCKPIT_FOLDER') {
        clauses.push(`'${folderId}' in parents`);
      } else {
        // When browsing all of Google Drive, show audio files + Spectral Cockpit items
        clauses.push(
          `(mimeType contains 'audio/' or '${folderId}' in parents or name contains '.cockpit.json' or name contains '.mp3' or name contains '.wav' or name contains '.flac' or name contains '.m4a' or name contains '.ogg')`
        );
      }

      const cat = this.state.categoryFilter;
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
      }

      const search = this.state.searchQuery.trim().replace(/'/g, "\\'");
      if (search) {
        clauses.push(`name contains '${search}'`);
      }

      const q = encodeURIComponent(clauses.join(' and '));
      const fields = encodeURIComponent(
        'files(id,name,mimeType,size,modifiedTime,appProperties)'
      );
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=50`;

      const res = await this.authorizedFetch(url);
      const data = (await res.json()) as { files?: DriveFileItem[] };
      this.state.files = (data.files ?? []).filter(
        (f) => f.mimeType !== 'application/vnd.google-apps.folder'
      );
      this.state.statusMessage =
        this.state.files.length > 0
          ? `Loaded ${this.state.files.length} item(s) from Google Drive.`
          : this.state.scopeFilter === 'COCKPIT_FOLDER'
            ? 'Your Spectral Cockpit folder is ready. Upload a track, save a Builder pattern, or switch to ALL DRIVE AUDIO.'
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
        ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(opts.existingFileId)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,appProperties`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,appProperties';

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
}

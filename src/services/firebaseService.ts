import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Initialize shared Firebase App & named Firestore Enterprise database
const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

// Verbatim blueprint constraints synchronized with firebase-blueprint.json & firestore.rules
const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const MAX_ID_LEN = 128;
const MAX_DISPLAY_NAME_LEN = 100;
const MAX_NAME_LEN = 120;
const MAX_TRACK_TITLE_LEN = 140;
const MAX_KEY_LEN = 24;
const MAX_THEME_LEN = 40;
const MAX_LANE_STEPS = 64;

export type EdjSkinId =
  | 'pure-white'
  | 'cyber-milk'
  | 'warm-milk'
  | 'midnight-violet'
  | 'gold-vinyl'
  | 'chrome-v4'
  | 'diamond-mint';

const VALID_SKINS: ReadonlySet<string> = new Set<EdjSkinId>([
  'pure-white',
  'cyber-milk',
  'warm-milk',
  'midnight-violet',
  'gold-vinyl',
  'chrome-v4',
  'diamond-mint',
]);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export interface CloudUserProfile {
  uid: string;
  displayName: string;
  preferredSkin: EdjSkinId;
  preferredTheme: string;
  lang: 'ru' | 'en';
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudStudioSession {
  id: string;
  ownerId: string;
  name: string;
  deckATitle: string;
  deckABpm: number;
  deckAKey: string;
  deckBTitle: string;
  deckBBpm: number;
  deckBKey: string;
  crossfader: number;
  skin: EdjSkinId;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudDrumPreset {
  id: string;
  ownerId: string;
  name: string;
  styleIndex: number;
  stepCount: 16 | 32 | 64;
  swingPercent: number;
  routedToA: boolean;
  routedToB: boolean;
  lane0: number[];
  lane1: number[];
  lane2: number[];
  lane3: number[];
  lane4: number[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface FirebaseCloudState {
  authReady: boolean;
  user: User | null;
  profile: CloudUserProfile | null;
  sessions: CloudStudioSession[];
  presets: CloudDrumPreset[];
  isBusy: boolean;
  lastError: string | null;
}

type CloudListener = (state: FirebaseCloudState) => void;

function sanitizeString(value: string, fallback: string, maxLen: number): string {
  const trimmed = (value || '').trim();
  const safe = trimmed.length > 0 ? trimmed : fallback;
  return safe.slice(0, maxLen);
}

function sanitizeSkin(skin: string): EdjSkinId {
  return VALID_SKINS.has(skin) ? (skin as EdjSkinId) : 'cyber-milk';
}

function sanitizeLang(lang: string): 'ru' | 'en' {
  return lang === 'en' ? 'en' : 'ru';
}

function sanitizeBpm(bpm: number): number {
  const num = Number.isFinite(bpm) ? bpm : 124;
  return Math.max(40, Math.min(240, Math.round(num * 10) / 10));
}

function sanitizeDocId(prefix: string): string {
  const raw = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_ID_LEN);
  return ID_PATTERN.test(cleaned) ? cleaned : `${prefix}_${Date.now()}`;
}

function sanitizeLane(lane: number[] | undefined, stepCount: number): number[] {
  const count = Math.max(1, Math.min(MAX_LANE_STEPS, stepCount));
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const v = lane && Number.isFinite(lane[i]) ? Number(lane[i]) : 0;
    out.push(Math.max(0, Math.min(1, Math.round(v * 100) / 100)));
  }
  return out;
}

export class FirebaseCloudService {
  public state: FirebaseCloudState = {
    authReady: false,
    user: null,
    profile: null,
    sessions: [],
    presets: [],
    isBusy: false,
    lastError: null,
  };

  private listeners = new Set<CloudListener>();
  private profileSaveTimer: number | null = null;
  private lastSavedProfileSig = '';
  private unsubscribeAuth: (() => void) | null = null;

  constructor() {
    this.unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      this.state.authReady = true;
      this.state.user = user;
      if (!user) {
        this.state.profile = null;
        this.state.sessions = [];
        this.state.presets = [];
        this.lastSavedProfileSig = '';
        this.notify();
        return;
      }
      this.notify();
      void this.hydrateUserCloudData();
    });
  }

  public dispose(): void {
    if (this.unsubscribeAuth) {
      this.unsubscribeAuth();
      this.unsubscribeAuth = null;
    }
    if (this.profileSaveTimer !== null) {
      window.clearTimeout(this.profileSaveTimer);
      this.profileSaveTimer = null;
    }
  }

  public subscribe(listener: CloudListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  public async signIn(): Promise<User | null> {
    this.state.isBusy = true;
    this.state.lastError = null;
    this.notify();
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      return result.user;
    } catch (error: unknown) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code ?? '')
          : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null;
      }
      this.state.lastError =
        error instanceof Error ? error.message : 'Google Sign-In failed.';
      throw error;
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async signOutUser(): Promise<void> {
    this.state.isBusy = true;
    this.notify();
    try {
      await signOut(auth);
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async hydrateUserCloudData(): Promise<void> {
    const user = auth.currentUser;
    if (!this.state.authReady || !user) return;

    this.state.isBusy = true;
    this.state.lastError = null;
    this.notify();

    try {
      const [profile, sessions, presets] = await Promise.all([
        this.loadUserProfile(),
        this.listStudioSessions(),
        this.listDrumPresets(),
      ]);
      this.state.profile = profile;
      this.state.sessions = sessions;
      this.state.presets = presets;
    } catch (error: unknown) {
      this.state.lastError =
        error instanceof Error ? error.message : 'Cloud sync error.';
    } finally {
      this.state.isBusy = false;
      this.notify();
    }
  }

  public async loadUserProfile(): Promise<CloudUserProfile | null> {
    const user = auth.currentUser;
    if (!user || !ID_PATTERN.test(user.uid)) return null;
    const path = `users/${user.uid}`;
    try {
      const snap = await getDoc(doc(db, 'users', user.uid));
      if (!snap.exists()) return null;
      const data = snap.data() as CloudUserProfile;
      this.lastSavedProfileSig = `${data.preferredSkin}|${data.preferredTheme}|${data.lang}`;
      return data;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  public scheduleProfileSync(prefs: {
    preferredSkin: EdjSkinId;
    preferredTheme: string;
    lang: 'ru' | 'en';
  }): void {
    const user = auth.currentUser;
    if (!user || !user.emailVerified) return;

    const skin = sanitizeSkin(prefs.preferredSkin);
    const theme = sanitizeString(prefs.preferredTheme, 'obsidian', MAX_THEME_LEN);
    const lang = sanitizeLang(prefs.lang);
    const sig = `${skin}|${theme}|${lang}`;
    if (sig === this.lastSavedProfileSig) return;

    if (this.profileSaveTimer !== null) {
      window.clearTimeout(this.profileSaveTimer);
    }
    this.profileSaveTimer = window.setTimeout(() => {
      this.profileSaveTimer = null;
      void this.saveUserProfile({ preferredSkin: skin, preferredTheme: theme, lang }).catch(
        () => {
          // Structured error already logged by handleFirestoreError
        }
      );
    }, 1200);
  }

  public async saveUserProfile(prefs: {
    preferredSkin: EdjSkinId;
    preferredTheme: string;
    lang: 'ru' | 'en';
  }): Promise<void> {
    const user = auth.currentUser;
    if (!user || !ID_PATTERN.test(user.uid)) return;
    const path = `users/${user.uid}`;
    const ref = doc(db, 'users', user.uid);
    const displayName = sanitizeString(
      user.displayName || user.email?.split('@')[0] || 'ARTSS DJ',
      'ARTSS DJ',
      MAX_DISPLAY_NAME_LEN
    );
    const preferredSkin = sanitizeSkin(prefs.preferredSkin);
    const preferredTheme = sanitizeString(prefs.preferredTheme, 'obsidian', MAX_THEME_LEN);
    const lang = sanitizeLang(prefs.lang);

    try {
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        await updateDoc(ref, {
          displayName,
          preferredSkin,
          preferredTheme,
          lang,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          uid: user.uid,
          displayName,
          preferredSkin,
          preferredTheme,
          lang,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      this.lastSavedProfileSig = `${preferredSkin}|${preferredTheme}|${lang}`;
      this.state.profile = {
        uid: user.uid,
        displayName,
        preferredSkin,
        preferredTheme,
        lang,
      };
      this.notify();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  public async listStudioSessions(): Promise<CloudStudioSession[]> {
    const user = auth.currentUser;
    if (!user) return [];
    const path = 'studioSessions';
    try {
      const q = query(
        collection(db, path),
        where('ownerId', '==', user.uid),
        limit(50)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CloudStudioSession, 'id'>),
      }));
      list.sort(
        (a, b) =>
          (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0)
      );
      this.state.sessions = list;
      this.notify();
      return list;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  public async saveStudioSession(input: {
    name: string;
    deckATitle: string;
    deckABpm: number;
    deckAKey: string;
    deckBTitle: string;
    deckBBpm: number;
    deckBKey: string;
    crossfader: number;
    skin: EdjSkinId;
  }): Promise<CloudStudioSession> {
    const user = auth.currentUser;
    if (!user) {
      throw new Error('Sign in with Google to save cloud sessions.');
    }
    const id = sanitizeDocId('sess');
    const path = `studioSessions/${id}`;
    const payload = {
      ownerId: user.uid,
      name: sanitizeString(input.name, 'ARTSS Live Session', MAX_NAME_LEN),
      deckATitle: sanitizeString(input.deckATitle, 'Deck A Track', MAX_TRACK_TITLE_LEN),
      deckABpm: sanitizeBpm(input.deckABpm),
      deckAKey: sanitizeString(input.deckAKey, '8A', MAX_KEY_LEN),
      deckBTitle: sanitizeString(input.deckBTitle, 'Deck B Track', MAX_TRACK_TITLE_LEN),
      deckBBpm: sanitizeBpm(input.deckBBpm),
      deckBKey: sanitizeString(input.deckBKey, '8A', MAX_KEY_LEN),
      crossfader: Math.max(0, Math.min(1, Number.isFinite(input.crossfader) ? input.crossfader : 0.5)),
      skin: sanitizeSkin(input.skin),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'studioSessions', id), payload);
      const saved: CloudStudioSession = {
        id,
        ownerId: payload.ownerId,
        name: payload.name,
        deckATitle: payload.deckATitle,
        deckABpm: payload.deckABpm,
        deckAKey: payload.deckAKey,
        deckBTitle: payload.deckBTitle,
        deckBBpm: payload.deckBBpm,
        deckBKey: payload.deckBKey,
        crossfader: payload.crossfader,
        skin: payload.skin,
      };
      this.state.sessions = [saved, ...this.state.sessions].slice(0, 50);
      this.notify();
      return saved;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  public async deleteStudioSession(sessionId: string): Promise<void> {
    const user = auth.currentUser;
    if (!user || !ID_PATTERN.test(sessionId)) return;
    const path = `studioSessions/${sessionId}`;
    try {
      await deleteDoc(doc(db, 'studioSessions', sessionId));
      this.state.sessions = this.state.sessions.filter((s) => s.id !== sessionId);
      this.notify();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  public async listDrumPresets(): Promise<CloudDrumPreset[]> {
    const user = auth.currentUser;
    if (!user) return [];
    const path = 'drumPresets';
    try {
      const q = query(
        collection(db, path),
        where('ownerId', '==', user.uid),
        limit(50)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CloudDrumPreset, 'id'>),
      }));
      list.sort(
        (a, b) =>
          (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0)
      );
      this.state.presets = list;
      this.notify();
      return list;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  public async saveDrumPreset(input: {
    name: string;
    styleIndex: number;
    stepCount: 16 | 32 | 64;
    swingPercent: number;
    routedToA: boolean;
    routedToB: boolean;
    pattern: number[][];
  }): Promise<CloudDrumPreset> {
    const user = auth.currentUser;
    if (!user) {
      throw new Error('Sign in with Google to save cloud drum presets.');
    }
    const id = sanitizeDocId('drum');
    const path = `drumPresets/${id}`;
    const validSteps: 16 | 32 | 64 =
      input.stepCount === 32 || input.stepCount === 64 ? input.stepCount : 16;

    const payload = {
      ownerId: user.uid,
      name: sanitizeString(input.name, 'ARTSS Drum Pattern', MAX_NAME_LEN),
      styleIndex: Math.max(0, Math.min(32, Math.round(input.styleIndex || 0))),
      stepCount: validSteps,
      swingPercent: Math.max(0, Math.min(65, Math.round(input.swingPercent || 0))),
      routedToA: Boolean(input.routedToA),
      routedToB: Boolean(input.routedToB),
      lane0: sanitizeLane(input.pattern[0], validSteps),
      lane1: sanitizeLane(input.pattern[1], validSteps),
      lane2: sanitizeLane(input.pattern[2], validSteps),
      lane3: sanitizeLane(input.pattern[3], validSteps),
      lane4: sanitizeLane(input.pattern[4], validSteps),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'drumPresets', id), payload);
      const saved: CloudDrumPreset = {
        id,
        ownerId: payload.ownerId,
        name: payload.name,
        styleIndex: payload.styleIndex,
        stepCount: payload.stepCount,
        swingPercent: payload.swingPercent,
        routedToA: payload.routedToA,
        routedToB: payload.routedToB,
        lane0: payload.lane0,
        lane1: payload.lane1,
        lane2: payload.lane2,
        lane3: payload.lane3,
        lane4: payload.lane4,
      };
      this.state.presets = [saved, ...this.state.presets].slice(0, 50);
      this.notify();
      return saved;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  public async deleteDrumPreset(presetId: string): Promise<void> {
    const user = auth.currentUser;
    if (!user || !ID_PATTERN.test(presetId)) return;
    const path = `drumPresets/${presetId}`;
    try {
      await deleteDoc(doc(db, 'drumPresets', presetId));
      this.state.presets = this.state.presets.filter((p) => p.id !== presetId);
      this.notify();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

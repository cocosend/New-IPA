import { calculateDJFilterState } from '../audio/beatwaveSynth';
import { DjReleaseEngine } from '../audio/DjReleaseEngine';
import { evaluateHarmonicPair } from '../automix/HarmonicEngine';
import { VisualBridge } from './VisualBridge';
import { PwaManager, PwaStatusSnapshot } from './PwaManager';
import { LocalCrateService } from '../services/localCrateService';
import {
  MIDI_LEARN_TARGETS,
  MIDI_PROFILES,
  MidiControllerProfileId,
  MidiService,
} from '../services/midiService';
import {
  ActiveFxName,
  AutoMixMode,
  CrossfaderCurve,
  DeckId,
  DjEngineState,
  JogFeelPreset,
  KeyLockMode,
  LocalCrateState,
  MasterSoundProfile,
  MidiRuntimeState,
  StemName,
  TransitionMacroId,
} from '../types';
import {
  getSkinSpec,
  HARDWARE_SKINS,
  HardwareSkinId,
  HardwareSkinSpec,
  loadSavedSkin,
  saveSkin,
} from './jogPlatterEngine';
import { performanceGuard } from '../core/PerformanceGuard';
import { DeckRgbWaveformRenderer } from './OffscreenWaveformCache';
import {
  FxXyPadRenderer,
  MixAutoPlanCanvasRenderer,
} from './spectralWaveRenderer';
import { RenderScheduler } from './RenderScheduler';
import { VisualPhysicsEngine, type VisualPhysicsInput } from './VisualPhysics';
import { JogSkinManager } from './skins/JogSkinManager';
import {
  JOG_GALLERY_SKINS,
  SKIN_PRESET_IDS,
  getGallerySkinById,
  type JogGallerySkinCategory,
} from './skins/jogSkinFormat';
import type { JogSkinPresetId, JogSkinTarget } from './skins/jogSkinTypes';
import {
  NativeJogBridge,
  type NativeJogDeckRect,
  type NativeJogTelemetryEvent,
} from '../platform/NativeJogBridge';
import {
  JOG_FEEL_PRESET_IDS,
  beginRimTouch,
  beginVinylTouch,
  createJogPhysicsState,
  endRimTouch,
  endVinylTouch,
  setJogPhysicsPreset,
  stepJogPhysics,
  updateRimTouch,
  updateVinylTouch,
  type JogPhysicsState,
} from './jog/jogKinematics';
import {
  JogWheelRenderer,
  SharedJogOverlayCache,
  createJogRenderParams,
  type Overlay2DContextLike,
} from './jog/JogWheelRenderer';
import { JogTouchController } from './jog/JogTouchController';
import {
  applyPlatformClasses,
  detectPlatformProfile,
  type PlatformProfile,
} from './platform/platformProfile';
import { HapticsService } from './platform/HapticsService';
import { ProMotionTouchBoost, acquireJogCanvasContext } from './platform/ProMotionTouchBoost';
import { NativeBridgeBootstrap } from '../platform/NativeBridgeBootstrap';
import {
  detectDefaultLocale,
  t,
  type AppLocale,
  type TranslationKey,
} from './i18n/translations';
import {
  extractSmartHooks,
  formatSmartHookLabel,
  selectActiveSmartHook,
  type SmartHookPoint,
} from '../automix/AutoHookSuggester';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import {
  STREAMING_GENRE_PRESETS,
  STREAMING_PROVIDERS,
  StreamingCatalogService,
  extractYouTubePlaylistId,
  type StreamingFilterId,
  type StreamingPlaylistPayload,
  type StreamingPlaylistSummary,
  type StreamingTrackItem,
} from '../services/StreamingCatalogService';
import { wasmDspKernel } from '../audio/wasm/WasmDspKernel';
import {
  SAMPLER_PACKS,
  SMART_FX_PADS,
  StudioSamplerSynth,
  type SamplerPadDef,
  type SmartFxPadId,
} from '../audio/StudioSamplerSynth';

declare const __BUILD_META__:
  | {
      readonly version: string;
      readonly builtAt: string;
      readonly releaseTag: string;
      readonly iosNativeBuild: boolean;
    }
  | undefined;

type MobileTab = 'DECKS' | 'MIX' | 'SAMPLER' | 'AUTO';
type DesktopCenterTab = 'MIX' | 'SAMPLER' | 'FX' | 'AUTO';
type DeckFocusView = 'A' | 'AB' | 'B';
type PadCarouselMode = 'LOOPS' | 'CUES' | 'FX';
type MixSubMode = 'EQ' | 'FX';
type ActiveDrawer = 'crate' | 'setup' | 'queue' | null;
type SetupTab = 'skins' | 'automix' | 'midi';

const LOOP_SIZES: { beats: number; label: string }[] = [
  { beats: 0.25, label: '1/4' },
  { beats: 0.5, label: '1/2' },
  { beats: 1, label: '1' },
  { beats: 2, label: '2' },
  { beats: 4, label: '4' },
  { beats: 8, label: '8' },
];

const HOT_CUE_COLORS = ['#48E5FA', '#22D97F', '#FFB424', '#D966FF'];

const STEM_DEFS: { id: StemName; label: string; color: string }[] = [
  { id: 'drums', label: 'DRUMS', color: '#FF5A5F' },
  { id: 'bass', label: 'BASS', color: '#FF8C24' },
  { id: 'vocals', label: 'VOCALS', color: '#B398FF' },
  { id: 'music', label: 'MUSIC', color: '#48E5FA' },
];

const MASTER_SOUND_PROFILE_DEFS: { id: MasterSoundProfile; label: string; sub: string }[] = [
  { id: 'flat', label: 'FLAT', sub: 'Linear' },
  { id: 'warm', label: 'WARM', sub: 'Analog' },
  { id: 'punch', label: 'PUNCH', sub: 'Club' },
];

const CROSSFADER_CURVE_DEFS: { id: CrossfaderCurve; label: string; sub: string }[] = [
  { id: 'blend', label: 'BLEND', sub: 'Constant' },
  { id: 'linear', label: 'LINEAR', sub: 'Smooth' },
  { id: 'cut', label: 'CUT', sub: 'Scratch' },
];

const KEY_LOCK_MODE_DEFS: { id: KeyLockMode; label: string; sub: string }[] = [
  { id: 'AUTO', label: 'AUTO', sub: 'WSOLA Lock' },
  { id: 'OFF', label: 'OFF', sub: '0 ms Bypass' },
];

const FX_ITEMS: { id: Exclude<ActiveFxName, null>; label: string }[] = [
  { id: 'echo', label: 'ECHO' },
  { id: 'riser', label: 'RISER' },
  { id: 'phaser', label: 'PHASER' },
  { id: 'gate', label: 'GATE' },
  { id: 'flanger', label: 'FLANGER' },
  { id: 'crush', label: 'CRUSH' },
];

const MIXAUTO_MODES: { id: AutoMixMode; shortLabel: string; sub: string; label: string; tag: string; desc: string }[] = [
  {
    id: 'AUTO',
    shortLabel: 'AUTO',
    sub: 'SMART',
    label: 'AUTO PLANNER',
    tag: 'ADAPTIVE · 8–32B',
    desc: 'Deterministically picks Club Swap, Harmonic Flow, or Tension Exit from ΔBPM, Camelot key, vocals & phrase runway.',
  },
  {
    id: 'CLUB_SWAP',
    shortLabel: 'CLUB',
    sub: '16B SWAP',
    label: 'CLUB SWAP',
    tag: '16B · BAR-9 SWAP',
    desc: 'Phrase-locked blend: B enters Bar 1 with Low killed, Mid carved, surgical LR24 Bass Swap on Bar 9, HPF exit.',
  },
  {
    id: 'HARMONIC_FLOW',
    shortLabel: 'FLOW',
    sub: '32B GLIDE',
    label: 'HARMONIC FLOW',
    tag: '32B · S-CURVE',
    desc: 'Extended melodic blend with C2 S-curve tempo glide, cross-sculpted Mid pocket & Bar 17/25 Bass Swap.',
  },
  {
    id: 'TENSION_EXIT',
    shortLabel: 'EXIT',
    sub: '8B DROP',
    label: 'TENSION EXIT',
    tag: '8B · HPF + DUB',
    desc: 'High-contrast exit with resonant HPF sweep & tempo-synced Dub Delay into clean full-body Bar-1 entry.',
  },
];

const TRANSITION_MACROS: {
  id: Exclude<TransitionMacroId, null>;
  label: string;
  sub: string;
}[] = [
  { id: 'echo_out', label: 'ECHO OUT', sub: '3/16 WASH' },
  { id: 'filter_sweep', label: 'FILTER', sub: 'HPF AIR' },
  { id: 'vinyl_brake', label: 'VINYL', sub: 'BRAKE' },
];

const VU_SCALE_LABELS = ['+6', '0', '-6', '-12', '-18', '-24'];

// Step 8: Precomputed CSS string lookup tables (ZERO per-frame string allocation in hot paths)
const CSS_Q32_STRINGS: readonly string[] = Array.from({ length: 33 }, (_, i) => (i / 32).toFixed(3));
const PCT_INT_STRINGS: readonly string[] = Array.from({ length: 101 }, (_, i) => `${i}%`);
const SCALE_X_STRINGS: readonly string[] = Array.from(
  { length: 101 },
  (_, i) => `scaleX(${(i * 0.01).toFixed(2)})`
);

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function gainToDb(gain: number): string {
  if (gain <= 0.005) return '-∞ dB';
  const db = 20 * Math.log10(gain);
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export class DjReleaseUI {
  private engine: DjReleaseEngine;
  private visualBridge: VisualBridge;
  private midi: MidiService;
  private crate: LocalCrateService;
  private root: HTMLElement;

  private mobileTab: MobileTab = 'DECKS';
  private desktopCenterTab: DesktopCenterTab = 'MIX';
  private deckView: DeckFocusView = 'AB';
  private carouselOpen = false;
  private carouselMode: PadCarouselMode = 'LOOPS';
  private carouselDeck: DeckId = 'A';
  private deskPadOpen: Record<DeckId, 'LOOPS' | 'CUES' | 'MACROS' | null> = { A: null, B: null };
  private mixSubMode: MixSubMode = 'EQ';
  private stemDeck: DeckId = 'A';
  private crateTargetDeck: DeckId = 'A';
  private activeDrawer: ActiveDrawer = null;
  private setupTab: SetupTab = 'skins';
  private readonly streaming = new StreamingCatalogService();
  private crateTab: 'local' | 'streaming' = 'local';
  private streamSubTab: 'search' | 'liked' | 'playlists' = 'search';
  private streamFilter: StreamingFilterId = 'all';
  private streamQuery = '';
  private streamPlaylistInput = '';
  private streamResults: StreamingTrackItem[] = [];
  private streamActivePlaylist: StreamingPlaylistPayload | null = null;
  private streamYtLikedTracks: StreamingTrackItem[] = [];
  private streamYtUserPlaylists: StreamingPlaylistSummary[] = [];
  private streamLoading = false;
  private streamError: string | null = null;
  private streamAccountsOpen = false;
  private streamSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private streamSearchAbort: AbortController | null = null;
  private streamAuditionAudio: HTMLAudioElement | null = null;
  private streamAuditionId: string | null = null;
  private streamLoadingTrackId: string | null = null;
  private skinId: HardwareSkinId = loadSavedSkin();
  private skin: HardwareSkinSpec = getSkinSpec(this.skinId);

  private engineState: Readonly<DjEngineState>;
  private crateState: LocalCrateState = {
    items: [],
    totalBytes: 0,
    isHydrating: false,
    errorMessage: null,
  };
  private midiState: MidiRuntimeState;

  // Lightweight on-demand canvas renderers (OffscreenCanvas-cached waveforms + 3-layer jogs)
  private mixAutoCanvasRenderer: MixAutoPlanCanvasRenderer | null = null;
  private fxXyRenderer: FxXyPadRenderer | null = null;
  private readonly sharedJogOverlays = new SharedJogOverlayCache();
  private readonly jogWheelRenderer = new JogWheelRenderer(this.sharedJogOverlays);
  private readonly jogPhysics: Record<DeckId, JogPhysicsState> = {
    A: createJogPhysicsState('CLUB'),
    B: createJogPhysicsState('CLUB'),
  };
  private readonly jogRenderParamsScratch = createJogRenderParams();
  private jogCanvases: Record<
    DeckId,
    Array<{
      canvas: HTMLCanvasElement;
      ctx: Overlay2DContextLike | null;
      offscreenCanvas: OffscreenCanvas | null;
      offscreenActive: boolean;
      cssSize: number;
      dpr: number;
      ro: ResizeObserver | null;
    }>
  > = { A: [], B: [] };
  private jogTouchController!: JogTouchController;
  private lastJogFrameMs = 0;
  private lastSentRimBend: Record<DeckId, number> = { A: 0, B: 0 };
  private deckWaveRenderers: Record<DeckId, DeckRgbWaveformRenderer[]> = { A: [], B: [] };

  // Step 15 & 19: Platform Profile, Native Taptic Engine, 0 MB Ambient Diet & 120 Hz ProMotion Touch-Boost
  private readonly platformProfile: PlatformProfile;
  private readonly haptics: HapticsService;
  private readonly proMotionBoost: ProMotionTouchBoost;
  private readonly ambientDprVal = 0;
  private readonly ambientVramMbVal = 0;
  private offscreenJogActive = false;
  private lastBassSwapHapticState = false;
  private lastXfCentered = false;
  private lastPitchZeroed: Record<DeckId, boolean> = { A: false, B: false };
  private readonly nativeBridge: NativeBridgeBootstrap;

  // Step 19: Instant RU / EN Localization & Deterministic Smart Vocal/Phrase Hooks
  private locale: AppLocale = detectDefaultLocale();
  private smartHooks: Record<DeckId, readonly SmartHookPoint[]> = { A: [], B: [] };
  private smartHooksAnalysisRef: Record<DeckId, UnifiedTrackAnalysis | null> = { A: null, B: null };
  private smartHooksRenderedSig: Record<DeckId, string> = { A: '', B: '' };
  private smartHooksHighlightSig: Record<DeckId, string> = { A: '', B: '' };
  private activeLoopedHookId: Record<DeckId, string | null> = { A: null, B: null };

  // Step 8: Centralized Single-rAF RenderScheduler + Critically Damped Visual Physics Engine
  private readonly scheduler: RenderScheduler;
  private readonly visualPhysics = new VisualPhysicsEngine();
  private readonly physicsInputScratch: {
    lowA: number;
    lowB: number;
    midA: number;
    midB: number;
    highA: number;
    highB: number;
    crossfader: number;
    anyActive: boolean;
    mixAutoActive: boolean;
    mixAutoProgress: number;
    isBassSwapPhase: boolean;
    bassSwapDone: boolean;
    targetDeckIsB: boolean;
    tierGain: number;
  } = {
    lowA: 0,
    lowB: 0,
    midA: 0,
    midB: 0,
    highA: 0,
    highB: 0,
    crossfader: 0.5,
    anyActive: false,
    mixAutoActive: false,
    mixAutoProgress: 0,
    isBassSwapPhase: false,
    bassSwapDone: false,
    targetDeckIsB: true,
    tierGain: 1,
  };
  private readonly midiLedPayload: {
    A: {
      isPlaying: boolean;
      isSync: boolean;
      loopBeats: number;
      hasTrack: boolean;
      hotCues: (number | null)[];
    };
    B: {
      isPlaying: boolean;
      isSync: boolean;
      loopBeats: number;
      hasTrack: boolean;
      hotCues: (number | null)[];
    };
  } = {
    A: { isPlaying: false, isSync: false, loopBeats: 0, hasTrack: false, hotCues: [] },
    B: { isPlaying: false, isSync: false, loopBeats: 0, hasTrack: false, hotCues: [] },
  };
  private arAppEl: HTMLElement | null = null;

  private lastPerfTier = '';
  private lastMixPhase = '';
  private hudPhasePipA: HTMLElement | null = null;
  private hudPhasePipB: HTMLElement | null = null;
  private hudPhaseTrack: HTMLElement | null = null;
  private autoModeBtns: HTMLElement[] = [];
  private lastPhaseQ = -9999;
  private diagnosticsOpen = false;
  private lastDiagUpdateMs = 0;

  // Fast-path GPU / DOM references
  private jogTouchFlags: Record<DeckId, boolean> = { A: false, B: false };
  private jogRimFlags: Record<DeckId, boolean> = { A: false, B: false };
  private jogNeedleFlags: Record<DeckId, boolean> = { A: false, B: false };
  private crateSearchQuery = '';

  private vuMasterLSegs: HTMLElement[] = [];
  private vuMasterRSegs: HTMLElement[] = [];
  private vuMixLSegs: HTMLElement[] = [];
  private vuMixRSegs: HTMLElement[] = [];
  private vuChASegs: HTMLElement[] = [];
  private vuChBSegs: HTMLElement[] = [];

  private toastTimer: number | null = null;
  private hudTimer: number | null = null;
  private fileInput: HTMLInputElement;
  private batchFileInput: HTMLInputElement;
  private skinImageInput!: HTMLInputElement;
  private readonly jogSkinManager: JogSkinManager;
  private readonly nativeJogBridge: NativeJogBridge;
  private jogSkinTarget: JogSkinTarget = 'BOTH';
  private activeGallerySkinId: Record<DeckId, string | null> = { A: null, B: null };
  private galleryFilter: 'ALL' | JogGallerySkinCategory = 'ALL';
  private nativeJogTouchActive: Record<DeckId, boolean> = { A: false, B: false };
  private prevDeckHasTrack: Record<DeckId, boolean> = { A: false, B: false };
  private isDesktop = false;
  private lastQueueDrawerSig = '';

  // Cached hot-path DOM elements for 120 FPS zero-query updates
  private bandBars: {
    lowA: HTMLElement[];
    lowB: HTMLElement[];
    midA: HTMLElement[];
    midB: HTMLElement[];
    highA: HTMLElement[];
    highB: HTMLElement[];
    fullA: HTMLElement[];
    fullB: HTMLElement[];
  } = { lowA: [], lowB: [], midA: [], midB: [], highA: [], highB: [], fullA: [], fullB: [] };

  private pitchVals: Record<DeckId, HTMLElement[]> = { A: [], B: [] };
  private pitchThumbs: Record<DeckId, HTMLElement[]> = { A: [], B: [] };
  private pitchFills: Record<DeckId, HTMLElement[]> = { A: [], B: [] };
  private xfDesk: HTMLElement | null = null;
  private xfMob: HTMLElement | null = null;
  private xfGlows: HTMLElement[] = [];
  private carouselOpenBtns: HTMLElement[] = [];
  private carouselDots: HTMLElement[] = [];
  private carouselDeckBtns: HTMLElement[] = [];
  private mobLoopPads: { el: HTMLElement; beats: number }[] = [];
  private mobHotCuePads: (HTMLElement | null)[] = [];
  private mobHotCueTimes: (HTMLElement | null)[] = [];
  private mobHotCueClears: (HTMLElement | null)[] = [];
  private deskPadShells: Record<DeckId, HTMLElement | null> = { A: null, B: null };
  private deskPadToggleBtns: Record<DeckId, HTMLElement[]> = { A: [], B: [] };
  private deskLoopIndicators: Record<DeckId, HTMLElement | null> = { A: null, B: null };
  private deskCueIndicators: Record<DeckId, HTMLElement | null> = { A: null, B: null };
  private deskMacroIndicators: Record<DeckId, HTMLElement | null> = { A: null, B: null };
  private deskSlipBtns: Record<DeckId, HTMLElement | null> = { A: null, B: null };
  private deskLoopPads: Record<DeckId, { el: HTMLElement; beats: number }[]> = { A: [], B: [] };
  private deskHotCuePads: Record<DeckId, (HTMLElement | null)[]> = { A: [], B: [] };
  private deskHotCueTimes: Record<DeckId, (HTMLElement | null)[]> = { A: [], B: [] };
  private deskHotCueClears: Record<DeckId, (HTMLElement | null)[]> = { A: [], B: [] };
  private deskMacroPads: Record<DeckId, { el: HTMLElement; macro: Exclude<TransitionMacroId, null> }[]> = { A: [], B: [] };
  private mobMacroPads: { el: HTMLElement; macro: Exclude<TransitionMacroId, null> }[] = [];
  private masterCompLed: HTMLElement | null = null;
  private stemDeckBtns: HTMLElement[] = [];
  private fxSelectBtns: HTMLElement[] = [];
  private jogShells: Record<DeckId, HTMLElement[]> = { A: [], B: [] };
  private elCache = new Map<string, HTMLElement | null>();
  private lastKnobSigs = new Map<string, string>();
  private lastVolSigs: Record<DeckId, string> = { A: '', B: '' };
  private lastPitchSigs: Record<DeckId, string> = { A: '', B: '' };
  private lastBandSigs: Record<string, number> = {};
  private lastXfSig = '';
  private windowAbort = new AbortController();
  private renderAbort = new AbortController();
  private unsubscribers: Array<() => void> = [];
  private carouselScrollTimer: number | null = null;
  private resizeTimer: number | null = null;
  private midiRimBendTimers: Record<DeckId, number | null> = { A: null, B: null };
  private vuPaintCache = new WeakMap<HTMLElement[], number>();
  private lastDrawerRenderKey = '';
  private readonly pwa: PwaManager;
  private pwaState: PwaStatusSnapshot;
  private vinylStudioOpen = false;
  private activeVinylPreset = 'classic-black';
  private activeWaveformStyle: 'rgb' | 'classic' | 'emerald' | 'crimson' | 'gold' = 'rgb';
  private readonly samplerSynth = new StudioSamplerSynth();
  private samplerSubTab: 'SMART_FX' | 'GRID_FX' | 'SAMPLER' = 'SAMPLER';
  private samplerPackIndex = 0;
  private samplerPage: 1 | 2 = 1;
  private samplerPacksModalOpen = false;
  private activeSmartFx: SmartFxPadId | null = null;

  constructor(engine: DjReleaseEngine) {
    this.engine = engine;
    this.visualBridge = new VisualBridge(engine);
    this.engineState = this.visualBridge.getSnapshot();
    this.pwa = new PwaManager();
    this.pwaState = this.pwa.getSnapshot();
    this.platformProfile = detectPlatformProfile();
    this.unsubscribers.push(
      applyPlatformClasses(
        typeof document !== 'undefined' ? document.documentElement : null,
        this.platformProfile
      )
    );
    this.haptics = new HapticsService({
      initialEnabled: this.engineState.hapticsEnabled,
      supportsTaptic: this.platformProfile.supportsTaptic,
    });
    this.proMotionBoost = new ProMotionTouchBoost({
      eligible: this.platformProfile.proMotionTouchBoostEligible,
      initialTier: performanceGuard.tier,
      initialHidden: typeof document !== 'undefined' ? document.hidden : false,
      mountMicroTrigger: true,
    });
    this.scheduler = new RenderScheduler({
      onAudioInterpolatedFrame: (ctx) => this.renderAudioInterpolatedFrame(ctx.nowMs),
      onHalfFrame: (nowMs) => this.renderJogHalfFrame(nowMs),
      onPhysicsFrame: (ctx) => this.renderPhysicsFrame(ctx.dtSec),
      onDomTelemetryFrame: () => this.renderDomTelemetryFrame(),
    });
    this.scheduler.attachProMotionBoost(this.proMotionBoost);
    this.engine.registerHapticsDiagnosticsProvider(() => this.haptics.getDiagnostics());
    this.engine.registerGpuProfileDiagnosticsProvider(() => ({
      platformClass: this.platformProfile.platformClass,
      ambientDpr: this.ambientDprVal,
      ambientVramMb: this.ambientVramMbVal,
      proMotionBoostEligible: this.proMotionBoost.eligible,
      proMotionBoostActive: this.proMotionBoost.isActive,
      offscreenJogActive: this.offscreenJogActive,
    }));
    this.nativeBridge = new NativeBridgeBootstrap({
      audioSessionCallbacks: {
        onPauseRequired: () => {
          if (this.engineState.decks.A.isPlaying) this.engine.pauseDeck('A');
          if (this.engineState.decks.B.isPlaying) this.engine.pauseDeck('B');
        },
        onResumeSuggested: () => {
          void this.engine.initAudio();
        },
        onMediaServicesReset: () => {
          void this.engine.initAudio();
        },
      },
      mediaSessionCallbacks: {
        onPlay: () => {
          const target: DeckId = this.engineState.decks.A.hasTrack ? 'A' : 'B';
          if (this.engineState.decks[target].hasTrack && !this.engineState.decks[target].isPlaying) {
            void this.nativeBridge.audioSession.beginIosAudioPlaybackPrep().then(() => {
              void this.engine.playDeck(target);
            });
          }
        },
        onPause: () => {
          if (this.engineState.decks.A.isPlaying) this.engine.pauseDeck('A');
          if (this.engineState.decks.B.isPlaying) this.engine.pauseDeck('B');
        },
        onNext: () => {
          this.engine.triggerNextAutoMixNow();
        },
        onPrev: () => {
          const target: DeckId = this.engineState.decks.A.isPlaying ? 'A' : 'B';
          if (this.engineState.decks[target].hasTrack) this.engine.cueDeck(target);
        },
      },
      registerNativeRecorderSinkFactory: (factory) => {
        this.engine.registerNativeRecorderSinkFactory(factory);
      },
      onCrateTracksUpdated: (folderName, tracks) => {
        if (this.activeDrawer === 'queue') {
          this.renderDrawerBody();
        }
        if (folderName && tracks.length > 0) {
          this.showToast(`${folderName} · ${tracks.length} tracks linked`);
        }
      },
    });
    this.engine.registerNativeBridgeDiagnosticsProvider(() => this.nativeBridge.getDiagnostics());

    const existing = document.getElementById('app');
    if (existing) {
      this.root = existing;
    } else {
      this.root = document.createElement('div');
      this.root.id = 'app';
      document.body.appendChild(this.root);
    }

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'audio/*,.wav,.mp3,.flac,.m4a,.ogg,.aac';
    this.fileInput.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0.001;pointer-events:none;';
    document.body.appendChild(this.fileInput);
    this.fileInput.addEventListener(
      'change',
      () => {
        const file = this.fileInput.files?.[0];
        if (file) {
          void this.handleFileImport(this.crateTargetDeck, file);
        }
        this.fileInput.value = '';
      },
      { signal: this.windowAbort.signal }
    );

    this.batchFileInput = document.createElement('input');
    this.batchFileInput.type = 'file';
    this.batchFileInput.multiple = true;
    this.batchFileInput.accept = 'audio/*,.wav,.mp3,.flac,.m4a,.ogg,.aac';
    this.batchFileInput.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0.001;pointer-events:none;';
    document.body.appendChild(this.batchFileInput);
    this.batchFileInput.addEventListener(
      'change',
      () => {
        const list = this.batchFileInput.files;
        if (list && list.length > 0) {
          void this.handleMultiTrackLiveSet(Array.from(list));
        }
        this.batchFileInput.value = '';
      },
      { signal: this.windowAbort.signal }
    );

    this.jogSkinManager = new JogSkinManager({
      initialTier: performanceGuard.tier,
      onSkinUpdated: (deckId, st) => {
        if (
          st.sourceType === 'track_artwork' ||
          st.sourceType === 'custom_image' ||
          (st.sourceType === 'preset' && st.presetId === 'CREATOR_PRINT')
        ) {
          this.visualPhysics.setPaletteRgb(deckId, st.accentRgb.r, st.accentRgb.g, st.accentRgb.b);
        } else {
          this.visualPhysics.setPaletteColors(this.skin.deckAColor, this.skin.deckBColor);
        }
        this.syncJogHubAccentCssVar(deckId, st.accentRgb.r, st.accentRgb.g, st.accentRgb.b);
        if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
          this.syncJogSkinMetaDom();
        }
      },
    });
    this.engine.registerSkinDiagnosticsProvider(() => this.jogSkinManager.getDiagnostics());
    this.nativeJogBridge = new NativeJogBridge();
    this.nativeJogBridge.attachTelemetryListener((ev: NativeJogTelemetryEvent) => {
      this.handleNativeJogTelemetry(ev);
    });
    this.jogTouchController = new JogTouchController({
      hasTrack: (deckId) => this.engineState.decks[deckId].hasTrack,
      isPlaying: (deckId) => this.engineState.decks[deckId].isPlaying,
      onPromptLoad: (deckId) => this.promptLoadDeck(deckId),
      onSelectDeck: (deckId) => {
        if (this.carouselDeck !== deckId) {
          this.carouselDeck = deckId;
          this.syncPerformancePadsDom();
        }
      },
      onVinylStart: (deckId, initialAngleRad) => {
        this.haptics.prepare('medium');
        this.haptics.impact('medium');
        this.proMotionBoost.beginTouchBoost(`jog-${deckId}`);
        this.engine.unlockAudioForMobileGesture();
        void this.engine.initAudio();
        const phys = this.jogPhysics[deckId];
        beginVinylTouch(phys, this.engineState.decks[deckId].isPlaying, phys.angleRad || initialAngleRad);
        this.jogTouchFlags[deckId] = true;
        this.engine.beginJogTouch(deckId);
      },
      onVinylMove: (deckId, deltaRad, dtSec) => {
        const phys = this.jogPhysics[deckId];
        updateVinylTouch(phys, deltaRad, dtSec);
        const deltaDeg = (deltaRad * 180) / Math.PI;
        this.engine.rotateJog(deckId, deltaDeg, dtSec);
        if (Math.abs(deltaDeg) > 0.35) {
          const d = this.engineState.decks[deckId];
          this.showLiveHud(
            `SCRATCH ${deckId} · ${fmtTime(d.currentTime)} · ${deltaDeg > 0 ? 'FWD' : 'REV'}`,
            deckId
          );
        }
      },
      onVinylEnd: (deckId) => {
        endVinylTouch(this.jogPhysics[deckId]);
        this.jogTouchFlags[deckId] = false;
        this.proMotionBoost.endTouchBoost(`jog-${deckId}`);
        this.engine.releaseJog(deckId);
        this.hideLiveHud(280);
      },
      onRimStart: (deckId) => {
        this.haptics.prepare('light');
        this.haptics.impact('light');
        this.proMotionBoost.beginTouchBoost(`rim-${deckId}`);
        this.engine.unlockAudioForMobileGesture();
        void this.engine.initAudio();
        beginRimTouch(this.jogPhysics[deckId]);
        this.jogRimFlags[deckId] = true;
      },
      onRimMove: (deckId, deltaRad, dtSec) => {
        const phys = this.jogPhysics[deckId];
        const bend = updateRimTouch(phys, deltaRad, dtSec);
        if (this.engineState.decks[deckId].isPlaying) {
          this.lastSentRimBend[deckId] = bend;
          this.engine.setJogRimBend(deckId, bend);
        } else {
          this.engine.rotateJog(deckId, (deltaRad * 180) / Math.PI, dtSec);
        }
      },
      onRimEnd: (deckId) => {
        endRimTouch(this.jogPhysics[deckId]);
        this.jogRimFlags[deckId] = false;
        this.proMotionBoost.endTouchBoost(`rim-${deckId}`);
        this.lastSentRimBend[deckId] = 0;
        this.engine.endJogRimNudge(deckId);
      },
      onNeedleDrop: (deckId, prog01) => {
        this.engine.unlockAudioForMobileGesture();
        void this.engine.initAudio();
        this.jogNeedleFlags[deckId] = true;
        this.engine.needleDrop(deckId, prog01);
        const d = this.engineState.decks[deckId];
        this.showLiveHud(
          `NEEDLE ${deckId} · ${fmtTime(d.currentTime)} · -${fmtTime(Math.max(0, d.duration - d.currentTime))}`,
          deckId
        );
      },
      onNeedleEnd: (deckId) => {
        this.jogNeedleFlags[deckId] = false;
        this.hideLiveHud(320);
      },
      onDoubleTapBrake: (deckId) => {
        this.engine.triggerVinylBrake(deckId, 0.72);
        this.showToast(`Deck ${deckId} Vinyl Brake`);
      },
      onLongPressSkin: (deckId) => {
        this.jogSkinTarget = deckId;
        this.setupTab = 'skins';
        this.openDrawer('setup');
        this.showToast(`Jog Skin · Deck ${deckId}`);
        const el = document.getElementById('scJogSkinSection');
        el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      },
      onWheelScrub: (deckId, deltaDeg) => {
        this.engine.unlockAudioForMobileGesture();
        void this.engine.initAudio();
        this.engine.wheelScrubJog(deckId, deltaDeg);
        const d = this.engineState.decks[deckId];
        this.showLiveHud(
          `SCRATCH ${deckId} · ${fmtTime(d.currentTime)} · ${deltaDeg > 0 ? 'FWD' : 'REV'}`,
          deckId
        );
        this.hideLiveHud(420);
      },
    });
    this.engine.registerJogDiagnosticsProvider(() => ({
      jogOverlayVramMb: this.sharedJogOverlays.vramMb,
      jogActiveTouch: this.jogTouchController.getActiveTouchFlags(),
    }));
    void this.jogSkinManager.hydrate();
    void this.hydrateNativeSessionAndCrate();

    this.skinImageInput = document.createElement('input');
    this.skinImageInput.type = 'file';
    this.skinImageInput.accept = 'image/*,.heic,.heif,.jpg,.jpeg,.png';
    this.skinImageInput.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0.001;pointer-events:none;';
    document.body.appendChild(this.skinImageInput);
    this.skinImageInput.addEventListener(
      'change',
      () => {
        const file = this.skinImageInput.files?.[0];
        if (file) {
          const target = this.jogSkinTarget;
          if (target === 'A' || target === 'BOTH') this.activeGallerySkinId.A = null;
          if (target === 'B' || target === 'BOTH') this.activeGallerySkinId.B = null;
          if (this.nativeJogBridge.isAvailable && typeof FileReader !== 'undefined') {
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
                this.nativeJogBridge.setSkin(target, 'silkFlow', target === 'B' ? 1 : 0);
                this.nativeJogBridge.setCustomAsset(target, reader.result);
              }
            };
            reader.readAsDataURL(file);
          }
          void this.jogSkinManager.applyCustomImage(target, file).then(() => {
            if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
              this.renderDrawerBody();
            }
            this.showToast(`Jog skin: Photo (${target})`);
          });
        }
        this.skinImageInput.value = '';
      },
      { signal: this.windowAbort.signal }
    );

    this.midi = new MidiService({
      onControlTarget: (target, val, rawByte) => this.handleMidiControl(target, val, rawByte),
      onStateChange: (mState) => {
        this.midiState = mState;
        this.updateMidiBadge();
        if (this.activeDrawer === 'setup' && this.setupTab === 'midi') this.renderDrawerBody();
      },
    });
    this.midiState = this.midi.state;

    this.crate = new LocalCrateService();
    this.unsubscribers.push(
      this.crate.subscribe((cState) => {
        this.crateState = cState;
        if (this.activeDrawer === 'crate' && this.crateTab === 'local') {
          if ((document.activeElement as HTMLElement | null)?.id === 'scCrateSearch') {
            this.updateCrateListHtml();
          } else {
            this.renderDrawerBody();
          }
        }
      })
    );
    this.unsubscribers.push(
      this.pwa.subscribe((pState) => {
        const wasOffline = !this.pwaState.isOnline;
        this.pwaState = pState;
        this.syncPwaUi();
        if (wasOffline && pState.isOnline) {
          this.showToast('Online · Connection restored');
        }
        if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
          this.renderDrawerBody();
        }
      })
    );
    void this.crate.hydrate();

    this.applySkinTheme(this.skinId);
    this.isDesktop = window.innerWidth >= 960;
    this.renderShell();
    this.bindGlobalEvents();

    this.unsubscribers.push(
      this.engine.subscribeTrackAnalyzed((file, meta, deckId) => {
        void this.crate.updateTrackMetaByFile(file, meta);
        if (deckId === 'A' || deckId === 'B') {
          void this.jogSkinManager.handleTrackLoaded(deckId, file);
        }
      })
    );

    this.unsubscribers.push(
      this.engine.subscribe((st) => {
        this.engineState = st;
        for (const d of ['A', 'B'] as const) {
          const hasNow = st.decks[d].hasTrack;
          if (this.prevDeckHasTrack[d] && !hasNow) {
            this.jogSkinManager.handleTrackUnloaded(d);
          }
          this.prevDeckHasTrack[d] = hasNow;
        }
        this.scheduler.markDomDirty();
        if (this.activeDrawer === 'queue') {
          const sig = `${st.autoSet.active}|${st.autoSet.orderMode}|${st.autoSet.currentIndex}|${st.autoSet.nextTitle}|${st.autoSet.items
            .map((it) => `${it.id}:${it.status}:${it.bpm ?? ''}:${it.camelotKey ?? ''}`)
            .join(',')}`;
          if (sig !== this.lastQueueDrawerSig) {
            this.lastQueueDrawerSig = sig;
            this.renderDrawerBody();
          }
        }
      })
    );

    this.scheduler.start();
  }

  private applySkinTheme(id: HardwareSkinId): void {
    this.skinId = id;
    this.skin = getSkinSpec(id);
    this.visualPhysics.setPaletteColors(this.skin.deckAColor, this.skin.deckBColor);
    saveSkin(id);
    document.documentElement.setAttribute('data-skin', id);
    document.documentElement.classList.toggle('dark', this.skin.isDark);
    document.documentElement.style.setProperty('--deck-a', this.skin.deckAColor);
    document.documentElement.style.setProperty('--deck-b', this.skin.deckBColor);
    document.documentElement.style.setProperty('--mix-auto', this.skin.mixAutoColor);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', this.skin.isDark ? '#0A0A0C' : '#FFFFFF');
    }
    const themeBtn = document.getElementById('btnThemeToggle');
    if (themeBtn) {
      themeBtn.textContent = this.skin.isDark ? '☀' : '☾';
      themeBtn.setAttribute(
        'aria-label',
        this.skin.isDark ? 'Switch to Pure White' : 'Switch to Obsidian Dark'
      );
      themeBtn.setAttribute(
        'title',
        this.skin.isDark ? 'Pure White' : 'Obsidian Dark'
      );
    }
    this.nativeJogBridge.setTheme(this.skin.isDark ? 'obsidian' : 'studio-light');
    this.syncNativeJogLayout(true);
  }

  private measureNativeJogRect(deckId: DeckId): NativeJogDeckRect {
    if (this.activeDrawer !== null) {
      return { x: 0, y: 0, width: 0, height: 0, visible: false };
    }
    const list = this.jogCanvases[deckId];
    for (let i = 0; i < list.length; i++) {
      const el = list[i]?.canvas;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 40 && r.height >= 40) {
        return {
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          visible: true,
        };
      }
    }
    return { x: 0, y: 0, width: 0, height: 0, visible: false };
  }

  private lastNativeLayoutMeasureMs = 0;

  private syncNativeJogLayout(force = false): void {
    if (!this.nativeJogBridge.isAvailable) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - this.lastNativeLayoutMeasureMs < 500) return;
    this.lastNativeLayoutMeasureMs = now;
    const rectA = this.measureNativeJogRect('A');
    const rectB = this.measureNativeJogRect('B');
    this.nativeJogBridge.updateLayout(rectA, rectB, this.skin.isDark, force);
  }

  private handleNativeJogTelemetry(ev: NativeJogTelemetryEvent): void {
    const deckId = ev.deck;
    const wasTouching = this.nativeJogTouchActive[deckId];
    const nowTouching = ev.isTouching || ev.isScratching;

    if (nowTouching && !wasTouching) {
      this.nativeJogTouchActive[deckId] = true;
      this.engine.unlockAudioForMobileGesture();
      void this.engine.initAudio();
      if (ev.zone === 'vinyl') {
        this.engine.beginJogTouch(deckId);
      }
    }

    const dt = Math.max(0.004, Math.min(0.05, ev.dt || 0.016));
    if (ev.zone === 'vinyl' && Math.abs(ev.deltaAngle) > 0.0001) {
      const deltaDeg = (ev.deltaAngle * 180) / Math.PI;
      this.engine.rotateJog(deckId, deltaDeg, dt);
    } else if (ev.zone === 'rim') {
      if (this.engineState.decks[deckId].isPlaying) {
        this.engine.setJogRimBend(deckId, ev.pitchDelta);
      } else if (Math.abs(ev.deltaAngle) > 0.0001) {
        this.engine.rotateJog(deckId, (ev.deltaAngle * 180) / Math.PI, dt);
      }
    }

    if (!nowTouching && wasTouching) {
      this.nativeJogTouchActive[deckId] = false;
      this.engine.releaseJog(deckId);
      this.engine.endJogRimNudge(deckId);
    }
  }

  private renderShell(): void {
    this.disposeRenderers();
    this.elCache.clear();
    this.lastKnobSigs.clear();
    this.lastVolSigs = { A: '', B: '' };
    this.lastPitchSigs = { A: '', B: '' };
    this.lastBandSigs = {};
    this.lastXfSig = '';
    const s = this.engineState;
    const dA = s.decks.A;
    const dB = s.decks.B;

    this.root.innerHTML = `
      <div class="sc-app lang-${this.locale}" data-mob-tab="${this.mobileTab}" data-center-tab="${this.desktopCenterTab}" data-mix-mode="${this.mixSubMode}" data-deck-view="${this.deckView}" data-carousel-open="${this.carouselOpen ? '1' : '0'}" data-perf-tier="${performanceGuard.tier}" data-mix-phase="idle">
        <!-- Whisper-Quiet Hardware Top Bar (Mathematically Centered 3-Column Grid) -->
        <header class="sc-topbar">
          <div class="sc-brand">
            <span class="sc-brand-mark"></span>
            <span class="sc-brand-title">ARTSS</span>
            <span class="sc-brand-ver" id="scAppVersion">v${typeof __BUILD_META__ !== 'undefined' ? __BUILD_META__.version : '2.0.0'}</span>
            <span class="sc-desk-bpm-pill">
              <span class="sc-master-bpm" id="scDeskMasterBpm">${dA.hasTrack ? dA.bpm.toFixed(1) : '--.-'}</span>
              <span class="sc-master-unit">BPM</span>
            </span>
          </div>

          <div class="sc-top-center">
            <div class="sc-mob-bpm-readout">
              <span class="sc-master-bpm" id="scMasterBpm">${dA.hasTrack ? dA.bpm.toFixed(1) : '--.-'}</span>
              <span class="sc-master-unit">BPM</span>
            </div>
            <div class="sc-view-rocker sc-view-rocker-desk" role="group" aria-label="Deck layout">
              <button class="sc-rocker-btn is-a ${this.deckView === 'A' ? 'is-active' : ''}" data-action="deck-view" data-view="A">A</button>
              <button class="sc-rocker-btn is-ab ${this.deckView === 'AB' ? 'is-active' : ''}" data-action="deck-view" data-view="AB">A·B</button>
              <button class="sc-rocker-btn is-b ${this.deckView === 'B' ? 'is-active' : ''}" data-action="deck-view" data-view="B">B</button>
            </div>
          </div>

          <div class="sc-top-actions">
            <button class="sc-icon-btn sc-pwa-install-btn" id="btnInstallApp" data-action="pwa-install" title="${this.tr('tooltipInstall')}" hidden>${this.tr('install')}</button>
            <button class="sc-icon-btn sc-pwa-update-btn" id="btnPwaUpdate" data-action="pwa-update" title="${this.tr('tooltipUpdate')}" hidden>${this.tr('update')}</button>
            <button class="sc-icon-btn sc-theme-btn" id="btnThemeToggle" data-action="toggle-theme" aria-label="${this.skin.isDark ? 'Switch to Pure White' : 'Switch to Obsidian Dark'}" title="${this.skin.isDark ? 'Pure White' : 'Obsidian Dark'}">${this.skin.isDark ? '☀' : '☾'}</button>
            <button class="sc-icon-btn sc-vinyl-studio-btn ${this.vinylStudioOpen ? 'is-active' : ''}" id="btnVinylStudio" data-action="toggle-vinyl-studio" title="${this.locale === 'ru' ? 'Скины винила и пульта' : 'Vinyl & Console Skins'}">${this.locale === 'ru' ? 'ВИНИЛ' : 'VINYL'}</button>
            <button class="sc-icon-btn" id="btnRec" data-action="rec" title="${this.tr('tooltipRec')}">
              <span class="sc-rec-dot"></span>
              <span id="recLabel">${this.tr('rec')}</span>
            </button>
            <button class="sc-icon-btn" id="btnCrate" data-action="drawer" data-drawer="crate" title="${this.tr('tooltipCrate')}">${this.tr('crate')}</button>
            <button class="sc-icon-btn" id="btnSetup" data-action="drawer" data-drawer="setup" title="${this.tr('tooltipSetup')}">${this.tr('setup')}</button>
          </div>
        </header>

        <!-- Compact Single-Row Portrait Dual-Deck Header -->
        <section class="sc-mob-decks-header">
          <div class="sc-mob-deck-col is-a">
            <button class="sc-mob-title-btn" data-action="load-deck" data-deck="A">
              <span class="sc-dot-a"></span>
              <span class="sc-mob-title" id="mobTitleA">${escapeHtml(dA.title)}</span>
            </button>
            <button class="sc-mob-bpm-sync" id="mobSubA" data-action="sync" data-deck="A" title="Sync A">${dA.hasTrack ? `${dA.bpm.toFixed(1)} · ${dA.camelotKey} · -${fmtTime(Math.max(0, dA.duration - dA.currentTime))}` : this.tr('loadTrackA')}</button>
          </div>

          <div class="sc-mob-deck-col is-b">
            <button class="sc-mob-title-btn is-b" data-action="load-deck" data-deck="B">
              <span class="sc-mob-title" id="mobTitleB">${escapeHtml(dB.title)}</span>
              <span class="sc-dot-b"></span>
            </button>
            <button class="sc-mob-bpm-sync is-b" id="mobSubB" data-action="sync" data-deck="B" title="Sync B">${dB.hasTrack ? `-${fmtTime(Math.max(0, dB.duration - dB.currentTime))} · ${dB.camelotKey} · ${dB.bpm.toFixed(1)}` : this.tr('loadTrackB')}</button>
          </div>
        </section>

        <!-- Main Minimalist Hardware Workspace -->
        <main class="sc-workspace">
          <!-- LEFT COLUMN (Desktop): Pure Deck A -->
          <section class="sc-deck-column is-a" data-deck="A">
            ${this.renderDesktopDeckHtml('A')}
          </section>

          <!-- CENTER CONSOLE -->
          <section class="sc-center-column">
            <!-- Desktop Minimal 4-Mode Underline Bar -->
            <nav class="sc-center-tabs" role="tablist" aria-label="Mixer surfaces">
              ${(['MIX', 'SAMPLER', 'FX', 'AUTO'] as DesktopCenterTab[])
                .map(
                  (t) =>
                    `<button class="sc-utab ${this.desktopCenterTab === t ? 'is-active' : ''}" data-action="center-tab" data-tab="${t}">${this.localizedCenterTabLabel(t)}</button>`
                )
                .join('')}
            </nav>

            <!-- Compact Live AutoMix Strip (visible across desktop tabs while Armed/Blending) -->
            <div class="sc-global-auto-strip" id="scGlobalAutoStrip" data-action="center-tab" data-tab="AUTO" title="${this.tr('drawerAutoMix')}">
              <span class="sc-global-auto-main" id="scGlobalAutoMain">${this.tr('autoMixReady')}</span>
              <span class="sc-global-auto-sub" id="scGlobalAutoSub">${this.tr('phaseLock')}</span>
            </div>

            <div class="sc-surface-host">
              <!-- 1. DECKS (Portrait Primary Hero: Center Rocker + Twin/Solo Jogs + Swipeable Carousel) -->
              <div class="sc-surface sc-surface-decks" data-surface="DECKS">
                <div class="sc-mob-rocker-bar">
                  <div class="sc-view-rocker" role="group" aria-label="Deck view switch">
                    <button class="sc-rocker-btn is-a ${this.deckView === 'A' ? 'is-active' : ''}" data-action="deck-view" data-view="A">A</button>
                    <button class="sc-rocker-btn is-ab ${this.deckView === 'AB' ? 'is-active' : ''}" data-action="deck-view" data-view="AB">A·B</button>
                    <button class="sc-rocker-btn is-b ${this.deckView === 'B' ? 'is-active' : ''}" data-action="deck-view" data-view="B">B</button>
                  </div>
                </div>

                <div class="sc-mob-jogs-wrap">
                  ${this.renderMobileJogCardHtml('A')}
                  ${this.renderMobileJogCardHtml('B')}
                </div>

                ${this.renderMobileCarouselHtml()}
              </div>

              <!-- 2. MIX (100% Symmetrical 4-Row EQ + Full-Height Center Stereo VU + Channel Faders) -->
              <div class="sc-surface sc-surface-mix" data-surface="MIX">
                <div class="sc-mix-top-row">
                  ${this.renderSpectralBalanceStripHtml()}

                  <!-- Mobile-only quick EQ / FX toggle inside MIX so bottom bar stays 4 pure tabs -->
                  <div class="sc-mob-mix-subswitch">
                    <button class="sc-seg-btn ${this.mixSubMode === 'EQ' ? 'is-active' : ''}" data-action="mix-mode" data-mode="EQ">EQ</button>
                    <button class="sc-seg-btn ${this.mixSubMode === 'FX' ? 'is-active' : ''}" data-action="mix-mode" data-mode="FX">FX</button>
                  </div>
                </div>

                <!-- 100% Symmetrical 4-Row EQ Matrix Flanking a Full-Height Center Master Stereo VU -->
                <div class="sc-mix-eq-grid">
                  <!-- Row 1: FILTER -->
                  <div class="sc-eq-cell is-a">${this.renderKnobHtml('A', 'filter', 'FILTER')}</div>
                  <div class="sc-eq-center-vu" aria-label="Stereo master level meter">
                    <div class="sc-vu-head">
                      <span class="sc-vu-title">OUT</span>
                      <span class="sc-comp-led" id="masterCompLed" title="Master Glue Bus Compressor">COMP</span>
                      <span class="sc-clip-led" id="masterClipLed">CLIP</span>
                    </div>
                    <div class="sc-vu-body">
                      <div class="sc-vu-ladder-col" id="mixVuL">${this.buildMeterSegmentsHtml(16)}</div>
                      <div class="sc-vu-scale">${VU_SCALE_LABELS.map((t) => `<span>${t}</span>`).join('')}</div>
                      <div class="sc-vu-ladder-col" id="mixVuR">${this.buildMeterSegmentsHtml(16)}</div>
                    </div>
                  </div>
                  <div class="sc-eq-cell is-b">${this.renderKnobHtml('B', 'filter', 'FILTER')}</div>

                  <!-- Row 2: HIGH -->
                  <div class="sc-eq-cell is-a">${this.renderKnobHtml('A', 'eqHigh', 'HIGH', true)}</div>
                  <div class="sc-eq-cell is-b">${this.renderKnobHtml('B', 'eqHigh', 'HIGH', true)}</div>

                  <!-- Row 3: MID -->
                  <div class="sc-eq-cell is-a">${this.renderKnobHtml('A', 'eqMid', 'MID', true)}</div>
                  <div class="sc-eq-cell is-b">${this.renderKnobHtml('B', 'eqMid', 'MID', true)}</div>

                  <!-- Row 4: LOW -->
                  <div class="sc-eq-cell is-a">${this.renderKnobHtml('A', 'eqLow', 'LOW', true)}</div>
                  <div class="sc-eq-cell is-b">${this.renderKnobHtml('B', 'eqLow', 'LOW', true)}</div>
                </div>

                <!-- Sculpted Hardware Channel Faders + Bass Swap -->
                <div class="sc-mix-faders-row">
                  <div class="sc-ch-fader-unit is-a">
                    <div class="sc-ch-vu-col" id="chVuA">${this.buildMeterSegmentsHtml(12)}</div>
                    <div class="sc-vfader sc-vfader-ch is-a" data-vfader="vol-A" role="slider" aria-label="Deck A Volume">
                      <div class="sc-vfader-track">
                        <div class="sc-vfader-fill" id="vfFillVolA"></div>
                      </div>
                      <div class="sc-vfader-thumb" id="vfThumbVolA"></div>
                    </div>
                  </div>

                  <div class="sc-mix-mid-actions">
                    <button class="sc-hw-mini-btn" id="btnBassSwap" data-action="bass-swap">${this.tr('bassSwapMultiline')}</button>
                  </div>

                  <div class="sc-ch-fader-unit is-b">
                    <div class="sc-vfader sc-vfader-ch is-b" data-vfader="vol-B" role="slider" aria-label="Deck B Volume">
                      <div class="sc-vfader-track">
                        <div class="sc-vfader-fill" id="vfFillVolB"></div>
                      </div>
                      <div class="sc-vfader-thumb" id="vfThumbVolB"></div>
                    </div>
                    <div class="sc-ch-vu-col" id="chVuB">${this.buildMeterSegmentsHtml(12)}</div>
                  </div>
                </div>
              </div>

              <!-- 3. SAMPLER & SMART FX (edjing Performance Suite: SMART FX | GRID FX | SAMPLER) -->
              <div class="sc-surface sc-surface-sampler" data-surface="SAMPLER" id="scSamplerSurface">
                ${this.renderEdjingSamplerSurfaceHtml()}
              </div>

              <!-- 4. FX (Minimal 4-FX Strip + Large Luminous XY Pad) -->
              <div class="sc-surface sc-surface-fx" data-surface="FX">
                <div class="sc-fx-header-mob">
                  <span class="sc-master-label" id="fxHeaderMobLabel">${this.tr('touchFx')}</span>
                  <div class="sc-mob-mix-subswitch">
                    <button class="sc-seg-btn ${this.mixSubMode === 'EQ' ? 'is-active' : ''}" data-action="mix-mode" data-mode="EQ">EQ</button>
                    <button class="sc-seg-btn ${this.mixSubMode === 'FX' ? 'is-active' : ''}" data-action="mix-mode" data-mode="FX">FX</button>
                  </div>
                </div>

                <div class="sc-fx-strip">
                  ${FX_ITEMS.map(
                    (f) => `<button class="sc-fx-btn" data-action="fx-select" data-fx="${f.id}">${f.label}</button>`
                  ).join('')}
                </div>

                <div class="sc-xy-wrap" id="fxXyPadWrap">
                  <canvas id="fxXyCanvas" class="sc-xy-canvas"></canvas>
                  <div class="sc-xy-hint" id="fxXyHint">${this.tr('touchDrag')}</div>
                </div>
              </div>

              <!-- 5. MIXAUTO (Telemetry HUD + 4-Button Tactile Mode Selector + Dual-Waveform Blend) -->
              <div class="sc-surface sc-surface-auto" data-surface="AUTO">
                <div class="sc-auto-head">
                  <div class="sc-auto-countdown" id="autoCountdown">${this.tr('fsmIdle')} · 16${this.tr('hudPhraseUnit')}</div>
                  <div class="sc-auto-head-actions">
                    <span class="sc-soft-takeover-tag" id="hudSoftTakeover" title="${this.tr('softTakeoverTitle')}">
                      <span class="sc-soft-takeover-dot"></span>
                      <span id="hudSoftTakeoverText">${this.tr('softTakeover')}</span>
                    </span>
                    <button class="sc-auto-profile-chip" id="autoProfileChip" data-action="open-automix-tune" title="${this.tr('drawerSetup')}">
                      <span id="autoProfileChipLabel">${this.localizedAutoModeFull(s.mixAuto.style)} · ${s.mixAuto.transitionBars}${this.tr('hudPhraseUnit')}</span>
                    </button>
                  </div>
                </div>

                <!-- Stage 4: Exactly 4 Tactile AutoMix Mode Buttons (AUTO | CLUB | FLOW | EXIT) -->
                <div class="sc-auto-mode-bar" role="group" aria-label="${this.tr('setupAutoMixModeTitle')}">
                  ${MIXAUTO_MODES.map(
                    (m) => `
                    <button class="sc-mode-btn ${m.id === s.mixAuto.selectedMode ? 'is-active' : ''}" data-action="auto-mode" data-mode="${m.id}" title="${escapeHtml(this.localizedAutoModeDesc(m.id))}">
                      <span class="sc-mode-btn-lbl">${this.localizedAutoModeLabel(m.id)}</span>
                      <span class="sc-mode-btn-sub">${this.localizedAutoModeSub(m.id)}</span>
                    </button>`
                  ).join('')}
                </div>

                <!-- Stage 4 Automix Telemetry HUD: Swap Countdown · Live Phase Meter · Camelot Match -->
                <div class="sc-automix-hud" id="scAutomixHud">
                  <div class="sc-hud-cell">
                    <span class="sc-hud-k" id="hudSwapLabel">${this.tr('bassSwap')}</span>
                    <span class="sc-hud-val" id="hudSwapVal">${this.tr('ready')} · ${this.tr('hudBarPrefix')} ${s.mixAuto.bassSwapBar + 1}</span>
                  </div>
                  <div class="sc-hud-cell is-phase">
                    <div class="sc-hud-phase-head">
                      <span class="sc-hud-k" id="hudPhaseLabel">${this.tr('phase')}</span>
                      <span class="sc-hud-phase-readout" id="hudPhaseText">${this.tr('wait')}</span>
                    </div>
                    <div class="sc-hud-phase-track" id="hudPhaseTrack">
                      <div class="sc-hud-phase-center"></div>
                      <div class="sc-hud-phase-pip is-a" id="hudPhasePipA"></div>
                      <div class="sc-hud-phase-pip is-b" id="hudPhasePipB"></div>
                    </div>
                  </div>
                  <div class="sc-hud-cell">
                    <span class="sc-hud-k" id="hudCamelotLabel">${this.tr('camelot')}</span>
                    <span class="sc-hud-camelot-val" id="hudCamelotVal">${s.mixAuto.keyMatchLabel}</span>
                  </div>
                </div>

                <!-- Engine V3 Auto-Section Intelligence Strip: Section Bridge · Strategy · Quality Index -->
                <div class="sc-automix-v3-strip" id="scAutoMixV3Strip">
                  <span class="sc-v3-bridge" id="hudV3Bridge">${s.mixAuto.sectionBridgeLabel ?? 'OUTRO → DROP'}</span>
                  <span class="sc-v3-pill" id="hudV3Strategy">${s.mixAuto.strategyLabel ?? 'DROP LOCK'}</span>
                  <span class="sc-v3-pill" id="hudV3Quality">V3 · ${s.mixAuto.transitionQualityIndex ? `Q${s.mixAuto.transitionQualityIndex}` : 'READY'}</span>
                </div>

                <!-- Live Multi-Track Set Status Strip -->
                <div class="sc-autoset-bar" id="autoSetBar">
                  <div class="sc-autoset-info">
                    <button class="sc-autoset-badge" id="autoSetBadge" data-action="drawer" data-drawer="queue" title="${this.tr('drawerQueue')}">${this.tr('autoSetBadge')}</button>
                    <span class="sc-autoset-next" id="autoSetNext">${this.tr('autoSetPlaceholder')}</span>
                  </div>
                  <div class="sc-autoset-actions">
                    <button class="sc-autoset-micro-btn is-live-only" id="autoSetListBtn" data-action="drawer" data-drawer="queue" title="${this.tr('drawerQueue')}">${this.tr('autoSetList')}</button>
                    <button class="sc-autoset-micro-btn is-live-only is-smart" id="autoSetOrderBtn" data-action="autoset-order-toggle" title="${this.tr('setupQueueOrderTitle')}">${this.tr('autoSetSmart')}</button>
                    <button class="sc-autoset-micro-btn is-live-only" id="autoSetSkipBtn" data-action="autoset-skip-next" title="${this.tr('autoSetNext')}">${this.tr('autoSetNext')}</button>
                    <button class="sc-autoset-load-btn" id="autoSetLoadBtn" data-action="autoset-load">${this.tr('autoSetAddWav')}</button>
                  </div>
                </div>

                ${this.renderSpectralBalanceStripHtml()}

                <div class="sc-auto-canvas-wrap">
                  <canvas id="mixAutoCanvas" class="sc-auto-canvas"></canvas>
                </div>

                <div class="sc-auto-cta-row">
                  <button class="sc-auto-primary-btn" id="btnAutoStart" data-action="mixauto-toggle">${this.tr('startMixAuto')}</button>
                  <button class="sc-auto-sec-btn" id="btnAutoTakeover" data-action="mixauto-takeover">${this.tr('takeover')}</button>
                </div>

                <div class="sc-auto-meta-line" id="autoMetaLine">${s.mixAuto.keyMatchDetail} · ${s.mixAuto.selectionReason}</div>
              </div>
            </div>

            <!-- Desktop Anchored Sculpted Crossfader + Direct 1-Click MixAuto Trigger -->
            <div class="sc-desk-xfader-dock">
              <div class="sc-desk-dock-actions">
                <button class="sc-desk-mixauto-btn" id="deskMixAutoBtn" data-action="mixauto-toggle">${this.tr('tabAuto')}</button>
              </div>
              ${this.renderCrossfaderHtml('desk')}
            </div>
          </section>

          <!-- RIGHT COLUMN (Desktop): Pure Deck B -->
          <section class="sc-deck-column is-b" data-deck="B">
            ${this.renderDesktopDeckHtml('B')}
          </section>
        </main>

        <!-- Portrait Minimal 4-Tab Bar + Spacious 5-Control Thumb Transport -->
        <footer class="sc-mobile-dock">
          <nav class="sc-mob-tabs" role="tablist" aria-label="Primary surfaces">
            ${(['DECKS', 'MIX', 'SAMPLER', 'AUTO'] as MobileTab[])
              .map(
                (t) =>
                  `<button class="sc-utab ${this.mobileTab === t ? 'is-active' : ''}" data-action="mob-tab" data-tab="${t}">${this.localizedMobileTabLabel(t)}</button>`
              )
              .join('')}
          </nav>

          <div class="sc-mob-transport">
            <button class="sc-tbtn is-cue" id="mobCueA" data-action="cue" data-deck="A">CUE</button>
            <button class="sc-tbtn is-play is-a" id="mobPlayA" data-action="play" data-deck="A">▶</button>
            <button class="sc-mixauto-pill" id="mobMixAutoBtn" data-action="mixauto-toggle">MixAuto</button>
            <button class="sc-tbtn is-play is-b" id="mobPlayB" data-action="play" data-deck="B">▶</button>
            <button class="sc-tbtn is-cue" id="mobCueB" data-action="cue" data-deck="B">CUE</button>
          </div>

          <div class="sc-mob-xfader-wrap">
            ${this.renderCrossfaderHtml('mob')}
          </div>
        </footer>

        <!-- Unified Clean Slide-Over Drawer -->
        <div class="sc-drawer-backdrop" id="scDrawerBackdrop" data-action="close-drawer"></div>
        <aside class="sc-drawer" id="scDrawer" aria-hidden="true">
          <div class="sc-drawer-head">
            <h2 class="sc-drawer-title" id="scDrawerTitle">${this.tr('drawerCrate')}</h2>
            <div class="sc-drawer-head-actions">
              <div class="sc-lang-toggle" role="group" aria-label="${this.tr('langLabel')}">
                <button class="sc-lang-btn ${this.locale === 'ru' ? 'is-active' : ''}" id="scLangRu" data-action="set-locale" data-locale="ru">RU</button>
                <button class="sc-lang-btn ${this.locale === 'en' ? 'is-active' : ''}" id="scLangEn" data-action="set-locale" data-locale="en">EN</button>
              </div>
              <button class="sc-icon-btn" id="scDrawerCloseBtn" data-action="close-drawer">${this.tr('close')}</button>
            </div>
          </div>
          <div class="sc-drawer-body" id="scDrawerBody"></div>
        </aside>

        <!-- Live Precision Touch HUD (invisible at rest, illuminates while adjusting controls) -->
        <div class="sc-live-hud" id="scLiveHud" aria-live="polite"></div>

        <!-- Non-Intrusive Offline Status Indicator -->
        <div class="sc-offline-badge" id="scOfflineBadge" role="status" aria-live="polite" hidden>
          <span class="sc-offline-dot"></span>
          <span id="scOfflineBadgeText">${this.tr('offlineBadge')}</span>
        </div>

        <!-- iOS Safari Guided Install Sheet -->
        <div class="sc-pwa-modal-backdrop" id="scIosInstallModal" data-action="pwa-close-ios" hidden>
          <div class="sc-pwa-modal" role="dialog" aria-modal="true" aria-labelledby="scIosModalTitle">
            <div class="sc-pwa-modal-head">
              <h3 class="sc-pwa-modal-title" id="scIosModalTitle">${this.tr('iosInstallTitle')}</h3>
              <button class="sc-icon-btn" id="scIosModalCloseBtn" data-action="pwa-close-ios">${this.tr('close')}</button>
            </div>
            <p class="sc-pwa-modal-copy" id="scIosModalCopy">${this.tr('iosInstallBody')}</p>
            <button class="sc-bounce-btn is-a sc-pwa-modal-ok" id="scIosModalOkBtn" data-action="pwa-close-ios">${this.tr('iosInstallOk')}</button>
          </div>
        </div>

        <!-- edjing-Style Skins Studio Modal (Photo 1: ПРОИГРЫВАТЕЛЬ / ВИНИЛ / ФОРМА ВОЛНЫ) -->
        <div class="sc-vinyl-studio-rails ${this.vinylStudioOpen ? 'is-open' : ''}" id="scVinylStudioRails" aria-hidden="${this.vinylStudioOpen ? 'false' : 'true'}">
          <div class="sc-edj-skins-sheet" role="dialog" aria-modal="true" aria-label="Skins Studio">
            <div class="sc-edj-skins-head">
              <span class="sc-edj-skins-title">${this.locale === 'ru' ? 'Скины' : 'Skins'}</span>
              <button class="sc-vs-close-btn" data-action="toggle-vinyl-studio" aria-label="Close Skins">×</button>
            </div>

            <div class="sc-edj-skins-section">
              <div class="sc-edj-skins-label">${this.locale === 'ru' ? 'ПРОИГРЫВАТЕЛЬ' : 'PLAYER'}</div>
              <div class="sc-edj-skins-row" role="group" aria-label="Player themes">
                <button class="sc-vs-theme-btn ${this.skin.id === 'carbon-dark' ? 'is-active' : ''}" data-action="vinyl-studio-theme" data-skin-id="carbon-dark" title="Classic Studio">
                  <span class="sc-vs-theme-chip" style="background:linear-gradient(135deg,#181a20,#0c0d10);color:#ffffff">A</span>
                </button>
                <button class="sc-vs-theme-btn ${this.skin.id === 'arctic-cobalt' ? 'is-active' : ''}" data-action="vinyl-studio-theme" data-skin-id="arctic-cobalt" title="Neon Cyan">
                  <span class="sc-vs-theme-chip" style="background:linear-gradient(135deg,#0c2238,#071320);color:#00e5ff">A</span>
                </button>
                <button class="sc-vs-theme-btn ${this.skin.id === 'slate-ash' ? 'is-active' : ''}" data-action="vinyl-studio-theme" data-skin-id="slate-ash" title="Silver Metal">
                  <span class="sc-vs-theme-chip" style="background:linear-gradient(135deg,#e2e8f0,#64748b);color:#0f172a">A</span>
                </button>
                <button class="sc-vs-theme-btn ${this.skin.id === 'titanium-dark' ? 'is-active' : ''}" data-action="vinyl-studio-theme" data-skin-id="titanium-dark" title="Gold Edition">
                  <span class="sc-vs-theme-chip" style="background:linear-gradient(135deg,#fde68a,#9a6b24);color:#141210">A</span>
                </button>
                <button class="sc-vs-theme-btn ${this.skin.id === 'crimson-ruby' ? 'is-active' : ''}" data-action="vinyl-studio-theme" data-skin-id="crimson-ruby" title="Neon Pink">
                  <span class="sc-vs-theme-chip" style="background:linear-gradient(135deg,#381122,#190910);color:#ff3b82">A</span>
                </button>
                <button class="sc-vs-theme-btn ${this.skin.id === 'pure-white' ? 'is-active' : ''}" data-action="vinyl-studio-theme" data-skin-id="pure-white" title="Pure White">
                  <span class="sc-vs-theme-chip" style="background:#ffffff;color:#0a0a0c">A</span>
                </button>
              </div>
            </div>

            <div class="sc-edj-skins-section">
              <div class="sc-edj-skins-label">${this.locale === 'ru' ? 'ВИНИЛ' : 'VINYL'}</div>
              <div class="sc-edj-skins-row" role="group" aria-label="Vinyl platter skins">
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'classic-black' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="classic-black" title="Classic Black">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#14161a 0 28%,#090a0d 29% 92%,#00e5ff 93% 100%)"></span>
                </button>
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'sunset-neon' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="sunset-neon" title="Sunset Neon">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#111317 0 26%,transparent 27%),linear-gradient(155deg,#ff9436 0%,#ff2e88 58%,#c61aff 100%)"></span>
                </button>
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'emerald-vinyl' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="emerald-vinyl" title="Emerald Green">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#0b140d 0 26%,transparent 27%),radial-gradient(circle,#4ade80 28%,#15803d 75%,#052e16 100%)"></span>
                </button>
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'brushed-silver' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="brushed-silver" title="Brushed Silver">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#14161a 0 26%,transparent 27%),conic-gradient(from 35deg,#e2e8f0,#7c8798,#f8fafc,#64748b,#e2e8f0)"></span>
                </button>
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'gold-vinyl' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="gold-vinyl" title="Gold Edition">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#141210 0 26%,transparent 27%),conic-gradient(from 35deg,#fde68a,#9a6b24,#fef08a,#784c14,#fde68a)"></span>
                </button>
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'cyber-cyan' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="cyber-cyan" title="Cyber Cyan">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#0b0f18 0 26%,transparent 27%),linear-gradient(145deg,#00f0ff 0%,#3b82f6 52%,#7c3aed 100%)"></span>
                </button>
                <button class="sc-vs-disc-btn ${this.activeVinylPreset === 'spectrum-neon' ? 'is-active' : ''}" data-action="vinyl-studio-preset" data-vinyl-preset="spectrum-neon" title="Spectrum Neon">
                  <span class="sc-vs-disc" style="background:radial-gradient(circle,#111317 0 26%,transparent 27%),conic-gradient(#00f5d4,#00bbf9,#9b5de5,#f15bb5,#fee440,#00f5d4)"></span>
                </button>
              </div>
            </div>

            <div class="sc-edj-skins-section">
              <div class="sc-edj-skins-label">${this.locale === 'ru' ? 'ФОРМА ВОЛНЫ' : 'WAVEFORM'}</div>
              <div class="sc-edj-skins-row" role="group" aria-label="Waveform styles">
                <button class="sc-vs-wave-btn ${this.activeWaveformStyle === 'rgb' ? 'is-active' : ''}" data-action="vinyl-studio-wave" data-wave-style="rgb" title="RGB Spectrum">
                  <span class="sc-vs-wave-bars" style="background:linear-gradient(90deg,#ef4444,#22c55e,#38bdf8,#ef4444)"></span>
                </button>
                <button class="sc-vs-wave-btn ${this.activeWaveformStyle === 'emerald' ? 'is-active' : ''}" data-action="vinyl-studio-wave" data-wave-style="emerald" title="Neon Mint">
                  <span class="sc-vs-wave-bars" style="background:linear-gradient(90deg,#10b981,#6ee7b7,#34d399)"></span>
                </button>
                <button class="sc-vs-wave-btn ${this.activeWaveformStyle === 'crimson' ? 'is-active' : ''}" data-action="vinyl-studio-wave" data-wave-style="crimson" title="Crimson">
                  <span class="sc-vs-wave-bars" style="background:linear-gradient(90deg,#f43f5e,#fb7185,#e11d48)"></span>
                </button>
                <button class="sc-vs-wave-btn ${this.activeWaveformStyle === 'gold' ? 'is-active' : ''}" data-action="vinyl-studio-wave" data-wave-style="gold" title="Warm Gold">
                  <span class="sc-vs-wave-bars" style="background:linear-gradient(90deg,#f59e0b,#fde047,#fb923c)"></span>
                </button>
                <button class="sc-vs-wave-btn ${this.activeWaveformStyle === 'classic' ? 'is-active' : ''}" data-action="vinyl-studio-wave" data-wave-style="classic" title="Ice Cyan">
                  <span class="sc-vs-wave-bars" style="background:linear-gradient(90deg,#00e5ff,#3b82f6,#00e5ff)"></span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- edjing-Style "Все наборы" (All Sound Packs) Modal (Photos 3-7) -->
        <div class="sc-edj-packs-modal ${this.samplerPacksModalOpen ? 'is-open' : ''}" id="scSamplerPacksModal" aria-hidden="${this.samplerPacksModalOpen ? 'false' : 'true'}">
          <div class="sc-edj-packs-sheet" role="dialog" aria-modal="true" aria-label="All Sampler Packs">
            <div class="sc-edj-packs-head">
              <span class="sc-edj-packs-title">${this.locale === 'ru' ? 'Все наборы' : 'All Packs'}</span>
              <button class="sc-vs-close-btn" data-action="sampler-packs-close" aria-label="Close">×</button>
            </div>
            <div class="sc-edj-packs-list" id="scSamplerPacksList">
              ${SAMPLER_PACKS.map(
                (pack, idx) => `
                <div class="sc-edj-pack-row ${idx === this.samplerPackIndex ? 'is-active' : ''}">
                  <button class="sc-edj-pack-select" data-action="sampler-pack-select" data-pack-index="${idx}">
                    <span class="sc-edj-pack-cover" style="background:${pack.badgeGradient}">
                      <span class="sc-edj-pack-play">▶</span>
                    </span>
                    <span class="sc-edj-pack-info">
                      <span class="sc-edj-pack-name">${escapeHtml(pack.name)}</span>
                      <span class="sc-edj-pack-author">${escapeHtml(pack.author)}</span>
                    </span>
                  </button>
                  <button class="sc-edj-pack-load" data-action="sampler-pack-select" data-pack-index="${idx}" title="Load pack">${idx === this.samplerPackIndex ? '✓' : '↓'}</button>
                </div>`
              ).join('')}
            </div>
          </div>
        </div>

        <!-- Subtle Toast -->
        <div class="sc-toast" id="scToast" role="status" aria-live="polite"></div>
      </div>
    `;

    this.initCanvasesAndHandles();
    this.syncAllUi();
    this.syncPwaUi();
  }

  private renderDesktopDeckHtml(deckId: DeckId): string {
    const d = this.engineState.decks[deckId];
    const cls = deckId === 'A' ? 'is-a' : 'is-b';
    const isLeft = deckId === 'A';

    const pitchUnit = `
      <div class="sc-tempo-col">
        <span class="sc-tempo-cap" data-i18n-tempo>${this.tr('tempo')}</span>
        <div class="sc-vfader sc-vfader-pitch ${cls}" data-vfader="pitch-${deckId}" role="slider" aria-label="Deck ${deckId} Tempo">
          <div class="sc-vfader-track">
            <div class="sc-vfader-center-mark"></div>
            <div class="sc-vfader-fill" data-vf-fill="pitch-${deckId}"></div>
          </div>
          <div class="sc-vfader-thumb" data-vf-thumb="pitch-${deckId}"></div>
        </div>
        <span class="sc-tempo-val" data-pitch-val="${deckId}">0.0%</span>
      </div>`;

    const jogUnit = `
      <div class="sc-jog-stage">
        <div class="sc-jog-shell ${cls} ${d.hasTrack ? '' : 'is-empty'}" data-jog="${deckId}">
          <canvas class="sc-jog-3layer-canvas" data-jog-canvas="${deckId}"></canvas>
          <div class="sc-jog-hub ${cls}" data-jog-hub="${deckId}">
            <span class="sc-jog-emblem">${deckId}</span>
            <span class="sc-jog-bpm" id="deskJogBpm${deckId}">${d.hasTrack ? d.bpm.toFixed(1) : this.tr('loadShort')}</span>
            <span class="sc-jog-loop-chip" id="deskJogLoop${deckId}"></span>
          </div>
        </div>
      </div>`;

    const padOpen = this.deskPadOpen[deckId];

    return `
      <div class="sc-deck-head ${cls}">
        <button class="sc-deck-title-btn" data-action="load-deck" data-deck="${deckId}" title="${deckId === 'A' ? this.tr('loadTrackA') : this.tr('loadTrackB')}">
          <span class="sc-deck-badge ${cls}">${deckId}</span>
          <div class="sc-deck-title-stack">
            <span class="sc-deck-title" id="deskTitle${deckId}">${escapeHtml(d.title)}</span>
            <span class="sc-deck-artist" id="deskArtist${deckId}">${escapeHtml(d.artist)}</span>
          </div>
        </button>
        <div class="sc-deck-readout">
          <span class="sc-deck-bpm ${cls}" id="deskBpm${deckId}">${d.hasTrack ? d.bpm.toFixed(1) : '--.-'}</span>
          <span class="sc-deck-key-time" id="deskMeta${deckId}">${d.hasTrack ? `${d.camelotKey} · -${fmtTime(Math.max(0, d.duration - d.currentTime))}` : this.tr('dropOrLoad')}</span>
        </div>
      </div>

      <div class="sc-deck-wave-wrap ${cls}" title="${this.tr('tooltipWaveSeek')}">
        <canvas class="sc-deck-wave-canvas" data-deck-wave="${deckId}"></canvas>
      </div>
      <div class="sc-smart-hooks-row" data-smart-hooks="${deckId}" role="group" aria-label="${this.tr('smartHooksAria')}" hidden></div>

      <div class="sc-deck-body ${isLeft ? 'is-left' : 'is-right'}">
        ${isLeft ? pitchUnit + jogUnit : jogUnit + pitchUnit}
      </div>

      <div class="sc-desk-pad-shell ${cls}" data-desk-pad-shell="${deckId}" data-open-mode="${padOpen ?? ''}">
        <div class="sc-desk-pad-bar">
          <button class="sc-pad-pill ${cls} ${padOpen === 'LOOPS' ? 'is-active' : ''}" data-action="desk-pad-toggle" data-deck="${deckId}" data-mode="LOOPS">
            <span data-i18n-pad="LOOPS">${this.tr('loops')}</span>
            <span class="sc-pad-pill-dot" data-loop-indicator="${deckId}"></span>
          </button>
          <button class="sc-pad-pill ${cls} ${padOpen === 'CUES' ? 'is-active' : ''}" data-action="desk-pad-toggle" data-deck="${deckId}" data-mode="CUES">
            <span>SMART FX</span>
          </button>
          <button class="sc-pad-pill ${cls} ${padOpen === 'MACROS' ? 'is-active' : ''}" data-action="desk-pad-toggle" data-deck="${deckId}" data-mode="MACROS">
            <span>${this.locale === 'ru' ? 'СЭМПЛЕР' : 'SAMPLER'}</span>
          </button>
        </div>

        <div class="sc-desk-pad-drawer">
          <div class="sc-desk-pad-pane" data-desk-pane="LOOPS">
            <div class="sc-loop-tools">
              <button class="sc-loop-tool-btn" data-action="beat-jump" data-deck="${deckId}" data-beats="-4" title="Jump back 4 beats">«4B</button>
              <button class="sc-loop-tool-btn" data-action="beat-jump" data-deck="${deckId}" data-beats="4" title="Jump forward 4 beats">4B»</button>
              <button class="sc-loop-tool-btn" data-action="loop-half" data-deck="${deckId}">÷2</button>
              <button class="sc-loop-tool-btn" data-action="loop-double" data-deck="${deckId}">×2</button>
              <button class="sc-loop-tool-btn is-tap" data-action="tap-tempo" data-deck="${deckId}">TAP</button>
              <button class="sc-loop-tool-btn is-slip" data-action="slip-toggle" data-deck="${deckId}" data-slip-btn="${deckId}">SLIP</button>
            </div>
            <div class="sc-loop-grid">
              ${LOOP_SIZES.map(
                (lp) =>
                  `<button class="sc-loop-pad ${cls}" data-action="loop-set" data-deck="${deckId}" data-beats="${lp.beats}" data-loop-pad="${deckId}:${lp.beats}">${lp.label}</button>`
              ).join('')}
            </div>
          </div>

          <div class="sc-desk-pad-pane" data-desk-pane="CUES">
            ${this.renderSmartFxGridHtml()}
          </div>

          <div class="sc-desk-pad-pane" data-desk-pane="MACROS">
            ${this.renderCompactSamplerGridHtml()}
          </div>
        </div>
      </div>

      <div class="sc-deck-transport">
        <button class="sc-hw-btn is-cue" id="deskCue${deckId}" data-action="cue" data-deck="${deckId}">CUE</button>
        <button class="sc-hw-btn is-play ${cls}" id="deskPlay${deckId}" data-action="play" data-deck="${deckId}">PLAY</button>
        <button class="sc-hw-btn is-loop ${cls}" id="deskLoop${deckId}" data-action="loop" data-deck="${deckId}">LOOP</button>
        <button class="sc-hw-btn is-sync" id="deskSync${deckId}" data-action="sync" data-deck="${deckId}">SYNC</button>
      </div>
    `;
  }

  private renderMobileJogCardHtml(deckId: DeckId): string {
    const cls = deckId === 'A' ? 'is-a' : 'is-b';
    const d = this.engineState.decks[deckId];
    return `
      <div class="sc-mob-jog-col ${cls}" data-mob-deck="${deckId}">
        <div class="sc-deck-wave-wrap is-mob ${cls}" title="${this.tr('tooltipWaveSeek')}">
          <canvas class="sc-deck-wave-canvas" data-deck-wave="${deckId}"></canvas>
        </div>
        <div class="sc-smart-hooks-row is-mob" data-smart-hooks="${deckId}" role="group" aria-label="${this.tr('smartHooksAria')}" hidden></div>
        <div class="sc-mob-jog-stage-row ${cls}">
          <div class="sc-mob-jog-fit">
            <div class="sc-jog-shell sc-jog-shell-mob ${cls} ${d.hasTrack ? '' : 'is-empty'}" data-jog="${deckId}">
              <canvas class="sc-jog-3layer-canvas" data-jog-canvas="${deckId}"></canvas>
              <div class="sc-jog-hub ${cls}" data-jog-hub="${deckId}">
                <span class="sc-jog-emblem">${deckId}</span>
                <span class="sc-jog-bpm" id="mobJogBpm${deckId}">${d.hasTrack ? d.bpm.toFixed(1) : this.tr('loadShort')}</span>
                <span class="sc-jog-loop-chip" id="mobJogLoop${deckId}"></span>
              </div>
            </div>
          </div>

          <div class="sc-mob-solo-pitch">
            <span class="sc-tempo-cap">BPM</span>
            <div class="sc-vfader sc-vfader-pitch sc-vfader-mob-solo ${cls}" data-vfader="pitch-${deckId}" role="slider" aria-label="Deck ${deckId} Tempo">
              <div class="sc-vfader-track">
                <div class="sc-vfader-center-mark"></div>
                <div class="sc-vfader-fill" data-vf-fill="pitch-${deckId}"></div>
              </div>
              <div class="sc-vfader-thumb" data-vf-thumb="pitch-${deckId}"></div>
            </div>
            <span class="sc-tempo-val" data-pitch-val="${deckId}">0.0%</span>
          </div>
        </div>
      </div>
    `;
  }

  private renderMobileCarouselHtml(): string {
    const targetDeck = this.carouselDeck;
    const cls = targetDeck === 'A' ? 'is-a' : 'is-b';

    return `
      <div class="sc-carousel-dock" id="scCarouselDock">
        <div class="sc-carousel-tray" id="scCarouselTray">
          <div class="sc-carousel-tray-head">
            <div class="sc-carousel-deck-switch">
              <button class="sc-cdeck-btn is-a ${targetDeck === 'A' ? 'is-active' : ''}" data-action="carousel-deck" data-deck="A">DECK A</button>
              <button class="sc-cdeck-btn is-b ${targetDeck === 'B' ? 'is-active' : ''}" data-action="carousel-deck" data-deck="B">DECK B</button>
            </div>
            <div class="sc-carousel-dots" aria-hidden="true">
              <span class="sc-cdot ${this.carouselMode === 'LOOPS' ? 'is-active' : ''}" data-cdot="LOOPS"></span>
              <span class="sc-cdot ${this.carouselMode === 'CUES' ? 'is-active' : ''}" data-cdot="CUES"></span>
              <span class="sc-cdot ${this.carouselMode === 'FX' ? 'is-active' : ''}" data-cdot="FX"></span>
            </div>
            <button class="sc-carousel-close" data-action="carousel-close" aria-label="Close pads">⌄</button>
          </div>

          <div class="sc-carousel-track" id="scCarouselTrack">
            <!-- Slide 1: BEAT LOOPS + TAP TEMPO -->
            <div class="sc-carousel-slide" data-slide="LOOPS">
              <div class="sc-loop-tools">
                <button class="sc-loop-tool-btn" data-action="beat-jump" data-beats="-4" title="Jump back 4 beats">«4B</button>
                <button class="sc-loop-tool-btn" data-action="beat-jump" data-beats="4" title="Jump forward 4 beats">4B»</button>
                <button class="sc-loop-tool-btn" data-action="loop-half">÷2</button>
                <button class="sc-loop-tool-btn" data-action="loop-double">×2</button>
                <button class="sc-loop-tool-btn is-tap" data-action="tap-tempo">TAP</button>
                <button class="sc-loop-tool-btn is-slip" data-action="slip-toggle" id="mobSlipBtn">SLIP</button>
              </div>
              <div class="sc-loop-grid">
                ${LOOP_SIZES.map(
                  (lp) =>
                    `<button class="sc-loop-pad ${cls}" data-action="loop-set" data-beats="${lp.beats}" data-mob-loop-pad="${lp.beats}">${lp.label}</button>`
                ).join('')}
              </div>
            </div>

            <!-- Slide 2: SMART FX (2x4 edjing FX Pads) -->
            <div class="sc-carousel-slide" data-slide="CUES">
              ${this.renderSmartFxGridHtml()}
            </div>

            <!-- Slide 3: SAMPLER (2x4 Color-Underlined Pads) -->
            <div class="sc-carousel-slide" data-slide="FX">
              ${this.renderCompactSamplerGridHtml()}
            </div>
          </div>
        </div>

        <div class="sc-carousel-launcher" role="tablist" aria-label="Performance pads">
          <button class="sc-launcher-btn ${this.carouselOpen && this.carouselMode === 'LOOPS' ? 'is-active' : ''}" data-action="carousel-open" data-mode="LOOPS">
            <span data-i18n-pad="LOOPS">${this.tr('loops')}</span>
            <span class="sc-pad-pill-dot" id="mobLoopDot"></span>
          </button>
          <button class="sc-launcher-btn ${this.carouselOpen && this.carouselMode === 'CUES' ? 'is-active' : ''}" data-action="carousel-open" data-mode="CUES">
            <span>SMART FX</span>
          </button>
          <button class="sc-launcher-btn ${this.carouselOpen && this.carouselMode === 'FX' ? 'is-active' : ''}" data-action="carousel-open" data-mode="FX">
            <span>${this.locale === 'ru' ? 'СЭМПЛЕР' : 'SAMPLER'}</span>
          </button>
        </div>
      </div>
    `;
  }

  private renderSpectralBalanceStripHtml(): string {
    const bands: { key: 'low' | 'mid' | 'high' | 'full'; label: string }[] = [
      { key: 'low', label: 'LOW' },
      { key: 'mid', label: 'MID' },
      { key: 'high', label: 'HIGH' },
      { key: 'full', label: 'FULL' },
    ];
    return `
      <div class="sc-spec-strip" aria-label="4-band acoustic balance A vs B">
        ${bands
          .map(
            (b) => `
          <div class="sc-spec-pill">
            <span class="sc-spec-lbl">${b.label}</span>
            <div class="sc-spec-dual">
              <div class="sc-spec-track is-a"><div class="sc-spec-fill is-a" data-band-bar="${b.key}A"></div></div>
              <div class="sc-spec-track is-b"><div class="sc-spec-fill is-b" data-band-bar="${b.key}B"></div></div>
            </div>
          </div>`
          )
          .join('')}
      </div>
    `;
  }

  private renderKnobHtml(
    deckId: DeckId,
    param: 'filter' | 'eqHigh' | 'eqMid' | 'eqLow',
    label: string,
    hasKill = false
  ): string {
    const cls = deckId === 'A' ? 'is-a' : 'is-b';
    const killBand = param === 'eqHigh' ? 'high' : param === 'eqMid' ? 'mid' : param === 'eqLow' ? 'low' : '';
    return `
      <div class="sc-knob-unit ${cls}">
        <div class="sc-knob ${cls}" data-knob="${deckId}:${param}" title="${label} — drag up/down, double-tap reset">
          <svg viewBox="0 0 64 64" class="sc-knob-svg" aria-hidden="true">
            <line x1="32" y1="3" x2="32" y2="7" class="sc-knob-zero"/>
            <path d="M 13 49 A 25 25 0 1 1 51 49" class="sc-knob-track"/>
            <path d="M 13 49 A 25 25 0 1 1 51 49" class="sc-knob-arc" id="kArc_${deckId}_${param}"/>
          </svg>
          <div class="sc-knob-cap" id="kCap_${deckId}_${param}">
            <span class="sc-knob-indicator"></span>
          </div>
        </div>
        ${
          hasKill
            ? `<button class="sc-knob-lbl is-killable" id="kKill_${deckId}_${killBand}" data-action="eq-kill" data-deck="${deckId}" data-band="${killBand}" title="Tap to Kill ${label}">${label}</button>`
            : `<span class="sc-knob-lbl">${label}</span>`
        }
      </div>
    `;
  }

  private renderCrossfaderHtml(prefix: 'desk' | 'mob'): string {
    return `
      <div class="sc-xfader-row">
        <span class="sc-xf-end is-a">A</span>
        <div class="sc-xfader" data-xfader="${prefix}" role="slider" aria-label="Crossfader">
          <div class="sc-xfader-rail">
            <div class="sc-xfader-energy-glow" data-xf-glow="${prefix}"></div>
            <div class="sc-xfader-center-tick"></div>
          </div>
          <div class="sc-xfader-thumb" id="xfThumb_${prefix}"></div>
        </div>
        <span class="sc-xf-end is-b">B</span>
      </div>
    `;
  }

  private buildMeterSegmentsHtml(count: number): string {
    let html = '';
    for (let i = 0; i < count; i++) {
      const zone = i >= count - 2 ? 'is-red' : i >= count - 4 ? 'is-amber' : 'is-green';
      html += `<span class="sc-led-seg ${zone}"></span>`;
    }
    return html;
  }

  private initCanvasesAndHandles(): void {
    const autoCanvas = document.getElementById('mixAutoCanvas') as HTMLCanvasElement | null;
    if (autoCanvas) {
      this.mixAutoCanvasRenderer = new MixAutoPlanCanvasRenderer(autoCanvas);
      this.scheduler.observeSurface('mixAuto', autoCanvas);
    }

    const xyCanvas = document.getElementById('fxXyCanvas') as HTMLCanvasElement | null;
    if (xyCanvas) {
      this.fxXyRenderer = new FxXyPadRenderer(xyCanvas);
      this.scheduler.observeSurface('fxXy', xyCanvas);
      this.bindFxXyPad(xyCanvas);
    }

    this.jogCanvases = { A: [], B: [] };
    this.jogShells = { A: [], B: [] };
    this.deckWaveRenderers = { A: [], B: [] };
    this.root.querySelectorAll<HTMLElement>('[data-jog]').forEach((shell) => {
      const id = shell.dataset.jog as DeckId;
      this.jogShells[id].push(shell);
    });

    this.offscreenJogActive = false;
    const allowOffscreenJog =
      this.platformProfile.proMotionTouchBoostEligible && performanceGuard.tier === 'ultra';
    this.root.querySelectorAll<HTMLCanvasElement>('[data-jog-canvas]').forEach((c) => {
      const id = c.dataset.jogCanvas as DeckId;
      const idx = this.jogCanvases[id].length;
      const acquired = acquireJogCanvasContext(c, allowOffscreenJog);
      if (acquired.offscreenActive) {
        this.offscreenJogActive = true;
      }
      const entry = {
        canvas: c,
        ctx: acquired.ctx,
        offscreenCanvas: acquired.offscreenCanvas,
        offscreenActive: acquired.offscreenActive,
        cssSize: 0,
        dpr: 1,
        ro: null as ResizeObserver | null,
      };
      this.syncSingleJogCanvasSize(entry);
      if (typeof ResizeObserver !== 'undefined') {
        entry.ro = new ResizeObserver(() => this.syncSingleJogCanvasSize(entry));
        entry.ro.observe(c);
      }
      this.jogCanvases[id].push(entry);
      this.scheduler.observeSurface(`jog_${id}_${idx}`, c);
    });
    this.root.querySelectorAll<HTMLCanvasElement>('[data-deck-wave]').forEach((c) => {
      const id = c.dataset.deckWave as DeckId;
      const idx = this.deckWaveRenderers[id].length;
      const renderer = new DeckRgbWaveformRenderer(c, id);
      renderer.setEmptyPlaceholder(this.tr('waveEmptyPlaceholder'));
      this.deckWaveRenderers[id].push(renderer);
      this.scheduler.observeSurface(`wave_${id}_${idx}`, c);
      this.bindDeckWaveformSeek(c, id);
    });

    this.arAppEl = this.root.querySelector<HTMLElement>('.sc-app');
    const stA = this.jogSkinManager.getDeckSkinState('A');
    const stB = this.jogSkinManager.getDeckSkinState('B');
    this.syncJogHubAccentCssVar('A', stA.accentRgb.r, stA.accentRgb.g, stA.accentRgb.b);
    this.syncJogHubAccentCssVar('B', stB.accentRgb.r, stB.accentRgb.g, stB.accentRgb.b);

    this.lastPerfTier = '';
    this.lastMixPhase = '';
    this.lastPhaseQ = -9999;

    this.vuMasterLSegs = Array.from(document.querySelectorAll('#masterMeterL .sc-led-seg'));
    this.vuMasterRSegs = Array.from(document.querySelectorAll('#masterMeterR .sc-led-seg'));
    this.vuMixLSegs = Array.from(document.querySelectorAll('#mixVuL .sc-led-seg'));
    this.vuMixRSegs = Array.from(document.querySelectorAll('#mixVuR .sc-led-seg'));
    this.vuChASegs = Array.from(document.querySelectorAll('#chVuA .sc-led-seg'));
    this.vuChBSegs = Array.from(document.querySelectorAll('#chVuB .sc-led-seg'));

    this.bandBars = {
      lowA: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="lowA"]')),
      lowB: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="lowB"]')),
      midA: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="midA"]')),
      midB: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="midB"]')),
      highA: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="highA"]')),
      highB: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="highB"]')),
      fullA: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="fullA"]')),
      fullB: Array.from(this.root.querySelectorAll<HTMLElement>('[data-band-bar="fullB"]')),
    };

    // Cache hot-path DOM handles once for zero-query 120 FPS sync
    this.xfDesk = document.getElementById('xfThumb_desk');
    this.xfMob = document.getElementById('xfThumb_mob');
    this.xfGlows = Array.from(this.root.querySelectorAll<HTMLElement>('[data-xf-glow]'));
    this.hudPhasePipA = document.getElementById('hudPhasePipA');
    this.hudPhasePipB = document.getElementById('hudPhasePipB');
    this.hudPhaseTrack = document.getElementById('hudPhaseTrack');
    this.autoModeBtns = Array.from(this.root.querySelectorAll<HTMLElement>('.sc-auto-mode-bar [data-action="auto-mode"]'));
    this.carouselOpenBtns = Array.from(this.root.querySelectorAll<HTMLElement>('[data-action="carousel-open"]'));
    this.carouselDots = Array.from(this.root.querySelectorAll<HTMLElement>('[data-cdot]'));
    this.carouselDeckBtns = Array.from(this.root.querySelectorAll<HTMLElement>('[data-action="carousel-deck"]'));
    this.stemDeckBtns = Array.from(this.root.querySelectorAll<HTMLElement>('[data-action="stem-deck"]'));
    this.fxSelectBtns = Array.from(this.root.querySelectorAll<HTMLElement>('[data-action="fx-select"]'));

    this.mobLoopPads = Array.from(this.root.querySelectorAll<HTMLElement>('[data-mob-loop-pad]')).map((el) => ({
      el,
      beats: Number(el.dataset.mobLoopPad),
    }));
    this.mobHotCuePads = [0, 1, 2, 3].map((i) =>
      this.root.querySelector<HTMLElement>(`[data-mob-hotcue-pad="${i}"]`)
    );
    this.mobHotCueTimes = [0, 1, 2, 3].map((i) =>
      this.root.querySelector<HTMLElement>(`[data-mob-hotcue-time="${i}"]`)
    );
    this.mobHotCueClears = [0, 1, 2, 3].map((i) =>
      this.root.querySelector<HTMLElement>(`[data-mob-hotcue-clear="${i}"]`)
    );

    this.masterCompLed = document.getElementById('masterCompLed');
    this.mobMacroPads = TRANSITION_MACROS.map((m) => ({
      el: this.root.querySelector<HTMLElement>(`[data-mob-macro-pad="${m.id}"]`)!,
      macro: m.id,
    })).filter((p) => Boolean(p.el));

    for (const id of ['A', 'B'] as DeckId[]) {
      this.pitchVals[id] = Array.from(this.root.querySelectorAll<HTMLElement>(`[data-pitch-val="${id}"]`));
      this.pitchThumbs[id] = Array.from(this.root.querySelectorAll<HTMLElement>(`[data-vf-thumb="pitch-${id}"]`));
      this.pitchFills[id] = Array.from(this.root.querySelectorAll<HTMLElement>(`[data-vf-fill="pitch-${id}"]`));
      this.deskPadShells[id] = this.root.querySelector<HTMLElement>(`[data-desk-pad-shell="${id}"]`);
      this.deskPadToggleBtns[id] = Array.from(
        this.root.querySelectorAll<HTMLElement>(`[data-action="desk-pad-toggle"][data-deck="${id}"]`)
      );
      this.deskLoopIndicators[id] = this.root.querySelector<HTMLElement>(`[data-loop-indicator="${id}"]`);
      this.deskCueIndicators[id] = this.root.querySelector<HTMLElement>(`[data-cue-indicator="${id}"]`);
      this.deskMacroIndicators[id] = this.root.querySelector<HTMLElement>(`[data-macro-indicator="${id}"]`);
      this.deskSlipBtns[id] = this.root.querySelector<HTMLElement>(`[data-slip-btn="${id}"]`);
      this.deskLoopPads[id] = LOOP_SIZES.map((lp) => ({
        el: this.root.querySelector<HTMLElement>(`[data-loop-pad="${id}:${lp.beats}"]`)!,
        beats: lp.beats,
      })).filter((p) => Boolean(p.el));
      this.deskHotCuePads[id] = [0, 1, 2, 3].map((i) =>
        this.root.querySelector<HTMLElement>(`[data-hotcue-pad="${id}:${i}"]`)
      );
      this.deskHotCueTimes[id] = [0, 1, 2, 3].map((i) =>
        this.root.querySelector<HTMLElement>(`[data-hotcue-time="${id}:${i}"]`)
      );
      this.deskHotCueClears[id] = [0, 1, 2, 3].map((i) =>
        this.root.querySelector<HTMLElement>(`[data-hotcue-clear="${id}:${i}"]`)
      );
      this.deskMacroPads[id] = TRANSITION_MACROS.map((m) => ({
        el: this.root.querySelector<HTMLElement>(`[data-desk-macro-pad="${id}:${m.id}"]`)!,
        macro: m.id,
      })).filter((p) => Boolean(p.el));
    }

    this.bindJogPointers();
    this.bindKnobPointers();
    this.bindVerticalFaders();
    this.bindCrossfaders();
    this.bindStemFaders();
    this.bindCarouselScroll();
  }

  private bindDeckWaveformSeek(canvas: HTMLCanvasElement, deckId: DeckId): void {
    const rSig = this.renderAbort.signal;
    let lastMoveMs = 0;
    const seekFromEvent = (e: PointerEvent, isInitialTap: boolean): void => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 4) return;
      const x01 = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const now = performance.now();
      const dtSec = lastMoveMs > 0 ? Math.max(0.008, (now - lastMoveMs) / 1000) : 0.025;
      lastMoveMs = now;
      this.engine.scrubWaveform(deckId, x01, dtSec, isInitialTap);
    };
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        this.haptics.prepare('light');
        this.proMotionBoost.beginTouchBoost(`wave-${deckId}`);
        this.engine.unlockAudioForMobileGesture();
        void this.engine.initAudio();
        canvas.setPointerCapture(e.pointerId);
        lastMoveMs = performance.now();
        seekFromEvent(e, true);
      },
      { signal: rSig }
    );
    canvas.addEventListener(
      'pointermove',
      (e) => {
        if (!canvas.hasPointerCapture(e.pointerId)) return;
        seekFromEvent(e, false);
      },
      { signal: rSig }
    );
    const end = (e: PointerEvent) => {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      this.proMotionBoost.endTouchBoost(`wave-${deckId}`);
      this.engine.endWaveformScrub(deckId);
    };
    canvas.addEventListener('pointerup', end, { signal: rSig });
    canvas.addEventListener('pointercancel', end, { signal: rSig });
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.engineState.decks[deckId].hasTrack) return;
        e.preventDefault();
        this.engine.unlockAudioForMobileGesture();
        void this.engine.initAudio();
        const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(rawDelta) < 0.5) return;
        const deltaDeg = Math.max(-72, Math.min(72, rawDelta * 0.42));
        this.engine.wheelScrubJog(deckId, deltaDeg);
        const d = this.engineState.decks[deckId];
        this.showLiveHud(
          `SCRUB ${deckId} · ${fmtTime(d.currentTime)} · ${deltaDeg > 0 ? 'FWD' : 'REV'}`,
          deckId
        );
        this.hideLiveHud(420);
      },
      { passive: false, signal: rSig }
    );
  }

  private disposeRenderers(): void {
    this.renderAbort.abort();
    this.renderAbort = new AbortController();
    this.jogTouchController.unbindAll();
    this.scheduler.clearObservedSurfaces();
    this.mixAutoCanvasRenderer?.dispose();
    this.fxXyRenderer?.dispose();
    for (const entry of [...this.jogCanvases.A, ...this.jogCanvases.B]) {
      entry.ro?.disconnect();
      entry.ro = null;
      if (entry.offscreenCanvas) {
        entry.offscreenCanvas.width = 0;
        entry.offscreenCanvas.height = 0;
        entry.offscreenCanvas = null;
      } else {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      }
    }
    this.offscreenJogActive = false;
    for (const w of [...this.deckWaveRenderers.A, ...this.deckWaveRenderers.B]) w.dispose();
    this.mixAutoCanvasRenderer = null;
    this.fxXyRenderer = null;
    this.jogCanvases = { A: [], B: [] };
    this.deckWaveRenderers = { A: [], B: [] };
  }

  private scheduleCanvasResize(delayMs: number): void {
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = null;
      this.resizeAllCanvases();
    }, delayMs);
  }

  private bindGlobalEvents(): void {
    const sig = this.windowAbort.signal;

    this.root.addEventListener(
      'click',
      (ev) => {
        const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
        if (!target) return;
        void this.engine.initAudio();
        this.handleActionClick(target, ev.shiftKey);
      },
      { signal: sig }
    );

    this.root.addEventListener(
      'input',
      (ev) => {
        const el = ev.target as HTMLElement | null;
        if (el?.id === 'scCrateSearch') {
          this.crateSearchQuery = (el as HTMLInputElement).value;
          this.updateCrateListHtml();
        } else if (el?.id === 'scStreamSearch') {
          this.streamQuery = (el as HTMLInputElement).value;
          this.scheduleStreamingSearch(false);
        } else if (el?.id === 'scStreamPlaylistUrl') {
          this.streamPlaylistInput = (el as HTMLInputElement).value;
        }
      },
      { signal: sig }
    );

    this.root.addEventListener(
      'keydown',
      (ev) => {
        const el = ev.target as HTMLElement | null;
        if (el?.id === 'scStreamSearch' && ev.key === 'Enter') {
          ev.preventDefault();
          this.streamQuery = (el as HTMLInputElement).value;
          this.scheduleStreamingSearch(true);
        } else if (el?.id === 'scStreamPlaylistUrl' && ev.key === 'Enter') {
          ev.preventDefault();
          this.streamPlaylistInput = (el as HTMLInputElement).value;
          void this.handleImportPlaylist(this.streamPlaylistInput);
        }
      },
      { signal: sig }
    );

    this.root.addEventListener(
      'change',
      (ev) => {
        const el = ev.target as HTMLElement | null;
        if (el?.id === 'midiProfileSel') {
          const val = (el as HTMLSelectElement).value as MidiControllerProfileId;
          this.midi.setProfile(val, true);
          this.renderDrawerBody();
        }
      },
      { signal: sig }
    );

    this.root.addEventListener(
      'toggle',
      (ev) => {
        const el = ev.target as HTMLDetailsElement | null;
        if (el?.id === 'scDiagDetails') {
          this.diagnosticsOpen = el.open;
          if (el.open) {
            this.lastDiagUpdateMs = 0;
            this.refreshDiagnosticsCardDom();
          }
        }
      },
      { capture: true, signal: sig }
    );

    window.addEventListener('dragover', (e) => e.preventDefault(), { signal: sig });
    window.addEventListener(
      'drop',
      (e) => {
        e.preventDefault();
        const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length === 0) return;
        if (files.length >= 2) {
          void this.handleMultiTrackLiveSet(files);
          return;
        }
        const deck: DeckId = e.clientX < window.innerWidth * 0.5 ? 'A' : 'B';
        void this.handleFileImport(deck, files[0]);
      },
      { signal: sig }
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLTextAreaElement
        ) {
          return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.code === 'Space') {
          e.preventDefault();
          this.engine.unlockAudioForMobileGesture();
          void this.engine.initAudio();
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          if (!this.engineState.decks[targetDeck].hasTrack) {
            this.showToast(`Load a track onto Deck ${targetDeck}`);
          } else {
            void this.engine.togglePlay(targetDeck);
          }
        } else if (e.code === 'KeyQ' || e.code === 'KeyW') {
          const targetDeck: DeckId = e.code === 'KeyW' ? 'B' : 'A';
          this.engine.cueDeck(targetDeck);
        } else if (e.code === 'KeyL') {
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          if (!this.engine.toggleLoop(targetDeck, 4)) {
            this.showToast(`Load a track onto Deck ${targetDeck}`);
          }
        } else if (e.code === 'KeyS') {
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          this.engine.syncDeck(targetDeck);
        } else if (e.code === 'KeyG') {
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          if (this.engine.alignDownbeatHere(targetDeck)) {
            this.showLiveHud(`GRID ${targetDeck} · DOWNBEAT LOCKED`, targetDeck);
            this.hideLiveHud(750);
          }
        } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          const deltaMs = e.code === 'BracketRight' ? 15 : -15;
          if (this.engine.nudgeBeatGrid(targetDeck, deltaMs)) {
            const offset = this.engineState.decks[targetDeck].beatGridOffsetSec;
            this.showLiveHud(
              `GRID ${targetDeck} · ${deltaMs > 0 ? '+' : ''}${deltaMs}ms (${offset.toFixed(2)}s)`,
              targetDeck
            );
            this.hideLiveHud(650);
          }
        } else if (
          e.code === 'Digit1' ||
          e.code === 'Digit2' ||
          e.code === 'Digit3' ||
          e.code === 'Digit4'
        ) {
          const slot = Number(e.code.slice(5)) - 1;
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          const res = this.engine.jumpHotCue(targetDeck, slot);
          if (res === 'saved') {
            this.showLiveHud(`DECK ${targetDeck} · CUE ${slot + 1} SET`, targetDeck);
            this.hideLiveHud(550);
          }
        } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
          e.preventDefault();
          const step = e.shiftKey ? 0.015 : 0.06;
          const delta = e.code === 'ArrowLeft' ? -step : step;
          this.engine.setCrossfader(this.engineState.crossfader + delta, true);
        } else if (e.code === 'Minus' || e.code === 'Equal') {
          const targetDeck: DeckId = e.shiftKey ? 'B' : 'A';
          const deltaPct = e.code === 'Equal' ? 0.2 : -0.2;
          this.engine.nudgePitch(targetDeck, deltaPct);
          const d = this.engineState.decks[targetDeck];
          if (d.hasTrack) {
            this.showLiveHud(
              `TEMPO ${targetDeck} · ${d.pitchOffsetPercent >= 0 ? '+' : ''}${d.pitchOffsetPercent.toFixed(1)}% (${d.bpm.toFixed(1)} BPM)`,
              targetDeck
            );
            this.hideLiveHud(500);
          }
        } else if (e.code === 'KeyB') {
          const active = this.engine.swapBass();
          this.showToast(`Bass → Deck ${active}`);
        } else if (e.code === 'KeyM') {
          void this.engine.initAudio();
          if (!this.engine.toggleMixAuto()) {
            this.showToast('Load tracks on Decks A & B first');
          }
        } else if (e.code === 'Escape') {
          if (this.activeDrawer) {
            this.closeDrawer();
          } else if (this.carouselOpen) {
            this.carouselOpen = false;
            this.syncLayoutMode();
            this.syncPerformancePadsDom();
            this.scheduleCanvasResize(240);
          }
        }
      },
      { signal: sig }
    );

    window.addEventListener(
      'resize',
      () => {
        const nowDesk = window.innerWidth >= 960;
        if (nowDesk !== this.isDesktop) {
          this.isDesktop = nowDesk;
          this.syncLayoutMode();
        }
        this.resizeAllCanvases();
      },
      { signal: sig }
    );
  }

  private syncSingleJogCanvasSize(entry: {
    canvas: HTMLCanvasElement;
    ctx: Overlay2DContextLike | null;
    offscreenCanvas: OffscreenCanvas | null;
    offscreenActive: boolean;
    cssSize: number;
    dpr: number;
  }): void {
    const rect = entry.canvas.getBoundingClientRect();
    const targetSurface = entry.offscreenCanvas ?? entry.canvas;
    if (rect.width < 8 || rect.height < 8) {
      if (entry.cssSize !== 0 || targetSurface.width > 1 || targetSurface.height > 1) {
        entry.cssSize = 0;
        targetSurface.width = 0;
        targetSurface.height = 0;
      }
      return;
    }
    const size = Math.max(80, Math.round(Math.min(rect.width, rect.height)));
    const dpr = Math.min(window.devicePixelRatio || 1, performanceGuard.maxDpr);
    if (size === entry.cssSize && Math.abs(dpr - entry.dpr) < 0.01) return;
    entry.cssSize = size;
    entry.dpr = dpr;
    targetSurface.width = Math.max(1, Math.round(size * dpr));
    targetSurface.height = Math.max(1, Math.round(size * dpr));
  }

  private resizeAllCanvases(): void {
    this.mixAutoCanvasRenderer?.syncSize();
    this.fxXyRenderer?.syncSize();
    for (const entry of this.jogCanvases.A) this.syncSingleJogCanvasSize(entry);
    for (const entry of this.jogCanvases.B) this.syncSingleJogCanvasSize(entry);
    for (const w of this.deckWaveRenderers.A) w.syncSize();
    for (const w of this.deckWaveRenderers.B) w.syncSize();
  }

  private promptLoadDeck(deck: DeckId): void {
    this.crateTargetDeck = deck;
    if (this.crateState.items.length > 0) {
      this.openDrawer('crate');
    } else {
      this.fileInput.click();
    }
  }

  private handleActionClick(el: HTMLElement, shiftKey = false): void {
    const action = el.dataset.action;
    const deck = el.dataset.deck as DeckId | undefined;

    switch (action) {
      case 'mob-tab': {
        const tab = el.dataset.tab as MobileTab;
        this.mobileTab = tab;
        if (tab !== 'DECKS') this.desktopCenterTab = tab;
        this.syncLayoutMode();
        break;
      }
      case 'center-tab': {
        const tab = el.dataset.tab as DesktopCenterTab;
        this.desktopCenterTab = tab;
        if (tab !== 'FX') this.mobileTab = tab;
        this.syncLayoutMode();
        break;
      }
      case 'mix-mode': {
        this.mixSubMode = el.dataset.mode as MixSubMode;
        this.syncLayoutMode();
        break;
      }
      case 'deck-view': {
        const view = el.dataset.view as DeckFocusView;
        this.deckView = view;
        if (view === 'A' || view === 'B') {
          this.carouselDeck = view;
        }
        this.syncLayoutMode();
        this.syncPerformancePadsDom();
        this.scheduleCanvasResize(220);
        break;
      }
      case 'carousel-open': {
        const mode = el.dataset.mode as PadCarouselMode;
        if (this.carouselOpen && this.carouselMode === mode) {
          this.carouselOpen = false;
        } else {
          this.carouselOpen = true;
          this.carouselMode = mode;
        }
        this.syncLayoutMode();
        this.syncPerformancePadsDom();
        if (this.carouselOpen) {
          this.scrollCarouselToMode(mode, true);
        }
        this.scheduleCanvasResize(240);
        break;
      }
      case 'carousel-close': {
        this.carouselOpen = false;
        this.syncLayoutMode();
        this.syncPerformancePadsDom();
        this.scheduleCanvasResize(240);
        break;
      }
      case 'carousel-deck': {
        if (deck) {
          this.carouselDeck = deck;
          this.syncPerformancePadsDom();
        }
        break;
      }
      case 'desk-pad-toggle': {
        if (deck) {
          const mode = el.dataset.mode as 'LOOPS' | 'CUES' | 'MACROS';
          this.deskPadOpen[deck] = this.deskPadOpen[deck] === mode ? null : mode;
          this.syncPerformancePadsDom();
          this.scheduleCanvasResize(220);
        }
        break;
      }
      case 'load-deck': {
        if (deck) this.promptLoadDeck(deck);
        break;
      }
      case 'play': {
        if (deck) {
          this.engine.unlockAudioForMobileGesture();
          if (!this.engineState.decks[deck].hasTrack) {
            this.showToast(`Load a track onto Deck ${deck}`);
            this.promptLoadDeck(deck);
          } else if (!this.engineState.decks[deck].isPlaying) {
            // Switch host AVAudioSession + navigator.audioSession to playback STRICTLY before play
            void this.nativeBridge.audioSession.beginIosAudioPlaybackPrep().then(() => {
              void this.engine.togglePlay(deck);
            });
          } else {
            void this.engine.togglePlay(deck);
          }
        }
        break;
      }
      case 'cue': {
        if (deck) this.engine.cueDeck(deck);
        break;
      }
      case 'sync': {
        if (deck) {
          const d = this.engineState.decks[deck];
          if (!d.hasTrack) {
            this.promptLoadDeck(deck);
            break;
          }
          if (shiftKey) {
            if (this.engine.alignDownbeatHere(deck)) {
              this.showLiveHud(`GRID ${deck} · DOWNBEAT LOCKED`, deck);
              this.hideLiveHud(750);
            } else {
              this.showToast(`Load a track onto Deck ${deck}`);
            }
            break;
          }
          const other = this.engineState.decks[deck === 'A' ? 'B' : 'A'];
          if (!other.hasTrack) {
            this.showToast('Load tracks on both decks to sync');
            break;
          }
          this.engine.syncDeck(deck);
          this.showToast(`Deck ${deck} synced`);
        }
        break;
      }
      case 'loop': {
        if (deck) {
          if (!this.engine.toggleLoop(deck, 4)) {
            this.showToast(`Load a track onto Deck ${deck}`);
          }
        }
        break;
      }
      case 'loop-set': {
        const target = deck ?? this.carouselDeck;
        const beats = Number(el.dataset.beats || '4');
        if (!this.engine.toggleLoop(target, beats)) {
          this.showToast(`Load a track onto Deck ${target}`);
        } else {
          const active = this.engine.state.decks[target].loopBeats;
          this.showLiveHud(
            active > 0 ? `DECK ${target} · LOOP ${active}B` : `DECK ${target} · LOOP OFF`,
            target
          );
          this.hideLiveHud(650);
        }
        break;
      }
      case 'loop-half': {
        const target = deck ?? this.carouselDeck;
        if (this.engine.halveLoop(target)) {
          this.showLiveHud(`DECK ${target} · LOOP ${this.engine.state.decks[target].loopBeats}B`, target);
          this.hideLiveHud(550);
        }
        break;
      }
      case 'loop-double': {
        const target = deck ?? this.carouselDeck;
        if (this.engine.doubleLoop(target)) {
          this.showLiveHud(`DECK ${target} · LOOP ${this.engine.state.decks[target].loopBeats}B`, target);
          this.hideLiveHud(550);
        }
        break;
      }
      case 'slip-toggle': {
        const target = deck ?? this.carouselDeck;
        this.engine.toggleSlipMode(target);
        const on = this.engine.state.decks[target].slipMode;
        this.showLiveHud(`DECK ${target} · SLIP ${on ? 'ON' : 'OFF'}`, target);
        this.hideLiveHud(550);
        break;
      }
      case 'tap-tempo': {
        const target = deck ?? this.carouselDeck;
        const bpm = this.engine.tapTempo(target);
        if (bpm !== null) {
          this.showLiveHud(`DECK ${target} · TAP ${bpm.toFixed(1)} BPM`, target);
          this.hideLiveHud(650);
        } else if (!this.engineState.decks[target].hasTrack) {
          this.showToast(`Load a track onto Deck ${target}`);
        } else {
          this.showLiveHud(`DECK ${target} · TAP AGAIN...`, target);
          this.hideLiveHud(750);
        }
        break;
      }
      case 'beat-jump': {
        const target = deck ?? this.carouselDeck;
        const beats = Number(el.dataset.beats || '4');
        if (!this.engine.beatJump(target, beats)) {
          this.showToast(`Load a track onto Deck ${target}`);
        } else {
          this.showLiveHud(`DECK ${target} · JUMP ${beats > 0 ? `+${beats}` : beats}B`, target);
          this.hideLiveHud(550);
        }
        break;
      }
      case 'autoset-load': {
        this.batchFileInput.click();
        break;
      }
      case 'native-crate-folder': {
        void this.nativeBridge.crate.pickCrateFolder().then((res) => {
          if (!res.cancelled && this.activeDrawer === 'queue') {
            this.renderDrawerBody();
          }
        });
        break;
      }
      case 'autoset-order-toggle': {
        const mode = this.engine.toggleAutoSetOrderMode();
        if (this.activeDrawer === 'queue' || (this.activeDrawer === 'setup' && this.setupTab === 'automix')) {
          this.renderDrawerBody();
        }
        this.showLiveHud(mode === 'SMART' ? 'QUEUE · SMART HARMONIC ORDER' : 'QUEUE · UPLOAD ORDER');
        this.hideLiveHud(800);
        break;
      }
      case 'autoset-skip-next': {
        // Hard Next: Stage 3 hardened skipNextInAutoSet() atomically aborts any active transition
        void this.engine.skipNextInAutoSet().then((ok) => {
          if (ok) {
            if (this.activeDrawer === 'queue') this.renderDrawerBody();
            const next = this.engine.state.autoSet.nextTitle;
            this.showLiveHud(next ? `NEXT · ${next.slice(0, 22)}` : 'HARD NEXT · QUEUE ADVANCED');
            this.hideLiveHud(850);
          } else {
            this.showToast('No next track in queue');
          }
        });
        break;
      }
      case 'queue-promote': {
        const id = el.dataset.id;
        if (!id) break;
        if (this.engineState.mixAuto.active) {
          this.showToast('Wait for active transition to finish');
          break;
        }
        void this.engine.promoteAutoSetItem(id).then((ok) => {
          if (ok) {
            this.renderDrawerBody();
            this.showToast('Queued next on standby deck');
          }
        });
        break;
      }
      case 'queue-remove': {
        const id = el.dataset.id;
        if (id && this.engine.removeAutoSetItem(id)) {
          this.renderDrawerBody();
        }
        break;
      }
      case 'crate-play-set': {
        void this.startLiveSetFromCrate();
        break;
      }
      case 'hotcue-tap': {
        this.haptics.prepare('medium');
        const target = deck ?? this.carouselDeck;
        const slot = Number(el.dataset.slot || '0');
        const res = this.engine.jumpHotCue(target, slot);
        if (res === 'empty') {
          this.showToast(`Load a track onto Deck ${target}`);
        } else if (res === 'saved') {
          this.haptics.impact('medium');
          const t = this.engine.state.decks[target].hotCues[slot] ?? 0;
          this.showLiveHud(`DECK ${target} · CUE ${slot + 1} SAVED (${fmtTime(t)})`, target);
          this.hideLiveHud(750);
        } else {
          this.haptics.impact('medium');
          this.showLiveHud(`DECK ${target} · JUMP CUE ${slot + 1}`, target);
          this.hideLiveHud(500);
        }
        break;
      }
      case 'hotcue-clear': {
        const target = deck ?? this.carouselDeck;
        const slot = Number(el.dataset.slot || '0');
        this.engine.clearHotCue(target, slot);
        this.showLiveHud(`DECK ${target} · CUE ${slot + 1} CLEARED`, target);
        this.hideLiveHud(500);
        break;
      }
      case 'eq-kill': {
        if (deck) {
          const band = el.dataset.band as 'low' | 'mid' | 'high';
          this.engine.toggleDeckEQKill(deck, band);
        }
        break;
      }
      case 'bass-swap': {
        const active = this.engine.swapBass();
        this.showToast(`Bass → Deck ${active}`);
        break;
      }
      case 'stem-deck': {
        if (deck) {
          this.stemDeck = deck;
          this.syncStemsDom();
        }
        break;
      }
      case 'stem-solo': {
        const stem = el.dataset.stem as StemName;
        this.engine.toggleDeckStemSolo(this.stemDeck, stem);
        break;
      }
      case 'stem-mute': {
        const stem = el.dataset.stem as StemName;
        this.engine.toggleDeckStemMute(this.stemDeck, stem);
        break;
      }
      case 'stem-reset': {
        this.engine.resetDeckStems(this.stemDeck);
        this.showToast(`Deck ${this.stemDeck} stems reset`);
        break;
      }
      case 'fx-select': {
        const fx = el.dataset.fx as Exclude<ActiveFxName, null>;
        this.engine.triggerFx(fx);
        this.syncFxDom();
        break;
      }
      case 'macro-trigger': {
        const target = deck ?? this.carouselDeck;
        const macro = el.dataset.macro as Exclude<TransitionMacroId, null>;
        if (!this.engineState.decks[target].hasTrack) {
          this.showToast(`Load a track onto Deck ${target}`);
          break;
        }
        const active = this.engine.triggerTransitionMacro(target, macro);
        const label =
          active === 'echo_out'
            ? `DECK ${target} · ECHO OUT`
            : active === 'filter_sweep'
              ? `DECK ${target} · FILTER SWEEP`
              : active === 'vinyl_brake'
                ? `DECK ${target} · VINYL BRAKE`
                : `DECK ${target} · MACRO OFF`;
        this.showLiveHud(label, target);
        this.hideLiveHud(750);
        break;
      }
      case 'open-automix-tune': {
        this.setupTab = 'automix';
        this.openDrawer('setup');
        break;
      }
      case 'auto-mode': {
        this.haptics.prepare('medium');
        const mode = el.dataset.mode as AutoMixMode;
        this.engine.setAutoMixMode(mode);
        this.haptics.impact('medium');
        if (this.activeDrawer === 'setup' && this.setupTab === 'automix') {
          this.renderDrawerBody();
        }
        break;
      }
      case 'mixauto-toggle': {
        if (this.engineState.autoSet.active && !this.engineState.mixAuto.active) {
          if (!this.engine.triggerNextAutoMixNow()) {
            this.showToast('Preparing next track...');
          }
          break;
        }
        if (!this.engine.toggleMixAuto()) {
          if (this.crateState.items.filter((i) => i.kind === 'track').length >= 2) {
            void this.startLiveSetFromCrate();
          } else {
            this.showToast('Select 2–10+ tracks for Live AutoMix');
            this.batchFileInput.click();
          }
        }
        break;
      }
      case 'mixauto-takeover': {
        if (this.engineState.autoSet.active) {
          this.engine.stopAutoSet();
          this.showToast('Live Set stopped · Manual control');
        } else {
          this.engine.manualTakeover();
          this.showToast('Manual control');
        }
        break;
      }
      case 'rec': {
        void this.handleRecordToggle();
        break;
      }
      case 'drawer': {
        const d = el.dataset.drawer as ActiveDrawer;
        if (this.activeDrawer === d) this.closeDrawer();
        else this.openDrawer(d);
        break;
      }
      case 'setup-tab': {
        this.setupTab = el.dataset.tab as SetupTab;
        this.renderDrawerBody();
        break;
      }
      case 'close-drawer': {
        this.closeDrawer();
        break;
      }
      case 'pwa-install': {
        if (this.pwaState.isInstallable) {
          void this.pwa.install().then((outcome) => {
            if (outcome === 'accepted') {
              this.showToast('ARTSS DJ installed');
            }
          });
        } else if (this.pwaState.isIOS && !this.pwaState.isInstalled) {
          const modal = this.byId('scIosInstallModal');
          if (modal) modal.hidden = false;
        }
        break;
      }
      case 'pwa-close-ios': {
        const modal = this.byId('scIosInstallModal');
        if (modal) modal.hidden = true;
        break;
      }
      case 'pwa-update': {
        this.showToast('Updating ARTSS DJ…');
        void this.pwa.applyUpdate();
        break;
      }
      case 'crate-import': {
        if (deck) this.crateTargetDeck = deck;
        this.fileInput.click();
        break;
      }
      case 'crate-load-saved': {
        const id = el.dataset.id;
        const targetDeck = (el.dataset.deck as DeckId) ?? this.crateTargetDeck;
        if (id) void this.loadSavedCrateItem(id, targetDeck);
        break;
      }
      case 'crate-download': {
        const id = el.dataset.id;
        if (id) void this.downloadCrateItem(id);
        break;
      }
      case 'crate-delete': {
        const id = el.dataset.id;
        if (id) void this.crate.deleteItem(id);
        break;
      }
      case 'toggle-theme': {
        const nextSkin: HardwareSkinId = this.skin.isDark ? 'pure-white' : 'carbon-dark';
        this.applySkinTheme(nextSkin);
        this.rebuildPlatterSvgs();
        if (this.activeDrawer) this.renderDrawerBody();
        this.syncVinylStudioUi();
        this.showToast(this.skin.name);
        break;
      }
      case 'toggle-vinyl-studio': {
        this.vinylStudioOpen = !this.vinylStudioOpen;
        this.haptics.impact('light');
        this.syncVinylStudioUi();
        break;
      }
      case 'vinyl-studio-theme': {
        const sid = el.dataset.skinId as HardwareSkinId;
        if (sid) {
          this.applySkinTheme(sid);
          this.rebuildPlatterSvgs();
          this.haptics.impact('soft');
          this.syncVinylStudioUi();
          this.showToast(this.skin.name);
        }
        break;
      }
      case 'vinyl-studio-preset': {
        const presetId = el.dataset.vinylPreset || 'classic-black';
        this.applyStudioVinylPreset(presetId);
        break;
      }
      case 'vinyl-studio-wave': {
        const style = el.dataset.waveStyle as 'rgb' | 'classic' | 'emerald' | 'crimson' | 'gold' | undefined;
        if (style) {
          this.activeWaveformStyle = style;
          const appEl = this.root.querySelector<HTMLElement>('.sc-app');
          if (appEl) appEl.dataset.waveStyle = style;
          this.haptics.impact('light');
          this.syncVinylStudioUi();
          this.showToast(`${this.locale === 'ru' ? 'Волна' : 'Waveform'}: ${style.toUpperCase()}`);
        }
        break;
      }
      case 'sampler-subtab': {
        const sub = el.dataset.subtab as 'SMART_FX' | 'GRID_FX' | 'SAMPLER' | undefined;
        if (sub) {
          this.samplerSubTab = sub;
          this.haptics.impact('light');
          this.refreshSamplerSurface();
        }
        break;
      }
      case 'sampler-pack-prev': {
        this.samplerPackIndex = (this.samplerPackIndex - 1 + SAMPLER_PACKS.length) % SAMPLER_PACKS.length;
        this.haptics.impact('light');
        this.refreshSamplerSurface();
        break;
      }
      case 'sampler-pack-next': {
        this.samplerPackIndex = (this.samplerPackIndex + 1) % SAMPLER_PACKS.length;
        this.haptics.impact('light');
        this.refreshSamplerSurface();
        break;
      }
      case 'sampler-packs-open': {
        this.samplerPacksModalOpen = true;
        this.haptics.impact('light');
        this.syncSamplerPacksModal();
        break;
      }
      case 'sampler-packs-close': {
        this.samplerPacksModalOpen = false;
        this.syncSamplerPacksModal();
        break;
      }
      case 'sampler-pack-select': {
        const idx = Number(el.dataset.packIndex);
        if (Number.isFinite(idx) && idx >= 0 && idx < SAMPLER_PACKS.length) {
          this.samplerPackIndex = idx;
          this.samplerPacksModalOpen = false;
          this.haptics.impact('soft');
          this.syncSamplerPacksModal();
          this.refreshSamplerSurface();
          const pack = SAMPLER_PACKS[idx];
          this.samplerSynth.trigger(pack.page1[0]);
          this.showToast(pack.name);
        }
        break;
      }
      case 'sampler-page': {
        const pg = Number(el.dataset.page);
        if (pg === 1 || pg === 2) {
          this.samplerPage = pg;
          this.haptics.impact('light');
          this.refreshSamplerSurface();
        }
        break;
      }
      case 'sampler-pad-trigger': {
        const padIdx = Number(el.dataset.padIndex);
        const pack = SAMPLER_PACKS[this.samplerPackIndex] ?? SAMPLER_PACKS[0];
        const list = this.samplerPage === 1 ? pack.page1 : pack.page2;
        const pad = list[padIdx];
        if (pad) {
          this.samplerSynth.trigger(pad);
          this.haptics.impact('medium');
          el.classList.remove('is-triggered');
          void el.offsetWidth;
          el.classList.add('is-triggered');
          window.setTimeout(() => el.classList.remove('is-triggered'), 220);
        }
        break;
      }
      case 'smart-fx-pad': {
        const fxId = el.dataset.smartFx as SmartFxPadId | undefined;
        const spec = SMART_FX_PADS.find((item) => item.id === fxId);
        if (spec) {
          const turningOff = this.activeSmartFx === spec.id;
          this.activeSmartFx = turningOff ? null : spec.id;
          this.haptics.impact(turningOff ? 'light' : 'medium');
          if (turningOff) {
            this.engine.releaseFxXy();
          } else {
            this.engine.triggerFx(spec.engineFx);
            this.engine.setFxXy(spec.x, spec.y);
          }
          if (!turningOff && (spec.id === 'siren' || spec.id === 'riser')) {
            this.samplerSynth.trigger({
              id: spec.id,
              label: spec.label,
              color: 'cyan',
              recipe: spec.id === 'siren' ? 'siren' : 'riser',
            });
          }
          this.root.querySelectorAll<HTMLElement>('[data-action="smart-fx-pad"]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.dataset.smartFx === this.activeSmartFx);
          });
        }
        break;
      }
      case 'select-skin': {
        const sid = el.dataset.skinId as HardwareSkinId;
        this.applySkinTheme(sid);
        this.rebuildPlatterSvgs();
        this.renderDrawerBody();
        this.showToast(this.skin.name);
        break;
      }
      case 'select-sound-profile': {
        const pid = el.dataset.soundProfile as MasterSoundProfile;
        if (pid === 'flat' || pid === 'warm' || pid === 'punch') {
          this.engine.setMasterSoundProfile(pid);
          this.renderDrawerBody();
          const def = MASTER_SOUND_PROFILE_DEFS.find((d) => d.id === pid);
          this.showToast(`Master Sound: ${def?.label ?? pid.toUpperCase()}`);
        }
        break;
      }
      case 'select-xfader-curve': {
        const cid = el.dataset.xfaderCurve as CrossfaderCurve;
        if (cid === 'blend' || cid === 'linear' || cid === 'cut') {
          this.engine.setCrossfaderCurve(cid);
          this.renderDrawerBody();
          const def = CROSSFADER_CURVE_DEFS.find((d) => d.id === cid);
          this.showToast(`Crossfader: ${def?.label ?? cid.toUpperCase()}`);
        }
        break;
      }
      case 'select-key-lock': {
        const mode = el.dataset.keyLock as KeyLockMode;
        if (mode === 'AUTO' || mode === 'OFF') {
          this.engine.setKeyLockMode(mode);
          this.renderDrawerBody();
          this.showToast(`Key Lock: ${mode}`);
        }
        break;
      }
      case 'select-rec-bits': {
        const bits = Number(el.dataset.recBits) === 24 ? 24 : 16;
        if (this.engine.setRecorderBitDepth(bits)) {
          this.renderDrawerBody();
          this.showToast(`Recorder: ${bits}-bit PCM WAV`);
        }
        break;
      }
      case 'rec-save': {
        void this.handleSavePendingRecording();
        break;
      }
      case 'rec-discard': {
        this.engine.discardPendingRecording();
        this.renderDrawerBody();
        this.showToast('Recording discarded');
        break;
      }
      case 'jog-skin-target': {
        const tgt = el.dataset.target as JogSkinTarget;
        if (tgt === 'A' || tgt === 'B' || tgt === 'BOTH') {
          this.jogSkinTarget = tgt;
          this.renderDrawerBody();
        }
        break;
      }
      case 'set-locale': {
        const nextLoc = el.dataset.locale === 'ru' ? 'ru' : el.dataset.locale === 'en' ? 'en' : null;
        if (nextLoc && nextLoc !== this.locale) {
          this.locale = nextLoc;
          this.haptics.impact('soft');
          this.applyLocaleToDom();
          this.syncSessionSnapshotNow();
          this.showToast(this.tr('toastLocaleSwitched'));
        }
        break;
      }
      case 'smart-hook': {
        const deckId = el.dataset.deck === 'B' ? 'B' : 'A';
        const hookId = el.dataset.hookId ?? '';
        const deck = this.engineState.decks[deckId];
        if (!deck.hasTrack || !hookId) break;
        if (this.activeLoopedHookId[deckId] === hookId && deck.loopBeats > 0) {
          this.engine.clearSmartHookLoop(deckId);
          this.activeLoopedHookId[deckId] = null;
          this.haptics.impact('light');
          this.syncSmartHooksDom();
          this.showToast(`${deckId} · ${this.tr('hookLoopReleasedToast')}`);
          break;
        }
        const hook = this.smartHooks[deckId].find((h) => h.id === hookId);
        if (hook) {
          this.engine.unlockAudioForMobileGesture();
          void this.engine.initAudio();
          const ok = this.engine.triggerSmartHookLoop(deckId, hook.startSec, hook.endSec, hook.bars);
          if (ok) {
            this.activeLoopedHookId[deckId] = hook.id;
            this.haptics.impact('medium');
            this.syncSmartHooksDom();
            this.showToast(
              `${deckId} · ${formatSmartHookLabel(hook, this.locale)} · ${this.tr('hookLoopArmedToast')}`
            );
          }
        }
        break;
      }
      case 'jog-skin-preset': {
        const pid = el.dataset.preset as JogSkinPresetId;
        if (
          pid === 'CREATOR_PRINT' ||
          pid === 'BRUSHED_GUNMETAL' ||
          pid === 'OBSIDIAN_VINYL' ||
          pid === 'CARBON_MATTE'
        ) {
          if (this.jogSkinTarget === 'A' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.A = null;
          if (this.jogSkinTarget === 'B' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.B = null;
          const nativeFamily =
            pid === 'CREATOR_PRINT'
              ? 'silkFlow'
              : pid === 'OBSIDIAN_VINYL'
                ? 'miniDiscObsidian'
                : 'silverCarbon';
          const nativeVariant = this.jogSkinTarget === 'B' ? 1 : 0;
          this.nativeJogBridge.setSkin(this.jogSkinTarget, nativeFamily, nativeVariant);
          this.nativeJogBridge.setCustomAsset(this.jogSkinTarget, '');
          void this.jogSkinManager.setPreset(this.jogSkinTarget, pid).then(() => {
            this.haptics.impact('soft');
            if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
              this.renderDrawerBody();
            }
            this.showToast(
              `${this.tr('toastSkinUpdated')}: ${this.localizedSkinPresetLabel(pid)} (${this.jogSkinTarget})`
            );
          });
        }
        break;
      }
      case 'jog-skin-gallery': {
        const gid = el.dataset.galleryId || '';
        const spec = getGallerySkinById(gid);
        if (spec) {
          if (this.jogSkinTarget === 'A' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.A = spec.id;
          if (this.jogSkinTarget === 'B' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.B = spec.id;
          // Use silkFlow full-aperture cover framing (r = 0.832) so custom 28-disc artwork fills the native Metal platter cleanly
          this.nativeJogBridge.setSkin(this.jogSkinTarget, 'silkFlow', this.jogSkinTarget === 'B' ? 1 : 0);
          this.nativeJogBridge.setCustomAsset(this.jogSkinTarget, spec.assetUrl);
          void this.jogSkinManager.applyGallerySkin(this.jogSkinTarget, spec.assetUrl).then((ok) => {
            this.haptics.impact('soft');
            if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
              this.renderDrawerBody();
            }
            if (ok) {
              this.showToast(`${this.tr('toastSkinUpdated')}: ${spec.label} (${this.jogSkinTarget})`);
            }
          });
        }
        break;
      }
      case 'jog-gallery-filter': {
        const f = el.dataset.filter;
        if (f === 'ALL' || f === 'VINYL' || f === 'MINIDISC') {
          this.galleryFilter = f;
          this.haptics.impact('light');
          this.renderDrawerBody();
        }
        break;
      }
      case 'carousel-step': {
        const trackId = el.dataset.track || '';
        const dir = Number(el.dataset.dir) < 0 ? -1 : 1;
        const track = document.getElementById(trackId);
        if (track) {
          const stepPx = Math.max(160, Math.round(track.clientWidth * 0.72));
          const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
          if (dir > 0 && track.scrollLeft >= maxScroll - 8) {
            track.scrollTo({ left: 0, behavior: 'smooth' });
          } else if (dir < 0 && track.scrollLeft <= 8) {
            track.scrollTo({ left: maxScroll, behavior: 'smooth' });
          } else {
            track.scrollBy({ left: dir * stepPx, behavior: 'smooth' });
          }
          this.haptics.impact('light');
        }
        break;
      }
      case 'jog-skin-artwork': {
        if (this.jogSkinTarget === 'A' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.A = null;
        if (this.jogSkinTarget === 'B' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.B = null;
        void this.jogSkinManager.setArtworkMode(this.jogSkinTarget).then(() => {
          this.haptics.impact('soft');
          if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
            this.renderDrawerBody();
          }
          this.showToast(`${this.tr('toastSkinUpdated')}: ${this.tr('skinTrackArtwork')} (${this.jogSkinTarget})`);
        });
        break;
      }
      case 'jog-skin-minimal': {
        if (this.jogSkinTarget === 'A' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.A = null;
        if (this.jogSkinTarget === 'B' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.B = null;
        this.nativeJogBridge.setSkin(this.jogSkinTarget, 'miniDiscObsidian', 0);
        this.nativeJogBridge.setCustomAsset(this.jogSkinTarget, '');
        this.jogSkinManager.setMinimalRing(this.jogSkinTarget);
        this.haptics.impact('soft');
        this.renderDrawerBody();
        this.showToast(`${this.tr('toastSkinUpdated')}: ${this.tr('skinMinimalRing')} (${this.jogSkinTarget})`);
        break;
      }
      case 'jog-skin-photo': {
        this.skinImageInput.click();
        break;
      }
      case 'jog-skin-reset': {
        if (this.jogSkinTarget === 'A' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.A = null;
        if (this.jogSkinTarget === 'B' || this.jogSkinTarget === 'BOTH') this.activeGallerySkinId.B = null;
        this.nativeJogBridge.setSkin(this.jogSkinTarget, 'silverCarbon', this.jogSkinTarget === 'B' ? 1 : 0);
        this.nativeJogBridge.setCustomAsset(this.jogSkinTarget, '');
        void this.jogSkinManager.resetSkin(this.jogSkinTarget).then(() => {
          this.haptics.impact('soft');
          if (this.activeDrawer === 'setup' && this.setupTab === 'skins') {
            this.renderDrawerBody();
          }
          this.showToast(`${this.tr('toastSkinReset')} (${this.jogSkinTarget})`);
        });
        break;
      }
      case 'jog-feel': {
        const feel = el.dataset.feel as JogFeelPreset;
        if (feel === 'LIGHT' || feel === 'CLUB' || feel === 'HEAVY') {
          setJogPhysicsPreset(this.jogPhysics.A, feel);
          setJogPhysicsPreset(this.jogPhysics.B, feel);
          this.engine.setJogFeelPreset(feel);
          this.haptics.impact('light');
          this.renderDrawerBody();
          this.showToast(`${this.tr('skinFeelTitle')}: ${this.localizedFeelLabel(feel)}`);
        }
        break;
      }
      case 'haptics-toggle': {
        const next = el.dataset.enabled === '1';
        this.haptics.setEnabled(next);
        this.engine.setHapticsEnabled(next);
        if (next) {
          this.haptics.prepare('light');
          this.haptics.impact('light');
        }
        this.renderDrawerBody();
        this.showToast(next ? this.tr('toastHapticsOn') : this.tr('toastHapticsOff'));
        break;
      }
      case 'midi-connect': {
        void this.midi.connect().then((ok) => {
          this.showToast(ok ? 'USB MIDI connected' : 'No USB MIDI controller found');
          this.renderDrawerBody();
        });
        break;
      }
      case 'midi-reset': {
        this.midi.resetMappings();
        this.renderDrawerBody();
        this.showToast('MIDI reset');
        break;
      }
      case 'midi-learn': {
        const target = el.dataset.target ?? null;
        const next = this.midiState.learnTarget === target ? null : target;
        this.midi.setLearnTarget(next);
        this.renderDrawerBody();
        break;
      }
      case 'crate-tab': {
        const nextTab = el.dataset.tab === 'streaming' ? 'streaming' : 'local';
        if (this.crateTab !== nextTab) {
          this.crateTab = nextTab;
          if (nextTab === 'local') this.stopStreamAudition();
          this.haptics.impact('light');
          this.renderDrawerBody();
        }
        break;
      }
      case 'stream-filter': {
        const f = (el.dataset.provider ?? 'all') as StreamingFilterId;
        this.streamFilter = f;
        this.haptics.impact('light');
        this.renderDrawerBody();
        if (this.streamQuery.trim().length > 0) {
          this.scheduleStreamingSearch(true);
        }
        break;
      }
      case 'stream-genre': {
        const q = el.dataset.query ?? '';
        if (q) {
          this.streamQuery = q;
          this.haptics.impact('light');
          const input = document.getElementById('scStreamSearch') as HTMLInputElement | null;
          if (input) input.value = q;
          this.scheduleStreamingSearch(true);
        }
        break;
      }
      case 'stream-search-go': {
        const input = document.getElementById('scStreamSearch') as HTMLInputElement | null;
        if (input) this.streamQuery = input.value;
        this.scheduleStreamingSearch(true);
        break;
      }
      case 'stream-toggle-accounts': {
        this.streamAccountsOpen = !this.streamAccountsOpen;
        this.haptics.impact('light');
        this.renderDrawerBody();
        break;
      }
      case 'stream-save-accounts': {
        const apple = (document.getElementById('scStreamAppleToken') as HTMLInputElement | null)?.value ?? '';
        const spotify = (document.getElementById('scStreamSpotifyToken') as HTMLInputElement | null)?.value ?? '';
        const sc = (document.getElementById('scStreamScClientId') as HTMLInputElement | null)?.value ?? '';
        const yt = (document.getElementById('scStreamYtEndpoint') as HTMLInputElement | null)?.value ?? '';
        const googleClientId =
          (document.getElementById('scStreamGoogleClientId') as HTMLInputElement | null)?.value ?? '';
        const youtubeAccessToken =
          (document.getElementById('scStreamYtAccessToken') as HTMLInputElement | null)?.value ?? '';
        this.streaming.saveConnections({
          appleMusicToken: apple,
          spotifyAccessToken: spotify,
          soundcloudClientId: sc,
          youtubeStreamEndpoint: yt,
          googleClientId,
          youtubeAccessToken,
        });
        this.streamAccountsOpen = false;
        this.haptics.impact('light');
        this.showToast(this.tr('streamAccountsSaved'));
        this.renderDrawerBody();
        if (this.streaming.isYouTubeConnected()) {
          void this.handleSyncYouTubeLiked(true);
          void this.handleSyncYouTubePlaylists();
        }
        break;
      }
      case 'stream-subtab': {
        const next = el.dataset.subtab;
        if (next === 'search' || next === 'liked' || next === 'playlists') {
          this.streamSubTab = next;
          this.streamError = null;
          this.haptics.impact('light');
          this.renderDrawerBody();
          if (next === 'liked' && this.streaming.isYouTubeConnected() && this.streamYtLikedTracks.length === 0) {
            void this.handleSyncYouTubeLiked(false);
          } else if (
            next === 'playlists' &&
            this.streaming.isYouTubeConnected() &&
            this.streamYtUserPlaylists.length === 0
          ) {
            void this.handleSyncYouTubePlaylists();
          }
        }
        break;
      }
      case 'stream-like': {
        const id = el.dataset.trackId ?? '';
        const item = this.findStreamingTrackById(id);
        if (item) {
          const liked = this.streaming.toggleLikeTrack(item);
          this.haptics.impact('light');
          this.showToast(liked ? `${this.tr('streamLikedAdded')}: ${item.title}` : this.tr('streamLikedRemoved'));
          this.renderDrawerBody();
        }
        break;
      }
      case 'stream-import-playlist': {
        const input = document.getElementById('scStreamPlaylistUrl') as HTMLInputElement | null;
        if (input) this.streamPlaylistInput = input.value;
        void this.handleImportPlaylist(this.streamPlaylistInput);
        break;
      }
      case 'stream-open-playlist': {
        const urlOrId = el.dataset.playlistId ?? '';
        if (urlOrId) {
          void this.handleImportPlaylist(urlOrId);
        }
        break;
      }
      case 'stream-remove-playlist': {
        const id = el.dataset.playlistId ?? '';
        if (id) {
          this.streaming.removeSavedPlaylist(id);
          if (this.streamActivePlaylist?.id === id) {
            this.streamActivePlaylist = null;
          }
          this.haptics.impact('light');
          this.renderDrawerBody();
        }
        break;
      }
      case 'stream-close-playlist': {
        this.streamActivePlaylist = null;
        this.renderDrawerBody();
        break;
      }
      case 'stream-queue-playlist': {
        if (this.streamActivePlaylist && this.streamActivePlaylist.tracks.length > 0) {
          void this.handleQueuePlaylistToSet(this.streamActivePlaylist.tracks);
        }
        break;
      }
      case 'stream-yt-login': {
        const res = this.streaming.startYouTubeOAuthLogin();
        if (!res.ok) {
          this.streamAccountsOpen = true;
          this.renderDrawerBody();
          this.showToast(this.tr('streamYtNeedClientId'));
        }
        break;
      }
      case 'stream-yt-logout': {
        this.streaming.disconnectYouTubeAccount();
        this.streamYtLikedTracks = [];
        this.streamYtUserPlaylists = [];
        this.haptics.impact('light');
        this.renderDrawerBody();
        break;
      }
      case 'stream-yt-sync-liked': {
        void this.handleSyncYouTubeLiked(false);
        break;
      }
      case 'stream-audition': {
        const id = el.dataset.trackId ?? '';
        const item = this.findStreamingTrackById(id);
        if (item) void this.toggleStreamAudition(item);
        break;
      }
      case 'stream-load': {
        const id = el.dataset.trackId ?? '';
        const deck = (el.dataset.deck === 'B' ? 'B' : 'A') as DeckId;
        const item = this.findStreamingTrackById(id);
        if (item) {
          void this.handleStreamLoadToDeck(deck, item);
        }
        break;
      }
      case 'stream-queue': {
        const id = el.dataset.trackId ?? '';
        const item = this.findStreamingTrackById(id);
        if (item) {
          void this.handleStreamQueueToSet(item);
        }
        break;
      }
    }
  }

  private async handleFileImport(deck: DeckId, file: File): Promise<void> {
    this.engine.unlockAudioForMobileGesture();
    this.showToast(`Loading ${file.name}...`);
    const ok = await this.engine.loadCustomTrack(deck, file);
    if (ok) {
      const st = this.engine.state.decks[deck];
      this.haptics.impact('soft');
      this.showToast(`"${st.title}" → Deck ${deck}`);
      if (this.activeDrawer === 'crate') this.closeDrawer();
      // Defer IndexedDB blob persistence briefly so WebKit reclaims decode buffers before disk write
      const meta = {
        format: st.fileFormat ?? 'AUDIO',
        bpm: st.bpm,
        key: st.camelotKey,
        duration: st.duration,
      };
      setTimeout(() => {
        const maxSingleBytes = this.platformProfile.isIos ? 8 * 1024 * 1024 : 32 * 1024 * 1024;
        if (!this.windowAbort.signal.aborted && file.size <= maxSingleBytes) {
          void this.crate.saveTrack(file, meta);
        }
      }, this.platformProfile.isIos ? 3500 : 450);
    } else {
      this.showToast('Could not decode audio file');
    }
  }

  private async handleMultiTrackLiveSet(files: File[]): Promise<void> {
    const audioFiles = files.filter((f) => f.size > 256);
    if (audioFiles.length === 0) return;
    if (audioFiles.length === 1) {
      await this.handleFileImport(this.crateTargetDeck, audioFiles[0]);
      return;
    }

    this.engine.unlockAudioForMobileGesture();
    this.showToast(`Starting Live Set (${audioFiles.length} tracks)...`);
    if (this.activeDrawer === 'crate') this.closeDrawer();

    // Switch host AVAudioSession + navigator.audioSession to .playback STRICTLY BEFORE
    // startAutoSetFromFiles calls playDeck('A') so iOS never self-interrupts Deck A on startup.
    await this.nativeBridge.audioSession.beginIosAudioPlaybackPrep();

    const count = await this.engine.startAutoSetFromFiles(audioFiles);
    if (count > 0) {
      this.showToast(`LIVE SET ON AIR · ${count} tracks queued`);
      // Defer & pace Crate persistence so IndexedDB writes NEVER collide with live WebKit decode RAM
      const dA = this.engine.state.decks.A;
      const dB = this.engine.state.decks.B;
      const metaA = dA.hasTrack
        ? { format: dA.fileFormat, bpm: dA.originalBpm, key: dA.camelotKey, duration: dA.duration }
        : null;
      const metaB = dB.hasTrack
        ? { format: dB.fileFormat, bpm: dB.originalBpm, key: dB.camelotKey, duration: dB.duration }
        : null;
      setTimeout(() => {
        void (async () => {
          const maxPersistBytes = this.platformProfile.isIos ? 8 * 1024 * 1024 : 48 * 1024 * 1024;
          const maxPersistCount = this.platformProfile.isIos ? 2 : audioFiles.length;
          let persisted = 0;
          for (let i = 0; i < audioFiles.length && persisted < maxPersistCount; i++) {
            if (this.windowAbort.signal.aborted) return;
            const f = audioFiles[i];
            if (f.size > maxPersistBytes) continue;
            const ext = f.name.split('.').pop()?.toUpperCase() || 'AUDIO';
            const deckMeta = i === 0 ? metaA : i === 1 ? metaB : null;
            await this.crate.saveTrack(f, {
              format: deckMeta?.format ?? ext,
              bpm: deckMeta?.bpm ?? 0,
              key: deckMeta?.key ?? '--',
              duration: deckMeta?.duration ?? 0,
            });
            persisted++;
            await new Promise((r) => setTimeout(r, this.platformProfile.isIos ? 1200 : 450));
          }
        })();
      }, this.platformProfile.isIos ? 4500 : 1800);
    } else {
      this.showToast('Could not start Live Set');
    }
  }

  private async startLiveSetFromCrate(): Promise<void> {
    const trackItems = this.crateState.items.filter((i) => i.kind === 'track');
    if (trackItems.length < 2) {
      this.batchFileInput.click();
      return;
    }
    this.engine.unlockAudioForMobileGesture();
    this.showToast(`Loading ${trackItems.length} Crate tracks...`);
    this.closeDrawer();
    await this.nativeBridge.audioSession.beginIosAudioPlaybackPrep();
    const maxItems = this.platformProfile.isIos ? Math.min(trackItems.length, 8) : trackItems.length;
    const loaded: File[] = [];
    for (let i = 0; i < maxItems; i++) {
      const file = await this.crate.getFile(trackItems[i].id);
      if (file) loaded.push(file);
    }
    if (loaded.length >= 2) {
      const count = await this.engine.startAutoSetFromFiles(loaded);
      this.showToast(`LIVE SET ON AIR · ${count} tracks`);
    }
  }

  private async loadSavedCrateItem(id: string, deck: DeckId): Promise<void> {
    const file = await this.crate.getFile(id);
    if (!file) return;
    const ok = await this.engine.loadCustomTrack(deck, file);
    if (ok) {
      this.showToast(`Loaded → Deck ${deck}`);
      this.closeDrawer();
    }
  }

  private async exportAudioFile(file: File | Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
    // Materialize a detached in-memory File BEFORE OPFS cleanup so iOS WebKit never hits WebKitBlobResource error 1
    const ab = await file.arrayBuffer();
    const mime = file.type || (filename.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'application/octet-stream');
    const detached = new File([ab], filename, { type: mime });

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    ) {
      try {
        if (navigator.canShare({ files: [detached] })) {
          await navigator.share({ files: [detached], title: filename });
          return 'shared';
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'cancelled';
        }
      }
    }

    const url = URL.createObjectURL(detached);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Keep detached blob URL alive for 60s so iOS Safari / WKWebView finishes streaming large WAV files
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return 'downloaded';
  }

  private async downloadCrateItem(id: string): Promise<void> {
    const file = await this.crate.getFile(id);
    if (!file) return;
    await this.exportAudioFile(file, file.name);
  }

  private async handleRecordToggle(): Promise<void> {
    if (this.engineState.recorder.isRecording) {
      const file = await this.engine.stopMasterRecording();
      if (file) {
        this.haptics.impact('soft');
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
        this.showToast(`Ready to save · ${sizeMb} MB WAV`);
      }
      if (this.activeDrawer === 'setup') {
        this.renderDrawerBody();
      }
    } else {
      const ok = await this.engine.startMasterRecording();
      if (ok) this.haptics.impact('soft');
      this.showToast(
        ok
          ? `Recording ${this.engineState.recorder.bitDepth}-bit WAV...`
          : 'WAV recorder unavailable'
      );
      if (this.activeDrawer === 'setup') {
        this.renderDrawerBody();
      }
    }
  }

  private async handleSavePendingRecording(): Promise<void> {
    const exp = await this.engine.takePendingRecordingExport();
    if (!exp) {
      this.showToast('No recording ready');
      return;
    }
    try {
      const outcome = await this.exportAudioFile(exp.file, exp.filename);
      if (outcome === 'cancelled') {
        return;
      }
      // Safe to remove temp OPFS file now because exportAudioFile copied bytes into a detached File
      this.engine.discardPendingRecording();
      if (this.activeDrawer === 'setup') {
        this.renderDrawerBody();
      }
      this.showToast(`Saved ${exp.filename}`);
    } catch {
      this.showToast('WAV export failed — try again');
    }
  }

  // ---- Interactive Hardware Controls ----

  private bindJogPointers(): void {
    const shells = this.root.querySelectorAll<HTMLElement>('[data-jog]');
    this.jogTouchController.bindShells(shells);
  }

  private bindKnobPointers(): void {
    const rSig = this.renderAbort.signal;
    this.root.querySelectorAll<HTMLElement>('[data-knob]').forEach((knob) => {
      const [deckId, param] = (knob.dataset.knob ?? '').split(':') as [
        DeckId,
        'filter' | 'eqHigh' | 'eqMid' | 'eqLow',
      ];
      let lastY = 0;
      let currentVal = 0.5;
      let lastTap = 0;

      const getNorm = (): number => {
        const d = this.engineState.decks[deckId];
        if (param === 'filter') return d.filter;
        if (param === 'eqHigh') return (d.eqHigh + 12) / 24;
        if (param === 'eqMid') return (d.eqMid + 12) / 24;
        return (d.eqLow + 12) / 24;
      };

      const applyNorm = (n: number): void => {
        const prev = currentVal;
        const c = Math.max(0, Math.min(1, n));
        currentVal = c;
        if ((prev < 0.5 && c >= 0.5) || (prev > 0.5 && c <= 0.5)) {
          this.haptics.impact('light');
        }
        if (param === 'filter') {
          this.engine.setDeckFilter(deckId, c);
          const fState = calculateDJFilterState(c);
          const hzStr =
            fState.frequency >= 1000
              ? `${(fState.frequency / 1000).toFixed(1)} kHz`
              : `${fState.frequency} Hz`;
          const lbl =
            fState.mode === 'flat'
              ? `FILTER ${deckId} · FLAT`
              : fState.mode === 'lowpass'
                ? `LPF ${deckId} · ${hzStr}`
                : `HPF ${deckId} · ${hzStr}`;
          this.showLiveHud(lbl, deckId);
        } else {
          const db = c * 24 - 12;
          const band = param === 'eqHigh' ? 'high' : param === 'eqMid' ? 'mid' : 'low';
          this.engine.setDeckEQ(deckId, band, db);
          const isoDb = db < 0 ? -(Math.abs(db) + Math.pow(Math.abs(db) / 12, 2) * 18) : db * 0.75;
          this.showLiveHud(
            `${band.toUpperCase()} ${deckId} · ${isoDb >= 0 ? '+' : ''}${isoDb.toFixed(1)} dB`,
            deckId
          );
        }
      };

      knob.addEventListener(
        'pointerdown',
        (e) => {
          e.preventDefault();
          this.haptics.prepare('light');
          void this.engine.initAudio();
          const now = performance.now();
          if (now - lastTap < 300) {
            const d = this.engineState.decks[deckId];
            if (param === 'eqHigh' && d.killHigh) this.engine.toggleDeckEQKill(deckId, 'high');
            if (param === 'eqMid' && d.killMid) this.engine.toggleDeckEQKill(deckId, 'mid');
            if (param === 'eqLow' && d.killLow) this.engine.toggleDeckEQKill(deckId, 'low');
            applyNorm(0.5);
            this.hideLiveHud(420);
            lastTap = 0;
            return;
          }
          lastTap = now;
          lastY = e.clientY;
          currentVal = getNorm();
          knob.setPointerCapture(e.pointerId);
          knob.classList.add('is-dragging');
        },
        { signal: rSig }
      );

      knob.addEventListener(
        'pointermove',
        (e) => {
          if (!knob.hasPointerCapture(e.pointerId)) return;
          const scale = e.shiftKey ? 460 : 115;
          const step = (lastY - e.clientY) / scale;
          lastY = e.clientY;
          applyNorm(currentVal + step);
        },
        { signal: rSig }
      );

      knob.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          void this.engine.initAudio();
          const step = (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.01 : 0.035);
          applyNorm(getNorm() + step);
          this.hideLiveHud(420);
        },
        { passive: false, signal: rSig }
      );

      const stopDrag = (e: PointerEvent) => {
        if (knob.hasPointerCapture(e.pointerId)) knob.releasePointerCapture(e.pointerId);
        knob.classList.remove('is-dragging');
        this.hideLiveHud(240);
      };
      knob.addEventListener('pointerup', stopDrag, { signal: rSig });
      knob.addEventListener('pointercancel', stopDrag, { signal: rSig });
    });
  }

  private bindVerticalFaders(): void {
    const rSig = this.renderAbort.signal;
    this.root.querySelectorAll<HTMLElement>('[data-vfader]').forEach((fader) => {
      const kind = fader.dataset.vfader ?? '';
      let lastTap = 0;
      let lastY = 0;

      const applyPitchPct = (deck: DeckId, pct: number, snapCenter = true) => {
        const clamped = Math.max(-12, Math.min(12, snapCenter && Math.abs(pct) < 0.3 ? 0 : pct));
        const isZero = clamped === 0;
        if (isZero && !this.lastPitchZeroed[deck]) {
          this.haptics.impact('light');
        }
        this.lastPitchZeroed[deck] = isZero;
        this.engine.setPitch(deck, clamped);
        const bpm = this.engineState.decks[deck].bpm;
        const p = this.engineState.decks[deck].pitchOffsetPercent;
        this.showLiveHud(
          `TEMPO ${deck} · ${p >= 0 ? '+' : ''}${p.toFixed(1)}% (${bpm.toFixed(1)} BPM)`,
          deck
        );
      };

      const applyVolume = (deck: DeckId, vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        this.engine.setDeckVolume(deck, clamped);
        this.showLiveHud(`LEVEL ${deck} · ${Math.round(clamped * 100)}%`, deck);
      };

      const updateFromClientY = (clientY: number) => {
        const rect = fader.getBoundingClientRect();
        const pad = 12;
        const usable = Math.max(20, rect.height - pad * 2);
        const normTopToBottom = Math.max(0, Math.min(1, (clientY - rect.top - pad) / usable));
        const valBottomToTop = 1 - normTopToBottom;

        if (kind === 'vol-A' || kind === 'vol-B') {
          const deck: DeckId = kind.endsWith('A') ? 'A' : 'B';
          applyVolume(deck, valBottomToTop);
        } else if (kind === 'pitch-A' || kind === 'pitch-B') {
          const deck: DeckId = kind.endsWith('A') ? 'A' : 'B';
          applyPitchPct(deck, (normTopToBottom * 2 - 1) * 12, true);
        }
      };

      fader.addEventListener(
        'pointerdown',
        (e) => {
          e.preventDefault();
          this.haptics.prepare('light');
          void this.engine.initAudio();
          const now = performance.now();
          if (now - lastTap < 300) {
            if (kind === 'pitch-A') {
              this.engine.setPitch('A', 0);
              this.showLiveHud('TEMPO A · 0.0%', 'A');
            } else if (kind === 'pitch-B') {
              this.engine.setPitch('B', 0);
              this.showLiveHud('TEMPO B · 0.0%', 'B');
            } else if (kind === 'vol-A') {
              this.engine.setDeckVolume('A', 1);
              this.showLiveHud('LEVEL A · 100%', 'A');
            } else if (kind === 'vol-B') {
              this.engine.setDeckVolume('B', 1);
              this.showLiveHud('LEVEL B · 100%', 'B');
            }
            this.hideLiveHud(420);
            lastTap = 0;
            return;
          }
          lastTap = now;
          lastY = e.clientY;
          fader.setPointerCapture(e.pointerId);
          fader.classList.add('is-dragging');
          if (!e.shiftKey) updateFromClientY(e.clientY);
        },
        { signal: rSig }
      );

      fader.addEventListener(
        'pointermove',
        (e) => {
          if (!fader.hasPointerCapture(e.pointerId)) return;
          if (e.shiftKey) {
            const rect = fader.getBoundingClientRect();
            const usable = Math.max(20, rect.height - 24);
            const dy = e.clientY - lastY;
            lastY = e.clientY;
            const fineNorm = (dy / usable) * 0.25;
            if (kind === 'vol-A' || kind === 'vol-B') {
              const deck: DeckId = kind.endsWith('A') ? 'A' : 'B';
              applyVolume(deck, this.engineState.decks[deck].volume - fineNorm);
            } else if (kind === 'pitch-A' || kind === 'pitch-B') {
              const deck: DeckId = kind.endsWith('A') ? 'A' : 'B';
              applyPitchPct(deck, this.engineState.decks[deck].pitchOffsetPercent + fineNorm * 24, false);
            }
          } else {
            lastY = e.clientY;
            updateFromClientY(e.clientY);
          }
        },
        { signal: rSig }
      );

      fader.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          void this.engine.initAudio();
          const dir = e.deltaY < 0 ? 1 : -1;
          if (kind === 'vol-A' || kind === 'vol-B') {
            const deck: DeckId = kind.endsWith('A') ? 'A' : 'B';
            applyVolume(deck, this.engineState.decks[deck].volume + dir * (e.shiftKey ? 0.015 : 0.045));
          } else if (kind === 'pitch-A' || kind === 'pitch-B') {
            const deck: DeckId = kind.endsWith('A') ? 'A' : 'B';
            applyPitchPct(
              deck,
              this.engineState.decks[deck].pitchOffsetPercent - dir * (e.shiftKey ? 0.1 : 0.4),
              false
            );
          }
          this.hideLiveHud(420);
        },
        { passive: false, signal: rSig }
      );

      const end = (e: PointerEvent) => {
        if (fader.hasPointerCapture(e.pointerId)) fader.releasePointerCapture(e.pointerId);
        fader.classList.remove('is-dragging');
        this.hideLiveHud(240);
      };
      fader.addEventListener('pointerup', end, { signal: rSig });
      fader.addEventListener('pointercancel', end, { signal: rSig });
    });
  }

  private bindCrossfaders(): void {
    const rSig = this.renderAbort.signal;
    this.root.querySelectorAll<HTMLElement>('[data-xfader]').forEach((xf) => {
      let lastTap = 0;
      let lastX = 0;

      const applyXfNorm = (rawNorm: number, snapCenter = true) => {
        let norm = Math.max(0, Math.min(1, rawNorm));
        if (snapCenter && Math.abs(norm - 0.5) < 0.02) norm = 0.5;
        const centered = norm === 0.5;
        if (centered && !this.lastXfCentered) {
          this.haptics.impact('light');
        }
        this.lastXfCentered = centered;
        this.engine.setCrossfader(norm, true);
        const pctB = Math.round(norm * 100);
        const label =
          norm === 0.5 ? 'CROSSFADER · CENTER' : `CROSSFADER · A ${100 - pctB}% / B ${pctB}%`;
        this.showLiveHud(label, norm < 0.45 ? 'A' : norm > 0.55 ? 'B' : undefined);
      };

      const updateX = (clientX: number) => {
        const rect = xf.getBoundingClientRect();
        const pad = 16;
        const usable = Math.max(20, rect.width - pad * 2);
        applyXfNorm((clientX - rect.left - pad) / usable, true);
      };

      xf.addEventListener(
        'pointerdown',
        (e) => {
          e.preventDefault();
          this.haptics.prepare('light');
          void this.engine.initAudio();
          const now = performance.now();
          if (now - lastTap < 300) {
            this.engine.setCrossfader(0.5, true);
            this.showLiveHud('CROSSFADER · CENTER');
            this.hideLiveHud(420);
            lastTap = 0;
            return;
          }
          lastTap = now;
          lastX = e.clientX;
          xf.setPointerCapture(e.pointerId);
          xf.classList.add('is-dragging');
          if (!e.shiftKey) updateX(e.clientX);
        },
        { signal: rSig }
      );

      xf.addEventListener(
        'pointermove',
        (e) => {
          if (!xf.hasPointerCapture(e.pointerId)) return;
          if (e.shiftKey) {
            const rect = xf.getBoundingClientRect();
            const usable = Math.max(20, rect.width - 32);
            const dx = e.clientX - lastX;
            lastX = e.clientX;
            applyXfNorm(this.engineState.crossfader + (dx / usable) * 0.25, false);
          } else {
            lastX = e.clientX;
            updateX(e.clientX);
          }
        },
        { signal: rSig }
      );

      xf.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          void this.engine.initAudio();
          const dir = e.deltaY < 0 || e.deltaX > 0 ? 1 : -1;
          const step = dir * (e.shiftKey ? 0.012 : 0.04);
          applyXfNorm(this.engineState.crossfader + step, false);
          this.hideLiveHud(420);
        },
        { passive: false, signal: rSig }
      );

      const end = (e: PointerEvent) => {
        if (xf.hasPointerCapture(e.pointerId)) xf.releasePointerCapture(e.pointerId);
        xf.classList.remove('is-dragging');
        this.hideLiveHud(240);
      };
      xf.addEventListener('pointerup', end, { signal: rSig });
      xf.addEventListener('pointercancel', end, { signal: rSig });
    });
  }

  private bindStemFaders(): void {
    const rSig = this.renderAbort.signal;
    this.root.querySelectorAll<HTMLElement>('[data-stem-fader]').forEach((el) => {
      const stem = el.dataset.stemFader as StemName;
      let lastTap = 0;
      let lastX = 0;

      const applyStemGain = (gain: number) => {
        const clamped = Math.max(0, Math.min(1.4, gain));
        this.engine.setDeckStemGain(this.stemDeck, stem, clamped);
        this.showLiveHud(`${stem.toUpperCase()} ${this.stemDeck} · ${gainToDb(clamped)}`, this.stemDeck);
      };

      const update = (clientX: number) => {
        const rect = el.getBoundingClientRect();
        const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(10, rect.width)));
        applyStemGain(norm * 1.4);
      };

      el.addEventListener(
        'pointerdown',
        (e) => {
          e.preventDefault();
          void this.engine.initAudio();
          const now = performance.now();
          if (now - lastTap < 300) {
            applyStemGain(1.0);
            this.hideLiveHud(420);
            lastTap = 0;
            return;
          }
          lastTap = now;
          lastX = e.clientX;
          el.setPointerCapture(e.pointerId);
          if (!e.shiftKey) update(e.clientX);
        },
        { signal: rSig }
      );

      el.addEventListener(
        'pointermove',
        (e) => {
          if (!el.hasPointerCapture(e.pointerId)) return;
          if (e.shiftKey) {
            const rect = el.getBoundingClientRect();
            const dx = e.clientX - lastX;
            lastX = e.clientX;
            const curGain = this.engineState.decks[this.stemDeck].stems[stem].gain;
            applyStemGain(curGain + (dx / Math.max(10, rect.width)) * 1.4 * 0.25);
          } else {
            lastX = e.clientX;
            update(e.clientX);
          }
        },
        { signal: rSig }
      );

      el.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          void this.engine.initAudio();
          const dir = e.deltaY < 0 || e.deltaX > 0 ? 1 : -1;
          const step = dir * (e.shiftKey ? 0.025 : 0.08);
          const curGain = this.engineState.decks[this.stemDeck].stems[stem].gain;
          applyStemGain(curGain + step);
          this.hideLiveHud(420);
        },
        { passive: false, signal: rSig }
      );

      const end = (e: PointerEvent) => {
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        this.hideLiveHud(240);
      };
      el.addEventListener('pointerup', end, { signal: rSig });
      el.addEventListener('pointercancel', end, { signal: rSig });
    });
  }

  private bindFxXyPad(canvas: HTMLCanvasElement): void {
    const rSig = this.renderAbort.signal;
    let lastTap = 0;

    const updateXY = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x01 = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(10, rect.width)));
      const y01 = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / Math.max(10, rect.height)));
      if (!this.engineState.fx.active) this.engine.triggerFx('echo');
      this.engine.setFxXy(x01, y01);
      this.syncFxDom();
    };

    canvas.addEventListener(
      'pointerdown',
      (e) => {
        e.preventDefault();
        void this.engine.initAudio();
        const now = performance.now();
        if (now - lastTap < 280 && this.engineState.fx.active) {
          this.engine.setFxMomentary(null);
          this.syncFxDom();
          this.showLiveHud('FX · BYPASS');
          this.hideLiveHud(420);
          lastTap = 0;
          return;
        }
        lastTap = now;
        canvas.setPointerCapture(e.pointerId);
        updateXY(e);
      },
      { signal: rSig }
    );

    canvas.addEventListener(
      'pointermove',
      (e) => {
        if (!canvas.hasPointerCapture(e.pointerId)) return;
        updateXY(e);
      },
      { signal: rSig }
    );

    const end = (e: PointerEvent) => {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      this.engine.releaseFxXy();
    };
    canvas.addEventListener('pointerup', end, { signal: rSig });
    canvas.addEventListener('pointercancel', end, { signal: rSig });
  }

  // ---- MIDI Dispatch ----

  private handleMidiControl(target: string, norm: number, rawByte?: number): void {
    void this.engine.initAudio();
    const relSteps = typeof rawByte === 'number' ? rawByte - 64 : Math.round((norm - 0.5) * 127);

    switch (target) {
      case 'crossfader':
        this.engine.setCrossfader(norm, true);
        break;
      case 'mixer.aimix':
        if (norm > 0.5) void this.engine.toggleMixAuto();
        break;
      case 'mixer.bassSwap':
        if (norm > 0.5) this.engine.swapBass();
        break;
      case 'deckA.play':
        if (norm > 0.5) this.engine.togglePlay('A');
        break;
      case 'deckB.play':
        if (norm > 0.5) this.engine.togglePlay('B');
        break;
      case 'deckA.cue':
        if (norm > 0.5) this.engine.cueDeck('A');
        break;
      case 'deckB.cue':
        if (norm > 0.5) this.engine.cueDeck('B');
        break;
      case 'deckA.sync':
        if (norm > 0.5) this.engine.syncDeck('A');
        break;
      case 'deckB.sync':
        if (norm > 0.5) this.engine.syncDeck('B');
        break;
      case 'deckA.volume':
        this.engine.setDeckVolume('A', norm);
        break;
      case 'deckB.volume':
        this.engine.setDeckVolume('B', norm);
        break;
      case 'deckA.pitch':
        this.engine.setPitch('A', (norm * 2 - 1) * 12);
        break;
      case 'deckB.pitch':
        this.engine.setPitch('B', (norm * 2 - 1) * 12);
        break;
      case 'deckA.eqHigh':
        this.engine.setDeckEQ('A', 'high', norm * 24 - 12);
        break;
      case 'deckA.eqMid':
        this.engine.setDeckEQ('A', 'mid', norm * 24 - 12);
        break;
      case 'deckA.eqLow':
        this.engine.setDeckEQ('A', 'low', norm * 24 - 12);
        break;
      case 'deckA.filter':
        this.engine.setDeckFilter('A', norm);
        break;
      case 'deckB.eqHigh':
        this.engine.setDeckEQ('B', 'high', norm * 24 - 12);
        break;
      case 'deckB.eqMid':
        this.engine.setDeckEQ('B', 'mid', norm * 24 - 12);
        break;
      case 'deckB.eqLow':
        this.engine.setDeckEQ('B', 'low', norm * 24 - 12);
        break;
      case 'deckB.filter':
        this.engine.setDeckFilter('B', norm);
        break;
      case 'deckA.loop4':
        if (norm > 0.5) this.engine.toggleLoop('A', 4);
        break;
      case 'deckB.loop4':
        if (norm > 0.5) this.engine.toggleLoop('B', 4);
        break;
      case 'deckA.loopHalf':
        if (norm > 0.5) this.engine.halveLoop('A');
        break;
      case 'deckB.loopHalf':
        if (norm > 0.5) this.engine.halveLoop('B');
        break;
      case 'deckA.loopDouble':
        if (norm > 0.5) this.engine.doubleLoop('A');
        break;
      case 'deckB.loopDouble':
        if (norm > 0.5) this.engine.doubleLoop('B');
        break;
      case 'deckA.loopExit':
        if (norm > 0.5 && this.engineState.decks.A.loopBeats > 0) {
          this.engine.toggleLoop('A', this.engineState.decks.A.loopBeats);
        }
        break;
      case 'deckB.loopExit':
        if (norm > 0.5 && this.engineState.decks.B.loopBeats > 0) {
          this.engine.toggleLoop('B', this.engineState.decks.B.loopBeats);
        }
        break;
      case 'deckA.slip':
        if (norm > 0.5) this.engine.toggleSlipMode('A');
        break;
      case 'deckB.slip':
        if (norm > 0.5) this.engine.toggleSlipMode('B');
        break;
      case 'deckA.hotCue0':
      case 'deckA.hotCue1':
      case 'deckA.hotCue2':
      case 'deckA.hotCue3':
        if (norm > 0.5) this.engine.jumpHotCue('A', Number(target.slice(-1)));
        break;
      case 'deckB.hotCue0':
      case 'deckB.hotCue1':
      case 'deckB.hotCue2':
      case 'deckB.hotCue3':
        if (norm > 0.5) this.engine.jumpHotCue('B', Number(target.slice(-1)));
        break;
      case 'deckA.jogTouch':
        if (norm > 0.5) this.engine.beginJogTouch('A');
        else this.engine.releaseJog('A');
        break;
      case 'deckB.jogTouch':
        if (norm > 0.5) this.engine.beginJogTouch('B');
        else this.engine.releaseJog('B');
        break;
      case 'deckA.jogScratch':
      case 'deckA.jog':
        if (relSteps !== 0) this.engine.rotateJog('A', relSteps * 2.4, 0.016);
        break;
      case 'deckB.jogScratch':
      case 'deckB.jog':
        if (relSteps !== 0) this.engine.rotateJog('B', relSteps * 2.4, 0.016);
        break;
      case 'deckA.jogBend':
        if (relSteps !== 0) {
          this.engine.nudgeJogRim('A', relSteps * 1.8, 0.016);
          this.scheduleMidiRimEnd('A');
        }
        break;
      case 'deckB.jogBend':
        if (relSteps !== 0) {
          this.engine.nudgeJogRim('B', relSteps * 1.8, 0.016);
          this.scheduleMidiRimEnd('B');
        }
        break;
    }
  }

  private scheduleMidiRimEnd(deckId: DeckId): void {
    const prev = this.midiRimBendTimers[deckId];
    if (prev !== null) window.clearTimeout(prev);
    this.midiRimBendTimers[deckId] = window.setTimeout(() => {
      this.midiRimBendTimers[deckId] = null;
      this.engine.endJogRimNudge(deckId);
    }, 110);
  }

  // ---- Clean Drawers ----

  private openDrawer(drawer: ActiveDrawer): void {
    this.activeDrawer = drawer;
    const el = document.getElementById('scDrawer');
    const bg = document.getElementById('scDrawerBackdrop');
    if (el) {
      el.classList.add('is-open');
      el.setAttribute('aria-hidden', 'false');
    }
    bg?.classList.add('is-open');
    this.renderDrawerBody();
  }

  private closeDrawer(): void {
    this.stopStreamAudition();
    if (this.streamSearchTimer !== null) {
      clearTimeout(this.streamSearchTimer);
      this.streamSearchTimer = null;
    }
    this.streamSearchAbort?.abort();
    this.streamSearchAbort = null;
    this.activeDrawer = null;
    this.lastDrawerRenderKey = '';
    const el = document.getElementById('scDrawer');
    const bg = document.getElementById('scDrawerBackdrop');
    if (el) {
      el.classList.remove('is-open');
      el.setAttribute('aria-hidden', 'true');
    }
    bg?.classList.remove('is-open');
  }

  private renderDrawerBody(): void {
    const titleEl = document.getElementById('scDrawerTitle');
    const bodyEl = document.getElementById('scDrawerBody');
    if (!titleEl || !bodyEl || !this.activeDrawer) return;

    const drawerKey = `${this.activeDrawer}:${
      this.activeDrawer === 'setup'
        ? this.setupTab
        : this.activeDrawer === 'crate'
          ? this.crateTab
          : ''
    }`;
    const prevScroll = this.lastDrawerRenderKey === drawerKey ? bodyEl.scrollTop : 0;
    this.lastDrawerRenderKey = drawerKey;

    if (this.activeDrawer === 'crate') {
      titleEl.textContent = this.tr('drawerCrate');
      const crateTabsHtml = `
        <div class="sc-crate-tabs" role="tablist">
          <button class="sc-crate-tab ${this.crateTab === 'local' ? 'is-active' : ''}" data-action="crate-tab" data-tab="local" role="tab" aria-selected="${this.crateTab === 'local'}">${this.tr('crateTabLocal')}</button>
          <button class="sc-crate-tab ${this.crateTab === 'streaming' ? 'is-active' : ''}" data-action="crate-tab" data-tab="streaming" role="tab" aria-selected="${this.crateTab === 'streaming'}">${this.tr('crateTabStreaming')}</button>
        </div>
      `;
      if (this.crateTab === 'streaming') {
        bodyEl.innerHTML = `${crateTabsHtml}${this.renderStreamingDrawerHtml()}`;
        this.updateStreamingListHtml();
      } else {
        const trackCount = this.crateState.items.filter((i) => i.kind === 'track').length;
        const showSearch = this.crateState.items.length >= 4;
        bodyEl.innerHTML = `
          ${crateTabsHtml}
          <div class="sc-drawer-section">
            <button class="sc-auto-primary-btn sc-crate-live-btn" data-action="autoset-load">
              ${this.tr('crateAddMany')}
            </button>
            ${
              trackCount >= 2
                ? `<button class="sc-auto-sec-btn sc-crate-playall-btn" data-action="crate-play-set">${this.tr('cratePlayAll')} (${trackCount})</button>`
                : ''
            }
            <div class="sc-drawer-import-row">
              <button class="sc-bounce-btn is-a" data-action="crate-import" data-deck="A">${this.tr('crateImportA')}</button>
              <button class="sc-bounce-btn is-b" data-action="crate-import" data-deck="B">${this.tr('crateImportB')}</button>
            </div>
          </div>
          <div class="sc-drawer-section">
            ${
              this.crateState.errorMessage
                ? `<div class="sc-empty-note" style="color:#ff5a5f;margin-bottom:8px">${escapeHtml(this.crateState.errorMessage)}</div>`
                : ''
            }
            <div class="sc-drawer-sec-title">${this.tr('crateSavedTitle')} (${this.crateState.items.length})</div>
            ${
              showSearch
                ? `<input type="search" class="sc-crate-search" id="scCrateSearch" value="${escapeHtml(this.crateSearchQuery)}" placeholder="${escapeHtml(this.tr('crateSearchPlaceholder'))}" autocomplete="off" />`
                : ''
            }
            <div id="scCrateList" class="sc-drawer-section"></div>
          </div>
        `;
        this.updateCrateListHtml();
      }
    } else if (this.activeDrawer === 'setup') {
      titleEl.textContent = this.tr('drawerSetup');
      const tabsHtml = `
        <div class="sc-setup-tabs">
          <button class="sc-utab ${this.setupTab === 'skins' ? 'is-active' : ''}" data-action="setup-tab" data-tab="skins">${this.tr('drawerTabSkins')}</button>
          <button class="sc-utab ${this.setupTab === 'automix' ? 'is-active' : ''}" data-action="setup-tab" data-tab="automix">${this.tr('drawerTabAutoMix')}</button>
          <button class="sc-utab ${this.setupTab === 'midi' ? 'is-active' : ''}" data-action="setup-tab" data-tab="midi">${this.tr('drawerTabMidi')}</button>
        </div>
      `;

      if (this.setupTab === 'skins') {
        const activeProf = this.engineState.masterSoundProfile;
        const activeCurve = this.engineState.crossfaderCurve;
        const activeKeyLock = this.engineState.keyLockMode;
        bodyEl.innerHTML = `
          ${tabsHtml}
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('setupSkinsChasisTitle')} · ${HARDWARE_SKINS.length} (7 DARK · 3 WHITE)</div>
            <div class="sc-carousel-wrap">
              <button class="sc-carousel-nav" data-action="carousel-step" data-track="scThemeCarouselTrack" data-dir="-1" aria-label="Previous theme">‹</button>
              <div class="sc-carousel-track" id="scThemeCarouselTrack">
                ${HARDWARE_SKINS.map(
                  (sk) => `
                  <button class="sc-theme-card ${sk.id === this.skinId ? 'is-active' : ''}" data-action="select-skin" data-skin-id="${sk.id}">
                    <div class="sc-theme-shell-preview" style="background:${sk.swatchBg}">
                      <div class="sc-theme-shell-bar">
                        <span class="sc-theme-shell-pill" style="background:${sk.swatchAccentA}"></span>
                        <span class="sc-theme-shell-pill" style="background:${sk.swatchAccentB}"></span>
                      </div>
                      <div class="sc-theme-shell-wave">
                        <span style="height:40%;background:${sk.swatchAccentA};opacity:0.7"></span>
                        <span style="height:85%;background:${sk.swatchAccentA}"></span>
                        <span style="height:60%;background:${sk.swatchAccentA};opacity:0.8"></span>
                        <span style="height:35%;background:${sk.isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.16)'}"></span>
                        <span style="height:75%;background:${sk.swatchAccentB}"></span>
                        <span style="height:55%;background:${sk.swatchAccentB};opacity:0.8"></span>
                        <span style="height:90%;background:${sk.swatchAccentB}"></span>
                      </div>
                    </div>
                    <div class="sc-theme-card-meta">
                      <span class="sc-theme-card-name">${sk.name}</span>
                      <span class="sc-theme-card-badge" style="color:${sk.swatchAccentA}">${sk.badge}</span>
                    </div>
                  </button>`
                ).join('')}
              </div>
              <button class="sc-carousel-nav" data-action="carousel-step" data-track="scThemeCarouselTrack" data-dir="1" aria-label="Next theme">›</button>
            </div>
          </div>
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('setupMasterSoundTitle')}</div>
            <div class="sc-sound-grid">
              ${MASTER_SOUND_PROFILE_DEFS.map((prof) => {
                const loc = this.localizedSoundProfile(prof.id);
                return `
                <button class="sc-sound-card ${prof.id === activeProf ? 'is-active' : ''}" data-action="select-sound-profile" data-sound-profile="${prof.id}">
                  <span class="sc-sound-label">${loc.label}</span>
                  <span class="sc-sound-sub">${loc.sub}</span>
                </button>`;
              }).join('')}
            </div>
          </div>
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('setupCrossfaderTitle')}</div>
            <div class="sc-sound-grid">
              ${CROSSFADER_CURVE_DEFS.map((c) => {
                const loc = this.localizedXfadeCurve(c.id);
                return `
                <button class="sc-sound-card ${c.id === activeCurve ? 'is-active' : ''}" data-action="select-xfader-curve" data-xfader-curve="${c.id}">
                  <span class="sc-sound-label">${loc.label}</span>
                  <span class="sc-sound-sub">${loc.sub}</span>
                </button>`;
              }).join('')}
            </div>
          </div>
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('setupKeyLockTitle')}</div>
            <div class="sc-sound-grid is-pair">
              ${KEY_LOCK_MODE_DEFS.map((m) => {
                const loc = this.localizedKeyLock(m.id);
                return `
                <button class="sc-sound-card ${m.id === activeKeyLock ? 'is-active' : ''}" data-action="select-key-lock" data-key-lock="${m.id}">
                  <span class="sc-sound-label">${loc.label}</span>
                  <span class="sc-sound-sub">${loc.sub}</span>
                </button>`;
              }).join('')}
            </div>
          </div>
          ${this.renderJogSkinDrawerSectionHtml()}
          ${this.renderLiveRecorderDrawerSectionHtml()}
          ${this.renderPwaDrawerSectionHtml()}
          ${this.renderDiagnosticsDetailsHtml()}
        `;
      } else if (this.setupTab === 'automix') {
        const ma = this.engineState.mixAuto;
        const as = this.engineState.autoSet;
        const activeName = this.localizedAutoModeFull(ma.style);
        bodyEl.innerHTML = `
          ${tabsHtml}
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('setupAutoMixModeTitle')} · ${ma.profileAutoSelected ? `${this.tr('modeAutoLabel')} → ${activeName}` : activeName} (${ma.transitionBars}${this.tr('hudPhraseUnit')})</div>
            <div class="sc-tune-profile-list">
              ${MIXAUTO_MODES.map(
                (m) => `
                <button class="sc-tune-profile-card ${m.id === ma.selectedMode ? 'is-active' : ''}" data-action="auto-mode" data-mode="${m.id}">
                  <div class="sc-tune-profile-top">
                    <span class="sc-tune-profile-name">${this.localizedAutoModeFull(m.id)}</span>
                    <span class="sc-tune-profile-tag">${this.localizedAutoModeTag(m.id)}</span>
                  </div>
                  <span class="sc-tune-profile-desc">${this.localizedAutoModeDesc(m.id)}</span>
                </button>`
              ).join('')}
            </div>
            <div class="sc-auto-meta-line">${escapeHtml(ma.selectionReason)} · ${this.tr('hudBarPrefix')} ${ma.bassSwapBar + 1}</div>
          </div>
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('setupQueueOrderTitle')}</div>
            <div class="sc-drawer-import-row">
              <button class="sc-auto-sec-btn ${as.orderMode === 'SMART' ? 'is-active' : ''}" data-action="autoset-order-toggle">
                ${as.orderMode === 'SMART' ? this.tr('queueOrderSmart') : this.tr('queueOrderUpload')}
              </button>
              <button class="sc-bounce-btn is-a" data-action="drawer" data-drawer="queue">${this.tr('queueOpenBtn')}</button>
            </div>
          </div>
          ${this.renderDiagnosticsDetailsHtml()}
        `;
      } else {
        const ms = this.midi.state;
        bodyEl.innerHTML = `
          ${tabsHtml}
          <div class="sc-drawer-section">
            <div class="sc-midi-status">${escapeHtml(ms.lastMessageLabel)}</div>
            <div class="sc-drawer-import-row">
              <button class="sc-bounce-btn is-a" data-action="midi-connect">${ms.connected ? this.tr('midiReconnect') : this.tr('midiConnect')}</button>
              <button class="sc-auto-sec-btn" data-action="midi-reset">${this.tr('midiResetMap')}</button>
            </div>
            <select class="sc-select sc-midi-profile-sel" id="midiProfileSel">
              ${MIDI_PROFILES.map(
                (p) => `<option value="${p.id}" ${p.id === ms.profile ? 'selected' : ''}>${p.name}</option>`
              ).join('')}
            </select>
          </div>
          <div class="sc-drawer-section">
            <div class="sc-drawer-sec-title">${this.tr('midiLearnTitle')}</div>
            ${MIDI_LEARN_TARGETS.map((def) => {
              const m = this.midi.getMappingForTarget(def.id);
              const learning = ms.learnTarget === def.id;
              return `
                <div class="sc-crate-item">
                  <div class="sc-crate-info">
                    <div class="sc-crate-name">${def.label}</div>
                    <div class="sc-crate-meta">${m ? `${m.type.toUpperCase()} CH${m.channel + 1} #${m.number}` : this.tr('midiUnmapped')}</div>
                  </div>
                  <button class="sc-tiny-btn ${learning ? 'is-active' : ''}" data-action="midi-learn" data-target="${def.id}">
                    ${learning ? this.tr('midiMoveBtn') : this.tr('midiLearnBtn')}
                  </button>
                </div>`;
            }).join('')}
          </div>
        `;
      }
    } else if (this.activeDrawer === 'queue') {
      const as = this.engineState.autoSet;
      titleEl.textContent = as.active
        ? `${this.tr('drawerQueue')} · ${as.currentIndex}/${as.totalCount}`
        : this.tr('drawerQueue');

      const listHtml =
        as.items.length === 0
          ? `<div class="sc-empty-note">${this.tr('queueEmpty')}</div>`
          : as.items
              .map((it, idx) => {
                const statusLabel =
                  it.status === 'active'
                    ? this.tr('queueStatusOnAir')
                    : it.status === 'next'
                      ? this.tr('queueStatusNext')
                      : it.status === 'played'
                        ? this.tr('queueStatusPlayed')
                        : this.tr('queueStatusQueued');
                const statusCls =
                  it.status === 'active'
                    ? 'is-active-track'
                    : it.status === 'next'
                      ? 'is-next-track'
                      : '';
                const metaParts = [
                  it.bpm ? `${Math.round(it.bpm)} BPM` : this.tr('queueAnalyzing'),
                  it.camelotKey && it.camelotKey !== '--' ? it.camelotKey : '',
                  statusLabel,
                ].filter(Boolean);
                const canControl = it.status === 'queued' || it.status === 'played';
                return `
                  <div class="sc-crate-item ${statusCls}">
                    <div class="sc-crate-info">
                      <div class="sc-crate-name">${idx + 1}. ${escapeHtml(it.name)}</div>
                      <div class="sc-crate-meta">${metaParts.join(' · ')}</div>
                    </div>
                    <div class="sc-crate-btns">
                      ${
                        canControl
                          ? `<button class="sc-tiny-btn is-a" data-action="queue-promote" data-id="${it.id}" title="${this.tr('queueNextBtn')}">${this.tr('queueNextBtn')}</button>
                             <button class="sc-tiny-btn" data-action="queue-remove" data-id="${it.id}" title="×">×</button>`
                          : ''
                      }
                    </div>
                  </div>`;
              })
              .join('');

      bodyEl.innerHTML = `
        <div class="sc-drawer-section">
          <div class="sc-drawer-import-row">
            <button class="sc-bounce-btn is-a" data-action="autoset-load">${this.tr('queueAddTracks')}</button>
            ${
              this.nativeBridge.isNativeIos
                ? `<button class="sc-auto-sec-btn" data-action="native-crate-folder">${this.tr('queueFolder')}</button>`
                : ''
            }
            <button class="sc-auto-sec-btn" data-action="autoset-order-toggle">${this.tr('queueOrderPrefix')} ${as.orderMode === 'SMART' ? this.tr('autoSetSmart') : this.tr('autoSetOrder')}</button>
          </div>
          ${
            as.active
              ? `<button class="sc-auto-primary-btn sc-crate-live-btn" data-action="mixauto-toggle">${this.engineState.mixAuto.active ? this.tr('blending') : this.tr('mixNextNow')}</button>`
              : ''
          }
        </div>
        <div class="sc-drawer-section">
          <div class="sc-drawer-sec-title">${this.tr('queueSectionTitle')} (${as.items.length})</div>
          ${listHtml}
        </div>
      `;
    }
    bodyEl.scrollTop = prevScroll;
  }

  private renderDiagnosticsDetailsHtml(): string {
    const diag = this.engine.getDiagnostics();
    const ac = diag.audioCore;
    const khz = ac.sampleRate > 0 ? `${(ac.sampleRate / 1000).toFixed(1)} kHz` : '--';
    const maxMb = Math.round(ac.wavPool.maxBytes / (1024 * 1024));
    return `
      <div class="sc-drawer-section">
        <details class="sc-diag-details" id="scDiagDetails" ${this.diagnosticsOpen ? 'open' : ''}>
          <summary class="sc-diag-summary">
            <span>${this.tr('diagTitle')}</span>
            <span class="sc-diag-tier-tag" id="diagTierTag">${diag.performanceTier.toUpperCase()} · ${diag.estimatedFps} FPS</span>
          </summary>
          <div class="sc-diag-grid">
            <div class="sc-diag-cell">
              <span class="sc-diag-k">AUDIO CTX</span>
              <span class="sc-diag-v" id="diagAudioCtx">${escapeHtml(ac.audioContextState)} · ${khz}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">SCHEDULER</span>
              <span class="sc-diag-v" id="diagSched">${ac.scheduler.ewmaJitterMs.toFixed(1)}ms · Q:${ac.scheduler.pendingEvents}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">WAV POOL</span>
              <span class="sc-diag-v" id="diagWavPool">${ac.wavPool.count}/${ac.wavPool.maxBuffers} · ${ac.wavPool.totalMegabytes.toFixed(1)}/${maxMb}MB</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">AUTOMIX</span>
              <span class="sc-diag-v" id="diagAutoMix">${diag.autoMixFsmState} · #${diag.transitionEpoch}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">FRAME EMA</span>
              <span class="sc-diag-v" id="diagFrameEma">${diag.avgFrameIntervalMs.toFixed(1)}ms · W:${diag.renderWorkMs.toFixed(1)}ms · ${diag.activeDpr}x</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">RENDER / DOM</span>
              <span class="sc-diag-v" id="diagWaveCache">${diag.domWritesPerSec}/s · ${diag.waveformCacheSurfaces} surf · C:${ac.scheduler.catchUpGuardsTriggered}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">JOG SKINS</span>
              <span class="sc-diag-v" id="diagJogSkins">${diag.skins.activeBitmaps}/2 · ${diag.skins.estimatedVramMb.toFixed(2)}MB · ${diag.skins.targetResolution}px</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">JOG FEEL</span>
              <span class="sc-diag-v" id="diagJogFeel">${diag.jogFeel} · ${diag.jogOverlayVramMb.toFixed(2)}MB · T:${diag.jogActiveTouch.A ? 'A' : ''}${diag.jogActiveTouch.B ? 'B' : ''}${!diag.jogActiveTouch.A && !diag.jogActiveTouch.B ? '-' : ''}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">HAPTICS</span>
              <span class="sc-diag-v" id="diagHaptics">${diag.haptics.enabled ? 'ON' : 'OFF'} · ${diag.haptics.backend.toUpperCase()} · I:${diag.haptics.impactCount} S:${diag.haptics.suppressedCount}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">GPU PROFILE</span>
              <span class="sc-diag-v" id="diagGpuProfile">${diag.gpuProfile.platformClass.toUpperCase()} · AMB OFF (${diag.gpuProfile.ambientVramMb.toFixed(2)}MB) · PM:${diag.gpuProfile.proMotionBoostActive ? '120' : diag.gpuProfile.proMotionBoostEligible ? 'RDY' : 'OFF'}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">NATIVE IO</span>
              <span class="sc-diag-v" id="diagNativeIo">CR:${diag.nativeBridge.crateFolderLinked ? diag.nativeBridge.crateTrackCount : '-'} · S:${diag.nativeBridge.nativeSkinStoreActive ? 'N' : 'W'}/R:${diag.nativeBridge.nativeRecorderSinkActive ? 'N' : 'W'} · SES:${diag.nativeBridge.sessionSaveCount}</span>
            </div>
            <div class="sc-diag-cell">
              <span class="sc-diag-k">WEBCONTENT BUDGET</span>
              <span class="sc-diag-v" id="diagMemBudget">${diag.memoryBudget.totalEstimatedWebContentMb.toFixed(1)} / ${diag.memoryBudget.strictModeBudgetMb} MB · ${diag.memoryBudget.withinStrictBudget ? 'OK' : 'HIGH'}</span>
            </div>
          </div>
        </details>
      </div>
    `;
  }

  private refreshDiagnosticsCardDom(): void {
    const details = document.getElementById('scDiagDetails') as HTMLDetailsElement | null;
    if (!details || !details.open) return;
    const diag = this.engine.getDiagnostics();
    const ac = diag.audioCore;
    const khz = ac.sampleRate > 0 ? `${(ac.sampleRate / 1000).toFixed(1)} kHz` : '--';
    const maxMb = Math.round(ac.wavPool.maxBytes / (1024 * 1024));
    const setDiag = (id: string, val: string) => {
      const el = document.getElementById(id);
      this.scheduler.domDiff.setText(id, el, val);
    };
    setDiag('diagTierTag', `${diag.currentTier.toUpperCase()} · ${diag.estimatedFps} FPS`);
    setDiag('diagAudioCtx', `${ac.audioContextState} · ${khz} · ${wasmDspKernel.engineLabel}`);
    setDiag('diagSched', `${ac.scheduler.ewmaJitterMs.toFixed(1)}ms · Q:${ac.scheduler.pendingEvents}`);
    setDiag(
      'diagWavPool',
      `${ac.wavPool.count}/${ac.wavPool.maxBuffers} · ${ac.wavPool.totalMegabytes.toFixed(1)}/${maxMb}MB`
    );
    setDiag('diagAutoMix', `${diag.autoMixFsmState} · #${diag.transitionEpoch}`);
    setDiag(
      'diagFrameEma',
      `${diag.avgFrameIntervalMs.toFixed(1)}ms · W:${diag.renderWorkMs.toFixed(1)}ms · ${diag.activeDpr}x`
    );
    setDiag(
      'diagWaveCache',
      `${diag.domWritesPerSec}/s · ${diag.waveformCacheSurfaces} surf · C:${ac.scheduler.catchUpGuardsTriggered}`
    );
    setDiag(
      'diagJogSkins',
      `${diag.skins.activeBitmaps}/2 · ${diag.skins.estimatedVramMb.toFixed(2)}MB · ${diag.skins.targetResolution}px`
    );
    setDiag(
      'diagJogFeel',
      `${diag.jogFeel} · ${diag.jogOverlayVramMb.toFixed(2)}MB · T:${diag.jogActiveTouch.A ? 'A' : ''}${diag.jogActiveTouch.B ? 'B' : ''}${!diag.jogActiveTouch.A && !diag.jogActiveTouch.B ? '-' : ''}`
    );
    setDiag(
      'diagHaptics',
      `${diag.haptics.enabled ? 'ON' : 'OFF'} · ${diag.haptics.backend.toUpperCase()} · I:${diag.haptics.impactCount} S:${diag.haptics.suppressedCount}`
    );
    setDiag(
      'diagGpuProfile',
      `${diag.gpuProfile.platformClass.toUpperCase()} · AMB OFF (${diag.gpuProfile.ambientVramMb.toFixed(2)}MB) · PM:${diag.gpuProfile.proMotionBoostActive ? '120' : diag.gpuProfile.proMotionBoostEligible ? 'RDY' : 'OFF'}`
    );
    setDiag(
      'diagNativeIo',
      `CR:${diag.nativeBridge.crateFolderLinked ? diag.nativeBridge.crateTrackCount : '-'} · S:${diag.nativeBridge.nativeSkinStoreActive ? 'N' : 'W'}/R:${diag.nativeBridge.nativeRecorderSinkActive ? 'N' : 'W'} · SES:${diag.nativeBridge.sessionSaveCount}`
    );
    setDiag(
      'diagMemBudget',
      `${diag.memoryBudget.totalEstimatedWebContentMb.toFixed(1)} / ${diag.memoryBudget.strictModeBudgetMb} MB · ${diag.memoryBudget.withinStrictBudget ? 'OK' : 'HIGH'}`
    );
  }

  private updateCrateListHtml(): void {
    const listEl = document.getElementById('scCrateList');
    if (!listEl) return;

    const q = this.crateSearchQuery.trim().toLowerCase();
    const filtered = q
      ? this.crateState.items.filter(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            (it.key && it.key.toLowerCase().includes(q)) ||
            (it.bpm && String(Math.round(it.bpm)).includes(q))
        )
      : this.crateState.items;

    if (this.crateState.items.length === 0) {
      listEl.innerHTML = `<div class="sc-empty-note">${this.tr('crateEmpty')}</div>`;
      return;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="sc-empty-note">${this.tr('crateNoMatch')} "${escapeHtml(this.crateSearchQuery.trim())}".</div>`;
      return;
    }

    const dA = this.engineState.decks.A;
    const dB = this.engineState.decks.B;
    const refDeck =
      dA.isPlaying && !dB.isPlaying
        ? dA
        : dB.isPlaying && !dA.isPlaying
          ? dB
          : this.engineState.crossfader <= 0.5
            ? dA.hasTrack
              ? dA
              : dB
            : dB.hasTrack
              ? dB
              : dA;
    const refKey = refDeck.hasTrack && refDeck.camelotKey && refDeck.camelotKey !== '--' ? refDeck.camelotKey : '';

    listEl.innerHTML = filtered
      .map((it) => {
        const metaParts = [
          it.format,
          fmtBytes(it.size),
          it.bpm && it.bpm > 0 ? `${Math.round(it.bpm)} BPM` : '',
          it.key && it.key !== '--' ? it.key : '',
          it.duration && it.duration > 0 ? fmtTime(it.duration) : '',
        ].filter(Boolean);

        let matchBadge = '';
        if (it.kind === 'track' && refKey && it.key && it.key !== '--') {
          const match = evaluateHarmonicPair(refKey, it.key);
          if (match.compatible && match.score >= 0.78) {
            const pct = Math.round(match.score * 100);
            const tagLabel = match.relation === 'ENERGY_BOOST' ? 'BOOST' : match.tag;
            matchBadge = `<span class="sc-crate-match ${match.relation === 'ENERGY_BOOST' ? 'is-boost' : ''}" title="${match.label} (${pct}%)">${tagLabel}</span>`;
          }
        }

        return `
          <div class="sc-crate-item">
            <div class="sc-crate-info">
              <div class="sc-crate-name">${escapeHtml(it.name)}</div>
              <div class="sc-crate-meta"><span>${metaParts.join(' · ')}</span>${matchBadge}</div>
            </div>
            <div class="sc-crate-btns">
              <button class="sc-tiny-btn is-a" data-action="crate-load-saved" data-id="${it.id}" data-deck="A">A</button>
              <button class="sc-tiny-btn is-b" data-action="crate-load-saved" data-id="${it.id}" data-deck="B">B</button>
              <button class="sc-tiny-btn" data-action="crate-download" data-id="${it.id}">DL</button>
              <button class="sc-tiny-btn" data-action="crate-delete" data-id="${it.id}">×</button>
            </div>
          </div>`;
      })
      .join('');
  }

  private renderStreamingDrawerHtml(): string {
    const conn = this.streaming.getConnections();
    const ytConnected = this.streaming.isYouTubeConnected();
    const likedCount = this.getMergedLikedTracks().length;
    const savedPlaylistsCount =
      this.streaming.getSavedPlaylists().length + this.streamYtUserPlaylists.length;

    const subTabsHtml = `
      <div class="sc-stream-subtabs">
        <button class="sc-stream-subtab ${this.streamSubTab === 'search' ? 'is-active' : ''}" data-action="stream-subtab" data-subtab="search">${this.tr('streamSubSearch')}</button>
        <button class="sc-stream-subtab ${this.streamSubTab === 'liked' ? 'is-active' : ''}" data-action="stream-subtab" data-subtab="liked">♥ ${this.tr('streamSubLiked')}${likedCount > 0 ? ` (${likedCount})` : ''}</button>
        <button class="sc-stream-subtab ${this.streamSubTab === 'playlists' ? 'is-active' : ''}" data-action="stream-subtab" data-subtab="playlists">${this.tr('streamSubPlaylists')}${savedPlaylistsCount > 0 ? ` (${savedPlaylistsCount})` : ''}</button>
      </div>
    `;

    const ytBarHtml = ytConnected
      ? `
        <div class="sc-stream-yt-bar">
          <div class="sc-stream-yt-status"><span class="sc-stream-dot" style="background:#FF0033"></span>${escapeHtml(this.tr('streamYtConnected'))}</div>
          <div class="sc-stream-yt-btns">
            <button class="sc-stream-yt-btn" data-action="stream-yt-sync-liked">${escapeHtml(this.tr('streamYtSyncLiked'))}</button>
            <button class="sc-stream-yt-btn is-ghost" data-action="stream-yt-logout">${escapeHtml(this.tr('streamYtLogoutBtn'))}</button>
          </div>
        </div>`
      : `
        <div class="sc-stream-yt-bar">
          <div class="sc-stream-yt-status"><span class="sc-stream-dot" style="background:#FF0033"></span>YouTube Music</div>
          <div class="sc-stream-yt-btns">
            <button class="sc-stream-yt-btn" data-action="stream-yt-login">${escapeHtml(this.tr('streamYtLoginBtn'))}</button>
            <button class="sc-stream-yt-btn is-ghost ${this.streamAccountsOpen ? 'is-open' : ''}" data-action="stream-toggle-accounts">${escapeHtml(this.tr('streamAccountsBtn'))}</button>
          </div>
        </div>`;

    const accountsHtml = this.streamAccountsOpen
      ? `
        <div class="sc-stream-accounts-box">
          <div class="sc-drawer-sec-title">${this.tr('streamAccountsTitle')}</div>
          <div class="sc-stream-acc-field">
            <label for="scStreamGoogleClientId">Google OAuth Client ID (YouTube Sign-In)</label>
            <input id="scStreamGoogleClientId" class="sc-stream-acc-input" type="text" value="${escapeHtml(conn.googleClientId)}" placeholder="xxxx.apps.googleusercontent.com" autocomplete="off" />
          </div>
          <div class="sc-stream-acc-field">
            <label for="scStreamYtAccessToken">YouTube OAuth Access Token (optional)</label>
            <input id="scStreamYtAccessToken" class="sc-stream-acc-input" type="password" value="${escapeHtml(conn.youtubeAccessToken)}" placeholder="ya29.… (auto-filled after Google sign-in)" autocomplete="off" />
          </div>
          <div class="sc-stream-acc-field">
            <label for="scStreamYtEndpoint">YouTube Music Audio Endpoint</label>
            <input id="scStreamYtEndpoint" class="sc-stream-acc-input" type="url" value="${escapeHtml(conn.youtubeStreamEndpoint)}" placeholder="https://your-resolver/audio?url={url}" autocomplete="off" />
          </div>
          <div class="sc-stream-acc-field">
            <label for="scStreamSpotifyToken">Spotify OAuth Token</label>
            <input id="scStreamSpotifyToken" class="sc-stream-acc-input" type="password" value="${escapeHtml(conn.spotifyAccessToken)}" placeholder="Bearer token (optional)" autocomplete="off" />
          </div>
          <div class="sc-stream-acc-field">
            <label for="scStreamScClientId">SoundCloud Client ID</label>
            <input id="scStreamScClientId" class="sc-stream-acc-input" type="text" value="${escapeHtml(conn.soundcloudClientId)}" placeholder="client_id (optional)" autocomplete="off" />
          </div>
          <div class="sc-stream-acc-field">
            <label for="scStreamAppleToken">Apple Music Developer Token</label>
            <input id="scStreamAppleToken" class="sc-stream-acc-input" type="password" value="${escapeHtml(conn.appleMusicToken)}" placeholder="JWT token (optional)" autocomplete="off" />
          </div>
          <button class="sc-auto-sec-btn" data-action="stream-save-accounts">${this.tr('streamSaveKeys')}</button>
        </div>`
      : '';

    if (this.streamSubTab === 'liked') {
      return `
        <div class="sc-drawer-section">
          ${subTabsHtml}
          ${ytBarHtml}
          ${accountsHtml}
          <div id="scStreamList" class="sc-stream-list"></div>
        </div>
      `;
    }

    if (this.streamSubTab === 'playlists') {
      return `
        <div class="sc-drawer-section">
          ${subTabsHtml}
          <div class="sc-stream-search-row">
            <input type="url" id="scStreamPlaylistUrl" class="sc-crate-search" value="${escapeHtml(this.streamPlaylistInput)}" placeholder="${escapeHtml(this.tr('streamPlaylistPlaceholder'))}" autocomplete="off" />
            <button class="sc-stream-go-btn" data-action="stream-import-playlist">${escapeHtml(this.tr('streamPlaylistImportBtn'))}</button>
          </div>
          ${ytBarHtml}
          ${accountsHtml}
          <div id="scStreamList" class="sc-stream-list"></div>
        </div>
      `;
    }

    const providerPills = [
      `<button class="sc-stream-pill ${this.streamFilter === 'all' ? 'is-active' : ''}" data-action="stream-filter" data-provider="all">${this.tr('streamAll')}</button>`,
      ...STREAMING_PROVIDERS.map(
        (p) => `
          <button class="sc-stream-pill ${this.streamFilter === p.id ? 'is-active' : ''}" data-action="stream-filter" data-provider="${p.id}">
            <span class="sc-stream-dot" style="background:${p.accentHex}"></span>${escapeHtml(p.label)}
          </button>`
      ),
    ].join('');

    const genresHtml = STREAMING_GENRE_PRESETS.map(
      (g) =>
        `<button class="sc-stream-genre-chip" data-action="stream-genre" data-query="${escapeHtml(g.query)}">${escapeHtml(g.label)}</button>`
    ).join('');

    return `
      <div class="sc-drawer-section">
        ${subTabsHtml}
        <div class="sc-stream-providers">${providerPills}</div>
        <div class="sc-stream-search-row">
          <input type="search" id="scStreamSearch" class="sc-crate-search" value="${escapeHtml(this.streamQuery)}" placeholder="${escapeHtml(this.tr('streamSearchPlaceholder'))}" autocomplete="off" />
          <button class="sc-stream-go-btn" data-action="stream-search-go" aria-label="Search">GO</button>
          <button class="sc-stream-acc-btn ${this.streamAccountsOpen ? 'is-open' : ''}" data-action="stream-toggle-accounts">${this.tr('streamAccountsBtn')}</button>
        </div>
        <div class="sc-stream-genres">${genresHtml}</div>
        ${accountsHtml}
        <div id="scStreamList" class="sc-stream-list"></div>
      </div>
    `;
  }

  private renderStreamTrackRowHtml(item: StreamingTrackItem): string {
    const providerMeta = STREAMING_PROVIDERS.find((p) => p.id === item.provider) ?? STREAMING_PROVIDERS[0];
    const isAuditioning = this.streamAuditionId === item.id;
    const isLoading = this.streamLoadingTrackId === item.id;
    const isLiked = this.streaming.isTrackLiked(item.id);
    const durLabel = item.durationSec > 0 ? fmtTime(item.durationSec) : '--:--';
    const modeTag = item.isPreview ? this.tr('streamPreviewTag') : this.tr('streamFullTag');
    const safeId = escapeHtml(item.id);
    const artHtml = item.artworkUrl
      ? `<img class="sc-stream-art" src="${escapeHtml(item.artworkUrl)}" alt="" loading="lazy" decoding="async" />`
      : `<span class="sc-stream-art-fallback">${escapeHtml(providerMeta.shortLabel.slice(0, 2))}</span>`;

    return `
      <div class="sc-stream-item ${isLoading ? 'is-loading' : ''}">
        <div class="sc-stream-art-wrap">
          ${artHtml}
          <button class="sc-stream-audition-btn ${isAuditioning ? 'is-playing' : ''}" data-action="stream-audition" data-track-id="${safeId}" aria-label="Preview">${isAuditioning ? '■' : '▶'}</button>
        </div>
        <div class="sc-stream-info">
          <div class="sc-stream-title">${escapeHtml(item.title)}</div>
          <div class="sc-stream-sub">
            <span class="sc-stream-tag" style="background:${providerMeta.accentHex}">${escapeHtml(providerMeta.shortLabel)}</span>
            <span class="sc-stream-format-tag">${escapeHtml(modeTag)}</span>
            <span>${escapeHtml(item.artist)} · ${durLabel}</span>
          </div>
        </div>
        <div class="sc-stream-actions">
          <button class="sc-stream-like-btn ${isLiked ? 'is-liked' : ''}" data-action="stream-like" data-track-id="${safeId}" aria-label="Like">${isLiked ? '♥' : '♡'}</button>
          <button class="sc-tiny-btn is-a" data-action="stream-load" data-track-id="${safeId}" data-deck="A">A</button>
          <button class="sc-tiny-btn is-b" data-action="stream-load" data-track-id="${safeId}" data-deck="B">B</button>
          <button class="sc-tiny-btn" data-action="stream-queue" data-track-id="${safeId}">+SET</button>
        </div>
      </div>
    `;
  }

  private getMergedLikedTracks(): StreamingTrackItem[] {
    const localLiked = this.streaming.getLikedTracks();
    if (this.streamYtLikedTracks.length === 0) return [...localLiked];
    const seen = new Set<string>();
    const out: StreamingTrackItem[] = [];
    for (const t of localLiked) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        out.push(t);
      }
    }
    for (const t of this.streamYtLikedTracks) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        out.push(t);
      }
    }
    return out;
  }

  private renderPlaylistSummaryCardHtml(pl: StreamingPlaylistSummary, removable: boolean): string {
    const safeId = escapeHtml(pl.id);
    const artHtml = pl.artworkUrl
      ? `<img class="sc-stream-art" src="${escapeHtml(pl.artworkUrl)}" alt="" loading="lazy" decoding="async" />`
      : `<span class="sc-stream-art-fallback">PL</span>`;
    return `
      <div class="sc-stream-pl-card">
        <button class="sc-stream-pl-open-btn" data-action="stream-open-playlist" data-playlist-id="${safeId}">
          <div class="sc-stream-art-wrap">${artHtml}</div>
          <div class="sc-stream-info">
            <div class="sc-stream-title">${escapeHtml(pl.title)}</div>
            <div class="sc-stream-sub">
              <span class="sc-stream-tag" style="background:#FF0033">YT MUSIC</span>
              <span>${escapeHtml(pl.author)}${pl.trackCount > 0 ? ` · ${pl.trackCount}` : ''}</span>
            </div>
          </div>
        </button>
        ${
          removable
            ? `<button class="sc-tiny-btn" data-action="stream-remove-playlist" data-playlist-id="${safeId}" aria-label="Remove">×</button>`
            : ''
        }
      </div>
    `;
  }

  private updateStreamingListHtml(): void {
    const listEl = document.getElementById('scStreamList');
    if (!listEl) return;

    const errHtml = this.streamError
      ? `<div class="sc-stream-error">${escapeHtml(this.streamError)}</div>`
      : '';

    if (this.streamLoading) {
      listEl.innerHTML = `${errHtml}<div class="sc-stream-hint">${escapeHtml(this.tr('streamSearching'))}</div>`;
      return;
    }

    if (this.streamSubTab === 'liked') {
      const liked = this.getMergedLikedTracks();
      if (liked.length === 0) {
        listEl.innerHTML = `${errHtml}<div class="sc-stream-hint">${escapeHtml(this.tr('streamLikedEmpty'))}</div>`;
        return;
      }
      listEl.innerHTML = `${errHtml}${liked.map((it) => this.renderStreamTrackRowHtml(it)).join('')}`;
      return;
    }

    if (this.streamSubTab === 'playlists') {
      if (this.streamActivePlaylist) {
        const pl = this.streamActivePlaylist;
        listEl.innerHTML = `
          ${errHtml}
          <div class="sc-stream-pl-header">
            <div class="sc-stream-pl-meta">
              <div class="sc-stream-pl-title">${escapeHtml(pl.title)}</div>
              <div class="sc-stream-pl-sub">${escapeHtml(pl.author)} · ${pl.tracks.length}</div>
            </div>
            <div class="sc-stream-yt-btns">
              <button class="sc-stream-yt-btn" data-action="stream-queue-playlist">${escapeHtml(this.tr('streamPlaylistLoadAll'))}</button>
              <button class="sc-stream-yt-btn is-ghost" data-action="stream-close-playlist">←</button>
            </div>
          </div>
          ${pl.tracks.map((it) => this.renderStreamTrackRowHtml(it)).join('')}
        `;
        return;
      }

      const saved = this.streaming.getSavedPlaylists();
      const ytOwned = this.streamYtUserPlaylists.filter((y) => !saved.some((s) => s.id === y.id));
      if (saved.length === 0 && ytOwned.length === 0) {
        listEl.innerHTML = `${errHtml}<div class="sc-stream-hint">${escapeHtml(this.tr('streamPlaylistsEmpty'))}</div>`;
        return;
      }
      listEl.innerHTML = `
        ${errHtml}
        ${saved.map((p) => this.renderPlaylistSummaryCardHtml(p, true)).join('')}
        ${ytOwned.map((p) => this.renderPlaylistSummaryCardHtml(p, false)).join('')}
      `;
      return;
    }

    if (this.streamQuery.trim().length > 0) {
      if (this.streamResults.length === 0) {
        listEl.innerHTML = `${errHtml}<div class="sc-stream-hint">${escapeHtml(this.tr('streamNoResults'))}</div>`;
        return;
      }
      listEl.innerHTML = `${errHtml}${this.streamResults.map((it) => this.renderStreamTrackRowHtml(it)).join('')}`;
      return;
    }

    const recent = this.streaming.getRecentTracks();
    const recentFiltered =
      this.streamFilter === 'all' ? recent : recent.filter((r) => r.provider === this.streamFilter);
    const activeProvider =
      this.streamFilter === 'all'
        ? null
        : STREAMING_PROVIDERS.find((p) => p.id === this.streamFilter) ?? null;
    const providerHint = activeProvider
      ? this.locale === 'ru'
        ? activeProvider.hintRu
        : activeProvider.hintEn
      : this.tr('streamEmptyHint');

    if (recentFiltered.length > 0) {
      listEl.innerHTML = `
        ${errHtml}
        <div class="sc-drawer-sec-title">${escapeHtml(this.tr('streamRecentTitle'))} (${recentFiltered.length})</div>
        ${recentFiltered.map((it) => this.renderStreamTrackRowHtml(it)).join('')}
        <div class="sc-stream-hint">${escapeHtml(providerHint)}</div>
      `;
    } else {
      listEl.innerHTML = `${errHtml}<div class="sc-stream-hint">${escapeHtml(providerHint)}</div>`;
    }
  }

  private scheduleStreamingSearch(immediate: boolean): void {
    if (this.streamSearchTimer !== null) {
      clearTimeout(this.streamSearchTimer);
      this.streamSearchTimer = null;
    }
    const q = this.streamQuery.trim();
    if (!q) {
      this.streamSearchAbort?.abort();
      this.streamSearchAbort = null;
      this.streamLoading = false;
      this.streamError = null;
      this.streamResults = [];
      this.updateStreamingListHtml();
      return;
    }
    if (immediate) {
      void this.executeStreamingSearch(q);
    } else {
      this.streamSearchTimer = setTimeout(() => {
        this.streamSearchTimer = null;
        void this.executeStreamingSearch(this.streamQuery.trim());
      }, 360);
    }
  }

  private async executeStreamingSearch(query: string): Promise<void> {
    if (!query) return;
    if (extractYouTubePlaylistId(query)) {
      this.streamPlaylistInput = query;
      this.streamSubTab = 'playlists';
      await this.handleImportPlaylist(query);
      return;
    }
    this.streamSearchAbort?.abort();
    const abort = new AbortController();
    this.streamSearchAbort = abort;
    this.streamLoading = true;
    this.streamError = null;
    this.updateStreamingListHtml();

    try {
      const items = await this.streaming.search(query, this.streamFilter, abort.signal);
      if (abort.signal.aborted) return;
      this.streamResults = items;
      this.streamLoading = false;
      this.updateStreamingListHtml();
    } catch (err) {
      if (abort.signal.aborted) return;
      this.streamLoading = false;
      this.streamResults = [];
      this.streamError = err instanceof Error ? err.message : this.tr('streamErrorFetch');
      this.updateStreamingListHtml();
    }
  }

  private async handleImportPlaylist(urlOrId: string): Promise<void> {
    const trimmed = urlOrId.trim();
    if (!trimmed) return;
    this.streamSearchAbort?.abort();
    const abort = new AbortController();
    this.streamSearchAbort = abort;
    this.streamSubTab = 'playlists';
    this.streamLoading = true;
    this.streamError = null;
    this.renderDrawerBody();

    try {
      const payload = await this.streaming.fetchYouTubePlaylist(trimmed, abort.signal);
      if (abort.signal.aborted) return;
      this.streamActivePlaylist = payload;
      this.streamPlaylistInput = '';
      this.streamLoading = false;
      this.haptics.impact('light');
      this.showToast(`${payload.title} · ${payload.tracks.length}`);
      this.renderDrawerBody();
    } catch (err) {
      if (abort.signal.aborted) return;
      this.streamLoading = false;
      this.streamError = err instanceof Error ? err.message : this.tr('streamErrorFetch');
      this.renderDrawerBody();
    }
  }

  private async handleSyncYouTubeLiked(silent: boolean): Promise<void> {
    this.streamLoading = true;
    this.streamError = null;
    if (!silent) this.updateStreamingListHtml();
    try {
      const tracks = await this.streaming.fetchYouTubeLikedTracks();
      this.streamYtLikedTracks = tracks;
      this.streamLoading = false;
      if (!silent) {
        this.showToast(`YouTube ♥ · ${tracks.length}`);
      }
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.renderDrawerBody();
      }
    } catch (err) {
      this.streamLoading = false;
      this.streamError = err instanceof Error ? err.message : this.tr('streamErrorFetch');
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.renderDrawerBody();
      }
    }
  }

  private async handleSyncYouTubePlaylists(): Promise<void> {
    try {
      const list = await this.streaming.fetchYouTubeUserPlaylists();
      this.streamYtUserPlaylists = list;
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.renderDrawerBody();
      }
    } catch {
      // keep existing saved playlists
    }
  }

  private async handleQueuePlaylistToSet(tracks: readonly StreamingTrackItem[]): Promise<void> {
    if (this.streamLoadingTrackId) return;
    this.stopStreamAudition();
    this.engine.unlockAudioForMobileGesture();
    const batch = tracks.slice(0, 8);
    if (batch.length === 0) return;

    this.streamLoadingTrackId = batch[0].id;
    this.updateStreamingListHtml();
    this.showToast(`${this.tr('streamLoadingDeck')} +SET (${batch.length})…`);

    try {
      await this.nativeBridge.audioSession.beginIosAudioPlaybackPrep();
      const files: File[] = [];
      for (const track of batch) {
        try {
          const { file } = await this.streaming.fetchTrackAsAudioFile(track);
          files.push(file);
        } catch {
          // skip tracks without resolvable stream
        }
      }
      if (files.length > 0) {
        this.engine.addFilesToAutoSet(files);
        this.haptics.impact('soft');
        this.showToast(`${this.tr('streamAddedQueue')} (${files.length})`);
        if (this.activeDrawer === 'crate') this.closeDrawer();
      } else {
        this.showToast(this.tr('streamErrorFetch'));
      }
    } finally {
      this.streamLoadingTrackId = null;
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.updateStreamingListHtml();
      }
    }
  }

  private findStreamingTrackById(id: string): StreamingTrackItem | null {
    if (!id) return null;
    const inResults = this.streamResults.find((t) => t.id === id);
    if (inResults) return inResults;
    const inPl = this.streamActivePlaylist?.tracks.find((t) => t.id === id);
    if (inPl) return inPl;
    const inYtLiked = this.streamYtLikedTracks.find((t) => t.id === id);
    if (inYtLiked) return inYtLiked;
    const inLocalLiked = this.streaming.getLikedTracks().find((t) => t.id === id);
    if (inLocalLiked) return inLocalLiked;
    return this.streaming.getRecentTracks().find((t) => t.id === id) ?? null;
  }

  private stopStreamAudition(): void {
    if (this.streamAuditionAudio) {
      try {
        this.streamAuditionAudio.pause();
        this.streamAuditionAudio.removeAttribute('src');
        this.streamAuditionAudio.load();
      } catch {
        // ignore audio teardown errors
      }
      this.streamAuditionAudio = null;
    }
    if (this.streamAuditionId !== null) {
      this.streamAuditionId = null;
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.updateStreamingListHtml();
      }
    }
  }

  private async toggleStreamAudition(rawTrack: StreamingTrackItem): Promise<void> {
    if (this.streamAuditionId === rawTrack.id) {
      this.stopStreamAudition();
      return;
    }
    this.stopStreamAudition();
    this.streamAuditionId = rawTrack.id;
    this.updateStreamingListHtml();

    let track = rawTrack;
    if (!track.streamUrl) {
      try {
        track = await this.streaming.resolvePlayableStream(rawTrack);
      } catch {
        if (this.streamAuditionId === rawTrack.id) {
          this.stopStreamAudition();
          this.showToast(this.tr('streamErrorFetch'));
        }
        return;
      }
    }
    if (this.streamAuditionId !== rawTrack.id) return;
    if (!track.streamUrl) {
      this.stopStreamAudition();
      this.showToast(this.tr('streamErrorFetch'));
      return;
    }

    const audio = new Audio(track.streamUrl);
    audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    audio.volume = 0.82;
    audio.addEventListener(
      'ended',
      () => {
        if (this.streamAuditionId === rawTrack.id) {
          this.stopStreamAudition();
        }
      },
      { once: true }
    );
    audio.addEventListener(
      'error',
      () => {
        if (this.streamAuditionId === rawTrack.id) {
          this.stopStreamAudition();
          this.showToast(this.tr('streamErrorFetch'));
        }
      },
      { once: true }
    );
    this.streamAuditionAudio = audio;
    void audio.play().catch(() => {
      if (this.streamAuditionId === rawTrack.id) {
        this.stopStreamAudition();
        this.showToast(this.tr('streamErrorFetch'));
      }
    });
  }

  private async handleStreamLoadToDeck(deck: DeckId, track: StreamingTrackItem): Promise<void> {
    if (this.streamLoadingTrackId) return;
    this.stopStreamAudition();
    this.engine.unlockAudioForMobileGesture();
    this.streamLoadingTrackId = track.id;
    this.updateStreamingListHtml();
    this.showToast(`${this.tr('streamLoadingDeck')} ${deck}: ${track.title}…`);

    try {
      await this.nativeBridge.audioSession.beginIosAudioPlaybackPrep();
      const { file } = await this.streaming.fetchTrackAsAudioFile(track);
      const ok = await this.engine.loadCustomTrack(deck, file);
      if (ok) {
        this.haptics.impact('soft');
        this.showToast(`${this.tr('streamLoadedDeck')} ${deck}: "${track.title}"`);
        if (this.activeDrawer === 'crate') this.closeDrawer();
      } else {
        this.showToast(this.tr('streamErrorFetch'));
      }
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : this.tr('streamErrorFetch'));
    } finally {
      this.streamLoadingTrackId = null;
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.updateStreamingListHtml();
      }
    }
  }

  private async handleStreamQueueToSet(track: StreamingTrackItem): Promise<void> {
    if (this.streamLoadingTrackId) return;
    this.stopStreamAudition();
    this.engine.unlockAudioForMobileGesture();
    this.streamLoadingTrackId = track.id;
    this.updateStreamingListHtml();
    this.showToast(`${this.tr('streamLoadingDeck')} +SET: ${track.title}…`);

    try {
      await this.nativeBridge.audioSession.beginIosAudioPlaybackPrep();
      const { file } = await this.streaming.fetchTrackAsAudioFile(track);
      this.engine.addFilesToAutoSet([file]);
      this.haptics.impact('light');
      this.showToast(`${this.tr('streamAddedQueue')}: "${track.title}"`);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : this.tr('streamErrorFetch'));
    } finally {
      this.streamLoadingTrackId = null;
      if (this.activeDrawer === 'crate' && this.crateTab === 'streaming') {
        this.updateStreamingListHtml();
      }
    }
  }

  private rebuildPlatterSvgs(): void {
    this.mixAutoCanvasRenderer?.invalidate();
    this.fxXyRenderer?.invalidate();
  }

  // ---- Step 8: Single-rAF RenderScheduler + 3-Tier Cadence + Visual Physics ----

  public setBackgroundPaused(paused: boolean): void {
    this.scheduler.setPaused(paused);
  }

  /**
   * Layer 1 — Audio-Clock Interpolated Layer (60/120fps):
   * Playhead, OffscreenCanvas RGB waveform scroll, Phase Meter, and vinyl platters
   * interpolated directly from `AudioContext.currentTime` with offscreen visibility gating.
   */
  private renderAudioInterpolatedFrame(nowMs: number): void {
    const s = this.visualBridge.getSnapshot();
    const dA = s.decks.A;
    const dB = s.decks.B;
    const liveAudioTime = this.visualBridge.getAudioClockTime();
    const fA = this.visualBridge.readDeckFrame('A', liveAudioTime);
    const fB = this.visualBridge.readDeckFrame('B', liveAudioTime);
    const interpPhaseDelta = this.visualBridge.computeInterpolatedSyncPhaseDelta(fA, fB);
    const showA = this.deckView !== 'B';
    const showB = this.deckView !== 'A';
    const drawRingsThisFrame = performanceGuard.shouldDrawJogRing();

    const dtSec =
      this.lastJogFrameMs > 0
        ? Math.min(0.08, Math.max(0.001, (nowMs - this.lastJogFrameMs) / 1000))
        : 0.016;
    this.lastJogFrameMs = nowMs;

    const perfTier = performanceGuard.tier;
    const isMobile = performanceGuard.isMobileDevice;
    const physOut = this.visualPhysics.state;
    const rp = this.jogRenderParamsScratch;

    // 1. Hot GPU Path: 3-layer zero-alloc jog renderers + OffscreenCanvas waveforms
    if (this.isDesktop || this.mobileTab === 'DECKS') {
      if (showA) {
        const specA = this.engine.getDeckSpectralData('A');
        const jpA = this.jogPhysics.A;
        stepJogPhysics(jpA, dtSec, fA.isPlaying, fA.currentTime);
        if (!jpA.isRimTouched && Math.abs(jpA.bendRatio - this.lastSentRimBend.A) > 0.0004) {
          this.lastSentRimBend.A = jpA.bendRatio;
          if (fA.isPlaying) this.engine.setJogRimBend('A', jpA.bendRatio);
        }
        const wavesA = this.deckWaveRenderers.A;
        for (let i = 0; i < wavesA.length; i++) {
          if (this.scheduler.isSurfaceVisible(`wave_A_${i}`)) {
            wavesA[i].draw(dA, specA, s.mixAuto, fA.currentTime);
          }
        }
        const nativeCoversJog = this.nativeJogBridge.isAvailable && this.activeDrawer === null;
        if (drawRingsThisFrame && !nativeCoversJog) {
          const skA = this.jogSkinManager.getDeckSkinState('A');
          const mixA = s.mixAuto.active ? 0.35 : 0;
          const gallerySpecA = this.activeGallerySkinId.A ? getGallerySkinById(this.activeGallerySkinId.A) : undefined;
          rp.tier = perfTier;
          rp.isMobile = isMobile;
          rp.angleRad = jpA.angleRad;
          rp.progress01 = dA.duration > 0 ? fA.currentTime / dA.duration : 0;
          rp.remainingSec = dA.duration > 0 ? Math.max(0, dA.duration - fA.currentTime) : 0;
          rp.hasTrack = dA.hasTrack;
          rp.isPlaying = fA.isPlaying;
          rp.subEnergy01 = physOut.sub;
          rp.bassSwapImpulse01 = physOut.bassSwapImpulse;
          rp.accentR = skA.accentRgb.r * (1 - mixA) + physOut.accentR * mixA;
          rp.accentG = skA.accentRgb.g * (1 - mixA) + physOut.accentG * mixA;
          rp.accentB = skA.accentRgb.b * (1 - mixA) + physOut.accentB * mixA;
          rp.skinBitmap = skA.bitmap;
          rp.keepSkinUpright = gallerySpecA?.category === 'MINIDISC';
          rp.activeZone = jpA.zone;
          rp.isVinylTouched = jpA.isVinylTouched;
          rp.isRimTouched = jpA.isRimTouched;
          rp.rimBendRatio = jpA.bendRatio;
          rp.hotCueProgress0 = dA.duration > 0 && dA.hotCues[0] !== null ? dA.hotCues[0] / dA.duration : -1;
          rp.hotCueProgress1 = dA.duration > 0 && dA.hotCues[1] !== null ? dA.hotCues[1] / dA.duration : -1;
          rp.hotCueProgress2 = dA.duration > 0 && dA.hotCues[2] !== null ? dA.hotCues[2] / dA.duration : -1;
          rp.hotCueProgress3 = dA.duration > 0 && dA.hotCues[3] !== null ? dA.hotCues[3] / dA.duration : -1;
          rp.midEnergy01 = physOut.mid;
          rp.highEnergy01 = physOut.high;
          rp.velocityRatio = jpA.velocityRatio;
          rp.beatPhase01 = fA.beatPhase;
          rp.loopActive = dA.loopBeats > 0;
          rp.autoMixActive = s.mixAuto.active;

          const canvasesA = this.jogCanvases.A;
          for (let i = 0; i < canvasesA.length; i++) {
            const entry = canvasesA[i];
            if (entry.ctx && entry.cssSize > 0 && this.scheduler.isSurfaceVisible(`jog_A_${i}`)) {
              rp.cssSize = entry.cssSize;
              rp.dpr = entry.dpr;
              this.jogWheelRenderer.renderDeckJog(entry.ctx, rp);
            }
          }
        }
      }
      if (showB) {
        const specB = this.engine.getDeckSpectralData('B');
        const jpB = this.jogPhysics.B;
        stepJogPhysics(jpB, dtSec, fB.isPlaying, fB.currentTime);
        if (!jpB.isRimTouched && Math.abs(jpB.bendRatio - this.lastSentRimBend.B) > 0.0004) {
          this.lastSentRimBend.B = jpB.bendRatio;
          if (fB.isPlaying) this.engine.setJogRimBend('B', jpB.bendRatio);
        }
        const wavesB = this.deckWaveRenderers.B;
        for (let i = 0; i < wavesB.length; i++) {
          if (this.scheduler.isSurfaceVisible(`wave_B_${i}`)) {
            wavesB[i].draw(dB, specB, s.mixAuto, fB.currentTime);
          }
        }
        const nativeCoversJogB = this.nativeJogBridge.isAvailable && this.activeDrawer === null;
        if (drawRingsThisFrame && !nativeCoversJogB) {
          const skB = this.jogSkinManager.getDeckSkinState('B');
          const mixB = s.mixAuto.active ? 0.35 : 0;
          const gallerySpecB = this.activeGallerySkinId.B ? getGallerySkinById(this.activeGallerySkinId.B) : undefined;
          rp.tier = perfTier;
          rp.isMobile = isMobile;
          rp.angleRad = jpB.angleRad;
          rp.progress01 = dB.duration > 0 ? fB.currentTime / dB.duration : 0;
          rp.remainingSec = dB.duration > 0 ? Math.max(0, dB.duration - fB.currentTime) : 0;
          rp.hasTrack = dB.hasTrack;
          rp.isPlaying = fB.isPlaying;
          rp.subEnergy01 = physOut.sub;
          rp.bassSwapImpulse01 = physOut.bassSwapImpulse;
          rp.accentR = skB.accentRgb.r * (1 - mixB) + physOut.accentR * mixB;
          rp.accentG = skB.accentRgb.g * (1 - mixB) + physOut.accentG * mixB;
          rp.accentB = skB.accentRgb.b * (1 - mixB) + physOut.accentB * mixB;
          rp.skinBitmap = skB.bitmap;
          rp.keepSkinUpright = gallerySpecB?.category === 'MINIDISC';
          rp.activeZone = jpB.zone;
          rp.isVinylTouched = jpB.isVinylTouched;
          rp.isRimTouched = jpB.isRimTouched;
          rp.rimBendRatio = jpB.bendRatio;
          rp.hotCueProgress0 = dB.duration > 0 && dB.hotCues[0] !== null ? dB.hotCues[0] / dB.duration : -1;
          rp.hotCueProgress1 = dB.duration > 0 && dB.hotCues[1] !== null ? dB.hotCues[1] / dB.duration : -1;
          rp.hotCueProgress2 = dB.duration > 0 && dB.hotCues[2] !== null ? dB.hotCues[2] / dB.duration : -1;
          rp.hotCueProgress3 = dB.duration > 0 && dB.hotCues[3] !== null ? dB.hotCues[3] / dB.duration : -1;
          rp.midEnergy01 = physOut.mid;
          rp.highEnergy01 = physOut.high;
          rp.velocityRatio = jpB.velocityRatio;
          rp.beatPhase01 = fB.beatPhase;
          rp.loopActive = dB.loopBeats > 0;
          rp.autoMixActive = s.mixAuto.active;

          const canvasesB = this.jogCanvases.B;
          for (let i = 0; i < canvasesB.length; i++) {
            const entry = canvasesB[i];
            if (entry.ctx && entry.cssSize > 0 && this.scheduler.isSurfaceVisible(`jog_B_${i}`)) {
              rp.cssSize = entry.cssSize;
              rp.dpr = entry.dpr;
              this.jogWheelRenderer.renderDeckJog(entry.ctx, rp);
            }
          }
        }
      }
      // Keep ProMotion touch-boost alive briefly while platter inertia coasts to rest
      this.proMotionBoost.setInertiaTailActive(this.jogPhysics.A.inInertia || this.jogPhysics.B.inInertia);
    }

    const activeSurface = this.isDesktop
      ? this.desktopCenterTab
      : this.mobileTab === 'MIX' && this.mixSubMode === 'FX'
        ? 'FX'
        : this.mobileTab;

    // 2. Active Surface Canvas / Meter Updates (offscreen surfaces sleep at 0% GPU load)
    if (activeSurface === 'AUTO') {
      if (this.mixAutoCanvasRenderer && this.scheduler.isSurfaceVisible('mixAuto')) {
        const specA = this.engine.getDeckSpectralData('A');
        const specB = this.engine.getDeckSpectralData('B');
        this.mixAutoCanvasRenderer.draw(
          s,
          specA,
          specB,
          this.skin,
          this.visualPhysics.state.bassSwapImpulse,
          interpPhaseDelta
        );
      }
      this.paintSpectralBalanceBars();

      // GPU-Composited Phase Alignment Pips (60/120fps audio-clock interpolated)
      if (this.hudPhasePipA && this.hudPhasePipB) {
        const bothPlay = fA.isPlaying && fB.isPlaying;
        const delta = bothPlay ? Math.max(-0.5, Math.min(0.5, interpPhaseDelta)) : 0;
        const phaseQ = bothPlay ? Math.round(delta * 96) : 9999;
        if (phaseQ !== this.lastPhaseQ) {
          this.lastPhaseQ = phaseQ;
          const pxOffset = bothPlay ? delta * 44 : 0;
          this.hudPhasePipA.style.transform = `translate3d(${(-pxOffset).toFixed(1)}px, 0, 0)`;
          this.hudPhasePipB.style.transform = `translate3d(${pxOffset.toFixed(1)}px, 0, 0)`;
          this.hudPhaseTrack?.classList.toggle('is-locked', bothPlay && Math.abs(delta) < 0.065);
        }
      }
    } else if (activeSurface === 'FX') {
      if (this.fxXyRenderer && this.scheduler.isSurfaceVisible('fxXy')) {
        this.fxXyRenderer.draw(s.fx.active, s.fx.intensity, s.fx.modY, s.fx.xyActive, this.skin, nowMs);
      }
    } else if (activeSurface === 'MIX') {
      const mVuL = this.visualBridge.masterVuLeft;
      const mVuR = this.visualBridge.masterVuRight;
      const mPkL = this.visualBridge.masterPeakHoldLeft;
      const mPkR = this.visualBridge.masterPeakHoldRight;
      this.paintMeter(this.vuMasterLSegs, mVuL, mPkL);
      this.paintMeter(this.vuMasterRSegs, mVuR, mPkR);
      this.paintMeter(this.vuMixLSegs, mVuL, mPkL);
      this.paintMeter(this.vuMixRSegs, mVuR, mPkR);
      this.paintMeter(this.vuChASegs, fA.vuLevel, fA.vuLevel);
      this.paintMeter(this.vuChBSegs, fB.vuLevel, fB.vuLevel);
      this.paintSpectralBalanceBars();
    } else if (activeSurface === 'SAMPLER') {
      const stDeck = s.decks[this.stemDeck];
      const fSt = this.stemDeck === 'A' ? fA : fB;
      let anySolo = false;
      for (let i = 0; i < STEM_DEFS.length; i++) {
        if (stDeck.stems[STEM_DEFS[i].id].solo) {
          anySolo = true;
          break;
        }
      }
      for (let i = 0; i < STEM_DEFS.length; i++) {
        const sd = STEM_DEFS[i];
        const ch = stDeck.stems[sd.id];
        const audible = !ch.muted && (!anySolo || ch.solo);
        const level =
          sd.id === 'drums'
            ? fSt.stemDrums
            : sd.id === 'bass'
              ? fSt.stemBass
              : sd.id === 'vocals'
                ? fSt.stemVocals
                : fSt.stemMusic;
        const meterEl = this.byId(`stemMeter_${sd.id}`);
        if (meterEl) {
          const pct = audible && fSt.isPlaying ? Math.min(100, Math.round(level * 130)) : 0;
          const scaleStr = SCALE_X_STRINGS[pct];
          if (meterEl.style.transform !== scaleStr) meterEl.style.transform = scaleStr;
        }
      }
    }

    // 3. Crossfader AutoMix Energy Trail (GPU-composited transform + opacity)
    if (this.xfGlows.length > 0) {
      const blending = this.visualBridge.mixAutoActive;
      const xf = this.visualBridge.crossfader;
      if (blending) {
        const xfPct = `${(xf * 100).toFixed(2)}%`;
        if (this.xfDesk && this.xfDesk.style.left !== xfPct) this.xfDesk.style.left = xfPct;
        if (this.xfMob && this.xfMob.style.left !== xfPct) this.xfMob.style.left = xfPct;
        this.lastXfSig = xfPct;
      }
      const swapBoost = this.visualPhysics.state.bassSwapImpulse * 0.35;
      const glowQ = blending
        ? Math.min(32, Math.round((0.45 + 0.55 * Math.sin(this.visualBridge.mixAutoProgress * Math.PI) + swapBoost) * 32))
        : 0;
      const glowOpacity = glowQ === 0 ? '0' : CSS_Q32_STRINGS[glowQ];
      const glowShift = blending ? `${((xf - 0.5) * 34).toFixed(1)}%` : '';
      for (let i = 0; i < this.xfGlows.length; i++) {
        const g = this.xfGlows[i];
        if (g.style.opacity !== glowOpacity) g.style.opacity = glowOpacity;
        if (blending) {
          g.style.transform = `translate3d(${glowShift}, 0, 0) scaleX(1)`;
        }
      }
    }
  }

  /**
   * Layer 2 — Physics / Spectral Layer (30–60fps adapted by PerformanceGuard):
   * Critically damped spring smoothing for Sub/Mid/High, Bass Swap chromatic pulse,
   * smooth Deck A <-> B dominant color handoff, and automatic canvas DPR step-down on tier change.
   */
  private renderPhysicsFrame(dtSec: number): void {
    const arApp = this.arAppEl;
    if (!arApp) return;

    const s = this.visualBridge.getSnapshot();
    const dA = s.decks.A;
    const dB = s.decks.B;
    const perfTier = performanceGuard.tier;

    if (perfTier !== this.lastPerfTier) {
      const hadPrevTier = this.lastPerfTier !== '';
      this.lastPerfTier = perfTier;
      this.scheduler.domDiff.setAttribute('app:perfTier', arApp, 'data-perf-tier', perfTier);
      this.jogSkinManager.syncPerformanceTier(perfTier);
      this.proMotionBoost.setTier(perfTier);
      // Dynamically adjust Canvas DPR caps whenever PerformanceGuard changes tier (2.0 / 1.5 / 1.0)
      if (hadPrevTier) {
        this.resizeAllCanvases();
      }
    }

    this.jogSkinManager.updateAutoMixWindow(s.mixAuto.fsmState);

    if (this.nativeJogBridge.isAvailable) {
      this.syncNativeJogLayout(false);
      this.nativeJogBridge.syncPlayback(
        'A',
        dA.isPlaying,
        dA.vuLevel,
        this.lastSentRimBend.A,
        dA.beatPhase
      );
      this.nativeJogBridge.syncPlayback(
        'B',
        dB.isPlaying,
        dB.vuLevel,
        this.lastSentRimBend.B,
        dB.beatPhase
      );
    }

    const mixPhase = !s.mixAuto.active
      ? 'idle'
      : s.mixAuto.fsmState === 'BASS_SWAP'
        ? 'swap'
        : 'blending';
    if (mixPhase !== this.lastMixPhase) {
      this.lastMixPhase = mixPhase;
      this.scheduler.domDiff.setAttribute('app:mixPhase', arApp, 'data-mix-phase', mixPhase);
    }

    const isBassSwap = s.mixAuto.fsmState === 'BASS_SWAP';
    if (isBassSwap && !this.lastBassSwapHapticState) {
      // HapticsService strictly suppresses 'rigid' when document.hidden === true
      this.haptics.impact('rigid');
    }
    this.lastBassSwapHapticState = isBassSwap;

    // Eco tier disables decorative glows completely — 0 CSS variable writes per frame
    if (perfTier === 'eco') return;

    const sc = s.spectralCompare;
    const pin = this.physicsInputScratch;
    pin.lowA = sc.lowA;
    pin.lowB = sc.lowB;
    pin.midA = sc.midA;
    pin.midB = sc.midB;
    pin.highA = sc.highA;
    pin.highB = sc.highB;
    pin.crossfader = s.crossfader;
    pin.anyActive = dA.isPlaying || dB.isPlaying || dA.vuLevel > 0.015 || dB.vuLevel > 0.015;
    pin.mixAutoActive = s.mixAuto.active;
    pin.mixAutoProgress = s.mixAuto.progress;
    pin.isBassSwapPhase = mixPhase === 'swap';
    pin.bassSwapDone = this.visualBridge.bassSwapDone;
    pin.targetDeckIsB = s.mixAuto.targetDeck === 'B';
    pin.tierGain = perfTier === 'balanced' ? 0.65 : 1.0;

    // Step 19 Fast Render Diet: keep physics state stepped for JogWheel LED & crossfader,
    // with ZERO per-frame ambient CSS variable writes (ambient layers completely removed).
    this.visualPhysics.step(pin as VisualPhysicsInput, dtSec);
  }

  /**
   * Layer 3 — DOM Telemetry Layer (<= 10–15 Hz with strict diff checking):
   * Textual BPM, bar countdowns, timers, badges, and MIDI hardware LEDs.
   */
  private renderDomTelemetryFrame(): void {
    this.syncAllUi();

    if (this.midiState.connected) {
      const s = this.engineState;
      const dA = s.decks.A;
      const dB = s.decks.B;
      const pA = this.midiLedPayload.A;
      pA.isPlaying = dA.isPlaying;
      pA.isSync = dA.isSync;
      pA.loopBeats = dA.loopBeats;
      pA.hasTrack = dA.hasTrack;
      pA.hotCues = dA.hotCues;
      const pB = this.midiLedPayload.B;
      pB.isPlaying = dB.isPlaying;
      pB.isSync = dB.isSync;
      pB.loopBeats = dB.loopBeats;
      pB.hasTrack = dB.hasTrack;
      pB.hotCues = dB.hotCues;
      this.midi.syncHardwareLeds(this.midiLedPayload);
    }

    // Step 16: Change-only native AVAudioSession + Lock-Screen MediaSession sync (0 IPC on progress ticks)
    const dA = this.engineState.decks.A;
    const dB = this.engineState.decks.B;
    const anyPlaying = dA.isPlaying || dB.isPlaying;
    const inBg = typeof document !== 'undefined' ? document.hidden : false;
    this.nativeBridge.audioSession.syncSessionState({ playing: anyPlaying, inBackground: inBg });
    const focusDeck =
      dB.isPlaying && !dA.isPlaying
        ? dB
        : dA.isPlaying && !dB.isPlaying
          ? dA
          : this.engineState.crossfader >= 0.55 && dB.hasTrack
            ? dB
            : dA.hasTrack
              ? dA
              : dB.hasTrack
                ? dB
                : null;
    this.nativeBridge.mediaSession.syncState(
      focusDeck
        ? {
            trackId: focusDeck.id + ':' + focusDeck.title + ':' + focusDeck.duration.toFixed(1),
            title: focusDeck.title,
            artist: focusDeck.artist,
            album: 'ARTSS DJ CREATOR',
          }
        : null,
      anyPlaying
    );

    // Step 17 & 19: Change-only debounced atomic session persistence (0 writes when unchanged)
    this.syncSessionSnapshotNow();
  }

  private syncSessionSnapshotNow(): void {
    const dA = this.engineState.decks.A;
    const dB = this.engineState.decks.B;
    const focusDeck =
      dB.isPlaying && !dA.isPlaying
        ? dB
        : dA.isPlaying && !dB.isPlaying
          ? dA
          : this.engineState.crossfader >= 0.55 && dB.hasTrack
            ? dB
            : dA.hasTrack
              ? dA
              : dB.hasTrack
                ? dB
                : null;
    const skA = this.jogSkinManager.getDeckSkinState('A');
    const skB = this.jogSkinManager.getDeckSkinState('B');
    const activeDeckId: DeckId = focusDeck?.id === 'B' ? 'B' : 'A';
    this.nativeBridge.session.scheduleSave({
      locale: this.locale,
      automixMode: this.engineState.mixAuto.selectedMode,
      jogFeel: this.engineState.jogFeel,
      keyLockMode: this.engineState.keyLockMode,
      hapticsEnabled: this.engineState.hapticsEnabled,
      deckSkins: {
        A: { sourceType: skA.sourceType, presetId: skA.presetId },
        B: { sourceType: skB.sourceType, presetId: skB.presetId },
      },
      crateFolderActive: this.nativeBridge.crate.isLinked,
      queueTrackIds: this.engineState.autoSet.items.map((it) => it.id),
      activeDeck: activeDeckId,
      activeTrackId: focusDeck ? focusDeck.title : null,
      activeTrackPosSec: focusDeck
        ? focusDeck.isPlaying
          ? Math.floor(focusDeck.currentTime / 15) * 15
          : focusDeck.currentTime
        : 0,
    });
  }

  private async hydrateNativeSessionAndCrate(): Promise<void> {
    const snap = await this.nativeBridge.session.hydrate();
    if (snap) {
      if (snap.locale !== this.locale) {
        this.locale = snap.locale;
        this.applyLocaleToDom();
      }
      this.engine.setAutoMixMode(snap.automixMode);
      this.engine.setJogFeelPreset(snap.jogFeel);
      this.engine.setKeyLockMode(snap.keyLockMode);
      this.haptics.setEnabled(snap.hapticsEnabled);
      this.engine.setHapticsEnabled(snap.hapticsEnabled);
      for (const deckId of ['A', 'B'] as const) {
        const ref = snap.deckSkins[deckId];
        if (ref.sourceType === 'minimal_ring') {
          this.jogSkinManager.setMinimalRing(deckId);
        } else if (ref.sourceType === 'preset') {
          void this.jogSkinManager.setPreset(deckId, ref.presetId);
        }
      }
    }
    if (this.nativeBridge.isNativeIos) {
      await this.nativeBridge.crate.restoreCrateFolder();
    }
  }

  private setBandBarScale(key: string, els: HTMLElement[], v: number): void {
    const q = Math.round(Math.max(0.04, Math.min(1, v)) * 100);
    if (this.lastBandSigs[key] === q) return;
    this.lastBandSigs[key] = q;
    const tf = SCALE_X_STRINGS[q];
    for (let i = 0; i < els.length; i++) {
      els[i].style.transform = tf;
    }
  }

  private paintSpectralBalanceBars(): void {
    const sc = this.engineState.spectralCompare;
    this.setBandBarScale('lowA', this.bandBars.lowA, sc.lowA);
    this.setBandBarScale('lowB', this.bandBars.lowB, sc.lowB);
    this.setBandBarScale('midA', this.bandBars.midA, sc.midA);
    this.setBandBarScale('midB', this.bandBars.midB, sc.midB);
    this.setBandBarScale('highA', this.bandBars.highA, sc.highA);
    this.setBandBarScale('highB', this.bandBars.highB, sc.highB);
    this.setBandBarScale('fullA', this.bandBars.fullA, sc.fullA);
    this.setBandBarScale('fullB', this.bandBars.fullB, sc.fullB);
  }

  private paintMeter(segs: HTMLElement[], level: number, peakHold: number): void {
    const n = segs.length;
    if (n === 0) return;
    const lit = Math.round(Math.max(0, Math.min(1, level * 1.15)) * n);
    const holdIdx = peakHold > 0.04 ? Math.min(n - 1, Math.floor(peakHold * n)) : -1;
    const sig = ((lit & 0xff) << 8) | ((holdIdx + 1) & 0xff);
    if (this.vuPaintCache.get(segs) === sig) return;
    this.vuPaintCache.set(segs, sig);
    for (let i = 0; i < n; i++) {
      segs[i].classList.toggle('is-lit', i < lit || i === holdIdx);
    }
  }

  private bindCarouselScroll(): void {
    const track = document.getElementById('scCarouselTrack');
    if (!track) return;
    const modes: PadCarouselMode[] = ['LOOPS', 'CUES', 'FX'];
    track.addEventListener(
      'scroll',
      () => {
        if (this.carouselScrollTimer !== null) window.clearTimeout(this.carouselScrollTimer);
        this.carouselScrollTimer = window.setTimeout(() => {
          this.carouselScrollTimer = null;
          const w = track.clientWidth || 1;
          const idx = Math.max(0, Math.min(2, Math.round(track.scrollLeft / w)));
          const nextMode = modes[idx];
          if (nextMode !== this.carouselMode) {
            this.carouselMode = nextMode;
            this.syncPerformancePadsDom();
          }
        }, 55);
      },
      { passive: true, signal: this.renderAbort.signal }
    );
  }

  private scrollCarouselToMode(mode: PadCarouselMode, smooth: boolean): void {
    const track = document.getElementById('scCarouselTrack');
    if (!track) return;
    const idx = mode === 'LOOPS' ? 0 : mode === 'CUES' ? 1 : 2;
    this.scheduler.schedulePostFrame(() => {
      const targetLeft = idx * track.clientWidth;
      track.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
    });
  }

  private syncLayoutMode(): void {
    const app = this.root.querySelector('.sc-app');
    if (app) {
      app.setAttribute('data-mob-tab', this.mobileTab);
      app.setAttribute('data-center-tab', this.desktopCenterTab);
      app.setAttribute('data-mix-mode', this.mixSubMode);
      app.setAttribute('data-deck-view', this.deckView);
      app.setAttribute('data-carousel-open', this.carouselOpen ? '1' : '0');
    }

    this.root.querySelectorAll<HTMLElement>('[data-action="mob-tab"]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.tab === this.mobileTab);
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="center-tab"]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.tab === this.desktopCenterTab);
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="mix-mode"]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.mode === this.mixSubMode);
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="deck-view"]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.view === this.deckView);
    });

    this.scheduler.schedulePostFrame(() => this.resizeAllCanvases());
  }

  private syncAllUi(): void {
    const s = this.engineState;
    const dA = s.decks.A;
    const dB = s.decks.B;

    const leadBpm = dA.isPlaying && dA.bpm > 0
      ? dA.bpm
      : dB.isPlaying && dB.bpm > 0
        ? dB.bpm
        : dA.hasTrack
          ? dA.bpm
          : dB.hasTrack
            ? dB.bpm
            : 0;
    const leadBpmStr = leadBpm > 0 ? leadBpm.toFixed(1) : '--.-';
    this.setText('scMasterBpm', leadBpmStr);
    this.setText('scDeskMasterBpm', leadBpmStr);
    this.byId('btnRec')?.classList.toggle('is-recording', s.recorder.isRecording);
    this.setText('recLabel', s.recorder.isRecording ? fmtTime(s.recorder.durationSec) : this.tr('rec'));
    this.syncSmartHooksDom();
    const drawerTimer = this.byId('scRecTimer');
    if (drawerTimer) {
      drawerTimer.textContent = fmtTime(s.recorder.durationSec);
    }
    const drawerSize = this.byId('scRecSize');
    if (drawerSize) {
      const displayBytes =
        s.recorder.bytesWritten > 0 ? s.recorder.bytesWritten : s.recorder.recoveredBytes;
      drawerSize.textContent = `${(displayBytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    this.byId('masterClipLed')?.classList.toggle('is-clip', s.masterClip);
    if (this.masterCompLed) {
      const gr = s.masterCompGrDb;
      this.masterCompLed.classList.toggle('is-active', gr < -0.25);
      this.masterCompLed.classList.toggle('is-heavy', gr < -2.6);
    }

    this.setText('mobTitleA', dA.title);
    this.setText(
      'mobSubA',
      dA.hasTrack
        ? `${dA.bpm.toFixed(1)} · ${dA.camelotKey} · -${fmtTime(Math.max(0, dA.duration - dA.currentTime))}${dA.isSync ? ' · SYNC' : ''}`
        : this.tr('loadTrackA')
    );
    this.setText('mobTitleB', dB.title);
    this.setText(
      'mobSubB',
      dB.hasTrack
        ? `${dB.isSync ? 'SYNC · ' : ''}-${fmtTime(Math.max(0, dB.duration - dB.currentTime))} · ${dB.camelotKey} · ${dB.bpm.toFixed(1)}`
        : this.tr('loadTrackB')
    );

    for (const id of ['A', 'B'] as DeckId[]) {
      const d = s.decks[id];
      this.setText(`deskTitle${id}`, d.title);
      this.setText(`deskArtist${id}`, d.artist);
      this.setText(`deskBpm${id}`, d.hasTrack ? d.bpm.toFixed(1) : '--.-');
      this.byId(`deskBpm${id}`)?.classList.toggle('is-sync', d.isSync);
      this.setText(
        `deskMeta${id}`,
        d.hasTrack ? `${d.camelotKey} · -${fmtTime(Math.max(0, d.duration - d.currentTime))}` : this.tr('dropOrLoad')
      );
      const pitchStr = `${d.pitchOffsetPercent >= 0 ? '+' : ''}${d.pitchOffsetPercent.toFixed(1)}%`;
      const pVals = this.pitchVals[id];
      for (let i = 0; i < pVals.length; i++) {
        if (pVals[i].textContent !== pitchStr) pVals[i].textContent = pitchStr;
      }

      const deskPlay = this.byId(`deskPlay${id}`);
      if (deskPlay) {
        deskPlay.classList.toggle('is-active', d.isPlaying);
        const lbl = d.isPlaying ? 'PAUSE' : 'PLAY';
        if (deskPlay.textContent !== lbl) deskPlay.textContent = lbl;
      }
      const mobPlay = this.byId(`mobPlay${id}`);
      if (mobPlay) {
        mobPlay.classList.toggle('is-active', d.isPlaying);
        const lbl = d.isPlaying ? '❚❚' : '▶';
        if (mobPlay.textContent !== lbl) mobPlay.textContent = lbl;
      }

      const cueLit = d.hasTrack && !d.isPlaying;
      this.byId(`deskCue${id}`)?.classList.toggle('is-active', cueLit);
      this.byId(`mobCue${id}`)?.classList.toggle('is-active', cueLit);

      this.byId(`deskSync${id}`)?.classList.toggle('is-active', d.isSync);

      const loopActive = d.loopBeats > 0;
      const deskLoop = this.byId(`deskLoop${id}`);
      if (deskLoop) {
        deskLoop.classList.toggle('is-active', loopActive);
        const lbl = loopActive ? `${d.loopBeats}${this.tr('hudPhraseUnit')}` : 'LOOP';
        if (deskLoop.textContent !== lbl) deskLoop.textContent = lbl;
      }

      const hubBpmStr = d.hasTrack ? d.bpm.toFixed(1) : this.tr('loadShort');
      this.setText(`deskJogBpm${id}`, hubBpmStr);
      this.setText(`mobJogBpm${id}`, hubBpmStr);
      const shells = this.jogShells[id];
      for (let i = 0; i < shells.length; i++) {
        shells[i].classList.toggle('is-empty', !d.hasTrack);
        shells[i].querySelector('.sc-jog-hub')?.classList.toggle('is-playing', d.isPlaying);
      }

      const macroChip =
        d.transitionMacro === 'echo_out'
          ? 'ECHO'
          : d.transitionMacro === 'filter_sweep'
            ? 'HPF'
            : d.transitionMacro === 'vinyl_brake'
              ? 'BRAKE'
              : '';
      const hubChipText = loopActive ? `${d.loopBeats}${this.tr('hudPhraseUnit')}` : macroChip;
      const hubChipOn = Boolean(hubChipText);
      const deskJogLoop = this.byId(`deskJogLoop${id}`);
      const mobJogLoop = this.byId(`mobJogLoop${id}`);
      if (deskJogLoop) {
        if (deskJogLoop.textContent !== hubChipText) deskJogLoop.textContent = hubChipText;
        deskJogLoop.classList.toggle('is-visible', hubChipOn);
      }
      if (mobJogLoop) {
        if (mobJogLoop.textContent !== hubChipText) mobJogLoop.textContent = hubChipText;
        mobJogLoop.classList.toggle('is-visible', hubChipOn);
      }

      // Vertical Pitch Fader (exact ±12% hardware range matching engine clamp)
      const pitchNorm = Math.max(0, Math.min(1, (d.pitchOffsetPercent / 12 + 1) * 0.5));
      const pTop = `${(pitchNorm * 100).toFixed(1)}%`;
      if (this.lastPitchSigs[id] !== pTop) {
        this.lastPitchSigs[id] = pTop;
        const pFillTop = `${Math.min(50, pitchNorm * 100).toFixed(1)}%`;
        const pFillHeight = `${Math.abs(pitchNorm * 100 - 50).toFixed(1)}%`;
        const pThumbs = this.pitchThumbs[id];
        for (let i = 0; i < pThumbs.length; i++) {
          pThumbs[i].style.top = pTop;
        }
        const pFills = this.pitchFills[id];
        for (let i = 0; i < pFills.length; i++) {
          pFills[i].style.top = pFillTop;
          pFills[i].style.height = pFillHeight;
        }
      }

      // Vertical Channel Volume Fader (exact 0..100% matching engine clamp)
      const volNorm = Math.max(0, Math.min(1, d.volume));
      const volSig = volNorm.toFixed(3);
      if (this.lastVolSigs[id] !== volSig) {
        this.lastVolSigs[id] = volSig;
        const vThumb = this.byId(`vfThumbVol${id}`);
        const vFill = this.byId(`vfFillVol${id}`);
        const topPct = `${((1 - volNorm) * 100).toFixed(1)}%`;
        if (vThumb) vThumb.style.top = topPct;
        if (vFill) {
          vFill.style.top = topPct;
          vFill.style.height = `${(volNorm * 100).toFixed(1)}%`;
        }
      }

      this.syncKnob(id, 'filter', d.filter);
      this.syncKnob(id, 'eqHigh', (d.eqHigh + 12) / 24);
      this.syncKnob(id, 'eqMid', (d.eqMid + 12) / 24);
      this.syncKnob(id, 'eqLow', (d.eqLow + 12) / 24);

      this.byId(`kKill_${id}_high`)?.classList.toggle('is-killed', d.killHigh);
      this.byId(`kKill_${id}_mid`)?.classList.toggle('is-killed', d.killMid);
      this.byId(`kKill_${id}_low`)?.classList.toggle('is-killed', d.killLow);
    }

    if (!s.mixAuto.active) {
      const xfPct = `${(s.crossfader * 100).toFixed(2)}%`;
      if (this.lastXfSig !== xfPct) {
        this.lastXfSig = xfPct;
        if (this.xfDesk) this.xfDesk.style.left = xfPct;
        if (this.xfMob) this.xfMob.style.left = xfPct;
      }
    }

    const ma = s.mixAuto;
    const as = s.autoSet;
    const unitB = this.tr('hudPhraseUnit');
    const pillTxt = as.active
      ? `${this.tr('autoSetLive')} ${as.currentIndex}/${as.totalCount}`
      : ma.active
        ? this.tr('blendingShort')
        : this.tr('tabAuto');
    const mobMixBtn = this.byId('mobMixAutoBtn');
    if (mobMixBtn) {
      mobMixBtn.classList.toggle('is-active', ma.active || as.active);
      if (mobMixBtn.textContent !== pillTxt) mobMixBtn.textContent = pillTxt;
    }
    const deskMixBtn = this.byId('deskMixAutoBtn');
    if (deskMixBtn) {
      deskMixBtn.classList.toggle('is-active', ma.active || as.active);
      const deskTxt = as.active
        ? `${this.tr('autoSetLive')} ${as.currentIndex}/${as.totalCount} · ${this.tr('autoSetNext')}`
        : ma.active
          ? `${this.tr('blending')} ${ma.sourceDeck} → ${ma.targetDeck}`
          : this.tr('tabAuto');
      if (deskMixBtn.textContent !== deskTxt) deskMixBtn.textContent = deskTxt;
    }

    const startBtn = this.byId('btnAutoStart');
    if (startBtn) {
      startBtn.classList.toggle('is-active', ma.active || as.active);
      const lbl = ma.active
        ? this.tr('stopMixAuto')
        : as.active
          ? this.tr('mixNextNow')
          : this.tr('startMixAuto');
      if (startBtn.textContent !== lbl) startBtn.textContent = lbl;
    }
    const takeoverBtn = this.byId('btnAutoTakeover');
    if (takeoverBtn) {
      const lbl = as.active ? this.tr('stopSet') : this.tr('takeover');
      if (takeoverBtn.textContent !== lbl) takeoverBtn.textContent = lbl;
    }

    this.byId('autoSetBar')?.classList.toggle('is-live', as.active);
    const orderBtn = this.byId('autoSetOrderBtn');
    if (orderBtn) {
      const lbl = as.orderMode === 'SMART' ? this.tr('autoSetSmart') : this.tr('autoSetOrder');
      if (orderBtn.textContent !== lbl) orderBtn.textContent = lbl;
      orderBtn.classList.toggle('is-smart', as.orderMode === 'SMART');
    }
    this.setText(
      'autoSetBadge',
      as.active ? `${this.tr('autoSetLive')} ${as.currentIndex}/${as.totalCount}` : this.tr('autoSetBadge')
    );
    const nextMeta = [
      as.nextCamelotKey && as.nextCamelotKey !== '--' ? as.nextCamelotKey : '',
      as.nextCompatibilityTag ?? '',
      as.countdownSec > 1 && !ma.active ? fmtTime(as.countdownSec) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const cachedCount = this.crateState.items.filter((i) => i.kind === 'track').length;
    this.setText(
      'autoSetNext',
      as.active
        ? as.nextTitle
          ? `${this.tr('autoSetNextPrefix')} ${as.nextTitle}${nextMeta ? ` · ${nextMeta}` : ''}`
          : this.tr('autoSetPlaying')
        : cachedCount > 0
          ? `${cachedCount} · ${this.tr('autoSetCachedPrompt')}`
          : this.tr('autoSetPlaceholder')
    );

    // Stage 4: Sync 4-button tactile AutoMix mode selector + AUTO-picked profile highlight
    for (let i = 0; i < this.autoModeBtns.length; i++) {
      const btn = this.autoModeBtns[i];
      const mode = btn.dataset.mode as AutoMixMode | undefined;
      if (!mode) continue;
      const isSelected = mode === ma.selectedMode;
      const isAutoPicked = ma.selectedMode === 'AUTO' && mode !== 'AUTO' && mode === ma.style;
      btn.classList.toggle('is-active', isSelected);
      btn.classList.toggle('is-auto-picked', isAutoPicked);
    }

    // Stage 4: Soft Takeover active indicator
    const softCount = ma.softTakeoverLanes.length;
    const softEl = this.byId('hudSoftTakeover');
    if (softEl) {
      softEl.classList.toggle('is-active', softCount > 0);
      if (softCount > 0) {
        const firstLane = ma.softTakeoverLanes[0];
        const shortLane =
          firstLane === 'crossfader'
            ? 'XF'
            : firstLane.includes('Low')
              ? 'LOW'
              : firstLane.includes('Mid')
                ? 'MID'
                : firstLane.includes('High')
                  ? 'HIGH'
                  : firstLane.includes('Filter')
                    ? 'FLT'
                    : 'MAN';
        this.setText(
          'hudSoftTakeoverText',
          softCount === 1
            ? `${this.tr('softTakeover')} · ${shortLane}`
            : `${this.tr('softTakeover')} · ${softCount}`
        );
      } else {
        this.setText('hudSoftTakeoverText', this.tr('softTakeover'));
      }
    }

    const softTag =
      softCount > 0 ? ` · ${this.tr('softTakeover')}(${softCount})` : '';
    const refBpm = s.decks[ma.sourceDeck].bpm > 50 ? s.decks[ma.sourceDeck].bpm : 126;
    const barSec = (60 / refBpm) * 4;
    const mixInBarsLeft = as.countdownSec > 0 ? Math.max(1, Math.ceil(as.countdownSec / barSec)) : 0;
    const locFsm = this.localizedFsmState(ma.fsmState);
    const locProfile = this.localizedAutoModeFull(ma.style);

    this.setText(
      'autoCountdown',
      ma.active
        ? `${locFsm} ${ma.sourceDeck}→${ma.targetDeck} · ${Math.max(1, Math.ceil(ma.barsRemaining))}${unitB}${softTag}`
        : as.active && mixInBarsLeft > 0
          ? `${this.tr('hudMixInIn')} ${mixInBarsLeft}${unitB} · ${fmtTime(as.countdownSec)}`
          : `${locFsm} · ${ma.transitionBars}${unitB}`
    );
    this.setText(
      'autoProfileChipLabel',
      `${locProfile}${ma.profileAutoSelected ? ` · ${this.tr('modeAutoLabel')}` : ''} · ${ma.transitionBars}${unitB}`
    );
    this.setText(
      'autoMetaLine',
      `${ma.keyMatchDetail} · ${ma.selectionReason}`
    );

    // Stage 4: Refresh hidden Diagnostics card ONLY when Setup drawer + details are open
    if (this.activeDrawer === 'setup' && this.diagnosticsOpen) {
      const now = performance.now();
      if (now - this.lastDiagUpdateMs >= 400) {
        this.lastDiagUpdateMs = now;
        this.refreshDiagnosticsCardDom();
      }
    }

    // Stage 4 Automix Telemetry HUD Updates
    const hudEl = this.byId('scAutomixHud');
    if (hudEl) {
      hudEl.classList.toggle('is-blending', ma.active);
      hudEl.classList.toggle('is-swap', ma.fsmState === 'BASS_SWAP');
    }

    const elapsedBars = ma.progress * ma.transitionBars;
    const barsToSwap = Math.max(0, Math.ceil(ma.bassSwapBar - elapsedBars));
    const swapBarDisplay = ma.bassSwapBar + 1;
    const swapValEl = this.byId('hudSwapVal');
    let swapLabel = ma.style === 'TENSION_EXIT' ? this.tr('hudDropBar1') : this.tr('bassSwap');
    let swapText = `${this.tr('ready')} · ${this.tr('hudBarPrefix')} ${swapBarDisplay}`;
    let swapCls: '' | 'is-swap' | 'is-active' | 'is-lock' = '';
    if (ma.active) {
      if (ma.fsmState === 'BASS_SWAP') {
        swapLabel = ma.style === 'TENSION_EXIT' ? this.tr('hudDropBar1') : this.tr('bassSwap');
        swapText = `${this.tr('hudSwapNow')} → ${ma.targetDeck}`;
        swapCls = 'is-swap';
      } else if (barsToSwap > 0) {
        swapLabel = ma.style === 'TENSION_EXIT' ? this.tr('hudToDrop') : this.tr('hudToSwap');
        swapText = `${this.tr('hudSwapIn')} ${barsToSwap}${unitB} · ${this.tr('hudBarPrefix')} ${swapBarDisplay}`;
        swapCls = 'is-active';
      } else {
        swapLabel = this.tr('hudSubBass');
        swapText = `${this.tr('hudLockedOn')} ${ma.targetDeck}`;
        swapCls = 'is-lock';
      }
    } else if (as.active && mixInBarsLeft > 0) {
      swapLabel = this.tr('hudToMixIn');
      swapText = `${mixInBarsLeft}${unitB} · ${this.tr('hudBarPrefix')} ${swapBarDisplay}`;
      swapCls = 'is-active';
    }
    this.setText('hudSwapLabel', swapLabel);
    if (swapValEl) {
      if (swapValEl.textContent !== swapText) swapValEl.textContent = swapText;
      swapValEl.classList.toggle('is-swap', swapCls === 'is-swap');
      swapValEl.classList.toggle('is-active', swapCls === 'is-active');
      swapValEl.classList.toggle('is-lock', swapCls === 'is-lock');
    }

    const bothPlaying = s.decks.A.isPlaying && s.decks.B.isPlaying;
    const phaseAbs = Math.abs(s.syncPhaseDelta);
    const phaseLocked = bothPlaying && phaseAbs < 0.065;
    const phaseTxtEl = this.byId('hudPhaseText');
    if (phaseTxtEl) {
      const pTxt = !bothPlaying
        ? this.tr('phaseIdle')
        : phaseLocked
          ? this.tr('phaseLockedShort')
          : `${s.syncPhaseDelta > 0 ? '+' : ''}${Math.round(s.syncPhaseDelta * 100)}%`;
      if (phaseTxtEl.textContent !== pTxt) phaseTxtEl.textContent = pTxt;
      phaseTxtEl.classList.toggle('is-locked', phaseLocked);
    }

    const camEl = this.byId('hudCamelotVal');
    if (camEl) {
      const kA = s.decks.A.camelotKey && s.decks.A.camelotKey !== '--' ? s.decks.A.camelotKey : '--';
      const kB = s.decks.B.camelotKey && s.decks.B.camelotKey !== '--' ? s.decks.B.camelotKey : '--';
      const camText =
        kA !== '--' && kB !== '--' ? `${kA} → ${kB} · ${ma.keyMatchLabel}` : ma.keyMatchLabel;
      if (camEl.textContent !== camText) camEl.textContent = camText;
      const isMatch =
        ma.keyMatchLabel.includes('LOCK') ||
        ma.keyMatchLabel.includes('EXACT') ||
        ma.keyMatchLabel.includes('MATCH') ||
        ma.keyMatchLabel.includes('MOOD');
      const isLift = ma.keyMatchLabel.includes('LIFT') || ma.keyMatchLabel.includes('BOOST');
      const isClash = ma.keyMatchLabel.includes('CLASH') || ma.keyMatchLabel.includes('BRIDGE');
      camEl.classList.toggle('is-match', isMatch);
      camEl.classList.toggle('is-lift', !isMatch && isLift);
      camEl.classList.toggle('is-clash', !isMatch && !isLift && isClash);
    }

    // Engine V3 Auto-Section Intelligence Telemetry Strip (diff-checked, <= 15Hz)
    const bridgeTxt = ma.sectionBridgeLabel || 'OUTRO → DROP';
    const stratTxt = ma.strategyLabel || 'DROP LOCK';
    const qIdx = ma.transitionQualityIndex ?? 0;
    const phaseMs = ma.phaseErrorMs ?? 0;
    const qTxt =
      ma.active && Math.abs(phaseMs) > 0.05
        ? `${phaseMs > 0 ? '+' : ''}${phaseMs.toFixed(1)}ms · Q${qIdx || 90}`
        : qIdx > 0
          ? `V3 · Q${qIdx}`
          : 'V3 · READY';
    this.setText('hudV3Bridge', bridgeTxt);
    this.setText('hudV3Strategy', stratTxt);
    this.setText('hudV3Quality', qTxt);
    this.byId('hudV3Quality')?.classList.toggle('is-high', qIdx >= 80);

    // Compact Global AutoMix Strip (visible across desktop tabs when AutoMix or AutoSet is active)
    const gStrip = this.byId('scGlobalAutoStrip');
    if (gStrip) {
      const showStrip = ma.active || as.active;
      gStrip.classList.toggle('is-visible', showStrip);
      if (showStrip) {
        const gMain = ma.active
          ? `${locFsm} ${ma.sourceDeck}→${ma.targetDeck} · ${Math.max(1, Math.ceil(ma.barsRemaining))}${unitB} · ${locProfile}`
          : `${this.tr('autoSetBadge')} ${as.currentIndex}/${as.totalCount} · ${this.tr('fsmMixIn')} ${mixInBarsLeft}${unitB}`;
        const gSub = ma.active
          ? barsToSwap > 0
            ? `${this.tr('bassSwap')} ${barsToSwap}${unitB}`
            : phaseLocked
              ? this.tr('phaseLock')
              : ma.keyMatchLabel
          : ma.keyMatchLabel;
        this.setText('scGlobalAutoMain', gMain);
        this.setText('scGlobalAutoSub', gSub);
      }
    }

    this.syncStemsDom();
    this.syncFxDom();
    this.syncPerformancePadsDom();
  }

  private syncPerformancePadsDom(): void {
    const s = this.engineState;
    const cDeck = this.carouselDeck;
    const cState = s.decks[cDeck];

    // Mobile carousel header, launcher tabs, and dots (cached refs, zero DOM queries)
    for (let i = 0; i < this.carouselOpenBtns.length; i++) {
      const b = this.carouselOpenBtns[i];
      b.classList.toggle('is-active', this.carouselOpen && b.dataset.mode === this.carouselMode);
    }
    for (let i = 0; i < this.carouselDots.length; i++) {
      const d = this.carouselDots[i];
      d.classList.toggle('is-active', d.dataset.cdot === this.carouselMode);
    }
    for (let i = 0; i < this.carouselDeckBtns.length; i++) {
      const b = this.carouselDeckBtns[i];
      b.classList.toggle('is-active', b.dataset.deck === cDeck);
    }

    // Mobile launcher status dots
    this.byId('mobLoopDot')?.classList.toggle('is-on', s.decks.A.loopBeats > 0 || s.decks.B.loopBeats > 0);
    this.byId('mobCueDot')?.classList.toggle(
      'is-on',
      s.decks.A.hotCues.some((v) => v !== null) || s.decks.B.hotCues.some((v) => v !== null)
    );
    this.byId('mobFxDot')?.classList.toggle(
      'is-on',
      s.decks.A.transitionMacro !== null ||
        s.decks.B.transitionMacro !== null ||
        s.fx.active !== null
    );

    // Mobile carousel loop pads + slip + instant transition macros
    this.byId('mobSlipBtn')?.classList.toggle('is-active', cState.slipMode);
    for (let i = 0; i < this.mobLoopPads.length; i++) {
      const { el, beats } = this.mobLoopPads[i];
      el.classList.toggle('is-a', cDeck === 'A');
      el.classList.toggle('is-b', cDeck === 'B');
      el.classList.toggle('is-active', cState.loopBeats === beats);
    }
    for (let i = 0; i < this.mobMacroPads.length; i++) {
      const { el, macro } = this.mobMacroPads[i];
      el.classList.toggle('is-a', cDeck === 'A');
      el.classList.toggle('is-b', cDeck === 'B');
      el.classList.toggle('is-active', cState.transitionMacro === macro);
    }

    // Mobile carousel hot cue pads
    for (let i = 0; i < 4; i++) {
      const val = cState.hotCues[i];
      const saved = val !== null;
      this.mobHotCuePads[i]?.classList.toggle('is-saved', saved);
      const timeEl = this.mobHotCueTimes[i];
      if (timeEl) {
        const txt = saved ? fmtTime(val) : '+ SET';
        if (timeEl.textContent !== txt) timeEl.textContent = txt;
      }
      this.mobHotCueClears[i]?.classList.toggle('is-visible', saved);
    }

    // Desktop per-deck collapsible pad strips
    for (const id of ['A', 'B'] as DeckId[]) {
      const d = s.decks[id];
      const openMode = this.deskPadOpen[id];
      const shell = this.deskPadShells[id];
      if (shell && shell.dataset.openMode !== (openMode ?? '')) {
        shell.dataset.openMode = openMode ?? '';
      }
      const toggles = this.deskPadToggleBtns[id];
      for (let i = 0; i < toggles.length; i++) {
        toggles[i].classList.toggle('is-active', toggles[i].dataset.mode === openMode);
      }
      this.deskLoopIndicators[id]?.classList.toggle('is-on', d.loopBeats > 0);
      this.deskCueIndicators[id]?.classList.toggle('is-on', d.hotCues.some((v) => v !== null));
      this.deskMacroIndicators[id]?.classList.toggle('is-on', d.transitionMacro !== null);
      this.deskSlipBtns[id]?.classList.toggle('is-active', d.slipMode);

      const dLoopPads = this.deskLoopPads[id];
      for (let i = 0; i < dLoopPads.length; i++) {
        dLoopPads[i].el.classList.toggle('is-active', d.loopBeats === dLoopPads[i].beats);
      }

      const dMacroPads = this.deskMacroPads[id];
      for (let i = 0; i < dMacroPads.length; i++) {
        dMacroPads[i].el.classList.toggle('is-active', d.transitionMacro === dMacroPads[i].macro);
      }

      for (let i = 0; i < 4; i++) {
        const val = d.hotCues[i];
        const saved = val !== null;
        this.deskHotCuePads[id][i]?.classList.toggle('is-saved', saved);
        const timeEl = this.deskHotCueTimes[id][i];
        if (timeEl) {
          const txt = saved ? fmtTime(val) : '+ SET';
          if (timeEl.textContent !== txt) timeEl.textContent = txt;
        }
        this.deskHotCueClears[id][i]?.classList.toggle('is-visible', saved);
      }
    }
  }

  private syncKnob(deckId: DeckId, param: string, norm01: number): void {
    const c = Math.max(0, Math.min(1, norm01));
    const sig = c.toFixed(3);
    const key = `${deckId}:${param}`;
    if (this.lastKnobSigs.get(key) === sig) return;
    this.lastKnobSigs.set(key, sig);

    const deg = -135 + c * 270;
    const cap = this.byId(`kCap_${deckId}_${param}`);
    if (cap) cap.style.transform = `rotate(${deg.toFixed(1)}deg)`;

    const arc = this.byId(`kArc_${deckId}_${param}`);
    if (arc) {
      const total = 118;
      arc.setAttribute('stroke-dasharray', `${(c * total).toFixed(1)} ${total}`);
    }
  }

  private syncStemsDom(): void {
    const st = this.engineState.decks[this.stemDeck].stems;
    for (let i = 0; i < this.stemDeckBtns.length; i++) {
      const b = this.stemDeckBtns[i];
      b.classList.toggle('is-active', b.dataset.deck === this.stemDeck);
    }
    for (const def of STEM_DEFS) {
      const ch = st[def.id];
      const pct = Math.max(0, Math.min(100, (ch.gain / 1.4) * 100));
      const pctStr = `${pct.toFixed(1)}%`;
      this.setText(`stemDb_${def.id}`, ch.muted ? 'MUTE' : gainToDb(ch.gain));
      const fill = this.byId(`stemFill_${def.id}`);
      const thumb = this.byId(`stemThumb_${def.id}`);
      if (fill && fill.style.width !== pctStr) fill.style.width = pctStr;
      if (thumb && thumb.style.left !== pctStr) thumb.style.left = pctStr;
      this.byId(`stemSolo_${def.id}`)?.classList.toggle('is-solo', ch.solo);
      this.byId(`stemMute_${def.id}`)?.classList.toggle('is-mute', ch.muted);
    }
  }

  private syncFxDom(): void {
    const fx = this.engineState.fx;
    for (let i = 0; i < this.fxSelectBtns.length; i++) {
      const b = this.fxSelectBtns[i];
      b.classList.toggle('is-active', b.dataset.fx === fx.active);
    }
    const hint = this.byId('fxXyHint');
    if (hint) {
      let label = this.tr('touchDragHint');
      if (fx.active) {
        const pct = Math.round(fx.intensity * 100);
        if (fx.active === 'echo') {
          const div = fx.modY > 0.66 ? '1/8' : fx.modY > 0.33 ? '3/16' : '1/4';
          label = `ECHO · ${div} · ${pct}%`;
        } else if (fx.active === 'gate') {
          const div = fx.modY > 0.6 ? '1/8' : '1/4';
          label = `GATE · ${div} · ${pct}%`;
        } else if (fx.active === 'phaser') {
          const hz = (0.25 + fx.modY * 2.8).toFixed(1);
          label = `PHASER · ${hz}Hz · ${pct}%`;
        } else if (fx.active === 'flanger') {
          const hz = (0.18 + fx.modY * 2.4).toFixed(1);
          label = `FLANGER · ${hz}Hz · ${pct}%`;
        } else if (fx.active === 'crush') {
          const toneHz = Math.round(1600 * Math.pow(7.2, fx.modY));
          const khz = toneHz >= 1000 ? `${(toneHz / 1000).toFixed(1)}kHz` : `${toneHz}Hz`;
          label = `CRUSH · ${khz} · ${pct}%`;
        } else {
          label = `${fx.active.toUpperCase()} · ${pct}%`;
        }
      }
      if (hint.textContent !== label) hint.textContent = label;
    }
  }

  private updateMidiBadge(): void {
    this.byId('btnSetup')?.classList.toggle('is-connected', this.midiState.connected);
  }

  private syncPwaUi(): void {
    const p = this.pwaState;
    const installBtn = this.byId('btnInstallApp');
    if (installBtn) {
      const canShow = !p.isInstalled && (p.isInstallable || p.isIOS);
      installBtn.hidden = !canShow;
      installBtn.textContent = p.isInstallable ? this.tr('install') : this.tr('installIos');
    }
    const updateBtn = this.byId('btnPwaUpdate');
    if (updateBtn) {
      updateBtn.hidden = !p.needsRefresh;
    }
    const offlineEl = this.byId('scOfflineBadge');
    if (offlineEl) {
      offlineEl.hidden = p.isOnline;
    }
  }

  private renderLiveRecorderDrawerSectionHtml(): string {
    const r = this.engineState.recorder;
    const isRec = r.isRecording;
    const isReady = r.state === 'ready' || r.hasRecoveredFile;
    const bytes = r.bytesWritten > 0 ? r.bytesWritten : r.recoveredBytes;
    const sizeMb = (bytes / (1024 * 1024)).toFixed(1);
    const backendLabel =
      r.backend === 'native' ? 'NATIVE' : r.backend === 'blob-fallback' ? 'RAM' : 'OPFS';
    const note = r.hasRecoveredFile
      ? this.tr('recRecovered')
      : r.limitReason === 'riff-4gb'
        ? '4GB'
        : r.limitReason === 'quota'
          ? 'QUOTA'
          : r.limitReason === 'ram-limit'
            ? 'RAM'
            : backendLabel;

    return `
      <div class="sc-drawer-section">
        <div class="sc-drawer-sec-title">${this.tr('recTitle')} · ${note}</div>
        <div class="sc-rec-panel">
          <div class="sc-rec-top-row">
            <button class="sc-rec-toggle-btn ${isRec ? 'is-recording' : ''}" data-action="rec">
              <span class="sc-rec-dot"></span>
              <span>${isRec ? this.tr('recStop') : this.tr('recStart')}</span>
            </button>
            <span class="sc-rec-backend-tag">${r.bitDepth === 24 ? this.tr('recBit24') : this.tr('recBit16')} PCM</span>
          </div>
          <div class="sc-rec-bit-seg">
            <button class="sc-sound-card ${r.bitDepth === 16 ? 'is-active' : ''}" data-action="select-rec-bits" data-rec-bits="16" ${isRec ? 'disabled' : ''}>
              <span class="sc-sound-label">${this.tr('recBit16')}</span>
              <span class="sc-sound-sub">${this.tr('recBit16Sub')}</span>
            </button>
            <button class="sc-sound-card ${r.bitDepth === 24 ? 'is-active' : ''}" data-action="select-rec-bits" data-rec-bits="24" ${isRec ? 'disabled' : ''}>
              <span class="sc-sound-label">${this.tr('recBit24')}</span>
              <span class="sc-sound-sub">${this.tr('recBit24Sub')}</span>
            </button>
          </div>
          <div class="sc-rec-metrics">
            <span><strong id="scRecTimer">${fmtTime(r.durationSec)}</strong></span>
            <span><strong id="scRecSize">${sizeMb} MB</strong></span>
            <span class="sc-rec-backend-tag">${backendLabel}</span>
          </div>
          ${
            isReady && !isRec
              ? `<div class="sc-drawer-import-row">
                  <button class="sc-bounce-btn is-a" data-action="rec-save">${this.tr('recSaveWav')}</button>
                  <button class="sc-auto-sec-btn" data-action="rec-discard">${this.tr('recDiscard')}</button>
                </div>`
              : ''
          }
          ${
            r.errorMessage
              ? `<div class="sc-auto-meta-line">${escapeHtml(r.errorMessage)}</div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  private tr(key: TranslationKey): string {
    return t(this.locale, key);
  }

  private syncJogHubAccentCssVar(deckId: DeckId, r: number, g: number, b: number): void {
    const appEl = this.arAppEl ?? this.root.querySelector<HTMLElement>('.sc-app');
    if (!appEl) return;
    const varName = deckId === 'A' ? '--jog-accent-a' : '--jog-accent-b';
    appEl.style.setProperty(varName, `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`);
  }

  private localizedCenterTabLabel(tab: DesktopCenterTab): string {
    if (tab === 'MIX') return this.tr('tabMix');
    if (tab === 'SAMPLER') return this.locale === 'ru' ? 'СЭМПЛЕР' : 'SAMPLER';
    if (tab === 'FX') return this.tr('tabFx');
    return this.tr('tabAuto');
  }

  private localizedMobileTabLabel(tab: MobileTab): string {
    if (tab === 'DECKS') return this.tr('tabDecks');
    if (tab === 'MIX') return this.tr('tabMix');
    if (tab === 'SAMPLER') return this.locale === 'ru' ? 'СЭМПЛЕР' : 'SAMPLER';
    return this.tr('tabAuto');
  }

  private localizedAutoModeLabel(mode: AutoMixMode): string {
    if (mode === 'AUTO') return this.tr('modeAutoLabel');
    if (mode === 'CLUB_SWAP') return this.tr('modeClubLabel');
    if (mode === 'HARMONIC_FLOW') return this.tr('modeFlowLabel');
    return this.tr('modeExitLabel');
  }

  private localizedAutoModeSub(mode: AutoMixMode): string {
    if (mode === 'AUTO') return this.tr('modeAutoSub');
    if (mode === 'CLUB_SWAP') return this.tr('modeClubSub');
    if (mode === 'HARMONIC_FLOW') return this.tr('modeFlowSub');
    return this.tr('modeExitSub');
  }

  private localizedAutoModeFull(mode: AutoMixMode): string {
    if (mode === 'AUTO') return this.tr('modeAutoFull');
    if (mode === 'CLUB_SWAP') return this.tr('modeClubFull');
    if (mode === 'HARMONIC_FLOW') return this.tr('modeFlowFull');
    return this.tr('modeExitFull');
  }

  private localizedAutoModeTag(mode: AutoMixMode): string {
    if (mode === 'AUTO') return this.tr('modeAutoTag');
    if (mode === 'CLUB_SWAP') return this.tr('modeClubTag');
    if (mode === 'HARMONIC_FLOW') return this.tr('modeFlowTag');
    return this.tr('modeExitTag');
  }

  private localizedAutoModeDesc(mode: AutoMixMode): string {
    if (mode === 'AUTO') return this.tr('modeAutoDesc');
    if (mode === 'CLUB_SWAP') return this.tr('modeClubDesc');
    if (mode === 'HARMONIC_FLOW') return this.tr('modeFlowDesc');
    return this.tr('modeExitDesc');
  }

  private localizedFsmState(fsm: string): string {
    if (fsm === 'MIX_IN' || fsm === 'ARMED') return this.tr('fsmMixIn');
    if (fsm === 'BASS_SWAP') return this.tr('fsmBassSwap');
    if (fsm === 'EXITING' || fsm === 'OUTRO_EXIT') return this.tr('fsmExiting');
    if (fsm === 'CUEING' || fsm === 'PREPARING') return this.tr('fsmCueing');
    if (fsm === 'BLENDING' || fsm === 'TRANSITION') return this.tr('fsmTransition');
    return this.tr('fsmIdle');
  }

  private localizedSoundProfile(id: MasterSoundProfile): { label: string; sub: string } {
    if (id === 'warm') return { label: this.tr('soundWarm'), sub: this.tr('soundWarmSub') };
    if (id === 'punch') return { label: this.tr('soundPunch'), sub: this.tr('soundPunchSub') };
    return { label: this.tr('soundFlat'), sub: this.tr('soundFlatSub') };
  }

  private localizedXfadeCurve(id: CrossfaderCurve): { label: string; sub: string } {
    if (id === 'linear') return { label: this.tr('xfadeLinear'), sub: this.tr('xfadeLinearSub') };
    if (id === 'cut') return { label: this.tr('xfadeCut'), sub: this.tr('xfadeCutSub') };
    return { label: this.tr('xfadeBlend'), sub: this.tr('xfadeBlendSub') };
  }

  private localizedKeyLock(id: KeyLockMode): { label: string; sub: string } {
    if (id === 'OFF') return { label: this.tr('keyLockOff'), sub: this.tr('keyLockOffSub') };
    return { label: this.tr('keyLockAuto'), sub: this.tr('keyLockAutoSub') };
  }

  private localizedSkinPresetLabel(pid: JogSkinPresetId): string {
    if (pid === 'CREATOR_PRINT') return this.tr('skinPresetCreator');
    if (pid === 'BRUSHED_GUNMETAL') return this.tr('skinPresetGunmetal');
    if (pid === 'OBSIDIAN_VINYL') return this.tr('skinPresetVinyl');
    return this.tr('skinPresetCarbon');
  }

  private localizedFeelLabel(feel: JogFeelPreset): string {
    if (feel === 'LIGHT') return this.tr('skinFeelLight');
    if (feel === 'HEAVY') return this.tr('skinFeelHeavy');
    return this.tr('skinFeelClub');
  }

  private applyLocaleToDom(): void {
    const appEl = this.arAppEl ?? this.root.querySelector<HTMLElement>('.sc-app');
    if (appEl) {
      appEl.classList.toggle('lang-ru', this.locale === 'ru');
      appEl.classList.toggle('lang-en', this.locale === 'en');
    }

    this.byId('scLangRu')?.classList.toggle('is-active', this.locale === 'ru');
    this.byId('scLangEn')?.classList.toggle('is-active', this.locale === 'en');
    this.setText('recLabel', this.tr('rec'));
    this.setText('btnCrate', this.tr('crate'));
    this.setText('btnSetup', this.tr('setup'));
    this.setText('btnInstallApp', this.pwaState.isInstallable ? this.tr('install') : this.tr('installIos'));
    this.setText('btnPwaUpdate', this.tr('update'));
    this.setText('scDrawerCloseBtn', this.tr('close'));
    this.setText('scOfflineBadgeText', this.tr('offlineBadge'));
    this.setText('scIosModalTitle', this.tr('iosInstallTitle'));
    this.setText('scIosModalCloseBtn', this.tr('close'));
    this.setText('scIosModalOkBtn', this.tr('iosInstallOk'));
    const iosCopy = this.byId('scIosModalCopy');
    if (iosCopy) iosCopy.innerHTML = this.tr('iosInstallBody');
    this.setText('btnAutoTakeover', this.tr('takeover'));
    this.setText('autoSetListBtn', this.tr('autoSetList'));
    this.setText('autoSetSkipBtn', this.tr('autoSetNext'));
    this.setText('autoSetLoadBtn', this.tr('autoSetAddWav'));
    this.setText('hudPhaseLabel', this.tr('phase'));
    this.setText('hudCamelotLabel', this.tr('camelot'));
    this.setText('hudSoftTakeoverText', this.tr('softTakeover'));
    this.setText('fxHeaderMobLabel', this.tr('touchFx'));
    this.setText('stemDeckBtnA', this.tr('deckALabel'));
    this.setText('stemDeckBtnB', this.tr('deckBLabel'));
    this.setText('stemResetBtn', this.tr('reset'));

    const bassBtn = this.byId('btnBassSwap');
    if (bassBtn) bassBtn.innerHTML = this.tr('bassSwapMultiline');

    // Update 4-button AutoMix mode labels, subtitles & tooltips live
    for (let i = 0; i < this.autoModeBtns.length; i++) {
      const btn = this.autoModeBtns[i];
      const mode = btn.dataset.mode as AutoMixMode | undefined;
      if (!mode) continue;
      btn.title = this.localizedAutoModeDesc(mode);
      const lblEl = btn.querySelector<HTMLElement>('.sc-mode-btn-lbl');
      const subEl = btn.querySelector<HTMLElement>('.sc-mode-btn-sub');
      if (lblEl) lblEl.textContent = this.localizedAutoModeLabel(mode);
      if (subEl) subEl.textContent = this.localizedAutoModeSub(mode);
    }

    // Update desktop center tabs & mobile bottom tabs live
    this.root.querySelectorAll<HTMLElement>('[data-action="center-tab"]').forEach((el) => {
      const tab = el.dataset.tab as DesktopCenterTab | undefined;
      if (tab && el.classList.contains('sc-utab')) {
        el.textContent = this.localizedCenterTabLabel(tab);
      }
    });
    this.root.querySelectorAll<HTMLElement>('[data-action="mob-tab"]').forEach((el) => {
      const tab = el.dataset.tab as MobileTab | undefined;
      if (tab) el.textContent = this.localizedMobileTabLabel(tab);
    });
    this.root.querySelectorAll<HTMLElement>('[data-i18n-tempo]').forEach((el) => {
      el.textContent = this.tr('tempo');
    });
    this.root.querySelectorAll<HTMLElement>('[data-i18n-pad]').forEach((el) => {
      const mode = el.dataset.i18nPad;
      if (mode === 'LOOPS') el.textContent = this.tr('loops');
      else if (mode === 'CUES') el.textContent = this.tr('hotCues');
      else if (mode === 'MACROS') el.textContent = this.tr('macros');
    });

    // Update empty RGB waveform canvas placeholders immediately (zero reload)
    const wavePlaceholder = this.tr('waveEmptyPlaceholder');
    for (const w of this.deckWaveRenderers.A) w.setEmptyPlaceholder(wavePlaceholder);
    for (const w of this.deckWaveRenderers.B) w.setEmptyPlaceholder(wavePlaceholder);

    const btnRec = this.byId('btnRec');
    if (btnRec) btnRec.title = this.tr('tooltipRec');
    const btnCrate = this.byId('btnCrate');
    if (btnCrate) btnCrate.title = this.tr('tooltipCrate');
    const btnSetup = this.byId('btnSetup');
    if (btnSetup) btnSetup.title = this.tr('tooltipSetup');

    // Force-refresh Smart Hook button labels in the new locale
    this.smartHooksRenderedSig.A = '';
    this.smartHooksRenderedSig.B = '';
    this.syncSmartHooksDom();

    if (this.activeDrawer) {
      this.renderDrawerBody();
    }
    this.syncAllUi();
    this.syncPwaUi();
  }

  private syncSmartHooksDom(): void {
    for (const deckId of ['A', 'B'] as const) {
      const deck = this.engineState.decks[deckId];
      const analysis = deck.hasTrack ? this.engine.getDeckAnalysis(deckId) : null;
      if (analysis !== this.smartHooksAnalysisRef[deckId]) {
        this.smartHooksAnalysisRef[deckId] = analysis;
        this.smartHooks[deckId] = analysis ? extractSmartHooks(analysis) : [];
        this.activeLoopedHookId[deckId] = null;
        this.smartHooksRenderedSig[deckId] = '';
        this.smartHooksHighlightSig[deckId] = '';
      }

      const hooks = this.smartHooks[deckId];
      const hasHooks = deck.hasTrack && hooks.length > 0;
      const sig = hasHooks
        ? `${this.locale}:${hooks.map((h) => `${h.id}:${h.startBar}`).join('|')}`
        : 'empty';

      const containers = this.root.querySelectorAll<HTMLElement>(`[data-smart-hooks="${deckId}"]`);
      if (sig !== this.smartHooksRenderedSig[deckId]) {
        this.smartHooksRenderedSig[deckId] = sig;
        const cls = deckId === 'A' ? 'is-a' : 'is-b';
        const tip = escapeHtml(this.tr('hookJumpTip'));
        const html = hasHooks
          ? hooks
              .map(
                (h) =>
                  `<button class="sc-hook-btn ${cls}" data-action="smart-hook" data-deck="${deckId}" data-hook-id="${h.id}" title="${tip}">${escapeHtml(formatSmartHookLabel(h, this.locale))}</button>`
              )
              .join('')
          : '';
        containers.forEach((row) => {
          row.hidden = !hasHooks;
          row.innerHTML = html;
        });
        this.smartHooksHighlightSig[deckId] = '';
      }

      if (!hasHooks) continue;

      if (deck.loopBeats <= 0 && this.activeLoopedHookId[deckId] !== null) {
        this.activeLoopedHookId[deckId] = null;
      }

      const hl = selectActiveSmartHook(hooks, deck.currentTime, deck.duration);
      const loopedId = deck.loopBeats > 0 ? this.activeLoopedHookId[deckId] : null;
      const hlSig = `${hl.recommendedHookId ?? ''}|${loopedId ?? ''}`;
      if (hlSig === this.smartHooksHighlightSig[deckId]) continue;
      this.smartHooksHighlightSig[deckId] = hlSig;

      containers.forEach((row) => {
        const btns = row.querySelectorAll<HTMLElement>('[data-hook-id]');
        btns.forEach((btn) => {
          const hid = btn.dataset.hookId ?? '';
          btn.classList.toggle('is-recommended', hid === hl.recommendedHookId);
          btn.classList.toggle('is-looped', hid === loopedId);
        });
      });
    }
  }

  private renderJogSkinDrawerSectionHtml(): string {
    const diag = this.jogSkinManager.getDiagnostics();
    const tgt = this.jogSkinTarget;
    const inspectDeck: DeckId = tgt === 'B' ? 'B' : 'A';
    const dState = this.jogSkinManager.getDeckSkinState(inspectDeck);
    const activeGid = this.activeGallerySkinId[inspectDeck];
    const cacheKb = Math.round(diag.cacheBytes / 1024);
    const filteredSkins =
      this.galleryFilter === 'ALL'
        ? JOG_GALLERY_SKINS
        : JOG_GALLERY_SKINS.filter((s) => s.category === this.galleryFilter);
    const vinylCount = JOG_GALLERY_SKINS.filter((s) => s.category === 'VINYL').length;
    const minidiscCount = JOG_GALLERY_SKINS.filter((s) => s.category === 'MINIDISC').length;

    const activeFeel = this.engineState.jogFeel;
    return `
      <div class="sc-drawer-section" id="scJogSkinSection">
        <div class="sc-drawer-sec-title">${this.tr('skinSectionTitle')} · ${JOG_GALLERY_SKINS.length} DISCS · ${diag.targetResolution > 0 ? `${diag.targetResolution}PX` : 'VECTOR'}</div>
        <div class="sc-jog-skin-panel">
          <div class="sc-sound-grid" role="group" aria-label="${this.tr('skinTargetLabel')}">
            ${(['A', 'B', 'BOTH'] as const)
              .map(
                (targetId) => `
                <button class="sc-sound-card sc-jog-skin-btn ${tgt === targetId ? 'is-active' : ''}" data-action="jog-skin-target" data-target="${targetId}">
                  <span class="sc-sound-label">${targetId === 'BOTH' ? this.tr('skinBoth') : targetId}</span>
                </button>`
              )
              .join('')}
          </div>
          <div class="sc-jog-carousel-filter" role="group" aria-label="Jog gallery category">
            <button class="sc-jog-carousel-pill ${this.galleryFilter === 'ALL' ? 'is-active' : ''}" data-action="jog-gallery-filter" data-filter="ALL">ALL · ${JOG_GALLERY_SKINS.length}</button>
            <button class="sc-jog-carousel-pill ${this.galleryFilter === 'VINYL' ? 'is-active' : ''}" data-action="jog-gallery-filter" data-filter="VINYL">VINYL · ${vinylCount}</button>
            <button class="sc-jog-carousel-pill ${this.galleryFilter === 'MINIDISC' ? 'is-active' : ''}" data-action="jog-gallery-filter" data-filter="MINIDISC">MINIDISC · ${minidiscCount}</button>
          </div>
          <div class="sc-carousel-wrap">
            <button class="sc-carousel-nav" data-action="carousel-step" data-track="scJogGalleryTrack" data-dir="-1" aria-label="Previous disc">‹</button>
            <div class="sc-carousel-track" id="scJogGalleryTrack">
              ${filteredSkins
                .map(
                  (skin) => `
                <button class="sc-jog-carousel-item ${activeGid === skin.id ? 'is-active' : ''}" data-action="jog-skin-gallery" data-gallery-id="${skin.id}" title="${skin.label}">
                  <img class="sc-jog-carousel-disc" src="${skin.assetUrl}" alt="${skin.label}" width="60" height="60" loading="lazy" decoding="async" />
                  <span class="sc-jog-carousel-label">${skin.label}</span>
                </button>`
                )
                .join('')}
            </div>
            <button class="sc-carousel-nav" data-action="carousel-step" data-track="scJogGalleryTrack" data-dir="1" aria-label="Next disc">›</button>
          </div>
          <div class="sc-sound-grid is-presets">
            ${SKIN_PRESET_IDS.map(
              (pid) => `
              <button class="sc-sound-card sc-jog-skin-btn ${activeGid === null && dState.sourceType === 'preset' && dState.presetId === pid ? 'is-active' : ''}" data-action="jog-skin-preset" data-preset="${pid}">
                <span class="sc-sound-label">${this.localizedSkinPresetLabel(pid)}</span>
              </button>`
            ).join('')}
          </div>
          <div class="sc-sound-grid is-pair">
            <button class="sc-sound-card sc-jog-skin-btn ${dState.sourceType === 'track_artwork' ? 'is-active' : ''}" data-action="jog-skin-artwork">
              <span class="sc-sound-label">${this.tr('skinTrackArtwork')}</span>
            </button>
            <button class="sc-sound-card sc-jog-skin-btn ${dState.sourceType === 'minimal_ring' ? 'is-active' : ''}" data-action="jog-skin-minimal">
              <span class="sc-sound-label">${this.tr('skinMinimalRing')}</span>
            </button>
          </div>
          <div class="sc-drawer-import-row">
            <button class="sc-bounce-btn is-a" data-action="jog-skin-photo">${this.tr('skinCustomPhoto')}</button>
            <button class="sc-auto-sec-btn" data-action="jog-skin-reset">${this.tr('skinReset')}</button>
          </div>
          <div class="sc-jog-skin-meta" id="scJogSkinMeta">
            <span>VRAM ${diag.estimatedVramMb.toFixed(2)} MB (${diag.activeBitmaps}/2)</span>
            <span>CACHE ${diag.cacheEntries} · ${cacheKb} KB</span>
          </div>
        </div>
      </div>
      <div class="sc-drawer-section">
        <div class="sc-drawer-sec-title">${this.tr('skinFeelTitle')} · 33⅓ RPM</div>
        <div class="sc-sound-grid" role="group" aria-label="${this.tr('skinFeelTitle')}">
          ${JOG_FEEL_PRESET_IDS.map(
            (f) => `
            <button class="sc-sound-card sc-jog-skin-btn ${activeFeel === f ? 'is-active' : ''}" data-action="jog-feel" data-feel="${f}">
              <span class="sc-sound-label">${this.localizedFeelLabel(f)}</span>
            </button>`
          ).join('')}
        </div>
      </div>
      <div class="sc-drawer-section">
        <div class="sc-drawer-sec-title">${this.tr('hapticsTitle')}</div>
        <div class="sc-sound-grid is-pair" role="group" aria-label="${this.tr('hapticsTitle')}">
          <button class="sc-sound-card sc-jog-skin-btn ${this.haptics.enabled ? 'is-active' : ''}" data-action="haptics-toggle" data-enabled="1">
            <span class="sc-sound-label">${this.tr('hapticsOn')}</span>
          </button>
          <button class="sc-sound-card sc-jog-skin-btn ${!this.haptics.enabled ? 'is-active' : ''}" data-action="haptics-toggle" data-enabled="0">
            <span class="sc-sound-label">${this.tr('hapticsOff')}</span>
          </button>
        </div>
      </div>
    `;
  }

  private syncJogSkinMetaDom(): void {
    const el = document.getElementById('scJogSkinMeta');
    if (!el) return;
    const diag = this.jogSkinManager.getDiagnostics();
    const cacheKb = Math.round(diag.cacheBytes / 1024);
    el.innerHTML = `<span>VRAM ${diag.estimatedVramMb.toFixed(2)} MB (${diag.activeBitmaps}/2)</span><span>CACHE ${diag.cacheEntries} · ${cacheKb} KB</span>`;
  }

  private renderPwaDrawerSectionHtml(): string {
    const p = this.pwaState;
    const statusText = p.isInstalled
      ? this.tr('pwaInstalled')
      : p.isInstallable
        ? this.tr('pwaInstallable')
        : p.isIOS
          ? this.tr('pwaIosHint')
          : p.offlineReady
            ? this.tr('pwaOfflineReady')
            : this.tr('pwaStandaloneReady');
    const actionBtn =
      !p.isInstalled && (p.isInstallable || p.isIOS)
        ? `<button class="sc-bounce-btn is-a" data-action="pwa-install">${p.isInstallable ? this.tr('pwaInstallApp') : this.tr('pwaInstallIos')}</button>`
        : '';
    const updateBtn = p.needsRefresh
      ? `<button class="sc-bounce-btn is-b" data-action="pwa-update">${this.tr('pwaApplyUpdate')}</button>`
      : '';
    return `
      <div class="sc-drawer-section">
        <div class="sc-drawer-sec-title">${this.tr('pwaTitle')}</div>
        <div class="sc-pwa-card">
          <div class="sc-pwa-card-row">
            <span class="sc-pwa-card-status">${statusText}</span>
            <span class="sc-pwa-card-net ${p.isOnline ? 'is-online' : 'is-offline'}">${p.isOnline ? this.tr('pwaOnline') : this.tr('pwaOffline')}</span>
          </div>
          ${actionBtn || updateBtn ? `<div class="sc-pwa-card-actions">${actionBtn}${updateBtn}</div>` : ''}
        </div>
      </div>
    `;
  }

  private byId(id: string): HTMLElement | null {
    let el = this.elCache.get(id);
    if (el === undefined) {
      el = document.getElementById(id);
      this.elCache.set(id, el);
    }
    return el;
  }

  private setText(id: string, value: string): void {
    const el = this.byId(id);
    this.scheduler.domDiff.setText(id, el, value);
  }

  private showLiveHud(text: string, accentDeck?: DeckId): void {
    const el = this.byId('scLiveHud');
    if (!el) return;
    if (this.hudTimer) {
      window.clearTimeout(this.hudTimer);
      this.hudTimer = null;
    }
    el.textContent = text;
    el.classList.toggle('is-a', accentDeck === 'A');
    el.classList.toggle('is-b', accentDeck === 'B');
    el.classList.add('is-visible');
  }

  private hideLiveHud(delayMs = 240): void {
    if (this.hudTimer) window.clearTimeout(this.hudTimer);
    this.hudTimer = window.setTimeout(() => {
      this.byId('scLiveHud')?.classList.remove('is-visible');
    }, delayMs);
  }

  private showToast(msg: string): void {
    const el = this.byId('scToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove('is-visible'), 2000);
  }

  public dispose(): void {
    this.stopStreamAudition();
    if (this.streamSearchTimer !== null) {
      clearTimeout(this.streamSearchTimer);
      this.streamSearchTimer = null;
    }
    this.streamSearchAbort?.abort();
    this.streamSearchAbort = null;
    this.scheduler.dispose();
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    if (this.hudTimer !== null) window.clearTimeout(this.hudTimer);
    if (this.carouselScrollTimer !== null) window.clearTimeout(this.carouselScrollTimer);
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    for (const id of ['A', 'B'] as DeckId[]) {
      const t = this.midiRimBendTimers[id];
      if (t !== null) window.clearTimeout(t);
      this.midiRimBendTimers[id] = null;
    }
    this.toastTimer = null;
    this.hudTimer = null;
    this.carouselScrollTimer = null;
    this.resizeTimer = null;
    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]();
    }
    this.unsubscribers.length = 0;
    this.renderAbort.abort();
    this.windowAbort.abort();
    this.engine.registerSkinDiagnosticsProvider(null);
    this.engine.registerJogDiagnosticsProvider(null);
    this.engine.registerHapticsDiagnosticsProvider(null);
    this.engine.registerGpuProfileDiagnosticsProvider(null);
    this.engine.registerNativeBridgeDiagnosticsProvider(null);
    this.nativeBridge.dispose();
    this.nativeJogBridge.detach();
    this.proMotionBoost.dispose();
    this.haptics.dispose();
    this.jogTouchController.dispose();
    this.sharedJogOverlays.dispose();
    this.jogSkinManager.dispose();
    this.pwa.dispose();
    this.midi.dispose();
    this.fileInput.remove();
    this.batchFileInput.remove();
    this.skinImageInput.remove();
    this.elCache.clear();
    this.disposeRenderers();
  }

  /**
   * Intermediate phase-synced jog pass invoked by RenderScheduler strictly during
   * active iPhone ultra ProMotion touch-boost (~8.33 ms half-frame).
   */
  private renderJogHalfFrame(nowMs: number): void {
    if (!this.proMotionBoost.isActive || performanceGuard.tier !== 'ultra') return;
    if (!this.isDesktop && this.mobileTab !== 'DECKS') return;
    const dtSec =
      this.lastJogFrameMs > 0
        ? Math.min(0.02, Math.max(0.002, (nowMs - this.lastJogFrameMs) / 1000))
        : 0.00833;
    this.lastJogFrameMs = nowMs;

    const s = this.visualBridge.getSnapshot();
    const liveAudioTime = this.visualBridge.getAudioClockTime();
    const perfTier = performanceGuard.tier;
    const isMobile = performanceGuard.isMobileDevice;
    const physOut = this.visualPhysics.state;
    const rp = this.jogRenderParamsScratch;

    const ids: readonly DeckId[] = ['A', 'B'];
    for (let dIdx = 0; dIdx < ids.length; dIdx++) {
      const id = ids[dIdx];
      if ((id === 'A' && this.deckView === 'B') || (id === 'B' && this.deckView === 'A')) continue;
      const d = s.decks[id];
      const frame = this.visualBridge.readDeckFrame(id, liveAudioTime);
      const jp = this.jogPhysics[id];
      stepJogPhysics(jp, dtSec, frame.isPlaying, frame.currentTime);
      const sk = this.jogSkinManager.getDeckSkinState(id);
      const mix = s.mixAuto.active ? 0.35 : 0;
      rp.tier = perfTier;
      rp.isMobile = isMobile;
      rp.angleRad = jp.angleRad;
      rp.progress01 = d.duration > 0 ? frame.currentTime / d.duration : 0;
      rp.remainingSec = d.duration > 0 ? Math.max(0, d.duration - frame.currentTime) : 0;
      rp.hasTrack = d.hasTrack;
      rp.isPlaying = frame.isPlaying;
      rp.subEnergy01 = physOut.sub;
      rp.bassSwapImpulse01 = physOut.bassSwapImpulse;
      rp.accentR = sk.accentRgb.r * (1 - mix) + physOut.accentR * mix;
      rp.accentG = sk.accentRgb.g * (1 - mix) + physOut.accentG * mix;
      rp.accentB = sk.accentRgb.b * (1 - mix) + physOut.accentB * mix;
      rp.skinBitmap = sk.bitmap;
      rp.activeZone = jp.zone;
      rp.isVinylTouched = jp.isVinylTouched;
      rp.isRimTouched = jp.isRimTouched;
      rp.rimBendRatio = jp.bendRatio;
      rp.hotCueProgress0 = d.duration > 0 && d.hotCues[0] !== null ? d.hotCues[0] / d.duration : -1;
      rp.hotCueProgress1 = d.duration > 0 && d.hotCues[1] !== null ? d.hotCues[1] / d.duration : -1;
      rp.hotCueProgress2 = d.duration > 0 && d.hotCues[2] !== null ? d.hotCues[2] / d.duration : -1;
      rp.hotCueProgress3 = d.duration > 0 && d.hotCues[3] !== null ? d.hotCues[3] / d.duration : -1;

      const list = this.jogCanvases[id];
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.ctx && entry.cssSize > 0 && this.scheduler.isSurfaceVisible(`jog_${id}_${i}`)) {
          rp.cssSize = entry.cssSize;
          rp.dpr = entry.dpr;
          this.jogWheelRenderer.renderDeckJog(entry.ctx, rp);
        }
      }
    }
  }

  private syncVinylStudioUi(): void {
    const rails = this.root.querySelector<HTMLElement>('#scVinylStudioRails');
    if (rails) {
      rails.classList.toggle('is-open', this.vinylStudioOpen);
      rails.setAttribute('aria-hidden', this.vinylStudioOpen ? 'false' : 'true');
      rails.querySelectorAll<HTMLElement>('[data-action="vinyl-studio-theme"]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.skinId === this.skin.id);
      });
      rails.querySelectorAll<HTMLElement>('[data-action="vinyl-studio-preset"]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.vinylPreset === this.activeVinylPreset);
      });
      rails.querySelectorAll<HTMLElement>('[data-action="vinyl-studio-wave"]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.waveStyle === this.activeWaveformStyle);
      });
    }
    const toggleBtn = this.root.querySelector<HTMLElement>('#btnVinylStudio');
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-active', this.vinylStudioOpen);
      toggleBtn.textContent = this.locale === 'ru' ? 'ВИНИЛ' : 'VINYL';
    }
    if (rails) {
      const titleEl = rails.querySelector<HTMLElement>('.sc-edj-skins-title');
      if (titleEl) titleEl.textContent = this.locale === 'ru' ? 'Скины' : 'Skins';
      const labels = rails.querySelectorAll<HTMLElement>('.sc-edj-skins-label');
      const ruLabels = ['ПРОИГРЫВАТЕЛЬ', 'ВИНИЛ', 'ФОРМА ВОЛНЫ'];
      const enLabels = ['PLAYER', 'VINYL', 'WAVEFORM'];
      labels.forEach((lbl, idx) => {
        lbl.textContent = (this.locale === 'ru' ? ruLabels : enLabels)[idx] ?? lbl.textContent;
      });
    }
    const packsTitle = this.root.querySelector<HTMLElement>('.sc-edj-packs-title');
    if (packsTitle) {
      packsTitle.textContent = this.locale === 'ru' ? 'Все наборы' : 'All Packs';
    }
  }

  private applyStudioVinylPreset(presetId: string): void {
    this.activeVinylPreset = presetId;
    this.syncVinylStudioUi();
    this.haptics.impact('soft');

    if (presetId === 'classic-black') {
      this.activeGallerySkinId.A = null;
      this.activeGallerySkinId.B = null;
      this.nativeJogBridge.setSkin('A', 'silverCarbon', 0);
      this.nativeJogBridge.setSkin('B', 'silverCarbon', 1);
      this.nativeJogBridge.setCustomAsset('BOTH', '');
      this.jogSkinManager.setMinimalRing('BOTH');
      this.showToast(this.locale === 'ru' ? 'Винил: Classic Black' : 'Vinyl: Classic Black');
      return;
    }

    const dataUrl = this.buildStudioVinylDataUrl(presetId);
    if (!dataUrl) return;
    this.nativeJogBridge.setSkin('A', 'silverCarbon', 0);
    this.nativeJogBridge.setSkin('B', 'silverCarbon', 1);
    this.nativeJogBridge.setCustomAsset('BOTH', dataUrl);
    void this.jogSkinManager.applyGallerySkin('BOTH', dataUrl);
    const labelMap: Record<string, string> = {
      'sunset-neon': 'Sunset Neon',
      'emerald-vinyl': 'Emerald Green',
      'brushed-silver': 'Brushed Silver',
      'gold-vinyl': 'Gold Edition',
      'cyber-cyan': 'Cyber Cyan',
      'spectrum-neon': 'Spectrum Neon',
    };
    this.showToast(`${this.locale === 'ru' ? 'Винил' : 'Vinyl'}: ${labelMap[presetId] ?? presetId}`);
  }

  private buildStudioVinylDataUrl(presetId: string): string {
    if (typeof document === 'undefined') return '';
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const cx = size * 0.5;
    const cy = size * 0.5;
    const r = size * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    if (presetId === 'sunset-neon') {
      const grad = ctx.createLinearGradient(0, 0, size * 0.85, size);
      grad.addColorStop(0.0, '#ff9838');
      grad.addColorStop(0.42, '#ff3d7f');
      grad.addColorStop(0.78, '#d91ee6');
      grad.addColorStop(1.0, '#9617d4');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else if (presetId === 'brushed-silver') {
      const grad = ctx.createLinearGradient(0, 0, size, size);
      grad.addColorStop(0.0, '#e5eaf2');
      grad.addColorStop(0.28, '#8a95a6');
      grad.addColorStop(0.52, '#f8fafc');
      grad.addColorStop(0.76, '#707b8c');
      grad.addColorStop(1.0, '#dce2ec');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else if (presetId === 'gold-vinyl') {
      const grad = ctx.createLinearGradient(0, 0, size, size);
      grad.addColorStop(0.0, '#fde68a');
      grad.addColorStop(0.3, '#a47222');
      grad.addColorStop(0.55, '#fef08a');
      grad.addColorStop(0.8, '#7e5214');
      grad.addColorStop(1.0, '#f6d167');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else if (presetId === 'cyber-cyan') {
      const grad = ctx.createLinearGradient(0, 0, size, size);
      grad.addColorStop(0.0, '#00f5ff');
      grad.addColorStop(0.48, '#2563eb');
      grad.addColorStop(1.0, '#7c3aed');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else if (presetId === 'emerald-vinyl') {
      const grad = ctx.createRadialGradient(cx, cy, r * 0.25, cx, cy, r);
      grad.addColorStop(0.0, '#4ade80');
      grad.addColorStop(0.58, '#16a34a');
      grad.addColorStop(0.88, '#14532d');
      grad.addColorStop(1.0, '#052e16');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else {
      const grad = ctx.createLinearGradient(0, 0, size, size);
      grad.addColorStop(0.0, '#00f5d4');
      grad.addColorStop(0.25, '#00bbf9');
      grad.addColorStop(0.5, '#9b5de5');
      grad.addColorStop(0.75, '#f15bb5');
      grad.addColorStop(1.0, '#fee440');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    }

    // Subtle LP concentric grooves baked into the vinyl texture
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.lineWidth = 1;
    for (let gr = r * 0.36; gr < r * 0.96; gr += 5) {
      ctx.beginPath();
      ctx.arc(cx, cy, gr, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Clean matte center label disc (matches reference photos 1-6)
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = presetId === 'brushed-silver' || presetId === 'gold-vinyl' ? '#14161a' : '#f4f5f7';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.stroke();

    // Subtle center brand ring & spindle hole
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.24, 0, Math.PI * 2);
    ctx.strokeStyle = presetId === 'brushed-silver' || presetId === 'gold-vinyl' ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.18)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.045, 0, Math.PI * 2);
    ctx.fillStyle = '#0c0d10';
    ctx.fill();
    ctx.restore();

    const out = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    return out;
  }

  private renderSmartFxGridHtml(): string {
    return `
      <div class="sc-edj-smartfx-grid">
        ${SMART_FX_PADS.map(
          (fx) => `
          <button class="sc-edj-smartfx-pad ${this.activeSmartFx === fx.id ? 'is-active' : ''}" data-action="smart-fx-pad" data-smart-fx="${fx.id}">
            <span class="sc-edj-smartfx-icon" aria-hidden="true">◈</span>
            <span class="sc-edj-smartfx-lbl">${fx.label}</span>
          </button>`
        ).join('')}
      </div>`;
  }

  private renderCompactSamplerGridHtml(): string {
    const pack = SAMPLER_PACKS[this.samplerPackIndex] ?? SAMPLER_PACKS[0];
    const pads: readonly SamplerPadDef[] = this.samplerPage === 1 ? pack.page1 : pack.page2;
    return `
      <div class="sc-edj-sampler-compact">
        <div class="sc-edj-pack-bar">
          <button class="sc-edj-pack-nav" data-action="sampler-pack-prev" aria-label="Previous pack">‹</button>
          <button class="sc-edj-pack-trigger" data-action="sampler-packs-open">${escapeHtml(pack.name)} ▾</button>
          <button class="sc-edj-pack-nav" data-action="sampler-pack-next" aria-label="Next pack">›</button>
        </div>
        <div class="sc-edj-sampler-grid">
          ${pads
            .map(
              (pad, i) => `
            <button class="sc-edj-sampler-pad is-${pad.color}" data-action="sampler-pad-trigger" data-pad-index="${i}">
              <span class="sc-edj-sampler-lbl">${escapeHtml(pad.label)}</span>
              <span class="sc-edj-sampler-bar"></span>
            </button>`
            )
            .join('')}
        </div>
      </div>`;
  }

  private renderEdjingSamplerSurfaceHtml(): string {
    const pack = SAMPLER_PACKS[this.samplerPackIndex] ?? SAMPLER_PACKS[0];
    const pads: readonly SamplerPadDef[] = this.samplerPage === 1 ? pack.page1 : pack.page2;

    return `
      <div class="sc-edj-perf-shell">
        <div class="sc-edj-perf-tabs" role="tablist">
          <button class="sc-edj-perf-tab ${this.samplerSubTab === 'SMART_FX' ? 'is-active' : ''}" data-action="sampler-subtab" data-subtab="SMART_FX">SMART FX</button>
          <button class="sc-edj-perf-tab ${this.samplerSubTab === 'GRID_FX' ? 'is-active' : ''}" data-action="sampler-subtab" data-subtab="GRID_FX">GRID FX</button>
          <button class="sc-edj-perf-tab ${this.samplerSubTab === 'SAMPLER' ? 'is-active' : ''}" data-action="sampler-subtab" data-subtab="SAMPLER">${this.locale === 'ru' ? 'СЭМПЛЕР' : 'SAMPLER'}</button>
        </div>

        ${
          this.samplerSubTab === 'SMART_FX'
            ? `<div class="sc-edj-perf-body">${this.renderSmartFxGridHtml()}</div>`
            : this.samplerSubTab === 'GRID_FX'
              ? `<div class="sc-edj-perf-body sc-edj-gridfx-body">
                  <div class="sc-fx-strip">
                    ${FX_ITEMS.map(
                      (f) => `<button class="sc-fx-btn" data-action="fx-select" data-fx="${f.id}">${f.label}</button>`
                    ).join('')}
                  </div>
                  ${this.renderSmartFxGridHtml()}
                </div>`
              : `<div class="sc-edj-perf-body sc-edj-sampler-body">
                  <div class="sc-edj-pack-bar">
                    <button class="sc-edj-pack-nav" data-action="sampler-pack-prev" aria-label="Previous pack">‹</button>
                    <button class="sc-edj-pack-trigger" data-action="sampler-packs-open">${escapeHtml(pack.name)} ▾</button>
                    <button class="sc-edj-pack-nav" data-action="sampler-pack-next" aria-label="Next pack">›</button>
                  </div>
                  <div class="sc-edj-sampler-grid">
                    ${pads
                      .map(
                        (pad, i) => `
                      <button class="sc-edj-sampler-pad is-${pad.color}" data-action="sampler-pad-trigger" data-pad-index="${i}">
                        <span class="sc-edj-sampler-lbl">${escapeHtml(pad.label)}</span>
                        <span class="sc-edj-sampler-bar"></span>
                      </button>`
                      )
                      .join('')}
                  </div>
                  <div class="sc-edj-pager">
                    <button class="sc-edj-page-btn ${this.samplerPage === 1 ? 'is-active' : ''}" data-action="sampler-page" data-page="1">Page 1</button>
                    <button class="sc-edj-page-btn ${this.samplerPage === 2 ? 'is-active' : ''}" data-action="sampler-page" data-page="2">Page 2</button>
                  </div>
                </div>`
        }
      </div>`;
  }

  private refreshSamplerSurface(): void {
    const surface = this.root.querySelector<HTMLElement>('#scSamplerSurface');
    if (surface) {
      surface.innerHTML = this.renderEdjingSamplerSurfaceHtml();
    }
    this.root.querySelectorAll<HTMLElement>('[data-slide="FX"], [data-desk-pane="MACROS"]').forEach((el) => {
      el.innerHTML = this.renderCompactSamplerGridHtml();
    });
    this.root.querySelectorAll<HTMLElement>('[data-slide="CUES"], [data-desk-pane="CUES"]').forEach((el) => {
      el.innerHTML = this.renderSmartFxGridHtml();
    });
  }

  private syncSamplerPacksModal(): void {
    const modal = this.root.querySelector<HTMLElement>('#scSamplerPacksModal');
    if (!modal) return;
    modal.classList.toggle('is-open', this.samplerPacksModalOpen);
    modal.setAttribute('aria-hidden', this.samplerPacksModalOpen ? 'false' : 'true');
    modal.querySelectorAll<HTMLElement>('.sc-edj-pack-row').forEach((row, idx) => {
      row.classList.toggle('is-active', idx === this.samplerPackIndex);
      const loadBtn = row.querySelector<HTMLElement>('.sc-edj-pack-load');
      if (loadBtn) loadBtn.textContent = idx === this.samplerPackIndex ? '✓' : '↓';
    });
  }
}

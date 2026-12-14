import { SpectralCockpitEngine } from '../audio/SpectralCockpitEngine';
import {
  BUILDER_LANES,
  BUILDER_STYLES,
  DRUM_PADS,
  knobDragValue,
} from '../audio/grooveBuilder';
import {
  SYNTH_PRESETS,
  getKeyboardNotes,
} from '../audio/polySynthSampler';
import { GoogleDriveService } from '../services/googleDriveService';
import {
  CloudStudioSession,
  FirebaseCloudService,
} from '../services/firebaseService';
import { CrateLoadToken, LocalCrateService } from '../services/localCrateService';
import { MIDI_LEARN_TARGETS, MidiService } from '../services/midiService';
import {
  PRO_SAMPLE_BANKS,
  PRO_SAMPLE_LIBRARY_66,
  ProSampleBankId,
} from '../audio/proSampleLibrary';
import {
  ActiveFxName,
  AutoRemixPreset,
  BuilderPresetPayload,
  CockpitSessionPayload,
  CockpitView,
  CrateSource,
  DeckId,
  DeckRuntimeState,
  DriveFileItem,
  DriveItemCategory,
  DriveScopeFilter,
  FxCategory,
  LocalCrateFilter,
  LocalCrateItemMeta,
  MixAutoStyle,
  NoteRepeatRate,
  PadViewMode,
  ProSamplePadActionMode,
  SamplerPlaybackMode,
  StemKey,
  SynthLfoRateDiv,
  SynthLfoTarget,
  SynthMode,
  SynthScaleMode,
  SynthWaveform,
} from '../types';

import {
  HARDWARE_TEXTURES,
  PAGE_BACKDROPS,
  PAGE_BACKDROP_LIST,
  PageBackdropId,
  THEMES,
  ThemeId,
  loadSavedTheme,
  saveTheme,
} from '../theme/themeRegistry';
import {
  HeroSpectrumStyle,
  SurfaceTextureId,
  VisualColorOverrides,
  VisualStudioConfig,
  applyVisualStudioToDom,
  cloneDefaultConfig,
  compressImageFileToDataUrl,
  hexToRgbTuple,
  loadVisualStudioConfig,
  saveVisualStudioConfig,
} from '../theme/visualStudioStore';
import { WebGLStudioStage } from '../visuals/WebGLStudioStage';
import {
  bindCachedPointerDrag,
  releaseTactilePress,
  runDirectionalPageTransition,
  triggerTactilePress,
} from './motionControllers';
import {
  AppLang,
  VisualStudioTab,
  getNextSpectrumStyle,
  getTextureLabel,
  renderCommandSidebarHTML,
  renderVisualStudioViewHTML,
} from './studioCatalogRenderer';

const LANG_STORAGE_KEY = 'artss_dj_lang';

function loadSavedLang(): AppLang {
  try {
    const raw = localStorage.getItem(LANG_STORAGE_KEY);
    if (raw === 'en' || raw === 'ru') return raw;
  } catch {
    // Ignore storage error
  }
  return 'ru';
}

function saveLang(lang: AppLang): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Ignore storage error
  }
}

interface NavTabItem {
  id: CockpitView;
  labelRu: string;
  shortLabelRu: string;
  labelEn: string;
  shortLabelEn: string;
  iconHtml: string;
}

const VIEWS: NavTabItem[] = [
  {
    id: 'CONTROL',
    labelRu: 'ДЕКИ',
    shortLabelRu: 'ДЕКИ',
    labelEn: 'DECKS',
    shortLabelEn: 'DECKS',
    iconHtml: `<span class="sc-css-icon sc-css-icon--decks"><i></i><i></i></span>`,
  },
  {
    id: 'WAVE',
    labelRu: 'ВОЛНЫ',
    shortLabelRu: 'ВОЛНЫ',
    labelEn: 'WAVE',
    shortLabelEn: 'WAVE',
    iconHtml: `<span class="sc-css-icon sc-css-icon--wave"><i></i><i></i><i></i><i></i><i></i></span>`,
  },
  {
    id: 'MIX',
    labelRu: 'МИКШЕР',
    shortLabelRu: 'МИКС',
    labelEn: 'MIXER',
    shortLabelEn: 'MIX',
    iconHtml: `<span class="sc-css-icon sc-css-icon--mix"><i></i><i></i><i></i></span>`,
  },
  {
    id: 'FX',
    labelRu: 'ЭФФЕКТЫ',
    shortLabelRu: 'FX',
    labelEn: 'EFFECTS',
    shortLabelEn: 'FX',
    iconHtml: `<span class="sc-css-icon sc-css-icon--fx"><i></i></span>`,
  },
  {
    id: 'STEMS',
    labelRu: 'СТЕМЫ',
    shortLabelRu: 'СТЕМ',
    labelEn: 'STEMS',
    shortLabelEn: 'STEMS',
    iconHtml: `<span class="sc-css-icon sc-css-icon--stems"><i></i><i></i><i></i><i></i></span>`,
  },
  {
    id: 'MIXAUTO',
    labelRu: 'АВТО-СЕТ',
    shortLabelRu: 'АВТО',
    labelEn: 'AUTO-SET',
    shortLabelEn: 'AUTO',
    iconHtml: `<span class="sc-css-icon sc-css-icon--mixauto"><i></i><i></i></span>`,
  },
  {
    id: 'DRIVE',
    labelRu: 'ТРЕКИ',
    shortLabelRu: 'ТРЕКИ',
    labelEn: 'CRATE',
    shortLabelEn: 'CRATE',
    iconHtml: `<span class="sc-css-icon sc-css-icon--drive"><i></i></span>`,
  },
  {
    id: 'STUDIO',
    labelRu: 'СТУДИЯ',
    shortLabelRu: 'ВИД',
    labelEn: 'STUDIO',
    shortLabelEn: 'STUDIO',
    iconHtml: `<span class="sc-css-icon sc-css-icon--automix"><i></i><i></i><i></i></span>`,
  },
];

type StudioDrawerTab = 'PADS' | 'MIX' | 'FX' | 'STEMS' | 'AUTO' | 'PRO';
type DeckInlineTab = 'SAMPLES' | 'LOOP' | 'FX' | 'STEMS' | 'EQ' | 'CUES' | null;
type GrooveSubTab = 'LOOP' | 'STYLE' | 'BANK' | null;
type SynthSubTab = 'LOOP' | 'FILTER' | 'SOUND' | 'SCALE' | null;
type MobileControlMode = 'DUAL' | 'A' | 'B';
type PioneerStageMode = 'DECKS' | 'VERTICAL_WAVE' | 'ROTARY_MIXER' | 'XY_FX';
type OpticalMeterMode = 'SPECTRUM' | 'GONIOMETER' | 'LOUDNESS';

interface PendingConfirmation {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  onConfirm: () => Promise<void>;
}

interface CachedKnob {
  id: string;
  el: HTMLElement;
  arc: SVGCircleElement | null;
  cap: HTMLElement | null;
  valEl: HTMLElement | null;
  lastNorm: number;
}

interface CachedCanvas {
  key: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  dpr: number;
  spectrumGrad: CanvasGradient | null;
  lastSig: string;
}

function formatTime(sec: number, remaining = false): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  const str = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return remaining ? `-${str}` : str;
}

function formatBytes(bytes?: string): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderGoogleSignInButtonHTML(disabled = false): string {
  return `
    <button type="button" class="gsi-material-button" data-drive-signin="1" ${disabled ? 'disabled' : ''}>
      <div class="gsi-material-button-state"></div>
      <div class="gsi-material-button-content-wrapper">
        <div class="gsi-material-button-icon">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 48 48" style="display: block;">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
            <path fill="none" d="M0 0h48v48H0z"></path>
          </svg>
        </div>
        <span class="gsi-material-button-contents">Sign in with Google</span>
      </div>
    </button>
  `;
}

function renderKnobHTML(opts: {
  id: string;
  label?: string;
  accent: string;
  valueNorm: number; // 0..1
  size?: number;
  bipolar?: boolean;
  readout?: string;
}): string {
  const size = opts.size ?? 56;
  const r = 23;
  const circ = 2 * Math.PI * r;
  const arcLen = circ * 0.75; // 270 deg sweep
  const angleDeg = -135 + opts.valueNorm * 270;

  return `
    <div class="sc-knob-wrap" data-knob-id="${opts.id}">
      ${opts.label ? `<span class="sc-knob-label">${opts.label}</span>` : ''}
      <div class="sc-knob" style="width:${size}px;height:${size}px" data-knob="${opts.id}" data-accent="${opts.accent}" data-bipolar="${opts.bipolar ? '1' : '0'}">
        <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 60 60" class="sc-knob-svg">
          <circle cx="30" cy="30" r="${r}" class="sc-knob-track"
            fill="none"
            stroke="rgba(255, 255, 255, 0.1)"
            stroke-width="3.4"
            stroke-linecap="round"
            stroke-dasharray="${arcLen.toFixed(1)} ${circ.toFixed(1)}"
            transform="rotate(135 30 30)" />
          <circle cx="30" cy="30" r="${r}" class="sc-knob-arc"
            fill="none"
            stroke="${opts.accent}"
            stroke-width="3.4"
            stroke-linecap="round"
            stroke-dasharray="${arcLen.toFixed(1)} ${circ.toFixed(1)}"
            stroke-dashoffset="${(arcLen * (1 - opts.valueNorm)).toFixed(1)}"
            transform="rotate(135 30 30)" />
        </svg>
        <div class="sc-knob-cap" style="transform:translate3d(0,0,0) rotate(${angleDeg.toFixed(1)}deg)">
          <span class="sc-knob-tick" style="background:${opts.accent}"></span>
        </div>
      </div>
      ${opts.readout !== undefined ? `<span class="sc-knob-val" data-knob-val="${opts.id}">${opts.readout}</span>` : ''}
    </div>
  `;
}

function renderLedLadderHTML(id: string, segments = 14): string {
  const items: string[] = [];
  for (let i = segments - 1; i >= 0; i--) {
    const tier =
      i >= segments - 2 ? 'red' : i >= segments - 5 ? 'amber' : 'green';
    items.push(`<span class="sc-led sc-led--${tier}" data-seg="${i}"></span>`);
  }
  return `<div class="sc-led-ladder" data-vu="${id}">${items.join('')}</div>`;
}

function renderHorizontalMeterHTML(id: string, segments = 12): string {
  const items: string[] = [];
  for (let i = 0; i < segments; i++) {
    const tier =
      i >= segments - 2
        ? 'red'
        : i >= segments - 5
          ? 'amber'
          : i >= 4
            ? 'green'
            : 'cyan';
    items.push(`<span class="sc-hled sc-hled--${tier}" data-seg="${i}"></span>`);
  }
  return `<div class="sc-hled-bar" data-hvu="${id}">${items.join('')}</div>`;
}


export class SpectralCockpitUI {
  private engine: SpectralCockpitEngine;
  private drive: GoogleDriveService;
  private cloud: FirebaseCloudService;
  private cloudProfileAppliedForUid: string | null = null;
  private suppressCloudProfileSync = false;
  private localCrate: LocalCrateService;
  private midi!: MidiService;
  private container: HTMLDivElement;
  private viewHost!: HTMLDivElement;
  private drawerHost!: HTMLDivElement;
  private commandHost!: HTMLDivElement;
  private modalHost!: HTMLDivElement;
  private sideTabsHost!: HTMLDivElement;
  private webglStage: WebGLStudioStage | null = null;
  private activeViewAnim: Animation | null = null;
  private sidebarRailAnim: Animation | null = null;
  private lastRailY = 0;
  private deckCrateLoadToken: Record<DeckId, CrateLoadToken | null> = {
    A: null,
    B: null,
  };
  private tabsMounted = false;
  private sideStudioBtnEl: HTMLButtonElement | null = null;
  private sideVisualBtnEl: HTMLButtonElement | null = null;
  private sideLangBtnEl: HTMLButtonElement | null = null;
  private themeDotEl: HTMLSpanElement | null = null;
  private fileInputA!: HTMLInputElement;
  private fileInputB!: HTMLInputElement;
  private fileInputDriveUpload!: HTMLInputElement;
  private fileInputLaneSample!: HTMLInputElement;
  private fileInputPresetJson!: HTMLInputElement;
  private fileInputSampler!: HTMLInputElement;
  private fileInputBackdrop!: HTMLInputElement;
  private fileInputCoverA!: HTMLInputElement;
  private fileInputCoverB!: HTMLInputElement;
  private fileInputSetSlot!: HTMLInputElement;
  private fileInputSetBatch!: HTMLInputElement;
  private toastEl!: HTMLDivElement;
  private toastTimer = 0;
  private targetSampleLane = 0;
  private targetSetSlot = 0;
  private showMidiModal = false;
  private lastSynthViewKey = '';
  private lastTenTrackKey = '';
  private heldKeyNotes = new Map<string, number>();

  private lang: AppLang = loadSavedLang();
  private t(ru: string, en: string): string {
    return this.lang === 'ru' ? ru : en;
  }
  public toggleLanguage(): void {
    this.lang = this.lang === 'ru' ? 'en' : 'ru';
    saveLang(this.lang);
    document.documentElement.lang = this.lang;
    this.tabsMounted = false;
    this.renderTabs();
    if (this.sideLangBtnEl) {
      this.sideLangBtnEl.textContent = this.lang === 'ru' ? 'RU' : 'EN';
      this.sideLangBtnEl.title = this.t('Сменить язык на English', 'Switch language to Русский');
    }
    this.renderActiveView();
    if (this.commandSidebarOpen) {
      this.renderCommandSidebar();
    }
    this.cloud.scheduleProfileSync({
      preferredSkin: this.edjSkin,
      preferredTheme: this.activeTheme,
      lang: this.lang,
    });
    this.showToast(
      this.t('Язык интерфейса: Русский (RU)', 'Interface language: English (EN)'),
      'cyan'
    );
  }

  private activeView: CockpitView;
  private activeTheme: ThemeId = loadSavedTheme();
  private visualConfig: VisualStudioConfig = loadVisualStudioConfig();
  private commandSidebarOpen = false;
  private visualStudioTab: VisualStudioTab = 'THEMES';
  private opticalMeterMode: OpticalMeterMode = 'SPECTRUM';
  private fftPeakHold = new Float32Array(32);
  private heroSpectrumPeak = new Float32Array(48);
  private studioDrawerOpen = false;
  private studioDrawerTab: StudioDrawerTab = 'MIX';
  private grooveTuneOpen = false;
  private grooveSubTab: GrooveSubTab = 'LOOP';
  private synthTuneOpen = false;
  private synthSubTab: SynthSubTab = 'LOOP';
  private synthHoldLatch = false;
  private synthArpLoopRate: 0 | 4 | 8 | 16 = 0;
  private synthArpTimer = 0;
  private synthLatchedMidis: number[] = [];
  private synthLatchedPadIdx = -1;
  private synthVoicingMode: 'MONO' | 'CHORD' | 'POWER' = 'CHORD';
  private multiTapMap = new Map<string, { count: number; lastMs: number }>();
  private registerMultiTap(key: string, windowMs = 380): 1 | 2 | 3 {
    const now = performance.now();
    const prev = this.multiTapMap.get(key);
    if (!prev || now - prev.lastMs > windowMs) {
      this.multiTapMap.set(key, { count: 1, lastMs: now });
      return 1;
    }
    const nextCount = prev.count >= 3 ? 1 : ((prev.count + 1) as 1 | 2 | 3);
    this.multiTapMap.set(key, { count: nextCount, lastMs: now });
    return nextCount;
  }
  private sidebarCollapsed = false;
  private mobileControlMode: MobileControlMode = 'DUAL';
  private pioneerStageMode: PioneerStageMode = 'DECKS';
  private deckPadMode: Record<DeckId, 'CUES' | 'LOOP' | 'STEMS' | 'FX'> = {
    A: 'STEMS',
    B: 'STEMS',
  };
  private deckInlineTab: Record<DeckId, DeckInlineTab> = {
    A: null,
    B: null,
  };
  private edjSkin: 'cyber-milk' | 'warm-milk' | 'gold-vinyl' | 'chrome-v4' | 'diamond-mint' = (() => {
    try {
      const saved = localStorage.getItem('artss_edj_skin');
      if (
        saved === 'cyber-milk' ||
        saved === 'warm-milk' ||
        saved === 'gold-vinyl' ||
        saved === 'chrome-v4' ||
        saved === 'diamond-mint'
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'cyber-milk';
  })();
  private edjMenuOpen = false;
  private edjBpmBarOpen = false;
  private edjProMixerOpen = false;
  private edjSamplerGrid8: Record<DeckId, boolean> = { A: false, B: false };
  private edjSamplerXfLink: Record<DeckId, boolean> = { A: false, B: false };
  private edjSamplerBaseVol: Record<DeckId, number> = { A: 0.9, B: 0.9 };
  private edjLoopLock: Record<DeckId, boolean> = { A: false, B: false };
  private edjLoopInSec: Record<DeckId, number | null> = { A: null, B: null };
  private lastAppliedXfSampler = -1;
  private cueMonitor: Record<DeckId, boolean> = { A: false, B: false };
  private deckTimeRemain: Record<DeckId, boolean> = { A: false, B: false };
  private lastRenderedTenTrackActiveIdx = -1;
  private driveTargetDeck: DeckId = 'A';
  private crateSource: CrateSource = 'LOCAL';
  private draftMixName = '';
  private draftPresetName = 'Peak Warehouse Groove';
  private draftSessionName = 'Prime Club Session';
  private draftSlidesName = 'ARTSS DJ Set Presentation';
  private pendingConfirmation: PendingConfirmation | null = null;

  // 120 FPS Zero-Query O(1) DOM & Canvas Caches
  private rafId = 0;
  private resizeObserver: ResizeObserver | null = null;
  private canvasMetricsDirty = false;
  private elMap = new Map<string, HTMLElement>();
  private elAllMap = new Map<string, HTMLElement[]>();
  private textCache = new Map<string, string>();
  private classCache = new Map<string, boolean>();
  private styleCache = new Map<string, string>();
  private knobList: CachedKnob[] = [];
  private vuMap = new Map<string, { leds: HTMLElement[]; lastLit: number }>();
  private hvuMap = new Map<string, { leds: HTMLElement[]; lastLit: number }>();
  private stepCellByIndex = new Map<number, HTMLElement[]>();
  private padElByIndex: (HTMLElement | null)[] = Array(16).fill(null);
  private padFlashCache = new Float32Array(16);
  private lastHighlightedStep = -1;
  private canvasList: CachedCanvas[] = [];
  private waveIdxScratch = new Int32Array(256);
  private waveXScratch = new Float32Array(256);
  private scrollTopH = new Float32Array(512);
  private scrollBotH = new Float32Array(512);
  private scrollPeakFlag = new Uint8Array(512);
  private webglBackdropHost: HTMLElement | null = null;
  private topAutomixEl: HTMLElement | null = null;
  private topRecEl: HTMLElement | null = null;
  private overviewWaveCache: Record<DeckId, { canvas: HTMLCanvasElement; sig: string }> = {
    A: { canvas: document.createElement('canvas'), sig: '' },
    B: { canvas: document.createElement('canvas'), sig: '' },
  };

  private lastBuilderPageKey = '';
  private lastStemsDeck: DeckId = 'A';
  private lastFxCat: FxCategory = 'BUILD';
  private lastMixAutoStyle: string = 'BASS_SWAP-8-0-OFF';
  private lastRecorderRecording = false;
  private lastRecordingUrl: string | null = null;
  private lastSavedRecordingUrl: string | null = null;

  constructor(
    engine: SpectralCockpitEngine,
    drive?: GoogleDriveService,
    localCrate?: LocalCrateService
  ) {
    this.engine = engine;
    this.drive = drive ?? new GoogleDriveService();
    this.cloud = new FirebaseCloudService();
    this.localCrate = localCrate ?? new LocalCrateService();
    this.activeView = 'CONTROL';
    this.sidebarCollapsed = window.innerWidth < 430;

    this.midi = new MidiService({
      onControlTarget: (target, norm) => this.handleMidiTarget(target, norm),
      onNoteOn: (midiNote, velocity) => {
        if (this.activeView === 'BUILDER' && midiNote >= 36 && midiNote < 52) {
          this.engine.triggerDrumPad(midiNote - 36, velocity);
        } else {
          void this.engine.synthNoteOn(midiNote, velocity);
        }
      },
      onNoteOff: (midiNote) => {
        this.engine.synthNoteOff(midiNote);
      },
      onStateChange: () => {
        if (this.studioDrawerOpen) {
          this.renderStudioDrawer();
        }
        if (this.showMidiModal) {
          this.renderConfirmationModal();
        }
      },
    });
    void this.midi.connect();

    this.container = document.createElement('div');
    this.container.className = `sc-shell ${this.sidebarCollapsed ? 'is-rail-compact' : ''}`;
    this.container.dataset.theme = this.activeTheme;
    this.container.dataset.edjSkin = this.edjSkin;
    document.documentElement.dataset.theme = this.activeTheme;
    document.documentElement.dataset.edjSkin = this.edjSkin;
    this.mountShell();
    this.renderActiveView();
    this.startLoop();

    this.cloud.subscribe((cs) => {
      if (!cs.user) {
        this.cloudProfileAppliedForUid = null;
      } else if (
        cs.profile &&
        this.cloudProfileAppliedForUid !== cs.user.uid
      ) {
        this.cloudProfileAppliedForUid = cs.user.uid;
        if (cs.profile.preferredSkin && cs.profile.preferredSkin !== this.edjSkin) {
          this.suppressCloudProfileSync = true;
          this.setEdjSkin(cs.profile.preferredSkin);
          this.suppressCloudProfileSync = false;
        }
      }
      this.syncEdjCloudStrip();
    });

    // Update structural DOM pieces only when discrete state changes
    this.engine.subscribe((state) => {
      const recChanged =
        state.recorder.isRecording !== this.lastRecorderRecording ||
        state.recorder.lastRecordingUrl !== this.lastRecordingUrl;

      // Auto-persist completed WAV mix recordings to Offline IndexedDB Crate
      if (
        !state.recorder.isRecording &&
        state.recorder.lastRecordingBlob &&
        state.recorder.lastRecordingUrl &&
        state.recorder.lastRecordingUrl !== this.lastSavedRecordingUrl
      ) {
        this.lastSavedRecordingUrl = state.recorder.lastRecordingUrl;
        void this.localCrate.saveMix(
          state.recorder.lastRecordingName,
          state.recorder.lastRecordingBlob,
          state.decks.A.bpm,
          state.recorder.durationSec
        );
      }

      this.lastRecorderRecording = state.recorder.isRecording;
      this.lastRecordingUrl = state.recorder.lastRecordingUrl;

      if (this.activeView === 'CONTROL' && recChanged) {
        this.syncWeDjRecExportPod();
      }

      if (this.activeView === 'BUILDER') {
        const key = `${state.builder.styleIndex}-${state.builder.stepCount}-${state.builder.activePage}-${state.builder.activeBank}-${state.builder.chainEnabled}-${state.builder.swingPercent}-${state.pads.viewMode}-${state.pads.fullVelocity}-${state.pads.overdubRecording}-${state.pads.noteRepeatRate}-${this.grooveSubTab}`;
        if (key !== this.lastBuilderPageKey) {
          this.lastBuilderPageKey = key;
          this.renderActiveView();
        }
      } else if (this.activeView === 'SYNTH') {
        const skey = `${state.synth.mode}-${state.synth.presetIndex}-${state.synth.waveform}-${state.synth.lfoTarget}-${state.synth.lfoRateDiv}-${state.synth.octave}-${state.synth.scaleLock}-${state.sampler.sourceName}-${state.sampler.playbackMode}-${state.sampler.chokeEnabled}-${state.sampler.pitchSemitones}-${this.synthSubTab}-${this.synthVoicingMode}-${this.synthHoldLatch}-${this.synthArpLoopRate}`;
        if (skey !== this.lastSynthViewKey) {
          this.lastSynthViewKey = skey;
          this.renderActiveView();
        }
      } else if (this.activeView === 'MIXAUTO') {
        const set = state.tenTrackSet;
        const tkey = `${set.activeIndex}-${set.nextIndex}-${set.isRunning ? 1 : 0}-${set.autoHoldBars}-${set.completedCount}-${state.mixAuto.active ? 1 : 0}-${state.mixAuto.style}-${state.mixAuto.transitionBars}-${set.tracks.map((t) => `${t.id}:${t.transitionStyle}:${t.transitionBars}:${t.isCustomFile ? 1 : 0}`).join('|')}`;
        if (tkey !== this.lastTenTrackKey) {
          this.lastTenTrackKey = tkey;
          this.renderActiveView();
        }
      } else if (this.activeView === 'DRIVE' && recChanged) {
        this.renderActiveView();
      }

      if (this.studioDrawerOpen) {
        if (this.studioDrawerTab === 'STEMS' && state.stemsDeck !== this.lastStemsDeck) {
          this.lastStemsDeck = state.stemsDeck;
          this.renderStudioDrawer();
        } else if (this.studioDrawerTab === 'FX' && state.fxCategory !== this.lastFxCat) {
          this.lastFxCat = state.fxCategory;
          this.renderStudioDrawer();
        } else if (this.studioDrawerTab === 'AUTO') {
          const maKey = `${state.mixAuto.style}-${state.mixAuto.transitionBars}-${state.mixAuto.continuousMode ? 1 : 0}-${state.mixAuto.autoRemixPreset}`;
          if (maKey !== this.lastMixAutoStyle) {
            this.lastMixAutoStyle = maKey;
            this.renderStudioDrawer();
          }
        }
      }
    });

    this.drive.subscribe(() => {
      this.renderTabs();
      if (this.activeView === 'DRIVE') {
        this.renderActiveView();
      }
    });

    this.localCrate.subscribe(() => {
      if (this.activeView === 'DRIVE' && this.crateSource === 'LOCAL') {
        this.renderActiveView();
      } else if (this.activeView === 'CONTROL') {
        const latest = this.getLatestProjectMeta();
        const titleEl = this.viewHost.querySelector<HTMLElement>('[data-el="last-project-title"]');
        const kindEl = this.viewHost.querySelector<HTMLElement>('[data-el="last-project-kind"]');
        if (titleEl) titleEl.textContent = latest ? latest.name : 'Save Project';
        if (kindEl) kindEl.textContent = latest ? latest.kind.toUpperCase() : 'NEW';
      }
      if (this.commandSidebarOpen) {
        this.renderCommandSidebar();
      }
    });
  }

  private handleMidiTarget(target: string, norm: number): void {
    switch (target) {
      case 'crossfader':
        this.engine.setCrossfader(norm);
        break;
      case 'deckA.volume':
        this.engine.setDeckVolume('A', norm * 1.15);
        break;
      case 'deckB.volume':
        this.engine.setDeckVolume('B', norm * 1.15);
        break;
      case 'deckA.filter':
        this.engine.setDeckFilter('A', norm);
        break;
      case 'deckB.filter':
        this.engine.setDeckFilter('B', norm);
        break;
      case 'master.drive':
        this.engine.setMasterDrive(norm);
        break;
      case 'synth.cutoff':
        this.engine.setSynthParam('cutoffHz', 120 * Math.pow(16000 / 120, norm));
        break;
      case 'synth.resonance':
        this.engine.setSynthParam('resonance', 0.6 + norm * 17.4);
        break;
      case 'deckA.play':
        if (norm > 0.5) this.engine.togglePlay('A');
        break;
      case 'deckB.play':
        if (norm > 0.5) this.engine.togglePlay('B');
        break;
      case 'tap.tempo':
        if (norm > 0.5) this.engine.tapTempo();
        break;
    }
  }

  private getActivePageBackdropId(): PageBackdropId {
    return this.activeView === 'CONTROL' ||
      this.activeView === 'BUILDER' ||
      this.activeView === 'SYNTH' ||
      this.activeView === 'DRIVE'
      ? this.activeView
      : 'CONTROL';
  }

  private syncBackdropScrim(): void {
    const pageId = this.getActivePageBackdropId();
    const profile = PAGE_BACKDROPS[pageId].lighting;
    const isLight = THEMES[this.activeTheme].isLight;
    const scrimOpacity = isLight
      ? profile.scrimOpacityLight
      : profile.scrimOpacityDark;
    this.container.style.setProperty('--page-scrim-opacity', scrimOpacity.toFixed(2));
  }

  private mountShell(): void {
    const root = document.getElementById('root') ?? document.body;
    const currentTheme = THEMES[this.activeTheme];
    const initialPage = this.getActivePageBackdropId();

    this.container.dataset.page = this.activeView;
    document.documentElement.dataset.page = this.activeView.toLowerCase();
    this.container.style.setProperty(
      '--hw-titanium-url',
      `url("${HARDWARE_TEXTURES.brushedTitanium}")`
    );
    this.container.style.setProperty(
      '--hw-vinyl-url',
      `url("${HARDWARE_TEXTURES.vinylGrooves}")`
    );
    this.container.style.setProperty(
      '--hw-knurled-url',
      `url("${HARDWARE_TEXTURES.knurledChrome}")`
    );
    this.syncBackdropScrim();

    const backdropLayersHTML = PAGE_BACKDROP_LIST.map(
      (bg) => `
        <div
          class="sc-bg-layer ${bg.id === initialPage ? 'is-active' : ''}"
          data-bg-page="${bg.id}"
          style="background-image:url('${bg.url}')"
        ></div>
      `
    ).join('');

    this.container.innerHTML = `
      <div class="sc-ambient-backdrop" data-el="webgl-backdrop" aria-hidden="true">
        ${backdropLayersHTML}
        <div class="sc-bg-layer sc-bg-layer--override" data-bg-override="1"></div>
        <div class="sc-bg-scrim"></div>
      </div>

      <aside class="sc-sidebar sc-sidebar--podium sc-topbar-wedj sc-topbar-exact-wedj" aria-label="ARTSS Workstation Navigation">
        <div class="sc-wedj-bar-left">
          <button type="button" class="sc-wedj-brand-btn" data-wedj-nav="CONTROL" data-el="wedj-nav-decks" title="${this.t('Вернуться к пульту ARTSS DJ', 'Return to ARTSS DJ Console')}" aria-label="ARTSS DJ Home">
            <span class="sc-wedj-brand-name">← ${this.t('ПУЛЬТ', 'DECKS')}</span>
          </button>
          <button type="button" class="sc-wedj-automix-btn" data-miracle-autoset="1" data-el="wedj-top-automix" title="${this.t('Авто-Сет: гармоническое автосведение 5+ треков', 'Auto-Set: seamless 5+ track harmonic mix')}" aria-label="Automix">
            <span class="sc-wedj-automix-dot" aria-hidden="true">✦</span>
            <span class="sc-wedj-automix-lbl">AUTO-SET</span>
          </button>
        </div>

        <nav class="sc-side-tabs" data-el="tabs" aria-label="Studio Views"></nav>

        <div class="sc-wedj-bar-right">
          <div class="sc-wedj-rec-cluster" data-el="wedj-rec-pod">
            <button type="button" class="sc-wedj-rec-dot-btn" data-wedj-rec="1" data-el="wedj-rec-btn" title="${this.t('Живая запись Мастер WAV 16-bit', 'Live 16-bit Master WAV Recording')}" aria-label="Record WAV">
              <span class="sc-wedj-rec-circle" aria-hidden="true"></span>
              <span class="sc-wedj-rec-txt" data-el="wedj-rec-lbl">REC</span>
            </button>
            <button type="button" class="sc-wedj-top-exp" data-wedj-dl-wav="1" data-el="wedj-dl-wav-btn" title="${this.t('Скачать записанный WAV', 'Download recorded WAV')}">⬇ WAV</button>
            <button type="button" class="sc-wedj-top-exp" data-wedj-drive-wav="1" data-el="wedj-drive-wav-btn" title="${this.t('Сохранить в Google Drive', 'Upload to Google Drive')}">☁ DRIVE</button>
          </div>
          <button type="button" class="sc-wedj-theme-mini" data-el="side-lang-btn" title="${this.t('Переключить язык (RU / EN)', 'Toggle Language (RU / EN)')}" aria-label="Toggle language">
            ${this.lang.toUpperCase()}
          </button>
          <button type="button" class="sc-wedj-theme-mini" data-el="side-theme-toggle" title="${this.t('Сменить тему (Тёмная / Светлая)', 'Toggle Dark / Daylight Theme')}" aria-label="Toggle theme">
            ${THEMES[this.activeTheme].isLight ? '☀' : '☾'}
          </button>
        </div>
      </aside>

      <main class="sc-stage" data-el="stage"></main>
      <div class="sc-drawer-host" data-el="drawer-host"></div>
      <div class="sc-command-host" data-el="command-host"></div>
      <div class="sc-toast" data-el="toast" role="status" aria-live="polite" aria-atomic="true"></div>
      <div class="sc-modal-host" data-el="modal-host"></div>
      <input type="file" accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.mp4,.m4a,.mov,.wav,.webm,.ogg,.flac,.aac,.aiff,.caf,.opus,.json" class="sc-hidden-file" data-file="A" />
      <input type="file" accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.mp4,.m4a,.mov,.wav,.webm,.ogg,.flac,.aac,.aiff,.caf,.opus,.json" class="sc-hidden-file" data-file="B" />
      <input type="file" accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.mp4,.m4a,.mov,.wav,.webm,.ogg,.flac,.aac,.aiff,.caf,.opus" class="sc-hidden-file" data-file="DRIVE_UPLOAD" />
      <input type="file" accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.mp4,.m4a,.mov,.wav,.webm,.ogg,.flac,.aac,.aiff,.caf,.opus" class="sc-hidden-file" data-file="LANE_SAMPLE" />
      <input type="file" accept=".json,application/json" class="sc-hidden-file" data-file="PRESET_JSON" />
      <input type="file" accept="audio/*,video/mp4,video/webm,.mp3,.mp4,.m4a,.wav,.webm,.ogg,.flac,.aac" class="sc-hidden-file" data-file="SAMPLER_FILE" />
      <input type="file" accept="image/*" class="sc-hidden-file" data-file="BG_IMAGE" />
      <input type="file" accept="image/*" class="sc-hidden-file" data-file="COVER_A" />
      <input type="file" accept="image/*" class="sc-hidden-file" data-file="COVER_B" />
      <input type="file" accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.mp4,.m4a,.mov,.wav,.webm,.ogg,.flac,.aac,.aiff,.caf,.opus" class="sc-hidden-file" data-file="SET_SLOT" />
      <input type="file" multiple accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.mp4,.m4a,.mov,.wav,.webm,.ogg,.flac,.aac,.aiff,.caf,.opus" class="sc-hidden-file" data-file="SET_BATCH" />
    `;
    root.appendChild(this.container);
    document.documentElement.lang = this.lang;

    // Lazy-init WebGL background only on non-CONTROL views (saves GPU memory & startup shader compile on DJ console)
    this.webglBackdropHost = this.container.querySelector<HTMLElement>('[data-el="webgl-backdrop"]');
    if (this.activeView !== 'CONTROL') {
      this.ensureWebGLStage(initialPage);
    }

    this.sideTabsHost = this.container.querySelector('[data-el="tabs"]')!;
    this.viewHost = this.container.querySelector('[data-el="stage"]')!;
    this.drawerHost = this.container.querySelector('[data-el="drawer-host"]')!;
    this.commandHost = this.container.querySelector('[data-el="command-host"]')!;
    this.toastEl = this.container.querySelector('[data-el="toast"]')!;
    this.modalHost = this.container.querySelector('[data-el="modal-host"]')!;
    this.sideStudioBtnEl = this.container.querySelector('[data-el="side-studio-btn"]');
    this.sideVisualBtnEl = this.container.querySelector('[data-el="side-visual-btn"]');
    this.sideLangBtnEl = this.container.querySelector('[data-el="side-lang-btn"]');
    this.themeDotEl = this.container.querySelector('[data-el="theme-dot"]');
    this.topAutomixEl = this.container.querySelector('[data-el="wedj-top-automix"]');
    this.topRecEl = this.container.querySelector('[data-el="wedj-rec-btn"]');
    this.fileInputA = this.container.querySelector('[data-file="A"]')!;
    this.fileInputB = this.container.querySelector('[data-file="B"]')!;
    this.fileInputDriveUpload = this.container.querySelector('[data-file="DRIVE_UPLOAD"]')!;
    this.fileInputLaneSample = this.container.querySelector('[data-file="LANE_SAMPLE"]')!;
    this.fileInputPresetJson = this.container.querySelector('[data-file="PRESET_JSON"]')!;
    this.fileInputSampler = this.container.querySelector('[data-file="SAMPLER_FILE"]')!;
    this.fileInputBackdrop = this.container.querySelector('[data-file="BG_IMAGE"]')!;
    this.fileInputCoverA = this.container.querySelector('[data-file="COVER_A"]')!;
    this.fileInputCoverB = this.container.querySelector('[data-file="COVER_B"]')!;
    this.fileInputSetSlot = this.container.querySelector('[data-file="SET_SLOT"]')!;
    this.fileInputSetBatch = this.container.querySelector('[data-file="SET_BATCH"]')!;

    this.applyVisualStudioState(false);

    this.sideLangBtnEl?.addEventListener('click', () => {
      this.toggleLanguage();
    });

    this.container
      .querySelector<HTMLElement>('[data-el="side-theme-toggle"]')
      ?.addEventListener('click', (e) => {
        const nextTheme: ThemeId = THEMES[this.activeTheme].isLight ? 'obsidian' : 'daylight';
        this.setTheme(nextTheme);
        const btn = e.currentTarget as HTMLElement;
        btn.textContent = THEMES[nextTheme].isLight ? '☀' : '☾';
      });

    this.container
      .querySelector<HTMLElement>('[data-miracle-autoset="1"]')
      ?.addEventListener('click', () => {
        void this.handleMiracleAutoSetLaunch();
      });

    this.container
      .querySelector<HTMLElement>('[data-add-set-tracks="1"]')
      ?.addEventListener('click', () => {
        this.fileInputSetBatch.click();
      });

    this.container
      .querySelectorAll<HTMLElement>('[data-wedj-nav]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.wedjNav as CockpitView;
          if (target === 'WAVE' && this.activeView === 'WAVE') {
            this.setView('CONTROL');
          } else if (target) {
            this.setView(target);
          }
          const decksBtn = this.container.querySelector<HTMLElement>('[data-el="wedj-nav-decks"]');
          decksBtn?.classList.toggle('is-active', this.activeView === 'CONTROL');
        });
      });

    this.container
      .querySelector<HTMLElement>('[data-open-studio-shell]')
      ?.addEventListener('click', () => {
        this.openStudioDrawer('MIX');
      });

    this.container
      .querySelector<HTMLElement>('[data-wedj-rec="1"]')
      ?.addEventListener('click', () => {
        const wasRec = this.engine.state.recorder.isRecording;
        void this.engine.toggleMasterRecording().then(() => {
          this.syncWeDjRecExportPod();
          this.showToast(
            wasRec
              ? this.t(
                  'Мастер WAV готов: нажмите ⬇ WAV или ☁ DRIVE в верхней панели',
                  'Master WAV ready: tap ⬇ WAV or ☁ DRIVE in the top bar'
                )
              : this.t('Запись Мастер WAV (16-bit Stereo)…', 'Recording 16-bit Stereo Master WAV…'),
            wasRec ? 'green' : 'red'
          );
        });
      });

    this.container
      .querySelector<HTMLElement>('[data-wedj-dl-wav="1"]')
      ?.addEventListener('click', () => {
        void (async () => {
          if (this.engine.state.recorder.isRecording) {
            await this.engine.stopMasterRecording();
          }
          this.syncWeDjRecExportPod();
          const rec = this.engine.state.recorder;
          if (!rec.lastRecordingUrl) return;
          const a = document.createElement('a');
          a.href = rec.lastRecordingUrl;
          a.download = rec.lastRecordingName || 'ARTSS_WeDJ_Mix.wav';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          this.showToast(this.t('WAV-микс скачан', 'WAV mix downloaded'), 'green');
        })();
      });

    this.container
      .querySelector<HTMLElement>('[data-wedj-drive-wav="1"]')
      ?.addEventListener('click', () => {
        void (async () => {
          if (this.engine.state.recorder.isRecording) {
            await this.engine.stopMasterRecording();
          }
          this.syncWeDjRecExportPod();
          const rec = this.engine.state.recorder;
          if (!rec.lastRecordingBlob) return;
          await this.handleUploadRecordedMixToDrive(rec.lastRecordingName || 'ARTSS_WeDJ_Mix.wav');
        })();
      });

    this.fileInputBackdrop.addEventListener('change', () => {
      const f = this.fileInputBackdrop.files?.[0];
      if (f) {
        void compressImageFileToDataUrl(f, 1600, 0.82).then((dataUrl) => {
          if (!dataUrl) return;
          this.visualConfig.customBackdropDataUrl = dataUrl;
          this.visualConfig.cinematicBackdropId = 'custom';
          this.applyVisualStudioState(true);
          this.showToast(this.t('Свой фон студии применён', 'Custom studio backdrop applied'), 'cyan');
          if (this.activeView === 'STUDIO') this.renderActiveView();
          if (this.commandSidebarOpen) this.renderCommandSidebar();
        });
      }
      this.fileInputBackdrop.value = '';
    });

    this.fileInputCoverA.addEventListener('change', () => {
      const f = this.fileInputCoverA.files?.[0];
      if (f) {
        void compressImageFileToDataUrl(f, 512, 0.85).then((dataUrl) => {
          if (!dataUrl) return;
          this.visualConfig.customCoverADataUrl = dataUrl;
          this.applyVisualStudioState(true);
          this.showToast(this.t('Обложка Деки A обновлена', 'Deck A cover artwork updated'), 'cyan');
          if (this.activeView === 'CONTROL' || this.activeView === 'STUDIO') {
            this.renderActiveView();
          }
          if (this.commandSidebarOpen) this.renderCommandSidebar();
        });
      }
      this.fileInputCoverA.value = '';
    });

    this.fileInputCoverB.addEventListener('change', () => {
      const f = this.fileInputCoverB.files?.[0];
      if (f) {
        void compressImageFileToDataUrl(f, 512, 0.85).then((dataUrl) => {
          if (!dataUrl) return;
          this.visualConfig.customCoverBDataUrl = dataUrl;
          this.applyVisualStudioState(true);
          this.showToast(this.t('Обложка Деки B обновлена', 'Deck B cover artwork updated'), 'orange');
          if (this.activeView === 'CONTROL' || this.activeView === 'STUDIO') {
            this.renderActiveView();
          }
          if (this.commandSidebarOpen) this.renderCommandSidebar();
        });
      }
      this.fileInputCoverB.value = '';
    });

    const loadTrackWithFeedback = async (deckId: DeckId, f: File) => {
      this.showToast(
        this.t(`Загрузка «${f.name}» в Деку ${deckId}…`, `Decoding "${f.name}" into Deck ${deckId}…`),
        deckId === 'A' ? 'cyan' : 'orange'
      );
      await this.engine.loadCustomTrack(deckId, f);
      const d = this.engine.state.decks[deckId];
      if (f.name.toLowerCase().endsWith('.json')) {
        this.showToast(this.t('DJ-сессия JSON загружена', 'Session JSON loaded'), 'violet');
        this.renderActiveView();
      } else {
        // Persist local audio/video track into IndexedDB Offline Crate
        void this.localCrate.saveTrack(f, {
          format: d.fileFormat || 'AUDIO',
          bpm: d.bpm,
          key: d.key,
          duration: d.duration,
        });
        this.showToast(
          this.t(
            `Дека ${deckId}: ${d.title} · ${d.bpm.toFixed(1)} BPM · ${d.key} · Сохранено в Фонотеку`,
            `Deck ${deckId}: ${d.title} · ${d.bpm.toFixed(1)} BPM · ${d.key} · Saved Offline`
          ),
          deckId === 'A' ? 'cyan' : 'orange'
        );
      }
    };

    this.fileInputA.addEventListener('change', () => {
      const f = this.fileInputA.files?.[0];
      if (f) void loadTrackWithFeedback('A', f);
      this.fileInputA.value = '';
    });
    this.fileInputB.addEventListener('change', () => {
      const f = this.fileInputB.files?.[0];
      if (f) void loadTrackWithFeedback('B', f);
      this.fileInputB.value = '';
    });
    this.fileInputDriveUpload.addEventListener('change', () => {
      const f = this.fileInputDriveUpload.files?.[0];
      if (f) {
        void this.handleUploadLocalAudioToDrive(f);
      }
      this.fileInputDriveUpload.value = '';
    });
    this.fileInputPresetJson.addEventListener('change', () => {
      const f = this.fileInputPresetJson.files?.[0];
      if (f) {
        void loadTrackWithFeedback('A', f);
      }
      this.fileInputPresetJson.value = '';
    });
    this.fileInputSetSlot.addEventListener('change', () => {
      const f = this.fileInputSetSlot.files?.[0];
      if (f) {
        const slot = this.targetSetSlot;
        this.showToast(
          this.t(
            `Загрузка трека в слот ${String(slot + 1).padStart(2, '0')}…`,
            `Loading track into slot ${String(slot + 1).padStart(2, '0')}…`
          ),
          'cyan'
        );
        void this.engine.replaceSetTrackWithFile(slot, f).then(() => {
          const tr = this.engine.state.tenTrackSet.tracks[slot];
          void this.localCrate.saveTrack(f, {
            format: tr?.fileFormat || 'AUDIO',
            bpm: tr?.bpm ?? 124,
            key: tr?.key ?? 'Am',
            duration: 180,
          });
          this.showToast(
            this.t(
              `Слот ${String(slot + 1).padStart(2, '0')} обновлён: ${f.name}`,
              `Slot ${String(slot + 1).padStart(2, '0')} updated: ${f.name}`
            ),
            'green'
          );
          if (this.activeView === 'MIXAUTO') this.renderActiveView();
        });
      }
      this.fileInputSetSlot.value = '';
    });

    this.fileInputSetBatch.addEventListener('change', () => {
      const files = Array.from(this.fileInputSetBatch.files ?? []);
      this.fileInputSetBatch.value = '';
      if (files.length === 0) return;
      void this.handleMiracleAutoSetLaunch(files);
    });

    // Global Drag-and-Drop onto Deck A (left half), Deck B (right half), or Multi-File Auto-Set (2+ files)
    this.container.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.container.classList.add('is-drag-over');
    });
    this.container.addEventListener('dragleave', (e) => {
      if (e.target === this.container) {
        this.container.classList.remove('is-drag-over');
      }
    });
    this.container.addEventListener('drop', (e) => {
      e.preventDefault();
      this.container.classList.remove('is-drag-over');
      const droppedFiles = Array.from(e.dataTransfer?.files ?? []);
      if (droppedFiles.length === 0) return;
      if (droppedFiles.length >= 2) {
        void this.handleMiracleAutoSetLaunch(droppedFiles);
        return;
      }
      const file = droppedFiles[0]!;
      const targetEl = e.target as HTMLElement | null;
      const inB =
        targetEl?.closest('.sc-deck-panel--b') ||
        targetEl?.closest('.sc-img6863-deck--b') ||
        targetEl?.closest('[data-scrub-deck="B"]') ||
        e.clientX > window.innerWidth * 0.54;
      const deckId: DeckId = inB ? 'B' : 'A';
      void loadTrackWithFeedback(deckId, file);
    });

    window.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active as HTMLElement | null)?.isContentEditable
      ) {
        if (e.key === 'Escape') {
          (active as HTMLElement).blur();
        }
        return;
      }

      if (e.key === 'Escape') {
        if (this.pendingConfirmation || this.showMidiModal) {
          e.preventDefault();
          this.pendingConfirmation = null;
          this.showMidiModal = false;
          this.renderConfirmationModal();
          return;
        }
        if (this.edjMenuOpen) {
          e.preventDefault();
          this.setEdjMenuOpen(false);
          return;
        }
        if (this.commandSidebarOpen) {
          e.preventDefault();
          this.closeCommandSidebar();
          return;
        }
        if (this.studioDrawerOpen) {
          e.preventDefault();
          this.closeStudioDrawer();
          return;
        }
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const deck: DeckId = e.shiftKey ? 'B' : 'A';
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          this.engine.togglePlay(deck);
          break;
        case 'KeyQ':
          e.preventDefault();
          this.engine.cueDeck('A');
          break;
        case 'KeyW':
          e.preventDefault();
          this.engine.cueDeck('B');
          break;
        case 'KeyT':
          e.preventDefault();
          if (!e.repeat) {
            const bpm = this.engine.tapTempo();
            if (this.engine.state.tapCount >= 2) {
              this.showToast(`Tap Tempo: ${bpm.toFixed(1)} BPM`, 'cyan');
            }
          }
          break;
        case 'KeyR':
          e.preventDefault();
          this.engine.toggleSlipMode(deck);
          this.showToast(
            this.t(
              `Дека ${deck} · Режим Слип ${this.engine.state.decks[deck].slipMode ? 'ВКЛ' : 'ВЫКЛ'}`,
              `Deck ${deck} Slip Mode ${this.engine.state.decks[deck].slipMode ? 'ON' : 'OFF'}`
            ),
            deck === 'A' ? 'cyan' : 'orange'
          );
          break;
        case 'KeyS':
          e.preventDefault();
          this.engine.syncDeck('A');
          this.showToast(
            this.t(
              `Дека A синхронизирована: ${this.engine.state.decks.A.bpm.toFixed(1)} BPM`,
              `Deck A synced to ${this.engine.state.decks.A.bpm.toFixed(1)} BPM`
            ),
            'cyan'
          );
          break;
        case 'KeyD':
          e.preventDefault();
          this.engine.syncDeck('B');
          this.showToast(
            this.t(
              `Дека B синхронизирована: ${this.engine.state.decks.B.bpm.toFixed(1)} BPM`,
              `Deck B synced to ${this.engine.state.decks.B.bpm.toFixed(1)} BPM`
            ),
            'orange'
          );
          break;
        case 'Digit1':
        case 'Digit2':
        case 'Digit3':
        case 'Digit4': {
          e.preventDefault();
          const slot = Number(e.code.slice(-1)) - 1;
          this.engine.jumpHotCue(deck, slot);
          break;
        }
        case 'ArrowLeft':
          e.preventDefault();
          this.engine.setCrossfader(this.engine.state.crossfader - 0.08);
          break;
        case 'ArrowRight':
          e.preventDefault();
          this.engine.setCrossfader(this.engine.state.crossfader + 0.08);
          break;
      }
    });

    this.renderTabs();
  }

  private showToast(
    message: string,
    tone: 'cyan' | 'orange' | 'violet' | 'green' | 'red' = 'cyan'
  ): void {
    if (!this.toastEl) return;
    if (this.toastTimer) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastEl.textContent = message;
    this.toastEl.className = `sc-toast is-visible sc-toast--${tone}`;
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
    }, 3200);
  }

  private renderTabs(): void {
    const driveOnline = !this.drive.state.needsAuth;
    const activeIdx = Math.max(0, VIEWS.findIndex((v) => v.id === this.activeView));

    const existingBtns = this.sideTabsHost.querySelectorAll<HTMLButtonElement>('[data-view]');
    if (!this.tabsMounted || existingBtns.length !== VIEWS.length) {
      this.tabsMounted = true;
      this.sideTabsHost.innerHTML = `
        <div class="sc-side-tabs-track" style="--tab-idx:${activeIdx}">
          <span class="sc-tab-glide" aria-hidden="true"></span>
          ${VIEWS.map((v) => {
            const label = this.lang === 'ru' ? v.labelRu : v.labelEn;
            const shortLabel = this.lang === 'ru' ? v.shortLabelRu : v.shortLabelEn;
            return `
              <button type="button" class="sc-tab ${v.id === this.activeView ? 'is-active' : ''} ${v.id === 'DRIVE' && driveOnline ? 'is-online' : ''}" data-view="${v.id}" title="${label}" aria-label="${label}">
                <span class="sc-tab-icon" aria-hidden="true">${v.iconHtml}</span>
                <span class="sc-tab-label">${label}</span>
                <span class="sc-tab-short">${shortLabel}</span>
              </button>
            `;
          }).join('')}
        </div>
      `;

      this.sideTabsHost.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          const next = btn.dataset.view as CockpitView;
          if (next && next !== this.activeView) {
            this.setView(next);
          }
        });
      });
      return;
    }

    const track = this.sideTabsHost.querySelector<HTMLElement>('.sc-side-tabs-track');
    if (track) track.style.setProperty('--tab-idx', String(activeIdx));

    // Top horizontal WeDJ navigation uses crisp per-tab CSS active underline
    const isStudioView = this.activeView === 'STUDIO';
    const railEl = this.sideTabsHost.querySelector<HTMLElement>('.sc-tab-glide');
    if (railEl) {
      railEl.style.opacity = '0';
      if (this.sidebarRailAnim) {
        this.sidebarRailAnim.cancel();
        this.sidebarRailAnim = null;
      }
      this.lastRailY = 0;
    }

    this.sideTabsHost.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
      const id = btn.dataset.view as CockpitView;
      btn.classList.toggle('is-active', id === this.activeView);
      if (id === 'DRIVE') btn.classList.toggle('is-online', driveOnline);
    });

    this.sideVisualBtnEl?.classList.toggle('is-active', isStudioView);
  }

  private getLatestProjectMeta(): LocalCrateItemMeta | null {
    const items = this.localCrate.state.items;
    if (!items || items.length === 0) return null;
    // Prefer saved sessions/mixes/patterns first, then latest track
    const priority = items.find(
      (it) => it.kind === 'session' || it.kind === 'mix' || it.kind === 'pattern'
    );
    return priority ?? items[0];
  }

  private applyVisualStudioState(persist = true): void {
    if (persist) {
      saveVisualStudioConfig(this.visualConfig);
    }
    applyVisualStudioToDom(this.container, this.visualConfig, this.activeTheme);
    this.webglStage?.setVisualParams({
      glow: this.visualConfig.glowIntensity,
      depth: this.visualConfig.stageDepth,
      animSpeed: this.visualConfig.animationSpeed,
      enabled: this.visualConfig.webglEnabled,
      accentAOverride: this.visualConfig.colors.deckAccentA
        ? hexToRgbTuple(this.visualConfig.colors.deckAccentA)
        : null,
      accentBOverride: this.visualConfig.colors.deckAccentB
        ? hexToRgbTuple(this.visualConfig.colors.deckAccentB)
        : null,
    });
    for (const c of this.canvasList) {
      c.lastSig = '';
    }
  }

  public toggleCommandSidebar(): void {
    if (this.commandSidebarOpen) this.closeCommandSidebar();
    else this.openCommandSidebar();
  }

  public openCommandSidebar(): void {
    this.commandSidebarOpen = true;
    this.renderCommandSidebar();
  }

  public closeCommandSidebar(): void {
    if (!this.commandSidebarOpen) return;
    this.commandSidebarOpen = false;
    const wrap = this.commandHost.querySelector<HTMLElement>('.sc-command-sidebar-wrap');
    if (wrap) {
      wrap.classList.remove('is-open');
      window.setTimeout(() => {
        if (!this.commandSidebarOpen) {
          this.commandHost.innerHTML = '';
        }
      }, 170);
    } else {
      this.commandHost.innerHTML = '';
    }
  }

  public openVisualStudio(tab: VisualStudioTab = this.visualStudioTab): void {
    this.visualStudioTab = tab;
    this.closeCommandSidebar();
    if (this.activeView === 'STUDIO') {
      this.renderActiveView();
    } else {
      this.setView('STUDIO');
    }
  }

  private renderCommandSidebar(): void {
    if (!this.commandSidebarOpen) {
      this.commandHost.innerHTML = '';
      return;
    }
    this.commandHost.innerHTML = renderCommandSidebarHTML({
      state: this.engine.state,
      activeView: this.activeView,
      activeTheme: this.activeTheme,
      visualConfig: this.visualConfig,
      recentItems: this.localCrate.state.items,
      midiConnected: this.midi.state.connected,
      lang: this.lang,
    });

    const backdrop = this.commandHost.querySelector<HTMLElement>('[data-cmd-backdrop="1"]');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeCommandSidebar();
    });
    this.commandHost.querySelector<HTMLElement>('[data-cmd-close="1"]')?.addEventListener('click', () => {
      this.closeCommandSidebar();
    });
    this.commandHost.querySelectorAll<HTMLElement>('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.dataset.cmd;
        if (cmd) this.executeStudioCommand(cmd);
      });
    });
  }

  private executeStudioCommand(cmd: string): void {
    const colonIdx = cmd.indexOf(':');
    const prefix = colonIdx >= 0 ? cmd.slice(0, colonIdx) : cmd;
    const arg = colonIdx >= 0 ? cmd.slice(colonIdx + 1) : '';

    switch (prefix) {
      case 'lang':
        this.toggleLanguage();
        return;
      case 'view':
        this.closeCommandSidebar();
        this.setView(arg as CockpitView);
        return;
      case 'drawer':
        this.closeCommandSidebar();
        if (this.activeView !== 'CONTROL') this.setView('CONTROL');
        this.openStudioDrawer(arg as StudioDrawerTab);
        return;
      case 'load':
        this.closeCommandSidebar();
        if (arg === 'A') this.fileInputA.click();
        else this.fileInputB.click();
        return;
      case 'deck':
        if (arg === 'sync-both') {
          this.engine.syncDeck('A');
          this.engine.syncDeck('B');
          this.showToast(
            this.t('Деки A и B синхронизированы по BPM', 'Deck A & B Beat Synced'),
            'green'
          );
        } else if (arg === 'tap') {
          const bpm = this.engine.tapTempo();
          this.showToast(`Tap Tempo · ${bpm.toFixed(1)} BPM`, 'cyan');
        }
        this.renderCommandSidebar();
        return;
      case 'mixer':
        if (arg === 'limiter') {
          this.engine.toggleMasterLimiter();
          this.showToast(
            this.engine.state.master.limiterEnabled
              ? this.t('Мастер-Лимитер ВКЛ', 'Master Limiter ON')
              : this.t('Мастер-Лимитер ВЫКЛ', 'Master Limiter Bypass'),
            'cyan'
          );
        } else if (arg === 'drive') {
          const nextDrive = this.engine.state.master.driveAmount > 0.25 ? 0.1 : 0.48;
          this.engine.setMasterDrive(nextDrive);
          this.showToast(
            `${this.t('Аналог Драйв', 'Analog Drive')} · ${Math.round(nextDrive * 100)}%`,
            'orange'
          );
        } else if (arg === 'reset') {
          this.engine.resetMasterBus();
          this.showToast(
            this.t('Мастер EQ и Лимитер сброшены в 0dB', 'Master EQ & Limiter reset'),
            'cyan'
          );
        }
        this.renderCommandSidebar();
        return;
      case 'fx':
        this.engine.triggerFx(arg as ActiveFxName);
        this.showToast(`FX · ${arg.toUpperCase()}`, 'violet');
        this.renderCommandSidebar();
        return;
      case 'stems':
        this.engine.setStemsDeck(arg as DeckId);
        this.closeCommandSidebar();
        if (this.activeView !== 'CONTROL') this.setView('CONTROL');
        this.openStudioDrawer('STEMS');
        return;
      case 'stems-solo': {
        const deck = this.engine.state.stemsDeck;
        this.engine.toggleStemSolo(deck, arg as StemKey);
        this.showToast(`Deck ${deck} ${arg.toUpperCase()} Solo`, 'violet');
        this.renderCommandSidebar();
        return;
      }
      case 'stems-preset': {
        const deck = this.engine.state.stemsDeck;
        if (arg === 'inst') {
          this.engine.toggleStemMute(deck, 'vocals');
          this.showToast(
            this.t(`Дека ${deck}: Минус (вокал убран)`, `Deck ${deck} Instrumental Toggle`),
            'cyan'
          );
        }
        this.renderCommandSidebar();
        return;
      }
      case 'studio':
        this.openVisualStudio((arg as VisualStudioTab) || 'THEMES');
        return;
      case 'spectrum':
        this.visualConfig.spectrumStyle = arg as HeroSpectrumStyle;
        this.applyVisualStudioState(true);
        this.showToast(`${this.t('Спектр', 'Spectrum')} · ${arg.toUpperCase()}`, 'cyan');
        this.renderCommandSidebar();
        return;
      case 'texture':
        this.visualConfig.surfaceTexture = arg as SurfaceTextureId;
        this.applyVisualStudioState(true);
        this.showToast(`Surface · ${getTextureLabel(this.visualConfig.surfaceTexture)}`, 'cyan');
        this.renderCommandSidebar();
        return;
      case 'theme':
        this.setTheme(arg as ThemeId);
        this.renderCommandSidebar();
        return;
      case 'backdrop':
        this.visualConfig.cinematicBackdropId = arg;
        this.applyVisualStudioState(true);
        this.showToast(this.t('Фон сцены обновлён', 'Cinematic backdrop updated'), 'cyan');
        this.renderCommandSidebar();
        return;
      case 'upload':
        if (arg === 'backdrop') this.fileInputBackdrop.click();
        else if (arg === 'cover-a') this.fileInputCoverA.click();
        else if (arg === 'cover-b') this.fileInputCoverB.click();
        return;
      case 'visual':
        if (arg === 'toggle-webgl') {
          this.visualConfig.webglEnabled = !this.visualConfig.webglEnabled;
          this.applyVisualStudioState(true);
          this.showToast(
            this.visualConfig.webglEnabled
              ? this.t('3D WebGL сцена включена', 'WebGL Stage Enabled')
              : this.t('Эко-режим 2D включён', 'Eco CSS/Canvas Mode Active'),
            'cyan'
          );
          this.renderCommandSidebar();
        } else if (arg === 'reset') {
          this.visualConfig = cloneDefaultConfig();
          this.applyVisualStudioState(true);
          this.showToast(
            this.t('Визуальные настройки сброшены', 'Graphics Studio restored to defaults'),
            'cyan'
          );
          if (this.activeView === 'CONTROL' || this.activeView === 'STUDIO') {
            this.renderActiveView();
          }
          this.renderCommandSidebar();
        }
        return;
      case 'library':
        this.crateSource = arg === 'DRIVE' ? 'DRIVE' : 'LOCAL';
        this.closeCommandSidebar();
        this.setView('DRIVE');
        return;
      case 'session':
        if (arg === 'save-quick') {
          const snapName = `ARTSS Set ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
          const payload = this.engine.exportSessionSnapshot(snapName);
          void this.localCrate.saveSession(payload).then(() => {
            this.showToast(
              this.t(`Сет «${snapName}» сохранён в Фонотеку`, `Saved "${snapName}" to Offline Crate`),
              'green'
            );
          });
        }
        return;
      case 'crate-open':
        this.closeCommandSidebar();
        void this.openCrateItemById(arg);
        return;
      case 'automix':
        if (this.activeView === 'MIXAUTO') {
          this.engine.setTrackTransitionStyle(
            this.engine.state.tenTrackSet.activeIndex,
            arg as MixAutoStyle
          );
          this.closeCommandSidebar();
          this.showToast(
            `${this.t('Стиль сведения', 'Blend Style')} · ${arg.replace('_', ' ')}`,
            'cyan'
          );
        } else {
          this.engine.setMixAutoStyle(arg as MixAutoStyle);
          this.closeCommandSidebar();
          if (this.activeView !== 'CONTROL') this.setView('CONTROL');
          this.openStudioDrawer('AUTO');
        }
        return;
      case 'tset':
        if (arg === 'toggle') {
          if (this.engine.state.tenTrackSet.isRunning) {
            this.engine.stopTenTrackSet();
            this.showToast(
              this.t('Авто-DJ Трекер (10 треков) остановлен', '10-Track Auto-DJ Set stopped'),
              'cyan'
            );
          } else {
            void this.engine.startTenTrackSet();
            this.showToast(
              this.t('Авто-DJ Трекер (10 треков) запущен', '10-Track Auto-DJ Set started'),
              'green'
            );
          }
          this.renderCommandSidebar();
        } else if (arg === 'next') {
          this.closeCommandSidebar();
          this.setView('MIXAUTO');
          void this.engine.triggerNextSetTransition();
          this.showToast(
            this.t('Запущен переход на следующий трек', 'Triggered next track transition'),
            'cyan'
          );
        } else if (arg === 'optimize') {
          if (this.engine.state.mixAuto.active) {
            this.showToast(
              this.t('Дождитесь завершения текущего перехода', 'Wait for current transition to finish'),
              'orange'
            );
          } else {
            this.engine.optimizeSetHarmonicOrder();
            this.showToast(
              this.t('10 треков выстроены по гармонии Камелот', '10 tracks sorted by Camelot harmony'),
              'green'
            );
          }
          this.renderCommandSidebar();
        } else if (arg === 'batch-upload') {
          this.closeCommandSidebar();
          this.fileInputSetBatch.click();
        }
        return;
      case 'settings':
        if (arg === 'midi') {
          this.closeCommandSidebar();
          this.showMidiModal = true;
          this.renderConfirmationModal();
        } else if (arg === 'record') {
          const wasRec = this.engine.state.recorder.isRecording;
          this.engine.toggleMasterRecording();
          this.showToast(
            wasRec
              ? this.t('Мастер WAV сохранён в Фонотеку', 'Master WAV saved to Crate')
              : this.t('Идёт запись Мастер WAV…', 'Recording Master WAV…'),
            wasRec ? 'green' : 'red'
          );
          this.renderCommandSidebar();
        } else if (arg === 'export-json') {
          const snap = this.engine.exportSessionSnapshot('ARTSS_Studio_Project');
          const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `ARTSS_Project_${Date.now()}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          this.showToast(this.t('Проект экспортирован в JSON', 'Exported Project JSON'), 'cyan');
        }
        return;
    }
  }

  private async openCrateItemById(id: string): Promise<void> {
    const found = this.localCrate.state.items.find((it) => it.id === id);
    if (!found) {
      this.setView('DRIVE');
      return;
    }
    if (found.kind === 'session') {
      const res = await this.localCrate.getItemWithBlob(id);
      if (!res) return;
      try {
        const parsed = JSON.parse(await res.blob.text()) as CockpitSessionPayload;
        this.engine.applySessionSnapshot(parsed);
        this.showToast(
          this.t(`Восстановлен сет «${found.name}»`, `Resumed project "${found.name}"`),
          'green'
        );
        this.renderActiveView();
      } catch {
        this.showToast(this.t('Не удалось загрузить сессию', 'Could not load saved session'), 'red');
      }
      return;
    }
    await this.handleLoadLocalCrateItem(id, 'A');
  }

  private async handleQuickLastProject(): Promise<void> {
    const latest = this.getLatestProjectMeta();
    if (!latest) {
      const snapName = `Studio Session ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const payload = this.engine.exportSessionSnapshot(snapName);
      await this.localCrate.saveSession(payload);
      this.showToast(`Saved "${snapName}" for quick access`, 'green');
      return;
    }
    await this.openCrateItemById(latest.id);
  }

  public setTheme(themeId: ThemeId): void {
    if (!THEMES[themeId]) return;
    this.activeTheme = themeId;
    saveTheme(themeId);
    this.container.dataset.theme = themeId;
    document.documentElement.dataset.theme = themeId;
    const def = THEMES[themeId];

    this.syncBackdropScrim();
    this.webglStage?.setTheme(themeId);
    this.applyVisualStudioState(false);
    if (this.themeDotEl) this.themeDotEl.style.borderColor = def.swatchAccentA;

    this.canvasMetricsDirty = true;
    for (const c of this.canvasList) {
      c.lastSig = '';
      c.w = 0;
    }

    this.container.querySelectorAll<HTMLElement>('[data-select-theme]').forEach((card) => {
      card.classList.toggle('is-active', card.dataset.selectTheme === themeId);
    });
    if (!this.suppressCloudProfileSync) {
      this.cloud.scheduleProfileSync({
        preferredSkin: this.edjSkin,
        preferredTheme: this.activeTheme,
        lang: this.lang,
      });
    }
    this.showToast(`${this.t('Тема', 'Theme')} · ${def.name}`, 'cyan');
  }

  public openStudioDrawer(tab: StudioDrawerTab = this.studioDrawerTab): void {
    this.studioDrawerTab = tab;
    this.studioDrawerOpen = true;
    this.renderStudioDrawer();
  }

  public closeStudioDrawer(): void {
    if (!this.studioDrawerOpen) return;
    this.studioDrawerOpen = false;
    const shell = this.drawerHost.querySelector<HTMLElement>('.sc-studio-drawer-wrap');
    if (shell) {
      shell.classList.remove('is-open');
      window.setTimeout(() => {
        if (!this.studioDrawerOpen) {
          this.drawerHost.innerHTML = '';
          this.rebuildDomCache();
        }
      }, 170);
    } else {
      this.drawerHost.innerHTML = '';
      this.rebuildDomCache();
    }
  }

  public async handleMiracleAutoSetLaunch(files?: File[]): Promise<void> {
    if (files && files.length > 0) {
      this.showToast(
        this.t(
          `✦ ЧУДО-СЕТ: анализ ${files.length} треков, подбор архитектуры Камелот + Энергия…`,
          `✦ MIRACLE AUTO-SET: analyzing ${files.length} tracks, building Camelot + Energy set architecture…`
        ),
        'cyan'
      );
      for (const f of files) {
        void this.localCrate.saveTrack(f, {
          format: f.name.split('.').pop()?.toUpperCase() || 'AUDIO',
          bpm: 124,
          key: '8A',
          duration: 180,
        });
      }
    }
    const res = await this.engine.architectAndLaunchAutoSet(files);
    this.container.querySelectorAll<HTMLElement>('[data-miracle-autoset]').forEach((btn) => {
      btn.classList.add('is-magic-live');
    });
    this.showToast(
      this.t(
        `✦ ЧУДО-МИКСЕР АКТИВЕН: ${res.trackCount} треков · ${res.currentTitleA} ⇄ ${res.currentTitleB} · ${res.avgBpm} BPM · Гармония ${res.harmonyScore}%`,
        `✦ MIRACLE MIXER LIVE: ${res.trackCount} tracks · ${res.currentTitleA} ⇄ ${res.currentTitleB} · ${res.avgBpm} BPM · Harmony ${res.harmonyScore}%`
      ),
      'cyan'
    );
    this.renderActiveView();
  }

  private ensureWebGLStage(pageId: PageBackdropId): void {
    if (this.webglStage || !this.webglBackdropHost) return;
    this.webglStage = new WebGLStudioStage(this.webglBackdropHost, this.activeTheme, pageId);
    window.addEventListener('resize', () => this.webglStage?.resize());
  }

  public setView(view: CockpitView): void {
    const prevIdx = Math.max(0, VIEWS.findIndex((v) => v.id === this.activeView));
    const nextIdx = Math.max(0, VIEWS.findIndex((v) => v.id === view));
    const dir = nextIdx >= prevIdx ? 1 : -1;

    this.activeView = view;
    this.container.dataset.page = view;
    document.documentElement.dataset.page = view.toLowerCase();
    if (this.studioDrawerOpen) {
      this.studioDrawerOpen = false;
      this.drawerHost.innerHTML = '';
    }

    // 1. Crossfade per-page architectural backdrop purely via compositor opacity
    const pageId = this.getActivePageBackdropId();
    this.container.querySelectorAll<HTMLElement>('[data-bg-page]').forEach((layer) => {
      layer.classList.toggle('is-active', layer.dataset.bgPage === pageId);
    });
    this.syncBackdropScrim();

    // 2. Lazily spin up WebGL only on non-CONTROL views
    if (view !== 'CONTROL') {
      this.ensureWebGLStage(pageId);
      this.webglStage?.setPage(pageId);
    }

    // 3. Glide top navigation rail & mount workspace
    this.renderTabs();
    this.renderActiveView();

    // 4. Instant 130ms directional GPU compositor entrance via WAAPI (zero offsetWidth reflow)
    const enteringEl = this.viewHost.firstElementChild as HTMLElement | null;
    this.activeViewAnim = runDirectionalPageTransition(
      enteringEl,
      dir >= 0 ? 1 : -1,
      this.activeViewAnim
    );
  }

  private renderActiveView(): void {
    const s = this.engine.state;
    this.lastStemsDeck = s.stemsDeck;
    this.lastFxCat = s.fxCategory;
    const ma = s.mixAuto;
    this.lastMixAutoStyle = `${ma.style}-${ma.transitionBars}-${ma.continuousMode ? 1 : 0}-${ma.autoRemixPreset}`;
    this.lastBuilderPageKey = `${s.builder.styleIndex}-${s.builder.stepCount}-${s.builder.activePage}-${s.builder.activeBank}-${s.builder.chainEnabled}-${s.builder.swingPercent}-${s.pads.viewMode}-${s.pads.fullVelocity}-${s.pads.overdubRecording}-${s.pads.noteRepeatRate}-${this.grooveSubTab}`;

    switch (this.activeView) {
      case 'CONTROL':
        this.renderControlView();
        break;
      case 'BUILDER':
        this.renderBuilderView();
        break;
      case 'SYNTH':
        this.renderSynthView();
        break;
      case 'WAVE':
        this.renderWaveFlowView();
        break;
      case 'MIX':
        this.renderMixStageView();
        break;
      case 'FX':
        this.renderFxStageView();
        break;
      case 'STEMS':
        this.renderStemsStageView();
        break;
      case 'MIXAUTO':
        this.renderTenTrackMixView();
        break;
      case 'DRIVE':
        this.renderDriveView();
        break;
      case 'STUDIO':
        this.renderVisualStudioView();
        break;
      default:
        this.renderControlView();
        break;
    }

    this.renderConfirmationModal();
    this.rebuildDomCache();
    this.bindSharedInteractions(this.viewHost);
    if (this.studioDrawerOpen) {
      this.renderStudioDrawer();
    }
    this.updateLiveVisuals();
  }

  private renderWaveFlowView(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const ma = s.mixAuto;
    const autoBtnLabel = ma.active ? `${ma.barsRemaining}B` : this.t('АВТО', 'AUTO');

    this.viewHost.innerHTML = `
      <section class="sc-pioneer-vert-stage sc-stage-full">
        <header class="sc-pioneer-vert-head">
          <div class="sc-pioneer-vert-deck sc-pioneer-vert-deck--a">
            <div class="sc-pioneer-vert-top">
              <span class="sc-deck-dot sc-deck-dot--a">A</span>
              <button type="button" class="sc-track-btn sc-wedj-track-btn" data-load-deck="A">
                <span class="sc-track-title" data-el="title-A">${escapeHtml(dA.title)}</span>
              </button>
              <span class="sc-time" data-el="rem-A">${formatTime(dA.duration - dA.currentTime, true)}</span>
            </div>
            <div class="sc-pioneer-vert-ctrls">
              <button type="button" class="sc-bpm-gesture-btn sc-bpm sc-bpm--a ${dA.isSync ? 'is-synced' : ''}" data-bpm-sync="A">
                <span data-el="bpm-A">${dA.bpm.toFixed(1)}</span> BPM
              </button>
              <button type="button" class="sc-pioneer-mini-btn sc-pioneer-mini-btn--a ${dA.isPlaying ? 'is-playing' : ''}" data-action="play-A" data-el="play-A" data-brake-hold="A">
                ${dA.isPlaying ? this.t('ПАУЗА', 'PAUSE') : this.t('СТАРТ', 'PLAY')}
              </button>
              <button type="button" class="sc-pioneer-mini-btn ${dA.isSync ? 'is-synced' : ''}" data-action="sync-A" data-el="sync-A">SYNC</button>
            </div>
          </div>

          <div class="sc-pioneer-vert-center">
            <button type="button" class="sc-top-miracle-btn ${s.tenTrackSet.isRunning || ma.active ? 'is-magic-live' : ''}" data-miracle-autoset="1">
              <span class="sc-top-miracle-spark">✦</span>
              <span>${this.t('ЧУДО-СЕТ', 'AUTO-SET')}</span>
            </button>
            <button type="button" class="sc-wedj-auto-btn ${ma.active ? 'is-live' : ''}" data-action="toggle-mixauto" data-el="ctrl-auto-btn">
              <span class="sc-autopilot-prog" data-el="ctrl-auto-prog"></span>
              <span class="sc-autopilot-lbl" data-el="ctrl-auto-lbl">${autoBtnLabel}</span>
            </button>
          </div>

          <div class="sc-pioneer-vert-deck sc-pioneer-vert-deck--b">
            <div class="sc-pioneer-vert-top">
              <span class="sc-deck-dot sc-deck-dot--b">B</span>
              <button type="button" class="sc-track-btn sc-wedj-track-btn" data-load-deck="B">
                <span class="sc-track-title" data-el="title-B">${escapeHtml(dB.title)}</span>
              </button>
              <span class="sc-time" data-el="rem-B">${formatTime(dB.duration - dB.currentTime, true)}</span>
            </div>
            <div class="sc-pioneer-vert-ctrls">
              <button type="button" class="sc-bpm-gesture-btn sc-bpm sc-bpm--b ${dB.isSync ? 'is-synced' : ''}" data-bpm-sync="B">
                <span data-el="bpm-B">${dB.bpm.toFixed(1)}</span> BPM
              </button>
              <button type="button" class="sc-pioneer-mini-btn sc-pioneer-mini-btn--b ${dB.isPlaying ? 'is-playing' : ''}" data-action="play-B" data-el="play-B" data-brake-hold="B">
                ${dB.isPlaying ? this.t('ПАУЗА', 'PAUSE') : this.t('СТАРТ', 'PLAY')}
              </button>
              <button type="button" class="sc-pioneer-mini-btn ${dB.isSync ? 'is-synced' : ''}" data-action="sync-B" data-el="sync-B">SYNC</button>
            </div>
          </div>
        </header>

        <div class="sc-pioneer-vert-canvas-wrap" data-vscrub="1">
          <canvas class="sc-pioneer-vert-canvas" data-canvas="flow-vertical"></canvas>
        </div>
      </section>
    `;
  }

  private renderMixStageView(): void {
    this.viewHost.innerHTML = `
      <section class="sc-stage-card-view">
        ${this.renderMixInnerHTML()}
      </section>
    `;
  }

  private renderFxStageView(): void {
    this.viewHost.innerHTML = `
      <section class="sc-stage-card-view">
        ${this.renderFxInnerHTML()}
      </section>
    `;
  }

  private renderStemsStageView(): void {
    this.viewHost.innerHTML = `
      <section class="sc-stage-card-view">
        ${this.renderStemsInnerHTML()}
      </section>
    `;
  }

  private renderStudioDrawer(): void {
    if (!this.studioDrawerOpen) {
      this.drawerHost.innerHTML = '';
      return;
    }

    const tabs: { id: StudioDrawerTab; label: string }[] = [
      { id: 'PADS', label: this.t('Пэды и Лупы', 'Remix Pads') },
      { id: 'AUTO', label: this.t('Авто-Сведение', 'Auto-Pilot') },
      { id: 'MIX', label: this.t('Микшер и EQ', 'Mixer & EQ') },
      { id: 'STEMS', label: this.t('Стемы', 'Stems') },
      { id: 'FX', label: this.t('Эффекты', 'FX Pad') },
      { id: 'PRO', label: this.t('Про-Деки', 'Pro Deck') },
    ];

    let bodyHtml = '';
    if (this.studioDrawerTab === 'PADS') bodyHtml = this.renderRemixPadsDrawerHTML();
    else if (this.studioDrawerTab === 'MIX') bodyHtml = this.renderMixInnerHTML();
    else if (this.studioDrawerTab === 'FX') bodyHtml = this.renderFxInnerHTML();
    else if (this.studioDrawerTab === 'STEMS') bodyHtml = this.renderStemsInnerHTML();
    else if (this.studioDrawerTab === 'AUTO') bodyHtml = this.renderMixAutoInnerHTML();
    else bodyHtml = this.renderProDeckInnerHTML();

    const wasAlreadyOpen = Boolean(this.drawerHost.querySelector('.sc-studio-drawer-wrap.is-open'));
    const isRec = this.engine.state.recorder.isRecording;
    const recLabel = isRec ? formatTime(this.engine.state.recorder.durationSec) : 'REC WAV';

    this.drawerHost.innerHTML = `
      <div class="sc-studio-drawer-wrap ${wasAlreadyOpen ? 'is-open' : ''}" data-drawer-backdrop="1">
        <aside class="sc-studio-drawer" role="dialog" aria-modal="true" aria-label="Studio DSP Drawer">
          <div class="sc-drawer-grab" aria-hidden="true"><span></span></div>
          <header class="sc-drawer-header">
            <div class="sc-drawer-tabs" role="tablist">
              ${tabs
                .map(
                  (t) => `
                <button type="button" class="sc-drawer-tab ${this.studioDrawerTab === t.id ? 'is-active' : ''}" data-drawer-tab="${t.id}">
                  ${t.label}
                </button>`
                )
                .join('')}
            </div>
            <div class="sc-drawer-header-right">
              <button type="button" class="sc-drawer-rec-btn ${isRec ? 'is-recording' : ''}" data-drawer-rec="1" data-el="drawer-rec-btn">
                <span class="sc-rec-dot"></span>
                <span data-el="drawer-rec-label">${recLabel}</span>
              </button>
              <button type="button" class="sc-drawer-midi-btn ${this.midi.state.connected ? 'is-connected' : ''}" data-drawer-midi="1">
                MIDI
              </button>
              <button type="button" class="sc-drawer-close" data-drawer-close="1" aria-label="Close Studio Drawer">✕</button>
            </div>
          </header>
          <div class="sc-drawer-body">
            ${bodyHtml}
          </div>
        </aside>
      </div>
    `;

    if (!wasAlreadyOpen) {
      requestAnimationFrame(() => {
        this.drawerHost.querySelector('.sc-studio-drawer-wrap')?.classList.add('is-open');
      });
    }

    this.drawerHost.querySelector<HTMLElement>('[data-drawer-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.closeStudioDrawer();
    });
    this.drawerHost.querySelector<HTMLElement>('[data-drawer-close]')?.addEventListener('click', () => {
      this.closeStudioDrawer();
    });
    this.drawerHost.querySelectorAll<HTMLElement>('[data-drawer-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.drawerTab as StudioDrawerTab;
        if (next && next !== this.studioDrawerTab) {
          this.studioDrawerTab = next;
          this.renderStudioDrawer();
        }
      });
    });
    this.drawerHost.querySelector<HTMLElement>('[data-drawer-rec]')?.addEventListener('click', () => {
      const wasRecording = this.engine.state.recorder.isRecording;
      this.engine.toggleMasterRecording();
      if (wasRecording) {
        this.showToast(
          this.t('Мастер WAV сохранён в Фонотеку', 'Master WAV saved in Crate'),
          'green'
        );
        this.closeStudioDrawer();
        this.setView('DRIVE');
      } else {
        this.showToast(
          this.t('Идёт запись Мастер WAV…', 'Recording lossless master WAV'),
          'red'
        );
        this.renderStudioDrawer();
      }
    });
    this.drawerHost.querySelector<HTMLElement>('[data-drawer-midi]')?.addEventListener('click', () => {
      this.showMidiModal = true;
      this.renderConfirmationModal();
    });

    this.rebuildDomCache();
    this.bindSharedInteractions(this.drawerHost);
    this.updateLiveVisuals();
  }

  // =========================================================================
  // O(1) DOM & CANVAS CACHE BUILDER (Zero querySelector calls in 120 FPS loop)
  // =========================================================================
  private queryActiveDom<T extends Element>(selector: string): T[] {
    const out: T[] = [];
    this.viewHost.querySelectorAll<T>(selector).forEach((el) => out.push(el));
    if (this.studioDrawerOpen && this.drawerHost) {
      this.drawerHost.querySelectorAll<T>(selector).forEach((el) => out.push(el));
    }
    return out;
  }

  private rebuildDomCache(): void {
    this.elMap.clear();
    this.elAllMap.clear();
    this.textCache.clear();
    this.classCache.clear();
    this.styleCache.clear();
    this.knobList = [];
    this.vuMap.clear();
    this.hvuMap.clear();
    this.stepCellByIndex.clear();
    this.padElByIndex.fill(null);
    this.padFlashCache.fill(-1);
    this.lastHighlightedStep = -1;
    this.canvasList = [];

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }

    this.queryActiveDom<HTMLElement>('[data-drum-pad]').forEach((el) => {
      const idx = Number(el.dataset.drumPad);
      if (idx >= 0 && idx < 16) {
        this.padElByIndex[idx] = el;
      }
    });

    this.queryActiveDom<HTMLElement>('[data-el]').forEach((el) => {
      const k = el.dataset.el!;
      if (!this.elMap.has(k)) {
        this.elMap.set(k, el);
      }
      const list = this.elAllMap.get(k);
      if (list) list.push(el);
      else this.elAllMap.set(k, [el]);
    });

    this.queryActiveDom<HTMLElement>('[data-knob]').forEach((el) => {
      const id = el.dataset.knob!;
      const valEl =
        this.drawerHost?.querySelector<HTMLElement>(`[data-knob-val="${id}"]`) ??
        this.viewHost.querySelector<HTMLElement>(`[data-knob-val="${id}"]`);
      this.knobList.push({
        id,
        el,
        arc: el.querySelector<SVGCircleElement>('.sc-knob-arc'),
        cap: el.querySelector<HTMLElement>('.sc-knob-cap'),
        valEl,
        lastNorm: -1,
      });
    });

    this.queryActiveDom<HTMLElement>('[data-vu]').forEach((ladder) => {
      const id = ladder.dataset.vu!;
      this.vuMap.set(id, {
        leds: Array.from(ladder.children) as HTMLElement[],
        lastLit: -1,
      });
    });

    this.queryActiveDom<HTMLElement>('[data-hvu]').forEach((bar) => {
      const id = bar.dataset.hvu!;
      this.hvuMap.set(id, {
        leds: Array.from(bar.children) as HTMLElement[],
        lastLit: -1,
      });
    });

    this.queryActiveDom<HTMLElement>('.sc-step-cell').forEach((cell) => {
      const step = Number(cell.dataset.step);
      const arr = this.stepCellByIndex.get(step);
      if (arr) arr.push(cell);
      else this.stepCellByIndex.set(step, [cell]);
    });

    this.canvasMetricsDirty = true;
    this.resizeObserver = new ResizeObserver(() => {
      this.canvasMetricsDirty = true;
    });

    if (this.viewHost) {
      this.resizeObserver.observe(this.viewHost);
    }

    this.queryActiveDom<HTMLCanvasElement>('[data-canvas]').forEach((canvas) => {
      const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true }) ?? canvas.getContext('2d');
      if (!ctx) return;
      const item: CachedCanvas = {
        key: canvas.dataset.canvas!,
        canvas,
        ctx,
        w: 0,
        h: 0,
        dpr: 1,
        spectrumGrad: null,
        lastSig: '',
      };
      this.syncCanvasMetrics(item);
      this.canvasList.push(item);
      if (canvas.parentElement) {
        this.resizeObserver?.observe(canvas.parentElement);
      }
    });
  }

  private syncCanvasMetrics(item: CachedCanvas): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(10, Math.floor(item.canvas.clientWidth));
    const h = Math.max(10, Math.floor(item.canvas.clientHeight));
    if (item.w === w && item.h === h && item.dpr === dpr) return;
    item.w = w;
    item.h = h;
    item.dpr = dpr;
    item.lastSig = '';
    item.canvas.width = Math.round(w * dpr);
    item.canvas.height = Math.round(h * dpr);
    item.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    item.ctx.imageSmoothingEnabled = true;

    // 7-Stop Signal Spectrum Rainbow Gradient from Visual DNA screenshot IMG_7318 / IMG_6863
    const grad = item.ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.0, '#FF3B30');
    grad.addColorStop(0.18, '#FF865C');
    grad.addColorStop(0.35, '#FACC15');
    grad.addColorStop(0.52, '#EC4899');
    grad.addColorStop(0.68, '#A786F8');
    grad.addColorStop(0.84, '#4ED8EB');
    grad.addColorStop(1.0, '#22C55E');
    item.spectrumGrad = grad;
  }

  // =========================================================================
  // VIEW 1: DECKS — Minimalist Pro Console + Live Audio Spectrum + Quick Project
  // =========================================================================
  private renderDeckProSamplesHTML(deckId: DeckId): string {
    const s = this.engine.state;
    const padState = s.samplePads[deckId];
    const lower = deckId.toLowerCase();
    const { pageItems, totalPages } = this.engine.getProSamplesForDeck(deckId);
    const activeLoopsCount = padState.activeLoopIds.length;

    const bankChipsHTML = PRO_SAMPLE_BANKS.map((b) => {
      const isActive = padState.bankId === b.id;
      return `
        <button type="button" class="sc-pro66-bank-btn ${isActive ? 'is-active' : ''}" data-pro66-bank="${deckId}:${b.id}" title="${this.lang === 'ru' ? b.labelRu : b.labelEn}">
          <span>${b.shortLabel}</span>
        </button>
      `;
    }).join('');

    const padsHTML = pageItems
      .map((item) => {
        const isLooping = padState.activeLoopIds.includes(item.id);
        const isJustHit =
          padState.lastTriggeredId === item.id &&
          performance.now() - padState.lastTriggeredAtMs < 650;
        const displayName = this.lang === 'ru' ? item.nameRu : item.name;
        const modeTag = isLooping
          ? this.t('ЛУП ВКЛ', 'LOOP ON')
          : padState.actionMode === 'LOAD_DECK'
            ? this.t('→ В ДЕКУ', '→ TO DECK')
            : padState.actionMode === 'LOOP'
              ? this.t('ЛУП', 'LOOP')
              : item.isVariation
                ? 'PRO +16'
                : `${item.durationSec.toFixed(1)}s`;
        return `
          <button
            type="button"
            class="sc-pro66-pad sc-pro66-pad--${lower} ${isLooping ? 'is-looping' : ''} ${isJustHit ? 'is-hit' : ''} ${item.isVariation ? 'is-pro-var' : ''}"
            data-tactile-press="1"
            data-pro66-trigger="${deckId}:${item.id}"
            title="${displayName} · ${this.t('Тап = запуск · Shift+Тап или режим В ДЕКУ = загрузить на вертушку', 'Tap to trigger · Shift+Tap or TO DECK mode = load onto platter')}"
          >
            <div class="sc-pro66-pad-top">
              <span class="sc-pro66-code">${item.code}</span>
              <span class="sc-pro66-tag">${modeTag}</span>
            </div>
            <strong class="sc-pro66-name">${escapeHtml(displayName)}</strong>
          </button>
        `;
      })
      .join('');

    return `
      <section class="sc-pro66-bay sc-pro66-bay--${lower}" data-pro66-bay="${deckId}" aria-label="${this.t(`Сэмпл-пэды 66 звуков Деки ${deckId}`, `Deck ${deckId} 66-Sound Sample Pads`)}">
        <div class="sc-pro66-toolbar">
          <div class="sc-pro66-banks" role="tablist" aria-label="66 Sample Banks">
            ${bankChipsHTML}
          </div>
          <div class="sc-pro66-modes">
            <button type="button" class="sc-pro66-mode-btn ${padState.actionMode === 'TRIGGER' ? 'is-active' : ''}" data-pro66-mode="${deckId}:TRIGGER" title="${this.t('Режим одиночного удара (One-Shot)', 'One-Shot Trigger mode')}">${this.t('УДАР', 'HIT')}</button>
            <button type="button" class="sc-pro66-mode-btn ${padState.actionMode === 'LOOP' ? 'is-active' : ''}" data-pro66-mode="${deckId}:LOOP" title="${this.t('Режим синхронного зацикливания под BPM деки', 'BPM-Synced Loop latch mode')}">${this.t('ЛУП', 'LOOP')}</button>
            <button type="button" class="sc-pro66-mode-btn ${padState.actionMode === 'LOAD_DECK' ? 'is-active' : ''}" data-pro66-mode="${deckId}:LOAD_DECK" title="${this.t('Загрузить выбранный сэмпл прямо на вертушку деки', 'Load tapped sample directly onto Deck platter')}">${this.t('В ДЕКУ', 'DECK')}</button>
            ${
              totalPages > 1
                ? `<button type="button" class="sc-pro66-page-btn" data-pro66-page="${deckId}" title="${this.t('Следующие сэмплы банка', 'Next page in bank')}">${padState.page + 1}/${totalPages}</button>`
                : ''
            }
            ${
              activeLoopsCount > 0
                ? `<button type="button" class="sc-pro66-stop-btn" data-pro66-stop="${deckId}" title="${this.t('Остановить все активные сэмпл-лупы деки', 'Stop all active sample loops on deck')}">■ ${activeLoopsCount}</button>`
                : ''
            }
          </div>
        </div>
        <div class="sc-pro66-grid">
          ${padsHTML}
        </div>
      </section>
    `;
  }

  private syncDeckProSampleBayDom(deckId: DeckId): void {
    const bays = this.viewHost.querySelectorAll<HTMLElement>(`[data-pro66-bay="${deckId}"]`);
    bays.forEach((bay) => {
      const parent = bay.parentElement;
      bay.outerHTML = this.renderDeckProSamplesHTML(deckId);
      if (parent) {
        this.bindProSamplePadInteractions(parent);
      }
    });
  }

  private bindProSamplePadInteractions(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-pro66-bank]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [deckRaw, bankRaw] = (btn.dataset.pro66Bank ?? '').split(':');
        const deck = deckRaw as DeckId;
        const bank = bankRaw as ProSampleBankId;
        if ((deck === 'A' || deck === 'B') && bank) {
          this.engine.setDeckSampleBank(deck, bank);
          this.syncDeckProSampleBayDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-pro66-mode]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [deckRaw, modeRaw] = (btn.dataset.pro66Mode ?? '').split(':');
        const deck = deckRaw as DeckId;
        const mode = modeRaw as ProSamplePadActionMode;
        if ((deck === 'A' || deck === 'B') && mode) {
          this.engine.setDeckSampleActionMode(deck, mode);
          this.syncDeckProSampleBayDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-pro66-page]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const deck = btn.dataset.pro66Page as DeckId;
        if (deck === 'A' || deck === 'B') {
          const curPage = this.engine.state.samplePads[deck].page;
          this.engine.setDeckSamplePage(deck, curPage + 1);
          this.syncDeckProSampleBayDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-pro66-stop]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const deck = btn.dataset.pro66Stop as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.engine.stopAllDeckSampleLoops(deck);
          this.syncDeckProSampleBayDom(deck);
          this.showToast(
            this.t(`Дека ${deck}: сэмпл-лупы остановлены`, `Deck ${deck}: sample loops stopped`),
            'cyan'
          );
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-pro66-sync]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const deck = btn.dataset.pro66Sync as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.engine.toggleDeckSampleBpmSync(deck);
          btn.classList.toggle('is-active', this.engine.state.samplePads[deck].bpmSync);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-pro66-ducker]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const deck = btn.dataset.pro66Ducker as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.engine.toggleDeckSampleDucker(deck);
          btn.classList.toggle('is-active', this.engine.state.samplePads[deck].duckerEnabled);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-pro66-trigger]').forEach((btn) => {
      if (btn.dataset.pro66Bound === '1') return;
      btn.dataset.pro66Bound = '1';
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [deckRaw, sampleId] = (btn.dataset.pro66Trigger ?? '').split(':');
        const deck = deckRaw as DeckId;
        if ((deck === 'A' || deck === 'B') && sampleId) {
          const forceMode = e.shiftKey ? 'LOAD_DECK' : undefined;
          const modeUsed = forceMode ?? this.engine.state.samplePads[deck].actionMode;
          btn.classList.add('is-hit');
          void this.engine.triggerDeckProSample(deck, sampleId, forceMode).then(() => {
            this.syncDeckProSampleBayDom(deck);
            if (modeUsed === 'LOAD_DECK') {
              const sample = PRO_SAMPLE_LIBRARY_66.find((s) => s.id === sampleId);
              if (sample) {
                this.showToast(
                  this.t(
                    `Дека ${deck}: загружен ${sample.code} · ${sample.nameRu}`,
                    `Deck ${deck}: loaded ${sample.code} · ${sample.name}`
                  ),
                  deck === 'A' ? 'cyan' : 'orange'
                );
              }
            }
          });
        }
      });
    });
  }

  private setEdjSkin(
    skin: 'cyber-milk' | 'warm-milk' | 'gold-vinyl' | 'chrome-v4' | 'diamond-mint'
  ): void {
    this.edjSkin = skin;
    try {
      localStorage.setItem('artss_edj_skin', skin);
    } catch {
      // ignore
    }
    this.container.dataset.edjSkin = skin;
    document.documentElement.dataset.edjSkin = skin;
    const targetTheme: ThemeId = skin === 'warm-milk' ? 'daylight' : 'obsidian';
    if (this.activeTheme !== targetTheme) {
      this.setTheme(targetTheme);
    }
    this.overviewWaveCache.A.sig = '';
    this.overviewWaveCache.B.sig = '';
    this.viewHost.querySelectorAll<HTMLElement>('[data-edj-skin]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.edjSkin === skin);
    });
    const layout = this.viewHost.querySelector<HTMLElement>('.sc-edj-console');
    if (layout) layout.dataset.edjSkin = skin;
    const names: Record<typeof skin, string> = {
      'cyber-milk': this.t('Неон-Бирюза · Молочный', 'Cyber Milk Neon'),
      'warm-milk': this.t('Тёплый Молочный Light', 'Warm Milk Light'),
      'gold-vinyl': this.t('24K Золотой Винил', '24K Gold Vinyl'),
      'chrome-v4': this.t('Хром V4 · Студийный Титан', 'Chrome V4 Titanium'),
      'diamond-mint': this.t('Чёрный Алмаз · Мята', 'Black Diamond Mint'),
    };
    if (!this.suppressCloudProfileSync) {
      this.cloud.scheduleProfileSync({
        preferredSkin: skin,
        preferredTheme: this.activeTheme,
        lang: this.lang,
      });
    }
    this.showToast(`${this.t('Скин пульта', 'Deck Skin')}: ${names[skin]}`, 'cyan');
  }

  private cycleEdjSkin(): void {
    const order: Array<'cyber-milk' | 'warm-milk' | 'gold-vinyl' | 'chrome-v4' | 'diamond-mint'> = [
      'cyber-milk',
      'warm-milk',
      'gold-vinyl',
      'chrome-v4',
      'diamond-mint',
    ];
    const idx = order.indexOf(this.edjSkin);
    const next = order[(idx + 1) % order.length];
    this.setEdjSkin(next);
  }

  private setEdjMenuOpen(open: boolean): void {
    this.edjMenuOpen = open;
    const overlay = this.viewHost.querySelector<HTMLElement>('[data-el="edj-menu-overlay"]');
    if (overlay) {
      overlay.classList.toggle('is-open', open);
      overlay.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    const btn = this.viewHost.querySelector<HTMLElement>('[data-el="edj-menu-btn"]');
    if (btn) btn.classList.toggle('is-active', open);
    if (open) {
      this.syncEdjCloudStrip();
    }
  }

  private renderEdjCloudStripHTML(): string {
    const cs = this.cloud.state;
    if (!cs.user) {
      return `
        <div class="sc-edj-cloud-bar" data-el="edj-cloud-strip">
          <div class="sc-edj-cloud-row">
            <span class="sc-edj-cloud-title">${this.t('Облако ARTSS · Сессии и скины', 'ARTSS Cloud · Sessions & Skins')}</span>
            <button type="button" class="sc-edj-hub-btn sc-edj-hub-btn--cyan" data-cloud-signin="1" ${cs.isBusy ? 'disabled' : ''}>
              ${cs.isBusy ? '...' : this.t('Войти через Google', 'Sign in with Google')}
            </button>
          </div>
        </div>
      `;
    }

    const userName = escapeHtml(
      cs.user.displayName || cs.user.email?.split('@')[0] || 'ARTSS DJ'
    );
    const sessionChips = cs.sessions
      .slice(0, 8)
      .map(
        (sess: CloudStudioSession) => `
          <span class="sc-edj-cloud-chip">
            <button type="button" class="sc-edj-cloud-chip-load" data-cloud-load-session="${escapeHtml(sess.id)}" title="${escapeHtml(`${sess.deckATitle} / ${sess.deckBTitle}`)}">
              ◎ ${escapeHtml(sess.name)} · ${Math.round(sess.deckABpm)}/${Math.round(sess.deckBBpm)}
            </button>
            <button type="button" class="sc-edj-cloud-chip-del" data-cloud-del-session="${escapeHtml(sess.id)}" aria-label="Delete session">×</button>
          </span>
        `
      )
      .join('');

    return `
      <div class="sc-edj-cloud-bar" data-el="edj-cloud-strip">
        <div class="sc-edj-cloud-row">
          <span class="sc-edj-cloud-title">${userName}</span>
          <div class="sc-edj-cloud-actions">
            <button type="button" class="sc-edj-hub-btn sc-edj-hub-btn--cyan" data-cloud-save-session="1" ${cs.isBusy ? 'disabled' : ''}>
              + ${this.t('Сохранить сессию', 'Save Session')}
            </button>
            <button type="button" class="sc-edj-hub-btn" data-cloud-signout="1" ${cs.isBusy ? 'disabled' : ''}>
              ${this.t('Выйти', 'Sign Out')}
            </button>
          </div>
        </div>
        ${sessionChips ? `<div class="sc-edj-cloud-list">${sessionChips}</div>` : ''}
      </div>
    `;
  }

  private syncEdjCloudStrip(): void {
    const existing = this.viewHost.querySelector<HTMLElement>('[data-el="edj-cloud-strip"]');
    if (!existing) return;
    const tpl = document.createElement('template');
    tpl.innerHTML = this.renderEdjCloudStripHTML().trim();
    const next = tpl.content.firstElementChild as HTMLElement | null;
    if (!next) return;
    existing.replaceWith(next);
    this.bindCloudStripHandlers(next);
  }

  private bindCloudStripHandlers(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-cloud-signin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.cloud
          .signIn()
          .then((user) => {
            if (user) {
              this.showToast(
                this.t(
                  `Вход выполнен: ${user.displayName || 'ARTSS DJ'}`,
                  `Signed in as ${user.displayName || 'ARTSS DJ'}`
                ),
                'green'
              );
            }
          })
          .catch(() => {
            this.showToast(
              this.t('Не удалось выполнить вход через Google', 'Google sign-in failed'),
              'orange'
            );
          });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-signout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.cloud.signOutUser().then(() => {
          this.showToast(this.t('Выход из аккаунта выполнен', 'Signed out'), 'cyan');
        });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-save-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = this.engine.state;
        const deckA = s.decks.A;
        const deckB = s.decks.B;
        const sessionLabel = `${deckA.title.slice(0, 18)} × ${deckB.title.slice(0, 18)}`;
        void this.cloud
          .saveStudioSession({
            name: sessionLabel,
            deckATitle: deckA.title,
            deckABpm: deckA.bpm,
            deckAKey: deckA.camelotKey || deckA.key || '8A',
            deckBTitle: deckB.title,
            deckBBpm: deckB.bpm,
            deckBKey: deckB.camelotKey || deckB.key || '8A',
            crossfader: s.crossfader,
            skin: this.edjSkin,
          })
          .then((saved) => {
            this.showToast(
              this.t(`Сессия сохранена: ${saved.name}`, `Session saved: ${saved.name}`),
              'green'
            );
          })
          .catch(() => {
            this.showToast(
              this.t('Не удалось сохранить сессию', 'Could not save session'),
              'orange'
            );
          });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-load-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.cloudLoadSession;
        if (!id) return;
        const sess = this.cloud.state.sessions.find((item) => item.id === id);
        if (!sess) return;
        this.engine.setCrossfader(sess.crossfader, true);
        if (sess.skin && sess.skin !== this.edjSkin) {
          this.setEdjSkin(sess.skin);
        }
        const deckA = this.engine.state.decks.A;
        const deckB = this.engine.state.decks.B;
        if (deckA.originalBpm > 0 && sess.deckABpm > 0) {
          const pctA = ((sess.deckABpm - deckA.originalBpm) / deckA.originalBpm) * 100;
          this.engine.setPitch('A', Math.max(-16, Math.min(16, Number(pctA.toFixed(1)))));
        }
        if (deckB.originalBpm > 0 && sess.deckBBpm > 0) {
          const pctB = ((sess.deckBBpm - deckB.originalBpm) / deckB.originalBpm) * 100;
          this.engine.setPitch('B', Math.max(-16, Math.min(16, Number(pctB.toFixed(1)))));
        }
        this.setEdjMenuOpen(false);
        this.showToast(
          this.t(`Загружена сессия: ${sess.name}`, `Loaded session: ${sess.name}`),
          'cyan'
        );
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-del-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.cloudDelSession;
        if (!id) return;
        void this.cloud.deleteStudioSession(id).then(() => {
          this.showToast(this.t('Сессия удалена', 'Session deleted'), 'cyan');
        });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-save-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = this.engine.state.builder;
        const styleName = BUILDER_STYLES[b.styleIndex]?.name || 'Custom Groove';
        void this.cloud
          .saveDrumPreset({
            name: `${styleName} ${b.stepCount}st`,
            styleIndex: b.styleIndex,
            stepCount: b.stepCount,
            swingPercent: b.swingPercent,
            routedToA: b.routedToA,
            routedToB: b.routedToB,
            pattern: b.pattern,
          })
          .then((saved) => {
            this.showToast(
              this.t(`Паттерн сохранён: ${saved.name}`, `Pattern saved: ${saved.name}`),
              'green'
            );
          })
          .catch(() => {
            this.showToast(
              this.t('Не удалось сохранить паттерн', 'Could not save pattern'),
              'orange'
            );
          });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-load-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.cloudLoadPreset;
        if (!id) return;
        const pr = this.cloud.state.presets.find((item) => item.id === id);
        if (!pr) return;
        this.engine.applyBuilderPreset({
          version: 1,
          type: 'builder_preset',
          name: pr.name,
          styleIndex: pr.styleIndex,
          stepCount: pr.stepCount,
          pattern: [pr.lane0, pr.lane1, pr.lane2, pr.lane3, pr.lane4],
          routedToA: pr.routedToA,
          routedToB: pr.routedToB,
          createdAt: new Date().toISOString(),
        });
        this.engine.setBuilderSwing(pr.swingPercent);
        this.setEdjMenuOpen(false);
        this.showToast(
          this.t(`Загружен ритм: ${pr.name}`, `Loaded pattern: ${pr.name}`),
          'green'
        );
      });
    });

    root.querySelectorAll<HTMLElement>('[data-cloud-del-preset]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.cloudDelPreset;
        if (!id) return;
        void this.cloud.deleteDrumPreset(id).then(() => {
          this.showToast(this.t('Паттерн удалён', 'Pattern deleted'), 'cyan');
        });
      });
    });
  }

  private renderEdjMenuHubHTML(): string {
    const s = this.engine.state;
    const rec = s.recorder;
    const hasWav = Boolean(rec.lastRecordingUrl && rec.lastRecordingBlob);
    const set = s.tenTrackSet;
    const skins: Array<{
      id: 'cyber-milk' | 'warm-milk' | 'gold-vinyl' | 'chrome-v4' | 'diamond-mint';
      name: string;
      swatch: string;
    }> = [
      {
        id: 'cyber-milk',
        name: this.t('Неон', 'Cyber'),
        swatch: 'conic-gradient(from 40deg, #07131e 0deg, #2ce8f5 110deg, #40f2d0 210deg, #a8ff5e 300deg, #07131e 360deg)',
      },
      {
        id: 'warm-milk',
        name: this.t('Молоко', 'Milk'),
        swatch: 'radial-gradient(circle at 38% 35%, #ffffff 0%, #f3ede2 52%, #19202a 56%, #0b0e13 100%)',
      },
      {
        id: 'gold-vinyl',
        name: this.t('24K Золото', 'Gold'),
        swatch: 'conic-gradient(from 20deg, #7d5714, #f2c14e, #fff2bf, #9a6c1b, #e7b544, #7d5714)',
      },
      {
        id: 'chrome-v4',
        name: this.t('Хром V4', 'Chrome'),
        swatch: 'conic-gradient(from 30deg, #434b56, #eef2f6, #7a8594, #d4dce6, #2d343d, #434b56)',
      },
      {
        id: 'diamond-mint',
        name: this.t('Алмаз', 'Mint'),
        swatch: 'conic-gradient(from 0deg, #0a1014, #40f2b5, #0e191e, #2ce8f5, #0a1014)',
      },
    ];

    return `
      <div class="sc-edj-menu-overlay ${this.edjMenuOpen ? 'is-open' : ''}" data-el="edj-menu-overlay" aria-hidden="${this.edjMenuOpen ? 'false' : 'true'}">
        <div class="sc-edj-menu-backdrop" data-edj-menu-close="1"></div>
        <div class="sc-edj-menu-panel" role="dialog" aria-label="ARTSS DJ Menu Hub">
          <div class="sc-edj-menu-head">
            <div class="sc-edj-menu-brand">
              <span class="sc-edj-menu-logo">ARTSS</span>
              <span class="sc-edj-menu-sub">${this.t('ЕДИНЫЙ DJ-ПУЛЬТ · 5 СКИНОВ · 120 FPS', 'UNIFIED DJ CONSOLE · 5 SKINS · 120 FPS')}</span>
            </div>
            <button type="button" class="sc-edj-menu-close" data-edj-menu-close="1" aria-label="Close Menu">×</button>
          </div>

          <!-- CLEAN 3-CARD PRO DJ LAUNCHER (ZERO BLOAT) -->
          <div class="sc-edj-menu-hub-body">
            <div class="sc-edj-visual-cards">
              <!-- CARD 1: CORAL — SAMPLE PACKS -->
              <section class="sc-edj-vcard sc-edj-vcard--coral">
                <div class="sc-edj-vcard-top">
                  <span class="sc-edj-vcard-glyph" aria-hidden="true">⚡</span>
                  <span class="sc-edj-vcard-meta">66 PRO</span>
                </div>
                <h3 class="sc-edj-vcard-title">${this.t('Сэмплы и Стемы', 'Samples & Stems')}</h3>
                <p class="sc-edj-vcard-desc">${this.t('Быстрые пэды 2×2 / 4×2 и живое разделение стемов.', 'Instant 2×2 / 4×2 one-shot pads & live stems.')}</p>
                <div class="sc-edj-vcard-actions">
                  <button type="button" class="sc-edj-vbtn sc-edj-vbtn--solid" data-wedj-tab="A:SAMPLES" data-edj-menu-close="1">${this.t('Дека A', 'Deck A')}</button>
                  <button type="button" class="sc-edj-vbtn sc-edj-vbtn--solid" data-wedj-tab="B:SAMPLES" data-edj-menu-close="1">${this.t('Дека B', 'Deck B')}</button>
                </div>
              </section>

              <!-- CARD 2: ELECTRIC BLUE — 5 LIVE HARDWARE SKINS -->
              <section class="sc-edj-vcard sc-edj-vcard--cobalt">
                <div class="sc-edj-vcard-top">
                  <span class="sc-edj-vcard-glyph" aria-hidden="true">◎</span>
                  <span class="sc-edj-vcard-meta">5 SKINS</span>
                </div>
                <h3 class="sc-edj-vcard-title">${this.t('Скины пульта', 'Hardware Skins')}</h3>
                <div class="sc-edj-skin-orbs">
                  ${skins
                    .map(
                      (sk) => `
                    <button type="button" class="sc-edj-skin-orb ${this.edjSkin === sk.id ? 'is-active' : ''}" data-edj-skin="${sk.id}" title="${sk.name}">
                      <span class="sc-edj-skin-disc" style="background:${sk.swatch}"></span>
                      <span class="sc-edj-skin-lbl">${sk.name}</span>
                    </button>`
                    )
                    .join('')}
                </div>
              </section>

              <!-- CARD 3: VIOLET-GOLD — MIRACLE AUTOMIX (5+ TRACKS) -->
              <section class="sc-edj-vcard sc-edj-vcard--violet">
                <div class="sc-edj-vcard-top">
                  <span class="sc-edj-vcard-glyph" aria-hidden="true">✦</span>
                  <span class="sc-edj-vcard-meta">${set.tracks.length} TRK</span>
                </div>
                <h3 class="sc-edj-vcard-title">${this.t('Автомикс-сет', 'Miracle Auto-Set')}</h3>
                <p class="sc-edj-vcard-desc">${this.t('Гармоническая сводка, подбор BPM и переходы на 5+ треков.', 'Harmonic BPM matching & seamless transitions for 5+ tracks.')}</p>
                <div class="sc-edj-vcard-actions">
                  <button type="button" class="sc-edj-vbtn sc-edj-vbtn--gold" data-miracle-autoset="1" data-edj-menu-close="1">
                    ${set.isRunning ? this.t('След. переход', 'Next Blend') : this.t('✦ Запустить', '✦ Launch')}
                  </button>
                  <button type="button" class="sc-edj-vbtn" data-add-set-tracks="1" data-edj-menu-close="1">+ 5+ TRK</button>
                  <button type="button" class="sc-edj-vbtn" data-open-view="MIXAUTO" data-edj-menu-close="1">${this.t('Сет-лист', 'Timeline')}</button>
                </div>
              </section>
            </div>

            ${this.renderEdjCloudStripHTML()}

            <!-- BOTTOM ACTION BAR -->
            <div class="sc-edj-menu-foot">
              <div class="sc-edj-menu-foot-left">
                <button type="button" class="sc-edj-hub-btn" data-open-view="WAVE" data-edj-menu-close="1">${this.t('Волны', 'Waves')}</button>
                <button type="button" class="sc-edj-hub-btn" data-open-view="MIX" data-edj-menu-close="1">${this.t('Микшер', 'Mixer')}</button>
                <button type="button" class="sc-edj-hub-btn" data-open-view="FX" data-edj-menu-close="1">${this.t('FX & Delay', 'FX & Delay')}</button>
                <button type="button" class="sc-edj-hub-btn" data-open-view="STEMS" data-edj-menu-close="1">${this.t('Стемы', 'Stems')}</button>
                <button type="button" class="sc-edj-hub-btn" data-open-view="DRIVE" data-edj-menu-close="1">${this.t('Треки', 'Crate')}</button>
                <button type="button" class="sc-edj-hub-btn" data-open-view="STUDIO" data-edj-menu-close="1">⚙ ${this.t('Темы', 'Studio')}</button>
              </div>
              <div class="sc-edj-menu-foot-right">
                <button type="button" class="sc-edj-hub-btn" data-menu-lang="1">${this.lang.toUpperCase()}</button>
                <button type="button" class="sc-edj-hub-btn" data-menu-theme="1">${THEMES[this.activeTheme].isLight ? '☀' : '☾'}</button>
                <button type="button" class="sc-edj-hub-btn sc-edj-hub-btn--rec ${rec.isRecording ? 'is-recording' : ''}" data-wedj-rec="1" data-el="wedj-rec-btn">
                  <span class="sc-edj-rec-pill-dot" aria-hidden="true"></span>
                  <span data-el="wedj-rec-lbl">${rec.isRecording ? formatTime(rec.durationSec) : this.t('Запись WAV', 'REC WAV')}</span>
                </button>
                <button type="button" class="sc-edj-hub-btn sc-edj-hub-exp ${hasWav ? 'is-ready' : ''}" data-wedj-dl-wav="1" data-el="wedj-dl-wav-btn">⬇ WAV</button>
                <button type="button" class="sc-edj-hub-btn sc-edj-hub-exp ${hasWav ? 'is-ready' : ''}" data-wedj-drive-wav="1" data-el="wedj-drive-wav-btn">☁ DRIVE</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderDeckInlineSheetHTML(deckId: DeckId): string {
    const tab = this.deckInlineTab[deckId];
    if (!tab) return '';
    const s = this.engine.state;
    const d = s.decks[deckId];
    const stemsState = s.stems[deckId];
    const lower = deckId.toLowerCase();

    let bodyHTML = '';
    let titleText = `${this.t('ДЕКА', 'DECK')} ${deckId} · ${tab}`;

    const modeSwitcherHTML = `
      <div class="sc-edj-mode-switcher" aria-label="Quick Deck Mode">
        <button type="button" class="sc-edj-msw-btn ${tab === 'FX' ? 'is-active' : ''}" data-wedj-tab="${deckId}:FX" title="FX & Delay">FX</button>
        <button type="button" class="sc-edj-msw-btn ${tab === 'LOOP' ? 'is-active' : ''}" data-wedj-tab="${deckId}:LOOP" title="Loop Clamps">LOOP</button>
        <button type="button" class="sc-edj-msw-btn ${tab === 'EQ' ? 'is-active' : ''}" data-wedj-tab="${deckId}:EQ" title="EQ">EQ</button>
        <button type="button" class="sc-edj-msw-btn ${tab === 'STEMS' ? 'is-active' : ''}" data-wedj-tab="${deckId}:STEMS" title="Stems">STEMS</button>
        <button type="button" class="sc-edj-msw-btn ${tab === 'CUES' ? 'is-active' : ''}" data-wedj-tab="${deckId}:CUES" title="Hot Cues">CUES</button>
      </div>
    `;

    if (tab === 'SAMPLES') {
      const padState = s.samplePads[deckId];
      const { pageItems, totalPages } = this.engine.getProSamplesForDeck(deckId);
      const bank = PRO_SAMPLE_BANKS.find((b) => b.id === padState.bankId) ?? PRO_SAMPLE_BANKS[0];
      const bankLabel = this.lang === 'ru' ? bank.labelRu : bank.labelEn;
      const is8 = this.edjSamplerGrid8[deckId];
      const padCount = is8 ? 8 : 4;
      const glowPads = pageItems.slice(0, padCount);
      const volPct = Math.round(Math.max(0, Math.min(1, this.edjSamplerBaseVol[deckId])) * 100);
      const padColors = ['cyan', 'coral', 'lime', 'mint', 'sky', 'gold', 'magenta', 'lime'];
      const xfLinked = this.edjSamplerXfLink[deckId];
      titleText = bankLabel;
      bodyHTML = `
        <div class="sc-edj-samp-shell">
          <div class="sc-edj-samp-topbar">
            <button type="button" class="sc-edj-samp-bank-btn" data-edj-samp-cycle="${deckId}" title="${this.t('Сменить пак сэмплов (66 PRO)', 'Switch Pro Sample Pack')}">
              <span>${escapeHtml(bankLabel)}</span>
              <span class="sc-edj-caret">▾</span>
            </button>
            <div class="sc-edj-samp-mini-tools">
              <button type="button" class="sc-edj-mini-key ${is8 ? 'is-active' : ''}" data-edj-samp-grid="${deckId}" title="${this.t('Переключить сетку 2×2 / 4×2', 'Toggle 2×2 / 4×2 Pad Grid')}">${is8 ? '4×2' : '2×2'}</button>
              ${totalPages > 1 ? `<button type="button" class="sc-edj-mini-key" data-pro66-page="${deckId}">${padState.page + 1}/${totalPages}</button>` : ''}
            </div>
          </div>

          <div class="sc-edj-samp-stage">
            <div class="sc-edj-glow-pad-grid ${is8 ? 'is-grid-8' : ''}">
              ${glowPads
                .map((item, idx) => {
                  const isLooping = padState.activeLoopIds.includes(item.id);
                  const colCls = padColors[idx % padColors.length];
                  return `
                    <button type="button" class="sc-edj-glow-pad sc-edj-glow-pad--${colCls} ${isLooping ? 'is-looping' : ''}" data-pro66-trigger="${deckId}:${item.id}" title="${escapeHtml(this.lang === 'ru' ? item.nameRu : item.name)}">
                      <span class="sc-edj-glow-pad-name">${escapeHtml(this.lang === 'ru' ? item.nameRu : item.name)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>

            <div class="sc-edj-samp-fader-col">
              <div class="sc-edj-vfader sc-edj-vfader--samp" data-edj-samp-vol="${deckId}" title="${this.t('Громкость сэмплера', 'Sampler Volume')}">
                <span class="sc-edj-vfader-ticks" aria-hidden="true"></span>
                <span class="sc-edj-vfader-slot" aria-hidden="true"></span>
                <span class="sc-edj-vfader-fill" data-el="edj-samp-fill-${deckId}" style="height:${volPct}%"></span>
                <span class="sc-edj-vfader-cap" data-el="edj-samp-cap-${deckId}" style="bottom:${(volPct * 0.86).toFixed(1)}%"></span>
              </div>
              <button type="button" class="sc-edj-mini-key ${padState.bpmSync ? 'is-active' : ''}" data-pro66-sync="${deckId}">SYNC</button>
            </div>
          </div>

          <div class="sc-edj-samp-xflink-row">
            <span class="sc-edj-xflink-lbl">${this.t('СВЯЗАТЬ СЭМПЛЕР С КРОССФЕЙДЕРОМ', 'LINK SAMPLER TO CROSSFADER')}</span>
            <button type="button" class="sc-edj-xflink-switch ${xfLinked ? 'is-on' : ''}" data-edj-samp-xflink="${deckId}" aria-pressed="${xfLinked ? 'true' : 'false'}">
              <span>${xfLinked ? 'ON' : 'OFF'}</span>
            </button>
          </div>
        </div>
      `;
    } else if (tab === 'LOOP') {
      // Authentic IMG_7450 2x3 Beat Clamp Grid + IN/OUT + Lock + Reset All FX + Bottom Mode Switcher
      const clampCells: Array<{ beats: number; label: string }> = [
        { beats: 4, label: '4' },
        { beats: 2, label: '2' },
        { beats: 0.5, label: '1/2' },
        { beats: 1, label: '1' },
        { beats: 0.25, label: '1/4' },
        { beats: 0.125, label: '1/8' },
      ];
      const locked = this.edjLoopLock[deckId];
      const hasIn = this.edjLoopInSec[deckId] !== null;
      titleText = this.t('ЛУП-ЗАЖИМЫ · ДЕРЖИ ИЛИ LOCK', 'LOOP CLAMPS · GLIDE OR LOCK');
      bodyHTML = `
        <div class="sc-edj-sheet-util">
          <button type="button" class="sc-edj-util-btn" data-edj-reset-all="${deckId}">${this.t('СБРОС FX', 'RESET FX')}</button>
          <button type="button" class="sc-edj-util-btn ${locked ? 'is-active' : ''}" data-edj-loop-lock="${deckId}">${locked ? '🔒 LOCK ON' : '🔓 LOCK'}</button>
        </div>
        <div class="sc-edj-loop-grid sc-edj-loop-grid--${lower}" data-edj-loop-grid="${deckId}">
          ${clampCells
            .map((cell) => {
              const isLatched = d.loopBeats === cell.beats;
              const isRolled = d.loopRollBeats === cell.beats;
              return `
                <button type="button" class="sc-edj-loop-cell ${isLatched ? 'is-active' : ''} ${isRolled ? 'is-roll' : ''}" data-edj-loop-cell="${deckId}:${cell.beats}" data-el="rpad-loop-${deckId}-${cell.beats}">
                  <strong>${cell.label}</strong>
                  <small>${isRolled ? this.t('ЗАЖИМ', 'CLAMP') : isLatched ? 'LOCK' : locked ? 'TAP' : 'HOLD'}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-edj-loop-inout">
          <button type="button" class="sc-edj-inout-btn ${hasIn ? 'is-armed' : ''}" data-tactile-press="1" data-edj-loop-in="${deckId}">IN ${hasIn ? '●' : ''}</button>
          <button type="button" class="sc-edj-inout-btn ${d.loopBeats > 0 ? 'is-active' : ''}" data-tactile-press="1" data-edj-loop-out="${deckId}">OUT</button>
          <button type="button" class="sc-edj-inout-btn sc-edj-inout-btn--half" data-tactile-press="1" data-action="loop-half-${deckId}">÷2</button>
          <button type="button" class="sc-edj-inout-btn sc-edj-inout-btn--half" data-tactile-press="1" data-action="loop-double-${deckId}">×2</button>
          <button type="button" class="sc-edj-inout-btn sc-edj-inout-btn--exit" data-tactile-press="1" data-edj-loop-exit="${deckId}">✕</button>
        </div>
        ${modeSwitcherHTML}
      `;
    } else if (tab === 'EQ') {
      // Authentic IMG_7455 / IMG_7453 4 Tall Calibrated Vertical Hardware Faders (LOW · MID · HIGH · GAIN)
      const bands: Array<{
        key: 'low' | 'mid' | 'high' | 'gain';
        label: string;
        db: number;
        killed: boolean;
      }> = [
        { key: 'low', label: 'LOW', db: d.eqLow, killed: d.killLow },
        { key: 'mid', label: 'MID', db: d.eqMid, killed: d.killMid },
        { key: 'high', label: 'HIGH', db: d.eqHigh, killed: d.killHigh },
        { key: 'gain', label: 'GAIN', db: d.gainDb, killed: false },
      ];
      titleText = this.t('3-ПОЛОСНЫЙ EQ + GAIN', '3-BAND EQ + GAIN');
      bodyHTML = `
        <div class="sc-edj-sheet-util">
          <button type="button" class="sc-edj-util-btn" data-eq-preset="${deckId}:bass">${this.t('БАС +6', 'BASS +6')}</button>
          <button type="button" class="sc-edj-util-btn" data-eq-preset="${deckId}:vocal">${this.t('ВОКАЛ', 'VOCAL')}</button>
          <button type="button" class="sc-edj-util-btn is-accent" data-eq-preset="${deckId}:flat">RESET 0dB</button>
        </div>
        <div class="sc-edj-eq-bank sc-edj-eq-bank--${lower}">
          ${bands
            .map((b) => {
              const norm = Math.max(0, Math.min(1, (b.db + 12) / 24));
              const fillH = Math.round(norm * 100);
              const capBot = (norm * 86).toFixed(1);
              return `
                <div class="sc-edj-eq-ch">
                  <span class="sc-edj-eq-db" data-el="edj-eq-val-${deckId}-${b.key}">${b.db >= 0 ? '+' : ''}${b.db.toFixed(1)} dB</span>
                  <div class="sc-edj-vfader sc-edj-vfader--eq sc-edj-vfader--${lower}" data-edj-eq-fader="${deckId}:${b.key}" title="${this.t('Тяните вверх/вниз · Двойной тап = 0 dB', 'Drag vertically · Double-tap = 0 dB')}">
                    <span class="sc-edj-vfader-ticks" aria-hidden="true"></span>
                    <span class="sc-edj-vfader-slot" aria-hidden="true"></span>
                    <span class="sc-edj-vfader-zero" aria-hidden="true"></span>
                    <span class="sc-edj-vfader-fill" data-el="edj-eq-fill-${deckId}-${b.key}" style="height:${fillH}%"></span>
                    <span class="sc-edj-vfader-cap" data-el="edj-eq-cap-${deckId}-${b.key}" style="bottom:${capBot}%"></span>
                  </div>
                  ${
                    b.key === 'gain'
                      ? `<span class="sc-edj-eq-lbl">${b.label}</span>`
                      : `<button type="button" class="sc-edj-eq-kill ${b.killed ? 'is-killed' : ''}" data-eq-kill-hold="${deckId}:${b.key}" data-el="kill-${b.key}-${deckId}" title="${this.t('Нажать = KILL полосы', 'Tap to KILL band')}">${b.label}</button>`
                  }
                </div>
              `;
            })
            .join('')}
        </div>
        ${modeSwitcherHTML}
      `;
    } else if (tab === 'FX') {
      const fxDefs: Array<{ id: ActiveFxName; label: string; sub: string }> = [
        { id: 'echo', label: 'DELAY', sub: 'ECHO' },
        { id: 'flanger', label: 'FLANGER', sub: 'SWEEP' },
        { id: 'phaser', label: 'PHASER', sub: 'JET' },
        { id: 'gate', label: 'GATE', sub: 'CHOP' },
        { id: 'crush', label: 'CRUSH', sub: 'BIT' },
        { id: 'riser', label: 'RISER', sub: 'BUILD' },
      ];
      const delta = d.filter - 0.5;
      const fltLeft = delta >= 0 ? 50 : 50 + delta * 100;
      const fltWidth = Math.abs(delta) * 100;
      titleText = this.t('DELAY / FX + ФИЛЬТР', 'DELAY / FX + COLOR FILTER');
      bodyHTML = `
        <div class="sc-edj-sheet-util">
          <button type="button" class="sc-edj-util-btn" data-edj-reset-all="${deckId}">${this.t('Сбросить FX', 'Reset FX')}</button>
          <button type="button" class="sc-edj-util-btn" data-open-view="FX">${this.t('XY-Пэд FX →', 'Full XY FX →')}</button>
        </div>
        <div class="sc-edj-fx-grid sc-edj-fx-grid--${lower}">
          ${fxDefs
            .map(
              ({ id, label, sub }) => `
              <button type="button" class="sc-edj-fx-cell ${s.activeFx === id ? 'is-active' : ''}" data-tactile-press="1" data-deck-fx="${id}" data-el="rpad-fx-${deckId}-${id}">
                <strong>${label}</strong>
                <small>${s.activeFx === id ? 'ON' : sub}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-edj-flt-row">
          <span class="sc-edj-flt-tag">LPF</span>
          <div class="sc-flt-bar sc-flt-bar--${lower} sc-edj-flt-bar" data-deck-filter-bar="${deckId}" title="${this.t('Сдвиг фильтра · Двойной тап = 0%', 'Drag Color Filter · Double-tap = flat')}">
            <span class="sc-flt-center" aria-hidden="true"></span>
            <span class="sc-flt-fill" data-el="flt-fill-${deckId}" style="left:${fltLeft.toFixed(1)}%;width:${fltWidth.toFixed(1)}%"></span>
          </div>
          <span class="sc-edj-flt-tag">HPF</span>
          <button type="button" class="sc-edj-mini-key" data-deck-flt-reset="${deckId}">0%</button>
        </div>
        ${modeSwitcherHTML}
      `;
    } else if (tab === 'STEMS') {
      const stemDefs: Array<{ key: StemKey; label: string }> = [
        { key: 'vocals', label: this.t('ВОКАЛ', 'VOCALS') },
        { key: 'drums', label: this.t('УДАРНЫЕ', 'DRUMS') },
        { key: 'bass', label: this.t('БАС', 'BASS') },
        { key: 'music', label: this.t('МЕЛОДИЯ', 'MELODY') },
      ];
      titleText = 'LIVE 4-STEMS';
      bodyHTML = `
        <div class="sc-edj-cue-grid">
          ${stemDefs
            .map(({ key, label }) => {
              const st = stemsState[key];
              const muted = st.mute || st.gainDb <= -23.5;
              return `
                <button type="button" class="sc-edj-cue-cell ${muted ? 'is-muted' : 'is-armed'} ${st.solo ? 'is-solo' : ''}" data-tactile-press="1" data-deck-stem="${deckId}:${key}" data-el="rpad-stem-${deckId}-${key}">
                  <strong>${label}</strong>
                  <small>${st.solo ? 'SOLO' : muted ? 'MUTE' : 'ON'}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-edj-sheet-foot">
          <button type="button" class="sc-edj-foot-btn" data-bass-swap="1">${this.t('БАС A⇄B', 'BASS SWAP')}</button>
          <button type="button" class="sc-edj-foot-btn sc-edj-foot-btn--accent" data-stems-reset="${deckId}">${this.t('ВСЕ ВКЛ', 'ALL ON')}</button>
        </div>
        ${modeSwitcherHTML}
      `;
    } else if (tab === 'CUES') {
      const cueColors = ['cyan', 'lime', 'gold', 'coral'];
      titleText = this.t('HOT CUES · ТАП = СТАВИТЬ / ДЕРЖИ = СБРОС', 'HOT CUES · TAP SET / HOLD CLEAR');
      bodyHTML = `
        <div class="sc-edj-cue-grid">
          ${[0, 1, 2, 3]
            .map((slot) => {
              const cueSec = d.hotCues[slot];
              const armed = cueSec !== null;
              return `
                <button type="button" class="sc-edj-cue-cell sc-edj-cue-cell--${cueColors[slot]} ${armed ? 'is-armed' : ''}" data-tactile-press="1" data-deck-cue="${deckId}:${slot}" data-el="rpad-cue-${deckId}-${slot}">
                  <strong>CUE ${slot + 1}</strong>
                  <small>${armed ? formatTime(cueSec!) : this.t('ПУСТО', 'SET')}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-edj-sheet-foot">
          <button type="button" class="sc-edj-foot-btn ${d.slipMode ? 'is-active' : ''}" data-action="slip-${deckId}" data-el="slip-${deckId}">SLIP</button>
          <button type="button" class="sc-edj-foot-btn" data-action="jump-back-${deckId}">−4B</button>
          <button type="button" class="sc-edj-foot-btn" data-action="jump-fwd-${deckId}">+4B</button>
        </div>
        ${modeSwitcherHTML}
      `;
    }

    return `
      <div class="sc-edj-sheet sc-edj-sheet--${lower} is-open" role="region" aria-label="Deck ${deckId} ${tab}">
        <div class="sc-edj-sheet-head">
          <span class="sc-edj-sheet-title">DECK ${deckId} · ${titleText}</span>
          <button type="button" class="sc-edj-sheet-close" data-wedj-sheet-close="${deckId}" aria-label="Close ${tab}">×</button>
        </div>
        <div class="sc-edj-sheet-body">${bodyHTML}</div>
      </div>
    `;
  }

  private toggleDeckInlineTab(deckId: DeckId, tab: Exclude<DeckInlineTab, null>): void {
    const nextTab = this.deckInlineTab[deckId] === tab ? null : tab;
    if (nextTab !== null && window.innerWidth <= 680) {
      const other: DeckId = deckId === 'A' ? 'B' : 'A';
      if (this.deckInlineTab[other] !== null) {
        this.deckInlineTab[other] = null;
        this.syncDeckInlineSheetDom(other);
      }
    }
    this.deckInlineTab[deckId] = nextTab;
    this.syncDeckInlineSheetDom(deckId);
  }

  private closeDeckInlineTab(deckId: DeckId): void {
    if (this.deckInlineTab[deckId] === null) return;
    this.deckInlineTab[deckId] = null;
    this.syncDeckInlineSheetDom(deckId);
  }

  private syncDeckInlineSheetDom(deckId: DeckId): void {
    const activeTab = this.deckInlineTab[deckId];
    const host = this.viewHost.querySelector<HTMLElement>(`[data-deck-sheet-host="${deckId}"]`);
    if (host) {
      host.innerHTML = this.renderDeckInlineSheetHTML(deckId);
      host.classList.toggle('is-open', activeTab !== null);
      if (activeTab !== null) {
        this.bindSharedInteractions(host);
      }
      this.rebuildDomCache();
    }
    const deckBay = this.viewHost.querySelector<HTMLElement>(`[data-edj-deck-bay="${deckId}"]`);
    if (deckBay) {
      deckBay.classList.toggle('has-sheet-open', activeTab !== null);
    }
    this.viewHost
      .querySelectorAll<HTMLElement>(`[data-wedj-tab^="${deckId}:"]`)
      .forEach((btn) => {
        const t = (btn.dataset.wedjTab ?? '').split(':')[1];
        btn.classList.toggle('is-active', t === activeTab);
      });
  }

  private renderControlView(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const ma = s.mixAuto;
    const coverA = this.visualConfig.customCoverADataUrl;
    const coverB = this.visualConfig.customCoverBDataUrl;
    const xfPct = `${(s.crossfader * 100).toFixed(1)}%`;

    const pitchBtnText = (pct: number) =>
      Math.abs(pct) < 0.05 ? 'PITCH' : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;

    const volNormA = Math.max(0, Math.min(1, dA.volume / 1.15));
    const volNormB = Math.max(0, Math.min(1, dB.volume / 1.15));

    const playSvg = `
      <span class="sc-edj-play-glyph" aria-hidden="true">
        <span class="sc-edj-ico-play"></span>
        <span class="sc-edj-ico-pause"><i></i><i></i></span>
      </span>
    `;

    const noteIconSvg = `<span class="sc-edj-note-glyph" aria-hidden="true">♫</span>`;

    const headphonesSvg = `
      <span class="sc-edj-hp-glyph" aria-hidden="true">
        <span class="sc-edj-hp-arch"></span>
        <span class="sc-edj-hp-cup sc-edj-hp-cup--l"></span>
        <span class="sc-edj-hp-cup sc-edj-hp-cup--r"></span>
      </span>
    `;

    const goldSparkSvg = `<span class="sc-edj-spark-glyph" aria-hidden="true">✦</span>`;

    const tonearmSvg = (deckId: DeckId) => `
      <svg xmlns="http://www.w3.org/2000/svg" class="sc-edj-tonearm-svg" viewBox="0 0 100 220" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="armMetal${deckId}" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#8b96a6"/>
            <stop offset="48%" stop-color="#f4efe6"/>
            <stop offset="100%" stop-color="#5d6673"/>
          </linearGradient>
        </defs>
        <circle cx="62" cy="30" r="21" fill="#14181e" stroke="rgba(244,239,230,0.28)" stroke-width="1.8"/>
        <circle cx="62" cy="30" r="13" fill="#232830" stroke="rgba(255,255,255,0.16)" stroke-width="1.2"/>
        <circle cx="62" cy="30" r="4.5" fill="#9ea8b6"/>
        <path d="M62 34 L62 122 Q62 154 44 178 L34 190" stroke="url(#armMetal${deckId})" stroke-width="4.4" stroke-linecap="round" fill="none"/>
        <path d="M38 184 L26 200 L33 205 L44 189 Z" fill="#1b2028" stroke="rgba(244,239,230,0.45)" stroke-width="1"/>
        <circle cx="29" cy="202" r="2.6" class="sc-edj-stylus-tip"/>
      </svg>
    `;

    const vinylLabelArt = (deckId: DeckId, customCover: string | null) => {
      if (customCover) {
        return `<img class="sc-edj-cover-img" src="${customCover}" alt="Deck ${deckId}" draggable="false" />`;
      }
      const isA = deckId === 'A';
      return `
        <svg xmlns="http://www.w3.org/2000/svg" class="sc-edj-vinyl-art" viewBox="0 0 300 300" aria-hidden="true">
          <defs>
            <radialGradient id="vinylSheen${deckId}" cx="30%" cy="24%" r="76%">
              <stop offset="0%" stop-color="${isA ? '#2ce8f5' : '#a8ff5e'}" stop-opacity="0.34"/>
              <stop offset="42%" stop-color="${isA ? '#0b4257' : '#1b4d38'}" stop-opacity="0.22"/>
              <stop offset="72%" stop-color="${isA ? '#40f2d0' : '#2ce8f5'}" stop-opacity="0.1"/>
              <stop offset="100%" stop-color="#05070a" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="vinylLightCone${deckId}" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#f4efe6" stop-opacity="0.16"/>
              <stop offset="38%" stop-color="#f4efe6" stop-opacity="0"/>
              <stop offset="62%" stop-color="#f4efe6" stop-opacity="0"/>
              <stop offset="100%" stop-color="#f4efe6" stop-opacity="0.13"/>
            </linearGradient>
          </defs>
          <circle cx="150" cy="150" r="149" fill="url(#vinylSheen${deckId})"/>
          <circle cx="150" cy="150" r="149" fill="url(#vinylLightCone${deckId})"/>
          <path d="M 38 112 A 118 118 0 0 1 262 112" fill="none" stroke="${isA ? '#2ce8f5' : '#a8ff5e'}" stroke-width="5" stroke-opacity="0.28" stroke-linecap="round"/>
          <path d="M 262 188 A 118 118 0 0 1 38 188" fill="none" stroke="${isA ? '#40f2d0' : '#2ce8f5'}" stroke-width="4" stroke-opacity="0.22" stroke-linecap="round"/>
          <circle cx="150" cy="150" r="140" fill="none" stroke="rgba(244,239,230,0.1)" stroke-width="1"/>
          <circle cx="150" cy="150" r="128" fill="none" stroke="rgba(244,239,230,0.07)" stroke-width="0.9"/>
          <circle cx="150" cy="150" r="116" fill="none" stroke="rgba(244,239,230,0.08)" stroke-width="1"/>
          <circle cx="150" cy="150" r="104" fill="none" stroke="rgba(244,239,230,0.06)" stroke-width="0.9"/>
          <circle cx="150" cy="150" r="92" fill="none" stroke="rgba(244,239,230,0.08)" stroke-width="1"/>
          <circle cx="150" cy="150" r="80" fill="none" stroke="rgba(244,239,230,0.06)" stroke-width="0.9"/>
          <circle cx="150" cy="150" r="68" fill="none" stroke="rgba(244,239,230,0.07)" stroke-width="1"/>
          <line x1="150" y1="10" x2="150" y2="56" stroke="${isA ? '#2ce8f5' : '#a8ff5e'}" stroke-width="3" stroke-linecap="round" opacity="0.95"/>
          <circle cx="150" cy="24" r="2.8" fill="#f4efe6"/>
        </svg>
      `;
    };

    const renderSideTabs = (deckId: DeckId) => {
      const lower = deckId.toLowerCase();
      const active = this.deckInlineTab[deckId];
      const items: Array<{ tab: Exclude<DeckInlineTab, null>; label: string; dot: string }> = [
        { tab: 'FX', label: 'FX', dot: `wedj-dot-${deckId}-fx` },
        { tab: 'LOOP', label: 'LOOP', dot: `wedj-dot-${deckId}-loop` },
        { tab: 'EQ', label: 'EQ', dot: `wedj-dot-${deckId}-eq` },
        { tab: 'CUES', label: 'HOT\nCUES', dot: `wedj-dot-${deckId}-cues` },
      ];
      return `
        <aside class="sc-edj-side-tabs sc-edj-side-tabs--${lower}" aria-label="Deck ${deckId} Pro Tools">
          ${items
            .map(
              (it) => `
            <button type="button" class="sc-edj-tab-key ${active === it.tab ? 'is-active' : ''}" data-tactile-press="1" data-wedj-tab="${deckId}:${it.tab}">
              <span class="sc-edj-tab-txt">${it.label.replace('\n', '<br/>')}</span>
              <span class="sc-edj-tab-bar" data-el="${it.dot}" aria-hidden="true"></span>
            </button>`
            )
            .join('')}
        </aside>
      `;
    };

    const renderTurntableBay = (deckId: DeckId, deck: DeckRuntimeState, customCover: string | null) => {
      const lower = deckId.toLowerCase();
      const hasSheet = this.deckInlineTab[deckId] !== null;
      return `
        <div class="sc-edj-deck-bay sc-edj-deck-bay--${lower} ${hasSheet ? 'has-sheet-open' : ''}" data-edj-deck-bay="${deckId}">
          <div class="sc-edj-turntable sc-edj-turntable--${lower} ${deck.isPlaying ? 'is-playing' : ''}" data-el="edj-tt-${deckId}">
            <div class="sc-edj-nudge-pair" aria-label="Pitch Nudge Deck ${deckId}">
              <button type="button" class="sc-edj-nudge-btn" data-edj-nudge="${deckId}:-0.4" title="${this.t('Замедлить темп', 'Nudge slower')}">−</button>
              <button type="button" class="sc-edj-nudge-btn" data-edj-nudge="${deckId}:0.4" title="${this.t('Ускорить темп', 'Nudge faster')}">+</button>
            </div>

            <div class="sc-jog sc-jog--${lower} sc-edj-jog sc-edj-jog--${lower} ${deck.isPlaying ? 'is-playing' : ''}" data-jog="${deckId}" data-el="jog-wrap-${deckId}" title="${this.t('Винил · Скрэтч пальцем · Двойной тап = тормоз', 'Direct-Drive Vinyl · Scratch or Double-tap Brake')}">
              <canvas class="sc-edj-ring-canvas" data-canvas="ctrl-jog-ring-${lower}" data-el="jog-ring-${deckId}" aria-hidden="true"></canvas>
              <div class="sc-edj-platter-rot" data-el="jog-platter-${deckId}">
                ${vinylLabelArt(deckId, customCover)}
                <div class="sc-edj-spindle-label">
                  <span class="sc-edj-spindle-brand">ARTSS</span>
                  <span class="sc-edj-spindle-sub">DECK ${deckId}</span>
                  <span class="sc-edj-spindle-pin" aria-hidden="true"></span>
                </div>
              </div>
            </div>

            <div class="sc-edj-tonearm ${deck.isPlaying ? 'is-playing' : ''}" data-el="edj-arm-${deckId}" aria-hidden="true">
              ${tonearmSvg(deckId)}
            </div>

            <div class="sc-edj-strobe-lamp ${deck.isPlaying ? 'is-playing' : ''}" data-el="edj-strobe-${deckId}" aria-hidden="true">
              <span class="sc-edj-strobe-core"></span>
            </div>
          </div>

          <div class="sc-edj-sheet-host ${hasSheet ? 'is-open' : ''}" data-deck-sheet-host="${deckId}">
            ${this.renderDeckInlineSheetHTML(deckId)}
          </div>
        </div>
      `;
    };

    const goldMixLabel = ma.active
      ? `${this.t('СВОДКА', 'GOLD MIX')} ${ma.barsRemaining}B`
      : s.tenTrackSet.isRunning
        ? `${this.t('СЕТ', 'SET')} ${s.tenTrackSet.activeIndex + 1}/${s.tenTrackSet.tracks.length}`
        : this.t('СВОДКА', 'GOLD MIX');

    const timeA = this.deckTimeRemain.A
      ? formatTime(dA.duration - dA.currentTime, true)
      : formatTime(dA.currentTime, false);
    const timeB = this.deckTimeRemain.B
      ? formatTime(dB.duration - dB.currentTime, true)
      : formatTime(dB.currentTime, false);

    const fltADelta = dA.filter - 0.5;
    const fltBDelta = dB.filter - 0.5;

    this.viewHost.innerHTML = `
      <div class="sc-control-layout sc-edj-console ${this.edjProMixerOpen ? 'has-pro-mixer' : ''}" data-edj-skin="${this.edjSkin}" data-mobile-mode="${this.mobileControlMode}">
        <!-- 1. UNIFIED EDJING TOP DECK STRIP (BPM/PITCH · DUAL OVERVIEW + LIVE SCROLLING WAVE · CENTER MENU + TAP BAR) -->
        <header class="sc-edj-topbar" aria-label="Dual Deck Waveforms and Controls">
          <div class="sc-edj-bpm-col sc-edj-bpm-col--a" data-pitch-drag="A" title="${this.t('Тяните вверх/вниз для питча · Двойной тап = 0.0%', 'Drag up/down for pitch · Double-tap = 0.0%')}">
            <strong class="sc-edj-bpm-val" data-el="edj-bpm-A">${dA.bpm.toFixed(1)}</strong>
            <span class="sc-edj-bpm-unit">BPM</span>
            <button type="button" class="sc-edj-pitch-tag" data-edj-bpm-bar-toggle="1" data-el="wedj-pitch-A">${pitchBtnText(dA.pitchOffsetPercent)}</button>
          </div>

          <div class="sc-edj-top-deck sc-edj-top-deck--a">
            <div class="sc-edj-top-meta">
              <button type="button" class="sc-edj-track-btn" data-load-deck="A" title="${this.t('Загрузить трек в Деку A', 'Load track into Deck A')}">
                <span class="sc-edj-track-title" data-el="title-A">${escapeHtml(dA.title)}</span>
              </button>
              <button type="button" class="sc-edj-time-btn" data-toggle-time="A" data-el="wedj-rem-A">${timeA}</button>
            </div>
            <div class="sc-edj-mini-ov" data-scrub-deck="A" title="${this.t('Быстрая перемотка Деки A', 'Scrub Deck A')}">
              <canvas class="sc-edj-canvas" data-canvas="wedj-overview-a"></canvas>
            </div>
            <div class="sc-edj-scroll-wave" data-scrub-deck="A">
              <canvas class="sc-edj-canvas" data-canvas="edj-scroll-a"></canvas>
            </div>
          </div>

          <div class="sc-edj-center-menu-col">
            <button type="button" class="sc-edj-menu-pill ${this.edjMenuOpen ? 'is-active' : ''} ${s.recorder.isRecording ? 'is-recording' : ''}" data-tactile-press="1" data-edj-menu-toggle="1" data-el="edj-menu-btn" title="${this.t('Меню: Авто-Сет · 5 Скинов · Сэмплы · Запись WAV', 'Menu: Auto-Set · 5 Skins · Samples · WAV Rec')}">
              <span>MENU</span>
              <span class="sc-edj-menu-dot" data-el="edj-menu-rec-dot" aria-hidden="true"></span>
            </button>
            <button type="button" class="sc-edj-quick-skin-btn" data-edj-skin-cycle="1" title="${this.t('Мгновенная смена скина пульта (5 стилей)', 'Cycle 5 Hardware Console Skins')}">SKINS</button>
          </div>

          <div class="sc-edj-top-deck sc-edj-top-deck--b">
            <div class="sc-edj-top-meta">
              <button type="button" class="sc-edj-track-btn" data-load-deck="B" title="${this.t('Загрузить трек в Деку B', 'Load track into Deck B')}">
                <span class="sc-edj-track-title" data-el="title-B">${escapeHtml(dB.title)}</span>
              </button>
              <button type="button" class="sc-edj-time-btn" data-toggle-time="B" data-el="wedj-rem-B">${timeB}</button>
            </div>
            <div class="sc-edj-mini-ov" data-scrub-deck="B" title="${this.t('Быстрая перемотка Деки B', 'Scrub Deck B')}">
              <canvas class="sc-edj-canvas" data-canvas="wedj-overview-b"></canvas>
            </div>
            <div class="sc-edj-scroll-wave" data-scrub-deck="B">
              <canvas class="sc-edj-canvas" data-canvas="edj-scroll-b"></canvas>
            </div>
          </div>

          <div class="sc-edj-bpm-col sc-edj-bpm-col--b" data-pitch-drag="B" title="${this.t('Тяните вверх/вниз для питча · Двойной тап = 0.0%', 'Drag up/down for pitch · Double-tap = 0.0%')}">
            <strong class="sc-edj-bpm-val" data-el="edj-bpm-B">${dB.bpm.toFixed(1)}</strong>
            <span class="sc-edj-bpm-unit">BPM</span>
            <button type="button" class="sc-edj-pitch-tag" data-edj-bpm-bar-toggle="1" data-el="wedj-pitch-B">${pitchBtnText(dB.pitchOffsetPercent)}</button>
          </div>

          <!-- INLINE TAP-BPM & BEAT-GRID BAR (IMG_7444) -->
          <div class="sc-edj-bpm-strip ${this.edjBpmBarOpen ? 'is-open' : ''}" data-el="edj-bpm-strip">
            <button type="button" class="sc-edj-bpm-sbtn" data-edj-bpm-action="reset">RESET 0%</button>
            <button type="button" class="sc-edj-bpm-sbtn" data-edj-bpm-action="half">÷2</button>
            <button type="button" class="sc-edj-bpm-sbtn sc-edj-bpm-sbtn--tap" data-edj-bpm-action="tap">TAP BPM</button>
            <button type="button" class="sc-edj-bpm-sbtn" data-edj-bpm-action="double">×2</button>
            <button type="button" class="sc-edj-bpm-sbtn sc-edj-bpm-sbtn--ok" data-edj-bpm-bar-toggle="1">OK</button>
          </div>
        </header>

        <!-- 2. 5-COLUMN EDJING HARDWARE STAGE -->
        <section class="sc-edj-stage" aria-label="Dual Turntable Console and Center Mixer">
          ${renderSideTabs('A')}
          ${renderTurntableBay('A', dA, coverA)}

          <!-- CENTER HARDWARE MIXER CORE -->
          <div class="sc-edj-mixer" aria-label="Center Channel Mixer">
            <div class="sc-edj-load-row">
              <button type="button" class="sc-edj-note-btn sc-edj-note-btn--a" data-tactile-press="1" data-load-deck="A" title="${this.t('Загрузить трек в Деку A', 'Load track Deck A')}">
                ${noteIconSvg}
              </button>
              <button type="button" class="sc-edj-note-btn sc-edj-note-btn--b" data-tactile-press="1" data-load-deck="B" title="${this.t('Загрузить трек в Деку B', 'Load track Deck B')}">
                ${noteIconSvg}
              </button>
            </div>

            <div class="sc-edj-vol-rack">
              <div class="sc-edj-vu-slim">${renderLedLadderHTML('ctrl-A1', 10)}</div>

              <div class="sc-edj-vfader sc-edj-vfader--vol sc-edj-vfader--a" data-edj-vol="A" title="${this.t('Громкость Деки A · Двойной тап = 100%', 'Deck A Volume · Double-tap = 100%')}">
                <span class="sc-edj-vfader-slot" aria-hidden="true"></span>
                <span class="sc-edj-vfader-fill" data-el="vol-fill-A" style="height:${Math.round(volNormA * 100)}%"></span>
                <span class="sc-edj-vfader-cap" data-el="vol-cap-A" style="bottom:${(volNormA * 86).toFixed(1)}%"></span>
              </div>

              <span class="sc-edj-vol-midlbl" aria-hidden="true">VOL</span>

              <div class="sc-edj-vfader sc-edj-vfader--vol sc-edj-vfader--b" data-edj-vol="B" title="${this.t('Громкость Деки B · Двойной тап = 100%', 'Deck B Volume · Double-tap = 100%')}">
                <span class="sc-edj-vfader-slot" aria-hidden="true"></span>
                <span class="sc-edj-vfader-fill" data-el="vol-fill-B" style="height:${Math.round(volNormB * 100)}%"></span>
                <span class="sc-edj-vfader-cap" data-el="vol-cap-B" style="bottom:${(volNormB * 86).toFixed(1)}%"></span>
              </div>

              <div class="sc-edj-vu-slim">${renderLedLadderHTML('ctrl-B1', 10)}</div>
            </div>

            <div class="sc-edj-hp-row">
              <button type="button" class="sc-edj-hp-btn ${this.cueMonitor.A ? 'is-active' : ''}" data-tactile-press="1" data-edj-cue-hp="A" title="${this.t('Прослушка наушников Деки A', 'Deck A Headphone Cue')}">${headphonesSvg}</button>
              <button type="button" class="sc-edj-hp-btn ${this.cueMonitor.B ? 'is-active' : ''}" data-tactile-press="1" data-edj-cue-hp="B" title="${this.t('Прослушка наушников Деки B', 'Deck B Headphone Cue')}">${headphonesSvg}</button>
            </div>

            <button type="button" class="sc-edj-gold-btn ${ma.active || s.tenTrackSet.isRunning ? 'is-live' : ''}" data-tactile-press="1" data-gold-mix="1" data-el="wedj-gold-mix-btn" title="${this.t('Золотая кнопка сводки: идеальный автопереход и Авто-Сет', 'Liquid-Gold Auto-Mix & Seamless Auto-Set')}">
              <span class="sc-edj-gold-prog" data-el="wedj-gold-prog" aria-hidden="true"></span>
              <span class="sc-edj-gold-inner">
                ${goldSparkSvg}
                <span data-el="wedj-xf-mode-lbl">${goldMixLabel}</span>
              </span>
            </button>

            <div class="sc-edj-sync-pro-row">
              <button type="button" class="sc-edj-sync-btn ${dA.isSync || dB.isSync ? 'is-synced' : ''}" data-tactile-press="1" data-phrase-sync="1" data-el="wedj-phrase-sync" title="${this.t('Синхронизация BPM и фазы бита', 'Beat & BPM Sync')}">
                <span>SYNC</span>
                <span class="sc-edj-sync-bars" aria-hidden="true">
                  <i class="sc-edj-sync-seg sc-edj-sync-seg--a ${dA.isSync ? 'is-on' : ''}" data-el="edj-sync-bar-A"></i>
                  <i class="sc-edj-sync-seg sc-edj-sync-seg--b ${dB.isSync ? 'is-on' : ''}" data-el="edj-sync-bar-B"></i>
                </span>
              </button>
              <button type="button" class="sc-edj-pro-toggle ${this.edjProMixerOpen ? 'is-active' : ''}" data-edj-pro-toggle="1" title="${this.t('Развернуть Pro-микшер (фильтры, bass-swap, стемы)', 'Expand Pro Filter & Bass-Swap Strip')}">PRO</button>
            </div>
          </div>

          ${renderTurntableBay('B', dB, coverB)}
          ${renderSideTabs('B')}
        </section>

        <!-- 2B. EXPANDABLE PRO MIXER STRIP (IMG_7447 iPad Pro Mode) -->
        <section class="sc-edj-pro-strip ${this.edjProMixerOpen ? 'is-open' : ''}" data-el="edj-pro-strip" aria-label="Pro Performance Filter and Stem Strip">
          <div class="sc-edj-pro-side sc-edj-pro-side--a">
            <span class="sc-edj-pro-tag">FLT A</span>
            <div class="sc-flt-bar sc-flt-bar--a sc-edj-flt-bar" data-deck-filter-bar="A" title="Color Filter Deck A">
              <span class="sc-flt-center" aria-hidden="true"></span>
              <span class="sc-flt-fill" data-el="pro-flt-fill-A" style="left:${(fltADelta >= 0 ? 50 : 50 + fltADelta * 100).toFixed(1)}%;width:${(Math.abs(fltADelta) * 100).toFixed(1)}%"></span>
            </div>
            <button type="button" class="sc-edj-mini-key ${dA.killLow ? 'is-active' : ''}" data-eq-kill-hold="A:low">KILL LOW</button>
            <button type="button" class="sc-edj-mini-key" data-wedj-tab="A:STEMS">STEMS A</button>
          </div>
          <div class="sc-edj-pro-mid">
            <button type="button" class="sc-edj-mini-key is-gold" data-bass-swap="1">${this.t('БАС A⇄B', 'BASS SWAP')}</button>
            <button type="button" class="sc-edj-mini-key" data-add-set-tracks="1">+ 5+ TRK</button>
          </div>
          <div class="sc-edj-pro-side sc-edj-pro-side--b">
            <button type="button" class="sc-edj-mini-key" data-wedj-tab="B:STEMS">STEMS B</button>
            <button type="button" class="sc-edj-mini-key ${dB.killLow ? 'is-active' : ''}" data-eq-kill-hold="B:low">KILL LOW</button>
            <div class="sc-flt-bar sc-flt-bar--b sc-edj-flt-bar" data-deck-filter-bar="B" title="Color Filter Deck B">
              <span class="sc-flt-center" aria-hidden="true"></span>
              <span class="sc-flt-fill" data-el="pro-flt-fill-B" style="left:${(fltBDelta >= 0 ? 50 : 50 + fltBDelta * 100).toFixed(1)}%;width:${(Math.abs(fltBDelta) * 100).toFixed(1)}%"></span>
            </div>
            <span class="sc-edj-pro-tag">FLT B</span>
          </div>
        </section>

        <!-- 3. BOTTOM TRANSPORT & MACHINED HARDWARE CROSSFADER DOCK -->
        <footer class="sc-edj-dock" aria-label="Transport and Crossfader">
          <div class="sc-edj-dock-side sc-edj-dock-side--a">
            <button type="button" class="sc-edj-play-btn sc-edj-play-btn--a ${dA.isPlaying ? 'is-playing' : ''}" data-tactile-press="1" data-action="play-A" data-brake-hold="A" data-el="wedj-play-A" aria-label="Play Pause Deck A">
              ${playSvg}
            </button>

            <div class="sc-edj-cue-split">
              <button type="button" class="sc-edj-cue-half" data-tactile-press="1" data-edj-set-cue="A" title="${this.t('Поставить CUE точку', 'Set CUE point')}">SET</button>
              <button type="button" class="sc-edj-cue-half sc-edj-cue-half--go" data-tactile-press="1" data-action="cue-A" title="${this.t('Прыгнуть на CUE', 'Jump to CUE')}">→<span class="sc-edj-cue-dot"></span></button>
            </div>

            <button type="button" class="sc-edj-clamp-btn sc-edj-clamp-btn--a ${dA.loopRollBeats > 0 ? 'is-clamped' : ''}" data-thumb-clamp="A" data-el="edj-thumb-clamp-A" title="${this.t('Удерживайте: мгновенный луп-зажим 1/4', 'Hold for instant 1/4 beat loop clamp')}">
              HOLD ¼
            </button>

            <button type="button" class="sc-edj-sampler-btn ${this.deckInlineTab.A === 'SAMPLES' ? 'is-active' : ''}" data-tactile-press="1" data-wedj-tab="A:SAMPLES">
              SAMPLER
            </button>
          </div>

          <div class="sc-edj-xf-box">
            <span class="sc-edj-xf-arrow" aria-hidden="true">◀</span>
            <div class="sc-edj-xf-track" data-crossfader="1" data-el="wedj-xf-track" style="--xf-pct:${xfPct}" title="${this.t('Кроссфейдер A ⟷ B', 'Crossfader A ⟷ B')}">
              <span class="sc-edj-xf-ticks" aria-hidden="true"></span>
              <span class="sc-edj-xf-rail-a" aria-hidden="true"></span>
              <span class="sc-edj-xf-rail-b" aria-hidden="true"></span>
              <span class="sc-edj-xf-cap" data-el="xf-thumb"></span>
            </div>
            <span class="sc-edj-xf-arrow" aria-hidden="true">▶</span>
          </div>

          <div class="sc-edj-dock-side sc-edj-dock-side--b">
            <button type="button" class="sc-edj-sampler-btn ${this.deckInlineTab.B === 'SAMPLES' ? 'is-active' : ''}" data-tactile-press="1" data-wedj-tab="B:SAMPLES">
              SAMPLER
            </button>

            <button type="button" class="sc-edj-clamp-btn sc-edj-clamp-btn--b ${dB.loopRollBeats > 0 ? 'is-clamped' : ''}" data-thumb-clamp="B" data-el="edj-thumb-clamp-B" title="${this.t('Удерживайте: мгновенный луп-зажим 1/4', 'Hold for instant 1/4 beat loop clamp')}">
              HOLD ¼
            </button>

            <div class="sc-edj-cue-split">
              <button type="button" class="sc-edj-cue-half" data-tactile-press="1" data-edj-set-cue="B" title="${this.t('Поставить CUE точку', 'Set CUE point')}">SET</button>
              <button type="button" class="sc-edj-cue-half sc-edj-cue-half--go" data-tactile-press="1" data-action="cue-B" title="${this.t('Прыгнуть на CUE', 'Jump to CUE')}">→<span class="sc-edj-cue-dot"></span></button>
            </div>

            <button type="button" class="sc-edj-play-btn sc-edj-play-btn--b ${dB.isPlaying ? 'is-playing' : ''}" data-tactile-press="1" data-action="play-B" data-brake-hold="B" data-el="wedj-play-B" aria-label="Play Pause Deck B">
              ${playSvg}
            </button>
          </div>
        </footer>

        ${this.renderEdjMenuHubHTML()}
      </div>
    `;
  }

  private syncWeDjRecExportPod(): void {
    const rec = this.engine.state.recorder;
    const hasCompletedMix = Boolean(rec.lastRecordingUrl && rec.lastRecordingBlob);
    const dlBtns = this.container.querySelectorAll<HTMLElement>('[data-el="wedj-dl-wav-btn"]');
    dlBtns.forEach((btn) => btn.classList.toggle('is-ready', hasCompletedMix));
    const driveBtns = this.container.querySelectorAll<HTMLElement>('[data-el="wedj-drive-wav-btn"]');
    driveBtns.forEach((btn) => btn.classList.toggle('is-ready', hasCompletedMix));
    const recBtns = this.container.querySelectorAll<HTMLElement>('[data-el="wedj-rec-btn"]');
    recBtns.forEach((btn) => btn.classList.toggle('is-recording', rec.isRecording));
    const menuBtn = this.viewHost.querySelector<HTMLElement>('[data-el="edj-menu-btn"]');
    if (menuBtn) menuBtn.classList.toggle('is-recording', rec.isRecording);
  }

  private renderRemixPadsDrawerHTML(): string {
    const s = this.engine.state;
    const renderDeckPadsCol = (deckId: DeckId) => {
      const d = s.decks[deckId];
      const lower = deckId.toLowerCase();
      const padMode = this.deckPadMode[deckId];
      const stemsState = s.stems[deckId];
      const padModes: Array<'CUES' | 'LOOP' | 'STEMS' | 'FX'> = ['CUES', 'LOOP', 'STEMS', 'FX'];
      const loopBeatsList = [0.5, 1, 2, 4];
      const stemDefs: Array<{ key: StemKey; label: string }> = [
        { key: 'vocals', label: this.t('ВОК', 'VOC') },
        { key: 'drums', label: this.t('БИТ', 'DRM') },
        { key: 'bass', label: this.t('БАС', 'BAS') },
        { key: 'music', label: this.t('МЕЛ', 'INS') },
      ];
      const fxDefs: Array<{ id: ActiveFxName; label: string }> = [
        { id: 'echo', label: 'ECHO' },
        { id: 'flanger', label: 'FLANG' },
        { id: 'gate', label: 'GATE' },
        { id: 'crush', label: 'CRUSH' },
      ];

      let padsHtml = '';
      if (padMode === 'CUES') {
        padsHtml = [0, 1, 2, 3]
          .map((slot) => {
            const armed = d.hotCues[slot] !== null;
            return `
              <button type="button" class="sc-rpad sc-rpad--${lower} ${armed ? 'is-armed' : ''}" data-deck-cue="${deckId}:${slot}" data-el="rpad-cue-${deckId}-${slot}" title="Tap to set/jump Cue ${slot + 1} · Hold to clear">
                <span>CUE ${slot + 1}</span>
              </button>
            `;
          })
          .join('');
      } else if (padMode === 'LOOP') {
        padsHtml = loopBeatsList
          .map((beats) => {
            const isActive = d.loopBeats === beats;
            const isRoll = d.loopRollBeats === beats;
            const lbl = beats === 0.5 ? '½ BEAT' : `${beats} BEAT`;
            return `
              <button type="button" class="sc-rpad sc-rpad--${lower} ${isActive ? 'is-active' : ''} ${isRoll ? 'is-roll' : ''}" data-deck-loop="${deckId}:${beats}" data-el="rpad-loop-${deckId}-${beats}" title="Tap for Loop · Hold for Slip Roll">
                <span>${lbl}</span>
              </button>
            `;
          })
          .join('');
      } else if (padMode === 'STEMS') {
        padsHtml = stemDefs
          .map(({ key, label }) => {
            const st = stemsState[key];
            const isMuted = st.mute || st.gainDb <= -23.5;
            const isSolo = st.solo;
            return `
              <button type="button" class="sc-rpad sc-rpad--stem sc-rpad--${lower} ${isMuted ? 'is-muted' : 'is-on'} ${isSolo ? 'is-solo' : ''}" data-deck-stem="${deckId}:${key}" data-el="rpad-stem-${deckId}-${key}" title="Tap to mute/unmute · Double-tap to Solo">
                <span>${label}</span>
              </button>
            `;
          })
          .join('');
      } else {
        padsHtml = fxDefs
          .map(({ id, label }) => {
            const isActive = s.activeFx === id;
            return `
              <button type="button" class="sc-rpad sc-rpad--fx ${isActive ? 'is-active' : ''}" data-deck-fx="${id}" data-el="rpad-fx-${deckId}-${id}" title="Hold for momentary ${label} FX">
                <span>${label}</span>
              </button>
            `;
          })
          .join('');
      }

      return `
        <section class="sc-drawer-pads-deck sc-drawer-pads-deck--${lower}">
          <div class="sc-drawer-pads-head">
            <strong class="sc-col-tag sc-col-tag--${lower}">${this.t('Дека', 'Deck')} ${deckId} · ${escapeHtml(d.title)}</strong>
            <div class="sc-remix-modes" role="tablist">
              ${padModes
                .map(
                  (m) => `
                <button type="button" class="sc-rmode-btn ${padMode === m ? 'is-active' : ''}" data-pad-mode-deck="${deckId}" data-pad-mode="${m}" role="tab" aria-selected="${padMode === m ? 'true' : 'false'}">
                  ${m}
                </button>`
                )
                .join('')}
            </div>
          </div>
          <div class="sc-remix-pads sc-remix-pads--drawer">
            ${padsHtml}
          </div>
          <div class="sc-flt-bar sc-flt-bar--${lower} sc-flt-bar--drawer" data-deck-filter-bar="${deckId}" title="Deck ${deckId} Bipolar Color Filter · Drag LPF/HPF · Double-tap to reset">
            <span class="sc-flt-center" aria-hidden="true"></span>
            <span class="sc-flt-fill sc-flt-fill--${lower}" data-el="flt-fill-${deckId}"></span>
            <span class="sc-flt-lbl">${this.t('ФИЛЬТР ДЕКИ', 'COLOR FILTER')} ${deckId} · LPF ⟷ HPF</span>
          </div>
        </section>
      `;
    };

    return `
      <div class="sc-drawer-pads-grid">
        ${renderDeckPadsCol('A')}
        ${renderDeckPadsCol('B')}
      </div>
    `;
  }

  // =========================================================================
  // VIEW 5: GRAPHICS STUDIO (THEMES / SKINS / VISUALS)
  // =========================================================================
  private renderVisualStudioView(): void {
    this.viewHost.innerHTML = renderVisualStudioViewHTML({
      state: this.engine.state,
      activeView: this.activeView,
      activeTheme: this.activeTheme,
      visualConfig: this.visualConfig,
      recentItems: this.localCrate.state.items,
      midiConnected: this.midi.state.connected,
      lang: this.lang,
      tab: this.visualStudioTab,
    });
    this.bindVisualStudioInteractions();
  }

  private bindVisualStudioInteractions(): void {
    const root = this.viewHost;

    root.querySelector<HTMLElement>('[data-vs-back="1"]')?.addEventListener('click', () => {
      this.setView('CONTROL');
    });

    root.querySelectorAll<HTMLElement>('[data-vs-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.vsTab as VisualStudioTab;
        if (nextTab && nextTab !== this.visualStudioTab) {
          this.visualStudioTab = nextTab;
          this.renderActiveView();
        }
      });
    });

    root.querySelector<HTMLElement>('[data-vs-reset-all="1"]')?.addEventListener('click', () => {
      this.visualConfig = cloneDefaultConfig();
      this.applyVisualStudioState(true);
      this.showToast(
        this.t('Визуальные настройки сброшены', 'Graphics Studio restored to defaults'),
        'cyan'
      );
      this.renderActiveView();
    });

    root.querySelectorAll<HTMLElement>('[data-vs-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTheme = btn.dataset.vsTheme as ThemeId;
        if (nextTheme) {
          this.setTheme(nextTheme);
          root.querySelectorAll<HTMLElement>('[data-vs-theme]').forEach((el) => {
            el.classList.toggle('is-active', el.dataset.vsTheme === nextTheme);
          });
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-vs-backdrop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.vsBackdrop;
        if (!id) return;
        this.visualConfig.cinematicBackdropId = id;
        this.applyVisualStudioState(true);
        root.querySelectorAll<HTMLElement>('[data-vs-backdrop]').forEach((el) => {
          el.classList.toggle('is-active', el.dataset.vsBackdrop === id);
        });
        root.querySelector('.sc-vs-backdrop-tile--custom')?.classList.remove('is-active');
        this.showToast(this.t('Фон обновлён', 'Backdrop updated'), 'cyan');
      });
    });

    root.querySelectorAll<HTMLElement>('[data-vs-texture]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tex = btn.dataset.vsTexture as SurfaceTextureId;
        if (!tex) return;
        this.visualConfig.surfaceTexture = tex;
        this.applyVisualStudioState(true);
        root.querySelectorAll<HTMLElement>('[data-vs-texture]').forEach((el) => {
          el.classList.toggle('is-active', el.dataset.vsTexture === tex);
        });
        this.showToast(`Surface · ${getTextureLabel(tex)}`, 'cyan');
      });
    });

    root.querySelectorAll<HTMLElement>('[data-vs-color-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.vsColorKey as keyof VisualColorOverrides;
        const val = btn.dataset.vsColorVal;
        if (!key || !val) return;
        this.visualConfig.colors[key] = val;
        this.applyVisualStudioState(true);
        this.renderActiveView();
      });
    });

    root.querySelectorAll<HTMLInputElement>('[data-vs-color-picker]').forEach((inp) => {
      const key = inp.dataset.vsColorPicker as keyof VisualColorOverrides;
      inp.addEventListener('input', () => {
        this.visualConfig.colors[key] = inp.value;
        this.applyVisualStudioState(false);
      });
      inp.addEventListener('change', () => {
        this.visualConfig.colors[key] = inp.value;
        this.applyVisualStudioState(true);
        this.renderActiveView();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-vs-color-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.vsColorClear as keyof VisualColorOverrides;
        if (!key) return;
        this.visualConfig.colors[key] = null;
        this.applyVisualStudioState(true);
        this.renderActiveView();
      });
    });

    root.querySelector<HTMLElement>('[data-vs-reset-colors="1"]')?.addEventListener('click', () => {
      this.visualConfig.colors = {
        panelBg: null,
        sidebarBg: null,
        deckAccentA: null,
        deckAccentB: null,
        buttonAccent: null,
      };
      this.applyVisualStudioState(true);
      this.showToast(this.t('Цвета панелей и кнопок сброшены', 'Panel & button colors reset'), 'cyan');
      this.renderActiveView();
    });

    root.querySelectorAll<HTMLElement>('[data-vs-upload]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.vsUpload;
        if (kind === 'backdrop') this.fileInputBackdrop.click();
        else if (kind === 'cover-a') this.fileInputCoverA.click();
        else if (kind === 'cover-b') this.fileInputCoverB.click();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-vs-clear-img]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.vsClearImg;
        if (kind === 'backdrop') {
          this.visualConfig.customBackdropDataUrl = null;
          if (this.visualConfig.cinematicBackdropId === 'custom') {
            this.visualConfig.cinematicBackdropId = 'auto';
          }
        } else if (kind === 'cover-a') {
          this.visualConfig.customCoverADataUrl = null;
        } else if (kind === 'cover-b') {
          this.visualConfig.customCoverBDataUrl = null;
        }
        this.applyVisualStudioState(true);
        this.renderActiveView();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-vs-spectrum]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.vsSpectrum as HeroSpectrumStyle;
        if (!mode) return;
        this.visualConfig.spectrumStyle = mode;
        this.applyVisualStudioState(true);
        root.querySelectorAll<HTMLElement>('[data-vs-spectrum]').forEach((el) => {
          el.classList.toggle('is-active', el.dataset.vsSpectrum === mode);
        });
      });
    });

    root.querySelectorAll<HTMLInputElement>('[data-vs-slider]').forEach((inp) => {
      const key = inp.dataset.vsSlider;
      const updateSlider = (persist: boolean) => {
        const pct = Number(inp.value);
        const readout = root.querySelector<HTMLElement>(`[data-vs-readout="${key}"]`);
        if (readout) readout.textContent = `${pct}%`;
        if (key === 'glow') this.visualConfig.glowIntensity = pct / 100;
        else if (key === 'opacity') this.visualConfig.panelOpacity = pct / 100;
        else if (key === 'depth') this.visualConfig.stageDepth = pct / 100;
        else if (key === 'speed') this.visualConfig.animationSpeed = pct / 100;
        this.applyVisualStudioState(persist);
      };
      inp.addEventListener('input', () => updateSlider(false));
      inp.addEventListener('change', () => updateSlider(true));
    });

    root.querySelector<HTMLElement>('[data-vs-toggle-webgl="1"]')?.addEventListener('click', () => {
      this.visualConfig.webglEnabled = !this.visualConfig.webglEnabled;
      this.applyVisualStudioState(true);
      this.showToast(
        this.visualConfig.webglEnabled
          ? this.t('3D WebGL сцена включена', 'WebGL Stage Enabled')
          : this.t('Эко-режим 2D включён', 'Eco CSS/Canvas Mode Active'),
        'cyan'
      );
      this.renderActiveView();
    });
  }

  // =========================================================================
  // STUDIO DRAWER INNER RENDERERS (MIX / FX / STEMS / AUTOMIX / PRO DECK)
  // =========================================================================
  private renderMixInnerHTML(): string {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const m = s.master;
    const pal = THEMES[this.activeTheme].canvas;

    const rows: { label: string; idA: string; idB: string; valA: number; valB: number }[] = [
      { label: 'FILTER', idA: 'filter-A', idB: 'filter-B', valA: dA.filter, valB: dB.filter },
      { label: 'HIGH', idA: 'eq-high-A', idB: 'eq-high-B', valA: (dA.eqHigh + 12) / 24, valB: (dB.eqHigh + 12) / 24 },
      { label: 'MID', idA: 'eq-mid-A', idB: 'eq-mid-B', valA: (dA.eqMid + 12) / 24, valB: (dB.eqMid + 12) / 24 },
      { label: 'LOW', idA: 'eq-low-A', idB: 'eq-low-B', valA: (dA.eqLow + 12) / 24, valB: (dB.eqLow + 12) / 24 },
      { label: 'GAIN', idA: 'gain-A', idB: 'gain-B', valA: (dA.gainDb + 12) / 24, valB: (dB.gainDb + 12) / 24 },
    ];

    return `
      <div class="sc-drawer-stack">
        <section class="sc-mix-decks-card">
          <div class="sc-mix-cols-head">
            <span class="sc-col-tag sc-col-tag--a">${this.t('Дека A', 'Deck A')}</span>
            <span class="sc-col-tag sc-col-tag--b">${this.t('Дека B', 'Deck B')}</span>
          </div>

          <div class="sc-mix-matrix">
            <div class="sc-mix-knob-col">
              ${rows.map((r) => renderKnobHTML({ id: r.idA, accent: pal.deckA, valueNorm: r.valA, size: 46, bipolar: true })).join('')}
            </div>

            <div class="sc-mix-center-col">
              <span class="sc-axis-label">FILTER</span>
              <div class="sc-mix-kill-row">
                <button type="button" class="sc-kill-btn sc-kill-btn--sm ${dA.killHigh ? 'is-killed' : ''}" data-action="kill-high-A" data-el="kill-high-A">KILL</button>
                <span class="sc-axis-label">HIGH</span>
                <button type="button" class="sc-kill-btn sc-kill-btn--sm ${dB.killHigh ? 'is-killed' : ''}" data-action="kill-high-B" data-el="kill-high-B">KILL</button>
              </div>
              <div class="sc-mix-vu-block">
                <div class="sc-mix-kill-row">
                  <button type="button" class="sc-kill-btn sc-kill-btn--sm ${dA.killMid ? 'is-killed' : ''}" data-action="kill-mid-A" data-el="kill-mid-A">KILL</button>
                  <span class="sc-axis-label">MID</span>
                  <button type="button" class="sc-kill-btn sc-kill-btn--sm ${dB.killMid ? 'is-killed' : ''}" data-action="kill-mid-B" data-el="kill-mid-B">KILL</button>
                </div>
                <div class="sc-mix-vu-pair">
                  ${renderLedLadderHTML('mix-A', 10)}
                  <div class="sc-db-scale"><span>0</span><span>-6</span><span>-12</span><span>-24</span></div>
                  ${renderLedLadderHTML('mix-B', 10)}
                </div>
              </div>
              <div class="sc-mix-kill-row">
                <button type="button" class="sc-kill-btn sc-kill-btn--sm ${dA.killLow ? 'is-killed' : ''}" data-action="kill-low-A" data-el="kill-low-A">KILL</button>
                <span class="sc-axis-label">LOW</span>
                <button type="button" class="sc-kill-btn sc-kill-btn--sm ${dB.killLow ? 'is-killed' : ''}" data-action="kill-low-B" data-el="kill-low-B">KILL</button>
              </div>
              <span class="sc-axis-label">GAIN</span>
            </div>

            <div class="sc-mix-knob-col">
              ${rows.map((r) => renderKnobHTML({ id: r.idB, accent: pal.deckB, valueNorm: r.valB, size: 46, bipolar: true })).join('')}
            </div>
          </div>
        </section>

        <section class="sc-master-bus-panel" aria-label="Master bus 3-band EQ and limiter">
          <header class="sc-master-bus-head">
            <div class="sc-master-bus-title">
              <strong>${this.t('Мастер-шина', 'Master Bus')}</strong>
              <span>${this.t('3-полосный EQ · Лимитер · Аналог Драйв', '3-Band EQ · Limiter · Analog Drive')}</span>
            </div>
            <div class="sc-master-bus-toggles">
              <button type="button" class="sc-mono-btn ${m.eqBypass ? 'is-warn' : 'is-active'}" data-master-eq-bypass="1" data-el="master-eq-bypass">
                ${m.eqBypass ? 'EQ Off' : 'EQ On'}
              </button>
              <button type="button" class="sc-mono-btn ${m.limiterEnabled ? 'is-active' : ''}" data-master-limiter-toggle="1" data-el="master-lim-toggle">
                ${m.limiterEnabled ? this.t('Лимитер', 'Limiter') : 'Bypass'}
              </button>
              <button type="button" class="sc-mono-btn" data-master-reset="1">${this.t('Сброс', 'Reset')}</button>
            </div>
          </header>

          <div class="sc-master-knob-row">
            ${renderKnobHTML({ id: 'master-eq-low', label: 'LOW', accent: pal.textPrimary, valueNorm: (m.eqLowDb + 12) / 24, size: 46, bipolar: true, readout: `${m.eqLowDb >= 0 ? '+' : ''}${m.eqLowDb.toFixed(1)}` })}
            ${renderKnobHTML({ id: 'master-eq-mid', label: 'MID', accent: pal.textPrimary, valueNorm: (m.eqMidDb + 12) / 24, size: 46, bipolar: true, readout: `${m.eqMidDb >= 0 ? '+' : ''}${m.eqMidDb.toFixed(1)}` })}
            ${renderKnobHTML({ id: 'master-eq-high', label: 'HIGH', accent: pal.textPrimary, valueNorm: (m.eqHighDb + 12) / 24, size: 46, bipolar: true, readout: `${m.eqHighDb >= 0 ? '+' : ''}${m.eqHighDb.toFixed(1)}` })}
          </div>

          <div class="sc-master-knob-row sc-master-knob-row--5">
            ${renderKnobHTML({ id: 'master-thresh', label: 'THRESH', accent: pal.deckB, valueNorm: (m.limiterThresholdDb + 24) / 24, size: 42, readout: `${m.limiterThresholdDb.toFixed(1)}` })}
            ${renderKnobHTML({ id: 'master-ceil', label: 'CEIL', accent: pal.textPrimary, valueNorm: (m.limiterCeilingDb + 6) / 6, size: 42, readout: `${m.limiterCeilingDb.toFixed(1)}` })}
            ${renderKnobHTML({ id: 'master-makeup', label: 'MAKEUP', accent: pal.phaseGood, valueNorm: m.makeupGainDb / 12, size: 42, readout: `+${m.makeupGainDb.toFixed(1)}` })}
            ${renderKnobHTML({ id: 'master-drive', label: 'DRIVE', accent: pal.deckA, valueNorm: m.driveAmount, size: 42, readout: `${Math.round(m.driveAmount * 100)}%` })}
            ${renderKnobHTML({ id: 'master-width', label: 'WIDTH', accent: pal.phaseWarn, valueNorm: (m.stereoWidth - 0.5) / 1.1, size: 42, readout: `${Math.round(m.stereoWidth * 100)}%` })}
          </div>

          <div class="sc-gr-meter-block">
            <div class="sc-master-metering-strip">
              <span class="sc-meter-readout">LUFS <strong data-el="master-lufs-val">${m.lufsShort <= -59.5 ? '-∞' : m.lufsShort.toFixed(1)}</strong></span>
              <span class="sc-meter-readout">PEAK <strong data-el="master-peak-val">${m.peakDb <= -59.5 ? '-∞' : m.peakDb.toFixed(1)}</strong></span>
              <span class="sc-meter-readout">PHASE <strong data-el="master-phase-val">+${m.phaseCorrelation.toFixed(2)}</strong></span>
              <span class="sc-meter-readout sc-meter-readout--gr">GR <strong data-el="master-gr-val">${m.gainReductionDb.toFixed(1)}</strong></span>
            </div>
            <div class="sc-gr-track">
              <div class="sc-gr-fill" data-el="master-gr-bar" style="width:0%"></div>
            </div>
          </div>
        </section>
      </div>
    `;
  }

  private renderFxInnerHTML(): string {
    const s = this.engine.state;
    const cats: FxCategory[] = ['BUILD', 'MOTION', 'SPACE'];

    return `
      <div class="sc-drawer-stack">
        <div class="sc-fx-subtabs">
          ${cats
            .map(
              (c) => `
            <button type="button" class="sc-fx-subtab ${s.fxCategory === c ? 'is-active' : ''}" data-fx-cat="${c}">
              ${c}
            </button>`
            )
            .join('')}
        </div>

        <div class="sc-fx-card sc-fx-card--xy sc-fx-card--xy-drawer" data-xy-pad="1">
          <canvas class="sc-xy-canvas" data-canvas="fx-xy"></canvas>
          <span class="sc-xy-puck" data-el="xy-puck"></span>
          <span class="sc-xy-hint">${this.t('Касайтесь и ведите XY-фильтр', 'Touch & Drag Filter XY')}</span>
        </div>

        <div class="sc-fx-card sc-fx-card--intensity">
          <div class="sc-fx-int-head">
            <span class="sc-fx-title">${this.t('Интенсивность Разгона (Riser)', 'Riser Intensity')}</span>
            <span class="sc-fx-pct" data-el="riser-pct">${s.riserIntensity.toFixed(0)}%</span>
          </div>
          <input type="range" min="0" max="100" step="0.5" value="${s.riserIntensity}" class="sc-range-cyan" data-el="riser-slider" aria-label="Riser intensity" />
        </div>

        <div class="sc-fx-grid sc-fx-grid--drawer">
          <button type="button" class="sc-fx-card ${s.activeFx === 'riser' ? 'is-active' : ''}" data-fx-trigger="riser">
            <span class="sc-fx-title">Riser</span>
            <canvas class="sc-fx-viz" data-canvas="fx-riser"></canvas>
          </button>
          <button type="button" class="sc-fx-card ${s.activeFx === 'echo' ? 'is-active' : ''}" data-fx-trigger="echo">
            <span class="sc-fx-title">Echo</span>
            <canvas class="sc-fx-viz" data-canvas="fx-echo"></canvas>
          </button>
          <button type="button" class="sc-fx-card ${s.activeFx === 'phaser' ? 'is-active' : ''}" data-fx-trigger="phaser">
            <span class="sc-fx-title">Phaser</span>
            <canvas class="sc-fx-viz" data-canvas="fx-phaser"></canvas>
          </button>
          <button type="button" class="sc-fx-card ${s.activeFx === 'gate' ? 'is-active' : ''}" data-fx-trigger="gate">
            <span class="sc-fx-title">Gate</span>
            <canvas class="sc-fx-viz" data-canvas="fx-gate"></canvas>
          </button>
          <button type="button" class="sc-fx-card ${s.activeFx === 'flanger' ? 'is-active' : ''}" data-fx-trigger="flanger">
            <span class="sc-fx-title">Flanger</span>
            <canvas class="sc-fx-viz" data-canvas="fx-flanger"></canvas>
          </button>
          <button type="button" class="sc-fx-card ${s.activeFx === 'crush' ? 'is-active' : ''}" data-fx-trigger="crush">
            <span class="sc-fx-title">Crush</span>
            <canvas class="sc-fx-viz" data-canvas="fx-crush"></canvas>
          </button>
        </div>
      </div>
    `;
  }

  private renderStemsInnerHTML(): string {
    const s = this.engine.state;
    const deckId = s.stemsDeck;
    const stems = s.stems[deckId];
    const stemOrder: StemKey[] = ['drums', 'bass', 'vocals', 'music'];

    return `
      <div class="sc-drawer-stack">
        <div class="sc-seg-group sc-seg-group--full">
          <button type="button" class="sc-seg-btn ${deckId === 'A' ? 'is-active' : ''}" data-stems-deck="A">${this.t('Дека A', 'Deck A')} · ${escapeHtml(s.decks.A.title)}</button>
          <button type="button" class="sc-seg-btn ${deckId === 'B' ? 'is-active' : ''}" data-stems-deck="B">${this.t('Дека B', 'Deck B')} · ${escapeHtml(s.decks.B.title)}</button>
        </div>

        <div class="sc-stem-list">
          ${stemOrder
            .map((key) => {
              const st = stems[key];
              const norm = (st.gainDb + 24) / 30;
              return `
                <div class="sc-stem-row" data-stem-row="${key}">
                  <div class="sc-stem-tag" style="background:${st.color}">
                    <span>${st.label}</span>
                  </div>
                  <div class="sc-stem-wave-box">
                    <canvas class="sc-stem-canvas" data-canvas="stem-${key}"></canvas>
                  </div>
                  <div class="sc-stem-ctrl">
                    ${renderKnobHTML({
                      id: `stem-${deckId}-${key}`,
                      accent: st.color,
                      valueNorm: norm,
                      size: 40,
                      readout: `${st.gainDb >= 0 ? '+' : ''}${st.gainDb.toFixed(0)}`,
                    })}
                    <div class="sc-sm-group">
                      <button type="button" class="sc-sm-btn ${st.solo ? 'is-solo' : ''}" data-stem-solo="${key}">S</button>
                      <button type="button" class="sc-sm-btn ${st.mute ? 'is-mute' : ''}" data-stem-mute="${key}">M</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  private renderMixAutoInnerHTML(): string {
    const s = this.engine.state;
    const ma = s.mixAuto;
    const styles: Array<{ id: MixAutoStyle; label: string }> = [
      { id: 'SMOOTH', label: this.t('Плавный', 'Smooth') },
      { id: 'BASS_SWAP', label: this.t('Обмен баса', 'Bass Swap') },
      { id: 'FILTER_SWEEP', label: this.t('Фильтр-свип', 'Filter Sweep') },
      { id: 'ECHO_OUT', label: this.t('Эхо-уход', 'Echo Out') },
      { id: 'STEM_DROP', label: this.t('Стем-дроп', 'Stem Drop') },
      { id: 'CUT', label: this.t('Резкий кат', 'Cut Slam') },
    ];
    const barOptions: Array<4 | 8 | 16> = [4, 8, 16];
    const remixPresets: Array<{ id: AutoRemixPreset; label: string }> = [
      { id: 'OFF', label: this.t('Выкл', 'Off') },
      { id: 'BUILD_UP', label: this.t('Разгон', 'Build Up') },
      { id: 'STUTTER_ROLL', label: this.t('Статтер', 'Stutter') },
      { id: 'VOCAL_CHOP', label: this.t('Вокал-чоп', 'Vocal Chop') },
      { id: 'BASS_DROP', label: this.t('Бас-дроп', 'Bass Drop') },
    ];

    return `
      <div class="sc-drawer-stack sc-autopilot-drawer">
        <div class="sc-ma-drawer-head">
          <div>
            <strong data-el="ma-title">${ma.active ? this.t('Авто-Сведение активно', 'Auto-Pilot Active') : this.t('Авто-Сведение A ⇄ B', 'Auto-Pilot Director')}</strong>
            <span data-el="ma-sub">${escapeHtml(ma.statusText)}</span>
          </div>
          <div class="sc-ma-counter sc-ma-counter--sm">
            <strong data-el="ma-bars">${ma.barsRemaining}</strong>
            <span>${this.t('ТАКТОВ', 'BARS')}</span>
          </div>
        </div>

        <button type="button" class="sc-tset-drawer-launch ${s.tenTrackSet.isRunning ? 'is-live' : ''}" data-jump-view="MIXAUTO">
          <div class="sc-tset-drawer-launch-copy">
            <span>${this.t('АВТО-DJ ТРЕКЕР · МУЛЬТИПЛЕЕР', '10-TRACK AUTO-DJ TRACKER')} · ${String(s.tenTrackSet.activeIndex + 1).padStart(2, '0')}/10</span>
            <strong>${s.tenTrackSet.isRunning ? this.t('В эфире · Открыть Авто-DJ Трекер →', 'Live · Open Auto-DJ Tracker →') : this.t('Открыть сводящий Авто-DJ Трекер →', 'Open 10-Track Auto-DJ Tracker →')}</strong>
          </div>
          <em class="sc-tset-drawer-badge">${s.tenTrackSet.isRunning ? 'LIVE' : '10-MIX'}</em>
        </button>

        <section class="sc-ma-timeline-card">
          <canvas class="sc-ma-canvas" data-canvas="mixauto-blend"></canvas>
        </section>

        <div class="sc-ap-control-row">
          <div class="sc-ap-bars-group" role="group" aria-label="Transition phrase length">
            ${barOptions
              .map(
                (b) => `
              <button type="button" class="sc-ap-bar-btn ${ma.transitionBars === b ? 'is-active' : ''}" data-ma-bars="${b}">
                ${b} ${this.t('Тактов', 'Bars')}
              </button>`
              )
              .join('')}
          </div>
          <button type="button" class="sc-ap-cont-btn ${ma.continuousMode ? 'is-armed' : ''}" data-toggle-continuous-auto="1" data-el="ma-cont-btn">
            ${ma.continuousMode ? this.t('Нон-стоп сет · ВКЛ', 'Continuous Set · ON') : this.t('Нон-стоп сет · ВЫКЛ', 'Continuous Set · OFF')}
          </button>
        </div>

        <div class="sc-ma-modes sc-ma-modes--carbon">
          ${styles
            .map(
              (st) => `
            <button type="button" class="sc-ma-mode ${ma.style === st.id ? 'is-active' : ''}" data-ma-style="${st.id}">
              ${st.label}
            </button>`
            )
            .join('')}
        </div>

        <button type="button" class="sc-ma-takeover ${ma.active ? 'is-live' : ''}" data-action="toggle-mixauto" data-el="ma-btn">
          ${ma.active ? this.t('Взять управление вручную', 'Manual Takeover') : this.t('Запустить Авто-Сведение A ⇄ B', 'Launch Auto-Pilot Blend')}
        </button>

        <section class="sc-autore-section" aria-label="4-Bar Phrase Auto-Remix Macros">
          <div class="sc-autore-head">
            <span class="sc-autore-k">${this.t('4-тактовый Авто-Ремикс', '4-Bar Live Auto-Remix')}</span>
            <span class="sc-autore-val" data-el="autore-label">${escapeHtml(ma.autoRemixLabel)}</span>
          </div>
          <div class="sc-autore-phase-track">
            <span class="sc-autore-phase-fill" data-el="autore-phase-fill" style="width:${(ma.autoRemixPhase * 100).toFixed(1)}%"></span>
          </div>
          <div class="sc-autore-grid">
            ${remixPresets
              .map(
                (rp) => `
              <button type="button" class="sc-autore-btn ${ma.autoRemixPreset === rp.id ? 'is-active' : ''}" data-autore-preset="${rp.id}">
                ${rp.label}
              </button>`
              )
              .join('')}
          </div>
        </section>
      </div>
    `;
  }

  private renderProDeckInnerHTML(): string {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;

    const renderDeckProBlock = (deckId: DeckId, d: DeckRuntimeState) => {
      const lower = deckId.toLowerCase();
      return `
        <section class="sc-pro-deck-card">
          <div class="sc-pro-deck-head">
            <strong class="sc-col-tag sc-col-tag--${lower}">${this.t('Дека', 'Deck')} ${deckId} · ${escapeHtml(d.title)}</strong>
            <span class="sc-tempo-val" data-el="pitch-val-${deckId}">${d.pitchOffsetPercent >= 0 ? '+' : ''}${d.pitchOffsetPercent.toFixed(1)}%</span>
          </div>

          <div class="sc-hotcue-strip" aria-label="Deck ${deckId} Hot Cues">
            ${[0, 1, 2, 3]
              .map(
                (slot) => `
              <button type="button" class="sc-hc-pad sc-hc-pad--${lower} ${d.hotCues[slot] !== null && d.hotCues[slot] !== undefined ? 'is-set' : ''}"
                data-hc-deck="${deckId}" data-hc-slot="${slot}" data-el="hc-${deckId}-${slot}">
                <span class="sc-hc-dot"></span>
                <span>Cue ${slot + 1}</span>
              </button>`
              )
              .join('')}
          </div>

          <div class="sc-loop-bar">
            <button type="button" class="sc-loop-act sc-slip-btn ${d.slipMode ? 'is-active' : ''}" data-action="slip-${deckId}" data-el="slip-${deckId}">Slip</button>
            <button type="button" class="sc-loop-act ${d.loopBeats > 0 ? 'is-active' : ''}" data-action="loop-${deckId}" data-el="loop-btn-${deckId}">Loop <span data-el="loop-val-${deckId}">${d.loopBeats > 0 ? `${d.loopBeats}B` : '4B'}</span></button>
            <button type="button" class="sc-loop-act sc-roll-btn ${d.loopRollBeats === 0.125 ? 'is-rolling' : ''}" data-roll-deck="${deckId}" data-roll-beats="0.125">⅛</button>
            <button type="button" class="sc-loop-act sc-roll-btn ${d.loopRollBeats === 0.25 ? 'is-rolling' : ''}" data-roll-deck="${deckId}" data-roll-beats="0.25">¼</button>
            <button type="button" class="sc-loop-act sc-roll-btn ${d.loopRollBeats === 0.5 ? 'is-rolling' : ''}" data-roll-deck="${deckId}" data-roll-beats="0.5">½</button>
            <button type="button" class="sc-loop-act" data-action="jump-back-${deckId}">−4B</button>
            <button type="button" class="sc-loop-act" data-action="jump-fwd-${deckId}">+4B</button>
          </div>

          <div class="sc-pro-pitch-row">
            <span class="sc-studio-k">${this.t('Темп', 'Tempo')}</span>
            <input type="range" min="-12" max="12" step="0.1" value="${d.pitchOffsetPercent.toFixed(1)}" class="sc-range-cyan" data-pitch-slider="${deckId}" aria-label="Deck ${deckId} tempo pitch" />
            <button type="button" class="sc-mono-btn" data-action="key-${deckId}">0%</button>
          </div>
        </section>
      `;
    };

    return `
      <div class="sc-drawer-stack">
        <section class="sc-pro-phase-card">
          <div class="sc-pro-deck-head">
            <span class="sc-studio-k">${this.t('Выравнивание бит-фазы', 'Beat Phase Alignment')}</span>
            <button type="button" class="sc-mono-btn" data-tap-tempo="1">Tap Tempo</button>
          </div>
          <div class="sc-phase-bar-wrap sc-phase-bar-wrap--drawer">
            <canvas class="sc-phase-canvas" data-canvas="phase-meter"></canvas>
          </div>
        </section>

        ${renderDeckProBlock('A', dA)}
        ${renderDeckProBlock('B', dB)}
      </div>
    `;
  }

  // =========================================================================
  // VIEW 1B: MULTI-PLAYER TRACKER AUTO-DJ & LIVE DJ MIXER CONSOLE (10 TRACKS)
  // =========================================================================
  private renderTenTrackMixView(): void {
    const s = this.engine.state;
    const set = s.tenTrackSet;
    const ma = s.mixAuto;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const activeTrack = set.tracks[set.activeIndex] ?? set.tracks[0];
    const nextTrack = set.tracks[set.nextIndex] ?? set.tracks[1] ?? set.tracks[0];
    const ins = set.currentInsight;

    // Preserve scroll offsets across structural re-renders so clicking tracks/bridges never snaps back
    const prevViewEl = this.viewHost.querySelector<HTMLElement>('.sc-tset-view');
    const prevConveyorEl = this.viewHost.querySelector<HTMLElement>('.sc-tset-conveyor');
    const prevViewScrollTop = prevViewEl ? prevViewEl.scrollTop : 0;
    const prevConveyorScrollLeft = prevConveyorEl ? prevConveyorEl.scrollLeft : 0;
    const activeSlotChanged = this.lastRenderedTenTrackActiveIdx !== set.activeIndex;
    this.lastRenderedTenTrackActiveIdx = set.activeIndex;

    const styles: Array<{ id: MixAutoStyle; label: string; short: string }> = [
      { id: 'BASS_SWAP', label: this.t('Обмен баса', 'Bass Swap'), short: 'BASS' },
      { id: 'FILTER_SWEEP', label: this.t('Фильтр-свип', 'Filter Sweep'), short: 'FLT' },
      { id: 'STEM_DROP', label: this.t('Стем-дроп', 'Stem Drop'), short: 'STEM' },
      { id: 'ECHO_OUT', label: this.t('Эхо-уход', 'Echo Out'), short: 'ECHO' },
      { id: 'ENERGY', label: this.t('Разгон', 'Energy Lift'), short: 'LIFT' },
      { id: 'CUT', label: this.t('Резкий кат', 'Cut Slam'), short: 'CUT' },
    ];
    const barOptions: Array<4 | 8 | 16> = [4, 8, 16];

    const stageLabels: Record<typeof set.phaseStage, string> = {
      STANDBY: this.t('ОЖИДАНИЕ', 'STANDBY'),
      PLAYING: this.t('В ЭФИРЕ', 'ON AIR'),
      CUE_LOCK: this.t('ЗАХВАТ ФАЗЫ', 'PHASE LOCK'),
      PHRASE_BLEND: this.t('ВХОД ФРАЗЫ', 'PHRASE BLEND'),
      BASS_SWAP: this.t('ОБМЕН БАСА', 'BASS SWAP'),
      RELEASE: this.t('ВЫХОД НА ТРЕК', 'TRACK RELEASE'),
    };

    const styleShort = (st: MixAutoStyle): string =>
      styles.find((x) => x.id === st)?.short ?? 'MIX';

    const conveyorHTML = set.tracks
      .map((tr, idx) => {
        const isCurrent = idx === set.activeIndex;
        const isNext = idx === set.nextIndex;
        const isDone = set.isRunning && idx < set.activeIndex;
        const statusLabel = isCurrent
          ? ma.active
            ? this.t('УХОДИТ', 'OUTGOING')
            : this.t('В ЭФИРЕ', 'ON AIR')
          : isNext
            ? ma.active
              ? this.t('ВХОДИТ', 'INCOMING')
              : this.t('СЛЕДУЮЩИЙ', 'NEXT UP')
            : isDone
              ? this.t('СВЕДЁН', 'MIXED')
              : tr.role;

        const bridgeInsight = set.transitionInsights[idx];
        const bridgeHTML =
          idx < set.tracks.length - 1 && bridgeInsight
            ? `
              <button
                type="button"
                class="sc-tset-bridge ${isCurrent ? 'is-live' : ''} is-tag-${bridgeInsight.camelotTag.toLowerCase()}"
                data-set-bridge-style="${idx}"
                title="${this.t(`Нажмите, чтобы сменить стиль перехода ${String(idx + 1).padStart(2, '0')}→${String(idx + 2).padStart(2, '0')}`, `Click to cycle transition style ${String(idx + 1).padStart(2, '0')}→${String(idx + 2).padStart(2, '0')}`)}: ${escapeHtml(bridgeInsight.camelotRelation)}"
              >
                <span class="sc-tset-bridge-style">${styleShort(tr.transitionStyle)}</span>
                <span class="sc-tset-bridge-score">${bridgeInsight.harmonicScore}%</span>
              </button>
            `
            : idx === set.tracks.length - 1
              ? `
              <button
                type="button"
                class="sc-tset-bridge sc-tset-bridge--loop ${isCurrent ? 'is-live' : ''}"
                data-set-bridge-style="${idx}"
                title="${this.t('Переход в начало сета 10→01 (цикл)', 'Loop transition 10→01')}"
              >
                <span class="sc-tset-bridge-style">${styleShort(tr.transitionStyle)}</span>
                <span class="sc-tset-bridge-score">↻ 01</span>
              </button>
            `
              : '';

        return `
          <div class="sc-tset-slot-wrap">
            <article
              class="sc-tset-track ${isCurrent ? 'is-active' : ''} ${isNext ? 'is-next' : ''} ${isDone ? 'is-done' : ''}"
              data-set-jump="${idx}"
              role="button"
              tabindex="0"
              aria-label="${this.t('Трек', 'Track')} ${idx + 1}: ${escapeHtml(tr.title)}"
            >
              <div class="sc-tset-track-top">
                <span class="sc-tset-num">${String(idx + 1).padStart(2, '0')}</span>
                <span class="sc-tset-state">${statusLabel}</span>
                <div class="sc-tset-slot-tools">
                  ${
                    idx > 0
                      ? `<button type="button" class="sc-tset-move-btn" data-set-swap-a="${idx}" data-set-swap-b="${idx - 1}" title="${this.t('Сдвинуть левее', 'Move earlier')}" aria-label="Move track ${idx + 1} left">‹</button>`
                      : ''
                  }
                  ${
                    idx < set.tracks.length - 1
                      ? `<button type="button" class="sc-tset-move-btn" data-set-swap-a="${idx}" data-set-swap-b="${idx + 1}" title="${this.t('Сдвинуть правее', 'Move later')}" aria-label="Move track ${idx + 1} right">›</button>`
                      : ''
                  }
                  <button
                    type="button"
                    class="sc-tset-upload-btn ${tr.isCustomFile ? 'has-file' : ''}"
                    data-set-upload-slot="${idx}"
                    title="${this.t(`Загрузить свой аудиофайл в слот ${String(idx + 1).padStart(2, '0')}`, `Load custom audio file into slot ${String(idx + 1).padStart(2, '0')}`)}"
                    aria-label="Load file into slot ${idx + 1}"
                  >+</button>
                </div>
              </div>
              <strong class="sc-tset-title">${escapeHtml(tr.title)}</strong>
              <div class="sc-tset-meta">
                <span class="sc-tset-cam">${escapeHtml(tr.camelotKey)}</span>
                <span class="sc-tset-bpm">${tr.bpm.toFixed(0)} BPM</span>
                <span class="sc-tset-energy-num">E${tr.energy}</span>
              </div>
              <div class="sc-tset-ebar" aria-hidden="true">
                <span style="width:${tr.energy * 10}%"></span>
              </div>
            </article>
            ${bridgeHTML}
          </div>
        `;
      })
      .join('');

    const phasePct = Math.round(set.phaseCoherence * 100);
    const subSafe = set.bassClashRisk < 0.32;

    this.viewHost.innerHTML = `
      <section class="sc-tset-view" aria-label="Multi-Player Tracker Auto-DJ & Live DJ Mixer">
        <header class="sc-tset-topbar">
          <div class="sc-tset-brand">
            <div class="sc-tset-title-row">
              <span class="sc-tset-kicker">${this.t('СВОДЯЩИЙ МУЛЬТИПЛЕЕР · АВТО-DJ ТРЕКЕР', 'MULTI-PLAYER TRACKER · AUTO-DJ MIXER')}</span>
              <span class="sc-tset-progress-badge ${set.isRunning ? 'is-live' : ''}" data-el="tset-progress">
                ${this.t('ТРЕК', 'TRACK')} ${String(set.activeIndex + 1).padStart(2, '0')} / 10
              </span>
            </div>
            <p class="sc-tset-status" data-el="tset-status">${escapeHtml(ma.statusText)}</p>
          </div>

          <div class="sc-tset-actions">
            <div class="sc-tset-hold-group" role="group" aria-label="${this.t('Длина соло-участка перед сведением', 'Solo hold bars before transition')}">
              <span class="sc-tset-hold-lbl">${this.t('СОЛО', 'HOLD')}</span>
              ${barOptions
                .map(
                  (b) => `
                <button type="button" class="sc-tset-hold-btn ${set.autoHoldBars === b ? 'is-active' : ''}" data-set-hold="${b}">${b}B</button>`
                )
                .join('')}
            </div>
            <button type="button" class="sc-tset-btn" data-set-batch-upload="1" title="${this.t('Загрузить сразу несколько своих треков (MP3/WAV/FLAC) в очередь мультиплеера', 'Batch-load multiple audio tracks into the 10-track set queue')}">
              ${this.t('+ Загрузить треки в сет', '+ Load Tracks to Set')}
            </button>
            <button type="button" class="sc-tset-btn" data-set-optimize="1" title="${this.t('Авто-сортировка 10 треков по колесу Камелот и кривой энергии', 'Auto-sort 10 tracks by Camelot wheel & energy curve')}">
              ${this.t('Камелот Сорт', 'Camelot Sort')}
            </button>
            <button type="button" class="sc-tset-btn" data-export-slides="1" title="${this.t('Экспортировать 10-трековый сет и маршрут Камелот в презентацию Google Slides', 'Export 10-track set & Camelot route to Google Slides')}">
              ${this.t('↗ Google Slides', '↗ Google Slides')}
            </button>
            <button type="button" class="sc-tset-btn sc-tset-btn--next ${ma.active ? 'is-busy' : ''}" data-set-next="1" data-el="tset-next-btn">
              ${ma.active ? `${this.t('Идёт', 'Mixing')} · ${ma.barsRemaining}B` : this.t('Свести сейчас →', 'Mix Next Now →')}
            </button>
            <button type="button" class="sc-tset-btn sc-tset-btn--primary ${set.isRunning ? 'is-live' : ''}" data-set-start="1" data-el="tset-start-btn">
              ${set.isRunning ? this.t('■ Стоп Авто-DJ', '■ Stop Auto-DJ') : this.t('▶ Старт Авто-DJ Сет', '▶ Start Auto-DJ Set')}
            </button>
          </div>
        </header>

        <!-- EMBEDDED LIVE DUAL-DECK DJ MIXER CONSOLE INSIDE AUTO-DJ TRACKER -->
        <section class="sc-tset-journey-card" aria-label="${this.t('Живой пульт DJ-микшера Дека A ⇄ Дека B', 'Live Dual-Deck DJ Mixer Console A ⇄ B')}">
          <div class="sc-tset-card-head">
            <div class="sc-tset-card-title">
              <strong>${this.t('ЖИВОЙ ПУЛЬТ DJ-МИКШЕРА · ДЕКА A ⇄ ДЕКА B + КРОССФЕЙДЕР', 'LIVE DJ MIXER CONSOLE · DECK A ⇄ DECK B + CROSSFADER')}</strong>
              <span>${this.t('Управляйте деками, эквалайзером (Kill), обменом баса, 3× Плёнка-Холд и кроссфейдером прямо в Авто-DJ трекере', 'Control Deck A/B transport, EQ Kills, Bass Swap, 3× Tape Hold Slowdown, and Crossfader directly inside the tracker')}</span>
            </div>
            <div class="sc-tset-actions">
              <button type="button" class="sc-tset-btn" data-tactile-press="1" data-bass-swap="1">${this.t('ОБМЕН БАСА A⇄B', 'BASS SWAP A⇄B')}</button>
              <button type="button" class="sc-tset-btn ${dA.tapeHoldSlowdown || dB.tapeHoldSlowdown ? 'sc-tset-btn--next' : ''}" data-tactile-press="1" data-stop-hold="1">${this.t('СТОП ХОЛД', 'STOP HOLD')}</button>
              <button type="button" class="sc-tset-btn" data-open-view="CONTROL">${this.t('Открыть 2 винил-деки →', 'Open Full Vinyl Decks →')}</button>
            </div>
          </div>

          <div class="sc-tset-micro-head" style="gap:12px;flex-wrap:wrap;margin-top:6px;">
            <!-- DECK A MINI MIXER STRIP -->
            <div style="flex:1 1 260px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                <span class="sc-deck-dot sc-deck-dot--a">A</span>
                <button type="button" class="sc-track-btn" data-load-deck="A" title="${this.t('Загрузить трек в Деку A', 'Load track into Deck A')}" style="max-width:160px;">
                  <span class="sc-track-title" data-el="title-A">${escapeHtml(dA.title)}</span>
                </button>
                <span class="sc-bpm sc-bpm--a" data-el="bpm-A">${dA.bpm.toFixed(1)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button type="button" class="sc-tset-hold-btn ${dA.isPlaying ? 'is-active' : ''}" data-tactile-press="1" data-action="play-A" data-el="play-A" title="${this.t('1× Старт · 2× Стоп · 3× Плёнка Холд', '1× Play · 2× Off · 3× Tape Hold Slowdown')}">
                  ${dA.tapeHoldSlowdown ? this.t('ПЛЁНКА ХОЛД', 'TAPE HOLD') : dA.isPlaying ? this.t('ПАУЗА', 'PAUSE') : this.t('СТАРТ', 'PLAY')}
                </button>
                <button type="button" class="sc-tset-hold-btn ${dA.isSync ? 'is-active' : ''}" data-tactile-press="1" data-action="sync-A" data-el="sync-A">SYNC</button>
                <button type="button" class="sc-tset-hold-btn ${dA.killLow ? 'is-active' : ''}" data-tactile-press="1" data-eq-kill-hold="A:low" data-el="kill-low-A" title="${this.t('Срез Баса Деки A', 'Deck A Low Kill')}">LOW</button>
                <button type="button" class="sc-tset-hold-btn ${dA.killMid ? 'is-active' : ''}" data-tactile-press="1" data-eq-kill-hold="A:mid" data-el="kill-mid-A" title="${this.t('Срез СЧ Деки A', 'Deck A Mid Kill')}">MID</button>
                <button type="button" class="sc-tset-hold-btn ${dA.killHigh ? 'is-active' : ''}" data-tactile-press="1" data-eq-kill-hold="A:high" data-el="kill-high-A" title="${this.t('Срез ВЧ Деки A', 'Deck A High Kill')}">HI</button>
              </div>
            </div>

            <!-- LIVE CROSSFADER A <-> B -->
            <div style="flex:1 1 220px;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);">
              <span class="sc-xf-label sc-xf-label--a">A</span>
              <div class="sc-xf-track sc-xf-track--magvel sc-wedj-xf-track" data-crossfader="1" style="flex:1;min-width:110px;" title="${this.t('Кроссфейдер A ⟷ B · Двойной тап = центр', 'Crossfader A ⟷ B · Double-tap center')}">
                <div class="sc-xf-slot"></div>
                <div class="sc-xf-thumb sc-xf-thumb--magvel" data-el="xf-thumb"></div>
              </div>
              <span class="sc-xf-label sc-xf-label--b">B</span>
            </div>

            <!-- DECK B MINI MIXER STRIP -->
            <div style="flex:1 1 260px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                <span class="sc-deck-dot sc-deck-dot--b">B</span>
                <button type="button" class="sc-track-btn" data-load-deck="B" title="${this.t('Загрузить трек в Деку B', 'Load track into Deck B')}" style="max-width:160px;">
                  <span class="sc-track-title" data-el="title-B">${escapeHtml(dB.title)}</span>
                </button>
                <span class="sc-bpm sc-bpm--b" data-el="bpm-B">${dB.bpm.toFixed(1)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button type="button" class="sc-tset-hold-btn ${dB.isPlaying ? 'is-active' : ''}" data-tactile-press="1" data-action="play-B" data-el="play-B" title="${this.t('1× Старт · 2× Стоп · 3× Плёнка Холд', '1× Play · 2× Off · 3× Tape Hold Slowdown')}">
                  ${dB.tapeHoldSlowdown ? this.t('ПЛЁНКА ХОЛД', 'TAPE HOLD') : dB.isPlaying ? this.t('ПАУЗА', 'PAUSE') : this.t('СТАРТ', 'PLAY')}
                </button>
                <button type="button" class="sc-tset-hold-btn ${dB.isSync ? 'is-active' : ''}" data-tactile-press="1" data-action="sync-B" data-el="sync-B">SYNC</button>
                <button type="button" class="sc-tset-hold-btn ${dB.killLow ? 'is-active' : ''}" data-tactile-press="1" data-eq-kill-hold="B:low" data-el="kill-low-B" title="${this.t('Срез Баса Деки B', 'Deck B Low Kill')}">LOW</button>
                <button type="button" class="sc-tset-hold-btn ${dB.killMid ? 'is-active' : ''}" data-tactile-press="1" data-eq-kill-hold="B:mid" data-el="kill-mid-B" title="${this.t('Срез СЧ Деки B', 'Deck B Mid Kill')}">MID</button>
                <button type="button" class="sc-tset-hold-btn ${dB.killHigh ? 'is-active' : ''}" data-tactile-press="1" data-eq-kill-hold="B:high" data-el="kill-high-B" title="${this.t('Срез ВЧ Деки B', 'Deck B High Kill')}">HI</button>
              </div>
            </div>
          </div>
        </section>

        <section class="sc-tset-journey-card" aria-label="${this.t('Панорамная карта энергии и гармонии 10 треков', 'Panoramic 10-Track Harmony & Energy Map')}">
          <div class="sc-tset-card-head">
            <div class="sc-tset-card-title">
              <strong>${this.t('КАРТА СЕТА 10 ТРЕКОВ · ГАРМОНИЯ КАМЕЛОТ И ЭНЕРГИЯ', '10-TRACK SET ARC · CAMELOT HARMONY & ENERGY')}</strong>
              <span>${this.t('Клик по узлу 01–10 — мгновенный переход к треку · Цвет моста показывает родство тональностей', 'Click node 01–10 to jump directly · Bridge color indicates Camelot harmonic compatibility')}</span>
            </div>
            <div class="sc-tset-legend">
              <span class="is-lime"><i></i>LOCK / LIFT</span>
              <span class="is-cyan"><i></i>MOOD / BOOST</span>
              <span class="is-amber"><i></i>BRIDGE</span>
            </div>
          </div>
          <div class="sc-tset-journey-wrap">
            <canvas class="sc-tset-journey-canvas" data-canvas="set-journey"></canvas>
          </div>
        </section>

        <div class="sc-tset-core-grid">
          <section class="sc-tset-micro-card" aria-label="4-layer active transition microscope">
            <div class="sc-tset-micro-head">
              <div class="sc-tset-pair">
                <span class="sc-tset-pair-out">
                  <b>${String(set.activeIndex + 1).padStart(2, '0')}</b>
                  <span class="sc-tset-pair-name">${escapeHtml(activeTrack.title)}</span>
                  <em>${activeTrack.bpm.toFixed(0)} · ${escapeHtml(activeTrack.camelotKey)}</em>
                </span>
                <span class="sc-tset-pair-arrow" aria-hidden="true">→</span>
                <span class="sc-tset-pair-in">
                  <b>${String(set.nextIndex + 1).padStart(2, '0')}</b>
                  <span class="sc-tset-pair-name">${escapeHtml(nextTrack.title)}</span>
                  <em>${nextTrack.bpm.toFixed(0)} · ${escapeHtml(nextTrack.camelotKey)}</em>
                </span>
              </div>
              <div class="sc-tset-stage-wrap">
                <span class="sc-tset-stage-pill" data-el="tset-stage">${stageLabels[set.phaseStage]}</span>
                <span class="sc-tset-bars-rem" data-el="tset-bars-rem">${ma.active ? `${ma.barsRemaining}B` : `${activeTrack.transitionBars}B`}</span>
              </div>
            </div>

            <div class="sc-tset-micro-wrap">
              <canvas class="sc-tset-micro-canvas" data-canvas="mixauto-blend"></canvas>
            </div>

            <div class="sc-tset-micro-controls">
              <div class="sc-tset-style-row" role="group" aria-label="${this.t('Стиль сведения активной пары', 'Active transition style')}">
                ${styles
                  .map(
                    (st) => `
                  <button type="button" class="sc-tset-style-btn ${activeTrack.transitionStyle === st.id ? 'is-active' : ''}" data-set-active-style="${st.id}">
                    ${st.label}
                  </button>`
                  )
                  .join('')}
              </div>
              <div class="sc-tset-bars-row" role="group" aria-label="${this.t('Длина фразы сведения', 'Transition phrase length')}">
                ${barOptions
                  .map(
                    (b) => `
                  <button type="button" class="sc-tset-bar-btn ${activeTrack.transitionBars === b ? 'is-active' : ''}" data-set-active-bars="${b}">
                    ${b} ${this.t('Тактов', 'Bars')}
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          </section>

          <aside class="sc-tset-meaning-card" aria-label="Mix intelligence and spectral band balance">
            <div class="sc-tset-meaning-top">
              <div>
                <span class="sc-tset-kicker">${this.t('АНАЛИЗ СВЕДЕНИЯ', 'MIX INTELLIGENCE')}</span>
                <strong class="sc-tset-rel">${escapeHtml(ins.camelotRelation)}</strong>
              </div>
              <div class="sc-tset-score-box is-tag-${ins.camelotTag.toLowerCase()}">
                <strong>${ins.harmonicScore}%</strong>
                <span>${ins.camelotTag}</span>
              </div>
            </div>

            <div class="sc-tset-telemetry-strip" aria-label="Live mix quality telemetry">
              <div class="sc-tset-stat">
                <span>${this.t('ФАЗА', 'PHASE')}</span>
                <strong data-el="tset-phase">${phasePct}%</strong>
              </div>
              <div class="sc-tset-stat">
                <span>${this.t('САБ-БАС', 'SUB-BASS')}</span>
                <strong data-el="tset-subsafe" class="${subSafe ? 'is-good' : 'is-warn'}">${subSafe ? this.t('ЧИСТО', 'CLEAN') : this.t('КОНТРОЛЬ', 'GUARD')}</strong>
              </div>
              <div class="sc-tset-stat">
                <span>${this.t('ХЭДРУМ', 'HEADROOM')}</span>
                <strong data-el="tset-headroom">${set.headroomDb.toFixed(1)} dB</strong>
              </div>
            </div>

            <p class="sc-tset-meaning-text">${escapeHtml(ins.meaning)}</p>

            <div class="sc-tset-logic-list">
              <div class="sc-tset-logic-row">
                <span>${this.t('ТЕМП И СЕТКА', 'TEMPO & GRID')}</span>
                <p>${escapeHtml(ins.tempoStrategy)}</p>
              </div>
              <div class="sc-tset-logic-row">
                <span>${this.t('ПЕРЕДАЧА САБА', 'BASS HANDOFF')}</span>
                <p>${escapeHtml(ins.bassStrategy)}</p>
              </div>
              <div class="sc-tset-logic-row">
                <span>${this.t('ВОКАЛ И СЕРЕДИНА', 'VOCALS & MIDS')}</span>
                <p>${escapeHtml(ins.vocalStrategy)}</p>
              </div>
            </div>

            <div class="sc-tset-bands-panel" aria-label="Live band handoff">
              <div class="sc-tset-bands-head">
                <span>${this.t('ЖИВОЙ ОБМЕН ПОЛОС (OUT → IN)', 'LIVE BAND HANDOFF (OUT → IN)')}</span>
                <span data-el="tset-clash-pct">${this.t('КОНФЛИКТ САБА', 'BASS CLASH')}: ${Math.round(set.bassClashRisk * 100)}%</span>
              </div>
              ${(['low', 'mid', 'high'] as const)
                .map((band) => {
                  const lbl = band === 'low' ? 'LOW' : band === 'mid' ? 'MID' : 'HIGH';
                  return `
                  <div class="sc-tset-band-row">
                    <span class="sc-tset-band-lbl">${lbl}</span>
                    <div class="sc-tset-band-dual">
                      <div class="sc-tset-band-track sc-tset-band-track--out">
                        <span data-el="tset-out-${band}" style="width:${(set.outBands[band] * 100).toFixed(0)}%"></span>
                      </div>
                      <div class="sc-tset-band-track sc-tset-band-track--in">
                        <span data-el="tset-in-${band}" style="width:${(set.inBands[band] * 100).toFixed(0)}%"></span>
                      </div>
                    </div>
                  </div>
                `;
                })
                .join('')}
            </div>
          </aside>
        </div>

        <section class="sc-tset-conveyor-card" aria-label="${this.t('Очередь из 10 треков и настройка мостов сведения', '10-Track Multi-Player Queue & Transition Bridges')}">
          <div class="sc-tset-card-head">
            <div class="sc-tset-card-title">
              <strong>${this.t('ОЧЕРЕДЬ МУЛЬТИПЛЕЕРА (10 ТРЕКОВ) · МОСТЫ СВЕДЕНИЯ', 'MULTI-PLAYER QUEUE (10 TRACKS) · TRANSITION BRIDGES')}</strong>
              <span>${this.t('Клик по треку — переход · ‹ › — поменять порядок · Мост — стиль сведения · «+» — загрузить свой файл', 'Click track to jump · ‹ › reorder · Bridge cycles transition style · "+" loads your audio file')}</span>
            </div>
          </div>
          <div class="sc-tset-conveyor">${conveyorHTML}</div>
        </section>
      </section>
    `;

    // Restore scroll offsets seamlessly so interacting with slots/bridges never jumps the view
    const nextViewEl = this.viewHost.querySelector<HTMLElement>('.sc-tset-view');
    const nextConveyorEl = this.viewHost.querySelector<HTMLElement>('.sc-tset-conveyor');
    if (nextViewEl && prevViewScrollTop > 0) {
      nextViewEl.scrollTop = prevViewScrollTop;
    }
    if (nextConveyorEl) {
      if (prevConveyorScrollLeft > 0) {
        nextConveyorEl.scrollLeft = prevConveyorScrollLeft;
      }
      if (activeSlotChanged && set.isRunning) {
        const activeCard = nextConveyorEl.querySelector<HTMLElement>('.sc-tset-track.is-active');
        activeCard?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    }

    // Bind 10-Track Mix Director controls
    this.viewHost
      .querySelector<HTMLElement>('[data-set-batch-upload]')
      ?.addEventListener('click', () => {
        this.fileInputSetBatch.click();
      });

    this.viewHost
      .querySelector<HTMLElement>('[data-set-start]')
      ?.addEventListener('click', () => {
        if (this.engine.state.tenTrackSet.isRunning) {
          this.engine.stopTenTrackSet();
          this.showToast(
            this.t('Авто-DJ Трекер остановлен', 'Auto-DJ Tracker stopped'),
            'cyan'
          );
        } else {
          void this.engine.startTenTrackSet();
          this.showToast(
            this.t('Авто-DJ Трекер запущен', 'Auto-DJ Tracker started'),
            'green'
          );
        }
      });

    this.viewHost
      .querySelector<HTMLElement>('[data-set-next]')
      ?.addEventListener('click', () => {
        void this.engine.triggerNextSetTransition();
      });

    this.viewHost
      .querySelector<HTMLElement>('[data-set-optimize]')
      ?.addEventListener('click', () => {
        if (this.engine.state.mixAuto.active) {
          this.showToast(
            this.t('Дождитесь завершения текущего перехода', 'Wait for current transition to finish'),
            'orange'
          );
          return;
        }
        this.engine.optimizeSetHarmonicOrder();
        this.showToast(
          this.t(
            '10 треков выстроены по гармонии Камелот и кривой энергии',
            '10 tracks sorted by Camelot harmony & energy curve'
          ),
          'green'
        );
      });

    this.viewHost
      .querySelector<HTMLElement>('[data-export-slides]')
      ?.addEventListener('click', () => {
        void this.handleCreateDjSetSlidesPresentation();
      });

    this.viewHost.querySelectorAll<HTMLElement>('[data-set-hold]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = Number(btn.dataset.setHold) as 4 | 8 | 16;
        this.engine.setTenTrackHoldBars(b);
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-set-active-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.setActiveStyle as MixAutoStyle;
        this.engine.setTrackTransitionStyle(this.engine.state.tenTrackSet.activeIndex, st);
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-set-active-bars]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = Number(btn.dataset.setActiveBars) as 4 | 8 | 16;
        this.engine.setTrackTransitionBars(this.engine.state.tenTrackSet.activeIndex, b);
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-set-jump]').forEach((card) => {
      const jump = () => {
        const idx = Number(card.dataset.setJump);
        void this.engine.jumpToSetTrack(idx);
      };
      card.addEventListener('click', (e) => {
        if (
          (e.target as HTMLElement)?.closest('[data-set-upload-slot]') ||
          (e.target as HTMLElement)?.closest('[data-set-swap-a]')
        ) {
          return;
        }
        jump();
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          jump();
        }
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-set-swap-a]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.engine.state.mixAuto.active) {
          this.showToast(
            this.t('Нельзя менять порядок во время перехода', 'Cannot reorder tracks during active transition'),
            'orange'
          );
          return;
        }
        const a = Number(btn.dataset.setSwapA);
        const b = Number(btn.dataset.setSwapB);
        this.engine.swapSetTracks(a, b);
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-set-upload-slot]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.targetSetSlot = Number(btn.dataset.setUploadSlot);
        this.fileInputSetSlot.click();
      });
    });

    const cycleStyles: MixAutoStyle[] = [
      'BASS_SWAP',
      'FILTER_SWEEP',
      'STEM_DROP',
      'ECHO_OUT',
      'ENERGY',
      'CUT',
    ];
    this.viewHost.querySelectorAll<HTMLElement>('[data-set-bridge-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.setBridgeStyle);
        const cur = this.engine.state.tenTrackSet.tracks[idx]?.transitionStyle ?? 'BASS_SWAP';
        const nextStyle = cycleStyles[(cycleStyles.indexOf(cur) + 1) % cycleStyles.length];
        this.engine.setTrackTransitionStyle(idx, nextStyle);
      });
    });

    // Interactive click-to-jump on panoramic 10-track journey canvas (exact padX parity with renderer)
    const journeyCanvas = this.viewHost.querySelector<HTMLCanvasElement>(
      '[data-canvas="set-journey"]'
    );
    if (journeyCanvas) {
      journeyCanvas.addEventListener('click', (ev) => {
        const rect = journeyCanvas.getBoundingClientRect();
        if (rect.width <= 0) return;
        const padX = Math.max(30, Math.min(48, rect.width * 0.045));
        const spanX = Math.max(10, rect.width - padX * 2);
        const norm = Math.max(0, Math.min(1, (ev.clientX - rect.left - padX) / spanX));
        const trackCount = Math.max(1, this.engine.state.tenTrackSet.tracks.length);
        const idx = Math.max(0, Math.min(trackCount - 1, Math.round(norm * (trackCount - 1))));
        void this.engine.jumpToSetTrack(idx);
      });
    }
  }

  // =========================================================================
  // VIEW 2: GROOVE — Smartphone Tap/Hold Pads & Steps + Clean Sub-Menus
  // =========================================================================
  private renderBuilderView(): void {
    const s = this.engine.state;
    const b = s.builder;
    const p = s.pads;
    const pageOffset = b.activePage * 16;
    const totalPages = b.stepCount / 16;
    const activeSurface: PadViewMode = p.viewMode === 'GRID' ? 'GRID' : 'PADS';
    const subTab = this.grooveSubTab;

    const gridHTML = `
      <div class="sc-seq-grid sc-seq-grid--minimal sc-seq-grid--edjing">
        ${BUILDER_LANES.map((lane, laneIdx) => {
          const isMuted = Boolean(b.laneMutes[laneIdx]);
          const customSmp = b.customSampleNames[laneIdx];
          const cells = Array.from({ length: 16 }, (_, i) => {
            const stepIdx = pageOffset + i;
            const vel = b.pattern[laneIdx]?.[stepIdx] ?? 0;
            const on = vel > 0;
            const isAccent = vel >= 0.98;
            return `
              <button type="button"
                class="sc-step-cell ${on ? 'is-on' : ''} ${isAccent ? 'is-accent' : ''} ${i % 4 === 0 ? 'is-bar' : ''}"
                data-lane="${laneIdx}"
                data-step="${stepIdx}"
                style="--lane-col:${lane.color}"
                title="Tap to toggle · Double-tap for Accent"
                aria-label="${lane.label} step ${stepIdx + 1}">
              </button>
            `;
          }).join('');
          return `
            <div class="sc-seq-row ${isMuted ? 'is-lane-muted' : ''}" data-seq-lane="${laneIdx}">
              <div class="sc-seq-lane-head sc-seq-lane-head--edjing">
                <button type="button" class="sc-lane-tap-mute ${isMuted ? 'is-muted' : ''}" data-builder-mute="${laneIdx}" style="--lane-col:${lane.color}" title="Tap to Mute ${lane.label}">
                  ${lane.label}
                </button>
                <button type="button" class="sc-lane-smp-btn ${customSmp ? 'has-sample' : ''}" data-builder-sample="${laneIdx}" title="Load custom sample">
                  ${customSmp ? '●' : '+'}
                </button>
              </div>
              ${cells}
            </div>
          `;
        }).join('')}
      </div>
    `;

    const repeatRateLabel = p.noteRepeatRate === 0 ? '1× · 2×OFF · 3×HOLD' : `1/${p.noteRepeatRate} · 3×HOLD`;
    const padsHTML = `
      <section class="sc-pad-surface sc-pad-surface--minimal sc-pad-surface--edjing" aria-label="16-pad velocity drum grid">
        <div class="sc-drum-pad-grid sc-drum-pad-grid--edjing">
          ${DRUM_PADS.map((pad) => {
            const customName =
              pad.voice === 'kick' ||
              pad.voice === 'clap' ||
              pad.voice === 'hat' ||
              pad.voice === 'perc' ||
              pad.voice === 'bass'
                ? b.customSampleNames[pad.laneIndex]
                : null;
            const isLatched = this.engine.isDrumPadLatched(pad.index);
            return `
              <button type="button"
                class="sc-drum-pad sc-drum-pad--edjing ${customName ? 'has-custom-sample' : ''} ${isLatched ? 'is-active' : ''}"
                data-drum-pad="${pad.index}"
                title="1 Tap = Normal · 2 Taps = Off · 3 Taps = Hold & Tape Slowdown"
                aria-label="Drum pad ${pad.label}, key ${pad.keyHint}">
                <span class="sc-drum-pad-key">${isLatched ? 'TAPE HOLD' : `${pad.keyHint} · ${repeatRateLabel}`}</span>
                <strong class="sc-drum-pad-name">${escapeHtml(customName ? customName.slice(0, 10) : pad.label)}</strong>
                <span class="sc-drum-pad-vel-track" aria-hidden="true">
                  <span class="sc-drum-pad-vel-fill"></span>
                </span>
              </button>
            `;
          }).join('')}
        </div>
      </section>
    `;

    let subPanelBodyHTML = '';
    if (subTab === 'LOOP') {
      const rates: Array<{ rate: NoteRepeatRate; title: string; sub: string }> = [
        { rate: 0, title: 'SINGLE HIT', sub: 'NO ROLL' },
        { rate: 4, title: '1/4 LOOP', sub: 'HOLD PAD' },
        { rate: 8, title: '1/8 ROLL', sub: 'HOLD PAD' },
        { rate: 16, title: '1/16 ROLL', sub: 'HOLD PAD' },
        { rate: 32, title: '1/32 RUSH', sub: 'HOLD PAD' },
      ];
      subPanelBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--5">
          ${rates
            .map(
              (r) => `
              <button type="button" class="sc-sub-btn ${p.noteRepeatRate === r.rate ? 'is-active' : ''}" data-tactile-press="1" data-pad-repeat="${r.rate}">
                <strong class="sc-sub-btn-main">${r.title}</strong>
                <small class="sc-sub-btn-sub">${r.sub}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-sub-action-row">
          <button type="button" class="sc-sub-chip ${p.fullVelocity ? 'is-active' : ''}" data-tactile-press="1" data-pad-fullvel="1">FULL VELOCITY</button>
          <button type="button" class="sc-sub-chip ${p.overdubRecording ? 'is-rec' : ''}" data-tactile-press="1" data-pad-overdub="1">${p.overdubRecording ? '● REC OVERDUB' : 'REC OVERDUB'}</button>
          <button type="button" class="sc-sub-chip" data-tactile-press="1" data-builder-rand="1">+ GENERATE BEAT</button>
          <button type="button" class="sc-sub-chip sc-sub-chip--danger" data-tactile-press="1" data-builder-clear="1">CLEAR</button>
        </div>
      `;
    } else if (subTab === 'STYLE') {
      const swings = [0, 18, 35, 52];
      subPanelBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--4">
          ${BUILDER_STYLES.map(
            (st, idx) => `
              <button type="button" class="sc-sub-btn ${b.styleIndex === idx ? 'is-active' : ''}" data-tactile-press="1" data-builder-style-idx="${idx}">
                <strong class="sc-sub-btn-main">${escapeHtml(st.name)}</strong>
                <small class="sc-sub-btn-sub">TAP LOAD</small>
              </button>
            `
          ).join('')}
        </div>
        <div class="sc-sub-action-row">
          ${swings
            .map(
              (sw) => `
              <button type="button" class="sc-sub-chip ${Math.abs(b.swingPercent - sw) <= 8 ? 'is-active' : ''}" data-tactile-press="1" data-builder-swing-btn="${sw}">
                SWING ${sw}%
              </button>
            `
            )
            .join('')}
          <button type="button" class="sc-sub-chip" data-tactile-press="1" data-builder-rand="1">+ VARIATION</button>
        </div>
      `;
    } else if (subTab === 'BANK') {
      subPanelBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--4">
          ${(['A', 'B', 'C', 'D'] as const)
            .map(
              (lbl, bankIdx) => `
              <button type="button" class="sc-sub-btn ${b.activeBank === bankIdx ? 'is-active' : ''}" data-tactile-press="1" data-builder-bank="${bankIdx}">
                <strong class="sc-sub-btn-main">BANK ${lbl}</strong>
                <small class="sc-sub-btn-sub">${b.activeBank === bankIdx ? 'ACTIVE' : 'TAP SWITCH'}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-sub-action-row">
          <button type="button" class="sc-sub-chip ${b.chainEnabled ? 'is-active' : ''}" data-tactile-press="1" data-builder-chain="1">CHAIN A→D</button>
          ${([16, 32, 64] as const)
            .map(
              (n) => `
              <button type="button" class="sc-sub-chip ${b.stepCount === n ? 'is-active' : ''}" data-tactile-press="1" data-builder-len="${n}">${n} STEPS</button>
            `
            )
            .join('')}
          <button type="button" class="sc-sub-chip ${b.routedToA ? 'is-active' : ''}" data-tactile-press="1" data-builder-route="A">DECK A</button>
          <button type="button" class="sc-sub-chip ${b.routedToB ? 'is-active' : ''}" data-tactile-press="1" data-builder-route="B">DECK B</button>
        </div>
      `;
    }

    const subTabs: Array<{ id: Exclude<GrooveSubTab, null>; label: string }> = [
      { id: 'LOOP', label: 'LOOP / ROLL' },
      { id: 'STYLE', label: 'STYLE / SWING' },
      { id: 'BANK', label: 'BANK / STEPS' },
    ];

    this.viewHost.innerHTML = `
      <div class="sc-narrow-frame sc-narrow-frame--wide sc-minimal-workspace sc-edjing-workspace">
        <header class="sc-minimal-topbar sc-minimal-topbar--edjing">
          <div class="sc-seg-group sc-seg-group--touch" role="tablist" aria-label="Groove surface mode">
            <button type="button" class="sc-seg-btn ${activeSurface === 'PADS' ? 'is-active' : ''}" data-pad-mode="PADS">Pads</button>
            <button type="button" class="sc-seg-btn ${activeSurface === 'GRID' ? 'is-active' : ''}" data-pad-mode="GRID">Steps</button>
          </div>

          <div class="sc-subtab-strip" role="tablist" aria-label="Groove sub-menus">
            ${subTabs
              .map(
                (t) => `
                <button type="button" class="sc-subtab-btn ${subTab === t.id ? 'is-active' : ''}" data-tactile-press="1" data-groove-subtab="${t.id}">
                  <span>${t.label}</span>
                </button>
              `
              )
              .join('')}
          </div>

          <div class="sc-minimal-topbar-right">
            <button type="button" class="sc-mono-btn sc-mono-btn--red sc-touch-btn" data-tactile-press="1" data-stop-hold="1" title="Stop all 3-tap Hold & Tape Slowdown">
              STOP HOLD
            </button>
            <button type="button" class="sc-route-btn sc-route-btn--play sc-touch-btn ${b.playing ? 'is-active' : ''}" data-tactile-press="1" data-builder-play="1">
              ${b.playing ? 'STOP' : 'PLAY'}
            </button>
          </div>
        </header>

        ${
          subTab
            ? `
          <section class="sc-sub-panel" role="region" aria-label="Groove ${subTab} controls">
            ${subPanelBodyHTML}
          </section>
        `
            : ''
        }

        ${
          activeSurface === 'GRID' && totalPages > 1
            ? `<div class="sc-builder-pages">
                ${Array.from({ length: totalPages }, (_, pg) => {
                  const start = pg * 16 + 1;
                  const end = pg * 16 + 16;
                  return `<button type="button" class="sc-page-btn ${b.activePage === pg ? 'is-active' : ''}" data-builder-page="${pg}">${start}–${end}</button>`;
                }).join('')}
              </div>`
            : ''
        }

        <div class="sc-groove-stage sc-groove-stage--${activeSurface.toLowerCase()}">
          ${activeSurface === 'GRID' ? gridHTML : padsHTML}
        </div>
      </div>
    `;
  }

  // =========================================================================
  // VIEW 3: SYNTH & SAMPLER — Smartphone Tap/Hold Pads + Simple Sub-Menus
  // =========================================================================
  private renderSynthView(): void {
    const s = this.engine.state;
    const sy = s.synth;
    const sm = s.sampler;
    const isSampler = sy.mode === 'SAMPLER';
    const subTab = this.synthSubTab;
    this.lastSynthViewKey = `${sy.mode}-${sy.presetIndex}-${sy.waveform}-${sy.lfoTarget}-${sy.lfoRateDiv}-${sy.octave}-${sy.scaleLock}-${sm.sourceName}-${sm.playbackMode}-${sm.chokeEnabled}-${sm.pitchSemitones}-${this.synthSubTab}-${this.synthVoicingMode}-${this.synthHoldLatch}-${this.synthArpLoopRate}`;

    const keyNotes = getKeyboardNotes(sy.octave, sy.scaleLock);
    const scaleNotes = keyNotes.slice(0, 8);
    const padDegrees = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
    const padRoles = ['ROOT', '2ND', '3RD', '4TH', '5TH', '6TH', '7TH', 'OCT'];

    const getVoicingOffsets = (padIndex: number): number[] => {
      if (this.synthVoicingMode === 'MONO') return [0];
      if (this.synthVoicingMode === 'POWER') return [0, 7, 12];
      if (sy.scaleLock === 'MAJOR') {
        const majorTriads: number[][] = [
          [0, 4, 7],
          [0, 3, 7],
          [0, 3, 7],
          [0, 4, 7],
          [0, 4, 7],
          [0, 3, 7],
          [0, 3, 6],
          [0, 4, 7],
        ];
        return majorTriads[padIndex % majorTriads.length];
      }
      const minorTriads: number[][] = [
        [0, 3, 7],
        [0, 3, 7],
        [0, 4, 7],
        [0, 3, 7],
        [0, 3, 7],
        [0, 4, 7],
        [0, 4, 7],
        [0, 3, 7],
      ];
      return minorTriads[padIndex % minorTriads.length];
    };

    const currentPresetName = SYNTH_PRESETS[sy.presetIndex]?.name ?? 'Custom';
    const cutoffText =
      sy.cutoffHz >= 1000
        ? `${(sy.cutoffHz / 1000).toFixed(1)}kHz`
        : `${Math.round(sy.cutoffHz)}Hz`;
    const arpText =
      this.synthArpLoopRate === 0 ? 'HOLD SUSTAIN' : `LOOP 1/${this.synthArpLoopRate}`;

    let synthSubBodyHTML = '';
    if (subTab === 'LOOP') {
      const arpRates: Array<{ rate: 0 | 4 | 8 | 16; label: string; sub: string }> = [
        { rate: 0, label: 'SUSTAIN', sub: 'HOLD NOTE' },
        { rate: 4, label: '1/4 LOOP', sub: 'HOLD PULSE' },
        { rate: 8, label: '1/8 ROLL', sub: 'HOLD ROLL' },
        { rate: 16, label: '1/16 ACID', sub: 'HOLD ARP' },
      ];
      const voicings: Array<{ id: 'MONO' | 'CHORD' | 'POWER'; label: string }> = [
        { id: 'MONO', label: 'BASS MONO' },
        { id: 'CHORD', label: 'CLUB CHORD' },
        { id: 'POWER', label: '5TH + OCT' },
      ];
      synthSubBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--4">
          ${arpRates
            .map(
              (a) => `
              <button type="button" class="sc-sub-btn ${this.synthArpLoopRate === a.rate ? 'is-active' : ''}" data-tactile-press="1" data-synth-arp="${a.rate}">
                <strong class="sc-sub-btn-main">${a.label}</strong>
                <small class="sc-sub-btn-sub">${a.sub}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-sub-action-row">
          ${voicings
            .map(
              (vm) => `
              <button type="button" class="sc-sub-chip ${this.synthVoicingMode === vm.id ? 'is-active' : ''}" data-tactile-press="1" data-synth-voicing="${vm.id}">
                ${vm.label}
              </button>
            `
            )
            .join('')}
          <button type="button" class="sc-sub-chip ${this.synthHoldLatch ? 'is-active' : ''}" data-tactile-press="1" data-synth-latch="1">
            ${this.synthHoldLatch ? '● LATCH ON' : 'HOLD LATCH'}
          </button>
        </div>
      `;
    } else if (subTab === 'FILTER') {
      const filterBtns: Array<{ hz: number; res: number; label: string; sub: string; hold?: boolean }> = [
        { hz: 260, res: 2.5, label: 'DEEP SUB', sub: '260Hz LPF' },
        { hz: 950, res: 4.0, label: 'WARM MID', sub: '950Hz LPF' },
        { hz: 2800, res: 5.2, label: 'OPEN LEAD', sub: '2.8kHz' },
        { hz: 7600, res: 13.0, label: 'ACID PEAK', sub: 'TAP / HOLD', hold: true },
      ];
      const lfoQuick: Array<{ depth: number; target: SynthLfoTarget; div: SynthLfoRateDiv; label: string }> = [
        { depth: 0, target: 'cutoff', div: '1/4', label: 'LFO OFF' },
        { depth: 0.55, target: 'cutoff', div: '1/4', label: '1/4 PUMP' },
        { depth: 0.72, target: 'cutoff', div: '1/8', label: '1/8 WOBBLE' },
        { depth: 0.65, target: 'amp', div: '1/16', label: '1/16 GATE' },
      ];
      synthSubBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--4">
          ${filterBtns
            .map((fb) => {
              const isNear = Math.abs(Math.log(sy.cutoffHz / fb.hz)) < 0.45;
              const attr = fb.hold
                ? `data-synth-flt-hold="${fb.hz}:${fb.res}"`
                : `data-synth-flt-btn="${fb.hz}:${fb.res}"`;
              return `
                <button type="button" class="sc-sub-btn ${isNear ? 'is-active' : ''}" data-tactile-press="1" ${attr}>
                  <strong class="sc-sub-btn-main">${fb.label}</strong>
                  <small class="sc-sub-btn-sub">${fb.sub}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-sub-action-row">
          ${lfoQuick
            .map((lq) => {
              const active =
                lq.depth === 0
                  ? sy.lfoDepth < 0.08
                  : sy.lfoDepth >= 0.3 && sy.lfoTarget === lq.target && sy.lfoRateDiv === lq.div;
              return `
                <button type="button" class="sc-sub-chip ${active ? 'is-active' : ''}" data-tactile-press="1" data-synth-lfo-quick="${lq.depth}:${lq.target}:${lq.div}">
                  ${lq.label}
                </button>
              `;
            })
            .join('')}
        </div>
      `;
    } else if (subTab === 'SOUND') {
      const waves: { id: SynthWaveform; label: string }[] = [
        { id: 'sawtooth', label: 'SAW WAVE' },
        { id: 'square', label: 'SQUARE' },
        { id: 'triangle', label: 'TRIANGLE' },
        { id: 'sine', label: 'SUB SINE' },
      ];
      synthSubBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--3">
          ${SYNTH_PRESETS.map(
            (p, i) => `
              <button type="button" class="sc-sub-btn ${sy.presetIndex === i ? 'is-active' : ''}" data-tactile-press="1" data-synth-preset="${i}">
                <strong class="sc-sub-btn-main">0${i + 1} · ${escapeHtml(p.name)}</strong>
                <small class="sc-sub-btn-sub">${sy.presetIndex === i ? 'LOADED' : 'TAP LOAD'}</small>
              </button>
            `
          ).join('')}
        </div>
        <div class="sc-sub-action-row">
          ${waves
            .map(
              (w) => `
              <button type="button" class="sc-sub-chip ${sy.waveform === w.id ? 'is-active' : ''}" data-tactile-press="1" data-synth-wave="${w.id}">
                ${w.label}
              </button>
            `
            )
            .join('')}
        </div>
      `;
    } else if (subTab === 'SCALE') {
      const scales: { id: SynthScaleMode; label: string; sub: string }[] = [
        { id: 'MINOR', label: 'MINOR', sub: 'CLUB DARK' },
        { id: 'MAJOR', label: 'MAJOR', sub: 'BRIGHT' },
        { id: 'PENTA', label: 'PENTA', sub: 'MELODIC' },
        { id: 'CHROMATIC', label: 'CHROM', sub: 'ALL 12' },
      ];
      const octaves = [2, 3, 4, 5];
      synthSubBodyHTML = `
        <div class="sc-sub-btn-grid sc-sub-btn-grid--4">
          ${scales
            .map(
              (sc) => `
              <button type="button" class="sc-sub-btn ${sy.scaleLock === sc.id ? 'is-active' : ''}" data-tactile-press="1" data-synth-scale="${sc.id}">
                <strong class="sc-sub-btn-main">${sc.label}</strong>
                <small class="sc-sub-btn-sub">${sc.sub}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-sub-action-row">
          <button type="button" class="sc-sub-chip" data-tactile-press="1" data-synth-oct="-1">OCT −</button>
          ${octaves
            .map(
              (oct) => `
              <button type="button" class="sc-sub-chip ${sy.octave === oct ? 'is-active' : ''}" data-tactile-press="1" data-synth-oct-set="${oct}">
                C${oct}
              </button>
            `
            )
            .join('')}
          <button type="button" class="sc-sub-chip" data-tactile-press="1" data-synth-oct="1">OCT +</button>
        </div>
      `;
    }

    const suffixLabel =
      this.synthVoicingMode === 'MONO'
        ? 'BASS'
        : this.synthVoicingMode === 'POWER'
          ? '5TH'
          : 'CHORD';
    const isTapeSlow = this.engine.isSynthTapeSlowdownActive();
    const actionHint = isTapeSlow
      ? 'TAPE HOLD'
      : this.synthHoldLatch
        ? '1× · 2×OFF · 3×TAPE'
        : this.synthArpLoopRate > 0
          ? `1/${this.synthArpLoopRate} · 3×TAPE`
          : '1× · 2×OFF · 3×HOLD';

    const polySynthHTML = `
      <section class="sc-synth-status-strip">
        <div class="sc-synth-scope-mini sc-recess-well">
          <canvas class="sc-synth-scope" data-canvas="synth-scope"></canvas>
          <div class="sc-synth-scope-meta">
            <span class="sc-synth-badge">${escapeHtml(currentPresetName)}</span>
            <span class="sc-synth-badge" data-el="synth-cutoff-badge">${cutoffText}</span>
            <span class="sc-synth-badge">C${sy.octave} ${sy.scaleLock}</span>
            <span class="sc-synth-badge sc-synth-badge--accent">${arpText}</span>
          </div>
        </div>
      </section>

      ${
        subTab
          ? `
        <section class="sc-sub-panel" role="region" aria-label="Synth ${subTab} controls">
          ${synthSubBodyHTML}
        </section>
      `
          : ''
      }

      <section class="sc-synth-keys-section sc-synth-keys-section--studio">
        <div class="sc-synth-pad-panel sc-synth-pad-panel--hero">
          <div class="sc-synth-chord-grid sc-synth-chord-grid--hero" data-el="synth-pad-matrix" role="group" aria-label="8 Tactile Hold and Loop Synth Pads">
            ${scaleNotes
              .map((n, idx) => {
                const offsets = getVoicingOffsets(idx);
                const chordMidis = offsets.map((off) => n.midi + off).join(',');
                const isActive =
                  sy.activeNotes.includes(n.midi) || this.synthLatchedPadIdx === idx;
                return `
                  <button type="button"
                    class="sc-synth-pad-cell sc-synth-pad-cell--hero ${isActive ? 'is-active' : ''}"
                    data-synth-pad="${chordMidis}"
                    data-synth-pad-idx="${idx}"
                    data-pad-label="${n.label}">
                    <div class="sc-synth-pad-top">
                      <span class="sc-synth-pad-deg">${padDegrees[idx] ?? idx + 1} · ${padRoles[idx] ?? ''}</span>
                      <span class="sc-synth-pad-mode">${actionHint}</span>
                    </div>
                    <strong class="sc-synth-pad-note">${n.label}</strong>
                    <span class="sc-synth-pad-sub">${suffixLabel}</span>
                  </button>`;
              })
              .join('')}
          </div>
        </div>
      </section>
    `;

    const samplerModes: { id: SamplerPlaybackMode; label: string; sub: string }[] = [
      { id: 'oneshot', label: 'ONE-SHOT', sub: 'TAP TRIGGER' },
      { id: 'loop', label: 'HOLD LOOP', sub: 'HOLD REPEAT' },
      { id: 'reverse', label: 'REVERSE', sub: 'BACKSPIN' },
    ];
    const pitchSteps = [-4, -2, 0, 2, 4];

    const samplerHTML = `
      <section class="sc-sub-panel" role="region" aria-label="Sampler source and loop controls">
        <div class="sc-sub-btn-grid sc-sub-btn-grid--3">
          <button type="button" class="sc-sub-btn" data-tactile-press="1" data-sampler-grab="A">
            <strong class="sc-sub-btn-main">GRAB DECK A</strong>
            <small class="sc-sub-btn-sub">8-BEAT SLICE</small>
          </button>
          <button type="button" class="sc-sub-btn" data-tactile-press="1" data-sampler-grab="B">
            <strong class="sc-sub-btn-main">GRAB DECK B</strong>
            <small class="sc-sub-btn-sub">8-BEAT SLICE</small>
          </button>
          <button type="button" class="sc-sub-btn" data-tactile-press="1" data-sampler-load="1">
            <strong class="sc-sub-btn-main">+ AUDIO FILE</strong>
            <small class="sc-sub-btn-sub">${escapeHtml(sm.sourceName.slice(0, 14))}</small>
          </button>
        </div>
        <div class="sc-sub-btn-grid sc-sub-btn-grid--3">
          ${samplerModes
            .map(
              (m) => `
              <button type="button" class="sc-sub-btn ${sm.playbackMode === m.id ? 'is-active' : ''}" data-tactile-press="1" data-sampler-mode="${m.id}">
                <strong class="sc-sub-btn-main">${m.label}</strong>
                <small class="sc-sub-btn-sub">${m.sub}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-sub-action-row">
          <button type="button" class="sc-sub-chip ${sm.chokeEnabled ? 'is-active' : ''}" data-tactile-press="1" data-sampler-choke="1">CHOKE MONO</button>
          ${pitchSteps
            .map(
              (st) => `
              <button type="button" class="sc-sub-chip ${sm.pitchSemitones === st ? 'is-active' : ''}" data-tactile-press="1" data-sampler-pitch-set="${st}">
                ${st > 0 ? `+${st} ST` : st === 0 ? '0 PITCH' : `${st} ST`}
              </button>
            `
            )
            .join('')}
        </div>
      </section>

      <section class="sc-sampler-wave-card">
        <canvas class="sc-sampler-wave-canvas" data-canvas="sampler-wave"></canvas>
      </section>

      <section class="sc-sampler-pads sc-sampler-pads--edjing" aria-label="8-Slice Performance Pads">
        ${Array.from({ length: 8 }, (_, idx) => {
          const isHot = sm.activeSliceIndex === idx;
          return `
            <button type="button" class="sc-sampler-pad sc-sampler-pad--edjing ${isHot ? 'is-active' : ''}" data-sampler-slice="${idx}" title="1 Tap = Normal · 2 Taps = Off · 3 Taps = Hold & Tape Slowdown">
              <span class="sc-sampler-pad-idx">0${idx + 1} · ${isHot && isTapeSlow ? 'TAPE HOLD' : '1× · 2×OFF · 3×HOLD'}</span>
              <strong class="sc-sampler-pad-label">SLICE ${idx + 1}</strong>
            </button>`;
        }).join('')}
      </section>
    `;

    const synthSubTabs: Array<{ id: Exclude<SynthSubTab, null>; label: string }> = [
      { id: 'LOOP', label: 'LOOP / ARP' },
      { id: 'FILTER', label: 'FILTER / FX' },
      { id: 'SOUND', label: 'SOUND' },
      { id: 'SCALE', label: 'SCALE / OCT' },
    ];

    this.viewHost.innerHTML = `
      <div class="sc-synth-layout sc-minimal-workspace sc-edjing-workspace sc-studio-workspace">
        <header class="sc-minimal-topbar sc-minimal-topbar--edjing">
          <div class="sc-seg-group sc-seg-group--touch" aria-label="Instrument engine selector">
            <button type="button" class="sc-seg-btn ${!isSampler ? 'is-active' : ''}" data-synth-mode="SYNTH">Synth</button>
            <button type="button" class="sc-seg-btn ${isSampler ? 'is-active' : ''}" data-synth-mode="SAMPLER">Sampler</button>
          </div>
          ${
            !isSampler
              ? `
            <div class="sc-subtab-strip" role="tablist" aria-label="Synthesizer sub-menus">
              ${synthSubTabs
                .map(
                  (t) => `
                  <button type="button" class="sc-subtab-btn ${subTab === t.id ? 'is-active' : ''}" data-tactile-press="1" data-synth-subtab="${t.id}">
                    <span>${t.label}</span>
                  </button>
                `
                )
                .join('')}
            </div>
          `
              : `<span class="sc-sampler-src-label" data-el="sampler-src-label">${escapeHtml(sm.sourceName)}</span>`
          }
          <div class="sc-minimal-topbar-right">
            ${
              !isSampler
                ? `
              <button type="button" class="sc-route-btn sc-touch-btn ${this.synthHoldLatch ? 'is-active' : ''}" data-tactile-press="1" data-synth-latch="1" title="Latch notes hands-free on tap">
                ${this.synthHoldLatch ? 'LATCH ON' : 'LATCH'}
              </button>
            `
                : ''
            }
            <button type="button" class="sc-mono-btn sc-mono-btn--red sc-touch-btn" data-tactile-press="1" data-stop-hold="1" data-synth-panic="1" title="Stop Hold & silence all active voices">
              STOP HOLD
            </button>
          </div>
        </header>

        ${isSampler ? samplerHTML : polySynthHTML}
      </div>
    `;
  }

  // =========================================================================
  // VIEW 4: CRATE — Visual Theme Gallery + Clean Offline/Drive Library + Recorder
  // =========================================================================
  private renderDriveView(): void {
    const s = this.engine.state;
    const ds = this.drive.state;
    const lc = this.localCrate.state;
    const rec = s.recorder;
    const defaultMixName =
      this.draftMixName ||
      rec.lastRecordingName ||
      `ARTSS_Mix_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.wav`;

    const isLocal = this.crateSource === 'LOCAL';
    const localItems = this.localCrate.getFilteredItems().filter((it) => it.kind !== 'pattern');

    const localCats: { id: LocalCrateFilter; label: string }[] = [
      { id: 'ALL', label: this.t('Все', 'All') },
      { id: 'TRACKS', label: this.t('Треки', 'Tracks') },
      { id: 'MIXES', label: this.t('Миксы', 'Mixes') },
      { id: 'SESSIONS', label: this.t('Сессии', 'Sessions') },
    ];

    const driveCats: { id: DriveItemCategory; label: string }[] = [
      { id: 'ALL', label: this.t('Все', 'All') },
      { id: 'TRACKS', label: this.t('Треки', 'Tracks') },
      { id: 'RECORDINGS', label: this.t('Миксы', 'Mixes') },
      { id: 'SESSIONS', label: this.t('Сессии', 'Sessions') },
      { id: 'SLIDES', label: this.t('Слайды', 'Slides') },
    ];

    const slideDeck = ds.activeSlideDeck;

    this.viewHost.innerHTML = `
      <div class="sc-drive-layout sc-minimal-workspace sc-edjing-workspace">
        <!-- ULTRA-CLEAN CRATE HEADER WITH COMPACT THEME SWATCHES -->
        <header class="sc-minimal-topbar sc-minimal-topbar--edjing sc-crate-topbar">
          <div class="sc-seg-group sc-seg-group--touch" role="tablist" aria-label="${this.t('Источник фонотеки', 'Crate source')}">
            <button type="button" class="sc-seg-btn ${isLocal ? 'is-active' : ''}" data-crate-source="LOCAL">
              ${this.t('Офлайн', 'Offline')} · ${lc.items.filter((it) => it.kind !== 'pattern').length}
            </button>
            <button type="button" class="sc-seg-btn ${!isLocal ? 'is-active' : ''}" data-crate-source="DRIVE">
              Drive / Slides
            </button>
          </div>

          <div class="sc-minimal-topbar-right">
            ${
              isLocal
                ? `
                  <button type="button" class="sc-mono-btn sc-mono-btn--a sc-touch-btn" data-load-deck="A">${this.t('+ В Деку A', '+ Deck A')}</button>
                  <button type="button" class="sc-mono-btn sc-mono-btn--b sc-touch-btn" data-load-deck="B">${this.t('+ В Деку B', '+ Deck B')}</button>
                  <button type="button" class="sc-mono-btn sc-touch-btn" data-set-batch-upload="1" title="${this.t('Пакетная загрузка нескольких треков сразу в Авто-DJ Сет', 'Batch load multiple tracks directly into Auto-DJ Set')}">${this.t('+ В Сет (10)', '+ Set Tracks')}</button>
                `
                : ds.needsAuth
                  ? renderGoogleSignInButtonHTML(ds.isSigningIn)
                  : `
                    <button type="button" class="sc-mono-btn sc-mono-btn--a sc-touch-btn" data-drive-upload-audio="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>${this.t('+ Загрузить', '+ Upload')}</button>
                    <button type="button" class="sc-mono-btn sc-mono-btn--b sc-touch-btn" data-drive-create-slides="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>${this.t('+ Google Slides', '+ Google Slides')}</button>
                    <button type="button" class="sc-mono-btn sc-touch-btn" data-drive-refresh="1" ${ds.isLoadingFiles || ds.isBusy ? 'disabled' : ''}>${this.t('Обновить', 'Refresh')}</button>
                    <button type="button" class="sc-mono-btn sc-touch-btn" data-drive-signout="1">${this.t('Выйти', 'Sign Out')}</button>
                  `
            }
          </div>
        </header>

        <div class="sc-drive-grid sc-drive-grid--minimal">
          <!-- LIBRARY BROWSER -->
          <section class="sc-drive-crate-panel">
            ${
              isLocal
                ? `
                  <div class="sc-drive-controls">
                    <div class="sc-drive-cats">
                      ${localCats
                        .map(
                          (c) => `
                        <button type="button" class="sc-cat-btn ${lc.filter === c.id ? 'is-active' : ''}" data-local-cat="${c.id}">
                          ${c.label}
                        </button>`
                        )
                        .join('')}
                    </div>
                    <input
                      type="text"
                      class="sc-drive-input"
                      data-el="local-search-input"
                      placeholder="${this.t('Поиск треков, миксов, сессий…', 'Search tracks, mixes, sessions…')}"
                      value="${escapeHtml(lc.searchQuery)}"
                    />
                  </div>

                  <div class="sc-drive-file-list">
                    ${
                      localItems.length === 0
                        ? `
                          <div class="sc-drive-empty">
                            <strong>${this.t('Офлайн-фонотека готова', 'Your Offline Crate is ready')}</strong>
                            <span>${this.t('Добавьте любой MP3, WAV, M4A, FLAC или MP4 трек — он сохранится локально для Деки A, Деки B и 10-трекового Авто-DJ сета.', 'Add any MP3, WAV, M4A, FLAC, or MP4 track to play on Deck A, Deck B, or the 10-Track Auto-DJ Set.')}</span>
                          </div>
                        `
                        : localItems.map((item, idx) => this.renderLocalCrateRowHTML(item, idx)).join('')
                    }
                  </div>
                `
                : `
                  <div class="sc-drive-controls">
                    <div class="sc-drive-filter-bar">
                      <div class="sc-drive-scopes">
                        <button type="button" class="sc-scope-btn ${ds.scopeFilter === 'COCKPIT_FOLDER' ? 'is-active' : ''}" data-drive-scope="COCKPIT_FOLDER">${this.t('Фонотека', 'Crate')}</button>
                        <button type="button" class="sc-scope-btn ${ds.scopeFilter === 'ALL_DRIVE' ? 'is-active' : ''}" data-drive-scope="ALL_DRIVE">${this.t('Весь Drive', 'All Drive')}</button>
                      </div>
                      <div class="sc-drive-cats">
                        ${driveCats
                          .map(
                            (c) => `
                          <button type="button" class="sc-cat-btn ${ds.categoryFilter === c.id ? 'is-active' : ''}" data-drive-cat="${c.id}">
                            ${c.label}
                          </button>`
                          )
                          .join('')}
                      </div>
                    </div>
                    <div class="sc-drive-search-row">
                      <input
                        type="text"
                        class="sc-drive-input"
                        data-el="drive-search-input"
                        placeholder="${this.t('Поиск в Google Drive и Slides…', 'Search Google Drive & Slides…')}"
                        value="${escapeHtml(ds.searchQuery)}"
                      />
                      <button type="button" class="sc-mono-btn sc-mono-btn--a" data-drive-search-btn="1" ${ds.needsAuth ? 'disabled' : ''}>${this.t('Найти', 'Find')}</button>
                    </div>
                  </div>

                  <div class="sc-drive-file-list">
                    ${
                      ds.needsAuth
                        ? `
                          <div class="sc-drive-auth-card">
                            <h3>${this.t('Синхронизация с Google Drive и Google Slides', 'Google Drive & Google Slides Sync')}</h3>
                            <p>${this.t('Подключите Google аккаунт для доступа к облачным трекам, записанным миксам, сессиям и экспорту DJ-сетов в презентации Google Slides.', 'Connect your Google account to access cloud tracks, mixes, session backups, and export DJ Set tracklists directly to Google Slides.')}</p>
                            <div class="sc-drive-auth-cta">
                              ${renderGoogleSignInButtonHTML(ds.isSigningIn)}
                            </div>
                          </div>
                        `
                        : ds.files.length === 0
                          ? `
                            <div class="sc-drive-empty">
                              <strong>${this.t('Файлы не найдены', 'No files found')}</strong>
                              <span>${this.t('Загрузите трек, создайте презентацию Google Slides или переключите фильтр на «Весь Drive».', 'Upload a track, create a Google Slides deck, or switch scope to All Drive.')}</span>
                            </div>
                          `
                          : ds.files.map((item, idx) => this.renderDriveFileRowHTML(item, idx)).join('')
                    }
                  </div>
                `
            }
          </section>

          <!-- COMPACT STUDIO TOOLS: RECORDER + SNAPSHOTS + GOOGLE SLIDES -->
          <aside class="sc-drive-studio-col">
            <div class="sc-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k sc-studio-k--red">${this.t('Запись мастер-микса', 'Master Recorder')}</span>
                <span class="sc-studio-timer ${rec.isRecording ? 'is-rec' : ''}" data-el="drive-rec-timer">
                  ${rec.isRecording ? `● ${formatTime(rec.durationSec)}` : rec.lastRecordingBlob ? formatTime(rec.durationSec) : this.t('Готов', 'Ready')}
                </span>
              </div>
              <button type="button" class="sc-rec-toggle-btn ${rec.isRecording ? 'is-recording' : ''}" data-drive-rec-toggle="1">
                ${rec.isRecording ? this.t('■ Остановить запись', '■ Stop Recording') : this.t('● Записать Мастер WAV', '● Record Master WAV')}
              </button>
              ${
                rec.lastRecordingUrl
                  ? `
                    <audio controls src="${rec.lastRecordingUrl}" class="sc-rec-preview"></audio>
                    <div class="sc-studio-row">
                      <input type="text" class="sc-drive-input" data-el="mix-name-input" value="${escapeHtml(defaultMixName)}" placeholder="Mix.wav" />
                      <button type="button" class="sc-mono-btn" data-local-download-mix="1">WAV</button>
                      <button type="button" class="sc-mono-btn sc-mono-btn--a" data-drive-upload-mix="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>Drive</button>
                    </div>
                  `
                  : ''
              }
            </div>

            <div class="sc-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k">${this.t('Снимок DJ-сессии', 'Save DJ Session')}</span>
                <span class="sc-meta-inline">${s.decks.A.bpm.toFixed(0)} BPM</span>
              </div>
              <div class="sc-studio-row">
                <input type="text" class="sc-drive-input" data-el="session-name-input" value="${escapeHtml(this.draftSessionName)}" placeholder="${this.t('Название DJ-сессии', 'Session snapshot name')}" />
                <button type="button" class="sc-mono-btn" data-local-save-session="1">${this.t('Локально', 'Local')}</button>
                <button type="button" class="sc-mono-btn sc-mono-btn--a" data-drive-save-session="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>Drive</button>
              </div>
            </div>

            <div class="sc-studio-card sc-slides-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k sc-slides-kicker">GOOGLE SLIDES · DJ SET DECK</span>
                <span class="sc-meta-inline">${s.tenTrackSet.tracks.length} ${this.t('треков', 'tracks')}</span>
              </div>
              <p class="sc-slides-desc">
                ${this.t(
                  'Экспортируйте 10-трековый Авто-DJ сет, тональности Камелот и состояние Деки A/B в презентацию Google Slides.',
                  'Export your 10-Track Auto-DJ Set, Camelot harmonic route, and live Deck A/B snapshot into a Google Slides presentation.'
                )}
              </p>
              <div class="sc-studio-row">
                <input
                  type="text"
                  class="sc-drive-input"
                  data-el="slides-name-input"
                  value="${escapeHtml(this.draftSlidesName)}"
                  placeholder="${this.t('Название презентации Google Slides', 'Google Slides presentation title')}"
                />
                <button type="button" class="sc-mono-btn sc-mono-btn--b" data-drive-create-slides="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>
                  ${this.t('+ Создать Slides', '+ Create Slides')}
                </button>
              </div>

              ${
                slideDeck
                  ? `
                    <div class="sc-slides-inspector" aria-label="Google Slides Deck Inspector">
                      <div class="sc-slides-inspector-head">
                        <div class="sc-slides-inspector-title">
                          <strong>${escapeHtml(slideDeck.title)}</strong>
                          <span>${slideDeck.slideCount} ${this.t('слайдов в Google Slides', 'slides in Google Slides')}</span>
                        </div>
                        <div class="sc-slides-inspector-actions">
                          <a
                            class="sc-fbtn sc-fbtn--a"
                            href="${escapeHtml(slideDeck.url)}"
                            target="_blank"
                            rel="noopener noreferrer"
                            title="${this.t('Открыть презентацию в Google Slides', 'Open presentation in Google Slides')}"
                          >${this.t('Открыть ↗', 'Open ↗')}</a>
                          <button
                            type="button"
                            class="sc-fbtn sc-fbtn--violet"
                            data-drive-update-slides="${escapeHtml(slideDeck.presentationId)}"
                            data-drive-slides-title="${escapeHtml(slideDeck.title)}"
                            title="${this.t('Обновить презентацию текущим сетом', 'Overwrite presentation with current DJ set')}"
                          >${this.t('Обновить', 'Sync')}</button>
                          <button
                            type="button"
                            class="sc-fbtn"
                            data-drive-close-slides="1"
                            title="${this.t('Закрыть превью', 'Close preview')}"
                          >✕</button>
                        </div>
                      </div>
                      <div class="sc-slides-pages">
                        ${slideDeck.slides
                          .map(
                            (sl) => `
                            <article class="sc-slide-card">
                              <header class="sc-slide-card-head">
                                <span class="sc-slide-badge">${this.t('СЛАЙД', 'SLIDE')} 0${sl.index}</span>
                                <strong>${escapeHtml(sl.title)}</strong>
                              </header>
                              <div class="sc-slide-card-body">
                                ${
                                  sl.lines.length > 0
                                    ? sl.lines
                                        .slice(0, 6)
                                        .map((ln) => `<p>${escapeHtml(ln)}</p>`)
                                        .join('')
                                    : `<p>${this.t('(Пустой слайд)', '(Empty slide)')}</p>`
                                }
                              </div>
                            </article>
                          `
                          )
                          .join('')}
                      </div>
                    </div>
                  `
                  : ''
              }
            </div>
          </aside>
        </div>
      </div>
    `;
  }

  private renderLocalCrateRowHTML(item: LocalCrateItemMeta, _idx = 0): string {
    const kindLabel = this.localCrate.getItemKindLabel(item.kind, item);
    const metaParts: string[] = [kindLabel];
    if (item.bpm) metaParts.push(`${item.bpm.toFixed(0)} BPM`);
    if (item.key) metaParts.push(item.key);
    if (item.duration && item.duration > 0) metaParts.push(formatTime(item.duration));

    return `
      <div class="sc-drive-file-row sc-studio-crate-row">
        <span class="sc-crate-kind-bar sc-crate-kind-bar--${item.kind}" aria-hidden="true"></span>
        <div class="sc-drive-file-info">
          <strong class="sc-drive-file-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
          <span class="sc-drive-file-sub">${escapeHtml(metaParts.join(' · '))}</span>
        </div>

        <div class="sc-drive-file-actions">
          ${
            item.kind === 'session'
              ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-local-load-session="${escapeHtml(item.id)}">${this.t('Восст.', 'Restore')}</button>`
              : `
                <button type="button" class="sc-fbtn sc-fbtn--a" data-local-load-a="${escapeHtml(item.id)}" title="${this.t('Загрузить в Деку A', 'Load into Deck A')}">A</button>
                <button type="button" class="sc-fbtn sc-fbtn--b" data-local-load-b="${escapeHtml(item.id)}" title="${this.t('Загрузить в Деку B', 'Load into Deck B')}">B</button>
                <button type="button" class="sc-fbtn sc-fbtn--violet" data-local-load-set="${escapeHtml(item.id)}" title="${this.t('Отправить трек в очередь 10-трекового Авто-DJ сета', 'Add track to 10-Track Auto-DJ Set queue')}">${this.t('→ СЕТ', '→ SET')}</button>
                ${
                  item.kind === 'mix'
                    ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-local-export-item="${escapeHtml(item.id)}" title="${this.t('Скачать WAV', 'Download WAV')}">↓</button>`
                    : ''
                }
              `
          }
          <button type="button" class="sc-fbtn sc-fbtn--del" data-local-delete="${escapeHtml(item.id)}" title="${this.t('Удалить', 'Remove')}">✕</button>
        </div>
      </div>
    `;
  }

  private renderDriveFileRowHTML(item: DriveFileItem, _idx = 0): string {
    const cType = item.appProperties?.cockpitType;
    const isSlides =
      item.mimeType === 'application/vnd.google-apps.presentation' ||
      cType === 'slides_deck';
    const isPreset =
      cType === 'builder_preset' || item.name.endsWith('.pattern.json');
    const isSession =
      cType === 'session_metadata' || item.name.endsWith('.session.json');
    const isRecording =
      cType === 'recording' || item.name.startsWith('Spectral_Mix_') || item.name.startsWith('ARTSS_Mix_');

    const sizeStr = isSlides ? 'Google Slides' : formatBytes(item.size);
    const kindStr = isSlides
      ? this.t('Презентация', 'Presentation')
      : isSession
        ? this.t('Сессия', 'Session')
        : isRecording
          ? this.t('Микс WAV', 'Mix WAV')
          : this.t('Аудио', 'Audio');
    const kindKey = isSlides
      ? 'slides'
      : isPreset
        ? 'pattern'
        : isSession
          ? 'session'
          : isRecording
            ? 'mix'
            : 'track';
    const slidesUrl =
      item.webViewLink ||
      `https://docs.google.com/presentation/d/${encodeURIComponent(item.id)}/edit`;

    return `
      <div class="sc-drive-file-row sc-studio-crate-row">
        <span class="sc-crate-kind-bar sc-crate-kind-bar--${kindKey}" aria-hidden="true"></span>
        <div class="sc-drive-file-info">
          <strong class="sc-drive-file-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
          <span class="sc-drive-file-sub">${escapeHtml([kindStr, sizeStr].filter(Boolean).join(' · '))}</span>
        </div>

        <div class="sc-drive-file-actions">
          ${
            isSlides
              ? `
                <button type="button" class="sc-fbtn sc-fbtn--b" data-drive-inspect-slides="${escapeHtml(item.id)}" title="${this.t('Просмотреть слайды внутри приложения', 'Inspect slides inside app')}">${this.t('Слайды', 'Slides')}</button>
                <button type="button" class="sc-fbtn sc-fbtn--violet" data-drive-update-slides="${escapeHtml(item.id)}" data-drive-slides-title="${escapeHtml(item.name)}" title="${this.t('Синхронизировать текущий 10-трековый сет в эту презентацию', 'Sync current 10-track set into this presentation')}">${this.t('Синхр.', 'Sync')}</button>
                <a class="sc-fbtn sc-fbtn--a" href="${escapeHtml(slidesUrl)}" target="_blank" rel="noopener noreferrer" title="${this.t('Открыть в Google Slides', 'Open in Google Slides')}">↗</a>
              `
              : isSession
                ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-drive-load-session="${escapeHtml(item.id)}">${this.t('Восст.', 'Restore')}</button>`
                : `
                  <button type="button" class="sc-fbtn sc-fbtn--a" data-drive-load-a="${escapeHtml(item.id)}">A</button>
                  <button type="button" class="sc-fbtn sc-fbtn--b" data-drive-load-b="${escapeHtml(item.id)}">B</button>
                `
          }
          <button type="button" class="sc-fbtn sc-fbtn--del" data-drive-delete="${escapeHtml(item.id)}" title="${this.t('Удалить из Google Drive', 'Delete from Google Drive')}">✕</button>
        </div>
      </div>
    `;
  }

  private renderConfirmationModal(): void {
    if (!this.modalHost) return;
    const conf = this.pendingConfirmation;
    if (!conf && !this.showMidiModal) {
      this.modalHost.innerHTML = '';
      return;
    }

    if (!conf && this.showMidiModal) {
      const ms = this.midi.state;
      const shortcutRows: Array<[string, string]> = [
        ['Space / Shift+Space', 'Play / Pause Deck A / B'],
        ['Q / W', 'Cue Deck A / B'],
        ['S / D', 'Beat Sync Deck A / B'],
        ['R / Shift+R', 'Toggle Slip Mode A / B'],
        ['T', 'Tap Tempo (Master BPM)'],
        ['1 – 4 / Shift+1–4', 'Hot Cue Slots 1–4 (A / B)'],
        ['← / →', 'Crossfader Nudge A ↔ B'],
        ['Z – / (in SYNTH)', 'Play Synth Keys / 8 Slices'],
      ];

      this.modalHost.innerHTML = `
        <div class="sc-modal-backdrop" data-midi-backdrop="1">
          <div class="sc-confirm-modal sc-midi-modal" role="dialog" aria-modal="true" aria-labelledby="sc-midi-title">
            <header class="sc-confirm-head sc-midi-head">
              <div>
                <span class="sc-confirm-tag">${ms.connected ? 'WEB MIDI ONLINE' : 'HARDWARE MIDI & SHORTCUTS'}</span>
                <h3 id="sc-midi-title">MIDI Controller &amp; Keyboard Console</h3>
              </div>
              <button type="button" class="sc-mono-btn" data-midi-close="1" aria-label="Close modal">✕</button>
            </header>

            <div class="sc-midi-status-bar">
              <div class="sc-midi-status-info">
                <span class="sc-midi-dot ${ms.connected ? 'is-connected' : ''}"></span>
                <span class="sc-midi-msg">${escapeHtml(ms.lastMessageLabel)}</span>
              </div>
              <div class="sc-midi-status-actions">
                <button type="button" class="sc-mono-btn sc-mono-btn--a" data-midi-connect="1">SCAN MIDI</button>
                <button type="button" class="sc-mono-btn" data-midi-reset="1">RESET MAP</button>
              </div>
            </div>

            ${
              ms.devices.length > 0
                ? `<div class="sc-midi-devices">INPUTS: ${ms.devices.map((d) => `<span>${escapeHtml(d)}</span>`).join('')}</div>`
                : ''
            }

            <div class="sc-midi-cols">
              <section class="sc-midi-col">
                <span class="sc-studio-k">MIDI LEARN ASSIGNMENTS</span>
                <div class="sc-midi-learn-list">
                  ${MIDI_LEARN_TARGETS.map((t) => {
                    const mapped = ms.mappings.find((m) => m.target === t.id);
                    const learning = ms.learnTarget === t.id;
                    const badge = mapped
                      ? `${mapped.type === 'cc' ? 'CC' : 'NOTE'} #${mapped.number}`
                      : 'UNASSIGNED';
                    return `
                      <div class="sc-midi-row ${learning ? 'is-learning' : ''}">
                        <span class="sc-midi-target-name">${escapeHtml(t.label)}</span>
                        <span class="sc-midi-badge">${badge}</span>
                        <button type="button" class="sc-mono-btn ${learning ? 'sc-mono-btn--red is-active' : ''}" data-midi-learn="${t.id}">
                          ${learning ? 'WAITING…' : 'LEARN'}
                        </button>
                      </div>`;
                  }).join('')}
                </div>
              </section>

              <section class="sc-midi-col">
                <span class="sc-studio-k">HARDWARE KEYBOARD SHORTCUTS</span>
                <div class="sc-shortcut-list">
                  ${shortcutRows
                    .map(
                      ([k, desc]) => `
                    <div class="sc-shortcut-row">
                      <kbd class="sc-kbd">${escapeHtml(k)}</kbd>
                      <span>${escapeHtml(desc)}</span>
                    </div>`
                    )
                    .join('')}
                </div>
              </section>
            </div>
          </div>
        </div>
      `;

      this.modalHost
        .querySelector<HTMLElement>('[data-midi-backdrop]')
        ?.addEventListener('click', (e) => {
          if (e.target === e.currentTarget) {
            this.showMidiModal = false;
            this.midi.setLearnTarget(null);
            this.renderConfirmationModal();
          }
        });
      this.modalHost
        .querySelector<HTMLButtonElement>('[data-midi-close]')
        ?.addEventListener('click', () => {
          this.showMidiModal = false;
          this.midi.setLearnTarget(null);
          this.renderConfirmationModal();
        });
      this.modalHost
        .querySelector<HTMLButtonElement>('[data-midi-connect]')
        ?.addEventListener('click', () => {
          void this.midi.connect();
        });
      this.modalHost
        .querySelector<HTMLButtonElement>('[data-midi-reset]')
        ?.addEventListener('click', () => {
          this.midi.resetMappings();
          this.showToast('MIDI mappings reset to factory defaults', 'cyan');
        });
      this.modalHost
        .querySelectorAll<HTMLButtonElement>('[data-midi-learn]')
        .forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = btn.dataset.midiLearn!;
            this.midi.setLearnTarget(target);
          });
        });
      return;
    }

    if (!conf) return;

    this.modalHost.innerHTML = `
      <div class="sc-modal-backdrop">
        <div class="sc-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="sc-confirm-title">
          <header class="sc-confirm-head">
            <span class="sc-confirm-tag ${conf.danger ? 'is-danger' : ''}">GOOGLE DRIVE CONFIRMATION</span>
            <h3 id="sc-confirm-title">${escapeHtml(conf.title)}</h3>
          </header>
          <p class="sc-confirm-msg">${escapeHtml(conf.message)}</p>
          <footer class="sc-confirm-actions">
            <button type="button" class="sc-drive-action-btn sc-drive-action-btn--muted" data-confirm-cancel="1">
              CANCEL
            </button>
            <button type="button" class="sc-drive-action-btn ${conf.danger ? 'sc-drive-action-btn--danger' : 'sc-drive-action-btn--cyan'}" data-confirm-proceed="1">
              ${escapeHtml(conf.confirmLabel)}
            </button>
          </footer>
        </div>
      </div>
    `;

    this.modalHost
      .querySelector<HTMLButtonElement>('[data-confirm-cancel]')
      ?.addEventListener('click', () => {
        this.pendingConfirmation = null;
        this.renderConfirmationModal();
      });

    this.modalHost
      .querySelector<HTMLButtonElement>('[data-confirm-proceed]')
      ?.addEventListener('click', () => {
        const action = this.pendingConfirmation?.onConfirm;
        this.pendingConfirmation = null;
        this.renderConfirmationModal();
        if (action) void action();
      });
  }

  // =========================================================================
  // GOOGLE DRIVE WORKFLOW HANDLERS
  // =========================================================================
  private async ensureSignedInForAction(): Promise<boolean> {
    if (!this.drive.state.needsAuth) return true;
    if (this.drive.state.isSigningIn) return false;
    const ok = await this.drive.signIn();
    if (!ok) {
      this.showToast(
        this.drive.state.errorMessage || 'Google Drive sign-in cancelled',
        this.drive.state.errorMessage ? 'red' : 'violet'
      );
    }
    return ok;
  }

  private async handleUploadLocalAudioToDrive(file: File): Promise<void> {
    const ok = await this.ensureSignedInForAction();
    if (!ok) return;

    const existing = this.drive.findExistingFileByName(file.name);
    const executeUpload = async (existingFileId?: string) => {
      try {
        await this.drive.uploadMultipartFile({
          name: file.name,
          mimeType: file.type || 'audio/mpeg',
          blob: file,
          appProperties: {
            cockpitType: 'track',
          },
          existingFileId,
        });
        this.showToast(`Uploaded "${file.name}" to Google Drive`, 'green');
      } catch (err) {
        this.showToast(
          err instanceof Error ? err.message : 'Drive upload failed',
          'red'
        );
      }
    };

    if (existing) {
      this.pendingConfirmation = {
        title: 'Overwrite Existing Audio Track in Google Drive?',
        message: `A file named "${existing.name}" already exists in your Spectral Cockpit Google Drive folder. Do you want to overwrite it with the new audio file?`,
        confirmLabel: 'CONFIRM OVERWRITE',
        danger: false,
        onConfirm: () => executeUpload(existing.id),
      };
      this.renderConfirmationModal();
      return;
    }

    await executeUpload();
  }

  private async handleUploadRecordedMixToDrive(rawName: string): Promise<void> {
    const rec = this.engine.state.recorder;
    if (!rec.lastRecordingBlob) return;

    const ok = await this.ensureSignedInForAction();
    if (!ok) return;

    const rawClean = rawName.trim() || rec.lastRecordingName || 'Spectral_Mix.wav';
    const cleanName = /\.(wav|webm|m4a|mp3|ogg)$/i.test(rawClean)
      ? rawClean
      : `${rawClean}.wav`;
    this.draftMixName = cleanName;
    const existing = this.drive.findExistingFileByName(cleanName);

    const doUpload = async (existingFileId?: string) => {
      try {
        await this.drive.uploadMultipartFile({
          name: cleanName,
          mimeType: rec.lastRecordingBlob!.type || 'audio/wav',
          blob: rec.lastRecordingBlob!,
          appProperties: {
            cockpitType: 'recording',
            bpm: String(this.engine.state.decks.A.bpm),
          },
          existingFileId,
        });
        this.showToast(`Uploaded "${cleanName}" to Google Drive`, 'green');
      } catch (err) {
        this.showToast(
          err instanceof Error ? err.message : 'Drive mix upload failed',
          'red'
        );
      }
    };

    if (existing) {
      this.pendingConfirmation = {
        title: 'Overwrite Existing Mix Recording in Google Drive?',
        message: `A recording named "${existing.name}" already exists in Google Drive. Confirm overwriting this file?`,
        confirmLabel: 'CONFIRM OVERWRITE',
        danger: false,
        onConfirm: () => doUpload(existing.id),
      };
      this.renderConfirmationModal();
      return;
    }

    await doUpload();
  }

  private async handleSaveBuilderPresetToDrive(rawName: string): Promise<void> {
    const ok = await this.ensureSignedInForAction();
    if (!ok) return;

    const clean = rawName.trim() || 'Peak Warehouse Groove';
    this.draftPresetName = clean;
    const fileName = clean.endsWith('.pattern.json')
      ? clean
      : `${clean}.pattern.json`;
    const existing = this.drive.findExistingFileByName(fileName);
    const payload = this.engine.exportBuilderPreset(clean);

    const doSave = async (existingFileId?: string) => {
      try {
        await this.drive.saveBuilderPreset(payload, existingFileId);
        this.showToast(`Saved "${fileName}" to Google Drive`, 'green');
      } catch (err) {
        this.showToast(
          err instanceof Error ? err.message : 'Drive pattern save failed',
          'red'
        );
      }
    };

    if (existing) {
      this.pendingConfirmation = {
        title: 'Overwrite Existing Groove Builder Pattern?',
        message: `The pattern preset "${existing.name}" already exists in your Spectral Cockpit folder on Google Drive. Overwrite it with the current ${payload.stepCount}-step sequence?`,
        confirmLabel: 'CONFIRM OVERWRITE',
        danger: false,
        onConfirm: () => doSave(existing.id),
      };
      this.renderConfirmationModal();
      return;
    }

    await doSave();
  }

  private async handleSaveSessionToDrive(rawName: string): Promise<void> {
    const ok = await this.ensureSignedInForAction();
    if (!ok) return;

    const clean = rawName.trim() || 'Prime Club Session';
    this.draftSessionName = clean;
    const fileName = clean.endsWith('.session.json')
      ? clean
      : `${clean}.session.json`;
    const existing = this.drive.findExistingFileByName(fileName);
    const payload = this.engine.exportSessionSnapshot(clean);

    const doSave = async (existingFileId?: string) => {
      try {
        await this.drive.saveSessionSnapshot(payload, existingFileId);
        this.showToast(`Synced "${fileName}" to Google Drive`, 'green');
      } catch (err) {
        this.showToast(
          err instanceof Error ? err.message : 'Drive session sync failed',
          'red'
        );
      }
    };

    if (existing) {
      this.pendingConfirmation = {
        title: 'Overwrite Existing Session & Hot Cues in Google Drive?',
        message: `A session snapshot named "${existing.name}" already exists in Google Drive. Overwrite it with current Deck A/B hot cues, BPM, and mixer settings?`,
        confirmLabel: 'CONFIRM OVERWRITE',
        danger: false,
        onConfirm: () => doSave(existing.id),
      };
      this.renderConfirmationModal();
      return;
    }

    await doSave();
  }

  private async handleLoadDriveTrackToDeck(
    fileId: string,
    deckId: DeckId
  ): Promise<void> {
    const item = this.drive.state.files.find((f) => f.id === fileId);
    if (!item) return;

    // Cancel any in-flight track load for this deck to prevent race overwrites
    const prevToken = this.deckCrateLoadToken[deckId];
    if (prevToken) prevToken.cancelled = true;
    const token: CrateLoadToken = { cancelled: false };
    this.deckCrateLoadToken[deckId] = token;

    try {
      const file = await this.drive.downloadFileAsFileObject(item);
      if (token.cancelled) return;
      const committed = await this.engine.loadCustomTrack(deckId, file, item.id);
      if (token.cancelled || !committed) return;
      this.drive.state.errorMessage = null;
      this.drive.state.statusMessage = `Loaded "${item.name}" into Deck ${deckId} (${this.engine.state.decks[deckId].bpm.toFixed(1)} BPM).`;
    } catch (err) {
      if (token.cancelled) return;
      this.drive.state.errorMessage =
        err instanceof Error
          ? err.message
          : `Could not load "${item.name}" into Deck ${deckId}.`;
    }
    this.renderActiveView();
  }

  private async handleLoadDriveBuilderPreset(fileId: string): Promise<void> {
    const item = this.drive.state.files.find((f) => f.id === fileId);
    if (!item) return;
    try {
      const preset = await this.drive.downloadJsonFile<BuilderPresetPayload>(item);
      this.engine.applyBuilderPreset(preset);
      this.draftPresetName = preset.name || item.name.replace(/\.pattern\.json$/i, '');
      this.setView('BUILDER');
    } catch (err) {
      this.drive.state.errorMessage =
        err instanceof Error ? err.message : `Could not load pattern "${item.name}".`;
      this.renderActiveView();
    }
  }

  private async handleLoadDriveSession(fileId: string): Promise<void> {
    const item = this.drive.state.files.find((f) => f.id === fileId);
    if (!item) return;
    try {
      const session = await this.drive.downloadJsonFile<CockpitSessionPayload>(item);
      this.engine.applySessionSnapshot(session);
      this.draftSessionName = session.name || item.name.replace(/\.session\.json$/i, '');
      this.renderActiveView();
    } catch (err) {
      this.drive.state.errorMessage =
        err instanceof Error ? err.message : `Could not restore session "${item.name}".`;
      this.renderActiveView();
    }
  }

  private promptDeleteDriveFile(fileId: string): void {
    const item = this.drive.state.files.find((f) => f.id === fileId);
    if (!item) return;
    this.pendingConfirmation = {
      title: 'Delete File from Google Drive?',
      message: `Are you sure you want to permanently delete "${item.name}" from your Google Drive? This action cannot be undone.`,
      confirmLabel: 'CONFIRM DELETE',
      danger: true,
      onConfirm: async () => {
        await this.drive.deleteFile(item.id, item.name);
      },
    };
    this.renderConfirmationModal();
  }

  private async handleCreateDjSetSlidesPresentation(
    rawTitle?: string
  ): Promise<void> {
    this.crateSource = 'DRIVE';
    const ok = await this.ensureSignedInForAction();
    if (!ok) {
      if (this.activeView !== 'DRIVE') {
        this.setView('DRIVE');
      } else {
        this.renderActiveView();
      }
      return;
    }

    const title =
      (rawTitle ?? this.draftSlidesName).trim() ||
      `ARTSS DJ Set · ${new Date().toLocaleDateString()}`;
    this.draftSlidesName = title;

    const existing = this.drive.state.files.find(
      (f) =>
        f.mimeType === 'application/vnd.google-apps.presentation' &&
        f.name.trim().toLowerCase() === title.toLowerCase()
    );

    if (existing) {
      this.promptUpdateDjSetSlidesPresentation(existing.id, existing.name);
      return;
    }

    try {
      this.showToast(
        this.t(
          'Создание презентации Google Slides…',
          'Creating Google Slides presentation…'
        ),
        'cyan'
      );
      const summary = await this.drive.createDjSetPresentation({
        title,
        tracks: this.engine.state.tenTrackSet.tracks,
        insights: this.engine.state.tenTrackSet.transitionInsights,
        decks: this.engine.state.decks,
      });
      this.showToast(
        this.t(
          `Презентация "${summary.title}" создана в Google Slides`,
          `Created "${summary.title}" in Google Slides`
        ),
        'green'
      );
      if (this.activeView !== 'DRIVE') {
        this.setView('DRIVE');
      } else {
        this.renderActiveView();
      }
    } catch (err) {
      this.showToast(
        err instanceof Error
          ? err.message
          : this.t(
              'Не удалось создать презентацию Google Slides',
              'Failed to create Google Slides presentation'
            ),
        'red'
      );
    }
  }

  private async handleInspectSlidesPresentation(
    presentationId: string
  ): Promise<void> {
    const ok = await this.ensureSignedInForAction();
    if (!ok) return;
    try {
      const summary = await this.drive.getPresentationSummary(presentationId);
      this.showToast(
        this.t(
          `Загружено слайдов: ${summary.slideCount} ("${summary.title}")`,
          `Loaded ${summary.slideCount} slides from "${summary.title}"`
        ),
        'cyan'
      );
      this.renderActiveView();
    } catch (err) {
      this.showToast(
        err instanceof Error
          ? err.message
          : this.t(
              'Ошибка загрузки презентации Google Slides',
              'Could not load Google Slides presentation'
            ),
        'red'
      );
    }
  }

  private promptUpdateDjSetSlidesPresentation(
    presentationId: string,
    existingTitle: string
  ): void {
    this.pendingConfirmation = {
      title: this.t(
        'Обновить презентацию Google Slides?',
        'Overwrite Google Slides Presentation?'
      ),
      message: this.t(
        `Заменить слайды в презентации "${existingTitle}" текущим 10-трековым Авто-DJ сетом, маршрутом Камелот и состоянием Деки A/B?`,
        `Replace the slides inside "${existingTitle}" with your current 10-Track Auto-DJ Set, Camelot harmonic route, and live Deck A/B state?`
      ),
      confirmLabel: this.t('ПОДТВЕРДИТЬ ОБНОВЛЕНИЕ', 'CONFIRM SYNC TO SLIDES'),
      danger: false,
      onConfirm: async () => {
        const ok = await this.ensureSignedInForAction();
        if (!ok) return;
        try {
          const summary = await this.drive.updateDjSetPresentation(
            presentationId,
            {
              title: existingTitle,
              tracks: this.engine.state.tenTrackSet.tracks,
              insights: this.engine.state.tenTrackSet.transitionInsights,
              decks: this.engine.state.decks,
            }
          );
          this.showToast(
            this.t(
              `Презентация "${summary.title}" синхронизирована`,
              `Synced DJ Set to "${summary.title}"`
            ),
            'green'
          );
          this.renderActiveView();
        } catch (err) {
          this.showToast(
            err instanceof Error
              ? err.message
              : this.t(
                  'Не удалось обновить презентацию Google Slides',
                  'Failed to update Google Slides presentation'
                ),
            'red'
          );
        }
      },
    };
    this.renderConfirmationModal();
  }

  // =========================================================================
  // INTERACTION BINDINGS (Zero-latency pointer capture for knobs, jogs, pads)
  // =========================================================================
  private bindSharedInteractions(root: HTMLElement = this.viewHost): void {
    // Open Studio Slide-Over Drawer
    root.querySelectorAll<HTMLElement>('[data-open-studio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn.dataset.openStudio as StudioDrawerTab) || 'MIX';
        this.openStudioDrawer(tab);
      });
    });

    // Open 12-Section Studio Command Sidebar
    root.querySelectorAll<HTMLElement>('[data-toggle-studio-menu]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.toggleCommandSidebar();
      });
    });

    // Open Graphics Studio workspace
    root.querySelectorAll<HTMLElement>('[data-open-visual-studio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn.dataset.openVisualStudio as VisualStudioTab) || 'THEMES';
        this.openVisualStudio(tab);
      });
    });

    // Direct view navigation buttons (e.g., 10M shortcut from Decks spine)
    root.querySelectorAll<HTMLElement>('[data-open-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextView = btn.dataset.openView as CockpitView | undefined;
        if (nextView) this.setView(nextView);
      });
    });

    // Per-Deck WeDJ inline pop-up tabs (FX · LOOP · EQ · CUES)
    root.querySelectorAll<HTMLElement>('[data-wedj-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [deckRaw, tabRaw] = (btn.dataset.wedjTab ?? '').split(':');
        const deck = deckRaw as DeckId;
        const tab = tabRaw as Exclude<DeckInlineTab, null>;
        if ((deck === 'A' || deck === 'B') && tab) {
          this.toggleDeckInlineTab(deck, tab);
        }
      });
    });

    // Close per-deck WeDJ inline pop-up sheet
    root.querySelectorAll<HTMLElement>('[data-wedj-sheet-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.wedjSheetClose as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.closeDeckInlineTab(deck);
        }
      });
    });

    this.bindProSamplePadInteractions(root);

    // Miracle Auto-Set Mixer button (1-tap autonomous multi-track DJ set architect + 4-bar phrase looper)
    root.querySelectorAll<HTMLElement>('[data-miracle-autoset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleMiracleAutoSetLaunch();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-add-set-tracks]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.fileInputSetBatch.click();
      });
    });

    // PHRASE SYNC button (harmonic beat + phrase lock across Deck 1 & Deck 2)
    root.querySelectorAll<HTMLElement>('[data-phrase-sync]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.syncDeck('A');
        this.engine.syncDeck('B');
        this.showToast(this.t('PHRASE SYNC: Деки 1 и 2 синхронизированы по фазе', 'PHRASE SYNC: Decks 1 & 2 phase-locked'), 'green');
      });
    });

    // Liquid-Gold Mix CTA (1-tap seamless phrase transition / Miracle Auto-Set)
    root.querySelectorAll<HTMLElement>('[data-gold-mix]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.engine.state.mixAuto.active) {
          this.engine.toggleMixAuto();
          this.showToast(this.t('Золотая сводка: ручной перехват', 'Gold Mix: manual takeover'), 'cyan');
        } else {
          void this.handleMiracleAutoSetLaunch();
        }
      });
    });

    // edjing Top Center MENU Hub Toggle, Close & 4 Hardware Skins
    root.querySelectorAll<HTMLElement>('[data-edj-menu-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setEdjMenuOpen(!this.edjMenuOpen);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-edj-menu-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setEdjMenuOpen(false);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-edj-skin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const skin = btn.dataset.edjSkin as
          | 'cyber-milk'
          | 'warm-milk'
          | 'gold-vinyl'
          | 'chrome-v4'
          | 'diamond-mint'
          | undefined;
        if (skin) this.setEdjSkin(skin);
      });
    });

    // 1-Tap Quick Skin Cycler (IMG_7456 SKINS button)
    root.querySelectorAll<HTMLElement>('[data-edj-skin-cycle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cycleEdjSkin();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-menu-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.toggleLanguage();
      });
    });

    root.querySelectorAll<HTMLElement>('[data-menu-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTheme: ThemeId = THEMES[this.activeTheme].isLight ? 'obsidian' : 'daylight';
        this.setTheme(nextTheme);
      });
    });

    this.bindCloudStripHandlers(root);

    // Inline Tap-BPM & Beat-Grid Strip Toggle (IMG_7444)
    root.querySelectorAll<HTMLElement>('[data-edj-bpm-bar-toggle]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.edjBpmBarOpen = !this.edjBpmBarOpen;
        const strip = this.viewHost.querySelector<HTMLElement>('[data-el="edj-bpm-strip"]');
        if (strip) strip.classList.toggle('is-open', this.edjBpmBarOpen);
      });
    });

    // Inline Tap-BPM Strip Actions (RESET 0% | ÷2 | TAP BPM | ×2)
    root.querySelectorAll<HTMLElement>('[data-edj-bpm-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.edjBpmAction;
        if (act === 'reset') {
          this.engine.setPitch('A', 0);
          this.engine.setPitch('B', 0);
          this.showToast(this.t('Питч обеих дек сброшен в 0.0%', 'Both decks pitch reset to 0.0%'), 'cyan');
        } else if (act === 'half') {
          const target: DeckId = this.engine.state.decks.A.isPlaying ? 'A' : 'B';
          if (this.engine.state.decks[target].loopBeats > 0) {
            this.engine.halveLoop(target);
          } else {
            this.engine.setPitch(target, Math.max(-12, this.engine.state.decks[target].pitchOffsetPercent - 6));
          }
        } else if (act === 'double') {
          const target: DeckId = this.engine.state.decks.A.isPlaying ? 'A' : 'B';
          if (this.engine.state.decks[target].loopBeats > 0) {
            this.engine.doubleLoop(target);
          } else {
            this.engine.setPitch(target, Math.min(12, this.engine.state.decks[target].pitchOffsetPercent + 6));
          }
        } else if (act === 'tap') {
          const detected = this.engine.tapTempo();
          if (detected && detected > 0) {
            this.showToast(`TAP BPM: ${detected.toFixed(1)} BPM`, 'green');
          } else {
            this.showToast(this.t('Тапайте в ритм (2+ нажатия)...', 'Tap to the beat (2+ taps)...'), 'cyan');
          }
        }
      });
    });

    // Expandable Pro Performance Mixer Strip Toggle (IMG_7447)
    root.querySelectorAll<HTMLElement>('[data-edj-pro-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.edjProMixerOpen = !this.edjProMixerOpen;
        btn.classList.toggle('is-active', this.edjProMixerOpen);
        const consoleEl = this.viewHost.querySelector<HTMLElement>('.sc-edj-console');
        const stripEl = this.viewHost.querySelector<HTMLElement>('[data-el="edj-pro-strip"]');
        if (consoleEl) consoleEl.classList.toggle('has-pro-mixer', this.edjProMixerOpen);
        if (stripEl) stripEl.classList.toggle('is-open', this.edjProMixerOpen);
      });
    });

    // Toggle Elapsed / Remaining time on deck header
    root.querySelectorAll<HTMLElement>('[data-toggle-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.toggleTime as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.deckTimeRemain[deck] = !this.deckTimeRemain[deck];
        }
      });
    });

    // Headphone Cue Monitor Toggle
    root.querySelectorAll<HTMLElement>('[data-edj-cue-hp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjCueHp as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.cueMonitor[deck] = !this.cueMonitor[deck];
          btn.classList.toggle('is-active', this.cueMonitor[deck]);
          this.showToast(
            this.t(
              `Наушники Деки ${deck}: ${this.cueMonitor[deck] ? 'ВКЛ' : 'ВЫКЛ'}`,
              `Deck ${deck} Cue Monitor: ${this.cueMonitor[deck] ? 'ON' : 'OFF'}`
            ),
            'cyan'
          );
        }
      });
    });

    // Turntable Pitch Nudge (- / +)
    root.querySelectorAll<HTMLElement>('[data-edj-nudge]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [deckRaw, deltaRaw] = (btn.dataset.edjNudge ?? '').split(':');
        const deck = deckRaw as DeckId;
        const delta = Number(deltaRaw);
        if ((deck === 'A' || deck === 'B') && Number.isFinite(delta)) {
          this.engine.nudgePitch(deck, delta);
        }
      });
    });

    // SET Cue Point button (stores hotCue[0] at current playhead position)
    root.querySelectorAll<HTMLElement>('[data-edj-set-cue]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const deck = btn.dataset.edjSetCue as DeckId;
        if (deck === 'A' || deck === 'B') {
          const d = this.engine.state.decks[deck];
          d.hotCues[0] = d.currentTime;
          this.engine.notify();
          this.showToast(
            this.t(`Дека ${deck}: CUE установлен на ${formatTime(d.currentTime)}`, `Deck ${deck}: CUE set at ${formatTime(d.currentTime)}`),
            'cyan'
          );
        }
      });
    });

    // Center Mixer Vertical Channel Volume Faders (Zero-Latency Drag + Double-Tap = 100%)
    root.querySelectorAll<HTMLElement>('[data-edj-vol]').forEach((fader) => {
      const deck = fader.dataset.edjVol as DeckId;
      const applyFromClientY = (clientY: number) => {
        const rect = fader.getBoundingClientRect();
        const norm = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
        this.engine.setDeckVolume(deck, norm * 1.15);
      };
      bindCachedPointerDrag(fader, {
        onStart: (s) => applyFromClientY(s.clientY),
        onMove: (s) => applyFromClientY(s.clientY),
      });
      fader.addEventListener('dblclick', () => {
        this.engine.setDeckVolume(deck, 1.0);
      });
    });

    // Inline 4-Fader Vertical EQ & Gain Bank (LOW · MID · HIGH · GAIN)
    root.querySelectorAll<HTMLElement>('[data-edj-eq-fader]').forEach((fader) => {
      const [deckRaw, bandRaw] = (fader.dataset.edjEqFader ?? '').split(':');
      const deck = deckRaw as DeckId;
      const band = bandRaw as 'low' | 'mid' | 'high' | 'gain';
      const applyFromClientY = (clientY: number) => {
        const rect = fader.getBoundingClientRect();
        const norm = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
        const db = (norm - 0.5) * 24;
        if (band === 'gain') this.engine.setDeckGainDb(deck, db);
        else this.engine.setDeckEQ(deck, band, db);
      };
      bindCachedPointerDrag(fader, {
        onStart: (s) => applyFromClientY(s.clientY),
        onMove: (s) => applyFromClientY(s.clientY),
      });
      fader.addEventListener('dblclick', () => {
        if (band === 'gain') this.engine.setDeckGainDb(deck, 0);
        else this.engine.setDeckEQ(deck, band, 0);
      });
    });

    // Inline Sampler Volume Vertical Fader, Pack Cycle, 2x2/4x2 Grid & Crossfader Link
    root.querySelectorAll<HTMLElement>('[data-edj-samp-vol]').forEach((fader) => {
      const deck = fader.dataset.edjSampVol as DeckId;
      const applyFromClientY = (clientY: number) => {
        const rect = fader.getBoundingClientRect();
        const norm = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
        this.edjSamplerBaseVol[deck] = norm;
        const xf = this.engine.state.crossfader;
        const xfWeight = this.edjSamplerXfLink[deck]
          ? deck === 'A'
            ? Math.cos(xf * Math.PI * 0.5)
            : Math.sin(xf * Math.PI * 0.5)
          : 1;
        this.engine.setDeckSamplePadVolume(deck, norm * xfWeight);
        const fill = fader.querySelector<HTMLElement>(`[data-el="edj-samp-fill-${deck}"]`);
        const cap = fader.querySelector<HTMLElement>(`[data-el="edj-samp-cap-${deck}"]`);
        if (fill) fill.style.height = `${Math.round(norm * 100)}%`;
        if (cap) cap.style.bottom = `${(norm * 86).toFixed(1)}%`;
      };
      bindCachedPointerDrag(fader, {
        onStart: (s) => applyFromClientY(s.clientY),
        onMove: (s) => applyFromClientY(s.clientY),
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-samp-cycle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjSampCycle as DeckId;
        if (deck === 'A' || deck === 'B') {
          const curBank = this.engine.state.samplePads[deck].bankId;
          const idx = PRO_SAMPLE_BANKS.findIndex((b) => b.id === curBank);
          const next = PRO_SAMPLE_BANKS[(idx + 1) % PRO_SAMPLE_BANKS.length];
          if (next) {
            this.engine.setDeckSampleBank(deck, next.id);
            this.syncDeckInlineSheetDom(deck);
          }
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-samp-grid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjSampGrid as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.edjSamplerGrid8[deck] = !this.edjSamplerGrid8[deck];
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-samp-xflink]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjSampXflink as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.edjSamplerXfLink[deck] = !this.edjSamplerXfLink[deck];
          this.lastAppliedXfSampler = -1;
          const base = this.edjSamplerBaseVol[deck];
          const xf = this.engine.state.crossfader;
          const xfWeight = this.edjSamplerXfLink[deck]
            ? deck === 'A'
              ? Math.cos(xf * Math.PI * 0.5)
              : Math.sin(xf * Math.PI * 0.5)
            : 1;
          this.engine.setDeckSamplePadVolume(deck, base * xfWeight);
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    // Bottom Dock Instant 0ms Thumb Loop Clamp ("HOLD ¼")
    root.querySelectorAll<HTMLElement>('[data-thumb-clamp]').forEach((btn) => {
      const deck = btn.dataset.thumbClamp as DeckId;
      let activePtr = -1;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        activePtr = e.pointerId;
        try {
          btn.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        if (!this.engine.state.decks[deck].isPlaying) {
          void this.engine.playDeck(deck);
        }
        this.engine.startLoopRoll(deck, 0.25);
        btn.classList.add('is-clamped');
      });
      const release = (e: PointerEvent) => {
        if (activePtr !== e.pointerId) return;
        activePtr = -1;
        this.engine.endLoopRoll(deck);
        btn.classList.remove('is-clamped');
        try {
          if (btn.hasPointerCapture(e.pointerId)) btn.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', () => {
        if (activePtr !== -1) {
          activePtr = -1;
          this.engine.endLoopRoll(deck);
          btn.classList.remove('is-clamped');
        }
      });
    });

    // Inline 2x3 edjing Loop Clamp Grid (Instant Hold + Finger-Glide Morphing · Quick Tap = Toggle Lock)
    root.querySelectorAll<HTMLElement>('[data-edj-loop-grid]').forEach((grid) => {
      const deck = grid.dataset.edjLoopGrid as DeckId;
      const beatMatrix = [4, 2, 0.5, 1, 0.25, 0.125];
      let activePtr = -1;
      let downAtMs = 0;
      let startBeats = 0;
      let lastBeats = 0;
      let morphed = false;

      const resolveBeats = (clientX: number, clientY: number): number => {
        const rect = grid.getBoundingClientRect();
        const rx = Math.max(0, Math.min(0.999, (clientX - rect.left) / Math.max(1, rect.width)));
        const ry = Math.max(0, Math.min(0.999, (clientY - rect.top) / Math.max(1, rect.height)));
        const col = Math.floor(rx * 3);
        const row = Math.floor(ry * 2);
        return beatMatrix[row * 3 + col] ?? 0.5;
      };

      grid.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        activePtr = e.pointerId;
        downAtMs = performance.now();
        morphed = false;
        try {
          grid.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        const beats = resolveBeats(e.clientX, e.clientY);
        startBeats = beats;
        lastBeats = beats;
        if (!this.engine.state.decks[deck].isPlaying) {
          void this.engine.playDeck(deck);
        }
        this.engine.startLoopRoll(deck, beats);
      });

      grid.addEventListener('pointermove', (e) => {
        if (activePtr !== e.pointerId) return;
        e.preventDefault();
        const beats = resolveBeats(e.clientX, e.clientY);
        if (beats !== lastBeats) {
          lastBeats = beats;
          morphed = true;
          this.engine.startLoopRoll(deck, beats);
        }
      });

      const release = (e: PointerEvent) => {
        if (activePtr !== e.pointerId) return;
        activePtr = -1;
        const heldMs = performance.now() - downAtMs;
        this.engine.endLoopRoll(deck);
        const latchBeats = this.edjLoopLock[deck] ? lastBeats : startBeats;
        if ((this.edjLoopLock[deck] || (!morphed && heldMs < 185)) && latchBeats > 0) {
          const cur = this.engine.state.decks[deck].loopBeats;
          this.engine.toggleLoop(deck, cur === latchBeats ? 0 : latchBeats);
        }
        try {
          if (grid.hasPointerCapture(e.pointerId)) grid.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      };

      grid.addEventListener('pointerup', release);
      grid.addEventListener('pointercancel', release);
      grid.addEventListener('lostpointercapture', () => {
        if (activePtr !== -1) {
          activePtr = -1;
          this.engine.endLoopRoll(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-loop-exit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjLoopExit as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.edjLoopInSec[deck] = null;
          this.engine.endLoopRoll(deck);
          this.engine.toggleLoop(deck, 0);
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-loop-lock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjLoopLock as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.edjLoopLock[deck] = !this.edjLoopLock[deck];
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-loop-in]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjLoopIn as DeckId;
        if (deck === 'A' || deck === 'B') {
          const d = this.engine.state.decks[deck];
          this.edjLoopInSec[deck] = d.currentTime;
          this.showToast(
            this.t(`Дека ${deck}: LOOP IN на ${formatTime(d.currentTime)}`, `Deck ${deck}: LOOP IN at ${formatTime(d.currentTime)}`),
            'cyan'
          );
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-loop-out]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjLoopOut as DeckId;
        if (deck === 'A' || deck === 'B') {
          const d = this.engine.state.decks[deck];
          const inSec = this.edjLoopInSec[deck];
          let beats = 4;
          if (inSec !== null && d.currentTime > inSec) {
            const rawBeats = ((d.currentTime - inSec) * Math.max(60, d.bpm)) / 60;
            const choices = [0.25, 0.5, 1, 2, 4, 8];
            beats = choices.reduce((best, c) =>
              Math.abs(c - rawBeats) < Math.abs(best - rawBeats) ? c : best
            );
          }
          this.edjLoopInSec[deck] = null;
          this.engine.toggleLoop(deck, beats);
          this.showToast(
            this.t(`Дека ${deck}: Луп ${beats} бит активен`, `Deck ${deck}: ${beats}-beat loop active`),
            'green'
          );
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    root.querySelectorAll<HTMLElement>('[data-edj-reset-all]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.edjResetAll as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.edjLoopInSec[deck] = null;
          this.engine.triggerFx(null);
          this.engine.setDeckFilter(deck, 0.5);
          this.engine.endLoopRoll(deck);
          this.engine.toggleLoop(deck, 0);
          this.showToast(
            this.t(`Дека ${deck}: все FX, фильтр и лупы сброшены`, `Deck ${deck}: FX, filter & loops reset`),
            'cyan'
          );
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    // Instant Zero-Latency Hold-to-Roll Loop Clamps ("зажимы") with finger-glide speed morphing
    root.querySelectorAll<HTMLElement>('[data-loop-clamp-rail]').forEach((rail) => {
      const deckId = rail.dataset.loopClampRail as DeckId;
      let activePointerId = -1;
      let lastBeats = 0;

      const resolveBeatsFromY = (clientY: number): number => {
        const rect = rail.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(0.999, (clientY - rect.top) / Math.max(1, rect.height)));
        const idx = Math.floor(ratio * 4);
        return idx === 0 ? 0.25 : idx === 1 ? 0.5 : idx === 2 ? 1 : 2;
      };

      const startOrMorph = (clientY: number) => {
        const beats = resolveBeatsFromY(clientY);
        if (beats === lastBeats) return;
        lastBeats = beats;
        if (!this.engine.state.decks[deckId].isPlaying) {
          void this.engine.playDeck(deckId);
        }
        this.engine.startLoopRoll(deckId, beats);
      };

      rail.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        activePointerId = e.pointerId;
        try {
          rail.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture unsupported
        }
        lastBeats = 0;
        startOrMorph(e.clientY);
      });

      rail.addEventListener('pointermove', (e) => {
        if (activePointerId !== e.pointerId) return;
        e.preventDefault();
        startOrMorph(e.clientY);
      });

      const releaseClamp = (e: PointerEvent) => {
        if (activePointerId !== e.pointerId) return;
        activePointerId = -1;
        lastBeats = 0;
        this.engine.endLoopRoll(deckId);
        try {
          if (rail.hasPointerCapture(e.pointerId)) {
            rail.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
      };

      rail.addEventListener('pointerup', releaseClamp);
      rail.addEventListener('pointercancel', releaseClamp);
      rail.addEventListener('lostpointercapture', () => {
        if (activePointerId !== -1) {
          activePointerId = -1;
          lastBeats = 0;
          this.engine.endLoopRoll(deckId);
        }
      });
    });

    // BPM Box vertical pitch drag + double-tap reset
    root.querySelectorAll<HTMLElement>('[data-pitch-drag]').forEach((box) => {
      const deckId = box.dataset.pitchDrag as DeckId;
      let startY = 0;
      let startPitch = 0;
      bindCachedPointerDrag(box, {
        onStart: (s) => {
          startY = s.clientY;
          startPitch = this.engine.state.decks[deckId].pitchOffsetPercent;
        },
        onMove: (s) => {
          const dy = startY - s.clientY;
          const next = Math.max(-12, Math.min(12, startPitch + dy * 0.12));
          this.engine.setPitch(deckId, next);
        },
      });
      box.addEventListener('dblclick', () => {
        this.engine.setPitch(deckId, 0);
      });
    });

    // Miracle Magic DJ PRO button (1-tap WeDJ + Pioneer DJ Auto-Magic performance)
    root.querySelectorAll<HTMLElement>('[data-magic-dj-pro]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.engine.triggerMiracleMagicDjPro().then((res) => {
          this.syncDeckProSampleBayDom('A');
          this.syncDeckProSampleBayDom('B');
          root.querySelectorAll<HTMLElement>('[data-magic-dj-pro]').forEach((b) => {
            b.classList.add('is-magic-live');
          });
          this.showToast(
            this.t(
              `✦ МАГИЯ DJ PRO: ${res.modeTitle} · ${res.sampleTitle} (${res.bpm.toFixed(1)} BPM)`,
              `✦ MAGIC DJ PRO: ${res.modeTitle} · ${res.sampleTitle} (${res.bpm.toFixed(1)} BPM)`
            ),
            'cyan'
          );
        });
      });
    });

    // Bottom dock quick Master WAV REC toggle
    root.querySelectorAll<HTMLElement>('[data-wedj-rec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const wasRec = this.engine.state.recorder.isRecording;
        void this.engine.toggleMasterRecording().then(() => {
          this.syncWeDjRecExportPod();
          this.showToast(
            wasRec
              ? this.t(
                  'Мастер WAV готов: нажмите ⬇ WAV для скачивания или ☁ DRIVE для Google Drive',
                  'Master WAV ready: tap ⬇ WAV to download or ☁ DRIVE to upload to Google Drive'
                )
              : this.t('Запись Мастер WAV (16-bit Stereo)…', 'Recording 16-bit Stereo Master WAV…'),
            wasRec ? 'green' : 'red'
          );
        });
      });
    });

    // Direct WAV download button in WeDJ / Pioneer DJ bottom dock
    root.querySelectorAll<HTMLElement>('[data-wedj-dl-wav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void (async () => {
          if (this.engine.state.recorder.isRecording) {
            await this.engine.stopMasterRecording();
          } else if (!this.engine.state.recorder.lastRecordingUrl) {
            await this.engine.startMasterRecording();
            await this.engine.stopMasterRecording();
          }
          this.syncWeDjRecExportPod();
          const rec = this.engine.state.recorder;
          if (!rec.lastRecordingUrl) return;
          const fileName = rec.lastRecordingName || 'ARTSS_WeDJ_Pioneer_Mix.wav';
          const a = document.createElement('a');
          a.href = rec.lastRecordingUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          this.showToast(
            this.t(`Скачан WAV-микс: ${fileName}`, `Downloaded WAV mix: ${fileName}`),
            'green'
          );
        })();
      });
    });

    // Direct Google Drive cloud upload button for completed WAV mix in WeDJ / Pioneer DJ bottom dock
    root.querySelectorAll<HTMLElement>('[data-wedj-drive-wav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void (async () => {
          if (this.engine.state.recorder.isRecording) {
            await this.engine.stopMasterRecording();
          } else if (!this.engine.state.recorder.lastRecordingBlob) {
            await this.engine.startMasterRecording();
            await this.engine.stopMasterRecording();
          }
          this.syncWeDjRecExportPod();
          const rec = this.engine.state.recorder;
          if (!rec.lastRecordingBlob) return;
          await this.handleUploadRecordedMixToDrive(
            rec.lastRecordingName || 'ARTSS_WeDJ_Pioneer_Mix.wav'
          );
        })();
      });
    });

    // Cycle Hero Audio Spectrum style
    root.querySelectorAll<HTMLElement>('[data-cycle-hero-spectrum]').forEach((el) => {
      el.addEventListener('click', () => {
        this.visualConfig.spectrumStyle = getNextSpectrumStyle(this.visualConfig.spectrumStyle);
        this.applyVisualStudioState(true);
        const tag = root.querySelector<HTMLElement>('[data-el="hero-spec-mode"]');
        if (tag) tag.textContent = this.visualConfig.spectrumStyle.toUpperCase();
        root.querySelectorAll<HTMLElement>('[data-vs-spectrum]').forEach((chip) => {
          chip.classList.toggle('is-active', chip.dataset.vsSpectrum === this.visualConfig.spectrumStyle);
        });
      });
    });

    // Quick Last Project access button
    root.querySelectorAll<HTMLElement>('[data-quick-last-project]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleQuickLastProject();
      });
    });

    // Per-Deck 4-Mode Remix Strip Switcher (CUES · LOOP · STEMS · FX)
    root.querySelectorAll<HTMLElement>('[data-pad-mode-deck]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.padModeDeck as DeckId;
        const mode = btn.dataset.padMode as 'CUES' | 'LOOP' | 'STEMS' | 'FX';
        if (deck && mode && this.deckPadMode[deck] !== mode) {
          this.deckPadMode[deck] = mode;
          if (this.studioDrawerOpen && this.studioDrawerTab === 'PADS') {
            this.renderStudioDrawer();
          } else {
            this.renderActiveView();
          }
        }
      });
    });

    // Continuous Auto-Pilot Set toggle
    root.querySelectorAll<HTMLElement>('[data-toggle-continuous-auto]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.engine.toggleContinuousAutoMix();
      });
    });

    // Auto-Pilot Transition Bar Length selector
    root.querySelectorAll<HTMLElement>('[data-ma-bars]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bars = Number(btn.dataset.maBars) as 4 | 8 | 16;
        if (bars === 4 || bars === 8 || bars === 16) {
          this.engine.setMixAutoBars(bars);
        }
      });
    });

    // 4-Bar Live Auto-Remix Macro selector
    root.querySelectorAll<HTMLElement>('[data-autore-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.autorePreset as AutoRemixPreset;
        if (preset) {
          this.engine.setAutoRemixPreset(preset);
        }
      });
    });

    // Live Hot Cue Pads (Tap = set/jump, Hold 460ms = clear)
    root.querySelectorAll<HTMLElement>('[data-deck-cue]').forEach((btn) => {
      const [deckRaw, slotRaw] = (btn.dataset.deckCue ?? '').split(':');
      const deck = deckRaw as DeckId;
      const slot = Number(slotRaw);
      let holdTimer = 0;
      let cleared = false;

      btn.addEventListener('pointerdown', () => {
        cleared = false;
        window.clearTimeout(holdTimer);
        holdTimer = window.setTimeout(() => {
          cleared = true;
          this.engine.clearHotCue(deck, slot);
          this.showToast(`Deck ${deck} · Cue ${slot + 1} cleared`, 'cyan');
        }, 460);
      });

      const cancelHold = () => {
        window.clearTimeout(holdTimer);
      };
      btn.addEventListener('pointerup', () => {
        cancelHold();
        if (!cleared) {
          this.engine.jumpHotCue(deck, slot);
        }
      });
      btn.addEventListener('pointerleave', cancelHold);
      btn.addEventListener('pointercancel', cancelHold);
    });

    // Live Beat-Loop / Momentary Slip-Roll Pads (1× = normal loop, 2× = turn off, 3× = hold + tape slowdown, Hold > 220ms = Slip Roll)
    root.querySelectorAll<HTMLElement>('[data-deck-loop]').forEach((btn) => {
      const [deckRaw, beatsRaw] = (btn.dataset.deckLoop ?? '').split(':');
      const deck = deckRaw as DeckId;
      const beats = Number(beatsRaw);
      let rollTimer = 0;
      let rolling = false;

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        rolling = false;
        window.clearTimeout(rollTimer);
        rollTimer = window.setTimeout(() => {
          rolling = true;
          this.engine.startLoopRoll(deck, beats);
        }, 220);
      });

      const finishLoopPad = (triggerTap: boolean) => {
        window.clearTimeout(rollTimer);
        if (rolling) {
          rolling = false;
          this.engine.endLoopRoll(deck);
        } else if (triggerTap) {
          const tapCount = this.registerMultiTap(`deck-loop:${deck}:${beats}`);
          if (tapCount === 2) {
            this.engine.toggleLoop(deck, 0);
            if (this.engine.state.decks[deck].tapeHoldSlowdown) {
              void this.engine.playDeck(deck);
            }
            this.showToast(`Deck ${deck} Loop OFF`, 'cyan');
          } else if (tapCount === 3) {
            if (this.engine.state.decks[deck].loopBeats !== beats) {
              this.engine.toggleLoop(deck, beats);
            }
            this.engine.triggerTapeHoldSlowdown(deck);
            this.showToast(`Deck ${deck} · 3× Tape Hold Slowdown (Warm Bass)`, deck === 'A' ? 'cyan' : 'orange');
          } else {
            if (this.engine.state.decks[deck].tapeHoldSlowdown) {
              void this.engine.playDeck(deck);
            }
            if (this.engine.state.decks[deck].loopBeats !== beats) {
              this.engine.toggleLoop(deck, beats);
            }
          }
          if (this.deckInlineTab[deck] === 'LOOP') {
            this.syncDeckInlineSheetDom(deck);
          }
        }
      };

      btn.addEventListener('pointerup', () => finishLoopPad(true));
      btn.addEventListener('pointercancel', () => finishLoopPad(false));
      btn.addEventListener('pointerleave', () => {
        if (rolling) finishLoopPad(false);
        else window.clearTimeout(rollTimer);
      });
    });

    // Live 4-Stem Isolator Pads (Quick Tap = toggle Mute, Hold >= 220ms = momentary SOLO while held)
    root.querySelectorAll<HTMLElement>('[data-deck-stem]').forEach((btn) => {
      const [deckRaw, keyRaw] = (btn.dataset.deckStem ?? '').split(':');
      const deck = deckRaw as DeckId;
      const key = keyRaw as StemKey;
      let holdTimer = 0;
      let soloedOnHold = false;

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        soloedOnHold = false;
        window.clearTimeout(holdTimer);
        holdTimer = window.setTimeout(() => {
          soloedOnHold = true;
          if (!this.engine.state.stems[deck][key].solo) {
            this.engine.toggleStemSolo(deck, key);
          }
        }, 220);
      });

      const finishStemPad = (triggerTap: boolean) => {
        window.clearTimeout(holdTimer);
        if (soloedOnHold) {
          soloedOnHold = false;
          if (this.engine.state.stems[deck][key].solo) {
            this.engine.toggleStemSolo(deck, key);
          }
          if (this.deckInlineTab[deck] === 'STEMS') {
            this.syncDeckInlineSheetDom(deck);
          }
        } else if (triggerTap) {
          this.engine.toggleStemMute(deck, key);
          if (this.deckInlineTab[deck] === 'STEMS') {
            this.syncDeckInlineSheetDom(deck);
          }
        }
      };

      btn.addEventListener('pointerup', () => finishStemPad(true));
      btn.addEventListener('pointercancel', () => finishStemPad(false));
      btn.addEventListener('pointerleave', () => {
        if (soloedOnHold) finishStemPad(false);
        else window.clearTimeout(holdTimer);
      });
    });

    // Reset all 4 stems on a deck to ON
    root.querySelectorAll<HTMLElement>('[data-stems-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.stemsReset as DeckId;
        const keys: StemKey[] = ['vocals', 'drums', 'bass', 'music'];
        for (const k of keys) {
          const st = this.engine.state.stems[deck][k];
          if (st.mute) this.engine.toggleStemMute(deck, k);
          if (st.solo) this.engine.toggleStemSolo(deck, k);
          this.engine.setStemGain(deck, k, 0);
        }
        if (this.deckInlineTab[deck] === 'STEMS') {
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    // Dual Tap-to-Latch / Hold-for-Momentary FX Pads
    root.querySelectorAll<HTMLElement>('[data-deck-fx]').forEach((btn) => {
      const fx = btn.dataset.deckFx as ActiveFxName;
      let downAt = 0;
      let held = false;
      let wasAlreadyActive = false;

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        held = true;
        downAt = performance.now();
        wasAlreadyActive = this.engine.state.activeFx === fx;
        btn.setPointerCapture?.(e.pointerId);
        this.engine.setFxMomentary(fx);
      });

      const releaseFx = () => {
        if (!held) return;
        held = false;
        const elapsed = performance.now() - downAt;
        if (elapsed < 190) {
          // Quick tap: toggle latch on/off
          this.engine.setFxMomentary(wasAlreadyActive ? null : fx);
        } else {
          // Hold release: snap back to dry
          this.engine.setFxMomentary(null);
        }
      };
      btn.addEventListener('pointerup', releaseFx);
      btn.addEventListener('pointercancel', releaseFx);
    });

    // Momentary Hold / Quick-Tap Filter Sweep Buttons (LPF HOLD / HPF HOLD / FLAT 0%)
    root.querySelectorAll<HTMLElement>('[data-deck-flt-hold]').forEach((btn) => {
      const [deckRaw, posRaw] = (btn.dataset.deckFltHold ?? '').split(':');
      const deck = deckRaw as DeckId;
      const targetPos = Number(posRaw) || 0.5;
      let downAt = 0;
      let held = false;
      let prevPos = 0.5;

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        held = true;
        downAt = performance.now();
        prevPos = this.engine.state.decks[deck].filter;
        btn.setPointerCapture?.(e.pointerId);
        this.engine.setDeckFilter(deck, targetPos);
        btn.classList.add('is-active');
      });

      const releaseFlt = () => {
        if (!held) return;
        held = false;
        const elapsed = performance.now() - downAt;
        if (elapsed < 190 && Math.abs(prevPos - targetPos) < 0.08) {
          this.engine.setDeckFilter(deck, 0.5);
          btn.classList.remove('is-active');
        } else if (elapsed >= 190) {
          this.engine.setDeckFilter(deck, 0.5);
          btn.classList.remove('is-active');
        }
      };
      btn.addEventListener('pointerup', releaseFlt);
      btn.addEventListener('pointercancel', releaseFlt);
    });

    root.querySelectorAll<HTMLElement>('[data-deck-flt-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.deckFltReset as DeckId;
        this.engine.setDeckFilter(deck, 0.5);
        if (this.deckInlineTab[deck] === 'FX') {
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    // Dual Tap-to-Kill / Hold-for-Momentary-Cut EQ Buttons
    root.querySelectorAll<HTMLElement>('[data-eq-kill-hold]').forEach((btn) => {
      const [deckRaw, bandRaw] = (btn.dataset.eqKillHold ?? '').split(':');
      const deck = deckRaw as DeckId;
      const band = bandRaw as 'low' | 'mid' | 'high';
      let downAt = 0;
      let held = false;
      let wasKilledBefore = false;

      const isBandKilled = (): boolean => {
        const d = this.engine.state.decks[deck];
        return band === 'low' ? d.killLow : band === 'mid' ? d.killMid : d.killHigh;
      };

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        held = true;
        downAt = performance.now();
        wasKilledBefore = isBandKilled();
        btn.setPointerCapture?.(e.pointerId);
        if (!wasKilledBefore) {
          this.engine.toggleDeckEQKill(deck, band);
        }
      });

      const releaseKill = () => {
        if (!held) return;
        held = false;
        const elapsed = performance.now() - downAt;
        if (elapsed < 190) {
          // Quick tap: if it was already killed before press, unkill it now
          if (wasKilledBefore && isBandKilled()) {
            this.engine.toggleDeckEQKill(deck, band);
          }
        } else {
          // Hold release: restore band back on beat drop
          if (isBandKilled()) {
            this.engine.toggleDeckEQKill(deck, band);
          }
        }
        if (this.deckInlineTab[deck] === 'EQ') {
          this.syncDeckInlineSheetDom(deck);
        }
      };
      btn.addEventListener('pointerup', releaseKill);
      btn.addEventListener('pointercancel', releaseKill);
    });

    // 1-Tap Smartphone EQ Tone Presets (BASS +6dB · VOCAL AIR · FLAT 0dB)
    root.querySelectorAll<HTMLElement>('[data-eq-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [deckRaw, preset] = (btn.dataset.eqPreset ?? '').split(':');
        const deck = deckRaw as DeckId;
        const d = this.engine.state.decks[deck];
        if (d.killLow) this.engine.toggleDeckEQKill(deck, 'low');
        if (d.killMid) this.engine.toggleDeckEQKill(deck, 'mid');
        if (d.killHigh) this.engine.toggleDeckEQKill(deck, 'high');
        if (preset === 'bass') {
          this.engine.setDeckEQ(deck, 'low', 6);
          this.engine.setDeckEQ(deck, 'mid', 0);
          this.engine.setDeckEQ(deck, 'high', 0);
        } else if (preset === 'vocal') {
          this.engine.setDeckEQ(deck, 'low', -2.5);
          this.engine.setDeckEQ(deck, 'mid', 4.5);
          this.engine.setDeckEQ(deck, 'high', 3.5);
        } else {
          this.engine.setDeckEQ(deck, 'low', 0);
          this.engine.setDeckEQ(deck, 'mid', 0);
          this.engine.setDeckEQ(deck, 'high', 0);
        }
        if (this.deckInlineTab[deck] === 'EQ') {
          this.syncDeckInlineSheetDom(deck);
        }
      });
    });

    // Center Console Bipolar Color Filter Touch Bars (Drag LPF/HPF, Double-tap = 0.5 reset)
    root.querySelectorAll<HTMLElement>('[data-deck-filter-bar]').forEach((bar) => {
      const deck = bar.dataset.deckFilterBar as DeckId;
      let dragging = false;
      let lastTap = 0;

      const updateFromClientX = (clientX: number) => {
        const rect = bar.getBoundingClientRect();
        if (rect.width <= 0) return;
        let norm = (clientX - rect.left) / rect.width;
        norm = Math.max(0, Math.min(1, norm));
        if (Math.abs(norm - 0.5) < 0.04) norm = 0.5;
        this.engine.setDeckFilter(deck, norm);
      };

      bar.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 280) {
          lastTap = 0;
          this.engine.setDeckFilter(deck, 0.5);
          return;
        }
        lastTap = now;
        dragging = true;
        bar.setPointerCapture?.(e.pointerId);
        updateFromClientX(e.clientX);
      });
      bar.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        updateFromClientX(e.clientX);
      });
      const stopDrag = () => {
        dragging = false;
      };
      bar.addEventListener('pointerup', stopDrag);
      bar.addEventListener('pointercancel', stopDrag);
    });

    // 1-Tap Instant Club Bass Swap
    root.querySelectorAll<HTMLElement>('[data-bass-swap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const owner = this.engine.swapBassStems();
        this.showToast(`Bass Swap → Deck ${owner}`, owner === 'A' ? 'red' : 'cyan');
      });
    });

    // Theme Gallery cards
    root.querySelectorAll<HTMLElement>('[data-select-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTheme = btn.dataset.selectTheme as ThemeId;
        if (nextTheme) this.setTheme(nextTheme);
      });
    });

    // Collapsible Tune Drawers (Groove & Synth)
    root.querySelectorAll<HTMLElement>('[data-toggle-groove-tune]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.grooveTuneOpen = !this.grooveTuneOpen;
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-toggle-synth-tune]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.synthTuneOpen = !this.synthTuneOpen;
        this.renderActiveView();
      });
    });

    // MIDI & Shortcuts Modal trigger inside Crate
    root.querySelectorAll<HTMLElement>('[data-open-midi]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.showMidiModal = true;
        this.renderConfirmationModal();
      });
    });

    // Tap Tempo inside Pro Deck Drawer
    root.querySelectorAll<HTMLElement>('[data-tap-tempo]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const bpm = this.engine.tapTempo();
        if (this.engine.state.tapCount >= 2) {
          this.showToast(`Tap Tempo: ${bpm.toFixed(1)} BPM`, 'cyan');
        }
      });
    });

    // Pitch Range Slider inside Pro Deck Drawer
    root.querySelectorAll<HTMLInputElement>('[data-pitch-slider]').forEach((inp) => {
      const deckId = inp.dataset.pitchSlider as DeckId;
      inp.addEventListener('input', () => {
        this.engine.setPitch(deckId, Number(inp.value));
      });
      inp.addEventListener('dblclick', () => {
        inp.value = '0';
        this.engine.setPitch(deckId, 0);
      });
    });

    // 4-Mode Pioneer DJ Stage Switcher (DECKS · VERTICAL_WAVE · ROTARY_MIXER · XY_FX)
    root.querySelectorAll<HTMLElement>('[data-pioneer-mode]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const nextMode = btn.dataset.pioneerMode as PioneerStageMode;
        if (nextMode && nextMode !== this.pioneerStageMode) {
          this.pioneerStageMode = nextMode;
          this.renderActiveView();
        }
      });
    });

    // Instant Club Bass Swap A ⇄ B inside Rotary Mixer mode
    root.querySelectorAll<HTMLElement>('[data-swap-bass]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const owner = this.engine.swapBassStems();
        this.showToast(
          this.t(`Саб-бас передан на Деку ${owner}`, `Sub-Bass swapped to Deck ${owner}`),
          owner === 'A' ? 'cyan' : 'orange'
        );
      });
    });

    // Mobile Deck Focus Mode Switcher (iPhone Portrait in CONTROL view)
    root.querySelectorAll<HTMLElement>('[data-mobile-ctrl]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const mode = btn.dataset.mobileCtrl as MobileControlMode;
        if (mode && mode !== this.mobileControlMode) {
          this.mobileControlMode = mode;
          const layout = root.querySelector<HTMLElement>('.sc-control-layout');
          if (layout) layout.dataset.mobileMode = mode;
          root.querySelectorAll<HTMLElement>('[data-mobile-ctrl]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.mobileCtrl === mode);
          });
          // Re-measure canvases after visibility toggle
          requestAnimationFrame(() => {
            for (const c of this.canvasList) this.syncCanvasMetrics(c);
          });
        }
      });
    });

    // File loaders
    root.querySelectorAll<HTMLElement>('[data-load-deck]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.loadDeck as DeckId;
        if (id === 'A') this.fileInputA.click();
        else this.fileInputB.click();
      });
    });

    // Quick Drive Crate buttons on Deck A and Deck B
    root.querySelectorAll<HTMLElement>('[data-drive-crate]').forEach((el) => {
      el.addEventListener('click', () => {
        this.driveTargetDeck = (el.dataset.driveCrate as DeckId) || 'A';
        this.setView('DRIVE');
      });
    });

    // Quick view jumps
    root.querySelectorAll<HTMLElement>('[data-jump-view]').forEach((el) => {
      el.addEventListener('click', () => {
        this.setView(el.dataset.jumpView as CockpitView);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-jump-stems]').forEach((el) => {
      el.addEventListener('click', () => {
        this.engine.setStemsDeck(el.dataset.jumpStems as DeckId);
        this.openStudioDrawer('STEMS');
      });
    });

    // Optical Studio Meter mode switcher (FFT Spectrum -> Stereo Goniometer -> LUFS/Phase)
    root.querySelectorAll<HTMLElement>('[data-cycle-meter]').forEach((el) => {
      el.addEventListener('click', () => {
        const order: OpticalMeterMode[] = ['SPECTRUM', 'GONIOMETER', 'LOUDNESS'];
        const next = order[(order.indexOf(this.opticalMeterMode) + 1) % order.length];
        this.opticalMeterMode = next;
        const badge = el.querySelector<HTMLElement>('[data-el="optical-meter-mode"]');
        if (badge) {
          badge.textContent =
            next === 'SPECTRUM' ? 'FFT' : next === 'GONIOMETER' ? 'STEREO' : 'LUFS';
        }
        this.canvasMetricsDirty = true;
      });
    });

    // BPM double-tap gesture -> Instant BPM Sync (zero-button podium ergonomics)
    root.querySelectorAll<HTMLElement>('[data-bpm-sync]').forEach((el) => {
      const deckId = el.dataset.bpmSync as DeckId;
      let lastTap = 0;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 360) {
          lastTap = 0;
          this.engine.syncDeck(deckId);
          this.showToast(`Deck ${deckId} BPM Sync`, deckId === 'A' ? 'cyan' : 'orange');
        } else {
          lastTap = now;
        }
      });
    });

    // Discrete transport / deck buttons (with zero-latency Play + hold-to-Vinyl-Brake)
    root.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      const act = el.dataset.action!;
      const brakeDeck = el.dataset.brakeHold as DeckId | undefined;

      if (brakeDeck && (act === 'play-A' || act === 'play-B')) {
        let holdTimer = 0;
        let brakedOnHold = false;

        el.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          el.setPointerCapture(e.pointerId);
          brakedOnHold = false;
          const tapCount = this.registerMultiTap(`deck-play:${brakeDeck}`);

          if (tapCount === 2) {
            // 2 taps = Turn OFF
            this.engine.pauseDeck(brakeDeck);
            el.textContent = 'PLAY';
            this.showToast(`Deck ${brakeDeck} · 2× OFF`, 'cyan');
            return;
          }

          if (tapCount === 3) {
            // 3 taps = Hold + Automatic Tape Slowdown (louder bass, quieter highs)
            this.engine.triggerTapeHoldSlowdown(brakeDeck);
            el.textContent = 'TAPE HOLD';
            this.showToast(
              `Deck ${brakeDeck} · 3× Tape Hold Slowdown`,
              brakeDeck === 'A' ? 'cyan' : 'orange'
            );
            return;
          }

          // 1 tap = Normal Play (or hold > 260ms for Vinyl Brake)
          void this.engine.playDeck(brakeDeck);
          el.textContent = 'PAUSE';
          holdTimer = window.setTimeout(() => {
            holdTimer = 0;
            brakedOnHold = true;
            this.engine.triggerVinylBrake(brakeDeck);
          }, 260);
        });

        const releasePlay = (e: PointerEvent) => {
          if (el.hasPointerCapture(e.pointerId)) {
            el.releasePointerCapture(e.pointerId);
          }
          if (holdTimer) {
            window.clearTimeout(holdTimer);
            holdTimer = 0;
          }
          if (brakedOnHold) {
            el.textContent = 'PLAY';
          }
        };

        el.addEventListener('pointerup', releasePlay);
        el.addEventListener('pointercancel', releasePlay);
        return;
      }

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (act === 'play-A') this.engine.togglePlay('A');
        else if (act === 'play-B') this.engine.togglePlay('B');
        else if (act === 'play-both') this.engine.toggleBothPlay();
        else if (act === 'cue-A') this.engine.cueDeck('A');
        else if (act === 'cue-B') this.engine.cueDeck('B');
        else if (act === 'sync-A') this.engine.syncDeck('A');
        else if (act === 'sync-B') this.engine.syncDeck('B');
        else if (act === 'hotcue-A') this.engine.jumpHotCue('A', 0);
        else if (act === 'hotcue-B') this.engine.jumpHotCue('B', 0);
        else if (act === 'loop-A') this.engine.toggleLoop('A');
        else if (act === 'loop-B') this.engine.toggleLoop('B');
        else if (act === 'loop-exit-A') this.engine.toggleLoop('A', 0);
        else if (act === 'loop-exit-B') this.engine.toggleLoop('B', 0);
        else if (act === 'loop-half-A') this.engine.halveLoop('A');
        else if (act === 'loop-half-B') this.engine.halveLoop('B');
        else if (act === 'loop-double-A') this.engine.doubleLoop('A');
        else if (act === 'loop-double-B') this.engine.doubleLoop('B');
        else if (act === 'jump-back-A') this.engine.beatJump('A', -4);
        else if (act === 'jump-fwd-A') this.engine.beatJump('A', 4);
        else if (act === 'jump-back-B') this.engine.beatJump('B', -4);
        else if (act === 'jump-fwd-B') this.engine.beatJump('B', 4);
        else if (act === 'kill-low-A') this.engine.toggleDeckEQKill('A', 'low');
        else if (act === 'kill-mid-A') this.engine.toggleDeckEQKill('A', 'mid');
        else if (act === 'kill-high-A') this.engine.toggleDeckEQKill('A', 'high');
        else if (act === 'kill-low-B') this.engine.toggleDeckEQKill('B', 'low');
        else if (act === 'kill-mid-B') this.engine.toggleDeckEQKill('B', 'mid');
        else if (act === 'kill-high-B') this.engine.toggleDeckEQKill('B', 'high');
        else if (act === 'slip-A') this.engine.toggleSlipMode('A');
        else if (act === 'slip-B') this.engine.toggleSlipMode('B');
        else if (act === 'key-A') this.engine.setPitch('A', 0);
        else if (act === 'key-B') this.engine.setPitch('B', 0);
        else if (act === 'toggle-mixauto') this.engine.toggleMixAuto();
      });
    });

    // Momentary Beat-Synced Loop Roll Pads (hold to roll, release to slip back on beat)
    root.querySelectorAll<HTMLElement>('[data-roll-deck][data-roll-beats]').forEach((btn) => {
      const deckId = btn.dataset.rollDeck as DeckId;
      const beats = Number(btn.dataset.rollBeats) || 0.25;
      const releaseRoll = (e: PointerEvent) => {
        if (btn.hasPointerCapture(e.pointerId)) {
          btn.releasePointerCapture(e.pointerId);
        }
        btn.classList.remove('is-rolling');
        this.engine.endLoopRoll(deckId);
      };
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        btn.classList.add('is-rolling');
        this.engine.startLoopRoll(deckId, beats);
      });
      btn.addEventListener('pointerup', releaseRoll);
      btn.addEventListener('pointercancel', releaseRoll);
    });

    // 4-Slot Tactile Hot Cue Banks (tap to jump/store, double-click or contextmenu to clear)
    root.querySelectorAll<HTMLElement>('[data-hc-deck][data-hc-slot]').forEach((pad) => {
      const deckId = pad.dataset.hcDeck as DeckId;
      const slot = Number(pad.dataset.hcSlot);
      pad.addEventListener('pointerdown', (e) => {
        if (e.button === 2) return;
        e.preventDefault();
        this.engine.jumpHotCue(deckId, slot);
      });
      pad.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.engine.state.decks[deckId].hotCues[slot] = null;
      });
      pad.addEventListener('dblclick', (e) => {
        e.preventDefault();
        this.engine.state.decks[deckId].hotCues[slot] = null;
      });
    });

    // Rotary Knobs (vertical pointer drag via knobDragValue + double-click reset)
    root.querySelectorAll<HTMLElement>('[data-knob]').forEach((el) => {
      const id = el.dataset.knob!;
      let startY = 0;
      let startVal = 0;

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        startY = e.clientY;
        startVal = this.readKnobRawValue(id);
      });

      el.addEventListener('pointermove', (e) => {
        if (!el.hasPointerCapture(e.pointerId)) return;
        const deltaY = e.clientY - startY;
        this.applyKnobDrag(id, startVal, deltaY);
      });

      el.addEventListener('dblclick', () => {
        this.resetKnob(id);
      });
    });

    // Tactile Press Physics (60ms compress / 115ms release strictly via GPU transform)
    root.querySelectorAll<HTMLElement>('[data-tactile-press]').forEach((btn) => {
      let pressed = false;
      btn.addEventListener('pointerdown', () => {
        pressed = true;
        triggerTactilePress(btn, 0.95);
      });
      const up = () => {
        if (!pressed) return;
        pressed = false;
        releaseTactilePress(btn, 0.95);
      };
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('pointerleave', up);
    });

    // Jog Wheels — Zero-Reflow Cached DOMRect angular vinyl scratch with real-time slipmat friction & dtSec physics
    root.querySelectorAll<HTMLElement>('[data-jog]').forEach((el) => {
      const deckId = el.dataset.jog as DeckId;
      let lastAngle = 0;
      let lastMoveMs = 0;
      let totalMove = 0;
      let cx = 0;
      let cy = 0;
      let lastTapMs = 0;
      let singleTapTimer = 0;

      const calcAngle = (clientX: number, clientY: number) =>
        Math.atan2(clientY - cy, clientX - cx) * (180 / Math.PI);

      bindCachedPointerDrag(el, {
        onStart: (s) => {
          el.classList.add('is-touching');
          cx = s.rect.left + s.rect.width / 2;
          cy = s.rect.top + s.rect.height / 2;
          lastAngle = calcAngle(s.clientX, s.clientY);
          lastMoveMs = performance.now();
          totalMove = 0;
          this.engine.beginJogTouch(deckId);
        },
        onMove: (s) => {
          const now = performance.now();
          const dtSec = Math.max(0.004, Math.min(0.05, (now - lastMoveMs) / 1000));
          lastMoveMs = now;
          const nextAngle = calcAngle(s.clientX, s.clientY);
          let diff = nextAngle - lastAngle;
          if (diff > 180) diff -= 360;
          if (diff < -180) diff += 360;
          lastAngle = nextAngle;
          totalMove += Math.abs(diff);
          if (Math.abs(diff) > 0.08) {
            this.engine.rotateJog(deckId, diff, dtSec);
          }
        },
        onEnd: () => {
          el.classList.remove('is-touching');
          this.engine.releaseJog(deckId);
          if (totalMove < 4) {
            const now = performance.now();
            if (now - lastTapMs < 300) {
              lastTapMs = 0;
              if (singleTapTimer) {
                window.clearTimeout(singleTapTimer);
                singleTapTimer = 0;
              }
              this.engine.triggerVinylBrake(deckId);
            } else {
              lastTapMs = now;
              if (this.engine.state.decks[deckId].isPlaying) {
                singleTapTimer = window.setTimeout(() => {
                  singleTapTimer = 0;
                  this.engine.togglePlay(deckId);
                }, 220);
              } else {
                void this.engine.playDeck(deckId);
              }
            }
          }
        },
      });
    });

    // Crossfader — Zero-Reflow Cached DOMRect horizontal drag
    root.querySelectorAll<HTMLElement>('[data-crossfader]').forEach((track) => {
      bindCachedPointerDrag(track, {
        onStart: (s) => this.engine.setCrossfader(s.nx, true),
        onMove: (s) => this.engine.setCrossfader(s.nx, true),
      });
    });

    // Vertical Tempo Pitch Faders — Zero-Reflow Cached DOMRect
    root.querySelectorAll<HTMLElement>('[data-pitch-deck]').forEach((track) => {
      const deckId = track.dataset.pitchDeck as DeckId;
      bindCachedPointerDrag(track, {
        onStart: (s) => this.engine.setPitch(deckId, (s.ny - 0.5) * 24),
        onMove: (s) => this.engine.setPitch(deckId, (s.ny - 0.5) * 24),
      });
      track.addEventListener('dblclick', () => this.engine.setPitch(deckId, 0));
    });

    // Vertical Channel Volume Faders — Zero-Reflow Cached DOMRect
    root.querySelectorAll<HTMLElement>('[data-vol-deck]').forEach((lane) => {
      const deckId = lane.dataset.volDeck as DeckId;
      bindCachedPointerDrag(lane, {
        onStart: (s) => this.engine.setDeckVolume(deckId, s.nyInv * 1.15),
        onMove: (s) => this.engine.setDeckVolume(deckId, s.nyInv * 1.15),
      });
    });

    // Vertical Channel Filter Faders in 4-Channel Master Mixer — Zero-Reflow Cached DOMRect
    root.querySelectorAll<HTMLElement>('[data-flt-deck]').forEach((lane) => {
      const deckId = lane.dataset.fltDeck as DeckId;
      bindCachedPointerDrag(lane, {
        onStart: (s) => this.engine.setDeckFilter(deckId, s.nyInv),
        onMove: (s) => this.engine.setDeckFilter(deckId, s.nyInv),
      });
      lane.addEventListener('dblclick', () => this.engine.setDeckFilter(deckId, 0.5));
    });

    // Vertical Channel Filter Faders in 4-Channel Master Mixer — Zero-Reflow Cached DOMRect
    root.querySelectorAll<HTMLElement>('[data-flt-deck]').forEach((lane) => {
      const deckId = lane.dataset.fltDeck as DeckId;
      bindCachedPointerDrag(lane, {
        onStart: (s) => this.engine.setDeckFilter(deckId, s.nyInv),
        onMove: (s) => this.engine.setDeckFilter(deckId, s.nyInv),
      });
      lane.addEventListener('dblclick', () => this.engine.setDeckFilter(deckId, 0.5));
    });

    // Horizontal Waveform Needle-Drop Scrubbing — Zero-Reflow Cached DOMRect
    root.querySelectorAll<HTMLElement>('[data-scrub-deck]').forEach((strip) => {
      const deckId = strip.dataset.scrubDeck as DeckId;
      bindCachedPointerDrag(strip, {
        onStart: (s) => this.engine.needleDrop(deckId, s.nx),
        onMove: (s) => this.engine.needleDrop(deckId, s.nx),
      });
    });

    // Vertical WAVE/FLOW Scrubbing (Left half = A, Right half = B)
    const vscrub = root.querySelector<HTMLElement>('[data-vscrub]');
    if (vscrub) {
      let activeDeck: DeckId = 'A';
      let lastY = 0;
      bindCachedPointerDrag(vscrub, {
        onStart: (s) => {
          activeDeck = s.nx < 0.5 ? 'A' : 'B';
          lastY = s.clientY;
        },
        onMove: (s) => {
          const dy = s.clientY - lastY;
          lastY = s.clientY;
          this.engine.rotateJog(activeDeck, dy * 1.8);
        },
        onEnd: () => {
          this.engine.releaseJog(activeDeck);
        },
      });
    }

    // FX Controls
    root.querySelectorAll<HTMLElement>('[data-fx-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setFxCategory(btn.dataset.fxCat as FxCategory);
        if (this.activeView === 'CONTROL' && this.pioneerStageMode === 'XY_FX') {
          this.renderActiveView();
        }
      });
    });
    root.querySelectorAll<HTMLElement>('[data-fx-trigger]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const fxId = btn.dataset.fxTrigger as ActiveFxName;
        this.engine.triggerFx(fxId);
        if (this.activeView === 'CONTROL' && this.pioneerStageMode === 'XY_FX') {
          root.querySelectorAll<HTMLElement>('[data-fx-trigger]').forEach((card) => {
            const active = this.engine.state.activeFx === card.dataset.fxTrigger;
            card.classList.toggle('is-active', active);
            card.querySelector('.sc-pioneer-fx-led')?.classList.toggle('is-on', active);
          });
        }
      });
    });
    const riserSlider = root.querySelector<HTMLInputElement>('[data-el="riser-slider"]');
    if (riserSlider) {
      riserSlider.addEventListener('input', () => {
        this.engine.setRiserIntensity(Number(riserSlider.value));
      });
    }
    const xyPad = root.querySelector<HTMLElement>('[data-xy-pad]');
    if (xyPad) {
      bindCachedPointerDrag(xyPad, {
        onStart: (s) => this.engine.setXYPad(s.nx, s.nyInv, true),
        onMove: (s) => this.engine.setXYPad(s.nx, s.nyInv, true),
        onEnd: () => {
          const cur = this.engine.state.xyPad;
          this.engine.setXYPad(cur.x, cur.y, false);
        },
      });
    }

    // STEMS Controls
    root.querySelectorAll<HTMLElement>('[data-stems-deck]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setStemsDeck(btn.dataset.stemsDeck as DeckId);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-stem-solo]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const k = btn.dataset.stemSolo as StemKey;
        this.engine.toggleStemSolo(this.engine.state.stemsDeck, k);
        btn.classList.toggle('is-solo', this.engine.state.stems[this.engine.state.stemsDeck][k].solo);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-stem-mute]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const k = btn.dataset.stemMute as StemKey;
        this.engine.toggleStemMute(this.engine.state.stemsDeck, k);
        btn.classList.toggle('is-mute', this.engine.state.stems[this.engine.state.stemsDeck][k].mute);
      });
    });

    // BUILDER Controls
    root.querySelectorAll<HTMLElement>('[data-builder-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.builderStyle);
        this.engine.setBuilderStyle(this.engine.state.builder.styleIndex + delta);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-rand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.randomizeBuilderGroove();
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.clearBuilderPattern();
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-import]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.fileInputPresetJson.click();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = this.engine.exportBuilderPreset(this.draftPresetName);
        const blob = new Blob([JSON.stringify(preset, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const fileName = `${preset.name.replace(/\s+/g, '_')}.pattern.json`;
        a.download = fileName;
        a.click();
        this.showToast(`Exported pattern: ${fileName}`, 'violet');
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-sample]').forEach((btn) => {
      const lane = Number(btn.dataset.builderSample);
      btn.addEventListener('click', () => {
        this.targetSampleLane = lane;
        this.fileInputLaneSample.click();
      });
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.engine.clearBuilderLaneSample(lane);
        this.renderActiveView();
      });
      btn.addEventListener('dblclick', (e) => {
        e.preventDefault();
        this.engine.clearBuilderLaneSample(lane);
        this.renderActiveView();
      });
    });
    const swingSlider = root.querySelector<HTMLInputElement>('[data-el="builder-swing-slider"]');
    if (swingSlider) {
      swingSlider.addEventListener('input', () => {
        this.engine.setBuilderSwing(Number(swingSlider.value));
      });
    }
    root.querySelectorAll<HTMLElement>('[data-builder-bank]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bank = Number(btn.dataset.builderBank) as 0 | 1 | 2 | 3;
        this.engine.setBuilderBank(bank);
        this.showToast(`Groove Bank ${['A', 'B', 'C', 'D'][bank]}`, 'cyan');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-chain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.toggleBuilderChain();
        this.showToast(
          this.engine.state.builder.chainEnabled
            ? 'Pattern Chain ON (A → B → C → D)'
            : 'Pattern Chain OFF',
          'violet'
        );
      });
    });
    root.querySelectorAll<HTMLInputElement>('[data-builder-vol]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const lane = Number(inp.dataset.builderVol);
        this.engine.setBuilderLaneVolume(lane, Number(inp.value) / 100);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-pan]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lane = Number(btn.dataset.builderPan);
        const cur = this.engine.state.builder.lanePans[lane] ?? 0;
        const next = cur < -0.15 ? 0 : cur > 0.15 ? -0.65 : 0.65;
        this.engine.setBuilderLanePan(lane, next);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-mute]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const lane = Number(btn.dataset.builderMute);
        this.engine.toggleBuilderLaneMute(lane);
        const isMuted = Boolean(this.engine.state.builder.laneMutes[lane]);
        btn.classList.toggle('is-muted', isMuted);
        const row = root.querySelector<HTMLElement>(`[data-seq-lane="${lane}"]`);
        row?.classList.toggle('is-lane-muted', isMuted);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-len]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setBuilderStepCount(
          Number(btn.dataset.builderLen) as 16 | 32 | 64
        );
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setBuilderPage(Number(btn.dataset.builderPage));
      });
    });
    // Groove Step Sequencer with smooth Swipe-to-Paint + Double-tap Accent
    const seqGrid = root.querySelector<HTMLElement>('.sc-seq-grid');
    if (seqGrid) {
      let paintPointerId: number | null = null;
      let paintTargetOn = true;

      const syncCell = (cell: HTMLElement, lane: number, step: number) => {
        const vel = this.engine.state.builder.pattern[lane]?.[step] ?? 0;
        cell.classList.toggle('is-on', vel > 0);
        cell.classList.toggle('is-accent', vel >= 0.98);
      };

      seqGrid.addEventListener('pointerdown', (e) => {
        if (e.button === 2) return;
        const cell = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-lane][data-step]');
        if (!cell) return;
        e.preventDefault();
        const lane = Number(cell.dataset.lane);
        const step = Number(cell.dataset.step);
        const curVel = this.engine.state.builder.pattern[lane]?.[step] ?? 0;
        paintTargetOn = !(curVel > 0);
        paintPointerId = e.pointerId;
        seqGrid.setPointerCapture(e.pointerId);
        this.engine.setBuilderStep(lane, step, paintTargetOn, true);
        syncCell(cell, lane, step);
      });

      seqGrid.addEventListener('pointermove', (e) => {
        if (paintPointerId !== e.pointerId) return;
        const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-lane][data-step]');
        if (!hit) return;
        const lane = Number(hit.dataset.lane);
        const step = Number(hit.dataset.step);
        if (this.engine.setBuilderStep(lane, step, paintTargetOn, false)) {
          syncCell(hit, lane, step);
        }
      });

      const endPaint = (e: PointerEvent) => {
        if (paintPointerId !== e.pointerId) return;
        if (seqGrid.hasPointerCapture(e.pointerId)) {
          seqGrid.releasePointerCapture(e.pointerId);
        }
        paintPointerId = null;
      };
      seqGrid.addEventListener('pointerup', endPaint);
      seqGrid.addEventListener('pointercancel', endPaint);
    }

    root.querySelectorAll<HTMLElement>('[data-lane][data-step]').forEach((cell) => {
      const lane = Number(cell.dataset.lane);
      const step = Number(cell.dataset.step);
      const syncCellVisual = () => {
        const vel = this.engine.state.builder.pattern[lane]?.[step] ?? 0;
        cell.classList.toggle('is-on', vel > 0);
        cell.classList.toggle('is-accent', vel >= 0.98);
      };
      cell.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.engine.setBuilderStepAccent(lane, step);
        syncCellVisual();
      });
      cell.addEventListener('dblclick', (e) => {
        e.preventDefault();
        this.engine.setBuilderStepAccent(lane, step);
        syncCellVisual();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.toggleBuilderRoute(btn.dataset.builderRoute as DeckId);
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.toggleBuilderPlay();
        this.renderActiveView();
      });
    });

    // MIXAUTO Style buttons
    root.querySelectorAll<HTMLElement>('[data-ma-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setMixAutoStyle(btn.dataset.maStyle as MixAutoStyle);
      });
    });

    // GOOGLE DRIVE View Interactions
    root.querySelectorAll<HTMLElement>('[data-drive-signin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.drive.signIn();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-signout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.drive.signOut();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-refresh]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.drive.refreshFiles();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-upload-audio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.fileInputDriveUpload.click();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.drive.setScopeFilter(btn.dataset.driveScope as DriveScopeFilter);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.drive.setCategoryFilter(btn.dataset.driveCat as DriveItemCategory);
      });
    });

    const searchInput = root.querySelector<HTMLInputElement>('[data-el="drive-search-input"]');
    if (searchInput) {
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          this.drive.setSearchQuery(searchInput.value);
          void this.drive.refreshFiles();
        }
      });
    }
    root.querySelectorAll<HTMLElement>('[data-drive-search-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = searchInput?.value ?? '';
        this.drive.setSearchQuery(val);
        void this.drive.refreshFiles();
      });
    });

    // Drive File Row actions
    root.querySelectorAll<HTMLElement>('[data-drive-load-a]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadDriveTrackToDeck(btn.dataset.driveLoadA!, 'A');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-load-b]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadDriveTrackToDeck(btn.dataset.driveLoadB!, 'B');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-load-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadDriveBuilderPreset(btn.dataset.driveLoadPreset!);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-load-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadDriveSession(btn.dataset.driveLoadSession!);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.promptDeleteDriveFile(btn.dataset.driveDelete!);
      });
    });

    // Studio Sync Card actions
    root.querySelectorAll<HTMLElement>('[data-drive-rec-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.toggleMasterRecording();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-download-mix]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rec = this.engine.state.recorder;
        if (!rec.lastRecordingUrl) return;
        const input = root.querySelector<HTMLInputElement>('[data-el="mix-name-input"]');
        const raw = input?.value?.trim() || rec.lastRecordingName || 'Spectral_Mix.wav';
        const fileName = /\.(wav|mp3|m4a|webm)$/i.test(raw) ? raw : `${raw}.wav`;
        const a = document.createElement('a');
        a.href = rec.lastRecordingUrl;
        a.download = fileName;
        a.click();
      });
    });
    // Master Bus 3-Band EQ & Limiter Controls
    root.querySelectorAll<HTMLElement>('[data-master-eq-bypass]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.toggleMasterEQBypass();
        if (this.studioDrawerOpen) this.renderStudioDrawer();
        else this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-master-limiter-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.toggleMasterLimiter();
        if (this.studioDrawerOpen) this.renderStudioDrawer();
        else this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-master-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.resetMasterBus();
        this.showToast('Master EQ & Limiter reset to default', 'cyan');
        if (this.studioDrawerOpen) this.renderStudioDrawer();
        else this.renderActiveView();
      });
    });

    // Live 16-Pad Velocity-Sensitive Drum Performance Grid
    root.querySelectorAll<HTMLElement>('[data-pad-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setPadViewMode(btn.dataset.padMode as PadViewMode);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-pad-fullvel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.togglePadFullVelocity();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-pad-overdub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.togglePadOverdub();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-pad-repeat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setPadNoteRepeat(Number(btn.dataset.padRepeat) as NoteRepeatRate);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drum-pad]').forEach((padEl) => {
      const idx = Number(padEl.dataset.drumPad);
      const velocityFromSample = (nyInv: number, pressure: number): number => {
        const posVel = 0.25 + nyInv * 0.75; // Top = 1.0 hard, bottom = 0.25 ghost
        if (pressure > 0 && pressure !== 0.5) {
          return Math.max(0.25, Math.min(1.0, pressure * 0.65 + posVel * 0.35));
        }
        return posVel;
      };
      bindCachedPointerDrag(padEl, {
        onStart: (s) => {
          triggerTactilePress(padEl, 0.95);
          const vel = velocityFromSample(s.nyInv, s.event.pressure);
          const tapCount = this.registerMultiTap(`drum-pad:${idx}`);
          const keyBadge = padEl.querySelector<HTMLElement>('.sc-drum-pad-key');
          if (tapCount === 2) {
            this.engine.stopDrumPadHold(idx);
            padEl.classList.remove('is-active');
            if (keyBadge) keyBadge.textContent = `${DRUM_PADS[idx]?.keyHint ?? ''} · OFF`;
            this.showToast(`${DRUM_PADS[idx]?.label ?? 'Pad'} · 2× OFF`, 'cyan');
            return;
          }
          if (tapCount === 3) {
            this.engine.latchDrumPadTapeHold(idx, vel);
            padEl.classList.add('is-active');
            if (keyBadge) keyBadge.textContent = 'TAPE HOLD · SLOW';
            this.showToast(`${DRUM_PADS[idx]?.label ?? 'Pad'} · 3× Tape Hold Slowdown`, 'orange');
            return;
          }
          // 1 tap = normal hit
          if (this.engine.isDrumPadLatched(idx)) {
            this.engine.stopDrumPadHold(idx);
            padEl.classList.remove('is-active');
          }
          this.engine.startPadHold(idx, vel);
        },
        onMove: (s) => {
          this.engine.updatePadHoldVelocity(idx, velocityFromSample(s.nyInv, s.event.pressure));
        },
        onEnd: () => {
          releaseTactilePress(padEl, 0.95);
          this.engine.endPadHold(idx);
        },
      });
    });

    // Offline IndexedDB Crate Controls
    root.querySelectorAll<HTMLElement>('[data-crate-source]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.crateSource = btn.dataset.crateSource as CrateSource;
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.localCrate.setFilter(btn.dataset.localCat as LocalCrateFilter);
      });
    });
    const localSearchInput = root.querySelector<HTMLInputElement>('[data-el="local-search-input"]');
    if (localSearchInput) {
      localSearchInput.addEventListener('input', () => {
        this.localCrate.setSearchQuery(localSearchInput.value);
      });
    }
    root.querySelectorAll<HTMLElement>('[data-local-load-a]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadLocalCrateItem(btn.dataset.localLoadA!, 'A');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-load-b]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadLocalCrateItem(btn.dataset.localLoadB!, 'B');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-load-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadLocalCrateItemToSet(btn.dataset.localLoadSet!);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-load-pattern]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleLoadLocalPatternItem(btn.dataset.localLoadPattern!);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-export-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.handleDownloadLocalCrateItem(btn.dataset.localExportItem!);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.localDelete!;
        const found = this.localCrate.state.items.find((it) => it.id === id);
        this.pendingConfirmation = {
          title: 'Remove Offline Item?',
          message: `Remove "${found?.name ?? 'this file'}" from offline IndexedDB storage?`,
          confirmLabel: 'REMOVE',
          danger: true,
          onConfirm: async () => {
            await this.localCrate.deleteItem(id);
            this.showToast('Removed item from Offline Crate', 'orange');
          },
        };
        this.renderConfirmationModal();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-save-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector<HTMLInputElement>('[data-el="preset-name-input"]');
        const name = input?.value?.trim() || this.draftPresetName;
        this.draftPresetName = name;
        const payload = this.engine.exportBuilderPreset(name);
        void this.localCrate.savePattern(payload).then((saved) => {
          if (saved) {
            this.showToast(`Saved "${saved.name}" to Offline Crate`, 'green');
          }
        });
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-save-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector<HTMLInputElement>('[data-el="session-name-input"]');
        const name = input?.value?.trim() || this.draftSessionName;
        this.draftSessionName = name;
        const payload = this.engine.exportSessionSnapshot(name);
        void this.localCrate.saveSession(payload).then((saved) => {
          if (saved) {
            this.showToast(`Saved Session "${saved.name}" offline`, 'green');
          }
        });
      });
    });
    root.querySelectorAll<HTMLElement>('[data-local-load-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.localLoadSession!;
        void this.localCrate.getItemWithBlob(id).then(async (res) => {
          if (!res) return;
          try {
            const text = await res.blob.text();
            const parsed = JSON.parse(text) as CockpitSessionPayload;
            this.engine.applySessionSnapshot(parsed);
            this.showToast(`Restored offline session "${res.meta.name}"`, 'green');
            this.setView('CONTROL');
          } catch {
            this.showToast('Could not restore offline session JSON', 'red');
          }
        });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-drive-upload-mix]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector<HTMLInputElement>('[data-el="mix-name-input"]');
        void this.handleUploadRecordedMixToDrive(input?.value ?? '');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-save-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector<HTMLInputElement>('[data-el="preset-name-input"]');
        void this.handleSaveBuilderPresetToDrive(input?.value ?? '');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-save-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector<HTMLInputElement>('[data-el="session-name-input"]');
        void this.handleSaveSessionToDrive(input?.value ?? '');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-create-slides]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = root.querySelector<HTMLInputElement>('[data-el="slides-name-input"]');
        void this.handleCreateDjSetSlidesPresentation(input?.value);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-inspect-slides]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.driveInspectSlides;
        if (id) void this.handleInspectSlidesPresentation(id);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-update-slides]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.driveUpdateSlides;
        const title = btn.dataset.driveSlidesTitle || this.draftSlidesName;
        if (id) this.promptUpdateDjSetSlidesPresentation(id, title);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-drive-close-slides]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.drive.closeSlideDeckInspector();
      });
    });

    // SYNTH & 8-SLICE SAMPLER INTERACTIONS (Smartphone Tap/Hold Sub-Menus & Pads)
    root.querySelectorAll<HTMLElement>('[data-groove-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.grooveSubtab as Exclude<GrooveSubTab, null>;
        this.grooveSubTab = this.grooveSubTab === tab ? null : tab;
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-style-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.builderStyleIdx) || 0;
        this.engine.setBuilderStyle(idx);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-builder-swing-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.builderSwingBtn) || 0;
        this.engine.setBuilderSwing(val);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.synthSubtab as Exclude<SynthSubTab, null>;
        this.synthSubTab = this.synthSubTab === tab ? null : tab;
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-arp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rate = Number(btn.dataset.synthArp) as 0 | 4 | 8 | 16;
        this.synthArpLoopRate = rate;
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-latch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.synthHoldLatch = !this.synthHoldLatch;
        if (!this.synthHoldLatch) {
          this.stopSynthArpLoop();
          this.synthLatchedMidis = [];
          this.synthLatchedPadIdx = -1;
          this.engine.synthAllNotesOff();
        }
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-flt-btn]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [hzStr, resStr] = (btn.dataset.synthFltBtn ?? '').split(':');
        const hz = Number(hzStr) || 1200;
        const res = Number(resStr) || 4.0;
        this.engine.setSynthParam('cutoffHz', hz);
        this.engine.setSynthParam('resonance', res);
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-flt-hold]').forEach((btn) => {
      const [hzStr, resStr] = (btn.dataset.synthFltHold ?? '').split(':');
      const targetHz = Number(hzStr) || 7600;
      const targetRes = Number(resStr) || 13.0;
      let held = false;
      let downAt = 0;
      let prevHz = 1400;
      let prevRes = 4.0;

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        held = true;
        downAt = performance.now();
        prevHz = this.engine.state.synth.cutoffHz;
        prevRes = this.engine.state.synth.resonance;
        btn.setPointerCapture?.(e.pointerId);
        btn.classList.add('is-active');
        this.engine.setSynthParam('cutoffHz', targetHz);
        this.engine.setSynthParam('resonance', targetRes);
        const badge = root.querySelector<HTMLElement>('[data-el="synth-cutoff-badge"]');
        if (badge) badge.textContent = `${(targetHz / 1000).toFixed(1)}kHz ACID`;
      });

      const releaseAcidHold = () => {
        if (!held) return;
        held = false;
        const elapsed = performance.now() - downAt;
        if (elapsed >= 190) {
          const restoreHz = prevHz > 5000 ? 1200 : prevHz;
          const restoreRes = prevRes > 9 ? 4.2 : prevRes;
          this.engine.setSynthParam('cutoffHz', restoreHz);
          this.engine.setSynthParam('resonance', restoreRes);
        }
        this.renderActiveView();
      };
      btn.addEventListener('pointerup', releaseAcidHold);
      btn.addEventListener('pointercancel', releaseAcidHold);
    });
    root.querySelectorAll<HTMLElement>('[data-synth-lfo-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [depthStr, targetStr, divStr] = (btn.dataset.synthLfoQuick ?? '').split(':');
        this.engine.setSynthParam('lfoDepth', Number(depthStr) || 0);
        if (targetStr) this.engine.setSynthLfoTarget(targetStr as SynthLfoTarget);
        if (divStr) this.engine.setSynthLfoRateDiv(divStr as SynthLfoRateDiv);
        this.renderActiveView();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-oct-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const oct = Number(btn.dataset.synthOctSet);
        if (Number.isFinite(oct)) {
          this.engine.setSynthOctave(oct);
        }
      });
    });
    root.querySelectorAll<HTMLElement>('[data-sampler-pitch-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = Number(btn.dataset.samplerPitchSet);
        if (Number.isFinite(st)) {
          this.engine.setSamplerPitch(st);
        }
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-mode]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.stopSynthArpLoop();
        this.engine.setSynthMode(btn.dataset.synthMode as SynthMode);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-preset]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const idx = Number(btn.dataset.synthPreset);
        this.engine.applySynthPreset(idx);
        this.showToast(`Synth Preset: ${SYNTH_PRESETS[idx]?.name ?? 'Custom'}`, 'cyan');
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-wave]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.setSynthWaveform(btn.dataset.synthWave as SynthWaveform);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-lfo-target]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.setSynthLfoTarget(btn.dataset.synthLfoTarget as SynthLfoTarget);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-lfo-div]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.setSynthLfoRateDiv(btn.dataset.synthLfoDiv as SynthLfoRateDiv);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-oct]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const delta = Number(btn.dataset.synthOct) || 0;
        this.engine.setSynthOctave(this.engine.state.synth.octave + delta);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-synth-scale]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.setSynthScaleLock(btn.dataset.synthScale as SynthScaleMode);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-stop-hold], [data-synth-panic]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.stopSynthArpLoop();
        this.synthHoldLatch = false;
        this.synthLatchedMidis = [];
        this.synthLatchedPadIdx = -1;
        this.engine.stopAllHoldSlowdowns();
        root
          .querySelectorAll<HTMLElement>('[data-synth-pad], [data-sampler-slice], [data-drum-pad]')
          .forEach((p) => p.classList.remove('is-active'));
        this.showToast('Stop Hold · All held sounds silenced', 'violet');
        this.renderActiveView();
      });
    });

    // Voicing Mode Selector (Mono / Chord / 5th+Oct)
    root.querySelectorAll<HTMLElement>('[data-synth-voicing]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.synthVoicing as 'MONO' | 'CHORD' | 'POWER';
        if (mode && mode !== this.synthVoicingMode) {
          this.synthVoicingMode = mode;
          this.stopSynthArpLoop();
          this.synthLatchedMidis = [];
          this.synthLatchedPadIdx = -1;
          this.engine.synthAllNotesOff();
          this.renderActiveView();
        }
      });
    });

    // 8-Pad Tactile Chord & Bass Matrix (Multi-Touch + Slide Glissando + Loop/Arp + Hold Latch)
    const padMatrixEl = root.querySelector<HTMLElement>('[data-el="synth-pad-matrix"]');
    if (padMatrixEl) {
      interface CachedPadCell {
        idx: number;
        midis: number[];
        el: HTMLElement;
        left: number;
        right: number;
        top: number;
        bottom: number;
      }

      const activePadPointers = new Map<number, { idx: number; midis: number[]; el: HTMLElement }>();
      let cachedPads: CachedPadCell[] = [];

      const refreshPadCache = (): void => {
        cachedPads = [];
        padMatrixEl.querySelectorAll<HTMLElement>('[data-synth-pad]').forEach((el, i) => {
          const r = el.getBoundingClientRect();
          const midis = (el.dataset.synthPad ?? '')
            .split(',')
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n));
          cachedPads.push({
            idx: Number(el.dataset.synthPadIdx ?? i),
            midis,
            el,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
          });
        });
      };

      const findPadAt = (x: number, y: number): CachedPadCell | null => {
        for (let i = 0; i < cachedPads.length; i++) {
          const p = cachedPads[i];
          if (x >= p.left && x <= p.right && y >= p.top && y <= p.bottom) return p;
        }
        return null;
      };

      const isMidiHeldByOtherPad = (midi: number, ignorePid: number): boolean => {
        for (const [pid, entry] of activePadPointers.entries()) {
          if (pid !== ignorePid && entry.midis.includes(midi)) return true;
        }
        return false;
      };

      const isElHeldByOtherPad = (el: HTMLElement, ignorePid: number): boolean => {
        for (const [pid, entry] of activePadPointers.entries()) {
          if (pid !== ignorePid && entry.el === el) return true;
        }
        return false;
      };

      const triggerPadNotes = (midis: number[]) => {
        if (this.synthArpLoopRate > 0) {
          this.startSynthArpLoop(midis);
        } else {
          this.stopSynthArpLoop();
          for (const m of midis) {
            void this.engine.synthNoteOn(m, 0.88);
          }
        }
      };

      padMatrixEl.addEventListener('pointerdown', (e) => {
        if (activePadPointers.size === 0) refreshPadCache();
        const hit = findPadAt(e.clientX, e.clientY);
        if (!hit) return;
        e.preventDefault();

        const tapCount = this.registerMultiTap(`synth-pad:${hit.idx}`);
        const modeBadge = hit.el.querySelector<HTMLElement>('.sc-synth-pad-mode');

        // 2 Taps = Turn OFF / Stop Hold
        if (tapCount === 2) {
          this.stopSynthArpLoop();
          this.engine.setSynthTapeSlowdown(false, 1.0);
          for (const m of this.synthLatchedMidis) {
            this.engine.synthNoteOff(m);
          }
          for (const m of hit.midis) {
            this.engine.synthNoteOff(m);
          }
          this.synthLatchedMidis = [];
          this.synthLatchedPadIdx = -1;
          hit.el.classList.remove('is-active');
          if (modeBadge) modeBadge.textContent = 'OFF';
          this.showToast(`Pad ${hit.el.dataset.padLabel ?? hit.idx + 1} · 2× OFF`, 'cyan');
          return;
        }

        // Release any previous latched notes when pressing a new pad
        if (this.synthLatchedMidis.length > 0 && this.synthLatchedPadIdx !== hit.idx) {
          this.stopSynthArpLoop();
          for (const m of this.synthLatchedMidis) {
            this.engine.synthNoteOff(m);
          }
          padMatrixEl
            .querySelectorAll<HTMLElement>('[data-synth-pad]')
            .forEach((p) => p.classList.remove('is-active'));
        }

        // 3 Taps = Hold + Automatic Tape Slowdown (louder lows, quieter highs)
        if (tapCount === 3) {
          padMatrixEl.setPointerCapture(e.pointerId);
          activePadPointers.set(e.pointerId, { idx: hit.idx, midis: hit.midis, el: hit.el });
          hit.el.classList.add('is-active');
          this.synthLatchedMidis = [...hit.midis];
          this.synthLatchedPadIdx = hit.idx;
          triggerPadNotes(hit.midis);
          this.engine.setSynthTapeSlowdown(true, 0.68);
          if (modeBadge) modeBadge.textContent = 'TAPE HOLD';
          this.showToast(
            `Pad ${hit.el.dataset.padLabel ?? hit.idx + 1} · 3× Tape Hold Slowdown`,
            'orange'
          );
          return;
        }

        // 1 Tap = Normal Play (100% tape speed)
        this.engine.setSynthTapeSlowdown(false, 1.0);
        padMatrixEl.setPointerCapture(e.pointerId);
        activePadPointers.set(e.pointerId, { idx: hit.idx, midis: hit.midis, el: hit.el });
        hit.el.classList.add('is-active');
        if (this.synthHoldLatch) {
          this.synthLatchedMidis = [...hit.midis];
          this.synthLatchedPadIdx = hit.idx;
          if (modeBadge) modeBadge.textContent = 'HOLD ON';
        } else {
          this.synthLatchedMidis = [];
          this.synthLatchedPadIdx = -1;
          if (modeBadge) modeBadge.textContent = '1× · 2×OFF · 3×HOLD';
        }
        triggerPadNotes(hit.midis);
      });

      padMatrixEl.addEventListener('pointermove', (e) => {
        const prev = activePadPointers.get(e.pointerId);
        if (!prev) return;
        const hit = findPadAt(e.clientX, e.clientY);
        if (!hit || hit.el === prev.el) return;
        if (!isElHeldByOtherPad(prev.el, e.pointerId) && this.synthLatchedPadIdx !== prev.idx) {
          prev.el.classList.remove('is-active');
        }
        for (const m of prev.midis) {
          if (!isMidiHeldByOtherPad(m, e.pointerId) && !this.synthLatchedMidis.includes(m)) {
            this.engine.synthNoteOff(m);
          }
        }
        activePadPointers.set(e.pointerId, { idx: hit.idx, midis: hit.midis, el: hit.el });
        hit.el.classList.add('is-active');
        if (this.synthHoldLatch || this.engine.isSynthTapeSlowdownActive()) {
          this.synthLatchedMidis = [...hit.midis];
          this.synthLatchedPadIdx = hit.idx;
        }
        triggerPadNotes(hit.midis);
        if (this.engine.isSynthTapeSlowdownActive()) {
          this.engine.setSynthTapeSlowdown(true, 0.68);
        }
      });

      const releasePad = (e: PointerEvent) => {
        const entry = activePadPointers.get(e.pointerId);
        if (!entry) return;
        activePadPointers.delete(e.pointerId);
        if (padMatrixEl.hasPointerCapture(e.pointerId)) {
          padMatrixEl.releasePointerCapture(e.pointerId);
        }

        if (this.synthLatchedPadIdx === entry.idx) {
          // Keep playing hands-free when latched via 3 taps or Hold Latch!
          if (activePadPointers.size === 0) cachedPads = [];
          return;
        }

        if (!isElHeldByOtherPad(entry.el, e.pointerId)) {
          entry.el.classList.remove('is-active');
        }
        if (activePadPointers.size === 0) {
          this.stopSynthArpLoop();
          cachedPads = [];
        }
        for (const m of entry.midis) {
          if (!isMidiHeldByOtherPad(m, e.pointerId)) {
            this.engine.synthNoteOff(m);
          }
        }
      };

      padMatrixEl.addEventListener('pointerup', releasePad);
      padMatrixEl.addEventListener('pointercancel', releasePad);
    }

    // 8-Slice Sampler Controls & Tactile Pads
    root.querySelectorAll<HTMLElement>('[data-sampler-grab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deckId = btn.dataset.samplerGrab as DeckId;
        void this.engine.grabDeckToSampler(deckId).then((ok) => {
          if (ok) {
            this.showToast(`Captured 8-beat chop from Deck ${deckId}`, deckId === 'A' ? 'cyan' : 'orange');
          } else {
            this.showToast(`Deck ${deckId} audio not ready yet`, 'red');
          }
        });
      });
    });
    root.querySelectorAll<HTMLElement>('[data-sampler-load]').forEach((btn) => {
      btn.addEventListener('click', () => this.fileInputSampler.click());
    });
    root.querySelectorAll<HTMLElement>('[data-sampler-mode]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.setSamplerMode(btn.dataset.samplerMode as SamplerPlaybackMode);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-sampler-choke]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.toggleSamplerChoke();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-sampler-pitch]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const delta = Number(btn.dataset.samplerPitch) || 0;
        this.engine.setSamplerPitch(this.engine.state.sampler.pitchSemitones + delta);
      });
    });
    root.querySelectorAll<HTMLElement>('[data-sampler-slice]').forEach((padEl) => {
      const sliceIdx = Number(padEl.dataset.samplerSlice);
      let sliceLatched = false;
      bindCachedPointerDrag(padEl, {
        onStart: (s) => {
          const relY = Math.max(0.25, Math.min(1, s.nyInv));
          triggerTactilePress(padEl, 0.95);
          const tapCount = this.registerMultiTap(`sampler-slice:${sliceIdx}`);
          const idxBadge = padEl.querySelector<HTMLElement>('.sc-sampler-pad-idx');

          if (tapCount === 2) {
            sliceLatched = false;
            this.engine.stopSamplerSlices();
            padEl.classList.remove('is-active');
            if (idxBadge) idxBadge.textContent = `0${sliceIdx + 1} · OFF`;
            this.showToast(`Slice ${sliceIdx + 1} · 2× OFF`, 'cyan');
            return;
          }

          if (tapCount === 3) {
            sliceLatched = true;
            root
              .querySelectorAll<HTMLElement>('[data-sampler-slice]')
              .forEach((p) => p.classList.remove('is-active'));
            padEl.classList.add('is-active');
            if (idxBadge) idxBadge.textContent = `0${sliceIdx + 1} · TAPE HOLD`;
            void this.engine.triggerSamplerSlice(sliceIdx, 0.4 + relY * 0.6, true);
            this.showToast(`Slice ${sliceIdx + 1} · 3× Tape Hold Slowdown`, 'orange');
            return;
          }

          sliceLatched = false;
          this.engine.setSynthTapeSlowdown(false, 1.0);
          padEl.classList.add('is-active');
          if (idxBadge) idxBadge.textContent = `0${sliceIdx + 1} · 1× · 2×OFF · 3×HOLD`;
          void this.engine.triggerSamplerSlice(sliceIdx, 0.4 + relY * 0.6, false);
        },
        onEnd: () => {
          releaseTactilePress(padEl, 0.95);
          if (sliceLatched) {
            // Keep looping in 3-tap Tape Hold Slowdown mode
            return;
          }
          padEl.classList.remove('is-active');
          this.engine.releaseSamplerSlice(sliceIdx);
        },
      });
    });
  }

  private startSynthArpLoop(midis: number[]): void {
    this.stopSynthArpLoop();
    if (midis.length === 0) return;

    const s = this.engine.state;
    const bpm = Math.max(70, Math.min(200, s.decks.A.bpm || 124));
    const beatMs = 60000 / bpm;
    const stepMs =
      this.synthArpLoopRate === 16
        ? beatMs / 4
        : this.synthArpLoopRate === 8
          ? beatMs / 2
          : beatMs;
    const gateMs = Math.max(36, Math.round(stepMs * 0.62));
    let stepCursor = 0;

    const firePulse = () => {
      if (this.synthVoicingMode === 'CHORD' && this.synthArpLoopRate < 16) {
        for (const m of midis) {
          void this.engine.synthNoteOn(m, 0.9);
        }
        window.setTimeout(() => {
          for (const m of midis) {
            this.engine.synthNoteOff(m);
          }
        }, gateMs);
      } else {
        const arpPool =
          midis.length > 1
            ? [...midis, midis[0] + 12]
            : [midis[0], midis[0] + 12, midis[0] + 7, midis[0]];
        const note = arpPool[stepCursor % arpPool.length];
        stepCursor++;
        void this.engine.synthNoteOn(note, 0.92);
        window.setTimeout(() => {
          this.engine.synthNoteOff(note);
        }, gateMs);
      }
    };

    firePulse();
    this.synthArpTimer = window.setInterval(firePulse, Math.max(55, Math.round(stepMs)));
  }

  private stopSynthArpLoop(): void {
    if (this.synthArpTimer) {
      window.clearInterval(this.synthArpTimer);
      this.synthArpTimer = 0;
    }
  }

  private async handleLoadLocalCrateItem(id: string, deckId: DeckId): Promise<void> {
    // Race-safe cancellation token so rapid track taps never overwrite newer deck loads
    const prevToken = this.deckCrateLoadToken[deckId];
    if (prevToken) prevToken.cancelled = true;
    const token: CrateLoadToken = { cancelled: false };
    this.deckCrateLoadToken[deckId] = token;

    const res = await this.localCrate.getItemWithBlob(id, token);
    if (token.cancelled) return;
    if (!res) {
      this.showToast('Could not read offline audio blob from IndexedDB', 'red');
      return;
    }
    const file = new File([res.blob], res.meta.name, { type: res.meta.mimeType });
    this.showToast(`Loading offline track into Deck ${deckId}…`, deckId === 'A' ? 'cyan' : 'orange');
    const committed = await this.engine.loadCustomTrack(deckId, file);
    if (token.cancelled || !committed) return;
    const d = this.engine.state.decks[deckId];
    this.showToast(
      `Deck ${deckId}: ${d.title} · ${d.bpm.toFixed(1)} BPM · ${d.key}`,
      deckId === 'A' ? 'cyan' : 'orange'
    );
  }

  private async handleLoadLocalCrateItemToSet(id: string): Promise<void> {
    const res = await this.localCrate.getItemWithBlob(id);
    if (!res) {
      this.showToast(
        this.t('Не удалось загрузить файл из фонотеки', 'Could not read offline audio blob from IndexedDB'),
        'red'
      );
      return;
    }
    const file = new File([res.blob], res.meta.name, { type: res.meta.mimeType });
    const set = this.engine.state.tenTrackSet;
    const customBrokenIdx = set.tracks.findIndex((tr, idx) => idx !== set.activeIndex && !tr.isCustomFile);
    const slotIdx = customBrokenIdx >= 0 ? customBrokenIdx : (set.activeIndex + 1) % 10;
    await this.engine.replaceSetTrackWithFile(slotIdx, file);
    this.showToast(
      this.t(
        `Слот ${String(slotIdx + 1).padStart(2, '0')} Авто-DJ Сета ← ${res.meta.name}`,
        `Auto-DJ Set Slot ${String(slotIdx + 1).padStart(2, '0')} ← ${res.meta.name}`
      ),
      'violet'
    );
  }

  private async handleLoadLocalPatternItem(id: string): Promise<void> {
    const res = await this.localCrate.getItemWithBlob(id);
    if (!res) return;
    try {
      const parsed = JSON.parse(await res.blob.text()) as BuilderPresetPayload;
      this.engine.applyBuilderPreset(parsed);
      this.showToast(`Loaded offline pattern "${parsed.name}"`, 'violet');
      this.setView('BUILDER');
    } catch {
      this.showToast('Invalid pattern JSON in Offline Crate', 'red');
    }
  }

  private async handleDownloadLocalCrateItem(id: string): Promise<void> {
    const res = await this.localCrate.getItemWithBlob(id);
    if (!res) return;
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.meta.name;
    a.click();
    this.showToast(`Exporting "${res.meta.name}"`, 'green');
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private readKnobRawValue(id: string): number {
    const s = this.engine.state;
    if (id.startsWith('eq-low-')) return s.decks[id.slice(-1) as DeckId].eqLow;
    if (id.startsWith('eq-mid-')) return s.decks[id.slice(-1) as DeckId].eqMid;
    if (id.startsWith('eq-high-')) return s.decks[id.slice(-1) as DeckId].eqHigh;
    if (id.startsWith('filter-')) return s.decks[id.slice(-1) as DeckId].filter;
    if (id.startsWith('gain-')) return s.decks[id.slice(-1) as DeckId].gainDb;
    if (id === 'master-eq-low') return s.master.eqLowDb;
    if (id === 'master-eq-mid') return s.master.eqMidDb;
    if (id === 'master-eq-high') return s.master.eqHighDb;
    if (id === 'master-thresh') return s.master.limiterThresholdDb;
    if (id === 'master-ceil') return s.master.limiterCeilingDb;
    if (id === 'master-makeup') return s.master.makeupGainDb;
    if (id === 'master-drive') return s.master.driveAmount;
    if (id === 'master-width') return s.master.stereoWidth;
    if (id === 'synth-cutoff') {
      return Math.log(Math.max(80, s.synth.cutoffHz) / 80) / Math.log(14000 / 80);
    }
    if (id === 'synth-res') return s.synth.resonance;
    if (id === 'synth-sub') return s.synth.subLevel;
    if (id === 'synth-detune') return s.synth.detuneCents;
    if (id === 'synth-atk') return s.synth.attackSec;
    if (id === 'synth-dec') return s.synth.decaySec;
    if (id === 'synth-sus') return s.synth.sustain;
    if (id === 'synth-rel') return s.synth.releaseSec;
    if (id === 'synth-lfo') return s.synth.lfoDepth;
    if (id === 'synth-vol') return s.synth.volume;
    if (id === 'sampler-atk') return s.sampler.attackSec;
    if (id === 'sampler-rel') return s.sampler.releaseSec;
    if (id === 'sampler-vol') return s.sampler.volume;
    if (id.startsWith('stem-')) {
      const [, deckId, key] = id.split('-');
      return s.stems[deckId as DeckId][key as StemKey].gainDb;
    }
    return 0;
  }

  private applyKnobDrag(id: string, startVal: number, deltaY: number): void {
    if (id.startsWith('eq-low-')) {
      const d = id.slice(-1) as DeckId;
      this.engine.setDeckEQ(d, 'low', knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id.startsWith('eq-mid-')) {
      const d = id.slice(-1) as DeckId;
      this.engine.setDeckEQ(d, 'mid', knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id.startsWith('eq-high-')) {
      const d = id.slice(-1) as DeckId;
      this.engine.setDeckEQ(d, 'high', knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id.startsWith('filter-')) {
      const d = id.slice(-1) as DeckId;
      this.engine.setDeckFilter(d, knobDragValue(startVal, deltaY, 0, 1, 120));
    } else if (id.startsWith('gain-')) {
      const d = id.slice(-1) as DeckId;
      this.engine.setDeckGainDb(d, knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id === 'master-eq-low') {
      this.engine.setMasterEQ('low', knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id === 'master-eq-mid') {
      this.engine.setMasterEQ('mid', knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id === 'master-eq-high') {
      this.engine.setMasterEQ('high', knobDragValue(startVal, deltaY, -12, 12, 5));
    } else if (id === 'master-thresh') {
      this.engine.setMasterLimiterThreshold(knobDragValue(startVal, deltaY, -24, 0, 5));
    } else if (id === 'master-ceil') {
      this.engine.setMasterLimiterCeiling(knobDragValue(startVal, deltaY, -6, 0, 16));
    } else if (id === 'master-makeup') {
      this.engine.setMasterMakeupGain(knobDragValue(startVal, deltaY, 0, 12, 9));
    } else if (id === 'master-drive') {
      this.engine.setMasterDrive(knobDragValue(startVal, deltaY, 0, 1, 130));
    } else if (id === 'master-width') {
      this.engine.setMasterStereoWidth(knobDragValue(startVal, deltaY, 0.5, 1.6, 120));
    } else if (id === 'synth-cutoff') {
      const norm = knobDragValue(startVal, deltaY, 0, 1, 140);
      this.engine.setSynthParam('cutoffHz', 80 * Math.pow(14000 / 80, norm));
    } else if (id === 'synth-res') {
      this.engine.setSynthParam('resonance', knobDragValue(startVal, deltaY, 0.5, 18, 7));
    } else if (id === 'synth-sub') {
      this.engine.setSynthParam('subLevel', knobDragValue(startVal, deltaY, 0, 1, 120));
    } else if (id === 'synth-detune') {
      this.engine.setSynthParam('detuneCents', knobDragValue(startVal, deltaY, 0, 35, 3.6));
    } else if (id === 'synth-atk') {
      this.engine.setSynthParam('attackSec', knobDragValue(startVal, deltaY, 0.002, 1.2, 100));
    } else if (id === 'synth-dec') {
      this.engine.setSynthParam('decaySec', knobDragValue(startVal, deltaY, 0.02, 1.8, 70));
    } else if (id === 'synth-sus') {
      this.engine.setSynthParam('sustain', knobDragValue(startVal, deltaY, 0.02, 1, 120));
    } else if (id === 'synth-rel') {
      this.engine.setSynthParam('releaseSec', knobDragValue(startVal, deltaY, 0.02, 2.2, 60));
    } else if (id === 'synth-lfo') {
      this.engine.setSynthParam('lfoDepth', knobDragValue(startVal, deltaY, 0, 1, 120));
    } else if (id === 'synth-vol') {
      this.engine.setSynthParam('volume', knobDragValue(startVal, deltaY, 0, 1, 120));
    } else if (id === 'sampler-atk') {
      this.engine.setSamplerParam('attackSec', knobDragValue(startVal, deltaY, 0.002, 0.5, 220));
    } else if (id === 'sampler-rel') {
      this.engine.setSamplerParam('releaseSec', knobDragValue(startVal, deltaY, 0.01, 1.5, 80));
    } else if (id === 'sampler-vol') {
      this.engine.setSamplerParam('volume', knobDragValue(startVal, deltaY, 0, 1, 120));
    } else if (id.startsWith('stem-')) {
      const [, deckId, key] = id.split('-');
      this.engine.setStemGain(
        deckId as DeckId,
        key as StemKey,
        knobDragValue(startVal, deltaY, -24, 6, 4.5)
      );
    }
  }

  private resetKnob(id: string): void {
    if (id.startsWith('eq-low-')) this.engine.setDeckEQ(id.slice(-1) as DeckId, 'low', 0);
    else if (id.startsWith('eq-mid-')) this.engine.setDeckEQ(id.slice(-1) as DeckId, 'mid', 0);
    else if (id.startsWith('eq-high-')) this.engine.setDeckEQ(id.slice(-1) as DeckId, 'high', 0);
    else if (id.startsWith('filter-')) this.engine.setDeckFilter(id.slice(-1) as DeckId, 0.5);
    else if (id.startsWith('gain-')) this.engine.setDeckGainDb(id.slice(-1) as DeckId, 0);
    else if (id === 'master-eq-low') this.engine.setMasterEQ('low', 0);
    else if (id === 'master-eq-mid') this.engine.setMasterEQ('mid', 0);
    else if (id === 'master-eq-high') this.engine.setMasterEQ('high', 0);
    else if (id === 'master-thresh') this.engine.setMasterLimiterThreshold(-2.0);
    else if (id === 'master-ceil') this.engine.setMasterLimiterCeiling(-0.3);
    else if (id === 'master-makeup') this.engine.setMasterMakeupGain(0);
    else if (id === 'master-drive') this.engine.setMasterDrive(0.12);
    else if (id === 'master-width') this.engine.setMasterStereoWidth(1.04);
    else if (id === 'synth-cutoff') this.engine.setSynthParam('cutoffHz', 1800);
    else if (id === 'synth-res') this.engine.setSynthParam('resonance', 4.0);
    else if (id === 'synth-sub') this.engine.setSynthParam('subLevel', 0.35);
    else if (id === 'synth-detune') this.engine.setSynthParam('detuneCents', 8);
    else if (id === 'synth-atk') this.engine.setSynthParam('attackSec', 0.012);
    else if (id === 'synth-dec') this.engine.setSynthParam('decaySec', 0.25);
    else if (id === 'synth-sus') this.engine.setSynthParam('sustain', 0.55);
    else if (id === 'synth-rel') this.engine.setSynthParam('releaseSec', 0.28);
    else if (id === 'synth-lfo') this.engine.setSynthParam('lfoDepth', 0.2);
    else if (id === 'synth-vol') this.engine.setSynthParam('volume', 0.72);
    else if (id === 'sampler-atk') this.engine.setSamplerParam('attackSec', 0.005);
    else if (id === 'sampler-rel') this.engine.setSamplerParam('releaseSec', 0.14);
    else if (id === 'sampler-vol') this.engine.setSamplerParam('volume', 0.85);
    else if (id.startsWith('stem-')) {
      const [, deckId, key] = id.split('-');
      this.engine.setStemGain(deckId as DeckId, key as StemKey, 0);
    }
  }

  // =========================================================================
  // 120 FPS PROMOTION RENDERING LOOP (Zero DOM Queries, Diff-Only Mutations)
  // =========================================================================
  private startLoop(): void {
    const step = () => {
      if (!document.hidden) {
        const needDetailedMetering = this.activeView !== 'CONTROL' || this.studioDrawerOpen;
        this.engine.tick(needDetailedMetering);
        this.updateLiveVisuals();
      }
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private updateLiveVisuals(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const isCtrl = this.activeView === 'CONTROL';

    // Pause WebGL background shader on opaque CONTROL DJ console to save full GPU pass
    if (!isCtrl) {
      this.webglStage?.update({
        bass: s.master.bassEnergy,
        mid: s.master.midEnergy,
        high: s.master.highEnergy,
        deckA: dA.vuLevel,
        deckB: dB.vuLevel,
        crossfader: s.crossfader,
        playing: dA.isPlaying || dB.isPlaying,
      });
    }

    // Sidebar & Studio Drawer recording telemetry
    if (this.classCache.get('__rec') !== s.recorder.isRecording) {
      this.classCache.set('__rec', s.recorder.isRecording);
      this.sideStudioBtnEl?.classList.toggle('is-recording', s.recorder.isRecording);
    }
    if (this.studioDrawerOpen) {
      const recText = s.recorder.isRecording
        ? formatTime(s.recorder.durationSec)
        : 'REC WAV';
      if (this.textCache.get('__rec_label') !== recText) {
        this.textCache.set('__rec_label', recText);
        this.setText('drawer-rec-label', recText);
      }
      this.toggleClass('drawer-rec-btn', 'is-recording', s.recorder.isRecording);
    }

    // Ultra-fast dedicated path for primary DJ Console (skips 45+ off-screen legacy DOM lookups)
    if (isCtrl && !this.studioDrawerOpen) {
      this.setText('title-A', dA.title);
      this.setText('title-B', dB.title);
      this.setText('edj-bpm-A', dA.bpm.toFixed(1));
      this.setText('edj-bpm-B', dB.bpm.toFixed(1));
      this.setText(
        'wedj-rem-A',
        this.deckTimeRemain.A
          ? formatTime(dA.duration - dA.currentTime, true)
          : formatTime(dA.currentTime, false)
      );
      this.setText(
        'wedj-rem-B',
        this.deckTimeRemain.B
          ? formatTime(dB.duration - dB.currentTime, true)
          : formatTime(dB.currentTime, false)
      );
      this.setText(
        'wedj-pitch-A',
        Math.abs(dA.pitchOffsetPercent) < 0.05
          ? 'PITCH'
          : `${dA.pitchOffsetPercent > 0 ? '+' : ''}${dA.pitchOffsetPercent.toFixed(1)}%`
      );
      this.setText(
        'wedj-pitch-B',
        Math.abs(dB.pitchOffsetPercent) < 0.05
          ? 'PITCH'
          : `${dB.pitchOffsetPercent > 0 ? '+' : ''}${dB.pitchOffsetPercent.toFixed(1)}%`
      );

      const rotA = `translate3d(0,0,0) rotate(${dA.jogAngle.toFixed(2)}deg)`;
      const rotB = `translate3d(0,0,0) rotate(${dB.jogAngle.toFixed(2)}deg)`;
      this.setStyleTransform('jog-platter-A', rotA);
      this.setStyleTransform('jog-platter-B', rotB);
      this.setStyleTransform('jog-ring-A', `translate3d(0,0,0) rotate(${(dA.jogAngle + 195).toFixed(2)}deg)`);
      this.setStyleTransform('jog-ring-B', `translate3d(0,0,0) rotate(${(dB.jogAngle - 42).toFixed(2)}deg)`);
      this.toggleClass('jog-wrap-A', 'is-playing', dA.isPlaying);
      this.toggleClass('jog-wrap-B', 'is-playing', dB.isPlaying);
      this.toggleClass('jog-wrap-A', 'is-backspin', dA.jogVelocityDegSec < -18);
      this.toggleClass('jog-wrap-B', 'is-backspin', dB.jogVelocityDegSec < -18);
      this.toggleClass('jog-wrap-A', 'is-braking', dA.isBraking || dA.jogSlipFriction > 0.28);
      this.toggleClass('jog-wrap-B', 'is-braking', dB.isBraking || dB.jogSlipFriction > 0.28);
      this.toggleClass('wedj-play-A', 'is-playing', dA.isPlaying && !dA.isBraking);
      this.toggleClass('wedj-play-B', 'is-playing', dB.isPlaying && !dB.isBraking);
      this.toggleClass('edj-tt-A', 'is-playing', dA.isPlaying);
      this.toggleClass('edj-tt-B', 'is-playing', dB.isPlaying);
      this.toggleClass('edj-arm-A', 'is-playing', dA.isPlaying);
      this.toggleClass('edj-arm-B', 'is-playing', dB.isPlaying);
      this.toggleClass('edj-strobe-A', 'is-playing', dA.isPlaying);
      this.toggleClass('edj-strobe-B', 'is-playing', dB.isPlaying);
      this.toggleClass('edj-sync-bar-A', 'is-on', dA.isSync);
      this.toggleClass('edj-sync-bar-B', 'is-on', dB.isSync);
      this.toggleClass('edj-thumb-clamp-A', 'is-clamped', dA.loopRollBeats > 0);
      this.toggleClass('edj-thumb-clamp-B', 'is-clamped', dB.loopRollBeats > 0);
      this.toggleClass('wedj-phrase-sync', 'is-synced', dA.isSync || dB.isSync);

      const automixLive = s.mixAuto.active || s.tenTrackSet.isRunning;
      const liveXfModeLbl = s.mixAuto.active
        ? `${this.t('СВОДКА', 'GOLD MIX')} ${s.mixAuto.barsRemaining}B`
        : s.tenTrackSet.isRunning
          ? `${this.t('СЕТ', 'SET')} ${s.tenTrackSet.activeIndex + 1}/${s.tenTrackSet.tracks.length}`
          : this.t('СВОДКА', 'GOLD MIX');
      this.setText('wedj-xf-mode-lbl', liveXfModeLbl);
      this.toggleClass('wedj-gold-mix-btn', 'is-live', automixLive);
      const goldProgPct = s.mixAuto.active ? s.mixAuto.progress * 100 : s.tenTrackSet.isRunning ? 100 : 0;
      this.setStyleProp('wedj-gold-prog', 'width', `${goldProgPct.toFixed(1)}%`);

      const xfLeft = `${(s.crossfader * 100).toFixed(1)}%`;
      if (this.styleCache.get('xf-thumb') !== xfLeft) {
        this.styleCache.set('xf-thumb', xfLeft);
        const thumbs = this.elAllMap.get('xf-thumb');
        if (thumbs) {
          for (let i = 0; i < thumbs.length; i++) thumbs[i].style.left = xfLeft;
        }
        const xfTrack = this.elMap.get('wedj-xf-track');
        if (xfTrack) xfTrack.style.setProperty('--xf-pct', xfLeft);
      }

      const volNormA = Math.max(0, Math.min(1, dA.volume / 1.15));
      const volNormB = Math.max(0, Math.min(1, dB.volume / 1.15));
      this.setStyleProp('vol-cap-A', 'bottom', `${(volNormA * 86).toFixed(1)}%`);
      this.setStyleProp('vol-fill-A', 'height', `${(volNormA * 100).toFixed(1)}%`);
      this.setStyleProp('vol-cap-B', 'bottom', `${(volNormB * 86).toFixed(1)}%`);
      this.setStyleProp('vol-fill-B', 'height', `${(volNormB * 100).toFixed(1)}%`);

      if (this.edjMenuOpen) {
        this.toggleClass('wedj-rec-btn', 'is-recording', s.recorder.isRecording);
        this.setText(
          'wedj-rec-lbl',
          s.recorder.isRecording ? formatTime(s.recorder.durationSec) : this.t('Запись WAV', 'REC WAV')
        );
      }

      if ((this.edjSamplerXfLink.A || this.edjSamplerXfLink.B) && s.crossfader !== this.lastAppliedXfSampler) {
        this.lastAppliedXfSampler = s.crossfader;
        if (this.edjSamplerXfLink.A) {
          this.engine.setDeckSamplePadVolume('A', this.edjSamplerBaseVol.A * Math.cos(s.crossfader * Math.PI * 0.5));
        }
        if (this.edjSamplerXfLink.B) {
          this.engine.setDeckSamplePadVolume('B', this.edjSamplerBaseVol.B * Math.sin(s.crossfader * Math.PI * 0.5));
        }
      }

      if (this.edjProMixerOpen) {
        const dFltA = dA.filter - 0.5;
        const dFltB = dB.filter - 0.5;
        this.setStyleProp('pro-flt-fill-A', 'left', `${(dFltA >= 0 ? 50 : 50 + dFltA * 100).toFixed(1)}%`);
        this.setStyleProp('pro-flt-fill-A', 'width', `${(Math.abs(dFltA) * 100).toFixed(1)}%`);
        this.setStyleProp('pro-flt-fill-B', 'left', `${(dFltB >= 0 ? 50 : 50 + dFltB * 100).toFixed(1)}%`);
        this.setStyleProp('pro-flt-fill-B', 'width', `${(Math.abs(dFltB) * 100).toFixed(1)}%`);
      }

      const syncTabDots = (deckId: DeckId, d: DeckRuntimeState) => {
        this.toggleClass(`wedj-dot-${deckId}-fx`, 'is-lit', s.activeFx !== null || Math.abs(d.filter - 0.5) > 0.04);
        this.toggleClass(`wedj-dot-${deckId}-loop`, 'is-lit', d.loopBeats > 0 || d.loopRollBeats > 0);
        this.toggleClass(
          `wedj-dot-${deckId}-eq`,
          'is-lit',
          d.killHigh || d.killMid || d.killLow || Math.abs(d.eqHigh) > 0.4 || Math.abs(d.eqMid) > 0.4 || Math.abs(d.eqLow) > 0.4
        );
        this.toggleClass(`wedj-dot-${deckId}-cues`, 'is-lit', d.hotCues.some((c) => c !== null));
      };
      syncTabDots('A', dA);
      syncTabDots('B', dB);

      if (this.deckInlineTab.A !== null || this.deckInlineTab.B !== null) {
        const syncDeckSheet = (deckId: DeckId, d: DeckRuntimeState) => {
          const tab = this.deckInlineTab[deckId];
          if (!tab) return;
          if (tab === 'LOOP') {
            const beatsArr = [0.125, 0.25, 0.5, 1, 2, 4];
            for (let i = 0; i < beatsArr.length; i++) {
              const b = beatsArr[i];
              this.toggleClass(`rpad-loop-${deckId}-${b}`, 'is-active', d.loopBeats === b);
              this.toggleClass(`rpad-loop-${deckId}-${b}`, 'is-roll', d.loopRollBeats === b);
            }
          } else if (tab === 'CUES') {
            for (let i = 0; i < 4; i++) {
              this.toggleClass(`rpad-cue-${deckId}-${i}`, 'is-armed', d.hotCues[i] !== null);
            }
          } else if (tab === 'EQ') {
            const vals = [d.eqLow, d.eqMid, d.eqHigh, d.gainDb];
            const keys = ['low', 'mid', 'high', 'gain'];
            for (let i = 0; i < 4; i++) {
              const v = vals[i];
              const norm = Math.max(0, Math.min(1, (v + 12) / 24));
              this.setStyleProp(`edj-eq-fill-${deckId}-${keys[i]}`, 'height', `${(norm * 100).toFixed(1)}%`);
              this.setStyleProp(`edj-eq-cap-${deckId}-${keys[i]}`, 'bottom', `${(norm * 86).toFixed(1)}%`);
              this.setText(`edj-eq-val-${deckId}-${keys[i]}`, `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`);
            }
          } else if (tab === 'STEMS') {
            const stemKeys: StemKey[] = ['vocals', 'drums', 'bass', 'music'];
            for (let i = 0; i < 4; i++) {
              const k = stemKeys[i];
              const st = s.stems[deckId][k];
              const muted = st.mute || st.gainDb <= -23.5;
              this.toggleClass(`rpad-stem-${deckId}-${k}`, 'is-muted', muted);
              this.toggleClass(`rpad-stem-${deckId}-${k}`, 'is-on', !muted);
              this.toggleClass(`rpad-stem-${deckId}-${k}`, 'is-solo', st.solo);
            }
          } else if (tab === 'FX') {
            const delta = d.filter - 0.5;
            this.setStyleProp(`flt-fill-${deckId}`, 'left', `${(delta >= 0 ? 50 : 50 + delta * 100).toFixed(1)}%`);
            this.setStyleProp(`flt-fill-${deckId}`, 'width', `${(Math.abs(delta) * 100).toFixed(1)}%`);
            const fxs: ActiveFxName[] = ['echo', 'flanger', 'phaser', 'gate', 'crush', 'riser'];
            for (let i = 0; i < fxs.length; i++) {
              this.toggleClass(`rpad-fx-${deckId}-${fxs[i]}`, 'is-active', s.activeFx === fxs[i]);
            }
          }
        };
        syncDeckSheet('A', dA);
        syncDeckSheet('B', dB);
      }

      this.updateLedLadder('ctrl-A1', dA.vuLevel);
      this.updateLedLadder('ctrl-B1', dB.vuLevel);
      this.paintAllVisibleCanvases();
      return;
    }

    if (this.activeView === 'DRIVE' && s.recorder.isRecording) {
      this.setText('drive-rec-timer', `● ${formatTime(s.recorder.durationSec)}`);
    }

    // Cached text updates
    this.setText('title-A', dA.title);
    this.setText('title-B', dB.title);
    this.setText('fmt-A', dA.isLoading ? 'LOAD…' : dA.fileFormat || 'SYNTH');
    this.setText('fmt-B', dB.isLoading ? 'LOAD…' : dB.fileFormat || 'SYNTH');
    this.toggleClass('fmt-A', 'is-loading', Boolean(dA.isLoading));
    this.toggleClass('fmt-B', 'is-loading', Boolean(dB.isLoading));
    this.setText('bpm-A', dA.bpm.toFixed(1));
    this.setText('bpm-B', dB.bpm.toFixed(1));
    this.setText('jog-bpm-A', dA.bpm.toFixed(1));
    this.setText('jog-bpm-B', dB.bpm.toFixed(1));
    const subA = dA.isBraking
      ? this.t('ТОРМОЗ', 'BRAKE')
      : dA.tapeHoldSlowdown
        ? this.t('ПЛЁНКА ХОЛД', 'TAPE HOLD')
        : dA.loopRollBeats > 0
          ? `ROLL ${dA.loopRollBeats}B`
          : dA.slipMode
            ? `${dA.key} · SLIP`
            : dA.loopBeats > 0
              ? `${dA.key} · ${dA.loopBeats}B`
              : dA.key;
    const subB = dB.isBraking
      ? this.t('ТОРМОЗ', 'BRAKE')
      : dB.tapeHoldSlowdown
        ? this.t('ПЛЁНКА ХОЛД', 'TAPE HOLD')
        : dB.loopRollBeats > 0
          ? `ROLL ${dB.loopRollBeats}B`
          : dB.slipMode
            ? `${dB.key} · SLIP`
            : dB.loopBeats > 0
              ? `${dB.key} · ${dB.loopBeats}B`
              : dB.key;
    this.setText('jog-sub-A', subA);
    this.setText('jog-sub-B', subB);
    this.setText('rem-A', formatTime(dA.duration - dA.currentTime, true));
    this.setText('rem-B', formatTime(dB.duration - dB.currentTime, true));
    this.setText('cur-A', formatTime(dA.currentTime));
    this.setText('cur-B', formatTime(dB.currentTime));
    this.setText('mini-bpm', `${dA.bpm.toFixed(1)} BPM`);
    this.setText(
      'pitch-val-A',
      `${dA.pitchOffsetPercent >= 0 ? '+' : ''}${dA.pitchOffsetPercent.toFixed(1)}%`
    );
    this.setText(
      'pitch-val-B',
      `${dB.pitchOffsetPercent >= 0 ? '+' : ''}${dB.pitchOffsetPercent.toFixed(1)}%`
    );
    this.setText('loop-val-A', dA.loopBeats > 0 ? `${dA.loopBeats}B` : '2');
    this.setText('loop-val-B', dB.loopBeats > 0 ? `${dB.loopBeats}B` : '2');
    const showMix = this.studioDrawerOpen && this.studioDrawerTab === 'MIX';
    const showFx = this.studioDrawerOpen && this.studioDrawerTab === 'FX';
    const showAuto = this.studioDrawerOpen && this.studioDrawerTab === 'AUTO';

    if (showFx) {
      this.setText('riser-pct', `${s.riserIntensity.toFixed(0)}%`);
    }
    if (showAuto) {
      this.setText('ma-bars', String(s.mixAuto.barsRemaining));
      this.setText(
        'ma-title',
        s.mixAuto.active
          ? this.t('Авто-Пилот активен', 'Auto-Pilot Active')
          : this.t('Авто-Пилот Сведения', 'Auto-Pilot Director')
      );
      this.setText('ma-sub', s.mixAuto.statusText);
      this.setText(
        'ma-btn',
        s.mixAuto.active
          ? this.t('Ручной перехват', 'Manual Takeover')
          : this.t('Запустить Авто-Сведение', 'Launch Auto-Pilot Blend')
      );
      this.toggleClass('ma-btn', 'is-live', s.mixAuto.active);
      this.toggleClass('ma-cont-btn', 'is-armed', s.mixAuto.continuousMode);
      this.setText(
        'ma-cont-btn',
        s.mixAuto.continuousMode
          ? this.t('Непрерывный сет · ВКЛ', 'Continuous Set · ON')
          : this.t('Непрерывный сет · ВЫКЛ', 'Continuous Set · OFF')
      );
      this.setText('autore-label', s.mixAuto.autoRemixLabel);
      this.setStyleProp(
        'autore-phase-fill',
        'width',
        `${(s.mixAuto.autoRemixPhase * 100).toFixed(1)}%`
      );
    }
    if (this.activeView === 'MIXAUTO') {
      const set = s.tenTrackSet;
      const ma = s.mixAuto;
      const stageLabels: Record<typeof set.phaseStage, string> = {
        STANDBY: this.t('ОЖИДАНИЕ', 'STANDBY'),
        PLAYING: this.t('В ЭФИРЕ', 'ON AIR'),
        CUE_LOCK: this.t('ЗАХВАТ ФАЗЫ', 'CUE LOCK'),
        PHRASE_BLEND: this.t('ВХОД ФРАЗЫ', 'PHRASE BLEND'),
        BASS_SWAP: this.t('ОБМЕН БАСА', 'BASS SWAP'),
        RELEASE: this.t('ВЫХОД НА ТРЕК', 'RELEASE'),
      };
      this.setText(
        'tset-progress',
        `${this.t('ТРЕК', 'TRACK')} ${String(set.activeIndex + 1).padStart(2, '0')} / 10`
      );
      this.setText('tset-status', ma.statusText);
      this.setText('tset-phase', `${Math.round(set.phaseCoherence * 100)}%`);
      const subSafe = set.bassClashRisk < 0.32;
      this.setText(
        'tset-subsafe',
        subSafe ? this.t('ЧИСТО', 'CLEAN') : this.t('КОНТРОЛЬ', 'GUARD')
      );
      this.toggleClass('tset-subsafe', 'is-good', subSafe);
      this.toggleClass('tset-subsafe', 'is-warn', !subSafe);
      this.setText('tset-headroom', `${set.headroomDb.toFixed(1)} dB`);
      this.setText('tset-stage', stageLabels[set.phaseStage]);
      this.setText(
        'tset-bars-rem',
        ma.active
          ? `${ma.barsRemaining}B`
          : set.isRunning && ma.nextPhraseCountdownBars > 0
            ? `${this.t('ДО МИКСА', 'TO MIX')} ${ma.nextPhraseCountdownBars}B`
            : `${ma.transitionBars}B`
      );
      this.setText(
        'tset-next-btn',
        ma.active
          ? `${this.t('Идёт', 'Mixing')} · ${ma.barsRemaining}B`
          : this.t('Свести сейчас', 'Mix Now')
      );
      this.toggleClass('tset-next-btn', 'is-busy', ma.active);
      this.setText(
        'tset-start-btn',
        set.isRunning
          ? this.t('Стоп 10-Сет', 'Stop 10-Set')
          : this.t('Старт 10-Сет', 'Start 10-Set')
      );
      this.toggleClass('tset-start-btn', 'is-live', set.isRunning);
      this.toggleClass('tset-progress', 'is-live', set.isRunning);
      this.setText(
        'tset-clash-pct',
        `${this.t('КОНФЛИКТ САБА', 'SUB CLASH')}: ${Math.round(set.bassClashRisk * 100)}%`
      );
      this.setStyleProp('tset-out-low', 'width', `${(set.outBands.low * 100).toFixed(1)}%`);
      this.setStyleProp('tset-out-mid', 'width', `${(set.outBands.mid * 100).toFixed(1)}%`);
      this.setStyleProp('tset-out-high', 'width', `${(set.outBands.high * 100).toFixed(1)}%`);
      this.setStyleProp('tset-in-low', 'width', `${(set.inBands.low * 100).toFixed(1)}%`);
      this.setStyleProp('tset-in-mid', 'width', `${(set.inBands.mid * 100).toFixed(1)}%`);
      this.setStyleProp('tset-in-high', 'width', `${(set.inBands.high * 100).toFixed(1)}%`);
    }

    // Cached class & label toggles
    this.setText(
      'play-A',
      dA.isBraking
        ? this.t('ТОРМОЗ', 'BRAKE')
        : dA.tapeHoldSlowdown
          ? this.t('ПЛЁНКА ХОЛД', 'TAPE HOLD')
          : isCtrl
            ? dA.isPlaying
              ? '❚❚'
              : '▶ II'
            : dA.isPlaying
              ? this.t('ПАУЗА', 'PAUSE')
              : this.t('СТАРТ', 'PLAY')
    );
    this.setText(
      'play-B',
      dB.isBraking
        ? this.t('ТОРМОЗ', 'BRAKE')
        : dB.tapeHoldSlowdown
          ? this.t('ПЛЁНКА ХОЛД', 'TAPE HOLD')
          : isCtrl
            ? dB.isPlaying
              ? '❚❚'
              : '▶ II'
            : dB.isPlaying
              ? this.t('ПАУЗА', 'PAUSE')
              : this.t('СТАРТ', 'PLAY')
    );
    this.toggleClass('play-A', 'is-playing', dA.isPlaying && !dA.isBraking);
    this.toggleClass('play-B', 'is-playing', dB.isPlaying && !dB.isBraking);
    this.toggleClass('play-A', 'is-braking', dA.isBraking);
    this.toggleClass('play-B', 'is-braking', dB.isBraking);
    this.toggleClass('jog-wrap-A', 'is-playing', dA.isPlaying);
    this.toggleClass('jog-wrap-B', 'is-playing', dB.isPlaying);
    this.toggleClass('jog-wrap-A', 'is-braking', dA.isBraking);
    this.toggleClass('jog-wrap-B', 'is-braking', dB.isBraking);
    this.toggleClass('sync-A', 'is-synced', dA.isSync);
    this.toggleClass('sync-B', 'is-synced', dB.isSync);
    this.toggleClass('slip-A', 'is-active', dA.slipMode);
    this.toggleClass('slip-B', 'is-active', dB.slipMode);
    this.toggleClass('loop-btn-A', 'is-active', dA.loopBeats > 0);
    this.toggleClass('loop-btn-B', 'is-active', dB.loopBeats > 0);
    this.toggleClass('kill-low-A', 'is-killed', dA.killLow);
    this.toggleClass('kill-mid-A', 'is-killed', dA.killMid);
    this.toggleClass('kill-high-A', 'is-killed', dA.killHigh);
    this.toggleClass('kill-low-B', 'is-killed', dB.killLow);
    this.toggleClass('kill-mid-B', 'is-killed', dB.killMid);
    this.toggleClass('kill-high-B', 'is-killed', dB.killHigh);

    for (let slot = 0; slot < 4; slot++) {
      this.toggleClass(
        `hc-A-${slot}`,
        'is-set',
        dA.hotCues[slot] !== null && dA.hotCues[slot] !== undefined
      );
      this.toggleClass(
        `hc-B-${slot}`,
        'is-set',
        dB.hotCues[slot] !== null && dB.hotCues[slot] !== undefined
      );
    }

    // OLED Jog Ring progress arc
    const jogCirc = 2 * Math.PI * 33;
    const progANorm = Math.max(0, Math.min(1, dA.currentTime / Math.max(1, dA.duration)));
    const progBNorm = Math.max(0, Math.min(1, dB.currentTime / Math.max(1, dB.duration)));
    const arcOffA = (jogCirc * (1 - progANorm)).toFixed(1);
    const arcOffB = (jogCirc * (1 - progBNorm)).toFixed(1);
    if (this.styleCache.get('jog-arc-A') !== arcOffA) {
      this.styleCache.set('jog-arc-A', arcOffA);
      const arcElA = this.elMap.get('jog-arc-A') as SVGCircleElement | undefined;
      if (arcElA) arcElA.style.strokeDashoffset = arcOffA;
    }
    if (this.styleCache.get('jog-arc-B') !== arcOffB) {
      this.styleCache.set('jog-arc-B', arcOffB);
      const arcElB = this.elMap.get('jog-arc-B') as SVGCircleElement | undefined;
      if (arcElB) arcElB.style.strokeDashoffset = arcOffB;
    }

    const anyPlay = dA.isPlaying || dB.isPlaying;
    this.setText('play-both', anyPlay ? '❚❚' : '▶');
    this.toggleClass('play-both', 'is-playing', anyPlay);

    this.setText(
      'ma-btn',
      s.mixAuto.active
        ? this.t('Ручной перехват', 'Manual Takeover')
        : this.t('Запустить Авто-Сведение', 'Launch Auto-Pilot Blend')
    );
    this.toggleClass('ma-btn', 'is-live', s.mixAuto.active);

    // GPU-composited transforms & live WeDJ telemetry (sub-degree precision for 120 FPS friction curves)
    this.setStyleTransform(
      'jog-platter-A',
      `translate3d(0,0,0) rotate(${dA.jogAngle.toFixed(3)}deg)`
    );
    this.setStyleTransform(
      'jog-platter-B',
      `translate3d(0,0,0) rotate(${dB.jogAngle.toFixed(3)}deg)`
    );
    this.setStyleTransform(
      'jog-ring-A',
      `translate3d(0,0,0) rotate(${(dA.jogAngle + 195).toFixed(2)}deg)`
    );
    this.setStyleTransform(
      'jog-ring-B',
      `translate3d(0,0,0) rotate(${(dB.jogAngle - 42).toFixed(2)}deg)`
    );
    this.toggleClass('jog-wrap-A', 'is-backspin', dA.jogVelocityDegSec < -18);
    this.toggleClass('jog-wrap-B', 'is-backspin', dB.jogVelocityDegSec < -18);
    this.toggleClass('jog-wrap-A', 'is-braking', dA.isBraking || dA.jogSlipFriction > 0.28);
    this.toggleClass('jog-wrap-B', 'is-braking', dB.isBraking || dB.jogSlipFriction > 0.28);
    this.toggleClass('wedj-play-A', 'is-playing', dA.isPlaying && !dA.isBraking);
    this.toggleClass('wedj-play-B', 'is-playing', dB.isPlaying && !dB.isBraking);
    this.toggleClass('edj-tt-A', 'is-playing', dA.isPlaying);
    this.toggleClass('edj-tt-B', 'is-playing', dB.isPlaying);
    this.toggleClass('edj-arm-A', 'is-playing', dA.isPlaying);
    this.toggleClass('edj-arm-B', 'is-playing', dB.isPlaying);
    this.toggleClass('edj-strobe-A', 'is-playing', dA.isPlaying);
    this.toggleClass('edj-strobe-B', 'is-playing', dB.isPlaying);
    this.toggleClass('edj-sync-bar-A', 'is-on', dA.isSync);
    this.toggleClass('edj-sync-bar-B', 'is-on', dB.isSync);
    this.toggleClass('edj-thumb-clamp-A', 'is-clamped', dA.loopRollBeats > 0);
    this.toggleClass('edj-thumb-clamp-B', 'is-clamped', dB.loopRollBeats > 0);
    this.toggleClass('wedj-phrase-sync', 'is-synced', dA.isSync || dB.isSync);
    const automixLive = s.mixAuto.active || s.tenTrackSet.isRunning;
    if (this.topAutomixEl) {
      this.topAutomixEl.classList.toggle('is-active', automixLive);
    }
    if (this.topRecEl) {
      this.topRecEl.classList.toggle('is-recording', s.recorder.isRecording);
    }
    const liveXfModeLbl = s.mixAuto.active
      ? `${this.t('СВОДКА', 'GOLD MIX')} ${s.mixAuto.barsRemaining}B`
      : s.tenTrackSet.isRunning
        ? `${this.t('СЕТ', 'SET')} ${s.tenTrackSet.activeIndex + 1}/${s.tenTrackSet.tracks.length}`
        : this.t('СВОДКА', 'GOLD MIX');
    this.setText('wedj-xf-mode-lbl', liveXfModeLbl);
    this.toggleClass('wedj-gold-mix-btn', 'is-live', automixLive);
    const goldProgPct = s.mixAuto.active ? s.mixAuto.progress * 100 : s.tenTrackSet.isRunning ? 100 : 0;
    this.setStyleProp('wedj-gold-prog', 'width', `${goldProgPct.toFixed(1)}%`);

    // Zero-latency Loop Clamp active key glow sync
    const clampBeatsArr = [0.25, 0.5, 1, 2];
    for (let i = 0; i < 4; i++) {
      const b = clampBeatsArr[i];
      this.toggleClass(`wedj-clamp-A-${b}`, 'is-clamped', dA.loopRollBeats === b);
      this.toggleClass(`wedj-clamp-B-${b}`, 'is-clamped', dB.loopRollBeats === b);
    }

    // Top Deck Time (Elapsed/Remain toggle), BPM, and PITCH tag
    this.setText(
      'wedj-rem-A',
      this.deckTimeRemain.A
        ? formatTime(dA.duration - dA.currentTime, true)
        : formatTime(dA.currentTime, false)
    );
    this.setText(
      'wedj-rem-B',
      this.deckTimeRemain.B
        ? formatTime(dB.duration - dB.currentTime, true)
        : formatTime(dB.currentTime, false)
    );
    const bpmFixedA = dA.bpm.toFixed(1);
    const bpmFixedB = dB.bpm.toFixed(1);
    this.setText('edj-bpm-A', bpmFixedA);
    this.setText('edj-bpm-B', bpmFixedB);
    this.setText('wedj-bpm-int-A', bpmFixedA.slice(0, bpmFixedA.indexOf('.')));
    this.setText('wedj-bpm-dec-A', bpmFixedA.slice(bpmFixedA.indexOf('.')));
    this.setText('wedj-bpm-int-B', bpmFixedB.slice(0, bpmFixedB.indexOf('.')));
    this.setText('wedj-bpm-dec-B', bpmFixedB.slice(bpmFixedB.indexOf('.')));
    this.setText(
      'wedj-pitch-A',
      Math.abs(dA.pitchOffsetPercent) < 0.05
        ? 'PITCH'
        : `${dA.pitchOffsetPercent > 0 ? '+' : ''}${dA.pitchOffsetPercent.toFixed(1)}%`
    );
    this.setText(
      'wedj-pitch-B',
      Math.abs(dB.pitchOffsetPercent) < 0.05
        ? 'PITCH'
        : `${dB.pitchOffsetPercent > 0 ? '+' : ''}${dB.pitchOffsetPercent.toFixed(1)}%`
    );
    const beatsLeftA =
      !dA.isPlaying && dA.currentTime < 0.1
        ? 33
        : Math.max(1, 64 - (Math.floor((dA.currentTime * Math.max(60, dA.bpm)) / 60) % 64));
    const beatsLeftB =
      !dB.isPlaying && dB.currentTime < 0.1
        ? 20
        : Math.max(1, 64 - (Math.floor((dB.currentTime * Math.max(60, dB.bpm)) / 60) % 64));
    this.setText('wedj-beats-A', `${beatsLeftA} Beats`);
    this.setText('wedj-beats-B', `${beatsLeftB} Beats`);

    const xfLeft = `${(s.crossfader * 100).toFixed(1)}%`;
    if (this.styleCache.get('xf-thumb') !== xfLeft) {
      this.styleCache.set('xf-thumb', xfLeft);
      const thumbs = this.elAllMap.get('xf-thumb');
      if (thumbs) {
        for (let i = 0; i < thumbs.length; i++) {
          thumbs[i].style.left = xfLeft;
        }
      }
      const xfTrack = this.elMap.get('wedj-xf-track');
      if (xfTrack) {
        xfTrack.style.setProperty('--xf-pct', xfLeft);
      }
    }

    this.setStyleProp(
      'pitch-thumb-A',
      'top',
      `${((dA.pitchOffsetPercent / 24 + 0.5) * 100).toFixed(1)}%`
    );
    this.setStyleProp(
      'pitch-thumb-B',
      'top',
      `${((dB.pitchOffsetPercent / 24 + 0.5) * 100).toFixed(1)}%`
    );

    const volNormA = Math.max(0, Math.min(1, dA.volume / 1.15));
    const volNormB = Math.max(0, Math.min(1, dB.volume / 1.15));
    this.setStyleProp('vol-cap-A', 'bottom', `${(volNormA * 86).toFixed(1)}%`);
    this.setStyleProp('vol-fill-A', 'height', `${(volNormA * 100).toFixed(1)}%`);
    this.setStyleProp('vol-cap-A2', 'bottom', `${Math.min(92, dA.filter * 90).toFixed(1)}%`);
    this.setStyleProp('vol-cap-B', 'bottom', `${(volNormB * 86).toFixed(1)}%`);
    this.setStyleProp('vol-fill-B', 'height', `${(volNormB * 100).toFixed(1)}%`);
    this.setStyleProp('vol-cap-B2', 'bottom', `${Math.min(92, dB.filter * 90).toFixed(1)}%`);

    this.setStyleProp(
      'prog-A',
      'width',
      `${((dA.currentTime / Math.max(1, dA.duration)) * 100).toFixed(1)}%`
    );
    this.setStyleProp(
      'prog-B',
      'width',
      `${((dB.currentTime / Math.max(1, dB.duration)) * 100).toFixed(1)}%`
    );

    // Optical 4-Beat Phase Meter, Center Auto-Pilot Director & Slide-Up Remix Pads Sync
    if (this.activeView === 'CONTROL') {
      const beatA = dA.isPlaying ? Math.floor((dA.currentTime * dA.bpm) / 60) & 3 : -1;
      const beatB = dB.isPlaying ? Math.floor((dB.currentTime * dB.bpm) / 60) & 3 : -1;
      for (let i = 0; i < 4; i++) {
        this.toggleClass(`phase-a-${i}`, 'is-lit', beatA === i);
        this.toggleClass(`phase-b-${i}`, 'is-lit', beatB === i);
      }
      const phaseLocked =
        dA.isPlaying && dB.isPlaying && Math.abs(dA.bpm - dB.bpm) < 0.25;
      this.toggleClass('phase-lock-ind', 'is-locked', phaseLocked);

      // Center Auto-Pilot Director live telemetry
      const ma = s.mixAuto;
      this.toggleClass('ctrl-auto-btn', 'is-live', ma.active);
      this.toggleClass('ctrl-auto-btn', 'is-remix', !ma.active && ma.autoRemixPreset !== 'OFF');
      this.toggleClass('ctrl-auto-set', 'is-armed', ma.continuousMode);
      const apLbl = ma.active
        ? `${this.t('СВЕДЕНИЕ', 'MIXING')} · ${ma.barsRemaining}B`
        : s.tenTrackSet.isRunning
          ? `${this.t('АВТО-СЕТ В ЭФИРЕ', 'AUTO-SET ON AIR')} · ${String(s.tenTrackSet.activeIndex + 1).padStart(2, '0')}/10`
          : this.t('ЧУДО-МИКСЕР · АВТО-СЕТ', 'MIRACLE AUTO-SET MIXER');
      this.setText('ctrl-auto-lbl', apLbl);
      const apProgPct = ma.active
        ? ma.progress * 100
        : ma.autoRemixPreset !== 'OFF'
          ? ma.autoRemixPhase * 100
          : 0;
      this.setStyleProp('ctrl-auto-prog', 'width', `${apProgPct.toFixed(1)}%`);

      // Bottom dock Master WAV REC indicator
      this.toggleClass('wedj-rec-btn', 'is-recording', s.recorder.isRecording);
      this.setText(
        'wedj-rec-lbl',
        s.recorder.isRecording ? formatTime(s.recorder.durationSec) : 'REC WAV'
      );

      // Per-deck quick tab active dot telemetry (LOOP / FX / STEMS / EQ / CUES)
      const syncTabDots = (deckId: DeckId, d: DeckRuntimeState) => {
        const stDeck = s.stems[deckId];
        const stemsMod =
          stDeck.vocals.mute ||
          stDeck.drums.mute ||
          stDeck.bass.mute ||
          stDeck.music.mute ||
          stDeck.vocals.solo ||
          stDeck.drums.solo ||
          stDeck.bass.solo ||
          stDeck.music.solo;
        this.toggleClass(
          `wedj-dot-${deckId}-loop`,
          'is-lit',
          d.loopBeats > 0 || d.loopRollBeats > 0
        );
        this.toggleClass(
          `wedj-dot-${deckId}-fx`,
          'is-lit',
          s.activeFx !== null || Math.abs(d.filter - 0.5) > 0.04
        );
        this.toggleClass(`wedj-dot-${deckId}-stems`, 'is-lit', stemsMod);
        this.toggleClass(
          `wedj-dot-${deckId}-eq`,
          'is-lit',
          d.killHigh ||
            d.killMid ||
            d.killLow ||
            Math.abs(d.eqHigh) > 0.4 ||
            Math.abs(d.eqMid) > 0.4 ||
            Math.abs(d.eqLow) > 0.4
        );
        this.toggleClass(
          `wedj-dot-${deckId}-cues`,
          'is-lit',
          d.hotCues.some((c) => c !== null) || d.slipMode
        );
      };
      syncTabDots('A', dA);
      syncTabDots('B', dB);
    }

    // Live Crossfader-to-Sampler Gain Link (IMG_7444 / IMG_7445)
    if ((this.edjSamplerXfLink.A || this.edjSamplerXfLink.B) && s.crossfader !== this.lastAppliedXfSampler) {
      this.lastAppliedXfSampler = s.crossfader;
      if (this.edjSamplerXfLink.A) {
        this.engine.setDeckSamplePadVolume('A', this.edjSamplerBaseVol.A * Math.cos(s.crossfader * Math.PI * 0.5));
      }
      if (this.edjSamplerXfLink.B) {
        this.engine.setDeckSamplePadVolume('B', this.edjSamplerBaseVol.B * Math.sin(s.crossfader * Math.PI * 0.5));
      }
    }

    // Expandable Pro Performance Strip live filter bars
    if (this.activeView === 'CONTROL' && this.edjProMixerOpen) {
      const syncProFlt = (deckId: DeckId, pos: number) => {
        const delta = pos - 0.5;
        const leftPct = delta >= 0 ? 50 : 50 + delta * 100;
        const widthPct = Math.abs(delta) * 100;
        this.setStyleProp(`pro-flt-fill-${deckId}`, 'left', `${leftPct.toFixed(1)}%`);
        this.setStyleProp(`pro-flt-fill-${deckId}`, 'width', `${widthPct.toFixed(1)}%`);
      };
      syncProFlt('A', dA.filter);
      syncProFlt('B', dB.filter);
    }

    const hasInlinePads =
      this.activeView === 'CONTROL' &&
      (this.deckInlineTab.A !== null || this.deckInlineTab.B !== null);

    if ((this.studioDrawerOpen && this.studioDrawerTab === 'PADS') || hasInlinePads) {
      // Bipolar Color Filter Fill Indicators
      const syncFilterFill = (deckId: DeckId, pos: number) => {
        const delta = pos - 0.5;
        const leftPct = delta >= 0 ? 50 : 50 + delta * 100;
        const widthPct = Math.abs(delta) * 100;
        this.setStyleProp(`flt-fill-${deckId}`, 'left', `${leftPct.toFixed(1)}%`);
        this.setStyleProp(`flt-fill-${deckId}`, 'width', `${widthPct.toFixed(1)}%`);
      };
      syncFilterFill('A', dA.filter);
      syncFilterFill('B', dB.filter);

      // Live Per-Deck Remix Pads state sync (supports both Studio Drawer & Inline WeDJ Sheets)
      const syncDeckPads = (deckId: DeckId, d: DeckRuntimeState) => {
        const activeMode =
          this.studioDrawerOpen && this.studioDrawerTab === 'PADS'
            ? this.deckPadMode[deckId]
            : this.deckInlineTab[deckId];
        if (activeMode === 'CUES') {
          for (let i = 0; i < 4; i++) {
            this.toggleClass(`rpad-cue-${deckId}-${i}`, 'is-armed', d.hotCues[i] !== null);
          }
        } else if (activeMode === 'LOOP') {
          const beatsArr = [0.125, 0.25, 0.5, 1, 2, 4, 8];
          for (let i = 0; i < beatsArr.length; i++) {
            const b = beatsArr[i];
            this.toggleClass(`rpad-loop-${deckId}-${b}`, 'is-active', d.loopBeats === b);
            this.toggleClass(`rpad-loop-${deckId}-${b}`, 'is-roll', d.loopRollBeats === b);
          }
        } else if (activeMode === 'EQ') {
          const eqBands: Array<{ k: 'low' | 'mid' | 'high' | 'gain'; v: number }> = [
            { k: 'low', v: d.eqLow },
            { k: 'mid', v: d.eqMid },
            { k: 'high', v: d.eqHigh },
            { k: 'gain', v: d.gainDb },
          ];
          for (let i = 0; i < 4; i++) {
            const b = eqBands[i];
            const norm = Math.max(0, Math.min(1, (b.v + 12) / 24));
            this.setStyleProp(`edj-eq-fill-${deckId}-${b.k}`, 'height', `${(norm * 100).toFixed(1)}%`);
            this.setStyleProp(`edj-eq-cap-${deckId}-${b.k}`, 'bottom', `${(norm * 86).toFixed(1)}%`);
            this.setText(`edj-eq-val-${deckId}-${b.k}`, `${b.v >= 0 ? '+' : ''}${b.v.toFixed(1)} dB`);
          }
        } else if (activeMode === 'STEMS') {
          const stemKeys: StemKey[] = ['vocals', 'drums', 'bass', 'music'];
          for (let i = 0; i < 4; i++) {
            const k = stemKeys[i];
            const st = s.stems[deckId][k];
            const muted = st.mute || st.gainDb <= -23.5;
            this.toggleClass(`rpad-stem-${deckId}-${k}`, 'is-muted', muted);
            this.toggleClass(`rpad-stem-${deckId}-${k}`, 'is-on', !muted);
            this.toggleClass(`rpad-stem-${deckId}-${k}`, 'is-solo', st.solo);
          }
        } else if (activeMode === 'FX') {
          const fxs: ActiveFxName[] = ['echo', 'flanger', 'phaser', 'gate', 'crush', 'riser'];
          for (let i = 0; i < fxs.length; i++) {
            this.toggleClass(`rpad-fx-${deckId}-${fxs[i]}`, 'is-active', s.activeFx === fxs[i]);
          }
        }
      };
      syncDeckPads('A', dA);
      syncDeckPads('B', dB);
    }

    // Update cached rotary knobs (only mutate DOM when value actually changed)
    const arcLen = 2 * Math.PI * 23 * 0.75;
    for (let i = 0; i < this.knobList.length; i++) {
      const k = this.knobList[i];
      const raw = this.readKnobRawValue(k.id);
      let norm = 0.5;
      if (
        k.id.startsWith('filter-') ||
        k.id === 'master-drive' ||
        k.id === 'synth-cutoff' ||
        k.id === 'synth-sub' ||
        k.id === 'synth-sus' ||
        k.id === 'synth-lfo' ||
        k.id === 'synth-vol' ||
        k.id === 'sampler-vol'
      ) {
        norm = raw;
      } else if (k.id.startsWith('stem-')) norm = (raw + 24) / 30;
      else if (k.id === 'master-thresh') norm = (raw + 24) / 24;
      else if (k.id === 'master-ceil') norm = (raw + 6) / 6;
      else if (k.id === 'master-makeup') norm = raw / 12;
      else if (k.id === 'master-width') norm = (raw - 0.5) / 1.1;
      else if (k.id === 'synth-res') norm = (raw - 0.5) / 17.5;
      else if (k.id === 'synth-detune') norm = raw / 35;
      else if (k.id === 'synth-atk') norm = (raw - 0.002) / 1.2;
      else if (k.id === 'synth-dec') norm = (raw - 0.02) / 1.8;
      else if (k.id === 'synth-rel') norm = (raw - 0.02) / 2.2;
      else if (k.id === 'sampler-atk') norm = (raw - 0.002) / 0.5;
      else if (k.id === 'sampler-rel') norm = (raw - 0.01) / 1.5;
      else norm = (raw + 12) / 24;
      norm = Math.max(0, Math.min(1, norm));

      if (Math.abs(norm - k.lastNorm) > 0.001) {
        k.lastNorm = norm;
        if (k.arc) {
          k.arc.style.strokeDashoffset = (arcLen * (1 - norm)).toFixed(1);
        }
        if (k.cap) {
          k.cap.style.transform = `translate3d(0,0,0) rotate(${(-135 + norm * 270).toFixed(1)}deg)`;
        }
        if (k.valEl) {
          if (
            k.id.startsWith('stem-') ||
            k.id.startsWith('master-eq-') ||
            k.id.startsWith('eq-') ||
            k.id.startsWith('gain-')
          ) {
            k.valEl.textContent = `${raw >= 0 ? '+' : ''}${raw.toFixed(1)} dB`;
          } else if (k.id.startsWith('filter-')) {
            const delta = Math.round((raw - 0.5) * 200);
            k.valEl.textContent =
              Math.abs(delta) <= 4 ? 'FLAT' : delta < 0 ? `LPF ${Math.abs(delta)}%` : `HPF ${delta}%`;
          } else if (k.id === 'master-thresh' || k.id === 'master-ceil') {
            k.valEl.textContent = `${raw.toFixed(1)} dB`;
          } else if (k.id === 'master-makeup') {
            k.valEl.textContent = `+${raw.toFixed(1)} dB`;
          } else if (
            k.id === 'master-drive' ||
            k.id === 'master-width' ||
            k.id === 'synth-sub' ||
            k.id === 'synth-sus' ||
            k.id === 'synth-lfo' ||
            k.id === 'synth-vol' ||
            k.id === 'sampler-vol'
          ) {
            k.valEl.textContent = `${Math.round(raw * 100)}%`;
          } else if (k.id === 'synth-cutoff') {
            const hz = s.synth.cutoffHz;
            k.valEl.textContent = hz >= 1000 ? `${(hz / 1000).toFixed(1)}k` : `${Math.round(hz)}Hz`;
          } else if (k.id === 'synth-res') {
            k.valEl.textContent = raw.toFixed(1);
          } else if (k.id === 'synth-detune') {
            k.valEl.textContent = `${Math.round(raw)}¢`;
          } else if (
            k.id === 'synth-atk' ||
            k.id === 'synth-dec' ||
            k.id === 'synth-rel' ||
            k.id === 'sampler-atk' ||
            k.id === 'sampler-rel'
          ) {
            k.valEl.textContent = `${Math.round(raw * 1000)}ms`;
          }
        }
      }
    }

    // Master Limiter Live Gain Reduction + LUFS/Peak/Phase Telemetry (Studio Drawer MIX)
    if (showMix) {
      const gr = s.master.gainReductionDb;
      const pk = s.master.peakDb;
      const lufs = s.master.lufsShort;
      const ph = s.master.phaseCorrelation;
      this.setText('master-lufs-val', `${lufs <= -59.5 ? '-∞' : lufs.toFixed(1)}`);
      this.setText('master-peak-val', `${pk <= -59.5 ? '-∞' : pk.toFixed(1)}`);
      this.setText('master-phase-val', `${ph >= 0 ? '+' : ''}${ph.toFixed(2)}`);
      this.setText('master-gr-val', `${gr.toFixed(1)} dB`);
      const grPct = Math.min(100, (Math.abs(gr) / 24) * 100);
      this.setStyleProp('master-gr-bar', 'width', `${grPct.toFixed(1)}%`);
    }

    // FX XY Pad & active states (Studio Drawer FX or Pioneer Mode 4 XY_FX)
    if (showFx || (this.activeView === 'CONTROL' && this.pioneerStageMode === 'XY_FX')) {
      this.setText('riser-pct', `${s.riserIntensity.toFixed(0)}%`);
      this.setStyleProp('xy-puck', 'left', `${(s.xyPad.x * 100).toFixed(1)}%`);
      this.setStyleProp('xy-puck', 'top', `${((1 - s.xyPad.y) * 100).toFixed(1)}%`);
      this.toggleClass('xy-puck', 'is-active', s.xyPad.active);
    }

    // Builder playhead highlight & 16-Pad Velocity Flash (O(1) delta swap)
    if (this.activeView === 'BUILDER') {
      const isRunning = s.builder.playing || dA.isPlaying || dB.isPlaying;
      const nextStep = isRunning ? s.builder.currentStep : -1;
      if (nextStep !== this.lastHighlightedStep) {
        if (this.lastHighlightedStep >= 0) {
          const prevCells = this.stepCellByIndex.get(this.lastHighlightedStep);
          if (prevCells) {
            for (let i = 0; i < prevCells.length; i++) {
              prevCells[i].classList.remove('is-playhead');
            }
          }
        }
        if (nextStep >= 0) {
          const nextCells = this.stepCellByIndex.get(nextStep);
          if (nextCells) {
            for (let i = 0; i < nextCells.length; i++) {
              nextCells[i].classList.add('is-playhead');
            }
          }
        }
        this.lastHighlightedStep = nextStep;
      }

      // 16-pad zero-GC velocity strike animation
      if (s.pads.lastPadIndex >= 0) {
        const padSpec = DRUM_PADS[s.pads.lastPadIndex];
        this.setText(
          'pad-vel-readout',
          `${padSpec?.label ?? 'PAD'} · VEL ${Math.round(s.pads.lastPadVelocity * 100)}%`
        );
      }
      const flashes = s.pads.padFlash;
      for (let i = 0; i < 16; i++) {
        const el = this.padElByIndex[i];
        if (!el) continue;
        const v = flashes[i] ?? 0;
        if (Math.abs(v - this.padFlashCache[i]) > 0.015) {
          this.padFlashCache[i] = v;
          el.style.setProperty('--pad-vel', v.toFixed(3));
          el.classList.toggle('is-hit', v > 0.04);
        }
      }
    }

    // Update LED Ladder VU Meters (only touches DOM when lit segment count changes)
    if (this.activeView === 'CONTROL') {
      this.updateLedLadder('ctrl-A1', dA.vuLevel);
      this.updateLedLadder('ctrl-A2', dA.vuLevel * 0.88);
      this.updateLedLadder('ctrl-B1', dB.vuLevel);
      this.updateLedLadder('ctrl-B2', dB.vuLevel * 0.88);
    }
    if (showMix) {
      this.updateLedLadder('mix-A', dA.vuLevel);
      this.updateLedLadder('mix-B', dB.vuLevel);
    }
    this.updateHorizontalMeter('master-L', s.vuMasterLeft);
    this.updateHorizontalMeter('master-R', s.vuMasterRight);

    // Repaint active Canvases
    this.paintAllVisibleCanvases();
  }

  private setText(elKey: string, val: string): void {
    if (this.textCache.get(elKey) === val) return;
    this.textCache.set(elKey, val);
    const el = this.elMap.get(elKey);
    if (el) el.textContent = val;
  }

  private toggleClass(elKey: string, cls: string, on: boolean): void {
    const cacheKey = `${elKey}:${cls}`;
    if (this.classCache.get(cacheKey) === on) return;
    this.classCache.set(cacheKey, on);
    const el = this.elMap.get(elKey);
    if (el) el.classList.toggle(cls, on);
  }

  private setStyleTransform(elKey: string, transform: string): void {
    if (this.styleCache.get(elKey) === transform) return;
    this.styleCache.set(elKey, transform);
    const el = this.elMap.get(elKey);
    if (el) el.style.transform = transform;
  }

  private setStyleProp(
    elKey: string,
    prop: 'top' | 'bottom' | 'left' | 'width' | 'height',
    val: string
  ): void {
    const key = `${elKey}:${prop}`;
    if (this.styleCache.get(key) === val) return;
    this.styleCache.set(key, val);
    const el = this.elMap.get(elKey);
    if (el) el.style[prop] = val;
  }

  private updateLedLadder(id: string, level01: number): void {
    const entry = this.vuMap.get(id);
    if (!entry) return;
    const total = entry.leds.length;
    const lit = Math.round(Math.max(0, Math.min(1, level01)) * total);
    if (lit === entry.lastLit) return;
    entry.lastLit = lit;
    for (let i = 0; i < total; i++) {
      const segIndex = total - 1 - i;
      entry.leds[i].classList.toggle('is-lit', segIndex < lit);
    }
  }

  private updateHorizontalMeter(id: string, level01: number): void {
    const entry = this.hvuMap.get(id);
    if (!entry) return;
    const total = entry.leds.length;
    const lit = Math.round(Math.max(0, Math.min(1, level01)) * total);
    if (lit === entry.lastLit) return;
    entry.lastLit = lit;
    for (let i = 0; i < total; i++) {
      entry.leds[i].classList.toggle('is-lit', i < lit);
    }
  }

  // =========================================================================
  // 120 FPS SUPER-RETINA XDR CANVAS RENDERERS (Dirty-Signature + Batched Paths)
  // =========================================================================
  private computeCanvasSignature(key: string, sigA: string, sigB: string): string {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;

    if (key === 'wedj-overview-a') {
      return `${this.activeTheme}:${this.edjSkin}:${(dA.currentTime * 10) | 0}:${dA.title}`;
    }
    if (key === 'wedj-overview-b') {
      return `${this.activeTheme}:${this.edjSkin}:${(dB.currentTime * 10) | 0}:${dB.title}`;
    }
    if (key === 'ctrl-wave-a' || key === 'edj-scroll-a' || key === 'mini-a') {
      return sigA;
    }
    if (key === 'ctrl-wave-b' || key === 'edj-scroll-b' || key === 'mini-b') {
      return sigB;
    }
    if (key === 'flow-vertical') {
      return `${sigA}|${sigB}`;
    }
    if (key === 'stems-master') {
      return s.stemsDeck === 'A' ? sigA : sigB;
    }
    if (key.startsWith('stem-')) {
      const stemKey = key.replace('stem-', '') as StemKey;
      const deckSig = s.stemsDeck === 'A' ? sigA : sigB;
      const stem = s.stems[s.stemsDeck][stemKey];
      return `${deckSig}:${stem.mute ? 1 : 0}:${(stem.gainDb * 10) | 0}`;
    }
    if (key === 'mixauto-blend') {
      const lead = s.crossfader <= 0.5 ? 0 : 1;
      return `${this.activeTheme}:${s.mixAuto.active ? 1 : 0}:${s.mixAuto.style}:${s.mixAuto.transitionBars}:${(s.mixAuto.progress * 200) | 0}:${lead}:${s.tenTrackSet.activeIndex}:${s.tenTrackSet.nextIndex}:${dA.title}:${dB.title}`;
    }
    if (key === 'set-journey') {
      const set = s.tenTrackSet;
      const trackSig = set.tracks.map((t) => `${t.id}${t.energy}${t.camelotKey}`).join('');
      const animTick = (performance.now() * 0.03) | 0;
      return `${this.activeTheme}:${set.activeIndex}:${set.nextIndex}:${set.isRunning ? 1 : 0}:${s.mixAuto.active ? 1 : 0}:${(s.mixAuto.progress * 120) | 0}:${trackSig}:${animTick}`;
    }
    if (key === 'phase-meter') {
      return `${(dA.beatPhase * 120) | 0}:${(dB.beatPhase * 120) | 0}:${dA.isPlaying ? 1 : 0}:${dB.isPlaying ? 1 : 0}`;
    }
    // Ring canvas only repaints when visual state changes — rotation runs at 120 FPS on GPU CSS transform!
    if (key === 'ctrl-jog-ring-a') {
      return `${this.activeTheme}:${this.edjSkin}:${dA.jogVelocityDegSec < -18 ? 1 : 0}:${dA.isPlaying ? 1 : 0}:${dA.isBraking ? 1 : 0}:${dA.loopRollBeats > 0 ? 1 : 0}:${s.mixAuto.active ? 1 : 0}`;
    }
    if (key === 'ctrl-jog-ring-b') {
      return `${this.activeTheme}:${this.edjSkin}:${dB.jogVelocityDegSec < -18 ? 1 : 0}:${dB.isPlaying ? 1 : 0}:${dB.isBraking ? 1 : 0}:${dB.loopRollBeats > 0 ? 1 : 0}:${s.mixAuto.active ? 1 : 0}`;
    }
    const hasAudioActivity =
      dA.isPlaying ||
      dB.isPlaying ||
      s.builder.playing ||
      s.synth.activeNotes.length > 0 ||
      s.vuMasterLeft > 0.004 ||
      s.vuMasterRight > 0.004 ||
      s.master.bassEnergy > 0.004;

    if (key === 'hero-spectrum') {
      let peakTail = 0;
      for (let i = 0; i < this.heroSpectrumPeak.length; i++) {
        if (this.heroSpectrumPeak[i] > peakTail) peakTail = this.heroSpectrumPeak[i];
      }
      if (!hasAudioActivity && peakTail < 0.015) {
        return `idle:${this.activeTheme}:${this.visualConfig.spectrumStyle}:${this.visualConfig.colors.deckAccentA ?? ''}:${this.visualConfig.colors.deckAccentB ?? ''}:${Math.round(this.visualConfig.glowIntensity * 10)}`;
      }
      return `${this.activeTheme}:${this.visualConfig.spectrumStyle}:${(performance.now() * 0.06) | 0}`;
    }
    if (key === 'ctrl-optical-meter') {
      let peakTail = 0;
      for (let i = 0; i < this.fftPeakHold.length; i++) {
        if (this.fftPeakHold[i] > peakTail) peakTail = this.fftPeakHold[i];
      }
      if (!hasAudioActivity && peakTail < 0.015) {
        return `idle:${this.activeTheme}:${this.opticalMeterMode}`;
      }
      return `${this.activeTheme}:${this.opticalMeterMode}:${(performance.now() * 0.06) | 0}`;
    }
    if (key === 'synth-scope') {
      if (s.synth.activeNotes.length === 0 && s.vuMasterLeft <= 0.004 && s.vuMasterRight <= 0.004) {
        return `idle:${this.activeTheme}`;
      }
      return `${this.activeTheme}:${(performance.now() * 0.06) | 0}`;
    }
    if (key === 'sampler-wave') {
      return `${this.activeTheme}:${s.sampler.sourceName}:${s.sampler.activeSliceIndex}:${s.sampler.playbackMode}`;
    }
    if (key === 'fx-xy') {
      return `${this.activeTheme}:${(s.xyPad.x * 120) | 0}:${(s.xyPad.y * 120) | 0}:${s.xyPad.active ? 1 : 0}`;
    }
    // FX canvases idle-sleep when no FX or audio is running
    if (!hasAudioActivity && !s.activeFx) {
      return `idle:${this.activeTheme}:${key}:${(s.riserIntensity * 2) | 0}`;
    }
    return `${this.activeTheme}:${s.activeFx ?? 'none'}:${(performance.now() * 0.06) | 0}`;
  }

  private paintAllVisibleCanvases(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const resyncAll = this.canvasMetricsDirty;
    this.canvasMetricsDirty = false;

    // Precompute deck signatures once per frame without Array.join allocations
    const hcA =
      ((dA.hotCues[0] ?? -1) * 10) |
      0 ^ (((dA.hotCues[1] ?? -1) * 70) | 0) ^ (((dA.hotCues[2] ?? -1) * 130) | 0) ^ (((dA.hotCues[3] ?? -1) * 290) | 0);
    const hcB =
      ((dB.hotCues[0] ?? -1) * 10) |
      0 ^ (((dB.hotCues[1] ?? -1) * 70) | 0) ^ (((dB.hotCues[2] ?? -1) * 130) | 0) ^ (((dB.hotCues[3] ?? -1) * 290) | 0);
    const themeSig = `${this.activeTheme}:${this.edjSkin}`;
    const sigA = `${themeSig}:${(dA.currentTime * 180) | 0}:${dA.loopBeats}:${dA.loopRollBeats}:${dA.title}:${hcA}`;
    const sigB = `${themeSig}:${(dB.currentTime * 180) | 0}:${dB.loopBeats}:${dB.loopRollBeats}:${dB.title}:${hcB}`;
    const pal = THEMES[this.activeTheme].canvas;

    for (let i = 0; i < this.canvasList.length; i++) {
      const item = this.canvasList[i];
      if (resyncAll || item.w <= 10 || item.h <= 10) {
        this.syncCanvasMetrics(item);
      }
      if (item.w < 14 || item.h < 10) {
        continue;
      }
      const sig = this.computeCanvasSignature(item.key, sigA, sigB);
      if (item.lastSig === sig) {
        continue;
      }
      item.lastSig = sig;

      const { key, ctx, w, h, spectrumGrad } = item;
      ctx.clearRect(0, 0, w, h);

      if (key === 'ctrl-wave-a') {
        this.drawHorizontalSpectralWave(ctx, w, h, dA, spectrumGrad, undefined, 'A');
      } else if (key === 'ctrl-wave-b') {
        this.drawHorizontalSpectralWave(ctx, w, h, dB, spectrumGrad, undefined, 'B');
      } else if (key === 'wedj-overview-a') {
        this.drawWeDjOverviewWave(ctx, w, h, dA, 'A');
      } else if (key === 'wedj-overview-b') {
        this.drawWeDjOverviewWave(ctx, w, h, dB, 'B');
      } else if (key === 'edj-scroll-a') {
        this.drawEdjScrollingWave(ctx, w, h, dA, 'A');
      } else if (key === 'edj-scroll-b') {
        this.drawEdjScrollingWave(ctx, w, h, dB, 'B');
      } else if (key === 'mini-a') {
        this.drawHorizontalSpectralWave(ctx, w, h, dA, null, pal.deckA, 'A');
      } else if (key === 'mini-b') {
        this.drawHorizontalSpectralWave(ctx, w, h, dB, null, pal.deckB, 'B');
      } else if (key === 'flow-vertical') {
        this.drawVerticalFlowWaves(ctx, w, h, dA, dB);
      } else if (key === 'stems-master' || key === 'builder-spectrum') {
        const targetDeck = key === 'stems-master' ? s.decks[s.stemsDeck] : dA;
        this.drawHorizontalSpectralWave(ctx, w, h, targetDeck, spectrumGrad, undefined, s.stemsDeck);
      } else if (key.startsWith('stem-')) {
        const stemKey = key.replace('stem-', '') as StemKey;
        const deck = s.decks[s.stemsDeck];
        const stem = s.stems[s.stemsDeck][stemKey];
        this.drawStemWave(ctx, w, h, deck, stemKey, stem.color, stem.mute);
      } else if (key === 'fx-riser') {
        this.drawFxRiser(ctx, w, h, s.riserIntensity / 100, s.activeFx === 'riser');
      } else if (key === 'fx-echo') {
        this.drawFxEcho(ctx, w, h, s.activeFx === 'echo');
      } else if (key === 'fx-phaser') {
        this.drawFxPhaser(ctx, w, h, s.activeFx === 'phaser');
      } else if (key === 'fx-gate') {
        this.drawFxGate(ctx, w, h, s.activeFx === 'gate');
      } else if (key === 'fx-flanger') {
        this.drawFxFlanger(ctx, w, h, s.activeFx === 'flanger');
      } else if (key === 'fx-crush') {
        this.drawFxCrush(ctx, w, h, s.activeFx === 'crush');
      } else if (key === 'fx-xy') {
        this.drawFxXyCurve(ctx, w, h, s.xyPad.x, s.xyPad.y, s.xyPad.active);
      } else if (key === 'mixauto-blend') {
        this.drawMixAutoTimeline(ctx, w, h);
      } else if (key === 'set-journey') {
        this.drawTenTrackJourney(ctx, w, h);
      } else if (key === 'phase-meter') {
        this.drawPhaseMeter(ctx, w, h, dA, dB);
      } else if (key === 'synth-scope') {
        this.drawSynthOscilloscope(ctx, w, h);
      } else if (key === 'ctrl-optical-meter') {
        this.drawOpticalStudioMeter(ctx, w, h);
      } else if (key === 'hero-spectrum') {
        this.drawHeroSpectrum(ctx, w, h);
      } else if (key === 'ctrl-jog-ring-a') {
        this.drawCdjJogRing(ctx, w, h, dA, 'A');
      } else if (key === 'ctrl-jog-ring-b') {
        this.drawCdjJogRing(ctx, w, h, dB, 'B');
      } else if (key === 'sampler-wave') {
        this.drawSamplerWaveform(ctx, w, h);
      }
    }
  }

  private drawHorizontalSpectralWave(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    spectrumGrad: CanvasGradient | null,
    monoColor?: string,
    deckId: DeckId = 'A'
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const isLight = THEMES[this.activeTheme].isLight;
    const midY = h * 0.5;
    const bins = deck.waveformBins;
    const len = bins.length;
    const progress = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
    const span = 0.28;
    const accentCol = deckId === 'A' ? pal.deckA : pal.deckB;
    const accentDim = deckId === 'A' ? pal.deckADim : pal.deckBDim;

    // Active Beat-Loop Highlight Region around center playhead
    if (deck.loopBeats > 0 && deck.duration > 0) {
      const beatSec = 60 / Math.max(60, deck.bpm);
      const loopSpanNorm = (deck.loopBeats * beatSec) / deck.duration;
      const loopPxW = Math.min(w * 0.45, Math.max(18, (loopSpanNorm / span) * w));
      const loopX = w * 0.5;
      ctx.fillStyle = accentDim;
      ctx.fillRect(loopX, 1, loopPxW, h - 2);
      ctx.strokeStyle = accentCol;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.floor(loopX) + 0.5, 1.5, Math.floor(loopPxW), h - 3);
    }

    // Crisp Sub-Pixel Beat Grid Markers + Downbeat Ticks (Every 4th Beat)
    const gridCount = 16;
    const cellW = w / gridCount;
    const totalBeatsElapsed = progress * 16;
    const firstGridBeat = Math.floor(totalBeatsElapsed);
    const phasePx = (totalBeatsElapsed - firstGridBeat) * cellW;

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = 0; g <= gridCount; g++) {
      const gx = Math.floor(g * cellW - phasePx) + 0.5;
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
    }
    ctx.stroke();

    // Downbeat ticks at top & bottom of every 4th beat
    ctx.fillStyle = accentCol;
    for (let g = 0; g <= gridCount; g++) {
      if ((firstGridBeat + g) % 4 === 0) {
        const gx = Math.floor(g * cellW - phasePx);
        ctx.fillRect(gx - 1, 0, 2, 4);
        ctx.fillRect(gx - 1, h - 4, 2, 4);
      }
    }

    // Single-pass index pre-computation into reusable typed arrays (Zero GC)
    const bars = Math.min(208, Math.max(56, (w / 2.7) | 0));
    const stepW = w / bars;
    const barW = Math.max(1.25, stepW - 0.9);
    const scaleY = h * 0.44;
    const idxBuf = this.waveIdxScratch;
    const xBuf = this.waveXScratch;

    for (let i = 0; i < bars; i++) {
      const rel = i / bars - 0.5;
      const samplePos = (progress + rel * span + 10) % 1;
      idxBuf[i] = ((samplePos * len) | 0) % len;
      xBuf[i] = i * stepW;
    }

    // Layer 1: Full-Spectrum Rainbow Energy Peak Envelope (IMG_6863 / IMG_7318 Signal Spectrum)
    ctx.save();
    ctx.globalAlpha = monoColor ? 1 : 0.44;
    ctx.fillStyle = monoColor ?? spectrumGrad ?? accentDim;
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const amp = Math.max(1.2, (bins[idxBuf[i]]?.peak ?? 0.2) * scaleY);
      ctx.rect(xBuf[i], midY - amp, barW, amp * 2);
    }
    ctx.fill();
    ctx.restore();

    // Layer 2: Rainbow Tri-Band Core Body
    ctx.fillStyle = monoColor ? pal.neutralBar : (spectrumGrad ?? accentCol);
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const lowAmp = Math.max(0.9, (bins[idxBuf[i]]?.low ?? 0.16) * scaleY * 0.76);
      ctx.rect(xBuf[i], midY - lowAmp, barW, lowAmp * 2);
    }
    ctx.fill();

    // Layer 3: Specular Transient Filament
    ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.36)' : 'rgba(255, 255, 255, 0.78)';
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const hiAmp = Math.max(0.6, (bins[idxBuf[i]]?.high ?? 0.12) * scaleY * 0.32);
      ctx.rect(xBuf[i], midY - hiAmp, barW, hiAmp * 2);
    }
    ctx.fill();

    // Hot Cue Markers with Slot Flags
    if (deck.duration > 0 && h >= 26) {
      for (let slot = 0; slot < deck.hotCues.length; slot++) {
        const cueSec = deck.hotCues[slot];
        if (cueSec === null || cueSec === undefined) continue;
        const cueNorm = (cueSec % deck.duration) / deck.duration;
        let diff = cueNorm - progress;
        if (diff > 0.5) diff -= 1;
        if (diff < -0.5) diff += 1;
        const relX = 0.5 + diff / span;
        if (relX >= 0.01 && relX <= 0.99) {
          const cx = Math.floor(relX * w) + 0.5;
          ctx.strokeStyle = accentCol;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(cx, 0);
          ctx.lineTo(cx, h);
          ctx.stroke();

          ctx.fillStyle = accentCol;
          ctx.fillRect(cx - 5, 0, 10, 9);
          ctx.fillStyle = isLight ? '#ffffff' : '#0A0B0E';
          ctx.font = '800 8px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(String(slot + 1), cx, 1);
        }
      }
    }

    // Center Zero-Crossing Hairline
    ctx.fillStyle = pal.centerAxis;
    ctx.fillRect(0, Math.floor(midY), w, 1);

    // Bottom Track Overview Progress Ribbon
    if (!monoColor && h >= 30) {
      ctx.fillStyle = pal.gridLine;
      ctx.fillRect(0, h - 2, w, 2);
      ctx.fillStyle = accentCol;
      ctx.fillRect(0, h - 2, Math.max(2, progress * w), 2);
    }
    void spectrumGrad;
  }

  private drawVerticalFlowWaves(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deckA: DeckRuntimeState,
    deckB: DeckRuntimeState
  ): void {
    const centerX = Math.floor(w * 0.5) + 0.5;
    const centerY = Math.floor(h * 0.5) + 0.5;
    const leftX = w * 0.28;
    const rightX = w * 0.72;
    const maxAmp = w * 0.175;

    const barSpacing = h / 5;
    const baseBarA = Math.floor((deckA.currentTime * deckA.bpm) / 240) + 33;
    const fracOffset = (((deckA.currentTime * deckA.bpm) / 240) % 1) * barSpacing;

    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.065)';
    ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(190, 198, 214, 0.52)';

    for (let b = -2; b <= 3; b++) {
      const y = Math.floor(centerY + b * barSpacing - fracOffset) + 0.5;
      if (y < 6 || y > h - 6) continue;
      ctx.beginPath();
      ctx.moveTo(32, y);
      ctx.lineTo(w - 32, y);
      ctx.stroke();

      const label = String(Math.max(1, baseBarA + b));
      ctx.textAlign = 'left';
      ctx.fillText(label, 8, y);
      ctx.textAlign = 'right';
      ctx.fillText(label, w - 8, y);
    }

    // Center spine
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.beginPath();
    ctx.moveTo(centerX, 0);
    ctx.lineTo(centerX, h);
    ctx.stroke();

    const rows = Math.min(168, Math.max(72, (h / 2.8) | 0));
    const rowH = h / rows;
    const barH = Math.max(1.3, rowH - 0.95);

    const drawVWave = (
      deck: DeckRuntimeState,
      axisX: number,
      deckAccent: string
    ) => {
      const prog = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
      const bins = deck.waveformBins;
      const len = bins.length;

      // Batched Layer 1: Sub-Bass Envelope (Pioneer Crimson Red #ff2a54)
      ctx.fillStyle = 'rgba(255, 42, 84, 0.72)';
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const amp = Math.max(1.4, (bin?.peak ?? 0.2) * maxAmp);
        ctx.rect(axisX - amp, i * rowH, amp * 2, barH);
      }
      ctx.fill();

      // Batched Layer 2: Low-Mid Punch (Pioneer Solar Gold #facc15)
      ctx.fillStyle = 'rgba(250, 204, 21, 0.84)';
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const lowAmp = Math.max(1.0, (bin?.low ?? 0.2) * maxAmp * 0.76);
        ctx.rect(axisX - lowAmp, i * rowH, lowAmp * 2, barH);
      }
      ctx.fill();

      // Batched Layer 3: Vocal & Harmonic Mids (Electric Violet #a855f7)
      ctx.fillStyle = 'rgba(168, 85, 247, 0.88)';
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const midAmp = Math.max(0.8, (bin?.mid ?? 0.18) * maxAmp * 0.52);
        ctx.rect(axisX - midAmp, i * rowH, midAmp * 2, barH);
      }
      ctx.fill();

      // Batched Layer 4: High-Frequency Transients (Emerald Mint #10b981)
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const hiAmp = Math.max(0.5, (bin?.high ?? 0.14) * maxAmp * 0.28);
        ctx.rect(axisX - hiAmp, i * rowH, hiAmp * 2, barH);
      }
      ctx.fill();

      // Deck Axis Spine & Center Playhead Sync Dot
      ctx.fillStyle = deckAccent;
      ctx.beginPath();
      ctx.arc(axisX, centerY, 4.5, 0, Math.PI * 2);
      ctx.fill();
    };

    drawVWave(deckA, leftX, '#00e5ff');
    drawVWave(deckB, rightX, '#ff7700');

    // Playhead laser line
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(24, centerY);
    ctx.lineTo(w - 24, centerY);
    ctx.stroke();
  }

  private drawStemWave(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    stemKey: StemKey,
    color: string,
    muted: boolean
  ): void {
    const midY = h * 0.5;
    const bins = deck.waveformBins;
    const len = bins.length;
    const prog = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
    const bars = Math.min(150, Math.max(44, (w / 3.0) | 0));
    const stepW = w / bars;
    const barW = Math.max(1.3, stepW - 1.05);
    const scaleY = h * 0.44;

    ctx.fillStyle = muted ? 'rgba(120, 126, 138, 0.26)' : color;
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const pos = (prog + (i / bars - 0.5) * 0.35 + 10) % 1;
      const bin = bins[((pos * len) | 0) % len];
      let val = bin?.peak ?? 0.2;
      if (stemKey === 'bass') val = bin?.low ?? 0.2;
      else if (stemKey === 'drums') val = (bin?.low ?? 0.2) * 0.65 + (bin?.high ?? 0.2) * 0.35;
      else if (stemKey === 'vocals') val = bin?.mid ?? 0.2;
      else val = bin?.high ?? 0.2;

      const amp = Math.max(1.0, val * scaleY);
      ctx.rect(i * stepW, midY - amp, barW, amp * 2);
    }
    ctx.fill();

    if (!muted) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.beginPath();
      for (let i = 0; i < bars; i++) {
        const pos = (prog + (i / bars - 0.5) * 0.35 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const hi = Math.max(0.5, (bin?.high ?? 0.14) * scaleY * 0.28);
        ctx.rect(i * stepW, midY - hi, barW, hi * 2);
      }
      ctx.fill();
    }
  }

  private drawFxRiser(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    intensity: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const t = performance.now() * 0.004;
    const bars = 24;
    const bw = w / bars;
    ctx.fillStyle = active ? pal.deckA : pal.neutralBar;
    for (let i = 0; i < bars; i++) {
      const norm = i / (bars - 1);
      const bell = Math.sin(norm * Math.PI);
      const anim = active ? 0.78 + 0.22 * Math.sin(t * 2 + i * 0.45) : 0.9;
      const bh = Math.max(4, bell * h * 0.78 * (0.45 + 0.55 * intensity) * anim);
      ctx.fillRect(i * bw + 1, h - bh - 4, Math.max(2, bw - 2), bh);
    }
  }

  private drawFxEcho(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const t = (performance.now() * 0.0012) % 1;
    const cx = w * 0.36;
    const cy = h * 0.56;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 6; i++) {
      const r = 8 + i * 9 + (active ? t * 9 : 0);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.globalAlpha = Math.max(0.14, 0.8 - i * 0.11);
      ctx.strokeStyle = active ? pal.deckA : pal.textMuted;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = active ? pal.deckA : pal.neutralBar;
    for (let b = 0; b < 8; b++) {
      const bh = h * 0.58 * Math.pow(0.76, b);
      ctx.fillRect(w * 0.58 + b * 6, h - bh - 6, 4, bh);
    }
  }

  private drawFxPhaser(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const t = performance.now() * (active ? 0.005 : 0.0012);
    ctx.lineWidth = 1.8;
    for (let layer = 0; layer < 4; layer++) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 5) {
        const y =
          h * 0.55 +
          Math.sin(x * 0.05 + t + layer * 0.9) * (10 + layer * 4) +
          Math.cos(x * 0.025 - t * 0.7) * 5;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.globalAlpha = Math.max(0.2, 0.85 - layer * 0.16);
      ctx.strokeStyle = active ? pal.deckB : pal.textMuted;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawFxGate(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const t = Math.floor(performance.now() / 130);
    const cols = 8;
    const cw = (w - 16) / cols;
    for (let i = 0; i < cols; i++) {
      const open = i % 2 === 0 || (active && (i + t) % 3 === 0);
      const bh = open ? h * 0.66 : h * 0.24;
      ctx.fillStyle =
        active && open ? pal.deckA : open ? pal.neutralBar : pal.gridLine;
      ctx.fillRect(8 + i * cw + 2, h - bh - 6, Math.max(4, cw - 5), bh);
    }
  }

  private drawFxFlanger(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const phase = performance.now() * 0.004;
    ctx.strokeStyle = active ? pal.deckA : pal.textMuted;
    ctx.lineWidth = 1.6;
    for (let layer = 0; layer < 2; layer++) {
      ctx.beginPath();
      const offset = layer * 0.9;
      for (let x = 6; x < w - 6; x += 3) {
        const norm = (x - 6) / Math.max(1, w - 12);
        const y =
          h * 0.55 +
          Math.sin(norm * Math.PI * 3.5 + phase + offset) *
            (h * (active ? 0.28 : 0.16));
        if (x === 6) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  private drawFxCrush(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const phase = performance.now() * 0.005;
    const steps = 12;
    const stepW = (w - 16) / steps;
    ctx.strokeStyle = active ? pal.deckB : pal.textMuted;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < steps; i++) {
      const raw = Math.sin((i / steps) * Math.PI * 2 + (active ? phase : 0));
      const quant = Math.round(raw * 3) / 3;
      const x0 = 8 + i * stepW;
      const x1 = x0 + stepW;
      const y = h * 0.55 - quant * (h * 0.3);
      if (i === 0) ctx.moveTo(x0, y);
      else ctx.lineTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke();
  }

  private drawFxXyCurve(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    x: number,
    y: number,
    active: boolean
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    ctx.strokeStyle = pal.xyGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 4);
    ctx.lineTo(w * 0.5, h - 4);
    ctx.moveTo(4, h * 0.5);
    ctx.lineTo(w - 4, h * 0.5);
    ctx.stroke();

    const px = 8 + x * (w - 16);
    const py = 8 + (1 - y) * (h - 16);
    ctx.strokeStyle = active ? pal.xyDot : pal.xyTrail;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(6, h - 8);
    ctx.quadraticCurveTo(px * 0.55, Math.min(h - 6, py + 18), px, py);
    ctx.stroke();
  }

  private drawTenTrackJourney(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const s = this.engine.state;
    const set = s.tenTrackSet;
    const ma = s.mixAuto;
    const tracks = set.tracks;
    if (tracks.length === 0) return;

    const padX = Math.max(30, Math.min(48, w * 0.045));
    const topY = 24;
    const botY = h - 32;
    const spanX = Math.max(10, w - padX * 2);
    const spanY = Math.max(20, botY - topY);
    const nowSec = performance.now() * 0.001;
    const leadDeck = s.crossfader <= 0.5 ? s.decks.A : s.decks.B;
    const beatPulse = leadDeck.isPlaying
      ? Math.pow(Math.max(0, 1 - leadDeck.beatPhase * 1.8), 2)
      : 0.25 + 0.15 * Math.sin(nowSec * 2.2);

    // Subtle energy guide rails (E4 / E7 / E10)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (const eLevel of [4, 7, 10]) {
      const y = botY - ((eLevel - 2) / 8.5) * spanY;
      ctx.beginPath();
      ctx.moveTo(padX - 10, y);
      ctx.lineTo(w - padX + 10, y);
      ctx.stroke();
    }

    // Compute node coordinates
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks.length > 1 ? i / (tracks.length - 1) : 0.5;
      const x = padX + t * spanX;
      const eNorm = Math.max(0.08, Math.min(1, (tracks[i].energy - 2) / 8.5));
      const y = botY - eNorm * spanY;
      pts.push({ x, y });

      // Subtle vertical rail per slot
      ctx.strokeStyle =
        i === set.activeIndex
          ? 'rgba(198, 255, 0, 0.22)'
          : 'rgba(255, 255, 255, 0.04)';
      ctx.beginPath();
      ctx.moveTo(x, topY - 4);
      ctx.lineTo(x, botY + 4);
      ctx.stroke();
    }

    // Soft filled energy area beneath the 10-track curve
    const areaGrad = ctx.createLinearGradient(0, topY, 0, botY);
    areaGrad.addColorStop(0, 'rgba(198, 255, 0, 0.14)');
    areaGrad.addColorStop(0.65, 'rgba(56, 189, 248, 0.05)');
    areaGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.beginPath();
    ctx.moveTo(pts[0].x, botY);
    ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = (p0.x + p1.x) * 0.5;
      ctx.bezierCurveTo(cx, p0.y, cx, p1.y, p1.x, p1.y);
    }
    ctx.lineTo(pts[pts.length - 1].x, botY);
    ctx.closePath();
    ctx.fillStyle = areaGrad;
    ctx.fill();

    // Draw 9 color-coded Camelot Harmonic Bridges
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const cx = (p0.x + p1.x) * 0.5;
      const ins = set.transitionInsights[i];
      const isLiveBridge = i === set.activeIndex && set.nextIndex === i + 1;
      const isDoneBridge = set.isRunning && i < set.activeIndex;

      let bridgeCol = 'rgba(245, 158, 11, 0.55)';
      if (ins?.camelotTag === 'LOCK' || ins?.camelotTag === 'LIFT') {
        bridgeCol = isLiveBridge
          ? '#c6ff00'
          : isDoneBridge
            ? 'rgba(198, 255, 0, 0.45)'
            : 'rgba(198, 255, 0, 0.68)';
      } else if (ins?.camelotTag === 'MOOD' || ins?.camelotTag === 'BOOST') {
        bridgeCol = isLiveBridge
          ? '#38bdf8'
          : isDoneBridge
            ? 'rgba(56, 189, 248, 0.4)'
            : 'rgba(56, 189, 248, 0.65)';
      } else if (isLiveBridge) {
        bridgeCol = '#f59e0b';
      }

      ctx.strokeStyle = bridgeCol;
      ctx.lineWidth = isLiveBridge ? 3 : 1.75;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.bezierCurveTo(cx, p0.y, cx, p1.y, p1.x, p1.y);
      ctx.stroke();

      // Animated harmonic flow orb traveling along active bridge
      if (isLiveBridge) {
        const flowT = ma.active ? ma.progress : (nowSec * 0.42) % 1;
        const u = 1 - flowT;
        const orbX =
          u * u * u * p0.x +
          3 * u * u * flowT * cx +
          3 * u * flowT * flowT * cx +
          flowT * flowT * flowT * p1.x;
        const orbY =
          u * u * u * p0.y +
          3 * u * u * flowT * p0.y +
          3 * u * flowT * flowT * p1.y +
          flowT * flowT * flowT * p1.y;

        ctx.fillStyle = 'rgba(198, 255, 0, 0.25)';
        ctx.beginPath();
        ctx.arc(orbX, orbY, 9 + beatPulse * 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(orbX, orbY, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Compact harmonic score label on midpoint if room allows
      if (w >= 540 && ins) {
        const mx = (p0.x + p1.x) * 0.5;
        const my = (p0.y + p1.y) * 0.5 - 8;
        ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = isLiveBridge
          ? '#f8fafc'
          : 'rgba(226, 232, 240, 0.45)';
        ctx.fillText(`${ins.harmonicScore}%`, mx, my);
      }
    }

    // Draw 10 Track Nodes with Camelot Key, BPM & Live Halo
    for (let i = 0; i < tracks.length; i++) {
      const tr = tracks[i];
      const { x, y } = pts[i];
      const isCurrent = i === set.activeIndex;
      const isNext = i === set.nextIndex;
      const isDone = set.isRunning && i < set.activeIndex;

      if (isCurrent) {
        const haloR = 13 + beatPulse * 7;
        ctx.strokeStyle = `rgba(198, 255, 0, ${(0.22 + beatPulse * 0.35).toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, y, haloR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#c6ff00';
        ctx.beginPath();
        ctx.arc(x, y, 7.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#050608';
        ctx.beginPath();
        ctx.arc(x, y, 2.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (isNext) {
        ctx.strokeStyle = ma.active ? '#c6ff00' : '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 8.5 + (ma.active ? beatPulse * 3 : 0), 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.arc(x, y, 4.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = isDone ? 'rgba(198, 255, 0, 0.32)' : '#101218';
        ctx.strokeStyle = isDone
          ? 'rgba(198, 255, 0, 0.7)'
          : 'rgba(255, 255, 255, 0.42)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, y, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Top label: Camelot Key
      ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = isCurrent
        ? '#c6ff00'
        : isNext
          ? '#f8fafc'
          : 'rgba(226, 232, 240, 0.65)';
      ctx.fillText(tr.camelotKey, x, Math.max(12, y - 14));

      // Bottom axis: Track index + BPM
      ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = isCurrent
        ? '#c6ff00'
        : isNext
          ? '#38bdf8'
          : 'rgba(226, 232, 240, 0.5)';
      ctx.fillText(String(i + 1).padStart(2, '0'), x, botY + 14);
      if (w >= 460) {
        ctx.font = '500 8.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = 'rgba(226, 232, 240, 0.36)';
        ctx.fillText(`${tr.bpm.toFixed(0)}`, x, botY + 25);
      }
    }
  }

  private drawMixAutoTimeline(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const s = this.engine.state;
    const ma = s.mixAuto;
    const outDeckId: DeckId = ma.active ? ma.sourceDeck : s.crossfader <= 0.5 ? 'A' : 'B';
    const inDeckId: DeckId = ma.active ? ma.targetDeck : outDeckId === 'A' ? 'B' : 'A';
    const dOut = s.decks[outDeckId] ?? s.decks.A;
    const dIn = s.decks[inDeckId] ?? s.decks.B;

    const padL = 12;
    const padR = 12;
    const topBarH = 20;
    const botAxisH = 18;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(30, h - topBarH - botAxisH);
    const laneH = plotH * 0.48;
    const outMidY = topBarH + laneH * 0.52;
    const inMidY = topBarH + plotH - laneH * 0.52;
    const blendX1 = padL + plotW * 0.14;
    const blendX2 = padL + plotW * 0.86;
    const blendW = Math.max(10, blendX2 - blendX1);
    const totalBars = ma.transitionBars || 8;

    // Layer 1: Blend Zone & Phrase Beat Grid
    const zoneGrad = ctx.createLinearGradient(blendX1, 0, blendX2, 0);
    zoneGrad.addColorStop(0, 'rgba(248, 250, 252, 0.04)');
    zoneGrad.addColorStop(0.5, 'rgba(198, 255, 0, 0.07)');
    zoneGrad.addColorStop(1, 'rgba(198, 255, 0, 0.03)');
    ctx.fillStyle = zoneGrad;
    ctx.fillRect(blendX1, topBarH, blendW, plotH);

    ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    for (let b = 0; b <= totalBars; b++) {
      const gx = blendX1 + (b / totalBars) * blendW;
      const isMajor = b === 0 || b === totalBars || b === totalBars / 2;
      ctx.strokeStyle = isMajor
        ? 'rgba(255, 255, 255, 0.18)'
        : 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = isMajor ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(gx, topBarH);
      ctx.lineTo(gx, topBarH + plotH);
      ctx.stroke();

      if (b < totalBars && (totalBars <= 8 || b % 2 === 0)) {
        ctx.fillStyle = 'rgba(226, 232, 240, 0.42)';
        ctx.fillText(`B${b + 1}`, gx + blendW / totalBars / 2, h - 4);
      }
    }

    // Center divider between Outgoing & Incoming lanes
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, topBarH + plotH * 0.5);
    ctx.lineTo(w - padR, topBarH + plotH * 0.5);
    ctx.stroke();

    // Helper for style-accurate EQ/Volume curves at normalized blend position p (0..1)
    const evalStyleCurves = (p: number) => {
      const smooth = 0.5 - 0.5 * Math.cos(Math.PI * p);
      let outVol = 1 - smooth;
      let inVol = smooth;
      let outBass = 1 - smooth;
      let inBass = smooth;

      if (ma.style === 'BASS_SWAP') {
        outBass = p < 0.36 ? 1 : p < 0.5 ? 1 - (p - 0.36) / 0.14 : 0;
        inBass = p < 0.5 ? 0 : p < 0.64 ? (p - 0.5) / 0.14 : 1;
      } else if (ma.style === 'FILTER_SWEEP') {
        outBass = Math.max(0, 1 - p * 1.65);
        inBass = Math.max(0, Math.min(1, (p - 0.28) / 0.72));
      } else if (ma.style === 'STEM_DROP' || ma.style === 'STEM') {
        outBass = p >= 0.42 ? 0.05 : 0.94;
        inBass = p >= 0.42 ? 0.95 : 0.05;
      } else if (ma.style === 'ECHO_OUT') {
        outVol = Math.max(0.08, 1 - Math.pow(p, 0.72));
        inVol = Math.min(1, Math.pow(p, 0.72));
        outBass = Math.max(0, 1 - p * 1.8);
        inBass = Math.min(1, p * 1.35);
      } else if (ma.style === 'ENERGY') {
        outVol = p < 0.75 ? 0.95 - p * 0.3 : Math.max(0, (1 - p) * 2.4);
        inVol = p < 0.75 ? p * 0.5 : 1;
        outBass = p < 0.72 ? Math.max(0.08, 1 - p * 1.2) : 0;
        inBass = p < 0.72 ? p * 0.22 : 1;
      } else if (ma.style === 'CUT') {
        outVol = p > 0.5 ? 0 : 1;
        inVol = p > 0.5 ? 1 : 0;
        outBass = outVol;
        inBass = inVol;
      }
      return { outVol, inVol, outBass, inBass };
    };

    // Layer 2: Dual Spectral Waveforms shaped by active Equal-Power Volume Envelopes
    const cols = Math.min(180, Math.max(84, (plotW / 3.2) | 0));
    const colW = plotW / cols;
    const barW = Math.max(1.3, colW - 1.1);
    const outBins = dOut.waveformBins;
    const inBins = dIn.waveformBins;
    const maxAmp = laneH * 0.42;

    for (let i = 0; i < cols; i++) {
      const x = padL + i * colW;
      const p =
        x <= blendX1 ? 0 : x >= blendX2 ? 1 : (x - blendX1) / blendW;
      const { outVol, inVol } = evalStyleCurves(p);

      const bOut = outBins[(i * 2) % outBins.length];
      const bIn = inBins[(i * 2 + 17) % inBins.length];

      // Outgoing track lane (Top - Optical White)
      const ampOut = (bOut?.peak ?? 0.35) * maxAmp * (0.14 + 0.86 * outVol);
      ctx.fillStyle = `rgba(248, 250, 252, ${(0.14 + 0.74 * outVol).toFixed(2)})`;
      ctx.fillRect(x, outMidY - ampOut, barW, ampOut * 2);

      // Incoming track lane (Bottom - Acid Lime)
      const ampIn = (bIn?.peak ?? 0.35) * maxAmp * (0.14 + 0.86 * inVol);
      ctx.fillStyle = `rgba(198, 255, 0, ${(0.12 + 0.8 * inVol).toFixed(2)})`;
      ctx.fillRect(x, inMidY - ampIn, barW, ampIn * 2);
    }

    // Layer 3: Anti-Clash Sub-Bass Handover Curves (LOW Out vs LOW In)
    const curveSteps = 64;
    // Outgoing LOW curve (amber dashed)
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let k = 0; k <= curveSteps; k++) {
      const t = k / curveSteps;
      const x = blendX1 + t * blendW;
      const { outBass } = evalStyleCurves(t);
      const y = topBarH + laneH - 4 - outBass * (laneH - 10);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    // Incoming LOW curve (acid-lime solid)
    ctx.strokeStyle = '#c6ff00';
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    for (let k = 0; k <= curveSteps; k++) {
      const t = k / curveSteps;
      const x = blendX1 + t * blendW;
      const { inBass } = evalStyleCurves(t);
      const y = topBarH + plotH - 4 - inBass * (laneH - 10);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Phase stage headers across the top
    const stages = [
      { t: 0.1, lbl: 'CUE' },
      { t: 0.35, lbl: 'PHRASE' },
      { t: 0.56, lbl: ma.style === 'BASS_SWAP' ? 'BASS SWAP' : 'HANDOVER' },
      { t: 0.86, lbl: 'RELEASE' },
    ];
    ctx.font = '700 8.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    for (const st of stages) {
      ctx.fillStyle = 'rgba(226, 232, 240, 0.52)';
      ctx.fillText(st.lbl, blendX1 + st.t * blendW, 13);
    }

    // Cue In / Mix Out boundary pins
    const drawPin = (px: number, col: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(px, topBarH);
      ctx.lineTo(px, topBarH + plotH);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, topBarH, 3.8, 0, Math.PI * 2);
      ctx.fill();
    };
    drawPin(blendX1, '#f8fafc');
    drawPin(blendX2, '#c6ff00');

    // Layer 4: Live Playhead with crossover spark
    const curX = ma.active
      ? blendX1 + ma.progress * blendW
      : blendX1;
    ctx.strokeStyle = ma.active ? '#ffffff' : 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = ma.active ? 2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(curX, topBarH - 2);
    ctx.lineTo(curX, topBarH + plotH + 2);
    ctx.stroke();

    if (ma.active) {
      ctx.fillStyle = '#c6ff00';
      ctx.beginPath();
      ctx.arc(curX, topBarH + plotH * 0.5, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawPhaseMeter(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    dA: DeckRuntimeState,
    dB: DeckRuntimeState
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const cx = w * 0.5;
    let diff = dB.beatPhase - dA.beatPhase;
    if (diff > 0.5) diff -= 1;
    if (diff < -0.5) diff += 1;
    const locked = Math.abs(diff) < 0.06;

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    const ticks = 8;
    for (let i = 1; i < ticks; i++) {
      const x = Math.floor((w / ticks) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 2);
      ctx.lineTo(x, h - 2);
      ctx.stroke();
    }

    ctx.strokeStyle = locked ? pal.phaseGood : pal.centerAxis;
    ctx.lineWidth = locked ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, h);
    ctx.stroke();

    const beatPosA = cx + (dA.beatPhase - 0.5) * (w * 0.72);
    ctx.fillStyle = pal.deckA;
    ctx.fillRect(beatPosA - 8, 2, 16, Math.max(3, h * 0.36));

    const beatPosB = cx + (dB.beatPhase - 0.5) * (w * 0.72);
    ctx.fillStyle = pal.deckB;
    ctx.fillRect(beatPosB - 8, h - Math.max(3, h * 0.36) - 2, 16, Math.max(3, h * 0.36));

    const deltaX = cx + diff * (w * 0.8);
    ctx.fillStyle = locked ? pal.phaseGood : pal.phaseWarn;
    ctx.beginPath();
    ctx.moveTo(deltaX, 2);
    ctx.lineTo(deltaX + 5, h * 0.5);
    ctx.lineTo(deltaX, h - 2);
    ctx.lineTo(deltaX - 5, h * 0.5);
    ctx.closePath();
    ctx.fill();
  }

  private drawSynthOscilloscope(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const midY = h * 0.5;
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.moveTo(w * 0.25, 0);
    ctx.lineTo(w * 0.25, h);
    ctx.moveTo(w * 0.5, 0);
    ctx.lineTo(w * 0.5, h);
    ctx.moveTo(w * 0.75, 0);
    ctx.lineTo(w * 0.75, h);
    ctx.stroke();

    const samples = this.engine.getSynthOscilloscopeSamples();
    const n = samples.length;
    if (n < 2) return;

    let startIdx = 0;
    for (let i = 1; i < n >> 1; i++) {
      if (samples[i - 1] <= 0 && samples[i] > 0) {
        startIdx = i;
        break;
      }
    }
    const span = Math.min(256, n - startIdx);
    const hasSignal = this.engine.state.synth.activeNotes.length > 0;

    ctx.strokeStyle = hasSignal ? pal.scopeActive : pal.scopeIdle;
    ctx.lineWidth = hasSignal ? 2.2 : 1.5;
    ctx.beginPath();
    for (let i = 0; i < span; i++) {
      const x = (i / Math.max(1, span - 1)) * w;
      const y = midY - samples[startIdx + i] * (h * 0.42);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private drawSamplerWaveform(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const pal = THEMES[this.activeTheme].canvas;
    const sm = this.engine.state.sampler;
    const bins = sm.waveformPeaks;
    const midY = h * 0.5;

    if (sm.activeSliceIndex >= 0 && sm.activeSliceIndex < 8) {
      const s0 = sm.slicePoints[sm.activeSliceIndex] ?? sm.activeSliceIndex / 8;
      const s1 =
        sm.activeSliceIndex < 7
          ? (sm.slicePoints[sm.activeSliceIndex + 1] ?? (sm.activeSliceIndex + 1) / 8)
          : 1;
      ctx.fillStyle = pal.deckBDim;
      ctx.fillRect(s0 * w, 0, (s1 - s0) * w, h);
    }

    const bw = w / Math.max(1, bins.length);
    for (let i = 0; i < bins.length; i++) {
      const normX = i / Math.max(1, bins.length);
      const amp = Math.max(0.04, bins[i]) * (h * 0.42);
      const inActive =
        sm.activeSliceIndex >= 0 &&
        normX >= (sm.slicePoints[sm.activeSliceIndex] ?? 0) &&
        normX <= (sm.slicePoints[sm.activeSliceIndex + 1] ?? 1);
      ctx.fillStyle = inActive ? pal.deckB : pal.neutralBar;
      ctx.fillRect(i * bw, midY - amp, Math.max(1.2, bw - 1), amp * 2);
    }

    ctx.strokeStyle = pal.deckA;
    ctx.fillStyle = pal.deckA;
    ctx.lineWidth = 1;
    ctx.font = '700 9px "JetBrains Mono", monospace';
    for (let s = 0; s < sm.slicePoints.length; s++) {
      const x = Math.floor(sm.slicePoints[s] * w) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.fillText(`S${s + 1}`, x + 3, 10);
    }
  }

  /**
   * 120 FPS Offscreen-Cached Overview Spectral Waveform (Zero-GC Hot Path).
   * Static frequency bars bake ONCE into an offscreen canvas per track/resize/theme;
   * every animation frame performs a single GPU drawImage() + live milky playhead + active loop-clamp bracket.
   * Palette: Neon Sky-Cyan, Luminous Turquoise, Warm Milky Cream & Fresh Light Lime.
   */
  private drawWeDjOverviewWave(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    deckId: DeckId
  ): void {
    if (w < 16 || h < 8) return;
    const skin = this.edjSkin;
    const isLight = skin === 'warm-milk' || THEMES[this.activeTheme].isLight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    const cacheEntry = this.overviewWaveCache[deckId];
    const hc0 = deck.hotCues[0];
    const bakeSig = `${skin}:${this.activeTheme}:${pw}x${ph}:${deck.title}:${deck.duration.toFixed(1)}:${hc0 ?? -1}`;

    if (cacheEntry.sig !== bakeSig) {
      cacheEntry.sig = bakeSig;
      const off = cacheEntry.canvas;
      if (off.width !== pw || off.height !== ph) {
        off.width = pw;
        off.height = ph;
      }
      const octx = off.getContext('2d');
      if (octx) {
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.clearRect(0, 0, w, h);

        const bins = deck.waveformBins;
        const len = Math.max(1, bins.length);
        const barCount = Math.min(220, Math.max(64, Math.floor(w / 1.75)));
        const stepW = w / barCount;
        const barW = Math.max(1.15, stepW - 0.35);
        const midY = h * 0.5;
        const maxHalf = h * 0.44;

        for (let i = 0; i < barCount; i++) {
          const norm = i / barCount;
          const b = bins[Math.min(len - 1, Math.floor(norm * len))];
          const peak = Math.max(0.08, Math.min(1, b?.peak ?? 0.35));
          const low = Math.max(0.04, Math.min(1, b?.low ?? 0.28));
          const hi = Math.max(0.04, Math.min(1, b?.high ?? 0.2));
          const x = i * stepW;
          const halfH = Math.max(1.2, peak * maxHalf);

          let col: string;
          if (skin === 'gold-vinyl') {
            col =
              deckId === 'A'
                ? low > 0.54
                  ? '#f2c14e'
                  : hi > 0.52
                    ? '#fff2c2'
                    : '#c8922d'
                : hi > 0.52
                  ? '#fff8e1'
                  : peak > 0.52
                    ? '#fce28b'
                    : '#d6a94e';
          } else if (skin === 'chrome-v4') {
            col =
              deckId === 'A'
                ? low > 0.54
                  ? '#ff8a2b'
                  : hi > 0.52
                    ? '#ffd9b3'
                    : '#d66f1e'
                : hi > 0.52
                  ? '#ffffff'
                  : peak > 0.52
                    ? '#d9e3f0'
                    : '#8e9eb2';
          } else if (skin === 'diamond-mint') {
            col =
              deckId === 'A'
                ? low > 0.54
                  ? '#40f2b5'
                  : hi > 0.5
                    ? '#e2fff4'
                    : '#1ea382'
                : hi > 0.5
                  ? '#e6faff'
                  : peak > 0.52
                    ? '#2ce8f5'
                    : '#5fd6b6';
          } else if (isLight) {
            col =
              deckId === 'A'
                ? low > 0.54
                  ? '#0099b8'
                  : peak > 0.52
                    ? '#00b49d'
                    : '#49a8be'
                : peak > 0.55
                  ? '#2e9e42'
                  : low > 0.5
                    ? '#00a896'
                    : '#62bf68';
          } else {
            col =
              deckId === 'A'
                ? hi > 0.56
                  ? '#f7f2e8'
                  : low > 0.56
                    ? '#2ce8f5'
                    : peak > 0.5
                      ? '#40f2d0'
                      : '#7ee6ff'
                : hi > 0.56
                  ? '#f7f2e8'
                  : peak > 0.55
                    ? '#a8ff5e'
                    : low > 0.52
                      ? '#40f2d0'
                      : '#d2ff9e';
          }

          octx.fillStyle = col;
          octx.fillRect(x, midY - halfH, barW, halfH * 2);
        }

        // Hairline center spine
        octx.fillStyle = isLight ? 'rgba(18, 24, 32, 0.14)' : 'rgba(244, 239, 230, 0.16)';
        octx.fillRect(0, midY - 0.5, w, 1);

        // Hot Cue diamond marker
        const hcX =
          hc0 !== null && hc0 !== undefined && deck.duration > 0
            ? Math.max(8, Math.min(w - 8, (hc0 / deck.duration) * w))
            : deckId === 'A'
              ? w * 0.14
              : w * 0.86;
        octx.fillStyle =
          skin === 'gold-vinyl'
            ? '#fce28b'
            : deckId === 'A'
              ? '#2ce8f5'
              : '#a8ff5e';
        octx.fillRect(hcX - 1, 0, 2, h);
      }
    }

    // 1. Single GPU blit of the pre-baked track overview
    ctx.drawImage(cacheEntry.canvas, 0, 0, w, h);

    // 2. Active Loop Clamp ("зажим") live luminous zone bracket
    const progress = deck.duration > 0 ? Math.max(0, Math.min(1, deck.currentTime / deck.duration)) : 0;
    const px = Math.floor(progress * w) + 0.5;
    if (deck.loopRollBeats > 0 && deck.duration > 0) {
      const beatSec = 60 / Math.max(60, deck.bpm);
      const clampW = Math.max(10, Math.min(w * 0.24, ((deck.loopRollBeats * beatSec) / deck.duration) * w * 3.5));
      ctx.fillStyle =
        skin === 'gold-vinyl'
          ? 'rgba(242, 193, 78, 0.34)'
          : deckId === 'A'
            ? 'rgba(44, 232, 245, 0.32)'
            : 'rgba(168, 255, 94, 0.32)';
      ctx.fillRect(px, 0, clampW, h);
    }

    // 3. Crisp Live Playhead
    ctx.fillStyle = isLight ? '#121820' : '#f7f2e8';
    ctx.fillRect(px - 0.75, 0, 1.5, h);
  }

  /**
   * 120 FPS Zero-Allocation Scrolling Beat-Grid Waveform (edjing Top Strip).
   * Deck A flows rightward into the center playhead (x = w - 2);
   * Deck B flows leftward into the center playhead (x = 2), mirroring live beat alignment.
   */
  private drawEdjScrollingWave(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    deckId: DeckId
  ): void {
    if (w < 20 || h < 10) return;
    const skin = this.edjSkin;
    const isLight = skin === 'warm-milk' || THEMES[this.activeTheme].isLight;
    const bins = deck.waveformBins;
    const binLen = Math.max(1, bins.length);
    const dur = Math.max(1, deck.duration);
    const bpm = Math.max(60, deck.bpm);
    const beatSec = 60 / bpm;
    // Show ~5.5 seconds of high-detail scrolling waveform converging on the center playhead
    const windowSec = 5.5;
    const pxPerSec = w / windowSec;
    const midY = h * 0.52;
    const maxAmp = h * 0.44;
    const isA = deckId === 'A';

    // Subtle track bed + center hairline
    ctx.fillStyle = isLight ? 'rgba(20, 28, 36, 0.04)' : 'rgba(255, 255, 255, 0.025)';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = isLight ? 'rgba(20, 28, 36, 0.14)' : 'rgba(244, 239, 230, 0.14)';
    ctx.fillRect(0, midY, w, 1);

    // Determine skin-reactive palette (upper transient + lower warm milk/emerald body)
    let upperCol: string;
    let peakCol: string;
    let lowerCol: string;
    let beatCol: string;
    let downbeatCol: string;
    if (skin === 'gold-vinyl') {
      upperCol = isA ? '#f2c14e' : '#fce28b';
      peakCol = '#fff6d6';
      lowerCol = isA ? 'rgba(242, 193, 78, 0.36)' : 'rgba(252, 226, 139, 0.32)';
      beatCol = 'rgba(252, 226, 139, 0.24)';
      downbeatCol = 'rgba(255, 244, 200, 0.72)';
    } else if (skin === 'chrome-v4') {
      upperCol = isA ? '#ff8a2b' : '#e8eef6';
      peakCol = '#ffffff';
      lowerCol = isA ? 'rgba(255, 138, 43, 0.36)' : 'rgba(232, 238, 246, 0.28)';
      beatCol = 'rgba(255, 255, 255, 0.18)';
      downbeatCol = 'rgba(255, 255, 255, 0.65)';
    } else if (skin === 'diamond-mint') {
      upperCol = isA ? '#40f2b5' : '#2ce8f5';
      peakCol = '#e8fff7';
      lowerCol = isA ? 'rgba(64, 242, 181, 0.34)' : 'rgba(44, 232, 245, 0.34)';
      beatCol = 'rgba(64, 242, 181, 0.22)';
      downbeatCol = 'rgba(232, 255, 247, 0.7)';
    } else if (isLight) {
      upperCol = isA ? '#009fb8' : '#2ea648';
      peakCol = isA ? '#00c4b4' : '#58c94e';
      lowerCol = isA ? 'rgba(0, 159, 184, 0.28)' : 'rgba(46, 166, 72, 0.26)';
      beatCol = 'rgba(18, 28, 38, 0.16)';
      downbeatCol = 'rgba(18, 28, 38, 0.55)';
    } else {
      // Cyber Milk (Default): Neon Sky-Cyan + Turquoise + Warm Milky Cream + Fresh Light Lime
      upperCol = isA ? '#2ce8f5' : '#a8ff5e';
      peakCol = '#f4efe6';
      lowerCol = isA ? 'rgba(64, 242, 208, 0.36)' : 'rgba(168, 255, 94, 0.32)';
      beatCol = 'rgba(244, 239, 230, 0.18)';
      downbeatCol = 'rgba(244, 239, 230, 0.65)';
    }

    // 1. Single-Pass Zero-Allocation Scrolling Waveform (compute bin lookup ONCE per column, then 3 GPU batch fills)
    const stepPx = 2;
    const cols = Math.min(512, Math.ceil(w / stepPx));
    if (this.scrollTopH.length < cols) {
      this.scrollTopH = new Float32Array(cols);
      this.scrollBotH = new Float32Array(cols);
      this.scrollPeakFlag = new Uint8Array(cols);
    }
    const barW = 1.65;
    const invDur = (binLen - 1) / dur;
    const topBuf = this.scrollTopH;
    const botBuf = this.scrollBotH;
    const peakBuf = this.scrollPeakFlag;
    const curTime = deck.currentTime;
    const invPxPerSec = 1 / pxPerSec;

    for (let i = 0; i < cols; i++) {
      const x = i * stepPx;
      const tSec = curTime + (isA ? (x - w) * invPxPerSec : x * invPxPerSec);
      if (tSec < 0 || tSec > dur) {
        topBuf[i] = 0;
        botBuf[i] = 0;
        peakBuf[i] = 0;
        continue;
      }
      const idxFloat = tSec * invDur;
      const idx0 = idxFloat | 0;
      const idx1 = idx0 + 1 < binLen ? idx0 + 1 : binLen - 1;
      const frac = idxFloat - idx0;
      const oneMinus = 1 - frac;
      const b0 = bins[idx0];
      const b1 = bins[idx1];
      const peak = (b0?.peak ?? 0.3) * oneMinus + (b1?.peak ?? 0.3) * frac;
      const low = (b0?.low ?? 0.25) * oneMinus + (b1?.low ?? 0.25) * frac;
      const hi = (b0?.high ?? 0.2) * oneMinus + (b1?.high ?? 0.2) * frac;
      topBuf[i] = Math.max(1.5, peak * maxAmp);
      botBuf[i] = Math.max(1.2, (peak * 0.62 + low * 0.38) * maxAmp * 0.78);
      peakBuf[i] = hi > 0.56 ? 1 : 0;
    }

    // Pass A: Lower bass reflection
    ctx.beginPath();
    for (let i = 0; i < cols; i++) {
      const bh = botBuf[i];
      if (bh > 0) ctx.rect(i * stepPx, midY + 1, barW, bh);
    }
    ctx.fillStyle = lowerCol;
    ctx.fill();

    // Pass B: Upper main waveform body
    ctx.beginPath();
    for (let i = 0; i < cols; i++) {
      const th = topBuf[i];
      if (th > 0 && peakBuf[i] === 0) ctx.rect(i * stepPx, midY - th, barW, th);
    }
    ctx.fillStyle = upperCol;
    ctx.fill();

    // Pass C: High-transient bright peaks
    ctx.beginPath();
    for (let i = 0; i < cols; i++) {
      const th = topBuf[i];
      if (th > 0 && peakBuf[i] === 1) ctx.rect(i * stepPx, midY - th, barW, th);
    }
    ctx.fillStyle = peakCol;
    ctx.fill();

    // 2. Beat Grid & Bar Downbeat Vertical Ticks
    const startSec = isA ? deck.currentTime - windowSec : deck.currentTime;
    const endSec = isA ? deck.currentTime : deck.currentTime + windowSec;
    const firstBeat = Math.max(0, Math.floor(startSec / beatSec));
    const lastBeat = Math.ceil(endSec / beatSec);
    for (let b = firstBeat; b <= lastBeat; b++) {
      const bt = b * beatSec;
      const x = isA
        ? w + (bt - deck.currentTime) * pxPerSec
        : (bt - deck.currentTime) * pxPerSec;
      if (x < 0 || x > w) continue;
      const isBar = b % 4 === 0;
      ctx.fillStyle = isBar ? downbeatCol : beatCol;
      ctx.fillRect(Math.round(x), isBar ? 0 : h * 0.16, isBar ? 1.5 : 1, isBar ? h : h * 0.68);
    }

    // 3. Active Loop Clamp ("зажим") Highlight Gate
    const activeLoopBeats = deck.loopRollBeats > 0 ? deck.loopRollBeats : deck.loopBeats;
    if (activeLoopBeats > 0) {
      const loopW = Math.max(14, Math.min(w * 0.72, activeLoopBeats * beatSec * pxPerSec));
      const lx = isA ? w - loopW : 0;
      ctx.fillStyle =
        skin === 'gold-vinyl'
          ? 'rgba(242, 193, 78, 0.24)'
          : isA
            ? 'rgba(44, 232, 245, 0.22)'
            : 'rgba(168, 255, 94, 0.22)';
      ctx.fillRect(lx, 0, loopW, h);
      ctx.fillStyle = upperCol;
      ctx.fillRect(lx, 0, loopW, 2);
      ctx.fillRect(lx, h - 2, loopW, 2);
    }

    // 4. Center Convergence Playhead Edge Glow
    const phX = isA ? w - 2 : 0;
    ctx.fillStyle = skin === 'gold-vinyl' ? '#fce28b' : '#ff4d6d';
    ctx.fillRect(phX, 0, 2, h);
  }

  /**
   * 120 FPS Zero-Allocation Double-Concentric Neon Platter Ring + Rotating Notch Arrow.
   * Adapts dynamically to all 4 edjing × ARTSS Hardware Skins + Gold Mix + Loop Clamp.
   */
  private drawCdjJogRing(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    deckId: DeckId
  ): void {
    if (w < 24 || h < 24) return;
    const skin = this.edjSkin;
    const isLight = skin === 'warm-milk' || THEMES[this.activeTheme].isLight;
    let baseAccent: string;
    let secondaryAccent: string;
    if (skin === 'gold-vinyl') {
      baseAccent = deckId === 'A' ? '#f2c14e' : '#fce28b';
      secondaryAccent = '#fff2c2';
    } else if (skin === 'chrome-v4') {
      baseAccent = deckId === 'A' ? '#ff8a2b' : '#e8eef6';
      secondaryAccent = deckId === 'A' ? '#ffb870' : '#ffffff';
    } else if (skin === 'diamond-mint') {
      baseAccent = deckId === 'A' ? '#40f2b5' : '#2ce8f5';
      secondaryAccent = '#8effd9';
    } else if (isLight) {
      baseAccent = deckId === 'A' ? '#009fb8' : '#2ea648';
      secondaryAccent = deckId === 'A' ? '#00c4b4' : '#009fb8';
    } else {
      baseAccent = deckId === 'A' ? '#2ce8f5' : '#a8ff5e';
      secondaryAccent = deckId === 'A' ? '#40f2d0' : '#2ce8f5';
    }
    const isBackspin = deck.jogVelocityDegSec < -18;
    const isClamped = deck.loopRollBeats > 0;
    const isGoldMix = this.engine.state.mixAuto.active;
    const ringCol = deck.isBraking
      ? '#f59e0b'
      : isBackspin
        ? '#f7d774'
        : isGoldMix
          ? '#f2c14e'
          : baseAccent;

    const cx = w * 0.5;
    const cy = h * 0.5;
    const outerR = Math.max(10, Math.min(cx, cy) - 4.5);
    const innerR = Math.max(6, outerR - Math.max(6.5, outerR * 0.056));
    // Fixed top reference angle (-90deg); smooth 120 FPS rotation runs on GPU CSS transform!
    const pointerRad = -Math.PI * 0.5;

    // 1. Lightweight ambient glow ring
    ctx.save();
    ctx.strokeStyle = ringCol;
    ctx.globalAlpha = isClamped ? 0.42 : deck.isPlaying ? 0.22 : 0.14;
    ctx.lineWidth = isClamped ? 8 : deck.isPlaying ? 6.5 : 5;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.stroke();

    // 2. Outer Crisp Double-Concentric Ring with Open Notch Gap
    const outerGapHalf = 0.085;
    ctx.globalAlpha = 0.98;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, pointerRad + outerGapHalf, pointerRad + Math.PI * 2 - outerGapHalf);
    ctx.stroke();

    // 3. Inner Thin Concentric Accent Hairline Ring
    const innerGapHalf = 0.105;
    ctx.strokeStyle = isClamped ? '#f7f2e8' : isGoldMix ? '#ffe082' : secondaryAccent;
    ctx.globalAlpha = isClamped ? 0.96 : 0.86;
    ctx.lineWidth = isClamped ? 2.1 : 1.55;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, pointerRad + innerGapHalf, pointerRad + Math.PI * 2 - innerGapHalf);
    ctx.stroke();

    // 4. Inward-Pointing Solid Triangle Pointer Inside the Notch
    const tipR = innerR - 4.5;
    const baseR = outerR + 1.2;
    const spread = 0.052;
    ctx.fillStyle = isLight ? ringCol : '#f7f2e8';
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(pointerRad) * tipR, cy + Math.sin(pointerRad) * tipR);
    ctx.lineTo(cx + Math.cos(pointerRad - spread) * baseR, cy + Math.sin(pointerRad - spread) * baseR);
    ctx.lineTo(cx + Math.cos(pointerRad + spread) * baseR, cy + Math.sin(pointerRad + spread) * baseR);
    ctx.closePath();
    ctx.fill();

    // 5. Active Loop Clamp ("зажим") or Brake Dashed Ring
    if (isClamped || deck.isBraking) {
      ctx.strokeStyle = isClamped ? '#f7d774' : '#f59e0b';
      ctx.globalAlpha = isClamped ? 0.85 : 0.62;
      ctx.lineWidth = isClamped ? 2 : 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, (outerR + innerR) * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Recessed Smoked-Glass Studio Optical Meter Window (Center Mixer).
   * Modes:
   * - SPECTRUM: 32-band real FFT bars + smooth peak-hold caps + live LUFS
   * - GONIOMETER: Real Stereo Lissajous Vectorscope (L/R phase field) + correlation bar
   * - LOUDNESS: True-Peak dBFS, Short-Term LUFS, Phase Correlation & 3-band Bass/Mid/Air meters
   */
  private drawOpticalStudioMeter(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    if (w < 16 || h < 16) return;
    const s = this.engine.state;
    const m = s.master;
    const pal = THEMES[this.activeTheme].canvas;
    const isLight = THEMES[this.activeTheme].isLight;

    // Engraved studio glass gridlines
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Math.floor(h * 0.5) + 0.5);
    ctx.lineTo(w, Math.floor(h * 0.5) + 0.5);
    ctx.moveTo(Math.floor(w * 0.5) + 0.5, 0);
    ctx.lineTo(Math.floor(w * 0.5) + 0.5, h);
    ctx.stroke();

    if (this.opticalMeterMode === 'SPECTRUM') {
      const bars = 32;
      const spec = s.spectrum;
      const padX = 6;
      const padTop = 14;
      const padBot = 6;
      const usableW = Math.max(10, w - padX * 2);
      const usableH = Math.max(10, h - padTop - padBot);
      const gap = 2;
      const barW = Math.max(1.5, (usableW - gap * (bars - 1)) / bars);

      const grad = ctx.createLinearGradient(0, h - padBot, 0, padTop);
      grad.addColorStop(0, pal.deckA);
      grad.addColorStop(0.62, pal.deckB);
      grad.addColorStop(1, pal.playhead);

      for (let i = 0; i < bars; i++) {
        const b0 = spec[i * 2] ?? 0;
        const b1 = spec[i * 2 + 1] ?? b0;
        const val = Math.min(1, ((b0 + b1) * 0.5) / 255);
        // Smooth peak hold decay
        const prevHold = this.fftPeakHold[i];
        const nextHold = val > prevHold ? val : Math.max(val, prevHold - 0.014);
        this.fftPeakHold[i] = nextHold;

        const x = padX + i * (barW + gap);
        const bh = Math.max(2, val * usableH);
        const y = h - padBot - bh;

        ctx.fillStyle = val > 0.03 ? grad : pal.neutralBar;
        ctx.fillRect(x, y, barW, bh);

        if (nextHold > 0.04) {
          const hy = h - padBot - nextHold * usableH;
          ctx.fillStyle = pal.playhead;
          ctx.globalAlpha = 0.85;
          ctx.fillRect(x, Math.max(padTop, hy - 1.5), barW, 1.5);
          ctx.globalAlpha = 1;
        }
      }

      // Live LUFS corner readout
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      const lufsStr = m.lufsShort <= -59.5 ? '-∞ LUFS' : `${m.lufsShort.toFixed(1)} LUFS`;
      ctx.fillText(lufsStr, 7, 11);
      return;
    }

    if (this.opticalMeterMode === 'GONIOMETER') {
      const cx = w * 0.5;
      const cy = h * 0.45;
      const r = Math.max(2, Math.min(w * 0.38, h * 0.38));

      // Engraved optical vectorscope reticle (L / R / M axes)
      ctx.strokeStyle = pal.gridBar;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.moveTo(cx - r * 0.72, cy - r * 0.72);
      ctx.lineTo(cx + r * 0.72, cy + r * 0.72);
      ctx.moveTo(cx + r * 0.72, cy - r * 0.72);
      ctx.lineTo(cx - r * 0.72, cy + r * 0.72);
      ctx.stroke();

      ctx.font = '600 8px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'center';
      ctx.fillText('L', cx - r - 6, cy - r * 0.55);
      ctx.fillText('R', cx + r + 6, cy - r * 0.55);

      // Real-time stereo Lissajous trace
      const bufL = s.stereoScopeL;
      const bufR = s.stereoScopeR;
      const hasAudio = s.vuMasterLeft > 0.008 || s.vuMasterRight > 0.008;

      if (hasAudio) {
        ctx.strokeStyle = pal.deckB;
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = isLight ? 0.88 : 0.92;
        ctx.beginPath();
        for (let i = 0; i < bufL.length; i++) {
          const l = bufL[i];
          const rVal = bufR[i];
          // Rotate 45 deg so mono is vertical M axis, stereo width expands horizontally
          const x = cx + (rVal - l) * 0.707 * r * 1.45;
          const y = cy - (l + rVal) * 0.707 * r * 1.45;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else {
        // Subtle idle center phosphor dot
        ctx.fillStyle = pal.scopeIdle;
        ctx.beginPath();
        ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Bottom Stereo Phase Correlation Bar (-1 .. 0 .. +1)
      const barY = h - 7;
      const barX = 12;
      const barW = Math.max(20, w - 24);
      ctx.fillStyle = pal.gridLine;
      ctx.fillRect(barX, barY, barW, 3);
      const corrNorm = (m.phaseCorrelation + 1) * 0.5;
      const dotX = barX + corrNorm * barW;
      ctx.fillStyle = m.phaseCorrelation >= 0 ? pal.phaseGood : pal.deckA;
      ctx.fillRect(barX + barW * 0.5, barY, dotX - (barX + barW * 0.5), 3);
      ctx.fillStyle = pal.playhead;
      ctx.fillRect(dotX - 1.5, barY - 1, 3, 5);
      return;
    }

    // LOUDNESS MODE: Studio True-Peak, LUFS, Phase & 3-Band Energy
    const padX = 8;
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.textPrimary;
    const lufsText = m.lufsShort <= -59.5 ? '-∞' : m.lufsShort.toFixed(1);
    const pkText = m.peakDb <= -59.5 ? '-∞' : m.peakDb.toFixed(1);
    ctx.fillText(`LUFS ${lufsText}`, padX, 15);
    ctx.fillStyle = pal.textMuted;
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillText(`PK ${pkText}  φ ${m.phaseCorrelation >= 0 ? '+' : ''}${m.phaseCorrelation.toFixed(2)}`, padX, 27);

    const bands: { label: string; val: number; col: string }[] = [
      { label: 'SUB', val: m.bassEnergy, col: pal.deckA },
      { label: 'MID', val: m.midEnergy, col: pal.deckB },
      { label: 'AIR', val: m.highEnergy, col: pal.phaseGood },
    ];
    const startY = 36;
    const rowH = Math.max(9, (h - startY - 6) / 3);
    const barLeft = 34;
    const barMaxW = Math.max(16, w - barLeft - 8);
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i];
      const y = startY + i * rowH;
      ctx.fillStyle = pal.textMuted;
      ctx.font = '600 8px "JetBrains Mono", monospace';
      ctx.fillText(b.label, padX, y + 6);
      ctx.fillStyle = pal.gridLine;
      ctx.fillRect(barLeft, y + 1, barMaxW, 5);
      ctx.fillStyle = b.col;
      ctx.fillRect(barLeft, y + 1, Math.max(2, b.val * barMaxW), 5);
    }
  }

  /**
   * Central Hero Audio-Spectrum Visual Block (Main Screen & Graphics Studio Preview).
   * Supports 4 zero-allocation Canvas modes: mirror | bars | wave | radial.
   */
  private drawHeroSpectrum(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const s = this.engine.state;
    const spec = s.spectrum;
    const pal = THEMES[this.activeTheme].canvas;
    const colA = this.visualConfig.colors.deckAccentA ?? pal.deckA;
    const colB = this.visualConfig.colors.deckAccentB ?? pal.deckB;
    const glow = this.visualConfig.glowIntensity;
    const mode = this.visualConfig.spectrumStyle;

    // Subtle baseline reticle
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(8, Math.floor(h * 0.5) + 0.5);
    ctx.lineTo(w - 8, Math.floor(h * 0.5) + 0.5);
    ctx.stroke();

    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, colA);
    grad.addColorStop(0.5, pal.playhead);
    grad.addColorStop(1, colB);

    const bands = 48;
    const binStep = Math.max(1, Math.floor((spec.length * 0.72) / bands));
    for (let i = 0; i < bands; i++) {
      const raw = (spec[i * binStep] ?? 0) / 255;
      const prev = this.heroSpectrumPeak[i];
      const smoothed = raw > prev ? raw : Math.max(raw, prev - 0.022);
      this.heroSpectrumPeak[i] = smoothed;
    }

    if (mode === 'bars') {
      const padX = 10;
      const padY = 6;
      const usableW = Math.max(20, w - padX * 2);
      const usableH = Math.max(8, h - padY * 2);
      const gap = 2;
      const barW = Math.max(2, (usableW - gap * (bands - 1)) / bands);

      ctx.fillStyle = grad;
      for (let i = 0; i < bands; i++) {
        const val = this.heroSpectrumPeak[i];
        const bh = Math.max(2, val * usableH);
        const x = padX + i * (barW + gap);
        const y = h - padY - bh;
        ctx.globalAlpha = val > 0.03 ? Math.min(1, 0.58 + glow * 0.35) : 0.2;
        ctx.fillRect(x, y, barW, bh);
      }
      ctx.globalAlpha = 1;
      return;
    }

    if (mode === 'mirror') {
      const padX = 10;
      const midY = h * 0.5;
      const halfH = Math.max(5, h * 0.44);
      const usableW = Math.max(20, w - padX * 2);
      const gap = 2;
      const barW = Math.max(2, (usableW - gap * (bands - 1)) / bands);

      ctx.fillStyle = grad;
      for (let i = 0; i < bands; i++) {
        // Mirror from center outwards so bass anchors center
        const distFromCenter = Math.abs(i - (bands - 1) * 0.5) / ((bands - 1) * 0.5);
        const srcIdx = Math.min(bands - 1, Math.floor(distFromCenter * (bands - 1)));
        const val = this.heroSpectrumPeak[srcIdx];
        const bh = Math.max(2, val * halfH);
        const x = padX + i * (barW + gap);
        ctx.globalAlpha = val > 0.03 ? Math.min(1, 0.62 + glow * 0.32) : 0.22;
        ctx.fillRect(x, midY - bh, barW, bh * 2);
      }
      ctx.globalAlpha = 1;
      return;
    }

    if (mode === 'wave') {
      const padX = 10;
      const midY = h * 0.5;
      const amp = Math.max(6, h * 0.42);
      const stepX = (w - padX * 2) / (bands - 1);

      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.max(1.8, 1.8 + glow * 0.8);
      ctx.beginPath();
      for (let i = 0; i < bands; i++) {
        const val = this.heroSpectrumPeak[i];
        const sign = i % 2 === 0 ? -1 : 1;
        const x = padX + i * stepX;
        const y = midY + sign * val * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Secondary mirrored harmonic ribbon
      ctx.globalAlpha = 0.38;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < bands; i++) {
        const val = this.heroSpectrumPeak[i];
        const sign = i % 2 === 0 ? 1 : -1;
        const x = padX + i * stepX;
        const y = midY + sign * val * amp * 0.65;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }

    // RADIAL ORBITAL HALO MODE
    const cx = w * 0.5;
    const cy = h * 0.5;
    const baseR = Math.max(8, Math.min(w, h) * 0.26);
    const maxSpike = Math.max(6, Math.min(w, h) * 0.22);

    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < bands; i++) {
      const angle = (i / bands) * Math.PI * 2 - Math.PI * 0.5;
      const val = this.heroSpectrumPeak[i];
      const r0 = baseR;
      const r1 = baseR + Math.max(2, val * maxSpike);
      ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
      ctx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
    }
    ctx.stroke();

    ctx.strokeStyle = pal.gridBar;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
    ctx.stroke();
  }
}

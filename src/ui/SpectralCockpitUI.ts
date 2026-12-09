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
import { CrateLoadToken, LocalCrateService } from '../services/localCrateService';
import { MIDI_LEARN_TARGETS, MidiService } from '../services/midiService';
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
  VisualStudioTab,
  getNextSpectrumStyle,
  getTextureLabel,
  renderCommandSidebarHTML,
  renderVisualStudioViewHTML,
} from './studioCatalogRenderer';

interface NavTabItem {
  id: CockpitView;
  label: string;
  shortLabel: string;
  iconHtml: string;
}

const VIEWS: NavTabItem[] = [
  {
    id: 'CONTROL',
    label: 'Decks',
    shortLabel: 'Decks',
    iconHtml: `<span class="sc-css-icon sc-css-icon--decks"><i></i><i></i></span>`,
  },
  {
    id: 'MIXAUTO',
    label: '10-Mix',
    shortLabel: '10-Mix',
    iconHtml: `<span class="sc-css-icon sc-css-icon--automix"><i></i><i></i><i></i></span>`,
  },
  {
    id: 'BUILDER',
    label: 'Groove',
    shortLabel: 'Groove',
    iconHtml: `<span class="sc-css-icon sc-css-icon--builder"><i></i><i></i><i></i><i></i><i class="is-on"></i><i></i><i class="is-on"></i><i></i><i class="is-on"></i></span>`,
  },
  {
    id: 'SYNTH',
    label: 'Synth',
    shortLabel: 'Synth',
    iconHtml: `<span class="sc-css-icon sc-css-icon--synth"><i></i><i></i><i></i><i></i></span>`,
  },
  {
    id: 'DRIVE',
    label: 'Crate',
    shortLabel: 'Crate',
    iconHtml: `<span class="sc-css-icon sc-css-icon--drive"><i></i></span>`,
  },
];

type StudioDrawerTab = 'PADS' | 'MIX' | 'FX' | 'STEMS' | 'AUTO' | 'PRO';
type DeckInlineTab = 'LOOP' | 'FX' | 'STEMS' | 'EQ' | 'CUES' | null;
type GrooveSubTab = 'LOOP' | 'STYLE' | 'BANK' | null;
type SynthSubTab = 'LOOP' | 'FILTER' | 'SOUND' | 'SCALE' | null;
type MobileControlMode = 'DUAL' | 'A' | 'B';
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

export class SpectralCockpitUI {
  private engine: SpectralCockpitEngine;
  private drive: GoogleDriveService;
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
  private toastEl!: HTMLDivElement;
  private toastTimer = 0;
  private targetSampleLane = 0;
  private targetSetSlot = 0;
  private showMidiModal = false;
  private lastSynthViewKey = '';
  private lastTenTrackKey = '';
  private heldKeyNotes = new Map<string, number>();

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
  private sidebarCollapsed = false;
  private mobileControlMode: MobileControlMode = 'DUAL';
  private deckPadMode: Record<DeckId, 'CUES' | 'LOOP' | 'STEMS' | 'FX'> = {
    A: 'STEMS',
    B: 'STEMS',
  };
  private deckInlineTab: Record<DeckId, DeckInlineTab> = {
    A: null,
    B: null,
  };
  private lastRenderedTenTrackActiveIdx = -1;
  private driveTargetDeck: DeckId = 'A';
  private crateSource: CrateSource = 'LOCAL';
  private draftMixName = '';
  private draftPresetName = 'Peak Warehouse Groove';
  private draftSessionName = 'Prime Club Session';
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
    document.documentElement.dataset.theme = this.activeTheme;
    this.mountShell();
    this.renderActiveView();
    this.startLoop();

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

      <aside class="sc-sidebar sc-sidebar--podium sc-topbar-wedj" aria-label="Studio navigation">
        <div class="sc-side-top">
          <button type="button" class="sc-brand-mark sc-brand-menu-btn" data-toggle-studio-menu="1" title="Open 12-Section Studio Menu & Carousels" aria-label="Open Studio Menu">
            <span class="sc-brand-bars" aria-hidden="true"><i></i><i></i><i></i></span>
            <span class="sc-topbar-wordmark">ARTSS</span>
          </button>
        </div>

        <nav class="sc-side-tabs" data-el="tabs" aria-label="Workspace views"></nav>

        <div class="sc-side-footer">
          <button type="button" class="sc-side-visual-btn" data-el="side-visual-btn" data-open-visual-studio="THEMES" title="Graphics Studio · Themes, Skins & Visuals" aria-label="Graphics Studio">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
              <circle cx="12" cy="12" r="8"/>
              <path d="M12 4a8 8 0 0 1 0 16V4z" fill="currentColor" fill-opacity="0.22"/>
            </svg>
          </button>
          <button type="button" class="sc-side-studio-btn" data-el="side-studio-btn" title="Open Studio Drawer (EQ · FX · Stems · AutoMix · REC · MIDI)" aria-label="Studio Drawer">
            <span class="sc-side-studio-ring" data-el="theme-dot" style="border-color:${currentTheme.swatchAccentA}"></span>
            <span class="sc-side-rec-ind" aria-hidden="true"></span>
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
    `;
    root.appendChild(this.container);

    const backdropHost = this.container.querySelector<HTMLElement>('[data-el="webgl-backdrop"]');
    if (backdropHost) {
      this.webglStage = new WebGLStudioStage(backdropHost, this.activeTheme, initialPage);
      window.addEventListener('resize', () => this.webglStage?.resize());
    }

    this.sideTabsHost = this.container.querySelector('[data-el="tabs"]')!;
    this.viewHost = this.container.querySelector('[data-el="stage"]')!;
    this.drawerHost = this.container.querySelector('[data-el="drawer-host"]')!;
    this.commandHost = this.container.querySelector('[data-el="command-host"]')!;
    this.toastEl = this.container.querySelector('[data-el="toast"]')!;
    this.modalHost = this.container.querySelector('[data-el="modal-host"]')!;
    this.sideStudioBtnEl = this.container.querySelector('[data-el="side-studio-btn"]');
    this.sideVisualBtnEl = this.container.querySelector('[data-el="side-visual-btn"]');
    this.themeDotEl = this.container.querySelector('[data-el="theme-dot"]');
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

    this.applyVisualStudioState(false);

    this.container.querySelector<HTMLElement>('[data-toggle-studio-menu="1"]')?.addEventListener('click', () => {
      this.toggleCommandSidebar();
    });

    this.sideVisualBtnEl?.addEventListener('click', () => {
      if (this.activeView === 'STUDIO') this.setView('CONTROL');
      else this.openVisualStudio(this.visualStudioTab);
    });

    this.sideStudioBtnEl?.addEventListener('click', () => {
      if (this.studioDrawerOpen) this.closeStudioDrawer();
      else this.openStudioDrawer(this.studioDrawerTab);
    });

    this.fileInputBackdrop.addEventListener('change', () => {
      const f = this.fileInputBackdrop.files?.[0];
      if (f) {
        void compressImageFileToDataUrl(f, 1600, 0.82).then((dataUrl) => {
          if (!dataUrl) return;
          this.visualConfig.customBackdropDataUrl = dataUrl;
          this.visualConfig.cinematicBackdropId = 'custom';
          this.applyVisualStudioState(true);
          this.showToast('Custom studio backdrop applied', 'cyan');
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
          this.showToast('Deck A cover artwork updated', 'cyan');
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
          this.showToast('Deck B cover artwork updated', 'orange');
          if (this.activeView === 'CONTROL' || this.activeView === 'STUDIO') {
            this.renderActiveView();
          }
          if (this.commandSidebarOpen) this.renderCommandSidebar();
        });
      }
      this.fileInputCoverB.value = '';
    });

    const loadTrackWithFeedback = async (deckId: DeckId, f: File) => {
      this.showToast(`Decoding "${f.name}" into Deck ${deckId}…`, deckId === 'A' ? 'cyan' : 'orange');
      await this.engine.loadCustomTrack(deckId, f);
      const d = this.engine.state.decks[deckId];
      if (f.name.toLowerCase().endsWith('.json')) {
        this.showToast(`Session / Pattern JSON loaded`, 'violet');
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
          `Deck ${deckId}: ${d.title} · ${d.bpm.toFixed(1)} BPM · ${d.key} (${d.fileFormat || 'AUDIO'}) · Saved Offline`,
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
    this.fileInputLaneSample.addEventListener('change', () => {
      const f = this.fileInputLaneSample.files?.[0];
      if (f) {
        const laneIdx = this.targetSampleLane;
        void this.engine.loadBuilderLaneSample(laneIdx, f).then(() => {
          const laneName = BUILDER_LANES[laneIdx]?.label ?? `Lane ${laneIdx + 1}`;
          this.showToast(`${laneName} sample loaded: ${f.name}`, 'violet');
          if (this.activeView === 'BUILDER') this.renderActiveView();
        });
      }
      this.fileInputLaneSample.value = '';
    });
    this.fileInputPresetJson.addEventListener('change', () => {
      const f = this.fileInputPresetJson.files?.[0];
      if (f) {
        void loadTrackWithFeedback('A', f);
      }
      this.fileInputPresetJson.value = '';
    });
    this.fileInputSampler.addEventListener('change', () => {
      const f = this.fileInputSampler.files?.[0];
      if (f) {
        void this.engine.loadCustomSamplerFile(f).then((ok) => {
          if (ok) {
            this.showToast(`Sliced "${f.name}" into 8 sampler pads`, 'green');
            if (this.activeView === 'SYNTH') this.renderActiveView();
          } else {
            this.showToast('Could not decode audio file for sampler', 'red');
          }
        });
      }
      this.fileInputSampler.value = '';
    });
    this.fileInputSetSlot.addEventListener('change', () => {
      const f = this.fileInputSetSlot.files?.[0];
      if (f) {
        const slot = this.targetSetSlot;
        this.showToast(`Загрузка трека в слот ${String(slot + 1).padStart(2, '0')}…`, 'cyan');
        void this.engine.replaceSetTrackWithFile(slot, f).then(() => {
          this.showToast(`Слот ${String(slot + 1).padStart(2, '0')} обновлён: ${f.name}`, 'green');
          if (this.activeView === 'MIXAUTO') this.renderActiveView();
        });
      }
      this.fileInputSetSlot.value = '';
    });

    // Global Drag-and-Drop onto Deck A (left half / Deck A panel) or Deck B (right half / Deck B panel)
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
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const targetEl = e.target as HTMLElement | null;
      const inB =
        targetEl?.closest('.sc-deck-panel--b') ||
        targetEl?.closest('[data-scrub-deck="B"]') ||
        e.clientX > window.innerWidth * 0.54;
      const deckId: DeckId = inB ? 'B' : 'A';
      void loadTrackWithFeedback(deckId, file);
    });

    // Global Pro DJ Hardware Keyboard Shortcuts
    const synthKeyOrder = [
      'KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB',
      'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma', 'KeyL', 'Period', 'Slash',
    ];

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

      // In SYNTH view, play chromatic/scale notes or 8 sampler slices via QWERTY
      if (this.activeView === 'SYNTH') {
        const sIdx = synthKeyOrder.indexOf(e.code);
        if (sIdx >= 0) {
          e.preventDefault();
          if (!e.repeat) {
            if (this.engine.state.synth.mode === 'SAMPLER') {
              void this.engine.triggerSamplerSlice(sIdx % 8, 0.92);
            } else {
              const notes = getKeyboardNotes(
                this.engine.state.synth.octave,
                this.engine.state.synth.scaleLock
              );
              const n = notes[sIdx];
              if (n) {
                this.heldKeyNotes.set(e.code, n.midi);
                void this.engine.synthNoteOn(n.midi, 0.88);
              }
            }
          }
          return;
        }
      }

      // In GROOVE Pad mode, map tactile drum pad hotkeys (R-U, F-J, V-M, Z-A)
      if (
        this.activeView === 'BUILDER' &&
        (this.engine.state.pads.viewMode === 'PADS' ||
          this.engine.state.pads.viewMode === 'SPLIT')
      ) {
        const keyChar = e.key.toUpperCase();
        const padMatch = DRUM_PADS.find((p) => p.keyHint === keyChar);
        if (padMatch) {
          e.preventDefault();
          if (!e.repeat) {
            this.engine.triggerDrumPad(padMatch.index, 0.9);
          }
          return;
        }
      }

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
            `Deck ${deck} Slip Mode ${this.engine.state.decks[deck].slipMode ? 'ON' : 'OFF'}`,
            deck === 'A' ? 'cyan' : 'orange'
          );
          break;
        case 'KeyS':
          e.preventDefault();
          this.engine.syncDeck('A');
          this.showToast(`Deck A synced to ${this.engine.state.decks.A.bpm.toFixed(1)} BPM`, 'cyan');
          break;
        case 'KeyD':
          e.preventDefault();
          this.engine.syncDeck('B');
          this.showToast(`Deck B synced to ${this.engine.state.decks.B.bpm.toFixed(1)} BPM`, 'orange');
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

    window.addEventListener('keyup', (e) => {
      const midi = this.heldKeyNotes.get(e.code);
      if (midi !== undefined) {
        this.heldKeyNotes.delete(e.code);
        this.engine.synthNoteOff(midi);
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

    if (!this.tabsMounted) {
      this.tabsMounted = true;
      this.sideTabsHost.innerHTML = `
        <div class="sc-side-tabs-track" style="--tab-idx:${activeIdx}">
          <span class="sc-tab-glide" aria-hidden="true"></span>
          ${VIEWS.map(
            (v) => `
              <button type="button" class="sc-tab ${v.id === this.activeView ? 'is-active' : ''} ${v.id === 'DRIVE' && driveOnline ? 'is-online' : ''}" data-view="${v.id}" title="${v.label}" aria-label="${v.label}">
                <span class="sc-tab-icon" aria-hidden="true">${v.iconHtml}</span>
                <span class="sc-tab-label">${v.label}</span>
                <span class="sc-tab-short">${v.shortLabel}</span>
              </button>
            `
          ).join('')}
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
          this.showToast('Deck A & B Beat Synced', 'green');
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
            this.engine.state.master.limiterEnabled ? 'Master Limiter ON' : 'Master Limiter Bypass',
            'cyan'
          );
        } else if (arg === 'drive') {
          const nextDrive = this.engine.state.master.driveAmount > 0.25 ? 0.1 : 0.48;
          this.engine.setMasterDrive(nextDrive);
          this.showToast(`Analog Drive · ${Math.round(nextDrive * 100)}%`, 'orange');
        } else if (arg === 'reset') {
          this.engine.resetMasterBus();
          this.showToast('Master EQ & Limiter reset', 'cyan');
        }
        this.renderCommandSidebar();
        return;
      case 'fx':
        this.engine.triggerFx(arg as ActiveFxName);
        this.showToast(`FX · ${arg.toUpperCase()}`, 'violet');
        this.renderCommandSidebar();
        return;
      case 'groove':
        this.closeCommandSidebar();
        if (arg === 'play') {
          this.engine.toggleBuilderPlay();
          this.showToast(this.engine.state.builder.playing ? 'Groove Playing' : 'Groove Stopped', 'green');
        } else {
          this.engine.setPadViewMode(arg as PadViewMode);
          this.setView('BUILDER');
        }
        return;
      case 'groove-style':
        this.engine.setBuilderStyle(Number(arg));
        this.closeCommandSidebar();
        this.setView('BUILDER');
        return;
      case 'synth-mode':
        this.engine.setSynthMode(arg as SynthMode);
        this.closeCommandSidebar();
        this.setView('SYNTH');
        return;
      case 'synth-preset':
        this.engine.applySynthPreset(Number(arg));
        this.closeCommandSidebar();
        this.setView('SYNTH');
        this.showToast(`Synth Patch · ${SYNTH_PRESETS[Number(arg)]?.name ?? 'Custom'}`, 'cyan');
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
          this.showToast(`Deck ${deck} Instrumental Toggle`, 'cyan');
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
        this.showToast(`Spectrum · ${arg.toUpperCase()}`, 'cyan');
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
        this.showToast('Cinematic backdrop updated', 'cyan');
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
            this.visualConfig.webglEnabled ? 'WebGL Stage Enabled' : 'Eco CSS/Canvas Mode Active',
            'cyan'
          );
          this.renderCommandSidebar();
        } else if (arg === 'reset') {
          this.visualConfig = cloneDefaultConfig();
          this.applyVisualStudioState(true);
          this.showToast('Graphics Studio restored to defaults', 'cyan');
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
            this.showToast(`Saved "${snapName}" to Offline Crate`, 'green');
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
          this.showToast(`Стиль сведения · ${arg.replace('_', ' ')}`, 'cyan');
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
            this.showToast('Автосводка 10 треков остановлена', 'cyan');
          } else {
            void this.engine.startTenTrackSet();
            this.showToast('Автосводка 10 треков запущена', 'green');
          }
          this.renderCommandSidebar();
        } else if (arg === 'next') {
          this.closeCommandSidebar();
          this.setView('MIXAUTO');
          void this.engine.triggerNextSetTransition();
          this.showToast('Запущен переход на следующий трек', 'cyan');
        } else if (arg === 'optimize') {
          if (this.engine.state.mixAuto.active) {
            this.showToast('Дождитесь завершения текущего перехода', 'orange');
          } else {
            this.engine.optimizeSetHarmonicOrder();
            this.showToast('10 треков выстроены по гармонии Камелот', 'green');
          }
          this.renderCommandSidebar();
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
          this.showToast(wasRec ? 'Master WAV saved to Crate' : 'Recording Master WAV…', wasRec ? 'green' : 'red');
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
          this.showToast('Exported Project JSON', 'cyan');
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
        this.showToast(`Resumed project "${found.name}"`, 'green');
        this.renderActiveView();
      } catch {
        this.showToast('Could not load saved session', 'red');
      }
      return;
    }
    if (found.kind === 'pattern') {
      await this.handleLoadLocalPatternItem(id);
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
    this.showToast(`Theme · ${def.name}`, 'cyan');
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

  public setView(view: CockpitView): void {
    // Route legacy secondary views cleanly to Decks + Studio Drawer (MIXAUTO is now a dedicated full-screen 10-Track Director!)
    if (view === 'MIX' || view === 'FX' || view === 'STEMS') {
      if (this.activeView !== 'CONTROL') {
        this.setView('CONTROL');
      }
      this.openStudioDrawer(view);
      return;
    }
    if (view === 'WAVE') {
      view = 'CONTROL';
    }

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

    // 2. Smoothly damp WebGL architectural lighting profile to match workspace
    this.webglStage?.setPage(pageId);

    // 3. Glide Whisper Sidebar hardware rail & mount workspace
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
      case 'MIXAUTO':
        this.renderTenTrackMixView();
        break;
      case 'BUILDER':
        this.renderBuilderView();
        break;
      case 'SYNTH':
        this.renderSynthView();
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

  private renderStudioDrawer(): void {
    if (!this.studioDrawerOpen) {
      this.drawerHost.innerHTML = '';
      return;
    }

    const tabs: { id: StudioDrawerTab; label: string }[] = [
      { id: 'PADS', label: 'Remix Pads' },
      { id: 'AUTO', label: 'Auto-Pilot' },
      { id: 'MIX', label: 'Mixer & EQ' },
      { id: 'STEMS', label: 'Stems' },
      { id: 'FX', label: 'FX Pad' },
      { id: 'PRO', label: 'Pro Deck' },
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
        this.showToast('Master WAV saved in Crate', 'green');
        this.closeStudioDrawer();
        this.setView('DRIVE');
      } else {
        this.showToast('Recording lossless master WAV', 'red');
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

    const pal = THEMES[this.activeTheme].canvas;
    const grad = item.ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, pal.deckA);
    grad.addColorStop(0.5, pal.scopeActive);
    grad.addColorStop(1, pal.deckB);
    item.spectrumGrad = grad;
  }

  // =========================================================================
  // VIEW 1: DECKS — Minimalist Pro Console + Live Audio Spectrum + Quick Project
  // =========================================================================
  private renderDeckInlineSheetHTML(deckId: DeckId): string {
    const tab = this.deckInlineTab[deckId];
    if (!tab) return '';
    const s = this.engine.state;
    const d = s.decks[deckId];
    const stemsState = s.stems[deckId];
    const lower = deckId.toLowerCase();

    let bodyHTML = '';
    let hintText = 'TAP OR HOLD';

    if (tab === 'LOOP') {
      hintText = 'TAP = LATCH LOOP · HOLD = SLIP ROLL';
      const beatsList = [0.25, 0.5, 1, 2, 4, 8];
      bodyHTML = `
        <div class="sc-wedj-pad-grid sc-wedj-pad-grid--3">
          ${beatsList
            .map((beats) => {
              const lbl = beats === 0.25 ? '¼' : beats === 0.5 ? '½' : `${beats}`;
              const isActive = d.loopBeats === beats;
              const isRoll = d.loopRollBeats === beats;
              return `
                <button type="button" class="sc-wedj-pad sc-wedj-pad--${lower} ${isActive ? 'is-active' : ''} ${isRoll ? 'is-roll' : ''}" data-tactile-press="1" data-deck-loop="${deckId}:${beats}" data-el="rpad-loop-${deckId}-${beats}" title="Tap for ${lbl}B Loop · Hold for Slip Roll">
                  <strong class="sc-wedj-pad-main">${lbl}B</strong>
                  <small class="sc-wedj-pad-sub">${isRoll ? 'ROLLING' : isActive ? 'LOOP ON' : 'TAP / HOLD'}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-wedj-sheet-actions">
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-action="loop-half-${deckId}">÷2 HALF</button>
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-action="loop-double-${deckId}">×2 DBL</button>
          <button type="button" class="sc-wedj-mini-act sc-wedj-mini-act--exit" data-tactile-press="1" data-action="loop-exit-${deckId}">EXIT LOOP</button>
        </div>
      `;
    } else if (tab === 'FX') {
      hintText = 'TAP = TOGGLE FX · HOLD = MOMENTARY BLAST';
      const fxDefs: Array<{ id: ActiveFxName; label: string }> = [
        { id: 'echo', label: 'ECHO' },
        { id: 'flanger', label: 'FLANGER' },
        { id: 'gate', label: 'GATE' },
        { id: 'crush', label: 'CRUSH' },
      ];
      const delta = d.filter - 0.5;
      const fltLeft = delta >= 0 ? 50 : 50 + delta * 100;
      const fltWidth = Math.abs(delta) * 100;
      const isLpfActive = d.filter < 0.35;
      const isHpfActive = d.filter > 0.65;
      bodyHTML = `
        <div class="sc-wedj-pad-grid sc-wedj-pad-grid--2">
          ${fxDefs
            .map(
              ({ id, label }) => `
              <button type="button" class="sc-wedj-pad sc-wedj-pad--${lower} ${s.activeFx === id ? 'is-active' : ''}" data-tactile-press="1" data-deck-fx="${id}" data-el="rpad-fx-${deckId}-${id}" title="Tap to toggle ${label} · Hold for momentary FX">
                <strong class="sc-wedj-pad-main">${label}</strong>
                <small class="sc-wedj-pad-sub">${s.activeFx === id ? 'ACTIVE' : 'TAP / HOLD'}</small>
              </button>
            `
            )
            .join('')}
        </div>
        <div class="sc-wedj-sheet-actions">
          <button type="button" class="sc-wedj-mini-act ${isLpfActive ? 'is-active' : ''}" data-tactile-press="1" data-deck-flt-hold="${deckId}:0.16" title="Hold for deep Low-Pass Filter drop">LPF HOLD</button>
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-deck-flt-reset="${deckId}" title="Reset filter to 0%">FLAT 0%</button>
          <button type="button" class="sc-wedj-mini-act ${isHpfActive ? 'is-active' : ''}" data-tactile-press="1" data-deck-flt-hold="${deckId}:0.84" title="Hold for High-Pass Filter riser">HPF HOLD</button>
        </div>
        <div class="sc-wedj-flt-row">
          <span class="sc-wedj-flt-lbl">LPF</span>
          <div class="sc-flt-bar sc-flt-bar--${lower} sc-wedj-flt-bar" data-deck-filter-bar="${deckId}" title="Slide Color Filter · Double-tap to reset">
            <span class="sc-flt-center" aria-hidden="true"></span>
            <span class="sc-flt-fill" data-el="flt-fill-${deckId}" style="left:${fltLeft.toFixed(1)}%;width:${fltWidth.toFixed(1)}%"></span>
          </div>
          <span class="sc-wedj-flt-lbl">HPF</span>
        </div>
      `;
    } else if (tab === 'STEMS') {
      hintText = 'TAP = MUTE STEM · HOLD = SOLO STEM';
      const stemDefs: Array<{ key: StemKey; label: string }> = [
        { key: 'vocals', label: 'VOCALS' },
        { key: 'drums', label: 'DRUMS' },
        { key: 'bass', label: 'BASS' },
        { key: 'music', label: 'SYNTH' },
      ];
      bodyHTML = `
        <div class="sc-wedj-pad-grid sc-wedj-pad-grid--2">
          ${stemDefs
            .map(({ key, label }) => {
              const st = stemsState[key];
              const muted = st.mute || st.gainDb <= -23.5;
              return `
                <button type="button" class="sc-wedj-pad sc-wedj-pad--stem sc-wedj-pad--${lower} ${muted ? 'is-muted' : 'is-on'} ${st.solo ? 'is-solo' : ''}" data-tactile-press="1" data-deck-stem="${deckId}:${key}" data-el="rpad-stem-${deckId}-${key}" title="Tap to Mute ${label} · Hold to Solo">
                  <strong class="sc-wedj-pad-main">${label}</strong>
                  <small class="sc-wedj-pad-sub">${st.solo ? 'SOLO HOLD' : muted ? 'MUTED' : 'ON · HOLD SOLO'}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-wedj-sheet-actions">
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-bass-swap="1">BASS SWAP A⇄B</button>
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-stems-reset="${deckId}">ALL STEMS ON</button>
        </div>
      `;
    } else if (tab === 'EQ') {
      hintText = 'TAP = KILL BAND · HOLD = MOMENTARY CUT';
      const isBassBoost = d.eqLow >= 4.5 && !d.killLow;
      const isVocalAir = d.eqMid >= 3.0 && d.eqHigh >= 3.0 && !d.killMid && !d.killHigh;
      const isFlat =
        !d.killLow &&
        !d.killMid &&
        !d.killHigh &&
        Math.abs(d.eqLow) < 0.5 &&
        Math.abs(d.eqMid) < 0.5 &&
        Math.abs(d.eqHigh) < 0.5;
      bodyHTML = `
        <div class="sc-wedj-pad-grid sc-wedj-pad-grid--3">
          <button type="button" class="sc-wedj-pad sc-wedj-pad--kill sc-wedj-pad--${lower} ${d.killLow ? 'is-killed' : ''}" data-tactile-press="1" data-eq-kill-hold="${deckId}:low" data-el="kill-low-${deckId}" title="Tap to toggle Bass Kill · Hold for momentary Bass Cut">
            <strong class="sc-wedj-pad-main">LOW KILL</strong>
            <small class="sc-wedj-pad-sub">${d.killLow ? 'CUT' : 'TAP / HOLD'}</small>
          </button>
          <button type="button" class="sc-wedj-pad sc-wedj-pad--kill sc-wedj-pad--${lower} ${d.killMid ? 'is-killed' : ''}" data-tactile-press="1" data-eq-kill-hold="${deckId}:mid" data-el="kill-mid-${deckId}" title="Tap to toggle Mid Kill · Hold for momentary Mid Cut">
            <strong class="sc-wedj-pad-main">MID KILL</strong>
            <small class="sc-wedj-pad-sub">${d.killMid ? 'CUT' : 'TAP / HOLD'}</small>
          </button>
          <button type="button" class="sc-wedj-pad sc-wedj-pad--kill sc-wedj-pad--${lower} ${d.killHigh ? 'is-killed' : ''}" data-tactile-press="1" data-eq-kill-hold="${deckId}:high" data-el="kill-high-${deckId}" title="Tap to toggle High Kill · Hold for momentary High Cut">
            <strong class="sc-wedj-pad-main">HI KILL</strong>
            <small class="sc-wedj-pad-sub">${d.killHigh ? 'CUT' : 'TAP / HOLD'}</small>
          </button>
        </div>
        <div class="sc-wedj-sheet-actions">
          <button type="button" class="sc-wedj-mini-act ${isBassBoost ? 'is-active' : ''}" data-tactile-press="1" data-eq-preset="${deckId}:bass">BASS +6dB</button>
          <button type="button" class="sc-wedj-mini-act ${isVocalAir ? 'is-active' : ''}" data-tactile-press="1" data-eq-preset="${deckId}:vocal">VOCAL AIR</button>
          <button type="button" class="sc-wedj-mini-act ${isFlat ? 'is-active' : ''}" data-tactile-press="1" data-eq-preset="${deckId}:flat">FLAT 0dB</button>
        </div>
      `;
    } else if (tab === 'CUES') {
      hintText = 'TAP = SET / JUMP CUE · HOLD = CLEAR';
      bodyHTML = `
        <div class="sc-wedj-pad-grid sc-wedj-pad-grid--2">
          ${[0, 1, 2, 3]
            .map((slot) => {
              const cueSec = d.hotCues[slot];
              const armed = cueSec !== null;
              return `
                <button type="button" class="sc-wedj-pad sc-wedj-pad--cue sc-wedj-pad--${lower} ${armed ? 'is-armed' : ''}" data-tactile-press="1" data-deck-cue="${deckId}:${slot}" data-el="rpad-cue-${deckId}-${slot}" title="Tap to set/jump Cue ${slot + 1} · Hold to clear">
                  <strong class="sc-wedj-pad-main">CUE ${slot + 1}</strong>
                  <small class="sc-wedj-pad-sub">${armed ? formatTime(cueSec!) : 'TAP SET'}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="sc-wedj-sheet-actions">
          <button type="button" class="sc-wedj-mini-act ${d.slipMode ? 'is-active' : ''}" data-tactile-press="1" data-action="slip-${deckId}" data-el="slip-${deckId}">SLIP MODE</button>
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-action="jump-back-${deckId}">−4 BEATS</button>
          <button type="button" class="sc-wedj-mini-act" data-tactile-press="1" data-action="jump-fwd-${deckId}">+4 BEATS</button>
        </div>
      `;
    }

    return `
      <div class="sc-wedj-sheet sc-wedj-sheet--${lower} is-open" role="region" aria-label="Deck ${deckId} ${tab} controls">
        <div class="sc-wedj-sheet-head">
          <div class="sc-wedj-sheet-head-left">
            <span class="sc-wedj-sheet-title">DECK ${deckId} · ${tab}</span>
            <span class="sc-wedj-sheet-hint">${hintText}</span>
          </div>
          <button type="button" class="sc-wedj-sheet-close" data-wedj-sheet-close="${deckId}" aria-label="Close ${tab} panel">×</button>
        </div>
        ${bodyHTML}
      </div>
    `;
  }

  private toggleDeckInlineTab(deckId: DeckId, tab: Exclude<DeckInlineTab, null>): void {
    this.deckInlineTab[deckId] = this.deckInlineTab[deckId] === tab ? null : tab;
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
    const pal = THEMES[this.activeTheme].canvas;
    const jogRingCirc = (2 * Math.PI * 33).toFixed(1);
    const isRec = s.recorder.isRecording;

    const renderWeDjDeck = (deckId: DeckId, d: DeckRuntimeState) => {
      const accent =
        deckId === 'A'
          ? (this.visualConfig.colors.deckAccentA ?? pal.deckA)
          : (this.visualConfig.colors.deckAccentB ?? pal.deckB);
      const customCover =
        deckId === 'A'
          ? this.visualConfig.customCoverADataUrl
          : this.visualConfig.customCoverBDataUrl;
      const lower = deckId.toLowerCase();
      const activeTab = this.deckInlineTab[deckId];
      const pitchPctStr = `${d.pitchOffsetPercent >= 0 ? '+' : ''}${d.pitchOffsetPercent.toFixed(1)}%`;
      const hasCue = d.hotCues.some((c) => c !== null);
      const hasEqMod =
        d.killHigh ||
        d.killMid ||
        d.killLow ||
        Math.abs(d.eqHigh) > 0.4 ||
        Math.abs(d.eqMid) > 0.4 ||
        Math.abs(d.eqLow) > 0.4;
      const hasFx = s.activeFx !== null || Math.abs(d.filter - 0.5) > 0.04;
      const hasLoop = d.loopBeats > 0 || d.loopRollBeats > 0;
      const stDeck = s.stems[deckId];
      const hasStemsMod =
        stDeck.vocals.mute ||
        stDeck.drums.mute ||
        stDeck.bass.mute ||
        stDeck.music.mute ||
        stDeck.vocals.solo ||
        stDeck.drums.solo ||
        stDeck.bass.solo ||
        stDeck.music.solo;

      const pitchRailHTML = `
        <div class="sc-wedj-pitch" aria-label="Deck ${deckId} tempo pitch">
          <span class="sc-wedj-pitch-val" data-el="pitch-val-${deckId}">${pitchPctStr}</span>
          <div class="sc-studio-pitch-track sc-wedj-pitch-track" data-pitch-deck="${deckId}" title="Drag tempo · Double-tap to reset 0%">
            <span class="sc-studio-pitch-detent" aria-hidden="true"></span>
            <span class="sc-studio-pitch-groove" aria-hidden="true"></span>
            <span class="sc-studio-pitch-cap" data-el="pitch-thumb-${deckId}"></span>
          </div>
        </div>
      `;

      const tabs: Array<{ id: Exclude<DeckInlineTab, null>; label: string; lit: boolean }> = [
        { id: 'LOOP', label: 'LOOP', lit: hasLoop },
        { id: 'FX', label: 'FX', lit: hasFx },
        { id: 'STEMS', label: 'STEMS', lit: hasStemsMod },
        { id: 'EQ', label: 'EQ', lit: hasEqMod },
        { id: 'CUES', label: 'CUES', lit: hasCue },
      ];

      return `
        <article class="sc-deck-panel sc-deck-panel--${lower} sc-wedj-deck">
          <header class="sc-wedj-deck-head">
            <div class="sc-wedj-title-group">
              <span class="sc-deck-dot sc-deck-dot--${lower}">${deckId}</span>
              <button type="button" class="sc-track-btn sc-wedj-track-btn" data-load-deck="${deckId}" title="Tap to load track into Deck ${deckId}">
                <span class="sc-track-title" data-el="title-${deckId}">${escapeHtml(d.title)}</span>
              </button>
            </div>
            <div class="sc-wedj-meta">
              <button type="button" class="sc-bpm-gesture-btn sc-bpm sc-bpm--${lower} ${d.isSync ? 'is-synced' : ''}" data-bpm-sync="${deckId}" title="Double-tap BPM to Sync Deck ${deckId}">
                <span data-el="bpm-${deckId}">${d.bpm.toFixed(1)}</span>
              </button>
              <span class="sc-time" data-el="rem-${deckId}">${formatTime(d.duration - d.currentTime, true)}</span>
            </div>
          </header>

          <div class="sc-wedj-platter-zone sc-wedj-platter-zone--${lower}">
            ${deckId === 'A' ? pitchRailHTML : ''}
            <div class="sc-wedj-jog-shell">
              <div class="sc-jog sc-jog--${lower} sc-jog--studio sc-jog--wedj" data-jog="${deckId}" data-el="jog-wrap-${deckId}" title="Drag to scratch · Hold Play for Vinyl Brake">
                <canvas class="sc-jog-led-canvas sc-wedj-ring-canvas" data-canvas="ctrl-jog-ring-${lower}" aria-hidden="true"></canvas>
                <div class="sc-jog-platter sc-jog-platter--studio sc-jog-platter--wedj" data-el="jog-platter-${deckId}">
                  <span class="sc-cdj-knurled-rim sc-vinyl-strobe-rim" aria-hidden="true"></span>
                  <span class="sc-studio-disc-rings sc-vinyl-micro-grooves" aria-hidden="true"></span>
                  <span class="sc-jog-marker sc-studio-disc-needle sc-wedj-needle"></span>
                </div>
                <div class="sc-jog-core sc-jog-core--studio sc-jog-core--wedj ${customCover ? 'has-cover' : ''}">
                  ${customCover ? `<span class="sc-jog-cover-art" style="background-image:url('${customCover}')" aria-hidden="true"></span>` : ''}
                  <svg xmlns="http://www.w3.org/2000/svg" width="82" height="82" viewBox="0 0 76 76" class="sc-jog-oled-svg" aria-hidden="true">
                    <circle cx="38" cy="38" r="33" fill="none" stroke="currentColor" stroke-opacity="0.16" stroke-width="1.6" />
                    <circle cx="38" cy="38" r="33" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round"
                      stroke-dasharray="${jogRingCirc}" stroke-dashoffset="${jogRingCirc}"
                      transform="rotate(-90 38 38)" data-el="jog-arc-${deckId}" />
                  </svg>
                  <span class="sc-jog-oled-bpm" data-el="jog-bpm-${deckId}">${d.bpm.toFixed(1)}</span>
                  <span class="sc-jog-oled-sub" data-el="jog-sub-${deckId}">${d.key}</span>
                </div>
              </div>
            </div>
            ${deckId === 'B' ? pitchRailHTML : ''}

            <div class="sc-wedj-sheet-host ${activeTab ? 'is-open' : ''}" data-deck-sheet-host="${deckId}">
              ${this.renderDeckInlineSheetHTML(deckId)}
            </div>
          </div>

          <div class="sc-wedj-tab-strip" role="tablist" aria-label="Deck ${deckId} quick tools">
            ${tabs
              .map(
                (t) => `
                <button type="button" class="sc-wedj-tab sc-wedj-tab--${lower} ${activeTab === t.id ? 'is-active' : ''}" data-wedj-tab="${deckId}:${t.id}" role="tab" aria-selected="${activeTab === t.id ? 'true' : 'false'}">
                  <span>${t.label}</span>
                  <i class="sc-wedj-tab-dot ${t.lit ? 'is-lit' : ''}" data-el="wedj-dot-${deckId}-${t.id.toLowerCase()}" aria-hidden="true"></i>
                </button>
              `
              )
              .join('')}
          </div>

          <footer class="sc-wedj-transport sc-wedj-transport--${lower}">
            <button type="button" class="sc-cdj-ring-btn sc-cdj-ring-btn--cue sc-wedj-btn-cue" data-tactile-press="1" data-action="cue-${deckId}" title="Cue">
              <span>CUE</span>
            </button>
            <button type="button" class="sc-cdj-ring-btn sc-cdj-ring-btn--play sc-cdj-ring-btn--${lower} sc-wedj-btn-play ${d.isPlaying ? 'is-playing' : ''}" data-tactile-press="1" data-action="play-${deckId}" data-el="play-${deckId}" data-brake-hold="${deckId}" title="Tap Play/Pause · Hold for Vinyl Brake">
              ${d.isPlaying ? 'PAUSE' : 'PLAY'}
            </button>
            <button type="button" class="sc-hw-keycap sc-hw-keycap--sync sc-wedj-btn-sync ${d.isSync ? 'is-synced' : ''}" data-tactile-press="1" data-action="sync-${deckId}" data-el="sync-${deckId}" title="Sync Deck ${deckId} BPM">
              <span>SYNC</span>
            </button>
          </footer>
        </article>
      `;
    };

    const autoBtnLabel = ma.active ? `${ma.barsRemaining}B` : 'AUTO';

    this.viewHost.innerHTML = `
      <div class="sc-control-layout sc-control-layout--wedj" data-mobile-mode="${this.mobileControlMode}">
        <section class="sc-dual-wave-header sc-wedj-waves">
          <div class="sc-wave-strip" data-scrub-deck="A">
            <span class="sc-wave-tag sc-wave-tag--a">A</span>
            <canvas class="sc-wave-canvas" data-canvas="ctrl-wave-a"></canvas>
          </div>
          <div class="sc-phase-strip" aria-hidden="true">
            <div class="sc-phase-group sc-phase-group--a">
              <span class="sc-phase-bar" data-el="phase-a-0"></span>
              <span class="sc-phase-bar" data-el="phase-a-1"></span>
              <span class="sc-phase-bar" data-el="phase-a-2"></span>
              <span class="sc-phase-bar" data-el="phase-a-3"></span>
            </div>
            <span class="sc-phase-lock" data-el="phase-lock-ind"></span>
            <div class="sc-phase-group sc-phase-group--b">
              <span class="sc-phase-bar" data-el="phase-b-0"></span>
              <span class="sc-phase-bar" data-el="phase-b-1"></span>
              <span class="sc-phase-bar" data-el="phase-b-2"></span>
              <span class="sc-phase-bar" data-el="phase-b-3"></span>
            </div>
          </div>
          <div class="sc-wave-strip" data-scrub-deck="B">
            <span class="sc-wave-tag sc-wave-tag--b">B</span>
            <canvas class="sc-wave-canvas" data-canvas="ctrl-wave-b"></canvas>
          </div>
          <div class="sc-wave-center-line" aria-hidden="true"></div>
        </section>

        <div class="sc-mobile-mode-bar sc-wedj-mobile-mode" role="tablist" aria-label="Deck layout mode">
          <button type="button" class="sc-mmode-btn ${this.mobileControlMode === 'DUAL' ? 'is-active' : ''}" data-mobile-ctrl="DUAL">Dual</button>
          <button type="button" class="sc-mmode-btn sc-mmode-btn--a ${this.mobileControlMode === 'A' ? 'is-active' : ''}" data-mobile-ctrl="A">Deck A</button>
          <button type="button" class="sc-mmode-btn sc-mmode-btn--b ${this.mobileControlMode === 'B' ? 'is-active' : ''}" data-mobile-ctrl="B">Deck B</button>
        </div>

        <section class="sc-wedj-grid">
          ${renderWeDjDeck('A', dA)}

          <div class="sc-wedj-spine" aria-label="Channel volumes and Auto-Mix">
            <div class="sc-wedj-faders">
              <div class="sc-ch-strip sc-wedj-ch">
                <div class="sc-fader-lane sc-fader-lane--hw sc-wedj-fader-lane" data-vol-deck="A">
                  ${renderLedLadderHTML('ctrl-A1', 12)}
                  <div class="sc-fader-cap sc-fader-cap--hw" data-el="vol-cap-A"></div>
                </div>
                <span class="sc-ch-lbl sc-ch-lbl--a">A</span>
              </div>
              <div class="sc-ch-strip sc-wedj-ch">
                <div class="sc-fader-lane sc-fader-lane--hw sc-wedj-fader-lane" data-vol-deck="B">
                  ${renderLedLadderHTML('ctrl-B1', 12)}
                  <div class="sc-fader-cap sc-fader-cap--hw" data-el="vol-cap-B"></div>
                </div>
                <span class="sc-ch-lbl sc-ch-lbl--b">B</span>
              </div>
            </div>

            <div class="sc-wedj-spine-actions">
              <button type="button" class="sc-wedj-auto-btn ${ma.active ? 'is-live' : ''}" data-action="toggle-mixauto" data-el="ctrl-auto-btn" title="Phrase-locked Auto-Pilot Blend">
                <span class="sc-autopilot-prog" data-el="ctrl-auto-prog"></span>
                <span class="sc-autopilot-lbl" data-el="ctrl-auto-lbl">${autoBtnLabel}</span>
              </button>
              <button type="button" class="sc-wedj-10m-btn" data-open-view="MIXAUTO" title="Open 10-Track Harmonic Auto-Mix Director">10M</button>
            </div>
          </div>

          ${renderWeDjDeck('B', dB)}
        </section>

        <footer class="sc-wedj-xf-dock">
          <span class="sc-xf-label sc-xf-label--a">A</span>
          <div class="sc-xf-track sc-xf-track--magvel sc-wedj-xf-track" data-crossfader="1" title="Drag crossfader · Double-tap center">
            <div class="sc-xf-slot"></div>
            <div class="sc-xf-thumb sc-xf-thumb--magvel" data-el="xf-thumb"></div>
          </div>
          <span class="sc-xf-label sc-xf-label--b">B</span>
          <button type="button" class="sc-wedj-rec-btn ${isRec ? 'is-recording' : ''}" data-wedj-rec="1" data-el="wedj-rec-btn" title="Record Master WAV to Offline Crate">
            <i class="sc-wedj-rec-dot" aria-hidden="true"></i>
            <span data-el="wedj-rec-lbl">${isRec ? formatTime(s.recorder.durationSec) : 'REC'}</span>
          </button>
        </footer>
      </div>
    `;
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
        { key: 'vocals', label: 'VOC' },
        { key: 'drums', label: 'DRM' },
        { key: 'bass', label: 'BAS' },
        { key: 'music', label: 'INS' },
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
            <strong class="sc-col-tag sc-col-tag--${lower}">Deck ${deckId} · ${escapeHtml(d.title)}</strong>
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
            <span class="sc-flt-lbl">COLOR FILTER ${deckId} · LPF ⟷ HPF</span>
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
      this.showToast('Graphics Studio restored to defaults', 'cyan');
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
        this.showToast('Backdrop updated', 'cyan');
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
      this.showToast('Panel & button colors reset', 'cyan');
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
        this.visualConfig.webglEnabled ? 'WebGL Stage Enabled' : 'Eco CSS/Canvas Mode Active',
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
            <span class="sc-col-tag sc-col-tag--a">Deck A</span>
            <span class="sc-col-tag sc-col-tag--b">Deck B</span>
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
              <strong>Master Bus</strong>
              <span>3-Band EQ · Limiter · Analog Drive</span>
            </div>
            <div class="sc-master-bus-toggles">
              <button type="button" class="sc-mono-btn ${m.eqBypass ? 'is-warn' : 'is-active'}" data-master-eq-bypass="1" data-el="master-eq-bypass">
                ${m.eqBypass ? 'EQ Off' : 'EQ On'}
              </button>
              <button type="button" class="sc-mono-btn ${m.limiterEnabled ? 'is-active' : ''}" data-master-limiter-toggle="1" data-el="master-lim-toggle">
                ${m.limiterEnabled ? 'Limiter' : 'Bypass'}
              </button>
              <button type="button" class="sc-mono-btn" data-master-reset="1">Reset</button>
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
          <span class="sc-xy-hint">Touch &amp; Drag Filter XY</span>
        </div>

        <div class="sc-fx-card sc-fx-card--intensity">
          <div class="sc-fx-int-head">
            <span class="sc-fx-title">Riser Intensity</span>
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
          <button type="button" class="sc-seg-btn ${deckId === 'A' ? 'is-active' : ''}" data-stems-deck="A">Deck A · ${escapeHtml(s.decks.A.title)}</button>
          <button type="button" class="sc-seg-btn ${deckId === 'B' ? 'is-active' : ''}" data-stems-deck="B">Deck B · ${escapeHtml(s.decks.B.title)}</button>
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
      { id: 'SMOOTH', label: 'Smooth' },
      { id: 'BASS_SWAP', label: 'Bass Swap' },
      { id: 'FILTER_SWEEP', label: 'Filter Sweep' },
      { id: 'ECHO_OUT', label: 'Echo Out' },
      { id: 'STEM_DROP', label: 'Stem Drop' },
      { id: 'CUT', label: 'Cut Slam' },
    ];
    const barOptions: Array<4 | 8 | 16> = [4, 8, 16];
    const remixPresets: Array<{ id: AutoRemixPreset; label: string }> = [
      { id: 'OFF', label: 'Off' },
      { id: 'BUILD_UP', label: 'Build Up' },
      { id: 'STUTTER_ROLL', label: 'Stutter' },
      { id: 'VOCAL_CHOP', label: 'Vocal Chop' },
      { id: 'BASS_DROP', label: 'Bass Drop' },
    ];

    return `
      <div class="sc-drawer-stack sc-autopilot-drawer">
        <div class="sc-ma-drawer-head">
          <div>
            <strong data-el="ma-title">${ma.active ? 'Auto-Pilot Active' : 'Auto-Pilot Director'}</strong>
            <span data-el="ma-sub">${escapeHtml(ma.statusText)}</span>
          </div>
          <div class="sc-ma-counter sc-ma-counter--sm">
            <strong data-el="ma-bars">${ma.barsRemaining}</strong>
            <span>BARS</span>
          </div>
        </div>

        <button type="button" class="sc-tset-drawer-launch ${s.tenTrackSet.isRunning ? 'is-live' : ''}" data-jump-view="MIXAUTO">
          <div class="sc-tset-drawer-launch-copy">
            <span>10-TRACK HARMONIC DIRECTOR · ${String(s.tenTrackSet.activeIndex + 1).padStart(2, '0')}/10</span>
            <strong>${s.tenTrackSet.isRunning ? 'В эфире · Открыть студию 10-Сет →' : 'Открыть большой сет автосводки →'}</strong>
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
                ${b} Bars
              </button>`
              )
              .join('')}
          </div>
          <button type="button" class="sc-ap-cont-btn ${ma.continuousMode ? 'is-armed' : ''}" data-toggle-continuous-auto="1" data-el="ma-cont-btn">
            ${ma.continuousMode ? 'Continuous Set · ON' : 'Continuous Set · OFF'}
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
          ${ma.active ? 'Manual Takeover' : 'Launch Auto-Pilot Blend'}
        </button>

        <section class="sc-autore-section" aria-label="4-Bar Phrase Auto-Remix Macros">
          <div class="sc-autore-head">
            <span class="sc-autore-k">4-Bar Live Auto-Remix</span>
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
            <strong class="sc-col-tag sc-col-tag--${lower}">Deck ${deckId} · ${escapeHtml(d.title)}</strong>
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
            <span class="sc-studio-k">Tempo</span>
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
            <span class="sc-studio-k">Beat Phase Alignment</span>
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
  // VIEW 1B: 10-TRACK HARMONIC AUTO-MIX DIRECTOR (DEEP MIXING & VISUALS)
  // =========================================================================
  private renderTenTrackMixView(): void {
    const s = this.engine.state;
    const set = s.tenTrackSet;
    const ma = s.mixAuto;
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
      { id: 'BASS_SWAP', label: 'Bass Swap', short: 'BASS' },
      { id: 'FILTER_SWEEP', label: 'Filter Sweep', short: 'FLT' },
      { id: 'STEM_DROP', label: 'Stem Drop', short: 'STEM' },
      { id: 'ECHO_OUT', label: 'Echo Out', short: 'ECHO' },
      { id: 'ENERGY', label: 'Energy Lift', short: 'LIFT' },
      { id: 'CUT', label: 'Cut Slam', short: 'CUT' },
    ];
    const barOptions: Array<4 | 8 | 16> = [4, 8, 16];

    const stageLabels: Record<typeof set.phaseStage, string> = {
      STANDBY: 'ОЖИДАНИЕ',
      PLAYING: 'В ЭФИРЕ',
      CUE_LOCK: 'ЗАХВАТ ФАЗЫ',
      PHRASE_BLEND: 'ВХОД ФРАЗЫ',
      BASS_SWAP: 'ОБМЕН БАСА',
      RELEASE: 'ВЫХОД НА ТРЕК',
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
            ? 'УХОДИТ'
            : 'В ЭФИРЕ'
          : isNext
            ? ma.active
              ? 'ВХОДИТ'
              : 'СЛЕДУЮЩИЙ'
            : isDone
              ? 'СВЕДЁН'
              : tr.role;

        const bridgeInsight = set.transitionInsights[idx];
        const bridgeHTML =
          idx < set.tracks.length - 1 && bridgeInsight
            ? `
              <button
                type="button"
                class="sc-tset-bridge ${isCurrent ? 'is-live' : ''} is-tag-${bridgeInsight.camelotTag.toLowerCase()}"
                data-set-bridge-style="${idx}"
                title="Нажмите, чтобы сменить стиль перехода ${String(idx + 1).padStart(2, '0')}→${String(idx + 2).padStart(2, '0')}: ${escapeHtml(bridgeInsight.camelotRelation)}"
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
                title="Переход в начало сета 10→01 (цикл)"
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
              aria-label="Трек ${idx + 1}: ${escapeHtml(tr.title)}"
            >
              <div class="sc-tset-track-top">
                <span class="sc-tset-num">${String(idx + 1).padStart(2, '0')}</span>
                <span class="sc-tset-state">${statusLabel}</span>
                <div class="sc-tset-slot-tools">
                  ${
                    idx > 0
                      ? `<button type="button" class="sc-tset-move-btn" data-set-swap-a="${idx}" data-set-swap-b="${idx - 1}" title="Сдвинуть левее" aria-label="Сдвинуть трек ${idx + 1} влево">‹</button>`
                      : ''
                  }
                  ${
                    idx < set.tracks.length - 1
                      ? `<button type="button" class="sc-tset-move-btn" data-set-swap-a="${idx}" data-set-swap-b="${idx + 1}" title="Сдвинуть правее" aria-label="Сдвинуть трек ${idx + 1} вправо">›</button>`
                      : ''
                  }
                  <button
                    type="button"
                    class="sc-tset-upload-btn ${tr.isCustomFile ? 'has-file' : ''}"
                    data-set-upload-slot="${idx}"
                    title="Загрузить свой аудиофайл в слот ${String(idx + 1).padStart(2, '0')}"
                    aria-label="Загрузить файл в слот ${idx + 1}"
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
      <section class="sc-tset-view" aria-label="10-Track Harmonic Auto-Mix Director">
        <header class="sc-tset-topbar">
          <div class="sc-tset-brand">
            <div class="sc-tset-title-row">
              <span class="sc-tset-kicker">10-TRACK AUTO-MIX</span>
              <span class="sc-tset-progress-badge ${set.isRunning ? 'is-live' : ''}" data-el="tset-progress">
                ТРЕК ${String(set.activeIndex + 1).padStart(2, '0')} / 10
              </span>
            </div>
            <p class="sc-tset-status" data-el="tset-status">${escapeHtml(ma.statusText)}</p>
          </div>

          <div class="sc-tset-actions">
            <div class="sc-tset-hold-group" role="group" aria-label="Длина соло-участка перед сведением">
              <span class="sc-tset-hold-lbl">СОЛО</span>
              ${barOptions
                .map(
                  (b) => `
                <button type="button" class="sc-tset-hold-btn ${set.autoHoldBars === b ? 'is-active' : ''}" data-set-hold="${b}">${b}B</button>`
                )
                .join('')}
            </div>
            <button type="button" class="sc-tset-btn" data-set-optimize="1" title="Авто-сортировка 10 треков по колесу Камелот и кривой энергии">
              Камелот Сорт
            </button>
            <button type="button" class="sc-tset-btn sc-tset-btn--next ${ma.active ? 'is-busy' : ''}" data-set-next="1" data-el="tset-next-btn">
              ${ma.active ? `Идёт · ${ma.barsRemaining}B` : 'Свести сейчас'}
            </button>
            <button type="button" class="sc-tset-btn sc-tset-btn--primary ${set.isRunning ? 'is-live' : ''}" data-set-start="1" data-el="tset-start-btn">
              ${set.isRunning ? 'Стоп 10-Сет' : 'Старт 10-Сет'}
            </button>
          </div>
        </header>

        <section class="sc-tset-journey-card" aria-label="Панорамная карта энергии и гармонии 10 треков">
          <div class="sc-tset-card-head">
            <div class="sc-tset-card-title">
              <strong>АРКА 10 ТРЕКОВ · ГАРМОНИЯ И ЭНЕРГИЯ</strong>
              <span>Клик по узлу 01–10 — быстрый переход · Цвет моста показывает родство по Камелот</span>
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
          <section class="sc-tset-micro-card" aria-label="4-слойный микроскоп текущего сведения">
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
              <div class="sc-tset-style-row" role="group" aria-label="Стиль сведения активной пары">
                ${styles
                  .map(
                    (st) => `
                  <button type="button" class="sc-tset-style-btn ${activeTrack.transitionStyle === st.id ? 'is-active' : ''}" data-set-active-style="${st.id}">
                    ${st.label}
                  </button>`
                  )
                  .join('')}
              </div>
              <div class="sc-tset-bars-row" role="group" aria-label="Длина фразы сведения">
                ${barOptions
                  .map(
                    (b) => `
                  <button type="button" class="sc-tset-bar-btn ${activeTrack.transitionBars === b ? 'is-active' : ''}" data-set-active-bars="${b}">
                    ${b} Тактов
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
          </section>

          <aside class="sc-tset-meaning-card" aria-label="Смысл сведения и спектральный баланс">
            <div class="sc-tset-meaning-top">
              <div>
                <span class="sc-tset-kicker">СМЫСЛ СВЕДЕНИЯ</span>
                <strong class="sc-tset-rel">${escapeHtml(ins.camelotRelation)}</strong>
              </div>
              <div class="sc-tset-score-box is-tag-${ins.camelotTag.toLowerCase()}">
                <strong>${ins.harmonicScore}%</strong>
                <span>${ins.camelotTag}</span>
              </div>
            </div>

            <div class="sc-tset-telemetry-strip" aria-label="Live mix quality telemetry">
              <div class="sc-tset-stat">
                <span>ФАЗА</span>
                <strong data-el="tset-phase">${phasePct}%</strong>
              </div>
              <div class="sc-tset-stat">
                <span>САБ-БАС</span>
                <strong data-el="tset-subsafe" class="${subSafe ? 'is-good' : 'is-warn'}">${subSafe ? 'ЧИСТО' : 'КОНТРОЛЬ'}</strong>
              </div>
              <div class="sc-tset-stat">
                <span>ХЭДРУМ</span>
                <strong data-el="tset-headroom">${set.headroomDb.toFixed(1)} dB</strong>
              </div>
            </div>

            <p class="sc-tset-meaning-text">${escapeHtml(ins.meaning)}</p>

            <div class="sc-tset-logic-list">
              <div class="sc-tset-logic-row">
                <span>ТЕМП И СЕТКА</span>
                <p>${escapeHtml(ins.tempoStrategy)}</p>
              </div>
              <div class="sc-tset-logic-row">
                <span>ПЕРЕДАЧА САБА</span>
                <p>${escapeHtml(ins.bassStrategy)}</p>
              </div>
              <div class="sc-tset-logic-row">
                <span>ВОКАЛ И СЕРЕДИНА</span>
                <p>${escapeHtml(ins.vocalStrategy)}</p>
              </div>
            </div>

            <div class="sc-tset-bands-panel" aria-label="Живой баланс полос исходящего и входящего треков">
              <div class="sc-tset-bands-head">
                <span>ЖИВОЙ ОБМЕН ПОЛОС (OUT → IN)</span>
                <span data-el="tset-clash-pct">КОНФЛИКТ САБА: ${Math.round(set.bassClashRisk * 100)}%</span>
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

        <section class="sc-tset-conveyor-card" aria-label="Очередь из 10 треков и настройка мостов сведения">
          <div class="sc-tset-card-head">
            <div class="sc-tset-card-title">
              <strong>ОЧЕРЕДЬ 10 ТРЕКОВ · ГАРМОНИЧЕСКИЕ МОСТЫ</strong>
              <span>Клик по треку — переход · ‹ › — поменять порядок · Мост — стиль сведения · «+» — свой трек</span>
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
      .querySelector<HTMLElement>('[data-set-start]')
      ?.addEventListener('click', () => {
        if (this.engine.state.tenTrackSet.isRunning) {
          this.engine.stopTenTrackSet();
          this.showToast('Автосводка 10 треков остановлена', 'cyan');
        } else {
          void this.engine.startTenTrackSet();
          this.showToast('Автосводка 10 треков запущена', 'green');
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
          this.showToast('Дождитесь завершения текущего перехода', 'orange');
          return;
        }
        this.engine.optimizeSetHarmonicOrder();
        this.showToast('10 треков выстроены по гармонии Камелот и кривой энергии', 'green');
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
          this.showToast('Нельзя менять порядок во время перехода', 'orange');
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

    const repeatRateLabel = p.noteRepeatRate === 0 ? 'TAP / HOLD' : `HOLD 1/${p.noteRepeatRate}`;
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
            return `
              <button type="button"
                class="sc-drum-pad sc-drum-pad--edjing ${customName ? 'has-custom-sample' : ''}"
                data-drum-pad="${pad.index}"
                aria-label="Drum pad ${pad.label}, key ${pad.keyHint}">
                <span class="sc-drum-pad-key">${pad.keyHint} · ${repeatRateLabel}</span>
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
    const actionHint = this.synthHoldLatch
      ? 'TAP LATCH'
      : this.synthArpLoopRate > 0
        ? `HOLD 1/${this.synthArpLoopRate}`
        : 'HOLD PLAY';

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
            <button type="button" class="sc-sampler-pad sc-sampler-pad--edjing ${isHot ? 'is-active' : ''}" data-sampler-slice="${idx}">
              <span class="sc-sampler-pad-idx">0${idx + 1} · ${sm.playbackMode === 'loop' ? 'HOLD LOOP' : 'TAP / HOLD'}</span>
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
            <button type="button" class="sc-mono-btn sc-mono-btn--red sc-touch-btn" data-tactile-press="1" data-synth-panic="1" title="Stop all active synth/sampler voices">
              STOP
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
    const localItems = this.localCrate.getFilteredItems();

    const localCats: { id: LocalCrateFilter; label: string }[] = [
      { id: 'ALL', label: 'All' },
      { id: 'TRACKS', label: 'Tracks' },
      { id: 'MIXES', label: 'Mixes' },
      { id: 'PATTERNS', label: 'Patterns' },
      { id: 'SESSIONS', label: 'Sessions' },
    ];

    const driveCats: { id: DriveItemCategory; label: string }[] = [
      { id: 'ALL', label: 'All' },
      { id: 'TRACKS', label: 'Tracks' },
      { id: 'RECORDINGS', label: 'Mixes' },
      { id: 'BUILDER_PRESETS', label: 'Patterns' },
      { id: 'SESSIONS', label: 'Sessions' },
    ];

    this.viewHost.innerHTML = `
      <div class="sc-drive-layout sc-minimal-workspace sc-edjing-workspace">
        <!-- ULTRA-CLEAN CRATE HEADER WITH COMPACT THEME SWATCHES -->
        <header class="sc-minimal-topbar sc-minimal-topbar--edjing sc-crate-topbar">
          <div class="sc-seg-group sc-seg-group--touch" role="tablist" aria-label="Crate source">
            <button type="button" class="sc-seg-btn ${isLocal ? 'is-active' : ''}" data-crate-source="LOCAL">
              Offline · ${lc.items.length}
            </button>
            <button type="button" class="sc-seg-btn ${!isLocal ? 'is-active' : ''}" data-crate-source="DRIVE">
              Drive
            </button>
          </div>

          <div class="sc-minimal-topbar-right">
            ${
              isLocal
                ? `
                  <button type="button" class="sc-mono-btn sc-mono-btn--a sc-touch-btn" data-load-deck="A">+ Deck A</button>
                  <button type="button" class="sc-mono-btn sc-mono-btn--b sc-touch-btn" data-load-deck="B">+ Deck B</button>
                `
                : ds.needsAuth
                  ? renderGoogleSignInButtonHTML(ds.isSigningIn)
                  : `
                    <button type="button" class="sc-mono-btn sc-mono-btn--a sc-touch-btn" data-drive-upload-audio="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>+ Upload</button>
                    <button type="button" class="sc-mono-btn sc-touch-btn" data-drive-refresh="1" ${ds.isLoadingFiles || ds.isBusy ? 'disabled' : ''}>Refresh</button>
                    <button type="button" class="sc-mono-btn sc-touch-btn" data-drive-signout="1">Sign Out</button>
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
                      placeholder="Search tracks, mixes, patterns…"
                      value="${escapeHtml(lc.searchQuery)}"
                    />
                  </div>

                  <div class="sc-drive-file-list">
                    ${
                      localItems.length === 0
                        ? `
                          <div class="sc-drive-empty">
                            <strong>Your Offline Crate is ready</strong>
                            <span>Add any MP3, WAV, M4A, FLAC, or MP4 track to play and keep it saved locally.</span>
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
                        <button type="button" class="sc-scope-btn ${ds.scopeFilter === 'COCKPIT_FOLDER' ? 'is-active' : ''}" data-drive-scope="COCKPIT_FOLDER">Crate</button>
                        <button type="button" class="sc-scope-btn ${ds.scopeFilter === 'ALL_DRIVE' ? 'is-active' : ''}" data-drive-scope="ALL_DRIVE">All Drive</button>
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
                        placeholder="Search Google Drive…"
                        value="${escapeHtml(ds.searchQuery)}"
                      />
                      <button type="button" class="sc-mono-btn sc-mono-btn--a" data-drive-search-btn="1" ${ds.needsAuth ? 'disabled' : ''}>Find</button>
                    </div>
                  </div>

                  <div class="sc-drive-file-list">
                    ${
                      ds.needsAuth
                        ? `
                          <div class="sc-drive-auth-card">
                            <h3>Google Drive Sync</h3>
                            <p>Connect your Google Drive to access cloud tracks, mixes, and session backups.</p>
                            <div class="sc-drive-auth-cta">
                              ${renderGoogleSignInButtonHTML(ds.isSigningIn)}
                            </div>
                          </div>
                        `
                        : ds.files.length === 0
                          ? `
                            <div class="sc-drive-empty">
                              <strong>No files found</strong>
                              <span>Upload a track or switch scope to All Drive.</span>
                            </div>
                          `
                          : ds.files.map((item, idx) => this.renderDriveFileRowHTML(item, idx)).join('')
                    }
                  </div>
                `
            }
          </section>

          <!-- COMPACT STUDIO TOOLS: RECORDER + SNAPSHOTS -->
          <aside class="sc-drive-studio-col">
            <div class="sc-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k sc-studio-k--red">Master Recorder</span>
                <span class="sc-studio-timer ${rec.isRecording ? 'is-rec' : ''}" data-el="drive-rec-timer">
                  ${rec.isRecording ? `● ${formatTime(rec.durationSec)}` : rec.lastRecordingBlob ? formatTime(rec.durationSec) : 'Ready'}
                </span>
              </div>
              <button type="button" class="sc-rec-toggle-btn ${rec.isRecording ? 'is-recording' : ''}" data-drive-rec-toggle="1">
                ${rec.isRecording ? '■ Stop Recording' : '● Record Master WAV'}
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
                <span class="sc-studio-k">Save Snapshot</span>
                <span class="sc-meta-inline">${s.decks.A.bpm.toFixed(0)} BPM</span>
              </div>
              <div class="sc-studio-row">
                <input type="text" class="sc-drive-input" data-el="preset-name-input" value="${escapeHtml(this.draftPresetName)}" placeholder="Groove pattern name" />
                <button type="button" class="sc-mono-btn" data-local-save-preset="1">Local</button>
                <button type="button" class="sc-mono-btn sc-mono-btn--a" data-drive-save-preset="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>Drive</button>
              </div>
              <div class="sc-studio-row">
                <input type="text" class="sc-drive-input" data-el="session-name-input" value="${escapeHtml(this.draftSessionName)}" placeholder="Session snapshot name" />
                <button type="button" class="sc-mono-btn" data-local-save-session="1">Local</button>
                <button type="button" class="sc-mono-btn sc-mono-btn--a" data-drive-save-session="1" ${ds.isBusy || ds.isSigningIn ? 'disabled' : ''}>Drive</button>
              </div>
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
            item.kind === 'pattern'
              ? `<button type="button" class="sc-fbtn sc-fbtn--violet" data-local-load-pattern="${escapeHtml(item.id)}">Load</button>`
              : item.kind === 'session'
                ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-local-load-session="${escapeHtml(item.id)}">Restore</button>`
                : `
                <button type="button" class="sc-fbtn sc-fbtn--a" data-local-load-a="${escapeHtml(item.id)}">A</button>
                <button type="button" class="sc-fbtn sc-fbtn--b" data-local-load-b="${escapeHtml(item.id)}">B</button>
                ${
                  item.kind === 'mix'
                    ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-local-export-item="${escapeHtml(item.id)}" title="Download WAV">↓</button>`
                    : ''
                }
              `
          }
          <button type="button" class="sc-fbtn sc-fbtn--del" data-local-delete="${escapeHtml(item.id)}" title="Remove">✕</button>
        </div>
      </div>
    `;
  }

  private renderDriveFileRowHTML(item: DriveFileItem, _idx = 0): string {
    const cType = item.appProperties?.cockpitType;
    const isPreset =
      cType === 'builder_preset' || item.name.endsWith('.pattern.json');
    const isSession =
      cType === 'session_metadata' || item.name.endsWith('.session.json');
    const isRecording =
      cType === 'recording' || item.name.startsWith('Spectral_Mix_') || item.name.startsWith('ARTSS_Mix_');

    const sizeStr = formatBytes(item.size);
    const kindStr = isPreset ? 'Pattern' : isSession ? 'Session' : isRecording ? 'Mix WAV' : 'Audio';
    const kindKey = isPreset ? 'pattern' : isSession ? 'session' : isRecording ? 'mix' : 'track';

    return `
      <div class="sc-drive-file-row sc-studio-crate-row">
        <span class="sc-crate-kind-bar sc-crate-kind-bar--${kindKey}" aria-hidden="true"></span>
        <div class="sc-drive-file-info">
          <strong class="sc-drive-file-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
          <span class="sc-drive-file-sub">${escapeHtml([kindStr, sizeStr].filter(Boolean).join(' · '))}</span>
        </div>

        <div class="sc-drive-file-actions">
          ${
            isPreset
              ? `<button type="button" class="sc-fbtn sc-fbtn--violet" data-drive-load-preset="${escapeHtml(item.id)}">Load</button>`
              : isSession
                ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-drive-load-session="${escapeHtml(item.id)}">Restore</button>`
                : `
                  <button type="button" class="sc-fbtn sc-fbtn--a" data-drive-load-a="${escapeHtml(item.id)}">A</button>
                  <button type="button" class="sc-fbtn sc-fbtn--b" data-drive-load-b="${escapeHtml(item.id)}">B</button>
                `
          }
          <button type="button" class="sc-fbtn sc-fbtn--del" data-drive-delete="${escapeHtml(item.id)}" title="Delete from Google Drive">✕</button>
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

    // Bottom dock quick Master WAV REC toggle
    root.querySelectorAll<HTMLElement>('[data-wedj-rec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const wasRec = this.engine.state.recorder.isRecording;
        this.engine.toggleMasterRecording();
        this.showToast(
          wasRec ? 'Master WAV saved to Crate' : 'Recording Master WAV…',
          wasRec ? 'green' : 'red'
        );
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

    // Live Beat-Loop / Momentary Slip-Roll Pads (Tap = toggle loop, Hold > 220ms = Slip Roll)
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
          this.engine.toggleLoop(deck, beats);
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
        let startedOnDown = false;

        el.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          el.setPointerCapture(e.pointerId);
          brakedOnHold = false;
          startedOnDown = false;
          const d = this.engine.state.decks[brakeDeck];
          if (!d.isPlaying || d.isBraking) {
            // Instant zero-latency playback launch
            startedOnDown = true;
            void this.engine.playDeck(brakeDeck);
            return;
          }
          holdTimer = window.setTimeout(() => {
            holdTimer = 0;
            brakedOnHold = true;
            this.engine.triggerVinylBrake(brakeDeck);
          }, 240);
        });

        const releasePlay = (e: PointerEvent) => {
          if (el.hasPointerCapture(e.pointerId)) {
            el.releasePointerCapture(e.pointerId);
          }
          if (holdTimer) {
            window.clearTimeout(holdTimer);
            holdTimer = 0;
            if (!startedOnDown && !brakedOnHold) {
              this.engine.pauseDeck(brakeDeck);
            }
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

    // Jog Wheels — Zero-Reflow Cached DOMRect angular vinyl scratch + tap play/pause + double-tap brake
    root.querySelectorAll<HTMLElement>('[data-jog]').forEach((el) => {
      const deckId = el.dataset.jog as DeckId;
      let lastAngle = 0;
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
          totalMove = 0;
        },
        onMove: (s) => {
          const nextAngle = calcAngle(s.clientX, s.clientY);
          let diff = nextAngle - lastAngle;
          if (diff > 180) diff -= 360;
          if (diff < -180) diff += 360;
          lastAngle = nextAngle;
          totalMove += Math.abs(diff);
          if (Math.abs(diff) > 0.15) {
            this.engine.rotateJog(deckId, diff);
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
      });
    });
    root.querySelectorAll<HTMLElement>('[data-fx-trigger]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.engine.triggerFx(btn.dataset.fxTrigger as ActiveFxName);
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
          this.engine.startPadHold(idx, velocityFromSample(s.nyInv, s.event.pressure));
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
    root.querySelectorAll<HTMLElement>('[data-synth-panic]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.stopSynthArpLoop();
        this.synthLatchedMidis = [];
        this.synthLatchedPadIdx = -1;
        this.engine.synthAllNotesOff();
        root
          .querySelectorAll<HTMLElement>('[data-synth-pad]')
          .forEach((p) => p.classList.remove('is-active'));
        this.showToast('All Synth voices silenced', 'violet');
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

        // In HOLD LATCH mode, tapping the already-latched pad turns it off
        if (this.synthHoldLatch && this.synthLatchedPadIdx === hit.idx && activePadPointers.size === 0) {
          this.stopSynthArpLoop();
          for (const m of this.synthLatchedMidis) {
            this.engine.synthNoteOff(m);
          }
          this.synthLatchedMidis = [];
          this.synthLatchedPadIdx = -1;
          hit.el.classList.remove('is-active');
          return;
        }

        // Release any previous latched notes when pressing a new pad
        if (this.synthLatchedMidis.length > 0) {
          this.stopSynthArpLoop();
          for (const m of this.synthLatchedMidis) {
            this.engine.synthNoteOff(m);
          }
          padMatrixEl
            .querySelectorAll<HTMLElement>('[data-synth-pad]')
            .forEach((p) => p.classList.remove('is-active'));
        }

        padMatrixEl.setPointerCapture(e.pointerId);
        activePadPointers.set(e.pointerId, { idx: hit.idx, midis: hit.midis, el: hit.el });
        hit.el.classList.add('is-active');
        if (this.synthHoldLatch) {
          this.synthLatchedMidis = [...hit.midis];
          this.synthLatchedPadIdx = hit.idx;
        }
        triggerPadNotes(hit.midis);
      });

      padMatrixEl.addEventListener('pointermove', (e) => {
        const prev = activePadPointers.get(e.pointerId);
        if (!prev) return;
        const hit = findPadAt(e.clientX, e.clientY);
        if (!hit || hit.el === prev.el) return;
        if (!isElHeldByOtherPad(prev.el, e.pointerId)) {
          prev.el.classList.remove('is-active');
        }
        for (const m of prev.midis) {
          if (!isMidiHeldByOtherPad(m, e.pointerId)) {
            this.engine.synthNoteOff(m);
          }
        }
        activePadPointers.set(e.pointerId, { idx: hit.idx, midis: hit.midis, el: hit.el });
        hit.el.classList.add('is-active');
        if (this.synthHoldLatch) {
          this.synthLatchedMidis = [...hit.midis];
          this.synthLatchedPadIdx = hit.idx;
        }
        triggerPadNotes(hit.midis);
      });

      const releasePad = (e: PointerEvent) => {
        const entry = activePadPointers.get(e.pointerId);
        if (!entry) return;
        activePadPointers.delete(e.pointerId);
        if (padMatrixEl.hasPointerCapture(e.pointerId)) {
          padMatrixEl.releasePointerCapture(e.pointerId);
        }

        if (this.synthHoldLatch && this.synthLatchedPadIdx === entry.idx) {
          // Keep playing hands-free when Hold Latch is active!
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
      bindCachedPointerDrag(padEl, {
        onStart: (s) => {
          const relY = Math.max(0.25, Math.min(1, s.nyInv));
          padEl.classList.add('is-active');
          triggerTactilePress(padEl, 0.95);
          void this.engine.triggerSamplerSlice(sliceIdx, 0.4 + relY * 0.6);
        },
        onEnd: () => {
          padEl.classList.remove('is-active');
          releaseTactilePress(padEl, 0.95);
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
      this.engine.tick();
      this.updateLiveVisuals();
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private updateLiveVisuals(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;

    // Feed live 60-120fps FFT energy telemetry into WebGL Studio Lighting Stage
    this.webglStage?.update({
      bass: s.master.bassEnergy,
      mid: s.master.midEnergy,
      high: s.master.highEnergy,
      deckA: dA.vuLevel,
      deckB: dB.vuLevel,
      crossfader: s.crossfader,
      playing: dA.isPlaying || dB.isPlaying || s.builder.playing,
    });

    // Sidebar & Studio Drawer recording telemetry
    if (this.classCache.get('__rec') !== s.recorder.isRecording) {
      this.classCache.set('__rec', s.recorder.isRecording);
      this.sideStudioBtnEl?.classList.toggle('is-recording', s.recorder.isRecording);
    }
    const recText = s.recorder.isRecording
      ? formatTime(s.recorder.durationSec)
      : 'REC WAV';
    if (this.textCache.get('__rec_label') !== recText) {
      this.textCache.set('__rec_label', recText);
      this.setText('drawer-rec-label', recText);
    }
    this.toggleClass('drawer-rec-btn', 'is-recording', s.recorder.isRecording);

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
      ? 'BRAKE'
      : dA.loopRollBeats > 0
        ? `ROLL ${dA.loopRollBeats}B`
        : dA.slipMode
          ? `${dA.key} · SLIP`
          : dA.loopBeats > 0
            ? `${dA.key} · ${dA.loopBeats}B`
            : dA.key;
    const subB = dB.isBraking
      ? 'BRAKE'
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
      this.setText('ma-title', s.mixAuto.active ? 'Auto-Pilot Active' : 'Auto-Pilot Director');
      this.setText('ma-sub', s.mixAuto.statusText);
      this.setText('ma-btn', s.mixAuto.active ? 'Manual Takeover' : 'Launch Auto-Pilot Blend');
      this.toggleClass('ma-btn', 'is-live', s.mixAuto.active);
      this.toggleClass('ma-cont-btn', 'is-armed', s.mixAuto.continuousMode);
      this.setText(
        'ma-cont-btn',
        s.mixAuto.continuousMode ? 'Continuous Set · ON' : 'Continuous Set · OFF'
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
        STANDBY: 'ОЖИДАНИЕ',
        PLAYING: 'В ЭФИРЕ',
        CUE_LOCK: 'ЗАХВАТ ФАЗЫ',
        PHRASE_BLEND: 'ВХОД ФРАЗЫ',
        BASS_SWAP: 'ОБМЕН БАСА',
        RELEASE: 'ВЫХОД НА ТРЕК',
      };
      this.setText('tset-progress', `ТРЕК ${String(set.activeIndex + 1).padStart(2, '0')} / 10`);
      this.setText('tset-status', ma.statusText);
      this.setText('tset-phase', `${Math.round(set.phaseCoherence * 100)}%`);
      const subSafe = set.bassClashRisk < 0.32;
      this.setText('tset-subsafe', subSafe ? 'ЧИСТО' : 'КОНТРОЛЬ');
      this.toggleClass('tset-subsafe', 'is-good', subSafe);
      this.toggleClass('tset-subsafe', 'is-warn', !subSafe);
      this.setText('tset-headroom', `${set.headroomDb.toFixed(1)} dB`);
      this.setText('tset-stage', stageLabels[set.phaseStage]);
      this.setText(
        'tset-bars-rem',
        ma.active
          ? `${ma.barsRemaining}B`
          : set.isRunning && ma.nextPhraseCountdownBars > 0
            ? `ДО МИКСА ${ma.nextPhraseCountdownBars}B`
            : `${ma.transitionBars}B`
      );
      this.setText(
        'tset-next-btn',
        ma.active ? `Идёт · ${ma.barsRemaining}B` : 'Свести сейчас'
      );
      this.toggleClass('tset-next-btn', 'is-busy', ma.active);
      this.setText(
        'tset-start-btn',
        set.isRunning ? 'Стоп 10-Сет' : 'Старт 10-Сет'
      );
      this.toggleClass('tset-start-btn', 'is-live', set.isRunning);
      this.toggleClass('tset-progress', 'is-live', set.isRunning);
      this.setText('tset-clash-pct', `КОНФЛИКТ САБА: ${Math.round(set.bassClashRisk * 100)}%`);
      this.setStyleProp('tset-out-low', 'width', `${(set.outBands.low * 100).toFixed(1)}%`);
      this.setStyleProp('tset-out-mid', 'width', `${(set.outBands.mid * 100).toFixed(1)}%`);
      this.setStyleProp('tset-out-high', 'width', `${(set.outBands.high * 100).toFixed(1)}%`);
      this.setStyleProp('tset-in-low', 'width', `${(set.inBands.low * 100).toFixed(1)}%`);
      this.setStyleProp('tset-in-mid', 'width', `${(set.inBands.mid * 100).toFixed(1)}%`);
      this.setStyleProp('tset-in-high', 'width', `${(set.inBands.high * 100).toFixed(1)}%`);
    }
    if (this.activeView === 'BUILDER') {
      this.setText('builder-swing-val', `${s.builder.swingPercent}%`);
    }



    // Cached class & label toggles
    this.setText('play-A', dA.isBraking ? 'BRAKE' : dA.isPlaying ? 'PAUSE' : 'PLAY');
    this.setText('play-B', dB.isBraking ? 'BRAKE' : dB.isPlaying ? 'PAUSE' : 'PLAY');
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

    this.setText('ma-btn', s.mixAuto.active ? 'Manual Takeover' : 'Launch Auto-Pilot Blend');
    this.toggleClass('ma-btn', 'is-live', s.mixAuto.active);

    // GPU-composited transforms & positions (diff-checked)
    this.setStyleTransform(
      'jog-platter-A',
      `translate3d(0,0,0) rotate(${dA.jogAngle.toFixed(1)}deg)`
    );
    this.setStyleTransform(
      'jog-platter-B',
      `translate3d(0,0,0) rotate(${dB.jogAngle.toFixed(1)}deg)`
    );

    const xfLeft = `${(s.crossfader * 100).toFixed(1)}%`;
    if (this.styleCache.get('xf-thumb') !== xfLeft) {
      this.styleCache.set('xf-thumb', xfLeft);
      const thumbs = this.elAllMap.get('xf-thumb');
      if (thumbs) {
        for (let i = 0; i < thumbs.length; i++) {
          thumbs[i].style.left = xfLeft;
        }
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

    this.setStyleProp(
      'vol-cap-A',
      'bottom',
      `${Math.min(92, (dA.volume / 1.15) * 90).toFixed(1)}%`
    );
    this.setStyleProp(
      'vol-cap-A2',
      'bottom',
      `${Math.min(92, dA.filter * 90).toFixed(1)}%`
    );
    this.setStyleProp(
      'vol-cap-B',
      'bottom',
      `${Math.min(92, (dB.volume / 1.15) * 90).toFixed(1)}%`
    );
    this.setStyleProp(
      'vol-cap-B2',
      'bottom',
      `${Math.min(92, dB.filter * 90).toFixed(1)}%`
    );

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
      const apLbl = ma.active ? `${ma.barsRemaining}B` : 'AUTO';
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
        s.recorder.isRecording ? formatTime(s.recorder.durationSec) : 'REC'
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
          const beatsArr = [0.25, 0.5, 1, 2, 4, 8];
          for (let i = 0; i < beatsArr.length; i++) {
            const b = beatsArr[i];
            this.toggleClass(`rpad-loop-${deckId}-${b}`, 'is-active', d.loopBeats === b);
            this.toggleClass(`rpad-loop-${deckId}-${b}`, 'is-roll', d.loopRollBeats === b);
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
          const fxs: ActiveFxName[] = ['echo', 'flanger', 'gate', 'crush'];
          for (let i = 0; i < 4; i++) {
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
          if (k.id.startsWith('stem-') || k.id.startsWith('master-eq-')) {
            k.valEl.textContent = `${raw >= 0 ? '+' : ''}${raw.toFixed(1)} dB`;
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

    // FX XY Pad & active states (Studio Drawer FX)
    if (showFx) {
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
    prop: 'top' | 'bottom' | 'left' | 'width',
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

    if (key === 'ctrl-wave-a' || key === 'mini-a' || key === 'builder-spectrum') {
      return sigA;
    }
    if (key === 'ctrl-wave-b' || key === 'mini-b') {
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
    if (key === 'ctrl-jog-ring-a') {
      return `${this.activeTheme}:${(dA.jogAngle * 180) | 0}:${(dA.beatPhase * 60) | 0}:${dA.isPlaying ? 1 : 0}:${dA.isBraking ? 1 : 0}:${dA.slipMode ? 1 : 0}:${(dA.slipAnchorTime * 20) | 0}`;
    }
    if (key === 'ctrl-jog-ring-b') {
      return `${this.activeTheme}:${(dB.jogAngle * 180) | 0}:${(dB.beatPhase * 60) | 0}:${dB.isPlaying ? 1 : 0}:${dB.isBraking ? 1 : 0}:${dB.slipMode ? 1 : 0}:${(dB.slipAnchorTime * 20) | 0}`;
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
    const themeSig = this.activeTheme;
    const sigA = `${themeSig}:${(dA.currentTime * 180) | 0}:${dA.loopBeats}:${dA.title}:${hcA}`;
    const sigB = `${themeSig}:${(dB.currentTime * 180) | 0}:${dB.loopBeats}:${dB.title}:${hcB}`;
    const pal = THEMES[this.activeTheme].canvas;

    for (let i = 0; i < this.canvasList.length; i++) {
      const item = this.canvasList[i];
      if (resyncAll || item.w <= 10 || item.h <= 10) {
        this.syncCanvasMetrics(item);
      }
      if (item.w < 14 || item.h < 14) {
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

    // Layer 1: Full-Spectrum / Outer Energy Peak Envelope
    ctx.fillStyle = monoColor ?? accentDim;
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const amp = Math.max(1.2, (bins[idxBuf[i]]?.peak ?? 0.2) * scaleY);
      ctx.rect(xBuf[i], midY - amp, barW, amp * 2);
    }
    ctx.fill();

    // Layer 2: Tri-Band Core Body
    ctx.fillStyle = monoColor ? pal.neutralBar : accentCol;
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const lowAmp = Math.max(0.8, (bins[idxBuf[i]]?.low ?? 0.16) * scaleY * 0.72);
      ctx.rect(xBuf[i], midY - lowAmp, barW, lowAmp * 2);
    }
    ctx.fill();

    // Layer 3: Specular Transient Filament
    ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.42)' : 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    for (let i = 0; i < bars; i++) {
      const hiAmp = Math.max(0.6, (bins[idxBuf[i]]?.high ?? 0.12) * scaleY * 0.34);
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
      outerColor: string,
      midColor: string,
      coreColor: string
    ) => {
      const prog = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
      const bins = deck.waveformBins;
      const len = bins.length;

      // Batched Layer 1: Outer Peak Body
      ctx.fillStyle = outerColor;
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const amp = Math.max(1.2, (bin?.peak ?? 0.2) * maxAmp);
        ctx.rect(axisX - amp, i * rowH, amp * 2, barH);
      }
      ctx.fill();

      // Batched Layer 2: Harmonic Sub/Mid Density
      ctx.fillStyle = midColor;
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const midAmp = Math.max(0.8, (bin?.low ?? 0.2) * maxAmp * 0.64);
        ctx.rect(axisX - midAmp, i * rowH, midAmp * 2, barH);
      }
      ctx.fill();

      // Batched Layer 3: XDR Specular Transient Spine
      ctx.fillStyle = coreColor;
      ctx.beginPath();
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const hiAmp = Math.max(0.5, (bin?.high ?? 0.14) * maxAmp * 0.3);
        ctx.rect(axisX - hiAmp, i * rowH, hiAmp * 2, barH);
      }
      ctx.fill();
    };

    drawVWave(
      deckA,
      leftX,
      'rgba(78, 216, 235, 0.58)',
      'rgba(78, 216, 235, 0.88)',
      '#E2FAFF'
    );
    drawVWave(
      deckB,
      rightX,
      'rgba(255, 134, 92, 0.58)',
      'rgba(255, 134, 92, 0.88)',
      '#FFF0E8'
    );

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
   * Minimalist Studio Precision Platter Dial Ring (Teenage Engineering / Ableton).
   * Clean anodized 48-tick outer index, sharp rotational needle, and slip-mode reference mark.
   */
  private drawCdjJogRing(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    deckId: DeckId
  ): void {
    if (w < 24 || h < 24) return;
    const pal = THEMES[this.activeTheme].canvas;
    const isLight = THEMES[this.activeTheme].isLight;
    const accent =
      deckId === 'A'
        ? (this.visualConfig.colors.deckAccentA ?? pal.deckA)
        : (this.visualConfig.colors.deckAccentB ?? pal.deckB);
    const ringCol = deck.isBraking ? '#ff3b5c' : accent;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const outerR = Math.max(6, Math.min(cx, cy) - 5);
    const innerR = Math.max(3, outerR - Math.max(5.5, outerR * 0.052));
    const vu = Math.min(1, Math.max(0, deck.vuLevel));
    const needleRad = ((deck.jogAngle - 90) * Math.PI) / 180;
    const progress = deck.duration > 0 ? Math.min(1, deck.currentTime / deck.duration) : 0;

    // 1. Continuous luminous WeDJ perimeter halo (beat-reactive glow)
    ctx.save();
    ctx.strokeStyle = ringCol;
    ctx.globalAlpha = deck.isPlaying ? 0.24 + vu * 0.24 : 0.16;
    ctx.lineWidth = deck.isPlaying ? 7 + vu * 4 : 5;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.stroke();

    // 2. Crisp core WeDJ neon ring
    ctx.globalAlpha = deck.isPlaying ? 0.78 + vu * 0.22 : 0.52;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 3. Fine 60-segment precision perimeter ticks inside the neon ring
    const segments = 60;
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < segments; i++) {
      if (i % 15 === 0) continue;
      const a = (i / segments) * Math.PI * 2 - Math.PI * 0.5;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
      ctx.lineTo(cx + cos * (outerR - 3.5), cy + sin * (outerR - 3.5));
    }
    ctx.stroke();

    // 4. 4 cardinal ticks
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(255, 255, 255, 0.42)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let q = 0; q < 4; q++) {
      const a = (q / 4) * Math.PI * 2 - Math.PI * 0.5;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.moveTo(cx + cos * (innerR - 2.5), cy + sin * (innerR - 2.5));
      ctx.lineTo(cx + cos * (outerR - 3), cy + sin * (outerR - 3));
    }
    ctx.stroke();

    // 5. Inner subtle track-progress sweep arc
    const progressR = Math.max(1.5, innerR - 4.5);
    if (progress > 0.002 && progressR > 2) {
      ctx.save();
      ctx.strokeStyle = ringCol;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(
        cx,
        cy,
        progressR,
        -Math.PI * 0.5,
        -Math.PI * 0.5 + progress * Math.PI * 2
      );
      ctx.stroke();
      ctx.restore();
    }

    // 6. High-intensity spinning comet arc & crisp white beacon dot at platter angle
    const arcSpan = deck.isPlaying ? 0.42 + vu * 0.32 : 0.18;
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.shadowColor = ringCol;
    ctx.shadowBlur = deck.isPlaying ? 14 + vu * 10 : 6;
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, needleRad - arcSpan, needleRad + 0.08);
    ctx.stroke();

    // Bright pointer bead
    const bx = cx + Math.cos(needleRad) * outerR;
    const by = cy + Math.sin(needleRad) * outerR;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(bx, by, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 7. Slip-mode virtual timeline ghost marker
    if (deck.slipMode && deck.isPlaying) {
      const slipDeg = (deck.slipAnchorTime * (deck.bpm / 60) * 360 * 0.55) % 360;
      const slipRad = ((slipDeg - 90) * Math.PI) / 180;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(slipRad) * (innerR - 5), cy + Math.sin(slipRad) * (innerR - 5));
      ctx.lineTo(cx + Math.cos(slipRad) * outerR, cy + Math.sin(slipRad) * outerR);
      ctx.stroke();
    }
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

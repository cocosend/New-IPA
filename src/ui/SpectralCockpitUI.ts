import { SpectralCockpitEngine } from '../audio/SpectralCockpitEngine';
import {
  BUILDER_LANES,
  BUILDER_STYLES,
  knobDragValue,
} from '../audio/grooveBuilder';
import { GoogleDriveService } from '../services/googleDriveService';
import {
  ActiveFxName,
  BuilderPresetPayload,
  CockpitSessionPayload,
  CockpitView,
  DeckId,
  DeckRuntimeState,
  DriveFileItem,
  DriveItemCategory,
  DriveScopeFilter,
  FxCategory,
  MixAutoStyle,
  StemKey,
} from '../types';

interface NavTabItem {
  id: CockpitView;
  label: string;
  shortLabel: string;
  iconSvg: string;
}

const VIEWS: NavTabItem[] = [
  {
    id: 'CONTROL',
    label: 'DECKS',
    shortLabel: 'DECKS',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="12" r="5"/><circle cx="8" cy="12" r="1.5"/><circle cx="17" cy="12" r="4"/><line x1="21" y1="6" x2="21" y2="18"/></svg>`,
  },
  {
    id: 'WAVE',
    label: 'FLOW',
    shortLabel: 'FLOW',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="8" x2="4" y2="16"/><line x1="8" y1="4" x2="8" y2="20"/><line x1="12" y1="7" x2="12" y2="17"/><line x1="16" y1="3" x2="16" y2="21"/><line x1="20" y1="9" x2="20" y2="15"/></svg>`,
  },
  {
    id: 'MIX',
    label: 'MIXER',
    shortLabel: 'MIX',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="6" y1="3" x2="6" y2="21"/><line x1="12" y1="3" x2="12" y2="21"/><line x1="18" y1="3" x2="18" y2="21"/><circle cx="6" cy="9" r="2.2" fill="currentColor"/><circle cx="12" cy="15" r="2.2" fill="currentColor"/><circle cx="18" cy="7" r="2.2" fill="currentColor"/></svg>`,
  },
  {
    id: 'FX',
    label: 'FX PAD',
    shortLabel: 'FX',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12c2.5-5 5-5 7.5 0s5 5 7.5 0 3.5-3.5 5-1"/><rect x="3" y="3" width="18" height="18" rx="3"/></svg>`,
  },
  {
    id: 'STEMS',
    label: 'STEMS',
    shortLabel: 'STEMS',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="10" x2="16" y2="10"/><line x1="4" y1="14" x2="18" y2="14"/><line x1="4" y1="18" x2="13" y2="18"/></svg>`,
  },
  {
    id: 'BUILDER',
    label: 'GROOVE',
    shortLabel: 'SEQ',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="4" height="4" rx="1"/><rect x="10" y="4" width="4" height="4" rx="1"/><rect x="17" y="4" width="4" height="4" rx="1"/><rect x="3" y="10" width="4" height="4" rx="1"/><rect x="10" y="10" width="4" height="4" rx="1" fill="currentColor"/><rect x="17" y="10" width="4" height="4" rx="1"/><rect x="3" y="16" width="4" height="4" rx="1" fill="currentColor"/><rect x="10" y="16" width="4" height="4" rx="1"/><rect x="17" y="16" width="4" height="4" rx="1" fill="currentColor"/></svg>`,
  },
  {
    id: 'MIXAUTO',
    label: 'AUTOMIX',
    shortLabel: 'AUTO',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 17l3-3-3-3"/><path d="M3 7h4c3 0 5 10 8 10h6"/><path d="M18 7l3 3-3 3"/><path d="M3 17h4c1.3 0 2.4-1.8 3.5-4"/></svg>`,
  },
  {
    id: 'DRIVE',
    label: 'CRATE',
    shortLabel: 'CRATE',
    iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  },
];

const SIGNAL_STOPS = [
  '#FF3B47',
  '#FF865C',
  '#FFD447',
  '#D85BF6',
  '#A786F8',
  '#4ED8EB',
  '#38E58D',
];

type MobileControlMode = 'DUAL' | 'A' | 'MIXER' | 'B';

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
  private container: HTMLDivElement;
  private viewHost!: HTMLDivElement;
  private modalHost!: HTMLDivElement;
  private sideTabsHost!: HTMLDivElement;
  private masterBpmEl!: HTMLSpanElement;
  private clipBadgeEl!: HTMLSpanElement;
  private topRecBtnEl!: HTMLButtonElement;
  private topRecLabelEl!: HTMLSpanElement;
  private fileInputA!: HTMLInputElement;
  private fileInputB!: HTMLInputElement;
  private fileInputDriveUpload!: HTMLInputElement;

  private activeView: CockpitView;
  private sidebarCollapsed = false;
  private mobileControlMode: MobileControlMode = 'DUAL';
  private centerMixerFocus: DeckId = 'A';
  private driveTargetDeck: DeckId = 'A';
  private draftMixName = '';
  private draftPresetName = 'Peak Warehouse Groove';
  private draftSessionName = 'Prime Club Session';
  private pendingConfirmation: PendingConfirmation | null = null;

  // 120 FPS Zero-Query O(1) DOM & Canvas Caches
  private rafId = 0;
  private resizeObserver: ResizeObserver | null = null;
  private elMap = new Map<string, HTMLElement>();
  private elAllMap = new Map<string, HTMLElement[]>();
  private textCache = new Map<string, string>();
  private classCache = new Map<string, boolean>();
  private styleCache = new Map<string, string>();
  private knobList: CachedKnob[] = [];
  private vuMap = new Map<string, { leds: HTMLElement[]; lastLit: number }>();
  private hvuMap = new Map<string, { leds: HTMLElement[]; lastLit: number }>();
  private stepCellByIndex = new Map<number, HTMLElement[]>();
  private lastHighlightedStep = -1;
  private canvasList: CachedCanvas[] = [];

  private lastBuilderPageKey = '';
  private lastStemsDeck: DeckId = 'A';
  private lastFxCat: FxCategory = 'BUILD';
  private lastMixAutoStyle: MixAutoStyle = 'SMOOTH';
  private lastRecorderRecording = false;
  private lastRecordingUrl: string | null = null;

  constructor(engine: SpectralCockpitEngine, drive?: GoogleDriveService) {
    this.engine = engine;
    this.drive = drive ?? new GoogleDriveService();
    // Default to CONTROL on iPad / landscape and WAVE on compact portrait iPhone
    const isPortraitPhone =
      window.innerWidth < 680 && window.innerHeight > window.innerWidth;
    this.activeView = isPortraitPhone ? 'WAVE' : 'CONTROL';
    this.sidebarCollapsed = window.innerWidth < 430;

    this.container = document.createElement('div');
    this.container.className = `sc-shell ${this.sidebarCollapsed ? 'is-rail-compact' : ''}`;
    this.mountShell();
    this.renderActiveView();
    this.startLoop();

    // Update structural DOM pieces only when discrete state changes
    this.engine.subscribe((state) => {
      const recChanged =
        state.recorder.isRecording !== this.lastRecorderRecording ||
        state.recorder.lastRecordingUrl !== this.lastRecordingUrl;
      this.lastRecorderRecording = state.recorder.isRecording;
      this.lastRecordingUrl = state.recorder.lastRecordingUrl;

      if (this.activeView === 'BUILDER') {
        const key = `${state.builder.styleIndex}-${state.builder.stepCount}-${state.builder.activePage}`;
        if (key !== this.lastBuilderPageKey) {
          this.lastBuilderPageKey = key;
          this.renderActiveView();
        }
      } else if (
        this.activeView === 'STEMS' &&
        state.stemsDeck !== this.lastStemsDeck
      ) {
        this.lastStemsDeck = state.stemsDeck;
        this.renderActiveView();
      } else if (
        this.activeView === 'FX' &&
        state.fxCategory !== this.lastFxCat
      ) {
        this.lastFxCat = state.fxCategory;
        this.renderActiveView();
      } else if (
        this.activeView === 'MIXAUTO' &&
        state.mixAuto.style !== this.lastMixAutoStyle
      ) {
        this.lastMixAutoStyle = state.mixAuto.style;
        this.renderActiveView();
      } else if (this.activeView === 'DRIVE' && recChanged) {
        this.renderActiveView();
      }
    });

    this.drive.subscribe(() => {
      this.renderTabs();
      if (this.activeView === 'DRIVE') {
        this.renderActiveView();
      }
    });
  }

  private mountShell(): void {
    const root = document.getElementById('root') ?? document.body;
    this.container.innerHTML = `
      <aside class="sc-sidebar" aria-label="Studio navigation">
        <div class="sc-side-top">
          <button type="button" class="sc-rail-toggle" data-el="rail-toggle" title="Toggle compact sidebar">
            <span class="sc-brand-bars" aria-hidden="true"><i></i><i></i><i></i></span>
            <span class="sc-side-brand">SPECTRAL</span>
          </button>
        </div>

        <nav class="sc-side-tabs" data-el="tabs" aria-label="Workspace views"></nav>

        <div class="sc-side-footer">
          <button type="button" class="sc-top-rec-btn" data-el="top-rec-btn" title="Record live master mix">
            <span class="sc-rec-dot"></span>
            <span data-el="top-rec-label">REC</span>
          </button>
          <div class="sc-side-telemetry">
            <span class="sc-master-bpm" data-el="master-bpm">124.0</span>
            <span class="sc-clip-ind" data-el="clip-ind">CLIP</span>
          </div>
        </div>
      </aside>

      <main class="sc-stage" data-el="stage"></main>
      <div class="sc-modal-host" data-el="modal-host"></div>
      <input type="file" accept="audio/*" class="sc-hidden-file" data-file="A" />
      <input type="file" accept="audio/*" class="sc-hidden-file" data-file="B" />
      <input type="file" accept="audio/*" class="sc-hidden-file" data-file="DRIVE_UPLOAD" />
    `;
    root.appendChild(this.container);

    this.sideTabsHost = this.container.querySelector('[data-el="tabs"]')!;
    this.viewHost = this.container.querySelector('[data-el="stage"]')!;
    this.modalHost = this.container.querySelector('[data-el="modal-host"]')!;
    this.masterBpmEl = this.container.querySelector('[data-el="master-bpm"]')!;
    this.clipBadgeEl = this.container.querySelector('[data-el="clip-ind"]')!;
    this.topRecBtnEl = this.container.querySelector('[data-el="top-rec-btn"]')!;
    this.topRecLabelEl = this.container.querySelector('[data-el="top-rec-label"]')!;
    this.fileInputA = this.container.querySelector('[data-file="A"]')!;
    this.fileInputB = this.container.querySelector('[data-file="B"]')!;
    this.fileInputDriveUpload = this.container.querySelector('[data-file="DRIVE_UPLOAD"]')!;

    const railToggle = this.container.querySelector<HTMLButtonElement>('[data-el="rail-toggle"]');
    railToggle?.addEventListener('click', () => {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      this.container.classList.toggle('is-rail-compact', this.sidebarCollapsed);
    });

    this.topRecBtnEl.addEventListener('click', () => {
      const wasRecording = this.engine.state.recorder.isRecording;
      this.engine.toggleMasterRecording();
      if (wasRecording) {
        this.setView('DRIVE');
      }
    });

    this.fileInputA.addEventListener('change', () => {
      const f = this.fileInputA.files?.[0];
      if (f) void this.engine.loadCustomTrack('A', f);
      this.fileInputA.value = '';
    });
    this.fileInputB.addEventListener('change', () => {
      const f = this.fileInputB.files?.[0];
      if (f) void this.engine.loadCustomTrack('B', f);
      this.fileInputB.value = '';
    });
    this.fileInputDriveUpload.addEventListener('change', () => {
      const f = this.fileInputDriveUpload.files?.[0];
      if (f) {
        void this.handleUploadLocalAudioToDrive(f);
      }
      this.fileInputDriveUpload.value = '';
    });

    this.renderTabs();
  }

  private renderTabs(): void {
    const driveOnline = !this.drive.state.needsAuth;
    this.sideTabsHost.innerHTML = VIEWS.map(
      (v) => `
        <button type="button" class="sc-tab ${v.id === this.activeView ? 'is-active' : ''} ${v.id === 'DRIVE' && driveOnline ? 'is-online' : ''}" data-view="${v.id}" title="${v.label}">
          <span class="sc-tab-icon" aria-hidden="true">${v.iconSvg}</span>
          <span class="sc-tab-label">${v.label}</span>
          <span class="sc-tab-short">${v.shortLabel}</span>
        </button>
      `
    ).join('');

    this.sideTabsHost.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const next = btn.dataset.view as CockpitView;
        if (next && next !== this.activeView) {
          this.setView(next);
        }
      });
    });
  }

  public setView(view: CockpitView): void {
    this.activeView = view;
    this.renderTabs();
    this.renderActiveView();
  }

  private renderActiveView(): void {
    const s = this.engine.state;
    this.lastStemsDeck = s.stemsDeck;
    this.lastFxCat = s.fxCategory;
    this.lastMixAutoStyle = s.mixAuto.style;
    this.lastBuilderPageKey = `${s.builder.styleIndex}-${s.builder.stepCount}-${s.builder.activePage}`;

    switch (this.activeView) {
      case 'CONTROL':
        this.renderControlView();
        break;
      case 'WAVE':
        this.renderWaveView();
        break;
      case 'MIX':
        this.renderMixView();
        break;
      case 'FX':
        this.renderFxView();
        break;
      case 'STEMS':
        this.renderStemsView();
        break;
      case 'BUILDER':
        this.renderBuilderView();
        break;
      case 'MIXAUTO':
        this.renderMixAutoView();
        break;
      case 'DRIVE':
        this.renderDriveView();
        break;
    }

    this.renderConfirmationModal();
    this.rebuildDomCache();
    this.bindSharedInteractions();
    this.updateLiveVisuals();
  }

  // =========================================================================
  // O(1) DOM & CANVAS CACHE BUILDER (Zero querySelector calls in 120 FPS loop)
  // =========================================================================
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
    this.lastHighlightedStep = -1;
    this.canvasList = [];

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }

    this.viewHost.querySelectorAll<HTMLElement>('[data-el]').forEach((el) => {
      const k = el.dataset.el!;
      if (!this.elMap.has(k)) {
        this.elMap.set(k, el);
      }
      const list = this.elAllMap.get(k);
      if (list) list.push(el);
      else this.elAllMap.set(k, [el]);
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-knob]').forEach((el) => {
      const id = el.dataset.knob!;
      this.knobList.push({
        id,
        el,
        arc: el.querySelector<SVGCircleElement>('.sc-knob-arc'),
        cap: el.querySelector<HTMLElement>('.sc-knob-cap'),
        valEl: this.viewHost.querySelector<HTMLElement>(`[data-knob-val="${id}"]`),
        lastNorm: -1,
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-vu]').forEach((ladder) => {
      const id = ladder.dataset.vu!;
      this.vuMap.set(id, {
        leds: Array.from(ladder.children) as HTMLElement[],
        lastLit: -1,
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('[data-hvu]').forEach((bar) => {
      const id = bar.dataset.hvu!;
      this.hvuMap.set(id, {
        leds: Array.from(bar.children) as HTMLElement[],
        lastLit: -1,
      });
    });

    this.viewHost.querySelectorAll<HTMLElement>('.sc-step-cell').forEach((cell) => {
      const step = Number(cell.dataset.step);
      const arr = this.stepCellByIndex.get(step);
      if (arr) arr.push(cell);
      else this.stepCellByIndex.set(step, [cell]);
    });

    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLCanvasElement;
        const cached = this.canvasList.find((c) => c.canvas === target);
        if (cached) {
          this.syncCanvasMetrics(cached);
        }
      }
    });

    this.viewHost.querySelectorAll<HTMLCanvasElement>('[data-canvas]').forEach((canvas) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const item: CachedCanvas = {
        key: canvas.dataset.canvas!,
        canvas,
        ctx,
        w: 0,
        h: 0,
        dpr: 1,
        spectrumGrad: null,
      };
      this.syncCanvasMetrics(item);
      this.canvasList.push(item);
      this.resizeObserver?.observe(canvas);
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
    item.canvas.width = w * dpr;
    item.canvas.height = h * dpr;
    item.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const grad = item.ctx.createLinearGradient(0, 0, w, 0);
    SIGNAL_STOPS.forEach((c, idx) =>
      grad.addColorStop(idx / (SIGNAL_STOPS.length - 1), c)
    );
    item.spectrumGrad = grad;
  }

  // =========================================================================
  // VIEW 1: CONTROL — iPad Landscape 3-Col & iPhone Adaptive Deck Console
  // =========================================================================
  private renderControlView(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const focus = s.decks[this.centerMixerFocus];
    const focusAccent = this.centerMixerFocus === 'A' ? '#4ED8EB' : '#FF865C';

    this.viewHost.innerHTML = `
      <div class="sc-control-layout" data-mobile-mode="${this.mobileControlMode}">
        <!-- Top Full-Width Dual Spectral Waveforms -->
        <section class="sc-dual-wave-header">
          <div class="sc-wave-strip" data-scrub-deck="A">
            <span class="sc-wave-tag sc-wave-tag--a">A</span>
            <canvas class="sc-wave-canvas" data-canvas="ctrl-wave-a"></canvas>
          </div>
          <div class="sc-wave-strip" data-scrub-deck="B">
            <span class="sc-wave-tag sc-wave-tag--b">B</span>
            <canvas class="sc-wave-canvas" data-canvas="ctrl-wave-b"></canvas>
          </div>
          <div class="sc-wave-center-line" aria-hidden="true"></div>
        </section>

        <!-- iPhone Portrait Quick Focus Bar (hidden on iPad/Landscape) -->
        <div class="sc-mobile-mode-bar" role="tablist" aria-label="Deck layout mode">
          <button type="button" class="sc-mmode-btn ${this.mobileControlMode === 'DUAL' ? 'is-active' : ''}" data-mobile-ctrl="DUAL">DUAL DECKS</button>
          <button type="button" class="sc-mmode-btn sc-mmode-btn--a ${this.mobileControlMode === 'A' ? 'is-active' : ''}" data-mobile-ctrl="A">DECK A</button>
          <button type="button" class="sc-mmode-btn ${this.mobileControlMode === 'MIXER' ? 'is-active' : ''}" data-mobile-ctrl="MIXER">MIXER</button>
          <button type="button" class="sc-mmode-btn sc-mmode-btn--b ${this.mobileControlMode === 'B' ? 'is-active' : ''}" data-mobile-ctrl="B">DECK B</button>
        </div>

        <!-- 3-Column Hardware Deck Body -->
        <section class="sc-control-grid">
          <!-- DECK A -->
          <div class="sc-deck-panel sc-deck-panel--a">
            <header class="sc-deck-head">
              <div class="sc-deck-head-left">
                <span class="sc-deck-badge sc-deck-badge--a">A</span>
                <button type="button" class="sc-track-btn" data-load-deck="A" title="Load local audio file into Deck A">
                  <span class="sc-track-title" data-el="title-A">${escapeHtml(dA.title)}</span>
                </button>
                <button type="button" class="sc-drive-mini-btn sc-drive-mini-btn--a" data-drive-crate="A" title="Open Cloud Crate for Deck A">
                  CRATE
                </button>
              </div>
              <div class="sc-deck-meta">
                <span class="sc-bpm sc-bpm--a" data-el="bpm-A">${dA.bpm.toFixed(2)}</span>
                <span class="sc-key" data-el="key-A">${dA.key}</span>
                <span class="sc-time" data-el="rem-A">${formatTime(dA.duration - dA.currentTime, true)}</span>
              </div>
            </header>

            <div class="sc-deck-body">
              <!-- Far-left vertical TEMPO rail -->
              <div class="sc-tempo-rail">
                <span class="sc-micro-label">TEMPO</span>
                <div class="sc-vslider-track" data-pitch-deck="A">
                  <div class="sc-vslider-ticks"></div>
                  <div class="sc-vslider-thumb" data-el="pitch-thumb-A"></div>
                </div>
                <span class="sc-tempo-val" data-el="pitch-val-A">0.0%</span>
                <button type="button" class="sc-mini-btn" data-action="key-A">KEY</button>
                <button type="button" class="sc-mini-btn sc-mini-btn--a" data-action="sync-A">SYNC</button>
              </div>

              <!-- Center Matte Black Jog Wheel A -->
              <div class="sc-jog-stage">
                <div class="sc-jog sc-jog--a" data-jog="A">
                  <div class="sc-jog-ring"></div>
                  <div class="sc-jog-platter" data-el="jog-platter-A">
                    <span class="sc-jog-marker"></span>
                  </div>
                  <div class="sc-jog-core">
                    <span class="sc-jog-letter sc-jog-letter--a">A</span>
                  </div>
                </div>
              </div>

              <!-- Right Vertical Perf Stack -->
              <div class="sc-perf-rail">
                <button type="button" class="sc-perf-btn" data-action="hotcue-A">
                  <span class="sc-perf-k">HOT CUE</span><span class="sc-perf-n">1</span>
                </button>
                <button type="button" class="sc-perf-btn" data-action="loop-A" data-el="loop-btn-A">
                  <span class="sc-perf-k">LOOP</span><span class="sc-perf-n" data-el="loop-val-A">2</span>
                </button>
                <button type="button" class="sc-perf-btn" data-jump-stems="A">
                  <span class="sc-perf-k">STEMS</span><span class="sc-perf-n">3</span>
                </button>
                <button type="button" class="sc-perf-btn" data-jump-view="FX">
                  <span class="sc-perf-k">FX</span><span class="sc-perf-n">4</span>
                </button>
              </div>
            </div>

            <footer class="sc-transport-row">
              <button type="button" class="sc-tr-btn sc-tr-btn--a" data-action="cue-A">CUE</button>
              <button type="button" class="sc-tr-btn sc-tr-btn--play-a" data-action="play-A" data-el="play-A">▶ II</button>
              <button type="button" class="sc-tr-btn sc-tr-btn--a" data-action="sync-A" data-el="sync-A">SYNC</button>
            </footer>
          </div>

          <!-- CENTER MIXER -->
          <div class="sc-mixer-panel">
            <div class="sc-master-strip">
              <div class="sc-h-meter" data-hvu="master-L">${'<span class="sc-hled"></span>'.repeat(12)}</div>
              <button type="button" class="sc-mixer-focus-btn" data-action="toggle-focus" title="Switch EQ knob focus between Deck A and Deck B">
                EQ · <strong style="color:${focusAccent}">${this.centerMixerFocus}</strong>
              </button>
              <div class="sc-h-meter" data-hvu="master-R">${'<span class="sc-hled"></span>'.repeat(12)}</div>
            </div>

            <div class="sc-mixer-knobs">
              ${renderKnobHTML({ id: `eq-low-${this.centerMixerFocus}`, label: 'LOW', accent: focusAccent, valueNorm: (focus.eqLow + 12) / 24, size: 46, bipolar: true })}
              ${renderKnobHTML({ id: `eq-mid-${this.centerMixerFocus}`, label: 'MID', accent: focusAccent, valueNorm: (focus.eqMid + 12) / 24, size: 46, bipolar: true })}
              ${renderKnobHTML({ id: `eq-high-${this.centerMixerFocus}`, label: 'HIGH', accent: focusAccent, valueNorm: (focus.eqHigh + 12) / 24, size: 46, bipolar: true })}
              ${renderKnobHTML({ id: `filter-${this.centerMixerFocus}`, label: 'FILTER', accent: focusAccent, valueNorm: focus.filter, size: 46, bipolar: true })}
            </div>

            <!-- 4 Vertical Fader + LED Ladder Channels -->
            <div class="sc-mixer-faders">
              <div class="sc-ch-strip">
                <div class="sc-fader-lane" data-vol-deck="A">
                  ${renderLedLadderHTML('ctrl-A1', 14)}
                  <div class="sc-fader-cap" data-el="vol-cap-A"></div>
                </div>
                <button type="button" class="sc-cue-mini ${this.centerMixerFocus === 'A' ? 'is-a' : ''}" data-focus-deck="A">CH A</button>
              </div>
              <div class="sc-ch-strip">
                <div class="sc-fader-lane" data-vol-deck="A">
                  ${renderLedLadderHTML('ctrl-A2', 14)}
                  <div class="sc-fader-cap sc-fader-cap--ghost" data-el="vol-cap-A2"></div>
                </div>
                <button type="button" class="sc-cue-mini" data-jump-view="MIX">EQ</button>
              </div>
              <div class="sc-ch-strip">
                <div class="sc-fader-lane" data-vol-deck="B">
                  ${renderLedLadderHTML('ctrl-B2', 14)}
                  <div class="sc-fader-cap sc-fader-cap--ghost" data-el="vol-cap-B2"></div>
                </div>
                <button type="button" class="sc-cue-mini" data-jump-view="MIXAUTO">AUTO</button>
              </div>
              <div class="sc-ch-strip">
                <div class="sc-fader-lane" data-vol-deck="B">
                  ${renderLedLadderHTML('ctrl-B1', 14)}
                  <div class="sc-fader-cap" data-el="vol-cap-B"></div>
                </div>
                <button type="button" class="sc-cue-mini ${this.centerMixerFocus === 'B' ? 'is-b' : ''}" data-focus-deck="B">CH B</button>
              </div>
            </div>

            <!-- Precision Crossfader -->
            <div class="sc-xf-bar">
              <span class="sc-xf-label sc-xf-label--a">A</span>
              <div class="sc-xf-track" data-crossfader="1">
                <div class="sc-xf-slot"></div>
                <div class="sc-xf-thumb" data-el="xf-thumb"></div>
              </div>
              <span class="sc-xf-label sc-xf-label--b">B</span>
            </div>
          </div>

          <!-- DECK B -->
          <div class="sc-deck-panel sc-deck-panel--b">
            <header class="sc-deck-head">
              <div class="sc-deck-head-left">
                <span class="sc-deck-badge sc-deck-badge--b">B</span>
                <button type="button" class="sc-track-btn" data-load-deck="B" title="Load local audio file into Deck B">
                  <span class="sc-track-title" data-el="title-B">${escapeHtml(dB.title)}</span>
                </button>
                <button type="button" class="sc-drive-mini-btn sc-drive-mini-btn--b" data-drive-crate="B" title="Open Cloud Crate for Deck B">
                  CRATE
                </button>
              </div>
              <div class="sc-deck-meta">
                <span class="sc-bpm sc-bpm--b" data-el="bpm-B">${dB.bpm.toFixed(2)}</span>
                <span class="sc-key" data-el="key-B">${dB.key}</span>
                <span class="sc-time" data-el="rem-B">${formatTime(dB.duration - dB.currentTime, true)}</span>
              </div>
            </header>

            <div class="sc-deck-body">
              <!-- Left Vertical Perf Stack (mirror) -->
              <div class="sc-perf-rail">
                <button type="button" class="sc-perf-btn" data-action="hotcue-B">
                  <span class="sc-perf-k">HOT CUE</span><span class="sc-perf-n">1</span>
                </button>
                <button type="button" class="sc-perf-btn" data-action="loop-B" data-el="loop-btn-B">
                  <span class="sc-perf-k">LOOP</span><span class="sc-perf-n" data-el="loop-val-B">2</span>
                </button>
                <button type="button" class="sc-perf-btn" data-jump-stems="B">
                  <span class="sc-perf-k">STEMS</span><span class="sc-perf-n">3</span>
                </button>
                <button type="button" class="sc-perf-btn" data-jump-view="FX">
                  <span class="sc-perf-k">FX</span><span class="sc-perf-n">4</span>
                </button>
              </div>

              <!-- Center Matte Black Jog Wheel B -->
              <div class="sc-jog-stage">
                <div class="sc-jog sc-jog--b" data-jog="B">
                  <div class="sc-jog-ring"></div>
                  <div class="sc-jog-platter" data-el="jog-platter-B">
                    <span class="sc-jog-marker"></span>
                  </div>
                  <div class="sc-jog-core">
                    <span class="sc-jog-letter sc-jog-letter--b">B</span>
                  </div>
                </div>
              </div>

              <!-- Far-right vertical TEMPO rail -->
              <div class="sc-tempo-rail">
                <span class="sc-micro-label">TEMPO</span>
                <div class="sc-vslider-track" data-pitch-deck="B">
                  <div class="sc-vslider-ticks"></div>
                  <div class="sc-vslider-thumb" data-el="pitch-thumb-B"></div>
                </div>
                <span class="sc-tempo-val" data-el="pitch-val-B">0.0%</span>
                <button type="button" class="sc-mini-btn" data-action="key-B">KEY</button>
                <button type="button" class="sc-mini-btn sc-mini-btn--b" data-action="sync-B">SYNC</button>
              </div>
            </div>

            <footer class="sc-transport-row">
              <button type="button" class="sc-tr-btn sc-tr-btn--b" data-action="cue-B">CUE</button>
              <button type="button" class="sc-tr-btn sc-tr-btn--play-b" data-action="play-B" data-el="play-B">▶ II</button>
              <button type="button" class="sc-tr-btn sc-tr-btn--b" data-action="sync-B" data-el="sync-B">SYNC</button>
            </footer>
          </div>
        </section>

        <!-- Persistent Mobile Crossfader Dock when viewing DUAL/A/B on iPhone Portrait -->
        <footer class="sc-mobile-xf-dock">
          <span class="sc-xf-label sc-xf-label--a">A</span>
          <div class="sc-xf-track" data-crossfader="1">
            <div class="sc-xf-slot"></div>
            <div class="sc-xf-thumb" data-el="xf-thumb"></div>
          </div>
          <span class="sc-xf-label sc-xf-label--b">B</span>
        </footer>
      </div>
    `;
  }

  // =========================================================================
  // VIEW 2: WAVE / FLOW — Main Vertical Interface (iPhone & iPad Vertical Flow)
  // =========================================================================
  private renderWaveView(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;

    this.viewHost.innerHTML = `
      <div class="sc-wave-layout">
        <header class="sc-flow-head">
          <div class="sc-flow-deck sc-flow-deck--a">
            <span class="sc-flow-letter sc-flow-letter--a">A</span>
            <button type="button" class="sc-art sc-art--a" data-load-deck="A" title="Load local Deck A track"></button>
            <div class="sc-flow-info">
              <span class="sc-flow-title" data-el="title-A">${escapeHtml(dA.title)}</span>
              <span class="sc-flow-sub"><span data-el="key-A">${dA.key}</span> · <span data-el="bpm-A">${dA.bpm.toFixed(1)}</span> · <button type="button" class="sc-inline-drive-link" data-drive-crate="A">CRATE</button></span>
            </div>
          </div>
          <div class="sc-flow-deck sc-flow-deck--b">
            <div class="sc-flow-info sc-flow-info--r">
              <span class="sc-flow-title" data-el="title-B">${escapeHtml(dB.title)}</span>
              <span class="sc-flow-sub"><button type="button" class="sc-inline-drive-link" data-drive-crate="B">CRATE</button> · <span data-el="key-B">${dB.key}</span> · <span data-el="bpm-B">${dB.bpm.toFixed(1)}</span></span>
            </div>
            <button type="button" class="sc-art sc-art--b" data-load-deck="B" title="Load local Deck B track"></button>
            <span class="sc-flow-letter sc-flow-letter--b">B</span>
          </div>
        </header>

        <div class="sc-flow-progress">
          <span class="sc-time" data-el="cur-A">${formatTime(dA.currentTime)}</span>
          <div class="sc-flow-bar">
            <div class="sc-flow-bar-a" data-el="prog-A"></div>
            <div class="sc-flow-bar-b" data-el="prog-B"></div>
          </div>
          <span class="sc-time" data-el="cur-B">${formatTime(dB.currentTime)}</span>
        </div>

        <div class="sc-flow-canvas-wrap" data-vscrub="1">
          <canvas class="sc-flow-canvas" data-canvas="flow-vertical"></canvas>
        </div>

        <footer class="sc-flow-dock">
          <div class="sc-flow-transport">
            <div class="sc-flow-side-btns">
              <button type="button" class="sc-pill-btn sc-pill-btn--a" data-action="sync-A" data-el="sync-A">SYNC</button>
              <button type="button" class="sc-pill-btn sc-pill-btn--a" data-action="cue-A">CUE</button>
            </div>
            <div class="sc-flow-center-btns">
              <button type="button" class="sc-circle-sm" data-action="hotcue-A" aria-label="Jump cue A">◀</button>
              <button type="button" class="sc-circle-play" data-action="play-both" data-el="play-both">▶</button>
              <button type="button" class="sc-circle-sm" data-action="hotcue-B" aria-label="Jump cue B">▶</button>
            </div>
            <div class="sc-flow-side-btns">
              <button type="button" class="sc-pill-btn sc-pill-btn--b" data-action="sync-B" data-el="sync-B">SYNC</button>
              <button type="button" class="sc-pill-btn sc-pill-btn--b" data-action="cue-B">CUE</button>
            </div>
          </div>

          <button type="button" class="sc-mixauto-link ${s.mixAuto.active ? 'is-active' : ''}" data-action="toggle-mixauto" data-el="mixauto-chip">
            MixAuto ${s.mixAuto.active ? '· ACTIVE' : ''}
          </button>

          <div class="sc-xf-bar">
            <span class="sc-xf-label sc-xf-label--a">A</span>
            <div class="sc-xf-track" data-crossfader="1">
              <div class="sc-xf-slot"></div>
              <div class="sc-xf-thumb" data-el="xf-thumb"></div>
            </div>
            <span class="sc-xf-label sc-xf-label--b">B</span>
          </div>
        </footer>
      </div>
    `;
  }

  // =========================================================================
  // VIEW 3: MIX — Dual-Column Precision Isolator
  // =========================================================================
  private renderMixView(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;

    const rows: {
      label: string;
      idA: string;
      idB: string;
      valA: number;
      valB: number;
    }[] = [
      { label: 'FILTER', idA: 'filter-A', idB: 'filter-B', valA: dA.filter, valB: dB.filter },
      { label: 'HIGH', idA: 'eq-high-A', idB: 'eq-high-B', valA: (dA.eqHigh + 12) / 24, valB: (dB.eqHigh + 12) / 24 },
      { label: 'MID', idA: 'eq-mid-A', idB: 'eq-mid-B', valA: (dA.eqMid + 12) / 24, valB: (dB.eqMid + 12) / 24 },
      { label: 'LOW', idA: 'eq-low-A', idB: 'eq-low-B', valA: (dA.eqLow + 12) / 24, valB: (dB.eqLow + 12) / 24 },
      { label: 'GAIN', idA: 'gain-A', idB: 'gain-B', valA: (dA.gainDb + 12) / 24, valB: (dB.gainDb + 12) / 24 },
    ];

    this.viewHost.innerHTML = `
      <div class="sc-narrow-frame">
        ${this.renderMiniDualHeaderHTML()}

        <div class="sc-mix-cols-head">
          <span class="sc-col-tag sc-col-tag--a">DECK A</span>
          <span class="sc-col-tag sc-col-tag--b">DECK B</span>
        </div>

        <div class="sc-mix-matrix">
          <div class="sc-mix-knob-col">
            ${rows.map((r) => renderKnobHTML({ id: r.idA, accent: '#4ED8EB', valueNorm: r.valA, size: 54, bipolar: true })).join('')}
          </div>

          <div class="sc-mix-center-col">
            <span class="sc-axis-label">FILTER</span>
            <span class="sc-axis-label">HIGH</span>
            <div class="sc-mix-vu-block">
              <span class="sc-axis-label">MID</span>
              <div class="sc-mix-vu-pair">
                ${renderLedLadderHTML('mix-A', 12)}
                <div class="sc-db-scale">
                  <span>0</span><span>-6</span><span>-12</span><span>-18</span><span>-24</span>
                </div>
                ${renderLedLadderHTML('mix-B', 12)}
              </div>
            </div>
            <span class="sc-axis-label">LOW</span>
            <span class="sc-axis-label">GAIN</span>
          </div>

          <div class="sc-mix-knob-col">
            ${rows.map((r) => renderKnobHTML({ id: r.idB, accent: '#FF865C', valueNorm: r.valB, size: 54, bipolar: true })).join('')}
          </div>
        </div>

        ${this.renderBottomTransportStripHTML()}
      </div>
    `;
  }

  // =========================================================================
  // VIEW 4: FX — Build / Motion / Space + XY Pad
  // =========================================================================
  private renderFxView(): void {
    const s = this.engine.state;
    const cats: FxCategory[] = ['BUILD', 'MOTION', 'SPACE'];

    this.viewHost.innerHTML = `
      <div class="sc-narrow-frame">
        ${this.renderMiniDualHeaderHTML()}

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

        <div class="sc-fx-grid">
          <button type="button" class="sc-fx-card sc-fx-card--riser ${s.activeFx === 'riser' ? 'is-active' : ''}" data-fx-trigger="riser">
            <span class="sc-fx-title">RISER</span>
            <canvas class="sc-fx-viz" data-canvas="fx-riser"></canvas>
          </button>

          <button type="button" class="sc-fx-card sc-fx-card--echo ${s.activeFx === 'echo' ? 'is-active' : ''}" data-fx-trigger="echo">
            <span class="sc-fx-title">ECHO</span>
            <canvas class="sc-fx-viz" data-canvas="fx-echo"></canvas>
          </button>

          <div class="sc-fx-card sc-fx-card--intensity">
            <div class="sc-fx-int-head">
              <span class="sc-fx-title">RISER</span>
              <span class="sc-fx-sub">INTENSITY</span>
              <span class="sc-fx-pct" data-el="riser-pct">${s.riserIntensity.toFixed(1)}%</span>
            </div>
            <input type="range" min="0" max="100" step="0.5" value="${s.riserIntensity}" class="sc-range-cyan" data-el="riser-slider" aria-label="Riser intensity" />
          </div>

          <div class="sc-fx-card sc-fx-card--xy" data-xy-pad="1">
            <svg xmlns="http://www.w3.org/2000/svg" width="180" height="110" class="sc-xy-svg" viewBox="0 0 180 110" preserveAspectRatio="none">
              <path class="sc-xy-curve" data-el="xy-curve" fill="none" stroke="#4ED8EB" stroke-width="2.2" d="M 8 92 Q 90 65 162 28" />
            </svg>
            <span class="sc-xy-puck" data-el="xy-puck"></span>
            <span class="sc-xy-hint">TOUCH + DRAG</span>
          </div>

          <button type="button" class="sc-fx-card sc-fx-card--phaser ${s.activeFx === 'phaser' ? 'is-active' : ''}" data-fx-trigger="phaser">
            <span class="sc-fx-title">PHASER</span>
            <canvas class="sc-fx-viz" data-canvas="fx-phaser"></canvas>
          </button>

          <button type="button" class="sc-fx-card sc-fx-card--gate ${s.activeFx === 'gate' ? 'is-active' : ''}" data-fx-trigger="gate">
            <span class="sc-fx-title">GATE</span>
            <canvas class="sc-fx-viz" data-canvas="fx-gate"></canvas>
          </button>
        </div>

        ${this.renderBottomTransportStripHTML()}
      </div>
    `;
  }

  // =========================================================================
  // VIEW 5: STEMS — 4-Lane Real-Time Stem Isolator
  // =========================================================================
  private renderStemsView(): void {
    const s = this.engine.state;
    const deckId = s.stemsDeck;
    const deck = s.decks[deckId];
    const stems = s.stems[deckId];
    const stemOrder: StemKey[] = ['drums', 'bass', 'vocals', 'music'];

    this.viewHost.innerHTML = `
      <div class="sc-narrow-frame sc-narrow-frame--wide">
        <header class="sc-stems-head">
          <div class="sc-stems-deck-switch">
            <button type="button" class="sc-deck-pill ${deckId === 'A' ? 'is-a' : ''}" data-stems-deck="A">DECK A · ${escapeHtml(s.decks.A.title)}</button>
            <button type="button" class="sc-deck-pill ${deckId === 'B' ? 'is-b' : ''}" data-stems-deck="B">DECK B · ${escapeHtml(s.decks.B.title)}</button>
          </div>
          <span class="sc-stems-bpm">${deck.bpm.toFixed(2)} BPM</span>
        </header>

        <div class="sc-spectrum-ribbon">
          <canvas class="sc-wave-canvas" data-canvas="stems-master"></canvas>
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
                      size: 44,
                      readout: `${st.gainDb >= 0 ? '+' : ''}${st.gainDb.toFixed(1)} dB`,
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

        ${this.renderBottomTransportStripHTML()}
      </div>
    `;
  }

  // =========================================================================
  // VIEW 6: BUILDER — 16 / 32 / 64 Step Sequencer
  // =========================================================================
  private renderBuilderView(): void {
    const s = this.engine.state;
    const b = s.builder;
    const style = BUILDER_STYLES[b.styleIndex] ?? BUILDER_STYLES[0];
    const pageOffset = b.activePage * 16;
    const totalPages = b.stepCount / 16;

    this.viewHost.innerHTML = `
      <div class="sc-narrow-frame sc-narrow-frame--wide">
        <header class="sc-builder-head">
          <div class="sc-style-picker">
            <button type="button" class="sc-icon-sq" data-builder-style="-1" aria-label="Previous style">‹</button>
            <span class="sc-style-name">${style.name}</span>
            <button type="button" class="sc-icon-sq" data-builder-style="1" aria-label="Next style">›</button>
            <button type="button" class="sc-groove-btn" data-builder-rand="1">AUTO GROOVE</button>
            <button type="button" class="sc-groove-btn sc-groove-btn--drive" data-jump-view="DRIVE">PRESETS</button>
          </div>
          <div class="sc-step-counts">
            ${([16, 32, 64] as const)
              .map(
                (n) => `
              <button type="button" class="sc-step-len ${b.stepCount === n ? 'is-active' : ''}" data-builder-len="${n}">${n}</button>
            `
              )
              .join('')}
          </div>
        </header>

        ${
          totalPages > 1
            ? `<div class="sc-builder-pages">
                ${Array.from({ length: totalPages }, (_, p) => {
                  const start = p * 16 + 1;
                  const end = p * 16 + 16;
                  return `<button type="button" class="sc-page-btn ${b.activePage === p ? 'is-active' : ''}" data-builder-page="${p}">${start}–${end}</button>`;
                }).join('')}
              </div>`
            : ''
        }

        <div class="sc-seq-grid">
          <div class="sc-seq-ruler">
            <span></span>
            ${Array.from({ length: 16 }, (_, i) => {
              const num = pageOffset + i + 1;
              const show = i % 4 === 0 || i === 15;
              return `<span class="sc-ruler-n">${show ? num : ''}</span>`;
            }).join('')}
          </div>

          ${BUILDER_LANES.map((lane, laneIdx) => {
            const cells = Array.from({ length: 16 }, (_, i) => {
              const stepIdx = pageOffset + i;
              const on = (b.pattern[laneIdx]?.[stepIdx] ?? 0) > 0;
              return `
                <button type="button"
                  class="sc-step-cell ${on ? 'is-on' : ''} ${i % 4 === 0 ? 'is-bar' : ''}"
                  data-lane="${laneIdx}"
                  data-step="${stepIdx}"
                  style="--lane-col:${lane.color}"
                  aria-label="${lane.label} step ${stepIdx + 1}">
                </button>
              `;
            }).join('');
            return `
              <div class="sc-seq-row">
                <span class="sc-seq-label" style="color:${lane.color}">${lane.label}</span>
                ${cells}
              </div>
            `;
          }).join('')}
        </div>

        <div class="sc-builder-actions">
          <button type="button" class="sc-route-btn sc-route-btn--a ${b.routedToA ? 'is-active' : ''}" data-builder-route="A">
            ADD TO A ${b.routedToA ? '· ON' : ''}
          </button>
          <button type="button" class="sc-route-btn sc-route-btn--play ${b.playing ? 'is-active' : ''}" data-builder-play="1">
            ${b.playing ? 'STOP SEQ' : 'RUN SEQ'}
          </button>
          <button type="button" class="sc-route-btn sc-route-btn--b ${b.routedToB ? 'is-active' : ''}" data-builder-route="B">
            ADD TO B ${b.routedToB ? '· ON' : ''}
          </button>
        </div>

        <div class="sc-spectrum-ribbon sc-spectrum-ribbon--sm">
          <canvas class="sc-wave-canvas" data-canvas="builder-spectrum"></canvas>
        </div>
      </div>
    `;
  }

  // =========================================================================
  // VIEW 7: MIXAUTO — Visible Decisions & Safe Takeover
  // =========================================================================
  private renderMixAutoView(): void {
    const s = this.engine.state;
    const ma = s.mixAuto;
    const styles: MixAutoStyle[] = ['SMOOTH', 'ENERGY', 'CUT', 'STEM'];

    this.viewHost.innerHTML = `
      <div class="sc-mixauto-layout">
        <header class="sc-ma-head">
          <div class="sc-ma-side sc-ma-side--a">
            <span class="sc-ma-k">MIXOUT A</span>
            <strong class="sc-ma-track">${escapeHtml(s.decks.A.title)}</strong>
            <span class="sc-time" data-el="rem-A">${formatTime(s.decks.A.duration - s.decks.A.currentTime, true)}</span>
          </div>

          <div class="sc-ma-counter">
            <strong data-el="ma-bars">${ma.barsRemaining}</strong>
            <span>BARS TO TRANSITION</span>
          </div>

          <div class="sc-ma-side sc-ma-side--b">
            <span class="sc-ma-k">MIXIN B</span>
            <strong class="sc-ma-track">${escapeHtml(s.decks.B.title)}</strong>
            <span class="sc-time" data-el="rem-B">${formatTime(s.decks.B.duration - s.decks.B.currentTime, true)}</span>
          </div>
        </header>

        <section class="sc-ma-timeline-card">
          <canvas class="sc-ma-canvas" data-canvas="mixauto-blend"></canvas>
          <div class="sc-ma-markers">
            <span class="sc-ma-mark sc-ma-mark--a">MIX OUT A</span>
            <span class="sc-ma-mark sc-ma-mark--z">BLEND ZONE</span>
            <span class="sc-ma-mark sc-ma-mark--b">MIX IN B</span>
          </div>
        </section>

        <section class="sc-ma-bar">
          <div class="sc-ma-status">
            <strong class="sc-ma-ready" data-el="ma-title">${ma.active ? 'MIXAUTO ACTIVE' : 'MIXAUTO READY'}</strong>
            <span data-el="ma-sub">${escapeHtml(ma.statusText)}</span>
          </div>

          <div class="sc-ma-modes">
            ${styles
              .map(
                (st) => `
              <button type="button" class="sc-ma-mode sc-ma-mode--${st.toLowerCase()} ${ma.style === st ? 'is-active' : ''}" data-ma-style="${st}">
                ${st}
              </button>`
              )
              .join('')}
          </div>

          <button type="button" class="sc-ma-takeover ${ma.active ? 'is-live' : ''}" data-action="toggle-mixauto" data-el="ma-btn">
            ${ma.active ? 'MANUAL TAKEOVER' : 'START MIXAUTO'}
          </button>
        </section>

        <section class="sc-ma-reasons">
          <article class="sc-reason-card">
            <span class="sc-reason-k sc-reason-k--a">KEY</span>
            <span class="sc-reason-sub">Harmonic match</span>
            <strong class="sc-reason-val sc-reason-val--a">${ma.keyMatchLabel}</strong>
          </article>
          <article class="sc-reason-card">
            <span class="sc-reason-k sc-reason-k--v">PHRASE</span>
            <span class="sc-reason-sub">Aligned to</span>
            <strong class="sc-reason-val sc-reason-val--v">${ma.phraseLabel}</strong>
          </article>
          <article class="sc-reason-card">
            <span class="sc-reason-k sc-reason-k--b">ENERGY</span>
            <span class="sc-reason-sub">Energy maintained</span>
            <strong class="sc-reason-val sc-reason-val--b">${ma.energyLabel}</strong>
          </article>
        </section>
      </div>
    `;
  }

  // =========================================================================
  // VIEW 8: DRIVE — Clean Cloud Crate, Master Recorder & Preset Sync
  // =========================================================================
  private renderDriveView(): void {
    const s = this.engine.state;
    const ds = this.drive.state;
    const rec = s.recorder;
    const bStyle = BUILDER_STYLES[s.builder.styleIndex] ?? BUILDER_STYLES[0];
    const defaultMixName =
      this.draftMixName ||
      rec.lastRecordingName ||
      `Spectral_Mix_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.wav`;

    const categories: { id: DriveItemCategory; label: string }[] = [
      { id: 'ALL', label: 'ALL' },
      { id: 'TRACKS', label: 'TRACKS' },
      { id: 'RECORDINGS', label: 'MIXES' },
      { id: 'BUILDER_PRESETS', label: 'PATTERNS' },
      { id: 'SESSIONS', label: 'CUES' },
    ];

    this.viewHost.innerHTML = `
      <div class="sc-drive-layout">
        <header class="sc-drive-header">
          <div class="sc-drive-header-left">
            <span class="sc-drive-pill">CLOUD CRATE</span>
            <strong class="sc-drive-folder-title">Spectral Cockpit</strong>
            <span class="sc-drive-target-badge sc-drive-target-badge--${this.driveTargetDeck.toLowerCase()}">
              TARGET: DECK ${this.driveTargetDeck}
            </span>
          </div>

          <div class="sc-drive-header-right">
            ${
              ds.needsAuth
                ? renderGoogleSignInButtonHTML(ds.isSigningIn)
                : `
                  <span class="sc-drive-user">${escapeHtml(ds.user?.displayName || ds.user?.email || 'Drive Connected')}</span>
                  <button type="button" class="sc-drive-action-btn sc-drive-action-btn--cyan" data-drive-upload-audio="1" ${ds.isBusy ? 'disabled' : ''}>
                    + UPLOAD TRACK
                  </button>
                  <button type="button" class="sc-drive-action-btn" data-drive-refresh="1" ${ds.isLoadingFiles || ds.isBusy ? 'disabled' : ''}>
                    ${ds.isLoadingFiles ? 'SYNC…' : 'REFRESH'}
                  </button>
                  <button type="button" class="sc-drive-action-btn sc-drive-action-btn--muted" data-drive-signout="1">
                    SIGN OUT
                  </button>
                `
            }
          </div>
        </header>

        <div class="sc-drive-status-bar ${ds.errorMessage ? 'is-error' : ''}">
          <span>${escapeHtml(ds.errorMessage || ds.statusMessage)}</span>
          ${
            ds.isBusy || ds.isLoadingFiles
              ? '<span class="sc-drive-spinner">SYNCING…</span>'
              : ''
          }
        </div>

        <div class="sc-drive-grid">
          <!-- LEFT COLUMN: Cloud Crate Browser -->
          <section class="sc-drive-crate-panel">
            <div class="sc-drive-controls">
              <div class="sc-drive-filter-bar">
                <div class="sc-drive-scopes">
                  <button type="button" class="sc-scope-btn ${ds.scopeFilter === 'COCKPIT_FOLDER' ? 'is-active' : ''}" data-drive-scope="COCKPIT_FOLDER">
                    COCKPIT CRATE
                  </button>
                  <button type="button" class="sc-scope-btn ${ds.scopeFilter === 'ALL_DRIVE' ? 'is-active' : ''}" data-drive-scope="ALL_DRIVE">
                    ALL DRIVE
                  </button>
                </div>

                <div class="sc-drive-cats">
                  ${categories
                    .map(
                      (c) => `
                    <button type="button" class="sc-cat-btn ${ds.categoryFilter === c.id ? 'is-active' : ''}" data-drive-cat="${c.id}">
                      ${c.label}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>

              <div class="sc-drive-search-row">
                <input
                  type="text"
                  class="sc-drive-input"
                  data-el="drive-search-input"
                  placeholder="Search tracks, mixes, patterns, or session cues…"
                  value="${escapeHtml(ds.searchQuery)}"
                />
                <button type="button" class="sc-drive-action-btn sc-drive-action-btn--cyan" data-drive-search-btn="1" ${ds.needsAuth ? 'disabled' : ''}>
                  FIND
                </button>
              </div>
            </div>

            <div class="sc-drive-file-list">
              ${
                ds.needsAuth
                  ? `
                    <div class="sc-drive-auth-card">
                      <h3>Google Drive Cloud Crate</h3>
                      <p>
                        Sign in to load tracks directly into <strong>Deck A</strong> &amp; <strong>Deck B</strong>,
                        save recorded master WAV mixes, and sync Groove patterns &amp; hot cues across iPad and iPhone.
                      </p>
                      <div class="sc-drive-auth-cta">
                        ${renderGoogleSignInButtonHTML(ds.isSigningIn)}
                      </div>
                    </div>
                  `
                  : ds.files.length === 0
                    ? `
                      <div class="sc-drive-empty">
                        <strong>No matching files in crate</strong>
                        <span>Upload a track, record a live mix, or switch to ALL DRIVE.</span>
                      </div>
                    `
                    : ds.files.map((item) => this.renderDriveFileRowHTML(item)).join('')
              }
            </div>
          </section>

          <!-- RIGHT COLUMN: Compact Studio Recorder & Quick Cloud Save -->
          <aside class="sc-drive-studio-col">
            <!-- CARD 1: Live Master Mix Recorder -->
            <div class="sc-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k sc-studio-k--red">MASTER WAV RECORDER</span>
                <span class="sc-studio-timer ${rec.isRecording ? 'is-rec' : ''}" data-el="drive-rec-timer">
                  ${rec.isRecording ? `● ${formatTime(rec.durationSec)}` : rec.lastRecordingBlob ? `READY (${formatTime(rec.durationSec)})` : 'STANDBY'}
                </span>
              </div>
              <div class="sc-studio-row">
                <button type="button" class="sc-rec-toggle-btn ${rec.isRecording ? 'is-recording' : ''}" data-drive-rec-toggle="1">
                  ${rec.isRecording ? '■ STOP RECORDING' : '● RECORD MASTER MIX'}
                </button>
              </div>
              ${
                rec.lastRecordingUrl
                  ? `
                    <audio controls src="${rec.lastRecordingUrl}" class="sc-rec-preview"></audio>
                    <div class="sc-studio-row">
                      <input
                        type="text"
                        class="sc-drive-input"
                        data-el="mix-name-input"
                        value="${escapeHtml(defaultMixName)}"
                        placeholder="Mix_Name.wav"
                      />
                      <button type="button" class="sc-drive-action-btn sc-drive-action-btn--cyan" data-drive-upload-mix="1" ${ds.isBusy ? 'disabled' : ''}>
                        SAVE WAV
                      </button>
                    </div>
                  `
                  : ''
              }
            </div>

            <!-- CARD 2: Groove Pattern Save -->
            <div class="sc-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k sc-studio-k--violet">GROOVE PATTERN</span>
                <span class="sc-studio-badge">${escapeHtml(bStyle.name)} · ${s.builder.stepCount} ST</span>
              </div>
              <div class="sc-studio-row">
                <input
                  type="text"
                  class="sc-drive-input"
                  data-el="preset-name-input"
                  value="${escapeHtml(this.draftPresetName)}"
                  placeholder="Pattern name"
                />
                <button type="button" class="sc-drive-action-btn sc-drive-action-btn--violet" data-drive-save-preset="1" ${ds.isBusy ? 'disabled' : ''}>
                  SAVE
                </button>
              </div>
            </div>

            <!-- CARD 3: Hot Cues & Session Snapshot -->
            <div class="sc-studio-card">
              <div class="sc-studio-card-head">
                <span class="sc-studio-k sc-studio-k--cyan">SESSION &amp; HOT CUES</span>
                <span class="sc-studio-badge">${s.decks.A.key} / ${s.decks.B.key}</span>
              </div>
              <div class="sc-session-meta-grid">
                <div class="sc-session-deck-pill sc-session-deck-pill--a">
                  <strong>A · ${escapeHtml(s.decks.A.title)}</strong>
                  <span>${s.decks.A.bpm.toFixed(1)} BPM · ${s.decks.A.key}</span>
                </div>
                <div class="sc-session-deck-pill sc-session-deck-pill--b">
                  <strong>B · ${escapeHtml(s.decks.B.title)}</strong>
                  <span>${s.decks.B.bpm.toFixed(1)} BPM · ${s.decks.B.key}</span>
                </div>
              </div>
              <div class="sc-studio-row">
                <input
                  type="text"
                  class="sc-drive-input"
                  data-el="session-name-input"
                  value="${escapeHtml(this.draftSessionName)}"
                  placeholder="Session name"
                />
                <button type="button" class="sc-drive-action-btn sc-drive-action-btn--green" data-drive-save-session="1" ${ds.isBusy ? 'disabled' : ''}>
                  SYNC
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    `;
  }

  private renderDriveFileRowHTML(item: DriveFileItem): string {
    const cType = item.appProperties?.cockpitType;
    const isPreset =
      cType === 'builder_preset' || item.name.endsWith('.pattern.json');
    const isSession =
      cType === 'session_metadata' || item.name.endsWith('.session.json');
    const isRecording =
      cType === 'recording' || item.name.startsWith('Spectral_Mix_');

    let badgeLabel = 'TRACK';
    let badgeClass = 'sc-fbadge--audio';
    if (isPreset) {
      badgeLabel = `SEQ · ${item.appProperties?.steps ?? '16'}`;
      badgeClass = 'sc-fbadge--preset';
    } else if (isSession) {
      badgeLabel = 'SESSION';
      badgeClass = 'sc-fbadge--session';
    } else if (isRecording) {
      badgeLabel = 'MIX WAV';
      badgeClass = 'sc-fbadge--rec';
    }

    const sizeStr = formatBytes(item.size);
    const dateStr = item.modifiedTime
      ? new Date(item.modifiedTime).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
        })
      : '';

    return `
      <div class="sc-drive-file-row">
        <div class="sc-drive-file-info">
          <div class="sc-drive-file-top">
            <span class="sc-fbadge ${badgeClass}">${escapeHtml(badgeLabel)}</span>
            <strong class="sc-drive-file-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong>
          </div>
          <span class="sc-drive-file-sub">
            ${sizeStr ? `${sizeStr} · ` : ''}${dateStr || item.mimeType}
          </span>
        </div>

        <div class="sc-drive-file-actions">
          ${
            isPreset
              ? `<button type="button" class="sc-fbtn sc-fbtn--violet" data-drive-load-preset="${escapeHtml(item.id)}">LOAD SEQ</button>`
              : isSession
                ? `<button type="button" class="sc-fbtn sc-fbtn--green" data-drive-load-session="${escapeHtml(item.id)}">RESTORE</button>`
                : `
                  <button type="button" class="sc-fbtn sc-fbtn--a" data-drive-load-a="${escapeHtml(item.id)}">DECK A</button>
                  <button type="button" class="sc-fbtn sc-fbtn--b" data-drive-load-b="${escapeHtml(item.id)}">DECK B</button>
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
    if (!conf) {
      this.modalHost.innerHTML = '';
      return;
    }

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

  private renderMiniDualHeaderHTML(): string {
    const s = this.engine.state;
    return `
      <header class="sc-mini-header">
        <div class="sc-mini-titles">
          <span class="sc-mini-track sc-mini-track--a">${escapeHtml(s.decks.A.title)}</span>
          <span class="sc-mini-bpm" data-el="mini-bpm">${s.decks.A.bpm.toFixed(1)} <small>BPM</small></span>
          <span class="sc-mini-track sc-mini-track--b">${escapeHtml(s.decks.B.title)}</span>
        </div>
        <div class="sc-mini-waves">
          <canvas class="sc-mini-wave-canvas" data-canvas="mini-a"></canvas>
          <canvas class="sc-mini-wave-canvas" data-canvas="mini-b"></canvas>
        </div>
      </header>
    `;
  }

  private renderBottomTransportStripHTML(): string {
    return `
      <footer class="sc-bottom-strip">
        <button type="button" class="sc-pill-btn sc-pill-btn--a" data-action="cue-A">CUE A</button>
        <div class="sc-bottom-center">
          <button type="button" class="sc-icon-plain" data-action="hotcue-A" aria-label="Cue A">⏮</button>
          <button type="button" class="sc-icon-plain sc-icon-plain--lg" data-action="play-both" data-el="play-both" aria-label="Play or pause">▶</button>
          <button type="button" class="sc-icon-plain" data-action="hotcue-B" aria-label="Cue B">⏭</button>
        </div>
        <button type="button" class="sc-pill-btn sc-pill-btn--b" data-action="cue-B">CUE B</button>
      </footer>
    `;
  }

  // =========================================================================
  // GOOGLE DRIVE WORKFLOW HANDLERS
  // =========================================================================
  private async ensureSignedInForAction(): Promise<boolean> {
    if (!this.drive.state.needsAuth) return true;
    return this.drive.signIn();
  }

  private async handleUploadLocalAudioToDrive(file: File): Promise<void> {
    const ok = await this.ensureSignedInForAction();
    if (!ok) return;

    const existing = this.drive.findExistingFileByName(file.name);
    const executeUpload = async (existingFileId?: string) => {
      await this.drive.uploadMultipartFile({
        name: file.name,
        mimeType: file.type || 'audio/mpeg',
        blob: file,
        appProperties: {
          cockpitType: 'track',
        },
        existingFileId,
      });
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

    if (existing) {
      this.pendingConfirmation = {
        title: 'Overwrite Existing Groove Builder Pattern?',
        message: `The pattern preset "${existing.name}" already exists in your Spectral Cockpit folder on Google Drive. Overwrite it with the current ${payload.stepCount}-step sequence?`,
        confirmLabel: 'CONFIRM OVERWRITE',
        danger: false,
        onConfirm: async () => {
          await this.drive.saveBuilderPreset(payload, existing.id);
        },
      };
      this.renderConfirmationModal();
      return;
    }

    await this.drive.saveBuilderPreset(payload);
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

    if (existing) {
      this.pendingConfirmation = {
        title: 'Overwrite Existing Session & Hot Cues in Google Drive?',
        message: `A session snapshot named "${existing.name}" already exists in Google Drive. Overwrite it with current Deck A/B hot cues, BPM, and mixer settings?`,
        confirmLabel: 'CONFIRM OVERWRITE',
        danger: false,
        onConfirm: async () => {
          await this.drive.saveSessionSnapshot(payload, existing.id);
        },
      };
      this.renderConfirmationModal();
      return;
    }

    await this.drive.saveSessionSnapshot(payload);
  }

  private async handleLoadDriveTrackToDeck(
    fileId: string,
    deckId: DeckId
  ): Promise<void> {
    const item = this.drive.state.files.find((f) => f.id === fileId);
    if (!item) return;
    try {
      const file = await this.drive.downloadFileAsFileObject(item);
      await this.engine.loadCustomTrack(deckId, file, item.id);
      this.drive.state.errorMessage = null;
      this.drive.state.statusMessage = `Loaded "${item.name}" into Deck ${deckId} (${this.engine.state.decks[deckId].bpm.toFixed(1)} BPM).`;
    } catch (err) {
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
  private bindSharedInteractions(): void {
    const root = this.viewHost;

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
        this.setView('STEMS');
      });
    });

    // Focus deck for center mixer knobs
    root.querySelectorAll<HTMLElement>('[data-focus-deck]').forEach((el) => {
      el.addEventListener('click', () => {
        this.centerMixerFocus = el.dataset.focusDeck as DeckId;
        this.renderActiveView();
      });
    });

    // Discrete transport / deck buttons
    root.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const act = el.dataset.action!;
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
        else if (act === 'key-A') this.engine.setPitch('A', 0);
        else if (act === 'key-B') this.engine.setPitch('B', 0);
        else if (act === 'toggle-mixauto') this.engine.toggleMixAuto();
        else if (act === 'toggle-focus') {
          this.centerMixerFocus = this.centerMixerFocus === 'A' ? 'B' : 'A';
          this.renderActiveView();
        }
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

    // Jog Wheels (angular atan2 vinyl scratch + center tap play/pause)
    root.querySelectorAll<HTMLElement>('[data-jog]').forEach((el) => {
      const deckId = el.dataset.jog as DeckId;
      let lastAngle = 0;
      let totalMove = 0;
      let cx = 0;
      let cy = 0;

      const calcAngle = (e: PointerEvent) =>
        Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI);

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        const rect = el.getBoundingClientRect();
        cx = rect.left + rect.width / 2;
        cy = rect.top + rect.height / 2;
        lastAngle = calcAngle(e);
        totalMove = 0;
      });

      el.addEventListener('pointermove', (e) => {
        if (!el.hasPointerCapture(e.pointerId)) return;
        const nextAngle = calcAngle(e);
        let diff = nextAngle - lastAngle;
        if (diff > 180) diff -= 360;
        if (diff < -180) diff += 360;
        lastAngle = nextAngle;
        totalMove += Math.abs(diff);
        if (Math.abs(diff) > 0.2) {
          this.engine.rotateJog(deckId, diff);
        }
      });

      el.addEventListener('pointerup', (e) => {
        if (el.hasPointerCapture(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
        if (totalMove < 4) {
          this.engine.togglePlay(deckId);
        }
      });
    });

    // Crossfader horizontal drag (cache rect on pointerdown to avoid layout reflows on move)
    root.querySelectorAll<HTMLElement>('[data-crossfader]').forEach((track) => {
      let trackLeft = 0;
      let trackWidth = 1;
      const applyXf = (clientX: number) => {
        const norm = (clientX - trackLeft) / trackWidth;
        this.engine.setCrossfader(norm, true);
      };
      track.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        track.setPointerCapture(e.pointerId);
        const rect = track.getBoundingClientRect();
        trackLeft = rect.left;
        trackWidth = Math.max(1, rect.width);
        applyXf(e.clientX);
      });
      track.addEventListener('pointermove', (e) => {
        if (track.hasPointerCapture(e.pointerId)) applyXf(e.clientX);
      });
    });

    // Vertical Tempo pitch faders
    root.querySelectorAll<HTMLElement>('[data-pitch-deck]').forEach((track) => {
      const deckId = track.dataset.pitchDeck as DeckId;
      let trackTop = 0;
      let trackHeight = 1;
      const applyPitch = (clientY: number) => {
        const norm = Math.max(0, Math.min(1, (clientY - trackTop) / trackHeight));
        const pct = (norm - 0.5) * 24;
        this.engine.setPitch(deckId, pct);
      };
      track.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        track.setPointerCapture(e.pointerId);
        const rect = track.getBoundingClientRect();
        trackTop = rect.top;
        trackHeight = Math.max(1, rect.height);
        applyPitch(e.clientY);
      });
      track.addEventListener('pointermove', (e) => {
        if (track.hasPointerCapture(e.pointerId)) applyPitch(e.clientY);
      });
      track.addEventListener('dblclick', () => this.engine.setPitch(deckId, 0));
    });

    // Vertical Channel Volume faders
    root.querySelectorAll<HTMLElement>('[data-vol-deck]').forEach((lane) => {
      const deckId = lane.dataset.volDeck as DeckId;
      let laneTop = 0;
      let laneHeight = 1;
      const applyVol = (clientY: number) => {
        const norm = 1 - Math.max(0, Math.min(1, (clientY - laneTop) / laneHeight));
        this.engine.setDeckVolume(deckId, norm * 1.15);
      };
      lane.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        lane.setPointerCapture(e.pointerId);
        const rect = lane.getBoundingClientRect();
        laneTop = rect.top;
        laneHeight = Math.max(1, rect.height);
        applyVol(e.clientY);
      });
      lane.addEventListener('pointermove', (e) => {
        if (lane.hasPointerCapture(e.pointerId)) applyVol(e.clientY);
      });
    });

    // Horizontal Waveform Needle-Drop Scrubbing
    root.querySelectorAll<HTMLElement>('[data-scrub-deck]').forEach((strip) => {
      const deckId = strip.dataset.scrubDeck as DeckId;
      let stripLeft = 0;
      let stripWidth = 1;
      const scrub = (clientX: number) => {
        const norm = (clientX - stripLeft) / stripWidth;
        this.engine.needleDrop(deckId, norm);
      };
      strip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        strip.setPointerCapture(e.pointerId);
        const rect = strip.getBoundingClientRect();
        stripLeft = rect.left;
        stripWidth = Math.max(1, rect.width);
        scrub(e.clientX);
      });
      strip.addEventListener('pointermove', (e) => {
        if (strip.hasPointerCapture(e.pointerId)) scrub(e.clientX);
      });
    });

    // Vertical WAVE/FLOW Scrubbing (Left half = A, Right half = B)
    const vscrub = root.querySelector<HTMLElement>('[data-vscrub]');
    if (vscrub) {
      let activeDeck: DeckId = 'A';
      let lastY = 0;
      vscrub.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        vscrub.setPointerCapture(e.pointerId);
        const rect = vscrub.getBoundingClientRect();
        activeDeck = e.clientX - rect.left < rect.width / 2 ? 'A' : 'B';
        lastY = e.clientY;
      });
      vscrub.addEventListener('pointermove', (e) => {
        if (!vscrub.hasPointerCapture(e.pointerId)) return;
        const dy = e.clientY - lastY;
        lastY = e.clientY;
        this.engine.rotateJog(activeDeck, dy * 1.8);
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
      let padLeft = 0;
      let padTop = 0;
      let padWidth = 1;
      let padHeight = 1;
      const updateXY = (clientX: number, clientY: number, active: boolean) => {
        const x = (clientX - padLeft) / padWidth;
        const y = 1 - (clientY - padTop) / padHeight;
        this.engine.setXYPad(x, y, active);
      };
      xyPad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        xyPad.setPointerCapture(e.pointerId);
        const rect = xyPad.getBoundingClientRect();
        padLeft = rect.left;
        padTop = rect.top;
        padWidth = Math.max(1, rect.width);
        padHeight = Math.max(1, rect.height);
        updateXY(e.clientX, e.clientY, true);
      });
      xyPad.addEventListener('pointermove', (e) => {
        if (xyPad.hasPointerCapture(e.pointerId)) {
          updateXY(e.clientX, e.clientY, true);
        }
      });
      xyPad.addEventListener('pointerup', (e) => {
        if (xyPad.hasPointerCapture(e.pointerId)) {
          xyPad.releasePointerCapture(e.pointerId);
        }
        const cur = this.engine.state.xyPad;
        this.engine.setXYPad(cur.x, cur.y, false);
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
    root.querySelectorAll<HTMLElement>('[data-lane][data-step]').forEach((cell) => {
      cell.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const lane = Number(cell.dataset.lane);
        const step = Number(cell.dataset.step);
        this.engine.toggleBuilderStep(lane, step);
        const on = (this.engine.state.builder.pattern[lane]?.[step] ?? 0) > 0;
        cell.classList.toggle('is-on', on);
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
  }

  private readKnobRawValue(id: string): number {
    const s = this.engine.state;
    if (id.startsWith('eq-low-')) return s.decks[id.slice(-1) as DeckId].eqLow;
    if (id.startsWith('eq-mid-')) return s.decks[id.slice(-1) as DeckId].eqMid;
    if (id.startsWith('eq-high-')) return s.decks[id.slice(-1) as DeckId].eqHigh;
    if (id.startsWith('filter-')) return s.decks[id.slice(-1) as DeckId].filter;
    if (id.startsWith('gain-')) return s.decks[id.slice(-1) as DeckId].gainDb;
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

    // Sidebar telemetry (diff-checked)
    const masterBpmStr = (dA.isPlaying ? dA.bpm : dB.isPlaying ? dB.bpm : dA.bpm).toFixed(1);
    if (this.textCache.get('__master_bpm') !== masterBpmStr) {
      this.textCache.set('__master_bpm', masterBpmStr);
      this.masterBpmEl.textContent = masterBpmStr;
    }
    if (this.classCache.get('__clip') !== s.clipping) {
      this.classCache.set('__clip', s.clipping);
      this.clipBadgeEl.classList.toggle('is-clip', s.clipping);
    }

    if (this.classCache.get('__rec') !== s.recorder.isRecording) {
      this.classCache.set('__rec', s.recorder.isRecording);
      this.topRecBtnEl.classList.toggle('is-recording', s.recorder.isRecording);
    }
    const recText = s.recorder.isRecording
      ? formatTime(s.recorder.durationSec)
      : 'REC';
    if (this.textCache.get('__rec_label') !== recText) {
      this.textCache.set('__rec_label', recText);
      this.topRecLabelEl.textContent = recText;
    }

    if (this.activeView === 'DRIVE' && s.recorder.isRecording) {
      this.setText('drive-rec-timer', `● ${formatTime(s.recorder.durationSec)}`);
    }

    // Cached text updates
    this.setText('title-A', dA.title);
    this.setText('title-B', dB.title);
    this.setText('bpm-A', dA.bpm.toFixed(this.activeView === 'WAVE' ? 1 : 2));
    this.setText('bpm-B', dB.bpm.toFixed(this.activeView === 'WAVE' ? 1 : 2));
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
    this.setText('riser-pct', `${s.riserIntensity.toFixed(1)}%`);
    this.setText('ma-bars', String(s.mixAuto.barsRemaining));
    this.setText('ma-title', s.mixAuto.active ? 'MIXAUTO ACTIVE' : 'MIXAUTO READY');
    this.setText('ma-sub', s.mixAuto.statusText);

    // Cached class toggles
    this.toggleClass('play-A', 'is-playing', dA.isPlaying);
    this.toggleClass('play-B', 'is-playing', dB.isPlaying);
    this.toggleClass('sync-A', 'is-active', dA.isSync);
    this.toggleClass('sync-B', 'is-active', dB.isSync);
    this.toggleClass('loop-btn-A', 'is-active', dA.loopBeats > 0);
    this.toggleClass('loop-btn-B', 'is-active', dB.loopBeats > 0);

    const anyPlay = dA.isPlaying || dB.isPlaying;
    this.setText('play-both', anyPlay ? '❚❚' : '▶');
    this.toggleClass('play-both', 'is-playing', anyPlay);

    this.setText('ma-btn', s.mixAuto.active ? 'MANUAL TAKEOVER' : 'START MIXAUTO');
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

    // Update cached rotary knobs (only mutate DOM when value actually changed)
    const arcLen = 2 * Math.PI * 23 * 0.75;
    for (let i = 0; i < this.knobList.length; i++) {
      const k = this.knobList[i];
      const raw = this.readKnobRawValue(k.id);
      let norm = 0.5;
      if (k.id.startsWith('filter-')) norm = raw;
      else if (k.id.startsWith('stem-')) norm = (raw + 24) / 30;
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
        if (k.valEl && k.id.startsWith('stem-')) {
          k.valEl.textContent = `${raw >= 0 ? '+' : ''}${raw.toFixed(1)} dB`;
        }
      }
    }

    // FX XY Pad & active states
    if (this.activeView === 'FX') {
      this.setStyleProp('xy-puck', 'left', `${(s.xyPad.x * 100).toFixed(1)}%`);
      this.setStyleProp('xy-puck', 'top', `${((1 - s.xyPad.y) * 100).toFixed(1)}%`);
      this.toggleClass('xy-puck', 'is-active', s.xyPad.active);

      const curve = this.elMap.get('xy-curve') as SVGPathElement | undefined;
      if (curve) {
        const px = 10 + s.xyPad.x * 160;
        const py = 10 + (1 - s.xyPad.y) * 90;
        const dStr = `M 6 98 Q ${(px * 0.55).toFixed(1)} ${(py + 18).toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)}`;
        if (this.styleCache.get('xy-curve-d') !== dStr) {
          this.styleCache.set('xy-curve-d', dStr);
          curve.setAttribute('d', dStr);
        }
      }
    }

    // Builder playhead highlight (O(1) step delta swap)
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
    }

    // Update LED Ladder VU Meters (only touches DOM when lit segment count changes)
    this.updateLedLadder('ctrl-A1', dA.vuLevel);
    this.updateLedLadder('ctrl-A2', dA.vuLevel * 0.88);
    this.updateLedLadder('ctrl-B1', dB.vuLevel);
    this.updateLedLadder('ctrl-B2', dB.vuLevel * 0.88);
    this.updateLedLadder('mix-A', dA.vuLevel);
    this.updateLedLadder('mix-B', dB.vuLevel);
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
  // 120 FPS CANVAS RENDERERS (Zero Layout Thrashing, Pre-cached Gradients)
  // =========================================================================
  private paintAllVisibleCanvases(): void {
    const s = this.engine.state;
    for (let i = 0; i < this.canvasList.length; i++) {
      const item = this.canvasList[i];
      if (item.w <= 10 || item.h <= 10) {
        this.syncCanvasMetrics(item);
      }
      const { key, ctx, w, h, spectrumGrad } = item;
      ctx.clearRect(0, 0, w, h);

      if (key === 'ctrl-wave-a') {
        this.drawHorizontalSpectralWave(ctx, w, h, s.decks.A, spectrumGrad);
      } else if (key === 'ctrl-wave-b') {
        this.drawHorizontalSpectralWave(ctx, w, h, s.decks.B, spectrumGrad);
      } else if (key === 'mini-a') {
        this.drawHorizontalSpectralWave(ctx, w, h, s.decks.A, null, '#4ED8EB');
      } else if (key === 'mini-b') {
        this.drawHorizontalSpectralWave(ctx, w, h, s.decks.B, null, '#FF865C');
      } else if (key === 'flow-vertical') {
        this.drawVerticalFlowWaves(ctx, w, h, s.decks.A, s.decks.B);
      } else if (key === 'stems-master' || key === 'builder-spectrum') {
        const targetDeck =
          key === 'stems-master' ? s.decks[s.stemsDeck] : s.decks.A;
        this.drawHorizontalSpectralWave(ctx, w, h, targetDeck, spectrumGrad);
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
      } else if (key === 'mixauto-blend') {
        this.drawMixAutoTimeline(ctx, w, h);
      }
    }
  }

  private drawHorizontalSpectralWave(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deck: DeckRuntimeState,
    spectrumGrad: CanvasGradient | null,
    monoColor?: string
  ): void {
    const midY = h * 0.5;
    const bins = deck.waveformBins;
    const len = bins.length;
    const progress = deck.duration > 0 ? deck.currentTime / deck.duration : 0;

    // Beat grid markers (single batched path)
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    const gridCount = 16;
    const cellW = w / gridCount;
    const phasePx = ((progress * 16) % 1) * cellW;
    ctx.beginPath();
    for (let g = 0; g <= gridCount; g++) {
      const gx = g * cellW - phasePx;
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
    }
    ctx.stroke();

    ctx.fillStyle = spectrumGrad ?? monoColor ?? '#4ED8EB';

    const bars = Math.min(180, Math.max(48, (w / 3.2) | 0));
    const stepW = w / bars;
    const barW = Math.max(1.2, stepW - 1.1);
    const span = 0.3;
    const scaleY = h * 0.44;

    for (let i = 0; i < bars; i++) {
      const rel = i / bars - 0.5;
      const samplePos = (progress + rel * span + 10) % 1;
      const idx = ((samplePos * len) | 0) % len;
      const amp = (bins[idx]?.peak ?? 0.2) * scaleY;
      ctx.fillRect(i * stepW, midY - amp, barW, amp * 2);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(0, midY - 0.5, w, 1);
  }

  private drawVerticalFlowWaves(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    deckA: DeckRuntimeState,
    deckB: DeckRuntimeState
  ): void {
    const centerX = w * 0.5;
    const centerY = h * 0.5;
    const leftX = w * 0.28;
    const rightX = w * 0.72;
    const maxAmp = w * 0.17;

    const barSpacing = h / 5;
    const baseBarA = Math.floor((deckA.currentTime * deckA.bpm) / 240) + 33;
    const fracOffset = (((deckA.currentTime * deckA.bpm) / 240) % 1) * barSpacing;

    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(180,188,204,0.45)';

    for (let b = -2; b <= 3; b++) {
      const y = centerY + b * barSpacing - fracOffset;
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

    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.moveTo(centerX, 0);
    ctx.lineTo(centerX, h);
    ctx.stroke();

    const rows = Math.min(150, Math.max(64, (h / 3.2) | 0));
    const rowH = h / rows;
    const barH = Math.max(1.3, rowH - 1.1);

    const drawVWave = (
      deck: DeckRuntimeState,
      axisX: number,
      coreColor: string,
      glowColor: string
    ) => {
      const prog = deck.duration > 0 ? deck.currentTime / deck.duration : 0;
      const bins = deck.waveformBins;
      const len = bins.length;

      ctx.fillStyle = glowColor;
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const amp = (bin?.peak ?? 0.2) * maxAmp;
        ctx.fillRect(axisX - amp, i * rowH, amp * 2, barH);
      }

      ctx.fillStyle = coreColor;
      for (let i = 0; i < rows; i++) {
        const rel = i / rows - 0.5;
        const pos = (prog + rel * 0.25 + 10) % 1;
        const bin = bins[((pos * len) | 0) % len];
        const innerAmp = (bin?.low ?? 0.2) * maxAmp * 0.58;
        ctx.fillRect(axisX - innerAmp, i * rowH, innerAmp * 2, barH);
      }
    };

    drawVWave(deckA, leftX, '#B9F4FC', 'rgba(78, 216, 235, 0.72)');
    drawVWave(deckB, rightX, '#FFD3C2', 'rgba(255, 134, 92, 0.76)');

    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(26, centerY);
    ctx.lineTo(w - 26, centerY);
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
    const bars = Math.min(140, Math.max(40, (w / 3.2) | 0));
    const stepW = w / bars;
    const barW = Math.max(1.3, stepW - 1.2);
    const scaleY = h * 0.44;

    ctx.fillStyle = muted ? 'rgba(120,126,138,0.28)' : color;
    for (let i = 0; i < bars; i++) {
      const pos = (prog + (i / bars - 0.5) * 0.35 + 10) % 1;
      const bin = bins[((pos * len) | 0) % len];
      let val = bin?.peak ?? 0.2;
      if (stemKey === 'bass') val = bin?.low ?? 0.2;
      else if (stemKey === 'drums') val = (bin?.low ?? 0.2) * 0.65 + (bin?.high ?? 0.2) * 0.35;
      else if (stemKey === 'vocals') val = bin?.mid ?? 0.2;
      else val = bin?.high ?? 0.2;

      const amp = val * scaleY;
      ctx.fillRect(i * stepW, midY - amp, barW, amp * 2);
    }
  }

  private drawFxRiser(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    intensity: number,
    active: boolean
  ): void {
    const t = performance.now() * 0.004;
    const bars = 24;
    const bw = w / bars;
    ctx.fillStyle = active ? '#73E9F8' : '#4ED8EB';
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
    const t = (performance.now() * 0.0012) % 1;
    const cx = w * 0.36;
    const cy = h * 0.56;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 6; i++) {
      const r = 8 + i * 9 + (active ? t * 9 : 0);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = active
        ? `rgba(78, 216, 235, ${Math.max(0.08, 0.75 - i * 0.11)})`
        : `rgba(210, 216, 228, ${Math.max(0.08, 0.45 - i * 0.07)})`;
      ctx.stroke();
    }
    ctx.fillStyle = active ? 'rgba(78,216,235,0.55)' : 'rgba(180,186,198,0.28)';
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
      ctx.strokeStyle = active
        ? `rgba(186, 152, 255, ${0.85 - layer * 0.16})`
        : `rgba(167, 134, 248, ${0.55 - layer * 0.1})`;
      ctx.stroke();
    }
  }

  private drawFxGate(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean
  ): void {
    const t = Math.floor(performance.now() / 130);
    const cols = 8;
    const cw = (w - 16) / cols;
    for (let i = 0; i < cols; i++) {
      const open = i % 2 === 0 || (active && (i + t) % 3 === 0);
      const bh = open ? h * 0.66 : h * 0.24;
      ctx.fillStyle =
        active && open
          ? '#4ED8EB'
          : open
            ? 'rgba(200,206,218,0.34)'
            : 'rgba(200,206,218,0.12)';
      ctx.fillRect(8 + i * cw + 2, h - bh - 6, Math.max(4, cw - 5), bh);
    }
  }

  private drawMixAutoTimeline(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const midY = h * 0.54;

    const blendX1 = w * 0.28;
    const blendX2 = w * 0.72;

    const zoneGrad = ctx.createLinearGradient(blendX1, 0, blendX2, 0);
    zoneGrad.addColorStop(0, 'rgba(78, 216, 235, 0.14)');
    zoneGrad.addColorStop(0.5, 'rgba(167, 134, 248, 0.16)');
    zoneGrad.addColorStop(1, 'rgba(255, 134, 92, 0.14)');
    ctx.fillStyle = zoneGrad;
    ctx.fillRect(blendX1, 14, blendX2 - blendX1, h - 24);

    const bars = Math.min(180, Math.max(80, (w / 3.4) | 0));
    const bw = w / bars;
    const barW = Math.max(1.4, bw - 1.3);
    for (let i = 0; i < bars; i++) {
      const x = i * bw;
      const binA = dA.waveformBins[i % dA.waveformBins.length];
      const binB = dB.waveformBins[i % dB.waveformBins.length];

      let color = '#4ED8EB';
      let amp = (binA?.peak ?? 0.3) * (h * 0.34);

      if (x >= blendX1 && x <= blendX2) {
        const blendT = (x - blendX1) / (blendX2 - blendX1);
        color = blendT < 0.38 ? '#4ED8EB' : blendT < 0.62 ? '#A786F8' : '#FF865C';
        const mixPeak =
          (binA?.peak ?? 0.3) * (1 - blendT) + (binB?.peak ?? 0.3) * blendT;
        amp = mixPeak * (h * 0.38);
      } else if (x > blendX2) {
        color = '#FF865C';
        amp = (binB?.peak ?? 0.3) * (h * 0.34);
      }

      ctx.fillStyle = color;
      ctx.fillRect(x, midY - amp, barW, amp * 2);
    }

    const drawPin = (px: number, col: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 16);
      ctx.lineTo(px, h - 10);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, 16, 4.5, 0, Math.PI * 2);
      ctx.fill();
    };

    drawPin(blendX1, '#4ED8EB');
    drawPin(blendX2, '#FF865C');

    if (s.mixAuto.active) {
      const curX = blendX1 + s.mixAuto.progress * (blendX2 - blendX1);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(curX, 10);
      ctx.lineTo(curX, h - 8);
      ctx.stroke();
    }
  }
}

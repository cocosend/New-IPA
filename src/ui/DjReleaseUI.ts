import { DjReleaseEngine } from '../audio/DjReleaseEngine';
import { LocalCrateService } from '../services/localCrateService';
import { MidiService } from '../services/midiService';
import {
  ActiveFxName,
  DeckId,
  DeckRuntimeState,
  DjEngineState,
  MixAutoStyle,
} from '../types';
import {
  HARDWARE_SKINS,
  HardwareSkinId,
  HardwareSkinSpec,
  JogRingRenderer,
  buildStaticPlatterSheenSvg,
  buildVinylPlatterSvg,
  getSkinSpec,
  loadSavedSkin,
  saveSkin,
} from './jogPlatterEngine';

type DeckFocusMode = 'AB' | 'A' | 'B';
type StripTab = 'AUTOMIX' | 'MIXER' | 'LOOPS' | 'CUES_FX';

const AUTOMIX_STYLES: Array<{ id: MixAutoStyle; label: string }> = [
  { id: 'BASS_SWAP', label: 'Бас-свап' },
  { id: 'SMOOTH', label: 'Плавно' },
  { id: 'FILTER_SWEEP', label: 'Фильтр' },
  { id: 'ECHO_OUT', label: 'Эхо' },
  { id: 'ENERGY', label: 'Драйв' },
];

const LOOP_BEATS = [0.25, 0.5, 1, 2, 4, 8] as const;

const FX_BUTTONS: Array<{ id: Exclude<ActiveFxName, null>; label: string }> = [
  { id: 'echo', label: 'ECHO' },
  { id: 'flanger', label: 'FLANGER' },
  { id: 'phaser', label: 'PHASER' },
  { id: 'crush', label: 'CRUSH' },
  { id: 'gate', label: 'GATE' },
  { id: 'riser', label: 'RISER' },
];

function formatTime(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatLoopLabel(beats: number): string {
  if (beats === 0.25) return '¼';
  if (beats === 0.5) return '½';
  return String(beats);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface JogPointerState {
  pointerId: number;
  cx: number;
  cy: number;
  lastAngleDeg: number;
  lastTimeMs: number;
  mode: 'vinyl' | 'rim';
}

export class DjReleaseUI {
  private engine: DjReleaseEngine;
  private crate: LocalCrateService;
  private midi: MidiService;
  private root: HTMLElement;

  private activeSkinId: HardwareSkinId = loadSavedSkin();
  private activeSkin: HardwareSkinSpec = getSkinSpec(this.activeSkinId);
  private skinPopoverOpen = false;
  private trackSheetDeck: DeckId | null = null;
  private toastTimer: number | null = null;

  private rafId = 0;
  private disposed = false;
  private unsubscribeEngine: (() => void) | null = null;
  private unsubscribeCrate: (() => void) | null = null;

  private jogRenderers: Record<DeckId, JogRingRenderer | null> = { A: null, B: null };
  private jogPlatterEls: Record<DeckId, HTMLElement | null> = { A: null, B: null };
  private jogPointers: Record<DeckId, JogPointerState | null> = { A: null, B: null };
  private lastJogAngleApplied: Record<DeckId, number> = { A: -999, B: -999 };
  private lastTapHubMs: Record<DeckId, number> = { A: 0, B: 0 };

  private textCache = new Map<string, string>();
  private styleCache = new Map<string, string>();
  private classCache = new Map<string, boolean>();
  private domRefs = new Map<string, HTMLElement>();

  private fileInputA!: HTMLInputElement;
  private fileInputB!: HTMLInputElement;

  constructor(engine: DjReleaseEngine) {
    this.engine = engine;
    this.crate = new LocalCrateService();
    this.root = document.getElementById('root') ?? document.body;

    this.midi = new MidiService({
      onControlTarget: (target, norm, rawByte) => this.handleMidiControl(target, norm, rawByte),
      onNoteOn: (note) => this.handleMidiNote(note),
      onNoteOff: () => {},
      onStateChange: () => this.syncMidiBadge(),
    });

    this.applySkinToDocument(this.activeSkinId);
    this.mountShell();
    this.cacheDomElements();
    this.bindEvents();
    this.syncPlatterArtwork();
    this.syncAllUiFromState(this.engine.state);

    this.unsubscribeEngine = this.engine.subscribe((state) => {
      this.syncAllUiFromState(state);
    });
    this.unsubscribeCrate = this.crate.subscribe(() => {
      if (this.trackSheetDeck) {
        this.renderTrackSheetLists();
      }
    });

    this.startFrameLoop();
  }

  private applySkinToDocument(skinId: HardwareSkinId): void {
    this.activeSkinId = skinId;
    this.activeSkin = getSkinSpec(skinId);
    saveSkin(skinId);
    document.documentElement.dataset.skin = skinId;
    document.documentElement.classList.toggle('dark', this.activeSkin.isDark);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', this.activeSkin.swatchBg);
    }
  }

  private mountShell(): void {
    const fileAccept =
      '.wav,.wave,.mp3,.flac,.m4a,.aac,.ogg,.aiff,.opus,audio/wav,audio/x-wav,audio/mpeg,audio/flac,audio/mp4,audio/*';

    this.root.innerHTML = `
      <div class="dj-app" data-focus="AB" data-strip="AUTOMIX">
        <input id="dj-file-a" type="file" accept="${fileAccept}" hidden />
        <input id="dj-file-b" type="file" accept="${fileAccept}" hidden />

        <header class="dj-topbar">
          <div class="dj-brand">
            <span class="dj-brand-dot" id="ref-audio-dot"></span>
            <span class="dj-brand-name">ARTSS DJ</span>
          </div>

          <div class="dj-seg" role="tablist" aria-label="Режим дек">
            <button type="button" class="dj-seg-btn" data-action="focus-mode" data-mode="A" id="ref-focus-A">A</button>
            <button type="button" class="dj-seg-btn is-active" data-action="focus-mode" data-mode="AB" id="ref-focus-AB">A · B</button>
            <button type="button" class="dj-seg-btn" data-action="focus-mode" data-mode="B" id="ref-focus-B">B</button>
          </div>

          <div class="dj-top-actions">
            <button type="button" class="dj-icon-btn" data-action="toggle-rec" id="ref-rec-btn" title="Запись микса WAV">
              <span class="dj-rec-dot"></span>
              <span id="ref-rec-label">REC</span>
            </button>
            <button type="button" class="dj-icon-btn" data-action="toggle-skins" id="ref-skin-btn" title="Скины">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9"/>
                <circle cx="12" cy="12" r="3"/>
                <line x1="12" y1="3" x2="12" y2="6"/>
              </svg>
              <span class="dj-hide-xs" id="ref-skin-name">${this.activeSkin.shortName}</span>
            </button>
            <button type="button" class="dj-icon-btn dj-midi-btn" data-action="connect-midi" id="ref-midi-btn" title="USB MIDI контроллер">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9"/>
                <circle cx="9" cy="10" r="1.2" fill="currentColor"/>
                <circle cx="15" cy="10" r="1.2" fill="currentColor"/>
                <circle cx="12" cy="15" r="1.2" fill="currentColor"/>
              </svg>
            </button>
          </div>
        </header>

        <main class="dj-workspace">
          ${this.renderDeckCardHtml('A')}

          <section class="dj-desktop-center" aria-label="Микшер">
            <div class="dj-desk-automix-card">
              <div class="dj-desk-section-head">
                <span class="dj-section-label">АВТОСВОДКА</span>
                <span class="dj-harmony-badge" id="ref-desk-harmony">8A → 9A</span>
              </div>
              <button type="button" class="dj-automix-hero" data-action="toggle-automix" id="ref-desk-automix-btn">
                <span class="dj-automix-progress" id="ref-desk-automix-prog"></span>
                <span class="dj-automix-hero-inner">
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/>
                    <path d="m18 2 4 4-4 4"/>
                    <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/>
                    <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/>
                    <path d="m18 14 4 4-4 4"/>
                  </svg>
                  <span id="ref-desk-automix-label">АВТОСВОДКА A → B</span>
                </span>
              </button>
              <div class="dj-desk-automix-sub">
                <button type="button" class="dj-chip-btn" data-action="toggle-autoset" id="ref-desk-autoset">АВТО-СЕТ 10</button>
                <div class="dj-bars-group">
                  <button type="button" class="dj-bar-chip" data-action="automix-bars" data-bars="4" id="ref-desk-bar-4">4</button>
                  <button type="button" class="dj-bar-chip is-active" data-action="automix-bars" data-bars="8" id="ref-desk-bar-8">8</button>
                  <button type="button" class="dj-bar-chip" data-action="automix-bars" data-bars="16" id="ref-desk-bar-16">16</button>
                </div>
              </div>
              <div class="dj-style-pills">
                ${AUTOMIX_STYLES.map(
                  (s) =>
                    `<button type="button" class="dj-style-chip" data-action="automix-style" data-style="${s.id}" id="ref-desk-style-${s.id}">${s.label}</button>`
                ).join('')}
              </div>
            </div>

            <div class="dj-desk-faders">
              <div class="dj-vslider-col">
                <span class="dj-col-tag dj-tag-a">CH A</span>
                <div class="dj-vtrack-wrap">
                  <div class="dj-vu-bar"><div class="dj-vu-fill dj-vu-a" id="ref-desk-vu-A"></div></div>
                  <div class="dj-vslider" data-vslider="vol-A" id="ref-desk-vol-A">
                    <div class="dj-vslider-fill dj-fill-a" id="ref-desk-volfill-A"></div>
                    <div class="dj-vslider-thumb" id="ref-desk-volthumb-A"></div>
                  </div>
                </div>
                <span class="dj-col-val" id="ref-desk-volval-A">100%</span>
              </div>

              <div class="dj-vslider-col dj-master-vu-col">
                <span class="dj-col-tag">MST</span>
                <div class="dj-stereo-vu">
                  <div class="dj-vu-bar dj-vu-tall"><div class="dj-vu-fill dj-vu-mst" id="ref-desk-vu-L"></div></div>
                  <div class="dj-vu-bar dj-vu-tall"><div class="dj-vu-fill dj-vu-mst" id="ref-desk-vu-R"></div></div>
                </div>
                <button type="button" class="dj-swap-mini" data-action="bass-swap" title="Мгновенный обмен баса">BASS</button>
              </div>

              <div class="dj-vslider-col">
                <span class="dj-col-tag dj-tag-b">CH B</span>
                <div class="dj-vtrack-wrap">
                  <div class="dj-vslider" data-vslider="vol-B" id="ref-desk-vol-B">
                    <div class="dj-vslider-fill dj-fill-b" id="ref-desk-volfill-B"></div>
                    <div class="dj-vslider-thumb" id="ref-desk-volthumb-B"></div>
                  </div>
                  <div class="dj-vu-bar"><div class="dj-vu-fill dj-vu-b" id="ref-desk-vu-B"></div></div>
                </div>
                <span class="dj-col-val" id="ref-desk-volval-B">100%</span>
              </div>
            </div>

            <div class="dj-desk-filters">
              <div class="dj-hparam">
                <div class="dj-hparam-head">
                  <span class="dj-tag-a">FLT A</span>
                  <span id="ref-desk-fltval-A">FLAT</span>
                </div>
                <input type="range" class="dj-range dj-range-a" min="0" max="100" value="50" data-range="filter-A" id="ref-desk-flt-A" aria-label="Фильтр деки A" />
              </div>
              <div class="dj-hparam">
                <div class="dj-hparam-head">
                  <span class="dj-tag-b">FLT B</span>
                  <span id="ref-desk-fltval-B">FLAT</span>
                </div>
                <input type="range" class="dj-range dj-range-b" min="0" max="100" value="50" data-range="filter-B" id="ref-desk-flt-B" aria-label="Фильтр деки B" />
              </div>
            </div>
          </section>

          ${this.renderDeckCardHtml('B')}
        </main>

        <section class="dj-strip" aria-label="Управление сведением">
          <div class="dj-strip-tabs" role="tablist">
            <button type="button" class="dj-strip-tab is-active" data-action="strip-tab" data-tab="AUTOMIX" id="ref-tab-AUTOMIX">СВОДКА</button>
            <button type="button" class="dj-strip-tab" data-action="strip-tab" data-tab="MIXER" id="ref-tab-MIXER">EQ · ФИЛЬТР</button>
            <button type="button" class="dj-strip-tab" data-action="strip-tab" data-tab="LOOPS" id="ref-tab-LOOPS">ЛУПЫ</button>
            <button type="button" class="dj-strip-tab" data-action="strip-tab" data-tab="CUES_FX" id="ref-tab-CUES_FX">CUES · FX</button>
          </div>

          <div class="dj-strip-body">
            <div class="dj-pane is-active" data-pane="AUTOMIX" id="ref-pane-AUTOMIX">
              <div class="dj-automix-row-top">
                <button type="button" class="dj-automix-hero" data-action="toggle-automix" id="ref-automix-btn">
                  <span class="dj-automix-progress" id="ref-automix-prog"></span>
                  <span class="dj-automix-hero-inner">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/>
                      <path d="m18 2 4 4-4 4"/>
                      <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/>
                      <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/>
                      <path d="m18 14 4 4-4 4"/>
                    </svg>
                    <span id="ref-automix-label">АВТОСВОДКА A → B</span>
                  </span>
                </button>
                <button type="button" class="dj-chip-btn dj-autoset-btn" data-action="toggle-autoset" id="ref-autoset-btn">АВТО-СЕТ</button>
                <div class="dj-bars-group">
                  <button type="button" class="dj-bar-chip" data-action="automix-bars" data-bars="4" id="ref-bar-4">4</button>
                  <button type="button" class="dj-bar-chip is-active" data-action="automix-bars" data-bars="8" id="ref-bar-8">8</button>
                  <button type="button" class="dj-bar-chip" data-action="automix-bars" data-bars="16" id="ref-bar-16">16</button>
                </div>
              </div>
              <div class="dj-automix-row-bottom">
                <div class="dj-style-pills">
                  ${AUTOMIX_STYLES.map(
                    (s) =>
                      `<button type="button" class="dj-style-chip" data-action="automix-style" data-style="${s.id}" id="ref-style-${s.id}">${s.label}</button>`
                  ).join('')}
                </div>
                <span class="dj-automix-status" id="ref-automix-status">Готов к идеальному сведению</span>
              </div>
            </div>

            <div class="dj-pane" data-pane="MIXER" id="ref-pane-MIXER">
              <div class="dj-mixer-grid">
                ${this.renderDeckEqColumnHtml('A')}
                <div class="dj-mixer-mid-action">
                  <button type="button" class="dj-swap-btn" data-action="bass-swap">BASS<br/>SWAP</button>
                  <button type="button" class="dj-reset-eq-btn" data-action="reset-eq">СБРОС</button>
                </div>
                ${this.renderDeckEqColumnHtml('B')}
              </div>
            </div>

            <div class="dj-pane" data-pane="LOOPS" id="ref-pane-LOOPS">
              <div class="dj-loops-dual">
                ${this.renderDeckLoopsHtml('A')}
                ${this.renderDeckLoopsHtml('B')}
              </div>
            </div>

            <div class="dj-pane" data-pane="CUES_FX" id="ref-pane-CUES_FX">
              <div class="dj-cues-fx-grid">
                <div class="dj-cues-pair">
                  <div class="dj-cue-bank">
                    <span class="dj-mini-tag dj-tag-a">CUES A</span>
                    <div class="dj-cue-row">
                      ${[0, 1, 2, 3]
                        .map(
                          (slot) =>
                            `<button type="button" class="dj-cue-pad dj-cue-a" data-action="hot-cue" data-deck="A" data-slot="${slot}" id="ref-cue-A-${slot}">${
                              slot + 1
                            }</button>`
                        )
                        .join('')}
                    </div>
                  </div>
                  <div class="dj-cue-bank">
                    <span class="dj-mini-tag dj-tag-b">CUES B</span>
                    <div class="dj-cue-row">
                      ${[0, 1, 2, 3]
                        .map(
                          (slot) =>
                            `<button type="button" class="dj-cue-pad dj-cue-b" data-action="hot-cue" data-deck="B" data-slot="${slot}" id="ref-cue-B-${slot}">${
                              slot + 1
                            }</button>`
                        )
                        .join('')}
                    </div>
                  </div>
                </div>
                <div class="dj-fx-row">
                  ${FX_BUTTONS.map(
                    (fx) =>
                      `<button type="button" class="dj-fx-btn" data-action="fx-pad" data-fx="${fx.id}" id="ref-fx-${fx.id}">${fx.label}</button>`
                  ).join('')}
                </div>
              </div>
            </div>
          </div>
        </section>

        <footer class="dj-dock">
          <div class="dj-transport-row">
            <div class="dj-transport-group">
              <button type="button" class="dj-cue-btn dj-cue-btn-a" data-action="cue" data-deck="A" id="ref-btn-cue-A">CUE</button>
              <button type="button" class="dj-play-btn dj-play-btn-a" data-action="play" data-deck="A" id="ref-btn-play-A" aria-label="Старт / Пауза A">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" class="ico-play" aria-hidden="true">
                  <polygon points="7,5 19,12 7,19" fill="currentColor"/>
                </svg>
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" class="ico-pause" aria-hidden="true">
                  <rect x="6" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/>
                  <rect x="13.8" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/>
                </svg>
              </button>
            </div>

            <div class="dj-dock-vu" aria-hidden="true">
              <div class="dj-dock-vu-track"><div class="dj-dock-vu-fill dj-vu-a" id="ref-dock-vu-A"></div></div>
              <div class="dj-dock-vu-track"><div class="dj-dock-vu-fill dj-vu-b" id="ref-dock-vu-B"></div></div>
            </div>

            <div class="dj-transport-group">
              <button type="button" class="dj-play-btn dj-play-btn-b" data-action="play" data-deck="B" id="ref-btn-play-B" aria-label="Старт / Пауза B">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" class="ico-play" aria-hidden="true">
                  <polygon points="7,5 19,12 7,19" fill="currentColor"/>
                </svg>
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" class="ico-pause" aria-hidden="true">
                  <rect x="6" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/>
                  <rect x="13.8" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/>
                </svg>
              </button>
              <button type="button" class="dj-cue-btn dj-cue-btn-b" data-action="cue" data-deck="B" id="ref-btn-cue-B">CUE</button>
            </div>
          </div>

          <div class="dj-xfader-row">
            <button type="button" class="dj-xf-side dj-tag-a" data-action="xf-snap" data-val="0">A</button>
            <div class="dj-xf-track" id="ref-xf-track" role="slider" aria-label="Кроссфейдер A B" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50">
              <div class="dj-xf-ticks" aria-hidden="true">
                <span></span><span></span><span class="is-center"></span><span></span><span></span>
              </div>
              <div class="dj-xf-thumb" id="ref-xf-thumb">
                <span class="dj-xf-cap-line"></span>
              </div>
            </div>
            <button type="button" class="dj-xf-side dj-tag-b" data-action="xf-snap" data-val="1">B</button>
          </div>
        </footer>

        <div class="dj-popover" id="ref-skin-popover" hidden>
          <div class="dj-popover-title">Скин дек (0% нагрузки CPU)</div>
          <div class="dj-skin-list">
            ${HARDWARE_SKINS.map(
              (skin) => `
              <button type="button" class="dj-skin-option${
                skin.id === this.activeSkinId ? ' is-selected' : ''
              }" data-action="select-skin" data-skin-id="${skin.id}" id="ref-skin-opt-${skin.id}">
                <span class="dj-skin-swatch" style="background:${skin.swatchBg}; border-color:${skin.swatchAccentA}">
                  <i style="background:${skin.swatchAccentA}"></i>
                  <i style="background:${skin.swatchAccentB}"></i>
                </span>
                <span class="dj-skin-label">${skin.name}</span>
              </button>`
            ).join('')}
          </div>
        </div>

        <div class="dj-sheet-backdrop" id="ref-track-sheet" hidden>
          <div class="dj-sheet" role="dialog" aria-modal="true" aria-label="Выбор трека">
            <div class="dj-sheet-head">
              <h2 class="dj-sheet-title" id="ref-sheet-title">Трек для Деки A</h2>
              <button type="button" class="dj-sheet-close" data-action="close-sheet" aria-label="Закрыть">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
            <div class="dj-sheet-upload">
              <button type="button" class="dj-upload-btn" data-action="pick-local-file">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="17 8 12 3 7 8"/>
                  <line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
                <span>Загрузить WAV / MP3 / FLAC / M4A</span>
              </button>
            </div>
            <div class="dj-track-list" id="ref-track-list"></div>
          </div>
        </div>

        <div class="dj-toast" id="ref-toast" hidden></div>
      </div>
    `;
  }

  private renderDeckCardHtml(deckId: DeckId): string {
    const cls = deckId === 'A' ? 'deck-a' : 'deck-b';
    return `
      <article class="dj-deck ${cls}" data-deck-card="${deckId}" id="ref-deck-card-${deckId}">
        <div class="dj-deck-head">
          <button type="button" class="dj-track-pill" data-action="open-tracks" data-deck="${deckId}" title="Выбрать или загрузить трек">
            <span class="dj-deck-badge">${deckId}</span>
            <span class="dj-track-meta">
              <span class="dj-track-title" id="ref-title-${deckId}">Загрузка...</span>
              <span class="dj-track-sub">
                <span id="ref-key-${deckId}">8A</span>
                <span>·</span>
                <span id="ref-rem-${deckId}">-0:00</span>
              </span>
            </span>
            <span class="dj-load-plus" aria-hidden="true">+</span>
          </button>
        </div>

        <div class="dj-jog-stage">
          <div class="dj-jog-shell" data-jog="${deckId}" id="ref-jog-shell-${deckId}">
            <canvas class="dj-jog-ring-canvas" id="ref-jog-canvas-${deckId}"></canvas>
            <div class="dj-jog-platter" id="ref-jog-platter-${deckId}"></div>
            <div class="dj-jog-sheen">${buildStaticPlatterSheenSvg()}</div>
            <div class="dj-jog-hub">
              <div class="dj-hub-bpm" id="ref-bpm-${deckId}">124.0</div>
              <div class="dj-hub-time" id="ref-time-${deckId}">0:00</div>
              <div class="dj-hub-pitch" id="ref-pitch-${deckId}">0.0%</div>
              <div class="dj-hub-loop" id="ref-loopbadge-${deckId}" hidden>4B</div>
            </div>
          </div>
        </div>

        <div class="dj-scrub-wrap" data-scrub="${deckId}" id="ref-scrub-${deckId}" role="slider" aria-label="Позиция трека ${deckId}">
          <div class="dj-scrub-track">
            <div class="dj-scrub-fill" id="ref-scrub-fill-${deckId}"></div>
            <div class="dj-scrub-head" id="ref-scrub-head-${deckId}"></div>
          </div>
        </div>

        <div class="dj-deck-quick">
          <button type="button" class="dj-qbtn" data-action="sync" data-deck="${deckId}" id="ref-sync-${deckId}">SYNC</button>
          <button type="button" class="dj-qbtn" data-action="quick-loop" data-deck="${deckId}" id="ref-qloop-${deckId}">LOOP 4</button>
          <button type="button" class="dj-qbtn" data-action="pitch-step" data-deck="${deckId}" data-delta="-1" title="Медленнее">−</button>
          <button type="button" class="dj-qbtn dj-qbtn-pitch" data-action="pitch-reset" data-deck="${deckId}" id="ref-qpitch-${deckId}" title="Сбросить темп">0.0%</button>
          <button type="button" class="dj-qbtn" data-action="pitch-step" data-deck="${deckId}" data-delta="1" title="Быстрее">+</button>
        </div>
      </article>
    `;
  }

  private renderDeckEqColumnHtml(deckId: DeckId): string {
    const tagCls = deckId === 'A' ? 'dj-tag-a' : 'dj-tag-b';
    const rngCls = deckId === 'A' ? 'dj-range-a' : 'dj-range-b';
    return `
      <div class="dj-eq-col">
        <div class="dj-eq-row">
          <button type="button" class="dj-kill-btn" data-action="eq-kill" data-deck="${deckId}" data-band="high" id="ref-kill-${deckId}-high">HI</button>
          <input type="range" class="dj-range ${rngCls}" min="-12" max="12" step="0.5" value="0" data-range="eq-${deckId}-high" id="ref-eq-${deckId}-high" aria-label="HI ${deckId}" />
        </div>
        <div class="dj-eq-row">
          <button type="button" class="dj-kill-btn" data-action="eq-kill" data-deck="${deckId}" data-band="mid" id="ref-kill-${deckId}-mid">MID</button>
          <input type="range" class="dj-range ${rngCls}" min="-12" max="12" step="0.5" value="0" data-range="eq-${deckId}-mid" id="ref-eq-${deckId}-mid" aria-label="MID ${deckId}" />
        </div>
        <div class="dj-eq-row">
          <button type="button" class="dj-kill-btn" data-action="eq-kill" data-deck="${deckId}" data-band="low" id="ref-kill-${deckId}-low">LOW</button>
          <input type="range" class="dj-range ${rngCls}" min="-12" max="12" step="0.5" value="0" data-range="eq-${deckId}-low" id="ref-eq-${deckId}-low" aria-label="LOW ${deckId}" />
        </div>
        <div class="dj-eq-row">
          <span class="dj-flt-tag ${tagCls}">FLT</span>
          <input type="range" class="dj-range ${rngCls}" min="0" max="100" step="1" value="50" data-range="filter-${deckId}" id="ref-flt-${deckId}" aria-label="Фильтр ${deckId}" />
        </div>
      </div>
    `;
  }

  private renderDeckLoopsHtml(deckId: DeckId): string {
    const cls = deckId === 'A' ? 'dj-loop-a' : 'dj-loop-b';
    return `
      <div class="dj-loop-bank ${cls}">
        <div class="dj-loop-head">
          <span class="dj-mini-tag ${deckId === 'A' ? 'dj-tag-a' : 'dj-tag-b'}">ЛУП ${deckId}</span>
          <div class="dj-loop-mods">
            <button type="button" class="dj-loop-mod" data-action="loop-halve" data-deck="${deckId}">÷2</button>
            <button type="button" class="dj-loop-mod" data-action="loop-double" data-deck="${deckId}">×2</button>
            <button type="button" class="dj-loop-mod" data-action="slip-toggle" data-deck="${deckId}" id="ref-slip-${deckId}">SLIP</button>
          </div>
        </div>
        <div class="dj-loop-grid">
          ${LOOP_BEATS.map(
            (b) =>
              `<button type="button" class="dj-loop-btn" data-action="set-loop" data-deck="${deckId}" data-beats="${b}" id="ref-loop-${deckId}-${b}">${formatLoopLabel(
                b
              )}</button>`
          ).join('')}
        </div>
      </div>
    `;
  }

  private cacheDomElements(): void {
    this.domRefs.clear();
    this.root.querySelectorAll<HTMLElement>('[id^="ref-"]').forEach((el) => {
      this.domRefs.set(el.id, el);
    });

    this.fileInputA = this.root.querySelector('#dj-file-a') as HTMLInputElement;
    this.fileInputB = this.root.querySelector('#dj-file-b') as HTMLInputElement;

    for (const id of ['A', 'B'] as DeckId[]) {
      const canvas = this.domRefs.get(`ref-jog-canvas-${id}`) as HTMLCanvasElement | undefined;
      if (canvas) {
        this.jogRenderers[id]?.dispose();
        this.jogRenderers[id] = new JogRingRenderer(canvas, id);
      }
      this.jogPlatterEls[id] = this.domRefs.get(`ref-jog-platter-${id}`) ?? null;
    }

    this.syncMidiBadge();
  }

  private syncPlatterArtwork(): void {
    for (const id of ['A', 'B'] as DeckId[]) {
      const el = this.jogPlatterEls[id];
      if (el) {
        el.innerHTML = buildVinylPlatterSvg(id, this.activeSkin);
      }
      this.jogRenderers[id]?.invalidate();
    }
    this.setText('ref-skin-name', this.activeSkin.shortName);
    for (const skin of HARDWARE_SKINS) {
      this.setClass(`ref-skin-opt-${skin.id}`, 'is-selected', skin.id === this.activeSkinId);
    }
  }

  private bindEvents(): void {
    const appEl = this.root.querySelector('.dj-app') as HTMLElement;

    appEl.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
      if (!target) {
        if (this.skinPopoverOpen && !(e.target as HTMLElement | null)?.closest('#ref-skin-popover')) {
          this.setSkinPopoverOpen(false);
        }
        return;
      }

      const action = target.dataset.action;
      const deckId = target.dataset.deck as DeckId | undefined;

      switch (action) {
        case 'focus-mode':
          this.setFocusMode((target.dataset.mode as DeckFocusMode) ?? 'AB');
          break;
        case 'strip-tab':
          this.setStripTab((target.dataset.tab as StripTab) ?? 'AUTOMIX');
          break;
        case 'toggle-skins':
          this.setSkinPopoverOpen(!this.skinPopoverOpen);
          break;
        case 'select-skin': {
          const skinId = target.dataset.skinId as HardwareSkinId | undefined;
          if (skinId) {
            this.applySkinToDocument(skinId);
            this.syncPlatterArtwork();
            this.setSkinPopoverOpen(false);
            this.showToast(`Скин: ${this.activeSkin.name}`);
          }
          break;
        }
        case 'toggle-rec':
          void this.handleRecordToggle();
          break;
        case 'connect-midi':
          void this.midi.connect().then((ok) => {
            this.showToast(
              ok
                ? this.midi.state.connected
                  ? `MIDI: ${this.midi.state.devices[0]}`
                  : 'MIDI готов — подключите контроллер'
                : 'WebMIDI недоступен в этом браузере'
            );
          });
          break;
        case 'open-tracks':
          if (deckId) this.openTrackSheet(deckId);
          break;
        case 'close-sheet':
          this.closeTrackSheet();
          break;
        case 'pick-local-file': {
          const d = this.trackSheetDeck ?? 'A';
          const input = d === 'A' ? this.fileInputA : this.fileInputB;
          input.value = '';
          input.click();
          break;
        }
        case 'load-preset-track': {
          const slot = Number(target.dataset.slot ?? '0');
          const d = (target.dataset.deck as DeckId) ?? this.trackSheetDeck ?? 'A';
          this.closeTrackSheet();
          void this.engine.loadPresetClubTrack(d, slot, false).then(() => {
            this.showToast(`Загружен на Деку ${d}`);
          });
          break;
        }
        case 'load-crate-track': {
          const id = target.dataset.crateId;
          const d = (target.dataset.deck as DeckId) ?? this.trackSheetDeck ?? 'A';
          if (id) {
            this.closeTrackSheet();
            void this.loadFromOfflineCrate(d, id);
          }
          break;
        }
        case 'delete-crate-track': {
          const id = target.dataset.crateId;
          if (id) {
            void this.crate.deleteItem(id);
          }
          break;
        }
        case 'play':
          if (deckId) this.engine.togglePlay(deckId);
          break;
        case 'cue':
          if (deckId) this.engine.cueDeck(deckId);
          break;
        case 'sync':
          if (deckId) {
            this.engine.syncDeck(deckId);
            this.showToast(`Дека ${deckId} синхронизирована`);
          }
          break;
        case 'quick-loop':
          if (deckId) {
            const cur = this.engine.state.decks[deckId].loopBeats;
            this.engine.toggleLoop(deckId, cur > 0 ? cur : 4);
          }
          break;
        case 'set-loop':
          if (deckId) this.engine.toggleLoop(deckId, Number(target.dataset.beats ?? '4'));
          break;
        case 'loop-halve':
          if (deckId) this.engine.halveLoop(deckId);
          break;
        case 'loop-double':
          if (deckId) this.engine.doubleLoop(deckId);
          break;
        case 'slip-toggle':
          if (deckId) this.engine.toggleSlipMode(deckId);
          break;
        case 'pitch-step':
          if (deckId) this.engine.nudgePitch(deckId, Number(target.dataset.delta ?? '0') * 0.5);
          break;
        case 'pitch-reset':
          if (deckId) this.engine.setPitch(deckId, 0);
          break;
        case 'eq-kill': {
          const band = target.dataset.band as 'low' | 'mid' | 'high' | undefined;
          if (deckId && band) this.engine.toggleDeckEQKill(deckId, band);
          break;
        }
        case 'bass-swap': {
          const active = this.engine.swapBass();
          this.showToast(`Бас передан на Деку ${active}`);
          break;
        }
        case 'reset-eq':
          for (const d of ['A', 'B'] as DeckId[]) {
            this.engine.setDeckEQ(d, 'low', 0);
            this.engine.setDeckEQ(d, 'mid', 0);
            this.engine.setDeckEQ(d, 'high', 0);
            this.engine.setDeckFilter(d, 0.5);
          }
          this.showToast('EQ и фильтры сброшены');
          break;
        case 'hot-cue':
          if (deckId) this.engine.jumpHotCue(deckId, Number(target.dataset.slot ?? '0'));
          break;
        case 'fx-pad': {
          const fx = target.dataset.fx as ActiveFxName;
          if (fx) this.engine.triggerFx(fx);
          break;
        }
        case 'toggle-automix':
          this.engine.toggleMixAuto();
          break;
        case 'toggle-autoset': {
          if (this.engine.state.tenTrackSet.isRunning) {
            this.engine.stopTenTrackSet();
            this.showToast('Авто-сет остановлен');
          } else {
            void this.engine.startTenTrackSet().then(() => {
              this.showToast('Авто-сет запущен · 10 треков');
            });
          }
          break;
        }
        case 'automix-style': {
          const style = target.dataset.style as MixAutoStyle | undefined;
          if (style) this.engine.setMixAutoStyle(style);
          break;
        }
        case 'automix-bars':
          this.engine.setMixAutoBars(Number(target.dataset.bars ?? '8') as 4 | 8 | 16);
          break;
        case 'xf-snap':
          this.engine.setCrossfader(Number(target.dataset.val ?? '0.5'), true);
          break;
      }
    });

    appEl.addEventListener('contextmenu', (e) => {
      const cueBtn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-action="hot-cue"]');
      if (cueBtn) {
        e.preventDefault();
        const deckId = cueBtn.dataset.deck as DeckId;
        const slot = Number(cueBtn.dataset.slot ?? '0');
        this.engine.clearHotCue(deckId, slot);
        this.showToast(`Cue ${slot + 1} (${deckId}) очищен`);
      }
    });

    const sheetBackdrop = this.domRefs.get('ref-track-sheet');
    sheetBackdrop?.addEventListener('click', (e) => {
      if (e.target === sheetBackdrop) this.closeTrackSheet();
    });

    this.fileInputA.addEventListener('change', () => {
      const file = this.fileInputA.files?.[0];
      if (file) void this.loadLocalFile('A', file);
    });
    this.fileInputB.addEventListener('change', () => {
      const file = this.fileInputB.files?.[0];
      if (file) void this.loadLocalFile('B', file);
    });

    appEl.addEventListener('input', (e) => {
      const input = e.target as HTMLInputElement;
      const spec = input.dataset.range;
      if (!spec) return;
      const val = Number(input.value);
      if (spec === 'filter-A') this.engine.setDeckFilter('A', val / 100);
      else if (spec === 'filter-B') this.engine.setDeckFilter('B', val / 100);
      else if (spec.startsWith('eq-')) {
        const [, deckId, band] = spec.split('-') as [string, DeckId, 'low' | 'mid' | 'high'];
        this.engine.setDeckEQ(deckId, band, val);
      }
    });

    appEl.addEventListener('dblclick', (e) => {
      const input = (e.target as HTMLElement | null)?.closest<HTMLInputElement>('input[data-range]');
      if (!input) return;
      const spec = input.dataset.range;
      if (spec === 'filter-A') this.engine.setDeckFilter('A', 0.5);
      else if (spec === 'filter-B') this.engine.setDeckFilter('B', 0.5);
      else if (spec?.startsWith('eq-')) {
        const [, deckId, band] = spec.split('-') as [string, DeckId, 'low' | 'mid' | 'high'];
        this.engine.setDeckEQ(deckId, band, 0);
      }
    });

    for (const deckId of ['A', 'B'] as DeckId[]) {
      this.bindJogInteraction(deckId);
      this.bindScrubBar(deckId);
      this.bindDragAndDrop(deckId);
      this.bindDesktopVolumeSlider(deckId);
    }

    this.bindCrossfader();
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'Space') {
      e.preventDefault();
      this.engine.togglePlay(e.shiftKey ? 'B' : 'A');
    } else if (e.code === 'KeyM') {
      this.engine.toggleMixAuto();
    } else if (e.code === 'KeyB') {
      const active = this.engine.swapBass();
      this.showToast(`Бас передан на Деку ${active}`);
    }
  };

  private bindJogInteraction(deckId: DeckId): void {
    const shell = this.domRefs.get(`ref-jog-shell-${deckId}`);
    if (!shell) return;

    const getAngleDeg = (cx: number, cy: number, x: number, y: number): number =>
      (Math.atan2(y - cy, x - cx) * 180) / Math.PI;

    shell.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const rect = shell.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const distRatio = Math.hypot(e.clientX - cx, e.clientY - cy) / Math.max(1, rect.width * 0.5);

      if (distRatio < 0.36) {
        const now = performance.now();
        if (now - this.lastTapHubMs[deckId] < 320) {
          this.lastTapHubMs[deckId] = 0;
          if (this.engine.state.decks[deckId].isPlaying) {
            this.engine.triggerVinylBrake(deckId, 0.72);
          } else {
            this.engine.togglePlay(deckId);
          }
          return;
        }
        this.lastTapHubMs[deckId] = now;
      }

      const mode: 'vinyl' | 'rim' = distRatio > 0.77 ? 'rim' : 'vinyl';
      shell.setPointerCapture(e.pointerId);
      shell.classList.add(mode === 'rim' ? 'is-rim-nudge' : 'is-scratching');

      this.jogPointers[deckId] = {
        pointerId: e.pointerId,
        cx,
        cy,
        lastAngleDeg: getAngleDeg(cx, cy, e.clientX, e.clientY),
        lastTimeMs: performance.now(),
        mode,
      };

      if (mode === 'vinyl') this.engine.beginJogTouch(deckId);
    });

    shell.addEventListener('pointermove', (e) => {
      const ptr = this.jogPointers[deckId];
      if (!ptr || ptr.pointerId !== e.pointerId) return;
      const now = performance.now();
      const dtSec = Math.max(0.004, (now - ptr.lastTimeMs) / 1000);
      const nextAngle = getAngleDeg(ptr.cx, ptr.cy, e.clientX, e.clientY);
      let delta = nextAngle - ptr.lastAngleDeg;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;

      ptr.lastAngleDeg = nextAngle;
      ptr.lastTimeMs = now;
      if (Math.abs(delta) < 0.05) return;

      if (ptr.mode === 'rim') this.engine.nudgeJogRim(deckId, delta, dtSec);
      else this.engine.rotateJog(deckId, delta, dtSec);
    });

    const releasePointer = (e: PointerEvent) => {
      const ptr = this.jogPointers[deckId];
      if (!ptr || ptr.pointerId !== e.pointerId) return;
      shell.classList.remove('is-scratching', 'is-rim-nudge');
      if (shell.hasPointerCapture(e.pointerId)) shell.releasePointerCapture(e.pointerId);
      if (ptr.mode === 'rim') this.engine.endJogRimNudge(deckId);
      else this.engine.releaseJog(deckId);
      this.jogPointers[deckId] = null;
    };

    shell.addEventListener('pointerup', releasePointer);
    shell.addEventListener('pointercancel', releasePointer);
  }

  private bindScrubBar(deckId: DeckId): void {
    const scrub = this.domRefs.get(`ref-scrub-${deckId}`);
    if (!scrub) return;
    let activePtr = -1;

    const seekAt = (clientX: number) => {
      const rect = scrub.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      this.engine.needleDrop(deckId, ratio);
    };

    scrub.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      activePtr = e.pointerId;
      scrub.setPointerCapture(e.pointerId);
      seekAt(e.clientX);
    });
    scrub.addEventListener('pointermove', (e) => {
      if (activePtr === e.pointerId) seekAt(e.clientX);
    });
    const end = (e: PointerEvent) => {
      if (activePtr !== e.pointerId) return;
      activePtr = -1;
      if (scrub.hasPointerCapture(e.pointerId)) scrub.releasePointerCapture(e.pointerId);
    };
    scrub.addEventListener('pointerup', end);
    scrub.addEventListener('pointercancel', end);
  }

  private bindCrossfader(): void {
    const track = this.domRefs.get('ref-xf-track');
    if (!track) return;
    let activePtr = -1;
    let lastTapMs = 0;

    const updateFromX = (clientX: number) => {
      const rect = track.getBoundingClientRect();
      const pad = 22;
      const val = Math.max(0, Math.min(1, (clientX - rect.left - pad) / Math.max(20, rect.width - pad * 2)));
      this.engine.setCrossfader(val, true);
    };

    track.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const now = performance.now();
      if (now - lastTapMs < 280) {
        lastTapMs = 0;
        this.engine.setCrossfader(0.5, true);
        return;
      }
      lastTapMs = now;
      activePtr = e.pointerId;
      track.setPointerCapture(e.pointerId);
      updateFromX(e.clientX);
    });
    track.addEventListener('pointermove', (e) => {
      if (activePtr === e.pointerId) updateFromX(e.clientX);
    });
    const release = (e: PointerEvent) => {
      if (activePtr !== e.pointerId) return;
      activePtr = -1;
      if (track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId);
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
  }

  private bindDesktopVolumeSlider(deckId: DeckId): void {
    const slider = this.domRefs.get(`ref-desk-vol-${deckId}`);
    if (!slider) return;
    let activePtr = -1;

    const setFromY = (clientY: number) => {
      const rect = slider.getBoundingClientRect();
      const norm = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      this.engine.setDeckVolume(deckId, norm);
    };

    slider.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      activePtr = e.pointerId;
      slider.setPointerCapture(e.pointerId);
      setFromY(e.clientY);
    });
    slider.addEventListener('pointermove', (e) => {
      if (activePtr === e.pointerId) setFromY(e.clientY);
    });
    const end = (e: PointerEvent) => {
      if (activePtr !== e.pointerId) return;
      activePtr = -1;
      if (slider.hasPointerCapture(e.pointerId)) slider.releasePointerCapture(e.pointerId);
    };
    slider.addEventListener('pointerup', end);
    slider.addEventListener('pointercancel', end);
  }

  private bindDragAndDrop(deckId: DeckId): void {
    const card = this.domRefs.get(`ref-deck-card-${deckId}`);
    if (!card) return;
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      card.classList.add('is-drop-hover');
    });
    card.addEventListener('dragleave', () => card.classList.remove('is-drop-hover'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('is-drop-hover');
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadLocalFile(deckId, file);
    });
  }

  private async loadLocalFile(deckId: DeckId, file: File): Promise<void> {
    this.closeTrackSheet();
    this.showToast(`Загрузка ${file.name}...`);
    const ok = await this.engine.loadCustomTrack(deckId, file);
    if (ok) {
      const deck = this.engine.state.decks[deckId];
      void this.crate.saveTrack(file, {
        format: deck.fileFormat || 'AUDIO',
        bpm: deck.bpm,
        key: deck.camelotKey,
        duration: deck.duration,
      });
      this.showToast(`Дека ${deckId}: ${file.name}`);
    } else {
      this.showToast('Не удалось декодировать файл');
    }
  }

  private async loadFromOfflineCrate(deckId: DeckId, id: string): Promise<void> {
    const file = await this.crate.getFile(id);
    if (!file) {
      this.showToast('Файл не найден в кэше');
      return;
    }
    this.showToast(`Загрузка ${file.name}...`);
    const ok = await this.engine.loadCustomTrack(deckId, file);
    if (ok) this.showToast(`Дека ${deckId}: ${file.name}`);
  }

  private async handleRecordToggle(): Promise<void> {
    const rec = this.engine.state.recorder;
    if (rec.isRecording) {
      const dur = rec.durationSec;
      const blob = await this.engine.stopMasterRecording();
      if (blob) {
        const name = `ARTSS-DJ-Mix-${Date.now()}.wav`;
        void this.crate.saveMix(name, blob, this.engine.state.decks.A.bpm, dur);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        this.showToast('Микс сохранён в WAV и в медиатеку');
      }
    } else {
      await this.engine.startMasterRecording();
      this.showToast('Запись WAV начата');
    }
  }

  private handleMidiControl(target: string, norm: number, rawByte?: number): void {
    if (target === 'crossfader') {
      this.engine.setCrossfader(norm, true);
      return;
    }
    if (target === 'mixer.aimix' && norm > 0.5) {
      this.engine.toggleMixAuto();
      return;
    }
    if (target === 'mixer.bassSwap' && norm > 0.5) {
      this.engine.swapBass();
      return;
    }

    const deckId: DeckId | null = target.startsWith('deckA.')
      ? 'A'
      : target.startsWith('deckB.')
        ? 'B'
        : null;
    if (!deckId) return;
    const cmd = target.slice(6);

    switch (cmd) {
      case 'volume':
        this.engine.setDeckVolume(deckId, norm);
        break;
      case 'filter':
        this.engine.setDeckFilter(deckId, norm);
        break;
      case 'eqHigh':
        this.engine.setDeckEQ(deckId, 'high', (norm - 0.5) * 24);
        break;
      case 'eqMid':
        this.engine.setDeckEQ(deckId, 'mid', (norm - 0.5) * 24);
        break;
      case 'eqLow':
        this.engine.setDeckEQ(deckId, 'low', (norm - 0.5) * 24);
        break;
      case 'pitch':
        this.engine.setPitch(deckId, (0.5 - norm) * 16);
        break;
      case 'play':
        if (norm > 0.5) this.engine.togglePlay(deckId);
        break;
      case 'cue':
        if (norm > 0.5) this.engine.cueDeck(deckId);
        break;
      case 'sync':
        if (norm > 0.5) this.engine.syncDeck(deckId);
        break;
      case 'loop4':
        if (norm > 0.5) this.engine.toggleLoop(deckId, 4);
        break;
      case 'loopHalf':
        if (norm > 0.5) this.engine.halveLoop(deckId);
        break;
      case 'loopDouble':
        if (norm > 0.5) this.engine.doubleLoop(deckId);
        break;
      case 'loopExit':
        if (norm > 0.5 && this.engine.state.decks[deckId].loopBeats > 0) {
          this.engine.toggleLoop(deckId, this.engine.state.decks[deckId].loopBeats);
        }
        break;
      case 'jogTouch':
        if (norm > 0.5) this.engine.beginJogTouch(deckId);
        else this.engine.releaseJog(deckId);
        break;
      case 'jogScratch': {
        const deltaSteps = (rawByte ?? 64) - 64;
        if (deltaSteps !== 0) this.engine.rotateJog(deckId, deltaSteps * 2.8, 0.016);
        break;
      }
      case 'jogBend': {
        const deltaSteps = (rawByte ?? 64) - 64;
        if (deltaSteps !== 0) this.engine.nudgeJogRim(deckId, deltaSteps * 2.0, 0.016);
        break;
      }
    }
  }

  private handleMidiNote(note: number): void {
    if (note === 36 || note === 48) this.engine.togglePlay('A');
    else if (note === 37 || note === 49) this.engine.togglePlay('B');
  }

  private syncMidiBadge(): void {
    const btn = this.domRefs.get('ref-midi-btn');
    if (!btn) return;
    btn.classList.toggle('is-connected', this.midi.state.connected);
    btn.style.display = this.midi.state.supported ? '' : 'none';
  }

  private setFocusMode(mode: DeckFocusMode): void {
    const appEl = this.root.querySelector('.dj-app') as HTMLElement | null;
    if (appEl) appEl.dataset.focus = mode;
    for (const m of ['A', 'AB', 'B'] as DeckFocusMode[]) {
      this.setClass(`ref-focus-${m}`, 'is-active', m === mode);
    }
    requestAnimationFrame(() => {
      this.jogRenderers.A?.syncSize();
      this.jogRenderers.B?.syncSize();
      this.jogRenderers.A?.invalidate();
      this.jogRenderers.B?.invalidate();
    });
  }

  private setStripTab(tab: StripTab): void {
    const appEl = this.root.querySelector('.dj-app') as HTMLElement | null;
    if (appEl) appEl.dataset.strip = tab;
    for (const t of ['AUTOMIX', 'MIXER', 'LOOPS', 'CUES_FX'] as StripTab[]) {
      this.setClass(`ref-tab-${t}`, 'is-active', t === tab);
      this.setClass(`ref-pane-${t}`, 'is-active', t === tab);
    }
  }

  private setSkinPopoverOpen(open: boolean): void {
    this.skinPopoverOpen = open;
    const pop = this.domRefs.get('ref-skin-popover');
    if (pop) pop.hidden = !open;
  }

  private openTrackSheet(deckId: DeckId): void {
    this.trackSheetDeck = deckId;
    this.setSkinPopoverOpen(false);
    this.setText('ref-sheet-title', `Трек для Деки ${deckId}`);
    this.renderTrackSheetLists();
    const sheet = this.domRefs.get('ref-track-sheet');
    if (sheet) sheet.hidden = false;
  }

  private renderTrackSheetLists(): void {
    const listEl = this.domRefs.get('ref-track-list');
    if (!listEl) return;

    const saved = this.crate.state.items;
    const savedHtml =
      saved.length > 0
        ? `<div class="dj-sheet-subtitle">Мои сохранённые треки (Офлайн)</div>` +
          saved
            .map(
              (item) => `
          <div class="dj-track-item">
            <div class="dj-track-item-info">
              <div class="dj-track-item-title">${escapeHtml(item.name.replace(/\.[^/.]+$/, ''))}</div>
              <div class="dj-track-item-sub">${escapeHtml(item.format)} · ${
                item.bpm ? `${item.bpm.toFixed(0)} BPM` : 'AUDIO'
              }${item.duration ? ` · ${formatTime(item.duration)}` : ''}</div>
            </div>
            <div class="dj-track-item-btns">
              <button type="button" class="dj-load-btn dj-load-a" data-action="load-crate-track" data-deck="A" data-crate-id="${escapeHtml(item.id)}">A</button>
              <button type="button" class="dj-load-btn dj-load-b" data-action="load-crate-track" data-deck="B" data-crate-id="${escapeHtml(item.id)}">B</button>
              <button type="button" class="dj-load-btn dj-load-del" data-action="delete-crate-track" data-crate-id="${escapeHtml(item.id)}" aria-label="Удалить">×</button>
            </div>
          </div>`
            )
            .join('')
        : '';

    const presetHtml =
      `<div class="dj-sheet-subtitle" style="margin-top:${saved.length > 0 ? '10px' : '0'}">Встроенные клубные треки</div>` +
      this.engine.state.tenTrackSet.tracks
        .map(
          (tr, idx) => `
          <div class="dj-track-item">
            <div class="dj-track-item-info">
              <div class="dj-track-item-title">${String(idx + 1).padStart(2, '0')} · ${escapeHtml(tr.title)}</div>
              <div class="dj-track-item-sub">${escapeHtml(tr.artist)} · ${tr.bpm.toFixed(0)} BPM · ${escapeHtml(tr.camelotKey)}</div>
            </div>
            <div class="dj-track-item-btns">
              <button type="button" class="dj-load-btn dj-load-a" data-action="load-preset-track" data-deck="A" data-slot="${idx}">A</button>
              <button type="button" class="dj-load-btn dj-load-b" data-action="load-preset-track" data-deck="B" data-slot="${idx}">B</button>
            </div>
          </div>`
        )
        .join('');

    listEl.innerHTML = savedHtml + presetHtml;
  }

  private closeTrackSheet(): void {
    this.trackSheetDeck = null;
    const sheet = this.domRefs.get('ref-track-sheet');
    if (sheet) sheet.hidden = true;
  }

  private showToast(msg: string): void {
    const el = this.domRefs.get('ref-toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    el.classList.add('is-visible');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('is-visible');
      window.setTimeout(() => {
        el.hidden = true;
      }, 220);
    }, 2200);
  }

  private startFrameLoop(): void {
    const loop = () => {
      if (this.disposed) return;
      this.engine.tick();
      this.renderFastFrame(this.engine.state);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private renderFastFrame(state: DjEngineState): void {
    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = state.decks[id];
      const ptr = this.jogPointers[id];

      const angleRounded = Math.round(deck.jogAngle * 20) / 20;
      if (angleRounded !== this.lastJogAngleApplied[id]) {
        this.lastJogAngleApplied[id] = angleRounded;
        const platter = this.jogPlatterEls[id];
        if (platter) {
          platter.style.transform = `rotate3d(0, 0, 1, ${angleRounded}deg)`;
        }
      }

      this.jogRenderers[id]?.draw(
        deck,
        this.activeSkin,
        ptr?.mode === 'vinyl',
        ptr?.mode === 'rim'
      );

      const progPct =
        deck.duration > 0 ? Math.max(0, Math.min(100, (deck.currentTime / deck.duration) * 100)) : 0;
      const progStr = `${progPct.toFixed(2)}%`;
      this.setStyle(`ref-scrub-fill-${id}`, 'width', progStr);
      this.setStyle(`ref-scrub-head-${id}`, 'left', progStr);

      this.setText(`ref-time-${id}`, formatTime(deck.currentTime));
      this.setText(`ref-rem-${id}`, `-${formatTime(Math.max(0, deck.duration - deck.currentTime))}`);
      this.setText(`ref-bpm-${id}`, deck.bpm.toFixed(1));

      const vuScale = Math.max(0.02, Math.min(1, deck.vuLevel)).toFixed(3);
      this.setStyle(`ref-dock-vu-${id}`, 'transform', `scaleX(${vuScale})`);
      this.setStyle(`ref-desk-vu-${id}`, 'transform', `scaleY(${vuScale})`);
    }

    this.setStyle('ref-desk-vu-L', 'transform', `scaleY(${Math.max(0.02, Math.min(1, state.vuMasterLeft)).toFixed(3)})`);
    this.setStyle('ref-desk-vu-R', 'transform', `scaleY(${Math.max(0.02, Math.min(1, state.vuMasterRight)).toFixed(3)})`);

    this.setStyle('ref-xf-thumb', 'left', `${(state.crossfader * 100).toFixed(2)}%`);

    const ma = state.mixAuto;
    const amPct = ma.active ? `${(ma.progress * 100).toFixed(1)}%` : '0%';
    this.setStyle('ref-automix-prog', 'width', amPct);
    this.setStyle('ref-desk-automix-prog', 'width', amPct);

    if (ma.active) {
      const activeText = `СВОДКА ${ma.sourceDeck} → ${ma.targetDeck} · ${ma.barsRemaining} Т.`;
      this.setText('ref-automix-label', activeText);
      this.setText('ref-desk-automix-label', activeText);
    }

    if (state.recorder.isRecording) {
      this.setText('ref-rec-label', formatTime(state.recorder.durationSec));
    }
  }

  private syncAllUiFromState(state: DjEngineState): void {
    this.setClass('ref-audio-dot', 'is-live', state.audioReady);

    for (const id of ['A', 'B'] as DeckId[]) {
      this.syncDeckUi(id, state.decks[id]);
    }

    const ma = state.mixAuto;
    const nextFrom: DeckId = state.crossfader <= 0.5 ? 'A' : 'B';
    const nextTo: DeckId = nextFrom === 'A' ? 'B' : 'A';
    const btnLabel = ma.active
      ? `СВОДКА ${ma.sourceDeck} → ${ma.targetDeck} · ${ma.barsRemaining} Т.`
      : `АВТОСВОДКА ${nextFrom} → ${nextTo}`;

    this.setText('ref-automix-label', btnLabel);
    this.setText('ref-desk-automix-label', btnLabel);
    this.setClass('ref-automix-btn', 'is-active', ma.active);
    this.setClass('ref-desk-automix-btn', 'is-active', ma.active);

    const autoSetRunning = state.tenTrackSet.isRunning;
    this.setClass('ref-autoset-btn', 'is-active', autoSetRunning);
    this.setClass('ref-desk-autoset', 'is-active', autoSetRunning);
    this.setText('ref-autoset-btn', autoSetRunning ? `СЕТ ${state.tenTrackSet.activeIndex + 1}/10` : 'АВТО-СЕТ');
    this.setText('ref-desk-autoset', autoSetRunning ? `СЕТ ${state.tenTrackSet.activeIndex + 1}/10` : 'АВТО-СЕТ 10');

    this.setText('ref-desk-harmony', `${ma.keyMatchLabel} · ${ma.energyLabel}`);
    this.setText(
      'ref-automix-status',
      ma.active
        ? ma.statusText
        : autoSetRunning
          ? `Авто-сет ${state.tenTrackSet.activeIndex + 1}/10 · след. через ${ma.nextPhraseCountdownBars} такт.`
          : `${ma.keyMatchLabel} · ${ma.energyLabel}`
    );

    for (const s of AUTOMIX_STYLES) {
      const on = ma.style === s.id;
      this.setClass(`ref-style-${s.id}`, 'is-active', on);
      this.setClass(`ref-desk-style-${s.id}`, 'is-active', on);
    }
    for (const b of [4, 8, 16] as const) {
      const on = ma.transitionBars === b;
      this.setClass(`ref-bar-${b}`, 'is-active', on);
      this.setClass(`ref-desk-bar-${b}`, 'is-active', on);
    }

    for (const fx of FX_BUTTONS) {
      this.setClass(`ref-fx-${fx.id}`, 'is-active', state.activeFx === fx.id);
    }

    this.setClass('ref-rec-btn', 'is-recording', state.recorder.isRecording);
    if (!state.recorder.isRecording) {
      this.setText('ref-rec-label', 'REC');
    }
  }

  private syncDeckUi(id: DeckId, deck: DeckRuntimeState): void {
    this.setText(`ref-title-${id}`, deck.isLoading ? 'Декодирование...' : deck.title || `Дека ${id}`);
    this.setText(`ref-key-${id}`, deck.camelotKey || deck.key || '8A');

    const pitchStr = `${deck.pitchOffsetPercent > 0 ? '+' : ''}${deck.pitchOffsetPercent.toFixed(1)}%`;
    this.setText(`ref-pitch-${id}`, pitchStr);
    this.setText(`ref-qpitch-${id}`, pitchStr);

    this.setClass(`ref-btn-play-${id}`, 'is-playing', deck.isPlaying);
    this.setClass(`ref-deck-card-${id}`, 'is-playing', deck.isPlaying);
    this.setClass(`ref-sync-${id}`, 'is-active', deck.isSync);
    this.setClass(`ref-slip-${id}`, 'is-active', deck.slipMode);

    const loopActive = deck.loopBeats > 0;
    this.setClass(`ref-qloop-${id}`, 'is-active', loopActive);
    this.setText(`ref-qloop-${id}`, loopActive ? `LOOP ${formatLoopLabel(deck.loopBeats)}` : 'LOOP 4');
    const loopBadge = this.domRefs.get(`ref-loopbadge-${id}`);
    if (loopBadge) {
      loopBadge.hidden = !loopActive;
      if (loopActive) loopBadge.textContent = `${formatLoopLabel(deck.loopBeats)}B`;
    }

    for (const b of LOOP_BEATS) {
      this.setClass(`ref-loop-${id}-${b}`, 'is-active', deck.loopBeats === b);
    }

    for (let slot = 0; slot < 4; slot++) {
      const hasCue = deck.hotCues[slot] !== null && deck.hotCues[slot] !== undefined;
      this.setClass(`ref-cue-${id}-${slot}`, 'is-set', hasCue);
    }

    this.setRangeValue(`ref-eq-${id}-high`, deck.eqHigh);
    this.setRangeValue(`ref-eq-${id}-mid`, deck.eqMid);
    this.setRangeValue(`ref-eq-${id}-low`, deck.eqLow);
    this.setClass(`ref-kill-${id}-high`, 'is-killed', deck.killHigh);
    this.setClass(`ref-kill-${id}-mid`, 'is-killed', deck.killMid);
    this.setClass(`ref-kill-${id}-low`, 'is-killed', deck.killLow);

    const fltPct = Math.round(deck.filter * 100);
    this.setRangeValue(`ref-flt-${id}`, fltPct);
    this.setRangeValue(`ref-desk-flt-${id}`, fltPct);
    const fltLabel =
      Math.abs(deck.filter - 0.5) < 0.04
        ? 'FLAT'
        : deck.filter < 0.5
          ? `LPF ${Math.round((0.5 - deck.filter) * 200)}%`
          : `HPF ${Math.round((deck.filter - 0.5) * 200)}%`;
    this.setText(`ref-desk-fltval-${id}`, fltLabel);

    const volPct = `${Math.round(Math.max(0, Math.min(1, deck.volume)) * 100)}%`;
    this.setText(`ref-desk-volval-${id}`, volPct);
    this.setStyle(`ref-desk-volfill-${id}`, 'height', volPct);
    this.setStyle(`ref-desk-volthumb-${id}`, 'bottom', volPct);
  }

  private setText(id: string, value: string): void {
    if (this.textCache.get(id) === value) return;
    this.textCache.set(id, value);
    const el = this.domRefs.get(id);
    if (el) el.textContent = value;
  }

  private setStyle(id: string, prop: string, value: string): void {
    const key = `${id}:${prop}`;
    if (this.styleCache.get(key) === value) return;
    this.styleCache.set(key, value);
    const el = this.domRefs.get(id);
    if (el) el.style.setProperty(prop, value);
  }

  private setClass(id: string, cls: string, enabled: boolean): void {
    const key = `${id}:${cls}`;
    if (this.classCache.get(key) === enabled) return;
    this.classCache.set(key, enabled);
    const el = this.domRefs.get(id);
    if (el) el.classList.toggle(cls, enabled);
  }

  private setRangeValue(id: string, value: number): void {
    const el = this.domRefs.get(id) as HTMLInputElement | undefined;
    if (!el || document.activeElement === el) return;
    const str = String(value);
    if (el.value !== str) el.value = str;
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.handleKeyDown);
    this.unsubscribeEngine?.();
    this.unsubscribeCrate?.();
    this.jogRenderers.A?.dispose();
    this.jogRenderers.B?.dispose();
  }
}

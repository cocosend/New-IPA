import { SpectralCockpitEngine } from '../audio/SpectralCockpitEngine';
import type { ActiveFxName, DeckId, DeckRuntimeState } from '../types';
import {
  LOOP_PERFORMANCE_PRESETS,
  getEdjSkinDef,
  isEdjSkinId,
  isJogThemeId,
  type EdjSkinId,
  type JogThemeId,
  type LoopPresetId,
} from '../theme/jogPresetRegistry';
import {
  buildPlatterSvg,
  buildTonearmSvg,
  drawJogRingCanvas,
  resolveJogPalette,
  type JogPalette,
  type JogVisualOptions,
} from './platterRenderer';
import { renderConsoleDrawerBodyHTML } from './drawerRenderer';
import {
  renderDeckSheetHTML,
  renderSkinsSheetHTML,
  type DeckTab,
} from './deckSheetRenderer';
import { requestAiMixPlan } from '../services/aiMixDirector';
import { pwaService, type PwaStatusSnapshot } from '../services/pwaService';
import {
  deepFileVault,
  isArtssProjectFile,
  type ArtssProjectSnapshot,
  type DeepVaultTrackMeta,
} from '../services/deepFileService';

type Lang = 'ru' | 'en';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(sec: number, showMinus = false): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = Math.floor(safe % 60);
  const mm = mins < 10 ? `0${mins}` : `${mins}`;
  const ss = rem < 10 ? `0${rem}` : `${rem}`;
  return `${showMinus ? '-' : ''}${mm}:${ss}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class SpectralCockpitUI {
  private readonly engine: SpectralCockpitEngine;
  private readonly root: HTMLElement;
  private readonly consoleEl: HTMLElement;

  // User Preferences
  private lang: Lang = 'ru';
  private skin: EdjSkinId = 'pure-white';
  private jogTheme: JogThemeId = 'auto';
  private jogColorA: string | null = null;
  private jogColorB: string | null = null;
  private jogColorTarget: DeckId | 'BOTH' = 'BOTH';

  // Interactive Modal / Sheet State
  private drawerOpen = false;
  private skinsOpen = false;
  private iosGuideOpen = false;
  private activeSheet: { deck: DeckId; tab: Exclude<DeckTab, null> } | null = null;
  private aiMixPending = false;
  private deckTimeRemain: Record<DeckId, boolean> = { A: false, B: false };
  private activeLoopPreset: Record<DeckId, LoopPresetId | null> = { A: null, B: null };
  private loopRiserTimers: Record<DeckId, number[]> = { A: [], B: [] };

  // External Services
  private pwaSnap: PwaStatusSnapshot = pwaService.getSnapshot();
  private vaultTracks: DeepVaultTrackMeta[] = [];

  // Zero-Reflow 60-120 FPS Animation Caches
  private rafId = 0;
  private lastFrameMs = 0;
  private textCache = new Map<string, string>();
  private styleCache = new Map<string, string>();
  private classCache = new Map<string, boolean>();
  private ringSig: Record<DeckId, string> = { A: '', B: '' };
  private ringSize: Record<DeckId, number> = { A: 200, B: 200 };
  private ringCanvas: Record<DeckId, HTMLCanvasElement | null> = { A: null, B: null };
  private ringCtx: Record<DeckId, CanvasRenderingContext2D | null> = { A: null, B: null };
  private vuLeds: Record<DeckId, HTMLElement[]> = { A: [], B: [] };
  private vuLastLit: Record<DeckId, number> = { A: -1, B: -1 };
  private elCache = new Map<string, HTMLElement>();
  private toastTimer = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor(engine: SpectralCockpitEngine) {
    this.engine = engine;
    this.loadPreferences();

    const mount = document.getElementById('root') ?? document.body;
    mount.innerHTML = '';
    this.root = mount;

    this.consoleEl = document.createElement('div');
    this.consoleEl.className = 'artss-app';
    this.root.appendChild(this.consoleEl);

    this.applyThemeAttributes();
    this.renderShell();
    this.bindGlobalEvents();
    this.initServices();

    this.engine.subscribe(() => {
      this.syncDiscreteState();
    });

    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  private t(ru: string, en: string): string {
    return this.lang === 'ru' ? ru : en;
  }

  private loadPreferences(): void {
    try {
      const savedLang = localStorage.getItem('artss_lang');
      if (savedLang === 'ru' || savedLang === 'en') this.lang = savedLang;

      const savedSkin = localStorage.getItem('artss_edj_skin');
      if (isEdjSkinId(savedSkin)) {
        this.skin = savedSkin;
      } else {
        this.skin = 'pure-white';
      }

      const savedJog = localStorage.getItem('artss_jog_theme');
      if (isJogThemeId(savedJog)) this.jogTheme = savedJog;

      this.jogColorA = localStorage.getItem('artss_jog_col_a') || null;
      this.jogColorB = localStorage.getItem('artss_jog_col_b') || null;
    } catch {
      this.skin = 'pure-white';
    }
  }

  private applyThemeAttributes(): void {
    const def = getEdjSkinDef(this.skin);
    document.documentElement.dataset.skin = this.skin;
    document.documentElement.classList.toggle('dark', !def.isLight);
    this.consoleEl.dataset.skin = this.skin;
    this.consoleEl.style.setProperty('--accent-a', this.jogColorA ?? def.accentA);
    this.consoleEl.style.setProperty('--accent-b', this.jogColorB ?? def.accentB);
    this.consoleEl.style.setProperty('--deck-plate-a', def.deckPlateA);
    this.consoleEl.style.setProperty('--deck-plate-b', def.deckPlateB);
    pwaService.syncThemeColor(def.themeColor, def.isLight);
  }

  private initServices(): void {
    pwaService.start();
    pwaService.subscribe((snap) => {
      const wasOnline = this.pwaSnap.isOnline;
      this.pwaSnap = snap;
      if (wasOnline && !snap.isOnline) {
        this.showToast(this.t('Офлайн-режим', 'Offline mode'));
      } else if (!wasOnline && snap.isOnline) {
        this.showToast(this.t('Сеть восстановлена', 'Back online'));
      }
      this.refreshDrawerContent();
    });

    void deepFileVault.refreshIndex();
    deepFileVault.subscribe((tracks) => {
      this.vaultTracks = tracks;
      this.refreshDrawerContent();
    });

    deepFileVault.hookLaunchQueue({
      onAudioFiles: async (files) => {
        await this.importAudioFiles(files);
      },
      onProjectFile: (project, fileName) => {
        this.applyProjectSnapshot(project, fileName);
      },
    });
  }

  private getJogVisualOptions(): JogVisualOptions {
    return {
      skin: this.skin,
      jogTheme: this.jogTheme,
      jogColorA: this.jogColorA,
      jogColorB: this.jogColorB,
    };
  }

  private resolveJogPalette(deckId: DeckId): JogPalette {
    return resolveJogPalette(deckId, this.getJogVisualOptions());
  }

  private renderVuLadderHTML(deckId: DeckId): string {
    const segs = Array.from({ length: 10 }, (_, idx) => {
      const zone = idx >= 8 ? 'peak' : idx >= 6 ? 'warm' : 'norm';
      return `<i class="artss-vu-led artss-vu-led--${zone}" data-vu-led="${deckId}:${idx}"></i>`;
    }).join('');
    return `<div class="artss-vu-ladder" aria-hidden="true">${segs}</div>`;
  }

  private renderDeckCardHTML(deckId: DeckId): string {
    const s = this.engine.state;
    const d = s.decks[deckId];
    const lower = deckId.toLowerCase();
    const pal = this.resolveJogPalette(deckId);
    const isLightSkin = getEdjSkinDef(this.skin).isLight;
    const prog = d.duration > 0 ? clamp(d.currentTime / d.duration, 0, 1) : 0;
    const pitchTxt =
      Math.abs(d.pitchOffsetPercent) < 0.05
        ? '0.0%'
        : `${d.pitchOffsetPercent > 0 ? '+' : ''}${d.pitchOffsetPercent.toFixed(1)}%`;

    const tabs: Array<{ key: Exclude<DeckTab, null>; label: string; live: boolean }> = [
      { key: 'EQ', label: 'EQ', live: d.killLow || d.killMid || d.killHigh || Math.abs(d.filter - 0.5) > 0.03 },
      { key: 'LOOP', label: 'LOOP', live: d.loopBeats > 0 || d.loopRollBeats > 0 },
      { key: 'FX', label: 'FX', live: s.activeFx !== null },
      { key: 'CUES', label: 'CUES', live: d.hotCues.some((c) => c !== null) },
    ];

    return `
      <section class="artss-deck-card artss-deck-card--${lower}" data-deck-card="${deckId}">
        <div class="artss-deck-head">
          <button type="button" class="artss-track-btn" data-load-deck="${deckId}" title="${this.t('Загрузить трек', 'Load track')}">
            <span class="artss-deck-badge artss-deck-badge--${lower}">${deckId}</span>
            <span class="artss-track-meta">
              <strong class="artss-track-name" data-el="title-${deckId}">${escapeHtml(d.title)}</strong>
              <span class="artss-track-sub">
                <span data-el="time-${deckId}" data-toggle-time="${deckId}">${formatTime(d.currentTime)}</span>
                <span>·</span>
                <span>${escapeHtml(d.camelotKey)}</span>
              </span>
            </span>
          </button>

          <div class="artss-bpm-pill artss-bpm-pill--${lower}" data-pitch-drag="${deckId}" title="${this.t('Тяните вверх/вниз для BPM · Двойной тап = 0%', 'Drag for pitch · Double-tap = 0%')}">
            <strong data-el="bpm-${deckId}">${d.bpm.toFixed(1)}</strong>
            <span data-el="pitch-${deckId}">${pitchTxt}</span>
          </div>
        </div>

        <div class="artss-scrub" data-scrub="${deckId}" title="${this.t('Перемотка', 'Seek')}">
          <div class="artss-scrub-rail">
            <div class="artss-scrub-fill artss-scrub-fill--${lower}" data-el="prog-${deckId}" style="transform:scaleX(${prog.toFixed(4)})"></div>
          </div>
        </div>

        <div class="artss-platter-stage">
          <div class="artss-nudge-pair">
            <button type="button" class="artss-nudge-btn" data-nudge="${deckId}:-0.35" aria-label="Slower">−</button>
            <button type="button" class="artss-nudge-btn" data-nudge="${deckId}:0.35" aria-label="Faster">+</button>
          </div>

          <div class="artss-tonearm ${d.isPlaying ? 'is-playing' : ''}" data-el="tonearm-${deckId}" data-tonearm-host="${deckId}" aria-hidden="true">
            ${buildTonearmSvg(deckId, isLightSkin, pal.ringCol)}
          </div>

          <div
            class="artss-jog artss-jog--${lower} ${d.isPlaying ? 'is-playing' : ''}"
            data-jog="${deckId}"
            data-el="jog-${deckId}"
          >
            <canvas class="artss-jog-ring" data-jog-ring="${deckId}" aria-hidden="true"></canvas>
            <div class="artss-platter-disc" data-el="platter-${deckId}" style="background:${pal.platterBg}">
              <div class="artss-platter-art" data-platter-art="${deckId}">${buildPlatterSvg(deckId, pal)}</div>
              <div class="artss-spindle" data-el="spindle-${deckId}" style="background:${pal.spindleBg};border-color:${pal.ringCol};color:${pal.spindleInk}">
                <span class="artss-spindle-brand">ARTSS</span>
                <span class="artss-spindle-deck">${deckId}</span>
                <span class="artss-spindle-pin" aria-hidden="true"></span>
              </div>
            </div>
            <div class="artss-platter-sheen" aria-hidden="true"></div>
          </div>
        </div>

        <div class="artss-deck-tools">
          ${tabs
            .map(
              (tb) => `
                <button
                  type="button"
                  class="artss-tool-btn ${this.activeSheet?.deck === deckId && this.activeSheet?.tab === tb.key ? 'is-active' : ''} ${tb.live ? 'is-live' : ''}"
                  data-deck-tab="${deckId}:${tb.key}"
                >
                  <span>${tb.label}</span>
                  <i class="artss-live-dot" aria-hidden="true"></i>
                </button>
              `
            )
            .join('')}
        </div>
      </section>
    `;
  }

  private renderShell(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const ma = s.mixAuto;
    const volA = clamp(dA.volume / 1.15, 0, 1);
    const volB = clamp(dB.volume / 1.15, 0, 1);

    const playIcon = `
      <svg xmlns="http://www.w3.org/2000/svg" class="artss-play-svg" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <polygon class="ico-play" points="7,5 19,12 7,19" fill="currentColor"/>
        <rect class="ico-pause" x="6" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/>
        <rect class="ico-pause" x="13.8" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/>
      </svg>
    `;

    this.consoleEl.innerHTML = `
      <!-- 1. ULTRA-MINIMAL PURE WHITE HEADER -->
      <header class="artss-header">
        <div class="artss-brand">
          <span class="artss-brand-dot" aria-hidden="true"></span>
          <span class="artss-brand-name">ARTSS</span>
          <span class="artss-brand-tag">DJ</span>
        </div>

        <div class="artss-header-actions">
          <button type="button" class="artss-hdr-btn" data-skins-open="1">
            ${this.t('Скины', 'Skins')}
          </button>
          <button type="button" class="artss-hdr-btn artss-hdr-btn--menu ${s.recorder.isRecording ? 'is-recording' : ''}" data-drawer-toggle="1" data-el="drawer-trigger">
            <span>${this.t('Меню', 'Menu')}</span>
            <i class="artss-rec-dot" aria-hidden="true"></i>
          </button>
        </div>
      </header>

      <!-- 2. SPACIOUS EDJING DUAL-TURNTABLE + AI CENTER MIXER -->
      <main class="artss-stage">
        ${this.renderDeckCardHTML('A')}

        <section class="artss-mixer" aria-label="Center Mixer">
          <div class="artss-fader-rack">
            ${this.renderVuLadderHTML('A')}
            <div class="artss-vfader artss-vfader--a" data-vol-fader="A" title="${this.t('Громкость A', 'Deck A Volume')}">
              <span class="artss-vfader-slot"></span>
              <span class="artss-vfader-fill" data-el="vol-fill-A" style="height:${Math.round(volA * 100)}%"></span>
              <span class="artss-vfader-cap" data-el="vol-cap-A" style="bottom:${(volA * 80).toFixed(1)}%"></span>
            </div>
            <div class="artss-vfader artss-vfader--b" data-vol-fader="B" title="${this.t('Громкость B', 'Deck B Volume')}">
              <span class="artss-vfader-slot"></span>
              <span class="artss-vfader-fill" data-el="vol-fill-B" style="height:${Math.round(volB * 100)}%"></span>
              <span class="artss-vfader-cap" data-el="vol-cap-B" style="bottom:${(volB * 80).toFixed(1)}%"></span>
            </div>
            ${this.renderVuLadderHTML('B')}
          </div>

          <div class="artss-mixer-btns">
            <button type="button" class="artss-aimix-btn ${ma.active ? 'is-live' : ''}" data-aimix="1" data-el="automix-btn">
              <span class="artss-aimix-prog" data-el="automix-prog" style="transform:scaleX(${ma.active ? ma.progress.toFixed(4) : '0'})"></span>
              <span class="artss-aimix-lbl" data-el="automix-lbl">✦ ${ma.active ? `${this.t('ИИ', 'AI')} ${ma.barsRemaining}B` : this.t('ИИ СВОДКА', 'AI MIX')}</span>
            </button>

            <button type="button" class="artss-sync-btn ${dA.isSync || dB.isSync ? 'is-synced' : ''}" data-sync-all="1" data-el="sync-btn">
              <span>SYNC</span>
              <span class="artss-sync-dots" aria-hidden="true">
                <i class="artss-sdot artss-sdot--a ${dA.isSync ? 'is-on' : ''}" data-el="sync-a"></i>
                <i class="artss-sdot artss-sdot--b ${dB.isSync ? 'is-on' : ''}" data-el="sync-b"></i>
              </span>
            </button>
          </div>
        </section>

        ${this.renderDeckCardHTML('B')}
      </main>

      <!-- 3. THUMB-ZONE TRANSPORT & MACHINED CROSSFADER DOCK -->
      <footer class="artss-dock">
        <div class="artss-dock-side">
          <button type="button" class="artss-play-btn artss-play-btn--a ${dA.isPlaying ? 'is-playing' : ''}" data-play="A" data-el="play-A" aria-label="Play Pause Deck A">
            ${playIcon}
          </button>
          <button type="button" class="artss-cue-btn" data-cue="A">CUE</button>
        </div>

        <div class="artss-xf-wrap">
          <span class="artss-xf-side artss-xf-side--a">A</span>
          <div class="artss-xf-track" data-crossfader="1" data-el="xf-track" style="--xf:${(s.crossfader * 100).toFixed(1)}%">
            <span class="artss-xf-center-mark" aria-hidden="true"></span>
            <span class="artss-xf-cap" data-el="xf-cap"></span>
          </div>
          <span class="artss-xf-side artss-xf-side--b">B</span>
        </div>

        <div class="artss-dock-side artss-dock-side--b">
          <button type="button" class="artss-cue-btn" data-cue="B">CUE</button>
          <button type="button" class="artss-play-btn artss-play-btn--b ${dB.isPlaying ? 'is-playing' : ''}" data-play="B" data-el="play-B" aria-label="Play Pause Deck B">
            ${playIcon}
          </button>
        </div>
      </footer>

      <!-- 4. IPHONE BOTTOM SHEET FOR DECK TOOLS (EQ · LOOP · FX · CUES) -->
      <div class="artss-sheet-overlay ${this.activeSheet ? 'is-open' : ''}" data-el="sheet-overlay" aria-hidden="${this.activeSheet ? 'false' : 'true'}">
        <div class="artss-backdrop" data-sheet-close="1"></div>
        <div class="artss-sheet-container" data-el="sheet-host">
          ${this.activeSheet ? renderDeckSheetHTML(this.activeSheet.deck, this.activeSheet.tab, { engine: this.engine, lang: this.lang, activeLoopPreset: this.activeLoopPreset }) : ''}
        </div>
      </div>

      <!-- 5. LUXURY DECK & TURNTABLE SKINS BOTTOM SHEET -->
      <div class="artss-sheet-overlay ${this.skinsOpen ? 'is-open' : ''}" data-el="skins-overlay" aria-hidden="${this.skinsOpen ? 'false' : 'true'}">
        <div class="artss-backdrop" data-skins-close="1"></div>
        <div class="artss-sheet-container" data-el="skins-host">
          ${this.skinsOpen ? this.buildSkinsHTML() : ''}
        </div>
      </div>

      <!-- 6. CLEAN MINIMALIST MENU SHEET / DRAWER -->
      <div class="artss-drawer-overlay ${this.drawerOpen ? 'is-open' : ''}" data-el="drawer-overlay" aria-hidden="${this.drawerOpen ? 'false' : 'true'}">
        <div class="artss-backdrop" data-drawer-close="1"></div>
        <aside class="artss-drawer" role="dialog" aria-label="ARTSS Menu">
          <div class="artss-sheet-grab" aria-hidden="true"></div>
          <div class="artss-drawer-head">
            <span class="artss-drawer-title">${this.t('Меню ARTSS', 'ARTSS Menu')}</span>
            <button type="button" class="artss-sheet-close" data-drawer-close="1" aria-label="Close">×</button>
          </div>
          <div class="artss-drawer-body" data-el="drawer-body">
            ${this.buildDrawerHTML()}
          </div>
        </aside>
      </div>

      <div class="artss-toast" data-el="toast" aria-live="polite"></div>
    `;

    this.rebuildCaches();
    this.bindConsoleInteractions();
    this.bindDrawerInteractions();
    if (this.activeSheet) this.bindSheetInteractions();
    if (this.skinsOpen) this.bindSkinsInteractions();
  }

  private buildSkinsHTML(): string {
    return renderSkinsSheetHTML({
      lang: this.lang,
      skin: this.skin,
      jogTheme: this.jogTheme,
      jogColorA: this.jogColorA,
      jogColorB: this.jogColorB,
      jogColorTarget: this.jogColorTarget,
    });
  }

  private buildDrawerHTML(): string {
    const rec = this.engine.state.recorder;
    const bars = this.engine.state.mixAuto.transitionBars;
    return renderConsoleDrawerBodyHTML({
      lang: this.lang,
      isLight: getEdjSkinDef(this.skin).isLight,
      isRecording: rec.isRecording,
      recordingDurationLabel: formatTime(rec.durationSec),
      hasWav: Boolean(rec.lastRecordingUrl && rec.lastRecordingBlob),
      pwa: this.pwaSnap,
      iosGuideOpen: this.iosGuideOpen,
      vaultTracks: this.vaultTracks,
      transitionBars: bars === 4 || bars === 16 ? bars : 8,
    });
  }

  private rebuildCaches(): void {
    this.elCache.clear();
    this.textCache.clear();
    this.styleCache.clear();
    this.classCache.clear();
    this.vuLastLit.A = -1;
    this.vuLastLit.B = -1;
    this.ringSig.A = '';
    this.ringSig.B = '';

    this.consoleEl.querySelectorAll<HTMLElement>('[data-el]').forEach((el) => {
      const k = el.dataset.el;
      if (k) this.elCache.set(k, el);
    });

    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const canvas = this.consoleEl.querySelector<HTMLCanvasElement>(`[data-jog-ring="${deck}"]`);
      this.ringCanvas[deck] = canvas;
      this.ringCtx[deck] = canvas ? canvas.getContext('2d') : null;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width >= 24) this.ringSize[deck] = Math.min(rect.width, rect.height);
      }

      const leds: HTMLElement[] = [];
      for (let i = 0; i < 10; i++) {
        const led = this.consoleEl.querySelector<HTMLElement>(`[data-vu-led="${deck}:${i}"]`);
        if (led) leds.push(led);
      }
      this.vuLeds[deck] = leds;
    });

    if (this.resizeObserver) this.resizeObserver.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const deck = (entry.target as HTMLElement).dataset.jogRing as DeckId | undefined;
          if (deck === 'A' || deck === 'B') {
            const sz = Math.min(entry.contentRect.width, entry.contentRect.height);
            if (sz >= 24) {
              this.ringSize[deck] = sz;
              this.ringSig[deck] = '';
            }
          }
        }
      });
      if (this.ringCanvas.A) this.resizeObserver.observe(this.ringCanvas.A);
      if (this.ringCanvas.B) this.resizeObserver.observe(this.ringCanvas.B);
    }
  }

  // ===========================================================================
  // INTERACTIONS & GEMINI AI MIX DIRECTOR
  // ===========================================================================

  private async triggerAiAutoMix(): Promise<void> {
    if (this.engine.state.mixAuto.active) {
      this.engine.manualTakeover();
      this.showToast(this.t('Ручное управление', 'Manual takeover'));
      return;
    }
    if (this.aiMixPending) return;

    this.aiMixPending = true;
    await this.engine.initAudio();
    this.setClass('automix-btn', 'is-thinking', true);
    this.setText('automix-lbl', `✦ ${this.t('ИИ АНАЛИЗ…', 'AI MIXING…')}`);

    try {
      const dA = this.engine.state.decks.A;
      const dB = this.engine.state.decks.B;
      let fromDeck = dA;
      let toDeck = dB;
      if (dB.isPlaying && !dA.isPlaying) {
        fromDeck = dB;
        toDeck = dA;
      } else if (!dA.isPlaying && !dB.isPlaying && this.engine.state.crossfader > 0.5) {
        fromDeck = dB;
        toDeck = dA;
      } else if (dA.isPlaying && dB.isPlaying && this.engine.state.crossfader > 0.5) {
        fromDeck = dB;
        toDeck = dA;
      }

      const plan = await requestAiMixPlan(fromDeck, toDeck);
      await this.engine.executeAiMixPlan(plan);
      this.showToast(this.lang === 'ru' ? plan.reasonRu : plan.reasonEn);
    } catch {
      await this.engine.startMixAuto();
    } finally {
      this.aiMixPending = false;
      this.setClass('automix-btn', 'is-thinking', false);
      this.syncDiscreteState();
    }
  }

  private bindConsoleInteractions(): void {
    const ensureAudio = () => {
      void this.engine.initAudio();
    };

    this.consoleEl.querySelector<HTMLElement>('[data-skins-open]')?.addEventListener('click', () => {
      this.setSkinsOpen(true);
    });
    this.consoleEl.querySelectorAll<HTMLElement>('[data-skins-close]').forEach((el) => {
      el.addEventListener('click', () => this.setSkinsOpen(false));
    });

    this.consoleEl.querySelector<HTMLElement>('[data-drawer-toggle]')?.addEventListener('click', () => {
      this.setDrawerOpen(!this.drawerOpen);
    });
    this.consoleEl.querySelectorAll<HTMLElement>('[data-drawer-close]').forEach((el) => {
      el.addEventListener('click', () => this.setDrawerOpen(false));
    });

    this.consoleEl.querySelectorAll<HTMLElement>('[data-sheet-close]').forEach((el) => {
      el.addEventListener('click', () => this.closeDeckSheet());
    });

    // Deck Load
    this.consoleEl.querySelectorAll<HTMLElement>('[data-load-deck]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        if ((e.target as HTMLElement)?.closest('[data-toggle-time]')) return;
        const deck = btn.dataset.loadDeck as DeckId;
        void this.promptLoadTrackForDeck(deck);
      });
    });

    // Time Elapsed/Remaining toggle
    this.consoleEl.querySelectorAll<HTMLElement>('[data-toggle-time]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const deck = el.dataset.toggleTime as DeckId;
        this.deckTimeRemain[deck] = !this.deckTimeRemain[deck];
      });
    });

    // Play / Cue / Nudge / Sync / AI AutoMix
    this.consoleEl.querySelectorAll<HTMLElement>('[data-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        this.engine.togglePlay(btn.dataset.play as DeckId);
      });
    });

    this.consoleEl.querySelectorAll<HTMLElement>('[data-cue]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        this.engine.cueDeck(btn.dataset.cue as DeckId);
      });
    });

    this.consoleEl.querySelectorAll<HTMLElement>('[data-nudge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [d, amt] = (btn.dataset.nudge ?? '').split(':');
        if (d === 'A' || d === 'B') this.engine.nudgePitch(d, Number(amt) || 0);
      });
    });

    this.consoleEl.querySelector<HTMLElement>('[data-sync-all]')?.addEventListener('click', () => {
      ensureAudio();
      const s = this.engine.state;
      const target: DeckId = s.decks.A.isPlaying && !s.decks.B.isPlaying ? 'B' : s.decks.B.isPlaying && !s.decks.A.isPlaying ? 'A' : 'B';
      this.engine.syncDeck(target);
      this.showToast(`${this.t('BPM синхронизирован', 'BPM Synced')} · ${this.engine.state.decks[target].bpm.toFixed(1)}`);
    });

    this.consoleEl.querySelector<HTMLElement>('[data-aimix]')?.addEventListener('click', () => {
      void this.triggerAiAutoMix();
    });

    // Deck Tool Tabs -> Spacious Bottom Sheet
    this.consoleEl.querySelectorAll<HTMLElement>('[data-deck-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [deck, tab] = (btn.dataset.deckTab ?? '').split(':') as [DeckId, Exclude<DeckTab, null>];
        if (!deck || !tab) return;
        if (this.activeSheet?.deck === deck && this.activeSheet?.tab === tab) {
          this.closeDeckSheet();
        } else {
          this.openDeckSheet(deck, tab);
        }
      });
    });

    // BPM Pitch Drag
    this.consoleEl.querySelectorAll<HTMLElement>('[data-pitch-drag]').forEach((box) => {
      const deck = box.dataset.pitchDrag as DeckId;
      let dragging = false;
      let startY = 0;
      let startPitch = 0;
      let lastTap = 0;

      box.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setPitch(deck, 0);
          lastTap = 0;
          return;
        }
        lastTap = now;
        dragging = true;
        startY = e.clientY;
        startPitch = this.engine.state.decks[deck].pitchOffsetPercent;
        box.setPointerCapture(e.pointerId);
      });

      box.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const delta = (startY - e.clientY) * 0.08;
        this.engine.setPitch(deck, clamp(startPitch + delta, -12, 12));
      });

      const end = () => {
        dragging = false;
      };
      box.addEventListener('pointerup', end);
      box.addEventListener('pointercancel', end);
    });

    // Scrub Bar
    this.consoleEl.querySelectorAll<HTMLElement>('[data-scrub]').forEach((el) => {
      const deck = el.dataset.scrub as DeckId;
      let active = false;
      const seekAt = (clientX: number) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) return;
        const norm = clamp((clientX - rect.left) / rect.width, 0, 1);
        this.engine.seekDeck(deck, norm * this.engine.state.decks[deck].duration);
      };
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        active = true;
        el.setPointerCapture(e.pointerId);
        seekAt(e.clientX);
      });
      el.addEventListener('pointermove', (e) => {
        if (active) seekAt(e.clientX);
      });
      const stop = () => {
        active = false;
      };
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
    });

    // Volume Faders
    this.consoleEl.querySelectorAll<HTMLElement>('[data-vol-fader]').forEach((el) => {
      const deck = el.dataset.volFader as DeckId;
      let active = false;
      let lastTap = 0;
      const updateAt = (clientY: number) => {
        const rect = el.getBoundingClientRect();
        if (rect.height <= 0) return;
        const norm = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
        this.engine.setDeckVolume(deck, norm * 1.15);
      };
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setDeckVolume(deck, 0.92);
          lastTap = 0;
          return;
        }
        lastTap = now;
        active = true;
        el.setPointerCapture(e.pointerId);
        updateAt(e.clientY);
      });
      el.addEventListener('pointermove', (e) => {
        if (active) updateAt(e.clientY);
      });
      const stop = () => {
        active = false;
      };
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
    });

    // Crossfader
    const xfEl = this.consoleEl.querySelector<HTMLElement>('[data-crossfader]');
    if (xfEl) {
      let active = false;
      let lastTap = 0;
      const updateAt = (clientX: number) => {
        const rect = xfEl.getBoundingClientRect();
        if (rect.width <= 0) return;
        this.engine.setCrossfader(clamp((clientX - rect.left) / rect.width, 0, 1), true);
      };
      xfEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setCrossfader(0.5, true);
          lastTap = 0;
          return;
        }
        lastTap = now;
        active = true;
        xfEl.setPointerCapture(e.pointerId);
        updateAt(e.clientX);
      });
      xfEl.addEventListener('pointermove', (e) => {
        if (active) updateAt(e.clientX);
      });
      const stop = () => {
        active = false;
      };
      xfEl.addEventListener('pointerup', stop);
      xfEl.addEventListener('pointercancel', stop);
    }

    // Turntable Jog Scratch Physics
    this.consoleEl.querySelectorAll<HTMLElement>('[data-jog]').forEach((jog) => {
      const deck = jog.dataset.jog as DeckId;
      let active = false;
      let prevAngle = 0;
      let lastTap = 0;
      let moved = false;

      const angleOf = (clientX: number, clientY: number) => {
        const rect = jog.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        return Math.atan2(clientY - cy, clientX - cx) * (180 / Math.PI);
      };

      jog.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        active = true;
        moved = false;
        prevAngle = angleOf(e.clientX, e.clientY);
        this.engine.beginJogTouch(deck);
        jog.setPointerCapture(e.pointerId);
      });

      jog.addEventListener('pointermove', (e) => {
        if (!active) return;
        const cur = angleOf(e.clientX, e.clientY);
        let delta = cur - prevAngle;
        if (delta > 180) delta -= 360;
        if (delta < -180) delta += 360;
        prevAngle = cur;
        if (Math.abs(delta) > 0.6) moved = true;
        this.engine.rotateJog(deck, delta);
      });

      const release = () => {
        if (!active) return;
        active = false;
        this.engine.releaseJog(deck);
        if (!moved) {
          const now = performance.now();
          if (now - lastTap < 320) {
            this.engine.togglePlay(deck);
            lastTap = 0;
          } else {
            lastTap = now;
          }
        }
      };

      jog.addEventListener('pointerup', release);
      jog.addEventListener('pointercancel', release);
    });
  }

  private openDeckSheet(deck: DeckId, tab: Exclude<DeckTab, null>): void {
    this.activeSheet = { deck, tab };
    this.skinsOpen = false;
    this.drawerOpen = false;
    this.refreshSheetOverlay();
    this.syncOverlayClasses();
  }

  private closeDeckSheet(): void {
    this.activeSheet = null;
    this.syncOverlayClasses();
  }

  private setSkinsOpen(open: boolean): void {
    this.skinsOpen = open;
    if (open) {
      this.activeSheet = null;
      this.drawerOpen = false;
      this.refreshSkinsContent();
    }
    this.syncOverlayClasses();
  }

  private setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    if (open) {
      this.activeSheet = null;
      this.skinsOpen = false;
      this.refreshDrawerContent();
    }
    this.syncOverlayClasses();
  }

  private syncOverlayClasses(): void {
    const sh = this.elCache.get('sheet-overlay');
    if (sh) {
      sh.classList.toggle('is-open', Boolean(this.activeSheet));
      sh.setAttribute('aria-hidden', this.activeSheet ? 'false' : 'true');
    }
    const sk = this.elCache.get('skins-overlay');
    if (sk) {
      sk.classList.toggle('is-open', this.skinsOpen);
      sk.setAttribute('aria-hidden', this.skinsOpen ? 'false' : 'true');
    }
    const dr = this.elCache.get('drawer-overlay');
    if (dr) {
      dr.classList.toggle('is-open', this.drawerOpen);
      dr.setAttribute('aria-hidden', this.drawerOpen ? 'false' : 'true');
    }
    this.consoleEl.querySelectorAll<HTMLElement>('[data-deck-tab]').forEach((btn) => {
      const [d, t] = (btn.dataset.deckTab ?? '').split(':');
      btn.classList.toggle(
        'is-active',
        Boolean(this.activeSheet && this.activeSheet.deck === d && this.activeSheet.tab === t)
      );
    });
  }

  private refreshSheetOverlay(): void {
    const host = this.elCache.get('sheet-host');
    if (!host) return;
    if (!this.activeSheet) {
      host.innerHTML = '';
      return;
    }
    host.innerHTML = renderDeckSheetHTML(this.activeSheet.deck, this.activeSheet.tab, {
      engine: this.engine,
      lang: this.lang,
      activeLoopPreset: this.activeLoopPreset,
    });
    host.querySelectorAll<HTMLElement>('[data-el]').forEach((el) => {
      if (el.dataset.el) this.elCache.set(el.dataset.el, el);
    });
    this.bindSheetInteractions();
  }

  private bindSheetInteractions(): void {
    const host = this.elCache.get('sheet-host');
    if (!host) return;
    const ensureAudio = () => {
      void this.engine.initAudio();
    };

    host.querySelector<HTMLElement>('[data-sheet-close]')?.addEventListener('click', () => {
      this.closeDeckSheet();
    });

    // EQ Faders
    host.querySelectorAll<HTMLElement>('[data-eq-fader]').forEach((fader) => {
      const [deck, band] = (fader.dataset.eqFader ?? '').split(':') as [DeckId, 'low' | 'mid' | 'high'];
      let active = false;
      let lastTap = 0;
      const updateAt = (clientY: number) => {
        const rect = fader.getBoundingClientRect();
        if (rect.height <= 0) return;
        const norm = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
        this.engine.setDeckEQ(deck, band, -12 + norm * 24);
      };
      fader.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setDeckEQ(deck, band, 0);
          lastTap = 0;
          return;
        }
        lastTap = now;
        active = true;
        fader.setPointerCapture(e.pointerId);
        updateAt(e.clientY);
      });
      fader.addEventListener('pointermove', (e) => {
        if (active) updateAt(e.clientY);
      });
      const stop = () => {
        active = false;
      };
      fader.addEventListener('pointerup', stop);
      fader.addEventListener('pointercancel', stop);
    });

    // EQ Kill & Reset
    host.querySelectorAll<HTMLElement>('[data-eq-kill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deck, band] = (btn.dataset.eqKill ?? '').split(':') as [DeckId, 'low' | 'mid' | 'high'];
        this.engine.toggleDeckEQKill(deck, band);
        this.refreshSheetOverlay();
      });
    });

    host.querySelector<HTMLElement>('[data-eq-reset]')?.addEventListener('click', (e) => {
      const deck = (e.currentTarget as HTMLElement).dataset.eqReset as DeckId;
      this.engine.setDeckEQ(deck, 'low', 0);
      this.engine.setDeckEQ(deck, 'mid', 0);
      this.engine.setDeckEQ(deck, 'high', 0);
      this.engine.setDeckFilter(deck, 0.5);
      const d = this.engine.state.decks[deck];
      if (d.killLow) this.engine.toggleDeckEQKill(deck, 'low');
      if (d.killMid) this.engine.toggleDeckEQKill(deck, 'mid');
      if (d.killHigh) this.engine.toggleDeckEQKill(deck, 'high');
      this.refreshSheetOverlay();
    });

    host.querySelector<HTMLElement>('[data-bass-swap]')?.addEventListener('click', () => {
      ensureAudio();
      this.engine.swapBassStems();
      this.showToast(this.t('Обмен басом A ↔ B', 'Club Bass Swap A ↔ B'));
    });

    // Color Filter
    const fltTrack = host.querySelector<HTMLElement>('[data-deck-filter]');
    if (fltTrack) {
      const deck = fltTrack.dataset.deckFilter as DeckId;
      let active = false;
      let lastTap = 0;
      const updateAt = (clientX: number) => {
        const rect = fltTrack.getBoundingClientRect();
        if (rect.width <= 0) return;
        this.engine.setDeckFilter(deck, clamp((clientX - rect.left) / rect.width, 0, 1));
      };
      fltTrack.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setDeckFilter(deck, 0.5);
          lastTap = 0;
          return;
        }
        lastTap = now;
        active = true;
        fltTrack.setPointerCapture(e.pointerId);
        updateAt(e.clientX);
      });
      fltTrack.addEventListener('pointermove', (e) => {
        if (active) updateAt(e.clientX);
      });
      const stop = () => {
        active = false;
      };
      fltTrack.addEventListener('pointerup', stop);
      fltTrack.addEventListener('pointercancel', stop);
    }

    // Loop controls
    host.querySelectorAll<HTMLElement>('[data-loop-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deck, beatsStr] = (btn.dataset.loopSet ?? '').split(':');
        const deckId = deck as DeckId;
        const beats = Number(beatsStr);
        this.clearLoopRiser(deckId);
        if (Math.abs(this.engine.state.decks[deckId].loopBeats - beats) < 0.01) {
          this.engine.clearLoop(deckId);
        } else {
          this.engine.setAutoLoop(deckId, beats);
        }
        this.refreshSheetOverlay();
      });
    });

    host.querySelectorAll<HTMLElement>('[data-loop-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deck, id] = (btn.dataset.loopPreset ?? '').split(':') as [DeckId, LoopPresetId];
        this.triggerLoopPreset(deck, id);
      });
    });

    host.querySelectorAll<HTMLElement>('[data-loop-mod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deck, action] = (btn.dataset.loopMod ?? '').split(':');
        const deckId = deck as DeckId;
        this.clearLoopRiser(deckId);
        if (action === 'half') this.engine.halveLoop(deckId);
        else if (action === 'double') this.engine.doubleLoop(deckId);
        else this.engine.clearLoop(deckId);
        this.refreshSheetOverlay();
      });
    });

    // FX controls
    host.querySelectorAll<HTMLElement>('[data-fx-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const fx = btn.dataset.fxToggle as Exclude<ActiveFxName, null>;
        this.engine.triggerFx(fx);
        this.refreshSheetOverlay();
      });
    });

    host.querySelector<HTMLElement>('[data-fx-clear]')?.addEventListener('click', () => {
      this.engine.setFxMomentary(null);
      this.refreshSheetOverlay();
    });

    host.querySelector<HTMLElement>('[data-vinyl-brake]')?.addEventListener('click', (e) => {
      ensureAudio();
      const deck = (e.currentTarget as HTMLElement).dataset.vinylBrake as DeckId;
      this.engine.triggerVinylBrake(deck);
    });

    const xyPad = host.querySelector<HTMLElement>('[data-xy-pad]');
    if (xyPad) {
      let active = false;
      const updateAt = (clientX: number, clientY: number) => {
        const rect = xyPad.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const x = clamp((clientX - rect.left) / rect.width, 0, 1);
        const y = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
        this.engine.setXYPad(x, y, true);
        const dot = host.querySelector<HTMLElement>('[data-el="xy-dot"]');
        if (dot) {
          dot.style.left = `${Math.round(x * 100)}%`;
          dot.style.top = `${Math.round((1 - y) * 100)}%`;
        }
      };
      xyPad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        if (!this.engine.state.activeFx) this.engine.triggerFx('echo');
        active = true;
        xyPad.setPointerCapture(e.pointerId);
        updateAt(e.clientX, e.clientY);
      });
      xyPad.addEventListener('pointermove', (e) => {
        if (active) updateAt(e.clientX, e.clientY);
      });
      const stop = () => {
        if (!active) return;
        active = false;
        this.engine.setXYPad(this.engine.state.xyPad.x, this.engine.state.xyPad.y, false);
      };
      xyPad.addEventListener('pointerup', stop);
      xyPad.addEventListener('pointercancel', stop);
    }

    // Hot Cues
    host.querySelectorAll<HTMLElement>('[data-hot-cue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deck, slotStr] = (btn.dataset.hotCue ?? '').split(':');
        this.engine.jumpHotCue(deck as DeckId, Number(slotStr) || 0);
        this.refreshSheetOverlay();
      });
    });

    host.querySelectorAll<HTMLElement>('[data-hot-cue-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [deck, slotStr] = (btn.dataset.hotCueClear ?? '').split(':');
        this.engine.clearHotCue(deck as DeckId, Number(slotStr) || 0);
        this.refreshSheetOverlay();
      });
    });

    host.querySelector<HTMLElement>('[data-slip-toggle]')?.addEventListener('click', (e) => {
      const deck = (e.currentTarget as HTMLElement).dataset.slipToggle as DeckId;
      this.engine.toggleSlipMode(deck);
      this.refreshSheetOverlay();
    });

    host.querySelectorAll<HTMLElement>('[data-beat-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deck, beatsStr] = (btn.dataset.beatJump ?? '').split(':');
        this.engine.beatJump(deck as DeckId, Number(beatsStr) || 0);
      });
    });
  }

  private clearLoopRiser(deckId: DeckId): void {
    for (const id of this.loopRiserTimers[deckId]) window.clearTimeout(id);
    this.loopRiserTimers[deckId] = [];
    this.activeLoopPreset[deckId] = null;
  }

  private triggerLoopPreset(deckId: DeckId, presetId: LoopPresetId): void {
    const preset = LOOP_PERFORMANCE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    if (this.activeLoopPreset[deckId] === presetId) {
      this.clearLoopRiser(deckId);
      this.engine.clearLoop(deckId);
      this.refreshSheetOverlay();
      return;
    }
    this.clearLoopRiser(deckId);
    this.activeLoopPreset[deckId] = presetId;
    this.engine.setAutoLoop(deckId, preset.beats);
    if (preset.echo) this.engine.setFxMomentary('echo');
    if (preset.escalate) {
      const beatMs = (60 / Math.max(60, this.engine.state.decks[deckId].bpm)) * 1000;
      const steps = [0.5, 0.25, 0.125];
      steps.forEach((b, idx) => {
        const tid = window.setTimeout(() => {
          if (this.activeLoopPreset[deckId] === presetId) {
            this.engine.setAutoLoop(deckId, b);
          }
        }, Math.round(beatMs * 2 * (idx + 1)));
        this.loopRiserTimers[deckId].push(tid);
      });
    }
    this.refreshSheetOverlay();
  }

  // ===========================================================================
  // LUXURY SKINS SHEET
  // ===========================================================================

  private refreshSkinsContent(): void {
    const host = this.elCache.get('skins-host');
    if (!host) return;
    host.innerHTML = this.buildSkinsHTML();
    this.bindSkinsInteractions();
  }

  private bindSkinsInteractions(): void {
    const host = this.elCache.get('skins-host');
    if (!host) return;

    host.querySelector<HTMLElement>('[data-skins-close]')?.addEventListener('click', () => {
      this.setSkinsOpen(false);
    });

    host.querySelectorAll<HTMLElement>('[data-set-skin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sk = btn.dataset.setSkin;
        if (isEdjSkinId(sk)) this.setSkin(sk);
      });
    });

    host.querySelectorAll<HTMLElement>('[data-set-jog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jt = btn.dataset.setJog;
        if (isJogThemeId(jt)) this.setJogTheme(jt);
      });
    });

    host.querySelectorAll<HTMLElement>('[data-ring-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tgt = btn.dataset.ringTarget as DeckId | 'BOTH';
        if (tgt === 'A' || tgt === 'B' || tgt === 'BOTH') {
          this.jogColorTarget = tgt;
          this.refreshSkinsContent();
        }
      });
    });

    host.querySelectorAll<HTMLElement>('[data-set-ring-col]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.setRingCol || null;
        if (this.jogColorTarget === 'BOTH') {
          this.setJogRingColor('A', hex);
          this.setJogRingColor('B', hex);
        } else {
          this.setJogRingColor(this.jogColorTarget, hex);
        }
      });
    });
  }

  private setSkin(skin: EdjSkinId): void {
    this.skin = skin;
    try {
      localStorage.setItem('artss_edj_skin', skin);
    } catch {
      // ignore
    }
    this.applyThemeAttributes();
    this.refreshAllPlatters();
    if (this.skinsOpen) this.refreshSkinsContent();
    if (this.drawerOpen) this.refreshDrawerContent();
  }

  private setJogTheme(theme: JogThemeId): void {
    this.jogTheme = theme;
    try {
      localStorage.setItem('artss_jog_theme', theme);
    } catch {
      // ignore
    }
    this.refreshAllPlatters();
    if (this.skinsOpen) this.refreshSkinsContent();
  }

  private setJogRingColor(deckId: DeckId, hex: string | null): void {
    if (deckId === 'A') this.jogColorA = hex;
    else this.jogColorB = hex;
    try {
      const key = deckId === 'A' ? 'artss_jog_col_a' : 'artss_jog_col_b';
      if (hex) localStorage.setItem(key, hex);
      else localStorage.removeItem(key);
    } catch {
      // ignore
    }
    this.applyThemeAttributes();
    this.refreshAllPlatters();
    if (this.skinsOpen) this.refreshSkinsContent();
  }

  private refreshAllPlatters(): void {
    const isLightSkin = getEdjSkinDef(this.skin).isLight;
    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const pal = this.resolveJogPalette(deck);
      const disc = this.elCache.get(`platter-${deck}`);
      if (disc) disc.style.background = pal.platterBg;
      const art = this.consoleEl.querySelector<HTMLElement>(`[data-platter-art="${deck}"]`);
      if (art) art.innerHTML = buildPlatterSvg(deck, pal);
      const spindle = this.elCache.get(`spindle-${deck}`);
      if (spindle) {
        spindle.style.background = pal.spindleBg;
        spindle.style.borderColor = pal.ringCol;
        spindle.style.color = pal.spindleInk;
      }
      const tonearm = this.consoleEl.querySelector<HTMLElement>(`[data-tonearm-host="${deck}"]`);
      if (tonearm) tonearm.innerHTML = buildTonearmSvg(deck, isLightSkin, pal.ringCol);
      this.ringSig[deck] = '';
    });
  }

  // ===========================================================================
  // CLEAN DRAWER INTERACTIONS
  // ===========================================================================

  private refreshDrawerContent(): void {
    const body = this.elCache.get('drawer-body');
    if (!body) return;
    body.innerHTML = this.buildDrawerHTML();
    body.querySelectorAll<HTMLElement>('[data-el]').forEach((el) => {
      if (el.dataset.el) this.elCache.set(el.dataset.el, el);
    });
    this.bindDrawerInteractions();
  }

  private bindDrawerInteractions(): void {
    const body = this.elCache.get('drawer-body');
    if (!body) return;

    body.querySelectorAll<HTMLElement>('[data-pick-files]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.pickFiles as 'files' | 'folder' | 'project';
        void this.handleFilePick(mode);
      });
    });

    body.querySelector<HTMLElement>('[data-export-project]')?.addEventListener('click', () => {
      deepFileVault.exportProjectFile(this.buildProjectSnapshot());
      this.showToast(this.t('Проект .artss сохранён', 'Saved .artss project'));
    });

    body.querySelectorAll<HTMLElement>('[data-vault-load]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [deck, id] = (btn.dataset.vaultLoad ?? '').split(':');
        if (!id || (deck !== 'A' && deck !== 'B')) return;
        const file = await deepFileVault.getFileById(id);
        if (file) {
          await this.engine.loadCustomTrack(deck, file);
          this.showToast(`${this.t('Дека', 'Deck')} ${deck}: ${file.name}`);
          this.setDrawerOpen(false);
        }
      });
    });

    body.querySelectorAll<HTMLElement>('[data-vault-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.vaultDel;
        if (id) void deepFileVault.deleteTrack(id);
      });
    });

    body.querySelectorAll<HTMLElement>('[data-automix-bars]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bars = Number(btn.dataset.automixBars);
        if (bars === 4 || bars === 8 || bars === 16) {
          this.engine.setMixAutoBars(bars);
          this.refreshDrawerContent();
        }
      });
    });

    body.querySelector<HTMLElement>('[data-rec-toggle]')?.addEventListener('click', async () => {
      await this.engine.initAudio();
      if (this.engine.state.recorder.isRecording) {
        await this.engine.stopMasterRecording();
        this.showToast(this.t('Запись остановлена', 'Recording stopped'));
      } else {
        await this.engine.startMasterRecording();
        this.showToast(this.t('Запись WAV идёт…', 'Recording WAV…'));
      }
      this.refreshDrawerContent();
    });

    body.querySelector<HTMLElement>('[data-rec-download]')?.addEventListener('click', () => {
      const url = this.engine.state.recorder.lastRecordingUrl;
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = `artss-mix-${Date.now()}.wav`;
      a.click();
    });

    body.querySelector<HTMLElement>('[data-quick-light-dark]')?.addEventListener('click', () => {
      const next: EdjSkinId = getEdjSkinDef(this.skin).isLight ? 'cyber-milk' : 'pure-white';
      this.setSkin(next);
    });

    body.querySelector<HTMLElement>('[data-toggle-lang]')?.addEventListener('click', () => {
      this.lang = this.lang === 'ru' ? 'en' : 'ru';
      try {
        localStorage.setItem('artss_lang', this.lang);
      } catch {
        // ignore
      }
      this.renderShell();
    });

    body.querySelector<HTMLElement>('[data-pwa-install]')?.addEventListener('click', async () => {
      await pwaService.promptInstall();
      this.refreshDrawerContent();
    });

    body.querySelector<HTMLElement>('[data-pwa-ios]')?.addEventListener('click', () => {
      this.iosGuideOpen = !this.iosGuideOpen;
      this.refreshDrawerContent();
    });
  }

  private bindGlobalEvents(): void {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.activeSheet) this.closeDeckSheet();
        else if (this.skinsOpen) this.setSkinsOpen(false);
        else if (this.drawerOpen) this.setDrawerOpen(false);
      }
    });
  }

  // ===========================================================================
  // FILE LOADING & PROJECT SNAPSHOTS
  // ===========================================================================

  private async promptLoadTrackForDeck(deckId: DeckId): Promise<void> {
    void this.engine.initAudio();
    const nativeFiles = await deepFileVault.pickAudioFilesNative();
    if (nativeFiles && nativeFiles.length > 0) {
      const f = nativeFiles[0]!;
      if (isArtssProjectFile(f)) {
        const snap = await deepFileVault.parseProjectFile(f);
        if (snap) this.applyProjectSnapshot(snap, f.name);
        return;
      }
      await deepFileVault.saveFiles([f], 'Deck');
      await this.engine.loadCustomTrack(deckId, f);
      this.showToast(`${this.t('Дека', 'Deck')} ${deckId}: ${f.name}`);
      return;
    }

    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'audio/*,.artss';
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      if (isArtssProjectFile(f)) {
        const snap = await deepFileVault.parseProjectFile(f);
        if (snap) this.applyProjectSnapshot(snap, f.name);
        return;
      }
      await deepFileVault.saveFiles([f], 'Deck');
      await this.engine.loadCustomTrack(deckId, f);
      this.showToast(`${this.t('Дека', 'Deck')} ${deckId}: ${f.name}`);
    };
    inp.click();
  }

  private async importAudioFiles(files: File[]): Promise<void> {
    const proj = files.find(isArtssProjectFile);
    if (proj) {
      const snap = await deepFileVault.parseProjectFile(proj);
      if (snap) this.applyProjectSnapshot(snap, proj.name);
      return;
    }
    const saved = await deepFileVault.saveFiles(files, 'Files');
    if (files[0]) await this.engine.loadCustomTrack('A', files[0]);
    if (files[1]) await this.engine.loadCustomTrack('B', files[1]);
    this.showToast(
      this.t(`Загружено треков: ${saved.length || files.length}`, `Loaded ${saved.length || files.length} tracks`)
    );
  }

  private async handleFilePick(mode: 'files' | 'folder' | 'project'): Promise<void> {
    try {
      void this.engine.initAudio();
      if (mode === 'project') {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = '.artss,.json,application/json';
        inp.onchange = async () => {
          const f = inp.files?.[0];
          if (!f) return;
          const snap = await deepFileVault.parseProjectFile(f);
          if (snap) {
            this.applyProjectSnapshot(snap, f.name);
            this.setDrawerOpen(false);
          } else {
            this.showToast(this.t('Неверный файл .artss', 'Invalid .artss file'));
          }
        };
        inp.click();
        return;
      }
      if (mode === 'folder') {
        const picked = await deepFileVault.pickDirectoryDeep();
        if (picked && picked.files.length > 0) {
          await this.importAudioFiles(picked.files);
          return;
        }
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.multiple = true;
        inp.setAttribute('webkitdirectory', '');
        inp.accept = 'audio/*';
        inp.onchange = async () => {
          const list = Array.from(inp.files ?? []);
          if (list.length > 0) await this.importAudioFiles(list);
        };
        inp.click();
        return;
      }

      const nativeFiles = await deepFileVault.pickAudioFilesNative();
      if (nativeFiles && nativeFiles.length > 0) {
        await this.importAudioFiles(nativeFiles);
        return;
      }
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.multiple = true;
      inp.accept = 'audio/*,.artss';
      inp.onchange = async () => {
        const list = Array.from(inp.files ?? []);
        if (list.length > 0) await this.importAudioFiles(list);
      };
      inp.click();
    } catch {
      // dismissed
    }
  }

  private buildProjectSnapshot(): ArtssProjectSnapshot {
    const s = this.engine.state;
    return {
      format: 'artss-dj-project-v1',
      exportedAt: Date.now(),
      skin: this.skin,
      jogTheme: this.jogTheme,
      jogColorA: this.jogColorA,
      jogColorB: this.jogColorB,
      crossfader: s.crossfader,
      masterGain: s.master.makeupGainDb,
      activeFx: s.activeFx ?? 'NONE',
      decks: {
        A: {
          title: s.decks.A.title,
          bpm: s.decks.A.bpm,
          pitchOffsetPercent: s.decks.A.pitchOffsetPercent,
          eqLow: s.decks.A.eqLow,
          eqMid: s.decks.A.eqMid,
          eqHigh: s.decks.A.eqHigh,
          filter: s.decks.A.filter,
          hotCues: [...s.decks.A.hotCues],
        },
        B: {
          title: s.decks.B.title,
          bpm: s.decks.B.bpm,
          pitchOffsetPercent: s.decks.B.pitchOffsetPercent,
          eqLow: s.decks.B.eqLow,
          eqMid: s.decks.B.eqMid,
          eqHigh: s.decks.B.eqHigh,
          filter: s.decks.B.filter,
          hotCues: [...s.decks.B.hotCues],
        },
      },
    };
  }

  private applyProjectSnapshot(snap: ArtssProjectSnapshot, fileName: string): void {
    if (isEdjSkinId(snap.skin)) this.setSkin(snap.skin);
    if (isJogThemeId(snap.jogTheme)) this.setJogTheme(snap.jogTheme);
    this.setJogRingColor('A', snap.jogColorA ?? null);
    this.setJogRingColor('B', snap.jogColorB ?? null);
    if (typeof snap.crossfader === 'number') this.engine.setCrossfader(snap.crossfader, true);
    (['A', 'B'] as DeckId[]).forEach((d) => {
      const cfg = snap.decks[d];
      if (!cfg) return;
      this.engine.setPitch(d, cfg.pitchOffsetPercent ?? 0);
      this.engine.setDeckEQ(d, 'low', cfg.eqLow ?? 0);
      this.engine.setDeckEQ(d, 'mid', cfg.eqMid ?? 0);
      this.engine.setDeckEQ(d, 'high', cfg.eqHigh ?? 0);
      this.engine.setDeckFilter(d, cfg.filter ?? 0.5);
    });
    this.showToast(`${this.t('Проект загружен', 'Project loaded')}: ${fileName}`);
  }

  private showToast(message: string): void {
    const el = this.elCache.get('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('is-visible');
    }, 2600);
  }

  // ===========================================================================
  // ZERO-REFLOW 60-120 FPS ANIMATION & DIRTY-CHECKED DOM SYNC
  // ===========================================================================

  private setText(key: string, val: string): void {
    if (this.textCache.get(key) === val) return;
    this.textCache.set(key, val);
    const el = this.elCache.get(key);
    if (el) el.textContent = val;
  }

  private setClass(key: string, cls: string, on: boolean): void {
    const ck = `${key}:${cls}`;
    if (this.classCache.get(ck) === on) return;
    this.classCache.set(ck, on);
    const el = this.elCache.get(key);
    if (el) el.classList.toggle(cls, on);
  }

  private setStyle(key: string, prop: 'width' | 'height' | 'bottom' | 'left' | 'transform', val: string): void {
    const sk = `${key}:${prop}`;
    if (this.styleCache.get(sk) === val) return;
    this.styleCache.set(sk, val);
    const el = this.elCache.get(key);
    if (el) el.style[prop] = val;
  }

  private syncDiscreteState(): void {
    const s = this.engine.state;
    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const d = s.decks[deck];
      this.setText(`title-${deck}`, d.title);
      this.setText(`bpm-${deck}`, d.bpm.toFixed(1));
      const pct = d.pitchOffsetPercent;
      this.setText(`pitch-${deck}`, Math.abs(pct) < 0.05 ? '0.0%' : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`);
      this.setClass(`play-${deck}`, 'is-playing', d.isPlaying);
      this.setClass(`jog-${deck}`, 'is-playing', d.isPlaying);
      this.setClass(`tonearm-${deck}`, 'is-playing', d.isPlaying);
      this.setClass(`sync-${deck.toLowerCase()}`, 'is-on', d.isSync);

      const volNorm = clamp(d.volume / 1.15, 0, 1);
      this.setStyle(`vol-fill-${deck}`, 'height', `${Math.round(volNorm * 100)}%`);
      this.setStyle(`vol-cap-${deck}`, 'bottom', `${(volNorm * 80).toFixed(1)}%`);

      const liveMap: Record<Exclude<DeckTab, null>, boolean> = {
        EQ: d.killLow || d.killMid || d.killHigh || Math.abs(d.filter - 0.5) > 0.03,
        LOOP: d.loopBeats > 0 || d.loopRollBeats > 0,
        FX: s.activeFx !== null,
        CUES: d.hotCues.some((c) => c !== null),
      };
      this.consoleEl.querySelectorAll<HTMLElement>(`[data-deck-tab^="${deck}:"]`).forEach((btn) => {
        const k = (btn.dataset.deckTab ?? '').split(':')[1] as Exclude<DeckTab, null>;
        if (k) btn.classList.toggle('is-live', Boolean(liveMap[k]));
      });

      if (this.activeSheet?.deck === deck && this.activeSheet?.tab === 'EQ') {
        const bands: Array<{ key: 'low' | 'mid' | 'high'; val: number }> = [
          { key: 'low', val: d.eqLow },
          { key: 'mid', val: d.eqMid },
          { key: 'high', val: d.eqHigh },
        ];
        for (const b of bands) {
          const norm = clamp((b.val + 12) / 24, 0, 1);
          this.setText(`eq-val-${deck}-${b.key}`, `${b.val > 0 ? '+' : ''}${b.val.toFixed(0)} dB`);
          this.setStyle(`eq-fill-${deck}-${b.key}`, 'height', `${Math.round(norm * 100)}%`);
          this.setStyle(`eq-cap-${deck}-${b.key}`, 'bottom', `${(norm * 80).toFixed(1)}%`);
        }
        const fltDelta = d.filter - 0.5;
        const fltLeft = fltDelta >= 0 ? 50 : 50 + fltDelta * 100;
        const fltWidth = Math.abs(fltDelta) * 100;
        this.setStyle(`flt-fill-${deck}`, 'left', `${fltLeft.toFixed(1)}%`);
        this.setStyle(`flt-fill-${deck}`, 'width', `${fltWidth.toFixed(1)}%`);
      }
    });

    this.setClass('sync-btn', 'is-synced', s.decks.A.isSync || s.decks.B.isSync);

    const xfEl = this.elCache.get('xf-track');
    const xfPct = `${(s.crossfader * 100).toFixed(1)}%`;
    if (xfEl && this.styleCache.get('xf-var') !== xfPct) {
      this.styleCache.set('xf-var', xfPct);
      xfEl.style.setProperty('--xf', xfPct);
    }

    const ma = s.mixAuto;
    if (!this.aiMixPending) {
      this.setClass('automix-btn', 'is-live', ma.active);
      this.setStyle('automix-prog', 'transform', `scaleX(${ma.active ? ma.progress.toFixed(4) : '0'})`);
      this.setText(
        'automix-lbl',
        `✦ ${ma.active ? `${this.t('ИИ', 'AI')} ${ma.barsRemaining}B` : this.t('ИИ СВОДКА', 'AI MIX')}`
      );
    }

    const rec = s.recorder;
    this.setClass('drawer-trigger', 'is-recording', rec.isRecording);
    this.setClass('drawer-rec-btn', 'is-recording', rec.isRecording);
    if (rec.isRecording) {
      this.setText('drawer-rec-lbl', `${this.t('Стоп', 'Stop')} · ${formatTime(rec.durationSec)}`);
    }
  }

  private drawJogRing(deckId: DeckId, deck: DeckRuntimeState): void {
    const canvas = this.ringCanvas[deckId];
    const ctx = this.ringCtx[deckId];
    if (!canvas || !ctx) return;
    this.ringSig[deckId] = drawJogRingCanvas(
      canvas,
      ctx,
      deckId,
      deck,
      this.getJogVisualOptions(),
      this.ringSig[deckId],
      this.ringSize[deckId]
    );
  }

  private onFrame = (nowMs: number): void => {
    const dt = clamp((nowMs - this.lastFrameMs) / 1000, 0.001, 0.05);
    this.lastFrameMs = nowMs;

    // Fast-path: detailedMetering = false saves >75% mobile CPU/battery on iPhone!
    this.engine.update(dt, false);
    const s = this.engine.state;

    // Live crossfader & progress during AI AutoMix
    if (s.mixAuto.active) {
      const xfEl = this.elCache.get('xf-track');
      const xfPct = `${(s.crossfader * 100).toFixed(1)}%`;
      if (xfEl && this.styleCache.get('xf-var') !== xfPct) {
        this.styleCache.set('xf-var', xfPct);
        xfEl.style.setProperty('--xf', xfPct);
      }
      this.setStyle('automix-prog', 'transform', `scaleX(${s.mixAuto.progress.toFixed(4)})`);
      this.setText('automix-lbl', `✦ ${this.t('ИИ', 'AI')} ${s.mixAuto.barsRemaining}B`);
    }

    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const d = s.decks[deck];

      // 1. GPU-only platter rotation (ZERO layout thrash)
      const angle = Number.isFinite(d.jogAngle) ? d.jogAngle : 0;
      this.setStyle(`platter-${deck}`, 'transform', `rotate3d(0,0,1,${angle.toFixed(2)}deg)`);

      // 2. Zero-reflow DPR jog ring (cached ResizeObserver size)
      this.drawJogRing(deck, d);

      // 3. GPU-only progress scrub fill (scaleX — ZERO layout thrash!)
      const prog = d.duration > 0 ? clamp(d.currentTime / d.duration, 0, 1) : 0;
      this.setStyle(`prog-${deck}`, 'transform', `scaleX(${prog.toFixed(4)})`);

      const timeStr = this.deckTimeRemain[deck]
        ? formatTime(d.duration - d.currentTime, true)
        : formatTime(d.currentTime, false);
      this.setText(`time-${deck}`, timeStr);

      // 4. Dirty-checked 10-LED VU meter
      const lit = Math.round(clamp(d.vuLevel, 0, 1) * 10);
      if (lit !== this.vuLastLit[deck]) {
        this.vuLastLit[deck] = lit;
        const leds = this.vuLeds[deck];
        for (let i = 0; i < leds.length; i++) {
          leds[i]?.classList.toggle('is-lit', i < lit);
        }
      }
    });

    if (s.recorder.isRecording) {
      this.setText('drawer-rec-lbl', `${this.t('Стоп', 'Stop')} · ${formatTime(s.recorder.durationSec)}`);
    }

    this.rafId = requestAnimationFrame(this.onFrame);
  };

  public destroy(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.resizeObserver) this.resizeObserver.disconnect();
    this.clearLoopRiser('A');
    this.clearLoopRiser('B');
  }
}

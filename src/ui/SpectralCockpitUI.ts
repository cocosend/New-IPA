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
  drawJogRingCanvas,
  resolveJogPalette,
  type JogPalette,
  type JogVisualOptions,
} from './platterRenderer';
import { renderConsoleDrawerBodyHTML } from './drawerRenderer';
import { pwaService, type PwaStatusSnapshot } from '../services/pwaService';
import {
  deepFileVault,
  isArtssProjectFile,
  type ArtssProjectSnapshot,
  type DeepVaultTrackMeta,
} from '../services/deepFileService';

type DeckTab = 'EQ' | 'LOOP' | 'FX' | 'CUES' | null;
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

  // User Preferences (persisted in localStorage)
  private lang: Lang = 'ru';
  private skin: EdjSkinId = 'pure-white';
  private jogTheme: JogThemeId = 'auto';
  private jogColorA: string | null = null;
  private jogColorB: string | null = null;
  private jogColorTarget: DeckId | 'BOTH' = 'BOTH';

  // Interactive UI State
  private drawerOpen = false;
  private iosGuideOpen = false;
  private deckTab: Record<DeckId, DeckTab> = { A: null, B: null };
  private deckTimeRemain: Record<DeckId, boolean> = { A: false, B: false };
  private cueMonitor: Record<DeckId, boolean> = { A: false, B: false };
  private activeLoopPreset: Record<DeckId, LoopPresetId | null> = { A: null, B: null };
  private loopRiserTimers: Record<DeckId, number[]> = { A: [], B: [] };
  private fxIntensity = 0.55;

  // External Services State
  private pwaSnap: PwaStatusSnapshot = pwaService.getSnapshot();
  private vaultTracks: DeepVaultTrackMeta[] = [];

  // Animation & Dirty-Check Caches (Zero-Jitter 120 FPS)
  private rafId = 0;
  private lastFrameMs = 0;
  private textCache = new Map<string, string>();
  private styleCache = new Map<string, string>();
  private classCache = new Map<string, boolean>();
  private ringSig: Record<DeckId, string> = { A: '', B: '' };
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
        // Map retired legacy skins to our 5 flagship finishes
        if (savedSkin === 'warm-milk') this.skin = 'pure-white';
        else if (savedSkin === 'diamond-mint') this.skin = 'cyber-milk';
        else this.skin = savedSkin;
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
    pwaService.syncThemeColor(def.themeColor, def.isLight);
  }

  private initServices(): void {
    pwaService.start();
    pwaService.subscribe((snap) => {
      const wasOnline = this.pwaSnap.isOnline;
      this.pwaSnap = snap;
      if (wasOnline && !snap.isOnline) {
        this.showToast(this.t('Офлайн-режим активен', 'Offline mode active'));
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

  // ===========================================================================
  // PALETTE & MACHINED JOG PLATTER VISUALS
  // ===========================================================================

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

  private buildPlatterSvg(deckId: DeckId, pal: JogPalette): string {
    return buildPlatterSvg(deckId, pal);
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
      this.ringSig[deckId]
    );
  }

  // ===========================================================================
  // SINGLE-SCREEN CONSOLE RENDERING
  // ===========================================================================

  private renderVuLadderHTML(deckId: DeckId): string {
    const segs = Array.from({ length: 10 }, (_, idx) => {
      const zone = idx >= 8 ? 'peak' : idx >= 6 ? 'warm' : 'norm';
      return `<i class="artss-vu-led artss-vu-led--${zone}" data-vu-led="${deckId}:${idx}"></i>`;
    }).join('');
    return `<div class="artss-vu-ladder" aria-hidden="true">${segs}</div>`;
  }

  private renderSideTabsHTML(deckId: DeckId): string {
    const s = this.engine.state;
    const d = s.decks[deckId];
    const active = this.deckTab[deckId];
    const tabs: Array<{ key: Exclude<DeckTab, null>; label: string; live: boolean }> = [
      { key: 'EQ', label: 'EQ', live: d.killLow || d.killMid || d.killHigh || Math.abs(d.filter - 0.5) > 0.03 },
      { key: 'LOOP', label: 'LOOP', live: d.loopBeats > 0 || d.loopRollBeats > 0 },
      { key: 'FX', label: 'FX', live: s.activeFx !== null },
      { key: 'CUES', label: 'CUES', live: d.hotCues.some((c) => c !== null) },
    ];
    return `
      <div class="artss-side-tabs artss-side-tabs--${deckId.toLowerCase()}" aria-label="Deck ${deckId} Controls">
        ${tabs
          .map(
            (tb) => `
          <button
            type="button"
            class="artss-tab-btn ${active === tb.key ? 'is-active' : ''} ${tb.live ? 'is-live' : ''}"
            data-deck-tab="${deckId}:${tb.key}"
          >
            <span>${tb.label}</span>
            <i class="artss-tab-ind" aria-hidden="true"></i>
          </button>`
          )
          .join('')}
      </div>
    `;
  }

  private renderDeckSheetHTML(deckId: DeckId): string {
    const tab = this.deckTab[deckId];
    if (!tab) return '';
    const s = this.engine.state;
    const d = s.decks[deckId];
    const lower = deckId.toLowerCase();

    let body = '';

    if (tab === 'EQ') {
      const bands: Array<{ key: 'low' | 'mid' | 'high'; label: string; val: number; kill: boolean }> = [
        { key: 'low', label: 'LOW', val: d.eqLow, kill: d.killLow },
        { key: 'mid', label: 'MID', val: d.eqMid, kill: d.killMid },
        { key: 'high', label: 'HIGH', val: d.eqHigh, kill: d.killHigh },
      ];
      const fltDelta = d.filter - 0.5;
      const fltLeft = fltDelta >= 0 ? 50 : 50 + fltDelta * 100;
      const fltWidth = Math.abs(fltDelta) * 100;
      body = `
        <div class="artss-eq-cols">
          ${bands
            .map((b) => {
              const norm = clamp((b.val + 12) / 24, 0, 1);
              return `
                <div class="artss-eq-col">
                  <span class="artss-eq-val" data-el="eq-val-${deckId}-${b.key}">${b.val > 0 ? '+' : ''}${b.val.toFixed(0)} dB</span>
                  <div class="artss-vfader artss-vfader--eq artss-vfader--${lower}" data-eq-fader="${deckId}:${b.key}" title="${this.t('Тяните для EQ · Двойной тап = 0 дБ', 'Drag EQ · Double-tap = 0 dB')}">
                    <span class="artss-vfader-slot"></span>
                    <span class="artss-vfader-ticks"></span>
                    <span class="artss-vfader-fill" data-el="eq-fill-${deckId}-${b.key}" style="height:${Math.round(norm * 100)}%"></span>
                    <span class="artss-vfader-cap" data-el="eq-cap-${deckId}-${b.key}" style="bottom:${(norm * 82).toFixed(1)}%"></span>
                  </div>
                  <button type="button" class="artss-kill-btn ${b.kill ? 'is-killed' : ''}" data-eq-kill="${deckId}:${b.key}">${b.label}</button>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="artss-flt-row">
          <span class="artss-flt-lbl">LPF</span>
          <div class="artss-flt-track artss-flt-track--${lower}" data-deck-filter="${deckId}" title="${this.t('Фильтр · Двойной тап = сброс', 'Color Filter · Double-tap = flat')}">
            <span class="artss-flt-center"></span>
            <span class="artss-flt-fill" data-el="flt-fill-${deckId}" style="left:${fltLeft.toFixed(1)}%;width:${fltWidth.toFixed(1)}%"></span>
          </div>
          <span class="artss-flt-lbl">HPF</span>
        </div>
      `;
    } else if (tab === 'LOOP') {
      const sizes: Array<{ beats: number; label: string }> = [
        { beats: 0.25, label: '¼' },
        { beats: 0.5, label: '½' },
        { beats: 1, label: '1' },
        { beats: 2, label: '2' },
        { beats: 4, label: '4' },
        { beats: 8, label: '8' },
      ];
      body = `
        <div class="artss-loop-grid artss-loop-grid--${lower}">
          ${sizes
            .map((sz) => {
              const active = Math.abs(d.loopBeats - sz.beats) < 0.01;
              return `
                <button type="button" class="artss-pad-btn ${active ? 'is-active' : ''}" data-loop-set="${deckId}:${sz.beats}">
                  <strong>${sz.label}</strong>
                  <small>${this.t('ТАКТ', 'BEAT')}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="artss-loop-presets">
          ${LOOP_PERFORMANCE_PRESETS.map(
            (pr) => `
              <button type="button" class="artss-preset-btn ${this.activeLoopPreset[deckId] === pr.id ? 'is-active' : ''}" data-loop-preset="${deckId}:${pr.id}">
                <strong>${pr.label}</strong>
                <small>${this.t(pr.subRu, pr.subEn)}</small>
              </button>
            `
          ).join('')}
        </div>
        <div class="artss-sheet-bar">
          <button type="button" class="artss-bar-btn" data-loop-mod="${deckId}:half">÷2</button>
          <button type="button" class="artss-bar-btn" data-loop-mod="${deckId}:double">×2</button>
          <button type="button" class="artss-bar-btn ${d.loopBeats > 0 ? 'is-danger' : ''}" data-loop-mod="${deckId}:exit">${this.t('СБРОС', 'EXIT')}</button>
        </div>
      `;
    } else if (tab === 'FX') {
      const fxList: Array<{ id: Exclude<ActiveFxName, null>; label: string; sub: string }> = [
        { id: 'echo', label: 'ECHO', sub: this.t('Задержка', 'Delay') },
        { id: 'flanger', label: 'FLANGER', sub: this.t('Свип', 'Sweep') },
        { id: 'phaser', label: 'PHASER', sub: this.t('Фаза', 'Phase') },
        { id: 'crush', label: 'CRUSH', sub: this.t('Биткраш', 'Bitcrush') },
      ];
      body = `
        <div class="artss-fx-grid artss-fx-grid--${lower}">
          ${fxList
            .map(
              (fx) => `
                <button type="button" class="artss-pad-btn ${s.activeFx === fx.id ? 'is-active' : ''}" data-fx-toggle="${fx.id}">
                  <strong>${fx.label}</strong>
                  <small>${fx.sub}</small>
                </button>
              `
            )
            .join('')}
        </div>
        <div class="artss-flt-row">
          <span class="artss-flt-lbl">DRY</span>
          <div class="artss-flt-track artss-flt-track--${lower}" data-fx-wet="1" title="${this.t('Глубина эффекта', 'FX Depth')}">
            <span class="artss-flt-fill" data-el="fx-wet-fill-${deckId}" style="left:0%;width:${Math.round(this.fxIntensity * 100)}%"></span>
          </div>
          <span class="artss-flt-lbl">WET</span>
        </div>
      `;
    } else if (tab === 'CUES') {
      body = `
        <div class="artss-cues-grid artss-cues-grid--${lower}">
          ${[0, 1, 2, 3]
            .map((slot) => {
              const sec = d.hotCues[slot];
              const armed = sec !== null;
              return `
                <button type="button" class="artss-pad-btn artss-cue-pad--${slot} ${armed ? 'is-armed' : ''}" data-hot-cue="${deckId}:${slot}">
                  <strong>CUE ${slot + 1}</strong>
                  <small>${armed ? formatTime(sec!) : this.t('ПУСТО', 'SET')}</small>
                </button>
              `;
            })
            .join('')}
        </div>
        <div class="artss-sheet-bar">
          <button type="button" class="artss-bar-btn ${d.slipMode ? 'is-active' : ''}" data-slip-toggle="${deckId}">SLIP</button>
          <button type="button" class="artss-bar-btn" data-beat-jump="${deckId}:-4">−4B</button>
          <button type="button" class="artss-bar-btn" data-beat-jump="${deckId}:4">+4B</button>
        </div>
      `;
    }

    return `
      <div class="artss-sheet artss-sheet--${lower}" role="region" aria-label="Deck ${deckId} ${tab}">
        <div class="artss-sheet-head">
          <span class="artss-sheet-title">${this.t('Дека', 'Deck')} ${deckId} · ${tab}</span>
          <button type="button" class="artss-sheet-close" data-sheet-close="${deckId}" aria-label="Close">×</button>
        </div>
        <div class="artss-sheet-body">${body}</div>
      </div>
    `;
  }

  private renderDeckBayHTML(deckId: DeckId): string {
    const d = this.engine.state.decks[deckId];
    const lower = deckId.toLowerCase();
    const pal = this.resolveJogPalette(deckId);
    const hasSheet = this.deckTab[deckId] !== null;

    return `
      <section class="artss-deck-bay artss-deck-bay--${lower} ${hasSheet ? 'has-sheet' : ''}" data-deck-bay="${deckId}">
        <div class="artss-platter-stage">
          <div class="artss-nudge-group">
            <button type="button" class="artss-nudge-btn" data-nudge="${deckId}:-0.35" aria-label="Nudge slower">−</button>
            <button type="button" class="artss-nudge-btn" data-nudge="${deckId}:0.35" aria-label="Nudge faster">+</button>
          </div>

          <div
            class="artss-jog artss-jog--${lower} ${d.isPlaying ? 'is-playing' : ''}"
            data-jog="${deckId}"
            data-el="jog-${deckId}"
            title="${this.t('Скретч · Двойной тап = Play/Pause', 'Vinyl Jog · Double-tap Play/Pause')}"
          >
            <canvas class="artss-jog-ring" data-jog-ring="${deckId}" aria-hidden="true"></canvas>
            <div class="artss-platter-disc" data-el="platter-${deckId}" style="background:${pal.platterBg}">
              <div class="artss-platter-art" data-platter-art="${deckId}">${this.buildPlatterSvg(deckId, pal)}</div>
              <div class="artss-spindle" data-el="spindle-${deckId}" style="background:${pal.spindleBg};border-color:${pal.ringCol};color:${pal.spindleInk}">
                <span class="artss-spindle-brand">ARTSS</span>
                <span class="artss-spindle-deck">DECK ${deckId}</span>
                <span class="artss-spindle-pin" aria-hidden="true"></span>
              </div>
            </div>
          </div>
        </div>

        <div class="artss-sheet-host ${hasSheet ? 'is-open' : ''}" data-sheet-host="${deckId}">
          ${this.renderDeckSheetHTML(deckId)}
        </div>
      </section>
    `;
  }

  private renderDrawerBodyHTML(): string {
    const rec = this.engine.state.recorder;
    return renderConsoleDrawerBodyHTML({
      lang: this.lang,
      skin: this.skin,
      jogTheme: this.jogTheme,
      jogColorA: this.jogColorA,
      jogColorB: this.jogColorB,
      jogColorTarget: this.jogColorTarget,
      isRecording: rec.isRecording,
      recordingDurationLabel: formatTime(rec.durationSec),
      hasWav: Boolean(rec.lastRecordingUrl && rec.lastRecordingBlob),
      pwa: this.pwaSnap,
      iosGuideOpen: this.iosGuideOpen,
      vaultTracks: this.vaultTracks,
    });
  }

  private renderShell(): void {
    const s = this.engine.state;
    const dA = s.decks.A;
    const dB = s.decks.B;
    const ma = s.mixAuto;
    const isLight = getEdjSkinDef(this.skin).isLight;

    const volA = clamp(dA.volume / 1.15, 0, 1);
    const volB = clamp(dB.volume / 1.15, 0, 1);
    const progA = dA.duration > 0 ? clamp(dA.currentTime / dA.duration, 0, 1) : 0;
    const progB = dB.duration > 0 ? clamp(dB.currentTime / dB.duration, 0, 1) : 0;

    const pitchTxt = (pct: number) =>
      Math.abs(pct) < 0.05 ? '0.0%' : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;

    const playIcon = `
      <svg xmlns="http://www.w3.org/2000/svg" class="artss-play-svg" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <polygon class="ico-play" points="7,5 19,12 7,19" fill="currentColor"/>
        <rect class="ico-pause" x="6" y="5" width="4.2" height="14" rx="1" fill="currentColor"/>
        <rect class="ico-pause" x="13.8" y="5" width="4.2" height="14" rx="1" fill="currentColor"/>
      </svg>
    `;

    const hpIcon = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 15v-3a8 8 0 0 1 16 0v3"/>
        <rect x="2" y="14" width="4" height="6" rx="1.5"/>
        <rect x="18" y="14" width="4" height="6" rx="1.5"/>
      </svg>
    `;

    this.consoleEl.innerHTML = `
      <!-- 1. ULTRA-CLEAN TOP DECK BAR (ZERO WAVEFORMS) -->
      <header class="artss-topbar">
        <div class="artss-bpm-box artss-bpm-box--a" data-pitch-drag="A" title="${this.t('Тяните вверх/вниз для питча · Двойной тап = 0%', 'Drag up/down for pitch · Double-tap = 0%')}">
          <strong class="artss-bpm-num" data-el="bpm-A">${dA.bpm.toFixed(1)}</strong>
          <span class="artss-bpm-sub" data-el="pitch-A">${pitchTxt(dA.pitchOffsetPercent)}</span>
        </div>

        <div class="artss-track-strip artss-track-strip--a">
          <div class="artss-track-row">
            <button type="button" class="artss-track-title" data-load-deck="A" data-el="title-A" title="${this.t('Загрузить трек в Деку A', 'Load track into Deck A')}">${escapeHtml(dA.title)}</button>
            <button type="button" class="artss-track-time" data-toggle-time="A" data-el="time-A">${formatTime(dA.currentTime)}</button>
          </div>
          <div class="artss-scrub" data-scrub="A" title="${this.t('Перемотка Деки A', 'Seek Deck A')}">
            <div class="artss-scrub-rail">
              <div class="artss-scrub-fill" data-el="prog-A" style="width:${(progA * 100).toFixed(2)}%"></div>
            </div>
          </div>
        </div>

        <div class="artss-center-brand">
          <span class="artss-wordmark">ARTSS</span>
          <div class="artss-top-tools">
            <button type="button" class="artss-icon-btn" data-quick-light-dark="1" title="${this.t('Белая / Тёмная тема', 'White / Dark theme')}" aria-label="Toggle Light Dark">
              ${isLight ? '☾' : '☀'}
            </button>
            <button type="button" class="artss-icon-btn ${s.recorder.isRecording ? 'is-recording' : ''}" data-drawer-toggle="1" data-el="drawer-trigger" title="${this.t('Файлы, Темы, Запись', 'Files, Themes, Record')}" aria-label="Open Panel">
              <span class="artss-menu-lines" aria-hidden="true"><i></i><i></i></span>
            </button>
          </div>
        </div>

        <div class="artss-track-strip artss-track-strip--b">
          <div class="artss-track-row">
            <button type="button" class="artss-track-title" data-load-deck="B" data-el="title-B" title="${this.t('Загрузить трек в Деку B', 'Load track into Deck B')}">${escapeHtml(dB.title)}</button>
            <button type="button" class="artss-track-time" data-toggle-time="B" data-el="time-B">${formatTime(dB.currentTime)}</button>
          </div>
          <div class="artss-scrub" data-scrub="B" title="${this.t('Перемотка Деки B', 'Seek Deck B')}">
            <div class="artss-scrub-rail">
              <div class="artss-scrub-fill" data-el="prog-B" style="width:${(progB * 100).toFixed(2)}%"></div>
            </div>
          </div>
        </div>

        <div class="artss-bpm-box artss-bpm-box--b" data-pitch-drag="B" title="${this.t('Тяните вверх/вниз для питча · Двойной тап = 0%', 'Drag up/down for pitch · Double-tap = 0%')}">
          <strong class="artss-bpm-num" data-el="bpm-B">${dB.bpm.toFixed(1)}</strong>
          <span class="artss-bpm-sub" data-el="pitch-B">${pitchTxt(dB.pitchOffsetPercent)}</span>
        </div>
      </header>

      <!-- 2. MAIN HARDWARE STAGE (DUAL MACHINED JOGS + CENTER MIXER) -->
      <main class="artss-stage">
        ${this.renderSideTabsHTML('A')}
        ${this.renderDeckBayHTML('A')}

        <section class="artss-mixer" aria-label="Center Mixer">
          <div class="artss-mixer-loads">
            <button type="button" class="artss-load-btn artss-load-btn--a" data-load-deck="A" title="${this.t('Загрузить трек в Деку A', 'Load Deck A')}">+ A</button>
            <button type="button" class="artss-load-btn artss-load-btn--b" data-load-deck="B" title="${this.t('Загрузить трек в Деку B', 'Load Deck B')}">+ B</button>
          </div>

          <div class="artss-fader-rack">
            ${this.renderVuLadderHTML('A')}
            <div class="artss-vfader artss-vfader--a" data-vol-fader="A" title="${this.t('Громкость A · Двойной тап = 100%', 'Deck A Volume · Double-tap = 100%')}">
              <span class="artss-vfader-slot"></span>
              <span class="artss-vfader-ticks"></span>
              <span class="artss-vfader-fill" data-el="vol-fill-A" style="height:${Math.round(volA * 100)}%"></span>
              <span class="artss-vfader-cap" data-el="vol-cap-A" style="bottom:${(volA * 84).toFixed(1)}%"></span>
            </div>
            <div class="artss-vfader artss-vfader--b" data-vol-fader="B" title="${this.t('Громкость B · Двойной тап = 100%', 'Deck B Volume · Double-tap = 100%')}">
              <span class="artss-vfader-slot"></span>
              <span class="artss-vfader-ticks"></span>
              <span class="artss-vfader-fill" data-el="vol-fill-B" style="height:${Math.round(volB * 100)}%"></span>
              <span class="artss-vfader-cap" data-el="vol-cap-B" style="bottom:${(volB * 84).toFixed(1)}%"></span>
            </div>
            ${this.renderVuLadderHTML('B')}
          </div>

          <div class="artss-hp-row">
            <button type="button" class="artss-hp-btn ${this.cueMonitor.A ? 'is-active' : ''}" data-hp-cue="A" aria-label="Headphone Cue A">${hpIcon}</button>
            <button type="button" class="artss-hp-btn ${this.cueMonitor.B ? 'is-active' : ''}" data-hp-cue="B" aria-label="Headphone Cue B">${hpIcon}</button>
          </div>

          <div class="artss-mix-actions">
            <button type="button" class="artss-sync-btn ${dA.isSync || dB.isSync ? 'is-synced' : ''}" data-sync-all="1" data-el="sync-btn">
              <span>SYNC</span>
              <span class="artss-sync-dots" aria-hidden="true">
                <i class="artss-sdot artss-sdot--a ${dA.isSync ? 'is-on' : ''}" data-el="sync-a"></i>
                <i class="artss-sdot artss-sdot--b ${dB.isSync ? 'is-on' : ''}" data-el="sync-b"></i>
              </span>
            </button>
            <button type="button" class="artss-automix-btn ${ma.active ? 'is-live' : ''}" data-automix="1" data-el="automix-btn">
              <span class="artss-automix-prog" data-el="automix-prog" style="width:${ma.active ? Math.round(ma.progress * 100) : 0}%"></span>
              <span class="artss-automix-lbl" data-el="automix-lbl">${ma.active ? `${this.t('СВОДКА', 'MIX')} ${ma.barsRemaining}B` : this.t('СВОДКА', 'MIX')}</span>
            </button>
          </div>
        </section>

        ${this.renderDeckBayHTML('B')}
        ${this.renderSideTabsHTML('B')}
      </main>

      <!-- 3. BOTTOM TRANSPORT & MACHINED CROSSFADER DOCK -->
      <footer class="artss-dock">
        <div class="artss-dock-group artss-dock-group--a">
          <button type="button" class="artss-play-btn artss-play-btn--a ${dA.isPlaying ? 'is-playing' : ''}" data-play="A" data-el="play-A" aria-label="Play Pause Deck A">
            ${playIcon}
          </button>
          <button type="button" class="artss-cue-btn" data-cue="A">CUE</button>
          <button type="button" class="artss-clamp-btn artss-clamp-btn--a ${dA.loopRollBeats > 0 ? 'is-active' : ''}" data-clamp="A" data-el="clamp-A">HOLD ¼</button>
        </div>

        <div class="artss-xf-wrap">
          <span class="artss-xf-side">A</span>
          <div class="artss-xf-track" data-crossfader="1" data-el="xf-track" style="--xf:${(s.crossfader * 100).toFixed(1)}%" title="${this.t('Кроссфейдер · Двойной тап = центр', 'Crossfader · Double-tap = center')}">
            <span class="artss-xf-ticks" aria-hidden="true"></span>
            <span class="artss-xf-cap" data-el="xf-cap"></span>
          </div>
          <span class="artss-xf-side">B</span>
        </div>

        <div class="artss-dock-group artss-dock-group--b">
          <button type="button" class="artss-clamp-btn artss-clamp-btn--b ${dB.loopRollBeats > 0 ? 'is-active' : ''}" data-clamp="B" data-el="clamp-B">HOLD ¼</button>
          <button type="button" class="artss-cue-btn" data-cue="B">CUE</button>
          <button type="button" class="artss-play-btn artss-play-btn--b ${dB.isPlaying ? 'is-playing' : ''}" data-play="B" data-el="play-B" aria-label="Play Pause Deck B">
            ${playIcon}
          </button>
        </div>
      </footer>

      <!-- 4. SINGLE CLEAN SLIDE-OVER DRAWER (FILES · THEMES & JOGS · RECORD/PWA) -->
      <div class="artss-drawer-overlay ${this.drawerOpen ? 'is-open' : ''}" data-el="drawer-overlay" aria-hidden="${this.drawerOpen ? 'false' : 'true'}">
        <div class="artss-drawer-backdrop" data-drawer-close="1"></div>
        <aside class="artss-drawer" role="dialog" aria-label="ARTSS Console Panel">
          <div class="artss-drawer-head">
            <span class="artss-drawer-title">ARTSS</span>
            <button type="button" class="artss-sheet-close" data-drawer-close="1" aria-label="Close">×</button>
          </div>
          <div class="artss-drawer-body" data-el="drawer-body">
            ${this.renderDrawerBodyHTML()}
          </div>
        </aside>
      </div>

      <!-- SUBTLE TOAST FEEDBACK -->
      <div class="artss-toast" data-el="toast" aria-live="polite"></div>
    `;

    this.rebuildCaches();
    this.bindConsoleInteractions();
    this.bindDrawerInteractions();
    this.bindSheetInteractions('A');
    this.bindSheetInteractions('B');
  }

  private rebuildCaches(): void {
    this.elCache.clear();
    this.textCache.clear();
    this.styleCache.clear();
    this.classCache.clear();

    this.consoleEl.querySelectorAll<HTMLElement>('[data-el]').forEach((el) => {
      const k = el.dataset.el;
      if (k) this.elCache.set(k, el);
    });

    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const canvas = this.consoleEl.querySelector<HTMLCanvasElement>(`[data-jog-ring="${deck}"]`);
      this.ringCanvas[deck] = canvas;
      this.ringCtx[deck] = canvas ? canvas.getContext('2d') : null;
      this.ringSig[deck] = '';
      this.vuLeds[deck] = Array.from(
        this.consoleEl.querySelectorAll<HTMLElement>(`[data-vu-led^="${deck}:"]`)
      );
      this.vuLastLit[deck] = -1;
    });

    if (this.resizeObserver) this.resizeObserver.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.ringSig.A = '';
        this.ringSig.B = '';
      });
      this.resizeObserver.observe(this.consoleEl);
    }
  }

  // ===========================================================================
  // INTERACTIONS (POINTER CAPTURE · ZERO DEAD CLICKS)
  // ===========================================================================

  private bindConsoleInteractions(): void {
    const ensureAudio = () => {
      void this.engine.initAudio();
    };

    // Quick Light / Dark switch (Pure White <-> Matte Obsidian)
    this.consoleEl.querySelector<HTMLElement>('[data-quick-light-dark]')?.addEventListener('click', () => {
      const next: EdjSkinId = getEdjSkinDef(this.skin).isLight ? 'cyber-milk' : 'pure-white';
      this.setSkin(next);
    });

    // Drawer open / close
    this.consoleEl.querySelectorAll<HTMLElement>('[data-drawer-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => this.setDrawerOpen(!this.drawerOpen));
    });
    this.consoleEl.querySelectorAll<HTMLElement>('[data-drawer-close]').forEach((el) => {
      el.addEventListener('click', () => this.setDrawerOpen(false));
    });

    // Load track directly into Deck A or B
    this.consoleEl.querySelectorAll<HTMLElement>('[data-load-deck]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const deck = btn.dataset.loadDeck as DeckId;
        if (deck === 'A' || deck === 'B') void this.pickTrackForDeck(deck);
      });
    });

    // Toggle Elapsed / Remaining time
    this.consoleEl.querySelectorAll<HTMLElement>('[data-toggle-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deck = btn.dataset.toggleTime as DeckId;
        if (deck === 'A' || deck === 'B') {
          this.deckTimeRemain[deck] = !this.deckTimeRemain[deck];
          this.textCache.delete(`time-${deck}`);
        }
      });
    });

    // Thin interactive progress scrub bar (Pointer Events)
    this.consoleEl.querySelectorAll<HTMLElement>('[data-scrub]').forEach((bar) => {
      const deck = bar.dataset.scrub as DeckId;
      if (deck !== 'A' && deck !== 'B') return;
      const seekFromEvent = (e: PointerEvent) => {
        const rect = bar.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pos = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        this.engine.needleDrop(deck, pos);
      };
      bar.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        bar.setPointerCapture(e.pointerId);
        seekFromEvent(e);
      });
      bar.addEventListener('pointermove', (e) => {
        if (bar.hasPointerCapture(e.pointerId)) seekFromEvent(e);
      });
    });

    // BPM vertical pitch drag + double-tap reset
    this.consoleEl.querySelectorAll<HTMLElement>('[data-pitch-drag]').forEach((box) => {
      const deck = box.dataset.pitchDrag as DeckId;
      if (deck !== 'A' && deck !== 'B') return;
      let startY = 0;
      let startPitch = 0;
      let lastTap = 0;
      box.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setPitch(deck, 0);
          this.showToast(`${this.t('Дека', 'Deck')} ${deck}: Pitch 0.0%`);
          lastTap = 0;
          return;
        }
        lastTap = now;
        startY = e.clientY;
        startPitch = this.engine.state.decks[deck].pitchOffsetPercent;
        box.setPointerCapture(e.pointerId);
      });
      box.addEventListener('pointermove', (e) => {
        if (!box.hasPointerCapture(e.pointerId)) return;
        const delta = (startY - e.clientY) * 0.12;
        this.engine.setPitch(deck, clamp(startPitch + delta, -16, 16));
      });
    });

    // Side Tabs (EQ / LOOP / FX / CUES)
    this.consoleEl.querySelectorAll<HTMLElement>('[data-deck-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [deckRaw, tabRaw] = (btn.dataset.deckTab ?? '').split(':');
        const deck = deckRaw as DeckId;
        const tab = tabRaw as Exclude<DeckTab, null>;
        if ((deck === 'A' || deck === 'B') && tab) {
          this.toggleDeckTab(deck, tab);
        }
      });
    });

    // Pitch nudge - / +
    this.consoleEl.querySelectorAll<HTMLElement>('[data-nudge]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const [deckRaw, deltaRaw] = (btn.dataset.nudge ?? '').split(':');
        const deck = deckRaw as DeckId;
        const delta = parseFloat(deltaRaw ?? '0');
        if ((deck === 'A' || deck === 'B') && Number.isFinite(delta)) {
          this.engine.nudgePitch(deck, delta);
        }
      });
    });

    // Machined Vinyl Jog Wheel Scratch + Double-tap Play/Pause
    this.consoleEl.querySelectorAll<HTMLElement>('[data-jog]').forEach((jog) => {
      const deck = jog.dataset.jog as DeckId;
      if (deck !== 'A' && deck !== 'B') return;
      let prevAngle = 0;
      let prevTime = 0;
      let moved = false;
      let lastTap = 0;

      const angleOf = (e: PointerEvent) => {
        const r = jog.getBoundingClientRect();
        return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * (180 / Math.PI);
      };

      jog.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        jog.setPointerCapture(e.pointerId);
        jog.classList.add('is-touching');
        prevAngle = angleOf(e);
        prevTime = performance.now();
        moved = false;
        this.engine.beginJogTouch(deck);
      });

      jog.addEventListener('pointermove', (e) => {
        if (!jog.hasPointerCapture(e.pointerId)) return;
        const now = performance.now();
        const ang = angleOf(e);
        let delta = ang - prevAngle;
        if (delta > 180) delta -= 360;
        if (delta < -180) delta += 360;
        if (Math.abs(delta) > 0.6) moved = true;
        const dt = Math.max(0.004, (now - prevTime) / 1000);
        this.engine.rotateJog(deck, delta, dt);
        prevAngle = ang;
        prevTime = now;
      });

      const endTouch = (e: PointerEvent) => {
        if (jog.hasPointerCapture(e.pointerId)) jog.releasePointerCapture(e.pointerId);
        jog.classList.remove('is-touching');
        this.engine.releaseJog(deck);
        if (!moved) {
          const now = performance.now();
          if (now - lastTap < 300) {
            this.engine.togglePlay(deck);
            lastTap = 0;
          } else {
            lastTap = now;
          }
        }
      };

      jog.addEventListener('pointerup', endTouch);
      jog.addEventListener('pointercancel', endTouch);
    });

    // Center Mixer Volume Faders + Double-tap = 100%
    this.consoleEl.querySelectorAll<HTMLElement>('[data-vol-fader]').forEach((fader) => {
      const deck = fader.dataset.volFader as DeckId;
      if (deck !== 'A' && deck !== 'B') return;
      let lastTap = 0;

      const apply = (e: PointerEvent) => {
        const r = fader.getBoundingClientRect();
        if (r.height <= 0) return;
        const norm = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
        this.engine.setDeckVolume(deck, norm * 1.15);
      };

      fader.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setDeckVolume(deck, 1);
          lastTap = 0;
          return;
        }
        lastTap = now;
        fader.setPointerCapture(e.pointerId);
        apply(e);
      });
      fader.addEventListener('pointermove', (e) => {
        if (fader.hasPointerCapture(e.pointerId)) apply(e);
      });
    });

    // Headphone Cue toggles
    this.consoleEl.querySelectorAll<HTMLElement>('[data-hp-cue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const deck = btn.dataset.hpCue as DeckId;
        if (deck !== 'A' && deck !== 'B') return;
        this.cueMonitor[deck] = !this.cueMonitor[deck];
        btn.classList.toggle('is-active', this.cueMonitor[deck]);
        this.showToast(
          this.cueMonitor[deck]
            ? `${this.t('Прослушка Деки', 'Cue Monitor Deck')} ${deck}`
            : `${this.t('Прослушка выкл.', 'Cue Monitor Off')}`
        );
      });
    });

    // SYNC & AUTO-MIX
    this.consoleEl.querySelector<HTMLElement>('[data-sync-all]')?.addEventListener('click', () => {
      ensureAudio();
      const s = this.engine.state;
      const target: DeckId = s.decks.A.isPlaying && !s.decks.B.isPlaying ? 'B' : 'A';
      this.engine.syncDeck(target);
      this.showToast(this.t(`Темп синхронизирован (${s.decks[target].bpm.toFixed(1)} BPM)`, `Synced (${s.decks[target].bpm.toFixed(1)} BPM)`));
    });

    this.consoleEl.querySelector<HTMLElement>('[data-automix]')?.addEventListener('click', () => {
      ensureAudio();
      this.engine.toggleMixAuto();
    });

    // Bottom Transport: Play, CUE, Hold 1/4 Loop Clamp
    this.consoleEl.querySelectorAll<HTMLElement>('[data-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const deck = btn.dataset.play as DeckId;
        if (deck === 'A' || deck === 'B') this.engine.togglePlay(deck);
      });
    });

    this.consoleEl.querySelectorAll<HTMLElement>('[data-cue]').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const deck = btn.dataset.cue as DeckId;
        if (deck === 'A' || deck === 'B') this.engine.cueDeck(deck);
      });
    });

    this.consoleEl.querySelectorAll<HTMLElement>('[data-clamp]').forEach((btn) => {
      const deck = btn.dataset.clamp as DeckId;
      if (deck !== 'A' && deck !== 'B') return;
      btn.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        this.engine.startLoopRoll(deck, 0.25);
        btn.classList.add('is-active');
      });
      const release = (e: PointerEvent) => {
        if (btn.hasPointerCapture(e.pointerId)) btn.releasePointerCapture(e.pointerId);
        this.engine.endLoopRoll(deck);
        btn.classList.remove('is-active');
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
    });

    // Crossfader (Pointer Events + Double-tap center)
    const xfTrack = this.consoleEl.querySelector<HTMLElement>('[data-crossfader]');
    if (xfTrack) {
      let lastTap = 0;
      const applyXf = (e: PointerEvent) => {
        const r = xfTrack.getBoundingClientRect();
        if (r.width <= 0) return;
        const val = clamp((e.clientX - r.left) / r.width, 0, 1);
        this.engine.setCrossfader(val, true);
      };
      xfTrack.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setCrossfader(0.5, true);
          lastTap = 0;
          return;
        }
        lastTap = now;
        xfTrack.setPointerCapture(e.pointerId);
        applyXf(e);
      });
      xfTrack.addEventListener('pointermove', (e) => {
        if (xfTrack.hasPointerCapture(e.pointerId)) applyXf(e);
      });
    }
  }

  private bindSheetInteractions(deckId: DeckId): void {
    const host = this.consoleEl.querySelector<HTMLElement>(`[data-sheet-host="${deckId}"]`);
    if (!host) return;

    const ensureAudio = () => {
      void this.engine.initAudio();
    };

    host.querySelector<HTMLElement>(`[data-sheet-close="${deckId}"]`)?.addEventListener('click', () => {
      this.closeDeckTab(deckId);
    });

    // EQ Vertical Faders
    host.querySelectorAll<HTMLElement>('[data-eq-fader]').forEach((fader) => {
      const [, bandRaw] = (fader.dataset.eqFader ?? '').split(':');
      const band = bandRaw as 'low' | 'mid' | 'high';
      if (band !== 'low' && band !== 'mid' && band !== 'high') return;
      let lastTap = 0;

      const apply = (e: PointerEvent) => {
        const r = fader.getBoundingClientRect();
        if (r.height <= 0) return;
        const norm = clamp(1 - (e.clientY - r.top) / r.height, 0, 1);
        const db = (norm - 0.5) * 24;
        this.engine.setDeckEQ(deckId, band, db);
      };

      fader.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setDeckEQ(deckId, band, 0);
          lastTap = 0;
          return;
        }
        lastTap = now;
        fader.setPointerCapture(e.pointerId);
        apply(e);
      });
      fader.addEventListener('pointermove', (e) => {
        if (fader.hasPointerCapture(e.pointerId)) apply(e);
      });
    });

    // EQ Kill Buttons
    host.querySelectorAll<HTMLElement>('[data-eq-kill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [, bandRaw] = (btn.dataset.eqKill ?? '').split(':');
        const band = bandRaw as 'low' | 'mid' | 'high';
        if (band === 'low' || band === 'mid' || band === 'high') {
          this.engine.toggleDeckEQKill(deckId, band);
          this.refreshDeckSheet(deckId);
        }
      });
    });

    // Bipolar Color Filter
    host.querySelectorAll<HTMLElement>('[data-deck-filter]').forEach((track) => {
      let lastTap = 0;
      const apply = (e: PointerEvent) => {
        const r = track.getBoundingClientRect();
        if (r.width <= 0) return;
        const val = clamp((e.clientX - r.left) / r.width, 0, 1);
        this.engine.setDeckFilter(deckId, val);
      };
      track.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        const now = performance.now();
        if (now - lastTap < 300) {
          this.engine.setDeckFilter(deckId, 0.5);
          lastTap = 0;
          return;
        }
        lastTap = now;
        track.setPointerCapture(e.pointerId);
        apply(e);
      });
      track.addEventListener('pointermove', (e) => {
        if (track.hasPointerCapture(e.pointerId)) apply(e);
      });
    });

    // Loop Beat Buttons
    host.querySelectorAll<HTMLElement>('[data-loop-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [, beatsRaw] = (btn.dataset.loopSet ?? '').split(':');
        const beats = parseFloat(beatsRaw ?? '0');
        if (Number.isFinite(beats) && beats > 0) {
          this.clearLoopRiser(deckId);
          this.activeLoopPreset[deckId] = null;
          this.engine.toggleLoop(deckId, beats);
          this.refreshDeckSheet(deckId);
        }
      });
    });

    // Loop Performance Presets
    host.querySelectorAll<HTMLElement>('[data-loop-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [, presetRaw] = (btn.dataset.loopPreset ?? '').split(':');
        if (presetRaw) this.triggerLoopPreset(deckId, presetRaw as LoopPresetId);
      });
    });

    // Loop Modifiers (half / double / exit)
    host.querySelectorAll<HTMLElement>('[data-loop-mod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [, mod] = (btn.dataset.loopMod ?? '').split(':');
        this.clearLoopRiser(deckId);
        this.activeLoopPreset[deckId] = null;
        if (mod === 'half') this.engine.halveLoop(deckId);
        else if (mod === 'double') this.engine.doubleLoop(deckId);
        else if (mod === 'exit') {
          this.engine.endLoopRoll(deckId);
          this.engine.toggleLoop(deckId, 0);
        }
        this.refreshDeckSheet(deckId);
      });
    });

    // FX Toggle Pads
    host.querySelectorAll<HTMLElement>('[data-fx-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const fx = btn.dataset.fxToggle as ActiveFxName;
        const cur = this.engine.state.activeFx;
        if (cur === fx) {
          this.engine.setFxMomentary(null);
        } else {
          this.engine.setFxMomentary(fx);
          this.engine.setXYPad(this.fxIntensity, 0.55, true);
        }
        this.refreshDeckSheet(deckId);
      });
    });

    // FX Wet/Dry Slider
    host.querySelectorAll<HTMLElement>('[data-fx-wet]').forEach((track) => {
      const apply = (e: PointerEvent) => {
        const r = track.getBoundingClientRect();
        if (r.width <= 0) return;
        this.fxIntensity = clamp((e.clientX - r.left) / r.width, 0.05, 1);
        this.engine.setXYPad(this.fxIntensity, 0.55, this.engine.state.activeFx !== null);
        const fill = host.querySelector<HTMLElement>(`[data-el="fx-wet-fill-${deckId}"]`);
        if (fill) fill.style.width = `${Math.round(this.fxIntensity * 100)}%`;
      };
      track.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        track.setPointerCapture(e.pointerId);
        apply(e);
      });
      track.addEventListener('pointermove', (e) => {
        if (track.hasPointerCapture(e.pointerId)) apply(e);
      });
    });

    // Hot Cue Pads (tap = set/jump, hold 450ms = clear)
    host.querySelectorAll<HTMLElement>('[data-hot-cue]').forEach((btn) => {
      const [, slotRaw] = (btn.dataset.hotCue ?? '').split(':');
      const slot = parseInt(slotRaw ?? '0', 10);
      let holdTimer = 0;
      let cleared = false;

      btn.addEventListener('pointerdown', (e) => {
        ensureAudio();
        e.preventDefault();
        cleared = false;
        holdTimer = window.setTimeout(() => {
          cleared = true;
          this.engine.clearHotCue(deckId, slot);
          this.refreshDeckSheet(deckId);
          this.showToast(`${this.t('Дека', 'Deck')} ${deckId}: CUE ${slot + 1} ${this.t('очищен', 'cleared')}`);
        }, 450);
      });

      const finish = () => {
        if (holdTimer) {
          window.clearTimeout(holdTimer);
          holdTimer = 0;
        }
        if (!cleared) {
          this.engine.jumpHotCue(deckId, slot);
          this.refreshDeckSheet(deckId);
        }
      };

      btn.addEventListener('pointerup', finish);
      btn.addEventListener('pointercancel', () => {
        if (holdTimer) window.clearTimeout(holdTimer);
        holdTimer = 0;
      });
    });

    // Slip Mode & Beat Jump
    host.querySelector<HTMLElement>(`[data-slip-toggle="${deckId}"]`)?.addEventListener('click', () => {
      ensureAudio();
      this.engine.toggleSlipMode(deckId);
      this.refreshDeckSheet(deckId);
    });

    host.querySelectorAll<HTMLElement>('[data-beat-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureAudio();
        const [, beatsRaw] = (btn.dataset.beatJump ?? '').split(':');
        const beats = parseFloat(beatsRaw ?? '0');
        if (Number.isFinite(beats)) this.engine.beatJump(deckId, beats);
      });
    });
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
      btn.addEventListener('click', () => {
        const [deckRaw, id] = (btn.dataset.vaultLoad ?? '').split(':');
        const deck = deckRaw as DeckId;
        if ((deck !== 'A' && deck !== 'B') || !id) return;
        void this.engine.initAudio();
        void deepFileVault.getFileById(id).then(async (file) => {
          if (!file) return;
          await this.engine.loadCustomTrack(deck, file);
          this.setDrawerOpen(false);
          this.showToast(`${this.t('Дека', 'Deck')} ${deck}: ${file.name}`);
        });
      });
    });

    body.querySelectorAll<HTMLElement>('[data-vault-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.vaultDel;
        if (id) void deepFileVault.deleteTrack(id);
      });
    });

    body.querySelectorAll<HTMLElement>('[data-set-skin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sk = btn.dataset.setSkin;
        if (isEdjSkinId(sk)) this.setSkin(sk);
      });
    });

    body.querySelectorAll<HTMLElement>('[data-set-jog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jt = btn.dataset.setJog;
        if (isJogThemeId(jt)) this.setJogTheme(jt);
      });
    });

    body.querySelectorAll<HTMLElement>('[data-ring-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.ringTarget as DeckId | 'BOTH';
        if (t === 'A' || t === 'B' || t === 'BOTH') {
          this.jogColorTarget = t;
          this.refreshDrawerContent();
        }
      });
    });

    body.querySelectorAll<HTMLElement>('[data-set-ring-col]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.setRingCol || null;
        this.setJogRingColor(this.jogColorTarget, hex);
      });
    });

    body.querySelector<HTMLElement>('[data-rec-toggle]')?.addEventListener('click', () => {
      void this.engine.initAudio();
      void this.engine.toggleMasterRecording().then(() => {
        this.refreshDrawerContent();
      });
    });

    body.querySelector<HTMLElement>('[data-rec-download]')?.addEventListener('click', () => {
      const url = this.engine.state.recorder.lastRecordingUrl;
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = `ARTSS-Mix-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      this.showToast(this.t('WAV микс сохранён', 'WAV mix downloaded'));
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

    body.querySelector<HTMLElement>('[data-pwa-install]')?.addEventListener('click', () => {
      void pwaService.promptInstall().then((res) => {
        if (res === 'accepted') {
          this.showToast(this.t('Приложение установлено', 'App installed'));
        }
      });
    });

    body.querySelector<HTMLElement>('[data-pwa-ios]')?.addEventListener('click', () => {
      this.iosGuideOpen = !this.iosGuideOpen;
      this.refreshDrawerContent();
    });

    body.querySelector<HTMLElement>('[data-pwa-update]')?.addEventListener('click', () => {
      void pwaService.applyUpdate();
    });
  }

  private bindGlobalEvents(): void {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.code === 'Escape') {
        if (this.drawerOpen) {
          this.setDrawerOpen(false);
        } else {
          this.closeDeckTab('A');
          this.closeDeckTab('B');
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        void this.engine.initAudio();
        this.engine.togglePlay(e.shiftKey ? 'B' : 'A');
      }
    });

    // Global Drag & Drop for Audio Files and .artss Projects
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.consoleEl.classList.add('is-dragover');
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) this.consoleEl.classList.remove('is-dragover');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      this.consoleEl.classList.remove('is-dragover');
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      void this.engine.initAudio();
      void this.importAudioFiles(files);
    });
  }

  // ===========================================================================
  // STATE MUTATIONS (SKINS · JOGS · SHEETS · LOOPS · FILES)
  // ===========================================================================

  private setSkin(skin: EdjSkinId): void {
    this.skin = skin;
    try {
      localStorage.setItem('artss_edj_skin', skin);
    } catch {
      // ignore
    }
    this.applyThemeAttributes();
    this.refreshPlatterVisuals();
    this.refreshDrawerContent();

    const quickBtn = this.consoleEl.querySelector<HTMLElement>('[data-quick-light-dark]');
    if (quickBtn) quickBtn.textContent = getEdjSkinDef(skin).isLight ? '☾' : '☀';
  }

  private setJogTheme(theme: JogThemeId): void {
    this.jogTheme = theme;
    try {
      localStorage.setItem('artss_jog_theme', theme);
    } catch {
      // ignore
    }
    this.refreshPlatterVisuals();
    this.refreshDrawerContent();
  }

  private setJogRingColor(target: DeckId | 'BOTH', hex: string | null): void {
    if (target === 'A' || target === 'BOTH') {
      this.jogColorA = hex;
      try {
        if (hex) localStorage.setItem('artss_jog_col_a', hex);
        else localStorage.removeItem('artss_jog_col_a');
      } catch {
        // ignore
      }
    }
    if (target === 'B' || target === 'BOTH') {
      this.jogColorB = hex;
      try {
        if (hex) localStorage.setItem('artss_jog_col_b', hex);
        else localStorage.removeItem('artss_jog_col_b');
      } catch {
        // ignore
      }
    }
    this.refreshPlatterVisuals();
    this.refreshDrawerContent();
  }

  private refreshPlatterVisuals(): void {
    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const pal = this.resolveJogPalette(deck);
      const disc = this.elCache.get(`platter-${deck}`);
      if (disc) disc.style.background = pal.platterBg;
      const art = this.consoleEl.querySelector<HTMLElement>(`[data-platter-art="${deck}"]`);
      if (art) art.innerHTML = this.buildPlatterSvg(deck, pal);
      const spindle = this.elCache.get(`spindle-${deck}`);
      if (spindle) {
        spindle.style.background = pal.spindleBg;
        spindle.style.borderColor = pal.ringCol;
        spindle.style.color = pal.spindleInk;
      }
      this.ringSig[deck] = '';
    });
  }

  private setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    const overlay = this.elCache.get('drawer-overlay');
    if (overlay) {
      overlay.classList.toggle('is-open', open);
      overlay.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    if (open) this.refreshDrawerContent();
  }

  private refreshDrawerContent(): void {
    const body = this.elCache.get('drawer-body');
    if (!body) return;
    body.innerHTML = this.renderDrawerBodyHTML();
    this.bindDrawerInteractions();
    const recBtn = body.querySelector<HTMLElement>('[data-el="drawer-rec-btn"]');
    if (recBtn) this.elCache.set('drawer-rec-btn', recBtn);
    const recLbl = body.querySelector<HTMLElement>('[data-el="drawer-rec-lbl"]');
    if (recLbl) this.elCache.set('drawer-rec-lbl', recLbl);
  }

  private toggleDeckTab(deckId: DeckId, tab: Exclude<DeckTab, null>): void {
    const next = this.deckTab[deckId] === tab ? null : tab;
    if (next !== null && window.innerWidth <= 760) {
      const other: DeckId = deckId === 'A' ? 'B' : 'A';
      if (this.deckTab[other] !== null) {
        this.deckTab[other] = null;
        this.refreshDeckSheet(other);
      }
    }
    this.deckTab[deckId] = next;
    this.refreshDeckSheet(deckId);
  }

  private closeDeckTab(deckId: DeckId): void {
    if (this.deckTab[deckId] === null) return;
    this.deckTab[deckId] = null;
    this.refreshDeckSheet(deckId);
  }

  private refreshDeckSheet(deckId: DeckId): void {
    const active = this.deckTab[deckId];
    const host = this.consoleEl.querySelector<HTMLElement>(`[data-sheet-host="${deckId}"]`);
    if (host) {
      host.innerHTML = this.renderDeckSheetHTML(deckId);
      host.classList.toggle('is-open', active !== null);
      if (active !== null) {
        this.bindSheetInteractions(deckId);
        host.querySelectorAll<HTMLElement>('[data-el]').forEach((el) => {
          const k = el.dataset.el;
          if (k) this.elCache.set(k, el);
        });
      }
    }
    const bay = this.consoleEl.querySelector<HTMLElement>(`[data-deck-bay="${deckId}"]`);
    if (bay) bay.classList.toggle('has-sheet', active !== null);

    this.consoleEl.querySelectorAll<HTMLElement>(`[data-deck-tab^="${deckId}:"]`).forEach((btn) => {
      const k = (btn.dataset.deckTab ?? '').split(':')[1];
      btn.classList.toggle('is-active', k === active);
    });
  }

  private clearLoopRiser(deckId: DeckId): void {
    this.loopRiserTimers[deckId].forEach((id) => window.clearTimeout(id));
    this.loopRiserTimers[deckId] = [];
  }

  private triggerLoopPreset(deckId: DeckId, presetId: LoopPresetId): void {
    this.clearLoopRiser(deckId);
    if (this.activeLoopPreset[deckId] === presetId) {
      this.activeLoopPreset[deckId] = null;
      this.engine.endLoopRoll(deckId);
      this.engine.toggleLoop(deckId, 0);
      this.refreshDeckSheet(deckId);
      return;
    }

    const preset = LOOP_PERFORMANCE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;

    this.activeLoopPreset[deckId] = presetId;
    const deck = this.engine.state.decks[deckId];
    if (preset.slip && !deck.slipMode) this.engine.toggleSlipMode(deckId);
    if (preset.echo) {
      this.engine.setFxMomentary('echo');
      this.engine.setXYPad(0.62, 0.56, true);
    }

    if (preset.escalate) {
      const beatMs = Math.max(250, Math.round((60 / Math.max(70, deck.bpm)) * 1000));
      this.engine.startLoopRoll(deckId, 1);
      this.loopRiserTimers[deckId].push(
        window.setTimeout(() => this.engine.startLoopRoll(deckId, 0.5), beatMs * 2),
        window.setTimeout(() => this.engine.startLoopRoll(deckId, 0.25), beatMs * 3),
        window.setTimeout(() => this.engine.startLoopRoll(deckId, 0.125), beatMs * 3.5),
        window.setTimeout(() => {
          this.engine.endLoopRoll(deckId);
          this.activeLoopPreset[deckId] = null;
          this.refreshDeckSheet(deckId);
        }, beatMs * 4.5)
      );
    } else {
      this.engine.toggleLoop(deckId, preset.beats);
    }

    this.refreshDeckSheet(deckId);
    this.showToast(`${this.t('Дека', 'Deck')} ${deckId}: ${preset.label}`);
  }

  // ===========================================================================
  // LOCAL FILE LOADING, DEEP VAULT & .ARTSS PROJECTS
  // ===========================================================================

  private async pickTrackForDeck(deckId: DeckId): Promise<void> {
    const nativeFiles = await deepFileVault.pickAudioFilesNative();
    if (nativeFiles && nativeFiles[0]) {
      const f = nativeFiles[0];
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
        if (picked) {
          if (picked.files.length === 0) {
            this.showToast(this.t('В папке нет аудиофайлов', 'No audio files in folder'));
            return;
          }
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
      // User dismissed file picker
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
    }, 2200);
  }

  // ===========================================================================
  // ZERO-JITTER ANIMATION & DIRTY-CHECKED DOM SYNC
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
      this.setClass(`clamp-${deck}`, 'is-active', d.loopRollBeats > 0);
      this.setClass(`sync-${deck.toLowerCase()}`, 'is-on', d.isSync);

      const volNorm = clamp(d.volume / 1.15, 0, 1);
      this.setStyle(`vol-fill-${deck}`, 'height', `${Math.round(volNorm * 100)}%`);
      this.setStyle(`vol-cap-${deck}`, 'bottom', `${(volNorm * 84).toFixed(1)}%`);

      // Live indicator dots on side tabs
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

      // If EQ sheet is open for this deck, sync faders + filter smoothly
      if (this.deckTab[deck] === 'EQ') {
        const bands: Array<{ key: 'low' | 'mid' | 'high'; val: number }> = [
          { key: 'low', val: d.eqLow },
          { key: 'mid', val: d.eqMid },
          { key: 'high', val: d.eqHigh },
        ];
        for (const b of bands) {
          const norm = clamp((b.val + 12) / 24, 0, 1);
          this.setText(`eq-val-${deck}-${b.key}`, `${b.val > 0 ? '+' : ''}${b.val.toFixed(0)} dB`);
          this.setStyle(`eq-fill-${deck}-${b.key}`, 'height', `${Math.round(norm * 100)}%`);
          this.setStyle(`eq-cap-${deck}-${b.key}`, 'bottom', `${(norm * 82).toFixed(1)}%`);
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
    this.setClass('automix-btn', 'is-live', ma.active);
    this.setStyle('automix-prog', 'width', `${ma.active ? Math.round(ma.progress * 100) : 0}%`);
    this.setText(
      'automix-lbl',
      ma.active ? `${this.t('СВОДКА', 'MIX')} ${ma.barsRemaining}B` : this.t('СВОДКА', 'MIX')
    );

    const rec = s.recorder;
    this.setClass('drawer-trigger', 'is-recording', rec.isRecording);
    this.setClass('drawer-rec-btn', 'is-recording', rec.isRecording);
    if (rec.isRecording) {
      this.setText('drawer-rec-lbl', `${this.t('Стоп', 'Stop')} · ${formatTime(rec.durationSec)}`);
    }
  }

  private onFrame = (nowMs: number): void => {
    const dt = clamp((nowMs - this.lastFrameMs) / 1000, 0.001, 0.05);
    this.lastFrameMs = nowMs;

    this.engine.update(dt, true);
    const s = this.engine.state;

    (['A', 'B'] as DeckId[]).forEach((deck) => {
      const d = s.decks[deck];

      // 1. GPU-only platter rotation (zero layout thrash)
      const angle = Number.isFinite(d.jogAngle) ? d.jogAngle : 0;
      this.setStyle(`platter-${deck}`, 'transform', `rotate3d(0,0,1,${angle.toFixed(2)}deg)`);

      // 2. Crisp DPR jog ring
      if (this.deckTab[deck] === null) {
        this.drawJogRing(deck, d);
      }

      // 3. Slim progress scrub bar & tabular time
      const prog = d.duration > 0 ? clamp(d.currentTime / d.duration, 0, 1) : 0;
      this.setStyle(`prog-${deck}`, 'width', `${(prog * 100).toFixed(2)}%`);
      const timeStr = this.deckTimeRemain[deck]
        ? formatTime(d.duration - d.currentTime, true)
        : formatTime(d.currentTime, false);
      this.setText(`time-${deck}`, timeStr);

      // 4. 10-segment VU LED meter (dirty-checked)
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
      this.setText(
        'drawer-rec-lbl',
        `${this.t('Стоп', 'Stop')} · ${formatTime(s.recorder.durationSec)}`
      );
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

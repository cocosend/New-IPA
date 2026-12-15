import type { SpectralCockpitEngine } from '../audio/SpectralCockpitEngine';
import type { ActiveFxName, DeckId } from '../types';
import {
  EDJ_SKIN_LIST,
  JOG_RING_COLOR_SWATCHES,
  JOG_THEME_LIST,
  LOOP_PERFORMANCE_PRESETS,
  type EdjSkinId,
  type JogThemeId,
  type LoopPresetId,
} from '../theme/jogPresetRegistry';

export type DeckTab = 'EQ' | 'LOOP' | 'FX' | 'CUES' | null;

export interface DeckSheetContext {
  engine: SpectralCockpitEngine;
  lang: 'ru' | 'en';
  activeLoopPreset: Record<DeckId, LoopPresetId | null>;
}

export interface SkinsSheetState {
  lang: 'ru' | 'en';
  skin: EdjSkinId;
  jogTheme: JogThemeId;
  jogColorA: string | null;
  jogColorB: string | null;
  jogColorTarget: DeckId | 'BOTH';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatTime(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = Math.floor(safe % 60);
  return `${mins < 10 ? `0${mins}` : mins}:${rem < 10 ? `0${rem}` : rem}`;
}

export function renderDeckSheetHTML(
  deckId: DeckId,
  tab: DeckTab,
  ctx: DeckSheetContext
): string {
  if (!tab) return '';
  const t = (ru: string, en: string) => (ctx.lang === 'ru' ? ru : en);
  const s = ctx.engine.state;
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
                <div class="artss-vfader artss-vfader--eq artss-vfader--${lower}" data-eq-fader="${deckId}:${b.key}">
                  <span class="artss-vfader-slot"></span>
                  <span class="artss-vfader-fill" data-el="eq-fill-${deckId}-${b.key}" style="height:${Math.round(norm * 100)}%"></span>
                  <span class="artss-vfader-cap" data-el="eq-cap-${deckId}-${b.key}" style="bottom:${(norm * 80).toFixed(1)}%"></span>
                </div>
                <button type="button" class="artss-kill-btn ${b.kill ? 'is-killed' : ''}" data-eq-kill="${deckId}:${b.key}">${b.label}</button>
              </div>
            `;
          })
          .join('')}
      </div>
      <div class="artss-flt-row">
        <span class="artss-flt-lbl">LPF</span>
        <div class="artss-flt-track artss-flt-track--${lower}" data-deck-filter="${deckId}">
          <span class="artss-flt-center"></span>
          <span class="artss-flt-fill" data-el="flt-fill-${deckId}" style="left:${fltLeft.toFixed(1)}%;width:${fltWidth.toFixed(1)}%"></span>
        </div>
        <span class="artss-flt-lbl">HPF</span>
      </div>
      <div class="artss-sheet-bar artss-sheet-bar--2">
        <button type="button" class="artss-bar-btn is-active" data-bass-swap="1">${t('ОБМЕН БАСОМ A↔B', 'BASS SWAP A↔B')}</button>
        <button type="button" class="artss-bar-btn" data-eq-reset="${deckId}">${t('СБРОС EQ', 'RESET EQ')}</button>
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
                <small>${t('ТАКТ', 'BEAT')}</small>
              </button>
            `;
          })
          .join('')}
      </div>
      <div class="artss-loop-presets">
        ${LOOP_PERFORMANCE_PRESETS.map(
          (pr) => `
            <button type="button" class="artss-preset-btn ${ctx.activeLoopPreset[deckId] === pr.id ? 'is-active' : ''}" data-loop-preset="${deckId}:${pr.id}">
              <strong>${pr.label}</strong>
              <small>${t(pr.subRu, pr.subEn)}</small>
            </button>
          `
        ).join('')}
      </div>
      <div class="artss-sheet-bar">
        <button type="button" class="artss-bar-btn" data-loop-mod="${deckId}:half">÷2</button>
        <button type="button" class="artss-bar-btn" data-loop-mod="${deckId}:double">×2</button>
        <button type="button" class="artss-bar-btn ${d.loopBeats > 0 ? 'is-danger' : ''}" data-loop-mod="${deckId}:exit">${t('ВЫКЛ', 'EXIT')}</button>
      </div>
    `;
  } else if (tab === 'FX') {
    const fxList: Array<{ id: Exclude<ActiveFxName, null>; label: string; sub: string }> = [
      { id: 'echo', label: 'ECHO', sub: t('Эхо', 'Delay') },
      { id: 'flanger', label: 'FLANGER', sub: t('Флэнжер', 'Sweep') },
      { id: 'phaser', label: 'PHASER', sub: t('Фейзер', 'Phase') },
      { id: 'crush', label: 'CRUSH', sub: t('Биткраш', 'Crush') },
    ];
    const xPct = Math.round(clamp(s.xyPad.x, 0, 1) * 100);
    const yPct = Math.round((1 - clamp(s.xyPad.y, 0, 1)) * 100);
    body = `
      <div class="artss-fx-row-top artss-fx-grid--${lower}">
        ${fxList
          .map(
            (fx) => `
              <button type="button" class="artss-pad-btn artss-pad-btn--compact ${s.activeFx === fx.id ? 'is-active' : ''}" data-fx-toggle="${fx.id}">
                <strong>${fx.label}</strong>
                <small>${fx.sub}</small>
              </button>
            `
          )
          .join('')}
      </div>
      <div class="artss-xy-pad artss-xy-pad--${lower} ${s.activeFx ? 'is-live' : ''}" data-xy-pad="1">
        <span class="artss-xy-axis-x" aria-hidden="true"></span>
        <span class="artss-xy-axis-y" aria-hidden="true"></span>
        <span class="artss-xy-lbl artss-xy-lbl--tl">DEPTH</span>
        <span class="artss-xy-lbl artss-xy-lbl--br">FREQ</span>
        <span class="artss-xy-dot" data-el="xy-dot" style="left:${xPct}%;top:${yPct}%"></span>
      </div>
      <div class="artss-sheet-bar artss-sheet-bar--2">
        <button type="button" class="artss-bar-btn" data-vinyl-brake="${deckId}">${t('ВИНИЛ ТОРМОЗ', 'VINYL BRAKE')}</button>
        <button type="button" class="artss-bar-btn ${s.activeFx ? 'is-danger' : ''}" data-fx-clear="1">${t('ВЫКЛ FX', 'FX OFF')}</button>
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
              <div class="artss-cue-cell">
                <button type="button" class="artss-pad-btn artss-cue-pad--${slot} ${armed ? 'is-armed' : ''}" data-hot-cue="${deckId}:${slot}">
                  <strong>CUE ${slot + 1}</strong>
                  <small>${armed ? formatTime(sec!) : t('СТАРТ', 'SET')}</small>
                </button>
                ${armed ? `<button type="button" class="artss-cue-clr" data-hot-cue-clear="${deckId}:${slot}" aria-label="Clear Cue ${slot + 1}">×</button>` : ''}
              </div>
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
    <div class="artss-modal-sheet artss-modal-sheet--${lower}" role="dialog" aria-label="Deck ${deckId} ${tab}">
      <div class="artss-sheet-grab" aria-hidden="true"></div>
      <div class="artss-sheet-head">
        <span class="artss-sheet-title">${t('Дека', 'Deck')} ${deckId} · ${tab}</span>
        <button type="button" class="artss-sheet-close" data-sheet-close="1" aria-label="Close">×</button>
      </div>
      <div class="artss-sheet-body">${body}</div>
    </div>
  `;
}

export function renderSkinsSheetHTML(state: SkinsSheetState): string {
  const t = (ru: string, en: string) => (state.lang === 'ru' ? ru : en);
  const activeRingCol = state.jogColorTarget === 'B' ? state.jogColorB : state.jogColorA;

  return `
    <div class="artss-modal-sheet artss-skins-sheet" role="dialog" aria-label="Deck & Turntable Skins">
      <div class="artss-sheet-grab" aria-hidden="true"></div>
      <div class="artss-sheet-head">
        <span class="artss-sheet-title">${t('Скины дек и вертушек', 'Deck & Turntable Skins')}</span>
        <button type="button" class="artss-sheet-close" data-skins-close="1" aria-label="Close">×</button>
      </div>

      <div class="artss-sheet-body artss-skins-body">
        <div class="artss-skins-group">
          <div class="artss-skins-label">${t('Корпус и деки', 'Deck Finishes')}</div>
          <div class="artss-skin-cards">
            ${EDJ_SKIN_LIST.map(
              (sk) => `
                <button type="button" class="artss-skin-card ${state.skin === sk.id ? 'is-active' : ''}" data-set-skin="${sk.id}">
                  <span class="artss-skin-preview" style="background:${sk.swatch}">
                    <i style="background:${sk.accentA}"></i>
                    <i style="background:${sk.accentB}"></i>
                  </span>
                  <span class="artss-skin-name">${t(sk.labelRu, sk.labelEn)}</span>
                </button>
              `
            ).join('')}
          </div>
        </div>

        <div class="artss-skins-group">
          <div class="artss-skins-label">${t('Диски вертушек', 'Vinyl Platters')}</div>
          <div class="artss-skin-cards artss-skin-cards--vinyl">
            ${JOG_THEME_LIST.map(
              (jt) => `
                <button type="button" class="artss-skin-card ${state.jogTheme === jt.id ? 'is-active' : ''}" data-set-jog="${jt.id}">
                  <span class="artss-vinyl-swatch" style="background:${jt.swatch}">
                    <span class="artss-vinyl-core"></span>
                  </span>
                  <span class="artss-skin-name">${t(jt.labelRu, jt.labelEn)}</span>
                </button>
              `
            ).join('')}
          </div>
        </div>

        <div class="artss-skins-group">
          <div class="artss-skins-row-head">
            <span class="artss-skins-label">${t('Подсветка колец', 'Ring Accent')}</span>
            <div class="artss-seg-group">
              <button type="button" class="artss-seg-btn ${state.jogColorTarget === 'BOTH' ? 'is-active' : ''}" data-ring-target="BOTH">A+B</button>
              <button type="button" class="artss-seg-btn ${state.jogColorTarget === 'A' ? 'is-active' : ''}" data-ring-target="A">A</button>
              <button type="button" class="artss-seg-btn ${state.jogColorTarget === 'B' ? 'is-active' : ''}" data-ring-target="B">B</button>
            </div>
          </div>
          <div class="artss-color-row">
            ${JOG_RING_COLOR_SWATCHES.map(
              (sw) => `
                <button type="button" class="artss-color-pill ${(sw.hex ?? null) === activeRingCol ? 'is-active' : ''}" data-set-ring-col="${sw.hex ?? ''}" title="${t(sw.labelRu, sw.labelEn)}">
                  <span class="artss-color-dot" style="background:${sw.preview}"></span>
                </button>
              `
            ).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

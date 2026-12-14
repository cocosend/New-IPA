import type { DeckId } from '../types';
import {
  EDJ_SKIN_LIST,
  JOG_RING_COLOR_SWATCHES,
  JOG_THEME_LIST,
  getEdjSkinDef,
  type EdjSkinId,
  type JogThemeId,
} from '../theme/jogPresetRegistry';
import type { PwaStatusSnapshot } from '../services/pwaService';
import type { DeepVaultTrackMeta } from '../services/deepFileService';

export interface DrawerRenderState {
  lang: 'ru' | 'en';
  skin: EdjSkinId;
  jogTheme: JogThemeId;
  jogColorA: string | null;
  jogColorB: string | null;
  jogColorTarget: DeckId | 'BOTH';
  isRecording: boolean;
  recordingDurationLabel: string;
  hasWav: boolean;
  pwa: PwaStatusSnapshot;
  iosGuideOpen: boolean;
  vaultTracks: DeepVaultTrackMeta[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderConsoleDrawerBodyHTML(state: DrawerRenderState): string {
  const t = (ru: string, en: string) => (state.lang === 'ru' ? ru : en);
  const activeRingCol = state.jogColorTarget === 'B' ? state.jogColorB : state.jogColorA;
  const pwa = state.pwa;
  const skinDef = getEdjSkinDef(state.skin);

  const pwaActionHTML = pwa.isInstalled
    ? ''
    : pwa.isInstallable
      ? `<button type="button" class="artss-d-btn artss-d-btn--primary" data-pwa-install="1">${t('Установить приложение', 'Install App')}</button>`
      : pwa.isIOS
        ? `<button type="button" class="artss-d-btn artss-d-btn--primary" data-pwa-ios="1">${t('На экран iPhone', 'Add to iPhone')}</button>`
        : '';

  const updateBtnHTML = pwa.updateAvailable
    ? `<button type="button" class="artss-d-btn artss-d-btn--primary" data-pwa-update="1">${t('Обновить версию', 'Update App')}</button>`
    : '';

  const iosGuideHTML =
    state.iosGuideOpen && pwa.isIOS && !pwa.isInstalled
      ? `<p class="artss-ios-tip">${t(
          'В Safari нажмите «Поделиться» и выберите «На экран «Домой»».',
          'In Safari tap Share and select "Add to Home Screen".'
        )}</p>`
      : '';

  const vaultListHTML =
    state.vaultTracks.length > 0
      ? `
        <div class="artss-vault-list">
          ${state.vaultTracks
            .slice(0, 16)
            .map(
              (tr) => `
                <div class="artss-vault-row">
                  <span class="artss-vault-name" title="${escapeHtml(tr.name)}">${escapeHtml(tr.name)}</span>
                  <div class="artss-vault-acts">
                    <button type="button" class="artss-vault-deck" data-vault-load="A:${tr.id}">A</button>
                    <button type="button" class="artss-vault-deck" data-vault-load="B:${tr.id}">B</button>
                    <button type="button" class="artss-vault-del" data-vault-del="${tr.id}" aria-label="Remove">×</button>
                  </div>
                </div>
              `
            )
            .join('')}
        </div>
      `
      : `<p class="artss-empty-note">${t('Загрузите аудиофайлы или папку — треки сохранятся локально для работы офлайн.', 'Load audio files or a folder — tracks stay cached for offline sets.')}</p>`;

  return `
    <section class="artss-d-section">
      <div class="artss-d-sec-head">
        <h3>${t('Треки и файлы', 'Tracks & Files')}</h3>
        <span class="artss-d-meta">${state.vaultTracks.length} ${t('офлайн', 'offline')}</span>
      </div>
      <div class="artss-d-actions">
        <button type="button" class="artss-d-btn artss-d-btn--primary" data-pick-files="files">${t('Выбрать треки', 'Add Tracks')}</button>
        <button type="button" class="artss-d-btn" data-pick-files="folder">${t('Открыть папку', 'Open Folder')}</button>
        <button type="button" class="artss-d-btn" data-export-project="1">${t('Сохранить .artss', 'Save .artss')}</button>
        <button type="button" class="artss-d-btn" data-pick-files="project">${t('Открыть .artss', 'Load .artss')}</button>
      </div>
      ${vaultListHTML}
    </section>

    <section class="artss-d-section">
      <div class="artss-d-sec-head">
        <h3>${t('Тема пульта', 'Console Finish')}</h3>
        <span class="artss-d-meta">${t(skinDef.fullNameRu, skinDef.fullNameEn)}</span>
      </div>
      <div class="artss-swatch-row">
        ${EDJ_SKIN_LIST.map(
          (sk) => `
            <button type="button" class="artss-swatch-btn ${state.skin === sk.id ? 'is-active' : ''}" data-set-skin="${sk.id}">
              <span class="artss-swatch-dot" style="background:${sk.swatch}"></span>
              <span>${t(sk.labelRu, sk.labelEn)}</span>
            </button>
          `
        ).join('')}
      </div>

      <div class="artss-d-subhead">
        <span>${t('Диски джогов', 'Jog Platters')}</span>
      </div>
      <div class="artss-swatch-grid">
        ${JOG_THEME_LIST.map(
          (jt) => `
            <button type="button" class="artss-swatch-btn ${state.jogTheme === jt.id ? 'is-active' : ''}" data-set-jog="${jt.id}">
              <span class="artss-swatch-dot" style="background:${jt.swatch}"></span>
              <span>${t(jt.labelRu, jt.labelEn)}</span>
            </button>
          `
        ).join('')}
      </div>

      <div class="artss-d-subhead">
        <span>${t('Цвет подсветки колец', 'Ring Accent Color')}</span>
        <div class="artss-seg-group">
          <button type="button" class="artss-seg-btn ${state.jogColorTarget === 'BOTH' ? 'is-active' : ''}" data-ring-target="BOTH">A+B</button>
          <button type="button" class="artss-seg-btn ${state.jogColorTarget === 'A' ? 'is-active' : ''}" data-ring-target="A">A</button>
          <button type="button" class="artss-seg-btn ${state.jogColorTarget === 'B' ? 'is-active' : ''}" data-ring-target="B">B</button>
        </div>
      </div>
      <div class="artss-color-grid">
        ${JOG_RING_COLOR_SWATCHES.map(
          (sw) => `
            <button type="button" class="artss-color-btn ${(sw.hex ?? null) === activeRingCol ? 'is-active' : ''}" data-set-ring-col="${sw.hex ?? ''}">
              <span class="artss-color-chip" style="background:${sw.preview}"></span>
              <span>${t(sw.labelRu, sw.labelEn)}</span>
            </button>
          `
        ).join('')}
      </div>
    </section>

    <section class="artss-d-section">
      <div class="artss-d-sec-head">
        <h3>${t('Запись и приложение', 'Recording & App')}</h3>
        <span class="artss-d-meta">${pwa.isOnline ? t('Онлайн', 'Online') : t('Офлайн', 'Offline')}</span>
      </div>
      <div class="artss-d-actions">
        <button type="button" class="artss-d-btn ${state.isRecording ? 'is-recording' : ''}" data-rec-toggle="1" data-el="drawer-rec-btn">
          <span data-el="drawer-rec-lbl">${state.isRecording ? `${t('Стоп', 'Stop')} · ${state.recordingDurationLabel}` : t('Записать микс WAV', 'Record WAV Mix')}</span>
        </button>
        <button type="button" class="artss-d-btn ${state.hasWav ? '' : 'is-disabled'}" data-rec-download="1" ${state.hasWav ? '' : 'disabled'}>
          ${t('Скачать WAV', 'Download WAV')}
        </button>
        <button type="button" class="artss-d-btn" data-toggle-lang="1">
          ${state.lang === 'ru' ? 'Language: EN' : 'Язык: RU'}
        </button>
        ${pwaActionHTML}
        ${updateBtnHTML}
      </div>
      ${iosGuideHTML}
    </section>
  `;
}

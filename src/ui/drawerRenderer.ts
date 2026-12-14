import type { PwaStatusSnapshot } from '../services/pwaService';
import type { DeepVaultTrackMeta } from '../services/deepFileService';

export interface DrawerRenderState {
  lang: 'ru' | 'en';
  isLight: boolean;
  isRecording: boolean;
  recordingDurationLabel: string;
  hasWav: boolean;
  pwa: PwaStatusSnapshot;
  iosGuideOpen: boolean;
  vaultTracks: DeepVaultTrackMeta[];
  transitionBars: 4 | 8 | 16;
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
  const pwa = state.pwa;

  const pwaActionHTML = pwa.isInstalled
    ? ''
    : pwa.isInstallable
      ? `<button type="button" class="artss-d-btn artss-d-btn--primary" data-pwa-install="1">${t('Установить приложение', 'Install App')}</button>`
      : pwa.isIOS
        ? `<button type="button" class="artss-d-btn artss-d-btn--primary" data-pwa-ios="1">${t('На экран iPhone', 'Add to iPhone')}</button>`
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
            .slice(0, 14)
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
      : `<p class="artss-empty-note">${t('Добавьте треки — они сохранятся для быстрой загрузки в Деку A и B.', 'Add audio tracks — they stay ready for Deck A & B.')}</p>`;

  return `
    <section class="artss-d-section">
      <div class="artss-d-sec-head">
        <h3>${t('Медиатека', 'Library')}</h3>
        <span class="artss-d-meta">${state.vaultTracks.length}</span>
      </div>
      <div class="artss-d-actions">
        <button type="button" class="artss-d-btn artss-d-btn--primary" data-pick-files="files">${t('Загрузить треки', 'Load Tracks')}</button>
        <button type="button" class="artss-d-btn" data-pick-files="folder">${t('Папка', 'Folder')}</button>
      </div>
      ${vaultListHTML}
    </section>

    <section class="artss-d-section">
      <div class="artss-d-sec-head">
        <h3>${t('ИИ-Сводка', 'AI AutoMix')}</h3>
        <span class="artss-d-meta">Gemini · C++20 DSP</span>
      </div>
      <div class="artss-bars-row">
        ${([4, 8, 16] as const)
          .map(
            (bars) => `
              <button type="button" class="artss-d-btn ${state.transitionBars === bars ? 'artss-d-btn--primary' : ''}" data-automix-bars="${bars}">
                ${bars} ${t('тактов', 'bars')}
              </button>
            `
          )
          .join('')}
      </div>
    </section>

    <section class="artss-d-section">
      <div class="artss-d-sec-head">
        <h3>${t('Запись и настройки', 'Record & Settings')}</h3>
      </div>
      <div class="artss-d-actions">
        <button type="button" class="artss-d-btn ${state.isRecording ? 'is-recording' : ''}" data-rec-toggle="1" data-el="drawer-rec-btn">
          <span data-el="drawer-rec-lbl">${state.isRecording ? `${t('Стоп', 'Stop')} · ${state.recordingDurationLabel}` : t('Записать WAV', 'Record WAV')}</span>
        </button>
        <button type="button" class="artss-d-btn ${state.hasWav ? '' : 'is-disabled'}" data-rec-download="1" ${state.hasWav ? '' : 'disabled'}>
          ${t('Скачать WAV', 'Save WAV')}
        </button>
        <button type="button" class="artss-d-btn" data-export-project="1">${t('Сохранить .artss', 'Save .artss')}</button>
        <button type="button" class="artss-d-btn" data-pick-files="project">${t('Открыть .artss', 'Load .artss')}</button>
        <button type="button" class="artss-d-btn" data-quick-light-dark="1">
          ${state.isLight ? t('Тёмный режим', 'Night Mode') : t('Белый режим', 'White Mode')}
        </button>
        <button type="button" class="artss-d-btn" data-toggle-lang="1">
          ${state.lang === 'ru' ? 'English' : 'Русский'}
        </button>
        ${pwaActionHTML}
      </div>
      ${iosGuideHTML}
    </section>
  `;
}

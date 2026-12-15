import type { DeckId } from '../types';
import type { DeepVaultTrackMeta } from '../services/deepFileService';
import type {
  AudiusTrackResult,
  ExternalEmbedMeta,
  RadioStationResult,
} from '../services/musicSourcesService';
import type { PwaStatusSnapshot } from '../services/pwaService';
import {
  MIDI_LEARN_TARGETS,
  MIDI_PROFILES,
  type ExtendedMidiState,
} from '../services/midiService';

export type SourceTab =
  | 'files'
  | 'youtube'
  | 'soundcloud'
  | 'audius'
  | 'streams'
  | 'midi'
  | 'record';

export interface TrackLoaderRenderState {
  lang: 'ru' | 'en';
  targetDeck: DeckId;
  activeTab: SourceTab;
  vaultTracks: DeepVaultTrackMeta[];
  audiusQuery: string;
  audiusLoading: boolean;
  audiusTracks: AudiusTrackResult[];
  youtubeQuery: string;
  youtubeLoading: boolean;
  youtubeItems: ExternalEmbedMeta[];
  soundcloudQuery: string;
  soundcloudLoading: boolean;
  soundcloudItems: ExternalEmbedMeta[];
  radioGenre: string;
  radioLoading: boolean;
  radioStations: RadioStationResult[];
  mediaInputUrl: string;
  mediaLoading: boolean;
  midiState: ExtendedMidiState;
  isRecording: boolean;
  recordingDurationLabel: string;
  hasWav: boolean;
  transitionBars: 4 | 8 | 16;
  pwa: PwaStatusSnapshot;
  iosGuideOpen: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s < 10 ? `0${s}` : s}`;
}

export function renderTrackLoaderHTML(state: TrackLoaderRenderState): string {
  const t = (ru: string, en: string) => (state.lang === 'ru' ? ru : en);
  const deck = state.targetDeck;

  const tabs: Array<{ id: SourceTab; label: string }> = [
    { id: 'files', label: t('Файлы · WAV', 'Files · WAV') },
    { id: 'youtube', label: 'YouTube' },
    { id: 'soundcloud', label: 'SoundCloud' },
    { id: 'audius', label: 'Audius' },
    { id: 'streams', label: t('Стримы / URL', 'Streams / URL') },
    { id: 'midi', label: state.midiState.connected ? 'MIDI ●' : 'MIDI' },
    { id: 'record', label: t('Запись', 'Record') },
  ];

  let body = '';

  if (state.activeTab === 'files') {
    const vaultRows =
      state.vaultTracks.length > 0
        ? `<div class="artss-source-list">${state.vaultTracks
            .slice(0, 24)
            .map(
              (tr) => `
                <div class="artss-source-row">
                  <div class="artss-source-info">
                    <strong class="artss-source-title" title="${escapeHtml(tr.name)}">${escapeHtml(tr.name)}</strong>
                    <span class="artss-source-sub">${escapeHtml(tr.folder || 'Local')} · ${Math.max(1, Math.round(tr.sizeBytes / 1024 / 1024))} MB</span>
                  </div>
                  <div class="artss-source-acts">
                    <button type="button" class="artss-load-chip artss-load-chip--a" data-vault-load="A:${tr.id}">A</button>
                    <button type="button" class="artss-load-chip artss-load-chip--b" data-vault-load="B:${tr.id}">B</button>
                    <button type="button" class="artss-row-del" data-vault-del="${tr.id}" aria-label="Remove">×</button>
                  </div>
                </div>`
            )
            .join('')}</div>`
        : `<p class="artss-source-note">${t(
            'Поддерживаются WAV, MP3, FLAC, M4A, AAC, AIFF, OGG. Перетащите файл прямо на деку или выберите через Файлы.',
            'Supports WAV, MP3, FLAC, M4A, AAC, AIFF, OGG. Drag onto a deck or pick from Files.'
          )}</p>`;

    body = `
      <div class="artss-source-cta-row">
        <button type="button" class="artss-primary-btn" data-pick-files="files">${t(`Выбрать WAV / MP3 → Дека ${deck}`, `Pick WAV / MP3 → Deck ${deck}`)}</button>
        <button type="button" class="artss-secondary-btn" data-pick-files="folder">${t('Папка / MusiCloud', 'Folder / MusiCloud')}</button>
      </div>
      ${vaultRows}
    `;
  } else if (state.activeTab === 'youtube') {
    const listHtml = state.youtubeLoading
      ? `<p class="artss-source-note">${t('Поиск YouTube…', 'Searching YouTube…')}</p>`
      : state.youtubeItems.length > 0
        ? `<div class="artss-source-list">${state.youtubeItems
            .map(
              (item, idx) => `
                <div class="artss-source-row">
                  <div class="artss-source-info">
                    <strong class="artss-source-title">${escapeHtml(item.title)}</strong>
                    <span class="artss-source-sub">${escapeHtml(item.author)} · ${escapeHtml(item.durationLabel || 'YouTube')}</span>
                  </div>
                  <div class="artss-source-acts">
                    <button type="button" class="artss-load-chip artss-load-chip--a" data-yt-pick="A:${idx}">A</button>
                    <button type="button" class="artss-load-chip artss-load-chip--b" data-yt-pick="B:${idx}">B</button>
                  </div>
                </div>`
            )
            .join('')}</div>`
        : `<p class="artss-source-note">${t('Ищите треки YouTube или вставьте ссылку youtube.com / youtu.be.', 'Search YouTube or paste a youtube.com / youtu.be link.')}</p>`;

    body = `
      <form class="artss-search-form" data-youtube-form="1">
        <input type="search" class="artss-text-input" data-youtube-input="1" value="${escapeHtml(state.youtubeQuery)}" placeholder="${t('Поиск YouTube или ссылка…', 'Search YouTube or paste link…')}" />
        <button type="submit" class="artss-primary-btn artss-primary-btn--compact" ${state.youtubeLoading ? 'disabled' : ''}>${state.youtubeLoading ? '…' : t('Найти', 'Search')}</button>
      </form>
      ${listHtml}
    `;
  } else if (state.activeTab === 'soundcloud') {
    const listHtml = state.soundcloudLoading
      ? `<p class="artss-source-note">${t('Поиск SoundCloud…', 'Searching SoundCloud…')}</p>`
      : state.soundcloudItems.length > 0
        ? `<div class="artss-source-list">${state.soundcloudItems
            .map(
              (item, idx) => `
                <div class="artss-source-row">
                  <div class="artss-source-info">
                    <strong class="artss-source-title">${escapeHtml(item.title)}</strong>
                    <span class="artss-source-sub">${escapeHtml(item.author)} · SoundCloud</span>
                  </div>
                  <div class="artss-source-acts">
                    <button type="button" class="artss-load-chip artss-load-chip--a" data-sc-pick="A:${idx}">A</button>
                    <button type="button" class="artss-load-chip artss-load-chip--b" data-sc-pick="B:${idx}">B</button>
                  </div>
                </div>`
            )
            .join('')}</div>`
        : `<p class="artss-source-note">${t('Ищите треки SoundCloud или вставьте ссылку soundcloud.com.', 'Search SoundCloud or paste a soundcloud.com link.')}</p>`;

    body = `
      <form class="artss-search-form" data-soundcloud-form="1">
        <input type="search" class="artss-text-input" data-soundcloud-input="1" value="${escapeHtml(state.soundcloudQuery)}" placeholder="${t('Поиск SoundCloud или ссылка…', 'Search SoundCloud or paste link…')}" />
        <button type="submit" class="artss-primary-btn artss-primary-btn--compact" ${state.soundcloudLoading ? 'disabled' : ''}>${state.soundcloudLoading ? '…' : t('Найти', 'Search')}</button>
      </form>
      ${listHtml}
    `;
  } else if (state.activeTab === 'audius') {
    const listHtml = state.audiusLoading
      ? `<p class="artss-source-note">${t('Поиск Audius…', 'Searching Audius…')}</p>`
      : state.audiusTracks.length > 0
        ? `<div class="artss-source-list">${state.audiusTracks
            .map(
              (tr) => `
                <div class="artss-source-row">
                  <div class="artss-source-info">
                    <strong class="artss-source-title">${escapeHtml(tr.title)}</strong>
                    <span class="artss-source-sub">${escapeHtml(tr.artist)} · ${escapeHtml(tr.genre)} · ${formatDuration(tr.durationSec)}</span>
                  </div>
                  <div class="artss-source-acts">
                    <button type="button" class="artss-load-chip artss-load-chip--a" data-audius-load="A:${escapeHtml(tr.id)}">A</button>
                    <button type="button" class="artss-load-chip artss-load-chip--b" data-audius-load="B:${escapeHtml(tr.id)}">B</button>
                  </div>
                </div>`
            )
            .join('')}</div>`
        : `<p class="artss-source-note">${t('Ищите треки Audius (House, Techno, DnB).', 'Search Audius tracks (House, Techno, DnB).')}</p>`;

    body = `
      <form class="artss-search-form" data-audius-form="1">
        <input type="search" class="artss-text-input" data-audius-input="1" value="${escapeHtml(state.audiusQuery)}" placeholder="${t('Поиск Audius…', 'Search Audius…')}" />
        <button type="submit" class="artss-primary-btn artss-primary-btn--compact">${t('Найти', 'Search')}</button>
      </form>
      ${listHtml}
    `;
  } else if (state.activeTab === 'streams') {
    const genres = ['house', 'techno', 'trance', 'dnb', 'hiphop', 'lofi'] as const;
    const stationsHtml = state.radioLoading
      ? `<p class="artss-source-note">${t('Загрузка стримов…', 'Loading streams…')}</p>`
      : `<div class="artss-source-list">${state.radioStations
          .map(
            (st, idx) => `
              <div class="artss-source-row">
                <div class="artss-source-info">
                  <strong class="artss-source-title">${escapeHtml(st.name)}</strong>
                  <span class="artss-source-sub">${escapeHtml(st.genre || 'Live')} · ${st.bitrate || 128} kbps</span>
                </div>
                <div class="artss-source-acts">
                  <button type="button" class="artss-load-chip artss-load-chip--a" data-radio-pick="A:${idx}">A</button>
                  <button type="button" class="artss-load-chip artss-load-chip--b" data-radio-pick="B:${idx}">B</button>
                </div>
              </div>`
          )
          .join('')}</div>`;

    body = `
      <form class="artss-search-form" data-url-form="1">
        <input type="url" class="artss-text-input" data-url-input="1" value="${escapeHtml(state.mediaInputUrl)}" placeholder="${t('Прямая HTTPS-ссылка .wav / .mp3…', 'Direct HTTPS .wav / .mp3 URL…')}" />
        <button type="submit" class="artss-primary-btn artss-primary-btn--compact" ${state.mediaLoading ? 'disabled' : ''}>${t(`Дека ${deck}`, `Deck ${deck}`)}</button>
      </form>
      <div class="artss-genre-row">${genres
        .map(
          (g) =>
            `<button type="button" class="artss-genre-btn ${state.radioGenre === g ? 'is-active' : ''}" data-radio-genre="${g}">${g.toUpperCase()}</button>`
        )
        .join('')}</div>
      ${stationsHtml}
    `;
  } else if (state.activeTab === 'midi') {
    const ms = state.midiState;
    const learnRows = MIDI_LEARN_TARGETS.map((tgt) => {
      const bound = ms.mappings.find((m) => m.target === tgt.id);
      const isLearning = ms.learnTarget === tgt.id;
      const bindingText = bound
        ? `CH${bound.channel + 1} ${bound.type === 'cc' ? `CC#${bound.number}` : `NOTE ${bound.number}`}`
        : t('Не назначено', 'Unassigned');
      return `
        <div class="artss-midi-row ${isLearning ? 'is-learning' : ''}">
          <div class="artss-source-info">
            <strong class="artss-source-title">${state.lang === 'ru' ? tgt.labelRu : tgt.label}</strong>
            <span class="artss-source-sub">${bindingText}</span>
          </div>
          <button type="button" class="artss-midi-learn-btn ${isLearning ? 'is-learning' : ''}" data-midi-learn="${tgt.id}">
            ${isLearning ? t('Крутите ручку…', 'Move control…') : 'LEARN'}
          </button>
        </div>`;
    }).join('');

    body = `
      <div class="artss-midi-top">
        <button type="button" class="artss-primary-btn" data-midi-connect="1">${ms.connected ? t('Обновить USB MIDI', 'Rescan USB MIDI') : t('Подключить USB MIDI', 'Connect USB MIDI')}</button>
        <button type="button" class="artss-secondary-btn" data-midi-reset="1">${t('Сброс карты', 'Reset Map')}</button>
      </div>
      <div class="artss-midi-status">
        <strong>${ms.connected ? t('Подключено', 'Connected') : 'MIDI'}:</strong>
        <span>${ms.devices.length > 0 ? ms.devices.map(escapeHtml).join(' · ') : escapeHtml(ms.lastMessageLabel)}</span>
      </div>
      <div class="artss-midi-profiles">${MIDI_PROFILES.map(
        (prof) => `
          <button type="button" class="artss-midi-profile-btn ${ms.profile === prof.id ? 'is-active' : ''}" data-midi-profile="${prof.id}">
            <strong>${escapeHtml(prof.name)}</strong>
            <span>${escapeHtml(prof.subtitle)}</span>
          </button>`
      ).join('')}</div>
      <div class="artss-source-list">${learnRows}</div>
    `;
  } else {
    body = `
      <div class="artss-rec-block">
        <div class="artss-rec-row">
          <button type="button" class="artss-primary-btn ${state.isRecording ? 'is-recording' : ''}" data-rec-toggle="1">
            <span data-el="drawer-rec-lbl">${state.isRecording ? `${t('Стоп записи', 'Stop')} · ${state.recordingDurationLabel}` : t('Записать микс в WAV', 'Record WAV')}</span>
          </button>
          <button type="button" class="artss-secondary-btn ${state.hasWav ? '' : 'is-disabled'}" data-rec-download="1" ${state.hasWav ? '' : 'disabled'}>${t('Скачать WAV', 'Save WAV')}</button>
        </div>
        <div class="artss-bars-row">${([4, 8, 16] as const)
          .map(
            (bars) =>
              `<button type="button" class="artss-secondary-btn ${state.transitionBars === bars ? 'is-active' : ''}" data-automix-bars="${bars}">${bars} ${t('тактов', 'bars')}</button>`
          )
          .join('')}</div>
        <div class="artss-rec-row">
          <button type="button" class="artss-secondary-btn" data-export-project="1">${t('Сохранить .artss', 'Save .artss')}</button>
          <button type="button" class="artss-secondary-btn" data-pick-files="project">${t('Открыть .artss', 'Open .artss')}</button>
          <button type="button" class="artss-secondary-btn" data-toggle-lang="1">${state.lang === 'ru' ? 'English' : 'Русский'}</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="artss-loader-sheet" role="dialog" aria-label="${t('Источники и MIDI', 'Sources & MIDI')}">
      <div class="artss-loader-head">
        <div class="artss-loader-target">
          <span class="artss-loader-title">${t('Источники и MIDI', 'Sources & MIDI')}</span>
          <div class="artss-seg-group" role="tablist">
            <button type="button" class="artss-seg-btn ${deck === 'A' ? 'is-active is-a' : ''}" data-loader-target="A">${t('Дека A', 'Deck A')}</button>
            <button type="button" class="artss-seg-btn ${deck === 'B' ? 'is-active is-b' : ''}" data-loader-target="B">${t('Дека B', 'Deck B')}</button>
          </div>
        </div>
        <button type="button" class="artss-close-btn" data-loader-close="1" aria-label="Close">×</button>
      </div>
      <div class="artss-source-tabs">${tabs
        .map(
          (tb) =>
            `<button type="button" class="artss-source-tab ${state.activeTab === tb.id ? 'is-active' : ''}" data-source-tab="${tb.id}">${tb.label}</button>`
        )
        .join('')}</div>
      <div class="artss-loader-body">${body}</div>
    </div>
  `;
}

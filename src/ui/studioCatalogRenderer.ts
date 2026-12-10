import {
  CINEMATIC_BACKDROPS,
  THEMES,
  THEME_LIST,
  ThemeId,
} from '../theme/themeRegistry';
import {
  HERO_SPECTRUM_STYLES,
  HeroSpectrumStyle,
  SURFACE_TEXTURES,
  SurfaceTextureId,
  VisualColorOverrides,
  VisualStudioConfig,
} from '../theme/visualStudioStore';
import type { SpectralCockpitEngine } from '../audio/SpectralCockpitEngine';
import {
  ActiveFxName,
  CockpitView,
  LocalCrateItemMeta,
  MixAutoStyle,
} from '../types';

export type VisualStudioTab = 'THEMES' | 'SKINS' | 'VISUALS';
export type AppLang = 'ru' | 'en';

export interface StudioCommandContext {
  state: SpectralCockpitEngine['state'];
  activeView: CockpitView;
  activeTheme: ThemeId;
  visualConfig: VisualStudioConfig;
  recentItems: LocalCrateItemMeta[];
  midiConnected: boolean;
  lang?: AppLang;
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FX_CARDS: {
  id: ActiveFxName;
  labelRu: string;
  labelEn: string;
  subRu: string;
  subEn: string;
  color: string;
}[] = [
  { id: 'riser', labelRu: 'Райзер', labelEn: 'Riser', subRu: 'Нарастание перед дропом', subEn: 'Tension sweep', color: '#ef4444' },
  { id: 'echo', labelRu: 'Эхо', labelEn: 'Echo', subRu: 'Даб-хвост при переходе', subEn: 'Dub feedback', color: '#38bdf8' },
  { id: 'phaser', labelRu: 'Фейзер', labelEn: 'Phaser', subRu: 'Аналоговая фаза', subEn: 'Analog notch', color: '#a78bfa' },
  { id: 'gate', labelRu: 'Гейт', labelEn: 'Gate', subRu: 'Ритмическая нарезка', subEn: 'Trance chop', color: '#f59e0b' },
  { id: 'flanger', labelRu: 'Фленджер', labelEn: 'Flanger', subRu: 'Реактивный гребень', subEn: 'Jet comb', color: '#34d399' },
  { id: 'crush', labelRu: 'Биткраш', labelEn: 'Crush', subRu: 'Lo-Fi 8-бит перегруз', subEn: 'Lo-fi 8-bit', color: '#fb7185' },
];

const AUTOMIX_CARDS: {
  id: MixAutoStyle;
  labelRu: string;
  labelEn: string;
  subRu: string;
  subEn: string;
}[] = [
  { id: 'SMOOTH', labelRu: 'Плавный EQ', labelEn: 'Smooth', subRu: 'Мягкий кроссфейд полос', subEn: 'Equal-power EQ glide' },
  { id: 'BASS_SWAP', labelRu: 'Обмен баса', labelEn: 'Bass Swap', subRu: 'Точный переброс саба в такт', subEn: 'Mid-phrase low flip' },
  { id: 'FILTER_SWEEP', labelRu: 'Свип фильтра', labelEn: 'Filter Sweep', subRu: 'Дуга резонансного LPF/HPF', subEn: 'Resonant LPF/HPF arc' },
  { id: 'ECHO_OUT', labelRu: 'Эхо-хвост', labelEn: 'Echo Out', subRu: 'Уход через реверб/эхо', subEn: 'Dub tail handover' },
  { id: 'STEM_DROP', labelRu: 'Стем-дроп', labelEn: 'Stem Drop', subRu: 'Сплетение вокала и ударных', subEn: 'Vocal & drum weave' },
  { id: 'CUT', labelRu: 'Резкий кат', labelEn: 'Cut Slam', subRu: 'Мгновенный сброс на сильную долю', subEn: 'Downbeat hard slam' },
];

const COLOR_EDITOR_FIELDS: {
  key: keyof VisualColorOverrides;
  labelRu: string;
  labelEn: string;
  subRu: string;
  subEn: string;
  swatches: string[];
}[] = [
  {
    key: 'panelBg',
    labelRu: 'Панели и деки',
    labelEn: 'Panels & Decks',
    subRu: 'Основной тон корпуса',
    subEn: 'Main surface tone',
    swatches: ['#050607', '#0c0d10', '#101216', '#161b24', '#1c1512', '#f1f3f6'],
  },
  {
    key: 'sidebarBg',
    labelRu: 'Навигация и топбар',
    labelEn: 'Sidebar & Rail',
    subRu: 'Тон верхней панели',
    subEn: 'Navigation dock tone',
    swatches: ['#000000', '#070809', '#090a0d', '#11161f', '#0a151e', '#e7eaf0'],
  },
  {
    key: 'deckAccentA',
    labelRu: 'Акцент Деки A',
    labelEn: 'Deck A Accent',
    subRu: 'Левый джог и индикаторы',
    subEn: 'Left platter & meters',
    swatches: ['#c6ff00', '#ef4444', '#e5b84b', '#f97316', '#ec4899', '#22c55e'],
  },
  {
    key: 'deckAccentB',
    labelRu: 'Акцент Деки B',
    labelEn: 'Deck B Accent',
    subRu: 'Правый джог и индикаторы',
    subEn: 'Right platter & meters',
    swatches: ['#f8fafc', '#38bdf8', '#93c5fd', '#818cf8', '#14b8a6', '#eab308'],
  },
  {
    key: 'buttonAccent',
    labelRu: 'Активные кнопки',
    labelEn: 'Active Buttons',
    subRu: 'Транспорт и подсветка',
    subEn: 'Transport & highlight',
    swatches: ['#c6ff00', '#f8fafc', '#22c55e', '#38bdf8', '#ef4444', '#f59e0b'],
  },
];

function renderCarouselSection(opts: {
  id: string;
  badgeColor: string;
  iconSvg: string;
  title: string;
  cardsHtml: string;
}): string {
  return `
    <section class="sc-cmd-section" data-cmd-section="${opts.id}">
      <header class="sc-cmd-section-head">
        <span class="sc-cmd-badge" style="--cmd-accent:${opts.badgeColor}" aria-hidden="true">
          ${opts.iconSvg}
        </span>
        <h3>${opts.title}</h3>
      </header>
      <div class="sc-carousel-strip" role="list">
        ${opts.cardsHtml}
      </div>
    </section>
  `;
}

export function renderCommandSidebarHTML(ctx: StudioCommandContext): string {
  const {
    state,
    activeView,
    activeTheme,
    visualConfig,
    recentItems,
    midiConnected,
    lang = 'ru',
  } = ctx;
  const isRu = lang === 'ru';
  const tr = (ru: string, en: string) => (isRu ? ru : en);
  const dA = state.decks.A;
  const dB = state.decks.B;
  const m = state.master;

  // 1. DECKS / ПУЛЬТ И ДЕКИ
  const decksCards = `
    <button type="button" class="sc-car-card ${activeView === 'CONTROL' ? 'is-active' : ''}" data-cmd="view:CONTROL" style="--card-accent:#c6ff00">
      <span class="sc-car-chip">DJ MIXER</span>
      <strong>${tr('Пульт DJ Миксера', 'DJ Mixer Console')}</strong>
      <span>A ${dA.bpm.toFixed(0)} · B ${dB.bpm.toFixed(0)} BPM</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="drawer:PADS" style="--card-accent:#c6ff00">
      <span class="sc-car-chip">PADS</span>
      <strong>${tr('Пэды, Лупы и Фильтры', 'Remix Pads & Filters')}</strong>
      <span>${tr('Метки · Петли · Стемы · FX', 'Cues · Loops · Stems · FX')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="drawer:PRO" style="--card-accent:#f8fafc">
      <span class="sc-car-chip">CDJ</span>
      <strong>${tr('Про-управление деками', 'Pro Deck Tools')}</strong>
      <span>${tr('Слип · Сдвиг тактов · Питч', 'Slip · Beat Jump · Pitch')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="load:A" style="--card-accent:#c6ff00">
      <span class="sc-car-chip">${tr('ДЕКА A', 'DECK A')}</span>
      <strong>${tr('Загрузить в Деку A', 'Load Track A')}</strong>
      <span>${esc(dA.title.slice(0, 18))}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="load:B" style="--card-accent:#f8fafc">
      <span class="sc-car-chip">${tr('ДЕКА B', 'DECK B')}</span>
      <strong>${tr('Загрузить в Деку B', 'Load Track B')}</strong>
      <span>${esc(dB.title.slice(0, 18))}</span>
    </button>
    <button type="button" class="sc-car-card ${dA.isSync || dB.isSync ? 'is-active' : ''}" data-cmd="deck:sync-both" style="--card-accent:#22c55e">
      <span class="sc-car-chip">SYNC</span>
      <strong>${tr('Синхронизация A/B', 'Beat Sync A/B')}</strong>
      <span>${tr('Выровнять сетку и BPM', 'Phase lock grid')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="deck:tap" style="--card-accent:#e2e8f0">
      <span class="sc-car-chip">BPM</span>
      <strong>${tr('Настучать темп (Tap)', 'Tap Tempo')}</strong>
      <span>${dA.bpm.toFixed(1)} BPM</span>
    </button>
  `;

  // 2. AUTOMIX / АВТО-DJ ТРЕКЕР
  const tset = state.tenTrackSet;
  const activeSlotLabel = `${String(tset.activeIndex + 1).padStart(2, '0')}/10`;
  const automixCards = `
    <button type="button" class="sc-car-card ${activeView === 'MIXAUTO' ? 'is-active' : ''}" data-cmd="view:MIXAUTO" style="--card-accent:#c6ff00">
      <span class="sc-car-chip">${tset.isRunning ? `${activeSlotLabel} LIVE` : '10-TRACK'}</span>
      <strong>${tr('Авто-DJ Трекер (10 треков)', '10-Track Auto-DJ Tracker')}</strong>
      <span>${tr('Сводящий мультиплеер-сет', 'Multi-player harmonic mixer')}</span>
    </button>
    <button type="button" class="sc-car-card ${tset.isRunning ? 'is-active' : ''}" data-cmd="tset:toggle" style="--card-accent:${tset.isRunning ? '#ef4444' : '#c6ff00'}">
      <span class="sc-car-chip">${tset.isRunning ? 'STOP' : 'PLAY'}</span>
      <strong>${tset.isRunning ? tr('Остановить Авто-Сет', 'Stop Auto-DJ Set') : tr('Запустить Авто-Сет', 'Start Auto-DJ Set')}</strong>
      <span>${tset.isRunning ? `${tr('Слот', 'Slot')} ${activeSlotLabel}` : tr('Непрерывное сведение 10 треков', 'Continuous 10-track mix')}</span>
    </button>
    <button type="button" class="sc-car-card ${state.mixAuto.active ? 'is-active' : ''}" data-cmd="tset:next" style="--card-accent:#00e5ff">
      <span class="sc-car-chip">${state.mixAuto.active ? `${state.mixAuto.barsRemaining}B` : 'NEXT'}</span>
      <strong>${tr('Свести следующий сейчас', 'Mix Next Track Now')}</strong>
      <span>${tr('Плавный переход к след. слоту', 'Immediate phrase transition')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="tset:optimize" style="--card-accent:#a855f7">
      <span class="sc-car-chip">CAMELOT</span>
      <strong>${tr('Сортировка по Камелот', 'Camelot Harmonic Sort')}</strong>
      <span>${tr('Тональность и кривая энергии', 'Key & energy arc order')}</span>
    </button>
    <button type="button" class="sc-car-card ${state.mixAuto.active ? 'is-active' : ''}" data-cmd="drawer:AUTO" style="--card-accent:#14b8a6">
      <span class="sc-car-chip">${state.mixAuto.active ? 'LIVE' : 'A↔B'}</span>
      <strong>${tr('Быстрое автосведение A↔B', 'Auto-Pilot A↔B')}</strong>
      <span>${tr('Кроссовер двух активных дек', 'Quick dual-deck crossfade')}</span>
    </button>
    ${AUTOMIX_CARDS.map(
      (am) => `
      <button type="button" class="sc-car-card ${state.mixAuto.style === am.id ? 'is-active' : ''}" data-cmd="automix:${am.id}" style="--card-accent:#2dd4bf">
        <span class="sc-car-chip">CURVE</span>
        <strong>${isRu ? am.labelRu : am.labelEn}</strong>
        <span>${isRu ? am.subRu : am.subEn}</span>
      </button>
    `
    ).join('')}
  `;

  // 3. MIXER / МИКШЕР И МАСТЕР
  const mixerCards = `
    <button type="button" class="sc-car-card" data-cmd="drawer:MIX" style="--card-accent:#f59e0b">
      <span class="sc-car-chip">EQ</span>
      <strong>${tr('Микшер и 3-полосный EQ', 'Mixer & 3-Band EQ')}</strong>
      <span>${tr('Срез частот · Фильтр · Гейн', 'Kills · Filter · Gain')}</span>
    </button>
    <button type="button" class="sc-car-card ${m.limiterEnabled ? 'is-active' : ''}" data-cmd="mixer:limiter" style="--card-accent:#22c55e">
      <span class="sc-car-chip">${m.limiterEnabled ? 'ON' : 'OFF'}</span>
      <strong>${tr('Мастер-лимитер', 'Master Limiter')}</strong>
      <span>${tr('Потолок', 'Ceil')} ${m.limiterCeilingDb.toFixed(1)} dB</span>
    </button>
    <button type="button" class="sc-car-card ${m.driveAmount > 0.25 ? 'is-active' : ''}" data-cmd="mixer:drive" style="--card-accent:#ef4444">
      <span class="sc-car-chip">${Math.round(m.driveAmount * 100)}%</span>
      <strong>${tr('Аналоговый драйв', 'Analog Drive')}</strong>
      <span>${tr('Тёплое насыщение баса', 'Harmonic saturation')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="mixer:reset" style="--card-accent:#94a3b8">
      <span class="sc-car-chip">0 dB</span>
      <strong>${tr('Сброс Мастер-шины', 'Reset Master Bus')}</strong>
      <span>${tr('Ровный EQ и чистый выход', 'Flat EQ & neutral')}</span>
    </button>
  `;

  // 4. STEMS / ИЗОЛЯЦИЯ СТЕМОВ
  const stemsCards = `
    <button type="button" class="sc-car-card" data-cmd="stems:A" style="--card-accent:#ec4899">
      <span class="sc-car-chip">${tr('ДЕКА A', 'DECK A')}</span>
      <strong>${tr('Стемы Деки A', 'Stems Deck A')}</strong>
      <span>${tr('Вокал · Ударные · Бас · Синт', '4-band stem isolator')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="stems:B" style="--card-accent:#38bdf8">
      <span class="sc-car-chip">${tr('ДЕКА B', 'DECK B')}</span>
      <strong>${tr('Стемы Деки B', 'Stems Deck B')}</strong>
      <span>${tr('Вокал · Ударные · Бас · Синт', '4-band stem isolator')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="stems-solo:vocals" style="--card-accent:#f472b6">
      <span class="sc-car-chip">SOLO</span>
      <strong>${tr('Акапелла (Вокал)', 'Acapella Vocal')}</strong>
      <span>${tr('Выделить только голос', 'Isolate vocal stem')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="stems-solo:drums" style="--card-accent:#fb7185">
      <span class="sc-car-chip">SOLO</span>
      <strong>${tr('Только ударные', 'Drums Only')}</strong>
      <span>${tr('Чистый ритм для сведения', 'Isolate percussion')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="stems-preset:inst" style="--card-accent:#c084fc">
      <span class="sc-car-chip">MUTE VOC</span>
      <strong>${tr('Убрать вокал', 'Mute Vocals')}</strong>
      <span>${tr('Чистый бит без голоса', 'Mute vocals cleanly')}</span>
    </button>
  `;

  // 5. FX STUDIO / DJ ЭФФЕКТЫ
  const fxCards = `
    <button type="button" class="sc-car-card" data-cmd="drawer:FX" style="--card-accent:#a855f7">
      <span class="sc-car-chip">XY</span>
      <strong>${tr('XY-панель эффектов', 'FX Pad Studio')}</strong>
      <span>${tr('Резонансный фильтр + FX', 'Touch X/Y resonant')}</span>
    </button>
    ${FX_CARDS.map(
      (fx) => `
      <button type="button" class="sc-car-card ${state.activeFx === fx.id ? 'is-active' : ''}" data-cmd="fx:${fx.id}" style="--card-accent:${fx.color}">
        <span class="sc-car-chip">${state.activeFx === fx.id ? tr('АКТИВЕН', 'ACTIVE') : 'FX'}</span>
        <strong>${isRu ? fx.labelRu : fx.labelEn}</strong>
        <span>${isRu ? fx.subRu : fx.subEn}</span>
      </button>
    `
    ).join('')}
  `;

  // 6. LIBRARY / ФОНОТЕКА И ЗАПИСЬ
  const libraryItems = recentItems.filter((it) => it.kind !== 'pattern');
  const libraryCards = `
    <button type="button" class="sc-car-card ${activeView === 'DRIVE' ? 'is-active' : ''}" data-cmd="library:LOCAL" style="--card-accent:#22c55e">
      <span class="sc-car-chip">${libraryItems.length}</span>
      <strong>${tr('Офлайн Фонотека', 'Offline Crate')}</strong>
      <span>${tr('Локальные треки и миксы', 'IndexedDB local audio')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="library:DRIVE" style="--card-accent:#38bdf8">
      <span class="sc-car-chip">CLOUD</span>
      <strong>Google Drive</strong>
      <span>${tr('Облачные треки и сеты', 'Cloud tracks & sets')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="session:save-quick" style="--card-accent:#a855f7">
      <span class="sc-car-chip">SAVE</span>
      <strong>${tr('Сохранить DJ-сессию', 'Save DJ Session')}</strong>
      <span>${tr('Запомнить метки и сет', 'Store project locally')}</span>
    </button>
    ${libraryItems
      .slice(0, 4)
      .map(
        (it) => `
      <button type="button" class="sc-car-card" data-cmd="crate-open:${esc(it.id)}" style="--card-accent:#64748b">
        <span class="sc-car-chip">${it.kind.toUpperCase()}</span>
        <strong>${esc(it.name.slice(0, 18))}</strong>
        <span>${it.bpm ? `${it.bpm.toFixed(0)} BPM` : tr('Открыть', 'Tap to open')}</span>
      </button>
    `
      )
      .join('')}
  `;

  // 7. VISUALS
  const visualsCards = `
    <button type="button" class="sc-car-card ${activeView === 'STUDIO' ? 'is-active' : ''}" data-cmd="studio:VISUALS" style="--card-accent:#38bdf8">
      <span class="sc-car-chip">EDITOR</span>
      <strong>${tr('Визуальная студия', 'Visuals Studio')}</strong>
      <span>${tr('Свечение · Глубина · Спектр', 'Glow · Depth · Speed')}</span>
    </button>
    ${HERO_SPECTRUM_STYLES.map(
      (sp) => `
      <button type="button" class="sc-car-card ${visualConfig.spectrumStyle === sp.id ? 'is-active' : ''}" data-cmd="spectrum:${sp.id}" style="--card-accent:#06b6d4">
        <span class="sc-car-chip">SPEC</span>
        <strong>${sp.label}</strong>
        <span>${sp.subtitle}</span>
      </button>
    `
    ).join('')}
    <button type="button" class="sc-car-card ${visualConfig.webglEnabled ? 'is-active' : ''}" data-cmd="visual:toggle-webgl" style="--card-accent:#22c55e">
      <span class="sc-car-chip">${visualConfig.webglEnabled ? 'GPU ON' : 'ECO'}</span>
      <strong>WebGL Stage</strong>
      <span>${visualConfig.webglEnabled ? tr('Шейдер активен', 'Shader active') : tr('Эко-режим CSS/Canvas', 'Pure CSS/Canvas')}</span>
    </button>
  `;

  // 8. SKINS
  const skinsCards = `
    <button type="button" class="sc-car-card" data-cmd="studio:SKINS" style="--card-accent:#f43f5e">
      <span class="sc-car-chip">COLORS</span>
      <strong>${tr('Редактор цветов и скинов', 'Color & Skin Editor')}</strong>
      <span>${tr('Панели · Кнопки · Обложки', 'Panels · Buttons · Art')}</span>
    </button>
    ${SURFACE_TEXTURES.map(
      (tex) => `
      <button type="button" class="sc-car-card sc-car-card--thumb ${visualConfig.surfaceTexture === tex.id ? 'is-active' : ''}" data-cmd="texture:${tex.id}" style="--card-accent:#e2e8f0">
        <span class="sc-car-swatch" style="background:${tex.previewGradient}"></span>
        <strong>${tex.label}</strong>
        <span>${tex.subtitle}</span>
      </button>
    `
    ).join('')}
    <button type="button" class="sc-car-card" data-cmd="upload:cover-a" style="--card-accent:#ef4444">
      <span class="sc-car-chip">ART A</span>
      <strong>${tr('Обложка Деки A', 'Deck A Cover')}</strong>
      <span>${visualConfig.customCoverADataUrl ? tr('Своя обложка', 'Custom active') : tr('Загрузить фото', 'Upload image')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="upload:cover-b" style="--card-accent:#38bdf8">
      <span class="sc-car-chip">ART B</span>
      <strong>${tr('Обложка Деки B', 'Deck B Cover')}</strong>
      <span>${visualConfig.customCoverBDataUrl ? tr('Своя обложка', 'Custom active') : tr('Загрузить фото', 'Upload image')}</span>
    </button>
  `;

  // 9. THEMES
  const themesCards = `
    <button type="button" class="sc-car-card" data-cmd="studio:THEMES" style="--card-accent:#eab308">
      <span class="sc-car-chip">STUDIO</span>
      <strong>${tr('Галерея тем', 'Themes Gallery')}</strong>
      <span>${tr('Палитры и фоны сцены', 'Cinematic backdrops')}</span>
    </button>
    ${THEME_LIST.map(
      (t) => `
      <button type="button" class="sc-car-card sc-car-card--thumb ${activeTheme === t.id ? 'is-active' : ''}" data-cmd="theme:${t.id}" style="--card-accent:${t.swatchAccentA}">
        <span class="sc-car-swatch" style="background:linear-gradient(125deg, ${t.swatchBg} 0%, ${t.swatchAccentA} 56%, ${t.swatchAccentB} 100%)"></span>
        <strong>${t.name}</strong>
        <span>${t.subtitle}</span>
      </button>
    `
    ).join('')}
    ${CINEMATIC_BACKDROPS.filter((bg) => bg.id !== 'auto')
      .slice(0, 6)
      .map(
        (bg) => `
      <button type="button" class="sc-car-card sc-car-card--photo ${visualConfig.cinematicBackdropId === bg.id ? 'is-active' : ''}" data-cmd="backdrop:${bg.id}" style="--card-accent:${bg.accentHex}">
        <span class="sc-car-photo" style="background-image:url('${bg.url}')"></span>
        <strong>${bg.label}</strong>
        <span>${bg.subtitle}</span>
      </button>
    `
      )
      .join('')}
  `;

  // 10. SETTINGS / НАСТРОЙКИ И ЯЗЫК
  const settingsCards = `
    <button type="button" class="sc-car-card is-active" data-cmd="lang:toggle" style="--card-accent:#c6ff00">
      <span class="sc-car-chip">${isRu ? 'RU 🇷🇺' : 'EN 🇬🇧'}</span>
      <strong>${tr('Язык: Русский → EN', 'Language: English → RU')}</strong>
      <span>${tr('Переключить интерфейс RU / EN', 'Switch interface RU / EN')}</span>
    </button>
    <button type="button" class="sc-car-card ${state.recorder.isRecording ? 'is-active' : ''}" data-cmd="settings:record" style="--card-accent:#ef4444">
      <span class="sc-car-chip">${state.recorder.isRecording ? 'REC' : 'WAV'}</span>
      <strong>${state.recorder.isRecording ? tr('Остановить запись', 'Stop Recording') : tr('Запись Мастер-микса', 'Record Master')}</strong>
      <span>${tr('Стерео WAV 24-бит', '24-bit stereo capture')}</span>
    </button>
    <button type="button" class="sc-car-card ${midiConnected ? 'is-active' : ''}" data-cmd="settings:midi" style="--card-accent:#6366f1">
      <span class="sc-car-chip">${midiConnected ? 'LINKED' : 'MIDI'}</span>
      <strong>${tr('MIDI-контроллер и клавиши', 'MIDI Hardware')}</strong>
      <span>${tr('Привязка фейдеров и джогов', 'Learn knobs & faders')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="settings:export-json" style="--card-accent:#38bdf8">
      <span class="sc-car-chip">JSON</span>
      <strong>${tr('Экспорт DJ-сессии', 'Export Project')}</strong>
      <span>${tr('Скачать полный слепок сета', 'Download full session')}</span>
    </button>
    <button type="button" class="sc-car-card" data-cmd="visual:reset" style="--card-accent:#94a3b8">
      <span class="sc-car-chip">RESET</span>
      <strong>${tr('Сброс оформления', 'Reset Visuals')}</strong>
      <span>${tr('Заводской вид пульта', 'Default studio look')}</span>
    </button>
  `;

  return `
    <div class="sc-command-sidebar-wrap is-open" data-cmd-backdrop="1" role="dialog" aria-modal="true" aria-label="ARTSS DJ Studio Command Menu">
      <aside class="sc-command-sidebar">
        <header class="sc-cmd-header">
          <div class="sc-cmd-brand">
            <h2>ARTSS DJ</h2>
          </div>
          <div class="sc-cmd-head-actions">
            <button type="button" class="sc-cmd-studio-pill" data-cmd="lang:toggle" title="${tr('Сменить язык RU / EN', 'Switch language RU / EN')}">${isRu ? 'RU · Русский' : 'EN · English'}</button>
            <button type="button" class="sc-cmd-studio-pill" data-cmd="studio:THEMES">${tr('Визуал', 'Visuals')}</button>
            <button type="button" class="sc-cmd-close-btn" data-cmd-close="1" aria-label="Close studio menu">✕</button>
          </div>
        </header>

        <div class="sc-cmd-scroll">
          ${renderCarouselSection({
            id: 'automix',
            badgeColor: '#c6ff00',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 17l6-10 4 6 6-8"/></svg>`,
            title: tr('АВТО-DJ ТРЕКЕР · МУЛЬТИПЛЕЕР СЕТ', 'AUTO-DJ TRACKER · MULTI-PLAYER SET'),
            cardsHtml: automixCards,
          })}

          ${renderCarouselSection({
            id: 'decks',
            badgeColor: '#ef4444',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.2"/></svg>`,
            title: tr('ПУЛЬТ И ДЕКИ A / B', 'DECKS A / B'),
            cardsHtml: decksCards,
          })}

          ${renderCarouselSection({
            id: 'mixer',
            badgeColor: '#f59e0b',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/></svg>`,
            title: tr('DJ МИКШЕР И МАСТЕР', 'DJ MIXER & MASTER'),
            cardsHtml: mixerCards,
          })}

          ${renderCarouselSection({
            id: 'stems',
            badgeColor: '#ec4899',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`,
            title: tr('СТЕМЫ (ВОКАЛ · БИТ · БАС)', 'STEMS ISOLATOR'),
            cardsHtml: stemsCards,
          })}

          ${renderCarouselSection({
            id: 'fx',
            badgeColor: '#a855f7',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v18M5 8l14 8M19 8L5 16"/></svg>`,
            title: tr('DJ ЭФФЕКТЫ И ФИЛЬТРЫ', 'FX STUDIO'),
            cardsHtml: fxCards,
          })}

          ${renderCarouselSection({
            id: 'library',
            badgeColor: '#22c55e',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
            title: tr('ФОНОТЕКА И ТРЕКИ', 'TRACK CRATE & LIBRARY'),
            cardsHtml: libraryCards,
          })}

          ${renderCarouselSection({
            id: 'themes',
            badgeColor: '#eab308',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10.5" r="1.5"/><path d="M21 15l-5-5L5 19"/></svg>`,
            title: tr('ТЕМЫ И ФОНЫ', 'THEMES'),
            cardsHtml: themesCards,
          })}

          ${renderCarouselSection({
            id: 'skins',
            badgeColor: '#f43f5e',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3a9 9 0 1 0 9 9c0-.9-.7-1.5-1.5-1.5H17a2 2 0 0 1-2-2V6a3 3 0 0 0-3-3z"/></svg>`,
            title: tr('СКИНЫ И ОБЛОЖКИ ДЕК', 'SKINS & COVERS'),
            cardsHtml: skinsCards,
          })}

          ${renderCarouselSection({
            id: 'visuals',
            badgeColor: '#06b6d4',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 16v-4M7 18V8M11 20V4M15 17V9M19 15v-3"/></svg>`,
            title: tr('СПЕКТР И ГРАФИКА', 'VISUALS'),
            cardsHtml: visualsCards,
          })}

          ${renderCarouselSection({
            id: 'settings',
            badgeColor: '#6366f1',
            iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>`,
            title: tr('ЯЗЫК, ЗАПИСЬ И НАСТРОЙКИ', 'LANGUAGE, REC & SETTINGS'),
            cardsHtml: settingsCards,
          })}
        </div>
      </aside>
    </div>
  `;
}

export function renderVisualStudioViewHTML(
  ctx: StudioCommandContext & { tab: VisualStudioTab }
): string {
  const { activeTheme, visualConfig, tab, lang = 'ru' } = ctx;
  const isRu = lang === 'ru';
  const tr = (ru: string, en: string) => (isRu ? ru : en);
  const themeDef = THEMES[activeTheme];

  const tabs: { id: VisualStudioTab; label: string; sub: string }[] = [
    { id: 'THEMES', label: tr('Темы и фоны', 'Themes'), sub: tr('Палитры и сцены', 'Backdrops & palettes') },
    { id: 'SKINS', label: tr('Скины и цвета', 'Skins & Colors'), sub: tr('Текстуры и обложки дек', 'Textures, covers & UI') },
    { id: 'VISUALS', label: tr('Спектр и сцена', 'Visuals & Engine'), sub: tr('Анализатор и WebGL', 'Spectrum, glow & GPU') },
  ];

  let bodyHtml = '';

  if (tab === 'THEMES') {
    bodyHtml = `
      <div class="sc-vstudio-grid">
        <section class="sc-vstudio-card sc-vstudio-card--full">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Цветовые темы пульта', 'Themes')}</h3>
          </div>
          <div class="sc-vstudio-theme-row">
            ${THEME_LIST.map(
              (t) => `
              <button type="button" class="sc-vs-theme-tile ${activeTheme === t.id ? 'is-active' : ''}" data-vs-theme="${t.id}">
                <span class="sc-vs-theme-bar" style="background:linear-gradient(120deg, ${t.swatchBg} 0%, ${t.swatchAccentA} 58%, ${t.swatchAccentB} 100%)"></span>
                <div class="sc-vs-theme-meta">
                  <strong>${t.name}</strong>
                  <span>${t.subtitle}</span>
                </div>
              </button>
            `
            ).join('')}
          </div>
        </section>

        <section class="sc-vstudio-card sc-vstudio-card--full">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Фоны DJ-студии', 'Backdrops')}</h3>
            <button type="button" class="sc-vs-action-btn" data-vs-upload="backdrop">${tr('Загрузить свой фон', 'Upload')}</button>
          </div>
          <div class="sc-vstudio-backdrop-grid">
            ${CINEMATIC_BACKDROPS.map((bg) => {
              const isActive = visualConfig.cinematicBackdropId === bg.id;
              const isAuto = bg.id === 'auto';
              return `
                <button type="button" class="sc-vs-backdrop-tile ${isActive ? 'is-active' : ''}" data-vs-backdrop="${bg.id}" style="--vs-tile-accent:${bg.accentHex}">
                  <span class="sc-vs-backdrop-thumb ${isAuto ? 'is-auto' : ''}" ${isAuto ? '' : `style="background-image:url('${bg.url}')"`}>
                    ${isAuto ? `<span>${tr('АВТО · ПО ЭКРАНАМ', 'AUTO · BY STAGE')}</span>` : ''}
                  </span>
                  <div class="sc-vs-backdrop-meta">
                    <strong>${bg.label}</strong>
                    <span>${bg.subtitle}</span>
                  </div>
                </button>
              `;
            }).join('')}
            <div class="sc-vs-backdrop-tile sc-vs-backdrop-tile--custom ${visualConfig.cinematicBackdropId === 'custom' && visualConfig.customBackdropDataUrl ? 'is-active' : ''}">
              <button type="button" class="sc-vs-backdrop-custom-btn" data-vs-upload="backdrop">
                <span class="sc-vs-backdrop-thumb ${visualConfig.customBackdropDataUrl ? '' : 'is-empty'}" ${visualConfig.customBackdropDataUrl ? `style="background-image:url('${visualConfig.customBackdropDataUrl}')"` : ''}>
                  ${visualConfig.customBackdropDataUrl ? '' : `<span>${tr('+ Своё фото', '+ Custom Image')}</span>`}
                </span>
                <div class="sc-vs-backdrop-meta">
                  <strong>${tr('Свой фон', 'Custom Backdrop')}</strong>
                  <span>${visualConfig.customBackdropDataUrl ? tr('Нажмите для замены', 'Tap to replace') : 'JPG / PNG / WebP'}</span>
                </div>
              </button>
              ${
                visualConfig.customBackdropDataUrl
                  ? `<button type="button" class="sc-vs-clear-chip" data-vs-clear-img="backdrop" title="Remove custom backdrop">✕</button>`
                  : ''
              }
            </div>
          </div>
        </section>
      </div>
    `;
  } else if (tab === 'SKINS') {
    bodyHtml = `
      <div class="sc-vstudio-grid">
        <section class="sc-vstudio-card sc-vstudio-card--full">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Текстура корпуса пульта', 'Surface Textures')}</h3>
          </div>
          <div class="sc-vstudio-texture-row">
            ${SURFACE_TEXTURES.map(
              (tex) => `
              <button type="button" class="sc-vs-texture-tile ${visualConfig.surfaceTexture === tex.id ? 'is-active' : ''}" data-vs-texture="${tex.id}">
                <span class="sc-vs-texture-swatch" style="background:${tex.previewGradient}"></span>
                <strong>${tex.label}</strong>
                <span>${tex.subtitle}</span>
              </button>
            `
            ).join('')}
          </div>
        </section>

        <section class="sc-vstudio-card">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Акцентные цвета', 'Colors')}</h3>
            <button type="button" class="sc-vs-ghost-btn" data-vs-reset-colors="1">${tr('Сбросить', 'Reset')}</button>
          </div>
          <div class="sc-vs-color-list">
            ${COLOR_EDITOR_FIELDS.map((field) => {
              const val = visualConfig.colors[field.key];
              const fallbackHex =
                field.key === 'deckAccentA'
                  ? themeDef.swatchAccentA
                  : field.key === 'deckAccentB'
                    ? themeDef.swatchAccentB
                    : field.key === 'buttonAccent'
                      ? '#22c55e'
                      : field.key === 'sidebarBg'
                        ? '#090a0d'
                        : '#12151b';
              const displayHex = val ?? fallbackHex;
              return `
                <div class="sc-vs-color-row">
                  <div class="sc-vs-color-info">
                    <strong>${isRu ? field.labelRu : field.labelEn}</strong>
                    <span>${val ? val.toUpperCase() : tr('По умолчанию', 'Theme default')}</span>
                  </div>
                  <div class="sc-vs-color-controls">
                    <div class="sc-vs-swatches">
                      ${field.swatches
                        .map(
                          (sw) => `
                        <button type="button" class="sc-vs-swatch-dot ${val?.toLowerCase() === sw.toLowerCase() ? 'is-active' : ''}" data-vs-color-key="${field.key}" data-vs-color-val="${sw}" style="background:${sw}" title="${sw}"></button>
                      `
                        )
                        .join('')}
                    </div>
                    <label class="sc-vs-picker-wrap" title="Pick custom color">
                      <input type="color" class="sc-vs-color-input" data-vs-color-picker="${field.key}" value="${displayHex}" />
                    </label>
                    ${
                      val
                        ? `<button type="button" class="sc-vs-clear-mini" data-vs-color-clear="${field.key}" title="Restore theme default">↺</button>`
                        : ''
                    }
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </section>

        <section class="sc-vstudio-card">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Обложки пластинок A / B', 'Deck Artwork')}</h3>
          </div>
          <div class="sc-vs-upload-stack">
            <div class="sc-vs-upload-row">
              <div class="sc-vs-upload-thumb sc-vs-upload-thumb--disc" ${visualConfig.customCoverADataUrl ? `style="background-image:url('${visualConfig.customCoverADataUrl}')"` : ''}>
                ${visualConfig.customCoverADataUrl ? '' : '<span>A</span>'}
              </div>
              <div class="sc-vs-upload-info">
                <strong>${tr('Обложка джога Деки A', 'Deck A Platter Art')}</strong>
                <span>${visualConfig.customCoverADataUrl ? tr('Отображается в центре джога A', 'Displayed inside Deck A center hub') : tr('Стандартный OLED-дисплей', 'Default anodized studio OLED')}</span>
              </div>
              <div class="sc-vs-upload-btns">
                <button type="button" class="sc-vs-action-btn" data-vs-upload="cover-a">${tr('Загрузить', 'Upload')}</button>
                ${visualConfig.customCoverADataUrl ? `<button type="button" class="sc-vs-ghost-btn" data-vs-clear-img="cover-a">${tr('Удалить', 'Clear')}</button>` : ''}
              </div>
            </div>

            <div class="sc-vs-upload-row">
              <div class="sc-vs-upload-thumb sc-vs-upload-thumb--disc" ${visualConfig.customCoverBDataUrl ? `style="background-image:url('${visualConfig.customCoverBDataUrl}')"` : ''}>
                ${visualConfig.customCoverBDataUrl ? '' : '<span>B</span>'}
              </div>
              <div class="sc-vs-upload-info">
                <strong>${tr('Обложка джога Деки B', 'Deck B Platter Art')}</strong>
                <span>${visualConfig.customCoverBDataUrl ? tr('Отображается в центре джога B', 'Displayed inside Deck B center hub') : tr('Стандартный OLED-дисплей', 'Default anodized studio OLED')}</span>
              </div>
              <div class="sc-vs-upload-btns">
                <button type="button" class="sc-vs-action-btn" data-vs-upload="cover-b">${tr('Загрузить', 'Upload')}</button>
                ${visualConfig.customCoverBDataUrl ? `<button type="button" class="sc-vs-ghost-btn" data-vs-clear-img="cover-b">${tr('Удалить', 'Clear')}</button>` : ''}
              </div>
            </div>

            <div class="sc-vs-upload-row">
              <div class="sc-vs-upload-thumb" ${visualConfig.customBackdropDataUrl ? `style="background-image:url('${visualConfig.customBackdropDataUrl}')"` : ''}>
                ${visualConfig.customBackdropDataUrl ? '' : '<span>BG</span>'}
              </div>
              <div class="sc-vs-upload-info">
                <strong>${tr('Фон сцены', 'Custom Stage Backdrop')}</strong>
                <span>${visualConfig.customBackdropDataUrl ? tr('Активен во всех окнах', 'Active across studio workspace') : tr('Используется тема по умолчанию', 'Uses architectural preset')}</span>
              </div>
              <div class="sc-vs-upload-btns">
                <button type="button" class="sc-vs-action-btn" data-vs-upload="backdrop">${tr('Загрузить', 'Upload')}</button>
                ${visualConfig.customBackdropDataUrl ? `<button type="button" class="sc-vs-ghost-btn" data-vs-clear-img="backdrop">${tr('Удалить', 'Clear')}</button>` : ''}
              </div>
            </div>
          </div>
        </section>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="sc-vstudio-grid">
        <section class="sc-vstudio-card sc-vstudio-card--full">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Аудио-спектр', 'Audio Spectrum')}</h3>
            <button type="button" class="sc-vs-action-btn" data-cycle-hero-spectrum="1">${tr('Сменить режим', 'Cycle')}</button>
          </div>
          <div class="sc-vstudio-spec-preview" data-cycle-hero-spectrum="1">
            <canvas class="sc-hero-spectrum-canvas" data-canvas="hero-spectrum"></canvas>
          </div>
          <div class="sc-vstudio-spec-modes">
            ${HERO_SPECTRUM_STYLES.map(
              (sp) => `
              <button type="button" class="sc-vs-mode-chip ${visualConfig.spectrumStyle === sp.id ? 'is-active' : ''}" data-vs-spectrum="${sp.id}">
                <strong>${sp.label}</strong>
                <span>${sp.subtitle}</span>
              </button>
            `
            ).join('')}
          </div>
        </section>

        <section class="sc-vstudio-card">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Атмосфера и динамика', 'Atmosphere')}</h3>
          </div>
          <div class="sc-vs-slider-stack">
            <label class="sc-vs-slider-row">
              <div class="sc-vs-slider-head">
                <span>${tr('Свечение (Glow)', 'Glow')}</span>
                <strong data-vs-readout="glow">${Math.round(visualConfig.glowIntensity * 100)}%</strong>
              </div>
              <input type="range" min="0" max="150" step="5" value="${Math.round(visualConfig.glowIntensity * 100)}" data-vs-slider="glow" />
            </label>

            <label class="sc-vs-slider-row">
              <div class="sc-vs-slider-head">
                <span>${tr('Плотность панелей', 'Opacity')}</span>
                <strong data-vs-readout="opacity">${Math.round(visualConfig.panelOpacity * 100)}%</strong>
              </div>
              <input type="range" min="55" max="100" step="1" value="${Math.round(visualConfig.panelOpacity * 100)}" data-vs-slider="opacity" />
            </label>

            <label class="sc-vs-slider-row">
              <div class="sc-vs-slider-head">
                <span>${tr('Глубина сцены', 'Depth')}</span>
                <strong data-vs-readout="depth">${Math.round(visualConfig.stageDepth * 100)}%</strong>
              </div>
              <input type="range" min="0" max="140" step="5" value="${Math.round(visualConfig.stageDepth * 100)}" data-vs-slider="depth" />
            </label>

            <label class="sc-vs-slider-row">
              <div class="sc-vs-slider-head">
                <span>${tr('Скорость анимации', 'Motion')}</span>
                <strong data-vs-readout="speed">${Math.round(visualConfig.animationSpeed * 100)}%</strong>
              </div>
              <input type="range" min="0" max="200" step="10" value="${Math.round(visualConfig.animationSpeed * 100)}" data-vs-slider="speed" />
            </label>
          </div>
        </section>

        <section class="sc-vstudio-card">
          <div class="sc-vstudio-card-head">
            <h3>${tr('Графический движок', 'Stage Renderer')}</h3>
          </div>
          <div class="sc-vs-engine-box">
            <div class="sc-vs-engine-row">
              <div>
                <strong>WebGL Stage</strong>
                <span>${visualConfig.webglEnabled ? tr('Активный 3D-шейдер сцены', 'Active shader backdrop') : tr('Эко-режим · чистый CSS/Canvas', 'Eco mode · CSS surfaces')}</span>
              </div>
              <button type="button" class="sc-vs-toggle-btn ${visualConfig.webglEnabled ? 'is-on' : ''}" data-vs-toggle-webgl="1">
                ${visualConfig.webglEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        </section>
      </div>
    `;
  }

  return `
    <div class="sc-vstudio-layout">
      <header class="sc-vstudio-header">
        <div class="sc-vstudio-title">
          <button type="button" class="sc-vs-back-btn" data-vs-back="1" title="${tr('Вернуться к миксеру', 'Return to Decks')}">${tr('← Миксер', '← Decks')}</button>
          <h2>${tr('Оформление', 'Visuals')}</h2>
        </div>
        <div class="sc-vstudio-tabs" role="tablist">
          ${tabs
            .map(
              (t) => `
            <button type="button" class="sc-vs-tab-btn ${tab === t.id ? 'is-active' : ''}" data-vs-tab="${t.id}" role="tab" aria-selected="${tab === t.id ? 'true' : 'false'}">
              ${t.label}
            </button>
          `
            )
            .join('')}
        </div>
        <button type="button" class="sc-vs-ghost-btn" data-vs-reset-all="1">${tr('Сброс', 'Reset')}</button>
      </header>

      <div class="sc-vstudio-body">
        ${bodyHtml}
      </div>
    </div>
  `;
}

export function getNextSpectrumStyle(current: HeroSpectrumStyle): HeroSpectrumStyle {
  const order: HeroSpectrumStyle[] = ['mirror', 'bars', 'wave', 'radial'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

export function getTextureLabel(id: SurfaceTextureId): string {
  return SURFACE_TEXTURES.find((t) => t.id === id)?.label ?? id;
}

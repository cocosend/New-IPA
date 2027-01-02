/**
 * ARTSS DJ CREATOR — Instant Zero-Dependency RU / EN Localization (Step 19.5)
 *
 * Pure TypeScript dictionary (0 external i18n libs, 0 DOM dependencies).
 * Concise, club-natural Russian and English hardware phrasing sized for single-line
 * iPhone (375–390 px) and desktop controls with zero awkward machine translations.
 */

export type AppLocale = 'en' | 'ru';

export interface TranslationDict {
  readonly langLabel: string;
  readonly rec: string;
  readonly crate: string;
  readonly setup: string;
  readonly install: string;
  readonly installIos: string;
  readonly update: string;
  readonly close: string;
  readonly offlineBadge: string;
  readonly waveEmptyPlaceholder: string;
  readonly tempo: string;
  readonly dropOrLoad: string;
  readonly loadTrackA: string;
  readonly loadTrackB: string;
  readonly loadShort: string;
  readonly tabDecks: string;
  readonly tabMix: string;
  readonly tabStems: string;
  readonly tabFx: string;
  readonly tabAuto: string;
  readonly deckALabel: string;
  readonly deckBLabel: string;
  readonly loops: string;
  readonly hotCues: string;
  readonly macros: string;
  readonly reset: string;
  readonly touchFx: string;
  readonly touchDrag: string;
  readonly touchDragHint: string;
  readonly bassSwap: string;
  readonly bassSwapMultiline: string;
  readonly phase: string;
  readonly phaseLock: string;
  readonly phaseIdle: string;
  readonly phaseLockedShort: string;
  readonly camelot: string;
  readonly ready: string;
  readonly wait: string;
  readonly softTakeover: string;
  readonly softTakeoverFull: string;
  readonly softTakeoverTitle: string;
  readonly startMixAuto: string;
  readonly stopMixAuto: string;
  readonly mixNextNow: string;
  readonly blending: string;
  readonly blendingShort: string;
  readonly takeover: string;
  readonly stopSet: string;
  readonly autoMixReady: string;
  readonly autoSetBadge: string;
  readonly autoSetLive: string;
  readonly autoSetPlaceholder: string;
  readonly autoSetCachedPrompt: string;
  readonly autoSetPlaying: string;
  readonly autoSetList: string;
  readonly autoSetSmart: string;
  readonly autoSetOrder: string;
  readonly autoSetNext: string;
  readonly autoSetAddWav: string;
  readonly autoSetNextPrefix: string;
  readonly fsmIdle: string;
  readonly fsmCueing: string;
  readonly fsmMixIn: string;
  readonly fsmBassSwap: string;
  readonly fsmTransition: string;
  readonly fsmExiting: string;
  readonly hudBarPrefix: string;
  readonly hudSwapNow: string;
  readonly hudSwapIn: string;
  readonly hudToSwap: string;
  readonly hudToDrop: string;
  readonly hudDropBar1: string;
  readonly hudSubBass: string;
  readonly hudLockedOn: string;
  readonly hudToMixIn: string;
  readonly hudMixInIn: string;
  readonly hudPhraseUnit: string;
  readonly modeAutoLabel: string;
  readonly modeClubLabel: string;
  readonly modeFlowLabel: string;
  readonly modeExitLabel: string;
  readonly modeAutoSub: string;
  readonly modeClubSub: string;
  readonly modeFlowSub: string;
  readonly modeExitSub: string;
  readonly modeAutoFull: string;
  readonly modeClubFull: string;
  readonly modeFlowFull: string;
  readonly modeExitFull: string;
  readonly modeAutoTag: string;
  readonly modeClubTag: string;
  readonly modeFlowTag: string;
  readonly modeExitTag: string;
  readonly modeAutoDesc: string;
  readonly modeClubDesc: string;
  readonly modeFlowDesc: string;
  readonly modeExitDesc: string;
  readonly drawerCrate: string;
  readonly drawerSetup: string;
  readonly drawerQueue: string;
  readonly drawerAutoMix: string;
  readonly drawerTabFinish: string;
  readonly drawerTabSkins: string;
  readonly drawerTabAutoMix: string;
  readonly drawerTabMidi: string;
  readonly drawerTabDiag: string;
  readonly drawerTabRec: string;
  readonly crateAddMany: string;
  readonly cratePlayAll: string;
  readonly crateImportA: string;
  readonly crateImportB: string;
  readonly crateSavedTitle: string;
  readonly crateSearchPlaceholder: string;
  readonly crateEmpty: string;
  readonly crateNoMatch: string;
  readonly queueAddTracks: string;
  readonly queueFolder: string;
  readonly queueOrderPrefix: string;
  readonly queueOrderSmart: string;
  readonly queueOrderUpload: string;
  readonly queueOpenBtn: string;
  readonly queueSectionTitle: string;
  readonly queueEmpty: string;
  readonly queueStatusOnAir: string;
  readonly queueStatusNext: string;
  readonly queueStatusPlayed: string;
  readonly queueStatusQueued: string;
  readonly queueAnalyzing: string;
  readonly queueNextBtn: string;
  readonly setupSkinsChasisTitle: string;
  readonly setupMasterSoundTitle: string;
  readonly setupCrossfaderTitle: string;
  readonly setupKeyLockTitle: string;
  readonly setupAutoMixModeTitle: string;
  readonly setupQueueOrderTitle: string;
  readonly soundFlat: string;
  readonly soundFlatSub: string;
  readonly soundWarm: string;
  readonly soundWarmSub: string;
  readonly soundPunch: string;
  readonly soundPunchSub: string;
  readonly xfadeBlend: string;
  readonly xfadeBlendSub: string;
  readonly xfadeLinear: string;
  readonly xfadeLinearSub: string;
  readonly xfadeCut: string;
  readonly xfadeCutSub: string;
  readonly xfadePower: string;
  readonly xfadePowerSub: string;
  readonly dropBtn: string;
  readonly customizerTitle: string;
  readonly customizerOpenBtn: string;
  readonly customizerOpenSub: string;
  readonly customizerDone: string;
  readonly customizerThemes: string;
  readonly customizerDiscs: string;
  readonly rotationLockTitle: string;
  readonly rotationAuto: string;
  readonly rotationAutoSub: string;
  readonly rotationPortrait: string;
  readonly rotationPortraitSub: string;
  readonly copyBuildInfo: string;
  readonly buildCopied: string;
  readonly autoLoadTwoTracks: string;
  readonly keyLockAuto: string;
  readonly keyLockAutoSub: string;
  readonly keyLockOff: string;
  readonly keyLockOffSub: string;
  readonly midiConnect: string;
  readonly midiReconnect: string;
  readonly midiResetMap: string;
  readonly midiLearnTitle: string;
  readonly midiUnmapped: string;
  readonly midiLearnBtn: string;
  readonly midiMoveBtn: string;
  readonly skinSectionTitle: string;
  readonly skinTargetLabel: string;
  readonly skinBoth: string;
  readonly skinPresetCreator: string;
  readonly skinPresetGunmetal: string;
  readonly skinPresetVinyl: string;
  readonly skinPresetCarbon: string;
  readonly skinTrackArtwork: string;
  readonly skinCustomPhoto: string;
  readonly skinMinimalRing: string;
  readonly skinReset: string;
  readonly skinFeelTitle: string;
  readonly skinFeelLight: string;
  readonly skinFeelClub: string;
  readonly skinFeelHeavy: string;
  readonly hapticsTitle: string;
  readonly hapticsOn: string;
  readonly hapticsOff: string;
  readonly recTitle: string;
  readonly recStart: string;
  readonly recStop: string;
  readonly recSaveWav: string;
  readonly recDiscard: string;
  readonly recBit16: string;
  readonly recBit24: string;
  readonly recBit16Sub: string;
  readonly recBit24Sub: string;
  readonly recIdle: string;
  readonly recActive: string;
  readonly recReady: string;
  readonly recRecovered: string;
  readonly pwaTitle: string;
  readonly pwaInstalled: string;
  readonly pwaInstallable: string;
  readonly pwaIosHint: string;
  readonly pwaOfflineReady: string;
  readonly pwaStandaloneReady: string;
  readonly pwaOnline: string;
  readonly pwaOffline: string;
  readonly pwaInstallApp: string;
  readonly pwaInstallIos: string;
  readonly pwaApplyUpdate: string;
  readonly diagTitle: string;
  readonly diagGpuOff: string;
  readonly hookVox: string;
  readonly hookHook: string;
  readonly hookDrop: string;
  readonly hookBreak: string;
  readonly hookLoop4Tag: string;
  readonly smartHooksAria: string;
  readonly hookJumpTip: string;
  readonly hookLoopArmedToast: string;
  readonly hookLoopReleasedToast: string;
  readonly iosInstallTitle: string;
  readonly iosInstallBody: string;
  readonly iosInstallOk: string;
  readonly tooltipRec: string;
  readonly tooltipCrate: string;
  readonly tooltipSetup: string;
  readonly tooltipInstall: string;
  readonly tooltipUpdate: string;
  readonly tooltipWaveSeek: string;
  readonly toastLocaleSwitched: string;
  readonly toastSkinUpdated: string;
  readonly toastSkinReset: string;
  readonly toastHapticsOn: string;
  readonly toastHapticsOff: string;
  readonly crateTabLocal: string;
  readonly crateTabStreaming: string;
  readonly streamSearchPlaceholder: string;
  readonly streamAll: string;
  readonly streamAccountsBtn: string;
  readonly streamAccountsTitle: string;
  readonly streamAccountsSaved: string;
  readonly streamSearching: string;
  readonly streamEmptyHint: string;
  readonly streamNoResults: string;
  readonly streamRecentTitle: string;
  readonly streamLoadingDeck: string;
  readonly streamLoadedDeck: string;
  readonly streamAddedQueue: string;
  readonly streamErrorFetch: string;
  readonly streamPreviewTag: string;
  readonly streamFullTag: string;
  readonly streamSaveKeys: string;
  readonly streamSubSearch: string;
  readonly streamSubLiked: string;
  readonly streamSubPlaylists: string;
  readonly streamYtLoginBtn: string;
  readonly streamYtConnected: string;
  readonly streamYtSyncLiked: string;
  readonly streamYtLogoutBtn: string;
  readonly streamPlaylistPlaceholder: string;
  readonly streamPlaylistImportBtn: string;
  readonly streamPlaylistLoadAll: string;
  readonly streamLikedEmpty: string;
  readonly streamPlaylistsEmpty: string;
  readonly streamLikedAdded: string;
  readonly streamLikedRemoved: string;
  readonly streamYtNeedClientId: string;
  readonly defaultTrackTitleA: string;
  readonly defaultTrackTitleB: string;
  readonly defaultTrackArtist: string;
  readonly keyMatchWaiting: string;
  readonly camelotLoadTwo: string;
  readonly v3Ready: string;
  readonly custFilterAll: string;
  readonly custFilterVinyl: string;
  readonly custFilterMd: string;
}

export type TranslationKey = keyof TranslationDict;

export const TRANSLATIONS: Record<AppLocale, TranslationDict> = {
  en: {
    langLabel: 'Language',
    rec: 'REC',
    crate: 'CRATE',
    setup: 'SETUP',
    install: 'INSTALL',
    installIos: 'iOS APP',
    update: 'UPDATE',
    close: 'CLOSE',
    offlineBadge: 'OFFLINE · LOCAL ENGINE',
    waveEmptyPlaceholder: 'RGB WAVEFORM · LOAD TRACK',
    tempo: 'TEMPO',
    dropOrLoad: 'DROP / LOAD',
    loadTrackA: '+ Load Track A',
    loadTrackB: '+ Load Track B',
    loadShort: '+ LOAD',
    tabDecks: 'DECKS',
    tabMix: 'MIX',
    tabStems: 'STEMS',
    tabFx: 'FX',
    tabAuto: 'MIXAUTO',
    deckALabel: 'DECK A',
    deckBLabel: 'DECK B',
    loops: 'LOOPS',
    hotCues: 'HOT CUES',
    macros: 'MACROS',
    reset: 'RESET',
    touchFx: 'TOUCH FX',
    touchDrag: 'TOUCH + DRAG',
    touchDragHint: 'TOUCH + DRAG · 2×TAP OFF',
    bassSwap: 'BASS SWAP',
    bassSwapMultiline: 'BASS<br/>SWAP',
    phase: 'PHASE',
    phaseLock: 'PHASE LOCK',
    phaseIdle: 'IDLE',
    phaseLockedShort: 'LOCK',
    camelot: 'CAMELOT',
    ready: 'READY',
    wait: 'WAIT',
    softTakeover: 'SOFT',
    softTakeoverFull: 'SOFT TAKEOVER',
    softTakeoverTitle: 'Manual control active — AutoMix respects your hand',
    startMixAuto: 'START MIXAUTO',
    stopMixAuto: 'STOP BLEND',
    mixNextNow: 'MIX NEXT NOW',
    blending: 'BLENDING',
    blendingShort: 'BLEND',
    takeover: 'TAKEOVER',
    stopSet: 'STOP SET',
    autoMixReady: 'AUTOMIX READY',
    autoSetBadge: 'AUTO-SET',
    autoSetLive: 'LIVE',
    autoSetPlaceholder: 'Drop 2+ WAV files or tap + WAV for AutoMix',
    autoSetCachedPrompt: 'cached · drop WAV or tap + WAV',
    autoSetPlaying: 'Playing live set',
    autoSetList: 'QUEUE',
    autoSetSmart: 'SMART',
    autoSetOrder: 'ORDER',
    autoSetNext: 'NEXT',
    autoSetAddWav: '+ WAV',
    autoSetNextPrefix: 'NEXT:',
    fsmIdle: 'READY',
    fsmCueing: 'CUEING',
    fsmMixIn: 'MIX IN',
    fsmBassSwap: 'BASS SWAP',
    fsmTransition: 'BLEND',
    fsmExiting: 'EXIT',
    hudBarPrefix: 'BAR',
    hudSwapNow: 'SWAPPING',
    hudSwapIn: 'IN',
    hudToSwap: 'TO BASS SWAP',
    hudToDrop: 'TO DROP',
    hudDropBar1: 'BAR-1 DROP',
    hudSubBass: 'SUB BASS',
    hudLockedOn: 'LOCKED ON',
    hudToMixIn: 'TO MIX-IN',
    hudMixInIn: 'MIX-IN IN',
    hudPhraseUnit: 'B',
    modeAutoLabel: 'AUTO',
    modeClubLabel: 'CLUB',
    modeFlowLabel: 'FLOW',
    modeExitLabel: 'EXIT',
    modeAutoSub: 'SMART',
    modeClubSub: '16B SWAP',
    modeFlowSub: '32B GLIDE',
    modeExitSub: '8B DROP',
    modeAutoFull: 'AUTO PLANNER',
    modeClubFull: 'CLUB SWAP',
    modeFlowFull: 'HARMONIC FLOW',
    modeExitFull: 'TENSION EXIT',
    modeAutoTag: 'ADAPTIVE · 8–32B',
    modeClubTag: '16B · BAR-9 SWAP',
    modeFlowTag: '32B · S-CURVE',
    modeExitTag: '8B · HPF + DUB',
    modeAutoDesc: 'Picks Club Swap, Harmonic Flow, or Tension Exit from BPM, key & phrase runway',
    modeClubDesc: '16-bar phrase-locked blend with clean Bar-1 Bass Swap',
    modeFlowDesc: '32-bar harmonic glide with sculpted Mid transition',
    modeExitDesc: '8-bar tension exit with resonant HPF sweep & dub echo',
    drawerCrate: 'CRATE',
    drawerSetup: 'PRO SETUP',
    drawerQueue: 'QUEUE',
    drawerAutoMix: 'AUTOMIX',
    drawerTabFinish: 'FINISH',
    drawerTabSkins: 'SKINS · SOUND',
    drawerTabAutoMix: 'AUTOMIX',
    drawerTabMidi: 'MIDI',
    drawerTabDiag: 'DIAGNOSTICS',
    drawerTabRec: 'REC',
    crateAddMany: '+ ADD TRACKS · START LIVE SET',
    cratePlayAll: 'PLAY ALL AS LIVE SET',
    crateImportA: 'IMPORT DECK A',
    crateImportB: 'IMPORT DECK B',
    crateSavedTitle: 'SAVED TRACKS',
    crateSearchPlaceholder: 'Filter title, BPM, or key...',
    crateEmpty: 'Drop WAV, MP3, FLAC, or M4A anywhere, or tap Import above.',
    crateNoMatch: 'No tracks match',
    queueAddTracks: '+ ADD TRACKS',
    queueFolder: 'FOLDER',
    queueOrderPrefix: 'ORDER:',
    queueOrderSmart: 'SMART ORDER',
    queueOrderUpload: 'UPLOAD ORDER',
    queueOpenBtn: 'OPEN QUEUE',
    queueSectionTitle: 'SET QUEUE',
    queueEmpty: 'Load 2–10+ tracks to start an autonomous Live Set.',
    queueStatusOnAir: 'ON AIR',
    queueStatusNext: 'NEXT',
    queueStatusPlayed: 'PLAYED',
    queueStatusQueued: 'READY',
    queueAnalyzing: 'ANALYZING...',
    queueNextBtn: 'NEXT',
    setupSkinsChasisTitle: 'CONSOLE FINISH',
    setupMasterSoundTitle: 'MASTER SOUND · -14 LUFS',
    setupCrossfaderTitle: 'CROSSFADER',
    setupKeyLockTitle: 'KEY LOCK',
    setupAutoMixModeTitle: 'AUTOMIX MODE',
    setupQueueOrderTitle: 'QUEUE ORDER',
    soundFlat: 'FLAT',
    soundFlatSub: 'Linear',
    soundWarm: 'WARM',
    soundWarmSub: 'Analog',
    soundPunch: 'PUNCH',
    soundPunchSub: 'Club',
    xfadeBlend: 'BLEND',
    xfadeBlendSub: 'Constant',
    xfadeLinear: 'LINEAR',
    xfadeLinearSub: 'Smooth',
    xfadeCut: 'CUT',
    xfadeCutSub: 'Scratch',
    xfadePower: 'POWER',
    xfadePowerSub: 'Club Cut',
    dropBtn: 'DROP',
    customizerTitle: 'CUSTOMIZER',
    customizerOpenBtn: 'LIVE CUSTOMIZER',
    customizerOpenSub: 'Dual-rail themes & 28 vinyl discs',
    customizerDone: 'DONE',
    customizerThemes: 'THEMES',
    customizerDiscs: 'DISCS',
    rotationLockTitle: 'ORIENTATION',
    rotationAuto: 'AUTO',
    rotationAutoSub: 'Landscape OK',
    rotationPortrait: 'PORTRAIT',
    rotationPortraitSub: 'Lock Vertical',
    copyBuildInfo: 'COPY BUILD INFO',
    buildCopied: 'Build passport copied',
    autoLoadTwoTracks: 'AUTO · Load 2 tracks for phrase planning',
    keyLockAuto: 'AUTO',
    keyLockAutoSub: 'WSOLA Lock',
    keyLockOff: 'OFF',
    keyLockOffSub: '0 ms Bypass',
    midiConnect: 'CONNECT USB MIDI',
    midiReconnect: 'RECONNECT USB',
    midiResetMap: 'RESET MAP',
    midiLearnTitle: 'MIDI LEARN',
    midiUnmapped: 'Unmapped',
    midiLearnBtn: 'LEARN',
    midiMoveBtn: 'MOVE...',
    skinSectionTitle: 'JOG SKIN',
    skinTargetLabel: 'DECK',
    skinBoth: 'BOTH',
    skinPresetCreator: 'CREATOR',
    skinPresetGunmetal: 'GUNMETAL',
    skinPresetVinyl: 'VINYL',
    skinPresetCarbon: 'CARBON',
    skinTrackArtwork: 'ARTWORK',
    skinCustomPhoto: '+ PHOTO',
    skinMinimalRing: 'MINIMAL',
    skinReset: 'RESET',
    skinFeelTitle: 'JOG FEEL',
    skinFeelLight: 'LIGHT',
    skinFeelClub: 'CLUB',
    skinFeelHeavy: 'HEAVY',
    hapticsTitle: 'HAPTICS',
    hapticsOn: 'ON',
    hapticsOff: 'OFF',
    recTitle: 'SET RECORDER',
    recStart: 'REC',
    recStop: 'STOP',
    recSaveWav: 'SAVE WAV',
    recDiscard: 'DISCARD',
    recBit16: '16-BIT',
    recBit24: '24-BIT',
    recBit16Sub: 'CD WAV',
    recBit24Sub: 'Studio WAV',
    recIdle: 'STANDBY · 16-BIT WAV',
    recActive: 'RECORDING',
    recReady: 'WAV READY',
    recRecovered: 'RECOVERED',
    pwaTitle: 'APP · OFFLINE',
    pwaInstalled: 'STANDALONE · INSTALLED',
    pwaInstallable: 'READY TO INSTALL',
    pwaIosHint: 'SAFARI · ADD TO HOME SCREEN',
    pwaOfflineReady: 'OFFLINE CACHE READY',
    pwaStandaloneReady: 'STANDALONE READY',
    pwaOnline: 'ONLINE',
    pwaOffline: 'OFFLINE',
    pwaInstallApp: 'INSTALL APP',
    pwaInstallIos: 'INSTALL ON iOS',
    pwaApplyUpdate: 'UPDATE APP',
    diagTitle: 'DIAGNOSTICS',
    diagGpuOff: 'AMBIENT OFF (0.00 MB)',
    hookVox: 'VOX',
    hookHook: 'HOOK',
    hookDrop: 'DROP',
    hookBreak: 'BREAK',
    hookLoop4Tag: '4B',
    smartHooksAria: 'Smart vocal and phrase hooks',
    hookJumpTip: 'Tap: quantized jump + 4B loop (tap again to release)',
    hookLoopArmedToast: '4B LOOP',
    hookLoopReleasedToast: 'LOOP OFF',
    iosInstallTitle: 'INSTALL ON IPHONE / IPAD',
    iosInstallBody:
      '1. Tap <strong>Share</strong> in Safari bottom bar.<br />2. Scroll down and select <strong>Add to Home Screen</strong>.',
    iosInstallOk: 'GOT IT',
    tooltipRec: 'Record Lossless WAV',
    tooltipCrate: 'Import & Library',
    tooltipSetup: 'Settings, Jog Skins & Diagnostics',
    tooltipInstall: 'Install App',
    tooltipUpdate: 'Apply Update',
    tooltipWaveSeek: 'Click or drag to seek',
    toastLocaleSwitched: 'Language: EN',
    toastSkinUpdated: 'Jog skin',
    toastSkinReset: 'Skin reset',
    toastHapticsOn: 'Haptics: ON',
    toastHapticsOff: 'Haptics: OFF',
    crateTabLocal: 'LOCAL',
    crateTabStreaming: 'STREAMING',
    streamSearchPlaceholder: 'Search track or paste Spotify / Apple / SC / YT link…',
    streamAll: 'ALL',
    streamAccountsBtn: 'ACCOUNTS',
    streamAccountsTitle: 'STREAMING CONNECTIONS (OPTIONAL)',
    streamAccountsSaved: 'Streaming credentials saved',
    streamSearching: 'Searching catalog…',
    streamEmptyHint: 'Pick a genre, search any track, or paste a Spotify / Apple Music / SoundCloud / YouTube Music URL.',
    streamNoResults: 'No playable stream found — try another query or paste a direct link.',
    streamRecentTitle: 'RECENT STREAMS',
    streamLoadingDeck: 'Streaming → Deck',
    streamLoadedDeck: 'Loaded from stream → Deck',
    streamAddedQueue: 'Added stream to Live Set',
    streamErrorFetch: 'Stream unavailable — try another track',
    streamPreviewTag: '30S',
    streamFullTag: 'FULL',
    streamSaveKeys: 'SAVE CONNECTIONS',
    streamSubSearch: 'SEARCH',
    streamSubLiked: 'LIKED',
    streamSubPlaylists: 'PLAYLISTS',
    streamYtLoginBtn: 'SIGN IN WITH YOUTUBE',
    streamYtConnected: 'YOUTUBE CONNECTED',
    streamYtSyncLiked: 'SYNC YT LIKED',
    streamYtLogoutBtn: 'SIGN OUT',
    streamPlaylistPlaceholder: 'Paste YouTube Music playlist link (music.youtube.com/playlist?list=…)',
    streamPlaylistImportBtn: 'IMPORT',
    streamPlaylistLoadAll: '+ ALL TO SET',
    streamLikedEmpty: 'Tap ♥ on any track or sign in to YouTube to sync your Liked Music here.',
    streamPlaylistsEmpty: 'Paste any YouTube Music playlist link above to import all tracks in 1 tap.',
    streamLikedAdded: 'Added to Liked',
    streamLikedRemoved: 'Removed from Liked',
    streamYtNeedClientId: 'Add Google OAuth Client ID in ACCOUNTS (or paste YouTube access token)',
    defaultTrackTitleA: 'Load Track A',
    defaultTrackTitleB: 'Load Track B',
    defaultTrackArtist: 'Select Local Audio',
    keyMatchWaiting: 'WAITING',
    camelotLoadTwo: 'Load two tracks for Camelot analysis',
    v3Ready: 'V3 · READY',
    custFilterAll: 'ALL',
    custFilterVinyl: 'VINYL',
    custFilterMd: 'MD',
  },
  ru: {
    langLabel: 'Язык',
    rec: 'ЗАПИСЬ',
    crate: 'ТРЕКИ',
    setup: 'ПУЛЬТ',
    install: 'СКАЧАТЬ',
    installIos: 'НА ЭКРАН',
    update: 'ОБНОВИТЬ',
    close: 'ЗАКРЫТЬ',
    offlineBadge: 'ОФЛАЙН · ЛОКАЛЬНО',
    waveEmptyPlaceholder: 'ВОЛНА · ЗАГРУЗИТЕ ТРЕК',
    tempo: 'ТЕМП',
    dropOrLoad: 'ЗАГРУЗИТЬ',
    loadTrackA: '+ Трек A',
    loadTrackB: '+ Трек B',
    loadShort: '+ ТРЕК',
    tabDecks: 'ДЕКИ',
    tabMix: 'МИКШЕР',
    tabStems: 'СТЕМЫ',
    tabFx: 'FX',
    tabAuto: 'АВТОМИКС',
    deckALabel: 'ДЕКА A',
    deckBLabel: 'ДЕКА B',
    loops: 'ЛУПЫ',
    hotCues: 'МЕТКИ',
    macros: 'МАКРОСЫ',
    reset: 'СБРОС',
    touchFx: 'СЕНСОР FX',
    touchDrag: 'ТЯНИ ПО ПЭДУ',
    touchDragHint: 'ТЯНИ ПО ПЭДУ · 2×ТАП ВЫКЛ',
    bassSwap: 'СМЕНА БАСА',
    bassSwapMultiline: 'СМЕНА<br/>БАСА',
    phase: 'ФАЗА',
    phaseLock: 'ФАЗА ОК',
    phaseIdle: 'ПАУЗА',
    phaseLockedShort: 'СИНХР',
    camelot: 'ТОНАЛЬНОСТЬ',
    ready: 'ГОТОВО',
    wait: 'ЖДУ',
    softTakeover: 'РУЧНОЙ',
    softTakeoverFull: 'РУЧНОЙ ПЕРЕХВАТ',
    softTakeoverTitle: 'Ручной перехват — автосведение уступает управление',
    startMixAuto: 'СТАРТ МИКСА',
    stopMixAuto: 'СТОП МИКСА',
    mixNextNow: 'СВЕСТИ ДАЛЬШЕ',
    blending: 'ПЕРЕХОД',
    blendingShort: 'МИКС',
    takeover: 'ПЕРЕХВАТ',
    stopSet: 'СТОП СЕТ',
    autoMixReady: 'ГОТОВО К МИКСУ',
    autoSetBadge: 'ОЧЕРЕДЬ',
    autoSetLive: 'СЕТ',
    autoSetPlaceholder: 'Добавьте 2+ WAV-трека для автосведения',
    autoSetCachedPrompt: 'в памяти · добавьте WAV для сета',
    autoSetPlaying: 'Идёт автосет',
    autoSetList: 'ОЧЕРЕДЬ',
    autoSetSmart: 'УМНЫЙ',
    autoSetOrder: 'ПОРЯДОК',
    autoSetNext: 'ДАЛЕЕ',
    autoSetAddWav: '+ ТРЕКИ',
    autoSetNextPrefix: 'ДАЛЕЕ:',
    fsmIdle: 'ГОТОВО',
    fsmCueing: 'ПОДВОДКА',
    fsmMixIn: 'ВХОД',
    fsmBassSwap: 'СМЕНА БАСА',
    fsmTransition: 'ПЕРЕХОД',
    fsmExiting: 'ВЫХОД',
    hudBarPrefix: 'ТАКТ',
    hudSwapNow: 'СМЕНА',
    hudSwapIn: 'ЧЕРЕЗ',
    hudToSwap: 'ДО СМЕНЫ БАСА',
    hudToDrop: 'ДО ДРОПА',
    hudDropBar1: 'ДРОП ТАКТ 1',
    hudSubBass: 'БАС НА ДЕКЕ',
    hudLockedOn: 'АКТИВНА',
    hudToMixIn: 'ДО ВХОДА',
    hudMixInIn: 'ВХОД ЧЕРЕЗ',
    hudPhraseUnit: 'Т',
    modeAutoLabel: 'АВТО',
    modeClubLabel: 'КЛУБ',
    modeFlowLabel: 'ФЛОУ',
    modeExitLabel: 'ВЫХОД',
    modeAutoSub: 'Автовыбор',
    modeClubSub: 'Клубный своп',
    modeFlowSub: 'Плавный микс',
    modeExitSub: 'Эхо-выход',
    modeAutoFull: 'АВТОВЫБОР',
    modeClubFull: 'КЛУБНЫЙ СВОП',
    modeFlowFull: 'ПЛАВНЫЙ МИКС',
    modeExitFull: 'ЭХО-ВЫХОД',
    modeAutoTag: 'АВТО · 8–32 ТАКТА',
    modeClubTag: '16 ТАКТОВ · СВОП',
    modeFlowTag: '32 ТАКТА · ГЛАЙД',
    modeExitTag: '8 ТАКТОВ · ЭХО',
    modeAutoDesc: 'Сам выбирает профиль по BPM, тональности, вокалу и запасу фразы',
    modeClubDesc: '16 тактов по фразам с чистой сменой баса на 1-й доле',
    modeFlowDesc: '32 такта: плавный темп, гармония и чистая середина',
    modeExitDesc: '8 тактов: фильтр HPF и темповый dub-эхо хвост на выход',
    drawerCrate: 'МЕДИАТЕКА',
    drawerSetup: 'НАСТРОЙКИ',
    drawerQueue: 'ОЧЕРЕДЬ',
    drawerAutoMix: 'АВТОМИКС',
    drawerTabFinish: 'КОРПУС',
    drawerTabSkins: 'СКИНЫ · ЗВУК',
    drawerTabAutoMix: 'АВТОМИКС',
    drawerTabMidi: 'MIDI',
    drawerTabDiag: 'ДИАГНОСТИКА',
    drawerTabRec: 'ЗАПИСЬ СЕТА',
    crateAddMany: '+ ТРЕКИ · ЗАПУСТИТЬ СЕТ',
    cratePlayAll: 'ИГРАТЬ ВСЕ КАК СЕТ',
    crateImportA: 'В ДЕКУ A',
    crateImportB: 'В ДЕКУ B',
    crateSavedTitle: 'СОХРАНЁННЫЕ ТРЕКИ',
    crateSearchPlaceholder: 'Поиск: название, BPM, ключ...',
    crateEmpty: 'Перетащите WAV, MP3, FLAC или M4A сюда или нажмите кнопки выше.',
    crateNoMatch: 'Ничего не найдено по запросу',
    queueAddTracks: '+ ТРЕКИ',
    queueFolder: 'ПАПКА',
    queueOrderPrefix: 'ПОРЯДОК:',
    queueOrderSmart: 'УМНЫЙ ПОРЯДОК',
    queueOrderUpload: 'ПО ЗАГРУЗКЕ',
    queueOpenBtn: 'ОТКРЫТЬ ОЧЕРЕДЬ',
    queueSectionTitle: 'ОЧЕРЕДЬ СЕТА',
    queueEmpty: 'Добавьте от 2 треков, чтобы запустить автосет.',
    queueStatusOnAir: 'В ЭФИРЕ',
    queueStatusNext: 'ДАЛЕЕ',
    queueStatusPlayed: 'СЫГРАН',
    queueStatusQueued: 'ГОТОВО',
    queueAnalyzing: 'АНАЛИЗ...',
    queueNextBtn: 'ДАЛЕЕ',
    setupSkinsChasisTitle: 'ОТДЕЛКА ПУЛЬТА',
    setupMasterSoundTitle: 'ЗВУК МАСТЕРА · -14 LUFS',
    setupCrossfaderTitle: 'КРОССФЕЙДЕР',
    setupKeyLockTitle: 'ТОНАЛЬНОСТЬ',
    setupAutoMixModeTitle: 'РЕЖИМ АВТОМИКСА',
    setupQueueOrderTitle: 'ПОРЯДОК ОЧЕРЕДИ',
    soundFlat: 'РОВНЫЙ',
    soundFlatSub: 'Линейный',
    soundWarm: 'ТЁПЛЫЙ',
    soundWarmSub: 'Аналог',
    soundPunch: 'КЛУБНЫЙ',
    soundPunchSub: 'Плотный',
    xfadeBlend: 'ПЛАВНЫЙ',
    xfadeBlendSub: 'Ровный микс',
    xfadeLinear: 'ЛИНЕЙНЫЙ',
    xfadeLinearSub: 'Мягкий',
    xfadeCut: 'РЕЗКИЙ',
    xfadeCutSub: 'Скретч',
    xfadePower: 'МОЩНЫЙ',
    xfadePowerSub: 'Клубный срез',
    dropBtn: 'DROP',
    customizerTitle: 'КАСТОМАЙЗЕР',
    customizerOpenBtn: 'ЖИВОЙ КАСТОМАЙЗЕР',
    customizerOpenSub: 'Ленты тем и 28 виниловых дисков',
    customizerDone: 'ГОТОВО',
    customizerThemes: 'ТЕМЫ',
    customizerDiscs: 'ДИСКИ',
    rotationLockTitle: 'ПОВОРОТ ЭКРАНА',
    rotationAuto: 'АВТО',
    rotationAutoSub: 'Горизонт вкл',
    rotationPortrait: 'ВЕРТИК.',
    rotationPortraitSub: 'Блок поворота',
    copyBuildInfo: 'КОПИРОВАТЬ',
    buildCopied: 'Версия скопирована',
    autoLoadTwoTracks: 'АВТО · Загрузите 2 трека для подбора фраз',
    keyLockAuto: 'АВТО',
    keyLockAutoSub: 'Удержание тона',
    keyLockOff: 'ВЫКЛ',
    keyLockOffSub: 'Прямой тракт',
    midiConnect: 'ПОДКЛЮЧИТЬ USB MIDI',
    midiReconnect: 'ПЕРЕПОДКЛЮЧИТЬ USB',
    midiResetMap: 'СБРОС КАРТЫ',
    midiLearnTitle: 'ОБУЧЕНИЕ MIDI',
    midiUnmapped: 'Не назначено',
    midiLearnBtn: 'НАЗНАЧИТЬ',
    midiMoveBtn: 'КРУТИТЕ...',
    skinSectionTitle: 'СКИН ДЖОГА',
    skinTargetLabel: 'ДЕКА',
    skinBoth: 'ОБЕ',
    skinPresetCreator: 'АВТОРСКИЙ',
    skinPresetGunmetal: 'МЕТАЛЛ',
    skinPresetVinyl: 'ВИНИЛ',
    skinPresetCarbon: 'КАРБОН',
    skinTrackArtwork: 'ОБЛОЖКА',
    skinCustomPhoto: '+ ФОТО',
    skinMinimalRing: 'МИНИМАЛ',
    skinReset: 'СБРОС',
    skinFeelTitle: 'ХОД ДЖОГА',
    skinFeelLight: 'ЛЁГКИЙ',
    skinFeelClub: 'КЛУБ',
    skinFeelHeavy: 'ТУГОЙ',
    hapticsTitle: 'ВИБРООТКЛИК',
    hapticsOn: 'ВКЛ',
    hapticsOff: 'ВЫКЛ',
    recTitle: 'ЗАПИСЬ СЕТА',
    recStart: 'ЗАПИСЬ',
    recStop: 'СТОП',
    recSaveWav: 'СОХРАНИТЬ WAV',
    recDiscard: 'УДАЛИТЬ',
    recBit16: '16-БИТ',
    recBit24: '24-БИТ',
    recBit16Sub: 'CD WAV',
    recBit24Sub: 'Студия WAV',
    recIdle: 'ГОТОВО · 16-БИТ WAV',
    recActive: 'ИДЁТ ЗАПИСЬ',
    recReady: 'WAV ГОТОВ',
    recRecovered: 'ВОССТАНОВЛЕН',
    pwaTitle: 'ПРИЛОЖЕНИЕ · ОФЛАЙН',
    pwaInstalled: 'УСТАНОВЛЕНО · АВТОНОМНО',
    pwaInstallable: 'ГОТОВО К УСТАНОВКЕ',
    pwaIosHint: 'SAFARI · НА ЭКРАН «ДОМОЙ»',
    pwaOfflineReady: 'ОФЛАЙН-КЭШ ГОТОВ',
    pwaStandaloneReady: 'АВТОНОМНЫЙ РЕЖИМ',
    pwaOnline: 'В СЕТИ',
    pwaOffline: 'ОФЛАЙН',
    pwaInstallApp: 'УСТАНОВИТЬ',
    pwaInstallIos: 'УСТАНОВИТЬ НА iOS',
    pwaApplyUpdate: 'ОБНОВИТЬ',
    diagTitle: 'ДИАГНОСТИКА',
    diagGpuOff: 'ФОН ВЫКЛ (0.00 MB)',
    hookVox: 'ВОКАЛ',
    hookHook: 'ХУК',
    hookDrop: 'ДРОП',
    hookBreak: 'ЯМА',
    hookLoop4Tag: '4 ТАКТА',
    smartHooksAria: 'Умные вокальные и фразовые метки',
    hookJumpTip: 'Тап: прыжок по сетке + луп 4 такта (повторный тап снимает)',
    hookLoopArmedToast: 'ЛУП 4 ТАКТА',
    hookLoopReleasedToast: 'ЛУП СНЯТ',
    iosInstallTitle: 'УСТАНОВКА НА IPHONE / IPAD',
    iosInstallBody:
      '1. Нажмите <strong>Поделиться</strong> внизу Safari.<br />2. Выберите <strong>На экран «Домой»</strong>.',
    iosInstallOk: 'ПОНЯТНО',
    tooltipRec: 'Запись сета в WAV без потерь',
    tooltipCrate: 'Импорт и медиатека',
    tooltipSetup: 'Настройки, скины джога и диагностика',
    tooltipInstall: 'Установить приложение',
    tooltipUpdate: 'Обновить приложение',
    tooltipWaveSeek: 'Нажмите или потяните для перемотки',
    toastLocaleSwitched: 'Язык: РУС',
    toastSkinUpdated: 'Скин джога',
    toastSkinReset: 'Скин сброшен',
    toastHapticsOn: 'Виброотклик: ВКЛ',
    toastHapticsOff: 'Виброотклик: ВЫКЛ',
    crateTabLocal: 'ФАЙЛЫ',
    crateTabStreaming: 'СТРИМИНГ',
    streamSearchPlaceholder: 'Поиск трека или ссылка Spotify / Apple / SC / YT…',
    streamAll: 'ВСЕ',
    streamAccountsBtn: 'АККАУНТЫ',
    streamAccountsTitle: 'ПОДКЛЮЧЕНИЕ СЕРВИСОВ (ОПЦИОНАЛЬНО)',
    streamAccountsSaved: 'Настройки стриминга сохранены',
    streamSearching: 'Поиск в каталоге…',
    streamEmptyHint: 'Выберите жанр, введите название трека или вставьте ссылку из Apple Music, Spotify, SoundCloud, YouTube Music.',
    streamNoResults: 'Поток не найден — попробуйте другой запрос или прямую ссылку.',
    streamRecentTitle: 'НЕДАВНИЕ СТРИМЫ',
    streamLoadingDeck: 'Загрузка стрима → Дека',
    streamLoadedDeck: 'Стрим загружен → Дека',
    streamAddedQueue: 'Трек добавлен в Live Set',
    streamErrorFetch: 'Не удалось загрузить поток — выберите другой трек',
    streamPreviewTag: '30С',
    streamFullTag: 'ПОЛН',
    streamSaveKeys: 'СОХРАНИТЬ ПОДКЛЮЧЕНИЯ',
    streamSubSearch: 'ПОИСК',
    streamSubLiked: 'ЛАЙКИ',
    streamSubPlaylists: 'ПЛЕЙЛИСТЫ',
    streamYtLoginBtn: 'ВОЙТИ В YOUTUBE',
    streamYtConnected: 'YOUTUBE ПОДКЛЮЧЁН',
    streamYtSyncLiked: 'ОБНОВИТЬ YT ЛАЙКИ',
    streamYtLogoutBtn: 'ВЫЙТИ',
    streamPlaylistPlaceholder: 'Вставьте ссылку на плейлист YouTube Music (music.youtube.com/playlist?list=…)',
    streamPlaylistImportBtn: 'ИМПОРТ',
    streamPlaylistLoadAll: '+ ВСЁ В SET',
    streamLikedEmpty: 'Нажмите ♥ на любом треке или войдите в YouTube, чтобы загрузить сюда ваши лайкнутые треки.',
    streamPlaylistsEmpty: 'Вставьте ссылку на плейлист YouTube Music выше — все треки добавятся за 1 клик.',
    streamLikedAdded: 'Добавлено в Лайки',
    streamLikedRemoved: 'Удалено из Лайков',
    streamYtNeedClientId: 'Укажите Google Client ID в АККАУНТЫ (или вставьте YouTube OAuth-токен)',
    defaultTrackTitleA: 'Загрузить трек A',
    defaultTrackTitleB: 'Загрузить трек B',
    defaultTrackArtist: 'Выберите аудиофайл',
    keyMatchWaiting: 'ОЖИДАНИЕ',
    camelotLoadTwo: 'Загрузите 2 трека для подбора тональности',
    v3Ready: 'V3 · ГОТОВО',
    custFilterAll: 'ВСЕ',
    custFilterVinyl: 'ВИНИЛ',
    custFilterMd: 'MD',
  },
};

export function detectDefaultLocale(navigatorLanguage?: string): AppLocale {
  const raw =
    typeof navigatorLanguage === 'string'
      ? navigatorLanguage
      : typeof navigator !== 'undefined' && typeof navigator.language === 'string'
        ? navigator.language
        : 'en';
  const norm = raw.trim().toLowerCase();
  if (norm.startsWith('ru') || norm.startsWith('uk') || norm.startsWith('be')) {
    return 'ru';
  }
  return 'en';
}

export function normalizeLocale(raw: unknown, fallback?: AppLocale): AppLocale {
  if (raw === 'ru' || raw === 'en') return raw;
  return fallback ?? detectDefaultLocale();
}

export function t(locale: AppLocale, key: TranslationKey): string {
  return TRANSLATIONS[locale][key];
}

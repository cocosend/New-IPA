import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { UnifiedTrackAnalysis } from '../src/audio/dsp/trackAnalysisCore';
import {
  extractSmartHooks,
  formatSmartHookLabel,
  selectActiveSmartHook,
} from '../src/automix/AutoHookSuggester';
import { SessionPersistenceBridge } from '../src/platform/SessionPersistenceBridge';
import {
  TRANSLATIONS,
  detectDefaultLocale,
  t,
  type AppLocale,
  type TranslationKey,
} from '../src/ui/i18n/translations';
import {
  CREATOR_PRINT_ACCENT_RGB_A,
  CREATOR_PRINT_ACCENT_RGB_B,
  CREATOR_PRINT_ASSET_URL,
  CREATOR_PRINT_ASSET_URL_A,
  CREATOR_PRINT_ASSET_URL_B,
  SKIN_JPEG_MIME,
  SKIN_PRESET_IDS,
  getPresetAccentRgb,
} from '../src/ui/skins/jogSkinFormat';
import { JogSkinManager, type JogSkinStoreBackend } from '../src/ui/skins/JogSkinManager';
import type { JogSkinCacheMeta, JogSkinCacheRecord } from '../src/ui/skins/jogSkinTypes';
import type {
  SkinCanvas2DContextLike,
  SkinCanvasGradientLike,
  SkinCanvasRuntime,
  SkinCanvasSurfaceLike,
  SkinImageBitmapLike,
} from '../src/workers/skin.worker';

function walkDir(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkDir(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

function makeSyntheticJpeg(len = 64): Uint8Array {
  const bytes = new Uint8Array(len);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < len - 2; i++) bytes[i] = (i * 23) & 0xff;
  bytes[len - 2] = 0xff;
  bytes[len - 1] = 0xd9;
  return bytes;
}

function createFakeRuntime(): {
  runtime: SkinCanvasRuntime;
  getDrawImageCount: () => number;
  getActiveBitmaps: () => number;
} {
  let drawImageCount = 0;
  const activeBitmaps = new Set<SkinImageBitmapLike>();
  const makeGrad = (): SkinCanvasGradientLike => ({ addColorStop: () => {} });

  const makeBitmap = (w: number, h: number): SkinImageBitmapLike => {
    let closed = false;
    const bm: SkinImageBitmapLike = {
      width: w,
      height: h,
      close() {
        if (closed) return;
        closed = true;
        activeBitmaps.delete(bm);
      },
    };
    activeBitmaps.add(bm);
    return bm;
  };

  const ctx: SkinCanvas2DContextLike = {
    fillStyle: '#0b0d10',
    strokeStyle: '#ffffff',
    lineWidth: 1,
    globalAlpha: 1,
    fillRect: () => {},
    drawImage: () => {
      drawImageCount++;
    },
    beginPath: () => {},
    arc: () => {},
    stroke: () => {},
    fill: () => {},
    moveTo: () => {},
    lineTo: () => {},
    createRadialGradient: () => makeGrad(),
    createLinearGradient: () => makeGrad(),
    getImageData: (_sx, _sy, sw, sh) => {
      const data = new Uint8ClampedArray(sw * sh * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 110;
        data[i + 1] = 148;
        data[i + 2] = 172;
        data[i + 3] = 255;
      }
      return { data };
    },
  };

  const runtime: SkinCanvasRuntime = {
    acquireCanvas(size: number): SkinCanvasSurfaceLike {
      let curW = size;
      let curH = size;
      return {
        get width() {
          return curW;
        },
        set width(v: number) {
          curW = v;
        },
        get height() {
          return curH;
        },
        set height(v: number) {
          curH = v;
        },
        getContext: () => ctx,
        transferToImageBitmap: () => makeBitmap(curW, curH),
        convertToBlob: async () => new Blob([makeSyntheticJpeg(96)], { type: SKIN_JPEG_MIME }),
      };
    },
    createImageBitmapFromBlob: async () => makeBitmap(1024, 1024),
    createImageBitmapFromCanvas: async (c) => makeBitmap(c.width, c.height),
  };

  return {
    runtime,
    getDrawImageCount: () => drawImageCount,
    getActiveBitmaps: () => activeBitmaps.size,
  };
}

class MemoryTestSkinStore implements JogSkinStoreBackend {
  public readonly kind = 'memory' as const;
  private readonly map = new Map<string, JogSkinCacheRecord>();

  public async put(record: JogSkinCacheRecord): Promise<void> {
    this.map.set(record.id, { ...record, jpegBuffer: record.jpegBuffer.slice(0) });
  }
  public async get(id: string): Promise<JogSkinCacheRecord | null> {
    const r = this.map.get(id);
    return r ? { ...r, jpegBuffer: r.jpegBuffer.slice(0) } : null;
  }
  public async delete(id: string): Promise<void> {
    this.map.delete(id);
  }
  public async listMeta(): Promise<JogSkinCacheMeta[]> {
    return Array.from(this.map.values()).map(({ jpegBuffer: _b, ...m }) => m);
  }
}

function makeSyntheticTrackAnalysis(): UnifiedTrackAnalysis {
  // 128 BPM => 1 bar = 1.875 s; 96 bars = 180.0 s
  const barDur = 1.875;
  const totalBars = 96;
  const barEnergy = new Float32Array(totalBars);
  const barBass = new Float32Array(totalBars);
  const barVocal = new Float32Array(totalBars);
  const vocalMidDensity = new Float32Array(totalBars);
  const barCentroid = new Float32Array(totalBars);
  const barNovelty = new Float32Array(totalBars);

  for (let b = 0; b < totalBars; b++) {
    barEnergy[b] = 0.45;
    barBass[b] = 0.5;
    barVocal[b] = 0.14;
    vocalMidDensity[b] = 0.14;
    barCentroid[b] = 0.4;
    barNovelty[b] = 0.2;
  }

  // Bar 16..24 (30s..45s): bright vocal verse/hook
  for (let b = 16; b < 24; b++) {
    vocalMidDensity[b] = 0.84;
    barVocal[b] = 0.82;
    barEnergy[b] = 0.72;
    barNovelty[b] = 0.52;
  }
  // Bar 32..40 (60s..75s): main drop
  for (let b = 32; b < 40; b++) {
    barEnergy[b] = 0.94;
    barBass[b] = 0.92;
    barNovelty[b] = 0.78;
  }
  // Bar 48..56 (90s..105s): breakdown with atmospheric vocal
  for (let b = 48; b < 56; b++) {
    barEnergy[b] = 0.3;
    vocalMidDensity[b] = 0.62;
    barVocal[b] = 0.6;
    barNovelty[b] = 0.6;
  }
  // Bar 64..72 (120s..135s): climax vocal chorus
  for (let b = 64; b < 72; b++) {
    vocalMidDensity[b] = 0.91;
    barVocal[b] = 0.9;
    barEnergy[b] = 0.88;
    barNovelty[b] = 0.72;
  }

  return {
    version: 6,
    analysisSchemaVersion: 6,
    bpm: 128,
    bpmConfidence: 0.95,
    beatPhaseDriftMs: 0.8,
    barDurationSec: barDur,
    firstDownbeatSec: 0.25,
    fadeOutStartSec: 168,
    durationSec: 180,
    musicalKey: 'A minor',
    camelotKey: '8A',
    keyConfidence: 0.86,
    chromaProfile: new Float32Array(12),
    integratedLufs: -9.5,
    rmsDbfs: -10.2,
    truePeakDbtp: -0.6,
    autoGainDb: -1.5,
    vocalPresence: 0.64,
    subEnergy: 0.72,
    energyTag: 'HIGH',
    bandProfile: { low: 0.7, mid: 0.65, high: 0.55 },
    phraseMarkers: [],
    structureSegments: [
      { type: 'intro', startBar: 0, endBar: 16, startSec: 0.25, endSec: 30.25, avgEnergy: 0.4, avgVocal: 0.1 },
      { type: 'build', startBar: 16, endBar: 32, startSec: 30.25, endSec: 60.25, avgEnergy: 0.7, avgVocal: 0.75 },
      { type: 'drop', startBar: 32, endBar: 48, startSec: 60.25, endSec: 90.25, avgEnergy: 0.92, avgVocal: 0.18 },
      { type: 'breakdown', startBar: 48, endBar: 64, startSec: 90.25, endSec: 120.25, avgEnergy: 0.32, avgVocal: 0.58 },
      { type: 'drop', startBar: 64, endBar: 84, startSec: 120.25, endSec: 157.75, avgEnergy: 0.88, avgVocal: 0.86 },
      { type: 'outro', startBar: 84, endBar: 96, startSec: 157.75, endSec: 180, avgEnergy: 0.35, avgVocal: 0.1 },
    ],
    barEnergy,
    barBass,
    barVocal,
    vocalMidDensity,
    barCentroid,
    barNovelty,
    spectral: {
      bins: 16,
      low: new Uint8Array(16),
      mid: new Uint8Array(16),
      high: new Uint8Array(16),
      full: new Uint8Array(16),
    },
  };
}

async function flushTicks(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setTimeout(r, 4));
  }
}

async function testLocalizationAndPersistence(): Promise<void> {
  // 1. 100% key parity across en & ru, zero empty strings, zero leftover English placeholders in RU
  const enKeys = Object.keys(TRANSLATIONS.en).sort() as TranslationKey[];
  const ruKeys = Object.keys(TRANSLATIONS.ru).sort() as TranslationKey[];
  assert.deepEqual(enKeys, ruKeys, 'EN and RU dictionaries must have 100% key parity');
  const forbiddenRuPlaceholders = ['LOAD TRACK', '+ LOAD', 'RGB WAVEFORM', 'DROP / LOAD'];
  for (const k of enKeys) {
    const enVal = t('en', k);
    const ruVal = t('ru', k);
    assert.ok(enVal.trim().length > 0, `Empty EN string for key ${k}`);
    assert.ok(ruVal.trim().length > 0, `Empty RU string for key ${k}`);
    for (const bad of forbiddenRuPlaceholders) {
      assert.ok(
        !ruVal.toUpperCase().includes(bad),
        `Untranslated English placeholder "${bad}" leaked into RU key "${k}": "${ruVal}"`
      );
    }
  }
  assert.equal(t('ru', 'waveEmptyPlaceholder'), 'ВОЛНА · ЗАГРУЗИТЕ ТРЕК');
  assert.equal(t('ru', 'loadShort'), '+ ТРЕК');
  assert.equal(t('ru', 'modeAutoLabel'), 'АВТО');
  assert.equal(t('ru', 'modeClubLabel'), 'КЛУБ');
  assert.equal(t('ru', 'modeFlowLabel'), 'ФЛОУ');
  assert.equal(t('ru', 'modeExitLabel'), 'ВЫХОД');
  assert.equal(t('ru', 'skinPresetCreator'), 'АВТОРСКИЙ');
  assert.equal(t('ru', 'skinFeelTitle'), 'ХОД ДЖОГА');
  assert.equal(t('ru', 'hapticsTitle'), 'ВИБРООТКЛИК');
  assert.equal(t('ru', 'recTitle'), 'ЗАПИСЬ СЕТА');

  // 2. Auto-detect default locale
  assert.equal(detectDefaultLocale('ru-RU'), 'ru');
  assert.equal(detectDefaultLocale('uk-UA'), 'ru');
  assert.equal(detectDefaultLocale('be-BY'), 'ru');
  assert.equal(detectDefaultLocale('en-US'), 'en');
  assert.equal(detectDefaultLocale('de-DE'), 'en');

  // 3. SessionPersistenceBridge round-trip with locale + CREATOR_PRINT
  const mem = new Map<string, string>();
  const mockStorage: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
  };
  const writer = new SessionPersistenceBridge({
    isNativeIos: false,
    webStorage: mockStorage,
    bindLifecycleEvents: false,
  });
  writer.scheduleSave({
    locale: 'ru',
    automixMode: 'AUTO',
    jogFeel: 'CLUB',
    keyLockMode: 'AUTO',
    hapticsEnabled: true,
    deckSkins: {
      A: { sourceType: 'preset', presetId: 'CREATOR_PRINT' },
      B: { sourceType: 'preset', presetId: 'CREATOR_PRINT' },
    },
    crateFolderActive: false,
    queueTrackIds: [],
    activeDeck: 'A',
    activeTrackId: null,
    activeTrackPosSec: 0,
  });
  const flushed = await writer.flushNow();
  assert.equal(flushed, true, 'SessionPersistenceBridge must flush locale snapshot');
  writer.dispose();

  const reader = new SessionPersistenceBridge({
    isNativeIos: false,
    webStorage: mockStorage,
    bindLifecycleEvents: false,
  });
  const snap = await reader.hydrate();
  assert.ok(snap !== null, 'Hydrated snapshot must exist');
  assert.equal(snap.locale, 'ru', 'Persisted RU locale must round-trip cleanly');
  assert.equal(snap.deckSkins.A.presetId, 'CREATOR_PRINT');
  reader.dispose();
}

function testSmartHookSuggester(): void {
  const analysis = makeSyntheticTrackAnalysis();
  const hooks1 = extractSmartHooks(analysis);
  const hooks2 = extractSmartHooks(analysis);

  // Deterministic identical output
  assert.deepEqual(hooks1, hooks2, 'AutoHookSuggester must be 100% deterministic');
  assert.ok(
    hooks1.length >= 3 && hooks1.length <= 4,
    `Expected 3–4 smart hooks, got ${hooks1.length}`
  );

  // Strictly Bar-1 aligned (multiple of 4), chronological, non-overlapping
  for (let i = 0; i < hooks1.length; i++) {
    const h = hooks1[i];
    assert.equal(h.startBar % 4, 0, `Hook ${h.id} must be Bar-1 4-bar aligned`);
    assert.equal(h.bars, 4, 'Each Smart Hook loop must be 4 bars');
    assert.ok(h.endSec > h.startSec, 'Hook endSec must exceed startSec');
    if (i > 0) {
      assert.ok(
        hooks1[i - 1].endBar <= h.startBar,
        `Hooks must never overlap (${hooks1[i - 1].endBar} > ${h.startBar})`
      );
    }
  }

  // Must capture vocal peaks
  assert.ok(
    hooks1.some((h) => h.kind === 'VOX'),
    'AutoHookSuggester must identify at least one VOX hook on vocal track'
  );

  // Highlight at 32 s (inside first vocal hook bar 16..20 -> 30.25..37.75 s)
  const at32 = selectActiveSmartHook(hooks1, 32.0, analysis.durationSec);
  assert.ok(at32.activeHookId !== null, 'Active hook must highlight when playhead is inside hook');
  assert.equal(at32.recommendedHookId, at32.activeHookId);

  // Highlight at 45 s (between vocal hook and drop) -> recommends next upcoming hook
  const at45 = selectActiveSmartHook(hooks1, 45.0, analysis.durationSec);
  assert.ok(at45.recommendedHookId !== null, 'Upcoming hook must be recommended at 45 s');

  // Localized labels
  const firstVox = hooks1.find((h) => h.kind === 'VOX')!;
  const enLabel = formatSmartHookLabel(firstVox, 'en' as AppLocale);
  const ruLabel = formatSmartHookLabel(firstVox, 'ru' as AppLocale);
  assert.ok(enLabel.startsWith('VOX'), `Expected EN VOX label, got ${enLabel}`);
  assert.ok(ruLabel.startsWith('ВОКАЛ'), `Expected RU ВОКАЛ label, got ${ruLabel}`);
}

async function testCreatorPrintSkin(): Promise<void> {
  assert.ok(SKIN_PRESET_IDS.includes('CREATOR_PRINT'), 'CREATOR_PRINT must be in SKIN_PRESET_IDS');
  assert.equal(SKIN_PRESET_IDS[0], 'CREATOR_PRINT', 'CREATOR_PRINT must be first-class primary preset');
  assert.equal(CREATOR_PRINT_ASSET_URL_A, 'skins/creator-jog-a.jpg');
  assert.equal(CREATOR_PRINT_ASSET_URL_B, 'skins/creator-jog-b.jpg');
  assert.equal(CREATOR_PRINT_ASSET_URL, 'skins/creator-jog-print.jpg');
  assert.notDeepEqual(
    getPresetAccentRgb('CREATOR_PRINT', 'A'),
    getPresetAccentRgb('CREATOR_PRINT', 'B'),
    'Deck A (Crimson Silk) and Deck B (Purple Silk) must have distinct accents'
  );

  // Case A: Dual per-deck drop-in images exist (creator-jog-a.jpg & creator-jog-b.jpg, Capacitor status === 0)
  const jpeg = makeSyntheticJpeg(128);
  const { runtime: rtA, getDrawImageCount: drawCountA, getActiveBitmaps: activeA } = createFakeRuntime();
  const seenUrlsA: string[] = [];
  const mgrA = new JogSkinManager({
    initialTier: 'ultra',
    storeBackend: new MemoryTestSkinStore(),
    fallbackRuntime: rtA,
    disableWorker: true,
    tierHysteresisMs: 0,
    fetchCreatorPrint: async (url) => {
      seenUrlsA.push(url);
      const isPerDeck = url === CREATOR_PRINT_ASSET_URL_A || url === CREATOR_PRINT_ASSET_URL_B;
      return {
        ok: false,
        status: isPerDeck ? 0 : 404,
        headers: new Headers({ 'content-type': isPerDeck ? 'image/jpeg' : 'text/plain' }),
        arrayBuffer: async () => (isPerDeck ? jpeg.slice().buffer : new ArrayBuffer(0)),
      } as unknown as Response;
    },
  });
  assert.equal(mgrA.getDeckSkinState('A').presetId, 'CREATOR_PRINT', 'Clean install default must be CREATOR_PRINT');
  assert.equal(mgrA.getDeckSkinState('B').presetId, 'CREATOR_PRINT', 'Deck B default must be CREATOR_PRINT');
  await mgrA.hydrate();
  await flushTicks(10);
  assert.equal(mgrA.creatorPrintUsedDropInImage, true, 'Drop-in per-deck creator images must load when present');
  assert.equal(mgrA.getCreatorPrintResolvedUrl('A'), CREATOR_PRINT_ASSET_URL_A);
  assert.equal(mgrA.getCreatorPrintResolvedUrl('B'), CREATOR_PRINT_ASSET_URL_B);
  assert.ok(seenUrlsA.includes(CREATOR_PRINT_ASSET_URL_A) && seenUrlsA.includes(CREATOR_PRINT_ASSET_URL_B));
  assert.ok(drawCountA() >= 2, 'Both per-deck drop-in images must decode via SkinWorker drawImage pipeline');
  assert.ok(mgrA.getActiveBitmapCount() <= 2 && activeA() <= 2, 'Active bitmaps must stay <= 2');
  mgrA.dispose();
  assert.equal(mgrA.getActiveBitmapCount(), 0);
  assert.equal(activeA(), 0);

  // Case B: Per-deck files missing -> clean fallback to shared creator-jog-print.jpg
  const { runtime: rtFallback, getActiveBitmaps: activeFallback } = createFakeRuntime();
  const mgrFallback = new JogSkinManager({
    initialTier: 'ultra',
    storeBackend: new MemoryTestSkinStore(),
    fallbackRuntime: rtFallback,
    disableWorker: true,
    tierHysteresisMs: 0,
    fetchCreatorPrint: async (url) => {
      const hit = url === CREATOR_PRINT_ASSET_URL;
      return {
        ok: hit,
        status: hit ? 200 : 404,
        headers: new Headers({ 'content-type': hit ? 'image/jpeg' : 'text/plain' }),
        arrayBuffer: async () => (hit ? jpeg.slice().buffer : new ArrayBuffer(0)),
      } as unknown as Response;
    },
  });
  await mgrFallback.hydrate();
  await flushTicks(10);
  assert.equal(mgrFallback.getCreatorPrintResolvedUrl('A'), CREATOR_PRINT_ASSET_URL);
  assert.equal(mgrFallback.getCreatorPrintResolvedUrl('B'), CREATOR_PRINT_ASSET_URL);
  assert.ok(mgrFallback.getActiveBitmapCount() <= 2 && activeFallback() <= 2);
  mgrFallback.dispose();
  assert.equal(mgrFallback.getActiveBitmapCount(), 0);

  // Case C: All drop-in images missing (404) -> built-in dual procedural Silk (A Crimson, B Purple), 0 throws
  const { runtime: rtB, getActiveBitmaps: activeB } = createFakeRuntime();
  const mgrB = new JogSkinManager({
    initialTier: 'balanced',
    storeBackend: new MemoryTestSkinStore(),
    fallbackRuntime: rtB,
    disableWorker: true,
    tierHysteresisMs: 0,
    fetchCreatorPrint: async () =>
      ({
        ok: false,
        status: 404,
        headers: new Headers({ 'content-type': 'text/plain' }),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as Response,
  });
  await mgrB.hydrate();
  await flushTicks(10);
  assert.equal(mgrB.creatorPrintUsedDropInImage, false, '404 must cleanly fall back to procedural dual silk');
  assert.equal(mgrB.getDeckSkinState('A').presetId, 'CREATOR_PRINT');
  assert.equal(mgrB.getDeckSkinState('B').presetId, 'CREATOR_PRINT');
  assert.equal(mgrB.getDeckSkinState('A').resolution, 384);
  assert.equal(mgrB.getDeckSkinState('B').resolution, 384);
  assert.deepEqual(mgrB.getDeckSkinState('A').accentRgb, CREATOR_PRINT_ACCENT_RGB_A);
  assert.deepEqual(mgrB.getDeckSkinState('B').accentRgb, CREATOR_PRINT_ACCENT_RGB_B);
  assert.ok(mgrB.getActiveBitmapCount() <= 2 && activeB() <= 2);
  mgrB.dispose();
  assert.equal(mgrB.getActiveBitmapCount(), 0);
}

function testRenderDietAndStaticHygiene(): void {
  const root = process.cwd();
  const cssTxt = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
  const uiTxt = fs.readFileSync(path.join(root, 'src/ui/DjReleaseUI.ts'), 'utf8');
  const waveTxt = fs.readFileSync(path.join(root, 'src/ui/OffscreenWaveformCache.ts'), 'utf8');

  // Ambient canvas & decorative animations completely removed
  assert.ok(!uiTxt.includes('scAmbientCanvas'), 'scAmbientCanvas must be completely removed from DjReleaseUI.ts');
  assert.ok(!uiTxt.includes('sc-ambient-field'), 'sc-ambient-field must be completely removed from DjReleaseUI.ts');
  assert.ok(!cssTxt.includes('.sc-ambient-canvas'), '.sc-ambient-canvas must be removed from index.css');
  assert.ok(!cssTxt.includes('.sc-ambient-field'), '.sc-ambient-field must be removed from index.css');
  assert.ok(!cssTxt.includes('.sc-ar-layer'), '.sc-ar-layer must be removed from index.css');
  assert.ok(!cssTxt.includes('@keyframes scSpecularSweep'), 'Decorative scSpecularSweep must be removed');
  assert.ok(!cssTxt.includes('@keyframes scRecPulse'), 'Decorative scRecPulse must be removed');
  assert.ok(!/backdrop-filter\s*:/i.test(cssTxt), 'Zero backdrop-filter allowed in index.css');

  // RU | EN toggle, .lang-ru class, localized waveform placeholder & crisp white hub emblem
  assert.ok(uiTxt.includes('data-action="set-locale"'), 'RU/EN locale switch must be wired in Pro drawer header');
  assert.ok(uiTxt.includes("classList.toggle('lang-ru'"), '.lang-ru class must be toggled on locale change');
  assert.ok(cssTxt.includes('.sc-app.lang-ru'), 'Compact .lang-ru CSS rules must be present in index.css');
  assert.ok(cssTxt.includes('color: #f4f6fa;'), 'Jog hub A/B emblems must use crisp high-contrast white #f4f6fa');
  assert.ok(waveTxt.includes('setEmptyPlaceholder('), 'Waveform renderer must support runtime locale placeholder');
  assert.ok(uiTxt.includes('setEmptyPlaceholder('), 'DjReleaseUI must update waveform placeholder on locale change');

  // Strict code hygiene across all Step 19 and core directories
  const srcFiles = walkDir(path.join(root, 'src')).filter((f) => f.endsWith('.ts'));
  const anyRe = /:\s*any\b|\bas\s+any\b|<any>/;
  const todoRe = /\/\/\s*TODO\b/i;

  for (const file of srcFiles) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    const txt = fs.readFileSync(file, 'utf8');
    const codeOnly = txt.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    assert.ok(!todoRe.test(txt), `Forbidden TODO comment in ${rel}`);
    if (rel !== 'src/ui/RenderScheduler.ts' && txt.includes('requestAnimationFrame')) {
      assert.fail(`Unexpected requestAnimationFrame outside RenderScheduler.ts: ${rel}`);
    }
    if (rel.startsWith('src/audio/') && /from\s+['"][^'"]*\/ui\//.test(txt)) {
      assert.fail(`Layer 1 audio module must not import UI: ${rel}`);
    }
    if (
      rel.startsWith('src/audio/') ||
      rel.startsWith('src/core/') ||
      rel.startsWith('src/workers/') ||
      rel.startsWith('src/automix/') ||
      rel.startsWith('src/platform/') ||
      rel.startsWith('src/ui/i18n/') ||
      rel.startsWith('src/ui/skins/') ||
      rel.startsWith('src/ui/jog/') ||
      rel.startsWith('src/ui/platform/')
    ) {
      assert.ok(!anyRe.test(codeOnly), `Forbidden 'any' type in ${rel}`);
    }
  }

  // Native Capacitor WKWebView Service Worker guard (prevent stale cached UI inside .ipa)
  const pwaTxt = fs.readFileSync(path.join(root, 'src/ui/PwaManager.ts'), 'utf8');
  assert.ok(
    pwaTxt.includes('isCapacitorNativePlatform') && pwaTxt.includes("protocol === 'capacitor:'"),
    'PwaManager must detect native Capacitor WebView (Capacitor.isNativePlatform or capacitor: protocol)'
  );
  assert.ok(
    pwaTxt.includes('getRegistrations') && pwaTxt.includes('.unregister()'),
    'PwaManager must unregister any stale Service Workers in native Capacitor WebView'
  );

  // CI workflow must verify final UI markers and remove sw.js from native iOS public bundle
  const iosWfTxt = fs.readFileSync(path.join(root, '.github/workflows/ci-build-test-ipa.yml'), 'utf8');
  assert.ok(iosWfTxt.includes('CREATOR_PRINT'), 'ci-build-test-ipa.yml must verify CREATOR_PRINT in built bundle');
  assert.ok(iosWfTxt.includes('ВОЛНА'), 'ci-build-test-ipa.yml must verify Russian UI marker in built bundle');
  assert.ok(iosWfTxt.includes('ios/App/App/public/sw.js'), 'ci-build-test-ipa.yml must strip sw.js from native IPA bundle');

  // dist/ size, preview asset exclusion & final Step 19.5 UI marker check if dist/ exists
  const distDir = path.join(root, 'dist');
  if (fs.existsSync(distDir)) {
    assert.ok(
      !fs.existsSync(path.join(distDir, 'assets', 'aistudio')),
      'dist/assets/aistudio must not exist in production build'
    );
    const distFiles = walkDir(distDir);
    let totalBytes = 0;
    for (const f of distFiles) {
      totalBytes += fs.statSync(f).size;
    }
    assert.ok(
      totalBytes <= 5 * 1024 * 1024,
      `dist/ exceeds 5 MB release budget (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`
    );

    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      const indexFile = fs.readdirSync(assetsDir).sort().find((f) => /^index-[^/]+\.js$/.test(f));
      assert.ok(Boolean(indexFile), 'dist/assets must contain index-*.js');
      const indexCode = fs.readFileSync(path.join(assetsDir, indexFile!), 'utf8');
      for (const marker of ['CREATOR_PRINT', 'ВОЛНА · ЗАГРУЗИТЕ ТРЕК', 'АВТО', 'КЛУБ', 'ФЛОУ', 'ВЫХОД']) {
        assert.ok(indexCode.includes(marker), `Production index bundle missing final UI marker: ${marker}`);
      }
      assert.ok(!indexCode.includes('HARDWARE SETUP'), 'Legacy HARDWARE SETUP string must not exist in production bundle');
    }
  }
}

async function main(): Promise<void> {
  await testLocalizationAndPersistence();
  testSmartHookSuggester();
  await testCreatorPrintSkin();
  testRenderDietAndStaticHygiene();
  console.log('ALL_STEP19_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * ARTSS DJ CREATOR — Step 20.10 (Modernization Step 10 of 15) Invariant Suite
 *
 * Verifies:
 *  1. WCAG 2.1 AA contrast clamping matrix across 50 extreme RGB palettes on #0A0A0C
 *     (including Dark Indigo RGB(45, 30, 140), pure black, mid gray #E4E4E8 fallback, hue preservation).
 *  2. 4-bit RGBA pixel quantization (90% transparent PNG ignoring alpha=0, monochrome gray,
 *     fully transparent/black buffers with 0 NaN & 0 exceptions).
 *  3. JogArtworkService on NativeFileStore (relative Directory.Data paths, Xcode sandbox UUID rotation
 *     via fresh getUri -> convertFileSrc -> fetch -> Blob with 0 readFile Base64, 0 ImageBitmap leaks
 *     even on decode error, and graceful fallback to CREATOR_PRINT + #E4E4E8).
 *  4. JogSkinPackManifest strict validation (path traversal / file:// / bad packId / empty skins rejected)
 *     + pack install, list, and deck application with mandatory WCAG accent clamping.
 *  5. Static audit of obsidianTokens.css, obsidianLayout.css, ColorContrast.ts, and JogArtworkService.ts
 *     (0 backdrop-filter, 0 dev skins, 0 IndexedDB, 0 readFile Base64, 0 any/@ts-ignore/TODO).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  asRelativeMediaPath,
  isValidRelativeMediaPath,
  type CanvasArtworkLike,
  type RelativeMediaPath,
} from '../src/contracts';
import {
  CREATOR_PRINT_DEFAULT_ACCENT,
  JOG_ARTWORK_TARGET_EDGE,
  JogArtworkService,
  validateJogSkinPackManifest,
  type JogImageDecoderAdapter,
} from '../src/services/JogArtworkService';
import {
  NativeFileStore,
  type NativeStorageAdapter,
} from '../src/storage/NativeFileStore';
import {
  BASE_BG_RGB,
  FALLBACK_NEUTRAL_RGB,
  applyDeckAccentToElement,
  clampAccentForDarkBase,
  contrastRatio,
  extractAccentFromRgbaBuffer,
  getDeckAccentCssVars,
  rgbToHsl,
} from '../src/ui/theme/ColorContrast';

const ROOT = process.cwd();

function angularHueDiffDeg(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

// ============================================================================
// TEST 1: WCAG 2.1 AA Matrix across 50 Extreme RGB Palettes
// ============================================================================

function testWcagContrastMatrix(): {
  indigoRawContrast: number;
  indigoClampedHex: string;
  indigoClampedContrast: number;
  indigoHueDeltaDeg: number;
  neutralContrast: number;
} {
  const extremePalettes: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0],
    [1, 1, 1],
    [10, 10, 12],
    [45, 30, 140], // Dark Indigo (raw ~1.58:1)
    [20, 5, 5],
    [10, 35, 20],
    [255, 255, 0],
    [128, 128, 128],
    [255, 255, 255],
    [240, 240, 245],
    [30, 30, 30],
    [80, 0, 0],
    [0, 80, 0],
    [0, 0, 80],
    [0, 0, 255],
    [255, 0, 0],
    [0, 255, 0],
    [0, 255, 255],
    [255, 0, 255],
    [25, 0, 60],
    [60, 0, 30],
    [5, 25, 55],
    [15, 45, 10],
    [55, 35, 5],
    [70, 20, 90],
    [110, 15, 45],
    [15, 95, 110],
    [12, 18, 95],
    [95, 12, 18],
    [18, 95, 12],
    [140, 140, 140],
    [200, 195, 198],
    [64, 62, 66],
    [255, 120, 0],
    [255, 20, 147],
    [75, 0, 130],
    [0, 51, 102],
    [102, 51, 0],
    [51, 102, 0],
    [32, 64, 128],
    [128, 32, 64],
    [64, 128, 32],
    [180, 220, 255],
    [255, 180, 220],
    [220, 255, 180],
    [190, 90, 25],
    [25, 90, 190],
    [90, 25, 190],
    [40, 8, 88],
    [88, 8, 40],
  ];

  assert.equal(extremePalettes.length, 50, 'Matrix must test exactly 50 extreme RGB palettes');

  for (let i = 0; i < extremePalettes.length; i++) {
    const rgb = extremePalettes[i]!;
    const res = clampAccentForDarkBase(rgb);
    const actualRatio = contrastRatio([res.rgb.r, res.rgb.g, res.rgb.b], BASE_BG_RGB);
    assert.ok(
      actualRatio >= 4.5,
      `Palette #${i} RGB(${rgb.join(',')}) -> ${res.hex} failed WCAG AA: ${actualRatio.toFixed(3)}:1`
    );
    assert.ok(
      res.contrastRatio >= 4.5,
      `Palette #${i} reported contrastRatio < 4.5: ${res.contrastRatio}`
    );
    assert.ok(
      res.onAccentHex === '#0A0A0C' || res.onAccentHex === '#FFFFFF',
      `Invalid onAccentHex: ${res.onAccentHex}`
    );
    assert.ok(res.dimRgba.startsWith('rgba(') && res.glowRgba.startsWith('rgba('));
  }

  // Dark Indigo RGB(45, 30, 140) detailed verification
  const indigoRgb: readonly [number, number, number] = [45, 30, 140];
  const indigoRawContrast = contrastRatio(indigoRgb, BASE_BG_RGB);
  assert.ok(
    indigoRawContrast < 1.6,
    `Expected raw Dark Indigo contrast < 1.6, got ${indigoRawContrast.toFixed(3)}`
  );

  const indigoClamped = clampAccentForDarkBase(indigoRgb, 'user_photo');
  assert.equal(indigoClamped.clampedForWCAG, true, 'Dark Indigo must set clampedForWCAG = true');
  assert.equal(indigoClamped.isNeutralFallback, false, 'Dark Indigo is chromatic, not neutral');
  assert.ok(
    indigoClamped.contrastRatio >= 4.5,
    `Dark Indigo clamped contrast must be >= 4.5, got ${indigoClamped.contrastRatio.toFixed(3)}`
  );

  const [hueIn] = rgbToHsl(indigoRgb[0], indigoRgb[1], indigoRgb[2]);
  const [hueOut] = rgbToHsl(indigoClamped.rgb.r, indigoClamped.rgb.g, indigoClamped.rgb.b);
  const indigoHueDeltaDeg = angularHueDiffDeg(hueOut, hueIn);
  assert.ok(
    indigoHueDeltaDeg < 6,
    `Dark Indigo hue drift too large: ${indigoHueDeltaDeg.toFixed(2)} deg (limit < 6 deg)`
  );

  // Neutral gray RGB(128, 128, 128) -> #E4E4E8 (15.60:1)
  const grayRes = clampAccentForDarkBase([128, 128, 128]);
  assert.equal(grayRes.isNeutralFallback, true);
  assert.equal(grayRes.clampedForWCAG, false);
  assert.equal(grayRes.hex, '#E4E4E8');
  assert.ok(grayRes.contrastRatio >= 15.5, `Expected neutral contrast >= 15.5, got ${grayRes.contrastRatio}`);
  assert.equal(grayRes.onAccentHex, '#0A0A0C');

  // CSS variable binding check
  const cssVarsA = getDeckAccentCssVars('A', indigoClamped);
  assert.equal(cssVarsA['--deck-a-accent'], indigoClamped.hex);
  assert.equal(cssVarsA['--deck-a-accent-dim'], indigoClamped.dimRgba);
  assert.equal(cssVarsA['--deck-a-accent-glow'], indigoClamped.glowRgba);
  assert.equal(cssVarsA['--deck-a-on-accent'], indigoClamped.onAccentHex);

  const applied = new Map<string, string>();
  applyDeckAccentToElement(
    { style: { setProperty: (k, v) => { applied.set(k, v); } } },
    'B',
    grayRes
  );
  assert.equal(applied.get('--deck-b-accent'), '#E4E4E8');
  assert.equal(applied.get('--deck-b-on-accent'), '#0A0A0C');

  const neutralExact = contrastRatio(FALLBACK_NEUTRAL_RGB, BASE_BG_RGB);
  assert.ok(neutralExact >= 15.55 && neutralExact <= 15.65);

  return {
    indigoRawContrast,
    indigoClampedHex: indigoClamped.hex,
    indigoClampedContrast: indigoClamped.contrastRatio,
    indigoHueDeltaDeg,
    neutralContrast: neutralExact,
  };
}

// ============================================================================
// TEST 2: 4-Bit Pixel Quantization (Transparent PNG, Monochrome, Empty/Black)
// ============================================================================

function testRgbaQuantization(): {
  transparentPngHex: string;
  transparentPngContrast: number;
  crimsonHueDeltaDeg: number;
} {
  const w = 200;
  const h = 200;
  const total = w * h;

  // Case A: 90% transparent (alpha = 0, noisy neon green RGB underneath) + 10% dark crimson RGB(110, 15, 45)
  const pngBuf = new Uint8ClampedArray(total * 4);
  const opaqueCount = Math.floor(total * 0.1);
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    if (i < opaqueCount) {
      pngBuf[off] = 110;
      pngBuf[off + 1] = 15;
      pngBuf[off + 2] = 45;
      pngBuf[off + 3] = 255;
    } else {
      // Distracting fully transparent background pixels MUST be completely ignored
      pngBuf[off] = 0;
      pngBuf[off + 1] = 255;
      pngBuf[off + 2] = 0;
      pngBuf[off + 3] = 0;
    }
  }

  const crimsonRes = extractAccentFromRgbaBuffer(pngBuf, w, h, 'user_photo');
  assert.equal(crimsonRes.isNeutralFallback, false, 'Opaque dark crimson must NOT fall back to gray');
  assert.equal(crimsonRes.clampedForWCAG, true, 'Dark crimson must be lifted for WCAG AA');
  assert.ok(
    crimsonRes.contrastRatio >= 4.5,
    `Transparent PNG crimson accent contrast < 4.5: ${crimsonRes.contrastRatio.toFixed(3)}`
  );
  const [targetHue] = rgbToHsl(110, 15, 45);
  const [actualHue] = rgbToHsl(crimsonRes.rgb.r, crimsonRes.rgb.g, crimsonRes.rgb.b);
  const crimsonHueDeltaDeg = angularHueDiffDeg(actualHue, targetHue);
  assert.ok(
    crimsonHueDeltaDeg < 12,
    `Transparent PNG should isolate crimson hue, got delta ${crimsonHueDeltaDeg.toFixed(2)} deg`
  );

  // Case B: Completely gray 200x200 buffer -> #E4E4E8 (15.60:1)
  const grayBuf = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    grayBuf[off] = 128;
    grayBuf[off + 1] = 128;
    grayBuf[off + 2] = 128;
    grayBuf[off + 3] = 255;
  }
  const grayRes = extractAccentFromRgbaBuffer(grayBuf, w, h);
  assert.equal(grayRes.hex, '#E4E4E8');
  assert.equal(grayRes.isNeutralFallback, true);
  assert.ok(grayRes.contrastRatio >= 15.5);

  // Case C: 100% transparent buffer -> #E4E4E8 (0 NaN, 0 exceptions)
  const emptyTransparent = new Uint8ClampedArray(total * 4);
  const transRes = extractAccentFromRgbaBuffer(emptyTransparent, w, h);
  assert.equal(transRes.hex, '#E4E4E8');
  assert.equal(transRes.isNeutralFallback, true);
  assert.ok(Number.isFinite(transRes.contrastRatio));

  // Case D: 100% black buffer -> #E4E4E8 (0 NaN, 0 exceptions)
  const blackBuf = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    blackBuf[i * 4 + 3] = 255;
  }
  const blackRes = extractAccentFromRgbaBuffer(blackBuf, w, h);
  assert.equal(blackRes.hex, '#E4E4E8');
  assert.equal(blackRes.isNeutralFallback, true);

  return {
    transparentPngHex: crimsonRes.hex,
    transparentPngContrast: crimsonRes.contrastRatio,
    crimsonHueDeltaDeg,
  };
}

// ============================================================================
// TEST 3: JogArtworkService + Xcode UUID Rotation + Zero Bitmap Leaks
// ============================================================================

interface SimulatedIosStorageHarness {
  adapter: NativeStorageAdapter;
  rotateSandboxUuid: (nextUuid: string) => void;
  deleteStoredFile: (relPath: string) => void;
  getFetchUrls: () => readonly string[];
  getStoredPaths: () => readonly string[];
}

function createSimulatedIosStorage(): SimulatedIosStorageHarness {
  let sandboxUuid = 'XCODE-UUID-1111-AAAA';
  const files = new Map<string, Blob>();
  const prefs = new Map<string, string>();
  const fetchUrls: string[] = [];

  const adapter: NativeStorageAdapter = {
    isNativePlatform: () => true,
    async getFileUri(relativePath: RelativeMediaPath): Promise<string> {
      return `file:///var/mobile/Containers/Data/Application/${sandboxUuid}/Documents/${relativePath}`;
    },
    convertFileSrc(fileUri: string): string {
      const stripped = fileUri.replace(/^file:\/\//, '');
      return `capacitor://localhost/_capacitor_file_${stripped}`;
    },
    async fetchUrl(url: string): Promise<Response> {
      fetchUrls.push(url);
      const expectedPrefix = `capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/${sandboxUuid}/Documents/`;
      if (!url.startsWith(expectedPrefix)) {
        return new Response(null, { status: 404 });
      }
      const rel = url.slice(expectedPrefix.length);
      const blob = files.get(rel);
      if (!blob) {
        return new Response(null, { status: 404 });
      }
      return new Response(blob, { status: 200 });
    },
    async writeBinaryBlob(relativePath: RelativeMediaPath, blob: Blob): Promise<void> {
      files.set(relativePath, blob);
    },
    async writeUtf8Text(relativePath: RelativeMediaPath, text: string): Promise<void> {
      files.set(relativePath, new Blob([text], { type: 'application/json' }));
    },
    async listDirectory(relativeDir: RelativeMediaPath): Promise<readonly string[]> {
      const prefix = `${relativeDir}/`;
      const names: string[] = [];
      for (const k of files.keys()) {
        if (k.startsWith(prefix)) {
          const rest = k.slice(prefix.length);
          if (!rest.includes('/')) names.push(rest);
        }
      }
      return names;
    },
    async deleteFile(relativePath: RelativeMediaPath): Promise<void> {
      files.delete(relativePath);
    },
    async getPreference(key: string): Promise<string | null> {
      return prefs.get(key) ?? null;
    },
    async setPreference(key: string, value: string): Promise<void> {
      prefs.set(key, value);
    },
    async removePreference(key: string): Promise<void> {
      prefs.delete(key);
    },
  };

  return {
    adapter,
    rotateSandboxUuid: (nextUuid: string) => {
      sandboxUuid = nextUuid;
    },
    deleteStoredFile: (relPath: string) => {
      files.delete(relPath);
    },
    getFetchUrls: () => fetchUrls,
    getStoredPaths: () => Array.from(files.keys()),
  };
}

function createSolidSampleRgba(
  r: number,
  g: number,
  b: number,
  edge = 64
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const rgba = new Uint8ClampedArray(edge * edge * 4);
  for (let i = 0; i < edge * edge; i++) {
    const off = i * 4;
    rgba[off] = r;
    rgba[off + 1] = g;
    rgba[off + 2] = b;
    rgba[off + 3] = 255;
  }
  return { rgba, width: edge, height: edge };
}

function createTrackedDecoderAdapter(options?: {
  sampleRgb?: readonly [number, number, number];
  failOnRenderSquare?: boolean;
}): {
  adapter: JogImageDecoderAdapter;
  stats: {
    sourceCreated: number;
    sourceClosed: number;
    outputCreated: number;
    outputClosed: number;
  };
} {
  const stats = {
    sourceCreated: 0,
    sourceClosed: 0,
    outputCreated: 0,
    outputClosed: 0,
  };
  const rgb = options?.sampleRgb ?? [45, 30, 140];

  const makeBitmap = (width: number, height: number, kind: 'source' | 'output'): CanvasArtworkLike => {
    if (kind === 'source') stats.sourceCreated += 1;
    else stats.outputCreated += 1;
    let closed = false;
    return {
      width,
      height,
      close: () => {
        if (closed) return;
        closed = true;
        if (kind === 'source') stats.sourceClosed += 1;
        else stats.outputClosed += 1;
      },
    };
  };

  const adapter: JogImageDecoderAdapter = {
    async decodeBlobToBitmap(blob: Blob): Promise<CanvasArtworkLike> {
      const textTag = await blob.text();
      if (textTag.includes('NORMALIZED_512')) {
        return makeBitmap(512, 512, 'output');
      }
      return makeBitmap(1600, 1200, 'source');
    },
    async extractSampleRgba() {
      return createSolidSampleRgba(rgb[0], rgb[1], rgb[2], 64);
    },
    async renderSquareCover(_source, targetEdge) {
      if (options?.failOnRenderSquare) {
        throw new Error('Simulated GPU render failure');
      }
      const bitmap = makeBitmap(targetEdge, targetEdge, 'output');
      const blob = new Blob([`NORMALIZED_512_${targetEdge}`], { type: 'image/jpeg' });
      return { bitmap, blob, mimeType: 'image/jpeg' };
    },
  };

  return { adapter, stats };
}

async function testArtworkServiceAndXcodeUuidRotation(): Promise<{
  sourceCreated: number;
  sourceClosed: number;
  errorSourceClosed: number;
}> {
  const ios = createSimulatedIosStorage();
  const fileStore = new NativeFileStore({ adapter: ios.adapter });
  const decoder = createTrackedDecoderAdapter({ sampleRgb: [45, 30, 140] });

  const service = new JogArtworkService({
    fileStore,
    imageDecoder: decoder.adapter,
    nowMs: () => 1_700_000_000_000,
  });

  // 1. Import user photo onto Deck A
  const rawUpload = new Blob(['FAKE_JPEG_CAMERA_ROLL_BYTES'], { type: 'image/jpeg' });
  const imported = await service.importDeckArtworkFromBlob('A', rawUpload);

  assert.equal(imported.fallbackToCreatorPrint, false);
  assert.ok(imported.record !== null, 'Import must return StoredArtworkRecord');
  assert.ok(
    imported.record.relativePath.startsWith('artwork/deck_a_'),
    `Expected relative path under artwork/deck_a_, got ${imported.record.relativePath}`
  );
  assert.equal(isValidRelativeMediaPath(imported.record.relativePath), true);
  assert.ok(imported.bitmap !== null);
  assert.equal(imported.bitmap.width, JOG_ARTWORK_TARGET_EDGE);
  assert.equal(imported.bitmap.height, JOG_ARTWORK_TARGET_EDGE);
  assert.ok(imported.accent.contrastRatio >= 4.5);
  assert.equal(decoder.stats.sourceCreated, 1);
  assert.equal(
    decoder.stats.sourceClosed,
    1,
    'Temporary decoded source ImageBitmap must be closed immediately in finally'
  );
  imported.bitmap.close();
  assert.equal(decoder.stats.outputClosed, 1);

  // 2. Simulate Xcode rebuild -> iOS container UUID changes from UUID-1 to UUID-2
  ios.rotateSandboxUuid('XCODE-UUID-2222-BBBB');
  const reloaded = await service.loadPersistedDeckArtwork('A');
  assert.equal(reloaded.fallbackToCreatorPrint, false, 'Reload after UUID rotation must succeed');
  assert.ok(reloaded.bitmap !== null);
  assert.equal(reloaded.bitmap.width, 512);
  assert.ok(reloaded.accent.contrastRatio >= 4.5);
  assert.ok(
    ios.getFetchUrls().some((u) => u.includes('XCODE-UUID-2222-BBBB')),
    'Reload must resolve fresh capacitor:// URL with rotated Xcode UUID'
  );
  reloaded.bitmap.close();

  // 3. Simulate missing/corrupt file -> graceful CREATOR_PRINT fallback (0 throw)
  ios.deleteStoredFile(imported.record.relativePath);
  const missingFallback = await service.loadPersistedDeckArtwork('A');
  assert.equal(missingFallback.fallbackToCreatorPrint, true);
  assert.equal(missingFallback.bitmap, null);
  assert.equal(missingFallback.record, null);
  assert.equal(missingFallback.accent.hex, '#E4E4E8');

  // 4. Reset to CREATOR_PRINT explicitly
  const reset = await service.resetDeckArtworkToCreatorPrint('A');
  assert.equal(reset.fallbackToCreatorPrint, true);
  assert.equal(reset.bitmap, null);
  assert.equal(reset.accent.hex, CREATOR_PRINT_DEFAULT_ACCENT.hex);

  // 5. Decode/render failure MUST STILL close temporary sourceBitmap in finally (0 GPU leak)
  const failingDecoder = createTrackedDecoderAdapter({ failOnRenderSquare: true });
  const failingService = new JogArtworkService({
    fileStore,
    imageDecoder: failingDecoder.adapter,
  });
  await assert.rejects(
    () => failingService.importDeckArtworkFromBlob('B', rawUpload),
    /Simulated GPU render failure/
  );
  assert.equal(failingDecoder.stats.sourceCreated, 1);
  assert.equal(
    failingDecoder.stats.sourceClosed,
    1,
    'sourceBitmap MUST be closed in finally even when square rendering throws'
  );

  return {
    sourceCreated: decoder.stats.sourceCreated,
    sourceClosed: decoder.stats.sourceClosed,
    errorSourceClosed: failingDecoder.stats.sourceClosed,
  };
}

// ============================================================================
// TEST 4: JogSkinPackManifest Validation & Pack Registry
// ============================================================================

async function testSkinPackManifestAndRegistry(): Promise<{
  rejectedBadManifests: number;
  appliedPackAccentHex: string;
  appliedPackAccentContrast: number;
}> {
  const ios = createSimulatedIosStorage();
  const fileStore = new NativeFileStore({ adapter: ios.adapter });
  const decoder = createTrackedDecoderAdapter({ sampleRgb: [15, 95, 110] });
  const service = new JogArtworkService({
    fileStore,
    imageDecoder: decoder.adapter,
    nowMs: () => 1_700_000_123_000,
  });

  // Valid pack with 2 skins (one with dark overrideAccentHex #2D1E8C = RGB(45, 30, 140))
  const validRawManifest = {
    schemaVersion: 1,
    packId: 'obsidian_vault_01',
    name: 'Obsidian Vault Vol. 1',
    author: 'ARTSS Studio',
    tier: 'creator',
    skins: [
      {
        id: 'indigo_plate',
        label: 'Indigo Plate',
        relativePath: 'plates/indigo.jpg',
        overrideAccentHex: '#2D1E8C',
      },
      {
        id: 'slate_vinyl',
        label: 'Slate Vinyl',
        relativePath: 'plates/slate.jpg',
      },
    ],
  };

  const validated = validateJogSkinPackManifest(validRawManifest);
  assert.equal(validated.packId, 'obsidian_vault_01');
  assert.equal(validated.skins.length, 2);

  const assets = new Map<string, Blob>([
    ['plates/indigo.jpg', new Blob(['INDIGO_SKIN_BYTES'], { type: 'image/jpeg' })],
    ['plates/slate.jpg', new Blob(['SLATE_SKIN_BYTES'], { type: 'image/jpeg' })],
  ]);

  await service.registerSkinPack(validRawManifest, assets);

  const installed = await service.listInstalledSkinPacks();
  assert.equal(installed.length, 1);
  assert.equal(installed[0]?.packId, 'obsidian_vault_01');
  assert.ok(
    ios.getStoredPaths().includes(asRelativeMediaPath('skins/obsidian_vault_01/plates/indigo.jpg')),
    'Skin assets must be stored under skins/<packId>/...'
  );
  assert.ok(
    ios.getStoredPaths().includes(asRelativeMediaPath('skins/obsidian_vault_01/manifest.json')),
    'Pack manifest must be persisted under skins/<packId>/manifest.json'
  );

  // Apply skin onto Deck B -> dark overrideAccentHex #2D1E8C MUST be WCAG-clamped to >= 4.5:1
  const applied = await service.applySkinFromPack('B', 'obsidian_vault_01', 'indigo_plate');
  assert.equal(applied.fallbackToCreatorPrint, false);
  assert.ok(applied.bitmap !== null);
  assert.equal(applied.accent.clampedForWCAG, true);
  assert.ok(
    applied.accent.contrastRatio >= 4.5,
    `Skin pack overrideAccentHex must be WCAG-clamped >= 4.5, got ${applied.accent.contrastRatio}`
  );
  assert.equal(applied.record?.mode, 'skin_pack');
  assert.equal(applied.record?.packId, 'obsidian_vault_01');
  assert.equal(applied.record?.skinId, 'indigo_plate');
  applied.bitmap.close();

  // Malicious / malformed manifests MUST all be rejected
  const badManifests: readonly unknown[] = [
    null,
    { ...validRawManifest, schemaVersion: 2 },
    { ...validRawManifest, packId: '../escape' },
    { ...validRawManifest, packId: 'UPPER_BAD' },
    { ...validRawManifest, tier: 'admin' },
    { ...validRawManifest, skins: [] },
    {
      ...validRawManifest,
      skins: [{ id: 'a', label: 'A', relativePath: '../evil.png' }],
    },
    {
      ...validRawManifest,
      skins: [{ id: 'a', label: 'A', relativePath: 'file:///var/mobile/evil.png' }],
    },
    {
      ...validRawManifest,
      skins: [{ id: 'a', label: 'A', relativePath: 'https://evil.example/a.png' }],
    },
    {
      ...validRawManifest,
      skins: [{ id: 'a', label: 'A', relativePath: 'ok.jpg', overrideAccentHex: 'not-a-color' }],
    },
  ];

  let rejectedBadManifests = 0;
  for (let i = 0; i < badManifests.length; i++) {
    assert.throws(
      () => validateJogSkinPackManifest(badManifests[i]),
      `Bad manifest #${i} must be rejected`
    );
    rejectedBadManifests += 1;
  }

  return {
    rejectedBadManifests,
    appliedPackAccentHex: applied.accent.hex,
    appliedPackAccentContrast: applied.accent.contrastRatio,
  };
}

// ============================================================================
// TEST 5: Static Audit of CSS & Step 10 TypeScript Modules
// ============================================================================

function testStaticAuditStep10(): void {
  const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/obsidianTokens.css'), 'utf8');
  const layoutCss = fs.readFileSync(path.join(ROOT, 'src/styles/obsidianLayout.css'), 'utf8');
  const allCss = `${tokensCss}\n${layoutCss}`;

  // Required monochrome obsidian + safe-area markers
  assert.ok(tokensCss.includes('#0A0A0C'), 'obsidianTokens.css must define #0A0A0C base');
  assert.ok(tokensCss.includes('env(safe-area-inset-top'), 'obsidianTokens.css must include safe-area-inset-top');
  assert.ok(tokensCss.includes('env(safe-area-inset-bottom'), 'obsidianTokens.css must include safe-area-inset-bottom');
  assert.ok(layoutCss.includes('100dvh'), 'obsidianLayout.css must use 100dvh');

  const forbiddenCssTokens = [
    'backdrop-filter',
    'tokyo-cyber',
    'pure-white',
    'miami-sunset',
    'acid-emerald',
    'crimson-ruby',
    'data-skin',
  ];
  for (const token of forbiddenCssTokens) {
    assert.ok(!allCss.includes(token), `Forbidden CSS token "${token}" found in Step 10 stylesheets`);
  }

  const tsFiles = [
    'src/ui/theme/ColorContrast.ts',
    'src/services/JogArtworkService.ts',
  ];
  const forbiddenAnyOrTodoRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|\/\/\s*TODO\b/;

  for (const rel of tsFiles) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.ok(!forbiddenAnyOrTodoRe.test(raw), `Forbidden any/@ts-ignore/TODO in ${rel}`);
    assert.ok(!/\bindexedDB\b/i.test(codeOnly), `Forbidden IndexedDB reference in ${rel}`);
    assert.ok(!/\.readFile\s*\(/.test(codeOnly), `Forbidden Filesystem.readFile() Base64 in ${rel}`);
    assert.ok(!/file:\/\//.test(codeOnly), `Forbidden file:// URI in ${rel}`);
  }

  // ColorContrast.ts must be 100% pure zero-DOM math
  const ccCode = fs
    .readFileSync(path.join(ROOT, 'src/ui/theme/ColorContrast.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/\b(window|document)\b/.test(ccCode), 'ColorContrast.ts must have 0 DOM dependencies');
}

async function main(): Promise<void> {
  const wcag = testWcagContrastMatrix();
  const quant = testRgbaQuantization();
  const artwork = await testArtworkServiceAndXcodeUuidRotation();
  const packs = await testSkinPackManifestAndRegistry();
  testStaticAuditStep10();

  console.log(
    `  [WCAG-INDIGO] raw=${wcag.indigoRawContrast.toFixed(2)}:1 -> clamped=${wcag.indigoClampedHex} (${wcag.indigoClampedContrast.toFixed(2)}:1, hueDelta=${wcag.indigoHueDeltaDeg.toFixed(2)}deg)`
  );
  console.log(
    `  [WCAG-NEUTRAL] #E4E4E8=${wcag.neutralContrast.toFixed(2)}:1 | [PNG-90%-ALPHA] crimson=${quant.transparentPngHex} (${quant.transparentPngContrast.toFixed(2)}:1, hueDelta=${quant.crimsonHueDeltaDeg.toFixed(2)}deg)`
  );
  console.log(
    `  [ARTWORK+PACKS] sourceClosed=${artwork.sourceClosed}/${artwork.sourceCreated} errorClosed=${artwork.errorSourceClosed}/1 | packAccent=${packs.appliedPackAccentHex} (${packs.appliedPackAccentContrast.toFixed(2)}:1) rejectedManifests=${packs.rejectedBadManifests}/10`
  );
  console.log('ALL_STEP20_10_THEME_ARTWORK_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

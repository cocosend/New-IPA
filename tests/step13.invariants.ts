import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_ARTWORK_SCAN_BYTES,
  SKIN_JPEG_MIME,
  computeCenterSquareCrop,
  estimateSkinVramMb,
  extractEmbeddedArtworkBytes,
  extractRestrainedAccentRgb,
  getSkinResolutionForTier,
  isAutoMixCriticalWindow,
} from '../src/ui/skins/jogSkinFormat';
import {
  JogSkinManager,
  registerNativeSkinStore,
  type JogSkinStoreBackend,
} from '../src/ui/skins/JogSkinManager';
import type {
  JogSkinCacheMeta,
  JogSkinCacheRecord,
  NativeSkinStoreAdapter,
} from '../src/ui/skins/jogSkinTypes';
import {
  processSkinDecodeJob,
  type SkinBitmapCreateOptions,
  type SkinCanvas2DContextLike,
  type SkinCanvasGradientLike,
  type SkinCanvasRuntime,
  type SkinCanvasSurfaceLike,
  type SkinImageBitmapLike,
} from '../src/workers/skin.worker';
import { VisualPhysicsEngine } from '../src/ui/VisualPhysics';

function makeSyntheticJpeg(len = 64): Uint8Array {
  const bytes = new Uint8Array(len);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < len - 2; i++) bytes[i] = (i * 17) & 0xff;
  bytes[len - 2] = 0xff;
  bytes[len - 1] = 0xd9;
  return bytes;
}

function makeSyntheticPng(len = 64): Uint8Array {
  const bytes = new Uint8Array(len);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  for (let i = 8; i < len; i++) bytes[i] = (i * 13) & 0xff;
  return bytes;
}

function writeU32BE(arr: Uint8Array, off: number, val: number): void {
  arr[off] = (val >>> 24) & 0xff;
  arr[off + 1] = (val >>> 16) & 0xff;
  arr[off + 2] = (val >>> 8) & 0xff;
  arr[off + 3] = val & 0xff;
}

function writeSynchsafe(arr: Uint8Array, off: number, val: number): void {
  arr[off] = (val >>> 21) & 0x7f;
  arr[off + 1] = (val >>> 14) & 0x7f;
  arr[off + 2] = (val >>> 7) & 0x7f;
  arr[off + 3] = val & 0x7f;
}

function buildId3v2Apic(versionMajor: 3 | 4, img: Uint8Array, mime = 'image/jpeg'): Uint8Array {
  const mimeBytes = new TextEncoder().encode(mime);
  // encoding(1) + mime + NUL(1) + picType(1=front cover 3) + desc("") + NUL(1) + img
  const payloadLen = 1 + mimeBytes.length + 1 + 1 + 1 + img.length;
  const totalLen = 10 + 10 + payloadLen;
  const out = new Uint8Array(totalLen);
  out.set([0x49, 0x44, 0x33, versionMajor, 0x00, 0x00], 0); // ID3
  writeSynchsafe(out, 6, 10 + payloadLen);

  // APIC frame header
  out.set([0x41, 0x50, 0x49, 0x43], 10);
  if (versionMajor === 4) {
    writeSynchsafe(out, 14, payloadLen);
  } else {
    writeU32BE(out, 14, payloadLen);
  }
  out[18] = 0;
  out[19] = 0;

  let p = 20;
  out[p++] = 0x00; // ISO-8859-1
  out.set(mimeBytes, p);
  p += mimeBytes.length;
  out[p++] = 0x00;
  out[p++] = 0x03; // Front cover
  out[p++] = 0x00; // Empty description
  out.set(img, p);
  return out;
}

function buildMp4Covr(img: Uint8Array, typeIndicator: 13 | 14): Uint8Array {
  const dataBoxLen = 16 + img.length;
  const covrLen = 8 + dataBoxLen;
  const ilstLen = 8 + covrLen;
  const metaLen = 12 + ilstLen; // FullBox (+4)
  const udtaLen = 8 + metaLen;
  const moovLen = 8 + udtaLen;
  const ftypLen = 16;
  const out = new Uint8Array(ftypLen + moovLen);
  const enc = new TextEncoder();

  // ftyp
  writeU32BE(out, 0, ftypLen);
  out.set(enc.encode('ftyp'), 4);
  out.set(enc.encode('M4A '), 8);

  let p = ftypLen;
  writeU32BE(out, p, moovLen);
  out.set(enc.encode('moov'), p + 4);
  p += 8;

  writeU32BE(out, p, udtaLen);
  out.set(enc.encode('udta'), p + 4);
  p += 8;

  writeU32BE(out, p, metaLen);
  out.set(enc.encode('meta'), p + 4);
  p += 12; // version/flags

  writeU32BE(out, p, ilstLen);
  out.set(enc.encode('ilst'), p + 4);
  p += 8;

  writeU32BE(out, p, covrLen);
  out.set(enc.encode('covr'), p + 4);
  p += 8;

  writeU32BE(out, p, dataBoxLen);
  out.set(enc.encode('data'), p + 4);
  writeU32BE(out, p + 8, typeIndicator);
  writeU32BE(out, p + 12, 0);
  out.set(img, p + 16);
  return out;
}

function buildFlacPicture(img: Uint8Array, mime = 'image/jpeg'): Uint8Array {
  const mimeBytes = new TextEncoder().encode(mime);
  const blockLen = 4 + 4 + mimeBytes.length + 4 + 0 + 16 + 4 + img.length;
  const out = new Uint8Array(4 + 4 + blockLen);
  out.set([0x66, 0x4c, 0x61, 0x43], 0); // fLaC
  out[4] = 0x80 | 6; // isLast + METADATA_BLOCK_PICTURE (6)
  out[5] = (blockLen >>> 16) & 0xff;
  out[6] = (blockLen >>> 8) & 0xff;
  out[7] = blockLen & 0xff;

  let p = 8;
  writeU32BE(out, p, 3); // Front cover
  p += 4;
  writeU32BE(out, p, mimeBytes.length);
  p += 4;
  out.set(mimeBytes, p);
  p += mimeBytes.length;
  writeU32BE(out, p, 0); // descLen
  p += 4;
  p += 16; // width/height/depth/colors
  writeU32BE(out, p, img.length);
  p += 4;
  out.set(img, p);
  return out;
}

interface FakeCanvasSpy {
  widthHistory: number[];
  heightHistory: number[];
  finalWidth: number;
  finalHeight: number;
  rawClosed: number;
  createdBitmapOptions: Array<SkinBitmapCreateOptions | undefined>;
  convertMimeTypes: string[];
  fallbackCanvasCreateCount: number;
  activeBitmaps: Set<SkinImageBitmapLike>;
  allBitmapsClosed: number;
  drawCalls: Array<{ sx: number; sy: number; sw: number; sh: number; dw: number; dh: number }>;
}

function createFakeRuntime(opts?: {
  srcWidth?: number;
  srcHeight?: number;
  returnNullTransfer?: boolean;
  failExifOption?: boolean;
  wrongBlobType?: string;
}): { runtime: SkinCanvasRuntime; spy: FakeCanvasSpy } {
  const spy: FakeCanvasSpy = {
    widthHistory: [],
    heightHistory: [],
    finalWidth: -1,
    finalHeight: -1,
    rawClosed: 0,
    createdBitmapOptions: [],
    convertMimeTypes: [],
    fallbackCanvasCreateCount: 0,
    activeBitmaps: new Set<SkinImageBitmapLike>(),
    allBitmapsClosed: 0,
    drawCalls: [],
  };

  const makeGrad = (): SkinCanvasGradientLike => ({
    addColorStop: () => {},
  });

  const makeBitmap = (w: number, h: number, isRaw: boolean): SkinImageBitmapLike => {
    let closed = false;
    const bm: SkinImageBitmapLike = {
      width: w,
      height: h,
      close() {
        if (closed) return;
        closed = true;
        if (isRaw) spy.rawClosed++;
        spy.allBitmapsClosed++;
        spy.activeBitmaps.delete(bm);
      },
    };
    spy.activeBitmaps.add(bm);
    return bm;
  };

  const ctx: SkinCanvas2DContextLike = {
    fillStyle: '#0b0d10',
    strokeStyle: '#ffffff',
    lineWidth: 1,
    globalAlpha: 1,
    fillRect: () => {},
    drawImage: (_img, sx, sy, sw, sh, _dx, _dy, dw, dh) => {
      spy.drawCalls.push({ sx, sy, sw, sh, dw, dh });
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
      // Bright neon red-cyan mix to prove restrained Obsidian clamping
      const data = new Uint8ClampedArray(sw * sh * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 255;
        data[i + 1] = 0;
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
      return { data, width: sw, height: sh };
    },
  };

  const runtime: SkinCanvasRuntime = {
    acquireCanvas(size: number): SkinCanvasSurfaceLike {
      let _w = size;
      let _h = size;
      const surface: SkinCanvasSurfaceLike = {
        get width() {
          return _w;
        },
        set width(v: number) {
          _w = v;
          spy.widthHistory.push(v);
          spy.finalWidth = v;
        },
        get height() {
          return _h;
        },
        set height(v: number) {
          _h = v;
          spy.heightHistory.push(v);
          spy.finalHeight = v;
        },
        getContext: (type: '2d') => (type === '2d' ? ctx : null),
        transferToImageBitmap: () => {
          if (opts?.returnNullTransfer) return null;
          return makeBitmap(_w, _h, false);
        },
        convertToBlob: async (o: { type: string; quality: number }) => {
          spy.convertMimeTypes.push(o.type);
          const payload = makeSyntheticJpeg(256);
          return new Blob([payload], { type: opts?.wrongBlobType ?? o.type });
        },
      };
      return surface;
    },
    async createImageBitmapFromBlob(
      _blob: Blob,
      options?: SkinBitmapCreateOptions
    ): Promise<SkinImageBitmapLike> {
      spy.createdBitmapOptions.push(options);
      if (opts?.failExifOption && options?.imageOrientation) {
        throw new Error('imageOrientation unsupported');
      }
      return makeBitmap(opts?.srcWidth ?? 4032, opts?.srcHeight ?? 3024, true);
    },
    async createImageBitmapFromCanvas(canvas: SkinCanvasSurfaceLike): Promise<SkinImageBitmapLike> {
      spy.fallbackCanvasCreateCount++;
      return makeBitmap(canvas.width, canvas.height, false);
    },
  };

  return { runtime, spy };
}

class SpyQuotaStore implements JogSkinStoreBackend {
  public readonly kind = 'indexeddb' as const;
  public readonly map = new Map<string, JogSkinCacheRecord>();
  public blobWritesDetected = 0;
  public evictedIds: string[] = [];
  private maxEntries: number;

  constructor(maxEntries = 100) {
    this.maxEntries = maxEntries;
  }

  public async put(record: JogSkinCacheRecord): Promise<void> {
    if (!(record.jpegBuffer instanceof ArrayBuffer)) {
      this.blobWritesDetected++;
      throw new TypeError('Non-ArrayBuffer write detected');
    }
    if (!this.map.has(record.id) && this.map.size >= this.maxEntries) {
      const err = new Error('Quota exceeded');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(record.id, { ...record, jpegBuffer: record.jpegBuffer.slice(0) });
  }

  public async get(id: string): Promise<JogSkinCacheRecord | null> {
    const rec = this.map.get(id);
    if (!rec) return null;
    return { ...rec, jpegBuffer: rec.jpegBuffer.slice(0) };
  }

  public async delete(id: string): Promise<void> {
    if (this.map.delete(id)) {
      this.evictedIds.push(id);
    }
  }

  public async listMeta(): Promise<JogSkinCacheMeta[]> {
    return Array.from(this.map.values()).map((r) => ({
      id: r.id,
      sourceType: r.sourceType,
      presetId: r.presetId,
      byteLength: r.byteLength,
      resolution: r.resolution,
      accentRgb: r.accentRgb,
      updatedAt: r.updatedAt,
    }));
  }
}

async function flushAsyncTicks(count = 6): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

async function main(): Promise<void> {
  // -------------------------------------------------------------------------
  // 1. Center-square crop & PerformanceGuard tier resolution + VRAM estimate
  // -------------------------------------------------------------------------
  assert.deepEqual(computeCenterSquareCrop(4032, 3024), {
    sx: 504,
    sy: 0,
    sw: 3024,
    sh: 3024,
  });
  assert.deepEqual(computeCenterSquareCrop(1080, 1920), {
    sx: 0,
    sy: 420,
    sw: 1080,
    sh: 1080,
  });
  assert.deepEqual(computeCenterSquareCrop(0, NaN), { sx: 0, sy: 0, sw: 0, sh: 0 });
  assert.equal(getSkinResolutionForTier('ultra'), 512);
  assert.equal(getSkinResolutionForTier('balanced'), 384);
  assert.equal(getSkinResolutionForTier('eco'), 0);
  assert.ok(estimateSkinVramMb(2, 512) <= 2.01, 'dual 512 RGBA must be <= 2.00 MB');
  assert.ok(estimateSkinVramMb(2, 384) <= 1.13, 'dual 384 RGBA must be <= 1.125 MB');
  assert.equal(estimateSkinVramMb(2, 0), 0);

  // -------------------------------------------------------------------------
  // 2. Binary artwork extraction (ID3v2.3, ID3v2.4, MP4 covr, FLAC PICTURE)
  // -------------------------------------------------------------------------
  const jpeg = makeSyntheticJpeg(96);
  const png = makeSyntheticPng(88);

  const id3v3 = extractEmbeddedArtworkBytes(buildId3v2Apic(3, jpeg, 'image/jpeg'));
  assert.ok(id3v3, 'ID3v2.3 APIC must extract');
  assert.equal(id3v3.format, 'id3v2');
  assert.equal(id3v3.mime, 'image/jpeg');
  assert.deepEqual(id3v3.bytes, jpeg);

  const id3v4 = extractEmbeddedArtworkBytes(buildId3v2Apic(4, png, 'image/png'));
  assert.ok(id3v4, 'ID3v2.4 APIC must extract');
  assert.equal(id3v4.format, 'id3v2');
  assert.equal(id3v4.mime, 'image/png');
  assert.deepEqual(id3v4.bytes, png);

  const mp4 = extractEmbeddedArtworkBytes(buildMp4Covr(jpeg, 13));
  assert.ok(mp4, 'MP4 covr must extract');
  assert.equal(mp4.format, 'mp4');
  assert.equal(mp4.mime, 'image/jpeg');
  assert.deepEqual(mp4.bytes, jpeg);

  const flac = extractEmbeddedArtworkBytes(buildFlacPicture(png, 'image/png'));
  assert.ok(flac, 'FLAC PICTURE must extract');
  assert.equal(flac.format, 'flac');
  assert.equal(flac.mime, 'image/png');
  assert.deepEqual(flac.bytes, png);

  // Truncated/corrupt headers return null without throwing
  assert.equal(extractEmbeddedArtworkBytes(new Uint8Array([0x49, 0x44, 0x33, 0x04])), null);
  assert.equal(extractEmbeddedArtworkBytes(new Uint8Array(64)), null);

  // Confirm handleTrackLoaded slices <= 2 MB and NEVER reads whole 45 MB file
  const sliceSpyCalls: Array<{ start: number; end: number }> = [];
  const fakeHeader = buildId3v2Apic(3, jpeg, 'image/jpeg');
  const fakeLargeFile = {
    name: 'massive_track.mp3',
    size: 45 * 1024 * 1024,
    type: 'audio/mpeg',
    slice(start = 0, end = 45 * 1024 * 1024) {
      sliceSpyCalls.push({ start, end });
      return new Blob([fakeHeader]);
    },
    arrayBuffer() {
      throw new Error('FORBIDDEN: full file.arrayBuffer() must NEVER be called for artwork!');
    },
  } as unknown as File;

  const { runtime: artRt } = createFakeRuntime();
  const artMgr = new JogSkinManager({
    initialTier: 'ultra',
    storeBackend: new SpyQuotaStore(),
    fallbackRuntime: artRt,
    disableWorker: true,
    tierHysteresisMs: 0,
  });
  await artMgr.setArtworkMode('A');
  await flushAsyncTicks();
  await artMgr.handleTrackLoaded('A', fakeLargeFile);
  await flushAsyncTicks();
  assert.equal(sliceSpyCalls.length, 1);
  assert.equal(sliceSpyCalls[0].start, 0);
  assert.ok(sliceSpyCalls[0].end <= MAX_ARTWORK_SCAN_BYTES);
  assert.equal(artMgr.getDeckSkinState('A').sourceType, 'track_artwork');
  artMgr.dispose();
  assert.equal(artMgr.getActiveBitmapCount(), 0);

  // -------------------------------------------------------------------------
  // 3. WebKit Guards: no resizeWidth, EXIF fallback, immediate rawBitmap.close(),
  //    transferToImageBitmap()===null fallback, strict image/jpeg, canvas reset 0x0
  // -------------------------------------------------------------------------
  const { runtime: wkRt, spy: wkSpy } = createFakeRuntime({
    srcWidth: 4032,
    srcHeight: 3024,
    returnNullTransfer: true,
    failExifOption: true,
  });
  const res = await processSkinDecodeJob(
    {
      requestId: 1,
      deckId: 'A',
      cacheId: 'custom:A',
      kind: 'decode_blob',
      sourceType: 'custom_image',
      presetId: 'OBSIDIAN_VINYL',
      targetSize: 512,
      mimeType: SKIN_JPEG_MIME,
      blob: new Blob([jpeg], { type: SKIN_JPEG_MIME }),
    },
    wkRt
  );
  assert.equal(res.resolution, 512);
  assert.equal(res.byteLength, res.jpegBuffer.byteLength);
  // First call tried imageOrientation: 'from-image', second fell back to plain options
  assert.equal(wkSpy.createdBitmapOptions.length, 2);
  assert.equal(wkSpy.createdBitmapOptions[0]?.imageOrientation, 'from-image');
  assert.equal(wkSpy.createdBitmapOptions[1], undefined);
  // Confirm zero resizeWidth / resizeHeight ever passed
  for (const o of wkSpy.createdBitmapOptions) {
    assert.ok(!o || !('resizeWidth' in o), 'resizeWidth is forbidden');
    assert.ok(!o || !('resizeHeight' in o), 'resizeHeight is forbidden');
  }
  assert.equal(wkSpy.rawClosed, 1, 'raw 12 MP bitmap must be closed immediately in finally');
  assert.equal(wkSpy.fallbackCanvasCreateCount, 1, 'must fall back when transferToImageBitmap() returns null');
  assert.deepEqual(wkSpy.convertMimeTypes, ['image/jpeg'], 'strictly image/jpeg output required');
  assert.equal(wkSpy.finalWidth, 0, 'temp canvas width must reset to 0');
  assert.equal(wkSpy.finalHeight, 0, 'temp canvas height must reset to 0');
  assert.deepEqual(wkSpy.drawCalls[0], {
    sx: 504,
    sy: 0,
    sw: 3024,
    sh: 3024,
    dw: 512,
    dh: 512,
  });
  (res.bitmap as unknown as SkinImageBitmapLike).close();

  // Verify non-JPEG output guard rejects broken encoder
  const { runtime: badMimeRt } = createFakeRuntime({ wrongBlobType: 'image/png' });
  await assert.rejects(
    () =>
      processSkinDecodeJob(
        {
          requestId: 2,
          deckId: 'B',
          cacheId: 'bad',
          kind: 'preset',
          sourceType: 'preset',
          presetId: 'CARBON_MATTE',
          targetSize: 384,
          mimeType: SKIN_JPEG_MIME,
        },
        badMimeRt
      ),
    /Expected image\/jpeg/
  );

  // -------------------------------------------------------------------------
  // 4. Restrained Obsidian accent color extraction + VisualPhysics handoff
  // -------------------------------------------------------------------------
  const neonRgba = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < neonRgba.length; i += 4) {
    neonRgba[i] = 255;
    neonRgba[i + 1] = 0;
    neonRgba[i + 2] = 255;
    neonRgba[i + 3] = 255;
  }
  const restrained = extractRestrainedAccentRgb(neonRgba, 16, 16);
  const maxC = Math.max(restrained.r, restrained.g, restrained.b) / 255;
  const minC = Math.min(restrained.r, restrained.g, restrained.b) / 255;
  const sat = maxC === minC ? 0 : (maxC - minC) / (1 - Math.abs(maxC + minC - 1));
  assert.ok(sat <= 0.56, `accent must be restrained (got saturation ${sat.toFixed(2)})`);

  const phys = new VisualPhysicsEngine();
  phys.setPaletteRgb('A', restrained.r, restrained.g, restrained.b);
  phys.reset();
  assert.equal(phys.state.accentR, restrained.r);
  assert.equal(phys.state.accentG, restrained.g);
  assert.equal(phys.state.accentB, restrained.b);

  // -------------------------------------------------------------------------
  // 5. IndexedDB ArrayBuffer-only invariant + QuotaExceededError LRU eviction
  // -------------------------------------------------------------------------
  const quotaStore = new SpyQuotaStore(2);
  await quotaStore.put({
    id: 'old-1',
    sourceType: 'custom_image',
    presetId: null,
    byteLength: 100,
    resolution: 512,
    accentRgb: restrained,
    updatedAt: 100,
    jpegBuffer: new ArrayBuffer(100),
  });
  await quotaStore.put({
    id: 'old-2',
    sourceType: 'custom_image',
    presetId: null,
    byteLength: 100,
    resolution: 512,
    accentRgb: restrained,
    updatedAt: 200,
    jpegBuffer: new ArrayBuffer(100),
  });

  const { runtime: qRt } = createFakeRuntime();
  const qMgr = new JogSkinManager({
    initialTier: 'ultra',
    storeBackend: quotaStore,
    fallbackRuntime: qRt,
    disableWorker: true,
    tierHysteresisMs: 0,
  });
  await qMgr.applyCustomImage('A', new Blob([jpeg], { type: SKIN_JPEG_MIME }));
  await flushAsyncTicks(10);
  assert.equal(quotaStore.blobWritesDetected, 0, '0 Blob writes allowed');
  assert.equal(quotaStore.evictedIds[0], 'old-1', 'LRU oldest entry must be evicted first');
  assert.ok(quotaStore.map.has('custom:A'), 'new JPEG ArrayBuffer saved after LRU eviction');
  qMgr.dispose();

  // Step 17 Native Store hook
  const nativeSaved: string[] = [];
  const fakeNativeAdapter: NativeSkinStoreAdapter = {
    backendName: 'capacitor-fs',
    async saveSkin(id, jpegBytes) {
      assert.ok(jpegBytes instanceof ArrayBuffer);
      nativeSaved.push(id);
    },
    async loadSkin() {
      return null;
    },
    async deleteSkin() {},
    async listSkinIds() {
      return [...nativeSaved];
    },
  };
  registerNativeSkinStore(fakeNativeAdapter);
  const { runtime: natRt } = createFakeRuntime();
  const natMgr = new JogSkinManager({
    initialTier: 'ultra',
    fallbackRuntime: natRt,
    disableWorker: true,
    tierHysteresisMs: 0,
  });
  assert.equal(natMgr.getDiagnostics().storageBackend, 'native');
  await natMgr.setPreset('A', 'BRUSHED_GUNMETAL');
  await flushAsyncTicks(8);
  assert.ok(nativeSaved.length >= 1, 'native adapter received JPEG ArrayBuffer');
  natMgr.dispose();
  registerNativeSkinStore(null);

  // -------------------------------------------------------------------------
  // 6. Hard VRAM cap across 25 consecutive switches + eco tier -> 0 MB
  // -------------------------------------------------------------------------
  const { runtime: vramRt } = createFakeRuntime();
  const vramMgr = new JogSkinManager({
    initialTier: 'ultra',
    storeBackend: new SpyQuotaStore(),
    fallbackRuntime: vramRt,
    disableWorker: true,
    tierHysteresisMs: 0,
  });
  const presets = ['BRUSHED_GUNMETAL', 'OBSIDIAN_VINYL', 'CARBON_MATTE'] as const;
  for (let i = 0; i < 25; i++) {
    const deck = i % 2 === 0 ? 'A' : 'B';
    await vramMgr.setPreset(deck, presets[i % presets.length]);
    await flushAsyncTicks(4);
    const d = vramMgr.getDiagnostics();
    assert.ok(d.activeBitmaps <= 2, `activeBitmaps exceeded 2: ${d.activeBitmaps}`);
    assert.ok(d.estimatedVramMb <= 2.05, `VRAM exceeded 2.05 MB: ${d.estimatedVramMb}`);
  }
  assert.equal(
    vramMgr.bitmapCloseCount,
    vramMgr.bitmapReplacedCount,
    'every replaced bitmap must be closed immediately'
  );

  // Balanced tier scales down to 384 px
  vramMgr.syncPerformanceTier('balanced', true);
  await flushAsyncTicks(8);
  assert.equal(vramMgr.getDiagnostics().targetResolution, 384);
  assert.ok(vramMgr.getDiagnostics().estimatedVramMb <= 1.13);

  // Eco tier releases ALL raster bitmaps -> 0.00 MB VRAM
  vramMgr.syncPerformanceTier('eco', true);
  await flushAsyncTicks(6);
  assert.equal(vramMgr.getDiagnostics().targetResolution, 0);
  assert.equal(vramMgr.getDiagnostics().activeBitmaps, 0);
  assert.equal(vramMgr.getDiagnostics().estimatedVramMb, 0);
  vramMgr.dispose();

  // -------------------------------------------------------------------------
  // 7. AutoMix ±2.0 s critical-window deferral, coalescing, and auto-flush
  // -------------------------------------------------------------------------
  assert.equal(isAutoMixCriticalWindow('BASS_SWAP'), true);
  assert.equal(isAutoMixCriticalWindow('MIX_IN'), true);
  assert.equal(isAutoMixCriticalWindow('EXITING'), true);
  assert.equal(isAutoMixCriticalWindow('IDLE', 1.8), true);
  assert.equal(isAutoMixCriticalWindow('IDLE', -1.9), true);
  assert.equal(isAutoMixCriticalWindow('IDLE', 2.5), false);

  const { runtime: defRt } = createFakeRuntime();
  const defMgr = new JogSkinManager({
    initialTier: 'ultra',
    storeBackend: new SpyQuotaStore(),
    fallbackRuntime: defRt,
    disableWorker: true,
    tierHysteresisMs: 0,
  });
  defMgr.updateAutoMixWindow('BASS_SWAP');
  await defMgr.setPreset('A', 'BRUSHED_GUNMETAL');
  await defMgr.setPreset('A', 'CARBON_MATTE'); // coalesces over GUNMETAL
  await flushAsyncTicks(6);
  assert.equal(defMgr.getDiagnostics().deferredDecodes, 1, 'per-deck coalescing keeps 1 job');
  assert.equal(defMgr.getActiveBitmapCount(), 0, 'no decode runs during BASS_SWAP');

  defMgr.updateAutoMixWindow('IDLE', 5.0);
  await flushAsyncTicks(10);
  assert.equal(defMgr.getDiagnostics().deferredDecodes, 0, 'deferred queue flushes after window');
  assert.equal(defMgr.getDeckSkinState('A').presetId, 'CARBON_MATTE', 'latest coalesced job won');
  assert.equal(defMgr.getActiveBitmapCount(), 1);
  defMgr.dispose();
  assert.equal(defMgr.getActiveBitmapCount(), 0, 'dispose() must leave 0 active bitmaps');

  // -------------------------------------------------------------------------
  // 8. Static hygiene assertions on Step 13 modules (no WebP, no resizeWidth, 0 Layer1 UI imports)
  // -------------------------------------------------------------------------
  const workerSrc = fs.readFileSync(path.resolve('src/workers/skin.worker.ts'), 'utf8');
  const mgrSrc = fs.readFileSync(path.resolve('src/ui/skins/JogSkinManager.ts'), 'utf8');
  const fmtSrc = fs.readFileSync(path.resolve('src/ui/skins/jogSkinFormat.ts'), 'utf8');
  const combined = workerSrc + '\n' + mgrSrc + '\n' + fmtSrc;

  assert.equal(combined.includes('image/webp'), false, 'WebP encoding is strictly forbidden (WebKit Bug 226950)');
  assert.equal(/resizeWidth\s*:/.test(combined), false, 'resizeWidth option is forbidden');
  assert.equal(/resizeHeight\s*:/.test(combined), false, 'resizeHeight option is forbidden');
  assert.equal(/resizeQuality\s*:/.test(combined), false, 'resizeQuality option is forbidden');

  const engineSrc = fs.readFileSync(path.resolve('src/audio/DjReleaseEngine.ts'), 'utf8');
  assert.equal(/from\s+['"]\.\.\/ui\//.test(engineSrc), false, 'Layer 1 must have 0 imports from src/ui/');

  console.log('ALL_STEP13_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * ARTSS DJ CREATOR — Wave 3, Step 14 Invariant Suite
 *
 * Verifies:
 * 1. Exact 33 1/3 RPM vinyl kinematics (1.8000 s/rev, 3.333°@60Hz, 1.667°@120Hz).
 * 2. Zone classification (spindle deadzone, vinyl center, pitch rim, outside) & ±π/NaN safety.
 * 3. JOG FEEL presets (LIGHT / CLUB / HEAVY): motor ramp ordering, -4x backspin decay, exact 1.000 return.
 * 4. Pitch-bend rim clamps (±8%, ±6%, ±4.5%) & smooth decay to 0 without stopping playback.
 * 5. Long-press quick skin selector rules (paused + VINYL_CENTER + < 8 px).
 * 6. SharedJogOverlayCache budgets (ultra <= 0.80 MB, balanced <= 0.60 MB, eco <= 0.30 MB) & width=0/height=0 flush.
 * 7. Zero gradients in JogWheelRenderer.renderDeckJog(), single rAF owner (RenderScheduler.ts), Layer 1 purity.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  JOG_DEG_PER_FRAME_120,
  JOG_DEG_PER_FRAME_60,
  JOG_FEEL_PRESETS,
  JOG_LONG_PRESS_MOVE_LIMIT_PX,
  JOG_LONG_PRESS_MS,
  OMEGA_NOMINAL,
  VINYL_REV_SEC,
  beginRimTouch,
  beginVinylTouch,
  classifyJogZone,
  computeBackspinDecayTimeSec,
  computeMotorRampTimeSec,
  createJogPhysicsState,
  endRimTouch,
  endVinylTouch,
  stepJogPhysics,
  trackPosToVinylAngleRad,
  updateRimTouch,
  updateVinylTouch,
  wrapAngleDelta,
} from '../src/ui/jog/jogKinematics';
import {
  JogWheelRenderer,
  SharedJogOverlayCache,
  computeOverlayCachePixelSize,
  createJogRenderParams,
  estimateOverlayCacheVramMb,
  type Overlay2DContextLike,
  type OverlayCanvasLike,
  type OverlayGradientLike,
} from '../src/ui/jog/JogWheelRenderer';
import { JogLongPressTracker } from '../src/ui/jog/JogTouchController';
import type { JogFeelPreset } from '../src/types';

function makeMockGradient(): OverlayGradientLike {
  return {
    addColorStop() {
      // no-op
    },
  };
}

interface MockCanvasRecord {
  canvas: OverlayCanvasLike;
  widthHistory: number[];
  heightHistory: number[];
}

function makeMockContext(counters?: { linearGrad: number; radialGrad: number; drawImage: number }): Overlay2DContextLike {
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    globalAlpha: 1,
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    beginPath() {},
    closePath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    clip() {},
    translate() {},
    rotate() {},
    drawImage() {
      if (counters) counters.drawImage++;
    },
    createRadialGradient() {
      if (counters) counters.radialGrad++;
      return makeMockGradient();
    },
    createLinearGradient() {
      if (counters) counters.linearGrad++;
      return makeMockGradient();
    },
  };
}

function makeMockCanvas(size: number, records?: MockCanvasRecord[]): OverlayCanvasLike {
  let w = size;
  let h = size;
  const ctx = makeMockContext();
  const widthHistory: number[] = [size];
  const heightHistory: number[] = [size];
  const canvas: OverlayCanvasLike = {
    get width() {
      return w;
    },
    set width(v: number) {
      w = v;
      widthHistory.push(v);
    },
    get height() {
      return h;
    },
    set height(v: number) {
      h = v;
      heightHistory.push(v);
    },
    getContext() {
      return ctx;
    },
  };
  records?.push({ canvas, widthHistory, heightHistory });
  return canvas;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function testKinematics33Rpm(): void {
  assert.equal(VINYL_REV_SEC, 1.8, 'VINYL_REV_SEC must be exact 1.8000 s');
  assert.ok(
    Math.abs(OMEGA_NOMINAL - (2 * Math.PI) / 1.8) < 1e-12,
    'OMEGA_NOMINAL must equal 2*PI / 1.8'
  );

  const fullRevAngle = trackPosToVinylAngleRad(1.8);
  assert.ok(
    fullRevAngle < 1e-6 || Math.abs(fullRevAngle - 2 * Math.PI) < 1e-6,
    `trackPosToVinylAngleRad(1.8) must wrap to 0, got ${fullRevAngle}`
  );
  const halfRevAngle = trackPosToVinylAngleRad(0.9);
  assert.ok(
    Math.abs(halfRevAngle - Math.PI) < 1e-6,
    `trackPosToVinylAngleRad(0.9) must equal PI, got ${halfRevAngle}`
  );
  assert.equal(trackPosToVinylAngleRad(Number.NaN), 0, 'NaN position must return 0 rad');
  assert.equal(trackPosToVinylAngleRad(Number.POSITIVE_INFINITY), 0, 'Infinity must return 0 rad');

  assert.ok(
    Math.abs(JOG_DEG_PER_FRAME_60 - 10 / 3) < 1e-6,
    `60Hz deg/frame must be 3.3333°, got ${JOG_DEG_PER_FRAME_60}`
  );
  assert.ok(
    Math.abs(JOG_DEG_PER_FRAME_120 - 5 / 3) < 1e-6,
    `120Hz deg/frame must be 1.6667°, got ${JOG_DEG_PER_FRAME_120}`
  );
}

function testZonesAndAngleSafety(): void {
  const R = 100;
  assert.equal(classifyJogZone(0, 0, R), 'SPINDLE_DEADZONE');
  assert.equal(classifyJogZone(9.5, 0, R), 'SPINDLE_DEADZONE');
  assert.equal(classifyJogZone(10, 0, R), 'VINYL_CENTER');
  assert.equal(classifyJogZone(0, 70, R), 'VINYL_CENTER');
  assert.equal(classifyJogZone(70.5, 0, R), 'PITCH_RIM');
  assert.equal(classifyJogZone(-105, 0, R), 'PITCH_RIM');
  assert.equal(classifyJogZone(106, 0, R), 'OUTSIDE');
  assert.equal(classifyJogZone(Number.NaN, 10, R), 'SPINDLE_DEADZONE');
  assert.equal(classifyJogZone(10, Number.POSITIVE_INFINITY, R), 'SPINDLE_DEADZONE');
  assert.equal(classifyJogZone(20, 20, 0), 'SPINDLE_DEADZONE');

  const dPos = wrapAngleDelta(Math.PI - 0.1, -Math.PI + 0.1);
  assert.ok(Math.abs(dPos - 0.2) < 1e-9, `Cross +PI/-PI forward must be +0.2, got ${dPos}`);
  const dNeg = wrapAngleDelta(-Math.PI + 0.1, Math.PI - 0.1);
  assert.ok(Math.abs(dNeg + 0.2) < 1e-9, `Cross -PI/+PI backward must be -0.2, got ${dNeg}`);
  assert.equal(wrapAngleDelta(Number.NaN, 1), 0);
  assert.equal(wrapAngleDelta(0, Number.NEGATIVE_INFINITY), 0);

  const st = createJogPhysicsState('CLUB');
  beginVinylTouch(st, true, 0);
  const vel = updateVinylTouch(st, Number.NaN, Number.NaN);
  assert.ok(Number.isFinite(vel) && Number.isFinite(st.angleRad), 'NaN vinyl update must stay finite');
}

function measureRamp95(preset: JogFeelPreset): { t95: number; finalVel: number; inInertia: boolean } {
  const st = createJogPhysicsState(preset);
  beginVinylTouch(st, true, 0);
  endVinylTouch(st); // release from 0 -> target 1.0
  const dt = 1 / 240;
  let t = 0;
  let t95 = -1;
  for (let i = 0; i < 600; i++) {
    stepJogPhysics(st, dt, true, 10 + t);
    t += dt;
    if (t95 < 0 && st.velocityRatio >= 0.95) {
      t95 = t;
    }
  }
  return { t95, finalVel: st.velocityRatio, inInertia: st.inInertia };
}

function measureBackspinDecay(preset: JogFeelPreset): number {
  const st = createJogPhysicsState(preset);
  beginVinylTouch(st, false, 0);
  // Seed negative velocity ~ -4.0x
  for (let i = 0; i < 8; i++) {
    updateVinylTouch(st, -4.0 * OMEGA_NOMINAL * 0.016, 0.016);
  }
  const startSpeed = Math.abs(st.smoothReleaseVel);
  endVinylTouch(st);
  const dt = 1 / 240;
  let t = 0;
  for (let i = 0; i < 1200; i++) {
    stepJogPhysics(st, dt, false, 0);
    t += dt;
    if (Math.abs(st.velocityRatio) <= 0.1) {
      return t * (Math.log(4.0 / 0.1) / Math.log(startSpeed / 0.1));
    }
  }
  return -1;
}

function testJogFeelPresetsAndRim(): void {
  const rHeavy = measureRamp95('HEAVY');
  const rClub = measureRamp95('CLUB');
  const rLight = measureRamp95('LIGHT');

  assert.ok(rHeavy.t95 > 0 && rClub.t95 > 0 && rLight.t95 > 0, 'All presets must reach 95% speed');
  assert.ok(
    rHeavy.t95 < rClub.t95 && rClub.t95 < rLight.t95,
    `Ramp 0->95% ordering must be HEAVY < CLUB < LIGHT, got ${rHeavy.t95.toFixed(3)} / ${rClub.t95.toFixed(3)} / ${rLight.t95.toFixed(3)}`
  );

  for (const [preset, res] of [
    ['HEAVY', rHeavy],
    ['CLUB', rClub],
    ['LIGHT', rLight],
  ] as const) {
    const expected = computeMotorRampTimeSec(preset, 0.95);
    assert.ok(
      Math.abs(res.t95 - expected) < 0.02,
      `${preset} ramp t95 mismatch: got ${res.t95.toFixed(3)} vs expected ${expected.toFixed(3)}`
    );
    assert.equal(res.finalVel, 1.0, `${preset} must converge cleanly to 1.000`);
    assert.equal(res.inInertia, false, `${preset} must exit inertia after snapping to 1.000`);
  }

  const bHeavy = measureBackspinDecay('HEAVY');
  const bClub = measureBackspinDecay('CLUB');
  const bLight = measureBackspinDecay('LIGHT');
  assert.ok(
    bHeavy > 0 && bHeavy < bClub && bClub < bLight,
    `Backspin decay ordering must be HEAVY < CLUB < LIGHT, got ${bHeavy.toFixed(3)} / ${bClub.toFixed(3)} / ${bLight.toFixed(3)}`
  );
  assert.ok(Math.abs(bClub - computeBackspinDecayTimeSec('CLUB', 4.0, 0.1)) < 0.03);

  // Verify rim pitch-bend limits (±8%, ±6%, ±4.5%) and return to 0 without stopping playback
  const expectedMax: Record<JogFeelPreset, number> = {
    LIGHT: 0.08,
    CLUB: 0.06,
    HEAVY: 0.045,
  };
  for (const preset of ['LIGHT', 'CLUB', 'HEAVY'] as const) {
    assert.equal(JOG_FEEL_PRESETS[preset].maxBend, expectedMax[preset]);
    const st = createJogPhysicsState(preset);
    beginRimTouch(st);
    const pos = updateRimTouch(st, 2.5, 0.016);
    const neg = updateRimTouch(st, -2.5, 0.016);
    assert.ok(Math.abs(pos - expectedMax[preset]) < 1e-9, `${preset} +rim clamp`);
    assert.ok(Math.abs(neg + expectedMax[preset]) < 1e-9, `${preset} -rim clamp`);

    endRimTouch(st);
    for (let i = 0; i < 60; i++) {
      stepJogPhysics(st, 1 / 60, true, 20 + i / 60);
    }
    assert.equal(st.bendRatio, 0, `${preset} rim bend must decay back to 0.0`);
    assert.equal(st.velocityRatio, 1.0, `${preset} rim release must keep playback at 1.0`);
  }
}

async function testLongPressRules(): Promise<void> {
  assert.equal(JOG_LONG_PRESS_MS, 600);
  assert.equal(JOG_LONG_PRESS_MOVE_LIMIT_PX, 8);

  const tracker = new JogLongPressTracker();
  let firedDeck: string | null = null;

  // Blocked while playing
  assert.equal(
    tracker.arm('A', 'VINYL_CENTER', true, 100, 100, (d) => (firedDeck = d), 20),
    false,
    'Playing deck must block long-press'
  );
  // Blocked outside VINYL_CENTER
  assert.equal(
    tracker.arm('A', 'PITCH_RIM', false, 100, 100, (d) => (firedDeck = d), 20),
    false,
    'PITCH_RIM must block long-press'
  );
  assert.equal(
    tracker.arm('A', 'SPINDLE_DEADZONE', false, 100, 100, (d) => (firedDeck = d), 20),
    false,
    'SPINDLE_DEADZONE must block long-press'
  );

  // Movement >= 8 px cancels armed timer
  assert.equal(
    tracker.arm('B', 'VINYL_CENTER', false, 100, 100, (d) => (firedDeck = d), 25),
    true
  );
  assert.equal(tracker.notifyMove(105, 104), false, '< 8px drift must keep long-press armed');
  assert.equal(tracker.notifyMove(108, 100), true, '>= 8px drift must cancel long-press');
  await sleep(45);
  assert.equal(firedDeck, null, 'Canceled long-press must not fire');

  // Paused VINYL_CENTER with < 8 px drift fires cleanly
  assert.equal(
    tracker.arm('B', 'VINYL_CENTER', false, 100, 100, (d) => (firedDeck = d), 20),
    true
  );
  assert.equal(tracker.notifyMove(103, 103), false);
  await sleep(45);
  assert.equal(firedDeck, 'B', 'Paused VINYL_CENTER long-press must fire for Deck B');
  assert.equal(tracker.hasFired, true);
}

function testOverlayCacheAndZeroGradRenderer(): void {
  const records: MockCanvasRecord[] = [];
  const cache = new SharedJogOverlayCache({
    create: (size) => makeMockCanvas(size, records),
  });

  // Mobile budgets
  const pxUltra = computeOverlayCachePixelSize(180, 'ultra', true);
  const pxBal = computeOverlayCachePixelSize(180, 'balanced', true);
  const pxEco = computeOverlayCachePixelSize(180, 'eco', true);
  assert.ok(estimateOverlayCacheVramMb(pxUltra) <= 0.80, `ultra budget exceeded: ${estimateOverlayCacheVramMb(pxUltra)}`);
  assert.ok(estimateOverlayCacheVramMb(pxBal) <= 0.60, `balanced budget exceeded: ${estimateOverlayCacheVramMb(pxBal)}`);
  assert.ok(estimateOverlayCacheVramMb(pxEco) <= 0.30, `eco budget exceeded: ${estimateOverlayCacheVramMb(pxEco)}`);

  cache.ensureBuilt(180, 'ultra', true);
  assert.equal(cache.rebuildCount, 1);
  assert.ok(cache.vramMb <= 0.80 && cache.vramMb > 0);
  // Repeating same tier/size must reuse cached surfaces without rebuilding
  cache.ensureBuilt(180, 'ultra', true);
  assert.equal(cache.rebuildCount, 1);

  // Switching to balanced flushes previous 2 surfaces to 0x0
  cache.ensureBuilt(180, 'balanced', true);
  assert.equal(cache.rebuildCount, 2);
  assert.equal(cache.flushedCount, 2);
  assert.ok(cache.vramMb <= 0.60);
  assert.equal(records[0].canvas.width, 0);
  assert.equal(records[0].canvas.height, 0);
  assert.equal(records[1].canvas.width, 0);
  assert.equal(records[1].canvas.height, 0);

  // Switching to eco flushes previous 2 surfaces
  cache.ensureBuilt(180, 'eco', true);
  assert.equal(cache.flushedCount, 4);
  assert.ok(cache.vramMb <= 0.30);

  // Render hot path must call 0 gradients across all tiers/states
  const counters = { linearGrad: 0, radialGrad: 0, drawImage: 0 };
  const spyCtx = makeMockContext(counters);
  const renderer = new JogWheelRenderer(cache);
  const params = createJogRenderParams();
  params.cssSize = 180;
  params.dpr = 2;
  params.isMobile = true;
  params.hasTrack = true;
  params.isPlaying = true;
  params.progress01 = 0.42;
  params.remainingSec = 8;
  params.subEnergy01 = 0.7;
  params.midEnergy01 = 0.55;
  params.highEnergy01 = 0.62;
  params.velocityRatio = 1.45;
  params.beatPhase01 = 0.12;
  params.loopActive = true;
  params.autoMixActive = true;
  params.bassSwapImpulse01 = 0.5;
  params.hotCueProgress0 = 0.1;
  params.hotCueProgress1 = 0.3;

  for (const tier of ['ultra', 'balanced', 'eco'] as const) {
    params.tier = tier;
    params.isVinylTouched = tier === 'ultra';
    params.isRimTouched = tier === 'balanced';
    params.rimBendRatio = 0.04;
    params.skinBitmap = tier === 'ultra' ? { fake: true } : null;
    cache.ensureBuilt(180, tier, true);
    counters.linearGrad = 0;
    counters.radialGrad = 0;
    renderer.renderDeckJog(spyCtx, params);
    assert.equal(counters.linearGrad, 0, `${tier} renderDeckJog must create 0 linear gradients`);
    assert.equal(counters.radialGrad, 0, `${tier} renderDeckJog must create 0 radial gradients`);
  }

  cache.dispose();
  assert.equal(cache.flushedCount, cache.rebuildCount * 2);
  assert.equal(cache.flushedCount, 12);
  assert.equal(cache.vramMb, 0);
  for (const rec of records) {
    assert.equal(rec.canvas.width, 0, 'All overlay surfaces must flush width=0');
    assert.equal(rec.canvas.height, 0, 'All overlay surfaces must flush height=0');
  }
}

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function testStaticInvariants(): void {
  const root = path.resolve(import.meta.dirname, '..');
  const srcFiles = collectTsFiles(path.join(root, 'src'));

  // 1. Single requestAnimationFrame owner: src/ui/RenderScheduler.ts
  for (const file of srcFiles) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    const txt = fs.readFileSync(file, 'utf8');
    if (rel !== 'src/ui/RenderScheduler.ts' && txt.includes('requestAnimationFrame')) {
      assert.fail(`Unexpected requestAnimationFrame reference outside RenderScheduler.ts: ${rel}`);
    }
  }

  // 2. Layer 1 purity (no UI / DOM / Canvas imports in src/audio)
  const audioFiles = collectTsFiles(path.join(root, 'src/audio'));
  for (const file of audioFiles) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    const txt = fs.readFileSync(file, 'utf8');
    assert.ok(
      !/from\s+['"][^'"]*\/ui\//.test(txt),
      `Layer 1 audio module must not import UI: ${rel}`
    );
  }

  // 3. jogKinematics.ts strictly 0 DOM / Audio / Canvas in code
  const kinTxt = fs
    .readFileSync(path.join(root, 'src/ui/jog/jogKinematics.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/\b(document|window|AudioContext|OffscreenCanvas|HTMLElement)\b/.test(kinTxt));

  // 4. renderDeckJog body has 0 gradient creation calls
  const rendTxt = fs.readFileSync(path.join(root, 'src/ui/jog/JogWheelRenderer.ts'), 'utf8');
  const fnStart = rendTxt.indexOf('public renderDeckJog(');
  assert.ok(fnStart > 0);
  const fnBody = rendTxt.slice(fnStart);
  assert.ok(!fnBody.includes('createLinearGradient'));
  assert.ok(!fnBody.includes('createRadialGradient'));
}

async function main(): Promise<void> {
  testKinematics33Rpm();
  testZonesAndAngleSafety();
  testJogFeelPresetsAndRim();
  await testLongPressRules();
  testOverlayCacheAndZeroGradRenderer();
  testStaticInvariants();
  console.log('ALL_STEP14_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

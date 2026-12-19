/**
 * ARTSS DJ CREATOR — Step 8 Invariants Verification Suite (`VisualLayer` V2)
 *
 * Verifies:
 * 1. Single `RenderScheduler` 3-tier cadence separation:
 *    - Audio-Clock Interpolated Layer runs at full 60/120fps,
 *    - Physics / Spectral Layer adapts to PerformanceGuard (30–60fps),
 *    - DOM Telemetry Layer runs <= 15 Hz AND diff-checker produces 0 redundant writes on unchanged values.
 * 2. Critically Damped Spring Physics (`VisualPhysicsEngine`):
 *    - Fast attack + smooth monotonic critically damped release (zero ringing/overshoot) per Sub/Mid/High band,
 *    - Crisp Bass Swap chromatic pulse on rising edge -> smooth settle,
 *    - Smooth dominant Deck A -> Deck B color handoff across active transition.
 * 3. Hard Frame Budget & Dynamic DPR Caps (`PerformanceGuard`):
 *    - `ultra <= 2.0`, `balanced <= 1.5`, `eco <= 1.0`,
 *    - Hysteresis tier downgrade/upgrade stability,
 *    - Hidden tab (`setTabHidden`) and offscreen (`setSurfaceVisible`) render freeze -> 0% work.
 * 4. `DjReleaseEngine.getDiagnostics()` exposes `renderWorkMs`, `domWritesPerSec`, `activeDpr`, `currentTier`.
 * 5. Deterministic `dispose()` cancels pending rAF and prevents any post-dispose callback leaks.
 * 6. Static architectural invariant: ONLY ONE `requestAnimationFrame` owner (`src/ui/RenderScheduler.ts`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { PerformanceGuard, performanceGuard } from '../src/core/PerformanceGuard';
import { TelemetryBuffer, TelemetrySlot } from '../src/core/telemetry';
import {
  AsymmetricSpringBand,
  VisualPhysicsEngine,
  type VisualPhysicsInput,
} from '../src/ui/VisualPhysics';
import { DomTelemetryDiff, RenderScheduler } from '../src/ui/RenderScheduler';
import { VisualBridge } from '../src/ui/VisualBridge';
import type { DjReleaseEngine } from '../src/audio/DjReleaseEngine';

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`STEP8 INVARIANT FAILED: ${message}`);
  }
}

// ============================================================================
// TEST 1: Single RenderScheduler — 3-tier cadence separation & visibility freeze
// ============================================================================
function testRenderSchedulerCadenceAndFreeze(): void {
  let nextId = 1;
  let scheduledCb: ((nowMs: number) => void) | null = null;
  let scheduledId: number | null = null;
  let cancelCount = 0;
  let clockMs = 1000;

  let audioFrames = 0;
  let physicsFrames = 0;
  let domFrames = 0;
  let postFrameRan = 0;

  const scheduler = new RenderScheduler(
    {
      onAudioInterpolatedFrame: () => {
        audioFrames++;
      },
      onPhysicsFrame: () => {
        physicsFrames++;
      },
      onDomTelemetryFrame: () => {
        domFrames++;
      },
    },
    {
      requestFrame: (cb) => {
        scheduledCb = cb;
        scheduledId = nextId++;
        return scheduledId;
      },
      cancelFrame: (id) => {
        if (scheduledId === id) {
          scheduledCb = null;
          scheduledId = null;
          cancelCount++;
        }
      },
      now: () => clockMs,
      observeDocumentVisibility: false,
    }
  );

  scheduler.start();
  assert(scheduler.isRunning, 'RenderScheduler should be running after start()');
  scheduler.schedulePostFrame(() => {
    postFrameRan++;
  });

  // Simulate 1 second of 120fps ProMotion frames (120 frames x 8.333ms)
  for (let i = 0; i < 120; i++) {
    clockMs += 8.3333;
    const cb = scheduledCb;
    scheduledCb = null;
    scheduledId = null;
    assert(cb !== null, `Frame ${i} should have a scheduled rAF callback`);
    cb!(clockMs);
  }

  assert(postFrameRan === 1, `Post-frame callback should run exactly once, got ${postFrameRan}`);
  assert(audioFrames === 120, `Audio-interpolated layer should run at full 120fps, got ${audioFrames}`);
  assert(
    physicsFrames >= 45 && physicsFrames <= 65,
    `Physics layer should be capped at ~60fps on 120Hz display, got ${physicsFrames}`
  );
  assert(
    domFrames >= 10 && domFrames <= 16,
    `DOM telemetry layer must stay <= 15Hz (10..16 ticks/sec), got ${domFrames}`
  );

  // Test offscreen visibility freeze
  scheduler.setSurfaceVisible('wave_A_0', true);
  scheduler.setSurfaceVisible('mixAuto', false);
  assert(scheduler.isSurfaceVisible('wave_A_0') === true, 'Visible surface must report true');
  assert(scheduler.isSurfaceVisible('mixAuto') === false, 'Offscreen surface must report false (0% work)');

  // Test tab hidden freeze: cancels rAF cleanly and freezes all surfaces
  const prevAudio = audioFrames;
  scheduler.setTabHidden(true);
  assert(cancelCount >= 1, 'Hiding tab must cancel pending rAF immediately');
  assert(scheduledCb === null, 'No rAF callback may remain scheduled while hidden');
  assert(scheduler.isSurfaceVisible('wave_A_0') === false, 'All surfaces must freeze when tab is hidden');
  assert(audioFrames === prevAudio, 'No frame work may execute while tab is hidden');

  // Resume & dispose leak verification
  scheduler.setTabHidden(false);
  assert(scheduledCb !== null, 'Unhiding tab must resume rAF scheduling');
  const staleCb = scheduledCb!;
  scheduler.dispose();
  assert(scheduler.isDisposed, 'Scheduler should report isDisposed === true');
  assert(scheduledCb === null, 'dispose() must cancel pending rAF');
  // Even if a stale browser callback fires after dispose, 0 callbacks may execute
  const beforeStale = audioFrames;
  staleCb(clockMs + 16);
  assert(audioFrames === beforeStale, 'Zero callbacks allowed after RenderScheduler.dispose()');
}

// ============================================================================
// TEST 2: DomTelemetryDiff — 0 redundant DOM writes & accurate domWritesPerSec
// ============================================================================
function testDomTelemetryDiffZeroRedundantWrites(): void {
  const diff = new DomTelemetryDiff();
  let actualWrites = 0;
  const fakeEl = {
    _text: '' as string | null,
    get textContent(): string | null {
      return this._text;
    },
    set textContent(v: string | null) {
      this._text = v;
      actualWrites++;
    },
  };

  diff.tickWindow(1000);
  assert(diff.setText('bpm', fakeEl, '126.0') === true, 'First distinct write must mutate DOM');
  for (let i = 0; i < 100; i++) {
    assert(
      diff.setText('bpm', fakeEl, '126.0') === false,
      'Unchanged text must be skipped with 0 DOM writes'
    );
  }
  assert(actualWrites === 1, `Expected exactly 1 actual DOM write, got ${actualWrites}`);

  diff.setText('bpm', fakeEl, '128.0');
  diff.setText('timer', fakeEl, '01:24');
  const rate = diff.tickWindow(2000);
  assert(rate === 3, `Expected domWritesPerSec === 3, got ${rate}`);
  assert(
    performanceGuard.domWritesPerSec === 3,
    `PerformanceGuard should receive domWritesPerSec === 3, got ${performanceGuard.domWritesPerSec}`
  );
}

// ============================================================================
// TEST 3: Critically Damped Spring Physics + Bass Swap Pulse + Palette Handoff
// ============================================================================
function testVisualPhysicsSpringsAndBassSwap(): void {
  // Verify critically damped band has fast attack and monotonic zero-overshoot release
  const sub = new AsymmetricSpringBand({ attackTauSec: 0.022, releaseOmega: 10.5 });
  const afterAttack = sub.step(1.0, 0.032);
  assert(afterAttack > 0.7, `Sub-bass fast attack should rise >0.7 in 32ms, got ${afterAttack}`);

  let prev = afterAttack;
  for (let i = 0; i < 40; i++) {
    const cur = sub.step(0, 1 / 60);
    assert(cur <= prev + 1e-6, `Critically damped release must be monotonic (no ringing), prev=${prev}, cur=${cur}`);
    assert(cur >= 0, `Spring must never undershoot below 0, got ${cur}`);
    prev = cur;
  }
  assert(prev < 0.05, `Sub-bass spring should settle near 0 after ~667ms, got ${prev}`);

  // Verify VisualPhysicsEngine Bass Swap chromatic pulse + smooth Deck A -> B color handoff
  const phys = new VisualPhysicsEngine();
  phys.setPaletteColors('#3BE4F5', '#FF7426');

  const baseInput: VisualPhysicsInput = {
    lowA: 0.85,
    lowB: 0.1,
    midA: 0.5,
    midB: 0.2,
    highA: 0.4,
    highB: 0.1,
    crossfader: 0.0,
    anyActive: true,
    mixAutoActive: false,
    mixAutoProgress: 0,
    isBassSwapPhase: false,
    bassSwapDone: false,
    targetDeckIsB: true,
    tierGain: 1.0,
  };

  for (let i = 0; i < 15; i++) phys.step(baseInput, 1 / 60);
  const idleDominant = phys.state.dominantDeckMix01;
  assert(idleDominant < 0.15, `Idle Deck A should keep dominantDeckMix01 near 0, got ${idleDominant}`);

  // Trigger Bass Swap rising edge during active transition A -> B
  const swapInput: VisualPhysicsInput = {
    ...baseInput,
    crossfader: 0.52,
    mixAutoActive: true,
    mixAutoProgress: 0.5,
    isBassSwapPhase: true,
    bassSwapDone: true,
    targetDeckIsB: true,
  };
  const atSwap = phys.step(swapInput, 1 / 60);
  assert(
    atSwap.bassSwapImpulse > 0.75,
    `Bass Swap rising edge must emit a crisp chromatic impulse (>0.75), got ${atSwap.bassSwapImpulse}`
  );

  // Advance post-swap release for ~500ms -> pulse decays cleanly while color hands off to Deck B
  const postSwapInput: VisualPhysicsInput = {
    ...swapInput,
    crossfader: 0.92,
    mixAutoProgress: 0.92,
    isBassSwapPhase: false,
    bassSwapDone: true,
  };
  for (let i = 0; i < 36; i++) phys.step(postSwapInput, 1 / 60);
  assert(
    phys.state.bassSwapImpulse < 0.18,
    `Bass Swap chromatic pulse must decay cleanly after ~600ms, got ${phys.state.bassSwapImpulse}`
  );
  assert(
    phys.state.dominantDeckMix01 > 0.82,
    `Dominant deck palette must hand off smoothly toward Deck B (>0.82), got ${phys.state.dominantDeckMix01}`
  );
  // Deck B is warm orange (#FF7426 -> R=255, G=116, B=38): red should exceed blue cleanly
  assert(
    phys.state.accentR > phys.state.accentB + 120,
    `Blended accent RGB should shift to Deck B warm palette, got rgb(${phys.state.accentR},${phys.state.accentG},${phys.state.accentB})`
  );
}

// ============================================================================
// TEST 4: Hard DPR Caps (ultra <= 2.0, balanced <= 1.5, eco <= 1.0) + Diagnostics
// ============================================================================
function testDprCapsAndEngineDiagnostics(): void {
  const desktopGuard = new PerformanceGuard(false);
  const mobileGuard = new PerformanceGuard(true);

  assert(desktopGuard.tier === 'ultra' && desktopGuard.maxDpr <= 2.0, `Desktop ultra DPR must be <= 2.0, got ${desktopGuard.maxDpr}`);
  assert(mobileGuard.tier === 'ultra' && mobileGuard.maxDpr <= 2.0, `Mobile ultra DPR must be <= 2.0, got ${mobileGuard.maxDpr}`);

  // Drive both guards into balanced via sustained slow frames
  for (let i = 0; i < 40; i++) {
    desktopGuard.recordSampleForTest(25, 11);
    mobileGuard.recordSampleForTest(25, 11);
  }
  assert(desktopGuard.tier === 'balanced', `Expected balanced tier, got ${desktopGuard.tier}`);
  assert(desktopGuard.maxDpr <= 1.5 && mobileGuard.maxDpr <= 1.5, `Balanced DPR must be <= 1.5 (got ${desktopGuard.maxDpr}/${mobileGuard.maxDpr})`);

  // Drive both guards into eco via sustained heavy frames
  for (let i = 0; i < 40; i++) {
    desktopGuard.recordSampleForTest(34, 16);
    mobileGuard.recordSampleForTest(34, 16);
  }
  assert(desktopGuard.tier === 'eco', `Expected eco tier, got ${desktopGuard.tier}`);
  assert(desktopGuard.maxDpr <= 1.0 && mobileGuard.maxDpr <= 1.0, `Eco DPR must be <= 1.0 (got ${desktopGuard.maxDpr}/${mobileGuard.maxDpr})`);
  assert(desktopGuard.enableBloom === false, 'Eco tier must disable bloom');

  // Verify VisualBridge AudioContext.currentTime subpixel interpolation (60/120fps between 22ms ticks)
  const telemetry = new TelemetryBuffer();
  telemetry.set(TelemetrySlot.AudioContextTime, 10.0);
  telemetry.set(TelemetrySlot.AudioContextRunning, 1);
  telemetry.writeDeck('A', 30.0, 240, 120, 0.25, 40, 0.7, 0.6, 0.4, 0.3, 0.5, 0.5, 0.5, 0.5, 0.5, true, 30.0);
  telemetry.writeDeck('B', 45.0, 240, 120, 0.27, 90, 0.7, 0.6, 0.4, 0.3, 0.5, 0.5, 0.5, 0.5, 0.5, true, 45.0);

  let fakeAudioTime = 10.016667; // 16.67ms past last scheduler tick (mid-frame)
  const mockEngine = {
    getTelemetryView: () => telemetry.getReadOnlyView(),
    getCurrentAudioTime: () => fakeAudioTime,
    getReadOnlySnapshot: () => ({
      decks: {
        A: { rate: 1.0, motorSpeed: 1.0, loopBeats: 0, loopStartSec: 0, loopEndSec: 0 },
        B: { rate: 1.0, motorSpeed: 1.0, loopBeats: 0, loopStartSec: 0, loopEndSec: 0 },
      },
    }),
  } as unknown as DjReleaseEngine;

  const bridge = new VisualBridge(mockEngine);
  const fA = bridge.readDeckFrame('A');
  const fB = bridge.readDeckFrame('B');
  assert(
    Math.abs(fA.currentTime - 30.016667) < 0.0005,
    `VisualBridge must extrapolate playhead from AudioContext.currentTime, got ${fA.currentTime}`
  );
  assert(
    Math.abs(fA.jogAngle - (40 + 200 * 0.016667)) < 0.05,
    `VisualBridge must extrapolate jogAngle at 200 deg/s, got ${fA.jogAngle}`
  );
  const phaseDelta = bridge.computeInterpolatedSyncPhaseDelta(fA, fB);
  assert(
    Math.abs(phaseDelta - 0.02) < 0.002,
    `Interpolated Phase Meter delta should stay locked at +0.02, got ${phaseDelta}`
  );
  // Advance another 8.33ms (120fps ProMotion frame) -> playhead glides smoothly without waiting for 22ms tick
  fakeAudioTime = 10.025;
  const fA120 = bridge.readDeckFrame('A');
  assert(
    Math.abs(fA120.currentTime - 30.025) < 0.0005,
    `120fps subpixel interpolation expected 30.025s, got ${fA120.currentTime}`
  );

  // Verify DjReleaseEngine.getDiagnostics() contract exports required Step 8 metrics
  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/audio/DjReleaseEngine.ts'),
    'utf8'
  );
  for (const field of ['renderWorkMs', 'domWritesPerSec', 'activeDpr', 'currentTier']) {
    assert(
      engineSrc.includes(`${field}:`),
      `DjReleaseEngine.getDiagnostics() must expose '${field}'`
    );
  }
}

// ============================================================================
// TEST 5: Static Architectural Audit — Single requestAnimationFrame Owner
// ============================================================================
function testSingleRafOwnerAcrossSrc(): void {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const rafFiles: string[] = [];

  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.ts')) {
        const text = fs.readFileSync(full, 'utf8');
        // Strip comments before checking for live requestAnimationFrame calls
        const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        if (/\brequestAnimationFrame\b/.test(stripped)) {
          rafFiles.push(path.relative(srcRoot, full).replace(/\\/g, '/'));
        }
      }
    }
  };
  walk(srcRoot);

  assert(
    rafFiles.length === 1 && rafFiles[0] === 'ui/RenderScheduler.ts',
    `Expected ONLY src/ui/RenderScheduler.ts to call requestAnimationFrame, found: [${rafFiles.join(', ')}]`
  );
}

testRenderSchedulerCadenceAndFreeze();
testDomTelemetryDiffZeroRedundantWrites();
testVisualPhysicsSpringsAndBassSwap();
testDprCapsAndEngineDiagnostics();
testSingleRafOwnerAcrossSrc();

console.log('ALL_STEP8_INVARIANTS_PASSED');

/**
 * ARTSS DJ CREATOR — Step 20.11 (Modernization Step 11 of 15) Invariant Suite
 *
 * Verifies:
 *  1. 4-finger simultaneous multi-touch stress test (Crossfader + Low EQ A + Jog B + High Kill A)
 *     with 0 cross-talk, instant pointerdown Kill + HEAVY impact, and strictly 1 selectionStart().
 *  2. Isolated pointercancel + duplicate lostpointercapture idempotency & ref-counted selectionEnd()
 *     (Taptic Engine stays alive until the final continuous finger releases).
 *  3. Magnetic EQ center detent (±0.03 snap to 0.0), 35 ms detent cooldown, and <= 300 ms double-tap reset.
 *  4. Jog wheel 2-zone classification (platter <= 0.78R vs bend_ring > 0.78R), ±6% pitch bend reset,
 *     smooth -π <-> +π angle wraparound (+0.183 rad), and cancelAllActive() background cleanup.
 *  5. Static audit across all Step 11 TS & CSS files (0 React, 0 static @capacitor/haptics,
 *     0 click listeners, 0 any/@ts-ignore/TODO, direct .dj-touch-surface rules, 0 backdrop-filter).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { EqBand, EqMode } from '../src/contracts';
import type {
  CapacitorHapticsImpactStyle,
  CapacitorHapticsPluginLike,
} from '../src/platform/capacitorRuntime';
import {
  IsolatorEqController,
  type IsolatorEqTarget,
} from '../src/ui/controls/IsolatorEqController';
import {
  JOG_MAX_PITCH_BEND_RATIO,
  JogWheelController,
  classifyJogZone,
  normalizeAngleDelta,
  type JogCanvasHostLike,
  type JogDeckTarget,
} from '../src/ui/controls/JogWheelController';
import {
  PrecisionFaderController,
  tempoNormalizedToRatio,
} from '../src/ui/controls/PrecisionFaderController';
import { HapticsController } from '../src/ui/input/HapticsController';
import {
  MultiTouchManager,
  type PointerEventLike,
  type PointerEventTypeName,
  type PointerSurfaceElementLike,
  type SurfaceRectLike,
} from '../src/ui/input/MultiTouchManager';

const ROOT = process.cwd();

// ============================================================================
// Headless Pointer Surface & Haptics Spy Harness
// ============================================================================

class MockPointerSurface implements PointerSurfaceElementLike {
  private readonly listeners = new Map<
    PointerEventTypeName,
    Set<(ev: PointerEventLike) => void>
  >();
  public readonly rect: SurfaceRectLike;
  public readonly capturedPointers = new Set<number>();

  constructor(rect: SurfaceRectLike) {
    this.rect = rect;
  }

  addEventListener(
    type: PointerEventTypeName,
    listener: (ev: PointerEventLike) => void
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: PointerEventTypeName,
    listener: (ev: PointerEventLike) => void
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  getBoundingClientRect(): SurfaceRectLike {
    return this.rect;
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointers.add(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    this.capturedPointers.delete(pointerId);
  }

  dispatch(type: PointerEventTypeName, ev: PointerEventLike): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) {
      listener(ev);
    }
  }
}

interface HapticsSpy {
  plugin: CapacitorHapticsPluginLike;
  impacts: CapacitorHapticsImpactStyle[];
  selectionStartCount: number;
  selectionChangedCount: number;
  selectionEndCount: number;
}

function createHapticsSpy(): HapticsSpy {
  const spy: HapticsSpy = {
    impacts: [],
    selectionStartCount: 0,
    selectionChangedCount: 0,
    selectionEndCount: 0,
    plugin: {
      impact({ style }) {
        spy.impacts.push(style);
      },
      selectionStart() {
        spy.selectionStartCount += 1;
      },
      selectionChanged() {
        spy.selectionChangedCount += 1;
      },
      selectionEnd() {
        spy.selectionEndCount += 1;
      },
    },
  };
  return spy;
}

function createMockIsolator(): {
  target: IsolatorEqTarget;
  knobs: Record<EqBand, number>;
  kills: Record<EqBand, boolean>;
  mode: () => EqMode;
} {
  let currentMode: EqMode = 'isolator';
  const knobs: Record<EqBand, number> = { high: 0, mid: 0, low: 0 };
  const kills: Record<EqBand, boolean> = { high: false, mid: false, low: false };

  const target: IsolatorEqTarget = {
    setBandKnob(band, knob) {
      knobs[band] = knob;
    },
    setKill(band, killed) {
      kills[band] = killed;
    },
    setMode(next) {
      currentMode = next;
    },
    getState() {
      return {
        mode: currentMode,
        knobs: { ...knobs },
        kills: { ...kills },
      };
    },
  };

  return { target, knobs, kills, mode: () => currentMode };
}

function createMockJogDeck(): {
  deck: JogDeckTarget;
  canvasHost: JogCanvasHostLike;
  bendHistory: number[];
  scratchHistory: number[];
  releaseCount: () => number;
  isCanvasInteracting: () => boolean;
} {
  const bendHistory: number[] = [];
  const scratchHistory: number[] = [];
  let releaseCalls = 0;
  let canvasInteracting = false;

  const deck: JogDeckTarget = {
    applyPitchBend(deltaRatio) {
      bendHistory.push(deltaRatio);
    },
    setScratchVelocity(vel) {
      scratchHistory.push(vel);
    },
    releaseScratch() {
      releaseCalls += 1;
    },
    getTargetTempoRatio: () => 1.0,
  };

  const canvasHost: JogCanvasHostLike = {
    setInteracting(interacting) {
      canvasInteracting = interacting;
    },
  };

  return {
    deck,
    canvasHost,
    bendHistory,
    scratchHistory,
    releaseCount: () => releaseCalls,
    isCanvasInteracting: () => canvasInteracting,
  };
}

// ============================================================================
// TEST 1 & TEST 2: 4-Finger Stress Test + Isolated Cancel & Ref-Counted Taptic
// ============================================================================

function testFourFingerStressAndCancelIsolation(): {
  selectionStartCount: number;
  selectionEndCount: number;
  heavyImpactCount: number;
  jogCancelReleases: number;
} {
  let now = 1000;
  const spy = createHapticsSpy();
  const haptics = new HapticsController({
    plugin: spy.plugin,
    nowMs: () => now,
    detentCooldownMs: 35,
  });
  const multiTouch = new MultiTouchManager();

  // Surfaces
  const xfSurface = new MockPointerSurface({ left: 0, top: 0, width: 200, height: 44 });
  const lowEqSurface = new MockPointerSurface({ left: 0, top: 100, width: 60, height: 60 });
  const highKillSurface = new MockPointerSurface({ left: 80, top: 100, width: 44, height: 44 });
  const jogBSurface = new MockPointerSurface({ left: 200, top: 0, width: 200, height: 200 }); // center (300, 100), R=100

  let crossfaderValue = 0.5;
  const xfController = new PrecisionFaderController({
    controlId: 'crossfader',
    orientation: 'horizontal',
    min: 0,
    max: 1,
    initialValue: 0.5,
    centerValue: 0.5,
    detentRadius: 0.025,
    multiTouch,
    haptics,
    onChange: (v) => {
      crossfaderValue = v;
    },
    nowMs: () => now,
  });
  xfController.attach(xfSurface);

  const isoA = createMockIsolator();
  const eqControllerA = new IsolatorEqController({
    deckId: 'A',
    isolator: isoA.target,
    multiTouch,
    haptics,
    nowMs: () => now,
  });
  eqControllerA.bindBandKnob('low', lowEqSurface);
  eqControllerA.bindKillButton('high', highKillSurface);

  const jogB = createMockJogDeck();
  const jogControllerB = new JogWheelController({
    deckId: 'B',
    deck: jogB.deck,
    multiTouch,
    haptics,
    canvasHost: jogB.canvasHost,
    nowMs: () => now,
  });
  jogControllerB.attach(jogBSurface);

  // Engage ALL 4 fingers simultaneously:
  // pointerId=1 -> Crossfader (left = 0.2)
  xfSurface.dispatch('pointerdown', { pointerId: 1, clientX: 40, clientY: 22, timeStamp: now });
  assert.equal(spy.selectionStartCount, 1, 'First continuous finger must warm Taptic Engine once');
  assert.equal(haptics.getActiveControlCount(), 1);

  // pointerId=2 -> Low EQ Deck A
  lowEqSurface.dispatch('pointerdown', { pointerId: 2, clientX: 30, clientY: 130, timeStamp: now });
  assert.equal(spy.selectionStartCount, 1, 'Second continuous finger must NOT re-fire selectionStart()');
  assert.equal(haptics.getActiveControlCount(), 2);

  // pointerId=3 -> Jog Deck B inner platter (r = 45 px = 0.45 * R, angle = 0)
  jogBSurface.dispatch('pointerdown', { pointerId: 3, clientX: 345, clientY: 100, timeStamp: now });
  assert.equal(spy.selectionStartCount, 1, 'Third continuous finger must NOT re-fire selectionStart()');
  assert.equal(haptics.getActiveControlCount(), 3);
  assert.equal(jogB.isCanvasInteracting(), true);

  // pointerId=4 -> High Kill Deck A (instant pointerdown + HEAVY impact)
  highKillSurface.dispatch('pointerdown', { pointerId: 4, clientX: 100, clientY: 120, timeStamp: now });
  assert.equal(isoA.kills.high, true, 'High Kill must engage immediately on pointerdown');
  assert.equal(spy.impacts.filter((s) => s === 'HEAVY').length, 1, 'Kill must fire HEAVY impact');
  assert.equal(multiTouch.getActivePointerCount(), 4, 'All 4 pointers must be simultaneously active');

  // Interleaved pointermoves for pointers 1, 2, 3 -> zero cross-talk
  now += 16;
  xfSurface.dispatch('pointermove', { pointerId: 1, clientX: 160, clientY: 22, timeStamp: now }); // 0.8
  lowEqSurface.dispatch('pointermove', { pointerId: 2, clientX: 30, clientY: 95, timeStamp: now }); // dy=-35 => +0.5
  jogBSurface.dispatch('pointermove', {
    pointerId: 3,
    clientX: 300 + Math.cos(0.35) * 45,
    clientY: 100 + Math.sin(0.35) * 45,
    timeStamp: now,
  });

  assert.ok(Math.abs(crossfaderValue - 0.8) < 1e-6, `Expected crossfader 0.8, got ${crossfaderValue}`);
  assert.ok(Math.abs(isoA.knobs.low - 0.5) < 1e-6, `Expected Low EQ +0.5, got ${isoA.knobs.low}`);
  assert.ok(
    (jogB.scratchHistory[jogB.scratchHistory.length - 1] ?? 0) > 0.5,
    'Jog B inner platter move must produce positive scratch velocity'
  );
  assert.equal(jogB.bendHistory.length, 0, 'Platter touch must not trigger pitch bend');

  // Release finger 4 (Kill button)
  highKillSurface.dispatch('pointerup', { pointerId: 4, clientX: 100, clientY: 120, timeStamp: now });
  assert.equal(multiTouch.getActivePointerCount(), 3);

  // TEST 2: System pointercancel + duplicate lostpointercapture on pointerId=3 (Jog B)
  jogBSurface.dispatch('pointercancel', { pointerId: 3, clientX: 345, clientY: 100, timeStamp: now });
  jogBSurface.dispatch('lostpointercapture', { pointerId: 3, clientX: 345, clientY: 100, timeStamp: now });

  assert.equal(jogB.releaseCount(), 1, 'Duplicate pointercancel + lostpointercapture must release scratch strictly ONCE');
  assert.equal(jogB.isCanvasInteracting(), false, 'Jog B canvas interacting must be false after cancel');
  assert.equal(haptics.getActiveControlCount(), 2, 'Crossfader & Low EQ must remain active');
  assert.equal(
    spy.selectionEndCount,
    0,
    'selectionEnd() must NOT fire while fingers 1 & 2 are still held'
  );

  // Release pointerId=1 (Crossfader) -> still 1 continuous control held
  xfSurface.dispatch('pointerup', { pointerId: 1, clientX: 160, clientY: 22, timeStamp: now });
  assert.equal(haptics.getActiveControlCount(), 1);
  assert.equal(spy.selectionEndCount, 0, 'selectionEnd() must NOT fire while finger 2 is held');

  // Release pointerId=2 (Low EQ) -> final continuous finger released -> selectionEnd() fires ONCE
  lowEqSurface.dispatch('pointerup', { pointerId: 2, clientX: 30, clientY: 95, timeStamp: now });
  assert.equal(haptics.getActiveControlCount(), 0);
  assert.equal(spy.selectionEndCount, 1, 'selectionEnd() must fire strictly ONCE on 1 -> 0 transition');
  assert.equal(multiTouch.getActivePointerCount(), 0);

  xfController.dispose();
  eqControllerA.dispose();
  jogControllerB.dispose();
  multiTouch.dispose();
  haptics.dispose();

  return {
    selectionStartCount: spy.selectionStartCount,
    selectionEndCount: spy.selectionEndCount,
    heavyImpactCount: spy.impacts.filter((s) => s === 'HEAVY').length,
    jogCancelReleases: jogB.releaseCount(),
  };
}

// ============================================================================
// TEST 3: Magnetic EQ Detent (±0.03), 35 ms Cooldown & Double-Tap Reset
// ============================================================================

function testEqDetentCooldownAndDoubleTap(): {
  detentTicksFired: number;
  doubleTapResetKnob: number;
} {
  let now = 5000;
  const spy = createHapticsSpy();
  const haptics = new HapticsController({
    plugin: spy.plugin,
    nowMs: () => now,
    detentCooldownMs: 35,
  });
  const multiTouch = new MultiTouchManager();
  const iso = createMockIsolator();
  iso.target.setBandKnob('low', -0.4);

  const eq = new IsolatorEqController({
    deckId: 'A',
    isolator: iso.target,
    multiTouch,
    haptics,
    nowMs: () => now,
  });
  const surface = new MockPointerSurface({ left: 0, top: 0, width: 60, height: 60 });
  eq.bindBandKnob('low', surface);

  // Start drag from -0.4 at y=100; 70 px = +1.0 knob
  surface.dispatch('pointerdown', { pointerId: 10, clientX: 30, clientY: 100, timeStamp: now });

  // Move to raw = -0.02 (dy = -0.38 * 70 = -26.6 => y = 73.4) -> enters [-0.03, +0.03] -> snaps strictly to 0.0 + tick #1
  now += 16;
  surface.dispatch('pointermove', { pointerId: 10, clientX: 30, clientY: 73.4, timeStamp: now });
  assert.equal(iso.knobs.low, 0, 'Value inside [-0.03, +0.03] must magnetically snap to 0.0');
  assert.equal(spy.selectionChangedCount, 1, 'First center detent crossing must fire selectionChanged once');

  // Rapid jitter outside (+0.05 => dy=-31.5) and back inside (+0.01 => dy=-28.7) after only +10 ms -> muted by 35 ms cooldown
  now += 5;
  surface.dispatch('pointermove', { pointerId: 10, clientX: 30, clientY: 68.5, timeStamp: now });
  now += 5;
  surface.dispatch('pointermove', { pointerId: 10, clientX: 30, clientY: 71.3, timeStamp: now });
  assert.equal(iso.knobs.low, 0, 'Snapped value inside deadzone must still be 0.0');
  assert.equal(spy.selectionChangedCount, 1, 'Jitter within 35 ms cooldown must suppress duplicate haptic tick');

  // Move outside (+0.08 => dy=-33.6), wait +50 ms (> 35 ms), re-enter (-0.01 => dy=-27.3) -> tick #2 fires!
  now += 25;
  surface.dispatch('pointermove', { pointerId: 10, clientX: 30, clientY: 66.4, timeStamp: now });
  now += 25;
  surface.dispatch('pointermove', { pointerId: 10, clientX: 30, clientY: 72.7, timeStamp: now });
  assert.equal(iso.knobs.low, 0);
  assert.equal(spy.selectionChangedCount, 2, 'Re-crossing center after >= 35 ms must fire selectionChanged again');

  // Drag up to +0.7 (dy = -1.1 * 70 = -77 => y = 23) and release
  now += 20;
  surface.dispatch('pointermove', { pointerId: 10, clientX: 30, clientY: 23, timeStamp: now });
  assert.ok(Math.abs(iso.knobs.low - 0.7) < 1e-6);
  surface.dispatch('pointerup', { pointerId: 10, clientX: 30, clientY: 23, timeStamp: now });

  // Double-tap within 180 ms (<= 300 ms, < 12 px movement) -> resets knob to 0.0 + LIGHT pulse
  now += 100;
  surface.dispatch('pointerdown', { pointerId: 11, clientX: 30, clientY: 30, timeStamp: now });
  now += 20;
  surface.dispatch('pointerup', { pointerId: 11, clientX: 31, clientY: 30, timeStamp: now });

  now += 180;
  surface.dispatch('pointerdown', { pointerId: 12, clientX: 31, clientY: 31, timeStamp: now });
  assert.equal(iso.knobs.low, 0, 'Double-tap <= 300 ms must instantaneously reset EQ band to 0.0');
  assert.ok(spy.impacts.includes('LIGHT'), 'Double-tap reset must fire LIGHT soft UI haptic');
  surface.dispatch('pointerup', { pointerId: 12, clientX: 31, clientY: 31, timeStamp: now });

  eq.dispose();
  multiTouch.dispose();
  haptics.dispose();

  return {
    detentTicksFired: spy.selectionChangedCount,
    doubleTapResetKnob: iso.knobs.low,
  };
}

// ============================================================================
// TEST 4: Jog 2-Zone Geometry, -π <-> +π Wraparound & cancelAllActive()
// ============================================================================

function testJogZonesWraparoundAndCancelAll(): {
  wraparoundDeltaRad: number;
  appliedPitchBend: number;
} {
  // Pure geometry checks
  assert.equal(classifyJogZone(78, 0, 100), 'platter');
  assert.equal(classifyJogZone(86, 0, 100), 'bend_ring');
  assert.equal(classifyJogZone(45, 0, 100), 'platter');

  const wraparoundDeltaRad = normalizeAngleDelta(-3.05, 3.05);
  const expectedWrap = Math.PI * 2 - 6.1; // +0.183185307...
  assert.ok(
    Math.abs(wraparoundDeltaRad - expectedWrap) < 1e-9,
    `Expected wraparound +0.183185 rad, got ${wraparoundDeltaRad}`
  );
  assert.ok(
    Math.abs(normalizeAngleDelta(3.05, -3.05) + expectedWrap) < 1e-9,
    'Reverse wraparound across -π <-> +π must be symmetric'
  );

  // Tempo ratio mapping check
  assert.ok(Math.abs(tempoNormalizedToRatio(1, 8) - 1.08) < 1e-9);
  assert.ok(Math.abs(tempoNormalizedToRatio(-0.5, 16) - 0.92) < 1e-9);
  assert.ok(Math.abs(tempoNormalizedToRatio(1, 50) - 1.5) < 1e-9);

  let now = 9000;
  const spy = createHapticsSpy();
  const haptics = new HapticsController({ plugin: spy.plugin, nowMs: () => now });
  const multiTouch = new MultiTouchManager();
  const jogSurface = new MockPointerSurface({ left: 0, top: 0, width: 200, height: 200 }); // center (100,100), R=100
  const jogMock = createMockJogDeck();

  const jog = new JogWheelController({
    deckId: 'A',
    deck: jogMock.deck,
    multiTouch,
    haptics,
    canvasHost: jogMock.canvasHost,
    nowMs: () => now,
  });
  jog.attach(jogSurface);

  // 4A. Outer bend_ring touch at r = 0.86 * R
  const rRim = 86;
  jogSurface.dispatch('pointerdown', {
    pointerId: 20,
    clientX: 100 + Math.cos(0) * rRim,
    clientY: 100 + Math.sin(0) * rRim,
    timeStamp: now,
  });
  assert.equal(jog.getState().activeZone, 'bend_ring');
  assert.equal(jogMock.scratchHistory.length, 0, 'Outer rim touch must NOT trigger scratch');

  now += 16;
  jogSurface.dispatch('pointermove', {
    pointerId: 20,
    clientX: 100 + Math.cos(0.06) * rRim,
    clientY: 100 + Math.sin(0.06) * rRim,
    timeStamp: now,
  });
  const appliedPitchBend = jogMock.bendHistory[jogMock.bendHistory.length - 1] ?? 0;
  assert.ok(
    appliedPitchBend > 0 && appliedPitchBend <= JOG_MAX_PITCH_BEND_RATIO,
    `Expected rim pitch bend in (0, 0.06], got ${appliedPitchBend}`
  );
  assert.equal(jogMock.scratchHistory.length, 0, 'Outer rim move must NOT call setScratchVelocity');

  now += 16;
  jogSurface.dispatch('pointerup', {
    pointerId: 20,
    clientX: 100 + Math.cos(0.06) * rRim,
    clientY: 100 + Math.sin(0.06) * rRim,
    timeStamp: now,
  });
  assert.equal(
    jogMock.bendHistory[jogMock.bendHistory.length - 1],
    0,
    'Releasing bend_ring must reset pitch bend to 0'
  );

  // 4B. Inner platter touch crossing +3.05 rad -> -3.05 rad
  const rPlatter = 45;
  now += 50;
  jogSurface.dispatch('pointerdown', {
    pointerId: 21,
    clientX: 100 + Math.cos(3.05) * rPlatter,
    clientY: 100 + Math.sin(3.05) * rPlatter,
    timeStamp: now,
  });
  assert.equal(jog.getState().activeZone, 'platter');

  now += 20;
  jogSurface.dispatch('pointermove', {
    pointerId: 21,
    clientX: 100 + Math.cos(-3.05) * rPlatter,
    clientY: 100 + Math.sin(-3.05) * rPlatter,
    timeStamp: now,
  });
  const velAfterWrap = jogMock.scratchHistory[jogMock.scratchHistory.length - 1] ?? 0;
  assert.ok(
    velAfterWrap > 0 && velAfterWrap <= 4.0,
    `Platter wraparound +3.05 -> -3.05 must yield smooth positive velocity, got ${velAfterWrap}`
  );
  assert.ok(
    Math.abs(jog.getState().visualOffsetRad - expectedWrap) < 1e-6,
    'Visual offset must accumulate smooth +0.183 rad across wraparound'
  );

  // 4C. Emergency cancelAllActive() (app backgrounding) while platter is held
  const endBefore = spy.selectionEndCount;
  const releaseBefore = jogMock.releaseCount();
  multiTouch.cancelAllActive();
  assert.equal(jogMock.releaseCount(), releaseBefore + 1, 'cancelAllActive() must release active scratch');
  assert.equal(jogMock.isCanvasInteracting(), false, 'cancelAllActive() must clear canvas interaction');
  assert.equal(haptics.getActiveControlCount(), 0, 'cancelAllActive() must zero active continuous controls');
  assert.equal(spy.selectionEndCount, endBefore + 1, 'cancelAllActive() must close Taptic Engine session');

  jog.dispose();
  multiTouch.dispose();
  haptics.dispose();

  return { wraparoundDeltaRad, appliedPitchBend };
}

// ============================================================================
// TEST 5: Static Audit of Step 11 Modules & Touch CSS
// ============================================================================

function testStaticAuditStep11(): void {
  const step11TsFiles = [
    'src/ui/input/HapticsController.ts',
    'src/ui/input/MultiTouchManager.ts',
    'src/ui/controls/JogWheelController.ts',
    'src/ui/controls/IsolatorEqController.ts',
    'src/ui/controls/PrecisionFaderController.ts',
  ];

  const forbiddenAnyOrTodoRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|\/\/\s*TODO\b/;
  const forbiddenReactRe = /from\s+['"]react['"]/;
  const forbiddenCapHapticsImportRe = /from\s+['"]@capacitor\/haptics['"]/;
  const forbiddenClickListenerRe = /addEventListener\s*\(\s*['"]click['"]|\bonclick\b/;

  for (const rel of step11TsFiles) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing Step 11 file: ${rel}`);
    const raw = fs.readFileSync(abs, 'utf8');
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    assert.ok(!forbiddenReactRe.test(codeOnly), `Forbidden React import in ${rel}`);
    assert.ok(!forbiddenCapHapticsImportRe.test(codeOnly), `Forbidden static @capacitor/haptics import in ${rel}`);
    assert.ok(!forbiddenClickListenerRe.test(codeOnly), `Forbidden click handler in ${rel}`);
    assert.ok(!forbiddenAnyOrTodoRe.test(raw), `Forbidden any/@ts-ignore/TODO in ${rel}`);
  }

  const touchCss = fs.readFileSync(path.join(ROOT, 'src/styles/obsidianTouch.css'), 'utf8');
  const requiredCssTokens = [
    '.dj-touch-surface',
    'touch-action: none',
    '-webkit-touch-callout: none',
    'user-select: none',
    '-webkit-tap-highlight-color: transparent',
    '.dj-kill-btn',
  ];
  for (const token of requiredCssTokens) {
    assert.ok(touchCss.includes(token), `obsidianTouch.css missing required rule: ${token}`);
  }
  assert.ok(!touchCss.includes('backdrop-filter'), 'obsidianTouch.css must not use backdrop-filter');
}

function main(): void {
  const stress = testFourFingerStressAndCancelIsolation();
  const detent = testEqDetentCooldownAndDoubleTap();
  const jog = testJogZonesWraparoundAndCancelAll();
  testStaticAuditStep11();

  console.log(
    `  [MULTITOUCH-4F] selectionStart=${stress.selectionStartCount} selectionEnd=${stress.selectionEndCount} ` +
      `heavyKill=${stress.heavyImpactCount} jogCancelIdempotent=${stress.jogCancelReleases}`
  );
  console.log(
    `  [EQ+JOG] detentTicks=${detent.detentTicksFired} doubleTapReset=${detent.doubleTapResetKnob.toFixed(1)} ` +
      `wrapDelta=${jog.wraparoundDeltaRad.toFixed(6)}rad rimBend=${(jog.appliedPitchBend * 100).toFixed(2)}%`
  );
  console.log('ALL_STEP20_11_MULTITOUCH_HAPTICS_INVARIANTS_PASSED');
}

main();

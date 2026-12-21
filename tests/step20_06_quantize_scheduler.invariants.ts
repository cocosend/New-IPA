/**
 * ARTSS DJ CREATOR — Step 20.06 (Modernization Step 6 of 15) Invariant Suite
 *
 * Verifies "A Tale of Two Clocks" (25 ms chained setTimeout / 100 ms hardware lookahead)
 * + 30 ms Late-Tap Grace Window + AudioContextHost suspension/interruption safety:
 * 1. Exact 128 BPM matrix (1 beat = 468.75 ms, grace = 30 ms, lead = 4 ms) across 7 tap offsets.
 * 2. Scaled tempo (`1.05x` / `0.92x`), negative pre-downbeat (`trackNow < beatOffsetSec`),
 *    divisions `0 / 0.25 / 0.5 / 4`, loop-aware `snapshotFromDeckClock`, and paused master.
 * 3. Virtual-clock 25 ms / 100 ms lookahead: zero-jitter exact `scheduledCtxTime` dispatch,
 *    immediate in-window dispatch (+450 ms -> 18.75 ms), and idle timer auto-extinguish.
 * 4. `cancelByGroup` (queued + already-dispatched future) & `rescheduleOnMasterTempoChange`.
 * 5. Real `AudioContextHost` integration: 0 timers & 0 ticks during 10 s `'interrupted'` outage,
 *    plus automatic `onDropStale` (> 150 ms overdue) upon returning to `'running'`.
 * 6. `getOutputLatencyCompensation` / `getCompensatedVisualTime` + Layer 1 static hygiene audit.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  AudioContextHost,
  type AudioBufferSourceNodeLike,
  type AudioContextHostEnvironment,
  type AudioContextLike,
  type HostTimerId,
} from '../src/audio/AudioContextHost';
import { DeckTransportClock } from '../src/audio/DeckClock';
import {
  DEFAULT_LATE_GRACE_SEC,
  IMMEDIATE_SAFETY_LEAD_SEC,
  LOOKAHEAD_INTERVAL_MS,
  MAX_LATENCY_COMPENSATION_SEC,
  SCHEDULE_AHEAD_TIME_SEC,
  STALE_ONESHOT_DROP_SEC,
  computeQuantizedTrigger,
  getCompensatedVisualTime,
  getOutputLatencyCompensation,
  snapshotFromDeckClock,
  type QuantizeMasterSnapshot,
  type QuantizeTriggerMode,
} from '../src/audio/QuantizeMath';
import {
  QuantizedLookaheadScheduler,
  createSchedulerFromAudioContextHost,
} from '../src/audio/QuantizedLookaheadScheduler';

const ROOT = process.cwd();

interface VirtualTimerEntry {
  readonly id: number;
  readonly fireAtSec: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/** Deterministic virtual audio + timer clock (strictly driven by simulated seconds). */
class VirtualClock {
  public nowSec = 0;
  private nextId = 1;
  private readonly timers: VirtualTimerEntry[] = [];

  public setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.timers.push({
      id,
      fireAtSec: this.nowSec + Math.max(0, ms) / 1000,
      fn,
      cancelled: false,
    });
    return id;
  };

  public clearTimeout = (handle: unknown): void => {
    const id = typeof handle === 'number' ? handle : -1;
    for (let i = 0; i < this.timers.length; i++) {
      const entry = this.timers[i];
      if (entry && entry.id === id) {
        entry.cancelled = true;
      }
    }
  };

  public activeTimerCount(): number {
    let count = 0;
    for (let i = 0; i < this.timers.length; i++) {
      if (!this.timers[i]?.cancelled) count += 1;
    }
    return count;
  }

  /** Advances virtual time to `targetSec`, executing due timers in exact chronological order. */
  public advanceTo(targetSec: number): void {
    while (true) {
      let earliestIdx = -1;
      let earliestTime = Number.POSITIVE_INFINITY;
      for (let i = 0; i < this.timers.length; i++) {
        const entry = this.timers[i];
        if (!entry || entry.cancelled) continue;
        if (entry.fireAtSec <= targetSec + 1e-12 && entry.fireAtSec < earliestTime) {
          earliestTime = entry.fireAtSec;
          earliestIdx = i;
        }
      }
      if (earliestIdx < 0) break;
      const entry = this.timers[earliestIdx];
      this.timers.splice(earliestIdx, 1);
      if (!entry || entry.cancelled) continue;
      this.nowSec = entry.fireAtSec;
      entry.fn();
    }
    this.nowSec = targetSec;
  }

  public advanceBy(deltaSec: number): void {
    this.advanceTo(this.nowSec + deltaSec);
  }
}

class MockHostAudioContext implements AudioContextLike {
  public state: AudioContextState | 'interrupted' = 'running';
  public readonly sampleRate = 48_000;
  public currentTime = 0;
  public readonly baseLatency = 0.0027;
  public readonly outputLatency = 0.0087;
  public readonly destination = {};
  public onstatechange: (() => void) | null = null;

  public async resume(): Promise<void> {
    this.setState('running');
  }

  public async suspend(): Promise<void> {
    this.setState('suspended');
  }

  public async close(): Promise<void> {
    this.setState('closed');
  }

  public setState(next: AudioContextState | 'interrupted'): void {
    if (this.state === next) return;
    this.state = next;
    this.onstatechange?.();
  }

  public createBuffer(_channels: number, _length: number, _sampleRate: number): unknown {
    return {};
  }

  public createBufferSource(): AudioBufferSourceNodeLike {
    return {
      buffer: null,
      onended: null,
      connect() {},
      disconnect() {},
      start() {},
    };
  }
}

function test1Matrix128Bpm(): void {
  assert.equal(IMMEDIATE_SAFETY_LEAD_SEC, 0.004);
  assert.equal(DEFAULT_LATE_GRACE_SEC, 0.03);
  assert.equal(LOOKAHEAD_INTERVAL_MS, 25);
  assert.equal(SCHEDULE_AHEAD_TIME_SEC, 0.1);
  assert.equal(STALE_ONESHOT_DROP_SEC, 0.15);

  const bpm = 128;
  const beatSec = 60 / bpm; // 0.46875 s = 468.75 ms
  const nowCtx = 10.0;
  const baseBeatStartSec = 10 * beatSec; // 4.6875 s (beat #10)

  const makeMaster = (offsetMs: number): QuantizeMasterSnapshot => ({
    isPlaying: true,
    trackNowSec: baseBeatStartSec + offsetMs / 1000,
    playbackRate: 1.0,
    bpm,
    beatOffsetSec: 0,
  });

  // 1) +10 ms -> LATE_GRACE_IMMEDIATE, wait = 4.0 ms, slip = 10.0 ms
  const r10 = computeQuantizedTrigger({ nowCtx, master: makeMaster(10), quantizeBeats: 1 });
  assert.equal(r10.mode, 'LATE_GRACE_IMMEDIATE');
  assert.ok(Math.abs(r10.waitSec - 0.004) < 1e-6);
  assert.ok(Math.abs(r10.slipOffsetSec - 0.01) < 1e-5);
  assert.equal(r10.targetBeatPosition, 10);

  // 2) +25 ms -> LATE_GRACE_IMMEDIATE, wait = 4.0 ms, slip = 25.0 ms
  const r25 = computeQuantizedTrigger({ nowCtx, master: makeMaster(25), quantizeBeats: 1 });
  assert.equal(r25.mode, 'LATE_GRACE_IMMEDIATE');
  assert.ok(Math.abs(r25.waitSec - 0.004) < 1e-6);
  assert.ok(Math.abs(r25.slipOffsetSec - 0.025) < 1e-5);

  // 3) +30 ms (exact grace boundary) -> LATE_GRACE_IMMEDIATE, slip = 30.0 ms
  const r30 = computeQuantizedTrigger({ nowCtx, master: makeMaster(30), quantizeBeats: 1 });
  assert.equal(r30.mode, 'LATE_GRACE_IMMEDIATE');
  assert.ok(Math.abs(r30.waitSec - 0.004) < 1e-6);
  assert.ok(Math.abs(r30.slipOffsetSec - 0.03) < 1e-5);

  // 4) +40 ms -> QUANTIZED_NEXT_GRID, wait = 428.75 ms, slip = 0
  const r40 = computeQuantizedTrigger({ nowCtx, master: makeMaster(40), quantizeBeats: 1 });
  assert.equal(r40.mode, 'QUANTIZED_NEXT_GRID');
  assert.ok(Math.abs(r40.waitSec - 0.42875) < 5e-5, `Expected 428.75 ms, got ${r40.waitSec * 1000} ms`);
  assert.equal(r40.slipOffsetSec, 0);
  assert.equal(r40.targetBeatPosition, 11);

  // 5) +200 ms -> QUANTIZED_NEXT_GRID, wait = 268.75 ms, slip = 0
  const r200 = computeQuantizedTrigger({ nowCtx, master: makeMaster(200), quantizeBeats: 1 });
  assert.equal(r200.mode, 'QUANTIZED_NEXT_GRID');
  assert.ok(Math.abs(r200.waitSec - 0.26875) < 5e-5);
  assert.equal(r200.slipOffsetSec, 0);

  // 6) +450 ms -> QUANTIZED_NEXT_GRID, wait = 18.75 ms, slip = 0
  const r450 = computeQuantizedTrigger({ nowCtx, master: makeMaster(450), quantizeBeats: 1 });
  assert.equal(r450.mode, 'QUANTIZED_NEXT_GRID');
  assert.ok(Math.abs(r450.waitSec - 0.01875) < 5e-5);
  assert.equal(r450.slipOffsetSec, 0);

  // 7) +467 ms (untilNext = 1.75 ms < 4 ms safety lead) -> wait = 4.0 ms, does NOT skip a beat
  const r467 = computeQuantizedTrigger({ nowCtx, master: makeMaster(467), quantizeBeats: 1 });
  assert.equal(r467.mode, 'QUANTIZED_NEXT_GRID');
  assert.ok(Math.abs(r467.waitSec - 0.004) < 1e-6);
  assert.ok(r467.scheduledCtxTime >= nowCtx + 0.004 - 1e-12);
  assert.equal(r467.slipOffsetSec, 0);
  assert.equal(r467.targetBeatPosition, 11);

  console.log(
    `  [MATRIX-128] +10ms(slip=${(r10.slipOffsetSec * 1000).toFixed(2)}ms) +25ms(slip=${(r25.slipOffsetSec * 1000).toFixed(2)}ms) +30ms(grace) +40ms(wait=${(r40.waitSec * 1000).toFixed(2)}ms) +200ms(wait=${(r200.waitSec * 1000).toFixed(2)}ms) +450ms(wait=${(r450.waitSec * 1000).toFixed(2)}ms) +467ms(clamped=${(r467.waitSec * 1000).toFixed(2)}ms)`
  );
}

function test2TempoScalingNegativeOffsetDivisionsAndPaused(): void {
  const bpm = 128;
  const sourceBeatSec = 60 / bpm;

  // Scaled playbackRate = 1.05 and 0.92
  for (const rate of [1.05, 0.92]) {
    const effBeat = sourceBeatSec / rate;
    // Place track exactly halfway through a beat (0.5 beats elapsed)
    const res = computeQuantizedTrigger({
      nowCtx: 5.0,
      master: {
        isPlaying: true,
        trackNowSec: 0.5 * sourceBeatSec,
        playbackRate: rate,
        bpm,
        beatOffsetSec: 0,
      },
      quantizeBeats: 1,
    });
    assert.equal(res.mode, 'QUANTIZED_NEXT_GRID');
    assert.ok(Math.abs(res.effectiveBeatSec - effBeat) < 1e-9);
    assert.ok(Math.abs(res.waitSec - 0.5 * effBeat) < 1e-6);
  }

  // Position BEFORE beatOffsetSec (trackNow = 0.1 s, beatOffsetSec = 0.5 s)
  const preDownbeat = computeQuantizedTrigger({
    nowCtx: 2.0,
    master: {
      isPlaying: true,
      trackNowSec: 0.1,
      playbackRate: 1.0,
      bpm: 120, // 0.5 s per beat -> -0.4 s = -0.8 beats -> gridFloor = -1, frac = 0.2
      beatOffsetSec: 0.5,
    },
    quantizeBeats: 1,
  });
  assert.equal(preDownbeat.mode, 'QUANTIZED_NEXT_GRID');
  assert.ok(preDownbeat.waitSec >= 0, 'waitSec must never be negative before downbeat');
  assert.ok(preDownbeat.slipOffsetSec >= 0, 'slipOffsetSec must never be negative before downbeat');
  assert.ok(Math.abs(preDownbeat.waitSec - 0.4) < 1e-6, `Expected 0.4 s until beat 0, got ${preDownbeat.waitSec}`);
  assert.equal(preDownbeat.targetBeatPosition, 0);

  // Quantize divisions: 0.25, 0.5, 4
  const q025 = computeQuantizedTrigger({
    nowCtx: 1.0,
    master: { isPlaying: true, trackNowSec: 0.05, playbackRate: 1, bpm: 120, beatOffsetSec: 0 },
    quantizeBeats: 0.25, // 125 ms grid; 50 ms > 30 ms grace -> 75 ms wait
  });
  assert.equal(q025.mode, 'QUANTIZED_NEXT_GRID');
  assert.ok(Math.abs(q025.waitSec - 0.075) < 1e-6);

  const q05 = computeQuantizedTrigger({
    nowCtx: 1.0,
    master: { isPlaying: true, trackNowSec: 0.1, playbackRate: 1, bpm: 120, beatOffsetSec: 0 },
    quantizeBeats: 0.5, // 250 ms grid; 100 ms -> 150 ms wait
  });
  assert.ok(Math.abs(q05.waitSec - 0.15) < 1e-6);

  const q4 = computeQuantizedTrigger({
    nowCtx: 1.0,
    master: { isPlaying: true, trackNowSec: 0.5, playbackRate: 1, bpm: 120, beatOffsetSec: 0 },
    quantizeBeats: 4, // 2.0 s bar; 0.5 s -> 1.5 s wait
  });
  assert.ok(Math.abs(q4.waitSec - 1.5) < 1e-6);

  // Paused master & quantizeBeats = 0 -> IMMEDIATE
  const paused = computeQuantizedTrigger({
    nowCtx: 3.0,
    master: { isPlaying: false, trackNowSec: 1.2, playbackRate: 1, bpm: 128, beatOffsetSec: 0 },
    quantizeBeats: 1,
  });
  assert.equal(paused.mode, 'IMMEDIATE');
  assert.equal(paused.waitSec, 0.004);
  assert.equal(paused.slipOffsetSec, 0);

  const unquantized = computeQuantizedTrigger({
    nowCtx: 3.0,
    master: { isPlaying: true, trackNowSec: 1.2, playbackRate: 1, bpm: 128, beatOffsetSec: 0 },
    quantizeBeats: 0,
  });
  assert.equal(unquantized.mode, 'IMMEDIATE');
  assert.equal(unquantized.waitSec, 0.004);
  assert.equal(unquantized.slipOffsetSec, 0);

  // snapshotFromDeckClock loop consistency
  const deckClock = new DeckTransportClock();
  deckClock.setMetadata({ durationSec: 180, bpm: 128, beatOffsetSec: 0 });
  deckClock.setLoop(true, 16.0, 20.0);
  deckClock.start(0, 16.0);
  const snap = snapshotFromDeckClock(deckClock, 6.0);
  assert.equal(snap.isPlaying, true);
  assert.ok(Math.abs(snap.trackNowSec - 18.0) < 1e-9);
}

function test3VirtualClockLookaheadZeroJitter(): void {
  const vClock = new VirtualClock();
  vClock.nowSec = 10.0;

  const scheduler = new QuantizedLookaheadScheduler({
    getCurrentTime: () => vClock.nowSec,
    setTimeout: vClock.setTimeout,
    clearTimeout: vClock.clearTimeout,
    isClockActive: () => true,
  });

  const bpm = 128;
  const master40: QuantizeMasterSnapshot = {
    isPlaying: true,
    trackNowSec: 0.04, // +40 ms after beat 0 -> wait = 428.75 ms
    playbackRate: 1.0,
    bpm,
    beatOffsetSec: 0,
  };

  const dispatched1: Array<{ t: number; slip: number; mode: QuantizeTriggerMode }> = [];
  const handle1 = scheduler.scheduleQuantized({
    groupKey: 'pad-long',
    master: master40,
    quantizeBeats: 1,
    onDispatch: (t, slip, mode) => dispatched1.push({ t, slip, mode }),
  });

  assert.equal(handle1.status, 'queued');
  assert.equal(dispatched1.length, 0);
  assert.equal(scheduler.getDiagnostics().hasActiveTimer, true);

  // At t0 + 250 ms (178.75 ms remaining > 100 ms horizon): still queued
  vClock.advanceTo(10.25);
  assert.equal(handle1.status, 'queued');
  assert.equal(dispatched1.length, 0);

  // At t0 + 350 ms (78.75 ms remaining <= 100 ms horizon): dispatched with EXACT targetCtxTime!
  vClock.advanceTo(10.35);
  assert.equal(handle1.status, 'dispatched');
  assert.equal(dispatched1.length, 1);
  assert.ok(
    Math.abs((dispatched1[0]?.t ?? 0) - 10.42875) < 1e-6,
    `Expected exact targetCtxTime=10.42875 (not tick now=${vClock.nowSec}), got ${dispatched1[0]?.t}`
  );
  // Queue is now empty -> self-extinguishing timer must stop (0 idle wakeups)
  assert.equal(scheduler.getDiagnostics().hasActiveTimer, false);
  assert.equal(vClock.activeTimerCount(), 0);

  // Near-grid event (+450 ms -> wait = 18.75 ms <= 100 ms): dispatches IMMEDIATELY with 0 timer wait!
  const tNear = 20.0;
  vClock.nowSec = tNear;
  const ticksBeforeNear = scheduler.getDiagnostics().tickCount;
  const dispatchedNear: number[] = [];
  const handleNear = scheduler.scheduleQuantized({
    groupKey: 'pad-near',
    master: {
      isPlaying: true,
      trackNowSec: 0.45,
      playbackRate: 1.0,
      bpm,
      beatOffsetSec: 0,
    },
    quantizeBeats: 1,
    onDispatch: (t) => dispatchedNear.push(t),
  });

  assert.equal(handleNear.status, 'dispatched');
  assert.equal(dispatchedNear.length, 1);
  assert.ok(Math.abs((dispatchedNear[0] ?? 0) - (tNear + 0.01875)) < 1e-6);
  assert.equal(scheduler.getDiagnostics().tickCount, ticksBeforeNear);
  assert.equal(scheduler.getDiagnostics().hasActiveTimer, false);

  console.log(
    `  [LOOKAHEAD] +40ms queued->dispatched@${dispatched1[0]?.t.toFixed(5)}s (0 idle timers); +450ms immediate@${dispatchedNear[0]?.toFixed(5)}s`
  );
  scheduler.dispose();
}

function test4CancelByGroupAndTempoReschedule(): void {
  const vClock = new VirtualClock();
  vClock.nowSec = 1.0;

  const scheduler = new QuantizedLookaheadScheduler({
    getCurrentTime: () => vClock.nowSec,
    setTimeout: vClock.setTimeout,
    clearTimeout: vClock.clearTimeout,
    isClockActive: () => true,
  });

  // Part A: cancelByGroup replaces queued Pad A1 with Pad A2
  let a1Cancelled = 0;
  let a1Dispatched = 0;
  let a2Dispatched = 0;

  const hA1 = scheduler.scheduleQuantized({
    groupKey: 'deck-A-pads',
    master: { isPlaying: true, trackNowSec: 0.04, playbackRate: 1.0, bpm: 128, beatOffsetSec: 0 },
    quantizeBeats: 1,
    onDispatch: () => {
      a1Dispatched += 1;
    },
    onCancel: () => {
      a1Cancelled += 1;
    },
  });
  assert.equal(hA1.status, 'queued');

  vClock.advanceBy(0.1); // t = 1.1 s
  const hA2 = scheduler.scheduleQuantized({
    groupKey: 'deck-A-pads',
    master: { isPlaying: true, trackNowSec: 0.14, playbackRate: 1.0, bpm: 128, beatOffsetSec: 0 },
    quantizeBeats: 1,
    onDispatch: () => {
      a2Dispatched += 1;
    },
  });
  assert.equal(hA1.status, 'cancelled');
  assert.equal(a1Cancelled, 1);

  vClock.advanceTo(1.5);
  assert.equal(a1Dispatched, 0, 'Cancelled Pad A1 must NEVER dispatch');
  assert.equal(a2Dispatched, 1, 'Replacement Pad A2 must dispatch exactly once');
  assert.equal(hA2.status, 'dispatched');

  // Verify cancelByGroup also invokes onCancelDispatched for already-dispatched future events
  let futureDispatchedCancelled = 0;
  vClock.nowSec = 5.0;
  const hFuture = scheduler.scheduleQuantized({
    groupKey: 'deck-A-dispatched',
    master: { isPlaying: true, trackNowSec: 0.42, playbackRate: 1.0, bpm: 128, beatOffsetSec: 0 }, // wait=48.75ms -> dispatched immediately
    quantizeBeats: 1,
    onDispatch: () => {},
    onCancelDispatched: () => {
      futureDispatchedCancelled += 1;
    },
  });
  assert.equal(hFuture.status, 'dispatched');
  scheduler.cancelByGroup('deck-A-dispatched');
  assert.equal(futureDispatchedCancelled, 1);
  assert.equal(hFuture.status, 'cancelled');

  // Part B: rescheduleOnMasterTempoChange (128 BPM: playbackRate 1.0 -> 1.25 while queued)
  const deckClock = new DeckTransportClock();
  deckClock.setMetadata({ durationSec: 180, bpm: 128, beatOffsetSec: 0 });
  vClock.nowSec = 10.0;
  deckClock.start(10.0, 0.04); // +40 ms past beat 0 -> targetBeat = 1, initial target = 10.42875

  const reschedDispatches: number[] = [];
  const hTempo = scheduler.scheduleQuantized({
    groupKey: 'deck-A-tempo-test',
    masterDeckId: 'A',
    master: snapshotFromDeckClock(deckClock, vClock.nowSec),
    quantizeBeats: 1,
    onDispatch: (t) => reschedDispatches.push(t),
  });
  const initialTarget = hTempo.targetCtxTime;
  assert.ok(Math.abs(initialTarget - 10.42875) < 1e-6);

  // Advance 100 ms to 10.10 s, speed master up to 1.25x, and reschedule
  vClock.advanceTo(10.1);
  deckClock.setPlaybackRate(1.25, 10.1);
  const updatedCount = scheduler.rescheduleOnMasterTempoChange(
    'A',
    snapshotFromDeckClock(deckClock, 10.1)
  );
  assert.equal(updatedCount, 1);

  // Remaining beats at t=10.1: 1 - (0.14 / 0.46875) = 0.7013333 beats; at 1.25x -> 0.263 s -> 10.363 s
  const expectedNewTarget = 10.1 + (1 - 0.14 / (60 / 128)) * ((60 / 128) / 1.25);
  assert.ok(
    Math.abs(hTempo.targetCtxTime - expectedNewTarget) < 1e-6,
    `Expected rescheduled target ${expectedNewTarget.toFixed(6)}, got ${hTempo.targetCtxTime.toFixed(6)}`
  );
  assert.ok(hTempo.targetCtxTime < initialTarget - 0.06, 'Speeding up master must pull targetCtxTime earlier');

  vClock.advanceTo(10.3);
  assert.equal(reschedDispatches.length, 1);
  assert.ok(Math.abs((reschedDispatches[0] ?? 0) - expectedNewTarget) < 1e-6);

  console.log(
    `  [GROUP+TEMPO] groupCancel=1 dispatchedCancel=1 tempoShift=${initialTarget.toFixed(5)}s->${hTempo.targetCtxTime.toFixed(5)}s`
  );
  scheduler.dispose();
}

function test5AudioContextHostInterruptedAndStaleDrop(): void {
  const vClock = new VirtualClock();
  vClock.nowSec = 2.0;

  const mockCtx = new MockHostAudioContext();
  mockCtx.currentTime = 2.0;

  const hostEnv: AudioContextHostEnvironment = {
    createAudioContext: () => mockCtx,
    setTimeout: (cb, ms) => vClock.setTimeout(cb, ms) as HostTimerId,
    clearTimeout: (id) => vClock.clearTimeout(id),
    nowMs: () => Math.round(vClock.nowSec * 1000),
    isDocumentHidden: () => false,
  };

  const host = new AudioContextHost({ environment: hostEnv });
  host.ensureContext();
  assert.equal(host.isClockActive(), true);

  const scheduler = createSchedulerFromAudioContextHost(host, {
    setTimeout: vClock.setTimeout,
    clearTimeout: vClock.clearTimeout,
  });

  let dispatchedCount = 0;
  let droppedStaleCount = 0;

  // Queue an action 428.75 ms in the future (targetCtxTime = 2.42875 s)
  const handle = scheduler.scheduleQuantized({
    groupKey: 'ios-interrupt-pad',
    master: { isPlaying: true, trackNowSec: 0.04, playbackRate: 1.0, bpm: 128, beatOffsetSec: 0 },
    quantizeBeats: 1,
    onDispatch: () => {
      dispatchedCount += 1;
    },
    onDropStale: () => {
      droppedStaleCount += 1;
    },
  });

  assert.equal(handle.status, 'queued');
  assert.equal(scheduler.getDiagnostics().hasActiveTimer, true);

  // Trigger OS interruption (e.g. incoming iPhone call / Siri)
  mockCtx.setState('interrupted');
  assert.equal(host.isClockActive(), false);
  assert.equal(
    scheduler.getDiagnostics().hasActiveTimer,
    false,
    'Scheduler must immediately clear timer on AudioContextHost interrupted'
  );
  assert.equal(vClock.activeTimerCount(), 0);

  // Simulate 10 full virtual seconds while interrupted -> strictly 0 ticks!
  const ticksAtInterrupt = scheduler.getDiagnostics().tickCount;
  vClock.advanceBy(10.0);
  assert.equal(
    scheduler.getDiagnostics().tickCount,
    ticksAtInterrupt,
    'Scheduler must execute 0 ticks while AudioContextHost is interrupted'
  );
  assert.equal(dispatchedCount, 0);

  // Resume AudioContext +2.0 s later (audio clock jumped to 4.0 s -> action at 2.42875 s is 1.57 s overdue > 150 ms)
  mockCtx.currentTime = 4.0;
  mockCtx.setState('running');

  assert.equal(host.isClockActive(), true);
  assert.equal(handle.status, 'dropped');
  assert.equal(droppedStaleCount, 1, 'Overdue (>150 ms) one-shot action must receive onDropStale');
  assert.equal(dispatchedCount, 0, 'Overdue one-shot action must NEVER fire late after interruption');
  assert.equal(scheduler.getDiagnostics().hasActiveTimer, false);

  console.log(
    `  [HOST-INT] interruptedTimers=0 ticksDuring10sOutage=0 staleDropped=${droppedStaleCount} lateFires=${dispatchedCount}`
  );

  scheduler.dispose();
  host.dispose();
}

function test6LatencyCompensationAndStaticHygiene(): void {
  // Normal iOS Core Audio hardware latencies
  const iosComp = getOutputLatencyCompensation({ baseLatency: 0.0027, outputLatency: 0.0087 });
  assert.ok(Math.abs(iosComp.baseLatencySec - 0.0027) < 1e-9);
  assert.ok(Math.abs(iosComp.outputLatencySec - 0.0087) < 1e-9);
  assert.ok(Math.abs(iosComp.totalLatencySec - 0.0114) < 1e-9);

  const visualTime = getCompensatedVisualTime(10.0, iosComp);
  assert.ok(Math.abs(visualTime - (10.0 - 0.0114)) < 1e-9);
  assert.equal(getCompensatedVisualTime(0.005, iosComp), 0);

  // Anomalies: NaN, negative, huge 5.0 s -> safely sanitized & clamped to 0.250 s
  const nanComp = getOutputLatencyCompensation({ baseLatency: Number.NaN, outputLatency: -1 });
  assert.equal(nanComp.totalLatencySec, 0);

  const hugeComp = getOutputLatencyCompensation({ baseLatency: 5.0, outputLatency: 1.0 });
  assert.equal(hugeComp.totalLatencySec, MAX_LATENCY_COMPENSATION_SEC);

  const nullComp = getOutputLatencyCompensation(null);
  assert.equal(nullComp.totalLatencySec, 0);

  // Static Layer 1 hygiene audit
  const files = ['src/audio/QuantizeMath.ts', 'src/audio/QuantizedLookaheadScheduler.ts'];
  const forbiddenLayerRe = /from\s+['"].*(\/ui\/|\/platform\/|@capacitor)/;
  const forbiddenAnyRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore/;
  const forbiddenTodoRe = /\/\/\s*TODO\b/;
  const forbiddenParamValueRe = /\.(gain|frequency|Q|playbackRate|detune)\.value\s*=/;
  const forbiddenWallClockRe = /\b(?:Date\.now|performance\.now)\s*\(/;
  const forbiddenIntervalRe = /\bsetInterval\b/;

  for (const rel of files) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    assert.ok(!forbiddenLayerRe.test(code), `Layer 1 import violation in ${rel}`);
    assert.ok(!forbiddenAnyRe.test(raw), `Forbidden any / ts-ignore in ${rel}`);
    assert.ok(!forbiddenTodoRe.test(raw), `Forbidden TODO comment in ${rel}`);
    assert.ok(!forbiddenParamValueRe.test(code), `Direct AudioParam .value = write in ${rel}`);
    assert.ok(!forbiddenWallClockRe.test(code), `Forbidden Date.now()/performance.now() in ${rel}`);
    assert.ok(!forbiddenIntervalRe.test(raw), `Forbidden setInterval in ${rel}`);
  }

  console.log(
    `  [LATENCY+AUDIT] iosTotal=${(iosComp.totalLatencySec * 1000).toFixed(2)}ms anomalyClamp=${(hugeComp.totalLatencySec * 1000).toFixed(0)}ms layer1Audit=CLEAN`
  );
}

function main(): void {
  test1Matrix128Bpm();
  test2TempoScalingNegativeOffsetDivisionsAndPaused();
  test3VirtualClockLookaheadZeroJitter();
  test4CancelByGroupAndTempoReschedule();
  test5AudioContextHostInterruptedAndStaleDrop();
  test6LatencyCompensationAndStaticHygiene();
  console.log('ALL_STEP20_06_QUANTIZE_SCHEDULER_INVARIANTS_PASSED');
}

main();

/**
 * ARTSS DJ CREATOR — Dedicated Lookahead Scheduler Clock Worker
 *
 * Emits a steady 22 ms heartbeat using self-correcting setTimeout inside a Web Worker.
 * Immune to browser rAF throttling when iOS Safari / Capacitor is backgrounded or locked.
 * Never schedules audio directly — only wakes LookaheadScheduler to schedule onto AudioContext.currentTime.
 */

interface ClockCommand {
  type: 'start' | 'stop' | 'setIntervalMs';
  intervalMs?: number;
}

let running = false;
let intervalMs = 22;
let timerId: ReturnType<typeof setTimeout> | null = null;
let expectedMs = 0;

function clearTimer(): void {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

function scheduleNext(): void {
  if (!running) return;
  const now = performance.now();
  const drift = now - expectedMs;
  expectedMs += intervalMs;
  if (drift > intervalMs * 4) {
    expectedMs = now + intervalMs;
  }
  self.postMessage({ type: 'tick', nowMs: now, driftMs: drift });
  const delay = Math.max(4, intervalMs - Math.max(0, drift));
  timerId = setTimeout(scheduleNext, delay);
}

self.onmessage = (event: MessageEvent<ClockCommand>) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'setIntervalMs' && typeof msg.intervalMs === 'number') {
    intervalMs = Math.max(10, Math.min(50, Math.round(msg.intervalMs)));
    return;
  }
  if (msg.type === 'start') {
    if (running) return;
    running = true;
    expectedMs = performance.now() + intervalMs;
    timerId = setTimeout(scheduleNext, intervalMs);
    return;
  }
  if (msg.type === 'stop') {
    running = false;
    clearTimer();
  }
};

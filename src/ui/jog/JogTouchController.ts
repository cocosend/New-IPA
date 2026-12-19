/**
 * ARTSS DJ CREATOR — Multi-Touch CDJ-3000X Jog Controller (Step 14)
 *
 * Features:
 * - Independent `activePointerId` tracking for Deck A & Deck B (true simultaneous multi-touch).
 * - iOS Safari hardened: `touch-action: none`, safe `setPointerCapture()`.
 * - Zone dispatch via pure `classifyJogZone()`:
 *     * `SPINDLE_DEADZONE` (< 10% R): ignored to eliminate center atan2 flips.
 *     * `VINYL_CENTER` (10%..70% R): hold/scratch + WSOLA scratch-bypass + motor spring release.
 *     * `PITCH_RIM` (70%..105% R): smooth pitch-bend without stopping playback (respects Soft Takeover).
 * - Long-Press (600 ms) quick skin selector:
 *     * Triggers ONLY when paused (`!isPlaying`), in `VINYL_CENTER`, with displacement < 8 px.
 *     * Any movement >= 8 px immediately cancels the timer and engages normal vinyl scrub.
 * - Preserves Shift+click Needle Drop, double-tap Vinyl Brake, and wheel scrubbing.
 */

import type { DeckId } from '../../types';
import {
  JOG_LONG_PRESS_MOVE_LIMIT_PX,
  JOG_LONG_PRESS_MS,
  classifyJogZone,
  wrapAngleDelta,
  type JogZone,
} from './jogKinematics';

export interface LongPressState {
  timer: ReturnType<typeof setTimeout> | null;
  deckId: DeckId | null;
  startX: number;
  startY: number;
  armed: boolean;
  fired: boolean;
}

/**
 * Deterministic long-press state machine shared by DOM controller & headless unit tests.
 */
export class JogLongPressTracker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private deckId: DeckId | null = null;
  private startX = 0;
  private startY = 0;
  private armed = false;
  private fired = false;

  public get isArmed(): boolean {
    return this.armed;
  }

  public get hasFired(): boolean {
    return this.fired;
  }

  public arm(
    deckId: DeckId,
    zone: JogZone,
    isPlaying: boolean,
    clientX: number,
    clientY: number,
    onFire: (deckId: DeckId) => void,
    delayMs = JOG_LONG_PRESS_MS
  ): boolean {
    this.cancel();
    // Strictly block long-press during playback or outside VINYL_CENTER
    if (isPlaying || zone !== 'VINYL_CENTER') {
      return false;
    }
    this.deckId = deckId;
    this.startX = clientX;
    this.startY = clientY;
    this.armed = true;
    this.fired = false;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.armed || !this.deckId) return;
      const target = this.deckId;
      this.armed = false;
      this.fired = true;
      onFire(target);
    }, delayMs);
    return true;
  }

  /**
   * Returns true if movement >= 8 px canceled an armed long-press timer.
   */
  public notifyMove(clientX: number, clientY: number): boolean {
    if (!this.armed) return false;
    const dist = Math.hypot(clientX - this.startX, clientY - this.startY);
    if (dist >= JOG_LONG_PRESS_MOVE_LIMIT_PX) {
      this.cancel();
      return true;
    }
    return false;
  }

  public cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.armed = false;
    this.deckId = null;
  }

  public resetFired(): void {
    this.fired = false;
  }
}

export interface JogTouchCallbacks {
  hasTrack(deckId: DeckId): boolean;
  isPlaying(deckId: DeckId): boolean;
  onPromptLoad(deckId: DeckId): void;
  onSelectDeck(deckId: DeckId): void;
  onVinylStart(deckId: DeckId, initialAngleRad: number): void;
  onVinylMove(deckId: DeckId, deltaRad: number, dtSec: number): void;
  onVinylEnd(deckId: DeckId): void;
  onRimStart(deckId: DeckId): void;
  onRimMove(deckId: DeckId, deltaRad: number, dtSec: number): void;
  onRimEnd(deckId: DeckId): void;
  onNeedleDrop(deckId: DeckId, progress01: number): void;
  onNeedleEnd(deckId: DeckId): void;
  onDoubleTapBrake(deckId: DeckId): void;
  onLongPressSkin(deckId: DeckId): void;
  onWheelScrub(deckId: DeckId, deltaDeg: number): void;
}

interface ActiveDeckPointer {
  pointerId: number;
  deckId: DeckId;
  mode: 'vinyl' | 'rim' | 'needle';
  lastAngleRad: number;
  lastTimeMs: number;
  inDeadzone: boolean;
  hasMovedScrub: boolean;
  startX: number;
  startY: number;
}

export class JogTouchController {
  private readonly callbacks: JogTouchCallbacks;
  private readonly activeByDeck: Record<DeckId, ActiveDeckPointer | null> = { A: null, B: null };
  private readonly pointerToDeck = new Map<number, DeckId>();
  private readonly longPressByDeck: Record<DeckId, JogLongPressTracker> = {
    A: new JogLongPressTracker(),
    B: new JogLongPressTracker(),
  };
  private readonly lastCenterTapMs: Record<DeckId, number> = { A: 0, B: 0 };
  private abort = new AbortController();

  constructor(callbacks: JogTouchCallbacks) {
    this.callbacks = callbacks;
  }

  public isDeckTouched(deckId: DeckId): boolean {
    return this.activeByDeck[deckId] !== null;
  }

  public getActiveTouchFlags(): { readonly A: boolean; readonly B: boolean } {
    return {
      A: this.activeByDeck.A !== null,
      B: this.activeByDeck.B !== null,
    };
  }

  public bindShells(shells: Iterable<HTMLElement>): void {
    this.unbindAll();
    const sig = this.abort.signal;

    for (const shell of shells) {
      const deckId = shell.dataset.jog as DeckId;
      if (deckId !== 'A' && deckId !== 'B') continue;

      shell.style.touchAction = 'none';

      shell.addEventListener(
        'pointerdown',
        (e: PointerEvent) => this.handlePointerDown(shell, deckId, e),
        { signal: sig }
      );
      shell.addEventListener(
        'pointermove',
        (e: PointerEvent) => this.handlePointerMove(shell, e),
        { signal: sig }
      );
      const endFn = (e: PointerEvent) => this.handlePointerEnd(e);
      shell.addEventListener('pointerup', endFn, { signal: sig });
      shell.addEventListener('pointercancel', endFn, { signal: sig });
      shell.addEventListener(
        'wheel',
        (e: WheelEvent) => {
          if (!this.callbacks.hasTrack(deckId)) return;
          e.preventDefault();
          const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          if (Math.abs(rawDelta) < 0.5) return;
          const deltaDeg = Math.max(-72, Math.min(72, rawDelta * 0.45));
          this.callbacks.onWheelScrub(deckId, deltaDeg);
        },
        { passive: false, signal: sig }
      );
    }
  }

  private handlePointerDown(shell: HTMLElement, deckId: DeckId, e: PointerEvent): void {
    e.preventDefault();
    if (!this.callbacks.hasTrack(deckId)) {
      this.callbacks.onPromptLoad(deckId);
      return;
    }

    // Ignore secondary pointer on the same deck (allow independent simultaneous A & B!)
    if (this.activeByDeck[deckId] !== null) {
      return;
    }

    this.callbacks.onSelectDeck(deckId);

    const rect = shell.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const radius = rect.width * 0.5;
    const angle = Math.atan2(dy, dx);
    const zone = classifyJogZone(dx, dy, radius);

    if (zone === 'OUTSIDE') return;

    try {
      shell.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic pointers without capture support
    }

    if (e.shiftKey) {
      const needleProg = (((angle + Math.PI * 0.5) / (Math.PI * 2)) % 1 + 1) % 1;
      const ptr: ActiveDeckPointer = {
        pointerId: e.pointerId,
        deckId,
        mode: 'needle',
        lastAngleRad: angle,
        lastTimeMs: performance.now(),
        inDeadzone: false,
        hasMovedScrub: true,
        startX: e.clientX,
        startY: e.clientY,
      };
      this.activeByDeck[deckId] = ptr;
      this.pointerToDeck.set(e.pointerId, deckId);
      this.callbacks.onNeedleDrop(deckId, needleProg);
      return;
    }

    // Double-tap center hub triggers vinyl brake
    if (Math.hypot(dx, dy) < radius * 0.36 && this.callbacks.isPlaying(deckId)) {
      const now = performance.now();
      if (now - this.lastCenterTapMs[deckId] < 320) {
        this.lastCenterTapMs[deckId] = 0;
        this.callbacks.onDoubleTapBrake(deckId);
        return;
      }
      this.lastCenterTapMs[deckId] = now;
    }

    const mode: 'vinyl' | 'rim' = zone === 'PITCH_RIM' ? 'rim' : 'vinyl';
    const ptr: ActiveDeckPointer = {
      pointerId: e.pointerId,
      deckId,
      mode,
      lastAngleRad: angle,
      lastTimeMs: performance.now(),
      inDeadzone: zone === 'SPINDLE_DEADZONE',
      hasMovedScrub: false,
      startX: e.clientX,
      startY: e.clientY,
    };
    this.activeByDeck[deckId] = ptr;
    this.pointerToDeck.set(e.pointerId, deckId);

    if (mode === 'vinyl') {
      const lp = this.longPressByDeck[deckId];
      lp.resetFired();
      // Arm 600ms quick skin selector ONLY on paused VINYL_CENTER
      lp.arm(
        deckId,
        zone,
        this.callbacks.isPlaying(deckId),
        e.clientX,
        e.clientY,
        (targetDeck) => {
          // Cancel active vinyl hold cleanly before opening Pro drawer
          const active = this.activeByDeck[targetDeck];
          if (active) {
            this.pointerToDeck.delete(active.pointerId);
            this.activeByDeck[targetDeck] = null;
          }
          this.callbacks.onVinylEnd(targetDeck);
          this.callbacks.onLongPressSkin(targetDeck);
        }
      );
      this.callbacks.onVinylStart(deckId, angle);
    } else {
      this.callbacks.onRimStart(deckId);
    }
  }

  private handlePointerMove(shell: HTMLElement, e: PointerEvent): void {
    const deckId = this.pointerToDeck.get(e.pointerId);
    if (!deckId) return;
    const ptr = this.activeByDeck[deckId];
    if (!ptr || ptr.pointerId !== e.pointerId) return;

    const rect = shell.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const radius = rect.width * 0.5;
    const angle = Math.atan2(dy, dx);

    if (ptr.mode === 'needle') {
      const needleProg = (((angle + Math.PI * 0.5) / (Math.PI * 2)) % 1 + 1) % 1;
      this.callbacks.onNeedleDrop(deckId, needleProg);
      return;
    }

    if (ptr.mode === 'vinyl') {
      // Any movement >= 8 px immediately cancels long-press and engages regular scrub
      if (this.longPressByDeck[deckId].notifyMove(e.clientX, e.clientY)) {
        ptr.hasMovedScrub = true;
      }
    }

    const zone = classifyJogZone(dx, dy, radius);
    if (zone === 'SPINDLE_DEADZONE') {
      // Protect against atan2 center jumps: hold previous angle cleanly while inside spindle
      ptr.inDeadzone = true;
      ptr.lastTimeMs = performance.now();
      return;
    }
    if (ptr.inDeadzone) {
      // Re-anchor smoothly when exiting spindle deadzone (0 jump)
      ptr.inDeadzone = false;
      ptr.lastAngleRad = angle;
      ptr.lastTimeMs = performance.now();
      return;
    }

    const now = performance.now();
    const dtSec = Math.max(0.002, Math.min(0.12, (now - ptr.lastTimeMs) / 1000));
    const deltaRad = wrapAngleDelta(ptr.lastAngleRad, angle);
    ptr.lastAngleRad = angle;
    ptr.lastTimeMs = now;

    if (ptr.mode === 'vinyl') {
      // Wait for >= 8px drag only if long-press is still armed on a paused deck
      if (this.longPressByDeck[deckId].isArmed) {
        return;
      }
      ptr.hasMovedScrub = true;
      this.callbacks.onVinylMove(deckId, deltaRad, dtSec);
    } else {
      this.callbacks.onRimMove(deckId, deltaRad, dtSec);
    }
  }

  private handlePointerEnd(e: PointerEvent): void {
    const deckId = this.pointerToDeck.get(e.pointerId);
    if (!deckId) return;
    const ptr = this.activeByDeck[deckId];
    if (!ptr || ptr.pointerId !== e.pointerId) return;

    this.pointerToDeck.delete(e.pointerId);
    this.activeByDeck[deckId] = null;
    this.longPressByDeck[deckId].cancel();

    if (ptr.mode === 'needle') {
      this.callbacks.onNeedleEnd(deckId);
    } else if (ptr.mode === 'vinyl') {
      this.callbacks.onVinylEnd(deckId);
    } else {
      this.callbacks.onRimEnd(deckId);
    }
  }

  public unbindAll(): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.longPressByDeck.A.cancel();
    this.longPressByDeck.B.cancel();
    this.pointerToDeck.clear();
    this.activeByDeck.A = null;
    this.activeByDeck.B = null;
  }

  public dispose(): void {
    this.unbindAll();
  }
}

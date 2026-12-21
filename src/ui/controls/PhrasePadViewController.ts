/**
 * ARTSS DJ CREATOR — Phrase Pad Grid UI Controller (Step 12 of 15)
 *
 * Pure zero-React TypeScript controller wiring 4 Auto-Phrase pads (`ВОКАЛ`, `ХУК`, `РАЗГОН`, `ГРУВ`)
 * per deck to `PhrasePadController`, `MultiTouchManager`, and `HapticsController`:
 *  - Strictly zero `click` listeners (`pointerdown` / `pointerup` / `pointercancel` via `MultiTouchManager`)
 *  - Strictly zero repeating timers or internal render loops
 *  - Zero-thrash `tickProgress(nowCtxTime, outputLatencySec)`: writes ONLY `--pad-progress` /
 *    `--pad-countdown` CSS custom properties on active/queued pads (0 DOM writes when idle)
 *  - Bridges phrase lifecycle events to Taptic Engine haptics and optional waveform highlight callback
 */

import type { DeckId, PhraseSlot, PhraseSlotIndex } from '../../contracts';
import type {
  PhraseBarLength,
  PhrasePadController,
  PhrasePadEvent,
} from '../../audio/PhrasePadController';
import type { HapticsController } from '../input/HapticsController';
import type {
  MultiTouchManager,
  PointerSurfaceElementLike,
} from '../input/MultiTouchManager';

export interface PhraseStyleLike {
  setProperty(name: string, value: string): void;
}

export interface PhraseDomElementLike extends PointerSurfaceElementLike {
  readonly style?: PhraseStyleLike;
  setAttribute?(name: string, value: string): void;
  textContent?: string | null;
}

export interface PhraseTextElementLike {
  textContent: string | null;
  setAttribute?(name: string, value: string): void;
}

export interface PhrasePadElementRefs {
  readonly slotIndex: PhraseSlotIndex;
  readonly root: PhraseDomElementLike;
  readonly padSurface: PhraseDomElementLike;
  readonly pinButton?: PhraseDomElementLike;
  readonly altButton?: PhraseDomElementLike;
  readonly nudgePrevButton?: PhraseDomElementLike;
  readonly nudgeNextButton?: PhraseDomElementLike;
  readonly len2Button?: PhraseDomElementLike;
  readonly len4Button?: PhraseDomElementLike;
  readonly len8Button?: PhraseDomElementLike;
  readonly modeButton?: PhraseDomElementLike;
  readonly loopButton?: PhraseDomElementLike;
  readonly labelEl?: PhraseTextElementLike;
  readonly metaEl?: PhraseTextElementLike;
  readonly pinBadgeEl?: PhraseTextElementLike;
  readonly modeBadgeEl?: PhraseTextElementLike;
}

export interface PhrasePadViewControllerOptions {
  readonly deckId: DeckId;
  readonly controller: PhrasePadController;
  readonly multiTouch: MultiTouchManager;
  readonly haptics: HapticsController;
  readonly pads: readonly PhrasePadElementRefs[];
  readonly onHighlightWaveformPhrase?: (deckId: DeckId, slot: PhraseSlot | null) => void;
}

interface PadCacheEntry {
  readonly refs: PhrasePadElementRefs;
  lastState: string;
  lastPinned: string;
  lastLabel: string;
  lastMeta: string;
  lastMode: string;
  lastLoop: string;
  lastBars: string;
  lastProgressCss: string;
  lastCountdownCss: string;
  lastQueuedCss: string;
  progressDirty: boolean;
}

function formatPadMeta(slot: PhraseSlot): string {
  if (slot.state === 'empty') return '—';
  if (slot.state === 'analyzing') return 'АНАЛИЗ…';
  const barsPart = slot.bars > 0 ? `${slot.bars}Т` : '';
  const altIndex = (slot.activeAlternativeIndex ?? 0) + 1;
  const altCount = Math.max(1, slot.alternatives.length);
  const altPart = !slot.isPinned && altCount > 1 ? ` · ${altIndex}/${altCount}` : '';
  const pinPart = slot.isPinned ? ' · PIN' : '';
  return `${barsPart}${altPart}${pinPart}`.trim() || '—';
}

function setAttrIfPresent(
  el: { setAttribute?(name: string, value: string): void } | undefined,
  name: string,
  value: string
): void {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

export class PhrasePadViewController {
  private readonly deckId: DeckId;
  private readonly controller: PhrasePadController;
  private readonly multiTouch: MultiTouchManager;
  private readonly haptics: HapticsController;
  private readonly onHighlightWaveformPhrase?: (deckId: DeckId, slot: PhraseSlot | null) => void;

  private readonly entries: Partial<Record<PhraseSlotIndex, PadCacheEntry>> = {};
  private readonly detachers: Array<() => void> = [];
  private unsubState: (() => void) | null = null;
  private unsubEvent: (() => void) | null = null;
  private disposed = false;

  constructor(options: PhrasePadViewControllerOptions) {
    this.deckId = options.deckId;
    this.controller = options.controller;
    this.multiTouch = options.multiTouch;
    this.haptics = options.haptics;
    this.onHighlightWaveformPhrase = options.onHighlightWaveformPhrase;

    for (let i = 0; i < options.pads.length; i++) {
      const refs = options.pads[i];
      if (!refs) continue;
      this.bindPadRefs(refs);
    }

    this.unsubState = this.controller.subscribe(() => {
      this.syncStaticAttributes();
    });
    this.unsubEvent = this.controller.onEvent((event) => {
      this.handleControllerEvent(event);
    });

    this.syncStaticAttributes();
  }

  private bindPadRefs(refs: PhrasePadElementRefs): void {
    const idx = refs.slotIndex;
    const entry: PadCacheEntry = {
      refs,
      lastState: '',
      lastPinned: '',
      lastLabel: '',
      lastMeta: '',
      lastMode: '',
      lastLoop: '',
      lastBars: '',
      lastProgressCss: '0',
      lastCountdownCss: '0',
      lastQueuedCss: '0',
      progressDirty: false,
    };
    this.entries[idx] = entry;

    // Primary pad trigger surface: strictly pointerdown / pointerup / pointercancel
    this.detachers.push(
      this.multiTouch.registerSurface(refs.padSurface, {
        controlId: `phrase-pad:${this.deckId}:${idx}`,
        singlePointerOnly: true,
        onDown: () => {
          this.controller.onPadPointerDown(this.deckId, idx);
        },
        onUp: () => {
          this.controller.onPadPointerUp(this.deckId, idx);
        },
        onCancel: () => {
          this.controller.onPadPointerCancel(this.deckId, idx);
        },
      })
    );

    if (refs.pinButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(refs.pinButton, {
          controlId: `phrase-pin:${this.deckId}:${idx}`,
          singlePointerOnly: true,
          onDown: () => {
            this.controller.togglePin(this.deckId, idx);
          },
        })
      );
    }

    if (refs.altButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(refs.altButton, {
          controlId: `phrase-alt:${this.deckId}:${idx}`,
          singlePointerOnly: true,
          onDown: () => {
            const updated = this.controller.cycleAlternative(this.deckId, idx, 1);
            this.onHighlightWaveformPhrase?.(this.deckId, updated);
          },
        })
      );
    }

    if (refs.nudgePrevButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(refs.nudgePrevButton, {
          controlId: `phrase-nudge:${this.deckId}:${idx}:prev`,
          singlePointerOnly: true,
          onDown: () => {
            const updated = this.controller.nudgePhraseBars(this.deckId, idx, -1);
            this.onHighlightWaveformPhrase?.(this.deckId, updated);
          },
        })
      );
    }

    if (refs.nudgeNextButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(refs.nudgeNextButton, {
          controlId: `phrase-nudge:${this.deckId}:${idx}:next`,
          singlePointerOnly: true,
          onDown: () => {
            const updated = this.controller.nudgePhraseBars(this.deckId, idx, 1);
            this.onHighlightWaveformPhrase?.(this.deckId, updated);
          },
        })
      );
    }

    const bindLengthButton = (
      btn: PhraseDomElementLike | undefined,
      bars: PhraseBarLength
    ): void => {
      if (!btn) return;
      this.detachers.push(
        this.multiTouch.registerSurface(btn, {
          controlId: `phrase-len:${this.deckId}:${idx}:${bars}`,
          singlePointerOnly: true,
          onDown: () => {
            const updated = this.controller.scalePhraseLength(this.deckId, idx, bars);
            this.onHighlightWaveformPhrase?.(this.deckId, updated);
          },
        })
      );
    };

    bindLengthButton(refs.len2Button, 2);
    bindLengthButton(refs.len4Button, 4);
    bindLengthButton(refs.len8Button, 8);

    if (refs.modeButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(refs.modeButton, {
          controlId: `phrase-mode:${this.deckId}:${idx}`,
          singlePointerOnly: true,
          onDown: () => {
            const cur = this.controller.getSlot(this.deckId, idx).triggerMode;
            this.controller.setPadTriggerMode(this.deckId, idx, cur === 'latch' ? 'gate' : 'latch');
            this.haptics.pulseSoftUi();
          },
        })
      );
    }

    if (refs.loopButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(refs.loopButton, {
          controlId: `phrase-loop:${this.deckId}:${idx}`,
          singlePointerOnly: true,
          onDown: () => {
            const cur = Boolean(this.controller.getSlot(this.deckId, idx).loop);
            this.controller.setPadLoop(this.deckId, idx, !cur);
            this.haptics.pulseSoftUi();
          },
        })
      );
    }
  }

  private handleControllerEvent(event: PhrasePadEvent): void {
    if (this.disposed) return;
    if (event.type === 'settings_changed') return;
    if (event.deckId !== this.deckId) return;

    switch (event.type) {
      case 'pad_launched':
        this.haptics.pulsePadLaunch();
        this.onHighlightWaveformPhrase?.(
          this.deckId,
          this.controller.getSlot(this.deckId, event.slotIndex)
        );
        break;
      case 'pad_queued':
        this.haptics.pulseSoftUi();
        this.onHighlightWaveformPhrase?.(
          this.deckId,
          this.controller.getSlot(this.deckId, event.slotIndex)
        );
        break;
      case 'pad_stopped':
      case 'pad_cancelled': {
        const activeSlot = this.findActiveOrQueuedSlot();
        this.onHighlightWaveformPhrase?.(this.deckId, activeSlot);
        break;
      }
      case 'pad_pinned':
      case 'pad_unpinned':
      case 'alt_cycled':
      case 'phrase_nudged':
      case 'phrase_scaled':
        this.haptics.pulseSoftUi();
        break;
      case 'pin_pool_full':
        this.haptics.pulseHardKillOrDrop();
        break;
    }
  }

  private findActiveOrQueuedSlot(): PhraseSlot | null {
    const slots = this.controller.getDeckSlots(this.deckId);
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s && (s.state === 'playing' || s.state === 'queued')) {
        return s;
      }
    }
    return null;
  }

  private syncStaticAttributes(): void {
    if (this.disposed) return;
    const slots = this.controller.getDeckSlots(this.deckId);

    for (let i = 0; i < 4; i++) {
      const idx = i as PhraseSlotIndex;
      const entry = this.entries[idx];
      const slot = slots[idx];
      if (!entry || !slot) continue;

      const { refs } = entry;
      const stateStr = slot.state;
      if (entry.lastState !== stateStr) {
        entry.lastState = stateStr;
        setAttrIfPresent(refs.root, 'data-state', stateStr);
        setAttrIfPresent(refs.padSurface, 'data-state', stateStr);
      }

      const pinnedStr = slot.isPinned ? 'true' : 'false';
      if (entry.lastPinned !== pinnedStr) {
        entry.lastPinned = pinnedStr;
        setAttrIfPresent(refs.root, 'data-pinned', pinnedStr);
        setAttrIfPresent(refs.pinButton, 'data-active', pinnedStr);
        setAttrIfPresent(refs.pinButton, 'aria-pressed', pinnedStr);
        if (refs.pinBadgeEl) {
          refs.pinBadgeEl.textContent = slot.isPinned ? 'PIN' : '';
        }
      }

      if (entry.lastLabel !== slot.label) {
        entry.lastLabel = slot.label;
        if (refs.labelEl) {
          refs.labelEl.textContent = slot.label;
        }
      }

      const metaStr = formatPadMeta(slot);
      if (entry.lastMeta !== metaStr) {
        entry.lastMeta = metaStr;
        if (refs.metaEl) {
          refs.metaEl.textContent = metaStr;
        }
      }

      const modeStr = slot.triggerMode;
      if (entry.lastMode !== modeStr) {
        entry.lastMode = modeStr;
        setAttrIfPresent(refs.root, 'data-trigger-mode', modeStr);
        setAttrIfPresent(refs.modeButton, 'data-mode', modeStr);
        if (refs.modeBadgeEl) {
          refs.modeBadgeEl.textContent = modeStr === 'gate' ? 'GATE' : 'LATCH';
        }
      }

      const loopStr = slot.loop ? 'true' : 'false';
      if (entry.lastLoop !== loopStr) {
        entry.lastLoop = loopStr;
        setAttrIfPresent(refs.loopButton, 'data-active', loopStr);
        setAttrIfPresent(refs.loopButton, 'aria-pressed', loopStr);
      }

      const barsStr = String(slot.bars);
      if (entry.lastBars !== barsStr) {
        entry.lastBars = barsStr;
        setAttrIfPresent(refs.len2Button, 'data-active', slot.bars === 2 ? 'true' : 'false');
        setAttrIfPresent(refs.len4Button, 'data-active', slot.bars === 4 ? 'true' : 'false');
        setAttrIfPresent(refs.len8Button, 'data-active', slot.bars === 8 ? 'true' : 'false');
      }
    }
  }

  /**
   * Zero-thrash GPU-composited progress update invoked by the host render loop.
   * Writes ONLY `--pad-progress`, `--pad-countdown`, and `--pad-queued` on active/queued pads.
   * Performs STRICTLY ZERO DOM writes when all pads are idle.
   *
   * @returns Number of CSS custom property writes performed in this tick.
   */
  public tickProgress(nowCtxTime: number, outputLatencySec = 0): number {
    if (this.disposed) return 0;
    let writes = 0;

    for (let i = 0; i < 4; i++) {
      const idx = i as PhraseSlotIndex;
      const entry = this.entries[idx];
      if (!entry) continue;

      const slot = this.controller.getSlot(this.deckId, idx);
      const style = entry.refs.root.style;
      if (!style) continue;

      if (slot.state === 'playing' || slot.state === 'queued') {
        const vis = this.controller.computePadVisualProgress(
          this.deckId,
          idx,
          nowCtxTime,
          outputLatencySec
        );
        const pStr = vis.progress.toFixed(3);
        const cStr = vis.countdownSec.toFixed(2);
        const qStr = vis.queuedRatio.toFixed(3);

        if (entry.lastProgressCss !== pStr) {
          entry.lastProgressCss = pStr;
          style.setProperty('--pad-progress', pStr);
          writes += 1;
        }
        if (entry.lastCountdownCss !== cStr) {
          entry.lastCountdownCss = cStr;
          style.setProperty('--pad-countdown', cStr);
          writes += 1;
        }
        if (entry.lastQueuedCss !== qStr) {
          entry.lastQueuedCss = qStr;
          style.setProperty('--pad-queued', qStr);
          writes += 1;
        }
        entry.progressDirty = true;
      } else if (entry.progressDirty) {
        entry.progressDirty = false;
        if (entry.lastProgressCss !== '0') {
          entry.lastProgressCss = '0';
          style.setProperty('--pad-progress', '0');
          writes += 1;
        }
        if (entry.lastCountdownCss !== '0') {
          entry.lastCountdownCss = '0';
          style.setProperty('--pad-countdown', '0');
          writes += 1;
        }
        if (entry.lastQueuedCss !== '0') {
          entry.lastQueuedCss = '0';
          style.setProperty('--pad-queued', '0');
          writes += 1;
        }
      }
    }

    return writes;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.unsubState) {
      this.unsubState();
      this.unsubState = null;
    }
    if (this.unsubEvent) {
      this.unsubEvent();
      this.unsubEvent = null;
    }
    for (let i = 0; i < this.detachers.length; i++) {
      this.detachers[i]?.();
    }
    this.detachers.length = 0;
  }
}

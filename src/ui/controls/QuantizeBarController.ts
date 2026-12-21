/**
 * ARTSS DJ CREATOR — Compact Quantize & Phrase Bus Bar Controller (Step 12 of 15)
 *
 * Pure zero-React controller strictly wired via `MultiTouchManager` (`pointerdown` only, 0 `click`):
 *  - Quantize selector: `ВЫКЛ | 1/4 | 1/2 | 1 | 4`
 *  - Auto-Ducking cycle: `0 / -3 / -4.5 / -7 dB`
 *  - 110 Hz Sub-Protect HPF toggle (24 dB/oct)
 *  - Bounded 32 MiB Pinned Pool usage readout (`X.X / 32 МБ`)
 */

import type { QuantizeDivision } from '../../contracts';
import type {
  PhrasePadController,
  PhrasePadGlobalState,
} from '../../audio/PhrasePadController';
import type { HapticsController } from '../input/HapticsController';
import type { MultiTouchManager } from '../input/MultiTouchManager';
import type {
  PhraseDomElementLike,
  PhraseTextElementLike,
} from './PhrasePadViewController';

export const QUANTIZE_DIVISION_OPTIONS: readonly QuantizeDivision[] = [0, 0.25, 0.5, 1, 4];

export const QUANTIZE_DIVISION_LABELS: Readonly<Record<QuantizeDivision, string>> = {
  0: 'ВЫКЛ',
  0.25: '1/4',
  0.5: '1/2',
  1: '1',
  4: '4',
};

export const DUCKING_DEPTH_PRESETS_DB: readonly number[] = [0, -3, -4.5, -7];

export interface QuantizeBarElementRefs {
  readonly quantizeButtons?: Readonly<Partial<Record<QuantizeDivision, PhraseDomElementLike>>>;
  readonly duckingButton?: PhraseDomElementLike;
  readonly duckingValueEl?: PhraseTextElementLike;
  readonly subProtectButton?: PhraseDomElementLike;
  readonly poolMeterEl?: PhraseDomElementLike & PhraseTextElementLike;
}

export interface QuantizeBarControllerOptions {
  readonly controller: PhrasePadController;
  readonly multiTouch: MultiTouchManager;
  readonly haptics: HapticsController;
  readonly refs: QuantizeBarElementRefs;
}

function formatDuckingLabel(depthDb: number): string {
  if (!Number.isFinite(depthDb) || depthDb >= 0) return '0 дБ';
  const rounded = Math.abs(depthDb - Math.round(depthDb)) < 0.05
    ? String(Math.round(depthDb))
    : depthDb.toFixed(1);
  return `${rounded} дБ`;
}

function formatPoolMb(bytes: number, limitBytes: number): string {
  const safeBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const safeLimit = Number.isFinite(limitBytes) && limitBytes > 0 ? limitBytes : 32 * 1024 * 1024;
  const usedMb = safeBytes / (1024 * 1024);
  const limitMb = Math.round(safeLimit / (1024 * 1024));
  return `${usedMb.toFixed(1)} / ${limitMb} МБ`;
}

function nextDuckingPreset(currentDb: number): number {
  let closestIndex = 0;
  let minDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < DUCKING_DEPTH_PRESETS_DB.length; i++) {
    const preset = DUCKING_DEPTH_PRESETS_DB[i];
    if (preset === undefined) continue;
    const diff = Math.abs(currentDb - preset);
    if (diff < minDiff) {
      minDiff = diff;
      closestIndex = i;
    }
  }
  const nextIdx = (closestIndex + 1) % DUCKING_DEPTH_PRESETS_DB.length;
  return DUCKING_DEPTH_PRESETS_DB[nextIdx] ?? -4.5;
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

export class QuantizeBarController {
  private readonly controller: PhrasePadController;
  private readonly multiTouch: MultiTouchManager;
  private readonly haptics: HapticsController;
  private readonly refs: QuantizeBarElementRefs;

  private readonly detachers: Array<() => void> = [];
  private unsubState: (() => void) | null = null;
  private lastQuantize: QuantizeDivision | null = null;
  private lastDuckingLabel = '';
  private lastSubProtect: boolean | null = null;
  private lastPoolBytes = -1;
  private disposed = false;

  constructor(options: QuantizeBarControllerOptions) {
    this.controller = options.controller;
    this.multiTouch = options.multiTouch;
    this.haptics = options.haptics;
    this.refs = options.refs;

    this.bindControls();

    this.unsubState = this.controller.subscribe((state) => {
      this.renderState(state);
    });
    this.renderState(this.controller.getState());
  }

  private bindControls(): void {
    const qButtons = this.refs.quantizeButtons;
    if (qButtons) {
      for (let i = 0; i < QUANTIZE_DIVISION_OPTIONS.length; i++) {
        const division = QUANTIZE_DIVISION_OPTIONS[i];
        if (division === undefined) continue;
        const btn = qButtons[division];
        if (!btn) continue;

        if ('textContent' in btn && (!btn.textContent || btn.textContent.trim().length === 0)) {
          btn.textContent = QUANTIZE_DIVISION_LABELS[division];
        }

        this.detachers.push(
          this.multiTouch.registerSurface(btn, {
            controlId: `quantize:${division}`,
            singlePointerOnly: true,
            onDown: () => {
              this.controller.setQuantizeDivision(division);
              this.haptics.pulseSoftUi();
            },
          })
        );
      }
    }

    if (this.refs.duckingButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(this.refs.duckingButton, {
          controlId: 'phrase-ducking',
          singlePointerOnly: true,
          onDown: () => {
            const nextDb = nextDuckingPreset(this.controller.getDuckingDepthDb());
            this.controller.setDuckingDepthDb(nextDb);
            this.haptics.pulseSoftUi();
          },
        })
      );
    }

    if (this.refs.subProtectButton) {
      this.detachers.push(
        this.multiTouch.registerSurface(this.refs.subProtectButton, {
          controlId: 'phrase-sub-protect',
          singlePointerOnly: true,
          onDown: () => {
            this.controller.setSubProtectEnabled(!this.controller.getSubProtectEnabled());
            this.haptics.pulseSoftUi();
          },
        })
      );
    }
  }

  private renderState(state: PhrasePadGlobalState): void {
    if (this.disposed) return;

    if (this.lastQuantize !== state.quantizeDivision) {
      this.lastQuantize = state.quantizeDivision;
      const qButtons = this.refs.quantizeButtons;
      if (qButtons) {
        for (let i = 0; i < QUANTIZE_DIVISION_OPTIONS.length; i++) {
          const division = QUANTIZE_DIVISION_OPTIONS[i];
          if (division === undefined) continue;
          const btn = qButtons[division];
          if (!btn) continue;
          const active = division === state.quantizeDivision ? 'true' : 'false';
          setAttrIfPresent(btn, 'data-active', active);
          setAttrIfPresent(btn, 'aria-pressed', active);
        }
      }
    }

    const duckLabel = formatDuckingLabel(state.duckingDepthDb);
    if (this.lastDuckingLabel !== duckLabel) {
      this.lastDuckingLabel = duckLabel;
      const isActive = state.duckingDepthDb < 0 ? 'true' : 'false';
      setAttrIfPresent(this.refs.duckingButton, 'data-active', isActive);
      if (this.refs.duckingValueEl) {
        this.refs.duckingValueEl.textContent = duckLabel;
      } else if (this.refs.duckingButton && 'textContent' in this.refs.duckingButton) {
        this.refs.duckingButton.textContent = `DUCK ${duckLabel}`;
      }
    }

    if (this.lastSubProtect !== state.subProtectEnabled) {
      this.lastSubProtect = state.subProtectEnabled;
      const subStr = state.subProtectEnabled ? 'true' : 'false';
      setAttrIfPresent(this.refs.subProtectButton, 'data-active', subStr);
      setAttrIfPresent(this.refs.subProtectButton, 'aria-pressed', subStr);
    }

    if (this.lastPoolBytes !== state.pinnedPoolBytes) {
      this.lastPoolBytes = state.pinnedPoolBytes;
      const meter = this.refs.poolMeterEl;
      if (meter) {
        meter.textContent = formatPoolMb(state.pinnedPoolBytes, state.pinnedPoolLimitBytes);
        const ratio =
          state.pinnedPoolLimitBytes > 0
            ? Math.max(0, Math.min(1, state.pinnedPoolBytes / state.pinnedPoolLimitBytes))
            : 0;
        meter.style?.setProperty('--pool-ratio', ratio.toFixed(3));
        setAttrIfPresent(meter, 'data-near-limit', ratio >= 0.85 ? 'true' : 'false');
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.unsubState) {
      this.unsubState();
      this.unsubState = null;
    }
    for (let i = 0; i < this.detachers.length; i++) {
      this.detachers[i]?.();
    }
    this.detachers.length = 0;
  }
}

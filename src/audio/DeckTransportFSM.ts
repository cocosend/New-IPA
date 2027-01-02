/**
 * Deterministic finite state machine per deck guaranteeing atomic DROP -> Loop unlocking.
 * Pure TypeScript: zero DOM, zero audio-API side effects, zero any.
 */

export type DeckTransportFsmState =
  | 'STOPPED'
  | 'PLAYING'
  | 'LOOP_ACTIVE'
  | 'SLIP_ROLL_ACTIVE'
  | 'DROP_BUILDUP'
  | 'DROP_RELEASE';

export interface DeckTransportSnapshot {
  readonly state: DeckTransportFsmState;
  readonly activeLoopBeats: number;
  readonly slipAnchorSec: number;
  readonly dropActive: boolean;
  readonly unlockEpoch: number;
}

export class DeckTransportFSM {
  private _state: DeckTransportFsmState = 'STOPPED';
  private _activeLoopBeats = 0;
  private _slipAnchorSec = 0;
  private _dropActive = false;
  private _unlockEpoch = 0;

  public get state(): DeckTransportFsmState {
    return this._state;
  }

  public get activeLoopBeats(): number {
    return this._activeLoopBeats;
  }

  public get dropActive(): boolean {
    return this._dropActive;
  }

  public get slipAnchorSec(): number {
    return this._slipAnchorSec;
  }

  public get unlockEpoch(): number {
    return this._unlockEpoch;
  }

  public snapshot(): DeckTransportSnapshot {
    return {
      state: this._state,
      activeLoopBeats: this._activeLoopBeats,
      slipAnchorSec: this._slipAnchorSec,
      dropActive: this._dropActive,
      unlockEpoch: this._unlockEpoch,
    };
  }

  public reset(): void {
    this._dropActive = false;
    this._activeLoopBeats = 0;
    this._slipAnchorSec = 0;
    this._state = 'STOPPED';
    this._unlockEpoch += 1;
  }

  public setPlaying(playing: boolean): DeckTransportFsmState {
    if (!playing) {
      this._dropActive = false;
      this._activeLoopBeats = 0;
      this._state = 'STOPPED';
      this._unlockEpoch += 1;
      return this._state;
    }
    if (this._state === 'STOPPED' || this._state === 'DROP_RELEASE') {
      this._state = 'PLAYING';
    }
    return this._state;
  }

  public setLoop(beats: number, currentSec: number, isSlipRoll = false): DeckTransportFsmState {
    const safeBeats = Number.isFinite(beats) ? Math.max(0, Math.min(32, beats)) : 0;
    // Always clear any residual DROP latch before committing a loop state transition.
    this._dropActive = false;
    if (Number.isFinite(currentSec)) {
      this._slipAnchorSec = Math.max(0, currentSec);
    }
    if (safeBeats <= 0) {
      this._activeLoopBeats = 0;
      if (this._state !== 'STOPPED') {
        this._state = 'PLAYING';
      }
      this._unlockEpoch += 1;
      return this._state;
    }
    this._activeLoopBeats = safeBeats;
    this._state = isSlipRoll ? 'SLIP_ROLL_ACTIVE' : 'LOOP_ACTIVE';
    this._unlockEpoch += 1;
    return this._state;
  }

  public triggerDropBuildup(currentSec: number, rollBeats = 0.5): DeckTransportFsmState {
    const safeRoll = Number.isFinite(rollBeats) ? Math.max(0.125, Math.min(4, rollBeats)) : 0.5;
    this._slipAnchorSec = Number.isFinite(currentSec) ? Math.max(0, currentSec) : 0;
    this._activeLoopBeats = safeRoll;
    this._dropActive = true;
    this._state = 'DROP_BUILDUP';
    return this._state;
  }

  /**
   * Single-quantum atomic transition: DROP_BUILDUP -> DROP_RELEASE -> PLAYING.
   * Clears all loop/roll/drop latch flags and returns the slip-aligned anchor timestamp.
   */
  public releaseDropAtomic(currentSec: number, bpm = 124, durationSec = 0): number {
    this._state = 'DROP_RELEASE';
    const baseSec = Number.isFinite(currentSec) && currentSec >= this._slipAnchorSec ? currentSec : this._slipAnchorSec;
    const safeBpm = Number.isFinite(bpm) && bpm > 40 ? bpm : 124;
    const beatDur = 60 / safeBpm;
    const snapped = Math.round(baseSec / beatDur) * beatDur;
    const clamped = durationSec > 0.1 ? Math.max(0, Math.min(durationSec - 0.05, snapped)) : Math.max(0, snapped);

    this._activeLoopBeats = 0;
    this._dropActive = false;
    this._slipAnchorSec = clamped;
    this._state = 'PLAYING';
    this._unlockEpoch += 1;
    return clamped;
  }
}

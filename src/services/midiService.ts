/**
 * Zero-dependency Web MIDI Hardware Controller Router with MIDI Learn
 * Persists custom CC/Note bindings in localStorage and dispatches live DJ & Synth messages.
 */
import { MidiMapping, MidiRuntimeState } from '../types';

const STORAGE_KEY = 'artss_midi_mappings_v1';

export const MIDI_LEARN_TARGETS: Array<{ id: string; label: string; kind: 'cc' | 'note' }> = [
  { id: 'crossfader', label: 'Crossfader (A ↔ B)', kind: 'cc' },
  { id: 'deckA.volume', label: 'Deck A Volume Fader', kind: 'cc' },
  { id: 'deckB.volume', label: 'Deck B Volume Fader', kind: 'cc' },
  { id: 'deckA.filter', label: 'Deck A Color Filter', kind: 'cc' },
  { id: 'deckB.filter', label: 'Deck B Color Filter', kind: 'cc' },
  { id: 'master.drive', label: 'Master Analog Drive', kind: 'cc' },
  { id: 'synth.cutoff', label: 'Synth Filter Cutoff', kind: 'cc' },
  { id: 'synth.resonance', label: 'Synth Resonance', kind: 'cc' },
  { id: 'deckA.play', label: 'Deck A Play / Pause', kind: 'note' },
  { id: 'deckB.play', label: 'Deck B Play / Pause', kind: 'note' },
  { id: 'tap.tempo', label: 'Tap Tempo Trigger', kind: 'note' },
];

const DEFAULT_MAPPINGS: MidiMapping[] = [
  { type: 'cc', channel: 0, number: 1, target: 'crossfader' },
  { type: 'cc', channel: 0, number: 7, target: 'deckA.volume' },
  { type: 'cc', channel: 0, number: 8, target: 'deckB.volume' },
  { type: 'cc', channel: 0, number: 16, target: 'deckA.filter' },
  { type: 'cc', channel: 0, number: 17, target: 'deckB.filter' },
  { type: 'cc', channel: 0, number: 18, target: 'master.drive' },
  { type: 'cc', channel: 0, number: 74, target: 'synth.cutoff' },
  { type: 'cc', channel: 0, number: 71, target: 'synth.resonance' },
];

export interface MidiDispatchCallbacks {
  onControlTarget: (target: string, normValue: number) => void;
  onNoteOn: (midiNote: number, velocity: number) => void;
  onNoteOff: (midiNote: number) => void;
  onStateChange: (state: MidiRuntimeState) => void;
}

export class MidiService {
  private callbacks: MidiDispatchCallbacks;
  private access: MIDIAccess | null = null;
  public state: MidiRuntimeState;

  constructor(callbacks: MidiDispatchCallbacks) {
    this.callbacks = callbacks;
    const supported =
      typeof navigator !== 'undefined' &&
      typeof (navigator as Navigator & { requestMIDIAccess?: unknown })
        .requestMIDIAccess === 'function';
    this.state = {
      supported,
      connected: false,
      devices: [],
      lastActivityMs: 0,
      lastMessageLabel: supported ? 'READY — CONNECT CONTROLLER' : 'WEB MIDI UNSUPPORTED',
      learnTarget: null,
      mappings: this.loadMappings(),
    };
  }

  private loadMappings(): MidiMapping[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return DEFAULT_MAPPINGS.map((m) => ({ ...m }));
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // ignore
    }
    return DEFAULT_MAPPINGS.map((m) => ({ ...m }));
  }

  private saveMappings(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state.mappings));
    } catch {
      // ignore
    }
  }

  public resetMappings(): void {
    this.state.mappings = DEFAULT_MAPPINGS.map((m) => ({ ...m }));
    this.state.learnTarget = null;
    this.saveMappings();
    this.emit();
  }

  public setLearnTarget(target: string | null): void {
    this.state.learnTarget = this.state.learnTarget === target ? null : target;
    this.emit();
  }

  public async connect(): Promise<boolean> {
    if (!this.state.supported) {
      this.state.lastMessageLabel = 'WEB MIDI NOT AVAILABLE IN THIS BROWSER';
      this.emit();
      return false;
    }
    try {
      const nav = navigator as Navigator & {
        requestMIDIAccess: () => Promise<MIDIAccess>;
      };
      this.access = await nav.requestMIDIAccess();
      this.access.onstatechange = () => this.bindInputs();
      this.bindInputs();
      return true;
    } catch (err) {
      console.warn('Web MIDI access declined or unavailable:', err);
      this.state.lastMessageLabel = 'MIDI PERMISSION DENIED';
      this.emit();
      return false;
    }
  }

  private bindInputs(): void {
    if (!this.access) return;
    const devices: string[] = [];
    this.access.inputs.forEach((input) => {
      if (input.state === 'connected') {
        devices.push(input.name || 'MIDI Device');
        input.onmidimessage = (e: MIDIMessageEvent) => this.handleMessage(e);
      }
    });
    this.state.devices = devices;
    this.state.connected = devices.length > 0;
    this.state.lastMessageLabel =
      devices.length > 0
        ? `CONNECTED: ${devices[0].toUpperCase()}`
        : 'NO MIDI CONTROLLER DETECTED';
    this.emit();
  }

  private handleMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (!data || data.length < 2) return;

    const status = data[0];
    const cmd = status & 0xf0;
    const channel = status & 0x0f;
    const d1 = data[1];
    const d2 = data.length > 2 ? data[2] : 0;

    this.state.lastActivityMs = performance.now();

    if (cmd === 0xb0) {
      // Control Change (CC)
      const norm = d2 / 127;
      this.state.lastMessageLabel = `CH${channel + 1} CC#${d1} → ${Math.round(norm * 100)}%`;

      if (this.state.learnTarget) {
        this.bindLearnedMapping('cc', channel, d1, this.state.learnTarget);
        this.callbacks.onControlTarget(this.state.learnTarget, norm);
        this.state.learnTarget = null;
        this.emit();
        return;
      }

      const match = this.state.mappings.find(
        (m) => m.type === 'cc' && m.number === d1
      );
      if (match) {
        this.callbacks.onControlTarget(match.target, norm);
      }
      this.emit();
      return;
    }

    if (cmd === 0x90 && d2 > 0) {
      // Note On
      const vel = d2 / 127;
      this.state.lastMessageLabel = `CH${channel + 1} NOTE ${d1} VEL ${d2}`;

      if (this.state.learnTarget) {
        this.bindLearnedMapping('note', channel, d1, this.state.learnTarget);
        this.callbacks.onControlTarget(this.state.learnTarget, 1);
        this.state.learnTarget = null;
        this.emit();
        return;
      }

      const match = this.state.mappings.find(
        (m) => m.type === 'note' && m.number === d1
      );
      if (match) {
        this.callbacks.onControlTarget(match.target, vel);
      } else {
        this.callbacks.onNoteOn(d1, vel);
      }
      this.emit();
      return;
    }

    if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
      // Note Off
      this.callbacks.onNoteOff(d1);
    }
  }

  private bindLearnedMapping(
    type: 'cc' | 'note',
    channel: number,
    number: number,
    target: string
  ): void {
    this.state.mappings = this.state.mappings.filter(
      (m) => m.target !== target && !(m.type === type && m.number === number)
    );
    this.state.mappings.push({ type, channel, number, target });
    this.saveMappings();
  }

  private emit(): void {
    this.callbacks.onStateChange({
      ...this.state,
      devices: [...this.state.devices],
      mappings: [...this.state.mappings],
    });
  }
}

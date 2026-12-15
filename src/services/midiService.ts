/**
 * ARTSS DJ CREATOR — Pro WebMIDI API Hardware Controller Engine
 *
 * Full USB DJ Controller support:
 * - Pioneer DDJ-400 / DDJ-FLX4 / DDJ-SB3 / DDJ-REV1 / DDJ-1000 (auto-detected)
 * - Pioneer DDJ-200
 * - Generic / Universal USB MIDI DJ Controllers
 * - 14-bit High-Resolution CC (MSB + LSB) for silky-smooth faders, crossfader, EQ & pitch
 * - Relative Jog Wheel Scratch & Pitch Bend decoding
 * - Channel-aware CC & Note routing (Deck A Ch 1, Deck B Ch 2, Mixer Ch 7, Pads Ch 8/10)
 * - Bidirectional MIDI LED output feedback (Play / Cue / Sync / Loop LEDs)
 * - 1-click MIDI Learn with localStorage persistence
 */
import type { MidiMapping, MidiRuntimeState } from '../types';

export type MidiControllerProfileId = 'pioneer-ddj' | 'pioneer-ddj-200' | 'generic';

export interface MidiProfileOption {
  id: MidiControllerProfileId;
  name: string;
  subtitle: string;
}

export const MIDI_PROFILES: readonly MidiProfileOption[] = [
  {
    id: 'pioneer-ddj',
    name: 'Pioneer DDJ-400 / FLX4 / SB3 / REV1',
    subtitle: 'Ch 1/2 Decks · Ch 7 Mixer/CFX · 14-bit Faders · Pads',
  },
  {
    id: 'pioneer-ddj-200',
    name: 'Pioneer DDJ-200',
    subtitle: 'Ch 1/2 Decks · Ch 7 Crossfader & EQ · Sync',
  },
  {
    id: 'generic',
    name: 'Generic USB MIDI Controller',
    subtitle: 'Universal Ch 1 CC + Custom MIDI Learn',
  },
];

export interface MidiLearnTargetDef {
  id: string;
  label: string;
  labelRu: string;
  kind: 'cc' | 'note';
  group: 'mixer' | 'deckA' | 'deckB';
}

export const MIDI_LEARN_TARGETS: readonly MidiLearnTargetDef[] = [
  // Mixer
  { id: 'crossfader', label: 'Crossfader (A ↔ B)', labelRu: 'Кроссфейдер (A ↔ B)', kind: 'cc', group: 'mixer' },
  { id: 'mixer.aimix', label: 'AI AutoMix Trigger', labelRu: 'Запуск ИИ-Сводки', kind: 'note', group: 'mixer' },
  { id: 'mixer.bassSwap', label: 'Bass Swap (A ↔ B)', labelRu: 'Bass Swap (A ↔ B)', kind: 'note', group: 'mixer' },

  // Deck A
  { id: 'deckA.play', label: 'Deck A Play / Pause', labelRu: 'Дека A Play / Pause', kind: 'note', group: 'deckA' },
  { id: 'deckA.cue', label: 'Deck A Cue', labelRu: 'Дека A Cue', kind: 'note', group: 'deckA' },
  { id: 'deckA.sync', label: 'Deck A Beat Sync', labelRu: 'Дека A Sync', kind: 'note', group: 'deckA' },
  { id: 'deckA.volume', label: 'Deck A Volume Fader', labelRu: 'Дека A Громкость', kind: 'cc', group: 'deckA' },
  { id: 'deckA.pitch', label: 'Deck A Tempo / Pitch', labelRu: 'Дека A Темп (BPM)', kind: 'cc', group: 'deckA' },
  { id: 'deckA.eqHigh', label: 'Deck A EQ High', labelRu: 'Дека A EQ High', kind: 'cc', group: 'deckA' },
  { id: 'deckA.eqMid', label: 'Deck A EQ Mid', labelRu: 'Дека A EQ Mid', kind: 'cc', group: 'deckA' },
  { id: 'deckA.eqLow', label: 'Deck A EQ Low', labelRu: 'Дека A EQ Low', kind: 'cc', group: 'deckA' },
  { id: 'deckA.filter', label: 'Deck A Color Filter', labelRu: 'Дека A Фильтр LPF/HPF', kind: 'cc', group: 'deckA' },
  { id: 'deckA.loop4', label: 'Deck A Auto-Loop 4', labelRu: 'Дека A Луп 4 удара', kind: 'note', group: 'deckA' },
  { id: 'deckA.loopHalf', label: 'Deck A Loop ÷2', labelRu: 'Дека A Луп ÷2', kind: 'note', group: 'deckA' },
  { id: 'deckA.loopDouble', label: 'Deck A Loop ×2', labelRu: 'Дека A Луп ×2', kind: 'note', group: 'deckA' },
  { id: 'deckA.loopExit', label: 'Deck A Loop Off', labelRu: 'Дека A Выкл. луп', kind: 'note', group: 'deckA' },
  { id: 'deckA.slip', label: 'Deck A Slip Mode', labelRu: 'Дека A Slip Mode', kind: 'note', group: 'deckA' },
  { id: 'deckA.hotCue0', label: 'Deck A Hot Cue 1', labelRu: 'Дека A Hot Cue 1', kind: 'note', group: 'deckA' },
  { id: 'deckA.hotCue1', label: 'Deck A Hot Cue 2', labelRu: 'Дека A Hot Cue 2', kind: 'note', group: 'deckA' },
  { id: 'deckA.hotCue2', label: 'Deck A Hot Cue 3', labelRu: 'Дека A Hot Cue 3', kind: 'note', group: 'deckA' },
  { id: 'deckA.hotCue3', label: 'Deck A Hot Cue 4', labelRu: 'Дека A Hot Cue 4', kind: 'note', group: 'deckA' },

  // Deck B
  { id: 'deckB.play', label: 'Deck B Play / Pause', labelRu: 'Дека B Play / Pause', kind: 'note', group: 'deckB' },
  { id: 'deckB.cue', label: 'Deck B Cue', labelRu: 'Дека B Cue', kind: 'note', group: 'deckB' },
  { id: 'deckB.sync', label: 'Deck B Beat Sync', labelRu: 'Дека B Sync', kind: 'note', group: 'deckB' },
  { id: 'deckB.volume', label: 'Deck B Volume Fader', labelRu: 'Дека B Громкость', kind: 'cc', group: 'deckB' },
  { id: 'deckB.pitch', label: 'Deck B Tempo / Pitch', labelRu: 'Дека B Темп (BPM)', kind: 'cc', group: 'deckB' },
  { id: 'deckB.eqHigh', label: 'Deck B EQ High', labelRu: 'Дека B EQ High', kind: 'cc', group: 'deckB' },
  { id: 'deckB.eqMid', label: 'Deck B EQ Mid', labelRu: 'Дека B EQ Mid', kind: 'cc', group: 'deckB' },
  { id: 'deckB.eqLow', label: 'Deck B EQ Low', labelRu: 'Дека B EQ Low', kind: 'cc', group: 'deckB' },
  { id: 'deckB.filter', label: 'Deck B Color Filter', labelRu: 'Дека B Фильтр LPF/HPF', kind: 'cc', group: 'deckB' },
  { id: 'deckB.loop4', label: 'Deck B Auto-Loop 4', labelRu: 'Дека B Луп 4 удара', kind: 'note', group: 'deckB' },
  { id: 'deckB.loopHalf', label: 'Deck B Loop ÷2', labelRu: 'Дека B Луп ÷2', kind: 'note', group: 'deckB' },
  { id: 'deckB.loopDouble', label: 'Deck B Loop ×2', labelRu: 'Дека B Луп ×2', kind: 'note', group: 'deckB' },
  { id: 'deckB.loopExit', label: 'Deck B Loop Off', labelRu: 'Дека B Выкл. луп', kind: 'note', group: 'deckB' },
  { id: 'deckB.slip', label: 'Deck B Slip Mode', labelRu: 'Дека B Slip Mode', kind: 'note', group: 'deckB' },
  { id: 'deckB.hotCue0', label: 'Deck B Hot Cue 1', labelRu: 'Дека B Hot Cue 1', kind: 'note', group: 'deckB' },
  { id: 'deckB.hotCue1', label: 'Deck B Hot Cue 2', labelRu: 'Дека B Hot Cue 2', kind: 'note', group: 'deckB' },
  { id: 'deckB.hotCue2', label: 'Deck B Hot Cue 3', labelRu: 'Дека B Hot Cue 3', kind: 'note', group: 'deckB' },
  { id: 'deckB.hotCue3', label: 'Deck B Hot Cue 4', labelRu: 'Дека B Hot Cue 4', kind: 'note', group: 'deckB' },
];

const STORAGE_KEY_MAPPINGS = 'artss_midi_mappings_v2';
const STORAGE_KEY_PROFILE = 'artss_midi_profile_v2';

/**
 * Pioneer DDJ-400 / DDJ-FLX4 / DDJ-SB3 / DDJ-REV1 / DDJ-1000 standard MIDI map
 * (0-indexed MIDI channels: 0 = Ch 1 Deck A, 1 = Ch 2 Deck B, 6 = Ch 7 Mixer, 7 = Ch 8 Pads A, 9 = Ch 10 Pads B)
 */
function buildPioneerDdjMappings(): MidiMapping[] {
  return [
    // Mixer (Ch 7 = index 6)
    { type: 'cc', channel: 6, number: 0x1f, target: 'crossfader' },
    { type: 'cc', channel: 6, number: 0x17, target: 'deckA.filter' },
    { type: 'cc', channel: 6, number: 0x18, target: 'deckB.filter' },
    { type: 'note', channel: 6, number: 0x46, target: 'mixer.aimix' },
    { type: 'note', channel: 6, number: 0x47, target: 'mixer.bassSwap' },

    // Deck A (Ch 1 = index 0)
    { type: 'note', channel: 0, number: 0x0b, target: 'deckA.play' },
    { type: 'note', channel: 0, number: 0x0c, target: 'deckA.cue' },
    { type: 'note', channel: 0, number: 0x58, target: 'deckA.sync' },
    { type: 'note', channel: 0, number: 0x10, target: 'deckA.loop4' },
    { type: 'note', channel: 0, number: 0x14, target: 'deckA.loop4' },
    { type: 'note', channel: 0, number: 0x12, target: 'deckA.loopHalf' },
    { type: 'note', channel: 0, number: 0x13, target: 'deckA.loopDouble' },
    { type: 'note', channel: 0, number: 0x11, target: 'deckA.loopExit' },
    { type: 'note', channel: 0, number: 0x4c, target: 'deckA.loopExit' },
    { type: 'note', channel: 0, number: 0x36, target: 'deckA.jogTouch' },
    { type: 'cc', channel: 0, number: 0x13, target: 'deckA.volume' },
    { type: 'cc', channel: 0, number: 0x00, target: 'deckA.pitch' },
    { type: 'cc', channel: 0, number: 0x07, target: 'deckA.eqHigh' },
    { type: 'cc', channel: 0, number: 0x0b, target: 'deckA.eqMid' },
    { type: 'cc', channel: 0, number: 0x0f, target: 'deckA.eqLow' },
    { type: 'cc', channel: 0, number: 0x22, target: 'deckA.jogScratch' },
    { type: 'cc', channel: 0, number: 0x21, target: 'deckA.jogBend' },

    // Deck A Hot Cue Pads (Ch 8 = index 7)
    { type: 'note', channel: 7, number: 0x00, target: 'deckA.hotCue0' },
    { type: 'note', channel: 7, number: 0x01, target: 'deckA.hotCue1' },
    { type: 'note', channel: 7, number: 0x02, target: 'deckA.hotCue2' },
    { type: 'note', channel: 7, number: 0x03, target: 'deckA.hotCue3' },
    { type: 'note', channel: 7, number: 0x04, target: 'deckA.hotCue4' },
    { type: 'note', channel: 7, number: 0x05, target: 'deckA.hotCue5' },

    // Deck B (Ch 2 = index 1)
    { type: 'note', channel: 1, number: 0x0b, target: 'deckB.play' },
    { type: 'note', channel: 1, number: 0x0c, target: 'deckB.cue' },
    { type: 'note', channel: 1, number: 0x58, target: 'deckB.sync' },
    { type: 'note', channel: 1, number: 0x10, target: 'deckB.loop4' },
    { type: 'note', channel: 1, number: 0x14, target: 'deckB.loop4' },
    { type: 'note', channel: 1, number: 0x12, target: 'deckB.loopHalf' },
    { type: 'note', channel: 1, number: 0x13, target: 'deckB.loopDouble' },
    { type: 'note', channel: 1, number: 0x11, target: 'deckB.loopExit' },
    { type: 'note', channel: 1, number: 0x4c, target: 'deckB.loopExit' },
    { type: 'note', channel: 1, number: 0x36, target: 'deckB.jogTouch' },
    { type: 'cc', channel: 1, number: 0x13, target: 'deckB.volume' },
    { type: 'cc', channel: 1, number: 0x00, target: 'deckB.pitch' },
    { type: 'cc', channel: 1, number: 0x07, target: 'deckB.eqHigh' },
    { type: 'cc', channel: 1, number: 0x0b, target: 'deckB.eqMid' },
    { type: 'cc', channel: 1, number: 0x0f, target: 'deckB.eqLow' },
    { type: 'cc', channel: 1, number: 0x22, target: 'deckB.jogScratch' },
    { type: 'cc', channel: 1, number: 0x21, target: 'deckB.jogBend' },

    // Deck B Hot Cue Pads (Ch 10 = index 9)
    { type: 'note', channel: 9, number: 0x00, target: 'deckB.hotCue0' },
    { type: 'note', channel: 9, number: 0x01, target: 'deckB.hotCue1' },
    { type: 'note', channel: 9, number: 0x02, target: 'deckB.hotCue2' },
    { type: 'note', channel: 9, number: 0x03, target: 'deckB.hotCue3' },
    { type: 'note', channel: 9, number: 0x04, target: 'deckB.hotCue4' },
    { type: 'note', channel: 9, number: 0x05, target: 'deckB.hotCue5' },
  ];
}

function buildPioneerDdj200Mappings(): MidiMapping[] {
  return [
    ...buildPioneerDdjMappings(),
    // DDJ-200 Transition FX button -> AI AutoMix
    { type: 'note', channel: 6, number: 0x59, target: 'mixer.aimix' },
  ];
}

function buildGenericMappings(): MidiMapping[] {
  return [
    { type: 'cc', channel: 0, number: 1, target: 'crossfader' },
    { type: 'cc', channel: 0, number: 7, target: 'deckA.volume' },
    { type: 'cc', channel: 0, number: 8, target: 'deckB.volume' },
    { type: 'cc', channel: 0, number: 16, target: 'deckA.filter' },
    { type: 'cc', channel: 0, number: 17, target: 'deckB.filter' },
    { type: 'cc', channel: 0, number: 20, target: 'deckA.eqLow' },
    { type: 'cc', channel: 0, number: 21, target: 'deckA.eqMid' },
    { type: 'cc', channel: 0, number: 22, target: 'deckA.eqHigh' },
    { type: 'cc', channel: 0, number: 23, target: 'deckB.eqLow' },
    { type: 'cc', channel: 0, number: 24, target: 'deckB.eqMid' },
    { type: 'cc', channel: 0, number: 25, target: 'deckB.eqHigh' },
    { type: 'cc', channel: 0, number: 26, target: 'deckA.pitch' },
    { type: 'cc', channel: 0, number: 27, target: 'deckB.pitch' },
    { type: 'note', channel: 0, number: 36, target: 'deckA.play' },
    { type: 'note', channel: 0, number: 37, target: 'deckA.cue' },
    { type: 'note', channel: 0, number: 38, target: 'deckA.sync' },
    { type: 'note', channel: 0, number: 39, target: 'deckA.loop4' },
    { type: 'note', channel: 0, number: 40, target: 'deckB.play' },
    { type: 'note', channel: 0, number: 41, target: 'deckB.cue' },
    { type: 'note', channel: 0, number: 42, target: 'deckB.sync' },
    { type: 'note', channel: 0, number: 43, target: 'deckB.loop4' },
  ];
}

function getProfileDefaultMappings(profile: MidiControllerProfileId): MidiMapping[] {
  if (profile === 'pioneer-ddj-200') return buildPioneerDdj200Mappings();
  if (profile === 'generic') return buildGenericMappings();
  return buildPioneerDdjMappings();
}

export interface MidiDispatchCallbacks {
  onControlTarget: (target: string, normValue: number, rawByte?: number) => void;
  onNoteOn?: (midiNote: number, velocity: number) => void;
  onNoteOff?: (midiNote: number) => void;
  onStateChange: (state: MidiRuntimeState) => void;
}

export interface ExtendedMidiState extends MidiRuntimeState {
  profile: MidiControllerProfileId;
  outputCount: number;
}

export class MidiService {
  private callbacks: MidiDispatchCallbacks;
  private access: MIDIAccess | null = null;
  private msbCache = new Map<string, number>();
  private lastLedSig = '';
  public state: ExtendedMidiState;

  constructor(callbacks: MidiDispatchCallbacks) {
    this.callbacks = callbacks;
    const supported =
      typeof navigator !== 'undefined' &&
      typeof (navigator as Navigator & { requestMIDIAccess?: unknown })
        .requestMIDIAccess === 'function';

    const profile = this.loadProfile();
    this.state = {
      supported,
      connected: false,
      devices: [],
      lastActivityMs: 0,
      lastMessageLabel: supported ? 'Ready — connect USB DJ controller' : 'WebMIDI not supported in this browser',
      learnTarget: null,
      mappings: this.loadMappings(profile),
      profile,
      outputCount: 0,
    };
  }

  private loadProfile(): MidiControllerProfileId {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_PROFILE);
      if (saved === 'pioneer-ddj' || saved === 'pioneer-ddj-200' || saved === 'generic') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'pioneer-ddj';
  }

  private loadMappings(profile: MidiControllerProfileId): MidiMapping[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_MAPPINGS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed as MidiMapping[];
      }
    } catch {
      // ignore
    }
    return getProfileDefaultMappings(profile);
  }

  private saveMappings(): void {
    try {
      localStorage.setItem(STORAGE_KEY_MAPPINGS, JSON.stringify(this.state.mappings));
      localStorage.setItem(STORAGE_KEY_PROFILE, this.state.profile);
    } catch {
      // ignore
    }
  }

  public setProfile(profile: MidiControllerProfileId, resetToDefaults = true): void {
    this.state.profile = profile;
    if (resetToDefaults) {
      this.state.mappings = getProfileDefaultMappings(profile);
      this.state.learnTarget = null;
    }
    this.saveMappings();
    this.emit();
  }

  public resetMappings(): void {
    this.state.mappings = getProfileDefaultMappings(this.state.profile);
    this.state.learnTarget = null;
    this.saveMappings();
    this.emit();
  }

  public setLearnTarget(target: string | null): void {
    this.state.learnTarget = this.state.learnTarget === target ? null : target;
    this.emit();
  }

  public getMappingForTarget(target: string): MidiMapping | undefined {
    return this.state.mappings.find((m) => m.target === target);
  }

  public async connect(): Promise<boolean> {
    if (!this.state.supported) {
      this.state.lastMessageLabel = 'WebMIDI requires Chrome, Edge, Opera, or Desktop Safari bridge';
      this.emit();
      return false;
    }
    try {
      const nav = navigator as Navigator & {
        requestMIDIAccess: (opts?: { sysex?: boolean }) => Promise<MIDIAccess>;
      };
      this.access = await nav.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => this.bindPorts();
      this.bindPorts();
      return true;
    } catch {
      this.state.lastMessageLabel = 'MIDI permission denied or blocked';
      this.emit();
      return false;
    }
  }

  private detectProfileFromDevices(devices: string[]): MidiControllerProfileId | null {
    const joined = devices.join(' ').toLowerCase();
    if (joined.includes('ddj-200')) return 'pioneer-ddj-200';
    if (
      joined.includes('ddj') ||
      joined.includes('pioneer') ||
      joined.includes('alpha') ||
      joined.includes('flx') ||
      joined.includes('xdj')
    ) {
      return 'pioneer-ddj';
    }
    return null;
  }

  private bindPorts(): void {
    if (!this.access) return;
    const devices: string[] = [];
    this.access.inputs.forEach((input) => {
      if (input.state === 'connected') {
        const name = input.name || 'USB MIDI Controller';
        devices.push(name);
        input.onmidimessage = (e: MIDIMessageEvent) => this.handleMessage(e);
      }
    });

    let outCount = 0;
    this.access.outputs.forEach((out) => {
      if (out.state === 'connected') outCount++;
    });

    const detected = this.detectProfileFromDevices(devices);
    if (detected && detected !== this.state.profile) {
      this.state.profile = detected;
      this.state.mappings = getProfileDefaultMappings(detected);
      this.saveMappings();
    }

    this.state.devices = devices;
    this.state.outputCount = outCount;
    this.state.connected = devices.length > 0;
    this.state.lastMessageLabel =
      devices.length > 0
        ? `Connected: ${devices[0]}`
        : 'No USB MIDI controller plugged in';
    this.lastLedSig = '';
    this.emit();
  }

  /**
   * Bidirectional LED feedback for Pioneer DDJ & compatible controllers.
   */
  public syncHardwareLeds(deckStates: {
    A: {
      isPlaying: boolean;
      isSync: boolean;
      loopBeats: number;
      hasTrack?: boolean;
      hotCues?: (number | null)[];
    };
    B: {
      isPlaying: boolean;
      isSync: boolean;
      loopBeats: number;
      hasTrack?: boolean;
      hotCues?: (number | null)[];
    };
  }): void {
    if (!this.access || this.state.outputCount === 0) return;
    if (this.state.profile === 'generic') return;

    const cueA = Boolean(deckStates.A.hasTrack && !deckStates.A.isPlaying);
    const cueB = Boolean(deckStates.B.hasTrack && !deckStates.B.isPlaying);
    const padsA = [0, 1, 2, 3].map((i) => (deckStates.A.hotCues?.[i] != null ? 1 : 0));
    const padsB = [0, 1, 2, 3].map((i) => (deckStates.B.hotCues?.[i] != null ? 1 : 0));

    const sig = `${deckStates.A.isPlaying ? 1 : 0}${cueA ? 1 : 0}${deckStates.A.isSync ? 1 : 0}${deckStates.A.loopBeats > 0 ? 1 : 0}${padsA.join('')}|${deckStates.B.isPlaying ? 1 : 0}${cueB ? 1 : 0}${deckStates.B.isSync ? 1 : 0}${deckStates.B.loopBeats > 0 ? 1 : 0}${padsB.join('')}`;
    if (sig === this.lastLedSig) return;
    this.lastLedSig = sig;

    const sendNote = (ch: number, note: number, on: boolean) => {
      const msg = [0x90 | (ch & 0x0f), note & 0x7f, on ? 0x7f : 0x00];
      this.access?.outputs.forEach((out) => {
        if (out.state === 'connected') {
          try {
            out.send(msg);
          } catch {
            // ignore disconnected port errors
          }
        }
      });
    };

    // Pioneer DDJ Deck A (Ch 0) & Deck B (Ch 1) transport LEDs
    sendNote(0, 0x0b, deckStates.A.isPlaying);
    sendNote(0, 0x0c, cueA);
    sendNote(0, 0x58, deckStates.A.isSync);
    sendNote(0, 0x10, deckStates.A.loopBeats > 0);
    sendNote(1, 0x0b, deckStates.B.isPlaying);
    sendNote(1, 0x0c, cueB);
    sendNote(1, 0x58, deckStates.B.isSync);
    sendNote(1, 0x10, deckStates.B.loopBeats > 0);

    // Pioneer DDJ Hot Cue Pad LEDs (Ch 8 / index 7 for Deck A, Ch 10 / index 9 for Deck B)
    for (let i = 0; i < 4; i++) {
      sendNote(7, i, padsA[i] === 1);
      sendNote(9, i, padsB[i] === 1);
    }
  }

  public dispose(): void {
    if (this.access) {
      this.access.onstatechange = null;
      this.access.inputs.forEach((input) => {
        input.onmidimessage = null;
      });
      this.access = null;
    }
    this.msbCache.clear();
    this.lastLedSig = '';
    this.state.connected = false;
    this.state.devices = [];
    this.state.outputCount = 0;
  }

  private findMapping(type: 'cc' | 'note', channel: number, number: number): MidiMapping | undefined {
    // 1. Exact channel + number match (critical for Pioneer DDJ Deck A Ch 1 vs Deck B Ch 2)
    const exact = this.state.mappings.find(
      (m) => m.type === type && m.channel === channel && m.number === number
    );
    if (exact) return exact;

    // 2. Generic fallback (match by number only in generic mode)
    if (this.state.profile === 'generic') {
      return this.state.mappings.find((m) => m.type === type && m.number === number);
    }
    return undefined;
  }

  private handleMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (!data || data.length < 2) return;

    const status = data[0]!;
    const cmd = status & 0xf0;
    const channel = status & 0x0f;
    const d1 = data[1]!;
    const d2 = data.length > 2 ? data[2]! : 0;

    this.state.lastActivityMs = performance.now();

    if (cmd === 0xb0) {
      // 14-bit high-resolution CC combining (Pioneer DDJ sends MSB on CC 0..31 and LSB on CC 32..63)
      const isPotentialLsb = d1 >= 0x20 && d1 <= 0x3f;
      if (isPotentialLsb && !this.state.learnTarget) {
        const msbNum = d1 - 0x20;
        const msbKey = `${channel}:${msbNum}`;
        const msbMapping = this.findMapping('cc', channel, msbNum);
        if (msbMapping && !msbMapping.target.includes('jog') && this.msbCache.has(msbKey)) {
          const msbVal = this.msbCache.get(msbKey)!;
          const val14 = (msbVal << 7) | d2;
          const norm14 = val14 / 16383;
          this.callbacks.onControlTarget(msbMapping.target, norm14, d2);
          return;
        }
      }

      if (d1 < 0x20) {
        this.msbCache.set(`${channel}:${d1}`, d2);
      }

      const norm = d2 / 127;
      this.state.lastMessageLabel = `CH${channel + 1} CC#${d1} · ${Math.round(norm * 100)}%`;

      if (this.state.learnTarget) {
        // Ignore LSB companion messages during MIDI learn
        if (isPotentialLsb && this.msbCache.has(`${channel}:${d1 - 0x20}`)) return;
        this.bindLearnedMapping('cc', channel, d1, this.state.learnTarget);
        this.callbacks.onControlTarget(this.state.learnTarget, norm, d2);
        this.state.learnTarget = null;
        this.emit();
        return;
      }

      const match = this.findMapping('cc', channel, d1);
      if (match) {
        this.callbacks.onControlTarget(match.target, norm, d2);
      }
      this.emit();
      return;
    }

    if (cmd === 0x90 && d2 > 0) {
      const vel = d2 / 127;
      this.state.lastMessageLabel = `CH${channel + 1} NOTE ${d1} · VEL ${d2}`;

      if (this.state.learnTarget) {
        this.bindLearnedMapping('note', channel, d1, this.state.learnTarget);
        this.callbacks.onControlTarget(this.state.learnTarget, 1, d2);
        this.state.learnTarget = null;
        this.emit();
        return;
      }

      const match = this.findMapping('note', channel, d1);
      if (match) {
        this.callbacks.onControlTarget(match.target, vel, d2);
      } else {
        this.callbacks.onNoteOn?.(d1, vel);
      }
      this.emit();
      return;
    }

    if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
      const match = this.findMapping('note', channel, d1);
      if (match) {
        if (match.target.endsWith('.jogTouch')) {
          this.callbacks.onControlTarget(match.target, 0, 0);
        }
      } else {
        this.callbacks.onNoteOff?.(d1);
      }
    }
  }

  private bindLearnedMapping(
    type: 'cc' | 'note',
    channel: number,
    number: number,
    target: string
  ): void {
    this.state.mappings = this.state.mappings.filter(
      (m) => m.target !== target && !(m.type === type && m.channel === channel && m.number === number)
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

/**
 * ARTSS Polyphonic Subtractive Synthesizer (8-Voice) & 8-Slice Performance Sampler
 * Realtime-safe voice management, click-free ADSR, tempo-synced LFO,
 * cached reverse buffer playback, choke groups, and zero-GC oscilloscope tap.
 */
import {
  SamplerPlaybackMode,
  SamplerState,
  SynthLfoRateDiv,
  SynthLfoTarget,
  SynthMode,
  SynthPreset,
  SynthScaleMode,
  SynthState,
  SynthWaveform,
} from '../types';

export const SYNTH_PRESETS: SynthPreset[] = [
  {
    name: 'ACID 303',
    tag: 'BASS',
    waveform: 'sawtooth',
    subLevel: 0.42,
    detuneCents: 6,
    cutoffHz: 1150,
    resonance: 11.5,
    attackSec: 0.006,
    decaySec: 0.24,
    sustain: 0.22,
    releaseSec: 0.14,
    lfoRateDiv: '1/16',
    lfoDepth: 0.28,
    lfoTarget: 'cutoff',
  },
  {
    name: 'SUB 808',
    tag: 'SUB',
    waveform: 'sine',
    subLevel: 0.85,
    detuneCents: 2,
    cutoffHz: 420,
    resonance: 1.8,
    attackSec: 0.008,
    decaySec: 0.55,
    sustain: 0.45,
    releaseSec: 0.35,
    lfoRateDiv: '1/4',
    lfoDepth: 0.06,
    lfoTarget: 'pitch',
  },
  {
    name: 'CYBER SAW',
    tag: 'LEAD',
    waveform: 'sawtooth',
    subLevel: 0.32,
    detuneCents: 24,
    cutoffHz: 4600,
    resonance: 4.2,
    attackSec: 0.012,
    decaySec: 0.32,
    sustain: 0.72,
    releaseSec: 0.28,
    lfoRateDiv: '1/8',
    lfoDepth: 0.14,
    lfoTarget: 'pitch',
  },
  {
    name: 'WARM PAD',
    tag: 'PAD',
    waveform: 'triangle',
    subLevel: 0.36,
    detuneCents: 18,
    cutoffHz: 2200,
    resonance: 2.4,
    attackSec: 0.32,
    decaySec: 0.6,
    sustain: 0.82,
    releaseSec: 0.95,
    lfoRateDiv: '1/2',
    lfoDepth: 0.34,
    lfoTarget: 'cutoff',
  },
  {
    name: 'PLUCK ARP',
    tag: 'PLUCK',
    waveform: 'square',
    subLevel: 0.22,
    detuneCents: 10,
    cutoffHz: 3200,
    resonance: 5.5,
    attackSec: 0.004,
    decaySec: 0.16,
    sustain: 0.08,
    releaseSec: 0.18,
    lfoRateDiv: '1/8',
    lfoDepth: 0.18,
    lfoTarget: 'cutoff',
  },
  {
    name: 'FM BELL',
    tag: 'KEYS',
    waveform: 'triangle',
    subLevel: 0.12,
    detuneCents: 32,
    cutoffHz: 9500,
    resonance: 3.1,
    attackSec: 0.005,
    decaySec: 0.65,
    sustain: 0.18,
    releaseSec: 0.75,
    lfoRateDiv: '1/4',
    lfoDepth: 0.22,
    lfoTarget: 'amp',
  },
];

const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
];

const SCALE_STEPS: Record<SynthScaleMode, number[]> = {
  CHROMATIC: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  MINOR: [0, 2, 3, 5, 7, 8, 10],
  MAJOR: [0, 2, 4, 5, 7, 9, 11],
  PENTA: [0, 3, 5, 7, 10],
};

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi: number): string {
  const safe = Math.max(0, Math.min(127, Math.round(midi)));
  const octave = Math.floor(safe / 12) - 1;
  return `${NOTE_NAMES[safe % 12]}${octave}`;
}

export function isBlackKeyMidi(midi: number): boolean {
  const n = ((midi % 12) + 12) % 12;
  return n === 1 || n === 3 || n === 6 || n === 8 || n === 10;
}

export function getKeyboardNotes(
  baseOctave: number,
  scale: SynthScaleMode
): Array<{ midi: number; label: string; isSharp: boolean }> {
  const baseMidi = (baseOctave + 1) * 12; // e.g. octave 3 -> C3 = 48
  if (scale === 'CHROMATIC') {
    const out: Array<{ midi: number; label: string; isSharp: boolean }> = [];
    for (let i = 0; i < 20; i++) {
      const midi = baseMidi + i;
      out.push({
        midi,
        label: midiToNoteName(midi),
        isSharp: isBlackKeyMidi(midi),
      });
    }
    return out;
  }
  const steps = SCALE_STEPS[scale];
  const out: Array<{ midi: number; label: string; isSharp: boolean }> = [];
  for (let oct = 0; oct < 3; oct++) {
    for (let s = 0; s < steps.length; s++) {
      if (out.length >= 16) break;
      const midi = baseMidi + oct * 12 + steps[s];
      out.push({
        midi,
        label: midiToNoteName(midi),
        isSharp: isBlackKeyMidi(midi),
      });
    }
  }
  return out;
}

interface ActiveSynthVoice {
  midi: number;
  startedAt: number;
  oscA: OscillatorNode;
  oscB: OscillatorNode;
  subOsc: OscillatorNode;
  filter: BiquadFilterNode;
  amp: GainNode;
  lfoDepthGain: GainNode;
  released: boolean;
}

interface ActiveSliceVoice {
  sliceIndex: number;
  source: AudioBufferSourceNode;
  amp: GainNode;
}

export function createInitialSynthState(): SynthState {
  const p = SYNTH_PRESETS[0];
  return {
    mode: 'SYNTH',
    presetIndex: 0,
    waveform: p.waveform,
    subLevel: p.subLevel,
    detuneCents: p.detuneCents,
    cutoffHz: p.cutoffHz,
    resonance: p.resonance,
    attackSec: p.attackSec,
    decaySec: p.decaySec,
    sustain: p.sustain,
    releaseSec: p.releaseSec,
    lfoRateDiv: p.lfoRateDiv,
    lfoDepth: p.lfoDepth,
    lfoTarget: p.lfoTarget,
    octave: 3,
    scaleLock: 'MINOR',
    volume: 0.78,
    activeNotes: [],
  };
}

export function createInitialSamplerState(): SamplerState {
  return {
    sourceName: 'ARTSS CHORD KIT',
    durationSec: 2.0,
    playbackMode: 'oneshot',
    pitchSemitones: 0,
    attackSec: 0.005,
    releaseSec: 0.16,
    chokeEnabled: true,
    sliceCount: 8,
    slicePoints: [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875],
    activeSliceIndex: -1,
    volume: 0.88,
    waveformPeaks: Array.from({ length: 96 }, (_, i) => {
      const slicePhase = (i % 12) / 12;
      return Math.max(0.12, Math.exp(-slicePhase * 2.8) * (0.75 + 0.25 * Math.sin(i * 0.7)));
    }),
  };
}

export class PolySynthSamplerEngine {
  private ctx: AudioContext | null = null;
  private outputBus: GainNode | null = null;
  private synthBus: GainNode | null = null;
  private samplerBus: GainNode | null = null;
  private tapeWarmBassFilter: BiquadFilterNode | null = null;
  private tapeHighRollFilter: BiquadFilterNode | null = null;
  private scopeAnalyser: AnalyserNode | null = null;
  private scopeBuffer = new Float32Array(new ArrayBuffer(128 * 4));

  // Analog Vinyl/Tape Slowdown & Hold state (3-tap hold + automatic tape deceleration)
  public tapeSlowdownActive = false;
  public tapeSlowdownRatio = 1.0;

  // Global tempo-synced LFO for poly synth
  private lfoOsc: OscillatorNode | null = null;
  private voices: ActiveSynthVoice[] = [];
  private readonly maxVoices = 8;

  // Sampler buffers (normal + cached reversed)
  private samplerBuffer: AudioBuffer | null = null;
  private samplerReverseBuffer: AudioBuffer | null = null;
  private activeSlices: ActiveSliceVoice[] = [];

  public synth: SynthState = createInitialSynthState();
  public sampler: SamplerState = createInitialSamplerState();

  public connect(ctx: AudioContext, destination: AudioNode, bpm: number): void {
    this.ctx = ctx;
    if (this.outputBus) {
      try {
        this.outputBus.disconnect();
      } catch {
        // ignore
      }
    }

    this.outputBus = ctx.createGain();
    this.outputBus.gain.value = 1.0;

    this.synthBus = ctx.createGain();
    this.synthBus.gain.value = this.synth.volume;

    this.samplerBus = ctx.createGain();
    this.samplerBus.gain.value = this.sampler.volume;

    // Analog Vinyl / Tape Voicing Stage: lower frequencies warmer/louder (+5.5 dB shelf @ 155 Hz),
    // higher frequencies smoothly quieter (-4.2 dB shelf + 7.2 kHz analog head lowpass)
    this.tapeWarmBassFilter = ctx.createBiquadFilter();
    this.tapeWarmBassFilter.type = 'lowshelf';
    this.tapeWarmBassFilter.frequency.value = 155;
    this.tapeWarmBassFilter.gain.value = 5.5;

    this.tapeHighRollFilter = ctx.createBiquadFilter();
    this.tapeHighRollFilter.type = 'lowpass';
    this.tapeHighRollFilter.frequency.value = 6800;
    this.tapeHighRollFilter.Q.value = 0.72;

    this.scopeAnalyser = ctx.createAnalyser();
    this.scopeAnalyser.fftSize = 256;
    this.scopeAnalyser.smoothingTimeConstant = 0.65;

    this.synthBus.connect(this.tapeWarmBassFilter);
    this.samplerBus.connect(this.tapeWarmBassFilter);
    this.tapeWarmBassFilter.connect(this.tapeHighRollFilter);
    this.tapeHighRollFilter.connect(this.outputBus);
    this.outputBus.connect(this.scopeAnalyser);
    this.outputBus.connect(destination);

    // Start global tempo-synced LFO
    if (this.lfoOsc) {
      try {
        this.lfoOsc.stop();
        this.lfoOsc.disconnect();
      } catch {
        // ignore
      }
    }
    this.lfoOsc = ctx.createOscillator();
    this.lfoOsc.type = 'sine';
    this.lfoOsc.frequency.value = this.computeLfoHz(bpm, this.synth.lfoRateDiv);
    this.lfoOsc.start();

    if (!this.samplerBuffer) {
      this.createDefaultChordSliceBuffer(ctx);
    }
  }

  private computeLfoHz(bpm: number, div: SynthLfoRateDiv): number {
    const beatsPerSec = Math.max(60, bpm) / 60;
    switch (div) {
      case '1/2':
        return beatsPerSec * 0.5;
      case '1/4':
        return beatsPerSec;
      case '1/8':
        return beatsPerSec * 2;
      case '1/16':
        return beatsPerSec * 4;
      default:
        return beatsPerSec;
    }
  }

  public syncBpm(bpm: number): void {
    if (!this.ctx || !this.lfoOsc) return;
    const hz = this.computeLfoHz(bpm, this.synth.lfoRateDiv);
    this.lfoOsc.frequency.setTargetAtTime(hz, this.ctx.currentTime, 0.02);
  }

  public getOscilloscopeSamples(): Float32Array {
    if (!this.scopeAnalyser) return this.scopeBuffer;
    this.scopeAnalyser.getFloatTimeDomainData(this.scopeBuffer);
    return this.scopeBuffer;
  }

  public setMode(mode: SynthMode): void {
    this.synth.mode = mode;
  }

  public applyPreset(index: number, bpm: number): void {
    const safe = ((index % SYNTH_PRESETS.length) + SYNTH_PRESETS.length) % SYNTH_PRESETS.length;
    const p = SYNTH_PRESETS[safe];
    this.synth.presetIndex = safe;
    this.synth.waveform = p.waveform;
    this.synth.subLevel = p.subLevel;
    this.synth.detuneCents = p.detuneCents;
    this.synth.cutoffHz = p.cutoffHz;
    this.synth.resonance = p.resonance;
    this.synth.attackSec = p.attackSec;
    this.synth.decaySec = p.decaySec;
    this.synth.sustain = p.sustain;
    this.synth.releaseSec = p.releaseSec;
    this.synth.lfoRateDiv = p.lfoRateDiv;
    this.synth.lfoDepth = p.lfoDepth;
    this.synth.lfoTarget = p.lfoTarget;
    this.syncBpm(bpm);
    this.updateLiveVoices();
  }

  public setWaveform(wf: SynthWaveform): void {
    this.synth.waveform = wf;
    for (const v of this.voices) {
      v.oscA.type = wf;
      v.oscB.type = wf;
    }
  }

  public setParam(
    param:
      | 'subLevel'
      | 'detuneCents'
      | 'cutoffHz'
      | 'resonance'
      | 'attackSec'
      | 'decaySec'
      | 'sustain'
      | 'releaseSec'
      | 'lfoDepth'
      | 'volume',
    value: number
  ): void {
    this.synth[param] = value;
    if (param === 'volume' && this.synthBus && this.ctx) {
      this.synthBus.gain.setTargetAtTime(value, this.ctx.currentTime, 0.012);
    }
    this.updateLiveVoices();
  }

  public setLfoTarget(target: SynthLfoTarget): void {
    this.synth.lfoTarget = target;
  }

  public setLfoRateDiv(div: SynthLfoRateDiv, bpm: number): void {
    this.synth.lfoRateDiv = div;
    this.syncBpm(bpm);
  }

  public setOctave(octave: number): void {
    this.synth.octave = Math.max(1, Math.min(5, Math.round(octave)));
  }

  public setScaleLock(scale: SynthScaleMode): void {
    this.synth.scaleLock = scale;
  }

  private updateLiveVoices(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const v of this.voices) {
      v.oscB.detune.setTargetAtTime(this.synth.detuneCents, t, 0.015);
      v.filter.frequency.setTargetAtTime(this.synth.cutoffHz, t, 0.018);
      v.filter.Q.setTargetAtTime(this.synth.resonance, t, 0.018);
      if (this.synth.lfoTarget === 'cutoff') {
        v.lfoDepthGain.gain.setTargetAtTime(
          this.synth.lfoDepth * Math.min(3600, this.synth.cutoffHz * 0.75),
          t,
          0.02
        );
      } else if (this.synth.lfoTarget === 'pitch') {
        v.lfoDepthGain.gain.setTargetAtTime(this.synth.lfoDepth * 42, t, 0.02);
      } else {
        v.lfoDepthGain.gain.setTargetAtTime(this.synth.lfoDepth * 0.35, t, 0.02);
      }
    }
  }

  public noteOn(midi: number, velocity = 0.85): void {
    if (!this.ctx || !this.synthBus || !this.lfoOsc) return;
    const now = this.ctx.currentTime;
    const vel = Math.max(0.08, Math.min(1, velocity));

    // Retrigger same note cleanly
    const existingIdx = this.voices.findIndex((v) => v.midi === midi && !v.released);
    if (existingIdx >= 0) {
      this.forceStopVoice(this.voices[existingIdx]);
      this.voices.splice(existingIdx, 1);
    }

    // Voice stealing if at polyphony ceiling
    if (this.voices.length >= this.maxVoices) {
      this.voices.sort((a, b) => a.startedAt - b.startedAt);
      const oldest = this.voices.shift();
      if (oldest) this.forceStopVoice(oldest);
    }

    const freq = midiToFreq(midi);
    const oscA = this.ctx.createOscillator();
    const oscB = this.ctx.createOscillator();
    const subOsc = this.ctx.createOscillator();
    const oscAMix = this.ctx.createGain();
    const oscBMix = this.ctx.createGain();
    const subMix = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    const amp = this.ctx.createGain();
    const lfoDepthGain = this.ctx.createGain();

    oscA.type = this.synth.waveform;
    oscB.type = this.synth.waveform;
    subOsc.type = 'sine';

    oscA.frequency.setValueAtTime(freq, now);
    oscB.frequency.setValueAtTime(freq, now);
    oscB.detune.setValueAtTime(this.synth.detuneCents, now);
    subOsc.frequency.setValueAtTime(freq * 0.5, now);

    oscAMix.gain.value = 0.42;
    oscBMix.gain.value = 0.34;
    subMix.gain.value = this.synth.subLevel * 0.45;

    filter.type = 'lowpass';
    const envPeakHz = Math.min(18000, this.synth.cutoffHz * (1.25 + vel * 1.45));
    filter.frequency.setValueAtTime(Math.max(80, this.synth.cutoffHz * 0.65), now);
    filter.frequency.linearRampToValueAtTime(envPeakHz, now + Math.max(0.004, this.synth.attackSec));
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(80, this.synth.cutoffHz),
      now + Math.max(0.004, this.synth.attackSec) + Math.max(0.03, this.synth.decaySec)
    );
    filter.Q.setValueAtTime(this.synth.resonance, now);

    // Click-free ADSR amplitude envelope
    const peakAmp = 0.36 * vel;
    const sustainAmp = Math.max(0.0005, peakAmp * this.synth.sustain);
    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.linearRampToValueAtTime(peakAmp, now + Math.max(0.004, this.synth.attackSec));
    amp.gain.exponentialRampToValueAtTime(
      sustainAmp,
      now + Math.max(0.004, this.synth.attackSec) + Math.max(0.03, this.synth.decaySec)
    );

    // Connect tempo-synced LFO to selected modulation target
    this.lfoOsc.connect(lfoDepthGain);
    if (this.synth.lfoTarget === 'cutoff') {
      lfoDepthGain.gain.value =
        this.synth.lfoDepth * Math.min(3600, this.synth.cutoffHz * 0.75);
      lfoDepthGain.connect(filter.frequency);
    } else if (this.synth.lfoTarget === 'pitch') {
      lfoDepthGain.gain.value = this.synth.lfoDepth * 42;
      lfoDepthGain.connect(oscA.detune);
      lfoDepthGain.connect(oscB.detune);
    } else {
      lfoDepthGain.gain.value = this.synth.lfoDepth * 0.14;
      lfoDepthGain.connect(amp.gain);
    }

    oscA.connect(oscAMix);
    oscB.connect(oscBMix);
    subOsc.connect(subMix);
    oscAMix.connect(filter);
    oscBMix.connect(filter);
    subMix.connect(filter);
    filter.connect(amp);
    amp.connect(this.synthBus);

    oscA.start(now);
    oscB.start(now);
    subOsc.start(now);

    this.voices.push({
      midi,
      startedAt: now,
      oscA,
      oscB,
      subOsc,
      filter,
      amp,
      lfoDepthGain,
      released: false,
    });
    this.syncActiveNotesList();
  }

  public noteOff(midi: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const rel = Math.max(0.03, this.synth.releaseSec);

    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i];
      if (v.midi === midi && !v.released) {
        v.released = true;
        try {
          v.amp.gain.cancelScheduledValues(now);
          v.amp.gain.setTargetAtTime(0.0001, now, rel * 0.28);
          const stopAt = now + rel + 0.05;
          v.oscA.stop(stopAt);
          v.oscB.stop(stopAt);
          v.subOsc.stop(stopAt);
          window.setTimeout(() => {
            this.cleanupVoiceNodes(v);
            const idx = this.voices.indexOf(v);
            if (idx >= 0) this.voices.splice(idx, 1);
          }, Math.ceil((rel + 0.08) * 1000));
        } catch {
          this.voices.splice(i, 1);
        }
      }
    }
    this.syncActiveNotesList();
  }

  public allNotesOff(): void {
    this.setTapeSlowdownMode(false);
    for (const v of [...this.voices]) {
      this.forceStopVoice(v);
    }
    this.voices = [];
    this.stopAllSlices();
    this.syncActiveNotesList();
  }

  /**
   * 3-Tap Analog Tape/Vinyl Hold & Slowdown:
   * Automatically slows down active voices and sampler slices like a vinyl platter / tape reel,
   * while making lower frequencies louder (+8.5 dB warm bass shelf) and higher frequencies quieter
   * (rolling off the analog head lowpass down to 2.2 kHz), while continuing to play in Hold mode.
   */
  public setTapeSlowdownMode(active: boolean, targetRatio = 0.68): void {
    this.tapeSlowdownActive = active;
    this.tapeSlowdownRatio = active ? Math.max(0.45, Math.min(0.95, targetRatio)) : 1.0;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const timeConst = active ? 0.38 : 0.14;

    if (this.tapeWarmBassFilter) {
      this.tapeWarmBassFilter.gain.cancelScheduledValues(now);
      this.tapeWarmBassFilter.gain.setTargetAtTime(active ? 8.5 : 5.5, now, timeConst);
    }
    if (this.tapeHighRollFilter) {
      this.tapeHighRollFilter.frequency.cancelScheduledValues(now);
      this.tapeHighRollFilter.frequency.setTargetAtTime(active ? 2250 : 6800, now, timeConst);
    }

    for (const v of this.voices) {
      if (v.released) continue;
      const baseFreq = midiToFreq(v.midi);
      const targetFreq = baseFreq * this.tapeSlowdownRatio;
      v.oscA.frequency.cancelScheduledValues(now);
      v.oscB.frequency.cancelScheduledValues(now);
      v.subOsc.frequency.cancelScheduledValues(now);
      v.oscA.frequency.setTargetAtTime(targetFreq, now, timeConst);
      v.oscB.frequency.setTargetAtTime(targetFreq, now, timeConst);
      v.subOsc.frequency.setTargetAtTime(targetFreq * 0.5, now, timeConst);
      // Boost sub-harmonic warmth and gently roll down voice filter on slowdown
      v.filter.frequency.setTargetAtTime(
        active ? Math.max(180, this.synth.cutoffHz * 0.58) : this.synth.cutoffHz,
        now,
        timeConst
      );
    }

    const baseRate = Math.pow(2, this.sampler.pitchSemitones / 12);
    for (const sl of this.activeSlices) {
      try {
        sl.source.playbackRate.cancelScheduledValues(now);
        sl.source.playbackRate.setTargetAtTime(
          baseRate * this.tapeSlowdownRatio,
          now,
          timeConst
        );
      } catch {
        // ignore
      }
    }
  }

  private forceStopVoice(v: ActiveSynthVoice): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    try {
      v.amp.gain.cancelScheduledValues(now);
      v.amp.gain.setTargetAtTime(0.0001, now, 0.008);
      v.oscA.stop(now + 0.03);
      v.oscB.stop(now + 0.03);
      v.subOsc.stop(now + 0.03);
    } catch {
      // ignore
    }
    window.setTimeout(() => this.cleanupVoiceNodes(v), 50);
  }

  private cleanupVoiceNodes(v: ActiveSynthVoice): void {
    try {
      v.lfoDepthGain.disconnect();
      v.filter.disconnect();
      v.amp.disconnect();
    } catch {
      // ignore
    }
  }

  private syncActiveNotesList(): void {
    this.synth.activeNotes = this.voices
      .filter((v) => !v.released)
      .map((v) => v.midi);
  }

  // =========================================================================
  // 8-SLICE SAMPLER ENGINE
  // =========================================================================

  private createDefaultChordSliceBuffer(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const duration = 2.0;
    const total = Math.floor(sr * duration);
    const buffer = ctx.createBuffer(2, total, sr);
    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);

    // 8 distinct rhythmic chord/perc stabs (0.25s each) for immediate live slicing
    const chordRoots = [130.81, 155.56, 174.61, 196.0, 233.08, 261.63, 196.0, 146.83];
    const sliceLen = Math.floor(total / 8);

    for (let s = 0; s < 8; s++) {
      const root = chordRoots[s];
      const freqs = [root, root * 1.1892, root * 1.4983, root * 1.7818];
      const start = s * sliceLen;
      for (let i = 0; i < sliceLen; i++) {
        const t = i / sr;
        const env = Math.min(1, i / (sr * 0.004)) * Math.exp(-t * 9.5);
        let sigL = 0;
        let sigR = 0;
        for (let k = 0; k < freqs.length; k++) {
          const phase = 2 * Math.PI * freqs[k] * t;
          const saw = (2 / Math.PI) * Math.atan(Math.tan(phase * 0.5) * 0.85);
          sigL += saw * (k % 2 === 0 ? 0.24 : 0.16);
          sigR += saw * (k % 2 === 1 ? 0.24 : 0.16);
        }
        // Subtle transient click for crisp slice start
        const transient = i < sr * 0.01 ? Math.sin(2 * Math.PI * 180 * t) * Math.exp(-t * 180) * 0.35 : 0;
        chL[start + i] = Math.max(-0.95, Math.min(0.95, (sigL + transient) * env));
        chR[start + i] = Math.max(-0.95, Math.min(0.95, (sigR + transient) * env));
      }
    }

    this.loadSamplerBuffer(buffer, 'ARTSS CHORD KIT');
  }

  public loadSamplerBuffer(buffer: AudioBuffer, name: string): void {
    this.samplerBuffer = buffer;
    this.samplerReverseBuffer = this.buildReversedBuffer(buffer);
    this.sampler.sourceName = name.toUpperCase().slice(0, 28);
    this.sampler.durationSec = buffer.duration;
    this.sampler.waveformPeaks = this.computePeaks(buffer, 96);
    this.sampler.slicePoints = this.detectTransientSlices(buffer, 8);
    this.sampler.activeSliceIndex = -1;
  }

  private buildReversedBuffer(src: AudioBuffer): AudioBuffer | null {
    if (!this.ctx) return null;
    const rev = this.ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const sData = src.getChannelData(ch);
      const dData = rev.getChannelData(ch);
      const len = sData.length;
      for (let i = 0; i < len; i++) {
        dData[i] = sData[len - 1 - i];
      }
    }
    return rev;
  }

  private computePeaks(buffer: AudioBuffer, bins: number): number[] {
    const ch0 = buffer.getChannelData(0);
    const step = Math.max(1, Math.floor(ch0.length / bins));
    const peaks: number[] = [];
    for (let b = 0; b < bins; b++) {
      const start = b * step;
      const end = Math.min(ch0.length, start + step);
      const innerStep = Math.max(1, Math.floor((end - start) / 48));
      let maxVal = 0;
      for (let i = start; i < end; i += innerStep) {
        const v = Math.abs(ch0[i]);
        if (v > maxVal) maxVal = v;
      }
      peaks.push(Math.min(1, Math.max(0.06, maxVal)));
    }
    return peaks;
  }

  private detectTransientSlices(buffer: AudioBuffer, count: number): number[] {
    // Hybrid equal-grid + local transient snap within +/-3% window for musical chops
    const ch0 = buffer.getChannelData(0);
    const len = ch0.length;
    const points: number[] = [];
    for (let i = 0; i < count; i++) {
      if (i === 0) {
        points.push(0);
        continue;
      }
      const nominal = i / count;
      const searchStart = Math.max(0, Math.floor((nominal - 0.025) * len));
      const searchEnd = Math.min(len - 1, Math.floor((nominal + 0.025) * len));
      let bestIdx = Math.floor(nominal * len);
      let bestEnergy = 0;
      const stride = Math.max(1, Math.floor((searchEnd - searchStart) / 64));
      for (let p = searchStart; p < searchEnd; p += stride) {
        const e = Math.abs(ch0[p]);
        if (e > bestEnergy * 1.15) {
          bestEnergy = e;
          bestIdx = p;
        }
      }
      points.push(bestIdx / len);
    }
    return points;
  }

  public setSamplerMode(mode: SamplerPlaybackMode): void {
    this.sampler.playbackMode = mode;
  }

  public setSamplerPitch(semitones: number): void {
    this.sampler.pitchSemitones = Math.max(-12, Math.min(12, Math.round(semitones)));
  }

  public setSamplerParam(
    param: 'attackSec' | 'releaseSec' | 'volume',
    value: number
  ): void {
    this.sampler[param] = value;
    if (param === 'volume' && this.samplerBus && this.ctx) {
      this.samplerBus.gain.setTargetAtTime(value, this.ctx.currentTime, 0.012);
    }
  }

  public toggleSamplerChoke(): void {
    this.sampler.chokeEnabled = !this.sampler.chokeEnabled;
  }

  public triggerSlice(sliceIndex: number, velocity = 0.9, forceLoopHold = false): void {
    if (!this.ctx || !this.samplerBus || !this.samplerBuffer) return;
    const idx = Math.max(0, Math.min(this.sampler.sliceCount - 1, sliceIndex));
    const now = this.ctx.currentTime;

    if (this.sampler.chokeEnabled || forceLoopHold) {
      this.stopAllSlices();
    }

    const isRev = this.sampler.playbackMode === 'reverse';
    const buf = isRev && this.samplerReverseBuffer
      ? this.samplerReverseBuffer
      : this.samplerBuffer;

    const startNorm = this.sampler.slicePoints[idx] ?? idx / this.sampler.sliceCount;
    const nextNorm =
      idx + 1 < this.sampler.sliceCount
        ? (this.sampler.slicePoints[idx + 1] ?? (idx + 1) / this.sampler.sliceCount)
        : 1.0;

    const dur = buf.duration;
    const sliceStart = isRev ? (1 - nextNorm) * dur : startNorm * dur;
    const sliceLen = Math.max(0.06, (nextNorm - startNorm) * dur);
    const rate = Math.pow(2, this.sampler.pitchSemitones / 12);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(rate, now);
    if (this.tapeSlowdownActive || forceLoopHold) {
      src.playbackRate.setTargetAtTime(rate * this.tapeSlowdownRatio, now, 0.36);
    }

    const amp = this.ctx.createGain();
    const peak = Math.max(0.15, Math.min(1.0, velocity));
    const atk = Math.max(0.002, this.sampler.attackSec);
    const rel = Math.max(0.02, this.sampler.releaseSec);

    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.linearRampToValueAtTime(peak, now + atk);

    src.connect(amp);
    amp.connect(this.samplerBus);

    if (this.sampler.playbackMode === 'loop' || forceLoopHold) {
      src.loop = true;
      src.loopStart = sliceStart;
      src.loopEnd = Math.min(dur, sliceStart + sliceLen);
      src.start(now, sliceStart);
    } else {
      const playDuration = sliceLen / rate;
      const fadeStart = now + Math.max(atk + 0.01, playDuration - Math.min(rel, playDuration * 0.4));
      amp.gain.setValueAtTime(peak, fadeStart);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + playDuration);
      src.start(now, sliceStart, sliceLen);
    }

    const voice: ActiveSliceVoice = { sliceIndex: idx, source: src, amp };
    this.activeSlices.push(voice);
    this.sampler.activeSliceIndex = idx;

    src.onended = () => {
      const pos = this.activeSlices.indexOf(voice);
      if (pos >= 0) this.activeSlices.splice(pos, 1);
      if (this.activeSlices.length === 0) {
        this.sampler.activeSliceIndex = -1;
      }
      try {
        amp.disconnect();
      } catch {
        // ignore
      }
    };
  }

  public releaseSlice(sliceIndex: number): void {
    if ((this.sampler.playbackMode !== 'loop' && !this.tapeSlowdownActive) || !this.ctx) return;
    const now = this.ctx.currentTime;
    const rel = Math.max(0.02, this.sampler.releaseSec);
    for (let i = this.activeSlices.length - 1; i >= 0; i--) {
      const v = this.activeSlices[i];
      if (v.sliceIndex === sliceIndex) {
        try {
          v.amp.gain.cancelScheduledValues(now);
          v.amp.gain.setTargetAtTime(0.0001, now, rel * 0.25);
          v.source.stop(now + rel + 0.02);
        } catch {
          // ignore
        }
      }
    }
  }

  public stopAllSlices(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const v of this.activeSlices) {
      try {
        v.amp.gain.cancelScheduledValues(now);
        v.amp.gain.setTargetAtTime(0.0001, now, 0.005);
        v.source.stop(now + 0.02);
      } catch {
        // ignore
      }
    }
    this.activeSlices = [];
    this.sampler.activeSliceIndex = -1;
  }
}

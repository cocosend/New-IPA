/**
 * ARTSS DJ CREATOR — Zero-Latency Procedural Studio Sampler & Smart FX Synth
 *
 * Synthesizes 14 DJ sound packs (16 pads each: Page 1 + Page 2) and 8 hold-to-trigger
 * Smart FX sound generators using pure WebAudio nodes with zero external network
 * dependencies and zero IPA bundle bloat.
 */

export type SamplerPadColor = 'cyan' | 'green' | 'crimson';

export interface SamplerPadDef {
  readonly id: string;
  readonly label: string;
  readonly color: SamplerPadColor;
  readonly recipe:
    | 'airhorn'
    | 'vocal_what'
    | 'gunshot'
    | 'cash'
    | 'riser'
    | 'lazer'
    | 'vocal_ready'
    | 'vocal_yeah'
    | 'sub_drop'
    | 'kick_808'
    | 'clap'
    | 'snare_roll'
    | 'siren'
    | 'rewind'
    | 'boom'
    | 'scratch_hit'
    | 'chord_stab'
    | 'acid_303'
    | 'hat_open'
    | 'wobble'
    | 'bell_pluck'
    | 'downsweep';
}

export interface SamplerPackDef {
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly badgeGradient: string;
  readonly accent: string;
  readonly page1: readonly SamplerPadDef[];
  readonly page2: readonly SamplerPadDef[];
}

export type SmartFxPadId =
  | 'siren'
  | 'riser'
  | 'gate'
  | 'phaser'
  | 'flanger'
  | 'beat_grid'
  | 'steel'
  | 'echo';

export interface SmartFxPadDef {
  readonly id: SmartFxPadId;
  readonly label: string;
  readonly engineFx: 'riser' | 'echo' | 'phaser' | 'gate' | 'flanger' | 'crush';
  readonly x: number;
  readonly y: number;
}

export const SMART_FX_PADS: readonly SmartFxPadDef[] = [
  { id: 'siren', label: 'Siren', engineFx: 'riser', x: 0.78, y: 0.72 },
  { id: 'riser', label: 'Riser', engineFx: 'riser', x: 0.88, y: 0.85 },
  { id: 'gate', label: 'Gate', engineFx: 'gate', x: 0.65, y: 0.62 },
  { id: 'phaser', label: 'Phaser', engineFx: 'phaser', x: 0.45, y: 0.68 },
  { id: 'flanger', label: 'Flanger', engineFx: 'flanger', x: 0.72, y: 0.82 },
  { id: 'beat_grid', label: 'Beat Grid', engineFx: 'echo', x: 0.35, y: 0.78 },
  { id: 'steel', label: 'Steel', engineFx: 'crush', x: 0.82, y: 0.74 },
  { id: 'echo', label: 'Echo', engineFx: 'echo', x: 0.68, y: 0.84 },
];

const ESSENTIAL_PAGE_1: readonly SamplerPadDef[] = [
  { id: 'airhorn', label: 'Air Horn', color: 'cyan', recipe: 'airhorn' },
  { id: 'what', label: 'What?!', color: 'green', recipe: 'vocal_what' },
  { id: 'gunshot', label: 'Gunshot', color: 'crimson', recipe: 'gunshot' },
  { id: 'cash', label: 'Cash Machine', color: 'crimson', recipe: 'cash' },
  { id: 'rise', label: 'Rise', color: 'cyan', recipe: 'riser' },
  { id: 'lazer', label: 'Lazer', color: 'crimson', recipe: 'lazer' },
  { id: 'ready', label: 'Are you ready?', color: 'green', recipe: 'vocal_ready' },
  { id: 'ohyeah', label: 'Oh Yeah', color: 'green', recipe: 'vocal_yeah' },
];

const ESSENTIAL_PAGE_2: readonly SamplerPadDef[] = [
  { id: 'subdrop', label: 'Sub Drop', color: 'cyan', recipe: 'sub_drop' },
  { id: 'kick808', label: '808 Kick', color: 'crimson', recipe: 'kick_808' },
  { id: 'clap', label: 'Clap 909', color: 'green', recipe: 'clap' },
  { id: 'snareroll', label: 'Snare Roll', color: 'green', recipe: 'snare_roll' },
  { id: 'siren', label: 'Dub Siren', color: 'cyan', recipe: 'siren' },
  { id: 'rewind', label: 'Rewind', color: 'crimson', recipe: 'rewind' },
  { id: 'boom', label: 'Impact Boom', color: 'crimson', recipe: 'boom' },
  { id: 'scratch', label: 'Scratch Hit', color: 'cyan', recipe: 'scratch_hit' },
];

export const SAMPLER_PACKS: readonly SamplerPackDef[] = [
  {
    id: 'essential',
    name: 'ARTSS Essential',
    author: 'ARTSS Studio',
    badgeGradient: 'linear-gradient(135deg,#00e5ff,#2563eb)',
    accent: '#00e5ff',
    page1: ESSENTIAL_PAGE_1,
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'house',
    name: 'House Vol. 2',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#ef4444,#7f1d1d)',
    accent: '#f87171',
    page1: [
      { id: 'h_kick', label: 'Classic Kick', color: 'cyan', recipe: 'kick_808' },
      { id: 'h_hat', label: 'Open Hat', color: 'green', recipe: 'hat_open' },
      { id: 'h_chord', label: 'House Chord', color: 'cyan', recipe: 'chord_stab' },
      { id: 'h_clap', label: 'Clap 909', color: 'crimson', recipe: 'clap' },
      { id: 'h_bell', label: 'Piano Stab', color: 'green', recipe: 'bell_pluck' },
      { id: 'h_sub', label: 'Sub Bass', color: 'cyan', recipe: 'sub_drop' },
      { id: 'h_riser', label: 'Filter Rise', color: 'crimson', recipe: 'riser' },
      { id: 'h_yeah', label: 'Vocal Hey!', color: 'green', recipe: 'vocal_yeah' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'edm',
    name: 'EDM Vol. 3',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#facc15,#a16207)',
    accent: '#facc15',
    page1: [
      { id: 'e_kick', label: 'Big Room Kick', color: 'cyan', recipe: 'boom' },
      { id: 'e_horn', label: 'Festival Horn', color: 'crimson', recipe: 'airhorn' },
      { id: 'e_riser', label: 'Main Riser', color: 'cyan', recipe: 'riser' },
      { id: 'e_snare', label: 'Snare Build', color: 'green', recipe: 'snare_roll' },
      { id: 'e_lazer', label: 'Laser Zap', color: 'crimson', recipe: 'lazer' },
      { id: 'e_drop', label: 'Sub Impact', color: 'cyan', recipe: 'sub_drop' },
      { id: 'e_ready', label: 'Hands Up!', color: 'green', recipe: 'vocal_ready' },
      { id: 'e_down', label: 'Downsweep', color: 'crimson', recipe: 'downsweep' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'techno',
    name: 'Techno',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#6366f1,#0ea5e9)',
    accent: '#818cf8',
    page1: [
      { id: 't_kick', label: 'Rumble Kick', color: 'cyan', recipe: 'boom' },
      { id: 't_303', label: 'Acid 303', color: 'green', recipe: 'acid_303' },
      { id: 't_hat', label: 'Ride 909', color: 'cyan', recipe: 'hat_open' },
      { id: 't_clap', label: 'Dark Clap', color: 'crimson', recipe: 'clap' },
      { id: 't_siren', label: 'Rave Siren', color: 'crimson', recipe: 'siren' },
      { id: 't_sweep', label: 'Noise Sweep', color: 'cyan', recipe: 'riser' },
      { id: 't_chord', label: 'Dub Chord', color: 'green', recipe: 'chord_stab' },
      { id: 't_fall', label: 'Dark Fall', color: 'crimson', recipe: 'downsweep' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'trap',
    name: 'Trap',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#d97706,#451a03)',
    accent: '#fbbf24',
    page1: [
      { id: 'tr_808', label: '808 Sub', color: 'crimson', recipe: 'kick_808' },
      { id: 'tr_snare', label: 'Trap Snare', color: 'cyan', recipe: 'clap' },
      { id: 'tr_hat', label: 'Hi-Hat Roll', color: 'green', recipe: 'snare_roll' },
      { id: 'tr_horn', label: 'Brass Horn', color: 'crimson', recipe: 'airhorn' },
      { id: 'tr_gun', label: 'Gunshot', color: 'crimson', recipe: 'gunshot' },
      { id: 'tr_bell', label: 'Dark Bell', color: 'cyan', recipe: 'bell_pluck' },
      { id: 'tr_what', label: 'What?!', color: 'green', recipe: 'vocal_what' },
      { id: 'tr_drop', label: '808 Drop', color: 'cyan', recipe: 'sub_drop' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'riser-fx',
    name: 'Riser FX',
    author: 'FX Lab',
    badgeGradient: 'linear-gradient(135deg,#22c55e,#15803d)',
    accent: '#4ade80',
    page1: [
      { id: 'rf_1', label: 'White Riser', color: 'cyan', recipe: 'riser' },
      { id: 'rf_2', label: 'Laser Climb', color: 'green', recipe: 'lazer' },
      { id: 'rf_3', label: 'Siren Climb', color: 'crimson', recipe: 'siren' },
      { id: 'rf_4', label: 'Snare Rush', color: 'green', recipe: 'snare_roll' },
      { id: 'rf_5', label: 'Acid Rise', color: 'cyan', recipe: 'acid_303' },
      { id: 'rf_6', label: 'Horn Swell', color: 'crimson', recipe: 'airhorn' },
      { id: 'rf_7', label: 'Rewind Up', color: 'cyan', recipe: 'rewind' },
      { id: 'rf_8', label: 'Tension Build', color: 'green', recipe: 'wobble' },
    ],
    page2: ESSENTIAL_PAGE_1,
  },
  {
    id: 'siren-fx',
    name: 'Siren FX',
    author: 'FX Lab',
    badgeGradient: 'linear-gradient(135deg,#eab308,#713f12)',
    accent: '#fde047',
    page1: [
      { id: 'sf_1', label: 'Dub Siren', color: 'cyan', recipe: 'siren' },
      { id: 'sf_2', label: 'Air Horn', color: 'crimson', recipe: 'airhorn' },
      { id: 'sf_3', label: 'Laser Alarm', color: 'crimson', recipe: 'lazer' },
      { id: 'sf_4', label: 'Club Alert', color: 'green', recipe: 'riser' },
      { id: 'sf_5', label: 'Reggae Dub', color: 'green', recipe: 'siren' },
      { id: 'sf_6', label: 'Impact Horn', color: 'crimson', recipe: 'boom' },
      { id: 'sf_7', label: 'Scratch Siren', color: 'cyan', recipe: 'scratch_hit' },
      { id: 'sf_8', label: 'Power Down', color: 'cyan', recipe: 'downsweep' },
    ],
    page2: ESSENTIAL_PAGE_1,
  },
  {
    id: 'downsweep-fx',
    name: 'Downsweep FX',
    author: 'FX Lab',
    badgeGradient: 'linear-gradient(135deg,#38bdf8,#1e3a8a)',
    accent: '#38bdf8',
    page1: [
      { id: 'df_1', label: 'Sub Drop', color: 'cyan', recipe: 'sub_drop' },
      { id: 'df_2', label: 'Downsweep', color: 'cyan', recipe: 'downsweep' },
      { id: 'df_3', label: 'Vinyl Brake', color: 'crimson', recipe: 'rewind' },
      { id: 'df_4', label: 'Explosion', color: 'crimson', recipe: 'boom' },
      { id: 'df_5', label: 'Laser Down', color: 'green', recipe: 'lazer' },
      { id: 'df_6', label: 'Gunshot Fall', color: 'crimson', recipe: 'gunshot' },
      { id: 'df_7', label: 'Wobble Fall', color: 'green', recipe: 'wobble' },
      { id: 'df_8', label: 'Deep 808', color: 'cyan', recipe: 'kick_808' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'dubstep',
    name: 'Dubstep Vol. 2',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#84cc16,#14532d)',
    accent: '#a3e635',
    page1: [
      { id: 'db_1', label: 'Wobble Bass', color: 'green', recipe: 'wobble' },
      { id: 'db_2', label: 'Heavy Snare', color: 'crimson', recipe: 'clap' },
      { id: 'db_3', label: 'Sub Impact', color: 'cyan', recipe: 'boom' },
      { id: 'db_4', label: 'Laser Gun', color: 'crimson', recipe: 'lazer' },
      { id: 'db_5', label: 'Acid Growl', color: 'green', recipe: 'acid_303' },
      { id: 'db_6', label: 'Drop Siren', color: 'cyan', recipe: 'siren' },
      { id: 'db_7', label: 'Down Fall', color: 'crimson', recipe: 'downsweep' },
      { id: 'db_8', label: 'Ready?!', color: 'green', recipe: 'vocal_ready' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'electro',
    name: 'Electro Vol. 2',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#ec4899,#4c1d95)',
    accent: '#f472b6',
    page1: [
      { id: 'el_1', label: 'Electro Kick', color: 'cyan', recipe: 'kick_808' },
      { id: 'el_2', label: 'FM Zap', color: 'crimson', recipe: 'lazer' },
      { id: 'el_3', label: 'Synth Chord', color: 'cyan', recipe: 'chord_stab' },
      { id: 'el_4', label: 'Clap 808', color: 'green', recipe: 'clap' },
      { id: 'el_5', label: 'Acid Blip', color: 'green', recipe: 'acid_303' },
      { id: 'el_6', label: 'Electro Rise', color: 'cyan', recipe: 'riser' },
      { id: 'el_7', label: 'Scratch Hit', color: 'crimson', recipe: 'scratch_hit' },
      { id: 'el_8', label: 'Bell Pluck', color: 'green', recipe: 'bell_pluck' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'trance',
    name: 'Trance',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#3b82f6,#312e81)',
    accent: '#60a5fa',
    page1: [
      { id: 'tn_1', label: 'Trance Kick', color: 'cyan', recipe: 'kick_808' },
      { id: 'tn_2', label: 'Pluck Lead', color: 'cyan', recipe: 'bell_pluck' },
      { id: 'tn_3', label: 'Uplift Riser', color: 'green', recipe: 'riser' },
      { id: 'tn_4', label: 'Chord Wash', color: 'cyan', recipe: 'chord_stab' },
      { id: 'tn_5', label: 'Snare Rush', color: 'green', recipe: 'snare_roll' },
      { id: 'tn_6', label: 'Acid 303', color: 'crimson', recipe: 'acid_303' },
      { id: 'tn_7', label: 'Sub Boom', color: 'crimson', recipe: 'boom' },
      { id: 'tn_8', label: 'Down Sweep', color: 'cyan', recipe: 'downsweep' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'breaks',
    name: 'Breaks',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#f59e0b,#78350f)',
    accent: '#fbbf24',
    page1: [
      { id: 'br_1', label: 'Break Kick', color: 'cyan', recipe: 'kick_808' },
      { id: 'br_2', label: 'Crisp Snare', color: 'crimson', recipe: 'clap' },
      { id: 'br_3', label: 'Open Hat', color: 'green', recipe: 'hat_open' },
      { id: 'br_4', label: 'Scratch Cut', color: 'cyan', recipe: 'scratch_hit' },
      { id: 'br_5', label: 'Funk Stab', color: 'green', recipe: 'chord_stab' },
      { id: 'br_6', label: 'Rewind', color: 'crimson', recipe: 'rewind' },
      { id: 'br_7', label: 'Wobble Bass', color: 'green', recipe: 'wobble' },
      { id: 'br_8', label: 'Oh Yeah', color: 'cyan', recipe: 'vocal_yeah' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'chill',
    name: 'Chill',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#06b6d4,#164e63)',
    accent: '#22d3ee',
    page1: [
      { id: 'ch_1', label: 'Soft Kick', color: 'cyan', recipe: 'kick_808' },
      { id: 'ch_2', label: 'Warm Rhodes', color: 'green', recipe: 'chord_stab' },
      { id: 'ch_3', label: 'Bell Pluck', color: 'cyan', recipe: 'bell_pluck' },
      { id: 'ch_4', label: 'Soft Clap', color: 'green', recipe: 'clap' },
      { id: 'ch_5', label: 'Open Hat', color: 'cyan', recipe: 'hat_open' },
      { id: 'ch_6', label: 'Warm Sub', color: 'crimson', recipe: 'sub_drop' },
      { id: 'ch_7', label: 'Air Swell', color: 'green', recipe: 'riser' },
      { id: 'ch_8', label: 'Gentle Fall', color: 'cyan', recipe: 'downsweep' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
  {
    id: 'rnb',
    name: 'RNB',
    author: 'Club Loops',
    badgeGradient: 'linear-gradient(135deg,#a855f7,#3b0764)',
    accent: '#c084fc',
    page1: [
      { id: 'rn_1', label: 'Smooth 808', color: 'crimson', recipe: 'kick_808' },
      { id: 'rn_2', label: 'Finger Snap', color: 'green', recipe: 'clap' },
      { id: 'rn_3', label: 'Warm Chord', color: 'cyan', recipe: 'chord_stab' },
      { id: 'rn_4', label: 'Bell Keys', color: 'cyan', recipe: 'bell_pluck' },
      { id: 'rn_5', label: 'Cash Chime', color: 'green', recipe: 'cash' },
      { id: 'rn_6', label: 'Sub Glide', color: 'crimson', recipe: 'sub_drop' },
      { id: 'rn_7', label: 'Oh Yeah', color: 'green', recipe: 'vocal_yeah' },
      { id: 'rn_8', label: 'What?!', color: 'cyan', recipe: 'vocal_what' },
    ],
    page2: ESSENTIAL_PAGE_2,
  },
];

export class StudioSamplerSynth {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.noiseBuffer && this.ctx) {
      const len = Math.floor(this.ctx.sampleRate * 1.2);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    }
    return this.ctx;
  }

  public trigger(pad: SamplerPadDef): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.42, now);
    master.connect(ctx.destination);

    switch (pad.recipe) {
      case 'airhorn': {
        const freqs = [466.16, 471.5, 587.33, 698.46];
        freqs.forEach((f) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f * 0.94, now);
          osc.frequency.exponentialRampToValueAtTime(f, now + 0.045);
          g.gain.setValueAtTime(0.001, now);
          g.gain.linearRampToValueAtTime(0.22, now + 0.02);
          g.gain.setValueAtTime(0.22, now + 0.34);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
          osc.connect(g).connect(master);
          osc.start(now);
          osc.stop(now + 0.54);
        });
        break;
      }
      case 'gunshot':
      case 'boom': {
        const dur = pad.recipe === 'boom' ? 0.85 : 0.42;
        if (this.noiseBuffer) {
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const flt = ctx.createBiquadFilter();
          flt.type = 'lowpass';
          flt.frequency.setValueAtTime(3400, now);
          flt.frequency.exponentialRampToValueAtTime(140, now + dur);
          const ng = ctx.createGain();
          ng.gain.setValueAtTime(0.85, now);
          ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
          src.connect(flt).connect(ng).connect(master);
          src.start(now);
          src.stop(now + dur);
        }
        const sub = ctx.createOscillator();
        const sg = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(165, now);
        sub.frequency.exponentialRampToValueAtTime(34, now + dur);
        sg.gain.setValueAtTime(0.9, now);
        sg.gain.exponentialRampToValueAtTime(0.001, now + dur);
        sub.connect(sg).connect(master);
        sub.start(now);
        sub.stop(now + dur);
        break;
      }
      case 'cash':
      case 'bell_pluck': {
        const notes = pad.recipe === 'cash' ? [1318.5, 2637.0] : [523.25, 1046.5];
        notes.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, now + idx * 0.055);
          g.gain.setValueAtTime(0.001, now + idx * 0.055);
          g.gain.linearRampToValueAtTime(0.45, now + idx * 0.055 + 0.008);
          g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.45);
          osc.connect(g).connect(master);
          osc.start(now + idx * 0.055);
          osc.stop(now + idx * 0.055 + 0.48);
        });
        break;
      }
      case 'riser': {
        const dur = 0.95;
        if (this.noiseBuffer) {
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const flt = ctx.createBiquadFilter();
          flt.type = 'bandpass';
          flt.Q.setValueAtTime(3.5, now);
          flt.frequency.setValueAtTime(220, now);
          flt.frequency.exponentialRampToValueAtTime(5200, now + dur);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.05, now);
          g.gain.linearRampToValueAtTime(0.75, now + dur * 0.9);
          g.gain.exponentialRampToValueAtTime(0.001, now + dur);
          src.connect(flt).connect(g).connect(master);
          src.start(now);
          src.stop(now + dur);
        }
        break;
      }
      case 'downsweep':
      case 'sub_drop': {
        const dur = 0.85;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = pad.recipe === 'downsweep' ? 'sawtooth' : 'sine';
        osc.frequency.setValueAtTime(pad.recipe === 'downsweep' ? 920 : 120, now);
        osc.frequency.exponentialRampToValueAtTime(28, now + dur);
        g.gain.setValueAtTime(0.72, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + dur);
        osc.connect(g).connect(master);
        osc.start(now);
        osc.stop(now + dur);
        break;
      }
      case 'lazer': {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(2200, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.28);
        g.gain.setValueAtTime(0.55, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
        osc.connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.32);
        break;
      }
      case 'siren': {
        const osc = ctx.createOscillator();
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(680, now);
        lfo.frequency.setValueAtTime(5.5, now);
        lfoGain.gain.setValueAtTime(220, now);
        lfo.connect(lfoGain).connect(osc.frequency);
        g.gain.setValueAtTime(0.5, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
        osc.connect(g).connect(master);
        osc.start(now);
        lfo.start(now);
        osc.stop(now + 0.74);
        lfo.stop(now + 0.74);
        break;
      }
      case 'kick_808': {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(145, now);
        osc.frequency.exponentialRampToValueAtTime(42, now + 0.08);
        osc.frequency.exponentialRampToValueAtTime(34, now + 0.42);
        g.gain.setValueAtTime(0.95, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
        osc.connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.48);
        break;
      }
      case 'clap':
      case 'hat_open':
      case 'snare_roll': {
        const hits = pad.recipe === 'snare_roll' ? [0, 0.075, 0.15, 0.225] : [0, 0.012, 0.025];
        hits.forEach((offset) => {
          if (!this.noiseBuffer) return;
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const flt = ctx.createBiquadFilter();
          flt.type = pad.recipe === 'hat_open' ? 'highpass' : 'bandpass';
          flt.frequency.setValueAtTime(pad.recipe === 'hat_open' ? 6800 : 1450, now + offset);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.58, now + offset);
          g.gain.exponentialRampToValueAtTime(0.001, now + offset + (pad.recipe === 'hat_open' ? 0.22 : 0.11));
          src.connect(flt).connect(g).connect(master);
          src.start(now + offset);
          src.stop(now + offset + 0.24);
        });
        break;
      }
      case 'chord_stab': {
        [261.63, 311.13, 392.0, 466.16].forEach((f) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f, now);
          const flt = ctx.createBiquadFilter();
          flt.type = 'lowpass';
          flt.frequency.setValueAtTime(2400, now);
          flt.frequency.exponentialRampToValueAtTime(420, now + 0.28);
          g.gain.setValueAtTime(0.24, now);
          g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
          osc.connect(flt).connect(g).connect(master);
          osc.start(now);
          osc.stop(now + 0.34);
        });
        break;
      }
      case 'acid_303':
      case 'wobble': {
        const osc = ctx.createOscillator();
        const flt = ctx.createBiquadFilter();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(pad.recipe === 'wobble' ? 65 : 110, now);
        flt.type = 'lowpass';
        flt.Q.setValueAtTime(11, now);
        flt.frequency.setValueAtTime(1800, now);
        flt.frequency.exponentialRampToValueAtTime(220, now + 0.36);
        g.gain.setValueAtTime(0.55, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.40);
        osc.connect(flt).connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.42);
        break;
      }
      default: {
        // Vocal formant / scratch / rewind procedural synth hit
        const osc = ctx.createOscillator();
        const flt = ctx.createBiquadFilter();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        const fStart = pad.recipe === 'rewind' ? 880 : pad.recipe === 'vocal_what' ? 240 : 310;
        const fEnd = pad.recipe === 'rewind' ? 180 : pad.recipe === 'vocal_ready' ? 480 : 195;
        osc.frequency.setValueAtTime(fStart, now);
        osc.frequency.exponentialRampToValueAtTime(fEnd, now + 0.28);
        flt.type = 'bandpass';
        flt.Q.setValueAtTime(4.2, now);
        flt.frequency.setValueAtTime(920, now);
        flt.frequency.linearRampToValueAtTime(1650, now + 0.22);
        g.gain.setValueAtTime(0.55, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
        osc.connect(flt).connect(g).connect(master);
        osc.start(now);
        osc.stop(now + 0.36);
        break;
      }
    }
  }
}

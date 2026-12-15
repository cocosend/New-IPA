import {
  ActiveFxName,
  DeckId,
  DeckRuntimeState,
  DjEngineState,
  MixAutoStyle,
  SetTrackItem,
} from '../types';
import { AUDIO_HEADROOM, crossfaderGains } from './audioQualityDsp';
import {
  analyzeBuffer as analyzeAutoMixBuffer,
  normalizeGain as normalizeAutoMixGain,
} from './automixDsp';
import {
  analyzeAudioBufferBpm,
  calculateDJFilterState,
  calculateDelaySeconds,
  createSyntheticReverbImpulse,
  synthesizeNightCircuit,
  synthesizeRetroCoast,
  synthesizeSetTrackBuffer,
} from './beatwaveSynth';
import {
  MasterWorkletHandle,
  createMasterWorkletDsp,
  encodeStereoPcmToWav,
} from './masterWorkletDsp';

type StateListener = (state: DjEngineState) => void;

interface DeckAudioGraph {
  input: GainNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  djFilter: BiquadFilterNode;
  trimGain: GainNode;
  channelFader: GainNode;
  crossfadeGain: GainNode;
  analyser: AnalyserNode;
  freqData: Uint8Array<ArrayBuffer>;
}

const CURATED_CLUB_TRACKS: SetTrackItem[] = [
  { id: 't1', slotIndex: 0, title: 'Night Circuit', artist: 'ARTSS Club', bpm: 124, key: 'Am', camelotKey: '8A', energy: 6, transitionStyle: 'BASS_SWAP', transitionBars: 8, synthSeed: 11 },
  { id: 't2', slotIndex: 1, title: 'Retro Coast', artist: 'ARTSS Club', bpm: 125, key: 'Em', camelotKey: '9A', energy: 7, transitionStyle: 'SMOOTH', transitionBars: 8, synthSeed: 23 },
  { id: 't3', slotIndex: 2, title: 'Velvet Pulse', artist: 'Deep Horizon', bpm: 126, key: 'Bm', camelotKey: '10A', energy: 7, transitionStyle: 'BASS_SWAP', transitionBars: 8, synthSeed: 37 },
  { id: 't4', slotIndex: 3, title: 'Chrome Skyline', artist: 'Neon Transit', bpm: 127, key: 'F#m', camelotKey: '11A', energy: 8, transitionStyle: 'FILTER_SWEEP', transitionBars: 8, synthSeed: 53 },
  { id: 't5', slotIndex: 4, title: 'Subzero Groove', artist: 'Warehouse 09', bpm: 128, key: 'C#m', camelotKey: '12A', energy: 9, transitionStyle: 'ENERGY', transitionBars: 8, synthSeed: 67 },
  { id: 't6', slotIndex: 5, title: 'Midnight Turbine', artist: 'Berlin Axis', bpm: 129, key: 'Abm', camelotKey: '1A', energy: 9, transitionStyle: 'BASS_SWAP', transitionBars: 8, synthSeed: 83 },
  { id: 't7', slotIndex: 6, title: 'Solaris Lift', artist: 'Mirage Unit', bpm: 128, key: 'Ebm', camelotKey: '2A', energy: 8, transitionStyle: 'ECHO_OUT', transitionBars: 8, synthSeed: 97 },
  { id: 't8', slotIndex: 7, title: 'Glass Mirage', artist: 'Aura Shift', bpm: 126, key: 'Bbm', camelotKey: '3A', energy: 7, transitionStyle: 'FILTER_SWEEP', transitionBars: 8, synthSeed: 113 },
  { id: 't9', slotIndex: 8, title: 'Pacific Afterglow', artist: 'Coastline', bpm: 125, key: 'Dm', camelotKey: '7A', energy: 6, transitionStyle: 'SMOOTH', transitionBars: 8, synthSeed: 131 },
  { id: 't10', slotIndex: 9, title: 'Dawn Resonance', artist: 'ARTSS Club', bpm: 124, key: 'Am', camelotKey: '8A', energy: 7, transitionStyle: 'BASS_SWAP', transitionBars: 8, synthSeed: 149 },
];

function createInitialDeck(
  id: DeckId,
  title: string,
  artist: string,
  bpm: number,
  key: string,
  camelotKey: string
): DeckRuntimeState {
  return {
    id,
    title,
    artist,
    fileFormat: 'SYNTH',
    isLoading: false,
    bpm,
    originalBpm: bpm,
    key,
    camelotKey,
    duration: 32,
    currentTime: 0,
    isPlaying: false,
    rate: 1,
    pitchOffsetPercent: 0,
    isSync: false,
    cueTime: 0,
    hotCues: [0, 8, 16, 24],
    volume: 1.0,
    gainDb: 0,
    eqLow: 0,
    eqMid: 0,
    eqHigh: 0,
    killLow: false,
    killMid: false,
    killHigh: false,
    filter: 0.5,
    jogAngle: 0,
    jogVelocityDegSec: 0,
    jogSlipFriction: 0,
    vuLevel: 0,
    loopBeats: 0,
    slipMode: false,
    slipAnchorTime: 0,
    beatPhase: 0,
    motorSpeed: 0,
    isBraking: false,
  };
}

function parseCamelotCode(code: string): { num: number; letter: 'A' | 'B' } {
  const m = /^(\d{1,2})([AB])$/i.exec(code.trim());
  if (!m) return { num: 8, letter: 'A' };
  return {
    num: Math.max(1, Math.min(12, parseInt(m[1], 10))),
    letter: m[2].toUpperCase() === 'B' ? 'B' : 'A',
  };
}

function computeHarmonicMatch(keyA: string, keyB: string): { score: number; tag: string } {
  const c1 = parseCamelotCode(keyA);
  const c2 = parseCamelotCode(keyB);
  const diff = (c2.num - c1.num + 12) % 12;
  const dist = Math.min(diff, 12 - diff);
  if (dist === 0 && c1.letter === c2.letter) return { score: 99, tag: 'LOCK' };
  if (dist === 0) return { score: 96, tag: 'MOOD' };
  if (dist === 1 && c1.letter === c2.letter) return { score: 97, tag: 'LIFT' };
  if (dist === 2 && c1.letter === c2.letter) return { score: 89, tag: 'BOOST' };
  return { score: Math.max(70, 86 - dist * 3), tag: 'BRIDGE' };
}

function createBitcrusherCurve(bits = 4): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const steps = Math.pow(2, bits);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

/**
 * ARTSS DJ CREATOR — Lean Production Release Audio Engine
 * Zero dead sampler/synth/sequencer overhead. Pure realtime-safe dual-deck DJ DSP,
 * direct-drive jog wheel physics, harmonic AutoMix, resilient WAV/MP3 decoding,
 * and lock-free AudioWorklet master bus limiting & WAV recording.
 */
export class DjReleaseEngine {
  private ctx: AudioContext | null = null;
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<StateListener>();

  private graphs: Record<DeckId, DeckAudioGraph | null> = { A: null, B: null };
  private buffers: Record<DeckId, AudioBuffer | null> = { A: null, B: null };
  private sources: Record<DeckId, AudioBufferSourceNode | null> = { A: null, B: null };
  private sourceGains: Record<DeckId, GainNode | null> = { A: null, B: null };
  private setTrackCache = new Map<string, AudioBuffer>();

  // Master & FX nodes
  private masterMixBus: GainNode | null = null;
  private gateGain: GainNode | null = null;
  private echoSend: GainNode | null = null;
  private echoDelay: DelayNode | null = null;
  private echoFeedback: GainNode | null = null;
  private flangerDelay: DelayNode | null = null;
  private flangerWet: GainNode | null = null;
  private phaserFilter: BiquadFilterNode | null = null;
  private phaserWet: GainNode | null = null;
  private crushWet: GainNode | null = null;
  private reverbWet: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterWorklet: MasterWorkletHandle | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private masterTimeL = new Float32Array(new ArrayBuffer(256 * 4));
  private masterTimeR = new Float32Array(new ArrayBuffer(256 * 4));

  // Real-time deck physics & timing state
  private jogTouchActive: Record<DeckId, boolean> = { A: false, B: false };
  private jogAngularVel: Record<DeckId, number> = { A: 0, B: 0 };
  private brakeTimer: Record<DeckId, number> = { A: 0, B: 0 };
  private loopOriginSec: Record<DeckId, number> = { A: 0, B: 0 };
  private deckLoadSeq: Record<DeckId, number> = { A: 0, B: 0 };
  private lastCueGrainMs: Record<DeckId, number> = { A: 0, B: 0 };

  // AutoMix & FX timing state
  private lastTickMs = 0;
  private gatePhase = 0;
  private mixStartBpm = 124;
  private mixTargetBpm = 124;
  private autoPilotPhraseWaitSec = 0;
  private tenTrackPreloading = false;
  private activeBassDeck: DeckId = 'A';

  public state: DjEngineState = {
    audioReady: false,
    crossfader: 0.5,
    activeFx: null,
    vuMasterLeft: 0,
    vuMasterRight: 0,
    decks: {
      A: createInitialDeck('A', 'Night Circuit', 'ARTSS Club', 124, 'Am', '8A'),
      B: createInitialDeck('B', 'Retro Coast', 'ARTSS Club', 125, 'Em', '9A'),
    },
    mixAuto: {
      active: false,
      style: 'BASS_SWAP',
      transitionBars: 8,
      continuousMode: false,
      nextPhraseCountdownBars: 0,
      barsRemaining: 8,
      progress: 0,
      sourceDeck: 'A',
      targetDeck: 'B',
      keyMatchLabel: '8A → 9A',
      energyLabel: '97% LIFT',
      statusText: 'Готов к идеальному сведению',
    },
    tenTrackSet: {
      tracks: CURATED_CLUB_TRACKS.map((t) => ({ ...t })),
      activeIndex: 0,
      nextIndex: 1,
      isRunning: false,
      autoHoldBars: 8,
    },
    recorder: {
      isRecording: false,
      durationSec: 0,
    },
  };

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  private refreshHarmonicLabels(): void {
    const kA = this.state.decks.A.camelotKey || '8A';
    const kB = this.state.decks.B.camelotKey || '9A';
    const match = computeHarmonicMatch(kA, kB);
    this.state.mixAuto.keyMatchLabel = `${kA} → ${kB}`;
    this.state.mixAuto.energyLabel = `${match.score}% ${match.tag}`;
  }

  public async initAudio(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }
      return;
    }
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = (async () => {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.ctx = ctx;

      await this.buildAudioGraph(ctx);

      const [bufA, bufB] = await Promise.all([
        synthesizeNightCircuit(),
        synthesizeRetroCoast(),
      ]);
      this.buffers.A = bufA;
      this.buffers.B = bufB;
      this.state.decks.A.duration = bufA.duration;
      this.state.decks.B.duration = bufB.duration;
      this.state.decks.A.hotCues = [
        0,
        Number((bufA.duration * 0.25).toFixed(2)),
        Number((bufA.duration * 0.5).toFixed(2)),
        Number((bufA.duration * 0.75).toFixed(2)),
      ];
      this.state.decks.B.hotCues = [
        0,
        Number((bufB.duration * 0.25).toFixed(2)),
        Number((bufB.duration * 0.5).toFixed(2)),
        Number((bufB.duration * 0.75).toFixed(2)),
      ];
      this.state.audioReady = true;
      this.refreshHarmonicLabels();

      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      this.notify();
    })();

    await this.initPromise;
  }

  private async buildAudioGraph(ctx: AudioContext): Promise<void> {
    const masterMixBus = ctx.createGain();
    masterMixBus.gain.value = AUDIO_HEADROOM.masterGain;
    this.masterMixBus = masterMixBus;

    const gateGain = ctx.createGain();
    gateGain.gain.value = 1.0;
    this.gateGain = gateGain;
    masterMixBus.connect(gateGain);

    // Master Limiter + Realtime-Safe AudioWorklet Bus
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.2;
    limiter.knee.value = 5;
    limiter.ratio.value = 14;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.085;
    this.masterLimiter = limiter;

    gateGain.connect(limiter);

    // Tempo-Synced Dub Echo Send
    const echoSend = ctx.createGain();
    echoSend.gain.value = 0;
    const echoDelay = ctx.createDelay(2.0);
    echoDelay.delayTime.value = calculateDelaySeconds(124, '1/4');
    const echoFeedback = ctx.createGain();
    echoFeedback.gain.value = 0.42;
    const echoTone = ctx.createBiquadFilter();
    echoTone.type = 'bandpass';
    echoTone.frequency.value = 1400;
    echoTone.Q.value = 0.7;
    gateGain.connect(echoSend);
    echoSend.connect(echoDelay);
    echoDelay.connect(echoTone);
    echoTone.connect(echoFeedback);
    echoFeedback.connect(echoDelay);
    echoTone.connect(limiter);
    this.echoSend = echoSend;
    this.echoDelay = echoDelay;
    this.echoFeedback = echoFeedback;

    // Flanger Send
    const flangerDelay = ctx.createDelay(0.05);
    flangerDelay.delayTime.value = 0.004;
    const flangerLfo = ctx.createOscillator();
    flangerLfo.frequency.value = 0.45;
    const flangerDepth = ctx.createGain();
    flangerDepth.gain.value = 0.0028;
    flangerLfo.connect(flangerDepth).connect(flangerDelay.delayTime);
    flangerLfo.start();
    const flangerWet = ctx.createGain();
    flangerWet.gain.value = 0;
    gateGain.connect(flangerDelay).connect(flangerWet).connect(limiter);
    this.flangerDelay = flangerDelay;
    this.flangerWet = flangerWet;

    // Phaser Send
    const phaserFilter = ctx.createBiquadFilter();
    phaserFilter.type = 'allpass';
    phaserFilter.frequency.value = 900;
    phaserFilter.Q.value = 4.5;
    const phaserLfo = ctx.createOscillator();
    phaserLfo.frequency.value = 0.65;
    const phaserDepth = ctx.createGain();
    phaserDepth.gain.value = 650;
    phaserLfo.connect(phaserDepth).connect(phaserFilter.frequency);
    phaserLfo.start();
    const phaserWet = ctx.createGain();
    phaserWet.gain.value = 0;
    gateGain.connect(phaserFilter).connect(phaserWet).connect(limiter);
    this.phaserFilter = phaserFilter;
    this.phaserWet = phaserWet;

    // Bitcrusher Send
    const shaper = ctx.createWaveShaper();
    shaper.curve = createBitcrusherCurve(4);
    const crushWet = ctx.createGain();
    crushWet.gain.value = 0;
    gateGain.connect(shaper).connect(crushWet).connect(limiter);
    this.crushWet = crushWet;

    // Space Reverb Send (used subtly by Riser)
    const convolver = ctx.createConvolver();
    convolver.buffer = createSyntheticReverbImpulse(ctx, 1.8, 2.6);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0;
    gateGain.connect(convolver).connect(reverbWet).connect(limiter);
    this.reverbWet = reverbWet;

    // Attach Realtime-Safe AudioWorklet Master Bus DSP
    this.masterWorklet = await createMasterWorkletDsp(ctx);
    const postStage: AudioNode = this.masterWorklet ? this.masterWorklet.node : limiter;
    if (this.masterWorklet) {
      limiter.connect(this.masterWorklet.node);
    }

    // Stereo Split Analysers for low-CPU accurate L/R VU metering
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = 256;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = 256;
    postStage.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);
    this.masterAnalyserL = analyserL;
    this.masterAnalyserR = analyserR;

    postStage.connect(ctx.destination);

    this.graphs.A = this.createDeckGraph(ctx, 'A');
    this.graphs.B = this.createDeckGraph(ctx, 'B');
    this.applyCrossfaderGains();
  }

  private createDeckGraph(ctx: AudioContext, id: DeckId): DeckAudioGraph {
    const deck = this.state.decks[id];
    const input = ctx.createGain();
    input.gain.value = 1;

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 250;
    eqLow.gain.value = deck.eqLow;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 1000;
    eqMid.Q.value = 0.85;
    eqMid.gain.value = deck.eqMid;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 3600;
    eqHigh.gain.value = deck.eqHigh;

    const djFilter = ctx.createBiquadFilter();
    djFilter.type = 'lowpass';
    djFilter.frequency.value = 20000;
    djFilter.Q.value = 0.8;

    const trimGain = ctx.createGain();
    trimGain.gain.value = Math.pow(10, deck.gainDb / 20);

    const channelFader = ctx.createGain();
    channelFader.gain.value = deck.volume;

    const crossfadeGain = ctx.createGain();
    crossfadeGain.gain.value = AUDIO_HEADROOM.crossfaderHeadroom;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.72;
    const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    input
      .connect(eqLow)
      .connect(eqMid)
      .connect(eqHigh)
      .connect(djFilter)
      .connect(trimGain)
      .connect(channelFader)
      .connect(crossfadeGain)
      .connect(analyser)
      .connect(this.masterMixBus!);

    return {
      input,
      eqLow,
      eqMid,
      eqHigh,
      djFilter,
      trimGain,
      channelFader,
      crossfadeGain,
      analyser,
      freqData,
    };
  }

  private stopActiveSourceWithDeclick(deckId: DeckId): void {
    const src = this.sources[deckId];
    const g = this.sourceGains[deckId];
    this.sources[deckId] = null;
    this.sourceGains[deckId] = null;
    if (!src) return;

    if (this.ctx && g) {
      const t = this.ctx.currentTime;
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0.0001, t + 0.009);
        src.stop(t + 0.012);
      } catch {
        try {
          src.stop();
        } catch {
          // ignore
        }
      }
      window.setTimeout(() => {
        try {
          src.disconnect();
          g.disconnect();
        } catch {
          // ignore
        }
      }, 30);
    } else {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
  }

  private respawnDeckSource(deckId: DeckId): void {
    const ctx = this.ctx;
    const buf = this.buffers[deckId];
    const graph = this.graphs[deckId];
    const deck = this.state.decks[deckId];
    if (!ctx || !buf || !graph) return;

    this.stopActiveSourceWithDeclick(deckId);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = Math.max(0.25, Math.min(2.2, deck.rate));

    const env = ctx.createGain();
    const now = ctx.currentTime;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(1.0, now + 0.007);

    src.connect(env).connect(graph.input);
    const safeDur = Math.max(0.01, buf.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    src.start(now, offset);

    this.sources[deckId] = src;
    this.sourceGains[deckId] = env;
  }

  // MARK: - Transport, Cues, Loops, Pitch & Sync
  public async playDeck(deckId: DeckId): Promise<void> {
    await this.initAudio();
    const deck = this.state.decks[deckId];
    deck.isBraking = false;
    deck.isPlaying = true;
    deck.motorSpeed = Math.max(deck.motorSpeed, 0.35);
    this.respawnDeckSource(deckId);
    this.notify();
  }

  public pauseDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.isPlaying = false;
    deck.isBraking = false;
    this.stopActiveSourceWithDeclick(deckId);
    this.notify();
  }

  public togglePlay(deckId: DeckId): void {
    if (this.state.decks[deckId].isPlaying) {
      this.pauseDeck(deckId);
    } else {
      void this.playDeck(deckId);
    }
  }

  public triggerVinylBrake(deckId: DeckId, durationSec = 0.72): void {
    const deck = this.state.decks[deckId];
    if (!deck.isPlaying) return;
    deck.isBraking = true;
    this.brakeTimer[deckId] = Math.max(0.2, durationSec);
    const src = this.sources[deckId];
    if (src && this.ctx) {
      const t = this.ctx.currentTime;
      src.playbackRate.cancelScheduledValues(t);
      src.playbackRate.setValueAtTime(src.playbackRate.value, t);
      src.playbackRate.exponentialRampToValueAtTime(0.04, t + durationSec);
    }
    this.notify();
  }

  public cueDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.isPlaying) {
      this.pauseDeck(deckId);
      deck.currentTime = deck.cueTime;
    } else {
      deck.cueTime = deck.currentTime;
    }
    this.notify();
  }

  public jumpHotCue(deckId: DeckId, slot: number): void {
    const deck = this.state.decks[deckId];
    if (slot < 0 || slot > 3) return;
    const saved = deck.hotCues[slot];
    if (saved === null || saved === undefined) {
      deck.hotCues[slot] = Number(deck.currentTime.toFixed(2));
    } else {
      deck.currentTime = Math.max(0, Math.min(deck.duration, saved));
      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      } else {
        void this.playDeck(deckId);
        return;
      }
    }
    this.notify();
  }

  public clearHotCue(deckId: DeckId, slot: number): void {
    const deck = this.state.decks[deckId];
    if (slot < 0 || slot > 3) return;
    deck.hotCues[slot] = null;
    this.notify();
  }

  public toggleLoop(deckId: DeckId, beats = 4): void {
    const deck = this.state.decks[deckId];
    if (deck.loopBeats === beats) {
      deck.loopBeats = 0;
    } else {
      deck.loopBeats = beats;
      this.loopOriginSec[deckId] = deck.currentTime;
    }
    this.notify();
  }

  public halveLoop(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.loopBeats = deck.loopBeats <= 0 ? 2 : Math.max(0.25, deck.loopBeats / 2);
    this.loopOriginSec[deckId] = deck.currentTime;
    this.notify();
  }

  public doubleLoop(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.loopBeats = deck.loopBeats <= 0 ? 4 : Math.min(8, deck.loopBeats * 2);
    this.loopOriginSec[deckId] = deck.currentTime;
    this.notify();
  }

  public toggleSlipMode(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    deck.slipMode = !deck.slipMode;
    deck.slipAnchorTime = deck.currentTime;
    this.notify();
  }

  public needleDrop(deckId: DeckId, progress01: number): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(0, Math.min(0.995, progress01));
    deck.currentTime = clamped * Math.max(1, deck.duration);
    deck.slipAnchorTime = deck.currentTime;
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public setPitch(deckId: DeckId, offsetPercent: number): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-16, Math.min(16, Number(offsetPercent.toFixed(1))));
    deck.pitchOffsetPercent = clamped;
    deck.rate = 1 + clamped / 100;
    deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(2));
    deck.isSync = false;
    const src = this.sources[deckId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.02);
    }
    this.notify();
  }

  public nudgePitch(deckId: DeckId, deltaPct: number): void {
    this.setPitch(deckId, this.state.decks[deckId].pitchOffsetPercent + deltaPct);
  }

  public syncDeck(targetId: DeckId): void {
    const masterId: DeckId = targetId === 'A' ? 'B' : 'A';
    const master = this.state.decks[masterId];
    const target = this.state.decks[targetId];
    const ratio = Math.max(0.78, Math.min(1.24, master.bpm / Math.max(60, target.originalBpm)));
    target.rate = ratio;
    target.bpm = Number((target.originalBpm * ratio).toFixed(2));
    target.pitchOffsetPercent = Number(((ratio - 1) * 100).toFixed(1));
    target.isSync = true;

    if (master.isPlaying && target.duration > 0) {
      const beatSec = 60 / Math.max(60, master.bpm);
      const diff = master.beatPhase - target.beatPhase;
      if (Math.abs(diff) > 0.025) {
        target.currentTime =
          (((target.currentTime + diff * beatSec) % target.duration) + target.duration) %
          target.duration;
        if (target.isPlaying) {
          this.respawnDeckSource(targetId);
        }
      }
    }

    const src = this.sources[targetId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(target.rate, this.ctx.currentTime, 0.02);
    }
    this.notify();
  }

  // MARK: - Pioneer CDJ Dual-Zone Direct-Drive Jog Physics
  private triggerCueGrain(deckId: DeckId): void {
    const nowMs = performance.now();
    if (nowMs - this.lastCueGrainMs[deckId] < 38) return;
    this.lastCueGrainMs[deckId] = nowMs;

    const ctx = this.ctx;
    const buf = this.buffers[deckId];
    const graph = this.graphs[deckId];
    const deck = this.state.decks[deckId];
    if (!ctx || !buf || !graph || ctx.state !== 'running') return;

    const grain = ctx.createBufferSource();
    grain.buffer = buf;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.4, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
    grain.connect(g).connect(graph.input);
    const safeDur = Math.max(0.01, buf.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    grain.start(t, offset, 0.038);
  }

  public beginJogTouch(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    this.jogAngularVel[deckId] *= 0.22;
    deck.jogSlipFriction = 1.0;
    const src = this.sources[deckId];
    if (this.ctx && src && deck.isPlaying) {
      src.playbackRate.setTargetAtTime(0.08, this.ctx.currentTime, 0.024);
    }
  }

  public rotateJog(deckId: DeckId, deltaAngleDeg: number, dtSec = 0.016): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const instVel = Math.max(-1650, Math.min(1650, deltaAngleDeg / safeDt));
    const alpha = 1 - Math.exp(-safeDt * 30);
    this.jogAngularVel[deckId] += (instVel - this.jogAngularVel[deckId]) * alpha;
    const smoothDelta = deltaAngleDeg * 0.85 + this.jogAngularVel[deckId] * safeDt * 0.15;

    deck.jogAngle = (deck.jogAngle + smoothDelta + 36000) % 360;
    deck.jogVelocityDegSec = this.jogAngularVel[deckId];
    deck.jogSlipFriction = Math.min(1, 0.45 + Math.abs(this.jogAngularVel[deckId]) / 900);

    if (this.ctx && deck.isPlaying) {
      const src = this.sources[deckId];
      if (src) {
        const nominal = Math.max(120, (deck.bpm / 60) * 360 * 0.55);
        const ratio = this.jogAngularVel[deckId] / nominal;
        const targetRate = Math.max(0.06, Math.min(2.6, deck.rate * Math.abs(ratio) + 0.04));
        src.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.012);
      }
    } else {
      const scrubSec = (smoothDelta / 360) * 0.46;
      const safeDur = Math.max(0.01, deck.duration);
      deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
      this.triggerCueGrain(deckId);
    }
  }

  public releaseJog(deckId: DeckId): void {
    this.jogTouchActive[deckId] = false;
    const deck = this.state.decks[deckId];
    const src = this.sources[deckId];
    if (deck.slipMode && deck.isPlaying) {
      const safeDur = Math.max(1, deck.duration);
      deck.currentTime = ((deck.slipAnchorTime % safeDur) + safeDur) % safeDur;
      this.respawnDeckSource(deckId);
      this.notify();
      return;
    }
    if (this.ctx && src && deck.isPlaying) {
      const recoveryTau = Math.abs(this.jogAngularVel[deckId]) > 420 ? 0.14 : 0.065;
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, recoveryTau);
    }
  }

  public nudgeJogRim(deckId: DeckId, deltaAngleDeg: number, dtSec = 0.016): void {
    const deck = this.state.decks[deckId];
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const angularVel = Math.max(-720, Math.min(720, deltaAngleDeg / safeDt));
    const bendRatio = Math.max(-0.085, Math.min(0.085, angularVel / 3400));

    deck.jogAngle = (deck.jogAngle + deltaAngleDeg * 0.45 + 36000) % 360;
    deck.jogVelocityDegSec = angularVel;

    if (this.ctx && deck.isPlaying) {
      const src = this.sources[deckId];
      if (src) {
        const targetRate = Math.max(0.5, Math.min(1.5, deck.rate * (1 + bendRatio)));
        src.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.018);
      }
    } else {
      const scrubSec = (deltaAngleDeg / 360) * 0.28;
      const safeDur = Math.max(0.01, deck.duration);
      deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
    }
  }

  public endJogRimNudge(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    const src = this.sources[deckId];
    if (this.ctx && src && deck.isPlaying) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.055);
    }
  }

  // MARK: - Mixer, 3-Band Isolator EQ, Color Filter & Club FX
  public setCrossfader(value01: number, isUserManual = true): void {
    if (isUserManual && this.state.mixAuto.active) {
      this.manualTakeover();
    }
    this.state.crossfader = Math.max(0, Math.min(1, value01));
    this.applyCrossfaderGains();
    this.notify();
  }

  private applyCrossfaderGains(): void {
    if (!this.ctx || !this.graphs.A || !this.graphs.B) return;
    const t = this.ctx.currentTime;
    const { deckAGain, deckBGain } = crossfaderGains(this.state.crossfader);
    this.graphs.A.crossfadeGain.gain.setTargetAtTime(deckAGain, t, 0.014);
    this.graphs.B.crossfadeGain.gain.setTargetAtTime(deckBGain, t, 0.014);
  }

  public setDeckVolume(deckId: DeckId, vol: number): void {
    const clamped = Math.max(0, Math.min(1.15, vol));
    this.state.decks[deckId].volume = clamped;
    const graph = this.graphs[deckId];
    if (graph && this.ctx) {
      graph.channelFader.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.014);
    }
    this.notify();
  }

  public setDeckGainDb(deckId: DeckId, db: number): void {
    const clamped = Math.max(-12, Math.min(12, db));
    this.state.decks[deckId].gainDb = clamped;
    const graph = this.graphs[deckId];
    if (graph && this.ctx) {
      graph.trimGain.gain.setTargetAtTime(
        Math.pow(10, clamped / 20),
        this.ctx.currentTime,
        0.015
      );
    }
  }

  public setDeckEQ(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    gainDb: number,
    silent = false
  ): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-12, Math.min(12, gainDb));
    if (band === 'low') deck.eqLow = clamped;
    else if (band === 'mid') deck.eqMid = clamped;
    else deck.eqHigh = clamped;
    this.applyDeckEQNode(deckId, band);
    if (!silent) this.notify();
  }

  public toggleDeckEQKill(deckId: DeckId, band: 'low' | 'mid' | 'high'): void {
    const deck = this.state.decks[deckId];
    if (band === 'low') deck.killLow = !deck.killLow;
    else if (band === 'mid') deck.killMid = !deck.killMid;
    else deck.killHigh = !deck.killHigh;
    this.applyDeckEQNode(deckId, band);
    this.notify();
  }

  private applyDeckEQNode(deckId: DeckId, band: 'low' | 'mid' | 'high'): void {
    const graph = this.graphs[deckId];
    if (!graph || !this.ctx) return;
    const deck = this.state.decks[deckId];
    const t = this.ctx.currentTime;
    if (band === 'low') {
      graph.eqLow.gain.setTargetAtTime(deck.killLow ? -40 : deck.eqLow, t, 0.015);
    } else if (band === 'mid') {
      graph.eqMid.gain.setTargetAtTime(deck.killMid ? -40 : deck.eqMid, t, 0.015);
    } else {
      graph.eqHigh.gain.setTargetAtTime(deck.killHigh ? -40 : deck.eqHigh, t, 0.015);
    }
  }

  public setDeckFilter(deckId: DeckId, pos01: number, silent = false): void {
    const clamped = Math.max(0, Math.min(1, pos01));
    this.state.decks[deckId].filter = clamped;
    const graph = this.graphs[deckId];
    if (graph && this.ctx) {
      const fState = calculateDJFilterState(clamped);
      graph.djFilter.type = fState.mode === 'highpass' ? 'highpass' : 'lowpass';
      graph.djFilter.frequency.setTargetAtTime(fState.frequency, this.ctx.currentTime, 0.018);
      graph.djFilter.Q.setTargetAtTime(fState.resonanceQ, this.ctx.currentTime, 0.018);
    }
    if (!silent) this.notify();
  }

  public swapBass(): DeckId {
    const next: DeckId = this.activeBassDeck === 'A' ? 'B' : 'A';
    const prev: DeckId = next === 'A' ? 'B' : 'A';
    this.activeBassDeck = next;
    this.state.decks[next].killLow = false;
    this.state.decks[prev].killLow = true;
    this.applyDeckEQNode(next, 'low');
    this.applyDeckEQNode(prev, 'low');
    this.notify();
    return next;
  }

  public triggerFx(fx: ActiveFxName): void {
    const next: ActiveFxName = this.state.activeFx === fx ? null : fx;
    this.setFxMomentary(next);
  }

  public setFxMomentary(fx: ActiveFxName): void {
    this.state.activeFx = fx;
    if (!this.ctx) {
      this.notify();
      return;
    }
    const t = this.ctx.currentTime;
    const bpm = this.state.decks.A.isPlaying ? this.state.decks.A.bpm : this.state.decks.B.bpm;

    if (this.echoDelay) {
      this.echoDelay.delayTime.setTargetAtTime(calculateDelaySeconds(bpm, '1/4'), t, 0.02);
    }
    this.echoSend?.gain.setTargetAtTime(fx === 'echo' ? 0.56 : 0, t, 0.025);
    this.flangerWet?.gain.setTargetAtTime(fx === 'flanger' ? 0.65 : 0, t, 0.025);
    this.phaserWet?.gain.setTargetAtTime(fx === 'phaser' ? 0.72 : 0, t, 0.025);
    this.crushWet?.gain.setTargetAtTime(fx === 'crush' ? 0.45 : 0, t, 0.025);
    this.reverbWet?.gain.setTargetAtTime(fx === 'riser' ? 0.42 : 0, t, 0.03);
    if (fx !== 'gate' && this.gateGain) {
      this.gateGain.gain.setTargetAtTime(1.0, t, 0.02);
    }
    if (fx === 'riser') {
      this.playRiserSweep();
    }
    this.notify();
  }

  private playRiserSweep(): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterMixBus) return;
    const now = ctx.currentTime;
    const dur = 1.6;
    const bufferSize = Math.floor(ctx.sampleRate * dur);
    const noiseBuf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.4;
    }
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.Q.value = 3.2;
    flt.frequency.setValueAtTime(280, now);
    flt.frequency.exponentialRampToValueAtTime(6400, now + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.28, now + dur * 0.85);
    env.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(flt).connect(env).connect(this.masterMixBus);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  // MARK: - Pro Club Harmonic AutoMix & 10-Track Continuous Set
  public setMixAutoStyle(style: MixAutoStyle): void {
    this.state.mixAuto.style = style;
    this.notify();
  }

  public setMixAutoBars(bars: 4 | 8 | 16): void {
    this.state.mixAuto.transitionBars = bars;
    if (!this.state.mixAuto.active) {
      this.state.mixAuto.barsRemaining = bars;
    }
    this.notify();
  }

  public toggleMixAuto(): void {
    if (this.state.mixAuto.active) {
      this.manualTakeover();
      return;
    }
    void this.startMixAuto();
  }

  public async startMixAuto(): Promise<void> {
    await this.initAudio();
    const ma = this.state.mixAuto;
    ma.sourceDeck = this.state.crossfader <= 0.5 ? 'A' : 'B';
    ma.targetDeck = ma.sourceDeck === 'A' ? 'B' : 'A';
    ma.active = true;
    ma.progress = 0;
    ma.barsRemaining = ma.transitionBars;
    ma.statusText = `Сведение ${ma.sourceDeck} → ${ma.targetDeck}`;

    this.resetDeckTransitionDsp(ma.sourceDeck);
    this.resetDeckTransitionDsp(ma.targetDeck);

    if (!this.state.decks[ma.sourceDeck].isPlaying) {
      await this.playDeck(ma.sourceDeck);
    }

    const srcDeck = this.state.decks[ma.sourceDeck];
    const tgtDeck = this.state.decks[ma.targetDeck];

    this.mixStartBpm = srcDeck.bpm;
    const rawTarget = tgtDeck.originalBpm || tgtDeck.bpm || srcDeck.bpm;
    this.mixTargetBpm = Math.max(
      srcDeck.bpm * 0.86,
      Math.min(srcDeck.bpm * 1.14, rawTarget)
    );

    this.syncDeck(ma.targetDeck);

    if (!tgtDeck.isPlaying) {
      await this.playDeck(ma.targetDeck);
    }
    this.notify();
  }

  public manualTakeover(): void {
    const ma = this.state.mixAuto;
    const wasActive = ma.active || ma.continuousMode;
    ma.active = false;
    ma.continuousMode = false;
    ma.nextPhraseCountdownBars = 0;
    this.state.tenTrackSet.isRunning = false;
    if (wasActive) {
      this.resetDeckTransitionDsp('A');
      this.resetDeckTransitionDsp('B');
      if (this.state.activeFx === 'echo') {
        this.setFxMomentary(null);
      }
    }
    ma.statusText = 'Ручное управление активно';
    this.notify();
  }

  private resetDeckTransitionDsp(deckId: DeckId): void {
    this.state.decks[deckId].killLow = false;
    this.state.decks[deckId].killMid = false;
    this.state.decks[deckId].killHigh = false;
    this.setDeckEQ(deckId, 'low', 0, true);
    this.setDeckEQ(deckId, 'mid', 0, true);
    this.setDeckEQ(deckId, 'high', 0, true);
    this.setDeckFilter(deckId, 0.5, true);
  }

  private async ensureSetTrackBuffer(track: SetTrackItem): Promise<AudioBuffer> {
    const cached = this.setTrackCache.get(track.id);
    if (cached) return cached;
    const { num, letter } = parseCamelotCode(track.camelotKey);
    const minorRoots = [51.91, 38.89, 58.27, 43.65, 65.41, 49.0, 73.42, 55.0, 41.2, 61.74, 46.25, 69.3];
    const majorRoots = [61.74, 46.25, 69.3, 51.91, 38.89, 58.27, 43.65, 65.41, 49.0, 73.42, 55.0, 41.2];
    const isMajor = letter === 'B';
    const rootHz = (isMajor ? majorRoots : minorRoots)[(num - 1) % 12] ?? 55.0;
    const buffer = await synthesizeSetTrackBuffer({
      bpm: track.bpm,
      rootHz,
      isMajor,
      energy: track.energy,
      seed: track.synthSeed,
      bars: 16,
    });
    this.setTrackCache.set(track.id, buffer);
    return buffer;
  }

  public async loadPresetClubTrack(
    deckId: DeckId,
    slotIndex: number,
    autoPlay = false
  ): Promise<void> {
    await this.initAudio();
    const set = this.state.tenTrackSet;
    const safeIdx = Math.max(0, Math.min(set.tracks.length - 1, slotIndex));
    const track = set.tracks[safeIdx];
    if (!track) return;

    const deck = this.state.decks[deckId];
    deck.isLoading = true;
    this.notify();

    try {
      const buffer = await this.ensureSetTrackBuffer(track);
      this.stopActiveSourceWithDeclick(deckId);
      this.buffers[deckId] = buffer;
      deck.title = `${String(safeIdx + 1).padStart(2, '0')} · ${track.title}`;
      deck.artist = track.artist;
      deck.fileFormat = 'CLUB';
      deck.bpm = track.bpm;
      deck.originalBpm = track.bpm;
      deck.rate = 1;
      deck.pitchOffsetPercent = 0;
      deck.key = track.key;
      deck.camelotKey = track.camelotKey;
      deck.duration = buffer.duration;
      deck.currentTime = 0;
      deck.cueTime = 0;
      deck.loopBeats = 0;
      deck.hotCues = [
        0,
        Number((buffer.duration * 0.25).toFixed(2)),
        Number((buffer.duration * 0.5).toFixed(2)),
        Number((buffer.duration * 0.75).toFixed(2)),
      ];
      deck.isPlaying = false;
      deck.isSync = false;
      this.refreshHarmonicLabels();
      if (autoPlay) {
        await this.playDeck(deckId);
      }
    } finally {
      deck.isLoading = false;
      this.notify();
    }
  }

  public async startTenTrackSet(): Promise<void> {
    await this.initAudio();
    const set = this.state.tenTrackSet;
    const ma = this.state.mixAuto;
    ma.active = false;
    ma.progress = 0;
    set.isRunning = true;
    set.activeIndex = Math.max(0, Math.min(set.tracks.length - 1, set.activeIndex));
    set.nextIndex = (set.activeIndex + 1) % set.tracks.length;

    await Promise.all([
      this.loadPresetClubTrack('A', set.activeIndex, false),
      this.loadPresetClubTrack('B', set.nextIndex, false),
    ]);

    this.state.crossfader = 0;
    this.applyCrossfaderGains();
    this.resetDeckTransitionDsp('A');
    this.resetDeckTransitionDsp('B');

    const activeTrack = set.tracks[set.activeIndex];
    ma.sourceDeck = 'A';
    ma.targetDeck = 'B';
    ma.continuousMode = true;
    ma.style = activeTrack.transitionStyle;
    ma.transitionBars = activeTrack.transitionBars;
    ma.barsRemaining = activeTrack.transitionBars;
    this.autoPilotPhraseWaitSec = 0;
    ma.nextPhraseCountdownBars = set.autoHoldBars;
    ma.statusText = `Сет ${set.activeIndex + 1}/10 · ${activeTrack.title}`;

    await this.playDeck('A');
    this.notify();
  }

  public stopTenTrackSet(): void {
    this.state.tenTrackSet.isRunning = false;
    this.pauseDeck('A');
    this.pauseDeck('B');
    this.manualTakeover();
  }

  // MARK: - Resilient Local Audio File Loader (WAV 8/16/24/32-bit, MP3, FLAC, M4A, OGG, AAC)
  public async loadCustomTrack(deckId: DeckId, file: File): Promise<boolean> {
    const seq = ++this.deckLoadSeq[deckId];
    const deck = this.state.decks[deckId];
    deck.isLoading = true;
    this.notify();

    try {
      await this.initAudio();
      if (!this.ctx || this.deckLoadSeq[deckId] !== seq) return false;

      const arr = await file.arrayBuffer();
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const decoded = await this.decodeAudioResilient(this.ctx, arr, deckId);
      if (this.deckLoadSeq[deckId] !== seq) return false;

      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      if (this.deckLoadSeq[deckId] !== seq) return false;

      const analysis = analyzeAudioBufferBpm(decoded);
      const autoMixAnalysis = analyzeAutoMixBuffer(decoded);
      const normLinear = normalizeAutoMixGain(autoMixAnalysis, -17);
      const autoTrimDb = Math.max(-6, Math.min(6, Number((20 * Math.log10(normLinear)).toFixed(1))));
      const resolvedBpm = analysis.bpm || autoMixAnalysis.bpm || 124;
      const firstDownbeat = Number((autoMixAnalysis.firstBeat || 0).toFixed(2));
      const ext = file.name.split('.').pop()?.toUpperCase() || 'AUDIO';

      this.buffers[deckId] = decoded;
      deck.title = file.name.replace(/\.[^/.]+$/, '');
      deck.artist = 'Локальный трек';
      deck.fileFormat = ext;
      deck.originalBpm = resolvedBpm;
      deck.bpm = resolvedBpm;
      deck.rate = 1;
      deck.pitchOffsetPercent = 0;
      deck.isSync = false;
      deck.gainDb = autoTrimDb;
      deck.duration = decoded.duration;
      deck.currentTime = firstDownbeat;
      deck.cueTime = firstDownbeat;
      deck.loopBeats = 0;
      deck.hotCues = [
        firstDownbeat,
        Number((decoded.duration * 0.25).toFixed(2)),
        Number((decoded.duration * 0.5).toFixed(2)),
        Number((decoded.duration * 0.75).toFixed(2)),
      ];
      this.setDeckGainDb(deckId, autoTrimDb);
      this.refreshHarmonicLabels();

      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      }
      return true;
    } catch {
      return false;
    } finally {
      if (this.deckLoadSeq[deckId] === seq) {
        deck.isLoading = false;
        this.notify();
      }
    }
  }

  private async decodeAudioResilient(
    ctx: AudioContext,
    arr: ArrayBuffer,
    deckId: DeckId
  ): Promise<AudioBuffer> {
    if (!arr || arr.byteLength < 16) {
      return deckId === 'A' ? synthesizeNightCircuit() : synthesizeRetroCoast();
    }

    const wavDirect = this.tryParseRiffWav(ctx, arr);
    if (wavDirect) return wavDirect;

    const tryNative = (buf: ArrayBuffer): Promise<AudioBuffer> =>
      new Promise((resolve, reject) => {
        try {
          const p = ctx.decodeAudioData(
            buf.slice(0),
            (decoded) => resolve(decoded),
            (err) => reject(err ?? new Error('decodeAudioData failed'))
          );
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (err) {
          reject(err);
        }
      });

    try {
      return await tryNative(arr);
    } catch {
      // Fall through to ID3v2 frame sync strip
    }

    const stripped = this.stripId3Header(arr);
    if (stripped && stripped.byteLength > 64) {
      return await tryNative(stripped);
    }

    throw new Error('Unsupported audio format');
  }

  private tryParseRiffWav(ctx: AudioContext, arr: ArrayBuffer): AudioBuffer | null {
    try {
      if (arr.byteLength < 44) return null;
      const view = new DataView(arr);
      if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
        return null;
      }

      let audioFormat = 1;
      let numChannels = 2;
      let sampleRate = ctx.sampleRate;
      let bitsPerSample = 16;
      let dataOffset = -1;
      let dataLength = 0;

      let offset = 12;
      while (offset + 8 <= arr.byteLength) {
        const chunkId = view.getUint32(offset, false);
        const chunkSize = view.getUint32(offset + 4, true);
        if (chunkId === 0x666d7420) {
          audioFormat = view.getUint16(offset + 8, true);
          numChannels = Math.max(1, Math.min(2, view.getUint16(offset + 10, true)));
          sampleRate = Math.max(8000, Math.min(192000, view.getUint32(offset + 12, true)));
          bitsPerSample = view.getUint16(offset + 22, true);
          if (audioFormat === 0xfffe && chunkSize >= 40 && offset + 32 <= arr.byteLength) {
            audioFormat = view.getUint16(offset + 32, true);
          }
        } else if (chunkId === 0x64617461) {
          dataOffset = offset + 8;
          dataLength = Math.min(chunkSize, arr.byteLength - dataOffset);
          break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
      }

      if (dataOffset < 0 || dataLength <= 0 || (audioFormat !== 1 && audioFormat !== 3)) {
        return null;
      }

      const bytesPerSample = Math.max(1, bitsPerSample >> 3);
      const frameCount = Math.floor(dataLength / (bytesPerSample * numChannels));
      if (frameCount <= 0) return null;

      const audioBuf = ctx.createBuffer(numChannels, frameCount, sampleRate);
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = numChannels > 1 ? audioBuf.getChannelData(1) : ch0;

      let ptr = dataOffset;
      for (let i = 0; i < frameCount; i++) {
        for (let c = 0; c < numChannels; c++) {
          let sample = 0;
          if (audioFormat === 3 && bitsPerSample === 32) {
            sample = view.getFloat32(ptr, true);
          } else if (bitsPerSample === 16) {
            sample = view.getInt16(ptr, true) / 32768;
          } else if (bitsPerSample === 24) {
            const val = view.getUint8(ptr) | (view.getUint8(ptr + 1) << 8) | (view.getUint8(ptr + 2) << 16);
            sample = (val & 0x800000 ? val | ~0xffffff : val) / 8388608;
          } else if (bitsPerSample === 8) {
            sample = (view.getUint8(ptr) - 128) / 128;
          } else if (bitsPerSample === 32) {
            sample = view.getInt32(ptr, true) / 2147483648;
          }
          ptr += bytesPerSample;
          if (c === 0) ch0[i] = sample;
          else ch1[i] = sample;
        }
      }
      return audioBuf;
    } catch {
      return null;
    }
  }

  private stripId3Header(arr: ArrayBuffer): ArrayBuffer | null {
    const bytes = new Uint8Array(arr);
    if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      const id3Size =
        ((bytes[6] & 0x7f) << 21) |
        ((bytes[7] & 0x7f) << 14) |
        ((bytes[8] & 0x7f) << 7) |
        (bytes[9] & 0x7f);
      const start = Math.min(bytes.length - 4, 10 + id3Size);
      return start > 0 ? arr.slice(start) : null;
    }
    return null;
  }

  // MARK: - Lock-Free AudioWorklet WAV Recorder
  public async startMasterRecording(): Promise<void> {
    await this.initAudio();
    if (!this.ctx || this.state.recorder.isRecording) return;
    this.state.recorder.isRecording = true;
    this.state.recorder.durationSec = 0;
    this.masterWorklet?.startPcmCapture();
    this.notify();
  }

  public async stopMasterRecording(): Promise<Blob | null> {
    if (!this.state.recorder.isRecording) return null;
    this.state.recorder.isRecording = false;
    const sampleRate = this.ctx?.sampleRate ?? 44100;
    let wavBlob: Blob | null = null;
    if (this.masterWorklet) {
      const captured = await this.masterWorklet.stopPcmCapture();
      if (captured.left.length > 0) {
        wavBlob = encodeStereoPcmToWav(captured.left, captured.right, sampleRate);
      }
    }
    this.notify();
    return wavBlob;
  }

  // MARK: - 120Hz ProMotion Per-Frame Tick (Zero Dead Loops)
  public tick(): void {
    const now = performance.now();
    if (this.lastTickMs === 0) {
      this.lastTickMs = now;
      return;
    }
    const elapsedMs = now - this.lastTickMs;
    if (elapsedMs < 3.5) return;
    this.lastTickMs = now;
    this.update(elapsedMs / 1000);
  }

  private update(deltaSec: number): void {
    const dt = Math.min(Math.max(deltaSec, 0.001), 0.1);
    let structuralChange = false;

    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = this.state.decks[id];
      const nominalDegSec = (deck.bpm / 60) * 360 * 0.55;

      if (deck.isPlaying) {
        if (deck.isBraking) {
          this.brakeTimer[id] = Math.max(0, this.brakeTimer[id] - dt);
          deck.motorSpeed = Math.max(0, deck.motorSpeed * Math.exp(-dt * 4.1) - 0.24 * dt);
          if (this.brakeTimer[id] <= 0.015 || deck.motorSpeed <= 0.025) {
            deck.isBraking = false;
            deck.motorSpeed = 0;
            this.jogAngularVel[id] = 0;
            deck.jogVelocityDegSec = 0;
            this.stopActiveSourceWithDeclick(id);
            deck.isPlaying = false;
            structuralChange = true;
          }
        } else if (deck.motorSpeed < 1.0) {
          deck.motorSpeed += (1.0 - deck.motorSpeed) * (1 - Math.exp(-dt * 9.5));
          if (Math.abs(1.0 - deck.motorSpeed) < 0.002) deck.motorSpeed = 1.0;
        }

        if (deck.isPlaying) {
          const targetVel = nominalDegSec * deck.motorSpeed;
          if (this.jogTouchActive[id]) {
            this.jogAngularVel[id] *= Math.exp(-dt * 18);
            deck.jogVelocityDegSec = this.jogAngularVel[id];
          } else {
            const err = targetVel - this.jogAngularVel[id];
            const torque = Math.abs(err) > 320 ? 5.6 : 11.2;
            this.jogAngularVel[id] += err * (1 - Math.exp(-dt * torque));
            deck.jogVelocityDegSec = this.jogAngularVel[id];
            deck.jogAngle = (deck.jogAngle + this.jogAngularVel[id] * dt + 36000) % 360;
          }

          const velRatio = this.jogAngularVel[id] / Math.max(100, nominalDegSec);
          const effectiveRate = Math.max(0.04, Math.min(2.5, deck.rate * Math.abs(velRatio)));
          const dir = this.jogAngularVel[id] < -18 ? -1 : 1;
          const safeDur = Math.max(1, deck.duration);
          deck.currentTime = ((deck.currentTime + dt * effectiveRate * dir) % safeDur + safeDur) % safeDur;
          deck.slipAnchorTime = deck.slipMode
            ? (deck.slipAnchorTime + dt * deck.rate) % safeDur
            : deck.currentTime;

          if (deck.loopBeats > 0) {
            const loopSec = (60 / Math.max(60, deck.bpm)) * deck.loopBeats;
            if (deck.currentTime >= this.loopOriginSec[id] + loopSec) {
              deck.currentTime = this.loopOriginSec[id];
              this.respawnDeckSource(id);
            }
          }
        }
      } else {
        if (this.jogTouchActive[id]) {
          this.jogAngularVel[id] *= Math.exp(-dt * 20);
        } else if (Math.abs(this.jogAngularVel[id]) > 0.8) {
          const vel = this.jogAngularVel[id];
          const nextMag = Math.max(0, Math.abs(vel) * Math.exp(-dt * 2.85) - 28 * dt);
          this.jogAngularVel[id] = (vel >= 0 ? 1 : -1) * nextMag;
          deck.jogAngle = (deck.jogAngle + this.jogAngularVel[id] * dt + 36000) % 360;
          if (nextMag > 35) {
            const scrubSec = ((this.jogAngularVel[id] * dt) / 360) * 0.44;
            const safeDur = Math.max(0.01, deck.duration);
            deck.currentTime = (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
            this.triggerCueGrain(id);
          }
        } else {
          this.jogAngularVel[id] = 0;
        }
        deck.jogVelocityDegSec = this.jogAngularVel[id];
        deck.motorSpeed = Math.max(0, deck.motorSpeed * Math.exp(-dt * 6.5));
      }

      const beatSec = 60 / Math.max(60, deck.bpm);
      deck.beatPhase = ((deck.currentTime / beatSec) % 1 + 1) % 1;
    }

    // Harmonic AutoMix Engine
    const ma = this.state.mixAuto;
    const set = this.state.tenTrackSet;
    if (ma.active) {
      const srcDeck = this.state.decks[ma.sourceDeck];
      const bars = ma.transitionBars || 8;
      const blendSec = (60 / Math.max(60, srcDeck.bpm)) * 4 * bars;
      ma.progress = Math.min(1, ma.progress + dt / blendSec);
      ma.barsRemaining = Math.max(0, Math.ceil((1 - ma.progress) * bars));

      const p = ma.progress;
      const smoothCurve = 0.5 - 0.5 * Math.cos(Math.PI * p);
      let curve = smoothCurve;

      if (Math.abs(this.mixTargetBpm - this.mixStartBpm) > 0.08) {
        const curBpm = this.mixStartBpm + (this.mixTargetBpm - this.mixStartBpm) * smoothCurve;
        for (const dId of [ma.sourceDeck, ma.targetDeck]) {
          const d = this.state.decks[dId];
          const newRate = Math.max(0.78, Math.min(1.24, curBpm / Math.max(60, d.originalBpm)));
          d.rate = newRate;
          d.bpm = Number((d.originalBpm * newRate).toFixed(2));
          d.pitchOffsetPercent = Number(((newRate - 1) * 100).toFixed(1));
          const srcNode = this.sources[dId];
          if (srcNode && this.ctx) {
            srcNode.playbackRate.setTargetAtTime(newRate, this.ctx.currentTime, 0.03);
          }
        }
      }

      if (ma.style === 'BASS_SWAP') {
        const outBassEnv = p < 0.36 ? 1 : p < 0.5 ? 1 - (p - 0.36) / 0.14 : 0;
        const inBassEnv = p < 0.5 ? 0 : p < 0.64 ? (p - 0.5) / 0.14 : 1;
        const pocket = Math.sin(Math.PI * p);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-12 * (1 - outBassEnv)).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number((-12 * (1 - inBassEnv)).toFixed(1)), true);
        this.setDeckEQ(ma.sourceDeck, 'mid', Number((-2.4 * pocket).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'mid', Number((-2.0 * pocket).toFixed(1)), true);
      } else if (ma.style === 'SMOOTH') {
        const pocket = Math.sin(Math.PI * p);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-8.5 * Math.max(0, (p - 0.35) / 0.65)).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'low', Number((-8.5 * Math.max(0, (0.65 - p) / 0.65)).toFixed(1)), true);
        this.setDeckEQ(ma.sourceDeck, 'mid', Number((-1.8 * pocket).toFixed(1)), true);
        this.setDeckEQ(ma.targetDeck, 'mid', Number((-1.8 * pocket).toFixed(1)), true);
      } else if (ma.style === 'FILTER_SWEEP') {
        this.setDeckFilter(ma.sourceDeck, 0.5 + p * 0.34, true);
        this.setDeckFilter(ma.targetDeck, 0.18 + p * 0.32, true);
        this.setDeckEQ(ma.sourceDeck, 'low', Number((-9 * p).toFixed(1)), true);
      } else if (ma.style === 'ECHO_OUT') {
        curve = Math.min(1, Math.pow(p, 0.72));
        this.setDeckFilter(ma.sourceDeck, 0.5 + p * 0.26, true);
        if (p > 0.45 && p < 0.94 && this.state.activeFx !== 'echo') {
          this.setFxMomentary('echo');
        } else if (p >= 0.94 && this.state.activeFx === 'echo') {
          this.setFxMomentary(null);
        }
      } else if (ma.style === 'ENERGY') {
        curve = Math.min(1, Math.pow(p, 1.35));
        this.setDeckFilter(ma.sourceDeck, p < 0.75 ? 0.5 + (p / 0.75) * 0.28 : 0.5, true);
      }

      this.state.crossfader = ma.sourceDeck === 'A' ? curve : 1 - curve;
      this.applyCrossfaderGains();

      if (ma.progress >= 1) {
        ma.active = false;
        const finishedSource = ma.sourceDeck;
        const liveTarget = ma.targetDeck;

        this.resetDeckTransitionDsp(finishedSource);
        this.resetDeckTransitionDsp(liveTarget);
        if (this.state.activeFx === 'echo') {
          this.setFxMomentary(null);
        }

        if (set.isRunning) {
          const td = this.state.decks[liveTarget];
          td.rate = 1;
          td.bpm = td.originalBpm;
          td.pitchOffsetPercent = 0;
          const tSrc = this.sources[liveTarget];
          if (tSrc && this.ctx) {
            tSrc.playbackRate.setTargetAtTime(1, this.ctx.currentTime, 0.04);
          }

          set.activeIndex = set.nextIndex;
          set.nextIndex = (set.activeIndex + 1) % set.tracks.length;
          const nowTrack = set.tracks[set.activeIndex];
          ma.style = nowTrack.transitionStyle;
          ma.transitionBars = nowTrack.transitionBars;
          this.autoPilotPhraseWaitSec = 0;
          ma.nextPhraseCountdownBars = set.autoHoldBars;
          ma.statusText = `Сет ${set.activeIndex + 1}/10 · ${nowTrack.title}`;

          if (!this.tenTrackPreloading) {
            this.tenTrackPreloading = true;
            void this.loadPresetClubTrack(finishedSource, set.nextIndex, false).finally(() => {
              this.tenTrackPreloading = false;
            });
          }
        } else {
          if (this.state.decks[finishedSource].isPlaying) {
            this.pauseDeck(finishedSource);
          }
          ma.statusText = `Сводка завершена · В эфире Дека ${liveTarget}`;
        }
        structuralChange = true;
      }
    } else if (ma.continuousMode && set.isRunning) {
      const leadId: DeckId = this.state.crossfader <= 0.5 ? 'A' : 'B';
      const lead = this.state.decks[leadId];
      if (lead.isPlaying) {
        const barSec = (60 / Math.max(60, lead.bpm)) * 4;
        this.autoPilotPhraseWaitSec += dt;
        ma.nextPhraseCountdownBars = Math.max(
          0,
          Math.ceil(set.autoHoldBars - this.autoPilotPhraseWaitSec / barSec)
        );
        if (this.autoPilotPhraseWaitSec >= barSec * set.autoHoldBars) {
          this.autoPilotPhraseWaitSec = 0;
          void this.startMixAuto();
        }
      }
    }

    if (this.state.activeFx === 'gate' && this.gateGain && this.ctx) {
      const bpm = this.state.decks.A.isPlaying ? this.state.decks.A.bpm : this.state.decks.B.bpm;
      this.gatePhase = (this.gatePhase + dt * (bpm / 60) * 4) % 1;
      this.gateGain.gain.setTargetAtTime(this.gatePhase < 0.55 ? 1.0 : 0.12, this.ctx.currentTime, 0.008);
    }

    for (const id of ['A', 'B'] as DeckId[]) {
      const g = this.graphs[id];
      const deck = this.state.decks[id];
      if (!g) continue;
      if (deck.isPlaying) {
        g.analyser.getByteFrequencyData(g.freqData);
        let peak = 0;
        const fd = g.freqData;
        for (let i = 0; i < fd.length; i += 2) {
          if (fd[i] > peak) peak = fd[i];
        }
        deck.vuLevel = peak / 255;
      } else if (deck.vuLevel > 0.005) {
        deck.vuLevel *= 0.84;
      } else {
        deck.vuLevel = 0;
      }
    }

    const anyPlaying = this.state.decks.A.isPlaying || this.state.decks.B.isPlaying;
    if (this.masterAnalyserL && this.masterAnalyserR) {
      if (anyPlaying) {
        this.masterAnalyserL.getFloatTimeDomainData(this.masterTimeL);
        this.masterAnalyserR.getFloatTimeDomainData(this.masterTimeR);
        let pL = 0;
        let pR = 0;
        for (let i = 0; i < this.masterTimeL.length; i += 2) {
          const al = Math.abs(this.masterTimeL[i]);
          const ar = Math.abs(this.masterTimeR[i]);
          if (al > pL) pL = al;
          if (ar > pR) pR = ar;
        }
        const vuL = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(pL, 0.001)) + 42) / 42));
        const vuR = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(pR, 0.001)) + 42) / 42));
        this.state.vuMasterLeft = vuL > this.state.vuMasterLeft ? vuL : this.state.vuMasterLeft * 0.8 + vuL * 0.2;
        this.state.vuMasterRight = vuR > this.state.vuMasterRight ? vuR : this.state.vuMasterRight * 0.8 + vuR * 0.2;
      } else if (this.state.vuMasterLeft > 0.005 || this.state.vuMasterRight > 0.005) {
        this.state.vuMasterLeft *= 0.84;
        this.state.vuMasterRight *= 0.84;
      } else {
        this.state.vuMasterLeft = 0;
        this.state.vuMasterRight = 0;
      }
    }

    if (this.state.recorder.isRecording) {
      this.state.recorder.durationSec += dt;
    }

    if (structuralChange) {
      this.notify();
    }
  }
}

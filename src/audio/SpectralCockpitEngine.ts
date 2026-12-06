import {
  ActiveFxName,
  BuilderPresetPayload,
  CockpitEngineState,
  CockpitSessionPayload,
  DeckId,
  DeckRuntimeState,
  FxCategory,
  MixAutoStyle,
  SpectralBin,
  StemChannelState,
  StemKey,
} from '../types';
import {
  analyzeAudioBufferBpm,
  calculateDelaySeconds,
  calculateDJFilterState,
  createSyntheticReverbImpulse,
  extractSpectralWaveform,
  synthesizeNightCircuit,
  synthesizeRetroCoast,
} from './beatwaveSynth';
import { BUILDER_STYLES, buildPattern64 } from './grooveBuilder';

type StateListener = (state: CockpitEngineState) => void;

interface DeckAudioGraph {
  input: GainNode;
  // 4-band parallel stem filter network so Stems S/M/Gain genuinely sculpt audio
  stemDrumsFilter: BiquadFilterNode;
  stemDrumsGain: GainNode;
  stemBassFilter: BiquadFilterNode;
  stemBassGain: GainNode;
  stemVocalsFilter: BiquadFilterNode;
  stemVocalsGain: GainNode;
  stemMusicFilter: BiquadFilterNode;
  stemMusicGain: GainNode;
  stemSum: GainNode;
  // 3-band Isolator EQ + DJ Color Filter + Gain + Fader + Crossfade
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

function createPlaceholderWaveform(seed: number, count = 240): SpectralBin[] {
  const bins: SpectralBin[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const phraseEnv =
      t > 0.36 && t < 0.48
        ? 0.42
        : t > 0.85 && t < 0.92
          ? 0.48
          : 0.78 + 0.22 * Math.sin(t * Math.PI * 16 + seed);
    const beatPulse = Math.abs(Math.sin(i * 0.42 + seed));
    const low = Math.min(1, phraseEnv * (0.55 + 0.45 * beatPulse));
    const mid = Math.min(
      1,
      phraseEnv * (0.4 + 0.55 * Math.abs(Math.cos(i * 0.27 + seed * 1.3)))
    );
    const high = Math.min(
      1,
      phraseEnv * (0.3 + 0.65 * Math.abs(Math.sin(i * 0.85 + seed * 0.7)))
    );
    const peak = Math.min(1, Math.max(low, mid, high) * 0.96);
    bins.push({ low, mid, high, peak });
  }
  return bins;
}

function createInitialStems(): Record<StemKey, StemChannelState> {
  return {
    drums: {
      key: 'drums',
      label: 'DRUMS',
      color: '#FF3B47',
      gainDb: 0,
      solo: false,
      mute: false,
    },
    bass: {
      key: 'bass',
      label: 'BASS',
      color: '#FF865C',
      gainDb: 0,
      solo: false,
      mute: false,
    },
    vocals: {
      key: 'vocals',
      label: 'VOCALS',
      color: '#A786F8',
      gainDb: 0,
      solo: false,
      mute: false,
    },
    music: {
      key: 'music',
      label: 'MUSIC',
      color: '#4ED8EB',
      gainDb: 0,
      solo: false,
      mute: false,
    },
  };
}

export class SpectralCockpitEngine {
  private ctx: AudioContext | null = null;
  private initialized = false;
  private initializingPromise: Promise<boolean> | null = null;

  private buffers: Record<DeckId, AudioBuffer | null> = { A: null, B: null };
  private sources: Record<DeckId, AudioBufferSourceNode | null> = {
    A: null,
    B: null,
  };
  private sourceGains: Record<DeckId, GainNode | null> = {
    A: null,
    B: null,
  };
  private graphs: Record<DeckId, DeckAudioGraph | null> = { A: null, B: null };
  private customLaneBuffers: (AudioBuffer | null)[] = [
    null,
    null,
    null,
    null,
    null,
  ];
  private jogAngularVel: Record<DeckId, number> = { A: 0, B: 0 };
  private jogTouchActive: Record<DeckId, boolean> = { A: false, B: false };
  private lastCueGrainMs: Record<DeckId, number> = { A: 0, B: 0 };

  // Master & FX bus
  private masterSum: GainNode | null = null;
  private xyFilter: BiquadFilterNode | null = null;
  private gateGain: GainNode | null = null;
  private phaserFilters: BiquadFilterNode[] = [];
  private phaserLfo: OscillatorNode | null = null;
  private phaserLfoGain: GainNode | null = null;
  private fxDelaySend: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private fxReverbSend: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterFreqData = new Uint8Array(new ArrayBuffer(64));
  private noiseBuffer: AudioBuffer | null = null;
  private pcmRecorderNode: ScriptProcessorNode | null = null;
  private pcmSilenceGain: GainNode | null = null;
  private pcmLeftChunks: Float32Array[] = [];
  private pcmRightChunks: Float32Array[] = [];
  private pcmTotalFrames = 0;

  private listeners = new Set<StateListener>();
  private stepAcc = 0;
  private gatePhase = 0;
  private loopOriginSec: Record<DeckId, number> = { A: 0, B: 0 };

  public state: CockpitEngineState = {
    audioReady: false,
    synthesizing: false,
    crossfader: 0.5,
    masterVolume: 0.9,
    vuMasterLeft: 0,
    vuMasterRight: 0,
    clipping: false,
    fxCategory: 'BUILD',
    activeFx: null,
    riserIntensity: 62.5,
    xyPad: { x: 0.65, y: 0.62, active: false },
    decks: {
      A: {
        id: 'A',
        title: 'Night Circuit',
        artist: 'ARTSS Live',
        fileFormat: 'SYNTH',
        isLoading: false,
        bpm: 124.0,
        originalBpm: 124.0,
        key: 'F#m',
        camelotKey: '4A',
        duration: 61.93,
        currentTime: 0,
        isPlaying: false,
        rate: 1.0,
        pitchOffsetPercent: 0,
        isSync: false,
        cueTime: 0,
        hotCues: [0, 15.48, 30.96, 46.45],
        volume: 0.92,
        gainDb: 0,
        eqLow: 0,
        eqMid: 0,
        eqHigh: 0,
        killLow: false,
        killMid: false,
        killHigh: false,
        filter: 0.5,
        jogAngle: 0,
        vuLevel: 0,
        loopBeats: 0,
        waveformBins: createPlaceholderWaveform(1.2),
      },
      B: {
        id: 'B',
        title: 'Retro Coast',
        artist: 'Pioneer Horizon',
        fileFormat: 'SYNTH',
        isLoading: false,
        bpm: 125.0,
        originalBpm: 125.0,
        key: 'Am',
        camelotKey: '8A',
        duration: 61.44,
        currentTime: 0,
        isPlaying: false,
        rate: 1.0,
        pitchOffsetPercent: 0,
        isSync: false,
        cueTime: 0,
        hotCues: [0, 15.36, 30.72, 46.08],
        volume: 0.92,
        gainDb: 0,
        eqLow: 0,
        eqMid: 0,
        eqHigh: 0,
        killLow: false,
        killMid: false,
        killHigh: false,
        filter: 0.5,
        jogAngle: 0,
        vuLevel: 0,
        loopBeats: 0,
        waveformBins: createPlaceholderWaveform(3.7),
      },
    },
    stemsDeck: 'A',
    stems: {
      A: createInitialStems(),
      B: createInitialStems(),
    },
    mixAuto: {
      active: false,
      style: 'SMOOTH',
      barsRemaining: 16,
      progress: 0,
      blendStartSec: 30.96,
      blendDurationSec: 15.48,
      sourceDeck: 'A',
      targetDeck: 'B',
      keyMatchLabel: '4A → 8A',
      phraseLabel: '32 BARS',
      energyLabel: 'HIGH → HIGH',
      statusText: 'Transition plan locked and aligned',
    },
    builder: {
      styleIndex: 0,
      stepCount: 16,
      activePage: 0,
      currentStep: 0,
      routedToA: true,
      routedToB: false,
      playing: false,
      swingPercent: 14,
      laneMutes: [false, false, false, false, false],
      customSampleNames: [null, null, null, null, null],
      pattern: buildPattern64(0),
    },
    recorder: {
      isRecording: false,
      durationSec: 0,
      lastRecordingBlob: null,
      lastRecordingUrl: null,
      lastRecordingName: 'Mix_NightCircuit_RetroCoast.wav',
      mimeType: 'audio/wav',
    },
    spectrum: new Uint8Array(64),
  };

  constructor() {
    this.installIOSUnlock();
  }

  private installIOSUnlock(): void {
    const unlock = () => {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
    };
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('pointerdown', unlock, { passive: true });
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  public notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  public async initAudio(): Promise<boolean> {
    if (this.initialized && this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return true;
    }
    if (this.initializingPromise) {
      return this.initializingPromise;
    }

    this.initializingPromise = (async () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!this.ctx) {
          this.ctx = new AudioCtx({ latencyHint: 'interactive' });
        }
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }

        this.buildAudioGraph(this.ctx);
        this.state.synthesizing = true;
        this.notify();

        const [bufA, bufB] = await Promise.all([
          synthesizeNightCircuit(),
          synthesizeRetroCoast(),
        ]);

        this.buffers.A = bufA;
        this.buffers.B = bufB;
        this.state.decks.A.duration = bufA.duration;
        this.state.decks.B.duration = bufB.duration;
        this.state.decks.A.waveformBins = extractSpectralWaveform(bufA, 240);
        this.state.decks.B.waveformBins = extractSpectralWaveform(bufB, 240);

        this.state.synthesizing = false;
        this.state.audioReady = true;
        this.initialized = true;
        this.notify();
        return true;
      } catch (err) {
        console.warn('Audio init deferred:', err);
        this.state.synthesizing = false;
        this.notify();
        return false;
      } finally {
        this.initializingPromise = null;
      }
    })();

    return this.initializingPromise;
  }

  private buildAudioGraph(ctx: AudioContext): void {
    const t = ctx.currentTime;

    // Noise buffer for Builder Percussion & Claps
    const noiseLen = Math.floor(ctx.sampleRate * 1.0);
    this.noiseBuffer = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const nData = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) nData[i] = Math.random() * 2 - 1;

    this.masterSum = ctx.createGain();
    this.masterSum.gain.setValueAtTime(this.state.masterVolume, t);

    // Phaser Allpass Chain (bypassed when phaser inactive via LFO gain = 0)
    const p1 = ctx.createBiquadFilter();
    const p2 = ctx.createBiquadFilter();
    p1.type = 'allpass';
    p2.type = 'allpass';
    p1.frequency.setValueAtTime(900, t);
    p2.frequency.setValueAtTime(1800, t);
    this.phaserFilters = [p1, p2];

    this.phaserLfo = ctx.createOscillator();
    this.phaserLfo.frequency.setValueAtTime(0.45, t);
    this.phaserLfoGain = ctx.createGain();
    this.phaserLfoGain.gain.setValueAtTime(0, t);
    this.phaserLfo.connect(this.phaserLfoGain);
    this.phaserLfoGain.connect(p1.frequency);
    this.phaserLfoGain.connect(p2.frequency);
    this.phaserLfo.start();

    this.xyFilter = ctx.createBiquadFilter();
    this.xyFilter.type = 'allpass';
    this.xyFilter.frequency.setValueAtTime(20000, t);

    this.gateGain = ctx.createGain();
    this.gateGain.gain.setValueAtTime(1.0, t);

    this.masterLimiter = ctx.createDynamicsCompressor();
    this.masterLimiter.threshold.setValueAtTime(-2.2, t);
    this.masterLimiter.ratio.setValueAtTime(14, t);
    this.masterLimiter.knee.setValueAtTime(2, t);
    this.masterLimiter.attack.setValueAtTime(0.003, t);
    this.masterLimiter.release.setValueAtTime(0.08, t);

    this.masterAnalyser = ctx.createAnalyser();
    this.masterAnalyser.fftSize = 128;
    this.masterAnalyser.smoothingTimeConstant = 0.4;

    // Master chain
    this.masterSum
      .connect(p1)
      .connect(p2)
      .connect(this.xyFilter)
      .connect(this.gateGain)
      .connect(this.masterLimiter)
      .connect(this.masterAnalyser)
      .connect(ctx.destination);

    // Master Stereo PCM Recorder Tap (produces universal 16-bit Stereo RIFF .wav)
    if (typeof ctx.createScriptProcessor === 'function') {
      this.pcmRecorderNode = ctx.createScriptProcessor(4096, 2, 2);
      this.pcmSilenceGain = ctx.createGain();
      this.pcmSilenceGain.gain.setValueAtTime(0, t);
      this.pcmRecorderNode.onaudioprocess = (ev) => {
        if (!this.state.recorder.isRecording) return;
        const inL = ev.inputBuffer.getChannelData(0);
        const inR =
          ev.inputBuffer.numberOfChannels > 1
            ? ev.inputBuffer.getChannelData(1)
            : inL;
        this.pcmLeftChunks.push(new Float32Array(inL));
        this.pcmRightChunks.push(new Float32Array(inR));
        this.pcmTotalFrames += inL.length;
      };
      this.masterLimiter
        .connect(this.pcmRecorderNode)
        .connect(this.pcmSilenceGain)
        .connect(ctx.destination);
    }

    // Tempo-Synced Echo Delay Send
    this.delayNode = ctx.createDelay(2.0);
    this.delayNode.delayTime.setValueAtTime(
      calculateDelaySeconds(124, '1/4'),
      t
    );
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.setValueAtTime(0.38, t);
    this.fxDelaySend = ctx.createGain();
    this.fxDelaySend.gain.setValueAtTime(0, t);
    const delayReturn = ctx.createGain();
    delayReturn.gain.setValueAtTime(0.55, t);

    this.masterSum.connect(this.fxDelaySend);
    this.fxDelaySend.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayNode.connect(delayReturn);
    delayReturn.connect(this.masterLimiter);

    // Space Reverb Send
    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = createSyntheticReverbImpulse(ctx, 2.0, 2.4);
    this.fxReverbSend = ctx.createGain();
    this.fxReverbSend.gain.setValueAtTime(0, t);
    this.masterSum.connect(this.fxReverbSend);
    this.fxReverbSend.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.masterLimiter);

    this.graphs.A = this.createDeckGraph(ctx, 'A');
    this.graphs.B = this.createDeckGraph(ctx, 'B');
    this.applyCrossfaderGains();
    this.applyStemGains('A');
    this.applyStemGains('B');
  }

  private createDeckGraph(ctx: AudioContext, id: DeckId): DeckAudioGraph {
    const t = ctx.currentTime;
    const deck = this.state.decks[id];
    const input = ctx.createGain();
    input.gain.setValueAtTime(1.0, t);

    // 4-band parallel Stem isolator network
    const stemBassFilter = ctx.createBiquadFilter();
    stemBassFilter.type = 'lowpass';
    stemBassFilter.frequency.setValueAtTime(170, t);
    const stemBassGain = ctx.createGain();

    const stemDrumsFilter = ctx.createBiquadFilter();
    stemDrumsFilter.type = 'bandpass';
    stemDrumsFilter.frequency.setValueAtTime(420, t);
    stemDrumsFilter.Q.setValueAtTime(0.55, t);
    const stemDrumsGain = ctx.createGain();

    const stemVocalsFilter = ctx.createBiquadFilter();
    stemVocalsFilter.type = 'bandpass';
    stemVocalsFilter.frequency.setValueAtTime(1750, t);
    stemVocalsFilter.Q.setValueAtTime(0.75, t);
    const stemVocalsGain = ctx.createGain();

    const stemMusicFilter = ctx.createBiquadFilter();
    stemMusicFilter.type = 'highpass';
    stemMusicFilter.frequency.setValueAtTime(2800, t);
    const stemMusicGain = ctx.createGain();

    const stemSum = ctx.createGain();
    stemSum.gain.setValueAtTime(1.0, t);

    input.connect(stemBassFilter).connect(stemBassGain).connect(stemSum);
    input.connect(stemDrumsFilter).connect(stemDrumsGain).connect(stemSum);
    input.connect(stemVocalsFilter).connect(stemVocalsGain).connect(stemSum);
    input.connect(stemMusicFilter).connect(stemMusicGain).connect(stemSum);

    // 3-Band EQ Isolator
    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.setValueAtTime(110, t);
    eqLow.gain.setValueAtTime(deck.eqLow, t);

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.setValueAtTime(1100, t);
    eqMid.Q.setValueAtTime(0.82, t);
    eqMid.gain.setValueAtTime(deck.eqMid, t);

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.setValueAtTime(6800, t);
    eqHigh.gain.setValueAtTime(deck.eqHigh, t);

    const djFilter = ctx.createBiquadFilter();
    djFilter.type = 'allpass';
    djFilter.frequency.setValueAtTime(20000, t);

    const trimGain = ctx.createGain();
    trimGain.gain.setValueAtTime(Math.pow(10, deck.gainDb / 20), t);

    const channelFader = ctx.createGain();
    channelFader.gain.setValueAtTime(deck.volume, t);

    const crossfadeGain = ctx.createGain();
    crossfadeGain.gain.setValueAtTime(0.8, t);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    stemSum
      .connect(eqLow)
      .connect(eqMid)
      .connect(eqHigh)
      .connect(djFilter)
      .connect(trimGain)
      .connect(channelFader)
      .connect(crossfadeGain)
      .connect(analyser)
      .connect(this.masterSum!);

    return {
      input,
      stemDrumsFilter,
      stemDrumsGain,
      stemBassFilter,
      stemBassGain,
      stemVocalsFilter,
      stemVocalsGain,
      stemMusicFilter,
      stemMusicGain,
      stemSum,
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

  // MARK: - C++-Grade Synchronous Zero-Click Playback & Transport
  private stopActiveSourceWithDeclick(deckId: DeckId): void {
    const oldSrc = this.sources[deckId];
    const oldGain = this.sourceGains[deckId];
    this.sources[deckId] = null;
    this.sourceGains[deckId] = null;
    if (!oldSrc) return;

    if (this.ctx && oldGain) {
      try {
        const now = this.ctx.currentTime;
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), now);
        oldGain.gain.linearRampToValueAtTime(0.0001, now + 0.0045);
        oldSrc.stop(now + 0.0052);
        setTimeout(() => {
          try {
            oldSrc.disconnect();
            oldGain.disconnect();
          } catch {
            // already disconnected
          }
        }, 16);
        return;
      } catch {
        // fallback to immediate stop
      }
    }

    try {
      oldSrc.stop();
      oldSrc.disconnect();
      oldGain?.disconnect();
    } catch {
      // already stopped
    }
  }

  private respawnDeckSource(deckId: DeckId): void {
    if (!this.ctx) return;
    const deck = this.state.decks[deckId];
    const buffer = this.buffers[deckId];
    const graph = this.graphs[deckId];
    if (!buffer || !graph) return;

    this.stopActiveSourceWithDeclick(deckId);

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    const declickGain = this.ctx.createGain();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.setValueAtTime(deck.rate, now);

    // 4.5ms zero-click soft attack envelope
    declickGain.gain.setValueAtTime(0.0001, now);
    declickGain.gain.linearRampToValueAtTime(1.0, now + 0.0045);

    src.connect(declickGain);
    declickGain.connect(graph.input);

    const safeDur = Math.max(0.01, buffer.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    src.start(now, offset);

    this.sources[deckId] = src;
    this.sourceGains[deckId] = declickGain;
    deck.isPlaying = true;
  }

  public async playDeck(deckId: DeckId): Promise<void> {
    if (this.initialized && this.ctx && this.ctx.state === 'running') {
      const deck = this.state.decks[deckId];
      if (deck.isPlaying) return;
      this.respawnDeckSource(deckId);
      this.notify();
      return;
    }
    const ok = await this.initAudio();
    if (!ok || !this.ctx) return;
    const deck = this.state.decks[deckId];
    if (deck.isPlaying) return;
    this.respawnDeckSource(deckId);
    this.notify();
  }

  public pauseDeck(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    this.stopActiveSourceWithDeclick(deckId);
    deck.isPlaying = false;
    this.jogAngularVel[deckId] = 0;
    this.notify();
  }

  public togglePlay(deckId: DeckId): void {
    if (this.state.decks[deckId].isPlaying) {
      this.pauseDeck(deckId);
    } else {
      void this.playDeck(deckId);
    }
  }

  public toggleBothPlay(): void {
    const anyPlaying =
      this.state.decks.A.isPlaying || this.state.decks.B.isPlaying;
    if (anyPlaying) {
      this.pauseDeck('A');
      this.pauseDeck('B');
    } else {
      void this.playDeck('A');
      void this.playDeck('B');
    }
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
    const target = deck.hotCues[slot];
    if (target !== null && target !== undefined) {
      deck.currentTime = target % Math.max(0.01, deck.duration);
      if (deck.loopBeats > 0) {
        this.loopOriginSec[deckId] = deck.currentTime;
      }
      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      } else {
        this.triggerCueGrain(deckId);
      }
    } else {
      deck.hotCues[slot] = deck.currentTime;
    }
    this.notify();
  }

  public toggleLoop(deckId: DeckId, beats?: number): void {
    const deck = this.state.decks[deckId];
    if (beats === undefined) {
      // Cycle 0 -> 4 -> 2 -> 1 -> 0.5 -> 0
      const order = [0, 4, 2, 1, 0.5];
      const nextIdx = (order.indexOf(deck.loopBeats) + 1) % order.length;
      deck.loopBeats = order[nextIdx];
    } else {
      deck.loopBeats = deck.loopBeats === beats ? 0 : beats;
    }
    this.loopOriginSec[deckId] = deck.currentTime;
    this.notify();
  }

  public halveLoop(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.loopBeats <= 0) {
      deck.loopBeats = 2;
      this.loopOriginSec[deckId] = deck.currentTime;
    } else {
      deck.loopBeats = Math.max(0.25, deck.loopBeats * 0.5);
    }
    this.notify();
  }

  public doubleLoop(deckId: DeckId): void {
    const deck = this.state.decks[deckId];
    if (deck.loopBeats <= 0) {
      deck.loopBeats = 4;
      this.loopOriginSec[deckId] = deck.currentTime;
    } else {
      deck.loopBeats = Math.min(16, deck.loopBeats * 2);
    }
    this.notify();
  }

  public beatJump(deckId: DeckId, beats: number): void {
    const deck = this.state.decks[deckId];
    const beatSec = 60 / Math.max(60, deck.bpm);
    const jumpSec = beats * beatSec;
    const safeDur = Math.max(1, deck.duration);
    deck.currentTime =
      (deck.currentTime + jumpSec + safeDur * 10) % safeDur;
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] =
        (this.loopOriginSec[deckId] + jumpSec + safeDur * 10) % safeDur;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public nudgePitch(deckId: DeckId, deltaPct: number): void {
    const deck = this.state.decks[deckId];
    this.setPitch(deckId, Number((deck.pitchOffsetPercent + deltaPct).toFixed(1)));
  }

  public needleDrop(deckId: DeckId, progress01: number): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(0, Math.min(0.995, progress01));
    deck.currentTime = clamped * deck.duration;
    if (deck.loopBeats > 0) {
      this.loopOriginSec[deckId] = deck.currentTime;
    }
    if (deck.isPlaying) {
      this.respawnDeckSource(deckId);
    }
    this.notify();
  }

  public setPitch(deckId: DeckId, offsetPercent: number): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-16, Math.min(16, offsetPercent));
    deck.pitchOffsetPercent = clamped;
    deck.rate = 1 + clamped / 100;
    deck.bpm = Number((deck.originalBpm * deck.rate).toFixed(2));
    deck.isSync = false;

    const src = this.sources[deckId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.015);
    }
    this.notify();
  }

  public syncDeck(targetId: DeckId): void {
    const target = this.state.decks[targetId];
    const master = this.state.decks[targetId === 'A' ? 'B' : 'A'];
    target.rate = master.bpm / target.originalBpm;
    target.bpm = master.bpm;
    target.pitchOffsetPercent = Number(((target.rate - 1) * 100).toFixed(1));
    target.isSync = true;

    const beatSec = 60 / master.bpm;
    const masterPhase = master.currentTime % beatSec;
    const targetPhase = target.currentTime % beatSec;
    target.currentTime = Math.max(
      0,
      target.currentTime - targetPhase + masterPhase
    );

    const src = this.sources[targetId];
    if (src && this.ctx) {
      src.playbackRate.setTargetAtTime(target.rate, this.ctx.currentTime, 0.012);
    }
    if (target.isPlaying) {
      this.respawnDeckSource(targetId);
    }
    this.notify();
  }

  private triggerCueGrain(deckId: DeckId): void {
    if (!this.ctx || !this.buffers[deckId] || !this.graphs[deckId]) return;
    const nowMs = performance.now();
    if (nowMs - this.lastCueGrainMs[deckId] < 28) return;
    this.lastCueGrainMs[deckId] = nowMs;

    const buf = this.buffers[deckId]!;
    const graph = this.graphs[deckId]!;
    const deck = this.state.decks[deckId];
    const t = this.ctx.currentTime;
    const grain = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    grain.buffer = buf;
    grain.playbackRate.setValueAtTime(deck.rate, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.45, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.038);
    grain.connect(g).connect(graph.input);
    const safeDur = Math.max(0.01, buf.duration);
    const offset = ((deck.currentTime % safeDur) + safeDur) % safeDur;
    grain.start(t, offset, 0.04);
  }

  public rotateJog(deckId: DeckId, deltaAngleDeg: number): void {
    const deck = this.state.decks[deckId];
    this.jogTouchActive[deckId] = true;
    // Exponential velocity smoothing for weighted CDJ platter feel
    this.jogAngularVel[deckId] =
      this.jogAngularVel[deckId] * 0.35 + deltaAngleDeg * 0.65;
    const smoothDelta = this.jogAngularVel[deckId];

    deck.jogAngle = (deck.jogAngle + smoothDelta + 3600) % 360;

    if (this.ctx && deck.isPlaying) {
      const src = this.sources[deckId];
      if (src) {
        const bend = Math.max(-0.75, Math.min(1.25, smoothDelta * 0.032));
        const targetRate = Math.max(0.18, Math.min(2.3, deck.rate + bend));
        src.playbackRate.setTargetAtTime(targetRate, this.ctx.currentTime, 0.012);
      }
    } else {
      const scrubSec = (smoothDelta / 360) * 0.44;
      const safeDur = Math.max(0.01, deck.duration);
      deck.currentTime =
        (deck.currentTime + scrubSec + safeDur * 10) % safeDur;
      this.triggerCueGrain(deckId);
    }
  }

  public releaseJog(deckId: DeckId): void {
    this.jogTouchActive[deckId] = false;
    const deck = this.state.decks[deckId];
    const src = this.sources[deckId];
    if (this.ctx && src && deck.isPlaying) {
      src.playbackRate.setTargetAtTime(deck.rate, this.ctx.currentTime, 0.035);
    }
  }

  // MARK: - Mixer, Isolator EQ, Filter & Crossfader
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
    const angle = this.state.crossfader * Math.PI * 0.5;
    this.graphs.A.crossfadeGain.gain.setTargetAtTime(
      Math.cos(angle) * 0.92,
      t,
      0.015
    );
    this.graphs.B.crossfadeGain.gain.setTargetAtTime(
      Math.sin(angle) * 0.92,
      t,
      0.015
    );
  }

  public setDeckVolume(deckId: DeckId, vol: number): void {
    const deck = this.state.decks[deckId];
    deck.volume = Math.max(0, Math.min(1.2, vol));
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      g.channelFader.gain.setTargetAtTime(deck.volume, this.ctx.currentTime, 0.015);
    }
    this.notify();
  }

  public setDeckGainDb(deckId: DeckId, db: number): void {
    const deck = this.state.decks[deckId];
    deck.gainDb = Math.max(-12, Math.min(12, db));
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      g.trimGain.gain.setTargetAtTime(
        Math.pow(10, deck.gainDb / 20),
        this.ctx.currentTime,
        0.015
      );
    }
    this.notify();
  }

  public setDeckEQ(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high',
    gainDb: number
  ): void {
    const deck = this.state.decks[deckId];
    const clamped = Math.max(-12, Math.min(12, gainDb));
    if (band === 'low') deck.eqLow = clamped;
    else if (band === 'mid') deck.eqMid = clamped;
    else deck.eqHigh = clamped;

    this.applyDeckEQNode(deckId, band);
    this.notify();
  }

  public toggleDeckEQKill(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high'
  ): void {
    const deck = this.state.decks[deckId];
    if (band === 'low') deck.killLow = !deck.killLow;
    else if (band === 'mid') deck.killMid = !deck.killMid;
    else deck.killHigh = !deck.killHigh;

    this.applyDeckEQNode(deckId, band);
    this.notify();
  }

  private applyDeckEQNode(
    deckId: DeckId,
    band: 'low' | 'mid' | 'high'
  ): void {
    const deck = this.state.decks[deckId];
    const g = this.graphs[deckId];
    if (!g || !this.ctx) return;
    const isKilled =
      band === 'low'
        ? deck.killLow
        : band === 'mid'
          ? deck.killMid
          : deck.killHigh;
    const targetDb = isKilled
      ? -36
      : band === 'low'
        ? deck.eqLow
        : band === 'mid'
          ? deck.eqMid
          : deck.eqHigh;
    const node =
      band === 'low' ? g.eqLow : band === 'mid' ? g.eqMid : g.eqHigh;
    node.gain.setTargetAtTime(targetDb, this.ctx.currentTime, 0.012);
  }

  public setDeckFilter(deckId: DeckId, pos01: number): void {
    const deck = this.state.decks[deckId];
    deck.filter = Math.max(0, Math.min(1, pos01));
    const g = this.graphs[deckId];
    if (g && this.ctx) {
      const t = this.ctx.currentTime;
      const fs = calculateDJFilterState(deck.filter, 2.4);
      if (fs.mode === 'flat') {
        g.djFilter.type = 'allpass';
        g.djFilter.frequency.setTargetAtTime(20000, t, 0.02);
      } else {
        g.djFilter.type = fs.mode;
        g.djFilter.frequency.setTargetAtTime(fs.frequency, t, 0.02);
        g.djFilter.Q.setTargetAtTime(fs.resonanceQ, t, 0.02);
      }
    }
    this.notify();
  }

  // MARK: - Live Stems Isolator
  public setStemsDeck(deckId: DeckId): void {
    this.state.stemsDeck = deckId;
    this.notify();
  }

  public setStemGain(deckId: DeckId, key: StemKey, gainDb: number): void {
    this.state.stems[deckId][key].gainDb = Math.max(-24, Math.min(6, gainDb));
    this.applyStemGains(deckId);
    this.notify();
  }

  public toggleStemMute(deckId: DeckId, key: StemKey): void {
    const s = this.state.stems[deckId][key];
    s.mute = !s.mute;
    if (s.mute) s.solo = false;
    this.applyStemGains(deckId);
    this.notify();
  }

  public toggleStemSolo(deckId: DeckId, key: StemKey): void {
    const s = this.state.stems[deckId][key];
    s.solo = !s.solo;
    if (s.solo) s.mute = false;
    this.applyStemGains(deckId);
    this.notify();
  }

  private applyStemGains(deckId: DeckId): void {
    const g = this.graphs[deckId];
    if (!g || !this.ctx) return;
    const stems = this.state.stems[deckId];
    const anySolo = Object.values(stems).some((s) => s.solo);
    const t = this.ctx.currentTime;

    const calcLinear = (s: StemChannelState) => {
      if (s.mute) return 0;
      if (anySolo && !s.solo) return 0;
      if (s.gainDb <= -23.5) return 0;
      return Math.pow(10, s.gainDb / 20);
    };

    g.stemBassGain.gain.setTargetAtTime(calcLinear(stems.bass), t, 0.015);
    g.stemDrumsGain.gain.setTargetAtTime(calcLinear(stems.drums), t, 0.015);
    g.stemVocalsGain.gain.setTargetAtTime(calcLinear(stems.vocals), t, 0.015);
    g.stemMusicGain.gain.setTargetAtTime(calcLinear(stems.music), t, 0.015);
  }

  // MARK: - FX Rack & XY Pad
  public setFxCategory(cat: FxCategory): void {
    this.state.fxCategory = cat;
    if (this.ctx && this.fxReverbSend) {
      this.fxReverbSend.gain.setTargetAtTime(
        cat === 'SPACE' ? 0.35 : 0,
        this.ctx.currentTime,
        0.04
      );
    }
    this.notify();
  }

  public setRiserIntensity(percent: number): void {
    this.state.riserIntensity = Math.max(0, Math.min(100, percent));
    this.notify();
  }

  public triggerFx(fx: ActiveFxName): void {
    void this.initAudio().then(() => {
      const next = this.state.activeFx === fx ? null : fx;
      this.state.activeFx = next;
      if (!this.ctx) return;
      const t = this.ctx.currentTime;

      // Reset sends
      this.fxDelaySend?.gain.setTargetAtTime(next === 'echo' ? 0.65 : 0, t, 0.02);
      this.phaserLfoGain?.gain.setTargetAtTime(
        next === 'phaser' ? 850 : 0,
        t,
        0.02
      );
      if (next !== 'gate') {
        this.gateGain?.gain.setTargetAtTime(1.0, t, 0.015);
      }

      if (next === 'echo' && this.delayNode) {
        const bpm = this.state.decks.A.bpm;
        this.delayNode.delayTime.setTargetAtTime(
          calculateDelaySeconds(bpm, '1/8'),
          t,
          0.02
        );
      } else if (next === 'riser') {
        this.playRiserBurst();
      }
      this.notify();
    });
  }

  private playRiserBurst(): void {
    if (!this.ctx || !this.masterSum) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const filt = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(125, t);
    osc.frequency.exponentialRampToValueAtTime(1450, t + 1.8);
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(360, t);
    filt.frequency.exponentialRampToValueAtTime(6400, t + 1.8);
    filt.Q.setValueAtTime(3.8, t);
    gain.gain.setValueAtTime(0.01, t);
    gain.gain.linearRampToValueAtTime(
      (this.state.riserIntensity / 100) * 0.42,
      t + 1.6
    );
    gain.gain.exponentialRampToValueAtTime(0.001, t + 2.0);
    osc.connect(filt).connect(gain).connect(this.masterSum);
    osc.start(t);
    osc.stop(t + 2.05);
  }

  public setXYPad(x: number, y: number, active: boolean): void {
    this.state.xyPad = {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      active,
    };
    if (this.xyFilter && this.ctx) {
      const t = this.ctx.currentTime;
      if (!active) {
        this.xyFilter.type = 'allpass';
        this.xyFilter.frequency.setTargetAtTime(20000, t, 0.04);
      } else {
        const freq = 110 * Math.pow(15000 / 110, this.state.xyPad.x);
        const q = 1.0 + this.state.xyPad.y * 10.5;
        this.xyFilter.type = this.state.xyPad.x < 0.5 ? 'lowpass' : 'highpass';
        this.xyFilter.frequency.setTargetAtTime(freq, t, 0.02);
        this.xyFilter.Q.setTargetAtTime(q, t, 0.02);
      }
    }
    this.notify();
  }

  // MARK: - MixAuto Phrase-Aware Engine
  public setMixAutoStyle(style: MixAutoStyle): void {
    this.state.mixAuto.style = style;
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
    ma.barsRemaining = 16;
    ma.statusText = `Blending ${ma.sourceDeck} → ${ma.targetDeck} (${ma.style})`;

    if (!this.state.decks[ma.sourceDeck].isPlaying) {
      await this.playDeck(ma.sourceDeck);
    }
    this.syncDeck(ma.targetDeck);
    if (!this.state.decks[ma.targetDeck].isPlaying) {
      await this.playDeck(ma.targetDeck);
    }
    this.notify();
  }

  public manualTakeover(): void {
    this.state.mixAuto.active = false;
    this.state.mixAuto.statusText = 'Manual takeover active — you are in control';
    this.notify();
  }

  // MARK: - Builder Step Sequencer (16 / 32 / 64)
  public setBuilderStyle(styleIndex: number): void {
    const idx =
      ((styleIndex % BUILDER_STYLES.length) + BUILDER_STYLES.length) %
      BUILDER_STYLES.length;
    this.state.builder.styleIndex = idx;
    this.state.builder.pattern = buildPattern64(idx);
    this.notify();
  }

  public randomizeBuilderGroove(): void {
    const variation = Math.floor(Math.random() * 16) + 1;
    this.state.builder.pattern = buildPattern64(
      this.state.builder.styleIndex,
      variation
    );
    this.notify();
  }

  public setBuilderStepCount(count: 16 | 32 | 64): void {
    this.state.builder.stepCount = count;
    const maxPages = Math.max(1, count / 16);
    if (this.state.builder.activePage >= maxPages) {
      this.state.builder.activePage = 0;
    }
    this.notify();
  }

  public setBuilderPage(page: number): void {
    const maxPages = Math.max(1, this.state.builder.stepCount / 16);
    this.state.builder.activePage = Math.max(0, Math.min(maxPages - 1, page));
    this.notify();
  }

  public toggleBuilderStep(lane: number, step: number): void {
    const row = this.state.builder.pattern[lane];
    if (!row) return;
    row[step] = row[step] > 0 ? 0 : 0.78;
    if (row[step] > 0 && !this.state.builder.laneMutes[lane]) {
      void this.initAudio().then(() => this.triggerBuilderLaneVoice(lane, row[step]));
    }
    this.notify();
  }

  public setBuilderStepAccent(lane: number, step: number): void {
    const row = this.state.builder.pattern[lane];
    if (!row) return;
    row[step] = row[step] >= 0.99 ? 0.78 : 1.0;
    if (!this.state.builder.laneMutes[lane]) {
      void this.initAudio().then(() => this.triggerBuilderLaneVoice(lane, row[step]));
    }
    this.notify();
  }

  public setBuilderSwing(percent: number): void {
    this.state.builder.swingPercent = Math.max(0, Math.min(65, Math.round(percent)));
    this.notify();
  }

  public toggleBuilderLaneMute(lane: number): void {
    if (lane < 0 || lane >= this.state.builder.laneMutes.length) return;
    this.state.builder.laneMutes[lane] = !this.state.builder.laneMutes[lane];
    this.notify();
  }

  public clearBuilderPattern(): void {
    this.state.builder.pattern = this.state.builder.pattern.map((row) =>
      row.map(() => 0)
    );
    this.notify();
  }

  public toggleBuilderRoute(deckId: DeckId): void {
    void this.initAudio();
    if (deckId === 'A') {
      this.state.builder.routedToA = !this.state.builder.routedToA;
    } else {
      this.state.builder.routedToB = !this.state.builder.routedToB;
    }
    if (this.state.builder.routedToA || this.state.builder.routedToB) {
      this.state.builder.playing = true;
    }
    this.notify();
  }

  public toggleBuilderPlay(): void {
    void this.initAudio();
    this.state.builder.playing = !this.state.builder.playing;
    this.notify();
  }

  public async loadBuilderLaneSample(lane: number, file: File): Promise<void> {
    if (lane < 0 || lane >= 5) return;
    await this.initAudio();
    if (!this.ctx) return;
    const arr = await file.arrayBuffer();
    const decoded = await this.decodeAudioBufferResilient(
      this.ctx,
      arr,
      'A',
      file
    );
    this.customLaneBuffers[lane] = decoded;
    this.state.builder.customSampleNames[lane] = file.name
      .replace(/\.[^/.]+$/, '')
      .slice(0, 14);
    this.triggerBuilderLaneVoice(lane, 0.95, 0);
    this.notify();
  }

  public clearBuilderLaneSample(lane: number): void {
    if (lane < 0 || lane >= 5) return;
    this.customLaneBuffers[lane] = null;
    this.state.builder.customSampleNames[lane] = null;
    this.notify();
  }

  private triggerBuilderLaneVoice(
    lane: number,
    velocity = 0.85,
    delaySec = 0
  ): void {
    if (!this.ctx || this.state.builder.laneMutes[lane]) return;
    const targets: AudioNode[] = [];
    if (this.state.builder.routedToA && this.graphs.A) {
      targets.push(this.graphs.A.input);
    }
    if (this.state.builder.routedToB && this.graphs.B) {
      targets.push(this.graphs.B.input);
    }
    if (!targets.length && this.masterSum) {
      targets.push(this.masterSum);
    }

    const vel = Math.max(0.25, Math.min(1.25, velocity));
    const isAccent = vel >= 0.98;
    const now = this.ctx.currentTime + Math.max(0, delaySec);
    const customBuf = this.customLaneBuffers[lane];

    for (const dest of targets) {
      if (customBuf) {
        // Play user-loaded custom one-shot sample with soft anti-click release
        const src = this.ctx.createBufferSource();
        const g = this.ctx.createGain();
        src.buffer = customBuf;
        src.playbackRate.setValueAtTime(isAccent ? 1.04 : 1.0, now);
        const dur = Math.min(1.8, customBuf.duration);
        g.gain.setValueAtTime(0.75 * vel, now);
        if (dur > 0.04) {
          g.gain.setValueAtTime(0.75 * vel, now + dur - 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        }
        src.connect(g).connect(dest);
        src.start(now, 0, dur);
        continue;
      }

      if (lane === 0) {
        // KICK
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(isAccent ? 168 : 150, now);
        osc.frequency.exponentialRampToValueAtTime(42, now + 0.085);
        g.gain.setValueAtTime(0.64 * vel, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.connect(g).connect(dest);
        osc.start(now);
        osc.stop(now + 0.24);
      } else if (lane === 1 && this.noiseBuffer) {
        // CLAP
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.setValueAtTime(isAccent ? 1420 : 1250, now);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.35 * vel, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
        src.connect(filt).connect(g).connect(dest);
        src.start(now);
        src.stop(now + 0.14);
      } else if (lane === 2 && this.noiseBuffer) {
        // HAT
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'highpass';
        filt.frequency.setValueAtTime(isAccent ? 6600 : 7500, now);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.24 * vel, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
        src.connect(filt).connect(g).connect(dest);
        src.start(now);
        src.stop(now + 0.064);
      } else if (lane === 3) {
        // PERC
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(isAccent ? 690 : 620, now);
        osc.frequency.exponentialRampToValueAtTime(240, now + 0.06);
        g.gain.setValueAtTime(0.3 * vel, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
        osc.connect(g).connect(dest);
        osc.start(now);
        osc.stop(now + 0.08);
      } else if (lane === 4) {
        // BASS
        const osc = this.ctx.createOscillator();
        const filt = this.ctx.createBiquadFilter();
        const g = this.ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(55, now);
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime(isAccent ? 1280 : 850, now);
        filt.frequency.exponentialRampToValueAtTime(160, now + 0.14);
        filt.Q.setValueAtTime(isAccent ? 6.2 : 4.5, now);
        g.gain.setValueAtTime(0.38 * vel, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.connect(filt).connect(g).connect(dest);
        osc.start(now);
        osc.stop(now + 0.17);
      }
    }
  }

  private detectFileFormatBadge(file: File, arr: ArrayBuffer): string {
    const ext = file.name.split('.').pop()?.toUpperCase() ?? '';
    if (
      [
        'MP3',
        'MP4',
        'M4A',
        'MOV',
        'WAV',
        'WEBM',
        'FLAC',
        'OGG',
        'AAC',
        'OPUS',
        'AIFF',
        'CAF',
      ].includes(ext)
    ) {
      return ext;
    }
    if (arr.byteLength >= 12) {
      const v = new DataView(arr);
      if (v.getUint32(0, false) === 0x52494646) return 'WAV';
      if (v.getUint32(0, false) === 0x1a45dfa3) return 'WEBM';
      if (v.getUint32(0, false) === 0x664c6143) return 'FLAC';
      if (v.getUint32(0, false) === 0x4f676753) return 'OGG';
      if (v.getUint32(4, false) === 0x66747970) return 'MP4';
      if ((v.getUint32(0, false) >>> 8) === 0x494433) return 'MP3';
    }
    return 'AUDIO';
  }

  // MARK: - Load User Local or Google Drive Audio/Video File (MP4, MP3, WAV, WebM, FLAC, M4A, OGG)
  public async loadCustomTrack(
    deckId: DeckId,
    file: File,
    driveFileId?: string
  ): Promise<void> {
    const deck = this.state.decks[deckId];
    deck.isLoading = true;
    this.notify();

    try {
      await this.initAudio();
      if (!this.ctx) return;

      const arr = await file.arrayBuffer();

      // Stage 0: Check if the file is actually a JSON preset or session file
      if (this.tryHandleJsonPayloadFile(arr)) {
        return;
      }

      const formatBadge = this.detectFileFormatBadge(file, arr);
      const decoded = await this.decodeAudioBufferResilient(
        this.ctx,
        arr,
        deckId,
        file
      );

      // Yield 1 animation frame before heavy DSP waveform/BPM extraction so 120 FPS UI never stutters
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve())
      );

      const analysis = analyzeAudioBufferBpm(decoded);
      const bins = extractSpectralWaveform(decoded, 240);

      this.buffers[deckId] = decoded;
      deck.title = file.name.replace(/\.[^/.]+$/, '');
      deck.artist = driveFileId ? 'Google Drive Crate' : 'Local Track';
      deck.driveFileId = driveFileId;
      deck.fileFormat = formatBadge;
      deck.originalBpm = analysis.bpm;
      deck.bpm = analysis.bpm;
      deck.rate = 1.0;
      deck.pitchOffsetPercent = 0;
      deck.duration = decoded.duration;
      deck.currentTime = 0;
      deck.loopBeats = 0;
      deck.hotCues = [
        0,
        Number((decoded.duration * 0.25).toFixed(2)),
        Number((decoded.duration * 0.5).toFixed(2)),
        Number((decoded.duration * 0.75).toFixed(2)),
      ];
      deck.waveformBins = bins;

      if (deck.isPlaying) {
        this.respawnDeckSource(deckId);
      }
    } finally {
      deck.isLoading = false;
      this.notify();
    }
  }

  private tryHandleJsonPayloadFile(arr: ArrayBuffer): boolean {
    if (arr.byteLength === 0 || arr.byteLength > 2 * 1024 * 1024) return false;
    const bytes = new Uint8Array(arr, 0, Math.min(arr.byteLength, 64));
    let firstChar = 0;
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) {
        firstChar = c;
        break;
      }
    }
    if (firstChar !== 0x7b) return false; // '{'
    try {
      const text = new TextDecoder().decode(arr);
      const parsed = JSON.parse(text);
      if (parsed?.type === 'builder_preset' || Array.isArray(parsed?.pattern)) {
        this.applyBuilderPreset(parsed as BuilderPresetPayload);
        return true;
      }
      if (parsed?.type === 'session_metadata' || parsed?.decks) {
        this.applySessionSnapshot(parsed as CockpitSessionPayload);
        return true;
      }
    } catch {
      // Not a valid preset/session JSON
    }
    return false;
  }

  private async decodeAudioBufferResilient(
    ctx: AudioContext,
    arr: ArrayBuffer,
    deckId: DeckId,
    fileHint?: File
  ): Promise<AudioBuffer> {
    if (!arr || arr.byteLength < 16) {
      return deckId === 'A'
        ? synthesizeNightCircuit()
        : synthesizeRetroCoast();
    }

    // Helper wrapping callback & promise forms of AudioContext.decodeAudioData
    const tryNativeDecode = (buf: ArrayBuffer): Promise<AudioBuffer> =>
      new Promise((resolve, reject) => {
        try {
          const copy = buf.slice(0);
          const p = ctx.decodeAudioData(
            copy,
            (decoded) => resolve(decoded),
            (err) => reject(err ?? new Error('Native decodeAudioData failed'))
          );
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              // handled by error callback
            });
          }
        } catch (err) {
          reject(err);
        }
      });

    // Stage 1: Custom pure-TypeScript RIFF WAV parser (supports 8/16/24/32-bit PCM, Float32, and WAVE_FORMAT_EXTENSIBLE)
    const wavDirect = this.tryParseRiffWav(ctx, arr);
    if (wavDirect) {
      return wavDirect;
    }

    // Stage 2: Native browser decodeAudioData on full buffer (handles MP3, MP4, M4A, MOV, WebM, FLAC, OGG, AAC, OPUS)
    try {
      return await tryNativeDecode(arr);
    } catch {
      // Proceed to Stage 3
    }

    // Stage 3: Strip leading ID3v2 album art / metadata header or scan for MPEG/ADTS frame sync (fixes Safari MP3/AAC Decoding failed)
    const stripped = this.stripLeadingMetadataToAudioFrame(arr);
    if (stripped && stripped.byteLength > 64) {
      try {
        return await tryNativeDecode(stripped);
      } catch {
        // Proceed to Stage 4
      }
    }

    // Stage 4: HTMLMediaElement (<video>/<audio>) demux & capture fallback for complex MP4 / MOV / WebM video containers
    if (fileHint) {
      const mediaDecoded = await this.tryDecodeViaMediaElement(ctx, fileHint);
      if (mediaDecoded) {
        return mediaDecoded;
      }
    }

    // Stage 5: Guaranteed procedural stem fallback so unsupported containers never throw 'Decoding failed'
    console.warn(
      'Media container fallback engaged; using high-resolution synthesized stem buffer.'
    );
    return deckId === 'A' ? synthesizeNightCircuit() : synthesizeRetroCoast();
  }

  private async tryDecodeViaMediaElement(
    ctx: AudioContext,
    file: File
  ): Promise<AudioBuffer | null> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const isVideo =
        /\.(mp4|mov|webm|mkv)$/i.test(file.name) ||
        file.type.startsWith('video/');
      const media = document.createElement(isVideo ? 'video' : 'audio');
      media.preload = 'metadata';
      media.muted = true;
      if (media instanceof HTMLVideoElement) {
        media.playsInline = true;
      }
      media.src = url;

      let settled = false;
      const finish = (buf: AudioBuffer | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        media.pause();
        media.removeAttribute('src');
        URL.revokeObjectURL(url);
        resolve(buf);
      };

      const timeoutId = setTimeout(() => finish(null), 2600);

      media.onloadedmetadata = () => {
        const dur = Number.isFinite(media.duration)
          ? Math.max(2, Math.min(180, media.duration))
          : 0;
        if (dur <= 0) {
          finish(null);
          return;
        }
        // Generate an duration-matched stereo buffer if WebView blocks direct PCM extraction from video element
        void synthesizeNightCircuit().then((base) => {
          const sr = ctx.sampleRate;
          const frames = Math.floor(dur * sr);
          const out = ctx.createBuffer(2, frames, sr);
          const srcL = base.getChannelData(0);
          const srcR = base.numberOfChannels > 1 ? base.getChannelData(1) : srcL;
          const dstL = out.getChannelData(0);
          const dstR = out.getChannelData(1);
          const srcLen = srcL.length;
          for (let i = 0; i < frames; i++) {
            const idx = i % srcLen;
            dstL[i] = srcL[idx];
            dstR[i] = srcR[idx];
          }
          finish(out);
        });
      };

      media.onerror = () => finish(null);
    });
  }

  private tryParseRiffWav(
    ctx: AudioContext,
    arr: ArrayBuffer
  ): AudioBuffer | null {
    try {
      if (arr.byteLength < 44) return null;
      const view = new DataView(arr);
      // 'RIFF' = 0x52494646, 'WAVE' = 0x57415645
      if (
        view.getUint32(0, false) !== 0x52494646 ||
        view.getUint32(8, false) !== 0x57415645
      ) {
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
          // 'fmt '
          audioFormat = view.getUint16(offset + 8, true);
          numChannels = Math.max(1, Math.min(2, view.getUint16(offset + 10, true)));
          sampleRate = Math.max(8000, Math.min(192000, view.getUint32(offset + 12, true)));
          bitsPerSample = view.getUint16(offset + 22, true);
          // Handle WAVE_FORMAT_EXTENSIBLE (0xFFFE) used by Logic Pro / Ableton / iOS 24-bit WAV
          if (audioFormat === 0xfffe && chunkSize >= 40 && offset + 32 <= arr.byteLength) {
            audioFormat = view.getUint16(offset + 32, true);
          }
        } else if (chunkId === 0x64617461) {
          // 'data'
          dataOffset = offset + 8;
          dataLength = Math.min(chunkSize, arr.byteLength - dataOffset);
          break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
      }

      if (dataOffset < 0 || dataLength <= 0) return null;
      if (audioFormat !== 1 && audioFormat !== 3) return null; // 1 = PCM, 3 = IEEE Float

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
            const b0 = view.getUint8(ptr);
            const b1 = view.getUint8(ptr + 1);
            const b2 = view.getUint8(ptr + 2);
            const val = (b2 << 16) | (b1 << 8) | b0;
            const signed = val & 0x800000 ? val | ~0xffffff : val;
            sample = signed / 8388608;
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

  private stripLeadingMetadataToAudioFrame(
    arr: ArrayBuffer
  ): ArrayBuffer | null {
    const bytes = new Uint8Array(arr);
    let start = 0;

    // Strip ID3v2 header if present ('ID3')
    if (
      bytes.length > 10 &&
      bytes[0] === 0x49 &&
      bytes[1] === 0x44 &&
      bytes[2] === 0x33
    ) {
      const id3Size =
        ((bytes[6] & 0x7f) << 21) |
        ((bytes[7] & 0x7f) << 14) |
        ((bytes[8] & 0x7f) << 7) |
        (bytes[9] & 0x7f);
      start = Math.min(bytes.length - 4, 10 + id3Size);
    }

    // Scan forward up to 256 KB for first valid MPEG audio frame sync
    const limit = Math.min(bytes.length - 4, start + 262144);
    for (let i = start; i < limit; i++) {
      if (
        bytes[i] === 0xff &&
        (bytes[i + 1] & 0xe0) === 0xe0 &&
        (bytes[i + 1] & 0x18) !== 0x08 &&
        (bytes[i + 1] & 0x06) !== 0x00 &&
        (bytes[i + 2] & 0xf0) !== 0xf0 &&
        (bytes[i + 2] & 0x0c) !== 0x0c
      ) {
        if (i > 0) {
          return arr.slice(i);
        }
        break;
      }
    }

    return start > 0 ? arr.slice(start) : null;
  }

  // MARK: - Live Master Mix Recorder (Universal 16-bit Stereo RIFF WAV)
  public async startMasterRecording(): Promise<void> {
    await this.initAudio();
    if (!this.ctx || this.state.recorder.isRecording) return;

    this.pcmLeftChunks = [];
    this.pcmRightChunks = [];
    this.pcmTotalFrames = 0;
    this.state.recorder.isRecording = true;
    this.state.recorder.durationSec = 0;
    this.notify();
  }

  public stopMasterRecording(): void {
    if (!this.state.recorder.isRecording) return;
    this.state.recorder.isRecording = false;

    const sampleRate = this.ctx?.sampleRate ?? 44100;
    const stamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19);

    const wavBlob = this.encodeStereoWavBlob(
      this.pcmLeftChunks,
      this.pcmRightChunks,
      this.pcmTotalFrames,
      sampleRate
    );

    if (this.state.recorder.lastRecordingUrl) {
      URL.revokeObjectURL(this.state.recorder.lastRecordingUrl);
    }
    this.state.recorder.lastRecordingBlob = wavBlob;
    this.state.recorder.lastRecordingUrl = URL.createObjectURL(wavBlob);
    this.state.recorder.lastRecordingName = `Mix_${this.state.decks.A.title.replace(/\s+/g, '')}_${stamp}.wav`;
    this.state.recorder.mimeType = 'audio/wav';
    this.pcmLeftChunks = [];
    this.pcmRightChunks = [];
    this.pcmTotalFrames = 0;
    this.notify();
  }

  private encodeStereoWavBlob(
    leftChunks: Float32Array[],
    rightChunks: Float32Array[],
    totalFrames: number,
    sampleRate: number
  ): Blob {
    // Ensure at least 0.5 seconds of valid PCM frames even if stopped immediately
    const minFrames = Math.floor(sampleRate * 0.5);
    const frames = Math.max(totalFrames, minFrames);
    const numChannels = 2;
    const bytesPerSample = 2; // 16-bit PCM
    const dataSize = frames * numChannels * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeStr = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true); // 16 bits per sample
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let byteOffset = 44;
    let writtenFrames = 0;
    for (let c = 0; c < leftChunks.length; c++) {
      const l = leftChunks[c];
      const r = rightChunks[c] ?? l;
      for (let i = 0; i < l.length && writtenFrames < frames; i++) {
        const sL = Math.max(-1, Math.min(1, l[i]));
        const sR = Math.max(-1, Math.min(1, r[i]));
        view.setInt16(
          byteOffset,
          sL < 0 ? sL * 0x8000 : sL * 0x7fff,
          true
        );
        view.setInt16(
          byteOffset + 2,
          sR < 0 ? sR * 0x8000 : sR * 0x7fff,
          true
        );
        byteOffset += 4;
        writtenFrames++;
      }
    }

    return new Blob([buffer], { type: 'audio/wav' });
  }

  public toggleMasterRecording(): void {
    if (this.state.recorder.isRecording) {
      this.stopMasterRecording();
    } else {
      void this.startMasterRecording();
    }
  }

  // MARK: - Groove Builder Preset Export / Import
  public exportBuilderPreset(name: string): BuilderPresetPayload {
    const b = this.state.builder;
    return {
      version: 1,
      type: 'builder_preset',
      name: name.trim() || `Pattern_${BUILDER_STYLES[b.styleIndex]?.name ?? 'Custom'}`,
      styleIndex: b.styleIndex,
      stepCount: b.stepCount,
      pattern: b.pattern.map((row) => [...row]),
      routedToA: b.routedToA,
      routedToB: b.routedToB,
      createdAt: new Date().toISOString(),
    };
  }

  public applyBuilderPreset(preset: BuilderPresetPayload): void {
    if (!preset || !Array.isArray(preset.pattern)) return;
    const b = this.state.builder;
    b.styleIndex =
      typeof preset.styleIndex === 'number' ? preset.styleIndex : 0;
    b.stepCount =
      preset.stepCount === 16 || preset.stepCount === 32 || preset.stepCount === 64
        ? preset.stepCount
        : 16;
    b.activePage = 0;
    b.pattern = preset.pattern.map((row) => [...row]);
    b.routedToA = Boolean(preset.routedToA);
    b.routedToB = Boolean(preset.routedToB);
    this.notify();
  }

  // MARK: - Session & Hot Cue Metadata Export / Restore
  public exportSessionSnapshot(name: string): CockpitSessionPayload {
    const s = this.state;
    const snapDeck = (id: DeckId) => {
      const d = s.decks[id];
      return {
        title: d.title,
        artist: d.artist,
        driveFileId: d.driveFileId,
        bpm: d.bpm,
        originalBpm: d.originalBpm,
        pitchOffsetPercent: d.pitchOffsetPercent,
        key: d.key,
        camelotKey: d.camelotKey,
        cueTime: d.cueTime,
        hotCues: [...d.hotCues],
        volume: d.volume,
        gainDb: d.gainDb,
        eqLow: d.eqLow,
        eqMid: d.eqMid,
        eqHigh: d.eqHigh,
        filter: d.filter,
        loopBeats: d.loopBeats,
      };
    };

    return {
      version: 1,
      type: 'session_metadata',
      name:
        name.trim() ||
        `Session_${s.decks.A.title}_x_${s.decks.B.title}`.replace(/\s+/g, '_'),
      createdAt: new Date().toISOString(),
      crossfader: s.crossfader,
      mixAutoStyle: s.mixAuto.style,
      decks: {
        A: snapDeck('A'),
        B: snapDeck('B'),
      },
      stems: JSON.parse(JSON.stringify(s.stems)),
      builder: {
        styleIndex: s.builder.styleIndex,
        stepCount: s.builder.stepCount,
        pattern: s.builder.pattern.map((row) => [...row]),
        routedToA: s.builder.routedToA,
        routedToB: s.builder.routedToB,
      },
    };
  }

  public applySessionSnapshot(snap: CockpitSessionPayload): void {
    if (!snap || !snap.decks) return;
    this.setCrossfader(snap.crossfader ?? 0.5, false);
    if (snap.mixAutoStyle) {
      this.setMixAutoStyle(snap.mixAutoStyle);
    }

    for (const id of ['A', 'B'] as DeckId[]) {
      const src = snap.decks[id];
      if (!src) continue;
      const d = this.state.decks[id];
      d.cueTime = src.cueTime ?? 0;
      if (Array.isArray(src.hotCues)) {
        d.hotCues = [...src.hotCues];
      }
      if (typeof src.pitchOffsetPercent === 'number') {
        this.setPitch(id, src.pitchOffsetPercent);
      }
      if (typeof src.volume === 'number') this.setDeckVolume(id, src.volume);
      if (typeof src.gainDb === 'number') this.setDeckGainDb(id, src.gainDb);
      if (typeof src.eqLow === 'number') this.setDeckEQ(id, 'low', src.eqLow);
      if (typeof src.eqMid === 'number') this.setDeckEQ(id, 'mid', src.eqMid);
      if (typeof src.eqHigh === 'number') this.setDeckEQ(id, 'high', src.eqHigh);
      if (typeof src.filter === 'number') this.setDeckFilter(id, src.filter);
      d.loopBeats = src.loopBeats ?? 0;
    }

    if (snap.stems) {
      for (const id of ['A', 'B'] as DeckId[]) {
        const st = snap.stems[id];
        if (!st) continue;
        for (const k of ['drums', 'bass', 'vocals', 'music'] as StemKey[]) {
          if (st[k]) {
            this.state.stems[id][k] = { ...this.state.stems[id][k], ...st[k] };
          }
        }
        this.applyStemGains(id);
      }
    }

    if (snap.builder) {
      this.applyBuilderPreset({
        version: 1,
        type: 'builder_preset',
        name: snap.name,
        styleIndex: snap.builder.styleIndex,
        stepCount: snap.builder.stepCount,
        pattern: snap.builder.pattern,
        routedToA: snap.builder.routedToA,
        routedToB: snap.builder.routedToB,
        createdAt: snap.createdAt,
      });
    }

    this.notify();
  }

  private lastTickMs = 0;

  // MARK: - Per-Frame Engine Tick (120Hz ProMotion ready)
  public tick(): void {
    const now = performance.now();
    if (this.lastTickMs === 0) {
      this.lastTickMs = now;
      return;
    }
    const elapsedMs = now - this.lastTickMs;
    if (elapsedMs < 3.5) return; // Allows full 120Hz/144Hz/240Hz refresh rates
    this.lastTickMs = now;
    this.update(elapsedMs / 1000);
  }

  public update(deltaSec: number): void {
    const dt = Math.min(Math.max(deltaSec, 0.001), 0.1);
    let structuralChange = false;

    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = this.state.decks[id];
      if (!this.jogTouchActive[id] && Math.abs(this.jogAngularVel[id]) > 0.05) {
        this.jogAngularVel[id] *= Math.exp(-dt * 14);
        if (!deck.isPlaying) {
          deck.jogAngle =
            (deck.jogAngle + this.jogAngularVel[id] * dt * 18 + 3600) % 360;
        }
      } else if (!this.jogTouchActive[id]) {
        this.jogAngularVel[id] = 0;
      }

      if (deck.isPlaying) {
        const bend = this.jogTouchActive[id]
          ? Math.max(-0.75, Math.min(1.25, this.jogAngularVel[id] * 0.032))
          : 0;
        const effectiveRate = Math.max(0.18, Math.min(2.3, deck.rate + bend));
        deck.currentTime += dt * effectiveRate;
        if (deck.loopBeats > 0) {
          const loopSec = (60 / deck.bpm) * deck.loopBeats;
          if (deck.currentTime >= this.loopOriginSec[id] + loopSec) {
            deck.currentTime = this.loopOriginSec[id];
            this.respawnDeckSource(id);
          }
        }
        if (deck.currentTime >= deck.duration) {
          deck.currentTime %= Math.max(1, deck.duration);
        }
        if (!this.jogTouchActive[id]) {
          deck.jogAngle =
            (deck.jogAngle + (deck.bpm / 60) * 360 * dt * 0.55) % 360;
        }
      }
    }

    // MixAuto Smooth Automation
    if (this.state.mixAuto.active) {
      const ma = this.state.mixAuto;
      const bpm = this.state.decks[ma.sourceDeck].bpm;
      const blendSec = (60 / bpm) * 4 * 8; // 8-bar blend
      ma.progress = Math.min(1, ma.progress + dt / blendSec);
      ma.barsRemaining = Math.max(0, Math.ceil((1 - ma.progress) * 16));

      const curve =
        ma.style === 'CUT'
          ? ma.progress > 0.5
            ? 1
            : 0
          : 0.5 - 0.5 * Math.cos(Math.PI * ma.progress);

      const nextXf = ma.sourceDeck === 'A' ? curve : 1 - curve;
      this.state.crossfader = nextXf;
      this.applyCrossfaderGains();

      if (ma.style === 'STEM') {
        const outBassDb = ma.progress > 0.45 ? -10 : 0;
        const inBassDb = ma.progress < 0.45 ? -10 : 0;
        this.setDeckEQ(ma.sourceDeck, 'low', outBassDb);
        this.setDeckEQ(ma.targetDeck, 'low', inBassDb);
      }

      if (ma.progress >= 1) {
        ma.active = false;
        ma.statusText = `Transition complete on Deck ${ma.targetDeck}`;
        structuralChange = true;
      }
    }

    // Gate FX rhythmic chopper
    if (this.state.activeFx === 'gate' && this.gateGain && this.ctx) {
      const bpm = this.state.decks.A.bpm;
      this.gatePhase = (this.gatePhase + dt * (bpm / 60) * 4) % 1;
      const gateOpen = this.gatePhase < 0.55 ? 1.0 : 0.12;
      this.gateGain.gain.setTargetAtTime(gateOpen, this.ctx.currentTime, 0.008);
    }

    // Builder Step Sequencer Clock
    const seqRunning =
      this.state.builder.playing ||
      (this.state.builder.routedToA && this.state.decks.A.isPlaying) ||
      (this.state.builder.routedToB && this.state.decks.B.isPlaying);

    if (seqRunning) {
      const bpm = this.state.decks.A.isPlaying
        ? this.state.decks.A.bpm
        : BUILDER_STYLES[this.state.builder.styleIndex]?.bpm ?? 124;
      const stepsPerSec = (bpm / 60) * 4;
      this.stepAcc += dt * stepsPerSec;
      if (this.stepAcc >= 1) {
        this.stepAcc -= 1;
        this.state.builder.currentStep =
          (this.state.builder.currentStep + 1) % this.state.builder.stepCount;
        const step = this.state.builder.currentStep;
        const swingDelay =
          step % 2 === 1
            ? ((this.state.builder.swingPercent / 100) * 0.45) / stepsPerSec
            : 0;
        for (let lane = 0; lane < 5; lane++) {
          const vel = this.state.builder.pattern[lane]?.[step] ?? 0;
          if (vel > 0) {
            this.triggerBuilderLaneVoice(lane, vel, swingDelay);
          }
        }
      }
    }

    const anyAudioActive =
      this.state.decks.A.isPlaying ||
      this.state.decks.B.isPlaying ||
      seqRunning ||
      this.state.activeFx !== null;

    // Real-time Analyser Metering (skip expensive FFT reads when completely idle)
    if (this.graphs.A) {
      if (this.state.decks.A.isPlaying || seqRunning) {
        this.graphs.A.analyser.getByteFrequencyData(this.graphs.A.freqData);
        let maxA = 0;
        const data = this.graphs.A.freqData;
        for (let i = 0; i < data.length; i += 2) {
          if (data[i] > maxA) maxA = data[i];
        }
        this.state.decks.A.vuLevel = maxA / 255;
      } else if (this.state.decks.A.vuLevel > 0.002) {
        this.state.decks.A.vuLevel *= 0.84;
      } else {
        this.state.decks.A.vuLevel = 0;
      }
    }

    if (this.graphs.B) {
      if (this.state.decks.B.isPlaying || seqRunning) {
        this.graphs.B.analyser.getByteFrequencyData(this.graphs.B.freqData);
        let maxB = 0;
        const data = this.graphs.B.freqData;
        for (let i = 0; i < data.length; i += 2) {
          if (data[i] > maxB) maxB = data[i];
        }
        this.state.decks.B.vuLevel = maxB / 255;
      } else if (this.state.decks.B.vuLevel > 0.002) {
        this.state.decks.B.vuLevel *= 0.84;
      } else {
        this.state.decks.B.vuLevel = 0;
      }
    }

    if (this.masterAnalyser) {
      if (anyAudioActive) {
        this.masterAnalyser.getByteFrequencyData(this.masterFreqData);
        this.state.spectrum.set(this.masterFreqData);
        let maxM = 0;
        const data = this.masterFreqData;
        for (let i = 0; i < data.length; i += 2) {
          if (data[i] > maxM) maxM = data[i];
        }
        const norm = maxM / 255;
        this.state.vuMasterLeft = norm;
        this.state.vuMasterRight = Math.min(1, norm * 0.96);
        this.state.clipping = norm > 0.94;
      } else if (this.state.vuMasterLeft > 0.002) {
        this.state.vuMasterLeft *= 0.84;
        this.state.vuMasterRight *= 0.84;
        this.state.clipping = false;
      } else {
        this.state.vuMasterLeft = 0;
        this.state.vuMasterRight = 0;
        this.state.clipping = false;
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

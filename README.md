 iOS-APP prod. by ARTSSOFFS “eDJmixSound”

# Beatwave Pro — Spectral Cockpit (ARTSS DJ CREATOR)

Production-grade iPad Pro & iPhone DJ Performance Workstation, 8-Lane Step Sequencer, 4-Stem Isolator, XY FX Pad, and Cloud Crate built with zero-allocation Web Audio DSP and a 120Hz ProMotion rendering loop.

## Core Architecture

- **`src/audio/SpectralCockpitEngine.ts`**: Low-latency Web Audio API DSP graph featuring dual decks (A/B), 3-band EQ (`-12 dB` to `+12 dB`) + kill switches, bipolar HPF/LPF resonant filter, 4-band stem isolator (`VOCALS`, `DRUMS`, `BASS`, `INSTR`), 9 XY pad effects (`REVERB`, `ECHO`, `FILTER`, `SWEEP`, `CRUSH`, `GATE`, `FLANGER`, `STUTTER`, `TAPE STOP`), look-ahead groove sequencer scheduler, and 24-bit IEEE PCM WAV master bus recorder.
- **`src/audio/grooveBuilder.ts`**: Pure deterministic DSP math helpers, 8-lane step sequencer (`KICK`, `SNARE`, `HIHAT`, `CLAP`, `PERC`, `BASS`, `SYNTH`, `FX`), 5 electronic genre templates, and 3-band spectral waveform analysis.
- **`src/ui/SpectralCockpitUI.ts`**: 8-view hardware console (`DECKS`, `FLOW`, `MIXER`, `FX PAD`, `STEMS`, `GROOVE`, `AUTOMIX`, `CRATE`) running an O(1) DOM-cached, zero-GC 120Hz rendering loop with CDJ-3000 beatgrid and hot-cue visualization.
- **`src/services/googleDriveService.ts`**: Firebase Google OAuth + Google Drive REST API v3 service for cloud track sync, pattern presets, session snapshots, and master mix uploads.

## Universal Media Decoder

Supports local device file loading (`+ FILE` or drag-and-drop) across:
- **Audio**: `MP3`, `WAV` (8/16/24/32-bit PCM, float32, and `WAVE_FORMAT_EXTENSIBLE`), `FLAC`, `OGG`, `AAC`, `M4A`, `OPUS`, `AIFF`, `CAF`
- **Video containers (audio track extraction)**: `MP4`, `MOV`, `WebM`
- **Presets & Sessions**: `.pattern.json`, `.session.json`

## Pro Keyboard Shortcuts

- `Space` / `Shift + Space`: Play / Pause Deck A / Deck B
- `Q` / `W`: Trigger Cue on Deck A / Deck B
- `S` / `D`: BPM Sync Deck A / Deck B
- `1`–`4` (`Shift + 1`–`4`): Trigger / Set Hot Cues 1–4 on Deck A (or Deck B)
- `←` / `→`: Nudge Crossfader toward Deck A / Deck B
- `Esc`: Close active modal or blur input

## Development & Build

```bash
npm install
npm run dev      # Starts dev server on 0.0.0.0:3000
npm run lint     # TypeScript typecheck (tsc --noEmit)
npm run build    # Production bundle in dist/
```

## iOS IPA release

Run **Build iOS IPA** from the `main` branch in GitHub Actions. The workflow
validates and builds the latest web bundle, syncs the Capacitor iOS project, and
publishes an unsigned IPA as both an Actions artifact and a versioned GitHub
Release. Sign the IPA with an Apple Developer certificate before installing it
on a device.

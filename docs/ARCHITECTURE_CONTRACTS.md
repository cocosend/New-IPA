# ARTSS DJ CREATOR — Architecture Contracts & Modernization Manifest

Status: **Canonical (Step 1 of 15)**  
Target Runtime: **iOS 16–27 WKWebView (Capacitor 8.5+/9.2 SPM) & Desktop Web (Pure Strict TypeScript + Vite + Web Audio API + Canvas 2D)**  
UI Aesthetic: **Ultra-Minimalist Obsidian Hardware (`#0A0A0C`)**

---

## 1. Core Architectural Invariants (Non-Negotiable)

### 1.1 Single Shared `AudioContext`
- Strictly **1** live `AudioContext` instance across the entire application lifecycle.
- Guards against iOS Safari / WebKit hard limit of 4 concurrent `AudioContext` instances and prevents cross-context `InvalidAccessError` node graphs.
- Context state transitions (`idle`, `suspended`, `running`, `interrupted`, `closed`, `error`) are mediated through a single engine owner; UI never mutates `AudioNode` instances directly.

### 1.2 Memory Protocol: Release-Before-Decode & Pinned Phrase Pool Cap
- Heavy club WAV files (`100–150 MB` PCM) must follow a strict **Release-Before-Decode** lifecycle:
  1. Acquire exclusive `decodeLock` mutex (no parallel multi-deck decoding spikes).
  2. Explicitly release outgoing `AudioBufferSourceNode` (`stop()`, `disconnect()`, `src.buffer = null`, `src.onended = null`) and evict unused `AudioBuffer` references before allocating the next decoded buffer.
- Memory pressure tiers track estimated Jetsam headroom: `nominal`, `conservative_50`, `strict_65` (JIT drop threshold on iOS WebKit), and `critical_85`.
- Hard cap for user-pinned phrases across decks: **`MAX_PINNED_POOL_BYTES = 32 * 1024 * 1024` (32 MiB)**.

### 1.3 Native Media Storage (`Directory.Data`, Zero Base64)
- All persisted native media (tracks, artwork, custom jog skins, pinned audio clips) lives in Capacitor `Directory.Data` referenced strictly by **relative paths** (`RelativeMediaPath`), never absolute `file://` or `capacitor://` URIs (which break across iOS container UUID rotations on app update).
- Binary reads on iOS use streaming URL fetch via `fetch(Capacitor.convertFileSrc(uri))` or dedicated zero-Base64 `WKURLSchemeHandler` (`artss-crate://`) — **0** `Filesystem.readFile` Base64 round-trips for audio or images.
- IndexedDB is treated strictly as an ephemeral web cache / metadata index, never as the authoritative store on iOS due to WebKit 7-day / storage-pressure eviction.

### 1.4 Unified 3-Band Cascading True LR4 Isolator (No Pseudo-Stems)
- Replaces legacy shelving EQ and 4-band pseudo-stems with a phase-coherent **3-Band Linkwitz-Riley 4th-Order (LR4, 24 dB/oct) Isolator** per deck:
  - Crossover frequencies: **250 Hz (Low/Mid)** and **2800 Hz (Mid/High)**.
  - **2nd-order All-Pass phase alignment** on the Low band so `Low + Mid + High` sums flat with zero comb-filtering dip.
  - Strictly **13 nodes per deck** in the isolator graph.
- **Forbidden:** Passing linear `Q = 0.7071` to Web Audio `BiquadFilterNode` `lowpass`/`highpass` (Web Audio interprets `Q` in dB for LP/HP!). Must use `IIRFilterNode` or **`Q = -3.010299956639812 dB`** (`-3.0103 dB`, Butterworth `-3 dB` corner).

### 1.5 Click-Free EQ Kill / Mute
- Zero direct `.value = ...` writes on live `AudioParam` nodes.
- All EQ Kill / Mute transitions use `cancelAndHoldAtTime` (with safe WebKit fallback via `cancelAndHoldParam`) followed by an **8–12 ms half-cosine ramp** (`setValueCurveAtTime` / micro-ramp).
- High-frequency click energy above `2 kHz` during kill/unmute must stay strictly **`< -75 dBFS`**.

### 1.6 Zero-Latency Live Master Bus
- Live master bus architecture: **Pre-Gain `0.5` -> `WaveShaperNode` soft clipper** with **knee `0.80`**, **hard ceiling `0.98`**, and **`oversample: 'none'`** by default on mobile/live path.
- **Strictly NO `DynamicsCompressorNode`** on the live master path (eliminates Chromium/WebKit 6 ms internal lookahead latency and pumping artifacts).

### 1.7 Client-Side MIR DSP & 4 Zero-Copy Auto-Phrase Pads
- All MIR analysis executes off-main-thread inside a dedicated Web Worker:
  - Downsampled **11,025 Hz Mid/Side** signal representation.
  - **Foote Gaussian Checkerboard Novelty** + **centered Chroma Self-Similarity Matrix (SSM)** + **4 Hz syllabic vocal modulation energy**.
- Produces **4 strictly non-overlapping DJ archetypes** mapped to the 4 phrase pads:
  1. `vocal` -> **`ВОКАЛ`**
  2. `hook` -> **`ХУК`**
  3. `riser` -> **`РАЗГОН`**
  4. `groove` -> **`ГРУВ`**
- Playback runs **Zero-Copy** directly over the active deck's `AudioBuffer` (no duplicated PCM buffer copies unless explicitly pinned under `MAX_PINNED_POOL_BYTES`):
  - Protective **110 Hz HPF (24 dB/oct)** on phrase overlay bus to prevent sub-bass mud.
  - Automatic **Auto-Ducking** against the main deck bed.
  - **"A Tale of Two Clocks"** quantizer (`25 ms` lookahead tick / `100 ms` scheduling horizon + **`30 ms` Late-Tap Grace** window).

### 1.8 Canvas 2D Graphics, Jog Skins & WCAG 2.1 AA Contrast
- Strict **Canvas 2D** rendering pipeline (no WebGL context resize churn on iOS):
  - `OffscreenCanvas` inside dedicated Worker gated by a 3-step capability probe, with automatic main-thread Canvas 2D fallback.
  - Mandatory `ImageBitmap.close()` on every replacement, tier drop, unload, and `dispose()`.
- Preserves built-in dual silk **`CREATOR_PRINT`** jog skin and extends cleanly for custom user photos and future direct skin packs (`JogSkinPackManifest`).
- Dynamic theme accent extraction enforces **WCAG 2.1 AA contrast clamping (`>= 4.5:1`)** against base `#0A0A0C` with neutral fallback when saturation/luminance cannot satisfy contrast.

### 1.9 Ultra-Minimalist UI & Russian Release Markers
- Strict obsidian dark base **`#0A0A0C`** (zero multi-color dev themes or light chassis shells).
- Strictly **2 bottom tabs** in the finalized UI: **`EQ`** (True-Kill LOW/MID/HIGH) and **`ФРАЗЫ`** (4 zero-copy auto-phrase pads).
- Retains core Russian release markers verified by CI and invariants: **`CREATOR_PRINT`**, **`ВОЛНА`**, **`АВТО`**, **`КЛУБ`**, **`ФЛОУ`**, **`ВЫХОД`**.

### 1.10 Full Native iOS Service Worker Isolation
- Native iOS `.ipa` bundles serve all assets locally from `App.app/public/` over `capacitor://localhost`.
- Native runtime (`Capacitor.isNativePlatform() === true` or `location.protocol === 'capacitor:'`) never registers a Service Worker and proactively unregisters stale registrations + Workbox precache buckets.
- Production iOS build flag (`CAPACITOR_IOS_BUILD=1` or `DISABLE_PWA=1`) disables `VitePWA` completely so `sw.js`, `workbox-*.js`, and `registerSW.js` are never emitted into the iOS bundle.

---

## 2. REPO DEPRECATION MAP (Verified Current Repository Audit)

> **Step 1 Rule:** No legacy modules are deleted in Step 1 so all 17 existing invariant suites remain green. Exact removal/replacement targets are mapped below for Steps 4, 5, 10, and 13.

### 2.1 Audio Engine, EQ, Decks & Master Bus (Refactor/Replace in Steps 2–5)
- `src/audio/AudioCore.ts` — Singleton `AudioContext` owner, deck/master/FX graph builder, Watchdog recovery.
- `src/audio/DeckAudioChannel.ts` — Deck playback, current LR4 isolator, bipolar filter, legacy 4-band `stemBandGains` (remove Stems nodes in Step 4).
- `src/audio/MasterBusChain.ts` — Current master bus (`MasterBusDspCore` worklet + fallback `DynamicsCompressorNode` — replace live master with Zero-Latency Pre-Gain 0.5 + WaveShaper 0.80/0.98 in Step 5).
- `src/audio/DjReleaseEngine.ts` — Facade connecting `AudioCore`, `AutoMixDirector`, `WavBufferPool`, and UI snapshot bridge.
- `src/audio/dsp/lr4IsolatorDsp.ts` — LR4 24 dB/oct isolator math and `WEBAUDIO_BUTTERWORTH_Q_DB` constant.
- `src/audio/dsp/masterBusDsp.ts` — Legacy bus compressor/limiter DSP core.
- `src/audio/dsp/audioParamRamp.ts` — Click-free `AudioParam` ramp helpers (`initParamSafe`, `rampParamTarget`, `cancelAndHoldParam`).
- `src/audio/worklets/masterDsp.worklet.ts` — AudioWorklet master bus & quantum heartbeat emitter.
- `src/audio/WavBufferPool.ts` — Current LRU decoded `AudioBuffer` pool (upgrade to Release-Before-Decode + `decodeLock` + 32 MB pinned pool in Step 2).
- `src/audio/LookaheadScheduler.ts` — Lookahead audio clock scheduler (align with 25 ms / 100 ms + 30 ms Late-Tap Grace in Step 7).

### 2.2 Stems Tab & Pseudo-Stems DSP (Remove in Step 4 & Step 10)
- `src/audio/DeckAudioChannel.ts` — `STEM_NAMES`, `stemBandGains`, `setStemGain`, `applyStemsState` (pseudo-stem EQ split).
- `src/audio/DjReleaseEngine.ts` — `STEM_NAMES`, `setDeckStemGain()`, `toggleDeckStemMute()`, `toggleDeckStemSolo()`.
- `src/types.ts` — `StemName`, `DeckStemChannelState`, `DeckStemsState`.
- `src/ui/DjReleaseUI.ts` — `STEM_DEFS`, `MobileTab` `'STEMS'`, `DesktopCenterTab` `'STEMS'`, `stemDeck`, `stemDeckBtns`, Stems panel markup & handlers.
- `src/services/midiService.ts` — Stem MIDI target bindings.

### 2.3 Echo Out & Vinyl Brake Tab / Macros / FX Rack (Remove in Step 4 & Step 10)
- `src/audio/FxSendRack.ts` — Performance FX sends (`echo`, `riser`, `phaser`, `gate`, `flanger`, `crush`) and `echo_out` wash.
- `src/audio/DjReleaseEngine.ts` — `triggerVinylBrake()`, `toggleTransitionMacro()`, `'echo_out'`, `'vinyl_brake'` branches.
- `src/types.ts` — `TransitionMacroId`, `ActiveFxName`.
- `src/ui/DjReleaseUI.ts` — `TRANSITION_MACROS`, `FX_ITEMS`, `deskMacroPads`, `mobMacroPads`, `fxXyRenderer`, `DesktopCenterTab` `'FX'`, macro button markup & event handlers.
- `src/index.css` — `.sc-macro-pad.is-echo_out`, `.sc-macro-pad.is-vinyl_brake`, FX XY pad styling.

### 2.4 Colored Dev Themes / Light & Neon Chassis Skins (Remove in Step 10 & Step 13)
- `src/ui/jogPlatterEngine.ts` — `HardwareSkinId` (10 themes: `spectral-dark`, `carbon-dark`, `pure-white`, `titanium-silver`, `tokyo-cyber`, `miami-sunset`, `acid-emerald`, `crimson-ruby`, `aurora-prism`, `arctic-cobalt`), `JogCoverStyle`, `HARDWARE_SKINS`, `loadSavedSkin()`, `saveSkin()`, `getSkinSpec()`.
- `src/index.css` — Multi-theme CSS blocks `[data-skin="pure-white"]`, `[data-skin="titanium-silver"]`, `[data-skin="tokyo-cyber"]`, `[data-skin="miami-sunset"]`, `[data-skin="acid-emerald"]`, `[data-skin="crimson-ruby"]`, `[data-skin="aurora-prism"]`, `[data-skin="arctic-cobalt"]`, `[data-skin="carbon-dark"]` and light-theme overrides.
- `src/ui/DjReleaseUI.ts` — `skinId`, `skin`, `applySkinTheme()`, chassis theme selector grid inside `setupTab === 'skins'`.
- `index.html` — Legacy `data-skin="spectral-dark"` attribute (lock to `#0A0A0C` obsidian base during Step 10/13).

### 2.5 Track Analysis, Beatgrid, Drops & Hooks / MIR (Upgrade in Steps 6–8)
- `src/audio/dsp/trackAnalysisCore.ts` — Layer 2 offline DSP analysis (Foote novelty, 1-bar SSM, `vocalMidDensity`, chromagram, beatgrid, LUFS).
- `src/workers/analysis.worker.ts` — Dedicated MIR Web Worker (`analyze-pcm`).
- `src/services/AnalysisWorkerClient.ts` — Worker client, downsampling to 11,025 Hz, IndexedDB cache coordinator.
- `src/storage/AnalysisCacheDB.ts` — IndexedDB analysis metadata cache (supplement/replace with native `Directory.Data` persistence on iOS in Step 2).
- `src/automix/AutoHookSuggester.ts` — Existing deterministic 4-bar Smart Hook extractor (`extractSmartHooks`, `VOX`/`HOOK`/`DROP`/`BREAK` — evolve into 4-archetype `ВОКАЛ`/`ХУК`/`РАЗГОН`/`ГРУВ` MIR phrase engine in Steps 6–7).
- `src/automix/PhraseCuePlanner.ts` — Phrase boundary & runway planner.

### 2.6 Main UI, Bottom Tabs, Skins & Entry Shell (Consolidate in Steps 9–13)
- `index.html` — Root HTML shell (`#app`, viewport-fit=cover, `#0A0A0C` dark boot background).
- `src/index.ts` — Entry bootstrap mounting `DjReleaseEngine` + `DjReleaseUI` (single root shell).
- `src/ui/DjReleaseUI.ts` — Monolithic 5700-line UI controller (currently hosts 4 mobile tabs `DECKS | MIX | STEMS | AUTO` and 4 desktop center tabs `MIX | STEMS | FX | AUTO` — streamline to ultra-minimalist 2 bottom tabs `EQ` + `ФРАЗЫ` while preserving `CREATOR_PRINT`, `ВОЛНА`, `АВТО`, `КЛУБ`, `ФЛОУ`, `ВЫХОД`).
- `src/ui/i18n/translations.ts` — Zero-dependency `RU / EN` localization dictionary.
- `src/ui/skins/JogSkinManager.ts` & `src/workers/skin.worker.ts` — Canvas 2D jog skin pipeline (`CREATOR_PRINT` + custom photo + VRAM cap `<= 2` bitmaps).
- `src/ui/jog/JogWheelRenderer.ts` — 3-layer Canvas 2D jog renderer.
- `src/ui/PwaManager.ts` — PWA manager with native Capacitor WKWebView Service Worker isolation & stale SW cleanup.

---

## 3. Strict Contracts Layer (`src/contracts/`)

| Module | Purpose |
| --- | --- |
| `src/contracts/audio.ts` | Deck IDs, `AudioEngineState`, LR4 Isolator modes/bands, crossfader curve, quantize divisions, transport state, memory pressure & audio graph audit contracts. |
| `src/contracts/mir.ts` | 4 DJ phrase archetypes (`ВОКАЛ`, `ХУК`, `РАЗГОН`, `ГРУВ`), phrase slot/candidate state machine, 3-band mipmap waveforms, MIR worker request/response protocol. |
| `src/contracts/storage.ts` | Branded `RelativeMediaPath` guard, `Directory.Data` track/artwork records, `JogSkinPackManifest`, pinned phrase descriptors, session checkpoints. |
| `src/contracts/ui.ts` | 2-tab bottom navigation (`eq` \| `phrases`), Canvas 2D render modes, worker renderer commands, deck render snapshots, WCAG 2.1 AA theme accent contract, pointer & haptic events. |
| `src/contracts/index.ts` | Unified barrel export + immutable `ARCHITECTURE_LIMITS` runtime constants. |

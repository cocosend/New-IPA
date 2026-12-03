import * as THREE from 'three';
import * as xb from 'xrblocks';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SpectralCockpitEngine } from '../audio/SpectralCockpitEngine';
import { DeckId } from '../types';

const DECK_A_COLOR = 0x4ed8eb;
const DECK_B_COLOR = 0xff865c;
const MIXAUTO_COLOR = 0xa786f8;
const CANVAS_BG = 0x111214;
const SURFACE_BG = 0x181a1d;
const RAISED_BG = 0x202328;

const SIGNAL_STOPS = [
  '#FF3B47',
  '#FF865C',
  '#FFD447',
  '#D85BF6',
  '#A786F8',
  '#4ED8EB',
  '#38E58D',
];

export class SpatialDJBooth extends xb.Script {
  private engine: SpectralCockpitEngine;
  private boothRoot = new THREE.Group();

  // Jog platters
  private platterA: THREE.Group | null = null;
  private platterB: THREE.Group | null = null;
  private crossfaderCap: THREE.Mesh | null = null;

  // Center knobs & LED ladders
  private eqKnobs: THREE.Mesh[] = [];
  private vuLedSegmentsA: THREE.Mesh[] = [];
  private vuLedSegmentsB: THREE.Mesh[] = [];

  // Overhead OLED Spectral Canvas
  private screenCanvas: HTMLCanvasElement | null = null;
  private screenCtx: CanvasRenderingContext2D | null = null;
  private screenTexture: THREE.CanvasTexture | null = null;
  private lastScreenDrawMs = 0;

  // Spatial UI Cards
  private deckATitleText: xb.UIText | null = null;
  private deckABpmText: xb.UIText | null = null;
  private deckAPlayBtn: xb.UIButton | null = null;

  private deckBTitleText: xb.UIText | null = null;
  private deckBBpmText: xb.UIText | null = null;
  private deckBPlayBtn: xb.UIButton | null = null;

  private mixAutoStatusText: xb.UIText | null = null;
  private mixAutoBtn: xb.UIButton | null = null;
  private xfSlider: xb.UISlider | null = null;

  // Resources to dispose cleanly
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private unsubscribeEngine: (() => void) | null = null;

  constructor(engine: SpectralCockpitEngine) {
    super();
    this.engine = engine;
  }

  public init(): void {
    this.setupLightingAndEnvironment();
    this.buildHardwareConsole();
    this.buildSpatialCards();

    this.boothRoot.position.set(0, 1.02, -0.78);
    this.boothRoot.rotation.x = 0.24;
    this.add(this.boothRoot);

    this.unsubscribeEngine = this.engine.subscribe(() => {
      this.syncSpatialUIText();
    });

    xb.ui?.validate?.();
  }

  private setupLightingAndEnvironment(): void {
    const renderer = xb.core.renderer;
    if (renderer instanceof THREE.WebGLRenderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      this.pmremGenerator = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      this.envRenderTarget = this.pmremGenerator.fromScene(roomEnv, 0.04);
      xb.core.scene.environment = this.envRenderTarget.texture;
      roomEnv.dispose();
    }

    const hemi = new THREE.HemisphereLight(0xdce6f5, 0x111214, 1.15);
    this.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(1.2, 2.8, 1.5);
    this.add(keyLight);

    const rimCyan = new THREE.PointLight(DECK_A_COLOR, 1.6, 3.2);
    rimCyan.position.set(-0.9, 1.5, -0.6);
    this.add(rimCyan);

    const rimOrange = new THREE.PointLight(DECK_B_COLOR, 1.6, 3.2);
    rimOrange.position.set(0.9, 1.5, -0.6);
    this.add(rimOrange);
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private createJogPlatterTexture(label: DeckId, accentHex: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    const cx = 256;
    const cy = 256;

    // Matte pitch-graphite platter surface
    const bgGrad = ctx.createRadialGradient(cx, cy, 24, cx, cy, 250);
    bgGrad.addColorStop(0, '#131518');
    bgGrad.addColorStop(0.58, '#0D0E10');
    bgGrad.addColorStop(0.88, '#17191D');
    bgGrad.addColorStop(1, '#090A0C');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, 512, 512);

    // Subtle brushed vinyl grooves
    for (let r = 84; r < 228; r += 4) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        r % 16 === 0
          ? 'rgba(255,255,255,0.045)'
          : 'rgba(255,255,255,0.018)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Precision outer hairline luminous arc (matching IMG_7320)
    ctx.beginPath();
    ctx.arc(cx, cy, 232, -Math.PI * 0.85, Math.PI * 0.65);
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 5;
    ctx.shadowColor = accentHex;
    ctx.shadowBlur = 14;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Center dark OLED disc ring
    ctx.beginPath();
    ctx.arc(cx, cy, 78, 0, Math.PI * 2);
    ctx.fillStyle = '#0F1114';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Rotational position cue dot at top of perimeter
    ctx.beginPath();
    ctx.arc(cx, cy - 208, 7, 0, Math.PI * 2);
    ctx.fillStyle = accentHex;
    ctx.fill();

    // Crisp Deck Letter ("A" or "B")
    ctx.fillStyle = accentHex;
    ctx.font = '600 84px "Plus Jakarta Sans", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 4);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.textures.push(tex);
    return tex;
  }

  private buildHardwareConsole(): void {
    // Main chassis body — matte graphite #111214
    const chassisMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: CANVAS_BG,
        roughness: 0.58,
        metalness: 0.35,
      })
    );
    const surfaceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: SURFACE_BG,
        roughness: 0.52,
        metalness: 0.28,
      })
    );
    const raisedMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: RAISED_BG,
        roughness: 0.44,
        metalness: 0.42,
      })
    );

    const chassis = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.96, 0.042, 0.44)),
      chassisMat
    );
    chassis.name = 'Spectral Cockpit Chassis';
    this.boothRoot.add(chassis);

    // 3 modular surface plates: Deck A, Center Mixer, Deck B
    const deckAPlate = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.31, 0.008, 0.38)),
      surfaceMat
    );
    deckAPlate.position.set(-0.305, 0.025, 0.015);
    this.boothRoot.add(deckAPlate);

    const mixerPlate = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.27, 0.008, 0.38)),
      surfaceMat
    );
    mixerPlate.position.set(0, 0.025, 0.015);
    this.boothRoot.add(mixerPlate);

    const deckBPlate = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.31, 0.008, 0.38)),
      surfaceMat
    );
    deckBPlate.position.set(0.305, 0.025, 0.015);
    this.boothRoot.add(deckBPlate);

    // Build Jog Wheels A & B
    this.platterA = this.createJogWheel('A', -0.305, 0.032, 0.01, DECK_A_COLOR, '#4ED8EB');
    this.platterB = this.createJogWheel('B', 0.305, 0.032, 0.01, DECK_B_COLOR, '#FF865C');
    this.boothRoot.add(this.platterA, this.platterB);

    // Center Mixer: 4 rotary EQ/Filter knobs (LOW, MID, HIGH, FILTER)
    const knobGeo = this.trackGeo(new THREE.CylinderGeometry(0.014, 0.016, 0.022, 24));
    const knobXPositions = [-0.085, -0.028, 0.028, 0.085];
    knobXPositions.forEach((kx, idx) => {
      const knob = new THREE.Mesh(knobGeo, raisedMat);
      knob.position.set(kx, 0.04, -0.105);
      knob.name = `EQ Knob ${idx + 1}`;
      this.boothRoot.add(knob);
      this.eqKnobs.push(knob);

      // Luminous accent collar under each knob
      const collarColor = idx < 2 ? DECK_A_COLOR : DECK_B_COLOR;
      const collar = new THREE.Mesh(
        this.trackGeo(new THREE.RingGeometry(0.016, 0.0195, 24)),
        this.trackMat(
          new THREE.MeshBasicMaterial({
            color: collarColor,
            side: THREE.DoubleSide,
          })
        )
      );
      collar.rotation.x = -Math.PI / 2;
      collar.position.set(kx, 0.0305, -0.105);
      this.boothRoot.add(collar);
    });

    // Dual Vertical LED Ladder VU Bars on center mixer
    const ledGeo = this.trackGeo(new THREE.BoxGeometry(0.016, 0.004, 0.008));
    for (let i = 0; i < 10; i++) {
      const color = i >= 8 ? 0xff3b47 : i >= 6 ? 0xffd447 : 0x38e58d;
      const matA = this.trackMat(
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22 })
      );
      const matB = this.trackMat(
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22 })
      );
      const zPos = 0.075 - i * 0.0135;

      const segA = new THREE.Mesh(ledGeo, matA);
      segA.position.set(-0.024, 0.031, zPos);
      this.boothRoot.add(segA);
      this.vuLedSegmentsA.push(segA);

      const segB = new THREE.Mesh(ledGeo, matB);
      segB.position.set(0.024, 0.031, zPos);
      this.boothRoot.add(segB);
      this.vuLedSegmentsB.push(segB);
    }

    // Precision Crossfader Slot & Machined Cap
    const xfSlot = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.16, 0.004, 0.01)),
      this.trackMat(new THREE.MeshStandardMaterial({ color: 0x090a0c, roughness: 0.8 }))
    );
    xfSlot.position.set(0, 0.03, 0.145);
    this.boothRoot.add(xfSlot);

    this.crossfaderCap = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.022, 0.02, 0.04)),
      this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xd8dde6,
          roughness: 0.25,
          metalness: 0.85,
        })
      )
    );
    this.crossfaderCap.position.set(0, 0.04, 0.145);
    this.crossfaderCap.name = 'Crossfader Cap';
    this.boothRoot.add(this.crossfaderCap);

    // Overhead Signal Spectrum OLED Bridge Display
    this.buildSpectralBridgeDisplay();
  }

  private createJogWheel(
    deckId: DeckId,
    x: number,
    y: number,
    z: number,
    accentNum: number,
    accentHex: string
  ): THREE.Group {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.name = `Deck ${deckId} Jog Wheel`;

    // Outer recessed collar
    const rim = new THREE.Mesh(
      this.trackGeo(new THREE.TorusGeometry(0.118, 0.005, 16, 64)),
      this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x2a2e36,
          roughness: 0.35,
          metalness: 0.75,
        })
      )
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.004;
    group.add(rim);

    // Subtle hairline emissive ring
    const glowRing = new THREE.Mesh(
      this.trackGeo(new THREE.RingGeometry(0.111, 0.115, 64)),
      this.trackMat(
        new THREE.MeshBasicMaterial({
          color: accentNum,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        })
      )
    );
    glowRing.rotation.x = -Math.PI / 2;
    glowRing.position.y = 0.011;
    group.add(glowRing);

    // Rotating platter disc with procedural canvas texture
    const platterTex = this.createJogPlatterTexture(deckId, accentHex);
    const sideMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x16181c,
        roughness: 0.4,
        metalness: 0.6,
      })
    );
    const topMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: platterTex,
        roughness: 0.38,
        metalness: 0.25,
      })
    );

    const disc = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.11, 0.113, 0.014, 64)),
      [sideMat, topMat, sideMat]
    );
    disc.position.y = 0.003;
    disc.userData.deckId = deckId;
    group.add(disc);
    group.userData.disc = disc;

    return group;
  }

  public onSelectEnd(event: xb.SelectEvent): void {
    const target = event.target as THREE.Object3D | undefined;
    const deckId = target?.userData?.deckId as DeckId | undefined;
    if (deckId === 'A' || deckId === 'B') {
      this.engine.togglePlay(deckId);
    }
  }

  private buildSpectralBridgeDisplay(): void {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 256;
    this.screenCanvas = canvas;
    this.screenCtx = canvas.getContext('2d');

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture = texture;
    this.textures.push(texture);

    const housing = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.92, 0.22, 0.016)),
      this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x141619,
          roughness: 0.45,
          metalness: 0.5,
        })
      )
    );
    housing.position.set(0, 0.16, -0.22);
    housing.rotation.x = -0.22;
    this.boothRoot.add(housing);

    const screenMesh = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(0.89, 0.195)),
      this.trackMat(
        new THREE.MeshBasicMaterial({
          map: texture,
        })
      )
    );
    screenMesh.position.set(0, 0, 0.0095);
    housing.add(screenMesh);

    this.drawSpectralBridgeScreen();
  }

  private drawSpectralBridgeScreen(): void {
    const ctx = this.screenCtx;
    const canvas = this.screenCanvas;
    if (!ctx || !canvas || !this.screenTexture) return;

    const w = canvas.width;
    const h = canvas.height;
    const s = this.engine.state;

    // Pitch graphite OLED background
    ctx.fillStyle = '#111214';
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal divider
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    // Render Deck A & Deck B horizontal Signal Spectrum waveforms
    this.drawDeckWaveRow(ctx, s.decks.A, 12, 12, w - 24, h / 2 - 20, '#4ED8EB', 'A');
    this.drawDeckWaveRow(ctx, s.decks.B, 12, h / 2 + 8, w - 24, h / 2 - 20, '#FF865C', 'B');

    // Center white playhead cursor
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, 10);
    ctx.lineTo(w / 2, h - 10);
    ctx.stroke();

    this.screenTexture.needsUpdate = true;
  }

  private drawDeckWaveRow(
    ctx: CanvasRenderingContext2D,
    deck: SpectralCockpitEngine['state']['decks']['A'],
    x: number,
    y: number,
    w: number,
    h: number,
    accent: string,
    badge: string
  ): void {
    const midY = y + h * 0.56;
    const bins = deck.waveformBins;
    const progress = deck.duration > 0 ? deck.currentTime / deck.duration : 0;

    // Header text
    ctx.fillStyle = accent;
    ctx.font = '700 18px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(
      `${badge}  ${deck.title.toUpperCase()}  ·  ${deck.bpm.toFixed(1)} BPM  ·  ${deck.key}`,
      x + 6,
      y + 16
    );

    const grad = ctx.createLinearGradient(x, 0, x + w, 0);
    SIGNAL_STOPS.forEach((col, i) => {
      grad.addColorStop(i / (SIGNAL_STOPS.length - 1), col);
    });
    ctx.fillStyle = grad;

    const barCount = 128;
    const barW = w / barCount;
    const windowSpan = 0.28;

    for (let i = 0; i < barCount; i++) {
      const rel = i / barCount - 0.5;
      const samplePos = (progress + rel * windowSpan + 10) % 1;
      const idx = Math.floor(samplePos * bins.length) % bins.length;
      const bin = bins[idx];
      const amp = (bin?.peak ?? 0.3) * (h * 0.38);
      ctx.fillRect(x + i * barW, midY - amp, Math.max(1.5, barW - 1.5), amp * 2);
    }
  }

  private buildSpatialCards(): void {
    // Deck A Spatial UI Card
    this.deckATitleText = new xb.UIText({
      text: 'DECK A · Night Circuit',
      style: { fontSize: 18, fontWeight: 'bold', color: '#4ED8EB' },
    });
    this.deckABpmText = new xb.UIText({
      text: '124.0 BPM · F#m',
      style: { fontSize: 14, color: '#9BA1AD' },
    });
    this.deckAPlayBtn = new xb.UIButton({
      label: 'PLAY A',
      icon: 'play_arrow',
      style: { width: '100%' },
      onClick: () => this.engine.togglePlay('A'),
    });
    const deckACard = new xb.UICard({
      size: { width: 0.4, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 16,
        backgroundColor: '#181A1D',
      },
      children: [
        this.deckATitleText,
        this.deckABpmText,
        this.deckAPlayBtn,
        new xb.UIButton({
          label: 'SYNC A',
          icon: 'sync',
          style: { width: '100%' },
          onClick: () => this.engine.syncDeck('A'),
        }),
      ],
    });
    deckACard.position.set(-0.66, 1.48, -0.95);
    deckACard.rotation.y = 0.24;
    this.add(deckACard);

    // Center MixAuto & Crossfader Spatial Card
    this.mixAutoStatusText = new xb.UIText({
      text: 'MIXAUTO READY · 16 BARS',
      style: { fontSize: 15, color: '#A786F8', textAlign: 'center' },
    });
    this.mixAutoBtn = new xb.UIButton({
      label: 'START MIXAUTO',
      icon: 'auto_awesome',
      style: { width: '100%' },
      onClick: () => this.engine.toggleMixAuto(),
    });
    this.xfSlider = new xb.UISlider({
      ariaLabel: 'Crossfader',
      min: 0,
      max: 1,
      step: 0.01,
      value: 0.5,
      style: { width: '100%', height: 34 },
      onInput: (val: number) => this.engine.setCrossfader(val, true),
    });
    const masterCard = new xb.UICard({
      size: { width: 0.46, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 16,
        backgroundColor: '#181A1D',
      },
      children: [
        new xb.UIText({
          text: 'SPECTRAL COCKPIT',
          style: {
            fontSize: 18,
            fontWeight: 'bold',
            textAlign: 'center',
            color: '#F2F4F8',
          },
        }),
        this.mixAutoStatusText,
        this.mixAutoBtn,
        this.xfSlider,
        new xb.UIButton({
          label: 'EXIT XR',
          icon: 'close',
          ariaLabel: 'Exit XR',
          style: { width: '100%' },
          onClick: () => {
            const sessionManager = (
              xb.core as unknown as {
                webXRSessionManager?: { endSession?: () => Promise<void> };
              }
            ).webXRSessionManager;
            if (sessionManager?.endSession) {
              void sessionManager.endSession().catch(() => {});
              return;
            }
            const xrSession = xb.core.renderer?.xr?.getSession?.();
            if (xrSession) {
              void xrSession.end().catch(() => {});
            }
          },
        }),
      ],
    });
    masterCard.position.set(0, 1.54, -1.04);
    this.add(masterCard);

    // Deck B Spatial UI Card
    this.deckBTitleText = new xb.UIText({
      text: 'DECK B · Retro Coast',
      style: { fontSize: 18, fontWeight: 'bold', color: '#FF865C' },
    });
    this.deckBBpmText = new xb.UIText({
      text: '125.0 BPM · Am',
      style: { fontSize: 14, color: '#9BA1AD' },
    });
    this.deckBPlayBtn = new xb.UIButton({
      label: 'PLAY B',
      icon: 'play_arrow',
      style: { width: '100%' },
      onClick: () => this.engine.togglePlay('B'),
    });
    const deckBCard = new xb.UICard({
      size: { width: 0.4, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 16,
        backgroundColor: '#181A1D',
      },
      children: [
        this.deckBTitleText,
        this.deckBBpmText,
        this.deckBPlayBtn,
        new xb.UIButton({
          label: 'SYNC B',
          icon: 'sync',
          style: { width: '100%' },
          onClick: () => this.engine.syncDeck('B'),
        }),
      ],
    });
    deckBCard.position.set(0.66, 1.48, -0.95);
    deckBCard.rotation.y = -0.24;
    this.add(deckBCard);
  }

  private syncSpatialUIText(): void {
    const s = this.engine.state;
    if (this.deckATitleText) {
      this.deckATitleText.text = `DECK A · ${s.decks.A.title}`;
    }
    if (this.deckABpmText) {
      this.deckABpmText.text = `${s.decks.A.bpm.toFixed(1)} BPM · ${s.decks.A.key}`;
    }
    if (this.deckAPlayBtn) {
      this.deckAPlayBtn.label = s.decks.A.isPlaying ? 'PAUSE A' : 'PLAY A';
      this.deckAPlayBtn.icon = s.decks.A.isPlaying ? 'pause' : 'play_arrow';
    }
    if (this.deckBTitleText) {
      this.deckBTitleText.text = `DECK B · ${s.decks.B.title}`;
    }
    if (this.deckBBpmText) {
      this.deckBBpmText.text = `${s.decks.B.bpm.toFixed(1)} BPM · ${s.decks.B.key}`;
    }
    if (this.deckBPlayBtn) {
      this.deckBPlayBtn.label = s.decks.B.isPlaying ? 'PAUSE B' : 'PLAY B';
      this.deckBPlayBtn.icon = s.decks.B.isPlaying ? 'pause' : 'play_arrow';
    }
    if (this.mixAutoStatusText) {
      this.mixAutoStatusText.text = s.mixAuto.active
        ? `BLENDING · ${s.mixAuto.barsRemaining} BARS`
        : `MIXAUTO READY · ${s.mixAuto.style}`;
    }
    if (this.mixAutoBtn) {
      this.mixAutoBtn.label = s.mixAuto.active
        ? 'MANUAL TAKEOVER'
        : 'START MIXAUTO';
    }
  }

  public update(): void {
    this.engine.tick();
    const s = this.engine.state;

    // Spin 3D jog platters
    if (this.platterA?.userData.disc) {
      (this.platterA.userData.disc as THREE.Mesh).rotation.y =
        -THREE.MathUtils.degToRad(s.decks.A.jogAngle);
    }
    if (this.platterB?.userData.disc) {
      (this.platterB.userData.disc as THREE.Mesh).rotation.y =
        -THREE.MathUtils.degToRad(s.decks.B.jogAngle);
    }

    // Slide crossfader cap
    if (this.crossfaderCap) {
      this.crossfaderCap.position.x = (s.crossfader - 0.5) * 0.135;
    }

    // Update 4 rotary EQ knobs smoothly
    const vals = [
      s.decks.A.eqLow / 12,
      s.decks.A.eqMid / 12,
      s.decks.A.eqHigh / 12,
      (s.decks.A.filter - 0.5) * 2,
    ];
    this.eqKnobs.forEach((knob, i) => {
      knob.rotation.y = -vals[i] * 2.2;
    });

    // Update LED ladder VU meters
    const activeA = Math.round(s.decks.A.vuLevel * this.vuLedSegmentsA.length);
    this.vuLedSegmentsA.forEach((seg, i) => {
      (seg.material as THREE.MeshBasicMaterial).opacity =
        i < activeA ? 0.96 : 0.16;
    });
    const activeB = Math.round(s.decks.B.vuLevel * this.vuLedSegmentsB.length);
    this.vuLedSegmentsB.forEach((seg, i) => {
      (seg.material as THREE.MeshBasicMaterial).opacity =
        i < activeB ? 0.96 : 0.16;
    });

    // Refresh overhead OLED waveform canvas at ~30fps
    const now = performance.now();
    if (now - this.lastScreenDrawMs > 33) {
      this.lastScreenDrawMs = now;
      this.drawSpectralBridgeScreen();
    }
  }

  public dispose(): void {
    this.unsubscribeEngine?.();
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.envRenderTarget?.dispose();
    this.pmremGenerator?.dispose();
  }
}

import * as THREE from 'three';
import { PageBackdropId, THEMES, ThemeId } from '../theme/themeRegistry';

export interface StudioStageTelemetry {
  bass: number;
  mid: number;
  high: number;
  deckA: number;
  deckB: number;
  crossfader: number;
  playing: boolean;
}

const VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  precision highp float;

  varying vec2 vUv;

  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec3 uBgDeep;
  uniform vec3 uBgMid;
  uniform vec3 uAccentA;
  uniform vec3 uAccentB;
  uniform float uIntensity;
  uniform float uBass;
  uniform float uMid;
  uniform float uHigh;
  uniform float uDeckA;
  uniform float uDeckB;
  uniform float uCrossfader;
  uniform float uIsLight;
  uniform vec4 uPageWeights;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float smoothNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uResolution.x / max(1.0, uResolution.y);
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

    // Base architectural studio gradient
    float radial = length(p * vec2(0.75, 1.05));
    vec3 col = mix(uBgMid, uBgDeep, smoothstep(0.0, 1.15, radial));

    // Soft studio acoustic caustic wave field driven by live FFT mid/high
    float t = uTime * 0.22;
    float n1 = smoothNoise(p * 2.4 + vec2(t, -t * 0.65));
    float n2 = smoothNoise(p * 4.8 - vec2(t * 0.8, t * 0.5) + n1 * 0.75);
    float caustic = pow(clamp(n1 * 0.55 + n2 * 0.45, 0.0, 1.0), 2.2);

    // Deck A & Deck B volumetric softbox light pools (reacting to deck VU + crossfader)
    vec2 posA = vec2(-0.48 * aspect, 0.04 + sin(t * 1.1) * 0.04);
    vec2 posB = vec2(0.48 * aspect, 0.04 + cos(t * 0.95) * 0.04);

    float weightA = mix(1.0, 0.36, smoothstep(0.45, 1.0, uCrossfader));
    float weightB = mix(0.36, 1.0, smoothstep(0.0, 0.55, uCrossfader));

    float radiusA = 0.58 + uDeckA * 0.34 + uBass * 0.22;
    float radiusB = 0.58 + uDeckB * 0.34 + uBass * 0.22;

    float glowA = exp(-dot(p - posA, p - posA) / (radiusA * radiusA));
    float glowB = exp(-dot(p - posB, p - posB) / (radiusB * radiusB));

    // Overhead console softbox rim beam
    float beamY = exp(-pow((uv.y - 0.92) * 3.2, 2.0));
    float beamWave = 0.5 + 0.5 * sin(p.x * 3.8 + t * 1.4 + n1 * 2.0);
    float studioBeam = beamY * (0.28 + 0.72 * beamWave) * (0.16 + uHigh * 0.42);

    // Center mixer harmonic bass aura
    float centerAura = exp(-dot(p * vec2(1.15, 0.9), p * vec2(1.15, 0.9)) / (0.28 + uBass * 0.28));
    vec3 mixedAccent = mix(uAccentA, uAccentB, uCrossfader);

    // Page-specific architectural lighting geometries (Decks / Groove / Synth / Crate)
    float wDecks = uPageWeights.x;
    float wGroove = uPageWeights.y;
    float wSynth = uPageWeights.z;
    float wCrate = uPageWeights.w;

    // Groove: grounded bottom percussion pulse pool
    float groovePool = exp(-dot(p - vec2(0.0, -0.34), p - vec2(0.0, -0.34)) / (0.48 + uBass * 0.34));
    // Synth: calm diagonal frosted-glass monolith refraction beam
    float synthDiag = exp(-pow((p.x * 0.65 - p.y * 0.85 - 0.08 + sin(t * 0.6) * 0.06) * 2.8, 2.0));
    // Crate: serene left side-window gallery daylight falloff
    float crateWindow = smoothstep(0.65, -0.85, p.x) * (0.45 + 0.55 * (1.0 - abs(p.y)));

    float energyA = (0.12 + uDeckA * 0.36 + uBass * 0.16) * weightA * uIntensity;
    float energyB = (0.12 + uDeckB * 0.36 + uBass * 0.16) * weightB * uIntensity;

    if (uIsLight > 0.5) {
      // Daylight Ceramic: ultra-clean sunlit architectural wash
      float deckWash = wDecks * 0.62 + wGroove * 0.32 + wSynth * 0.35 + wCrate * 0.16;
      col = mix(col, mix(col, uAccentA, 0.2), glowA * energyA * deckWash);
      col = mix(col, mix(col, uAccentB, 0.2), glowB * energyB * deckWash);
      col += vec3(1.0) * (studioBeam * 0.12 * wDecks + synthDiag * 0.16 * wSynth + crateWindow * 0.1 * wCrate);
      col = mix(col, col * 0.97, caustic * 0.14);
    } else {
      // Dark Architectural Studio: calm page-tailored light pools without clutter
      float deckScale = wDecks * 0.78 + wGroove * 0.34 + wSynth * 0.42 + wCrate * 0.18;
      col += uAccentA * glowA * energyA * deckScale * (0.76 + caustic * 0.42);
      col += uAccentB * glowB * energyB * deckScale * (0.76 + caustic * 0.42);
      col += mixedAccent * centerAura * (0.04 + uBass * 0.22) * uIntensity * wDecks;
      col += mix(uAccentA, uAccentB, 0.5) * groovePool * (0.11 + uBass * 0.32) * uIntensity * wGroove;
      col += mix(vec3(0.82, 0.89, 1.0), mixedAccent, 0.45) * synthDiag * (0.12 + uMid * 0.24 + uHigh * 0.18) * uIntensity * wSynth;
      col += mix(vec3(0.75, 0.8, 0.88), mixedAccent, 0.2) * crateWindow * 0.12 * uIntensity * wCrate;
      col += mix(vec3(0.85, 0.9, 1.0), mixedAccent, 0.3) * studioBeam * (0.28 + uMid * 0.36) * uIntensity * (wDecks + wSynth * 0.5);

      // Subtle architectural horizon highlight on Decks
      float horizon = exp(-abs(uv.y - 0.86) * 38.0) * (0.1 + uHigh * 0.26) * wDecks;
      col += mixedAccent * horizon * 0.4 * uIntensity;
    }

    // Subtle filmic grain dither to eliminate 8-bit gradient banding
    float grain = (hash12(gl_FragCoord.xy + fract(uTime) * 17.0) - 0.5) / 140.0;
    col += grain;

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class WebGLStudioStage {
  private host: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.OrthographicCamera | null = null;
  private material: THREE.ShaderMaterial | null = null;
  private mesh: THREE.Mesh | null = null;
  private isSoftwareGl = false;
  private disposed = false;
  private pendingSoftwareDraw = false;
  private swTimerId = 0;

  private elapsed = 0;
  private lastRenderMs = 0;
  private targetTheme: ThemeId;

  // Pre-allocated zero-GC target vectors
  private targetBgDeep = new THREE.Vector3();
  private targetBgMid = new THREE.Vector3();
  private targetAccentA = new THREE.Vector3();
  private targetAccentB = new THREE.Vector3();
  private targetPageWeights = new THREE.Vector4(1, 0, 0, 0);
  private targetIntensity = 0.9;
  private targetIsLight = 0;

  private telemetry: StudioStageTelemetry = {
    bass: 0,
    mid: 0,
    high: 0,
    deckA: 0,
    deckB: 0,
    crossfader: 0.5,
    playing: false,
  };

  constructor(host: HTMLElement, initialTheme: ThemeId) {
    this.host = host;
    this.targetTheme = initialTheme;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.init(initialTheme);
  }

  private init(themeId: ThemeId): void {
    try {
      const renderer = new THREE.WebGLRenderer({
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setPixelRatio(
        this.isSoftwareGl ? 0.75 : Math.min(window.devicePixelRatio || 1, 1.5)
      );
      renderer.domElement.className = 'sc-webgl-stage-canvas';
      renderer.domElement.setAttribute('aria-hidden', 'true');

      const w = Math.max(1, this.host.clientWidth || window.innerWidth);
      const h = Math.max(1, this.host.clientHeight || window.innerHeight);
      renderer.setSize(w, h, false);

      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      const def = THEMES[themeId];
      const wg = def.webgl;

      this.targetBgDeep.set(wg.bgDeep[0], wg.bgDeep[1], wg.bgDeep[2]);
      this.targetBgMid.set(wg.bgMid[0], wg.bgMid[1], wg.bgMid[2]);
      this.targetAccentA.set(wg.accentA[0], wg.accentA[1], wg.accentA[2]);
      this.targetAccentB.set(wg.accentB[0], wg.accentB[1], wg.accentB[2]);
      this.targetIntensity = wg.intensity;
      this.targetIsLight = def.isLight ? 1 : 0;

      const material = new THREE.ShaderMaterial({
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uResolution: { value: new THREE.Vector2(w, h) },
          uBgDeep: { value: this.targetBgDeep.clone() },
          uBgMid: { value: this.targetBgMid.clone() },
          uAccentA: { value: this.targetAccentA.clone() },
          uAccentB: { value: this.targetAccentB.clone() },
          uIntensity: { value: this.targetIntensity },
          uBass: { value: 0 },
          uMid: { value: 0 },
          uHigh: { value: 0 },
          uDeckA: { value: 0 },
          uDeckB: { value: 0 },
          uCrossfader: { value: 0.5 },
          uIsLight: { value: this.targetIsLight },
          uPageWeights: { value: this.targetPageWeights.clone() },
        },
      });

      const geometry = new THREE.PlaneGeometry(2, 2);
      const mesh = new THREE.Mesh(geometry, material);
      scene.add(mesh);

      this.host.prepend(renderer.domElement);

      this.renderer = renderer;
      this.scene = scene;
      this.camera = camera;
      this.material = material;
      this.mesh = mesh;
      this.lastRenderMs = performance.now();

      renderer.render(scene, camera);
    } catch (err) {
      console.warn('WebGL studio stage fallback:', err);
      this.renderer = null;
    }
  }

  public setTheme(themeId: ThemeId): void {
    this.targetTheme = themeId;
    const def = THEMES[themeId];
    const wg = def.webgl;
    this.targetBgDeep.set(wg.bgDeep[0], wg.bgDeep[1], wg.bgDeep[2]);
    this.targetBgMid.set(wg.bgMid[0], wg.bgMid[1], wg.bgMid[2]);
    this.targetAccentA.set(wg.accentA[0], wg.accentA[1], wg.accentA[2]);
    this.targetAccentB.set(wg.accentB[0], wg.accentB[1], wg.accentB[2]);
    this.targetIntensity = wg.intensity;
    this.targetIsLight = def.isLight ? 1 : 0;
  }

  public setPage(page: PageBackdropId): void {
    this.targetPageWeights.set(
      page === 'CONTROL' ? 1 : 0,
      page === 'BUILDER' ? 1 : 0,
      page === 'SYNTH' ? 1 : 0,
      page === 'DRIVE' ? 1 : 0
    );
  }

  public resize(): void {
    if (!this.renderer || !this.material) return;
    const w = Math.max(1, this.host.clientWidth || window.innerWidth);
    const h = Math.max(1, this.host.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h, false);
    (this.material.uniforms.uResolution.value as THREE.Vector2).set(w, h);
  }

  public update(telemetry: StudioStageTelemetry): void {
    if (this.disposed || !this.renderer || !this.scene || !this.camera || !this.material) {
      return;
    }
    this.telemetry = telemetry;

    if (this.isSoftwareGl) {
      if (this.pendingSoftwareDraw) return;
      this.pendingSoftwareDraw = true;
      this.renderStep();
      this.scheduleSoftwareCooldown();
      return;
    }

    this.renderStep();
  }

  private renderStep(): void {
    if (!this.renderer || !this.scene || !this.camera || !this.material) return;
    const now = performance.now();
    const dt = Math.min(0.08, Math.max(0.001, (now - this.lastRenderMs) / 1000));
    this.lastRenderMs = now;

    this.elapsed += dt * (this.telemetry.playing ? 1.0 + this.telemetry.bass * 0.65 : 0.45);

    const u = this.material.uniforms;
    const themeRate = 1 - Math.exp(-dt * 7.5);
    const audioRate = 1 - Math.exp(-dt * 14.0);

    (u.uBgDeep.value as THREE.Vector3).lerp(this.targetBgDeep, themeRate);
    (u.uBgMid.value as THREE.Vector3).lerp(this.targetBgMid, themeRate);
    (u.uAccentA.value as THREE.Vector3).lerp(this.targetAccentA, themeRate);
    (u.uAccentB.value as THREE.Vector3).lerp(this.targetAccentB, themeRate);
    (u.uPageWeights.value as THREE.Vector4).lerp(this.targetPageWeights, themeRate);

    u.uTime.value = this.elapsed;
    u.uIntensity.value += (this.targetIntensity - u.uIntensity.value) * themeRate;
    u.uIsLight.value += (this.targetIsLight - u.uIsLight.value) * themeRate;
    u.uBass.value += (this.telemetry.bass - u.uBass.value) * audioRate;
    u.uMid.value += (this.telemetry.mid - u.uMid.value) * audioRate;
    u.uHigh.value += (this.telemetry.high - u.uHigh.value) * audioRate;
    u.uDeckA.value += (this.telemetry.deckA - u.uDeckA.value) * audioRate;
    u.uDeckB.value += (this.telemetry.deckB - u.uDeckB.value) * audioRate;
    u.uCrossfader.value += (this.telemetry.crossfader - u.uCrossfader.value) * audioRate;

    this.renderer.render(this.scene, this.camera);
  }

  private scheduleSoftwareCooldown(): void {
    if (!this.renderer || this.disposed) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext | null;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          this.swTimerId = window.setTimeout(poll, 8);
        } else {
          if (sync) gl.deleteSync(sync);
          this.swTimerId = window.setTimeout(() => {
            this.pendingSoftwareDraw = false;
          }, 80);
        }
      };
      this.swTimerId = window.setTimeout(poll, 8);
    } else {
      this.swTimerId = window.setTimeout(() => {
        this.pendingSoftwareDraw = false;
      }, 90);
    }
  }

  public getTheme(): ThemeId {
    return this.targetTheme;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.swTimerId) window.clearTimeout(this.swTimerId);
    if (this.mesh) {
      this.mesh.geometry.dispose();
    }
    this.material?.dispose();
    if (this.renderer) {
      this.renderer.domElement.remove();
      this.renderer.dispose();
    }
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.material = null;
    this.mesh = null;
  }
}

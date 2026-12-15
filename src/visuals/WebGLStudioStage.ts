import * as THREE from 'three';
import {
  PAGE_BACKDROPS,
  PageBackdropId,
  THEMES,
  ThemeId,
} from '../theme/themeRegistry';

export interface StudioStageTelemetry {
  bass: number;
  mid: number;
  high: number;
  deckA: number;
  deckB: number;
  crossfader: number;
  playing: boolean;
}

export interface WebGLVisualParams {
  glow: number;
  depth: number;
  animSpeed: number;
  enabled: boolean;
  accentAOverride?: [number, number, number] | null;
  accentBOverride?: [number, number, number] | null;
}

const VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Branch-free, single-pass Stealth Carbon OLED Acoustic Field shader.
// Renders architectural hairline standing-wave rings beneath the vinyl platters,
// subtle micro-carbon weave, and an audio-reactive lime/white horizon scanline.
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
  uniform float uAmbientGain;
  uniform float uAccentWash;
  uniform float uBeamStrength;
  uniform float uBass;
  uniform float uMid;
  uniform float uHigh;
  uniform float uDeckA;
  uniform float uDeckB;
  uniform float uCrossfader;
  uniform float uIsLight;
  uniform float uGlow;
  uniform float uDepth;
  uniform vec4 uPageWeights;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uResolution.x / max(1.0, uResolution.y);
    vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

    float wDecks = uPageWeights.x;
    float wGroove = uPageWeights.y;
    float wSynth = uPageWeights.z;
    float wCrate = uPageWeights.w;

    float t = uTime * 0.32;

    // 1. Concentric vinyl standing-wave contour rings under Deck A & Deck B
    vec2 posA = vec2(-0.38 * aspect, -0.02);
    vec2 posB = vec2(0.38 * aspect, -0.02);
    float distA = length(p - posA);
    float distB = length(p - posB);

    float weightA = mix(1.0, 0.28, smoothstep(0.42, 1.0, uCrossfader));
    float weightB = mix(0.28, 1.0, smoothstep(0.0, 0.58, uCrossfader));

    float waveA = abs(sin(distA * 28.0 - t * 2.4 - uBass * 2.2));
    float ringLineA = smoothstep(0.965, 1.0, waveA) * exp(-distA * 2.6) * weightA * (0.14 + uDeckA * 0.52);

    float waveB = abs(sin(distB * 28.0 - t * 2.2 - uBass * 2.2));
    float ringLineB = smoothstep(0.965, 1.0, waveB) * exp(-distB * 2.6) * weightB * (0.14 + uDeckB * 0.52);

    // Subtle soft atmospheric core beneath each vinyl platter
    float radA = 0.42 + uDeckA * 0.22 + uBass * 0.14;
    float radB = 0.42 + uDeckB * 0.22 + uBass * 0.14;
    float poolA = exp(-distA * distA / (radA * radA)) * weightA;
    float poolB = exp(-distB * distB / (radB * radB)) * weightB;

    // 2. Architectural razor-thin horizontal acoustic scanline (Decks & Groove)
    float horizonY = sin(p.x * 4.5 + t * 1.4) * (0.008 + uMid * 0.025);
    float scanLine = exp(-abs(p.y - horizonY) * 185.0) * (0.14 + uHigh * 0.42 + uBass * 0.28) * (wDecks * 0.85 + wGroove * 0.7);

    // 3. Precision micro-hairline carbon grid (barely perceptible technical depth)
    vec2 gridUv = p * 12.0;
    vec2 gridDist = abs(fract(gridUv - 0.5) - 0.5);
    float hairGrid = (1.0 - smoothstep(0.0, 0.028, min(gridDist.x, gridDist.y))) * 0.055 * (0.5 + uDepth * 0.5);

    // 4. Groove: bottom-center precision sub-bass pulse
    float grooveDist = length(p - vec2(0.0, -0.34));
    float grooveRings = smoothstep(0.955, 1.0, abs(sin(grooveDist * 24.0 - t * 3.0))) * exp(-grooveDist * 2.4) * wGroove * (0.2 + uBass * 0.55);

    // 5. Synth: razor-sharp diagonal glass refraction slit
    float diagDist = p.x * 0.72 + p.y * 0.78 - 0.02 + sin(t * 0.45) * 0.02;
    float synthSlit = exp(-abs(diagDist) * 75.0) * (0.28 + uMid * 0.45) * wSynth;
    float synthHalo = exp(-diagDist * diagDist * 14.0) * (0.09 + uHigh * 0.18) * wSynth;

    // 6. Crate: serene vertical architectural flutes
    float crateFlutes = smoothstep(0.92, 1.0, abs(sin(p.x * 36.0))) * smoothstep(0.65, -0.85, p.x) * 0.09 * wCrate;

    vec3 mixedAccent = mix(uAccentA, uAccentB, uCrossfader);
    float energyA = (0.04 + uDeckA * 0.22 + uBass * 0.09) * uIntensity * uAccentWash;
    float energyB = (0.04 + uDeckB * 0.22 + uBass * 0.09) * uIntensity * uAccentWash;
    float pageAccentScale = wDecks * 0.94 + wGroove * 0.65 + wSynth * 0.6 + wCrate * 0.26;

    float lightMask = smoothstep(0.15, 0.85, uIsLight);

    vec3 darkField =
      uAccentA * ((poolA * energyA + ringLineA * 0.52) * pageAccentScale) +
      uAccentB * ((poolB * energyB + ringLineB * 0.42) * pageAccentScale) +
      mixedAccent * ((scanLine * 0.65 + grooveRings * 0.55) * uBeamStrength) +
      mix(vec3(0.95, 0.98, 1.0), uAccentA, 0.25) * ((synthSlit + synthHalo + crateFlutes) * uBeamStrength) +
      vec3(0.75, 0.8, 0.85) * hairGrid;

    vec3 lightWash =
      mix(uBgMid, uAccentA, 0.28) * ((poolA * energyA * 0.4 + ringLineA * 0.24) * pageAccentScale) +
      mix(uBgMid, uAccentB, 0.28) * ((poolB * energyB * 0.4 + ringLineB * 0.24) * pageAccentScale) +
      vec3(1.0) * ((scanLine * 0.35 + synthSlit * 0.4 + crateFlutes * 0.35) * uBeamStrength);

    vec3 lightColor = mix(darkField, lightWash, lightMask) * uAmbientGain * (0.42 + uGlow * 0.74);

    // Pure OLED black perimeter vignette grounding
    float vignette = smoothstep(0.28, 1.28, length(p * vec2(0.84, 1.06))) * (0.58 + uDepth * 0.48);
    vec3 baseTint = mix(uBgDeep, uBgMid, 0.16) * vignette * mix(0.55, 0.18, lightMask);

    float dither = (hash12(gl_FragCoord.xy) - 0.5) * 0.0035;

    vec3 finalRgb = clamp(baseTint + lightColor + dither, 0.0, 1.0);
    float lightLum = dot(lightColor, vec3(0.299, 0.587, 0.114));
    float finalAlpha = clamp(vignette * mix(0.46, 0.2, lightMask) + lightLum * mix(0.9, 0.55, lightMask), 0.0, 0.84);

    gl_FragColor = vec4(finalRgb, finalAlpha);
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
  private contextLost = false;
  private reducedMotion = false;
  private disposed = false;
  private pendingSoftwareDraw = false;
  private swTimerId = 0;

  private elapsed = 0;
  private lastRenderMs = 0;
  private idleFrames = 0;
  private dirty = true;
  private currentPage: PageBackdropId = 'CONTROL';
  private slowFrameStreak = 0;
  private thermalDprCap = 2;

  // Pre-allocated zero-GC target vectors
  private targetBgDeep = new THREE.Vector3();
  private targetBgMid = new THREE.Vector3();
  private targetAccentA = new THREE.Vector3();
  private targetAccentB = new THREE.Vector3();
  private targetPageWeights = new THREE.Vector4(1, 0, 0, 0);
  private targetIntensity = 0.78;
  private targetAmbientGain = 0.92;
  private targetAccentWash = 0.95;
  private targetBeamStrength = 0.85;
  private targetIsLight = 0;
  private targetGlow = 0.72;
  private targetDepth = 0.85;
  private animSpeed = 1.0;
  private userWebglEnabled = true;
  private activeThemeId: ThemeId = 'obsidian';
  private customAccentA: [number, number, number] | null = null;
  private customAccentB: [number, number, number] | null = null;

  private reducedMotionQuery: MediaQueryList | null = null;
  private onReducedMotionChange = (e: MediaQueryListEvent) => {
    this.reducedMotion = e.matches;
    this.syncFallbackState();
  };
  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.host.dataset.webglFallback = '1';
  };
  private onContextRestored = () => {
    this.contextLost = false;
    this.dirty = true;
    this.idleFrames = 0;
    this.syncFallbackState();
  };

  private telemetry: StudioStageTelemetry = {
    bass: 0,
    mid: 0,
    high: 0,
    deckA: 0,
    deckB: 0,
    crossfader: 0.5,
    playing: false,
  };

  constructor(host: HTMLElement, initialTheme: ThemeId, initialPage: PageBackdropId = 'CONTROL') {
    this.host = host;
    this.activeThemeId = initialTheme;
    this.currentPage = initialPage;
    this.isSoftwareGl = detectSoftwareWebGL();
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.reducedMotionQuery.matches;
      this.reducedMotionQuery.addEventListener?.('change', this.onReducedMotionChange);
    }
    this.init(initialTheme, initialPage);
    this.syncFallbackState();
  }

  private syncFallbackState(): void {
    const useFallback =
      !this.userWebglEnabled || this.reducedMotion || this.contextLost || !this.renderer;
    this.host.dataset.webglFallback = useFallback ? '1' : '0';
    if (this.renderer) {
      this.renderer.domElement.style.display = useFallback ? 'none' : '';
    }
  }

  private init(themeId: ThemeId, pageId: PageBackdropId): void {
    if (this.reducedMotion) {
      this.renderer = null;
      return;
    }

    try {
      const renderer = new THREE.WebGLRenderer({
        antialias: false,
        alpha: true,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setClearColor(0x000000, 0);
      renderer.setPixelRatio(
        this.isSoftwareGl ? 0.75 : Math.min(window.devicePixelRatio || 1, 2)
      );
      renderer.domElement.className = 'sc-webgl-stage-canvas';
      renderer.domElement.setAttribute('aria-hidden', 'true');
      renderer.domElement.addEventListener('webglcontextlost', this.onContextLost, false);
      renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored, false);

      const w = Math.max(1, this.host.clientWidth || window.innerWidth);
      const h = Math.max(1, this.host.clientHeight || window.innerHeight);
      renderer.setSize(w, h, false);

      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      const def = THEMES[themeId];
      const wg = def.webgl;
      const pageProfile = PAGE_BACKDROPS[pageId].lighting;

      this.targetBgDeep.set(wg.bgDeep[0], wg.bgDeep[1], wg.bgDeep[2]);
      this.targetBgMid.set(wg.bgMid[0], wg.bgMid[1], wg.bgMid[2]);
      this.targetAccentA.set(wg.accentA[0], wg.accentA[1], wg.accentA[2]);
      this.targetAccentB.set(wg.accentB[0], wg.accentB[1], wg.accentB[2]);
      this.targetPageWeights.set(
        pageProfile.pageWeights[0],
        pageProfile.pageWeights[1],
        pageProfile.pageWeights[2],
        pageProfile.pageWeights[3]
      );
      this.targetIntensity = wg.intensity;
      this.targetAmbientGain = pageProfile.ambientGain;
      this.targetAccentWash = pageProfile.accentWash;
      this.targetBeamStrength = pageProfile.beamStrength;
      this.targetIsLight = def.isLight ? 1 : 0;

      const material = new THREE.ShaderMaterial({
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        transparent: true,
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
          uAmbientGain: { value: this.targetAmbientGain },
          uAccentWash: { value: this.targetAccentWash },
          uBeamStrength: { value: this.targetBeamStrength },
          uBass: { value: 0 },
          uMid: { value: 0 },
          uHigh: { value: 0 },
          uDeckA: { value: 0 },
          uDeckB: { value: 0 },
          uCrossfader: { value: 0.5 },
          uIsLight: { value: this.targetIsLight },
          uGlow: { value: this.targetGlow },
          uDepth: { value: this.targetDepth },
          uPageWeights: { value: this.targetPageWeights.clone() },
        },
      });

      const geometry = new THREE.PlaneGeometry(2, 2);
      const mesh = new THREE.Mesh(geometry, material);
      scene.add(mesh);

      const scrim = this.host.querySelector('.sc-bg-scrim');
      if (scrim) {
        this.host.insertBefore(renderer.domElement, scrim);
      } else {
        this.host.appendChild(renderer.domElement);
      }

      this.renderer = renderer;
      this.scene = scene;
      this.camera = camera;
      this.material = material;
      this.mesh = mesh;
      this.lastRenderMs = performance.now();
      this.dirty = true;

      renderer.render(scene, camera);
    } catch (err) {
      console.warn('WebGL studio stage 2D fallback activated:', err);
      this.renderer = null;
    }
  }

  public setTheme(themeId: ThemeId): void {
    this.activeThemeId = themeId;
    const def = THEMES[themeId];
    const wg = def.webgl;
    this.targetBgDeep.set(wg.bgDeep[0], wg.bgDeep[1], wg.bgDeep[2]);
    this.targetBgMid.set(wg.bgMid[0], wg.bgMid[1], wg.bgMid[2]);
    const a = this.customAccentA ?? wg.accentA;
    const b = this.customAccentB ?? wg.accentB;
    this.targetAccentA.set(a[0], a[1], a[2]);
    this.targetAccentB.set(b[0], b[1], b[2]);
    this.targetIntensity = wg.intensity;
    this.targetIsLight = def.isLight ? 1 : 0;
    this.dirty = true;
    this.idleFrames = 0;
  }

  public setVisualParams(params: WebGLVisualParams): void {
    this.targetGlow = Math.max(0, Math.min(1.5, params.glow));
    this.targetDepth = Math.max(0, Math.min(1.4, params.depth));
    this.animSpeed = Math.max(0, Math.min(2.0, params.animSpeed));
    this.userWebglEnabled = params.enabled;
    this.customAccentA = params.accentAOverride ?? null;
    this.customAccentB = params.accentBOverride ?? null;
    const wg = THEMES[this.activeThemeId].webgl;
    const a = this.customAccentA ?? wg.accentA;
    const b = this.customAccentB ?? wg.accentB;
    this.targetAccentA.set(a[0], a[1], a[2]);
    this.targetAccentB.set(b[0], b[1], b[2]);
    this.syncFallbackState();
    this.dirty = true;
    this.idleFrames = 0;
  }

  public setPage(page: PageBackdropId): void {
    this.currentPage = page;
    const profile = PAGE_BACKDROPS[page].lighting;
    this.targetPageWeights.set(
      profile.pageWeights[0],
      profile.pageWeights[1],
      profile.pageWeights[2],
      profile.pageWeights[3]
    );
    this.targetAmbientGain = profile.ambientGain;
    this.targetAccentWash = profile.accentWash;
    this.targetBeamStrength = profile.beamStrength;
    this.dirty = true;
    this.idleFrames = 0;
  }

  public getPage(): PageBackdropId {
    return this.currentPage;
  }

  public resize(): void {
    if (!this.renderer || !this.material) return;
    const w = Math.max(1, this.host.clientWidth || window.innerWidth);
    const h = Math.max(1, this.host.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 0.75 : Math.min(window.devicePixelRatio || 1, this.thermalDprCap)
    );
    this.renderer.setSize(w, h, false);
    (this.material.uniforms.uResolution.value as THREE.Vector2).set(w, h);
    this.dirty = true;
    this.idleFrames = 0;
  }

  public update(telemetry: StudioStageTelemetry): void {
    if (
      this.disposed ||
      !this.userWebglEnabled ||
      this.reducedMotion ||
      this.contextLost ||
      !this.renderer ||
      !this.scene ||
      !this.camera ||
      !this.material
    ) {
      return;
    }
    this.telemetry = telemetry;

    if (this.isSoftwareGl) {
      if (this.pendingSoftwareDraw) return;
      this.pendingSoftwareDraw = true;
      const didDraw = this.renderStep();
      if (didDraw) {
        this.scheduleSoftwareCooldown();
      } else {
        this.pendingSoftwareDraw = false;
      }
      return;
    }

    this.renderStep();
  }

  private renderStep(): boolean {
    if (!this.renderer || !this.scene || !this.camera || !this.material) return false;

    const now = performance.now();
    const dt = Math.min(0.08, Math.max(0.001, (now - this.lastRenderMs) / 1000));
    this.lastRenderMs = now;

    const u = this.material.uniforms;
    const bgDeepVal = u.uBgDeep.value as THREE.Vector3;
    const bgMidVal = u.uBgMid.value as THREE.Vector3;
    const accAVal = u.uAccentA.value as THREE.Vector3;
    const accBVal = u.uAccentB.value as THREE.Vector3;
    const pageVal = u.uPageWeights.value as THREE.Vector4;

    const hasAudio =
      this.telemetry.playing ||
      this.telemetry.bass > 0.004 ||
      this.telemetry.mid > 0.004 ||
      this.telemetry.deckA > 0.004 ||
      this.telemetry.deckB > 0.004 ||
      u.uBass.value > 0.003 ||
      u.uDeckA.value > 0.003 ||
      u.uDeckB.value > 0.003;

    const pageDelta =
      Math.abs(pageVal.x - this.targetPageWeights.x) +
      Math.abs(pageVal.y - this.targetPageWeights.y) +
      Math.abs(pageVal.z - this.targetPageWeights.z) +
      Math.abs(pageVal.w - this.targetPageWeights.w);

    const themeDelta =
      bgDeepVal.distanceToSquared(this.targetBgDeep) +
      bgMidVal.distanceToSquared(this.targetBgMid) +
      accAVal.distanceToSquared(this.targetAccentA) +
      accBVal.distanceToSquared(this.targetAccentB) +
      pageDelta +
      Math.abs(this.targetIsLight - u.uIsLight.value) +
      Math.abs(this.targetGlow - u.uGlow.value) +
      Math.abs(this.targetDepth - u.uDepth.value) +
      Math.abs(this.targetIntensity - u.uIntensity.value) +
      Math.abs(this.targetAmbientGain - u.uAmbientGain.value) +
      Math.abs(this.targetAccentWash - u.uAccentWash.value) +
      Math.abs(this.targetBeamStrength - u.uBeamStrength.value) +
      Math.abs(this.telemetry.crossfader - u.uCrossfader.value);

    // Zero-GPU idle sleep once transitions settle and audio is quiet
    if (!this.dirty && !hasAudio && themeDelta < 0.0005) {
      if (this.idleFrames >= 3) {
        return false;
      }
      this.idleFrames += 1;
    } else {
      this.idleFrames = 0;
    }
    this.dirty = false;

    if (hasAudio && this.animSpeed > 0.01) {
      this.elapsed += dt * this.animSpeed * (0.75 + this.telemetry.bass * 0.45);
    }

    const themeRate = 1 - Math.exp(-dt * 10.0);
    const audioRate = 1 - Math.exp(-dt * 14.5);

    bgDeepVal.lerp(this.targetBgDeep, themeRate);
    bgMidVal.lerp(this.targetBgMid, themeRate);
    accAVal.lerp(this.targetAccentA, themeRate);
    accBVal.lerp(this.targetAccentB, themeRate);
    pageVal.lerp(this.targetPageWeights, themeRate);

    u.uTime.value = this.elapsed;
    u.uIntensity.value += (this.targetIntensity - u.uIntensity.value) * themeRate;
    u.uAmbientGain.value += (this.targetAmbientGain - u.uAmbientGain.value) * themeRate;
    u.uAccentWash.value += (this.targetAccentWash - u.uAccentWash.value) * themeRate;
    u.uBeamStrength.value += (this.targetBeamStrength - u.uBeamStrength.value) * themeRate;
    u.uIsLight.value += (this.targetIsLight - u.uIsLight.value) * themeRate;
    u.uGlow.value += (this.targetGlow - u.uGlow.value) * themeRate;
    u.uDepth.value += (this.targetDepth - u.uDepth.value) * themeRate;
    u.uBass.value += (this.telemetry.bass - u.uBass.value) * audioRate;
    u.uMid.value += (this.telemetry.mid - u.uMid.value) * audioRate;
    u.uHigh.value += (this.telemetry.high - u.uHigh.value) * audioRate;
    u.uDeckA.value += (this.telemetry.deckA - u.uDeckA.value) * audioRate;
    u.uDeckB.value += (this.telemetry.deckB - u.uDeckB.value) * audioRate;
    u.uCrossfader.value += (this.telemetry.crossfader - u.uCrossfader.value) * audioRate;

    const renderStart = performance.now();
    this.renderer.render(this.scene, this.camera);
    const frameCostMs = performance.now() - renderStart;

    // Sustained-load thermal guardrail: step down DPR if GPU frame cost stays high
    if (!this.isSoftwareGl && this.thermalDprCap > 1) {
      if (frameCostMs > 12 || dt > 0.032) {
        this.slowFrameStreak += 1;
        if (this.slowFrameStreak >= 45) {
          this.thermalDprCap = 1;
          this.slowFrameStreak = 0;
          this.resize();
        }
      } else if (this.slowFrameStreak > 0) {
        this.slowFrameStreak -= 1;
      }
    }
    return true;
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

  public dispose(): void {
    this.disposed = true;
    if (this.swTimerId) {
      window.clearTimeout(this.swTimerId);
      this.swTimerId = 0;
    }
    this.reducedMotionQuery?.removeEventListener?.('change', this.onReducedMotionChange);
    if (this.renderer) {
      this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
      this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    }
    this.mesh?.geometry.dispose();
    this.material?.dispose();
    this.renderer?.domElement.remove();
    this.renderer?.dispose();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.material = null;
    this.mesh = null;
  }
}

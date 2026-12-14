import type { DeckId, DeckRuntimeState } from '../types';
import {
  getEdjSkinDef,
  getJogThemeDef,
  type EdjSkinId,
  type JogThemeId,
} from '../theme/jogPresetRegistry';

export interface JogPalette {
  platterBg: string;
  isLightDisc: boolean;
  grooveStroke: string;
  arcCol: string;
  ringCol: string;
  secondaryCol: string;
  spindleBg: string;
  spindleInk: string;
}

export interface JogVisualOptions {
  skin: EdjSkinId;
  jogTheme: JogThemeId;
  jogColorA: string | null;
  jogColorB: string | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function resolveJogPalette(deckId: DeckId, opts: JogVisualOptions): JogPalette {
  const skinDef = getEdjSkinDef(opts.skin);
  const customCol = deckId === 'A' ? opts.jogColorA : opts.jogColorB;
  const isA = deckId === 'A';

  if (opts.jogTheme === 'auto') {
    const ringCol = customCol ?? (isA ? skinDef.accentA : skinDef.accentB);
    if (opts.skin === 'gold-vinyl') {
      return {
        platterBg:
          'conic-gradient(from 18deg, #fffaf0 0deg, #f3d27a 75deg, #ffffff 155deg, #e5be5c 240deg, #fef3c7 315deg, #fffaf0 360deg)',
        isLightDisc: true,
        grooveStroke: 'rgba(146,64,14,0.16)',
        arcCol: ringCol,
        ringCol,
        secondaryCol: 'rgba(180,83,9,0.28)',
        spindleBg: '#fffdf5',
        spindleInk: '#78350f',
      };
    }
    if (opts.skin === 'warm-milk') {
      return {
        platterBg:
          'conic-gradient(from 15deg, #fff5f8 0deg, #fbcfe8 80deg, #ffffff 165deg, #fecdd3 245deg, #fff1f5 320deg, #fff5f8 360deg)',
        isLightDisc: true,
        grooveStroke: 'rgba(159,18,57,0.13)',
        arcCol: ringCol,
        ringCol,
        secondaryCol: 'rgba(236,72,153,0.25)',
        spindleBg: '#ffffff',
        spindleInk: '#9f1239',
      };
    }
    if (opts.skin === 'diamond-mint') {
      return {
        platterBg:
          'conic-gradient(from 30deg, #f0fdf9 0deg, #a7f3d0 80deg, #ffffff 165deg, #bae6fd 250deg, #ecfdf5 320deg, #f0fdf9 360deg)',
        isLightDisc: true,
        grooveStroke: 'rgba(6,95,70,0.13)',
        arcCol: ringCol,
        ringCol,
        secondaryCol: 'rgba(5,150,105,0.25)',
        spindleBg: '#ffffff',
        spindleInk: '#065f46',
      };
    }
    if (opts.skin === 'chrome-v4') {
      return {
        platterBg:
          'conic-gradient(from 38deg, #f8fafc 0deg, #d7e0ec 78deg, #ffffff 158deg, #cbd5e1 240deg, #ffffff 315deg, #f8fafc 360deg)',
        isLightDisc: true,
        grooveStroke: 'rgba(15,23,42,0.14)',
        arcCol: ringCol,
        ringCol,
        secondaryCol: 'rgba(37,99,235,0.24)',
        spindleBg: '#ffffff',
        spindleInk: '#0f172a',
      };
    }
    if (opts.skin === 'midnight-violet') {
      return {
        platterBg:
          'conic-gradient(from 40deg, #f5f3ff 0deg, #c7d2fe 80deg, #ffffff 165deg, #e9d5ff 250deg, #eef2ff 320deg, #f5f3ff 360deg)',
        isLightDisc: true,
        grooveStroke: 'rgba(67,56,202,0.14)',
        arcCol: ringCol,
        ringCol,
        secondaryCol: 'rgba(79,70,229,0.25)',
        spindleBg: '#ffffff',
        spindleInk: '#312e81',
      };
    }
    if (!skinDef.isLight) {
      return {
        platterBg:
          'conic-gradient(from 25deg, #1e2430 0deg, #0d1017 85deg, #272f3d 165deg, #0a0d13 245deg, #222936 320deg, #1e2430 360deg)',
        isLightDisc: false,
        grooveStroke: 'rgba(255,255,255,0.12)',
        arcCol: ringCol,
        ringCol,
        secondaryCol: 'rgba(255,255,255,0.25)',
        spindleBg: '#0f131b',
        spindleInk: '#f8fafc',
      };
    }
    // Pure White Porcelain flagship platter
    return {
      platterBg:
        'conic-gradient(from 20deg, #ffffff 0deg, #edf2f8 72deg, #ffffff 148deg, #e6edf6 228deg, #ffffff 305deg, #f0f4fa 360deg)',
      isLightDisc: true,
      grooveStroke: 'rgba(15,23,42,0.11)',
      arcCol: ringCol,
      ringCol,
      secondaryCol: 'rgba(15,23,42,0.2)',
      spindleBg: '#ffffff',
      spindleInk: '#0f172a',
    };
  }

  const jt = getJogThemeDef(opts.jogTheme);
  const ringCol = customCol ?? (isA ? jt.ringA : jt.ringB);
  return {
    platterBg: jt.platterBg,
    isLightDisc: jt.isLightDisc,
    grooveStroke: jt.grooveStroke,
    arcCol: customCol ?? (isA ? jt.arcA : jt.arcB),
    ringCol,
    secondaryCol: isA ? jt.secondaryA : jt.secondaryB,
    spindleBg: jt.spindleBg,
    spindleInk: jt.spindleInk,
  };
}

export function buildPlatterSvg(deckId: DeckId, pal: JogPalette): string {
  const rimId = `platterRim${deckId}`;
  const vinylId = `platterVinyl${deckId}`;
  const markerCol = pal.ringCol;
  const tickCol = pal.isLightDisc ? 'rgba(15,23,42,0.24)' : 'rgba(255,255,255,0.28)';
  const strobeDotCol = pal.isLightDisc ? 'rgba(15,23,42,0.3)' : 'rgba(226,232,240,0.44)';
  const strobeDotSub = pal.isLightDisc ? 'rgba(15,23,42,0.15)' : 'rgba(226,232,240,0.2)';
  const rimA = pal.isLightDisc ? '#ffffff' : '#334155';
  const rimB = pal.isLightDisc ? '#cbd5e1' : '#0f172a';

  // 48 precision edjing/Technics strobe dots around outer machined bevel
  const strobeDots = Array.from({ length: 48 }, (_, i) => {
    const angle = (i / 48) * Math.PI * 2 - Math.PI / 2;
    const major = i % 2 === 0;
    const x1 = (160 + Math.cos(angle) * 149).toFixed(1);
    const y1 = (160 + Math.sin(angle) * 149).toFixed(1);
    const x2 = (160 + Math.cos(angle) * 143.5).toFixed(1);
    const y2 = (160 + Math.sin(angle) * 143.5).toFixed(1);
    return major
      ? `<circle cx="${x1}" cy="${y1}" r="2.1" fill="${strobeDotCol}"/><circle cx="${x2}" cy="${y2}" r="1.15" fill="${strobeDotSub}"/>`
      : `<circle cx="${x1}" cy="${y1}" r="1.3" fill="${strobeDotSub}"/>`;
  }).join('');

  // Authentic multi-band 12" vinyl micro-grooves
  const grooves = [136, 131, 126, 121, 115, 110, 105, 99, 94, 89, 83, 78, 73, 67, 62]
    .map((r, i) => {
      const isTrackGap = i === 3 || i === 7 || i === 11;
      return `<circle cx="160" cy="160" r="${r}" fill="none" stroke="${pal.grooveStroke}" stroke-width="${
        isTrackGap ? 1.4 : 0.75
      }" stroke-opacity="${isTrackGap ? 1 : 0.78}"/>`;
    })
    .join('');

  return `
    <svg class="artss-platter-svg" xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320" aria-hidden="true">
      <defs>
        <linearGradient id="${rimId}" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="${rimA}"/>
          <stop offset="50%" stop-color="${rimB}"/>
          <stop offset="100%" stop-color="${rimA}"/>
        </linearGradient>
        <radialGradient id="${vinylId}" cx="50%" cy="50%" r="50%">
          <stop offset="60%" stop-color="rgba(0,0,0,0)"/>
          <stop offset="88%" stop-color="${pal.isLightDisc ? 'rgba(15,23,42,0.04)' : 'rgba(0,0,0,0.32)'}"/>
          <stop offset="100%" stop-color="${pal.isLightDisc ? 'rgba(15,23,42,0.11)' : 'rgba(0,0,0,0.52)'}"/>
        </radialGradient>
      </defs>
      <circle cx="160" cy="160" r="157" fill="none" stroke="url(#${rimId})" stroke-width="5"/>
      <circle cx="160" cy="160" r="140" fill="url(#${vinylId})"/>
      ${strobeDots}
      ${grooves}
      <line x1="160" y1="20" x2="160" y2="56" stroke="${markerCol}" stroke-width="4.5" stroke-linecap="round"/>
      <circle cx="160" cy="20" r="3.4" fill="${markerCol}"/>
      <line x1="160" y1="278" x2="160" y2="294" stroke="${tickCol}" stroke-width="2" stroke-linecap="round"/>
      <line x1="26" y1="160" x2="42" y2="160" stroke="${tickCol}" stroke-width="2" stroke-linecap="round"/>
      <line x1="278" y1="160" x2="294" y2="160" stroke="${tickCol}" stroke-width="2" stroke-linecap="round"/>
    </svg>
  `;
}

export function buildTonearmSvg(deckId: DeckId, isLight: boolean, accentHex: string): string {
  const metalId = `tonearmMetal${deckId}`;
  const baseOuter = isLight ? '#eef2f7' : '#1e2430';
  const baseInner = isLight ? '#ffffff' : '#0d1016';
  const baseStroke = isLight ? 'rgba(15,23,42,0.14)' : 'rgba(255,255,255,0.18)';
  const tubeA = isLight ? '#ffffff' : '#cbd5e1';
  const tubeB = isLight ? '#94a3b8' : '#475569';
  const headBg = isLight ? '#1e293b' : '#0f172a';
  const headStroke = isLight ? '#64748b' : '#64748b';

  return `
    <svg class="artss-tonearm-svg" xmlns="http://www.w3.org/2000/svg" width="92" height="196" viewBox="0 0 92 196" aria-hidden="true">
      <defs>
        <linearGradient id="${metalId}" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="${tubeA}"/>
          <stop offset="55%" stop-color="${tubeB}"/>
          <stop offset="100%" stop-color="${tubeA}"/>
        </linearGradient>
      </defs>
      <rect x="50" y="6" width="18" height="14" rx="4" fill="${headBg}" stroke="${headStroke}" stroke-width="1.2"/>
      <circle cx="59" cy="36" r="22" fill="${baseOuter}" stroke="${baseStroke}" stroke-width="1.5"/>
      <circle cx="59" cy="36" r="14" fill="${baseInner}" stroke="${baseStroke}" stroke-width="1.2"/>
      <circle cx="59" cy="36" r="5.5" fill="url(#${metalId})"/>
      <path d="M59 42 C60 88, 56 118, 43 148 L36 164" fill="none" stroke="rgba(15,23,42,0.16)" stroke-width="6.5" stroke-linecap="round"/>
      <path d="M59 42 C60 88, 56 118, 43 148 L36 164" fill="none" stroke="url(#${metalId})" stroke-width="4.4" stroke-linecap="round"/>
      <g transform="translate(33 166) rotate(24)">
        <rect x="-7" y="-6" width="14" height="24" rx="3.5" fill="${headBg}" stroke="${headStroke}" stroke-width="1.2"/>
        <rect x="-4" y="12" width="8" height="4.2" rx="1.5" fill="${accentHex}"/>
        <line x1="7" y1="2" x2="13" y2="-2" stroke="${tubeA}" stroke-width="1.8" stroke-linecap="round"/>
      </g>
    </svg>
  `;
}

/**
 * Zero-Reflow Jog Ring Renderer:
 * Uses ResizeObserver-cached CSS dimensions (`cssSize`) instead of calling
 * `getBoundingClientRect()` on every animation frame, unlocking locked 60-120 FPS on iPhone!
 */
export function drawJogRingCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  deckId: DeckId,
  deck: DeckRuntimeState,
  opts: JogVisualOptions,
  lastSig: string,
  cssSize: number
): string {
  if (cssSize < 24) return lastSig;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(cssSize * dpr);
  const h = w;

  let effectiveSig = lastSig;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    effectiveSig = '';
  }

  const progress = deck.duration > 0 ? clamp(deck.currentTime / deck.duration, 0, 1) : 0;
  const beatBucket = Math.round(deck.beatPhase * 20);
  const progBucket = Math.round(progress * 180);
  const pal = resolveJogPalette(deckId, opts);
  const nextSig = `${w}|${progBucket}|${beatBucket}|${deck.isPlaying ? 1 : 0}|${deck.loopBeats}|${opts.skin}|${opts.jogTheme}|${pal.ringCol}`;
  if (effectiveSig === nextSig) return nextSig;

  ctx.save();
  ctx.scale(dpr, dpr);
  const cx = cssSize / 2;
  const cy = cssSize / 2;
  ctx.clearRect(0, 0, cssSize, cssSize);

  const outerR = cssSize * 0.488;
  const ringR = cssSize * 0.464;
  const isLight = getEdjSkinDef(opts.skin).isLight;

  const tickBase = isLight ? 'rgba(15, 23, 42, 0.1)' : 'rgba(255, 255, 255, 0.1)';
  const tickMajor = isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(255, 255, 255, 0.3)';
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
    const major = i % 5 === 0;
    const r0 = outerR - (major ? 4.2 : 2.2);
    const r1 = outerR;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.strokeStyle = major ? tickMajor : tickBase;
    ctx.lineWidth = major ? 1.25 : 0.8;
    ctx.stroke();
  }

  // Subtle recessed ring track
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // Active progress arc
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.max(0.03, progress) * Math.PI * 2;
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, startAngle, endAngle);
  ctx.strokeStyle = pal.arcCol;
  ctx.lineWidth = deck.isPlaying ? 3.8 : 2.8;
  ctx.lineCap = 'round';
  ctx.stroke();

  // Live beat-phase sweep pulse
  if (deck.isPlaying || deck.loopBeats > 0) {
    const beatSweep = deck.loopBeats > 0 ? Math.PI * 0.45 : Math.PI * 0.16;
    const beatStart = startAngle + deck.beatPhase * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, beatStart, beatStart + beatSweep);
    ctx.strokeStyle = pal.ringCol;
    ctx.lineWidth = 4.6;
    ctx.lineCap = 'round';
    ctx.globalAlpha = deck.loopBeats > 0 ? 0.95 : 0.72;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // 12 o'clock origin dot
  ctx.beginPath();
  ctx.arc(cx, cy - ringR, deck.isPlaying ? 3.6 : 2.6, 0, Math.PI * 2);
  ctx.fillStyle = pal.ringCol;
  ctx.fill();

  ctx.restore();
  return nextSig;
}

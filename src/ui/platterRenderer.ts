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
    const isWhiteSkin = opts.skin === 'pure-white';
    const defaultRing = isA ? skinDef.accentA : skinDef.accentB;
    const ringCol = customCol ?? defaultRing;
    return {
      platterBg: isWhiteSkin
        ? 'radial-gradient(circle at 34% 28%, #ffffff 0%, #f1f5f9 52%, #dce3ee 100%)'
        : opts.skin === 'gold-vinyl'
          ? 'radial-gradient(circle at 34% 28%, #3a2b10 0%, #171106 60%, #090703 100%)'
          : opts.skin === 'chrome-v4'
            ? 'radial-gradient(circle at 34% 28%, #343b47 0%, #1c2028 58%, #0e1015 100%)'
            : 'radial-gradient(circle at 34% 28%, #1c2028 0%, #0e1015 62%, #060708 100%)',
      isLightDisc: isWhiteSkin,
      grooveStroke: isWhiteSkin ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.1)',
      arcCol: ringCol,
      ringCol,
      secondaryCol: isWhiteSkin ? 'rgba(15,23,42,0.22)' : 'rgba(255,255,255,0.28)',
      spindleBg: isWhiteSkin ? '#ffffff' : '#0a0b0e',
      spindleInk: isWhiteSkin ? '#0f172a' : '#f8fafc',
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
  const id = `platterSheen${deckId}`;
  const sheenA = pal.isLightDisc ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.14)';
  const sheenB = pal.isLightDisc ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.01)';
  const markerCol = pal.ringCol;
  const tickCol = pal.isLightDisc ? 'rgba(15,23,42,0.22)' : 'rgba(255,255,255,0.22)';

  const grooves = [140, 132, 124, 116, 108, 100, 92, 84, 76, 68]
    .map(
      (r, i) =>
        `<circle cx="160" cy="160" r="${r}" fill="none" stroke="${pal.grooveStroke}" stroke-width="${
          i % 3 === 0 ? 1.15 : 0.75
        }"/>`
    )
    .join('');

  return `
    <svg class="artss-platter-svg" xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320" aria-hidden="true">
      <defs>
        <linearGradient id="${id}" x1="15%" y1="10%" x2="85%" y2="90%">
          <stop offset="0%" stop-color="${sheenA}"/>
          <stop offset="45%" stop-color="${sheenB}"/>
          <stop offset="55%" stop-color="${sheenA}" stop-opacity="0.45"/>
          <stop offset="100%" stop-color="${sheenB}"/>
        </linearGradient>
      </defs>
      <circle cx="160" cy="160" r="154" fill="url(#${id})"/>
      ${grooves}
      <line x1="160" y1="12" x2="160" y2="34" stroke="${markerCol}" stroke-width="4" stroke-linecap="round"/>
      <line x1="160" y1="286" x2="160" y2="298" stroke="${tickCol}" stroke-width="2" stroke-linecap="round"/>
      <line x1="22" y1="160" x2="34" y2="160" stroke="${tickCol}" stroke-width="2" stroke-linecap="round"/>
      <line x1="286" y1="160" x2="298" y2="160" stroke="${tickCol}" stroke-width="2" stroke-linecap="round"/>
    </svg>
  `;
}

export function drawJogRingCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  deckId: DeckId,
  deck: DeckRuntimeState,
  opts: JogVisualOptions,
  lastSig: string
): string {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return lastSig;

  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  let effectiveSig = lastSig;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    effectiveSig = '';
  }

  const progress = deck.duration > 0 ? clamp(deck.currentTime / deck.duration, 0, 1) : 0;
  const beatBucket = Math.round(deck.beatPhase * 24);
  const progBucket = Math.round(progress * 240);
  const pal = resolveJogPalette(deckId, opts);
  const nextSig = `${w}x${h}|${progBucket}|${beatBucket}|${deck.isPlaying ? 1 : 0}|${deck.loopBeats}|${opts.skin}|${opts.jogTheme}|${pal.ringCol}`;
  if (effectiveSig === nextSig) return nextSig;

  ctx.save();
  ctx.scale(dpr, dpr);
  const size = Math.min(rect.width, rect.height);
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  ctx.clearRect(0, 0, rect.width, rect.height);

  const outerR = size * 0.488;
  const ringR = size * 0.464;
  const isLight = getEdjSkinDef(opts.skin).isLight;

  const tickBase = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.12)';
  const tickMajor = isLight ? 'rgba(15, 23, 42, 0.34)' : 'rgba(255, 255, 255, 0.32)';
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
    const major = i % 5 === 0;
    const r0 = outerR - (major ? 4.5 : 2.5);
    const r1 = outerR;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.strokeStyle = major ? tickMajor : tickBase;
    ctx.lineWidth = major ? 1.3 : 0.85;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.max(0.04, progress) * Math.PI * 2;
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, startAngle, endAngle);
  ctx.strokeStyle = pal.arcCol;
  ctx.lineWidth = deck.isPlaying ? 3.5 : 2.6;
  ctx.lineCap = 'round';
  ctx.stroke();

  if (deck.isPlaying || deck.loopBeats > 0) {
    const beatSweep = deck.loopBeats > 0 ? Math.PI * 0.45 : Math.PI * 0.14;
    const beatStart = startAngle + deck.beatPhase * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, beatStart, beatStart + beatSweep);
    ctx.strokeStyle = pal.ringCol;
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.globalAlpha = deck.loopBeats > 0 ? 0.95 : 0.65;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  ctx.beginPath();
  ctx.arc(cx, cy - ringR, deck.isPlaying ? 3.4 : 2.6, 0, Math.PI * 2);
  ctx.fillStyle = pal.ringCol;
  ctx.fill();

  ctx.restore();
  return nextSig;
}

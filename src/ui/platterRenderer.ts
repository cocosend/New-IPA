import type { DeckId, DeckRuntimeState } from '../types';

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
  skin: string;
  jogTheme: string;
  jogColorA: string | null;
  jogColorB: string | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function resolveJogPalette(deckId: DeckId, opts: JogVisualOptions): JogPalette {
  const customCol = deckId === 'A' ? opts.jogColorA : opts.jogColorB;
  const isA = deckId === 'A';
  const ringCol = customCol ?? (isA ? '#0066ff' : '#e11d48');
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

export function buildPlatterSvg(deckId: DeckId, pal: JogPalette): string {
  const rimId = `platterRim${deckId}`;
  const vinylId = `platterVinyl${deckId}`;
  const markerCol = pal.ringCol;
  const tickCol = 'rgba(15,23,42,0.24)';
  const strobeDotCol = 'rgba(15,23,42,0.3)';
  const strobeDotSub = 'rgba(15,23,42,0.15)';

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
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="50%" stop-color="#cbd5e1"/>
          <stop offset="100%" stop-color="#ffffff"/>
        </linearGradient>
        <radialGradient id="${vinylId}" cx="50%" cy="50%" r="50%">
          <stop offset="60%" stop-color="rgba(0,0,0,0)"/>
          <stop offset="88%" stop-color="rgba(15,23,42,0.04)"/>
          <stop offset="100%" stop-color="rgba(15,23,42,0.11)"/>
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

export function buildTonearmSvg(deckId: DeckId, _isLight: boolean, accentHex: string): string {
  const metalId = `tonearmMetal${deckId}`;
  return `
    <svg class="artss-tonearm-svg" xmlns="http://www.w3.org/2000/svg" width="92" height="196" viewBox="0 0 92 196" aria-hidden="true">
      <defs>
        <linearGradient id="${metalId}" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="55%" stop-color="#94a3b8"/>
          <stop offset="100%" stop-color="#ffffff"/>
        </linearGradient>
      </defs>
      <rect x="50" y="6" width="18" height="14" rx="4" fill="#1e293b" stroke="#64748b" stroke-width="1.2"/>
      <circle cx="59" cy="36" r="22" fill="#eef2f7" stroke="rgba(15,23,42,0.14)" stroke-width="1.5"/>
      <circle cx="59" cy="36" r="14" fill="#ffffff" stroke="rgba(15,23,42,0.14)" stroke-width="1.2"/>
      <circle cx="59" cy="36" r="5.5" fill="url(#${metalId})"/>
      <path d="M59 42 C60 88, 56 118, 43 148 L36 164" fill="none" stroke="rgba(15,23,42,0.16)" stroke-width="6.5" stroke-linecap="round"/>
      <path d="M59 42 C60 88, 56 118, 43 148 L36 164" fill="none" stroke="url(#${metalId})" stroke-width="4.4" stroke-linecap="round"/>
      <g transform="translate(33 166) rotate(24)">
        <rect x="-7" y="-6" width="14" height="24" rx="3.5" fill="#1e293b" stroke="#64748b" stroke-width="1.2"/>
        <rect x="-4" y="12" width="8" height="4.2" rx="1.5" fill="${accentHex}"/>
        <line x1="7" y1="2" x2="13" y2="-2" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/>
      </g>
    </svg>
  `;
}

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
  const nextSig = `${w}|${progBucket}|${beatBucket}|${deck.isPlaying ? 1 : 0}|${deck.loopBeats}|${pal.ringCol}`;
  if (effectiveSig === nextSig) return nextSig;

  ctx.save();
  ctx.scale(dpr, dpr);
  const cx = cssSize / 2;
  const cy = cssSize / 2;
  ctx.clearRect(0, 0, cssSize, cssSize);

  const outerR = cssSize * 0.488;
  const ringR = cssSize * 0.464;

  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
    const major = i % 5 === 0;
    const r0 = outerR - (major ? 4.2 : 2.2);
    const r1 = outerR;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.strokeStyle = major ? 'rgba(15, 23, 42, 0.28)' : 'rgba(15, 23, 42, 0.1)';
    ctx.lineWidth = major ? 1.25 : 0.8;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.06)';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.max(0.03, progress) * Math.PI * 2;
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, startAngle, endAngle);
  ctx.strokeStyle = pal.arcCol;
  ctx.lineWidth = deck.isPlaying ? 3.8 : 2.8;
  ctx.lineCap = 'round';
  ctx.stroke();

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

  ctx.beginPath();
  ctx.arc(cx, cy - ringR, deck.isPlaying ? 3.6 : 2.6, 0, Math.PI * 2);
  ctx.fillStyle = pal.ringCol;
  ctx.fill();

  ctx.restore();
  return nextSig;
}

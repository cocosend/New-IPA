/**
 * ARTSS DJ CREATOR — Platform Classifier & Ambient GPU Budget (Step 15)
 *
 * Pure, testable platform detection & DPR budget math (0 side effects, 0 any):
 * - Separates 'iphone' (including iPod Touch), 'ipad' (including iPadOS desktop UA Macintosh + maxTouchPoints > 1),
 *   'android', and 'desktop'.
 * - `proMotionTouchBoostEligible` is STRICTLY true ONLY on 'iphone' (false on iPad due to touch-tracking drop,
 *   false on Android due to Canvas degradation, false on Desktop).
 * - Mobile ambient canvas DPR is capped at <= 1.0 across all tiers (9x VRAM & fill-rate savings vs DPR 3.0).
 */

import type { PerformanceTier } from '../../core/PerformanceGuard';

export type PlatformClass = 'iphone' | 'ipad' | 'android' | 'desktop';

export interface PlatformProbeInput {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
  readonly isNativeIos?: boolean;
}

export interface PlatformProfile {
  readonly platformClass: PlatformClass;
  readonly isIos: boolean;
  readonly isMobile: boolean;
  readonly supportsTaptic: boolean;
  readonly proMotionTouchBoostEligible: boolean;
}

/**
 * Pure deterministic classifier for iPhone / iPad / Android / Desktop.
 */
export function detectPlatformProfile(input?: PlatformProbeInput): PlatformProfile {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const ua = input?.userAgent ?? nav?.userAgent ?? '';
  const platform = input?.platform ?? nav?.platform ?? '';
  const maxTouchPoints = input?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
  const isNativeIos = Boolean(input?.isNativeIos);

  const isIpadUa = /iPad/i.test(ua);
  const isIpadDesktopUa = platform === 'MacIntel' && maxTouchPoints > 1;
  const isIphoneUa = /iPhone|iPod/i.test(ua);
  const isAndroidUa = /Android/i.test(ua);

  let platformClass: PlatformClass;
  if (isIpadUa || isIpadDesktopUa) {
    platformClass = 'ipad';
  } else if (isIphoneUa) {
    platformClass = 'iphone';
  } else if (isAndroidUa) {
    platformClass = 'android';
  } else if (isNativeIos) {
    platformClass = 'iphone';
  } else {
    platformClass = 'desktop';
  }

  const isIos = platformClass === 'iphone' || platformClass === 'ipad' || isNativeIos;
  const isMobile = platformClass === 'iphone' || platformClass === 'ipad' || platformClass === 'android';
  const supportsTaptic = platformClass === 'iphone';
  // Strictly iPhone only — iPad suffers touch-tracking loss and Android suffers Canvas degradation
  const proMotionTouchBoostEligible = platformClass === 'iphone';

  return {
    platformClass,
    isIos,
    isMobile,
    supportsTaptic,
    proMotionTouchBoostEligible,
  };
}

/**
 * Hard ambient backdrop DPR ceiling:
 * - Mobile (iPhone / iPad / Android): strictly <= 1.0 in ALL tiers (9x VRAM cut vs DPR 3.0).
 * - Desktop: <= 1.25 in ultra, <= 1.0 in balanced/eco.
 */
export function computeAmbientDpr(
  profile: PlatformProfile,
  tier: PerformanceTier,
  rawDpr: number
): number {
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  if (profile.isMobile) {
    return Math.min(safeDpr, 1.0);
  }
  const cap = tier === 'ultra' ? 1.25 : 1.0;
  return Number(Math.min(safeDpr, cap).toFixed(2));
}

/**
 * Double-buffered RGBA8 VRAM estimate (MB) for a canvas of given CSS size and DPR.
 */
export function estimateDoubleBufferedVramMb(
  cssWidth: number,
  cssHeight: number,
  dpr: number
): number {
  if (
    !Number.isFinite(cssWidth) ||
    !Number.isFinite(cssHeight) ||
    !Number.isFinite(dpr) ||
    cssWidth <= 0 ||
    cssHeight <= 0 ||
    dpr <= 0
  ) {
    return 0;
  }
  const pxW = Math.max(1, Math.round(cssWidth * dpr));
  const pxH = Math.max(1, Math.round(cssHeight * dpr));
  const bytes = 2 * pxW * pxH * 4;
  return Number((bytes / (1024 * 1024)).toFixed(3));
}

/**
 * Applies `.plat-ios`, `.plat-iphone` / `.plat-ipad` / `.plat-android` classes to `document.documentElement`
 * and returns a cleanup function for `dispose()`.
 */
export function applyPlatformClasses(
  root: HTMLElement | null | undefined,
  profile: PlatformProfile
): () => void {
  if (!root) {
    return () => {};
  }
  const added: string[] = [];
  if (profile.isIos) {
    root.classList.add('plat-ios');
    added.push('plat-ios');
  }
  if (profile.platformClass === 'iphone') {
    root.classList.add('plat-iphone');
    added.push('plat-iphone');
  } else if (profile.platformClass === 'ipad') {
    root.classList.add('plat-ipad');
    added.push('plat-ipad');
  } else if (profile.platformClass === 'android') {
    root.classList.add('plat-android');
    added.push('plat-android');
  }
  return () => {
    for (let i = 0; i < added.length; i++) {
      root.classList.remove(added[i]);
    }
  };
}

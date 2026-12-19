import { DjReleaseEngine, type EngineDiagnostics } from './audio/DjReleaseEngine';
import { performanceGuard } from './core/PerformanceGuard';
import { DjReleaseUI } from './ui/DjReleaseUI';

interface ArtssDiagnosticHook {
  __ARTSS_DIAG__?: () => Readonly<EngineDiagnostics>;
}

// Suppress benign ResizeObserver loop notifications in mobile Safari / Chromium
window.addEventListener(
  'error',
  (event) => {
    const msg = event.message || '';
    if (
      msg.includes('ResizeObserver loop completed with undelivered notifications') ||
      msg.includes('ResizeObserver loop limit exceeded')
    ) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  },
  true
);

let started = false;

function startReleaseApp(): void {
  if (started) return;
  started = true;

  const engine = new DjReleaseEngine();
  const ui = new DjReleaseUI(engine);
  (globalThis as unknown as ArtssDiagnosticHook).__ARTSS_DIAG__ = () => engine.getDiagnostics();

  const lifecycleAbort = new AbortController();
  const sig = lifecycleAbort.signal;

  // Layer 3 Bootstrap owns iOS Safari / Capacitor DOM gesture & visibility lifecycle
  // so Layer 1 AudioCore stays 100% DOM-free while audio unlocks reliably on first touch.
  const unlockOnGesture = (): void => {
    engine.unlockAudioForMobileGesture();
  };
  const gestureOpts: AddEventListenerOptions = { passive: true, capture: true, signal: sig };
  window.addEventListener('pointerdown', unlockOnGesture, gestureOpts);
  window.addEventListener('touchstart', unlockOnGesture, gestureOpts);
  window.addEventListener('touchend', unlockOnGesture, gestureOpts);
  window.addEventListener('click', unlockOnGesture, gestureOpts);
  window.addEventListener('keydown', unlockOnGesture, { passive: true, signal: sig });

  // Background-tab / iOS app-switch protection:
  // Pauses rAF UI rendering cleanly when hidden (0% UI/GPU overhead) while AudioCore + Worker
  // LookaheadScheduler continue smoothly; resumes AudioContext & visual loop on return.
  const syncVisibility = (): void => {
    const hidden = document.hidden;
    performanceGuard.setBackgrounded(hidden);
    ui.setBackgroundPaused(hidden);
    if (!hidden) {
      void engine.resumeAudio();
    }
  };
  document.addEventListener('visibilitychange', syncVisibility, { signal: sig });
  window.addEventListener(
    'pageshow',
    () => {
      performanceGuard.setBackgrounded(false);
      ui.setBackgroundPaused(false);
      void engine.resumeAudio();
    },
    { signal: sig }
  );
  window.addEventListener(
    'pagehide',
    () => {
      performanceGuard.setBackgrounded(true);
      ui.setBackgroundPaused(true);
    },
    { signal: sig }
  );
  window.addEventListener(
    'beforeunload',
    () => {
      lifecycleAbort.abort();
      ui.dispose();
      engine.dispose();
    },
    { once: true }
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startReleaseApp);
} else {
  startReleaseApp();
}

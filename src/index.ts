import { DjReleaseEngine } from './audio/DjReleaseEngine';
import { DjReleaseUI } from './ui/DjReleaseUI';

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
  new DjReleaseUI(engine);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startReleaseApp);
} else {
  startReleaseApp();
}

import { SpectralCockpitEngine } from './audio/SpectralCockpitEngine';
import { SpectralCockpitUI } from './ui/SpectralCockpitUI';

// Prevent benign browser ResizeObserver delivery warnings from surfacing as uncaught errors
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

function startSpectralCockpitApp(): void {
  if (started) return;
  started = true;

  const engine = new SpectralCockpitEngine();
  new SpectralCockpitUI(engine);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startSpectralCockpitApp);
} else {
  startSpectralCockpitApp();
}



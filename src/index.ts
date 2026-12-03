import { SpectralCockpitEngine } from './audio/SpectralCockpitEngine';
import { SpectralCockpitUI } from './ui/SpectralCockpitUI';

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


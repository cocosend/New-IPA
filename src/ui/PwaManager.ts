import { registerSW } from 'virtual:pwa-register';
import { isCapacitorNativePlatform } from '../platform/capacitorRuntime';

export function isNativeCapacitorWebView(): boolean {
  if (isCapacitorNativePlatform()) return true;
  if (typeof window !== 'undefined' && window.location?.protocol === 'capacitor:') {
    return true;
  }
  return false;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface NavigatorStandalone extends Navigator {
  standalone?: boolean;
}

export interface PwaStatusSnapshot {
  readonly isInstallable: boolean;
  readonly isInstalled: boolean;
  readonly isIOS: boolean;
  readonly isOnline: boolean;
  readonly needsRefresh: boolean;
  readonly offlineReady: boolean;
}

type PwaListener = (snapshot: PwaStatusSnapshot) => void;

export class PwaManager {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private isInstalled = false;
  private readonly isIOS: boolean;
  private isOnline = true;
  private needsRefresh = false;
  private offlineReady = false;
  private updateSwFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
  private readonly listeners = new Set<PwaListener>();
  private readonly abort = new AbortController();

  constructor() {
    this.isInstalled = isNativeCapacitorWebView() || this.detectStandalone();
    this.isIOS = this.detectIOS();
    this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

    const sig = this.abort.signal;

    window.addEventListener(
      'beforeinstallprompt',
      (e: Event) => {
        e.preventDefault();
        this.deferredPrompt = e as BeforeInstallPromptEvent;
        this.emit();
      },
      { signal: sig }
    );

    window.addEventListener(
      'appinstalled',
      () => {
        this.isInstalled = true;
        this.deferredPrompt = null;
        this.emit();
      },
      { signal: sig }
    );

    window.addEventListener(
      'online',
      () => {
        this.isOnline = true;
        this.emit();
      },
      { signal: sig }
    );

    window.addEventListener(
      'offline',
      () => {
        this.isOnline = false;
        this.emit();
      },
      { signal: sig }
    );

    try {
      const mql = window.matchMedia('(display-mode: standalone)');
      mql.addEventListener(
        'change',
        (ev: MediaQueryListEvent) => {
          if (ev.matches) {
            this.isInstalled = true;
            this.deferredPrompt = null;
            this.emit();
          }
        },
        { signal: sig }
      );
    } catch {
      // ignore older matchMedia implementations
    }

    this.registerServiceWorker();
  }

  private detectStandalone(): boolean {
    try {
      const mq = window.matchMedia('(display-mode: standalone)').matches;
      const navStandalone = (window.navigator as NavigatorStandalone).standalone === true;
      return mq || navStandalone;
    } catch {
      return false;
    }
  }

  private detectIOS(): boolean {
    try {
      const ua = window.navigator.userAgent.toLowerCase();
      if (/iphone|ipad|ipod/.test(ua)) return true;
      // iPadOS 13+ reports Macintosh with touch points
      return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    } catch {
      return false;
    }
  }

  private cleanupStaleNativeServiceWorkers(): void {
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        void navigator.serviceWorker
          .getRegistrations()
          .then((regs) => {
            for (const reg of regs) {
              void reg.unregister().catch(() => {});
            }
          })
          .catch(() => {});
      }
    } catch {
      // ignore WKWebView SW cleanup restrictions
    }
    try {
      if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        void caches
          .keys()
          .then((keys) => {
            for (const key of keys) {
              if (
                key.includes('workbox') ||
                key.includes('precache') ||
                key.includes('vite-pwa')
              ) {
                void caches.delete(key).catch(() => {});
              }
            }
          })
          .catch(() => {});
      }
    } catch {
      // ignore CacheStorage cleanup restrictions
    }
  }

  private registerServiceWorker(): void {
    try {
      // Native Capacitor WKWebView serves all assets locally from App.app/public/.
      // Never register a Service Worker there; unregister any stale SW so updates take effect immediately.
      if (isNativeCapacitorWebView()) {
        this.cleanupStaleNativeServiceWorkers();
        return;
      }
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
      if (!import.meta.env.PROD) {
        void navigator.serviceWorker
          .getRegistrations()
          .then((regs) => {
            for (const reg of regs) {
              const url = reg.active?.scriptURL ?? reg.installing?.scriptURL ?? reg.waiting?.scriptURL ?? '';
              if (url.includes('dev-sw')) {
                void reg.unregister().catch(() => {});
              }
            }
          })
          .catch(() => {});
        return;
      }
      this.updateSwFn = registerSW({
        immediate: true,
        onOfflineReady: () => {
          this.offlineReady = true;
          this.emit();
        },
        onNeedRefresh: () => {
          this.needsRefresh = true;
          this.emit();
        },
        onRegisterError: () => {
          // Graceful no-op in restricted iframe / private contexts
        },
      });
    } catch {
      // Graceful no-op when SW registration is unavailable
    }
  }

  public getSnapshot(): PwaStatusSnapshot {
    return {
      isInstallable: this.deferredPrompt !== null,
      isInstalled: this.isInstalled,
      isIOS: this.isIOS,
      isOnline: this.isOnline,
      needsRefresh: this.needsRefresh,
      offlineReady: this.offlineReady,
    };
  }

  public subscribe(listener: PwaListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async install(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    if (!this.deferredPrompt) return 'unavailable';
    try {
      await this.deferredPrompt.prompt();
      const { outcome } = await this.deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        this.isInstalled = true;
        this.deferredPrompt = null;
        this.emit();
      }
      return outcome;
    } catch {
      return 'unavailable';
    }
  }

  public async applyUpdate(): Promise<void> {
    if (!this.updateSwFn) return;
    this.needsRefresh = false;
    this.emit();
    await this.updateSwFn(true);
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public dispose(): void {
    this.abort.abort();
    this.listeners.clear();
    this.deferredPrompt = null;
  }
}

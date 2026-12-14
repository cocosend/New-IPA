/**
 * ARTSS DJ CREATOR — PWA Lifecycle, Install Prompt & Connectivity Service
 */
import { registerSW } from 'virtual:pwa-register';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface PwaStatusSnapshot {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  isOnline: boolean;
  offlineReady: boolean;
  updateAvailable: boolean;
}

type PwaListener = (snapshot: PwaStatusSnapshot) => void;

export class PwaLifecycleService {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private isInstalled = false;
  private isIOS = false;
  private isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private offlineReady = false;
  private updateAvailable = false;
  private updateSwFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
  private listeners = new Set<PwaListener>();
  private started = false;

  public start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    const standaloneMatch =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    this.isInstalled = Boolean(standaloneMatch);

    const ua = window.navigator.userAgent.toLowerCase();
    this.isIOS =
      /iphone|ipad|ipod/.test(ua) ||
      (ua.includes('macintosh') && 'ontouchend' in document);

    window.addEventListener('beforeinstallprompt', (e: Event) => {
      e.preventDefault();
      this.deferredPrompt = e as BeforeInstallPromptEvent;
      this.emit();
    });

    window.addEventListener('appinstalled', () => {
      this.isInstalled = true;
      this.deferredPrompt = null;
      this.emit();
    });

    window.addEventListener('online', () => {
      this.isOnline = true;
      this.emit();
    });

    window.addEventListener('offline', () => {
      this.isOnline = false;
      this.emit();
    });

    try {
      this.updateSwFn = registerSW({
        immediate: true,
        onOfflineReady: () => {
          this.offlineReady = true;
          this.emit();
        },
        onNeedRefresh: () => {
          this.updateAvailable = true;
          this.emit();
        },
      });
    } catch {
      // Dev iframe or restricted environment without SW support
    }
  }

  public getSnapshot(): PwaStatusSnapshot {
    return {
      isInstallable: Boolean(this.deferredPrompt),
      isInstalled: this.isInstalled,
      isIOS: this.isIOS,
      isOnline: this.isOnline,
      offlineReady: this.offlineReady,
      updateAvailable: this.updateAvailable,
    };
  }

  public subscribe(listener: PwaListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    if (!this.deferredPrompt) return 'unavailable';
    try {
      await this.deferredPrompt.prompt();
      const { outcome } = await this.deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        this.isInstalled = true;
        this.deferredPrompt = null;
        this.emit();
        return 'accepted';
      }
      return 'dismissed';
    } catch {
      return 'unavailable';
    }
  }

  public async applyUpdate(): Promise<void> {
    if (this.updateSwFn) {
      await this.updateSwFn(true);
    }
  }

  public syncThemeColor(hexColor: string, isLight: boolean): void {
    if (typeof document === 'undefined') return;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = hexColor;
    const statusMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="apple-mobile-web-app-status-bar-style"]'
    );
    if (statusMeta) {
      statusMeta.content = isLight ? 'default' : 'black-translucent';
    }
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }
}

export const pwaService = new PwaLifecycleService();
